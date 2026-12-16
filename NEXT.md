# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.470）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.470**。
- 旧审计 2.35.459 的 P2-8/P2-9 待办已清零；新审计 2.35.466 已通读，本轮仅先处理其中 P0-2/P0-3。

## 2.35.470 已完成（旧 P2-8/P2-9 清零）
- `native-filter.js`、`grouped-select-control.js`、`mobile-editor-picker.js` 的 ★/☆ 文本星标改为 SVG（`fill=currentColor` / `none`）；`syncEnhancedPinButton` 同步更新 SVG fill。
- `panel-organize.js` 自定义规则 chip 删除 × 改为 `wboIcon('x')`；`panel-search.js`、`panel-stitch.js` 历史/替换删除 × 图标化；`picker-search.js` 清空按钮 SVG 化。
- 全仓 43 个无跨文件引用的导出已降级为模块内声明；删除仅测试引用的 `src/entry-groups/pin-icon.js` 与对应测试。
- 删除 `styles/20-manager-lists.css` 连续 3 块被完全覆盖的 `.wbo-pills-rail.is-expanded` 历史规则。
- 相关旧测试 `core-panel.test.mjs` 的星标断言更新为验证 SVG fill 切换；单测数量由 578 变为 576（删除 pin-icon 2 项）。

## 新审计 2.35.466 进度
- 已处理 P0-2：`enhanced-popover.js`、`diag-report.js`、`diagnostics.js` 的 `data-wbo-dd-group` 选择器改用 `CSS.escape`。
- 已处理 P0-3：`src/entry-groups/style.css` 为 `.weg-modal input[type=checkbox]` 补主题自绘、check、focus-visible 样式。
- 尚未处理：P0-1 深层 ReDoS 括号栈、P0-4 收藏浮层/撤回条脱离全量重绘；P1-1～P1-11；其余 P2（含 2.35.466 新 P2-1～P2-12）。

## 验证
- 全量单测：**576/576 通过**；`tests/agents-contract.test.mjs`：**7/7 通过**。
- 真机 iOS/TauriTavern 仍需设备复验。
