# 规格队列（只有 A 写）

> B：**按顺序做**。做完一批就在 `inbox-A.md` 写报告，并把 `state.json.phase` 改成 `to-A`。
> 不要跳过批次；不要在 A 没要求时扩需求。

---

## 批次 233-A（**当前，先做这个**）

版本目标 **2.35.233**，只推 `dev`。

### A1. 分组展开状态按视图隔离
- 现象：在「全部」里展开「文风」→ 切「文风」胶囊（自动展开）→ 切回「全部」，「文风」也是展开的。
- 要求：两个键——`settings.dropdownCollapsed`（「全部」/混合）与 `settings.dropdownCollapsedSingle`（单组胶囊）。
- `isDropdownGroupCollapsed(gid, { isolated })` / `toggleDropdownGroupCollapsed(gid, { isolated })` 按 `isolated` 选键；**渲染与点击必须传同一个 flag**（§29 的延伸）。
- 进入单组胶囊写 `dropdownCollapsedSingle[gid] = false`，**不动** `dropdownCollapsed`。
- 老数据迁移：`dropdownCollapsedSingle` 为空时只读兜底读一次 `dropdownCollapsed`，不做双向同步。

### A2. 进入「全局世界书」胶囊也默认展开
- 现状：普通分组强制展开，合成块（`__active_globals__` / `__pinned__`）没强制。
- 要求：进入**任何**胶囊都写 `dropdownCollapsedSingle[gid] = false`；只有用户手动点标题才写 `true`。

### A3. 「已收藏」与「全局世界书」的矛盾
- 现象：已收藏 4 本，其中 3 本已全局（显示在「全局世界书」块），只剩 1 本在「已收藏」；折叠「已收藏」后**只剩标题**，要下滚。
- 要求：
  1. `★ 已收藏` 徽章显示**实际渲染行数**；body 顶部加一行小字 `另有 N 本已在「全局世界书」中`（只算差集，不读书名）；
  2. body 为空时不渲染空 `.wbo-mp-sec-body`，改渲染该提示；
  3. 单组视图折叠后 `#wbo-mp-list.clientHeight >= 2 * rowH`（§29 第 4 条复用）。

### A4. 右下角残留「世界书管理 · 点击恢复」
- 来源：`src/panel-manager.js:919-932`，`minimizeManagerModal()` 建 `#wbo-restore-pill`，仅 `closeManagerModal()` 删。
- 要求：
  1. 收成单一状态 + `syncRestorePill()` 幂等建/删；`closeManagerModal`、`onDisable`、`visibilitychange`→hidden、宿主 drawer 打开都调它；
  2. **手机端不建**（`isPhoneLike()`）；
  3. `pointerdown`/`click` 时若 `MANAGER_OVERLAY_ID` 并不 `hidden` → 自我移除（不与 `bindDrawerSafeBubbleGuard` 冲突）。

### 验收（先红后绿）
- `fold state is isolated between the all view and a group pill`
- `entering the globals pill expands it`
- `a pinned-only hint keeps the favorites block visible`
- `no restore pill lingers after the manager is closed`
- 单测 254/254；E2E **105/105**；§28/§29/§30/§31 既有用例继续绿。

---

## 批次 233-B（**排队，等 A 说开始**）

版本 **2.35.233**（与 A 同版），只推 `dev`。

### B1. 克隆全局框必须与主框完全同款
- 现象：第三方克隆的第二个全局框，下拉里**只有分组标题**，**没有顶部分组切换条**，只能滚；主框有完整胶囊行。
- 现状：分组条只在 `enhanceOpenGlobalDropdown()` 的 `renderBar()` 里建（`src/native-filter.js:7396`，`createDropdownFilterBar(..., 'wbo-global-dd-bar')`）；克隆框懒装饰只插了标题。
- 要求：
  1. 克隆框走**同一个函数**（加参数即可，禁止复制第二份实现）：`bindDrawerSafeBubbleGuard` → `renderBar()` → 插标题 → 绑胶囊点击 → `syncResults()`；
  2. bar 必须 append 到**该框自己的** `$dropdown[0]`（`$(globalSel).data('select2')`），不用 `getPrimaryGlobalSelectEl()`；
  3. `_activeGlobalPillId` 可共享，但**横向滚动记忆每实例一份**（主框 `globalPillBarScrollLeft`、克隆框另建一键）；
  4. 克隆框胶囊点击只过滤**该框**的 `.select2-results__option`，用该框 `data.element.selected` 判挂载；
  5. `cleanupOpenGlobalDropdown()` 现在 `document.querySelectorAll('.wbo-global-dd-bar')` 全删——改成按实例回收，否则开克隆框会清掉主框的条；
  6. 复用现有 `.wbo-global-dd-bar` / `[data-wbo-pill]`，不新造 class（§11）。

### 验收（先红后绿）
- 增强 `a duplicated global select is decorated lazily on open`：断言**克隆框内**有 `.wbo-global-dd-bar`、`[data-wbo-pill] >= 2`、点第二个胶囊后可见行数变化；
- 新增 `the clone's pill bar does not clear the primary bar`：先开主框（有条）→ 开克隆框 → 主框的条仍在；
- 单测 254/254；E2E **106/106**。

---

## 批次 234（未排期 · 仅预告）

- `native-filter.js` 拆分（**纯移动，不改逻辑**）：`picker-render` / `picker-cap` / `picker-pills` / `global-dd` / `editor-dd` / `entry-rows`。
- 前置条件：main 已发布并打 tag；一次一个模块；每步跑全量测试；`export *` 保兼容；拆完复测 §23.2 四条硬指标。
- **不要提前动**，等 A 把 §33 契约写进 AGENTS。

---

## 批次 234-audit（**先做这个，只读不改**）

> 目的：把"同一件事两处记录 / 同一个东西两个身份"这类**互相打架**的 bug 一次性枚举出来，先测不改。
> 产出：一份报告 + 一个只读探测函数，**不动任何业务逻辑**。版本 **2.35.234**，只推 `dev`。

### 要做的唯一一件事
新增 `wboAuditConsistency()`（挂在 `globalThis` 上，跟 `wboBuildDiagnostic` 同级），**只读**，返回下面四类计数与样本（书名一律脱敏为 `#1 #2`）：

1. **多重身份**：同一本书同时出现在
   `当前角色块` / `已全局块` / `已收藏块` / 某个分组 / `未分组` / 已排除 —— 输出 `book → [身份...]`（只统计重复次数，最多 5 条样本）；
2. **双份状态不一致**：同一语义在两处存储里值不同 —— 至少覆盖：
   - `dropdownCollapsed` vs `dropdownCollapsedSingle`（同 gid 在一处 true、另一处 false，属正常；**同视图口径下不一致**才是 bug）
   - `manualFoldAll` vs `manualFoldSingle` 与对应 collapsed 键是否矛盾
   - `_latestSettings.showCharBooks`（派生）vs 排除列表推导值
   - `nativeQuickActionsMode` vs 实际存在的按钮集合
3. **双实例争抢**：同一种 DOM 被两份逻辑管理 ——
   `document.querySelectorAll('.wbo-global-dd-bar')` 在只打开**一个**下拉时是否 > 1；
   `#wbo-restore-pill` 数量；
   `#wbo-mp-list` / 两个 select2 容器里 `.wbo-pill-row` 是否重复；
   `wbo-global-dd-bar` 的 scroll 记忆键数量 vs 打开过的实例数
4. **重复注册**：`document`/`window` 上可归属我们的监听数 vs 生命周期基线；观察器实例数；`_openGlobalDropdownCleanups` 的 Map 大小 vs 实际打开的下拉数。

### 报告格式
`诊断收集/一致性审计-v2.35.234.md`，四张表：

| 类别 | 计数 | 样本（脱敏） | 判定（正常/可疑/确认 bug） | 建议 |
|---|---|---|---|---|

**不要顺手修**。有确认 bug 就登记成条目，交回 A 排批次。

### 验收
- 单测 254/254；E2E 106/106 不变（本批不加行为，只加只读函数）；
- 新增 1 条单测：`consistency audit reports zero conflicts on the fixture`（测试宿主里造一份干净数据，四类计数全 0）；
- 新增 1 条 E2E：`the audit surfaces a duplicated identity`（在测试宿主里把一本书同时塞进"已收藏"和"已全局"，断言第 1 类计数 ≥ 1）。

---

## 批次 235-ux（排 234-audit 之后；用户真机 v2.35.233 复报）

版本 **2.35.235**，只推 `dev`。

### U1. 进「★ 已收藏」胶囊时，「全局世界书」块不该默认展开
- 现象：点进「已收藏」胶囊，「全局世界书」块是**展开**的（多出一整段与"已收藏"无关的内容）。
- 用户给的两种可能：① 收藏的书恰好都在全局里；② 实现上把"进入胶囊 → 展开"错误地套用到了**其它合成块**。
- 要求：**"进入胶囊时强制展开"只对被点中的那一块（activePillId）生效**，绝不波及其它块。其它块一律按用户/保存状态渲染（默认折叠）。
- 判据：进入 `__pinned__` 后，`__active_globals__` 必须**不含** `is-collapsed` 以外的展开态；反之亦然。写入侧只允许写 `dropdownCollapsedSingle[activePillId]`，禁止遍历写。

### U2. 差集提示重复
- 现象：`另有 3 本已在「全局世界书」中` 同时出现在①标题栏右侧、②body 顶部，重复。
- 要求：**只保留标题栏右侧一处**（空间不够时用 `title` 属性承载全文），body 顶部那行删掉；空的 `body` 仍按 §33 渲染提示行，但**不重复**同一句话。

### U3. 反复点「已收藏」展开/折叠后，列表塌成 3 行
- 现象：连点几次后，列表只剩 3 行高（分别只看到「当前角色世界书」「全局世界书」「已收藏」三个标题）。
- 根因判断：`applyPickerListCap` 的 `single` 分支用了 `min(contentH + 2, CAP)`；折叠后内容恰好是 3 个标题 ≈ 3 行，于是框只有 3 行——**违反了 §28「折叠后回到 N 行」的契约**（手机 N=5）。
- 要求：`single` 分支高度 = `min(max(contentH + 2, rowH × N), CAP)`。即**内容再少也不低于 N 行**；只有 CAP 能截断它。
- 判据：单组视图（含折叠态）`#wbo-mp-list.clientHeight >= rowH × N`（手机 ≥5 行），且 `<= CAP + 2`。

### 验收（先红后绿）
1. `entering the favorites pill keeps the globals block folded`：进「已收藏」→ 断言「全局世界书」块 `is-collapsed`、且其 body 不存在；
2. `the pinned hint appears once`：`document.querySelectorAll` 统计含「已在「全局世界书」中」文案的节点 = **1**；
3. `toggling favorites repeatedly never shrinks the list below N rows`：连点标题 4 次（展开/折叠交替）→ 每次断言 `clientHeight >= rowH × N`。
单测 254/254；E2E **109/109**（106 + 3）。

---

## 批次 236-desktop（用户真机 v2.35.235 复报；排 235 之后）

版本 **2.35.236**，只推 `dev`。

