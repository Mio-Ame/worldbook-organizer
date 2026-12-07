# 最新交接状态

## 交接快照（2026-12-08 v2.35.399 全绿，本节优先于下文旧进度）

- 2026-12-08 发布：**v2.35.399**（发布提交 `f4d9ca9`）。远端回读 **dev = main = `f4d9ca9009aa84185ddfc6a044060470c68d5061`**；本条记录在 dev 的后续 docs 提交，main 停在发布提交。全量门禁通过。搜索框统一修复（按用户标准）：所有带放大镜的 `.wbo-search-wrap` 改为一个 flex 壳层——图标与 input 同一水平中线、图标不压字、壳与同行按钮等高；主面板 30px、条目工具栏 34px、条目搜索窗口 34px、手机选书/预设 34px、条目分组窗 34px。
- 新增 `tests/search-align.browser.mjs`（桌面/手机：主面板、条目工具栏、缝合搜索行、条目搜索窗、手机选书弹层；截图墨迹中心断言）3/3 通过；`entry-groups.browser.mjs` 增加“图标墨迹中心 = 文字墨迹中心、壳与按钮同高、文字在图标后、宽度可用”断言；受影响的旧测试改为测量壳层而非内部 input。
- 全量门禁：**57 个浏览器文件全绿**（units 406/406；syntax 103；assets 118/333/0/0；diff 通过）；首开性能重复 3 轮一致：桌面布局 9／样式 13，手机 5／10，阈值 11/16 未放宽。
- 上一版已交付并沿用：native-toggle 角色标记、r275 确定性自绘层断言、host 全量 SVG 回归、垃圾桶/设置/更多触摸与菜单动作证据（详见 docs/window-controls-recovery-2026-12-07.md）。
- 真实 Android/iOS/真实 SillyTavern 未验收；手机真机在推送后自测。未改安装目录、真实世界书、需求正本；`.main-optimize/` 私有，绝不 stage/publish。

# NEXT · Worldbook Organizer

## 当前
- v2.35.399 全量门禁已通过；发布提交与 dev/main 远端 SHA 记录在后续 docs 提交；无未完代码项。
- 下一步：真机（Android/iOS/真实 SillyTavern）在推送后自测；搜索框若再错位，用 `tests/search-align.browser.mjs` 的“图标墨迹中心 vs 文字墨迹中心”复现，不再用盒子中心判断。
- 详细证据：docs/window-controls-recovery-2026-12-07.md；.main-optimize/只含私有测试工具与证据，绝不暂存或发布。历史诊断为12月4日19:53:49日本时间、v2.35.322，不能替代反馈者当前版本日志。
- 边界：不改需求正本/冻结副本/守卫；真实Android/iOS/SillyTavern未验收、不设置driver-accepted。手机真机在GitHub推送后验收，不以推送前手机验收阻塞获准的测试推送。Node堆2048MB、后续单测并发1（可用内存不足6GB），浏览器单实例串行，临时文件/profile写F盘。
