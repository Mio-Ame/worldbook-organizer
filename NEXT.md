# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.459）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.459**。
- 2.35.458 的缝合预览/工具菜单/AI 提示已推送 `dev` / `main`（`724b4ef`）；本版修复缝合台启动顺序、冲突策略持久化与长中文对比退化。

## 2.35.459 已完成
- **缝合台启动 TDZ**：`stitch-draft.js` 改为 `let _sessionStore = null;`，`getStitchSessionStore()` 首次访问才创建；把 `getWorldbookEntryGroupConfig` 从 `host-preset.js` 下沉到 `host.js` 并保持 host-preset 同名再导出，stitch-draft 不再静态依赖 host-preset；静态导入环扫描 0 个环。
- **重复条目冲突弹窗**：`.wbo-stitch-conflict-actions` 纵向全宽堆叠（gap 8px）；主按钮文案改为「作为副本插入（加编号）」；覆盖/跳过为中性次按钮，取消为底部幽灵样式；复选框改为 `data-conflict-remember-forever`「以后都按此处理（可在「工具 → 遇重时」改回）」。
- **遇重策略持久化**：弹窗勾选永久记住或工具菜单选择策略时，均写入 `settings.stitchDuplicatePolicy`、同步 `session.duplicateChoice` 并调用 `saveSettings()`；工具菜单可切回 `ask`。
- **长中文对比两阶段 Diff**：字符矩阵超过 `maxCells` 时按句读/子句切分并做句子级 LCS，再把差异句子做字符级细粒度 diff；仅真实相同占比 `<0.35` 才回退整段高亮。~1500 字段落实测约 6ms。
- **跨行 Hunk 比对**：`M != N` 或逐行平均相似度过低时，将 del/add 块按 `\n` 拼接做区块级 diff，再按行切回；原句从标题移入 `<!-- … -->` 时原句保持 `same`，仅标记短标题与 `<!--`/`-->`。

## 验证
- 全量单测：**567/567 通过**；`tests/agents-contract.test.mjs` **7/7 通过**。
- 新增单测：`stitch-draft-store.test.mjs`（新鲜进程导入 panel-stitch 并访问 session store）、`stitch-diff-two-stage.test.mjs`（400+ 字长中文局部改词 + 中间插入两句；1→2 行注释包装迁移）。
- 新增/复跑浏览器定向：`stitch-inline-preview` **1/1**、`stitch-conflict-policy` **1/1**（手机四按钮全宽、永久记住 copy 重开不弹、工具显示 copy、切回 ask 落盘）、`compare-editing` **8/8**。
- 真机 iOS/TauriTavern 仍需设备复验；旧审计项「条目分组单条开关」双重建仍可后续优化。
