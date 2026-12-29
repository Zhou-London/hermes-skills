# Agent Skills

通用 Agent Skills 仓库，遵循标准 `skills/<name>/SKILL.md` 目录结构，适用于支持 Agent Skills 的各类工具。

## Skills

- [code-quality-review](skills/code-quality-review/SKILL.md) — 代码质量审查与重构规范：代码自解释、非必要不写注释、跨文件统一命名、维持功能前提下删减代码与 API。
- [ui-design-spec](skills/ui-design-spec/SKILL.md) — UI 设计、实现与审查规范，默认优先使用 HeroUI v3 原版组件。

## 使用

将目标目录（如 `skills/ui-design-spec`）完整复制到对应工具的 skills 目录即可。已有同名目录时先比较差异，不要直接覆盖。

常见路径示例：

- **Antigravity**：`~/.gemini/config/skills/`（全局）或项目内 `.agents/skills/`
- **Claude Code**：`~/.claude/skills/`（全局）或项目内 `.claude/skills/`
- **Hermes**：`${HERMES_HOME:-$HOME/.hermes}/skills/`
- **其他工具**：复制到对应客户端或项目的 `skills/` 目录
