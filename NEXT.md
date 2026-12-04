# NEXT · Worldbook Organizer

## 1. 当前目标与基线
- 分支：`dev`（版本 `2.35.324`），`main` 保持 `2.35.323`（`32d0923`）未动。
- 目标：在真机（iOS TauriTavern / Android / 桌面）验证三项性能优化与文档瘦身后的稳定性。

## 2. 已完成与改动文件
- [src/native-filter/bar-mount.js](src/native-filter/bar-mount.js)：`syncDropdownTypography` 缓存；`externalPaintTimer` 增加零 DOM CSSOM 指纹预检、脱离 DOM 自毁与 `disposeAllDropdownSurfaces()`；支持 `deferInitialRefresh`。
- [src/native-filter.js](src/native-filter.js)：手机普通下拉 >48 展开书行时首帧两段式渲染（先染 24 行，下一帧补齐）；跳过开框/切胶囊空列表冗余表面刷新；`teardownNativeFilters()` 接入表面兜底清理。
- [tests/bar-mount-perf.test.mjs](tests/bar-mount-perf.test.mjs)：新增字体缓存与 CSSOM 轮询/清理单测。
- [AGENTS.md](AGENTS.md) 与 `docs/archive/`：保留 `§0` 冻结契约不动，归档历史流水账与过期交接文件。

## 3. 不可碰红线
- `AGENTS.md §0`（R1~R24）为冻结需求正本，改前必先征询用户并同步 `docs/用户需求-冻结-v1.md`。
- `main` 零悬浮球；绝不直接修改用户本机 SillyTavern/TauriTavern 安装目录；测试串行 `--test-concurrency=1`。

## 4. 未解决阻塞与未验边界
- 尚未在真实 iOS TauriTavern / Android 设备复验 `2.35.324` 的开框、快滚与换主题表现。
- 后续待办：主目录清理与历史 29 个 worktree 清理；`src/native-filter.js`（684 KB）按职责分拆；R277 快速惯性滚动吸顶透字方案接入。

## 5. 下一步最小动作
- 用户更新 `dev` 至 `2.35.324` 后做真机烟测（开管理器 → 开手机普通/全局下拉 → 切分组/快滚 → 换主题 → 关插件重开）；确认无回退后再决定是否合入 `main`。
