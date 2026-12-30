# DiceFrame 插件收录指南

中文 | [English](CONTRIBUTING_EN.md)

## 作者需要准备什么

插件必须放在独立、公开的 GitHub 仓库中，且仓库根目录就是插件目录。索引只保存仓库地址与审核基线，不代为托管任何包。根目录至少包含：

- `plugin.json`
- `README_CN.md` 或 `README.md`
- `LICENSE`、`LICENSE.md` 或 `LICENSE.txt`
- `config.schema.json`（默认读取根目录该文件，也可由 `plugin.json.config_schema` 指定相对路径）

插件必须先创建至少一个非草稿、非预发布的 GitHub Release。Release 指向的版本中，`plugin.json.version` 必须使用三段式版本号，例如 `1.0.0`。

无需上传 ZIP 或计算整个归档的 SHA-256。若声明 `mechanics`，仍需在贡献中填写 `.wasm` 入口文件的 `sha256`。

内容包（世界、资料册、角色模板、冒险模组）和主题、音色预设同样是普通插件——`plugin_type` 是 `content-pack`、`theme` 或 `voice-pack`。需要独立规则运行时的项目使用 `plugin_type: ruleset-runtime`，并声明 `ruleset_runtime`、`entrypoint` 和 `ruleset.execute`；它们的投稿流程与其它插件完全一样，但始终按高风险进程处理。

## 内容包仓库骨架（推荐）

把 [`templates/content-pack/`](templates/content-pack) 复制到你自己的公开仓库：里面已经放好 `plugin.json`、`config.schema.json`、README、LICENSE，以及一个会校验内容包并自动创建 `v<version>` Release 的 workflow。

规则运行时项目复制 [`templates/ruleset-runtime/`](templates/ruleset-runtime)。该模板的
`runtime.py` 只是 JSON-lines 协议示例，必须替换为你自己的规则实现；不要把 DiceFrame
源码直接 import 进插件进程。

## 内容包封面（可选）

在发布版本的 `plugin.json` 顶层声明 `"cover": "assets/cover.webp"`，并把图片放在包内相应位置。支持单帧 WebP、PNG 和 JPEG。图片最大 8 MiB，长边不得超过 8192 像素，总像素不得超过 2400 万。推荐 1280 × 720，并将主体放在画面中央。

官方索引从当前可安装的提交提取封面，将缩略图缩至 640 × 360 以内，并移除图片元数据。缩略图只用于商店展示，作者的原始包保持原样。缺图或图片无效时，发布和安装照常进行。封面与内容一样，应具备相应分发权。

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

声明型插件在权限、贡献风险与运行方式不变时，用户打开插件商店会检查并提示新版本，由用户确认后安装；完整样式表主题、沙箱机制包（`sandbox`）与进程型插件（含 `ruleset-runtime`）始终使用 `notify` 策略只通知用户。**索引同步、用户安装、用户启用是三个独立动作**：同步仅刷新索引元数据，客户端安装需用户确认，沙箱机制插件安装后仍保持停用并需用户显式确认启用。增加权限、新增贡献类型、修改已批准的 WASM 入口或摘要、收紧更新策略、风险等级或运行方式变化、转移仓库或更换插件 ID 时，会进入 `approval-required` 暂停更新并保留原批准工件，必须重新审核。


## 自动检查范围

自动检查分为两层，并与人工实机审核明确区分：

1. **索引清单与仓库结构检查**：
   - GitHub 仓库公开、未归档，URL 与插件声明一致；
   - 最新 Release、tag、固定 commit 和 `plugin.json` 可读取；
   - 插件 ID、版本、类型、权限、显式贡献（`declared_contributions`）和必填字段合法；
   - README、LICENSE 和配置 Schema 存在（沙箱机制包不得在配置 Schema 中将 `enabled.default` 设为 `true`）；
   - 文件数量、总体积不超过安装限制，且无 `.env`、私钥、凭据 JSON 等明显秘密文件；
   - ID 和仓库没有重复收录。
2. **隔离内容包校验**（适用于 `content-pack` 及含显式贡献的包）：
   - 下载与待批准版本相同的提交归档并计算 SHA-256；
   - 在隔离目录中使用固定到受信任提交的主仓 `scripts/validate_content_module.py` 校验该归档；
   - 作者仓库中的 GitHub Actions 工作流只作参考，自动检查**绝不执行**投稿者的入口、构建脚本或工作流。

