# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.468）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.468**。
- 续修 2.35.459 审计剩余项，滚动锚定与单侧 DOM 保持基础来自 2.35.467。

## 2.35.468 已完成
- P2-1：管理面板重命名弹窗与缝合重命名弹窗均加局部 `saveInFlight/renameSaving` 防重入；回车复用同一包装；保存按钮在 finally 复位；管理弹窗关闭改传 `{ overlay }`。
- P2-7：
  - 缝合拖拽命中：`WeakMap` 缓存 wraps 数组，改为按 `clientY` 二分查找，不再每帧线性遍历数百个 `getBoundingClientRect`。
  - 角色绑定搜索：预归一化 `searchIndex`，`compositionstart/compositionend` 状态位，可见选择器 120ms 防抖；隐藏原生 select 同步刷新以保证键盘/辅助选择；选卡取消过期定时器。
- P1-7：缝合列表默认每栏增量渲染 80 条（收藏平铺与分组累计预算统一）；底部「显示更多（还有 N 条）」每次追加 80 条并局部重绘当前列表；切目标重置 80。超长列表不再首次渲染全部 DOM。
- P2-8（部分）：`native-view.css` 开关轨道/滑块硬编码色改 `SmartTheme*`/`color-mix` 主题派生；`.weg-body` 补 `overflow-x:hidden`；强调胶囊颜色改 `--wbo-danger` / `--wbo-accent-fg`。
- P2-9（部分）：角色卡跳转的 `chid` 属性选择器使用 `CSS.escape`；移除 `entry-groups/style.css` 一处重复的 `#weg-native-entry-controls > .menu_button:focus-visible` 规则块。

## 仍未逐项完成（保持透明）
- P2-8 剩余：`10-base-window.css` 暗色关闭按钮漏 `:active`、`10-base-window.css:1595`、`90-stitch-dedup.css:3036/7456` 色值；16 处静态内联 style 抽 class；★/☆/× 文本符号按钮统一为图标按钮。
- P2-9 剩余：零引用导出清理、`pin-icon.js`（仅测试引用）、全仓重复 CSS 死块收口。

## 验证
- 全量单测：**578/578 通过**；`tests/agents-contract.test.mjs`：**7/7 通过**。
- `character-binding.browser.mjs`：2/2 通过（含防抖后等待与键盘/选卡流程）。
- `stitch-scroll-anchor.browser.mjs`：1/1；`stitch-portal-no-rerender.browser.mjs`：2/2。
- 真机 iOS/TauriTavern 仍需设备复验。
