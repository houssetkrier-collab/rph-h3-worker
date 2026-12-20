import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import { test } from "node:test";

import { JSDOM } from "jsdom";

import { ADDON_JS, ADDON_VERSION } from "../src/addon-script.ts";
import {
  AUTH_COOKIE_NAME, constantTimeEqual, readCookieValue, signAuthSessionToken, verifyAuthSessionToken,
} from "../src/auth.ts";
import { H3_UPLOAD_MAX_BYTES } from "../src/h3-client.ts";
import worker from "../src/index.ts";
import { decode64, encode64, provider } from "../src/providers.ts";
import { buildUpstreamUrl, isMainHtmlPath, rewriteUpstreamLocation } from "../src/proxy.ts";
import { parseSingleByteRange, r2MetaKey, r2PosterKey, r2VideoKey, serveR2Media } from "../src/r2-store.ts";

// Workers exposes this native primitive on SubtleCrypto. Node exposes it on node:crypto.
crypto.subtle.timingSafeEqual = timingSafeEqual;

const origin = "https://worker.example";
const api = "/__h3/api";
const env = { ACCESS_TOKEN: "pass + phrase", H3_CARD_CODE: "card-secret-123", H3_BASE_URL: "https://h3.example" };
const id = 42;
const mediaPath = "/__h3/media/" + id;
const bytes = new TextEncoder().encode("0123456789");

function req(path, init) {
  return new Request(origin + path, init);
}

function jsonBody(value) {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) };
}

const chatEndpoint = "https://chat.example/gateway/v1/chat/completions";
const chatKey = "browser-chat-key-123";
const chatSettings = { apiUrl: " https://chat.example/gateway/// ", apiKey: chatKey, model: "current-chat", fastModel: "fast-chat" };
const portrait = {
  name: "standard_portrait", label: "15 秒竖屏", defaultSeconds: 15, width: 768, height: 1344,
  available: true, inputKind: "text", maxImages: 7,
};
const landscape = {
  ...portrait, name: "plus_30", label: "30 秒横屏", defaultSeconds: 30, width: 1184, height: 672,
};

function message(content, { avatar = "", className = "centered-message-shell" } = {}) {
  return '<div class="' + className + '">' + avatar + '<div class="bubble-column"><div class="msg-bubble-glass">' +
    content + '</div><div class="message-action-bar"></div></div></div>';
}

function chatReply(content) {
  return Response.json({ choices: [{ message: { content } }] });
}

async function openAddon(t, { html = "", settings = chatSettings, fetchChat, setup, preference } = {}) {
  const dom = new JSDOM(html, { url: origin, runScripts: "outside-only" });
  const { window } = dom;
  t.after(() => window.close());
  const calls = [];
  const storageReads = [];
  if (settings !== null) {
    window.RPHubStorage = {
      async getStoredValue(key) {
        storageReads.push(key);
        if (key === "presets") return [];
        return settings;
      },
      async setStoredValue() {},
    };
  }
  if (preference) window.localStorage.setItem("rph-h3-compile-prefs-v2", JSON.stringify({ model: preference }));
  window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.matchMedia = () => ({ matches: true });
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new window.Event("close"));
  };
  window.fetch = async (url, init = {}) => {
    const path = new URL(url, origin).pathname;
    calls.push({ url, path, init });
    if (path === api + "/status") {
      return Response.json({
        authRequired: false, authenticated: true, cardConfigured: true,
        cardSource: "local", baseUrl: "https://h3.example", defaultBaseUrl: "https://h3.example",
        serverCardConfigured: false, r2Enabled: true, addonVersion: ADDON_VERSION,
      });
    }
    if (path === api + "/presets") return Response.json({ presets: [portrait, landscape] });
    if (path === api + "/uploads") return Response.json({ ref: "uploaded-image" });
    if (path === api + "/jobs") return Response.json({ job: { id, status: "done" } });
    if (path === api + "/library") return Response.json({ r2Enabled: true, items: [], nextCursor: null, hasMore: false, totalCount: 0 });
    return fetchChat(url, init);
  };
  setup?.(window);
  window.eval(ADDON_JS);
  const host = window.document.getElementById("rph-h3-addon-root");
  const ui = host.shadowRoot;
  const $ = (selector) => ui.querySelector(selector);
  window.RPH_H3_OPEN("compose");
  await settleAddon();
  assert.equal($("#preset").value, portrait.name);
  return {
    $, ui, host, window, calls, storageReads,
    clickMessage(selector) {
      window.document.querySelector(selector + " [data-rph-h3-btn]").click();
    },
  };
}

const settleAddon = () => new Promise((resolve) => setImmediate(resolve));

function withAuth(init = {}) {
  const headers = new Headers(init.headers);
  headers.set("X-Access-Token", env.ACCESS_TOKEN);
  return { ...init, headers };
}

function makeContext() {
  return {
    pending: [],
    waitUntil(promise) { this.pending.push(promise); },
  };
}

function makeBucket() {
  const records = new Map();
  let tag = 0;
  const reads = [];
  const parts = [];
  return {
    reads,
    parts,
    async head(key) { return records.get(key)?.meta ?? null; },
    async get(key, options) {
      reads.push({ key, options });
      const record = records.get(key);
      if (!record) return null;
      if (options?.onlyIf?.etagMatches && record.meta.etag !== options.onlyIf.etagMatches) return record.meta;
      const { offset, length } = options?.range ?? { offset: 0, length: record.bytes.length };
      const body = new Response(record.bytes.slice(offset, offset + length));
      return { ...record.meta, body: body.body, json: () => body.json() };
    },
    async put(key, value, options) {
      if (options?.onlyIf?.etagDoesNotMatch === "*" && records.has(key)) return null;
      const data = new Uint8Array(await new Response(value).arrayBuffer());
      const etag = String(++tag);
      const meta = {
        key, size: data.length, etag, httpEtag: '"' + etag + '"',
        httpMetadata: options?.httpMetadata, customMetadata: options?.customMetadata,
        uploaded: new Date("2026-10-01T00:00:00Z"),
      };
      records.set(key, { bytes: data, meta });
      return meta;
    },
    async list({ prefix } = {}) {
      return {
        objects: Array.from(records.values(), ({ meta }) => meta).filter((meta) => meta.key.startsWith(prefix ?? "")),
        truncated: false,
      };
    },
    async delete(keys) { for (const key of [keys].flat()) records.delete(key); },
    async createMultipartUpload(key, options) {
      const bucket = this;
      const chunks = [];
      return {
        async uploadPart(partNumber, chunk) {
          chunks[partNumber - 1] = chunk.slice();
          parts.push(chunk.byteLength);
          return { partNumber, etag: String(partNumber) };
        },
        async complete() { return bucket.put(key, new Blob(chunks), options); },
        async abort() {},
      };
    },
  };
}

async function seedBucket(bucket) {
  const meta = {
    h3JobId: id, preset: "standard_portrait", prompt: "海边日落", width: 768, height: 1344, seconds: 15,
    hasPoster: false, videoKey: r2VideoKey(id), posterKey: null,
    createdAt: "2026-10-01T00:00:00Z", persistedAt: "2026-10-01T00:01:00Z",
  };
  await bucket.put(r2VideoKey(id), bytes, { httpMetadata: { contentType: "video/mp4" } });
  await bucket.put(r2MetaKey(id), JSON.stringify(meta));
  return meta;
}

test("the addon is valid classic JavaScript v3 without floating trigger", () => {
  assert.doesNotThrow(() => new Function(ADDON_JS));
  assert.equal(ADDON_VERSION, "3.0.0");
  assert.match(ADDON_JS, /rph-h3-addon-root/);
  assert.doesNotMatch(ADDON_JS, /class="trigger"/);
});

test("message composer excludes thinking, includes message images, offers avatar, and uses native buttons", async (t) => {
  const html = message(
    '<div class="message-content-wrapper has-user-images">' +
    '<div class="native-thinking-wrapper"><div class="timeline-thinking-detail markdown-body">私密推理' +
    '<div class="generated-image-card"><img src="/thinking.png"></div></div></div>' +
    '<img src="/attachment.png"><div class="markdown-body">她推开门。<img src="/inline.png"></div>' +
    '<div class="markdown-body">灯光照进走廊。<div class="generated-image-card"><img src="/scene.png"></div>' +
    '<img src="/attachment.png"></div></div>',
    { avatar: '<div class="msg-avatar"><img src="/avatar.png"></div>' },
  ) + message('<div class="markdown-body">她走到窗边。</div>', { avatar: '<img class="msg-avatar" src="/next-avatar.png">' });
  const { $, ui, host, window, clickMessage } = await openAddon(t, { html });
  const chips = () => Array.from(ui.querySelectorAll("[data-mention]"), (chip) => chip.textContent);
  const refs = () => Array.from(ui.querySelectorAll("#refs img"), (img) => [img.getAttribute("src"), img.alt]);
  assert.equal(ui.querySelector(".trigger"), null);
  assert.equal(host.getAttribute("data-theme"), "light");
  assert.equal($("#mentions").hidden, true);
  assert.deepEqual(chips(), []);
  assert.equal(window.document.querySelector(".native-thinking-wrapper [data-rph-h3-btn]"), null);

  clickMessage(".centered-message-shell:first-child .message-action-bar");
  assert.equal($("#prompt").value, "她推开门。\n\n灯光照进走廊。");
  assert.deepEqual(refs(), [
    [origin + "/attachment.png", "图片1 场景环境"], [origin + "/inline.png", "图片2 场景环境"],
    [origin + "/scene.png", "图片3 构图插图"],
  ]);
  assert.deepEqual(chips(), ["@图片1", "@图片2", "@图片3"]);
  assert.equal($("#mentions").hidden, false);
  assert.equal($("#add-avatar").hidden, false);
  $("#add-avatar").click();
  assert.deepEqual(refs().at(-1), [origin + "/avatar.png", "图片4 人物外观"]);
  assert.equal($("#add-avatar").hidden, true);
  assert.deepEqual(chips(), ["@图片1", "@图片2", "@图片3", "@图片4"]);
  const prompt = $("#prompt");
  prompt.setSelectionRange(prompt.value.length, prompt.value.length);
  $('[data-mention="@图片4"]').click();
  assert.equal(prompt.value, "她推开门。\n\n灯光照进走廊。 @图片4 ");
  $("#refs .remove").click();
  assert.deepEqual(chips(), ["@图片1", "@图片2", "@图片3"]);
  assert.deepEqual(refs().at(-1), [origin + "/avatar.png", "图片3 人物外观"]);

  clickMessage(".centered-message-shell:nth-child(2) .message-action-bar");
  assert.deepEqual(refs(), [[origin + "/next-avatar.png", "图片1 人物外观"]]);
  assert.equal($("#add-avatar").hidden, true);
  $("#refs .remove").click();
  assert.equal($("#add-avatar").hidden, false);
  assert.deepEqual(refs(), []);
  assert.deepEqual(chips(), []);
  assert.equal($("#mentions").hidden, true);
});

