# 项目记忆：已知回归点与硬性约束（Worldbook Organizer）

本文件记录**已经被真实用户日志验证过**的坑，凡是再动相关代码，先读这里。新增一条的格式：
「现象 → 根因（宿主/浏览器机制）→ 必须遵守的做法 → 回归验证点」。

---

## 0. 用户需求权威清单（**READ FIRST**，2026-12-01 定；与下文冲突时以本节为准）

> ### 不可变契约（2026-12-01 用户亲自冻结）
> 本节 R1~R12 是用户反复确认过、并被多次强调的需求。**任何窗口、任何模型、任何上下文重置，都不得改变它的含义、不得删条、不得"顺手统一"。**
> - **只有用户本人明确同意才能改**。改之前必须先在对话里说明"要改哪一条 · 改成什么 · 为什么"，得到肯定答复后才能动笔；
> - 任何人（A / B / 新窗口 / 新模型 / 子代理）都**不许**以"优化""重构""补丁"为理由调整这里的判据；
> - 任何改动必须**同时**更新 `docs/用户需求-冻结-v1.md`；`tests/agents-contract.test.mjs` 会在两者不一致时让测试变红。**禁止先改测试再改需求**；
> - 换窗口时**不需要用户重述需求**：新窗口读本节即可（`协作/README.md` 开工第 0 步）；
> - 用户已经为这些需求的重复陈述付出过代价，**再让用户重述一次就是事故**。

> 用户原话：「我的需求到底需要强调多少遍？」
> 因此本节是**唯一的需求正本**。规则：
> 1. 动任何下拉/高度/徽章代码前，**先逐条读本节**；
> 2. 每一条都带**可测判据**，验收必须报数字，不许说"应该好了"；
> 3. 与本节冲突的旧条目（尤其 §28.1 / §31 / §35 U3 / §44 的 fit 适用范围）**一律以本节为准**，不得再据旧条目改代码；
> 4. 用户每次提出新要求，**由 A 当场写进本节**（编号 Rxx + 判据），B 只实现、不改本节；
> 5. 本节条目被推翻时**不要删**，标 `作废（日期/原因）`，避免下次又按旧条目做回去。

### R1 行数（高度）——唯一的四态
- **手机默认 6 行、桌面默认 8 行**（平板按桌面），设置文案 / 示例数字 / 诊断 `resolved` 三处必须同步。**（本行的默认行数已作废：2026-12-01 用户裁决改为手机 7 行 + 余量，桌面 8 行 + 余量，以 **R16** 为准；此处保留原文仅作历史）**
- 四态：①「全部」无展开 = **严格 `rowH × N + 3`**（禁止内容适配）；②「全部」有展开组 = `min((barsAbove+1)×rowH + min(书数,7)×bookRowH + 8, CAP)`；③ 单组胶囊 / 收起 = `min(rowH × N, contentH + 2)`（N 是上限，不是下限）；④ 搜索 = 同 ③。
  - **作废（2026-12-01 用户裁决）**：②「展开加高」作废（点一次大一点就是它）；①的 `+3` 被 **R16** 的"前 N 行真实高度和 + 余量"取代；③④不变。**收起仍变矮**（本条上一行保留）。以 R16 为准。
- **点击折叠必须立刻变矮；收起绝不滚动**；展开被 CAP 截断才允许"把该组标题贴顶"。
- 判据：手机上「全部」= 6 行；桌面 = 8 行；`px ≈ 实测 clientHeight`（≤2px 差）。
- **补充（2026-12-01 用户复报「已收藏只显示三行、全局只显示四行」）**：任何视图 **`px` 不得小于 `contentH`** —— `px = min(CAP, max(公式值, contentH + 2))`。公式只是估算，**内容才是真值**；真机 `px=138 / contentH=172` 就是内容被截断、要手动滚的现场。

### R2 高度必须等于实际高度
- 写完高度**回读** `clientHeight` 作为 `pxEffective`；`|px − pxEffective| > 2` 必须记 `clampedByContainer` 并把容器高写进诊断。
- 列表容器不许被父 flex 压扁（`flex:0 0 auto` 或显式 `height`）。
- 判据：真机诊断里 `px / pxEffective / containerH / clampedByContainer` 四个值互相自洽。

### R3 顶部分组胶囊条（组切换）必须在**每一个**世界书下拉里出现
- 覆盖：编辑器下拉、主全局框、第三方克隆、第三方自建 div 下拉（其结构见 §46.2）。
- 判据：每个下拉打开后 `pills ≥ 2`、点组只显示该组；第三方框里 bar + 首个标题**完整可见**（不许只露一条）。
- **补充（2026-12-01 用户复报）**：第三方框里 **分组标题必须可折叠**（点标题收起/展开该组行）；「全部」胶囊也必须存在并能切回。胶囊条**不许被搜索框压扁**（真机只剩一条缝 + 横向滚动条 = bug）。
- **补充二（2026-12-01 用户第三次强调，同一句话说了两遍）**：**不许"看起来像全文字"**——分组标题必须是**看得见的折叠控件**：
  - 标题上要有**可见的展开/折叠图标**（`▸/▾` 或用 CSS `::before`/`::after` 画），折叠态与展开态图标必须不同；**纯文字标题判未过**；
  - 标题必须带 `role`/`title`/`aria-expanded`，且折叠态有 `is-collapsed` class（与主全局框同款，属性名不许自创第二套）；
  - 胶囊条里每个胶囊**可点**（点组只显示该组、「全部」回到全量），并有 hover/active 态。普通编辑器下拉的胶囊带计数，全局下拉的胶囊按补充五。
    - **作废（2026-12-03 用户确认，仅胶囊内计数）**：普通编辑器下拉的胶囊带计数，以补充六为准；其余交互判据继续适用。
  - 判据：`head` 的 `getComputedStyle(el,'::before').content` 非 `none`/空 或存在 `.wbo-chevron` 子节点；点一次 `aria-expanded` 翻转且该组行隐藏，再点恢复；第三方框与主框的 `pills`/`heads` 序列化逐项相等。
- **补充三（2026-12-01 用户确认，分组胶囊工具栏）**：
  - **右侧「展开查看所有分组」按钮**：普通与全局世界书下拉（含第三方框）共用一个 Diff 同款按钮（`button.wbo-pill-expand-btn`），只展开或收回胶囊栏。组标题的 `aria-expanded`、各组书行的可见性及折叠记忆保持不变。
  - **横向滚动**：胶囊条 `overflow-x: auto`（可见滚动条或可拖动），当 `scrollWidth > clientWidth` 时必须能滚到最右；**"滚不动"= bug**；不许为了塞下而把胶囊压成一条缝（见 R3 补充）；
  - 判据：胶囊单行溢出时且尚未展开，只有一个可见的 `button.wbo-pill-expand-btn`；点击一次展开胶囊栏，再点恢复单行，两次均不改变分组和书行的状态。单行溢出时 `getComputedStyle(bar).overflowX` ∈ {auto, scroll}，且 `bar.scrollLeft` 可到 `scrollWidth - clientWidth`（±2px）。当胶囊栏包含独立滚动轨，上述滚动判据在实际胶囊滚动轨测量。第三方框与主框这两项存在性与行为相等。
  - **作废（2026-12-01 用户裁决）**：原「展开全部分组」按钮一键展开所有分组书行、点击后各组 `aria-expanded='true'` 的行为与判据。
- **补充四（2026-12-01 用户实测：第三方脚本开「原版世界书优化」「世界书新布局」后，**原生框**的分组箭头点了没反应、图标变成普通三角形）**：
  - 机制：我们的折叠控件**没有自持身份**——点击靠 `e.target.closest('[data-mp-toggle]')` / `closest('.wbo-dd-group-head')`，当前置增强脚本重建/包裹了结果行，这两个选择器命不中，于是"点了没反应"；对方渲染自己的 `▸/▶` 三角形，就把我们的折叠图标顶掉了。**这不是对方"故意禁用"，是我们依赖了会被重建的节点。**
  - **必须**：
    1. **控件自持**：折叠控件必须是我们自己的元素（`button[data-mp-toggle]` 或带 `data-wbo-dd-group` 的头），每次 sync 校验"标记还在 + 仍是我们的子节点"，被替换就**幂等重建**并重挂图标；
    2. **点击用捕获阶段 + 多重兜底**：`document` 捕获阶段监听，命中顺序 `closest('[data-mp-toggle]')` → `closest('.wbo-dd-group-head')` → `closest('li.select2-results__group')` + 文本匹配已知组名 → 命中即折叠；三级全不中但点到了疑似标题要记 `foldMiss`（诊断可查）；
    3. **图标自持**：折叠图标由我们渲染（`::before` content 或 `.wbo-chevron` 子节点）；检测到对方三角形（head 内出现 `▲▼▸▶◀▾` 文本节点或 border 三角）→ **隐藏对方三角形并挂上我们的图标**；
    4. **不认对方的类名/前缀**：只按语义片段与结构定位（role / aria-expanded / data-* / 结构位置），这是 R10 的延伸。
  - 判据：在对方两个开关**同时开启**时，① 点分组标题 → 该组行 `getClientRects().length === 0`，再点恢复；② `headIconSource === 'ours'`（诊断字段）；③ `foldMiss` 计数为 0；④ 主框与第三方框都成立。
- **补充五（2026-12-01 用户确认，全局下拉的分组名称与计数）**：
  - 主全局与第二全局下拉的胶囊**只显示组名**，包括「全部」。胶囊内可见的彩色圆点与计数元素均为零，边界延续主题的细线，能辨认相邻胶囊和选中态。
  - **计数显示在列表的分组标题旁，同一行**。在「全部」视图中，每个列表分组标题显示该组数量；**点进具体分组后，当前组标题旁仍显示该组数量**。已收藏与已全局按 R7 的书行计数口径，正差集说明仍只在标题旁出现一次。
  - 判据：主全局与第二全局逐项核对胶囊可见组名、彩色圆点数=0、可见数量元素数=0。切换「全部」与任一具体分组时，对同一组分别采标题文字、标题旁数字与对应书行数，验证数字与该视图实际归在该标题下的书行数一致。胶囊和组标题的交互按 R3 既有判据验收。
  - **作废（2026-12-01 用户裁决，仅全局下拉）**：原「每个胶囊并带计数」的显示要求。

- **补充六（2026-12-03 用户确认，普通与共用选书下拉）**：
  - 普通编辑器和插件接管的共用选书下拉，分组胶囊**只显示名称**，含「全部」与「已收藏」。胶囊计数不渲染且无残留占位，收藏星标和分组可点击、可识别的边界及选中态照旧。
  - 数量保留在列表分组标题旁。切换「全部」与具体分组时，标题所示计数等于该标题归组的书行数。已收藏与已全局也沿用 R7 的计数和差集说明口径。两路全局按补充五验收。
  - 判据：打开普通手机、桌面普通以及角色主书、附加书、移动、复制等共用下拉逐个核对，胶囊计数节点数量和占位均为 0。各入口在「全部」和具体分组的列表标题旁显示实际归组书数，选中态、横滑、折叠与滚动记忆通过原 R3/R7/R9/R13 判据。

### R4 两块行文本左对齐
- 「已全局」块与「已收藏」块的第一行标题 `title.left` 相差 ≤1px；判据用 `rowGeometry`，不许用 padding 相等代替。

### R5 顶部两块（当前角色 / 已全局）永远可见
- 折叠任何组后，顶部两块不得被顶出视野；收起**绝不滚动**。

### R6 徽章与星标：星标要小，书名优先
- 星标：手机 20px / 桌面 18px（去描边底色）；徽章：10px、`max-width 5.5em` 可省略。所有世界书下拉**一行最多 2 个文字徽章**，优先保留「当前编辑」「已全局」，多余徽章隐藏，`+N` 徽章可见数为 0。星标继续靠右。
- **作废（2026-12-02 用户确认）**：超出两枚文字徽章时折叠成 `+N`（带 title）。
- 标题盒模型优先：`row-text flex:1 1 auto; min-width:0`，`actions max-width:45%`；手机普通分组行允许两行，顶部 bare 块保持单行。
- 判据：一行同时带徽章+星标+14 字书名 → 书名不省略/不换行。
- **补充（2026-12-01 用户复报"角色名+世界书两行被塞进一行高度，上下都被截断"）**：两行模式下行的 `min-height` **必须容纳两行文本**（`2 × line-height × font-size + padding`，实测 ≥36px，并与 `bookRowH` 一致），`-webkit-line-clamp:2` 保留；**禁止**用固定 `height` 覆盖内容高度。判据：`scrollHeight ≤ clientHeight + 1` 且 `clientHeight ≥ 2 × lineH`。

- **补充（2026-12-04 水墨主题真机反馈）**：收藏星标落在同一主题背景图的深色局部时仍应辨认。保留空星和实星的区别、现有按钮尺寸与透明底，允许跟随主题的细字形辅助。判据用浅底正文、深色星标区的同一截图核对像素与可点击状态。

### R7 已收藏 / 全局块
- 头计数 = 实际渲染行数；差集提示 `N 本已全局，位于全局分组` **只在标题栏出现一次**；body 为空时渲染中性提示，**不许空 body**。
- 进入某胶囊只强制展开**该胶囊**，其它块按保存状态；「全部」与单组的折叠互不影响（两个键）。
- **补充（2026-12-01 用户复报"在全局胶囊里展开全局块，切到剧情/文风也默认展开"）**：**全局块的展开状态必须按视图隔离**——「全部」一份、每个普通分组胶囊各一份、已收藏/全局胶囊各一份；在任一处展开只影响该处，**其它视图默认折叠**，除非用户在那个视图里自己展开过（键形如 `dropdownCollapsedSingle['globals@'+activePill]`）。

### R8 进入胶囊必须能看到该组标题
- 切胶囊 / 展开-折叠后，若 active 组标题不在可视区 → **只对列表做最小滚动**把它露出来（不滚外层；收起仍不滚）。
- 判据：任意胶囊进入后标题 `top ≥ list.top - 1` 且完整可见，无需手动滚。

### R9 普通下拉要记住上次的分组
- 关掉再开、刷新后都停在原分组；判据只看"组还在"（`orderedSections`/`customGroups`），**不许**用 optgroup 是否存在否决；落盘 `editorPillGroupId`。

### R10 第三方世界书下拉必须同等对待
- 语义片段定位、只按结构适配；搜索态不分组；幂等重插；关闭清干净；不移动行、不代理点击、不写 settings、不删第三方节点（细节 §46.2）。
- **补充（2026-12-01 用户截图复报「第二个全局框依旧没有收藏按钮」）**：**"同款"包括每一行的控件**，不只是标题/胶囊/空态：
  - 每行必须与主框一致地拥有：**星标（收藏）按钮**、勾选框（若主框有）、按 R6 保留的徽章和 `title` 悬浮原文。
  - `parity` 的第 5 个维度 `controls` 覆盖 `{ pinBtn, checkbox, badges }` 的序列化哈希，与主框逐项相等。
  - 判据：第三方框每行 `querySelector('.wbo-s2-pin-btn')` 非空且 `pinnedCount` 与主框相等；`controls` 哈希相等；两个入口每行的 `+N` 徽章可见数均为 0。
  - **作废（2026-12-02 用户确认）**：主框与第三方框均须有 `+N` 折叠、`controls` 须校验 `plusN`。
- **补充二（2026-12-01 同一截图）**：「收藏按钮离右边框太远」——星标必须**贴近列表可视右缘**：
  - 度量 `actions.gap = listVisibleRight − starRight`，其中 `listVisibleRight = listRect.right − (listEl.offsetWidth − listEl.clientWidth)`（要扣掉滚动条宽度）；
  - 手机 **≤6px**、桌面 **≤8px**；`max-width:45%` 只约束宽度，**不许**在 actions 上留固定右 padding / 空占位槽来腾位置。

- **补充三（2026-12-04 用户复报）**：第三方自建全局框启用同款分组时，非搜索态首个可见的结果帧应同时显示分组胶囊和标题，避免先出现平铺列表再切换。用延迟挂载的语义夹具逐帧验证，搜索和关闭分组继续由宿主原样处理。

### R11 诊断可用性
- 手机能导出：`env` < 1 KB；`dev` 必带 `dropdownLog` 与下拉结构；每次修复必须让上面这些**数字**出现在诊断里。

### R12 协作红线
- `main` 零悬浮球；不改用户本机安装目录；默认只推 `dev`；第三方脚本名一律脱敏。
- **不写没有证据的修复**：先读真机诊断 / 源码，再改；改了要能指到本节哪一条。

