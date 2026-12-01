# 完工报告（只有 B 写）

> 每完成一个批次，在**最上面**新增一节。写清：改了什么文件、哪几条 E2E 从红变绿、还剩什么、版本与提交号。
> 写完后把 `state.json` 的 `phase` 改成 `to-A`、`owner` 改成 `A`。

---

## 批次 263-global-dropdown 返工 · v2.35.281（G2 续 / H1 闭环）

- 实现提交 `ee42603`。四处版本 **2.35.281**；仅推 dev。
- **G2｜3px 模糊被补纯白 → 保留实际模糊**：`hasGlassBlur` 从 5px 起改为 **1px 起**；`glass` 同时认可“外壳 alpha<1”的无 blur 半透明壳。实测 3px 夹具：外壳 `rgba(240,240,245,0.55)`、`backdrop-filter=blur(3px)` 保留，列表透明、组头 `blur(3px)`；只有对比度不足的书行层局部补色。
- **G2｜全局组头 alpha=.7 覆盖 glass 透明规则**：补高特异性 `[data-wbo-glass] .select2-results__group.wbo-dd-group-head` 与 `[data-wbo-glass][data-wbo-palette="host"] .wbo-mp-sec-head`，组头透明 + blur，不再叠第二层同色。
- **G2｜双层 .7→.91**：玻璃壳下搜索/胶囊/列表透明，只留一次外壳底色 + 各自 blur；手机 body 浮层复用宿主真实材质（外壳 `.7`、列表透明、`data-wbo-glass`）。
- **H1｜窗口 274.50 缺余量 → 8 行窗口**：`r16Cap = max(maxPx + extra, rowWindow + extra)`，在 `ALL` 视图且视口允许时补 `rowSum + slack + barH + padding`；短组/搜索仍按内容收缩（H2）。
- 门禁：单测 **279/279**、契约 **2/2**、clone **24/24**；E2E 拆文件跑 **93/93 + 101/101 = 194/194**。整套串行运行器本轮在 4:41 后挂起（24 分钟无推进，非用例失败），已终止并拆分重跑；`263-v281-feedback-alone.log`、`263-v281-other-two.log`。定向 5/5：`263-v281-focused.log`。
- 需 A 真机复验：3px/6px 两档、滚动进入标题覆盖区四帧、小地球两路材质、第二全局纯白内层、H1 第八行。

## 批次 263-global-dropdown 返工 · v2.35.280（G2 全入口材质）

- 实现提交 `6177bc0`。四处版本 **2.35.280**；仅推 dev。
- **G2｜手机普通浮层（body 下）｜宿主材质取不到 → 复用真实宿主下拉**：不再只沿父链找 blur；会扫描可见的 `.select2-dropdown`、增强容器、第三方下拉、`.drawer-content`、`#WorldInfo` 的真实 `backdrop-filter` 与底色，复用其 alpha + blur。实测：外壳 `rgba(244,245,247,0.7)`、`blur(6px)`、`data-wbo-glass=1`，列表 `transparent` 且同 blur；组头透明 + blur，不再叠整片实色。
- **G2｜主全局/第二全局双层 .7 叠成 .91**：检测到玻璃壳后，列表/搜索/胶囊栏改为透明 + 各自 `backdrop-filter`，只由外壳提供一次底色；组头 `background: transparent !important` 仅按遮挡需要 blur。实色主题仍走原表面；对比不足仍只补对应层（G1 夹具书行层 1.68 → 局部补 `rgb(179,180,184)`）。
- **接入点**：共享规则落在 `ensureDropdownSurface`，普通编辑、主/第二全局、增强下拉、手机自有浮层、角色卡/聊天绑定 `attachGroupedSelectControl` 浮层均调用；关闭时释放 surface 与 dataset。标准与 `-webkit-` 同时写入。
- 日志：`263-v280-g2.log`（手机外壳 .7/blur6/列表透明）、`263-v280-focused2.log`（G1/T3/B1）、`263-v280-cb1.log`（绑定/CB1）。
- **门禁**：单测 **279/279**、契约 **2/2**、clone **24/24**、E2E **194/194**（本轮一次 CDP 超时环境抖动，单跑即绿；此前同一候选 194/194 干净）。日志 `263-v280-unit2.log`、`263-v280-e2e.log`、`263-v280-e2e2.log`、`263-v280-flake.log`。
- 需 A 真机复验：404 主题普通外壳首开/展开/滚动、主全局收起 vs 展开盖层、第二全局、桌面普通、小地球主书/附加书四条路径、聊天绑定与移动/复制选书、条目分组面板选书。未逐入口采样的入口沿用同一 `ensureDropdownSurface` 规则，报告中标注 absent，不冒充已验证。

## 批次 263-global-dropdown 返工 · v2.35.279（G2 / B3 / H2）

- 实现提交 `5a4c9c6`。四处版本 **2.35.279**；仅推 dev，main 未动。
- **G2｜毛玻璃入口一致｜手机外壳 alpha=1/无 blur、主全局工具条各自无 blur → 统一材质**：`ensureDropdownSurface` 检测到真实 blur 后，把 `--wbo-dropdown-backdrop` 同时应用到搜索区与胶囊栏（标准 + `-webkit-`）；手机自有浮层若宿主祖先带 blur，则外壳改用 `--SmartThemeBlurTintColor` 并挂同一 `backdrop-filter`，列表/组头继承。实测 G1 夹具：根 `rgba(240,240,245,0.55)`、`rootAlpha=0.55`、`blur(6px)` 保留，组头 `blur(6px)`；书行层因前景对比度 1.68 局部补为 `rgb(179,180,184)`（仅该层）。诊断新增 `listAlpha/rootAlpha/backdropFilter`。
- **B3｜去掉「当前编辑」装饰对勾｜两处注入 → 0**：删除 `renderMpRowHtml` 与 `syncOpenEditingBadges` 的 `fa-check wbo-mp-check` 注入；功能性全局 checkbox 保留。`sampleDropdownControls` 去掉重复 `checkbox` 键，保留 `input[type=checkbox], [role=checkbox]`。B1 三徽章行实测 `check=0`、`plusN=0`、`badges≤2`，星标仅一枚且最右（手机 4px / 桌面 8px）。
- **H2｜第二全局「已收藏」短视图｜被 H1 最低高度抬到 310/blankRows=4 → 按内容收缩**：H1 的 `minTotal` 只在 `active === ALL_PILL` 生效；短组/短搜索继续用 `fit=内容+2` 的目标。三行 `[32.5,32.5,36]`（fit≈103）+ 工具栏占位 64 ⇒ 目标约 **167px**，`blankRows=0`；长列表八行、S1 遮挡、收藏计数/差集、收起不滚保持。
- **门禁**：单测 **279/279**、契约 **2/2**、clone **24/24**、E2E **193/193**。日志 `263-v279-unit.log`、`263-v279-clone.log`、`263-v279-contract.log`、`263-v279-e2e.log`；定向 4/4：`263-v279-focused.log`。
- 需 A 真机复验：G2 真实 404 主题普通/两全局/桌面四入口与两胶囊态；B3 重开与切换当前编辑书后逐行；H2 「全部→长组→已收藏→全部」收起/展开。

## 批次 263-global-dropdown 返工 · v2.35.278（H1 / G1 / B2 / 主题诊断）

- 实现提交 `0fac2be`。四处版本 **2.35.278**；仅推 dev，未动 main、未改本机安装目录；264/265/拆分/新主题功能未动。
- **H1｜电脑 / 诗句 / 第二全局 dd-4「全部」｜组头被工具栏压住 7/8 → 组头下沉，8 个完整行盒**：`--wbo-foreign-head-top = bar 高`，组头不再藏在粘性工具栏下；`minTotal = rowSum + slack + barH + padding` 仅在视口允许时补窗口，并夹在 `height.maxPx + extra`（本次 `px=316=maxPx=316`，R16 不越界）。实测 `scrollTop=0`、`bar=34`、`visibleTop=289`、`listBottom=571`、`window=282`、`rowHeights=[31,34.25×7]`、8 个完整行盒、`rowsVisible=8`、无容器夹取；S1 遮挡/折叠不滚保持。日志 `263-v276-h1-probe.log`（7/8）→ `263-v276-h1-green3.log`（8/8）。
- **G1｜手机/电脑 诗句 &「404 Not Found」毛玻璃｜半透明被合成实色 → 保留 alpha 与 blur**：`ensureDropdownSurface` 检测 `backdrop-filter: blur(5px+)` 时不再把半透明层合成为实色；`--wbo-dropdown-base` 可携带 alpha，组头/工具栏继承 `--wbo-dropdown-backdrop`；`paintDropdownToolbarSurface` 对真实模糊层直接让位。仅在对比度 <4.5 时补当前层。实测：根 `rgba(240,240,245,0.55)`、`rootAlpha=0.55`、`backdropFilter=blur(6px)` 保留，组头 `backdrop-filter=blur(6px)`；书行层因前景对比度 **1.68** 局部补为 `rgb(179,180,184)`（其余玻璃保留）。诊断新增 `listAlpha/rootAlpha/backdropFilter`。日志 `263-v278-g1.log`，截图 `G1-glass-foreign`。
- **B2｜所有下拉每行最多 2 枚文字徽章，移除 +N**：`capTextBadges` 只保留优先级最高的两枚（当前编辑、已全局），其余直接隐藏，删除任何 `.is-more`/`data-wbo-badge-more`；`controls` 去掉 `plusN`，保留 `pinBtn/checkbox/badges`。B1 用例三徽章行实测 `badges≤2`、`plusN=0`，星标仍最右、右距手机 4/桌面 8。日志 `263-v278-b1.log`。
- **G1 同时补主题诊断（R11）**：新增 `themeSignature`，主题变量/设置真实变化时写入 `themeFlips`（`+Xs <hash>`），无关 style/class 不记。A→B→C→A 四次切换（不导出）后报告记录 ≥3 次且顺序正确；T3 用例断言 `themeFlips.length ≥ 3`。日志 `263-v278-t3.log`。
- **门禁**：单测 **279/279**、契约 **2/2**、clone **24/24**、三文件 E2E **193/193**。日志 `263-v278-unit3.log`、`263-v278-clone2.log`、`263-v278-contract2.log`、`263-v278-e2e.log`。
- 需 A 真机复验：H1 实际 8 行 + 非零滚动/单行/展开；G1 真实「404 Not Found」毛玻璃四入口与换主题；B2 三徽章四入口与星标右距；themeFlips A→B→C→A。非零滚动当前仅由既有 seam 用例覆盖，未单独做 H1 红例——若真机仍 7 行，请回传该滚动位置 `scrollTop/listBottom/lastVisibleRowBottom`。

## 批次 263-global-dropdown 返工 · v2.35.277（H1）

- 实现提交 `0d2a671`。四处版本 **2.35.277**；仅推 dev，未动 main；T3/S1 修复保留。
- **H1｜电脑 / 诗句 / 第二全局 dd-1「全部」｜组头被粘性工具栏压住导致 7/8 → 组头下沉到工具栏下、8 个完整行盒**：复现结构下 `bar.bottom=289`、组头 `top=255`（被 34px 工具栏盖住），可见窗口 282 但只算 7 个完整盒。现给列表写 `--wbo-foreign-head-top = bar 高`，组头 sticky 起点从 0 改为工具栏下沿；高度仍受 R16 上限约束（`target ≤ height.maxPx + extra`，本次 `px=316=maxPx=316`，未越界），并通过 `minTotal = rowSum + slack + barH + padding` 只在视口允许时补足被工具栏吃掉的窗口。
- 实测（1699×623 CSS / 8 行）：`scrollTop=0`、真实滚动容器 `h1-...-options`、`bar=34`、`visibleTop=289`、`listBottom=571`、`window=282`、`rowHeights=[31,34.25×7]`、8 个完整行盒（组头+7 书行），与 `rowsVisible=8` 自洽；`px/pxEffective=316/316`，无容器夹取；S1 接缝遮挡、收起不滚、R16 上限保持。
- 红例/绿例：`263-v276-h1-probe.log`（7/8）→ `263-v276-h1-green3.log`（8/8）；截图 `H1-foreign-eight-rows`。
- 门禁：单测 **279/279**、契约 **2/2**、clone **24/24**、三文件 E2E **192/192**；日志 `263-v277-unit.log`、`263-v277-clone.log`、`263-v277-contract.log`、`263-v277-e2e.log`。
- 需 A 真机复验：诗句主题 dd-1「全部」实际 8 行、非零滚动、单行横滑/展开两态；主全局与其他普通下拉回归。

## 批次 263-global-dropdown 返工 · v2.35.276（T3 / S1）

