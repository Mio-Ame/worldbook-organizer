# NEXT · Worldbook Organizer

## 当前状态（2026-12-09 v2.35.434）
- 工作树：`F:\MyAiProject\01-酒馆-ST\插件与工具\worldbook-organizer\.codex-release-235389`（分支 `codex/mobile-group-sticky-2.35.393`；默认只推 `origin/dev`，严禁私推 `main` 或触碰用户本地 ST/TT 目录）。
- 版本 4 处同步：`manifest.json` / `src/style-manifest.js` / `src/native-filter.js` / `style.css` → **2.35.434**。

## 本轮改动（R49 修订：书目选择分栏 + 世界书分组）
- **AI 面板书目选择分栏**（R49 修订）：`renderBookPickHtml` 从单个 optgroup 下拉改为「世界书｜预设」两段分段按钮（`data-stai-book-kind`），与缝合页 `.wbo-stitch-kind-seg` 一致；世界书与预设不再混在同一个下拉里。
- **世界书分组下拉**：`panel-stitch.js` 的 `getSidesState().catalog` 新增 `worldGroups`（`classifyWorldbooks({ worldNames, settings })` 生成的 `orderedSections`，含自定义分组 + 未分组）；世界书下拉内联展开（`data-stai-book-trigger` + `.wbo-stai-book-popover`），分组标题可折叠（`data-stai-book-group-toggle`，chevron 图标 + 颜色点 + 书数），书行 `data-stai-book-opt` 点击载入；预设分栏为平铺列表。state 新增 `bookPickKind`/`bookPickOpen`/`bookGroupCollapsed`。

## 上轮改动（v2.35.433，用户提出 9 条，归并 R52–R57）
1. **空态随浏览类型同步 + 手机弹窗光学居中**（R52）：缝合页条目栏空态文案读 `state.leftBrowseKind/rightBrowseKind`（当前浏览类型）而非上次载入类型；未选书切「预设」时显示「请选择预设」。AI 弹窗自适应高度时手机保持光学居中（`panel-window.js` 对 `is-auto-height` 提前 return，CSS `margin-bottom: clamp(32px, 12vh, 150px)` 上移）。
2. **顶栏单一接口选择器**（R53）：AI 接口选择从四模块内移除，收拢为标题栏一个 `headerApiSel`（`data-stai-channel`），`syncHeaderApiSelect()` 同步各通道，`dataset.bound` 防重复绑定；桌面 `order:2`、手机 `order:0`。
3. **新条目默认「自由／自定义」**（R54）：`state.category` 从 `'rule'` 改为 `'free'`。
4. **API 编辑器方案化**（R55）：`renderCfgModal` 把「已保存通道」改为「API 方案」行，新建/删除作为方案行的一部分放方案下拉旁；页脚只留「保存」（`.wbo-stai-cfg-save`，`min-width:84px`、边框填充）+ 状态说明。
5. **思维链识别精准化 + 折叠箭头统一**（R56）：`src/core/stitch-ai.js` 新增 `COT_GROUP_NAME_RE`/`COT_TITLE_HINT_RE`；`detectCotStructure` 先构建 `cotGroups`，单体评分 `cotGroup?600`+标题命中 `120`；`extractWrapperBlock` 取最大匹配外壳块；分组存在但无格式时输出 `cot_group` 交给 AI，不再报「无思维链」；描述里注明分组名/外壳标签/收尾句锚点并提示 AI 复核。预设分组折叠图标 `▸/▾` 改为 `chevron-right/chevron-down`。
6. **去白底 + 滚动保持 + 手机「+翻译」不跳顶**（R57）：`.wbo-stai-root` 背景改 `--wbo-st-canvas`，导航/页脚透明，卡片默认透明无边框（仅配置/列表卡/结果/手工/冲突保留面板底）；`render({preserveScroll=true})` 默认保留 `scrollTop`，仅 tab/模式切换回顶；「+翻译」不触发页面向上滚动。

## 契约
- 新增 **R52–R57**，`AGENTS.md` §0 与 `docs/用户需求-冻结-v1.md` 同步写入（含变更记录），`tests/agents-contract.test.mjs` 2/2。
- 修订 **R49**（书目选择分栏 + 世界书分组），两份文档同步 + 变更记录，`agents-contract` 2/2。

## 验证数字（v2.35.434）
- 单测 **452/452**；`agents-contract` 2/2。
- 浏览器（串行）：`stitch-feedback` **9/9**（新增 `R53/R49` 世界书分组下拉用例、更新 R49 换书断言）、`action-layout` **5/5**、`batch-c-workbench` **3/3**、`stitch-p0-safety` **3/3**、`stitch-preset-import-group` **2/2**、`compare-editing` **8/8**、`search-align` **5/5**、`workbench-contrast` **1/1**。
- `release-audit`：version 2.35.434 / 122 files / unresolved 0。
- 私有截图脚本（`.main-optimize/probe-*.mjs`，未提交）：`probe-ai-bookpick-groups.mjs`（世界书分组下拉：世界书/预设分栏 + 未分组/剧情/文风三组带颜色点和计数，无溢出）。

## 下一步待做
- 手机真机复验（推 dev 后）：① AI 面板书目选择分栏 + 世界书分组下拉在窄屏是否美观可点、折叠流畅；② AI 辅助缝合界面去白底后各卡片明暗层次与可读性；③ 手机「+翻译」不再跳顶。

## 工程红线与测试命令（在 `.codex-release-235389` 执行）
- R41 懒加载集合不可新增首开文件（`tests/stitch-feedback.browser.mjs:62`）；`styles/90-stitch-dedup.css` 禁写 `monospace`（`tests/stitch-dedup.test.mjs:834`）；所有输入/多行框必须带 `spellcheck="false"`（`tests/core-organize.test.mjs:1449`）；面板源码里 `.focus()` 必须带 `isDesktopAutoFocusAllowed()` 或 `vw > 680 && !coarse` 守卫；`NEXT.md` 与源码均须保持零第三方脚本/预设/作者真名。
- 改冻结契约的唯一合法流程：用户明确同意 → 同时改 `AGENTS.md` §0 与 `docs/用户需求-冻结-v1.md`（并写「变更记录」）→ 再改测试断言 → `tests/agents-contract.test.mjs` 必须绿。
- `.main-optimize/` 绝不 `git add`；发版同步 4 处版本号（下一版 `2.35.435`）。
- 回归命令（串行执行）：
  - `node --test --test-concurrency=1 tests/*.test.mjs`
  - `$env:WBO_TEST_PLUGIN_ROOT="$PWD"; $env:WBO_E2E_SUITE="$PWD\.main-optimize"` 下串行运行 `tests/stitch-feedback.browser.mjs`、`tests/action-layout.browser.mjs`、`tests/batch-c-workbench.browser.mjs`、`tests/stitch-p0-safety.browser.mjs`、`tests/stitch-preset-import-group.browser.mjs`、`tests/compare-editing.browser.mjs`、`tests/search-align.browser.mjs`、`$env:WBO_CONTRAST_QUICK="1"; node --test --test-concurrency=1 tests/workbench-contrast.browser.mjs`、`node .main-optimize/release-audit.mjs`。
