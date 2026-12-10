---
name: nano-banana-3-pe
description: >-
  Nano Banana 3 (gemini-nano-banana-3) official agent best practices, prompt
  craft, and mode contracts: 1K–8K sizing, 14 aspect ratios, 4 core editing
  habits, 3-tier editing ladder (prompt / soft-mask / hard mask), transparent
  PNG, UPSCALE, multi-layer RGBA decomposition, layered SVG, HEX color control,
  and troubleshooting. Consult when writing prompts or parameters for NB3.
---

# Nano Banana 3 智能体最佳实践与高阶模式工艺（`nano-banana-3-pe`）

<!-- skill-budget: fast -->

本技能基于 Google 官方《The Ultimate Nano Banana 3 Prompting Guide》（2026-12）与官方 `google-gemini/gemini-skills`（`gemini-api-dev` / `gemini-api-cli`）最佳实践整理，并已对齐 CATIMATION `generate_image` MCP 参数契约。它是纯工艺叶子：**只管把提示词与模式参数写准，不接管工具编排回合**。

> **工具路由提醒**：Google 官方提供了外部 CLI `gemini-api image -m gemini-nano-banana-3`（见 `google-gemini/gemini-skills`），但在 **CATIMATION 应用内 Codex 中，一律调用内置 `generate_image` MCP 工具**（自动渲染进聊天、落盘到附件面板、写入历史并走平台计费），不要转去跑外部 CLI。

## 一、核心原则：参数管机制，提示词管画面

**铁律：先选任务，再配对应参数；凡是参数负责的机械行为，不要在提示词里重复或唱反调。**

| 任务目标 | `generate_image` 参数组合 | 提示词侧必须做的事 |
|---|---|---|
| 常规文生图 / 多图融合 | `model="gemini-nano-banana-3"`, `resolution="1K"\|"2K"\|"4K"\|"8K"`, 14 比例或 `auto` | 主体 → 场景 → 镜头 → 光线材质 → 引号文字；最多 14 张参考图（≤10 物体 + ≤4 人物） |
| 透明底 RGBA PNG | `transparentBackground: true` | **只写主体本身** + `no cast shadow` 或 `soft, semi-transparent contact shadow`；**严禁写棋盘格/白底** |
| 无损放大（UPSCALE） | `referenceImages=[原图]`, `resolution="2K"\|"4K"\|"8K"`, `modelParams: { nb3_task: "UPSCALE" }`, `prompt: ""` | **不传 prompt 文本、不传 aspectRatio**；原图 `< 2K` 且目标 `8K` 时先升 `2K` 再升 `8K` |
| 多层 RGBA 拆解 | `referenceImages=[原图]`, `resolution="1K"\|"2K"`, `modelParams: { nb3_multi_layer: true, nb3_thinking_level: "high" }`, **勿开 `transparentBackground`** | 逐层点名完整干净背景 + 各独立透明前景，显式要求**补全被遮挡区域**并锁死原坐标与尺寸 |
| 可编辑分层 SVG | `resolution="1K"\|"2K"`, `modelParams: { nb3_task: "SVG_LAYERING", nb3_thinking_level: "high" }` | 用引号逐字列出所有可编辑活文本、角色分工、网页安全字体与精确 HEX 色值（如 `#1626C7`） |
| 局部硬蒙版重绘 | `referenceImages=[底图, ...额外参考图]`, `maskImage=<遮罩>` | 第一句只写蒙版内唯一改动，第二句写 Keep 保留项；底图须完全不透明且 `≤ 4.19 MP` |

## 二、Google 官方智能体 4 大核心习惯

