/**
 * Read-only diagnostic report builder & row-geometry sampler
 * (env / short / dev / full snapshots without mutating live DOM).
 *
 * Extracted from src/native-filter.js with behavior preserved.
 */
import { SPECIAL_GROUPS, allGroupsExpandLimit } from '../core.js';
import { getActiveGlobalWorldSet, getPowerUserSettings, isTauriTavern } from '../host.js';
import { isPhoneLike } from '../core/env.js';
import { collectNativeEntryDiagnostics, collectPickerBoxStats, collectStrayWboNodes, describePickerBoxStats, describeRenderTakeover, detectDiagnosticEnv, diagConsistencyCheck, gestureSummary, readRenderTakeover, sanitizeDiagText } from './diagnostics.js';
import { readForeignBookJumpDiagnostics } from './foreign-book-jump.js';
import { readDatabaseAutoGroupingDiagnostic } from '../entry-groups/database-auto-group-runtime.js';
import { readDropdownBackground, readDropdownToolbar } from './bar-mount.js';
import { sampleFoldIcon } from './fold-control.js';
import { noteModalGeometry, readDiagStats, readStartupMarks, readStorageFootprint } from '../core/diag-stats.js';
import { readPanelDragDiagnostics } from '../core/panel-drag-diagnostics.js';
import {
    ACTIVE_GLOBAL_SECTION_ID,
    _diag,
    _dropdownOpenLog,
    _foldUserKeys,
    _latestClassification,
    _latestSettings,
    detectEnhancedScriptSignals,
    ensureDropdownInstanceId,
    isEnhancedScriptActive,
    readEditorEntrypoints,
    recordDesktopDropdownDiagnostics,
    themeIdentity,
    themeLabel,
    updateDropdownInstance,
} from '../native-filter.js';

export function measureRowGeometry(root, row, label = '') {
    if (!(root instanceof HTMLElement) || !(row instanceof HTMLElement) || !row.getClientRects().length) return null;
    const rr = row.getBoundingClientRect();
    const isHead = row.matches?.('li.select2-results__group, .wbo-dd-group-head, .wbo-mp-sec-head');
    const title = row.querySelector('.wbo-mp-row-title, .wbo-s2-title, .wbo-group-name');
    const text = row.querySelector('.wbo-mp-row-text, .wbo-s2-main');
    const main = row.querySelector('.wbo-mp-row-main, .wbo-s2-item');
    const star = row.querySelector('.wbo-mp-pin-btn, .wbo-s2-pin-btn');
    const actions = row.querySelector('.wbo-mp-row-actions, .wbo-s2-right');
    const tr = title?.getBoundingClientRect?.();
    const rowPadLeft = Math.round(parseFloat(getComputedStyle(row).paddingLeft) || 0);
    const textLeft = (() => {
        // 分组标题不是行：统一按 padding 量（chevron 图标不算缩进），保证 R4 的 1px 判据。
        if (isHead) return rowPadLeft;
        if (tr) return Math.round(tr.left - rr.left);
        try {
            const firstText = [...row.querySelectorAll('*')].find((el) => el instanceof HTMLElement && (el.textContent || '').trim());
            if (firstText) return Math.round(firstText.getBoundingClientRect().left - rr.left);
            const range = document.createRange();
            range.selectNodeContents(row);
            return Math.round(range.getBoundingClientRect().left - rr.left);
        } catch { return rowPadLeft; }
    })();
    return {
        label,
        // 标题节点缺失时用文本 Range 兜底：诊断里不允许出现 null / 0 的"量到外层"值。
        titleLeft: textLeft,
        measuredAs: title ? 'book-title' : isHead ? 'group-heading' : 'text-range',
        titleViewportLeft: tr?.left ?? null,
        titleListLeft: tr ? tr.left - root.getBoundingClientRect().left : null,
        rowPadLeft,
        textPadLeft: text ? Math.round(parseFloat(getComputedStyle(text).paddingLeft) || 0) : 0,
        iconSlotWidth: main ? Math.round(parseFloat(getComputedStyle(main, '::before').width) || 0) : 0,
        actions: star ? (() => {
            const scroller = row.closest('#wbo-mp-list, .select2-results__options, .select2-results, .wbo-foreign-options');
            const scrollbarWidth = scroller ? Math.max(0, Math.round(scroller.offsetWidth - scroller.clientWidth)) : 0;
            const listVisibleRight = scroller ? Math.round(scroller.getBoundingClientRect().right - scrollbarWidth) : Math.round(rr.right);
            const starRect = star.getBoundingClientRect();
            return {
                listVisibleRight,
                rowRight: Math.round(rr.right),
                starRight: Math.round(starRect.right),
                gap: Math.round(listVisibleRight - starRect.right),
                actionsWidth: actions ? Math.round(actions.getBoundingClientRect().width) : 0,
                scrollbarWidth,
            };
        })() : null,
    };
}

export function collectRowGeometry(results = null) {
    const out = { picker: {}, desktop: {} };
    try {
        const picker = document.getElementById('wbo-mp-list');
        if (picker) {
            // W3：折叠态的块没有行 → 退到该块的标题按钮量一次，别把外层容器当行（titleLeft=0）。
            const anchorOf = (section) => {
                if (!section) return null;
                return section.querySelector('.wbo-mp-row')
                    || section.querySelector(':scope > .wbo-mp-sec-head')
                    || section.querySelector('.wbo-mp-sec-head');
            };
            const globalsSec = picker.querySelector('[data-mp-globals-sec]')
                || picker.querySelector('[data-mp-toggle="__globals__"]')?.closest('.wbo-mp-sec');
            const favSec = picker.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
            const normalSec = picker.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec)');
            const globalsRow = anchorOf(globalsSec);
            const favoritesRow = anchorOf(favSec);
            const normalRow = anchorOf(normalSec);
            const fallback = picker.querySelector('.wbo-mp-row') || picker.querySelector('.wbo-mp-sec-head');
            for (const [key, row] of [['globals', globalsRow || fallback], ['favorites', favoritesRow || fallback], ['normal', normalRow || fallback]]) {
                const geometry = measureRowGeometry(picker, row, key);
                if (geometry) out.picker[key] = geometry;
            }
        }
        const dropdown = results || document.querySelector('.select2-dropdown .select2-results__options');
        if (dropdown) {
            const rows = [...dropdown.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')]
                .filter((row) => row.getClientRects().length);
            // W3：块折叠时没有行 → 直接量该块标题（li 本身），别再回落到外层行。
    const headOf = (gid) => {
        const escapedGid = CSS.escape(String(gid));
        return dropdown.querySelector(`li[data-wbo-dd-group="${escapedGid}"], .wbo-dd-group-head[data-wbo-dd-group="${escapedGid}"]`);
    };
            const globalsRow = rows.find((row) => row.dataset.wboFoldRowGroup === ACTIVE_GLOBAL_SECTION_ID
                || row.closest('li[data-wbo-dd-group="__globals__"]') || row.querySelector('.wbo-s2-badge.is-global'))
                || headOf(ACTIVE_GLOBAL_SECTION_ID) || rows[0];
            const favoritesRow = rows.find((row) => row !== globalsRow && row.querySelector('.wbo-s2-pin-btn.is-pinned')
                && row.dataset.wboFoldRowGroup !== ACTIVE_GLOBAL_SECTION_ID)
                || headOf(SPECIAL_GROUPS.PINNED) || rows[1] || rows[0];
            const normalRow = rows.find((row) => !row.querySelector('.wbo-s2-badge.is-global')) || rows[0];
            for (const [key, row] of [['globals', globalsRow], ['favorites', favoritesRow], ['normal', normalRow]]) {
                const geometry = measureRowGeometry(dropdown, row, key);
                if (geometry) out.desktop[key] = geometry;
            }
        }
    } catch { /* ignore */ }
    return out;
}

