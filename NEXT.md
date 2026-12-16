# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.465）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.465**。
- 2.35.464 的收藏展开预览清理已推送 `dev` / `main`（`103bf45`）；本版修复 AI 辅助缝合面板暴露收藏库内部 ID。

## 2.35.465 已完成
- 新增并导出 `formatStitchAiSideDisplayName(sideInfo, favoriteGroups, { source })`：
  - 应用目标里的收藏库统一显示 `收藏库（不可写入）`，不输出原始 `name`。
  - 来源侧收藏库映射：`__all__` → `收藏库 · 全部收藏`、`__ungrouped__` → `收藏库 · 未分组`、自定义组 ID → `收藏库 · 分组名`、未知 ID → `收藏库 · 未知分组`。
- `panel-stitch-ai.js` 所有 4 处 `sides.left?.name` / `sides.right?.name` 已改用统一格式化，并静态扫描确认无裸引用残留。
- 新增单测与浏览器测试覆盖目标按钮、思维链适配来源按钮、定位建议来源按钮。

## 验证
- 全量单测：**573/573 通过**；`tests/agents-contract.test.mjs` **7/7 通过**。
- `stitch-ai-side-display.browser.mjs` **1/1 通过**：移动端 AI 弹窗不出现 `__all__`、`__ungrouped__`、`grp_style`，目标/来源按钮文案正确。
- 真机 iOS/TauriTavern 仍需设备复验；旧审计报告 P0/P1 仍未逐项修复。

## 审计报告状态
- `Worldbook_Organizer_Dev_Audit_2_35_459(1).md` 已通读（166 行）；报告中的 P0/P1 审计项尚未逐项修复。
