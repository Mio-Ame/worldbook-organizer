# WBO 开发候选审阅指南

本次验证以 `ea5af2ac04b6d78c30c8d4509b1f1e5a7acdb537` 为基线，版本保留 v2.35.497。审阅分支为 `review/dev-ready-497`。三条原分支的提交为角色卡 `6431037`、导入导出与去重 `31fcb3e`、测试 `e7c3e6b`。单独检视本次修复时，以三者首次联合提交 `fdf7bff` 为比较起点。

## 红队复测索引

| 触发方式 | 预期保护 | 验证入口 |
| --- | --- | --- |
| 切聊时目录暂时为空，宿主仍有同名书 | 直接返回已存在，避免另存并改绑 | tests/import-protection.test.mjs |
| 宿主正在存书，用户手动换绑 | 锁内比较原绑定，保留人工选择，提示已保存但未确认绑定 | tests/import-protection.test.mjs、tests/dev-readiness.test.mjs |
| 新卡使用文件夹脚本，追加旧脚本 | 根数组和 folders 内容完整，旧脚本仅追加一次 | tests/character-replace-sections.test.mjs |
| 不同条目使用同一 UID | 拒绝歧义编辑、开关和替换草稿。分组中无关的唯一目标仍可写 | tests/fix-497-entries.test.mjs、tests/character-replace-card.test.mjs |
| 孤儿键 a.old 消失，a.png 仍存在 | 抽屉重新检查孤儿状态，撤销使用精确角色键，解绑失败保留原书 | tests/shared-card-cleanup.test.mjs、tests/dev-readiness.test.mjs |

## 其他高风险场景

- 角色卡另存重名时释放原锁并锁定实际写入名。替换前后校验旧角色和世界书快照，防止覆盖对比后新增的修改。校验 PNG 元数据 CRC，支持未压缩 iTXt，保留头像时统一更新两个卡片块。
- 世界书目录不可读时阻止有覆盖风险的操作。导出预估 UTF-8 字节数，计入 ZIP 文件头和目录，超出总量时拒绝压缩包。下载链接在失败、卸载或到期后回收。
- 去重保留外部导入正文，确认后固定是否删除聊天。迁移前后检查角色绑定和保留书，校验失败不删原书。改名同步迁移初始整理快照和撤销历史。
- 缝合预设拒绝大小写歧义及重复标识，保存草稿不修改原分组。项目仅保存在当前页面时保留未保存标记。
- 原生全局组合缺失目标时整批中止。克隆框按书名同步，保留过滤后不可见的书。关闭扩展后释放监听，取消诊断延迟写入，避免延迟模块重新挂载。

## 复跑

在独立检出目录使用 Node ≥22.12，确保未设置 WBO_SOURCE_ROOT。执行 npm test 已包含集成与原六个缺陷复现。单独排查时可运行下列命令。

```sh
node --test --test-concurrency=1 tests/integration/*.test.mjs tests/repro/*.mjs
node scripts/bench-large-library.mjs
git -c core.whitespace=cr-at-eol diff --check ea5af2ac04b6d78c30c8d4509b1f1e5a7acdb537 HEAD
```

## 仍需验收

1. 外部 WBO_E2E_SUITE 夹具可用后，串行运行仓库浏览器测试，检查真实宿主下拉结构、面板、切聊及关闭后的监听。
2. 用可丢弃的真实角色在 SillyTavern 与 TauriTavern 验证 PNG 相册选卡、保留头像、旧聊天和嵌入脚本联动，另查压缩 iTXt 的兼容性。
3. 用备份书库模拟多书改绑、网络中断及并发手动改绑，核对原书保留、角色刷新与失败提示。
4. 在 iOS 和 Android 上核实大库 ZIP 下载、内存峰值、软键盘收起、窄屏滚动、切后台和禁用后资源回收。
