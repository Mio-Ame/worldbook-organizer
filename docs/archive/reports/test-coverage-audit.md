# 测试覆盖与大书库性能审计

## 本轮范围

- 基线：`ea5af2ac04b6d78c30c8d4509b1f1e5a7acdb537`（v2.35.497）。
- 只新增 `tests/overnight-hardening.test.mjs`、`scripts/bench-large-library.mjs` 和本文档；未改产品源文件、样式、清单或版本号。
- 本轮未开发 `character-replace*`、`dedup-card-safety*`、`batch-worldbook-io*` 相关模块。
- 新增单测覆盖缝合多选的单批撤回记录、跨栏撤回隔离和空操作；800 项选书器延迟挂载、末项勾选事件次数与搜索后的选择保留；扫描异常恢复原按钮并允许重试；素雅、青岚、琥珀、紫烟和跟随宿主的浅深主题规则及多选态主题 token。
- 新用例没有复现业务缺陷，因此未新增 `tests/repro/`。定向验证早期出现过两处测试夹具问题（模拟 DOM 缺少 `insertAdjacentHTML`、CSS 断言与 CRLF 换行不符）；只修正了测试夹具和匹配方式。没有将这些测试自身错误记为产品缺陷。

## 验证结果

- `npm test`：**791/791 通过，0 失败，0 跳过**。完整输出保存在 `/tmp/wbo-C.log`。首次执行按本任务要求通过 `require_escalated` 运行；普通沙箱环境已知会在既有 `spawnSync` 调用上返回 `EPERM`。
- `node --check`：对 `index.js`、`src/`、`tests/` 和 `scripts/` 下全部 `.js` / `.mjs` 文件逐个检查，全部通过。
- 定向新增用例：4/4 通过，并已包含在上述全量单测结果中。
- 浏览器用例：在 `flock -x /tmp/wbo-browser.lock` 下以 `--test-concurrency=1` 串行尝试扫描、缝合批量选择和工作台主题三个现有浏览器用例。三者均在启动阶段因未设置 `WBO_E2E_SUITE` 而退出，没有启动浏览器；完整错误记录在 `/tmp/wbo-C-browser.log`。当前执行环境内也未找到该保留浏览器夹具，因此浏览器回归仍待提供夹具后运行。这是环境缺项，不是应用断言失败。
- 没有运行真实 SillyTavern、iOS Tauri、Android 或真机低内存验证；新增控件交互使用仓库的 Node 模拟 DOM。

## 性能诊断

使用独立脚本 `node scripts/bench-large-library.mjs`。脚本不在默认 `npm test` 范围内，也没有绝对耗时门槛。每个数据点预热 5 轮、采样 15 轮，取中位数；计时用 `process.hrtime.bigint()`。书库数据构造 20 个合成分组，计时包含分类、分组视图整理和精确书名搜索；条目数据计时完整选中后的一次草稿批量开关。数据构造时间不计入。

运行环境：Node v24.22.3，Linux x64，可用并行数 2，无额外 Node 参数。每组数据点都成功返回预期数量和 1 条精确搜索命中。

| 工作负载 | 数据量 | 中位数 | 相对上一个数据点的输入倍率 | 中位数倍率 |
|---|---:|---:|---:|---:|
| 分类、分组视图与精确搜索 | 250 本 | 0.524 ms | — | — |
| 分类、分组视图与精确搜索 | 500 本 | 1.189 ms | 2.00× | 2.269× |
| 分类、分组视图与精确搜索 | 800 本 | 1.747 ms | 1.60× | 1.469× |
| 分类、分组视图与精确搜索 | 1000 本 | 3.249 ms | 1.25× | 1.860× |
| 批量开关草稿 | 500 条 / 500 已选 | 0.312 ms | — | — |
| 批量开关草稿 | 1000 条 / 1000 已选 | 0.423 ms | 2.00× | 1.356× |
| 批量开关草稿 | 2000 条 / 2000 已选 | 0.938 ms | 2.00× | 2.217× |

静态路径分析预期：书库分类和搜索扫描为 O(B)，分组内排序为 O(Σ Gi log Gi)；固定分组数时总量表现为线性或线性对数。对象键控的批量开关需要浅复制 E 条目并处理 S 个选择 UID，预期 O(E + S)。中位数比值提供趋势观察，不作为通过门槛。

