# NEXT · Worldbook Organizer

## 当前状态（2026-12-09 v2.35.432）
- 工作树：`F:\MyAiProject\01-酒馆-ST\插件与工具\worldbook-organizer\.codex-release-235389`（分支 `codex/mobile-group-sticky-2.35.393`；默认只推 `origin/dev`，严禁私推 `main` 或触碰用户本地 ST/TT 目录）。
- 版本 4 处同步：`manifest.json` / `src/style-manifest.js` / `src/native-filter.js` / `style.css` → **2.35.432**。

## 本轮改动（用户口头列出 6 条）
1. **AI 辅助缝合内直接换书**（R49）：`应用目标` 与 `选择来源条目` 卡各加一行书目下拉（世界书／预设，`<optgroup>` 分组；当前书不在目录时显示 `[临时]` 项），选中即通过 `panel-stitch.js` 的 `loadSide()` 载入该栏 —— 不再需要“关 AI → 回缝合页选书 → 重开 AI”。载入沿用 R26 草稿保护、R25 分栏记忆；载入后清空候选／优化勾选并原地 `refresh()`。
2. **省略号（`···`）与其它 body 弹层的稳健性**（R29/R43 延伸）：
   - **根因（代码证据）**：列表 `pointerdown` 起手拖拽的忽略名单里没有 `[data-row-menu-toggle]` / `[data-row-copy]` / `[data-row-delete]` / `.wbo-stitch-row-act`。手机按住超过 260ms 就 `armDrag()`，随后的 click 被拖拽释放守卫吃掉 —— 表现就是「点 `···` 菜单不出 / 偶尔出」。
   - 修复：把行内动作图标加入忽略名单；`···` 改为与主面板 `positionBookMoreMenu` 同思路的定位：`visualViewport` 的 offset/width/height、右对齐、下方不够就翻到上方、按实际菜单高度限高（内部滚动）、rAF 节流、在 `visualViewport resize/scroll`、`window resize`、捕获阶段 `scroll` 时重新定位；关闭时注销全部监听。
   - 同一定位器接到「遇重」下拉与「+ 新建」菜单（原先各自硬编码 `vh-168` / `vh-110`，长菜单会越过底边）。
3. **未保存文案**（R51）：关闭确认标题改为「存在没有保存的修改」，正文「存在没有保存的修改（N 本：「…」等；M 条正在编辑），关闭前要怎么处理？」，三选项与行为不变。
4. **对比选择框透字**（R50）：原生 `<select>` 在 iOS/WebKit 会无视 `color: transparent` 继续画选中项文本（`option` 的不透明色规则又会覆盖它），压在自定义标签上成为「两层文字」。改为 **select 整体 `opacity: 0`**（仍可点击、仍弹原生列表），外框交给 `.wbo-diffview-col-pick-wrap`（1px 边 / 22px 高），文字只由标签（11.5px）绘制。
5. **对比属性设置字号**（R50）：宿主手机端 ID 级规则强推 16px 输入框。用 `.wbo-modal .wbo-diffview-root .wbo-diffview-col .wbo-diffview-meta-editor :is(input, select)` 锁 12px / 28px（桌面 13px），标签 12px。
6. **手机短栏折叠为工具箱**（R48）：≤767px 且某栏 <205px 时，该栏头部只留「书目选择 + 齿轮」与搜索行；类型分段、语法告警、状态筛选、分组折叠收进 body 挂载的「本栏工具」弹层（类型 3 项、筛选 4 项 + 只看已开 / 全部折叠、有语法时「异常 N 处 · 定位」）。拖回高度后自动解除并关闭弹层；桌面不启用。实测 195px 栏：头部 112→73px、列表 73→112px。

## 契约
- 新增 **R48–R51**，`AGENTS.md` §0 与 `docs/用户需求-冻结-v1.md` 同步写入（含变更记录），`tests/agents-contract.test.mjs` 2/2。

## 验证数字（v2.35.432）
- 单测 **450/450**；`agents-contract` 2/2。
- 浏览器（串行）：`stitch-feedback` **6/6**（新增 `R48-R51` 用例：拖拽折叠、工具箱不出屏且每项可命中、切筛选后列表只剩「左独有」、AI 内换书后候选与目标栏同步、关闭弹窗标题/正文/三按钮）、`action-layout` **5/5**、`batch-c-workbench`+`stitch-p0-safety`+`stitch-preset-import-group` **8/8**、`search-align`+`compare-editing` **13/13**（其中新增 `R50`：选择框 opacity 0、外框 22px、标签 11.5px、属性 12px(手机)・13px(桌面) / 28px）、`workbench-contrast` 1/1。
- `release-audit`：version 2.35.432 / 122 files / unresolved 0。
- 私有截图脚本（`.main-optimize/probe-*.mjs`，未提交）：`probe-short-pane-closed.png`（紧凑头部 + 3 行条目）、`probe-short-pane.png`（工具箱 355×143 不出屏、8 个 chip 全部命中）、`probe-compare-meta.png`（选择框单层、属性 12px）。

## 下一步待做
- 手机真机复验（推 dev 后）：① 短栏工具箱在 360px／390px 及键盘弹出时的位置；② `···` 菜单在列表最后一行/上下半屏开合；③ 对比选择框是否仍有重影（iOS 原生 select）；④ AI 面板换书后是否残留旧候选。
- 若真机仍见 AI 面板过高：可把「目标书目／来源书目」两行合并为一行（当前分属两张卡）。

## 工程红线与测试命令（在 `.codex-release-235389` 执行）
- R41 懒加载集合不可新增首开文件（`tests/stitch-feedback.browser.mjs:62`）；`styles/90-stitch-dedup.css` 禁写 `monospace`（`tests/stitch-dedup.test.mjs:834`）；所有输入/多行框必须带 `spellcheck="false"`（`tests/core-organize.test.mjs:1449`）；面板源码里 `.focus()` 必须带 `isDesktopAutoFocusAllowed()` 或 `vw > 680 && !coarse` 守卫；`NEXT.md` 与源码均须保持零第三方脚本/预设/作者真名。
- 改冻结契约的唯一合法流程：用户明确同意 → 同时改 `AGENTS.md` §0 与 `docs/用户需求-冻结-v1.md`（并写「变更记录」）→ 再改测试断言 → `tests/agents-contract.test.mjs` 必须绿。
- `.main-optimize/` 绝不 `git add`；发版同步 4 处版本号（下一版 `2.35.433`）。
- 回归命令（串行执行）：
  - `node --test --test-concurrency=1 tests/*.test.mjs`
  - `$env:WBO_TEST_PLUGIN_ROOT="$PWD"; $env:WBO_E2E_SUITE="$PWD\.main-optimize"` 下串行运行 `tests/stitch-feedback.browser.mjs`、`tests/action-layout.browser.mjs`、`tests/batch-c-workbench.browser.mjs`、`tests/stitch-p0-safety.browser.mjs`、`tests/stitch-preset-import-group.browser.mjs`、`tests/compare-editing.browser.mjs`、`tests/search-align.browser.mjs`、`$env:WBO_CONTRAST_QUICK="1"; node --test --test-concurrency=1 tests/workbench-contrast.browser.mjs`、`node .main-optimize/release-audit.mjs`。
