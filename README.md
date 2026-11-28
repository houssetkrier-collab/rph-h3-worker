# RP-Hub + H3 视频 Worker

[![License: CC BY-NC 4.0](https://img.shields.io/badge/License-CC%20BY--NC%204.0-red.svg)](LICENSE) ![NonCommercial](https://img.shields.io/badge/%E7%A6%81%E6%AD%A2%E5%95%86%E7%94%A8-NonCommercial%20Only-crimson)

> [!IMPORTANT]
> **【项目来源与非商用声明】**
> - **原版前端来源**：本 Worker 反向代理的原版角色扮演前端来自 **[STA1N156/RP-Hub](https://github.com/STA1N156/RP-Hub)**，版权归原作者 **STA1N156** 所有；本项目在此基础上增加了 Cloudflare Worker 代理、H3 视频面板、R2 存片与对话模型分镜功能。
> - **同系列整合版**：如使用带云同步和 R2 图库的魔改版，可查看基于 **[cy-2-u/rp](https://github.com/cy-2-u/rp)** 开发的 Fork：**[houssetkrier-collab/rp](https://github.com/houssetkrier-collab/rp)**。
> - **开源协议（严禁商用）**：本项目严格遵循 **[CC BY-NC 4.0（署名-非商业性使用 4.0 国际许可协议）](LICENSE)**。**必须署名，并明确禁止任何形式的商业化使用（包括收费服务、付费打包售卖、广告盈利等）。**

这个 Cloudflare Worker 代理 RP-Hub，在首页注入适配手机的 H3 视频面板，并通过同源接口处理任务、素材和视频播放。绑定私有 R2 后，可在 H3 成片过期后继续播放和下载。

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

先设置 `ACCESS_TOKEN` 作为 H3 面板访问口令，再设置 `H3_CARD_CODE` 作为上游 H3 卡密。首次设置时，如 Wrangler 提示创建 Worker，确认后继续。口令解锁后在当前站点有效 30 天。省略 `ACCESS_TOKEN` 时，能访问此 Worker 的用户都能调用 H3 接口。

```sh
npx wrangler secret put ACCESS_TOKEN
npx wrangler secret put H3_CARD_CODE
pnpm run deploy
```

绑定自定义域名时，在 Cloudflare 控制台打开 **Workers & Pages → rph-h3-worker → Settings → Domains & Routes → Add → Custom Domain**。选择账号下已接入 Cloudflare 的域名，例如 `rp.example.com`。Cloudflare 会创建所需的 DNS 记录和证书。详见 [Workers 自定义域名文档](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。

## 手机使用

1. 打开 Worker 地址，点右下角 **🎬 H3**、聊天消息操作栏的 **🎬**，或生成图片上的 **动起来**。首次使用时输入访问口令。
2. 选择竖屏或横屏预设，填写画面描述或点 **✨ AI 生成分镜**。从消息打开时会带入正文和消息图片。消息没有图片时默认带入角色头像，也可以从参考图区移除。用 **动起来** 打开时，插图会成为 `@图片1`。
3. 分镜会结合当前剧情、最近两条消息的简短前情和参考图标签生成提示词。可选 **当前模型** 或 **快速模型**，也可点 **撤销** 恢复原提示词。浏览器直接请求 RP-Hub 已配置的聊天 API，API 密钥只用于该请求，无需新增 Worker 密钥。
4. 单张参考图上限为 20 MB。提交后在 **成片** 查看进度。
5. 生成后可直接播放或下载到本地。绑定 R2 时，面板查询到任务完成后会触发后台保存。若仍未显示 **已存 R2**，可点 **存到 R2**。未存 R2 的上游成片约三天后过期，请在过期前下载或保存。

## 首次迁移 RP-Hub 数据

RP-Hub 的角色卡、聊天和设置按浏览器站点分别存储。在旧地址打开 **设置 → 备份与转移 → 上传备份**，点 **开始上传**，保管生成的备份密钥。在新地址打开同一菜单的 **下载备份**，输入密钥并点 **开始下载**，把角色卡与聊天记录导入新站点。完成后检查数据，并重新填写所需的 API 连接设置。参阅 [RP-Hub 原站](https://sta1n156.github.io/RP-Hub/)。

## 本地验证

```sh
pnpm run typecheck
pnpm test
pnpm run deploy:dry
```

## 来源与协议

- **原版前端来源**：本 Worker 反向代理的原版角色扮演前端来自 [STA1N156/RP-Hub](https://github.com/STA1N156/RP-Hub)，版权归原作者 STA1N156 所有；本项目在此基础上增加了 Cloudflare Worker 代理、H3 视频面板、R2 存片与对话模型分镜功能。
- **同系列整合版**：如果你使用带云同步和 R2 图库的魔改版，可直接查看基于 [cy-2-u/rp](https://github.com/cy-2-u/rp) 开发的 Fork：[houssetkrier-collab/rp](https://github.com/houssetkrier-collab/rp)。
- **开源协议（禁止商用）**：本项目遵循 **[CC BY-NC 4.0（知识共享 署名-非商业性使用 4.0 国际许可协议）](LICENSE)**。
  - **必须署名**：分发或二次修改时请保留原作者与上游仓库链接，并标明所作修改。
  - **禁止商业用途**：明确禁止任何形式的商业化使用（包括但不限于作为收费服务提供、打包进付费产品售卖、植入广告盈利等）。
