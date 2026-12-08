# NEXT · Worldbook Organizer

## 当前已推 dev 状态（2026-12-09 v2.35.422）
- 工作树：`F:\MyAiProject\01-酒馆-ST\插件与工具\worldbook-organizer\.codex-release-235389`（分支 `codex/mobile-group-sticky-2.35.393`，已推 `origin/dev`，严禁私推 `main` 或触碰用户本地 ST/TT 目录）。
- 本轮是用户口头确认的**第四批契约修订**（R26 / R38 / R43手机补充）。两份契约（`AGENTS.md` §0、`docs/用户需求-冻结-v1.md`）已同步改并各写「变更记录」，`tests/agents-contract.test.mjs` 2/2 绿。
  1. **取消每栏草稿栏（R26 / R38 修订）**：`[data-pane-draft-footer]` 整条横栏（有未保存修改 / 恢复到最初 / 保存到酒馆）删除，页面内该类元素数为 0，列表底部直接贴到栏底。
     - 替代：该栏有未保存改动时，搜索行内（撤回与「+ 新建」之间）出现一个紧凑「保存」chip `[data-save-draft="side"]`；无改动时不渲染、不占位，保存后立即消失。**保存能力保留（`handleSaveDraft` → 宿主写回 1 次），只是不再占一整行。**
     - 未保存提示交给退出弹窗（`openThreeChoiceCloseDialog`：保存并关闭 / 保留草稿先关闭 / 放弃修改），符合「有修改、准备退出时才提示」。
     - **「恢复到最初」按钮删除**（`handleRestoreInitial` 一并移除）：退出弹窗的「放弃修改」等价于恢复最初并关闭；逐条回退由该栏「撤回」承担。契约里已写明这条判断依据。
  2. **撤回回到每栏搜索行、按栏分开计算（R38 修订，上一版已完成，本轮保持）**：`[data-capsule-undo="left|right"]` 只统计该栏当前目标的记录，无记录时隐藏。
  3. **手机行内操作收进 `···`（R43 手机补充）**：视口 `≤767px` 时行内只留「对比图标 + `···` + 开关」，点 `···` 弹出 body 挂载的固定定位菜单（收藏/取消收藏、复制条目、删除条目，每项 44px）；桌面 `≥768px` **保持三个并排幽灵图标、没有 `···`**（按用户「省略号那个你就手机这样做，电脑不要」）。收藏库行仍为星标 + 对比。
     - 断点切换（380↔768）会在 `ResizeObserver` 里检测到形态变化并重渲染，滚动位置保持。
  4. 上一版（2.35.421）的「复制后不自动展开」保持。
- 真实手机 / TauriTavern 实机验收待用户在 `dev` 上自测（重点：手机搜索行 [搜索][撤回][保存][+ 新建] 四件套在 360px 是否够用；`···` 菜单点击手感）。

## 验证数字（v2.35.422）
- 单测 **447/447**；`agents-contract` 2/2；`stitch-dedup` 22/22；`stitch-feedback`（单测）35/35。
- 浏览器：`stitch-feedback` 5/5（布局断言改为「无草稿栏 + 保存 chip 在左栏搜索行」）、`action-layout` 4/4（新增手机 `···` 形态/菜单 44px/复制后仍折叠/桌面无 `···`）、`batch-c-workbench` 3/3、`stitch-p0-safety` 3/3、`stitch-preset-import-group` 2/2（旧 `data-toggle-multi="side"` 全部改 `data-toggle-multi-all`）、`search-align` 5/5、`workbench-contrast` 1/1、`release-audit` version 2.35.422 / 122 files / unresolved 0。
- 真机核查（`.main-optimize/shot-undo-copy.mjs`，私有）：360px 搜索行 [输入 142][撤回 58][保存 46][+新建 68] 无溢出；抽屉状底部栏已消失；行内只有对比 + `···` + 开关。

## 下一步待做（接手重点）
### 1. 等用户确认的取舍
- 「保存」chip 是否也要去掉（那就是只能关闭时保存）。当前保留是因为不保留的话中途无法写回，只能关窗重开。
- 手机顶栏 5 个按钮在 360px 下「遇重」会被裁一半（可横向滑），是否把它收进 `···` 或缩成图标。
### 2. AI 辅助缝合后续可选优化（不改冻结契约）
- 优化档把勾选条目正文截到 2600 字/条、最多 8 条；长条目被截断时改为「摘要骨架 + 按需分批」。
- 冲突审查一次最多 14 条 × 1800 字；条目极多时加「按分组分批审查」入口。

## 工程红线与测试命令（在 `.codex-release-235389` 执行）
- R41 懒加载集合不可新增首开文件（`tests/stitch-feedback.browser.mjs:62`）；`styles/90-stitch-dedup.css` 禁写 `monospace`（`tests/stitch-dedup.test.mjs:834`）；所有输入/多行框必须带 `spellcheck="false"`（`tests/core-organize.test.mjs:1449`）；面板源码里 `.focus()` 必须带 `isDesktopAutoFocusAllowed()` 或 `vw > 680 && !coarse` 守卫；`NEXT.md` 与源码均须保持零第三方脚本/预设/作者真名。
- 改冻结契约的唯一合法流程：用户明确同意 → 同时改 `AGENTS.md` §0 与 `docs/用户需求-冻结-v1.md`（并写「变更记录」）→ 再改测试断言 → `tests/agents-contract.test.mjs` 必须绿。
- `.main-optimize/` 绝不 `git add`；发版同步 4 处版本号（下一版 `2.35.423`）。
- 回归命令（串行执行）：
  - `node --test --test-concurrency=1 tests/*.test.mjs`
  - `$env:WBO_TEST_PLUGIN_ROOT="$PWD"; $env:WBO_E2E_SUITE="$PWD\.main-optimize"` 下串行运行 `tests/stitch-feedback.browser.mjs`、`tests/action-layout.browser.mjs`、`tests/batch-c-workbench.browser.mjs`、`tests/stitch-p0-safety.browser.mjs`、`tests/stitch-preset-import-group.browser.mjs`、`tests/search-align.browser.mjs`、`$env:WBO_CONTRAST_QUICK="1"; node --test --test-concurrency=1 tests/workbench-contrast.browser.mjs`、`node .main-optimize/release-audit.mjs`。
