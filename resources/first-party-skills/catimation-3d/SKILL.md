---
name: catimation-3d
description: >-
  Generate, inspect, optimize and stage 3D models in Image Master. Use for 混元生3D、文生3D、图生3D、多视图、模型减面、GLB 校验和送入导演台. Use the built-in CATIMATION MCP tools with the user's active billing source.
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
