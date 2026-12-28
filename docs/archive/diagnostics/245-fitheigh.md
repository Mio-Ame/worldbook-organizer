# 245-four：高度 = 内容适配 + N 行上限、已收藏说明、桌面行缩进（v2.35.245）

## 1. 高度契约（AGENTS §44）

- **手机 picker**：`applyPickerListCap()` 重写。
  - `contentH` = 逐块相加：每个 `.wbo-mp-sec` 的可见组头 + body 内可见块（行/提示）高度；**不再读 `scrollHeight`**。
  - `H = min(CAP, rowH × N, contentH + 2)`；`CAP = min(58vh,480px)`。
  - 展开组例外仍按 §31：`(barsAbove+1)×rowH + min(书数,7)×bookRowH + 8`。
  - 删除 `--wbo-mp-list-min` 与 235 的 `rowH × N` 下限；折叠后立即按新的 contentH 缩小，不主动滚动（只保留顶部保护）。
  - `mode = fit | fit-n | expanded | css-cap`，`contentH / px / rowH / capGroups / capPx` 进 `限高` 诊断。
- **桌面 select2**：新增 `applyDesktopResultsFit(resultsList)`，在 `syncResults()` / `layoutGlobalGroupRows()` / editor `decorateGroupItems()` 后调用。
  - 量 `.select2-results__options` 的可见直接块，禁用 `scrollHeight`。
  - 把同一 `H` 写到 `.select2-results` 与 `.select2-results__options` 的 `max-height`（important），`height:auto`；`.select2-dropdown` 的 `height/max-height` 归 auto/none（important），覆盖宿主/第三方写死值。
  - 无 `position:absolute`；bar/行结构未动。
  - `hostCss`（results/dropdown 的 computed height/max-height）进 `限高` 诊断。

## 2. 全局下拉「已收藏」说明

- 抽出 `pinnedGlobalsNote()`（`mountedPinnedCountForNote` + `_latestSettings.pinnedBooks` × mounted 实时集合）作为唯一计数。
- 「全部」的 `appendGroup(PINNED, note)` 与 isolated 分支的 `groupHeading` 共用它；`entering the favorites pill ... keeps the mounted-globals note` 已覆盖。
- 没有重复第二句：空 body 的中性提示照旧。

## 3. 桌面两块行缩进

- `styles/30-dropdown-select2.css`：
  - `#select2-world_editor_select-results { --wbo-s2-row-indent: 12px }`
  - 顶层行与 `.select2-results__options--nested` 行统一 `padding-left: var(--wbo-s2-row-indent,12px) !important`
  - nested `<ul>` 的 `padding-left` 归 0。
- 夹具含真实 optgroup；断言 `rowPadLeft` 相等且 `titleLeft` 差 ≤1。

## 测试

新增/改写：

- `desktop isolated globals view shrinks to its collapsed head`
- `desktop globals-favorites rows keep the same row padding`
- `entering the favorites pill in the global dropdown keeps the mounted-globals note`
- `a single-group view fits three rows of content`
- `a collapsed-only view fits one row`
- `collapsing shrinks the box and never scrolls`
- 替换 `toggling favorites repeatedly never shrinks the list below N rows`（235 下限作废）。

门禁：单测 **254/254**；E2E 三文件 **132/132**；§23.5 指标不退化；版本 **2.35.245**，只推 `dev`。
