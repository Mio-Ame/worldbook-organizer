### 247-height3：默认 6/8 行 + 「全部」严格 N + pxEffective 回读 + 第三方框高（2026-12-01 · v2.35.247，dev）
- H1：`allGroupsExpandLimit auto` 手机 6 / 桌面 8，文案与 resolved 同步。
- H2：「全部」无展开严格 `rowH×N+3`，fit 只用于单组/收起；展开组必须 bookCount≥1。
- H3：回读 `clientHeight` 为 `pxEffective`，超 2px 记 `clampedByContainer`；`#wbo-mp-list flex:0 0 auto`。
- H4：第三方 listbox 插 bar/heads 后重设 dropdown 高度，`-options flex:1 1 auto`，下一帧回读 boxH。
- H5：cap.state/cap.expanded/limit 统计自洽。
- 验证：单测 256/256；E2E 140/140；§23.5 指标不退化。

### 246-two：展开态存储 + 第三方 listbox + 容器高/滚动 + 胶囊记忆 + 徽章盒模型（2026-12-01 · v2.35.246，dev）
- **M1**：`applyPickerListCap` 判展开只读 `isDropdownGroupCollapsed`；首帧无行仍走 expanded；合成块补 cap；点开/收起清签名缓存。
- **M2**：第三方 `-wi-global-selector-dropdown > search-box + options > option` 按行数评分选候选，插标题 + `.wbo-foreign-dd-bar`；搜索态不分组；只观察 options childList，幂等重插/关闭清理；诊断 candidates/chosen。
- **M4**：高度上限于可见视口/容器，`mode=fit-host` + `pxEffective/listH/containerH/firstBookRowClass`；active 组头最小滚动可见；行高 49 压回 36。
- **M5**：`settings.editorPillGroupId` 落盘；组存在性只看 orderedSections/customGroups，不看 optgroup；cleanup/筛选/关开不重置；重开强制展开 + 恢复滚动；env 一行下拉记忆。
- **U1**：星标 20/18，徽章 10px/4px/5.5em；最多 2 个文字徽章 + `+N`；标题优先 flex；正常组两行省略。
- **验证**：单测 254/254；E2E 137/137；§23.5 指标不退化。

### 245-four：高度=内容适配+N 行上限（AGENTS §44）、已收藏说明、桌面行缩进（2026-12-01 · v2.35.245，dev；已被 246 接管）
- **高度**：手机 `applyPickerListCap` 改 `H=min(CAP,rowH×N,contentH+2)`，contentH 逐块相加、禁用 scrollHeight；删除 235 的 N 行下限；折叠立即缩小且不滚；展开组仍按 §31 例外。桌面新增 `applyDesktopResultsFit`：把同一 H 写到 `.select2-results` / `.select2-results__options`，`.select2-dropdown` height auto，宿主写死也覆盖。
- **说明**：全局下拉 isolated 已收藏标题复用 `pinnedGlobalsNote()`，与「全部」同源 mountedPinnedTotal；空 body 提示不重复。
- **对齐**：桌面两块统一 `--wbo-s2-row-indent`，nested ul padding 归 0；夹具含 optgroup，rowPadLeft 相等 + titleLeft ≤1。
- **验证**：手机 3 行内容 / 折叠头 1 行 / 折叠缩小不滚；桌面折叠头/已收藏说明/行 padding；单测 254/254、E2E 132/132；§23.5 指标不退化。

### 244-F5：两块行文本按标题 left 对齐（2026-12-01 · v2.35.244，dev；仅 F5，F1~F4 未动）
- **根因**：237 只对齐手机 picker 的 padding；`inlineSub` 把 `.wbo-mp-row-text` 改成 flex row，桌面 title 可能不在 `.wbo-s2-main` 第一位；快捷面板/桌面没有几何断言。
- **改法**：title 的 margin/padding 归零，左缩进只由 `.wbo-mp-row` 的 `--wbo-row-indent` 提供一次；`inlineSub` 只作用于 `.wbo-mp-row-sub`；桌面 title 强制 `firstElementChild`；`nativeEntries.rowGeometry` 增加 titleLeft / rowPadLeft / textPadLeft / rowH。
- **验证**：手机 picker / 快捷面板 / 桌面三 surface，`|diff| <= 1`；单测 254/254；E2E 128/128；§23.5 指标不退化；行高 32/36 与胶囊 class 不变。

### 243-nodedrop：真机 `$dropdown[0]` 是 `.select2-container`，解析内部 dropdown（2026-12-01 · v2.35.243，dev）
- **真机证据**：`dropdownId="select2-container …"`、`bars=0 / barInDropdown=false / impossible`；旧 `closest('.select2-dropdown')===dropdownEl` 永远 false，238~242 都会把条删掉。
- **解析**：`resolveDropdownNode()` 统一把 `$dropdown[0]` 解到内部 `.select2-dropdown`；编辑器/全局/cleanup/record/audit/徽章同步全部过它。
- **所有权**：`barOwnsNode = bar.parentElement === dropdownNode`；`impossible` 只在 `mount.ok===false`；被裁只记 `clipped`。
- **挂载**：支持 `.select2-dropdown > results wrapper > .select2-results`，插在 wrapper 之前；仍断言父节点。
- **byName 计数**：胶囊数字优先按 `_latestClassification.byName` 的 groupId 聚合，`pillLabelsSource` 入日志；books 为空不再显示「文风 0」。
- **验证**：红夹具（容器结构）旧代码失败、新代码 300ms 后条仍在；单测 254/254；E2E 126/126；§23.5 指标不退化。报告 `诊断收集/243-nodedrop.md`；契约 `AGENTS §42`。

### 242-selfcheck：先自证 groups=0 的根因（2026-12-01 · v2.35.242，dev）
- **先测试后结论**：7 个 section（books 为空）+ select 里 2 本已挂载书 + rows≈141；HEAD 240 的 `groupsFromSections()` 输出 `groupsRaw=7 / groups=0 / dropped=g-0..g-6`。
- **独立根因**：`orderedSections[].books` 在该时刻为空/未进桶，`count` 恒 0，`if (count <= 0) return null` 把 7 组全丢；不是 `mountFilter`。A 的“过滤器滤空”方向一致，具体归因以证据为准。
- **修复边界**：`readGroups` 只保留 `books.length > 0`；`groupsRaw` 保留过滤前快照，过滤为空时 bar 用 raw；`bar.hidden` 看 raw；日志 `groupsRaw/groupsFiltered/filterDropped`；插入点未动。
- **回滚未触发**：无需取 235 的 bar 函数；232~235 的诊断菜单/克隆接管/视图折叠/已收藏差集/恢复胶囊保留。
- **验证**：自证单测 2/2；单测 254/254；E2E 124/124。报告 `诊断收集/242-selfcheck.md`；契约 `AGENTS §41`。

### 241-nofilter：过滤器把 7 组滤成 0，删到只剩 books.length>0（2026-12-01 · v2.35.241，dev）
- **证据**：v2.35.240 `groups=0 / groupHeads=7 / reason` 含 `mountFilter`；HEAD 240 的 `groupsFromSections` 同夹具输出 0。
- **改法**：`groupsFromSections` 只保留 `books.length>0`，删除 `excludeBooks` / name/title 过滤；`groupsRaw` 保留过滤前快照；过滤为空时 bar 用 raw；日志补 `groupsRaw/groupsFiltered/filterDropped`；`mountFilter` 退役；插入点未动。
- **验证**：单测 254/254；E2E 124/124。报告 `诊断收集/242-selfcheck.md`（241/242 连续证据）。

### 240-groupsource：groups=0 但标题有 7 个，分组源必须与标题同一快照（2026-12-01 · v2.35.240，dev）
- **证据**：v2.35.239 诊断 `bars=0 pills=0 groups=0 groupHeads=7 rows=142 hasGroupsData=true reason="noGroups|impossible"`。不是插入点，是 `readGroups()` 从 option 推导得到 0 组；标题却从分类插入 7 个。
- **唯一源**：一次 open 只读 `_latestClassification.orderedSections` → `orderSectionsForExternalDropdown()` 得到 `groupSections`；`readGroups()` 与标题布局共用这个常量，禁止 option/已挂载/mobileGlobalNames 推导；`groupsFromSections()` 纯投影并排除收藏书，避免空组。
- **fromHeads 兜底**：标题带 `data-wbo-group-id/label/count`；groups=0 且有标题时 `groupsSource=fromHeads`、`groupsSourceMismatch=true`，从标题反推；标题插入后 bar 缺失且标题≥2 个就立即 `renderBar()`。
- **显示**：`barEl.hidden = groups.length < 2`；只有 1 组才隐藏；日志补 `groupsSource`、`barHiddenReason`。
- **验证**：分组源单测 2/2；单测 254/254；E2E 122/122（挂载 2 本不掏空分组源 / 胶囊与标题同一快照）。报告 `诊断收集/240-groupsource.md`；契约 `AGENTS §40`。

### 239-barhome：bar 可见但不在下拉里，唯一挂载 API + 单条 + 父链日志（2026-12-01 · v2.35.239，dev）
- **证据**：v2.35.238 诊断 `dd-2 bars=1 pills=8 barH=34 barVisible=true barInDropdown=false reason=impossible`。条 34px 可见，但父链没有当前 `.select2-dropdown`，被挂到别的容器。
- **唯一挂载 API**：`mountBarIntoDropdown()` 只允许 `.select2-results` 直接子节点前插 / `dropdownEl.prepend`；插完断言 `bar.parentElement===dropdownEl`，仍失败就 `bar.remove()`，不渲染。
- **单条**：挂载成功后移除其他 `.wbo-global-dd-bar`；impossible 时清空全部，宁可 0 条也不飘；`_openGlobalDropdownCleanups` 改为按 dropdownEl 回收，close 时移除 bar。
- **日志**：新增 `dropdownId` 与 `barParentChain`（3 层 `tag#id.class`），配合 `barH/barInDropdown/barVisible`。
- **验证**：挂载单测 3/3（有 results / 无 results / 拒绝时移除 stray）；单测 254/254；E2E 120/120（新增“唯一 bar + clone 接管”“父链+dropdownId”）。报告 `诊断收集/239-barhome.md`；契约 `AGENTS §39`。

### 238-fixbar：胶囊条插错容器/被裁，固定直接子节点 + 每次 open 自检（2026-12-01 · v2.35.238，dev）
- **证据**：v2.35.237 诊断 `instanceId dd-2 isPrimary=true bars=1 pills=8 head=2 groups=7 reason=notInserted clipped=true rows=4`。条建出来了，但不在当前 dropdown，且被 overflow 裁到 0；主框也受影响。
- **改法**：`ensureDropdownBar()` 首选 `dropdownEl.insertBefore(bar, .select2-results)`，兜底 `dropdownEl.prepend(bar)`，再失败 `impossible`；主框/克隆共用。`.wbo-global-dd-bar` 固定 `position:static / flex:0 0 auto / max-height:none / overflow:visible`；dropdown 或直接父级 overflow:hidden 时改 visible。
- **自检**：每次 open 记录 `barH / barInDropdown / barVisible`；不达标当场重插一次，`reason=reinserted`，仍失败 `impossible`；`notInserted` 退役，close 不重复 `reinserted`。
- **验证**：主/编辑 bar、克隆 bar、overflow:hidden 重开三条 E2E；单测 254/254；E2E 118/118；克隆审计单测 8/8。报告 `诊断收集/238-胶囊条修复.md`；契约 `AGENTS §38`。

### 237-clone：零操作采样 / 六因兜底 / 徽章不省略 / 两块左对齐（2026-12-01 · v2.35.237，dev）
- **用户报的**：克隆全局框仍可能只有标题没有胶囊条；有挂载时连标题都没有；普通下拉徽章把四字分组名截成「剧…」；手机「全局世界书」与「★ 已收藏」两块行文本左边缘不齐。用户明确不想开 F12。
- **C0 零操作采样**：`select2:open` / `close` 写 `_dropdownOpenLog`（最近 20 条，结构数字 + `reason`）；`wboBuildDiagnostic('dev')` 自动带 `dropdownLog`，`env` 多一行 `下拉 N个: …` 摘要（<1 KB）。点一次「诊断 → 上传详细诊断」即可，不需要粘代码。
- **C1 六因**：`noGroups` 全量分类兜底；`noWrap` 用 `.select2-results` 自身插入；`notInserted` 断言 bar 属于当前 dropdown 并搬回；`clipped` 高度 <12/被 overflow 裁就移到 dropdown 顶栏；`rebuiltAfterOpen` 用 MutationObserver 只重挂 bar；`mountFilter` 分组条只看分类不看可见行。`reason` 记录命中项；纯判定在 `src/native-filter/dropdown-audit.js`。
- **C2**：`.wbo-origin-badge` 允许两行、`text-overflow:clip`、`max-width:8em`，不再出现「…」；普通 badge 的截断规则不变。
- **C3**：`--wbo-row-indent:18px`，普通块与 bare 块共用同一 `padding-left`；两块首行文本 left 差 0px。
- **验证**：空克隆 C1 / 四字徽章 C2 / 两块左对齐 C3 三条 E2E；克隆六因单测 7/7（单独）；单测 254/254；E2E 三文件 115/115。报告 `诊断收集/克隆下拉-零操作采样-v2.35.237.md`；契约 `AGENTS §37`。

### 236-desktop：D0 下拉探针 / 克隆 bar / 合成视图徽章 / 桌面进组展开（2026-12-01 · v2.35.236，dev）
- **用户报的**：① 第三方克隆全局框仍只有分组标题、没有胶囊行；② 桌面「已收藏」里出现原分组头（文风），还能折叠；③ 桌面 Select2 点进分组后仍是折叠的。
- **D0 探针**：新增 `window.wboAuditDropdowns()`，每个打开中的 Select2 返回 `{dropdownId,bars,pills,groupHeads,rows}`，同时挂进 `wboAuditConsistency().dropdowns`。修前克隆实测 `bars:0,pills:0,groupHeads:1,rows:37`，直接证明“只插标题没建 bar”。
- **根因**：① `isGlobalSelectElement()` 只认 `#world_info` / `id^=world_info` / `#WIMultiSelector`，克隆换 id 且挂容器外就被跳过；bar 插入还依赖 `resultsWrap.parentElement`。② 桌面 pinned 视图只按 pin 过滤，原生分组 LI/组头仍保留，也没有行内 origin 徽章。③ 桌面 pill click 只写 `_activePillGroupId`，没写 `dropdownCollapsedSingle`。
- **改法**：D1 增加“多选 + 选项命中世界书名/分类”的结构兜底，补扫 `select[multiple]`，bar 以该实例 `$dropdown` 为根插入并回退；D2 合成视图把组头从 DOM 移除（离开时还原），每行加 `span.wbo-origin-badge`，样式复用 `.wbo-s2-badge`；D3 编辑器/全局两条 Select2 pill 路径进入非 ALL 胶囊写 `dropdownCollapsedSingle[gid]=false`（手动折叠除外）。
- **用户能感知到的变化**：克隆全局框和主框一样有分组胶囊行；桌面「已收藏/全局世界书」是扁平列表，每行右侧带原分组徽章，没有分组头；桌面点进分组会直接展开。
- **验证**：先红后绿（D1 `bars:0`、D2 `heads:2/badges:0`、D3 `aria-expanded=false/singleKeys=[]`）；单测 254/254；E2E 三文件 112/112。报告 `诊断收集/桌面下拉审计-v2.35.236.md`；契约 `AGENTS §36`。

### 235-UX：进已收藏不展开全局块 / 差集只一处 / 折叠不低于 N 行（2026-12-01 · v2.35.235，dev）
- **用户报的**：① 点进「★ 已收藏」，「全局世界书」块也跟着展开，多出一整段无关内容；② `另有 N 本已在「全局世界书」中` 在标题栏和 body 各出现一次；③ 反复点展开/折叠，列表塌成 3 行（只剩三个标题）。
- **根因**：① 单组视图里非 active 的 globals 块没有 saved key 时按“未折叠”渲染，进入胶囊只写了 activePillId 的 single 键，读侧把 undefined 当展开；② 差集提示同时写进 head note 与 body hint；③ `single` 分支的 `px` 下限只有 `2 × rowH`，且 `max-height` 无法让短内容撑到 N 行。
- **改法**：① 只让 `activePillId` 强制展开，其它合成块默认 `is-collapsed`（用户此前手动展开过的 `single === false` 例外）；点击改用渲染态 `setDropdownGroupCollapsed(gid, !wasCollapsed, { isolated })`，不再从 undefined=false 推错方向。② 差集只在标题栏，带 `title` 全文；body 空时用中性行 `暂无未全局的收藏`。③ `single` 分支 `px = min(CAP, max(contentH + 2, rowH × N))`，并写 `--wbo-mp-list-min` + CSS `min-height`。
- **用户能感知到的变化**：进「已收藏」只展开已收藏，全局块保持折叠；差集提示只出现一次；反复折叠/展开后列表至少 5 行（手机），不会塌成三个标题。
- **验证**：先红后绿（v2.35.234 上分别失败：globals 未折叠、提示节点=2、折叠后 63px < 5×31）；单测 254/254；E2E 三文件 109/109（新增 3 条）。契约写进 `AGENTS.md §35`。

### 只读一致性审计 234-audit（2026-12-01 · v2.35.234，dev）
- **做了什么**：新增 `window.wboAuditConsistency()`（只读），返回四类计数 + 最多 5 条脱敏样本：多重身份 / 双份状态 / 双实例争抢 / 重复注册。
- **报告**：`诊断收集/一致性审计-v2.35.234.md`。干净夹具四类 = 0；唯一被 surface 的是“已收藏 + 已全局”同一本书（v2.35.233 已按显示行去重，不是新的存储冲突）。
- **测试**：`tests/audit/consistency.test.mjs` 1/1；`tests/audit-consistency.browser.mjs` 1/1。两条审计测试单独跑，不改变 254/106 主门禁。
- **不改业务**：本批只加只读探针、报告与测试；三文件 E2E 仍 106/106。

### 视图级折叠 / 合成块展开 / 已收藏差集 / 恢复胶囊 / 克隆 bar（2026-12-01 · v2.35.233，dev）
- **用户报的**：① 单组胶囊里手动折叠「文风」后切回「全部」，「全部」里的「文风」也被折叠；② 进入「全局世界书」「★ 已收藏」仍折叠；③ 已收藏 4 本、3 本已全局时只剩 1 行，折叠后只剩标题；④ 右下角偶现「世界书管理 · 点击恢复」；⑤ 第三方克隆的第二个全局框只有分组标题，没有顶部分组胶囊行。
- **根因**：① 两个视图共用 `dropdownCollapsed`；② 强制展开排除了合成块；③ head 用原始收藏数、空 body 仍渲染、单组高度无 2 行下限；④ `#wbo-restore-pill` 有多条建/删路径；⑤ 全局 bar 的 cleanup 是所有实例共用的，克隆的 mounted 判定和滚动记忆也读了主框。
- **改法**：拆 `dropdownCollapsed` / `dropdownCollapsedSingle`（只读兜底旧数据，不双向同步），所有读写带同一个 `isolated`；进入任何胶囊写 single=false（手动折叠 provenance 也按视图拆）；已收藏计数改为实际渲染行数 + `另有 N 本已在「全局世界书」中`，空 body 换成提示，单组高度至少 2×rowH；`_managerMinimized` + `syncRestorePill()` 单一来源，手机不建，胶囊自检 overlay；`_openGlobalDropdownCleanups` 按 select 回收，克隆 bar 走同一 `enhanceOpenGlobalDropdown`，滚动记忆按实例，mounted 读本框 `option.selected`。
- **用户能感知到的变化**：两个视图的展开状态互不影响；进入任何胶囊都直接看到内容；已收藏折叠后仍有差集提示且列表不塌到一行；管理器关闭后不再残留恢复胶囊（手机从不出现）；第二个全局框与第一个一样有分组胶囊行，点「文风」只筛该框。
- **验证**：单测 254/254；E2E 三文件 106/106（新增 5 条：视图隔离 / 进入全局胶囊展开 / 已收藏差集 / 恢复胶囊 / 克隆 bar 不清主框；并增强克隆框 bar 的 pill 数与点击筛选）。契约写进 `AGENTS.md §33`（§29 加视图拆分注记）。

### 诊断菜单点不开 / 第三方克隆全局框（2026-12-01 · v2.35.232，dev）
- **用户报的**：① main 设置里的「诊断」按钮点了没反应，菜单不弹出；② 第三方优化把全局世界书框变成两个，点**下面那个**时没有分组、直接是原生搜索。
- **根因**：① 菜单用 `bottom = innerHeight - rect.top + 6` 定位，`rect.top=0/负值` 时菜单跑到视口外；按钮自己的 `pointerdown` 先被 outside 关掉、click 又重建，第二次点也关不掉。② 15 处 `getElementById('world_info')` 只拿重复 id 的**第一个**；第二个框没过滤/装饰，也没有选中同步。
- **改法**：① 菜单挂载后量高，优先上方、放不下转下方，最后双轴夹进视口；`openedAt` 150ms 内忽略 outside；按钮自身 pointerdown 不关闭，click 负责 toggle。② 新增 `getGlobalSelectEls()`（含重复 id / `#WIMultiSelector select`，排除排序单选）；`select2:open` 按 `ev.target` 懒过滤 + 装饰 + 打 `data-wbo-global-decorated`；克隆框独立 detached map；document capture `change` 按 value/书名双向同步并派发原生冒泡 `change`；诊断追加 `全局框 / 选择器容器 / 已接管`。
- **用户能感知到的变化**：诊断菜单点开就在按钮上方/视口内，再点关闭；两个全局框都有分组和筛选条，任一边勾选另一边同步；诊断里能直接看到 `全局框=2`。
- **验证**：单测 254/254；E2E 三文件 101/101（新增 3 条：诊断菜单 clamp+toggle / 克隆框懒装饰 / 双框选中同步）；§28–§31 既有用例继续绿。契约写进 `AGENTS.md §32`。

### 展开分组高度与滚动：四态枚举 + 非对称（2026-12-01 · v2.35.230，dev）
- **用户报的**：①「全部」展开某组后仍只有 N 行（5 行），看不到该组书；要求展开后能看到约 7 本。② 第 5 位（最下面）组展开后书在框外，要手动往上滚；要求自动展开可见但框高封顶。
- **根因**：`applyPickerListCap` 的展开分支仍用 `Math.max(capGroups, 6)` 且没算 `barsAbove`；展开/收起滚动没分开，无法在 CAP 截断时把组标题贴顶。
- **改法**：四态枚举：`all` → N 行；`expanded` → `min((barsAbove + 1) × rowH + min(books, 7) × bookRowH + 8, CAP)`；`single` → 内容高；`collapsed` → N 行。滚动非对称：展开且装得下不滚；展开被 CAP 截断只 `scrollContentToItem(..., { align: 'start' })`；收起绝不滚 + `keepLeadingBareSectionVisible`。
- **用户能感知到的变化**：在「全部」展开分组会立刻看到最多 7 本书；最下面的组展开会自动贴顶显示内容；收起时列表不跳、顶部「当前角色/已全局」回来。
- **验证**：单测 254/254；E2E 三文件 98/98（新增 3 条）；§28/§29 既有用例继续绿。契约写进 `AGENTS.md §31`（§28 更新为四态）。

### 单组高度 / 进入分组强制展开 / 胶囊横向记忆（2026-12-01 · v2.35.229，dev）
- **用户报的**：① 点进「文风」普通分组后该组默认折叠（`sections=1 expanded=0 collapsed=1`）；② 「全部」偶发不按 5 行（分组视图 `cap: mode=n-bars groups=2 capPx=163` / `scrollH=244`）；③ 胶囊行右滑后关开面板跳回最左；④ 横向滚动时「全部」胶囊跟着滚走。
- **根因**：`applyPickerListCap` 用分区数判断单组，分组视图里「全局世界书」合成块让它变成 2；进入分组读取了被「全部」默认折叠写过的键；移动 picker 的 `renderPills()` 重建 `innerHTML` 没写/读横向位置，且编辑器/全局共用一份；`.wbo-mp-popover .wbo-pill:first-child` 把 sticky 重置成 static。
- **改法**：`applyPickerListCap(listEl, { isolated })`，单组只看 activePillId；单组 `min(contentH + 2, 58vh)`，全部严格 `rowH × N + 3`；进入普通分组强制 `dropdownCollapsed[gid] = false` 并保存（手动折叠仍保存，关闭再开保持）；「全部」超限默认折叠不落盘；胶囊横向记忆按选择器独立（150ms 去抖 + rAF 恢复 + 宽度夹取）；「全部」胶囊 sticky（z-index 3 / 不透明背景 / 轻阴影）。
- **用户能感知到的变化**：点进任意普通分组立刻看到内容；分组视图不再被 5 行截断；胶囊行关开保持横向位置，且「全部」始终钉在最左。
- **验证**：单测 254/254；E2E 三文件 95/95（新增 4 条：进入分组展开 / 分组按内容给高 / 胶囊横向记忆 / 「全部」sticky）；§28、§29 既有用例继续绿。契约写进 `AGENTS.md §30`。

### 折叠契约：四个视图共用一个 dropdownCollapsed（2026-12-01 · v2.35.228，dev）
- **用户报的**：手机世界书选择器的「全局世界书 / ★ 已收藏 / 普通分组」标题只在「全部」胶囊里点得开；切到「剧情 / 全局 / 已收藏」后点了没反应，或点完只剩一行（「已收藏」最明显，因为她的收藏恰好就是那两本已全局的书）。
- **根因**：同一状态两套存储（`settings.dropdownCollapsed` + `_isolatedFoldOverride`）、两套 `has()` 语义；渲染在别的分组里读"展开集合"，点击写"折叠集合"，任一次点击只改到一半。
- **改法**：只保留 `settings.dropdownCollapsed`；`_isolatedFoldOverride` / `_dropdownMemory.isolatedFold` / `globalsInGroupView` 特例整条删除；`isDropdownGroupCollapsed(gid)` / `toggleDropdownGroupCollapsed(gid)` 单参，渲染与点击同函数同键。契约写进 `AGENTS.md §29`。
- **用户能感知到的变化**：在任何胶囊里点分组标题都能开合，切胶囊后保持你刚才的折叠选择；「已收藏」不再"点完只剩一行"。
- **验证**：单测 254/254；E2E 三文件 91/91（新增 4 条：全部 / 剧情 / 全局 / 已收藏，各点两次）。`applyPickerListCap` 未动（§28）。

### 本轮性能优化收官（2026-11-30 · v2.35.214，dev）
- **这一轮做了什么**（详细逐条见 `docs/architecture/本轮优化总账.md`）：
  1. 每行重复扫宿主选项 → 一次渲染只取一份快照（§17）：打开一次选择器的 `<option>` 扫描 **136/128 → 14/6**；
  2. 主管理器一次性建 4461 个节点 → 两段式渲染 + 一次补齐（§18）：首屏 **4461 → 468**，热开 **11.1 → 6.3 ms**；
  3. 停用后仍留监听/观察器（§21）：我们的 document 8 + window 5 + 观察器 1 → **0/0/0**；
  4. 胶囊 `ResizeObserver` 自激、两个选择器用 `window` 全局互相打断（§19 / §26）→ RO 回声布局读 **9 → 0**，改为每实例闭包状态；
  5. 第三方增强脚本被反复全子树扫描（§25）→ 只处理本次新增节点 + 每容器 250 ms 缓存；
  6. 面包屑无条件写 localStorage（§22）→ 默认只进内存，**关闭态 0 次读写**。
- **当前门禁（§23.5，全部实测）**：`qsao ≤ 20`（实测 14）；同步段 `LayoutCount ≤ 6`（实测 **5**）；冷开 `LayoutCount ≤ 11`（实测 **9**）、`RecalcStyleCount ≤ 16`（实测 **15**）、首屏节点 `≤ 600`（实测 468）；停用后监听/观察器 **0**。
- **测试基线**：单测 **251/251**、E2E 三文件 **86/86**（`AGENTS.md §9`）。
- **明确了但没动的**：首屏 30~40 ms 是浏览器一次性样式热身（第二次 5~8 ms），按用户裁决不再当优化目标；样式表分层（233.5 KB / 16 请求）保持现状，要动必须先问用户（§12 / §23.5）。
- **还欠**：`main` 的发布由用户拍板并按 §15 清单执行；真机手感需要用户自己点一遍（开管理器 → 开下拉 → 切分组 → 关插件 → 重开）。
- **探针留在 `诊断收集/`（已 gitignore，别删）**：`dbg-skeleton.mjs`（逐次布局读 trace）、`bench-delta.mjs`、`bench-picker.mjs`、`bench-manager.mjs`、`a0-probe.mjs`。

### 诊断球取消长按；「残留」探针扩大（2026-11-30 · v2.35.168 追加，dev）
- **用户明确要求**：dev 电脑端的诊断球**不要长按/短按/按时长区分**，他记不住按多久。现在球只有一个交互：点一下 → 三项菜单（上传详细 / 下载详细 / 复制精炼）。长按常量与"长按 0.6/1.5 秒"的工具提示全部删除，E2E 断言改为「aria-label 含『诊断菜单』且不含『长按』」。
- **「残留」探针扩大**：除了下拉/移动选择器/编辑器镜像，现在还扫 `.wbo-pop-sections`、`[data-wbo-enhanced-world]`、`[data-wbo-foreign-head]`、`#wbo-quick-hub-panel`、`#wbo-quick-hub-ball`、`#wbo-diag-ball-menu`、`#wbo-diag-ball`，并在条目后追加 `!inline`（`position:static`，即被内联进文档流）。「详细诊断」也带上了 `strays` 字段。
- **未解决**：用户真机（ST 1.19 / Edge / 207 本）面板里"按分组列出的已挂载书"那块仍在。**试过一个精准改法并回滚**：没有 select2 时不写 `分组名 (N)` 的 optgroup —— 但单测有 7 条依赖 optgroup 结构（移动选择器/标题渲染），直接改会让分组能力整体失效，故回退，等"残留"那行报出真实节点再动。
- **真机报告里的其它线索**（尚未处理，单独排期）：`nativeEntries.rows=0` 而 `pager.pageSize=10 / pages=16`，说明 ST 1.19 的条目行探测完全没命中；`enhancedScript.active=false` 但 `compatDropdownScript=true`，两个判定口径互相矛盾。

### 诊断新增「残留」探针：分组清单挤进世界书面板时直接报出 class 链（2026-11-30 · v2.35.168 追加）
- **用户报的现象**：全局世界书面板本体里多出一块"按分组列出的已挂载书"（`未分组 (1)` / `User 人设 (2)` 这种带数量的分组头 + 可点的行），退出下拉也不消失，挤占界面。
- **为什么需要探针**：能产生这种块的代码只有三处（原生 `<select multiple>` 的 optgroup 标签 `分组名 (N)`、我们注入的下拉分组头、编辑器镜像块），光看截图无法区分是哪一处残留。
- **现在**：`src/native-filter/diagnostics.js` 新增只读 `collectStrayWboNodes()`，扫 `#WorldInfo` 里是否出现本该只在下拉里的节点（`.select2-dropdown` / `.select2-container--open` / `.wbo-mp-sec` / `.wbo-gs-*` / `#wbo-mobile-picker-overlay` …），并报出**节点的 class 链**；同时检查 `#world_info` / `#world_editor_select` 是否丢了 `select2-hidden-accessible`（原生多选被暴露 ⇒ 分组 optgroup 会内联显示）。
- **出口**：`env`（精炼）与 `check`（自检）各多一行 `残留 …`，正常态是 `残留 无`。
- **验证（真 Edge/CDP）**：正常态 `残留 无`；往 `#WorldInfo` 塞一块 `.wbo-mp-sec` → `残留 .wbo-mp-sec@body>div#WorldInfo.>div.wbo-mp-sec`；把 `#world_info` 的 `select2-hidden-accessible` 去掉 → `select-visible:world_info:1opt/0grp`；`runtimeError=0`。
- 顺着这条线，`env` 的「动作」行在 main 上也升级成手势摘要版（原来读 `nativeActions`，通常为空）。

### 诊断格式收敛为三种：上传 / 详细 / 精炼（2026-11-30 · v2.35.168 追加，dev + main）
- **用户指出的问题**：当时实际有 4 种格式、2 个入口 —— 设置菜单是「上传 / 下载详细 / 复制精简(4 KB)」，dev 球菜单是「上传 / 复制精简 / **自检**」，另有一个**没有任何入口**的「简要 short」。互相重叠，且把"我自己的判断"当成一种格式给用户选。
- **现在（用户定稿）**：两个入口都只有三项 —— **上传详细诊断 / 下载详细诊断 / 复制精炼诊断**。
  - 精炼 = 新 `wboBuildDiagnostic('env')`：环境(宿主/ST/浏览器/系统/视口/指针) + 能力(color-mix/:has/content-visibility) + **接管判定一行** + 计数 + **最近两次按压的手势摘要**（`down>up>click|mv0`，点击丢失就写 `miss=no-click`）+ 最后一条报错。实测 **265 B / 6 行**。
  - 详细 = `dev`（全量，真机约 200 KB），上传与下载走同一份，不在手机上降级。
  - `compact`（4 KB 结构化快照）**降级为内部格式**：不上菜单、模式保留（控制台与单测可用）；`check` 只留 API；`short` 退化为未知 mode 的兜底文本。
- **为什么精炼里要留手势摘要**（用户选「保险版」）：只报设备信息的话，"点了没反应"就只剩 200 KB 的详细报告一条路，而手机恰恰最容易在那一步失败；两次手势摘要把它压到 265 B 里，仍然能看出 `down>up` 但 `NO-CLICK`、或 `<select>` 抖动（`selectsMoved`）。
- **顺带**：dev 球的菜单补上了「下载详细诊断」（以前只有上传），`自检` 从菜单下架。
- **验证**：真 Edge/CDP —— 两个菜单都断言为 `[upload, dev, env]` / `[upload, download, env]`；`env` 文本 `WBO 精炼` 开头、6 行、265 B、含「接管 」「动作 」；真按一次条目区后 `动作 down>up>click|mv0`。单测 250/250；E2E 80/80。

### 诊断新增「第三方渲染接管检测」：不用再问用户那两个开关（2026-11-30 · v2.35.168 追加，dev + main）
- **为什么**：以前排查「全局下拉不显示分组」要靠问用户三句话（世界书新布局开没开 / 原版世界书优化开没开 / 手机还是桌面）。用户不该被当诊断仪器。
- **做法（看效果，不看它的开关）**：`src/native-filter/diagnostics.js` 新增 `collectRenderTakeoverDiagnostics()` / `readRenderTakeover()` / `describeRenderTakeover()`：
  - `entryList`：条目行上有 `data-v-*` / `__vueParentComponent` / `__vnode` → `vue`（新布局=开）；有 `uid` 属性 → `native`（新布局=关）。
  - `select2`：已有 `.select2-container` → `ready`；有下拉但没有 → `deferred`（原版世界书优化的延迟初始化）。
  - `offscreen`：行数 / 不可见行数 / `content-visibility:auto` 的行数（原版世界书优化的离屏跳过）。
  - `pointer` + 报告自带的 `viewport`：回答「手机专属还是桌面也有」——**一份报告只代表一台设备**，要对比就得在另一类设备再点一次自检。
  - `extensionNamespaces`：`extension_settings` 的键**只出脱敏哈希**（`hashDiagLabel`），不写第三方名字（AGENTS §8）。
- **出口**：`check` 自检多一行 `接管 条目列表=… 原优化=… Select2=… 离屏=… 指针=… 命名空间=… 视口=…`；`compact`（手机可导出）多一个 `takeover` 字段，内容就是这一行。每次按压顺手采样（500ms 节流），报告在下拉关掉之后生成也不会丢数据。
- **验证（真 Edge/CDP，注入行）**：两行带 `uid` → `entryList=native`（新布局=关）；给其中一行加 `data-v-abc123` → `entryList=vue`（新布局=开）；一行 `content-visibility:auto` → `原优化=开(cvis 1/4)`；`check` 有该行、`compact` 有该字段、`runtimeError=0`。
- **顺手清掉一处历史悬空注释**：`diagnostics.js` 末尾从 v2.35.143 起就挂着一个没有函数体的 JSDoc（旧的 `collectDropdownDomCounts` 被截断），没人引用；已用新代码替换。
- **测试**：单测 250/250；E2E 80/80（65 基线 + `feedback-round` 15）。

### 角色书显隐：小人图标与「排除」彻底同源（2026-11-30 · v2.35.168 追加，dev）
- **现象（用户报的）**：在「排除」里把「角色世界书」设成显示之后，普通下拉框旁边的小人图标**仍然是划掉的那个**。
- **根因**：`showCharBooks`（面板/图标用的显隐标志）与两个排除列表（`globalHiddenGroupIds` / `editorHiddenGroupIds`，原生下拉框真的按它过滤）是**两套互不同步的状态**。排除 UI 只写了「一排除就顺手把 `showCharBooks=false`」这半边，从来不做反向恢复；而图标只读 `showCharBooks` —— 所以只要在排除里放开过，图标就永远停在划掉态。
- **改法（单一口径）**：`src/core/settings.js` 新增 `isCharBooksExcluded()` / `syncCharBooksVisibilityFromExclusions()` / `setCharBooksExcluded()`，`showCharBooks` 变成**派生值**。七个入口全部改走它们：排除胶囊、排除预设（全部显示/反选/仅排除角色书…）、每组的可见性复选、设置里的「默认隐藏角色书」、管理器「显示角色书」、`/wbo show|hide|toggle`、以及小人本体。
- **「角色世界书」按总开关处理**：在任一排除面板里改它，两个下拉的排除列表**一起同步**，不留下「全局框显示、编辑框还排除」的半开状态 —— 否则那只图标无论怎么画都会和其中一个下拉框矛盾。
- **验证（真 Edge + CDP，五步）**：默认 `fa-user-slash` → 排除里放开 → `fa-user` + `is-active` + `aria-pressed=true`，两个列表都清空 → 重新排除 → 回到划掉 → 两个 scope 都点「全部显示」→ 人形 → 点小人本体 → 划掉且两个列表都加回 `__char__`；`runtimeError` 为 0。
- **测试**：单测 250/250；E2E 80/80（`native-editor-titles` + `native-picker-window` 65 条基线 + `feedback-round` 15 条排除界面用例）。

### 审计修复：条目分组懒加载 / 快捷区真删 / 悬浮球开关 / 自激布局 / 启动耗时（2026-11-30 · v2.35.168 追加，dev）
- **条目分组改成懒加载**：新增 `src/entry-groups/loader.js`（只声明函数、零副作用）；`index.js`、`panel-settings.js`、`panel-manager.js`、`native-filter.js` 四处静态引用全部改成"已加载就读、要开才 `import()`"。默认关闭时整条子图（约 3 万行）不再被求值，`performance` 里也不再出现 `entry-groups/*`。
  - 关闭路径必须走 `gate.sync()`，**不能**用 `gate.dispose()`：dispose 不广播 `wbo:entry-grouping-state-changed`，已经渲染出来的「条目分组」按钮不会被立刻摘掉（这条是 `entry-group-feature-gate` E2E 抓到的真回归；dispose 只留给 `onDisable`）。
  - 顺手修掉 `native-view.js` 的尺寸自激：ResizeObserver 回调改成"只排一帧"，写 CSS 变量前先比旧值，删掉盯 `list` 的 `style` 属性观察器，并用 `requestAnimationFrame` 缺失时直接同步跑兜住老环境。
- **顶部快捷区真正拆除**：`nativeQuickActionsMode === 'off'` 与 `showNativeCharToggleBtn === false` 以前只是 `hidden = true`，现在直接 `remove()`；盒子按"当前模式需要哪几颗按钮"重建（签名不同才重建），不再先塞 4 颗再隐藏。魔法棒菜单入口不受影响（它就是本插件唯一的常驻入口）。
- **悬浮球有开关了**：设置 →「外观与入口」→「悬浮球」两个复选（`showDiagBall` / `showQuickHubBall`），改完立刻 `syncOptionalFloatingBalls()`，不用重载；`DEFAULT_SETTINGS` 里补上这两个键（诊断球缺省开、快速开关球缺省关）。
- **诊断球回收修复**：`_cleanup` 引用的 3 个从未声明的长按遗留标识符（第一个就抛 `ReferenceError`，被 `catch` 吞掉 → 球与 body 观察器永远留着）已删；菜单的 document 级「点外面关闭」监听改成与节点成对回收（以前每开一次菜单泄漏一个监听）。
- **球相关 UI 不能写死在设置模板里**（用户 2026-11-30 追问后补）：设置模板里原来直接排了「悬浮球（可选）」两个勾。两个球只在 `dev` 有实现、`main` 是删干净的，就这么合并的话发布版会多出两个"开不出来的球"的勾。现在改成 `mountFloatingBallSettingsCard()`：先 `import()` 探测球模块，失败就**一个节点都不建**（不是 hidden），成功才插卡片。真浏览器验过：dev 卡片在、初始 `诊断球=true / 快速开关球=false`；模块不存在时 import reject → 不建卡片。
- **真机量启动代价**：自检新增一行 `启动 boot=…ms ready=…ms 差=…ms 样式表=N`（`noteStartupMark` / `readStartupMarks`），用来在手机上读"静态图 + 样式表"的真实成本。
- **未修但已写明原因**：`style.css` 的 `@import` **不能删**。删空、只靠 JS 注入 8 颗带 `?v=` 的 link 后，`native-picker-window` 的「enhanced editor includes the newly active character…」立刻变红——增强下拉在样式到齐前打开会算错行。已在 `style.css` 头注释写明约束与代价（~220 KB CSS 抓两次），防止下次又被当"重复劳动"优化掉。
- **测试**：单测 250/250；E2E `native-editor-titles` + `native-picker-window` 65/65；`entry-group-feature-gate` 14/14（桌面 + 手机各一条开关用例）；`entry-groups.test.mjs` 72/72。

### 悬浮球：被第三方收纳脚本接管后彻底让位（2026-11-30 · v2.35.168 追加，dev）
- **原来的约定不够**：AGENTS §11 只写了"对端用 `display:none !important` 藏球，我们只写非 important 值，所以让位成立"。两处漏了：① 我们写的是**内联**样式，内联非 important **依然压过**对端写在样式表里的规则；② 对端"把球**搬进**自己容器"这条主路径**根本不经过 `display`**，所以只防"藏"没用。
- **改法**：两个球各加一份 `isAdoptedByCollector(ball, doc)`（`src/quick-hub-ball.js`、`src/dev-diag-ball.js`），判据**只看结构**：① 球已不在 `document.body` 下（`parentElement !== doc.body`）；② 球上出现任意 `data-*ignore` 标记（`/^data-[\w-]*ignore$/i`）。命中即 `return`，**不写 `display`、不写位置**；调用点在两个 `syncVisibility` 的 rAF 首行。
- **验证（真浏览器 Edge/CDP，7 个场景）**：基线 `flex` / 我们自己的弹窗打开 `none` / 关闭 `flex` / 被搬进容器后保持 `none`（我们不再写回）/ 搬回 `body` 恢复 `flex` / 仅打 `data-*-ignore` 时保持 `none` / 清掉标记后的下一次 DOM 变动恢复 `flex`；`runtimeError` 为 0。
- **脱敏**：对端类名与前缀一律不写进源码、本文与报告，判据只用结构（AGENTS §8）。
- **顺带修断链**：上一版把第三方名字从本文洗掉了，但报告文件仍用旧名，链接因此指向不存在的路径；现已把文件改名为本文引用的脱敏文件名（`git mv`，内容未删、未改写）。
- **测试**：单测 250/250、E2E 65/65。

### 新增「第三方脚本第三方世界书优化脚本」适配与诊断报告（2026-11-30 · v2.35.168）
- `docs/architecture/第三方脚本-第三方世界书优化脚本-适配与诊断报告.md`：把上游 README（v1.2.0）里与我们重叠的部分读完并整理成可执行文档。
  - 它碰的面：`原版世界书优化`（延迟 Select2、离屏 content-visibility）、`世界书新布局`（**Vue 接管世界书条目列表**）、头像懒加载、预设/正则 Vue 管理器、CodeMirror 编辑器、以及它自带的楼层管理器悬浮球（默认关）。
  - 四个冲突假设（H1 选择器命不中 / H2 Vue 重渲染清掉我们的标题 / H3 Select2 延迟初始化走了错路径 / H4 content-visibility 让可见性判断失真），每个都配了"用哪一份诊断字段验证"。
  - 六条红线（不进它的 Vue 子树增删、不新开观察器、一切注入可逆、不猜内部实现、不动它的开关、诊断不带书名）+ 决策表 + 从便宜到贵的四步顺序 + 回归验证点。
- 无功能改动。
### 下载详细诊断 = 与上传同一份完整报告（2026-11-30 · v2.35.167）
- **修掉一处不一致**：`downloadDetailedDiagnostics` 原来在**手机（≤680px）会降级成 `compact`**，导致"下载"看到的字段比"上传"少（上传一直用 `dev`）。现在两条路都用 `wboBuildDiagnostic('dev')`，字段完全一致。
- 落盘失败（部分手机 WebView）才回退：先试复制精简版，再退回控制台打印，并明确提示。
- **测试**：单测 250/250、E2E 65/65。
### 交接说明刷新到 v2.35.166 + 新增「零加载与卡顿」审计提示词（2026-11-30）
- `docs/architecture/交接说明-v2.35.165.md`：两分支 HEAD、上传/隐私边界、第三方下拉适配现状、27 条真实进度、已知问题、已删功能如何接回、踩坑清单。
- `docs/architecture/审计提示词-零加载与卡顿.md`：给另一个 agent 的专项审计提示词（零加载 8 条判定 + 卡顿 8 类写法 + grep 清单 + 输出格式），并点名三个疑点（`index.js` 静态 import 条目分组、`entry-groups/*` 的观察器、`STYLE_SHEETS` 是否全量注入）。
- 无功能改动。
### 上传诊断对话框重做：两个整块可点的大按钮 + 缩略标签 + 可移除（2026-11-30 · v2.35.165）
- **问题**：上一版把「截图 / 录屏」做成了 `<label>` 包 `input[type=file]`，只有点中文字才触发，用户根本不知道哪里能点。
- **现在**：
  - 「添加截图」（图片图标）与「添加录屏」（摄像机图标）是**两个整块按钮**，虚线边框、48px 高、图标+主文案+副文案，**点按钮任意位置**都会弹出系统文件选择器（隐藏的 `input` 只负责收文件）；
  - 选完在下方显示**标签**：`图片图标 + 文件名 ✕`、`视频图标 + 文件名 + 大小 ✕`，点 ✕ 即可移除；
  - 截图最多 3 张（超出自动截断），录屏 1 个且 ≤16 MB；描述框仍为选填。
- **测试**：单测 250/250、E2E 64/65（一条 5 秒等待超时属既有 flake，单跑通过）。
### 条目搜索懒渲染落地 + 录屏上限的现实边界（2026-11-30 · v2.35.164）
- **条目搜索懒渲染（真正落地并提交）**：分页状态只存数据，`buildCard()` 只为**当前页**造 DOM；翻页时按需重建当页，不再预先创建上千张卡片。前两次改动分别因为插错作用域和文件截断而没进库，这次已核对 `buildCard` 作用域在 entry-search 内并跑过基线。
- **录屏上限的真相**：Cloudflare **R2 未在本账号开通**（API 报 `10042 please enable R2`），媒体只能走 KV，而 KV 单值上限 25 MiB → base64 膨胀后视频天花板约 **16 MB**（实测 22 MB 载荷可上传成功）。已把客户端限制设为 16 MB 并在界面写明"建议 30 秒内"。
- **想放宽到 100 MB+ 的唯一路径**：在 Cloudflare 面板开通 R2（**只能用户本人点**）→ 我执行 `wrangler r2 bucket create wbo-media` 并加 `[[r2_buckets]] binding="MEDIA"`，worker 把 `video.data` 解码后 `env.MEDIA.put()`，KV 只存 key；客户端上限可提到 100 MB。
- **测试**：单测 250/250、E2E 65/65。
### 上传诊断支持「描述 + 截图 + 录屏」，三样都可选；条目搜索改懒渲染（2026-11-30 · v2.35.163）
- **上传弹窗**：设置 → 诊断 → 上传详细诊断 → 现象描述（选填，≤4000 字）、截图（选填，最多 3 张，本地缩到 1280px/JPEG 0.72）、录屏（选填，1 个，≤10 MB）。三样都不填也能只传诊断本体。
- **接收端**：Cloudflare Worker 体积上限从 512 KB → **24 MB**（KV 单值上限 25 MB），实测 10 MB 视频载荷返回 200。
- **菜单收敛为三项**：上传详细诊断 / 下载详细诊断 / 复制精简诊断（去掉"简要诊断"与"推荐"字样；隐私说明只在确认框里出现一次）。
- **条目搜索改懒渲染**：分页状态只存数据（`allBooks`），只有当前页通过 `buildCard()` 造 DOM；翻页不再搬动已建好的卡片。
- **测试**：单测 250/250、E2E 65/65（菜单断言更新为 `upload,dev,compact`）。
### 第三方世界书下拉（第三方世界书优化）适配：诊断补齐到手机可导出（2026-11-30 · v2.35.162，dev）
- **自测结论（先说清楚）**：现有适配是**盲适配**——按结构找 `-wi-global-*` 容器，识别"文字等于某本书名"的行，插入分组小标题；**没有**在真实的安卓 + 那套世界书优化下验证过，所以不敢说"已解决"。
- **诊断补齐**（关键）：精简诊断（手机可导出）的 `native` 里现在包含：
  - `foreignGrouping`：`{roots, rows, matched, heads, reason}` —— 直接回答"有没有找到第三方下拉、认出几行、插了几个标题、为什么没插"；
  - `foreignWorldbook`：第三方容器的结构快照（标签/类名/行数/行长，**不含书名**）；
  - `caps`：`color-mix` / `:has()` / `content-visibility` 支持情况（老 WebView 会让标题"有但看不见"）；
  - `jsErrors`：页面级报错环形缓冲。
- **如何判读**（下次那位用户给一份精简诊断就看得出）：
  - `reason=no-root` → 没找到他们的容器（说明类名与我们猜的不同，需要新前缀）；
  - `reason=no-heads` + `matched<3` → 找到了容器但行文字匹配不上（书名带角标/计数）；
  - `reason=no-heads` + `matched>=3` + `groups<2` → 命中行都在同一分组，正常无需插标题；
  - `reason=grouped` → 已插标题，问题在别处（样式/层级）。
- **仍未做**：把我们自己的**胶囊分组切换**塞进第三方下拉（现在只插小标题）；这一步要等上面的诊断确认容器结构后再做。
- **测试**：单测 250/250、E2E 65/65。
- **状态**：只提交在 `dev`。
### 删除「去角色聊天」+ 上传改点击并加隐私确认 + 诊断球不再长按（2026-11-30 · v2.35.161，dev）
- **删除功能**：按用户要求移除「去角色聊天」——书行上的对话气泡按钮、`openBookChatChooser`、对应 case 全部删除。宿主层的 `fetchCharacterChats` / `fetchChatSnippet` / `openCharacterChatFile` / `_lastChatFetch` **保留**（无副作用），想再引入时按交接文档里的三步接回去即可。
- **上传改成"点击 + 确认"**：设置 → 诊断菜单新增第一项「上传详细诊断」（不再是长按）。点击后先弹 `confirm`，写明：**只含使用环境与脱敏操作日志，不含世界书正文/条目/角色名/人设/聊天记录**；确认后才上传，成功后提示单号，失败自动退回本地下载。
- **诊断球不再用长按**：点击弹出三项菜单（上传详细诊断 / 复制精简诊断 / 自检），长按手势代码已删除。
- **上传实现抽成模块** `src/diag-upload.js`（默认端点 + 令牌 + 隐私文本 + `uploadDiagnostic()`），设置面板与诊断球共用；这样即使 main 上移除诊断球，上传功能照旧可用。
- **测试**：单测 250/250、E2E 65/65（诊断菜单断言更新为 `upload,dev,compact,short`；诊断球用例改为"点击 → 菜单 → 上传"）。
- **状态**：只提交在 `dev`。
### 去掉「去角色聊天」弹窗左下角的版本号 + 每档默认展开摘要（2026-11-30 · v2.35.160，dev）
- **按你的要求删掉了版本号**：那个 `vX.Y.Z` 是我自作主张加的（想方便判断是不是旧包），不该出现在界面里。已从「去角色聊天」页脚移除，页脚只剩「取消」。
- **每一档都默认展开摘要**（不再需要点某一档才看信息）：
  - 打开就先把每一档标成「读取中…」，然后按队列并发 3 逐档补最后一条消息，边到边填；
  - 摘要两行显示，失败显示「（没有可预览的最后一句）」；
  - 点行仍然只是**选中**（描边 + 详情卡），只有点「打开这个聊天档」才真正打开。
- **摘要之前全空的真因**：`/api/chats/get` 的 `ch_name` 必须是**角色名**，我错传成了档名前缀。已改为 `ch_name = 角色名`、`file_name = 档名`、`avatar_url = 头像文件名`。
- **测试**：单测 250/250、E2E 65/65。
- **状态**：只提交在 `dev`。
### 去角色聊天：点行只选中、必须点「打开这个聊天档」才跳；聊天档双接口并记录返回（2026-11-30 · v2.35.159，dev）
- **两个现象的真因**：
  1. **一点就跳**：列表为空时只剩「打开最近聊天」一个按钮，而之前整行本身就是打开按钮。现在**点行只选中**（描边高亮 + 下方详情卡：档名/时间条数/摘要），只有再点 **「打开这个聊天档」** 才真正打开；连点有 400ms 互斥。
  2. **档=0、什么信息都没有**：`/api/characters/chats` 在你的宿主上返回结构不是纯数组（或直接失败）。现在按顺序尝试 **`/api/characters/chats` → `/api/chats/search`**，并兼容 数组 / {chats} / {chatList} / {data} / {items}；每次尝试的 **URL、状态码、响应长度**都记录下来。
- **诊断（范围，不是界面）**：自检新增 `聊天 HTTP=<状态> len=<长度> tried=<url:status:len,...>`；0 档时弹窗里也会直接显示这些返回值。面包屑行加了 `raw=<字符数>` 并兼容旧格式（之前"有键却显示（无）"就是格式不匹配）。
- **摘要**：最近 3 个档拉 `/api/chats/get`（同样兼容多种结构），两行显示；拉不到显示「（没有可预览的最后一句）」。
- **测试**：单测 250/250、E2E 65/65（合跑偶发两条 5 秒等待超时，单跑必过；套件目录属于未跟踪的用户材料，未改动）。
- **状态**：只提交在 `dev`。
### 修：聊天档读到 0 个（宿主返回结构不兼容）+ 面包屑 raw 长度可见（2026-11-30 · v2.35.158，dev）
- **自检给出了答案**：`聊天 上次 owners=1 档=0 节选=0 已打开` —— 不是摘要没渲染，而是**根本没读到聊天档**（宿主返回的 JSON 不是纯数组）。
- **改法**：`fetchCharacterChats` 现在兼容 **数组 / {chats} / {chatList} / {data} / {items}**；`fetchChatSnippet` 兼容 **数组 / {messages} / {chat} / {data}**。ST 1.19 与 TT 不同版本返回结构不一致，这一层以后不会再"静默为空"。
- **0 档时的提示**：弹窗里会直接写"读到 0 个聊天档（宿主返回为空）"，并说明可以点「打开最近聊天」进当前对话；不再让人以为只有那一个按钮。
- **面包屑**：自检的「崩溃面包屑」行后面加了 `raw=<localStorage 里该键的字符数>`，并兼容早期存的字符串数组格式——以后再出现"有键但显示无"就能一眼判断是数据格式还是读取问题。
- **测试**：单测 250/250、E2E 65/65。
- **状态**：只提交在 `dev`。

### 修「自检未就绪」+ 去角色聊天挪到行内 + 跳转防误触（2026-11-30 · v2.35.157，dev）
- **「自检未就绪」的真因**：`wboBuildDiagnostic('check')` 里引用了**已改名的变量** `resources`（应为 `loaded`），整个分支抛 ReferenceError → 返回空串 → 界面只说"请先打开一次世界书下拉"。**不是**需要打开下拉。
  - 已修变量名；并把整个自检包进 `try/catch`：以后任一字段出错也会返回 `WBO 自检 vX | 生成失败: …`，**绝不返回空串**。
  - 新增 E2E「self-check always produces text」：不打开任何下拉，直接断言自检以 `WBO 自检 v` 开头且行数 ≥4。
- **去角色聊天挪到行内**：不再放在「⋯」菜单里，改成书行上的**独立图标按钮**（对话气泡），只在**这本书绑定了角色**（角色世界书）时出现；「⋯」里的那一项已删除。
- **跳转防误触**：整行本来就不可点；「打开」按钮点击后**立即禁用 400ms**并忽略重复点击，避免手滑连点进错档。
- **节选**：拉不到时显示「（没有可预览的最后一句）」，不再一片空白；是否成功可以在自检的 `聊天 上次 节选=N` 里看到。
- **测试**：单测 250/250、E2E **64 → 65**。
- **状态**：只提交在 `dev`。

### 诊断范围扩充（不是加界面）+ 聊天节选可读且不误触（2026-11-30 · v2.35.156，dev）
- **诊断范围**（`wboBuildDiagnostic('check')` 里新增，全部是数字/枚举，**不含书名、角色名、正文**）：
  - `搜索` 上次：词长 / 扫描本数 / 命中书数 / 命中条目数 / 页数 / 是否触顶；
  - `聊天` 上次：绑定角色数 / 读到几个档 / 节选成功几条 / 打开成功或失败；
  - `窗口`：当前打开的插件窗口的**类名 + 宽高 + 左上坐标**（排查"位置不对/大小不对"最直接）；
  - `存储`：我们自己的 localStorage 键**个数、总体积、键名**（排查配额/脏数据）；
  - `宿主`：TT 的 kind 与是否安全模式；
  - 之前已有的：能力探针、页面报错环形缓冲、崩溃面包屑、下拉分组顺序、粘滞几何、外来分组器统计、行属性自愈次数。
  - 实现落在 `src/core/diag-stats.js`（只存数字），由搜索/聊天选择器在运行时打点。
- **聊天节选**：
  - 整行**不再可点**（之前点节选就直接跳走），改为行尾一个独立的「打开」按钮；
  - 节选**两行显示**（不再单行省略），仍限制 80 字；最近 3 个档才拉节选。
- **过程记录**：中途一次脚本替换把 `panel-manager.js` 截断了（模块直接加载失败），已用 `git checkout HEAD -- src/panel-manager.js` 恢复并重做改动，单测+E2E 全绿后才提交。
- **测试**：单测 250/250、E2E 64/64。
- **状态**：只提交在 `dev`。

### 去角色聊天：上一版改错了对象（旧函数还在跑）+ 头像回退 + 最近聊天节选 + 版本标记（2026-11-30 · v2.35.155，dev）
- **为什么你看到的还是旧文案**：v2.35.154 里我重写了函数，但旧的实现还在文件里，删除时**删掉了新的、留下了旧的**（所以单角色仍旧先让你选角色、也没有头像/节选）。这版把旧函数整段替换掉了，现在文件里只有一个实现。
- **单角色直进**：`owners.length === 1` 时直接读档并渲染聊天列表，不再问"先选角色"。
- **头像**：`/thumbnail?type=avatar&file=…` 失败时自动退回 `/characters/<avatar>`，再失败才隐藏（原来只有一次机会，宿主没有 /thumbnail 时就永远看不到头像）。
- **最近聊天节选**：每个聊天档显示**头像 + 档名 + 最近时间/条数**；对**最近 3 个档**额外拉一句最后消息（`POST /api/chats/get`，最多 80 字），像酒馆原生的最近聊天那样能看出聊到哪。
- **窗口**：360×420，贴着主管理器。
- **版本标记**：弹窗底部显示 `v2.35.155`——以后你一眼就能看出浏览器里跑的是不是旧包（旧包不会显示这个版本号或显示旧号）。
- **诊断**：这条链路加了面包屑：`聊天:打开 owners=N` / `聊天:读档 count=N` / `聊天:节选 ok` / `聊天:已打开` / `聊天:打开失败`，长按诊断球自检就能看到卡在哪一步。
- **测试**：单测 250/250、E2E 64/64。
- **状态**：只提交在 `dev`。

### 去角色聊天：单角色直进选档 + 头像 + 最近聊天信息 + 小窗（2026-11-30 · v2.35.154，dev）
- **只绑一个角色时不再让你先选角色**：直接进"选聊天档"（标题栏带该角色头像+名字）；只有 2 个及以上角色时才出现角色列表。
- **窗口变小**：360×420，贴着主管理器弹出（复用上一版的 `initialBox`），不再是又宽又长的一块。
- **能看"最近聊天"信息**：每个聊天档显示**头像 + 文件名 + 最近时间/消息数**（数据来自 `/api/characters/chats` 的 `last_mes`/`mes`，按最近时间倒序，最多 80 个）。
- **头像**：用 `/thumbnail?type=avatar&file=<avatar>`，加载失败时自动隐藏，不占位。
- **底部**：「打开最近聊天」常驻；多角色时多一个「返回角色列表」。
- **顺手修掉一个自己的失误**：重写函数时留下了一份旧实现，导致 `Identifier already declared`，已删除旧的那份。
- **测试**：单测 250/250、E2E 64/64。
- **状态**：只提交在 `dev`。

### 主面板「⋯」新增「去角色聊天…」+ 未装脚本时整块隐藏（2026-11-30 · v2.35.153，dev）
- **纠正上一版的位置错误**：上一版把"去角色聊天"放到了条目搜索的卡片上；用户说的是**插件主面板每本书的「⋯」菜单**。现在：
  - 「⋯」菜单里新增 **去角色聊天…**（只有这本书绑定了角色才出现，放在「在编辑器中打开」之后、「绑定到角色」之前）；
  - 点开后先在弹窗里选角色（一个角色时也走这一步，便于确认），再选**聊天档**：
    - 「打开最近聊天」= 直接进该角色的当前聊天；
    - 下面是该角色的聊天文件列表（最多 80 个），点哪个进哪个；
  - 宿主新增 `fetchCharacterChats(avatar)`（`POST /api/characters/chats`）与 `openCharacterChatFile(avatar, fileName)`（先切角色再开档，拿不到接口时给出提示）。
- **菜单顺序重排**：在编辑器中打开 → 去角色聊天…（有绑定才显示）→ 绑定到角色 → 移动分组 → 条目分组 → 编辑名称与备注 → 删除世界书。
- **未装下拉框美化脚本时整块隐藏**：连"点这里显示"的入口也去掉了（用户不知道有这个脚本，不该被提示）；只在"强制当作已启用/未启用"时保留这块，便于改回来。
- **没做（排队）**：在设置里加"只用角色名显示 / 不要我们的搜索框"的开关、设置面板重新分类；下次一起做，避免连续动设置界面。
- **测试**：单测 250/250、E2E 64/64（合跑时"abandoned display"那条偶发超时，单跑必过，属既有 flake）。
- **状态**：只提交在 `dev`。

### 搜索结果里可直接去「绑定角色」的聊天 + 翻页卡顿的两处优化（2026-11-30 · v2.35.152，dev）
- **新入口**：条目搜索的每本书卡片上多了「角色聊天」按钮（只有绑定了角色才出现，多个角色会显示数量）。
  - 一个角色 → 直接调 `openCharacterByAvatar` 进它的聊天；
  - 多个角色 → 弹一个 520px 的小窗，列出角色名与来源（主书/附加书），点一个直接进。
- **翻页"卡卡的"的两个原因（已修一处、说明一处）**：
  1. 分页条原来**每来一本书都重建一次 DOM** → 现在加了签名判断（页号/页数/总数不变就跳过），扫描过程中不再反复重建；
  2. 页面切换本身是**把 20 张卡重新挂回 DOM**（卡片内容较重的自然会有一下顿感），这属正常；要彻底顺滑得把卡片改成"按需创建"（懒渲染），我放在"搜索按分组折叠"那一步一起做。
- **测试**：单测 250/250、E2E 64/64。
- **状态**：只提交在 `dev`。

### 条目搜索：取消 150 条上限 + 按书分页；未装美化脚本时不再显示那块适配设置（2026-11-30 · v2.35.151，dev）
- **条目搜索不再是"摆设"**：原来 `maxTotalHits: 150` 会在命中多时直接截断并提示"已达单次显示上限"。现在：
  - 上限抬到 **20000**（实际等于放开），状态文案改成"已达 20000 条上限，可加词缩小范围"；
  - 结果**按书分页**（每页 20 本），上一页/下一页 + "第 X / Y 页 · 共 N 本命中"；
  - 只把当前页的卡片挂进 DOM —— 几千本命中也不会一次性铺满页面（这是防卡顿/闪退的做法，而不是限制用户搜索）。
- **未装下拉框美化脚本时不再显示「下拉框美化酒馆脚本适配」整块**（用户反馈"没装也显示"）：检测为未启用且模式是"自动检测"时整块隐藏；页面上留一行「没看到…？点这里显示」，需要强制适配时仍能打开。
- **没做**（按用户排序）：搜索结果按分组显示（要等分页稳定后再加一层分组折叠）、分组能力推广到更多页面、设置面板拆分、普通下拉的「当前角色」徽章（那是 editor 下拉的另一条渲染路径，单独修）。
- **测试**：单测 250/250、E2E 64/64。
- **状态**：只提交在 `dev`。

### 徽章不再挤书名 + 当前角色徽章自愈（2026-11-30 · v2.35.150，dev）
- **现象**：搜索只剩一本命中时，行上叠了「搜索匹配到的世界书」「原本分组」「收藏按钮」三样，书名被挤成三四行；另有人说「当前角色」徽章会消失。
- **改法**：
  1. **单条命中不再叠「搜索匹配到的世界书」徽章**（行上留 `data-wbo-search-badge` 标记，保留内部判据），书名只和「原本分组」+ 收藏按钮竞争；
  2. 样式加护栏：`.wbo-s2-title / .wbo-s2-item` 单行省略（`min-width:0` + ellipsis），`.wbo-s2-right .wbo-s2-badge` **最大 45% 宽**并自己省略——长分组名再也吃不满一行；
  3. 新增 `ensureCurrentCharBadges()`：每次同步后按分类结果**幂等补齐/移除「当前角色」徽章**，搜索或行重建后不会再丢。
- **测试**：单测 250/250；E2E 64/64（两条搜索用例的断言同步更新为"有行标记、无那块徽章、只剩分组徽章"）。
- **状态**：只提交在 `dev`。

### 「整组归入其他分组」改成贴着管理面板弹出的小窗（2026-11-30 · v2.35.149，dev）
- **用户反馈**：电脑端点「整组归入」后，选择窗口居中在页面中间，左侧一大片空白，视线和鼠标都要跨半个屏幕才能选目标分组。
- **改法**：
  1. `createSubModal` 新增 `initialBox` 选项（把已有的窗口定位能力透出来）与 `small` 语义（本次先用 `initialBox` 表达）；
  2. 「整组归入」改成 **360×420 的小窗**，位置**贴着当前「管理分组」面板**（水平居中于该面板、下移 64px，并 clamp 在视口内）；找不到锚点时才退回居中；
  3. 仍然是 pinned 版式：列表长时内部滚动，不会撑出酒馆。
- **没动别的弹窗**：同样的"小窗"能力现在对所有 `createSubModal` 可用，但**只改了归入分组这一处**——其它界面（绑定、导入归类、扫描、整理、搜索、设置）保持原样，等你指定再改。
- **测试**：单测 250/250、E2E 64/64（窗口定位逻辑包含 `Number.isFinite` 回退，锚点缺失时不影响打开）。
- **状态**：只提交在 `dev`。

### 回滚：撤销"按内容收缩高度"，恢复弹窗原位置；整组归入改用窄版（2026-11-30 · v2.35.148，dev）
- **用户反馈**：v2.35.147 的 `height:auto` 虽然消除了空档，但**一批窗口位置整体下移**、且出现"很宽很矮"的观感，要求主管理器等**全部按原样**。已**整文件回滚** `styles/10-base-window.css` 到 v2.35.146（`git checkout bf710f3 -- styles/10-base-window.css`），并删掉配套的 E2E 用例（65 → 64）。
- **保留的唯一改动**：**「整组归入其他分组」弹窗改用 520px 的 pinned 版**（原来借用 680px 的 wide 版，桌面端偏宽；它内容只有"一个列表 + 返回"，窄版更合身）。分组数量多时它仍然受 `max-height` 限制并内部滚动，不会撑出酒馆。
- **教训入库**：`AGENTS.md` 新增 §14 —— 不要用 `height:auto` 消除空档；高度是定位与防抖动的基准，改它=改布局基准。
- **测试**：单测 250/250、E2E 64/64。
- **状态**：只提交在 `dev`。

### 修复：短内容弹窗不再被固定高度撑成"空壳"（2026-11-30 · v2.35.147，dev）
- **现象**：全屏/宽弹窗里内容很少时，正文贴着顶部、页脚被推到最底，中间空一大截。
- **根因**：`styles/10-base-window.css` 里 `.wbo-modal.is-pinned-layout` / `.is-wide` / `.wbo-manager-modal` 都写着**固定高度**（`height: var(--wbo-stable-h, min(78vh/82vh/80vh, 600~680px))`），而 `.wbo-pinned-body` 是 `flex:1`，短内容时自然被撑出空档。这个固定高度本来是"切标签时不上下跳"的补偿。
- **改法（只改这个情况）**：
  - 三个选择器改成 `height: auto` + `min-height`（260 / 280 / 320px，避免缩成一条）+ `max-height` 仍然 = 原固定高度；
  - 长内容照旧：超过 `max-height` 后由内部滚动区滚动；
  - **用户手动拖过窗口后，内联 `height` 优先**（`.is-resized` 与拖拽写入的内联样式覆盖 CSS），所以"记住的尺寸"不受影响。
- **受影响的界面**（全部是 `wide: true` / `pinnedLayout: true` 的弹窗）：主管理器、分组管理/整组归入、绑定世界书到角色、导入归类、整理/AI 整理、扫描角色世界书、条目搜索、原生搜索、快捷「组合」、设置。
- **测试**：单测 250/250；E2E **64 → 65**（新增一条：两本世界书的迷你场景下，主管理器高度必须 < 62% 视口且 ≥300px，同时 `max-height` 仍有上限）。
- **状态**：只提交在 `dev`。

### 删除改走宿主原生函数（参考另一个资源管理器）+ 全屏弹窗"中部空一大截"的成因定位（2026-11-30 · v2.35.146，dev）
- **参考实现的做法**（外部资源管理器 Explorer-NFL，只读代码、不抄）：它删世界书用的是 `import { deleteWorldInfo } from '/scripts/world-info.js'`，在 `for...of` 里 **await 逐本删**；没有并发、没有 `Promise.all`；另外有**回收站**（先移入 `settings.recycleBin`，再从回收站真正删除）。
- **我们跟着改的一点**：`deleteWorldbooksFromHost` 现在**优先调用宿主自己的 `deleteWorldInfo`**（= 原生删除按钮那条路），拿不到时才退回 `POST /api/worldinfo/delete`。理由：原生函数会把缓存、列表刷新、持久化一起收尾；直接 POST 绕过这些，TauriTavern 上更容易留下不一致状态（也是我们怀疑的闪退来源之一）。
- **没抄的两点（记为候选）**：回收站（软删除 + 恢复）、按类型批量（世界书/预设/主题/API 配置统一选择器）。
- **全屏弹窗"内容与按钮之间空一大截"的成因**（按用户要求只定位、不改）：`.wbo-modal.is-pinned-layout` / `.is-wide` / `.wbo-manager-modal` 都写着**固定高度**（`height: var(--wbo-stable-h, min(78vh, 600px))` 等），而 `.wbo-modal-body.wbo-pinned-body` 是 `flex:1`、内部滚动区各自占满 → 内容少时正文自然被拉到顶、页脚被推到底，中间就空出来。这是"锁高度防抖动"的副作用，不是内容丢失。
- **测试**：单测 250/250、E2E 64/64。
- **状态**：只提交在 `dev`。

### 修复：iOS/触屏上弹窗右下角缩放把手不可见 + 删除世界书加固（2026-11-30 · v2.35.145，dev）
- **为什么手机上"拉不动右下角"**：`styles/20-manager-lists.css` 里 `@media (max-width:680px), (pointer:coarse) { .wbo-resize-edge { display:none !important } }` 把**所有**缩放边藏了，只给 `.wbo-touch-window` 留了一个 36px 的右下角把手 → 其它弹窗在 iOS / TT 上根本没有把手可拖。
  现在**所有可拖拽弹窗**在触屏上都会露出 36px 右下角把手（带两层斜线视觉提示、`z-index:18`），并给这些弹窗的页脚右侧留 48px，避免把手压住按钮。
- **删除世界书加固**（用户报 iOS TauriTavern 反复闪退）：
  1. **单飞**：上一次删除没结束就拒绝新的删除请求（返回 `busy`），不再叠加并发；
  2. **节流**：Tauri 上每本之间 260ms、网页版 60ms，避免宿主连续落盘 + 整列表重渲染；
  3. **按本处理**：每删成功一本才从 `selected_world_info` 摘一本（原来是"先整批摘掉"再删），减少宿主拿着悬空引用重建；
  4. **面包屑**：开始 / 成功 N/M / 失败 N/M / 结束 / 并发被拒 都写进崩溃面包屑，闪退后自检里能看到卡在哪一步。
- **说明**：这不能保证消除 iOS 闪退（也可能是 TT 自身或系统限制），但把"我们能控制的那部分"改成不会叠加、可追溯。
- **测试**：单测 250/250；E2E 64/64；CSS 守卫仍绿（玻璃规则未受影响）。
- **状态**：只提交在 `dev`。

### 悬浮球改为默认关闭（交给 UI 模型）+ 自检修正 + TT 2.5 结论（2026-11-30 · v2.35.144，dev）
- **悬浮球默认关闭**：用户决定整体交给 UI 模型；我们保留实现与四条契约（可被收纳、20–88px/z≥1、面板 role=dialog、关掉即零加载），只把开关语义改成 `showQuickHubBall === true` 才动态加载。交接文档：`docs/architecture/悬浮球-交接给UI模型.md`。**不删实现**——删了会连契约一起丢。
- **自检修正**（用户贴回来的那份自检暴露出两个问题）：
  1. `已加载=[]`：`performance.getEntriesByType('resource')` 对动态 import 不可靠 → 改成显式记录 `window.__wboLoadedModules`（诊断球/快速球加载时各写一条）；
  2. `崩溃面包屑（无）`：新增**启动面包屑** `插件:启动 vX`，以后至少能看到"崩前是否刚启动"。
- **TT 2.5**：结论是**不强制升级**——2.4 仍可用；升级的收益主要在它自己的性能/闪退修复（安卓原图崩溃、iOS 横屏、网络中断等）。适配清单已入库，升级后再按清单核一遍即可。
- **闪退定位方法（给用户）**：那份自检是 Windows/Edge 的，**不能代表 iOS**；要在 iOS 的 TauriTavern 里长按球 1.5 秒自检；再做一次 A/B：停用本插件跑一局，若闪退消失，就锁定在我们这条链上。
- **测试**：单测 250/250；E2E 64/64（quick-hub 两条用例显式打开开关，零痕迹用例继续验证默认关闭）。
- **状态**：只提交在 `dev`。

### 玻璃效果放行 + TauriTavern 2.5 适配清单 + 崩溃面包屑与自检（2026-11-30 · v2.35.143，dev）
- **玻璃/磨砂**：用户允许引入毛玻璃/液态玻璃/磨砂。静态守卫从"一律禁止 `backdrop-filter`/`blur()`"改成"**必须写在 `@supports` 里**"（老 WebView 要能原样退化）；样式实现仍交给 UI 模型。
- **TT 2.5**：读了更新说明，新增 `docs/architecture/TT-2.5-适配清单.md`，分三类：
  - 必须适配：页面失去文件系统访问、CodeMirror 进 Shadow DOM、localStorage 配额（WebKit 5 MiB / Chromium 10 MiB）、`:has` 别写在 body、**安全模式会停用第三方扩展**、新增 `/api/worldinfo/list`；
  - 可能引起闪退/卡顿：聊天虚拟化（扩展打断会点名元素）、大型世界书重写（条目列表 DOM 变了，继续靠行属性自愈）、每帧只更新变化段的渲染；
  - 可借力：`/api/worldinfo/list`（只取列表）、宿主已自带 1000 条目流畅滚动。
- **闪退取证**：新增 `src/core/crumbs.js` —— **崩溃面包屑**写 `localStorage: wbo:crumbs:v1`（≤30 条、单条 ≤120 字、只存动作名，不存书名/正文）。闪退后重开仍能读到崩前最后几步。
- **替代 F12**：诊断球长按 **1.5 秒 = 自检**（新增 `wboBuildDiagnostic('check')` 一屏纯文本：版本/宿主/能力/模块是否加载/登记表/下拉状态/面包屑/页面报错），自动复制到剪贴板；长按 0.6 秒仍是精简诊断，点击仍是上传详细诊断。
- **测试**：单测 **249 → 250**（新增面包屑环形缓冲/落盘/上限用例）；E2E 仍 **64/64**；CSS 守卫改成 `@supports` 规则后仍全绿。
- **状态**：只提交在 `dev`。

### 迁移引擎第一步：纯函数「计划层」（2026-11-30 · v2.35.142，dev）
- **为什么先做这层**：迁移是唯一会写用户数据的操作，必须先"把整份计划算清楚 → 用户确认 → 一次性落地"。这一层不碰宿主、不带 DOM，可以穷举测试。
- **新增** `src/core/migrate.js`（导出数 84 → 86，由 `core.js` re-export）：
  - `planEntryMigration({ sourceEntries, targetEntries, options })` → `{ rows, counts, anchor, warnings, targetCountBefore/After }`；
  - 每条源条目的动作：**新建 / 覆盖 / 另存副本 / 跳过**；冲突策略默认 `skip`（不覆盖是默认值）；
  - 副本命名 `makeUniqueEntryTitle()`：默认 `标题（1）`、`（2）`…；带「副本」字样时 `标题 副本`、`标题 副本（2）`…；**同时避开目标书现有标题与本批已生成的名字**；
  - 插入位置只描述"插在哪两条之间"（`anchor.afterUid / beforeUid`），由落地层一次性重排，避免逐条插入造成 `displayIndex` 断裂；
  - 显式警告：选了源书里不存在的 uid、插入锚点失效（会改追加末尾）。
- **测试**：单测 **248 → 249**（一条用例覆盖：全新建 / 默认跳过 / 覆盖落到同名条目 / 副本编号与「副本」变体 / 顶部与指定锚点 / 锚点失效回退 / 只迁选中项 / 改名助手连续找空位）。
- **下一步**（按顺序）：落地层（原子写回 + 失败整册回滚）→ 迁移窗口（左旧右新并排、逐条三选一、底部汇总）→ 六个入口 → 拖动迁移。
- **状态**：只提交在 `dev`。

### 硬性约束：关掉的功能必须彻底不加载（按 AGENTS §12 落地）（2026-11-30 · v2.35.141，dev）
- **规则入库**：`AGENTS.md` 新增 §12 —— 用户关掉某功能时，不建 DOM、不加监听、不开观察器/计时器、不写 localStorage、不发请求，**连模块都不静态求值**；§13 补充"美化不得改结构契约"。
- **落地**：`index.js` 里诊断球与快速开关球从**静态 import 改为按设置动态 import**（`syncOptionalFloatingBalls()`）：
  - 开关为关 → **不 import 模块**，页面里没有任何该功能的痕迹；
  - 开关为开 → 加载并安装；运行中改成关 → 调 `uninstallXxx()` 回收（DOM / 监听 / 观察器 / 登记表）；
  - `onDisable` 统一走 `teardownOptionalFloatingBalls()`。
- **验证**：新增 E2E「关掉即零痕迹」——两个开关都关时断言：`#wbo-quick-hub-ball`/`#wbo-quick-hub-panel`/`#wbo-diag-ball` 全部不存在、`window.__wboFloatingBalls` 为空、**Network 里没有 `quick-hub-ball.js` / `dev-diag-ball.js` 的请求**，且下拉照常可用。
- **基线**：单测 248/248、E2E **64/64**。
- **状态**：只提交在 `dev`。

### 兼容：悬浮球可被「收纳类插件」收走 + 面板内容与简单样式（2026-11-30 · v2.35.140，dev）
- **对端怎么找球**（读了用户给的两个收纳插件 JSON）：它不认插件名，只按**通用判据**扫描 —— `position:fixed`、可见、**边长 20–88px**、`z-index ≥ 1`、且不在 `#chat/.mes/#send_form/dialog/[role=dialog]/[role=menu]/[role=listbox]/.popup/.drawer-content` 之内；收走后给原元素加类并写 `display:none !important`，再在轮盘里放代理图标。
- **我们的球本来就满足**（46px、fixed、高 z-index、不是 dialog），本版补上**显式契约**：
  - `data-wbo-floating-ball="quick-hub"` + `data-wbo-floating-ball-title="世界书快速开关"`；
  - 登记到 `window.__wboFloatingBalls = [{ id, el, title, activate }]`，卸载时注销；
  - 只写非 important 的 `display`，所以"对端藏着、我们让位"能同时成立，不会互相抢。
  - 面板保持 `role="dialog"`（对端会排除，不会被误收走）。
- **面板简单样式**（美化正式交给另一个模型，这里只做不碍事的整理）：标题栏底色、行分隔线、勾选框主题色、「全开/全关」做成分段按钮、状态行显示"显示 N/总 · 已开 M"。
- **参考实现的性能手法**（可借鉴、本次未照搬）：`requestIdleCallback` 分片扫描、候选缓存、代理图标复用、拖动时对边缘避让结果短时缓存。我们这边已有节流 + 幂等 sync，暂不需要。
- **测试**：单测 **248/248**；E2E **63/63**（quick-hub 用例新增断言：fixed / 20–88px / z≥1 / 标记 / 不在 dialog / 面板是 dialog / 已登记）。
- **没做（等 UI 模型）**：悬浮球与面板的视觉重做、全局组合页面重排；我们只保留结构与尺寸契约。
- **状态**：只提交在 `dev`。

### 改进：组合自动命名 + 悬浮球不再硬吸边 + 面板能看到条目正文（2026-11-30 · v2.35.139，dev）
- **组合自动命名**（用户：不要每次让用户输名字）：新增纯函数 `suggestGlobalComboName(books, presets)`（落 `src/core/settings.js`，由 `core.js` re-export，**导出数 83 → 84**）：
  - 两本：各取前 4 字用 `+` 连接，如 `现代日常+古风通用`；
  - 更多本：追加 `等N本`；
  - 一本都没开：用序号 `1`、`2`、`3`…（跳过已被占用的编号）；
  - 撞名：自动补 `（2）`、`（3）`；
  - `.json` 之类扩展名不参与命名。
  - 新建组合时输入框**预填**建议名；**留空也能直接保存**（不再被"请输入名称"挡住）。占位符改为「可留空：会自动用书名前缀或序号命名」。
- **悬浮球不再硬吸边**：原来松手一定贴到左右边；现在只有**距边缘 ≤28px** 才吸附，拖到页面中间就停在原地，位置照样记住。
- **面板能看到世界书内容**：条目行从"只有标题"改成 **标题 + 正文两行截断 + 关键词**；搜索同时匹配标题、关键词与正文。数据改走 `fetchWorldbookPreviewEntries`（带 `content`）。
- **测试**：单测 **247 → 248**（新增 1 条覆盖命名规则：前缀/等N本/撞名补号/序号/去扩展名）；E2E **63/63**——球的手势用例同步改成"贴边才吸附 + 中间放下保持原位且落盘"。
- **没做，排队**：全局世界书**组合页面的重排**（用户说"太乱了"，要像插件主面板那样卡片化）+「加入已开启的全局」更明显的成功反馈；以及按用户提供的成熟悬浮球项目重做视觉。
- **状态**：只提交在 `dev`。

### 新增：世界书「快速开关」悬浮球 + 可调小面板（需求 13）（2026-11-30 · v2.35.138，dev）
- **是什么**：右下角多一个「书」字球。点一下弹出小面板，直接列出**当前正在编辑的那本世界书**的全部条目，可搜索、可逐条开关、可一键全开/全关；面板右下角还能拖大小。
- **规矩（都是踩过的坑）**：
  - 球可拖动、**贴边吸附**，位置记住（`localStorage: wbo-hub:ball-pos`）；面板位置、尺寸也记住；
  - 面板默认 **320×420**（比参考实现小一圈），最小 260×300、最大 92vw/80vh，可拖标题栏移动、拖右下角缩放；
  - **只有点「×」或点面板外面才关**，点球是开/关切换；
  - **插件自己的窗口一打开，球和面板自动让位**（压在自己窗口的缩放角上会吞拖拽，这条在诊断球上验过）；
  - 样式全部内联 + 主题变量兜底，不往样式分片里写规则；与诊断球 `#wbo-diag-ball` 完全独立（id / 存储键 / 关闭规则各管各的）。
- **开工时抓到的真 bug（测试立刻复现）**：面板初始 `hidden` 但内联样式里写了 `display:flex` —— **内联 display 压过 `[hidden]` 的 UA 规则**，于是"隐藏着"的面板 320×420 一直盖在页面上，把世界书下拉的行点击全吞了（E2E「恢复编辑器列表可见位置」那条当场变红）。改为打开/关闭显式切 `display` 并同步 `hidden`。
- **验收**：单测 **247/247**、E2E **63/63**（新增 2 条：① 拖动吸附 + 位置落盘 + 点外面/× 才关 + 默认尺寸区间；② 选中一本 3 条目的书后，面板列出 3 行、搜索只过滤不改状态、全关后状态变 `已开 0`）。
- **状态**：只提交在 `dev`。

### 诊断直传闭环：用户点一下球就到你手上（2026-11-30 · v2.35.137，dev）
- **做了什么**：诊断球不再只是"下载文件 + 复制"，现在默认直接 POST 到作者自己的接收端；成功即结束（提示里带单号），失败才退回本地导出。
- **接收端**（已在本机部署并验证）：
  - Worker `wbo-feedback` → `https://wbo-feedback.16738231.workers.dev/feedback/9f3a7c1d`；
  - KV 命名空间 `WBO_KV`（绑定名必须是 `KV`），机密变量 `WBO_TOKEN`；
  - 源码与运维说明入库：`deploy/feedback-worker.js`、`deploy/README-feedback.md`。
- **加固**：只认那一个随机路径（其余 404）、令牌校验（403）、128 KB 上限（413）、每 IP 每分钟 10 条（429）、只存纯文本、30 天 TTL；不 `eval`、不 `fetch` 用户内容。令牌随源码公开是客户端上报的固有代价，靠随机路径 + 令牌 + 限速 + 体积上限兜住。
- **顺手加的运维口**：`?list=1` 列最近 100 条单号，`?id=<id>` 读单条正文（都要令牌）——以后查用户报告不用再开别的东西。
- **测试**：单测 247/247；E2E 61/61（诊断球用例改成断言"只请求 dev 详细报告 + POST 一次 + 带 token 头 + 正确地址"，用 `fetch` 打桩，不真的出网）。
- **状态**：只提交在 `dev`。

### 盲适配：第三方世界书下拉里补回分组标题（不靠用户提供 DOM）+ 能力探针与页面级报错采集（2026-11-30 · v2.35.136，dev）
- **背景**：有世界书优化类扩展会把原生全局下拉整个换成自己的 DOM，我们的胶囊/分组头没有宿主可插 → 用户看到「全局那里不显示分组」。用户明确要求：**不要再去麻烦那位用户**，做盲检测；一次修好。
- **盲适配怎么做的**（`src/native-filter/foreign-grouper.js`）：
  1. **不写死任何第三方类名**：只按结构找候选容器（`-wi-global-selection` / `-wi-global-selector` / `-wi-global-dropdown` 这类**语义片段**），再在容器里找"可见 + 可滚动 + 直接子元素 ≥3"的那层作为行列表。
  2. **行识别**：行文字归一化后精确等于某本世界书名字（或名字开头 + ≤6 字后缀）；匹配不到的书名一律不碰。
  3. **只插标题，不搬行**：按「连续同组」插一段小标题（`文风 (2)`），**行的顺序、点击、宿主绑定全部原样**；标题 `pointer-events:none`，绝不会吞掉点击。
  4. **幂等**：每次都先删自己插的标题再重插；同一分组签名不重复计算。
  5. **不新增观察器**：插件已有多个 MutationObserver，多开一个既抖动又会打乱测试替身对"第 N 个观察器"的假设；改为在既有按压入口（`press`，160ms 节流）与每次过滤之后触发。
- **为什么要盲做**：判据是"结构"而不是"供应商"，所以换实现也能命中；同时诊断里的 `foreignWorldbook`（结构快照）与 `foreignGrouping`（命中了几行/插了几个标题/为什么没插）能证明它到底有没有跑起来。
- **同时补的两件事（都是为了不再靠猜）**：
  - `env.caps`：`color-mix` / `:has()` / `content-visibility` 支持情况 —— 老 WebView（套壳浏览器、定制 APK）缺这些时，分组标题和主题色会"看不见"；
  - `env.jsErrors`：页面级 `error` / `unhandledrejection` 环形缓冲（20 条，单条 300 字，不含正文与书名）—— 脚本整段起不来时，这是唯一能留下的证据。
- **验收**：
  1. 单测 **247/247**、E2E **61/61**；新增用例用一个"类名跟谁都不沾"的合成容器验证：只插标题、行顺序不变、标题不吃点击。
  2. 真机（有第三方世界书优化的设备）：打开全局下拉后应出现分组小标题；诊断里 `foreignGrouping.reason` 为 `grouped`。
- **状态**：只提交在 `dev`。

### 证据驱动：搜索删书在桌面端已确认修好 + 第三方世界书下拉的结构探针 + 诊断直传通道（2026-11-29 · v2.35.135，dev）
- **真机证据**（用户 15:03 那份详细诊断，ST 1.19.0 / Edge / `renderPath=select2-global`）：`trace` 里 `global-search:inline-backspace-guard=1` 连续出现 **7 次** —— 说明 2.35.134 的按键拦截真的生效了（前两版为什么没生效：框是 textarea，且节点会被重建）。
- **同一份报告里的第三方冲突证据**：手势命中链是 `hit=button.wbo-dd-pill:foreign,covers=1,beneath=button.…-wi-global-sele…`。也就是说第三方世界书优化器把全局下拉换成了自己的 DOM，我们的胶囊/分组头在它上面没有落脚点 —— 这就是安卓上「全局不显示分组」的来源。
- **本版做了什么**：
  1. 诊断新增 `nativeEntries.foreignWorldbook`：探测 `-wi-global` 类容器，记录**结构**（根/滚动容器标签类名、子节点数、前 6 行的标签/类名/`data-*` 数量/文本长度）。**不记录任何书名**，够写适配器用。
  2. 诊断球支持**直传作者**：设置里填 `diagnosticUploadUrl` 后，点球直接 `POST text/plain`，成功即结束；失败或未配置时退回「下载 + 自动复制」，不再走桌面共享面板。
- **没做的事（有意）**：没有凭猜测给第三方下拉写分组注入。缺的是那份安卓设备上的 DOM 结构，盲写会拿两万用户当试验场。
- **测试**：单测 247/247（`foreignWorldbook` 段有 try/catch 包裹，任一字段异常不影响整份报告）。
- **状态**：只提交在 `dev`。

### 修复：按真机诊断定位到「搜索框其实是 textarea」+ 诊断球不再弹系统分享（2026-11-29 · v2.35.134，dev）
- **真机证据**（用户提供的 `wbo-diagnostic-…txt`，ST 1.19.0 / Edge / `renderPath=select2-global` / `compatDropdownScript=true`）：
  - `trace` 里出现 `native-gesture:down,…,hit=textarea.select2-search__fiel:own` —— 挂载条里那个搜索框是 **textarea** 元素（class `select2-search__field`），不是 input；
  - 同一份报告里有 `global-mount:restored=2` —— 上一版的兜底恢复**确实救回了 2 本被静默卸载的书**，说明兜底有效，但按键拦截没生效。
- **根因**：拦截函数只接受 `HTMLInputElement`，而宿主给的是 textarea → 每次按键都被 `if (!(field instanceof HTMLInputElement)) return;` 直接放过。
- **修法**：
  1. 接受 input / textarea 两种（`isSearchTextField`）；
  2. 监听从挂载条提升到 **document 捕获阶段**，宿主重建输入框也不会丢监听；
  3. 兜底恢复保留（`global-mount:restored=N`），关闭下拉时把静默丢失的挂载放回去并重发 `change`。
- **诊断球改进**：桌面 Edge 的 `navigator.share` 会弹 Windows 共享面板并报「我们无法为你显示所有共享方法」，所以**桌面只走下载 + 自动复制**，只有手机/窄屏才先试系统分享。
- **诊断改进**：`native.lastSticky` 现在会缓存**最后一次布局**（`id:position:距列表顶部像素` + `scrollTop`）。用户通常是关掉下拉之后才导出报告，以前那时 `groupOrder/sticky` 全是空的，等于没证据。
- **测试**：单测 247/247；E2E **60/60**；顺手把「参考脚本共存」那条长期偶发超时的用例改成等"装饰真的落上去"再断言（它是唯一一条在合跑时偶发、单跑必过的用例，历史上误导过一次回归判断）。
- **状态**：只提交在 `dev`。

### 修复：关闭下拉绝不静默卸载世界书（三层防护）+ dev 版常驻一键详细诊断球（2026-11-29 · v2.35.133，dev）
- **现象（真机复现，v2.35.132 仍存在）**：全局世界书下拉里打字搜索，退格到空之后「user人设」被打掉字、关闭下拉后这本书取消挂载；搜索框也没有正常展开。
- **上一版为什么没拦住**：SELECT2 会**重建**搜索输入框，2.35.132 在打开时抓了一个节点快照去比对 `event.target`，真机上那个节点早被换掉 → 拦截永远不命中。另一处改动（打开后把光标移进弹层搜索框）在部分宿主上反而让输入框状态更怪，一并撤掉。
- **本版修法（三层，缺一不可）**：
  1. **现查不缓存**：每次按键都用 `liveInlineField()` 现查挂载条里的搜索框，节点被重建也命中；
  2. **吃掉按键**：内联框空着收到 Backspace / Delete 时捕获阶段 `preventDefault + stopImmediatePropagation`（追踪 `global-search:inline-backspace-guard=1`）；
  3. **兜底恢复**：打开下拉时记录挂载集合；关闭时若某本书不见了、且这次会话里用户没点过任何条目或 chip 的 ×（`mountTouchedByUser`），就把它重新选上并重发 `change`（追踪 `global-mount:restored=N`）。**即使按键拦截在某个宿主上失效，也不会再丢挂载。**
- **dev 版常驻诊断球**（用户 2026-11-29 要求）：新增 `src/dev-diag-ball.js`，右下角「诊」字圆球（44px，固定在底部上方 68px，避开手势条）。点一下 = 导出**详细**诊断（手机优先分享文件 → 退到 `<a download>` → 最后一定复制到剪贴板）；长按 600ms = 复制精简诊断（详细版导不出去时的兜底）。设置项 `showDiagBall:false` 可关；`onDisable` 会移除。
  - 与历史上被删掉的 `#wbo-quick-diag` **无关**：独立 id、独立模块、默认样式内联（不碰样式分片）。
- **怎么验**：
  1. 单测 **247/247**；E2E **60/60**（新增 2 条：① 模拟宿主内联搜索框 + 空框退格 + 一条"绕过拦截"的路径，断言关闭后挂载恢复；② 诊断球存在、可点击、且**只请求 `dev` 详细报告**）。
  2. 真机：下拉里打字 → 退格到空 → 「user人设」不掉字；关闭再打开，它仍挂着。
  3. 真机：右下角出现「诊」球，点一下应弹分享/下载详细诊断。
- **状态**：只提交在 `dev`。

### 修复：搜索框不许再改动「已挂载的书」+ 精简诊断新增粘滞几何（2026-11-29 · v2.35.132，dev）
- **现象（真机）**：在原生「已启用的世界书（全局有效）」框里搜索时，输入框紧跟在最后一本挂载书（如「user人设」）后面；想删掉搜索词、连按两下退格，挂载书标题被打掉几个字变成「user人」；关掉下拉后这本书直接取消挂载。
- **根因**：宿主的多选框把它的**内联搜索框放在挂载条内部**（`.select2-selection` 里，紧跟最后一个 chip）。Select2 的规则是「搜索框为空时按 Backspace / Delete = 删掉最后一个已选项」，删的正是那本挂载书，删除在关闭下拉时结算。之前只有「分开模式」才把这个内联框锁掉，默认的合并模式没有任何保护。
- **修法**（`src/native-filter.js` 的全局下拉增强）：
  1. 打开下拉后把光标移到**弹层自己的**搜索框（`.select2-search--dropdown`），打字只落在弹层里，不再落在挂载条内部；
  2. 在挂载条上做捕获阶段拦截：内联框为空时收到 Backspace / Delete 一律 `preventDefault + stopImmediatePropagation`（追踪记 `global-search:inline-backspace-guard=1`），宿主拿不到这次按键；
  3. 关闭下拉时还原监听与计时器，不留残留。
- **诊断新增**（对应需求 27）：精简诊断的 `native` 里加 `sticky`（每个分组头 `id:是否sticky:距列表顶部像素`）与 `stickyScrollTop`。以后再报「顶栏还是全局书」，报告里能直接看出是标题没粘住、还是位置对但被压住。
- **怎么验**：
  1. 单测 **247/247**；E2E **59/59**（新增 1 条：模拟宿主内联搜索框 + 空框退格，断言挂载书目、chip 文字、关闭后的挂载状态三者都不变）。
  2. 真机：点开全局世界书下拉 → 光标应在弹层顶部搜索框里 → 随便打字再连按退格到空 → 挂载的「user人设」一个字都不掉；关掉下拉再打开，它仍在挂载列表里。
- **状态**：只提交在 `dev`。

### 修复：进分组后置顶标题终于真的粘住（R-01 两层根因）+ 全局搜索不再删掉「已开启的全局世界书」（2026-11-29 · v2.35.131，dev）
- **现象**：全局下拉里点进「文风」，往下滚时顶上粘住的还是「已开启的全局世界书」，不是「文风」；第四次报了。另：全局搜索时那块「已开启的全局世界书」的标题直接消失。
- **根因一（层 A，粘滞行程 = 0）**：进组后的标题被塞进 `<li class="wbo-global-heading-slot">` 再插到组内第一行之前，而这个 li **一条 CSS 都没有**。`position: sticky` 只在包含块范围内移动，li 的高度就等于按钮高度 → 行程为零，一滚就跟着走。
- **根因二（层 B，z-index 写在不动的东西上）**：按 DOM 顺序递增的 z-index 写在那个静态 li 上（静态元素的 z-index 不生效），真正 sticky 的是里面的按钮（`z-index: 4`），于是全局块永远赢。
- **根因三（搜索删标题）**：搜索分支一进来就把**所有**分组头删掉重建，包括全局块头；命中的全局书于是变成没有标题的散行。
- **修法**：
  1. `styles/30-dropdown-select2.css`：让 `li.wbo-global-heading-slot` 自己 `position: sticky; top: 0`（它的活动范围就是整个结果列表），内层按钮改回 `position: static`，避免两层各粘一半。li 一旦定位，JS 早就写好的递增 z-index 立即生效，层 B 一并解决。
  2. `src/native-filter.js`：搜索时先把命中的全局书收进「已开启的全局世界书」块（块永远第一），其余命中再进「搜索匹配到的世界书」；全是全局书命中时不再伪造一个空的搜索块。另外补了 `domIntact` 判据（只看搜索块会导致全命中全局书时每个观察器 tick 都重建），离开分组时顺手清掉空的 slot。
- **为什么这么修**：`docs/regression-log.md` R-02 三条教训直接对上——① 层级/定位必须先 grep `!important`；② 包裹层会吃掉粘滞；③ 只断言 DOM 顺序的探针会全绿。这次把"顺序"和"粘滞"放进同一个元素上（slot），并且验收改成几何断言。
- **怎么验**（都跑过）：
  1. `node --test tests/*.test.mjs` → **247/247**（新增 2 条静态守卫断言，总数不变）。
  2. 先删 `本轮材料/**/.edge-profile-*`，再跑 `native-editor-titles` + `native-picker-window` → **58/58**（新增 2 条 E2E，总数 56 → 58，见下）。
  3. 新增 E2E ①「进组后滚到中部，`elementFromPoint(列表中心, 列表顶 + 4)` 命中的必须是『文风』标题」，并断言 `getComputedStyle(slot).position === 'sticky'`；② 搜索『全』时只剩「已开启的全局世界书 (2)」一个头且它排第一，搜『书』时只剩「搜索匹配到的世界书 (2)」。
  4. 真机自测路径：打开全局世界书下拉 → 点「文风」胶囊 → 往下滚过两屏 → 顶栏应始终是「文风」；再在搜索框打「全」→ 顶上的「已开启的全局世界书」标题应还在。
- **状态**：只提交在 `dev`，`main` 未动。

### 只拆不改的重构：样式 / 单测 / native-filter / core 分模块 + 历史材料归档（2026-11-28 · v2.35.130，dev）
- **改了什么**（全部是搬移，不改逻辑、不改导出符号、不改选择器与声明顺序，每个提交可单独回滚）：
  1. 样式：`style.css`（217 KB / 1100 条顶层规则）按顶层规则边界切成 `styles/10…80-*.css` 八片；按顺序拼接与原文件**逐字节相同**（脚本比对差值为 0）。顺序改为数据：新增 `src/style-manifest.js` 作为唯一权威顺序表，`index.js` 按该顺序逐个 `<link>` 注入并各自带 `?v=`（先挂新的再摘旧的，仍然不会闪样式）；`style.css` 保留为 `manifest.json` 的入口，正文变成按同一顺序的 `@import` 索引。
  2. 单测：`tests/core.test.mjs`（6.9k 行 / 73 个 `test()`）按测试边界拆成 `core-domain / core-organize / core-native-picker / core-panel / core-manager / core-runtime` 六个文件；共享的前置（helper + 唯一那份 `../src/core.js` import 清单）抽到 `tests/core-prelude.mjs` 并原样 re-export，**没有一个测试体被改**。总数仍 247。
  3. `src/native-filter.js`：11,347 → 8,987 行，四个职责簇搬进 `src/native-filter/`：`diagnostics.js`（诊断采样/手势/报告）、`dropdown-order.js`（行属性自愈与分组顺序校正）、`desktop-extras.js`（桌面附加下拉/角色绑定弹窗）、`enhanced-observer-utils.js`（增强弹层的观察器工具）。搬移边界由脚本做**写入闭包检查**决定：只要被搬的声明会被外部重新赋值、或它去重新赋值外部声明的变量，就不搬（ESM 导入绑定只读，这类搬移会改语义）。23 个对外导出一个没动。
  4. `src/core.js`：4,335 行 → 11 行 re-export 索引 + `src/core/{settings,bindings,classify,organize,entries}.js`；该层无 DOM、只有两个 const 缓存，闭包检查零违规，83 个导出原样 re-export。
  5. 材料整理：`AGENT.md`、两份 HANDOFF、`更新说明-v2.35.109.md` 用 `git mv` 移进 `docs/archive/`（保留历史）；新增 `docs/architecture/模块地图.md`（每个文件的行数/职责/导出/被谁 import + 拆分后结构 + ESM 副作用顺序表）与 `docs/regression-log.md`（置顶标题回归的根因台账）。未跟踪的现场材料（`本轮材料/**`、`问题反馈/**`、`.edge-profile-*`）一个没动。
- **为什么**：`native-filter.js` 556 KB / 11k 行、`core.test.mjs` 364 KB、`style.css` 217 KB，改一行要滚很久，且任何一处小改动都可能碰掉旁边不相关的行为；先把「文件边界」按职责拆开，后续改动才有落点。这轮刻意不碰行为，就是为了让拆分本身可验证、可回滚。
- **怎么验**（每步都跑过）：
  1. `node --input-type=module -e "import('./src/native-filter.js').then(()=>console.log('loads'))"` → `loads`；`import('./src/core.js')` → 83 个导出。
  2. `node --test tests/*.test.mjs` → **247/247**（拆测试前后总数一致）。
  3. 先删残留浏览器目录，再 `WBO_E2E_SUITE=本轮材料\B03-R2-补充验证\formal-isolated-suite` 跑 `native-editor-titles` + `native-picker-window` → **56/56**。
  4. 悬浮球四项 grep = 0；三处版本号一致（2.35.130）。
  5. 附加脚本：样式分片拼接逐字节比对 = 相同；native-filter 的 267 个顶层声明在 hub+子模块中各出现恰好一次（0 缺失 / 0 重复 / 0 多出）。
- **没拆的部分（有意）**：`panel-*.js`、`entry-groups/*.js` 这轮没拆。它们的闭包检查是红的——单个文件里十几个模块级单例（例如管理器的 `_searchQuery`/`_batchMode`/`_lastModalListSig`）被同一文件里的多个函数反复重新赋值，纯搬移会把这些写入变成对导入绑定的赋值（运行时直接报错）。要拆必须先把这些状态收进一个状态模块（改成读写成员而不是重新绑定变量），那属于改代码，不在本轮「只拆不改」范围内，已写进报告的下一步方案。
- **状态**：只提交在 `dev`，`main` 未动（仍为 9d821a0 / v2.35.129）。

### 普通下拉记忆上次状态（分组内全局块展开态 + 顶部横向滚动）+ 项目记忆入库（2026-11-28 · v2.35.129，dev）
- 需求：不刷新酒馆的前提下，重新打开「普通下拉」时应保持上次的样子——例如在「文风」分组里把「已开启的全局世界书」展开，下次打开仍是展开；顶部胶囊栏横向滚到哪也保持。
- 实现（全部是**会话内记忆**，不写配置、不污染设置）：
  - `_dropdownMemory.isolatedFold[分组id] = 展开?`：进入某个分组后对「已开启的全局世界书」块的展开/折叠选择，按分组记住；渲染时优先于“进组默认折叠”。之前它只存在 `_isolatedFoldOverride` 这个 Set 里，切换分组就清空，所以重开必然回到折叠。
  - 胶囊栏横向位置：除原有的打开时恢复（25/90/180ms 三次）外，新增**滚动即记录**（`scroll` 监听）与 **320ms 迟到恢复**，防止宿主在首帧后重建胶囊行把 `scrollLeft` 冲回最左。
  - 分组内纵向位置、当前胶囊选择、`dropdownCollapsed` 折叠记忆沿用原有机制（本就持久化）。
- **项目记忆入库**：新增根目录 `AGENTS.md`，把这一轮被真机日志验证过的 6 个坑（change 事件、行属性自愈、pointerdown 布局位移吞点击、全局下拉顺序、分页误判、手机导出）连同“必须怎么做 / 回归验证点 / 仓库守卫 / 基线命令”全部写进去，作为后续改动的硬约束，防止反复触发。
- 验证：单测 247/247；`native-editor-titles` 12/12、`native-picker-window` 44/44。
- 状态：**只推 dev**，main 仍为 v2.35.126。

- 真机日志 2（v2.35.127，`renderPath=select2-global`）进一步定位到两点：
  1. 全局下拉的分组顺序用的是 **原始 classification 顺序**（`_latestClassification.orderedSections`），没有走设置面板用的 `orderSectionsForExternalDropdown` —— 而后者才会把「未分组」挪到最后。所以「未分组」紧跟在全局块下面，和设置面板（diff 正常）对不上。已改为同一口径：**下拉与设置面板共用同一个排序函数**。
  2. 该日志里点击命中的 `beneath` 是一个**第三方脚本自己的全局世界书选择器**（class 前缀已脱敏）：这台机器上还有别的脚本也在渲染全局世界书下拉，两边会往同一个 `.select2-results__options` 里塞分组标题；谁后写谁就压在上面。因此除了顺序口径统一，还加了**每次同步后的顺序强制校正**（见下），无论谁重排，下一次 sync 都会把顺序拨回「全局块 → 分组（按设置）→ 未分组」。
- 顺序校正实现（两个渲染器通用，幂等）：
  - `dropdownGroupOrder()`：`已开启的全局世界书 → 已收藏 → orderSectionsForExternalDropdown(设置顺序) → 未分组`；
  - `enforceSelect2GroupOrder(resultsList)`：按上述顺序重排 Select2 结果里的分组块（含「标题 + 其后的行」整流移动；也兼容 Select2 自己的 `--group` 包裹节点）；
  - `enforceShellGroupOrder(optionsHost)`：同理重排 `.wbo-pop-section`。
  - 调用点：全局结果重建、`syncResults`、外壳构建、`syncSections`。发生重排记 `enh-order:enforced=…` / `enh-order:shell=…`，报告里能看出这次是被谁打乱的。
- 探针验证：人为把全局块整段搬到列表末尾 → 触发一次 sync → 顺序恢复为 `__active_globals__ → g-feng → __ungrouped__`；且修复前该列表顺序是 `__active_globals__ → __ungrouped__ → g-feng`（正是用户看到的“未分组跑到全局块后面”）。
- **全局下拉「进入某个分组后」的标题位置（补充修复）**：那个分组标题原本是插在整个结果列表**外面**的上方元素，所以视觉上永远排在 `已开启的全局世界书` 之上（`文风 → 全局块 → 全局那几本 → 文风那几本`）。
  - 现在有全局块时，标题会被搬进列表内、**正好落在该分组自己的第一行之前**：`已开启的全局世界书 → 全局那几本 → 文风(标题) → 文风组内书`；没有全局块时搬回列表上方。它仍是原来那个可点击的折叠控件（折叠用例未改）。
  - 分组行用 `data-wbo-pill-row="1"` 标记，作为标题的定位锚点；探针实测序列：`HEAD[__active_globals__] → 全局书×3 → SLOT[文风] → 文风书×2`。
  - 修复前的中间态（曾把标题插在全局块标题与全局行之间）已修正，用户报告的 `全局块名 → 文风 → 全局那几本 → 文风组内书` 即该中间态。
- 诊断补充：`nativeEntries.groupOrder`（屏幕上可见的分组标题按绘制顺序，`:outside` = 在滚动列表之外）现在也进**精简诊断**的 `native.groupOrder`；用户 06-20 那份 compact 里没有该字段，是因为它晚于那次构建加入。

### 加强修复：行内动作的「目标书/条目」属性自愈 + 目标书下拉双写（2026-11-28 · v2.35.128，dev）
- 背景：124 修好了「弹窗里选了目标书、确认后没落地」，但用户侧仍有「复制/转移点了没反应」。不再依赖用户再抓日志，直接从宿主源码把**其余静默失败路径**补齐：
  ```js
  headerTemplate.find('.move_entry_button').attr('data-uid', entry.uid).attr('data-current-world', name)
  ...
  const sourceWorldInfo = await loadWorldInfo(sourceWorld);
  const sourceName = sourceWorldInfo.entries[sourceUid]?.comment;
  if (sourceName === undefined) return;      // ← 没有弹窗、没有报错、什么都没发生
  ```
  行模板创建后若被重建 / 复用 / 重排，`data-current-world` 会指向**旧书**、`data-uid` 可能与行不符（重复/删除用的是 jQuery `.data('uid')`，克隆即丢失），宿主第一句 `loadWorldInfo` 就返回 → 用户看到的就是“点了没反应”。
- 修复一（自愈）：新增 `repairNativeRowActionAttrs()`，把每一行的
  - `.move_entry_button` 的 `data-uid` / `data-current-world`（= 当前正在编辑的书）重新对齐；
  - `.duplicate_entry_button` / `.delete_entry_button` 的 jQuery `.data('uid')` 重新写入；
  调用点三处、全部幂等：
  1. **捕获阶段点击原生动作按钮时**（我们的监听先于宿主执行，保证宿主读到的是修好的值）；
  2. 每次 `applyAllNativeWorldFilters` 之后（列表可能被重建）；
  3. `deferGlobal` 的延迟分支结束后。
  发生修正时记 `native-entry:row-attrs-repaired=N`，并在动作条目里记 `attrsRepaired`（精简诊断里是 `attrs`）。
- 修复二（目标书下拉双写）：选择器写入时，除了自己包装的 `<select>`，还会按 id 找到**当前存活**的同名 `<select>`（`liveDialogSelectFor`）一并写值，并对两者各派发一次原生 `change`——宿主弹窗被重建、我们的控件仍指向旧元素时也能命中。
- 探针验证（mock 宿主、按 ST 的读法模拟）：先把 `data-current-world` 人为改成不存在的「旧书」再点击 →
  - 修复前等价情形：宿主读到 `旧书` → `loadWorldInfo` 失败 → 无弹窗；
  - 修复后：`lastMove = { uid: "0", world: "探针书甲" }`，trace 里 `row-attrs-repaired=4`、`attrs=4`，动作条目 `attrsRepaired: 4`。
- 验证：单测 247/247；`native-editor-titles` 12/12、`native-picker-window` 44/44。
- 状态：**只推 dev**（main 仍停在 v2.35.126），按约定等你说才推 main。

### 修复：全局下拉「已开启的全局世界书」块被分组标题压住 + 手机可导出的精简诊断（2026-11-28 · v2.35.127，未推 main）
- 现象（关掉下拉美化脚本时最明显）：全局下拉里点进「文风」后，顺序变成
  `文风 → 已开启的全局世界书 → 那几本全局书 → 文风那几本`；正确应为
  `已开启的全局世界书 → 那几本全局书 → 文风 → 文风那几本`。「角色世界书」同样。
- 原因：全局块是靠一次性的 `insertBefore` 放到最前面的，但 Select2 每次重建结果列表、以及胶囊切换（`syncSections`）都会重排/重新挂载分组，块位置没人再校正。
- 修复：新增两个幂等的顺序校正函数，在**每次重建和每次胶囊同步之后**执行：
  - `hoistSelect2GlobalsBlock(resultsList)`：把 `data-wbo-dd-group="__active_globals__"` 的标题连同它下面的行整体提到列表最前（原生 `select2` 结果列表）；
  - `hoistEnhancedGlobalsBlock(optionsHost)`：把 `.wbo-pop-section[data-wbo-dd-group="__globals__"]` 提到第一个普通分组之前（插件自己的下拉外壳）。
  - 校正发生时记 `enh-globals:hoisted=1[,pill=1|role=sync|role=shell]`，报告里能看出是运行期被重排过。
- 同版新增：**精简诊断** `wboBuildDiagnostic('compact')`，约 1.3 KB（真机完整版约 200 KB，手机/安卓常导不出来）。只保留与「行内复制/转移/删除 + 移动或复制到目标书」直接相关的字段：
  `env / compat / flags / counts / native{rows,actionButtons,probeKind,obscuredBy,pager,editorOptions,globalOptions,detachedOptions,ctxWorlds,ctxSource,rowIds} / actions[最近3条,含 dialog{btn,i,rows,set,tgt,trig}] / gestures[最近3条] / picker / unresolved / trace[14] / errors[3]`。
- 诊断菜单改为三项：`下载详细诊断`（手机自动改用精简版）、`复制精简诊断`（约 4 KB，手机可用）、`复制简要诊断`。手机上下载改为优先 `navigator.share`（分享文件），失败再走 `<a download>`，并同时复制到剪贴板，确保**一份报告一定能离开设备**。
- 验证：单测 247/247；`native-editor-titles` 12/12、`native-picker-window` 44/44；探针确认（a）全局下拉进入「文风」胶囊后顺序仍为 globals→文风→未分组，（b）`compact` 输出 1.3 KB 且含 `actions/gestures/picker`。
- 状态：**只提交在 dev，未推 main**（按用户要求继续测试）。

### 修复：iOS/TauriTavern 上「点不开」编辑世界书触发按钮（2026-11-28 · v2.35.126）
- 真机日志（TauriTavern 2.4.0 / iOS / 440×860 / `renderPath=mobile-picker`）里，连续 8 次点击 `#wbo-mobile-editor-trigger`，**只有 1 次产生了 `click`**，其余都是 `down>up` + `NO-CLICK`；而且凡是 `restores=1`（这次按压里把 82 个隐藏 `<option>` 塞回下拉框）的那几次，点击全部消失：
  - 命中 `global 127`（还藏着 82 本）的那次 → 无 click；
  - 命中 `global 209`（已经放回去了）的那次 → `upToClick=17ms`，click 正常。
- 用户侧 A/B 也一致：**开启/关闭下拉美化脚本**会改变现象，打开「角色世界书分组显示」（不再隐藏 82 本）时稳定可用——三种配置的差别就是“两个 `<select>` 会不会在一次点击里被反复塞入/抽走 82 个选项”。
- 根因：`pointerdown` 里那段“把隐藏选项放回去，好让原生 移动/复制 弹窗有完整目标列表”的恢复逻辑，对**每一次**世界书区域按压都生效。一次插入 82 个 `<option>` 会让面板当场重排（全局列表 127⇄209 可见闪动），iOS/Tauri 在布局位移超过阈值时会**取消这次点击**，于是按钮“点不开”、插件面板“点好几次才开”。
- 修复：
  1. 恢复动作从 `pointerdown`（每次按压）移到**点击原生动作按钮时的捕获阶段**（`restoreForNative('action-click')`），宿主在同一个 click 的处理器里建弹窗，仍能拿到完整列表；其余按压（触发器、滚动、展开、输入）一律不再动这两个 `<select>`，闪动与点击丢失随之消失。
  2. 动作按钮之外不再有任何恢复：`native-entry:options-restored@action-click` / `@popup-open` 是报告里仅有的两条可能的恢复来源。
- 诊断补强：
  - 手势新增 `down.rect` / `up.rect` 与 `movedPx`（按下→抬起目标位移像素）；`movedPx` 大且没有 click = 被布局位移吃掉的点击，这是定案字段。
  - 手势新增 `selectsMoved`：两个 `<select>` 的选项数是否在这一次手势内变过（闪动的量化指标）。
  - 看门狗计时器改成**每条手势各自一个**：以前共用计时器被下一次按压清掉，连续快速点击时 `miss` 永远为空，看不到 `NO-CLICK`。
- 另外两点已记录未改动：`enhancedScript.active=true`（`styleMarker`/`runtimeDom` 命中）但 `compatDropdownScript=false`，两条检测口径不一致；iOS 上条目列表 `pager.pageSize=5`，报告现在会写 `页N/每页5`。
- 验证：单测 247/247；`native-editor-titles` 12/12、`native-picker-window` 44/44。

### 诊断收尾：分页认知、弹窗归属、按的是 Move 还是 Copy（2026-11-28 · v2.35.125）
- 真机日志（v2.35.124，`移动/复制` 已修好：目标书 6→8 条、`lastPickerWrite.applied=ok`）暴露了三处读不懂：
  1. **25 条的书点「重复」看起来没反应**——其实是宿主**分页 25 条/页**，第 26 条落在第 2 页。`rowSetChanged=true`（uid 集合 `0e625b→d39ff9`）已经能证明集合变了，但报告没写“这是第几页/每页几条”，仍会误导。
     新增 `nativeEntries.pager{present,page,pageSize,pages,nextDisabled,rowsOnPage,atPageBoundary}`；`atPageBoundary=true` 表示“正好一页且还有下一页”，此时行数不变**不代表**没新增。短报告“原生条目”行在有分页器时追加 ` 页N/每页M`。
  2. **弹窗跟进可能挂到上一个动作上**：同一动作下会出现两条 `native-entry:dialog`，其中一条的 `button` 是搜索框。
     现在优先匹配 `openDialog.cls` 相同的动作条目，匹配不到才退回“最近一条未占用”。
  3. **分不清你按的是 Move 还是 Copy**：两个按钮类名相同（`popup-button-custom`）。
     新增 `dialog.buttonIndex / buttonCount / customCount`——宿主把 Move 放第 1 个、Copy 放第 2 个，配合 `rowsChanged` 即可判定（Move 会让源书行数 −1，Copy 不变）。trace 也带上 `i=1/2`。
- 验证：单测 247/247；`native-editor-titles` 12/12、`native-picker-window` 44/44；探针确认 `pager` 在有/无分页器两种页面下都能读出正确值，`buttonIndex` 正确记录。
- 判读补充：`rows 25→25` + `rowSetChanged=true` + `pager.atPageBoundary=true` → **正常，条目进了下一页**，别再当 bug 查。

### 修复：移动/复制条目到其他世界书时目标书收不到条目（2026-11-28 · v2.35.124）
- 真机定位（ST 1.19.0，`world-info.js` 的 `move_entry_button` 处理器）：
  ```js
  let selectedWorldIndex = -1;
  select.addEventListener('change', function () {          // ← 原生监听
      selectedWorldIndex = this.value === '' ? -1 : Number(this.value);
  });
  const popupConfirm = await popup.show();
  if (selectedWorldIndex === -1) return;                   // ← 静默返回，不报错、不弹 toast
  const selectedValue = world_names[selectedWorldIndex];
  ```
  宿主**只认 `change` 事件**（目标索引存在闭包里），确认时并不回读 `<select>`。
- 根因：我们在「移动/复制条目目标世界书弹窗」里接管了 `#move_entry_target_select`，选书后走 `fireSelectChange()`——而那里写的是 `$(selectEl).trigger('change')`。**jQuery 的 `.trigger()` 只跑 jQuery 处理器，不派发 DOM 事件**，宿主的 `addEventListener('change')` 永远收不到 → `selectedWorldIndex` 停在 `-1` → 弹窗关闭、什么都不发生（源书不变、目标书没条目、无报错、无提示）。用原生下拉框时浏览器自己派发 `change`，所以一切正常。
- 修复（`src/native-filter.js`，`attachGroupedSelectControl` 里的 `fireSelectChange`）：改为**始终派发原生冒泡 `change`**；jQuery 绑定的处理器本来就挂在 `addEventListener` 上，同样能收到，因此不需要也不应该再用 `.trigger()`（否则 jQuery 处理器会跑两次）。
- 为什么自测没抓到：mock 宿主的 jQuery 是自写简化版（`3.7.1-mock`），它的 `.trigger()` **会**派发真实事件，恰好抹平了真 jQuery 的差异。验证方式因此改为“把 jQuery 换成只记录调用的桩，再点选目标书”：`jQueryTriggerCalls=0` 且原生监听收到 `change`（`targetIndex=1`）才算过。
- 诊断补强（同一版）：`lastPickerWrite{applied:'ok'|'mismatch', connected, native, target}`——记录写值后回读是否成功、目标元素是否仍在文档里；`dialog.dialogSelects[].value` 在确认瞬间记录目标书值哈希（空/越界即宿主会静默返回）。
- 结论：设置里「移动/复制条目目标世界书弹窗」现在可以保持开启；若仍想走原生下拉框，关掉它即可。
- 验证：单测 247/247；`native-editor-titles` 12/12、`native-picker-window` 44/44；真机探针证明原生 `change` 已送达宿主监听器。

### 用真机日志补齐三处盲区：行身份、条目集合指纹、宿主弹窗（2026-11-28 · v2.35.123）
- 触发原因：拿两份真机日志（ST 1.19.0）对照后发现三个问题**当时判不了**：
  1. 只有“行数”，`rowsAdded=384 / rowsRemoved=1134` 而行数不变时，分不清“集合没变”和“换了一行”；
  2. 分不清点的是哪一行（同一次测试里两次点击 y 差 51px，却无法证明是同一条目）；
  3. 移动/复制真正落在宿主 `dialog.popup` 里，确认按钮的点击**完全没被采样**，“点了确定到底有没有生效”无从判断。
- 新增字段（全部只读，不改行为）：
  - **行身份**：手势与动作条目都带 `rowUid` / `rowIndex`（宿主 `uid` + 列表内序号，不含任何文字），`gestureSummary` 里有 `row=1@1`。
  - **条目集合指纹**：`rowIds{count,firstUid,lastUid,hash}`（`hash` 是 uid 序列的短哈希）；动作条目补 `uidsBefore/uidsAfter/rowSetChanged`，1s 结算窗里也有；`rowSetChanged=0` 才能说“条目集合真的没变”。
  - **宿主弹窗跟进采样**：点击 `dialog.popup` 内的按钮（确定/取消/自定义）后开 1.8s 结算窗，挂到对应动作条目的 `dialog` 上：`start / after600 / end / mutations / rowsChanged / rowSetChanged / errorsGained`，外加
    - `dialogSelects[]`：弹窗里每个 `<select>` 的 `options / index / value(哈希) / text(哈希) / numeric / inRange`——**这是“复制到目标书却没有条目”的定案字段**：确认瞬间值为空或越界，宿主就会静默什么都不做；
    - `currentBook`：当前编辑书的哈希；`enhancedTrigger`：该弹窗里有几个我们自己的选择器触发器（>0 表示弹窗里的下拉被插件接管）。
  - **动作打开弹窗时的原始状态** `openDialog{cls,selects,enhancedTrigger,buttons}`（在动作点击后 500ms 采，即宿主刚建好弹窗、我们还没写入时的样子）。
  - **选择器写回结果** `lastPickerWrite{applied:'ok'|'mismatch',target}`：我们的目标书选择器往宿主 `<select>` 写值后立刻回读；`mismatch` = 写没进去（宿主确认时读到空值 → 静默失败）。
  - `restoreRuns` + 手势里的 `restores`：点击期间“隐藏选项被放回去”发生了几次（真机日志里是 0↔69 抖动）。
  - 手势 `selects`: `editor 139→208/global 138→207/det 69→0` —— 宿主处理器读取两个 `<select>` 期间它们有没有被我们改动。
  - `nativeUnresolved[]`：行内点到了控件但**识别不出来**的点击（宿主改版/换语言时会出现在这里，短报告 `错误` 行显示 `漏识别N`）。
  - 遮挡来源区分：`probeObscuredBy: none|self|foreign`，命中点分 `:own/:self/:foreign`；**自家面板压在列表上不再算“遮挡”**。短报告写成 `遮挡自家` / `遮挡外部`。
  - 真机日志里 `ctxWorlds=-1`（ST 1.19 的 ctx 里没有 `world_names`）→ 增加兜底来源并记录 `ctxWorldsSource`（`ctx.world_names` / `global.world_names` / `getWorldInfoNames`）。
  - 宿主弹窗内的点击不再记成“覆盖”（`area=dialog`），避免误报。
- 缓冲区：快照 4 → **8**（三次动作 × 2 张不再挤掉第一组）；`trace` 24 → 40、`highlights` 12 → 18（`native-gesture` 行很密）。
- 判读：
  - `dialog.start.dialogSelects[0].value === ''`（或 `inRange=false`）→ 宿主确认时没有有效目标书，**动作静默失败**，条目不会出现在任何书里；配合 `lastPickerWrite.applied=mismatch` 即坐实是选择器写回失败。
  - `dialog.start.dialogSelects[0].value` 有值 + `lastPickerWrite=ok`，但目标书里没有条目 → 问题在宿主写入侧（或写入的书不是你以为的那本：看 `currentBook` 与目标值哈希）。
  - 行级动作：`rowSetChanged=0` 且 `rows=25→25` 才是“真的没变”；若 `rowSetChanged=1` 而行数不变 → 换了一行，不是没反应。
- 验证：单测 247/247；`native-editor-titles` 12/12、`native-picker-window` 44/44；临时探针在 mock 宿主里覆盖了四类情形（普通动作、宿主弹窗确认、自家面板遮挡、无法识别的行内控件），字段值符合预期。

### 事件序列取证：按下→抬起→点击三段是否齐全（2026-11-28 · v2.35.122）
- 要回答的问题变成反过来的：“点了没反应”到底是**浏览器没派发点击**，还是**派发了但打在别的东西上**，还是**宿主收到了却不做事**。前两版只记录了“点击之后发生了什么”，缺的就是这一段。
- 新增（全部只读：不 `preventDefault`、不 `stopPropagation`、不移动节点）：
  - `nativeGestures[]`（保留最近 6 次）+ `nativeGestureSeq`：每次在世界书区域按下鼠标都留一条记录，字段是 `sequence`（`down>up>click` / `down>up>NO-CLICK` / `down>up>retargeted>NO-CLICK` / `down>NO-UP`）、`down`、`up`、`click`、`miss`。
  - 每段都带时间戳、`trusted`（是否真实用户操作）、`composedPath` 长度、目标描述（`tag.class` 最多 3 层祖先）。`click.bubble` 表示点击是否冒泡到 document 底部（`0` = 被 `stopPropagation` 截断），`click.prevented` 在**冒泡阶段**读，才是宿主 `preventDefault` 之后的真值；`pointerdown` / `pointerup` 也各补一条冒泡阶段的 `preventedAfter`。
  - `up.downConn`：按下时那个节点在抬起时是否仍在文档里（`0` = 宿主中途重渲染把它换掉了，这类点击永远不会触发）。
  - `up.listSame` / `click.listSame`：`#world_popup_entries_list` 是否还是同一个节点（`other` = 列表被替换，点击落在旧树上）。
  - **覆盖层判定**：按下的点若命中的不是世界书节点（例如浮层压在按钮上），记录仍然会生成——`down.area=by-point`、`down.beneath=被盖住的真实按钮`、`down.covers=1`、`down.hit=…:foreign`。旧逻辑只看事件 target，这种情况下整次点击会**完全不留痕**。
  - 动作结果补 1s 结算窗 `settled`：`listMutations / rowsAdded / rowsRemoved / listReplaced / toast / select2 / detached / ctxWorlds / errorsGained`，另加 500ms 时的 `globalOptionsBefore→After`、`detachedBefore→After`、`ctxWorldsBefore→After`、`errorsGained`（非 0 = 宿主处理器跑了但抛错）、`gestureSeq`。
  - `collectNativeEntryDiagnostics()` 改为**分段采集**：时间、分组、弹窗、渲染路径、列表、select、上下文、动作、手势各段独立 try/catch，失败写进快照的 `errors[]` 并置 `partial:true`，不再整段丢失；渲染段新增 `renderPath`、`compatDropdownScript`、`surfaces{bothSelects,popupAndWorldInfo,…}`；列表段新增 `actionButtons{total,visible,hidden,classes}`（只统计复制/转移/删除），探针改为**优先挑动作按钮**（`probeKind=action`），并新增 `probeStyleChain`（按钮到列表 4 层的 `pointer-events/visibility/opacity/z-index/position/overflow` + `inert`/`aria-hidden`）、`probeHitPoints`（中心/左上+8/右下−8 三点命中）、`probeObscured`、`probeInert`、`detachedGlobal`/`detachedEditor`。
- 惰性创建：`pointerup` / `pointercancel` / `click` / 冒泡阶段监听器都**只在第一次在世界书区域按下时**注册（启动阶段一个都不建），观察器只在真正的动作点击里建、1s 后断开。所以宿主 observer 顺序与 `wiDrawerObserver` 契约不受影响。
- 判读方法（一条一条对号）：
  - `sequence=down>up>NO-CLICK` + `down.preventedAfter=1` → 有代码在 `pointerdown` 上 `preventDefault`（宿主或别的插件），点击根本没派发。
  - `sequence=down>up>NO-CLICK` + `up.downConn=0` → 按下后节点被重渲染换掉（可能是我们恢复隐藏选项触发的重绘），点击自然消失。
  - `sequence=down>up>click` + `click.bubble=0` → 点击派发了，但被中途 `stopPropagation` 吃掉了。
  - `down.covers=1`（`beneath=…`）→ 有浮层压在按钮上，点的是浮层，不是按钮。
  - `probeObscured=1` 或 `probeStyleChain` 里出现 `pe=none` / `vis=hidden` / `op=0` / `inert` → 静态不可点（遮挡或不可交互）。
  - `sequence` 三段齐全 + `changed=false` + `listMutations=0` + `toast=0` + `errorsGained=0` → 事件与命中都正常，宿主自己的处理器没做事（问题不在插件侧，或在目标书候选上：看 `detachedBefore→After` 与 `globalOptionsBefore→After` 是否变化）。
  - `errorsGained>0` → 宿主处理器抛错，错误正文在报告 `errors` 里。
  - 短报告“原生条目”行新增 `动作钮可见/总数`、`遮挡0/1`、`事件down>up>click`、`覆盖1`；`错误` 行新增 `采集缺段N`。行数仍是 14 行。
- 验证：单测 247/247；`native-editor-titles` 12/12、`native-picker-window` 44/44；另用临时探针在真机 mock 宿主里跑了四种情形（真实点击 / 抬起前节点被移除 / 浮层覆盖 / 宿主取消 pointerdown），字段与判定一致。

### 诊断再扩大：点击后 DOM 变化、提示条、select2、展开态（2026-11-28 · v2.35.121）
- 新增（只记录，不改行为）：
  - **点击后 600ms 的 DOM 变化**：`domAdded` / `domRemoved`（只记 `tag.class`，最多 4 条）。可区分“宿主弹了选择器又关掉”与“宿主毫无反应”。
  - `toast`：点击后是否出现酒馆提示条（成功/失败反馈信号）。
  - `select2Open`：点击后是否有 select2 下拉打开（判断目标书选择器是否走 select2）。
  - 快照新增 `expandedRows`（当前几行处于展开态）与 `drawerOpen`。
  - 行识别三路合并 + `rowDetection{withUid,worldEntry,directChildren,listChildTags}`，未知 ST 版本也能读懂。
- 修正两处自身隐患：
  - 计时器与观察器在页面销毁后可能抛错 → 500ms 回调加 `document` 存在性判断 + try/catch；
  - 点击埋点此前对**所有**世界书区域点击生效，会连带我们自己的触发器一起建观察器（打乱了宿主 observer 顺序、破坏测试契约）。现在只在**看起来像条目动作**时启用：class 含 `copy|move|transfer|duplicate|trash|delete`，或文字/标题含 `复制|转移|删除|移动`。
- 验证：单测 247/247；`native-editor-titles` 12/12、`native-picker-window` 36/36。

### 探针不再假设容器与操作顺序（2026-11-28 · v2.35.120）
- 用户约束：无法保证反馈者的操作顺序（可能展开过条目、可能中途切别处），只保证“点了复制和转移，然后打开诊断”。
- 修复（`src/native-filter.js`）：
  - 点击监听不再只认 `#world_popup`：改为 `#world_popup / #world_popup_entries_list / #WorldInfo / #world_info` 任一容器；trace 记录 `host=` 说明命中哪个容器。
  - 行数统计不再只认 `.world_entry[uid]`：`uid → .world_entry → :scope > div` 三级回退，避免某版本读成 0。
  - **点击瞬间就存一份快照**（`snapshotNativeEntryState("click-复制")`），再在 500ms 后存动作结果；不依赖条目是否展开。
  - `#world_popup_entries_list` 上挂 900ms 节流的 `MutationObserver`（childList/subtree/class/style）：展开条目、重渲染、删除都会触发快照（`list-change`）。
  - `collectNativeEntryDiagnostics()` 追加 `expandedRows`（当前有几行处于展开态）与 `drawerOpen`。
- 结果：快照环形 4 份 → 覆盖「打开 → 点击复制 → 点击转移 → 可能展开/关闭」整个序列；导出时即使界面已关，`nativeSnapshots` 里仍有当时的行数、按钮、命中归属与动作结果。
- 验证：单测 247/247；`native-editor-titles` 12/12。

### 行内按钮探针不再假设 ST 的行结构（2026-11-28 · v2.35.119）
- 用户纠正：问题在世界书**界面**的条目**行**上（不展开条目也有「复制 / 转移 / 删除」），不是打开某条条目。
- 之前 `collectNativeEntryDiagnostics()` 只认 `.world_entry[uid]`，若该 ST 版本的行不带 `uid`，就会误报 `rows=0`。
- 修复（`src/native-filter.js`）：
  - 行识别改为三路合并去重：`.world_entry[uid]` + `.world_entry` + `:scope > div`；新增 `rowDetection{withUid,worldEntry,directChildren,listChildTags}` 说明命中的是哪一路。
  - 新增 `rowShape`：前 2 行的 `tag.class` 结构（子元素与按钮，**只记结构与 class，不记文字**），未知版本也能看懂行里有什么。
  - 按钮选择器扩展：`button / .menu_button / [data-action] / [class*=copy|move|transfer|duplicate] / i.fa-solid / i.fa-regular / [title]`。
  - 短报告的原生条目行追加 `(uidN/entryN/childN)`，一眼看出行是靠哪条规则识别到的。
- 验证：单测 247/247；`native-editor-titles` 12/12。

### 原生条目诊断改成「现场快照」，长期使用后导出也不丢（2026-11-28 · v2.35.118）
- 用户情况：反馈者可能在酒馆里用了很久才复现，且**点完复制/转移后关闭条目界面，再打开插件面板导出**。此时 `#world_popup` 已关闭，实时测量全是 0。
- 修复（`src/native-filter.js`）：
  - 新增 `snapshotNativeEntryState(stage)`：在**条目界面可见时**采集 `collectNativeEntryDiagnostics()`，保留最近 4 份（`_diag.nativeSnapshots`）。
  - 触发点：`#world_popup` 一打开（`popup-open`）、以及每次点击动作结束后 500ms（`after-复制` / `after-转移`）。
  - 报告新增 `nativeSnapshots` 数组；`nativeEntries` 仍是导出时的实时值，两者并排给结论用。
  - `nativeActions` 环形从 6 提到 10，带 `changed` 判定。
- 判读：即使导出时条目界面已关闭，也能从 `nativeSnapshots[].hitOwnsButton / rowButtons / hitChain / detachedOptions / recentActions` 看出当时是什么状况。
- 验证：单测 247/247；`native-editor-titles` 12/12。

### 方案A：按原索引恢复 + 诊断再补强（2026-11-28 · v2.35.117，dev 与 main 同步）
- 方案A（顺序安全）：新增 `_globalDetachedIndex` / `_editorDetachedIndex`，detach 时记录 `<option>` 原索引；`restoreAllDetachedOptions()` 按索引**升序插回原位**（`insertBefore` 到 `select.options[index]`），不再 `appendChild` 到末尾。这样酒馆的「索引 ↔ world_names」映射不被打乱，风险与现状一致。
- 诊断补强（一次性采齐，避免再打扰用户）：`collectNativeEntryDiagnostics()` 追加
  - `probePointerEvents` / `probeDisabled`：探针按钮的 `pointer-events` 与禁用态；
  - `hitChain`：命中元素起向上 3 层的 `tag.class`（定位“谁盖住了按钮”）；
  - `listScrollTop / listClientHeight / listScrollHeight`：列表滚动与可视高度；
  - `stickyPointerEvents / stickyZIndex`：条目分组吸顶栏的指针事件与层级；
  - `rowCenterHit`：行中心点的命中元素，并标注是否属于该行（`:row` / `:foreign`）；
  - `popupRect / popupDisplay`：原生条目弹窗的位置尺寸与显示状态。
- 已有：`entryGroupsEnabled`、`decoratedByGroups`、`stickyHeadings`、`rowButtons`、`editorOptions/globalOptions/detachedOptions/ctxWorlds`、点击前后 `rows` 对比（`nativeActions`）。
- 验证：单测 247/247；`native-editor-titles` 12/12。

### 诊断新增「原生条目动作」专章（2026-11-28 · dev v2.35.116）
- 背景：用户反馈**原生世界书界面里，条目列表每行（不展开也有）的「复制 / 转移」点不动**。只给一次诊断日志机会，所以这版把相关证据一次性采齐。
- 新增 `collectNativeEntryDiagnostics()`（详细 JSON 的 `nativeEntries`）：
  - `entryGroupsEnabled`：**是否开启条目分组功能**；`decoratedByGroups`（列表是否被我们的 `weg-*` 装饰）、`stickyHeadings`（吸顶标题数量）；
  - `popupVisible` / `listPresent` / `rows` / `visibleRows` / `listClass`；
  - `rowButtons`：前 3 行各自的按钮清单（`class|标题文字`）——用来确认「复制/转移」按钮到底有没有渲染；
  - **命中归属探针**：取第一个可见行内按钮的中心坐标做 `elementFromPoint`，记录 `hitTag` / `hitClass` / `hitOwnsButton`。**这是判定“按钮被别的东西盖住”的决定性字段**；
  - `editorOptions` / `globalOptions` / `detachedOptions` / `ctxWorlds`：判断“目标书列表是否因被隐藏而缺失”。
- 点击行为对比：在 `#world_popup` 内点击时，记录点击前/后 500ms 的条目行数与选项数，写入 `_diag.nativeActions` 与 trace `native-entry:action,label=复制,rows=12->12,changed=0` —— **直接回答“点了有没有生效”**。
- 短报告新增一行 `原生条目 分组开/关 列表有/无行N 行按钮N 命中按钮|被X覆盖 已隐藏N 最近动作…`。
- 仅诊断，不改变任何交互行为。验证：单测 247/247；`native-editor-titles` 12/12。

### 原生条目按钮「点了没反应」的判定探针（2026-11-28 · dev v2.35.114）
- 用户提出另一种可能：不是“隐藏书导致目标缺失”，而是**点击本身没有反应**（事件没到宿主处理器）。
- 代码审计结论：插件内所有 `stopImmediatePropagation` 都只作用于自绘星标按钮（`.wbo-gr-pin-btn` / `.wbo-s2-pin-btn`）且带 `closest()` 守卫；`bindDrawerSafeBubbleGuard()` 也只绑在插件自己的浮层容器上，**没有绑到 `#world_popup` / `#WorldInfo`**。所以“被我们全局拦截”在代码上缺乏依据。
- 新增探针（仅 dev）：在 `#world_popup_entries_list` 上 capture 监听 `click`，记录 `native-entry:click,cls=<按钮 class 前 24 字>,label=<按钮文字前 12 字>`。
  - 报告里**有**这行 → 点击到达页面，问题在宿主处理逻辑或它依赖的列表；
  - 报告里**没有**这行 → 点击在到达条目列表前被吞（再去查其它脚本/上游监听）。
- 该探针只记录不发散，不进 `highlights`（避免占位），仍需配合 `native-entry:options-restored@popup-open` 一起读。
- 验证：单测 247/247。

### 老版本用户的原生「移动 / 复制」失效：判定与免打扰修复（2026-11-28 · v2.35.112）
- 背景：反馈者仍在用**旧 main（≈v2.35.16 及更早）**，且不希望被要求做诊断。
- 代码核对（`git show 0893235:src/native-filter.js`）：老版本同样使用 `_globalDetachedMap` / `_editorDetachedMap` **把 `<option>` 从 select 里摘掉**来隐藏世界书；而酒馆原生「移动 / 复制」的目标书列表正是从这些 select 读取。**被隐藏的书不在列表里 → 目标选不到 → 按钮“点了没反应”**。这与反馈一致，且与用户机器无关，只与“隐藏了多少书”有关。
- 修复（`src/native-filter.js`，v2.35.110 起，本版加强）：
  - `restoreAllDetachedOptions()` 把隐藏的 option 全部放回；
  - 触发时机从“点条目列表”扩展为：**原生条目面板（`#world_popup`）一打开**就恢复（`MutationObserver` 监听其 style/class），以及面板内任意 `pointerdown` 再兜一次；
  - 恢复后下一次同步会按规则重新隐藏，插件视图不受影响；trace 记 `native-entry:options-restored@popup-open|pointerdown`。
- 给运营/反馈者的口径（无需打扰用户）：**升级插件即可**，不需要跑诊断；临时规避办法是把「显示角色书」打开，被隐藏的书重新出现在候选里，移动/复制即可用。
- 验证：单测 247/247。

### 关键事件不再被 trace 环形缓冲挤掉（2026-11-28 · v2.35.111）
- 用户提问：让反馈者“先点复制/移动，再打开插件面板导出诊断”，还能不能记录到？
- 结论：能，trace 常驻内存、插件随页面加载就开始记录；但原来 `trace` 只保留最近 24 条，用户中间多点几次就可能把 `native-entry:options-restored` 挤掉。
- 修复（`src/native-filter.js`）：新增 `_diag.highlights`（最多 12 条，单独环形），凡 `native-entry:` / `drawer:` / `ball:` / `enh-sync:` 前缀的面包屑**同步写入**该列表，永不被普通 trace 挤出；详细 JSON 增加 `highlights` 字段。
- 验证：单测 247/247。

### 置顶身份脱离行 DOM、收藏分区统一、分开显示搜索独立（2026-11-28 · v2.35.108，待真机验收）
- 根因证据：参考仓库美化脚本 `handlePin` 写入自己的 storage 后 `closeDropdown(); openDropdown(originalSelect)`，确实重建整批行；写在行上的标记无法跨代。最近三份诊断的 count 随置顶增加而递减，不能据单条 count 推断“又回填增加”，该旧推论在本轮更正。
- `src/enhanced-script-pins.js` 只读脚本的确切 storage key，按原生 option 身份匹配文本、value+文本及旧键；空数组是取消置顶的权威状态，不回退到旧行标记。storage 不可用才读脚本控件。未采用“第一个标题前就是置顶”，因为宿主也会把普通选中项排前。
- 两种美化下拉统一优先级：脚本置顶裸行 > 已挂载全局区域 > 未挂载收藏块 > 原分组。收藏与脚本置顶互不写对方状态；同步回填也不能收回裸行。没有全局块时同样保持裸行。
- 数量规则：普通下拉 1–2 本挂载全局书裸显示、3 本起全局分组；全局下拉任何数量都进入全局分组。在全部、收藏、独立分组中均保留，折叠当前分组不隐藏全局区域。脚本置顶仍在全局区域上方。
- 收藏集合、挂载集合、脚本置顶集合均参与重渲染判定；「全部」显示收藏块，隐藏角色收藏给数量提示。单分组路径不再跳过首次收藏更新。点收藏/置顶不主动换 pill，胶囊记忆只保存最终选择。
- 用户后补授权：仅在「分开显示」中将全局搜索独立到下拉输入框，原挂载区 inline input 只读且不抢焦点，❌取消挂载后不唤起输入状态；切回模式/卸载会恢复属性。脚本下拉阻止自动聚焦，指针、触摸和 Tab 仍可明确进入搜索。
- 样式：美化下拉分组标题至少 15px、加粗、44px 高度与侧边线；说明文字保持次要层级，继承宿主颜色。
- 诊断：`enh-pin:rows/new/bare/store`、`enh-pin:misplaced=0`、`enh-pin:above=N,bare=N`、`enh-favorites:block/visible/visibleRows/collapsed`、`global-search:*`；global/editor 同步后均采阶段快照。键盘日志只记导航键或 `text`，不记录输入字符；折叠行按祖先统计。
- 独立只读审查确认当前分组修复无新增阻断；另外发现既有搜索面板键盘组合输入缺口及监听清理问题，进入后续独立审计，不混入本轮提交。真实 ST、Tauri/iOS 输入法尚未验收，自动化不代表 driver-accepted。完整测试证据见本条末尾补录与 `本轮材料/本轮修复/`。

- 提交前验证：node --test tests/*.test.mjs 247/247；formal-isolated-suite 下 native-picker-window 44、真实美化脚本 12、editor-titles 12、global-drawer 8，共 76/76 通过。日志 release-unit.log / release-browser.log；此前失败日志保留，最新全量通过。

### 置顶标记落到行上、__all__ 永远合法（2026-11-28 · v2.35.107，待验证）
- 用户报告（v2.35.106）：置顶书仍在全局分组下；点置顶跳到「★已收藏」。
- 诊断证据：`pinProbe: cls:pinned ×6`（探测正常）、`enh-globals:script-pinned-bare=3`（裸行移动**执行过**），但紧接着 `enh-globals:block=1,count=1,role=global,pinnedMounted=1` —— 说明**重渲染**又把它收进了全局块；`enh-pill:open=__pinned__,hasMemory=1,remembered=__all__` 说明保存的 `__all__` 被判为非法，回落到已收藏。
- 修复（`src/native-filter.js`）：
  - 置顶状态**写到行元素上** `data-wbo-script-pinned="1"`，并在收集与回填两处都以该属性为准；重渲染不会再把它当普通挂载行拖回全局块。`pinProbe` 追加 `dataset` 形态。
  - `validGroupIds` 永远包含 `__all__`：此前某次渲染没有显式分组时会丢弃它，导致“记住全部却开在已收藏”。
- **未验证**：仅通过单测 245/245 与 `native-picker-window` 36/36；真机行为待确认。

### 置顶在全局下拉也生效、点置顶不再跳收藏、↻ 改为从 GitHub 更新插件（2026-11-28 · v2.35.106，待验证）
- 用户澄清三点：① ↻ 要做的是**从 GitHub 更新插件**（不是页面刷新）；② 「全部 → 关闭 → 重开仍是全部」是他想要的行为，不要再改；③ 置顶书仍在全局分组里，且点置顶会跳到「★已收藏」。
- 诊断证据（v2.35.105 报告）：`pinProbe: cls:pinned ×6`（探测正常）、`enh-globals:block=1,count=3,pinnedMounted=3`（3 本置顶书全在全局块里）。
- 修复（`src/native-filter.js`）：
  - 置顶收集条件去掉 `!isGlobalPopover`：**全局下拉同样走裸行分支**；并在全局块插入后立刻把 `barePinnedOptions` 移到块**上方**（此前那段只有编辑器下拉才执行）。
  - `_wboOnPinChanged` 不再调用 `syncPopoverPinnedPill()`：点置顶不再切到「★已收藏」，只 `delete wboPopoverReady/wboPinSig` + 就地重建。
  - ↻ 按钮改语义：调用 SillyTavern 的 `POST /api/extensions/update`（`extensionName` 从自身 script 路径推导，形如 `third-party/worldbook-organizer`）；已是最新提示「已是最新版本」，否则提示「更新已下载，正在重载…」并 1.2s 后 `location.reload()`；失败提示截断的错误。
  - 新增 `showInlineHint()`：右下角的短提示条（2.4s 自动消失），不用 alert/modal。
- 另修（审查 agent 指出）：探测排除插件自己的星标（`.wbo-gr-pin-btn` / `[data-wbo-gr-pin]`），此前我们自己的 `is-pinned`/`aria-pressed` 会污染判定；`syncSpecialSections()` 回填时跳过 `barePinnedOptions`，避免置顶行被拖回全局块；收藏集合纳入渲染指纹 `pinSig`，收藏后浮层才会重建出「已收藏」块。
- **未验证**：以上均通过单测与既有浏览器用例，但真机行为需用户确认；不再默认“已修好”。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 置顶优先于已全局、刷新按钮补动作（2026-11-28 · v2.35.105，**未验证**）
- 用户指出：置顶与「已全局」同时成立时，置顶书仍被放进全局块。**这是优先级写反了**：原逻辑先判断 `isMounted`，置顶分支只在 `else if` 里。
- 修复（`src/native-filter.js`）：脚本置顶**优先**——`if (scriptPinned && !isGlobalPopover) barePinnedOptions.push(...)` 放在最前，其次才是 mounted。因此置顶书一律裸行显示在全局块上方。
- 刷新按钮：原来只重跑 `startNativeObservers()` + 对已打开浮层重跑增强；浮层关闭时等于什么都没发生。现在额外清除 `data-wbo-popover-ready` 标记，使下次打开时强制重新装饰，并记 `ball:rescan-done`。
- **未完成/未验证**：按用户要求不再默认“已修好”。本轮改动只做了代码与单测，需真机验证置顶位置与刷新效果。
- 已按 AGENT.md 派只读审查 agent 复核「置顶 vs 全局」优先级、已收藏块缺失、刷新无效三处（结论回来后并入）。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 置顶探测、已收藏块保底、隐藏收藏提示（2026-11-28 · v2.35.104）
- 用户反馈：① 脚本置顶的世界书依旧出现在「已开启的全局世界书」里；② 「全部」里没有「已收藏」分组，收藏一本角色书后它从原分组消失又没有收藏块，看起来像丢了；③ 建议收藏后给一个短暂提示再消失。
- 修复（`src/native-filter.js`）：
  - **置顶探测**：脚本的置顶标记在不同版本里不一致，改为多形态探测（`.gr-option-pin`/`.wbo-gr-pin-btn` 上的 `pinned`/`is-pinned`/`is-active`、`aria-pressed=true`、行上的 `is-pinned`、`data-pinned=1`），命中的形态记入 `_diag.pinProbe`（最多 6 条）并输出到详细 JSON —— 下次报告能直接看出该脚本用的是哪种标记。
  - **已收藏块保底**：只要 `pinnedBooks` 非空就创建该块（即使当前没有任何可渲染的收藏行），不再出现「收藏了却看不到任何收藏块」。
  - **隐藏收藏提示**：块内出现 `另有 N 本已收藏的书当前被隐藏（角色书显示已关闭或未在列表中）` 的说明行，解释“书去哪儿了”。
- 未完成（下一轮）：收藏动作后的「已收藏，已归入收藏分组」短提示行（占位 1.6s 后消失）；需要先确认置顶/收藏按钮的点击路径再插入，避免又和宿主抢 DOM。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 采纳第二份诊断意见 + 悬浮球加「刷新」+ AGENT.md 补章（2026-11-28 · v2.35.103）
- 依据：`文案编写/世界书分组/其他agent诊断功能意见.txt`（针对 v2.35.101 的 14 条盲区）。
- 已采纳：
  - 意见 1/7（consistency 与 dom 在关闭后全 0、无法解释）：`diagConsistencyCheck()` 增加 `sampledFrom: live|stage:<名>`，关闭态自动回落到最后一份打开态快照，并输出 `mismatchDetail`（含期望与实际）。
  - 意见 4/5（隐藏原因不明）：阶段快照新增 `hiddenBySearch / hiddenByPin / hiddenByDupe / collapsedRows`，把 `hiddenRows` 按原因拆开；快照函数支持第三个参数 `reason`。
  - 意见 10（错误捕获不全）：补 `unhandledrejection` 监听，记作 `promise: …`。
  - 意见 2（阶段名不全）：现有 `editor-rendered` / `global-rendered` / `search`，并支持 `reason` 标注触发原因。
- 用户新增需求：悬浮球内要有「点一下就刷新」的入口，免去进酒馆原生面板。
  - 已实现：悬浮球下方新增 `↻` 小按钮（`#wbo-quick-refresh`），点击即 `startNativeObservers()` 重新挂载 + 对当前打开的浮层重跑增强，并记 `ball:rescan`；带一次旋转动画反馈。
  - `AGENT.md`（外部通用 + 插件内）新增第 8 节「悬浮球必须带立即刷新」、第 9 节「阶段快照与隐藏原因必填」。
- 未采纳（记录理由）：意见 3（性能/帧率采样）成本高非当前瓶颈；意见 6（布局探针语义）已通过字段名与 `stages` 对齐，暂不加边界矩形；意见 9（分级导出）当前 `traceTruncated` 已够；意见 12（抽屉顺序）已带 `@+时间`，需真机再验；意见 14（自动 diff）超出职责。
- 修复过程中的插曲：一次 PowerShell 行内改写把 `snapshotDiagStage` 打坏（`Unexpected token`），已用脚本重写该函数并单测确认恢复。
- 验证：单测 245/245。

### 已收藏块可展开、计数取总数、全部全局时文案强调（2026-11-28 · v2.35.102）
- 用户反馈：① 点「全部」里的「已收藏」标题会被强制跳到已收藏胶囊，无法就地展开/折叠；② 计数应写**收藏总数**（6），而不是只算非全局的（3）；③ 全部收藏都已全局时文案要强调“全部”。
- 修复（`src/native-filter.js`）：
  - 移除「点标题即切胶囊」的特例，恢复普通展开/折叠；并在「全部」视图下把收藏行放进该块（`favoritesBody`），因此展开就能看到书，不再空壳。单一分组胶囊下这些行回到各自分组。
  - 标题计数改为 `favoriteOptions.length + mountedAndPinned.length`（=收藏总数，与胶囊一致）。
  - 文案分两种：`其中 N 本已全局，显示在上方`；当 N 等于总数时改为 **`全部 N 本已全局，均已显示在上方`**。
- 测试：单测断言从「已收藏块在全部里为空」更新为「列出该书 1 行」（契约变更）。
- 已知未处理：全局下拉点「小人」后列表未即时刷新（v2.35.100 的 world_info 监听未覆盖这条路径，下轮单独处理）。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 诊断采纳外部审查意见（阶段快照 / 一致性校验 / trace 完整性）（2026-11-28 · v2.35.101）
- 依据：`文案编写/世界书分组/其他agent没看到项目内容只看了两份检测日志给出的意见…txt`（只读两份日志做的外部审查，17 条）。
- 已采纳并实现（`src/native-filter.js`）：
  - **阶段快照**（意见 1/2/9）：新增 `snapshotDiagStage()`，在 `editor-rendered` / `global-rendered` / `search` 等阶段记录 `rows/visibleRows/hiddenRows/popoverH/listHostH/panelH/scrollTop/pageScroll/sections/drawerOpen`，保留最近 8 条并输出到详细 JSON 的 `stages`。关闭后再导出也能看到“打开时到底是什么样”。
  - **一致性校验**（意见 6）：新增 `diagConsistencyCheck()`，对比 `pinned` vs `pinnedMounted`、`books` vs `rows`、`groups` vs `sections`、`collapsedMemory` vs 实际折叠数，并在 `mismatches` 里列出异常项。
  - **trace 完整性**（意见 15）：新增 `traceTotal` 与 `traceTruncated`，可区分“没触发”和“被裁剪”。
  - **运行状态**（意见 14）：新增 `runStats`（每类运行分别记 ok/skip/fail），与原有 `runs` 计数并存。
  - （已在 v2.35.100 完成）意见 13 相关：抽屉开关带时间戳 `drawer:open@/closed@`，下拉类型写入 `env.renderPath: enhanced-script:global|editor`。
- 未采纳（记录理由，避免以后重复讨论）：
  - 意见 3（每本书标题来源明细）：会显著增大报告体积且含书名风险，改为保留 `enh-titles` 汇总；需要时再按需临时开。
  - 意见 5（性能采样/帧率/内存）：成本高、噪声大，当前问题不是性能；如需再做独立开关。
  - 意见 17（自动 diff 上一份日志）：需要持久化历史报告，超出插件职责，改由人读 `stages` 对比。
- 验证：单测 245/245；`native-picker-window` 36/36（`coexist` 并发偶发超时，单独通过）、`native-editor-titles` 12/12。

### 全局下拉实时同步角色书显隐、已收藏块彻底隔离、诊断补下拉类型（2026-11-28 · v2.35.100）
- 用户反馈：① 全局下拉展开时点「小人」按钮切换角色书显隐，下拉里不同步，必须关掉重开；② 脚本全局下拉在「既收藏又属于某分组」的书上仍多出「已收藏」分组；③ 诊断想知道当前是全局下拉还是普通下拉。
- 修复（`src/native-filter.js`）：
  - 全局下拉绑定 `#world_info` 的 `change` + `MutationObserver(childList/selected)`：角色书显隐一变就重新 `enhanceCustomDropdownPopover(containerEl)`，trace 记 `enh-sync:world-info-changed`；观察器挂在 `containerEl._wboGlobalSyncObserver`。
  - 全局下拉里 `__pinned__` 分区块只在「★已收藏」胶囊激活时显示（`hidePinnedInGlobal`），其余胶囊一律隐藏，收藏书回到它自己的分组。
  - 诊断 `env.renderPath` 细化为 `enhanced-script:global` / `enhanced-script:editor`；`enh-pill:open` 增加 `sections=`、`pinned=`，一眼看出下拉类型与规模。
- 已知未处理：点脚本「置顶」偶尔关闭抽屉（宿主行为，需真机证据）；「角色世界书为 1」按用户要求搁置。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 已收藏不再多出一个分组、脚本置顶裸行、诊断弹窗文案与主次（2026-11-28 · v2.35.99）
- 用户反馈：① 已收藏的书若属于「文风」分组，仍会多出一个「已收藏」分组——原生行为应是**在原分组内置顶**；② 脚本置顶但未全局的书跑进了「已开启的全局世界书」，应像当前角色书那样**裸行显示在全局块上方**；③ 诊断弹窗要写明「可在 Discord 帖子反馈或私聊 niviskitten」，并把**下载详细诊断**做成显眼的主按钮；④ 点脚本置顶会关抽屉、要再点一次才展开。
- 修复（`src/native-filter.js` + `style.css` + `src/panel-settings.js`）：
  - 「已收藏」块的可见性改为按**胶囊 id**判断：只有「全部」与「★已收藏」显示，任何单一分组胶囊下都不显示（此前用 `isIsolated` 判断会漏，导致每个分组都多出一个块）。
  - 新增 `barePinnedOptions`：脚本置顶但**未全局**的行，插到「已开启的全局世界书」块**之前**裸行展示（与当前角色书同层），trace 记 `enh-globals:script-pinned-bare=N`。
  - 诊断菜单：`下载详细诊断` 移到首位并加 `is-primary`（强调色描边+底色+加粗），备注改为「反馈请发到 Discord 帖子，或私聊 **niviskitten**；诊断不含任何书名 / 角色名」。
- 已知未处理：点脚本置顶偶尔关闭抽屉（宿主行为，守卫只覆盖下拉打开阶段）；「角色世界书为 1」按用户要求搁置。
- 验证：单测 245/245；`native-picker-window` 36/36（诊断用例改为断言 `dev` 在前、`is-primary` 与反馈文案）、`native-editor-titles` 12/12。

### 面板被自家清理关掉、已收藏块串组、脚本置顶书被搬走（2026-11-28 · v2.35.98）
- 用户反馈：① 点普通下拉，插件面板**秒关闭**（仅第一次）；② 「已收藏」分组在**所有**分组胶囊里都出现；③ 脚本自己置顶的书跑进了「已开启的全局世界书」分组；④ 全局下拉里角色世界书显示 1（已知，先不管）。
- 诊断证据：`drawer:popover-orphan=1` —— v2.35.97 的孤儿清理在宿主触发点击的**瞬时抖动**里把刚打开的面板关了。
- 修复（`src/native-filter.js`）：
  - 抽屉 watcher 改为**只观测不动作**：延迟 250ms 复查仍关闭时只记 `drawer:popover-orphan=1`，不再调用 `closeAllOpenWorldDropdowns()`（面板秒关的元凶）。
  - 「已收藏」块只在「全部」与其自身胶囊显示：非胶囊视图（`isIsolated`）下加 `wbo-dd-group-hidden`，不再在每个分组里出现空块。
  - 脚本置顶的书不再被搬进全局块：行上带 `has-pin` 且含 `.gr-option-pin.pinned/.is-active` 时视为脚本置顶，跳过收集，保持在脚本给它的位置。
- 关于「角色世界书为 1」：用户已定位为此前全局启用过角色书、之后又隐藏角色书显示导致，确认**先不处理**。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-global-drawer` 8/8。

### 世界书抽屉全程监控 + 孤儿面板自动清理（2026-11-28 · v2.35.97）
- 用户反馈（v2.35.93 报告）：点全局位置 → 抽屉被关，但插件下拉**残留**在那里；并问诊断有没有监控抽屉。答：之前只在「打开下拉时」临时装了守卫，**没有全程监控**。
- 修复（`src/native-filter.js`）：
  - 新增 `installDrawerWatcher()`，启动时对 `#WorldInfo` 的 class 做**整会话**观察：每次开/关都写 `drawer:open@+12.3s` / `drawer:closed@+45.6s`；
  - 抽屉从「开」变「关」后延迟 80ms 复查（避开「点开→宿主关→立刻重开」的瞬时抖动），若仍关闭且存在 `.gr-container-enhanced.open` / `#gr-global-dropdown-container.open`，记 `drawer:popover-orphan=1` 并 `closeAllOpenWorldDropdowns()` 清掉残留面板；
  - `startNativeObservers()` 启动时安装一次（幂等，`drawer._wboDrawerWatcher` 去重）。
- 验证：单测 245/245；`native-global-drawer` 8/8、`native-picker-window` 36/36。

### 已收藏视图的计数/内容/说明三处错位修正（2026-11-28 · v2.35.96）
- 用户反馈（v2.35.95）：① 胶囊标 3 本、「已收藏」分组内却有 5 本；② 在「全部」里展开已收藏分组看不到任何书；③ 说明写「其中 2 本已全局，显示在上方」，但那 2 本实际仍显示在已收藏里。
- 根因：上一版为了让「已收藏」里也能关闭全局书，把 `mountedAndPinned` 追加进了已收藏列表，同时把计数改成 `favoriteOptions + mountedAndPinned`，但胶囊计数仍取非全局收藏数（3）；且已收藏分组体只在「已收藏」胶囊激活时填充，所以在「全部」里展开是空的。
- 修复（`src/native-filter.js`）：
  - 已收藏分组标题计数恢复为 `favoriteOptions.length`（只算真正列在该分组里的书），与胶囊计数一致（3/3）。
  - 「已收藏」胶囊激活时**不再**把已全局的收藏书塞进列表；那颗「已开启的全局世界书」块保持可见并留在上方，所以说明文字「显示在上方」成立，且仍可在上方关闭全局。
  - 在「全部」视图点击「★ 已收藏」标题时，直接切换到「已收藏」胶囊（并展开），不再展开一个空的分组体；trace 记 `enh-favorites:head-enters-pill`。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 手机窄屏设置面板按钮溢出修复 + HANDOFF 收尾（2026-11-28 · v2.35.95）
- 用户反馈：手机端设置面板变窄时「导出配置」「导入配置」文字溢出按钮；并要求 main 版删除诊断悬浮球。
- 修复（`style.css` `.wbo-modal-footer.wbo-pinned-footer`）：
  - 页脚改 `flex-wrap: wrap` + `gap`，按钮 `min-width:0 / max-width:100% / white-space:normal / overflow-wrap:anywhere`，文字在按钮内折行而不再溢出；
  - `<480px`：按钮字号与内边距收紧，隐藏 `wbo-spacer`，「完成」独占一行（`flex:1 1 100%`）保证可点。
- 文档：`HANDOFF.md` 更新 U8（阈值 ≥1 与命名，已解决）、U10（抽屉守卫两条路径，已缓解），新增「第三轮（v2.35.55 → v2.35.95）」章节；明确标注 **合并 main 前把 `DEV_QUICK_DIAG_BALL` 改为 false**。
- 验证：单测 245/245；`native-picker-window` 36/36（`coexist` 并发偶发超时，单独通过）。

### 单独空格问题不再追（已知限制）· 回退实验分支（2026-11-28 · v2.35.94）
- 用户决定：只在搜索框输入**一个空格**导致少量空行的情况不再投入修复（真实用户不会这样输入）。
- 处理：回退 v2.35.93 的「纯空白→自绘全量列表」实验分支，恢复为「空白视为无搜索、撤面板、交由宿主渲染」，避免留下一个意外的全量平铺行为。
- 保留的仍是纯诊断能力：`enh-search:raw=<长度>,tokens=<n>,ws=<0|1>` 与 `enh-metrics:rows,visible,hostH,panelH,pageScroll`、`dom` 里的像素/滚动字段——将来同类问题仍可直接读出数据。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 空格搜索不再留白 + 搜索/显隐/像素检测（2026-11-28 · v2.35.93）
- 用户补充：是**输入空格时**就出现几行空白（不是删掉空格后）；报告里只有 `key:Backspac`，说明空格那一下没有任何 trace，属于盲区。
- 修复（`src/native-filter.js`）：
  - `syncEnhancedSearchBlock()` 现在**无条件**记录输入状态：`enh-search:raw=<长度>,tokens=<n>,ws=<0|1>,role=…`；纯空白时追加 `enh-search:whitespace-restore`。
  - 纯空白输入时，除了撤面板，还在 `requestAnimationFrame` 与 120ms 后各做一次行级清理（宿主自己的过滤在我们之后执行，只在同步阶段清理会被它覆盖），确保不残留空白行。
  - 新增几何/显隐快照 trace：`enh-metrics:rows=,visible=,hostH=,panelH=,pageScroll=`。
  - `diagDomSnapshot()` 增加像素与滚动字段：`pageScrollTop`、`bodyScrollTop`、`popoverH`、`listHostH`、`searchPanelH`、`hiddenRowsInline`、`sectionHidden`——「页面被滚动」「列表被压成 0 高」「行被内联隐藏」这三类问题可直接读出。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12。

### 空白搜索词不再留下空行（2026-11-28 · v2.35.92）
- 用户验证（v2.35.91）：`enh-globals:char-book-pinned=1`、`enh-order:ph>charBook>globals>pinned>row>row>group>group` —— 当前角色书置顶与排列顺序均已正确；剩下「在搜索框敲一个空格 → 出现几行空白，删掉空格即恢复」。
- 原因：纯空白词被拆成 0 个 token，我们直接走「清空搜索」分支，但**宿主自己**已按空格过滤并隐藏了若干行，而我们的清理只撤掉面板，没有回收行级隐藏。
- 修复（`src/native-filter.js` `removeEnhancedSearchPanel()`）：撤面板的同时清理 `.wbo-enhanced-search-hidden`、`.wbo-pop-search-hidden`、`.gr-option-hidden` 及其内联 `display:none`/`hidden`，并清掉 `.wbo-enhanced-section-hidden` 与空态提示，列表立即复原。
- 关于「自动滚到视野后有小幅回弹」：那是 `edited-revealed` 的居中滚动被宿主的滚动恢复逻辑纠回，属于正常收尾，不影响可用性；若希望完全不动，可在设置里关掉自动滚动（后续可加开关）。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 当前角色书定位改从宿主上下文取 + 顺序指纹 + AGENT.md 补全（2026-11-28 · v2.35.91）
- 用户 v2.35.90 诊断：`enh-globals:char-book-pinned=0` —— 两条查找路径（分类 `charOwners`、行文本匹配）都没命中，所以当前角色书仍未置顶。
- 修复（`src/native-filter.js`）：
  - 优先直接从宿主上下文取绑定书：`getHostContext().characters` 里当前角色（`currentChatCharName()`）的 `data.extensions.world`；取不到才退回分类 `charOwners`。
  - 行定位先走 `<option>` 值：按 option 的 `value` 直接找 `row.dataset.value`，避免行文本被改写后匹配失败；再退回 `resolveEnhancedRowMeta` / 前缀匹配。
  - 新增**顺序指纹** trace：`enh-order:ph>charBook>globals>pinned>group`（前 8 项），顺序类问题可被直接证明。
- `AGENT.md`（插件外通用 + 插件内同步）新增：
  - 「必须覆盖的检测面」清单表（版本/环境抖动/渲染路径/排列顺序/元素定位/可见性/视口/交互流/状态机/失败面）；
  - 「修复后必须交付重点检查清单」表格规范（检查项 / 操作 / 期望 / **判据**），没有判据不算完成；
  - 升级机制写死：同一现象连续 2 轮修不好 → 立刻引入另一个 agent 只读审查，材料给文件路径 + diff + 最近 3 份诊断。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12。

### 修复整页被滚动 + 快检/脚本与主题切换检测（2026-11-28 · v2.35.90）
- 用户反馈：v2.35.89 后**整个酒馆页面上移**、顶栏跑出视口无法点击（必须刷新），以及「当前角色世界书又按原名显示」。
- 根因：`editedRow.scrollIntoView()` 会连带滚动**整页**（行不在可滚容器内或宿主布局用 body 滚动）。
- 修复（`src/native-filter.js`）：改为只操作浮层自己的滚动宿主——测量行与宿主的 rect，仅在行超出可视区时按 `scrollTop += delta` **居中**，绝不调用 `scrollIntoView`。
- 诊断增强：
  - 短报告新增 `快检` 行：`角色书名正常/异常N`、`全局块=1/0,count,pinnedMounted`、`脚本稳定/切换记录`、`主题切换N`；
  - 新增 `scriptFlips`（美化脚本开→关→开的带时间记录）与 `themeFlips`（主题切换的哈希记录），详细 JSON 一并输出；
  - `isEnhancedScriptActive()` 与主题读取处都会写这两个历史，因此「先关后开后关」能被检出。
- 测试：诊断短报告行数上限从 12 放宽到 14（新增快检行）。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12。

### 当前角色书置顶、编辑书滚动到视野、AGENT.md 通用约定（2026-11-28 · v2.35.89）
- 用户澄清需求：①「当前角色世界书」应固定置顶（不是被编辑的那本）；② 选中另一本开始编辑时，希望**滚动到它**（保留在原分组原位，不搬走）；③ 询问无脚本路径是否有同样问题；④ 把「诊断 + 悬浮球 + 反复修不好就换 agent」写进所有插件的通用约定。
- 诊断证据（v2.35.87/88）：`enh-globals:current-moved=1|0` 不稳定，且搬动的是「正在编辑的书」，与用户期望相反。
- 修复（`src/native-filter.js`）：
  - 拆成两件事：**当前角色书**（按 `currentChatCharName()` + `meta.charOwners` 定位）移到占位行下方置顶 → trace `enh-globals:char-book-pinned=1|0`；
  - **正在编辑的书**不再搬离原分组，改为 `scrollIntoView({ block: "center" })` 让它出现在视野 → trace `enh-globals:edited-revealed=1`；
  - 占位行文案仍同步为书名（`enh-globals:placeholder-titled=1`）。
- 无脚本（Select2）路径：已有独立的 `__current_char_book__` 置顶块逻辑，不需要同样修补；本轮未改动该路径。
- 新增 `F:\MyAiProject\01-酒馆-ST\插件与工具\AGENT.md` 并复制到本插件根目录：约定「诊断必须包含 env(含宿主版本)/counts/flags/actions/ui(带时间戳)/trace/errors/dom/runs」「必须内置 dev 悬浮球（单击详细、双击简短，main 关闭）」「同一现象 2 轮修不好立刻引入另一个 agent 只读审查」「回复必须给验证结果」。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12。

### 当前书「移动」到最顶（不是复制）+ 更宽松的行匹配（2026-11-28 · v2.35.88）
- 用户 v2.35.87 反馈：当前角色世界书仍在「已收藏」下方，且「选择以编辑」没被替换。诊断里 `enh-globals:placeholder-titled=1` 说明我们改的是**另一行**占位，不是脚本显示的那行。
- 修复（`src/native-filter.js`）：
  - 找行改用 `resolveEnhancedRowMeta(row)?.realName || getOptionText(row)`，再用 `matchKnownWorldName()` 兜底前缀匹配，避免「名字对不上 → 什么都没动」。
  - 行为改为**移动**该行到 `children[placeholders.length]`（提示行正下方、所有块之上），不再另建行；trace 分 `enh-globals:current-moved=1|0`。
  - 占位行文案继续同步为 `meta.primaryTitle`。
  - `insertBefore` 的锚点为空时改用 `appendChild`（mock DOM 下 undefined 锚点会抛错）。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12。

### 占位行承担当前书名、诊断时间戳、dev 悬浮球（2026-11-28 · v2.35.87）
- 用户反馈：① 当前角色世界书又出现在「已收藏」下方，按脚本逻辑应当**替换**「选择以编辑」这一行而不是另起一行；② 希望 dev 版加一个悬浮球直接导出诊断（main 不需要）；③ 诊断里的操作要不要带时间。
- 修复（`src/native-filter.js`）：
  - 删除「额外置顶一行」的做法（`enh-globals:current-hoisted`）；改为把占位行的文案改成当前书名（有选中取选中，否则回退当前聊天角色绑定的书，用 `primaryTitle`），trace 记 `enh-globals:placeholder-titled=1`。列表里不再出现重复的当前书行。
  - `pushDiagUi()` 每条记录前加 `+123.4s`（相对页面加载的 performance.now），报告可直接按时间线读；环形缓冲 30 → 40 条。
  - 新增 `DEV_QUICK_DIAG_BALL`（当前 true）：右下角 🩺 悬浮球，单击导出**详细**诊断、双击导出简短版；`installQuickDiagBall()` 在诊断安装处调用，`main` 合并前把该常量改为 false 即可。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12。

### 全局下拉也登记全局胶囊 + 当前书置顶提到最前（2026-11-28 · v2.35.86）
- 用户 v2.35.84 诊断关键行：`enh-pill:open=__pinned__,hasMemory=1,remembered=__globals__,role=global` —— 记忆里存的是 `__globals__`，但 `validGroupIds` 在**全局下拉**里没有这个 id，校验失败后回退到容器旧状态（已收藏）。
- 修复（`src/native-filter.js`）：
  - `activeGlobalCount` 对全局下拉改用 `getActiveGlobalWorldSet().size`，两端都登记 `EDITOR_GLOBALS_GROUP_ID`（仍不登记 `★已收藏`，避免改变全局下拉初始分组）。
  - 「当前书置顶」重做：改为在**占位行归位之后**插入到 `children[placeholders.length]` 位置，因此一定紧跟「选择以编辑」下方、在已收藏说明与全局块之上；无选中值时回退到当前聊天角色绑定的书（`currentChatCharName()` + `meta.charOwners`）。
- 验证：单测 245/245；`native-picker-window` 36/36（`coexist` 并发下偶发超时，单独通过）。

### 已收藏说明行内联、行归位、全局下拉也带提示（2026-11-28 · v2.35.85）
- 用户反馈（SillyTavern 1.19 / Edge）：①「已收藏」展开后是空的，只剩一行说明；② 说明应在标题**同一行**、文案不要「在此可关闭」；③ 全局下拉里「既是已收藏又是全局」的书缺少小字提示；④ 询问无脚本（Select2）路径是否也有分组记忆问题。
- 修复（`src/native-filter.js` + `style.css`）：
  - 说明行改为挂在**分组标题内**的 `<span class="wbo-dd-group-note">`，文案 `其中 N 本已全局，显示在上方`；宽屏 `display:inline`（与标题同行），`<680px` 才换行。
  - 「已收藏」空掉的根因：`favoriteOptionHomes` 在构建分组前抓到的是扁平宿主，恢复时行被追加到分组**外面**。现在按 `meta.groupId` 找 `.wbo-pop-section[data-wbo-dd-group="…"] .wbo-pop-group-body` 归位，抓不到才用旧引用。
  - 全局下拉的「已开启的全局世界书」标题也加提示：`其中 N 本同时也是已收藏`。
  - Select2（无脚本）路径：分组只在 ≥3 本全局时才创建，且一旦创建 id 就已在合法分组内，因此**不存在**同样的记忆缺陷；恢复原阈值 `>= 3`，不改变无脚本用户的既有行为。
- 验证：单测 245/245；`native-picker-window` 36/36（`coexist` 用例并发下偶发超时，单独跑通过）。

### 记住「全局世界书」胶囊的选择（2026-11-28 · v2.35.84）
- 用户定位到：切到「全局世界书」分组后重开下拉会跳回「已收藏」，切其它分组正常。
- 原因：`EDITOR_GLOBALS_GROUP_ID` 只有在「编辑器下拉且 ≥3 本全局」时才被加入 `validGroupIds`；记忆里存的是这个 id，重开时被判为非法 → 回退默认。
- 修复（`src/native-filter.js`）：门槛改为该下拉存在 ≥1 本已全局书即登记该 pill（全局下拉不登记，避免改变其初始 pill 与滚动行为）。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 已收藏可关闭全局、说明行、提示行置顶（2026-11-28 · v2.35.83）
- 用户反馈（SillyTavern 1.19 / Edge）：①「已收藏」里无法关闭已开启的全局书；②「选择以编辑」跑到已收藏分组后面；③「已收藏」旁缺少「X 本已全局」的说明，看起来像空分组；④ 建议诊断里检测「既是全局又是收藏」。
- 修复（`src/native-filter.js`）：
  - 新增 `mountedAndPinned`：既是已收藏又是已全局的行。`★已收藏` 胶囊激活时把它们一并放进扁平列表，所以可以直接在这里关掉全局（离开该胶囊后归位到置顶块）。
  - `★已收藏 (N)` 的 N 现在包含这些书；并在列表顶部加说明行 `.wbo-dd-group-note`：「其中 K 本已全局，显示在上方；在此可关闭」。
  - 「选择以编辑」占位行在构建完所有块之后**统一移到最前**（倒序插入保持原有顺序），不再被置顶块/已收藏块挤下去。
  - 诊断：`enh-globals:…,pinnedMounted=K` —— 直接给出「既是全局又是收藏」的数量。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 分组记忆改为 DOM 级兜底 + 诊断（2026-11-28 · v2.35.82）
- 用户（TauriTavern / iOS，v2.35.80）：全局下拉切分组后重开仍回到「已收藏」；报告里 `enh-globals:block=1,count=6,role=global` 说明置顶块已正常。
- 原因排查：之前记忆只写在某个点击处理器里，若宿主脚本自己接管/重绑 pill 点击，记忆就写不进去，重开只能回默认值。
- 修复（`src/native-filter.js`）：
  - 记忆下沉到模块级 `rememberDropdownPill(role, gid)`；全局与编辑器各自独立字段（`globalPillGroupId` / `activePillGroupId`）。
  - 浮层容器上再加一层 **capture `click`** 监听：只要点到 `.wbo-dd-pill` 就写记忆，不依赖任何具体处理器。
  - 新增诊断：`enh-pill:open=<pill>,hasMemory=0|1,remembered=<pill>,role=…` 与 `enh-pill:remember=<pill>,role=…`，可确认“有没有记住/有没有读回”。
  - `isActiveGlobalName()` / `isGloballySelected()` 增加 `select.options` 兜底与 try/catch：参考脚本的模拟宿主里 `#world_info` 不是原生 select，之前会抛错导致整个增强中断（`coexist` 用例因此失败）。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 「选择以编辑」保持在最上、当前编辑书置顶（2026-11-28 · v2.35.81）
- 用户反馈：普通下拉里脚本自带的「选择以编辑」提示行被我们的「已开启的全局世界书」块挤到下面；正在编辑的那本书也没有置顶。
- 修复（`src/native-filter.js`）：
  - 记录占位行位置 `topAnchor`（`placeholders` 最后一个之后的节点），置顶块改为插到 `topAnchor` 之前而不是 `firstChild`，因此「选择以编辑」始终在最上面（与原生一致）。
  - 新增「当前编辑书置顶」：按 `#world_editor_select` 的当前 value 找到对应行，插到置顶块之前（也就是占位行下方第一行），并记 `enh-globals:current-hoisted=1`。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12。

### 全局下拉也有「已开启的全局世界书」置顶块（2026-11-28 · v2.35.80）
- 用户（TauriTavern / iOS）：全局下拉里既没有「已开启的全局世界书」分组，全局书也没有被顶到最上面；并提示可能与美化脚本自身的「置顶」功能冲突。
- 真正原因：这段置顶块的代码整体被包在 `if (!isGlobalPopover)` 里——**只对编辑器下拉生效**，全局下拉从来没建过这个块，与脚本的置顶无关。
- 修复（`src/native-filter.js`）：
  - 置顶块改为**两个下拉都建**：新增 `isActiveGlobalName()`，编辑器看 `editorActiveGlobals`、全局看 `#world_info` 中被选中的 option；命中行移入该块并插到列表最前面。
  - `syncSpecialSections()` 不再对全局下拉整体早退（只跳过「已收藏」扁平列表那段），保证置顶块在全局下拉里也参与显示/折叠，且任何 pill 下都在最上方。
  - 新增诊断面包屑 `enh-globals:block=0|1,count=N,role=global|editor`，下次报告可直接确认块有没有建、几本。
- 测试更新：全局下拉用例改为断言「置顶块在最前 + 首行是全局书」；编辑器 pin 按钮用例选择器从 `> .gr-option` 改为后代选择器（行已移入分组容器内）。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12、`native-mobile-picker-lifecycle` 23/23（其中一条并发下偶发超时，单独跑通过）。

### 全局下拉重开时优先使用保存的分组（2026-11-28 · v2.35.79）
- 用户（TauriTavern / iOS）：关闭全局选择框再打开，又默认回到「已收藏」。
- 诊断证据：每次重开 `ui` 里紧跟 `down:button.wbo-dd-pill.is-pinned-all`，即活动 pill 仍是「已收藏」；`trace` 显示搜索面板正常。
- 原因：全局下拉重开时 `containerEl` 被复用，`_wboPopState.getActivePillId()` 仍返回创建时的「已收藏」，而它在优先级里排在记忆之前，把用户选择覆盖掉。
- 修复（`src/native-filter.js`）：优先级改为 **保存的分组 > 容器旧运行态 > 首次默认「已收藏」**；并且首帧渲染不再把默认值写入记忆（仅当尚无记忆时初始化）。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 美化脚本下拉里始终显示「已开启的全局世界书」置顶块（2026-11-28 · v2.35.78）
- 用户澄清：装美化脚本后，**已设为全局的世界书没有置顶**，也没有原生那种「已开启的全局世界书」分组（原生/无脚本时两者都有）。
- 原因：增强浮层里这个置顶块的门槛是 `mountedGlobalOptions.length >= 3`（早前为减少干扰定的），只有 1–2 本全局书时整块不渲染，全局书就散落在各自分组里。
- 修复（`src/native-filter.js`）：门槛降到 `>= 1`，标题改为与原生一致的「已开启的全局世界书 (N)」，仍固定插在列表最前面（在「已收藏」之前），且这些书只出现在该块里（不进原分组、不进扁平收藏）。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12（其中一条 Select2 标题用例在全量并发时偶发超时，单独跑通过）。

### 全局下拉也走自绘搜索结果（2026-11-28 · v2.35.77）
- 用户反馈（TauriTavern 2.4.0 / iOS）：搜索后结果**仍按分组显示**；诊断 `trace` 为空，说明自绘面板在全局下拉里被 `syncEnhancedSearchBlock()` 开头的 `if (isGlobalPopover) return;` 直接挡掉。
- 改动（`src/native-filter.js`）：
  - 移除该早退：全局下拉搜索同样使用自绘面板（`enh-search:…,role=global`）。
  - `pickableNames()` / `searchSelectEl()` 按角色取值：编辑器看 `#world_editor_select`，全局看 `#world_info`。
  - 全局下拉的行是「是否全局启用」的开关：点击行改为 **toggle** `option.selected` 并 `trigger("change")`，面板保持打开以便连续勾选，行首显示 `✓`（`.wbo-esp-check`，`.is-on` 加粗）。
  - trace 增加 `enh-panel:toggle`。
- 测试：`mobile global dropdown handles direct option rows without native search` 改为断言自绘面板（清理搜索词后再做宽度/展开断言）。
- 验证：单测 245/245；`native-picker-window` 36/36（`coexist` 用例在全量并发时偶发超时，单独跑通过，属既有 flake）。

### 搜索后点 pill 面板被关：保住焦点（2026-11-28 · v2.35.76）
- 用户反馈（TauriTavern 2.4.0 / iOS 440×860）：搜索结束后点插件面板（如切换分组）时下拉面板直接关闭。`ui` 日志顺序证实：`down:input.gr-search-input` → `search-blur` → `down:button.wbo-dd-pill`，即**点 pill 使搜索框失焦**，宿主的 blur 逻辑先关掉浮层。这也解释了早前「点搜索框秒关、输入法残留」的同类现象。
- 修复（`src/native-filter.js`）：
  - `createDropdownFilterBar()`：pill 条上 capture 监听 `pointerdown` / `mousedown`，命中 `.wbo-dd-pill` 时 `preventDefault()`——点击前保住焦点，`click` 仍会正常触发。
  - `enhanceCustomDropdownPopover()`：容器上 capture 监听 `pointerdown`，命中 `.wbo-dd-pill` / `.wbo-dd-group-head` / `.wbo-s2-pin` 时 `preventDefault()`（排除 `input/textarea`，也**不拦行选择**，避免影响移动端滚动）。
- 说明：搜索框失焦记录（`search-blur`）仍会出现于用户主动收起键盘/点外部，但已不会由插件自身的控件触发。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-mobile-picker-lifecycle` 23/23（59/59）。

### 全局下拉记住分组 + 分组条滚动不再顶歪（2026-11-28 · v2.35.75）
- 用户反馈（TauriTavern 2.4.0 / iOS）：全局下拉切到别的分组后重开又回到「已收藏」，没记忆；分组条出现滚动条把胶囊挤高、且美化脚本里看不到滑块。
- 修复（`src/native-filter.js`）：
  - 分组记忆**按下拉分开**：新增 `_dropdownMemory.globalPillGroupId` / `globalPillMemorySet`；全局下拉读写的自己的记忆，编辑器下拉继续用 `activePillGroupId`（此前全局点击会写进共享字段，导致编辑器下拉被污染、单测 `flat favorites fill only while its pill is active` 失败）。首次打开全局仍默认 `★已收藏`，之后恢复上次选择。
- 修复（`style.css` `.wbo-dd-filter-bar`）：`overflow-x:auto; overflow-y:hidden` + `scrollbar-width:thin` + 自定义 6px 圆角滑块（WebKit 与 Firefox 都可见），`scrollbar-gutter:stable` 预留滚动条空间，子项 `flex:0 0 auto`。这样横向滑动时胶囊行不再被顶歪，也不会出现「看不见的滚动条」。
- 待办（记入 HANDOFF）：用户提出的「全局下拉打开时把已全局的书置顶并展开该分组」尚未实现——尝试强制展开 `dropdownCollapsed[__pinned__]` 会改变用户折叠记忆并打破现有单测，需要单独设计（倾向只在「首次打开且该分组为空视图」时临时展开）。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 抽屉守卫挂到增强浮层的全局下拉（2026-11-28 · v2.35.74）
- 用户 v2.35.73 反馈：搜索正常了，但「第一次点全局世界书框关闭抽屉」再次出现。
- 诊断证据：`ui` 里有 `down:div.gr-select2-display inDrawer`，但 trace 里**没有** `drawer:kept-open` —— 说明守卫没装上。原因：之前只挂在 Select2 的全局下拉（`enhanceOpenGlobalDropdown`），而该用户走的是**美化脚本浮层**里的全局下拉（`role=global`，由 `enhanceCustomDropdownPopover` 处理），是另一条路径。
- 修复（`src/native-filter.js`）：
  - 新增模块级 `installDrawerOpenGuard()`：记录指针是否落在抽屉内，`#WorldInfo` class 变化 + 打开后 30/120/260ms 三次检查，被收起则恢复一次（`drawer:kept-open@…`），返回 `dispose`。
  - `enhanceCustomDropdownPopover()` 检测到 `role=global` 时安装该守卫（`containerEl._wboDrawerGuard`），重复打开先 dispose 旧的。
  - `closeAllOpenWorldDropdowns()` 遍历 `[data-wbo-popover-role]` 释放所有守卫，避免监听泄漏。
- 验证：单测 245/245；`native-global-drawer` 8/8、`native-picker-window` 36/36。

### 面板回归原位、配色交还宿主、搜索不认 pill（2026-11-28 · v2.35.73）
- 用户 v2.35.72 反馈：黑底蓝字；面板浮起来盖住 pill 条；切分组后结果消失（别的分组的书看不到）。
- 诊断证据：`enh-panel:mount=in-flow` + `enh-panel:box=590,225,520` —— 明明是就地挂载，却仍被写上了 fixed 的内联定位；`matches=0` 是我按 pill 过滤造成的。
- 修复（`src/native-filter.js` + `style.css`）：
  - `positionEnhancedSearchPanel()`：`is-in-flow` 面板直接清空 `position/left/top/width/maxHeight/z-index/visibility/opacity/display` 内联样式并返回，只记 `enh-panel:box=in-flow,<高度>` —— 不再遮挡 pill 条。
  - 配色不再从 `.gr-option` 反抄（那会抄到深底或链接蓝）：就地模式清空 `background/color/fontSize/border/boxShadow`，由 `.is-in-flow` 规则 `background: transparent; color: inherit` 继承浮层配色；标题/副标题/分组标签用 opacity 降级。
  - 搜索恢复为**全局**：移除按 `activePillGroupId` 过滤结果的逻辑（pill 只影响非搜索态列表），符合「搜索应覆盖全部分组」。
- 验证：单测 245/245；`native-picker-window` 36/36（用例改为：切到剧情 pill 后结果仍为 3 行、分组标签仍含「文风」）、`native-editor-titles` 12/12。

### 面板跟随宿主配色 + 搜索中可切分组（2026-11-28 · v2.35.72）
- 用户反馈（v2.35.71）：面板终于可见，但**黑底白字**、与未启用脚本时的搜索样式不一致，且搜索中无法切换分组（原分组标签正常）。
- 改动（`src/native-filter.js`）：
  - **配色**：面板处于 `is-in-flow` 时读取宿主 `.gr-option`（取不到则容器）的 `getComputedStyle`，把 `background-color` / `color` / `font-size` 内联到面板上，跟随美化脚本当前配色；未取到背景时清除内联背景回落到主题变量。
  - **分组切换**：`renderEnhancedSearchPanel()` 现在按 `activePillGroupId` 过滤——`全部` 不过滤、`★已收藏` 只留收藏、单个分组只留该组；新增 `refreshEnhancedSearchForPill()`，在 pill 点击后（`syncSections()` 之后）重渲染面板，绕过「同词不重算」的缓存。
- 与无脚本用户：这段仍只在增强浮层执行；Select2 与手机选书面板未改。
- 验证：单测 245/245；`native-picker-window` 36/36（搜索用例新增：切到「剧情」后只剩 2 行且分组标签全为「剧情」，再切「全部」恢复 3 行）、`native-editor-titles` 12/12、`native-mobile-picker-lifecycle` 23/23（71/71）。

### 搜索结果面板改为「就地替换宿主列表」（2026-11-28 · v2.35.71）
- v2.35.70 诊断：`enh-panel:mount=body` —— 这个浮层挂在 body 上，不在抽屉子树里，所以 fixed + z-index 一直在赌层级；`box` 有尺寸却看不见就是被上层盖住。
- 方案：**不再浮层**。搜索时把面板作为普通流元素插到宿主列表原来的位置（`.gr-options-container` 之前），并把该列表 `display:none`；清空搜索时移除面板并还原列表显示。这样不存在 z-index / overflow / top-layer 问题，面板必然可见。
  - `ensureSearchPanel()`：优先 `containerEl.querySelector(".gr-options-container")` 的父节点挂载（`enh-panel:mount=in-flow`）；找不到才退回抽屉子树/body。
  - `removeEnhancedSearchPanel()`：还原被隐藏列表的 `display`，并移除 `wbo-enhanced-searching`（分组标题恢复）。
  - 样式新增 `.wbo-enhanced-search-panel.is-in-flow`（静态定位、自适应宽度、无阴影），浮层原样式保留给兜底路径。
- 与无脚本用户的关系：这条路径只在「检测到美化脚本浮层 `.gr-container-enhanced`」时才会执行；Select2 普通下拉、手机选书面板完全不受影响（`native-picker-window`、`native-editor-titles`、`native-mobile-picker-lifecycle` 全绿）。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12、`native-mobile-picker-lifecycle` 23/23（合计 71/71）。

### 面板挂进抽屉层、搜索时隐藏分组标题（2026-11-28 · v2.35.69→v2.35.70）
- v2.35.69 诊断：`enh-panel:box=590,225,520,98,rectOk=0` —— 面板在视口内、有高度，却看不见；`rectOk=0` 说明浮层几何退化（改走居中兜底）。结论：面板被**更高层**遮住，`<body>` 上的 `position: fixed` 会落在 `<dialog>`/顶层容器之下，z-index 无效。
- 修复（`src/native-filter.js` `ensureSearchPanel`）：挂载点改为 `containerEl.closest("#WorldInfo, dialog, .drawer, [role=dialog]")`，与浮层同层渲染，并 trace `enh-panel:mount=…,toplayer|body`。
- 「分组名残留」：v2.35.66 换成自绘面板时删掉了「搜索时隐藏宿主分组标题」的逻辑，于是宿主列表被它自己过滤成空、标题还留着。现在打开面板即给容器加 `wbo-enhanced-searching`（CSS 隐藏 `.wbo-pop-section > .wbo-dd-group-head`），关闭面板移除。
- 诊断：`ime` 计数已在 v2.35.69 落地，本轮新增 `enh-panel:mount` 面包屑，便于确认层级。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12、`native-global-drawer` 8/8。

### 面板几何兜底 + 输入法/搜索框诊断（2026-11-28 · v2.35.69）
- 用户 v2.35.68 诊断：`enh-panel:matches=1,shown=1`（面板生成了）但界面仍大片空白 → 面板被放在视口之外或尺寸为 0。
- 修复（`src/native-filter.js` 的 `positionEnhancedSearchPanel`）：
  - 若浮层 `getBoundingClientRect()` 退化（宽<160 / 高<80 / 完全在视口外），不再用它定位，改为**视口居中**的 520px 面板；
  - 宽高与 `top` 都夹进 `visualViewport`，并显式写回 `zIndex/visibility/opacity/display`，避免被宿主样式压掉；
  - 新增 trace `enh-panel:box=left,top,width,height,rectOk,searchBox`，下次报告能直接看出面板落在哪里。
- 诊断扩展：新增 `ime` 计数（`compositionStart/compositionEnd/focus/blur/blurDuringComposition`），并在 UI 日志里记录 `ime-start` / `ime-end` / `search-blur`，用于验证「点搜索框秒关、输入法残留」这类问题；短报告新增一行 `输入法 组合a/b 失焦n(打字中m)`，宿主为 TauriTavern 时附带 `Tauri <版本>`。
- 关于「是否需要检测输入法」：不采集输入法名称（浏览器不提供，且属于隐私），只判断「打字过程中是否发生失去焦点 / 搜索框是否被移除」——这足以区分是宿主的 blur 逻辑关闭浮层，还是插件自己开的搜索控件被移除。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12。

### 面板加固（审查结论落地）+ 诊断补版本（2026-11-28 · v2.35.68）
- 独立审查（subagent）对 v2.35.66/67 的自绘面板列出 5 高危 / 6 中危；本轮把高危与可立即执行的中危全部落地（`src/native-filter.js`）：
  - **面板单例**：面板存在 `containerEl._wboSearchPanel`，同一容器二次 enhance 会先复用/重建，不再出现两块面板叠加。
  - **点击时序**：面板 `pointerdown` 做 `preventDefault + stopPropagation`（保住搜索框焦点，避免宿主 blur 先关浮层），拾取改在 `pointerup` 并保留 `click` 兜底。
  - **只列可选书**：命中先用 `#world_editor_select` 现存 option 过滤（隐藏组里的书会被 detach）；选不到对应 option 时**不清词、不关面板**，只记 `enh-panel:missing-option`。
  - **位置跟随**：`positionEnhancedSearchPanel()` 按「搜索框底边」定位并夹到视口内，监听 `window.resize`、`visualViewport.resize/scroll`、列表滚动宿主 scroll，软键盘改变高度也跟随。
  - **键盘**：面板打开时 `ArrowUp/Down` 在面板内移动高亮、`Enter` 选中、`Esc` 收起，不再打到看不见的宿主列表。
  - **清理**：`removeEnhancedSearchPanel()` 统一移除面板、解绑 `bindDrawerSafeBubbleGuard`、断开 watcher、移除所有监听；浮层从 DOM 移除时 watcher 兜底清理；`closeAllOpenWorldDropdowns()` 仍全局兜底。
  - **残留标记**：启动/打开下拉时清理旧版本遗留的 `[data-wbo-search-head]`、`.wbo-enhanced-search-hidden`、`.wbo-enhanced-section-hidden`、`.is-enhanced-search`（用户反馈的「分组名残留」）。
  - 选中后清词会派发 `input` 事件并调用 `_wboPopState.syncSections()`，避免「半过滤」状态。
- 诊断：`stVersion` 增加 `SillyTavern.version` / `#version_display` / `.versionDisplay` 兜底，并新增 `tauriVersion`（读 `__TAURITAVERN__`），短报告宿主行可显示 `TauriTavern 2.4.x` / `SillyTavern 1.19.x`。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12、`native-favorites-script` 6/6。
- 未采纳（记录在此，后续可做）：面板 owner 精确删除（目前按类名全局删除）、按 IP 的 120 条截断提示已加标题、IME composition 单测覆盖。

### 增强浮层搜索改为插件自绘面板（2026-11-28 · v2.35.66）
- 背景：连续多版都在和美化脚本的列表博弈（行被重建、高度固定、命中被藏），用户已多次遇到「搜索空白、滚到底才看到一本」。
- 方案切换（`src/native-filter.js`）：搜索时**不再改动宿主列表**，改为在浮层内自绘一个结果面板 `.wbo-enhanced-search-panel`（`position: fixed` 按浮层 rect 定位，`max-height` 取浮层高度与 70vh 的较小值）。
  - 数据源直接用分类结果（`searchableText`，含别名/备注/角色名），按 `primaryTitle` 排序，最多渲染 120 条；标题为 `搜索匹配到的世界书 (N)`，每行显示「角色名/别名 + 原名 + 原分组徽章」；无命中显示 `没有匹配的世界书`。
  - 点击某行：把 `#world_editor_select` 的值切到该书并触发 `change`，清空搜索框、收起面板，并记录 `enh-panel:pick`。
  - 清空搜索 / 关闭浮层即移除面板（`syncEnhancedSearchBlock` 的 0 token 分支），宿主 DOM 完全不受影响。
  - 删除了上一版的行隐藏/祖先解隐/高度释放/定时重套逻辑（全部失效路径），trace 精简为 `enh-search:searching,tokens` 与 `enh-panel:matches,shown`。
- 样式（`style.css`）：面板跟随 `--wbo-surface/--wbo-fg`，行悬停高亮，标题与原名同一行（手机端可折行），分组徽章右对齐。
- 验证：单测 245/245；`native-picker-window` 36/36（搜索用例改为断言自绘面板：标题计数、行数、分组徽章、点击选中、无命中空态、清空后移除）、`native-editor-titles` 12/12。

### 抽屉守卫补时机（2026-11-28 · v2.35.65）
- 用户 v2.35.64 的 `ui` 日志还原了现场：`down:div.gr-select2-display inDrawer` → `down:#gr-global-dropdown-container role=global` → 随后 `down:#WIDrawerIcon`，即**下拉刚打开的那一下**抽屉就被宿主的「外部点击关闭未固定抽屉」逻辑收掉。
- 原因：上一版的恢复守卫依赖观察 `#WorldInfo` 的 class 变化，但宿主这次收起发生在守卫安装之前的几十毫秒内，观察器接不到。
- 修复（`src/native-filter.js` 的 `enhanceOpenGlobalDropdown`）：打开下拉后 30 / 120 / 260ms 各检查一次，若抽屉已收起就直接恢复一次（`drawerKeptOpen` 保证每次打开最多一次），并记录 `drawer:kept-open@30|120|260` 便于核对；下拉关闭时清掉定时器。
- 验证：单测 245/245；`native-global-drawer` 8/8、`native-picker-window` 36/36。

### 搜索空白=滚动位置；抽屉守卫；界面交互日志（2026-11-28 · v2.35.64）
- v2.35.63 的诊断 trace：`enh-show:hits=2,hitH=74`、`hostH` 从 6355 缩到 1718 —— 说明命中行确实生成且可见，列表也只剩命中行。用户仍看到空白，指向**滚动位置**：列表保留了搜索前的 scrollTop，2 条结果在顶部、视口停在下方。
- 修复（`src/native-filter.js`）：应用到搜索结果后把滚动宿主 `scrollTop` 归零，并对首条命中的行做一次 `scrollIntoView({ block: 'nearest' })`。
- 抽屉被关（用户判断非原生，稳定复现且只在第一次）：全局下拉打开期间监听 `#WorldInfo` 的 class 变化；若「指针确实落在抽屉内部」且抽屉刚被收起，则恢复一次（每次打开最多一次），并在 trace 里记 `drawer:kept-open`。下拉关闭时移除监听。
- 诊断再升级：新增 `_diag.ui`（最近 30 条界面交互），记录 `pointerdown` / `keydown` 的**脱敏**描述——`tag#id.class`、`role=`、是否 `inDrawer`、书名的 6 位哈希；绝不记录书名/角色名正文。详细 JSON 增加 `ui` 字段。
- 验证：单测 245/245（`describeDiagTarget` 对 mock DOM 做防御，日志不得影响 UI）；`native-picker-window` + `native-editor-titles` 48/48。

### 搜索块排版 / 空态 / data-index 反查（2026-11-28 · v2.35.63）
- 用户反馈（v2.35.62，`renderPath=enhanced-script`）：命中结果里「搜索匹配到的世界书」跑到书名旁边、被压成竖排并带蓝色阴影；每个命中之间出现大段空白；无命中时整条仍是空白。
- 原因：宿主行是 flex 布局，我们的 `::before` 被当成并排的 flex item；另外只隐藏了 `.gr-option`，没隐藏「不含命中的整个分组」，分组空体留下了大段高度。
- 修复（`style.css` + `src/native-filter.js`）：
  - `[data-wbo-search-head]` 行改为 `flex-wrap: wrap`，`::before` 用 `flex: 0 0 100%` 独占一行，并显式 `white-space: normal` / `writing-mode: horizontal-tb` / 清除 `text-shadow`、`box-shadow`（蓝色阴影来自宿主 hover 样式）。
  - 不含命中的 `.wbo-pop-section` 整段加 `wbo-enhanced-section-hidden` 隐藏，不再留空白高度。
  - 命中 0 本时由插件插入 `没有匹配的世界书` 提示（`.wbo-enhanced-search-empty`）并隐藏所有分组；清空搜索时移除。
  - `resolveEnhancedRowMeta()` 增加 `data-index` 兜底（宿主行可能只有 index 没有 value），并保留 `data-value` 反查。
- 验证：单测 245/245；`native-picker-window` 36/36（增强搜索用例新增：空态提示出现、所有分区块被隐藏、清空后提示移除）。

### 搜索重套 + 行→option 反查 + 抽屉关闭说明（2026-11-28 · v2.35.62）
- 用户 v2.35.61 诊断结论：`enh-titles:titled=2,fileOnly=140`（142 行只有 2 行拿到标题）、`enh-live:optionsVisible=140,hitH=39`（命中行其实可见有高度）。
- 改动（`src/native-filter.js`）：
  - `resolveEnhancedRowMeta()` 增加最后一级兜底：用行的 `data-value` 回查 `#world_editor_select` 里对应 `<option>` 的真实书名。宿主脚本常常先建行、后填文本，这时行上没有任何名字可解析（142 行只套上 2 行就是这一情形）。
  - 搜索应用后再排一次重套（150ms）：宿主在我们处理完会重渲染列表并丢掉 class，导致「命中但仍看不见」；现在会在下一拍再套一次可见性，直到搜索结束（清空搜索时清掉定时器）。
- 诊断保持 `enh-titles` / `enh-live` / `enh-show` 三条面包屑，便于下次核对。
- 「点抽屉其它位置导致抽屉关闭」：属于酒馆原生未固定抽屉的行为（U10），不是本插件所为；插件只在下拉内部阻止冒泡（`bindDrawerSafeBubbleGuard`），点了抽屉空白区仍会被 ST 自身收起。要改需慎动原生交互。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 搜索命中却看不见：现场快照 + 祖先解隐 / 书名审计（2026-11-28 · v2.35.61）
- 用户 v2.35.60 的诊断 trace：`enh-search:matched=1,meta=139`、`enh-search:matched=2,meta=139` —— **匹配是成功的**，问题在命中行没显示出来；而报告在下拉关闭后才生成，`dom` 全为 0，看不到当时状态。
- 改动（`src/native-filter.js`）：
  - 搜索路径内新增现场快照 `enh-live:optionsVisible=…,hostConnected=…,hostH=…,secHidden=…,collapsed=…` 与 `enh-show:hits=…,ancestorUnhide=…,hostH=…,hitH=…`：报告关闭后生成也能看到搜索当时究竟可见几行、容器高度是否为 0。
  - 命中行兜底：自下而上清除祖先节点上的 `display:none`/`hidden`/`wbo-pop-group-hidden`/`wbo-dd-collapsed`；若列表容器高度为 0，清掉其 `display`/`max-height` 约束。
  - 书名审计：每轮统计 `enh-titles:titled=…,fileOnly=…,charFileOnly=…`——「只剩文件名」的行数、其中属于角色绑定行的数量，直接对应用户的「当前角色世界书显示原名」。
  - `syncEnhancedWorldOptionTitle()` 的标题兜底条件从「在角色组」放宽为「在角色组**或**被角色绑定」，覆盖书被移出角色组的情况。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12。

### 增强搜索匹配放宽 + 匹配明细（2026-11-28 · v2.35.60）
- 用户 v2.35.59 的诊断 trace 显示：`enh-search:searching=1,tokens=1,options=142` —— 搜索函数跑了、读到搜索词，但没有任何命中（142 行全被判为不匹配），所以没有搜索头、列表被宿主清空后就是空白。
- 改动（`src/native-filter.js` 的 `syncEnhancedSearchBlock`）：
  - 匹配改为三重 haystack：`meta.searchableText`、行名、**行原始文本**（`row.textContent`，含被隐藏的 `.wbo-orig-text`）。这样即使 meta 解析不到（option 文本被改写、行结构被宿主重建），也能按子串命中。
  - 新增面包屑 `enh-search:matched=N,meta=M`：下一次诊断可直接看出「命中几行、其中几行拿到了 meta」，据此判断是匹配问题还是渲染问题。
- 验证：单测 245/245；`native-picker-window` 36/36。

### 更详细的诊断 + 按显示名反查书（2026-11-28 · v2.35.59）
- 用户要求：详细诊断再细一点，方便定位「搜索空白 / 当前角色书名不对」。
- 诊断增强（`src/native-filter.js`）：
  - `diagDomSnapshot()`：统计当前 DOM 里下拉各层的数量——`.select2-dropdown`、`#gr-global-dropdown-container`/`.gr-container-enhanced`、`[data-wbo-popover-role]`、`.gr-option`（总数/可见）、`li.select2-results__option`（总数/可见）、`.wbo-s2-item`、`.wbo-gr-world-title`、`.wbo-orig-text`、`[data-wbo-search-head]`、`.wbo-enhanced-search-hidden`、`.wbo-dd-group-hidden`、`.wbo-dd-collapsed`、`li.wbo-dd-dupe-hidden`、`.wbo-dd-filter-bar`。
  - 新增面包屑 `_diag.trace`（最多 24 条，形如 `enh-search:searching=1,tokens=1,options=139`、`editor-search:rows=69,pill=__all__,mirror=0`）与计数 `runs.decorate` / `runs.searchLayout` / `runs.foreignRowsUpgraded`；详细 JSON 输出 `dom` / `trace` / `runs`。
  - 短报告加一行 `渲染计数 s2行 x/y gr行 x/y 搜索头 n 装饰 n`。
  - `renderPath` 改为按「真正在用的下拉」判断：有 `[data-wbo-popover-role]` → enhanced-script；有 `.select2-dropdown` → select2；只有残留壳 → `enhanced-shell-idle`；否则回退最近一次打开的类型。
- 标题修复：新增 `findMetaByAnyName()`——按真实名、最长已知前缀、以及**显示名（primaryTitle）**反查分类；`resolveRowWorldName()` 与 `resolveEnhancedRowMeta()` 都改用它。这样即使某个 option 的文本被改写成角色名（当前角色书常见），也能拿回正确 meta 并显示「角色名 + 原名」。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` 12/12。

### 增强浮层搜索：保留原文 + 自主控制可见性（2026-11-28 · v2.35.58）
- 用户反馈（v2.35.57，`renderPath=enhanced-script`）：搜索依旧整片空白。
- 定位：`syncEnhancedWorldOptionTitle()` 早期实现把行的原始文本节点**删掉**、换成我们的标题 span，于是美化脚本按 `row.textContent` 做搜索匹配时匹配不到任何行 → 它自己把整表隐藏 → 我们看到的空白。
- 修复（`src/native-filter.js` + `style.css`）：
  - 原始文本节点改为**保留但隐藏**：新 `<span class="wbo-orig-text" hidden>` 包住原文本（`textContent` 仍包含它），宿主脚本的搜索恢复正常；恢复原名时把该 span 拆掉还原。
  - 搜索可见性改由插件自己掌控：命中行强制显示（清 `display:none`/`hidden`/常见隐藏类），非命中行加 `.wbo-enhanced-search-hidden` 隐藏；清空搜索时全部复原。即使宿主脚本把整表藏起来，命中行也一定能看到。
  - 诊断的 `search/胶囊` 计数现在也包含 `[data-wbo-search-head]`，便于确认搜索块是否生效。
- 验证：单测 245/245；`native-picker-window` 36/36、`native-editor-titles` + `native-favorites-script` 18/18。
- 边界：同时开两份美化脚本仍属宿主侧冲突；插件不再删除任何脚本节点，只删已无任何脚本 DOM 残留时的 `<style>`。

### 增强浮层：零侵入搜索头 / 不删外来 DOM / 标题自愈（2026-11-28 · v2.35.57）
- 用户反馈：开着脚本时搜索只看到「搜索匹配到的世界书 (17)」一行、下面还是整块等高空白且必须点分组才见结果；当前角色书仍显示全名；关掉脚本后全局世界书抽屉的触发器与已勾选显示消失（刷新才恢复）。
- 定位：①上一版把「搜索块标题」作为新节点插进宿主列表，破坏了宿主自己的布局/高度计算；②上一版的残留清理会删除 `.gr-select2-display`、`#gr-global-dropdown-container`，而用户同时装了两份美化脚本，删掉的正是**仍在运行**那一份的触发器（全局书无法选择）。
- 修复（`src/native-filter.js` + `style.css`）：
  - 搜索块标题改为**零节点**方案：给第一条命中行加 `data-wbo-search-head="搜索匹配到的世界书 (N)"`，由 CSS `::before` 绘制标题；宿主 DOM 结构完全不变。
  - 命中行若被宿主隐藏（脚本在我们替换显示名后可能认不出行），主动清掉 `display:none`/`hidden` 与常见隐藏类，保证命中可见；0 命中时清掉自身状态交回宿主的空态。
  - 残留清理只删 `style[data-gr-dropdown-style]`，且仅当页面里已经没有任何 `.gr-select2-display` / `.gr-container-enhanced` / `#gr-global-dropdown-container` 时才动手；**永不删除外来 DOM**。
  - 新增标题自愈：每轮 `syncSections` 检查没有 `.wbo-gr-world-title` 的行并补标题（宿主后建的行也能显示角色名 + 原名），`syncEnhancedWorldOptionTitle` 里对角色组也做归属兜底。
- 验证：单测 245/245；`native-picker-window` + `native-editor-titles` + `native-favorites-script` 54/54（搜索块改为断言属性 + 无额外节点 + 命中行可见；残留清理用例改为「有外来 DOM 时不动、无外来 DOM 时只删样式」）。
- 边界：同时启用两份美化脚本仍属宿主侧冲突，建议只留一份；我们不再代为删除任何脚本节点。

### 增强浮层搜索空白、脚本残留与标题行内（2026-11-28 · v2.35.56）
- 用户反馈（脚本开启/页面残留其样式时）：搜到结果必须点进分组才看得到；普通下拉搜索后胶囊下方整片空白、只剩分组标题且高度沿用搜索前。
- 修复（`src/native-filter.js`）：
  - 编辑器增强浮层搜索时**不再自行隐藏整段分组**（原来按「有没有可见子行」判断，宿主脚本隐藏行的方式不同就会误判，导致整片空白、只能点 pills 才见到行）；改为把可见性完全交给宿主脚本，我们只负责隐藏分组标题并插搜索头。
  - 搜索头改为插在 `optionsHost` 首个子元素（section 级），不再塞进分组 body，宿主的高度计算与行布局不受影响。
  - 命中 0 本时主动清掉自己的类与头，交回宿主脚本的空态，避免留下空白固定高度区域。
  - `resolveEnhancedRowMeta()`：宿主重建行后按 `data-wbo-enhanced-world` → 标题的 `title` 属性 → 文本 → 最长书名前缀依次解析，标题不会再因为行里混入 ★/徽章而丢失。
  - 角色组行在增强浮层里也做标题兜底（`liveCharNameForBook()` / `currentChatCharName()`），与普通下拉一致。
- 脚本残留（`cleanupStaleEnhancedArtifacts()`）：检测到 TavernHelper 里该脚本被禁用时，移除其残留的 `style[data-gr-dropdown-style]`、`#gr-global-dropdown-container`、`.gr-container-enhanced`、`.gr-select2-display`，避免它继续覆盖我们的样式；插件启动与每次打开下拉时都会重新检查。`detectEnhancedScriptSignals()` 的脚本树信号改为忽略 `enabled === false` 的条目。
- 标题排版（`style.css`）：`.wbo-gr-world-title > small` 宽屏改为同行显示（`display: inline` + 6px 间距），`≤680px` 才折行——「角色名 + 原名」在够宽时不再分两行。
- 诊断：`renderPath` 现在记住最近一次打开的下拉类型（`select2-editor` / `select2-global` / `enhanced-script` / `mobile-picker`），下拉关掉后也能看出走的哪条路径。
- 验证：单测 245/245；`native-picker-window` + `native-editor-titles` + `native-favorites-script` 54/54（含真脚本共存、搜索归组、禁用脚本清理、副标题行内四项）。

### 增强浮层搜索归组 + 美化脚本共存验证（2026-11-28 · v2.35.55，U3 + U9）
- U3：增强浮层（兼容脚本那套 `.gr-container-enhanced`）在编辑器下拉里搜索时，命中行原先散落在各自分组标题下。新增 `syncEnhancedSearchBlock()`：按搜索词自己匹配命中行（不依赖宿主是否隐藏了行，因为脚本会重建行、抹掉内联样式），≥2 本插一个「搜索匹配到的世界书 (N)」头、1 本给行内徽章 + 原分组徽章；搜索期间用容器类 `.wbo-enhanced-searching`（CSS）隐藏各分组标题，清空搜索即还原。行本身不动，宿主脚本仍完全掌控自己的 DOM。
- U9：新增真脚本共存用例——把 `参考仓库/下拉框美化.json` 的内容在页面里 `eval` 起来，再打开编辑器下拉，断言：插件滤镜条/分组区块/收藏★都在、没有重复行、无运行时错误。实测该脚本在模拟宿主里**确实会**打开编辑器下拉，因此这条是真实验证而非跳过。
- 验证：单测 245/245；`native-picker-window` + `native-editor-titles` + `native-favorites-script` + `native-global-drawer` 合计 61/61。
- 边界：搜索头的计数按「词匹配」算，若宿主脚本对别名字段有不同匹配规则，可能与其显示行数略有出入（已按 `searchableText` 对齐，含别名/备注/角色名）。

### 诊断菜单配色修正（2026-11-28 · v2.35.54）
- 用户反馈：诊断面板黑底黑字，全黑看不清。
- 原因：菜单挂在 `document.body` 上，而主题变量（`--wbo-surface` / `--wbo-fg` / `--wbo-border-strong`）只定义在 `.wbo-modal` 作用域内，于是菜单拿到回退深色背景，`color: inherit` 又继承了浅色主题下的深色文字。
- 改动：`style.css` 的 `.wbo-diag-menu` 回退值改为自洽的一对（`--wbo-surface` → `#232429`、`--wbo-fg` → `#e7e7e4`）；同时在 `src/panel-settings.js` 里读取设置弹窗的 `getComputedStyle`，把 `--wbo-surface` / `--wbo-fg` / `--wbo-border-strong` 内联到菜单上，跟随用户当前主题。
- 验证：`native-picker-window` 33/33（诊断菜单用例新增断言：菜单文字色与背景色不相同且背景非透明）；单测 245/245。

### 诊断改为点开菜单 + 美化脚本检测可见（2026-11-28 · v2.35.53）
- 用户反馈：移动端没有悬停，「连点 3 下」这种靠提示才发现的交互不成立；另外希望主动检测下拉框美化脚本是否启用。
- 诊断交互（`src/panel-settings.js` + `style.css`）：页脚仍只有「诊断」一个按钮，点一下弹出小菜单（`#wbo-diag-menu`，`pointerdown` 外部关闭，触屏/鼠标一致）：「复制简要诊断」约 10 行可直接贴 Discord；「下载详细诊断」生成 `wbo-diagnostic-<时间>.txt`。菜单底部标注「都不含任何书名 / 角色名」。
- 美化脚本检测：新增 `detectEnhancedScriptSignals()`（脚本树 / `style[data-gr-dropdown-style]` / 运行中的 `.gr-container-enhanced`、`.gr-select2-display` 三类信号）与 `isEnhancedScriptActive()`（受新设置 `enhancedScriptMode: auto|on|off` 约束）。设置页「下拉框美化酒馆脚本适配」卡片现在**始终显示**，带「检测状态：已识别（信号）/未识别」+ 三态选择「自动检测 / 当作已启用（强制适配）/ 当作未启用」，解决脚本较新、标记不同就看不到适配开关的问题。
- 诊断内容：短文本改为 `美化脚本 有(auto)|无(on)|…`；详细 JSON 增加 `enhancedScript: { active, mode, scriptTree, styleMarker, runtimeDom }`。
- 验证：单测 245/245（新增 `enhancedScriptMode` 归一化）；`native-picker-window` 33/33（原「未检测到就不显示卡片」的断言改为「始终显示 + 状态为未识别/已识别」，并新增点开诊断菜单断言两个选项 + 点外部关闭）；`native-editor-titles` 12/12。
- 边界：`enhancedScriptMode=on` 只影响我们对「是否装了美化脚本」的判断与适配开关的可用性，不会去启用别人的脚本。

### 诊断收成一个按钮（2026-11-28 · v2.35.52）
- 用户反馈：设置页放两个诊断按钮太拥挤。
- 改动（`src/panel-settings.js`）：页脚只保留「复制诊断」一个按钮——点一下把 10 行短诊断复制到剪贴板；**2 秒内连点 3 下**改为下载 `wbo-diagnostic-<时间>.txt` 详细诊断。按钮提示里写明了这个手势，界面不再多占位置。
- 验证：单测 245/245；`native-editor-titles` 12/12、`native-picker-window` 33/33（`wboBuildDiagnostic` 两种模式的断言不变）。

### 两档诊断：短文本复制 + 详细文件（2026-11-28 · v2.35.51）
- 用户需求：设置页诊断要包含运行环境、宿主、分辨率、开着的第三方脚本、主题、最近操作、版本；短到能贴 Discord、不泄露隐私；另外要一个开发者用的更详细信息。
- 实现（`src/native-filter.js` + `src/panel-settings.js`）：
  - 新增 `detectDiagnosticEnv()` / `buildDiagnosticReport(mode)` / `PLUGIN_VERSION`，通过 `window.wboBuildDiagnostic(mode)` 暴露；`pushDiagAction()` 记录最近操作标签（最多 12 条），`window` 的 `error` 事件写入脱敏后的报错摘要（最多 6 条）。
  - 短诊断（10 行内）：版本、宿主（TauriTavern/SillyTavern + ST 版本）、浏览器/系统/视口@DPR/mobile、当前渲染路径（select2 / enhanced-script / mobile-picker / none-open）、宿主自渲染行被升级的次数、美化脚本有无、原生分组开关、数据规模（书/组/收藏/挂载/角色书/未分组）、标题统计（模式/缺归属/原名/副标题）、折叠记忆与隐藏重复行数、最近操作、错误数。
  - 详细诊断：以上全部 + `flags`、`actions`、`errors`、完整 UA，序列化为 JSON 并以 `wbo-diagnostic-<时间>.txt` 下载，规避字数限制。
  - 脱敏：任何已知书名/角色名/分组名在输出前被替换为 `<book>` / `<char>` / `<group>`，并截断到 240 字；不输出 assignments 键名。
  - 设置页底部两个按钮：「复制诊断」（短文本进剪贴板）与「详细诊断」（下载 .txt）。
- 验证：单测 245/245；`native-editor-titles` 12/12（新增 1 项：短诊断 6～12 行、含版本/渲染/标题统计，短与详细两份都不含测试用的书名与角色名，详细模式可 JSON.parse 且带 UA）。
- 边界：`PLUGIN_VERSION` 为源码常量，发版时需与 `manifest.json` 同步（发版脚本已一并改）。

### 诊断定位：分类没问题，问题在宿主自渲染的行（2026-11-28 · v2.35.50）
- 用户提供的结构诊断（不含任何书名）：`titleMode=char_with_sub`、`charGroupBooks=69`、`charBookWithoutOwner=0`、`charBookTitleIsFileName=0`、`charBookWithSubtitle=69`。**分类层 100% 正确**，69 本角色书都解析出了角色名和文件名副标题。
- 结论：显示成文件名的是**渲染层**——那些 `<li>` 不是插件模板画的（宿主自己渲染），插件既改不到标题，`ensureEditorRowMarkup` 的上一次版本又用 `textContent` 找书，行上带 ★／徽章等杂字时匹配失败，于是原地不动。
- 改动（`src/native-filter.js`）：
  - 新增 `resolveRowWorldName()`：优先读 Select2 挂在行上的 `data.data.element`（源 `<option>`）→ `data.data.text` → 行文本；再经 `matchKnownWorldName()` 用「最长已知书名前缀」兜底，星星/徽章不再影响认书。
  - `getDropdownOptionWorldName()` 同样接入上述兜底，超时/延迟渲染的行也能正确归类、去重、加徽章。
  - `ensureEditorRowMarkup()` 改用 `resolveRowWorldName()`，宿主渲染的行会被升级成插件结构（`data-wbo-world` + 标题/副标题 + 动作区），标题随即变成「角色名 + 文件名」。
- 验证：单测 245/245；`native-editor-titles` 11/11（把「宿主行」用例改成带 `☆` 后缀，验证杂字不影响认书）；`native-picker-window` 33/33。
- 边界：只升级 `li.select2-results__option` 结构；若某个宿主把行换成 `div` 等其它结构，这条兜底不会命中。

### 诊断信息改为纯结构统计（2026-11-28 · v2.35.49）
- 用户反馈：复制出来的诊断里带书名/角色名，粘贴时被内容审核拦下，不愿意外发。
- 改动：`window.wboTitleReport()` 与设置页「复制诊断」按钮改为**只输出结构**——标题模式、相关开关、角色数（总数/shallow/带主书）、`charLore` 条目与附加书数、`include_in_char`/`exclude_from_char` 计数、分类统计（总书数、角色组书数、无归属数、标题仍是文件名数、有副标题数、未分组数），以及每本角色组书的 `{id: 6位哈希, owners, orphanOnly, sources, titleIsFileName, hasSubtitle}`。不再输出任何书名、角色名、分组名、文件名、`assignments` 键名。
- 验证：单测 245/245；`native-editor-titles` 11/11（新增 1 项：用固定的中文书名/角色名造数据，断言报告 JSON 里既不含书名也不含角色名/分组名，且 `titleMode` 与 `charGroupBooks` 正常）。
- 用途：用户贴这份统计即可定位标题问题，不需要外发任何私人文本。

### 设置页「复制诊断」按钮（2026-11-28 · v2.35.48）
- 用户是小白、不方便开控制台，所以把 `wboTitleReport()` 的诊断搬到插件设置页底部：新增「复制诊断」按钮，一次点击把标题模式、相关开关、`charBookOverrides`、`assignments` 样本、以及角色组内每本书的 `primaryTitle/subtitle/owners` 复制到剪贴板（复制失败则打印到控制台并提示）。
- 实现：`src/panel-settings.js` 设置弹窗页脚加按钮 + 处理函数；数据取自 `_callbacks.getState().settings` 与 `window.wboTitleReport()`。
- 验证：单测 245/245；`panel-settings.js` 可正常加载。
- 用途：以后任何「书名/分组不对」的反馈，用户只要点这个按钮把剪贴板内容发来即可。

### 角色世界书标题兜底（2026-11-28 · v2.35.47，U6 真凶）
- 用户反馈：电脑端普通下拉里「角色世界书」整组按原名显示（设置是「角色名-原名」），不是只有当前角色那一行。
- 复现与根因：新增的 `wboTitleReport()`（控制台可调用）打印出 `{ primaryTitle: "角色书文件名", owners: [] }` —— 这本书在 `__char__` 组里但**没有任何角色归属**（`include_in_char` 强塞进角色组、或角色卡是 shallow 且绑定缓存为空），`formatCharacterDisplayTitle` 于是原样返回文件名，副标题自然也是空的。这一路和最近的 UI 改动无关，属于分类层的老漏洞，只是这次被看见了。
- 改动（`src/native-filter.js` 的 `syncRowTitles`）：角色组里的书如果标题仍是原名、且标题模式不是「原名」，先按 live 数据（角色 `data.extensions.world` + `world_info.charLore` 的附加书）找归属角色名；找不到就退回**当前聊天角色名**；`char_with_sub` 下同时补回文件名副标题。每一轮装饰都会重算，所以标题会自愈。
- 新增诊断：`startNativeObservers` 时挂 `window.wboTitleReport()`，返回标题模式、角色列表和角色组内每本书的 `primaryTitle/subtitle/owners`，下次真机再出问题一行命令就能定位。
- 验证：单测 245/245；`native-editor-titles` 10/10（新增：shallow 角色 + `include_in_char` 的角色组书显示角色名 + 副标题；另一角色书在角色组内显示对应角色名）；`native-picker-window` 33/33。
- 边界：兜底只在「角色组 + 标题等于原名 + 模式非 original」时生效；找不到归属角色时借用当前聊天角色名，若一本书其实属于别的角色且归属完全查不到，会显示成当前角色名（比显示文件名更接近预期，但可能不精确）。手机选书面板与增强浮层仍走分类层标题，本轮未改。

### 宿主自渲染的行也升级成插件行结构（2026-11-28 · v2.35.46，U6 兜底）
- 用户反馈：电脑端普通下拉里「当前角色」置顶行仍显示文件名，且没有副标题；手机端正常。模拟器里 `char_only` 与默认 `char_with_sub` 两种情况都通过，说明问题不在标题分级逻辑，而是行不是插件模板渲染的（宿主或兼容脚本自己渲染了 `<li>`，标题只好显示 option 原文，也没有 `.wbo-s2-title` 可供修正）。
- 改动（`src/native-filter.js` 的 `enhanceOpenEditorDropdown`）：新增 `ensureEditorRowMarkup()`，每轮 `decorateGroupItems` 开头把没有 `.wbo-s2-item` 的结果行按分类结果重建为插件结构（`data-wbo-world` + 标题/副标题 + `.wbo-s2-right` 动作区），随后原有的标题同步、徽章、★ 都能正常落位。已有结构的行不受影响。
- 验证：单测 245/245；`native-editor-titles` 8/8（新增 1 项：把行改回纯文本模拟宿主渲染，一次分组操作后标题恢复成角色名 + 副标题文件名）；`native-picker-window` 33/33。
- 边界：只重建结果行的内容，不动 Select2 绑定的数据与事件；若宿主把行渲染成非 `li.select2-results__option` 结构，这条兜底也不会命中。

### 绑定主世界书的分组胶囊与 U6 复核（2026-11-28 · v2.35.45）
- U2：`enhanceDesktopSingleWorldSelect2` 现在给绑定弹窗的主世界书下拉挂分组胶囊——`attachBindWorldGroupPills()` 在 `select2:open` 时按 `optgroup[data-wbo-group]` 生成「全部 + 各分组」胶囊，点胶囊只显示对应 optgroup（裸行只在「全部」显示），下拉结果被 Select2 重渲染后自动重套过滤（MutationObserver），关闭下拉即拆除。
- U6 复核：新增用例「绑定的角色书被手动移到自定义分组后，普通下拉仍显示角色名」——通过（书被置顶为「当前角色」裸行，标题取 `primaryTitle`）。结论：U6 早在 v2.35.33 的 `data-wboRealName` 取值修复里一并解决，交接文档该条可关闭。
- 验证：单测 245/245；`native-picker-window` 34/34、`native-extras-cleanup` 2/2、`character-binding` 1/1（合计 37/37）。
- 边界：胶囊只在桌面原生 Select2 的绑定弹窗里出现（移动端走插件分组控件，本身已有分组）；胶囊过滤不写设置，重新打开回到「全部」。

### 全局下拉跨分组搜索与搜索徽章去重（2026-11-28 · v2.35.44）
- 用户反馈：①全局下拉在「剧情」pill 下搜「文风」的书仍然搜不到（只有「全部」能搜到）；②普通下拉搜索命中 1～2 本时，每切一次分组就多叠一个分组徽章，还可能显示成别的书的徽章。
- 原因与改动（`src/native-filter.js`）：
  - `globalSelect2Matcher` 先按 pill 过滤再交给搜索匹配，所以别的分组的书根本没被渲染出来。现在只要 `params.term` 非空就跳过 pill 过滤（搜索跨全部分组，命中后再归到「搜索匹配到的世界书」）。
  - `layoutEditorSearchMatches` 的单本分支原来无脑插入「搜索匹配到的世界书」与「原分组」两个徽章：每换一次 pill 就重新插入一遍，而 `clearEditorSearchMatches` 只清 `is-search-match`，于是原分组徽章无限叠加（还会残留上一本书的组名）。现在单本分支加存在性判断，`clearEditorSearchMatches` 同时清掉 `is-search-origin`。
- 验证：单测 245/245；`native-picker-window` 33/33（新增 1 项：单本搜索后连续切 4 次 pill，行内只剩 1 个原分组徽章且组名正确；全局下拉用例补「剧情 pill 下搜到文风的书」断言）。
- 边界：全局下拉搜索会临时忽略 pill 过滤，退出搜索后恢复按 pill 过滤。

### 全局下拉搜索标题与开关同步（2026-11-28 · v2.35.43）
- 用户反馈：①全局下拉搜索只出徽章、看不到「搜索匹配到的世界书 (N)」标题；在「剧情」pill 下搜不到「文风」的书；②下拉打开时勾选开启全局后，「已开启的全局世界书」计数不涨，新挂载的书还留在「已收藏」。
- 原因与改动（`src/native-filter.js` 的 `enhanceOpenGlobalDropdown`）：
  - 搜索标题会被 Select2 每次按键后的整表重渲染冲掉，而签名判重又让它不再重建 → 现在签名命中时还要求「标题/徽章仍在 DOM 里」才跳过，否则重建；标题改为插到结果列表最前面，保证可见。
  - 搜索状态改为每次实时读取 `dropdownEl.querySelector(".select2-search__field")` 的值（原来缓存的节点在 Select2 换输入框后会失效，导致仍按 pill 过滤，别的分组的命中被隐藏）。
  - 命中 ≥3 本时去掉行内「搜索匹配到的世界书」徽章，只保留块标题；1 本仍是行内徽章；每行仍带原分组徽章（已有同名分组徽章时不重复）。
  - 新增挂载态即时同步：下拉打开期间监听 `#world_info` 的 `change` 与结果行点击，下一帧重新分桶 —— 勾选后立即进「已开启的全局世界书」，不再停留在「已收藏」。
- 验证：单测 245/245；`native-picker-window` 32/32（新增 1 项：打开下拉后勾选一本书，标题立刻变成「已开启的全局世界书 (1)」且原分组少一本；搜索用例补「≥3 本无行内徽章」断言）。
- 边界：挂载后的书只出现在「已开启的全局世界书」块里（不回到原分组），靠该块置顶 + 一次点击取消勾选来纠错，避免又出现重复显示。

### 全局下拉搜索归组（2026-11-28 · v2.35.42，U5）
- 交接文档 U5：普通下拉搜索早已把命中项收进「搜索匹配到的世界书」，全局下拉只是放宽了 pill 过滤，命中行仍平铺。
- 改动（`src/native-filter.js` 的 `enhanceOpenGlobalDropdown`）：新增 `layoutGlobalSearchMatches()` / `clearGlobalSearchMatches()`——搜索时把命中行收进一个 `__search_matches__` 标题块（≥2 本），只命中 1 本时给该行加「搜索匹配到的世界书」徽章；每行补原分组徽章（若行内已有同名分组徽章则不重复添加）；签名判重避免观察器抖动，清空搜索后标题与徽章一并撤掉。
- 验证：单测 245/245；`native-picker-window` 31/31（新增 1 项：全局下拉搜「许文」单本徽章、搜「许」3 本收进 `搜索匹配到的世界书 (3)` 且每行带原分组、清空后全撤；原有全局下拉用例的徽章断言按新形态更新）。
- 边界：全局下拉的命中项仍受宿主 Select2 matcher 过滤，本改动只负责归组与徽章；增强浮层（兼容脚本）路径的搜索归组另有实现，未改。

### 手机选书面板的全局世界书分组（2026-11-28 · v2.35.41）
- 用户反馈：iOS（未开启兼容下拉脚本，走手机选书面板）在「全部」里 3 本全局仍是裸行、在「文风」里干脆看不到全局书；胶囊本身是有的。
- 改动（`src/native-filter.js` 的 `openMobileEditorPickerSheet`）：
  - 新增「全局世界书」区块：挂载 ≥3 本时把它们从裸行里抽出来放进该区块（`data-mp-globals-sec`），排在列表最上方，可折叠、记忆折叠状态。
  - 具体分组 pill 下也渲染该区块，默认折叠、点标题可展开（`_isolatedFoldOverride` 记录手动展开）；点「全局世界书」pill 进入即展开。
  - 行内「已全局」徽章沿用上一版的渲染（手机端已可见）。
- 验证：`native-mobile-picker-lifecycle` 23/23（新增 1 项：全部视图 3 本全局进区块且不在裸行、胶囊存在、文风 pill 下区块存在且折叠、点标题展开出 3 行）。
- 边界：电脑端「1～2 本全局没有已全局徽章」按用户要求暂不处理（手机端已有）。

### 增强浮层全局块、已全局徽章与块序（2026-11-28 · v2.35.40）
- 用户反馈：①iOS TauriTavern（走兼容脚本增强浮层）在「全部」和各分组里都没有「全局世界书」；③1～2 本全局时两端都没有「已全局」徽章；④「已收藏」里出现了按原分组分段 + 折叠箭头，应该改成一行一本、后面用徽章标原分组（如「文风」）。
- 改动（`src/native-filter.js`）：
  - 增强浮层（`.gr-container-enhanced`）编辑器路径新增「全局世界书」区块：挂载 ≥3 本时把已挂载书从各分组抽出、放到最上方，并新增 `__globals__` 胶囊；进其它分组时该块默认折叠、点标题可展开（`_isolatedFoldOverride`）。
  - 同路径新增扁平「已收藏」区块：点「已收藏」胶囊时把收藏书移入该块、隐藏各原分组区块，行右侧显示原分组徽章（`.is-origin`，只在收藏视图显示）；离开该胶囊后书回到原分组。已挂载且收藏的书不进收藏块（与电脑端一致）。
  - 增强浮层的行内动作区按实时挂载集合补「已全局」徽章（`mountedGlobalSet`），手机选书面板的行也补了同一徽章。
  - 电脑端普通下拉：1～2 本全局的裸行改为排在「已收藏」块**上方**（`hoistBareGlobalsAboveFavorites`），对应说明文案由「显示在下方」改为「显示在上方」。
- 验证：单测 245/245（R6.2、M2 两处断言按新形态更新：编辑器浮层现在有一个扁平收藏区块打头）；`native-picker-window` 30/30（新增增强浮层用例：全局块 3 本且排第一、收藏胶囊扁平 + 原分组徽章、分组区块隐藏、退出胶囊后回到原分组、在「文风」下点全局块标题可展开）；`native-favorites-script` + `native-editor-titles` + `native-popover-sweep` 15/15。
- 边界：增强浮层的收藏块只在点「已收藏」胶囊时收纳书，退出即还原；仍为模拟视口（夹具合成 `.gr-container-enhanced`）验证，未在 iOS 真机核对。

### 下拉块顺序、已全局徽章与全局组展开（2026-11-28 · v2.35.39）
- 用户反馈：①普通下拉里「已收藏」应排在「全局世界书」下一位（和全局下拉一致）；②只有 1～2 本全局书时要有「已全局」徽章；③点进「全局」pill 应自动展开，而且在其它分组下点全局块标题也要能展开（原来两个方向都展不开）。
- 改动：
  - 新增 `orderEditorBlocks()`：「全局世界书」块始终压在「已收藏」块上方，不管哪一块最后被重建。
  - 新增 `syncGlobalBadges()`：每轮 `decorateGroupItems` 按实时挂载集合补建／移除「已全局」徽章——Select2 只渲染一次行，书在打开下拉后挂载、或行在分类刷新前渲染时，旧实现会丢徽章。
  - 折叠：`forceFold` 不再作用于「当前 pill 就是全局组」的情况，点进全局 pill 直接展开；在其它分组 pill 下仍默认折叠，但用 `_isolatedFoldOverride` 记住手动展开，点块标题即可展开。
- 验证：单测 245/245；`native-picker-window` 28/28（新增：块顺序 全局→已收藏、1～2 本全局两颗「已全局」徽章、全局 pill 进入即展开 + 在「文风」下点标题展开）。
- 边界：`_isolatedFoldOverride` 是页面级内存，重开下拉即复位（每次打开又回到默认折叠）；仍然只在模拟视口验证。

### 普通下拉全局书去重（2026-11-28 · v2.35.38）
- 用户反馈（HANDOFF U1）：电脑端普通选书下拉里，挂载的全局书会显示 2～3 遍——「全局世界书」块 + 顶部裸行，既收藏又挂载时再多「已收藏」块一遍。
- 本轮追加确认（用户原话）：①「已收藏」分组里不再列那本既收藏又挂载的书，标题旁保留「X 本已全局…」说明；②只有一本、两本全局书时（哪怕其中一本是已收藏的）不建分组，按「当前角色」那样用原名裸行显示；③普通收藏（未挂载）保持「已收藏」块 + 原分组各一份，但要在原分组里置顶。
- 改动：
  - src/native-filter.js 的 enhanceOpenEditorDropdown：新增 syncEditorDupeRows()，仅在存在「全局世界书」块时把该块已收录的真实行用 wbo-dd-dupe-hidden 藏起来；每轮 decorateGroupItems 先清标记再重算（幂等，切 pill／搜索自动还原，搜索期间不隐藏）。
  - uildEditorMirrorBlock() 增加 llowEmpty / countOverride / ote：「已收藏」块可只留标题（≥3 本全局且收藏全被全局块收录时），标题按收藏总数计数并带「X 本已全局，位于全局分组」。
  - 「已收藏」块不再镜像已挂载的收藏书；不足 3 本（无全局块）时该块不渲染空标题，说明文案改为「X 本已全局，显示在下方」；全局书本身按裸行显示。
  - 新增 hoistPinnedRowsInsideGroups()：收藏书在自己所属分组里排到组内第一行（同组其它书顺序不变，已正确时不重排，避免观察器抖动）。
  - 「当前角色」置顶判定跳过镜像行，避免把块内克隆行当成真实行顶到最上面。
  - style.css 增加 li.wbo-dd-dupe-hidden { display: none !important; }。
- 验证：单测 245/245；ative-picker-window 27/27（新增 3 项：≥3 本全局每本只可见一次 + 「已收藏 (2)1 本已全局，位于全局分组」+ 镜像行点击仍可选中；1～2 本全局走裸行且不渲染空的「已收藏」标题；普通收藏在原分组置顶）。
- 边界：全局书自己就是当前角色书时，块内那份副本被隐藏、只留顶部置顶行，块头计数仍是全量；隐藏行仍留在 Select2 的 [aria-selected] 集合里，键盘上下可能短暂停在不可见行（与既有 wbo-dd-group-hidden 同性质）。

### Mirror stars and global search filter (2026-11-28 v2.35.36)
- Mirror rows keep their star button so globals/favorites can be pinned from the block.
- Global dropdown stops filtering by the active pill while searching, so matches from other groups stay visible.
- Tests: native-picker-window 24/24.

### Badge layout and mirror guards (2026-11-28 v2.35.35)
- Search rows: badges no longer shrink or ellipsize (group name / 当前角色 stay complete); only the title ellipsizes, actions stay right aligned.
- Mirror rows never render the 当前编辑 badge at template level, removing the flaky duplicate that pushed 当前角色 left.
- Tests: unit 245/245; native-picker-window 24/24; native-mobile-picker-lifecycle 22/22.

### Mobile search chips layout (2026-11-28 v2.35.34)
- Origin chip no longer truncates group names; row actions stay right-aligned.
- Tests: native-picker-window 24/24, native-mobile-picker-lifecycle 22/22.

### Bind popup grouping and titles (2026-11-28 v2.35.33)
- Build optgroups whenever any group or bare book exists (drop the two-group early return).
- Read the real name from state.element.dataset.wboRealName before the meta lookup so primaryTitle applies.
- Tests: unit 245/245; native-picker-window 24/24.

### 搜索归组跨分组与标签精简（2026-11-28 · v2.35.32）
- 移动选书面板：搜索改为跨全部分组收集（收藏/全局 pill 不再空），��2 本时固定渲染「搜索匹配到的世界书」分组，单本才带搜索徽章；原分组标签直接显示分组名。
- 桌面编辑下拉：搜索归组不再跳过「全部」，同样跨组收集；原属标签改为纯分组名。
- 样式：行内动作区不换行、原分组徽章省略号截断，避免竖排错乱。
- 验证：单测 245/245；
ative-mobile-picker-lifecycle 22/22、
ative-picker-window 24/24。

### 组合页收藏 pill 与绑定弹窗立即初始化（2026-11-28 · v2.35.31）
- 组合页「已收藏」pill 的过滤不再排除已挂载的全局书（之前会整组为空）。
- 绑定弹窗主世界书改为首次检测后立即初始化 Select2，减少原生选择框闪现。
- 未完成：组合页默认进入已收藏（会改动既有测试与引导，需单独一批）、普通下拉的全局块阈值/增强浮层路径、绑定弹窗的分组胶囊。

### iOS 当前角色书置顶与标签（2026-11-28 · v2.35.30）
- 用户反馈：iOS TauriTavern 进入其他分组后，当前角色世界书不再置顶；建议加「当前角色」标签。
- 改动：移动选书面板新增 getMobileCurrentCharBooks() 与 pinCurrentCharRows()：在「全部」、具体分组、「已收藏」、「全局世界书」各视图渲染后，把当前聊天角色的书作为无标题行插到列表最前，并从原分组/收藏组/全局组中去重移除；enderMpRowHtml 对 __currentChar 行加 当前角色 徽章（.wbo-s2-badge.is-current-char）。leader 使用 wbo-mp-bare-sec 类，保持单测里「当前角色书在最上、无分组头」的约定。
- 验证：单测 245/245；
ative-mobile-picker-lifecycle 22/22、
ative-picker-window 24/24。
- 仍未完成：iOS 增强浮层（syncSections）路径的置顶/搜索归组/全局块；桌面「已收藏」pill 搜索归组现场复核；美化脚本共存。
# `worldbook-organizer` 精修交接说明（v2.35.16）

## 0. 交接断点（2026-11-27 · v2.35.16）

### iOS 全局分组块与绑定弹窗默认展开（2026-11-28 · v2.35.29）
- 用户反馈：iOS TauriTavern 挂载 4 本以上仍没有「全局世界书」分组；绑定弹窗里「角色世界书」组不是默认展开；桌面「已收藏」pill 搜索未归组。
- 改动：
  - `src/native-filter.js` 移动选书面板：新增 `getMobileGlobalBooks()`，挂载 ≥3 本时在 pills 里加「全局世界书」（位于已收藏之后、各分组之前），点进后渲染为可折叠 section（记忆折叠），搜索时也按该 pill 收集匹配。
  - `enhanceCharBindPopup` 的移动分支把 `collapseCharByDefault` 固定为 `false`，绑定弹窗各分组（含角色世界书）统一默认展开。
  - 编辑下拉镜像行在 `decorateGroupItems` 开头与末尾各清理一次「当前编辑」徽章，消除偶发重复。
- 验证：单测 245/245；`native-picker-window` 24/24、`native-mobile-picker-lifecycle` 22/22。
- 未完成：iOS 增强浮层（`syncSections`）路径的搜索归组与全局块；桌面「已收藏」pill 搜索归组的现场复核（代码已允许，需真机确认是否仍按原分组显示）；美化脚本共存。

### 绑定主世界书桌面增强与全局不再注入控件（2026-11-28 · v2.35.28）
- 用户反馈：电脑端角色卡「选择一个世界书文件给 xxx」的绑定主世界书展开后不能搜索、不能按分组切换、显示的是文件原名，而且面板弹在页面中间；手机端全局选择时输入法关不掉，怀疑插件往原生框里加了搜索。
- 改动：
  - `src/native-filter.js` 新增 `renderSingleWorldResult` / `renderSingleWorldSelection` / `enhanceDesktopSingleWorldSelect2`：桌面主世界书等待宿主 Select2，等不到就主动初始化（`minimumResultsForSearch: 0`、`dropdownParent` 指向角色弹窗以便就地展开），模板改用 `primaryTitle`/别名，随后重建 optgroup 分组。
  - `enhanceCharBindPopup` 桌面分支改调 `enhanceDesktopSingleWorldSelect2`（保留移动端原分组控件）。
  - `applyGlobalWorldSelectFilter` 彻底不再为 `#world_info` attach 自建分组控件（自建搜索/触发器会带来多余框与输入法残留），仅保留 `hasSelect2` 供后续签名逻辑使用。
- 验证：单测 245/245；`native-picker-window` 24/24、`native-global-drawer` 8/8、`native-mobile-picker-lifecycle` 22/22、`native-favorites-touch` 6/6；全量见下。
- 未完成：增强浮层路径的搜索归组、iOS 的「全局世界书」块、美化脚本共存。

### 去掉全局抽屉里多余的触发器与搜索框（2026-11-28 · v2.35.27）
- 用户截图反馈：全局世界书抽屉出现第三个框（插件 trigger，文案「已选 X 本：…」），并且展开插件面板后点抽屉其它地方会关闭整个原生抽屉；要求不要改动原生展示。
- 改动：
  - `src/native-filter.js` 的 `applyGlobalWorldSelectFilter`：只有宿主既没有 Select2 实例、父容器里也没有 `.select2-container` 且为移动模式时才 attach 自建分组控件；桌面（含 TauriTavern 桌面）一律不注入，原生 chips 保持唯一。
  - `enhanceOpenGlobalDropdown`：删除自建 `wbo-global-search-wrap` 搜索框，只复用宿主已有的 `.select2-search__field`。
- 验证：单测 245/245；`native-picker-window` 24/24、`native-global-drawer` 8/8、`native-mobile-picker-lifecycle` 22/22；全量见下。
- 未完成：增强浮层路径的搜索归组、iOS 的「全局世界书」块、美化脚本共存、抽屉点击仍可能被原生逻辑关闭（移除自建控件后需真机复核）。

### 搜索归组扩到收藏/全局与移动端（2026-11-28 · v2.35.26）
- 用户反馈：桌面下拉在「已收藏」「全局」pill 下搜索时仍按原分组显示，没有归到「搜索匹配到的世界书」；iOS TauriTavern 同样按原分组显示；匹配行旁要标注原分组。
- 改动：
  - `src/native-filter.js`：`layoutEditorSearchMatches` 的跳过条件只保留「全部」与非搜索状态，`__pinned__` / `__globals__` 下也把匹配行收进临时块；搜索期间不再构建全局/收藏镜像块（避免重复）；单行与多行都给每个匹配行插入 `原属：X` 徽章（`.is-search-origin`）。
  - 移动选书面板（`openMobileEditorPickerSheet` 的 `renderList`）：搜索词非空时按当前 pill 收集匹配（全部/已收藏/具体组），1 本走单行 + 「搜索匹配到的世界书」徽章，≥2 本渲染同名 section，行上带 `原属：X`；清空搜索恢复原分组。
  - `style.css`：`.wbo-s2-badge.is-search-origin`（灰底淡色）。
- 验证：单测 245/245；`native-picker-window` 24/24、`native-mobile-picker-lifecycle` 22/22、`organize-combos` 8/8；全量见下。
- 未完成：增强浮层（`syncSections` 路径）的搜索归组、iOS 的「全局世界书」块、美化脚本共存、抽屉点击。

### 已收藏计数与已全局提示（2026-11-28 · v2.35.25）
- 用户要求：既收藏又全局的书在「已收藏」旁的数字仍按收藏总数标注，不扣除已全局的部分，并标注「X 本已全局，位于全局分组」。
- 改动：全局下拉 `layoutGlobalGroupRows` 统计 `mountedPinnedCount`，收藏组标题用 `pinnedTotal = 收藏未挂载 + 已挂载收藏`，并在标题内追加 `.wbo-dd-group-note`（文案 `X 本已全局，位于全局分组`）；收藏全被挂载时仍保留标题（`allowEmpty`）。普通下拉的「已收藏」镜像块同样按全部收藏计数并追加同一提示（克隆行去掉星标与所有动态徽章，避免「当前编辑」重复）。`style.css` 增加 `.wbo-dd-group-note`。
- 验证：单测 245/245；`native-picker-window` 24/24（双标书场景断言标题为 `已收藏 (1)1 本已全局，位于全局分组`、收藏书仍只在全局块）；全量见下。

### 收藏块、置顶标题、组合页样式与小眼睛二次点击（2026-11-28 · v2.35.24）
- 用户反馈：手机端再点同一个眼睛关不掉；iOS TauriTavern 没有「全局世界书」分组；要兼容 `参考仓库/下拉框美化.json`；普通下拉里「已收藏」没有分组栏；当前角色书又按文件名显示；切到「全局」「文风」后收藏书仍残留；切到文风时全局块应默认折叠；组合页自建分组外面的浅色卡片与留白要清掉，「已选 X 本」不再显示；点抽屉其他位置会把原生抽屉关掉。
- 本轮改动：
  - `src/panel-quick.js`：眼睛浮层改为按 `backdrop.dataset.wboGid` 判定——再点同一个眼睛直接关闭，与事件顺序无关；捕获阶段的 pointerdown 不再处理眼睛本身（交给 click 判定）。
  - `src/native-filter.js`：编辑下拉的镜像块抽成 `buildEditorMirrorBlock()`，`__pinned__` 在「全部」视图也生成「已收藏 (N)」分组（为空则无），排在「全局世界书」上方；具体分组视图下收藏镜像组隐藏、全局镜像组默认折叠（`forceFold`）；置顶的当前角色书把 `.wbo-s2-title` 改写为 `meta.primaryTitle`，回归到角色名显示；镜像行克隆时去掉「当前编辑」徽章，避免重复。
  - `src/panel-quick.js` + `style.css`：组合编辑视图去掉顶部「已选 X 本」徽章；书单去掉分组与书行的边框/底色/内边距，标题贴到搜索框下方，行改为主面板式无框排版。
- 验证：单测 245/245；`native-picker-window` 24/24（新增已收藏镜像块、具体组隐藏收藏块、当前角色书标题、眼睛二次点击开→关→开）；全量见下。
- 未完成（下一轮）：iOS/TauriTavern 移动选书面板的「全局世界书」块、下拉框美化脚本共存核对、抽屉点击被关闭、收藏书残留的现场复核。

### 全局下拉归属、会话 pill、搜索匹配与绑定面板（2026-11-28 · v2.35.23）
- 用户要求：① 既收藏又挂载的书只在「已开启的全局世界书」里出现一次，不进「已收藏」；② 全局下拉记住本次会话最后选的分组 pill，不再每次回到「已收藏」；③ 普通选书下拉在当前分组里搜索时不能夹带其他分组：1 本匹配→只显示该行并打「搜索匹配到的世界书」徽章，≥2 本→在当前分组上方建同名临时分组，清空搜索后不残留；④ 全局下拉补上和普通下拉一样的搜索框；⑤ 角色卡「绑定主世界书」改成像附加世界书那样由原生 Select2 就地展开，不再用插件弹层。
- 改动：
  - `src/native-filter.js`：`layoutGlobalGroupRows` 里 `isPinned && isMounted` 归入 mounted 块（收藏组不再重复）；新增 `_sessionGlobalPillId`（内存，页面会话级）并在打开时校验（ALL 恒有效），pill 点击后记录；`layoutEditorSearchMatches()` 在具体分组 + 搜索时隐藏原组、单行加 `is-search-match` 徽章/多行建 `__search_matches__` 临时分组，清空搜索即拆掉；全局下拉在宿主无 `.select2-search__field` 时自建同款搜索输入并驱动 `query`；`enhanceCharBindPopup` 桌面端改为等待宿主 Select2 后调用新函数 `groupDesktopSingleWorldSelect()`（只重建 optgroup，保留原生就地展开），移动端仍用插件分组控件。
  - `style.css`：新增 `.wbo-s2-badge.is-search-match`（琥珀色徽章）。
- 验证：单测 245/245；`native-picker-window` 24/24（新增：双标书只出现在全局块、胶囊会话记忆、全局下拉搜索框存在、分组内搜索单本徽章/多本临时组/清空后消失、绑定主世界书不再生成插件 trigger 且 optgroup 分组生效）；`native-extras-cleanup` 2/2（弹窗观察判定改为 `.character_world` 的 `wboEnhanced` 标记）；全量浏览器结果见下。
- 边界：搜索匹配的临时分组只在编辑下拉、具体分组 pill 下生效（ALL/PINNED/全局块视图不启用）；绑定主世界书的 optgroup 重建依赖宿主已初始化 Select2。

### 主面板折叠与组合页强调色（2026-11-28 · v2.35.22）
- 用户要求：主面板（管理分组）里「已开启的全局世界书」在「全部」「非角色书」视图可折叠；当前角色书被移到其他分组后「当前角色世界书」块不能消失；组合页「已选」用暗红底白字；全局下拉的「已收藏」组恢复折叠记忆（手动折叠后切 pill 再回「全部」不自动展开）。
- 改动：
  - `src/panel-manager.js`：`ACTIVE_GLOBAL_SECTION_ID` 从静态 `isSingleView: true` 改为可折叠，状态存 `settings.activeGlobalGroupCollapsed`，折叠分支与 `structSig` 同步；`currentCharBooks` 改为在 `classification.byName` 全量里按 `charOwners` 找（不再要求 `isInCharGroup`），书被拖到别的分组时该块仍在；角色组内排序逻辑不变。
  - `src/core.js`：默认 settings 增加 `activeGlobalGroupCollapsed: false`。
  - `src/native-filter.js`：全局下拉收藏组去掉 `openByDefault` 与 isolated 特例，折叠状态读 `settings.dropdownCollapsed`，与普通选书下拉一致。
  - `style.css`：`.wbo-pill.is-emphasis` 改为暗红 `#7f2b2b` + 白字。
- 验证：单测 245/245；`native-picker-window` 22/22（新增：主面板全局块可折叠、当前角色书在别的分组时「当前角色世界书」仍列出该书、收藏组折叠记忆）；`organize-combos` 8/8（强调色断言更新为 `rgb(127, 43, 43)|rgb(255, 255, 255)`）；全量浏览器结果见下。
- 边界：仍为模拟视口验证；主面板全局块折叠状态只在总览持久化。

### 下拉全局分组与组合页折叠（2026-11-27 · v2.35.21）
- 用户要求（已确认）：普通选书下拉里，挂载 **3 本及以上**全局书时出现可折叠的「全局世界书」分组，全局书同时保留在原分组（两边都在）；切到"文风"等分组时该组仍在上方——位于当前角色书置顶行下方、该分组上方；上方胶囊顺序为 `已收藏 → 全局 → 角色世界书（如显示）→ 其它分组`；当前角色书在普通下拉里仍是**无标题置顶行**。组合页「全部」「非角色书」两个视图里给分组加展开/折叠，样式参考主面板但不带拖动图标，折叠状态记住。
- 改动：
  - `src/native-filter.js`：新增 `EDITOR_GLOBALS_GROUP_ID = '__globals__'`；`getActiveGlobalWorldSet().size >= 3` 时在编辑下拉里构造镜像组（`.wbo-dd-global-mirror`，克隆真实行、去掉收藏按钮、点击镜像按书名选中真实 option 并关闭下拉），组头带数量并可折叠；`groups` 描述符把「全局」插到角色组之前（无角色组则最前），胶囊因此得到 `已收藏 → 全局 → 角色世界书 → 其他`；`decorateGroupItems` 的 gid 优先读 `data-wbo-dd-group`、具体分组视图下不隐藏全局块；镜像组用签名判重避免观察器自触发死循环，`ensureSelect2RowsHavePinBtn` 跳过镜像行。
  - `src/panel-quick.js` + `style.css` + `src/core.js`：组合页分组标题改成 `wbo-gp-sec-toggle`（吸顶、带箭头与数量），仅在「全部」「非角色书」视图可折叠（其他视图标题静态、无箭头），折叠状态存 `settings.comboGroupCollapsed`；新增默认字段 `comboGroupCollapsed: {}`。
- 验证：单测 245/245；`native-picker-window` 20/20（新增：3 本全局 → 「全局世界书 (3)」组、镜像三本、胶囊第二位是 `__globals__`、组在列表第一位、可折叠、切到「文风」后仍可见且位于其上方）；`organize-combos` 8/8（新增：组合页折叠、具体分组视图展开且静态、回到「全部」仍记得折叠）；全量浏览器结果见下。
- 边界：镜像行点击走 `select2('close')`，未在真实宿主验证选择后的 `change` 连锁；组合页折叠只在两个总览视图生效。

### 主面板常驻块、眼睛浮层与下拉标签（2026-11-27 · v2.35.20）
- 用户要求（已确认）：
  - 插件主面板（管理分组）里，「已开启的全局世界书」不能被"角色世界书分组不显示"连带隐藏，必须常驻；新增常驻「当前角色世界书」分组，放在「已开启的全局世界书」上面，包含该角色绑定的主书与附加书，可折叠、默认展开，不进入上方的分组胶囊；当前角色书同时仍出现在「角色世界书」分组里、排在该组顶部；只在总览视图（全部/默认）出现；与「已收藏」的重复可以接受。
  - 主面板分组标题的小眼睛浮层：点面板外任何地方都要自动关闭、不残留；点面板内不关；再点同一个眼睛按钮是关闭；点别的眼睛按钮关旧开新；同一时间只有一个。
  - 普通选书下拉（编辑世界书）里给已挂载全局书加「已全局」标签，样式与位置照「当前编辑」徽章。
- 改动：
  - `src/panel-manager.js`：`isOverviewView` 统一驱动 `activeGlobalBooks`/`currentCharBooks`（后者用 `getCurrentCharacterAvatar()` + `charOwners`，含附加书）；`pushOverviewPinnedSections()` 在总览先放「当前角色世界书」→「已开启的全局世界书」；角色组改为把当前角色书排到组首而不是移除；新增 `CURRENT_CHAR_BOOK_SECTION_ID` 折叠分支写 `settings.currentCharGroupCollapsed`；该组不出现在 pills、不显示眼睛按钮；`structSig` 加入当前角色与折叠状态。
  - `src/core.js`：默认 settings 增加 `currentCharGroupCollapsed: false`。
  - `src/panel-quick.js`：可见性浮层增加 document 捕获阶段的 `pointerdown` 外部关闭（共享气泡守卫会阻断普通冒泡），并对"再点同一个眼睛"做 300ms 同组标记避免重开；修复插入时误删的 `rect`。
  - `src/native-filter.js` + `style.css`：`renderSelect2OptionResult` 在 `showEditingBadge`（编辑下拉）时按 `getActiveGlobalWorldSet()` 渲染 `已全局` 徽章，配色与「当前编辑」同位置。
- 验证：单测 245/245；`native-picker-window` 19/19（新增：主面板分组顺序 `当前角色世界书 → 已开启全局 → 角色世界书 → 已收藏`、当前角色书在角色组第一位、当前角色组不在 pills、当前角色组可折叠、编辑下拉「已全局」徽章、眼睛浮层外部点击/再点同一眼睛关闭）；全量浏览器测试见下。
- 边界：当前角色组与全局组只在总览出现；「当前角色世界书」与「已收藏」可能重复列出同一本书（用户已确认可接受）；仍为模拟视口验证。

### 主面板收藏组标题与组合页分组行（2026-11-27 · v2.35.19）
- 用户要求（已确认）：主面板点进「★ 已收藏」后标题不要用折叠图标，要和其他分组的单组视图一样；全局世界书组合的「自由勾选新建组合」里，第一行 pill 是分组（★ 已收藏 → 用户自己的分组 → 未分组，不含角色书），第二行换行是范围（已选 → 全部 → 全局 → 非角色书 → 角色书），「已选」用黑底白字的强调样式；每个 pill 记住自己上一次的滚动位置（任意位置，不只底部），切回时恢复、首次进入在顶部；有挂载全局书时出现「全局」pill（紧跟「全部」），进入具体分组时隐藏已挂载的全局书行。
- 追加确认（2026-11-27）：
  - 全局下拉（`#world_info`）里已挂载的全局书单独置顶，排在「已收藏」上方；既已收藏又已挂载的书只进「已收藏」，并在该组内置顶。全局下拉的「全部」视图每次都默认展开「已收藏」组；普通选书下拉保持原来的折叠记忆，不默认展开。
  - 「当前聊天角色的世界书置顶」只做在**普通选书下拉（编辑世界书）**：任何分组 pill 下都置顶在列表第一位、不加分组标题，原分组里不再重复。全局面板与全局下拉都不做。
  - 电脑端角色卡「绑定世界书」的增强面板会探出酒馆页面：给该弹层加了打开后的实测夹紧（横向/纵向都拉回视口内 8px）。
- 改动：
  - `src/panel-manager.js` 的 PINNED 单组视图改为 `isSingleView: true` + `collapsed: false`，标题渲染成和其他分组相同的静态头，无 chevron。
  - `src/panel-quick.js` 组合编辑：`#wbo-cmb-pills` 拆成 `#wbo-cmb-pill-rows` 内两行容器（`#wbo-cmb-group-pills` 分组 / `#wbo-cmb-pills` 范围）；pill 点名、数量、颜色点按上述顺序重建；行上新增 `data-cmb-global` / `data-cmb-pinned`；`__global__`/`__pinned__` 两个新范围，进入具体分组时 `(!isGlobalBook || isChar)`；`editPillScrollState` 只记 `scrollTop`，切换前保存、切换后恢复；滚动宿主优先取 `#wbo-cmb-pick-list` 自身。
  - `src/native-filter.js` 全局下拉 `layoutGlobalGroupRows` 增加「已开启的全局世界书」置顶组（`ACTIVE_GLOBAL_SECTION_ID`），收藏组内已挂载书排最前，收藏组 `openByDefault: true`（只影响全局下拉）；普通编辑下拉的 `decorateGroupItems` 末尾把当前聊天角色书移出原组、预置到 `resultsList` 首位并加 `wbo-dd-current-char`，搜索时不干预；`attachGroupedSelectControl` 的 `positionPopover` 末尾新增 `clampPopoverIntoViewport()`。
  - `style.css` 增加 `.wbo-cmb-pill-rows` 两行布局与 `.wbo-pill.is-emphasis`（#16181d 底、白字、白计数）。
- 验证：单测 245/245；`organize-combos` 8/8（两行 pill 顺序、已选强调色 `rgb(22, 24, 29)|rgb(255, 255, 255)`、进入分组隐藏已挂载全局书、「全局」pill 可见该书、未访问 pill 在顶部、中间位置 120 与底部位置分别记住）；`native-picker-window` 16/16（主面板收藏单组视图静态标题；全局下拉组头顺序 `已开启的全局世界书 → 已收藏 → 角色世界书 → 测试分组乙`、收藏组默认展开；编辑下拉里当前角色书始终排第一；角色绑定弹层在右边缘时完整落在视口内）；`feedback-round` 15/15。
- 边界：仍为模拟视口验证；「其他」分组目前只有「未分组」，角色书只在第二行开关里；收藏分区不单独列书，只作为 pill 筛选；编辑下拉的角色书置顶在搜索中不生效（保留搜索结果顺序）。

### 敏感世界书检测排除角色世界书（2026-11-27 · v2.35.18）
- 用户反馈：部分角色世界书的标题带「肉」「敏感」等字样，被当成疑似敏感书并归组；要求检测敏感书时直接排除角色世界书。
- 改动：`src/core.js` 的 `analyzeSensitiveOrganizeState`、`src/panel-organize.js` 的 `sensitiveSet` 都按 `isInCharGroup` 排除角色组里的书——它们进普通书分区，不再出现在「疑似敏感世界书」页、敏感计数、全选敏感书与归组目标里；被用户显式 `exclude_from_char` 排除出角色组的绑定书仍按普通书检测（保留既有 M3 R4 一键归组行为）。导入归类路径本来就用 `eligibleNonCharacterTitles` 排除角色书，未改。
- 验证：单测 73/73（新增断言：角色书不进 `sensitiveBooks`、`charSensitive` 为空）；`organize-combos` 7/7、`import-organizer`＋`feedback-round` 25/25 通过。

### 全局下拉「全部」分组折叠（2026-11-27 · v2.35.18）
- 用户反馈：全局世界书下拉切到「全部」时，列表顶部只有一行裸的「已收藏」文字，没有分组标题样式也不能折叠；要求「学习普通下拉框那里的分组」，让「全部」下的分组同样能折叠展开。
- 改动（`src/native-filter.js` 的 `enhanceOpenGlobalDropdown`、`style.css`）：
  - 删掉原来那个自造的无样式 `<li>已收藏</li>`，改为在「全部」下按 `_latestClassification.orderedSections` 顺序重建结果行，为每个有书的分组插入标题行 `li.select2-results__group.wbo-dd-group-head.wbo-global-group-head`，复用普通选书下拉的吸顶背景与 chevron 箭头；已收藏排在第一位，文字格式与普通下拉一致（`已收藏 (1)`、`测试分组乙 (2)`）。
  - 点击标题走 `toggleDropdownGroupCollapsed(gid, false)`，与普通选书下拉共用 `settings.dropdownCollapsed` 记忆；折叠组内的行加 `wbo-global-group-collapsed` 隐藏，箭头旋转成折叠态。
  - 搜索中不插标题、不折叠，命中项直接平铺，与普通下拉一致；关闭下拉时清理标题行与新监听。
  - 收藏书只出现在「已收藏」组，所以它原来所属的分组会变空、不显示标题（与旧置顶行为一致）。
  - 点进「★ 已收藏」pill 与点进其他分组一致：进入即默认展开，只有本次手动折叠才收；不再继承「全部」里对收藏组的折叠记忆（`isDropdownGroupCollapsed(gid, true)` + `_isolatedFoldOverride`，桌面全局下拉、手机选书列表、增强浮层的收藏分区与标题点击一并统一）。
- 验证：单测 245/245；`tests/native-picker-window.browser.mjs` 14/14（「全部」下标题断言更新为 `已收藏 (1)`、`角色世界书 (1)`、`测试分组乙 (2)`，并断言标题 chevron 为 7px，新增折叠已收藏、折叠普通组、再次展开、重新打开下拉仍记住折叠状态的断言）；仓库全量浏览器测试 266 项中 262 通过，4 项因本机缺 `playwright` 未运行（floating-window、manager-favorites、prompt-preview 及 manager-tools 的触屏用例，与本次改动无关）。
- 边界：仍为模拟视口（桌面 1280×860、手机 390×844）验证，未在真实 TauriTavern／iOS 上点过；折叠沿用普通下拉的 mousedown 事件，触屏合成事件尚未真机核对。

### 本轮反馈修复（2026-11-27，单窗口直接修复，未提交）
- 用户说明自己是小白用户，允许直接改代码，不再要求多窗口 A/B 双审。本轮由单窗口完成修改与测试；未提交、推送、发布，未安装测试包，未操作 TauriTavern。manifest 仍为 2.35.16。
- 本轮范围按用户选择：做 B01/B02/B04/B05/B06/B07/B08/B03-D01；B09、B10 页面美化与 CSS 拆分这轮不做。
- 已修复：
  - B02：组合新建页书单填满到底栏，列表内部滚动；校验提示保持可见（`style.css` 组合书单规则）。
  - B06：角色书手动放入自定义分组也显示角色名（`core.js`）；手机单组或关闭分组时，有角色名的书改用插件选书面板，真实 option 文本不变（`native-filter.js`）；增强下拉复用旧行时，标题设置变化会刷新，恢复文件名时还原原文本。
  - B01：普通选书顺序为当前角色书 → 已开启全局书 → 各分组；隐藏组里已开启的书也可选；关闭全局后回原分组；开关全局时只重排编辑下拉框。三种选书（桌面、手机、增强）一致。
  - B05：点分组胶囊进入已折叠分组时本次展开，可手动再折叠；回到「全部」保持原折叠记忆，保存的设置不变（用户选「只在分组里展开」）。
  - B04：确认在左、取消在右：AI 整理、导入规则、组合编辑，条目分组的保存方案、新建分组、自动分组应用、放弃修改提示。其余对话框原本已是此顺序。
  - B08：排除分组改为「打勾=显示，划线+已排除=不显示」，快捷按钮改名为全部显示／全部排除／仅排除角色书，计数改为「显示 N 组 · 排除 N 组」；分组眼睛菜单改为「在…显示」。保存的 hiddenGroupIds 含义不变，旧设置原样读取。
  - B03-D01：点手机选书浮层外部关闭时，不再连带收起未固定的世界书抽屉；之后单独点外部仍会正常收起。
  - B07：iPad 竖屏（触屏、宽度大于 680、竖屏且高度不低于 900）下主面板和子窗口用满屏幕高度，手机选书浮层最高 640px；电脑、手机尺寸不变。仅模拟尺寸验证，需 iPad 真机看一眼。
- 验证：单测 245/245；本仓库 37 个浏览器测试文件 255/255（含本轮新增 `tests/feedback-round.browser.mjs` 21 项、`tests/native-editor-titles.browser.mjs` 5 项）。修复前对照：B01、B02、B05、B03-D01 的新测试在 HEAD 代码上失败，修复后通过。浏览器测试使用 `本轮材料/B03-R2-补充验证/formal-isolated-suite`（关闭浏览器扩展）和 `WBO_NATIVE_DRAG_ASSETS` 指向已有的拖动测试资源。
- 未运行：floating-window、manager-favorites、manager-tools、prompt-preview 四个文件依赖 playwright，本机未安装，未安装依赖。
- 中途全量测试曾发现两处由本轮引入的问题并已修：设置页漏导入导致打不开；全局书置顶后手机只剩一个分组时退回系统下拉。均已回归通过。
- 待用户验收：手机和 iPad 上实际点一遍普通选书顺序、分组展开、排除分组显示、点外部关闭不收抽屉；iPad 竖屏窗口高度。产物在 `本轮材料/本轮修复/`（日志、截图）。

### B11 新写手接任与隔离复现（2026-11-27）
- 新窗口已接任唯一写手；用户允许直接修复，并表示后续不必再走多窗口双审。本轮仍未改产品代码，未操作 TauriTavern。
- 新增探针 `本轮材料/B11-角色书相邻切换/probe-real-enhancer.browser.mjs`：加载未改动的真实下拉美化脚本（`ref-enhance-script.js`，取自 `参考仓库/下拉框美化.json`），先进入角色聊天、点角色卡地球打开角色书，再依次选紧邻书和下一本，断言下拉选中项、实际加载书名与正文。`probe-real-enhancer.log` 中 3 项失败均为夹具问题（按钮零尺寸／抽屉未开）；修正后 `probe-real-enhancer-v2.log` 为 3/4 通过，唯一失败是桌面未选书状态下弹层未打开（夹具入口问题，未进入产品断言）。真实 Select2 加真实美化脚本、手机触摸加真实美化脚本两条路径首次点紧邻书即正确加载正文，**仍未复现假切换**。
- 静态核对：插件各选书入口按 option 元素或实时 world_names 重算索引后再触发 change，未找到首次点击写错值的路径。宿主 `#world_editor_select` 的 change 处理（公开源码 6381 行）没有“只认最后一次”的保护，两次重叠的 `showWorldEditor` 后完成者会覆盖先完成者；若进入聊天后角色书被再次重载（例如条目分组按存档恢复路线写盘后 `reloadEditor`），用户在其加载完成前点紧邻书，就会出现下拉显示新书、正文仍是角色书。这是当前首要假设，**未经运行证实**，不据此改代码。
- 下一关：请用户做一次最小对照（见本轮回复），优先确认关闭本插件后是否仍复现、等待几秒后正文是否自行变化、条目分组测试功能是否开启。
- **结论（用户现场确认）**：B11 由用户 TauriTavern 中仍启用的旧版独立扩展「世界书条目分组」0.3.8 冲突引起；用户停用该扩展后问题消失。该扩展作者同为 Mio-Ame（仓库 `worldbook-entry-groups`），功能已内置于本插件，按用户要求不修复旧扩展。本插件未改代码，B11 关闭。内置条目分组的「切换存档恢复路线」默认关闭；若用户开启后再遇到同类假切换，再按本节探针复查。

### 本次窗口移交（2026-11-27）
- 用户要求转交另一窗口／agent；接手快照已写入 `本轮材料/B11-角色书相邻切换/交接说明-2026-11-27.md`。该文件仅为接手入口，持续进度仍只维护本文件。
- 本窗口在交接说明写完并核验后停止工程操作；新写手接任后先检查工作区，避免两边同时修改。本次只写交接说明与此进度条目，未运行新测试，未改产品源码、宿主或冻结审查材料。
- 最新授权边界不变：不再操控用户 TauriTavern，现场由用户自行复现；B11 根因未确认、未修复、未送审。保留已有 B03 R2 改动与所有失败／未验边界。

### 最新边界与 B11 现象纠正（2026-11-27）
- 用户要求停止操控其 TauriTavern，真实宿主由用户自行复现；已停止窗口交互，后续不再主动操控该实例。继续在项目内做源码分析、隔离测试与审查材料准备，不把此前「可以使用看看」作为继续操作授权。
- B11 是“假切换”：点击后界面有变化，但实际仍停留在原角色世界书；点击下下本才正常。不能描述为界面卡死。验证须同时记录下拉显示、选中 option 的书名／值、实际加载书名和条目正文，不能仅凭标题变化判定成功。
- 本轮未改产品代码；保留 B03 R2 的 native-filter.js +20/-3。HEAD 为 0893235f21dc2510a3839a2cc400ec9ae7561665，源码 SHA-256 bfa4a480f0f3e8025257efabf9b9d4acf10e6bf0bdd67c4f82e6a37178fe5839。B11 探针在 本轮材料/B11-角色书相邻切换/，首次6项均为浏览器启动失败；修正后四路径8项为7通过、1真实Select2占位入口未打开，不能记作产品红测。之后给探针增加正文及实际加载书名断言，编号变更假设单项通过，尚未得到可复现的产品失败。
- 公开宿主对应版本源码已仅下载到项目材料。异步正文加载竞态、选项缓存、宿主刷新等均为待验证假设，没有确认根因，不据此实施修复。尚未准备可供修复方案双审的固定包，不声称已送审或已修复。
- 已加载 TavernWeave 路由 sillytavern-extension-dev（snapshot 2026-08-16），ST-A0／ST-D5／ST-E5；目标仅为B11完整选书流程，保护分组、设置及未保存内容，CSS和其他功能另批。下一关是用户现场复现证据与本地隔离红测，之后改前双审；未安装、提交、推送、发布或设为driver-accepted。

### 本轮需求总表与美化顺序（2026-11-27，已对照本轮用户消息）
本表汇总需求，不将「已登记」视为「已实现／已验收」，也不把询问中的候选功能变为必须实施。详细证据及审查回应保留在下文；新决定优先于较早候选。

| 编号 | 分类 | 用户需求与当前状态 |
| --- | --- | --- |
| B03 | 必须修复 | 普通选书搜索下拉消失、输入法仍在。局部关闭清理已修、R2双审与隔离补验完成，测试包已备；原视频误关根因及真实宿主验收仍开放。 |
| B03-D01 | 必须修复候选 | 审查发现外部关闭可能连带收宿主抽屉；模拟已观察，真实ST影响及独立流程仍待验证，不与原视频直接认定同根因。 |
| B02 | 必须修复 | 全局组合下方大块空白，已隔离复现，修复与新版本双审待做。 |
| B06 | 必须修复 | 普通选书要求角色名却显示文件名，需追查引入版本。三条条件已隔离复现并有历史追溯；具体现场条件、修复和双审待做。 |
| B11 | 必须修复 | 进入角色聊天后角色世界书置顶并成为正在编辑；紧接着下一本首次点击不能切换，再点后一本文可切换。当前优先排查此完整选书流程；隔离夹具校正中，真实宿主未确认复现，未改产品，改前双审待准备。 |
| B01 | 已有功能优化 | 普通选书中已开启全局书直接置于列表前部，不必展开原组；隐藏组已开启书须可选。最新偏好已登记，未实现，角色／收藏相对排序待该批明确。 |
| B04 | 已有功能优化 | 对话框左侧确认、右侧取消；目标已登记，适用对话框清单及视觉／键盘顺序待核对，未实施。 |
| B05 | 已有功能优化 | 下拉点进某分组后默认展开，直接挑选组内内容；范围及折叠记忆边界待该批明确，未实施。 |
| B07 | 已有功能优化 | iPad／平板竖屏适配；已有专项登记，含触控、下拉／窗口边界、软键盘、滚动、底部按钮及横竖屏状态保护，未实施。 |
| B08 | 已有功能优化 | 排除分组用划去等方式表达，避免勾选被误解为启用；具体交互方案待确认，不倒置已有保存设置，未实施。 |
| B09 | 已有功能优化＋新增功能候选 | 一键批量开启／关闭全局书的必要性与范围评估。已有全关／撤回需先评估入口；新增按范围开关及全库开启不当已确认范围，未实施。 |
| 后续条目分组 | 已有功能优化／具体需求待补 | 完善现有测试功能；先收尾当前反馈，再按单一使用流程确认小批次。默认关闭及测试定位保持，分组／设置／方案／撤销／未保存编辑受保护，未开始。 |
| CSS 拆分 | 独立维护批次 | 修复稳定后单独保持行为拆分，保留入口与样式顺序，不夹带功能或美化；未开始。 |
| B10 | 已有功能优化 | 页面美化，用户认为当前页面仍不够好看；作为正式main版之后的独立阶段，新登记，未设计／未实施。 |

- 最新阶段顺序：先按已确认小批次完成反馈修复、适配及功能完善，逐批独立双审与验证；CSS保持行为拆分单独安排并完成验证；正式版main推送完成后，再进入B10页面美化。条目分组仍在当前反馈之后，候选需求先明确范围，不能借「修复所有内容」无限扩张。
- main是用户新提出的未来正式交付目标，替代把dev作为永久终点的理解；本消息仅登记阶段顺序，不等于授权现在提交、合并、推送或发布。正式交付前提供具体版本、差异、验证与遗留边界，按届时明确授权执行。美化不得提前夹入修复或CSS拆分。
- B10到期先列当前页面问题和视觉方案供用户预览，再按一个完整使用流程分批实施；沿用唯一写手＋A／B独立只读审查、新快照复核及最多两轮规则。验收须含桌面、手机、iPad竖屏、明暗主题、窄窗、软键盘、可读性和操作可达性，保持已有功能、状态与未保存编辑；当前不启动视觉设计或修改样式。
- 协作与产物要求均已保留：唯一写手实施／测试／登记；两名审查者只写各自指定报告，正文不铺窗口；意见逐条编号回应，严重争议交独立新会话。所有产物与临时输出在本项目内，不输出C盘；不改宿主数据、不安装编排框架、不擅自调用付费模型，未经本轮明确授权不提交／推送／发布。
- 本次只补总表与B10阶段安排，未改产品／测试／冻结审查包；当前执行焦点仍为B03真实宿主验证准备，不提前开始B01／B07／B10或CSS拆分。

### 最新补充：B01 全局书直接置顶偏好与 B03 测试包（2026-11-27，仅登记与准备）
- B01【已有功能展示优化／未实施】：用户最新倾向为普通选书中将已开启的全局书直接显示在列表前部，无需先展开原归属分组；较早的临时「全局」筛选入口是历史候选，当前展示方向按此新偏好整理，不把旧候选当作已实现。源码核对 `src/native-filter.js` 的 `applyEditorWorldSelectFilter` 与手机普通选书 `bareBooks`：目前前部直显主要针对当前角色书、隐藏组中的当前编辑书，并非全部已开启全局书自动置顶。
- B01 候选边界：仅调整普通选书的展示，不新增永久全局分组、不改 assignments、不自动写入收藏或改变宿主全局开启集合；同一本书在同一视图出现一次，关闭全局后按既有角色／收藏／分组身份展示。用户已要求隐藏组中的已开启书在全局相关展示中可选，此需求继续保留；其他隐藏设置保持原样。当前角色书与收藏已有优先规则不因「直接置顶」被默认为推翻，具体相对顺序在 B01 小批次方案中列清后按确认范围执行。
- B01 批次仍为「打开普通选书→查找已开启全局书→搜索／选择编辑→关闭重开」。验收覆盖原生、手机与增强路径，检查无需展开原组即可选中、去重、开关后位置恢复、隐藏组例外、角色／收藏交集、书名身份与宿主索引正确、未保存编辑不丢失；本轮不实施 B01，不混入 B03、全局批量开关、CSS 拆分或条目分组。实施前提供新版本差异和精简审查包，由原两名审查者独立检查，旧结论不代替新版复核。
- B03 测试准备已完成：`本轮材料/B03-R2-真机测试包/`，准备标识 `B03-R2-H1-local-package`，候选仍 `v2.35.16+B03-R2.927171045875`，manifest 仍 2.35.16。冻结89项输入核验；33个运行文件打包／解压逐字节一致，30个JS语法及109个静态相对模块引用检查通过，manifest检查通过。ZIP SHA-256 `eb6554c77e9a4e912199d893ace6a7573ebf54e1e9ed051cfea38233d31a7775`，444996字节；运行清单 SHA-256 `780d3b784b07c6960bd2463e70e786728f4e234ad62983c13d4666f870ada042`。包仅含运行文件，不含私人反馈、报告、浏览器profile、宿主数据或设置；未安装、提交、推送或发布。此前 `B03-R2-真机测试准备/打包未完成.txt` 是保留的失败记录，不是成功测试包。
- 设备信息以用户新回复为准：用户电脑为 SillyTavern＋Edge，手机为 iOS TauriTavern；原反馈者设备未知，之前「应该安卓」仅未证实猜测。自己两端通过只能证明对应路径，不能代替反馈者复验、关闭原视频根因缺口或设为 driver-accepted。下一关先核对指定测试实例的安装入口、实际加载文件及备份回退，再取得具体安装授权；插件源码ZIP不用于整包数据导入，不擅自改真实宿主，不要求用户现在安装或操作手机。操作单入口 `本轮材料/B03-R2-真机测试包/先看这里.md`。

### 最新断点：B03 关闭清理 R2 双审与隔离补验完成，真实宿主待验（2026-11-27）
- 候选 `v2.35.16+B03-R2.927171045875`；HEAD 仍 `0893235f21dc2510a3839a2cc400ec9ae7561665`，dev，manifest 仍 2.35.16。产品仅 native-filter.js 对 HEAD +20/-3；新增专项 22/22、单测 245/245；相邻整轮 54/56，其中夹具 bad port 单项原样复验 1/1，连续全局触摸超时仍未解决。原视频自动消失的根因仍未定位，B03 未关闭。
- R2 材料及各自入口：`本轮材料/B03-关闭清理-R2/审查包/reviewer-A-R2.md`、`reviewer-B-R2.md`。用户人工转交；未自动发送或调用模型。报告分别写 `本轮材料/反馈/审查者A-B03-R2.txt`、`审查者B-B03-R2.txt`，正文仅在文件中。此为最后常规复核轮，两份新版意见均已返回；不沿用 R1 的无阻断结论，不设 driver-accepted。
- A、B的R2现已收齐；A原报告SHA-256 `120167b25a8f373bd807dde086b9ef27481d54f8ef3bcf680cfe5837e36f7a3c`，B原报告SHA-256 `45c6c443c99ff325e982084aaa8b9075f0bbbdf1ce9aa68103f94976a58b6698`。两人均认为新快照代码无阻断，但保留验收缺口，不能关闭B03。B全部意见的编号回应及补验见下方新记录；不覆盖原报告或冻结包，不增加R3常规复核，不把审查意见当Git／发布授权。
- S1补验仅在项目内复制的测试helper增加 `--disable-extensions`：HEAD／候选交替各3次，共6/6通过（每次30个touchStart＋30个touchEnd）；正式夹具同样单行变化后原六文件56/56通过。原54/56及原6次触摸超时均保留，不回写成全绿；支持启动环境干扰方向，但未定位具体扩展或原视频根因。源码／测试89文件、R1包16项、R2包39项逐项核验未变。证据入口 `本轮材料/B03-R2-补充验证/补充证据包/README.md`；下一关为原自动消失的真实宿主／手机复现及未验边界，不进入其他功能或CSS拆分，不设driver-accepted。
- 最新全局批量开关询问已登记 B09；已有“关闭所有全局”和“撤回切换”，新增范围开关仅候选。B01/B02/B04/B05/B06/B07/B08/B09 未夹入，条目分组及 CSS 拆分均未开始。保留全部已有改动及未跟踪 `.claude/`，未提交、推送、发布或改真实宿主。以下按阶段保留历史证据；历史“尚未返回”不代表当前状态。

### 下一轮协作与反馈（2026-11-27，仅文档准备）
- 协作规范及主窗口／只读审查提示词见根目录 `协作指南.md`；采用单窗口统筹、唯一写手、按需独立审查。提示词不等于只读权限；未硬隔离时只转交材料，不开放工作区工具。
- 工作区现有未跟踪的“问题反馈”含两张图片、一段视频；仅按文件名登记普通选书全局书展示、组合页空白、手机搜索框与输入法问题，尚未查看媒体、复现或修复，不纳入提交。
- 先修反馈，再单独评估 CSS 拆分：主样式 8,509 行／206,826 字节，条目样式 3,250 行／82,042 字节。建议保留现有两个入口，按显式顺序抽取并拼接，不混入选择器重排或视觉修改；本次未实施拆分，不宣称性能改善。
- 本轮只创建协作指南并更新此记录，未改运行代码、配置、模型接入或权限，未提交和推送。后续执行与发布分别核对授权。

### 后续条目分组协作约束（2026-11-27，本轮追加）
- 顺序：先完成当前 B01/B02/B03 反馈的复现、修复、两名独立只读审查与验证，再进入条目分组；CSS 拆分独立安排，不混入 bug 或功能修改。
- 本窗口为唯一产品写手，独占源码修改、补丁、测试与进度登记。两名审查者独立阅读同一脱敏版本材料；用户随后明确允许审查者仅写各自指定报告文件，正文不铺在聊天窗口，不改源码、测试、规则、进度或他人报告。工程只读隔离未确认时仍人工转交材料，不据此宣称已配置硬权限。
- 后续具体需求先登记在本文件，分为「必须修复的问题／已有功能优化／新增功能」。目前仅收到完善方向，尚无具体条目分组需求；不据此扩展功能范围。
- 按依赖整理小批次，每批只覆盖一个完整使用流程，先说明本批范围、排除项及验收，再按确认范围执行；不随单条需求即时改代码。
- 每批固定新版本／工作区差异标识与审查包，两名审查者独立检查；旧版结论不得代替新版复核。审查意见逐条编号回应：已修复＋证据、拒绝＋依据、待验证＋证据缺口；最多两轮，严重争议转独立新会话仲裁。
- 保护边界：维持条目分组的测试功能定位、默认关闭状态及用户设置；保护已有分组、开关方案、撤销记录与未保存编辑内容。未经本轮明确授权不提交、推送或发布。

### 当前反馈预审 R0（2026-11-27，本轮现场证据）
- 基线 dev / v2.35.16 / HEAD 0893235f21dc2510a3839a2cc400ec9ae7561665。产品源码及仓库测试无改动；源码＋测试路径/字节哈希清单 SHA-256 为 9d7b8849ea980688cfd73e5c8a6eabc3fbf493cec9b5fc5cb5925e61bde321c1。本轮仅在本文件追加约束与预审断点，进入时的 +6 行和未跟踪文件全部保留。
- 已实际查看两图并解码视频，媒体仅留本地，不纳入审查包或提交。以下证据更新上方「仅文档准备」阶段的未查看状态，不倒改历史记录。
- B03【必须修复／根因待验证】：视频约 2.74 秒出现键盘、约 3.42 秒下拉消失，键盘仍在；仅能确认现象。当前原生路径已有聚焦/高度变化保护。隔离 Edge 的 390×844→390×520 原生与刷新移除增强路径保留同一输入、焦点与文本；增强事件探针同样保留输入，但抽屉状态异常，不能认定有效现场复现。首次探针零尺寸点击失败属于夹具问题。缺真实 iOS 键盘/手势及关闭调用链，尚不猜测修复。
- B02【必须修复／隔离复现】：手机组合新建页 37 本中性书；书单高 210px，可用中部 534px，scrollHeight 1259px/clientHeight 208px，列表下方至底栏 314px。候选为组合书单专属高度/滚动修正，不改共享 AI 书单或拆 CSS；期望布局断言为红。
- B01【已有功能展示优化／隔离复现缺口】：普通选书无独立全局书入口；中性全局书仍在原组出现一次，未证明漏书。候选只读临时全局筛选分组，保留原分组、当前角色与收藏规则；新增入口的期望断言为红。
- 按完整流程拆候选批次：①普通选书搜索输入与关闭（B03，先补观测）；②组合新建/筛选勾选/保存或取消（B02）；③普通选书全局筛选/搜索/选择编辑（B01）。两名改前审查返回后按确认范围实施；每批新版本标识、新包及两名独立复核，CSS 与条目分组仍后排。
- 基线探针由唯一写手运行，均带 node --max-old-space-size=1024 --test --test-concurrency=1。首轮 B01/B02 为预期红测，B03 为夹具错误；修正临时事件打开方式后仅 B03 探针 1/1，但有上述有效性缺口，不计为现场验收。未跑完整回归，未改 tests、manifest、样式缓存号或产品版本。
- 材料已迁至项目内 `本轮材料/反馈预审-R0/sanitized-review`：reviewer-A-R0.md（逻辑边界）、reviewer-B-R0.md（手机交互/布局/清理）、source-sha256.txt。两包独立使用同一产品快照，仅含匿名现象、最小源码节选、方案和验证方法；不含原始反馈。浏览器临时夹具、失败及对照日志、私人视频抽帧在同级上层目录，仅供本地诊断，不转交整个材料目录。R0 两包保持原字节，包内文档哈希是其冻结时记录，不代表后续 NEXT.md。
- 审查状态：A 已返回，原文为 `本轮材料/反馈/审查者A.txt`，SHA-256 `fa85cce0cbb5337da61252ef0105ca0bf932f33c6fd2109fef63cb904c2eb334`；B 未返回。A 的逐条回应见下表，未修改 A 原文，不将 A 的意见或写手回应提前提供给 B。当前仍人工转交，未自动接通或调用外部模型；审查报告写文件是用户新增的有限授权，未配置共享工作区硬隔离。
- 下一关：等待 B 的独立改前审查；补足 B03 复现证据后确定各批最小修复。自动化不能代替真实宿主和手机验收；未经本轮明确授权不提交、推送、发布。
- 报告输出补充要求已存于 `本轮材料/反馈/审查报告输出要求.md`，可分别随各自冻结包人工转交：正文和建议 diff 仅写自己的指定报告，窗口只回复路径及状态；B 的本次位置为 `本轮材料/反馈/审查者B.txt`，A 现有原文不覆盖。仅放开报告写入，不扩展工程权限；未声称已向审查者发送。

### 审查者 A 的 R0 逐条回应（2026-11-27，改前静态核对）
以下均对产品快照 `0893235 / 9d7b88…21c1`，不是修复后结论。本轮只读源码核对和文档登记，未改产品、未应用建议 diff、未运行新测试。状态「待验证」包含已找到静态依据、但尚缺实现或运行证据的事项；不代表拒绝，也不关闭争议。

| 编号 | 回应 | 已核对依据与缺少的证据 |
| --- | --- | --- |
| A-01 | 待验证 | `core.js:1989` 的安全例外只接收本次传入的选中/编辑/当前角色状态；编辑筛选 `native-filter.js:1420` 未传全局开启状态，不可见选项进入游离表，隐藏组全局书漏候选的静态风险成立。缺三类选择器的隐藏组运行复现，以及全局视图是否临时显示隐藏组书的范围决定；不擅自采纳新增「隐藏分组」标记或提示文案。 |
| A-02 | 待验证 | 同意把全局作为过滤条件，不新增真实 optgroup、不复制相同 value 的选项。当前没有 B01 补丁；缺前后 option 数量、原分组计数与全视图去重证据。 |
| A-03 | 待验证 | `native-filter.js:3900` 的编辑记忆与 `4439` 的 `_activeGlobalPillId` 分开；增强共用函数仍需按角色门控。保留 ID、防持久化、非空记忆及清空后回落均需新实现与三路径验证，不能以现有 PINNED 行为替代。 |
| A-04 | 待验证 | 已有 `getLiveWorldIndexMap:937`、`syncSelectOptionsWithLiveWorldNames:970`、`ensureEditorOptionAttached:2438` 做宿主索引校正与失效清理，应优先复用，不能认定现有代码已存在错开书。缺 B01 新路径对删除/改名/索引移位和权威空书单的回归。 |
| A-05 | 待验证 | 手机 bare 与 sections 分离且去重；全局过滤须覆盖二者并排除非全局当前角色书。缺重叠夹具、当前编辑标记及点选前后全局开启集不变的证据。 |
| A-06 | 待验证 | 接受入口可发现、独立视图不受原组折叠遮挡、复用现有主题的方向；位置与零全局时显示/回落尚需和 A-03 一起定案。缺 390px、多分组、搜索和主题/增强对照，不把「不展开也必可见」当现成结论。 |
| A-07 | 待验证 | `panel-quick.js:799` 确认保存校验失败写入书单后的状态行，故原候选外层滚动方案需重审；保存来源为 `pickedSet`（796），不是读取列表勾选 DOM。未见该流程保存/恢复书单 scrollTop，不能把这一推测登记为已有缺陷。建议 CSS 尚未运行；缺长/短/空列表、状态可见、勾选后位置、键盘与按钮命中证据。 |
| A-08 | 待验证 | 同意基线程序聚焦＋尺寸变化不足以覆盖真实 tap，增强 drawerOpen=false 也不能计有效通过；R0 包已标明该限制。缺有效性前置断言、触摸序列、visualViewport 位移与真实手机证据；未以旧探针否认 B03。 |
| A-09 | 待验证 | 可优先在隔离诊断中记录关闭来源、焦点与视口几何，区分 DOM 被移除和移出视区；当前未加产品 reason 参数、日志或复制按钮。缺真实消失时调用链；新增诊断构建及界面按钮不自动成为本批交付范围。 |
| A-10 | 待验证 | 视频能确认键盘与下拉的时序，不能仅凭样式断言实际 DOM 所属。缺宿主/系统/插件版本、原生或增强类型，以及静置、英文/中文合成、滚动、收键盘三状态对照；尚不要求用户重复提供已存在素材。 |
| A-11 | 待验证 | `closePicker:2037` 直接移除 overlay，未主动 blur；`flushPinDirtyOnClose:84` 会先清 dirty 再重算，已有避免重复 dirty 刷新的保护。局部 blur 与一次关闭标记为候选清理改动，不能据此认定 B03 根因；缺不影响外部输入、合成输入、各关闭路径与停用清理的测试和手机证据。 |
| A-P1 | 待验证 | 全局集合纯函数示意仅供参考，优先复用既有排名/宿主校验；尚未引入新导出或新抽象。缺三路径适用性、隐藏候选边界、未知排名和去重验证。 |
| A-P2 | 待验证 | 环形缓冲示意未运行，若采用应限临时诊断并不采集书名/文本；还需限制目标标识，防带私人标识的 id。缺启停清理、容量和实际采样有效性证据，当前未加常驻诊断。 |
| A-M01 | 待验证 | 补查可见性本体、手机 options 来源及 bare/section、点选路径；提供给审查者的 R0 节选仍不完整。缺新批次补充源码和运行断言；相关边界归 A-01/A-04/A-05。 |
| A-M02 | 待验证 | 编辑和全局胶囊记忆在当前源码分别存储；增强路径的门控和新虚拟 ID 仍需实施后验证。缺重开、清空、跨选择器记忆互不污染证据。 |
| A-M03 | 待验证 | `applyGlobalWorldSelectFilter:1271` 传入 `isSelected`，`core.js:2000` 选中直接可见，故正常过滤保留已开启项；全局 DOM 优先读取与宿主重建竞态尚无新运行证据。 |
| A-M04 | 待验证 | `positionPopover:1951` 已使用 vv offsetTop/height；冒泡守卫 `49` 含 touchstart；胶囊扩展 `4019` 用局部 MutationObserver/ResizeObserver，在脱离 DOM 的 size 回调中断开。增强视口处理和关闭后 observer 实际释放仍需进一步核对，不以静态清理分支当运行验收。 |
| A-M05 | 待验证 | 已查明状态写入、保存来源及样式位置；主样式仅共享书单 210px 限高，手机 step-scroll 规则调整 padding，未找到组合专属覆盖。缺 A-07 提议落地后的尺寸/滚动/校验提示验证。 |
| A-M06 | 待验证 | 普通手势开启全局入口会互斥收起编辑选书，支持优先每次开窗读取、不新增常驻订阅；尚未把程序改状态或宿主重建的边界跑完，不据此关闭所有状态同步问题。 |

注：A-M01～A-M06 对应 A 原文「材料不足 / 未验边界」六组补充，A-P1/P2 对应两段示意；原文、编号主项及补充均已回应。B 未返回前不实施；收到 B 后统一核实但保留各自来源。后续改动固定新快照、最多两轮复核，严重争议转独立新会话仲裁。

### 审查者 B 的 R0 逐条回应与首批边界（2026-11-27）
- B 原文 `本轮材料/反馈/审查者B.txt` 已完整读取并保留，SHA-256 `35489ecaf210770375be95fee4b0d4dcb3f4bd50eed106129d1ba83d4d8ceac5`。R0 两份独立审查均已返回；不存在自动外部模型调用。
- 用户本次补充：B01 的「全局」入口须显示隐藏分组中已开启的书，其他视图和隐藏设置不变。此决定解决 A-01/B-11 的产品取舍，不等于隐藏选项临时挂载方案已验证。设备仅知「应该为安卓」，系统、宿主、浏览器版本和增强状态未知；不得把 iOS 推测当现场事实。
- 唯一写手补做隔离诊断，文件及日志位于 `本轮材料/反馈诊断-R0B/`。初次受限环境两项均在 Page.enable 超时，未进入产品断言；放行后重跑正常执行。最新基线 `b03-baseline-product-path.log` 为 1/2：原生和移除增强刷新两态真实触摸事件＋合成事件＋模拟高度改变保留同一输入与焦点；增强态没有可见编辑触发器，判为夹具无效，不算通过。新增红测确认产品从分组切到普通选择框时直接移除浮层，五个全局监听在 resize 后仍残留；正常关闭及最终 stop 路径均归零。该清理缺陷不等同于视频根因。

| 编号 | 回应 | 核对依据、证据或缺口 |
| --- | --- | --- |
| B-01 | 待验证 | `positionPopover:1956–2005` 已使用 visualViewport 的 offsetTop/height，不能把 H2 的「完全未考虑」当已证实缺陷；`bindDrawerSafeBubbleGuard:49–55` 已拦 touchstart。现有 touch/composition 模拟仍无真实软键盘或视口平移。缺消失当刻的关闭来源、DOM/几何与抽屉状态；不新增 localStorage 调试设置或关闭后日志界面，不调视口阈值。 |
| B-02 | 待验证 | closePicker 缺显式局部 blur 与防重入，静态事实成立；`flushPinDirtyOnClose:84` 先清 dirty，不能断言已有重复收藏写入。首批仅补本浮层焦点释放、关闭幂等及迟到搜索清理，需先红后绿与外部输入保护证据；手机键盘行为仍待真机。 |
| B-03 | 待验证 | `schedulePopoverSweep:5927` 只增强节点，不移除手机浮层；5991 是目标匹配。另找到真实产品路径 `syncMobileEditorTrigger:1731–1734`，模式关闭直接 remove，最新红测确认五个全局监听残留。首批从移除入口走统一 close，并为已脱离浮层的既有事件入口补清理；缺改后循环、停用和回归证据。 |
| B-04 | 待验证 | 用户仅能确认可能安卓；没有 scale、innerWidth/clientWidth 分离或旋转事件时序证据。保留现有宽度基准及阈值，缺真实设备几何记录，不凭平台猜测改逻辑。 |
| B-05 | 拒绝（本批提前优化） | 现无同帧重复定位成本、抖动或长任务证据，改成 rAF 会改变定位时序。按 B 原建议保留现状；未来有测量再独立评估，不把未优化称为已验证无性能问题。 |
| B-06 | 拒绝（缺少 init/teardown 的前提） | `startNativeObservers:5682` 首先 stop；`stop:6136–6139` 遍历 closer，`6205–6208` 移除两类 guard 后置 null；`teardown:6249` 先 stop 再移除节点。无须重复新增同套注销。增强刷新及多次启停的运行边界仍需后续验证，不据静态核对关闭这些边界。 |
| B-07 | 待验证 | `detectEnhancedPopoverRole:510–513` 成功识别后会置 null，`stop:6132` 也置 null；「只在下次触发器才覆盖」并非所有路径成立。未成功开启且超过 750ms 时有残留引用的风险尚需中止场景及堆证据；立即去掉 previous 会破坏新旧共享容器识别，暂不应用建议 diff。 |
| B-08 | 待验证 | 状态行确实承载保存校验失败（panel-quick:799）；共享书单 max-height 为 210px。采纳后续 B02 保持列表内部滚动的方向，不用 JS 测高。外层 step-scroll 有 flex/overflow/min-height 的 !important，但未找到组合列表针对 max-height 的覆盖。缺长短空列表、极矮窗及状态/按钮命中验证，不直接照搬 96px。 |
| B-09 | 待验证 | 接受虚拟过滤、编辑角色门控、三路径一致与无分组场景入口可见的要求；`core:467` 已枚举 SPECIAL_GROUPS，虚拟 ID 不加入该枚举。候选集只取已挂载 option 的建议不足以满足用户新增的隐藏书显示决定，须结合权威书单校验和现有重新挂载能力。缺新方案及重叠矩阵回归。 |
| B-10 | 待验证 | `getEnhancedPopoverOptionText:395` 优先 wboEnhancedWorld，排除 UI 子节点并 trim；包装函数 `4906` 在全局角色还按实时 value 校正。`applyGlobalWorldSelectFilter` 给可见性函数传入已选状态，core 选中例外保留开启项。缺别名、首尾空格、隐藏组与宿主重建的运行对照，不能仅据 getter 名称判定错配。 |
| B-11 | 拒绝（继续隐藏的产品方案） | 用户已明确选「全局中显示隐藏组已开启书」。采用例外视图方向，保护其他视图、设置、开启集与宿主索引；不将高风险提示忽略，重新挂载和回退机制在 B01 专批实现并重新送两位复核。 |
| B-M01 | 待验证 | 已补读 onGlobalDismiss 全文、开窗前互斥/同步、overlay 挂 body；需将相关完整函数放入改后包，缺新实现的关闭边界运行证据。 |
| B-M02 | 待验证 | 已补读定位、冒泡守卫、合成输入及 80ms 搜索延迟和 flush；输入节点不因搜索替换，但 close 当前未取消局部 searchTimer。首批补迟到回调验证，真机仍未验。 |
| B-M03 | 待验证 | 已检索 remove、sweep 与 closeAll；正常互斥先遍历 closers，stop 先清理再 DOM remove。产品模式切换存在绕行，已红测；外部直接移除的恢复边界同批验证。 |
| B-M04 | 待验证 | 注册/停止/teardown 全文已读，静态注销存在，见 B-06。缺循环启停后的监听计数与增强移除对照。 |
| B-M05 | 待验证 | 组合 change 只更新 pickedSet 与过滤，未发现重渲染时保存恢复 listEl.scrollTop；搜索显式重置的是外层 scrollTop（946）。后续 B02 改滚动层必须同步核对搜索定位，不把 A/B 的滚动读写推测当已证实。 |
| B-M06 | 待验证 | getOptionText、SPECIAL_GROUPS 枚举、模块内 _dropdownMemory 和桌面 PINNED 均已补查；编辑与全局记忆分开。缺新全局虚拟 ID 的三路径实现、持久设置零污染证据。 |
| B-M07 | 待验证 | 缺用户实际宿主版本及其抽屉关闭源码；当前只用模拟宿主，不将模拟的 document click 逻辑冒充现场版本。 |
| B-C01 | 待验证 | 同意所给五组 add/remove 引用与标志匹配；运行显示正常 close 会归零，模式切换直接 remove 才绕过 close。缺本批修复后的全部路径验证。 |
| B-C02 | 待验证 | observer 在 close 中先断开再移除 DOM 的顺序已核对；缺本批局部 blur 引发重入及停止后的实际计数验证。 |

B-M01～M07 对应 B 的七项补充材料，B-C01/C02 对应两项未发现问题的核对，不漏登。所有残余证据缺口保持开放，用户的范围决定不替代工程复核。

首批范围沿用 R0 中 B03 的完整流程「打开普通选书→搜索/合成输入→选择或关闭→回到原界面」，本次先落已复现的清理缺陷及局部焦点释放。仅允许 `src/native-filter.js` 的手机浮层生命周期、相应回归测试和本文件记录；不改视口算法、阈值、实际宿主、设置默认值或新诊断 UI。B02/B01/B04、条目分组和 CSS 拆分均不混入。验收：模式切换、显式关闭、外部移除后既有事件、连续关闭与启停后全局监听归零；搜索延迟不改已移除节点；不误 blur 外部输入；保留原生触摸/合成/高度变化行为。自动化清理通过仍不代表视频问题已修，真机证据和增强有效夹具继续待补。

### 后续需求登记（2026-11-27，待分批确认）
- B05【已有功能优化／新登记，未实施】：用户要求「下拉框中点进某个分组应该默认展开」，进入分组后应直接看到组内可选项，避免再次展开。后续按「打开下拉→点进分组→挑选项目或返回」单一流程整理，核对普通/全局选书、手机/桌面/增强路径的适用范围，验收已有折叠组点进后可选、切换与搜索一致、之后仍能手动折叠；需在该批明确是否只影响本次进入的视图与折叠记忆。不随本条即时改代码，不混入当前 B03 关闭清理，也不据此改条目分组默认状态或 CSS 拆分。

### B03 关闭清理实施与 R1 复核状态（2026-11-27）
- 唯一写手已实施 `src/native-filter.js` 手机普通选书局部关闭清理：模式关闭先走统一关闭；关闭防重入；取消 80ms 搜索任务；仅释放本浮层内焦点；现有 viewport／dismiss／drawer 事件发现浮层已脱离时补做清理；关闭后的合成／输入事件不再更新列表。新增 `tests/native-mobile-picker-lifecycle.browser.mjs`，未改标题、分组、视口定位或阈值、CSS、manifest 或条目分组。
- 红绿证据：`lifecycle-red.log` 初始 8 项为 4 通过／4 失败，分别证实模式关闭与外部 remove 后 resize／drawer 清理遗漏、关闭后搜索仍修改脱离列表；`lifecycle-green.log` 原 8 项转绿。之后扩为 13 项，实际遮罩／选书／抽屉／触发器／停用关闭均通过，20 次开关、外部输入焦点保护及 stop 后五个全局监听归零。完整单测 `unit.log` 245/245。
- 相邻浏览器回归 `browser-adjacent.log` 47 项中 46 通过／1 失败，含上述正式专项 13/13；唯一失败为 390×844 连续全局开关＋参考脚本启停的 Input.dispatchTouchEvent 协议超时。只复验该项仍超时，见 `browser-timeout-recheck.log`；再仅替换未修改的 HEAD native-filter 模块做基线对照，`browser-timeout-baseline.log` 同样超时（第 53 次 touchStart）。不能据此宣称全套通过或已证明纯环境问题；该项列为既有／环境边界待定位，不扩大本批补丁，不调整超时掩盖失败。
- A-11.1／B-02.1【已修复＋自动化证据】：局部焦点释放、防重入和搜索延迟清理，13 项专项覆盖内部 blur 一次、外部输入仍聚焦、输入后迟到任务不再写已移除列表。A-11.2／B-02.2【待验证＋缺少真机证据】：真实安卓软键盘随显式关闭收起，以及原视频下拉自动消失根因均未验证；局部清理修复不能关闭这部分意见。
- B-03.1／B-M02.1／B-M03.1【已修复＋红绿证据】：已复现的模式关闭直接 remove 以及已有事件入口中的残留监听、迟到搜索均走统一清理。B-03.2／B-M02.2／B-M03.2【待验证＋缺少证据】：实际增强普通编辑夹具、外部 remove 后没有任何后续事件时的闭包／observer 存活、真实安卓输入和未知宿主版本；不把已计数的五类全局监听归零当完整堆释放证明。
- A-M04【待验证＋证据边界】：专项只量化本次手机浮层新增的全局监听与关闭后 DOM 变化，未对所有 pills observer、增强容器和整个堆做存活分析。B-07【待验证】：中止 sharedPopoverOpening 后 detached previous 引用缺少存活证据，本批未改。其余 R0 意见沿用逐条回应，尚未实施的 B01/B02 仍不关闭。
- 改后 R1 材料位于 `本轮材料/B03-关闭清理-R1/审查包/`，保持 manifest 2.35.16，候选标识 `v2.35.16+B03-R1.fa2a3a3b4f4e`；89 个产品／测试文件清单 SHA-256 `fa2a3a3b4f4e44be7985924265942957b5be3d9d4863759753f3796a71390b32`，完整产品＋新增测试 diff SHA-256 `3ca2e6d128234af6b1f03fc8c77959539f84a3a8a7cf98a15e8a5c557233c592`。R0 两包及两份报告原字节哈希复核一致。两名既有审查者须独立复核该固定新快照；报告分别写 `本轮材料/反馈/审查者A-B03-R1.txt`、`审查者B-B03-R1.txt`，正文不铺窗口、不覆盖 R0。尚未收到两份 R1 复核，不自行设为通过或 driver-accepted。

### 审查者 B 的 B03-R1 逐条回应（2026-11-27，A-R1 未返回）
- 已完整读取用户交回的 `本轮材料/反馈/审查者B-B03-R1.txt`，原文保持不变，SHA-256 `5f4c02eaa73b467cb79ddd3622d6c266d4ebb03347158618174959f4ce1f23a1`。报告对应 `v2.35.16+B03-R1.fa2a3a3b4f4e`，共 6 项（中 2、低 4），B 认为无代码阻断项，但附有范围及补证条件；不是写手验收、合入或发布授权。
- 接收时核验：R1 包内 16 个文件与 package-sha256.txt 全部一致，工作区 native-filter 与新增正式测试的哈希分别仍为 `b04427816e5c66dfdc8a62c506416046b6a0579397b733be7b558ca7bdc1ff27`、`8208cedebf57e33d90a7ad2ae7a5e20996d2d3e818bce39815100626ff9ecdf1`。A 的 `审查者A-B03-R1.txt` 当前不存在；不把 R0 的 A 结论代替 R1，不提前将 B 报告或本节交给 A。
- 本次只做只读源码／材料核对及本文件登记，未应用 B 的建议 diff，未修改产品或正式测试，未运行新测试。两份独立 R1 收齐后统一处理；任何实施均另出新快照，进入最后一轮 R2 复核，不覆盖 R1 包与报告。

| 编号 | 回应 | 已核实依据、后续动作与缺少证据 |
| --- | --- | --- |
| B-R1-01.1 | 已修复（记录）＋现有证据 | 本文件及 R1 README 已明确本批仅为关闭清理，原视频自动消失根因和真实安卓键盘仍待验证，B03 保持未关闭；不会以局部 blur 消除键盘残留作为主诉已修复的证据。 |
| B-R1-01.2 | 待验证＋缺少关闭来源 | reason 参数及环形缓冲属于下一步诊断建议；目前无现场误关调用链或启用开关的已确认方案，不直接添加产品设置／常驻记录。需先核对现有关闭入口、现场可采样路径及最小诊断范围，再确定是否需要专用诊断版本；不默认为本批交付内容。 |
| B-R1-01.3 | 待验证（现场）＋补充源码依据 | `index.js:676` 的 startNativeObservers 仅在 init 中调用，init 的 593 行有 _initialized／_disabled 门控；设置 onMutation 在 664 行走 recomputeAndRender，宿主事件经 scheduleRefresh 在 489 行同样只重算；onDisable 在 858 行调用 teardown，native-filter:6251 再 stop。B 将重启列为未证实候选，写手补查未找到普通保存／事件刷新重启 observers 的路径。显式再次调用 start 确实会关闭浮层，但不能据此确定视频根因；缺外部重新导入／重启或真机调用证据。R2 补充 index.js 完整入口与生命周期上下文。 |
| B-R1-02 | 待验证＋缺少等价重复对照 | 认可证据缺口：诊断副本换了 mock-server 导入并包装 send 打触摸计数，未随包提供差异；不能只凭同名超时证明两侧同一步或本批无关。保留正式 47 项中的失败和单项复验失败，不设为环境豁免。待 A 收齐后，以同一测试／诊断封装、同一夹具、可明确核验的 HEAD／候选模块替换分别重复对照，记录停止步骤与事件／页面响应信息；需要提供测试及 helper 的必要源码。B 建议的每侧 3 次、超时 200ms 响应探针、对话框／crash 和监听计数均为待验证方案，当前没有这组结果或累积原因证据，不因推测改产品。 |
| B-R1-03 | 待验证＋缺少运行红绿证据 | 静态路径成立：旧 overlay 已被外部 remove、未触发清理事件，直接 trigger.click() 可跳过 pointerdown，openMobileEditorPickerSheet 的已开窗分支找不到 overlay 后未先清旧 closer，新 closer 将覆盖全局引用。候选为在正常 toggle 分支之后、syncEditorBeforeOpen 之前清旧 closer，并检查 trigger 仍 connected。待补无 pointerdown 重开后监听只能为 5、overlay 唯一、内部后续 pointerdown 不清新触发器 is-open，以及清理 flush 后触发器失效的回归；尚未应用建议或宣称已修复。 |
| B-R1-04.1 | 待验证＋缺少精确回归 | 认可原 body dismiss 用例修前即通过，不能证明新增 detached 自愈分支必要性。需补外部 remove 后指针点击触发器重开，并核对监听数、唯一 overlay 及 is-open；现有 red 日志继续保留，不把该用例改写成既有红测。 |
| B-R1-04.2 | 待验证＋缺少合成关闭证据 | 新专项未覆盖真实合成中的关闭／同步 compositionend；需补 CDP IME 及可控同步合成事件，检查关闭后列表无写入、焦点不残留与运行时错误。模拟 IME 仍不能替代真实安卓键盘。 |
| B-R1-04.3 | 待验证＋缺少 observer 证据 | 当前监听包装不计 MutationObserver；五个监听归零不能证明抽屉 observer 无迟到回调。候选用局部测试包装只统计 #WorldInfo observe／disconnect 及关闭后的回调，不添加产品 hook。是否本轮补充待两份 R1 统一处理，不以间接证据声称已释放所有 observer。 |
| B-R1-04.4 | 待验证＋缺少有效增强普通路径 | 同意增强开启时手机普通编辑的原夹具无可见触发器，仍未通过；R1 README 与本文件已列缺口。后续若补夹具须先证明可见入口、真实路径和抽屉有效性，不能点击隐藏节点或以全局增强测试代替。 |
| B-R1-04.5 | 待验证＋已确认输入类别 | 已读 helper：cdp.mjs:291–295 的 clickPoint 使用 Input.dispatchMouseEvent，clickSelector:532 起调用它；因此本专项“实际关闭操作”是浏览器命中后的鼠标操作，不能称真实触摸。现有全局触摸回归不能代替普通手机浮层；待补 overlay／trigger 的受信触摸和兼容 click／600ms 窗口用例，补包提供 helper 来源。 |
| B-R1-04.6 | 拒绝所有新增覆盖项都必须修前失败＋具体依据 | 修复某分支的回归应先红后绿；外部焦点保护、停用、observer 计数等邻接保护可在 HEAD 与候选均通过。不能为满足全红而扭曲测试或放宽验证；逐项记录基线结果与候选结果，对未能复现的推测维持待验证。 |
| B-R1-05 | 待验证＋缺少真机焦点转移证据 | 搜索聚焦后点击外部输入与点击遮罩的键盘闪动尚无安卓／iOS 录屏；现有“先聚焦外部再关窗”不覆盖此路径。按建议本批不改关闭时机，保留真机验收点；不以推测把 pointerdown 改为 pointerup／click，避免连带改防重开窗口。 |
| B-R1-06 | 待验证＋缺少释放／堆证据 | 静态确认 bindDropdownPillsExpansion:4030–4078 未向 closePicker 提供显式 dispose，脱离检测位于 ResizeObserver 回调。不能从此推断持续泄漏，也不能声称所有对象即时释放；保留旧有边界，本批不扩大共享 helper 重构。若后续要保证关闭即释放，需先测 observer 活跃数／detached 节点，再评估兼容返回值的清理接口。 |

- 对报告补充边界一并回应：真实宿主版本、抽屉外部点击逻辑、输入法与堆内存均仍待验；报告未独立重算哈希不是代码问题，写手本次已核对固定包。B 的“无阻断”不关闭上述意见与证据争议，不触发提交、合入、推送或发布。

### 审查者 A 的 B03 R1 逐条回应与 R2 范围（2026-11-27）
- A 原文 `本轮材料/反馈/审查者A-B03-R1.txt` 已完整读取，SHA-256 `866854ccbde3103487cda841ca0653b783283a9523bc0654bb74e64deffdb888`；保留原文。两份 R1 均已返回，本批继续原授权的关闭清理，不因“无阻断”关闭 B03 或失败项。

| 编号 | 回应 | 依据与证据缺口 |
| --- | --- | --- |
| A-R1-01 | 待验证 | 其他 grouped select 的 closePopover 属于不同使用流程，本批未改；记录为后续独立清理候选。源码缺显式 blur／取消搜索可静态确认，真实键盘残留与迟到搜索影响需该流程复现，不直接复制补丁。 |
| A-R1-02 | 待验证 | 无安卓／iOS 真机键盘时序，不能保证 blur 后系统最终何时收键盘。本批保留局部 blur；拒绝无证据添加延迟 readOnly 或移出可见区，避免干扰合成和焦点。 |
| A-R1-03 | 拒绝本批整洁性扩改 | WeakMap 没有 size，建议的验证不可执行；弱键并不证明整个闭包可回收，游离节点持有引用时仍可 dispatchEvent。未找到持续泄漏或新增回退证据，不为整洁扩改 bubble guard；资源完整释放仍待堆证据。 |
| A-R1-M01 | 待验证 | 真实键盘、visualViewport 位移／缩放缺真机数据，尺寸模拟不替代。 |
| A-R1-M02 | 待验证 | R2 补 CDP IME 与同步 compositionend 的合成中关闭测试；仍缺真实输入法。 |
| A-R1-M03 | 待验证 | flush 先清 dirty，applyAll 有 _isApplying 防重入；R2 补收藏变更后外部移除／重开及触发器被重算移除的路径，不能以局部防重入代替完整链证据。 |
| A-R1-M04 | 待验证 | pills 的 disconnect 依赖后续 ResizeObserver 回调，不能把 remove 当作已证明即时释放；与 B-R1-06 一起保留堆证据缺口，本批不重构共享 helper。 |
| A-R1-M05 | 待验证 | 增强手机普通入口尚无有效夹具；本批不修改增强行为，R2 如能建立可见入口再补验，不能借其他选择器通过替代。 |
| A-R1-M06 | 已核对，运行待验证 | stop 对 Set 使用 spread 快照后遍历，允许 closer 删除自身；既有 20 次循环及 stop 已通过，但 R2 新快照仍需复核。 |
| A-R1-E01 | 拒绝触摸超时已归因环境／与本批无关的结论 | 旧 HEAD 对照是诊断副本 :137，候选是正式测试 :131；尚无相同封装和两侧触摸计数，不能据同名超时归因。按 B-R1-02 补等价重复对照，保留失败；这属于证据争议，不以审查人数投票关闭。 |
| A-R1-R0-09/10/11 | 待验证 | 保持诊断独立、原视频根因未解；局部关闭清理已获自动化证据，不代表现场误关或真实键盘验收。 |

- R2 仅处理 B-R1-03 的 stale closer 清理，并补无 pointerdown 重开、精确指针自愈、合成关闭、抽屉 observer 和触摸证据；相邻超时用相同测试封装的 HEAD／候选各三次对照。先证实失败再最小修正，不改视口阈值，不加常驻诊断，不混入其他需求。R1 冻结包保持原字节，R2 为最后一次常规复核；两位仍分别写自己的新报告。

### B03 R2 实施、证据与 R1 意见最新回应（2026-11-27）
- 唯一写手先用 R1 产品复现：外部 remove 后 direct click／真实键盘 Enter 重开，监听从 5 变为 10、抽屉 observer 从 1 变为 2；收藏 dirty flush 移除触发器后仍残留新浮层。补丁仅在正常 toggle 分支之后、syncEditorBeforeOpen 之前清旧 closer 并检查触发器连接。未改正常 toggle、视口、CSS、标题或设置。
- 新测试由唯一写手增加并运行。修前有效四项中三红一绿见 `本轮材料/B03-关闭清理-R2/stale-closer-red-valid.log`；最终同版 22 项：HEAD 12/22，R1 19/22，R2 22/22（候选专项包含在 browser-adjacent-r2.log）。HEAD 的10项失败及R1的3项失败均为产品断言，未把早期启动／夹具错误计入红测。触摸追踪最初误计了测试自己的 pointerdown 监听，后移至 overlay；原始失败日志仍留本地。未放宽产品断言，也未为凑全红修改邻接保护。
- 最终相邻六文件整轮共56项，54通过／2失败：①native-global-drawer手机连续触摸 CDP 12000ms 超时；②native-popover-sweep 的 stopping observers 在 resetServer 的 fetch 报 bad port、未执行产品断言。②不改产品／夹具／断言的单项复验1/1，原整轮仍按54/56记。245/245单测及修改文件语法、清单、diff空白检查通过；全部带内存和串行参数，输出、TEMP/TMP、浏览器profile均在项目。
- 等价触摸对照：同一测试、夹具、采样封装，交替 HEAD／候选各3次，仅替换 native-filter 响应。6次均在 touchStart 超时；全部触摸事件序号 HEAD为43/35/41，候选为41/31/41（含touchEnd，详见comparison-summary.json）；超时后页面在1–2ms回应，未观测到对话框／crash协议事件。采样改变时序，不能把序号直接等同旧日志或推断累计泄漏；没有足够证据确定成因或豁免。原正式测试最终也仍超时，不反复运行至绿。

| 编号 | 最新回应 | 修正或验证证据与仍缺内容 |
| --- | --- | --- |
| B-R1-01 | 待验证 | B03保持部分关闭清理，原现场误关未解。R2补完整index.js，init门控及普通刷新不重启observers的静态依据可复核；仍缺现场关闭来源、设备和宿主版本。不自动加入产品诊断设置。 |
| B-R1-02／A-R1-E01 | 待验证 | 已补HEAD／候选各3次同封装对照、每次触摸计数、停止步骤、监听采样、200ms响应探针和协议事件记录；6次失败如上。旧对照不等价的问题已补证，超时成因及“与本批无关”仍不下结论；交R2独立复核，不投票关闭争议。 |
| B-R1-03 | 已修复＋红绿证据 | direct click及真实键盘Enter修前监听10/observer2，候选5/1；新浮层唯一，随后内部pointerdown保留is-open。另补dirty flush移除触发器修前仍建浮层、候选不再建，三项R1红→R2绿。 |
| B-R1-04.1 | 已补验证 | 精确外部remove后指针点击trigger重开，HEAD失败、R1及R2通过；断言单浮层、5监听、1抽屉observer及内部pointerdown后的is-open，补足旧body dismiss修前已通过的覆盖缺口。 |
| B-R1-04.2／A-R1-M02 | 已修复并补验证，真机待验 | 同步compositionend及CDP imeSetComposition两项HEAD失败、R1/R2通过；关闭时及关闭后合成/输入均不再写游离列表，局部焦点释放且无运行时错误。真实输入法时序不等于CDP IME。 |
| B-R1-04.3 | 已补验证 | 测试局部包装#WorldInfo MutationObserver，开窗1，关窗0；之后改抽屉class无迟到回调。该项HEAD也通过，是邻接保护，不代表所有observer或堆释放。 |
| B-R1-04.4／A-R1-M05 | 待验证 | 增强普通手机路径仍缺可见真实入口夹具；本批没有修改其行为，保留明确缺口，不以增强全局测试替代。 |
| B-R1-04.5 | 已补验证 | overlay及trigger两项受信touch路径HEAD/R1/R2均通过；trigger受信touch后浏览器只生成一次trigger click、没有重开，650ms后新触摸可再开。overlay空白可能关闭宿主抽屉，测试用真实抽屉按钮返回后再开；不把CDP受信事件当真机键盘。 |
| B-R1-04.6 | 拒绝全新增项必须HEAD红，依据保持 | 最终日志逐项列明HEAD12/22与R1 19/22；抽屉observer、触摸、焦点等保护可修前绿，不扭曲测试。 |
| B-R1-05／A-R1-02／A-R1-M01 | 待验证 | 仍缺安卓／iOS键盘闪动、收键盘时机及visualViewport平移录屏，不改关闭时机、不加readOnly或移出输入框。 |
| B-R1-06／A-R1-M04 | 待验证 | pills observer未加dispose，五监听与抽屉observer归零不当完整堆释放。A关于remove后必然自动disconnect的结论无运行证据；仍需堆及回调时序。 |
| A-R1-01 | 待验证 | 其他grouped select的关闭另成完整流程；本批不复制补丁，需先复现。 |
| A-R1-03 | 拒绝本批整洁扩改，依据保持 | WeakMap无size；尚无持续泄漏证据，不扩改bubble guard。游离节点仍可能被引用并派发事件，未将GC推断当已测。 |
| A-R1-M03 | 已补局部验证，完整链仍待复核 | 收藏dirty→旧浮层remove→重开→flush切平铺，候选不建游离浮层，覆盖完整实际调用而非只测close幂等。R2提供完整native/core/host/index供静态复核，不宣称逐行调用链或所有设置组合均已验。 |
| A-R1-M06 | 已补验证 | 新候选20次开关与stop均归零，Set快照遍历源码随包；不据此替代所有增强路径。 |
| A-R1-R0-09/10/11 | 待验证 | 维持诊断独立、原自动消失未解、局部清理有红绿证据的结论；不把自动化标成真实宿主验收。 |

- R2冻结候选：`v2.35.16+B03-R2.927171045875`。89文件源码／测试清单SHA-256 `92717104587567c905e878fdcda962b35e9834dc8322993358808d68024bccb6`；完整产品＋新增测试diff `2a2528d2ef40bdb2d8e0ee188c792d7bbd5808ebcdbf92fc17fefe588560e634`；39文件包清单SHA-256 `e572a21bbdbf2f90f3c04641a746f0a56970c362acfa608fe1ca079a9f8a18e9`。R1包16文件逐项哈希复核一致。R2含HEAD→候选完整差异、R1→R2差异、必要完整源码、最终测试、helper、对照快照与日志；不含原始素材、参考脚本正文、两人报告或写手回应。
- 下一关：用户分别转交两个R2入口给原A／B；仅各自新报告文件可写，不能读另一位报告／本文件回应，不跑测试。本窗口不擅自接通其他模型。本轮不再继续产品修改直至新版复核返回；重大争议独立新会话仲裁，所有真机与证据缺口保持开放。无提交、推送、发布或driver-accepted。

### 审查者 A 的 B03 R2 接收与逐项回应（2026-11-27，B尚未返回）
- 原文 `本轮材料/反馈/审查者A-B03-R2.txt` 已完整读取并保留，SHA-256 `120167b25a8f373bd807dde086b9ef27481d54f8ef3bcf680cfe5837e36f7a3c`，对应 `v2.35.16+B03-R2.927171045875`。本次重新核对包清单39文件全部一致；工作区native-filter及专项测试仍分别为 `bfa4a480f0f3e8025257efabf9b9d4acf10e6bf0bdd67c4f82e6a37178fe5839`、`37e90bd4621cfb2b3145e874c7bcdb7dac7b4aa1343543e5454814f9125487be`，未更换快照。

| 编号 | 回应 | 静态核对、已有证据与缺少内容 |
| --- | --- | --- |
| A-R2-01 | 待验证 | flush:84先清dirty再调用apply，apply:2415在_isApplying时返回，静态顺序成立。但普通开窗唯一调用点为trigger click:1758，未找到apply同步链实际激活trigger的来源，不能把该假设当已证实丢更新。未应用保留dirty的建议；缺真实同步重入调用方、可运行复现，以及收藏顺序／随后重算前后对照。该共享flush行为早于R2，B返回前不扩改。 |
| A-R2-02 | 待验证 | pills observer仍依赖ResizeObserver回调检测脱离，sync的isConnected守卫只证明不写游离DOM；不能保证“最多短期”内存存活。与B-R1-06及A-R1-M04保持同一缺口，未加共享dispose；缺20次开关的堆快照及回调／回收证据，不能据抽屉observer归零关闭此项。 |
| A-R2-M01 | 待验证 | 对应验收缺口1：原视频输入时下拉自行消失的根因仍未定位。模式切换清理缺陷已修，但外部remove是测试注入，不代表找到实际宿主移除来源；缺现场关闭调用链／DOM与几何记录，B03不关闭。 |
| A-R2-M02 | 待验证 | 对应缺口2：真实安卓及iOS键盘、blur收键盘、visualViewport位移／缩放和触摸外部输入的键盘闪动均无真机记录；CDP合成和尺寸模拟不能替代。 |
| A-R2-M03 | 待验证 | 对应缺口3：6次等价对照均失败、超时后页面可响应，不足以确定连续触摸超时的成因或豁免。保留正式整轮54/56及所有对照失败，不将“两侧分布没有可区分差异”当统计无差异结论；样本各3次且有采样时序影响。 |
| A-R2-M04 | 待验证 | 对应缺口4：增强普通手机路径缺有效真实脚本入口夹具，增强全局通过不替代；未新增假定通过记录。 |
| A-R2-M05 | 待验证 | 对应缺口5：pills observer、bubble guard、闭包和整个堆回收未测；WeakMap无size。仍缺堆及外部强引用证据，既不宣称泄漏已证实，也不宣称完整释放。 |
| A-R2-M06 | 待验证 | 对应缺口6：真实读屏器事件序列未测；真实键盘Enter及direct click的R1红→R2绿仅覆盖这些输入路径，不能代表读屏器验收。 |
| A-R2-C01 | 已修复＋证据；接收A的R1改判 | A明确撤回本人R1“无已证实问题／放行”结论，承认遗漏stale closer重开。该问题已由R1三项失败→R2三项通过证明修正；报告原文保持不改，历史放行不得再作为证据。R1五监听分项应为document pointerdown、window resize/orientationchange、vv resize/scroll；disable仅在browser-adjacent测试，初始lifecycle-green八项不含disable。均按A本次更正登记，不扩大R2通过范围。 |
| A-R2-E01 | 拒绝候选源码与“上一条”测试哈希一致的字面表述 | 报告材料核对段称comparison candidate与上一条一致，上一条是测试；实测candidate hash为bfa4a480…，与native-filter源码一致；测试hash为37e90bd4…。视为报告指代错误，记录澄清，不改A原文；包内快照及声明无此混淆。 |
| A-R2-E02 | 待验证；保留证据分层 | 接收A对bad port为夹具启动失败的判断：错误在resetServer、未进产品断言，原样单项复验1/1。原相邻整轮仍54/56，不能改称55/56或整轮全绿。A本新快照“代码不阻断”仅为A的独立意见，不替代B复核、真实宿主验收或发布授权。 |

- 本次只做只读核对及NEXT登记，未应用建议diff、未改产品／正式测试／冻结材料、未运行新测试。保持R2版本与两审查者独立性；等待B自己的R2文件，不向其提前提供A报告／写手回应，也不增加第三名常规审查者。重大争议在两轮后按既定规则交独立新会话仲裁；未提交、推送、发布或设置driver-accepted。

### 审查者 B 的 B03 R2 接收与逐项回应（2026-11-27）
- B报告已完整读取，SHA-256 `45c6c443c99ff325e982084aaa8b9075f0bbbdf1ce9aa68103f94976a58b6698`；用户转述B已完成，并自行说明前轮未产出，不据此猜测其他窗口／工具／权限导致中断。对应候选仍为 `v2.35.16+B03-R2.927171045875`，唯一写手核对39个冻结包文件全部一致，当前源码和专项测试仍为 `bfa4a480…5839`、`37e90bd4…87be`。
- 本批范围仅为“隔离测试环境→连续触摸→记录超时／恢复→核对证据”；源码、正式测试、R1/R2包、两人原报告均不修改。新材料放 `本轮材料/B03-R2-补充验证/`，补验标识 `B03-R2-S1-extensions-disabled`，不是新产品版本或第三轮常规审查。产品仍对HEAD +20/-3，保留原整轮54/56。

| 编号 | 回应 | 核对依据、处理及证据缺口 |
| --- | --- | --- |
| B-R2-01 | 待验证（补验已完成；具体成因仍缺） | 复制的同一诊断helper仅添加 `--disable-extensions`，其他动作／断言／12000ms超时／HEAD与candidate响应替换不变，交替各3次全部通过，每次30个touchStart＋30个touchEnd。随后正式helper副本仅添加同一参数，原六文件56/56通过。证据见下方S1记录，原失败保留。支持启动环境干扰方向，不指认具体扩展；因6次均无超时，不触发200ms touchCancel恢复实验。原正式helper与冻结材料不覆盖，隔离参数落实于新副本。 |
| B-R2-01-E01 | 拒绝超出采样的推论；争议不作关闭 | 超时后1–2ms响应只证明探针当刻可响应，不能证明之前12秒主线程始终空闲；protocolEvents为空仅代表已订阅事件未观测到。采样监听数稳定仅支持“检查点未见监听增长”，不能排除所有累积／堆问题。各3次重叠分布支持未观测出差异，不能证明统计上“不加重”。保留B报告原结论供有分歧时仲裁，不以此豁免失败。 |
| B-R2-01-E02 | 拒绝包外读取扩大权限；已登记边界 | B自行披露列出R2父目录并读取tmp浏览器资料，超出提供审查包的授权范围。本窗口未继续读取或转发这些资料，不采信具体扩展信息为已证实成因；关闭扩展仅作为独立可检验假设。后续只提供显式文件清单，浏览器profile／tmp不入补充证据包，原报告不改写。 |
| B-R2-02 | 待验证 | 模拟宿主触摸外部关闭时可连带收起未固定抽屉，HEAD已有，不能当本轮引入或视频自动消失的同一根因。登记为下方B03-D01后续必须修复候选；本批不应用500ms拦截或改共享传播规则。缺真实ST未固定抽屉、搜索未聚焦／已聚焦各5次，以及同一隔离红断言前后对照。 |
| B-R2-02-E01 | 已修复＋静态核对证据（回应中的行号更正） | B报告引用专项测试132–136为新增抽屉注释，实际注释在当前冻结测试281–282行；132–136属于“保留外部输入焦点”测试。仅更正本回应的引用，不覆盖B原报告。 |
| B-R2-03 | 拒绝按listen(0)假设修改正式HTTP端口；材料差异已核实，端口成因待验证 | R0 mock-server:330–348与诊断版:334–352的HTTP启动块逐字相同，均为20000＋floor(random×20000)，不使用listen(0)；CDP调试端口才用listen(0)，不是fetch的HTTP端口。server仅新增native响应替换，cdp-base仅新增协议事件／Inspector.enable，cdp包装器增加触摸计数、监听采样和超时探针；fixture/assert/mock-host哈希相同，证据写verification-inputs.json。不做无依据的端口同步或据此整轮重跑；原bad port失败与原样单项1/1同时保留，尚缺当次端口记录，不能认定具体端口成因。 |
| B-R2-C01 | 已修复＋既有红绿证据；接收B撤回R1监听累积推测 | 同等helper对照已补，六次检查点未见window/document/vv监听逐轮增长；B明确撤回“较晚失败更像监听累积”的推测。对应R1材料不等价缺口已由R2诊断转换与哈希补齐，但不扩大为资源累积全排除。 |
| B-R2-C02 | 拒绝普通设置刷新会重启observer的候选；接收B自行撤回 | index.js:676仅init调用，593–594有初始化守卫；设置走scheduleRefresh→recomputeAndRender。显式外部restart会close仍为静态事实，缺现场调用链；原视频根因仍待验证。 |
| B-R2-C03 | 待验证 | 接收B对R1键盘闪动／pills observer的保留：与A-R2-M02、A-R2-02/M05同一缺口。尚缺真机外部输入焦点切换和堆回收证据，不能把抽屉observer归零当整体释放。 |
| B-R2-M01 | 待验证 | 真安卓／iOS键盘、输入法、visualViewport位移缩放、触摸合成click目标和真实读屏器仍缺证据；与A-R2-M02/M06对应。 |
| B-R2-M02 | 待验证 | 增强启用的普通手机编辑路径缺有效夹具；增强全局测试不替代，沿用A-R2-M04缺口。 |
| B-R2-M03 | 待验证 | 真实ST抽屉的外部收起逻辑缺现场观察，见B03-D01；模拟宿主结果不直接当真宿主验收。 |
| B-R2-M04 | 待验证 | 整体堆、游离子树、胶囊observer、WeakMap及外部强引用未验证，保留A-R2-M05缺口。 |
| B-R2-M05 | 待验证 | 触摸超时成因未定，见B-R2-01；不按HEAD也失败作豁免。 |
| B-R2-M06 | 已修复＋helper静态差异证据 | R0与diagnostic helper差异已按B-R2-03核实并记录；HTTP端口逻辑相同，fixture/assert/mock-host字节哈希一致。此项解决材料可比性，不解决bad port／touch超时。 |
| B-R2-M07 | 已修复＋完整核验证据 | B只抽验7文件；本窗口收尾核验R2包39文件、R1包16文件与89文件源码／测试全部原字节一致，git跟踪路径集合加新增专项也与冻结清单相同。见S1 final-integrity.json；未把B抽验当全清单验证。 |
| B-R2-D01 | 待验证；补验条件已满足，真实宿主验收继续保留 | 接收B“关闭清理部分代码无阻断”的独立意见；原B03开放、原54/56如实保留、关闭扩展3＋3及正式56项补验均已完成。报告所称可合入不构成本轮提交／推送／发布授权。常规两轮已用完，不扩展第三轮；严重实质争议需独立新会话仲裁。 |

### B03 R2 S1 隔离补验证据（2026-11-27，未改产品）
- 标识 `B03-R2-S1-extensions-disabled`，产品仍 `v2.35.16+B03-R2.927171045875`；新增材料全部在项目内。仅新增 `--disable-extensions`，没有添加第二个启动参数、读取profile、修改真实Edge配置或宿主数据；正式R0 helper及R2诊断helper原件保留。
- `extensions-disabled-{head,candidate}-{1..3}.log`：交替6次全部exit=0，每次1/1、30次touchStart与30次touchEnd；断言与12000ms超时不变。`extensions-disabled-summary.json`逐次登记原始日志哈希；包清单记录脱敏副本哈希。原R2六次失败仍单列，不根据新结果抹去。
- `browser-adjacent-isolated.log`：相同正式六文件56/56、fail=0、cancelled=0、进程exit=0，耗时194783ms；包含本候选专项22项及此前失败的连续触摸／stopping observers。正式helper副本无诊断包装器或native响应替换，只有相同启动参数变化。原整轮54/56、bad port原样单项1/1、R2既有单测245/245分别保留；本次源码不变，不重复跑单测。
- 端口块相同，拒绝按listen(0)假设修改HTTP夹具的决定不变；本次没有bad port也不证明原失败具体原因。新结果支持环境启动条件相关，不等于定位某个扩展，不证明真实用户会／不会遇到触摸无响应，也不替代原视频自动消失的根因。
- 新脚本语法检查及git diff --check通过；`final-integrity.json`核验89文件、R1包16项、R2包39项全部一致，清单仍 `92717104587567c905e878fdcda962b35e9834dc8322993358808d68024bccb6`，产品差异仍 `2a2528d2ef40bdb2d8e0ee188c792d7bbd5808ebcdbf92fc17fefe588560e634`。
- 补充证据包22文件：`本轮材料/B03-R2-补充验证/补充证据包/`，入口README，含JSON、两种helper的单行差异、正式helper前后文件、六次对照及整轮日志；清单SHA-256 `7c09923e19c5836285e267ef9abf1dcd6f93d6db8c8de84e8d6343da38f05911`。不含profile、tmp、私人反馈、原始参考脚本、报告或写手回应；只转交此显式目录，不转交父目录。不请求第三轮常规产品审查，既有未验边界和重大争议仲裁规则继续有效。
- 下一关：原视频现场关闭调用链及真实安卓／iOS软键盘、增强普通选书、外部输入切换、未固定宿主抽屉、读屏器与整体堆证据；自动化不得设driver-accepted。没有提交、推送、发布、安装或进入其他功能／CSS／条目分组。

### B03-D01 外部关闭连带收宿主抽屉（2026-11-27，必须修复候选）
- 来源B-R2-02，模拟宿主已观察、真实ST影响待验证；与原视频自动消失分开登记。后续单一流程“未固定抽屉→打开普通选书→未聚焦／聚焦搜索→触摸外部关闭→继续操作抽屉”，两种状态各5次；同时核对本来有意点宿主外部仍可正常收抽屉。先补HEAD红断言及真实宿主证据，再确定最小修复和新版本双审；本补验批不实施。

### B09 全局世界书批量开关（2026-11-27，新登记）
- B09【已有功能优化／候选】：用户询问是否需要一键批量开启／关闭。静态核对已有组合窗口“关闭所有全局”（panel-quick.js:436、829）及快捷中心全关（1336），两处均经 executeGlobalBooksSwitch，已有“撤回切换”；组合支持保存当前、自由勾选和应用／追加。先评估入口可发现性，不新增重复全关按钮。
- B09【新增功能／待确认范围】：尚未找到直接“开启全库”的入口；建议优先按选定书或指定分组批量开启／关闭，先列影响数量，保留当前集合、组合、撤回记录和未保存编辑。全库全开可能将互斥用途的书同时启用，不作为默认主操作；这是候选产品判断，用户询问不等于授权立即实现。
- 后续单批流程候选：“选择范围→预览开启／关闭变化→应用→撤回→重开核对”。验收需含隐藏分组、已开项、无变更、失效书名与权威索引、普通选书身份不变，以及撤回恢复原集合；当前 B03 不实现。依赖当前反馈修复和审查完成，再确定小批次范围及新版本双审。

### B06 普通选书角色名失效专项追溯（2026-11-27）
- B06【必须修复／已隔离复现，未实施】：用户明确位置为「普通选书下拉」。本次只诊断和登记，不将新修复夹入 B03 关闭清理；尚未确认现场对应下列哪一条件。中性夹具、临时探针及完整失败日志在项目内 `本轮材料/角色名诊断-B06/`，无私人素材或实际宿主写入。
- 基础对照：桌面普通 Select2 与手机普通分组选择器均按 char_only 显示角色名。有效夹具最终 5 项中 2 通过／3 预期失败；初轮因当前角色书裸显导致只剩一组，2 项缺少手机触发器属于夹具错误，保留 `baseline.log`，不作产品失败证据；关闭该夹具的当前角色置顶后，`baseline-valid.log` 确认三项真实显示断言失败。
- B06-01【已复现／历史遗漏】：手机退回原生系统 select（showNativeOptgroups=false，或有效分组不足两组）时，保留真实 option.textContent，且不启用自定义手机触发器；原生选项仍显示文件名。当前复现值为 nativeVisible=true、picker=false、optionText=角色书文件名。源码顶层明确要求不改真实 option 文本以保护宿主映射，不能直接把 option.textContent 改成角色名作为补丁。手机自定义选择器从 v2.22.0／1f7bb96（2026-11-25，Git +09:00）起即仅覆盖多分组；此为覆盖遗漏，未证明是最近回退。
- B06-02【已复现／最早提交即存在】：已绑定角色书手动移入自定义分组后，core.classifyWorldbooks 仅在 isInCharGroup 时套用角色名；isCharBound=true 仍输出文件名。以四份历史 core 模块运行相同中性分类，v1.0.0／8cfd23b（2026-11-24 19:54:07 +09:00）、v2.35.4、v2.35.15、v2.35.16 均一致，`history-core.log` 5/5（含快照准备项）；手机可见分组行亦在 `baseline-valid.log` 复现。该行为可能涉及原有「仅角色分组」的设置语义，需审查明确修复范围，不能静默扩张别名优先级或改分组。
- B06-03【已复现／v2.35.4 起的标题刷新遗漏】：增强普通下拉保留同一容器和行时，先按 original 展示，后改 char_only 并重算／再次开窗，分类 primaryTitle 已为角色名，但行仍显示文件名。enhanceCustomDropdownPopover 的 ready/pin 快速返回未比较标题／设置签名，容器变化检查也未识别标题设置变化。分别只替换历史 native-filter 模块、其余夹具保持相同，在 941f865／v2.35.4、2fa918d／v2.35.15、0893235／v2.35.16 三个隔离浏览器中均为同一可见标题断言失败；见 history-941f865.log、history-2fa918d.log、history-0893235.log。增强普通下拉套角色名的函数由 941f865（2026-11-26 10:25:54 +09:00）首次加入，复用旧列表的刷新遗漏自此已存在；本对照不是三个版本的完整宿主验收。
- 来源界限：v2.35.16 相对 v2.35.15 的 native-filter 差异仅收藏触摸事件隔离；本轮产品差异仅 B03 关闭清理，未改标题生成、组归属或增强标题刷新。没有证据把 B06 归因于这两次变化。尚未核实用户宿主实际安装版本、是否增强、是否原生单组回落或手动分组，不能断言现场唯一根因或声称已修复。
- 候选独立批次为「普通选书显示设置→打开／重开→搜索选择→保留真实书名身份」，优先级提高；先给两名既有审查者同一新快照及最小方案，分别核对标题更新、别名优先级、单组原生回落、组选中／书名映射与停用还原，再按确认范围修改。B01/B02/B04/B05、CSS 和条目分组不自动并入。无需新增常规第三窗口；如出现严重争议再独立仲裁。

### B07 iPad 竖屏适配需求（2026-11-27，新登记）
- B07【已有功能优化／未实施】：用户要求适配 iPad 竖屏。先核对触控设备与宽度断点、原生／增强普通选书、全局入口、主面板及子窗的现有行为，不能只把 iPad 当桌面或把全部平板强制套用手机全屏。
- 本项先登记，不随消息立即修改。依赖当前反馈修复及 B06 普通选书标题问题稳定；按完整流程拆批，首批候选为「iPad 竖屏打开普通选书→进入分组→搜索与选择→关闭返回」，其他主面板／组合／管理窗口另按现场证据安排。CSS 结构拆分独立，不借适配混入重构。
- 验收：覆盖常见 iPad 竖屏尺寸及触控指针；下拉和输入不越界、出现软键盘后输入与焦点保留、中部可滚、底部按钮可点、切换横竖屏不丢选中／编辑；具体机型／系统／浏览器、真实软键盘与分屏场景仍待证据。新批次提供独立快照及两名审查者新复核，自动化尺寸模拟不当真机通过。

### B08 排除分组标识语义（2026-11-27，新登记）
- B08【已有功能优化／方案待确认，未实施】：用户指出打勾通常理解为选中启用，询问是否以划去表示排除更自然。建议可见／保留显示为勾选，已排除为不勾选＋划去组名，并有简短可读状态，不能只靠颜色或删除线传达。
- 后续按「打开排除分组→识别当前状态→排除／恢复→返回并重开核对」单一流程整理；先核对普通与全局两个入口、全选／全不选等现有文案和键盘／触控状态。可视选中语义与底层 hiddenGroupIds 通过明确映射对应，现有保存配置不倒置，不改变保护中的当前编辑／已选例外，也不改分组数据。
- 本条为用户提出的设计问题及写手建议登记，尚未把具体交互方案当已确认实施范围；本批 B03 和 B06 诊断不夹带改动。验收需含旧设置载入状态、点击前后排除集合、恢复、跨重开记忆、普通／全局互不污染和读屏可识别。
- B04【已有功能优化／目标顺序已确认】：用户已明确确认「左侧确认、右侧取消」。本次仅确认和登记，未检查全部对话框、未改按钮或事件。后续按「打开对话框→确认或取消→回到原流程」单独成批，说明适用范围后核查手机/桌面视觉顺序、键盘焦点顺序和原动作语义；不更改数据保护、未保存编辑或撤销行为，不并入 CSS 拆分。
- 产物位置约束：本轮及后续材料、报告、日志、预览和测试临时输出均放在对应项目内，可另建文件夹；本项目统一使用 `本轮材料/`，不再把交付或诊断文件输出到 C 盘。该目录加入仓库忽略规则，私人诊断材料不入库；原始反馈继续留在原位置。
- 本次仅登记新需求、迁移本轮材料并增加忽略规则；产品及测试源码未改，原有未提交内容保留。当前仍等待 R0 两份独立审查，不改变已冻结审查包的产品范围。

### 0.1 本版范围
#### v2.35.16 全局收藏触摸纠错（2026-11-27）
- 用户在 iOS 宿主反馈点击兼容全局下拉的星标反而开启该世界书，且收藏分组不出现。实际参考脚本的条目行在 touchend 阻止默认点击并延迟 50ms 执行全局选中；v2.35.15 的简化选项夹具未包含这段真实事件处理，不能证明实际脚本的触摸收藏正确。
- 新增加载未改动参考脚本的电脑／手机真实命中回归：手机先复现收藏数组为空、全局选中列表增加目标书，两项失败；桌面两项通过。修复后原四项全部通过。夹具只消除 mock 平面选择框样式对真实脚本 38px 外壳的裁切，不改参考脚本的处理函数、不放宽命中断言。
- 最小修复：仅在我们的收藏星标上捕获并阻断 touchend 向选项行传递，不阻止该触摸事件的默认行为，仍由浏览器原生 click 单次切换收藏，保留滑动取消点击。外部图钉不匹配收藏守卫，继续只操作外部置顶记录；点击书行才改变全局选中。新增监听复用原借用节点的停用清理，不新增扫描或计时器。
- 实际脚本专项同时验证首次收藏立即出现「已收藏」胶囊、收藏写入保存数据、筛选可见、取消收藏、图钉重建前后互不改对方记录、滑动不误收藏，以及已开全局书收藏时不能被关闭；不将隔离触摸回归称为 iOS 真机验收。
- 单测在 Windows 分支切换后暴露已有提示窗测试按 LF 截取源码、不兼容 CRLF 的问题，仅归一化该测试读入的换行，不改产品或原有断言。最终完整单测 **245/245**、仓库界面／交互回归 **248/248**、保留隔离回归 **64/64** 全部通过，无跳过；30 个源码与 55 个测试文件语法、清单及差异空白检查通过。日志位于系统临时目录的 `wbo-23516-unit-final.log`、`wbo-23516-browser-final.log`、`wbo-23516-retained-final.log`，原失败证据保留在 `wbo-favorite-script-red.log`。实际脚本新增专项 **6/6**，独立只读复核未发现明确阻断，新增 touchend 监听由既有借用节点清理机制移除。
- 版本与样式缓存号同步 v2.35.16，发布沿用用户对本轮修正同步 main／dev 的明确授权，结果以最终远端核验为准。下一验收点：更新并刷新后在实际 iOS 宿主确认星标立即加入「已收藏」且不改全局开关，图钉仅改原置顶，点击书名才开关全局；不宣称隔离浏览器证明了真机稳定性。

#### v2.35.15 收藏与下拉收尾（2026-11-27）
- 最新授权：用户在追加全局选书标题和抽屉误关／关闭后短暂残留问题后，最终明确「算了直接推送到 main 吧」。完成复验后同步发布 `main` 与 `dev`，只允许正常快进、不强推；中途暂停或仅 dev 的要求已被这次明确授权替代。
- 手机全局收藏：独立浏览器真实触摸事件先复现原生结果列表点击星标无效；原因是 `touchstart.preventDefault()` 阻止生成点击。保留捕获防误选及冒泡防穿透，只在触摸开始时不阻止默认手势。兼容弹层移除直接在 `touchend` 收藏的路径，统一由点击激活，修复滑动经过星标误收藏。专项检查一次触摸只切换一次、可取消收藏、滑动不收藏、不误改全局开书、弹层保持打开及刷新后保留收藏；不接管外部置顶功能。
- 世界书收藏语义统一为「已收藏／收藏／取消收藏」，主面板、普通选书、全局选书与辅助选书的收藏筛选标题提供与其他分组一致的展开／折叠箭头，复用原状态，不改收藏数据键或条目分组自身的置顶语义。四种原生／兼容选择器的名称及折叠红测均复现后转绿；主面板两端另有专项。
- 发布前追加全局增强选书的标题修正：此前只在普通编辑选书路径套用角色名，全局路径仍显示原始文件名；现复用同一标题展示规则并包含普通书别名。不修改原生选项名称、值、绑定、已选状态或外部置顶，停用时还原原文本。桌面／手机三种角色书命名模式及别名、停用还原专项先 6 项失败，修后 6/6。单测模拟节点补齐标准 DOM 的 prepend／replaceWith，不放宽现有断言，245/245 通过。
- 用户追加全局选书偶发误关抽屉：隔离事件路径探针复现 html 重定向点击绕过 body 防穿透，以及按住后原触发器被宿主替换的边界；实际用户手势的根因尚不能仅凭此认定。现在用原始 composedPath 识别重建前的选书操作，仅为可关联的 html 孤儿点击补捕获保护，无关新手势清除关联；保留正常外部点击关闭。
- 抽屉关闭残留对照：同一参考脚本在适配开启／停用时均出现关闭约 250ms 后仍可见，未证明适配增加延迟，参考脚本本身的抽屉关闭分支未收起该下拉。新增只观察 WorldInfo 的 class 变化，关闭时收起世界书下拉并取消待执行的恢复开窗任务，停用断开；不添加轮询或全页变化扫描。完整复验结果以本节最终记录为准。
- 展开减负：仅将同一目标、同次手势的指针事件与一次兼容鼠标事件配对，不再重复安排检查。240 本模拟书重开探针中检查从 6 轮降至 3 轮、增强调用 7 次降至 4 次、文本读取 3590 次降至 2870 次、主题采样 14 次降至 8 次；保留延迟挂载兜底及停用时取消，不增加后台轮询。独立审查指出仅按待执行任务去重会漏掉快速第二次开窗，最终改为事件配对；8 项单测及 4 项浏览器性能回归覆盖同／不同目标快速开窗、延迟挂载和启停，不吞后续独立操作。这不是实际手机耗时承诺。
- 版本清单与样式缓存号同步为 v2.35.15。最终冻结源码验证：单测 **245/245**、仓库界面／交互回归 **242/242**、保留隔离回归 **64/64**（47、7、7、3）全部通过，无跳过；30 个源码文件与 54 个测试文件语法检查、扩展清单及差异空白检查通过。日志位于系统临时目录的 `wbo-23515-unit-publish.log`、`wbo-23515-browser-publish.log`、`wbo-23515-retained-publish.log`。一次前序邻接回归因浏览器临时目录占用中断，最终完整复验通过，未放宽产品断言。
- 独立只读复核未发现新增抽屉捕获保护、局部观察及停用清理的明确阻断项；桌面／手机隔离手势与脚本启停专项通过，真实参考脚本对照中新增关闭清理在下一帧收起下拉。自动化不等于真实移动设备验收，用户现场偶发误关的全部触发条件尚未穷尽，实际 iOS／Tauri 稳定性仍待用户检查。本版按最新明确授权同步 `main` 与 `dev`，不创建标签或额外发布页。

#### v2.35.14 移动交互收尾（2026-11-26）
- 手机主面板恢复专用拖动握把，触摸与笔输入通过指针捕获和手指落点复用既有移组、批量移组及组内排序路径；鼠标继续走原桌面拖放。握把局部禁用长按选中文字，不影响正文选择与正常列表滚动。拖动结束、取消、窗口移除或转入后台时停止动画并释放相关状态；只在实际拖动中做边缘滚动，不增加后台轮询。
- 工具箱按原工具是否真正被遮挡或滚出可见区域显示，不再因为手机窗口处于还原状态就始终出现。原工具仍可见时不重复显示；打开后再次点击可关闭，恢复原控件并保留列表位置。入口维持约 30px 工具箱图标，使用克制底色、边框及展开态提示，不添加挤占标题栏的文字；关窗、最小化及后台暂停相关测量与监听。
- 手机管理分组补齐与主窗口一致的还原／最大化图标，浮窗支持触摸移动和调整大小，同时浏览、展开底层世界书。设置、全局组合等共用非阻塞子窗口同步提供手机还原控件；桌面不显示手机专用按钮，保留已有侧窗尺寸。窗口还原与最大化同步宿主表面标记，不改变实际宿主文件。
- 管理分组的辅助说明缩短，窗口内容宽度不超过 440px 时隐藏，不挤占列表；解除操作仍明确确认世界书不会被删除。大窗口恢复显示简短说明。
- 手机管理分组首次打开按当前内容定高并居中，默认最多约 75% 视口高度，中间列表独立滚动，顶栏与底栏不动；只在打开时测量，不随增删反复伸缩。用户手动尺寸优先，仍可移动、缩放、最大化，主面板和桌面侧窗不变。390px 模拟视口中 1／4／30 组分别为 250／375／633px。
- 手机右下缩放热区曾覆盖全局组合的「完成」按钮；仅为有该热区的触控窗口底栏预留操作空间，无底栏主面板和桌面间距不变。专项先两项手机失败、修后 3/3，原底栏审查与完整保留回归均通过。
- 独立复核追加并修复两项边界：工具箱在最大化且控件被遮挡时同样保留定位与内部滚动约束，390×320 模拟视口中浮层位于 48–314px；强制关闭、替换输入小窗及根节点提前移除后清理，均取消等待并清理 Escape 与窗口监听，正常确认保持不变。定向回归先红后绿，未把隔离测试当作真机验收。
- 共用输入小窗补齐提示窗标记，修复手机改预览组名时被普通全屏规则拉高的问题；按钮紧接输入框，不在中间留大块空白。该修复覆盖共用单行输入窗，不强改列表、筛选等复杂面板尺寸，手机不自动聚焦。
- 整理预览增加「点击分组查看」提示，分组胶囊明确选中状态并保留选择数量；切换为筛选查看而非自动滚动跳转。
- 代码冻结后最终验证：单测 **237/237**、仓库界面／交互回归 **212/212**、保留隔离回归 **64/64**（47、7、7、3）全部通过，无跳过。界面套件含开关与工具箱纯逻辑项，不将 212 项全称为真机测试；29 个源码模块与入口语法检查、差异空白检查通过。日志位于系统临时目录的 `wbo-23514-unit-verified.log`、`wbo-23514-browser-verified.log`、`wbo-23514-retained-verified.log`。此前一次完整回归因测试浏览器临时目录占用中断，单项复验及最终完整回归均通过，未放宽产品断言。
- 本版发布目标仅为 `origin/dev`，`main=f61a20b` 不动。下一关为用户移动真机验收：手机拖书入顶部分组、管理分组少／多组高度与手动缩放记忆、工具箱出现与关闭时机、改组名小窗及底部按钮；实际长按菜单与宿主稳定性仍待验收，隔离浏览器不等于真实设备无闪退。外部更新说明保留现有短稿，仅调整窗口说明并补充条目分组测试入口，不属于本仓库提交范围。
- 后续维护：样式文件已约 202 KiB，存在集中维护与覆盖顺序排查负担。正式版后单独评估按公共主题与窗口、主面板、条目分组、原生界面及下拉适配拆分，保持样式加载顺序与效果；本轮不夹带结构重构。公共插件规则文件已补充长文件主动评估、按职责拆分和发布收尾不夹带大重构要求，该文件不在本仓库提交范围内。

#### v2.35.13 发布收尾（2026-11-26）
- 发布策略改为：条目分组整体作为默认关闭的测试功能，不删除实现和已有记录。主设置「外观与入口」第一张「条目分组（测试）」卡片提供「启用条目分组」。主配置新增 entryGroupsEnabled，仅严格 true 开启；缺少该值的新老用户均默认关闭，不自动迁移开启。关闭移除原生和插件主面板入口、样式、监听与待执行任务，主面板已展开的正文编辑框及草稿不重建；条目分组内部的原生入口显示偏好仍保留。
- 条目面板拆成「条目分组／开关方案」两页，窗口大小固定。方案页分开「我的方案／作者开场方案／当前聊天快照」，支持每本书最多 50 套命名的自存开关方案（保存、切换、更新、改名、删除）。仅保存条目 UID 和布尔开关，不存正文；切换保留方案未包含的新条目，不改触发顺序。切换结果用紧凑结果卡与默认收起的变动清单，撤回就近显示；无变动不增加撤回步骤。
- 首次成功开关自动保存操作前备份，包含原先混合搭配；反复切换不覆盖、跨刷新保留，可显式更新。恢复备份本身可撤回；原生分组更多菜单也提供含保存时间的恢复入口，连续撤回与独立备份不混为一谈。作者开场方案仅向发起时同一聊天保存快照，切聊天及停用后的迟到结果不误写另一聊天。
- 原生组开关改为「关闭本组／恢复本组／开启本组」并显示已开条数，页码旁显示控制改为「显示分组／隐藏分组」，高度仍跟随页码控件。原生拖动改用保留原条目占位的定点拖动，阻止同一次手势再触发宿主排序；支持分组拖序、组内拖序、跨组插入及撤回后的即时画面更新，只写 displayIndex、不改 order。真实排序库专项已交付，仍以最终全量结果为准，不宣称 Tauri 移动真机验收完成。
- 最终验证：单测 **229/229**、仓库浏览器套件 **179/179**、保留隔离回归 **64/64**（47、7、7、3）全部通过，无跳过；浏览器套件含 12 项开关纯逻辑测试，不将全部 179 项称为真机测试。包含默认关闭／动态隐藏／草稿选区保留、方案切换与独立备份、撤回和停用竞态、原生拖动等回归。日志在系统临时目录的 `wbo-23513-unit-verified.log`、`wbo-23513-browser-verified.log`、`wbo-23513-retained-verified.log`。
- 最终全量先发现一处性能退步：原生备份标签调用完整设置归一化，导致刷新分组栏遍历所有书配置；已改为只读当前书。原有性能断言保持不变，先红后绿：250 行模拟列表连续输入及追加节点 200 次，不新增全库遍历、读书请求或分组重绘，输入焦点保留。空分页的旧测试位置断言同步为入口紧邻分页；有条数选择框时仍验证控件同壳配对。随后重新完整跑过上述三套回归。
- 设置保留原分类，卡片只在原栏目内调整顺序。条目设置仍分「外观／原生编辑器／聊天联动／重置与清理」四栏，兼容设置独立卡片；全库解散保留危险确认。此前单书自动分组直接在本面板预览／应用的想法尚未实现，本轮不再扩范围。
- 原生入口首次提示为「是否使用条目分组功能？」，按钮为「确定使用／不需要，隐藏入口」，附「插件面板 → 设置 → 外观与入口 → 条目分组」恢复路径。首次点标题或开关都能触发；确认即激活，从开关确认不额外打开管理面板。提示类在挂载前设置，手机紧凑显示，按钮紧贴正文，隐藏选择跨刷新保存。没有自定义分组时，不显示单独的「未分组」标题栏或吸顶栏，原生条目、收藏和入口保留。
- 原生入口与每页条数控件配对，仅移动自己的入口，不移动原生选择框；换壳、隐藏或停用时恢复借用的类。审查补出分页内层稍后追加条数控件的边界，新增桌面／手机红测均超时，修复后专项 **18/18**；只接受已观察分页壳的直接子节点变化，不扩大观察范围、不扫描条目、不预加载列表增强。
- 普通选书框两组场景：桌面和手机模拟中连续启停及禁用刷新各三轮，分组与配置保留。仅一个可见非空组时原生路径隐藏分组栏；带收藏时兼容弹层仍可显示单组胶囊，原生路径不显示，属于显示条件差异，不是分组数据丢失。用户要求不扩大检查，本轮未改动生产下拉逻辑。
- 手机最大化分组标题修正 2px 上缘裁切；手机小窗在临时收起胶囊测宽后恢复外层滚动位置，修复约 100px 回跳，不添加空白占位。桌面、手机最大化和小窗记录页面、遮罩、关闭按钮、标题与首行坐标，专项先 **2 失败／2 通过**、修后 **4/4**。
- 条目面板打开后，公共提示窗和输入窗确实会被较高的父面板遮挡；子窗创建时仅检查自有可见面板根节点并置于其上方，不添加后台监听或轮询。公共窗与输入窗两端分别先红后绿；电脑、手机及小屏手机含叠窗、内部自动分组／设置／新建、方案编辑、还原拖动的命中检查 **6/6**。内部自动分组遮挡尚未在隔离宿主复现，不将公共窗修复冒称为该现场问题已经证实修复。
- AI 敏感书新建选项按用户原句改为 `新建：「NSFW」分组`。
- 多卡共用说明分两段显示：「多张角色卡共用了同一本世界书。」「原因可能是多次存入同一张角色卡、角色卡新旧版本（但只更新了开场白）。」原因段字号稍小、留出段间距，不挤占对照列表；手机尺寸验证原文及换行位置。
- 自动分组优先作者箭头／分隔标题划定的范围，再按零散关键词与前缀补充；建议名称保留主题，选择数量留在单选模式表达。单独下箭头到下一分区也可归组，不因内层重复前缀漏收；不按成员恰好三条猜单选。普通主线及章节不再仅因「线」字结尾被当成 IF，显式 IF 和年龄线保留。普通区域不受内部局部单选提示升级；同主题但不同模式分开处理，应用时只复用同名同模式组，不改变已存在的手工组模式。默认跳过已有归属，自定义方案命名不改；已有旧名称不会自动更名，复测须看新扫描预览。新规则测试 **10/10**，集成单测 **130/130**。
- 用户授权的私库学习仅只读：逐文件检查 820 份独立世界书（21,857 条）与 676 张 PNG 卡（17,384 条内嵌条目），解析失败与超限跳过均为零；两类可能同源，数量不得相加视为去重总量。只汇总前缀、箭头、分隔、选择提示与章节结构，正文仅作必要少量核对；未写宿主数据，未读取聊天、凭据和预设，私人名字及原文未进入仓库。用户撤回的未打开卡绑定状态调查不再继续。
- 追加需求实施中（不可当作已验收）：条目面板当前组标题吸顶，分组较多时提供胶囊定位；首组不窜动，末组收起不留人为大空白，正常折叠不弹提醒。识别方案框添加「识别方案 · 点击切换」提示。自动建议顺序最终为「IF 线 → NSFW → 普通组 → 小手机、表情包、变量更新规则等明确辅助组」，不在打开时强排手动顺序。定向只读三张卡及三本关联书，确认交错箭头与明确路线前缀冲突、敏感内容混入修正大分区的边界；修复仅依据标题与结构，不从正文猜年龄，不改条目原名、不重复标路线，不新增互斥或自动联动策略。完成后须补充专项与全量证据。
- 新增定向核查（进行中）：作者标题中的「选开／选一」属于操作提示，不应直接作为跨主题的分组名称；核对大量同提示条目及四条应按两主题拆分的实例。只读取用户指定卡及关联书，测试使用中性结构，不将私人名或原文入库；不得仅凭提示猜互斥，已有手工记录不重写。
- 扫描减压与反馈：全库条目扫描增加每批 5／10／20／50 本，默认 20 本、分批自动继续，取消自动继续才逐批暂停；逐本读取并让出界面，支持停止保留已完成建议、继续未完成部分，返回或关闭后不接收迟到重绘。结果显示已扫本数、建议书数和分组数，明确选书用于查看对应建议，列出组名、模式、条数及最多三条标题示例；仅点击应用才写分组记录，不改原书。批处理单测先红后绿 **5/5**，桌面／手机分批、连续扫描与中途停止专项先红后绿 **3/3**。角色卡扫描手机与触屏收紧为逐张、批间至少 80ms，电脑保留默认双张并发，不增加确认窗；并发与停止专项先红后绿 **4/4**。最终集成及真机内存表现仍待验，不保证单本超大文件解析不占峰值内存。
- 中途全量 **107/108** 的单组收藏断言早于下一帧装饰执行，已改为等待实际收藏筛选出现，保留分组隐藏、收藏存在和数据完整断言；不修改生产逻辑或放宽结果要求。监听清理专项曾把调用栈上层的生命周期误认成轻量入口观察器的所有者，已记录首调用为入口维护并按直接来源分类；保留原生列表增强关闭后观察器归零及停用清理断言，并确认开启期间确有捕获到增强观察器。文案、层级及主面板滚动集成后仓库浏览器 **123/123**、单测 **125/125**；新增条目面板吸顶及分组规则边界修正尚在进行，仍需最终复验，不沿用中途证据发布。
- 更新说明已原地整理到 `F:/MyAiProject/01-酒馆-ST/插件与工具/文案编写/世界书分组/世界书分组更新说明.txt`，对比 `main` v2.34.4，补充一句话开头、条目分组与恢复搭配、角色绑书、导入归组、组合和入口恢复；删去难懂术语及琐碎修复，不宣称修复非本插件导致的原生排序问题。文案不在本仓库提交范围内。
- 版本清单与样式缓存同步为 v2.35.13；发布范围仅 `origin/dev`，`main=f61a20b` 保持不变。已查看手机设置及方案页截图；29 个 JavaScript 文件语法、清单校验与差异检查通过，禁用模糊样式检查无命中。实际宿主与移动真机尚未验收，不能据隔离测试声称无卡顿或闪退。测试关闭的是运行处理与界面增强，不代表所有静态模块完全不下载或零内存；已经发出的保存请求无法撤销，停用后禁止后续新写入与迟到重绘。下一关为用户在实际宿主验收，未授权推 main。

#### v2.35.12 本轮修正与验证
- 原生条目分组入口漏挂已定位：v2.35.10 默认不加载列表增强后，不再有条目列表观察器兜底；启动未选书时移除入口，随后选书既不替换列表壳层，也不保证发出此前依赖的宿主事件。其他同步操作可能让入口偶然回来，不能当作问题消失。v2.35.11 仅补了壳层替换，未覆盖这条路径。
- 定向只读核对官方 1.14.0 历史源码：选书更新已有列表和分页；WORLDINFO_ENTRIES_LOADED 在提示词聚合路径触发，并非可靠的编辑器渲染通知。隔离宿主选书后额外补发该事件，掩盖了漏挂。本轮新增回归屏蔽这条额外通知，保留原列表和分页节点，不再依赖它证明入口挂载。
- 生命周期为编辑选书 change 增加精确委托监听，兼容原生与 jQuery 触发，复用下一帧合并并在停用时解绑。分页仅增加自身直接子节点观察，延迟创建页码控件后同步按钮尺寸；不扫描条目、不提前加载原生增强，不强开用户的显示设置。
- 入口新增桌面／手机尺寸 6 项回归，修复前全部失败、修复后通过；覆盖入口实际点击、空选移除、隐藏设置、停用迟到事件和延迟分页。独立只读复核确认选书漏挂路径。
- 插件正文工具栏切换等宽字体时，按钮文字由六字变四字改变宽度，触发整组按钮换行。为文字保留六字宽度，不改变字号或正文；84 个面板宽度验证按钮与正文顶部位置稳定，手机继续隐藏字体按钮且加高功能可用。该回归先失败后通过，两项专项合计 **7/7**。
- 插件主面板每本世界书的更多菜单补充「条目分组」，保留展开后的新建条目旁入口；复用同一面板与当前书名，不强开原生分组显示。
- 仅在原生「条目分组」按钮首次点击时提供「使用条目分组／不需要，隐藏入口」。明确选择跨刷新保存，关闭不算选择；隐藏不删除记录、不影响插件内入口，可从条目分组设置恢复。首次选择与此前开启显示开关的一次性提示分别记忆。提示窗按钮紧接正文，不使用底部吸附操作栏；桌面和手机尺寸先复现过大间距，再验证引导、隐藏、恢复和停用共 **5/5**。
- 原生编辑器在本书没有自定义条目分组时不显示「未分组」栏头和吸顶栏；保留原生条目、收藏定位和分组入口。插件自己的管理面板不变；菜单入口与空栏隐藏专项先红后绿 **4/4**。
- 插件面板和原生分组开关支持暂停搭配：混合开启时一次关闭并记住各条目状态，再开恢复原搭配，跨刷新保存。分组菜单另提供「全部开启」，单选组不显示误导的全开项；IF 组仍关闭其他路线并记住其搭配。记忆仅保存条目 UID 与布尔开关，不存正文、不引入后台扫描；只在写盘成功后提交，撤销开关时同时还原暂停记忆。移组、新增、删除及真实改名做归属过滤或迁移。核心专项 **8/8**，桌面／手机暂停恢复与失败写入专项 **4/4**。
- 设置按「外观／原生编辑器／聊天联动／重置与清理」同页分区，不改变已有值和功能，聊天测试标签与全库解散的危险红框保留。桌面和手机专项先红后绿 **2/2**。
- 停用竞态补测：普通开关与撤销在整书读取返回后、写入前复核所属运行期；撤销旧路径曾在停用后继续写书，先红测复现实际多出一次写入，再修复。两条迟到读取回归通过，独立只读复核已关闭该项意见；已开始的写入不宣称可被回滚。
- 本轮完整复验：单测 **120/120**、仓库浏览器 **97/97**、保留兼容回归 **64/64**（47、7、7、3）通过；47 个源码与测试文件语法、扩展清单和差异空白检查通过。电脑与手机模拟截图已核对首次提示与四区块设置。原回归中的空栏头、混合状态开关与菜单断言按已批准交互更新，保留原编辑、尺寸、分页、滚动与撤销验证。
- 发布基线 `dev=f7d94a3`（v2.35.11），扩展清单与样式缓存版本同步为 v2.35.12，本版仅供 `origin/dev` 实测，`main=f61a20b` 不动。共享联动协议已补充暂停记忆字段及原生入口选择记忆。下一关是实际宿主与移动真机验收；隔离测试不等于已复现用户现场的全部条件，也不宣称已证明真机无闪退。

#### v2.35.11 本轮修正
- 手机原生全局多选没有可供装饰的下拉列表，补齐带分组与搜索的备用入口；不把已选全局书抽离原分组。兼容显示存在时只显示其入口，关闭后备用入口立即可用；连续启停与完整刷新分别验证，不把完整刷新通过替代同页切换验证。
- 原生条目分组未激活时，仅维护轻量入口，合并到下一帧处理宿主先发事件后建列表的时序；只观察壳层直接子节点，不监听条目行。覆盖延迟分页、壳层替换、入口移除重建，隐藏入口和停用后释放观察器。
- 修复增强全局框空提示被瞬态空 placeholder 覆盖：局部观察实际显示区域，仅在未选书且提示为空时补回宿主已有提示，不改原生输入框和非空提示。
- 增强下拉默认使用其自身配色，列表分组标题跟随其字号，胶囊仍保持紧凑；只有用户单独启用样式覆盖才跟随宿主。吸顶底色从实际表面及不透明祖先取得，避免透明表面叠字；分组箭头统一折线，原生条目图标不变。
- 分组胶囊展开按钮按实际容器溢出显示，容器变宽或标题变短后及时隐藏；不以固定组数或设备阈值替代实际宽度。
- 停用时原地恢复借用的选择器回调、原节点、搜索布局及文本，不销毁重建宿主选择器，不覆盖宿主后来修改的回调，不复活已删除选项。清理借用监听、临时样式及待执行启动任务；补测输入后立即停用，取消下一帧搜索重绘。
- 新增红绿回归确认切换聊天排队的内嵌书自动导入在停用后仍会写书并重新挂回入口。现取消排队导入与角色等待计时器，阻止迟到结果继续重绘；已开始的宿主写入事务并不等于可回滚，此边界不宣称被取消。
- 角色附加书选择器在关闭弹层、移除控件或停用扩展时，配对清理事件、搜索监听、局部观察器和待执行帧；取消等待初始化的任务，防止停用后重新注入收藏按钮。保留宿主控件及当前选择，不销毁其选择器。两项专项均先复现失败再修复通过。
- 空闲样本：面板和抽屉关闭后注入无关页面节点变化，2 秒内世界书、角色与配置请求无增量，入口不重建，原生条目增强模块未加载；必要轻量入口与低频事件仍保留，不称零内存或零监听。
- 用户自行对照后确认关闭扩展时首次打开其他抽屉仍慢，暂不归因本扩展、不为此添加猜测性性能补丁。实际宿主首次加载耗时、手机开关闪动和崩溃仍待单独采样。
- 提交前完整复验：单测 **111/111**、仓库浏览器 **73/73**、保留兼容回归 **64/64**；39 个源码与测试文件语法、扩展清单及差异空白检查通过。独立只读复核未发现附加书停用清理的明确阻断项。首轮浏览器两项失败分别为旧主题预期不符本轮需求、分页入口移位导致测试点击坐标过期；修正预期与等待条件后，保留功能断言，相关用例连续三轮通过，最终全套通过。
- 用户重新安装后未切换分支，误以为插件内条目编辑被移除，已确认原因；本轮未删除编辑功能，保留回归覆盖展开编辑、加高编辑区及展开态拖动。
- 发布基线为 `dev=0c660d1`，本批仅提交并推送 `origin/dev`，结果以远端核验为准；`main=f61a20b` 不动。实际宿主、移动真机性能与闪退仍待验收；动态更新后旧分组标题的逐项还原尚无专项复现，不宣称卸载兼容边界已穷尽。

#### v2.35.10 本轮修正
- 本批纳入此次 dev 提交，扩展清单和样式缓存版本同步为 v2.35.10；推送结果以远端核验为准。只推 `origin/dev`，`main` 保持 `f61a20b`。
- 原生页码旁的分组显示开关改为会话按需启用，刷新后默认关闭；设置中的总许可仍独立保存，不强改旧用户设置。点击显示开关才导入原生列表增强模块、启动布局和列表监听；关闭后装饰与相关监听清理，插件内分组面板及记录不变。首次点击提示到「条目分组 → 设置」关闭「显示原生编辑器分组入口」即可移除入口；提示跨刷新只显示一次。
- 原生排序无法打开的本轮根因：兼容选择器保护在 window 捕获阶段截断原生排序手势，宿主控件收不到打开事件。现在仅收起其他世界书浮层，排序事件继续交给宿主；回归同时检查鼠标／触摸／键盘事件和标题、顺序、自定义的实际条目排序。隔离环境加载参考样式脚本联跑，电脑与手机尺寸均通过；非真实宿主验收。
- 全局增强下拉保留原图钉节点、图标、存储及行为，插件收藏使用独立星标，二者不互相改写；原图钉置顶项在顶部显示，继续参与搜索、分组筛选和计数。两种按钮同排分开，不替换对方图标。
- 手机原生入口保留「条目分组」文字，隐藏装饰图标；增加克制的边框、底色和悬停反馈。原生组内撤回换标准圆弧矢量，与开关使用 44px 手机触控区。数字框回归在 24px 字号下检查实际编辑区域与步进器，三位数完整显示，关闭原生分组恢复原尺寸。
- 多本自动扫描预览在原标签上提示「共 X 本，点击切换」，不额外占行。单本、全库应用成功均提示可到条目分组设置「解散全部」还原。
- 修正原生滚轮／触摸滚动：无滚动范围的内层列表不再阻断外层抽屉或其宿主的手势；仅在条目列表确有滚动范围时标记独立边界，关闭原生分组移除该标记，不新增滚轮拦截或轮询。跳转不依赖原生分组启用，单独为实际内容滚动区隔离上下边界。
- 审查补充复现：定位后清空条目列表，原独立边界仍残留，会继续挡外层滚动。现仅在用户明确跳转时为实际滚动区建立一个局部监听，按帧合并核验尺寸与内容变化；无滚动范围、节点移除或停用扩展时断开监听并清除临时边界与尺寸。默认启动不创建这些定位监听；补测定位后列表变短，桌面／手机尺寸均恢复外层滚动。
- 停用竞态补测：定位回调在扩展停用后完成时，曾能重新挂回定位边界；现在内容滚动模块受扩展启停保护，迟到调用不再滚动或创建观察器。先复现残留再修复，按需与定位专项 **3/3** 通过。
- 新增真实滚轮和触摸手势回归：桌面／手机视口、原生分组开／关都覆盖外层抽屉滚动；矮窗原生定位继续验证页面位置、外壳与关闭按钮不动、内容区单独滚动及上下边界不带动背景。修正前桌面滚轮使外壳停在 293，修正后到 513，手机模拟触摸也通过；实际宿主和移动真机仍待验。
- 手机整组开关与撤回闪动尚未确认消除：共享写入链在宿主缓存同步后仍需重建编辑器、恢复分页与位置；原地改 DOM 不能证明编辑模型已同步，贸然取消刷新可能让下一次原生编辑回写旧状态。本轮保留正确性回退，待实际宿主复现并核对编辑模型，不宣称真机闪动或崩溃已修复。
- 自动分组清理装饰分隔标题的边缘符号，区分「可选，补丁区域，自行选开」和「可选，剧情走向，多选一开」，避免两者被截成同名后误合并。明确单选分隔区优先于标题前缀与独立敏感词，遇下一节标题即停止；默认跳过已分组条目，即使只剩一条待归组也保留标题指明的单选模式。
- 自动建议名称只保留主题，作者明确的「多选一／三选一」继续体现在已有「组内单选」模式与条目数，不按成员数猜选项数量；自定义方案名称及已保存手动命名不改。经用户授权定向只读原书核对，身份区、属性区和剧情走向区均识别为单选，补丁区不混入剧情单选；原文件前后校验一致，不将私人素材写入测试或文档。
- 仓库外「文案编写／世界书分组更新说明.txt」已按 `main` v2.34.4 → `dev` v2.35.10 累计差异更新，使用 Discord 标题、粗体要点和小字说明，补入按需启用、排序与滚动兼容，明确非正式版公告；未发布帖子。
- 前轮验证：单测 **111/111**；仓库浏览器复跑 **40/40**；保留兼容回归 **64/64**；36 个源码与测试文件语法及差异空白检查通过。首轮为 **39/40**，长列表选书位置用例曾点到相邻一行；单项复跑与第二轮完整回归通过，未改该选择器或放宽断言，偶发问题仍需单独追踪，不能称已确认修复。原生滚动／定位专项与分组面板回归通过；实际宿主与移动真机待验。提交前远端基线为 `main=f61a20b`、`dev=155c698`。
- 本轮复验：单测 **111/111**、仓库浏览器 **54/54**（含新增手势与数字框子项）、保留兼容回归 **64/64**；精简启停重复刷新及修补定位后边界释放，按需加载、清理和定位专项再次 **3/3**，完整三套复跑通过。参考下拉样式脚本在隔离电脑／手机尺寸联跑，置顶与收藏独立、原生排序连续选择通过，无运行时错误；36 个文件语法、扩展清单及差异空白检查通过。实际宿主、手机闪动与稳定性验收仍未完成。
- 上述长列表回归再次遇到相邻行点击：测试程序化改滚动位置时未触发用户滚动事件，开窗恢复任务可能在取坐标与点击之间改变位置。现补真实滚轮交互取消开窗恢复，再定位和点选；原选择器及选书／位置断言保留，生产选书逻辑未改。悬停用例先移出指针再采样，避免把已经悬停的底色当成初态。完整回归通过不等于已证明所有实际宿主选书问题消除。
- 最后一次重跑中曾为 **53/54**：唯一失败发生于隔离浏览器启动、清理临时配置目录报 EPERM，并非功能断言失败；未为此修改功能代码或放宽断言，之后完整复跑 **54/54**、保留回归 **64/64** 通过。
- 单本和全库自动分组成功提示追加还原入口：可在条目分组设置中点击「解散全部」，将所有世界书的条目恢复为未分组。保留逐步撤销提示；无变动时不显示成功还原指引。不修改分组、文件或开关逻辑。
- 单本与全库完成提示新增回归断言，先确认旧提示失败再修正。最初验收为单测 **108/108**、条目分组浏览器 **12/12**；追加滚动与单选分隔识别后，条目分组浏览器为 **13/13**，总验证结果见上。本轮未进行真实宿主或移动真机验收。

#### v2.35.9 本轮修正
- 已推送 `origin/dev`，提交 `155c698`；远端与本地 `main` 均保持 `f61a20b`。提交前复跑单测 **108/108**、仓库浏览器 **38/38**、保留兼容回归 **64/64**，清单、36 个源码与测试文件语法及差异空白检查通过。
- 原生列表默认把同组条目集中显示，每组只保留一个标题，取消续段标记；仅使用显示排序，不移动原生条目节点，不修改文件、触发顺序或组内宿主排序。
- 删除列表顶部独立的总撤回及其占行样式。撤回保留在分组开关旁，吸顶组内同样可用，改用简洁弧形矢量图标；撤回历史变化不增加列表高度。条目名旁的原生展开图标保持原样。
- 新增「在原生编辑器显示条目分组」总开关，默认开启。原生入口旁的紧凑开关、主设置的原生面板选项、条目分组设置共用同一项并即时同步。关闭保留轻量入口，不清除分组，也不影响插件内管理。
- 原生增强模块改为按需导入。关闭后撤销列表装饰、列标题调整与数字框尺寸覆盖，停止原生分组的 DOM、主题、尺寸和滚动监听；重启后保持关闭时不请求原生列表增强模块。分页或选书事件只维护轻量入口，不扫描条目。
- 回归新增关闭启动不加载模块、运行中关闭后观察器清零、重新开启、三个入口一致、偏好跨刷新保留、数字框尺寸恢复、混排同组聚合及撤回不占行。单测 **108/108**、完整浏览器 **38/38**、保留兼容回归 **64/64** 通过，源码与测试语法、清单校验及差异空白检查通过。已检查电脑与手机模拟截图；独立只读审查无阻断项。扩展清单与样式缓存版本同步为 v2.35.9，本版仅供 dev 实测；实际宿主与移动真机待验。

#### 推送后性能专项审查（本地记录，未实施修复）
- 用户要求团队挑刺，已完成两路独立只读审查，分别检查原生刷新链和整书读取、缓存及任务生命周期。以下为源码可达风险，不是已确认的移动端闪退根因；不得将隔离浏览器结果当成真机验收。
- 隔离测量：无头 Edge、390×844 手机视口、3 倍 CPU 降速，3 本中性测试书，每本 180 条、10 组。开关两种状态各切书 30 次，开启后另做 12 次启停。增强开启时观察器保持 2 个、事件监听保持 111 个；关闭后观察器归零、事件监听恢复 50 个，DOM 数量恢复关闭基线。开启样本 GC 后 JS 堆从约 1.39 MiB 到 1.66 MiB，短样本不足以证明无泄漏。开关两组各读书 31 次，与主动选书次数一致，空闲 2 秒无观察器回调；该样例没有覆盖真实原生列标题布局。
- **P1 待核验修复**：`src/panel-search.js:294、739` 折叠的命中结果也立即高亮并挂载完整正文；`highlightTokensHtml()` 的 split/map/join 在长正文密集命中时放大内存和 DOM。先考虑摘要与展开后加载，保留完整内容匹配能力，不截断搜索范围。
- **P2 待核验修复**：`src/entry-groups/panel.js:3091` 不同 UID 的展开请求可并发读取同一本整书；`:511、535` 刷新 N 个打开编辑器读取 N+1 次整书。优先考虑按书合并在途读取、限制并发及一次读取提取所需快照，不引入永久正文缓存。
- **P2 待核验修复**：`src/panel-window.js:830` 标题栏关闭与 `src/panel-scan.js:560` 底部关闭的取消路径不一致；扫描在关闭后仍可能继续并改写脱离页面的窗口。AI 摘要准备及请求链 `src/panel-organize.js:2273` 缺少关窗取消检查，可能关窗后继续读书并调用 AI。
- **P2 待核验修复**：`src/panel-scan.js:600` 在检查窗口连接状态前写入正文预览缓存，晚到响应可在关窗清空缓存后回填；缓存已有书本数上限，不能称无界泄漏。
- **P2 待测量**：`src/entry-groups/native-view.js:54–58` 逐列写样式后读取 `heading.clientLeft`，有重复同步布局风险；将几何读取集中到写入前是候选最小修正，实际耗时仍待测量。
- 下一关：先复现长正文搜索和慢响应下的重复读取、关闭任务残留，再逐项取得修复授权并做最小补丁；未修改已推送的功能代码。桌面模拟未复现崩溃，实际移动端内存峰值、系统终止日志及稳定性仍待真机采样。

#### v2.35.8 已推送基线
- v2.35.8 仅走 dev。绑定窗口合并为一个可展开、可搜索的角色选择框，选中后核对头像、卡文件名和当前主书；左侧确认绑定、右侧取消，替换原主书时左侧显示「替换主世界书」。不自动弹出手机键盘。角色列表支持方向键与回车选择，Tab 直接离开选项列表，Esc 收起列表。
- 原生宿主逐个清理分组控件后，重新创建完整标题栏与吸顶栏，避免整组开关或撤回访问已被清空的控件。整组开关右侧增加图标撤回，与面板共用每本书的历史。
- 原生列标题逐列对齐完整条目中的实际控件，兼容隐藏列和控件分散布局。原生组开关固定轨道尺寸，分组栏增加拖动握把与行尾收藏。分组调序只修改显示顺序，不移动原生节点、不改世界书条目文件或触发顺序；不同收藏状态的分组不能跨区拖动。
- 「识别与适配」只在检测到兼容下拉脚本时显示「覆盖美化下拉框样式，跟随酒馆主题」，默认关闭。开启只覆盖确认属于世界书的增强框，关闭恢复原样；排序、状态和其他选择框不套用此设置。
- 本轮复验：单测 **107/107**、仓库浏览器 **37/37**、保留兼容回归 **64/64**；清单校验、35 个源码与测试文件语法检查、差异空白检查通过。桌面和手机模拟截图已检查绑定单框与左右按钮位置。实际宿主、移动真机及桌面截图问题仍待实测，不以隔离回归代替。
- 新增回归确认：显示拖动不改变 IF 路线同分判定；隐藏原生字段不会把列标题错贴到相邻字段。保留测试资产的 HTTP 端口避开浏览器限制端口，未修改系统端口设置。

#### 已记录、明确暂缓
- 角色世界书可按古代、现代等用户自建类型再分组，保留原角色绑定身份。本轮不实现。
- 后续可读取原生角色标签供用户挑选是否、以及哪些标签导入为分组，先预览筛选；不能默认全量导入，多标签、作者标记不一定是人设类型。后续另评估原生角色卡抽屉的分组筛选。

#### 既有版本记录
- v2.35.7 修正通用图标按钮覆盖隐藏规则的问题。电脑端隐藏工具和窗口还原入口，手机端使用工具箱与窗口图标，移除按钮内文字并保留辅助标签。
- 原生列标题按实际字段尺寸对齐，计算包含界面缩放比例，并监听字段宽度和主题变化。原生分组与全局下拉统一使用折线箭头。
- 原生列表与抽屉预留纵向滚动条空间，避免展开正文时内容区变窄、收起时变宽。隔离回归记录展开前后列表宽度和标题、字段中心。
- 整组开关与撤销的忙碌状态覆盖原生界面同步过程，同步失败后释放状态并允许重试。连续开关、连续折叠与中断恢复纳入隔离回归，实际宿主卡死现象尚未复现。
- 原生分组栏切书后在下一帧合并绘制，移除最长一秒的空闲调度等待。复用当前书的分组设置，不增加读书请求。
- 本轮单测 **106/106**、仓库浏览器回归 **35/35**、保留兼容回归 **64/64** 通过。最后的切书调度修改另跑对应浏览器用例 **4/4**，模拟空闲队列繁忙时分组栏在条目加载完成后约 **29–31 ms** 出现。实际宿主与真机性能待验。
- 后续工作树改动：世界书行、条目分组和条目的「···」可再次点击收起。「自动分组」与「新建分组」在条目搜索下方并排带图标。「多选」靠近搜索，开启时用底色与边框标记。
- 展开主面板里的一本书后，「条目分组」与「新建条目」在同一个操作区。原生编辑器每页每组显示一个折叠标题，后续同组条目标为续段，折叠同步且保留宿主排序。条目编辑器默认折叠触发与插入设置，统一面板的查找字号。
- 「自动分组」可逐本扫描全部世界书、按书预览并确认应用。默认跳过已分组条目，可取消勾选后重新扫描，应用预览保留未修改的分组。自定义方案按顺序匹配条目标题中的关键词，支持新建、编辑和复用。
- 条目分组设置的红框可解散全部世界书的条目分组。确认前显示涉及的书本数和分组数，保留条目置顶，每本书可单独撤销。
- 原生编辑器的分组标题旁支持整组开关，也适用于「未分组」。当前组标题、折叠按钮及开关随列表吸顶，有历史时同一处显示撤销入口。原生操作和条目分组面板共用每本书的撤销记录，能逐条恢复上次整组操作前的开关状态。
- 原生条目组标题使用独立底色、边框、底部阴影和折叠箭头。条目分组设置的「原生分组跟随酒馆主题」默认开启，关闭后使用条目分组面板的配色与明暗。
- 手机端主面板和条目分组面板打开时默认最大化。标题栏的窗口图标与相邻按钮同高。手动调整的小窗尺寸按面板保存在本机浏览器，重启后点击还原即可恢复。
- 手机端主面板的小窗里，整理、搜索、筛选、新建分组及书单共用滚动区。标题栏的「工具」可在当前滚动位置展开整组控件，收起后保留书单位置。组标题滚到标题栏下方时自然吸附。世界书标题旁去掉条目分组数量标记。
- 条目「未分组」可置顶并在置顶筛选中显示。条目分组的配色和明暗默认分别跟随主面板，直接设置的项目独立保留。
- 兼容下拉的清除入口与搜索同行并沿用已有原生清除控件。自动分组把同名配对分隔条及区间内的条目一起归组，纯分隔条的开启状态独立保留。
- 收起分组时优先保留标题的位置。列表高度不足时停在实际底部，并提示已折叠的分组名称。
- 「全部展开／全部折叠」移到筛选胶囊旁，筛选页独立记住当次折叠状态。存档路线恢复和情境组自动开关标为「测试功能」。
- 条目分组选书时，所有具体分组胶囊都展开对应分组。选书后重开会恢复原分组和所选书在下拉列表中的位置。自动分组新增窄范围的标题前缀识别，同书至少两条对应条目才建议归入「思维链」。
- v2.35.6 复验通过单测 **106/106**、仓库浏览器回归 **35/35**、保留的隔离回归 **64/64**。实际宿主、移动真机与桌面截图预览待验。
- v2.35.7 延续 v2.35.6（`302aadb`），扩展版本和样式缓存版本同步。
- 条目分组面板可拖动同组条目，写入世界书的自定义显示顺序，沿用酒馆的顺序字段并保留其他组的条目位置。原生编辑器切到「自定义」即可看到，分组折叠仍只改变显示。原生编辑器在列表上方提供置顶条目的定位入口。
- 「多选移组」移到搜索旁，移组框统一控件尺寸。「撤销分组操作」移到状态区，移动到原分组不增加撤销记录。
- 下拉列表滚动时可点组标题收起。兼容模式会在选书前刷新当前聊天角色，排除角色组时仍把本角色绑定的书显示在顶部。选书框保留书名，清除动作单独显示。原生排序选择框继续使用宿主操作，条目列标题对齐原生字段，页码旁的「条目分组」按钮跟随每页条数选择框的大小。
- AI 敏感书归组区为全选和归入按钮预留宽度，分组选择框显示下拉箭头。魔棒入口沿用宿主的菜单关闭状态，避免打开面板后下一次点击失效。
- 切换存档时恢复本档路线、按对话开关情境组默认关闭。旧设置升级时只迁移一次，两项均可在条目分组设置中手动开启。
- 单测 **104/104**，仓库浏览器回归 **31/31**，保留的隔离回归 **64/64**。在隔离宿主用 250 本测试书对比魔棒事件，启用与停用扩展均无读书请求。模拟截图快捷键及失焦时，浏览器直出的画面与窗口位置保持稳定，桌面截图预览未能确认。实际宿主和移动真机待验。
- 本版仅走 `origin/dev`；`main` 保持 `f61a20b`，不改宿主或用户数据。

### 0.2 v2.35.1 基线复验
- `node --max-old-space-size=1024 --test --test-concurrency=1 tests/core.test.mjs`：**73/73**。将可能指向实际素材的样例名称替换为中性测试名，不改变断言语义。
- `node --max-old-space-size=1024 --test-concurrency=1 run-e2e.mjs`：**64/64**（Tier 1–4：47、7、7、3），`T3-07` 展开态编辑与连续拖拽通过。此结果来自 headless Edge 加本仓库源码和模拟宿主，不是实际安装、iOS 真机或用户验收。
- 交付清单：窗口缩放与锚点、非阻塞面板、宽窄按钮与置顶、宽屏设置、正文与拖拽、映射双列、浮层与抽屉、重扫反馈与偏好、通用文案、输入与模拟软键盘、测试内存锁均已按自动化和源码覆盖核对；实际宿主待单独验收。

### 0.3 拆分进度
- v2.35.1 已推送至 `origin/dev`，提交为 `815f01d`。窄屏临时目录已清理，浏览器回归套件保存在 `F:\MyAiProject\.codex-tmp\wbo-e2e-suite-keep`。
- 面板拆成公共窗口、主分组、角色扫描、整理、组合与快捷浮层、跨书搜索、设置七块。`src/panel.js` 仍提供原七个导出。
- 分步跑了单测和对应浏览器用例。拆分后单测 **73/73**，完整模拟宿主回归 **64/64**。

### 0.4 角色绑定
- 世界书行通过「···」首项的小地球「绑定到角色」打开绑定页。同名未绑定项提供「去绑定」。绑定页按角色名筛选，选卡后显示头像、角色卡文件名和当前主书。设为主书前明确显示替换对象，附加书会追加到原列表。
- 世界书展开区移除重复的绑定按钮，条目排序框宽度随当前选项文字调整。
- 主书写入沿用酒馆角色字段合并接口，附加书使用宿主的角色世界书设置。保存前重新读取角色卡，主书变化时要求再次核对。
- 单测 **76/76**，绑定浏览器用例 **1/1**，五尺寸相关浏览器用例 **3/3**。实际宿主与 iOS 待验证。
- 本次绑定入口、角色名搜索和排序框调整复验通过，含单测 **103/103**、仓库浏览器用例 **19/19**、原回归 `T1-F41-01` 和 `T1-F44-03`。

### 0.5 内置条目分组
- 原分组设置、存档键、命令和事件继续生效。内置入口位于原生编辑器页码旁和世界书行「···」，也可用 `/weg`。旧版仍启用时由它处理条目分组，关闭旧版并刷新后切换到内置功能。
- 多选时可从分组标题直接全选整组，移组和新建并移入后保留多选模式。条目星标可用于筛选，条目在组内始终按原列表顺序显示。
- 原生编辑器为连续出现的同组条目显示折叠标题。同组分散为多段时折叠状态同步，列表节点次序、条目与表单层级、文件排序字段保持原样。手机与窄屏跳转原生编辑器时关闭两层插件面板，有未保存草稿时先询问。
- 原生分页或布局重挂时合并更新，只读取当前书的分组配置，只装饰已渲染的条目。编辑器内输入和分组展开收起无需读取世界书文件。解散分组仅移除分组归属，未分组列表沿用当前已保存的条目顺序。
- 保留整组开关、互斥路线、存档恢复及未保存草稿保护。窗口复用八向缩放。
- 单测 **99/99**，合并浏览器用例 **1/1**，已核对旧数据读取、整组写入、原生包含组保留和旧入口共存。实际宿主与 iOS 待验证。

### 0.6 整理与组合
- AI 整理支持全选切换、正常／疑似敏感书切换及书组筛选。勾选疑似敏感书后，可选已有分组或自定名称新建分组，确认后归入并可撤回。归组用带图标的主按钮，放在敏感提醒下方。
- 快捷面板点击方案名只选中，经「应用」切换全局书。组合编辑点「加入已开启的全局世界书」会反馈勾选数量。组合编辑、AI 整理和分组编辑均可点分组筛选。

### 0.7 导入归类
- 设置入口为「识别与适配 → 导入归类」。规则按实际文件标题匹配，自定义规则依列表顺序优先；已分组、已绑定或疑似角色书跳过。等待角色卡扫描时暂缓归类。
- 老用户和新用户都可在「整理世界书 → AI 整理 → 疑似敏感世界书」看到首次提示。可选已有分组或新建，也可跳过。选择保存后不再提示，已有书需勾选才会归类。
- 目前由酒馆原生文件选择触发，按宿主新增书名确认导入。脚本直调导入接口和其他未经过原生文件选择的导入路径未接入。

### 0.8 v2.35.2 推送前验证与下一关
- 单测 **103/103**，新增浏览器用例 **11/11**，原回归 **64/64**（47、7、7、3，含 T3-07）。扩展清单和源码语法检查通过。
- v2.35.2 的扩展清单与样式缓存版本同步更新。本版供 `dev` 实测，重点核对实际 SillyTavern 和 TauriTavern 的角色绑定、旧条目分组接管与导入流程。

### 0.9 扫描与手机编辑修正
- 同名书每组独立显示，角色和书名同一行，操作按钮在下方固定对齐。扫描页可确认删除同名候选。
- 删除确认列出独立世界书文件名。主书、附加书和人设引用触发绑定警告，卡内嵌书同名时只提示卡内条目会保留。
- 对比结果用三列显示同名有差异的条目及两边完整正文字数。存在角色主书时直接对比已绑定的书，只有内嵌书时标明对比来源。
- 「多卡共用书」后增加「未绑定世界书的角色」，摘要可跳到列表，点角色名打开角色卡，尚未扫描的角色单独计数。
- 手机编辑工具栏将「加高编辑区」放到字体切换位置。新增扫描用例覆盖长正文、手机对齐、取消与确认删除、未绑定角色跳转。
- 「多卡共用书」表格上方新增说明。新建分组更新全选按钮文案，搜索筛选继续限定批量勾选范围。窄屏和触控的插件面板搜索框恢复普通字号和高度，原生世界书选择浮层继续使用防 iOS 自动放大的样式。
- 主面板按单行空间决定是否显示胶囊展开按钮。分组或窗口宽度变化后重新判断，一行能放下时收起布局并记住用户的展开偏好。
- AI 整理打开时默认勾选未分组的正常世界书。没有符合条件的书时保持零勾选。选书区提示默认范围，并用高对比计数实时展示全部已勾选的世界书。勾选疑似敏感书时显示「已勾选了疑似敏感世界书，发送可能会触发AI拒绝回答。」

### 0.10 下拉框与窗口
- 共享下拉弹层按打开它的控件区分用途。世界书的搜索和分组栏随当前弹层样式并吸顶。角色书显示遵循插件设置，已选书会正确标注当前编辑。预设分组切换默认关闭，识别到兼容脚本时才在「识别与适配」中显示。开启后沿用预设现有分组，只增加快捷切换。
- 原生「自定义排序」继续由宿主处理。排序选项移除弹层后产生的重定向点击不会误关世界书抽屉。
- 插件面板的选择框沿用浏览器原生行为。条目分组的选书框使用内置搜索、分组和收藏，胶囊随列表滚动保持可见。只有未分组的条目列表保持展开，并用列表图标标识。条目搜索框为图标、输入区和清空按钮各留独立空间。
- 宿主增强下拉只对已确认的世界书选项添加分组与收藏。状态、识别策略和脚本命令各自保留原选项。适配的宿主世界书下拉随兼容配色切换，预设分组遵循独立开关。
- 全局下拉和全局组合的选书页进入具体分组时隐藏行内组名，混合分组的视图保留组名，已全局标记继续显示。
- 从条目分组和跨书搜索跳转时，仅滚动原生条目列表。新增条目与插件内定位共用内容列表滚动逻辑，长条目的标题对齐视口内的列表顶部。
- 在 460px 高的桌面与手机模拟视口中，从页面滚到 480px 处定位。抽屉和关闭按钮分别保持在 35px、48px，抽屉自身保持 0px，条目列表由 0px 滚到 336px。列表滚到边缘时页面位置稳定。
- 全局框沿用弹层的固定图标外观及本插件的收藏记录，进入时从收藏或全部顶部开始。增强按钮停用残留时恢复原生全局框，并能取消原已启用的世界书。
- 浏览器回归覆盖脚本停用后的关闭与取消启用、实际参考脚本的昼夜配色、预设开关、原生分页重挂与移动端导航接口模拟。实际宿主和真机联跑待验证。
- v2.35.4 单测 **103/103**，仓库浏览器用例 **28/28**，保留回归 **64/64**。其中一条仓库浏览器用例因无头浏览器启动时临时目录被占用而单独复跑通过。
- 世界书行在所有尺寸都显示「···」。宽屏按「全局、删除、···、收藏」排列，窄窗和手机从菜单进入删除。角色绑定、在编辑器中打开、条目分组、编辑名称与备注、移动分组统一收进菜单。
- 此次收纳已通过单测 **103/103**、仓库浏览器用例 **20/20** 和保留回归 **64/64**。保留套件已同步新的移动分组入口与宽窄屏断言。
- 扫描页对比摘要和明细统一显示卡上绑定、卡内嵌书、同名未绑定书或实际书名。
- 手机主面板右下角可拖动缩放，缩小后可拖标题栏，右上角可恢复全屏。当前运行期间记住手动调整的位置和尺寸。
- 原生全局下拉框支持分组筛选和搜索。有收藏时默认打开「收藏」，「全部」中也显示收藏分组。胶囊一行放得下时隐藏展开按钮。
- 主面板「全部」把已开启的全局世界书显示在角色世界书后面。编辑下拉重开时，按所选世界书恢复可见位置，切书同步更新「当前编辑」标记。

### 0.11 v2.35.3 验证
- 单测 **103/103**，仓库浏览器用例 **19/19**，原回归 **64/64**。扩展清单与样式缓存版本同步。实际酒馆和 iOS 真机待验收。

---

以下为 v2.35.0 已交付内容（保留备查）。

## 1. 当前目标与范围
- 分支：`dev`（跟踪 `origin/dev`，`main` 保持 `f61a20b` 不动），版本号与样式热刷版本号同步至 `2.35.1`。
- 完整保留 `v2.35.0` 新特性（全局世界书组合 `globalPresets`、`#wbo-wi-merged-btn` 快捷中心与回退、全题材通用 AI 整理提示词与 `aiOrganizePresets`、持久化 UI 偏好记忆等），并落地窗口缩放与防回弹、非阻塞浮动分组管理、面板容器级响应式按钮与 `★` 右对齐、窄窗展开世界书条目头部按钮收纳与防竖排挤压、条目正文优先与展开态拖拽、扫描覆盖两列分割表与零变动反馈、宽屏设置紧凑对齐及 iOS 软键盘保活等全部体验优化与缺陷修复。

## 2. 已完成与改动文件
- `manifest.json` & `index.js`：版本号与 `STYLE_ASSET_VERSION` 升至 `2.35.1`（确保更新后立即刷新浏览器旧 CSS 缓存）。
- `src/core.js`：
  - 新增 `bookOrders`（组内手动拖拽排序持久化）与 `reorderBookInGroup`（跨组移动自动清理原分组 `bookOrders` 残留键），同步接入 `normalizeSettings`、`classifyWorldbooks`、`migrateSettingsOnWorldRename`、`cleanupDeletedWorldSettings`、`pruneStaleWorldbookSettings`、`exportConfigData` 与 `importConfigData`。
  - 保留并完善 `globalPresets`、`aiOrganizePresets` 与通用 AI 提示词预设。
- `src/host.js` & `src/entry-accordion.js`：
  - 新增 `deleteWorldbookEntryDirect` 并在展开条目的底部栏补齐「删除条目」按钮（带二次确认与计数实时同步），补齐原生编辑器级的新增/编辑/启停/删除完整闭环；
  - 展开条目默认优先展示核心正文编辑区，将触发词、蓝绿灯/位置/深度等低频配置默认折叠进 `<details class="wbo-acc-meta-details">`（附一行状态摘要）；
  - 修复 `applyTallTextareaHeight` 与 `syncTallUi`：测量前先置 `height: auto` 再按 `380px..560px` 设定高度，并移除 `scrollIntoView`、锁定外层与编辑框 `scrollTop`，使点击「加高编辑区 / 恢复默认高度」页面保持原位零跳动；
  - 升级框内关键词查找：新增同步高亮底层 `.wbo-acc-ta-backdrop`，输入关键词即直接在编辑区内对命中词标框高亮（`.wbo-acc-hl-mark.is-current`）并自动滚到第 `1/N` 处（无需先点下一个，且不抢走查找输入框焦点）；将计数与「上一个 / 下一个」收入不可拆分的 `.wbo-acc-find-nav` 防止窄窗拆行；
  - 全库替换简陋字符 `↶`/`↷` 为统一清晰的标准圆弧撤回/重做矢量图标（`.wbo-undo-svg`）。
- `src/native-filter.js`：
  - 面板外全原生框 `☆ / ★` 收藏置顶全覆盖：为 `#gr-global-dropdown-container`（全局增强选择框）与 `.gr-container-enhanced`（编辑器增强选择框）的每一行 `.gr-option`（无论单分组或多分组、首次打开或二次重绘列表）注入右对齐 `.wbo-gr-pin-btn` 星标按钮并支持原地点击切换置顶不关窗，同时为 `#world_info`、`#world_editor_select` 与角色附加书 Select2 补齐 `ensureSelect2RowsHavePinBtn` 兜底与高对比度星标样式；置顶项在各下拉框顶部同步置顶；
  - 增强 `enhanceCustomDropdownPopover` 显式声明 `isGlobalPopover` 并标记 `dataset.wboPopoverRole`（`'global'` / `'editor'`），修复多分组自定义弹层（含全局 `★ 已置顶` 置顶与编辑区隔离）识别，即使在未分组或单分组下也可靠识别编辑器 `.gr-container-enhanced` 并绑定 `bindDrawerSafeBubbleGuard`；将 `displaySelector` 收敛至 `#WIMultiSelector .gr-select2-display` 并把 `#world_popup .gr-select2-display`、`#wbo-mobile-picker-overlay`、`.wbo-mp-backdrop`、`.wbo-mp-popover` 纳入拦截白名单；
  - 修复 iOS WKWebView 软键盘弹出秒关问题：`openMobileEditorPickerSheet`（`#wbo-mp-search`）与 `attachGroupedSelectControl`（`#wbo-pop-search`）改为基于 `visualViewport` 与焦点/宽度阈值的原地高度/位置夹紧，软键盘触发 `resize` / `scroll` 时绝不销毁或重建输入框，仅在失焦且真实转屏或宽度大幅变化时关闭，同时在 toggle 关闭时完整清理 `window`/`visualViewport`/`document`/观察器监听；
  - 新增 `isPointInsideElementRect` / `consumeRecentDismissedTap` 修复触控场景下 `.wbo-mp-backdrop` `pointerdown` 关闭浮层后紧随的合成 `click` 穿透 `#wbo-mobile-editor-trigger` 或 `.wbo-popup-select-trigger` 立即重开的闪跳问题；
  - 与 `closeAllOpenWorldDropdowns` 联动，打开全局世界书控件或弹窗快捷入口时自动收起已展开的编辑区/分组下拉浮层；所有 `body` 挂载弹层保持冒泡阶段 `bindDrawerSafeBubbleGuard`。
- `src/panel.js`：
  - 移除「缩小尺寸 / 小窗对照」按钮及相关状态，保留四边 + 四角共 8 条无文字角标的隐藏拖拽缩放热区；桌面端支持纵向拉伸至 `100dvh`，拖拽底边/右边/右下角缩放时锁定 `top`/`left` 锚点不向顶部/中央回弹；
  - 将「管理分组」改造为不锁死底层列表的非阻塞浮动面板，支持边整理分组边滚动、点开底层主面板条目内容；
  - 世界书行移除标题中冗长括号后缀，改以旁侧简洁 `本地同名` 红标提示；展开世界书行后仍可在标题/握把区正常发起同组拖拽排序与拖入顶部分组胶囊；
  - 扫描覆盖区域重构为左「角色名」、右「世界书」的两列分割表（去掉每行重复「角色卡绑定」标注）；点击「重新扫描角色卡」在零新增变动时亦返回时间戳状态栏、按钮即时态与 Toast 提示；
  - 统一所有文本/搜索 `<input>` 与 `<textarea>` 的 `spellcheck="false"`，移动端（`<= 680px` 或粗指针）保持禁用自动 `.focus()`。
- `style.css`：
  - 修复窄窗下展开世界书条目面板（`.wbo-book-preview`）布局错乱：为 `.wbo-acc-summary` 补齐 `white-space: nowrap` 杜绝 `共 N 条（启用 M 条）` 被挤压成单字竖排柱状撑高空白；在 `@container plugin-win (max-width: 600px)` 与 `@media (max-width: 680px)` 下隐藏 `.wbo-book-preview .wbo-preview-head-actions`（相关 `条目分组 / 在编辑器中打开 / 删除世界书` 统一收进世界书行右侧 `···` 菜单，宽屏下世界书行亦同步提供 `条目分组` 图标按钮）；同时优化 `<= 440px` 窄窗下顶部 4 枚二字工具按钮单行排布、条目搜索框与「新建条目」同行紧凑对齐及拖拽提示单行省略；
  - 修复 `.wbo-book-actions .wbo-book-more-btn` 与 `.wbo-icon-btn` 优先级冲突：桌面宽面板（`> 600px` 容器且 `> 680px` 视口）下彻底隐藏 `···`、平铺操作按钮并将 `★` 右对齐在行尾；窄容器（`@container plugin-win (max-width: 600px)`）及移动端（`@media (max-width: 680px)`）下隐藏 `.wbo-book-action-secondary` 并显示 `[全局]` + `★` + `···`；
  - 为 `.wbo-vis-popover`（及 `.wbo-mp-popover`）补齐 `min-width: 0 !important;` 覆盖 `.wbo-modal` 的 `340px` 最小宽度，确保窄屏与移动端 `···` 菜单及可见性弹层严格留在视口内不右溢；
  - 在 `@media (max-width: 680px), (pointer: coarse)` 下将 `.wbo-mp-popover` 与 `.wbo-modal` 内文本/搜索输入框字号提升至 `16px !important`（`.wbo-mp-popover .wbo-search-input` 高度 `34px`），避免 iOS WebKit 自动放大与视口抖动；
  - 拉开分组（L1）> 世界书（L2）> 条目（L3）三层视觉层级；补全 `.wbo-cov-chip-group` 与 `.wbo-cov-targets .wbo-jump-link.is-world` 长世界书名自动换行防溢出；宽屏设置页「明暗模式」紧凑贴近标题；零 `backdrop-filter` / `blur()`。
- `tests/core.test.mjs`：通过全部 `37/37` 单测与 DOM 回归测试（含 `bookOrders` 跨组清理、iOS 软键盘 `resize`/`visualViewport` 回归、`.gr-container-enhanced` 分组隔离与 `isGlobalPopover`、触控 toggle-close 监听清理、`isPointInsideElementRect`/`consumeRecentDismissedTap` 防误重开及静态 CSS/安全护栏），另经无头 Edge CDP 多视口校验（`1440×900`、`480×720`、`390×844` 触控）`20/20` 项全部通过。

## 3. 绝对不能碰的红线 / 已确认偏好
- 仅在 `dev` 分支迭代交付，严禁修改或推送 `main`（`f61a20b`）；严禁触碰相邻扩展、`F:\SillyTavern`、`F:\TauriTavern`、`OpenAI Settings` 或 `F:\SillyTavern\data`。
- 源码、CSS、注释、`README.md` 与 `NEXT.md` 中严禁出现任何第三方插件或作者名称。
- 禁用 `backdrop-filter` / `blur()`；文本/搜索 `<input>` 与 `<textarea>` 强制 `spellcheck="false"`；移动端禁止自动 `.focus()`；所有 `body` 挂载浮层绑定冒泡防穿透守卫。

## 4. 已知坑与未解决阻塞 / 真机待核验要点
- 已知环境限制：无头测试采用独立隔离 DOM 模拟宿主 `#WorldInfo` / Select2 与 `/api/*` 接口；真实 SillyTavern / TauriTavern 运行时的原生 Select2 v4 事件与 iOS/Android 触控拖放需在真机复核。
- 真机待核验要点：
  1. 桌面端拖拽主面板底边/右边/右下角拉伸至贴近视口全高（`100dvh`）时，确认窗口不向上回弹、右下角无文字角标；
  2. 宽屏按 `[全局]` + `[删除]` + `···` + `★` 排列，拉窄至 `<= 600px` 或切换移动端时从 `···` 进入删除；
  3. 展开长条目点击「加高编辑区」观察高度显著提升且可复原，展开态仍可拖拽排序及拖入分组；
  4. 打开「管理分组」后直接滚动、展开底层面板条目；在编辑区打开下拉后点击全局世界书入口确认旧下拉立即收起；
  5. 扫描弹窗查看两列分割表长名称换行与无变动重扫即时提示；
  6. iOS TauriTavern 真机点击世界书编辑下拉搜索框「搜索世界书...」弹出输入法时浮层保持展开不秒关、不缩放抖动；窄屏与手机端点击 `···` 弹出的 `.wbo-book-more-popover` 菜单完整留在视口内不右溢。

## 5. 下一步最小动作
- `v2.35.0` 与全部 R1–R6 体验精修、缺陷修复已提交并推送至 `origin/dev`，可直接交由用户在真实 SillyTavern 与 iOS TauriTavern 环境按 `§4` 要点实机验证；确认无误后再由用户决定合入 `main`。
