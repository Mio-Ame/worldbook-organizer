# 244 F5：「全局世界书 / ★ 已收藏」按标题 left 对齐（v2.35.244）

## 现状与根因

237 C3 只做了：

- `#wbo-mp-list { --wbo-row-indent:18px }`
- `.wbo-mp-row { padding-left: var(--wbo-row-indent,18px) }`
- E2E 只量手机 picker 合成种子的 `.wbo-mp-row-title`

没覆盖：

1. 快捷面板 / `.wbo-mp-popover` 的 `renderPopRowHtml` 行；
2. 桌面 Select2 的 globals / favorites 镜像行；
3. `.wbo-mp-row-text.is-inline-sub` 把 text 容器改成 `display:flex; gap:6px`，带/不带时盒模型不同；桌面 title 也可能被后插元素顶到 `firstElementChild` 之后。

## 修复

- **判据改 title left**：`.wbo-mp-row-title` / `.wbo-s2-title` 的 `margin-left` / `padding-left` 归零；左缩进只由 `.wbo-mp-row` 的 `--wbo-row-indent` 提供一次。
- **inlineSub 只改副标题**：模板不再给 `.wbo-mp-row-text` 加 `is-inline-sub`；删除该类的 `display/flex-direction/gap` 覆盖。`.wbo-mp-row-text` 保持 `display:flex; gap:6px`；`.wbo-mp-row-sub.is-inline` 只负责副标题。
- **桌面 title 第一**：`syncRowTitles()` 若发现 `.wbo-s2-title` 不是 `.wbo-s2-main` 的第一个元素，就把它移回 `firstElementChild`；模板本身也把 title 放第一。
- **只读几何**：`nativeEntries.rowGeometry` 对最后打开的下拉，按 globals / favorites / 第一个普通组各取第一行，记录：
  - `titleLeft`
  - `rowPadLeft`
  - `textPadLeft`
  - `rowH`
  
  兼容手机 `#wbo-mp-list` / 快捷面板 `#wbo-pop-list` 与桌面 `__active_globals__` / `__globals__` / `__pinned__`。

## 三个 surface 验收

- 手机 picker：`globals and favorites rows share the same first-text left edge`，`|diff| <= 1`，且 `rowGeometry` 两块 titleLeft 差 ≤1。
- 桌面：`desktop globals/favorites rows keep the title left edge and title first`，`|diff| <= 1`，title 是 `.wbo-s2-main` 第一个元素。
- 快捷面板：`quick panel rows use the same title box and left edge as the picker`，`|diff| <= 1`，title 是 text 容器第一个元素。
- 行高 32/36 与 `.wbo-pill` class 契约未改。

## 门禁

- 单测 **254/254**
- E2E 三文件 **128/128**（126 + 2 条）
- §23.5：`qsao 14/6/1/1`、cold `LayoutCount 9 / nodes 468`、sync `5`
- 版本 **2.35.244**
- 说明：本批次只完成 F5；F1~F4（第三方 div 全局下拉胶囊）未动，state 保持 `to-B / owner=B`。
