# 开发与交接

## 从哪里开始

先看 [开发指南](../AGENTS.md) 的主题索引，再按编号查 [冻结需求](../docs/用户需求-冻结-v1.md)。从 [模块地图](../docs/architecture/模块地图.md) 找实现与测试。旧交接、旧版本报告和历史验收仅用于追溯。当前任务范围由用户授权决定，代码状态看 Git。

1. 检查 `git status --short --branch` 和 `git log -1 --oneline`。确认在 `dev`，保护工作区已有改动。需要同步时先 `git fetch origin dev`，在干净工作区执行 `git pull --rebase origin dev`。
2. 用源码、测试或脱敏诊断复现问题。写清涉及的 R 编号、入口、预期和实测。多人同时工作时先划分文件范围，提交前复查远端和本地差异。
3. 一次提交只解决一个主题。修复时检查同类入口，优先复用公共模块。改动触及文档指引或验收步骤时一并更新。不要把私人诊断、凭据或本机安装路径写入仓库。

## 冻结需求如何维护

只有明确授权才可改需求。先说明受影响的条款、原因与改法。保留原编号，新条款顺延。替代旧规则时在[历史说明](../docs/archive/冻结需求变更说明.md)记录旧规则和替代原因。现行正文只写有效判据，尽量关联可以执行的测试。

同步 [AGENTS.md](../AGENTS.md) 主题索引与摘要。摘要取冻结标记之间的正文，统一 LF、逐行去尾空白、连续空行压成一个、去两端空白，再算 SHA-256。以[契约测试](../tests/agents-contract.test.mjs)为准。更新判据后再同步测试，同时验证真实行为。禁止删断言放行。

## 本地验证

使用 Node.js 22.12 或更新版本。在仓库根目录执行以下命令。

```sh
node scripts/audit-wbo-redlines.mjs
node scripts/run-tests.mjs
git diff --check
git diff --stat
```

- 两项自动化也可用 `npm run verify`。全量 Node 套件不包含独立浏览器脚本。按开发指南 L1–L3 选择附加检查。暂存后再看 `git diff --cached --check` 与 `git diff --cached --stat`。
- 审计对照 `dev` 保护指南和两份下拉样式。获准修订指南时，在独立本地副本验证候选提交，核对候选文件树与待提交树一致，并在正式提交后复查。不得删除只读清单或修改审计脚本放行。
- 浏览器测试串行。已装 Playwright 和 Chromium 时，可运行 `node tests/dropdown-interactions.browser.mjs` 或 `node tests/picker-taps.browser.mjs`。浏览器路径可用 `CHROMIUM_PATH` 指定。要求 `WBO_E2E_SUITE` 的脚本另需外部夹具，缺失时记为未运行。结束后核对资源释放。
- 报告区分静态检查、Node、浏览器夹具和真机结果。真机按 [VERIFY.md](VERIFY.md) 选受影响场景，保留失败步骤与实际表现。

## 提交与交接

- 默认仅推 `dev`。获准实施且自动化通过后，按约定提交并执行 `git push origin HEAD:refs/heads/dev`。用 `git ls-remote origin refs/heads/dev` 核对本地和远端 SHA。若远端已前进，合并最新改动并重新验证，不强推。
- 不自行发布到 `main`，不触碰用户酒馆安装目录。真机通过用户手动更新后验证。只读和仅导出补丁的任务遵循当次要求。
- 交接只需记录基线、已完成提交、测试证据、未验范围与下一步。有跨轮未完项时按开发指南维护唯一的短交接文件。不要把实时分支、版本号或已完成历史复制成第二套状态。