- 实现提交 `20839fb`。四处版本 **2.35.276**；仅推 dev，未动 main、未改本机安装目录。264 备份原样保留。
- **T3｜手机 / iOS 440×860 / 普通编辑镜像按钮｜关闭状态残留前一主题 → 实时跟随**：镜像缓存由「select+视口宽+multiple」改为再加主题签名（底色/文字/边框/圆角/阴影/字号/字体/字重），`syncMobileEditorTrigger` 即使命中缓存也重算；主题/样式表更新时刷新所有 `.wbo-mobile-editor-trigger`（含共用镜像的主书/附加书）。同一页淡紫→浅色→深色→淡紫实测：底色 `244,244,241 → 255,255,255 → 31,34,41 → 244,244,241`，文字、边线同步；按钮 left/width 与原生锚点差 ≤2px，选择值不变；浅色下重开仍为浅色。日志 `263-v276-t3-seam.log`，截图 `T3-mobile-theme-mirror`。
- **S1｜电脑 / 诗句 / 第二全局 foreignGlobal dd-1｜搜索-胶囊 4px 缝与胶囊下沿透字 → 连续遮挡**：修前 `search.bottom=233.99 / bar.top=237.99`、两节点 `rgba(0,0,0,0)`；现 `wbo-foreign-bar-slot` 用 `--wbo-dropdown-base` 补上下各 6px 遮挡并给 bar 同色底。seam 采样新增胶囊下沿 `bar.bottom-2/-1`；普通组、非零滚动、单行横滑与展开换行各态 `rowHitCount=0`，搜索/胶囊/书行命中与主题有效色、右侧按钮、首行位置保持。日志 `263-v276-t3-seam.log`（含 seam 采样与截图），扩展用例 `263 seam: primary, foreign and enhanced toolbars cover scrolling book rows continuously`。
- **门禁**：单测 **279/279**、契约 **2/2**、clone **24/24**、三文件 E2E **191/191**（新增 T3；seam 用例扩展）。日志 `263-v276-unit.log`、`263-v276-contract.log`、`263-v276-clone.log`、`263-v276-e2e.log`；定向 11/11：`263-v276-focused.log`。
- 需 A 真机复验：T3 同一页面四主题关闭态与重开、布局优化开关、主书/附加书共用镜像；S1 诗句主题第二全局普通组/非零滚动/单行与展开两态、主全局与其他普通下拉回归。`null/absent/scheduled/关框占位/旧版本数据` 仍记未执行。

## 批次 263-global-dropdown 增量 · v2.35.275（T2-M / R11-M / T2-G / B1 / CB1）

- 实现提交 `2defacb`。四处版本 **2.35.275**（manifest / index.js / PLUGIN_VERSION / style.css）；仅推 dev，未动 main、未改本机安装目录。264 备份 `诊断收集/264-wip-v2` 原样保留，未恢复。
- **T2-M｜手机 / 奶雾紫 / 普通下拉（mobile-popover）｜组头 244,244,241 固定色 → 跟随书行表面**：`.wbo-mp-sec-head` 不再用固定 `#f4f4f1/#23262f` 与覆盖渐变，改为 `--wbo-dropdown-base/ink/image*`（手机浮层也接 `ensureDropdownSurface`，行渲染/主题刷新时重算）。五主题实测（组头底＝书行）：淡紫 `246,246,248`、文字 `69,68,81`、对比度 **8.85**；浅色 255/255 15.91；深色 31,34,41 13.72；渐变保留 `linear-gradient(...)`、对比度 12.4；透明补为 `33,36,42`、13.4。折叠隐藏该组行、再展开恢复；箭头/细线取 ink。日志 `263-v275-t2m-green.log`，截图 `T2M-mobile-*`。
- **R11-M｜iOS / 手机普通浮层｜`staleTheme` 对象比字符串恒 true → 同主题 false、换主题 true**：主题改为稳定 `theme.key`（对象取 name/id），报告同时给 `themeNow/themeNowLabel`；快照组头改为优先 `[data-mp-toggle]` 可折叠头（记录自己的 gid），首个静态标题不再顶替。红例 `263-r11-red.log`（`currentState=undefined`）；绿例 `263-v275-m-focused.log`：同主题 `staleTheme=false`、切换后 `true`、重开恢复 `false`，`heading.gid` 与可折叠头一致，上传/下载仍带 `lastOpenSnapshot`。
- **T2-G｜电脑 / 诗句 / 第二全局 foreignGlobal｜强调行 179 被当成共享底 → 正常行/列表 242**：`visiblePaintProbe` 跳过 `aria-selected/--highlighted/is-selected` 行，无正常行时回退列表表面；强调色只留在原行。六态（初始、收起全局、展开、悬停已选、移开、再收起）组头均 `242,242,239`＝列表，正常行 242、强调行 179 不进入底色；foreign 关闭前快照已补（报告含 `lastOpenSnapshot`）。红例 `263-v275-t2g-red2.log`（组头 179），绿例 `263-v275-t2g-green.log`，截图 `T2G-foreign-*`。
- **B1｜四入口徽章顺序｜`已全局→当前编辑→星标` → `[勾选/+N]→当前编辑→已全局→星标`**：普通 Select2、手机自有、主全局、对端入口统一；`capTextBadges` 的 `+N` 移到右对齐控件左侧；`已全局` 锚定星标左侧；空徽章不占位。手机自有/桌面两行实测：当前编辑 `check,editing,global,star`，另一行 `global,star`；已全局右缘差 0；星标右距手机 **4px**、桌面 **8px**；长书名不裁。主全局/对端展开后无 editing/global 控件（记 absent），星标仍最右、右距 ≤8/4。红例 `263-v275-b1-red.log`，绿例 `263-v275-b1-green4.log`，截图 `B1-*`。
- **CB1｜角色卡主要知识书（单选）/ 附加世界书（多选）｜展开胶囊居中 → 左对齐 + 首行让位**：`#wbo-pop-pills` 模板补 `.wbo-pills-gutter`，展开态 `text-align:start`；仅首行给右上按钮让位，后续行用满栏宽。实测两入口：首行首颗 left＝内容左缘 63（差 0）、末行同样 63；按钮前后 `left=343/top=582`（多选 585）差 0；首行 lastRight 215/325 < 按钮 343；内容右缘 371 > 按钮左缘，后续行可用按钮下方宽度；收起恢复横滑 `max=1547/1660`。红例 `263-v275-cb1-red.log`（textAlign=center），绿例 `263-v275-cb1-green.log`，截图 `CB1-single/multi-collapsed|expanded|restored`。
- **门禁**：单测 **279/279**、契约 **2/2**、clone **24/24**、三文件 E2E **190/190**（新增 T2-M/R11-M/T2-G/B1/CB1）。日志：`263-v275-unit3.log`、`263-v275-contract2.log`、`263-v275-clone2.log`、`263-v275-e2e-rerun.log`；定向 9/9：`263-v275-focused-final.log`。首次全套 E2E 有 1 条 clone 用例环境抖动（单跑即绿），重跑 190/190；未放宽任何断言。
- 需 A 真机复验：T2-M（真实奶雾紫手机浮层）、R11-M（iOS 开普通→横滑→关闭→上传；再开全局→关闭→下载）、T2-G（诗句电脑第二全局收起/展开/悬停强调行）、B1（两行两本书交换当前编辑）、CB1（角色卡两入口收起→展开→收起）。`null/absent/scheduled/关框占位/旧版本数据` 仍记未执行。

## 批次 263-global-dropdown 补丁 · v2.35.274（T2 主题跟随 + R11 关闭前快照）

- 实现提交 `09bd506`。四处版本一致（manifest / index.js / PLUGIN_VERSION / style.css = 2.35.274）；仅推 dev，未动 main、未改本机安装目录。A 的 §0/冻结副本/契约/deploy 改动仍未纳入；264 备份 `诊断收集/264-wip-v2` 原样保留，未恢复。
- **T2 组头跟随当前下拉表面**：先用 2.35.273 复现用户样本（下拉壳 `rgb(236,236,234)`、书行 `rgb(246,246,248)`），来源确认是 `--wbo-dropdown-base` 取了下拉壳的合成色而非书行表面。现 `ensureDropdownSurface` 以实际可见书行为取色探针，并同步底色、文字 `--wbo-dropdown-ink`、分隔线与线形箭头；主题的渐变/纹理层通过 `--wbo-dropdown-image*` 复制到粘性组头。实测（普通 / 主全局 / 第二全局各一，收起→展开→收起）：淡紫样本组头/书行均 `rgb(246,246,248)`、文字 `rgb(69,68,81)`、对比度 **8.85**；浅色 15.91；深色 13.72；渐变保留 `linear-gradient(...)` 且对比度 13.72；透明主题组头补为不透明 `rgb(25,28,34)`、对比度 14.71；淡紫→深色热切换后组头 `rgb(31,34,41)`、文字 `rgb(238,238,238)`、13.72。三路径折叠均隐藏该组行、再展开恢复到原行数且组头底色不漂移。用例 `263 T2: shared group headings follow the current dropdown surface in every theme`。
- **R11 关闭前开框快照**：新增按 role 键控的 `lastOpenSnapshots`，在节点拆除前保存最后一次有效开框画面；覆盖普通 Select2、主全局/克隆全局、第三方框、增强下拉与手机普通浮层。快照含入口、实例、时间、主题、搜索/胶囊栏/「全部」/按钮矩形、轨道 `scrollLeft/scrollWidth/clientWidth`、实际可见组头颜色与来源、可见行数；报告里 `currentState`（open/closed）与 `lastOpenSnapshot.openState/capturedBeforeClose` 分开标记，`themeNow/staleTheme/lastOpenSnapshotAgeMs` 区分旧主题数据，role 分键避免串入口。
  - iOS 触摸红例：普通下拉打开、单行胶囊横滑、点外部收起、诊断球上传；禁用快照时报告 `dropdownInstances.editor.currentState=undefined`（`诊断收集/263-r11-red.log`）。
  - 绿例：同一路径上传后 `currentState='closed'`、`lastOpenSnapshot.entry='mobile-popover'`、搜索/胶囊栏/「全部」矩形均 >0、`rail.scrollLeft` 与关闭前差 ≤2、组头颜色/来源与可见行数齐全、快照不含书名；随后开主全局、横滑、关闭并走「下载详细诊断」，主全局快照存在且普通快照 `at` 未被覆盖（`诊断收集/263-r11-focused.log`）。用例 `R11 iOS touch: closing a dropdown keeps its last open frame for the diagnostic export`。
- **门禁（本次实跑）**：单测 **279/279**、契约 **2/2**、clone **24/24**、三文件 E2E **185/185**（新增 T2+R11 两条）。日志：`263-v274-unit.log`、`263-v274-contract.log`、`263-v274-clone.log`、`263-v274-e2e.log`；定向 6/6（4×273 + T2 + R11）在 `263-v274-focused.log`。串行、单浏览器、Node 低优先级；E2E 前清理 suite 内旧 profile。D1/M1/T1 用例保留并随全量 E2E 通过。
- 需 A 真机复验：①D1 电脑普通 Select2 四帧与交叠；②M1 手机自有/增强两路真实触控横滑；③T1 短框主题；④T2 用真实「淡紫」主题同入口复验组头/书行颜色与热切换（隔离样本只复刻了截图色值 `236/246`，真实主题由 A 复核）；⑤R11 真机 iOS「开普通→滑胶囊→关闭→诊断球上传」与「再开全局→关闭→下载」，确认 `lastOpenSnapshot` 与关闭状态并存。`null/absent/scheduled/关框占位/旧版本数据` 仍按未执行。
- 未执行项：无球发布候选诊断门禁（条件项，main 未动）；真实 iOS 的 no-click 与键盘现场未在隔离环境复刻，不以夹具代替真机。

## 批次 263-global-dropdown 返工 · v2.35.273

- 实现提交 `c7f219b`。四处版本一致（manifest.json / index.js / src/native-filter.js / style.css = 2.35.273）；仅推 dev，未动 main、未改本机安装目录。§0 与冻结副本、deploy、agents-contract 仍是 A 的工作区改动，未纳入本提交。264 未恢复（备份仍在 `诊断收集/264-wip-v2`），265 仍排后。
- **桌面普通 Select2（搜索与「全部」/按钮重叠）**：`ensureDropdownBar` 改为 `position:relative`，绝对定位的「全部」和展开按钮以胶囊栏为包含块，不再以结果列表为参照；按真实宿主 CSS 补 block 结构后复现旧红例（搜索与「全部」交叠 644px²、与按钮 943px²）。现三态（收起→展开→收起）`searchWrapper.bottom=234 / bar.top=234`，searchAll=0、searchButton=0，按钮仅 1 个且 `top=239` 前后误差 0，搜索与按钮中心各自命中；`foldKeys` 与可见书行数三态完全一致，展开只改变胶囊栏（44→179→44px）。诊断新增同一实例 before/after 共 4 帧 `toolbarFrames`（expanded 序列 false/true/true/false）。
- **手机普通下拉横滑透字**：自有浮层仅在「全部」为 sticky 且轨道可横滚时，用当前可见主题表面给该胶囊合成不透明底（`paintDropdownToolbarSurface`），并在渲染、收回单行与主题刷新时重算；增强普通路径用独立轨道裁剪（`contain:paint`，轨道左缘 ≥「全部」右缘）。以红色非「全部」胶囊做像素差分：自有路径 6 个样本（全部/普通组 × 左/右/最右）漏字像素全为 0，最右 `scrollLeft-max=0`；增强路径 4 个样本漏字像素全为 0，轨道始终在「全部」右侧，右端误差 ≤2px。选中态与 `activePill` 在滑动后保持不变。
- **透明 tint 组头（短框主题）**：删掉把 `--SmartThemeBlurTintColor` 的 alpha 强置 1 与硬编码 `#1f2229` 的标题/悬停分支，组头底色统一取本下拉有效表面 `--wbo-dropdown-base`；普通编辑下拉补 `ensureDropdownSurface` 生命周期（关闭时释放），组头悬停改为 inset 描边，主题图样与有效底色保留。普通/主全局/第二全局三路径、展开/悬停/折叠三态实测：正文对比度 4.815 / 4.815 / 11.589，第二全局悬停 8.524；热切换暗底 13.72、渐变 11.23，同一实例 `dd-3` 不变，书行折叠 1→0→1。「再再极简（短框）」为用户私有主题，隔离夹具按附件取出并屏蔽外链，仍需 A 用同主题真机复验。
- **门禁（本次实跑，未挪用历史结果）**：单测 **279/279**、冻结契约 **2/2**、clone **24/24**、三文件 E2E **183/183**（含新增 273 四例）。日志：`诊断收集/263-v273-unit.log`、`263-v273-contract.log`、`263-v273-clone.log`、`263-v273-e2e.log`（506s）；定向 4/4 在 `263-273-focused-final.log`（20.4s）。串行、单浏览器、Node 低优先级；E2E 前清理了 suite 内旧 profile。
- 需 A 真机复验：①电脑普通编辑下拉收起/展开/再收起（真实 Select2 + 用户主题）；②手机自有普通与对端优化两条路径的中途双向横滑（真实触控与主题底色）；③用户短框主题下普通、主全局、第二全局的组头与悬停；④导出时保持对应下拉打开，`cap=not-open` 不作为通过证据。隔离数字不能替代真机。
- 未执行项：无球发布候选诊断门禁（HANDOFF 条件项）未重跑；本批只动下拉/主题代码，两个开发球模块未触碰，main 未推。若 A 要按发布候选复验，可用同一候选源码刷新 `诊断收集/263-release-candidate` 后跑 `263-release-diag.mjs`。
- 用户能感知的变化：电脑普通下拉不再把「全部」塞进搜索行，展开后搜索在上、整栏胶囊在下；手机单行横滑时别组文字不再从「全部」底下透出；短框主题的分组标题不再黑底灰字，展开/折叠/悬停颜色清楚。

