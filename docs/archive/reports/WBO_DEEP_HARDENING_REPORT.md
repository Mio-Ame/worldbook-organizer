# Worldbook Organizer 定向深挖加固（Deep Hardening）审计报告

- **目标仓库**：`Mio-Ame/worldbook-organizer`
- **基准分支**：`dev`（`e4c58c6`）
- **作业分支**：`auto/wbo-deep-hardening`（严禁改动或推送 `main` 与 `dev`）
- **Node 运行环境**：`v22.14.0`
- **最终门禁结果**：`npm test` **1135 / 1135 全部通过（0 失败）**；静态红线审计脚本 `node scripts/audit-wbo-redlines.mjs` **6 / 6 全部通过**。
- **禁动文件核验**：`AGENTS.md`、`styles/30-dropdown-select2.css`、`styles/31-editor-dropdown.css`、`styles/95-ui-liquid.css`、`styles/96-entry-groups-liquid.css` 及全部既有契约测试均保持 **0 修改**。

---

## 一、分轮提交与变更汇总

| 轮次 | Commit Hash | 主题 | 改动文件数 | 增删行数 | 门禁 `npm test` |
| --- | --- | --- | ---: | ---: | --- |
| Round 1 | `6b68a39` | 全局监听、定时器与 Observer 生命周期清理 | 5 | `+258 / -3` | `1119 / 1119` PASS |
| Round 2 | `4d3423f` | `innerHTML` 与外部不可信文本 XSS 边界审计 | 5 | `+93 / -12` | `1123 / 1123` PASS |
| Round 3 | `06b1744` | 高频 `input` / `scroll` / `resize` 与中文 IME 输入加固 | 5 | `+195 / -51` | `1126 / 1126` PASS |
| Round 4 | `cf821de` | 异步写操作并发重入锁与异常恢复 | 4 | `+202 / -87` | `1129 / 1129` PASS |
| Round 5 | `ca35228` | TauriTavern 2.5.1 + iOS WKWebView 专项体检 | 2 | `+119 / -2` | `1132 / 1132` PASS |
| Round 6 | `cc1dfc1` | 固化静态红线守卫脚本 + 回归测试 | 2 | `+301 / -0` | `1135 / 1135` PASS |
| Round 7 | 本报告提交（`HEAD`） | 全量审计核验与产出 `WBO_DEEP_HARDENING_REPORT.md` | 1 | 仅本报告 | `1135 / 1135` PASS |

> 前六轮代码与测试累计变更（`git diff dev...cc1dfc1 --stat`）：**20 个文件，+1168 / -155 行**（零新增 `console.log` / `console.debug` / `console.trace`，零误伤禁动文件）。

---

## 二、发现并修复的问题清单（按 P0 / P1 / P2 分级）

### P0（高危：真实安全边界或持续失控风险）

1. **P0 · 搜索高亮与摘要构造器默认未转义 HTML（XSS 缺口）**
   - **文件**：`src/core/stitch.js`（`highlightSearchText`、`buildStitchSearchSnippet`）
   - **根因**：两函数将 `escapeHtml` 参数默认设为恒等函数 `(v) => String(v ?? '')`。调用方若省略第 3/4 个参数直接将结果写入 `innerHTML`，来自世界书条目、标题、触发词的恶意载荷（如 `<img src=x onerror=alert(1)>`）将直接注入 DOM。
   - **修复**：引入内置 `defaultEscapeHtml`（完整转义 `& < > " '`）作为安全默认实现。

2. **P0 · `middleNameHtml` 默认 `escapeHtml` 缺失与分组检测弹窗标题/提示未转义（XSS 缺口）**
   - **文件**：`src/middle-name.js`（`middleNameHtml`）、`src/entry-groups/panel-dialogs.js`（自动分组检测子弹窗）
   - **根因**：`middleNameHtml` 未对 `escapeHtml` 提供默认转义实现；`panel-dialogs.js` 将 `title`、`emptyTitle`、`emptyHint` 直接插入 `innerHTML` 模板字符串；`src/panel-stitch.js` 中 `favPill(gid, label)` 依赖外部调用方预先转义。
   - **修复**：为 `middleNameHtml` 补齐默认 HTML 转义；在 `panel-dialogs.js` 对 `${esc(title)}` / `${esc(emptyTitle)}` / `${esc(emptyHint)}` 统一转义；将 `esc(gid)` 与 `esc(label)` 收口至 `favPill` 内部。