自动检查不能证明代码没有恶意行为，也不替代维护者在目标正式版客户端上的实机安装与渲染核验。

## 显式贡献与沙箱机制包（`declared_contributions`）

`content-pack` 可通过 `declared_contributions` 声明以下扩展能力：

- `content`（自定义只读内容类型）：校验目录、字段、ID 与引用，属于只读静态数据，不得宣称已具备自动结算能力。
- `views`（声明式静态视图）：校验模板、绑定、可见性与本地化；必须显式声明 `min_app_version` 且不低于 `5.1.0`（`v5.0.8` 仍将 `views` 视作 `declared_only`）。
- `mechanics`（WASM 沙箱机制）：风险等级为 `sandbox`，更新策略为 `notify`；必须在 `permissions` 中显式声明 `mechanics.execute`，不得为通过检查而删减权限；必须显式声明 `min_app_version >= 5.1.0`；`config.schema.json` 不得把 `enabled.default` 设为自动启用；且需等待目标正式版支持沙箱执行后再开放收录。

### 投稿前核对版本

[主仓扩展指南](https://github.com/diceframe/diceframe/blob/main/docs/plugins/EXTENDING_CN.md)描述 `main` 上的能力。模板的 `DICEFRAME_CORE_REF` 目前为 `v5.0.8`，索引另用[固定提交](scripts/validator-pin.json)校验。请在目标正式版上试装，分别验证预览、启用和对局效果。

| 主仓支持的声明 | 当前索引的处理 |
|---|---|
| 自定义 `content` | 显式写 `schema_version: 1`。暂不接受 `variant`、`composition` 或单独的 `definition_patch` 贡献 |
| `requires.rulesets[]` | 接受 `id` 和正整数 `minimum_version`，拒绝 `maximum_version`。运行时版本与应用版本 `min_app_version` 分开填写 |
| `kind_schema_versions` 与原生法术目录 | 当前固定校验器早于这些功能，校验通过也无法证明兼容 |

如果包必须依赖尚未支持的能力，请等索引和目标正式版都支持后再投稿。保留必要的版本限制和权限。

## 主题插件

- 只改颜色、字体等语义 token 的 v2 主题声明 `theme.tokens`。
- 携带完整样式表与主题资源的 v3 主题还必须声明 `theme.style`，并在 `contributes.theme` 中提供主题描述文件；样式表等资源用 `contributes.theme_assets` 声明。
- `theme.style` 只允许用于 `plugin_type: theme`。完整样式表与主应用同源、会改变全部界面外观；必须声明 `min_app_version`，且不低于首个完整支持该能力的正式版本（`4.0.0`）。
- 完整样式表主题的更新策略为 `notify`：只提示新版本，由用户确认后安装；只改 token 的 v2 主题仍按声明型自动检查。
- 文案覆盖与布局指令属于 v3 主题描述文件（`copy` / `layout`），只能使用宿主允许的键和区块。

## 风险与更新等级

- `declarative`：无进程入口的内容包（含自定义 `content` 与静态 `views` 贡献）、音色预设和 v2 token 主题；权限与风险不变时，更新策略为 `automatic`（打开商店检查并提示新版本，由用户确认后安装）。携带完整样式表的 v3 主题同样是无进程声明型，但更新策略为 `notify`，只提示新版本，由用户确认后安装。
- `sandbox`：含 WASM `mechanics` 贡献的内容包；必须声明 `mechanics.execute`，更新策略为 `notify`，安装后默认停用，启用需用户显式确认。
- `unrestricted-process`：包含进程入口（含 `ruleset-runtime`、工具、频道适配器等）；以当前操作系统用户权限运行，只提示更新。
- `bundled`：由 DiceFrame 组织维护并随主程序发布。
- `approval-required`：新版本扩大权限、新增贡献类型、变更 WASM 机制指纹、收紧更新策略或改变风险等级/运行方式，暂停安装与更新并保留原批准工件，待重新审核。

收录表示插件符合索引规则，不构成安全保证或功能质量保证。