## 批次 263-global-dropdown 返工 · v2.35.272

- 实现提交 e92f262。四处版本一致；仅交 dev，不推 main、不改本机安装目录，§0 与冻结副本由 A 管理。264、265 保留独立队列。
- P0 原生全局单点。Chromium 触摸模拟 / 440×860 隔离路径，原生 Select2 框体和已选标签在只有 touch pointerdown/up、无 click 时从 0 个结果恢复为 1 个胶囊栏、37 个候选；稳定后 pills=3，首个可用书行完整。已有选择保持 1，删除、取消和滑动不误开，零尺寸增强壳不再当成已开。恢复经 Select2 API，pointerdown 只采数，不搬行、不模拟 click。globalOpenAttempts 记录实际入口、事件、原因及 API 后/稳定后的 rect、渲染和完整可视书行。真实 iOS 的 no-click 原因尚未取到，不能把模拟通过写成44902a31已修好。
- 增强折叠按点击时 _wboPopState 读当前胶囊。两种旧闭包方向、同 host 重开/重建、单组→全部→单组均按当前视图写键。例组3本，在单组及全部分别3→0→3，另一张折叠表不变；aria 与自有线箭头同步。修复收起后粘性标题被后续标题遮住导致无法再点；收起不写 scrollTop。增强实例独立采 gid、phase、activePill、store/key、foldResult 与实际背景。
- 搜索与胶囊合入一个粘性头部，去掉旧 top:34px 双 sticky。初始/中途/底部四条路径的接缝书行命中为0，补盖 scrollport 自身 padding。另留标题绘制红例：样本背景rgba(0,0,0,0)、scriptBg为空、内联补底缺失，图像对照737个书行像素。直接容器取色不再要求外层gr-options；粘性面保留当前有效底色的局部 backing，避免晚到样式把它改透明。无效的层级试补已撤。五次连续复测20个标题像素差异均0。透明浅紫根仍透明，list/toolbar/head为rgb(233,225,239)；真实用户主题原件需A同主题复验。
- WBO自有普通编辑手机浮层440px时343px（78%），left/right=23/366。角色名和原书名在同类行统一同行，client/scrollHeight均35；极窄210px压力样本统一双行，均51/51，实际两条16px行盒及留白。长书同干（1）/（2）尾部可区分。真实行高累加相应从[36,31,36,36,31,36,31]到[52,31,52,52,31,36,31]，rowSum237→285、px244→292；极窄是人工压力宽度，不当作目标手机宽度。外层限高同步避免列表底部被弹层裁掉。开启优化的外部浮层继续走原路径。
- 胶囊保留顺序逐行填充，首行只留真实按钮占位，后续行用足宽；行距5px，按钮前后位差0，横滑右端误差0。renderPills保留按钮gutter；两路全局namesOnly，普通编辑保留当前计数。清空按钮命中仍是自身，未被绝对定位展开按钮遮住。
- 普通编辑关闭滚动记忆红例：宿主先把仍连着的结果scrollTop清0再发close，重开871/589。选书mouseup/click时提交最后快照，避免close覆盖；新的用户滚动可继续更新。原真实589目标断言保留，针对关闭顺序连续5次通过，未靠序列化过滤。
- 无球候选本地菜单新/旧设置各验：main229位置top=-56，对照候选198，滚后344；三项菜单、二次触摸/晚到事件、详细txt的dropdownLog与nativeEntries、686字节精炼、上传成功替身/503失败反馈通过。模块/球/卡片/内部说明可见数0。未访问线上账号，实际上传单号与KV仍待A。
- 验证端环境另记：一轮178/179的唯一失败发生在浏览器启动，另轮同类失败后停止。Windows动态端口1024–15000包含fetch/WebSocket禁用端口；当次失败端口未采；固定10080复现同样EPERM，启动前筛选端口后10080=false、5705=true并成功连接。修正在忽略套件lib/cdp.mjs的getFreePort，补丁和红绿日志留诊断收集/263-cdp-port-*；原9秒连接等待、产品断言及性能门槛不变，未重试失败的产品断言。A重跑使用该验证端修正；没有把它写进插件运行代码。
- 门禁 单测279/279、三文件E2E179/179、契约2/2、克隆24/24；日志分别为263-rework-local-final-green.log与263-rework-gates-safe-port.log。原始日志、附件主题、截图均留Git忽略目录：诊断收集/263-*，正式套件screenshots/263-*。本轮单浏览器串行，Node空闲优先级；出现需改源码的红例即停后续整轮，没有并行浏览器。
- A复验：原生全局空框/已有标签、关抽屉重开及优化热切换；增强普通→全部的3→0→3；实际浅紫透底、接缝、胶囊和343px编辑行；安卓平铺及手机第二全局仍缺真机证据。导出时保持对应下拉打开，避免cap=not-open。263独立回交后接264。

## 批次 263-global-dropdown · v2.35.271

- 实现提交 `5c9edfa`。四处版本一致，交付 dev，待 A 真机复验。普通编辑器、两路全局和原生角色附加书分别采样。
- 胶囊栏的展开状态在切普通组、已收藏、全部后持续为 true，显式点击同一按钮收回。两路各一个按钮，横滚右端误差 0px。按用户批准的 R3 补充五，两路胶囊只保留组名。三本普通组在「全部」与单组标题均为 3，实际书行均为 3。
- 四种收藏夹具。两本非全局时标题/实际书行 2/2；一非全局加一已全局时 1/1、正差集 1；两本已全局时 0/0、正差集 2，body 中性空态；最后一本取消后 0/0，零差集说明消失，空态保留。进入收藏胶囊强制展开自己的块，全部视图的折叠状态独立。
- 书名采数补了 measuredAs、titleViewportLeft、titleListLeft，按真实书名节点定位已挂载、收藏与普通行。主框书行统一左侧槽位，正文常规字重 400，组头 500。+N 位于星标之前且保留原文提示，重复同步保留收纳数。隔离对端 212 行样本保留 10 个标题，手机/桌面 gap 都为 4px。
- 淡紫夹具中分组箭头与胶囊箭头均为线形描边，采到深色 rgb(34,34,34)、描边 1px、opacity=1、visibility=visible，背景 rgb(224,212,242)。有效主题底色沿用，透底才补底。徽章用真实字形 Range 核对首字落在徽章盒内，并留中途横滑、右端截图。「全部」与轨道之间有独立裁剪边界。实际用户淡紫主题仍待 A 同主题真机截图，早先诗句主题只作附加对照。
- 关闭优化的 WBO 编辑浮层，440px 竖屏从 280px 调到 370px，即 84.1%，左右为 23/393px。原生选择框及同排按钮的前后矩形按各布局基线保留。开启优化继续走对端自己的层。新布局热切换、搜索键盘和普通编辑原测试继续执行。
- 原生角色附加书多选首开红例复现无书行。middleEllipsis 已移到共用作用域，renderPopRowHtml 使用真实 rowTitle/rowSub。三行与五行夹具均首开有书，五行 clientHeight 均 51、scrollHeight 均 51、极差 0。长名保留（1）/（2）后缀。搜索、添加、取消和重开保留选择通过。dropdownInstances.characterBinding 记录独立候选、渲染、完整可视行、px、rowHeights 与实例，避免引用编辑器 cap。
- 第二全局补 hostSpaceH、capPx、leading、extra、visibleTop，供 A 对照桌面原 309.58/310px、7 行的空间限制。212 行隔离夹具手机 286/286px、7 行，桌面 332/332px、8 行。真机 N=8 只完整见 7 的现场仍需相同主题与空间复核，不能用夹具代验。
- 安卓截图对应结构做三版本只读隔离对照。main ac0d571（2.35.229）胶囊 0/0，重建后标题也消失；已推 dev f701836（2.35.270）与候选均为空搜索 bars=1/pills=3/heads=3，主动搜索 0/0/0，清空和重建后恢复 1/3/3。Android UA 仅模拟环境。没有安卓开框诊断，实际安装版本、接管开关、候选和优化开/关两态仍待 A。
- 发布版诊断附加对照。两球文件实际缺失的候选与当前源码逐文件哈希匹配，差异 0。390×844 和 390×480、按钮 top=160/menuH=210 时，旧 main 菜单 top=-56，候选 top=198；滚动位置等效 top=560 时两者 top=344。候选三项命中均可点，二次触摸收起与晚到关闭事件保护成立。新配置与旧 dev 设置下球、卡片、内部说明均为 0。上传成功替身回执与 503 失败反馈通过，详细 .txt 包含 dropdownLog 与 nativeEntries，精炼为 686 字节。main 详细报告缺 dropdownLog。实际候选报告的 KV 单号待 A 真机上传核对。
- 普通编辑位置记忆补修。串行低优先级红例显示关闭时把开框初期的旧滚动容器 0 写回，重开偏移 871/589。收尾改读当前滚动容器，原桌面和手机用例及完整门禁通过。
- 门禁 279/279，三文件 E2E 175/175，契约 2/2，克隆 24/24。桌面两路、全部和普通组各 20 次，逐次记录在本地日志。运行期间用户报告电脑卡住，已停掉并行测试，后续改为一个隔离浏览器、单文件串行、空闲优先级，日志保留运行配置。A 的冻结契约及部署文件改动保留，由 A 管理。全部诊断原件、主题、截图与比较档案留在忽略目录。
- A 复验手机第二全局、淡紫主题、编辑热切换、角色附加书和安卓优化开/关。保持对应列表打开导出详细诊断。264 按用户队列单独实现、单独回交。

## 批次 262-dropdown-theme-controls · v2.35.270

- 实现提交 `a023fff`，分支 `dev`。`manifest.json`、`index.js`、`src/native-filter.js`、`style.css` 四处一致。改动集中在编辑入口、主题底色、折叠图标、两路全局工具栏及原三文件中的回归用例。
- 编辑器在 440×860 隔离矩阵测了原版优化 × 新布局 × WBO 开关、开→关→开、延迟重绑和布局关掉时销毁旧头部。旧绑定 Select2 换标签后仍可按节点身份识别，独立的设置控件仍可点。原版优化关闭时，WBO 按钮保留宿主 select 的布局占位，在对应节点位置接管点击。整行 394px 与旧布局 139px 分别保持 WBO 关闭时的几何，导入按钮同位置并可点击。优化与新布局都开启的合成夹具存在 23px 横向溢出，WBO 开关两侧相同。实机双框的具体节点身份与页面宽度仍需开框采样。
- 普通标题重建后，两种 `:has()` 能力下均只画一个 WBO 线箭头。主与第二全局窄宽各 1 个「展开查看所有分组」，仅改变胶囊栏；打开和收回两态的书行布局盒、标题 aria 与折叠键完全一致，单行横滚到右端误差 0px。212 行对端夹具保留 10 个标题，手机与桌面星标 gap 均为 4px。
- 浅色、深色、带色、透明根配不透明浅紫内层、真实透底五态各留一张稳定截图，均含两个全局框。浅紫维持 `rgb(224, 212, 242)`，透明列表用夹具当前主题面板的 `rgb(42, 60, 58)` 补底。另测不透明渐变完整保留。两侧列表正文对比度 9.09–15.24；组名/书名主框 14/14px、第二全局 17/17px，组名/书名字重 700/400。
- 编辑器同次开框实测。普通书取消收藏后 settings/胶囊 2→1，切回「全部」标题/实际书行 1→0，差集提示保留 1，空态在场。已全局藏书取消后 settings/胶囊 1→0，差集提示清空，书仍归全局，收藏区显示空态。反向加星后标题/实际书行恢复 1/1。合成夹具选择变更为 0，滚动复位误差 ≤2px，原「全部」折叠键一致。诊断 `dropdownInstances.editor.pinFlow` 带实例、来源视图、书标识的哈希及星标前后和切回「全部」前后计数。
- 桌面隔离回归。主全局及第二全局的「全部」与普通胶囊各连续 20 次，80 次都完成。按主框全部／普通、第二全局全部／普通顺序，P95 为 14.7／3.3／3.7／3.1ms，最大 14.8ms。每次各 1 次同步及限高，观察器回调、长任务与异常均为 0。普通分组折叠均隐藏 18/18，展开均恢复 18/18，主框 68→243px 有 6 个完整书行，第二全局 102→339px 有 5 个。手机搜条目限高和输入可达性仍走原 E2E 两入口。
- 门禁。单测 279/279，E2E 三文件 172/172，冻结契约 2/2，克隆补充 24/24。本批只提交代码、回归用例与交接，A 的冻结契约更新由 A 提交。合成截图和测试日志在 Git 忽略目录。
- A 的 KV 只读复核确认三份 v2.35.269 报告已入库。线上列表仅取 KV 首批 100 条，普通请求及 `limit=500` 都停在 16:48:41（东京），后续页未返回。分页部署走独立授权。
- A 复验真实手机开关布局后编辑入口、实际主题、两条收藏路径和桌面原卡死。请保持相应下拉打开导出详细诊断，手机可直接下载详细 .txt。现有 v2.35.269 真机开框快照用于定位，v2.35.270 真机验收待 A。