### R13 列表滚动位置必须记住（用户 2026-12-01 反复强调）
- 关掉下拉再打开，列表必须**回到上次下滑的位置**；换胶囊再换回来，也各自记住自己的位置。
- 记忆键 = `滚动 + 视图`（「全部」/ 每个分组胶囊 / 已收藏 / 全局各一份），**不许共用一个全局 scrollTop**。
- 恢复时机：**内容渲染完成之后**再恢复，并按 `scrollHeight - clientHeight` 夹取；**越界只夹取、不许归零**。
- 收起/切换胶囊都不清记忆；只有用户真正删掉该组才丢弃。
- 判据：滚到某组中部 → 关闭 → 重开同一胶囊 → `scrollTop` 与关闭前差 ≤ 2px。

### R14 徽章文字超宽必须**尾部省略**（用户 2026-12-01）
- 现象：徽章「小剧场」「状态栏」被渲染成「剧场与状态」——**中间被裁、两头丢字**；用户原话「一般而言就算显示不全也应该显示为前面的部分，而不是在中间然后左右截断」。
- 规则：徽章宽仍是 `max-width: 5.5em`（R6），超宽时**保留前缀 + 末尾省略号**；**禁止**居中裁剪（`justify-content:center` + `overflow:hidden` 造成的两侧都丢）、禁止从中间截断。
- 判据：徽章必须有 `text-overflow: ellipsis; overflow: hidden; white-space: nowrap; text-align: left`；夹具/真机断言渲染文本**以原文本前缀开头**（`startsWith`）：短名原样显示；超宽显示为「小剧…」这类，**绝不允许**出现「剧场与状态」这种丢了首字的形态。

### R15 全局下拉里的「角色世界书」行必须统一行高（用户 2026-12-01）
- 现象：全局下拉里角色名长（如五字人名）+ 书名也长时，同类行**有的单行、有的两行**，混排很难看。
- 规则：同一个下拉里，角色世界书条目的行高**必须一致**——要么全部单行（超宽尾部省略，见 R14），要么全部两行（`clientHeight ≥ 2 × lineH`，与 R6 补充同口径）；**禁止同组混排**。
- 单行时的省略优先级（**2026-12-01 用户当场更正**）：**先省略书名、保留角色名**；角色名完整可见，放不下的部分从**书名**尾部省略（`小剧…` 这类）。
  - **与 R6 的关系**：R6「书名优先」只适用于**普通分组行 / 顶部分块行**；**角色世界书行以角色名为主**，本条覆盖 R6 在该行型上的适用。R6 原文保留不改。
- 判据：同一下拉内该组所有行 `clientHeight` 极差 ≤1px、`scrollHeight ≤ clientHeight + 1`；单行时断言渲染文本**以角色名开头且角色名完整**（`startsWith(角色名)`），书名后段才允许出现省略号；R4 的 `title.left` 判据不受影响。
- **补充（2026-12-01 用户征询后确认，别再自作聪明省略）**：**两行模式下禁止用省略号截断书名**——用户要靠**后缀**区分同名书（如 `（1）` `（2）` 版本号），尾部省略会让它们看起来一模一样。
  - 两行装得下 → 完整显示，**不省略**；
  - 真的超过两行 → **只允许中间省略**（`前段…尾部`），**尾部必须保留**（≥2 字符，保证 `（1）/（2）` 可辨）；
  - 单行模式（仅限无处可放时）同样**保留尾部**，禁止纯尾部省略；
  - 判据：夹具放 `书名（1）` / `书名（2）` 两本同名书 → 渲染文本必须**可区分**（`textContent` 不同且都含各自的 `（n）`）；超过两行时的省略文本必须匹配 `/…[^…]{1,}$/`（省略号后仍有字符）。

### R16 「全部」视图高度：按**真实行高**累加到 N 行 + 余量，收起变矮、**任何点击都不许把框变大**（2026-12-01 用户两次裁决，取代 R1 ①/②）
- 背景：用户 2026-12-01 两度指出「高度不够时点分组标题居然能拉大高度」；真机 `heightTrail` 显示每点一次标题 px 就 +3（210→213→216 / 77→80→83）。用户裁决：**「默认换成 7 行加一点余量，点标题永不改高度」**；随后裁决**收起要变矮**（「变矮（收到内容高），但永远不许比 7 行高」）。
- 默认行数：**手机 7 行**（原 6，作废）、**桌面 8 行**（平板按桌面）；设置文案 / 示例数字 / 诊断 `resolved` 三处同步。
- **展开某组时**：高度 = **前 N 行的真实行高累加 + 余量（≥6px）**，**不是** `rowH × N`。分组行（32px）与书行（36px）混排必须逐行累加 —— 真机 `rowHeights=[32,32,36,36,36,36,36]` 实际和 **244**，而 `32×7=231`，少 13px 正好是用户看到的「六行半」。
- **收起 / 内容不足时**：`px = min(contentH + 2, N 行 + 余量)`，**立刻变矮**（R1「点击折叠必须立刻变矮」保留）。
- **任何点击都不许把框变大**：点击后 `px ≤ 点击前 px + 2`；上限恒为 `N 行 + 余量`。R1 ②「展开加高」作废（那条就是"点一次大一点"）。
- 单组胶囊 / 搜索：`min(rowH × N, contentH + 2)`，且不得小于"整行可见"所需高度。
- 判据：展开态 `px ≈ 前 N 行真实高度和 + 余量`、`rowsVisible ≥ N`、`listBottom − lastVisibleRowBottom ≥ 0`；收起态 `px = min(contentH+2, N 行+余量)`；诊断必须给 `cap.rowHExact / listBottom / lastVisibleRowBottom / rowHeights`；`heightStable.spread` 只在**同一状态连点**时统计（展开/收起交替不计），且 ≤2px；点击路径**禁止**重新测量容器高。
- **补充（2026-12-01 用户追问"改成两行会不会又引入行高问题"后确认）**：**行高变化必须被真实累加吸收，不许再回到"按行数乘平均行高"**。
  - 书名从「单行 + 尾部省略」改成「两行完整」时，该行会变高（如 36 → 52px）；**这是允许的**，因为 `px = Σ前 N 行真实高度 + 余量` 会自动跟着变，`rowsVisible` 仍是 N 行；
  - **同一状态下 `rowHeights` 必须稳定**：连续 5 次渲染/开合，同一行的 `clientHeight` 极差 **≤1px**（禁止一会儿 36 一会儿 52）；
  - 累加后若超过 `CAP`（`min(58vh,480px)`）或可视空间：`px = min(maxPx, CAP, hostSpace)`，**允许滚动**，仍不许小于"N 整行可见"的下限；
  - 判据：把一本长书名的书写成两行 → `cap.rowHeights` 里该行变大、`maxPx` 变大、`px` 跟着变大、`rowsVisible` 仍 = N、`listBottom − lastVisibleRowBottom ≥ 0`；连续 5 次开合 `rowHeights` 逐项极差 ≤1px。

### R17 插件接管的全部世界书下拉都跟随主题（2026-12-02 用户确认）
- 样式覆盖所有由插件接管的选书下拉，包含普通编辑器、主全局、第二全局与第三方结构入口、小地球的主要知识书和附加知识书、原生条目移动/复制目标书、聊天绑定、人设绑定，以及条目分组选书等插件接管入口。启用跟随时，以各入口所在的真实宿主容器为准，搜索栏、胶囊条、组头和书行的底色、材质与文字跟随当前主题。退出跟随时继续使用已选插件配色。
- 判据：按实际入口逐项采样，纸纹等宿主材质在弹层、胶囊区、分组与展开书行可见，正常文本可读。切换主题后旧图层消失，切回恢复。既有选择、搜索、折叠、滚动和绑定保存行为继续通过。
- 配套主题脚本独立切换日夜或自定义配色时，跟随宿主的下拉也随实际样式切换，即使酒馆所选主题名没有改变。判据：同一个开着的下拉中，脚本切换后底色、前景、纹理及透明度按宿主同步，切回后恢复。核对类名、宿主配色属性、CSS 变量和样式表更新所触发的切换。

- **补充（2026-12-04 用户复报）**：跟随酒馆时，手机普通下拉的搜索、胶囊、分组标题与书名跟随原生编辑选择控件的实际字体，打开期间切换宿主字体应同步，图标保留原图标字形。判据回读对应元素的计算字体并对照原生入口。

### R18 选书弹层在搜索时贴住自己的选择框（2026-12-02 用户复报）
- 小地球主要知识书、附加知识书，以及原生条目移动/复制目标书的弹层都锚定实际触发的选择框。手机聚焦搜索、软键盘弹出或收起、输入改变结果高度时，弹层跟随锚点。下方空间足够时紧贴选择框下边缘展开；下方空间不足时向上贴边或收窄结果区，搜索框保持可见。
- 判据：三路分别记录开框、聚焦、键盘变化、输入、退键盘时的选择框、弹层及可视区坐标。可用空间足够时弹层与触发框的相邻边仅有设计间距；空间不足时记录所选方向与裁切，截图无漂移空档、无错锚到另一个选择框，且选书与确认写回通过。

### R19 插件主面板字体（2026-12-03 用户确认）
- 插件主面板默认跟随酒馆界面字体，并允许用户单独覆盖。覆盖只作用于插件主面板的文字，既有字体大小、行高和图标字体继续由各自的规则控制。
- 判据：在跟随状态，酒馆界面切换字体后面板正文和按钮标签同步。用户选择独立字体后，切换酒馆字体与重开面板均保留所选覆盖。恢复跟随后立即回到当前酒馆字体，图标仍可辨认，手机与桌面文字及按钮可完整查看或按现有规则省略。

### R20 去除分组名称旁的装饰性彩色圆点（2026-12-03 用户要求）
- 主面板「全部」和单组视图的分组标题去掉重复圆点与占位，保留已有分组彩色边线。插件接管的世界书下拉中，胶囊和分组标题也去掉分组名称旁的装饰性彩色圆点与占位，保留胶囊边界、选中态、折叠箭头和区块分界。分组配色选择与收藏星标继续可用，计数沿用 R3、R7。
- 判据：手机和桌面的上述分组控件中，装饰性彩色圆点可见数和残留占位数均为 0。按入口实际点击折叠箭头、切换胶囊与选择书行，核对 R3/R7 规定的数字和结果。主面板单组仍可辨认旧配色，拖拽和原有动作保持可用。

### R21 主面板跟随酒馆时仍有可见的区块边界（2026-12-04 用户要求）
- 跟随酒馆配色时，主面板主要模块和设置各页的卡片、原有分块仍有可见边界，能看出相关内容属于哪个区块。沿用当前宿主的配色与材质，分隔样式随主题切换。
- 判据：在手机与桌面，用浅色、深色和边框低对比的宿主主题打开主面板与设置。逐页核对相邻区块，记录截图中分隔位置和两侧底色，确认卡片边界或分隔线在实际画面可辨认。开着面板时切换主题再切回，分隔仍可见，控制、滚动与设置值保持可用。

- 补充（2026-12-04 用户要求）：主面板「整理」「组合」等工具按钮在跟随酒馆时保留可辨认的细外框。对比浅、深及宿主透明边线的主题，检查按钮边界与点击状态。
- 补充（2026-12-04 用户要求）：主面板的分组胶囊也保留可辨认的细外框。手机与桌面跟随酒馆浅色、深色主题时，在实际画面中确认选中与未选中胶囊各有可见边界，并验证切组可用。

### R22 主面板首开默认留边，可主动进入全屏（2026-12-04 用户确认既有要求）
- 手机首次打开主面板且没有已保存窗口尺寸时，默认打开留边窗口；可以接近全屏，四周仍留可见空间并避开安全区。保留手动全屏、还原和有效的已保存窗口尺寸。
- 判据：用干净窗口记录打开首帧与稳定态的面板边缘、安全区和可视视口，手机上应有可见留边且关闭按钮可达；手动全屏后还能还原，已有手动调整尺寸在有效范围内可恢复。另测短屏和桌面。

- 补充（2026-12-04 用户澄清）：仅手机在首开且无已保存窗口尺寸时接近可用视口全宽。顶栏与输入栏均可见且中间空间足够时，面板从顶栏下方开始，首开高度在输入栏上方多留一段可见空间，拉开缩放手柄与发送键的距离。拖动缩放手柄经过发送键不得触发发送。其它情况使用保留安全区的视口空间，继续遵守上述全屏、还原和尺寸保存判据。桌面维持原有首开宽高上限及手动调整行为。

### R23 主面板可选磨砂（2026-12-04 用户同意实施）
- 「外观」可开启主面板磨砂，默认关闭。主面板外壳使用当前配色，只绘制一层模糊；系统要求减少透明度或浏览器不支持时回到当前主题实色。
- 判据：切换开关后立即生效，保存在配置中。真实外壳像素随身后底色变化，标题栏与工具不受额外模糊，减少透明度时滤镜关闭。

### R24 世界书行可选一个常用操作（2026-12-04 用户同意实施）
- 「整理与入口」可为世界书行选一个常用操作，默认只从「更多」进入。已选常用操作在宽窗和窄窗均显示于适用书行的行尾。「全局激活／取消」使用「全局／已全局」文字按钮。保留收藏与原有菜单动作，删除继续确认。
- 判据：配置后宽窗和窄窗均可从行尾触发同一个原有动作，宽度不足时收缩书名区域以保留触控入口，设置保存在配置中。

### 变更记录
- 2026-12-01 R1 定稿：手机 6 / 桌面 8；「全部」严格 N 行；fit 仅用于单组/折叠。
- 2026-12-01 R2 定稿：`pxEffective` 回读实际高度（`diag:1796070993420` 证明旧诊断在撒谎）。
- 2026-12-01 R6 定稿：星标缩小 + 徽章精简 + 标题优先（取代"抬高徽章"的旧说法）。
- 2026-12-01 R9 定稿：胶囊记忆要落盘（取代"仅内存"）。
- 2026-12-01 R3 补充三修订：一个 Diff 同款按钮只展开或收回胶囊栏，分组与书行状态保持，横向滚动判据保留。
- 2026-12-01 R3 补充五：两路全局胶囊只留组名，去圆点，数量显示在「全部」各组标题及单组标题旁。
- 2026-12-02 R6 / R10：所有世界书下拉去除 `+N`，每行最多两枚文字徽章，优先保留「当前编辑」「已全局」，收藏星标继续靠右。
- 2026-12-03 R19：插件主面板字体默认跟随酒馆，允许用户单独覆盖。
- 2026-12-03 R20：移除分组名称旁重复的装饰圆点，保留分组配色、边界和现有计数口径。
- 2026-12-03 R3 补充六：普通与共用选书下拉的胶囊只显示名称，书数统一放在列表分组标题旁。
- 2026-12-04 R21／R22：跟随主题保留主面板和设置的分块边界；再次确认主面板首开留边，保留手动全屏。

---

## 1. 移动 / 复制条目到其他世界书：目标书里没有条目

- **现象**：行内「移动或复制条目到其他世界书」→ 选目标书 → 确认 → 弹窗关闭，目标书没有新条目，源书也不变，控制台无错误。
- **根因**：SillyTavern 的 `move_entry_button` 处理器用**原生监听**保存目标索引，确认时不回读 `<select>`：
  ```js
  let selectedWorldIndex = -1;
  select.addEventListener('change', function () {
      selectedWorldIndex = this.value === '' ? -1 : Number(this.value);
  });
  const popupConfirm = await popup.show();
  if (selectedWorldIndex === -1) return;      // 静默返回
  const selectedValue = world_names[selectedWorldIndex];
  ```
  我们曾用 `$(selectEl).trigger('change')` 写值——jQuery 的 `.trigger()` **只跑 jQuery 处理器，不派发 DOM 事件**，原生监听收不到 → 索引停在 -1。
- **必须**：给宿主 `<select>` 派发**原生冒泡** `change`（`el.dispatchEvent(new Event('change', { bubbles: true }))`）。jQuery 处理器挂在 `addEventListener` 上，同样会收到；**不要**再以 `.trigger('change')` 作为唯一手段（否则 jQuery 处理器会跑两次）。
- **回归验证**：`wboBuildDiagnostic('compact').actions[].dlg.tgt` 不该是 `EMPTY@…`；`picker.applied` 应为 `ok`。

## 2. 行内「复制 / 移动 / 删除」毫无反应（连弹窗都没有）

- **现象**：点击后什么都没有，无弹窗、无 toast、无报错。
- **根因**：宿主行动作依赖行上写死的属性：
  ```js
  const sourceWorld = $(this).attr('data-current-world');   // 建模板时的书名
  const sourceUid = $(this).attr('data-uid');
  const sourceName = sourceWorldInfo.entries[sourceUid]?.comment;
  if (sourceName === undefined) return;                     // 静默返回
  ```
  「重复 / 删除」用的是 jQuery `.data('uid')`，**克隆行即丢失**；行被重建 / 复用 / 重排后 `data-current-world` 可能指向旧书。
