---
name: catimation-3d
description: >-
  Make 3D models in Image Master. Default to writing code that builds the mesh yourself. Call a dedicated 3D generation model (混元生3D、文生3D、图生3D) only when the user asks for it. Also covers 多视图、模型减面、骨骼绑定、文生动作、材质重绘、UV、LOD 打包、GLB 校验和送入导演台. Use the built-in CATIMATION MCP tools; follow the workbench billing source and distinguish the Miau key from the Tencent TokenHub key.
---
<!-- skill-budget: fast -->

# 3D 模型

默认自己编程建模。用户要一个 3D 模型时，先写代码把网格做出来，不要先调用 generate_3d。只有用户明确要求专用生成模型时才调用，例如点名混元、文生 3D、图生 3D，或要求按照片还原写实模型。用户只说「做个 3D 模型」不算点名。编程做不到用户要的还原时，先说明并询问，用户同意后再走专用模型。

有现成模型时先用 list_3d_assets，或从「生成 3D」导入本机 GLB、FBX、OBJ、ZIP（OBJ+MTL+贴图包）。已生成的资产可直接使用。生成、查任务、检查模型、放置分别调用不同工具。对话中引用本工具返回的 id，不猜测编号。

## 编程建模

- 道具、家具、建筑构件、机械零件、可参数化的形体，用代码建模。本机有 Blender 时用 `blender --background --python` 写出网格并导出 GLB；没有 Blender 时用能导出 GLB 的脚本。导出后用 import_3d_asset 导入，再用 inspect_3d_asset 检查。
- 在对话里报告文件、尺寸和检查结果。不要为了建模去跳页，也不要自动打开预览或导演台。只有用户明确要求现在查看或导入时，才用 place_3d_asset 并传 focus=true。
- 编程建模不调用 generate_3d，不扣 3D 生成额度。

## 配套技能（从技能商城安装后可用）

接到 3D 任务先看本机有没有下面对应的技能，有就读完再动手。没装时可以告诉用户在技能商城的「3D」分类安装，不要当作已经装了。

- Blender 建模、UV、材质、灯光、渲染、导出、资产质检：blender-core 和其余 blender- 开头的技能。
- 角色绑定、蒙皮、关节修形、绑定与动画验收：character-rig-craft。
- 从图片制作 3D 角色（素材、网格、表情、部位修正）：lida-avatar-workflow。
- 在 Blender 里还原二次元打斗视频：anime-video-to-blender。
- 用户点名 CXP Character Forge：cxp-character-forge。

## 专用生成模型

下面各节只在用户要求专用生成模型时使用。

## 选择计费来源

- 平台额度模式下，generate_3d、process_3d_asset、generate_3d_motion 均默认使用 billing=platform，从当前平台项目扣费。
- 自填 Key 模式下，generate_3d 使用 billing=own-key，走自填 Miau Key。process_3d_asset 和 generate_3d_motion 使用 billing=tokenhub，走单独配置的腾讯 TokenHub Key。两种 Key 不能混用。
- 用户点名计费来源时显式传 billing。若平台计费池未启用或目标模型未开放，告诉用户具体原因，不切换到其他钱包重试。list_3d_tools 列出支持的工具和预估，list_3d_models 查询当前计费来源实际开放的模型。
- 平台通道生成仅 5 款模型（3.6、3.6 Flash、3.1、3.0、Express），后处理 11 款工具模型，规则与网页版一致。TokenHub 通道保留完整目录（含旧版 polygen-image / polygen-mesh 与 hy-3d-uv）。
- 平台工具任务不接受 sourceUrl、asciiFbx、retargetUrl。源模型用 sourceId 指向工作台资产，确认弹窗通过后才把本机文件上传到平台存储再提交，取消不上传不扣费。任务按提交时的计费池归属，切换钱包后历史任务仍可见可查。

## 准备与提交

- list_3d_models 返回当前计费来源可用模型。不要切换到其他钱包重试。generate_3d 默认只估算，用户授权后才传 estimateOnly=false。桌面弹窗显示计费池和预估 credit，等待用户点击。取消即停止。check_3d_task 返回的 credits 来自上游 resultCreditConsumed，未返回时不要用预估值冒充实扣。最终扣费以平台账单为准。
- 文本与图像二选一。文字用中文或英文描述一个完整物体的形体、比例、材质和结构，上限 1024 字符。3.6 可直接文生，不能默认增加生图费用。
- 用户已有参考图时传 imageUrl。正面用 imageUrl，额外视角传 multiViewImages，每个方向一张，left/right 按物体自身方向。使用平台的 asset:// 时由 BFF 转成可访问地址。多视图用 JPG 或 PNG。3.6 每边 128 至 5000 像素。单图 Base64 上限 6MB，URL 图片小于 10MB。
- 默认 3.6 Normal 4k。Geometry 不加纹理或 PBR，3.6 白模连显式 false 的 enablePbr / texRes 都不传。3.6 文生支持五种风格。3.1 支持 Normal 和 Geometry。3.0 还支持 LowPoly 和 Sketch，LowPoly 可选 polygonType（triangle / quadrilateral）。LowPoly 不传面数，Sketch 必须有图。Flash 最高 4K。Express 不传 generateType，白模用 enableGeometry，白模不支持 PBR 和 OBJ 输出。批量按独立任务收费。
- 返回 jobs 后记录每个 id，用 check_3d_task 查进度。遇到 uncertain 先核对账单和任务，禁止盲目重提。生成与云端转存分别判断，收藏需平台已转存的 GLB。

