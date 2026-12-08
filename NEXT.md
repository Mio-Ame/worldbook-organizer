# NEXT · Worldbook Organizer

## 当前已推 dev 状态（2026-12-09 v2.35.420）
- 工作树：`F:\MyAiProject\01-酒馆-ST\插件与工具\worldbook-organizer\.codex-release-235389`（分支 `codex/mobile-group-sticky-2.35.393`，已推 `origin/dev`，严禁私推 `main` 或触碰用户本地 ST/TT 目录）。
- `v2.35.420` 是**用户已书面拍板的冻结契约修订**（R27 + R43 方案 A）。两份契约（`AGENTS.md` §0、`docs/用户需求-冻结-v1.md`）已同步修改并各自在「变更记录」留痕，`tests/agents-contract.test.mjs` 2/2 绿——「改需求先取得用户同意、禁止先改测试」这条没破。
  1. **R27 多选合并到顶栏**：两栏搜索行内各一个「多选」全部删除，改为顶栏唯一一个 `[data-toggle-multi-all]`（顺序：AI 辅助 → 多选 → 批量替换 → 体检 → 遇重）。点一次两栏同时进入多选、再点一次同时退出；两侧选择集、底栏「选仅本侧 / 迁移到对侧」与跨栏拖拽仍各自独立。按钮用「list-check 图标 + 文字」与相邻纯图标按钮区分：常态低对比描边，开启后只用淡主题色底与描边（`color-mix` 11%/38%），文字变「已选 N 条 / 退出多选」，`aria-pressed` 同步；`min-width:76px` 避免开关时抖动。
  2. **R43 方案 A（行内徽章改图标）**：条目行右侧不再渲染「仅本侧 / 相同」文字微标签（可见数 0）；只有「有差异」行保留琥珀色微标签，其后紧跟复制、删除图标；其余行的对比入口改为**图标形式**（`columns-2`，保住 R46「卡片顶部对比入口」，没有丢对比功能）+ 复制、删除图标。三个图标都是 `22×22` 透明底幽灵按钮：常态 `color-mix(fg 62%, muted)`、`strokeWidth 2`、透明边框，只有 hover 才出现描边与语义色（删除仅 hover 转危险色）；复制走 `duplicateEntryInPane`、删除走 `handleDeleteEntries`，都只进草稿、可「撤回」，保存前原生写入 0 次。收藏库行保持原样（星标 + 对比），不新增复制/删除。
  3. 新增图标 `copy` / `list-check` / `columns-2`（`src/icons.js`，仍是内联 SVG，无 CDN）。
- 真实手机 / TauriTavern 实机验收待用户在 `dev` 上自测（重点：手机顶栏 5 个按钮是否需要横向滑、行内 4 个图标在窄栏里的触摸命中）。

## 验证数字（本轮）
- 单测 **446/446**；`agents-contract` 2/2；`stitch-dedup` 22/22（改 4 处断言：搜索行多选→顶栏多选、有差异/相同/仅本侧状态取样、收藏库回退）。
- 浏览器：`stitch-feedback` **5/5**（物理触摸点改打顶栏多选并核 `aria-pressed`）、`action-layout` **3/3**（新增「200px 栏 + 多选勾选态下行内 4 个图标不越界」）、`batch-c-workbench` **3/3**、`workbench-contrast` **1/1**（状态取样改为：有差异微标签 + 三个行内图标为幽灵态且对比度 ≥4.5，语义色差异改由顶部筛选图例圆点承担）、`release-audit` version 2.35.420 / 122 files / unresolved 0。
- 真机视觉核查（脚本仅存 `.main-optimize/shot-r27-r43.mjs`，私有）：桌面顶栏多选 76×24 常态 / 80×24 开启，chrome 无溢出；行控件 134px（普通行）/ 171px（有差异行），行右边缘留 9px；手机 390 下 chrome 溢出仅 1px。

## 下一步待做（接手重点）
### A. 等用户实机反馈后的微调（不改判据，只调数值/文案）
1. 若手机顶栏需要横滑才能看到「遇重」，可考虑把「遇重」收进 `···` 菜单或缩成图标；先等用户真机结论，不要提前动。
2. 行内三个图标若在窄栏里触摸误触，可考虑复制/删除改长按浮出（属交互变更，要先问用户）。

### B. AI 辅助缝合后续可选优化（沿用上一版 C 段，不改冻结契约）
1. 优化档把勾选条目正文截到 2600 字/条、最多 8 条；长条目被截断时改为「摘要骨架 + 按需分批」。
2. 冲突审查一次最多 14 条 × 1800 字；条目极多时加「按分组分批审查」入口。
3. 手机若希望隐藏目标栏只留 API/JSON，可加窄屏折叠开关。

## 工程红线与测试命令（在 `.codex-release-235389` 执行）
- R41 懒加载集合不可新增首开文件（`tests/stitch-feedback.browser.mjs:62`）；`styles/90-stitch-dedup.css` 禁写 `monospace`（`tests/stitch-dedup.test.mjs:834`）；所有输入/多行框必须带 `spellcheck="false"`（`tests/core-organize.test.mjs:1449`）；面板源码里 `.focus()` 必须带 `isDesktopAutoFocusAllowed()` 或 `vw > 680 && !coarse` 守卫；`NEXT.md` 与源码均须保持零第三方脚本/预设/作者真名。
- 改冻结契约的唯一合法流程：用户明确同意 → 同时改 `AGENTS.md` §0 与 `docs/用户需求-冻结-v1.md`（并写「变更记录」）→ 再改测试断言 → `tests/agents-contract.test.mjs` 必须绿。
- `.main-optimize/` 绝不 `git add`；发版同步 4 处版本号（下一版 `2.35.421`）。
- 回归命令（串行执行）：
  - `node --test --test-concurrency=1 tests/*.test.mjs`
  - `$env:WBO_TEST_PLUGIN_ROOT="$PWD"; $env:WBO_E2E_SUITE="$PWD\.main-optimize"` 下串行运行 `node --test --test-concurrency=1 tests/stitch-feedback.browser.mjs`、`tests/action-layout.browser.mjs`、`tests/batch-c-workbench.browser.mjs`、`$env:WBO_CONTRAST_QUICK="1"; node --test --test-concurrency=1 tests/workbench-contrast.browser.mjs`、`node .main-optimize/release-audit.mjs`。
