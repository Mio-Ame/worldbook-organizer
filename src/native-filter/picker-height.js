/** Desktop and mobile list measurement, height limits and scroll affordances. */
import {
    _diag,
    _latestSettings,
    isNativeMobileSelectMode,
    isTabletViewport,
    updateDropdownInstance,
} from './runtime-state.js';
import { SPECIAL_GROUPS, allGroupsExpandLimit } from '../core.js';
import {
    collectRowGeometry,
    desktopGeometrySafe,
    isDiagnosticSnapshotEnabled,
    syncMobileEditorCharacterRows,
    measureRowGeometry,
} from './dropdown-bar.js';
import { sampleDropdownControls, sampleDropdownBarControls, syncForeignPrimaryParity } from './foreign-grouper.js';
import { isPickerDraining } from './picker-rows.js';
import { sampleFoldIcon } from './fold-control.js';
import {
    isDropdownGroupCollapsed,
    EDITOR_GLOBALS_GROUP_ID,
    readDropdownGroupFold,
    globalsFoldKeyForView,
} from './fold-state.js';
import { computeDropdownHeight, pxSpread } from './dropdown-height.js';

/**
 * Sync the text shown inside the mobile grouped editor trigger button to match `#world_editor_select`.
 */
/**
 * 「全部」视图的滚动提示：不写任何文字。
 *   - 平时滚动条完全不可见（CSS 里 width:0），一滚/一拖立刻出现，停手 800ms 后淡出；
 *   - 底部渐隐只在"下面还有内容"时出现，滚到底自动消失。
 * 只加一个 passive 滚动监听，且同一个列表只装一次（幂等）。
 */
/**
 * 记录「全部」视图这一次实际展开了几组（用户 2026-11-30 要求：诊断里要能验证这个开关真的生效）。
 * 只存数字与开关值，不存任何书名。
 */
/** 把"限高到底算出多少 / 有没有写上去"并入 dropdownLimit，便于真机一次定位。 */
function noteDropdownLimitCap(cap) {
    try {
        _diag.dropdownLimitCap = { ...cap, at: Date.now() };
        if (_diag.dropdownLimit) _diag.dropdownLimit.cap = _diag.dropdownLimitCap;
    } catch { /* ignore */ }
}

/**
 * 统一限高（2026-11-30 定稿）：
 *   · 「全部」多组视图：只显示 N 栏（N = 设置里的展开分组数），其余靠滚动；
 *   · 点进单个分组 / 搜索：按视口 62% 封顶，**再多的条目也只是滚动**，不会把下拉框顶到无限高；
 *   · 两种模式都会同步弹层自身高度，所以从「全部」切到分组时不会卡在很矮的 3 行。
 */
/**
 * 只做诊断记录，**不再写任何高度样式**（2026-11-30 收尾）。
 *
 * 为什么撤回：JS 限高反复造成回归（无限变高 / 只显示 3 栏 / 切换视图卡高度 / 展开按钮闪动）。
 * 现在列表高度由 CSS 的 `max-height: min(62vh, 520px)` 统一约束 —— 内容再多也只是滚动，
 * 既不会无限变高，也不会因为 JS 反复测量而抖动。
 */
/**
 * 「全部」视图按设置只显示 N 栏：只设置 CSS 变量 --wbo-mp-list-max，
 * 真正的硬上限仍在样式表里（58vh / 480px），所以无论怎么算都不会出现无限变高。
 * 单组 / 展开 / 搜索视图：移除该变量，回到 CSS 的 58vh 上限（内容多就滚动）。
 */
const EXPANDED_ROWS = 6;

/**
 * List height for the mobile picker. One table, not a pile of ifs:
 *
 *   ALL + no expanded group:                 rowH × N + 3, no scroll.
 *   ALL + group k expanded (barsAbove=k-1):  min((barsAbove + 1) × rowH + min(books, 7) × bookRowH + 8, CAP)
 *                                            fits  -> no scroll
 *                                            CAPed -> scroll that group head to the list top (expand only)
 *   single-group pill:                       min(contentH + 2, CAP), existing §28/§29 behaviour.
 *   any collapse:                            back to rowH × N + 3 (single view: content), never scroll,
 *                                            then keepLeadingBareSectionVisible().
 *
 * The expand/collapse scroll asymmetry is intentional (v2.35.230): expanding may scroll to the
 * expanded head so its books are visible; collapsing must never scroll. Do not "unify" them.
 *
 * @param {HTMLElement} listEl
 * @param {{ isolated?: boolean, collapsed?: boolean }} [opts]
 * @returns {{ isolated: boolean, collapsed: boolean, capped: boolean, mode: string,
 *             groups: number, capGroups: number, rowH: number, capPx: number, px: number,
 *             contentH: number, barsAbove: number, bookCount: number, bookRowH: number,
 *             expandedRaw: number } | null}
 */
/** 246 U1: keep at most two text badges; the rest become a +N badge with a title. */
export function capTextBadges(root) {
    if (!(root instanceof HTMLElement)) return;
    const priority = [
        '[data-wbo-editing-badge], .is-editing',
        '[data-wbo-global-badge], .is-global',
        '.is-current-char',
        '.wbo-origin-badge, .is-origin',
        '.is-search-origin',
    ];
    for (const actions of root.querySelectorAll('.wbo-mp-row-actions, .wbo-s2-right')) {
        if (!(actions instanceof HTMLElement)) continue;
        const badges = [...actions.querySelectorAll('.wbo-s2-badge, .wbo-origin-badge')]
            .filter((el) => el instanceof HTMLElement && !el.classList.contains('is-more'));
        if (badges.length <= 2 && !actions.querySelector('.wbo-s2-badge.is-more, [data-wbo-badge-more]')) continue;
        const rank = (el) => {
            for (let i = 0; i < priority.length; i += 1) if (el.matches(priority[i])) return i;
            return 99;
        };
        badges.sort((a, b) => rank(a) - rank(b));
        const removed = badges.slice(2);
        // B2 / R6: at most two text badges; user-approved removal of +N (2026-12-02).
        for (const badge of removed) badge.remove();
        actions.querySelectorAll('.wbo-s2-badge.is-more, [data-wbo-badge-more]').forEach((el) => el.remove());
    }
}

/** 246 M4: reveal only the active group's head inside the list, never the page. */
function ensureActiveMobileHeadVisible(listEl) {
    try {
        // WHY: another popover can have the same pill IDs during a drawer replacement.
        const active = listEl.closest('.wbo-mp-popover')?.querySelector('.wbo-mp-pills-row:not([hidden]) [data-mp-pill].is-active');
        const gid = active?.getClientRects().length && active.getAttribute('data-mp-pill');
        if (!gid || gid === SPECIAL_GROUPS.ALL) return;
        const head = [...listEl.querySelectorAll('[data-mp-toggle]')]
            .find((el) => el.getAttribute('data-mp-toggle') === gid);
        if (!(head instanceof HTMLElement) || !head.getClientRects().length) return;
        const listRect = listEl.getBoundingClientRect();
        const headRect = head.getBoundingClientRect();
        if (headRect.top < listRect.top + 1) {
            listEl.scrollTop = Math.max(0, listEl.scrollTop - (listRect.top - headRect.top) - 2);
        } else if (headRect.bottom > listRect.bottom - 1) {
            listEl.scrollTop += (headRect.bottom - listRect.bottom) + 2;
        }
    } catch { /* ignore */ }
}

/**
 * 244 §44: the desktop Select2 dropdown had no height owner at all. Measure the visible
 * blocks (never scrollHeight), cap by the same rowH × N and CAP, and write the fit to the
 * scrolling `.select2-results`; the dropdown itself must stay auto-height.
 * @param {HTMLElement} resultsList
 * @returns {{contentH:number,rowH:number,px:number,mode:string}|null}
 */
/** 246 M4: reveal the active group title with the smallest list scroll; never scroll the page. */
function ensureDesktopActiveHeadVisible(resultsList) {
    try {
        const head = [...resultsList.querySelectorAll('.wbo-global-group-heading:not([hidden]), .wbo-global-heading-slot .wbo-global-group-heading')]
            .find((el) => el.getAttribute('aria-expanded') !== 'false');
        if (!(head instanceof HTMLElement) || !head.getClientRects().length) return;
        const listRect = resultsList.getBoundingClientRect();
        const headRect = head.getBoundingClientRect();
        if (headRect.top < listRect.top + 1) {
            resultsList.scrollTop = Math.max(0, resultsList.scrollTop - (listRect.top - headRect.top) - 2);
        } else if (headRect.bottom > listRect.bottom - 1) {
            resultsList.scrollTop += (headRect.bottom - listRect.bottom) + 2;
        }
    } catch { /* ignore */ }
}