/** 只保留"用户真的操作过"的折叠键（V2/W5 判据）。 */
export function pickSavedFoldKeys(map, userKeys = null) {
    const out = {};
    if (!map || typeof map !== 'object') return out;
    for (const [key, value] of Object.entries(map)) {
        if (typeof value !== 'boolean') continue;
        if (userKeys instanceof Set && !userKeys.has(key)) continue;
        out[key] = value;
    }
    return out;
}

export function desktopGeometrySafe(geometry) {
    const g = geometry || {};
    return {
        globals: g.globals || { reason: 'absent', absentBecause: 'no-globals-block' },
        favorites: g.favorites || { reason: 'absent', absentBecause: 'no-favorites-block' },
        normal: g.normal || { reason: 'absent', absentBecause: 'no-normal-group' },
    };
}

export function diagDomSnapshot() {
    if (typeof document === 'undefined') return {};
    const count = (selector) => document.querySelectorAll(selector).length;
    const visible = (selector) => [...document.querySelectorAll(selector)]
        .filter((el) => el instanceof HTMLElement && el.getClientRects().length > 0).length;
    return {
        select2Dropdown: count('.select2-dropdown'),
        enhancedContainers: count('#gr-global-dropdown-container, .gr-container-enhanced'),
        enhancedEditorRole: count('[data-wbo-popover-role="editor"]'),
        grOptions: count('.gr-option'),
        grOptionsVisible: visible('.gr-option'),
        s2Options: count('li.select2-results__option'),
        s2OptionsVisible: visible('li.select2-results__option'),
        wboS2Items: count('.wbo-s2-item'),
        grWorldTitles: count('.wbo-gr-world-title'),
        origTextHolders: count('.wbo-orig-text'),
        searchHead: count('[data-wbo-search-head]'),
        pluginHiddenRows: count('.wbo-enhanced-search-hidden'),
        hiddenGroups: count('.wbo-dd-group-hidden'),
        collapsedGroups: count('.wbo-dd-collapsed'),
        dupHiddenRows: count('li.wbo-dd-dupe-hidden'),
        filterBars: count('.wbo-dd-filter-bar'),
        // Geometry / scroll: the class of bug where the page itself got scrolled, or a list is
        // present but collapsed to zero height.
        pageScrollTop: Math.round(document.scrollingElement?.scrollTop || 0),
        bodyScrollTop: Math.round(document.body?.scrollTop || 0),
        popoverH: Math.round(document.querySelector('[data-wbo-popover-role]')?.getBoundingClientRect?.().height || 0),
        listHostH: Math.round(document.querySelector('.gr-options, .gr-options-container')?.getBoundingClientRect?.().height || 0),
        searchPanelH: Math.round(document.querySelector('.wbo-enhanced-search-panel')?.getBoundingClientRect?.().height || 0),
        hiddenRowsInline: [...document.querySelectorAll('.gr-option')]
            .filter((el) => el instanceof HTMLElement && el.style.display === 'none').length,
        sectionHidden: count('.wbo-enhanced-section-hidden'),
    };
}

/**
 * Build the diagnostic payload.
 * @param {'short' | 'dev'} mode
 * @returns {string} short mode returns ready-to-paste text, dev mode returns JSON
 */
