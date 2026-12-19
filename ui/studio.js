// Long-form studio shares the existing drawer, site authorization and H3 preset selector.
const film = (id) => $("#film-" + id);
const valueOfFilm = (id) => film(id).value.trim();
const checkedFilm = (id) => film(id).checked;
const filmEndpoint = "/studio/projects";
let projectWatch = null,
  projectSeq = 0,
  currentProject = "",
  projectView = null;
let queuedFilm = "",
  creatingFilm = false,
  sessionReady = false,
  filmWatchBusy = false;
let drawingUrl = "";

function filmButton(label, handler, style = "") {
  const b = element("button", "btn sm " + style, label);
  b.type = "button";
  b.addEventListener("click", async () => {
    if (b.disabled) return;
    b.disabled = true;
    try {
      await handler();
    } catch (e) {
      studioNotice(e.message, true);
    } finally {
      b.disabled = false;
    }
  });
  return b;
}
function studioNotice(msg = "", error = false) {
  film("status").hidden = !msg;
  film("status").textContent = msg;
  film("status").classList.toggle("error", error);
  if (msg && error && dialog.open && selectedTab === "studio")
    film("status").scrollIntoView?.({ block: "nearest" });
}
function filmProvider(kind) {
  const prefix = kind === "chat" ? "chat-" : "img-";
  return {
    kind: kind === "chat" ? "chat" : valueOfFilm("type"),
    url: valueOfFilm(prefix + "url"),
    key: valueOfFilm(prefix + "key"),
    model: valueOfFilm(prefix + "model"),
  };
}
function bindCatalog(box, url, key, model, kind) {
  box.className = "film-catalog";
  const hint = element("p", "hint");
  const search = element("input");
  search.type = "search";
  search.placeholder = "搜索模型 ID";
  search.setAttribute("aria-label", "搜索模型");
  const list = element("select");
  list.setAttribute("aria-label", "可见模型");
  const hostOfUrl = (raw) => {
    try {
      return new URL(raw).host.toLowerCase();
    } catch {
      return "";
    }
  };
  let items = [],
    seq = 0,
    root = url.value.trim(),
    rootHost = hostOfUrl(root),
    loaded = 0;
  function render() {
    const query = search.value.trim().toLowerCase();
    const filtered = items.filter((x) => (x.id + " " + x.domain).toLowerCase().includes(query));
    list.replaceChildren(
      new Option(filtered.length ? "请选择模型（" + filtered.length + "）" : "无匹配模型", ""),
      ...filtered.map((x) => new Option(x.id + (x.domain ? " · " + x.domain : ""), x.id)),
    );
    search.hidden = list.hidden = !items.length;
  }
  function reset() {
    seq++;
    items = [];
    loaded = 0;
    search.value = "";
    hint.textContent = "";
    render();
  }
  const refresh = filmButton(
    "拉取模型",
    async () => {
      const config = { kind: kind(), url: url.value.trim(), key: key.value.trim() };
      if (!config.url) {
        hint.textContent = "先填写 API 根地址。";
        return;
      }
      const stamp = ++seq;
      hint.textContent = "正在读取模型目录…";
      try {
        const data = await post("/studio/models", config);
        if (seq !== stamp || config.url !== url.value.trim() || config.key !== key.value.trim()) return;
        items = data.items;
        loaded = Date.now();
        search.value = "";
        render();
        hint.textContent =
          "可见 " +
          items.length +
          " 个模型" +
          (data.truncated ? "（仅显示前 2000 个）" : "") +
          "，未验证生成权限。可直接手填 ID。";
        refresh.textContent = "刷新模型";
      } catch (e) {
        if (stamp === seq) hint.textContent = e.message + (items.length ? " · 已保留上次列表" : " · 可手填 ID");
      }
    },
    "soft",
  );
  function addressChanged() {
    const next = url.value.trim();
    if (next === root) return;
    const nextHost = hostOfUrl(next);
    let cleared = false;
    if (rootHost && nextHost !== rootHost && key.value) {
      key.value = "";
      cleared = true;
      if (url === customAiUrl) saveCustomAi();
    }
    root = next;
    if (nextHost || !next) rootHost = nextHost;
    reset();
    if (cleared) hint.textContent = "接口地址已变更，已清空密钥，请重新填写。";
  }
  url.addEventListener("input", addressChanged);
  url.addEventListener("change", addressChanged);
  key.addEventListener("input", reset);
  search.addEventListener("input", render);
  list.addEventListener("change", () => {
    if (!list.value) return;
    model.value = list.value;
    model.dispatchEvent(new Event("input", { bubbles: true }));
    if (loaded && Date.now() - loaded > 600000) hint.textContent = "列表已超过十分钟，建议刷新。";
  });
  box.append(refresh, hint, search, list);
  render();
  return () => {
    root = url.value.trim();
    rootHost = hostOfUrl(root);
    reset();
  };
}
function setFilmPresets() {
  const sel = film("preset"),
    previous = sel.value;
  const opts = presetChoices.flatMap((p) =>
    [...new Set(presetDurations(p))]
      .filter((n) => n === 15 || n === 30)
      .map((n) => {
        const el = new Option(p.label + " · " + n + " 秒 / 段", JSON.stringify([p.name, n]));
        return el;
      }),
  );
  if (!opts.length) opts.push(new Option("请先在创作页连接 H3", ""));
  sel.replaceChildren(...opts);
  const same = opts.find((o) => o.value === previous);
  sel.value = (
    same ||
    opts.find((o) => o.value && JSON.parse(o.value)[0] === selectedPreset()?.name) ||
    opts[0]
  ).value;
  if (previous !== sel.value || film("targets").dataset.server !== status?.baseUrl) {
    dirtyFilm();
    film("targets").dataset.server = status?.baseUrl || "";
  }
  estimateFilm();
}
function studioRefs() {
  return checkedFilm("refs") ? references.slice(0, 4) : [];
}
function refreshThumbs() {
  const box = film("thumbs");
  box.replaceChildren(
    ...references.slice(0, 4).map((ref) => {
      const img = element("img");
      img.src = ref.url || "";
      img.alt = ref.label || "参考图";
      return img;
    }),
  );
  if (!references.length) box.textContent = "创作页还没有图片，可先生成或上传。";
}
function filmPlan() {
  const [preset, seconds] = JSON.parse(film("preset").value || "[null,30]");
  const length = Number(film("length").value);
  const shortPreset = length === 300 && seconds === 30 ? film("mix").value : "";
  const count = shortPreset ? 14 : length / seconds;
  const needs = Array.from(film("roles").querySelectorAll("input:checked"), (x) => x.value);
  const text = (checkedFilm("manual") ? 0 : count + 1) + (checkedFilm("validate") ? count : 0);
  const costs = Object.fromEntries(
    ["text", "video", "images", "short"].map((k) => [k, Number($("#cost-" + k).value) || 0]),
  );
  return {
    length,
    preset,
    shortPreset,
    seconds,
    needs,
    count,
    text,
    costs,
    limit: count + text + needs.length,
    budget: Number(film("budget").value) || 0,
    mode: valueOfFilm("mode"),
    validate: checkedFilm("validate"),
    continuity: checkedFilm("continuity"),
  };
}
function estimateFilm() {
  const [name, sec] = JSON.parse(film("preset").value || "[null,30]");
  const base = presetChoices.find((x) => x.name === name);
  const portrait = (x) => (x.width && x.height ? x.width < x.height : x.name.includes("portrait"));
  const compatible =
    base && sec === 30 && film("length").value === "300"
      ? presetChoices.filter((x) => portrait(x) === portrait(base) && presetDurations(x).includes(15))
      : [];
  const mix = film("mix"),
    prev = mix.value;
  const signature = JSON.stringify(compatible.map((x) => [x.label, x.name]));
  if (mix.dataset.sig !== signature) {
    mix.replaceChildren(
      new Option("统一使用 30 秒", ""),
      ...compatible.map((x) => new Option("混合 6 × 30 + 8 × 15 · " + x.label, x.name)),
    );
    mix.dataset.sig = signature;
    if (compatible.some((x) => x.name === prev)) mix.value = prev;
  }
  film("mix-box").hidden = !compatible.length;
  const a = filmPlan(),
    n = a.count;
  const mixed = !!a.shortPreset;
  film("short-price").hidden = !mixed;
  const sum =
    (mixed ? a.costs.video * 6 + a.costs.short * 8 : a.costs.video * n) +
    a.costs.text * a.text +
    a.costs.images * a.needs.length;
  const known = !!(
    a.costs.video &&
    (!mixed || a.costs.short) &&
    (!a.text || a.costs.text) &&
    (!a.needs.length || a.costs.images)
  );
  film("duration").textContent = mixed ? "6 × 30 秒 + 8 × 15 秒" : n + " 段 × " + a.seconds + " 秒";
  film("count").textContent = "上限 " + a.limit + " 次";
  film("track").replaceChildren(
    ...Array.from({ length: n }, (_, i) => element("i", mixed && i >= 4 && i < 12 ? "short" : "")),
  );
  film("breakdown").textContent =
    a.text +
    " 次文本或复核 · " +
    a.needs.length +
    " 张新图 · " +
    n +
    " 次视频" +
    (known ? " · 预计 " + Number(sum.toFixed(6)) : " · 未填全单价，按次数控制");
  const hostOf = (s) => {
    try {
      return new URL(s).host;
    } catch {
      return "待设置";
    }
  };
  film("targets").textContent = [
    "H3 " + hostOf(status?.baseUrl),
    a.text ? "分镜 " + hostOf(film("chat-url").value) : "",
    a.needs.length ? "图片 " + hostOf(film("img-url").value) : "",
    "发送已有图片 " + studioRefs().length + " 张",
  ]
    .filter(Boolean)
    .join(" · ");
  film("manual-box").hidden = !checkedFilm("manual");
  film("create").disabled = creatingFilm || !checkedFilm("consent") || !a.preset || !sessionReady;
}
function dirtyFilm() {
  film("consent").checked = false;
  queuedFilm = "";
}
function importStory() {
  const story =
    lockedExcerpt ||
    selectedDialogues().map(formatDialogue).join("\n\n") ||
    storyContext?.text ||
    manualPrompt() ||
    prompt.value;
  const next = [
    story,
    includeChar.checked && bibleText.value.trim() ? "外观设定：" + bibleText.value.trim() : "",
    focusNote.value.trim(),
    directorExtra.value.trim(),
  ]
    .filter(Boolean)
    .join("\n");
  if (!next) {
    studioNotice("请先选择对话，或直接填写剧情。", true);
    return;
  }
  if (film("story").value && film("story").value !== next && !window.confirm("替换长片页中的剧情？")) return;
  film("story").value = next;
  if (!film("title").value) film("title").value = (composerCharacter().name || next).slice(0, 24);
  if (optTotalDuration.value !== "preset") film("length").value = optTotalDuration.value;
  dirtyFilm();
  estimateFilm();
}
async function photoInputs(refs) {
  const result = [];
  for (const ref of refs) {
    if (!ref.url && !ref.file) throw Error("该参考图原图已不可用，请重新选图。");
    const img = element("img");
    const tmp = ref.file ? URL.createObjectURL(ref.file) : null;
    try {
      const src = tmp || ref.url;
      if (new URL(src, location.href).origin !== location.origin) img.crossOrigin = "anonymous";
      img.src = src;
      await img.decode();
      const ratio = Math.min(1, 1536 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * ratio));
      c.height = Math.max(1, Math.round(img.naturalHeight * ratio));
      const ctx = c.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      result.push(c.toDataURL("image/jpeg", 0.91));
    } catch {
      throw Error("无法读取参考图，请下载后从创作页重新上传。");
    } finally {
      if (tmp) URL.revokeObjectURL(tmp);
    }
  }
  return result;
}
async function drawFilmPhoto() {
  const p = filmProvider("img"),
    text = valueOfFilm("photo-prompt"),
    src = studioRefs();
  if (!p.url || !p.model || !text) throw Error("请先在「分镜与图片模型」填写图片地址、模型及图片描述。");
  if (references.length >= referenceLimit()) throw Error("当前预设没有剩余图片位。");
  let host = "";
  try {
    host = new URL(p.url).host;
  } catch {
    throw Error("图片接口地址无效，请填写完整的 HTTPS 地址。");
  }
  if (
    !window.confirm(
      "将向 " +
        host +
        " 提交一次" +
        (src.length ? src.length + " 张参考图编辑" : "文生图") +
        "，可能计费。继续？",
    )
  )
    return;
  const [filmPresetName] = JSON.parse(film("preset").value || "[null,30]");
  const targetPreset = presetChoices.find((x) => x.name === filmPresetName) || selectedPreset();
  const vertical = targetPreset
    ? targetPreset.width && targetPreset.height
      ? targetPreset.width < targetPreset.height
      : targetPreset.name.includes("portrait")
    : false;
  const session = composerSession;
  studioNotice("正在生成单张参考图，请勿重复提交。");
  const response = await fetch("/__h3/api/studio/image", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({
      ...p,
      prompt: text,
      refs: await photoInputs(src),
      vertical,
    }),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    if (response.status === 401 && status) {
      status.authRequired = true;
      status.authenticated = false;
      if (typeof stopPolling === "function") stopPolling();
      else {
        clearTimeout(pollTimer);
        pollController?.abort();
      }
      showAccess();
    }
    throw Error(err.error?.message || "图片请求失败，请核对上游状态");
  }
  const file = await readBoundedBlob(response, 12 * 1024 * 1024, "图片超过 12 MiB");
  if (!status?.authenticated || !dialog.open) return;
  const link = URL.createObjectURL(file);
  if (drawingUrl) URL.revokeObjectURL(drawingUrl);
  drawingUrl = link;
  const img = element("img");
  img.src = link;
  img.alt = "生成参考图";
  const download = element("a", "btn sm", "保存原图");
  download.href = link;
  download.download = "参考图." + file.type.split("/")[1];
  film("drawn").replaceChildren(img, download);
  if (session === composerSession && references.length < referenceLimit() && !submitting && !compilation) {
    const url = URL.createObjectURL(file);
    references.push({ url, file, objectUrl: url, role: "构图插图", label: "构图插图" });
    resetDraftKey();
    renderComposer();
    refreshThumbs();
    dirtyFilm();
    estimateFilm();
    studioNotice("参考图已加入创作页。如需长片使用，请勾选「带入创作页参考图」。");
  } else studioNotice("画面已生成，创作页状态已变化，请保存原图。");
}
async function createFilmProject() {
  if (creatingFilm || !sessionReady || !checkedFilm("consent")) return;
  creatingFilm = true;
  estimateFilm();
  try {
    const a = filmPlan(),
      refs = studioRefs();
    const title = valueOfFilm("title"),
      story = valueOfFilm("story");
    if (!title || (!story && !checkedFilm("manual"))) throw Error("请填写片名和剧情。");
    if ([a.budget, ...Object.values(a.costs)].some((x) => x < 0)) throw Error("预算和单价不能为负。");
    const chat = a.text ? filmProvider("chat") : undefined;
    const image = a.needs.length ? filmProvider("img") : undefined;
    if ([chat, image].some((p) => p && (!p.url || !p.model))) {
      film("connections").open = true;
      throw Error("请设置本次使用的分镜和图片连接，可点「载入当前分镜连接」。");
    }
    const segments = checkedFilm("manual")
      ? valueOfFilm("scripts")
          .split(/^\s*===\s*$/m)
          .map((s) => ({ prompt: s.trim().replace(/^\[切场\]\s*/, ""), cut: s.trim().startsWith("[切场]") }))
      : undefined;
    if (segments && (segments.length !== a.count || segments.some((s) => !s.prompt)))
      throw Error("请填写 " + a.count + " 段剧本，各段用单独一行 === 隔开。");
    if (!queuedFilm) queuedFilm = crypto.randomUUID();
    const id = queuedFilm;
    studioNotice("正在核对预设、素材和授权…");
    const inputs = await photoInputs(refs);
    if (queuedFilm !== id || !checkedFilm("consent")) throw Error("参数发生了变更，请重新确认。");
    const result = await post(filmEndpoint, {
      ...a,
      title,
      story,
      segments,
      chat,
      image,
      refs: inputs,
      labels: refs.map((x) => x.label || x.role),
      id,
      authorize: true,
    });
    currentProject = result.id;
    dirtyFilm();
    studioNotice("项目已登记，关页后由后台继续执行。");
    await refreshStudio();
    $(".body").scrollTop = 0;
  } finally {
    creatingFilm = false;
    estimateFilm();
  }
}

