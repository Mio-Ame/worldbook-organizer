import { createSharedThemeObserver } from '../core/theme-observer.js';
import { bindDebouncedImeSearch } from '../search-input-helper.js';
/**
 * 第三方世界书下拉的"盲适配"分组器（248-squeeze / S12 重写）。
 *
 * 背景：有的世界书优化类扩展会把原生全局下拉整个换成自己的 DOM（不走 Select2）。
 * 我们不知道它的类名（也不许写死），所以只用**结构**找容器与行；找到之后：
 *
 *   - **适配层**只做一件事：把它的每一行映射成 `{ row, name, value, text }`；
 *   - 分组模型（已开启的全局世界书 / ★ 已收藏 / 普通分组 / 未分组最后）、胶囊、
 *     标题折叠、空态文案全部来自 `dropdown-model.js`，与主全局框、移动选择器同源；
 *   - 只调整显示顺序；宿主行的 DOM 顺序、data-value 与事件保持原样。
 *
 * 开关：`settings.foreignDropdownBar === true`（默认 true）。为 `false` 时**完全不碰**
 * 第三方 DOM（零副作用，AGENTS §12）。
 */

import { isLowMemMobile } from '../core/env.js';
import { ACTIVE_GLOBALS_LABEL, groupLabel, bookGroupLabel } from '../worldbook-labels.js';
import {
    _enhancedSearchKeyboardIntent,
    _latestClassification,
    _latestSettings,
    _diag,
    isNativeMobileSelectMode,
    isTabletViewport,
    toggleWorldPinFromNative,
    updateDropdownInstance,
} from './runtime-state.js';
import { cancelScheduledOpenSnapshot, captureOpenVisualSnapshot, createDropdownFilterBar, isDiagnosticSnapshotEnabled, measureRowGeometry, scheduleOpenSnapshot } from './dropdown-bar.js';
import {
    createHostWorldbookSurfaceReference,
    getOutsideDropdownPalette,
    syncPickerFontFollow,
} from './enhanced-theme.js';
import { setDropdownGroupCollapsed } from './fold-state.js';
import { getActiveGlobalWorldSet, getCurrentCharacterAvatar, getPowerUserSettings } from '../host.js';
import { SPECIAL_GROUPS, allGroupsExpandLimit, getEffectiveHiddenGroupIds, orderSectionsForExternalDropdown, shouldRevealAllExcludedGroups } from '../core/settings.js';
import { isBookVisibleInSelector } from '../core/classify.js';
import { isInternalPluginWorldbook } from '../core/entry-favorites.js';
import { BAR_HOST_SELECTOR, dropdownGeometryAnchors, ensureDropdownSurface, mountBarIntoDropdown, opaqueShellPaint, readDropdownBackground, syncDropdownTypography } from './bar-mount.js';
import { computeDropdownHeight } from './dropdown-height.js';
import { matchFoldControl, measureFoldRows, sampleFoldIcon, syncFoldControl, trackFoldState } from './fold-control.js';
import { createForeignReopenGuard } from './foreign-reopen-guard.js';
import { installGlobalScrollOcclusion } from './scroll-occlusion.js';
import {
    ALL_PILL,
    GLOBALS_BLOCK,
    PINNED_BLOCK,
    buildDropdownModel,
    shouldRenderBlock,
} from './dropdown-model.js';
import { matchesSearchTerms } from '../core/search-match.js';
import {
    DRILLDOWN_ENABLED_GROUP_ID,
    applyDrilldownHostClasses,
    clearDrilldownHostClasses,
    createDrilldownController,
    drilldownEmptyText,
    isDrilldownDropdownGroupMode, markDropdownMode,
    renderDrilldownBackbar,
    renderDrilldownDirectory,
} from './drilldown-controller.js';

/** 只按结构/语义猜，不写死任何第三方类名。 */
const CANDIDATE_ROOT_SELECTOR = [
    '[class*="-wi-global-selection"]',
    '[class*="-wi-global-selector"]',
    '[id*="-wi-global-selection"]',
    '[class*="-wi-global-dropdown"]',
].join(', ');

/** 246 M2: the vendor's self-built listbox (semantic fragments only; prefixes are opaque). */
const FOREIGN_DROPDOWN_SEL = '[class*="-wi-global-selector-dropdown"]';
const FOREIGN_OPTIONS_SEL = '[class*="-wi-global-selector-options"]';
const FOREIGN_ROW_SEL = '[class*="-wi-global-selector-option"]:not([class*="-wi-global-selector-options"]):not([class*="-wi-global-selector-search"])';
const FOREIGN_SEARCH_SEL = 'input[class*="-wi-global-selector-search"], [class*="-wi-global-selector-search-box"] input';
const FOREIGN_TRIGGER_SEL = '[class*="-wi-global-selector-display"]';
const FOREIGN_OPEN_TRIGGER_SEL = `${FOREIGN_TRIGGER_SEL}, [class*="-wi-global-selector-placeholder"], [role="button"][class*="-wi-global-selector"]`;
const FOREIGN_TRIGGER_ACTION_SEL = [
    '[class*="remove"]',
    '[class*="clear"]',
    '[class*="delete"]',
    '[class*="tag-close"]',
    '[class*="chip-close"]',
    '[data-remove]',
    'input',
    'textarea',
    'select',
    'button:not([class*="-wi-global-selector"])',
].join(', ');
const FOREIGN_BAR_CLASS = 'wbo-foreign-dd-bar';
const FOREIGN_HIDDEN_CLASS = 'wbo-foreign-pill-hidden';
const FOREIGN_HEAD_CLASS = 'wbo-foreign-group-head';
const FOREIGN_EMPTY_CLASS = 'wbo-foreign-empty';
const FOREIGN_MAX_CANDIDATES = 4;

const HEAD_ATTR = 'data-wbo-foreign-head';
const EMPTY_ATTR = 'data-wbo-foreign-empty';
const SLOT_ATTR = 'data-wbo-foreign-bar-slot';
const HIDDEN_CLASS = 'wbo-dd-forced-hidden';
const THROTTLE_MS = 160;

export const _foreignGroupingStats = {
    roots: 0,
    rows: 0,
    matched: 0,
    heads: 0,
    bars: 0,
    pills: 0,
    activePill: '',
    listRows: 0,
    listChildren: 0,
    barParent: '',
    boxH: 0,
    barH: 0,
    optionsH: 0,
    headsOrder: [],
    duplicateHeads: 0,
    emptyLines: [],
    disabled: '',
    candidates: [],
    candidateProbe: [],
    chosen: -1,
    fold: { hits: 0, misses: 0, lastLevel: 0, lastGid: '' },
    reopenGuard: { blocked: 0, blockedMouseDown: 0, lastMs: 0, lastEvent: '' },
    reason: '',
    at: 0,
};

/** Per-list state; kept across idempotent refreshes and disposed when the list leaves the DOM. */
const _foreignStates = new Map();

/**
 * R18 C-3: Per-list offscreen state for foreign/third-party drilldown mode.
 * Obeys all 6 offscreen ironclad rules:
 *  1) WeakMap<HTMLElement, OffscreenState> with allRows (origIndex), offscreenMap, offscreenSet
 *  2) Detached bucketed offscreenHolder + mutatingOffscreen guard + unknown-row vendor rebuild detection
 *  3) Drilldown search takeover via matchesSearchTerms + rAF chunk mount
 *  4) Real-time global counts computed from getActiveGlobalWorldSet() + live row checkbox/selected state
 *  5) Dual-path cleanup (restore in origIndex if list.isConnected; release refs if disconnected)
 *  6) fitForeignList includes .wbo-dd-dir-row, skips scrollOcclusion in L1, never mounts .wbo-foreign-bar-slot
 */
const _foreignOffscreenStates = new WeakMap();
const FOREIGN_DRILLDOWN_CHUNK = 28;

function isForeignRowEnabledLive(item, mountedSet) {
    if (!item?.row) return false;
    if (mountedSet?.has?.(item.name)) return true;
    const row = item.row;
    if (row.getAttribute?.('aria-selected') === 'true') return true;
    if (row.classList?.contains?.('selected') || row.classList?.contains?.('is-selected')) return true;
    const cb = row.querySelector?.('input[type="checkbox"]');
    return Boolean(cb && cb.checked);
}

function cancelForeignDrilldownChunkMount(offState) {
    if (!offState) return;
    offState.mountGen = (offState.mountGen || 0) + 1;
    if (offState.mountRaf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(offState.mountRaf);
        else clearTimeout(offState.mountRaf);
        offState.mountRaf = 0;
    }
}

function cleanupForeignOffscreen(state, { restoreIfConnected = true } = {}) {
    const list = state?.list;
    if (!list) return;
    const offState = _foreignOffscreenStates.get(list);
    if (!offState) return;
    if (offState.viewKey) offState.viewMemory?.save(list, offState.viewKey);
    offState.viewMemory?.cancel();
    cancelForeignDrilldownChunkMount(offState);
    offState.events.abort();
    delete list._wboDesktopFit;
    offState.backbarEl?.remove();
    offState.dirEl?.remove();
    if (restoreIfConnected && list.isConnected) {
        offState.mutatingOffscreen = true;
        try {
            list.querySelectorAll('.wbo-dd-dir-list, .wbo-dd-group-backbar, .wbo-dd-empty').forEach((el) => el.remove());
            const sorted = offState.originalRows;
            for (const item of sorted) {
                item.row.classList.remove(FOREIGN_HIDDEN_CLASS, HIDDEN_CLASS);
                item.row.style.removeProperty('--wbo-foreign-order');
                list.appendChild(item.row);
            }
            clearDrilldownHostClasses(list);
            clearDrilldownHostClasses(state.root);
            state.observer?.takeRecords?.();
        } finally {
            offState.mutatingOffscreen = false;
        }
    } else {
        offState.allRows = [];
        offState.allRowSet.clear();
        offState.offscreenMap.clear();
        offState.offscreenSet.clear();
        offState.offscreenHolder = null;
        offState.dirEl = null;
        offState.backbarEl = null;
    }
    _foreignOffscreenStates.delete(list);
}

function parkMountedRows(state, offState) {
    if (!offState || !offState.offscreenHolder) return;
    offState.mutatingOffscreen = true;
    try {
        // WHY: a directory return must only touch the rows actually mounted before cancellation.
        for (const row of offState.mountedRows) {
            offState.offscreenHolder.appendChild(row);
            offState.offscreenSet.add(row);
        }
        offState.mountedRows.clear();
        state.observer?.takeRecords?.();
    } finally {
        offState.mutatingOffscreen = false;
    }
}

