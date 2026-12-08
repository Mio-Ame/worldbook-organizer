# NEXT · Worldbook Organizer

## 当前已推 dev 状态（2026-12-09 v2.35.419）
- 工作树：`F:\MyAiProject\01-酒馆-ST\插件与工具\worldbook-organizer\.codex-release-235389`（分支 `codex/mobile-group-sticky-2.35.393`，已推 `origin/dev`，严禁私推 `main` 或触碰用户本地 ST/TT 目录）。
- `v2.35.419` 已完成并过测（446 项单测 + `stitch-feedback` 5/5 + `batch-c-workbench` 3/3 + `workbench-contrast` + `release-audit`）——本轮为「AI 辅助缝合」五项改造，全部只动 `src/panel-stitch-ai.js`、`src/core/stitch-ai.js`、`styles/90-stitch-dedup.css`、`tests/*`，未改任何冻结契约（`AGENTS.md` §0 R1~R43、`docs/用户需求-冻结-v1.md` 保持原样）：
  1. **桌面弹窗收窄 + 配置框高度根因修复**：移除 `createSubModal` 的 `wide: true`，`.wbo-stitch-ai-modal` 桌面宽度 `820px → min(640px, 92vw)`；根因是 `.wbo-stai-select { flex: 1 1 140px }` 落在 `flex-direction: column` 的 `.wbo-stai-cfg-form` 里、把 `flex-basis` 变成了 select 的高度——现在 `flex: 1 1 140px` 只作用于横向 `.wbo-stai-api-row`，表单内 select 高度锁 `32px`，桌面（≥560px）改紧凑双列（名称 | 模型，Base URL / API Key 整行）。回归断言：`cfgInputHeights ∈ [28,40]`。
  2. **API 选择与配置移入顶栏抽屉**：删除 body 顶部「应用目标」大卡片；顶栏第二行 = 目标栏切换 + `API · 当前模型 ▾` + `JSON`；配置抽屉 `[data-stai-api-drawer]` 默认收起，展开时含「AI 接口」下拉 + 自定义配置卡（仍只有 4 个 input，`spellcheck="false"`）。
  3. **「AI 写条目」升级为「写 / 改」**：新增「新建条目 / 优化旧条目」两档；优化档复用分组折叠清单（搜索 + 组级全选/取消 + 清空 + 计数），加 5 个方向胶囊（精简字数 / 去绝对化禁令 / 防人设误伤 / 查重合并 / 贴合目标语体）与「关旧开新」开关；条目类型从 4 类扩到 7 类通用类别（核心规则 / 思维链节点 / 文风与语体 / 剧情与互动 / 功能组件 / 世界书设定 / 自由·自定义），全部只描述通用结构、不含个人文风偏好。
  4. **体检排错新增「AI 查重与冲突审查」**：本地语法/变量 0 报错也能触发；只把「实际生效条目」（预设分组总闸 + `prompt_order` + 条目开关）送审，走 `E1/G1` 短码 + 防注入边界，排查跨条指令冲突、重复冗余、功能重叠，返回可勾选写入草稿的建议；AI 判定无冲突时 `allowEmpty` 解析为空 actions，状态条显示 summary 而不是报错。
  5. **「适配要求 / 补充说明」改为紧凑多行框**：`[data-stai-note]` 由单行 `input` 变 `rows="2"` 的 `<textarea>`（`min-height: 54px` / `max-height: 112px` / `font-size: 11.5px`，placeholder 11px），上方按 Tab 变 3~4 个示例胶囊（点击追加，不抢焦点）。
- 真实手机 / TauriTavern 实机验收待用户在 `dev` 上自测。

## 下一步待做（接手重点）

### B. 需先等用户拍板冻结契约（`AGENTS.md` §0 + `docs/用户需求-冻结-v1.md`）后再动笔
1. **R27（缝合页「多选」位置）**：用户建议左右两栏「多选」合并为顶栏 1 个按钮，点一次两侧同时进出多选（左右底栏操作与跨栏拖拽仍各自独立）。若确认，须先同步改 `AGENTS.md` §0 R27、`docs/用户需求-冻结-v1.md` 及 `tests/stitch-dedup.test.mjs:820` 等断言。
2. **R43（「仅本侧」徽章替换为复制/删除图标）**：用户反馈列表行上的「仅本侧」徽章无意义，要求改为复制与删除图标按钮。动手前先确认方案（推荐方案 A：仅 `有差异` 行保留对比微标签并附复制/删除图标，其余行直接放快捷复制/删除图标；顶部 `仅本侧 N / 有差异 N / 相同 N` 筛选胶囊保留）。

### C. AI 辅助缝合后续可选优化（不改冻结契约，可直接做）
1. 优化档目前把勾选条目正文截到 2600 字/条、最多 8 条；若用户遇到长条目被截断，可改成「先发摘要骨架 + 按需分批」。
2. 手机顶栏目标栏名称过长时只省略（已带 `title` 全文）；若用户希望手机上隐藏目标栏只留 API/JSON，可加一个窄屏折叠开关。
3. 冲突审查一次最多 14 条 × 1800 字；条目极多时可加「按分组分批审查」入口。

## 工程红线与测试命令（在 `.codex-release-235389` 执行）
- R41 懒加载集合不可新增首开文件（`tests/stitch-feedback.browser.mjs:62`）；`styles/90-stitch-dedup.css` 禁写 `monospace`（`tests/stitch-dedup.test.mjs:834`）；所有输入/多行框必须带 `spellcheck="false"`（`tests/core-organize.test.mjs:1449`）；面板源码里 `.focus()` 必须带 `isDesktopAutoFocusAllowed()` 或 `vw > 680 && !coarse` 守卫（同文件的静态守卫用例，不要给手机弹键盘）；`NEXT.md` 与源码均须保持零第三方脚本/预设/作者真名。
- `.main-optimize/` 绝不 `git add`；发版同步 4 处版本号（下一版 `2.35.420`）。
- 回归命令（串行执行）：
  - `node --test --test-concurrency=1 tests/*.test.mjs`
  - `$env:WBO_TEST_PLUGIN_ROOT="$PWD"; $env:WBO_E2E_SUITE="$PWD\.main-optimize"` 下串行运行 `node --test --test-concurrency=1 tests/stitch-feedback.browser.mjs`、`tests/batch-c-workbench.browser.mjs`、`$env:WBO_CONTRAST_QUICK="1"; node --test --test-concurrency=1 tests/workbench-contrast.browser.mjs`、`node .main-optimize/release-audit.mjs`。