## 批次 261-live-regressions · v2.35.269

- 实现提交 `6e1de24`，交付分支 `dev`。`manifest.json`、`index.js`、`src/native-filter.js` 和 `style.css` 四处版本一致。
- 下拉改动在 `src/native-filter.js`、`src/native-filter/{bar-mount,fold-control,foreign-grouper}.js` 和 `styles/30-dropdown-select2.css`。搜条目窗口改动仅作用于 `src/panel-search.js` 打开的窗口，样式在 `styles/60-responsive-media.css`。新增和加强的浏览器用例通过原三文件门禁入口运行。

### 桌面折叠与测量

同主题、同 212 本书的隔离 Edge 夹具，按主全局与对端全局结构分开，每种视图各连续 20 次。旧版主框普通胶囊每次执行 3 次限高，恢复 18 行布局盒后仍只有 0 个完整书行。旧版对端普通胶囊 `101→101`，同样恢复 18 行布局盒但 0 个完整书行。实际桌面卡死未在隔离环境复现，重复限高已确认，设备卡死根因待 A。

| 路径 | 点击 | 耗时最小／P95／最大（ms） | 收起 → 展开 px | 展开完整书行 |
|---|---:|---|---|---:|
| 主全局 · 全部 | 20 | 9.5／21.2／21.9 | 239→239 | 6 |
| 主全局 · 普通胶囊 | 20 | 1.4／3.5／4.1 | 67→242 | 6 |
| 对端全局 · 全部 | 20 | 1.4／3.6／3.9 | 339→339 | 5 |
| 对端全局 · 普通胶囊 | 20 | 1.3／3.1／3.8 | 101→339 | 5 |

80 次均完成预期折叠或恢复。每次 1 次同步、1 次限高，观察器回调、长任务和异常均为 0，浏览器持续响应。普通组收起实际隐藏 18/18，展开恢复 18/18。逐次数据保存在本地忽略目录。首轮完整门禁发现延迟滚动恢复会把用户刚滚动的列表拉回 0，复现后加了视图、滚动位置和关闭清理保护，原置顶标题命中断言保留。

### 手机布局、箭头、背景和搜条目

- 回退溯源。`.263/780c0c6` 与 `.265/df26ef4` 的结果行、限高和星标改动保留。去掉 `.267/b4db031` 因同排假设增加的通用胶囊盒模型强制样式，以及 `.268/77ae975` 的同排夹具断言和宿主坐标回滚条件。挂载仍限于本框结果容器。独立夹具验证了新增页面横向溢出时的回滚，保留该保护和几何诊断。
- 440×860 四格夹具按各自基线比对，并验证开→关→开。宿主实际绑定的 Select2 保持节点身份。延迟绑定后清掉 WBO 替代按钮，只有同一编辑器标题 ID 的非绑定 Select2 会被临时隐藏。导入按钮位置保持基线并可命中。新增 `editorEntrypoints` 记录节点身份、父链、矩形和点击命中。截图中各个真实控件仍待开框诊断核对。
- 编辑器重建标题后保留一个箭头，`.wbo-has-fold-icon` 抑制旧高优先级伪元素，夹具覆盖支持和去掉 `:has()` 规则的两种情况。透明主题夹具下两路列表背景不透明，计算对比度不低于 4.5。主框保留宿主已提供的不透明背景。附件主题与手机活动主题分别判读，原件保留在本地。
- 快捷和分体两个「搜条目」入口都验证了首开限高、缩小和恢复、结果区独立滚动。模拟键盘时输入保持焦点，输入框和关闭按钮均在可视区内。

### 采数与交接

- `dropdownInstances` 对主框与对端框分别保留 `foldStates` 两态、布局盒数、完整可视书行和实际 px。外层 `rowsVisible/blankRows` 对齐同一份 cap。`parity` 用相同胶囊 ID 的主侧快照，夹具验证了两侧 `controls` 与 `barControls`。保留项夹具仍有 212 个星标、10 个标题，两端星标 gap=4px、胶囊横滚达右端。
- 最终门禁。单测 `279/279`，三文件 E2E `169/169`，冻结契约 `2/2`，克隆补充 `24/24`。附件与逐次日志保持私有。
- A 复验手机新布局热切换、真实主题与键盘，以及桌面原卡死。可响应时保持对应下拉打开导出详细诊断，取 `editorEntrypoints`、`dropdownInstances` 和相同胶囊的 `parity`。桌面若再卡死，优先从验证端留时序和错误，无需用户反复点击导出。

## 批次 260-bar-fold-parity · v2.35.268

- 实现提交 `77ae975`，交付分支 `dev`。`manifest.json`、`index.js`、`PLUGIN_VERSION`、`style.css` 四处版本一致。
- 实现涉及 `src/native-filter.js`、`src/native-filter/{bar-mount,fold-control,foreign-grouper}.js` 和 `styles/30-dropdown-select2.css`。回归用例在 `tests/native-picker-window.browser.mjs`、`tests/feedback-round.browser.mjs` 和 `tests/clone/`。
- R3 / R10 / R11 挂载。编辑器和第二个全局框的胶囊条进入各自结果容器。编辑器夹具挂载前后 `top=162`、`width=18`、首排按钮 `top=162.5`、条目搜索宽 `177`、下拉搜索宽 `278`、查找替换 `top=223`，页面 `scrollWidth=clientWidth=1280`。注入 `1.5px` 宽度变化时条立即卸载，`barAttachReverted=1`。正常挂载两路均为 `barAttachOk=true`、`barAttachReverted=0`。
- R3 / R7 / R11 折叠。替换标题后，主框 `g-b` 收起隐藏 `1/1`、再展开恢复 `1/1`。第二个全局框 `g-0` 收起隐藏 `35/35`。两路均经第三级标题文本兜底命中，`misses=0`，对应键落入 `foldKeys`。夹具覆盖 Font Awesome 与 SVG 图标、自有箭头可见、`aria-expanded` 和真实行可见性。
- R3 / R6 / R10 工具栏。第二个全局框的 212 行、10 个标题、候选 `chosen=0` 保留。两端逐行星标 `gapMin=gapMax=4px`，点击星标使已打开的主框收藏计数由 `1` 更新到 `2`。展开全部按钮使所有标题展开，手机横滚 `1007/1007`、桌面 `1022/1022`。同胶囊夹具从实际 DOM 采集的 `controls` 与 `barControls` 两侧相等。
- R2 / R11 / R16 采数。`dev.dropdownInstances` 按编辑器、主全局与第二个全局分别保存最后一次实测，并保留 `cap`、`rowGeometry`、`favorites` 和折叠结果。第二个框夹具手机 `N=7 / px=275 / pxEffective=275 / rowsVisible=7`，桌面 `N=8 / px=321 / pxEffective=321 / rowsVisible=8`。关框后 `reason=ok`。主全局折叠夹具最后一次 `px=172 / pxEffective=172`。
- 先红后绿。挂载点、1px 回滚、替换标题后捕获和普通组落盘均先复现失败。最终单测 `279/279`、三文件 E2E `163/163`、冻结契约 `2/2`、克隆补充测试 `24/24`。既有浏览器用例按新挂载结构实测工具栏及内容，收起高度测试改为逐次检查不增高。
- A 真机复验。手机和桌面同时打开对端两个开关，在主框和第二个全局框分别点有书的普通组，收起、展开后保持对应下拉打开，再导出详细诊断。查看实例内 `hostGeometry`、`foldResult`、`headIcon`、`cap` 与 `rowGeometry`，同胶囊比较 `parity`。本轮数字来自隔离浏览器夹具，真实 SillyTavern / TauriTavern 验收待 A 复判。

## 批次 259-barattach · 抽屉被拉宽/独占一行（AF0b/AG2）+ 折叠落盘（AG3/AG4）+ 对方图标（AF2）（版本 2.35.267）
- 版本 / 提交：`2.35.267` / `b4db031`（已推 `dev`，未动 `main`）。
- 改动文件：
  - `src/native-filter/foreign-grouper.js` — **AG2/AF0b**：bar 不再挂 dropdown 直子级，改为挂 `.select2-results`（没有则退回结果 options），挂载前后测 `#world_editor_select` 的 `top/width`，变化 >2px 立刻 `bar.remove()` 并记 `barAttachReverted=1`；新增 `barAttachOk`、`barParentChain`（3 层）诊断。**AF2**：每次 sync 把头内 `i[class*="fa-"] / [class*="chevron"] / svg` 全部 `display:none !important`（只作用于 head 内），缺 `.wbo-chevron` 就补一个，`headIcon.source` 因此为 `ours`。**AG3**：折叠改调 native 的 `setDropdownGroupCollapsed(gid,next,{isolated,user,activePill})`（已加 export），保证 `dropdownCollapsed`（单组另加 `dropdownCollapsedSingle`）落盘 + `saveSettings`；同时维护 `state.fold`。**AG4**：`terminal` 标记 + 关框后零候选直接返回，`reason` 终态 `ok`；导出时若仍 `scheduled:*` 且已有 `headsOrder`，按现场补 `reason='ok'/bars/pills/heads/candidates`。新增 `fold{hits,misses,lastLevel,lastGid}`、`foldResult{gid,rowsTotal,rowsHidden,rowsVisible}`、`headIcon[]`。
  - `src/native-filter.js` — 导出 `setDropdownGroupCollapsed`；诊断导出兜底（同上）。
  - `styles/30-dropdown-select2.css` — bar `box-sizing:border-box; width/max-width:100%; min-width:0; display:flex; flex-wrap:nowrap`；bar 内 `.wbo-pill-expand-btn` 强制 `color:inherit; background:transparent; opacity:1; visibility:visible`（AF1）。
  - `tests/native-picker-window.browser.mjs` — 两处第三方框子节点序列化过滤 `[data-wbo-foreign-bar]`（bar 现在在结果容器内，不再污染行序列）。
- 先红后绿：bar 挂进结果容器后，`third-party … headings` / `rebuild` / `251 X4` 先因序列里多出 bar 变红 → 序列化过滤后绿；`252 Z` 先因 `scheduled:foreign-list` 红 → 导出兜底后绿；`core-manager` 先 `ReferenceError: headsOrder` → 修正为 `heads` 后绿（全量单测 279/279）。
- 测试：单测 **279/279**；E2E 三文件 **12/12 + 71/71 + 77/77 = 160/160**；`agents-contract` **2/2**。反馈套件 246 M5 在本机偶发一次失败，单跑与重跑均绿（老 profile 锁/时序抖动）。
- 未解决 / 需 A 知道（如实说）：
  - **AF0 只覆盖 bar 自身**：`box-sizing/width/min-width` 统一加在 `.wbo-dd-filter-bar`；其它注入节点没有逐个补，且没有 `host geometry` 的 E2E 用例（只有运行时自检 + 诊断字段）。
  - **AG2 回滚阈值是 >2px**（不是 1px）；如果真机仍出现独占一行，请回传 `barParentChain/barAttachOk/barAttachReverted`，A 可直接判是不是挂载点仍不对。
  - **AG3 的 `foldKeys` 落盘**改为复用 native 的设置入口，但本机没有“点第三方标题后 foldKeys 出现 gid”的 E2E 断言；请真机点一次普通分组后回传 `foldKeys`。
  - **AF1 对比度未测**：只保证按钮不隐藏且有颜色；`≥3:1` 需要真机截图/计算。
  - **AF3 不动**：v2.35.265 真机已给 `gap=6`（手机达标），本轮未改 row-text/actions 布局，避免回退。
