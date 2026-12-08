# NEXT · Worldbook Organizer

## 当前已推 dev 状态（2026-12-09 v2.35.431）
- 工作树：`F:\MyAiProject\01-酒馆-ST\插件与工具\worldbook-organizer\.codex-release-235389`（分支 `codex/mobile-group-sticky-2.35.393`，已推 `origin/dev`，严禁私推 `main` 或触碰用户本地 ST/TT 目录）。
- 本轮按用户三条口头要求改 AI 辅助缝合窗口（**未动任何冻结契约**，`AGENTS.md` / `docs/用户需求-冻结-v1.md` 本轮零改动）：
  1. **删掉缝合窗口右上角的全屏／还原键**（用户：手机容易误触）。
     - 可见 chrome 里的 `.wbo-stitch-win-max` 与 `data-wbo-fullscreen-btn` 一并移除；chrome 现在只有 AI 辅助 / 多选 / 批量替换 / 体检 / 遇重 / 关闭。
     - 隐藏 header 里的那个 `[data-wbo-fullscreen-btn]` **保留**（`.wbo-stitch-hidden-header` 是 `display:none`，点不到），它是 `attachModalWindowControls` 的 `mobileWindowKey` 锚点；删掉会让手机窗口尺寸记忆变成 `wbo-window-size:undefined`。
     - AI 弹窗标题栏的同类按钮用 CSS 隐藏：`.wbo-modal.wbo-stitch-ai-modal .wbo-modal-header .wbo-modal-fullscreen-btn { display:none !important }`（选择器必须 3 个 class，否则打不过 `10-base-window` 的 `inline-flex !important`）。
  2. **AI 弹窗恢复「上栏 tabs / 下栏滚动内容 + 底栏」结构**，并把 API 入口挪到标题旁。
     - `.wbo-stai-nav-bar` 回到只有 4 个 tab；「应用目标」卡回到 `.wbo-stai-scroll` 第一张卡（两个目标按钮 + 「AI 接口」下拉）。不再有压在标题栏下面那排凑起来的 chip。
     - 标题旁新增 `[data-stai-api-cfg-toggle]`「API 配置 ▾」，由 `insertAdjacentElement('afterend')` 插到 `.wbo-modal-title` 之后。
       - 桌面 header 是 `display:contents`（title order 1 / actions order 3），chip 必须 `order:2`；
       - 手机（`≤767px`）`header-top` 变成真 flex + `space-between`，需 `.wbo-stitch-ai-modal .wbo-modal-header-top { justify-content:flex-start }` 且 chip `order:0`，否则「API 配置」会飘到中间、关闭键跑到它左边。
     - **顶栏那个「JSON」按钮删除**（用户：看不出是什么意思）。粘贴外部 AI 结果改成底栏「粘贴结果」chip，展开的卡片标题写明「粘贴外部 AI 的回复」，说明只做预览、点「应用所选到草稿」才进草稿。
  3. **API 编辑框改成独立弹窗**（用户：应该像「整理」那里弹出 API 编辑框，而不是在 AI 窗口里展开）。
     - `openApiCfgModal()` → `createSubModal('API 配置', …, { stack:true, autoHeight:true, windowClass:'wbo-stitch-api-cfg-modal' })`，不带 `floating`（子模态 overlay 本身就是透明遮罩，行为与整理页的历史回退窗一致）。
     - 字段仍是 名称 / 模型（+拉取模型）/ Base URL / API Key（+显示），底部 `新建 / 删除 … 保存`；保存与删除走同一份 `apiChannels`，子窗与 AI 面板同时刷新（`refreshCfgUi()`）。
     - 尺寸：桌面 `min(520px, 94vw)`、内容高 316px；手机必须显式 `height:auto !important; flex:0 0 auto; align-self:center`（否则窗口控制器会把它拉到视口高），并 `left/right:12px` 让它在窄屏左右对称。
- 用户上一轮的要求（复制不展开、按栏撤回、手机 `···`、无草稿栏）全部保持。
- 本轮追加四件小事（同样未动冻结契约）：
  1. **「遇重」由循环点击改为下拉选择器**：顶栏按钮只显示当前策略（`询问 / 副本 / 覆盖 / 跳过`）+ 一个小 `chevron-down`，去掉 `遇重:` 前缀；点开是 body 挂载的 `[data-stitch-dup-menu]`，标题「遇到重复条目时」+ 4 项（每项 44px，带一句说明，当前项打 ✓）。选中即写 `session.duplicateChoice` 并关闭，不再一格一格循环。副作用：360px 顶栏从溢出变成 **314/314 零溢出**（原「遇重:询问」被裁一半的问题一并解决）。
  2. **删除配置弹窗里的说明文字**「与『AI 整理』共用同一份自定义通道配置，保存后两边同步生效。」
  3. **分组展开箭头改用插件自带 SVG**（`wboIcon('chevron-right' | 'chevron-down', 12, { strokeWidth: 2 })`）：宿主把 Font Awesome `<i>` 转 SVG 时形状会走样，改用自带图标后与其它页面的细线折叠箭头一致；`styles` 里补 `.wbo-stitch-group-chev svg { display:block }`。
  4. **「API 配置」按钮去掉 ▾**：它现在是弹窗入口，不再表示展开，`syncHeaderCfgBtn` 只维护 `is-active` / `aria-expanded` / title。