function mountForeignDrilldownRowsChunked(state, offState, items, { pinnedSet, showOrigin = false } = {}) {
    cancelForeignDrilldownChunkMount(offState);
    const list = state.list;
    const gen = offState.mountGen;
    parkMountedRows(state, offState);
    offState.mutatingOffscreen = true;
    try {
        // Mount first screen chunk synchronously
        const firstBatch = items.slice(0, FOREIGN_DRILLDOWN_CHUNK);
        const frag = document.createDocumentFragment();
        for (const item of firstBatch) {
            item.row.classList.remove(FOREIGN_HIDDEN_CLASS, HIDDEN_CLASS);
            item.row.classList.add('wbo-foreign-option');
            item.row.style.removeProperty('--wbo-foreign-order');
            if (item.meta) ensureForeignActions(item.row, item.name, showOrigin, pinnedSet);

            offState.offscreenSet.delete(item.row);
            offState.mountedRows.add(item.row);
            frag.appendChild(item.row);
        }
        list.appendChild(frag);
        state.observer?.takeRecords?.();
    } finally {
        offState.mutatingOffscreen = false;
    }

    if (items.length <= FOREIGN_DRILLDOWN_CHUNK) return;

    let cursor = FOREIGN_DRILLDOWN_CHUNK;
    const pump = () => {
        offState.mountRaf = 0;
        if (gen !== offState.mountGen || !list.isConnected) return;
        const batch = items.slice(cursor, cursor + FOREIGN_DRILLDOWN_CHUNK);
        cursor += batch.length;
        if (!batch.length) return;
        offState.mutatingOffscreen = true;
        try {
            const frag = document.createDocumentFragment();
            for (const item of batch) {
                item.row.classList.remove(FOREIGN_HIDDEN_CLASS, HIDDEN_CLASS);
                item.row.classList.add('wbo-foreign-option');
                item.row.style.removeProperty('--wbo-foreign-order');
                if (item.meta) ensureForeignActions(item.row, item.name, showOrigin, pinnedSet);

                offState.offscreenSet.delete(item.row);
                offState.mountedRows.add(item.row);
                frag.appendChild(item.row);
            }
            list.appendChild(frag);
            offState.viewMemory?.progress();
            state.observer?.takeRecords?.();
        } finally {
            offState.mutatingOffscreen = false;
        }
        if (cursor < items.length) {
            offState.mountRaf = typeof requestAnimationFrame === 'function'
                ? requestAnimationFrame(pump)
                : setTimeout(pump, 16);
        }
    };
    offState.mountRaf = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(pump)
        : setTimeout(pump, 16);
}

function indexForeignRows(state, offState, mounted, pinned) {
    const { offscreenMap, mountedSet, pinnedItems, enabledCounts } = offState;
    const elements = new WeakMap();
    function update(item, enabled) {
        if (enabled === mountedSet.has(item)) return;
        if (enabled) mountedSet.add(item);
        else mountedSet.delete(item);
        const gid = item.groupId;
        enabledCounts.set(gid, (enabledCounts.get(gid) || 0) + (enabled ? 1 : -1));
        if (enabled || !pinned.has(item.name)) pinnedItems.delete(item);
        else pinnedItems.add(item);
    }
    for (const item of offState.allRows) {
        const gid = item.meta?.groupId || SPECIAL_GROUPS.UNGROUPED;
        item.groupId = gid;
        elements.set(item.row, item);
        if (!offscreenMap.has(gid)) offscreenMap.set(gid, []);
        offscreenMap.get(gid).push(item);
        if (pinned.has(item.name)) pinnedItems.add(item);
        update(item, isForeignRowEnabledLive(item, mounted));
    }
    offState.onPin = (row, enabled) => {
        const item = elements.get(row);
        if (!item) return;
        if (enabled) pinned.add(item.name);
        else pinned.delete(item.name);
        if (enabled && !mountedSet.has(item)) pinnedItems.add(item);
        else pinnedItems.delete(item);
    };
    state.list.addEventListener('change', event => {
        if (!event.target.matches?.('input[type="checkbox"]')) return;
        let row = event.target;
        while (row && row !== state.list && !elements.has(row)) row = row.parentElement;
        const item = elements.get(row);
        if (!item) return;
        update(item, event.target.checked);
        const id = offState.drilldownCtrl.getState().groupId;
        if (id !== DRILLDOWN_ENABLED_GROUP_ID && id !== SPECIAL_GROUPS.PINNED) return;
        // WHY: finish the host change dispatch before parking the row that fired it.
        if (offState.changeQueued) return;
        offState.changeQueued = true;
        queueMicrotask(() => {
            offState.changeQueued = false;
            if (offState.events.signal.aborted || !state.list.isConnected
                || offState.drilldownCtrl.getState().groupId !== id) return;
            const { search } = offState.current;
            if (search && !(id === DRILLDOWN_ENABLED_GROUP_ID ? mountedSet : pinnedItems).size) {
                if (state.searchBinding) state.searchBinding.reset();
                else search.value = '';
            }
            renderForeignDrilldown(state, offState, offState.current);
        });
    }, { capture: true, signal: offState.events.signal });
}

function buildForeignDrilldownGroups(offState, sections) {
    const { mountedSet, pinnedItems, offscreenMap, enabledCounts } = offState;
    const out = [];
    if (mountedSet.size) out.push({ id: DRILLDOWN_ENABLED_GROUP_ID, name: ACTIVE_GLOBALS_LABEL, count: mountedSet.size, isEnabledRow: true });
    if (pinnedItems.size) out.push({ id: SPECIAL_GROUPS.PINNED, name: '已收藏', count: pinnedItems.size });
    const labels = new Map(sections.map(sec => [sec.id, sec.name]));
    for (const gid of offscreenMap.keys()) if (!labels.has(gid)) labels.set(gid, gid === SPECIAL_GROUPS.UNGROUPED ? '未分组' : gid);
    for (const [id, name] of labels) {
        const count = offscreenMap.get(id)?.length;
        if (count) out.push({ id, name: groupLabel(id, name), count, enabledCount: enabledCounts.get(id) || 0 });
    }
    return out;
}

import { createViewScrollMemory } from './drilldown-controller.js';

function renderForeignDrilldown(state, offState, { sections, search, pinnedSet }) {
    const list = state.list;
    const { mountedSet } = offState;
    offState.current = { sections, search, pinnedSet };
    const query = String(state.searchBinding?.value ?? search?.value ?? '').trim();
    const searching = Boolean(query);
    if (!searching) offState.drilldownCtrl.resetSearchScope();
    const dirGroups = buildForeignDrilldownGroups(offState, sections);
    const ddState = offState.drilldownCtrl.syncGroups(dirGroups);
    const memory = offState.viewMemory ??= createViewScrollMemory('foreign:' + (state.root.id || 'global') + ':' + (getCurrentCharacterAvatar() || ''), () => _latestSettings?.rememberDropdownScroll !== false);
    const viewKey = JSON.stringify([ddState.view, ddState.groupId, query, ddState.searchAll]);
    const viewChanged = viewKey !== offState.viewKey;
    if (viewChanged && offState.viewKey) memory.save(list, offState.viewKey);
    if (viewChanged) memory.cancel();
    offState.viewKey = viewKey;
    const restoreView = () => { if (viewChanged) memory.restore(list, viewKey, () => offState.viewKey === viewKey && state.list === list); };
    // Never mount .wbo-foreign-bar-slot in drilldown mode (Rule 6)
    cancelForeignDrilldownChunkMount(offState);
    if (!offState.dirEl) {
        state.disposeBar?.();
        state.disposeBar = null;
        state.bar?.remove();
        state.bar = null;
        list.querySelectorAll(`[${HEAD_ATTR}="1"], [${EMPTY_ATTR}="1"], [${SLOT_ATTR}]`).forEach(el => el.remove());
        offState.dirEl = document.createElement('div');
        list.prepend(offState.dirEl);
    }
    function enter(id) {
        offState.drilldownCtrl.enterGroup(id);
        renderForeignDrilldown(state, offState, offState.current);
    }
    renderDrilldownDirectory(dirGroups, { container: offState.dirEl, onSelectGroup: enter });
    offState.empty?.remove();
    applyDrilldownHostClasses(state.root, ddState.view, searching);
    applyDrilldownHostClasses(list, ddState.view, searching);

    const handleBack = () => {
        if (state.searchBinding) state.searchBinding.reset();
        else if (search) search.value = '';
        offState.drilldownCtrl.backToDirectory();
        renderForeignDrilldown(state, offState, { sections, search, pinnedSet });
    };

    if (!searching && ddState.view === 'directory') {
        parkMountedRows(state, offState);
        offState.mutatingOffscreen = true;
        try {
            offState.backbarEl?.remove();
            state.units = [...offState.dirEl.querySelectorAll('.wbo-dd-dir-row')];
            state.visibleRows = [];
            state.observer?.takeRecords?.();
        } finally {
            offState.mutatingOffscreen = false;
        }
        const gen = offState.mountGen;
        offState.mountRaf = requestAnimationFrame(() => {
            offState.mountRaf = 0;
            if (gen === offState.mountGen && list.isConnected) { fitForeignList(state, 'open'); restoreView(); }
        });
        // Rule 6: skip scrollOcclusion in L1 directory
        return { matched: offState.allRows.length, heads: 0, bars: 0, pills: 0 };
    }

    // L2 group or search mode
    const filterItems = () => {
        let pool;
        if (ddState.view === 'group' && ddState.groupId && (!searching || !ddState.searchAll)) {
            if (ddState.groupId === DRILLDOWN_ENABLED_GROUP_ID) {
                pool = [...mountedSet];
            } else if (ddState.groupId === SPECIAL_GROUPS.PINNED) {
                pool = [...offState.pinnedItems];
            } else {
                pool = offState.offscreenMap.get(ddState.groupId) || [];
            }
        } else {
            pool = offState.allRows;
        }
        if (!searching) return pool;
        return pool.filter((item) => matchesSearchTerms(item.searchableText, query));
    };

    const matchedItems = filterItems();
    offState.mutatingOffscreen = true;
    try {
        if (ddState.view === 'group' && ddState.groupId) {
            const grp = offState.drilldownCtrl.getGroup(ddState.groupId);
            if (!offState.backbarEl) offState.backbarEl = document.createElement('div');
            renderDrilldownBackbar({
                bar: offState.backbarEl,
                title: ddState.searchAll ? '全部世界书' : grp?.name || ddState.groupId,
                count: matchedItems.length,
                showSearchAll: searching,
                searchAllActive: Boolean(ddState.searchAll),
                onBack: handleBack,
                onSearchAll: () => {
                    offState.drilldownCtrl.setSearchAll(true);
                    renderForeignDrilldown(state, offState, { sections, search, pinnedSet });
                },
            });
            offState.backbarEl.hidden = false;
            const listParent = list.parentElement;
            if (listParent) {
                if (offState.backbarEl.parentElement !== listParent || offState.backbarEl.nextSibling !== list) {
                    listParent.insertBefore(offState.backbarEl, list);
                }
            } else if (offState.backbarEl.parentElement !== list) {
                list.prepend(offState.backbarEl);
            }
        } else if (offState.backbarEl) {
            offState.backbarEl.hidden = true;
            offState.backbarEl.remove();
        }
        if (matchedItems.length === 0) {
            const empty = document.createElement('div');
            offState.empty = empty;
            empty.className = 'wbo-dd-empty';
            empty.textContent = drilldownEmptyText(ddState.searchAll ? null : offState.drilldownCtrl.getGroup());
            list.appendChild(empty);
        }
        state.observer?.takeRecords?.();
    } finally {
        offState.mutatingOffscreen = false;
    }

    mountForeignDrilldownRowsChunked(state, offState, matchedItems, { pinnedSet, showOrigin: Boolean(searching) });
    state.units = matchedItems.map((it) => it.row);
    state.visibleRows = state.units;
    fitForeignList(state, searching ? 'search' : 'pill');
    restoreView();
    state.scrollOcclusion?.refresh(state.visibleRows, { ordered: true });
    return { matched: matchedItems.length, heads: 0, bars: 0, pills: 0 };
}
const _reopenGuard = createForeignReopenGuard();
let _refreshing = false;

