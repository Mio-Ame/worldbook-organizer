# 协作协议（长期多窗口）

> 本目录是**两个窗口之间的唯一通信介质**。不要靠人复制粘贴，改写文件即可。
> 目录内的文件**必须提交进仓库**（同一个 worktree，两边都能读）。

## 角色

| 代号 | 谁 | 职责 | 禁止 |
|---|---|---|---|
| **A** | 需求/诊断/验收/发布窗口 | 读真机诊断 → 定位根因 → 写规格到 `inbox-B.md` → 跑全量门禁 → 合并推 `main`（含剔球）→ 更新 `state.json` | 不写功能代码 |
| **B** | 实现窗口 | 按 `inbox-B.md` 改代码 + **先写红 E2E** 再改绿 + 跑单测 + 只推 `dev` → 报告写回 `inbox-A.md` | 不改契约、不推 `main`、不自扩需求 |
| **C**（可选） | 性能/第三方审计 | 只出报告与脚本 | 不改代码 |

## 一轮的完整流程

```
A 写规格  →  state.json: phase="to-B", owner="B"
B 读规格  →  state.json: phase="implementing", owner="B"
B 完工    →  inbox-A.md 写报告 + state.json: phase="to-A", owner="A"
A 验收    →  跑门禁；绿 → phase="releasing"；红 → inbox-B.md 写返工点
A 发布    →  state.json: phase="idle", main/dev 版本更新
```

## 每个窗口开工前必做（4 步）

0. **先读 `AGENTS.md` 的 §0「用户需求权威清单」**（R1~R12）——它是需求的唯一正本，与其它章节冲突时以它为准；每次改动都要能指到其中一条；
1. 读 `协作/state.json`（只看 `phase` / `owner` / `branch` / `version`）；
2. `owner` 不是自己 → 什么都不做，回一句「等待对方」；
3. `owner` 是自己 → 读自己那份 inbox，执行，然后**更新 state.json 与 inbox**。

## 给人用的一句话（每次交接只发这一句）

- 给 A：`读 协作/state.json，按 owner 继续`
- 给 B：`读 协作/state.json，按 owner 继续`

## 文件约定

| 文件 | 谁写 | 内容 |
|---|---|---|
| `state.json` | 当前 owner | 阶段、负责人、分支、版本、门禁数字、阻塞项 |
| `inbox-B.md` | **只有 A 写** | 规格队列（编号、现象、根因、改法、验收用例、版本） |
| `inbox-A.md` | **只有 B 写** | 完工报告（改了什么、哪几条 E2E 绿、未解决项） |
| `VERIFY.md` | A 追加 | 交给真机用户点 ≤5 步的验收清单 |

## 冲突红线

1. **A 不写代码**，B 不改契约（AGENTS.md 由 A 维护）；
2. 同一时刻**只有一个 owner**；B 在 `implementing` 时 A 不得改 `src/` 下任何文件；
3. 规格里不写第三方脚本真名，一律「第三方脚本」并脱敏 class 前缀；
4. 任何一方发现 `state.json` 与 `git log` 不一致 → 停下来，把差异写进 `state.json.blocked`，等人裁决。

## 铁律（2026-12-01 新增）

**A 窗口不再同步用户本机的 SillyTavern 安装份。**
用户明确要求：「不要更新了吧，我手动更新，你这样更新会导致我的浏览器关闭。」

- 禁止执行 `git -C F:/SillyTavern/... fetch/reset --hard` 这类"帮他更新"的命令；
- 发布后只写「去 ST 后台/扩展目录拉取」这类**手动步骤**（≤2 步）；
- B 同样不许动用户安装目录。
