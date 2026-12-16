# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.483）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.483**。

## 本轮完成
- P2-3 剩余：`installErrorCapture` 在传入 signal abort 时复位 `_errorLog.__installed=false`，插件关闭后可重新安装且不残留旧标志。
- 已累计：新 2.35.466 的 P0-1/P0-2/P0-3、P1-1～P1-6、P1-9 主体、P1-10 主体、P1-7 局部、P1-8 去重选择部分、P0-4 大部分路径、P2-2～P2-6、P2-11；旧审计 P2-8/P2-9 清零。

## 尚未完成
- P0-4 新增收藏首次打开/新建分组未关闭路径；P1-7 其余；P1-8 其余；P1-11 硬编码色与按钮层级；新 P2 其余（循环依赖、长段 Diff、滚动微调、徽章/版本号/重复开关、死 CSS/导出等）。

## 验证
- 全量单测：**576/576 通过**；`tests/agents-contract.test.mjs`：**7/7 通过**。
