export const ADDON_VERSION = "1.1.0";

const DRAWER_STYLES = `
  :host {
    all: initial;
    color-scheme: dark;
    --surface: #181e21;
    --field: #101618;
    --raised: #222b2e;
    --line: #3c494b;
    --text: #eef4f2;
    --muted: #afc1be;
    --accent: #9be6d0;
    --accent-text: #0d2922;
    --error: #ffb4a7;
    font: 400 14px/1.45 system-ui, sans-serif;
    color: var(--text);
  }
  *, *::before, *::after { box-sizing: border-box; }
  [hidden] { display: none !important; }
  button, input, select, textarea { font: inherit; color: inherit; }
  button, a, .photo { -webkit-tap-highlight-color: transparent; }
  button, a.secondary, .photo { cursor: pointer; }
  button:disabled, .photo.disabled { cursor: default; opacity: .56; }
  :focus-visible, .photo:focus-within { outline: 2px solid var(--accent); outline-offset: 3px; }
  .trigger {
    position: fixed;
    inset-inline-end: max(14px, env(safe-area-inset-right));
    bottom: calc(76px + env(safe-area-inset-bottom, 0px));
    z-index: 2147483000;
    min-height: 46px;
    padding: 0 14px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    background: var(--surface);
    color: var(--text);
    border: 1px solid #5e8078;
    border-radius: 999px;
    box-shadow: 0 4px 18px #07161455;
    font-weight: 700;
  }
  #badge {
    min-width: 21px;
    padding: 1px 5px;
    border-radius: 999px;
    background: var(--accent);
    color: var(--accent-text);
    font-size: 12px;
    text-align: center;
  }
  dialog {
    position: fixed;
    inset: auto 0 0;
    margin: 0;
    padding: 0;
    width: 100%;
    max-width: none;
    max-height: 92vh;
    max-height: 92dvh;
    overflow: hidden;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: 20px 20px 0 0;
    box-shadow: 0 12px 40px #0007;
  }
  dialog[open] { display: flex; flex-direction: column; }
  dialog::backdrop { background: #060c10aa; }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px max(14px, env(safe-area-inset-right)) 8px max(14px, env(safe-area-inset-left));
    border-bottom: 1px solid var(--line);
    min-height: 62px;
  }
  h2, h3, p { margin: 0; }
  h2 { font-size: 19px; font-weight: 700; }
  .close, .remove {
    width: 44px;
    height: 44px;
    background: transparent;
    border: 0;
    border-radius: 8px;
    font-size: 24px;
  }
  .close:hover { background: var(--raised); }
  .body {
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 12px max(14px, env(safe-area-inset-right)) calc(16px + env(safe-area-inset-bottom, 0px))
      max(14px, env(safe-area-inset-left));
  }
  .tabs { display: grid; grid-template-columns: 1fr 1fr; border-bottom: 1px solid var(--line); margin-bottom: 15px; }
  .tabs button {
    min-height: 44px;
    background: transparent;
    color: var(--muted);
    border: 0;
    border-bottom: 2px solid transparent;
    font-weight: 650;
  }
  .tabs [aria-selected="true"] { color: var(--accent); border-bottom-color: var(--accent); }
  form { display: grid; gap: 8px; }
  label, .reference-label { font-weight: 650; }
  input:not([type=file]), select, textarea {
    min-height: 44px;
    width: 100%;
    min-width: 0;
    padding: 10px;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--field);
    font-size: 16px;
  }
  textarea { resize: vertical; }
  .hint { color: var(--muted); font-size: 13px; font-weight: 400; overflow-wrap: anywhere; }
  #preset-info { margin-bottom: 3px; }
  .chips, .actions, .compiler { display: flex; flex-wrap: wrap; gap: 7px; }
  .compiler select { width: auto; padding-block: 6px; }
  .chip, .secondary, .primary {
    min-height: 44px;
    padding: 7px 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--raised);
    font-weight: 650;
    color: var(--text);
  }
  .chip { color: var(--accent); }
  .primary { color: var(--accent-text); background: var(--accent); border-color: transparent; }
  .generate, #unlock .primary { margin-top: 6px; }
  .reference-label { display: flex; justify-content: space-between; align-items: baseline; margin-top: 3px; }
  .refs { display: grid; grid-template-columns: repeat(auto-fill, minmax(82px, 1fr)); gap: 8px; }
  .refs:empty { display: none; }
  #add-avatar { justify-self: start; }
  .ref {
    position: relative;
    aspect-ratio: 1;
    overflow: hidden;
    border-radius: 8px;
    background: var(--field);
    border: 1px solid var(--line);
  }
  .ref img { width: 100%; height: 100%; object-fit: cover; }
  .ref-placeholder { display: grid; place-items: center; height: 100%; color: var(--muted); }
  .ref-number { position: absolute; inset: auto 4px 4px; font-size: 12px; padding: 2px 4px; }
  .ref-number, .remove { color: white; background: #131a1edb; border-radius: 6px; }
  .remove { position: absolute; inset: 0 0 auto auto; }
  .remove:focus-visible { outline-offset: -3px; }
  .photo { position: relative; display: grid; place-items: center; margin-top: 2px; }
  .photo input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: inherit; }
  .notice { margin-top: 12px; color: var(--accent); }
  .error { color: var(--error); overflow-wrap: anywhere; }
  #jobs { display: grid; gap: 12px; }
  .job { min-width: 0; display: grid; gap: 8px; padding: 12px; border: 1px solid var(--line); border-radius: 10px; }
  .job-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .job h3 { font-size: 14px; overflow-wrap: anywhere; }
  .state { flex: none; font-size: 12px; color: var(--accent); }
  .state.error { color: var(--error); }
  .job-prompt { color: var(--muted); overflow-wrap: anywhere; white-space: pre-wrap; }
  video { display: block; width: 100%; min-height: 80px; max-height: 52vh; background: #0a1012; border-radius: 6px; }
  a.secondary { display: inline-flex; align-items: center; text-decoration: none; }
  @media (min-width: 640px) {
    dialog { inset: 0 0 0 auto; width: min(460px, 100vw); max-height: none; height: 100%; border-radius: 16px 0 0 16px; }
    header { padding-inline: 18px; }
    .body { padding-inline: 18px; }
    .trigger { bottom: max(24px, env(safe-area-inset-bottom)); right: 24px; }
  }
`;

