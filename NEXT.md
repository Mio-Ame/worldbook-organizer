# NEXT · Worldbook Organizer

## 当前已推 dev 状态（2026-12-09 v2.35.418）
- 工作树：`F:\MyAiProject\01-酒馆-ST\插件与工具\worldbook-organizer\.codex-release-235389`（分支 `codex/mobile-group-sticky-2.35.393`，已推 `origin/dev`，严禁私推 `main` 或触碰用户本地 ST/TT 目录）。
- `v2.35.418` 已完成并过测（444 项单测 + `stitch-feedback` 5/5 + `batch-c-workbench` 3/3 + `workbench-contrast` + `release-audit`）：
  1. 跨目标零 API 兼容弹窗（`src/core/stitch.js`、`src/stitch-draft.js`、`src/panel-stitch.js`）：检测未被引用的外层 `setvar/addvar` 规则外壳（一键剥离为直出正文）及预设→预设缺失的 `extensions.regex_scripts` 美化/格式正则（同弹窗勾选随草稿原子合并，可一键撤回）。
  2. 思维链结构检测升级（`src/core/stitch-ai.js`）：支持 XML `<step title="...">`、编号 `# [StepN:...]`、无编号/无空格 `## Step 角色信息` / `## Step文风确认:`、变量装配模板（`getvar` 读取 `setvar` 槽位）、`Phase` 与边界分段，并过滤底部锁思维链/预填充干扰条；本地体检新增零 API「思维链关联度」统计（变量注入 / 正文提及 / 未点名）。
  3. AI 提示词安全与短码（`src/core/stitch-ai.js`、`src/panel-stitch-ai.js`）：4 个 AI 提示词加入防注入边界与 `E1/G1` 双向短码映射；`AI 辅助缝合` 来源选择器改为分组折叠列表 + 组级全选/取消 + 搜索筛选（无 120 条截断）。
- 真实手机 / TauriTavern 实机验收待用户在 `dev` 上自测。

## 下一步待做（接手重点）

### A. AI 辅助缝合（无需改冻结契约，可直接做）
1. **修复桌面端自定义 API 配置框高度异常撑大 & 弹窗过宽**：
   - **根因已定位**：`styles/90-stitch-dedup.css:4946-4957` 中 `.wbo-stai-select { flex: 1 1 140px; }` 被放进纵向 `flex-direction: column` 的 `.wbo-stai-cfg-form` 内，导致 `<select data-stai-cfg-select>` 的 `flex-basis: 140px` 变成高度。修复：限定 `flex: 1 1 140px` 仅用于 `.wbo-stai-api-row` 等横向排布；锁死 `.wbo-stai-cfg-form select` 高度为 `32px`。
   - **桌面收窄与双列**：`src/panel-stitch-ai.js` 移除 `createSubModal` 的 `wide: true`（保留 `pinnedLayout: true`），`styles/90-stitch-dedup.css:4736` 将 `.wbo-stitch-ai-modal` 桌面默认宽由 `820px` 收紧为 `min(640px, 92vw)`，`.wbo-stai-cfg-form` 在桌面（`>=560px`）改为紧凑双列网格。
2. **API 选择与配置移入顶栏，不再在每个 Tab 重复占卡片**（`src/panel-stitch-ai.js` + `styles/90-stitch-dedup.css`）：
   - 移除 `.wbo-stai-scroll` 顶部的 `.wbo-stai-card.is-config`，并入 `.wbo-stai-nav-bar` 紧凑单行顶栏：左侧目标栏切换（左/上 vs 右/下），右侧 `API · 当前模型 ▾`（点击展开配置抽屉，默认收起）与 `JSON` 按钮。
3. **「AI 写条目」扩展为「AI 写 / 改条目」+ 7 类通用条目类型**（`src/core/stitch-ai.js` + `src/panel-stitch-ai.js`）：
   - 增加「新建条目 / 优化旧条目」两档切换；选「优化旧条目」时复用分组折叠清单勾选已有目标条目，提供快捷方向胶囊（如 `精简字数 / 去绝对化禁令 / 防人设误伤 / 查重合并 / 贴合目标语体`）与 `关旧开新` 选项。
   - 条目类型扩展为 7 个通用类别（只提炼通用规则，不写死个人文风偏好，可再参考 `F:\MyAiProject\01-酒馆-ST\预设\AGENTS.md`）：`核心规则` / `思维链节点` / `文风与语体` / `剧情与互动` / `功能组件` / `世界书设定` / `自由/自定义`。
4. **「体检排错」新增「AI 查重与冲突审查」**（`src/core/stitch-ai.js` + `src/panel-stitch-ai.js`）：
   - 即使本地语法/变量 0 报错也可触发。严格按目标当前「实际生效条目」过滤（尊重预设分组总闸 + `prompt_order` + 世界书开关），走 `E1/G1` 短码 + 防注入约束交给 AI 排查跨条指令冲突、重复冗余与功能重叠，返回可勾选应用到草稿的建议。
5. **优化「适配要求 / 补充说明」输入框**（`src/panel-stitch-ai.js` + `styles/90-stitch-dedup.css`）：
   - 由单行 `<input data-stai-note>` 改为 2 行紧凑 `<textarea rows="2" spellcheck="false">`（`min-height: 54px; max-height: 112px; font-size: 11.5px;`，placeholder 字号 `11px`），避免字多截断且不无脑拉高；上方提供 3~4 个随 Tab 变化的示例胶囊，点击即可填入。

### B. 需先等用户拍板冻结契约（`AGENTS.md` §0 + `docs/用户需求-冻结-v1.md`）后再动笔
1. **R27（缝合页「多选」位置）**：用户建议左右两栏「多选」合并为顶栏 1 个按钮，点一次两侧同时进出多选（左右底栏操作与跨栏拖拽仍各自独立）。若确认，须先同步改 `AGENTS.md` §0 R27、`docs/用户需求-冻结-v1.md` 及 `tests/stitch-dedup.test.mjs:820` 等断言。
2. **R43（「仅本侧」徽章替换为复制/删除图标）**：用户反馈列表行上的「仅本侧」徽章无意义，要求改为复制与删除图标按钮。动手前先确认方案（推荐方案 A：仅 `有差异` 行保留对比微标签并附复制/删除图标，其余行直接放快捷复制/删除图标；顶部 `仅本侧 N / 有差异 N / 相同 N` 筛选胶囊保留）。

## 工程红线与测试命令（在 `.codex-release-235389` 执行）
- R41 懒加载集合不可新增首开文件（`tests/stitch-feedback.browser.mjs:62`）；`styles/90-stitch-dedup.css` 禁写 `monospace`（`tests/stitch-dedup.test.mjs:834`）；所有输入/多行框必须带 `spellcheck="false"`（`tests/core-organize.test.mjs:1449`）；`NEXT.md` 与源码均须保持零第三方脚本/预设/作者真名。
- `.main-optimize/` 绝不 `git add`；发版同步 4 处版本号（下一版 `2.35.419`）。
- 回归命令（串行执行）：
  - `node --test tests/*.test.mjs`
  - `$env:WBO_TEST_PLUGIN_ROOT="$PWD"; $env:WBO_E2E_SUITE="$PWD\.main-optimize"` 下串行运行 `node --test --test-concurrency=1 tests/stitch-feedback.browser.mjs`、`tests/batch-c-workbench.browser.mjs`、`$env:WBO_CONTRAST_QUICK="1"; node --test --test-concurrency=1 tests/workbench-contrast.browser.mjs`、`node .main-optimize/release-audit.mjs`。