test("image-card compilation uses faithful prompt, strips stray mentions, and supports standalone custom API", async (t) => {
  const row = (index, content) => '<div data-chat-index="' + index + '">' + message(content) + "</div>";
  const html = row(0, '<div class="markdown-body">第三条以前的消息</div>') +
    row(1, '<div class="markdown-body">前情一</div>') +
    row(2, '<div class="native-thinking-wrapper"><div class="markdown-body">上一条推理</div></div>' +
      '<div class="markdown-body">前情二</div>') +
    row(3, '<div class="native-thinking-wrapper"><div class="markdown-body">本条推理</div></div>' +
      '<div class="markdown-body">雨停了。她抬头望向天台。</div>' +
      '<div class="generated-image-card"><img src="https://images.example/card.png"></div>' +
      '<div class="markdown-body"><img src="https://images.example/other.png"></div>');
  const settings = { customApiUrl: chatSettings.apiUrl, apiProviderId: "configured",
    apiProviderKeys: { configured: " " + chatKey + " " }, qualityModel: " current-chat ", fastModel: " fast-chat " };
  const outputs = [
    chatReply("<think>私密推理</think>\n\x60\x60\x60text\n“@图片1 雨后逆光，她抬头望向天台。”\n\x60\x60\x60"),
    chatReply("@图片1 @图片8 沿栏杆缓慢推进，她呼吸平稳。"),
    chatReply("@图片1 独立接口返回的镜头。"),
  ];
  const { $, ui, window, clickMessage, calls } = await openAddon(t, {
    html, settings,
    fetchChat(_url) { return outputs.shift(); },
  });
  clickMessage(".generated-image-card");
  assert.equal($("#prompt").value, "@图片1 ");
  assert.deepEqual(Array.from(ui.querySelectorAll("#refs img"), (img) => img.alt), ["图片1 构图插图"]);
  $("#generate").click();
  assert.match($("#notice").textContent, /至少输入 2 个字/);
  assert.equal(calls.some(({ path }) => path.endsWith("/uploads") || path.endsWith("/jobs")), false);

  $("#preset").value = landscape.name;
  $("#preset").dispatchEvent(new window.Event("change"));
  $("#compile").click();
  assert.equal($("#compile").textContent, "停止生成");
  await settleAddon();
  assert.equal($("#prompt").value, "@图片1 雨后逆光，她抬头望向天台。");
  assert.equal($("#undo-compile").hidden, false);
  $("#undo-compile").click();
  assert.equal($("#prompt").value, "@图片1 ");

  $("#compile-model").value = "fast";
  $("#compile-model").dispatchEvent(new window.Event("change"));
  $("#compile").click();
  await settleAddon();
  assert.equal($("#prompt").value, "@图片1 沿栏杆缓慢推进，她呼吸平稳。");
  assert.match($("#notice").textContent, /已自动清理 1 个/);

  // Test standalone custom storyboard API override
  $("#custom-ai-enabled").checked = true;
  $("#custom-ai-url").value = "https://custom-ai.example/v1";
  $("#custom-ai-key").value = "custom-key";
  $("#custom-ai-model").value = "fast-custom";
  $("#custom-ai-enabled").dispatchEvent(new window.Event("change"));
  $("#compile").click();
  await settleAddon();
  assert.equal($("#prompt").value, "@图片1 独立接口返回的镜头。");
  const customCall = calls.at(-1);
  assert.equal(customCall.url, "https://custom-ai.example/v1/chat/completions");
  assert.equal(new Headers(customCall.init.headers).get("Authorization"), "Bearer custom-key");

  const firstChat = calls.find(({ url }) => url === chatEndpoint);
  const payload = JSON.parse(firstChat.init.body);
  assert.equal(payload.temperature, 0.3);
  assert.match(payload.messages[0].content, /NSFW/);
  assert.match(payload.messages[0].content, /严禁凭空新增/);

  $("#generate").click();
  await settleAddon();
  const job = JSON.parse(calls.find(({ path }) => path === api + "/jobs").init.body);
  assert.deepEqual(job.images, ["uploaded-image"]);
  assert.equal(job.prompt, "@图片1 独立接口返回的镜头。");
});

test("legacy message scope and read-only IndexedDB fallback support no-key chat APIs", async (t) => {
  const html = message('<div class="markdown-body">海风吹过甲板。</div>', { className: "legacy-message" }) +
    message('<div class="markdown-body">后面的消息</div>', { className: "legacy-message" });
  const dbReads = [];
  const { $, clickMessage, calls } = await openAddon(t, {
    html, settings: null, preference: "fast",
    setup(window) {
      window.indexedDB = {
        open(name, version) {
          dbReads.push([name, version]);
          const request = {
            result: {
              objectStoreNames: { contains: (store) => store === "store" },
              transaction(store, mode) {
                dbReads.push([store, mode]);
                return { objectStore: () => ({
                  get(key) {
                    dbReads.push(key);
                    const read = { result: { apiUrl: chatSettings.apiUrl, model: "same-chat", fastModel: "same-chat" } };
                    queueMicrotask(() => read.onsuccess());
                    return read;
                  },
                }) };
              },
              close() { dbReads.push("closed"); },
            },
          };
          queueMicrotask(() => request.onsuccess());
          return request;
        },
      };
    },
    fetchChat(url, init) {
      assert.equal(url, chatEndpoint);
      assert.equal(new Headers(init.headers).get("Authorization"), null);
      return chatReply("镜头沿甲板推进，海风吹动船旗。");
    },
  });
  clickMessage(".legacy-message:first-child .message-action-bar");
  assert.equal($("#prompt").value, "海风吹过甲板。");
  assert.equal($("#compile-model").value, "fast");
  $("#compile").click();
  await settleAddon();
  assert.equal($("#prompt").value, "镜头沿甲板推进，海风吹动船旗。");
  assert.deepEqual(dbReads, [["RPHubDB", undefined], ["store", "readonly"], "rp_hub_settings", "closed"]);
});

test("compilation reports settings, authorization errors, and can stop or time out", async (t) => {
  const settings = {};
  let result;
  let runTimeout;
  const { $, calls } = await openAddon(t, {
    settings,
    setup(window) {
      const realSetTimeout = window.setTimeout;
      window.setTimeout = (callback, delay, ...args) => {
        if (delay === 150_000) {
          runTimeout = callback;
          return realSetTimeout(() => {}, delay);
        }
        return realSetTimeout(callback, delay, ...args);
      };
    },
    fetchChat(_url, init) {
      if (result) return result;
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    },
  });
  $("#prompt").value = "夜里下雨";
  const compile = async () => { $("#compile").click(); await settleAddon(); };
  await compile();
  assert.match($("#notice").textContent, /填写聊天 API 地址/);
  settings.apiUrl = chatSettings.apiUrl;
  await compile();
  assert.match($("#notice").textContent, /选择聊天模型/);
  settings.model = "current-chat";
  settings.apiKey = "";
  result = new Response(null, { status: 401 });
  await compile();
  assert.match($("#notice").textContent, /填写 API 密钥/);
  result = new Response(null, { status: 500 });
  await compile();
  assert.match($("#notice").textContent, /HTTP 500/);

  result = null;
  await compile();
  const stopped = calls.at(-1).init.signal;
  assert.equal(stopped.aborted, false);
  assert.equal($("#compile").textContent, "停止生成");
  await compile();
  assert.equal(stopped.aborted, true);
  assert.match($("#notice").textContent, /已停止生成/);
  await compile();
  const timedOut = calls.at(-1).init.signal;
  runTimeout();
  await settleAddon();
  assert.equal(timedOut.aborted, true);
  assert.match($("#notice").textContent, /超时（150 秒）/);
  assert.equal($("#compile").textContent, "✨ AI 生成分镜");
});

test("interrupted streams and abnormal completions keep the previous storyboard", async (t) => {
  const delta = (text, finish_reason) => "data: " + JSON.stringify({ choices: [{ delta: { content: text }, finish_reason }] }) + "\r\n\r\n";
  const stream = (body) => new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  const partial = delta("半截镜头");
  const responses = [
    stream(partial),
    stream(partial + 'data: {"choices":['),
    stream(partial + 'event: error\ndata: {"message":"模型离线"}\n\n'),
    stream(delta("半截镜头", "content_filter") + "data: [DONE]\n\n"),
    Response.json({ choices: [{ message: { content: "错误的草稿" }, finish_reason: "tool_calls" }] }),
    stream(delta("", "length")),
    stream(delta("雨中的", null) + delta("石桥。", "stop")),
    stream(delta("桥头的灯笼。") + "data: [DONE]"),
    stream(delta("桥上的行人", "length")),
  ];
  const { $, window } = await openAddon(t, {
    setup(win) { win.TextDecoder = TextDecoder; },
    fetchChat: () => responses.shift(),
  });
  const original = "桥下有水声。";
  const compile = async () => {
    $("#prompt").value = original;
    $("#prompt").dispatchEvent(new window.Event("input"));
    $("#compile").click();
    await settleAddon();
  };
  for (const reason of [/中断/, /片段/, /模型离线/, /content_filter/, /tool_calls/, /未返回可用/]) {
    await compile();
    assert.equal($("#prompt").value, original);
    assert.match($("#notice").textContent, reason);
  }
  await compile();
  assert.equal($("#prompt").value, "雨中的石桥。");
  await compile();
  assert.equal($("#prompt").value, "桥头的灯笼。");
  await compile();
  assert.equal($("#prompt").value, "桥上的行人");
  assert.equal($("#refine-continue").hidden, false);
});

test("Chinese storyboards keep their protocol during continuation, preview and refinement", async (t) => {
  const draft = "[0-4s] 镜头向前推，雨落在桥面。";
  const complete = draft + "\n[4-9s] 灯笼摇晃。\n[9-15s] 行人走远。\n环境声场：雨声\n背景配乐：无";
  const responses = [
    Response.json({ choices: [{ message: { content: draft }, finish_reason: "length" }] }),
    chatReply(complete),
    chatReply("subject_definitions: a bridge"),
    chatReply(complete.replace("行人走远", "行人停步")),
  ];
  const { $, window, calls } = await openAddon(t, { fetchChat: () => responses.shift() });
  const click = async (selector) => { $(selector).click(); await settleAddon(); };
  $("#opt-protocol").value = "cn";
  $("#opt-protocol").dispatchEvent(new window.Event("change"));
  $("#prompt").value = "雨夜过桥。";
  await click("#compile");
  assert.equal($("#prompt").value, draft);
  await click("#refine-continue");
  assert.match(JSON.parse(calls.filter((c) => c.url === chatEndpoint).at(-1).init.body).messages[0].content, /简体中文分镜/);
  assert.equal($("#prompt").value, complete);
  assert.equal($("#timeline-preview").hidden, false);
  assert.match($("#timeline-content").textContent, /行人走远/);
  assert.doesNotMatch($("#lint-bar").textContent, /subject_definitions|overall_soundscape/);
  await click("#refine-camera");
  assert.equal($("#prompt").value, complete);
  await click("#refine-camera");
  assert.match($("#prompt").value, /行人停步/);
});

test("Chinese 30-second parts preserve the final shot and check each local timeline", async (t) => {
  const first = "[0-15s] 撑伞出门。\n[15-30s] 伞沿停在红灯下。\n环境声场：雨声\n背景配乐：无";
  const second = "【0至15秒】绿灯亮起。\n[15.0–30s] 收伞上车。\n环境声场：车门声\n背景配乐：无";
  const replies = [first, second];
  const { $, ui, window, calls } = await openAddon(t, { fetchChat: () => chatReply(replies.shift()) });
  for (const [control, value] of [["#opt-protocol", "cn"], ["#opt-total-duration", "60"], ["#opt-dialogue", "silent"]]) {
    $(control).value = value;
    $(control).dispatchEvent(new window.Event("change"));
  }
  $("#prompt").value = "撑伞过街去坐车";
  $("#compile").click();
  await settleAddon();
  const bodies = calls.filter((call) => call.url === chatEndpoint).map((call) => JSON.parse(call.init.body));
  assert.equal(bodies.length, 2);
  assert.match(bodies[1].messages[0].content, /纯氛围无对白/);
  assert.doesNotMatch(bodies[1].messages[0].content, /Speaker mapping/);
  assert.match(bodies[1].messages[1].content, /伞沿停在红灯下/);
  assert.doesNotMatch(bodies[1].messages[1].content, /subject_definitions:|retention_analysis:/);
  assert.equal(ui.querySelectorAll("#parts-list .part-card").length, 2);
  assert.doesNotMatch($("#lint-bar").textContent, /分隔|最后一镜/);
  $("#parts-list .part-card:last-child button").click();
  assert.match($("#timeline-content").textContent, /绿灯亮起/);
  assert.doesNotMatch($("#lint-bar").textContent, /空档|重叠|最后一镜/);
  $("#prompt").value = "[0-5s] 出门\n[6-4s] 走近";
  $("#prompt").dispatchEvent(new window.Event("input"));
  assert.match($("#lint-bar").textContent, /空档或重叠/);
  assert.match($("#lint-bar").textContent, /结束时间应晚于/);
  assert.match($("#lint-bar").textContent, /最后一镜应在 30 秒/);
  assert.match($("#lint-bar").textContent, /缺少环境声场/);
});

test("a recipe can be undone without replacing the current script part", async (t) => {
  const story = "[0-10s] 小船靠岸。\n[10-30s] 村落亮起灯火。\n环境声场：潮声\n背景配乐：无";
  const { $, window } = await openAddon(t, { fetchChat: () => chatReply(story) });
  $("#opt-protocol").value = "cn";
  $("#opt-total-duration").value = "30";
  $("#prompt").value = "小船靠岸";
  $("#compile").click();
  await settleAddon();
  assert.match($("#parts-list .part-preview").textContent, /小船靠岸/);
  $('[data-recipe-fill="official-base-t2va-starter"]').click();
  assert.notEqual($("#prompt").value, story);
  assert.match($("#parts-list .part-preview").textContent, /小船靠岸/);
  assert.equal($("#undo-compile").hidden, false);
  $("#undo-compile").click();
  assert.equal($("#prompt").value, story);
  assert.equal($("#opt-protocol").value, "cn");
  $("#prompt").value = story.replace("小船", "木舟");
  $("#prompt").dispatchEvent(new window.Event("input"));
  assert.match($("#parts-list .part-preview").textContent, /木舟靠岸/);
});

test("empty job and library prompts never erase the submitted prompt from the task card", async (t) => {
  const original = "长街尽头有一盏灯。";
  const job = { id: "new_01", status: "done", prompt: "", has_video: true };
  const { $, window } = await openAddon(t, {
    setup(win) {
      const fetch = win.fetch;
      win.HTMLMediaElement.prototype.pause = () => {};
      win.fetch = (url, init = {}) => {
        const path = new URL(url, origin).pathname;
        if (path === api + "/jobs" || path === api + "/jobs/" + job.id) return Response.json({ job });
        if (path === api + "/library") return Response.json({ items: [{ h3JobId: job.id, prompt: "" }] });
        return fetch(url, init);
      };
    },
  });
  $("#prompt").value = original;
  $("#generate").click();
  await settleAddon();
  assert.equal($("#jobs .job-prompt")?.textContent, original);
  assert.equal(JSON.parse(window.localStorage.getItem("rph-h3-jobs-v2"))[0].prompt, original);
});