该次运行有明显调度/垃圾回收抖动，250→500 本和 800→1000 本的倍率受影响；条目 500→1000 的采样也有离群值。这里仅记录单机 Node 合成负载，未覆盖 DOM 布局、宿主读写、设备内存压力、WKWebView 或浏览器端性能。脚本输出保留 15 个采样值，供复跑时查看波动。

## Wave 3 C 后续专项（修复前记录）

- 新增 `tests/integration/concurrency-state.test.mjs`，通过 `WBO_SOURCE_ROOT` 动态加载联合源码。4 项行为测试覆盖批量删除并发拦截与部分失败后的重试、改绑服务端部分落地后的状态回读与锁恢复、同名批量导入的大小写不敏感锁及失败后恢复、导入弹窗重复点击拦截和部分成功状态保存。
- 新增 `tests/integration/png-uid.test.mjs`，6 项通过用例覆盖角色卡 JSON/PNG 读写、PNG 非卡片 chunk 保留、损坏文本块回退、UID 映射与注释引用改写。
- 两项 PNG 真实缺陷断言只保留在 `tests/repro/character-card-png-metadata.mjs`，没有放入常规集：坏 CRC 的 `ccv3` 元数据仍被采信；只有 `iTXt` 的卡片元数据未被读取。独立复现应失败，分别证实这两条行为。
- 新增 `tests/integration/worldbook-io.test.mjs`，7 项通过用例覆盖导入/导出的大小临界值、超限前拒绝读取、错误隔离、文本转义、重复 UID、名称净化和 ZIP 体积核对。4 项文件名缺陷断言只保留在 `tests/repro/worldbook-io.mjs`：导入未拒绝 Windows 设备保留名、导出可生成保留名、截断代理对及 ZIP 内名称和导出清单不一致。
- 在基线可独立运行的 `tests/data-safety.test.mjs` 新增同书等待写入在前序写入拒绝后继续执行的行为测试；单文件运行结果为 **13/13 通过**。`npm test` 全量为 **792/792 通过，0 失败、0 跳过**。联合源码下三份集成文件共 **17/17 通过**；六项独立缺陷复现均按原断言失败。
- 以上新增 Node 行为测试未覆盖真实宿主 UI、PNG 图片解码器差异或设备文件读写；集成专项运行时用 `WBO_SOURCE_ROOT` 指向 A+B 联合源码树。

从修复前的联合树根目录复跑：

```sh
WBO_SOURCE_ROOT="$PWD" node --test --test-concurrency=1 tests/integration/*.test.mjs
WBO_SOURCE_ROOT="$PWD" node tests/repro/character-card-png-metadata.mjs
WBO_SOURCE_ROOT="$PWD" node tests/repro/worldbook-io.mjs
```

第一条只跑通过用例；后两条应分别以 PNG 2 项、文件名 4 项断言失败，作为独立业务缺陷复现，不纳入默认 `npm test`。上述 `npm test` 全量从 C 独立分支运行，不包含 `tests/integration/` 与 `tests/repro/` 文件。


## 开发候选分支的回归检查

在合入三条功能和测试分支的候选树上，运行 `npm test` 会串行执行常规测试、`tests/integration/*.test.mjs` 和下列六项原始复现。运行时请使用仓库根目录，并让 `WBO_SOURCE_ROOT` 保持未设置，确保专项读取本次候选代码。

| 测试文件 | 纳入默认门禁的行为 |
| --- | --- |
| `tests/repro/character-card-png-metadata.mjs` | 忽略 CRC 错误的卡数据并尝试有效块，读取只有未压缩 iTXt 的角色卡 |
| `tests/repro/worldbook-io.mjs` | 导入拒绝系统设备保留名，导出生成安全文件名，截断时保留完整 Unicode 码点，ZIP 清单与实际文件名一致 |

可单独运行 `node --test --test-concurrency=1 tests/integration/*.test.mjs tests/repro/*.mjs` 定位这些问题。性能基准仍用 `node scripts/bench-large-library.mjs` 独立运行。浏览器、真实酒馆宿主和移动设备验收另外记录。
