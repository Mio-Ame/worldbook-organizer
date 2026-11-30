# 239-barhome：胶囊条唯一父节点与单条约束（v2.35.239）

## 用户证据（v2.35.238）

```
instanceId dd-2  isPrimary: true
bars: 1  pills: 8  groups: 7  rows: 4
barH: 34  barVisible: true
barInDropdown: false
reason: "impossible"
```

条本身 34px、可见，但父链里没有当前 `.select2-dropdown`，被挂到了别的容器。

## 修复

### 1. 唯一插入 API

`src/native-filter/bar-mount.js#mountBarIntoDropdown(dropdownEl, bar)`：

1. `const results = dropdownEl.querySelector('.select2-results')`；
2. `results.parentElement === dropdownEl` → `insertBefore(bar, results)`；
3. 否则 `dropdownEl.prepend(bar)`；
4. 插完立刻断言 `bar.parentElement === dropdownEl`；不满足再 prepend；仍不满足 → `bar.remove()`，返回 `impossible`，**不渲染**。

禁止 append 到 `document.body` / `.select2-container` / `results` 内部 / 另一个 dropdown / 缓存旧节点。

### 2. 单条约束

- `ensureDropdownBar()` 挂载成功后调用 `removeOtherGlobalBars(bar)`，全页只保留当前 dropdown 的 `.wbo-global-dd-bar`；
- `impossible` 时移除当前 bar 并清掉所有 `.wbo-global-dd-bar`，宁可 0 条也不飘到别人家里；
- `_openGlobalDropdownCleanups` 的 key 改为 **dropdownEl**（cleanup 上带 `selectEl` 供关闭时反查）；`select2:close` 时移除 bar。

### 3. 日志补字段

`dropdownLog` 每条新增：

- `dropdownId`：`dropdownEl.id || dropdownEl.className`；
- `barParentChain`：bar 向上 3 层的 `tag#id.class` 拼接。

配合已有 `barH / barInDropdown / barVisible`，下次诊断一眼看出 bar 跑到哪。

## 验证

- 单测：
  - `tests/clone/239.test.mjs` 3/3：正常 `.select2-results` 结构、缺少 results 走 prepend、异常结构移除 stray bar；
  - `tests/clone/237.test.mjs` 8/8。
- E2E **120/120**：
  - 打开主框 / 克隆框：`document.querySelectorAll('.wbo-global-dd-bar').length === 1`，且父节点是当前 dropdown；
  - 打开第二条下拉：第一条 bar 已移除，只剩当前；
  - `dropdownLog` 的 `barParentChain` / `dropdownId` 存在，`barInDropdown=true`、`barH>=24`、`reason` 不含 impossible/notInserted；
  - 关闭后 bar 从页面移除（0 条）。
- 单测主门禁 **254/254**；版本 **2.35.239**，只推 `dev`。
