# CATIMATION Agent 内置浏览器与成果交付

## 首版交互

在 Agent 顶部「画布」旁打开「浏览器」。在主窗口按 Ctrl/Cmd+T 新建标签，在地址栏输入 HTTP(S) 网址或 localhost 地址。手机宽度将展示区域限制为 390 CSS 像素，不模拟设备系统和触摸输入。全宽模式允许用户暂时收起聊天区域。新标签页可设置聊天链接默认在系统浏览器中打开。

用户点击聊天中的 HTML 引用时优先展示页面。有行号的引用保留源码定位。文件树中的 HTML 默认打开源文件，保存后点「预览 HTML」。从预览工具栏点「查看源码」返回编辑器。远程图片保留原有灯箱交互。

点击「标注」冻结可见区域，每张截图最多可拖出 9 个框。默认「仅发送选区」，各框分别裁剪后按编号排列。切到「整张可见画面」才会带上未框选区域。发送预览与提交的 PNG 使用同一份数据。说明文字包含来源文件名与修改时间或网站来源、图片编号和评论。页面原图只在草稿里暂存，便于定位和重选，不自动提供给模型。

点击编号可回到冻结画面上的原位置。每个框都能删除、撤销上一次删除或上下移动顺序。点「加入草稿」后可以在对话里修改文字，打开「调整选区与顺序」重新查看原图，也可以移除整张图。切换已有对话时，已加入的标注留在自己的会话。发送或插话在主进程确认接收后才移除该批标注。失败时回到可编辑状态，不重复追加截图。未点「加入草稿」的框选随关闭或切换标签取消。草稿不跨重启保留。

## 给 Agent 的工具

| 工具 | 契约 |
|---|---|
| `present` | 接受 1 到 8 个文件的绝对路径与可选说明，先检查所有文件可访问。默认只提交成果，指定 `open: true` 时在前台对话打开第一个 HTML。 |
| `browser_open` | 为用户打开指定 HTTP(S) 或本机开发服务页面。只负责展示，不返回网页正文、DOM 或截图。 |

```json
{
  "files": [
    { "path": "D:/project/pitch.html", "description": "潮汐之间 · 分镜提案" }
  ],
  "open": true
}
```

`opened` 保留前台打开请求的原义。只有 `display.state` 为 `displayed` 时才确认主文档完成加载、原生页面可见且面板未被遮挡。后台或隐藏时返回 `hidden`，加载失败返回 `failed`，页面被替换、关闭或超过 8 秒未能确认时返回 `expired`。交付卡继续显示活动标签的实时状态，失败可以重试。重复打开同一版本的卡片会复用原标签。后台会话不更改前台标签。无法确定会话归属时拒绝调用。工具结果由 Codex 的 `item/completed` 进入原有消息存储并显示为交付卡。原文件修改后提示查看当前文件。带时间戳打开的本地 HTML 可缓存当时可见区域的 JPEG，最多 80 张，每张不超过 256 KiB。文件时间和大小是变化提示，不是内容哈希。快照不能复原旧源码或相关素材。网站不会自动存图。

## 实现选择

- [OpenAI 浏览器指南](https://learn.chatgpt.com/docs/browser?surface=app) 描述官方桌面应用的分屏和批注。[Codex 0.179.0 协议](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/app-server-protocol/schema/typescript/ClientRequest.ts) 没有提供直接托管其浏览器标签的公开方法。接入现有 [MCP](https://developers.openai.com/codex/mcp/) 和 [App Server](https://developers.openai.com/codex/app-server/)。
- [Electron Web Embeds](https://www.electronjs.org/docs/latest/tutorial/web-embeds) 提供多种嵌入方式。当前主窗口带有应用接口，网址与本地预览统一使用独立的 WebContentsView。React 管理标签、布局和草稿。主进程管理原生视图、权限、导航和截图，视图没有应用 preload 和 Node 能力。弹窗和下载受限，需要时使用外部浏览器。
- 网页按会话分配内存分区。页面只在展示时创建，隐藏时静音，关闭标签时释放。全窗口同时保留最多 12 个原生页面。重启后可从消息记录重新打开已交付成果，临时网址、页面状态与登录态不保证恢复。
- 本地 HTML 使用单独的临时分区和 `cat-preview` 协议。仅提供工作区或聊天上传目录内的 HTML 入口、同目录树中允许的图片、音视频、样式、脚本与字体。入口最高 10 MiB，普通资源每个最高 32 MiB。需要外网依赖或动态请求的应用用开发服务器预览。主应用的 local-file 规则与 CSP 保持独立。
- [DSH 文件声明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/deliverables/tool-present/src/index.ts) 将最终成果与工作区改动区分。沿用这一交互原则，同时提供前台展示和本地快照。
- [#63717](https://github.com/openai/codex/issues/63717) 的可见页与后台状态不一致、[#22719](https://github.com/openai/codex/issues/22719) 的批注发送争议和 [#34335](https://github.com/openai/codex/issues/34335) 的设备尺寸恢复问题，分别对应原生视图截图、批量草稿和标签独立的宽度偏好。

## 验收

1. 单元测试覆盖地址限制、工作区范围、相对样式、文件更新、会话切换、后台调用、发送件数和消息回放。
2. `npm run build:vite`、`pnpm typecheck:ci` 和 `pnpm exec playwright test --project=electron-stable agent-browser.e2e.ts`。Electron 测试使用单独的应用目录和本机 HTTP 服务。发送消息与最终的 Codex 通知由测试替身提供，真实浏览器、截图、附件组装、工具执行与交付卡参加测试。测试页用不同纯色标记选区与间隙，解码 PNG 核对像素，验证失败后重试只发送一次附件。
3. 后续验收真实账号下的网页兼容性、不同缩放和多显示器。网页元素选取、授权控制与人工接管、完整可回退的文件版本和素材库联动留待后续迭代。首版不会替用户点击网页、填表或发出标注意见。