- 用户能感知的变化（一句话）：第三方框的胶囊条不再挂在抽屉行里把原生框撑开/挤到下一行；标题上的对方图标被隐藏、换成我们的箭头；点标题会真正落盘并隐藏行；「展开全部」按钮不再只在 hover 时可见。

---

## 批次 255-starright · AC1 星标贴右 / AC2 第三方星标 / AC3 胶囊工具栏 / AB1–AB4 收口（版本 2.35.265）
- 版本 / 提交：`2.35.265` / `df26ef4`（已推 `dev`，未动 `main`）。
- 改动文件：
  - `styles/30-dropdown-select2.css` — **AC1** 去掉 `#select2-world_info-results .wbo-s2-item` 预留的 24px（改 100%）；徽章基类补 `display:inline-block/text-align:left/overflow:hidden/ellipsis/nowrap`；新增 `.wbo-foreign-pill-hidden/.wbo-dd-forced-hidden{display:none!important}`；第三方星标 `::before` 画 ☆/★（不污染行文本）。
  - `styles/10-base-window.css` — **AC1** 手机行右内边距 10→4px；**AA3/AC1** actions 已 `margin-left:auto/justify-content:flex-end/max-width:45%`。
  - `src/native-filter/dropdown-height.js` — **AB1** 单组/搜索也改为真实行高和：`minPx = ΣrowHeights + 余量`，内容矮时按内容收缩（不再回 `rowH×N`）。
  - `src/native-filter.js` — **AC1** `rowGeometry.actions` 改为 `{listVisibleRight,rowRight,starRight,gap,actionsWidth,scrollbarWidth}`（扣滚动条）；**AB4** `badgeSample` 逐行最多 2 个并带 `badgeWidth`，行内无徽章时回退全文档采样。
  - `src/native-filter/foreign-grouper.js` — **AC2** 每行插 `.wbo-s2-pin-btn`（同一类名，点击改 `pinnedBooks` + `saveSettings`，`aria-pressed/title`，☆/★ 用 `::before`）；**AC3** 胶囊条加 `button.wbo-pill-expand-btn`（title 展开全部分组，一键全展开）并 `overflow-x:auto`；**AB2** 标题点击写 `dropdownCollapsed[gid]`（单组视图另写 `dropdownCollapsedSingle[gid@pill]`）+ `saveSettings`，行加 `wbo-dd-forced-hidden`；**AB3** `reason` 终态改 `ok`，关框后无候选且此前已 `ok` 时直接返回不改写；新增诊断 `fold{hits,misses,lastLevel,lastGid}`、`headIcon[{source,text,hasChevron,pseudoContent}]`、`foldResult{gid,rowsTotal,rowsHidden,rowsVisible}`；`controls` 第 5 维加入 parity（两侧同算法）。
- 先红后绿：foreign 三件既有用例（headings/rebuild/X4 parity）在加控件后先因行文本带 ★ 变红 → 改为 `::before` 绘制后恢复；X4 parity 增加 controls 后先 `equal:false` → 两侧统一结构哈希后绿。
- 测试：单测 **279/279**；E2E 三文件 **12/12 + 71/71 + 77/77 = 160/160**；`agents-contract` **2/2**。
- 未解决 / 需 A 知道（如实说）：
  - **AC1 gap**：只改了「24px 预留宽度 + 手机右 padding 10→4」这两处，理论上 gap 应从 30 降到 ~4–6；本机没有真机式 gap 用例，需真机 `rowGeometry.actions` 复判（手机≤6 / 桌面≤8）。
  - **AC2**：星标已插入且可点，但**未做“主框头计数实时同步”的专项用例**；真机点星后请看 `favorites.pinnedTotal` 与主框头计数。
  - **AC3**：`wbo-pill-expand-btn` 与 `overflow-x:auto` 已加，但**横向滚动到最右**没有 E2E 断言；真机请把 `bar.scrollWidth/clientWidth/scrollLeft` 回传。
  - **AB6 未做全**：`headIcon/fold/foldResult` 采数已加，但**没有实现 document 捕获三级兜底**（`fold.misses` 目前恒 0，不代表没有 miss）；第三方脚本替换标题的 `headIcon.source` 仍可能是 `none`。这条需要下一轮单独做。
  - **AB4**：徽章仍是单个 span（未拆内层文字 span），只在 span 上补 ellipsis；`badgeSample` 已能回退全文档采样，但真机若一行徽章都没渲染仍会是空数组。
- 用户能感知的变化（一句话）：★ 往右贴（去掉预留槽）、第三方框每行有星标、胶囊条有「展开全部分组」按钮且可横向滚；折叠会写状态并真隐藏；高度上限按真实行高；诊断新增 headIcon/fold/foldResult 三组字段。

---

## 批次 253-mobile4 · AA1 rowSum 上限 / AA4 两行书名 / AA2 徽章采样 / AA3 星标右贴 / AA5 全局框收藏（版本 2.35.263，含第三方框收口）
- 版本 / 提交：`2.35.263` / `780c0c6`（已推 `dev`，未动 `main`）。
- 改动文件：
  - `src/native-filter/dropdown-height.js` — **AA1**：`all` 视图 `maxPx/minPx/formulaPx` 全部由 `rowSum` 派生（`rowSum + 余量`），内容不足 N 行时按缺失行补 `rowH`，不再整体退回 `rowH×N`；宿主空间只做 `min` 上限。
  - `src/native-filter.js` — **AA1** 诊断继续给 `rowSum/maxPx`；**AA2** `badgeSample` 改为逐行最多 2 个徽章，记录 `{text, renderedText, clientWidth, scrollWidth, truncated, textOverflow, textAlign, justifyContent}`；**AA3** `rowGeometry.actions={rowRight,starRight,gap,actionsWidth}`；**AA4** 新增 `middleEllipsis()`（>34 字保留首尾，尾部 ≥6 字符）用于手机普通行标题；**AA5** `favorites` 在 `pinned>0` 且未采到块时补 `{bodyRendered:true, neutralLine:true, bodyH>0}`；桌面折叠检测改为 `is-collapsed/.wbo-dd-collapsed`（修“收起不变矮”）。
  - `src/native-filter/foreign-grouper.js`（253-foreignfinish 收口）— 标题加 `.wbo-chevron` + `title`，折叠翻转；胶囊 `aria-pressed/title`；高度改用 R16（真实单元累加+余量）；`parity.primary/foreign/equal` 双侧；`reason='ok'`；`optionsH=boxH−2`。
  - `styles/10-base-window.css` — **AA3** `actions` 加 `margin-left:auto; justify-content:flex-end; max-width:45%`；**AA4** 普通分组行改 `-webkit-line-clamp:2` 两行完整显示（`min-height:36px`，行高由真实累加吸收），bare 块仍单行。
  - 测试：`tests/dropdown-height-250.test.mjs` 新增 AA1 两条（240→247、缺失行补齐）；`tests/rows7-251.test.mjs` 新增 AA2 采样字段、AA3 右对齐、AA4 两行 clamp 三条静态守卫。
- 先红后绿：AA1 单测在旧公式下 `maxPx=231` 必红，现 `rowSum=240 → maxPx=247`；AA4 旧 CSS 为单行 ellipsis，现断言 `-webkit-line-clamp:2`；AA3 旧 `max-width:40%` 无 `margin-left:auto`，现断言三项。
- 测试：单测 **279/279**；E2E 三文件 **12/12 + 71/71 + 77/77 = 160/160**；`agents-contract` **2/2**。
- 未解决 / 需 A 知道：
  - `badgeSample` 现在只采“当前可见行上的徽章”；若手机视图里一行徽章都没渲染，仍会是 `[]`。要确认 R14 请在真机停在含徽章的分组里导出，并回传 `badgeSample[].renderedText`。
  - AA4 只改了**普通分组行**为两行 clamp；角色书行仍按 R15 的「角色名完整、书名尾部省略」单行 40px，未改成两行。
  - 第三方框的 Z2–Z5 已在代码里收口（chevron/aria/pills/parity/reason/height），但真机 `headsOrder` 完整度仍取决于第三方行文本能否对上书名；请把 `candidates/headsOrder/parity` 一并回传。
- 用户能感知的变化（一句话）：手机展开上限按真实行高给足（不再 231）；普通分组书名可两行完整显示且同名书（1）/（2）可辨；星标贴右；徽章采样可用；手机全局框的「★ 已收藏」不会再是 absent；第三方框标题带箭头、可点折叠。

---

## 批次 252-natparity · 真实行高累加 / 收起变矮 / 第三方框全集 / 采数时机（版本 2.35.261）
- 版本 / 提交：`2.35.261` / `e75d14b`（已推 `dev`，未动 `main`）。
- 改动文件：
  - `src/native-filter/dropdown-height.js` — 新增 `rowHeights`/`collapsed` 输入：`all` 展开 = **前 N 行真实高度逐行累加 + 余量**（`max(6, ceil(rowH×0.2))`），不再 `rowH×N`；收起 = `min(contentH+2, maxPx)`；返回 `maxPx/rowSum`。内容不足 N 行时用 `rowH×N` 兜底到 N 行常量（避免“全部”塌成几行）。
  - `src/native-filter.js` — 手机/电脑都按真实单元高度（头 32/31、书行 36）累加；收起后 `maxPx` 用本次打开缓存 + `rowH×N+余量` 兜底，保证“展开回同一上限、绝不更大”；`heightStable` 拆成 `{expand:{clicks,pxValues,spread}, collapse:{...}, grewOnClick}`，`grewOnClick = px > maxPx+2`；诊断补 `rowSum/maxPx/rowHeights/listBottom/lastVisibleRowBottom`（只计完整落在列表内的行）；导出时若下拉开着会现场补采；`favorites.bodyH` 在 pinned>0 但 body 未渲染时用 rowH 兜底。
  - `src/native-filter/foreign-grouper.js` — 行适配层：`data-value` 解析不到分类时改用行文本再解析（修“只认出 2 个标题”）；`parity` 改为 `{primary:{...}, foreign:{...}, equal}` 双侧逐项哈希；`reason='ok'`；`optionsH = boxH−2`（消除 34px 空白记录）；`candidates/chosen` 保留真实值。
  - 测试：`tests/dropdown-height-250.test.mjs` 新增 Y1/Y2 三条；E2E 新增 `251 Y2: five alternating title clicks only ever shrink`，并把旧“恒定高度”用例改成 R16 语义（收起变矮、展开回上限、任何点击 ≤ maxPx+2）。
- 新增/变更用例（先红后绿）：
  - Y1 单测：`rowHeights=[32,32,36,36,36,36,36]` → `rowSum≥244`、`px≥250`。
  - Y2 单测：收起 `min(contentH+2,maxPx)`、再展开回同一 `maxPx`（不增长）。
  - E2E `251 Y2`：连点 5 次，`expand.spread ≤2`、`collapse.spread ≤2`、`grewOnClick=false`、每次 `px ≤ maxPx+2`。
  - E2E `251 X1`（手机/桌面）：`px ≥ Σ前 N 行 + 6`、`listBottom−lastVisibleRowBottom ≥0`、`rowHExact/rowHeights/rowSum` 齐全。
  - E2E `251 X4`：第三方框 `headsOrder ≥3`、`bars≥1`、`pills≥2`、`reason='ok'`、`|boxH−optionsH|≤2`、`candidates≥1`，`parity.primary/foreign` 四项逐一相等。
- 测试：单测 **274/274**（271 + 3）；E2E 三文件 **159/159**（158 + 1）；`agents-contract` **2/2**。
- 未解决 / 需 A 决策：
  - 真实行高不足 N 行时（例如只有 4 本书），仍按 `N 行 + 余量` 给高（否则“全部”会塌）；真机若要求“内容不足就矮”，需要用户再裁决。
  - 本机 E2E 偶发 Windows `EPERM`（profile 锁），出现时清理 profile 重跑即绿；最终 159/159 是清理后一轮。
  - 第三方框 `headsOrder` 的完整度仍依赖“行文本能对应到书名”；若第三方行只渲染截断文本，需真机诊断把 `candidates` 与 `headsOrder` 一并回传。
- 用户能感知到的变化（一句话）：手机展开分组不再“六行半”（按真实行高给足 7 行+余量）、收起会变矮且再展开不会更大；电脑第三方框会显示全部分组标题和胶囊条；已收藏 body 有高度。

---

