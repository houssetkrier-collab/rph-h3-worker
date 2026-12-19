import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { ADDON_JS, ADDON_VERSION } from "../src/addon-script.ts";

// Run the bundled Worker using the exact Miniflare version installed by Wrangler.
const requireWrangler = createRequire(import.meta.resolve("wrangler"));
const { Miniflare, convertV4MiniflareOptions, Response: Reply } = requireWrangler("miniflare");
const id = "A_08-H3";
const prompt = "[0-7s] 雨打桥面\n[7-15s] 水汽升起\n环境声场：雨声\n背景配乐：无";
const payload = { preset: "standard_portrait", prompt, characterName: "迷雾", idempotencyKey: "smoke-test-1" };
let expired = false;
let video = "0123456789";
const deletes = [];
const mf = new Miniflare(convertV4MiniflareOptions({
  host: "127.0.0.1", port: 0, cf: false, modules: true, scriptPath: ".wrangler/review/index.js",
  compatibilityDate: "2026-11-28", r2Buckets: ["H3_MEDIA"], r2Persist: false,
  bindings: { H3_BASE_URL: "https://h3.invalid", H3_CARD_CODE: "test-only-not-a-card" },
  outboundService: async (request) => {
    const { hostname, pathname } = new URL(request.url);
    assert.equal(hostname, "h3.invalid");
    if (request.method === "DELETE") {
      deletes.push(pathname);
      return new Reply(null, { status: 204 });
    }
    if (pathname.endsWith("/jobs") && request.method === "POST") return Reply.json({ job: { id, status: "pending" } });
    if (!expired && pathname.endsWith("/jobs/" + id)) {
      return Reply.json({ job: { id, status: "done", preset: payload.preset, prompt, has_video: true } });
    }
    if (!expired && pathname.endsWith("/jobs/" + id + "/video")) {
      return new Reply(video, { headers: { "Content-Type": "video/mp4", "Content-Length": String(video.length) } });
    }
    return new Reply(null, { status: 404 });
  },
}));

try {
  await mf.ready;
  const dispatch = (path, init) => mf.dispatchFetch("https://test.invalid/__h3/" + path, init);
  const api = async (path, body) => {
    const res = await dispatch("api/" + path, body && {
      method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
    });
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    return data;
  };
  const status = await api("status");
  assert.equal(status.addonVersion, ADDON_VERSION);
  assert.equal(status.r2Enabled, true);
  assert.equal(await (await dispatch("addon.js")).text(), ADDON_JS);
  assert.equal((await api("jobs", payload)).job.id, id);
  assert.equal((await api("jobs/" + id + "/persist", {})).persisted, true);
  expired = true;
  const job = await api("jobs/" + id);
  assert.equal(job.storage, "r2");
  assert.equal(job.characterName, payload.characterName);
  assert.equal(job.job.prompt, prompt);
  const range = await dispatch("media/" + id, { headers: { Range: "bytes=2-5" } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), "2345");
  const lib = await api("library?q=" + encodeURIComponent("桥面"));
  assert.equal(lib.items[0].h3JobId, id);
  assert.ok(lib.items[0].archivedAt > 0);
  assert.equal(lib.totalVideoBytes, 10);

  expired = false;
  video = "second-clip";
  const second = { ...payload, idempotencyKey: "smoke-test-2" };
  const alias = (await api("jobs", second)).job.id;
  assert.notEqual(alias, id);
  assert.equal((await api("jobs", second)).job.id, alias);
  assert.equal((await api("jobs/" + alias + "/persist", {})).persisted, true);
  assert.equal(await (await dispatch("media/" + alias)).text(), video);
  assert.equal(await (await dispatch("media/" + id)).text(), "0123456789");
  assert.deepEqual((await api("jobs/batch-delete", { ids: [id] })).deleted, [id]);
  assert.deepEqual(deletes, []);
  assert.deepEqual((await api("jobs/batch-delete", { ids: [alias] })).deleted, [alias]);
  assert.deepEqual(deletes, ["/api/v1/jobs/" + id]);
  assert.equal((await api("library")).totalCount, 0);
  console.log("Bundled Worker and local R2 passed, including reused IDs and isolated deletion.");
} finally {
  await mf.dispose();
}
