# NEXT · Worldbook Organizer

## 1. 当前目标与基线
- `main`：`v2.35.324`（零悬浮球正式版，含三项下拉性能优化与文档瘦身）。
- `dev`：`v2.35.324`（已同步）。

## 2. 本轮已完成
- 字体采样缓存（`syncDropdownTypography`）与主题/视口变化自动失效。
- 样式轮询（`externalPaintTimer`）增加零 DOM CSSOM 指纹预检、脱离 DOM 自毁及停用兜底清理。
- 手机普通下拉大书库两段式首帧渲染 + 跳过开框/切胶囊空列表冗余表面刷新（400 本热开 14.6ms → 8.7ms，`getComputedStyle` 181 → 130 次）。
- 清理 30 个历史 worktree，归档过期交接/历史流水账，瘦身 `AGENTS.md`（保留 §0 冻结正本不变）并落地 L1/L2/L3 三级门禁。

## 3. 不可碰红线
- `AGENTS.md §0`（R1~R24）为冻结需求正本，改前必先征询用户并同步 `docs/用户需求-冻结-v1.md`。
- `main` 零悬浮球；绝不直接修改用户本机 SillyTavern/TauriTavern 安装目录；测试串行 `--test-concurrency=1`。

## 4. 后续待办
- 按职责分拆 `src/native-filter.js`（684 KB），后续新增功能先拆独立小模块。
- R277 快速惯性滚动吸顶透字方案接入与真机复验。

## 5. 下一步最小动作
- 用户在正式版 `main v2.35.324` 正常使用；启动下一轮功能或 `native-filter.js` 拆分前先与用户确认拆分模块边界。