let _timer = null;
let _installed = false;
let _lastSignature = '';
let pendingOpen = null;

function normalizeText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
}

function isVisible(el) {
    try {
        return el instanceof HTMLElement && el.getClientRects().length > 0;
    } catch {
        return false;
    }
}

function findVisibleForeignLists() {
    return [...document.querySelectorAll(FOREIGN_OPTIONS_SEL)].filter((list) => list.isConnected && isVisible(list));
}

function hasVisibleForeignDropdown() {
    return [...document.querySelectorAll(`${FOREIGN_DROPDOWN_SEL}, ${FOREIGN_OPTIONS_SEL}`)].some(isVisible);
}

function matchEventTarget(event, selector) {
    const direct = event.target instanceof Element ? event.target : event.target?.parentElement;
    const hit = direct?.closest?.(selector);
    if (hit) return hit;
    return event.composedPath?.()?.find((node) => node instanceof HTMLElement && node.matches(selector)) || null;
}

function isForeignTriggerAction(event, trigger) {
    const target = event.target instanceof Element ? event.target : event.target?.parentElement;
    const action = target?.closest?.(FOREIGN_TRIGGER_ACTION_SEL);
    return Boolean(action && trigger && action !== trigger && trigger.contains(action));
}

/** 这本书名字 → 分组归属（用的就是设置面板/普通下拉同一套分类）。 */
function nameLookup() {
    const map = new Map();
    try {
        const byName = _latestClassification?.byName;
        if (byName && typeof byName.forEach === 'function') {
            byName.forEach((meta, name) => {
                const key = normalizeText(name);
                if (key) map.set(key, meta);
            });
        }
    } catch { /* ignore */ }
    return map;
}

/**
 * 每个容器"行列表是谁"的短时缓存（AGENTS §25 / 卡顿 M4）。
 * ① 只看两层（根 + 直接子元素），② 不调 `getComputedStyle`，③ 结果按容器缓存 250 ms。
 * 命中缓存时校验 `root.childElementCount` 与 `list.isConnected`。
 * @type {WeakMap<Element, { at: number, list: HTMLElement | null, rootCount: number }>}
 */
const _rowListCache = new WeakMap();
const ROW_LIST_TTL_MS = 250;

function findRowList(root, force = false) {
    const now = Date.now();
    const cached = force ? null : _rowListCache.get(root);
    if (cached
        && now - cached.at < ROW_LIST_TTL_MS
        && cached.rootCount === root.childElementCount
        && (cached.list === null || cached.list.isConnected)) {
        return cached.list;
    }
    let best = null;
    for (const el of [root, ...root.children]) {
        if (!(el instanceof HTMLElement)) continue;
        const count = el.children.length;
        if (count < 3) continue;
        let scrollable = false;
        try {
            scrollable = /(auto|scroll)/.test(el.style?.overflowY || '') || el.scrollHeight > el.clientHeight + 4;
        } catch { /* ignore */ }
        const score = count + (scrollable ? 1000 : 0);
        if (!best || score > best.score) best = { el, score };
    }
    const list = best?.el || null;
    _rowListCache.set(root, { at: now, list, rootCount: root.childElementCount });
    return list;
}

/**
 * 面板内联块 ≠ 下拉（2026-11-30 真机实证）：根在 #WorldInfo 内、且到面板之间没有
 * absolute/fixed 祖先 → 内联芯片条，不接管。
 */
function isInlinePanelBlock(root) {
    const panel = document.getElementById('WorldInfo');
    if (!panel || !panel.contains(root)) return false;
    let node = root;
    while (node && node !== panel) {
        try {
            const pos = getComputedStyle(node).position;
            if (pos === 'absolute' || pos === 'fixed') return false;
        } catch { /* ignore */ }
        node = node.parentElement;
    }
    return true;
}

function clearForeignArtifacts(list) {
    list.querySelectorAll(`[${HEAD_ATTR}="1"], [${EMPTY_ATTR}="1"], [${SLOT_ATTR}]`).forEach((el) => el.remove());
    list.querySelectorAll('.wbo-fold-shadowed').forEach((head) => head.classList.remove('wbo-fold-shadowed'));
    for (const row of [...list.children].filter(isForeignRow)) {
        row.classList.remove(FOREIGN_HIDDEN_CLASS, HIDDEN_CLASS, 'wbo-foreign-option');
        row.style.removeProperty('--wbo-foreign-order');
        row.querySelector('[data-wbo-foreign-actions]')?.remove();
        const name = row.querySelector('[data-wbo-foreign-title]');
        if (name) name.replaceWith(...name.childNodes);
    }
    list.classList.remove('wbo-foreign-options');
    list.style.removeProperty('--wbo-foreign-list-height');
}

function isForeignRow(el) {
    return el instanceof HTMLElement
        && !el.hasAttribute(HEAD_ATTR)
        && !el.hasAttribute(EMPTY_ATTR)
        && (el.matches(FOREIGN_ROW_SEL) || el.getAttribute('role') === 'option' || el.classList.contains('row'));
}

function findThirdPartyCandidates(options) {
    const lists = [...options].flatMap((list) => {
        if (!list.isConnected || !isVisible(list)) return [];
        const rows = [...list.children].filter(isForeignRow);
        const offState = _foreignOffscreenStates.get(list);
        const totalScore = offState ? offState.allRows.length : rows.length;
        if (!rows.length && !_foreignStates.has(list) && !offState) return [];
        return [{ list, rows, root: list.closest(FOREIGN_DROPDOWN_SEL) || list.parentElement,
            score: totalScore, frag: '-wi-global-selector-options' }];
    });
    const filtered = lists.filter((candidate) => !lists.some((other) => other !== candidate && other.list.contains(candidate.list)));
    filtered.sort((a, b) => b.score - a.score);
    return filtered.slice(0, FOREIGN_MAX_CANDIDATES);
}

export function bindForeignSearchAutoFocusGuard(search, signal, { onInput } = {}) {
    if (!search || !signal || signal.aborted) return;
    if (search.dataset) search.dataset.wboExplicitSearch = '1';
    let deliberate = false;
    let keyboardIntent = false;
    const activateSearch = () => { deliberate = true; };
    if (typeof onInput === 'function') {
        search.addEventListener('input', onInput, { signal });
    }
    search.addEventListener('pointerdown', activateSearch, { capture: true, signal });
    search.addEventListener('touchstart', activateSearch, { capture: true, passive: true, signal });
    globalThis.document?.addEventListener('keydown', (event) => {
        if (event?.key !== 'Tab') return;
        keyboardIntent = true;
        Promise.resolve().then(() => { keyboardIntent = false; });
    }, { capture: true, signal });
    search.addEventListener('focus', () => {
        if (!deliberate && !keyboardIntent && !_enhancedSearchKeyboardIntent) {
            search.blur?.();
        }
    }, { signal });
    search.addEventListener('blur', () => {
        deliberate = false;
        keyboardIntent = false;
    }, { signal });
    if (globalThis.document?.activeElement === search && !search.value?.trim() && !_enhancedSearchKeyboardIntent) {
        search.blur?.();
    }
}

function detachForeignSearch(state) {
    if (!state) return;
    state.searchBinding?.dispose();
    state.searchBinding = null;
    state.searchAbort?.abort();
    state.searchAbort = null;
    if (state.search?.dataset) delete state.search.dataset.wboExplicitSearch;
    state.search = null;
}

function disposeForeignState(state) {
    if (!state) return;
    if (isDiagnosticSnapshotEnabled() && state.bar && state.list) captureOpenVisualSnapshot('foreignGlobal', { root: state.root, bar: state.bar, list: state.list, entry: 'foreign-dropdown' });
    cancelScheduledOpenSnapshot(state.bar);
    delete state.root._wboRefreshSurface;
    delete state.root.dataset.wboDropdownMode;
    if (state.actionHydrateRaf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(state.actionHydrateRaf);
        else clearTimeout(state.actionHydrateRaf);
        state.actionHydrateRaf = 0;
    }
    state.actionHydrateGen = (state.actionHydrateGen || 0) + 1;
    state.observer.disconnect();
    state.handlers.abort();
    detachForeignSearch(state);
    state.disposeBar?.();
    state.bar?.remove();
    state.scrollOcclusion?.dispose();
    state.scrollOcclusion = null;
    state.releaseSurface?.();
    restoreForeignInlineBackdrop(state, state.root);
    state.root?.removeAttribute?.('data-wbo-foreign-surface');
    state.list.style.removeProperty('--wbo-dropdown-book-size');
    cleanupForeignOffscreen(state, { restoreIfConnected: true });
    if (state.list) clearForeignArtifacts(state.list);
}