### D0. 先给一个"看得见"的诊断（必须做，5 分钟）
新增只读探针 `wboAuditDropdowns()`（挂在 `globalThis`，与 `wboAuditConsistency` 同级），对**每个打开中的 select2 下拉**返回：
```js
[{ dropdownId, bars: n, pills: n, groupHeads: n, rows: n }]
```
`dropdownId` 用 `data-wbo-dd-instance`（给每个装饰过的下拉打一个递增 id）。判定很直接：
- `groupHeads > 0 && bars === 0` → **克隆框只插了标题、没建 bar**（就是用户看到"平铺"）；
- 主框与克隆框应在同一份报告里**同构**（bars/pills 都 ≥1）。

### D1. 克隆全局框仍然没有分组切换条（平铺）
- 现象：v2.35.233 声称"同款"，用户真机仍是**只有标题、没有胶囊行**，无法按组筛选。
- 要求：用 D0 的探针**先证明**克隆框 `bars === 0`，再定位为什么 `renderBar()`/`createDropdownFilterBar` 在克隆实例上没跑（大概率仍走了 `getPrimaryGlobalSelectEl()` 或 `resultsWrap.parentElement` 取错容器）。
- 验收：E2E 断言**克隆框**的 `bars >= 1`、`pills >= 2`（现有那条只断言了标题与 marker，不足）。

### D2. 桌面「已收藏」里不该出现"原分组标题栏"，应改为徽章
- 现象（电脑端）：收藏的书若属于「文风」，`已收藏` 视图里会渲染出一个**「文风」分组栏**（还能展开/折叠）。
- 要求：`已收藏` / `全局世界书` 两个合成视图里**禁止插入任何分组头**；改为在该行右侧渲染一个**不可交互的徽章**：`<span class="wbo-origin-badge">文风</span>`（复用现有 badge 样式，不新造配色，§11）。
- 验收：桌面 E2E 断言 `已收藏` 视图内 `.wbo-global-group-head`/分组头 = 0，且每行带 `.wbo-origin-badge`（有分组归属时）。

### D3. 电脑端点进分组不自动展开（手机已修）
- 现象：桌面 select2 里点进某个分组胶囊后，该组仍是折叠的；手机上已按 §33 自动展开。
- 要求：桌面进入分组（`_activePillGroupId` / 编辑器与全局两条路径）时，写 `dropdownCollapsedSingle[gid] = false` 并重渲染；与手机**同一规则、同一个键**，不许另存。
- 验收：桌面 E2E 断言"切到某分组胶囊 → 该组 `aria-expanded=true` 且行数 > 0"。

### 验收汇总
单测 254/254；E2E **112/112**（109 + 3）；D0 探针在两处都可用（控制台 + 审计报告）。

---

## 批次 237-clone（用户 v2.35.236 复报；**不需要用户打开 F12**）

版本 **2.35.237**，只推 `dev`。

### C0. 自动采样，用户零操作（先做）
目标：**用户不用粘任何代码**，只要点一次「诊断 → 上传详细诊断」，就把下拉结构一起带上来。
1. 在 `select2:open` / `select2:close` 两处打点，记录每次打开的下拉快照到环形缓冲 `_dropdownOpenLog`（保留最近 20 条）：
   `{ at, instanceId, isPrimary, bars, pills, groupHeads, rows, groups, hasGroupsData, clipped, rebuilt }`；
2. `wboBuildDiagnostic('dev')` 增加 `dropdownLog: _dropdownOpenLog`；
3. `wboBuildDiagnostic('env')` 增加**一行**摘要（< 1 KB 约束不变）：
   `下拉 2个: 主[bar1/pill12/head3/row80] 克隆[bar0/pill0/head0/row12]`；
4. 「上传详细诊断」**自动**带上 `dropdownLog`；用户不需要知道它存在。
- 验收：单测断言 `env` 里出现 `下拉` 那行且长度仍 < 1 KB；`dev` 里 `dropdownLog` 长度 ≤ 20。

### C1. 克隆框没有分组切换条 —— 多因排查（不要只赌一个原因）
现象：克隆框里只有分组标题、**没有胶囊条**；用户补充：**当已经有挂载时，连分组标题都没有，完全无分组**。
请对下面每一条**逐个判定并在 `dropdownLog.reason` 里写明命中哪一条**，全部实现兜底，不要只修一个：
1. `noGroups`：`readGroups()` 在克隆框上下文得到 **0 组**（克隆框只渲染"已挂载"的 option，分类数据与主框不同）→ 兜底：**用全量分类**（`_latestClassification.orderedSections` 的 `orderSectionsForExternalDropdown()`）而不是本框 option；
2. `noWrap`：`resultsWrap.parentElement` 在克隆框里为 null/结构不同 → 用 `dropdownEl.querySelector('.select2-results')` 自身作为插入点；
3. `notInserted`：`createDropdownFilterBar` 建好了但 append 到别的容器（比如主框）→ 断言 `bar.parentElement.closest('.select2-dropdown') === 当前 dropdownEl`；
4. `clipped`：bar 在 DOM 里但 `getBoundingClientRect().height < 12` 或被 `overflow:hidden` 裁掉 → 记录 `clipped=true`，并把 bar 插到 `.select2-results` **外面**（dropdown 顶栏）；
5. `rebuiltAfterOpen`：select2 在 open 之后重建了 dropdown 节点（第三方脚本常见）→ 用 `MutationObserver` 监听该 dropdown 的 `childList`，重建后**重新装饰一次**（只重挂我们的 bar，不重建行）；
6. `mountFilter`：已挂载时 `mobileGlobalNames` 把行全过滤掉 → 不能因此丢掉**分组条**；分组条只依赖分类，不依赖可见行。
- 要求：这 6 条各自有单元/E2E 覆盖；`dropdownLog.reason` 必须能在用户上传的诊断里看出是第几条。

### C2. 普通下拉的徽章被截断（"剧情" → "剧…"）
- 要求：`.wbo-origin-badge` 允许最多 **2 行**（`white-space:normal; line-height:1.2; max-width:8em`），或按可用宽度自适应；**禁止出现省略号**（`text-overflow` 去掉）。行高变化不得超过 2px，否则改用"徽章换到下一行"。
- 验收：E2E 加一条"长分组名（4 字）完整显示"：断言 `scrollWidth <= clientWidth + 1` 且文本不含 `…`。

### C3. 「全局世界书」与「★ 已收藏」的行文本不左对齐
- 原因判断：两块的 `.wbo-mp-sec-body` 左内边距/图标占位不同（全局块用 `inlineSub`，收藏块没有）。
- 要求：统一行内左缩进变量（如 `--wbo-row-indent: 10px`），两块的行首图标宽度固定 18px；行文本节点左边缘误差 ≤ 1px。
- 验收：E2E 断言两块的第一个行文本 `getBoundingClientRect().left` 差值 ≤ 1。

### 验收汇总
单测 254/254；E2E **115/115**（112 + 3）；`诊断 → 上传` 自动带 `dropdownLog`，用户零操作。

---

## 批次 238-fixbar（**紧急**：主框胶囊条被裁没了）

用户诊断（v2.35.237）已定位，不是"没建"，是**插错容器 + 被裁**：
```
instanceId dd-2  isPrimary: true
bars: 1  pills: 8  groupHeads: 2  groups: 7
reason: "notInserted"
clipped: true          ← 关闭时也为 true
rows: 4
```
→ 胶囊条建出来了（bars=1、pills=8），但 `bar.parentElement.closest('.select2-dropdown') !== 当前 dropdownEl`，且高度被 `overflow` 裁到 0。**这是 236/237 改动引入的回归**，用户原本正常的主框胶囊条也消失了。

### 必须做
1. **插入点固定**：`bar` 作为 `.select2-dropdown` 的**第一个子节点**插在 `.select2-results` 之前（不要塞进 `results` 内部，也不要塞进 `resultsWrap.parentElement`）。允许的兜底顺序：`dropdownEl > results` 之前 → `dropdownEl` 最前 → 放弃并在日志里写 `impossible`。
2. **样式不许被裁**：`.wbo-global-dd-bar { position: static; flex: 0 0 auto; max-height: none; overflow: visible; }`；父级若 `overflow:hidden`，把我们自己的 wrapper 也设 `overflow: visible`。**禁止**给 bar 写 `position:absolute`。
3. **每次 open 后自检**（结果写进 `dropdownLog`，字段名固定）：
   `barH`（`getBoundingClientRect().height`）、`barInDropdown`（`bar.closest('.select2-dropdown') === dropdownEl`）、`barVisible`（`barH >= 12 && display !== 'none' && visibility !== 'hidden'`）。
   **`barInDropdown===false` 或 `barVisible===false` 时不许静默**：立刻按第 1 条重新插入一次，并把 `reason` 写成 `reinserted`。
4. `reason: "notInserted"` 这个值**不许再出现在诊断里**（保留 `noGroups` / `noWrap` / `clipped`（真裁切）/ `reinserted` / `impossible`）。
5. 主框与克隆框**同一套逻辑**（同一个函数、同一个插入点），不许两份。

### 验收（先红后绿）
- **E2E（主框）**：打开编辑/全局下拉 → 断言 `.wbo-global-dd-bar` 的 `height >= 24`、`pills >= 2`、`closest('.select2-dropdown')` 就是当前下拉；
- **E2E（克隆）**：同上，克隆框的 bar 同样 `height >= 24`、`pills >= 2`；
- **E2E（不裁切）**：把容器临时设 `overflow:hidden` 后仍断言 `barVisible === true`；
- 单测：`dropdownLog` 里**不出现** `notInserted`；`reinserted` 只在首次失败时出现一次。
- 单测 254/254；E2E **118/118**（115 + 3）；版本 **2.35.238**，只推 `dev`。

### 给用户的可见变化（一句话）
下拉顶部分组胶囊条恢复显示，主框和克隆框都一样。

---

## 批次 239-barhome（**紧急续**：bar 有 34px 高但不在下拉里）

用户诊断（v2.35.238）：
```
instanceId dd-2  isPrimary: true
bars: 1  pills: 8  groups: 7  rows: 4
barH: 34   barVisible: true
barInDropdown: false      ← 父链里没有这条 dropdown
reason: "impossible"
```
→ bar **建出来了、34px、可见**，但被挂到了**其它容器**（可能另一条下拉 / select2 容器 / body），所以用户看不到。

### 必须做（不许再靠"重插"，要保证唯一正确父节点）
1. **插入 API 只留一个**：`mountBarIntoDropdown(dropdownEl, bar)`，实现顺序固定：
   a. `const results = dropdownEl.querySelector('.select2-results');`
   b. `results?.parentElement === dropdownEl` → `dropdownEl.insertBefore(bar, results)`；
   c. 否则 `dropdownEl.prepend(bar)`（**这条几乎不可能失败**）；
   d. 插完立刻断言 `bar.parentElement === dropdownEl`，不等就再走 c；仍失败 → `reason='impossible'` **并且不渲染**（宁可没有 bar，也不要飘一个到别人家里）。
