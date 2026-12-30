---
name: blender-skills
description: Blender 全流程：场景、硬表面与雕刻建模、拓扑 UV、PBR 材质与烘焙、二次元渲染、绑定蒙皮、表情、动画、服装毛发、模拟、几何节点、灯光天气、相机、渲染合成剪辑、资产质检、游戏优化、导出、批处理、插件开发。任务涉及 .blend、bpy 或在 Blender 里做任何事时使用。Use for any Blender or bpy task.
---
<!-- skill-budget: fast -->

# Blender

按任务只读需要的章节，不要一次全读。运行脚本、检查 .blend 或规划完整项目时，先读 `references/blender-core/GUIDE.md`。

| 任务 | 章节 |
| --- | --- |
| 运行 bpy、检查 .blend、查 API 报错、规划完整项目（先读这一章） | `references/blender-core/GUIDE.md` |
| 场景整理：单位、命名、原点、集合、链接库、缺失文件 | `references/blender-scene-setup/GUIDE.md` |
| 硬表面建模：道具、家具、载具、机械件、倒角与布尔 | `references/blender-hardsurface-modeling/GUIDE.md` |
| 雕刻：生物与有机形体、体素重构网格、多级细分 | `references/blender-sculpting/GUIDE.md` |
| 重拓扑、展 UV、排布、贴图密度、光照贴图 | `references/blender-retopology-uv/GUIDE.md` |
| PBR 材质、贴图接线、磨损脏迹、贴花、顶点绘制 | `references/blender-pbr-materials/GUIDE.md` |
| 烘焙法线、AO、曲率、ID 与整套 PBR 贴图 | `references/blender-texture-baking/GUIDE.md` |
| 二次元与卡通渲染：色阶、轮廓线、边缘光 | `references/blender-stylized-npr/GUIDE.md` |
| 骨架、Rigify、IK/FK、蒙皮与权重 | `references/blender-character-rigging/GUIDE.md` |
| 形态键与面部绑定、ARKit、口型 | `references/blender-facial-shapekeys/GUIDE.md` |
| 关键帧、F 曲线、NLA、动捕重定向、根运动 | `references/blender-animation/GUIDE.md` |
| 衣服跟随角色、权重传递、穿模检查 | `references/blender-clothing/GUIDE.md` |
| 头发、毛发、胡须、发片 | `references/blender-hair-grooming/GUIDE.md` |
| 布料、刚体、软体、流体与烟雾模拟 | `references/blender-simulation/GUIDE.md` |
| 几何节点工具、程序化修改器、实例化 | `references/blender-geometry-nodes/GUIDE.md` |
| 地形、植被散布、模块化场景件 | `references/blender-environment-kits/GUIDE.md` |
| 3D 高斯泼溅扫描的导入与检查 | `references/blender-gaussian-splats/GUIDE.md` |
| 影棚布光、HDRI、三点光、转台展示 | `references/blender-lighting-lookdev/GUIDE.md` |
| 天空、时段光照、体积雾、雨雪与闪电 | `references/blender-weather-fx/GUIDE.md` |
| 相机取景、安全区、跨帧构图检查 | `references/blender-camera-framing/GUIDE.md` |
| Cycles / EEVEE 渲染、采样降噪、EXR、MP4 | `references/blender-rendering/GUIDE.md` |
| 合成器：背景板、曝光、辉光 | `references/blender-compositing/GUIDE.md` |
| VSE 剪辑、标题转场、跟踪解算 | `references/blender-video-editing/GUIDE.md` |
| 交付前检查：重面、破洞、法线、UV、权重、缺贴图 | `references/blender-asset-qa/GUIDE.md` |
| 游戏资产减面、LOD、碰撞体、绘制调用 | `references/blender-game-optimization/GUIDE.md` |
| 导出到 Unity / Unreal / Godot / Web 并回读核对 | `references/blender-export-pipelines/GUIDE.md` |
| 无界面批量转换与流水线 | `references/blender-pipeline-automation/GUIDE.md` |
| 编写与调试 Blender 插件 | `references/blender-addon-development/GUIDE.md` |

## 章节里的写法

- 章节正文里提到的 blender-xxx 技能，指本目录的 `references/blender-xxx/GUIDE.md`，不是另外安装的技能。
- 示例命令里的 `skills/blender-xxx/` 换成本技能目录下的 `references/blender-xxx/`。
- 章节里的相对路径（scripts/、references/）以该章节所在目录为基准。

来源：EL4CTEO/blender-skills（MIT），见 LICENSE 与 SOURCE.json。
