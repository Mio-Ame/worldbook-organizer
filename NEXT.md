# 最新交接状态

## 交接快照（2026-12-07 第二轮完成，本节优先于下文旧进度）

- 2026-12-07 按用户指令发布：升版 **v2.35.397**（提交 `7fe0646`）并推送 **dev**（远端回读 `refs/heads/dev = 7fe0646d340ffbaa560fcc1dedc068c1499b3cd3`；手机真机在推送后自测）；**main 未推送**（仍为 `66e10a3`）。main 仍不能报“门禁全绿”：存在两个在基线 66e10a3 上同样复现的既有红项（见下）。
- 47629 已结束（`preflight-rechecks-current.txt = complete`）。复跑结果：favorites 12/12、drawer、window、feedback 轨道两轮、units 406/406、assets 118/333/0/0、diff 均通过。
- **263 global favorites（间歇超时，未解决）**：整文件复跑 exit=1，超时点仍是 `native-picker-window.browser.mjs:5453` 等 `.wbo-foreign-dd-bar`；单独跑 263 全 4 个 pin 迭代（含两本都已挂载）通过；随后整文件重跑 **109/109 通过**；基线 66e10a3 干净导出整文件 **109/109 通过**。→ 判定为整文件负载下的间歇超时，根因未证实；**未改产品代码**。独立只读审查指出 `scheduleForeignGrouping` 的 `_timer` 早退、`watchForeignDropdownOpen` 的 `pendingOpen` 窗口、`refreshForeignGrouping` 的 `no-classification` 早退可能构成“错过一次且不重试”的窗口，但无证据证明是确定性缺陷；若再红，先补 `foreignGrouping` 诊断再定位。
- **native-toggle 185（既有确定性失败）**：复跑 7/8，1280x860 断言 `#gr-global-dropdown-container.dataset.wboSourceRole === 'editor'` 得到 undefined（390 跳过该行所以通过）。用基线 66e10a3 干净导出单独跑同一测试**同样失败** → 非本轮引入；`#gr-global-dropdown-container .wbo-pop-filter-bar` 实际已出现，仅来源角色标记缺失（`detectEnhancedPopoverRole` 的 sharedPopoverOpening/<750ms/previous 分支未命中）。
- **r275 daylight glass（既有 flaky 像素测试）**：复跑失败（bar painted 172,179,188 vs underlay 154,159,168，rgbDelta=20）；基线干净导出重复 3 次为 **1 失败 2 通过**；候选单独跑该测试通过。临时加入 settle 与 hiddenPaint 诊断后仍为 172/154（bar 计算背景为透明、首个子按钮 visibility:hidden 却存在像素差），已**还原测试文件、未改断言**。判为既有不稳定测量，非本轮回归。
- 本轮的点击修复证据仍有效：主面板长按取消/松手后吞点击、SVG 图标替换导致窗口/分组控件异常、越界窗口重开、缝合拖动后吞无关点击；设置/垃圾桶/更多触摸 6/6、更多菜单 14/14、条目分组导航 11/11、缝合反馈 5/5、原生分组收藏图标 2/2。搜索新增 3 项仍是“验证隐藏 + 调用遗留真实处理器”，不是可见按钮物理点击。
- **主机图标全量 SVG 化回归（新增）**：`tests/host-svg-actions.browser.mjs` 模拟宿主把现有和新插入的 `<i>` 全部替换为 `<svg>`，覆盖设置打开、设置/主面板放大、关闭重开、行内「…」、全局开关、移动分组与删除确认；候选 **2/2 通过且无 pageerror**。同一测试用基线 66e10a3 导出：390px 报 4 次 `Cannot set properties of null (setting 'className')`（1280 通过）→ 证实“设置右侧放大按钮点后设置/插件打不开”的移动端路径确实是空图标写入，候选修复有效。证据 `preflight-host-svg-actions-6.log` / `preflight-host-svg-baseline.log`。
- 静态/单测：406/406，源码语法 103 份；运行资源 118、相对导入 333、缺失 0、悬浮球引用 0；diff 检查通过。首开性能重复两轮：桌面布局 9/样式 13，手机 5/10；阈值 11/16 未放宽。
- 菜单内部动作已核查事件入口：行内「…」打开 `openBookMorePopover`，菜单项各自 `data-more-act` 直接监听并 `stopPropagation`；全局捕获（打开器、抽屉守卫、弹层外点、拖动防误触）均按自身控件/手势匹配，未发现会吞菜单点击的常驻全局拦截。已浏览器覆盖：菜单开/关/点外/点透、条目分组动作；`edit-book/bind/move-group/rename/load-into-stitch/compare-in-stitch` 只核对了执行路径，未逐项浏览器点击。
- 真实 Android/iOS/真实 SillyTavern 未验收；手机需获准 GitHub 推送后测试。删除实现未重写，模拟宿主编辑/删除写入 0。临时文件/profile 已清理（含 1 个残留 `.edge-profile-*` 与本轮基线导出）。
- 外层有用户无关改动，工作仅限本隔离候选。`.main-optimize/` 私有，绝不 stage/publish；不改安装目录、真实世界书或需求正本。