2. **禁止**把 bar append 到：`document.body`、`.select2-container`、`results` 内部（除非 c 也失败）、另一个 dropdown、`_openGlobalDropdown**BarMap` 里缓存的旧节点。
3. **日志补两个字段**（这次就是缺它）：`barParentChain`（向上 3 层 `tag.class` 拼接）、`dropdownId`（`dropdownEl.id || dropdownEl.className`）。下次诊断一眼看出它跑到哪去了。
4. **`_openGlobalDropdownCleanups` 按 dropdownEl 回收**，并在 `select2:close` 时把 bar 从 DOM 移除（不要留在别人的容器里）。
5. **同一时刻只允许存在 1 个 bar**：`document.querySelectorAll('.wbo-global-dd-bar').length > 1` → 全删，只保留当前 dropdown 里的那个。

### 验收（先红后绿）
- 单测（jsdom/宿主）：给一个 `.select2-dropdown > .select2-results` 结构 → `mountBarIntoDropdown` 后 `bar.parentElement === dropdownEl`；
- 单测（异常结构）：dropdown 里没有 `.select2-results` → 仍 `bar.parentElement === dropdownEl`（走 prepend）；
- E2E：打开主框 / 克隆框 → `document.querySelectorAll('.wbo-global-dd-bar').length === 1`，且 `bar.parentElement.closest('.select2-dropdown')` 就是当前打开的那条；
- E2E：打开第二条下拉后，第一条的 bar 必须已被移除（不存在 2 个 bar）。
- 单测 254/254；E2E **120/120**；版本 **2.35.239**，只推 `dev`。

---

## 批次 240-groupsource（**根因在这**：groups=0 才不建 bar）

用户诊断 v2.35.239：
```
bars: 0  pills: 0        ← bar 没建
groups: 0                ← 分组数据读到 0
groupHeads: 7  rows: 142 ← 分组标题插了 7 个、行 142
hasGroupsData: true
reason: "noGroups|impossible"
```
→ **不是插入点问题**（238/239 修的是没被执行的路径）。真因：`readGroups()` 在这次 open 里返回 **0 组**，而**同一时刻**标题却插了 7 个。

### 必须做
1. **分组数据只有一个来源**：`readGroups()` 必须直接来自 `_latestClassification` 经 `orderSectionsForExternalDropdown()`（与插标题**同一个数据源**），**禁止**再用「当前 select 的 option 集合 / 已挂载集合 / mobileGlobalNames」推导组列表；后者在"已挂载"或克隆框场景会得到 0 组。
2. **自洽断言**：每次 open 记录 `groups` 与 `groupHeads`，若 `groups === 0 && groupHeads >= 1` → `reason='groupsSourceMismatch'`，并立即**从已插入的标题 DOM 反推组 id**（标题节点带 `data-wbo-group-id`）构建胶囊条作为兜底，保证一定能显示。
3. **禁止 `barEl.hidden = groups.length === 0` 这种"数据空就不显示"**：只要有 ≥2 个组可切（含兜底来源），就必须显示；真的只有 1 组才允许不显示。
4. `groups` 的计算与标题插入必须**在同一个函数里、同一次读取**完成（一次 `_latestClassification` 快照），不许两处各自读。
5. 日志补：`groupsSource`（`'classification' | 'fromHeads'`）、`barHiddenReason`。

### 验收（先红后绿）
- 单测：构造"select 里只有已挂载 option、classification 有 7 组"的夹具 → `readGroups().length === 7`（旧实现为 0）；
- 单测：`groups` 有 7 组时 `bar` 必须存在且 `hidden === false`；
- E2E：先挂载 2 本书再打开下拉 → `.wbo-global-dd-bar` 存在、`pills >= 2`、`bar.parentElement.closest('.select2-dropdown')` 是当前下拉；
- E2E：日志里不出现 `noGroups`、`impossible`；`groupsSourceMismatch` 允许出现但必须伴随 `groupsSource='fromHeads'` 且 bar 可见。
- 单测 254/254；E2E **122/122**；版本 **2.35.240**，只推 `dev`。

---

## 批次 241-nofilter（**过滤器把它滤空了，证据闭环**）

用户诊断 v2.35.240：
```
groupsSource: "classification"
groups: 0
groupHeads: 7      ← 同一份 classification、同一时刻
rows: 141
reason: "noGroups|mountFilter"
```
→ 数据源已正确（classification），**但 `readGroups()` 内部有一道过滤把 7 组滤成 0 组**。`mountFilter` 已出现在 reason 里，高度怀疑是「按已挂载 / 可见书过滤组」。

### 必须做
1. **`readGroups()` 只允许一个过滤条件**：`books.length > 0`（空组不算）。**禁止**任何与「已挂载 / 当前 option 集合 / mobileGlobalNames / 可见行」相关的条件——组是否存在与"这本书此刻是否显示"无关。
2. **日志必须同时给两个数**：`groupsRaw`（过滤前）与 `groups`（过滤后）。本次要求 `groupsRaw === groups === 7`；若不等 → `reason='filterDropped'`，并且**使用 `groupsRaw` 建 bar**（不许因为过滤结果为空就不建）。
3. `bar` 的显示条件改为 `groupsRaw.length >= 2`（或兜底 `groupHeads >= 2`），**不再看过滤后的 `groups`**。
4. 把那条过滤器的**原始代码行贴进报告**（一行即可），并写明它原本想过滤什么——若是"只显示有已挂载书的组"，直接删除。
5. 删除 `reason` 里的 `mountFilter`（该概念不应参与分组条）。

### 验收（先红后绿）
- 单测：夹具"7 组、其中 0 组有已挂载书、select 里只有已挂载 option" → `readGroups().length === 7`（旧实现 0）；
- 单测：`groupsRaw=7, groups=0` 时 bar 仍被创建且 `pills===7`；
- E2E：真机同构夹具（2 本已挂载）打开下拉 → `.wbo-global-dd-bar` 存在、`pills >= 2`、`bar.parentElement.closest('.select2-dropdown')` 是当前下拉；
- 日志断言：`groups === groupsRaw`，且 `reason` 不含 `noGroups` / `mountFilter`。
- 单测 254/254；E2E **124/124**；版本 **2.35.241**，只推 `dev`。

### 若本次仍失败
立刻**回滚 236~241 的全部 bar 相关改动**到 `v2.35.233` 的实现（那一版用户确认过"原本有"），只保留"克隆框复用同一函数"这一点，不再改插入点与数据源。回滚也算交付。

---

## 批次 242-selfcheck（**先自证，再动手**；同时纠正 241 的回滚目标）

> 用户要求：B 窗口必须**自己独立排查**一次，防止被 A 的假设带偏；且**回滚目标是 `v2.35.235`（`d4b1a37`），不是 231** —— 232~235 里有别的修复要保留。

### 第一步：只写测试与日志，不改业务代码
1. 夹具复刻真机场景：`_latestClassification` 有 7 组、`select` 里只有 **2 本已挂载书**、`rows ≈ 141`；
2. 断言 `readGroups().length === 7`（当前实测 0）；
3. 打印并写进报告：`groupsRaw`、`groups`、**被丢弃的组 id 列表**、以及**执行过滤的那一行源码**（贴原文）；
4. 报告里必须明确写：**「我独立判断的根因是 ______，与 A 的判断（过滤器把组滤空）是否一致」**。若不一致，**以你的证据为准**，并说明 A 错在哪。

### 第二步：只改一处
`readGroups()` 仅保留 `books.length > 0`；`bar` 用 `groupsRaw.length >= 2` 判定；日志加 `groupsRaw` / `groupsSource` / `barHiddenReason`。
**不要**同时动插入点（`insertBefore` 那套在 238/239 已改三轮，保持现状）。

### 第三步：仍失败时的回滚口径（**已修正**）
回滚 **`v2.35.235`（`d4b1a37`）的 bar 实现**，即：
- `git checkout d4b1a37 -- src/native-filter.js` **只取 bar 相关函数**（`enhanceOpenGlobalDropdown` / `createDropdownFilterBar` 调用处 / `readGroups`），**不要整文件覆盖**；
- 232~235 的其它修复（诊断菜单 clamp、克隆框接管与选中同步、视图级折叠、已收藏差集、恢复胶囊）**必须保留**；
- 回滚后在报告里列出"保留了哪些 232~235 的改动"，逐条对照 AGENTS §32/§33。

### 验收
- 单测 254/254；E2E **124/124**；
- 报告含「独立根因判断」一节；
- 版本 **2.35.242**，只推 `dev`。

---

## 242-selfcheck 补充（A-new 接手后的只读核对；**不改本批次范围**，只加"要打印的数"与"验收线"）

> 写于 2026-12-01 03:2x（A-new）。我只读代码与 git，没动 `src/`。这一节是给 B 的**对照材料**，不是新需求。

### S0. git 事实（A 侧已核）
- `dev` = `f7dd33f`（与 `origin/dev` 同步）；`main` = `ac0d571` / 2.35.231。
- 工作区**未提交**：`index.js` / `manifest.json` / `src/native-filter.js` / `src/native-filter/group-source.js` / `src/native-filter/dropdown-audit.js` / `tests/clone/237.test.mjs` / `tests/feedback-round.browser.mjs`（已改）+ `tests/clone/241.test.mjs`（新），三处版本号已到 **2.35.241**。
- `d4b1a37` 存在（"report 234 audit and 235 ux complete"），**回滚口径成立**：它含 `v2.35.235`（`8908c69`）的 bar 实现。

### S1. 先看清 235 的 `readGroups()` 长什么样（这决定"回滚"要回滚成什么）
`git show d4b1a37:src/native-filter.js` 里，235 的读法是：

```js
const counts = new Map();
for (const option of globalSel.querySelectorAll('option')) {
    const meta = _latestClassification.byName.get((option.textContent || '').trim());
    if (!meta) continue;
    counts.set(meta.groupId, (counts.get(meta.groupId) || 0) + 1);
    if (meta.isPinned) favorites++;
}
const groups = orderSectionsForExternalDropdown(_latestClassification.orderedSections || [])
    .filter((section) => counts.has(section.id))
    .map((section) => ({ id: section.id, label: `${section.name} ${counts.get(section.id)}` }));
```

→ 235 的"组是否存在"由 **`byName`（书级元数据）+ option 文本** 决定，`orderedSections` **只提供名字和顺序**。
→ 240/241 把它换成了 `section.books` 决定存在性。**这一换，就是"235 有、240 无"的分界线。**

### S2. A 的独立判断（请 B 用数据判我，不要照抄）
四轮诊断合并起来是：`groups=0` + `groupHeads=7` + `rows≈141` + `hasGroupsData=true`。
`section.books` 的计数要得到 0，而 `byName` 同时能给出 7 个不同 `groupId`（标题是从**行**的 `meta.groupId` 分桶来的，`layoutGlobalGroupRows()` 里的 `buckets`）——
⇒ 只可能是**两侧数据不一致**：
1. **`section.books` 为空/缩水**（分类时书还没进桶，之后 `byName` 才齐）；
2. 或 **`orderedSections` 为空**（`sectionOrder` 失效）而 `byName` 正常。

235 用 `byName`+option 计数，天生不受①影响 —— 这正好解释"用户说 235 本来有"。**所以 241 把数据源改成 `section.books` 只是在"同一个不可靠来源"上删过滤器，真机大概率仍是 0。** 这也是我怀疑 241 会失败的地方。

