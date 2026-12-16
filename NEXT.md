# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.462）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.462**。
- 2.35.461 的收藏库行固定 `is-on` 已推送 `dev` / `main`（`a4a9c72`）；本版加入收藏单条默认开启与多选批量开关。

## 2.35.462 已完成
- **收藏单条默认开启**：`applyDraftStitchEntries` 仅在 `srcKind === 'favorites' && cleanUids.length === 1` 时把映射后的新条目标记为开启（世界书 `disable:false`，预设 `enabled:true`）；收藏库原数据不改。收藏库批量 `>=2` 条、世界书/预设互拖仍保留各自原开关状态。
- **批量开关**：`stitch-draft.js` 新增 `applyDraftToggleEntries(kind,payload,uids,nextEnabled)`，一次深拷贝/单次变更返回 `summary.changedCount`、`changedUids` 与聚合 toggle 状态；世界书条目与预设 prompts + 活动 prompt_order 同步更新。
- **多选底栏**：世界书/预设已选 `>=1` 时显示 `data-batch-toggle-enabled` 轻量按钮；所选存在任意已开启则文案「关闭」/title「关闭所选 N 条」，全部关闭则「开启」/title「开启所选 N 条」。点击走 `applyTargetDraftMutation` 产生**一条撤销记录**、可撤回、静默刷新，无成功 Toast。
- **手机窄屏**：多选底栏强制上行统计/全选/清空、下行动作按钮右对齐并可自然折行；`scrollWidth <= clientWidth` 无溢出。

## 验证
- 全量单测：**571/571 通过**；`tests/agents-contract.test.mjs` **7/7 通过**。
- 新增单测 `stitch-favorite-batch-toggle.test.mjs`：单条/批量收藏→世界书/预设、世界书互拖状态保持、世界书/预设批量 toggle 与不可变输入。
- 新增浏览器 `stitch-favorite-batch-toggle.browser.mjs` **2/2**：手机底栏两行无溢出、批量关闭/开启/单条撤销、无 Toast、收藏单条开启与批量 3 条保持原状态。
- 真机 iOS/TauriTavern 仍需设备复验；旧审计项「条目分组单条开关」双重建仍可后续优化。
