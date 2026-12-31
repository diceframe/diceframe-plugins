# DiceFrame 插件中心

中文 | [English](README_EN.md)

本仓库是 DiceFrame 官方插件市场的公开静态索引与自动化投稿通道。插件源码由作者在各自独立的公开 GitHub 仓库中维护，本仓库只保存审核基线与目录元数据，不代为托管安装包。

## 快速投稿

1. 准备独立公开仓库，根目录直接作为插件目录（内容包可从 [`templates/content-pack/`](templates/content-pack) 起步，外部规则运行时见 [`templates/ruleset-runtime/`](templates/ruleset-runtime)）。
2. 发布至少一个非草稿、非预发布的 GitHub Release（`plugin.json.version` 使用三段式版本号）。
3. 在 [Issues](https://github.com/diceframe/diceframe-plugins/issues/new/choose) 选择 **添加插件**，填写插件 ID 与公开仓库地址即可；不要手动修改 `plugins.json` 或 `plugin_details.json`。
4. 自动校验失败时按机器人反馈修改仓库并回复 `/recheck`；校验通过后由维护者实机核验并回复 `/approve` 或 `/reject 原因`。

仓库结构要求、封面配置、两层自动检查与当前版本兼容性约束见 [投稿与仓库要求（CONTRIBUTING.md）](CONTRIBUTING.md)。

## 索引同步与治理

- 每天自动同步一次插件发布元数据（北京时间约 11:17）生成静态 `catalog.json`，客户端只下载并校验维护者批准的固定 commit 归档 SHA-256。
- **索引同步、用户安装、用户启用是三个独立动作**：客户端不会未经用户确认静默升级，沙箱机制包（`sandbox`）安装后默认停用。
- 完整的风险分级（`declarative` / `sandbox` / `unrestricted-process` / `approval-required`）、审核标准与安全边界统一维护在 [插件索引与审核规则](https://diceframe.com/docs/plugin-registry)。
- 维护者调整上架状态可运行：`node scripts/set-listing-status.cjs <id> <approved|paused|withdrawn> [reason] [ISO-8601 time]`。

## 相关文档

- [DiceFrame 主项目](https://github.com/diceframe/diceframe)
- [插件索引与审核规则](https://diceframe.com/docs/plugin-registry)（唯一政策源）
- [插件开发指南](https://diceframe.com/docs/plugin-dev)
- [Content Pack V2 格式与本地化](https://diceframe.com/docs/content-pack-v2)
- [开设第三方社区商店](https://diceframe.com/docs/community-store)
- [Bot Bridge 核心](https://diceframe.com/docs/bot-bridge)

本索引仓库使用 MIT License；各插件使用其自身仓库声明的许可证。