const INLINE_STYLES = `
  :host { all: initial; display: inline-flex; vertical-align: middle; }
  button {
    all: unset;
    box-sizing: border-box;
    cursor: pointer;
    min-width: 34px;
    min-height: 30px;
    padding: 2px 6px;
    border: 1px solid #65847c;
    border-radius: 6px;
    background: #202b2c;
    color: #ecf8f4;
    font: 600 12px/1.25 system-ui, sans-serif;
    text-align: center;
  }
  button:hover, button:focus-visible { outline: 2px solid #9be6d0; outline-offset: 1px; }
  @media (pointer: coarse) { button { min-height: 44px; min-width: 44px; } }
`;

const DRAWER_HTML = `
    <style>${DRAWER_STYLES}</style>
    <button class="trigger" type="button" aria-haspopup="dialog">🎬 H3 <span id="badge" hidden></span></button>
    <dialog aria-labelledby="title">
      <header><h2 id="title">H3 视频</h2><button class="close" type="button" aria-label="关闭" autofocus>×</button></header>
      <div class="body">
        <p id="loading" role="status">正在连接 H3…</p>
        <button class="secondary" id="retry" type="button" hidden>重试</button>
        <form id="unlock" hidden>
          <label for="passphrase">访问口令</label>
          <input id="passphrase" type="password" autocomplete="current-password" required>
          <button class="primary" type="submit">解锁</button>
        </form>
        <div id="workspace" hidden>
          <div class="tabs" role="tablist" aria-label="H3 视频">
            <button id="compose-tab" type="button" role="tab" aria-controls="compose" aria-selected="true">生成</button>
            <button id="library-tab" type="button" role="tab" aria-controls="library" aria-selected="false" tabindex="-1">成片</button>
          </div>
          <section id="compose" role="tabpanel" aria-labelledby="compose-tab">
            <form id="job-form">
              <label for="preset">视频预设</label>
              <select id="preset" required></select>
              <p class="hint" id="preset-info" hidden></p>
              <label for="prompt">提示词</label>
              <textarea id="prompt" rows="4" placeholder="描述画面、动作或镜头"></textarea>
              <div class="compiler">
                <button class="secondary" id="compile" type="button">✨ AI 生成分镜</button>
                <select id="compile-model" aria-label="AI 分镜模型">
                  <option value="current">当前模型</option>
                  <option value="fast">快速模型</option>
                </select>
                <button class="secondary" id="undo-compile" type="button" hidden>撤销</button>
              </div>
              <div class="chips" id="mentions" hidden></div>
              <div class="reference-label"><span>参考图</span><span class="hint" id="ref-count"></span></div>
              <div id="refs" class="refs"></div>
              <button class="secondary" id="add-avatar" type="button" hidden>带入角色头像</button>
              <label class="photo secondary" id="photo-label">从相册选图<input id="photos" type="file" accept="image/*" multiple aria-label="从相册选图"></label>
              <button class="primary generate" id="generate" type="submit">生成视频</button>
            </form>
          </section>
          <section id="library" role="tabpanel" aria-labelledby="library-tab" hidden>
            <p class="hint" id="empty">这里会显示生成任务和已保存的成片。</p>
            <div id="jobs"></div>
          </section>
        </div>
        <p class="notice" id="notice" role="status" aria-live="polite" hidden></p>
      </div>
    </dialog>`;