3. **P0 · 原生选择器高度计算 rAF 无限重算风险与重复挂载叠罗汉 Observer/Timer**
   - **文件**：`src/native-filter/picker-height.js`、`src/native-filter/bar-mount.js`、`src/native-filter/enhanced-popover.js`
   - **根因**：
     - `picker-height.js` 在 `clampedByContainer` 持续成立且缺少重试上限时，存在连续触发 `requestAnimationFrame` 重算及脱离 DOM 后继续执行的隐患；
     - `bar-mount.js` 中 `ensureDropdownSurface(root, ...)` 对同一 `root` 重复调用时会叠建 `MutationObserver` 与 `4000ms` `setInterval`，且脱离 DOM 后未自动 `dispose()`；
     - `enhanced-popover.js` 重建 `_wboSearchPanelWatcher` 前未先断开已有 Observer。
   - **修复**：为 `clampedByContainer` rAF 重算增加单次重试上限（`clampedRetried`）及 `!listEl.isConnected` 守卫；在 `bar-mount.js` 引入 `WeakMap` 幂等清理映射并在 `root` 脱离 DOM 时自动 `dispose()`；在 `enhanced-popover.js` 覆盖前显式调用旧 watcher 的 `disconnect()`（严格保留核心接管逻辑与既有契约行）。

### P1（中高危：并发写重入、状态卡死与 iOS/WebKit 存储配额耗尽）

4. **P1 · 条目手风琴保存/删除/新建缺少互斥锁与 `try/finally` 状态恢复**
   - **文件**：`src/entry-accordion.js`
   - **根因**：快速双击保存、删除或新建条目按钮时可能并发写入同一世界书数据，且异常路径存在按钮卡死在 `disabled` / loading 态的风险。
   - **修复**：为 `saveBtn` 与 `deleteBtn` 共享 `entryWriteBusy` 互斥守卫并包裹 `try/catch/finally` 恢复按钮状态；为 `newBtn` 增加 `creatingEntry` 互斥锁与 `try/finally` 恢复。

5. **P1 · 主面板批量导出/删除/解散空分组与批量导入缺少防重入锁**
   - **文件**：`src/panel-manager.js`、`src/panel-manager-dialogs.js`
   - **根因**：快速连点 `export-all-worldbooks`、`batch-export`、`batch-delete`（含批量解散空分组）、`deleteGroupsByIds` 或重复触发 `#wbo-batch-import-input` 的 `change` 回调，可能并发触发多路写入或重复导出。
   - **修复**：在 `panel-manager.js` 增加 `modal._wboBatchActionBusy` 与 `modal._wboBatchImportOpening` 互斥锁及 `try/finally` 兜底释放；在 `panel-manager-dialogs.js` 为 `deleteGroupsByIds` 增加 `deletingGroups` 互斥锁与 `try/finally`。

6. **P1 · 缝合项目 `localStorage` 兜底写入无体积上限（iOS WKWebView 5 MiB 配额隐患）**
   - **文件**：`src/stitch-projects.js`
   - **根因**：当 IndexedDB 不可用而降级写入 `localStorage` 时，大型缝合快照可能接近或击穿 WebKit 同源 5 MiB 配额上限，连带挤占主应用及其他插件的 `localStorage` 空间。
   - **修复**：在 `writeFallbackList` 中增加 `LS_FALLBACK_MAX_CHARS = 1_000_000`（约 2 MiB UTF-16 安全阈值，可通过 `maxLocalStorageChars` 配置），超限时直接跳过 `localStorage.setItem` 并平稳降级至 `memoryMap`，同时标记 `storageFallback: true` 与 `persistenceWarning`。

### P2（体验与性能加固：IME 组合态、高频事件节流与残留引用清理）