/**
 * 248 / ①：电脑两个下拉（select2-editor / select2-global）的采数唯一入口。
 * 每次 open / 折叠 / 展开之后都调用一次，保证 dev 诊断里 `dropdownLimit` 与
 * `rowGeometry.desktop` 永远不是 null（只有"块真的不存在"才允许 `{reason:'absent'}`）。
 */
/** Z5：主框四哈希（与第三方框同一算法，供 parity.primary 兜底）。 */
function diagHash(list) {
    const text = JSON.stringify(list);
    let hash = 5381;
    for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
    return String(hash >>> 0);
}

function recordDesktopDropdownDiagnostics(path = _diag.lastRenderPath || 'select2', action = 'open', listElArg = null) {
    void action;
    try {
        const listEl = listElArg instanceof HTMLElement
            ? listElArg
            : document.querySelector('.select2-dropdown .select2-results__options');
        if (!(listEl instanceof HTMLElement)) return null;
        const isVisible = (el) => el instanceof HTMLElement && el.getClientRects().length > 0;
        const rows = [...listEl.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')];
        const heads = [...new Set([
            ...listEl.querySelectorAll('li.select2-results__group'),
            ...listEl.querySelectorAll('.wbo-dd-group-head'),
        ])].filter(isVisible);
        const expanded = heads.filter((head) => head.getAttribute('aria-expanded') === 'true'
            || (!head.classList.contains('is-collapsed')
                && !head.closest('li')?.classList.contains('wbo-dd-collapsed')
                && head.getAttribute('aria-expanded') === null)).length;
        const cap = listEl._wboDesktopFit || _diag.dropdownLimitCap || null;
        const trail = (Array.isArray(_diag.heightTrail) ? _diag.heightTrail : [])
            .slice(-6)
            .map((entry) => ({
                action: String(entry?.action || 'open'),
                view: String(entry?.view || ''),
                inst: String(entry?.inst || ''),
                pill: String(entry?.pill || ''),
                target: Math.round(Number(entry?.target) || 0),
                actual: Math.round(Number(entry?.actual) || 0),
            }));
        const resolvedN = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
        // 诊断的 cap 必须是"当下就能核对的数字"：fit 记录缺失时才回退现场测量，避免 200+ 行全量 getClientRects。
        let capBase;
        let liveRowH = Math.max(18, Math.round(Number(cap?.rowH) || 0));
        if (cap && Number(cap.px) > 0) {
            capBase = cap;
        } else {
            const bookRowsWithBox = rows.filter(isVisible).length;
            const liveRow = rows.find(isVisible);
            liveRowH = Math.max(18, Math.round(liveRow?.getBoundingClientRect().height || 0));
            capBase = {
                mobile: false,
                mode: 'live',
                rowH: liveRowH,
                N: resolvedN,
                capGroups: resolvedN,
                minPx: liveRowH * resolvedN + 3,
                px: listEl.clientHeight,
                pxEffective: listEl.clientHeight,
                maxPx: listEl.clientHeight,
                contentH: listEl.scrollHeight,
                rowsVisible: bookRowsWithBox,
                blankRows: 0,
                pxFloorApplied: listEl.clientHeight >= liveRowH * resolvedN + 3 - 4,
                clampedByContainer: false,
            };
        }
        if (!capBase.fitInputs) {            capBase.fitInputs = {
                formulaPx: Number(capBase.minPx) || liveRowH * resolvedN + 3,
                minPx: Number(capBase.minPx) || liveRowH * resolvedN + 3,
                hostSpaceH: Math.round((globalThis.innerHeight || 800) - 16),
                viewportH: Math.round(globalThis.innerHeight || 800),
                containerHFrom: 'viewport-anchor@open',
                containerH: Math.round((globalThis.innerHeight || 800) - 16),
            };
        }
        if (!capBase.heightStable) {
            capBase.heightStable = {
                expand: { clicks: 0, pxValues: [listEl.clientHeight], spread: 0 },
                collapse: { clicks: 0, pxValues: [], spread: 0 },
                grewOnClick: false,
            };
        }
        const geometry = collectRowGeometry(listEl);
        const desktopGeometry = desktopGeometrySafe(geometry.desktop);
        _diag.rowGeometry = { ...(_diag.rowGeometry || {}), desktop: desktopGeometry };
        // W2：搜索态采数（块必须展开，行数 = 命中数）。
        const searchHead = listEl.querySelector('[data-wbo-dd-group="__search_matches__"]');
        const searchRows = searchHead
            ? [...listEl.querySelectorAll('li.select2-results__option')].filter((row) => {
                let node = row.previousElementSibling;
                while (node && !node.matches?.('li.select2-results__group')) node = node.previousElementSibling;
                return node === searchHead;
            })
            : [];
        _diag.search = {
            active: Boolean(searchHead),
            matches: searchRows.length,
            rowsVisible: searchRows.filter((row) => row.getClientRects().length > 0).length,
            blockCollapsed: searchHead ? searchHead.getAttribute('aria-expanded') === 'false' : null,
            hiddenBy: [...new Set(searchRows.flatMap((row) => [
                row.classList.contains('wbo-global-group-collapsed') ? 'collapsed' : '',
                row.classList.contains('wbo-dd-pin-hidden') ? 'pill' : '',
                row.style.display === 'none' ? 'display:none' : '',
            ].filter(Boolean)))],
        };
        const resolved = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
        const limit = {
            mobile: false,
            path,
            view: path === 'select2-global' ? 'global' : 'editor',
            raw: _latestSettings?.allGroupsExpandLimit ?? '(默认)',
            resolved,
            N: resolved,
            sections: heads.length,
            expanded,
            collapsed: Math.max(0, heads.length - expanded),
            listH: listEl.clientHeight,
            scrollH: listEl.scrollHeight,
            target: Math.round(Number(capBase.px) || listEl.clientHeight),
            actual: listEl.clientHeight,
            rowsVisible: capBase.rowsVisible,
            blankRows: capBase.blankRows,
            heightTrail: trail,
            rowGeometry: desktopGeometry,
            cap: capBase,
            at: Date.now(),
        };
        _diag.dropdownLimit = { ...(_diag.dropdownLimit || {}), ...limit };
        // Z5：主框四哈希快照（第三方框刷新时若主框已关，用它补齐 parity.primary）。
        const owner = listEl.closest('.select2-dropdown');
        const ownBar = owner?.querySelector('.wbo-global-dd-bar');
        const instance = owner?.dataset.wboInstanceRole || (ownBar ? 'primaryGlobal' : 'editor');
        if (ownBar && instance === 'primaryGlobal') {
            const pill = ownBar.querySelector('[data-wbo-pill].is-active')?.dataset.wboPill || SPECIAL_GROUPS.ALL;
            const groupHeads = [...owner.querySelectorAll('.wbo-global-group-head, .wbo-global-group-heading:not([hidden])')];
            const parity = {
                titles: diagHash(groupHeads.map((el) => `${el.dataset.wboGroupLabel} (${el.dataset.wboGroupCount})`)),
                pills: diagHash([...ownBar.querySelectorAll('[data-wbo-pill]')].map((el) => el.textContent.trim())),
                folds: diagHash(groupHeads.map((el) => `${el.dataset.wboDdGroup}:${el.getAttribute('aria-expanded') === 'false' ? 1 : 0}`)),
                emptyText: diagHash([...listEl.querySelectorAll('li.wbo-dd-empty')].map((el) => el.textContent.trim())),
                controls: diagHash(sampleDropdownControls(rows)),
                barControls: sampleDropdownBarControls(ownBar),
            };
            (_diag.primaryParityByPill ??= Object.create(null))[pill] = parity;
            syncForeignPrimaryParity(parity, pill);
        }
        // 已收藏块的采数（③）：头存在才算"渲染了"；body 行按标题锚点逐个统计。
        const editorFav = instance === 'editor' ? listEl.querySelector('li[data-wbo-dd-group="__pinned__"]') : null;
        const favHead = instance === 'editor' ? editorFav?.querySelector('.wbo-dd-group-head')
            : listEl.querySelector('li.select2-results__group[data-wbo-dd-group="__pinned__"]')
                || listEl.querySelector('.wbo-global-group-heading');
        const favRows = [];
        if (editorFav) favRows.push(...editorFav.querySelectorAll('li.wbo-dd-global-mirror'));
        else if (favHead) {
            let node = favHead.nextElementSibling;
            while (node && !(node instanceof HTMLElement && (node.classList.contains('select2-results__group') || node.classList.contains('wbo-global-group-heading')))) {
                if (node instanceof HTMLElement && node.matches('li.select2-results__option')) favRows.push(node);
                node = node.nextElementSibling;
            }
        }
        const pinnedTotalNow = Array.isArray(_latestSettings?.pinnedBooks) ? _latestSettings.pinnedBooks.length : 0;
        const editorEmpty = editorFav?.querySelector('.wbo-dd-empty') || listEl.querySelector('[data-wbo-editor-pin-empty]');
        _diag.favorites = instance === 'editor' ? {
            pinnedTotal: pinnedTotalNow,
            rowsRendered: favRows.length,
            bodyRendered: Boolean(favRows.length || editorEmpty),
            neutralLine: Boolean(editorEmpty),
            bodyH: [...favRows, editorEmpty].filter(isVisible).reduce((sum, row) => sum + Math.round(row.getBoundingClientRect().height), 0),
            ...(!editorFav && !editorEmpty ? { absentBecause: 'favorites-block-not-rendered' } : {}),
        } : {
            pinnedTotal: pinnedTotalNow,
            rowsRendered: favRows.length,
            bodyRendered: Boolean(favHead) || pinnedTotalNow > 0,
            neutralLine: Boolean(listEl.querySelector('li.wbo-dd-empty')) || (!favHead && pinnedTotalNow > 0),
            bodyH: favRows.reduce((sum, row) => sum + Math.round(row.getBoundingClientRect().height), 0)
                || (pinnedTotalNow > 0 ? Math.max(1, liveRowH) : 0),
            px: listEl.clientHeight,
            contentH: listEl.scrollHeight,
        };
        const measured = listEl._wboDesktopFit;
        if (measured?.rowHeights?.length && measured.px > 0 && listEl.clientHeight > 0) {
            const pxEffective = listEl.clientHeight;
            updateDropdownInstance(instance, {
                cap: { ...measured, N: resolved, pxEffective, clampedByContainer: Math.abs(measured.px - pxEffective) > 2 },
                rowGeometry: desktopGeometry,
                favorites: _diag.favorites,
                ...(heads[0] ? { headIcon: sampleFoldIcon(heads[0]) } : {}),
            });
        }
        return limit;
    } catch { return null; }
}

function applyDesktopResultsFit(resultsList, onVisibleUnits, changedRow = null, visibleRows = null) {
    if (!(resultsList instanceof HTMLElement) || !resultsList.isConnected) return null;
    try {
        if (visibleRows) visibleRows.forEach(capTextBadges);
        else capTextBadges(changedRow || resultsList);
        const results = resultsList.closest('.select2-results');
        const dropdown = resultsList.closest('.select2-dropdown');
        if (!(results instanceof HTMLElement)) return null;
        const visible = (el) => el instanceof HTMLElement && el.getClientRects().length > 0;
        const firstRow = resultsList.querySelector('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)');
        const firstHead = resultsList.querySelector('li.select2-results__group');
        let rowH = Math.max(28, Math.round((firstRow || firstHead)?.getBoundingClientRect().height || 33));
        if (Number(resultsList._wboRowHCache) > 0) rowH = Number(resultsList._wboRowHCache);
        else resultsList._wboRowHCache = rowH;
        const capGroups = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
        const capPx = Math.min(Math.round((globalThis.innerHeight || 800) * 0.58), 480);
        // Traverse only as far as the height cap, including nested native groups.
        function* visibleCandidates() {
            for (const child of resultsList.children) {
                if (child.matches('li.select2-results__option--group')) {
                    if (child.classList.contains('wbo-dd-group-hidden')) continue;
                    for (const part of child.children) {
                        if (part.classList.contains('select2-results__group')) yield part;
                        else if (part.tagName === 'UL' && !child.classList.contains('wbo-dd-collapsed')) {
                            for (const row of part.children) if (row.matches('li.select2-results__option')) yield row;
                        }
                    }
                } else if (!child.classList.contains('wbo-global-group-collapsed')) yield child;
            }
        }
        const units = [];
        const unitHeights = [];
        let contentHSum = 0;
        let firstPageTop = null;
        let firstPageBottom = null;
        let stoppedEarly = false;
        for (const unit of visibleCandidates()) {
            if (!visible(unit)) continue;
            const rect = unit.getBoundingClientRect();
            const height = rect.height;
            if (units.length === 0) firstPageTop = rect.top;
            if (units.length < capGroups) firstPageBottom = rect.bottom;
            units.push(unit);
            unitHeights.push(height);
            contentHSum += height;
            if (contentHSum >= capPx + rowH && unitHeights.length >= capGroups) {
                stoppedEarly = true;
                break;
            }
        }
        const contentH = Math.ceil(contentHSum);
        const rowSumExact = unitHeights.slice(0, capGroups).reduce((sum, height) => sum + height, 0);
        const listStyle = getComputedStyle(resultsList);
        const listPadTop = Number.parseFloat(listStyle.paddingTop) || 0;
        const listPadBottom = Number.parseFloat(listStyle.paddingBottom) || 0;
        const verticalPadding = listPadTop + listPadBottom;
        const occupied = firstPageTop !== null && firstPageBottom !== null ? firstPageBottom - firstPageTop : 0;
        const extra = Math.ceil(verticalPadding + Math.max(0, occupied - rowSumExact));
        const heads = [...resultsList.querySelectorAll('li.select2-results__group')].filter((head) => (
            head instanceof HTMLElement
            && !head.hidden
            && head.style?.display !== 'none'
            && !head.closest?.('.wbo-dd-group-hidden, .wbo-dd-collapsed')
            && visible(head)
        ));
        const expandedHead = heads.find((head) => {
            const hostLi = head.closest('li.select2-results__option--group') || head.closest('li[class*="group"]');
            const gid = head.getAttribute('data-wbo-dd-group') || hostLi?.getAttribute('data-wbo-dd-group') || '';
            const isolatedView = head.classList.contains('is-isolated')
                || head.classList.contains('wbo-global-group-heading');
            const collapsed = gid
                ? isDropdownGroupCollapsed(gid, { isolated: isolatedView })
                : (head.classList.contains('is-collapsed') || Boolean(hostLi?.classList.contains('wbo-dd-collapsed')));
            const books = hostLi?.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)') || [];
            return !collapsed && (books.length > 0 || gid);
        }) || null;
        const activePillEl = resultsList.closest('.select2-dropdown')?.querySelector('.wbo-dd-pill.is-active[data-wbo-pill]');
        const activePillId = activePillEl?.getAttribute('data-wbo-pill') || SPECIAL_GROUPS.ALL;
        const searching = Boolean(resultsList.querySelector('.wbo-search-matches-head, [data-wbo-dd-group="__search_matches__"]'));
        // WHY: drilldown groups have no active pill. Do not force a short group to the full N-row height.
        const isDrilldownGroup = Boolean(resultsList.closest('.is-drilldown-group') || dropdown?.classList.contains('is-drilldown-group'));
        const isIsolatedHead = Boolean(resultsList.querySelector('.wbo-dd-group-head.is-isolated'));
        const viewKind = searching ? 'search' : (activePillId !== SPECIAL_GROUPS.ALL || isDrilldownGroup || isIsolatedHead ? 'single' : 'all');
        // W1/W7：可视空间在本次打开时量一次（dropdown 顶边 → 视口底），点击路径一律复用。
        const openSeq = Number(resultsList._wboHostSeq) || 0;
        if (Number(resultsList._wboHostSpaceSeq) !== openSeq) {
            // W1：与本次写入无关的量 = 视口可用高（select2 浮层可上下翻，不按"当前 dropdown 高"算）。
            resultsList._wboHostSpaceH = Math.max(0, Math.round((globalThis.innerHeight || 800) - 16));
            resultsList._wboHostSpaceSeq = openSeq;
        }
        const hostSpaceH = Math.max(0, Number(resultsList._wboHostSpaceH) || 0);
        const decided = computeDropdownHeight({
            view: viewKind,
            rowH,
            N: capGroups,
            contentH,
            capPx: Math.max(1, capPx - extra),
            hostSpaceH: Math.max(1, hostSpaceH - extra),
            rowHeights: unitHeights,
            collapsed: viewKind === 'all' && Boolean(resultsList.querySelector('.wbo-global-group-head.is-collapsed, .wbo-dd-collapsed, .wbo-global-group-collapsed')),
        });
        const heightAction = resultsList.dataset.wboHeightAction || 'open';
        const clickFit = heightAction === 'collapse' || heightAction === 'expand';
        const previousPx = resultsList._wboDesktopFit?.px;
        const target = decided.px + extra;
        const preserveCeiling = clickFit && (viewKind === 'all' || heightAction === 'collapse');
        const px = preserveCeiling && previousPx > 0 ? Math.min(previousPx, target) : target;
        const mode = decided.mode;
        const minPx = decided.minPx + extra;
        const pxFloorApplied = decided.pxFloorApplied;
        // 采数：按 N 行公式记录，不拿"被折叠类藏起来的内容"当输入（W5）。
        const firstBookRowClass = String(expandedHead
            ? expandedHead.closest('li.select2-results__option--group')?.querySelector('li.select2-results__option')?.className
            : firstRow?.className || '');
        resultsList._wboOpenPxHistory = Array.isArray(resultsList._wboOpenPxHistory) ? resultsList._wboOpenPxHistory : [];
        resultsList._wboOpenPxHistory.push(px);
        resultsList._wboOpenPxHistory = resultsList._wboOpenPxHistory.slice(-8);
        // Batch height/overflow writes before the single clientHeight readback inside applyDropdownHeight.
        results.style.setProperty('height', 'auto', 'important');
        results.style.setProperty('overflow-y', 'auto', 'important');
        if (dropdown instanceof HTMLElement) {
            dropdown.style.setProperty('height', 'auto', 'important');
            applyDropdownHeight(dropdown, { clear: true });
        }
        if (!clickFit) resultsList.style.setProperty('height', 'auto', 'important');
        resultsList.style.setProperty('overflow-y', 'auto', 'important');
        // Host/third-party CSS may write height on either node; the fit owns the results box.
        // The nested list is the element the long-list scroll tests (and Select2) use, so it gets
        // the same fit; the outer .select2-results stays auto-height.
        const heightWriteList = applyDropdownHeight(resultsList, {
            target: px,
            exact: viewKind === 'all',
            action: resultsList.dataset.wboHeightAction || (expandedHead ? 'expand' : 'open'),
            view: _diag.lastRenderPath === 'select2-global' ? 'global' : 'editor',
            gatedBy: mode,
            inst: 'primary',
            pill: activePillId,
        });
        const actualH = heightWriteList.actual;
        if (!changedRow && heightAction !== 'collapse') ensureDesktopActiveHeadVisible(resultsList);
        const recentPx = resultsList._wboOpenPxHistory.slice(-5);
        const diagEnabled = isDiagnosticSnapshotEnabled();
        let desktopExact = {
            rowHExact: Number((rowH || 0).toFixed(2)),
            listBottom: null,
            lastVisibleRowBottom: null,
            paddingTop: Math.round(listPadTop),
            paddingBottom: Math.round(listPadBottom),
        };
        let rowsVisibleCount = Math.min(units.length, capGroups);
        let blankRowsCount = 0;
        let hostCss = null;
        if (diagEnabled) {
            const listRect = resultsList.getBoundingClientRect();
            const visibleRects = [];
            let lastMeasuredBottom = listRect.top;
            let reachedListBottom = stoppedEarly;
            for (const el of units) {
                const rect = el.getBoundingClientRect();
                lastMeasuredBottom = Math.max(lastMeasuredBottom, rect.bottom);
                if (rect.top >= listRect.bottom) {
                    reachedListBottom = true;
                    break;
                }
                if (rect.top >= listRect.top - 1 && rect.bottom <= listRect.bottom + 1) visibleRects.push(rect);
            }
            desktopExact = {
                rowHExact: Number((rowH || 0).toFixed(2)),
                listBottom: Math.round(listRect.bottom),
                lastVisibleRowBottom: visibleRects.length ? Math.round(Math.max(...visibleRects.map((r) => r.bottom))) : null,
                paddingTop: Math.round(listPadTop),
                paddingBottom: Math.round(listPadBottom),
            };
            rowsVisibleCount = visibleRects.length;
            blankRowsCount = reachedListBottom ? 0 : Math.floor(Math.max(0, listRect.bottom - (units.length ? lastMeasuredBottom : listRect.bottom)) / rowH);
            hostCss = {
                results: { height: getComputedStyle(results).height, maxHeight: getComputedStyle(results).maxHeight },
                dropdown: dropdown instanceof HTMLElement
                    ? { height: getComputedStyle(dropdown).height, maxHeight: getComputedStyle(dropdown).maxHeight }
                    : null,
            };
        }
        resultsList._wboDesktopFit = { contentH, rowH, px, mode, capPx, capGroups, N: capGroups, view: viewKind,
            minPx, pxFloorApplied, rowHeights: unitHeights.slice(0, Math.max(1, capGroups)).map((h) => Math.round(h)),
            rowSum: decided.rowSum, maxPx: decided.maxPx + extra, grewOnClick: viewKind === 'all' && clickFit && px > previousPx + 2,
            listH: actualH, containerH: hostSpaceH, pxEffective: actualH,
            clampedByContainer: decided.clamped || Math.abs(actualH - px) > 2,
            heightReapplied: heightWriteList.reapplied,
            rowsVisible: rowsVisibleCount,
            blankRows: blankRowsCount,
            firstBookRowClass,
            ...desktopExact,
            fitInputs: {
                formulaPx: decided.formulaPx + extra,
                minPx,
                hostSpaceH,
                viewportH: Math.round(globalThis.innerHeight || 800),
                containerHFrom: 'viewport-anchor@open',
                containerH: hostSpaceH,
            },
            heightStable: {
                expand: { clicks: recentPx.length, pxValues: recentPx, spread: pxSpread(recentPx) },
                collapse: { clicks: 0, pxValues: [], spread: 0 },
                grewOnClick: viewKind === 'all' && clickFit && px > previousPx + 2,
            },
            hostCss };
        noteDropdownLimitCap(resultsList._wboDesktopFit);
        _diag.capSnapshot = { ...resultsList._wboDesktopFit, source: 'open-snapshot', at: Date.now() };
        noteDropdownLimitStats({
            raw: _latestSettings?.allGroupsExpandLimit,
            mobile: false,
            resolved: allGroupsExpandLimit(_latestSettings, { mobile: false, tablet: isTabletViewport() }),
            stats: {
                sections: heads.length,
                expanded: expandedHead ? 1 : 0,
                collapsed: Math.max(0, heads.length - (expandedHead ? 1 : 0)),
            },
            listEl: resultsList,
        });
        // 248 / ①: one shared recorder for both desktop dropdowns; never null, never missing keys.
        if (diagEnabled) recordDesktopDropdownDiagnostics(_diag.lastRenderPath, heightAction, resultsList);
        onVisibleUnits?.(stoppedEarly ? null : units);
        return resultsList._wboDesktopFit;
    } catch { return null; }
}