function stopStudioWatch() {
  clearTimeout(projectWatch);
  projectSeq++;
  sessionReady = false;
}
const filmTime = (s) => String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
function filmTextDownload(p, format) {
  let text = "";
  if (format === "srt") {
    text = p.subtitles;
    if (!text) throw Error("尚未填写字幕，可在各段内编辑。");
  } else
    text = [
      p.title,
      p.outline,
      ...p.clips.map((x, i) => "第 " + (i + 1) + " 段 · " + filmTime(x.start) + "\n" + x.prompt),
    ].join("\n\n");
  const url = URL.createObjectURL(new Blob(["\ufeff", text], { type: "text/plain;charset=utf-8" }));
  const a = element("a");
  a.href = url;
  a.download = p.title + "." + format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function renderFilm(p) {
  const container = film("project"),
    base = "/__h3/api/studio/projects/" + p.id + "/media/";
  const expanded = new Set(Array.from(container.querySelectorAll("details[open]"), (x) => x.dataset.id));
  const title = element("div", "field-head");
  title.append(element("strong", "", p.title), element("span", "hint", p.done + " / " + p.total + " 段"));
  const progress = element("progress");
  progress.value = p.done;
  progress.max = p.total;
  progress.setAttribute("aria-label", "拍摄进度");
  const info = element("div", "card");
  info.append(
    title,
    progress,
    element(
      "p",
      "film-info",
      p.control === "cancel" ? "正在取消…" : p.control === "pause" ? "等待在途任务结束后暂停…" : p.message,
    ),
    element(
      "p",
      "hint",
      p.source +
        " · " +
        p.preset +
        " · " +
        (p.totalSeconds || p.shotSeconds * p.total) +
        " 秒 · 请求 " +
        p.used +
        " / " +
        p.limit +
        (p.budget ? " · 预计已占 " + p.spent + " / " + p.budget : " · 按次数限制"),
    ),
  );
  if (p.report) info.append(element("p", "hint", "最近一次视觉复核 · " + p.report));
  const actions = element("div", "film-actions");
  function link(key, label, download = true) {
    const a = element("a", "btn sm", label);
    a.href = base + key + (download ? "?download" : "");
    if (download) a.download = "";
    return a;
  }
  const createPlayer = (key) => {
    const video = element("video");
    video.controls = true;
    video.playsInline = true;
    video.preload = "none";
    video.src = base + key;
    return video;
  };
  async function act(action, data = {}) {
    if (currentProject !== p.id || filmWatchBusy) return;
    filmWatchBusy = true;
    try {
      await post(filmEndpoint + "/" + p.id + "/action", { action, revision: p.revision, ...data });
      if (action === "delete") currentProject = "";
      studioNotice();
      await refreshStudio();
    } finally {
      filmWatchBusy = false;
    }
  }
  if (p.master) {
    const player = createPlayer(p.master);
    const cover = p.clips[0].takes[p.clips[0].selected]?.tail;
    if (cover) player.poster = base + cover;
    info.append(player, link(p.master, "下载完整 MP4"));
    if (cover) info.append(link(cover, "下载封面帧"));
  }
  if (p.active) actions.append(filmButton("暂停后续", () => act("pause")));
  if (p.active || p.job)
    actions.append(
      filmButton(
        "取消任务",
        () => window.confirm("尝试取消在途任务，已发生的费用不会退回。") && act("cancel"),
        "danger",
      ),
    );
  if (!p.active) {
    if (p.pending) {
      const pending = p.pending;
      info.append(element("p", "hint", "核对请求 " + pending.key + " · " + pending.kind));
      if (pending.kind === "video")
        actions.append(
          filmButton("关联上游任务号", () => {
            const id = window.prompt("请输入上游已受理的原任务号");
            if (id) return act("link", { job: id.trim() });
          }),
        );
      actions.append(
        filmButton(
          "已核对，解除冻结",
          () =>
            window.confirm("确认已查过上游记录？解除后可重新提交，可能产生额外费用。") &&
            act("ack", { confirm: true }),
          "danger",
        ),
      );
    } else {
      if (!p.master && p.phase !== "cancelled")
        actions.append(filmButton(p.job ? "继续查询" : "继续制作", () => act("resume"), "primary"));
      if (p.clips.every((c) => c.takes[c.selected] && !c.stale))
        actions.append(filmButton("仅重新合片", () => act("export"), "soft"));
      if (p.used < 100)
        actions.append(
          filmButton("追加上限", () => {
            const rawCount = window.prompt("追加多少次请求？本项目最多 100 次。", "1");
            if (rawCount === null) return;
            const count = Number(rawCount);
            if (!Number.isInteger(count) || count < 1) throw Error("请输入正整数次追加量。");
            let budget = 0;
            if (p.budget) {
              const rawBudget = window.prompt("追加多少预算？", "0");
              if (rawBudget === null) return;
              budget = Number(rawBudget);
              if (!Number.isFinite(budget) || budget < 0) throw Error("追加预算无效。");
            }
            return act("extend", { count, budget });
          }),
        );
    }
  }
  actions.append(
    filmButton("导出分镜", () => filmTextDownload(p, "txt")),
    filmButton("字幕 SRT", () => filmTextDownload(p, "srt")),
  );
  if (!p.active && !p.pending && !p.job)
    actions.append(
      filmButton(
        "删除项目",
        () => window.confirm("删除该项目的全部片段、成片和凭据？此操作不可撤销。") && act("delete"),
        "danger",
      ),
    );
  info.append(actions);
  const detail = (label, id) => {
    const d = element("details", "fold");
    d.dataset.id = id;
    d.open = expanded.has(id);
    d.append(element("summary", "", label));
    const body = element("div", "fold-body");
    d.append(body);
    return [d, body];
  };
  const [plan, body] = detail("大纲、素材与请求记录", "plan");
  body.append(
    element("p", "film-text", p.outline || "等待大纲"),
    element("p", "hint", [p.model, p.drawing].filter(Boolean).join(" · ")),
  );
  const thumbs = element("div", "film-thumbs");
  p.images.forEach((x) => {
    const a = link(x.key, "");
    a.className = "";
    const img = element("img");
    img.src = base + x.key;
    img.alt = x.label;
    a.append(img, element("span", "", x.label));
    thumbs.append(a);
  });
  body.append(thumbs);
  for (const [i, x] of p.exports.entries())
    body.append(link(x.file, "成片版本 " + (i + 1) + " · " + new Date(x.at).toLocaleString()));
  const kindNames = { text: "分镜或复核", images: "图片", video: "视频" };
  const stateNames = {
    done: "完成",
    accepted: "已接单",
    pending: "待核对",
    acknowledged: "已核对",
    linked: "已关联",
    archived: "已归档",
    failed: "失败",
    cancelled: "已取消",
    rejected: "已拒绝",
  };
  body.append(
    element(
      "p",
      "film-text",
      p.log
        .map((x) =>
          [
            kindNames[x.kind],
            x.clip >= 0 ? "第 " + (x.clip + 1) + " 段" : "",
            stateNames[x.status] || x.status,
            x.job || "",
            new Date(x.at).toLocaleTimeString(),
          ]
            .filter(Boolean)
            .join(" · "),
        )
        .join("\n"),
    ),
  );
  const overviewCol = element("div", "film-overview-col");
  overviewCol.append(info, plan);
  const clipsCol = element("div", "film-clips-col");
  const clipsHead = element("div", "film-clips-head");
  clipsHead.append(
    element("strong", "", "分镜片段"),
    element("span", "hint", p.done + " / " + p.total + " 已完成"),
  );
  const clipsGroup = element("div", "fold-group");
  clipsCol.append(clipsHead, clipsGroup);
  const editable = !p.active && !p.pending && !p.job;
  p.clips.forEach((clip, i) => {
    const take = clip.takes[clip.selected];
    const label = clip.stale
      ? "待核对"
      : take
        ? "已完成 · V" + (clip.selected + 1)
        : clip.prompt
          ? "待拍摄"
          : "待分镜";
    const d = element("details", "fold");
    d.dataset.id = "c" + i;
    d.open = expanded.has("c" + i);
    const sum = element("summary");
    const sumRow = element("span", "film-clip-summary");
    const sumTime = element("span", "film-clip-time");
    sumTime.append(
      element("span", "film-clip-idx", "#" + String(i + 1).padStart(2, "0")),
      filmTime(clip.start) + " – " + filmTime(clip.start + clip.seconds),
    );
    sumRow.append(
      sumTime,
      element("span", "film-clip-badge " + (clip.stale ? "is-warn" : take ? "is-done" : clip.prompt ? "is-ready" : ""), label),
    );
    sum.append(sumRow);
    const b = element("div", "fold-body");
    d.append(sum, b);
    if (take) {
      const video = createPlayer(take.key);
      if (take.tail) video.poster = base + take.tail;
      d.addEventListener("toggle", () => {
        if (!d.open) video.pause();
      });
      b.append(video);
      const row = element("div", "film-actions");
      row.append(link(take.key, "下载片段"));
      if (take.tail) row.append(link(take.tail, "保存尾帧"));
      b.append(row);
    }
    if (editable && (clip.takes.length > 1 || (!take && clip.takes.length))) {
      const versions = element("div", "film-actions");
      clip.takes.forEach((x, k) => {
        if (k !== clip.selected)
          versions.append(
            link(x.key, "下载 V" + (k + 1)),
            filmButton("恢复 V" + (k + 1), () => act("select", { index: i, take: k })),
          );
      });
      b.append(versions);
    }
    if (!editable) {
      b.append(element("p", "film-text", clip.prompt || "等待分镜生成"));
      clipsGroup.append(d);
      return;
    }
    if (clip.stale) b.append(filmButton("已检查，保留当前衔接", () => act("keep", { index: i }), "soft"));
    if (take && !take.tail && !take.skipFrame)
      b.append(filmButton("跳过提帧，下段切场", () => act("skip-frame", { index: i })));
    const script = element("textarea");
    script.rows = 5;
    script.value = clip.prompt;
    script.setAttribute("aria-label", "第 " + (i + 1) + " 段分镜");
    const cut = element("input");
    cut.type = "checkbox";
    cut.checked = clip.cut;
    cut.disabled = !p.inspect || i === 0;
    const tag = element("label", "check-row");
    tag.append(cut, "切场，不接上一段尾帧");
    b.append(
      script,
      tag,
      filmButton(
        take ? "重拍这一段 · 消耗额度" : "保存分镜",
        () => {
          if (take && !window.confirm("重拍本段？旧版将保留，未确认的后续衔接将停下来复核。")) return;
          return act(take ? "retake" : "edit", { index: i, prompt: script.value, cut: cut.checked, confirm: true });
        },
        "soft",
      ),
    );
    const caption = element("input");
    caption.value = clip.caption;
    caption.maxLength = 300;
    caption.placeholder = "本段字幕，如 [1-5s] 末班车到了";
    caption.setAttribute("aria-label", "第 " + (i + 1) + " 段字幕");
    b.append(
      element("div", "film-clip-divider"),
      caption,
      element("p", "hint", "不写时间则显示前 6 秒。修改后可仅重新合片，不用重拍。"),
      filmButton("保存字幕", () => act("caption", { index: i, caption: caption.value })),
    );
    clipsGroup.append(d);
  });
  container.replaceChildren(overviewCol, clipsCol);
}
async function refreshStudio(quiet = false) {
  if (!dialog.open || selectedTab !== "studio" || !status?.authenticated) return;
  const seq = ++projectSeq;
  clearTimeout(projectWatch);
  const live = () => dialog.open && selectedTab === "studio" && projectSeq === seq;
  refreshThumbs();
  setFilmPresets();
  if (!status.studioReady) {
    sessionReady = false;
    film("health").dataset.state = "unready";
    film("health").textContent =
      "后台未配置。长片需要站点口令、D1、R2 和媒体进程。可先规划，设置口令后可拉取模型和单独生图。";
    estimateFilm();
    return;
  }
  try {
    const list = await request(filmEndpoint);
    if (!live()) return;
    sessionReady = true;
    film("health").dataset.state = list.online ? "online" : "offline";
    film("health").textContent = list.online
      ? "后台最近在线 · 可关页继续"
      : "后台尚未签到 · 已提交项目将在媒体进程启动后处理";
    if (!quiet) {
      film("list").replaceChildren(
        new Option("＋ 新建长片", ""),
        ...list.items.map(
          (x) =>
            new Option(x.title + (x.active ? " · 进行中" : x.phase === "done" ? " · 已完成" : " · 待处理"), x.id),
        ),
      );
      if (currentProject && !list.items.some((x) => x.id === currentProject)) currentProject = "";
      film("list").value = currentProject;
    }
    film("editor").hidden = !!currentProject;
    film("project").hidden = !currentProject;
    if (!currentProject) {
      projectView = null;
      film("project").replaceChildren();
      return;
    }
    const p = await request(filmEndpoint + "/" + currentProject);
    if (!live() || p.id !== currentProject) return;
    if (!quiet || projectView?.revision !== p.revision || p.control !== projectView?.control) renderFilm(p);
    projectView = p;
    if (!p.active && quiet && film("list").selectedOptions[0])
      film("list").selectedOptions[0].textContent = p.title + (p.phase === "done" ? " · 已完成" : " · 待处理");
  } catch (e) {
    if (live()) studioNotice(e.message, true);
  } finally {
    if (live()) {
      estimateFilm();
      if (currentProject && projectView?.active) projectWatch = setTimeout(() => refreshStudio(true), 6000);
    }
  }
}
function initStudio() {
  const resetCustom = bindCatalog($("#custom-catalog"), customAiUrl, customAiKey, customAiModel, () => "chat");
  customAiClear.addEventListener("click", resetCustom);
  const resetChat = bindCatalog(
    film("chat-catalog"),
    film("chat-url"),
    film("chat-key"),
    film("chat-model"),
    () => "chat",
  );
  const resetImage = bindCatalog(film("img-catalog"), film("img-url"), film("img-key"), film("img-model"), () =>
    valueOfFilm("type"),
  );
  const run = (fn) => async () => {
    try {
      await fn();
    } catch (e) {
      studioNotice(e.message, true);
    }
  };
  film("refresh").onclick = () => {
    studioNotice();
    void refreshStudio();
  };
  film("list").onchange = () => {
    currentProject = film("list").value;
    projectView = null;
    film("project").replaceChildren();
    studioNotice();
    void refreshStudio();
  };
  film("editor").addEventListener("input", (e) => {
    if (e.target !== film("consent")) dirtyFilm();
    estimateFilm();
  });
  film("type").onchange = () => {
    const ark = valueOfFilm("type") === "seedream";
    film("img-url").value = ark ? "https://ark.cn-beijing.volces.com/api/v3" : "https://api.openai.com/v1";
    film("img-key").value = "";
    film("img-model").value = ark ? "doubao-seedream-5-5-261028" : "";
    resetImage();
    dirtyFilm();
    estimateFilm();
  };
  film("forget").onclick = () => {
    film("img-key").value = film("chat-key").value = "";
    resetChat();
    resetImage();
    dirtyFilm();
    estimateFilm();
  };
  film("read-chat").onclick = run(async () => {
    const conf = await readChatSettings();
    film("chat-url").value = conf.apiUrl || "";
    film("chat-key").value = conf.apiKey || "";
    film("chat-model").value = compileModel.value === "fast" && conf.fastModel ? conf.fastModel : conf.model || "";
    resetChat();
    dirtyFilm();
    estimateFilm();
  });
  film("draw").onclick = run(async () => {
    film("draw").disabled = true;
    try {
      await drawFilmPhoto();
    } finally {
      film("draw").disabled = false;
    }
  });
  film("parts").onclick = run(() => {
    const a = filmPlan();
    const text = [];
    for (const [i, part] of scriptParts.entries()) {
      const needSplit = a.seconds === 15 || (a.shortPreset && i >= 4 && i < 8);
      if (needSplit) {
        const halves = splitSubParts(part.text);
        if (halves.length !== 2)
          throw Error("第 " + (i + 1) + " 部分未包含两个完整半段。15 秒模式要求每个分部拆成两半，中文整段可选择 30 秒。");
        text.push(...halves);
      } else {
        text.push(part.text);
      }
    }
    if (!text.length || text.length !== a.count)
      throw Error("分部数量不匹配。15 秒模式要求每个分部有两个完整半段，中文整段可选择 30 秒。");
    film("scripts").value = text.join("\n===\n");
    dirtyFilm();
    estimateFilm();
  });
  film("create").onclick = run(createFilmProject);
  film("import").onclick = importStory;
  $("#to-studio").onclick = () => {
    currentProject = "";
    selectTab("studio");
    importStory();
  };
}