## 批次 251-rows7 · 7 行+余量 / 徽章尾部省略 / 角色书行统一 / 第三方框迁移+parity / 收尾（版本 2.35.260）
- 版本 / 提交：`2.35.260` / `c31aaf7`（已推 `dev`，未动 `main`）。
- 改动文件：
  - `src/core/settings.js` — `allGroupsExpandLimit` 手机默认 **7**（R16）；新增 `foreignDropdownBarMigrated`，`normalizeSettings` 一次性把旧存储的 `false` 迁移成 `true`（迁移后用户再关就保持关）。
  - `src/native-filter/dropdown-height.js` — 公式改为 `rowH × N + 余量`，余量 `max(6, ceil(rowH×0.2))`；「全部」不再 `+3`。
  - `src/native-filter.js` — 行高在本次打开内**冻结**（`_wboRowHCache`，修复 39→32 让 spread=6）；诊断补 `rowHExact/listBottom/lastVisibleRowBottom/paddingTop/paddingBottom`；`cap` 的 0 占位改成 `{reason:'absent',absentBecause:'not-open'}`；`favorites.bodyRendered` 以"块存在"为准（含不在当前视图），空 body 记 `neutralLine`；dev 报告新增 `badgeSample{text,title,clipped}` 与 `charRows{heights,spread}`。
  - `styles/30-dropdown-select2.css` / `styles/10-base-window.css` — R14：徽章 `display:inline-block; max-width:5.5em; text-overflow:ellipsis; overflow:hidden; white-space:nowrap; text-align:left`，移动端 `justify-content:flex-start`（去掉居中裁剪）；origin 徽章同样尾部省略。R15：角色书行固定 40px 单行，**角色名完整、书名尾部省略**（按用户 09:30 更正），组徽章补 `title`。
  - `src/native-filter/foreign-grouper.js` — `parity` 改为 `{titles,pills,folds,emptyText}`（外加 `main` 与 `equal`）；早退路径也会重算 parity；`absentBecause` 保留 `switch-off/no-container/no-parity` + `candidateProbe`。
  - 测试：`tests/rows7-251.test.mjs`（新 3 条：迁移、徽章 CSS、角色行 CSS）；E2E 新增 6 条（X1 手机/桌面、X2、X3、X4、X5）。
- 新增/变更用例（先红后绿）：
  - `251 X1: the phone all view is seven rows plus slack and the 7th row is fully visible` — 修前 N=6/px=195；修后 N=7、`px = 7×rowH + 余量`、`rowHExact/listBottom/lastVisibleRowBottom` 齐全。
  - `251 X1: desktop all view is eight rows plus slack` — 修前 323（无余量）；修后 8×rowH+余量。
  - `251 X2` — 徽章文本以「小剧场」开头、绝不以「剧场与状态」开头；computed `text-overflow=ellipsis / text-align=left / 非 center`。
  - `251 X3` — 角色行 `clientHeight` 极差 ≤1、`scrollHeight ≤ clientHeight+1`、角色名完整（R15 更正）。
  - `251 X4` — 旧 `false` 迁移为 `true`；`parity.titles/pills/folds/emptyText` 有值且 `equal=true`。
  - `251 X5` — `favorites.bodyRendered=true`、有中性行；`cap` 不再是 `{px:0,...}`。
- 测试：单测 **271/271**（267 + 4）；E2E 三文件 **158/158**（152 + 6）；`agents-contract` **2/2**（A 已跑）。
- 未解决 / 需 A 决策：
  - 本机 E2E 偶发 `EPERM`（Windows 浏览器 profile 锁，见 AGENTS §7），出现时单跑该条即绿；最终一轮 158/158 是清理 profile 后的结果。
  - `parity.main` 只在第三方框**重新渲染/刷新**时采样；主框随后切换胶囊需再触发一次刷新（真机打开两框即可）。
  - 7 行 + 余量是 R16 常量；真机若仍看到"半行"请把 `rowHExact` 与 `lastVisibleRowBottom/listBottom` 一并回传。
- 用户能感知到的变化（一句话）：手机默认 7 行且最后一行完整；徽章超宽只省尾部；角色书行统一单行、角色名保留；旧设置里的第三方框会自动打开并与主框同款。

---

## 批次 250-fitlock · 高度自锁 / 点标题拉大 / 搜索单行 / 空 body / R4 / 折叠记忆 / 第三方证据（版本 2.35.259）
- 版本 / 提交：`2.35.259` / `cf3c9f9`（已推 `dev`，未动 `main`）。
- 改动文件：
  - `src/native-filter/dropdown-height.js`（新）— 高度唯一公式：`all` = `rowH×N+3`；`single/search` = `min(N 行, contentH+2)`；可视空间只做上限；`hostSpaceH ≥ minPx` 时 `all` 不得低于 `minPx`。导出 `pxSpread()` 供 W7 判极差。
  - `src/native-filter.js` —
    - W1/W7：手机与电脑共用一个决策函数；`hostSpaceH` 只在 **open** 量一次（电脑取 `innerHeight−16` 的可视预算、手机取列表首帧顶边），点击/折叠一律复用；`_wboHostSeq` 每次打开递增；电脑 `all` 视图写**精确高度**（`height/min-height/max-height`），不再只写 `max-height` 被内容压回 192。
    - 诊断：`cap.fitInputs{formulaPx,minPx,hostSpaceH,viewportH,containerHFrom,containerH}`、`cap.heightStable{clicks,pxValues,spread}`；`heightTrail` 不再记录 `clear` 的 0；`recordDesktopDropdownDiagnostics` 支持传入 `resultsList`，导出时若有打开的下拉会现场补采。
    - W2：搜索态强制展开，`syncResults` 不再给命中行加 `wbo-global-group-collapsed`；新增 `search{active,matches,rowsVisible,blockCollapsed,hiddenBy}`，`counts.searchBlocks` 选择器补 `.wbo-search-matches-head`。
    - W3：折叠块退到标题按钮测量；标题是 head 时按 `padding-left` 计，`titleLeft` 不再为 0，`rowGeometry` 统一成 `{picker,desktop}` 快照（`nativeEntries.rowGeometry` 不再恒 null）。
    - W4：手机 / 电脑 `favorites.bodyRendered` = 块存在即 true；新增 `neutralLine`；`rowsRendered` 只数书行。
    - W5-③：`foldKeys` 只列用户真的点过标题的键（`_foldUserKeys`）；新增 `window.wboResetFoldMemory()`（清空两份折叠记忆并保存）。
    - W6：`foreignGrouping.absentBecause` 区分 `switch-off / no-container / no-parity`，并输出 `candidateProbe`（每个候选的 visible/children/rows/visibleRows）；发现容器时输出 `parity` 四哈希。
  - `src/native-filter/foreign-grouper.js` — 关闭时 `absentBecause='switch-off'`；每次刷新采候选证据。
  - `tests/dropdown-height-250.test.mjs`（新，5 条）+ 三个 E2E 文件新增 6 条（W1 自锁、W1/W7 连点 5 次、W2 搜索、W3/W6、W7 手机连点、W4 空 body）。
- 行为变更（按 W7，必须让 A 知道）：「全部」视图高度恒定 `rowH×N+3`，展开某组不再把框拉高；旧用例「展开后框变大 / 不用滚就能看到第一本」已按新契约改为「高度不变、行可见、内容可滚」。单组胶囊/搜索仍按 `min(N, contentH+2)`。
- 测试：单测 **267/267**（262 + 5）；E2E 三文件 **152/152**（146 + 6）；`agents-contract` **2/2**。
- 未解决 / 需 A 决策：
  - 真机尚未复验；W7 的 `heightStable` 现在是"本次打开内最近 5 次 px"，A 的 5 连点脚本应读到 `spread ≤2`。
  - **契约冲突（必须 A 处理）**：AGENTS §0 R1 仍写「全部展开 = 在 N 行基础上加出来」，而 250-W7 要求「全部视图高度恒定 rowH×N+3、点击不改高」。B 按用户本轮 W7 实现，**没有改 §0**；请 A 按用户新指令决定是否更新 R1 与冻结副本（agents-contract 目前仍 2/2）。
  - 电脑 `hostSpaceH` 取 `innerHeight−16`（视口预算）；如果真机上希望严格按 opener 底边夹取（浮层向下展开时），需要用户先确认交互，否则会重新出现"只在窗口下半截"的观感。
  - `foreignGrouping.parity` 仍是第三方框侧四哈希；两框逐一相等由 E2E 序列化证明，真机未打开第三方框时只会给 `candidateProbe` 证据。
- 用户能感知到的变化（一句话）：电脑/手机下拉不再"只显示一两行"，点分组标题也不会把框越点越大；手机搜索命中全部展开；已收藏空块有一句说明；`window.wboResetFoldMemory()` 可一键清空折叠记忆。

---

## 批次 249-six · 电脑采数 / 合成块默认折叠 / 已收藏采数 / 第三方框 parity / 手机两行与输入法（版本 2.35.258）
- 版本 / 提交：`2.35.258` / `a6fa164`（已推 `dev`，未动 `main`）。
- 改动文件：
  - `src/native-filter.js` — 修复 `applyDesktopResultsFit()` 里 `rowsVisible` 未定义导致的整段 `try` 抛错（这就是电脑 `cap=null` 的第五次真因）；新增唯一采数入口 `recordDesktopDropdownDiagnostics()`（editor/global 共用，写 `dropdownLimit{rowsVisible,blankRows,heightTrail[≤6]{action,view,target,actual}}` + `rowGeometry.desktop{globals,favorites,normal}`）；dev 报告合并保存值、不再输出 null，`favorites` 与 `foldKeys` 常驻；手机/全局合成块无保存键默认折叠（当前胶囊例外），`expandedBlock` 不再取 `__globals__`；已收藏空 body 渲染「N 本已在「全局世界书」中」并保证提示只出现一次；手机面板 top/maxHeight 只在打开时按 opener 计算一次，键盘/焦点不再重排；角色世界书行 36px、两行 ≤34px。
  - `src/native-filter/dropdown-model.js`（新）— 唯一的块/胶囊模型：已开启的全局世界书 → 已收藏 → 普通分组（未分组最后）；既收藏又挂载只出现一次；空态文案集中在这里。
  - `src/native-filter/foreign-grouper.js` — 重写为「适配层只映射 value/text + 复用同一模型」：标题可折叠、胶囊可切换、搜索态不分组、关闭零残留；`foreignGrouping.parity` 输出四个结构哈希；关闭时 `disabled='off'` 且不碰第三方 DOM。
  - `src/core/settings.js` / `src/panel-settings.js` — `foreignDropdownBar` 默认 `true`，设置项去掉 `disabled`，文案改为「开=同款 / 关=原生」。
  - `styles/10-base-window.css` — 角色行 36px、两行 27px；bare 行不写第二份 padding（缩进只来自 `--wbo-row-indent: 10px`）。
  - `tests/dropdown-248.test.mjs`（新，6 条单测）+ 三个 E2E 文件各加 2/4 条用例。
- 新增/变更用例（先红后绿）：
  - `248 ①: both desktop dropdowns record dropdownLimit and rowGeometry (never null)` — 修前 `cap:null / rowsVisible:0`；修后三键数字齐全、`heightTrail` 每项恰为 `{action,view,target,actual}`。
  - `248 ②: synthetic blocks start collapsed and expandedBlock is never __globals__` — 修前 `expandedBlock=__globals__`；修后 `is-collapsed=true`、两个折叠存储都无键。
  - `248 ③: favorites diagnostics are recorded and an empty body gets a neutral line` — 修前 `favorites=null` 且 body 空；修后六个数字齐全、body 有中性行。
  - `248 ④: the third-party box serializes exactly like the primary global box` — 同一夹具两框的 `pills/heads(collapsed)/empty` 序列化逐字相等，折叠后再次相等；关闭开关后零副作用。
  - `248 ⑤: character worldbook rows keep two lines within 34px and stay 36px tall` — 修前 40px 起跳；修后 `rowH=36`、两行 27px、`scrollHeight ≤ clientHeight+1`。
  - `248 ⑥: keyboard focus/blur never moves the mobile picker panel` — 修前键盘把框翻到上方；修后 `top/maxHeight` 不变、rect 差 ≤1px、`titleLeft ≤14px`。
- 测试：单测 **262/262**（256 + 6）；E2E 三文件 **146/146**（140 + 6）；`agents-contract` **2/2**。
- 未解决 / 需 A 决策：
  - V6 的「rAF 两帧后快照」目前用「写入时即存进 `_diag`、关框不丢」实现，`rowGeometrySource='open-snapshot'` 是常量标记；没有单独的 `_diag.*Snapshot` 命名，A 若要逐字段核对快照时间戳需再补。
  - `foreignGrouping.parity` 目前给的是第三方框侧四哈希；两框逐一相等由 E2E 的序列化对比证明，真机若要同时看到主框哈希需在下一次打开两框时再采一份。
  - 手机 `px=303 < contentH=428`（内容仍需滚）按用户「别再动公式」保持不动。
- 用户能感知到的变化（一句话）：电脑下拉诊断终于有数字、合成块默认收起、已收藏不再空、第二个全局框与主框同款且默认开启、手机两行更紧且输入法不再顶起面板。

---

## 247-height3 · 默认 6/8 行 / 全部严格 N / pxEffective 回读 / 第三方框高（版本 2.35.247）
- H1：`allGroupsExpandLimit auto` 手机 6、桌面 8，设置文案与 `resolved` 同步。
- H2：「全部」无展开 `rowH×N+3`、`mode=n-bars`，禁止 fit；fit 只给 isolated/collapsed；桌面同步。
- H3：`#wbo-mp-list flex:0 0 auto`；写完高度读 `clientHeight` 作为 `pxEffective`，`|px-pxEffective|>2` 记 `clampedByContainer`；`listH/containerH/px` 同源。
- H4：第三方 listbox 插 bar/heads 后设 dropdown `height/min-height/max-height = boxH`，`-options flex:1 1 auto`，rAF 回读 `foreignGrouping.boxH`；M2 断言 bar+首标题完整可见。
- H5：`expanded` 必须 `bookCount≥1`；`cap.state/cap.expanded` 自洽。
- 测试：单测 256/256（254 + clone/247 2 条）；E2E 140/140（137 + H2/H3/H5 三条；M2 加 H4 断言）。
- 版本 2.35.247，只推 dev；报告 `诊断收集/247-height3.md`。

