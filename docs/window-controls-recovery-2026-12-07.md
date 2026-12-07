# v2.35.399 搜索框统一（2026-12-08）

- 按用户标准统一所有带放大镜的搜索框：`.wbo-search-wrap` 变为一个 flex 壳层，图标与 input 是同一行的两个 flex 项（不再绝对定位），因此图标墨迹与占位文字共用水平中线；图标与文字之间固定 gap，文字不再被压。
- 高度与同行按钮严格相等：主面板搜索 30px（筛选按钮 30）、条目工具栏 34px（新建/条目分组 34）、条目搜索窗口 34px（搜索按钮 34）、手机选书/预设弹层 34px（触摸行）、条目分组窗口 34px。
- 验收：新增 `tests/search-align.browser.mjs`（桌面+手机：主面板、条目工具栏、缝合搜索行、条目搜索窗口；手机选书弹层）3/3；用截图裁剪后的“图标墨迹中心 vs 文字墨迹中心 ≤1px”判断，不再用输入框盒子中心。`entry-groups.browser.mjs` 同步增加墨迹中线/壳高/间距/宽度断言；受影响的壳层测量测试改为测壳层。
- 全量门禁：57 个浏览器文件全绿；units 406/406；syntax 103；assets 118/333/0/0；`git diff --check` 通过；首开性能重复 3 轮一致：桌面 9/13、手机 5/10（阈值 11/16 未放宽）。
- 发布提交与 dev/main 远端 SHA：`f4d9ca9`；回读 dev = main = `f4d9ca9009aa84185ddfc6a044060470c68d5061`（本段记录在 dev 的后续 docs 提交，main 停在发布提交）。

# v2.35.398 最终门禁（2026-12-07）

发布提交 `fe34d74`；远端回读 **dev = main = `fe34d74aaf469bc7f6de681855eb7393e1b6596a`**（本段 SHA 记录在 dev 的后续 docs 提交，main 停在发布提交）。完整浏览器 **56 文件全绿**（含新增 host-svg-actions）；units **406/406**；源码语法 103 份通过；运行资源 118、相对导入 333、缺失 0、悬浮球引用 0；`git diff --check` 通过。
- 全量首跑 4 个红项（native-toggle / native-favorites-script / native-global-drawer / native-picker-window）均为私有全量启动器缺 UTF-8 BOM，Windows PowerShell 5.1 把中文 fixture 路径读成乱码（ENOENT）；产品用例本身未失败。启动器补 BOM 后四个文件串行复跑全绿：picker 109/109、toggle 8/8、favorites 12/12、drawer 通过。
- native-toggle 185：`detectEnhancedPopoverRole` 在共享容器无法使用 press 记录时，由选项匹配判定为 editor 后写回 `data-wboSourceRole='editor'`，后续帧与诊断同源；8/8。
- r275 daylight glass：30px backdrop-blur 下切换工具栏背景会让合成层重新采样（同一栏 172/154；基线重复为 1 红 2 绿），像素差不是产品第二层。改为确定性的自绘层契约断言——bar/head 自身 background/image/backdrop/box-shadow 与伪元素均无绘制，像素截图保留在诊断。复跑 3/3 且全量通过。
- 搜索/工具栏对齐（用户截图）：`.wbo-search-wrap > i` 显式按输入框中线居中；条目工具栏搜索框 28→**34px**，与“新建条目/条目分组”按钮同高，文字起点在放大镜之后；`entry-groups.browser.mjs` 新增高度/中线/文字起点/宽度断言；action-layout 3/3、editor-toolbar 1/1。
- 首开性能重复 3 轮一致：桌面布局 9／样式 13，手机 5／10；阈值 11/16 未放宽。
- 证据：`.main-optimize/preflight-gate2-*`（全量与复跑日志、results.json）；4 个首跑红项与 BOM 复跑日志均保留，不把首跑改写为全绿。

## 交接快照（2026-12-07，本节优先于下文旧进度）