function foreignPaintChannels(value) {
    const raw = String(value ?? '').trim();
    if (!raw || raw === 'transparent') return [0, 0, 0, 0];
    if (!/^rgba?\(/i.test(raw)) return null;
    const parts = raw.match(/[\d.]+/g)?.map(Number) || [];
    if (parts.length < 3) return null;
    return [parts[0], parts[1], parts[2], parts.length >= 4 ? parts[3] : 1];
}

function foreignPaintCss(paint) {
    const alpha = Number.isFinite(paint?.[3]) ? Math.max(0, Math.min(1, paint[3])) : 1;
    const r = Math.round(paint?.[0] ?? 0);
    const g = Math.round(paint?.[1] ?? 0);
    const b = Math.round(paint?.[2] ?? 0);
    return alpha < 0.999 ? `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})` : `rgb(${r}, ${g}, ${b})`;
}

function saveForeignInlineBackdrop(state, root) {
    if (state.inlineBackdropSaved || !root?.style) return;
    state.inlineBackdropSaved = {
        filter: root.style.getPropertyValue('backdrop-filter'),
        filterPriority: root.style.getPropertyPriority('backdrop-filter'),
        webkit: root.style.getPropertyValue('-webkit-backdrop-filter'),
        webkitPriority: root.style.getPropertyPriority('-webkit-backdrop-filter'),
    };
}

function restoreForeignInlineBackdrop(state, root) {
    const saved = state?.inlineBackdropSaved;
    if (!saved || !root?.style) return;
    if (saved.filter) root.style.setProperty('backdrop-filter', saved.filter, saved.filterPriority || '');
    else root.style.removeProperty('backdrop-filter');
    if (saved.webkit) root.style.setProperty('-webkit-backdrop-filter', saved.webkit, saved.webkitPriority || '');
    else root.style.removeProperty('-webkit-backdrop-filter');
    state.inlineBackdropSaved = null;
    root.removeAttribute?.('data-wbo-foreign-backdrop');
    root.removeAttribute?.('data-wbo-foreign-opaque-fallback');
}

function applyForeignBackdropOverride(state, root, surface) {
    if (!root?.style) return;
    if (Array.isArray(surface?.sampledShellPaint)) state.sampledHostShellPaint = surface.sampledShellPaint;
    const disabled = document.body?.classList?.contains('no-blur')
        || window.matchMedia?.('(prefers-reduced-transparency: reduce)')?.matches
        || globalThis.CSS?.supports?.('-webkit-touch-callout', 'none')
        || isLowMemMobile();
    const shellBackdrop = disabled ? 'none' : String(surface?.shellBackdrop || root.style.getPropertyValue('--wbo-dropdown-shell-backdrop') || '').trim();
    if (!disabled && (!shellBackdrop || shellBackdrop === 'none')) {
        restoreForeignInlineBackdrop(state, root);
        return;
    }
    saveForeignInlineBackdrop(state, root);
    root.style.setProperty('-webkit-backdrop-filter', shellBackdrop, 'important');
    root.style.setProperty('backdrop-filter', shellBackdrop, 'important');
    root.setAttribute?.('data-wbo-foreign-backdrop', '1');
    let computedBackdrop = '';
    try {
        const style = getComputedStyle(root);
        computedBackdrop = String(style.backdropFilter || style.webkitBackdropFilter || 'none').trim();
    } catch { computedBackdrop = 'none'; }
    if (!computedBackdrop || computedBackdrop === 'none') {
        const shellPaint = Array.isArray(surface?.shellPaint)
            ? surface.shellPaint
            : foreignPaintChannels(root.style.getPropertyValue('--wbo-dropdown-shell-base'));
        const alpha = Number.isFinite(shellPaint?.[3]) ? shellPaint[3] : 1;
        if (shellPaint && alpha < 0.55) {
            let opaque = null;
            try { opaque = opaqueShellPaint(shellPaint, getComputedStyle(root)); } catch { opaque = null; }
            if (!opaque) opaque = [shellPaint[0], shellPaint[1], shellPaint[2], 0.55];
            root.style.setProperty('--wbo-dropdown-shell-base', foreignPaintCss(opaque), 'important');
            root.setAttribute?.('data-wbo-foreign-opaque-fallback', '1');
        }
        return;
    }
    if (root.hasAttribute?.('data-wbo-foreign-opaque-fallback')) {
        root.removeAttribute?.('data-wbo-foreign-opaque-fallback');
    }
    const sampledShellPaint = state.sampledHostShellPaint || surface?.shellPaint;
    if (Array.isArray(sampledShellPaint)) {
        root.style.setProperty('--wbo-dropdown-shell-base', foreignPaintCss(sampledShellPaint));
    }
}

/** AC2：第三方行补上与主框同款的星标按钮（同一个类名/行为）。 */
function ensureForeignActions(row, name, showGroupPill, pinnedSet = null) {
    if (!(row instanceof HTMLElement) || !name) return;
    let button = row.querySelector('.wbo-s2-pin-btn');
    if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'wbo-s2-pin-btn';
        button.setAttribute('data-wbo-foreign-pin', '1');
        button.setAttribute('data-pin-world', name);
        button.setAttribute('aria-label', '收藏');
        const actions = document.createElement('span');
        actions.className = 'wbo-s2-right wbo-foreign-actions';
        actions.dataset.wboForeignActions = '1';
        const meta = _latestClassification?.byName?.get(String(name).trim());
        const hasCustomGroups = (_latestClassification?.customGroups?.length || 0) > 0;
        if (showGroupPill && meta && (hasCustomGroups || meta.isInCharGroup)) {
            const label = bookGroupLabel(meta);
            const badge = document.createElement('span');
            badge.className = `wbo-s2-badge${meta.isInCharGroup ? ' is-char' : ''}`;
            badge.title = label;
            badge.dataset.wboBadgeLabel = label;
            badge.setAttribute('aria-label', label);
            actions.append(badge);
        }
        const rawTitle = [...row.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
        if (rawTitle) {
            const title = document.createElement('span');
            title.className = 'wbo-s2-title';
            title.dataset.wboForeignTitle = '1';
            title.title = name;
            rawTitle.before(title);
            title.append(rawTitle);
        }
        actions.append(button);
        row.append(actions);
    }
    // Reused rows can alternate between aggregate search and a concrete group.
    const actions = isDrilldownDropdownGroupMode(_latestSettings) && button.closest('[data-wbo-foreign-actions]');
    if (actions) {
        const meta = _latestClassification?.byName?.get(name);
        const avatar = meta?.charOwners?.length ? getCurrentCharacterAvatar() : null;
        const current = avatar && meta.charOwners.some(owner => owner.avatar === avatar);
        for (const [selector, label] of [
            ['.is-current-char', current ? '当前角色' : ''],
            ['.wbo-s2-badge:not(.is-current-char)', showGroupPill && meta ? bookGroupLabel(meta) : ''],
        ]) {
            const existing = actions.querySelector(selector);
            if (!label) { existing?.remove(); continue; }
            if (existing?.title === label) continue;
            const badge = existing || document.createElement('span');
            badge.className = 'wbo-s2-badge' + (selector === '.is-current-char' ? ' is-current-char' : '');
            badge.title = badge.dataset.wboBadgeLabel = label;
            badge.setAttribute('aria-label', label);
            if (!existing) button.before(badge);
        }
    }
    const isPinned = pinnedSet
        ? pinnedSet.has(name)
        : (Array.isArray(_latestSettings?.pinnedBooks) && _latestSettings.pinnedBooks.includes(name));
    syncForeignPin(button, isPinned);
}

function delegateForeignPins(state) {
    // WHY: Stop the vendor option handler before the pointer reaches the row, but preserve click synthesis.
    const intercept = event => {
        if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
        const button = event.target?.closest?.('.wbo-s2-pin-btn[data-wbo-foreign-pin]');
        if (!button || !state.list.contains(button)) return;
        event.stopPropagation();
        if (event.type !== 'click') return;
        event.preventDefault();
        const name = button.getAttribute('data-pin-world');
        if (!name) return;
        const pinned = toggleWorldPinFromNative(name, { source: 'foreign' });
        syncForeignPin(button, pinned);
        _foreignOffscreenStates.get(state.list)?.onPin(button.parentElement.parentElement, pinned);
        scheduleForeignGrouping('pin');
    };
    for (const type of ['pointerdown', 'pointerup', 'keydown', 'click']) {
        state.list.addEventListener(type, intercept, { capture: true, signal: state.handlers.signal });
    }
}

function syncForeignPin(button, pinned) {
    button.classList.toggle('is-pinned', Boolean(pinned));
    button.setAttribute('aria-pressed', String(Boolean(pinned)));
    button.setAttribute('title', pinned ? '取消收藏' : '收藏世界书');
}

function makeForeignBar(pills, active, onPick, expanded) {
    const { barEl: bar, dispose } = createDropdownFilterBar(pills, active, FOREIGN_BAR_CLASS, { remember: false, expanded, namesOnly: true });
    bar.setAttribute('data-wbo-foreign-bar', '1');
    bar.addEventListener('click', (event) => {
        const pill = event.target instanceof Element ? event.target.closest('[data-wbo-pill]') : null;
        if (!pill) return;
        event.preventDefault();
        event.stopPropagation();
        onPick(pill.getAttribute('data-wbo-pill') || ALL_PILL);
    });
    return { bar, dispose };
}

/** 标题也允许点击折叠（R3 补充）；不吞点击行。 */
function styleHead(head, collapsed) {
    head.style.cssText = [
        'display:block',
        'box-sizing:border-box',
        'width:100%',
        'padding:5px 8px',
        'margin:2px 0',
        'line-height:1.5',
        'cursor:pointer',
        'color:inherit',
        'user-select:none',
    ].join(';');
    head.className = `wbo-dd-group-head ${FOREIGN_HEAD_CLASS}${collapsed ? ' is-collapsed' : ''}`;
    head.setAttribute('role', 'button');
    head.tabIndex = 0;
    head.setAttribute('aria-expanded', String(!collapsed));
}

function styleEmpty(el) {
    el.style.cssText = [
        'display:block',
        'box-sizing:border-box',
        'width:100%',
        'padding:6px 8px',
        'margin:0',
        'font-size:var(--wbo-fs-sm, 12px)',
        'line-height:1.5',
        'opacity:0.7',
        'pointer-events:none',
        'user-select:none',
    ].join(';');
    el.className = FOREIGN_EMPTY_CLASS;
    el.setAttribute(EMPTY_ATTR, '1');
}

/** 行 → { row, name, value, text }（唯一适配层）。 */
function mapForeignRow(row) {
    const value = String(
        row.dataset?.value
        || row.getAttribute('data-value')
        || row.getAttribute('data-wbo-world')
        || '',
    ).trim();
    const text = normalizeText([...row.childNodes]
        .filter((node) => !node.hasAttribute?.('data-wbo-foreign-actions'))
        .map((node) => node.textContent).join(''));
    return { row, value, text, name: value || text };
}

export function makeResolver(lookup) {
    return (text, value) => {
        // WHY: Numeric data-value is usually a position. A numeric title still wins by exact text.
        const exact = lookup.get(text);
        if (exact) return exact;
        if (value && value !== text && lookup.has(value)) return lookup.get(value);
        if (!text || text.length > 80 || /^\d+$/.test(text)) return null;
        for (let n = 1; n <= 6 && n < text.length; n++) {
            const known = lookup.get(text.slice(0, -n));
            if (known) return known;
        }
        return null;
    };
}


export function sampleDropdownControls(rows) {
    return {
        pinBtn: rows.length > 0 && rows.every((row) => row.querySelector('.wbo-s2-pin-btn')),
        checkbox: rows.some((row) => row.querySelector('input[type="checkbox"], [role="checkbox"]')),
        badges: rows.some((row) => row.querySelector('.wbo-s2-badge:not(.is-more), .wbo-origin-badge')),
    };
}

export function sampleDropdownBarControls(bar) {
    const scroll = bar?.querySelector('.wbo-dd-pill-scroll') || bar;
    const expand = bar?.querySelector('button.wbo-pill-expand-btn');
    return {
        expandBtn: Boolean(expand && !expand.disabled),
        scrollable: Boolean(scroll && (/^(auto|scroll)$/.test(getComputedStyle(scroll).overflowX)
            || expand?.getAttribute('aria-expanded') === 'true')),
    };
}

function hashStructure(value) {
    const text = JSON.stringify(value);
    let hash = 5381;
    for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
    return String(hash >>> 0);
}

function refreshParityFor(state) {
    const { list, blocks, bar } = state;
    const parity = { foreign: {
        titles: hashStructure(blocks.map((block) => block.label + ' (' + block.count + ')')),
        pills: hashStructure([...(bar?.querySelectorAll('[data-wbo-pill]') || [])].map((pill) => pill.textContent.trim())),
        folds: hashStructure(blocks.map((block) => block.id + ':' + Number(isBlockCollapsed(state, block)))),
        emptyText: hashStructure([...list.querySelectorAll('[data-wbo-foreign-empty]')].map((el) => el.textContent.trim())),
        controls: hashStructure(sampleDropdownControls(blocks.flatMap(block => state.blockRows.get(block.id)))),
        barControls: sampleDropdownBarControls(bar),
    }, activePill: state.active };
    _foreignGroupingStats.parity = parity;
    syncForeignPrimaryParity(_diag.primaryParityByPill?.[state.active], state.active);
}

export function syncForeignPrimaryParity(primary, pill) {
    const parity = _foreignGroupingStats.parity;
    if (!primary || !parity?.foreign || parity.activePill !== pill) return;
    parity.primary = { ...primary };
    parity.equal = Object.keys(parity.foreign).every((key) => JSON.stringify(parity.foreign[key]) === JSON.stringify(primary[key]));
}

function foldKey(pill, gid) {
    return pill === ALL_PILL ? gid : gid + '@' + pill;
}

function isBlockCollapsed(state, block) {
    const key = foldKey(state.active, block.id);
    const values = state.active === ALL_PILL ? state.foldAll : state.foldSingle;
    return Object.hasOwn(values, key) ? Boolean(values[key]) : Boolean(block.defaultCollapsed);
}

function writeForeignFold(state, gid, collapsed) {
    const isolated = state.active !== ALL_PILL;
    const key = foldKey(state.active, gid);
    (isolated ? state.foldSingle : state.foldAll)[key] = collapsed;
    setDropdownGroupCollapsed(key, collapsed, { isolated, user: true });
}

function syncForeignHeadTop(state) {
    const list = state?.list;
    if (!list?.style) return;
    const bar = state.bar || list.querySelector?.('.wbo-foreign-bar-slot .wbo-foreign-dd-bar, .wbo-foreign-dd-bar');
    const height = Math.ceil(bar?.getBoundingClientRect?.().height || 0);
    if (height > 0) list.style.setProperty('--wbo-foreign-head-top', `${height}px`);
}

function fitForeignList(state, action) {
    const { list, root, bar, units } = state;
    const sourceUnits = (units && units.length)
        ? units
        : [...list.querySelectorAll('.wbo-dd-dir-row')];
    const visible = [];
    for (const row of sourceUnits) {
        if (row.classList.contains(HIDDEN_CLASS) || row.classList.contains(FOREIGN_HIDDEN_CLASS)
            || row.hidden || row.style.display === 'none') continue;
        visible.push(row);
        if (visible.length === 24) break;
    }
    state.sample = visible;
    const beforeRects = visible.map((row) => row.getBoundingClientRect());
    const heights = beforeRects.map((rect) => rect.height);
    const barH = Math.round(bar?.getBoundingClientRect().height || 0);
    const N = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
    const collapsed = action === 'collapse' || (action === 'sync' && state.heightCollapsed);
    const isFold = action === 'collapse' || action === 'expand';
    const capPx = Math.min(480, Math.round(window.innerHeight * 0.58));
    if (!isFold) {
        const listTop = list.getBoundingClientRect().top;
        const rootTop = root.getBoundingClientRect().top;
        const rootMax = Number.parseFloat(getComputedStyle(root).maxHeight) || Infinity;
        state.hostSpaceH = Math.max(1, Math.min(window.innerHeight - listTop - 8, rootMax - (listTop - rootTop)));
    }
    const listStyle = getComputedStyle(list);
    const padding = (Number.parseFloat(listStyle.paddingTop) || 0) + (Number.parseFloat(listStyle.paddingBottom) || 0);
    const firstPage = beforeRects.slice(0, N);
    const occupied = firstPage.length ? firstPage.at(-1).bottom - firstPage[0].top : 0;
    const leading = firstPage.length ? Math.max(barH, firstPage[0].top - list.getBoundingClientRect().top + list.scrollTop) : barH;
    const extra = Math.ceil(leading + padding + Math.max(0, occupied - heights.slice(0, N).reduce((sum, value) => sum + value, 0)));
    const contentH = heights.reduce((sum, height) => sum + height, 0);
    const rowH = Math.max(18, Math.round(heights[0] || 32));
    const isDrilldownGroup = root.classList.contains('is-drilldown-group') || list.classList.contains('is-drilldown-group');
    const view = String(state.searchBinding?.value || '').trim() ? 'search' : isDrilldownGroup ? 'single'
        : list.classList.contains('is-drilldown-dir') || state.active === ALL_PILL ? 'all' : 'single';
    const height = computeDropdownHeight({
        view,
        rowH, N, contentH, capPx: Math.max(1, capPx - extra),
        hostSpaceH: Math.max(1, state.hostSpaceH - extra), rowHeights: heights, collapsed,
    });
    let target = height.px + extra;
    // H1: the sticky bar sits inside the list, so the row window is target - barH.
    // If the viewport has room, raise the total until N real row boxes fit; never below R16.
    const stickyH = Math.ceil(bar?.getBoundingClientRect().height || 0);
    const rowWindow = Math.ceil((height.rowSum || 0) + height.slack);
    const viewportSpace = Math.max(1, window.innerHeight - list.getBoundingClientRect().top - 8);
    const minTotal = rowWindow + stickyH + Math.ceil(padding);
    // H1: never exceed the R16 ceiling (height.maxPx + extra); only lift a too-small frame.
    // H2: only the full "all" view must show N rows; short groups/search fit their content.
    if (!collapsed && view === 'all' && minTotal <= viewportSpace) target = Math.min(Math.max(target, minTotal), height.maxPx + extra);
    if (bar) syncForeignHeadTop(state);
    const fitKey = JSON.stringify([view, state.active, _foreignOffscreenStates.get(list)?.viewKey || '']);
    const preserveCeiling = action === 'collapse' && state.fitKey === fitKey;
    if (preserveCeiling && state.px) target = Math.min(state.px, target);
    state.fitKey = fitKey;
    const before = state.px;
    if (target !== before || !list.style.getPropertyValue('--wbo-foreign-list-height')) {
        list.style.setProperty('--wbo-foreign-list-height', target + 'px');
    }
    if (isFold) {
        const top = beforeRects[0]?.top || 0;
        state.sampleFullyVisible = beforeRects.filter((rect, i) => visible[i].classList.contains('wbo-foreign-option')
            && rect.top >= top && rect.bottom <= top + target - leading + 1).length;
    }
    state.px = target;
    state.heightCollapsed = collapsed;
    // WHY: Keep a usable cap without forcing layout after writing the new list height.
    const pxEffective = target;
    state.cap = { ...height, view, rowH, N, px: target, pxEffective, maxPx: height.maxPx + extra,
        contentH: Math.round(contentH + extra), hostSpaceH: state.hostSpaceH, capPx, leading, extra,
        rowHeights: heights.slice(0, N), rowHExact: heights[0] ?? null };
    if (list.classList.contains('wbo-dd-drilldown')) list._wboDesktopFit = state.cap;
    Object.assign(_foreignGroupingStats, { barH, cap: state.cap });
}

export function collectForeignDiagnostics() {
    const state = [..._foreignStates.values()].find(item => item.model && item.cap && isVisible(item.list));
    if (!state) return;
    const { list, root, bar, sample: visible, cap } = state;
    const { px: target, rowHeights: heights, N } = cap;
    const rowH = Math.max(18, Math.round(heights[0] || 32));
    const barH = Math.round(bar?.getBoundingClientRect().height || 0);
    _foreignGroupingStats.candidateProbe = [...document.querySelectorAll(FOREIGN_OPTIONS_SEL)].map(candidate => {
        const rows = [...candidate.children].filter(isForeignRow);
        return { visible: isVisible(candidate), children: candidate.children.length, rows: rows.length,
            visibleRows: rows.filter(row => !row.classList.contains(HIDDEN_CLASS) && !row.classList.contains(FOREIGN_HIDDEN_CLASS)).length };
    });
    const pxEffective = list.clientHeight;
    const listBottom = list.getBoundingClientRect().bottom - list.clientTop;
    const rects = visible.map((row) => row.getBoundingClientRect());
    const visibleTop = Math.max(listBottom - pxEffective, bar?.getBoundingClientRect().bottom || 0);
    const visibleBottoms = rects
        .filter((rect) => rect.top >= visibleTop - 1 && rect.bottom <= listBottom + 1)
        .map((rect) => rect.bottom);
    const boxH = Math.round(root.getBoundingClientRect().height);
    Object.assign(_foreignGroupingStats, {
        barH, boxH, optionsH: Math.max(0, boxH - 2),
        cap: {
            ...cap, pxEffective, containerH: boxH,
            visibleTop,
            clampedByContainer: Math.abs(target - pxEffective) > 2, rowHeights: heights.slice(0, N),
            rowHExact: heights[0] ?? null, rowsVisible: visibleBottoms.length, listBottom, lastVisibleRowBottom: visibleBottoms.at(-1) ?? null,
            blankRows: Math.floor(Math.max(0, listBottom - (rects.at(-1)?.bottom ?? listBottom)) / rowH),
        },
    });
    const scrollbarWidth = list.offsetWidth - list.clientWidth;
    const listVisibleRight = list.getBoundingClientRect().right - scrollbarWidth;
    const starRows = visible.flatMap((row) => {
        const star = row.querySelector('.wbo-s2-pin-btn');
        if (!star) return [];
        const starRight = star.getBoundingClientRect().right;
        return [{ row, star, starRight, gap: listVisibleRight - starRight }];
    });
    const first = starRows[0];
    _foreignGroupingStats.actions = first ? { listVisibleRight, starRight: first.starRight, gap: first.gap, scrollbarWidth,
        actionsWidth: first.star.parentElement.getBoundingClientRect().width, rowRight: first.row.getBoundingClientRect().right,
        sampledRows: starRows.length, gapMin: Math.min(...starRows.map(({ gap }) => gap)), gapMax: Math.max(...starRows.map(({ gap }) => gap)) } : null;
    collectForeignFold(state);
}

const FOREIGN_SYNC_HYDRATE_LIMIT = 28;

function applyForeignVisibility(state, action, foldedGid = '') {
    const { model, blocks, bar, blockRows, heads, empties } = state;
    if (state.actionHydrateRaf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(state.actionHydrateRaf);
        else clearTimeout(state.actionHydrateRaf);
        state.actionHydrateRaf = 0;
    }
    state.actionHydrateGen = (state.actionHydrateGen || 0) + 1;
    const hydrateGen = state.actionHydrateGen;
    state.visibleRows = [];
    const visibleIds = new Set(blocks.map((block) => block.id));
    const deferredHydrate = [];
    const expandedHydrate = [];
    let syncHydrated = 0;
    let orderIdx = 1;
    for (const block of model.blocks) {
        const inView = visibleIds.has(block.id);
        const collapsed = isBlockCollapsed(state, block);
        const hidden = !inView || collapsed;
        const head = heads.get(block.id);
        if (head) {
            syncFoldControl(head, collapsed);
            if (inView) head.style.setProperty('--wbo-foreign-order', String(orderIdx++));
        }
        const empty = empties.get(block.id);
        if (empty) {
            empty.style.display = collapsed ? 'none' : '';
            if (!collapsed && inView) empty.style.setProperty('--wbo-foreign-order', String(orderIdx++));
        }
        const showPill = false;
        for (const row of blockRows.get(block.id)) {
            row.classList.toggle(FOREIGN_HIDDEN_CLASS, hidden);
            row.classList.toggle(HIDDEN_CLASS, hidden);
            if (!hidden) {
                row.style.setProperty('--wbo-foreign-order', String(orderIdx++));
                if (!row.querySelector('[data-wbo-foreign-actions]')) {
                    if (action === 'expand' && block.id === foldedGid) {
                        expandedHydrate.push({ row, showPill });
                    } else if (syncHydrated < FOREIGN_SYNC_HYDRATE_LIMIT) {
                        ensureForeignActions(row, state.names.get(row), showPill, state.pinned);
                        syncHydrated += 1;
                    } else {
                        deferredHydrate.push({ row, showPill });
                    }
                }
                state.visibleRows.push(row);
            }
        }
    }
    for (const row of state.hiddenRows) row.classList.add(FOREIGN_HIDDEN_CLASS, HIDDEN_CLASS);
    state.observer.takeRecords();
    // Newly expanded rows get controls before other groups' backlog; keep
    // each frame bounded and avoid spreading a large library as arguments.
    const pendingHydrate = expandedHydrate.length ? expandedHydrate.concat(deferredHydrate) : deferredHydrate;
    if (pendingHydrate.length > 0) {
        let cursor = 0;
        const pump = () => {
            state.actionHydrateRaf = 0;
            if (hydrateGen !== state.actionHydrateGen || !state.list?.isConnected) return;
            const end = Math.min(pendingHydrate.length, cursor + FOREIGN_SYNC_HYDRATE_LIMIT);
            for (; cursor < end; cursor += 1) {
                const item = pendingHydrate[cursor];
                if (!item.row.isConnected || item.row.classList.contains(FOREIGN_HIDDEN_CLASS)) continue;
                if (!item.row.querySelector('[data-wbo-foreign-actions]')) {
                    ensureForeignActions(item.row, state.names.get(item.row), item.showPill, state.pinned);
                }
            }
            state.observer.takeRecords();
            if (cursor < pendingHydrate.length) {
                state.actionHydrateRaf = typeof requestAnimationFrame === 'function'
                    ? requestAnimationFrame(pump)
                    : setTimeout(pump, 0);
            }
        };
        state.actionHydrateRaf = typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame(pump)
            : setTimeout(pump, 0);
    }
    fitForeignList(state, action);
    state.scrollOcclusion?.refresh(state.visibleRows, { ordered: true });
    if (foldedGid) {
        state.lastFold = { foldedGid, action };
        const rowsTotal = blockRows.get(foldedGid).length;
        const collapsed = action === 'collapse';
        // Preserve both directions for a later export without measuring every folded row.
        state.foldStates = trackFoldState(state.foldStates, state.active, foldedGid, collapsed, {
            gid: foldedGid, rowsTotal, rowsHidden: collapsed ? rowsTotal : 0, rowsVisible: collapsed ? 0 : rowsTotal,
            rowsFullyVisible: collapsed ? 0 : state.sampleFullyVisible, px: state.px, pxEffective: state.px,
        });
    } else if (action === 'pill') state.lastFold = null;
}

function collectForeignFold(state) {
    const { blocks, bar, blockRows, heads, empties } = state;
    const { foldedGid, action } = state.lastFold || {};
    const sampled = [...heads].filter(([gid]) => gid === foldedGid);
    for (const entry of heads) if (entry[0] !== foldedGid && sampled.length < 3) sampled.push(entry);
    _foreignGroupingStats.headIcon = sampled.map(([gid, head]) => ({ gid, ...sampleFoldIcon(head) }));
    _foreignGroupingStats.headIconSource = _foreignGroupingStats.headIcon[0]?.source || 'none';
    if (foldedGid && blockRows.has(foldedGid)) {
        const rows = blockRows.get(foldedGid);
        const { rowsFullyVisible, ...visibility } = measureFoldRows(state.list, rows.slice(0, 24), bar);
        if (rows.length > 24) {
            visibility.rowsTotal = rows.length;
            visibility.rowsHidden = rows.reduce((n, row) => n + Number(row.classList.contains(HIDDEN_CLASS)), 0);
            visibility.rowsVisible = rows.length - visibility.rowsHidden;
        }
        _foreignGroupingStats.foldResult = { gid: foldedGid, ...visibility };
        const { px, pxEffective } = _foreignGroupingStats.cap;
        state.foldStates = trackFoldState(state.foldStates, state.active, foldedGid, action === 'collapse',
            { ..._foreignGroupingStats.foldResult, rowsFullyVisible, px, pxEffective });
    }
    const favRows = blockRows.get(PINNED_BLOCK) || [];
    const body = [...favRows.slice(0, 24), empties.get(PINNED_BLOCK)].filter(isVisible);
    const pinHead = heads.get(PINNED_BLOCK);
    const { cap, actions, fold, foldResult, headIcon, barAttachOk, barAttachReverted, barParentChain, hostGeometry } = _foreignGroupingStats;
    if (cap.pxEffective > 0 && cap.rowHeights.length) {
        const geometryFor = (id) => measureRowGeometry(state.list, blockRows.get(id)?.slice(0, 24).find(isVisible) || heads.get(id), id)
            || { absentBecause: 'no-visible-row-or-heading' };
        const normal = blocks.find(({ id }) => id !== GLOBALS_BLOCK && id !== PINNED_BLOCK);
        updateDropdownInstance('foreignGlobal', {
            cap, rowGeometry: { ...(actions ? { actions } : {}), globals: geometryFor(GLOBALS_BLOCK),
                favorites: geometryFor(PINNED_BLOCK), normal: geometryFor(normal?.id) },
            background: state.background, typography: state.typography,
            favorites: pinHead ? { pinnedTotal: state.model.pinnedCount, rowsRendered: favRows.length,
                bodyRendered: body.length > 0, neutralLine: isVisible(empties.get(PINNED_BLOCK)),
                bodyH: body.reduce((sum, row) => sum + row.getBoundingClientRect().height, 0) } : { absentBecause: 'no-favorites-head' },
            fold: { ...fold }, foldResult, foldStates: state.foldStates, headIcon: headIcon[0], barAttachOk, barAttachReverted, barParentChain, hostGeometry,
        });
    }
    refreshParityFor(state);
}

function mountForeignBar(state, bar) {
    const { list, root } = state;
    let slot = list;
    if (!list.matches(BAR_HOST_SELECTOR)) {
        slot = document.createElement('div');
        slot.className = 'select2-results wbo-foreign-bar-slot';
        slot.setAttribute(SLOT_ATTR, '');
        slot.setAttribute('data-wbo-foreign-bar', '1');
    }
    const trigger = [...document.querySelectorAll(FOREIGN_TRIGGER_SEL)].find(isVisible);
    const mount = mountBarIntoDropdown(root === list ? list.parentElement : root, bar, {
        results: slot, optionsHost: slot === list ? null : list, ...dropdownGeometryAnchors(root, trigger),
        ...(state.search ? { dropdownSearch: state.search } : {}),
    });
    const barParentChain = [];
    for (let node = bar.parentElement; node && barParentChain.length < 3; node = node.parentElement) {
        barParentChain.push(node === list ? 'results-options' : node === root ? 'dropdown' : node.className || node.tagName.toLowerCase());
    }
    if (!mount.ok && slot !== list) slot.remove();
    Object.assign(_foreignGroupingStats, {
        barAttachOk: mount.ok, barAttachReverted: mount.barAttachReverted, hostGeometry: mount.hostGeometry, barParentChain,
    });
    return mount.ok ? bar : null;
}

function onForeignFold(event, state) {
    if (!state.model || !state.list.isConnected || state.search?.value.trim()
        || (event.type === 'keydown' && !['Enter', ' '].includes(event.key))) return;
    const hit = matchFoldControl(event.target, state.list, state.blocks);
    if (!hit) return;
    const stats = _foreignGroupingStats.fold;
    stats.lastLevel = hit.level;
    stats.lastGid = hit.gid;
    if (!hit.gid) {
        stats.misses += 1;
        return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    stats.hits += 1;
    const block = state.blocks.find(({ id }) => id === hit.gid);
    const next = !isBlockCollapsed(state, block);
    writeForeignFold(state, hit.gid, next);
    if (hit.head !== state.heads.get(hit.gid)) {
        groupOneThirdPartyList(state.candidate, state.lookup, next ? 'collapse' : 'expand', hit.gid);
    } else {
        applyForeignVisibility(state, next ? 'collapse' : 'expand', hit.gid);
    }
}

function groupOneThirdPartyList(candidate, lookup, action = 'sync', foldedGid = '') {
    const { list, root } = candidate;
    const search = root.querySelector(FOREIGN_SEARCH_SEL);
    let state = _foreignStates.get(list);
    if (!state) {
        state = {
            list, root, active: ALL_PILL, heads: new Map(), handlers: new AbortController(), px: 0,
            foldAll: { ..._latestSettings.dropdownCollapsed }, foldSingle: { ..._latestSettings.dropdownCollapsedSingle },
        };
        _foreignStates.set(list, state);
        delegateForeignPins(state);
        const surfaceContext = root.closest?.('.drawer-content, #WorldInfo, .drawer, dialog, [role="dialog"]')
            || document.getElementById('WorldInfo');
        state.scrollOcclusion = installGlobalScrollOcclusion(list, {
            titleSelector: '.wbo-foreign-group-head',
            rowSelector: '.wbo-foreign-option',
            topBandSelector: '.wbo-foreign-bar-slot, .wbo-foreign-dd-bar',
            onUpdate: (titleOcclusion) => updateDropdownInstance('foreignGlobal', { titleOcclusion }),
        });
        state.releaseSurface = ensureDropdownSurface(root, list, (surface) => {
            syncPickerFontFollow(root);
            state.background = readDropdownBackground(root, list, getPowerUserSettings()?.theme);
            if (state.model) updateDropdownInstance('foreignGlobal', { background: state.background });
            if (getOutsideDropdownPalette() === 'host') {
                if (root.getAttribute?.('data-wbo-foreign-surface') !== 'host') root.setAttribute?.('data-wbo-foreign-surface', 'host');
                applyForeignBackdropOverride(state, root, surface);
            } else {
                if (root.hasAttribute?.('data-wbo-foreign-surface')) root.removeAttribute?.('data-wbo-foreign-surface');
                restoreForeignInlineBackdrop(state, root);
            }
        }, {
            deferInitialRefresh: true,
            reference: getOutsideDropdownPalette() === 'host'
                ? () => createHostWorldbookSurfaceReference(surfaceContext, { excludeRoot: root, targetKind: 'select2' })
                : null,
        });
        root._wboRefreshSurface = state.releaseSurface.refresh;
        state.observer = createSharedThemeObserver((records) => {
            if (!list.isConnected || !isVisible(list)) {
                disposeForeignState(state);
                _foreignStates.delete(list);
                return;
            }
            const offState = _foreignOffscreenStates.get(list);
            if (offState?.mutatingOffscreen) return;
            if (offState) {
                const vendorRebuilt = records.some((rec) => rec.type === 'childList'
                    && [...rec.addedNodes].some((node) => isForeignRow(node) && !offState.allRowSet.has(node)));
                if (vendorRebuilt) {
                    cleanupForeignOffscreen(state, { restoreIfConnected: false });
                    scheduleForeignGrouping();
                    return;
                }
            }
            if (records.some(({ type, target }) => type === 'childList'
                && (target === list || target.closest?.('[data-wbo-foreign-head]')
                    || (target.parentElement === list && isForeignRow(target))))) scheduleForeignGrouping();
        });
        state.observer.observe(list, { childList: true, subtree: true });
        if (root !== list) state.observer.observe(root, { childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
        if (root.parentElement) state.observer.observe(root.parentElement, { childList: true });
        for (const type of ['click', 'keydown']) {
            document.addEventListener(type, (event) => onForeignFold(event, state), { capture: true, signal: state.handlers.signal });
        }
        state.onSearch = () => scheduleForeignGrouping('foreign-search');
    }
    if (search !== state.search) {
        detachForeignSearch(state);
        state.search = search;
        if (search) {
            state.searchAbort = new AbortController();
            bindForeignSearchAutoFocusGuard(search, state.searchAbort.signal);
            state.searchBinding = bindDebouncedImeSearch(search, state.onSearch, { signal: state.searchAbort.signal });
        }
    }
    const rows = [...list.children].filter(isForeignRow);
    state.candidate = candidate;
    state.lookup = lookup;
    const drilldownMode = isDrilldownDropdownGroupMode(_latestSettings);
    markDropdownMode(root, drilldownMode ? 'drilldown' : 'pills');
    if (drilldownMode) {
        const resolveMeta = makeResolver(lookup);
        const pinned = new Set(_latestSettings?.pinnedBooks || []);
        const globalHidden = new Set(getEffectiveHiddenGroupIds(_latestSettings, 'global'));
        const followExclusions = _latestSettings?.editorHiddenGroupsFollowGlobal === true;
        const revealExcluded = shouldRevealAllExcludedGroups(_latestSettings, 'global');
        const applyFollowExclusions = followExclusions && !revealExcluded;
        const sections = orderSectionsForExternalDropdown(_latestClassification?.orderedSections || [])
            .filter((section) => !applyFollowExclusions || !globalHidden.has(section.id));
        let offState = _foreignOffscreenStates.get(list);
        if (!offState) {
            const mounted0 = getActiveGlobalWorldSet() || new Set();
            const allRows = [];
            const allRowSet = new Set();
            rows.forEach((row, origIndex) => {
                if (row.hidden || row.style.display === 'none' || row.matches('[aria-disabled="true"], [disabled]')
                    || row.querySelector('input[type="checkbox"]:disabled')) return;
                const { name, text, value } = mapForeignRow(row);
                const meta = resolveMeta(text, value);
                const realName = meta?.realName || (meta ? text : name);
                if (isInternalPluginWorldbook(realName) && !mounted0.has(realName)) return;
                if (applyFollowExclusions && !isBookVisibleInSelector({
                    bookMeta: meta,
                    activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
                    showCharBooks: revealExcluded,
                    hiddenGroupIds: globalHidden,
                    isSelected: mounted0.has(realName),
                })) return;
                allRowSet.add(row);
                state.names = state.names || new WeakMap();
                state.names.set(row, realName);
                const searchableText = [
                    meta?.searchableText || '',
                    realName,
                    meta?.primaryTitle || '',
                    text,
                ].filter(Boolean).join(' ').toLowerCase();
                allRows.push({ row, origIndex, name: realName, meta, searchableText });
            });
            offState = {
                allRows,
                allRowSet,
                originalRows: rows.map((row, origIndex) => ({ row, origIndex })),
                mountedRows: new Set(rows),
                mountedSet: new Set(),
                pinnedItems: new Set(),
                enabledCounts: new Map(),
                events: new AbortController(),
                offscreenMap: new Map(),
                offscreenSet: new Set(),
                offscreenHolder: document.createElement('div'),
                mutatingOffscreen: false,
                dirEl: null,
                backbarEl: null,
                mountRaf: 0,
                mountGen: 0,
                drilldownCtrl: null,
            };
            indexForeignRows(state, offState, mounted0, pinned);
            const initGroups = buildForeignDrilldownGroups(offState, sections);
            offState.drilldownCtrl = createDrilldownController({ scope: 'global', groups: initGroups });
            _foreignOffscreenStates.set(list, offState);
        }
        return renderForeignDrilldown(state, offState, { sections, search, pinnedSet: pinned });
    } else if (_foreignOffscreenStates.has(list)) {
        cleanupForeignOffscreen(state, { restoreIfConnected: true });
    }
    if ((state.searchBinding?.value ?? search?.value ?? '').trim()) {
        state.disposeBar?.();
        state.disposeBar = null;
        clearForeignArtifacts(list);
        state.model = null;
        state.bar = null;
        state.signature = '';
        state.mountAttempted = false;
        state.px = 0;
        const resolve = makeResolver(lookup);
        const pinned = new Set(_latestSettings?.pinnedBooks || []);
        for (const row of rows) {
            const { text, value } = mapForeignRow(row);
            const meta = resolve(text, value);
            if (meta) ensureForeignActions(row, meta.realName || text, true, pinned);
        }
        state.observer.takeRecords();
        state.scrollOcclusion?.refresh();
        return { matched: 0, heads: 0, bars: 0, pills: 0 };
    }

    const resolveMeta = makeResolver(lookup);
    const mapped = rows.map((row) => {
        const { name, text, value } = mapForeignRow(row);
        const meta = resolveMeta(text, value);
        return { row, meta, name: meta?.realName || (meta ? text : name) };
    });
    const mounted = getActiveGlobalWorldSet() || new Set();
    const pinned = new Set(_latestSettings?.pinnedBooks || []);
    const globalHidden = new Set(getEffectiveHiddenGroupIds(_latestSettings, 'global'));
    const followExclusions = _latestSettings?.editorHiddenGroupsFollowGlobal === true;
    const revealExcluded = shouldRevealAllExcludedGroups(_latestSettings, 'global');
    const applyFollowExclusions = followExclusions && !revealExcluded;
    const hiddenRows = new Set(mapped.filter(({ name, meta }) => {
        if (isInternalPluginWorldbook(name) && !mounted.has(name)) return true;
        if (!applyFollowExclusions) return false;
        return !isBookVisibleInSelector({
            bookMeta: meta,
            activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
            showCharBooks: revealExcluded,
            hiddenGroupIds: globalHidden,
            isSelected: mounted.has(name),
        });
    }).map(({ row }) => row));
    const visibleMapped = mapped.filter(({ row }) => !hiddenRows.has(row));
    const sections = orderSectionsForExternalDropdown(_latestClassification?.orderedSections || [])
        .filter((section) => !applyFollowExclusions || !globalHidden.has(section.id));
    const names = visibleMapped.map(({ name }) => name);
    const metaByName = new Map(visibleMapped.map(({ name, meta }) => [name, meta]));
    state.hiddenRows = hiddenRows;
    const model = buildDropdownModel({ names, metaFor: (name) => metaByName.get(name), mounted, pinned, sections, pinnedTotal: pinned.size, activePill: state.active });
    if (!model.pills.some((pill) => pill.id === state.active)) state.active = ALL_PILL;
    const blocks = model.blocks.filter((block) => shouldRenderBlock(block, { activePill: state.active }));
    const matched = mapped.filter(({ meta }) => meta).length;
    const signature = JSON.stringify([state.active, model.pills, model.blocks.map(({ id, names, note }) => [id, names, note])]);
    const intact = state.signature === signature && rows.length === state.rows?.length
        && rows.every((row, i) => row === state.rows[i])
        && [...state.heads].every(([gid, head]) => head.parentElement === list && head.getAttribute('data-wbo-dd-group') === gid && head.hasAttribute(HEAD_ATTR))
        && (state.bar ? list.contains(state.bar) && state.bar.parentElement.matches(BAR_HOST_SELECTOR) : state.mountAttempted);
    if (!intact) {
        const expanded = state.bar?.querySelector('.wbo-pill-expand-btn')?.getAttribute('aria-expanded') === 'true';
        const railTop = state.bar?.querySelector('.wbo-dd-pill-scroll')?.scrollTop || 0;
        state.disposeBar?.();
        clearForeignArtifacts(list);
        state.rows = rows;
        state.signature = signature;
        state.lastFold = null;
        state.heads = new Map();
        state.empties = new Map();
        state.blockRows = new Map();
        state.units = [];
        state.blocks = blocks;
        state.model = model;
        list.classList.add('wbo-foreign-options');
        state.names = new WeakMap();
        state.pinned = pinned;
        const byName = new Map();
        for (const item of mapped) {
            if (!byName.has(item.name)) byName.set(item.name, []);
            byName.get(item.name).push(item.row);
            item.row.classList.add('wbo-foreign-option');
            state.names.set(item.row, item.name);
        }
        const placed = new Set();
        const vendorHeads = [...list.children].filter((node) => node.matches('.select2-results__group, [role="button"][aria-expanded]'));
        for (const block of model.blocks) {
            const blockRows = block.names.flatMap((name) => byName.get(name) || []);
            state.blockRows.set(block.id, blockRows);
            if (blocks.includes(block)) {
                const head = document.createElement('div');
                head.setAttribute(HEAD_ATTR, '1');
                head.setAttribute('data-wbo-dd-group', block.id);
                head.setAttribute('data-wbo-group-label', block.label);
                head.setAttribute('data-wbo-group-count', String(block.count));
                head.textContent = block.label + ' (' + block.count + ')';
                if (block.note) {
                    const note = document.createElement('span');
                    note.className = 'wbo-dd-group-note';
                    note.textContent = block.note;
                    head.append(note);
                }
                const vendorHead = vendorHeads.find((node) => matchFoldControl(node, list, [block])?.level === 3);
                vendorHead?.classList.add('wbo-fold-shadowed');
                styleHead(head, isBlockCollapsed(state, block));
                list.insertBefore(head, vendorHead || blockRows[0] || null);
                state.heads.set(block.id, head);
                state.units.push(head);
                if (!blockRows.length) {
                    const empty = document.createElement('div');
                    styleEmpty(empty);
                    empty.textContent = block.emptyText;
                    head.after(empty);
                    state.empties.set(block.id, empty);
                    state.units.push(empty);
                }
            }
            for (const row of blockRows) {
                if (placed.has(row)) continue;
                placed.add(row);
                state.units.push(row);
            }
        }
        state.units.push(...rows.filter((row) => !placed.has(row)));
        state.typography = syncDropdownTypography(list, state.heads.values().next().value);
        const { bar, dispose } = makeForeignBar(model.pills, state.active, (pill) => {
            (state.scrollByPill ??= {})[state.active] = list.scrollTop;
            state.active = pill === state.active && pill !== ALL_PILL ? ALL_PILL : pill;
            if (state.active !== ALL_PILL) state.foldSingle[foldKey(state.active, state.active)] = false;
            const result = groupOneThirdPartyList(candidate, lookup, 'pill');
            list.scrollTop = Math.min(state.scrollByPill[state.active] || 0, Math.max(0, list.scrollHeight - list.clientHeight));
            Object.assign(_foreignGroupingStats, result, { activePill: state.active });
        }, expanded);
        state.bar = mountForeignBar(state, bar);
        if (!state.bar) dispose?.();
        state.disposeBar = state.bar ? dispose : null;
        if (state.bar) state.bar.querySelector('.wbo-dd-pill-scroll').scrollTop = railTop;
        state.mountAttempted = true;
    }
    applyForeignVisibility(state, !state.px && action === 'sync' ? 'open' : action, foldedGid);
    // Rows now carry .wbo-foreign-option, so re-probe the actual row surface (T2).
    state.releaseSurface?.refresh?.();
    syncForeignHeadTop(state);
    state.observer.takeRecords();
    // R11: the vendor removes its list on close; refresh the pre-close frame on every
    // grouping/fold pass so the export still has geometry even after teardown.
    if (isDiagnosticSnapshotEnabled() && state.bar && state.list) scheduleOpenSnapshot('foreignGlobal', { root: state.root, bar: state.bar, list: state.list, entry: 'foreign-dropdown' });
    const headsOrder = blocks.map(({ id }) => id);
    Object.assign(_foreignGroupingStats, {
        headsOrder, duplicateHeads: headsOrder.length - new Set(headsOrder).size,
        emptyLines: [...state.empties.values()].map((node) => node.textContent.trim()),
    });
    return { matched, heads: blocks.length, bars: Number(Boolean(state.bar)), pills: state.bar ? model.pills.length : 0 };
}

/**
 * 重算所有第三方世界书下拉的分组。幂等、开销可控。
 * @returns {typeof _foreignGroupingStats}
 */
export function refreshForeignGrouping(mountedOptions = null) {
    if (_timer !== null) clearTimeout(_timer);
    _timer = null;
    if (_latestSettings?.foreignDropdownBar !== true) {
        teardownForeignGrouping();
        _foreignGroupingStats.disabled = 'off';
        _foreignGroupingStats.reason = 'disabled';
        _foreignGroupingStats.absentBecause = 'switch-off';
        _foreignGroupingStats.bars = 0;
        _foreignGroupingStats.heads = 0;
        _foreignGroupingStats.pills = 0;
        _foreignGroupingStats.parity = { reason: 'absent', absentBecause: 'switch-off' };
        return _foreignGroupingStats;
    }
    _foreignGroupingStats.disabled = '';
    _refreshing = true;
    try {
        const lookup = nameLookup();
        if (!lookup.size) {
            _foreignGroupingStats.reason = 'no-classification';
            return _foreignGroupingStats;
        }
        const options = mountedOptions || document.querySelectorAll(FOREIGN_OPTIONS_SEL);
        const candidates = findThirdPartyCandidates(options);
        for (const [list, state] of _foreignStates) {
            if (list.isConnected && isVisible(list)) continue;
            disposeForeignState(state);
            _foreignStates.delete(list);
        }
        const roots = candidates.length || mountedOptions ? [] : [...document.querySelectorAll(CANDIDATE_ROOT_SELECTOR)].filter(isVisible).slice(0, 3);
        const fallback = roots.flatMap((root) => {
            if (isInlinePanelBlock(root) || root.matches(FOREIGN_TRIGGER_SEL)) return [];
            const list = findRowList(root);
            const rows = list ? [...list.children].filter(isForeignRow) : [];
            return rows.length >= 3 ? [{ list, rows, root }] : [];
        });
        // A visible trigger can outlive its detached dropdown. Keep the last measured open state.
        if (!candidates.length && !fallback.length && _foreignGroupingStats.terminal) return _foreignGroupingStats;
        // W6：没找到容器也要给证据（候选数 + 每个候选的可见行数），不能只写 disabled。
        _foreignGroupingStats.candidateProbe = Array.from(options, list => ({ children: list.children.length }));
        _foreignGroupingStats.absentBecause = candidates.length
            ? ''
            : (_foreignGroupingStats.candidateProbe.length ? 'no-parity' : 'no-container');
        let rows = 0;
        let matched = 0;
        let heads = 0;
        let bars = 0;
        let pills = 0;
        const chosen = [];
        if (candidates.length) {
            for (const candidate of candidates) {
                const result = groupOneThirdPartyList(candidate, lookup);
                chosen.push({ frag: candidate.frag, rows: candidate.rows.length, children: candidate.list.children.length });
                matched += result.matched;
                heads += result.heads;
                bars += result.bars;
                pills += result.pills;
                rows += result.matched;
            }
            const firstState = _foreignStates.get(candidates[0].list);
            Object.assign(_foreignGroupingStats, {
                roots: candidates.length,
                rows,
                matched,
                heads,
                bars,
                pills,
                activePill: _foreignStates.get(candidates[0].list)?.active || ALL_PILL,
                listRows: candidates[0].rows.length,
                listChildren: candidates[0].list.children.length,
                barParent: _foreignStates.get(candidates[0].list)?.bar?.parentElement?.className || '',
                candidates: chosen.slice(0, 4),
                chosen: 0,
                reason: heads ? 'ok' : (firstState?.search?.value.trim() ? 'final:search' : 'final:no-heads'),
                at: Date.now(),
            });
            if ((_foreignGroupingStats.headsOrder || []).length > 0) _foreignGroupingStats.terminal = true;
            return _foreignGroupingStats;
        }
        for (const candidate of fallback) {
            const result = groupOneThirdPartyList(candidate, lookup);
            matched += result.matched;
            heads += result.heads;
            bars += result.bars;
            pills += result.pills;
            rows += result.matched;
        }
        Object.assign(_foreignGroupingStats, {
            roots: roots.length,
            rows,
            matched,
            heads,
            bars,
            pills,
            activePill: '',
            listRows: 0,
            listChildren: 0,
            barParent: '',
            candidates: [],
            chosen: -1,
            reason: roots.length
                ? (roots.every(isInlinePanelBlock) ? `final:inline-skip:${roots.length}` : (heads ? 'ok' : 'final:no-heads'))
                : 'no-root',
            at: Date.now(),
        });
        return _foreignGroupingStats;
    } finally {
        _refreshing = false;
    }
}

/**
 * Throttled re-run. 故意不自己开 MutationObserver：由既有入口（按键/点击、过滤后）触发。
 * @param {string} reason
 */
export function scheduleForeignGrouping() {
    if (_latestSettings?.foreignDropdownBar !== true) {
        _foreignGroupingStats.disabled = 'off';
        return;
    }
    if (_timer !== null) return;
    _timer = setTimeout(() => {
        _timer = null;
        const run = () => {
            try { refreshForeignGrouping(); } catch { /* never break the page */ }
        };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
        else run();
    }, THROTTLE_MS);
}

export function watchForeignDropdownOpen(event) {
    if (_latestSettings?.foreignDropdownBar !== true || typeof MutationObserver !== 'function') {
        _reopenGuard.reset();
        return;
    }
    if (event.type === 'pointercancel') {
        _reopenGuard.reset();
        return;
    }
    // Native dispatch preserves the trigger in the event path even if an earlier capture
    // listener detached its pressed child while opening the popup.
    const trigger = matchEventTarget(event, FOREIGN_OPEN_TRIGGER_SEL);
    const inDropdown = Boolean(matchEventTarget(event, FOREIGN_DROPDOWN_SEL));
    const onTrigger = Boolean(trigger && !inDropdown);
    const isAction = isForeignTriggerAction(event, trigger);
    if (event.type === 'pointerdown') {
        const visibleLists = findVisibleForeignLists();
        const hasUntrackedVisible = visibleLists.some((list) => !_foreignStates.has(list));
        const hasOpenDropdown = _foreignStates.size > 0 || hasVisibleForeignDropdown();
        const armedClose = _reopenGuard.onPress({ onTrigger, isAction, hasOpenDropdown, hasUntrackedVisible });
        if (!onTrigger || isAction || armedClose) return;
    } else if (event.type === 'mousedown') {
        const res = _reopenGuard.onMouseDown({ onTrigger, isAction, dropdownVisibleNow: hasVisibleForeignDropdown() });
        if (res.block) {
            event.preventDefault();
            event.stopImmediatePropagation();
            _foreignGroupingStats.reopenGuard.blockedMouseDown += 1;
            _foreignGroupingStats.reopenGuard.lastMs = res.elapsedMs;
            _foreignGroupingStats.reopenGuard.lastEvent = 'mousedown';
        }
        return;
    } else if (event.type === 'click') {
        const res = _reopenGuard.onClick({ onTrigger, isAction, dropdownVisibleNow: hasVisibleForeignDropdown() });
        if (res.block) {
            event.preventDefault();
            event.stopImmediatePropagation();
            _foreignGroupingStats.reopenGuard.blocked += 1;
            _foreignGroupingStats.reopenGuard.lastMs = res.elapsedMs;
            _foreignGroupingStats.reopenGuard.lastEvent = 'click';
            return;
        }
        if (res.closing || !onTrigger || isAction) return;
        if (pendingOpen) return;
    } else if (event.type === 'keydown') {
        _reopenGuard.reset();
        if (!onTrigger || isAction) return;
    } else if (!onTrigger || isAction) {
        return;
    }
    pendingOpen?.stop();
    const startedAt = performance.now();
    let timeout = null;
    const stop = () => {
        observer.disconnect();
        if (timeout !== null) clearTimeout(timeout);
        if (pendingOpen?.stop === stop) pendingOpen = null;
    };
    const groupReadyLists = (lists, detection) => {
        if (_latestSettings?.foreignDropdownBar !== true || !_latestClassification?.byName?.size) return;
        const ready = [...lists].filter((list) => !_foreignStates.has(list) && isVisible(list)
            && [...list.children].some(isForeignRow));
        if (!ready.length) return;
        stop();
        try {
            const { bars, heads } = refreshForeignGrouping(ready);
            _foreignGroupingStats.firstOpen = { event: event.type, detection, elapsedMs: Math.round(performance.now() - startedAt), bars, heads };
        } catch { scheduleForeignGrouping('open-fallback'); }
    };
    const observer = createSharedThemeObserver((records) => {
        const addedLists = new Set();
        for (const { addedNodes } of records) {
            for (const node of addedNodes) {
                if (!(node instanceof HTMLElement)) continue;
                if (node.matches(FOREIGN_OPTIONS_SEL)) addedLists.add(node);
                else if (isForeignRow(node) && node.parentElement?.matches(FOREIGN_OPTIONS_SEL)) addedLists.add(node.parentElement);
                else node.querySelectorAll(FOREIGN_OPTIONS_SEL).forEach((list) => addedLists.add(list));
            }
        }
        groupReadyLists(addedLists, 'mounted-after-event');
    });
    pendingOpen = { stop };
    observer.observe(document.body, { childList: true, subtree: true });
    // The host may already have attached the list during its own capture phase.
    // Check once in a microtask without touching the trigger in the pointerdown listener.
    queueMicrotask(() => {
        if (pendingOpen?.stop !== stop) return;
        groupReadyLists(document.querySelectorAll(`${FOREIGN_DROPDOWN_SEL} ${FOREIGN_OPTIONS_SEL}`), 'mounted-before-observer');
    });
    timeout = setTimeout(stop, 500);
}

function installForeignGroupingObserver() {
    if (_latestSettings?.foreignDropdownBar !== true) {
        _foreignGroupingStats.disabled = 'off';
        return;
    }
    if (_installed) return;
    _installed = true;
    scheduleForeignGrouping('install');
}

export function teardownForeignGrouping() {
    _installed = false;
    _reopenGuard.reset();
    pendingOpen?.stop();
    if (_timer !== null) clearTimeout(_timer);
    _timer = null;
    _lastSignature = '';
    try {
        for (const [list, state] of _foreignStates) {
            disposeForeignState(state);
            _foreignStates.delete(list);
        }
    } catch { /* ignore */ }
    try {
        document.querySelectorAll(`[${HEAD_ATTR}="1"], [${EMPTY_ATTR}="1"], .${FOREIGN_BAR_CLASS}`).forEach((head) => head.remove());
        document.querySelectorAll(`.${FOREIGN_HIDDEN_CLASS}`).forEach((row) => row.classList.remove(FOREIGN_HIDDEN_CLASS));
    } catch { /* ignore */ }
}

/** 分类签名：换了分组/改了可见性才需要重算。 */
function foreignGroupingSignature() {
    try {
        const sections = _latestClassification?.orderedSections || [];
        const hidden = [...getEffectiveHiddenGroupIds(_latestSettings, 'global')].sort().join(',');
        const reveal = shouldRevealAllExcludedGroups(_latestSettings, 'global') ? 1 : 0;
        const follow = _latestSettings?.editorHiddenGroupsFollowGlobal === true ? 1 : 0;
        return String(follow) + '|' + reveal + '|' + hidden + '|' + sections.length + '|' + (_latestClassification?.byName?.size || 0);
    } catch {
        return '';
    }
}

/** 供 applyAllNativeWorldFilters 之类的既有入口调用；避免重复计算。 */
export function refreshForeignGroupingIfNeeded() {
    if (_latestSettings?.foreignDropdownBar !== true) return refreshForeignGrouping();
    const signature = foreignGroupingSignature();
    if (signature && signature === _lastSignature && _foreignGroupingStats.heads > 0) return _foreignGroupingStats;
    _lastSignature = signature;
    return refreshForeignGrouping();
}