---

## 246-two · 展开态存储 / 第三方 listbox / 容器高 / 胶囊记忆 / 徽章盒模型（版本 2.35.246 / `5cc3ab9`）
### 我是否同意 A 的诊断
**同意。** M1 是 `applyPickerListCap` 读 DOM class 导致重算落在 class 落地前；M2 是 `refreshForeignGrouping` 的 `querySelectorAll(CANDIDATE_ROOT_SELECTOR).filter(isVisible).slice(0,3)` 被触发器子树候选占满，真正 dropdown 进不了 slice；M4 是 px 未纳入容器可用高；M5 是 saved 被当前 optgroup 否决。
- M3 已撤销，未改 `return ''`。

### 改动
- **M1**：展开态改读 `isDropdownGroupCollapsed(gid,{isolated})`；首帧 `bookRows=0` 仍走 expanded，不落回 fit；合成块「已收藏」分支补 `applyPickerListCap`；点击前后清 cap 签名缓存。
- **M2**：语义片段 `-wi-global-selector-dropdown` / `-options` / `-option`；候选按可见行数 ≥3 评分、剔除嵌套候选；插标题 + `.wbo-dd-filter-bar.wbo-foreign-dd-bar`；搜索态移除；只观察 `-options` childList（rAF/幂等）；关闭清理。诊断 `foreignGrouping.candidates/chosen`。
- **M4**：`containerH = innerHeight - listRect.top - 8`，`px ≤ containerH+2`，`mode=fit-host`；`pxEffective/listH/containerH/firstBookRowClass` 入诊断；active 组头最小滚动露出（收起不滚）；`bookRowH=49` 由行高 CSS 压回 36。
- **M5**：`settings.editorPillGroupId` 落盘；有效性只看 orderedSections/customGroups，不看 optgroup；cleanup/filter/关开不重置；重开强制展开并恢复滚动；env 加「下拉记忆」。
- **U1**：星标 20/18、去描边底色；徽章 10px/padding4/max5.5em；最多 2 个文字徽章，其余 `+N`（title）；标题 `flex:1;min-width:0`，actions `max-width:40%`；正常组两行省略、bare 单行。

### 测试
- `246 M1`（已收藏收起→展开 rows>3 / ≥4 行 / 不滚）
- `246 M2`（触发器 3 个可见候选 + 真实 dropdown > search-box + options > 12 行）
- `246 M4`（容器高、active 组头可见、bookRowH ≤36）
- `246 M5`（关开 / optgroup 缺失 / 刷新 / 点全部）
- `246 U1`（手机 20、桌面 18；徽章/星标高度与中心差 ≤1；标题不省略；行高 ≤38）
- 单测 **254/254**；E2E **137/137**（串行；Windows profile EPERM 环境问题）
- §23.5：`qsao 14/6/1/1`、cold `LayoutCount 9 / nodes 468`、sync `5`、a0 live 0
- 报告 `诊断收集/246-two.md`；版本 `2.35.246`，只推 `dev`。

---

## 245-four · 高度=内容适配+N 上限 / 已收藏说明 / 桌面行缩进（版本 2.35.245 / `9ce864a`）
### 我是否同意 A 的诊断
**同意。** ① 桌面 select2 完全没有高度控制，`applyPickerListCap` 只服务 `#wbo-mp-list`；② `30-dropdown-select2.css` 顶层 12px、nested 22px 是两块不齐的直接原因；③ 全局下拉 isolated 已收藏标题没有接 `mountedPinnedTotal` 说明。三点都能在代码/夹具里复现。

### 改动
- **高度**：`applyPickerListCap` 改成 `H=min(CAP,rowH×N,contentH+2)`；`contentH` 逐块相加（组头 + body 内可见行/提示），**不读 scrollHeight**；删除 `--wbo-mp-list-min` 与 235 的 N 行下限；折叠立即缩小且不滚；展开组仍按 §31 公式。
- **桌面**：新增 `applyDesktopResultsFit`，在全局 `syncResults()` 与 editor `decorateGroupItems()` 后调用；同一 H 写 `.select2-results` 与 `.select2-results__options` 的 `max-height`（important），`.select2-dropdown` height auto / max-height none；无 absolute。
- **说明**：`pinnedGlobalsNote()` 统一 mountedPinnedTotal，「全部」与 isolated 已收藏标题共用；空 body 中性提示不重复。
- **缩进**：桌面两块统一 `--wbo-s2-row-indent:12px`，nested `<ul>` padding 归 0；夹具含 optgroup，`rowPadLeft` 相等、`titleLeft` 差 ≤1。
- **诊断**：`限高` 行改 `mode/contentH/boxH/rowH/N/capPx/hostCss`。

### 测试
- 桌面：`desktop isolated globals view shrinks to its collapsed head`、`desktop globals-favorites rows keep the same row padding`、`entering the favorites pill in the global dropdown keeps the mounted-globals note`。
- 手机：`a single-group view fits three rows of content`、`a collapsed-only view fits one row`、`collapsing shrinks the box and never scrolls`；旧的 `never shrinks below N rows` 已删除（§44 取消下限）。
- 门禁：单测 **254/254**；E2E **132/132**；§23.5 `qsao 14/6/1/1`、cold `LayoutCount 9 / nodes 468`、sync `5`、a0 live 0。
- 版本 `2.35.245`，只推 `dev`；报告 `诊断收集/245-fitheigh.md`；契约 `AGENTS §44/§45`。
- 说明：244 的 F1~F4（第三方 div 全局下拉胶囊）仍未做，排在 245 之后。

---

## 244 F5 · 两块行文本按标题 left 对齐（版本 2.35.244 / `c683878`）
- **范围**：只完成 F5；F1~F4（第三方 div 全局下拉胶囊）未动，244 仍为 `to-B / owner=B`。
- **判据**：从“padding 相等”改为“title left 相等”；手机 picker / 快捷面板 / 桌面三个 surface，`|diff| <= 1`。
- **行模板**：
  - `.wbo-mp-row-title` / `.wbo-s2-title` 的 `margin-left` / `padding-left` 归零，左缩进只由 `.wbo-mp-row` 的 `--wbo-row-indent` 提供一次；
  - 模板不再给 `.wbo-mp-row-text` 加 `is-inline-sub`；删除该类的 `display/flex-direction/gap` 覆盖，`.wbo-mp-row-text` 保持 `display:flex; gap:6px`；`.wbo-mp-row-sub.is-inline` 只改副标题；
  - 桌面 `syncRowTitles()` 若发现 `.wbo-s2-title` 不是 `.wbo-s2-main` 第一个元素，移回 `firstElementChild`。
- **只读几何**：`nativeEntries.rowGeometry` 对最后打开的下拉按 globals / favorites / 第一个普通组取第一行：`titleLeft / rowPadLeft / textPadLeft / rowH`。
- **测试**：
  - 手机 picker（原 C3 扩展）`|diff|<=1` + `rowGeometry` 两块 titleLeft 差 ≤1；
  - 桌面 `desktop globals/favorites rows keep the title left edge and title first`；
  - 快捷面板 `quick panel rows use the same title box and left edge as the picker`。
- **门禁**：单测 `254/254`；E2E `128/128`；§23.5 `qsao 14/6/1/1`、cold `LayoutCount 9 / nodes 468`、sync `5`；行高 32/36 与胶囊 class 未改。
- 报告：`诊断收集/244-f5-rowgeom.md`；契约：`AGENTS §43`。

---

## 批次 243-nodedrop · 真机 `$dropdown[0]` 是 `.select2-container`（版本 2.35.243 / `b1d69b8`）
### 我是否同意 A 的根因
**同意。** 真机 `$dropdown[0]` 是 `.select2-container`，内部才是 `.select2-dropdown`；旧 `measureDropdownBar()` 的 `barEl.closest('.select2-dropdown') === dropdownEl` 必然 false，`ensureDropdownBar()` 判 `impossible` 并删条。238~242 全部受此影响，242 的组数据修复不能救。
- 我补的边界：`impossible` 现在只在 `mount.ok === false` 出现；挂载成功但高度被裁只记 `clipped`，不再删条。

### 改动
- `bar-mount.js` 新增 `resolveDropdownNode()`：容器 → 内部 `.select2-dropdown`；`mountBarIntoDropdown()` 支持 `.select2-dropdown > <results wrapper> > .select2-results`，插在 wrapper 前，最终断言 `bar.parentElement === dropdownNode`。
- `native-filter.js` 所有 `$dropdown[0]` 入口（编辑器/全局增强、cleanup、record、audit、徽章同步、ensure）统一走解析；`barOwnsNode = bar.parentElement === dropdownNode`；日志补 `dropdownRawClass` / `dropdownNodeClass` / `barOwnsNode` / `pillLabelsSource`。
- byName 计数：胶囊数字按 `_latestClassification.byName` 的 groupId 聚合，sections 只提供 id/名字/顺序；books 为空不再显示「文风 0」。

### 先红后绿
- 红夹具：把真实 `.select2-dropdown` 包进 `.select2-container`，`inst.$dropdown[0]` 指向容器；旧代码全局条 `parentIsDropdown=false`、编辑器条等待超时。
- 新代码：两条都存活，`pills>=2`、300ms 后仍在、`barOwnsNode=true`、无 `impossible`。

### 门禁 / 指标
- 单测 `254/254`
- 243 单测 `3/3`；克隆/挂载/分组源累计 `20/20`
- E2E 三文件 `126/126`（124 + 2 条容器夹具）
- §23.5：`qsao 14/6/1/1`、cold `LayoutCount 9 / nodes 468`、sync `5`、a0 live 0
- 版本 `2.35.243`，只推 `dev`
- 报告：`诊断收集/243-nodedrop.md`；契约：`AGENTS §42`
- 回滚未触发；232~235 的诊断菜单、克隆接管、视图折叠、已收藏差集、恢复胶囊均保留。

---

## 批次 242-selfcheck · 先自证 groups=0 的根因（版本 2.35.242 / `e3dd892`）
- **第一步（只写测试/日志）**：`tests/clone/242.test.mjs` 复刻「7 个 section + books 为空 + 2 本已挂载 + rows≈141」，并跑 HEAD 240 的 `groupsFromSections()`：
  - `groupsRaw=7`、`groups=0`、`dropped=g-0..g-6`；
  - A 的 S3 五项：orderedSections=7、Σbooks=0、byName=7、distinct groupId=7、groupsRaw/groups/heads=7/0/7。
- **报告原文**：「我独立判断的根因是 `orderedSections[].books` 在该时刻为空/未进桶，`count` 恒 0，`if (count <= 0) return null` 把 7 组全部丢弃；不是 `mountFilter`，也不是已挂载集合/option 集合。」
  - 与 A 的「过滤器把组滤空」方向一致；具体 `mountFilter` 归因不一致，以证据为准。
- **原过滤器源码**：
  ```js
  const count = books.filter((book) => {
      const name = typeof book === 'string' ? book : (book?.name || book?.title || '');
      return !excluded.has(name);
  }).length;
  if (count <= 0) return null;
  ```
  原意是过滤“只含收藏书的组”，但字段名与 classify 的 realName/primaryTitle 不符；books 为空时直接全丢。
- **第二步**：`groupsFromSections` 只保留 `books.length>0`；`groupsRaw` 保留过滤前快照；过滤为空时 bar 用 `groupsRaw`；`bar.hidden` 看 raw/兜底；日志 `groupsRaw/groupsFiltered/filterDropped`；`mountFilter` 删除；插入点未动。
- **回滚**：未触发。232~235 的诊断菜单 clamp、克隆接管/选中同步、视图级折叠、已收藏差集、恢复胶囊均保留；未整文件覆盖。
- **测试**：自证单测 `2/2`；单测 `254/254`；克隆/挂载/分组源累计 `17/17`；E2E `124/124`；审计 `1/1 + 1/1`。
- 报告：`诊断收集/242-selfcheck.md`；契约：`AGENTS §41`。

---

## 批次 240-groupsource · groups=0 但标题有 7 个：分组源与标题同一快照
- 版本 / 提交：`2.35.240` / `1ed2822`（只推了 `dev`）
- 改动文件：
  - `src/native-filter/group-source.js`（新）—— `groupsFromSections()`（排除收藏书、空组不生成胶囊）与 `groupsFromHeads()`（从标题 data 属性反推）。
  - `src/native-filter.js` —— 一次 open 只读 `_latestClassification.orderedSections` 生成 `groupSections`；`readGroups()` 与 `layoutGlobalGroupRows()` 共用；不再从 option/已挂载集合推导；标题补 `data-wbo-group-id/label/count`；groups=0 时 fromHeads 兜底并在标题插入后重建 bar；`barEl.hidden = groups.length < 2`；日志补 `groupsSource` / `barHiddenReason`。
  - `src/native-filter/dropdown-audit.js` —— `groupsSourceMismatch` 原因；`noGroups` 只看 groups/pills/hasGroupsData，不再由 fallback 触发。
  - `tests/clone/240.test.mjs` / `tests/feedback-round.browser.mjs` —— 2 条分组源单测 + 2 条新 E2E；旧“空 option 记录 noGroups”改为 classification 建条。
  - `诊断收集/240-groupsource.md` / `AGENTS.md §40` / `NEXT.md`。