- **必须**：在**捕获阶段**点击原生动作按钮时（早于宿主处理器）调用 `repairNativeRowActionAttrs()`；并在 `applyAllNativeWorldFilters()` 之后、`deferGlobal` 延迟分支结束后各调用一次（幂等）。新增任何“重建行/重排行/复用行”的渲染路径，都要在这之后补一次。
- **回归验证**：报告里 `native-entry:row-attrs-repaired=N` 与动作条目 `attrsRepaired`；把 `data-current-world` 人为改错后点击，宿主必须读到正确书名。

## 3. iOS/安卓「点不开」普通下拉、全局列表跟着闪动

- **现象**：手机端点编辑世界书触发器没反应，要点好几次；同时全局世界书列表肉眼闪动。
- **根因**：`pointerdown` 里把 80+ 个隐藏 `<option>` 塞回两个 `<select>` → 面板当场重排 → iOS/Tauri 在布局位移超过阈值时**取消合成出的 click**（日志里表现为 `down>up` 且没有 `click`）。
- **必须**：**禁止在 `pointerdown`（或 touchstart）里做会改变布局的 DOM 变更**。补全目标书候选的动作只放在“点击原生动作按钮”的捕获阶段（`restoreForNative('action-click')`）与弹窗打开时。
- **回归验证**：手势记录 `movedPx` 应接近 0、`selectsMoved=false`；`miss` 不应大量出现 `no-click`。

## 4. 全局下拉分组顺序错乱（全局块被压、未分组跑前面、进组后标题位置）

- **现象**：`文风 → 已开启的全局世界书 → 全局那几本 → 文风组内书`；或「未分组」紧跟全局块；或进组后标题插在全局标题与全局行之间。
- **根因**：
  1. 该渲染器用了原始 `_latestClassification.orderedSections`，而设置面板/`diff` 用的是 `orderSectionsForExternalDropdown()`（它才会把「未分组」排最后）——两边口径必须一致；
  2. 进入某个分组后的标题是**插在整个结果列表外面**的独立元素，视觉上必然压过列表内的全局块；
  3. 别的脚本也会往同一个 `.select2-results__options` 里塞分组标题，任何一次性插入都可能被后写覆盖。
- **必须**：下拉与设置面板共用 `orderSectionsForExternalDropdown`；全局块永远第一；进组后标题**放进列表内、按 `data-wbo-pill-row="1"` 的锚点插在该组第一行之前**；每次重建 / 每次 sync 后调用 `enforceSelect2GroupOrder()` / `enforceShellGroupOrder()`。
- **回归验证**：`nativeEntries.groupOrder` 应为 `__active_globals__ → <分组> → … → __ungrouped__`，且不应出现 `:outside` 的分组标题。

## 5. 行数没变 ≠ 条目没变（分页）

- 宿主条目列表**分页**（桌面 25/页，iOS 5/页）。「重复」后 `rows` 仍 25 是正常的，第 26 条在下一页。
- **必须**：判定“有没有变化”用 `rowIds{count,hash}`（uid 集合指纹）与 `pager.atPageBoundary`，不要只看行数。
- **回归验证**：动作条目 `rowSetChanged`、`uidsBefore/uidsAfter`。

## 6. 诊断必须在手机上导得出来

- 完整 dev JSON 真机约 200 KB，手机/Tauri 常常导不出 → 全部白抓。
- **必须（2026-11-30 定稿，用户要求只保留三种格式）**：菜单只有「上传详细诊断 / 下载详细诊断 / 复制精炼诊断」三项。
  - 「精炼」= `wboBuildDiagnostic('env')`：只含环境/能力/扩展命名空间哈希 + 接管判定 + 最近两次按压的手势摘要（`down>up>click|mv0`），**< 1 KB**，手机上必定粘得出来。
  - 「详细」= `wboBuildDiagnostic('dev')`：全量结构/条目/动作/选择器轨迹，真机约 200 KB，走 Worker 上传或 .txt 落盘。
  - `compact`（4 KB 单行 JSON）**降级为内部格式**：不上菜单，但模式保留（控制台 / 单测直接调），它是结构化的条目与手势快照。
  - 「自检」`check` 与旧的「简要」`short` 都**不再是用户格式**：`check` 只留 API（AGENTS §1 的回归验证在用），`short` 退化成未知 mode 的兜底文本。
- **回归验证**：`native-picker-window` 断言诊断菜单为 `['upload','dev','env']`，并校验 `env` 文本以「WBO 精炼」开头、含「接管 」「动作 」、6 行且 < 1 KB。

## 7. 测试环境的两个陷阱

- **mock jQuery 会骗人**：测试宿主用的是简化版 jQuery，它的 `.trigger()` **会**派发真实事件，正好抹平真 jQuery 的差异——所以“change 事件”类修复必须用「jQuery 打桩 + 原生监听」验证，别只信 mock。
- **E2E 前清理浏览器残留**：`本轮材料/**/.edge-profile-*` 积多了会出现 `EPERM`（Windows 文件锁）与 `waitForCondition` 5s 超时，会被误判成代码回归；跑套件前先删干净。

## 8. 仓库守卫

- `NEXT.md` 里**禁止出现第三方脚本名**（单测 `Forbidden third-party reference` 会红），需要提及时写“第三方脚本”并脱敏 class 前缀。
- **只在 dev 存在的功能，UI 必须探测"模块存不存在"再渲染**：`main` 里两个悬浮球（连同 `src/dev-diag-ball.js`）是删干净的。任何 dev 独有的开关/卡片都不许写死在模板里——否则 `dev → main` 合并后发布版会多出"开不出来的开关"。做法见 `panel-settings.js#mountFloatingBallSettingsCard()`：`import()` 探测失败就一个节点都不建（不是 `hidden`）。
- 版本号三处同步：`manifest.json` / `index.js(STYLE_ASSET_VERSION)` / `src/native-filter.js(PLUGIN_VERSION)`。
- 推送策略：**默认只推 `dev`**；`main` 只在用户明确要求时推。
- **诊断球：dev 版常驻是有意为之**（用户 2026-11-29 明确要求，方便快速导出详细诊断）。它是 `src/dev-diag-ball.js` 的 `#wbo-diag-ball`：点击弹三项菜单（上传详细 / 下载详细 / 复制精炼）；`onDisable` 会移除，设置 `showDiagBall:false` 可关。历史上的 `#wbo-quick-diag` / `installQuickDiagBall` / `showInlineHint` / `DEV_QUICK_DIAG_BALL` 仍然**禁止**出现（那条 grep 必须继续为 0），不要把两者混为一谈，也不要把新球当成残留删掉。
- **诊断直传**：默认端点与令牌在 `src/dev-diag-ball.js` 的 `DEFAULT_UPLOAD_URL` / `DEFAULT_UPLOAD_TOKEN`，服务端源码与运维在 `deploy/feedback-worker.js` + `deploy/README-feedback.md`（Worker `wbo-feedback`、KV `WBO_KV`、机密 `WBO_TOKEN`）。设置项 `diagnosticUploadUrl` / `diagnosticUploadToken` 可覆盖。

## 9. 基线验证

- `node --input-type=module -e "import('./src/native-filter.js').then(...)"` → `loads`
- `node --test tests/*.test.mjs` → **256/256**（v2.35.247；254 + clone/247 两条默认行数）
- `WBO_E2E_SUITE=本轮材料\B03-R2-补充验证\formal-isolated-suite node --test tests/native-editor-titles.browser.mjs tests/native-picker-window.browser.mjs tests/feedback-round.browser.mjs` → **140/140**（v2.35.247）
- 审计专用（不计入上面三项门禁）：`node --test tests/audit/consistency.test.mjs`（1/1）；`WBO_E2E_SUITE=... node --test tests/audit-consistency.browser.mjs`（1/1）
- ⚠️ **门禁数字一律以 §23.5 为准**，本条只写"能跑绿"的条数；不要把这里的条数当成性能验收。

## 10. 协作规则：涉及用户账号/面板的操作，先问一句再动手

- **现象**：2026-11-30 让用户自己在 Cloudflare 面板里找「KV 绑定 / 变量和机密」的输入框，连着四五轮都没找到（那个弹窗的输入框在说明文字下方，要滚动才出现），用户头疼并明确要求：**下次直接问一句"要不要我帮你操作"，同意后由我用命令行/脚本做完**。
- **必须**：
  1. 凡是需要在**用户的账号或面板**里动手（Cloudflare、GitHub、云服务、SillyTavern 本体、浏览器页面等），**先用一句话征求同意**，例如「这个我可以直接用命令行帮你做完，要我操作吗？」；
  2. 得到同意后**自己用 CLI / 脚本完成并自测**（Cloudflare 就是 `npx wrangler login → deploy / secret put`），不要把十几步点击清单丢给用户；
  3. 汇报时只写「你只需要看什么/点哪一下」，**不超过 2 步**；需要用户点的（OAuth 授权、二次验证）明确说"这一步只能你点"；
  4. 反过来：**纯本地**（仓库文件、跑测试、提交推送）仍然直接做，不必问。
- **回归验证**：任何需要用户在第三方面板配置的新功能，`NEXT.md` 必须写明「已用 CLI 完成」或「需要用户点哪一步（≤2 步）」。

## 11. 界面美化由别的模型负责；我们只保证功能 + 可被收纳

- **决定（用户 2026-11-30）**：**美化与界面（含悬浮球的视觉、面板排版）交给另一个模型**。我们这边只做：功能正确、可交互、有一层不碍事的简单样式，并且**不要为了好看去改结构/类名/尺寸契约**——否则对方接手时要重做。
- **悬浮球可被"收纳类插件"收走的通用判据**（对端用启发式扫描，不看我们是谁）：
  - `position: fixed`、可见（`display` 非 none、`opacity` 非 0）；
  - 边长在 **20–88px** 之间（我们的球 46px）；
  - `z-index ≥ 1`；
  - 不在 `#chat/.mes/#send_form/dialog/[role=dialog]/[role=menu]/[role=listbox]/.popup/.drawer-content` 之内；
  - 没被别的球包含/重叠。
- **悬浮球默认关闭**（`showQuickHubBall === true` 才动态加载）：用户 2026-11-30 决定把视觉与交互交给 UI 模型重做，代码与契约保留，交接说明见 `docs/architecture/悬浮球-交接给UI模型.md`；**不要删实现**（删掉会连收纳/尺寸/role/零痕迹四条契约一起丢）。
- **我们的约定**：球带 `data-wbo-floating-ball="quick-hub"`，并登记到 `window.__wboFloatingBalls = [{ id, el, title, activate }]`；面板保持 `role="dialog"`（对端会排除它，不会被收走）。
- **别抢别人的 `display`**：收纳插件用 `display:none !important` 藏球，我们只写非 important 的值，所以"他们藏、我们让位"同时成立；恢复时写回 `flex` 即可。
- **被收纳脚本"接管"之后要彻底让位（2026-11-30 补，比上一条硬）**：
  - 判据**只看结构**、不认任何对端类名/前缀/版本号：① 球被搬离 `document.body`（`ball.parentElement !== doc.body`，收纳的主路径就是"搬走"）；② 球上出现任意 `data-*ignore` 标记（`/^data-[\w-]*ignore$/i`）。命中任一条即**不写 `display`、不写位置**（实现：`src/quick-hub-ball.js` 与 `src/dev-diag-ball.js` 各一份 `isAdoptedByCollector()`，调用点在 `syncVisibility` 的 rAF 首行）。
  - 上一条不足以覆盖全部情况：我们写的是**内联**样式，内联的非 important **依然压过**对端写在样式表里的规则；且"把球搬进自己容器"这条路径**根本不经过 `display`**，只防"藏"是不够的。这一段属于"对端怎么做都不许被我们拽回来"。
  - 回归验证：我们自己的弹窗开关时球仍正常 `none`/`flex`；把球搬进任意容器或打上 `data-*-ignore` 并外部设 `display:none` 后，球的 `display` **不被我们改写**。
- **回归验证**：`native-picker-window` 里的 quick-hub 用例断言 fixed / 20–88px / z≥1 / 标记 / 不在 dialog / 面板是 dialog / 已登记。
- **参考实现里值得借鉴的性能手法**（来自那两个收纳插件 JSON，仅思路）：`requestIdleCallback` 分片扫描、候选结果缓存、代理图标复用而不是反复重建、拖动时对"上下边缘避让"结果做短时缓存。我们现有实现已有节流 + 幂等 sync，暂不需要照搬。

## 12. 关掉的功能必须“彻底不加载”，不是“隐藏起来”

- **决定（用户 2026-11-30）**：用户关闭某个功能时，**必须彻底分离**：不建 DOM、不加监听、不开观察器/计时器、不写 localStorage、不发请求，连对应模块都**不要静态求值**。举例：用户不需要悬浮球 → 悬浮球与它的面板“一点加载痕迹都不能出现”。
- **必须**：
  1. 功能模块一律**动态加载**：`if (enabled) { const mod = await import('./src/xxx.js'); mod.installXxx(); }`，**不要**在 `index.js` 顶层 `import` 一个“默认关闭”的功能模块（静态 import 会求值模块体）；
  2. 功能模块顶层**只允许声明**：常量、函数、导出；禁止顶层 `document` 操作、`setTimeout`、`addEventListener`、`localStorage`、`fetch`；
  3. 关闭 = 不安装；已在运行再关 = `uninstallXxx()` 逐个回收（DOM/监听/观察器/计时器/登记表），`onDisable` 里同样调用；
  4. 开关键用**显式屏蔽**语义：`settings.showXxx !== false`（缺省开启）或 `=== true`（缺省关闭），不要靠模糊判断；
  5. 不得“以后可能用到”就提前创建隐藏节点（隐藏节点同样参与布局/观察器/无障碍树）。
- **回归验证**：把开关设为关，必须同时满足：目标 id/标记不存在（`getElementById(...) === null`）、`window.__wboFloatingBalls` 无该条目、对应模块无请求/无副作用。E2E 至少一条“关掉即零痕迹”的用例。
- **懒加载后的关闭路径（2026-11-30 补，E2E 实证）**：默认关闭的功能改成 `import()` 之后，设置里的"关"必须走 `gate.sync()`（它会 `stop()` 并广播状态事件），**不能**走 `gate.dispose()` —— dispose 不广播，已经渲染出来的入口按钮不会被立刻摘掉；`dispose` 只留给 `onDisable`。
- **"关掉 = 删节点"，不是 `hidden`**：`nativeQuickActionsMode === 'off'`、`showNativeCharToggleBtn === false` 这类开关必须 `remove()` 容器/按钮（隐藏节点同样算残留，见第 5 条），按钮集合按当前模式重建，别"先全建再隐藏"。
- **派生状态只许有单一口径**：`showCharBooks` 是**派生值**（= 角色世界书没被任何排除列表挡掉），任何 UI 都不许直接给它赋值；改排除列表的地方一律调 `syncCharBooksVisibilityFromExclusions()`，改「角色世界书」本身则调 `setCharBooksExcluded()`（两个下拉一起翻，避免半开状态）。历史上只做了「一排除就隐藏」这半边，导致图标与下拉框长期互相矛盾（用户 2026-11-30 报的就是这条）。
- **样式表不能只靠 JS 注入**：`style.css` 里的 8 行 `@import` 是"JS 未就绪时的兜底样式"，删掉会让第三方增强下拉在我们的样式到齐前打开时算错行（`native-picker-window` 有对应用例）。要省重复解析，只能发版时把版本号也写进 `style.css`（第 4 处同步点）。

## 13. 界面美化由别的模型负责（结构契约补充）

- TauriTavern 2.5 的适配清单在 `docs/architecture/TT-2.5-适配清单.md`（文件系统访问被移除、CodeMirror 进 Shadow DOM、localStorage 配额、安全模式、聊天虚拟化、`/api/worldinfo/list`）。改 Tauri 相关代码前先读它。

- 与第 11 条配套：任何“为了好看”的改动**不得**改变 §11 的尺寸/标记/role 契约；确实要改，先在本文件登记新契约并同步 E2E。
- **玻璃/磨砂（用户 2026-11-30 明确允许）**：`backdrop-filter` 与 `blur()` 不再一律禁止，但**每一处都必须写在 `@supports` 块里**，让老 WebView（套壳浏览器、定制 APK）原样退化。静态守卫已改成这条规则（`tests/core-organize.test.mjs`）。

## 14. 不要用 height:auto 去"消除空档"（v2.35.147 的教训）

- **现象**：把 `.wbo-modal.is-pinned-layout / .is-wide / .wbo-manager-modal` 的固定高度改成 `height:auto` 后，短内容弹窗确实不空了，但**一批窗口的位置整体下移**（弹窗打开时按 rect 钉住位置，高度变了以后视觉重心变了），而且出现"很宽很矮"的观感；用户要求全部还原。
- **根因**：这些弹窗的高度是**定位与"切标签不抖动"的基准**（`--wbo-stable-h`、`pinToFixedPosition`、`fitMobileBox` 都按它算）。改高度 = 改布局基准，收益只是"少一段空白"，代价是位置与比例全变。
- **必须**：空档问题**不要**动全局高度规则。要么按单个弹窗单独处理（改宽度/最小高度/内容分组），要么明确放弃。任何"高度/定位"类改动，验收必须包含：打开位置与改动前逐像素对比 + 长内容仍可滚动 + 拖拽过的尺寸仍被记住。
- **回归验证**：改完打开主管理器/分组管理/扫描/整理/搜索/设置，位置与高度应与改动前一致；E2E 保持 64 条基线。

