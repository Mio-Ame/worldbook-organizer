# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.461）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.461**。
- 2.35.460 的移动端紧凑字号、Portal 字体继承和复选框修复已推送 `dev` / `main`（`de66813`）；本版修复收藏库条目按原书 disabled 状态变灰的问题。

## 2.35.461 已完成
- 缝合台渲染 `.wbo-stitch-entry-row` 时，行样式使用 `${isFavPane || enabled ? 'is-on' : 'is-off'}`：收藏库视图所有条目固定为 `is-on` 卡片底色与正常文字颜色，不再受收藏时原书 disabled 状态影响。
- 收藏视图的开关点击路径原本就 `kind === 'favorites'` 早退，不修改 `enabled`/`disabled` 数据；跨栏复制、拖入目标书及合并逻辑保持原样。
- 单测补齐：收藏夹具包含 `disabled: true` 的收藏条目，并断言所有 `.is-fav-row` 均带 `is-on` 且不带 `is-off`。

## 验证
- 全量单测：**567/567 通过**；`tests/agents-contract.test.mjs` **7/7 通过**。
- 缝合台相关单测 `stitch-dedup.test.mjs` **29/29 通过**。
- 真机 iOS/TauriTavern 仍需设备复验；旧审计项「条目分组单条开关」双重建仍可后续优化。
