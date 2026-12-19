# RP-Hub + H3 视频 Worker

## v3.0 长片工作台

新增「长片」页。支持第三方模型目录、GPT Image 与豆包 Seedream 5.5 参考图、最长五分钟的连续制作、样片确认、局部重拍，以及带可选字幕轨的 MP4 导出。原「创作」「成片」入口和旧归档保持可用。

本机安装依赖后可双击 `start-studio.cmd` 或运行 `pnpm studio`。独立入口为 `/__h3/studio`。本机和云端都需要 FFmpeg 媒体进程，关网页后仍要保持它运行。详见 [v3 使用与部署说明](STUDIO.md)。

维护前端请修改 `ui/` 再执行 `pnpm addon`。不要直接改生成的 `src/addon-script.ts`。

[![License: CC BY-NC 4.0](https://img.shields.io/badge/License-CC%20BY--NC%204.0-red.svg)](LICENSE) ![NonCommercial](https://img.shields.io/badge/%E7%A6%81%E6%AD%A2%E5%95%86%E7%94%A8-NonCommercial%20Only-crimson)

> [!IMPORTANT]
> **【项目来源与非商用声明】**
> - **原版前端来源**：本 Worker 反向代理的原版角色扮演前端来自 **[STA1N156/RP-Hub](https://github.com/STA1N156/RP-Hub)**，版权归原作者 **STA1N156** 所有；本项目在此基础上增加了 Cloudflare Worker 代理、H3 视频面板、R2 存片与对话模型分镜功能。
> - **同系列整合版**：如使用带云同步和 R2 图库的魔改版，可查看基于 **[cy-2-u/rp](https://github.com/cy-2-u/rp)** 开发的 Fork：**[houssetkrier-collab/rp](https://github.com/houssetkrier-collab/rp)**。
> - **开源协议（严禁商用）**：本项目严格遵循 **[CC BY-NC 4.0（署名-非商业性使用 4.0 国际许可协议）](LICENSE)**。**必须署名，并明确禁止任何形式的商业化使用（包括收费服务、付费打包售卖、广告盈利等）。**

这个 Cloudflare Worker 代理 RP-Hub，以原生浅/深双主题方式融入 H3 视频工作台（无悬浮球），并通过同源接口处理任务、素材与视频播放。前端直接填自己的 H3 接口地址与卡密，实时验真后仅存当前浏览器 `HttpOnly` Cookie；绑定私有 R2 后，成片长期归档并支持分页与按角色筛选。

## 安装与部署

准备 Node.js 22.18+、pnpm 和 Cloudflare 账号。在项目目录运行以下命令。

```sh
pnpm install
npx wrangler login
```

如需长期保存成片，先创建 R2 桶，再取消 `wrangler.jsonc` 末尾 `r2_buckets` 配置的注释。绑定名使用 `H3_MEDIA`，桶保持私有。

```sh
npx wrangler r2 bucket create rph-h3-media
```

如需给 Worker 站点加访问口令，可设置 `ACCESS_TOKEN`（口令解锁后在当前站点有效 30 天）。`H3_CARD_CODE` 与 `H3_BASE_URL` 均为**可选兜底变量**——不设环境变量时，不内置任何第三方默认地址，用户打开页面在 H3 工作台顶部自行填写自己的 H3 兼容 HTTPS 接口地址与卡密即可实时验真使用。

```sh
npx wrangler secret put ACCESS_TOKEN
# 可选：若希望服务端默认提供卡密，再额外执行下行
# npx wrangler secret put H3_CARD_CODE
pnpm run deploy
```

绑定自定义域名时，在 Cloudflare 控制台打开 **Workers & Pages → rph-h3-worker → Settings → Domains & Routes → Add → Custom Domain**。选择账号下已接入 Cloudflare 的域名，例如 `rp.example.com`。Cloudflare 会创建所需的 DNS 记录和证书。详见 [Workers 自定义域名文档](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。

## 使用方式

1. 打开 Worker 地址，在侧边导航点击 **「H3 视频」**、聊天消息操作栏的原生小图标、插图左下角的 **「动起来」**，或在聊天正文中 **划选任意片段点「拍这段」** 打开工作台。
2. 首次使用时在顶部填入你自己的 **H3 接口地址** 与 **H3 卡密**，点 **「测试并保存」** 实时验真并存入当前浏览器 `HttpOnly` Cookie。
3. 支持双轨高还原分镜（显式兼容原站 NSFW 场景）：
   - **随文高光分镜（默认关闭）**：在工作台点开开关即可注册 RP-Hub 原生 **`H3 视频分镜`** 预设，仅在动作/情感高光时末尾附带 `h3video###...###` 原生分镜卡，点「打开工作台确认」核对后生成；
   - **按需忠实编译**：支持还原度、视角（含第一人称 POV）、对白、画风、聚焦提示及可选的 **独立分镜 API 地址/密钥/模型覆盖**。
4. 支持参考图语义标签切换（`人物外观` / `构图插图` / `场景环境` / `服装道具`）与折叠区可选参考音视频上传；成片支持 R2 长期归档、游标分页与按角色筛选。

## 独立工作台 2.2 更新

- **中文直出**支持时间轴预览、镜头衔接检查、微调和截断补全。使用如 `[0-4s] 雨落在桥面` 的时间段，每镜一行，结尾分别写环境声场和背景配乐。30 秒分部从 0 秒重新计时。
- **草稿保护**会在流式响应中断或模型异常结束时保留原稿。模型明确报告长度限制并返回可用正文时，可以点「继续补全」。填入范例不会覆盖当前分部，可以撤销并恢复原设置。
- **连接检查**要求接口至少提供一个当前可用的生成预设。普通加载使用内置预设时会显示提示。
- **任务和成片库**兼容旧数字编号及最长 64 位的字母、数字、下划线和连字符编号。已归档成片优先从 R2 读取。分页接口按归档时间排序，客户端应原样传回 `nextCursor`。
- **重号处理需要绑定 R2**。新任务与已有记录或删除标记重号时，工作台会分配独立编号。原片链接保持有效，查询和删除请使用创建接口返回的编号。在同一提交上重试时保持 `idempotencyKey` 不变。尚未归档的新任务需使用原接口和卡密继续操作。成片库仍在站点内共享，旧版已被覆盖的记录无法自动恢复。

## 首次迁移 RP-Hub 数据

RP-Hub 的角色卡、聊天和设置按浏览器站点分别存储。在旧地址打开 **设置 → 备份与转移 → 上传备份**，点 **开始上传**，保管生成的备份密钥。在新地址打开同一菜单的 **下载备份**，输入密钥并点 **开始下载**，把角色卡与聊天记录导入新站点。完成后检查数据，并重新填写所需的 API 连接设置。参阅 [RP-Hub 原站](https://sta1n156.github.io/RP-Hub/)。

## 本地验证

```sh
pnpm run typecheck
pnpm test
pnpm run deploy:dry
pnpm run test:runtime
```

运行时测试使用打包后的 Worker、模拟 H3 接口和临时本地 R2。它不会发布到 Cloudflare 或向真实 H3 服务提交任务。

## 来源与协议

- **原版前端来源**：本 Worker 反向代理的原版角色扮演前端来自 [STA1N156/RP-Hub](https://github.com/STA1N156/RP-Hub)，版权归原作者 STA1N156 所有；本项目在此基础上增加了 Cloudflare Worker 代理、H3 视频面板、R2 存片与对话模型分镜功能。
- **同系列整合版**：如果你使用带云同步和 R2 图库的魔改版，可直接查看基于 [cy-2-u/rp](https://github.com/cy-2-u/rp) 开发的 Fork：[houssetkrier-collab/rp](https://github.com/houssetkrier-collab/rp)。
- **开源协议（禁止商用）**：本项目遵循 **[CC BY-NC 4.0（知识共享 署名-非商业性使用 4.0 国际许可协议）](LICENSE)**。
  - **必须署名**：分发或二次修改时请保留原作者与上游仓库链接，并标明所作修改。
  - **禁止商业用途**：明确禁止任何形式的商业化使用（包括但不限于作为收费服务提供、打包进付费产品售卖、植入广告盈利等）。
