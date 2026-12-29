# HeroUI v3 信息图导出规则

## 硬性约束
- 仅用 HeroUI v3 组件逐次编排 React JSX，每页一个 `01.jsx`、`02.jsx`…，直接写单个 HeroUI 根元素。无业务模板、无固定字段协议。
- 固定画布 `540×810` CSS px，信息类统一导出 `1080×1620`（宽高比 2:3）；推荐根 `<Surface className="flex h-full flex-col gap-4 p-6">`。不套网页断点或交互要求，不允许自制组件。
- 仅组件与文字，布局用 Tailwind `className`。所有标题、正文、标注、页码、图片和布局必须在组件内；不写原生标签、Fragment、`import`、函数、表达式、内联样式、任意值、自制图形或远程资源。内容转义 `& < > { }`，并剥离行内反引号（`` ` ``）、`**` 等 Markdown 排版符号，避免字面渲染到图面上（不改动文字、数字或单位）。缺组件就改变信息组织或明确说明，不绕检查。
- 白名单（以 `~/tools/heroui-poster/guard/check.mjs` 为准）：`Card` 及 `.Header`/`.Title`/`.Description`/`.Content`/`.Footer`、`Surface`、`Chip`、`Separator`、`Label`、`Description`、`Avatar` 及 `.Image`/`.Fallback`、`Alert` 及 `.Title`/`.Content`/`.Description`。
- 属性仅允许静态字符串：`className`、`color`、`variant`、`size`（以及 `Avatar.Image` 的 `src`、`alt`）。**不要给 `Alert` 传 `status`**。
- Tailwind 仅用普通工具类，不用冒号变体、任意值、`content*` 或隐藏溢出的类。
- 同页兄弟 `Card` 的正文须统一层级：直接放 `Card.Content`（深色正文）与嵌套 `Description`（次级灰）混用会导致色差跳跃；同一 `Card` 内拆多个 `Card.Content` 会叠加组件默认间距，紧凑页易触发 `overflow`，此时应收紧 `gap`/`p` 或合并后再按需拆页。
- 图片用 `Avatar` 包含 `Avatar.Image`（提供 `src` 与 `alt`）；把 PNG/JPEG/WebP 实体文件复制到 JSX 同级 `assets/`，`src` 写 `assets/<安全文件名>`，不用软链接或外部 URL。无可靠真实图片时省略 `Avatar`，不用缩写凑数。
- 字体由导出器统一。日期、带符号数字、千分位和百分数各自连续写在同一文本节点，不拆字符、不加全角空格、tracking 或两端对齐。`Card.Header` 中长来源名与 `YYYY-MM-DD` 日期并排易在窄画布把日期从连字符处拆断，改用 `<Surface className="flex flex-col">` 分两行排布。验收时放大检查实际字距、标点及中英文空格。
- 单页 3 张长正文卡片易超出 `810px` 触发 `overflow`；优先直接拆成每页 2 张续页，而非强行压缩间距或字号。

## 默认组件速选（按内容选用；若调用方业务 Skill 已指定版式与口径，以调用方为准）
- 通用页：`Surface` 作画布，`Card.Title` 作页标题，`Description` 标日期和页码，`Separator` 分隔信息组。`Chip` 只标分类或状态，`Alert` + `Alert.Title` + `Alert.Content` + `Alert.Description` 仅用于重要风险。不要为普通正文堆叠胶囊。
- 资讯/动态：`Card` 包一条，`Card.Header` 内 `Avatar` + `Avatar.Image` 和 `Card.Description` 表示来源，`Card.Title` 直述事实，`Card.Content` 放正文，续页重复短标题和页码。
- GitHub 趋势：`Card.Header` 放 `Avatar` 与 `Card.Title` 仓库全名，`Card.Description` 紧接累计 Star，`Chip` 标今日增量，`Card.Content` 讲用途。各条相同字段位置一致。
- 数据/指标：`Surface` 分区，`Card.Title` 主指标，`Label` + `Description` 显示数值与单位，`Chip` 表趋势或状态，`Alert` 仅用于重要风险；具体条目结构由调用方指定。
- 文章/教程：`Surface` + `Card.Title`，分节用 `Card.Content` 和 `Separator`，步骤序号用 `Label`；长文自然续页，不强制每段一卡。
- 对比/选型：按指标分组，`Label` 标维度，`Surface` 用 grid 排列同口径的 `Card`，`Card.Title` 放选项，`Card.Content` 放结果，`Description` 标单位或限制。

## 导出与检查
每页运行（每次指定不存在的目标文件）：
```bash
cd ~/tools/heroui-poster && node export.mjs "$W/01.jsx" "$W/01.png"
```
- 按阅读顺序逐项核对 stdout 与定稿 `.md` 的来源、标题、正文和数字（先对两边执行 `' '.join(text.split())` 消除折叠空白误报，不忽略数字、正负号或单位）。
- 用 Pillow 检查每页尺寸是否为 `(1080, 1620)`。
- 遇 `Invalid JSX` 改组件或属性；遇 `overflow` 调整布局或拆页（绝不回改 `.md`、不缩字截断）；遇 `missing image` 查路径、解码和实显。不要改检查器。