7. **P2 · 中文 IME 输入组合态未拦截与高频 `input`/`scroll`/`resize` 缺少 rAF 合并及 `passive`**
   - **文件**：`src/panel-stitch-ai.js`、`src/panel-search-view.js`、`src/panel-stitch.js`、`src/entry-accordion.js`
   - **根因**：拼音未上屏期间反复触发搜索过滤重排 DOM；部分 `visualViewport` / `window` 的 `scroll`/`resize` 监听未声明 `{ passive: true }` 或未用 `requestAnimationFrame` 合并，在 iOS WKWebView 上容易掉帧。
   - **修复**：
     - `panel-stitch-ai.js`：为 `[data-stai-cand-search]` 与 `[data-stai-opt-search]` 封装 `bindPickSearchInput`（处理 `compositionstart`/`compositionend`/`ev?.isComposing` + `120ms` 防抖，清空/确认提交立即执行），并在 `cleanup()` 清理全部计时器；
     - `panel-search-view.js`：用 `scheduleSizeToViewport` 对视口重算做 rAF 合并，为 `visualViewport` 与 `globalThis` 监听补齐 `{ passive: true }` 并在清理阶段取消挂起 rAF；
     - `panel-stitch.js`：为 `vv` / 全局捕获滚动补齐 `{ passive: true }`，为 `.wbo-stitch-status-strip` 滚动回调增加 `stripScrollRaf` 合并，为收藏/预设搜索框补齐 IME 组合态守卫；
     - `entry-accordion.js`：为 `findInput`、`searchInput` 及 `[data-acc-fav-new-input]` 补齐 IME 组合态守卫。

8. **P2 · 缝合弹窗销毁与拖拽中止边界清理**
   - **文件**：`src/panel-stitch.js`
   - **根因**：`disposeStitchModal` 未将 `stripRaf` 置 `0`；`startRowPointerDrag` 清理回调无条件清空 `activeDragAbort` 存在竞态隐患。
   - **修复**：在 `disposeStitchModal` 中归零 `stripRaf`，并在 `startRowPointerDrag` 清理时校验 `if (activeDragAbort === cleanup) activeDragAbort = null`。

---

## 三、已审计并确认无需改动 / 刻意保留的区域

| 审计范围 | 结论 | 理由 |
| --- | --- | --- |
| `src/panel-manager.js`、`src/panel-window.js`、`src/entry-groups/lifecycle.js`、`src/panel-stitch-diff.js`、`src/native-filter.js` | 已安全，保留原实现 | 均已采用 `AbortController`（如 `_lifecycle`）或配对 `dispose`/清理链路，不存在重复打开/关闭累积泄漏。 |
| `src/panel-organize.js`、`src/panel-token-inspector.js`、`src/panel-search-view.js`、`src/panel-dedup.js`、`src/panel-scan-view.js`、`src/panel-import-rules.js`、`openConfirmDialog`、`createSubModal` | 已安全，保留原实现 | 全仓 6 处 HTML 转义工具均完整覆盖 `& < > " '`，上述模块拼入 `innerHTML` 的外部不可信字段均已正确转义。 |
| `src/panel-dedup.js`、`src/panel-organize.js`、`src/panel-stitch.js`（缝合保存）、`src/entry-groups/panel.js`、`src/batch-worldbook-io.js` | 已安全，保留原实现 | 均已存在在途写操作锁与 `try/finally` 状态恢复，无需重复加锁。 |
| `src/download-url.js` 及其他 `localStorage` 写入点（`crumbs.js`、`diag-stats.js`、`desktop-window.js`、`host.js`、`diag-report.js`、`enhanced-popover.js`、`panel-window.js`） | 已合规，保留原实现 | `download-url.js` 在 `catch` 分支立即调用 `revokeDownloadUrl`、`finally` 移除锚点并注册 `pagehide`/`unload` 兜底清理；其余 `localStorage` 点均为小体积配置/诊断字段且全部包裹 `try/catch`。 |
| 全仓 CSS `:has()` 与 TauriTavern 2.5.1 废弃 API 检查 | 零违规，保留原实现 | 全仓无 `body:has(...)`、无 `--tt-ime-bottom`、无 `__TAURI__.fs`、无 `asset://` 假设，且未覆写原生 `window.fetch`。 |
| 禁动文件与红线样式（`AGENTS.md`、`styles/30-dropdown-select2.css`、`styles/31-editor-dropdown.css`、`styles/95-ui-liquid.css`、`styles/96-entry-groups-liquid.css`） | 严守只读，零改动 | 严格遵守分支与红线要求，并由 Round 6 静态红线守卫脚本持续校验。 |

---

## 四、新增测试清单与最终验证结果

