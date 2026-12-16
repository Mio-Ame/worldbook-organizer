# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.466）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.466**。
- 本版连续处理 2.35.459 审计的 P0/P1 批次，以及缝合台纯 portal 开关误触发全量重绘。

## 2.35.466 已完成
- P0-1：`bar-mount.js` 在低内存移动端 / 粗指针 / iOS WebKit 环境跳过内联 `backdrop-filter !important`，并清理已写入的两条内联属性；`--wbo-dropdown-backdrop` 同步不写入。
- P1-1：`createEmptyWorldbookDirect`、`saveBookAsCopyDirect`、`saveImportedBookDirect`、`ensureEmbeddedWorldbookSaved` 在写锁内拉取磁盘真值名称（`/api/worldinfo/list` → `/api/settings/get` 回退）后按小写判重。
- P1-2：角色卡替换确认加 `confirming` 防重入锁、确认返回后复查 closed/busy/finished/source/right；迁入/撤销在 busy/confirming/finished/closed 时拒绝；旧书提交后重建迁移记录管理器。
- P1-3：组织弹窗接入 `closeProtection`（applyInFlight）、取消/成功/保留关闭均指定自身 overlay；回滚 `finally` 无条件恢复取消按钮。
- P1-4：AI 辅助缝合方向卡、切目标侧、自定义方向均改读 `getSidesState?.()[side].kind`，不再读不存在的 `state.leftKind/rightKind`。
- P1-5：项目保存/重命名/恢复使用 `{ clone: false }`，save/rename 返回全新 record 不再二次 deepClone；恢复 undoStack 先过滤可写目标再只克隆保留记录。
- P1-6：`stitch-draft.js` 加入 `clonePresetForStructuralMutation` / `cloneDraftPayloadShell` 浅拷贝壳与受影响节点复制；创建/批量替换/删除/迁入/拼接/分组增删改启停调序不再 deepClone 整个 payload；`stitch-reorder.js` 调序只复制受影响条目/桶。
- P1-7（本轮要求部分）：新增 `refreshOpenPortalMenus()`，只同步触发按钮 `.is-active`/`.is-open`/`aria-expanded` 并 cleanupBodyPortals + mountActiveBodyPortals；语法浮层、工具菜单、paneToolbox、compactFav、rowActionMenu、presetGroupMenu、replacePicker、createMenu、presetPicker 及异步预设名加载不再触发全量 `render()`。长列表 300+ 增量渲染/分页仍未做。
- P1-8：批量替换正则拦截补充连续无界重叠量词、反向引用；既有 32ms 预算保留（≤40ms）。
- P1-9：设置下拉补 `wbo-select`；`.wbo-acc-fav-popover` 生效态样式补齐；主题热切换跳过 `.wbo-mp-popover` / `.wbo-qhub-popover` host 外置浮层。
- P1-10：重写 `bump.mjs <x.y.z>`，同步 manifest / style-manifest / native-filter / style.css 四处版本；本版由该脚本升级。
- P2 顺手加固：P2-2 跨栏复制整组加 `_stitchFlowBusy` 包装守卫；P2-3 对比追加选区补 `tgtCanPersist`；P2-4 全局 dialog 观察器跳过 `.wbo-modal,.wbo-modal-overlay` 子树；P2-5 Quick Hub 主题 surface 传 `observe:false`；P2-6 两处流式扫描低内存并发锁 1，低内存不写 leftCache/rightCache。
- 尚未逐项处理：P2-1 重命名回车竞态、P2-7 拖拽二分/绑定搜索防抖、P2-8 硬编码色值/内联样式/文本符号、P2-9 死代码与重复 CSS；P1-7 的 300+ 增量渲染/分页也未做。

## 验证
- 全量单测：**578/578 通过**（含新增 `audit-235459-fixes.test.mjs` 5 项）。
- `tests/agents-contract.test.mjs`：**7/7 通过**。
- `stitch-portal-no-rerender.browser.mjs`：**2/2 通过**（桌面 ⚠ / 工具 / +新建，以及预设下拉含异步名称加载；左右列表节点身份、scrollTop、childList mutation 均为 0 变化）。
- `stitch-ai-side-display.browser.mjs`：1/1 通过。
- 真机 iOS/TauriTavern 仍需设备复验（尤其 P0-1 低内存表面与 P1-6 内存峰值）。
