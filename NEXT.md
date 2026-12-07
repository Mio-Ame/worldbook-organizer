# 最新交接状态

## 交接快照（2026-12-07 v2.35.398 全绿，本节优先于下文旧进度）

- 2026-12-07 最终发布：升版 **v2.35.398**（发布提交 `fe34d74`）。远端回读 **dev = main = `fe34d74aaf469bc7f6de681855eb7393e1b6596a`**；本条及交接 SHA 记录在 dev 的后续 docs 提交，main 停在发布提交。完整浏览器 **56 文件全绿**（含新增 host-svg-actions）；units **406/406**；源码语法 103 份通过；运行资源 118、相对导入 333、缺失 0、悬浮球引用 0；`git diff --check` 通过。首开性能重复 3 轮：桌面布局 9／样式 13，手机 5／10，阈值 11/16 未放宽。
- 全量首跑 4 个红项（native-toggle、native-favorites-script、native-global-drawer、native-picker-window）均为私有全量启动器无 BOM，PS5.1 读错中文 fixture 路径（ENOENT），产品用例未失败；启动器补 BOM 后四个文件串行复跑全绿（picker 109/109、toggle 8/8、favorites 12/12、drawer 通过）。
- native-toggle 185：共享容器在 `sharedPopoverOpening` 不可用时由选项匹配判定为 editor 后，现在写回 `data-wboSourceRole='editor'`，后续帧与诊断同源；8/8。
- r275 daylight glass：30px backdrop-blur 下切换工具栏背景会让合成层重新采样（同一栏 172/154，基线 1 失败 2 通过），像素差不是产品第二层；改为确定性契约断言——bar/head 自身 background/image/backdrop/box-shadow 与伪元素均无绘制，像素截图保留在诊断。复跑 3/3 + 全量通过。
- 搜索/工具栏对齐（用户截图）：`.wbo-search-wrap > i` 显式按输入框中线居中；条目工具栏搜索框 28→**34px**，与“新建条目／条目分组”按钮同高，文字起点在放大镜之后；`entry-groups.browser.mjs` 新增高度/中线/文字起点/宽度断言，action-layout 3/3、editor-toolbar 1/1。
- SVG 图标全量转换回归 2/2（设置、设置/主面板放大、关闭重开、行内「…」、全局开关、移动分组、删除确认）；设置/垃圾桶/更多触摸 6/6；更多菜单 14/14；条目分组导航 11/11；缝合反馈 5/5；原生分组收藏图标 2/2。
- 菜单内部动作事件入口已核查：每个 `[data-more-act]` 为按钮自身监听，常驻 document 捕获只在自身控件/手势匹配；`edit-book/bind/rename/load-into-stitch/compare-in-stitch` 未逐项浏览器点击，只核对执行路径。
- 真实 Android/iOS/真实 SillyTavern 未验收；手机真机在 dev/main 推送后自测。删除实现未重写，模拟宿主编辑/删除写入 0。未改安装目录、真实世界书、需求正本；`.main-optimize/` 私有，绝不 stage/publish。

# NEXT · Worldbook Organizer

## 当前
- v2.35.398 全量门禁已通过；提交与 dev/main 远端 SHA 见顶部快照；无未完代码项。
- 下一步：真机（Android/iOS/真实 SillyTavern）在推送后自测；若再报点击/图标问题，先用 `tests/host-svg-actions.browser.mjs` 场景复现，再按证据修。
- 详细证据：docs/window-controls-recovery-2026-12-07.md；.main-optimize/只含私有测试工具与证据，绝不暂存或发布。历史诊断为12月4日19:53:49日本时间、v2.35.322，不能替代反馈者当前版本日志。
- 边界：不改需求正本/冻结副本/守卫；真实Android/iOS/SillyTavern未验收、不设置driver-accepted。手机真机在GitHub推送后验收，不以推送前手机验收阻塞获准的测试推送。Node堆2048MB、后续单测并发1（可用内存不足6GB），浏览器单实例串行，临时文件/profile写F盘。