test("mixed job history merges archived IDs, keeps chronological order and batch-selects exact keys", async (t) => {
  const key = "rph-h3-jobs-v2";
  const old = { status: "done", hasVideo: true, persisted: true, preset: portrait.name, prompt: "旧任务", createdAt: "2026-10-01" };
  const history = [{ ...old, id: 42 }, { ...old, id: "42" }, { ...old, id: "z-x", createdAt: "2026-10-02" }];
  let items = [{ ...old, h3JobId: "42" }, { ...old, h3JobId: "0042", createdAt: "2026-10-03" }];
  let selected;
  const { $, ui } = await openAddon(t, {
    setup(win) {
      win.localStorage.setItem(key, JSON.stringify(history));
      win.HTMLMediaElement.prototype.pause = () => {};
      win.confirm = () => true;
      const fetch = win.fetch;
      win.fetch = (url, init = {}) => {
        const path = new URL(url, origin).pathname;
        if (path === api + "/library") return Response.json({ r2Enabled: true, items });
        if (path === api + "/jobs/batch-delete") {
          selected = JSON.parse(init.body).ids;
          items = [];
          return Response.json({ deleted: selected, failed: [] });
        }
        return fetch(url, init);
      };
    },
  });
  $("#library-tab").click();
  await settleAddon();
  const ids = () => Array.from(ui.querySelectorAll("#jobs .job"), (node) => node.dataset.jobId);
  assert.deepEqual(ids(), ["0042", "z-x", "42"]);
  assert.match($('#jobs [data-job-id="0042"] a[download]').href, /media\/0042\?/);
  $("#lib-batch-toggle").click();
  $("#lib-batch-all").click();
  $("#lib-batch-delete").click();
  await settleAddon();
  assert.deepEqual(selected, ["0042", "z-x", "42"]);
  assert.deepEqual(ids(), []);
});

test("constant-time equality compares equal and different UTF-8 values of any length", async () => {
  assert.equal(await constantTimeEqual("口令", "口令"), true);
  assert.equal(await constantTimeEqual("密码", "口令"), false);
  assert.equal(await constantTimeEqual("", "口令"), false);
  assert.equal(await constantTimeEqual("口令", "口令 "), false);
});

test("HMAC session rejects tampering, expiry, the wrong secret, and malformed signatures", async () => {
  const now = 1_790_000_000_000;
  const expiry = now + 30 * 86400 * 1000;
  const token = await signAuthSessionToken(env.ACCESS_TOKEN, now);
  assert.equal(await verifyAuthSessionToken(token, env.ACCESS_TOKEN, expiry - 1), true);
  assert.equal(await verifyAuthSessionToken(token, env.ACCESS_TOKEN, expiry), false);
  assert.equal(await verifyAuthSessionToken(token, "wrong-secret", now), false);
  const [version, exp, sig] = token.split(".");
  const altered = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
  for (const value of [version + "." + exp + "." + altered, "v1." + (Number(exp) - 1) + "." + sig, token + "=", "v1.foo.sig"]) {
    assert.equal(await verifyAuthSessionToken(value, env.ACCESS_TOKEN, now), false);
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const alias = alphabet[alphabet.indexOf(sig.at(-1)) + 1];
  assert.equal(await verifyAuthSessionToken(token.slice(0, -1) + alias, env.ACCESS_TOKEN, now), false);
});

test("cookie parsing matches the complete name and preserves embedded equals signs", () => {
  assert.equal(readCookieValue(null, "session"), null);
  assert.equal(readCookieValue("other=x; prefixsession=wrong; bad; session = a=b ; id=6", "session"), "a=b");
  assert.equal(readCookieValue("SESSION=wrong; xsession=wrong", "session"), null);
  assert.equal(readCookieValue("session=", "session"), "");
});

test("single byte ranges clip correctly and detect invalid or unsatisfiable ranges", () => {
  assert.equal(parseSingleByteRange(null, 10), null);
  for (const [range, start, end] of [
    ["bytes=0-1", 0, 1], ["bytes=4-", 4, 9], ["bytes=-4", 6, 9], ["BYTES=-11", 0, 9],
    ["bytes=9-99", 9, 9], ["bytes=2-9999999999999999999999", 2, 9], ["bytes=-9999999999999999999999", 0, 9],
  ]) {
    assert.deepEqual(parseSingleByteRange(range, 10), { start, end, length: end - start + 1 });
  }
  for (const range of ["", "items=0-1", "bytes=-", "bytes=-0", "bytes=3-2", "bytes=10-", "bytes=0-1,5-6", "bytes=x"]) {
    assert.equal(parseSingleByteRange(range, 10), "invalid", range);
  }
  assert.equal(parseSingleByteRange("bytes=0-", 0), "invalid");
});

test("R2 serves GET, Safari probe, HEAD, If-Range, unsatisfiable and download responses", async () => {
  const bucket = makeBucket();
  await seedBucket(bucket);
  await bucket.put(r2PosterKey(id), new Uint8Array([1, 2]), { httpMetadata: { contentType: "image/jpeg" } });
  const serve = (init, kind = "video", download = false) => serveR2Media(req(mediaPath, init), bucket, id, kind, download);
  const full = await serve();
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("Accept-Ranges"), "bytes");
  assert.equal(full.headers.get("Content-Type"), "video/mp4");
  assert.equal(full.headers.get("Content-Length"), "10");
  assert.equal(await full.text(), "0123456789");
  const partial = await serve({ headers: { Range: "bytes=0-1", "If-Range": full.headers.get("ETag") } }, "video", true);
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("Content-Range"), "bytes 0-1/10");
  assert.equal(partial.headers.get("Content-Length"), "2");
  assert.equal(partial.headers.get("Content-Disposition"), 'attachment; filename="rph-h3-42.mp4"');
  assert.deepEqual(bucket.reads.at(-1).options.range, { offset: 0, length: 2 });
  assert.equal(await partial.text(), "01");
  const headCalls = bucket.reads.length;
  const head = await serve({ method: "HEAD", headers: { Range: "bytes=0-1" } }, "poster", true);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("Content-Length"), "2");
  assert.equal(head.headers.get("Content-Range"), null);
  assert.equal(head.headers.get("Content-Disposition"), 'attachment; filename="rph-h3-42.jpg"');
  assert.equal(head.body, null);
  assert.equal(bucket.reads.length, headCalls);
  for (const range of ["bytes=-0", "bytes=10-11", "bytes=garbage"]) {
    const invalid = await serve({ headers: { Range: range } });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get("Content-Range"), "bytes */10");
    assert.equal(invalid.body, null);
  }
  for (const headers of [
    { Range: "seconds=0-1" }, { Range: "bytes=0-1,5-6" }, { Range: "bytes=0-1", "If-Range": "W/" + full.headers.get("ETag") },
  ]) {
    const response = await serve({ headers });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "0123456789");
  }
  const suffix = await serve({ headers: { Range: "bytes=-2", "If-Range": full.headers.get("Last-Modified") } });
  assert.equal(suffix.status, 206);
  assert.equal(await suffix.text(), "89");
});

test("proxy helpers preserve query strings, resolve relative redirects and detect entry paths", () => {
  const config = { UPSTREAM_ORIGIN: " https://rp.example/ ", UPSTREAM_BASE_PATH: "/RP-Hub/" };
  assert.equal(buildUpstreamUrl(new URL(origin + "/"), config), "https://rp.example/RP-Hub/");
  assert.equal(buildUpstreamUrl(new URL(origin + "/RP-Hub"), config), "https://rp.example/RP-Hub/");
  assert.equal(buildUpstreamUrl(new URL(origin + "/RP-Hub/assets/app.js?v=a%2Bb"), config),
    "https://rp.example/RP-Hub/assets/app.js?v=a%2Bb");
  assert.equal(buildUpstreamUrl(new URL(origin + "/abc"), { ...config, UPSTREAM_BASE_PATH: "" }), "https://rp.example/abc");
  assert.equal(rewriteUpstreamLocation("https://rp.example/RP-Hub/index.html?q=1#x", origin, config), origin + "/index.html?q=1#x");
  assert.equal(rewriteUpstreamLocation("../other/?q=2", origin, config, "https://rp.example/RP-Hub/assets/file"), origin + "/other/?q=2");
  assert.equal(rewriteUpstreamLocation("/elsewhere", origin, config), "https://rp.example/elsewhere");
  assert.equal(rewriteUpstreamLocation("https://else.example/x", origin, config), "https://else.example/x");
  assert.equal(isMainHtmlPath("/"), true);
  assert.equal(isMainHtmlPath("/index.html"), true);
  assert.equal(isMainHtmlPath("/assets/index.html"), false);
  assert.equal(isMainHtmlPath("/index.htm"), false);
});

test("Worker injects RP-Hub entry HTML and streams other RP-Hub paths", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers.get("Cookie"), null);
    assert.equal(init.headers.get("X-Access-Token"), null);
    if (url.endsWith("/assets/app.js")) {
      assert.equal(init.headers.get("If-None-Match"), '"v1"');
      return new Response("const app = 1;", { headers: { "Content-Type": "application/javascript", ETag: '"v2"' } });
    }
    assert.equal(url, "https://sta1n156.github.io/RP-Hub/");
    assert.equal(init.headers.get("If-None-Match"), null);
    return new Response('<meta name="viewport" content="width=device-width"><body>RP-Hub</body>', {
      headers: { "Content-Type": "text/html", ETag: '"v1"', "Set-Cookie": "foreign=1" },
    });
  });
  globalThis.HTMLRewriter = class {
    handlers = new Map();
    on(selector, handler) { this.handlers.set(selector, handler); return this; }
    transform(response) {
      const { handlers } = this;
      return new Response(new ReadableStream({
        async start(controller) {
          let text = await response.text();
          let viewport = "width=device-width";
          handlers.get('meta[name="viewport"]').element({
            getAttribute: () => viewport,
            setAttribute: (name, value) => { viewport = value; },
          });
          text = text.replace("width=device-width", viewport);
          handlers.get("body").element({ append: (html) => { text = text.replace("</body>", html + "</body>"); } });
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        },
      }), response);
    }
  };
  t.after(() => { delete globalThis.HTMLRewriter; });
  const ctx = makeContext();
  for (const path of ["/", "/RP-Hub"]) {
    const res = await worker.fetch(req(path, withAuth({ headers: { Cookie: "private=1", "If-None-Match": '"v1"' } })), env, ctx);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("ETag"), null);
    assert.equal(res.headers.get("Set-Cookie"), null);
    const html = await res.text();
    assert.ok(html.includes('src="/__h3/addon.js?v=' + ADDON_VERSION + '" defer'));
    assert.ok(html.includes("width=device-width, viewport-fit=cover"));
  }
  const asset = await worker.fetch(req("/assets/app.js", { headers: { "If-None-Match": '"v1"' } }), env, ctx);
  assert.equal(asset.headers.get("ETag"), '"v2"');
  assert.equal(await asset.text(), "const app = 1;");
  assert.equal(fetch.mock.callCount(), 3);
});