export const ADDON_JS = String.raw`
(() => {
  "use strict";
  const rootId = "rph-h3-addon-root";
  if (!document.body || document.getElementById(rootId)) return;

  const host = document.createElement("div");
  host.id = rootId;
  const ui = host.attachShadow({ mode: "open" });
  ui.innerHTML = ${JSON.stringify(DRAWER_HTML)};
  document.body.append(host);

  const $ = (selector) => ui.querySelector(selector);
  const dialog = $("dialog");
  const trigger = $(".trigger");
  const badge = $("#badge");
  const notice = $("#notice");
  const unlockForm = $("#unlock");
  const passphrase = $("#passphrase");
  const jobForm = $("#job-form");
  const presetInput = $("#preset");
  const prompt = $("#prompt");
  const photos = $("#photos");
  const submit = $("#generate");
  const compileButton = $("#compile");
  const compileModel = $("#compile-model");
  const undoCompile = $("#undo-compile");
  const mentions = $("#mentions");
  const addAvatar = $("#add-avatar");
  const historyKey = "rph-h3-jobs-v1";
  const modelChoiceKey = "rph-h3-compile-model";
  const imageMention = /@图片([0-9]+)/g;
  const directorPrompt = [
    "你是 MiniMax H3 视频导演。只输出可直接提交的中文视频提示词，使用纯文本，不要 Markdown 标题、加粗、代码围栏或解释。",
    "严格匹配给定的预设时长和画幅。用连贯的时间段安排镜头，15 秒安排 3–4 镜，30 秒安排 5–7 镜。",
    "竖屏 9:16 强调纵向构图和近景，横屏 16:9 强调场面调度和空间纵深。",
    "明确主体与环境、光源方向和质感。每镜只安排一种明确的运镜，写出视线、微表情和呼吸，保持动作和空间位置连贯。按场景安排环境声、音效或简短对白。",
    "有参考图时只使用清单里的 @图片 标签，按插图、角色头像等标签的用途取用。没有参考图时不要写任何图片标签。不要编造标签。",
    "把场景素材当作叙事参考。优先落实当前提示词的画面要求，前情只用于保持连续。",
  ].join("\n");
  const localJobs = new Map();
  const libraryJobs = new Map();
  const rendered = new Map();
  const jobActions = new Set();
  const libraryDeletes = new Set();
  const active = (job) => job.status === "pending" || job.status === "running";
  const mediaPath = (id) => "/__h3/media/" + id;
  const maxImageBytes = 20 * 1024 * 1024;
  let status = null;
  let statusRequest;
  let presetRequest;
  let libraryRequest;
  let presetChoices = [];
  let preferredPreset = "";
  let references = [];
  let storyContext = null;
  let optionalAvatar = null;
  let compilation = null;
  let previousPrompt = null;
  let selectedTab = "compose";
  let submitting = false;
  let draftKey = null;
  let pollTimer;
  let pollController;
  let lastLibraryRead = 0;
  let lastTrigger = null;
  const videoObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting || !dialog.open || selectedTab !== "library" || !status?.authenticated) continue;
      const video = entry.target;
      videoObserver.unobserve(video);
      if (video.dataset.poster) video.poster = video.dataset.poster;
      video.src = video.dataset.src;
    }
  }, { root: $(".body"), rootMargin: "100px" });

  function showNotice(text, isError = false) {
    notice.textContent = text;
    notice.hidden = !text;
    notice.classList.toggle("error", isError);
  }

  async function request(path, options) {
    const response = await fetch("/__h3/api" + path, { credentials: "same-origin", ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error?.message || "请求失败（" + response.status + "）");
      error.status = response.status;
      if (error.status === 401 && path !== "/auth" && status) {
        status.authRequired = true;
        status.authenticated = false;
        clearTimeout(pollTimer);
        pollController?.abort();
        showAccess();
      }
      throw error;
    }
    return data;
  }

  function post(path, body) {
    return request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  function showAccess() {
    const needsUnlock = Boolean(status?.authRequired && !status.authenticated);
    $("#loading").hidden = Boolean(status);
    $("#retry").hidden = true;
    unlockForm.hidden = !needsUnlock;
    $("#workspace").hidden = !status || needsUnlock;
    if (needsUnlock) {
      videoObserver.disconnect();
      for (const video of ui.querySelectorAll("video[src]")) {
        video.pause();
        video.removeAttribute("src");
        video.removeAttribute("poster");
        video.load();
      }
    }
  }

  function refreshStatus() {
    if (statusRequest) return statusRequest;
    statusRequest = request("/status").then((data) => {
      status = data;
      showAccess();
      if (status.authenticated) {
        schedulePoll(0);
        if (dialog.open) void prepareWorkspace();
      }
    }).catch((error) => {
      if (dialog.open) {
        $("#loading").hidden = true;
        $("#retry").hidden = false;
        showNotice(error.message, true);
      }
    }).finally(() => { statusRequest = null; });
    return statusRequest;
  }

  async function prepareWorkspace() {
    if (selectedTab === "library") {
      renderLibrary();
      schedulePoll();
      return refreshLibrary(true);
    }
    if (!status?.cardConfigured) {
      showNotice("H3 服务尚未配置，请联系管理员。", true);
      return;
    }
    if (presetChoices.length || presetRequest) return presetRequest;
    submit.textContent = "正在加载预设…";
    presetRequest = request("/presets").then((data) => {
      presetChoices = (data.presets || []).filter((item) => item.available && item.inputKind !== "video");
      const mobilePreset = matchMedia("(max-width: 639px)").matches &&
        presetChoices.find((item) => ["standard_portrait", "easy_15_portrait"].includes(item.name));
      const fallback = (mobilePreset || presetChoices[0])?.name || "";
      presetInput.replaceChildren(...presetChoices.map((item) => new Option(item.label, item.name)));
      presetInput.value = presetChoices.some((item) => item.name === preferredPreset) ? preferredPreset : fallback;
      if (!presetChoices.length) showNotice("当前没有可用的生成预设。", true);
      else if (references.length > referenceLimit()) showNotice("请移除超出该预设上限的参考图。", true);
    }).catch((error) => {
      showNotice(error.message, true);
      $("#retry").hidden = error.status === 401;
    }).finally(() => {
      presetRequest = null;
      renderComposer();
    });
    return presetRequest;
  }

  function selectTab(tab, focus = false) {
    selectedTab = tab;
    showNotice("");
    for (const name of ["compose", "library"]) {
      const selected = name === tab;
      const button = $("#" + name + "-tab");
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
      $("#" + name).hidden = !selected;
      if (selected && focus) button.focus();
    }
    if (tab === "compose") {
      videoObserver.disconnect();
      for (const video of ui.querySelectorAll("video")) video.pause();
    }
    if (status?.authenticated) void prepareWorkspace();
  }

  function openDrawer(tab, source) {
    if (!dialog.open) {
      lastTrigger = source || trigger;
      dialog.showModal();
      trigger.setAttribute("aria-expanded", "true");
    }
    selectTab(tab);
    if (!status) void refreshStatus();
  }

  trigger.addEventListener("click", () => openDrawer("compose", trigger));
  $(".close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const area = dialog.getBoundingClientRect();
    if (event.clientX < area.left || event.clientX > area.right || event.clientY < area.top || event.clientY > area.bottom) {
      dialog.close();
    }
  });
  dialog.addEventListener("close", () => {
    stopCompilation();
    trigger.setAttribute("aria-expanded", "false");
    videoObserver.disconnect();
    for (const video of ui.querySelectorAll("video")) video.pause();
    if (lastTrigger?.isConnected) lastTrigger.focus();
    else trigger.focus();
  });
  trigger.setAttribute("aria-expanded", "false");
  $("#retry").addEventListener("click", () => {
    $("#retry").hidden = true;
    if (status) void prepareWorkspace();
    else {
      $("#loading").hidden = false;
      void refreshStatus();
    }
  });
  for (const tab of ["compose", "library"]) {
    $("#" + tab + "-tab").addEventListener("click", () => selectTab(tab));
  }
  $(".tabs").addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const tab = event.key === "Home" ? "compose" : event.key === "End" ? "library" :
      selectedTab === "compose" ? "library" : "compose";
    selectTab(tab, true);
  });

  unlockForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = unlockForm.querySelector("button");
    if (button.disabled) return;
    button.disabled = true;
    showNotice("");
    try {
      await post("/auth", { passphrase: passphrase.value });
      passphrase.value = "";
      await refreshStatus();
      if (status?.authenticated) $("#" + selectedTab + "-tab").focus();
    } catch (error) {
      showNotice(error.message, true);
      passphrase.focus();
    } finally {
      button.disabled = false;
    }
  });

  function loadHistory() {
    try {
      const history = JSON.parse(localStorage.getItem(historyKey) || "[]");
      if (Array.isArray(history)) {
        for (const job of history) {
          if (Number.isSafeInteger(job?.id) && job.id > 0) localJobs.set(job.id, job);
        }
      }
    } catch {}
  }

  function writeHistory() {
    const items = Array.from(localJobs.values()).sort((a, b) => b.id - a.id);
    const kept = items.filter(active).concat(items.filter((job) => !active(job)).slice(0, 60));
    for (const job of localJobs.values()) {
      if (!kept.includes(job)) localJobs.delete(job.id);
    }
    try { localStorage.setItem(historyKey, JSON.stringify(kept)); } catch {}
  }

  function updateJob(data, fallbackPayload) {
    const job = data.job;
    const previous = localJobs.get(job.id);
    const updated = {
      ...previous,
      id: job.id,
      status: job.status,
      progress: job.progress || "",
      error: job.error || "",
      preset: job.preset || job.workflow_id || previous?.preset || fallbackPayload?.preset || "",
      prompt: job.prompt ?? previous?.prompt ?? fallbackPayload?.prompt ?? "",
      createdAt: job.created_at || previous?.createdAt || new Date().toISOString(),
      hasVideo: Boolean(job.has_video),
      hasPoster: Boolean(job.has_poster),
      persisted: data.persisted ?? previous?.persisted ?? false,
      input: previous?.input || fallbackPayload,
    };
    localJobs.set(job.id, updated);
    writeHistory();
  }

  function refreshLibrary(force = false) {
    if (libraryRequest) return libraryRequest;
    if (!status?.authenticated || !status.r2Enabled || (!force && Date.now() - lastLibraryRead < 12000)) {
      return Promise.resolve();
    }
    lastLibraryRead = Date.now();
    libraryRequest = request("/library").then((data) => {
      libraryJobs.clear();
      for (const item of data.items || []) {
        if (!Number.isSafeInteger(item.h3JobId) || libraryDeletes.has(item.h3JobId)) continue;
        libraryJobs.set(item.h3JobId, {
          id: item.h3JobId, status: "done", persisted: true, hasVideo: true,
          hasPoster: item.hasPoster, prompt: item.prompt, preset: item.preset, createdAt: item.createdAt,
        });
      }
      renderLibrary();
    }).catch((error) => {
      if (force && dialog.open && selectedTab === "library") showNotice(error.message, true);
    }).finally(() => {
      libraryDeletes.clear();
      libraryRequest = null;
    });
    return libraryRequest;
  }

  function schedulePoll(delay = 4000) {
    clearTimeout(pollTimer);
    const visibleLibrary = dialog.open && selectedTab === "library" && status?.r2Enabled;
    if (document.hidden || !status?.authenticated || pollController ||
        (!visibleLibrary && !Array.from(localJobs.values()).some(active))) return;
    pollTimer = setTimeout(poll, delay);
  }

  async function poll() {
    if (document.hidden || !status?.authenticated || pollController) return;
    pollController = new AbortController();
    try {
      const pendingJobs = Array.from(localJobs.values()).filter(active);
      await Promise.all(pendingJobs.map(async (job) => {
        if (jobActions.has(job.id)) return;
        try {
          const data = await request("/jobs/" + job.id, { signal: pollController.signal });
          // A cancel/delete may have completed during this poll.
          if (localJobs.get(job.id) === job && !jobActions.has(job.id)) updateJob(data);
        } catch (error) {
          if (error.status === 404 && localJobs.get(job.id) === job && !jobActions.has(job.id)) {
            localJobs.set(job.id, { ...job, status: "expired" });
            writeHistory();
          }
        }
      }));
      renderLibrary();
      if (!document.hidden && dialog.open && selectedTab === "library") void refreshLibrary();
    } finally {
      pollController = null;
      schedulePoll();
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      clearTimeout(pollTimer);
      pollController?.abort();
    } else {
      schedulePoll(0);
    }
  });

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
  }

  function resetDraftKey() { draftKey = null; }

  function selectedPreset() {
    return presetChoices.find((item) => item.name === presetInput.value);
  }

  function referenceLimit() {
    return selectedPreset()?.maxImages ?? 9;
  }

  function removeReferences(start = 0, count = references.length) {
    for (const ref of references.splice(start, count)) {
      if (ref.objectUrl) URL.revokeObjectURL(ref.objectUrl);
    }
    resetDraftKey();
  }

  function mentionFor(index) { return "@图片" + (index + 1); }

  function hasSceneDescription(text) {
    return [...text.replace(imageMention, " ").trim()].length >= 2;
  }

  function renderComposer() {
    const preset = selectedPreset();
    const busy = submitting || Boolean(compilation);
    const tooManyRefs = references.length > referenceLimit();
    const info = $("#preset-info");
    info.textContent = preset?.description || "";
    info.hidden = !info.textContent;
    $("#ref-count").textContent = references.length + " / " + referenceLimit();
    submit.disabled = busy || !preset || tooManyRefs;
    if (!presetRequest) submit.textContent = submitting ? "正在提交…" : "生成视频";
    presetInput.disabled = busy || !preset;
    prompt.disabled = busy;
    photos.disabled = busy || references.length >= referenceLimit();
    $("#photo-label").classList.toggle("disabled", photos.disabled);
    compileButton.textContent = compilation ? "停止生成" : "✨ AI 生成分镜";
    compileButton.disabled = !compilation && (submitting || !preset || tooManyRefs);
    compileModel.disabled = busy;
    undoCompile.hidden = previousPrompt === null;
    undoCompile.disabled = busy;
    addAvatar.hidden = !optionalAvatar || references.some((ref) => ref.url === optionalAvatar.url);
    addAvatar.disabled = busy || references.length >= referenceLimit();

    mentions.hidden = !references.length;
    mentions.replaceChildren(...references.map((_, index) => {
      const mention = mentionFor(index);
      const chip = element("button", "chip", mention);
      chip.type = "button";
      chip.dataset.mention = mention;
      chip.disabled = busy;
      return chip;
    }));

    const previews = references.map((ref, index) => {
      const name = mentionFor(index).slice(1);
      const captionText = ref.label ? name + " " + ref.label : name;
      const image = ref.url ? element("img") : element("span", "ref-placeholder", "已上传");
      if (ref.url) {
        image.src = ref.url;
        image.alt = captionText;
      }
      const caption = element("span", "ref-number", captionText);
      const remove = element("button", "remove", "×");
      remove.type = "button";
      remove.disabled = busy;
      remove.setAttribute("aria-label", "移除" + name);
      remove.addEventListener("click", () => {
        removeReferences(index, 1);
        renderComposer();
      });
      const figure = element("div", "ref");
      figure.append(image, caption, remove);
      return figure;
    });
    $("#refs").replaceChildren(...previews);
  }

  function promptEdited() {
    previousPrompt = null;
    undoCompile.hidden = true;
    resetDraftKey();
  }

  prompt.addEventListener("input", promptEdited);
  presetInput.addEventListener("change", () => {
    preferredPreset = presetInput.value;
    resetDraftKey();
    renderComposer();
    if (references.length > referenceLimit()) showNotice("请移除超出该预设上限的参考图。", true);
    else showNotice("");
  });
  mentions.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-mention]");
    if (!chip || chip.disabled) return;
    const start = prompt.selectionStart;
    const end = prompt.selectionEnd;
    const separator = start > 0 && !/\s/.test(prompt.value[start - 1]) ? " " : "";
    prompt.setRangeText(separator + chip.dataset.mention + " ", start, end, "end");
    promptEdited();
    prompt.focus();
  });
  addAvatar.addEventListener("click", () => {
    if (addAvatar.hidden || addAvatar.disabled) return;
    references.push(optionalAvatar);
    resetDraftKey();
    renderComposer();
    showNotice("");
  });
  photos.addEventListener("change", () => {
    const files = Array.from(photos.files || []);
    const available = Math.max(0, referenceLimit() - references.length);
    const valid = files.filter((file) => file.size <= maxImageBytes);
    for (const file of valid.slice(0, available)) {
      const url = URL.createObjectURL(file);
      references.push({ file, url, objectUrl: url });
    }
    photos.value = "";
    resetDraftKey();
    renderComposer();
    if (valid.length < files.length) showNotice("单张参考图最大为 20 MB。", true);
    else if (valid.length > available) showNotice("已添加至当前预设的图片上限。");
    else showNotice("");
  });

  function readChatSettings() {
    const storage = window.RPHubStorage;
    if (typeof storage?.getStoredValue === "function") return storage.getStoredValue("settings");
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("RPHubDB", 1);
      let missing = false;
      open.onupgradeneeded = () => {
        // RP-Hub owns the schema. Abort so a settings read never creates a database.
        missing = true;
        open.transaction.abort();
      };
      open.onerror = () => missing ? resolve(undefined) : reject(open.error);
      open.onblocked = () => reject(new Error("RP-Hub 数据库暂时不可用。"));
      open.onsuccess = () => {
        const db = open.result;
        try {
          if (!db.objectStoreNames.contains("store")) {
            resolve(undefined);
            return;
          }
          const read = db.transaction("store", "readonly").objectStore("store").get("rp_hub_settings");
          read.onsuccess = () => resolve(read.result);
          read.onerror = () => reject(read.error);
        } catch (error) {
          reject(error);
        } finally {
          db.close();
        }
      };
    });
  }

  function chatEndpoint(apiUrl) {
    if (!apiUrl) throw new Error("请先在 RP-Hub 设置中填写聊天 API 地址。");
    try {
      const root = apiUrl.replace(/\/+$/, "");
      const endpoint = new URL(root + (/\/v1$/i.test(root) ? "" : "/v1") + "/chat/completions", location.href);
      if (/^(?:https?:\/\/|\/)/i.test(apiUrl) && /^https?:$/.test(endpoint.protocol) &&
          !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash &&
          !/^\/__h3(?:\/|$)/.test(decodeURIComponent(endpoint.pathname))) return endpoint.href;
    } catch {}
    throw new Error("请在 RP-Hub 设置中填写有效的聊天 API 基础地址。");
  }

  function presetAspect(preset) {
    const explicit = preset.label.match(/\d+\s*[:：]\s*\d+/);
    if (explicit) return explicit[0].replace(/\s/g, "").replace("：", ":");
    const { width, height } = preset;
    if (width > 0 && height > 0) {
      if (width === height) return "1:1";
      if (Math.abs(Math.min(width, height) / Math.max(width, height) - 9 / 16) < 0.015) {
        return width < height ? "竖屏 9:16" : "横屏 16:9";
      }
      return width + ":" + height;
    }
    if (preset.label.includes("竖屏") || preset.name.endsWith("_portrait")) return "竖屏 9:16";
    if (preset.label.includes("横屏")) return "横屏 16:9";
    return "";
  }

  function compilationInput(preset) {
    const aspect = presetAspect(preset);
    const lines = [
      "目标预设：" + preset.label,
      "时长：" + preset.defaultSeconds + " 秒",
      aspect && "画幅：" + aspect,
      "参考图：" + (references.map((ref, index) => mentionFor(index) + " " + (ref.label || "参考图")).join("、") || "无"),
    ];
    if (storyContext?.preceding.length) lines.push("前情（按时间顺序）：\n" + storyContext.preceding.join("\n"));
    if (storyContext?.text && storyContext.text !== prompt.value.trim()) lines.push("当前消息剧情：\n" + storyContext.text);
    if (prompt.value.trim()) lines.push("当前提示词：\n" + prompt.value.trim());
    return lines.filter(Boolean).join("\n");
  }

  function cleanCompiledPrompt(content) {
    const raw = typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => {
      if (typeof part === "string") return part;
      if (part?.type && !["text", "output_text"].includes(part.type)) return "";
      const text = part?.text ?? part?.content;
      return typeof text === "string" ? text : "";
    }).join("") : "";
    let text = raw.replace(/<(think|cot)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<(?:think|cot)\b[^>]*>[\s\S]*$/i, "").trim();
    const closingQuote = { '"': '"', "'": "'", "“": "”", "‘": "’", "「": "」", "『": "』" };
    while (text.length > 1) {
      const fence = text.match(/^\x60{3,}(?:[\w-]*[ \t]*\r?\n)?([\s\S]*?)\x60{3,}$/);
      if (fence) text = fence[1].trim();
      else if (closingQuote[text[0]] === text.at(-1)) text = text.slice(1, -1).trim();
      else break;
    }
    return text;
  }

  function stopCompilation() {
    if (!compilation) return;
    const { controller, timer } = compilation;
    compilation = null;
    clearTimeout(timer);
    controller.abort();
    renderComposer();
  }

  async function compilePrompt() {
    if (compilation) {
      stopCompilation();
      showNotice("已停止生成。");
      return;
    }
    const preset = selectedPreset();
    if (compileButton.disabled || !preset) return;
    if (!storyContext?.text && !prompt.value.replace(imageMention, "").trim() &&
        !references.length && !storyContext?.preceding.length) {
      showNotice("请先输入画面描述或添加参考图。", true);
      prompt.focus();
      return;
    }
    const controller = new AbortController();
    const current = { controller, timer: setTimeout(() => {
      stopCompilation();
      showNotice("AI 生成分镜超时（60 秒），请重试。", true);
    }, 60_000) };
    compilation = current;
    renderComposer();
    showNotice("");
    try {
      let settings;
      try {
        settings = await readChatSettings();
      } catch {
        throw new Error("无法读取 RP-Hub 聊天设置，请打开 RP-Hub 设置检查后重试。");
      }
      if (compilation !== current) return;
      const s = settings || {};
      const endpoint = chatEndpoint((s.apiUrl || s.customApiUrl || "").trim());
      const apiKey = (s.apiKey || s.apiProviderKeys?.[s.apiProviderId] || "").trim();
      const chatModel = (s.model || s.qualityModel || "").trim();
      const fastModel = (s.fastModel || "").trim();
      if (!chatModel) throw new Error("请先在 RP-Hub 设置中选择聊天模型。");
      const useFast = compileModel.value === "fast" && fastModel && fastModel !== chatModel;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: "Bearer " + apiKey } : {}) },
        credentials: "omit",
        redirect: "error",
        signal: controller.signal,
        body: JSON.stringify({
          model: useFast ? fastModel : chatModel,
          temperature: 0.7,
          stream: false,
          messages: [
            { role: "system", content: directorPrompt },
            { role: "user", content: compilationInput(preset) },
          ],
        }),
      }).catch(() => { throw new Error("无法连接 RP-Hub 聊天 API，请检查地址、网络和服务的跨域设置。"); });
      if (response.status === 401 || response.status === 403) {
        throw new Error(apiKey ? "聊天 API 拒绝访问，请检查 RP-Hub 的 API 密钥和模型权限。"
          : "聊天 API 需要授权，请先在 RP-Hub 设置中填写 API 密钥。");
      }
      if (!response.ok) throw new Error("RP-Hub 聊天 API 请求失败（HTTP " + response.status + "）。");
      const data = await response.json().catch(() => null);
      if (compilation !== current) return;
      if (data?.error) throw new Error("RP-Hub 聊天 API 返回错误，请检查模型和 API 设置。");
      const text = cleanCompiledPrompt(data?.choices?.[0]?.message?.content);
      if (!hasSceneDescription(text)) throw new Error("聊天模型未返回可用的分镜提示词，请重试。");
      const allowedMentions = new Set(references.map((_, index) => mentionFor(index)));
      if (Array.from(text.matchAll(imageMention)).some(([mention]) => !allowedMentions.has(mention))) {
        throw new Error("分镜引用了未添加的参考图，请重试。");
      }
      previousPrompt = prompt.value;
      prompt.value = text;
      resetDraftKey();
    } catch (error) {
      if (compilation === current) showNotice(error.message, true);
    } finally {
      if (compilation === current) {
        clearTimeout(current.timer);
        compilation = null;
        renderComposer();
      }
    }
  }

  try {
    if (localStorage.getItem(modelChoiceKey) === "fast") compileModel.value = "fast";
  } catch {}
  compileModel.addEventListener("change", () => {
    try { localStorage.setItem(modelChoiceKey, compileModel.value); } catch {}
  });
  compileButton.addEventListener("click", compilePrompt);
  undoCompile.addEventListener("click", () => {
    if (previousPrompt === null || undoCompile.disabled) return;
    prompt.value = previousPrompt;
    promptEdited();
    prompt.focus();
  });

  async function upload(ref) {
    if (ref.uploaded) return ref.uploaded;
    let result;
    const url = ref.url ? new URL(ref.url, location.href) : null;
    if (!ref.file && url?.protocol === "https:" && url.origin !== location.origin) {
      result = await post("/uploads", { imageUrl: url.href, kind: "image" });
    } else {
      let file = ref.file;
      if (!file) {
        const image = await fetch(url.href);
        if (!image.ok || !image.body || !/^image\//i.test(image.headers.get("Content-Type") || "")) {
          await image.body?.cancel();
          throw new Error("无法读取参考图。");
        }
        const reader = image.body.getReader();
        const parts = [];
        let size = 0;
        try {
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.byteLength;
            if (size > maxImageBytes) throw new Error("单张参考图最大为 20 MB。");
            parts.push(part.value);
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        file = new Blob(parts, { type: image.headers.get("Content-Type") });
      }
      if (file.size > maxImageBytes) throw new Error("单张参考图最大为 20 MB。");
      const form = new FormData();
      form.set("kind", "image");
      form.set("file", file, file.name || "reference");
      result = await request("/uploads", { method: "POST", body: form });
    }
    if (!result.ref) throw new Error("H3 未返回参考素材。");
    ref.uploaded = result.ref;
    return ref.uploaded;
  }

  jobForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submitting || submit.disabled) return;
    const text = prompt.value.trim();
    if (!hasSceneDescription(text)) {
      showNotice("请至少输入 2 个字的画面描述，或先点「AI 生成分镜」补全。", true);
      prompt.focus();
      return;
    }
    submitting = true;
    renderComposer();
    try {
      if (!draftKey) draftKey = crypto.randomUUID();
      const images = [];
      for (let index = 0; index < references.length; index++) {
        showNotice("正在准备图片 " + (index + 1) + " / " + references.length + "…");
        images.push(await upload(references[index]));
      }
      showNotice("正在提交任务…");
      const payload = { preset: presetInput.value, prompt: text, images };
      const data = await post("/jobs", { ...payload, idempotencyKey: draftKey });
      updateJob(data, payload);
      if (data.job.status === "done" && status?.r2Enabled) {
        void request("/jobs/" + data.job.id).then((result) => {
          if (!localJobs.has(data.job.id) || jobActions.has(data.job.id)) return;
          updateJob(result);
          renderLibrary();
        }).catch(() => {});
      }
      resetDraftKey();
      renderLibrary();
      if (dialog.open) selectTab("library");
      showNotice("任务已提交。");
      schedulePoll();
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      submitting = false;
      renderComposer();
    }
  });

  function populateComposer(text, refs, preset, source, { context = null, avatar = null } = {}) {
    openDrawer("compose", source);
    if (submitting) {
      showNotice("请等待当前任务提交。");
      return;
    }
    stopCompilation();
    removeReferences();
    if (preset && presetChoices.some((item) => item.name === preset)) presetInput.value = preset;
    preferredPreset = preset || presetInput.value;
    prompt.value = text || "";
    promptEdited();
    storyContext = context;
    optionalAvatar = avatar;
    const limit = referenceLimit();
    references = refs.slice(0, limit);
    renderComposer();
    if (refs.length > limit) showNotice("已添加至当前预设的图片上限。");
  }

  function recompose(job, source) {
    const refs = (job.input?.images || []).map((uploaded) => ({ uploaded }));
    populateComposer(job.input?.prompt ?? job.prompt, refs, job.input?.preset || job.preset, source);
  }

  async function runJobAction(job, action) {
    if (jobActions.has(job.id)) return;
    if (action === "delete" && !confirm("删除这条任务及已保存的成片？")) return;
    jobActions.add(job.id);
    showNotice("");
    renderLibrary();
    try {
      if (action === "delete") {
        await request("/jobs/" + job.id, { method: "DELETE" });
        if (libraryRequest) libraryDeletes.add(job.id);
        localJobs.delete(job.id);
        libraryJobs.delete(job.id);
        writeHistory();
        showNotice("已删除。");
      } else {
        const data = await post("/jobs/" + job.id + "/" + action, {});
        updateJob(data);
        showNotice(action === "persist" ? "已保存到 R2。" : "取消请求已处理。");
      }
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      jobActions.delete(job.id);
      renderLibrary();
      schedulePoll();
    }
  }

  function jobCard(job) {
    const card = element("article", "job");
    const heading = element("div", "job-heading");
    const name = presetChoices.find((item) => item.name === job.preset)?.label || job.preset || "视频任务";
    const labels = { pending: "排队中", running: "生成中", done: "已完成", failed: "生成失败", cancelled: "已取消", expired: "已过期" };
    const state = job.persisted ? "已存 R2" : labels[job.status] || "状态未知";
    heading.append(element("h3", "", name), element("span", "state " + (job.status === "failed" ? "error" : ""), state));
    card.append(heading);
    if (job.prompt) card.append(element("p", "job-prompt", job.prompt));
    if (job.progress && active(job)) card.append(element("p", "hint", job.progress));
    if (job.error && job.status === "failed") card.append(element("p", "error", job.error));
    if (job.hasVideo) {
      const video = document.createElement("video");
      video.controls = true;
      video.playsInline = true;
      video.preload = "metadata";
      video.dataset.src = mediaPath(job.id) + "?kind=video";
      if (job.hasPoster) video.dataset.poster = mediaPath(job.id) + "?kind=poster";
      video.addEventListener("error", async () => {
        const previous = localJobs.get(job.id);
        if (!status?.authenticated || jobActions.has(job.id) || !video.isConnected) return;
        try {
          const result = await request("/jobs/" + job.id);
          if (localJobs.get(job.id) === previous && !jobActions.has(job.id)) updateJob(result);
        } catch (error) {
          if (error.status === 404 && localJobs.get(job.id) === previous && !jobActions.has(job.id)) {
            libraryJobs.delete(job.id);
            localJobs.set(job.id, { ...job, status: "expired", hasVideo: false, persisted: false });
            writeHistory();
          }
        }
        renderLibrary();
      }, { once: true });
      card.append(video);
    }
    const actions = element("div", "actions");
    const actionButton = (label, action) => {
      const button = element("button", "secondary", label);
      button.type = "button";
      button.disabled = jobActions.has(job.id);
      button.addEventListener("click", () => action(button));
      actions.append(button);
    };
    if (job.hasVideo) {
      const link = element("a", "secondary", "下载到本地");
      link.href = mediaPath(job.id) + "?kind=video&download=1";
      link.download = "";
      actions.append(link);
      if (status?.r2Enabled && !job.persisted) actionButton("存到 R2", () => runJobAction(job, "persist"));
    }
    if (active(job)) actionButton("取消", () => runJobAction(job, "cancel"));
    actionButton("再来一条", (button) => recompose(job, button));
    actionButton("删除", () => runJobAction(job, "delete"));
    card.append(actions);
    return card;
  }

  function renderLibrary() {
    const entries = new Map(localJobs);
    for (const [id, shared] of libraryJobs) entries.set(id, { ...entries.get(id), ...shared });
    const running = Array.from(entries.values()).filter(active).length;
    badge.textContent = String(running);
    badge.hidden = !running;
    trigger.setAttribute("aria-label", running ? "H3 视频，" + running + " 个进行中的任务" : "H3 视频");
    $("#empty").hidden = entries.size > 0;

    const container = $("#jobs");
    for (const [id, item] of rendered) {
      if (!entries.has(id)) {
        const video = item.node.querySelector("video");
        if (video) videoObserver.unobserve(video);
        item.node.remove();
        rendered.delete(id);
      }
    }
    let position = container.firstChild;
    for (const job of Array.from(entries.values()).sort((a, b) => b.id - a.id)) {
      const label = presetChoices.find((item) => item.name === job.preset)?.label;
      const key = JSON.stringify([job, label, jobActions.has(job.id), status?.r2Enabled]);
      let item = rendered.get(job.id);
      if (!item || item.key !== key) {
        const node = jobCard(job);
        if (item) {
          if (position === item.node) position = node;
          const playing = item.node.querySelector("video");
          const replacement = node.querySelector("video");
          if (playing) {
            if (replacement && playing.dataset.poster === replacement.dataset.poster) replacement.replaceWith(playing);
            else videoObserver.unobserve(playing);
          }
          item.node.replaceWith(node);
        }
        item = { key, node };
        rendered.set(job.id, item);
      }
      if (item.node !== position) container.insertBefore(item.node, position);
      position = item.node.nextSibling;
    }
    if (dialog.open && selectedTab === "library" && status?.authenticated) {
      for (const video of container.querySelectorAll("video:not([src])")) {
        videoObserver.observe(video);
      }
    }
  }

  function imageRef(image, label) {
    const source = image.currentSrc || image.getAttribute("src");
    if (!source) return null;
    try {
      const url = new URL(source, location.href);
      return url.protocol === "data:" || url.protocol === "blob:" || url.protocol === "https:" ||
        url.origin === location.origin ? { url: url.href, label } : null;
    } catch { return null; }
  }

  function messageScope(source) {
    const shell = source.closest(".centered-message-shell");
    if (shell) return shell;
    let scope = null;
    for (let node = source.parentElement; node && node !== document.body; node = node.parentElement) {
      const bars = node.querySelectorAll(".message-action-bar").length;
      if (bars > 1) break;
      if (bars === 1) scope = node;
    }
    return scope;
  }

  function storyText(scope) {
    return Array.from(scope.querySelectorAll(".markdown-body"))
      .filter((node) => !node.closest(".native-thinking-wrapper"))
      .map((node) => {
        if (node.querySelector(".native-thinking-wrapper")) {
          const copy = node.cloneNode(true);
          for (const thinking of copy.querySelectorAll(".native-thinking-wrapper")) thinking.remove();
          return copy.textContent.trim();
        }
        return (node.innerText || node.textContent || "").trim();
      })
      .filter(Boolean).join("\n\n");
  }

  function precedingStory(scope) {
    const texts = [];
    // RP-Hub wraps each shell in a separate chat row. Some layouts use sibling shells directly.
    const row = scope.closest("[data-chat-index]");
    for (const start of row && row !== scope ? [scope, row] : [scope]) {
      for (let prev = start.previousElementSibling; prev && texts.length < 2; prev = prev.previousElementSibling) {
        const shell = prev.matches(".centered-message-shell") ? prev : prev.querySelector(".centered-message-shell");
        if (!shell) continue;
        const text = storyText(shell.querySelector(".msg-bubble-glass") || shell)
          .replace(/\s+/g, " ").slice(0, 400).trimEnd();
        if (text) texts.unshift(text);
      }
    }
    return texts;
  }

  function messageInputs(source) {
    const scope = messageScope(source);
    if (!scope) return { context: null, refs: [], avatar: null };
    const content = scope.querySelector(".msg-bubble-glass") || scope;
    const refs = new Map();
    for (const image of content.querySelectorAll(".generated-image-card img, .has-user-images img, .markdown-body img")) {
      if (image.closest(".native-thinking-wrapper")) continue;
      const ref = imageRef(image, image.closest(".generated-image-card") ? "插图" : "消息图");
      if (ref && (!refs.has(ref.url) || ref.label === "插图")) refs.set(ref.url, ref);
    }
    const avatar = Array.from(scope.querySelectorAll("img.msg-avatar, .msg-avatar img"))
      .filter((image) => !image.closest(".native-thinking-wrapper"))
      .map((image) => imageRef(image, "角色头像")).find(Boolean) || null;
    return {
      context: { text: storyText(content), preceding: precedingStory(scope) },
      refs: Array.from(refs.values()),
      avatar,
    };
  }

  function injectButton(target) {
    if (target.closest(".native-thinking-wrapper")) return;
    const kind = target.matches(".message-action-bar") ? "msg" : "img";
    if (Array.from(target.children).some((child) => child.getAttribute("data-rph-h3-btn") === kind)) return;
    const mount = document.createElement("span");
    mount.setAttribute("data-rph-h3-btn", kind);
    const shadow = mount.attachShadow({ mode: "open" });
    const style = element("style", "", ${JSON.stringify(INLINE_STYLES)});
    const button = element("button", "", kind === "msg" ? "🎬" : "🎬 动起来");
    button.type = "button";
    button.setAttribute("aria-label", kind === "msg" ? "用这条消息生成 H3 视频" : "用这张图生成 H3 视频");
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (kind === "msg") {
        const { context, refs, avatar } = messageInputs(target);
        populateComposer(context?.text, refs.length || !avatar ? refs : [avatar], "", button, {
          context, avatar: refs.length ? avatar : null,
        });
      } else {
        const image = target.querySelector("img");
        const ref = image && imageRef(image, "插图");
        if (ref) populateComposer("@图片1 ", [ref], "", button, { context: messageInputs(target).context });
        else {
          openDrawer("compose", button);
          showNotice("这张图片还无法读取。", true);
        }
      }
    });
    shadow.append(style, button);
    target.append(mount);
  }

  const selector = ".message-action-bar, .generated-image-card";
  const scan = (node) => {
    if (node.matches(selector)) injectButton(node);
    for (const target of node.querySelectorAll(selector)) injectButton(target);
  };
  scan(document.body);
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.target instanceof Element && record.target.matches(selector)) injectButton(record.target);
      for (const node of record.addedNodes) {
        if (node instanceof Element && !node.hasAttribute("data-rph-h3-btn")) scan(node);
      }
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });

  loadHistory();
  renderComposer();
  renderLibrary();
  void refreshStatus();
})();
`;
