---
name: catimation-3d
description: >-
  Generate, inspect, optimize and stage 3D models in Image Master. Use for 混元生3D、文生3D、图生3D、多视图、模型减面、骨骼绑定、文生动作、材质重绘、UV、LOD 打包、GLB 校验和送入导演台. Use the built-in CATIMATION MCP tools with the user's active billing source.
---
<!-- skill-budget: fast -->

# 混元 3D

有现成模型时先用 list_3d_assets，或从「生成 3D」导入本机 GLB。已生成的资产可直接使用。生成、查任务、检查模型、放置分别调用不同工具。对话中引用本工具返回的 id，不猜测编号。

## 准备与提交

- list_3d_models 返回当前计费来源可用模型。不要切换到其他钱包重试。generate_3d 默认只估算，用户授权后才传 estimateOnly=false。桌面弹窗显示计费池和预估 credit，等待用户点击。取消即停止。
- 文本与图像二选一。文字用中文或英文描述一个完整物体的形体、比例、材质和结构，上限 1024 字符。3.6 可直接文生，不能默认增加生图费用。
- 用户已有参考图时传 imageUrl。正面用 imageUrl，额外视角传 multiViewImages，每个方向一张，left/right 按物体自身方向。使用平台的 asset:// 时由 BFF 转成可访问地址。多视图用 JPG 或 PNG。3.6 每边 128 至 5000 像素。单图 Base64 上限 6MB，URL 图片小于 10MB。
- 默认 3.6 Normal 4k。Geometry 不加纹理或 PBR。3.6 文生支持五种风格。3.1 支持 Normal 和 Geometry。3.0 还支持 LowPoly 和 Sketch。LowPoly 不传面数，Sketch 必须有图。批量按独立任务收费。
- 返回 jobs 后记录每个 id，用 check_3d_task 查进度。遇到 uncertain 先核对账单和任务，禁止盲目重提。生成与云端转存分别判断，收藏需平台已转存的 GLB。

生成结果自动出现在独立「生成 3D」工作台。按用户要求用 place_3d_asset 和 target=preview 打开模型，或用 target=director 直接导入导演台。使用用户本机 GLB 时可以先通过 import_3d_asset 导入。

## 模型交付

inspect_3d_asset 返回 Khronos 校验和模型统计。检查三角面、材质、贴图尺寸、骨骼和动画。需要轻量副本时用 optimize_3d_asset，保留原件，复查副本。place_3d_asset 支持 preview、director、favorite、download。送入导演台后使用 director_scene 检查所选骨骼，再用 director_capture 拍摄，取用实际落盘图。静态模型不能假定自带动作。

## 绑骨、动作、材质与交付

- 用 list_3d_tools 查询腾讯 TokenHub 是否配置，以及 48 个预设动作的编号。账号独立计费，不能把平台余额或 Miau Key 当作 TokenHub 凭据。仅在用户要求时提交。generate_3d_motion 和 process_3d_asset 默认只检查参数，submit=true 时仍需用户在桌面确认。提交后用返回的 id 查 check_3d_task，原模型保留。不要把临时产物链接和 API Key 写进聊天。
- 绑骨使用 generate_3d_motion，model=hy-3d-rigging。传 sourceId 或 sourceUrl，腾讯要求 GLB / FBX 不超过 60 MB。超限的静态 GLB 先用 optimize_3d_asset，传 id 和 forRigging=true，本地减面并校验，保留原件。使用返回的 asset.id 作为绑骨 sourceId。生成副本不提交付费任务。人形采用 A/T 姿，humanoid=true 时可选 motionType 1–48。动物只绑骨，不传模板编号。文生动作用 hy-3d-motion，prompt 最多 128 字，duration 1–12 秒。仅兼容的混元动画模板产物可传 retargetUrl。只有动作的 FBX 需要在导演台选中骨架兼容的角色再用 place_3d_asset，target=play。
- process_3d_asset 用于智能拓扑、Polygen 减面、UV、材质和转换，sourceId 指向工作台资产。材质正面图用 reference，其余方向放 views。3.6 标准版支持 8K，Flash 最高 4K。UV 文件不超过 60 MB，建议先压到 3 万面以下，少于 100 个连通域。云端 FBX 格式用 hy-3d-format，format=FBX。
- 本地导出调用 pack_3d_asset。原模和 LOD 同时开启得到 ZIP，蒙皮模型默认保留原件。OBJ 本地导出几何和 UV，3MF 为毫米单位静态网格。不要承诺自动修复非流形或保证可打印。PBR 和分辨率选项只能保留已有通道或缩小贴图。

## 腾讯模型目录

- 独立工作台的「腾讯模型」对应 process_3d_asset，使用腾讯 TokenHub 独立额度。基础三款默认继续用 generate_3d 走 Miau。不要将不同钱包合并计费或自动切换。
- 图生低模传 reference，模型为 hy-3d-polygen-image、hy-3d-polygen-image-3.0 或 hy-3d-polygen-flash-image-3.0。已有 3D 模型减面用 hy-3d-polygen-mesh、hy-3d-polygen-mesh-3.0 或 hy-3d-polygen-flash-mesh-3.0。旧版面数 100–20000，3.0 版 100–60000。原生四边面请下载 FBX 或 OBJ。
- 文生或图生还有 hy-3d-express、hy-3d-3.6-flash。Flash 最高 4K，正面用 reference，额外视角用 views，由客户端适配正式版和 Flash 不同的提交结构。Express 只支持单图或文字。
- hy-3d-component 仅接 FBX，默认拆成多个 GLB，place_3d_asset 的 part 目标按 index 打开组件。postProcess 开启额外收取 20 积分。打包参数 highPoly 是静态几何细分，simulation 是 USDZ 刚体与凸包碰撞。
