# DiceFrame 插件收录指南

中文 | [English](CONTRIBUTING_EN.md)

## 作者需要准备什么

插件必须放在独立、公开的 GitHub 仓库中，且仓库根目录就是插件目录。索引只保存仓库地址与审核基线，不代为托管任何包。根目录至少包含：

- `plugin.json`
- `README_CN.md` 或 `README.md`
- `LICENSE`、`LICENSE.md` 或 `LICENSE.txt`
- `config.schema.json`（如果 `plugin.json.config_schema` 声明了它）

插件必须先创建至少一个非草稿、非预发布的 GitHub Release。Release 指向的版本中，`plugin.json.version` 必须使用三段式版本号，例如 `1.0.0`。

作者不需要上传插件 ZIP，也不需要计算 SHA-256。DiceFrame 使用 Release 所指向的固定 Git commit 下载仓库源码快照。

内容包（世界、资料册、角色模板、冒险模组）和主题、音色预设同样是普通插件——`plugin_type` 是 `content-pack`、`theme` 或 `voice-pack`。需要独立规则运行时的项目使用 `plugin_type: ruleset-runtime`，并声明 `ruleset_runtime`、`entrypoint` 和 `ruleset.execute`；它们的投稿流程与其它插件完全一样，但始终按高风险进程处理。

## 内容包仓库骨架（推荐）

把 [`templates/content-pack/`](templates/content-pack) 复制到你自己的公开仓库：里面已经放好 `plugin.json`、`config.schema.json`、README、LICENSE，以及一个会校验内容包并自动创建 `v<version>` Release 的 workflow。

规则运行时项目复制 [`templates/ruleset-runtime/`](templates/ruleset-runtime)。该模板的
`runtime.py` 只是 JSON-lines 协议示例，必须替换为你自己的规则实现；不要把 DiceFrame
源码直接 import 进插件进程。

## 第一次投稿

1. 打开 [添加插件](https://github.com/diceframe/diceframe-plugins/issues/new/choose)。
2. 填写插件 ID 和公开仓库地址。
3. 等待机器人评论检查结果。
4. 如果失败，按错误修改自己的仓库，然后回复 `/recheck`。
5. 检查通过后等待维护者批准。

作者不应修改本仓库的 `plugins.json` 或 `plugin_details.json`。Pull Request 投稿方式不再使用。

## 后续更新

发布更新时，作者只需：

1. 更新 `plugin.json.version`。
2. 提交代码并创建新的 Git tag。
3. 创建非草稿、非预发布的 GitHub Release。

声明型插件在权限和运行方式不变时，用户打开插件商店时会自动检查并更新。进程型插件（包括 `ruleset-runtime`）只通知用户。增加权限、从声明型改为进程型、转移仓库或更换插件 ID 时，必须重新提交审核。


## 自动检查范围

自动检查会验证：

- GitHub 仓库公开、未归档，URL 与插件声明一致。
- 最新 Release、tag、固定 commit 和 `plugin.json` 可读取。
- 插件 ID、版本、类型、权限和必填字段合法。
- README、LICENSE 和配置 Schema 存在。
- 文件数量、总体积不超过安装限制。
- 没有 `.env`、私钥、凭据 JSON 等明显秘密文件。
- ID 和仓库没有重复收录。

自动检查不会执行插件入口代码，也不能证明代码没有恶意行为。

## 主题插件

- 只改颜色、字体等语义 token 的 v2 主题声明 `theme.tokens`。
- 携带完整样式表与主题资源的 v3 主题还必须声明 `theme.style`，并在 `contributes.theme` 中提供主题描述文件；样式表等资源用 `contributes.theme_assets` 声明。
- `theme.style` 只允许用于 `plugin_type: theme`。完整样式表与主应用同源、会改变全部界面外观；必须声明 `min_app_version`，且不低于首个完整支持该能力的正式版本（当前计划为 `4.0.0`，以发布负责人核定为准）。
- 完整样式表主题的更新策略为 `notify`：只提示新版本，由用户确认后安装；只改 token 的 v2 主题仍按声明型自动检查。
- 文案覆盖与布局指令属于 v3 主题描述文件（`copy` / `layout`），只能使用宿主允许的键和区块。

## 风险与更新等级

- `declarative`：无进程入口的内容包、音色预设和 v2 token 主题；权限不扩大时，打开商店会检查新版本，并在用户确认后更新。携带完整样式表的 v3 主题同样是无进程声明型，但更新策略为 `notify`，只提示不自动应用。
- `unrestricted-process`：包含进程入口；以用户权限运行，只提示更新。
- `bundled`：由 DiceFrame 组织维护并随主程序发布。
- `approval-required`：新版本扩大权限或改变运行方式，暂停安装与更新。

收录表示插件符合索引规则，不构成安全保证或功能质量保证。