- 用户要求说明修复范围并准备移交其他 agent。本轮未升版、暂存、提交或推送；main 准备尚未完成。
- 点击问题已证实并修复的路径：主面板长按取消/松手后吞下一次点击，SVG 图标替换引起窗口/分组控件异常，越界窗口重开，缝合拖动后吞无关点击。设置/垃圾桶/更多触摸回归 6/6；更多菜单整文件 14/14；条目分组导航 11/11；缝合反馈 5/5；原生分组收藏图标 2/2。不能据此宣称菜单每一项业务都已逐项实机验收。
- 最新静态/单测：406/406，源码语法103份；运行资源118、相对导入333、缺失0、悬浮球引用0；diff检查通过。首开性能重复两轮：桌面布局9/样式13，手机5/10；原阈值11/16未放宽。
- 首轮完整浏览器54文件：545例，533通过、12失败。保留初始红项证据，不改写为全绿。部分失败为私有PS5.1中文路径编码、隐藏搜索按钮测试操作不当、截图间触摸惯性，已有纠正并安排重跑；部分原始超时/主题像素失败根因未证实。
- **仍在运行 session 47629**：powershell -ExecutionPolicy Bypass -File .main-optimize/preflight-rechecks.ps1。单浏览器串行，禁止同时另开。当前阶段 preflight-native-recheck；采样已100项通过，且“263 global favorites use rendered counts and enter expanded in both dropdowns”再次失败，整文件未结束。需读完整错误定位，不可称已解决或仅环境波动。
- preflight-rechecks-results.json 在当前首阶段完成前可能仍是上一次错误启动的旧内容；用 current.txt + 对应日志/更新时间判断，不把旧 exit 当新结果。测试序列随后为 favorites、drawer、toggle、window、feedback轨道两次、theme。
- 搜索新增3项原先点击隐藏控件，已改为验证隐藏并调用遗留真实处理器；不能描述为可见按钮的物理点击覆盖。整文件7项结果仍待重跑。
- 真实Android/iOS/SillyTavern未验收；手机需要获准GitHub推送后测试。删除功能本身未重写，确认测试全部取消，模拟原生编辑/删除写入0。
- 下一步：跟进47629，审查重复红项，完成有效覆盖汇总与自有浏览器/profile清理，再决定main门禁；两轮仍未解决同一产品故障按AGENTS交独立只读审查，不盲目补丁。
- 外层有用户无关改动，工作仅限本隔离候选。.main-optimize/私有，绝不stage/publish；不改安装目录、真实世界书或需求正本。

## 第二轮复跑、止损审查与清理（2026-12-07 22:00–22:50）

`preflight-rechecks.ps1`（session 47629）已跑完，`preflight-rechecks-current.txt = complete`、`preflight-rechecks-results.json` 为最终结果。各轨结果：native-favorites-script 12/12；native-global-drawer、mobile-window-recovery、feedback-round（单独胶囊轨两轮）通过；theme 轨 3/4（失败项见下）；native-picker-window 整文件 108/109（仅 263 超时）；native-toggle 7/8（desktop 角色标记断言）。

三个未绿项的定位（均未改产品代码，未放宽断言）：

1. **263 global favorites（间歇）**：两次整文件运行都在 `native-picker-window.browser.mjs:5453` 等 `.wbo-foreign-dd-bar` 超时；单独运行 263（4 个 pin 组合，含 `[globalBook,'已挂载乙']` 两本均已挂载）通过；随后整文件重跑 109/109 通过；基线 66e10a3 干净导出整文件也 109/109。日志：`preflight-263-focus.log`、`preflight-native-full-2.log`（通过）、`preflight-native-recheck.log`（失败）、`F:\MyAiProject\.codex-tmp\baseline-native-picker.log`（基线通过）。独立只读审查只给出可能窗口（`foreign-grouper.js` 的 `_timer` 早退、`pendingOpen` 500ms 窗口、`no-classification` 早退），没有证明为确定性缺陷；按 AGENTS“有证据才改”未打补丁。若再复现，先在超时处导出 `foreignGrouping` 诊断再定位。
2. **native-toggle 185（既有）**：`dataset.wboSourceRole` 为 undefined，而 `#gr-global-dropdown-container .wbo-pop-filter-bar` 已出现，说明分组/筛选已挂载，仅来源角色标记缺失。用基线 66e10a3 干净导出跑同一测试同样失败（日志 `F:\MyAiProject\.codex-tmp\baseline-toggle.log`），非本轮引入；`detectEnhancedPopoverRole` 的 sharedPopoverOpening 750ms/previous 分支未命中。未改。
3. **r275 daylight glass（既有 flaky）**：失败值 bar painted `172,179,188` / underlay `154,159,168`，rgbDelta 20。基线干净导出重复 3 次为 1 失败 2 通过（`baseline-r275.log` / `-1` / `-2`），候选单独跑通过。临时加入 2 帧 settle、`hiddenPaint` 与计算样式诊断后仍为 172/154；bar 计算背景 `rgba(0,0,0,0)`、无图/无阴影/无伪元素、首个子按钮 `visibility:hidden`，与“栏本身加了一层”不吻合。已还原测试文件。

