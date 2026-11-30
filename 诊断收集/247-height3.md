# 247-height3：默认行数 / 严格 N 行 / 真实高度（v2.35.247）

## H1 默认行数
- `allGroupsExpandLimit` 的 `auto` 回退：手机 **6**、桌面/平板 **8**。
- 设置文案同步为「手机 6 行 / 平板与电脑 8 行」；诊断 `resolved` 走同一函数。

## H2 高度四态
- 「全部」无展开：`px = rowH × capGroups + 3`，`mode='n-bars'`，**不再 fit**。
- 单组胶囊 / 收起：`min(rowH × N, contentH + 2)`，仍可 fit。
- 手机与桌面 `applyDesktopResultsFit` 同步。
- 展开组仍按 `(barsAbove+1)rowH + min(books,7)bookRowH - 2`；`bookCount=0` 不进入 expanded。

## H3 真实高度回读
- 写完 `--wbo-mp-list-max` 后读 `clientHeight` 为 `pxEffective`；`clampedByContainer = |pxEffective - px| > 2`。
- `#wbo-mp-list` 增加 `flex:0 0 auto`，防止父 flex 把 290px 压成 98px。
- 诊断 `px / pxEffective / listH / containerH / clampedByContainer` 同源。

## H4 第三方 listbox 框高
- 插入 bar/heads 后给 dropdown 设 `height/min-height/max-height = boxH`；
  `boxH = min(58vh, rowH×6 + barH + headsH)`；
- `-options` 保持 `flex:1 1 auto; min-height:0`；
- 下一帧回读 `boxH` 写入 `foreignGrouping.boxH`；
- M2 测试断言 bar 与首个标题完整在 dropdown 内、`options` flex 正确。

## H5 状态机
- `expanded` 分支必须 `bookCount >= 1`；否则落 `n-bars`/`fit`。
- `cap.state` 与 `cap.expanded` 自洽；`dropdownLimit.expanded/collapsed` 仍由同一渲染统计产出。
- H5 E2E 检查 all view 不出现 `state=expanded` 且 `bookCount=0`。

## 测试
- 单测 **256/256**（254 + `tests/clone/247.test.mjs` 2 条默认行数）
- E2E **140/140**（137 + H2/H3/H5 三条；H4 断言并入 M2）
- 新增：`247 H2` / `247 H3` / `247 H5`；`the all view expands...` 的 `auto→6组` 已同步。
- 版本 **2.35.247**，只推 `dev`。
