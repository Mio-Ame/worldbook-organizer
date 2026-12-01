# 交接说明（窗口切换 / 上下文过长时使用）

> **交接时间**：2026-12-01 03:35（Asia/Tokyo）· 交接人：A-old（上下文过长退役）→ **接手人：A-new**
> **未完成项：1 条** —— 「下拉分组切换胶囊条不显示」（唯一阻塞，见 §3；规格在 `inbox-B.md` 批次 `242-selfcheck`）。
> 本文件给"接手本项目的下一个窗口"看。读完它 + `协作/state.json` + `协作/inbox-B.md` 就能接上，不需要历史对话。

---

## 1. 项目与角色

- 仓库：`F:\MyAiProject\01-酒馆-ST\插件与工具\worldbook-organizer`（SillyTavern 扩展 `worldbook-organizer`）
- 分支：`dev`（日常）/ `main`（发布，**不许有任何悬浮球**，见 AGENTS §15）
- 用户：唯一产品负责人，真机 iOS/TauriTavern 440×860，反馈通过「设置 → 诊断 → 上传详细诊断」提供
- 协作：`协作/README.md` 定义了 A（需求/诊断/验收/发布）与 B（实现）的分工，`state.json` 是唯一进度源

## 2. 当前状态（务必先看 `state.json`，本行可能过期）

| 分支 | 提交 | 版本 | 状态 |
|---|---|---|---|
| `main` | `ac0d571` | 2.35.231 | 已发布（含文字泄漏热修），**不含** 232~241 的改动 |
| `dev` | `a5a50f3` | 2.35.240 | 含 232~240；**分组切换胶囊条仍然不显示**（用户连续 6 轮复报） |
| 用户本机 | `ac0d571` | 2.35.231 | 用户**自己手动更新**；A/B **禁止**动 `F:/SillyTavern/**` |

## 3. 未解决的核心问题（唯一阻塞项）

**第三方克隆全局框 / 主框的下拉「分组切换胶囊条」不显示。**

用户诊断证据链（全部来自 `wboBuildDiagnostic('dev').dropdownLog`）：

| 版本 | 关键字段 | 说明 |
|---|---|---|
| 2.35.237 | `bars=1 pills=8 reason=notInserted clipped=true` | 条建了、没插进下拉 |
| 2.35.238 | `bars=1 pills=8 barH=34 barVisible=true barInDropdown=false reason=impossible` | 条有高度但与下拉无关（飘着） |
| 2.35.239 | `bars=0 pills=0 groups=0 heads=7 rows=142 reason=noGroups\|impossible` | 数据读到 0 组 → 条根本没建 |
| 2.35.240 | `groupsSource=classification groups=0 groupHeads=7 rows=141 reason=noGroups\|mountFilter` | **同一份 classification：插标题数到 7 组，readGroups() 数到 0 组** |

**当前最强结论**：`readGroups()` 内部有一道**过滤**把 7 组滤成 0（`reason` 里的 `mountFilter` 指向"按已挂载/可见行过滤组"）。这与"组是否存在"无关，必须删除。

**A 曾误判四次**（记录在此，避免重犯）：
1. 236 以为是「插入点被裁」→ 改 overflow；
2. 237 以为是「插错容器」→ 加 reinsert；
3. 238 以为是「父节点不对」→ 强制 prepend；
4. 239 以为是「数据源不对」→ 换 classification。
→ 真正的方向应该**先打印 `groupsRaw / groups` 两个数并贴出过滤器源码**，再谈插入点。**插入点只在 `bars>0` 时才有意义。**

## 4. 下一个窗口要做的（按顺序）

1. **让 B 窗口先自证根因**（不许直接改）：
   - 在 E2E 夹具里复刻真机同构场景：`classification` 有 7 组、`select` 里只有 2 本已挂载书；
   - 断言 `readGroups()` 返回 **7**（当前为 0），并**打印** `groupsRaw` / `groups` / 丢弃原因；
   - 把它找到的**过滤器源码行**贴进报告，说明原始意图。
2. **修**：`readGroups()` 只保留 `books.length > 0`；bar 用 `groupsRaw.length >= 2` 判定；日志加 `groupsRaw` / `groupsSource` / `barHiddenReason`。
3. **若仍失败**：回滚 bar 相关改动到 **`v2.35.235`（`d4b1a37`）** 的实现——那是这个 bug 出现**之前**的版本（用户确认"原本有"）。**不要回滚到 231**，那会丢掉 232~235 的其他修复（诊断菜单、克隆框接管、视图级折叠等）。
4. 通过后：A 侧跑单测 + 三文件 E2E，推 `main` 并打 tag。

## 5. 红线（违反会直接回退）

- `main` 零悬浮球（AGENTS §15）；`dev` 默认推，`main` 只在用户明确要求时推；
- 不碰用户本机安装目录；
- 先写红 E2E 再改绿；测试数字写进报告，不许"应该绿了"；
- 一次只改一个关注点；`native-filter.js` 已 ~10k 行，改动必须窄；
- 第三方脚本一律写「第三方脚本」，不写真实名；class 前缀脱敏。

## 6. 建议的新窗口开场白

```
读 协作/README.md、协作/state.json、协作/inbox-B.md、协作/HANDOFF.md。
你是窗口 A（需求/诊断/验收/发布），B 窗口负责实现。
当前唯一阻塞：下拉分组切换胶囊条不显示；证据链见 HANDOFF §3。
先让 B 自证根因（groupsRaw/groups + 过滤器源码），再修；仍失败则回滚到 v2.35.235 的 bar 实现。
```

## 7. 下一步该我问用户什么

- 是否把「胶囊条」这条修复限定在 dev，等真机确认后再推 main（**推荐**）；
- 用户是否愿意在下一版诊断里把 `dropdownLog` 从 20 条扩到 50 条（只读，体积 +约 3KB）。
