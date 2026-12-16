# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.464）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.464**。
- 2.35.463 的去重副行/徽章/卡片头微调已推送 `dev` / `main`（`1dbd8ae`）；本版清理收藏库展开预览区重复信息。

## 2.35.464 已完成
- 收藏库卡片展开预览不再重复渲染 `.wbo-stitch-inline-meta` 内的 `来源：…` 与 `对比` 按钮。
- 仅保留轻量字数提示：`正文 · N 字`，新增 `.wbo-stitch-inline-meta.is-count-only` 紧凑弱化样式（10.5px、左对齐、0.85 透明度）。
- 卡片头部原有的来源书名和「对比」按钮保持不变。
- 浏览器测试补充：展开收藏条目后头部的对比按钮仍在、展开面板内 `data-open-diff` 数为 0、无「来源：」文案、提示严格为 `正文 · N 字`。

## 验证
- 全量单测：**571/571 通过**；`tests/agents-contract.test.mjs` **7/7 通过**。
- `stitch-favorite-batch-toggle.browser.mjs` **2/2 通过**（含收藏展开预览去重断言）。
- 真机 iOS/TauriTavern 仍需设备复验；旧审计项「条目分组单条开关」双重建仍可后续优化。

## 审计报告状态
- `Worldbook_Organizer_Dev_Audit_2_35_459(1).md` 已通读（166 行）；报告中的 P0/P1 审计项不在本版改动范围内，尚未逐项修复。