菜单内部动作只读核查：`openBookMorePopover` 的每个 `[data-more-act]` 都是按钮自身监听 + `stopPropagation`；打开器、抽屉守卫、弹层外点、拖动防误触等 document 捕获监听只在自身控件/手势匹配时处理。浏览器已覆盖菜单开合、点外关闭、点透防护与条目分组动作；`edit-book/bind/move-group/rename/load-into-stitch/compare-in-stitch` 未逐项浏览器点击，只核对了执行路径。

### 主机图标全量 SVG 化回归（新增，2026-12-07）

新增 `tests/host-svg-actions.browser.mjs`：在页面里模拟宿主把当前及后续插入的所有 Font Awesome `<i>` 替换为 `<svg>`（含尺寸与 `pointer-events:none`，与真实渲染器一致），然后按用户反馈顺序验证：设置打开 → 设置窗口放大/还原 → 主面板放大/还原 → 关闭后重开 → 行内「…」打开 → 全局开关动作 → 移动分组弹窗并落组 → 删除确认可达。候选结果 **2/2 通过、0 pageerror**（`preflight-host-svg-actions-6.log`）。

同一测试对基线 66e10a3 干净导出运行：1280 通过，390px 失败并报 4 次 `Cannot set properties of null (setting 'className')`（`preflight-host-svg-baseline.log`）——正好对应用户“设置右侧放大按钮点后设置/插件打不开”的移动端路径：宿主把按钮里的 `<i>` 换成 `<svg>` 后，旧代码向已不存在的 `<i>` 写 `className` 抛异常，放大与后续窗口初始化被中断。候选的 `window-controls-state.js`（SVG/缺图标同步）与 `wbo:window-recover` 恢复路径消除了这两类失败。

清理：确认无本轮遗留 Edge/node 测试进程；删除残留 `.edge-profile-18948-1796649275205`；删除本轮基线导出 `F:\MyAiProject\.codex-tmp\wbo-baseline-66e10a3` 及 zip。本节复跑阶段未改产品代码；随后按用户指令升版 v2.35.397（提交 `7fe0646`）并推送 dev（远端回读 `refs/heads/dev = 7fe0646d340ffbaa560fcc1dedc068c1499b3cd3`），main 未推送（仍为 `66e10a3`）。

# 窗口与按钮响应修复 · 2026-12-07

候选基于 v2.35.396 / 66e10a37cc01b2742065443aed345d3880a41572。2026-12-07 只读核对 GitHub：main 与 dev 均为该提交。本轮未升版本、暂存、提交或推送；仅在隔离候选修复和验证，未改真实酒馆安装或世界书。

## 故障边界

用户澄清：垃圾桶点击无响应，删除功能本身可用。删除实现不改。录屏显示设置未出现、主面板随后消失；历史诊断为 2026-12-04 19:53:49 日本时间（北京时间 18:53:49）、v2.35.322，不能作为反馈者当前版本的故障日志，也没有对应手势记录。下面是源码和夹具证实的可复现路径，不声称覆盖录屏全部原因。

## 修复与红转绿

1. **主面板长按后的点击**：旧代码在长按起手时给 document 装一次性 click 拦截，取消时未清，吞掉后续垃圾桶等按钮点击。360/390px 真实 CDP 触摸复现 2/2 失败，按钮中心命中正确但确认框超时。现仅完成拖动后拦本手势松手点击，限定来源和指针；取消、下一次物理按下、隐藏、销毁与超时均清理。新增触摸回归覆盖上下部垃圾桶、SVG 图标、条目垃圾桶，以及长按取消/正常松手后垃圾桶、设置与更多，6/6 通过；本轮确认全部取消，模拟宿主编辑和删除写入为 0。
2. **窗口控件与重开**：宿主把 i 替换成 SVG 后，原图标更新触发 4 次空引用。新小模块 src/window-controls-state.js 支持 SVG 与缺图标；重开只恢复无效/越界几何，正常用户窗口保持原值，保留原重开最大化事件语义。360/390px 原窗口停在 y=-2000，修复后标题操作可达；新增窗口/诊断浏览器回归原 4 项通过。
3. **条目分组同类图标问题**：分组导航展开、全部展开/折叠两处仍直接取 i.classList。桌面/手机各两项旧代码共 4/4 报错。抽出 src/group-chevron-icon.js，保留按钮文字并支持宿主 SVG；定向修复后 4/4 通过。
4. **搜索窗口同类图标问题**：搜索缩放处理直接写 firstElementChild.className。提取实际处理代码，在 SVG 只读 className 夹具中复现异常；复用窗口图标同步函数。增加 360/390/1280px 浏览器回归，覆盖 SVG 和缺图标后的连续缩放，最终结果待本轮完整回归汇总。
5. **缝合页拖动后的点击**：条目与分组拖动松手后原有两处 document 捕获监听，在 120ms 内吞任意 click；提取原代码已证实无关工具栏点击被 preventDefault。新小模块 src/drag-release-click-guard.js 仅拦当前手势来源/捕获重定向的松手点击，下一物理按下、取消、隐藏、失焦、关闭或超时清理。9/9 生命周期单测通过，并补实际拖动后触摸多选按钮的浏览器检查。草稿、保存和删除逻辑保持原行为。
6. **诊断能力探针**：CSS.supports 原包装固定转发两个参数，单参数 selector 探针误报。改为原样转发参数，浏览器回归与原生探针一致。