/**
 * §48/S15: the ONLY writer for dropdown/list heights. Callers compute a target; this function
 * writes it, reads clientHeight back, and retries once when the layout clamped it.
 */
function applyDropdownHeight(el, { target, variable = '', property = 'max-height', clear = false, exact = false, action = 'open', view = '', gatedBy = '', record = true, onApplied = null, inst = '', pill = '' } = {}) {
    if (!(el instanceof HTMLElement)) return { target: 0, actual: 0, reapplied: false };
    const noteTrail = (actual) => {
        try {
            const trail = Array.isArray(_diag.heightTrail) ? _diag.heightTrail : [];
            trail.push({ at: Date.now(), action, view, inst, pill, gatedBy, target: Math.round(Number(target) || 0), actual });
            _diag.heightTrail = trail.slice(-6);
        } catch { /* ignore */ }
    };
    if (clear) {
        el.style.setProperty('max-height', 'none', 'important');
        // clear 不是"高度决策"，不读取 clientHeight 也不写进 heightTrail。
        return { target: 0, actual: 0, reapplied: false };
    }
    const px = Math.max(1, Math.round(Number(target) || 0));
    const write = () => {
        const next = `${px}px`;
        if (variable) {
            el.dataset.wboListMax = next;
            el.style.setProperty(variable, next);
        }
        if (exact) { el.style.setProperty('height', next, 'important'); el.style.setProperty('min-height', next, 'important'); } else { el.style.removeProperty('height'); el.style.removeProperty('min-height'); }
        el.style.setProperty('max-height', next, 'important');
    };
    write();
    let actual = Math.round(el.clientHeight);
    let reapplied = false;
    if (Math.abs(actual - px) > 2) {
        write();
        actual = Math.round(el.clientHeight);
        reapplied = true;
    }
    if (typeof onApplied === 'function') onApplied({ target: px, actual, reapplied });
    if (record) noteTrail(actual);
    return { target: px, actual, reapplied };
}