## 15. dev → main 合并检查清单（发布分支不允许任何悬浮球）

用户 2026-11-30 明确要求：**main 里不许出现任何悬浮球**——不是"默认关闭"，是**文件、代码、设置项、诊断字段、测试引用全部不存在**，用户在设置里也找不到任何开关。

合并 `dev → main` 后，逐条确认（`git grep` 必须为空）：

```bash
git grep -nE "dev-diag-ball|quick-hub|showDiagBall|showQuickHubBall|wbo-diag-ball|__wboFloatingBalls|floatingBallsOnly|data-wbo-floating-ball" main -- index.js src styles tests style.css
```

| 位置 | main 必须做的事 |
|---|---|
| `src/dev-diag-ball.js`、`src/quick-hub-ball.js` | 合并时**不要**取 dev 版本，直接 `git rm` |
| `index.js` | 删除装载函数、模块变量、`onMutation` 的 `floatingBallsOnly` 参数与分支 |
| `src/core/settings.js` | 删除 `showDiagBall` / `showQuickHubBall` 键 |
| `src/panel-settings.js` | 删除悬浮球卡片挂载函数、`FLOATING_BALL_KEYS` 及残留片段 |
| 诊断（`src/native-filter.js`、`src/native-filter/diagnostics.js`） | 删除「模块 诊断球=…」整行与残留扫描里的球 id |
| `style.css` | 删除球样式表的 `@import`；`styles/80-quick-hub-picker.css` 改名回 `styles/80-native-quick-actions.css` 并同步 `src/style-manifest.js` |
| 测试 | 删除引用球的 E2E 用例；`core-domain` 的崩溃面包屑样本改成中性文案 |

## 16. 交接文档索引

- 性能审计 + 第三方脚本适配交接：`docs/architecture/交接-性能审计与第三方适配.md`（含危级定义、可疑点清单、脱敏红线、协作规矩）。
- A0 零加载审计：`docs/architecture/审计报告-零加载-v2.35.209.md`（八条判据逐条结论、模块体副作用清单、CDP 实测的监听器数字）。
- 卡顿分级报告：`docs/architecture/卡顿审计-分级报告.md`。

## 17. 每行渲染不许重复读宿主状态（v2.35.210 的教训）

- **现象**：世界书 207~212 本时，打开编辑器下拉 / 全局下拉、切分组、搜索，每次都"顿"一下。实测一次打开要 `querySelectorAll('option:checked')` **128~243 次**。
- **根因**：`getActiveGlobalWorldSet()`（`src/host.js`）要扫宿主 `#world_info` 的**所有 option** 重建 Set；它被写进了"每行调一次"的模板 —— `renderSelect2OptionResult()`（桌面 select2 每行一次）与 `renderMpRowHtml()`（手机选择器每行一次）。同一个渲染 pass 里勾选状态根本不会变，等于把 O(书数) 的 DOM 扫描做成了 O(书数²)。
- **必须**：模板里**不许**出现"读宿主状态"的调用。一律用 `mountedGlobalsForRender()`（`src/native-filter.js`，按微任务缓存的 mount 快照）：一个渲染 pass 只取一次，任务边界一过自动失效。**不要**用"跨任务持久缓存"——`openWorldInNativeEditor()` 会在同一个任务里改选中项再渲染，跨任务缓存会让「当前编辑」徽章丢一拍（v2.35.210 第一版就这么红的）。
- **回归验证**：`诊断收集/bench-picker.mjs` 里 `layoutReads.qsao` —— 打开一次选择器应 **≤20**（修复前 128~243）；E2E 的 `editor dropdown marks mounted globals with an 已全局 badge`、`global dropdown re-buckets a book as soon as it is mounted`、`editor dropdown pins the current chat character book above every group` 必须绿。

## 18. 长列表弹窗必须两段式渲染（v2.35.210 的教训）

- **现象**：212 本书时打开主管理器 = 同步 **42~85 ms**、一次 `innerHTML` 造 **4461** 个节点（真机 iOS 按 3× 估算 ≈150~250 ms）。真机上表现为"点开管理器先白一屏"。
- **根因**：`listEl.innerHTML = sections.join('')` 一次把**所有分组的每一行**都建出来，而一屏只看得到 2~3 组；节点数全用在视口外。
- **必须**：分组长列表走"首屏同步 + 分片补齐"（`renderGroupSectionHtml({ deferRows })` + `scheduleDeferredGroupMaterialization()`，`src/panel-manager.js`）：
  1. 首屏只建前 `DEFERRED_FIRST_SCREEN_GROUPS(=3)` 组，其余只出分组头 + `<div data-wbo-defer-group>` 占位；
  2. 占位由 `requestAnimationFrame` 起、`requestIdleCallback` 续，每次 2 组补齐（**补齐永远在视口下方**，不会推动已经看到的行）；
  3. 任何一次重渲染都要 `_deferQueueToken += 1` 并清 `_deferredGroupRows`，旧队列自动作废；
  4. **搜索 / 批量模式 / 单组视图一律不延迟**（要按行匹配、多选），否则功能会缺行。
- **回归验证**：`诊断收集/bench-delta.mjs` 的 `10-manager-open-cold` 里 `nodesAdded` —— 修复前 **4461**、修复后 **468**（≈1/10）；`11/12-manager-open-warm` 的 `syncMs` 从 **11.1** 降到 **6.3/5.7**。E2E 的 manager 系列（`manager-favorites`、`manager-tools`、`manager-sticky`、`entry-group-*`）必须绿；**别忘 §14**：弹窗位置与高度必须与改动前逐像素一致。

## 19. 观察器回调一律走 rAF 合并，`sync()` 必须幂等（v2.35.210）

- **现象**：真机报告里三次出现 `ResizeObserver loop completed with undelivered notifications`；胶囊展开按钮会闪。
- **根因**：`ResizeObserver` 回调里**直接**调 `sync()`，而 `sync()` 内部写 class / 写 inline style → 再触发自己。只把 `MutationObserver` 改成 rAF 合并（`scheduleSync`）是不够的。
- **必须**：RO 与 MO **共用同一个 `scheduleSync()`**（rAF 合并）；`sync()` 内部：① 测量结果按"签名"（子节点数 + 宽度）缓存，签名没变直接返回；② 每次写 DOM 前先比旧值（`hidden/title/aria-expanded/className/scrollTop` 全都"值没变不写"）。
- **回归验证**：`native-picker-window` 的 R-01 组（进组标题、已收藏、胶囊展开）必须绿；真机诊断里不应再出现 `ResizeObserver loop`。

## 21. 生命周期监听必须可回收（v2.35.211 的教训）

- **现象**：`onDisable()` 之后插件仍在收事件。CDP `DOMDebugger` 实测（停用前后）：document 监听 **54 → 17**、window **13 → 8**；按 handler 归属，里面仍有**我们自己的 document 8 条 + window 5 条 + 1 个 MutationObserver**。
- **根因**：
  1. `startNativeObservers()` 里那批诊断监听（`logDown` / `logKey` / 2 个原生动作窗口的 capture click / `compositionstart|end` / `focusin|out` / 2 个 window `error|unhandledrejection`）是**函数内闭包**，`stopNativeObservers()` 拿不到引用，除 AbortController 外没有别的办法 remove；
  2. `installDrawerWatcher()` 把 observer 挂在 `drawer._wboDrawerWatcher` 上，**只会创建，从不断开**（`git grep _wboDrawerWatcher` 只有赋值与判重）；
  3. 两个选择器的 `installListScrollAffordance()` 返回的 MO 挂在 detached 列表上，每次开合 +1（实测 created 3 / live 1）；
  4. `panel-manager.js` 里有一处 `applyPanelAdaptiveFlags(modal)` **丢掉了返回值** → 内部那条 `window.resize` 每次开管理器 +1（实测 13 → 14 → 16，从不回落）。
- **必须**：
  1. 一个生命周期一个 `AbortController`：`startNativeObservers()` 首建、`stopNativeObservers()` **第一行** `abort()`；所有 `document/window` 监听用 `addEventListener(type, fn, { capture, signal })`；
  2. 每个会挂观察器的安装函数**都要返回回收句柄**（`{ disconnect }` 或给 `sync` 挂 `.dispose`），关闭路径逐个调用；`panel-manager` 这类"创建后立刻 set 进 cleanup map"的位置，**返回值不许丢**；
  3. 观察器**不能**靠"回调里发现节点没了再断"来回收 —— detached 节点不再产生 mutation，回调永远不会再跑（v2.35.211 亲测：这条假设是错的）；
  4. `__wboLoadedModules` 这类"本次会话加载了什么"的登记表用去重 + 卸载移除（`noteLoadedModule(name, present)`），否则关→开→关会写成 `dev-diag,dev-diag`。
- **回归验证**：`native-picker-window.browser.mjs` 的 `open/close cycles leave no plugin listeners or observers behind` —— ① 开→关循环 **3 次**后 document capture 监听 / window resize 监听数量**回到基线**、观察器实例数**不增长**；② `onDisable()` 之后我们那几类监听 **= 0**、观察器 **= 0**。复验脚本：`诊断收集/a0-probe.mjs`（停用后 document 只剩宿主的 `click/change`，window 只剩 jQuery 的 `select2:*` 派发器）。
- **E2E 基线因此变成 251 + 85**（本条新增 4 条用例：延迟分组补齐 / 搜索不延迟 / 补齐行 affordance / 生命周期回收）。

## 22. 诊断类持久化必须挂在开关之后（v2.35.211）

- **现象**：`index.js` 启动尾部 `pushCrumb('插件:启动 …')` 无条件写 `localStorage['wbo:crumbs:v1']`，与任何功能开关无关 —— A0 判据 ④「无 localStorage 读写」因此不通过。
- **根因**：面包屑模块（`src/core/crumbs.js`）设计成"永远落盘"，写入口没有任何开关判断；而"落盘"本来只是为崩溃回看服务。
- **必须**（用户 2026-11-30 批准方案 A）：
  1. 默认**只进内存环形缓冲**（30 条），**不读也不写** storage；
  2. 只有 `settings.diagnosticUploadUrl` **非空**（用户显式配了接收端）或**本会话点过一次「上传详细诊断」**（`uploadDiagnostic()` 成功时调 `setCrumbsPersistence(true)`）才允许落盘；
  3. 判据只看 `settings.diagnosticUploadUrl`，**不要**用 `resolveUploadTarget()` —— 那里有内置默认端点，永远非空，等于"永远落盘"；
  4. 落盘时 200 ms 内合并成一次写（突发不逐条写）；`onDisable()` 里 `setCrumbsPersistence(false)`；
  5. 刷新后丢失是**已认可的代价**（内存缓冲只在同一会话有效）。
- **回归验证**：单测 `crash breadcrumbs only touch storage after diagnostics are explicitly enabled` —— 关闭时 `setItem`/`getItem` 调用 **0 次**；开启后一次 push **1 次**写；突发 40 条只写 **1 次**；关掉后再推 **0 次**。

## 20. 测量口径：rAF 两帧 ≠ 我们的耗时（v2.35.210 自我更正）

- **教训**：`await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))` 的窗口恒为 **≈33.4 ms（60fps 两帧）**。第一版卡顿报告把"同步 3.6 ms → 32.8 ms 结束"当成"27~30 ms 的工作量"，**是错的**：那 27 ms 就是第二帧的等待，去掉 rAF 复测后数字纹丝不动。
- **必须**：衡量某个动作的真实成本用 CDP `Performance.getMetrics` 的累计计数器差值（`ScriptDuration / LayoutDuration / RecalcStyleDuration / LayoutCount / RecalcStyleCount`），或 `performance.now()` 夹住**同步段**。参考实现：`诊断收集/bench-delta.mjs`。
- **已知结论（v2.35.210 实测）**：打开主管理器的冷启动 **layout 33.4 ms / 12 次布局**，与列表节点数无关（4461 → 468 后仍是 33.4 ms）。
- **更正（v2.35.212，第三次自我更正）**：那 33 ms 我先后归因错过两次 ——
  1. 先说"27~30 ms 的 rAF 尾巴" → 其实是**两帧固等待**（见本条上半）；
  2. 再说"花在 `pinToFixedPosition` / `clampIntoViewport` / `applyPanelAdaptiveFlags` / `syncManagerPillsExpansion` 的读 rect → 写样式往返" → **也不对**。

  证据（`诊断收集/dbg-skeleton.mjs` 逐次读 trace）：同步段一共只有 **15 次布局读**；把那四处合并成"一次读一次写"之后，`LayoutCount` 仍是 **7（同步）/ 11（含两帧）**，纹丝不动。
  → 这 7~11 次布局是**浏览器给新插入的 470 节点弹窗 + 233 KB 样式表排版**，以及**首屏一次性样式热身**；最硬的证据是**第二次打开只要 5~8 ms**。
  → 要动它只能动"首屏插入的东西更小"或"样式表更少"，两者都牵动 §11/§13/§14 契约，**必须先问用户**。
  → 经验：`LayoutCount / LayoutDuration` 把**浏览器自身排版**与**我们的强制布局**混在一起；要分清只能做"逐次读 trace"（patch `getBoundingClientRect` / `clientWidth` / `scrollTop` / `getClientRects` + 打调用栈），不能只看总数。
- **本轮真正拿到的收益（可复验）**：`pin/clamp/adaptive` 的 `getBoundingClientRect` **3 → 1**；胶囊 `ResizeObserver` 回声**9 次读 → 0**；两帧窗口总读 **24 → 15**；`RecalcStyleCount` **18 → 15**。脚本：`dbg-skeleton.mjs` + `bench-delta.mjs`。

## 23. 发布门禁：每次改动 / 推 main 前必须过的检查（用户 2026-11-30 定）

用户明确要求："以后做插件的时候都可以检查这些类似问题"——但不是每次都跑全量，按三个时机分级。

### 23.1 日常（每改完一个功能，5~10 分钟）
1. `node --test tests/*.test.mjs` 全绿；
2. **不许新增全局监听**：`rg -n "addEventListener\('(pointerdown|keydown|click|resize|error|focusin|focusout)" src index.js`，新增的必须挂在 `AbortController.signal` 上，或在 `onDisable` 路径显式移除；
3. **不许新增"每行调用宿主读取"**（AGENTS §17）：模板函数里出现 `getActiveGlobalWorldSet()` / `document.getElementById(...).querySelectorAll` 就算违规，用 `mountedGlobalsForRender()`；
4. 观察器/计时器的安装函数**必须返回回收句柄**（AGENTS §21）。

### 23.2 推 main 之前（发布门禁，约 1 小时）
在 23.1 之上加：
1. E2E 三文件全绿（当前基线见 §9 与本条末尾）；
2. 四条硬指标用 `诊断收集/` 下的脚本复测，**不许比上一次差**：
   - `bench-picker.mjs` → `layoutReads.qsao ≤ 20`（打开一次选择器）；
   - `bench-delta.mjs` → `10-manager-open-cold` 的 `nodesAdded ≤ 600`、`LayoutCount ≤ 11`；**另看** `10-manager-open-sync` 的 `LayoutCount ≤ 6`（"打开那一刻"的真正门禁，见 §23.5）；
   - `a0-probe.mjs` → `onDisable()` 之后**可归属我们的 document/window 监听 = 0、观察器 = 0**；
   - 开→关循环 3 次后监听与观察器数量**回到基线不增长**；
3. §15 的零球 grep 为空（main）；
4. 真机烟测清单（交给用户点，≤5 下）：开管理器 → 开下拉 → 切分组 → 关插件 → 重开。

### 23.3 推 main 之后（回滚窗口内）
1. 真机报告里不应出现 `ResizeObserver loop`；
2. `诊断上传` 关闭时 localStorage 写入 = 0（§22）；
3. 手感异常立即回滚到上一个 main 提交，再排查。

### 23.4 为什么值得做
本轮的三个最大问题——"每行扫 128~243 次宿主状态"、"一次 innerHTML 造 4461 节点"、"关掉插件后仍留 8+5 个监听"——**都不是"感觉卡"能发现的**，必须靠计数器（`Performance.getMetrics`）与"关闭后还活着吗"的反向检查。有了基线数字，以后任何人改动让数字变差都会立刻暴露。

