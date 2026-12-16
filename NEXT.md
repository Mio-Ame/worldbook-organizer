# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.467）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.467**。
- 在 2.35.466 审计修复与 portal 免重绘基础上，补齐滚动锚点与单侧切换 DOM 保持。

## 2.35.467 已完成
- 缝合台滚动恢复升级为锚点优先：
  - `capturePaneListAnchor` 记录当前列表顶部可见的 `[data-entry-uid]` / `[data-group-id]` 与相对偏移；
  - `restoreListScrollPosition` 优先让锚点回到原相对视口位置，锚点不存在或几何无变化时回退数字 `scrollTop`；
  - 同步保留 `leftScrollMem/rightScrollMem` 的旧语义（单侧切换目标用新 key 的记忆），新增 `leftScrollAnchors/rightScrollAnchors`。
- 单侧纯浏览切换保持对侧 DOM：
  - `render({ changedSide })` 保留未变化侧的 `[data-stitch-pane]` 节点（连同内部展开 textarea、滚动状态和监听）；
  - 对侧只调用 `syncPaneDiffBadges` 原地更新/增删差异徽章；
  - `restoreScrollPositions` 在 `syncPaneCompactHeads`、portal/状态条同步完成之后执行并补一次 rAF 复查。
- 扫描页：新增顶部可见卡片锚点捕获/恢复；`rerenderScanBody`、重新扫描完成与导入完成三处 `body.innerHTML = renderModalBody()` 均包裹恢复，优先锚点，失败回退 `.wbo-step-scroll`/`.wbo-modal-body` scrollTop。
- 去重页：
  - 卡片加入 `data-dedup-card` 标识；`render({ preserveScroll:true })` 优先按顶部可见卡片锚点恢复；
  - 底部栏改为常驻DOM并按需显隐，勾选/取消复选框仅更新当前 checkbox、底部计数/风险提示，不再整页重建。

## 验证
- 全量单测：**578/578 通过**；`tests/agents-contract.test.mjs`：**7/7 通过**。
- 新增 `stitch-scroll-anchor.browser.mjs`：1/1 通过。展开左栏长条目并滚到中部后，右栏在预设浏览/载入预设/收藏库/收藏分组/世界书间切换：左栏 pane/list/anchor/展开编辑器节点身份不变，scrollTop、锚点偏移、编辑器顶部像素差 ≤0.5px。
- `stitch-portal-no-rerender.browser.mjs`：2/2 通过。
- 既有 `dedup-layout.browser.mjs`：4/4 通过；`scan-coverage.browser.mjs`：2/2 通过。
- 真机 iOS/TauriTavern 仍需设备复验；2.35.466 记录中的未完成 P2-1/7/8/9 与 P1-7 增量渲染/分页仍待后续处理。
