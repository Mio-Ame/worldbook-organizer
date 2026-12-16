# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.472）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.472**。

## 2.35.472 已完成
- P1-6：第三方增强工具栏 ResizeObserver 改为 rAF 写入且高度不变短路；移动端编辑器触发位 RO 改调 `scheduleMobileEditorTriggerPlacement()`。
- P1-10（部分）：取消快捷排除浮层硬编码 sans 字体；`#wbo-restore-pill` 补 `.wbo-theme-scope`；`.wbo-acc-fav-popover` 纳入 R19/R43 portal 字体与软色令牌映射。`.weg-modal/.weg-floating-menu` 字体与 iOS 锁字仍有缺口。
- 2.35.471 已完成：P0-1/P0-2/P0-3、P1-1～P1-5。
- 旧 2.35.459 P2-8/P2-9 已清零。

## 仍未完成（新 2.35.466）
- P0-4 收藏浮层/撤回条脱离全量重绘。
- P1-7 单侧轻操作/切书/收藏跳转局部刷新；P1-8 Diff/去重/分组/AI 整理轻操作局部更新；P1-9 Quick Hub/管理分组滚动恢复；P1-10 的 `.weg-modal/.weg-floating-menu` 字体/缩放/锁字；P1-11 跨主题硬编码色与按钮降噪。
- P2-1～P2-12 新报告剩余项。

## 验证
- 全量单测：**576/576 通过**；`tests/agents-contract.test.mjs`：**7/7 通过**。
- 真机 iOS/TauriTavern 仍需设备复验。
