# NEXT · Worldbook Organizer

## 当前已推 dev 状态（2026-12-09 v2.35.421）
- 工作树：`F:\MyAiProject\01-酒馆-ST\插件与工具\worldbook-organizer\.codex-release-235389`（分支 `codex/mobile-group-sticky-2.35.393`，已推 `origin/dev`，严禁私推 `main` 或触碰用户本地 ST/TT 目录）。
- 本轮是用户口头确认的**第三批契约修订**（R38 撤回位置 + R37 复制不展开 + R43 文案跟进）。两份契约（`AGENTS.md` §0、`docs/用户需求-冻结-v1.md`）已同步改并写进「变更记录」，`tests/agents-contract.test.mjs` 2/2 绿。
  1. **复制后不再自动展开（R37 修订）**：`duplicateEntryInPane()` 去掉 `expanded.add(res.uid)`；插入后原行与新副本都保持折叠（新副本仍在原条目正下方、保留分组、滚动到可见），点开即可编辑。此前展开区会把列表其余内容顶出视野。
  2. **撤回移回每栏搜索行，并按栏分开计算（R38 修订）**：窗口顶部不再有撤回；每栏搜索行「原多选位置」= 搜索框与「+ 新建」之间各一个 `[data-capsule-undo="left|right"]`。计数只统计**该栏当前目标**的撤回记录（`filterStitchUndoRecords(stack, targetKey)`），点哪个只撤哪栏；该栏无记录时按钮 `hidden`（不占位）。同书双开时两栏共享同一份草稿、计数一致（已写进契约）。
     - `src/stitch-undo.js` 新增 `filterStitchUndoRecords` / `describeStitchUndoRecords`；`recordStitchUndo` 的启停合并改为「与该目标最后一条记录比较」（跨栏交错时不会串栈），返回被移除的记录保持旧返回值语义。
  3. R43 文案跟进：行内复制的留痕目标从「顶部撤回」改为「该栏撤回」；判据补「新副本保持折叠」。
- 未做（等用户拍板）：**行内星标/复制/删除图标在手机上易误触**，已给三个方案待选（见下「下一步」第 1 条）。
- 真实手机 / TauriTavern 实机验收待用户在 `dev` 上自测。

## 验证数字（本轮 v2.35.421）
- 单测 **447/447**（`stitch-feedback.test.mjs` 新增「按栏过滤 + 跨栏交错启停合并」用例）；`agents-contract` 2/2；`stitch-dedup` 22/22。
- 浏览器：`stitch-feedback` **5/5**（布局断言改为「撤回在左栏搜索行、顶栏无撤回」；右预设用例点 `[data-capsule-undo="right"]`）、`search-align` **5/5**（搜索行按钮取样改为「第一个未隐藏的 chip」）、`action-layout` **3/3**、`batch-c-workbench` **3/3**、`workbench-contrast` **1/1**、`release-audit` version 2.35.421 / 122 files / unresolved 0。

## 下一步待做（接手重点）
### 1. 等用户选：行内图标误触（手机）
三个候选（用户已提出但未选）：
- **A（推荐）**：手机上把「收藏 / 复制 / 删除」收进行内一个 `···` 按钮 → 弹出 3 条 44px 行高的文字项；行内只保留对比图标与开关。目标数从 4 降到 2，误触大幅下降，Desktop 仍保留三个图标。
- **B**：保留图标，删除加二次确认弹窗（复制不动，因为它可撤回）。
- **C**：图标改长按触发（短按无动作），误触 0 但可发现性差。
定案后要同步 R43（行内控件形态/判据）与 `workbench-contrast`、`action-layout`、`stitch-dedup` 的取样。

### 2. 等用户实机反馈后的微调（不改判据，只调数值/文案）
- 手机顶栏 5 个按钮是否需要横滑才看到「遇重」；若需要，把「遇重」收进 `···` 或缩成图标。
- 搜索行现在有 3 个元素（搜索框 / 撤回 / + 新建），360px 下极窄时是否需要把「+ 新建」缩成图标。

### 3. AI 辅助缝合后续可选优化（不改冻结契约）
- 优化档把勾选条目正文截到 2600 字/条、最多 8 条；长条目被截断时改为「摘要骨架 + 按需分批」。
- 冲突审查一次最多 14 条 × 1800 字；条目极多时加「按分组分批审查」入口。

## 工程红线与测试命令（在 `.codex-release-235389` 执行）
- R41 懒加载集合不可新增首开文件（`tests/stitch-feedback.browser.mjs:62`）；`styles/90-stitch-dedup.css` 禁写 `monospace`（`tests/stitch-dedup.test.mjs:834`）；所有输入/多行框必须带 `spellcheck="false"`（`tests/core-organize.test.mjs:1449`）；面板源码里 `.focus()` 必须带 `isDesktopAutoFocusAllowed()` 或 `vw > 680 && !coarse` 守卫；`NEXT.md` 与源码均须保持零第三方脚本/预设/作者真名。
- 改冻结契约的唯一合法流程：用户明确同意 → 同时改 `AGENTS.md` §0 与 `docs/用户需求-冻结-v1.md`（并写「变更记录」）→ 再改测试断言 → `tests/agents-contract.test.mjs` 必须绿。
- `.main-optimize/` 绝不 `git add`；发版同步 4 处版本号（下一版 `2.35.422`）。
- 回归命令（串行执行）：
  - `node --test --test-concurrency=1 tests/*.test.mjs`
  - `$env:WBO_TEST_PLUGIN_ROOT="$PWD"; $env:WBO_E2E_SUITE="$PWD\.main-optimize"` 下串行运行 `node --test --test-concurrency=1 tests/stitch-feedback.browser.mjs`、`tests/search-align.browser.mjs`、`tests/action-layout.browser.mjs`、`tests/batch-c-workbench.browser.mjs`、`$env:WBO_CONTRAST_QUICK="1"; node --test --test-concurrency=1 tests/workbench-contrast.browser.mjs`、`node .main-optimize/release-audit.mjs`。