### 23.5 当前基线（v2.35.323）
- 单测 **304/304**（含克隆回归），单独一致性审计 **1/1**。发布浏览器回归 **236/236**，含 8 条行菜单用例。212 本压测的下拉 `qsao` 为 17，主面板冷开新增 456 节点、9 次布局，同步打开 5 次布局。连续开关行菜单三次，监听和观察器均回到基线。停用后插件的 document/window 监听和存活观察器均为零。
- **门禁值（用户 2026-11-30 批复的"实测可守"版本）**：
  - `bench-picker.mjs` → `qsao` **≤ 20**（实测 14 / 热开 6 / 切组 1 / 搜索 1）；
  - `bench-delta.mjs` → `10-manager-open-cold` 的 `nodesAdded ≤ 600`（实测 **468**）、`LayoutCount ≤ 11`（实测 **9**）、`RecalcStyleCount ≤ 16`（实测 **15**）；
  - `10-manager-open-sync` 的 `LayoutCount` **≤ 6**（实测 **5**，这是"打开那一刻"真正的门禁）；
  - `dbg-skeleton.mjs` → `pin/clamp/adaptive` 的 `getBoundingClientRect` **= 1**、胶囊 RO 回声额外布局读 **= 0**；
  - `a0-probe.mjs` → `onDisable()` 之后可归属我们的 document/window 监听 **= 0**、观察器 **= 0**；开→关循环 3 次不增长。
- **首屏 30~40 ms 是浏览器一次性样式热身（第二次打开 5~8 ms），不再作为优化目标**；要真降只能靠"首屏插入更小的东西"或"样式表更少"，两者都动 §11/§13/§14 契约，**必须先问用户**（§12 已同款约定）。

## 24. 视觉隐藏 ≠ 可以隐藏手势热区（v2.35.212）

- **现象**：手机端主面板**无法拖动调整顺序**，一拖就弹出 iOS 的原生选中框（文本被选中、出现放大镜）。
- **根因**：触摸拖动（`src/manager-touch-drag.js`）**只认从 `.wbo-drag-handle` / `.wbo-group-drag-handle` 起手**：
  `const handle = event.target.closest('.wbo-drag-handle, .wbo-group-drag-handle'); if (!handle) return;`
  而用户要求"手机端不显示拖动图标"，我们用 `display:none` 把两个手柄整个隐藏 → 手指永远命不中手柄 → 拖动不启动；`preventDefault()` 也没人调，于是触发了浏览器的默认行为（长按选中）。
- **必须**：
  1. "视觉不显示"只能用**透明度**，不能用 `display:none` / `visibility:hidden` / `pointer-events:none`：`opacity:0` + 保留 18px 宽的可命中区域；
  2. 同时提供**行内长按起手**（260ms，移动 <8px 才生效，超过就当作滚动让位），这样用户不必找那 18px；
  3. 容器上加 `user-select:none` / `-webkit-touch-callout:none`，彻底避免原生选中框；
  4. 单测宿主**没有 `Element` 全局**：手势代码里判断目标用 `typeof target.closest === 'function'`，不要 `instanceof Element`（否则 `ReferenceError` 被吞、测试只是"没触发"）。
- **回归验证**：`tests/manager-touch-drag.test.mjs`（handle 起手 / 取消不落点 / 隐藏或脱离时停止）必须绿；真机上长按任一行可拖动，且不出现选中框。

## 25. 观察器回调只处理"本次变化的节点"（v2.35.213 / 卡顿 M4+M5）

- **现象**：装了第三方世界书增强脚本时，**任何一次点击**都会在 160 ms 后多一段全子树扫描；第三方列表越长越卡。打开条目面板后，宿主每改一次行 class 也会触发一次全量快照。
- **根因**（三处，都是"回调里做全量查询"）：
  1. `src/native-filter/foreign-grouper.js#findRowList()`：`[root, ...root.querySelectorAll('*')]` 逐个 `getClientRects()` + `getComputedStyle()` —— 200 行容器 = 200+ 次强制布局；`groupOneRoot()` 每行还可能线性扫完整张书名表（O(行数×书数)）。
  2. `src/native-filter/enhanced-observer-utils.js#handleEnhancedContainerMutations()`：容器每条 childList 批次都 `getEnhancedOptionNodes(containerEl)`（整树 query）再逐行判收藏按钮。
  3. `src/native-filter.js` 的条目列表观察器：`attributes: ['class','style'] + subtree`，宿主 hover/选中/禁用态每改一次 class 就进回调做全量快照。
- **必须**：
  1. 容器"行列表是谁"只**看两层**、**不调 `getComputedStyle`**（用 `scrollHeight/clientHeight` + 内联 `overflowY`），结果按容器 `WeakMap` 缓存 **250 ms**；
  2. 行文本 → 分组归属在一个 refresh 内用 `Map` 缓存；实际的扫描动作必须 **rAF 之后**才跑，**绝不进 `pointerdown` 同步段**（§3 红线）；
  3. 观察器回调一律**只看 `mutation.addedNodes`**（必要时含 `removedNodes`）：有移除 / 非 childList 类型 → 才退回一次全量；容器整体重建 / 角色变化 / 首次增强 → 允许全量一次；
  4. 结构观察器**不要 observe `attributes`**；真要判断"行变了"，看 `addedNodes / removedNodes` 里有没有条目行（`[data-uid]`、`li.select2-results__option`、`.world_entry`）。
- **回归验证**：`native-picker-window.browser.mjs` 的 `third-party worldbook dropdown gets our group headings without moving its rows`、`enhanced …` 系列、`native-favorites-script.browser.mjs` 必须绿；单测 **254/254**、E2E **128/128**；`§23.2` 的硬指标不退化（qsao ≤20、`10-manager-open-cold` LayoutCount ≤11 / nodes ≤600）。

## 26. 不许往 `window` 上挂"临时协调变量"（v2.35.214）

- **现象**：两个选择器（编辑器 / 全局）同时打开时，在 A 里点"展开分组"，A 的图标和高度有时不跟着变；单独开一个却一切正常。
- **根因**：胶囊展开用 `window.__wboPillsScheduleSync` / `window.__wboPillsGuardUntil` 两个**全局**做跨实例协调。后打开的实例会把先打开的覆盖掉 → A 的点击去调了 B 的 rAF，而 B 的 400 ms 守卫又把 A 的 sync 拦掉。
- **必须**：
  1. 这类"每实例都要一份"的状态一律用 `createPillsSyncState()` 这种**闭包工厂**，实例各持一份；**`window` 上不许再挂新的 `__wbo*` 协调变量**（`__wboFloatingBalls` 与 `__wboLoadedModules` 是登记表契约，不在此列）；
  2. 手机判定统一走 `src/core/env.js#isPhoneLike()`（带缓存，`resize`/`orientationchange` 失效）。**`isNativeMobileSelectMode()` 保留自己的 select2 判定**，只把"手机口径"换成本函数——不要再复制那段 UA 正则；
  3. 搜索框去抖的定时器必须进 `_pendingSearchTimers`，关闭选择器 / popover 时 `clearPendingSearchTimers()`，否则 80 ms 后会对已分离的列表白渲染一页；
  4. `TavernHelper.getScriptTrees()` 这种"读全量脚本源码"的接口必须缓存（`readGlobalScriptTrees()`，5 s TTL + `invalidateScriptTreesCache()`）。
- **回归验证**：`git grep -n "__wboPills" -- src` 只剩注释；`git grep -n "Android|iPhone" -- src` 只剩 `env.js` 一处；E2E **128/128**、单测 **254/254**，`§23.2` 硬指标不退化。

## 27. 折叠分组后顶部两块必须还在视野里；手机拖动只能靠行内长按（v2.35.215）

### 27.1 折叠后"当前角色"被顶出视野（手机世界书选择器）

- **现象**（用户 2026-11-30 真机）：角色聊天 + 2 本已挂载全局 + 剧情分组 → 点收起剧情 → 列表只剩下方的组，顶部「当前角色世界书」要往上滚才看得到。
- **设计理念**（用户原话）：任何情况下顶部都应该能看到「当前角色」和「已开启的全局世界书」。
- **根因**：`src/native-filter.js` 的 `data-mp-toggle` 折叠分支在 `applyPickerListCap()` 之后调了 `scrollContentToItem(listEl, toggleBtn)` —— **主动把被折叠那一组的标题滚到列表顶部**，上面的 `.wbo-mp-bare-sec`（当前角色 / 已全局）自然被顶出去。
- **必须**：
  1. **折叠分支不许再 `scrollContentToItem`**：内容变短后浏览器自己会把 `scrollTop` 夹到合法范围，视觉上就是"往上收"；
  2. 折叠/展开之后都调 `keepLeadingBareSectionVisible(listEl)`：取第一个 `.wbo-mp-bare-sec`，若 `top < listEl.top - 1` 就 `listEl.scrollTop = 0`；
  3. **不要用 `scrollIntoView()`**（会连带滚外层容器）；
  4. 展开分支保留"停在原处"（`listEl.scrollTop = prevTop`）；**整表重建的回退分支必须同样处理**，否则两条路径行为不一致。
- **回归验证**：`tests/feedback-round.browser.mjs` 的 `390x844: folding a group in the worldbook picker keeps the current-character/globals block visible` —— 手机视口 + 2 个 bare 块 + 3 个分组 → 滚到底 → `el.click()` 折叠最后一个分组 → 断言 bare 块 `top >= listTop - 1`、且 `scrollLeft` 不变（无横向抖动）。**注意**：这条用例必须用 `el.click()`，自动化框架的 `clickSelector` 会先把元素滚进视野，那样测不出来。

### 27.2 手机端长按拖不动：`pointercancel` 被吞 + `pointerdown` 里抢手势

- **现象**：iOS 上长按任意一行 0.3 秒后拖动，顺序不变；不再弹原生选中框（那条已修好）。
- **根因**：
  1. iOS 判定为滚动时发 **`pointercancel`**，而手势层只处理了 `pointerup` → 手势卡在"按下过"的状态；
  2. `pointerdown` 里就 `preventDefault()` + `setPointerCapture()` → 浏览器认为你接管了手势，**更容易**发 `pointercancel`；
  3. `pointermove` 的 `preventDefault()` 对滚动无效 —— 只有**非被动 `touchmove`** 能真正拦住 iOS 的滚动接管。
- **必须**（`src/manager-touch-drag.js`）：
  1. 行内长按：`pointerdown` **不** `preventDefault`、**不**抓指针；**260 ms 到点之后**才 `preventDefault` + `setPointerCapture`；
  2. `pointercancel` / `lostpointercapture` → 一律走 `cancel()`（绝不能 drop）；
  3. 长按还在等时：位移 **> 8px** 就放弃并让位给滚动；**< 3px 必须成功起手**；
  4. 长按成功后注册**非被动 `touchmove`** 并 `preventDefault()`，否则 iOS 还是会滚；
  5. 全程打 `pushDiagTrace('drag:down|hold|start|over|drop|cancel')`，真机诊断能直接看出卡在哪一步。
- **回归验证**：`tests/manager-touch-drag.test.mjs` 的 `row long-press arms after 260ms without preventDefault on pointerdown` / `row long-press yields to scrolling when the finger moves more than 8px` / `pointercancel and lostpointercapture abort an armed row drag instead of dropping`。

### 27.3 手机端拖动图标：`display:none`，热区交给长按（§24 的修订）

- **现象**：左侧多出一条空白（用户 2026-11-30）。
- **根因**：为了让隐藏的手柄"还能命中"，CSS 给了 `opacity:0 + width:18px` —— 它在 flex 布局里**占位**，于是左侧空一块。
- **必须**：既然行内长按已经能起手（27.2），手机端就用 **`display:none` 彻底隐藏手柄**，不要留任何宽度。只有"没有长按兜底"的界面才需要保留不可见的可命中区域，而且**不许占布局宽度**（用绝对定位）。
- **回归验证**：`styles/20-manager-lists.css` 里 `[data-wbo-phone] .wbo-drag-handle` 不应再出现 `width` / `opacity`；列表行左侧无额外空白。

## 28. 下拉列表高度：四态枚举（反复回归 7 次以上的教训，v2.35.230 定稿）

**这条在 2.35.197 → 2.35.230 之间反复回归至少 7 次，每次都是"改好了 A、弄坏 B"。动手前先读完本节。**

### 28.1 四态枚举（唯一正确形态，v2.35.230）

| 视图状态 | 判定 | 框高 |
|---|---|---|
| **「全部」+ 无任何组展开** | `!isolated && !expandedSection` | **严格按设置的行数 N**：`rowH × N + 3px` |
| **「全部」+ 第 k 组展开** | `!isolated && expandedSection` | `min((barsAbove + 1) × rowH + min(组内书数, 7) × bookRowH + 8, CAP)` |
| **单组胶囊** | `isolated`（activePillId 是具体分组；**不要数分区数**） | `min(contentH + 2, CAP)`；内容矮就整个撑开 |
| **收起任何组** | `collapsed` | 回到 `rowH × N + 3`（单组视图回到内容高） |

`EXPANDED_ROWS = 7`；`barsAbove = k - 1`（在 `.wbo-mp-sec:not(.wbo-mp-bare-sec)` 里的下标）；`CAP = min(58vh, 480px)`。

**滚动规则（刻意非对称，禁止"统一"）**：
- 「全部」展开且上式 **≤ CAP**（装得下）→ **不滚**；
- 「全部」展开且被 **CAP 截断** → **只滚到该组标题贴列表顶**：`scrollContentToItem(listEl, toggleBtn, { align: 'start' })`，仅展开时；
- **收起任何组** → **绝不滚动**，只 `keepLeadingBareSectionVisible(listEl)`（§27 不变）；
- **单组胶囊** → 保持现有行为（原地展开 + 顶部保护，§28/§29 不变）。

实现位置：`src/native-filter.js#applyPickerListCap(listEl, { isolated, collapsed })`。写进 `--wbo-mp-list-max`，真正的硬上限仍在 CSS（`min(var(--wbo-mp-list-max,480px), 480px, 58vh)`）。`groupCount` 只用于诊断，**不参与判定**：分组视图里若同时渲染「全局世界书」合成块，`groupCount` 会是 2，数它就会误判成多组（v2.35.229 真机 `cap: mode=n-bars groups=2 capPx=163` / `scrollH=244`）。

### 28.2 七次回归的具体死法（别再踩）

1. **用"第 N+1 栏的顶边"量高度** → 分组头是 `position: sticky`，吸附后 `top` 全等于列表顶边，差值塌成 97px（应为 132）→ 只显示 3 行。**高度只能按"高度相加"，不能按 top 差**。
2. **按"数到的栏数"求和** → 某些结构下只数到 3 条，于是只给 3 行的高度。**用 `rowH × N`，不要数元素**。
3. **全局加"内容矮就按内容给高"** → `scrollHeight` 被框住后恒定，N 行的计算再也比不过它 → 「全部」整段不限高（真机 `列表326/326`）。
4. **限高条件里带 `!isTabletViewport()`** → TT 的 pointer/短边判定会抖，判成"平板"时**整段跳过限高**（真机 `限高 未限高(块数7)`）。**只有 `capGroups > 0` 才决定要不要限高**。
5. **折叠时 `scrollContentToItem(list, 被折叠的组)`** → 把该组滚到顶部，上面的"当前角色 / 已全局"被顶出视野；反过来"完全不滚"又会让**被折叠的组标题掉到框外**（单组视图里 N 行的框装不下 3 个块）。
6. **用 `groupCount` 判断单组** → 分组视图同时渲染「全局世界书」合成块时 `groupCount = 2` → 误判成多组、按 N 行封顶（真机 `capPx=163` / `scrollH=244`）。**单组判定只看 `isolated`（activePillId），不看分区数**。
7. **展开后仍落回 `rowH × N`，或 `EXPANDED_ROWS` 还写 6** → 用户看不到书 / 只看到 6 本。展开必须算 `barsAbove + 组头 + min(书数, 7)`，再按 CAP 截断；`Math.max(capGroups, 6)` 这类旧写法不许回来。

### 28.3 必须遵守

1. 四态枚举**分开写在各自分支里**，不许写一个"通用"公式再打补丁；
2. 任何"按内容/按视口"的兜底**只能出现在单组视图分支**；
3. **滚动是刻意非对称的**：收起 → **绝不滚动**（只 `keepLeadingBareSectionVisible`）；展开且装得下 → **不滚**；展开且被 CAP 截断 → **只**用 `scrollContentToItem(listEl, toggleBtn, { align: 'start' })` 把该组标题贴顶。**不许"统一"成同一套逻辑**（v2.35.197→230 反复翻车就源于此）；
4. 改完必须同时验：①「全部」无展开时正好 N 行；② 展开后能看到 7 本书 / 第 5 位组展开后第一本书可见；③ 收起后不滚且「当前角色 + 已全局 + 该组标题」三块可见；
5. 真机诊断里 `限高` 那行是唯一判据：`mode=n-bars` 表示「全部」无展开/收起，`expanded` 表示「全部」有展开组，`css-cap` 表示单组；出现 `未限高(块数N)` 就是又踩了 28.2 的第 3 或第 4 条。

