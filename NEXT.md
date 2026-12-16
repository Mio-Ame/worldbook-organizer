# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.473）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.473**。

## 2.35.473 已完成
- P0-1：正则安全检测加入括号栈任意深度嵌套量词判定，并拦截连续单字符量词、多个无界 `.*`/`.+` 段和反向引用；保留 32ms 预算。
- P1-1：扫描弹窗重扫/导入重绘恢复原 `data-cov-tab` 标签页（滚动锚点此前已补）。
- P1-2：`switchSideKind` 保留局部请求序号，异步快照返回后校验 `paneLoads[side]`，旧请求不再覆写新来源。
- P1-3：同名变体推荐优先按 `latestImportMs` 降序，再比条目数；数字括号/版本尾号降序；仅保留项时间戳严格最大才标「较新版」。
- P1-4：`isHeavyWorkbenchOverlay` 白名单加入 `wbo-diffview-modal` 与 `wbo-es-window`。
- P1-5：去重弹窗注册 `visibilitychange`，非扫描中切后台释放 `scoredResults`，cleanup 解绑。
- 上一版 2.35.472 已完成的 P1-6 ResizeObserver rAF 节流与 P1-10 部分令牌修复保留。

## 仍未完成（新 2.35.466）
- P0-4 收藏浮层/撤回条脱离全量重绘。
- P1-7 单侧轻操作/切书/收藏跳转局部刷新；P1-8 Diff/去重/分组/AI 整理轻操作局部更新；P1-9 Quick Hub/管理分组滚动恢复；P1-10 `.weg-modal/.weg-floating-menu` 字体与 iOS 锁字；P1-11 硬编码色与按钮降噪。
- 新报告 P2-1～P2-12 剩余项。

## 验证
- 全量单测：**576/576 通过**；`tests/agents-contract.test.mjs`：**7/7 通过**。
- 真机 iOS/TauriTavern 仍需设备复验。
