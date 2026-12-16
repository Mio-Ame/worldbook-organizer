# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.471）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.471**。
- 旧 2.35.459 审计 P2-8/P2-9 已清零；本轮继续新 2.35.466 审计。

## 2.35.471 已完成（新 2.35.466 审计）
- P0-1：批量替换正则补括号栈任意深度嵌套量词检测；纳入连续单字符量化、多个无界 `.*`/`.+` 段、反向引用；保留 32ms 预算。
- P0-2：native-filter 3 处分组属性选择器 `CSS.escape`（上一版 921ae9c 已提交）。
- P0-3：`.weg-modal` checkbox 主题自绘（上一版已提交）。
- P1-1：扫描弹窗重新扫描/导入重绘前恢复滚动并切回原 `data-cov-tab`；此前通用重绘已有滚动锚点与活动标签恢复。
- P1-2：`switchSideKind` 保留局部 `switchRequest`，`ensureInitialSnapshot` 返回后校验 `paneLoads[side]` 防旧请求覆写新来源。
- P1-3：同名变体推荐优先 `latestImportMs` 降序再比 entryCount；数字括号/版本尾号按降序；仅保留项时间戳严格最大时才贴「较新版」。
- P1-4：`isHeavyWorkbenchOverlay()` 白名单补 `wbo-diffview-modal` 与 `wbo-es-window`。
- P1-5：去重弹窗注册 `visibilitychange`，非扫描中切后台清空 `scoredResults`，cleanup 解绑。

## 尚未处理（新 2.35.466）
- P0-4 收藏浮层/撤回条脱离全量重绘。
- P1-6 ResizeObserver rAF 节流、P1-7 单侧轻操作/收藏跳转局部刷新、P1-8 Diff/去重/分组/AI 整理轻操作局部更新、P1-9 Quick Hub/管理分组滚动恢复、P1-10 字体令牌作用域、P1-11 硬编码色与按钮层级。
- P2-1～P2-12 新报告剩余项（含循环依赖、Toast、死 CSS、长段 Diff 等）。

## 验证
- 全量单测：**576/576 通过**。
- 本轮未重新运行浏览器套件；真机 iOS/TauriTavern 仍需设备复验。
