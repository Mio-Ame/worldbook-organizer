# 240-groupsource：分组数据源与标题同源（v2.35.240）

## 用户证据（v2.35.239）

```
bars: 0  pills: 0
groups: 0
groupHeads: 7  rows: 142
hasGroupsData: true
reason: "noGroups|impossible"
```

条没建，不是因为插入点，而是 `readGroups()` 在这次 open 返回 0 组；同一时刻标题已经插了 7 个。

## 修复

### 1. 只有一个分组源

- `readGroups()` 不再遍历 `<option>`、`selectedOptions`、`mobileGlobalNames` 或已挂载集合。
- 本次 open 只读一次 `_latestClassification.orderedSections`，经 `orderSectionsForExternalDropdown()` 得到 `groupSections`。
- `layoutGlobalGroupRows()` 插入标题时使用**同一个 `groupSections` 常量**，不再自己重新读分类。
- 纯投影在 `src/native-filter/group-source.js#groupsFromSections()`；排除 `pinnedBooks`（收藏是独立合成组），避免把只有收藏书的空分组也做成胶囊。

### 2. groups=0 时从标题反推

- 每个标题节点都带 `data-wbo-group-id`、`data-wbo-group-label`、`data-wbo-group-count`。
- 若 `groups.length===0` 且已有标题：
  - `groupsSource='fromHeads'`；
  - `groupsSourceMismatch=true`；
  - 用 `groupsFromHeads()` 从标题反推 id/label/count，重建胶囊条。
- 标题插入完成后，如果 bar 缺失且标题 ≥2 个，会立即 `renderBar()`，保证兜底路径一定显示。

### 3. 显示规则

- `barEl.hidden = groups.length < 2`：≥2 组（含 `fromHeads` 兜底）必须显示；只有 1 组才隐藏。
- 日志新增 `groupsSource`（`classification` / `fromHeads`）与 `barHiddenReason`（`noGroups` / `oneGroup` / `hidden`）。
- `groupsSourceMismatch` 作为允许的诊断原因出现时，必须同时有 `groupsSource=fromHeads` 且 bar 可见。

## 验证

- 单测 **254/254**
- 分组源单测 **2/2**（`groupsFromSections` 7 组；`groupsFromHeads` 从标题反推）
- 克隆/挂载单测累计 **13/13**
- E2E **122/122**：
  - `mounted globals do not empty the group source`：挂载 2 本书后仍 `pills>=2`、`groupsSource=classification`，reason 无 `noGroups` / `impossible`
  - `group pills and inserted headings share one classification snapshot`：标题带 id、`groups>0`、bar 可见
  - 原“空 option 克隆记录 noGroups”用例改为从 classification 建条
- 版本 **2.35.240**，只推 `dev`