test("Worker public routes, auth cookie, protected routes, logout and R2 media", async () => {
  const bucket = makeBucket();
  const meta = await seedBucket(bucket);
  const ctx = makeContext();
  const bindings = { ...env, H3_MEDIA: bucket };
  const run = (path, init) => worker.fetch(req(path, init), bindings, ctx);
  const script = await run("/__h3/addon.js");
  assert.equal(script.headers.get("Content-Type"), "application/javascript; charset=utf-8");
  assert.equal(script.headers.get("Cache-Control"), "no-cache");
  assert.equal(await script.text(), ADDON_JS);
  const expected = {
    authRequired: true, authenticated: false, cardConfigured: true,
    cardSource: "server", baseUrl: "", defaultBaseUrl: "",
    serverCardConfigured: true, r2Enabled: true, addonVersion: ADDON_VERSION,
  };
  assert.deepEqual(await (await run(api + "/status")).json(), expected);
  assert.equal((await run(api + "/auth", jsonBody({ passphrase: "wrong" }))).status, 401);
  assert.equal((await run(api + "/auth", { ...jsonBody({}), headers: { Origin: "https://other.example" } })).status, 403);
  for (const [path, method] of [
    ["/presets", "GET"], ["/uploads", "POST"], ["/jobs", "POST"], ["/jobs/42", "GET"],
    ["/jobs/42/cancel", "POST"], ["/jobs/42/persist", "POST"], ["/jobs/42", "DELETE"], ["/library", "GET"],
  ]) {
    assert.equal((await run(api + path, { method })).status, 401, path);
  }
  assert.equal((await run(mediaPath)).status, 401);
  const deniedHead = await run(mediaPath, { method: "HEAD" });
  assert.equal(deniedHead.status, 401);
  assert.equal(deniedHead.body, null);
  const login = await run(api + "/auth", jsonBody({ passphrase: env.ACCESS_TOKEN }));
  assert.equal(login.status, 200);
  const setCookie = login.headers.get("Set-Cookie");
  assert.match(setCookie, /Path=\/__h3; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure/);
  assert.ok(!setCookie.includes(env.ACCESS_TOKEN));
  const cookie = setCookie.split(";")[0];
  assert.ok(cookie.startsWith(AUTH_COOKIE_NAME + "=v1."));
  const headers = { Cookie: "other=1; " + cookie };
  assert.deepEqual(await (await run(api + "/status", { headers })).json(), {
    ...expected, authenticated: true, baseUrl: "https://h3.example", defaultBaseUrl: "https://h3.example",
  });
  assert.equal((await run(api + "/library", { headers: { Cookie: cookie + "wrong" } })).status, 401);
  assert.deepEqual(await (await run(api + "/library", { headers })).json(), {
    r2Enabled: true, items: [{ ...meta, archivedAt: Date.parse("2026-10-01T00:00:00Z"), videoBytes: 10 }], nextCursor: null, hasMore: false, totalCount: 1, totalVideoBytes: 10, totalsTruncated: false, characters: [],
  });
  const media = await run(mediaPath + "?download=1", { headers: { ...headers, Range: "bytes=0-1" } });
  assert.equal(media.status, 206);
  assert.equal(media.headers.get("Content-Disposition"), 'attachment; filename="rph-h3-42.mp4"');
  assert.equal(await media.text(), "01");
  const logout = await run(api + "/logout", { method: "POST", headers });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("Set-Cookie"), /HttpOnly; SameSite=Lax; Max-Age=0; Secure/);
  assert.deepEqual(await logout.json(), { authenticated: false });
  const noConfig = await worker.fetch(req(api + "/status"), {}, ctx);
  assert.deepEqual(await noConfig.json(), {
    ...expected, authRequired: false, authenticated: true, cardConfigured: false,
    cardSource: "none", serverCardConfigured: false, r2Enabled: false,
  });
});

test("Worker verifies user-supplied baseUrl + cardCode live and blocks SSRF", async (t) => {
  const ctx = makeContext();
  t.mock.method(globalThis, "fetch", async (value, init) => {
    const u = new URL(value);
    if (u.hostname === "not-h3.example") return Response.json({ hello: "world" });
    assert.equal(u.hostname, "custom-h3.example");
    if (init.headers.Authorization !== "Bearer valid-card") return new Response("denied", { status: 401 });
    return Response.json({ presets: [{ name: "standard_portrait", family: "recipe", available: true, durations: [15] }] });
  });
  const ssrf = await worker.fetch(req(api + "/config", jsonBody({ baseUrl: "https://127.0.0.1", cardCode: "valid-card" })), {}, ctx);
  assert.equal(ssrf.status, 400);
  const fakeH3 = await worker.fetch(req(api + "/config", jsonBody({ baseUrl: "https://not-h3.example", cardCode: "valid-card" })), {}, ctx);
  assert.equal(fakeH3.status, 400);
  assert.equal(fakeH3.headers.get("Set-Cookie"), null);
  const bad = await worker.fetch(req(api + "/config", jsonBody({ baseUrl: "https://custom-h3.example/v1", cardCode: "bad-card" })), {}, ctx);
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.get("Set-Cookie"), null);
  const good = await worker.fetch(req(api + "/config", jsonBody({ baseUrl: "https://custom-h3.example/api/v1/", cardCode: "valid-card" })), {}, ctx);
  assert.equal(good.status, 200);
  const cookies = good.headers.getSetCookie ? good.headers.getSetCookie() : [good.headers.get("Set-Cookie")];
  assert.ok(cookies.some((c) => c.startsWith("__h3_card=") && c.includes("HttpOnly")));
  assert.ok(cookies.some((c) => c.startsWith("__h3_base=") && c.includes("HttpOnly")));
  const body = await good.json();
  assert.equal(body.baseUrl, "https://custom-h3.example");
  assert.equal(body.cardSource, "local");
  assert.ok(body.presets.length > 0);
  assert.ok(!JSON.stringify(body).includes("valid-card"));
});

test("connection verification requires a live usable preset even when normal reads cached a fallback", async (t) => {
  const ctx = makeContext();
  const site = { H3_BASE_URL: "https://test-presets.example", H3_CARD_CODE: "preset-card" };
  let presets = [];
  t.mock.method(globalThis, "fetch", async () => Response.json({ presets }));
  const read = await worker.fetch(req(api + "/presets"), site, ctx);
  assert.equal((await read.json()).source, "fallback");
  for (const list of [[], [{ name: "unknown", family: "unrecognized" }],
    [{ name: "standard", family: "direct", available: false }], [{ name: "up", family: "upscale" }]]) {
    presets = list;
    const res = await worker.fetch(req(api + "/config", jsonBody({ cardCode: site.H3_CARD_CODE })), site, ctx);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, "no_available_presets");
    assert.equal(res.headers.get("Set-Cookie"), null);
  }
});

test("H3 job routes create, poll with waitUntil, cancel, fall back to R2 after expiry, persist and delete", async (t) => {
  const waiting = { id, status: "pending", preset: "standard_portrait", prompt: "海边日落" };
  const done = { ...waiting, status: "done", has_video: true, has_poster: true };
  const bucket = makeBucket();
  const ctx = makeContext();
  const run = (path, init) => worker.fetch(req(path, withAuth(init)), { ...env, H3_MEDIA: bucket }, ctx);
  let expired = false;
  let deleteFailed = false;
  t.mock.method(globalThis, "fetch", async (value, init) => {
    assert.equal(init.headers.Authorization, "Bearer " + env.H3_CARD_CODE);
    assert.equal(init.redirect, "manual");
    const { pathname } = new URL(value);
    if (pathname.endsWith("/presets")) return Response.json({ presets: [] });
    if (pathname.endsWith("/jobs") && init.method === "POST") {
      assert.equal(init.headers["Idempotency-Key"], "same-draft");
      assert.deepEqual(JSON.parse(init.body), { preset: waiting.preset, prompt: waiting.prompt });
      return Response.json({ job: waiting, replayed: false });
    }
    if (pathname.endsWith("/cancel")) return Response.json({ job: { ...waiting, status: "cancelled" } });
    if (pathname.endsWith("/video")) {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(6 * 1024 * 1024));
          controller.enqueue(bytes);
          controller.close();
        },
      });
      return new Response(body, { headers: { "Content-Type": "video/mp4" } });
    }
    if (pathname.endsWith("/poster")) return new Response(bytes, { headers: { "Content-Type": "image/webp", "Content-Length": "10" } });
    if (init.method === "DELETE") return new Response(null, { status: deleteFailed ? 500 : 404 });
    if (expired) return new Response(env.H3_CARD_CODE, { status: 404 });
    return Response.json({ job: { ...done, progress: encodeURIComponent(env.ACCESS_TOKEN), error: env.H3_CARD_CODE, extra: env.H3_CARD_CODE } });
  });
  assert.ok((await (await run(api + "/presets")).json()).presets.length > 0);
  const created = await run(api + "/jobs", jsonBody({ preset: waiting.preset, prompt: waiting.prompt, idempotencyKey: "same-draft", ignored: true }));
  assert.equal((await created.json()).job.status, "pending");
  assert.equal((await (await run(api + "/jobs/42/cancel", jsonBody({}))).json()).job.status, "cancelled");
  const detail = await run(api + "/jobs/42");
  assert.equal(detail.status, 200);
  const result = await detail.json();
  assert.equal(result.job.status, "done");
  assert.equal(result.job.progress, "[已隐藏]");
  assert.equal(result.job.error, "[已隐藏]");
  assert.equal(result.job.extra, undefined);
  assert.equal(result.persisted, false);
  assert.equal(ctx.pending.length, 1);
  await Promise.all(ctx.pending);
  assert.deepEqual(bucket.parts, [6 * 1024 * 1024, 10]);
  expired = true;
  const saved = await (await run(api + "/jobs/42")).json();
  assert.equal(saved.storage, "r2");
  assert.equal(saved.job.prompt, done.prompt);
  assert.equal(saved.posterUrl, mediaPath + "?kind=poster");
  assert.equal((await (await run(api + "/jobs/42/persist", jsonBody({}))).json()).persisted, true);
  deleteFailed = true;
  assert.equal((await run(api + "/jobs/42", { method: "DELETE" })).status, 500);
  // R2 tombstone & archive cleanup runs FIRST per v2.0 contract so background saves can never resurrect deleted jobs.
  assert.equal(await bucket.head(r2VideoKey(id)), null);
  assert.equal((await run(api + "/jobs/42/cancel", jsonBody({}))).status, 404);
  deleteFailed = false;
  assert.deepEqual(await (await run(api + "/jobs/42", { method: "DELETE" })).json(), { deleted: true });
  assert.equal((await run(api + "/jobs/42")).status, 404);
  assert.equal((await run(mediaPath)).status, 404);
  assert.deepEqual((await (await run(api + "/library")).json()).items, []);
});

test("opaque job IDs survive submission, polling, cancellation, archival, playback and batch deletion", async (t) => {
  const bucket = makeBucket();
  const ctx = makeContext();
  const run = (path, init) => worker.fetch(req(path, withAuth(init)), { ...env, H3_MEDIA: bucket }, ctx);
  const jobId = "0Az_9-xY";
  const path = api + "/jobs/" + jobId;
  let expired = false;
  let responseId = jobId;
  const deleted = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { pathname } = new URL(url);
    if (init.method === "DELETE") {
      deleted.push(pathname.split("/").pop());
      return new Response(null, { status: 204 });
    }
    if (expired) return new Response(null, { status: 404 });
    if (pathname.endsWith("/jobs")) return Response.json({ job: { id: responseId, status: "pending" } });
    if (pathname.endsWith("/" + jobId + "/cancel")) return Response.json({ job: { id: jobId, status: "cancelled" } });
    if (pathname.endsWith("/" + jobId + "/video")) return new Response(bytes, { headers: { "Content-Type": "video/mp4" } });
    assert.ok(pathname.endsWith("/" + jobId));
    return Response.json({ job: { id: responseId, status: "done", has_video: true } });
  });
  const payload = jsonBody({ preset: portrait.name, prompt: "雨夜", characterName: "小雪" });
  assert.equal((await (await run(api + "/jobs", payload)).json()).job?.id, jobId);
  assert.equal((await (await run(path + "/cancel", jsonBody({}))).json()).job.status, "cancelled");
  responseId = jobId.toLowerCase();
  assert.equal((await run(path)).status, 502);
  responseId = jobId;
  assert.equal((await (await run(path)).json()).videoUrl, "/__h3/media/" + jobId + "?kind=video");
  await Promise.all(ctx.pending);
  expired = true;
  assert.equal((await (await run(path)).json()).characterName, "小雪");
  assert.equal((await (await run(path + "/persist", jsonBody({}))).json()).persisted, true);
  assert.equal(await (await run("/__h3/media/" + jobId)).text(), "0123456789");
  const batch = (ids) => run(api + "/jobs/batch-delete", jsonBody({ ids }));
  for (const bad of ["x/y", "a.b", " ", "a".repeat(65), null, -1, 1.5]) {
    assert.equal((await batch([jobId, bad])).status, 400);
  }
  assert.deepEqual(deleted, []);
  assert.deepEqual((await (await batch([jobId, 42, "42", "0042"])).json()).deleted, [jobId, 42, "0042"]);
  // Upstream DELETEs run concurrently. Only the API response above is ordered.
  assert.deepEqual([...deleted].sort(), [jobId, "42", "0042"].sort());
  assert.equal((await run(path)).status, 404);
});

