# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.481）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.481**。

## 本轮完成
- P2-2：角色浅扫移动档纳入 `isLowMemMobile()`，覆盖 iPadOS 桌面模式。
- P2-3：`teardownPanels()` 复位 `resetStitchSessionStore()`。
- P2-4：角色替换 dialog 观察器 `document.hidden` 直接返回、跳过 `#chat` 内流式变更。
- P2-5：多本「保存并关闭」部分成功后失败时，先 `render({preserveScroll:true})` 刷新已保存栏芯片。
- P2-6：保存旧书 `await commitReplacementOldBook` 后复查 `closed` 直接返回。
- 已累计：新 2.35.466 的 P0-1/P0-2/P0-3、P1-1～P1-6、P1-9 主体、P1-10 主体、P1-7 局部、P1-8 去重选择部分、P0-4 大部分路径、P2-2～P2-6、P2-11；旧审计 P2-8/P2-9 清零。

## 尚未完成
- P0-4 新增收藏首次打开/新建分组未关闭路径；P1-7 其余；P1-8 其余；P1-11 硬编码色与按钮层级；新 P2 其余（循环依赖、诊断重启用、HTTP 回退删书状态、长段 Diff、滚动微调、徽章/版本号/重复开关、死 CSS/导出等）。

## 验证
- 全量单测：**576/576 通过**；`tests/agents-contract.test.mjs`：**7/7 通过**。