function applyPickerListCap(listEl, { isolated = false, collapsed = false, search = false, current = () => true, position = () => true } = {}) {
    if (!(listEl instanceof HTMLElement)) return null;
    const editor = listEl.closest('[data-wbo-editor-picker]');
    if (editor) syncMobileEditorCharacterRows(listEl);
    // S15/2.35.257: “全部”里的默认折叠仍属于 all 态；只有单组视图才有真正的 collapsed。
    if (!isolated) collapsed = false;
    let clampedRetried = false;
    const apply = () => {
        try {
            const capGroups = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
            const groupSections = [...listEl.querySelectorAll('.wbo-mp-sec:not(.wbo-mp-bare-sec)')];
            const groupCount = groupSections.length;
            const allSections = [...listEl.querySelectorAll('.wbo-mp-sec')];
            // 只用分组头测量行高：bare 行（当前角色/已全局）会随书名与胶囊变化，量它会抖。
            const firstBar = listEl.querySelector('.wbo-mp-sec-head') || listEl.querySelector('.wbo-mp-row') || listEl.querySelector('.wbo-dd-dir-row');
            const measured = Boolean(firstBar);
            // W7/X5：行高在本次打开内量一次就冻结，后续点击复用（否则首帧 39→32 会让 px 跳 6px）。
            let rowH = Math.max(28, Math.round(measured ? firstBar.getBoundingClientRect().height : 33));
            if (Number(listEl._wboRowHCache) > 0) rowH = Number(listEl._wboRowHCache);
            else if (measured) listEl._wboRowHCache = rowH;
            const capPx = Math.min(Math.round((globalThis.innerHeight || 800) * 0.58), 480);
            // W1/W7：可视空间只在本列表第一次打开时量一次（opener 底边 → 视口底），
            // 之后的点击/折叠一律复用缓存，绝不把"被自己压小的框"当输入。
            let hostSpaceH = Number(listEl._wboHostSpaceH);
            if (!(hostSpaceH > 0)) {
                const listRect0 = listEl.getBoundingClientRect();
                hostSpaceH = Math.max(0, Math.round((globalThis.innerHeight || 800) - listRect0.top - 8));
                listEl._wboHostSpaceH = hostSpaceH;
            }
            // §46.1: expand/collapse comes from the same store the renderer writes, never from
            // a DOM class that may land after this measurement.
            const sectionGid = (section) => {
                const toggle = section.querySelector('[data-mp-toggle]');
                return toggle?.getAttribute('data-mp-toggle') || '';
            };
            const drilldown = listEl.closest('.wbo-dd-drilldown');
            const sectionExpanded = (section) => {
                const gid = sectionGid(section);
                if (!gid) return true;
                // 钻取的前置区始终沿用目录的折叠键，单组只切换高度预算。
                if (drilldown && gid === EDITOR_GLOBALS_GROUP_ID) return readDropdownGroupFold(gid) === false;
                // 248 / ②: 合成块（全局 / 已收藏）没有保存键时必须默认折叠（AGENTS §0 R7）。
                // 有显式保存键才按用户的选择；expandedBlock 因此不会在无键时变成 __globals__。
                const view = String(listEl.dataset.wboActivePill || '');
                // 单组视图下嵌套的「全局世界书」使用 per-view 键，先于 synthetic 默认折叠判断。
                if (isolated && gid === EDITOR_GLOBALS_GROUP_ID && view && view !== EDITOR_GLOBALS_GROUP_ID) {
                    return readDropdownGroupFold(globalsFoldKeyForView(view), { isolated: true }) === false;
                }
                const synthetic = gid === EDITOR_GLOBALS_GROUP_ID || gid === SPECIAL_GROUPS.PINNED;
                const savedFold = readDropdownGroupFold(gid, { isolated });
                if (savedFold === undefined && synthetic) {
                    return isolated && gid === view
                        ? !isDropdownGroupCollapsed(gid, { isolated: true, activePill: view })
                        : false;
                }
                return savedFold === undefined
                    ? !isDropdownGroupCollapsed(gid, { isolated, activePill: view })
                    : !savedFold;
            };
            let contentH = 0;
            const unitHeights = [];
            const unitIsBook = [];
            // WHY: 钻取行之间还有前置区分隔、目录内边距和 gap，按滚动内容坐标量到每行底边。
            const origin = drilldown && !search ? listEl.getBoundingClientRect().top + listEl.clientTop - listEl.scrollTop : null;
            const addUnit = (unit, isBook) => {
                const rect = unit.getBoundingClientRect();
                const end = origin !== null && !unit.nextElementSibling && unit.parentElement.classList.contains('wbo-dd-dir-list')
                    ? unit.parentElement.getBoundingClientRect().bottom : rect.bottom;
                const h = origin === null ? rect.height : Math.max(rect.height, end - origin - contentH);
                contentH += h;
                unitHeights.push(h);
                unitIsBook.push(isBook);
            };
            // Beyond this point neither the first N rows nor the capped height can change.
            const enough = () => contentH >= capPx + rowH && unitHeights.length >= capGroups;
            for (const section of allSections) {
                if (enough()) break;
                if (!(section instanceof HTMLElement) || !section.getClientRects().length) continue;
                const head = section.querySelector(drilldown ? '.wbo-mp-sec-head' : ':scope > .wbo-mp-sec-head');
                if (head instanceof HTMLElement) addUnit(head, false);
                if (!sectionExpanded(section)) continue;
                const body = section.querySelector(':scope > .wbo-mp-sec-body');
                if (!(body instanceof HTMLElement)) continue;
                for (const child of body.children) {
                    if (enough()) break;
                    if (!(child instanceof HTMLElement) || !child.getClientRects().length) continue;
                    addUnit(child, true);
                }
            }
            if (allSections.length === 0) {
                const backbar = listEl.querySelector('.wbo-dd-group-backbar');
                if (backbar instanceof HTMLElement && backbar.getClientRects().length) {
                    addUnit(backbar, false);
                }
                for (const dirRow of listEl.querySelectorAll('.wbo-dd-dir-row')) {
                    if (enough()) break;
                    if (!(dirRow instanceof HTMLElement) || !dirRow.getClientRects().length) continue;
                    addUnit(dirRow, false);
                }
            }
            contentH = Math.max(0, Math.ceil(contentH));
            const expandedSections = collapsed
                ? []
                : allSections.filter((sec) => sectionExpanded(sec)
                    && sec.querySelector('.wbo-mp-sec-body .wbo-mp-row'));
            const expandedSection = expandedSections[expandedSections.length - 1] || null;
            const barsAbove = expandedSection ? allSections.indexOf(expandedSection) : 0;
            const bookRows = expandedSection ? [...expandedSection.querySelectorAll('.wbo-mp-row')] : [];
            const expandedBlock = expandedSection
                ? (sectionGid(expandedSection) || expandedSection.querySelector('.wbo-group-name')?.textContent?.trim() || 'unknown')
                : '';
            const bookRowH = Math.max(28, Math.round(bookRows[0]?.getBoundingClientRect().height || rowH - 1));
            const firstBookRowClass = String(bookRows[0]?.className || '');
            const bookCount = Math.min(bookRows.length, EXPANDED_ROWS);
            const expandedRaw = 0;
            // W1/W7：唯一公式。all = rowH×N+3（与内容/折叠无关）；single/search = min(N 行, contentH+2)。
            const viewKind = search ? 'search' : (isolated ? 'single' : 'all');
            const anyCollapsed = !search && allSections.some((sec) => sec.querySelector('[data-mp-toggle]') && !sectionExpanded(sec));
            const prevMax = Number(listEl._wboMaxPx) || 0;
            const decided = computeDropdownHeight({
                view: viewKind,
                rowH,
                N: capGroups,
                contentH,
                capPx,
                hostSpaceH,
                rowHeights: unitHeights,
                collapsed: viewKind === 'all' ? anyCollapsed : Boolean(collapsed),
            });
            if (viewKind === 'all') {
                if (!anyCollapsed) listEl._wboMaxPx = decided.maxPx;
                else {
                    // 收起态的 maxPx 不能只按"当前可见行"算；至少保留 N 行+余量的上限。
                    const floorMax = rowH * capGroups + Math.max(6, Math.ceil(rowH * 0.2));
                    decided.maxPx = Math.max(prevMax, floorMax, decided.maxPx);
                    decided.px = Math.min(decided.px, decided.maxPx);
                }
            }
            let px = decided.px;
            let mode = decided.mode;
            // 单组胶囊里"展开某组"仍是内容适配，但诊断沿用 expanded 标签（只影响读数，不影响公式）。
            if (isolated && expandedSection && bookCount >= 1) mode = 'expanded';
            const capped = decided.clamped;
            const minPx = decided.minPx;
            const pxFloorApplied = decided.pxFloorApplied;
            listEl.dataset.wboContentFloor = String(Math.min(capPx, contentH + 2));
            const sig = [
                isolated ? 'i' : 'a', collapsed ? 'c' : 'e', search ? 's' : '-',
                String(listEl.dataset.wboActivePill || ''),
                groupCount, capGroups, contentH, rowH,
                expandedSection ? `${barsAbove}:${bookCount}:${bookRowH}:${expandedBlock}` : '-',
                px, minPx, capped ? 1 : 0, hostSpaceH,
            ].join('|');
            const info = {
                state: search ? 'search' : (mode === 'collapsed' ? 'collapsed' : (isolated && expandedSection && bookCount >= 1 ? 'expanded' : (mode === 'n-bars' ? 'n-bars' : (isolated ? 'single' : 'fit')))),
                view: viewKind, isolated, collapsed: Boolean(collapsed || anyCollapsed), capped, mode, measured, search,
                groups: groupCount, capGroups, rowH, capPx, px, minPx, maxPx: decided.maxPx, rowSum: decided.rowSum,
                pxFloorApplied,
                contentH, barsAbove, bookCount, bookRowH, expandedRaw, expandedBlock,
                rowHeights: unitHeights.slice(0, Math.max(1, capGroups)).map((h) => Math.round(h)),
                expanded: isolated && Boolean(expandedSection) && bookCount >= 1,
                listH: listEl.clientHeight, containerH: hostSpaceH,
                pxEffective: px, clampedByContainer: capped, firstBookRowClass,
                fitInputs: {
                    formulaPx: decided.formulaPx,
                    minPx,
                    maxPx: decided.maxPx,
                    hostSpaceH,
                    viewportH: Math.round(globalThis.innerHeight || 800),
                    containerHFrom: 'viewport-anchor@open',
                    containerH: hostSpaceH,
                },
            };
            if (measured && listEl.dataset.wboCapSig === sig) return listEl._wboCapInfo || info;
            const action = mode === 'collapsed' ? 'collapse' : (anyCollapsed ? 'collapse' : (search ? 'open' : 'expand'));
            // §47 H3: apply non-shrinking flex & badge cap BEFORE height write/readback to avoid R/W thrash.
            listEl.style.setProperty('flex', '0 0 auto', 'important');
            // §44 removes every lower bound, including the old v2.35.235 min-height.
            listEl.style.removeProperty('--wbo-mp-list-min');
            listEl.dataset.wboListMin = '';
            if (!editor) capTextBadges(listEl);
            const heightWrite = applyDropdownHeight(listEl, {
                target: px,
                variable: '--wbo-mp-list-max',
                exact: mode === 'n-bars',
                action,
                view: String(listEl.dataset.wboActivePill || 'all'),
                gatedBy: mode,
            });
            const actualH = heightWrite.actual || Math.round(listEl.clientHeight);
            info.pxEffective = actualH;
            info.listH = actualH;
            info.heightReapplied = Boolean(heightWrite.reapplied);
            const diagEnabled = isDiagnosticSnapshotEnabled();
            let visibleUnits = 0;
            let visibleBookRows = 0;
            if (diagEnabled) {
                const listRect = listEl.getBoundingClientRect();
                let lastUnitBottom = null;
                for (const unit of listEl.querySelectorAll('.wbo-mp-row, .wbo-mp-sec-head, .wbo-dd-dir-row')) {
                    if (!unit.getClientRects().length) continue;
                    const { top, bottom } = unit.getBoundingClientRect();
                    if (top >= listRect.bottom) break;
                    if (bottom <= listRect.bottom + 1) lastUnitBottom = Math.max(lastUnitBottom ?? bottom, bottom);
                    if (bottom > listRect.top && top < listRect.bottom) visibleUnits++;
                    if (bottom > listRect.top && unit.classList.contains('wbo-mp-row')) visibleBookRows++;
                }
                const cs = getComputedStyle(listEl);
                info.rowHExact = Number(firstBar?.getBoundingClientRect().height.toFixed(2) || 0);
                info.listBottom = Math.round(listRect.bottom);
                info.lastVisibleRowBottom = Math.round(lastUnitBottom ?? listRect.top);
                info.paddingTop = Math.round(parseFloat(cs.paddingTop) || 0);
                info.paddingBottom = Math.round(parseFloat(cs.paddingBottom) || 0);
            } else {
                let accH = 0;
                for (let i = 0; i < unitHeights.length; i++) {
                    const h = unitHeights[i];
                    if (accH >= actualH) break;
                    if (accH + h > 0 && accH < actualH) {
                        visibleUnits++;
                        if (unitIsBook[i]) visibleBookRows++;
                    }
                    accH += h;
                }
                info.rowHExact = Number((rowH || 0).toFixed(2));
                info.listBottom = null;
                info.lastVisibleRowBottom = null;
                info.paddingTop = 0;
                info.paddingBottom = 0;
            }
            info.clampedByContainer = info.clampedByContainer || Math.abs(actualH - px) > 2;
            // W7：同一视图连点标题的 px 序列（诊断直接判极差）。
            {
                const history = Array.isArray(listEl._wboPxHistory) ? listEl._wboPxHistory : [];
                const prevPx = history.length ? history[history.length - 1].px : px;
                const phase = px < prevPx ? 'collapse' : (px > prevPx ? 'expand' : (history.at(-1)?.phase || 'expand'));
                history.push({ at: Date.now(), px, target: px, action, phase });
                listEl._wboPxHistory = history.slice(-12);
                const expandPx = listEl._wboPxHistory.filter((e) => e.phase === 'expand').slice(-5).map((e) => e.px);
                const collapsePx = listEl._wboPxHistory.filter((e) => e.phase === 'collapse').slice(-5).map((e) => e.px);
                info.grewOnClick = px > decided.maxPx + 2;
                info.heightStable = {
                    expand: { clicks: expandPx.length, pxValues: expandPx, spread: pxSpread(expandPx) },
                    collapse: { clicks: collapsePx.length, pxValues: collapsePx, spread: pxSpread(collapsePx) },
                    grewOnClick: info.grewOnClick,
                };
            }
            info.visibleBookRows = visibleBookRows;
            info.rowsVisible = isolated ? visibleBookRows : visibleUnits;
            if (diagEnabled) {
                const favSec = listEl.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
                const favBody = favSec?.querySelector(':scope > .wbo-mp-sec-body') || null;
                const favRows = favBody ? [...favBody.querySelectorAll('.wbo-mp-row')] : [];
                _diag.favorites = {
                    pinnedTotal: Array.isArray(_latestSettings?.pinnedBooks) ? _latestSettings.pinnedBooks.length : 0,
                    rowsRendered: favRows.length,
                    // W4/X5：该块存在（pinnedTotal>0）即 bodyRendered=true；折叠只是不渲染 body。
                    bodyRendered: Boolean(favSec) || (Array.isArray(_latestSettings?.pinnedBooks) && _latestSettings.pinnedBooks.length > 0),
                    neutralLine: Boolean(favBody?.querySelector('.wbo-favorites-only-globals'))
                        || (!favSec && Array.isArray(_latestSettings?.pinnedBooks) && _latestSettings.pinnedBooks.length > 0),
                    bodyH: favBody ? Math.round(favBody.getBoundingClientRect().height)
                        : (Array.isArray(_latestSettings?.pinnedBooks) && _latestSettings.pinnedBooks.length > 0 ? Math.max(1, Math.round(rowH)) : 0),
                    px: actualH,
                    contentH,
                };
            }
            info.blankRows = 0;
            info.clampedByContainer = Math.abs(actualH - px) > 2;
            info.capStaleRecomputed = false;
            if (info.clampedByContainer && !clampedRetried) {
                clampedRetried = true;
                info.capStaleRecomputed = true;
                try {
                    globalThis.requestAnimationFrame?.(() => {
                        if (!listEl.isConnected || !current()) return;
                        listEl.dataset.wboCapSig = '';
                        apply();
                    });
                } catch { /* ignore */ }
            }
            listEl._wboCapInfo = info;
            if (drilldown) listEl._wboDesktopFit = info;
            if (!collapsed && isolated && _latestSettings?.dropdownGroupFilterMode === 'inline' && position()) ensureActiveMobileHeadVisible(listEl);
            noteDropdownLimitCap(info);
            if (diagEnabled && listEl.dataset.wboInstanceRole && info.measured && info.rowHeights.length && info.pxEffective > 0) {
                const row = listEl.querySelector('.wbo-mp-row, .wbo-mp-sec-head, .wbo-dd-dir-row');
                updateDropdownInstance(listEl.dataset.wboInstanceRole, {
                    cap: { ...info, N: capGroups },
                    rowGeometry: { picker: measureRowGeometry(listEl, row) },
                    favorites: _diag.favorites,
                });
            }
            return info;
        } catch { return null; }
    };
    const first = apply();
    // 只在这种"首帧量不到行高"的情况下补测一次；量到了就不再排第二帧。
    if (first && !first.measured) {
        try {
            globalThis.requestAnimationFrame?.(() => {
                if (!listEl.isConnected || !current()) return;
                apply();
            });
        } catch { /* ignore */ }
    }
    return first;
}