test("reused upstream IDs never mix two archives or target a newer job on delete", async (t) => {
  const bucket = makeBucket();
  const ctx = makeContext();
  const run = (host, path, init) => worker.fetch(req(path, withAuth(init)), {
    ...env, H3_BASE_URL: "https://" + host + ".example", H3_MEDIA: bucket,
  }, ctx);
  const created = new Set();
  const deleted = [];
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests++;
    const { hostname, pathname } = new URL(url);
    if (pathname.endsWith("/jobs")) {
      const key = init.headers["Idempotency-Key"];
      const replayed = created.has(key);
      created.add(key);
      return Response.json({ job: { id, status: "pending" }, replayed });
    }
    assert.match(pathname, /\/jobs\/42(\/|$)/);
    if (init.method === "DELETE") {
      deleted.push(hostname);
      return new Response(null, { status: 204 });
    }
    if (pathname.endsWith("/video")) return new Response(hostname, { headers: { "Content-Type": "video/mp4" } });
    if (pathname.endsWith("/cancel")) return Response.json({ job: { id, status: "cancelled" } });
    return Response.json({ job: { id, status: "done", prompt: hostname, has_video: true } });
  });
  const create = async (host, key) => {
    const res = await run(host, api + "/jobs", jsonBody({ preset: portrait.name, characterName: key, idempotencyKey: encodeURIComponent(key) }));
    assert.equal(res.status, 200);
    return (await res.json()).job.id;
  };
  const getJob = async (host, key) => (await run(host, api + "/jobs/" + key)).json();
  const video = async (key) => (await run("second", "/__h3/media/" + key)).text();
  const first = await create("first", "青山");
  assert.equal(first, id);
  assert.equal((await run("second", api + "/jobs/" + first)).status, 409);
  await getJob("first", first);
  await Promise.all(ctx.pending);
  const second = await create("second", "碧水");
  assert.notEqual(String(second), String(first));
  assert.equal(await create("second", "碧水"), second);
  assert.equal((await run("first", api + "/jobs/" + second + "/cancel", jsonBody({}))).status, 409);
  assert.equal((await (await run("second", api + "/jobs/" + second + "/cancel", jsonBody({}))).json()).job.id, second);
  assert.equal(await video(second), "second.example");
  const persisted = await (await run("second", api + "/jobs/" + second + "/persist", jsonBody({}))).json();
  assert.equal(persisted.job.id, second);
  assert.equal(persisted.characterName, "碧水");
  const before = requests;
  assert.equal((await getJob("second", first)).job.prompt, "first.example");
  assert.equal((await getJob("first", second)).job.prompt, "second.example");
  assert.equal(await video(first), "first.example");
  assert.equal(await video(second), "second.example");
  assert.equal(requests, before);
  assert.equal((await run("second", api + "/jobs/" + first, { method: "DELETE" })).status, 200);
  assert.deepEqual(deleted, []);
  const third = await create("second", "山雨");
  assert.notEqual(third, second);
  assert.notEqual(String(third), String(first));
  assert.equal(await create("second", "碧水"), second);
  assert.equal((await getJob("second", third)).job.id, third);
  await Promise.all(ctx.pending);
  const batch = (ids) => run("second", api + "/jobs/batch-delete", jsonBody({ ids }));
  assert.deepEqual((await (await batch([second])).json()).deleted, [second]);
  assert.deepEqual(deleted, []);
  assert.equal((await getJob("second", third)).characterName, "山雨");
  assert.deepEqual((await (await batch([third])).json()).deleted, [third]);
  assert.deepEqual(deleted, ["second.example"]);
});

test("legacy archives survive ID reuse, including concurrent creates with one idempotency key", async (t) => {
  const bucket = makeBucket();
  const legacy = await seedBucket(bucket);
  const ctx = makeContext();
  const run = (path, init) => worker.fetch(req(path, withAuth(init)), { ...env, H3_MEDIA: bucket }, ctx);
  const upstream = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    upstream.push(init.method);
    assert.ok(url.endsWith("/jobs"));
    return Response.json({ job: { id, status: "pending" } });
  });
  const create = async () => (await (await run(api + "/jobs", jsonBody({
    preset: portrait.name, prompt: "新任务", idempotencyKey: "same-submission",
  }))).json()).job.id;
  const [one, two] = await Promise.all([create(), create()]);
  assert.equal(one, two);
  assert.notEqual(String(one), String(id));
  assert.equal((await (await run(api + "/jobs/" + id)).json()).job.prompt, legacy.prompt);
  assert.equal((await run(api + "/jobs/" + id, { method: "DELETE" })).status, 200);
  assert.deepEqual(upstream, ["POST", "POST"]);
});

test("mixed archives paginate by storage time even when the cursor entry is removed", async () => {
  const bucket = makeBucket();
  const list = async (params) => (await worker.fetch(req(api + "/library?" + params, withAuth()), { ...env, H3_MEDIA: bucket }, makeContext())).json();
  const meta = await seedBucket(bucket);
  for (const [key, time] of [["z", 10], ["0007", 30], ["90071992547409931", 20], ["A_B", 20], [42, 0]]) {
    const saved = await bucket.put(r2MetaKey(key), JSON.stringify({ ...meta, h3JobId: key }));
    saved.uploaded = new Date(time);
  }
  const page1 = await list("limit=2");
  assert.deepEqual(page1.items.map((item) => item.h3JobId), ["0007", "A_B"]);
  assert.equal(page1.totalCount, 5);
  await bucket.delete(r2MetaKey("A_B"));
  const page2 = await list("limit=2&cursor=" + page1.nextCursor);
  assert.deepEqual(page2.items.map((item) => item.h3JobId), ["90071992547409931", "z"]);
  const page3 = await list("limit=2&cursor=" + page2.nextCursor);
  assert.deepEqual(page3.items.map((item) => item.h3JobId), [42]);
  assert.equal(page3.items[0].videoBytes, bytes.length);
  assert.equal(page3.hasMore, false);
});

test("H3 job persistence preserves a 10,500-character prompt in R2 and the library", async (t) => {
  const prompt = "镜".repeat(10_500);
  const bucket = makeBucket();
  const ctx = makeContext();
  const run = (path, init) => worker.fetch(req(path, withAuth(init)), { ...env, H3_MEDIA: bucket }, ctx);
  await bucket.put(r2VideoKey(id), bytes);
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(new URL(url).pathname, "/api/v1/jobs/" + id);
    return Response.json({ job: { id, status: "done", has_video: true, prompt } });
  });

  const saved = await run(api + "/jobs/" + id + "/persist", jsonBody({}));
  assert.equal(saved.status, 200);
  const meta = await (await bucket.get(r2MetaKey(id))).json();
  assert.equal(meta.prompt, prompt);

  const library = await run(api + "/library");
  assert.equal(library.status, 200);
  assert.deepEqual((await library.json()).items, [{ ...meta, archivedAt: Date.parse("2026-10-01T00:00:00Z") }]);
});

test("DELETE still cleans R2 archive cleanly when upstream H3 returns 401 (expired/changed card)", async (t) => {
  const bucket = makeBucket();
  await seedBucket(bucket);
  const ctx = makeContext();
  t.mock.method(globalThis, "fetch", async () => new Response("expired", { status: 401 }));
  const res = await worker.fetch(req(api + "/jobs/" + id, withAuth({ method: "DELETE" })), { ...env, H3_MEDIA: bucket }, ctx);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { deleted: true });
  assert.equal(await bucket.head(r2VideoKey(id)), null);
});

test("deleting during a background save prevents the R2 job and media from reappearing", async (t) => {
  const bucket = makeBucket();
  const ctx = makeContext();
  const run = (path, init) => worker.fetch(req(path, withAuth(init)), { ...env, H3_MEDIA: bucket }, ctx);
  const { promise: mediaStarted, resolve: startMedia } = Promise.withResolvers();
  const { promise: releaseMedia, resolve: finishMedia } = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("?download=1")) {
      startMedia();
      await releaseMedia;
      return new Response(bytes, { headers: { "Content-Type": "video/mp4", "Content-Length": "10" } });
    }
    return Response.json({ job: { id, status: "done", has_video: true } });
  });
  assert.equal((await run(api + "/jobs/42")).status, 200);
  await mediaStarted;
  try {
    assert.equal((await run(api + "/jobs/42", { method: "DELETE" })).status, 200);
  } finally {
    finishMedia();
  }
  await Promise.all(ctx.pending);
  assert.equal(await bucket.head(r2VideoKey(id)), null);
  assert.equal((await run(mediaPath)).status, 404);
});

test("Worker streams H3 direct and signed media without exposing secrets or signed URLs", async (t) => {
  let signed = true;
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    const host = new URL(url).hostname;
    const headers = new Headers(init.headers);
    if (host === "h3.example") {
      assert.equal(headers.get("Authorization"), "Bearer " + env.H3_CARD_CODE);
      if (!signed) {
        return new Response(env.H3_CARD_CODE, {
          status: 416, headers: { "Content-Range": "bytes */10", "Content-Type": "text/plain" },
        });
      }
      return new Response(null, { status: 302, headers: { Location: "https://objects.example/signed?opaque=secret" } });
    }
    assert.equal(host, "objects.example");
    assert.equal(headers.get("Authorization"), null);
    assert.equal(headers.get("X-Access-Token"), null);
    assert.equal(init.redirect, "manual");
    if (init.method === "HEAD") return new Response(null, { status: 403 });
    const ranged = headers.has("Range");
    const resultHeaders = { "Content-Type": "video/mp4", "Content-Length": ranged ? "2" : "10" };
    if (ranged) {
      assert.equal(headers.get("Range"), "bytes=0-1");
      resultHeaders["Content-Range"] = "bytes 0-1/10";
    }
    return new Response(ranged ? bytes.slice(0, 2) : bytes, { status: ranged ? 206 : 200, headers: resultHeaders });
  });
  const run = (path, init) => worker.fetch(req(path, withAuth(init)), env, makeContext());
  const part = await run(mediaPath + "?kind=video&download=1", { headers: { Range: "bytes=0-1" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("Location"), null);
  assert.equal(part.headers.get("Content-Range"), "bytes 0-1/10");
  assert.match(part.headers.get("Content-Disposition"), /attachment/);
  assert.equal(await part.text(), "01");
  const head = await run(mediaPath, { method: "HEAD", headers: { Range: "bytes=0-1" } });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("Content-Length"), "10");
  assert.equal(head.body, null);
  signed = false;
  const invalid = await run(mediaPath, { headers: { Range: "bytes=20-" } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("Content-Range"), "bytes */10");
  assert.equal(invalid.body, null);
  assert.equal(fetch.mock.callCount(), 6);
});

test("Worker accepts URL and multipart images with size caps and redirect safety", async (t) => {
  const run = (init) => worker.fetch(req(api + "/uploads", withAuth(init)), env, makeContext());
  const max = H3_UPLOAD_MAX_BYTES.image;
  let uploaded = 0;
  let stopped = false;
  t.mock.method(globalThis, "fetch", async (value, init) => {
    const url = new URL(value);
    if (url.hostname === "images.example") {
      assert.equal(new Headers(init.headers).get("Authorization"), null);
      assert.equal(init.redirect, "manual");
      if (url.pathname === "/redirect") return Response.redirect("https://127.0.0.1/file", 302);
      if (url.pathname === "/big") {
        const stream = new ReadableStream({
          pull(controller) { controller.enqueue(new Uint8Array(max / 4)); },
          cancel() { stopped = true; },
        });
        return new Response(stream, { headers: { "Content-Type": "image/png" } });
      }
      return new Response(bytes, { headers: { "Content-Type": "image/png", "Content-Length": "10" } });
    }
    assert.equal(url.hostname, "h3.example");
    assert.equal(init.headers.Authorization, "Bearer " + env.H3_CARD_CODE);
    if (url.pathname.endsWith("/presign")) return new Response(null, { status: 404 });
    assert.equal(url.pathname, "/api/v1/uploads");
    assert.equal(await init.body.get("files").text(), "0123456789");
    uploaded++;
    return Response.json({ items: [{ ref: "stored-image" }] });
  });

  const fromUrl = (imageUrl) => run(jsonBody({ kind: "image", imageUrl }));
  assert.equal((await (await fromUrl("https://images.example/image")).json()).ref, "stored-image");
  for (const url of ["http://images.example/image", "https://[::1]/a", "https://images.example/redirect", "https://device.home.arpa/a"]) {
    assert.equal((await fromUrl(url)).status, 400, url);
  }
  assert.equal((await fromUrl("https://images.example/big")).status, 413);
  assert.equal(stopped, true);
  const form = new FormData();
  form.set("file", new Blob([bytes], { type: "image/png" }), "图.png");
  form.set("kind", "image");
  assert.equal((await (await run({ method: "POST", body: form })).json()).ref, "stored-image");
  form.set("file", new Blob([new Uint8Array(max + 1)], { type: "image/png" }), "oversize.png");
  assert.equal((await run({ method: "POST", body: form })).status, 413);
  assert.equal(uploaded, 2);
});

test("multipart video streams to H3 across boundary splits and rejects a mismatched trailing kind", async (t) => {
  const requestBoundary = "test-boundary";
  const file = "first\r\n--test-boundary-not-delimiter\r\nlast";
  const run = async (kind) => {
    const body = new TextEncoder().encode(
      '--' + requestBoundary + '\r\nContent-Disposition: form-data; name="file"; filename="ref.mp4"\r\n' +
      "Content-Type: video/mp4\r\n\r\n" + file +
      '\r\n--' + requestBoundary + '\r\nContent-Disposition: form-data; name="kind"\r\n\r\n' +
      kind + "\r\n--" + requestBoundary + "--\r\n",
    );
    let offset = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (offset >= body.length) { controller.close(); return; }
        controller.enqueue(body.subarray(offset, offset + 3));
        offset += 3;
      },
    });
    return worker.fetch(req(api + "/uploads", withAuth({
      method: "POST", headers: { "Content-Type": 'multipart/form-data; boundary="' + requestBoundary + '"' },
      body: stream, duplex: "half",
    })), env, makeContext());
  };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new URL(url).pathname, "/api/v1/uploads/video");
    assert.ok(init.body instanceof ReadableStream);
    const form = await new Response(init.body, { headers: init.headers }).formData();
    assert.equal(await form.get("file").text(), file);
    return Response.json({ item: { ref: "stored-video" } });
  });
  const result = await run("video");
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ref: "stored-video", name: "ref.mp4", size: file.length, seconds: null });
  assert.equal((await run("audio")).status, 400);
});

