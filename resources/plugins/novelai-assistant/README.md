# NovelAI 提示词助手(novelai-assistant)

**第三方项目,在收录的 fork 上有本地改动。** 本目录下 `skills/novelai-assistant/` 是 [2332239652/novelai-assistant](https://github.com/2332239652/novelai-assistant)(歌靡Abyss)的内容;收录的是本团队的 fork [2799662352/novelai-assistant](https://github.com/2799662352/novelai-assistant) 的提交 `005ac15`,与上游相比**只有三行措辞调整**(把画师词表的标注改为「NAI V5 通用」,见 `README.md` 与 `SKILL.md`),词表与其余资源未动。

| 项 | 内容 |
|---|---|
| 上游 | https://github.com/2332239652/novelai-assistant(提交 `2e8601b`) |
| 收录的 fork | https://github.com/2799662352/novelai-assistant(提交 `005ac15`) |
| 作者 | 歌靡Abyss |
| 许可 | **MIT**(技能目录下带 `LICENSE`) |

## 包含什么

一个技能 `novelai-assistant`:NovelAI 提示词专家,覆盖 V5 / V4.5 / V4 / NAI3。V5 优先采用自然语言场景描述 + 角色框分工 + 少量标签锚定,另有整页漫画直出、中英日文文字渲染、原生透明背景、评分与 NSFW 标签体系等。

随包资源(都在 `skills/novelai-assistant/` 下,按需读取):

- Danbooru 数据表:`Danbooru-Top-Tags.xlsx`、`Danbooru-Tag-Aliases.xlsx`、`danbooru-cn-reference.xlsx`、`danbooru-characters-full.txt`
- 画师词表:`nai31-artists-full.txt`、`artist-300-styles.txt`、`artist-strings.md`、`v5-confirmed-artist-strings.md`
- 模板与配方:`prompt-templates.md`、`root-curated-recipes.md`、`kr-high-reuse-recipes.md`、`community-recipes.md`、`nai3-template-codex.md`、`manga-page-playbook.md` 等

## 体量说明

`SKILL.md` 正文约 100 KB(远超我们自家技能的 20,000 字符上限),整份载入会占不少上下文。因为是第三方原样收录、不拆分,仓库里的 `scripts/lib/skill-architecture-validator.mjs` 为 `THIRD_PARTY_PLUGINS` 里的插件放行「正文限长」等三项(description、冒充生成入口的检查仍然有效)。如果以后要拆,应当先和上游商量,或者另起一个明确标注为「改编版」的插件,不要直接改这里。

2026-12-02:`skills/novelai-assistant/` 以一份本地技能包为底(含 NX-13 / NX-14 / NX-15),并加了「虚拟 AI 真人」英文摄影提示词,出图模型是 apihk 的 `dola-seedream-5-5-261028`。升级上游时先保住这两处,不要整目录覆盖。

2026-12-03:新增零依赖命令行工具 `skills/novelai-assistant/scripts/aitag-cli.mjs`(Node ≥ 18),支持 `aitag.win` 关键词/榜单/作者检索(`--with-prompt` 批量反解)、`tags` 高频标签与画师串聚合、NAI/SD/ComfyUI 真实 prompt 与参数反解(含 NAI `A1`–`E5` 角色定位解码)、以及带 Referer 拉取站内图或 Pixiv 原图。

> 经 CATIMATION 应用「技能商城」→ 🧩 Plugins 安装;`plugin.json` 的仓库 / 作者 URL 仅作展示,COS 安装不读取。