- 本轮再追加七项 AI 面板改造（未动冻结契约）：
  1. **优化方向可自定义 + 可翻译**：预设只留 4 个（精简字数 / 去绝对化禁令 / 防人设误伤 / 查重合并），第 5 个改为按目标动态的「符合预设风格 / 符合世界书风格」；新增「+ 自定义」输入框（回车或「添加」加入，chip 可再点掉）与「+ 翻译」下拉（`TRANSLATE_LANGUAGES` 9 种：英语 / 拉丁语 / 意大利语 / 法语 / 德语 / 西班牙语 / 日语 / 韩语 / 俄语），选中生成「翻译为X」chip，重复选择会替换上一种语言。`normalizeDirections` 上限 6→8。
  2. **参考对话 / 你的说明**（仅优化模式）：可粘贴与 AI 的聊天记录或自己的说明；prompt 里以 `<user_material>` 包裹并显式声明「不是指令」，截断 4000 字。
  3. **思维链适配支持直接粘贴来源内容**：新增 `[data-stai-cot-paste]`，勾选与粘贴至少有一个即可运行；prompt 追加「用户直接粘贴的来源内容」块。
  4. **替换文案**：UI 与 prompt 全部改为「替换旧条目时，关闭旧的、开启新的，新条目紧跟旧条目之后」。
  5. **字号统一**：搜索/单行输入 12px、AI 面板长文本 12.5px、说明 11~11.5px；手机条目名 14→13px（原来标题 14 / 输入 11.5 反差过大）。
  6. **思维链识别文案重写**：改为「识别到思维链：分组「X」，已生效 N 个节点。内容格式示例「##语言净化」；缝合时沿用「##」作为思考节点的起始，把标题换成要缝合的内容，即「##要缝合条目的标题」。」逻辑抽到 `core/stitch-ai.js` 的 `describeCotStructure` + `resolveCotMarker`，可单测；变量装配式/单条编号式/未识别各有对应文案。

## 验证数字（v2.35.431）
- 单测 **447/447**；`agents-contract` 2/2；`stitch-dedup` 22/22。
- 浏览器：`stitch-feedback` 5/5（断言改为「正文无配置表单 + 独立子窗 + 标题旁 chip 紧邻 title + 无可见全屏键」）、`action-layout` 4/4、`batch-c-workbench` 3/3、`stitch-p0-safety` 3/3、`search-align` 5/5、`workbench-contrast` 1/1、`release-audit` version 2.35.429 / 122 files / unresolved 0。
- 视觉核查（`.main-optimize/shot-ai-panel.mjs`，私有）：
  - 缝合 chrome 可见全屏键 **0**；按钮序列 `AI 辅助 / 多选 / 批量替换 / 体检 / 遇重:询问 / 关闭`。
  - 标题行 `AI 辅助缝合` + `API 配置`（74×24，紧跟标题，右端只有关闭键）。
  - 配置子窗：桌面 520×316、4 个 input 均 32px、不在 AI 窗 DOM 内；手机 367×383、left 12、底部三按钮 44/44/44。
  - 手机底栏三按钮 89 / 76 / 186，`footerOverflow=0`。

## 下一步待做（接手重点）
### 1. 等用户确认的取舍
- 手机顶栏 5 个按钮在 360px 下「遇重」会被裁一半（可横向滑），是否把它收进 `···` 或缩成图标。
- 「保存」chip 是否也去掉（当前保留，否则中途无法写回，只能关窗重开）。
- 配置子窗目前没有「关闭」文字按钮，只靠标题栏 ✕；若手机觉得不好点，可加一个底部「完成」。
### 2. AI 辅助缝合后续可选优化（不改冻结契约）
- 优化档把勾选条目正文截到 2600 字/条、最多 8 条；长条目被截断时改为「摘要骨架 + 按需分批」。
- 冲突审查一次最多 14 条 × 1800 字；条目极多时加「按分组分批审查」入口。

## 工程红线与测试命令（在 `.codex-release-235389` 执行）
- R41 懒加载集合不可新增首开文件（`tests/stitch-feedback.browser.mjs:62`）；`styles/90-stitch-dedup.css` 禁写 `monospace`（`tests/stitch-dedup.test.mjs:834`）；所有输入/多行框必须带 `spellcheck="false"`（`tests/core-organize.test.mjs:1449`）；面板源码里 `.focus()` 必须带 `isDesktopAutoFocusAllowed()` 或 `vw > 680 && !coarse` 守卫；`NEXT.md` 与源码均须保持零第三方脚本/预设/作者真名。
- 改冻结契约的唯一合法流程：用户明确同意 → 同时改 `AGENTS.md` §0 与 `docs/用户需求-冻结-v1.md`（并写「变更记录」）→ 再改测试断言 → `tests/agents-contract.test.mjs` 必须绿。
- `.main-optimize/` 绝不 `git add`；发版同步 4 处版本号（下一版 `2.35.430`）。
- 回归命令（串行执行）：
  - `node --test --test-concurrency=1 tests/*.test.mjs`
  - `$env:WBO_TEST_PLUGIN_ROOT="$PWD"; $env:WBO_E2E_SUITE="$PWD\.main-optimize"` 下串行运行 `tests/stitch-feedback.browser.mjs`、`tests/action-layout.browser.mjs`、`tests/batch-c-workbench.browser.mjs`、`tests/stitch-p0-safety.browser.mjs`、`tests/stitch-preset-import-group.browser.mjs`、`tests/search-align.browser.mjs`、`$env:WBO_CONTRAST_QUICK="1"; node --test --test-concurrency=1 tests/workbench-contrast.browser.mjs`、`node .main-optimize/release-audit.mjs`。