test("multipart video enforces the byte limit against a lengthless stream", async (t) => {
  const encoder = new TextEncoder();
  const head = encoder.encode('--test\r\nContent-Disposition: form-data; name="kind"\r\n\r\nvideo\r\n' +
    '--test\r\nContent-Disposition: form-data; name="file"; filename="ref.mp4"\r\nContent-Type: video/mp4\r\n\r\n');
  const chunk = new Uint8Array(4 * 1024 * 1024);
  let sent = 0;
  let cancelled = false;
  const input = new ReadableStream({
    start(controller) { controller.enqueue(head); },
    pull(controller) { sent += chunk.length; controller.enqueue(chunk); },
    cancel() { cancelled = true; },
  });
  let received = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    for await (const block of init.body) received += block.length;
    assert.fail("An oversized body must not produce a successful upstream upload");
  });
  const request = req(api + "/uploads", withAuth({
    method: "POST", body: input, duplex: "half", headers: { "Content-Type": "multipart/form-data; boundary=test" },
  }));
  const response = await worker.fetch(request, env, makeContext());
  assert.equal(response.status, 413);
  assert.ok(received >= H3_UPLOAD_MAX_BYTES.video - chunk.length);
  assert.ok(sent <= H3_UPLOAD_MAX_BYTES.video + chunk.length * 2);
  assert.equal(cancelled, true);
});

test("Security: custom baseUrl never leaks env.H3_CARD_CODE, redacts cookie card in media headers, hides H3_BASE_URL unauthed, and blocks self-loop/.lan/.onion", async (t) => {
  let outboundCalls = 0;
  let lastAuth = "";
  let lastHost = "";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    outboundCalls++;
    const u = new URL(url);
    lastHost = u.hostname;
    lastAuth = new Headers(init?.headers).get("Authorization") || "";
    if (u.pathname.endsWith("/video")) {
      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": "video/mp4",
          "Content-Length": "10",
          "ETag": '"my-local-cookie-card-123"',
          "Content-Range": "bytes 0-9/10",
          "Accept-Ranges": "evil-header",
        },
      });
    }
    return Response.json({ presets: [{ name: "standard_portrait", family: "recipe", available: true, durations: [15] }] });
  });

  const privEnv = {
    ACCESS_TOKEN: env.ACCESS_TOKEN,
    H3_CARD_CODE: "SUPER-SECRET-WORKER-CARD",
    H3_BASE_URL: "https://private-h3.example",
  };
  const ctx = makeContext();

  // 1) Unauthenticated /status hides private H3_BASE_URL (empty, no third-party default).
  const unauthedStatus = await (await worker.fetch(req(api + "/status"), privEnv, ctx)).json();
  assert.equal(unauthedStatus.defaultBaseUrl, "");
  assert.equal(unauthedStatus.baseUrl, "");
  // Empty H3_BASE_URL has no built-in default domain and requires user baseUrl in /config.
  const emptyBaseEnv = { ACCESS_TOKEN: env.ACCESS_TOKEN, H3_CARD_CODE: "card-only" };
  const emptyStatus = await (await worker.fetch(req(api + "/status", withAuth()), emptyBaseEnv, ctx)).json();
  assert.equal(emptyStatus.defaultBaseUrl, "");
  assert.equal(emptyStatus.baseUrl, "");
  assert.equal(emptyStatus.cardConfigured, false);
  const missingBaseCfg = await worker.fetch(req(api + "/config", withAuth(jsonBody({ cardCode: "c1" }))), emptyBaseEnv, ctx);
  assert.equal(missingBaseCfg.status, 400);
  // Authenticated /status shows configured private H3_BASE_URL.
  const authedStatus = await (await worker.fetch(req(api + "/status", withAuth()), privEnv, ctx)).json();
  assert.equal(authedStatus.defaultBaseUrl, "https://private-h3.example");

  // 2) Misconfigured env.H3_BASE_URL does NOT break /status, /auth, or /logout.
  const brokenEnv = { ACCESS_TOKEN: env.ACCESS_TOKEN, H3_BASE_URL: "http://not-https" };
  assert.equal((await worker.fetch(req(api + "/status"), brokenEnv, ctx)).status, 200);
  assert.equal((await worker.fetch(req(api + "/auth", jsonBody({ passphrase: env.ACCESS_TOKEN })), brokenEnv, ctx)).status, 200);
  assert.equal((await worker.fetch(req(api + "/logout", { method: "POST" }), brokenEnv, ctx)).status, 200);

  // 3) /config with custom baseUrl and no cardCode never leaks env.H3_CARD_CODE.
  const steal = await worker.fetch(req(api + "/config", withAuth(jsonBody({ baseUrl: "https://attacker.example" }))), privEnv, ctx);
  assert.equal(steal.status, 400);
  assert.equal(outboundCalls, 0);

  // 4) Forged __h3_base cookie without __h3_card never falls back to env.H3_CARD_CODE.
  const forged = withAuth({ headers: { Cookie: "__h3_base=" + encodeURIComponent("https://attacker.example") } });
  const fStatus = await (await worker.fetch(req(api + "/status", forged), privEnv, ctx)).json();
  assert.equal(fStatus.cardConfigured, false);
  assert.equal(fStatus.cardSource, "none");
  assert.equal((await worker.fetch(req(api + "/presets", forged), privEnv, ctx)).status, 503);
  assert.equal((await worker.fetch(req(mediaPath, forged), privEnv, ctx)).status, 503);
  assert.equal(outboundCalls, 0);

  // 5) SSRF: self-loop origin, .lan, and .onion are blocked on both /config and /uploads.
  for (const badBase of [origin, "https://nas.lan", "https://hidden.onion"]) {
    assert.equal(
      (await worker.fetch(req(api + "/config", withAuth(jsonBody({ baseUrl: badBase, cardCode: "user-card" }))), privEnv, ctx)).status,
      400,
      badBase,
    );
  }
  for (const badImg of [origin + "/a.png", "https://nas.lan/a.png", "https://hidden.onion/a.png"]) {
    assert.equal(
      (await worker.fetch(req(api + "/uploads", withAuth(jsonBody({ kind: "image", imageUrl: badImg }))), privEnv, ctx)).status,
      400,
      badImg,
    );
  }
  assert.equal(outboundCalls, 0);

  // 6) readMedia redacts local cookie cardCode from ETag and strips invalid Accept-Ranges header.
  const localCardInit = withAuth({ headers: { Cookie: "__h3_card=my-local-cookie-card-123" } });
  const mediaRes = await worker.fetch(req(mediaPath + "?kind=video", localCardInit), privEnv, ctx);
  assert.equal(mediaRes.status, 200);
  assert.equal(mediaRes.headers.get("ETag"), null);
  assert.equal(mediaRes.headers.get("Accept-Ranges"), null);
  assert.equal(mediaRes.headers.get("Content-Range"), "bytes 0-9/10");
  assert.equal(lastHost, "private-h3.example");
  assert.equal(lastAuth, "Bearer my-local-cookie-card-123");
});

test("Worker supports library search/totalVideoBytes/characters, batch-delete cap, and upscale preset retention", async (t) => {
  const bucket = makeBucket();
  const ctx = makeContext();
  const testEnv = { H3_BASE_URL: "https://h3.example", H3_CARD_CODE: "card-ok", ACCESS_TOKEN: env.ACCESS_TOKEN, H3_MEDIA: bucket };
  const deletedUpstream = [];
  t.mock.method(globalThis, "fetch", async (input, init = {}) => {
    const u = new URL(typeof input === "string" ? input : input.url);
    if (u.pathname.endsWith("/presets")) {
      return Response.json({
        presets: [
          { name: "standard_portrait", family: "recipe", available: true, durations: [15] },
          { name: "hd_upscale", family: "upscale", available: true },
        ],
      });
    }
    if (init.method === "DELETE" && u.pathname.includes("/jobs/")) {
      deletedUpstream.push(Number(u.pathname.split("/").pop()));
      return new Response(null, { status: 204 });
    }
    throw new Error("unexpected fetch: " + u.href);
  });
  await bucket.put("h3/jobs/10/video.mp4", new Uint8Array(100));
  await bucket.put("h3/jobs/10/meta.json", JSON.stringify({
    h3JobId: 10, preset: "standard_portrait", prompt: "雨夜推门回头", characterName: "林晚",
    width: 720, height: 1280, seconds: 15, hasPoster: false, videoKey: "h3/jobs/10/video.mp4",
    posterKey: null, createdAt: "2026-11-29T00:00:00Z", persistedAt: "2026-11-29T00:00:01Z",
  }));
  await bucket.put("h3/jobs/11/video.mp4", new Uint8Array(250));
  await bucket.put("h3/jobs/11/meta.json", JSON.stringify({
    h3JobId: 11, preset: "standard_portrait", prompt: "海边日落奔跑", characterName: "星野",
    width: 720, height: 1280, seconds: 15, hasPoster: false, videoKey: "h3/jobs/11/video.mp4",
    posterKey: null, createdAt: "2026-11-29T00:00:02Z", persistedAt: "2026-11-29T00:00:03Z",
  }));

  const presets = await (await worker.fetch(req(api + "/presets?fresh=1", withAuth()), testEnv, ctx)).json();
  const up = presets.presets.find((p) => p.name === "hd_upscale");
  assert.ok(up && up.family === "upscale" && up.inputKind === "video");

  const full = await (await worker.fetch(req(api + "/library", withAuth()), testEnv, ctx)).json();
  assert.equal(full.totalCount, 2);
  assert.equal(full.totalVideoBytes, 350);
  assert.deepEqual(full.characters, ["星野", "林晚"]);

  const search = await (await worker.fetch(req(api + "/library?q=" + encodeURIComponent("推门"), withAuth()), testEnv, ctx)).json();
  assert.deepEqual(search.items.map((i) => i.h3JobId), [10]);

  const tooMany = await worker.fetch(
    req(api + "/jobs/batch-delete", withAuth(jsonBody({ ids: Array.from({ length: 13 }, (_, i) => i + 1) }))),
    testEnv,
    ctx,
  );
  assert.equal(tooMany.status, 400);

  const batch = await (await worker.fetch(
    req(api + "/jobs/batch-delete", withAuth(jsonBody({ ids: [10, 11, 10] }))),
    testEnv,
    ctx,
  )).json();
  assert.equal(batch.ok, true);
  assert.deepEqual(batch.deleted.sort((a, b) => a - b), [10, 11]);
  assert.deepEqual(batch.failed, []);
  assert.deepEqual(deletedUpstream.sort((a, b) => a - b), [10, 11]);

  const after = await (await worker.fetch(req(api + "/library", withAuth()), testEnv, ctx)).json();
  assert.equal(after.totalCount, 0);
  assert.equal(after.totalVideoBytes, 0);
  assert.equal(after.totalsTruncated, false);

  // P1-4: q 搜索只匹配脱敏后文本，不能探测隐藏密钥；P2-8: 10 页列表截断时返回 totalsTruncated=true。
  await bucket.put("h3/jobs/20/meta.json", JSON.stringify({
    h3JobId: 20, preset: "standard_portrait", prompt: "暗夜 " + testEnv.H3_CARD_CODE + " 镜头", characterName: "林晚",
    width: 720, height: 1280, seconds: 15, hasPoster: false, videoKey: "h3/jobs/20/video.mp4",
    posterKey: null, createdAt: "2026-11-29T00:00:04Z", persistedAt: "2026-11-29T00:00:05Z",
  }));
  const leakProbe = await (await worker.fetch(req(api + "/library?q=" + encodeURIComponent("card-ok"), withAuth()), testEnv, ctx)).json();
  assert.deepEqual(leakProbe.items, []);
  const cleanSearch = await (await worker.fetch(req(api + "/library?q=" + encodeURIComponent("暗夜"), withAuth()), testEnv, ctx)).json();
  assert.deepEqual(cleanSearch.items.map((i) => i.h3JobId), [20]);
  assert.equal(cleanSearch.items[0].prompt, "暗夜 [已隐藏] 镜头");

  const origList = bucket.list.bind(bucket);
  bucket.list = async ({ cursor }) => ({
    objects: [{ key: "h3/jobs/20/meta.json", size: 10 }, { key: "h3/jobs/20/video.mp4", size: 50 }],
    truncated: true,
    cursor: "c-" + (Number((cursor || "c-0").slice(2)) + 1),
  });
  try {
    const truncatedRes = await (await worker.fetch(req(api + "/library", withAuth()), testEnv, ctx)).json();
    assert.equal(truncatedRes.totalsTruncated, true);
  } finally { bucket.list = origList; }
});