### 28.4 回归验证
- `tests/native-picker-window.browser.mjs` 的 `the all view expands only the first groups…`（N 行封顶）；
- `tests/feedback-round.browser.mjs` 的 `390x844: folding a group in the worldbook picker keeps the current-character/globals block visible`（折叠可见）；
- `tests/feedback-round.browser.mjs` 的 `a group view sizes to its content even when the globals block is present`（分组视图 + 全局块仍按内容给高，v2.35.229）；
- `tests/feedback-round.browser.mjs` 的三条 v2.35.230：`expanding the last group of the all view reveals its books without scrolling` / `expanding a group shows up to seven book rows` / `collapsing a group never scrolls the list`；
- 真机两条：全部 5 行、单组折叠三块可见；展开第 5 位组后第一本书可见。

## 29. 下拉分组折叠：只许一个存储、一套语义（v2.35.228）

> **v2.35.233 更新**：折叠存储按视图拆成两个键（「全部」= `dropdownCollapsed`，单组胶囊 = `dropdownCollapsedSingle`）；本节“渲染与点击必须同一函数、同一语义”的契约不变，只是每条路径现在要带上同一个 `isolated`，详见 §33。

- **现象**（用户 2026-12-01）：手机世界书选择器的「全局世界书 / ★ 已收藏 / 普通分组（如"剧情"）」标题，只有在「全部」胶囊里点得开；切到「剧情 / 全局 / 已收藏」胶囊后点了没反应，或点完只剩一行（「已收藏」尤其明显）。她的收藏恰好就是那两本已全局的书，所以「已收藏」里没有独有条目。
- **根因**：同一个折叠状态被 `settings.dropdownCollapsed` 与 `_isolatedFoldOverride` **两套存储 + 两套 `has()` 语义**同时使用，读写来源还不一致：

  | 位置 | 存储 | `has()` 语义 |
  |---|---|---|
  | 在"别的分组胶囊"里渲染全局块 | `_isolatedFoldOverride` | **展开** |
  | 在"全局胶囊"里渲染全局块 | `settings.dropdownCollapsed` | **折叠** |
  | `data-mp-toggle` 的 `globalsInGroupView` 特例 | `_isolatedFoldOverride` | **折叠** |
  | `data-mp-toggle` 的普通分支 | `settings.dropdownCollapsed` | **折叠** |

  任一次点击只有一半路径被改到，于是"换个胶囊就失效"。
- **必须**：
  1. `settings.dropdownCollapsed[gid]` 是**唯一**折叠状态；`undefined` = 未折叠；`_isolatedFoldOverride`、`_dropdownMemory.isolatedFold`、任何 `globalsInGroupView` 特例**一律不许加回来**；
  2. `isDropdownGroupCollapsed(gid)` / `toggleDropdownGroupCollapsed(gid)` **只接受一个参数**；渲染与点击必须调用**同一个函数、读同一个键**（这是本节的核心契约）；
  3. 「全部」视图"超出展开数默认折叠"只能作为**缺省渲染策略**（没有 saved key 时），一旦用户点击就写入 `dropdownCollapsed`，不许另存状态；
  4. 「★ 已收藏」在"收藏的全是已全局书"时 body 允许为空，但 `is-collapsed` 必须能切换，且 `#wbo-mp-list` 的高度不得塌到只剩一行（`clientHeight >= 2 * rowH`）；
  5. 进入普通分组胶囊时强制展开该组（写 `dropdownCollapsed[gid] = false` 并保存）；合成块（全局/已收藏）不在此列。用户手动折叠仍写同一个键；**关闭面板再打开（同一胶囊）保持折叠**。「全部」视图的超限默认折叠是局部渲染策略，**不写** `dropdownCollapsed`。
- **回归验证**：`tests/feedback-round.browser.mjs` 的四条 `the saved fold toggles in the … view`（全部 / 剧情（普通组）/ 全局胶囊 / 已收藏；每条都是"切胶囊 → `el.click()` 标题 → 展开 → 再点 → 折叠"）；`native-favorites-touch.browser.mjs` 的四视图收藏折叠；`native-mobile-picker-lifecycle.browser.mjs` 的"分组视图里全局块仍可折叠/展开"；`native-picker-window.browser.mjs` 的桌面 Select2 与 enhanced popover 折叠用例。

## 30. 单组高度 / 进入分组强制展开 / 胶囊横向记忆（v2.35.229）

- **现象**（用户 2026-12-01 真机 440×860）：① 点进「文风」普通分组后该组默认折叠（`limit: sections=1 expanded=0 collapsed=1`），进组就是要看内容；② 「全部」显示行数偶发不按设置 5 行（分组视图 `cap: mode=n-bars groups=2 capGroups=5 capPx=163` / `scrollH=244`）；③ 胶囊行手动右滑后关开面板跳回最左；④ 横向滚动时「全部」胶囊跟着滚走。
- **根因**：
  1. `applyPickerListCap()` 用 `groupCount = .wbo-mp-sec:not(.wbo-mp-bare-sec)` 判断单组；分组视图同时渲染「全局世界书」合成块时 `groupCount=2` → 误判多组 → 按 N 行封顶；
  2. 进入普通分组时读 `settings.dropdownCollapsed[gid]`，而「全部」的超限默认折叠曾被写进同一个键；
  3. 移动 picker 的胶囊行 `renderPills()` 每次重建 `innerHTML`，没有写/读横向位置；编辑器与全局共用 `_dropdownMemory.pillBarScrollLeft`；
  4. `.wbo-mp-popover .wbo-pill:first-child { position: static; }` 把「全部」的 sticky 重置掉了。
- **必须**：
  1. `applyPickerListCap(listEl, { isolated, collapsed })`：`isolated` 由 activePillId 是否为具体分组决定（**不要数 `groupCount`**）；单组分支 `px = min(contentH + 2, CAP)`；「全部」无展开/收起为 N 行，有展开组按 §31 的 `barsAbove + 7 本书` 公式；
  2. 移动 picker 进入普通分组胶囊时，若 `dropdownCollapsed[gid]` 为真 → 置 `false` 并保存；合成块（`__globals__` / `__pinned__`）不强制；手动折叠写同一个键，关闭面板再打开（同一胶囊）保持折叠；
  3. 「全部」超限默认折叠只做局部渲染策略，**不写** `dropdownCollapsed`；
  4. 胶囊横向记忆按选择器独立：编辑器 `pillBarScrollLeft`、全局 `globalPillBarScrollLeft`；滚动 **150ms 去抖**写入，打开时 **rAF** 恢复并按 `scrollWidth - clientWidth` 夹取；手动点胶囊同步记忆；关闭前 flush；
  5. 移动 picker 的「全部」胶囊 `#wbo-mp-pills > .wbo-pill:first-child` 用 `position: sticky; left:0; z-index:3; background: var(--wbo-surface)` + 轻阴影；展开态回 static；**不要用 absolute**（会让 `scrollWidth` 少算，横向记忆夹取错误），不要给其它胶囊加 sticky。
- **回归验证**：`tests/feedback-round.browser.mjs` 新增 4 条：`entering a group pill expands that group by default` / `a group view sizes to its content even when the globals block is present` / `pills keep their horizontal scroll between opens` / `the all pill stays pinned while the pill row scrolls`；另跑 §28 两条与 §29 四条。单测 **254/254**；E2E 三文件 **95/95**。

## 31. 展开分组的高度与滚动：四态 + 非对称（v2.35.230）

- **现象**（用户 2026-12-01 真机）：①「全部」里展开某组后列表仍是 N 行（5 行），看不到该组的书；要求展开后能看到约 7 本书。② 被展开的组在第 5 位（最下面那条）时，书落在框外，必须手动往上滚；要求"直接在下面展开、不用滚"，但框高要封顶。
- **根因**：
  1. `applyPickerListCap` 的旧展开分支还在用 `Math.max(capGroups, 6)`，且没有把 `barsAbove` 算进去；展开后仍可能落回 `rowH × N`；
  2. 展开/收起的滚动没有分开：旧代码统一"展开停在原处 / 收起不滚"，无法在 CAP 截断时把展开组标题贴顶。
- **必须**：
  1. 四态枚举（见 §28.1）：
     - `all`（无展开）→ `rowH × N + 3`；
     - `expanded` → `min((barsAbove + 1) × rowH + min(books, 7) × bookRowH + 8, CAP)`；
     - `single` → `min(contentH + 2, CAP)`；
     - `collapsed` → `rowH × N + 3`（单组回到内容高）。
  2. `EXPANDED_ROWS = 7`；`barsAbove` 是展开组在 `.wbo-mp-sec:not(.wbo-mp-bare-sec)` 里的下标；`CAP = min(58vh, 480px)`；
  3. **滚动非对称**：`expanded` 且 `expandedRaw ≤ CAP` → 不滚；`expanded` 且被 CAP 截断 → 只 `scrollContentToItem(listEl, toggleBtn, { align: 'start' })`；`collapsed` → **绝不滚动**，只 `keepLeadingBareSectionVisible`；`single` → 现有行为；
  4. 展开被 CAP 截断时，顶部 bare 块允许暂时离开视野（用户目的是看内容）；**收起后必须立刻恢复**（`keepLeadingBareSectionVisible` + `scrollTop` 夹取）；
  5. 不要把展开/收起"统一"成同一套滚动逻辑 —— 这是刻意的非对称。
- **回归验证**：`tests/feedback-round.browser.mjs` 的三条：`expanding the last group of the all view reveals its books without scrolling` / `expanding a group shows up to seven book rows` / `collapsing a group never scrolls the list`；另跑 §28 两条与 §29 四条。单测 **254/254**；E2E 三文件 **98/98**。

## 32. 诊断菜单定位/手势 + 第三方克隆全局框（v2.35.232）

- **现象**（用户 2026-12-01，main）：① 设置里的「诊断」按钮点了没反应，菜单不弹出；② 第三方优化把全局世界书框变成两个，用户点**下面那个**时没有分组、直接是原生搜索。
- **根因**：
  1. 诊断菜单用 `menu.style.bottom = innerHeight - rect.top + 6` 定位；`rect.top` 为 0/负值（按钮在折叠容器或异常布局里）时菜单被推到视口外。按钮自己的 `pointerdown` 还会先被 document capture 的 outside 处理器关掉，随后 click 又重建菜单 → 第二次点也关不掉。
  2. 15 处 `document.getElementById('world_info')` 在重复 id 时只拿**第一个**；第二个框既没有被过滤/装饰，也没有选中同步。
- **必须**：
  1. **诊断菜单**：先 `document.body.append(menu)` 再量高；优先放按钮上方，上方不够放下方，最后 `left/top` 双轴夹进视口（`bottom:auto`，高度超过视口时 `maxHeight + overflow:auto`）。`openedAt` 150ms 内忽略 outside；按钮自身的 `pointerdown` 一律不关闭，让 click 走"有则关、无则开"的 toggle。
  2. **所有全局框**：`getGlobalSelectEls()` = `#world_info, [id^="world_info"]` + `#WIMultiSelector select` 去重（排除 `world_info_sort_order` 这类单选排序控件）；`isGlobalSelectElement()` 只看 id/多选/`#WIMultiSelector`。
  3. **懒装饰**：`select2:open` 用 `ev.target`（不是 `getElementById`）→ 先 `applyGlobalWorldSelectFilterToSelect(target)`（克隆独立 detached map）→ `enhanceOpenGlobalDropdown(target)` → 打 `data-wbo-global-decorated="1"`。第三个克隆出现时同样在打开时接管。
  4. **选中同步**：document capture 的 `change` 监听所有全局框；按 value / 书名同步其余框的 `selected`，对变化的目标派发**原生冒泡** `change`（§1），用 `_syncingGlobalSelects` 防回环。
  5. **诊断**：`describeRenderTakeover` 追加只读结构计数 `全局框=` / `选择器容器=` / `已接管=`；不读书名。
  6. **不删第三方克隆**：只接管 + 同步，不 `remove()` 别人的 UI。
- **回归验证**：`tests/feedback-round.browser.mjs` 的三条：`390x844: the diagnostic menu is clamped into the viewport and the button toggles it`（先红：第二次 pointerdown+click 后菜单仍存在） / `a duplicated global select is decorated lazily on open`（断言第二个框有 `.wbo-global-group-head`/`.wbo-global-dd-bar`、marker=1、`env` 里 `全局框=2`） / `selecting in one global box mirrors to the other`（A→B、B→A）。单测 **254/254**；E2E 三文件 **101/101**。

## 33. 视图级折叠 / 合成块进入展开 / 已收藏差集 / 恢复胶囊 / 克隆框同款 bar（v2.35.233）

- **现象**（用户 2026-12-01 真机）：
  1. 「全部」展开「文风」→ 切到「文风」胶囊（自动展开）→ 手动折叠 → 切回「全部」，「全部」里的「文风」也变成折叠了。
  2. 普通分组进入会展开，但「全局世界书」「★ 已收藏」进入仍是折叠。
  3. 已收藏 4 本、3 本已全局，只剩 1 行；折叠后只剩标题，要往下滚才看得到别的块。
  4. 右下角偶现「世界书管理 · 点击恢复」胶囊；路径没走 `closeManagerModal` 时残留。
  5. 第三方克隆的第二个全局框只有分组标题，没有顶部分组胶囊行，不能按组筛选。
- **根因**：
  1. `settings.dropdownCollapsed` 被「全部」和单组视图共用；单组手动折叠把 `true` 写进了「全部」的键。
  2. 进入胶囊的强制展开只覆盖 concrete group，两个合成块被排除。
  3. 已收藏 head 用 `allPinned.length` 计数、body 为空时仍渲染空 body；单组高度没有 2 行下限。
  4. `minimizeManagerModal()` 直接建 `#wbo-restore-pill`，只有 `closeManagerModal()` 直接删；其它隐藏路径各管各的。
  5. `enhanceOpenGlobalDropdown()` 每个实例的 bar 是同一份全局 cleanup 删的；克隆的 mounted 判定也读了主框；bar 滚动记忆共用一份。
- **必须**：
  1. **两个折叠键**：`dropdownCollapsed`（全部/混合）与 `dropdownCollapsedSingle`（单组胶囊，含合成块）。`isDropdownGroupCollapsed(gid, { isolated })` / `toggleDropdownGroupCollapsed(gid, { isolated })` 按 `isolated` 选键；渲染与点击必须传同一个 `isolated`。旧数据只在 single 为空时**只读**兜底 legacy，不双向同步。
  2. **进入任何胶囊**（含 `__active_globals__` / `__pinned__`）写 `dropdownCollapsedSingle[gid] = false`，不动 `dropdownCollapsed`；只有手动点标题才写 `true`。手动折叠 provenance 也按视图拆成 `manualFoldAll` / `manualFoldSingle`，别让一个视图的手动折叠把另一个视图强制展开。
  3. **已收藏**：head 计数 = 当前实际渲染行数；差集用 `另有 N 本已在「全局世界书」中` 小字（head 右侧 + body 顶部）；`pinned.length === 0` 时 body 渲染提示，绝不渲染空 body；单组视图 `#wbo-mp-list` 高度至少 `2 × rowH`（`applyPickerListCap` 的 `single` 分支取 `max`）。
  4. **恢复胶囊单一来源**：`_managerMinimized` 是唯一布尔量；`syncRestorePill()` 幂等地建/删。`minimize / restore / close / teardown / visibilitychange / overlay hidden 变化` 都只调它；`isPhoneLike()` 时不建；胶囊自身 `pointerdown` + `click` 都先确认 overlay 仍 `hidden`，否则自删。
  5. **克隆全局框同款**：复用一个 `enhanceOpenGlobalDropdown(globalSel)` 全流程（guard → bar → 标题 → 胶囊点击 → `syncResults`）。bar 插到该实例自己的 `$dropdown`；`_openGlobalDropdownCleanups` 是按 select 的 Map，开克隆只清克隆；滚动记忆主框用 `globalPillBarScrollLeft`、克隆用 `globalPillBarScrollByInstance[instanceKey]`；克隆的 mounted 判定用本框 `option.selected`，不读主框；样式继续用 `.wbo-global-dd-bar` / `[data-wbo-pill]`，不新造 class。
- **回归验证**：`tests/feedback-round.browser.mjs` 的 `fold state is isolated between the all view and a group pill` / `entering the globals pill expands it` / `a pinned-only hint keeps the favorites block visible` / `the clone's pill bar does not clear the primary bar`（并增强 `a duplicated global select is decorated lazily on open`：克隆 bar 的 pill ≥2、点击后可见行数变化）；`tests/native-picker-window.browser.mjs` 的 `no restore pill lingers after the manager is closed`（桌面 + 手机）。先红后绿：旧代码下前四条分别因缺 `dropdownCollapsedSingle`、合成块折叠、已收藏空 body、全局 bar 互相清除而失败。单测 **254/254**；E2E 三文件 **106/106**。

