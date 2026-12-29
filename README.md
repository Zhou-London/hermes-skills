# Hermes Skills

- [ui-design-spec](skills/ui-design-spec/SKILL.md) — UI 设计、实现与审查规范，默认优先使用 HeroUI v3 原版组件。
- [visualization](skills/visualization/SKILL.md) — 用 D2 绘制单视图、LikeC4 绘制分层模型，或从锁定的 Markdown 定稿排版信息图。

## 使用

将所需的 Skill 目录完整复制到 `${HERMES_HOME:-$HOME/.hermes}/skills/`，保留 `references/`。已有同名目录时先比较差异，不要直接覆盖。

可视化按路线准备依赖：D2 CLI；在 `~/tools/likec4` 安装的 LikeC4；或 `~/tools/heroui-poster` 下的 HeroUI 导出工程（含 `export.mjs` 与 `guard/check.mjs`）。导出工程未随仓库提供，仅复制 Skill 无法直接导出 HeroUI 信息图。交互网页路线另需 `architecture-diagram`。路径可按本机环境调整。
