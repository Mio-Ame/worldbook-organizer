# NEXT · Worldbook Organizer

## 1. 当前目标与基线
- `dev`：`v2.35.325`（已完成 `src/native-filter.js` 六刀模块化拆分，瘦身超 50%）。
- `main`：`v2.35.324`（`51e933a`，零悬浮球正式版，含三项性能优化）。

## 2. 本轮已完成
- 将 `src/native-filter.js` 从 **712 KB 拆瘦至 353 KB（-6,488 行 / -50.4%）**，拆出 6 个独立职责模块：
  - `src/native-filter/grouped-select-control.js`（共用分组选书弹层）
  - `src/native-filter/mobile-editor-picker.js`（手机普通下拉弹层）
  - `src/native-filter/global-dropdown.js`（主全局 & 克隆 Select2 下拉）
  - `src/native-filter/editor-dropdown.js`（桌面普通 Select2 下拉）
  - `src/native-filter/enhanced-popover.js`（第三方增强浮层适配）
  - `src/native-filter/diag-report.js`（只读诊断报告与行几何采样）
- 评估 `startNativeObservers`/`stopNativeObservers` 耦合 29 个内核生命周期句柄，按“不为缩短文件硬加胶水”原则保留在内核。
- 验证：全量单测 282/282（4 并发 6.84s）、隔离 Edge 400 本烟测冷开 **48.5 ms / 0 长任务 / 热开 8.5 ms / 0 运行错误**。

## 3. 不可碰红线
- `AGENTS.md §0`（R1~R24）为冻结需求正本，改前必先征询用户并同步 `docs/用户需求-冻结-v1.md`。
- `main` 零悬浮球；绝不直接修改用户本机 SillyTavern/TauriTavern 安装目录。

## 4. 未验边界与后续待办
- 真机（iOS TauriTavern / Android）尚未实测 `dev v2.35.325` 的 6 模块拆分加载。
- 后续体验优化：R277 快速惯性滚动吸顶透字（固定滚动视口/遮罩方案）接入生产。

## 5. 下一步最小动作
- 用户在真机更新 `dev 2.35.325` 烟测确认各下拉入口正常后，按需决定是否合入 `main` 或推进 R277 滚动优化。