1. **每次改图都以「Keep 保留句」收尾**：明确列出必须锁死不变的元素（构图、相机角度、人物五官、光线色温、背景、未改动文字），防止模型顺手漂移。
2. **每轮只瞄准一个明确目标，一次只改一件事**：通过位置（`左上角红色马克杯`）、参考图序号（`图1`）、手绘圈注颜色（`青色圈注处`）或二值遮罩精确定位，避免单轮塞入 5 项无关修改导致互相干扰。
3. **参数与提示词同向，绝不互斥**：开 `transparentBackground: true` 就别写“白底/棚拍背景”；开 `nb3_multi_layer: true` 就别同时开 `transparentBackground: true`；走 `UPSCALE` 就别塞新物体或比例。
4. **先 1K–2K 定稿分支（1–2 跳），最后一步再 `UPSCALE`**：不要在 4K/8K 上反复试稿，也不要把同一张图连续串联改 5 轮（长链会软化细节）；每次基于已定稿的 1K–2K 主图在 1–2 跳内分支出图，定稿后再 `UPSCALE` 到 4K/8K。

## 三、三阶精准编辑阶梯（按复杂度逐级升级）

1. **一阶 · 纯文字指令编辑**（换色、换材质、微调光线、替换单一物体）：
   - 公式：`唯一改动 + 物理受光融合 + Keep 保留句`。
   - 例：`仅将桌面右侧的黄色陶瓷杯替换为透明玻璃冰美式，玻璃边缘自然反射窗外冷光并在木桌投下柔和焦散；保留左侧人物姿势、机位、书架背景与整体暖色室内光线完全不变。`
2. **二阶 · 软蒙版手绘标注编辑**（灯箱「标注」画圈/箭头 + 评论，适合快速局部定位）：
   - 传带标注的副本作为参考图，提示词必须明确：**① 按各颜色圈注与编号评论执行修改；②「移除所有手绘圈注/箭头/编号钉」；③ Keep 保留未标注区域完全不变**。
3. **三阶 · 硬二值蒙版编辑**（灯箱「擦除」或 `maskImage`，适合像素级锁死未改区域）：
   - **底图契约**：完全不透明（无 Alpha），像素总数 `231,361–4,194,304 px`（≤4.19 MP）；灯箱导出的透明 PNG 遮罩（`alpha=0` 可重绘）客户端会自动转为 NB3 所需的黑白二值 PNG（白=重绘，黑=保留）。
   - **遮罩范围**：覆盖目标物体及其投影、倒影并外扩少许余量，否则易残留鬼影。
   - **组合参考图**：可将额外商品/材质参考图继续附在 `referenceImages[1..]` 中（`referenceImages[0]` 永远是底图），在 prompt 里指定将图2的物体/纹理放入蒙版区。
   - **高分策略**：先在 `≤ 2K` 完成蒙版编辑，确认无误后再对成图走 `UPSCALE`。

## 四、5 大高阶模式防踩坑细则

### 1. 透明底 PNG（`transparentBackground: true`）
- **严禁词**：绝对不要在 prompt 里出现 `checkerboard`、`transparent grid`、`white background`、`solid background`——写棋盘格会把方块真画进像素，写白底会在半透明边缘留下白边。
- **正确写法**：只描述主体、姿态、风格与干净轮廓，再补一句 `no cast shadow`（完全无影）或 `soft, semi-transparent contact shadow`（保留柔和接触影）。

### 2. 无损放大（`modelParams: { nb3_task: "UPSCALE" }`）
- **硬边界**：`UPSCALE` 拒绝非空 `prompt` 文本与 `aspectRatio`（原接口报 400）；CATIMATION 端会自动忽略文本/比例，但智能体仍应传 `prompt: ""`、省略 `ratio`。
- **档位阶梯**：目标只能是 `2K / 4K / 8K`（不能 `1K`）；若原图低于 `2K`（例如 1K）却想升 `8K`，**必须分两步**：先 `UPSCALE` 到 `2K`，再以 2K 成图 `UPSCALE` 到 `8K`（一步 `1K→8K` 会触发 400）。

