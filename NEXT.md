# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.476）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.476**。

## 本轮完成
- P1-9（Quick Hub 部分）：旧版快捷组合与 Quick Hub 组合列表 `innerHTML` 重绘前后保存/恢复 `scrollTop`；管理分组滚动与原地全选已在 2.35.474 完成。
- P1-7（收藏跳转部分）：收藏跳来源需展开原分组时改 `preserveScroll:true, changedSide:side`，不再清空/重建对侧滚动。
- 已累计：新 2.35.466 的 P0-1/P0-2/P0-3、P1-1～P1-6、P1-9 主体、P1-10 主体；P1-7 的局部项（分组胶囊/新建取消/全部折叠/收藏跳转）；旧审计 P2-8/P2-9 清零。

## 尚未完成
- P0-4 收藏浮层/撤回条脱离全量重绘。
- P1-7 其余单侧切书/提示条等；P1-8 Diff/去重/分组/AI 整理轻操作；P1-11 硬编码色与按钮层级；新 P2-1～P2-12 剩余。

## 验证
- 全量单测：**576/576 通过**；`tests/agents-contract.test.mjs`：**7/7 通过**。
