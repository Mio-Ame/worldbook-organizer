# 243-nodedrop：真实 `$dropdown[0]` 是 `.select2-container`（v2.35.243）

## 真机证据（A 从用户上传诊断读出）

```
dropdownId = "select2-container select2-container--default select2-container--open"
dd-1 bars=0 pills=0 groupHeads=2 rows=4   reason="noGroups|impossible"
dd-2 bars=0 pills=0 groupHeads=7 rows=141 reason="noGroups|impossible"
```

`measureDropdownBar()` 旧判据：

```js
barInDropdown: barEl.closest('.select2-dropdown') === dropdownEl
```

当 `$dropdown[0]` 是容器时，这条永远 false → `ensureDropdownBar()` 判 `impossible` → 删除 bar。238~242 都因此不可能在真机显示。

## 我是否同意 A 的根因

**同意。** 真机 `$dropdown[0]` 是 `.select2-container`（内有 `.select2-dropdown`），旧的所有权断言必然失败；这是 238~242 在真机全部删条的直接原因。242 的 `section.books`/组数据问题仍成立，但不是本次“条被删”的主因。

## 修复

### 1. 唯一解析函数

`src/native-filter/bar-mount.js#resolveDropdownNode(el)`：

```js
if (el.classList?.contains('select2-dropdown')) return el;
return el.querySelector?.('.select2-dropdown') || el;
```

所有 `$dropdown[0]` 入口都过它：编辑器增强、全局增强、cleanup、`recordDropdownSnapshot`、`wboAuditDropdowns`、徽章同步。

### 2. 所有权判据

`measureDropdownBar()` 改为：

```js
barOwnsNode = barEl.parentElement === dropdownEl; // dropdownEl 是解析后的节点
barInDropdown = barOwnsNode;
```

`impossible` 只在 `mount.ok === false` 时出现；挂载成功但高度被裁只记 `clipped` 并重插一次，不再删条。

### 3. 挂载兜底

`mountBarIntoDropdown(dropdownNode, bar)` 支持：

- `.select2-dropdown > .select2-results`：插在 results 前；
- `.select2-dropdown > <结果 wrapper> > .select2-results`：插在 wrapper 前；
- 其他：prepend。

最终仍断言 `bar.parentElement === dropdownNode`，失败才移除并 `impossible`。

### 4. 胶囊计数改用 byName

`groupsRawFromSections()` 增加 `byNameCounts`：`orderedSections` 只提供 id/名字/顺序，数字从 `_latestClassification.byName` 按 `meta.groupId` 聚合；byName 没有该 gid 才回退 section.books.length。日志新增 `pillLabelsSource: 'byName' | 'sections'`。这样 `books` 为空时不会显示「文风 0」。

### 5. 诊断字段

`dropdownLog` 增加：

- `dropdownRawClass`（解析前 `$dropdown[0]` 类名）
- `dropdownNodeClass`（解析后的节点类名）
- `barOwnsNode`
- `pillLabelsSource`

## 先红后绿

新增 E2E 夹具：打开后把真实 `.select2-dropdown` 包进 `.select2-container`，并把 `inst.$dropdown[0]` 指向容器。

- 旧代码：全局条 `parentIsDropdown=false`，编辑器条等待超时（条被删）。
- 新代码：两条均存在，`parentIsDropdown=true`、`pills>=2`、300ms 后仍在，`barOwnsNode=true`，无 `impossible`。

单测：`resolveDropdownNode` 容器/内层两种结构、容器挂载父节点、byName 标签计数均绿。

## 验收

- 单测 **254/254**
- 243 单测 3/3；克隆/挂载/分组源累计 **20/20**
- E2E 三文件 **126/126**（124 + 2 条新容器夹具）
- §23.5 指标：`qsao 14/6/1/1`、`10-manager-open-cold LayoutCount 9 / nodesAdded 468`、`10-manager-open-sync LayoutCount 5`、`a0-probe` live mutation/resize = 0
- 版本 **2.35.243**，只推 `dev`
- 未触发 235 回滚；232~235 的诊断菜单、克隆接管、视图折叠、已收藏差集、恢复胶囊保留
