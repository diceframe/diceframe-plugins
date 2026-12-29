# 投稿模板 / Submission templates

这些目录是**给作者用的骨架**，不是索引内容。把它们复制到作者自己的仓库（或作为 GitHub
template repository 的初始内容）再发布。

## content-pack/

内容包（世界、资料册、角色模板、冒险模组）的最小可发布仓库：

```
plugin.json          插件声明，改 id / name / description / version / contributes
config.schema.json   配置表单
README.md            仓库说明（索引要求存在）
LICENSE              许可证（索引要求存在）
content/             你的数据文件
.github/workflows/publish.yml
                     每次推送校验 + 打 .dfplugin + 版本变化时自动建 Release
```

流程：复制 → 改 `plugin.json` → 放内容 → 推送 → Action 建好 Release → 到索引仓库提
「添加插件」Issue（填 `id` 与仓库地址）。

注意：

- `plugin.json.id` 用短横线小写（如 `my-content-pack`），必须与提交 Issue 时填的 ID 一致
- `version` 必须是三段式（`0.1.0`）；改版本号并推送，Action 才会建新的 Release
- 校验器要求目录名与 `id` 一致，`publish.yml` 已经在临时目录里复制成 `<id>` 再校验
- `publish.yml` 中的 `DICEFRAME_CORE_REF` 默认固定到当前正式版标签（而非主仓默认分支 `main`），以避免主仓开发中的新能力造成“本地/CI 通过但正式版客户端装不上”的版本漂移；若你的包依赖更新正式版的 `views` / `mechanics` 等能力，请同步更新 `DICEFRAME_CORE_REF` 与 `plugin.json.min_app_version`
- 作者仓库中的 `publish.yml` 仅作发布前自检参考；提交到索引仓库后，机器人会在隔离环境使用受信任固定提交的主仓校验器重新校验同一提交归档，且不会执行作者工作流
- 不要在本仓库里提 PR 添加自己的包——投稿走 Issue，作者保留源码仓库