### S3. 第一步（自证）请多打印这 5 个只读数字，并**分三个时刻各采一次**
时刻：`select2:open` 同步段 → 第一次 `syncResults()`/`layoutGlobalGroupRows()` 之后 → `select2:close`。
> 240 的诊断字段是**关闭时**读的，晚读会把"早读为 0"掩盖掉，这是我看代码时最大的疑点。

1. `_latestClassification.orderedSections.length`
2. `Σ section.books.length`（直接求和，别只看有没有）
3. `_latestClassification.byName.size`
4. `new Set([...byName.values()].map(m => m.groupId)).size`（**这是 235 用来判组的同一个量的近似**）
5. `groupsRaw` / `groups` / `resultsList.querySelectorAll('li[data-wbo-group-id]').length`

判定表（写进报告）：
| 组合 | 结论 |
|---|---|
| (4)=7 且 (1)=7 且 (2)=0 | `section.books` 没进桶 → **根因是分桶，不是过滤器**（A 的过滤器假设错） |
| (4)=7 且 (1)=0 | `sectionOrder` 失效 → 组来源应为 `byName` |
| (4)=7 且 (1)=7 且 (2)>0 且 groups=0 | 真有过滤器/时序问题 → A 的判断成立 |

### S4. 第二步（仍只改 `readGroups()` 一处）——把 235 的判据作为**兜底层**加回来
优先级固定：`classification(section.books>0)` → `byName.groupId 聚合` → 已插入标题 `fromHeads`。
- 名字/顺序仍取 `orderSectionsForExternalDropdown(orderedSections)`，**名字只能来自 sections**（不许把 gid 当标签）；
- `bar.hidden` 用 `groupsRaw.length >= 2`；
- 日志：`groupsSource: 'classification' | 'byName' | 'fromHeads'`、`groupsRaw`、`groupsFiltered`、`barHiddenReason`、`barInDropdown`、`barH`。
- **不要动插入点**（238/239 已三轮，保持现状）。

### S5. A 侧的验收线（B 交回后我按这个验）
1. 单测 **254/254**、E2E **124/124**；
2. **本项目最该有的那条回归网**（比真机夹具更狠）：夹具里 `orderedSections` 只有名字、`section.books` 为空，`byName` 有 7 组 → 断言 `readGroups().length === 7` 且 bar 存在；
3. 反向夹具：`byName` 为空、`section.books` 有 7 组 → 同样 7 且 bar 存在（两侧任一可用都要出条）；
4. `dropdownLog.reason` 不含 `noGroups` / `impossible` / `mountFilter`；
5. 版本号三处同步到 2.35.242。

### S6. 顺手记录（**本次不改**，别顺手动）
`groupsFromSections()` 旧实现里 `excludeBooks` 那段用 `book?.name || book?.title` 取书名，但 `src/core/classify.js` 造的书对象字段是 `realName / primaryTitle` → 该过滤实际**永不命中**（等于没过滤）。B 的 241 已改成 `books.length`，正好绕过；**别回退成字段名过滤**。同理：`orderedSections` 里的 `books` 一旦为空，任何"按 books 计数"的写法都会归零。

---

## 批次 243-nodedrop（**紧急**：真机 `$dropdown[0]` 是 `.select2-container`，所有权断言永远失败）

> 2026-12-01 03:35，A-new 直接从**用户真机上传的诊断**（Worker KV `?list=1` → `diag:1796062518660-279a0d27`）读到的证据。
> 结论先说：**242 也修不好电脑端**。不是分组数据的问题了，是"条建出来就被自己删掉"。
> 版本 **2.35.243**，只推 `dev`。

### N0. 真机事实（原文，不要转述）
```
env: pluginVersion=2.35.240  host=SillyTavern  stVersion=SillyTavern 1.19.0
     viewport=1699×935@1.5x  renderPath=select2-editor  compatDropdownScript=true   ← 装了第三方脚本

dropdownLog（open）:
 dd-1  bars=0 pills=0 groupHeads=2  rows=4    groups=0 hasGroupsData=true
       barH=34 barVisible=true barInDropdown=false  reason="noGroups|impossible"
 dd-2  bars=0 pills=0 groupHeads=7  rows=141  groups=0 hasGroupsData=true
       barH=34 barVisible=true barInDropdown=false  reason="noGroups|impossible"
 两条的 dropdownId 都是：
   "select2-container select2-container--default select2-container--open"
```
`dropdownId` 的来源是 `dropdownLogId(dropdownEl) = dropdownEl.id || dropdownEl.className`，而 `dropdownEl = $(sel).data('select2').$dropdown[0]`。
⇒ **在这台机器上 `$dropdown[0]` 是 `.select2-container`，不是 `.select2-dropdown`**（第三方脚本改写了 `$dropdown`，或该宿主就是 v3 结构）。

### N1. 因此必然发生的事（代码路径，A 已逐行核过）
`src/native-filter.js` 的 `measureDropdownBar()`：
```js
barInDropdown: barEl.closest('.select2-dropdown') === dropdownEl,   // ← 永远 false
```
`ensureDropdownBar()` 里：`mount` 成功（`dropdownEl.prepend(bar)` OK）→ 自检 `barInDropdown=false` → 重插一次仍 false → `impossible=true` → **`barEl.remove()` 并把全页 `.wbo-global-dd-bar` 全删**。

⇒ 只要宿主是这种结构，**238 / 239 / 240 / 241 / 242 全部会把条删掉，一版都不可能显示**。这与用户连续 6 轮的"依旧没有"完全吻合，也解释了为什么 B 的夹具一直绿：**夹具里 `$dropdown[0]` 就是 `.select2-dropdown`，和真机结构不同**。

### N2. 必须做（一处概念、三处落地）
1. **引入唯一的解析函数**（新文件或 `bar-mount.js` 内）：
   ```js
   export function resolveDropdownNode(el) {
       if (!el) return null;
       if (el.classList?.contains('select2-dropdown')) return el;
       return el.querySelector?.('.select2-dropdown') || el;   // 容器 → 里面的 dropdown
   }
   ```
   **所有**原来直接用 `inst.$dropdown[0]` 的地方都过这一层：`enhanceOpenGlobalDropdown`、`enhanceOpenEditorDropdown`、`cleanupOpenGlobalDropdown`、`recordDropdownSnapshot`、`wboAuditDropdowns`、`ensureDropdownBar`。
2. **所有权判据改成"是不是我们挂的那个节点"**，不再依赖 `.select2-dropdown` 类名：
   `barOwnsNode = barEl.parentElement === dropdownNode`（或 `dropdownNode.contains(barEl)`）。
   `barInDropdown` 字段保留，但值取 `barOwnsNode`；`impossible` **只在真正挂不上**时为真（`mount.ok === false`）。
3. **挂载点**：`mountBarIntoDropdown(dropdownNode, barEl)` 增加一条兜底——当 `.select2-results` 的父节点是 `dropdownNode` 的后代时，插在**那个父节点之前**：
   `dropdownNode.insertBefore(barEl, results.parentElement)`（父节点必须是 dropdownNode 的直接子节点，否则 `prepend`）。

### N3. 同时修掉"胶囊数量是 0"（242 的遗留）
真机上 `orderedSections[].books` 为空，242 用 `groupsRaw` 建条后胶囊文本会变成「文风 0」。要求：
- 计数**优先**取 `_latestClassification.byName` 按 `meta.groupId` 聚合；`orderedSections` 只提供 **id / 名字 / 顺序**；
- `groupsRaw` 仍是"全部 section"（含 0 本），但 `label` 里的数字必须是 byName 聚合值（若 byName 也没有该 gid，才允许 0）；
- 日志加 `pillLabelsSource: 'byName' | 'sections'`。

### N4. 诊断字段（这次必须能一眼看出）
`dropdownStructure()` 增加：`dropdownNodeClass`（解析后的节点 `className`）、`dropdownRawClass`（解析前的 `$dropdown[0]` 类名）、`barOwnsNode`（bool）、`pillLabelsSource`。
`reason` 里**不允许**再出现 `impossible`（除非 `mount.ok===false`）。

### N5. 验收（先红后绿，夹具必须复刻真机结构）
- **红 E2E（新）**：夹具里让 select2 桩返回 `$dropdown[0] = .select2-container`，其内是 `.select2-container > .select2-dropdown > .select2-results > .select2-results__options`。旧代码：`bars=0`、`reason` 含 `impossible`；新代码：`.wbo-global-dd-bar` 存在、`pills >= 2`、`bar.parentElement === 解析后的 dropdown`、打开 300ms 后仍在。
- **红 E2E（编辑器同一结构）**：`#world_editor_select` 用同样的容器结构，条同样存活。
- **单测**：`mountBarIntoDropdown(容器节点, bar)` → `bar.parentElement` 是**解析后的 dropdown**，且不被移除；`resolveDropdownNode` 对两种结构都返回 `.select2-dropdown`。
- **单测**：`groupsRawFromSections` 的 label 在 books 为空、byName 有 7 组时是真实数量（不是 0）。
- 回归：单测 **254/254**（新增用例另计）、E2E 三文件全绿（当前 124 + 新增条数）、§23.5 硬指标不退化。

### N6. 不许做的事
- 不许把 `barInDropdown` 的判据改成"只要条还在 DOM 就算过"（那会重新飘到别人容器里，239 的教训）；
- 不许删第三方脚本的节点、不许 `getElementById('world_info')` 取第一个了事；
- 不许再动分组数据源（242 已定：`groupsRaw` = 全部 section）。

### N7. 回滚参考
本批次**不触发** 235 回滚：235 的 `readGroups` 同样会被 N1 所有权断言删条，回滚救不了；真机 235 之所以"原本有"，是因为那时还没有 `barInDropdown` 这套断言。

---

## 批次 244-foreignbar（**243 已见效，剩下第二个全局框**：那是第三方 div 下拉，不是 select2）

> 真机复验（用户 12-01 03:48 上传 `diag:1796064538101-93c00054`，v2.35.243，ST 1.19.0 / 1699×935）：
> 编辑器下拉 `pills=8 heads=7 rows=141 reason=ok`、主全局框 `pills=9 heads=2 groups=8 raw=8 labels=byName reason=ok` —— **243 生效**。
> 但用户报：**第二个全局框仍然没有分组切换**。

### F0. 证据（同一份上传，全部原文）
```
ui:      +11.3s down:div.<第三方前缀>-wi-global-selector.<…>-display.<…>-open inDrawer
         +13.5s down:div.<第三方前缀>-wi-global-selector.<…>-open inDrawer
         +15.6s down:div.<第三方前缀>-wi-global-selector.<…>-open inDrawer
actions: ["open-editor-dropdown","open-editor-dropdown"]          ← 这三次点击我们一次都没接管
nativeEntries.foreignGrouping: { roots:3, rows:0, matched:0, heads:0, reason:"scheduled:press" }
nativeEntries.foreignWorldbook: []                                 ← 采样时面板已关，只统计 visible root
```
⇒ 那个框是**第三方脚本自己的 div 下拉**（`-wi-global-selector` 语义族），既不产生 `select2:open`，也不在 `getGlobalSelectEls()` 里；
我们的 `src/native-filter/foreign-grouper.js` 确实把它算进候选（`roots=3`），但**一行都没识别出来**（`rows=0`），所以既没标题也没胶囊。