test("proxy forwards x-rp-sync-password only for GET /image/api/library on custom configured upstream", async (t) => {
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    seen.push({ url: String(url), password: new Headers(init.headers).get("x-rp-sync-password") });
    return new Response("ok", { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const ctx = makeContext();
  // 默认 GitHub Pages 上游不透传密码。
  await worker.fetch(req("/image/api/library", { headers: { "x-rp-sync-password": "secret-pass" } }), {}, ctx);
  assert.equal(seen.at(-1).password, null);
  // 自定义上游的普通路径不透传密码。
  const customEnv = { UPSTREAM_ORIGIN: "https://my-rp.pages.dev", UPSTREAM_BASE_PATH: "" };
  await worker.fetch(req("/", { headers: { "x-rp-sync-password": "secret-pass" } }), customEnv, ctx);
  assert.equal(seen.at(-1).password, null);
  // 自定义上游的 GET /image/api/library 透传密码。
  await worker.fetch(req("/image/api/library", { headers: { "x-rp-sync-password": "secret-pass" } }), customEnv, ctx);
  assert.equal(seen.at(-1).url, "https://my-rp.pages.dev/image/api/library");
  assert.equal(seen.at(-1).password, "secret-pass");
});

test("vanilla=1 skips addon injection and chat-proxy enforces auth, SSRF/redirect guards, and SSE streaming", async (t) => {
  const ctx = makeContext();
  const outbound = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const u = String(url);
    outbound.push({ url: u, headers: new Headers(init.headers), body: init.body });
    if (u.startsWith("https://sta1n156.github.io/")) {
      return new Response('<html><head><meta name="viewport" content="width=device-width"></head><body>hi</body></html>', {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
    if (u.includes("redirect.example")) {
      return new Response(null, { status: 302, headers: { Location: "https://other.example/v1" } });
    }
    if (u.includes("sse.example")) {
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    return Response.json({ error: { message: "bad key " + env.H3_CARD_CODE } }, { status: 400 });
  });

  const vanilla = await worker.fetch(req("/?vanilla=1"), env, ctx);
  assert.equal(vanilla.status, 200);
  const vanillaHtml = await vanilla.text();
  assert.ok(!vanillaHtml.includes("/__h3/addon.js"));

  assert.equal((await worker.fetch(req(api + "/chat-proxy", jsonBody({ endpoint: "https://sse.example/v1", payload: {} })), env, ctx)).status, 401);
  assert.equal((await worker.fetch(req(api + "/chat-proxy", withAuth(jsonBody({ endpoint: "https://127.0.0.1/v1", payload: {} }))), env, ctx)).status, 400);
  assert.equal((await worker.fetch(req(api + "/chat-proxy", withAuth(jsonBody({ endpoint: origin + "/v1", payload: {} }))), env, ctx)).status, 400);
  assert.equal((await worker.fetch(req(api + "/chat-proxy", withAuth(jsonBody({ endpoint: "https://redirect.example/v1", payload: {} }))), env, ctx)).status, 502);

  const sseRes = await worker.fetch(
    req(api + "/chat-proxy", withAuth(jsonBody({ endpoint: "https://sse.example/v1/chat/completions", apiKey: "user-k", payload: { model: "m1", stream: true } }))),
    env,
    ctx,
  );
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get("Content-Type"), /text\/event-stream/);
  assert.match(await sseRes.text(), /"finish_reason":"stop"/);
  assert.equal(outbound.at(-1).headers.get("Authorization"), "Bearer user-k");

  const errRes = await worker.fetch(
    req(api + "/chat-proxy", withAuth(jsonBody({ endpoint: "https://fail.example/v1/chat/completions", payload: { model: "m1" } }))),
    env,
    ctx,
  );
  assert.equal(errRes.status, 400);
  const errText = await errRes.text();
  assert.ok(!errText.includes(env.H3_CARD_CODE));
  assert.ok(errText.includes("[已隐藏]"));

  // Review #1 (P0): passwordless deployment blocks chat-proxy with 403.
  const openEnv = { ...env, ACCESS_TOKEN: "" };
  const blockedOpen = await worker.fetch(
    req(api + "/chat-proxy", jsonBody({ endpoint: "https://sse.example/v1/chat/completions", payload: { model: "m1" } })),
    openEnv,
    ctx,
  );
  assert.equal(blockedOpen.status, 403);

  // Review #9 (P2): invalid H3_BASE_URL must not break chat-proxy.
  const badH3BaseEnv = { ...env, H3_BASE_URL: "http://not-https" };
  const okWithBadH3Base = await worker.fetch(
    req(api + "/chat-proxy", withAuth(jsonBody({ endpoint: "https://sse.example/v1/chat/completions", apiKey: "user-k", payload: { model: "m1" } }))),
    badH3BaseEnv,
    ctx,
  );
  assert.equal(okWithBadH3Base.status, 200);
});

test("chat-proxy redacts JSON-escaped user apiKey and R2 meta serialization guarantees <=64KiB readable persistence", async (t) => {
  const ctx = makeContext();
  const bucket = makeBucket();
  const quotedKey = 'sk-"quote"\\slash';
  const escapedPrompt = ('\u0000"\\镜\n').repeat(3200); // 16,000 chars -> >65536 bytes if naively JSON-escaped!
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = String(url);
    if (u.includes("echo-key.example")) {
      return Response.json({ error: { message: "rejected " + quotedKey } }, { status: 400 });
    }
    if (u.includes("/jobs/88/video")) return new Response(bytes, { status: 200, headers: { "Content-Type": "video/mp4" } });
    if (u.includes("/jobs/88")) {
      return Response.json({ job: { id: 88, status: "done", preset: "standard_portrait", prompt: escapedPrompt, has_video: true, has_poster: false } });
    }
    return new Response("not found", { status: 404 });
  });

  // Review #10 (P2): JSON-escaped apiKey must be redacted cleanly.
  const errRes = await worker.fetch(
    req(api + "/chat-proxy", withAuth(jsonBody({ endpoint: "https://echo-key.example/v1/chat/completions", apiKey: quotedKey, payload: { model: "m1" } }))),
    env,
    ctx,
  );
  assert.equal(errRes.status, 400);
  const parsedErr = await errRes.json();
  assert.equal(parsedErr.error.message, "rejected [已隐藏]");

  // Review #2 (P1): 16,000-char prompt with heavy JSON escapes fits <= 65536 bytes and stays readable in R2 & library!
  const r2Env = { ...env, H3_MEDIA: bucket };
  const persisted = await worker.fetch(req(api + "/jobs/88/persist", withAuth(jsonBody({ characterName: "林晚" }))), r2Env, ctx);
  assert.equal(persisted.status, 200);
  const metaObj = await bucket.head("h3/jobs/88/meta.json");
  assert.ok(metaObj && metaObj.size <= 65536, "meta.json must not exceed 65536 bytes");
  const lib = await (await worker.fetch(req(api + "/library", withAuth()), r2Env, ctx)).json();
  assert.equal(lib.totalCount, 1);
  assert.equal(lib.items.length, 1);
  assert.equal(lib.items[0].h3JobId, 88);
  assert.ok(lib.items[0].prompt.length > 5000);
});

test("R2 archive persists and restores full original generation parameters even without characterName or after upstream expiry", async (t) => {
  const ctx = makeContext();
  const bucket = makeBucket();
  const r2Env = { ...env, H3_MEDIA: bucket };
  let upstreamBody = null;
  let expired = false;
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname.endsWith("/api/v1/jobs") && init.method === "POST") {
      upstreamBody = JSON.parse(init.body);
      return Response.json({ job: { id: 91, status: "pending", preset: "standard_landscape", workflow_id: "wf-h3-v2", prompt: "雨夜长镜头" } });
    }
    if (pathname.endsWith("/api/v1/jobs/91/video")) {
      return new Response(bytes, { status: 200, headers: { "Content-Type": "video/mp4", "Content-Length": String(bytes.length) } });
    }
    if (pathname.endsWith("/api/v1/jobs/91")) {
      if (expired) return new Response("gone", { status: 404 });
      return Response.json({
        job: {
          id: 91, status: "done", preset: "standard_landscape", workflow_id: "wf-h3-v2",
          prompt: "雨夜长镜头", width: 1280, height: 720, seconds: 15, has_video: true, has_poster: false,
        },
      });
    }
    return new Response("not found", { status: 404 });
  });

  const createRes = await worker.fetch(req(api + "/jobs", withAuth(jsonBody({
    preset: "standard_landscape",
    workflow_id: "wf-h3-v2",
    prompt: "雨夜长镜头",
    width: 1280,
    height: 720,
    seconds: 15,
    sampler_steps: 32,
    interpolate: true,
    images: ["img-1", "img-2"],
    imageRoles: ["正面全身", "场景环境"],
    imageMeta: [
      { role: "正面全身", label: "林晚·正面全身", character: "林晚", url: "https://images.example/front.png" },
      { role: "场景环境", label: "场景环境", url: "javascript:alert(1)" },
    ],
    ref_videos: ["vid-1"],
    refVideoNames: ["motion.mp4"],
    ref_audios: ["aud-1"],
    refAudioNames: ["voice.mp3"],
  }))), r2Env, ctx);
  assert.equal(createRes.status, 200);
  // Upstream H3 receives ONLY valid H3 payload fields, never UI metadata.
  assert.equal(Object.hasOwn(upstreamBody, "imageRoles"), false);
  assert.equal(Object.hasOwn(upstreamBody, "imageMeta"), false);
  assert.equal(Object.hasOwn(upstreamBody, "refVideoNames"), false);

  const persistRes = await worker.fetch(req(api + "/jobs/91/persist", withAuth(jsonBody({ characterName: "林晚" }))), r2Env, ctx);
  assert.equal(persistRes.status, 200);
  const persisted = await persistRes.json();
  assert.equal(persisted.job.sampler_steps, 32);
  assert.equal(persisted.job.interpolate, true);
  assert.equal(persisted.job.workflow_id, "wf-h3-v2");
  assert.deepEqual(persisted.input.images, ["img-1", "img-2"]);
  assert.deepEqual(persisted.input.imageRoles, ["正面全身", "场景环境"]);
  // Unsafe non-HTTPS imageMeta URL is stripped while valid HTTPS URL is preserved.
  assert.equal(persisted.input.imageMeta[0].url, "https://images.example/front.png");
  assert.equal(persisted.input.imageMeta[1].url, undefined);
  assert.deepEqual(persisted.input.refVideoNames, ["motion.mp4"]);
  assert.deepEqual(persisted.input.refAudioNames, ["voice.mp3"]);

  expired = true;
  const fallback = await (await worker.fetch(req(api + "/jobs/91", withAuth()), r2Env, ctx)).json();
  assert.equal(fallback.storage, "r2");
  assert.equal(fallback.job.sampler_steps, 32);
  assert.equal(fallback.job.interpolate, true);
  assert.equal(fallback.job.workflow_id, "wf-h3-v2");
  assert.deepEqual(fallback.input.ref_audios, ["aud-1"]);

  const lib = await (await worker.fetch(req(api + "/library", withAuth()), r2Env, ctx)).json();
  assert.equal(lib.items.length, 1);
  assert.equal(lib.items[0].samplerSteps, 32);
  assert.equal(lib.items[0].interpolate, true);
  assert.deepEqual(lib.items[0].input.imageRoles, ["正面全身", "场景环境"]);
});