### 3. 像素对齐多层拆解（`modelParams: { nb3_multi_layer: true, nb3_thinking_level: "high" }`）
- **分辨率硬顶**：锁在 **`1K` 或 `2K`**；多张 8K PNG 会突破 200 MB 响应上限触发 HTTP 413。需要超清时先 2K 拆层，再对单层走 `UPSCALE`。
- **思考强度**：强烈建议传 `nb3_thinking_level: "high"`——高思考对多层像素坐标对齐最关键。
- **切勿开透明底**：`transparentBackground` 必须保持关闭，否则模型会把背景层也掏空。
- **提示词必含三要素**：① 逐层点名完整干净的背景层与每个独立前景层；② 显式要求**补全被前景遮挡的背景与物体隐藏部分**；③ 显式要求**严格保持所有元素的原始位置、大小与光线不变**（像素级注册）。
- **输出**：1 张不透明 JPEG 完整背景层（`zIndex: 0`）+ 多张带 Alpha 的 RGBA PNG 前景层（通常 3–6 层）。

### 4. 可编辑分层 SVG（`modelParams: { nb3_task: "SVG_LAYERING", nb3_thinking_level: "high" }`）
- **分辨率硬顶**：锁在 **`1K` 或 `2K`**（内嵌位图上限 2K；4K 会被静默降到 2K，8K 直接报 400）。
- **提示词要点**：
  - 用英文引号逐字写出每一段需要保留为**可编辑 `<text>`** 的文案及其角色（标题 / 副标题 / 标签 / 按钮）；
  - 指定清晰网页安全字体风格、有限色板与**精确 HEX 色值**（例：`#1626C7`）；
  - 偏扁平/几何/信息图/徽章/海报排版，避免写实毛孔与厚涂油画导致退化为位图。

### 5. 多参考图、品牌色彩与多语种本地化
- **多图上限与职责声明**（最多 14 张：≤10 高保真物体 + ≤4 人物面部锚点）：给每张图写清**要采用什么**以及**不要抄什么**（例：`使用图1人物面容与发型，不采用图1服装；穿着图2米色风衣；置于图3街景并继承图3冷暖霓虹光`）。
- **精确品牌色 & 3D 曲面贴合**：直接写 HEX 色值（如 `#1626C7`）；Logo/包装贴图显式说明 `wrapped naturally around the curved matte bottle surface following perspective and specular highlights`。
- **图中文字本地化**：翻译海报/UI 文案时，逐字给出目标语言新文本，并要求匹配原字体的粗细、透视与受光，其余画面完全不变。

## 五、官方参数边界与故障速查

- **思考级别枚举**：`nb3_thinking_level` 仅支持 `"minimal"` / `"medium"` / `"high"`（**没有 `"low"`**）；常规出图默认 `medium`，多层拆解与分层 SVG 优先 `high`。
- **耗时与重试**：高分 / 多层 / SVG 耗时可达 30–180 秒以上，禁止短超时高频重试；服务端不要传 `max_output_tokens`（会截断多图响应）。
- **参考图 MIME**：仅 `image/png`、`image/jpeg`、`image/webp`、`image/heic`、`image/heif`。

| 画面症状 | 直接修法 |
|---|---|
| 改图时无关区域跟着漂移 | 在 prompt 末尾补强 Keep 保留句；单轮只改 1 处；仍漂移则升级到软蒙版标注或硬蒙版 |
| 擦除物体后残留阴影/倒影 | 扩大遮罩覆盖投影、倒影与边缘余量，并在 prompt 里明写移除对应阴影 |
| 多层拆解各层坐标错位 | 开启 `nb3_thinking_level: "high"`，逐层命名并加“保持完全相同的原始坐标与大小” |
| 透明底边缘发白或出现假棋盘格 | 删掉 prompt 中所有背景/白底/棋盘格字眼，仅靠 `transparentBackground: true` 控制 |
| 人物皮肤发塑或光线失真 | 去掉抽象画质堆砌词，改用具体自然光源方向、胶片质感与真实材质细节 |
| 多轮连改后画面变糊发软 | 停止继续往后串改，回到已定稿的 1K–2K 主图在 1–2 跳内重新分支，最后走 `UPSCALE` |
