# DiceFrame 插件中心

中文 | [English](README_EN.md)

本仓库是 DiceFrame 社区插件的公开索引。插件源码由作者在各自 GitHub 仓库中维护。

## 投稿

插件作者在 [Issues](https://github.com/diceframe/diceframe-plugins/issues/new/choose) 中选择"添加插件"，只需填写插件 ID 和公开仓库地址。

内容包投稿前请先看[版本兼容说明](CONTRIBUTING.md#投稿前核对版本)。主仓 `main` 已支持的变体、定义补丁和规则运行时版本上限，当前索引仍会拒绝。

内容包（世界、资料册、冒险模组）与其他插件一样需要自己的公开仓库：可以用 [`templates/content-pack/`](templates/content-pack) 起一个，里面已经带好 `plugin.json`、README、LICENSE 和自动建 Release 的 workflow。提供独立规则运行时的项目使用 [`templates/ruleset-runtime/`](templates/ruleset-runtime)；它是高风险外部进程，不会被当作 DiceFrame 第一方规则。

机器人会读取最新 GitHub Release，分两层做自动检查：先校验 `plugin.json`、版本、仓库结构、显式贡献（`declared_contributions`）、权限声明、README、LICENSE 和明显的秘密文件；对内容包还会用固定到受信任提交的主仓校验器在隔离环境中校验同一提交归档。作者仓库自带的 workflow 只作参考，机器人不会执行投稿者入口或构建脚本。验证通过后，维护者人工核对并完成必要的实机验证后再决定是否收录：

```text
/approve
```

通过后，你的插件会出现在商店索引中，用户即可在 DiceFrame 的插件商店搜索、安装并启用它。**索引同步、用户安装、用户启用是三个独立动作**：插件后续发布新版本时，索引仓库会按更新策略刷新元数据或触发重新审核，客户端不会未经用户确认就静默升级，沙箱机制插件在安装后默认停用并需用户显式确认启用。

拒绝时维护者回复：

```text
/reject 原因
```

未通过会说明原因，按提示调整后可以重新提交。

完整要求见 [贡献指南](CONTRIBUTING.md)。


## 更新策略

- 声明型 `content-pack`（含静态 `views` 与自定义 `content` 贡献）、`voice-pack` 和 v2 token 主题：权限和运行方式不变时，更新策略为 `automatic`——客户端会检测并提示新版本，由用户确认后安装。
- 携带完整样式表的 v3 主题：更新策略为 `notify`，只提示新版本，由用户确认后安装。
- 含 WASM 机制（`declared_contributions` 中的 `mechanics`）的内容包：风险等级为 `sandbox`，更新策略始终为 `notify`；必须显式声明 `mechanics.execute` 权限且不得将 `config.schema.json` 的 `enabled.default` 设为自动启用；安装后默认停用，启用需用户显式确认。
- `ruleset-runtime`：通过 RuntimeProbe stdio 进程参与规则权威结算，风险等级为 `unrestricted-process`，始终只提醒更新；必须声明 `ruleset_runtime` 和 `ruleset.execute`。
- 包含 Python、Node、EXE 或其他进程入口的插件：风险等级为 `unrestricted-process`，只提示新版本，不静默更新。
- 新版本增加权限、新增贡献类型、修改 WASM 入口或摘要、收紧更新策略、改变风险等级或运行方式、转移仓库或更换插件 ID：进入 `approval-required` 暂停更新并要求重新审核，不自动替换已批准工件。
- 内置插件（如 QQ / NapCat）：随 DiceFrame 主程序发布，不从商店重复安装。

索引仓库每天自动同步一次插件信息（北京时间约 11:17），用于生成静态目录。新目录条目包含维护者批准的 Release/commit/归档 SHA-256；DiceFrame 客户端对带批准身份的条目只下载并校验该确切工件，不会改查作者仓库的 latest。批准记录缺失、hash 不符、索引同步失败或条目已暂停时，安装会停止并保留旧索引/旧安装。

维护者可以在索引中把条目标记为 `paused`（暂停）或 `withdrawn`（撤回），同时记录原因和时间。客户端会继续显示状态与已安装信息，但不会为这类条目提供新的安装或更新入口；该状态不会远程删除用户已经安装的文件。

状态变更可运行 `node scripts/set-listing-status.cjs <id> <approved|paused|withdrawn> [reason] [ISO-8601 time]`；脚本会同时更新两层索引和 `catalog.json`，并在写入前运行一致性校验。

## 安全说明

自动检查（清单结构校验与隔离内容包校验）只代表格式和机器可验证条件合格，不代表插件代码绝对安全，也不能替代目标正式版客户端的实机验证。包含沙箱机制或可执行进程的第三方插件会以明确的风险等级展示；收录也不等于 DiceFrame 为其安全性背书。

## 开发文档

- [DiceFrame 主项目](https://github.com/diceframe/diceframe)
- [插件开发指南](https://github.com/diceframe/diceframe-content/blob/main/docs/zh/plugin-development.md)
- [插件索引与审核规则](https://github.com/diceframe/diceframe-content/blob/main/docs/zh/plugin-registry.md)
- [Bot Bridge 核心](https://github.com/diceframe/diceframe-content/blob/main/docs/zh/bot-bridge-core.md)
- [发布音色预设](https://github.com/diceframe/diceframe-content/blob/main/docs/zh/voice-pack-publishing.md)

本索引仓库使用 MIT License。各插件使用其自身仓库声明的许可证。