### F1. 必须做（一条主线：让第三方容器也有胶囊条）
1. **行识别兜底**（先解决 `rows=0`）：行文本匹配除"全等 / 名字开头 + ≤6 字后缀"外，再加一层：允许行内含图标/计数的场合，用 `meta.realName` / `meta.primaryTitle` / 别名做**包含**匹配，并按"匹配到的名字长度最长"取胜（避免短名误命中）；一轮 refresh 内用 Map 缓存（§25）。识别到 ≥2 组即可往下走。
2. **胶囊条**：复用 `createDropdownFilterBar(groups, ALL)`（class 仍是 `.wbo-dd-filter-bar`，另加 `.wbo-foreign-dd-bar` 便于回收，**不新造视觉类**，§11），插到该 root 的**行列表之前**（root 内部，不是 body、不是 `#WorldInfo`）；
   - `groups` = 本 root 实际匹配到的 `groupId + groupName + count`，按首次出现顺序；
   - 少于 2 组不建；`isInlinePanelBlock(root)` 命中时照旧跳过并清掉我们插过的东西；
   - 点击胶囊：只隐藏**该 root** 里其它组的行（`wbo-foreign-pill-hidden` + `display:none`），「全部」全恢复；**不移动行、不代理点击、不改宿主数据**（沿用文件头三条承诺）；
   - 每 root 一份状态（`WeakMap`），**不许**碰 `_activeGlobalPillId`、**不许**写 `settings`、**不许**挂 `window.__wbo*`（§26）。
3. **重建幂等**：第三方 rebuild 行列表后，refresh 要重插条并按当前 pill 重新应用过滤；`teardownForeignGrouping()` 里把条、`wbo-foreign-pill-hidden`、标题一并清掉。
4. **诊断**：`_foreignGroupingStats` 增加 `bars` / `pills` / `activePill` / `listRows` / `listChildren` / `barParent`，并确保出现在 `nativeEntries.foreignGrouping`（243 的真机里这组数字是唯一能看出"根找到了但行没找到"的地方）。
5. **census 放宽**（只读，防止再瞎猜）：`nativeEntries.foreignWorldbook` 去掉 `getClientRects()` 可见性过滤，改为最多 4 个 root 全部记录，字段加 `visible`、`children`、`depth2`（深度 ≤3 的 `tag.class`，最多 8 条）、`hasSelect2`、`findRowList` 结果（`listTag` / `listChildren`）。**不记录任何书名**。

### F2. 验收（先红后绿）
- **红单测**：造一个 div 根 + 行列表（12 行、2 组、行文本带 `(3)` 计数后缀）→ 旧代码 `rows=0`、无条；新代码 `bars=1`、`pills=3`（全部 + 2 组）；点第 2 个胶囊 → 只有该组行可见；点「全部」→ 全恢复；`teardownForeignGrouping()` 后条与 class 全消失。
- **红 E2E**：`the third-party div global picker gets the same group pills` —— 夹具用"div 下拉 + 行列表"（语义片段 `-wi-global-selector`），断言条存在、`pills>=2`、过滤后可见行数变化；**同一条里断言行序与点击行为未变**（对比过滤前后 `data-uid`/文本序列）。
- **回归**：`third-party worldbook dropdown gets our group headings without moving its rows` 必须继续绿；单测 **254/254** + 新增；E2E 三文件 **126/126** + 新增；§23.5 硬指标不退化（qsao ≤20、cold `LayoutCount≤11 / nodes≤600`、sync ≤6、onDisable 监听/观察器 = 0）。

### F3. 已知缺口（A 负责，不需要 B 猜）
真机那份上传里 `foreignWorldbook = []`（采样时面板已关闭），所以**行列表的真实结构还没拿到**。A 会让用户在下一次上传时**保持第二个框展开**。B 先按通用结构实现（F1-1 的兜底就是为了不依赖具体类名）；拿到结构后若仍不命中，只补"行选择器语义片段"，不要重写整套。

### F4. 版本与红线
- 版本 **2.35.244**，只推 `dev`；第三方一律写「第三方脚本」，class 前缀脱敏。
- 不许改 §11 的胶囊/尺寸契约；不许为了这个框动 select2 那条链路（243 刚稳定）。

### F5. 同批修掉：「全局世界书」与「★ 已收藏」行文本仍不左对齐（用户 03:49 复报）
- **现状（A 已核代码）**：237 的 C3 只做了两件事 —— `#wbo-mp-list { --wbo-row-indent:18px }`（`styles/10-base-window.css:856`）+ `.wbo-mp-row { padding-left: var(--wbo-row-indent,18px) }`（`:868`）；E2E `globals and favorites rows share the same first-text left edge` 只在**手机 picker 的合成种子**上量 `.wbo-mp-row-title` 的 `left`。
- **没覆盖的三种情况（所以真机还能不齐）**：
  1. 快捷面板 `renderPopRowHtml`（`.wbo-mp-popover`）那套行模板（`native-filter.js:5396 / 5412`）；
  2. 桌面 select2 的「已开启的全局世界书 / 已收藏」两块（host `li` 行）；
  3. **行内有前置徽章/图标时，`padding` 相等 ≠ 标题 `left` 相等**（`.wbo-mp-row-text.is-inline-sub` 把 text 容器改成 `display:flex; gap:6px`，而收藏块不带这个 class）。
- **要求**：
  1. 判据从"padding 相等"改成"**标题 left 相等**"：两块必须用**同一个行模板函数、同一层 title 容器**；`title` 左侧禁止出现"只有一边才有"的元素（徽章 / 图标 / 星级）；
  2. `--wbo-row-indent` 只在 `.wbo-mp-row` 这一层生效一次；**禁止**在 `.wbo-mp-bare-sec` / `[data-mp-globals-sec]` / 收藏块上再叠 padding、margin-left；
  3. `inlineSub` 只允许影响**副标题**排版（`.wbo-mp-row-sub`），**不许**改 `.wbo-mp-row-text` 或 title 的盒模型 —— 现在 `.is-inline-sub` 改的是 `display:flex`，必须证明带与不带时 title 的 `left` 完全一致；
  4. 桌面两块（已开启的全局世界书 / 已收藏）用同一套行装饰：`.wbo-s2-main > .wbo-s2-title` 之前不许插入任何元素；
  5. **只读几何**进诊断：`nativeEntries.rowGeometry` —— 对最后打开的下拉，按块（globals / favorites / 第一个普通组）各取第一行，记录 `titleLeft` / `rowPadLeft` / `textPadLeft` / `rowH`（取整）。下次用户上传就能直接看到差几像素、差在谁身上。
- **验收（先红后绿）**：
  - E2E 把现有那条扩成**三个 surface**：手机 picker（已有）、快捷面板、桌面下拉；每条断言 `|diff| <= 1`。先红：现只有 picker 那条绿。
  - 单测：合成夹具里三块的 `rowGeometry.titleLeft` 全等。
  - 回归：行高（32/36px）与胶囊 class 契约不变（§11），不新造视觉类。

---

## 批次 245-fitheigh（**用户真机截图 + 三条口述**；高度契约变更）

> 用户 2026-12-01 04:0x 真机（电脑普通下拉截图）：切到「全局世界书」胶囊后，里面只有**一个已折叠的分组头**，下面是一大片空白（约 400px）。
> 用户原话：「已收藏现在不塌行了但是完全不对……应该根据实际上有的行进行行数适配，只是不可以超过这个行数（限高）以及点击塌行。」
> 契约已由 A 写进 **AGENTS §44**（并声明**取代 §28.1 的折叠行与 §35 U3 的下限**）。版本 **2.35.245**，只推 `dev`。

### H. 高度：内容适配 + N 行上限（手机 picker 与桌面 select2 都要）
1. `contentH` = **逐块高度相加**（`Σ` 组头 + 可见行），**禁止用 `scrollHeight`**（框住后恒定，§28.2 第 3 条）。
2. `H = min(CAP, rowH × N, contentH + 2)`；`CAP = min(58vh,480px)` 保留；**N 只是上限，不是目标**。
3. 唯一例外：某组展开时 `H = min(CAP, (barsAbove+1)×rowH + min(书数,7)×bookRowH + 8)`（§31 不变）。
4. **点击塌行**：折叠/收起后立刻重算并缩小；收起**依然不滚动**（§28 非对称规则不变）。
5. **桌面必须同样生效**：`syncResults()` / `layoutGlobalGroupRows()` 之后，把 `max-height` 写到当前下拉的滚动容器（`.select2-results`），并把该容器与 `.select2-dropdown` 的 `height` 归 `auto`（宿主/第三方写死 `height` 也要覆盖）。**不许**给 bar/行加 `position:absolute`。
6. **删除下限**：v2.35.235 的「`clientHeight >= rowH × N`」断言**作废**，改成「折叠后高度必须变小，且 ≤ N 行」。
7. **诊断**：`限高` 行改记 `mode=fit|fit-n|expanded|css-cap`、`contentH`、`boxH`、`rowH`、`N`、`capPx`，并加 `hostCss`（`.select2-results` 与 `.select2-dropdown` 的 computed `height`/`max-height`）。留白属于谁一眼看得出。

### N. 全局下拉「已收藏」胶囊缺「N 本已全局，位于全局分组」
- 现状（`src/native-filter.js`）：这句 note 只在 **「全部」分支**的 `appendGroup(SPECIAL_GROUPS.PINNED, '已收藏', …)`（约 7619-7627）里生成；用户点进「已收藏」胶囊走的是 isolated 分支（约 7584-7597），标题由 `groupHeading` / heading slot 渲染，**没有 note**。
- 普通下拉（`buildEditorMirrorBlock`，约 6274-6284）已经有这句话 —— 说明文案与判据已存在，只是全局下拉的 isolated 分支没接。
- 要求：抽一个 `pinnedGlobalsNote()`（或等价）**两个入口共用**，isolated 分支的标题同样渲染 `N 本已全局，位于全局分组`（N = `mountedPinnedTotal`，与「全部」同源，不许另算）；空 body 的中性提示照旧，不许重复同一句（§33/§35 U2）。

### A. 桌面普通下拉两块行文本仍不齐（用户复报；244 的 title-left 只解决了一半）
- 244 已经把 title 的 `margin/padding-left` 归零、把 `inlineSub` 限制在副标题，但**行的 `padding-left` 本身不等**：
  ```
  styles/30-dropdown-select2.css:296  #select2-world_editor_select-results .select2-results__option:not(--group) { padding-left: 12px !important }
  styles/30-dropdown-select2.css:300  … .select2-results__options--nested .select2-results__option { padding-left: 22px !important }
  ```
  → 落在 optgroup（`--nested`）里的行 22px，顶层的镜像块行 12px，**差 10px**。哪两块进 nested 取决于宿主 optgroup 结构，所以「全局世界书」与「已收藏」会一高一低。