### 1. 新增静态红线守卫脚本
- `scripts/audit-wbo-redlines.mjs`（只读 CLI 与可导入模块），自动校验 6 项红线：
  1. `liquid-backdrop-supports`：`95-ui-liquid.css` / `96-entry-groups-liquid.css` 中无裸露在 `@supports` 外的 `backdrop-filter` / `blur(`；
  2. `liquid-ios-guard`：保留 `@supports (-webkit-touch-callout: none)` 下强制 `backdrop-filter: none !important`；
  3. `liquid-no-cold-blue`：液态玻璃 CSS 中无残留硬编码冷蓝行底（`#f8f9fc`、`#1a1c24`）；
  4. `group-card-no-overflow-hidden`：`.wbo-group` / `.weg-group-card` 无 `overflow: hidden`；
  5. `sticky-headers-opaque`：4 个吸顶头规则完整且保持不透明实底；
  6. `readonly-files-untouched`：`styles/30-dropdown-select2.css`、`styles/31-editor-dropdown.css` 未被越权改动。

### 2. 新增回归测试（共 6 个文件，18 个测试用例）
1. `tests/deep-hardening-round1-lifecycle.test.mjs`（2 个用例）：重复挂载/清理 5 次以上不叠建 Observer/Timer、脱离 DOM 自动清理、picker-height rAF 重试有界。
2. `tests/deep-hardening-round2-xss.test.mjs`（4 个用例）：验证 `<img src=x onerror=alert(1)>`、`"><svg onload=alert(1)>` 等恶意载荷在 `highlightSearchText`、`buildStitchSearchSnippet`、`middleNameHtml`、`panel-dialogs.js` 与 `favPill` 中均被安全转义。
3. `tests/deep-hardening-round3-ime-events.test.mjs`（3 个用例）：验证中文 IME 组合态防触发、搜索防抖与清理、`passive` + rAF 滚动/视口合并。
4. `tests/deep-hardening-round4-reentrancy.test.mjs`（3 个用例）：验证条目手风琴保存/删除/新建与主面板批量导出/删除/解散空分组/批量导入的并发双击互斥锁与异常 `finally` 恢复。
5. `tests/deep-hardening-round5-tt-ios.test.mjs`（3 个用例）：验证 `stitch-projects` `localStorage` 体积阈值保护、全仓无 `body:has(` 及无废弃 TT/Tauri/fetch 覆写。
6. `tests/deep-hardening-round6-redlines.test.mjs`（3 个用例）：验证 `scripts/audit-wbo-redlines.mjs` 正常通过及对违规 CSS 样本的负向拦截能力。

### 3. 最终全量门禁结果
- `node scripts/audit-wbo-redlines.mjs`：**PASS（6 / 6 项通过）**
- `npm test`：**1135 / 1135 通过，0 失败**（较基准 `dev` 的 `1117` 增加 `18` 个新测试，既有测试零删改）

---

## 五、未真机验证项与建议验收步骤（诚实标注）

以下项目依赖真实 SillyTavern / TauriTavern 2.5.1 运行时或 iOS 物理真机环境，在当前沙箱单测环境中 **未真机验证**：

1. **真实内存占用与长时驻留回收（未真机验证）**
   - **建议步骤**：在桌面 Chrome / TauriTavern 2.5.1 中打开 DevTools Memory 面板，连续打开/关闭主面板、缝合弹窗、AI 整理、条目手风琴及原生世界书下拉筛选各 20 次并触发 GC，对比堆快照确认 Detached DOM 与 Observer 数量无持续增长。
2. **iOS WKWebView 真实触控滚动手感与中文输入法体验（未真机验证）**
   - **建议步骤**：在 iOS 真机 TauriTavern 2.5.1 中加载含 200+ 条目的世界书，测试主面板、缝合状态条与搜索视图快速惯性滚动是否掉帧、吸顶头是否出现透底或闪烁；使用系统自带拼音输入法在 AI 缝合候选搜索、预设搜索与手风琴搜索框内连续输入长拼音词组，确认候选未上屏期间无卡顿或焦点丢失。
3. **第三方插件共存与原生 Select2 边界兼容（未真机验证）**
   - **建议步骤**：与常用世界书/主题/快捷栏第三方插件同时启用，验证外部 Select2 下拉框、原生编辑器下拉框的定位与层级未被破坏，批量导入/导出与 Token 检查器菜单项行为与改造前一致。
4. **iOS WebKit `localStorage` 配额临界降级与大文件 Blob 导出（未真机验证）**
   - **建议步骤**：在 iOS WKWebView 中构造超 2 MiB 缝合快照并模拟 IndexedDB 受限场景，确认平稳降级至内存态并展示持久化提示而不触发白屏；执行大体积世界书导出确认下载正常且无内存暴涨。
