# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.456）
- 工作分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.456**。
- 本轮 dev 包含：收藏库优化（批量收藏/多选移入分组、手机窄栏收藏分组下拉、静默反馈）+ 去重面板细节 + iOS 低内存/渲染加固。
- `main` 与 `dev` 已同步推送至 `7f976ed`（版本 2.35.456）；未触碰本机酒馆安装目录。

## 本轮（v2.35.456）已完成
1. **去重面板**：去掉绑定明细重复「导入」；可点徽章改用 `chevron-right` 线性图标 + `aria-expanded` 旋转；徽章统一 20px 等高；同名变体头显示相似度/范围，行内显示条目数 · 字数，非推荐项显示相对推荐项相似度，已绑定角色副行露出简短导入日期。
2. **低内存与撤销栈**：统一 `isLowMemMobile()`（TauriTavern / iOS WebKit / 手机口径）；低内存撤销栈上限 5 步，关窗有草稿最多保留 3 步；无草稿清空撤销栈；切换/关闭时调用 `releaseCleanStitchSnapshots`；去重低内存只计算当前阈值，扫描后清理扫描预览缓存；去重关窗清空指纹/结果/元数据。
3. **渲染与布局**：`.is-tall-pane` 仅按外层分栏比例并在 360/320px 迟滞切换；`paneResizeObserver` 只观察外层容器；搜索输入 150ms 防抖，IME 组合输入期间不重建列表；命中/摘要扫描限制数量与窗口；移除 `field-sizing: content`，正文框固定阶梯 112–220 / 180–300。
4. **GPU / 弹窗叠加**：移动低内存下打开缝合/去重/扫描时隐藏管理器列表体，关闭后恢复；下层重型弹窗在更上层重型面板打开时临时挂起、关闭恢复；iOS WebKit 与粗指针环境禁用全部插件弹窗/浮层/下拉/分组头的 `backdrop-filter`。

## 验证
- `node --test --test-concurrency=1 tests/*.test.mjs`：**559/559 通过**。
- `node tests/agents-contract.test.mjs`：通过。
- 定向浏览器回归通过：`action-layout`、`compare-editing`、`stitch-p0-safety`、`dedup-layout`、`workbench-contrast`、`entry-search-modal`、`search-align`、`stitch-feedback`（7/8，仅既有 R41 懒加载断言失败）。
- Edge 隔离探针通过：变体头 `相似 33%`、行内 `条 · 字数`、徽章高度 20/20、线性箭头 SVG；移动重层叠放时 manager/dedup 隐藏并按关闭顺序恢复。
- 旧保留浏览器套件存在与本轮无关的既有失败（如 `batch-c-workbench` 的旧「大部包含」断言/旧阈值夹具、`entry-groups` 既有断言、`manager-favorites` 既有断言等）；真机 iOS 仍需用户在设备上复验。

## 下一步
- 真机 iOS 复验仍在用户设备上完成；如需历史整洁，可后续在 dev 追加独立文档/测试提交，不重写已推历史。
- 关注 300+ 条预设反复搜索/切书、去重 200+ 本扫描后去缝合、切后台返回这三条 iOS 路径。
