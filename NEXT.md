# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.463）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.463**。
- 2.35.462 的收藏单条默认开启、多选批量开关已推送 `dev` / `main`（`b10cc34`）；本版只调整世界书去重面板的信息顺序与头部文案。

## 2.35.463 已完成
- **同名变体副行**：`renderBookRowItemHtml` 的副行顺序改为 `[importDate, similarityText]`，固定输出「MM-DD 导入 · 与推荐项相似 XX%」；无导入时间时只显示相似度，保持日期在上下列左对齐。
- **徽章顺序**：`renderSafetyBadges` 改为先状态后推荐：`已全局` → `已绑 …` → `已收藏` → `推荐保留 / 较新版`，绑定徽章保持统一左列。
- **卡片头部**：同名变体卡片头部移除 `· 相似 XX%` 后缀（含 title 提示），只保留 `基准名：<名称>（N 本）`；每本书的相似度继续在副行展示。

## 验证
- 全量单测：**571/571 通过**；`tests/agents-contract.test.mjs` **7/7 通过**。
- `stitch-dedup.test.mjs` **29/29 通过**：新增时间在前、状态徽章在推荐徽章前、卡片头部不含相似度后缀的断言。
- `dedup-layout.browser.mjs` **4/4 通过**。
- 真机 iOS/TauriTavern 仍需设备复验；旧审计项「条目分组单条开关」双重建仍可后续优化。