# NEXT · Worldbook Organizer

- 当前目标：完成“再检测、排查类似问题、准备推 main”。用户明确垃圾桶是点击无响应，删除功能可用；本轮不改删除实现，也不恢复已撤回的标题/UID/toastr任务。
- 工作候选：.codex-release-235389，分支 codex/mobile-group-sticky-2.35.393，基线 v2.35.396 / 66e10a37cc01b2742065443aed345d3880a41572。2026-12-07 只读核对 GitHub main/dev 均为该 SHA。外层用户改动与本机酒馆安装不动；本轮未升版本、暂存、提交或推送。
- 已修：主面板长按取消后遗留全局 click 拦截；窗口图标 SVG 替换空引用和越界重开；诊断 CSS.supports 单参数误报。360/390px 长按取消后垃圾桶旧代码 2/2 失败，新真实触摸回归 6/6 通过，确认全部取消、模拟宿主写入0。
- 同类排查新增：条目分组导航/全部折叠图标桌面手机4/4旧代码报错，SVG辅助模块修复后4/4通过；缝合条目与分组松手两处任意吞 click 改为手势内防误触，9/9单测通过；搜索窗口 SVG只读className已复现并复用窗口图标处理，新增360/390/1280px浏览器回归。缝合浏览器还新增拖动后紧接触摸多选检查。追加原生分组收藏的SVG只读className修复，2/2单测已过，手机／桌面浏览器待补测。
- 性能根因：主面板胶囊缓存用自身宽度，显示展开按钮后触发RO回声重复布局。改用可用轨道宽度，新回归红转绿；真实轨道缩窄仍测量。保持布局≤11/样式≤16，修复前本轮桌面11/15、手机7/12，首次修复后9/13、5/10；完整回归和重复采样尚待汇总，不提前报稳定全绿。
- 本轮完整L3正在跑：单测404/404，源码语法通过；117份运行资源、332处相对导入无缺失，悬浮球引用0。浏览器54文件单实例串行，结果在私有 .main-optimize/preflight-final-results.json；其中首次选书套件105/109：中文路径编码1项已定因修正，3项第三方分组超时待复核；仍需最终汇总并复查新增搜索代码语法、全单测、diff格式及进程/profile清理。
- 下一步：跟进完整浏览器结果，修复有证据的失败，复跑受影响项；首开性能额外串行重复2次。所有自动门禁通过才报告main发布准备完成。实际升版、提交与推送按发布步骤单独记录，不把旧发布报告当本轮证据。
- 详细证据：docs/window-controls-recovery-2026-12-07.md；.main-optimize/只含私有测试工具与证据，绝不暂存或发布。历史诊断为12月4日19:53:49日本时间、v2.35.322，不能替代反馈者当前版本日志。
- 边界：不改需求正本/冻结副本/守卫；真实Android/iOS/SillyTavern未验收、不设置driver-accepted。手机真机在GitHub推送后验收，不以推送前手机验收阻塞获准的测试推送。Node堆2048MB、后续单测并发1（可用内存不足6GB），浏览器单实例串行，临时文件/profile写F盘。