- 要求：
  1. 桌面这两块**必须落在同一层**（都在 `resultsList` 顶层，或都进同一个 nested），并用**同一个 `--wbo-s2-row-indent` 变量**统一缩进；两条 CSS 规则都改成 `padding-left: var(--wbo-s2-row-indent, 12px) !important`；
  2. `rowGeometry` 扩到桌面：`rowPadLeft` 两块必须相等；E2E 断言 `|titleLeft diff| ≤ 1` **且** `|rowPadLeft diff| = 0`；
  3. 夹具必须**含一个 optgroup**（不能只造顶层行，否则永远测不出 10px 差）。

### 验收（先红后绿）
- 桌面：`desktop isolated globals view shrinks to its collapsed head`（`.select2-results` 高度 ≤ 2 行，且 `boxH ≈ contentH`）；
- 桌面：`desktop globals/favorites rows keep the same row padding`（`rowPadLeft` 相等、titleLeft ≤1）；
- 桌面：`entering the favorites pill in the global dropdown keeps the mounted-globals note`（标题含「本已全局，位于全局分组」）；
- 手机：`a single-group view fits three rows of content`、`a collapsed-only view fits one row`、`collapsing shrinks the box and never scrolls`（替换 235 的 `never shrinks below N rows`）；
- 回归：单测 **254/254** + 新增；E2E 三文件 **128/128** + 新增；§23.5 硬指标不退化；§28 的「折叠不滚 / 展开被 CAP 截断才滚」与 §29/§30/§33 的折叠键、胶囊记忆不变。

### 不许做的事
- 不许为了"填满"再引入任何下限（`rowH × N` 是天花板）；
- 不许用 `scrollHeight` 当作 contentH；
- 不许把 `已收藏` 的 note 改成两处都写（§35 U2 只留标题栏一处）；
- 不许写死第三方/宿主类名，class 前缀脱敏。

---

## 批次 246-two（真机 v2.35.245 复报两条；A 已读第三方源码，**不是猜**）

> 用户上传两份（`diag:1796067247222-7d86afe6` 手机 440×860 / `diag:1796067294306-96b08d92` 电脑 1699×935，均为 v2.35.245）：
> - 电脑：`dd-1 pills=9 heads=2 rows=3 reason=ok`、`dd-2 pills=8 heads=7 rows=140 reason=ok`（select2 两条都正常）；
>   但 `nativeEntries.foreignGrouping = {roots:3, rows:0, matched:0, heads:0}` → **第二个全局框所在的第三方下拉仍是一行都没识别**。
> - 手机：`roots:0`（手机无该第三方控件）→ 手机那条是**高度回退**，与第三方无关。
> 契约见 **AGENTS §46**。版本 **2.35.246**，只推 `dev`。

### M1. 手机：已收藏「收起 → 再展开」只剩 3 行、要滚（§46.1）
- 根因（A 已核代码）：`applyPickerListCap()` 与桌面 `applyDesktopResultsFit()` 判"是否展开"用的是 **DOM class** `section.classList.contains('is-collapsed')` / `head.classList.contains('is-collapsed')`；点击后 class 落地与本轮高度重算的先后不稳定，重算跑在前面就落回 `fit` 分支，`contentH` 量到收起态内容 → 高度被压成几行。
- 要求：
  1. 展开态一律用折叠存储：`isDropdownGroupCollapsed(gid, { isolated }) === false`（与渲染同一个键，§29/§33）；**禁止**以 class 为判据；
  2. 重算只在本轮渲染完成之后（rAF 或渲染末尾按序），重算前不读布局；
  3. 守卫：存储说展开、但首帧 `bookRows.length === 0` → 仍按展开分支给高（`contentH` 兜底），**不许**落回 fit。
- 红 E2E（手机）：`已收藏 pill → 点开 → 收起 → 再点开`：每次都断言可见行数 = 该组实际行数（>3）、`clientHeight >= 4 行`；收起那次 `clientHeight` 必须变小且不滚。先红（现为 3 行）。

### M2. 电脑：第二个全局框（第三方自建 listbox）仍无分组 —— 候选根被"触发器自己"吃掉了（§46.2）
- A 读了第三方源码（`ST-BaiBai-Tools` v1.2.0 `dist/index.js`），真实结构（前缀脱敏）：
  ```
  div.…-wi-global-selector.…-display            ← 触发器（role=button），原生 select2 显示层被 display:none
  div.…-wi-global-selector-dropdown              ← 打开时新建，挂到 body/dialog
    div.…-wi-global-selector-search-box > input.…-search + button.…-search-clear
    div.…-wi-global-selector-options > div.…-wi-global-selector-option[role=option][data-value]  ← 平铺，无分组
  ```
- **真因**：`refreshForeignGrouping()` 用 `querySelectorAll(CANDIDATE_ROOT_SELECTOR).filter(isVisible).slice(0, 3)`；这些类都在**触发器子树里**（display / chip / chip-label / options…），文档顺序最靠前的 3 个都被触发器自己占满，**真正的 dropdown 永远进不了 slice** → `roots=3`、`rows=0`、`matched=0`。这与"组数据读不到"无关，是**候选选择规则**的问题。
- 要求：
  1. **候选按"能看见多少行"评分**，不看文档顺序：候选必须先满足"子树里存在 ≥3 个行节点"；行节点片段 = `[class*="-wi-global-selector-option"]:not([class*="-wi-global-selector-options"])`；
  2. 行列表就取**直接持有这些行**的容器（`-options` 那层），并从候选里剔除"落在别的候选行列表内部"的元素，避免 display/chip 进来；
  3. 之后按 §46.2 做：≥2 组才插**分组标题 + 胶囊条**（`.wbo-dd-filter-bar` + `.wbo-foreign-dd-bar`），位置在 `-options` 之前、`-search-box` 之后；
  4. **搜索态不分组**：`input.…-search` 非空 → 移除标题与条，交回它自己平铺；
  5. 幂等：只对 `-options` 挂 `childList` 观察器（rAF 合并、不看 attributes、不扫子树），重建后重插；关闭（dropdown 脱离 DOM）清标题、清条、断观察器；
  6. 只改该容器行可见性（`wbo-foreign-pill-hidden`），不移动行、不代理点击、不写 settings、不删第三方节点。
- 红 E2E（电脑）：夹具按上面的真实结构造（触发器 + chips + dropdown > search-box + options > 12 行，2 组），并**故意让触发器有 ≥3 个可见候选**；旧代码 `roots=3 rows=0` 无条，新代码断言：条存在、`pills>=2`、点组只显示该组行、搜索有词时条消失、关闭后无残留、行序与点击未变。
- 诊断：`foreignGrouping` 增 `candidates`（每项 `{frag, rows, children}`，最多 4）+ `chosen`（列表下标），下次上传能直接看出"候选是不是又被触发器吃掉"。

### 验收
- 单测 **254/254** + 新增（行→组映射、候选评分、幂等重插）；
- E2E 三文件 **132/132** + 新增 2 条（M1、M2）；
- §23.5 硬指标不退化；§44/§45 的高度契约与 §46 的展开态口径必须同时满足；
- 版本 **2.35.246**，只推 `dev`；第三方类名一律语义片段 + 前缀脱敏。

### U1（同批做掉）：行内「已全局」徽章 + 收藏星标太占宽，书名被挤到换行/省略
> 用户 2026-12-01 更正方向：**不放大徽章，而是缩小星标、压缩徽章，把宽度还给书名**（「很多书名字一行就够显示了，却被徽章挤占」）。

- 现状（A 已核 CSS）：徽章 `.wbo-s2-badge` 高约 15~16px；手机星标 `.wbo-mp-pin-btn` `height:26px`、桌面 `.wbo-s2-pin-btn` `height:23px`；`已全局 / 当前编辑 / 当前角色 / 原分组 / 搜索来源` 最多可同时出现 4~5 个文字胶囊 → 行尾挤掉一大块，标题只能省略或换行。
- **要求（只动"行尾占位"，不动行高契约 §11）**：
  1. **星标瘦身**：手机 `26 → 20px`、桌面 `23 → 18px`；宽度同高、`padding:0`、去背景与描边，只留字形（字号 13px、`line-height:1`）；hover/active 才淡入底色。**不许**把星标做成 `position:absolute` 盖在标题上（会挡字）。
  2. **徽章瘦身**：`font-size:10px; padding:0 4px; min-height:18px; border-radius:3px; line-height:1`；`max-width:5.5em + text-overflow:ellipsis`（徽章可以省，书名不能省）。
  3. **徽章数量上限**：一行最多 **2 个**文字徽章，优先级 `当前编辑 > 已全局 > 当前角色 > 原分组 > 搜索来源`；其余折成 `+N`（小号、`:title` 列全文，不占宽）。
  4. **标题优先的盒模型**：`.wbo-mp-row-text` / `.wbo-s2-main` = `flex:1 1 auto; min-width:0`；`.wbo-mp-row-actions` / `.wbo-s2-right` = `flex:0 0 auto` 且 `max-width:45%`；书名至少拿到 55% 行宽。
  5. **手机普通分组行允许两行**：`-webkit-line-clamp:2; line-height:1.2`（行 `min-height` 不变）；**顶部 bare 块（当前角色/已全局）仍单行**（§27.1 不变）。
  6. 快捷面板共用同一套变量；不改任何 class 名、不新造视觉类。
- **红 E2E**：夹具里放一行同时带「已全局」徽章 + 星标 + 最长书名（如 14 字）；断言
  ① `|星标高 - 20px| <= 1`（桌面 18px）；② 徽章 ≤2 个文字胶囊 + 可能的 `+N`；
  ③ 标题可用宽度比改动前 **+≥12px**（星标 6 + 徽章 6~10），且该书名**不再出现省略号/换行**（`scrollWidth <= clientWidth + 1`，`clientHeight <= 1.5 * lineHeight`）；
  ④ 行 `offsetHeight` 与改动前差 ≤2px（普通分组行若走两行，单独断言 min-height 未被改）。
- **验收**：与 M1/M2 同版本 **2.35.246**；只统一盒模型与优先级，不动配色、不动 class、不动行高契约。

### M3（**撤销**，A 诊断错了）
- 用户更正：文风 15 本、user人设 23 本**都非空**，不是"空组被丢掉"的场景。**M3 不做**，`return ''` 那两行保持原样。

### M4（真因在真机数据里）：算出来的高度没生效，组标题被上方的块挤出视野
- 用户 2026-12-01 上传 `diag:1796068015062-c7851bf1`（v2.35.245，手机 440×860，mobile-picker），失败现场的 `dropdownLimit`：
  ```
  cap: state=expanded isolated=true barsAbove=1 bookCount=7 bookRowH=49 rowH=32 capGroups=5 capPx=480
       px=415  contentH=978  expandedRaw=415
  raw: "auto"  resolved: 5  sections: 1  listH=251  scrollH=979
  ```