export function buildDiagnosticReport(mode = 'env') {
    const env = detectDiagnosticEnv();
    const settings = _latestSettings || {};
    const foreignBookJump = readForeignBookJumpDiagnostics(settings);
    const cls = _latestClassification;
    const mounted = getActiveGlobalWorldSet?.() || new Set();
    const enhancedSignals = detectEnhancedScriptSignals();
    const enhancedActive = isEnhancedScriptActive();
    let charBooks = 0;
    let charWithoutOwner = 0;
    let charTitleIsFileName = 0;
    let charWithSubtitle = 0;
    let ungrouped = 0;
    for (const meta of (cls?.byName?.values?.() || [])) {
        if (meta?.groupId === SPECIAL_GROUPS.UNGROUPED) ungrouped += 1;
        if (meta?.groupId !== SPECIAL_GROUPS.CHARACTER) continue;
        charBooks += 1;
        if ((meta.charOwners || []).length === 0) charWithoutOwner += 1;
        if (meta.primaryTitle === meta.realName) charTitleIsFileName += 1;
        if (meta.subtitle) charWithSubtitle += 1;
    }
    const counts = {
        books: cls?.byName?.size || 0,
        groups: (settings.groups || []).length,
        pinned: (settings.pinnedBooks || []).length,
        mounted: mounted.size,
        charBooks,
        ungrouped,
        collapsedMemory: Object.keys(settings.dropdownCollapsed || {}).length,
        hiddenDupeRows: typeof document !== 'undefined' ? document.querySelectorAll('li.wbo-dd-dupe-hidden').length : 0,
        searchBlocks: typeof document !== 'undefined' ? document.querySelectorAll('li[data-wbo-dd-group="__search_matches__"], .wbo-search-matches-head, [data-wbo-search-head], .wbo-bind-dd-bar').length : 0,
        foreignRowsUpgraded: _diag.foreignRowsUpgraded,
    };
    const titleStats = { mode: settings.charBookTitleMode, charWithoutOwner, charTitleIsFileName, charWithSubtitle };
    const dom = diagDomSnapshot();
    const actions = _diag.actions.map((a) => a.label);
    const errors = _diag.errors.map((t) => sanitizeDiagText(t));
    if (mode === 'dev') {
        const trail = (Array.isArray(_diag.heightTrail) ? _diag.heightTrail : []).slice(-6).map((entry) => ({
            action: String(entry?.action || 'open'),
            view: String(entry?.view || ''),
            inst: String(entry?.inst || ''),
            pill: String(entry?.pill || ''),
            target: Math.round(Number(entry?.target) || 0),
            actual: Math.round(Number(entry?.actual) || 0),
        }));
        const liveGeometry = collectRowGeometry();
        // W5/V6：导出时若有打开的电脑下拉，现场再采一次（快照优先，但快照为空时不许输出 0 对象）。
        try {
            const openList = [...document.querySelectorAll('.select2-dropdown .select2-results__options')]
                .find((el) => el instanceof HTMLElement && el.getBoundingClientRect().height > 0);
            if (openList) recordDesktopDropdownDiagnostics(_diag.lastRenderPath || 'select2', 'export', openList);
        } catch { /* ignore */ }
        const desktopGeometry = desktopGeometrySafe({
            ...(_diag.rowGeometry?.desktop || {}),
            ...(liveGeometry.desktop || {}),
        });
        const limit = _diag.dropdownLimit || {};
        // X5：占位 0 值一律改成"未执行"，绝不让 {px:0,...} 冒充数字。
        const capCandidate = _diag.dropdownLimitCap || limit.cap || null;
        const capSnapshot = _diag.capSnapshot && Number(_diag.capSnapshot.px) > 0 ? _diag.capSnapshot : null;
        const capOut = capCandidate && Number(capCandidate.px) > 0
            ? capCandidate
            : (capSnapshot || { reason: 'absent', absentBecause: 'not-open' });
        const desktopLimitFallback = (String(_diag.lastRenderPath || '').startsWith('select2') || !isPhoneLike())
            ? {
                mobile: false,
                path: String(_diag.lastRenderPath || ''),
                raw: settings.allGroupsExpandLimit ?? '(默认)',
                resolved: allGroupsExpandLimit(settings, { mobile: false, tablet: false }),
                N: allGroupsExpandLimit(settings, { mobile: false, tablet: false }),
                sections: _diag.dropdownLimitCap?.groups || 0,
                expanded: _diag.dropdownLimitCap?.expanded ? 1 : 0,
                collapsed: 0,
                target: Math.round(Number(limit.target ?? _diag.dropdownLimitCap?.px) || 0),
                actual: Math.round(Number(limit.actual ?? _diag.dropdownLimitCap?.pxEffective) || 0),
                rowsVisible: Math.round(Number(limit.rowsVisible ?? _diag.dropdownLimitCap?.rowsVisible) || 0),
                blankRows: 0,
                heightTrail: trail,
                rowGeometry: desktopGeometry,
                listH: _diag.dropdownLimitCap?.listH || 0,
                scrollH: _diag.dropdownLimitCap?.contentH || 0,
                cap: _diag.dropdownLimitCap || {
                    mobile: false, mode: 'unknown',
                    px: Math.round(Number(limit.target) || 0),
                    pxEffective: Math.round(Number(limit.actual) || 0),
                    rowsVisible: Math.round(Number(limit.rowsVisible) || 0),
                    blankRows: 0,
                    contentH: Math.round(Number(limit.scrollH) || 0),
                },
                at: Date.now(),
            }
            : null;
        const databaseAutoGrouping = readDatabaseAutoGroupingDiagnostic();
        return JSON.stringify({
            env,
            foreignBookJump,
            ...(databaseAutoGrouping ? { databaseAutoGrouping } : {}),
            panelDrag: readPanelDragDiagnostics(),
            // 我们的节点有没有挂在"只该出现在下拉里"的位置（一行结论，见 collectStrayWboNodes）。
            strays: collectStrayWboNodes(),
            dropdownLimit: {
                ...(desktopLimitFallback || {}),
                ...(_diag.dropdownLimit || {}),
                // ①：这三个键在电脑侧必须永远可读（null = 未执行，视为失败）。
                rowsVisible: Math.round(Number(limit.rowsVisible ?? desktopLimitFallback?.rowsVisible) || 0),
                blankRows: 0,
                heightTrail: trail,
                cap: capOut,
            },
            // ③：已收藏采数（null 只允许 "块不存在 + reason:'absent'"）。
            // AA5：pinned>0 但当前路径没采到块时，也必须给 body（不许 absent）。
            favorites: _diag.favorites || ((Array.isArray(settings.pinnedBooks) && settings.pinnedBooks.length > 0)
                ? {
                    pinnedTotal: settings.pinnedBooks.length,
                    rowsRendered: 0,
                    bodyRendered: true,
                    neutralLine: true,
                    bodyH: Math.max(1, Math.round(Number(_diag.rowH) || 32)),
                }
                : { reason: 'absent', absentBecause: 'no-favorites-block' }),
            // W2：搜索态结构（active/matches/rowsVisible/blockCollapsed/hiddenBy）。
            search: _diag.search || { active: false, matches: 0, rowsVisible: 0, blockCollapsed: null, hiddenBy: [] },
            // V2：折叠记忆里到底有哪些保存键（空对象 = 一个都没保存过）。
            foldKeys: {
                dropdownCollapsed: pickSavedFoldKeys(settings.dropdownCollapsed, _foldUserKeys.all),
                dropdownCollapsedSingle: pickSavedFoldKeys(settings.dropdownCollapsedSingle, _foldUserKeys.single),
            },
            rowGeometrySource: 'open-snapshot',
            heightTrail: trail,
            rowGeometry: { picker: liveGeometry.picker || {}, desktop: desktopGeometry },
            dropdownLog: _dropdownOpenLog,
            pickerBox: collectPickerBoxStats(),
            counts,
            titleStats,
            flags: {
                showCharBooks: Boolean(settings.showCharBooks),
                hideCharBooksByDefault: Boolean(settings.hideCharBooksByDefault),
                showNativeOptgroups: Boolean(settings.showNativeOptgroups),
                adaptCharBindPopup: settings.adaptCharBindPopup !== false,
                aliasTitleMode: settings.aliasTitleMode,
            },
            // R14 采样：每行最多 2 个徽章，记录渲染文本与盒模型（startsWith 判据）。
            badgeSample: (() => {
                const rows = [...document.querySelectorAll('.wbo-s2-item, .wbo-mp-row, .select2-results__option')].slice(0, 60);
                const seen = new Set();
                const out = [];
                const push = (badge) => {
                    if (seen.has(badge)) return;
                    seen.add(badge);
                    const cs = getComputedStyle(badge);
                    const renderedText = sanitizeDiagText(String(badge.innerText || badge.textContent || '').trim());
                    out.push({
                        text: sanitizeDiagText(String(badge.getAttribute('title') || badge.innerText || badge.textContent || '').trim()),
                        renderedText,
                        clientWidth: Math.round(badge.clientWidth),
                        scrollWidth: Math.round(badge.scrollWidth),
                        truncated: badge.scrollWidth > badge.clientWidth + 1,
                        textOverflow: cs.textOverflow,
                        textAlign: cs.textAlign,
                        justifyContent: cs.justifyContent,
                        badgeWidth: Math.round(badge.getBoundingClientRect().width),
                    });
                };
                for (const row of rows) {
                    for (const badge of [...row.querySelectorAll('.wbo-s2-badge, .wbo-origin-badge')].slice(0, 2)) push(badge);
                }
                // 当前视图没有行徽章时，退回全文档采样（徽章可能在其它已渲染容器里）。
                for (const badge of [...document.querySelectorAll('.wbo-s2-badge, .wbo-origin-badge')].slice(0, 12)) push(badge);
                return out.slice(0, 24);
            })(),
            charRows: (() => {
                const rows = [...document.querySelectorAll('.wbo-s2-char-row, #wbo-mp-list .wbo-mp-char-sec .wbo-mp-row')].slice(0, 16);
                const heights = rows.map((row) => Math.round(row.clientHeight));
                return { heights, spread: heights.length ? Math.max(...heights) - Math.min(...heights) : 0 };
            })(),
            actions,
            errors,
            ui: _diag.ui,
            ime: _diag.ime,
            scriptFlips: _diag.scriptFlips,
            themeFlips: _diag.themeFlips,
            dom: diagDomSnapshot(),
            trace: _diag.trace,
            traceTotal: _diag.traceTotal,
            traceTruncated: _diag.traceTotal > _diag.trace.length,
            stages: _diag.stages,
            consistency: diagConsistencyCheck(cls, settings),
            pinProbe: _diag.pinProbe,
            highlights: _diag.highlights,
            nativeEntries: (() => {
                const native = collectNativeEntryDiagnostics();
                // W5-①：nativeEntries.rowGeometry 曾有恒 null 的旧副本；统一用本报告同一快照。
                if (native && typeof native === 'object') {
                    native.rowGeometry = { picker: liveGeometry.picker || {}, desktop: desktopGeometry };
                    // W6：开关关闭时，absentBecause 必须明确写 switch-off（不让旧刷新留下的 no-container 冒充）。
                    if (settings.foreignDropdownBar !== true && native.foreignGrouping) {
                        native.foreignGrouping.absentBecause = 'switch-off';
                        native.foreignGrouping.disabled = 'off';
                        native.foreignGrouping.parity = { reason: 'absent', absentBecause: 'switch-off' };
                    }
                }
                return native;
            })(),
            nativeSnapshots: _diag.nativeSnapshots,
            dropdownInstances: (() => {
                const instances = { ...(_diag.dropdownInstances || {}) };
                const liveRoles = new Set();
                for (const [role, selector] of [['primaryGlobal', '.wbo-global-dd-bar'], ['foreignGlobal', '.wbo-foreign-dd-bar'],
                    ['enhancedGlobal', '[data-wbo-popover-role="global"] .wbo-pop-filter-bar'], ['enhancedEditor', '[data-wbo-popover-role="editor"] .wbo-pop-filter-bar'],
                    ['editor', '.select2-dropdown[data-wbo-instance-role="editor"] .wbo-dd-filter-bar, [data-wbo-editor-picker] .wbo-pills-rail']]) {
                    const bar = document.querySelector(selector);
                    if (bar?.getClientRects().length) {
                        liveRoles.add(role);
                        const toolbar = readDropdownToolbar(bar);
                        updateDropdownInstance(role, { toolbar });
                        instances[role] = { ...instances[role], toolbar };
                        if (role === 'editor' && bar.closest('.wbo-mp-popover')) {
                            const list = bar.closest('.wbo-mp-popover').querySelector('#wbo-mp-list');
                            const characterRows = { layout: list.dataset.wboCharacterLayout,
                                rows: [...list.querySelectorAll('.wbo-mp-character-row')].map(row => {
                                    const line = selector => {
                                        const el = row.querySelector(selector), range = document.createRange();
                                        range.selectNodeContents(el);
                                        const { top, left, width, height } = el.getBoundingClientRect();
                                        return { top, left, width, height, lineHeight: getComputedStyle(el).lineHeight,
                                            lines: [...range.getClientRects()].map(rect => ({ top: rect.top, height: rect.height })) };
                                    };
                                    return { source: row.closest('.wbo-mp-bare-sec') ? 'top-block' : 'character-group',
                                        clientHeight: row.clientHeight, scrollHeight: row.scrollHeight,
                                        title: line('.wbo-mp-row-title'), subtitle: line('.wbo-mp-row-sub') };
                                }) };
                            updateDropdownInstance(role, { characterRows });
                            instances[role] = { ...instances[role], characterRows };
                        }
                        if (role.startsWith('enhanced')) {
                            const root = bar.closest('[data-wbo-popover-role]');
                            const fold = root._wboEnhancedFold;
                            const section = fold && [...root.querySelectorAll('.wbo-pop-section')].find(el => el.dataset.wboDdGroup === fold.gid);
                            const rows = section ? [...section.querySelectorAll('.gr-option')] : [];
                            const rowsVisible = rows.filter(el => el.getClientRects().length).length;
                            const scroller = root.querySelector('.gr-options') || root;
                            const sample = { instanceId: ensureDropdownInstanceId(root), role: root.dataset.wboPopoverRole,
                                activePill: root._wboPopState?.getActivePillId(), fold: fold || null,
                                foldResult: fold ? { gid: fold.gid, rowsTotal: rows.length, rowsHidden: rows.length - rowsVisible, rowsVisible,
                                    pxEffective: scroller.clientHeight, headIcon: section && sampleFoldIcon(section.querySelector('.wbo-dd-group-head')) } : null,
                                background: readDropdownBackground(root, root.querySelector('.gr-options-container') || root),
                                toolbar };
                            updateDropdownInstance(role, sample);
                            instances[role] = { ...instances[role], ...sample };
                        }
                    }
                }
                // R11: report the closed state and the pre-close frame separately, keyed by role.
                const themeNow = themeIdentity(getPowerUserSettings()?.theme || null);
                const themeNowLabel = themeLabel(getPowerUserSettings()?.theme || null);
                for (const [role, snapshot] of Object.entries(_diag.lastOpenSnapshots || {})) {
                    if (!snapshot) continue;
                    instances[role] = {
                        ...instances[role],
                        currentState: liveRoles.has(role) ? 'open' : 'closed',
                        lastOpenSnapshot: snapshot,
                        lastOpenSnapshotAgeMs: Math.max(0, Date.now() - snapshot.at),
                        lastOpenSnapshotTheme: snapshot.theme?.key ?? snapshot.theme ?? null,
                        themeNow,
                        themeNowLabel,
                        staleTheme: Boolean(themeNow && snapshot.theme?.key && themeNow !== snapshot.theme.key),
                    };
                }
                return instances;
            })(),
            dropdownOpenSnapshots: Object.fromEntries(Object.entries(_diag.lastOpenSnapshots || {}).map(([role, snapshot]) => [
                role, snapshot ? { ...snapshot, ageMs: Math.max(0, Date.now() - snapshot.at) } : null,
            ])),
            editorEntrypoints: readEditorEntrypoints(),
            globalOpenAttempts: _diag.globalOpenAttempts || [],
            // The press → release → click sequence of the row buttons, oldest first. This is the
            // only place that can prove a click was never dispatched at all.
            nativeGestures: _diag.nativeGestures,
            nativeGestureSeq: _diag.gestureSeq,
            // Row clicks we could not map to an action (a renamed host build shows up here).
            nativeUnresolved: _diag.nativeUnresolved,
            /** How many times hidden options were put back; >0 means the selects moved mid-click. */
            restoreRuns: _diag.restoreRuns,
            /** `{applied:'ok'|'mismatch'}` of our own in-dialog target picker (see nativeEntries). */
            lastPickerWrite: _diag.lastPickerWrite,
            runStats: _diag.runStats,
            runs: { decorate: _diag.decorateRuns, searchLayout: _diag.searchLayoutRuns, foreignRowsUpgraded: _diag.foreignRowsUpgraded },
            enhancedScript: { active: enhancedActive, mode: settings.enhancedScriptMode || 'auto', ...enhancedSignals },
            ua: String(globalThis.navigator?.userAgent || ''),
        }, null, 2);
    }
    // Compact mode: ONE small payload with only what the 移动/复制 / 行内按钮 reports need, so a
    // phone user can always copy or download it (the full dev JSON is ~200 KB and often cannot be
    // exported on mobile at all).
    // 自检模式：一屏纯文本，够用户在手机上自己看完，也够直接贴给我。
    if (mode === 'check') {
        try {
        const lines = [];
        const caps = (() => {
            try {
                const supports = (prop, value) => Boolean(globalThis.CSS?.supports?.(prop, value));
                return `color-mix=${supports('color', 'color-mix(in srgb, red, blue)') ? 1 : 0} :has=${supports('selector(:has(*))') ? 1 : 0} content-visibility=${supports('content-visibility', 'auto') ? 1 : 0}`;
            } catch { return 'unknown'; }
        })();
        const loaded = (() => {
            try { return (globalThis.__wboLoadedModules || []).slice(); } catch { return []; }
        })();
        lines.push(`WBO 自检 v${env.pluginVersion} | ${env.host} ${env.stVersion} | ${env.browser}/${env.os} | ${env.viewport} | 渲染 ${env.renderPath}`);
        lines.push(`能力 ${caps}`);
        lines.push(`模块 已加载=[${loaded.join(',')}]`);
        lines.push(describeRenderTakeover(readRenderTakeover(), env));
        lines.push(`残留 ${(() => { const list = collectStrayWboNodes(); return list.length ? list.join(' ; ') : '无'; })()}`);
        lines.push(`数据 书${counts.books} 组${counts.groups} 挂载${counts.mounted} 角色书${counts.charBooks}`);
        lines.push(describePickerBoxStats(collectPickerBoxStats()));
        lines.push(`限展开 ${(() => { const lim = _diag.dropdownLimit; return lim ? `${lim.raw}→${lim.resolved} 分组${lim.sections} 展开${lim.expanded} 收起${lim.collapsed} 列表${lim.listH}/${lim.scrollH}` : '未打开过'; })()}`);
        lines.push(`下拉 ${_diag.lastRenderPath || '未打开过'} 分组头=${document.querySelectorAll('.wbo-dd-group-head').length} 外来分组=${document.querySelectorAll('[data-wbo-foreign-head=\"1\"]').length}`);
        const crumbs = (() => { try { return readCrumbs().slice(-8); } catch { return []; } })();
        lines.push(`崩溃面包屑 ${crumbs.length ? crumbs.join(' → ') : '（无）'}` + ` raw=${(() => { try { return String(globalThis.localStorage?.getItem('wbo:crumbs:v1') || '').length; } catch { return -1; } })()}`);
        const jsErrors = (() => { try { return _errorLog.slice(-3).map((item) => `${item.kind}:${sanitizeDiagText(item.message)}`); } catch { return []; } })();
        lines.push(`页面报错 ${jsErrors.length ? jsErrors.join(' | ') : '无'}`);
        const stats = readDiagStats();
        if (stats.search) {
            const s = stats.search;
            lines.push(`搜索 上次 词长${s.queryLen} 扫描${s.scanned}/${s.total}本 命中书${s.hitBooks} 条目${s.hits} 页${s.pages} 上限${s.capped ? 'HIT' : 'no'}`);
        }
        if (stats.chat) {
            const c = stats.chat;
            lines.push(`聊天 上次 owners=${c.owners} 档=${c.chats} 节选=${c.snippets} ${c.opened ? '已打开' : c.failed ? '打开失败' : ''}`);
        }
        const geo = noteModalGeometry();
        if (geo.length) lines.push('窗口 ' + geo.map((m) => `${m.cls}:${m.w}x${m.h}@${m.x},${m.y}`).join(' | '));
        const store = readStorageFootprint();
        lines.push(`启动 boot=${readStartupMarks().boot ?? '-'}ms ready=${readStartupMarks().ready ?? '-'}ms 差=${readStartupMarks().bootToReady ?? '-'}ms 样式表=${readStartupMarks().styleSheets}`);
        lines.push(`存储 我们的键${store.keys}个 ${store.kb}KB ${store.names.join(',')}`);
        lines.push(`宿主 TT=${(globalThis.__TAURITAVERN_HOST__?.kind || 'n/a')} 安全模式=${globalThis.__TAURITAVERN_SAFE_MODE__ ? 1 : 0}`);
        return lines.join('\n');
        } catch (err) {
            // 自检本身出错也要给出能看的一行，绝不返回空串（否则界面只会说"未就绪"）。
            return `WBO 自检 v${env.pluginVersion} | 生成失败: ${String(err?.message || err).slice(0, 120)}`;
        }
    }
    if (mode === 'compact') {
        const native = collectNativeEntryDiagnostics();
        const pickAction = (action) => (action ? {
            l: String(action.label || '').slice(0, 12),
            ch: action.changed ? 1 : 0,
            row: `${action.rowUid ?? '-'}@${action.rowIndex ?? -1}`,
            set: action.rowSetChanged ? 1 : 0,
            det: `${action.detachedBefore}->${action.detachedAfter}`,
            opt: `${action.optionsBefore}->${action.optionsAfter}`,
            gopt: `${action.globalOptionsBefore}->${action.globalOptionsAfter}`,
            add: String(action.domAdded || '').slice(0, 24),
            toast: action.toast,
            err: action.errorsGained,
            attrs: action.attrsRepaired ?? 0,
            seq: action.gesture?.sequence || '',
            click: String(action.gesture?.click || '').split('|').slice(-3).join('|'),
            dlg: action.dialog ? {
                btn: action.dialog.button,
                i: `${action.dialog.buttonIndex}/${action.dialog.buttonCount}`,
                rows: `${action.dialog.start?.rows}->${action.dialog.end?.rows}`,
                set: action.dialog.rowSetChanged ? 1 : 0,
                tgt: (action.dialog.start?.dialogSelects || [])
                    .map((sel) => `${sel.value || 'EMPTY'}@${sel.index}/${sel.options}${sel.inRange === false ? '!' : ''}`)
                    .join(' '),
                trig: action.dialog.enhancedTrigger,
            } : null,
        } : null);
        return JSON.stringify({
            v: env.pluginVersion,
            env: [env.host, env.stVersion, env.os, env.viewport, env.mobileViewport ? 'mobile' : 'desktop', env.renderPath].join('|'),
            compat: env.compatDropdownScript,
            flags: {
                showCharBooks: Boolean(settings.showCharBooks),
                hideCharBooksByDefault: Boolean(settings.hideCharBooksByDefault),
                scriptMode: settings.enhancedScriptMode || 'auto',
            },
            counts: { books: counts.books, charBooks: counts.charBooks, groups: counts.groups },
            // 第三方世界书优化脚本有没有接管渲染（一行结论；见 describeRenderTakeover）。
            takeover: describeRenderTakeover(readRenderTakeover(), detectDiagnosticEnv()),
            native: {
                rows: native.rows,
                listPresent: native.listPresent,
                actionButtons: native.actionButtons,
                probeKind: native.probeKind,
                obscuredBy: native.probeObscuredBy,
                pager: native.pager,
                editorOptions: native.editorOptions,
                globalOptions: native.globalOptions,
                detachedOptions: native.detachedOptions,
                ctxWorlds: native.ctxWorlds,
                ctxSource: native.ctxWorldsSource,
                rowIds: native.rowIds,
                // Rendered head order (the field that pinpoints 「文风 → 全局块」 style complaints).
                groupOrder: native.groupOrder,
                // Where each head actually sits (id:position:offsetFromListTop) — the geometry
                // field, because DOM order has been green while the title scrolled away.
                sticky: native.sticky,
                stickyScrollTop: native.stickyScrollTop,
                // Third-party worldbook dropdown compat: whether our blind grouper found a root,
                // matched rows and inserted headings. This is the field that answers
                // 「全局这里跟世界书优化冲突、不显示分组」 on a phone.
                foreignBookJump,
                foreignGrouping: native.foreignGrouping,
                foreignWorldbook: native.foreignWorldbook,
                caps: env.caps,
                jsErrors: env.jsErrors,
                partial: native.partial,
                errors: native.errors,
            },
            actions: (_diag.nativeActions || []).slice(-3).map(pickAction),
            gestures: (_diag.nativeGestures || []).slice(-3).map((record) => gestureSummary(record)),
            picker: _diag.lastPickerWrite,
            unresolved: (_diag.nativeUnresolved || []).slice(-2),
            trace: _diag.trace.slice(-14),
            errors: errors.slice(-3),
        });
    }
    // 精炼诊断（用户 2026-11-30 定的第三种格式）：只报环境与判定 + 最近两条动作的手势摘要。
    // 体积目标 < 1 KB，手机上一定能复制出来；条目/结构轨迹在「详细诊断」里，
    // 而 `compact`（4 KB 结构版）保留为内部排查格式，不出现在任何用户菜单。
    if (mode === 'env') {
        try {
            const takeover = describeRenderTakeover(readRenderTakeover(), env);
            const lines = [];
            lines.push(`WBO 精炼 v${env.pluginVersion} | ${env.host} ST ${env.stVersion}`
                + ` | ${env.browser}/${env.os} | ${env.viewport} | ${env.mobileViewport ? 'mobile' : 'desktop'}`);
            const jump = foreignBookJump;
            lines.push(`工作台 r${jump.revision} ${jump.result} 根${jump.roots}/${jump.bodyRoots} 框${jump.candidates}/${jump.inDock}/${jump.valid} 原${jump.nativeVisible} 替${jump.triggers} 组合${jump.combos}/${Number(jump.comboEnabled)} 小人${jump.characters} ${jump.lastPress}`);
            // 设备专项：TT（TauriTavern）套壳 WebView 的滚动/焦点行为与普通浏览器不同；
            // 安卓与 iOS 的合成 click、滚动条、软键盘行为也不一样，必须一行看清。
            {
                const ua = String(globalThis.navigator?.userAgent || '');
                const plat = /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
                    : /Android/i.test(ua) ? 'Android'
                        : /Windows/i.test(ua) ? 'Windows'
                            : /Macintosh/i.test(ua) ? 'macOS' : 'other';
                const coarse = (() => { try { return globalThis.matchMedia?.('(pointer: coarse)')?.matches ? 1 : 0; } catch { return 0; } })();
                const ttSafe = (() => { try { return globalThis.__TAURITAVERN_SAFE_MODE__ ? 1 : 0; } catch { return 0; } })();
                const ttVer = (() => { try { return String(globalThis.__TAURITAVERN_HOST__?.version || env.tauriVersion || ''); } catch { return ''; } })();
                // 版本检测（用户 2026-11-30 要求）：ST 是 1.19 还是 1.14、TT 是 2.5 还是 2.4，
                // 这两个数字决定了滚动/焦点/选择器的行为差异，报告里必须一眼能读到。
                const stVer = (() => {
                    const raw = String(env.stVersion || '');
                    const m = raw.match(/(\d+\.\d+(?:\.\d+)?)/);
                    return m ? m[1] : (raw || '-');
                })();
                const ttFull = (() => {
                    const ua = String(globalThis.navigator?.userAgent || '');
                    const fromUa = ua.match(/(?:TauriTavern|Tauri)\s*[/ ]?(\d+\.\d+(?:\.\d+)?)/i);
                    return String(ttVer || fromUa?.[1] || '');
                })();
                const ttMinor = (() => {
                    const m = ttFull.match(/^(\d+\.\d+)/);
                    return m ? m[1] : '';
                })();
                lines.push(`设备 TT=${isTauriTavern() ? 1 : 0} ST=${stVer} TT版=${ttFull || '-'}(${ttMinor || '-'}) 平台=${plat} 指针=${coarse ? 'coarse' : 'fine'} 视口=${globalThis.innerWidth || 0}x${globalThis.innerHeight || 0}@${globalThis.devicePixelRatio || 1}x 安全模式=${ttSafe}`);
            }
            lines.push(`能力 color-mix=${globalThis.CSS?.supports?.('color', 'color-mix(in srgb, red, blue)') ? 1 : 0}`
                + ` :has=${globalThis.CSS?.supports?.('selector(:has(*))') ? 1 : 0}`
                + ` content-visibility=${globalThis.CSS?.supports?.('content-visibility', 'auto') ? 1 : 0}`
                + ` | 美化脚本 ${enhancedActive ? '有' : '无'}(${settings.enhancedScriptMode || 'auto'})`);
            lines.push(takeover);
            {
                const recent = _dropdownOpenLog.slice(-2);
                const summary = recent.map((item) => `${item.isPrimary ? '主' : '克隆'}`
                    + `[bar${item.bars}/pill${item.pills}/head${item.groupHeads}/row${item.rows}]`).join(' ');
                lines.push(`下拉 ${recent.length}个: ${summary || '未记录'}`);
            }
            {
                const lim = _diag.dropdownLimit;
                lines.push(`限展开 ${lim ? `${lim.raw}→${lim.resolved}${lim.mobile ? '组(手机)' : '组'} 分组${lim.sections} 展开${lim.expanded} 收起${lim.collapsed} 列表${lim.listH}/${lim.scrollH}` : '未打开过'}${lim?.cap ? ` | 限高 mode=${lim.cap.mode || 'fit'} contentH=${lim.cap.contentH || 0} block=${lim.cap.expandedBlock || '-'} boxH=${lim.cap.pxEffective || lim.cap.px || lim.cap.boxH || 0} px=${lim.cap.px || 0} rowH=${lim.cap.rowH || 0} N=${lim.cap.capGroups || 0} target=${lim.cap.px || 0} actual=${lim.cap.pxEffective || 0} rowsVisible=${lim.cap.rowsVisible || 0} minPx=${lim.cap.minPx || 0} floorApplied=${lim.cap.pxFloorApplied ? 1 : 0} blankRows=${lim.cap.blankRows || 0} rowHeights=${(lim.cap.rowHeights || []).join('/')} capPx=${lim.cap.capPx || 0} listH=${lim.cap.listH || 0} containerH=${lim.cap.containerH || 0} firstRow=${String(lim.cap.firstBookRowClass || '').slice(0, 40)}${lim.cap.hostCss ? ` hostCss=${JSON.stringify(lim.cap.hostCss)}` : ''}` : ''}`);
            }
            {
                const f = _diag.pickerOpenFocus;
                lines.push(`开框聚焦 ${f ? `${f.source}→${f.active}${f.isSearchInput ? '(搜索框)' : ''} 值长${f.valueLen} 手机${f.mobile ? 1 : 0}` : '未记录'}`);
            }
            lines.push(`数据 书${counts.books} 组${counts.groups} 挂载${counts.mounted} 角色书${counts.charBooks} 未分组${counts.ungrouped}`
                + ` | 角色书显隐 ${settings.showCharBooks ? '显示' : '隐藏'}`);
            {
                const ep = _diag.editorPill;
                if (ep) lines.push(`下拉记忆 saved=${ep.saved} settings=${ep.fromSettings ? 1 : 0} chosen=${ep.chosen} why=${ep.why} optgroups=${ep.optgroups} sections=${ep.sections}`);
            }
            {
                const trail = Array.isArray(_diag.heightTrail) ? _diag.heightTrail.slice(-6) : [];
                lines.push(`高度轨迹 ${trail.length ? trail.map((t) => ` ${t.action}:${t.view}:${t.target}->${t.actual}${t.gatedBy ? `(${t.gatedBy})` : ''}`).join(' | ') : '未记录'}`);
            }
            {
                const fav = _diag.favorites;
                if (fav) lines.push(`已收藏 pinned=${fav.pinnedTotal} rows=${fav.rowsRendered} body=${fav.bodyRendered ? 1 : 0} bodyH=${fav.bodyH} px=${fav.px} contentH=${fav.contentH}`);
            }
            // 面板几何：多出来的线 / 空白带（只报数字）
            lines.push(describePickerBoxStats(collectPickerBoxStats()));
            // 「动作」= 最近两次按压的手势摘要（down>up>click / 位移像素 / 丢失的 click / <select> 是否抖了），
            // 这是"点了没反应"唯一能在 0.5 KB 里带出来的证据。原生动作按钮的标签附在后面（有才写）。
            const compactGesture = (record) => {
                const g = gestureSummary(record);
                if (!g) return null;
                const bits = [g.sequence];
                bits.push(`mv${g.movedPx ?? '-'}`);
                if (g.miss) bits.push(`miss=${g.miss}`);
                if (g.selectsMoved) bits.push('selectsMoved');
                if (g.covered) bits.push('covered');
                if (g.ownOverlay) bits.push('ownOverlay');
                if (g.row && g.row !== '-') bits.push(`row=${g.row}`);
                return bits.filter(Boolean).join('|');
            };
            const recentGestures = (_diag.nativeGestures || []).slice(-2).map(compactGesture).filter(Boolean);
            const recentLabels = (_diag.nativeActions || []).slice(-2)
                .map((action) => String(action?.label || '').slice(0, 12)).filter(Boolean);
            let actionLine = recentGestures.length ? recentGestures.join(' ; ') : '（本机还没在条目区按过）';
            if (recentLabels.length) actionLine += ` ; 按钮=${recentLabels.join(',')}`;
            lines.push(`动作 ${actionLine}`);
            const strays = collectStrayWboNodes();
            lines.push(`残留 ${strays.length ? strays.join(' ; ') : '无'}`);
            const lastError = (env.jsErrors || []).slice(-1)[0];
            lines.push(`报错 ${lastError ? `${lastError.kind}:${String(lastError.message).slice(0, 60)}` : '无'}`);
            return lines.join('\n');
        } catch (err) {
            return `WBO 精炼 v${env.pluginVersion} | 生成失败: ${String(err?.message || err).slice(0, 120)}`;
        }
    }
    return [
        `世界书分组 WBO v${env.pluginVersion}`,
        `宿主 ${env.host} | ST ${env.stVersion}`,
        `环境 ${env.browser} / ${env.os} / ${env.viewport} / ${env.mobileViewport ? 'mobile' : 'desktop'}`,
        `渲染 ${env.renderPath} | 外来行升级 ${counts.foreignRowsUpgraded}`,
        `美化脚本 ${enhancedActive ? '有' : '无'}(${settings.enhancedScriptMode || 'auto'}) | 原生分组 ${settings.showNativeOptgroups ? 'true' : 'false'}`,
        `数据 书${counts.books} 组${counts.groups} 收藏${counts.pinned} 挂载${counts.mounted} 角色书${counts.charBooks} 未分组${counts.ungrouped}`,
        `标题 ${titleStats.mode} | 缺归属${charWithoutOwner} 原名${charTitleIsFileName} 副标题${charWithSubtitle}`,
        `下拉 折叠记忆${counts.collapsedMemory} 隐藏重复${counts.hiddenDupeRows} 搜索/胶囊${counts.searchBlocks}`,
        `渲染计数 s2行${dom.s2Options ?? 0}/${dom.s2OptionsVisible ?? 0} gr行${dom.grOptions ?? 0}/${dom.grOptionsVisible ?? 0} 搜索头${dom.searchHead ?? 0} 装饰${_diag.decorateRuns}`,
        `输入法 组合${_diag.ime.compositionStart}/${_diag.ime.compositionEnd} 失焦${_diag.ime.blur}(打字中${_diag.ime.blurDuringComposition})` + (env.tauriVersion ? ` | Tauri ${env.tauriVersion}` : ''),
        // Quick checks: what a support reply needs first — does the title pipeline work, does the
        // globals block exist, and did the script/theme flip mid-session.
        `快检 角色书名${titleStats.charTitleIsFileName === 0 ? '正常' : '异常' + titleStats.charTitleIsFileName}`
            + ` 全局块${([..._diag.trace].reverse().find((line) => line.startsWith('enh-globals:block')) || 'enh-globals:block=?').replace('enh-globals:block=', '=')}`
            + ` 脚本${_diag.scriptFlips.length ? _diag.scriptFlips.join('→') : '稳定'}`
            + ` 主题切换${_diag.themeFlips.length}`,
        `最近操作 ${actions.slice(-4).join(' > ') || '无'}`,
        (() => {
            const native = collectNativeEntryDiagnostics();
            const lastAction = _diag.nativeActions[_diag.nativeActions.length - 1];
            const lastGesture = gestureSummary(_diag.nativeGestures[_diag.nativeGestures.length - 1]);
            return `原生条目 分组${native.entryGroupsEnabled ? '开' : '关'}`
                + ` 列表${native.listPresent ? ('有' + (native.drawerOpen === false && (native.rows ?? 0) === 0 ? '(未打开)' : '') + '行' + (native.rows ?? 0)) : '无'}`
                + (native.rowDetection ? `(uid${native.rowDetection.withUid}/entry${native.rowDetection.worldEntry}/child${native.rowDetection.directChildren})` : '')
                + ` 行按钮${(native.rowButtons?.[0] || []).length}`
                + (native.actionButtons ? ` 动作钮${native.actionButtons.visible}/${native.actionButtons.total}` : '')
                + ` 命中${native.hitOwnsButton === undefined ? '未测' : (native.hitOwnsButton ? '按钮' : native.hitClass || 'none')}`
                + (native.probeKind === 'action' && native.probeObscuredBy && native.probeObscuredBy !== 'none'
                    ? ` 遮挡${native.probeObscuredBy === 'self' ? '自家' : '外部'}`
                    : '')
                + (native.rowIds ? ` 行集${native.rowIds.count}#${native.rowIds.hash}` : '')
                + (native.pager?.present ? ` 页${native.pager.page}/每页${native.pager.pageSize}` : '')
                + ` 已隐藏${native.detachedOptions ?? 0}`
                // The gesture line is the fastest read: down>up>click means the host got the event,
                // NO-CLICK means the browser never dispatched it (or the node was gone).
                + (lastGesture ? ` 事件${lastGesture.sequence}` : '')
                + (lastGesture?.covered ? ' 覆盖1' : '')
                + (lastAction ? ` 最近动作${lastAction.label}`
                    + `(${lastAction.before}→${lastAction.after}`
                    + `${lastAction.rowSetChanged ? ',集合变' : ',集合不变'}`
                    + `,${lastAction.changed ? '生效' : '无效'})` : '');
        })(),
        `错误 ${errors.length}`
            + (() => {
                const partial = _diag.nativeSnapshots.filter((snap) => snap.partial || snap.error).length;
                return partial ? ` 采集缺段${partial}` : '';
            })()
            + (_diag.nativeUnresolved.length > 0 ? ` 漏识别${_diag.nativeUnresolved.length}` : ''),
    ].join('\n');
}
