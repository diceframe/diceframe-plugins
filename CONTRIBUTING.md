# DiceFrame 插件收录指南

中文 | [English](CONTRIBUTING_EN.md)

本文件仅说明向本索引仓库提交插件时的**仓库准备、投稿步骤、自动校验与当前兼容约束**。完整的风险分级、更新策略、主题与安全审核规范统一维护在 [插件索引与审核规则](https://diceframe.com/docs/plugin-registry)，本仓库不再重复抄录。

## 仓库根目录要求

插件必须放在独立、公开、未归档的 GitHub 仓库中，仓库根目录即为插件目录，至少包含：

- `plugin.json`（最新正式 Release 的 `version` 必须为三段式版本号，如 `1.0.0`）
- `README_CN.md` 或 `README.md`
- `LICENSE`、`LICENSE.md` 或 `LICENSE.txt`
- `config.schema.json`（或由 `plugin.json.config_schema` 指定的相对路径；沙箱机制包不得将 `enabled.default` 设为 `true`）

作者无需上传 `.dfplugin` ZIP 或计算归档 SHA-256（仅 `mechanics` 贡献需声明 `.wasm` 入口文件的 `sha256`）。

### 推荐骨架模板

- 内容包（世界、资料册、角色模板、冒险模组）：复制 [`templates/content-pack/`](templates/content-pack)，内含清单、配置 Schema 和自动发布 `v<version>` Release 的 workflow。
- 独立规则运行时（高风险外部进程）：复制 [`templates/ruleset-runtime/`](templates/ruleset-runtime)，用自己的规则实现替换示例 `runtime.py`，不得在插件进程中直接 import DiceFrame 源码。

### 可选封面（`cover`）

在 Release 的 `plugin.json` 顶层填写 `"cover": "assets/cover.webp"` 并将图片放在对应路径（单帧 WebP / PNG / JPEG，源图不超过 8 MiB、单边 ≤ 8192 px、总像素 ≤ 2400 万，推荐 1280 × 720 居中构图）。索引同步会从可安装提交提取封面并压缩为 640 × 360 缩略图（去除元数据）；封面缺失或无效不会阻断发布与安装。

## 投稿与后续更新

1. 在 [添加插件](https://github.com/diceframe/diceframe-plugins/issues/new/choose) 填写插件 ID 与公开仓库地址。
2. 等待机器人评论检查结果；若失败，按提示修复仓库后回复 `/recheck`。
3. 通过后等待维护者人工核对并实机验证（`/approve` 或 `/reject 原因`）。不要手改本仓 `plugins.json` 或 `plugin_details.json`。
4. 后续普通更新只需递增 `plugin.json.version`、打新 tag 并发布正式 GitHub Release；若权限扩大、新增贡献类型、变更 WASM 指纹或转移仓库，会自动进入 `approval-required` 暂停更新等待重审。

## 两层自动检查

1. **清单与仓库结构检查**：校验仓库状态、正式 Release / commit、`plugin.json` 必填字段、权限与 `declared_contributions`、文档/许可证/配置 Schema、文件数量与体积上限、敏感文件排查及 ID 唯一性。
2. **隔离内容包校验**（适用于 `content-pack` 及含显式贡献的包）：下载待批准提交归档计算 SHA-256，并在隔离目录用固定到受信任提交的主仓 `scripts/validate_content_module.py`（见 [`scripts/validator-pin.json`](scripts/validator-pin.json)）校验；绝不执行投稿者仓库的脚本、入口或 workflow。

## 提交前核对版本兼容性

主仓 [扩展契约文档](https://github.com/diceframe/diceframe/blob/main/docs/plugins/EXTENDING_CN.md) 跟随 `main` 演进，而本仓库校验器固定在 [`scripts/validator-pin.json`](scripts/validator-pin.json) 指向的稳定基线（模板默认 `DICEFRAME_CORE_REF=v5.0.8`）。请务必在目标正式版客户端实机验证安装预览与运行效果：

| 主仓 `main` 支持的声明 | 当前索引校验器行为 |
|---|---|
| 自定义 `content` | 需声明 `schema_version: 1`；暂拒绝 `variant`、`composition` 与独立 `definition_patch` |
| `requires.rulesets[]` | 接受 `id` 与正整数 `minimum_version`，暂拒绝 `maximum_version`（应用版本要求请写在 `min_app_version`） |
| `kind_schema_versions` 与原生法术目录 | 固定校验器早于上述特性，通过校验不代表旧客户端兼容 |
| `views` / `mechanics` 显式贡献 | 必须声明 `min_app_version >= 5.1.0`；含 `mechanics` 必须声明 `mechanics.execute` 且禁止自动启用 |

若你的包依赖尚未被稳定版与索引共同支持的特性，请保留准确的版本要求，待索引与正式版同步支持后再投稿。

---

完整审核政策、风险分级与插件开发说明请见：
- [插件索引与审核规则](https://diceframe.com/docs/plugin-registry)
- [插件开发指南](https://diceframe.com/docs/plugin-dev)
- [Content Pack V2 格式与本地化](https://diceframe.com/docs/content-pack-v2)