- **可证事实**：我们算的 `px=415`，但列表实际只有 `listH=251`（内容 979）。**§44 算出的高度没有生效**，被上层容器（popover 的可用高度/flex 预算）压到 251。于是「被点中那一组的标题」是否可见，完全取决于它**上面那块**（展开的「全局世界书」）此刻占多高、以及你当时的滚动位置——这就是同一个操作下有的组看得到标题、有的要往下滚的原因（与 15/23 本书无关）。
- 另有两个可疑数值，要求一并查：`bookRowH=49`（行本该 ~36）、`cap.px=415` 与 `listH=251` 不等却都写进了报告。
- **要求**：
  1. **高度上限取"容器实际可用"**：`applyPickerListCap` 计算时把 `listEl.clientHeight`（或父容器可用高）纳入：`H = min(CAP, 容器可用高, rowH × N, contentH + 2)`；算完后断言 `px <= 容器可用高 + 2`，不等就以容器为准并在诊断记 `mode='fit-host'`、`px`、`listH`；
  2. **进入胶囊必须能看到该组标题**：切换胶囊（以及展开/折叠任意块）后，若 active 组标题不在列表可视区内，做**最小滚动**让它完整可见（等价 `block:'nearest'`，只改列表 `scrollTop`，**不滚外层、不改变收起不滚的规则 §28**）；
  3. `bookRowH=49` 必须查明并修到与普通行一致（若副标题/徽章把行撑高，按 U1 压成单行省略）；诊断里同时记 `rowH` / `bookRowH` / 第一行 `className`；
  4. 诊断 `限高` 行补 `listH`、`containerH`、`pxEffective`（实际生效值）。
- **红 E2E**：夹具复刻失败现场（isolated、上面「全局世界书」展开 3 行、当前组 15 本、容器可用高 251）：断言 ① 进入胶囊后 active 组标题 `top >= list.top - 1` 且完整可见（不需滚动）；② `pxEffective <= 容器可用高 + 2`；③ 折叠上方块后再断言标题仍可见；④ 收起时列表不发生滚动（§28）。先红。

### M5（同批）：普通下拉**不记忆上次的分组胶囊**，关掉重开又回到「全部」
- 现象（用户 2026-12-01，真机手机）：关闭下拉时停在「文风」，下次点开又跳回「全部」。用户强调这条他做过多次限制。
- A 已核的现状（改动前代码）：
  - 记忆只有**内存**一份：`_dropdownMemory.activePillGroupId`（初值 `ALL`，`native-filter.js` ~5873），点胶囊时写入（~7039），**没有落 settings** → 刷新/重进页面必丢；
  - 打开时先校验：`activePillGroupId = (saved !== ALL && validGroupIds.has(saved)) ? saved : ALL`（~6289-6293）；`validGroupIds` 来自**当前 select 里的 `<optgroup data-wbo-group>`**（~6281 一带）+ 已收藏 + 全局合成块；
  - ⇒ 只要重开时 `<optgroup>` 集合里没有那个组（第三方改写 / 挂了全局导致某组被折叠掉 / `showNativeOptgroups` 生效顺序不同 / 该组此刻没有任何可见行），`validGroupIds.has(saved)` 为假 → **静默回落 ALL**。这就是"记忆突然又没了"的机制。
- **要求**：
  1. **判据改成"组还存在"，不是"optgroup 此刻在"**：`saved` 只要能在 `_latestClassification.orderedSections`（或 `customGroups`）里找到同 id 的组，就**保留**；只有组被真的删掉（或改 id）才回落 `ALL`。禁止用 `optgroup` 存在性当否决条件。
  2. **落盘**：新增设置项 `editorPillGroupId`（与内存同源，打开时优先读设置、其次内存），关下拉/退出时写；这样**刷新后也记得**。
  3. **谁都不许重置**：`cleanupOpenEditorDropdown()` / `applyAllNativeWorldFilters()` / `onDisable→re-enable` / 切 chat 都不得清 `activePillGroupId`；只有"用户点「全部」"或"该组已不存在"才写 `ALL`。
  4. 重开时按 §30.2 强制展开该组（写 `dropdownCollapsedSingle[gid]=false`）、按 §28 恢复该组的滚动位置；搜索态下不清记忆。
  5. **诊断**：`dev` 增 `editorPill: { saved, fromSettings, validCount, chosen, why: 'saved-ok'|'group-missing'|'forced-all', optgroups: n, sections: n }`；`env` 增一行 `下拉记忆=文风|全部`。下次复现直接看 `why`。
- **红 E2E**：
  ① 打开编辑器下拉 → 点「文风」→ 触发 close → 再 open：active pill 仍是「文风」，且只显示文风行；
  ② 夹具里**故意让文风组的 optgroup 在重开时缺失**（模拟第三方/挂载变化）→ 仍必须停在「文风」；
  ③ 模拟刷新（重建页面、读同一份 settings）→ 仍是「文风」；
  ④ 点「全部」→ 关闭重开 → 停在「全部」（不得被旧值拉回文风）。
- **验收**：与 M1/M2/M4/U1 同版本 **2.35.246**；不得改变 §29/§33 的折叠键语义。

---

## 批次 247-height3（真机 v2.35.246 三份证据；**行数契约重定**）

> 用户两份上传：`diag:1796070993420-bf33bcbf`（手机 440×860）、`diag:1796070801426-dba463e2`（电脑 1699×935），均 v2.35.246。
> 手机那条的 `dropdownLimit` 原文：
> ```
> cap: state=expanded isolated=false groups=8 capGroups=5 rowH=32 capPx=480
>      px=290 contentH=288 barsAbove=0 bookCount=0 bookRowH=31 expandedRaw=290
>      listH=98  containerH=452  pxEffective=290  firstBookRowClass=""
> 外层: listH=290 scrollH=295 sections=7 expanded=0 collapsed=7
> ```
> 电脑那条 `dropdownLimit: null`（采样时下拉已关），`foreignGrouping.candidates: []`、`roots:0`。

### H1. 默认行数改成 **手机 6 / 桌面 8**（并同步文案）
- `allGroupsExpandLimit(settings,{mobile,tablet})` 的默认值：手机 **6**、桌面 **8**（平板沿用桌面或单独定，写明）；设置面板里对应文案、示例数字、`resolved` 一律同步，**不许出现"设置写 8、文案写 5"**。
- 诊断 `dropdownLimit.resolved` 必须等于生效值；`env` 里那行也带上。

### H2. 「全部」视图**回到严格 N 行**，fit 只允许用于 isolated / collapsed
- 证据：真机「全部」里 `sections:7 collapsed:7`、`contentH=288`（7 个折叠头）→ 我们按内容给了 **290px ≈ 9 行**，于是"全部显示一大堆"。这就是 §44 被误用到「全部」的后果。
- 规则（与 §28.1 一致，覆盖 §44 的适用范围）：
  - `!isolated && !expandedSection` → `px = rowH × N + 3`（**严格 N 行**，N=手机6/桌面8）；
  - `isolated`（单组胶囊）或 `collapsed` → `px = min(rowH × N, contentH + 2)`（内容适配，N 为上限）；
  - 有展开组 → §31 公式，`min(CAP, …)`。
- 判据写入 AGENTS：§44 的 fit **只适用于单组/折叠**，不适用于「全部」无展开。

### H3. 计算值必须等于实际值：`listH=98` 而 `px=290` 是**当前所有高度错觉的总根源**
- 证据：`px=290 / pxEffective=290 / containerH=452 / listH=98` —— 我们算出 290，列表实际只有 **98px（≈3 行）**；而 `pxEffective` 记的还是 290，**诊断在撒谎**。
- 要求：
  1. `#wbo-mp-list` 不许被父 flex 压缩：`flex: 0 0 auto`（或直接 `height: px`），父容器用 `overflow:auto` 兜底；写完后**回读** `clientHeight`；
  2. `pxEffective = 真实 clientHeight`；与 `px` 不等时记 `clampedByContainer=true` 并写 `containerH`、`px`、`listH`；
  3. 若 `containerH` 容不下 `px`，以容器为准并把差额写进诊断（这条是"点已收藏只显示三行"的直接原因，不许再静默）。
- 判定：任何一次打开后 `|pxEffective − px| ≤ 2`，否则报告立刻显示 `clampedByContainer`。

### H4. 第三方 listbox 只露出一窄条
- 它自己的 `.…-options { flex:1 1 auto; min-height:0; overflow-y:auto }`，我们插了标题条与胶囊条后**容器总高没变** → 内容被挤成一条。
- 要求：插入 bar/heads 后，给该 dropdown 设 `max-height/min-height = H`（H 按 H2 公式 + bar 高度 + 标题高度算），`-options` 保持 `flex:1 1 auto; min-height:0`，bar `flex:0 0 auto`；在下一帧回读 `getBoundingClientRect().height` 校正一次并把 `boxH` 写进 `foreignGrouping`。
- 验收：夹具里 bar + 3 行标题 + 12 行 → dropdown 高度 ≈ H，`-options` 可滚，**bar 与首个标题完整可见**。

### H5. `state=expanded` 但 `bookCount=0 / expanded=0` —— 状态机自相矛盾
- 证据同一份上传：`state=expanded`、`bookCount=0`、`expandedRaw=290`，而外层 `expanded:0 collapsed:7`。要求 `cap.state` 与 `dropdownLimit.expanded/collapsed` **由同一次计算产出**，`expanded` 分支必须同时满足 `bookCount≥1`，否则落 `n-bars`/`fit`。

### 验收
- 单测 **254/254** + 新增（默认行数、全部=N 行、pxEffective 回读、状态机一致）；
- E2E 三文件 **137/137** + 新增 3 条（全部严格 N 行；单组 fit 且 `pxEffective≈px`；第三方 listbox 高度）；
- 诊断字段：`px / pxEffective / containerH / clampedByContainer / boxH / resolved` 全部可读；
- 版本 **2.35.247**，只推 `dev`。

---

## 批次 248-squeeze（真机 v2.35.247 三份证据）：高度截断 + 第三方框被压扁 + 全局块折叠串视图

> 用户两份上传：`diag:1796072283001-36ed3e98`（手机 440×860）、`diag:1796072233095-6e52f0fc`（电脑 1699×935），均 v2.35.247。
> 证据（原文）：
> ```
> 手机 cap: state=expanded isolated=true groups=1 capGroups=6 rowH=32 px=138 contentH=172
>            bookCount=3 bookRowH=36 listH=138 pxEffective=138 clampedByContainer=false resolved=6
> 电脑 foreignGrouping: roots=3 rows=0 matched=0 heads=0 bars=0 pills=0 boxH=542 candidates=[] chosen=-1
> ```
> 用户复报：①已收藏只显示三行、全局只显示四行；②第二个全局框**能看到胶囊条但只剩一条缝**（截图：搜索框下方一条横缝 + 横向滚动条）；③第三方框**不能折叠分组**、「全部」也不能切；④在全局胶囊里展开全局块后，切到剧情/文风也默认展开。
> 契约更新已写进 **AGENTS §0**（R1 补充：`px` 不得小于 `contentH`；R3 补充：第三方框的标题可折叠、bar 不许被压扁；R7 补充：全局块折叠按视图隔离）。版本 **2.35.248**，只推 `dev`。

