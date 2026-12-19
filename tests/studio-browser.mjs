import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { ADDON_JS } from "../src/addon-script.ts";
import { standalone } from "../src/standalone.ts";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
const reports = ".wrangler/studio-ui";
await mkdir(reports, { recursive: true });
try {
  for (const width of [1440, 360, 390, 430]) {
    const page = await browser.newPage({
      viewport: { width, height: width > 600 ? 980 : 830 },
      colorScheme: width === 390 ? "dark" : "light",
    });
    const errors = [];
    const created = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const html = await standalone().text();
    const id = "11111111-1111-1111-1111-111111111111";
    const shot = {
      prompt: "沿着月台向前走",
      seconds: 30,
      caption: "",
      start: 0,
      cut: true,
      takes: [],
      selected: -1,
    };
    await page.route("**/*", (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname;
      if (path === "/__h3/studio") return route.fulfill({ body: html, contentType: "text/html" });
      if (path === "/__h3/addon.js")
        return route.fulfill({ body: ADDON_JS, contentType: "application/javascript" });
      const response = (json) => route.fulfill({ json });
      if (path.endsWith("/status"))
        return response({
          authRequired: true,
          authenticated: true,
          studioReady: true,
          cardConfigured: true,
          baseUrl: "https://h3.invalid",
          r2Enabled: true,
        });
      if (path.endsWith("/presets"))
        return response({
          presets: [
            { name: "plus_30", label: "30 秒横屏", defaultSeconds: 30, available: true, maxImages: 8 },
            { name: "standard", label: "15 秒", defaultSeconds: 15, available: true, maxImages: 7 },
          ],
        });
      if (path.endsWith("/library")) return response({ items: [], totalCount: 0 });
      if (path.endsWith("/models")) return response({ items: [{ id: "writer/v3", domain: "LLM" }] });
      if (path.endsWith("/projects")) {
        if (req.method() === "GET")
          return response({ items: created.length ? [{ id, title: "试片", phase: "review" }] : [], online: true });
        created.push(req.postDataJSON());
        return response({ id });
      }
      if (path.endsWith("/" + id))
        return response({
          id,
          title: "试片",
          outline: "十段大纲",
          preset: "plus_30",
          source: "h3.invalid",
          clips: Array.from({ length: 10 }, (_, i) => ({ ...shot, start: i * 30 })),
          images: [],
          log: [],
          exports: [],
          used: 11,
          limit: 21,
          shotSeconds: 30,
          done: 0,
          total: 10,
          phase: "review",
          message: "请核对分镜和参考图",
        });
      return response({});
    });
    await page.goto("https://workbench.invalid/__h3/studio");
    page.setDefaultTimeout(6000);
    const sel = (x) => page.locator("#film-" + x);
    await sel("health")
      .getByText(/最近在线/)
      .waitFor();
    assert.equal(await sel("track").locator("i").count(), 10);
    await page.screenshot({ path: join(reports, width + "-new.png") });
    await sel("title").fill("试片");
    await sel("story").fill("雨夜的站台上，列车缓缓进站。");
    await sel("connections").locator("summary").click();
    await sel("chat-url").fill("https://api.invalid/v1");
    await sel("chat-key").fill("local-test-only");
    await sel("chat-catalog").locator("button").click();
    await sel("chat-catalog").locator("select").selectOption("writer/v3");
    await sel("connections").locator("summary").click();
    await sel("consent").check();
    await sel("create").click();
    await sel("project").getByText("请核对分镜和参考图").waitFor();
    assert.equal(created.length, 1);
    assert.equal(created[0].limit, 21);
    assert.equal(created[0].chat.model, "writer/v3");
    await page.screenshot({ path: join(reports, width + "-project.png") });
    const layout = await page.locator("#rph-h3-addon-root").evaluate((host) => {
      const root = host.shadowRoot;
      return [...root.querySelectorAll(".body,#studio,#studio .card,#studio .fold, .tabs")]
        .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 2)
        .map((n) => n.id || n.className);
    });
    assert.deepEqual(layout, []);
    assert.deepEqual(errors, []);
    assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage).includes("local-test-only"))));
    console.log(width, "px 分镜、授权、模型、项目与横向布局通过");
    await page.close();
  }
} finally {
  await browser.close();
}
