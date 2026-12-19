// Optional self-contained entry point. No remote resources or upstream RP-Hub state.
export function standalone(): Response {
  return new Response(
    `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>RPH 影像工作台</title>
<style>
body{font:16px system-ui;margin:0;display:grid;min-height:100dvh;place-items:center;background:#101622;color:white}
main{text-align:center;padding:32px}button{background:#d1f5e2;color:#154039;padding:14px 30px;border:0;border-radius:12px;font:inherit;cursor:pointer}
</style></head><body><main><h1>RPH 影像工作台</h1><p>分镜 · 参考图 · 长片</p><button id="launch">打开工作台</button></main>
<script src="/__h3/addon.js"></script><script>
document.documentElement.dataset.appTheme=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";
document.getElementById("rph-h3-addon-root").dataset.standalone="true";
const start=()=>window.RPH_H3_OPEN("studio");
document.getElementById("launch").onclick=start;
start();
</script></body></html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}
