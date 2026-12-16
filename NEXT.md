# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.457）
- 工作分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.457**。
- 本轮在 2.35.456 基础上修复审计报告 P0 全部、P1 主体（P1-9 仅剩条目分组单条开关的双重建仍有优化空间）。

## 本轮已完成的审计修复
- **P0-1** `switchSideKind` 缓存命中时先重建 `session.drafts` 快照，避免切回后内联编辑无草稿记录被静默跳过。
- **P0-2/P0-3** 低内存 `fetchPresetNames` 复用预设管理器名称、跳过整份 `/api/settings/get`；项目快照/本地回退避免 2×–3× `deepClone`。
- **P0-4** 正则防线补充 `{m,n}`、嵌套分组量词与重复分支量词；同步预算 32ms。
- **P0-5/P1-10** 手风琴、条目分组拖拽、全局下拉滚动、缝合分组拖拽均改 rAF 合并；拖拽缓存几何、目标未变跳过 DOM 写入。
- **P1-1..5** 写锁内读盘补 `bypassInFlight`；角色换卡写前失败不再置 `finished`、重读失败保留新绑定名；重命名 `saveMetadata` 失败保留旧书；`migratedToNew` 半成功继续迁移 UI；批量回滚保留磁盘部分绑定并加 `applyInFlight` 锁。
- **P1-6..8** 跨书搜索按低内存降并发/限命中、列表仅存 snippet、展开时按需加载正文、取消时 AbortSignal 真实中断；缓存/删书改用 `isLowMemMobile()`；补齐提前返回的 `visibilitychange` 清理。
- **P1-9/P1-11..14** 全局下拉、条目分组搜索、对比跳转搜索补 IME + 防抖；去重复选框与条目分组批量勾选改就地更新；AI 整理补 AbortController/runSeq；扫描批处理加互斥与 detached 防护；畸形预设 JSON 防护；AI 缝合搜索框改 `type="search"`；星标变量、诊断菜单主题作用域与硬编码色块改主题变量。

## 验证
- `node --test --test-concurrency=1 tests/*.test.mjs`：**563/563 通过**（含新增 `audit-v2-35-457-hardening.test.mjs`）。
- 语法：运行时 JS 全部通过；`agents-contract.test.mjs` 通过。
- 定向浏览器通过：`entry-search-modal`（含懒加载正文/高亮）、`action-layout`、`compare-editing`、`dedup-layout`、`stitch-p0-safety`、`search-align`。
- 旧保留浏览器套件的既有断言失败（与 2.35.456 相同的批次问题）仍需后续更新夹具；真机 iOS 验收待用户设备。
