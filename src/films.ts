import { constantTimeEqual, readCookieValue } from "./auth.ts";
import {
  createH3Job,
  fetchH3Media,
  fetchH3Presets,
  getH3Job,
  H3ApiError,
  isH3JobId,
  uploadH3Asset,
  cancelH3Job,
} from "./h3-client.ts";
import {
  chat,
  decode64,
  encode64,
  fail,
  field,
  generate,
  MiB,
  models,
  obj,
  picture,
  provider,
  type Provider,
} from "./providers.ts";
import { putMediaResponseToR2, servePrivateMedia } from "./r2-store.ts";
import type { Env, H3JobId } from "./types.ts";
import { collectBlob, readChunks } from "./body.ts";

type Secrets = { base: string; card: string; chat?: Provider; image?: Provider; expires: number };
type Row = {
  id: string;
  owner: string;
  spec: string;
  vault: string;
  rev: number;
  active: number;
  lease: string;
  until_ms: number;
  control: string;
  updated: number;
};
type Take = {
  key: string;
  job: H3JobId;
  prompt: string;
  caption: string;
  tail?: string;
  from?: string;
  refs: string[];
  checked?: boolean;
  cut: boolean;
  skipFrame?: boolean;
};
type Clip = {
  seconds: number;
  start: number;
  preset: string;
  price: number;
  prompt: string;
  caption: string;
  cut: boolean;
  takes: Take[];
  selected: number;
  stale?: boolean;
};
type Kind = "text" | "images" | "video";
type Film = {
  title: string;
  story: string;
  preset: string;
  maxImages: number;
  vertical: boolean;
  shotSeconds: number;
  totalSeconds: number;
  outline: string;
  clips: Clip[];
  images: { key: string; label: string }[];
  needs: string[];
  preview: number;
  inspect: boolean;
  phase: string;
  message: string;
  retries: number;
  limit: number;
  used: number;
  costs: Record<Kind, number>;
  budget: number;
  spent: number;
  log: { kind: Kind; at: number; clip: number; key: string; status: string; job?: H3JobId }[];
  pending?: { kind: Kind; clip: number; key: string };
  job?: { id: H3JobId; clip: number; prompt: string; since: number; from?: string; refs: string[] };
  exports: { file: string; clips: string[]; at: number }[];
  master?: string;
  mode: "auto" | "sample" | "review";
  reviewAfter: number;
  validate?: boolean;
  report?: string;
  source: string;
  model: string;
  drawing: string;
  expires: number;
};
type Context = { db: D1Database; bucket: R2Bucket; secret: string; origin: string };
const encoder = new TextEncoder();
const uuid = () => crypto.randomUUID();
const validId = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9-]{36}$/.test(s);
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(v, { status, headers: { "Cache-Control": "private, no-store", ...headers } });
const selected = (c: Clip) => c.takes[c.selected];
const manifest = (r: Row): Film => JSON.parse(r.spec);
const prefix = (r: Pick<Row, "id" | "owner">) => "studio/" + r.owner + "/" + r.id + "/";
const currentTime = () => Date.now();
export const studioReady = (e: Env) =>
  Boolean(
    e.ACCESS_TOKEN?.trim() &&
      e.H3_MEDIA &&
      e.STUDIO_DB &&
      (e.STUDIO_SECRET?.length ?? 0) >= 32 &&
      (e.RUNNER_TOKEN?.length ?? 0) >= 24 &&
      e.STUDIO_SECRET !== e.RUNNER_TOKEN,
  );
