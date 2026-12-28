# 242-selfcheck：先自证 groups=0 的根因（v2.35.242）

## 1. 第一步：只读夹具与证据

夹具：`_latestClassification.orderedSections` 有 **7 组**（只带 id/name，`books` 为空），`select` 里只有 **2 本已挂载书**，`rows ≈ 141`。

运行 `tests/clone/242.test.mjs` 得到的只读数字：

```
groupsRaw: 7
groups:    0
dropped:   g-0, g-1, g-2, g-3, g-4, g-5, g-6
effective (readGroups fallback to raw): 7
```

按 A 的 S3 五项口径补齐（同一夹具，`byName` 造 7 组、select 里 2 本已挂载）：

| # | 量 | 值 |
|---|---|---|
| 1 | `orderedSections.length` | **7** |
| 2 | `Σ section.books.length` | **0** |
| 3 | `byName.size` | **7** |
| 4 | `new Set([...byName.values()].map(m => m.groupId)).size` | **7** |
| 5 | `groupsRaw / groups / li[data-wbo-group-id].length` | **7 / 0 / 7** |

按 A 的判定表：`(4)=7 且 (1)=7 且 (2)=0` → **`section.books` 没进桶**。所以直接执行丢弃的是 `count <= 0`，但根因在更上游的 `books` 数据；不是 `mountFilter`。

同一夹具在 `HEAD`（v2.35.240）的 `groupsFromSections()` 上运行：

```
groupsRaw: 7
groups:    0
dropped:   g-0, g-1, g-2, g-3, g-4, g-5, g-6
```

旧实现中执行丢弃的那行源码（`HEAD:src/native-filter/group-source.js`）：

```js
const count = books.filter((book) => {
    const name = typeof book === 'string' ? book : (book?.name || book?.title || '');
    return !excluded.has(name);
}).length;
if (count <= 0) return null;   // ← 7 组在这里被全部丢弃
```

它原本想过滤“只含已收藏书的组”：用 `book.name || book.title` 去比对 `excluded`（收藏书名）。但 `src/core/classify.js` 生成的 section.books 是 `realName / primaryTitle` 的书对象，字段名对不上；而且本次夹具里 `section.books` 本身为空，`count` 恒为 0，所以 7 组全被 `count <= 0` 丢弃。

## 2. 我独立判断的根因

**我独立判断的根因是：`orderedSections[].books` 在该时刻为空/尚未进桶，`count` 因此恒为 0，`if (count <= 0) return null` 把 7 组全部丢弃；不是 `mountFilter`，也不是已挂载集合/option 集合。**

与 A 的判断（过滤器把组滤空）**部分一致**：

- 一致的部分：确实是“组投影时的计数/过滤”导致 0 组，不是插入点；
- 不一致的部分：A 优先怀疑的 `mountFilter` / 已挂载过滤并不成立——`mountFilter` 只看 `mounted>0 && visibleRows===0`，它不会决定 `readGroups` 的组集合；`section.books` 为空才是计数为 0 的直接原因；
- 这也是 235 用 `byName` 计数“本来有”的原因：`byName` 与 `section.books` 是两份可能不同步的数据；但本次按用户要求只删 `readGroups` 的过滤条件，不扩大数据源改动。

## 3. 第二步：只动 `readGroups` 的过滤

- `groupsFromSections()` **只保留** `books.length > 0`；
- 删除 `excludeBooks` / `book.name || book.title` 过滤；
- `groupsRawFromSections()` 保留过滤前的全部 section；
- `readGroups()` 在过滤结果为 0 时使用 `groupsRaw` 建 bar，不因过滤为空而丢条；
- `barEl.hidden` 使用 `groupsRaw.length` / 兜底组数判定（`Math.max(groupsRaw.length, groups.length) < 2` 才隐藏）；
- `reason` 删除 `mountFilter`；新增 `groupsRaw` / `groupsFiltered` / `filterDropped`；
- 插入点 `insertBefore` / `prepend` 未改；232~235 的诊断菜单、克隆接管、视图级折叠、已收藏差集、恢复胶囊均保留。

## 4. 验收

- 单测 **254/254**
- 242 自证单测 **2/2**（7 组 raw / 空 books 丢弃 7 组 / 反向 books 有 7 组）
- 克隆/挂载/分组源单测累计 **17/17**
- E2E **124/124**
- 版本 **2.35.242**，只推 `dev`
- **回滚未触发**：本次夹具与 E2E 均通过，不需要取 `d4b1a37` 的 bar 实现；232~235 其它修复未动。