### S1. `px` 不得小于 `contentH`（"只显示三行"的真因）
- 证据：`px=138 < contentH=172`，`listH=138` → 内容被截断、必须手动滚。
- 要求：所有视图 `px = min(CAP, max(公式值, contentH + 2))`；写完回读并断言 `px >= contentH + 2`（当 `contentH + 2 ≤ CAP`）。公式只是估算，**内容是真值**。
- 红 E2E：夹具造 `contentH=172 / 公式值=138` → 旧代码 `clientHeight=138`；新代码 `>= 172`。

### S2. 第三方框的胶囊条被压成一条缝
- 证据：`boxH=542`（容器够高）、`bars=0 pills=0`，截图显示 bar 只有 ~8px 高 + 横向滚动条。
- 根因方向：bar 与其所在行在第三方 flex 列里被 `flex-shrink` 压扁（它自己的 `-options` 是 `flex:1 1 auto`，插进来的兄弟节点默认会被缩）。
- 要求：
  1. bar 及其 wrapper 显式 `flex: 0 0 auto` + `height:auto` + `min-height:32px`，`overflow:visible`；
  2. 插入后**回读** `bar.getBoundingClientRect().height >= 28`，否则重设容器（`dropdown` 设 `max-height` 并按 S4 的公式分配 `-options` 的 `flex-basis`），下一帧再回读一次；
  3. 诊断写 `barH`（真实高度）与 `boxH`、`optionsH`。

### S3. 第三方框：标题必须可折叠，「全部」必须能切回
- 要求：点击我们插入的分组标题 → 收起/展开该组行（`wbo-foreign-collapsed` + 行 `display:none`），点第二次恢复；胶囊「全部」= 清除组过滤并恢复全部行；**折叠状态与胶囊状态互不覆盖**（折叠是行可见性，胶囊是组过滤；点胶囊时先清折叠）。
- 红 E2E：夹具 dropdown > search-box + bar + options(12 行，2 组)：`barH>=28`、`pills>=2`、点第二组只剩该组行、点标题折叠后该组行消失、再点恢复、「全部」还原 12 行。

### S4. 第三方框高度按 R1 公式分配
- `dropdown` 高度 = `min(CAP, N 行 × rowH + barH + 标题行数 × headH)`；`-options` 取剩余并 `overflow-y:auto`；N 用设置值（手机 6 / 桌面 8）。

### S5. 全局块折叠必须按视图隔离（R7 补充）
- 现象：在「全局世界书」胶囊里展开全局块 → 切「剧情/文风」也展开。
- 要求：fold key 带视图：`dropdownCollapsedSingle['globals@'+activePill]`；**任何视图默认折叠**，只有用户在该视图手动展开过才展开；「全部」视图仍走原键。禁止用一个全局 key 串所有视图。

### 验收
- 单测 **256/256** + 新增（px≥contentH、折叠键按视图）；
- E2E **140/140** + 新增 3 条（S1/S3/S5）；
- 诊断：`barH / boxH / optionsH / px / contentH / clampedByContainer` 全部可读；
- 版本 **2.35.248**，只推 `dev`；第三方 class 一律语义片段 + 前缀脱敏。

### S6（同批，用户追加）：切胶囊后高度/内容**滞后一档**
- 现象（用户 2026-12-01）：从「全局世界书」胶囊（只显示 4 行）切到**下一个**普通分组，看到的仍是 4 行的旧框、也看不到该组标题；再切到**下下个**分组才正常。
- 判断：切换后高度与内容用的是**上一视图的快照** —— 要么 `applyPickerListCap` 在本轮渲染落地前就跑完（读到旧 `contentH`），要么 `dataset.wboCapSig` 的签名里**没有 activePillId**，于是同签名直接命中缓存、跳过了重算。
- 要求：
  1. 胶囊切换必须**先渲染新视图，再在同一轮末尾重算高度**（rAF 或渲染函数末尾按序），不许用上一轮的结果；
  2. 高度签名**必须包含 `activePillId`**（及 `isolated`），换了视图一律视为不同签名、强制重算；
  3. 切换后立刻断言：`px ≈ 新视图的 contentH+2`（≤CAP 时）且 `px ≈ clientHeight`；不满足就在下一帧再算一次，并把 `capStaleRecomputed=1` 写进诊断。
- 红 E2E：夹具「全局 4 行」→ 点下一组（该组 6 行）→ 断言 `clientHeight` 立刻 ≥ 6 行且该组标题在可视区内；再点第三组同理。旧代码在第一次切换时仍是 4 行。

### S7（同批）：滚动位置不记忆，重开回到开头（AGENTS §0·R13）
- 现象（用户 2026-12-01）：列表下滑到某处，关掉再打开**回到开头**；用户强调这条他早就要求过。
- 要求：
  1. 记忆键 = **滚动 + 视图**（「全部」/ 每个分组胶囊 / 已收藏 / 全局各一份），禁止共用一个全局 scrollTop；
  2. **恢复时机在内容渲染完成之后**（rAF 内），按 `scrollHeight - clientHeight` 夹取；越界只夹取、**不许归零**；
  3. 保存时机：滚动（去抖 150ms）+ 关闭下拉前 flush；收起/切换胶囊不清记忆；
  4. 诊断：`scrollMemory: { key, saved, applied, clamped }`，真机一次上传就能核对。
- 红 E2E：同一胶囊滚到中部 → 关闭 → 重开 → `scrollTop` 与关闭前差 ≤2px；换胶囊再换回来也各自恢复；内容变短时夹取而不是归零。

### S8（同批，**用户点名**）：在普通分组里展开「全局世界书」→ 高度被截断成 4 行
- 现象（用户 2026-12-01）：在「剧情」等普通分组胶囊里点开「全局世界书」块 → 该块只显示约 4 行，被截断。
- 为什么 S1 没兜住：S1 的 `px ≥ contentH` 是**兜底断言**，但展开态的**公式本身**只按"被点中的那一组"算行数（`bookCount = 展开组的行数`）；而在分组视图里展开的是**全局块**，该组自身行数为 0 → 公式给出极小值，兜底若也一样用错的行集合就继续截断。
- 要求（展开态一律按"**实际展开的那个块**"算）：
  1. 找到**真正处于展开态的块**（可能是全局块 `data-mp-globals-sec`、已收藏块、或普通分组），`bookCount = 该块内的行数`（上限 7），`barsAbove = 该块在本视图里的位置`；
  2. `px = min(CAP, max(公式值, contentH + 2))` —— **两个分支都必须让 `px ≥ contentH + 2`**（内容 ≤CAP 时），公式不再是唯一来源；
  3. 展开状态下禁止再走"全部视图"的 `rowH × N` 分支；也禁止用 `groupCount` 推断展开块；
  4. 诊断：`cap.expandedBlock`（`globals` / `pinned` / `group:<gid>` / `none`）、`bookCount`、`contentH`、`px`，下次上传一眼能看出取错了哪一块。
- 红 E2E：夹具 = 普通分组「剧情」（2 行）+ 全局块（6 行）；进「剧情」→ 点开全局块 → 断言 `clientHeight ≥ 6 行 + 组头` 且全局块 6 行全可见（旧代码约 4 行）。再对「已收藏」块做同样断言。

### S9（电脑第三方框）：分组标题**重复多次**、顺序不按用户设置（截图证据）
- 截图现象：胶囊行为「全部 / 测试(2) / 未分组(34) / 缝合(21) / User人设(27) / …」，但列表里 **「测试(2)」「未分组(34)」「缝合(21)」「User人设(27)」「未分组(34)」「文风(20)」「未分组(34)」反复出现** —— 同一组的标题被插了多次，「未分组」也没排在最后。
- 根因方向：heads 是按"每一行匹配到的组"逐个插的，没有做**组去重**，也没有按 `orderSectionsForExternalDropdown()`（未分组最后）的顺序；第三方的行本身是平铺的，组会交错出现，于是标题跟着交错、重复。
- 要求：
  1. **一组只出现一次标题**：按 `orderSectionsForExternalDropdown(orderedSections)` 的顺序，为每个**有行的组**各插一个标题，标题下紧跟该组的所有行（**行可以被移动到标题下**——这是我们自己的容器，允许重排；但不得删行、不得改点击行为与 `data-value`）；
  2. 排序严格按用户设置：普通分组 → **未分组最后**；「已全局/已收藏」若存在放最前；
  3. 搜索态不分组（保持）；
  4. 幂等：每次刷新先移除自己的标题再按上面的规则重建，**禁止叠加**；
  5. 诊断：`foreignGrouping.headsOrder`（标题 id 序列）与 `duplicateHeads`（重复计数，必须为 0）。
- 红 E2E：夹具行顺序 = 测试2、未分组、缝合、User人设、未分组、文风、未分组 → 断言标题序列 = `测试 → 缝合 → User人设 → 文风 → 未分组`（各一次）、`duplicateHeads = 0`、未分组在最后。

### S10（手机）：全部视图又变成"一堆"，行数不受限（R1 回归）
- 要求：回到 R1 ——「全部」无展开 = **严格 `rowH × 6 + 3`**（手机），且 `px ≈ clientHeight`；任何"内容适配"都不许出现在「全部」分支；诊断 `限高` 行必须显示 `mode=n-bars`、`capGroups=6`。

### S11（角色世界书行）：两行文本被塞进一行高度，上下都被截断（R6 补充）
- 现象（用户 2026-12-01）：角色世界书分组里"角色名 + 世界书名"两行显示，但**行高只按一行算**，上半与下半都被裁掉。
- 要求：两行模式下行的 `min-height` 必须容纳两行文本（`2 × line-height × fontSize + padding`，实测 ≥ 36px，且与 `bookRowH` 一致）；`-webkit-line-clamp:2` 保留；**不许**用固定 `height` 覆盖内容高度；顶部 bare 块仍单行。
- 判据：E2E 取一行两行文本，断言 `scrollHeight <= clientHeight + 1`（不裁切）且 `clientHeight >= 2*lineH`。

### S12（**覆盖 S3/S9 的实现方式**）：第二个全局框必须**复用第一个全局框的同一套分组模型**
- 用户原话：「为什么不能模仿第一个全局框的格式？」现状是我们在第三方框里另写了一套「按行匹配组」的逻辑 → 没有「已开启的全局世界书」块、没有「★ 已收藏」块、排序不按设置、标题也不能点击折叠。
- **决定（不是再补丁）**：第三方框只允许有一个**适配层**，把它的行映射成 `{ value, text }`；**其余全部复用主全局框的既有实现**：
  1. 同一份**分组模型**：`已开启的全局世界书`（mounted）+ `★ 已收藏`（pinned）+ 各普通分组，顺序走 `orderSectionsForExternalDropdown()`（**未分组最后**）；
  2. 同一套**胶囊**（`.wbo-dd-filter-bar` + `[data-wbo-pill]`，含「全部」），点击只过滤该容器的行；
  3. 同一套**标题折叠**（点击标题收起/展开该组行），折叠键按视图隔离（R7 补充）；
  4. 同一套**空态**（组内无行时给中性提示，不渲染空块）；
  5. **禁止**再写第三方专用的分组排序/去重逻辑；适配层只负责"哪一行是哪个 value / 文本是什么"。
- 验收：同一夹具分别喂给主全局框与第三方框，断言两者的**标题序列、胶囊序列、折叠行为、空态文案**完全一致（可把渲染结果序列化成字符串比较）。