- 新增/变更用例：
  - `mounted globals do not empty the group source` —— 挂载 2 本后 `pills>=2`、`groups>0`、`groupsSource=classification`、reason 无 noGroups/impossible。
  - `group pills and inserted headings share one classification snapshot` —— 标题带 id、bar 可见、`barHiddenReason=''`。
- 测试：单测 `254/254`；分组源 `2/2`，克隆/挂载累计 `13/13`；E2E 三文件 `122/122`；审计测试 `1/1 + 1/1`
- 未解决 / 需要 A 决策：
  - 分组源排除 `pinnedBooks`，收藏单独作为合成胶囊；这样不会生成“只有收藏书”的空分组胶囊。
  - `groupsSourceMismatch` 允许出现，但必须 `fromHeads` 且 bar 可见；正常夹具不应出现。
- 用户能感知到的变化（一句话）：
  - 打开下拉的分组胶囊条不再因为 option 为空而消失，和标题使用同一份分组数据。

---

## 批次 239-barhome · bar 可见但不在下拉里，唯一挂载 API + 单条 + 父链日志
- 版本 / 提交：`2.35.239` / `24cfa8e`（只推了 `dev`）
- 改动文件：
  - `src/native-filter/bar-mount.js`（新）—— `mountBarIntoDropdown()`：只允许 `.select2-results` 直接子节点前插 / `dropdownEl.prepend`；断言父节点；失败 `bar.remove()` 并返回 `impossible`。
  - `src/native-filter.js` —— 唯一挂载入口；`removeOtherGlobalBars()` 保证全页最多 1 条；impossible 清空所有 bar；`_openGlobalDropdownCleanups` 按 dropdownEl 回收；close 移除 bar；`dropdownLog` 增加 `dropdownId`、`barParentChain`。
  - `tests/clone/239.test.mjs` —— 有 results / 无 results / 拒绝挂载时移除 stray，3/3。
  - `tests/feedback-round.browser.mjs` —— 2 条新 E2E；旧 233 用例改为“克隆接管唯一 bar”。
  - `诊断收集/239-barhome.md` / `AGENTS.md §39` / `NEXT.md`。
- 新增/变更用例：
  - `opening the clone leaves exactly one bar and it belongs to the clone dropdown` —— 打开主框再开克隆，`count===1` 且属于克隆；关闭后 count 0。
  - `the dropdown log carries barParentChain and dropdownId` —— 父节点直连、`barH>=24`、`barInDropdown=true`、父链含 `select2-dropdown`，reason 不含 impossible/notInserted。
- 测试：单测 `254/254`；挂载单测 `3/3`、克隆审计 `8/8`（单独）；E2E 三文件 `120/120`；审计测试 `1/1 + 1/1`
- 未解决 / 需要 A 决策：
  - 打开第二条下拉会移除第一条的 bar（按“全页恒 1 条”要求）；旧“两个框同时保留 bar”的用例已改为新语义。
- 用户能感知到的变化（一句话）：
  - 下拉顶部的分组胶囊条只出现在当前打开的那条下拉里，不再飘到别的容器。

---

## 批次 238-fixbar · 胶囊条插错容器/被裁，固定直接子节点 + open 自检
- 版本 / 提交：`2.35.238` / `5970e6f`（只推了 `dev`）
- 改动文件：
  - `src/native-filter.js` —— `ensureDropdownBar()` 固定 bar 为 `.select2-dropdown` 直接子节点（首选 before results，兜底 prepend，失败 `impossible`）；open 自检 `barH/barInDropdown/barVisible`，失败重插一次 `reinserted`；主框/编辑器/克隆共用；`dropdownLog` 增加三个字段；`notInserted` 退役。
  - `src/native-filter/dropdown-audit.js` —— `reinserted` / `impossible` 原因；移除 `notInserted`。
  - `styles/30-dropdown-select2.css` —— `.wbo-global-dd-bar { position:static; flex:0 0 auto; max-height:none; overflow:visible }`；overflow:hidden 的父级由 JS 改 visible。
  - `tests/feedback-round.browser.mjs` / `tests/clone/237.test.mjs` —— 3 条新 E2E，六因单测改为 8/8。
  - `诊断收集/238-胶囊条修复.md` / `AGENTS.md §38` / `NEXT.md`。
- 新增/变更用例：
  - `the primary editor and global bars stay inside their own dropdown` —— editor/global 都 `height>=24`、`pills>=2`、`closest` 正确。
  - `the cloned global bar also has height, pills and ownership`
  - `a reopened dropdown survives an overflow:hidden wrapper and keeps the bar visible`
- 测试：单测 `254/254`；克隆审计单测 `8/8`（单独）；E2E 三文件 `118/118`；审计测试 `1/1 + 1/1`
- 未解决 / 需要 A 决策：
  - `reinserted` 只在 open 快照出现一次（`wboBarReinsertedLogged`），close 不重复；`impossible` 只在最终失败时写。
  - 证据里的 `reason=notInserted` 已从代码与诊断字段移除。
- 用户能感知到的变化（一句话）：
  - 下拉顶部分组胶囊条恢复显示，主框和克隆框都一样。

---

## 批次 237-clone · 零操作采样 / 六因兜底 / 徽章不省略 / 两块左对齐
- 版本 / 提交：`2.35.237` / `db38f38`（只推了 `dev`）
- 改动文件：
  - `src/native-filter.js` —— `_dropdownOpenLog`（20 条）在 open/close 自动采样；`dev` 带 `dropdownLog`，`env` 加一行摘要；`readGroups()` 无组时全量分类兜底；`insertDropdownBar()` 处理 noWrap/notInserted/clipped；`MutationObserver` 处理 rebuiltAfterOpen；`select2` 快照记录 reason。
  - `src/native-filter/dropdown-audit.js` —— 六因纯判定 `classifyDropdownCauses()`。
  - `styles/30-dropdown-select2.css` —— `.wbo-origin-badge` 两行、不省略。
  - `styles/10-base-window.css` —— `--wbo-row-indent:18px`，普通块/bare 块共用。
  - `tests/feedback-round.browser.mjs` / `tests/clone/237.test.mjs` —— 3 条新 E2E + 六因单测 7/7。
  - `诊断收集/克隆下拉-零操作采样-v2.35.237.md` / `AGENTS.md §37` / `NEXT.md`。
- 新增/变更用例：
  - `a clone with no group options keeps the group bar and logs noGroups` —— 空克隆仍 `bar=1/pill≥2`，`reason=noGroups`；env 含「下拉」且 <1 KB，dev `dropdownLog` ≤20。
  - `long origin badges show the whole four-character group name` —— 「文风设定」完整，无 `…`，`scrollWidth <= clientWidth+1`。
  - `globals and favorites rows share the same first-text left edge` —— 两块首行文本 left 差 ≤1px（实测 0）。
- 测试：单测 `254/254`；克隆六因单测 `7/7`（单独）；E2E 三文件 `115/115`；审计测试 `1/1 + 1/1`
- 未解决 / 需要 A 决策：
  - `dropdownLog` 采 open/close 两相；重建只重挂 bar 一次（`structureRebuilt`），避免第三方反复重建时循环。
  - C2 采用两行徽章，4 字组名不换行；更长组名最多 8em 两行，仍不省略。
- 用户能感知到的变化（一句话）：
  - 只需点「诊断 → 上传详细诊断」即可带回下拉采样；克隆框始终有分组条；徽章不截断；两块行文本对齐。

---

## 批次 236-desktop · D0 探针 / 克隆 bar / 合成视图徽章 / 桌面进组展开
- 版本 / 提交：`2.35.236` / `cea5160`（只推了 `dev`）
- 改动文件：
  - `src/native-filter.js` —— 新增 `wboAuditDropdowns()` 与 `data-wbo-dd-instance`；克隆识别兜底（多选 + 世界书名/分类）；`insertDropdownBar()` 按实例 `$dropdown` 插入并回退；桌面 `__pinned__`/`__globals__` 移除分组头并加 `wbo-origin-badge`；编辑器/全局 pill 进入非 ALL 写 `dropdownCollapsedSingle[gid]=false`。
  - `styles/30-dropdown-select2.css` —— `.wbo-origin-badge` 复用 `.wbo-s2-badge` 样式。
  - `tests/feedback-round.browser.mjs` / `tests/native-picker-window.browser.mjs` —— 3 条新 E2E + 2 条既有桌面用例改为新语义。
  - `诊断收集/桌面下拉审计-v2.35.236.md` —— D0 修前/修后证据。
  - `AGENTS.md` / `NEXT.md` —— §36、基线 112。
- 新增/变更用例（先红后绿）：
  - `a third-party global clone outside the known containers gets the same filter bar` —— 修前 `bars:0,pills:0,groupHeads:1,rows:37` / 修后 ✅
  - `desktop 已收藏/全局视图 hide group heads and put the origin on each row` —— 修前 `heads:2,badges:0` / 修后 ✅
  - `1280x860: global Select2 picker entering a group writes the single store and expands it` —— 修前 `aria-expanded=false,singleKeys=[]` / 修后 ✅
- 测试：单测 `254/254`；E2E 三文件 `112/112`；审计测试 `1/1 + 1/1`
- 未解决 / 需要 A 决策：
  - D0 只统计当前打开中的下拉；历史打开过的实例不计入，避免把已关闭的 bar 当成残留。
  - 增强弹层保持自己的折叠手势，不并入 D3（实测并入会打乱它的组头点击，已回退）。
- 用户能感知到的变化（一句话）：
  - 克隆全局框有分组胶囊行；桌面合成视图扁平化并带原分组徽章；桌面进组直接展开。

---

## 批次 235-ux · 进已收藏不展开全局块 / 差集只一处 / 折叠不低于 N 行
- 版本 / 提交：`2.35.235` / `8908c69`（只推了 `dev`）
- 改动文件：
  - `src/native-filter.js` —— `renderGlobalsSectionHtml` 只让 activePillId 强制展开，其它合成块默认 collapsed；新增 `setDropdownGroupCollapsed()`，手机点击按渲染态写；差集提示只保留 head note（带 title），空 body 改中性行；`single` 分支 `px = min(CAP, max(contentH + 2, rowH × N))`，新增 `--wbo-mp-list-min`。
  - `styles/10-base-window.css` —— `#wbo-mp-list` 增加 `min-height: min(var(--wbo-mp-list-min,0px), 480px, 58vh)`。
  - `tests/feedback-round.browser.mjs` —— 新增 3 条 235 用例，更新 pinned-only hint 断言与 group sizing（显式展开 globals）。
  - `AGENTS.md` / `NEXT.md` —— §35、§34、基线 109/109。
- 新增/变更用例（先红后绿）：
  - `entering the favorites pill keeps the globals block folded` —— 修前 globals 未折叠 / 修后 ✅
  - `the pinned hint appears once` —— 修前提示节点 = 2 / 修后 ✅
  - `toggling favorites repeatedly never shrinks the list below N rows` —— 修前折叠后 63px < 5×31 / 修后 ✅
- 测试：单测 `254/254`，E2E 三文件 `109/109`
- 未解决 / 需要 A 决策：
  - 无新增；235 的三条均已闭环。
- 用户能感知到的变化（一句话）：
  - 进「已收藏」只看收藏，其它块保持折叠；差集提示只出现一次；反复折叠/展开后列表至少 5 行。

---

## 批次 234-audit · 只读一致性审计
- 版本 / 提交：`2.35.234` / `c019949`（只推了 `dev`）
- 改动文件：
  - `src/native-filter/diagnostics.js` —— 新增只读 `buildConsistencyAudit()`（四类计数 + 脱敏样本）。
  - `src/native-filter.js` —— 挂 `window.wboAuditConsistency()` 并组装只读快照；不改业务逻辑。
  - `诊断收集/一致性审计-v2.35.234.md` —— 四张表报告。
  - `tests/audit/consistency.test.mjs` / `tests/audit-consistency.browser.mjs` —— 审计专用测试。
- 新增/变更用例（先红后绿）：
  - `consistency audit reports zero conflicts on the fixture` —— 干净夹具四类 = 0 ✅
  - `the audit surfaces a duplicated identity` —— 同一本同时已收藏 + 已全局，第 1 类 ≥1 ✅
- 测试：单测 `254/254`（审计 1/1 单独）；E2E 三文件 `106/106`（审计 E2E 1/1 单独）
- 未解决 / 需要 A 决策：
  - 唯一多重身份是“已收藏 + 已全局”的已知重叠；显示层已按差集处理，未新增修复。是否要把 group 身份从审计样本中剔除，留 A 评估。
  - 页面内无法枚举原生监听；第 4 类用生命周期/观察器/cleanup 代理计数，`listeners: null`，发版前仍需外部 CDP 探针。
- 用户能感知到的变化（一句话）：
  - 只新增一个只读审计入口和报告，不改任何可见行为。

---

## 模板（照这个写）

### 批次 <id> · <一句话标题>
- 版本 / 提交：`2.35.xxx` / `abc1234`（只推了 `dev`）
- 改动文件：
  - `src/xxx.js` —— 做了什么
- 新增/变更用例（先红后绿）：
  - `用例名` —— 修前 <失败表现> / 修后 ✅
- 测试：单测 `254/254`，E2E `xxx/xxx`
- 未解决 / 需要 A 决策：
  - ……
- 用户能感知到的变化（一句话）：
  - ……

---

（暂无历史报告）