## 34. 只读一致性审计（v2.35.234）

- **入口**：`window.wboAuditConsistency()`（与 `wboBuildDiagnostic` 同级）；实现 `src/native-filter/diagnostics.js#buildConsistencyAudit`。**只读**，不写 settings/DOM。
- **四类**：
  1. 多重身份：同一本书同时出现在当前角色 / 已全局 / 已收藏 / 分组 / 未分组 / 已排除；最多 5 条样本，书名脱敏 `#1 #2`。
  2. 双份状态：`manualFoldAll/Single` 与对应 collapsed 键、`showCharBooks` 与排除列表、`nativeQuickActionsMode` 与实际按钮集合；`dropdownCollapsed` vs `dropdownCollapsedSingle` 的跨视图差异**正常**，只作为 `crossViewDifferences` 信息，不计冲突。
  3. 双实例争抢：单下拉时 `.wbo-global-dd-bar` >1、`#wbo-restore-pill` >1、容器内 `[data-wbo-pill-row]` 重复、bar 滚动记忆键 > 实例数。
  4. 重复注册：`_openGlobalDropdownCleanups` > 打开中的下拉数、观察器存在但生命周期未激活。页面内不能枚举原生监听，`listeners` 保留 `null`，由外部 CDP 探针补。
- **报告**：`诊断收集/一致性审计-v2.35.234.md`（四张表；干净夹具四类 = 0；唯一多重身份是已收藏+已全局的已知重叠）。
- **测试**：`tests/audit/consistency.test.mjs`（干净夹具 0 冲突，1/1）；`tests/audit-consistency.browser.mjs`（同一本塞已全局+已收藏，第 1 类 ≥1，1/1）。这两条**不计入** 254/106 主门禁。
- **不顺手修**：审计只登记，修复由后续批次排期。

## 35. 235-UX：只展开被点中的块 / 差集只一处 / 折叠不低于 N 行（v2.35.235）

- **现象**（用户 2026-12-01 真机复报）：
  1. 进「★ 已收藏」时「全局世界书」块是展开的，多出一整段无关内容。
  2. `另有 N 本已在「全局世界书」中` 在标题栏和 body 各出现一次。
  3. 反复点「已收藏」展开/折叠后，列表塌成 3 行（三个标题）。
- **根因**：
  1. 单组视图里非 active 的 globals 块没有 saved key 时按“未折叠”渲染；进入胶囊只写了 activePillId 的 single 键，但读侧把 undefined 当展开。
  2. 差集提示同时写进 head note 与 body hint。
  3. `single` 分支只把 `px` 下限放在 `2 × rowH`，没有用 N；`max-height` 也不能让短内容撑到 N 行。
- **必须**：
  1. **只展开 activePillId**：单组视图里 `activePillId !== __globals__` 时，globals 块默认 `is-collapsed`，除非 `dropdownCollapsedSingle.__globals__ === false`（用户此前手动展开过）。写入侧仍然只写 `dropdownCollapsedSingle[activePillId]`，禁止遍历写。点击用**渲染态** `wasCollapsed` 调 `setDropdownGroupCollapsed(gid, !wasCollapsed, { isolated })`，不能再用 `toggle…` 从 undefined=false 推出错误方向（否则首次点默认折叠块只会写 true）。
  2. **提示只一处**：head note 带全文 + `title` 属性；body 不再出现同一句。空 body 仍渲染中性行 `暂无未全局的收藏`，不重复差集文案。
  3. **单组高度下限 N 行**：`applyPickerListCap` 的 `single` 分支 `px = min(CAP, max(contentH + 2, rowH × N))`；同时写 `--wbo-mp-list-min`，CSS `min-height: min(var(--wbo-mp-list-min,0px),480px,58vh)`。只靠 `max-height` 无法让短内容撑高。
- **验收**：`entering the favorites pill keeps the globals block folded` / `the pinned hint appears once` / `toggling favorites repeatedly never shrinks the list below N rows`；先红后绿（v2.35.234 上分别失败：globals 未折叠、提示节点=2、折叠后 63px < 5×31）。单测 **254/254**；E2E 三文件 **109/109**。

## 36. 桌面 D0 探针 / 克隆 bar / 合成视图徽章 / 进组写 single（v2.35.236）

- **现象**（用户真机 v2.35.235）：
  1. 第三方克隆全局框仍是“只有分组标题、没有胶囊行”，无法按组筛选；D0 探针实测 `bars=0, pills=0, groupHeads=1, rows=37`。
  2. 桌面「已收藏」里出现原分组头（如「文风」），还能展开/折叠。
  3. 桌面 Select2 点进分组后仍是折叠的（手机已展开）。
- **根因**：
  1. `isGlobalSelectElement()` 只认 `#world_info` / `id^="world_info"` / `#WIMultiSelector`。第三方克隆换了 id 且挂在容器外 → `select2:open` 不接管 → 只留下原生 `<optgroup>` 标题。另一个风险是 `resultsWrap.parentElement` 被第三方重排后 bar 插到游离节点。
  2. 桌面编辑器在 pinned 视图只按 `wbo-dd-pin-hidden` 过滤，原分组 LI 与组头仍保留；没有行内 origin 徽章。
  3. 编辑器/全局/增强弹层的 pill click 只写了 `_activePillGroupId`，没有写 `dropdownCollapsedSingle`，读侧仍按折叠渲染。
- **必须**：
  1. **D0**：`window.wboAuditDropdowns()` 只读返回 `[{dropdownId,bars,pills,groupHeads,rows}]`；`dropdownId` 用 `data-wbo-dd-instance`（装饰时递增分配）。同时把同一数组挂到 `wboAuditConsistency().dropdowns`。判定：`groupHeads>0 && bars===0` = 只插标题没建 bar。报告 `诊断收集/桌面下拉审计-v2.35.236.md`。
  2. **D1**：`looksLikeWorldbookMultiSelect()` 用“多选 + 选项命中当前世界书名/分类表”兜底认克隆；`getGlobalSelectEls()` 补扫 `select[multiple]`；`insertDropdownBar()` 以该实例 `$dropdown` 为根插入并回退到 dropdown 根，禁止只用 `resultsWrap.parentElement`。
  3. **D2**：桌面 `__pinned__` / `__globals__` 合成视图**从 DOM 移除**分组头（`li._wboSyntheticHead` 暂存，离开视图 `prepend` 还原；只隐藏会被 `display:flex !important` 压回来）。每行在 `.wbo-s2-right` 前插 `<span class="wbo-origin-badge">分组名</span>`；样式复用 `.wbo-s2-badge`，不新造配色。离开合成视图移除徽章。
  4. **D3**：桌面两条 Select2 pill 路径（编辑器 / 全局）进入非 ALL 胶囊时，若该 gid 不在 `manualFoldSet(true)`，写 `dropdownCollapsedSingle[gid]=false` 并重渲染；与手机同键同规则。点击 active 胶囊回 ALL 时不写。增强弹层不走这条（它自己的 pill 切换已有独立语义，v2.35.236 实测加进去会打乱它的折叠手势）。
- **验收**：`a third-party global clone outside the known containers gets the same filter bar`（D0+D1）/ `desktop 已收藏/全局视图 hide group heads and put the origin on each row`（D2）/ `1280x860: global Select2 picker entering a group writes the single store and expands it`（D3）；原 `1280x860: Select2 picker expands a folded group on entry…` 改为新语义。先红后绿：D1 `bars:0`、D2 `heads:2/badges:0`、D3 `aria-expanded=false/singleKeys=[]`。单测 **254/254**；E2E 三文件 **112/112**。

## 37. 克隆下拉零操作采样 / 六因兜底 / 徽章不省略 / 两块左对齐（v2.35.237）

- **现象**（用户 v2.35.236 复报）：
  1. 用户不该被要求开 F12；克隆框仍可能只有标题没有胶囊条，且有挂载时连标题也没有。
  2. 普通下拉徽章把 4 字分组名截成「剧…」。
  3. 手机「全局世界书」与「★ 已收藏」两块的行文本左边缘不齐。
- **根因**：
  1. 诊断只在用户手动调用 `wboAuditDropdowns()` 时才有；克隆的组数据可能只来自本框 option，挂载过滤后为 0。
  2. `.wbo-origin-badge` 继承了普通 badge 的 `white-space:nowrap/overflow:hidden/text-overflow:ellipsis`。
  3. 顶部 bare 块行 `padding:0 8px`，普通块行 `padding-left:18px`，文本左差 10px。
- **必须**：
  1. **C0 采样**：`select2:open` / `select2:close` 都写 `_dropdownOpenLog`（最近 **20** 条），字段 `{at,phase,instanceId,isPrimary,bars,pills,groupHeads,rows,groups,hasGroupsData,clipped,rebuilt,reason}`。`wboBuildDiagnostic('dev')` 增加 `dropdownLog`；`env` 增加一行 `下拉 N个: 主[bar../pill../head../row..] 克隆[...]`（<1 KB）。详细上传走 `dev`，用户零操作。
  2. **C1 六因**：`noGroups` 用全量分类兜底；`noWrap` 用 `.select2-results` 自身插入；`notInserted` 断言 bar 的 `closest('.select2-dropdown')` 是当前实例并搬回；`clipped`（高度<12 或被 overflow 裁）把 bar 移到 dropdown 顶栏；`rebuiltAfterOpen` 用 `MutationObserver` 只重挂 bar；`mountFilter` 时分组条只看分类、不看可见行。`dropdownLog.reason` 用 `noGroups|noWrap|...` 记录命中项（干净为 `ok`）。纯判定在 `src/native-filter/dropdown-audit.js#classifyDropdownCauses()`。
  3. **C2**：`.wbo-origin-badge` 允许两行（`white-space:normal;line-height:1.2;max-width:8em`），`overflow:visible;text-overflow:clip`，禁止省略号；普通 badge 仍可截断。
  4. **C3**：`#wbo-mp-list { --wbo-row-indent: 18px; }`；普通块与 bare 块的行都用同一个 `padding-left:var(--wbo-row-indent,18px)`；两块首行文本 `left` 差 ≤1px（实测 0）。
- **验收**：新增 3 条 E2E：`a clone with no group options keeps the group bar and logs noGroups`（同时断言 env 含「下拉」且 <1 KB、dev `dropdownLog` ≤20）/ `long origin badges show the whole four-character group name` / `globals and favorites rows share the same first-text left edge`；克隆六因单测 `tests/clone/237.test.mjs` 7/7（单独）。单测 **254/254**；E2E 三文件 **115/115**。

## 38. 胶囊条插错容器 / 被裁：固定直接子节点 + open 自检（v2.35.238）

- **现象**（用户诊断 v2.35.237）：`instanceId dd-2 isPrimary=true bars=1 pills=8 groupHeads=2 groups=7 reason=notInserted clipped=true rows=4` — 条建出来了，但插到了别的容器且被 `overflow` 裁到 0；**原本正常的主框条也消失**。
- **根因**：237 的 `insertDropdownBar()` 先信任 `resultsWrap.parentElement` / 把 bar 塞进 `.select2-results`，克隆或第三方重排后 `bar.closest('.select2-dropdown')` 不是当前实例；外层 `overflow:hidden` 把高度裁成 0。`notInserted` 只记录没修复。
- **必须**：
  1. **插入点固定**：`ensureDropdownBar(dropdownEl, resultsWrap, barEl)` 首选 `dropdownEl.insertBefore(bar, .select2-results)`，兜底 `dropdownEl.prepend(bar)`，再失败记 `impossible`。禁止塞进 `.select2-results` 内部或 `resultsWrap.parentElement`；主框/克隆共用这一个函数。
  2. **样式**：`.wbo-global-dd-bar { position:static !important; flex:0 0 auto !important; max-height:none !important; overflow:visible !important; }`；函数内同时把 bar 的内联 `position/flex/max-height/overflow` 写安全；dropdown 或其直接父级 `overflow:hidden` 时改为 `visible`。禁止 `position:absolute`。
  3. **每次 open 自检**：测量 `barH`、`barInDropdown`（`bar.closest('.select2-dropdown') === dropdownEl`）、`barVisible`（`barH>=12 && display!=='none' && visibility!=='hidden'`），写进 `dropdownLog`。`barInDropdown===false` 或 `barVisible===false` 时**当场重插一次**，`reason` 写 `reinserted`；仍失败写 `impossible`。`reinserted` 只在 open 快照出现一次，close 不重复。
  4. **`notInserted` 退役**：诊断里不得再出现；保留 `noGroups` / `noWrap` / `clipped`（真裁切）/ `reinserted` / `impossible`。
  5. 桌面编辑器 filter bar 与全局 `.wbo-global-dd-bar` 都走 `ensureDropdownBar()`；UI 不能出现两份插入逻辑。
- **验收**：`the primary editor and global bars stay inside their own dropdown`（height>=24、pills>=2、closest 正确）/ `the cloned global bar also has height, pills and ownership` / `a reopened dropdown survives an overflow:hidden wrapper and keeps the bar visible`；克隆审计单测 `tests/clone/237.test.mjs` 8/8（六因 + impossible + clean）。单测 **254/254**；E2E 三文件 **118/118**。

## 39. bar 可见但不在下拉里：唯一挂载 API + 单条 + 父链日志（v2.35.239）

- **现象**（用户诊断 v2.35.238）：`dd-2 isPrimary=true bars=1 pills=8 barH=34 barVisible=true barInDropdown=false reason=impossible`。条有 34px、可见，但父链里没有当前 `.select2-dropdown`，被挂到了别的容器（另一条下拉 / `.select2-container` / body）。
- **根因**：238 的 `ensureDropdownBar()` 失败时只重插一次，没有把“父节点断言”作为唯一成功判据；`impossible` 仍可能留下一个已挂到别处的 bar。
- **必须**：
  1. **唯一挂载 API**：`src/native-filter/bar-mount.js#mountBarIntoDropdown(dropdownEl, bar)`。顺序固定：`.select2-results` 是直接子节点 → `insertBefore(bar, results)`；否则 `prepend(bar)`；插完断言 `bar.parentElement === dropdownEl`，不满足再 prepend；仍不满足 → `bar.remove()` 并返回 `impossible`，**不渲染**。
  2. **禁止** append 到 `document.body` / `.select2-container` / `.select2-results` 内部（除非 prepend 也失败）/ 另一个 dropdown / 缓存旧节点。
  3. **全页最多 1 条**：`ensureDropdownBar()` 挂载成功后调用 `removeOtherGlobalBars(bar)`；`impossible` 时移除当前 bar 并清空所有 `.wbo-global-dd-bar`（宁可 0 条，也不要飘到别人家里）。
  4. **按 dropdownEl 回收**：`_openGlobalDropdownCleanups` 的 key 改为 dropdownEl（cleanup 上带 `selectEl` 供反查）；`select2:close` 必须 `bar.remove()`。
  5. **日志**：`dropdownLog` 增加 `dropdownId`（`dropdownEl.id || className`）与 `barParentChain`（向上 3 层 `tag#id.class`）；配合 `barH/barInDropdown/barVisible` 一次看出 bar 跑到哪。
- **验收**：`tests/clone/239.test.mjs` 3/3（有 results / 无 results / 拒绝挂载时移除 stray）；`opening the clone leaves exactly one bar and it belongs to the clone dropdown` / `the dropdown log carries barParentChain and dropdownId`；关闭后全页 bar = 0。单测 **254/254**；E2E 三文件 **120/120**。

## 40. groups=0 但标题有 7 个：分组源必须与标题同一快照（v2.35.240）

- **现象**（用户诊断 v2.35.239）：`bars=0 pills=0 groups=0 groupHeads=7 rows=142 hasGroupsData=true reason="noGroups|impossible"`。不是插入点问题，是 `readGroups()` 返回 0 组。
- **根因**：`readGroups()` 从当前 `<select>` 的 option 计数（克隆只渲染已挂载 option / 已挂载集合时得到 0 组），而标题插入读的是 `_latestClassification.orderedSections`；两处各自读，必然可能一个 0 一个 7。
- **必须**：
  1. **唯一分组源**：本次 open 只读一次 `_latestClassification.orderedSections`，经 `orderSectionsForExternalDropdown()` 得到 `groupSections`；`readGroups()` 与 `layoutGlobalGroupRows()` 都只用这个常量。禁止从 option / 已挂载集合 / `mobileGlobalNames` 推导组。
  2. **纯投影**：`src/native-filter/group-source.js#groupsFromSections()`；排除 `pinnedBooks`（收藏是独立合成组），空组不生成胶囊。
  3. **fromHeads 兜底**：每个标题带 `data-wbo-group-id` / `data-wbo-group-label` / `data-wbo-group-count`。若 `groups.length===0` 且已有标题，`groupsSource='fromHeads'`、`groupsSourceMismatch=true`，用 `groupsFromHeads()` 反推并重建胶囊；标题插入后 bar 缺失且标题 ≥2 个时立即 `renderBar()`。
  4. **显示规则**：`barEl.hidden = groups.length < 2`；≥2 组（含 fromHeads）必须显示，只有 1 组才允许隐藏。日志新增 `groupsSource` 与 `barHiddenReason`；`groupsSourceMismatch` 允许出现，但必须伴随 `fromHeads` 且 bar 可见。
