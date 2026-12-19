import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, writeFile, appendFile, readFile, stat, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

const MiB = 1024 * 1024;
const executable = process.env.FFMPEG_PATH || "ffmpeg";
function ff(args, { progress = false, probe = false, count = false } = {}) {
  return new Promise((ok, no) => {
    const cp = spawn(
      executable,
      [
        "-hide_banner",
        "-nostdin",
        "-y",
        "-loglevel",
        probe ? "info" : "error",
        ...(progress ? ["-progress", "pipe:1"] : []),
        ...args,
      ],
      { windowsHide: true, timeout: 720000, stdio: ["ignore", "pipe", "pipe"] },
    );
    const chunks = [];
    let err = "",
      size = 0;
    cp.stdout.on("data", (d) => {
      size += d.length;
      if (!count) {
        if (size > 5 * MiB) cp.kill();
        else chunks.push(d);
      }
    });
    cp.stderr.on("data", (d) => (err = (err + d.toString()).slice(-12000)));
    cp.on("error", () => no(Error("请安装 FFmpeg 或指定 FFMPEG_PATH")));
    cp.on("close", (code) => {
      if (probe && err.includes("Video:")) return ok(err);
      if (code !== 0) {
        console.error("FFmpeg", err.slice(-450));
        return no(Error("FFmpeg 处理失败，请检查视频源、磁盘和编码器"));
      }
      const data = Buffer.concat(chunks);
      if (count) return ok(size);
      if (progress) return ok(Number([...String(data).matchAll(/^frame=(\d+)/gm)].at(-1)?.[1]));
      ok(data);
    });
  });
}
const input = (file) => [
  "-protocol_whitelist",
  "file,pipe",
  "-format_whitelist",
  "mov,matroska,webm",
  "-threads",
  "2",
  "-i",
  file,
];
async function metadata(file) {
  const s = await ff(input(file), { probe: true });
  const m = s.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  const wh = s.match(/Video:.*?\s(\d{2,5})x(\d{2,5})\b/);
  if (!m || !wh || +wh[1] * +wh[2] > 16777216) throw Error("不支持的画面大小或无法读取时长");
  return { seconds: +m[1] * 3600 + +m[2] * 60 + +m[3], audio: /Stream .*Audio:/.test(s) };
}
export async function tail(file, seconds, optional = false) {
  const meta = await metadata(file);
  if (Math.abs(meta.seconds - seconds) > 0.6) throw Error("片段时长异常，请检查或重拍");
  const opts = ["-ss", String(Math.max(0, meta.seconds - 1.2)), ...input(file), "-an"];
  const data = await ff([...opts, "-vf", "fps=6,scale=160:90,format=gray", "-f", "rawvideo", "pipe:1"]);
  const size = 160 * 90;
  let best = -1,
    score = -Infinity;
  for (let i = 0; i < Math.floor(data.length / size); i++) {
    const pixels = data.subarray(i * size, (i + 1) * size);
    let mean = 0,
      edges = 0;
    for (let j = 0; j < size; j++) {
      mean += pixels[j];
      if (j % 160) edges += Math.abs(pixels[j] - pixels[j - 1]);
    }
    mean /= size;
    if (mean < 8 || mean > 248) continue;
    const quality = Math.min(24, edges / size) + i * 0.75;
    if (quality >= score) {
      score = quality;
      best = i;
    }
  }
  if (best < 0) {
    if (optional) return null;
    throw Error("片尾为黑场或过曝，请检查片段并重拍或改为切场");
  }
  return ff([
    ...opts,
    "-vf",
    "fps=6,select=eq(n\\," + best + "),scale=w='min(iw,1280)':h=-2",
    "-frames:v",
    "1",
    "-q:v",
    "3",
    "-c:v",
    "mjpeg",
    "-f",
    "image2pipe",
    "pipe:1",
  ]);
}
export async function assemble(dir, files, durations, vertical, subtitles = "") {
  const total = durations.reduce((s, n) => s + n, 0);
  if (
    durations.some((n) => ![15, 30].includes(n)) ||
    files.length < 1 ||
    files.length !== durations.length ||
    total > 300
  )
    throw Error("时间轴无效");
  const [w, h] = vertical ? [720, 1280] : [1280, 720];
  const audio = join(dir, "audio.raw"),
    list = join(dir, "clips.txt"),
    master = join(dir, "master.mp4");
  const lines = [];
  await writeFile(audio, "");
  for (const [i, file] of files.entries()) {
    const seconds = durations[i];
    const meta = await metadata(file);
    if (Math.abs(meta.seconds - seconds) > 0.6) throw Error("第 " + (i + 1) + " 段时长异常，请核对后重拍");
    const name = "norm-" + i + ".mp4";
    const vf =
      "setpts=PTS-STARTPTS,fps=24,scale=" +
      w +
      ":" +
      h +
      ":force_original_aspect_ratio=decrease:force_divisible_by=2,pad=" +
      w +
      ":" +
      h +
      ":(ow-iw)/2:(oh-ih)/2,setsar=1,tpad=stop_mode=clone:stop_duration=0.5,trim=end_frame=" +
      seconds * 24;
    const frames = await ff(
      [
        ...input(file),
        "-map",
        "0:v:0",
        "-vf",
        vf,
        "-an",
        "-map_metadata",
        "-1",
        "-c:v",
        "libx264",
        "-threads",
        "4",
        "-bf",
        "0",
        "-preset",
        "veryfast",
        "-crf",
        "19",
        "-pix_fmt",
        "yuv420p",
        join(dir, name),
      ],
      { progress: true },
    );
    if (frames !== seconds * 24) throw Error("第 " + (i + 1) + " 段缺帧，已中止合片");
    lines.push("file '" + name + "'");
    let pcm;
    if (meta.audio) {
      const temp = join(dir, "piece.raw");
      await ff([
        ...input(file),
        "-map",
        "0:a:0",
        "-af",
        "aresample=48000:async=1:first_pts=0,apad,atrim=end_sample=" +
          seconds * 48000 +
          ",afade=t=in:d=0.012,afade=t=out:st=" +
          (seconds - 0.012) +
          ":d=0.012",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-f",
        "s16le",
        temp,
      ]);
      pcm = await readFile(temp);
    } else pcm = Buffer.alloc(seconds * 192000);
    if (pcm.length !== seconds * 192000) throw Error("第 " + (i + 1) + " 段音轨长度异常");
    await appendFile(audio, pcm);
  }
  await writeFile(list, lines.join("\n") + "\n");
  const srt = join(dir, "captions.srt");
  if (subtitles) await writeFile(srt, subtitles, "utf8");
  await ff([
    "-f",
    "concat",
    "-safe",
    "1",
    "-i",
    list,
    "-f",
    "s16le",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-i",
    audio,
    ...(subtitles ? ["-f", "srt", "-i", srt] : []),
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    ...(subtitles ? ["-map", "2:s:0", "-c:s", "mov_text", "-metadata:s:s:0", "language=zho"] : []),
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-movflags",
    "+faststart",
    master,
  ]);
  const frames = await ff(["-xerror", ...input(master), "-map", "0:v:0", "-f", "null", "-"], { progress: true });
  const bytes = await ff(["-xerror", ...input(master), "-map", "0:a:0", "-f", "s16le", "pipe:1"], { count: true });
  if (frames !== total * 24 || Math.abs(bytes / 192000 - frames / 24) > 1 / 24)
    throw Error("最终音画长度不符合时间轴");
  return { master, frames };
}
export function createRunner(site, token, fetcher = fetch) {
  const url = new URL(site);
  if (
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) ||
    url.username ||
    url.password ||
    !token ||
    token.length < 24
  )
    throw Error("请配置有效的 STUDIO_URL 与 RUNNER_TOKEN");
  async function api(path, task, body, headers = {}) {
    const json = body && !Buffer.isBuffer(body);
    const res = await fetcher(url.origin + "/__h3/api/studio/runner/" + (task ? task.id + "/" : "") + path, {
      method: path.startsWith("input/") ? "GET" : "POST",
      redirect: "error",
      signal: AbortSignal.timeout(360000),
      headers: {
        "X-Runner-Token": token,
        ...(task ? { "X-Studio-Lease": task.lease } : {}),
        ...(json ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: json ? JSON.stringify(body) : body,
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw Error("后台请求失败 HTTP " + res.status + " · " + path.split("/")[0]);
    }
    return path.startsWith("input/") ? res : res.json();
  }
  async function upload(task, master, frames) {
    const n = (await stat(master)).size;
    if (!n || n > 2048 * MiB) throw Error("成片为空或超过 2 GiB");
    const chunk = 8 * MiB;
    const { uploadId } = await api("begin", task);
    const hdr = { "X-Upload-Id": uploadId };
    const file = await open(master, "r");
    try {
      const parts = [];
      for (let pos = 0; pos < n; pos += chunk) {
        const data = Buffer.alloc(Math.min(chunk, n - pos));
        const { bytesRead } = await file.read(data, 0, data.length, pos);
        if (bytesRead !== data.length) throw Error("文件读取不完整");
        parts.push(await api("part/" + (parts.length + 1), task, data, hdr));
      }
      await api("finish", task, { parts, frames }, hdr);
    } catch (e) {
      await api("abort", task, {}, hdr).catch(() => {});
      throw e;
    } finally {
      await file.close();
    }
  }
  return async function step() {
    const task = await api("tick");
    if (!task.task) return task;
    const dir = await mkdtemp(join(tmpdir(), "rph-film-"));
    const heartbeat = setInterval(() => api("heartbeat", task).catch(() => {}), 60000);
    try {
      const files = [];
      for (const [i, id] of task.files.entries()) {
        const res = await api("input/" + id, task);
        const file = join(dir, "clip-" + i + ".mp4");
        let size = 0;
        const limiter = new Transform({
          transform(buf, enc, cb) {
            size += buf.length;
            if (size > 256 * MiB) return cb(Error("片段过大"));
            cb(null, buf);
          },
        });
        await pipeline(res.body, limiter, createWriteStream(file));
        files.push(file);
      }
      if (task.task === "frame") {
        const frame = await tail(files[0], task.seconds, task.optional === true);
        if (frame) await api("frame", task, frame, { "Content-Type": "image/jpeg" });
        else await api("frame", task, { skipped: true });
      } else {
        const { master, frames } = await assemble(dir, files, task.seconds, task.vertical, task.subtitles);
        await upload(task, master, frames);
      }
    } catch (e) {
      const safe = /^(片段|第 |FFmpeg|最终|后台请求|请安装|不支持|片尾|成片)/.test(e.message)
        ? e.message
        : "处理失败，请检查磁盘空间、媒体格式与后台连接";
      await api("fail", task, { message: safe.slice(0, 300) }).catch(() => {});
      throw e;
    } finally {
      clearInterval(heartbeat);
      if (resolve(dir).startsWith(resolve(tmpdir()) + (process.platform === "win32" ? "\\" : "/") + "rph-film-"))
        await rm(dir, { recursive: true, force: true });
    }
    return task;
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await ff(["-version"]);
  const run = createRunner(process.env.STUDIO_URL, process.env.RUNNER_TOKEN);
  console.log("长片后台已连接。按 Ctrl+C 停止领取，不会撤销已受理任务。");
  for (;;) {
    try {
      const job = await run();
      if (!job.idle) console.log(new Date().toISOString(), job.phase || job.task || "刷新");
      await sleep(job.idle ? 10000 : 800);
    } catch (e) {
      console.error(e.message);
      await sleep(15000);
    }
  }
}
