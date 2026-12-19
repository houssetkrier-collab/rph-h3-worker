import { createRequire } from "node:module";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createRunner } from "../media-runner/runner.mjs";
const requireWrangler = createRequire(import.meta.resolve("wrangler"));
const { Miniflare, convertV4MiniflareOptions, Response: Reply } = requireWrangler("miniflare");
const dir = await mkdtemp(join(tmpdir(), "rph-v3-tests-"));
const site = "https://studio.invalid",
  url = site + "/__h3/api/studio/";
const token = "fake-runner-credential-for-tests-only",
  auth = "private-test";
const full = process.env.STUDIO_FULL === "1";
const requests = [],
  calls = new Map();
let failNext = false;
const fakePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const files = new Map();
const mf = new Miniflare(
  convertV4MiniflareOptions({
    host: "127.0.0.1",
    port: 0,
    cf: false,
    modules: true,
    scriptPath: ".wrangler/review/index.js",
    compatibilityDate: "2026-11-28",
    r2Buckets: ["H3_MEDIA"],
    d1Databases: ["STUDIO_DB"],
    d1Persist: false,
    r2Persist: false,
    bindings: {
      H3_BASE_URL: "https://h3.invalid",
      H3_CARD_CODE: "h3-test-key",
      STUDIO_SECRET: "x".repeat(40),
      RUNNER_TOKEN: token,
      ACCESS_TOKEN: auth,
    },
    outboundService: async (req) => {
      const { hostname, pathname } = new URL(req.url);
      requests.push(pathname);
      if (hostname === "api.invalid") {
        assert.equal(req.headers.get("authorization"), "Bearer fake-api-key");
        if (pathname.endsWith("/models"))
          return Reply.json({ data: [{ id: "test/Model" }, { id: "test/Model" }, { id: "chat", domain: "LLM" }] });
        if (pathname.endsWith("/images/edits")) {
          assert.match(req.headers.get("content-type"), /multipart/);
          await req.arrayBuffer();
          return new Reply(fakePng, { headers: { "Content-Type": "image/png" } });
        }
        if (pathname.endsWith("/images/generations")) {
          const b = await req.json();
          if (b.model === "seedream") assert.ok(!b.image || b.image.startsWith("data:image/"));
          return Reply.json({ data: [{ b64_json: fakePng.toString("base64") }] });
        }
        if (pathname.endsWith("/chat/completions")) {
          const b = await req.json();
          const text = b.messages[0].content.includes("审查")
            ? "**通过**\n人物一致"
            : b.messages[0].content.includes("第一行")
              ? "接拍\n\n字幕：[1-5s] 雨夜\n[0-15s] 银色录音机\n环境声场：雨\n背景配乐：无"
              : "大纲";
          return Reply.json({ choices: [{ message: { content: text }, finish_reason: "STOP" }] });
        }
      }
      assert.equal(hostname, "h3.invalid");
      assert.equal(req.headers.get("authorization"), "Bearer h3-test-key");
      if (pathname.endsWith("/presets"))
        return Reply.json({
          presets: [15, 30].map((n) => ({
            name: "test" + n,
            available: true,
            family: "recipe",
            max_images: 5,
            durations: [n],
            width: 320,
            height: 180,
          })),
        });
      if (pathname.endsWith("/uploads/presign")) return new Reply("missing", { status: 404 });
      if (pathname.endsWith("/uploads")) {
        await req.arrayBuffer();
        return Reply.json({ items: [{ ref: "h3img" }] });
      }
      if (pathname.endsWith("/jobs")) {
        const job = await req.json();
        const key = req.headers.get("Idempotency-Key");
        assert.ok(key);
        assert.ok(![...calls.values()].some((j) => j.client_request_id === key));
        const id = "000" + (calls.size + 1);
        calls.set(id, { ...job, id, status: "done", client_request_id: key, has_video: true });
        if (failNext) {
          failNext = false;
          return new Reply("timeout", { status: 504 });
        }
        return Reply.json({ job: { id, status: "done" } });
      }
      const [, id, op] = pathname.match(/jobs\/([^/]+)(?:\/(\w+))?$/) || [];
      const job = calls.get(id);
      if (op === "video") {
        const key = job.prompt.includes("暗场结尾") ? "dark" : job.seconds + "-" + (Number(id) % 2);
        const file = files.get(key);
        return new Reply(file, { headers: { "Content-Type": "video/mp4", "Content-Length": String(file.length) } });
      }
      if (job) return Reply.json({ job });
      return new Reply("missing", { status: 404 });
    },
  }),
);
let cookie = "";
const dispatch = (u, init) => mf.dispatchFetch(u, init);
async function api(path, body, expected = 200, other = false) {
  const res = await dispatch(url + path, {
    headers: { "X-Access-Token": auth, "Content-Type": "application/json", Cookie: other ? "" : cookie },
    method: body ? "POST" : "GET",
    body: body && JSON.stringify(body),
  });
  if (res.headers.has("set-cookie") && !other) cookie = res.headers.get("set-cookie").split(";")[0];
  const text = await res.text();
  assert.equal(res.status, expected, path + " " + text.slice(0, 500));
  assert.doesNotMatch(text, /fake-api-key|h3-test-key/);
  return JSON.parse(text);
}
const chat = {
  url: "https://api.invalid/team/v1/chat/completions",
  key: "fake-api-key",
  kind: "chat",
  model: "test",
};
const image = { ...chat, kind: "seedream", url: "https://api.invalid/api/v3", model: "seedream" };
const step = createRunner(site, token, dispatch);
async function drain(id) {
  for (let i = 0; i < 160; i++) {
    const t = await step();
    const p = await api("projects/" + id);
    if (!p.active) return p;
    if (t.idle) throw Error("Unexpected idle " + JSON.stringify([p.phase, p.message]));
  }
  throw Error("未完成");
}
const payload = (n, count, opts = {}) => ({
  id: crypto.randomUUID(),
  title: "试片",
  story: "雨夜",
  length: n * count,
  seconds: n,
  segments: Array.from({ length: count }, (_, i) => ({ prompt: "第" + i + "段，雨夜相逢", caption: "雨夜" })),
  preset: "test" + n,
  authorize: true,
  limit: count,
  ...opts,
});
try {
  await mf.ready;
  const db = await mf.getD1Database("STUDIO_DB");
  for (const sql of (await readFile("migrations/0001_studio.sql", "utf8")).split(";").filter((s) => s.trim()))
    await db.prepare(sql).run();
  await api("projects");
  assert.ok(cookie);
  await api("runner/tick", {}, 403);
  await api("models", { ...chat, url: "http://127.0.0.1" }, 400);
  assert.equal((await api("models", chat)).items.length, 2);
  assert.equal((await api("models", image)).items[0].id, "test/Model");
  assert.ok(requests.includes("/team/v1/models") && requests.includes("/api/v3/models"));
  const edit = await dispatch(url + "image", {
    method: "POST",
    headers: { "X-Access-Token": auth },
    body: JSON.stringify({ ...image, kind: "gpt", prompt: "雨夜", refs: [fakePng.toString("base64")] }),
  });
  assert.equal(edit.status, 200);
  assert.deepEqual(Buffer.from(await edit.arrayBuffer()), fakePng);
  await api("projects", payload(15, 1, { budget: 1, costs: { video: 2 } }), 400);
  await api("projects", payload(15, 1, { limit: 3 }), 400);
  console.log("目录、鉴权、编辑与预算检查通过");
  for (const n of full ? [15, 30] : [15]) {
    for (const sound of [0, 1]) {
      const file = join(dir, n + "-" + sound + ".mp4");
      execFileSync(
        process.env.FFMPEG_PATH || "ffmpeg",
        [
          "-nostdin",
          "-y",
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          "color=c=" + (sound ? "teal" : "navy") + ":s=320x180:r=24:d=" + n,
          ...(sound ? ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=" + n] : []),
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          file,
        ],
        { windowsHide: true },
      );
      files.set(n + "-" + sound, await readFile(file));
    }
    const count = full ? 300 / n : 2;
    const b = payload(n, count, {
      mode: "sample",
      ...(n === 15
        ? { chat, image, needs: ["主角", "服装"], segments: undefined, validate: true, limit: count * 3 + 3 }
        : {}),
    });
    const { id } = await api("projects", b, 202);
    assert.equal((await api("projects", b)).replay, true);
    await api("projects/" + id, null, 403, true);
    const action = (action, data = {}) => api("projects/" + id + "/action", { action, ...data });
    await action("pause");
    assert.equal((await drain(id)).phase, "paused");
    await action("resume", { revision: (await api("projects/" + id)).revision });
    const start = calls.size;
    await Promise.all([step(), step()]);
    let p = await drain(id);
    assert.equal(p.phase, "review", JSON.stringify([p.message, p.phase]));
    assert.equal(calls.size - start, 2);
    assert.match([...calls.values()].at(-1).prompt, /@图片1 上一段/);
    await action("resume", { revision: p.revision });
    p = await drain(id);
    assert.equal(p.phase, "done", p.message);
    assert.equal(p.done, count);
    assert.equal(calls.size - start, count);
    assert.equal(p.used, b.limit);
    const range = await dispatch(url + "projects/" + id + "/media/" + p.master, {
      headers: { "X-Access-Token": auth, Cookie: cookie, Range: "bytes=4-7" },
    });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), "ftyp");
    assert.equal((await api("../library")).items.length, 0);
    console.log(count + " × " + n + " 秒整片、样片复用、帧数、音频与断点播放通过");
    if (full) continue;
    const before = calls.size;
    await api(
      "projects/" + id + "/action",
      { action: "caption", revision: p.revision, index: 0, caption: "[4-36s] 超长字幕" },
      400,
    );
    await action("caption", { revision: p.revision, index: 1, caption: "[1.5-4s] 最后一班车" });
    p = await api("projects/" + id);
    assert.match(p.subtitles, /00:00:16,500 --> 00:00:19,000/);
    assert.ok(!p.master);
    await action("export", { revision: p.revision });
    p = await drain(id);
    assert.equal(p.phase, "done");
    assert.equal(calls.size, before);
    const mp4 = await dispatch(url + "projects/" + id + "/media/" + p.master, {
      headers: { "X-Access-Token": auth, Cookie: cookie },
    });
    const buf = Buffer.from(await mp4.arrayBuffer());
    const subtitle = execFileSync(
      process.env.FFMPEG_PATH || "ffmpeg",
      ["-nostdin", "-loglevel", "error", "-i", "pipe:0", "-map", "0:s:0", "-f", "srt", "pipe:1"],
      { input: buf, windowsHide: true, encoding: "utf8" },
    );
    assert.match(subtitle, /最后一班车/);
    console.log("单段字幕修改和重新合片通过，实际解码 MP4 内封字幕正确");
    await action("extend", { revision: p.revision, count: 3 });
    p = await api("projects/" + id);
    await action("retake", { index: 0, prompt: "新版本", confirm: true, revision: p.revision });
    p = await drain(id);
    assert.equal(p.phase, "review", p.message);
    assert.equal(p.clips[1].stale, true);
    assert.equal(p.clips[0].takes.length, 2);
    assert.equal(calls.size, before + 1);
    await action("select", { index: 0, take: 0, revision: p.revision });
    p = await api("projects/" + id);
    assert.equal(p.clips[1].stale, false);
    await action("delete", { revision: p.revision });
    await api("projects/" + id, null, 404);
  }
  const lost = payload(15, 1);
  if (full) {
    const mix = payload(30, 14, { length: 300, shortPreset: "test15", costs: { video: 3, short: 2 }, budget: 34 });
    await api("projects", mix, 202);
    const result = await drain(mix.id);
    assert.equal(result.phase, "done", result.message);
    assert.equal(result.spent, 34);
    assert.deepEqual(
      result.clips.map((x) => x.start),
      [0, 30, 60, 90, 120, 135, 150, 165, 180, 195, 210, 225, 240, 270],
    );
    assert.equal(result.clips[4].preset, "test15");
    console.log("混合节奏 6 × 30 + 8 × 15 秒、两档费用检查通过");
  }
  failNext = true;
  await api("projects", lost, 202);
  const before = calls.size;
  const check = await drain(lost.id);
  assert.equal(check.phase, "unknown");
  await api("projects/" + lost.id + "/action", { action: "resume", revision: check.revision }, 400);
  await step();
  assert.equal(calls.size, before + 1);
  await api("projects/" + lost.id + "/action", {
    action: "link",
    revision: check.revision,
    job: [...calls.keys()].at(-1),
  });
  assert.equal((await drain(lost.id)).phase, "done");
  assert.equal(calls.size, before + 1);
  console.log("不明提交已冻结，手动关联恢复无重复生成");
  // Dark fade-to-black clip when continuity=false and validate=false must not halt auto assembly.
  const darkFile = join(dir, "dark.mp4");
  execFileSync(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      "-nostdin",
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=320x180:r=24:d=15",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      darkFile,
    ],
    { windowsHide: true },
  );
  files.set("dark", await readFile(darkFile));
  const darkFilm = payload(15, 1, {
    continuity: false,
    segments: [{ prompt: "暗场结尾测试", caption: "[1-5s]" }],
  });
  await api("projects", darkFilm, 202);
  const darkResult = await drain(darkFilm.id);
  assert.equal(darkResult.phase, "done", darkResult.message);
  assert.equal(darkResult.subtitles, "");
  await api("projects/" + darkFilm.id + "/action", { action: "delete", revision: darkResult.revision });
  console.log("暗场非接拍片段自动跳过封面并合片通过，空时间戳字幕无残字");
} finally {
  await mf.dispose();
  if (resolve(dir).startsWith(join(resolve(tmpdir()), "rph-v3-tests-")))
    await rm(dir, { recursive: true, force: true });
}
