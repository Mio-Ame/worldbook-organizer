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