function noteDropdownLimitStats({ raw, mobile, resolved, stats, listEl }) {
    try {
        const diagEnabled = isDiagnosticSnapshotEnabled();
        _diag.dropdownLimit = {
            cap: _diag.dropdownLimitCap || { mobile: false, px: 0, pxEffective: 0, rowsVisible: 0, blankRows: 0 },
            raw: raw === undefined ? '(默认)' : String(raw),
            mobile: Boolean(mobile),
            resolved,
            sections: stats?.sections ?? 0,
            expanded: stats?.expanded ?? 0,
            collapsed: stats?.collapsed ?? 0,
            listH: diagEnabled ? (listEl?.clientHeight ?? 0) : (_diag.dropdownLimitCap?.pxEffective ?? 0),
            scrollH: diagEnabled ? (listEl?.scrollHeight ?? 0) : 0,
            hostCss: diagEnabled ? (() => {
                const results = listEl?.closest?.('.select2-results');
                const dropdown = listEl?.closest?.('.select2-dropdown');
                if (!results) return null;
                const style = getComputedStyle(results);
                return {
                    results: { height: style.height, maxHeight: style.maxHeight },
                    dropdown: dropdown ? { height: getComputedStyle(dropdown).height, maxHeight: getComputedStyle(dropdown).maxHeight } : null,
                };
            })() : null,
            at: Date.now(),
        };
    } catch { /* ignore */ }
}

