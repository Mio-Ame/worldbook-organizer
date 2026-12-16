# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.469）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.469**。
- 续修 P2-8/P2-9 静态清理，并降低 iOS 冷启动导入大 JSON 的内存峰值。

## 2.35.469 已完成
- iOS 导入 JSON：点击文件输入前 `cleanupBodyPortals()` + `releaseCleanStitchSnapshots(session)`；清理隐藏 input 时重置 `value=''` 并移除节点；读取后释放 File 引用，校验后释放原始 JSON 字符串。
- 大预设/世界书延迟语法检查：`prepareStitchEntryContent` 支持 `skipSyntax`；`recomputeAlignment({deferSyntax})` 先首屏对齐与渲染，100+ 条目时 160ms 后异步补做全量语法扫描并刷新，切换目标/关窗取消旧定时器。
- 其他文件入口：设置页配置导入完成后清空 input value；角色替换既有路径继续在 change 后清空 value。
- P2-8 部分：暗色关闭按钮 hover/active 主题化；开关/滑块、强调胶囊、`.weg-body` 溢出修复延续；静态 inline style 抽至 `wbo-mt-*`、`wbo-num-input-sm`、`wbo-replace-*`、`wbo-up-*`、`weg-field-label--spaced` 等 class；历史删除与替换删除按钮的 `×` 改为 SVG 图标。
- P2-9 部分：继续使用 `CSS.escape`；保持去重规则清理。零引用导出、pin-icon.js 与其余重复 CSS 死块仍未清理。

## 验证
- 全量单测：**578/578 通过**；`tests/agents-contract.test.mjs`：**7/7 通过**。
- 2.35.467/468 的锚点、portal、绑定搜索浏览器回归此前通过；本版只做 CSS/内存生命周期修改，真机 iOS 冷启动仍需设备复验。
- 未完成清零项：★/☆ 文本星标按钮统一图标（native-filter/grouped-select/mobile-picker）、其余零引用导出与重复 CSS 块，以及 `panel-organize.js` 规则 chip 删除 `×` 的图标化。
