---
name: ui-delivery-report
description: >-
  Generate a verified UI delivery report with static viewport screenshots and
  per-component animated WebP clips (plus keyframe contact sheets), fixing any
  UI/interaction issues discovered during capture. Use when asked to deliver,
  verify, QA, accept, or demo a UI page, or after finishing a UI feature.
version: 0.1.0
author: Zhou
license: MIT
---

# UI 交付报告

对目标 UI 页面完成静态与交互验收，并交付一份极简、临时的可视化验收报告：为关键视口产出静态截图，为每个可交互组件录制独立 Animated WebP 动图并逐项核查关键帧。发现布局、交互或运行时缺陷时，直接修复并重录受影响项，确保报告中的每一张截图与动图都真实、通过核查。

- **双视图**：给人看 `static/*.png` + `clips/*.webp`；给自己核查用 `sheets/*.png`（单图关键帧横条，含像素变化率 `Δ%`、`0% ⚠` 与 `FAIL`）+ `summary.json`。
- **绝不只录不看**：退出码为 0 不代表通过，必须结合 `summary.json` 的 `flags` 与全部截图/拼图视觉核查。
- **按控件去重**：列表、表格等同类重复控件只录代表项及特殊边界项（如禁用/异常态）。
- **临时产物**：默认写入 `/tmp/ui-delivery-report/...`，严禁提交进业务仓库。

## 依赖

脚本位于本 Skill 目录的 [scripts/capture.mjs](scripts/capture.mjs)，依赖 `node`、`ffmpeg`（含 `libwebp_anim`）和 Playwright + Chromium。缺失时执行一次全局安装：

```bash
npm install -g playwright && "$(npm prefix -g)/bin/playwright" install chromium
```

## 验收流程

### 1. 盘点页面（`inspect`）
本地项目先启动 dev server 拿到 URL，再扫描溢出、运行时错误与可交互组件：

```bash
node <skill-dir>/scripts/capture.mjs inspect <url> --viewports 320x568,375x812,1280x800
```

### 2. 编写计划并采集（`run`）
在 `/tmp/ui-delivery-report/<slug>/plan.json` 写出验收清单并执行：
- `static`：至少含移动端（`375x812` 或 `320x568`）与桌面端（`1280x800`），按需加暗色/空态。
- `interactive`：每个去重后的交互组件一条，覆盖真实状态（按钮：默认 → 悬停 → 点击；表单：错误校验 → 合法提交；弹窗/菜单：打开 → 焦点/操作 → `Esc` 关闭；Tab/筛选：切换 → 列表变化 → 恢复）。

```bash
node <skill-dir>/scripts/capture.mjs run /tmp/ui-delivery-report/<slug>/plan.json --out /tmp/ui-delivery-report/<slug>
```

### 3. 核查告警与视觉画面
1. 检查 `<out>/summary.json` 的 `flags`（控制台/页面错误、4xx/5xx 请求、横向溢出、断言失败、`0% visual change`）。
2. 逐张查看 `<out>/static/*.png` 与 `<out>/sheets/*.png`（图片较多或会话较长时，委托只读子 Agent 看图并只返回纯文本 `Pass / Fail + 定位`）。
3. 核查要点：横向溢出、裁切/重叠、对比度、动作后视觉与状态反馈、浮层开合及 `Tab`/`Esc` 键盘可用性（如启用 `ui-design-spec`，一并核对）。

### 4. 修复 → 增量重录 → 复检（最多 3 轮）
发现真实问题即改代码，用 `--only` 只重录受影响 ID（自动合并进 `summary.json` 与 `report.md`）并复检，全部通过或满 3 轮停止：

```bash
node <skill-dir>/scripts/capture.mjs run /tmp/ui-delivery-report/<slug>/plan.json --out /tmp/ui-delivery-report/<slug> --only mobile-375,login-form
```

### 5. 交付极简临时报告
基于 `<out>/report.md` 补全结论与修复记录后呈现（支持图文 Artifact 时仅复制最终 `static/*.png` 与 `clips/*.webp` 至临时 Artifact 目录）；无修复项时省略“修复记录”：

```markdown
# UI 交付报告（临时）

- **结论**：通过（静态 X 项，交互 Y 项；验收中发现并修复 N 个问题）
- **修复记录**：
  - `mobile-375`：修复窄屏横向溢出（已重录通过）

## 静态布局
![桌面端 1280px](static/desktop-1280.png)
![移动端 375px](static/mobile-375.png)

## 交互组件
### 删除弹窗 — 通过
步骤：`默认` → `悬停` → `打开` → `Esc 关闭`

![删除弹窗](clips/delete-modal.webp)
```

## `plan.json` 最小参考

```json
{
  "url": "http://localhost:5173",
  "viewport": { "width": 1280, "height": 800 },
  "setup": [],
  "static": [
    { "id": "desktop-1280", "title": "桌面端 1280px", "viewport": { "width": 1280, "height": 800 } },
    { "id": "mobile-375", "title": "移动端 375px", "viewport": { "width": 375, "height": 812 } }
  ],
  "interactive": [
    {
      "id": "delete-modal",
      "title": "删除弹窗",
      "selector": "[data-testid='delete-btn']",
      "clip": "auto",
      "steps": [
        { "label": "默认", "action": "wait", "ms": 200 },
        { "label": "悬停", "action": "hover" },
        { "label": "打开", "action": "click", "assert": { "visible": "[role='dialog']" } },
        { "label": "Esc 关闭", "action": "press", "key": "Escape", "assert": { "hidden": "[role='dialog']" } }
      ]
    }
  ]
}
```

- **`action`**：`wait`、`hover`、`click`、`dblclick`、`fill`（`value`）、`type`（`value`）、`select`（`value`）、`focus`、`press`（`key`）、`scroll`（`dx`/`dy`）；任意步骤可配 `target`、`ms`、`assert`（`visible`/`hidden`/`text`/`url`）及 `expectChange: false`。
- **`clip`**：`auto`（默认，动态合并组件与可见浮层，占比 ≥65% 退回全视口）、`element`、`viewport`。
- **条目可选字段**：`url`、`viewport`、`colorScheme`（`light`/`dark`）、`fullPage`（静态默认 `true`）、`setup`。
