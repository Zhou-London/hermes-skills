# LikeC4 分层多视图流程

适用：需要分层展开、下钻、多视图共享同一模型的设计。默认导出 PNG，不发布网站。

1. 规划命名总览视图与各子系统细节视图。从 `~/tools/likec4` 校验 `./node_modules/.bin/likec4 --version`。每次使用独立的 `$W/src` 和新输出目录 `$W/png`，避免旧模型或旧图污染。
2. 在 `$W/src/` 编写 `.c4` 文件：声明 `specification { element block }`、单一 `model`（嵌套 `id = block '标签'` 与带标签的 `->`/`<->` 关系）和命名 `views`（显式 `include` 所需子节点，`autoLayout TopBottom` 独占一行）。
3. 校验并导出：
   ```bash
   cd ~/tools/likec4 && npx --no-install likec4 validate "$W/src" && npx --no-install likec4 export png "$W/src" --flat --light -o "$W/png"
   ```
   如确需补装浏览器（须先经批准）：`PLAYWRIGHT_SKIP_BROWSER_GC=1 npx playwright install chromium --only-shell`，保留共享缓存中其他工具的构建。
4. 逐一核对命名视图对应的 PNG（总览 + 每个细节视图），**排除自动生成的重复 `index` 图**。按 `references/d2.md` 第 4 步做尺寸与手机预览 `vision_analyze` 验收。
5. 先发总览 PNG，再按顺序发各细节视图 PNG；并排对比时等比缩放贴到白底面板并注明渲染器与主题。静态 PNG 不等于验证了交互下钻能力，说明时区分清楚。