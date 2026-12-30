---
name: cxp-character-forge
description: CXP Character Forge 的入口：从参考立绘经 Tripo 兼容代理生成带贴图的 3D 人物，再接 Blender 检查与绑定。用户点名 CXP / Character Forge，或要用 Tripo 兼容代理从立绘做 3D 角色时使用。
---

# CXP Character Forge（入口）

原项目：https://github.com/CXP-2024/cxp-character-forge

原仓库没有发布许可证，所以这里**不附带它的任何内容**，只说明怎么取用。

1. 先告诉用户：需要从原仓库下载第三方代码到本机，征得同意后再做。
2. 克隆到工作目录，不要放进技能目录（会和本入口重名）：
   `git clone https://github.com/CXP-2024/cxp-character-forge "$HOME/.catimation/vendor/cxp-character-forge"`
3. 读克隆目录里的 SKILL.md 和 README.md，按它执行。运行脚本前先看一眼脚本内容。

注意：

- 生成任务会花第三方服务的积分，每次提交前先报价并等用户确认。
- 密钥只写在用户本机的配置文件里，不要让用户贴进对话。
- 只向用户自己配置的代理地址发送密钥。