/**
 * 保证列表顶部那块「当前角色 / 已开启的全局世界书」（`.wbo-mp-bare-sec`）在可见范围内。
 *
 * 用户的验收标准（2026-11-30 真机）：**任何情况下**打开选择器、折叠或展开任何分组之后，
 * 顶部都应该看得到「当前角色」和「已开启的全局世界书」。
 * 折叠后列表变短，但 `scrollTop` 可能还停在把顶部那块顶出去的位置 —— 这里显式检查一次。
 *
 * 注意：**不要**用 `scrollIntoView()` —— 它会连带滚动外层容器（整个面板/抽屉跟着动）。
 * @param {HTMLElement} listEl
 */
function keepLeadingBareSectionVisible(listEl) {
    if (!(listEl instanceof HTMLElement)) return;
    const bare = listEl.querySelector('.wbo-mp-bare-sec');
    if (!(bare instanceof HTMLElement)) return;
    try {
        if (bare.getBoundingClientRect().top < listEl.getBoundingClientRect().top - 1) listEl.scrollTop = 0;
    } catch { /* ignore */ }
}

function installListScrollAffordance(listEl) {
    if (!(listEl instanceof HTMLElement) || listEl.dataset.wboScrollHint === '1') return null;
    listEl.dataset.wboScrollHint = '1';
    const hasStickyHeadOcclusion = listEl.id === 'wbo-mp-list' || listEl.id === 'wbo-pop-list';
    let timer = null;
    let syncFrame = null, disposed = false;
    let sectionCache = null;
    const clippedBodies = new Map();
    const restoreBodyClip = (body) => {
        const saved = clippedBodies.get(body);
        if (!saved) return;
        for (const [property, value] of Object.entries(saved)) {
            if (value.value) body.style.setProperty(property, value.value, value.priority);
            else body.style.removeProperty(property);
        }
        body.removeAttribute('data-wbo-sticky-head-clip-px');
        clippedBodies.delete(body);
    };
    const buildSectionCache = () => {
        const listRect = listEl.getBoundingClientRect();
        const listTop = listRect.top + (listEl.clientTop || 0);
        const curScroll = listEl.scrollTop || 0;
        const entries = [];
        for (const sec of listEl.querySelectorAll('.wbo-mp-sec')) {
            if (!(sec instanceof HTMLElement)) continue;
            const head = sec.querySelector('.wbo-mp-sec-head');
            const body = sec.querySelector('.wbo-mp-sec-body');
            if (!(head instanceof HTMLElement) || !(body instanceof HTMLElement)) continue;
            const secRect = sec.getBoundingClientRect();
            const headRect = head.getBoundingClientRect();
            const bodyRect = body.getBoundingClientRect();
            if (headRect.height <= 0 || bodyRect.height <= 0) continue;
            entries.push({
                head,
                body,
                headId: head.dataset.mpToggle || head.dataset.popToggle || null,
                secTop: secRect.top - listTop + curScroll,
                headHeight: headRect.height,
                bodyTop: bodyRect.top - listTop + curScroll,
                bodyHeight: bodyRect.height,
            });
        }
        sectionCache = { listTop, listHeight: listEl.clientHeight || listRect.height, entries };
        return sectionCache;
    };
    const syncStickyHeadOcclusion = () => {
        if (!hasStickyHeadOcclusion || disposed) return;
        const popover = listEl.closest('.wbo-mp-popover');
        if (!(popover instanceof HTMLElement) || popover.dataset.wboPalette !== 'host') {
            for (const body of [...clippedBodies.keys()]) restoreBodyClip(body);
            listEl._wboStickyHeadOcclusion = { enabled: false, clippedBodies: 0, maxClipPx: 0 };
            return;
        }
        const scrollTop = Math.round(listEl.scrollTop * 10) / 10;
        if (popover.style.getPropertyValue('--wbo-shared-head-cover')) {
            for (const body of [...clippedBodies.keys()]) restoreBodyClip(body);
            listEl._wboStickyHeadOcclusion = { enabled: true, strategy: 'solid-heading', scrollTop, clippedBodies: 0, maxClipPx: 0 };
            return;
        }
        // At the initial top position, no row can have scrolled under the sticky heading.
        // Avoid measuring headings and section bodies until a real overlap is possible.
        if (scrollTop <= 0.5) {
            for (const body of [...clippedBodies.keys()]) restoreBodyClip(body);
            listEl._wboStickyHeadOcclusion = { enabled: true, scrollTop, headId: null,
                headTop: null, headBottom: null, clippedBodies: 0, maxClipPx: 0 };
            return;
        }
        const cache = sectionCache || buildSectionCache();
        const nextClips = new Map();
        let activeEntry = null;
        let activeHeadBottomRel = 0;
        // Pure offset arithmetic: zero elementFromPoint and zero per-frame getBoundingClientRect.
        for (let i = 0; i < cache.entries.length; i += 1) {
            const entry = cache.entries[i];
            if (!entry.body.isConnected) continue;
            const secBottom = entry.bodyTop + entry.bodyHeight;
            if (scrollTop >= entry.secTop - 1 && secBottom > scrollTop + 1) {
                activeEntry = entry;
                activeHeadBottomRel = Math.min(entry.headHeight, secBottom - scrollTop);
                const bodyTopRel = entry.bodyTop - scrollTop;
                if (bodyTopRel < cache.listHeight) {
                    const clipPx = Math.max(0, Math.min(entry.bodyHeight, activeHeadBottomRel - bodyTopRel));
                    if (clipPx >= 1) nextClips.set(entry.body, Math.round(clipPx * 10) / 10);
                }
                break;
            }
        }
        for (const body of [...clippedBodies.keys()]) {
            if (!nextClips.has(body)) restoreBodyClip(body);
        }
        for (const [body, clipPx] of nextClips) {
            if (!clippedBodies.has(body)) {
                clippedBodies.set(body, Object.fromEntries(['clip-path', '-webkit-clip-path'].map((property) => [property, {
                    value: body.style.getPropertyValue(property),
                    priority: body.style.getPropertyPriority(property),
                }])));
            }
            const value = 'inset(' + clipPx + 'px 0px 0px 0px)';
            if (body.style.getPropertyValue('clip-path') !== value
                || body.style.getPropertyPriority('clip-path') !== 'important') {
                body.style.setProperty('clip-path', value, 'important');
                body.style.setProperty('-webkit-clip-path', value, 'important');
            }
            if (isDiagnosticSnapshotEnabled() && body.getAttribute('data-wbo-sticky-head-clip-px') !== String(clipPx)) {
                body.setAttribute('data-wbo-sticky-head-clip-px', String(clipPx));
            }
        }
        listEl._wboStickyHeadOcclusion = {
            enabled: true,
            scrollTop,
            headId: activeEntry ? activeEntry.headId : null,
            headTop: activeEntry ? Math.round(cache.listTop * 10) / 10 : null,
            headBottom: activeEntry ? Math.round((cache.listTop + activeHeadBottomRel) * 10) / 10 : null,
            clippedBodies: nextClips.size,
            maxClipPx: nextClips.size ? Math.max(...nextClips.values()) : 0,
        };
    };
    // 只在状态真的变化时才写 class：在 ResizeObserver 回调里改样式会再触发自己，
    // 真机上表现为 ResizeObserver loop completed with undelivered notifications。
    let lastEnd = null, lastScrollable = null;
    let draining = isPickerDraining(listEl);
    const syncEnd = () => {
        if (disposed || !listEl.isConnected) return;
        const atEnd = listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 4;
        const scrollable = listEl.scrollHeight > listEl.clientHeight + 4;
        if (atEnd !== lastEnd) {
            lastEnd = atEnd;
            listEl.classList.toggle('is-scroll-end', atEnd);
        }
        if (scrollable !== lastScrollable) {
            lastScrollable = scrollable;
            listEl.classList.toggle('is-scrollable', scrollable);
        }
    };
    let mo = null;
    const disconnect = () => {
        if (disposed) return;
        disposed = true;
        draining = false;
        try { mo?.disconnect(); } catch { /* ignore */ }
        listEl.removeEventListener('scroll', onScroll);
        if (syncFrame !== null) {
            cancelAnimationFrame(syncFrame);
            syncFrame = null;
        }
        for (const body of [...clippedBodies.keys()]) restoreBodyClip(body);
        sectionCache = null;
        listEl._wboStickyHeadOcclusion = null;
        listEl._wboSyncStickyHeadOcclusionNow = null;
        listEl._wboScheduleScrollAffordance = null;
        listEl._wboRowsInserted = null;
        listEl._wboSetDraining = null;
        if (timer) { clearTimeout(timer); timer = null; }
        delete listEl.dataset.wboScrollHint;
    };
    listEl._wboSyncStickyHeadOcclusionNow = () => {
        if (disposed || !listEl.isConnected) return;
        sectionCache = null;
        syncEnd();
        if (hasStickyHeadOcclusion) syncStickyHeadOcclusion();
    };
    let stickyOnly = false;
    const runSyncFrame = () => {
        syncFrame = null;
        if (disposed || !listEl.isConnected) return;
        if (!draining && !stickyOnly) syncEnd();
        if (!draining && stickyOnly) scheduleSyncFrame();
        if (hasStickyHeadOcclusion) syncStickyHeadOcclusion();
    };
    const scheduleSyncFrame = () => {
        if (disposed || syncFrame !== null || !listEl.isConnected) return;
        stickyOnly = draining;
        syncFrame = requestAnimationFrame(runSyncFrame);
    };
    listEl._wboSetDraining = (next) => {
        const flag = Boolean(next);
        if (draining === flag) return;
        draining = flag;
        if (!draining) {
            stickyOnly = false;
            sectionCache = null;
            scheduleSyncFrame();
        }
    };
    listEl._wboScheduleScrollAffordance = () => {
        sectionCache = null;
        scheduleSyncFrame();
    };
    const onScroll = () => {
        if (disposed) return;
        listEl.classList.add('is-scrolling');
        if (hasStickyHeadOcclusion) scheduleSyncFrame();
        else if (!draining) syncEnd();
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            timer = null;
            if (!disposed && listEl.isConnected) listEl.classList.remove('is-scrolling');
        }, 800);
    };
    listEl.addEventListener('scroll', onScroll, { passive: true });
    // 不用 ResizeObserver：在本列表上 observe 	size 再改 class 会自激（真机报 ResizeObserver loop）。
    // 改为「内容变化（MutationObserver）+ 窗口尺寸变化」两种时机重算，够用且绝不自激。
    const onMutations = records => {
        if (disposed) return;
        if (!listEl.isConnected) {
            disconnect();
            return;
        }
        const changed = new Set();
        for (const record of records || []) {
            const row = record.target.closest?.('.wbo-mp-character-row');
            if (row) changed.add(row);
        }
        if (changed.size) syncMobileEditorCharacterRows(listEl, [...changed]);
        sectionCache = null;
        scheduleSyncFrame();
    };
    if (typeof MutationObserver === 'function') mo = new MutationObserver(onMutations);
    // Drain only records belonging to this insertion (including whitespace and tail markers).
    // External changes queued before it still need a full refresh.
    listEl._wboRowsInserted = (owned, first, complete) => {
        draining = !complete;
        sectionCache = null;
        if (draining && lastEnd) {
            lastEnd = false;
            listEl.classList.toggle('is-scroll-end', false);
        }
        const records = mo?.takeRecords?.() || [];
        const external = records.filter(r => [...r.addedNodes, ...r.removedNodes].some(node => !owned.has(node)));
        if (external.length) onMutations(external);
        else if (complete) scheduleSyncFrame();
    };
    try { mo?.observe(listEl, { childList: true, subtree: true }); } catch { /* ignore */ }
    // 不挂 window resize：滚动 + 内容变化（MutationObserver）已足够，避免全局监听计数与泄漏。
    scheduleSyncFrame();
    // 返回回收句柄（AGENTS §21）：列表被移除时若不断开，这个 MO 会跟着 detached 节点一直活着。
    // 实测：开→关一次选择器 = MutationObserver created 3 / live 1（每次开合 +1）。
    return { disconnect };
}

export {
    applyDesktopResultsFit, applyDropdownHeight,
    applyPickerListCap,
    installListScrollAffordance,
    keepLeadingBareSectionVisible,
    noteDropdownLimitStats,
    recordDesktopDropdownDiagnostics,
};