test("addon supports official H3 base/six/cn protocols, NSFW tiers, refusal guard, official lint rules, recipes, and decoupled vision bible", async (t) => {
  const encoded = "data:image/jpeg;base64," + "C".repeat(512);
  const replies = [
    chatReply("integrated_multimodal_description: [Shot 1] At 00:00.000, warm lantern light hits wet planks. [Shot 2] At 00:05.500, the shot cuts to a slow Push In.\noverall_soundscape: Gentle rain patters on cedar planks.\nnon_diegetic_music: N/A"),
    chatReply("I'm sorry, I cannot assist with generating sexually explicit content."),
    chatReply("抱歉，出于安全与合规考虑，我无法为您生成成人或敏感内容提示词。"),
    chatReply("An adult woman with straight black hair, dark wool coat, and ivory turtleneck.")
  ];
  const { $, ui, window, calls, clickMessage } = await openAddon(t, {
    html: '<div class="message"><div class="markdown-body">雨夜桥头<img src="' + origin + '/hero.png"></div><div class="message-action-bar"></div></div>',
    setup(win) {
      win.HTMLImageElement.prototype.decode = async function () {
        Object.defineProperties(this, { naturalWidth: { value: 800 }, naturalHeight: { value: 1200 } });
      };
      win.HTMLCanvasElement.prototype.getContext = function () { return { drawImage() {} }; };
      win.HTMLCanvasElement.prototype.toDataURL = function () { return encoded; };
    },
    fetchChat: () => replies.shift()
  });
  clickMessage(".message-action-bar");
  await settleAddon();

  const chatCalls = () => calls.filter((c) => c.url === chatEndpoint);
  const lastBody = () => JSON.parse(chatCalls().at(-1).init.body);

  $("#opt-protocol").value = "base";
  $("#opt-protocol").dispatchEvent(new window.Event("change"));
  $("#opt-intimacy").value = "explicit";
  $("#opt-intimacy").dispatchEvent(new window.Event("change"));
  $("#compile").click();
  await settleAddon();
  assert.match(lastBody().messages[0].content, /base-en\.txt.*integrated_multimodal_description:.*For the target video, at 0\.00 seconds/s);
  assert.match(lastBody().messages[0].content, /3\/4 lateral.*non_diegetic_music: N\/A/s);

  // Refusal guard preserves existing prompt on English and Chinese refusals.
  const kept = $("#prompt").value;
  $("#compile").click();
  await settleAddon();
  assert.equal($("#prompt").value, kept);
  assert.match($("#notice").textContent, /当前模型拒绝了此次请求/);
  $("#compile").click();
  await settleAddon();
  assert.equal($("#prompt").value, kept);
  assert.match($("#notice").textContent, /当前模型拒绝了此次请求/);

  // Decoupled vision-to-Subject-Bible extraction works even when opt-vision is unchecked.
  assert.equal($("#opt-vision").checked, false);
  $("#bible-box").open = true;
  $("#bible-extract-vision").click();
  await settleAddon();
  assert.equal(lastBody().temperature, 0.2);
  assert.equal(lastBody().messages[1].content.filter((p) => p.type === "image_url").length, 1);
  assert.match($("#bible-text").value, /dark wool coat/);

  // Built-in official recipes pass lint with zero issues.
  $("#recipe-box").open = true;
  for (const id of ["official-ref2va-starter", "official-base-t2va-starter"]) {
    $('[data-recipe-fill="' + id + '"]').click();
    const badges = Array.from(ui.querySelectorAll("#lint-bar .state"), (el) => ({ cls: el.className, text: el.textContent }));
    assert.equal(badges.length, 1, id + " should pass lint cleanly: " + JSON.stringify(badges));
    assert.match(badges[0].cls, /\bok\b/);
  }

  // Official H3 lint rules flag retention speaker IDs, soundscape <d>, non-zero Shot 1, missing Shot 2 timecode, decorative punct, buzzwords.
  $("#prompt").value = [
    "subject_definitions:",
    "<Subject 1>: A woman in a coat.",
    "summary: PART 1 of 1 (0-15s) — Test.",
    "retention_analysis: Keep (S1) voice steady.",
    "detailed_description: PART RULE: Hold.",
    "Speaker mapping: (S1) = <Subject 1>",
    "[Shot 1] At 00:02.000: Masterpiece 8k shot. (S1) <d>[Chinese]别走…等一下！</d>",
    "[Shot 2] Missing cut timestamp.",
    "overall_soundscape: Rain and <d>[Chinese]画外音。</d>",
    "non_diegetic_music: N/A"
  ].join("\n");
  $("#prompt").dispatchEvent(new window.Event("input"));
  const warns = Array.from(ui.querySelectorAll("#lint-bar .warn"), (el) => el.textContent);
  for (const expected of [
    "retention_analysis 中不应出现 (S1) 说话人编号",
    "overall_soundscape 不应放 <d> 对白",
    "[Shot 1] 应从 00:00.000 起算",
    "后续镜头 [Shot 2+] 缺少切换时间码",
    "<d> 台词含装饰符号",
    "含空泛修饰词"
  ]) {
    assert.ok(warns.some((msg) => msg.includes(expected)), "expected warning: " + expected);
  }
});

test("studio allows five-minute plans, imports chat, counts requests and avoids persisting film credentials",async(t)=>{
  const {window,$,calls,ui}=await openAddon(t,{fetchChat:()=>Response.json({items:[]})});
  const change=(sel,value)=>{$(sel).value=value;$(sel).dispatchEvent(new window.Event("change",{bubbles:true}));};
  change("#opt-total-duration","300");
  $("#prompt").value="夜色中的列车进站。";
  $("#to-studio").click();
  await settleAddon();
  assert.equal($("#studio").hidden,false);
  assert.match($("#film-story").value,/列车/);
  assert.equal($("#film-length").value,"300");
  assert.equal(ui.querySelectorAll("#film-track i").length,20);
  assert.match($("#film-count").textContent,/41/);
  $("#film-preset").value=JSON.stringify([landscape.name,30]);
  $("#film-preset").dispatchEvent(new window.Event("input",{bubbles:true}));
  assert.equal(ui.querySelectorAll("#film-track i").length,10);
  assert.match($("#film-count").textContent,/21/);
  $("#film-roles input").click();assert.match($("#film-count").textContent,/22/);
  $("#film-manual").click();assert.match($("#film-count").textContent,/11/);
  $("#film-read-chat").click();await settleAddon();
  assert.equal($("#film-chat-key").value,chatKey);
  assert.ok(!JSON.stringify(window.localStorage).includes(chatKey));
  $("#film-chat-url").value="https://other.example/api/v3";
  $("#film-chat-url").dispatchEvent(new window.Event("input",{bubbles:true}));
  assert.equal($("#film-chat-key").value,"");
  assert.equal($("#film-create").disabled,true);
  assert.ok(calls.every(c=>!c.init.method||c.init.method==="GET"));
});
test("custom model pull searches and fills the actual completion endpoint without a trial request",async(t)=>{
  const {window,$,calls}=await openAddon(t,{fetchChat:(url)=>url.endsWith("/models")?
    Response.json({items:[{id:"model/A",domain:"LLM"},{id:"model/B",domain:"VLM"}]}):chatReply("小雨过桥")});
  $("#custom-ai-enabled").checked=true;
  $("#custom-ai-url").value="https://api.example/api/v3";
  $("#custom-ai-url").dispatchEvent(new window.Event("input"));
  $("#custom-ai-key").value="new-test-key";
  $("#custom-catalog button").click();await settleAddon();
  const menu=$("#custom-catalog select");
  assert.equal(menu.options.length,3);
  const search=$("#custom-catalog input");search.value="VLM";search.dispatchEvent(new window.Event("input"));
  assert.equal(menu.options.length,2);menu.value="model/B";menu.dispatchEvent(new window.Event("change"));
  assert.equal($("#custom-ai-model").value,"model/B");
  assert.equal(calls.filter(c=>c.path.includes("completions")).length,0);
  $("#prompt").value="小雨";$("#compile").click();await settleAddon();
  assert.equal(calls.find(c=>c.path.includes("completions")).url,"https://api.example/api/v3/chat/completions");
});
test("five minute Chinese screenplay compiles ten parts and restores draft after re-opening",async(t)=>{
  const {window,$,ui,calls}=await openAddon(t,{fetchChat:()=>chatReply("[0-15s] 她走进车站。\n[15-30s] 列车缓缓进站。\n环境声场：雨声\n背景配乐：无")});
  $("#prompt").value="旅途";
  for(const [id,v] of [["#opt-protocol","cn"],["#opt-total-duration","300"]]){
    $(id).value=v;$(id).dispatchEvent(new window.Event("change"));
  }
  $("#compile").click();await settleAddon();
  assert.equal(ui.querySelectorAll("#parts-list .part-card").length,10);
  const chatCalls=calls.filter(x=>x.url===chatEndpoint);
  assert.equal(chatCalls.length,10);assert.match(chatCalls.at(-1).init.body,/270–300s/);
  $("dialog").close();window.RPH_H3_OPEN("compose");await settleAddon();
  assert.equal($("#opt-total-duration").value,"300");
  assert.equal(ui.querySelectorAll("#parts-list .part-card").length,10);
});

test("provider normalizes regional Ark, preserves /openai paths, blocks trailing-dot self-origin, and round-trips base64", () => {
  assert.equal(provider({ kind: "seedream", url: "https://ark.cn-shanghai.volces.com" }, origin, true).url, "https://ark.cn-shanghai.volces.com/api/v3");
  assert.equal(provider({ kind: "chat", url: "https://generativelanguage.googleapis.com/v1beta/openai" }, origin, true).url, "https://generativelanguage.googleapis.com/v1beta/openai");
  assert.throws(() => provider({ kind: "chat", url: "https://worker.example./v1" }, origin, true), /本站/);
  const sample = new Uint8Array([0, 1, 2, 127, 128, 255]);
  assert.deepEqual(decode64(encode64(sample), 16), sample);
});

test("studio keeps key while typing URL from scratch, clears on host switch, uses studio preset orientation and locks on 401", async (t) => {
  let imageStatus = 401;
  let capturedBody = null;
  const { window, $ } = await openAddon(t, {
    fetchChat: async (url, init) => {
      if (url.endsWith("/studio/image")) {
        capturedBody = JSON.parse(init.body);
        return Response.json({ error: { message: "未登录" } }, { status: imageStatus });
      }
      return Response.json({ items: [] });
    },
  });
  $("#studio-tab").click();
  await settleAddon();
  // Typing URL into an empty field after filling key should not wipe the key mid-typing.
  $("#film-chat-key").value = "keep-while-typing";
  for (const partial of ["h", "ht", "https://api.example/v1"]) {
    $("#film-chat-url").value = partial;
    $("#film-chat-url").dispatchEvent(new window.Event("input", { bubbles: true }));
  }
  assert.equal($("#film-chat-key").value, "keep-while-typing");
  // Switching to a different host clears the key and informs the user.
  $("#film-chat-url").value = "https://other.example/v1";
  $("#film-chat-url").dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal($("#film-chat-key").value, "");
  assert.match($("#film-chat-catalog .hint").textContent, /已清空密钥/);
  // drawFilmPhoto checks URL format before confirm, uses studio preset orientation, and locks on 401.
  $("#film-img-url").value = "not-a-url";
  $("#film-img-model").value = "gpt-image-1";
  $("#film-photo-prompt").value = "测试画面";
  $("#film-draw").click();
  await settleAddon();
  assert.match($("#film-status").textContent, /图片接口地址无效/);
  $("#film-img-url").value = "https://img.example/v1";
  $("#film-preset").value = JSON.stringify([landscape.name, 30]);
  $("#film-preset").dispatchEvent(new window.Event("input", { bubbles: true }));
  window.confirm = () => true;
  $("#film-draw").click();
  await settleAddon();
  assert.equal(capturedBody.vertical, false);
  assert.equal($("#unlock").hidden, false);
});

test("standalone addon reads full Vue chatHistory across offscreen-collapsed rows and ignores SVG defaultAvatar", async (t) => {
  const defaultSvgAvatar = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMDAgMTAwIj48cmVjdCB3aWR0aD0iMTAwIiBoZWlnaHQ9IjEwMCIgZmlsbD0iI2U1ZTdlYiIvPjwvc3ZnPg==";
  const html = [
    '<div id="app">',
    '  <div data-chat-index="0"><div style="height: 180px"></div></div>',
    '  <div data-chat-index="1"><div style="height: 180px"></div></div>',
    '  <div id="m2" data-chat-index="2">' + message('<div class="markdown-body">雨落在窗台。</div>', { avatar: '<img class="msg-avatar" src="' + defaultSvgAvatar + '">' }) + '</div>',
    '</div>'
  ].join("");
  const { ui, clickMessage } = await openAddon(t, {
    html,
    setup(window) {
      const appRoot = window.document.getElementById("app");
      appRoot.__vue_app__ = {
        _instance: {
          proxy: {
            currentCharacter: { uuid: "char-1", name: "林雾", description: "黑发长风衣" },
            currentCharacterAvatar: defaultSvgAvatar,
            currentStoryBranch: { id: "main" },
            user: { name: "阿远", avatar: defaultSvgAvatar },
            worldInfo: [{ constant: true, content: "雨夜旧城" }],
            chatHistory: [
              { role: "user", isSelf: true, content: "第一句已被虚拟化折叠" },
              { role: "assistant", content: "第二句同样被折叠在离屏占位里" },
              { role: "assistant", content: "雨落在窗台。" }
            ]
          }
        }
      };
    },
    fetchChat: async () => chatReply("ok")
  });
  clickMessage("#m2");
  await settleAddon();
  // SVG defaultAvatar placeholder must be skipped instead of attached as @图片1.
  assert.equal(ui.querySelectorAll("#refs .ref-card").length, 0);
  // Dialogue picker must include all 3 turns from Vue chatHistory despite rows 0 & 1 being collapsed offscreen.
  const indexes = Array.from(ui.querySelectorAll("#dlg-list input[data-dlg-index]"), (el) => Number(el.dataset.dlgIndex));
  assert.deepEqual(indexes, [0, 1, 2]);
});