const amount = (raw: unknown, max = 100000000) => {
  if (raw === undefined || raw === null || raw === "") return 0;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > max) fail("预算或次数无效");
  return Math.round(raw * 1e6) / 1e6;
};
async function readBody(req: Request, max = 120 * 1024) {
  if (!req.body) fail("缺少请求体");
  const blob = await collectBlob(readChunks(req.body), max, () => new H3ApiError(413, "too_large", "提交数据过大"));
  try {
    return obj(JSON.parse(await blob.text()));
  } catch {
    return fail("需要 JSON 请求");
  }
}
async function digest(s: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(s)));
}
async function vaultKey(secret: string) {
  return crypto.subtle.importKey("raw", await digest(secret), "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function lock(c: Context, id: string, s: Secrets) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(id) },
    await vaultKey(c.secret),
    encoder.encode(JSON.stringify(s)),
  );
  return encode64(iv) + "." + encode64(new Uint8Array(ciphertext));
}
async function unlock(c: Context, r: Row): Promise<Secrets> {
  const [iv, content] = r.vault.split(".");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decode64(iv, 12), additionalData: encoder.encode(r.id) },
    await vaultKey(c.secret),
    decode64(content, 32768),
  );
  const value = JSON.parse(new TextDecoder().decode(plain)) as Secrets;
  if (value.expires < currentTime()) fail("后台授权已过期。仍可下载已完成的片段。");
  return value;
}
async function readRow(c: Context, id: string, owner?: string) {
  const row = await c.db
    .prepare("SELECT * FROM films WHERE id=? AND (? IS NULL OR owner=?)")
    .bind(id, owner ?? null, owner ?? null)
    .first<Row>();
  if (!row) fail("项目不存在或无权访问", 404);
  return row;
}
function summary(row: Row, p: Film) {
  return {
    id: row.id,
    revision: row.rev,
    control: row.control,
    updated: row.updated,
    active: Boolean(row.active),
    title: p.title,
    phase: p.phase,
    message: p.message,
    done: p.clips.filter(selected).length,
    total: p.clips.length,
  };
}
async function save(
  c: Context,
  row: Row,
  p: Film,
  active: boolean,
  delay = 0,
  keepLease = false,
  clearControl = false,
) {
  const spec = JSON.stringify(p);
  if (encoder.encode(spec).length > 1550000) fail("项目记录已满，请导出后建立新项目");
  const res = await c.db
    .prepare(
      "UPDATE films SET spec=?,rev=rev+1,active=?,wake=?,lease=?,until_ms=?,updated=?,control=CASE WHEN ? THEN '' ELSE control END WHERE id=? AND rev=? AND lease=?",
    )
    .bind(
      spec,
      +active,
      currentTime() + delay,
      keepLease ? row.lease : "",
      keepLease ? currentTime() + 900000 : 0,
      currentTime(),
      +clearControl,
      row.id,
      row.rev,
      row.lease,
    )
    .run();
  if (!res.meta.changes) fail("项目已变更，请刷新后重试", 409, "lease_changed");
  row.rev++;
  row.spec = spec;
  row.active = +active;
  if (!keepLease) row.lease = "";
}
function pictureInputs(input: unknown): Blob[] {
  if (input == null) return [];
  if (!Array.isArray(input) || input.length > 4) fail("最多可导入 4 张参考图");
  const blobs = input.map((v) =>
    picture(
      decode64(field(v, 6 * MiB, "参考图").replace(/^data:image\/(?:png|jpeg|webp);base64,/, ""), 4 * MiB),
      4 * MiB,
    ),
  );
  if (blobs.reduce((n, b) => n + b.size, 0) > 8 * MiB) fail("输入参考图总计不能超过 8 MiB");
  return blobs;
}
function imageProvider(raw: unknown, origin: string) {
  const p = provider(raw, origin);
  if (p.kind === "chat") fail("需要选择图片协议");
  return p;
}
async function createFilm(c: Context, owner: string, body: Record<string, unknown>, base: string, card: string) {
  const id = body.id;
  if (!validId(id)) fail("需要稳定的项目编号");
  const prior = await c.db.prepare("SELECT id FROM films WHERE id=? AND owner=?").bind(id, owner).first();
  if (prior) return json({ id, replay: true });
  if (!card || !base) fail("请先设置 H3 接口和卡密");
  const n = Number(body.seconds),
    length = Number(body.length);
  if (![15, 30].includes(n) || !Number.isInteger(length) || length < n || length > 300 || length % n)
    fail("时长须为单段时长的整数倍，最长 300 秒");
  const presets = await fetchH3Presets(base, card, true, true);
  const preset = presets.presets.find((x) => x.name === body.preset && x.available && x.inputKind === "text");
  if (!preset || !(preset.durations.length ? preset.durations : [preset.defaultSeconds]).includes(n))
    fail("实时 H3 预设不支持计划时长，请刷新后重选");
  const portrait = (x: typeof preset) => (x.width && x.height ? x.width < x.height : x.name.includes("portrait"));
  const secondary = body.shortPreset
    ? presets.presets.find((x) => x.name === body.shortPreset && x.available && x.inputKind === "text")
    : undefined;
  if (
    body.shortPreset &&
    (!secondary ||
      length !== 300 ||
      n !== 30 ||
      portrait(secondary) !== portrait(preset) ||
      !(secondary.durations.length ? secondary.durations : [secondary.defaultSeconds]).includes(15))
  )
    fail("混合节奏需要同方向的 30 秒、15 秒预设，且总时长为 5 分钟");
  const durations: number[] = secondary
    ? [30, 30, 30, 30, 15, 15, 15, 15, 15, 15, 15, 15, 30, 30]
    : Array(length / n).fill(n);
  const maxImages = Math.min(preset.maxImages, secondary?.maxImages ?? preset.maxImages);
  const supplied = body.segments;
  if (supplied !== undefined && (!Array.isArray(supplied) || supplied.length !== durations.length))
    fail("手动剧本段数与目标时长不符");
  const story = field(body.story, 24000, "剧情", Array.isArray(supplied));
  const needs = Array.isArray(body.needs) ? body.needs.map((x) => field(x, 180, "参考图说明")) : [];
  const blobs = pictureInputs(body.refs);
  if (
    needs.length > 4 ||
    blobs.length + needs.length + (body.continuity !== false && length > n ? 1 : 0) > maxImages
  )
    fail("参考图或接拍帧超出预设容量，请减少素材或关闭接拍");
  if (body.authorize !== true) fail("请确认后台授权及请求上限");
  const expires = currentTime() + 7 * 86400000;
  const secret: Secrets = { base, card, expires };
  if (!supplied || body.validate === true) {
    secret.chat = provider(body.chat, c.origin);
    if (secret.chat.kind !== "chat") fail("请选择分镜模型");
  }
  if (needs.length) secret.image = imageProvider(body.image, c.origin);
  const cost = obj(body.costs);
  let start = 0;
  const clips: Clip[] = durations.map((seconds, i) => {
    const item = Array.isArray(supplied) ? obj(supplied[i]) : {};
    const short = secondary && seconds === 15;
    const offset = start;
    start += seconds;
    return {
      seconds,
      start: offset,
      preset: short ? secondary.name : preset.name,
      price: amount(short ? cost.short : cost.video),
      prompt: supplied ? field(item.prompt, 12000, "视频分镜") : "",
      caption: field(item.caption, 300, "字幕", true),
      cut: i === 0 || item.cut === true || body.continuity === false,
      takes: [],
      selected: -1,
    };
  });
  const mode = body.mode === "sample" || body.mode === "review" ? body.mode : "auto";
  const counts = {
    video: clips.length,
    images: needs.length,
    text: (supplied ? 0 : clips.length + 1) + (body.validate === true ? clips.length : 0),
  };
  const costs = { video: amount(cost.video), images: amount(cost.images), text: amount(cost.text) };
  const budget = amount(body.budget);
  if (budget && (Object.keys(costs) as Kind[]).some((k) => counts[k] && !costs[k]))
    fail("金额限制需要填写所有使用项目的正单价，或仅限制次数");
  if (budget && clips.some((x) => !x.price)) fail("请填写两种视频预设单价");
  if (
    budget &&
    clips.reduce((sum, x) => sum + x.price, 0) + costs.images * counts.images + costs.text * counts.text >
      budget + 1e-7
  )
    fail("首轮预计费用超过预算");
  const limit = counts.video + counts.images + counts.text;
  if (limit !== body.limit) fail("请求次数已变化，请重新确认");
  const p: Film = {
    title: field(body.title, 80, "片名"),
    story,
    preset: secondary ? preset.name + " + " + secondary.name : preset.name,
    maxImages,
    shotSeconds: n,
    totalSeconds: length,
    vertical: portrait(preset),
    outline: supplied ? "手动剧本" : "",
    clips,
    needs,
    images: [],
    preview: 0,
    inspect: body.continuity !== false,
    phase: "queued",
    message: "等待后台领取",
    retries: 0,
    limit,
    used: 0,
    costs,
    budget,
    spent: 0,
    log: [],
    exports: [],
    mode,
    reviewAfter: mode === "sample" ? Math.min(2, clips.length) : mode === "review" ? 1 : 0,
    validate: body.validate === true,
    source: new URL(base).host,
    model: secret.chat?.model || "",
    drawing: secret.image?.model || "",
    expires,
  };
  subtitles(p);
  const uploaded: string[] = [];
  try {
    for (const [i, blob] of blobs.entries()) {
      const key = uuid();
      const label = Array.isArray(body.labels) ? field(body.labels[i], 64, "图片标签", true) : "";
      await c.bucket.put(prefix({ id, owner }) + key, blob, { httpMetadata: { contentType: blob.type } });
      uploaded.push(key);
      p.images.push({ key, label: label || "参考图 " + (i + 1) });
    }
    const result = await c.db
      .prepare("INSERT OR IGNORE INTO films(id,owner,spec,vault,updated) VALUES(?,?,?,?,?)")
      .bind(id, owner, JSON.stringify(p), await lock(c, id, secret), currentTime())
      .run();
    if (!result.meta.changes) {
      if (uploaded.length) await c.bucket.delete(uploaded.map((k) => prefix({ id, owner }) + k));
      await readRow(c, id, owner);
    }
    return json({ id }, 202);
  } catch (e) {
    // On a lost DB acknowledgement, the row may already own the assets.
    const known = await c.db.prepare("SELECT id FROM films WHERE id=? AND owner=?").bind(id, owner).first();
    if (!known && uploaded.length) await c.bucket.delete(uploaded.map((k) => prefix({ id, owner }) + k));
    throw e;
  }
}
async function loadImage(c: Context, r: Row, key: string) {
  const data = await c.bucket.get(prefix(r) + key);
  if (!data || data.size > 12 * MiB) fail("缺少项目图片或文件过大");
  return picture(new Uint8Array(await data.arrayBuffer()));
}
function hold(p: Film, phase: string, message: string) {
  p.phase = phase;
  p.message = message;
}
async function reserve(c: Context, r: Row, p: Film, kind: Kind, index: number) {
  const price = kind === "video" ? p.clips[index].price : p.costs[kind];
  if (p.used >= p.limit || p.used >= 100 || (p.spent + price > p.budget + 1e-7 && p.budget > 0))
    fail("请求次数或预算已用尽，请确认后追加");
  const key = uuid();
  p.pending = { kind, clip: index, key };
  p.log.push({ ...p.pending, at: currentTime(), status: "pending" });
  p.used++;
  p.spent = Math.round((p.spent + price) * 1e6) / 1e6;
  const res = await c.db
    .prepare(
      "UPDATE films SET spec=?,rev=rev+1,until_ms=?,updated=? WHERE id=? AND rev=? AND lease=? AND control=''",
    )
    .bind(JSON.stringify(p), currentTime() + 480000, currentTime(), r.id, r.rev, r.lease)
    .run();
  if (!res.meta.changes) fail("已暂停、取消或变更", 409, "lease_changed");
  r.rev++;
  r.spec = JSON.stringify(p);
  return key;
}
function settle(p: Film, status: string, job?: H3JobId) {
  if (!p.pending) return;
  const entry = p.log[p.log.length - 1];
  entry.status = status;
  if (job !== undefined) entry.job = job;
  delete p.pending;
}
function resetMaster(p: Film, i: number) {
  delete p.master;
  const next = p.clips[i + 1];
  if (next && !next.cut && selected(next)) next.stale = selected(next).from !== selected(p.clips[i])?.tail;
}
function ready(p: Film) {
  return p.clips.every((clip) => selected(clip) && !clip.stale);
}
function subtitles(p: Film) {
  const stamp = (s: number) => new Date(Math.round(s * 1000)).toISOString().slice(11, 23).replace(".", ",");
  let text = "",
    index = 0;
  for (const clip of p.clips) {
    const raw = clip.caption.trim();
    if (!raw) continue;
    const timed = raw.match(/^\[(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)s?\](?:\s*([\s\S]*))?$/);
    const lower = timed ? Number(timed[1]) : 0,
      upper = timed ? Number(timed[2]) : 6;
    const body = timed ? (timed[3] ?? "") : raw;
    if (upper > clip.seconds || upper - lower < 0.05) fail("字幕时间需在本段范围内且结束晚于开始");
    const line = body
      .replace(/\s+/g, " ")
      .replace(/[<>]/g, (v) => (v === "<" ? "＜" : "＞"))
      .trim();
    if (line)
      text +=
        ++index + "\n" + stamp(clip.start + lower) + " --> " + stamp(clip.start + upper) + "\n" + line + "\n\n";
  }
  return text;
}
function frameRequired(p: Film, i: number) {
  return Boolean(p.validate || (i + 1 < p.clips.length && p.inspect && !p.clips[i + 1].cut));
}
function needsFrame(p: Film, i: number) {
  const take = selected(p.clips[i]);
  if (!take || take.tail || take.skipFrame) return false;
  return frameRequired(p, i) || i === 0;
}
function bindings(p: Film, i: number) {
  const clip = p.clips[i],
    tail = i && !clip.cut && p.inspect ? selected(p.clips[i - 1])?.tail : undefined;
  const refs = [...(tail ? [{ key: tail, label: "上一段结束画面，承接动作、空间和光线" }] : []), ...p.images];
  if (refs.length > p.maxImages) fail("预设图片位不足");
  const text = clip.prompt.replace(/@图片(\d+)/g, (_, n) => {
    if (+n < 1 || +n > p.images.length) fail("分镜引用的图片不存在");
    return "@图片" + (+n + (tail ? 1 : 0));
  });
  const prompt = refs
    .map((ref, j) => "@图片" + (j + 1) + " " + ref.label)
    .concat(text)
    .join("\n");
  return { refs: refs.map((x) => x.key), prompt, from: tail };
}

