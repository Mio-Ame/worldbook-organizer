# 完工报告（只有 B 写）

> 每完成一个批次，在**最上面**新增一节。写清：改了什么文件、哪几条 E2E 从红变绿、还剩什么、版本与提交号。
> 写完后把 `state.json` 的 `phase` 改成 `to-A`、`owner` 改成 `A`。

---

## 批次 235-ux · 进已收藏不展开全局块 / 差集只一处 / 折叠不低于 N 行
- 版本 / 提交：`2.35.235` / `8908c69`（只推了 `dev`）
- 改动文件：
  - `src/native-filter.js` —— `renderGlobalsSectionHtml` 只让 activePillId 强制展开，其它合成块默认 collapsed；新增 `setDropdownGroupCollapsed()`，手机点击按渲染态写；差集提示只保留 head note（带 title），空 body 改中性行；`single` 分支 `px = min(CAP, max(contentH + 2, rowH × N))`，新增 `--wbo-mp-list-min`。
  - `styles/10-base-window.css` —— `#wbo-mp-list` 增加 `min-height: min(var(--wbo-mp-list-min,0px), 480px, 58vh)`。
  - `tests/feedback-round.browser.mjs` —— 新增 3 条 235 用例，更新 pinned-only hint 断言与 group sizing（显式展开 globals）。
  - `AGENTS.md` / `NEXT.md` —— §35、§34、基线 109/109。
- 新增/变更用例（先红后绿）：
  - `entering the favorites pill keeps the globals block folded` —— 修前 globals 未折叠 / 修后 ✅
  - `the pinned hint appears once` —— 修前提示节点 = 2 / 修后 ✅
  - `toggling favorites repeatedly never shrinks the list below N rows` —— 修前折叠后 63px < 5×31 / 修后 ✅
- 测试：单测 `254/254`，E2E 三文件 `109/109`
- 未解决 / 需要 A 决策：
  - 无新增；235 的三条均已闭环。
- 用户能感知到的变化（一句话）：
  - 进「已收藏」只看收藏，其它块保持折叠；差集提示只出现一次；反复折叠/展开后列表至少 5 行。

---

## 批次 234-audit · 只读一致性审计
- 版本 / 提交：`2.35.234` / `c019949`（只推了 `dev`）
- 改动文件：
  - `src/native-filter/diagnostics.js` —— 新增只读 `buildConsistencyAudit()`（四类计数 + 脱敏样本）。
  - `src/native-filter.js` —— 挂 `window.wboAuditConsistency()` 并组装只读快照；不改业务逻辑。
  - `诊断收集/一致性审计-v2.35.234.md` —— 四张表报告。
  - `tests/audit/consistency.test.mjs` / `tests/audit-consistency.browser.mjs` —— 审计专用测试。
- 新增/变更用例（先红后绿）：
  - `consistency audit reports zero conflicts on the fixture` —— 干净夹具四类 = 0 ✅
  - `the audit surfaces a duplicated identity` —— 同一本同时已收藏 + 已全局，第 1 类 ≥1 ✅
- 测试：单测 `254/254`（审计 1/1 单独）；E2E 三文件 `106/106`（审计 E2E 1/1 单独）
- 未解决 / 需要 A 决策：
  - 唯一多重身份是“已收藏 + 已全局”的已知重叠；显示层已按差集处理，未新增修复。是否要把 group 身份从审计样本中剔除，留 A 评估。
  - 页面内无法枚举原生监听；第 4 类用生命周期/观察器/cleanup 代理计数，`listeners: null`，发版前仍需外部 CDP 探针。
- 用户能感知到的变化（一句话）：
  - 只新增一个只读审计入口和报告，不改任何可见行为。

---

## 模板（照这个写）

### 批次 <id> · <一句话标题>
- 版本 / 提交：`2.35.xxx` / `abc1234`（只推了 `dev`）
- 改动文件：
  - `src/xxx.js` —— 做了什么
- 新增/变更用例（先红后绿）：
  - `用例名` —— 修前 <失败表现> / 修后 ✅
- 测试：单测 `254/254`，E2E `xxx/xxx`
- 未解决 / 需要 A 决策：
  - ……
- 用户能感知到的变化（一句话）：
  - ……

---

（暂无历史报告）