- **验收**：`tests/clone/240.test.mjs` 2/2（7 组投影 / fromHeads 反推）；`mounted globals do not empty the group source` / `group pills and inserted headings share one classification snapshot`；E2E 日志不得出现 `noGroups` / `impossible`。单测 **254/254**；E2E 三文件 **122/122**。

## 41. 242-selfcheck：groups=0 的真因是 `section.books` 为空，不是 mountFilter（v2.35.242）

- **自证夹具**：7 个 `orderedSections`（只带 id/name，`books` 为空）+ select 里仅 2 本已挂载书 + rows≈141。
  - `groupsRaw=7`、`groups=0`、被丢弃 id 为全部 `g-0..g-6`；
  - HEAD v2.35.240 的 `groupsFromSections()` 同夹具输出 0 组。
- **执行丢弃的旧源码**（`HEAD:src/native-filter/group-source.js`）：
  ```js
  const count = books.filter((book) => {
      const name = typeof book === 'string' ? book : (book?.name || book?.title || '');
      return !excluded.has(name);
  }).length;
  if (count <= 0) return null;   // 7 组在这里被全部丢弃
  ```
  它原本想过滤“只含收藏书的组”，但字段名与 `classify.js` 的 `realName/primaryTitle` 对不上，且 `section.books` 为空时 `count` 恒为 0。
- **独立根因**：`orderedSections[].books` 在该时刻为空/未进桶，计数恒 0，`count <= 0` 丢掉 7 组；**不是 `mountFilter`，也不是已挂载/option 集合**。A 的“过滤器把组滤空”方向对，但 `mountFilter` 的具体归因不对。
- **修复边界**：只改 `readGroups` 的过滤——`groupsFromSections` 仅保留 `books.length > 0`；`groupsRawFromSections` 保留过滤前快照；过滤为空时 bar 用 `groupsRaw`；`bar.hidden` 看 `groupsRaw` / 兜底组数；日志 `groupsRaw` / `groupsFiltered` / `filterDropped`；`mountFilter` 概念删除。插入点（`insertBefore/prepend`）不动。
- **回滚口径（未触发）**：若仍失败才只取 `v2.35.235(d4b1a37)` 的 bar 相关函数；232~235 的诊断菜单、克隆接管、视图折叠、已收藏差集、恢复胶囊必须保留。
- **验收**：`tests/clone/242.test.mjs` 2/2（raw7/groups0/dropped7；books 有 7 组保留）；单测 **254/254**；E2E 三文件 **124/124**。

## 42. 真机 `$dropdown[0]` 是 `.select2-container`：所有权断言必须看解析后的节点（v2.35.243）

- **真机证据**：`dropdownId = "select2-container … select2-container--open"`；`bars=0 / barH=34 / barVisible=true / barInDropdown=false / reason=noGroups|impossible`。`$dropdown[0]` 不是 `.select2-dropdown`，旧 `measureDropdownBar()` 的 `closest('.select2-dropdown') === dropdownEl` 永远 false，`ensureDropdownBar()` 判 impossible 并删条；238~242 全部如此。
- **必须**：
  1. **唯一解析函数**：`bar-mount.js#resolveDropdownNode(el)`；`$dropdown[0]` 的所有入口（编辑器/全局增强、cleanup、record、audit、徽章同步、ensure）都先解析到内部 `.select2-dropdown`。
  2. **所有权**：`barOwnsNode = barEl.parentElement === dropdownNode`；`barInDropdown` 同值；`impossible` 只在 `mount.ok===false` 出现，挂载成功但被裁只记 `clipped`，不许删条。
  3. **挂载兜底**：`.select2-results` 的父节点若是 dropdownNode 的直接子节点，插在那个父节点之前；否则 prepend；插完仍断言 parent。
  4. **byName 计数**：`orderedSections` 只给 id/名字/顺序，胶囊数字从 `_latestClassification.byName` 按 groupId 聚合；日志 `pillLabelsSource`；books 为空时不许显示「文风 0」。
  5. **日志**：`dropdownRawClass` / `dropdownNodeClass` / `barOwnsNode` / `pillLabelsSource`。
- **红夹具**：把真实 `.select2-dropdown` 包进 `.select2-container` 并把 `inst.$dropdown[0]` 指向容器；旧代码全局条父节点 false、编辑器等待超时。新代码 bars 存在、`pills>=2`、300ms 后仍在、无 impossible。
- **验收**：`tests/clone/243.test.mjs` 3/3；E2E 三文件 **126/126**；单测 **254/254**；§23.5 指标 `qsao 14/6/1/1`、cold `LayoutCount 9 / nodes 468`、sync `5`、a0 live 0。

## 43. 244 F5：两块行文本按「标题 left」对齐，inlineSub 只改副标题（v2.35.244）

- **现象**：237 C3 只给手机 picker 加了 `--wbo-row-indent:18px`，并在合成种子量 `.wbo-mp-row-title`；快捷面板 / 桌面 / 带前置徽章的行没有覆盖，真机仍不齐。
- **必须**：
  1. **判据改 title left**：两块必须走同一个行模板、同一个 title 容器；`.wbo-mp-row-title` / `.wbo-s2-title` 的 `padding-left`/`margin-left` 归零，left 由外层 `.wbo-mp-row` 的 `--wbo-row-indent` 统一提供一次。
  2. **inlineSub 只改副标题**：模板不再把 `is-inline-sub` 加到 `.wbo-mp-row-text`；删除该类的 `display/flex-direction/gap` 覆盖，`.wbo-mp-row-text` 保持 `display:flex; gap:6px`。`.wbo-mp-row-sub.is-inline` 只负责副标题。
  3. **桌面 title 第一**：`.wbo-s2-main > .wbo-s2-title` 前不许有任何元素；`syncRowTitles()` 发现被插到后面时把 title 移回 `firstElementChild`。
  4. **只读几何**：`nativeEntries.rowGeometry` 对最后打开的下拉取 globals / favorites / 第一个普通组第一行：`titleLeft` / `rowPadLeft` / `textPadLeft` / `rowH`，取整。
- **验收**：E2E 三个 surface（手机 picker / 快捷面板 / 桌面）|diff| ≤1，标题必须是 text 容器第一个元素；手机/桌面同时断言 `rowGeometry` 两块 titleLeft 差 ≤1。单测 **254/254**；E2E 三文件 **128/128**；行高 32/36 与胶囊 class 契约不变。

## 44. 下拉高度改为「内容适配 + 行数上限」（用户 2026-12-01 定；**取代 §28.1 的折叠行与 §35 U3 的下限**）

- **现象**（用户真机，电脑普通下拉截图）：切到「全局世界书」胶囊、里面只有一个**已折叠**的分组头时，框体仍保持一大片空白（约 400px），下面什么都没渲染。手机 picker 同样：全局（闭合）+ 已收藏只占 3 行，却按 N=5 留 2 行空白；只有「全局世界书」一个折叠头、没有当前角色行时，下面空 4 行。
- **根因**：
  1. 手机 `applyPickerListCap()` 的四态里 `all` / `collapsed` 写死 `rowH × N + 3`，`single` 又按 v2.35.235 加了「不低于 N 行」的下限 —— **N 行被当成目标值**，不是上限；
  2. 桌面 select2 下拉**没有任何高度控制**（`applyPickerListCap` 只服务 `#wbo-mp-list`），高度交给宿主/第三方 CSS，所以内容再少也留白。
- **必须（新契约：一个公式 + 一个例外；四态枚举作废）**：
  1. `contentH` = **逐块高度相加**（`Σ` 组头 + 可见行），**不许用 `scrollHeight`**（被框住后恒定，§28.2 第 3 条）。
  2. `H = min(CAP, rowH × N, contentH + 2)` —— 内容多高就多高，**N 只是上限**；`CAP = min(58vh, 480px)` 保留。
  3. **唯一例外**：某组处于展开态时，`H = min(CAP, (barsAbove + 1) × rowH + min(组内书数, 7) × bookRowH + 8)`（§31 不变）。
  4. **点击塌行**：折叠 / 收起后必须重算并**立即缩小**；收起**依然不滚动**（§28 非对称滚动规则不变，只改高度来源）。
  5. **取消所有下限**：v2.35.235 的 `clientHeight >= rowH × N` 断言**作废**（改为"折叠后高度必须变小、且 ≤ N 行"）。
  6. **桌面必须同样生效**：`syncResults()`/`layoutGlobalGroupRows()` 之后，把 `max-height` 写到当前下拉的滚动容器（`.select2-results`），并把该容器与 `.select2-dropdown` 的 `height` 归 `auto`（宿主/第三方写死 `height` 也要覆盖）；`H` 同公式。**不许**给 bar 或行加 `position:absolute`。
  7. **诊断**：`限高` 行改记 `mode=fit|fit-n|expanded|css-cap`、`contentH`、`boxH`、`rowH`、`N`、`capPx`，并加 `hostCss`（`.select2-results` 与 `.select2-dropdown` 的 computed `height`/`max-height`），留白属于谁一眼看得出。
- **回归验证**：
  - 手机 picker：单组 3 行内容 → `clientHeight ≈ 3 行`；只有 1 个折叠头 → `≈ 1 行`；展开某组 → 回到 §31 公式；收起 → 高度变小且不滚动。
  - 桌面：`全局世界书` 胶囊里只有一个折叠头 → `.select2-results` ≈ 一行 + 余量，无空白；切回「全部」→ 内容适配且不超过 N 行。
  - §28 的「折叠不滚」「展开被 CAP 截断才滚」不变；§29/§30/§33 的折叠键与胶囊记忆不变。

## 45. 245 高度/说明/缩进落地（v2.35.245）

- `applyPickerListCap()` 已按 §44 重写：`contentH` 逐块相加（组头 + 可见行/提示），`H=min(CAP,rowH×N,contentH+2)`；`--wbo-mp-list-min` 删除，CSS `min-height:0`；展开组仍走 §31。
- `applyDesktopResultsFit()` 在全局 `syncResults()` 与 editor `decorateGroupItems()` 后调用；同一 H 同时写 `.select2-results` 与 `.select2-results__options`（important），`.select2-dropdown` 的 height/max-height 归 auto/none，禁止 absolute。
- 已收藏说明抽成 `pinnedGlobalsNote()`（mountedPinnedTotal），「全部」与 isolated 标题共用；普通下拉原有 note 不动。
- 桌面行缩进统一 `--wbo-s2-row-indent`（12px），nested `<ul>` padding 归 0；夹具必须含 optgroup。
- **回归**：手机 3 行内容 / 折叠头 1 行 / 折叠缩小不滚；桌面折叠头、rowPadLeft 相等、已收藏说明；单测 254/254、E2E 132/132。

## 46. 展开态只认折叠存储；第三方自建全局下拉的真实结构（v2.35.246）

### 46.1 高度判据不许读 DOM class
- **现象**（用户真机 v2.35.245）：手机普通下拉点进「已收藏」，收起再展开 → 只剩 3 行，要手动滚。
- **根因**：`applyPickerListCap()` 与桌面 fit 都用 `section.classList.contains('is-collapsed')` 判展开态；点击后 **class 落地与高度重算的先后顺序不稳定**，重算若跑在 class 更新前就落回 `fit`，`contentH` 量到的是收起态内容 → 高度被压成几行。
- **必须**：
  1. 展开态一律用**渲染用的同一套折叠存储**：`isDropdownGroupCollapsed(gid, { isolated }) === false`（§29/§33 的键），**禁止**以 DOM class 为判据；
  2. 高度重算只允许发生在**本轮渲染完成之后**（rAF 或渲染函数末尾按顺序调用），重算前不读布局；
  3. **守卫**：存储说该组展开、但首帧 `bookRows.length === 0` 时，仍按"展开"分支给高度（`contentH` 兜底），**不许**落回 fit；
  4. 用户点收起 → 走 fit 且立即缩小（§44）。

### 46.2 第三方自建全局下拉（「柏宝箱」v1.2.0，已读 `dist/index.js`）
它把原生 select 的 select2 显示层 `display:none`，换成自建 `role=button` 的 display div；点开时新建一个 div listbox：

```
<div class="…wi-global-selector-dropdown">        ← 每次打开新建，flex column
  <div class="…wi-global-selector-search-box">     ← input.…-search + button.…-search-clear
  <div class="…wi-global-selector-options">        ← flex:1; overflow-y:auto；行在这一层
      <div class="…wi-global-selector-option" role="option" data-value=…>书名</div>
      （无结果时是 div.…wi-global-selector-empty）
```

- 行**没有分组**、平铺；点行只切 `option.selected` 并重绘 chips；搜索每次 `input` 都**整体重建** `-options` 的行。
- **我们的 foreign-grouper 覆盖不到**：`findRowList()` 只看 root 与直接子元素两层，真实行列表在第三层（`dropdown > options > option`），而且没有胶囊条。
- **必须**：
  1. 只按**语义片段**定位（前缀脱敏）：dropdown=`[class*="-wi-global-selector-dropdown"]`、列表=`[class*="-wi-global-selector-options"]`、行=`[class*="-wi-global-selector-option"]`（排除 `-options` / `-search*` 结尾者）；
  2. 组归属用行文本 → `_latestClassification.byName`（沿用 foreign-grouper 的缓存）；≥2 组才插；
  3. 插**分组标题 + 胶囊条**（复用 `.wbo-dd-filter-bar` / `[data-wbo-pill]`，另加 `.wbo-foreign-dd-bar` 便于回收），位置在 `-options` 之前、`-search-box` 之后；
  4. **搜索态不分组**：`input.…-search` 非空时移除我们的标题与条，交回它自己平铺；
  5. 行重建后**幂等重插**：只对该 `-options` 挂 `childList` 观察器（不看属性、不扫子树），rAF 合并；关闭时清标题、清条、断观察器；
  6. 过滤只改**该容器**的行可见性（`wbo-foreign-pill-hidden`），**不移动行、不代理点击、不写 settings、不删第三方节点**。
- **回归验证**：同构夹具（dropdown > search-box + options > N 行）断言条存在、`pills>=2`、点组只显示该组、搜索有词时条消失、关闭无残留；单测覆盖行→组映射与幂等重插。

## 47. 高度第三版：默认行数 手机6/桌面8；「全部」严格 N 行；算出值必须等于实际值（v2.35.247）

- **现象**（用户真机 v2.35.246 两份诊断）：①电脑默认显示 5 行；②手机「全部」显示一大堆；③同一场景点「已收藏」只有 3 行、「全局」只有 4 行；④第三方全局框出现胶囊条后**只露出一窄条**。
- **证据**（`diag:1796070993420-bf33bcbf`，手机）：
  ```
  cap: state=expanded isolated=false groups=8 capGroups=5 rowH=32
       px=290 contentH=288 barsAbove=0 bookCount=0 expandedRaw=290
       listH=98  containerH=452  pxEffective=290
  外层: listH=290 scrollH=295 sections=7 collapsed=7 expanded=0
  ```
  → 「全部」里 7 个折叠头 `contentH=288` 被当成高度（≈9 行）；列表实际只有 **98px≈3 行**，而诊断记 `pxEffective=290`：**字段比现实乐观**。
- **必须**：
  1. **默认行数**：手机 **6**、桌面 **8**（`allGroupsExpandLimit` 默认值 + 设置文案 + `resolved` 三处同步）。
  2. **「全部」无展开 = 严格 `rowH × N + 3`**，**不许 fit**；fit 只用于 `isolated`（单组胶囊）与 `collapsed`。§44 的 fit 适用范围到此收窄。
  3. **算出值必须等于实际值**：写完高度后回读 `clientHeight` 作为 `pxEffective`；`|pxEffective − px| > 2` 记 `clampedByContainer=true` 并写 `containerH`；`#wbo-mp-list` 设 `flex:0 0 auto`（或显式 `height`）避免被父 flex 压扁。
  4. **第三方 listbox**：插入 bar/heads 后重设该 dropdown 的 `max-height/min-height`（H = 行高 + bar + 标题），下一帧回读 `boxH`；`-options` 保持 `flex:1 1 auto; min-height:0`。
  5. **状态机自洽**：`cap.state==='expanded'` 必须伴随 `bookCount ≥ 1`；`cap` 与 `dropdownLimit.expanded/collapsed` 同一函数产出。
- **回归验证**：手机「全部」严格 6 行、桌面严格 8 行；单组/收起 = `min(N, 内容)`；`pxEffective ≈ px`；第三方框 bar + 标题完整可见；诊断四项（`px/pxEffective/containerH/clampedByContainer`）可读。
