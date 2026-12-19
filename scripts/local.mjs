// Run exactly the Worker + media queue on loopback. Keep all local state outside the source archive.
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const smoke = process.argv.includes("--smoke");
const bin = process.env.FFMPEG_PATH || "ffmpeg";
try {
  execFileSync(bin, ["-version"], { windowsHide: true, stdio: "ignore" });
} catch {
  try {
    process.env.FFMPEG_PATH = execFileSync(
      "python",
      ["-c", "import imageio_ffmpeg as m;print(m.get_ffmpeg_exe())"],
      { windowsHide: true, encoding: "utf8" },
    ).trim();
  } catch {
    throw Error("未找到 FFmpeg，请将 ffmpeg 加入 PATH 或设置 FFMPEG_PATH。");
  }
}
const { createRunner } = await import("../media-runner/runner.mjs");
const rq = createRequire(import.meta.resolve("wrangler"));
const { Miniflare, convertV4MiniflareOptions } = rq("miniflare");
const { build } = rq("esbuild");
const dir = smoke
  ? await mkdtemp(join(tmpdir(), "rph-local-check-"))
  : join(process.env.LOCALAPPDATA || homedir(), "RPH-Studio");
await mkdir(dir, { mode: 0o700, recursive: true });
const newKey = () => randomBytes(32).toString("hex");
const secretPath = join(dir, "vault.key");
try {
  await writeFile(secretPath, newKey(), { flag: "wx", mode: 0o600 });
} catch (e) {
  if (e.code !== "EEXIST") throw e;
}
const secret = (await readFile(secretPath, "utf8")).trim();
if (secret.length !== 64) throw Error("本机凭据文件无效，请从备份恢复。");
const token = newKey(),
  login = randomBytes(10).toString("hex");
const bundle = await build({
  entryPoints: [join(root, "src", "index.ts")],
  format: "esm",
  platform: "browser",
  target: "es2022",
  bundle: true,
  write: false,
});
const port = smoke ? 0 : Number(process.env.STUDIO_PORT || 8796);
const mf = new Miniflare(
  convertV4MiniflareOptions({
    host: "127.0.0.1",
    port,
    cf: false,
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-11-28",
    r2Buckets: ["H3_MEDIA"],
    d1Databases: ["STUDIO_DB"],
    r2Persist: join(dir, "media"),
    d1Persist: join(dir, "state"),
    bindings: { ACCESS_TOKEN: login, STUDIO_SECRET: secret, RUNNER_TOKEN: token },
  }),
);
const stopper = new AbortController();
process.once("SIGINT", () => {
  stopper.abort();
});
try {
  const base = (await mf.ready).origin;
  const db = await mf.getD1Database("STUDIO_DB");
  for (const stmt of (await readFile(join(root, "migrations/0001_studio.sql"), "utf8"))
    .split(";")
    .filter((x) => x.trim()))
    await db.prepare(stmt).run();
  const step = createRunner(base, token, (url, init) => mf.dispatchFetch(url, init));
  const target = base + "/__h3/studio";
  if (smoke) {
    const page = await fetch(target);
    assert.ok((await page.text()).includes("RPH_H3_OPEN"));
    const loginResult = await fetch(base + "/__h3/api/auth", {
      method: "POST",
      body: JSON.stringify({ passphrase: login }),
    });
    const cookie = loginResult.headers.get("set-cookie").split(";")[0];
    const status = await (await fetch(base + "/__h3/api/status", { headers: { cookie } })).json();
    assert.equal(status.studioReady, true);
    assert.equal((await step()).idle, true);
    const projects = await (await fetch(base + "/__h3/api/studio/projects", { headers: { cookie } })).json();
    assert.equal(projects.online, true);
    console.log("本地工作台、登录、D1 和后台签到正常。");
  } else {
    console.log(
      "\nRPH v3 · 本机工作台\n\n打开 " +
        target +
        "\n本次启动口令 " +
        login +
        "\n\n首次使用在创作页配置 H3。关网页可继续制作，请保持本窗口运行。\n按 Ctrl+C 停止领取新任务。项目保存在 " +
        dir,
    );
    while (!stopper.signal.aborted) {
      try {
        const job = await step();
        if (!job.idle) console.log(new Date().toLocaleTimeString(), job.phase || job.task || "同步");
        await sleep(job.idle ? 5000 : 650, undefined, { signal: stopper.signal }).catch(() => {});
      } catch (e) {
        if (stopper.signal.aborted) break;
        console.error("后台处理异常", e.message);
        await sleep(10000, undefined, { signal: stopper.signal }).catch(() => {});
      }
    }
  }
} finally {
  await mf.dispose();
  if (smoke && resolve(dir).startsWith(join(resolve(tmpdir()), "rph-local-check-")))
    await rm(dir, { recursive: true, force: true });
}