3D 任务默认在后台做，用户停在哪个页面就留在哪个页面。生成结果自动进入「生成 3D」工作台，做完在对话里报告即可，不要为了生成或查看进度调用 navigate_page，也不要自动打开预览或导演台。只有用户明确要求现在查看或导入时，才用 place_3d_asset 并传 focus=true（target=preview 打开模型，target=director 导入导演台）。返回 opened=false 表示画面没有动，导演台场景下模型也还没有导入。使用用户本机 GLB 时可以先通过 import_3d_asset 导入。

## 模型交付

inspect_3d_asset 返回 Khronos 校验和模型统计。检查三角面、材质、贴图尺寸、骨骼和动画。需要轻量副本时用 optimize_3d_asset，保留原件，复查副本。place_3d_asset 支持 preview、director、favorite、download。送入导演台后使用 director_scene 检查所选骨骼，再用 director_capture 拍摄，取用实际落盘图。静态模型不能假定自带动作。

## 绑骨、动作、材质与交付

- 用 list_3d_tools 查询当前默认计费通道、TokenHub 是否配置、平台工具目录与积分预估，以及 48 个预设动作的编号。仅在用户要求时提交。generate_3d_motion 和 process_3d_asset 默认只检查参数并返回 billingSource 与预估，submit=true 时仍需用户在桌面确认。提交后用返回的 id 查 check_3d_task，原模型保留。不要把临时产物链接和 API Key 写进聊天。
- 绑骨使用 generate_3d_motion，model=hy-3d-rigging。传 sourceId（TokenHub 通道另可 sourceUrl），腾讯要求 GLB / FBX 不超过 60 MB。超限的静态 GLB 先用 optimize_3d_asset，传 id 和 forRigging=true，本地减面并校验，保留原件。使用返回的 asset.id 作为绑骨 sourceId。生成副本不提交付费任务。人形采用 A/T 姿，humanoid=true 时可选 motionType 1–48。动物只绑骨，不传模板编号。文生动作用 hy-3d-motion，prompt 最多 128 字，duration 1–12 秒。仅 TokenHub 通道且兼容的混元动画模板产物可传 retargetUrl，平台通道不支持。只有动作的 FBX 需要在导演台选中骨架兼容的角色再用 place_3d_asset，target=play。
- process_3d_asset 用于智能拓扑、Polygen 减面、UV、材质和转换，sourceId 指向工作台资产。平台通道源文件支持 GLB / FBX / OBJ / ZIP，限额按工具执行（拓扑与减面 150MB、UV 60MB、重新纹理小于 50MB、绑骨 60MB、格式转换 60MB、组件 FBX 60MB），恰好 50MB 的纹理源也拒绝。材质正面图用 reference，其余方向放 views。3.6 标准版支持 8K，Flash 最高 4K。UV 建议先压到 3 万面以下，少于 100 个连通域。云端 FBX 格式用 hy-3d-format，format=FBX。OBJ / ZIP 资产没有 GLB 时不能直接预览、检查或送导演台，先用格式转换得到 GLB。
- 本地导出调用 pack_3d_asset。原模和 LOD 同时开启得到 ZIP，蒙皮模型默认保留原件。OBJ 本地导出几何和 UV，3MF 为毫米单位静态网格。不要承诺自动修复非流形或保证可打印。PBR 和分辨率选项只能保留已有通道或缩小贴图。

## 腾讯模型目录

- 独立工作台的后处理面板对应 process_3d_asset。平台钱包下用平台积分（工具积分预估随 list_3d_tools 返回）；自填 Key 钱包下「腾讯模型」用 TokenHub 独立额度。不要将不同钱包合并计费或自动切换。
- 图生低模传 reference，模型为 hy-3d-polygen-image、hy-3d-polygen-image-3.0 或 hy-3d-polygen-flash-image-3.0。已有 3D 模型减面用 hy-3d-polygen-mesh、hy-3d-polygen-mesh-3.0 或 hy-3d-polygen-flash-mesh-3.0。旧版面数 100–20000，3.0 版 100–60000。原生四边面请下载 FBX 或 OBJ。
- 文生或图生还有 hy-3d-express、hy-3d-3.6-flash。Flash 最高 4K，正面用 reference，额外视角用 views，由客户端适配正式版和 Flash 不同的提交结构。Express 只支持单图或文字。旧版 polygen-image / polygen-mesh 与 hy-3d-uv 仅 TokenHub 通道可用。
- hy-3d-component 仅接 FBX，默认拆成多个 GLB，place_3d_asset 的 part 目标按 index 打开组件。postProcess 开启额外收取 20 积分。打包参数 highPoly 是静态几何细分，simulation 是 USDZ 刚体与凸包碰撞。