同类审查覆盖窗口标题按钮、主面板行与分组、条目分组导航、搜索窗口、缝合拖动，以及原生/第三方选书的捕获监听。其余已检查的全局拦截先匹配自己的控件或当前活动手势，未据假设扩写修复。未新增常驻观察器或存储写入，拖动后的临时监听有明确回收路径。

## 原生条目分组收藏的同类 SVG 异常

进一步逐处审查图标写入发现 native-view 的分组收藏按钮仍直接给 firstElementChild.className 赋值。宿主将 i 转为 SVG 后 className 为只读，刷新抛异常并中断后续控件同步。实际旧赋值的隔离重现报出只读异常；修复抽入小型 pin-icon 模块，保留标签，SVG 用自有描边／实心星形跟随收藏状态，状态不变不重复改 DOM，图标缺失时补回。

最小回归 2/2 通过，新增手机／桌面真实浏览器场景，检查宿主 SVG 替换、收藏、移除图标、取消收藏和后续折叠；浏览器结果待本轮串行补测。私有证据 preflight-native-pin-red.log、preflight-native-pin-green.log，审查索引 preflight-icon-audit.json。

## 首开性能根因与原门禁

保持布局 ≤11、样式重算 ≤16。此前同机基线和补丁都出现 11/15 与 12/16 的波动，不能用基线也失败作为通过理由。

本轮跟踪定位到胶囊展开按钮：缓存签名使用 pills.clientWidth，显示按钮使 pills 自身变窄，ResizeObserver 回声再次进测量并重复布局。签名改用父轨道可用宽度；真实轨道变窄仍重新测量。最小单测旧代码多写 5 次、预期 2 次而失败，修复后 2/2 单测通过。

修复前本轮首开桌面 11/15、手机 7/12；修复后首次桌面 9/13、手机 5/10。首帧 340 元素/8 书行/3 个待填充分组，最终 121 行，滚动 1800→1800→1800。仍须以完整回归及重复采样的最终记录判断稳定性，阈值不放宽。

## 当前自动化与下一门禁

本轮完整 L3 正在执行：单测 404/404、源码语法通过；运行资源 117 份，相对导入 332 处缺失 0，悬浮球引用 0。浏览器单实例串行，Node 堆上限 2048 MB，后续单测并发 1（可用内存不足 6 GB），临时文件/profile 写 F 盘。首次选书套件 105/109，通过项外有 4 项失败：1 项是 PowerShell 5.1 误读无 BOM 的中文路径，已修正私有脚本编码；另 3 项为第三方分组等待超时，待复核，未改断言、超时或产品代码。最终浏览器、性能复测及清理结果完成后补入本节。

本轮私有证据在 .main-optimize/，不得暂存或发布。关键索引：preflight-pill-echo-red/green.log、preflight-perf-rail-1.log、preflight-similar-icons-red/green.log、preflight-stitch-click-red/green.log、preflight-search-icon-red.log、preflight-units-final.log，以及 preflight-final-results.json / preflight-final-*.log。

未执行真实 Android/iOS/真实 SillyTavern 验收，不设置 driver-accepted。手机真机验收在获准的 GitHub 推送后进行，不要求推送前手机验收。main 发布准备必须通过自动门禁；实际版本、提交与推送作为后续独立步骤记录。