async function tick(c: Context) {
  const now = currentTime(),
    lease = uuid();
  await c.db.prepare("INSERT OR REPLACE INTO studio_health (id,ping) VALUES (1,?)").bind(now).run();
  const claimed = await c.db
    .prepare(
      "UPDATE films SET lease=?,until_ms=?,rev=rev+1 WHERE id=(SELECT id FROM films WHERE active=1 AND wake<=? AND until_ms<=? ORDER BY wake,updated LIMIT 1) RETURNING *",
    )
    .bind(lease, now + 480000, now, now)
    .first<Row>();
  if (!claimed) return json({ idle: true });
  const r = claimed;
  const p = manifest(r);
  async function done(phase: string, msg: string, active = true, wait = 0) {
    hold(p, phase, msg);
    await save(c, r, p, active, wait, false, !active);
    return json({ phase, id: r.id });
  }
  async function media(task: "frame" | "export", files: string[], index: number, optional = false) {
    hold(p, task, task === "frame" ? "正在提取第 " + (index + 1) + " 段的接拍帧" : "正在合成 MP4");
    await save(c, r, p, true, 0, true);
    return json({
      task,
      id: r.id,
      lease,
      files,
      index,
      ...(task === "frame" && optional ? { optional: true } : {}),
      vertical: p.vertical,
      subtitles: index < 0 ? subtitles(p) : "",
      seconds: index < 0 ? p.clips.map((x) => x.seconds) : p.clips[index].seconds,
    });
  }
  try {
    if (p.pending) return await done("unknown", "上次提交未收到明确结果，请先核对上游账单和任务号", false);
    if (r.control === "cancel") {
      if (p.job) {
        const s = await unlock(c, r);
        const result = await cancelH3Job(s.base, s.card, p.job.id);
        if (result.status !== "cancelled" && result.status !== "failed")
          return await done("error", "上游尚未确认取消，请继续查询或稍后重试", false);
        p.log[p.log.length - 1].status = result.status;
        delete p.job;
      }
      return await done("cancelled", "已取消后续任务，已受理的调用可能仍会计费", false);
    }
    if (p.job) {
      const j = p.job,
        s = await unlock(c, r),
        clip = p.clips[j.clip];
      const job = await getH3Job(s.base, s.card, j.id);
      if (job.client_request_id && job.client_request_id !== p.log[p.log.length - 1].key) {
        return await done("error", "上游任务标识发生变化，已停止读取以避免串片", false);
      }
      if (job.status === "failed" || job.status === "cancelled") {
        p.log[p.log.length - 1].status = job.status;
        delete p.job;
        return await done(
          "error",
          "上游任务" + (job.status === "failed" ? "失败" : "已取消") + "，请核实后决定是否重拍",
          false,
        );
      }
      if (job.status !== "done" || !job.has_video) {
        if (currentTime() - j.since > 6 * 3600000)
          return await done("error", "等待超过六小时，请核实任务后继续查询", false);
        return await done(
          "waiting",
          "第 " + (j.clip + 1) + " 段正在生成" + (r.control ? "，归档后暂停" : ""),
          true,
          15000,
        );
      }
      const key = uuid();
      await putMediaResponseToR2(
        c.bucket,
        prefix(r) + key,
        await fetchH3Media(s.base, s.card, j.id, "video"),
        "video",
        256 * MiB,
      );
      clip.selected =
        clip.takes.push({
          job: j.id,
          prompt: clip.prompt,
          caption: clip.caption,
          key,
          from: j.from,
          refs: j.refs,
          cut: clip.cut,
        }) - 1;
      p.log[p.log.length - 1].status = "archived";
      delete p.job;
      clip.stale = false;
      resetMaster(p, j.clip);
      p.retries = 0;
      return await done("archived", "第 " + (j.clip + 1) + " 段已归档");
    }
    if (r.control === "pause") return await done("paused", "已暂停，已完成的内容保留", false);
    const total = p.clips.length;
    const info = [
      "剧情与设定",
      p.story,
      "片长 " +
        p.totalSeconds +
        " 秒，共 " +
        total +
        " 段，各段秒数依次为 " +
        p.clips.map((x) => x.seconds).join("、") +
        "。",
      p.vertical ? "竖屏" : "横屏",
    ].join("\n");
    if (!p.outline) {
      const s = await unlock(c, r);
      await reserve(c, r, p, "text", -1);
      p.outline = await chat(
        s.chat!,
        "按给定段数输出中文分段大纲，每段一行。忠实保留原话，标注动作交接、人物站位、服装、道具、转场及结尾。不要重复剧情。",
        info,
        6000,
      );
      settle(p, "done");
      return await done("planning", "大纲已保存");
    }
    if (p.needs.length) {
      const s = await unlock(c, r);
      const label = p.needs[0];
      const refs = p.images.length ? [await loadImage(c, r, p.images[0].key)] : [];
      const key = await reserve(c, r, p, "images", -1);
      const photo = await generate(
        s.image!,
        [
          "为影视制作单张无文字的参考图：" + label,
          info.slice(0, 5000),
          p.outline.slice(0, 1800),
          "锁定已有参考人物外貌和服装。",
        ].join("\n"),
        refs,
        p.vertical,
        c.origin,
      );
      await c.bucket.put(prefix(r) + key, photo, { httpMetadata: { contentType: photo.type } });
      p.needs.shift();
      p.images.push({ key, label });
      settle(p, "done");
      return await done("images", "已生成 " + label);
    }
    const planIndex = p.clips.findIndex((x) => !x.prompt);
    if (planIndex >= 0) {
      const i = planIndex,
        clip = p.clips[i],
        s = await unlock(c, r);
      const text = [
        info,
        "完整大纲",
        p.outline,
        "上段结尾",
        p.clips[i - 1]?.prompt.slice(-800) || "开场",
        "可用参考图",
        p.images.map((x, j) => "@图片" + (j + 1) + " " + x.label).join("\n") || "无",
        "只写第 " + (i + 1) + " 段，全片 " + clip.start + "–" + (clip.start + clip.seconds) + " 秒。",
      ].join("\n");
      await reserve(c, r, p, "text", i);
      const result = await chat(
        s.chat!,
        "只输出本段中文分镜。第一行写「接拍」或「切场」，第二行写「字幕：[1-5s] 一句简短的原文对白」，给出本段内的起止秒数，无对白时只写「字幕：」。之后每行用 [0-4s] 格式，从 0 连续到规定的段长，写画面动作、运镜、对白，末尾写环境声场和背景配乐。承接前段动作，保持面貌、左右手、道具和朝向。不写解释和不存在的图片编号。",
        text,
        6000,
      );
      const lines = result.split(/\r?\n/);
      while (lines.length && !lines[0].trim()) lines.shift();
      if (lines.length && /^(接拍|切场)$/.test(lines[0].trim()))
        clip.cut = lines.shift()!.trim() === "切场" || clip.cut;
      while (lines.length && !lines[0].trim()) lines.shift();
      if (lines.length && /^字幕[：:]/.test(lines[0].trim()))
        clip.caption = lines.shift()!.trim().slice(3).trim().slice(0, 300);
      const script = lines.join("\n").trim();
      if (!script) fail("本段没有分镜正文");
      clip.prompt = script;
      settle(p, "done");
      try {
        subtitles(p);
      } catch {
        clip.caption = clip.caption.replace(/^\[[^\]]*\]\s*/, "");
      }
      const badMention = [...clip.prompt.matchAll(/@图片(\d+)/g)].some(
        (m) => +m[1] < 1 || +m[1] > p.images.length,
      );
      if (badMention)
        return await done("review", "第 " + (i + 1) + " 段分镜引用了不存在的图片编号，请修改后继续", false);
      return await done("planning", "分镜 " + (i + 1) + "/" + total + " 已保存");
    }
    if (p.mode === "review" && !p.preview) {
      p.preview = 1;
      return await done("review", "请确认分镜和参考图，继续后逐段确认", false);
    }
    for (let i = 0; i < total; i++) {
      const clip = p.clips[i],
        take = selected(clip);
      if (take) {
        if (clip.stale) return await done("review", "第 " + (i + 1) + " 段依赖旧尾帧，请选择保留或重拍", false);
        if (needsFrame(p, i)) return await media("frame", [take.key], i, !frameRequired(p, i));
        if (p.validate && !take.checked && take.tail) {
          const s = await unlock(c, r),
            frames = [];
          if (i && selected(p.clips[i - 1]).tail)
            frames.push(await loadImage(c, r, selected(p.clips[i - 1]).tail!));
          frames.push(await loadImage(c, r, take.tail));
          await reserve(c, r, p, "text", i);
          p.report = await chat(
            s.chat!,
            "审查所给段尾图和分镜的角色、服装、道具是否明显冲突。切场可改变环境。首行只写「通过」或「复核」，再简述依据。",
            clip.prompt,
            1500,
            frames,
          );
          take.checked = true;
          settle(p, "done");
          const verdict = p.report
            .trim()
            .split(/\r?\n/, 1)[0]
            .replace(/[*「」【】[\]`\s]/g, "");
          if (!verdict.startsWith("通过"))
            return await done("review", "视觉检查建议复核第 " + (i + 1) + " 段", false);
          return await done("checked", "已复核第 " + (i + 1) + " 段");
        }
        if (p.reviewAfter === i + 1) {
          p.reviewAfter = p.mode === "review" && i + 1 < total ? i + 2 : 0;
          return await done("review", "请检查前 " + (i + 1) + " 段样片，继续将复用已完成的片段", false);
        }
        continue;
      }
      const s = await unlock(c, r),
        b = bindings(p, i);
      const images: string[] = [];
      for (const key of b.refs) {
        const file = await loadImage(c, r, key);
        const asset = await uploadH3Asset(s.base, s.card, {
          file,
          filename: "reference." + file.type.split("/")[1],
          kind: "image",
        });
        images.push(asset.ref);
      }
      const requestKey = await reserve(c, r, p, "video", i);
      const { job } = await createH3Job(
        s.base,
        s.card,
        { preset: clip.preset, prompt: b.prompt, seconds: clip.seconds, ...(images.length ? { images } : {}) },
        requestKey,
      );
      p.job = { id: job.id, clip: i, prompt: b.prompt, since: currentTime(), refs: b.refs, from: b.from };
      settle(p, "accepted", job.id);
      return await done("waiting", "第 " + (i + 1) + " 段已接单", true, job.status === "done" ? 0 : 10000);
    }
    return await media(
      "export",
      p.clips.map((x) => selected(x).key),
      -1,
    );
  } catch (e) {
    if (e instanceof H3ApiError && e.code === "lease_changed") {
      await c.db.prepare("UPDATE films SET lease='',until_ms=0 WHERE id=? AND lease=?").bind(r.id, r.lease).run();
      return json({ changed: true });
    }
    const msg = e instanceof H3ApiError ? e.message : "服务请求中断，请检查连接和存储";
    if (p.pending) {
      if (
        e instanceof H3ApiError &&
        (e.code === "provider_rejected" ||
          e.code === "h3_auth_failed" ||
          (e.code === "h3_upstream_error" && [400, 403, 413, 422, 429].includes(e.status)))
      ) {
        settle(p, "rejected");
      } else return await done("unknown", msg + "。可能已扣费，暂停自动提交。", false);
    }
    if (p.job && !r.control && ++p.retries <= 3)
      return await done("waiting", "查询或归档失败，仅重试读取", true, 15000 * p.retries);
    return await done("error", msg, false);
  }
}

async function action(c: Context, r: Row, b: Record<string, unknown>) {
  const p = manifest(r);
  const op = b.action;
  if (op === "pause" || op === "cancel") {
    if (!r.active && op === "pause") fail("任务当前未在运行");
    if (!r.active && op === "cancel" && !p.job) {
      if (p.pending) fail("请先核对未决任务");
      hold(p, "cancelled", "已取消后续任务");
      await save(c, r, p, false, 0, false, true);
    } else {
      const q = await c.db
        .prepare("UPDATE films SET control=?,wake=0,active=1 WHERE id=? AND rev=? AND control<>'cancel'")
        .bind(op, r.id, r.rev)
        .run();
      if (!q.meta.changes) fail("状态已变化，请刷新", 409);
    }
    return json({ ok: true });
  }
  if (r.active || r.lease || r.rev !== b.revision) fail("请等待任务暂停并刷新最新版本", 409);
  if (op === "delete") {
    if (p.job || p.pending) fail("请先处理尚未完成的任务");
    const res = await c.db
      .prepare("UPDATE films SET vault='',control='delete',rev=rev+1 WHERE id=? AND rev=? AND active=0")
      .bind(r.id, r.rev)
      .run();
    if (!res.meta.changes) fail("状态已变化", 409);
    for (;;) {
      const files = await c.bucket.list({ prefix: prefix(r), limit: 500 });
      if (!files.objects.length) break;
      await c.bucket.delete(files.objects.map((x) => x.key));
    }
    await c.db.prepare("DELETE FROM films WHERE id=? AND control='delete'").bind(r.id).run();
    return json({ deleted: true });
  }
  if (r.control === "delete") fail("删除未结束，请重试删除");
  if (p.pending) {
    if (op === "link" && p.pending.kind === "video" && isH3JobId(b.job)) {
      const i = p.pending.clip,
        values = bindings(p, i);
      const s = await unlock(c, r);
      const job = await getH3Job(s.base, s.card, b.job);
      if (
        (job.client_request_id && job.client_request_id !== p.pending.key) ||
        job.prompt !== values.prompt ||
        job.preset !== p.clips[i].preset ||
        p.log.some((x) => String(x.job) === String(b.job))
      )
        fail("任务与当前分镜不符，无法关联");
      p.job = { id: b.job, clip: i, ...values, since: currentTime() };
      settle(p, "linked", b.job);
      hold(p, "waiting", "继续查询已核对任务");
      await save(c, r, p, true);
      return json({ ok: true });
    }
    if (op !== "ack" || b.confirm !== true) fail("必须先核对上游是否已接单");
    settle(p, "acknowledged");
    hold(p, "paused", "已记录核对结果。原次数仍占用，必要时另行追加。");
    await save(c, r, p, false);
    return json({ ok: true });
  }
  if (op === "extend") {
    const count = Number(b.count);
    if (!Number.isInteger(count) || count < 1 || count > 20 || p.limit + count > 100)
      fail("可追加 1–20 次，项目最多 100 次");
    p.limit += count;
    if (p.budget) p.budget += amount(b.budget);
    hold(p, "paused", "已调整上限，请核对后继续");
    await save(c, r, p, false);
    return json({ ok: true });
  }
  if (op === "resume" || op === "export") {
    if (op === "export" && !ready(p)) fail("尚有缺段或待确认的衔接");
    if (op === "resume" && p.master) fail("整片已完成");
    if (p.job) p.job.since = currentTime();
    p.retries = 0;
    if (op === "export") {
      p.reviewAfter = 0;
      p.preview = 1;
      for (const clip of p.clips) selected(clip).checked = true;
    }
    hold(p, "queued", "等待后台领取");
    await save(c, r, p, true);
    return json({ ok: true });
  }
  if (p.job) fail("在途任务只能继续查询或取消");
  const i = Number(b.index);
  const clip = p.clips[i];
  if (!Number.isInteger(i) || !clip) fail("无效片段");
  const old = selected(clip);
  if (op === "keep" && old) {
    clip.stale = false;
  } else if (op === "skip-frame" && old && !old.tail) {
    old.skipFrame = true;
    const next = p.clips[i + 1];
    if (next && !selected(next)) next.cut = true;
  } else if (op === "select" && typeof b.take === "number" && clip.takes[b.take]) {
    clip.selected = b.take;
    clip.prompt = selected(clip).prompt;
    clip.cut = selected(clip).cut;
    clip.caption = selected(clip).caption;
    clip.stale = false;
    resetMaster(p, i);
  } else if (op === "caption") {
    clip.caption = field(b.caption, 300, "字幕", true);
    subtitles(p);
    delete p.master;
    if (old) old.caption = clip.caption;
  } else if (op === "edit" || op === "retake") {
    if (old && op !== "retake") fail("已有成片，请使用重拍");
    if (clip.takes.length >= 6) fail("每段最多保存 6 版");
    clip.prompt = field(b.prompt, 12000, "分镜");
    clip.cut = i === 0 || !p.inspect || b.cut === true;
    clip.selected = -1;
    clip.stale = false;
    resetMaster(p, i);
    if (op === "retake") {
      if (!old || b.confirm !== true) fail("请选择已有版本并确认重拍");
      if (p.used >= p.limit || (p.budget > 0 && p.spent + clip.price > p.budget + 1e-7))
        fail("请先追加重拍的次数和预算");
      hold(p, "queued", "已安排第 " + (i + 1) + " 段重拍");
      await save(c, r, p, true);
      return json({ ok: true });
    }
  } else fail("无效操作");
  hold(p, "paused", "已保存修改");
  await save(c, r, p, false);
  return json({ ok: true });
}
async function file(c: Context, r: Row, p: Film, key: string, request: Request, runner = false) {
  const video = p.exports.some((x) => x.file === key) || p.clips.some((x) => x.takes.some((t) => t.key === key));
  const image = p.images.some((x) => x.key === key) || p.clips.some((x) => x.takes.some((t) => t.tail === key));
  if (!validId(key) || (!video && !image) || (runner && !video)) fail("素材不存在", 404);
  const response = await servePrivateMedia(
    request,
    c.bucket,
    prefix(r) + key,
    video ? "video" : "poster",
    new URL(request.url).searchParams.has("download"),
    key,
  );
  if (!response) fail("素材不存在", 404);
  return response;
}
async function runnerApi(c: Context, request: Request, path: string) {
  if (path === "tick" && request.method === "POST") return tick(c);
  const [id, op, key] = path.split("/");
  const lease = request.headers.get("X-Studio-Lease");
  if (!validId(id) || !validId(lease)) fail("领取标识无效", 403);
  const r = await readRow(c, id);
  const p = manifest(r);
  if (!r.active || r.lease !== lease || r.until_ms < currentTime() || !["frame", "export"].includes(p.phase))
    fail("处理权已失效", 409);
  if (op === "input" && request.method === "GET") return file(c, r, p, key, request, true);
  if (request.method !== "POST") fail("无效方法", 405);
  const dst = prefix(r) + lease;
  if (op === "heartbeat") {
    await c.db
      .prepare("UPDATE films SET until_ms=? WHERE id=? AND lease=?")
      .bind(currentTime() + 900000, id, lease)
      .run();
    await c.db.prepare("INSERT OR REPLACE INTO studio_health (id,ping) VALUES (1,?)").bind(currentTime()).run();
    return json({ ok: true });
  }
  if (op === "fail") {
    const b = await readBody(request);
    hold(p, "error", field(b.message, 360, "合片错误"));
    await save(c, r, p, false, 0, false, true);
    return json({ ok: true });
  }
  if (p.phase === "frame" && op === "frame" && request.body) {
    const index = p.clips.findIndex((_, i) => needsFrame(p, i));
    if (index < 0) fail("没有待提帧的片段");
    if (request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
      const b = await readBody(request);
      if (b.skipped === true && !frameRequired(p, index)) {
        selected(p.clips[index]).skipFrame = true;
        hold(p, "queued", "第 " + (index + 1) + " 段无需接拍图，已跳过暗场封面");
        await save(c, r, p, true);
        return json({ ok: true });
      }
      fail("必须提供有效的接拍图");
    }
    const data = await collectBlob(
      readChunks(request.body),
      3 * MiB,
      () => new H3ApiError(413, "large", "接拍图过大"),
    );
    const photo = picture(new Uint8Array(await data.arrayBuffer()));
    await c.bucket.put(dst, photo, { httpMetadata: { contentType: photo.type } });
    selected(p.clips[index]).tail = lease;
    resetMaster(p, index);
    hold(p, "queued", "第 " + (index + 1) + " 段接拍图已保存");
    await save(c, r, p, true);
    return json({ ok: true });
  }
  if (p.phase !== "export") fail("当前任务不可合片");
  if (op === "begin") {
    const upload = await c.bucket.createMultipartUpload(dst, { httpMetadata: { contentType: "video/mp4" } });
    return json({ uploadId: upload.uploadId });
  }
  const upload = c.bucket.resumeMultipartUpload(dst, field(request.headers.get("X-Upload-Id"), 2048, "上传标识"));
  if (op === "abort") {
    await upload.abort();
    return json({ ok: true });
  }
  if (op === "part" && request.body) {
    const number = Number(key);
    if (!Number.isInteger(number) || number < 1 || number > 256) fail("分片超出上限");
    const declared = Number(request.headers.get("Content-Length"));
    if (declared > 8 * MiB) fail("分片超出上限", 413);
    const data = await collectBlob(
      readChunks(request.body),
      8 * MiB,
      () => new H3ApiError(413, "part_too_large", "分片超出上限"),
    );
    if (!data.size) fail("分片为空");
    const part = await upload.uploadPart(number, await data.arrayBuffer());
    return json(part);
  }
  if (op === "finish") {
    const b = await readBody(request);
    if (b.frames !== p.totalSeconds * 24 || !Array.isArray(b.parts) || !b.parts.length || b.parts.length > 256)
      fail("成片帧数或文件分片无效");
    const parts = b.parts.map((x, i) => ({ partNumber: i + 1, etag: field(obj(x).etag, 200, "分片校验值") }));
    await upload.complete(parts);
    p.exports.push({ file: lease, clips: p.clips.map((x) => selected(x).key), at: currentTime() });
    p.master = lease;
    hold(p, "done", "整片已完成，可播放或下载");
    await save(c, r, p, false, 0, false, true);
    return json({ ok: true });
  }
  return fail("操作不存在", 404);
}
export async function studio(request: Request, env: Env, base = "", card = "") {
  const { pathname, origin } = new URL(request.url);
  const path = pathname.slice("/__h3/api/studio/".length);
  const post = request.method === "POST";
  if (!env.ACCESS_TOKEN?.trim()) fail("站点需设置 ACCESS_TOKEN 才能使用第三方转发及长片", 403);
  if (path === "models" && post) return json(await models(provider(await readBody(request), origin, true)));
  if (path === "image" && post) {
    const body = await readBody(request, 12 * MiB);
    const image = await generate(
      imageProvider(body, origin),
      field(body.prompt, 12000, "图片描述"),
      pictureInputs(body.refs),
      body.vertical === true,
      origin,
    );
    return new Response(image, {
      headers: {
        "Content-Type": image.type,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  if (!studioReady(env)) fail("长片需配置 D1、R2、STUDIO_SECRET 和 RUNNER_TOKEN", 503);
  const c = { db: env.STUDIO_DB!, bucket: env.H3_MEDIA!, secret: env.STUDIO_SECRET!, origin };
  if (path.startsWith("runner/")) {
    if (!(await constantTimeEqual(request.headers.get("X-Runner-Token") ?? "", env.RUNNER_TOKEN!)))
      fail("后台认证失败", 403);
    return runnerApi(c, request, path.slice(7));
  }
  const cookie = readCookieValue(request.headers.get("Cookie"), "__h3_studio");
  const token = cookie && /^[a-f0-9-]{72}$/.test(cookie) ? cookie : uuid() + uuid();
  const owner = Array.from(await digest(token), (x) => x.toString(16).padStart(2, "0")).join("");
  if (path === "projects" && request.method === "GET") {
    const rows = await c.db
      .prepare(
        "SELECT id,rev,active,updated,control,json_extract(spec,'$.title') title,json_extract(spec,'$.phase') phase FROM films WHERE owner=? ORDER BY updated DESC LIMIT 100",
      )
      .bind(owner)
      .all();
    const health = await c.db.prepare("SELECT ping FROM studio_health WHERE id=1").first<{ ping: number }>();
    return json({ items: rows.results, online: Boolean(health && currentTime() - health.ping < 480000) }, 200, {
      "Set-Cookie":
        "__h3_studio=" +
        token +
        "; Max-Age=31536000; HttpOnly; SameSite=Strict; Path=/__h3" +
        (origin.startsWith("https:") ? "; Secure" : ""),
    });
  }
  if (!cookie || cookie !== token) fail("请先刷新项目列表", 403);
  if (path === "projects" && post) return createFilm(c, owner, await readBody(request, 12 * MiB), base, card);
  const [root, id, op, key] = path.split("/");
  if (root !== "projects" || !validId(id)) fail("项目不存在", 404);
  const r = await readRow(c, id, owner),
    p = manifest(r);
  if (!op && request.method === "GET") return json({ ...p, ...summary(r, p), subtitles: subtitles(p) });
  if (op === "media" && ["GET", "HEAD"].includes(request.method)) return file(c, r, p, key, request);
  if (op === "action" && post) return action(c, r, await readBody(request));
  return fail("无效操作", 404);
}
