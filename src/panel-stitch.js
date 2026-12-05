/**
 * Independent Dual-Pane Worldbook / Preset Stitch Workbench (`src/panel-stitch.js`).
 * - Zero bulky header title and zero cross-module tabs; `×` closes back to manager.
 * - Supports Worldbook <-> Worldbook, Worldbook <-> Preset, Preset <-> Preset stitching.
 * - Per-pane 3-row header:
 *     Row 1: [世界书 | 预设] switch + book/preset selector (grouped picker for WB) + 多选 (+ × on right pane)
 *     Row 2: + 新建条目, + 新建世界书/预设, 共 N 条
 *     Row 3: search box (spellcheck="false")
 * - Center floating capsule bar (desktop vertical / mobile horizontal + draggable split divider):
 *     互换, 差异, 规则, 撤回
 * - Clean default rows (no checkboxes, no blank gutter); on-demand 多选 reveals custom checkboxes + selection bar.
 * - Handle-less drag-to-copy (desktop >6px, iOS 260ms long-press + non-passive touchmove lock).
 * - Entry `对比` opens the independent full-width Compare & Diff modal (`openEntryCompareDiffModal`).
 */

import {
    _callbacks,
    CLOSE_SVG,
    closeSubModal,
    createSubModal,
    dismissAllPopovers,
    esc,
    openInlineTextPrompt,
    registerOpenPopover,
} from './panel-window.js';
import {
    createEmptyWorldbookDirect,
    createWorldbookEntryDirect,
    fetchWorldbookEntriesForStitch,
    getSettings,
    getWorldNames,
    saveSettings,
    saveWorldbookEntryPatch,
    showToast,
} from './host.js';
import {
    assignWorldbookEntriesToGroup,
    captureTargetNativeSnapshot,
    createEmptyPresetDirect,
    createPresetEntryDirect,
    deletePresetEntriesDirect,
    deleteWorldbookEntriesDirect,
    fetchPresetEntriesForStitch,
    fetchPresetNames,
    getPresetNamesSync,
    getWorldbookEntryGroupConfig,
    reorderPresetEntryDirect,
    reorderPresetPromptGroupsDirect,
    restoreTargetNativeSnapshotDirect,
    savePresetEntryPatch,
    stitchEntriesCrossTypeDirect,
    togglePresetPromptGroupEnabledDirect,
    undoStitchDirect,
} from './host-preset.js';
import {
    FAVORITE_GROUP_ALL,
    FAVORITE_GROUP_UNGROUPED,
    addFavoriteEntryGroup,
    alignWorldbookEntriesForStitch,
    buildGroupedSectionsForEntries,
    compareZhCn,
    deleteFavoriteEntryGroup,
    extractFavoriteEntriesForStitch,
    isEntryFavorited,
    moveFavoriteEntryToGroup,
    removeFavoriteEntryById,
    renameFavoriteEntryGroup,
    toggleFavoriteEntry,
    upsertFavoriteEntrySnapshot,
} from './core.js';
import {
    attachGroupedSelectControl,
    closeGroupedSelectControl,
} from './native-filter.js';
import { mountEntryCompareDiffView } from './panel-stitch-diff.js';
import { wboIcon } from './icons.js';

function formatEntryStatusBadgeHtml(entry, hasCounterpartPane = false) {
    if (!hasCounterpartPane) return '';
    if (entry.stitchStatus === 'modified') return '<span class="wbo-stitch-badge is-modified">差异</span>';
    if (entry.stitchStatus === 'only') return '<span class="wbo-stitch-badge is-only">独有</span>';
    if (entry.titleDiffers) return '<span class="wbo-stitch-badge is-same">同正文</span>';
    if (entry.stitchStatus === 'same') return '<span class="wbo-stitch-badge is-same">相同</span>';
    return '';
}

function formatEntryDotHtml(entry, kind) {
    if (kind === 'preset' || entry.sourceKind === 'preset') {
        const role = String(entry.role || 'system').toLowerCase();
        const label = role === 'user' ? 'User' : (role === 'assistant' ? 'Assistant' : 'System');
        return `<span class="wbo-stitch-dot is-preset-${esc(role)}" title="预设 Role: ${label}"></span>`;
    }
    const dotClass = entry.constant ? 'constant' : 'selective';
    return `<span class="wbo-stitch-dot ${dotClass}" title="${entry.constant ? '常驻触发' : '关键词触发'}"></span>`;
}

/** @type {{ loadWorldbookSmart: (bookName: string) => boolean } | null} */
let _activeStitchBridge = null;

/**
 * If a Stitch workbench is already open, load `bookName` into its first empty pane (or left pane)
 * and return `true`; otherwise return `false` so caller can open a fresh Stitch window.
 */
export function loadBookIntoActiveStitchModal(bookName) {
    if (!_activeStitchBridge || !bookName) return false;
    return _activeStitchBridge.loadWorldbookSmart(String(bookName));
}

export function openWorldbookStitchModal({
    leftKind = 'worldbook',
    rightKind = 'worldbook',
    leftBook = '',
    rightBook = '',
    stack = true,
} = {}) {
    const allWorldNames = () => [...getWorldNames()].sort(compareZhCn);
    const initialWorlds = allWorldNames();
    const normalizeKind = (k) => (k === 'preset' ? 'preset' : (k === 'favorites' ? 'favorites' : 'worldbook'));
    const initLeftKind = normalizeKind(leftKind);
    const initRightKind = normalizeKind(rightKind);
    const defaultLeft = initLeftKind === 'favorites'
        ? FAVORITE_GROUP_ALL
        : (leftBook && (initLeftKind === 'preset' || initialWorlds.includes(leftBook)) ? leftBook : '');
    const defaultRight = initRightKind === 'favorites'
        ? FAVORITE_GROUP_ALL
        : (rightBook && (initRightKind === 'preset' || initialWorlds.includes(rightBook)) ? rightBook : '');

    const state = {
        leftKind: initLeftKind,
        rightKind: initRightKind,
        leftBrowseKind: initLeftKind,
        rightBrowseKind: initRightKind,
        leftTarget: defaultLeft,
        rightTarget: defaultRight,
        leftMemory: {
            worldbook: initLeftKind === 'worldbook' ? defaultLeft : '',
            preset: initLeftKind === 'preset' ? defaultLeft : '',
            favorites: FAVORITE_GROUP_ALL,
        },
        rightMemory: {
            worldbook: initRightKind === 'worldbook' ? defaultRight : '',
            preset: initRightKind === 'preset' ? defaultRight : '',
            favorites: FAVORITE_GROUP_ALL,
        },
        leftCache: { worldbook: null, preset: null },
        rightCache: { worldbook: null, preset: null },
        leftScrollMem: new Map(),  // `${kind}::${target}` -> scrollTop
        rightScrollMem: new Map(), // `${kind}::${target}` -> scrollTop
        inlineDiff: null,          // active in-window compare/diff options | null
        leftGroupConfig: null,
        rightGroupConfig: null,
        leftCollapsedGroups: new Set(),
        rightCollapsedGroups: new Set(),
        presetNames: getPresetNamesSync(),
        presetListLoaded: false,
        leftRawEntries: [],
        rightRawEntries: [],
        leftItems: [],
        rightItems: [],
        summary: { totalLeft: 0, totalRight: 0, same: 0, modified: 0, onlyLeft: 0, onlyRight: 0 },
        loadingLeft: false,
        loadingRight: false,
        stitchBusy: false,
        leftMultiSelect: false,
        rightMultiSelect: false,
        leftSelected: new Set(),
        rightSelected: new Set(),
        leftExpanded: new Set(),
        rightExpanded: new Set(),
        leftQuery: '',
        rightQuery: '',
        leftOnlyEnabled: false,
        rightOnlyEnabled: false,
        leftFavStripExpanded: false,
        rightFavStripExpanded: false,
        leftStatusFilter: 'all',  // 'all' | 'modified' | 'only' | 'same' (independent per pane)
        rightStatusFilter: 'all', // 'all' | 'modified' | 'only' | 'same' (independent per pane)
        skipIdentical: true,
        conflictMode: 'copy', // 'copy' | 'overwrite'
        rulesOpen: false,
        favPicker: null, // { favId, entryTitle, groupId, side, anchor, removable } | null
        favUndo: null,   // { id, record, index, message, timer } | null
        presetPickerSide: null, // 'left' | 'right' | null
        presetPickerQuery: '',
        createMenuSide: null, // 'left' | 'right' | null
        createEntrySide: null, // 'left' | 'right' | null
        splitRatio: 50, // mobile top/bottom split percentage (25..75)
        undoStack: [],
        initialSnapshots: new Map(), // `${kind}::${name}` -> raw initial payload
        modifiedTargets: new Set(),  // `${kind}::${name}` mutated in this session
    };

    const bodyHtml = `<div class="wbo-stitch-root" data-stitch-root></div>`;
    const created = createSubModal('', bodyHtml, {
        wide: true,
        pinnedLayout: true,
        stack,
        floating: true,
        windowClass: 'wbo-stitch-modal',
    });
    const overlay = created?.overlay || null;
    const modal = created?.modal || null;
    if (!modal) return null;

    modal.classList.add('wbo-stitch-modal');
    const defaultHeader = modal.querySelector('.wbo-modal-header');
    if (defaultHeader) defaultHeader.classList.add('wbo-stitch-hidden-header');

    const root = modal.querySelector('[data-stitch-root]');
    let activeDragAbort = null;
    let activePortalCleanup = null;
    const attachedSelects = new Set();

    const cleanupBodyPortals = () => {
        if (typeof activePortalCleanup === 'function') {
            try { activePortalCleanup(); } catch { /* ignore */ }
            activePortalCleanup = null;
        }
        document.querySelectorAll('.wbo-stitch-portal-popover').forEach((el) => el.remove());
    };

    const detachAllGroupedSelects = () => {
        for (const sel of attachedSelects) {
            try { closeGroupedSelectControl(sel); } catch { /* ignore */ }
        }
        attachedSelects.clear();
    };

    const cleanupActive = () => {
        cleanupBodyPortals();
        detachAllGroupedSelects();
        if (activeDragAbort) {
            activeDragAbort();
            activeDragAbort = null;
        }
    };

    const onGlobalFavoritesChanged = () => {
        if (!modal.isConnected) return;
        let touched = false;
        if (state.leftKind === 'favorites') {
            syncFavoritesPaneData('left');
            touched = true;
        }
        if (state.rightKind === 'favorites') {
            syncFavoritesPaneData('right');
            touched = true;
        }
        if (touched) recomputeAlignment();
        if (!state.inlineDiff) render({ preserveScroll: true });
    };
    window.addEventListener('wbo:favorites-changed', onGlobalFavoritesChanged);

    // Keep the single-row filter strip's overflow hint in sync when the floating window is resized
    // (pointer resize never fires `window.resize`). Mask-only class toggle => no layout loop.
    let stripResizeObserver = null;
    if (typeof globalThis.ResizeObserver === 'function') {
        let stripRaf = 0;
        stripResizeObserver = new globalThis.ResizeObserver(() => {
            if (stripRaf) return;
            stripRaf = globalThis.requestAnimationFrame(() => {
                stripRaf = 0;
                if (modal.isConnected) syncStatusStripOverflowHints();
            });
        });
        stripResizeObserver.observe(modal);
    }

    const closeModal = () => {
        if (_activeStitchBridge === bridge) _activeStitchBridge = null;
        if (state.favUndo?.timer) clearTimeout(state.favUndo.timer);
        state.favUndo = null;
        stripResizeObserver?.disconnect();
        window.removeEventListener('wbo:favorites-changed', onGlobalFavoritesChanged);
        cleanupActive();
        closeSubModal({ overlay });
    };

    const bridge = {
        loadWorldbookSmart(bookName) {
            if (!modal.isConnected) {
                if (_activeStitchBridge === bridge) _activeStitchBridge = null;
                return false;
            }
            const side = !state.leftTarget ? 'left' : (!state.rightTarget ? 'right' : 'left');
            state.inlineDiff = null;
            void loadSide(side, bookName, { explicitKind: 'worldbook' });
            return true;
        },
    };
    _activeStitchBridge = bridge;

    async function ensurePresetListLoaded() {
        if (state.presetListLoaded) return;
        state.presetListLoaded = true;
        const names = await fetchPresetNames();
        state.presetNames = names;
        render({ preserveScroll: true });
    }

    function getPaneScrollKey(side) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const target = side === 'left' ? state.leftTarget : state.rightTarget;
        return `${kind}::${target || ''}`;
    }

    function savePaneScroll(side) {
        const listEl = root.querySelector(`[data-pane-list="${side}"]`);
        if (!listEl) return;
        const mem = side === 'left' ? state.leftScrollMem : state.rightScrollMem;
        mem.set(getPaneScrollKey(side), listEl.scrollTop || 0);
    }

    function restorePaneScroll(side) {
        const listEl = root.querySelector(`[data-pane-list="${side}"]`);
        if (!listEl) return;
        const mem = side === 'left' ? state.leftScrollMem : state.rightScrollMem;
        const saved = mem.get(getPaneScrollKey(side));
        if (Number.isFinite(saved) && saved > 0) {
            const maxScroll = Math.max(0, (listEl.scrollHeight || 0) - (listEl.clientHeight || 0));
            listEl.scrollTop = maxScroll > 0 ? Math.min(saved, maxScroll) : saved;
        }
    }

    function captureScrollPositions() {
        savePaneScroll('left');
        savePaneScroll('right');
        const leftList = root.querySelector('[data-pane-list="left"]');
        const rightList = root.querySelector('[data-pane-list="right"]');
        return {
            leftTop: leftList ? leftList.scrollTop : (state.leftScrollMem.get(getPaneScrollKey('left')) || 0),
            rightTop: rightList ? rightList.scrollTop : (state.rightScrollMem.get(getPaneScrollKey('right')) || 0),
        };
    }

    function restoreScrollPositions(saved) {
        const leftList = root.querySelector('[data-pane-list="left"]');
        const rightList = root.querySelector('[data-pane-list="right"]');
        if (leftList) {
            const targetTop = saved && Number.isFinite(saved.leftTop)
                ? saved.leftTop
                : (state.leftScrollMem.get(getPaneScrollKey('left')) || 0);
            if (targetTop > 0) leftList.scrollTop = targetTop;
        }
        if (rightList) {
            const targetTop = saved && Number.isFinite(saved.rightTop)
                ? saved.rightTop
                : (state.rightScrollMem.get(getPaneScrollKey('right')) || 0);
            if (targetTop > 0) rightList.scrollTop = targetTop;
        }
    }

    function recomputeAlignment() {
        const aligned = alignWorldbookEntriesForStitch(state.leftRawEntries, state.rightRawEntries);
        state.leftItems = aligned.leftItems;
        state.rightItems = aligned.rightItems;
        state.summary = aligned.summary;
        const leftValid = new Set(state.leftItems.map((e) => String(e.uid)));
        const rightValid = new Set(state.rightItems.map((e) => String(e.uid)));
        for (const uid of [...state.leftSelected]) {
            if (!leftValid.has(String(uid))) state.leftSelected.delete(uid);
        }
        for (const uid of [...state.rightSelected]) {
            if (!rightValid.has(String(uid))) state.rightSelected.delete(uid);
        }
        for (const uid of [...state.leftExpanded]) {
            if (!leftValid.has(String(uid))) state.leftExpanded.delete(uid);
        }
        for (const uid of [...state.rightExpanded]) {
            if (!rightValid.has(String(uid))) state.rightExpanded.delete(uid);
        }
    }

    function syncFavoritesPaneData(side) {
        const groupFilter = (side === 'left' ? state.leftTarget : state.rightTarget) || FAVORITE_GROUP_ALL;
        const entries = extractFavoriteEntriesForStitch(getSettings(), groupFilter);
        if (side === 'left') {
            state.leftRawEntries = entries;
            state.loadingLeft = false;
        } else {
            state.rightRawEntries = entries;
            state.loadingRight = false;
        }
    }

    async function loadSide(side, targetName, { explicitKind = null } = {}) {
        const kind = explicitKind || (side === 'left' ? state.leftBrowseKind : state.rightBrowseKind);
        const clean = kind === 'favorites'
            ? (String(targetName ?? '').trim() || FAVORITE_GROUP_ALL)
            : String(targetName ?? '').trim();

        if (!clean && kind !== 'favorites') {
            // Do not wipe an already-loaded book/preset if user merely picked the placeholder option
            return;
        }
        savePaneScroll(side);

        if (side === 'left') {
            state.leftKind = kind;
            state.leftBrowseKind = kind;
            state.leftTarget = clean;
            state.leftMemory[kind] = clean;
            state.leftSelected.clear();
            state.leftExpanded.clear();
            state.leftCollapsedGroups.clear();
            state.leftGroupConfig = null;
            state.loadingLeft = kind !== 'favorites' && Boolean(clean);
        } else {
            state.rightKind = kind;
            state.rightBrowseKind = kind;
            state.rightTarget = clean;
            state.rightMemory[kind] = clean;
            state.rightSelected.clear();
            state.rightExpanded.clear();
            state.rightCollapsedGroups.clear();
            state.rightGroupConfig = null;
            state.loadingRight = kind !== 'favorites' && Boolean(clean);
        }

        if (kind === 'favorites') {
            syncFavoritesPaneData(side);
            recomputeAlignment();
            render();
            return;
        }

        render();

        const res = kind === 'preset'
            ? await fetchPresetEntriesForStitch(clean)
            : await fetchWorldbookEntriesForStitch(clean);

        const curTarget = side === 'left' ? state.leftTarget : state.rightTarget;
        const curKind = side === 'left' ? state.leftKind : state.rightKind;
        if (curTarget !== clean || curKind !== kind) return;

        const groupConfig = kind === 'preset'
            ? (res.ok ? (res.groupConfig || null) : null)
            : (res.ok ? getWorldbookEntryGroupConfig(clean) : null);

        if (side === 'left') {
            state.loadingLeft = false;
            state.leftRawEntries = res.ok ? res.entries : [];
            state.leftGroupConfig = groupConfig;
            if (res.ok) state.leftCache[kind] = { target: clean, entries: res.entries, groupConfig };
        } else {
            state.loadingRight = false;
            state.rightRawEntries = res.ok ? res.entries : [];
            state.rightGroupConfig = groupConfig;
            if (res.ok) state.rightCache[kind] = { target: clean, entries: res.entries, groupConfig };
        }
        if (res.ok && (kind === 'worldbook' || kind === 'preset')) {
            const snapKey = `${kind}::${clean}`;
            if (!state.initialSnapshots.has(snapKey)) {
                void captureTargetNativeSnapshot(kind, clean).then((snap) => {
                    if (snap && !state.initialSnapshots.has(snapKey)) {
                        state.initialSnapshots.set(snapKey, snap);
                    }
                });
            }
        }
        if (!res.ok) {
            showToast('error', res.error || `读取「${clean}」失败`);
        }
        recomputeAlignment();
        render();
        restorePaneScroll(side);
    }

    async function switchSideKind(side, nextKind) {
        const kind = nextKind === 'preset' ? 'preset' : (nextKind === 'favorites' ? 'favorites' : 'worldbook');
        const curBrowse = side === 'left' ? state.leftBrowseKind : state.rightBrowseKind;
        const curLoadedKind = side === 'left' ? state.leftKind : state.rightKind;
        const curLoadedTarget = side === 'left' ? state.leftTarget : state.rightTarget;
        if (kind === curBrowse && kind === curLoadedKind) return;

        savePaneScroll(side);

        const mem = side === 'left' ? state.leftMemory : state.rightMemory;
        const cache = side === 'left' ? state.leftCache : state.rightCache;

        // Snapshot current loaded book/preset into per-pane memory & cache before switching away
        if ((curLoadedKind === 'worldbook' || curLoadedKind === 'preset') && curLoadedTarget) {
            mem[curLoadedKind] = curLoadedTarget;
            cache[curLoadedKind] = {
                target: curLoadedTarget,
                entries: side === 'left' ? state.leftRawEntries : state.rightRawEntries,
                groupConfig: side === 'left' ? state.leftGroupConfig : state.rightGroupConfig,
            };
        }

        // 1. Switching to 收藏库: ALWAYS default to 全部收藏 so users see all favorites immediately
        if (kind === 'favorites') {
            mem.favorites = FAVORITE_GROUP_ALL;
            await loadSide(side, FAVORITE_GROUP_ALL, { explicitKind: 'favorites' });
            return;
        }

        // 2. Switching to 世界书 or 预设: restore remembered selection seamlessly if present
        const remembered = mem[kind] || '';
        if (remembered) {
            const cached = cache[kind];
            if (cached && cached.target === remembered) {
                if (side === 'left') {
                    state.leftKind = kind;
                    state.leftBrowseKind = kind;
                    state.leftTarget = remembered;
                    state.leftRawEntries = cached.entries;
                    state.leftGroupConfig = cached.groupConfig;
                    state.leftSelected.clear();
                    state.leftExpanded.clear();
                } else {
                    state.rightKind = kind;
                    state.rightBrowseKind = kind;
                    state.rightTarget = remembered;
                    state.rightRawEntries = cached.entries;
                    state.rightGroupConfig = cached.groupConfig;
                    state.rightSelected.clear();
                    state.rightExpanded.clear();
                }
                recomputeAlignment();
                render();
                restorePaneScroll(side);
                if (kind === 'preset') await ensurePresetListLoaded();
                return;
            }
            await loadSide(side, remembered, { explicitKind: kind });
            if (kind === 'preset') await ensurePresetListLoaded();
            return;
        }

        // 3. No remembered target for `kind`:
        //    - If currently viewing 收藏库, switch to empty state of `kind`
        //    - If currently viewing another loaded book/preset, keep it visible while browsing dropdown
        if (side === 'left') {
            state.leftBrowseKind = kind;
            if (curLoadedKind === 'favorites') {
                state.leftKind = kind;
                state.leftTarget = '';
                state.leftRawEntries = [];
                state.leftGroupConfig = null;
            }
        } else {
            state.rightBrowseKind = kind;
            if (curLoadedKind === 'favorites') {
                state.rightKind = kind;
                state.rightTarget = '';
                state.rightRawEntries = [];
                state.rightGroupConfig = null;
            }
        }
        recomputeAlignment();
        render({ preserveScroll: true });
        if (kind === 'preset') {
            await ensurePresetListLoaded();
        }
    }

    function filterEntriesForPane(items, query, { onlyEnabled = false, statusFilter = 'all' } = {}) {
        const needle = String(query ?? '').trim().toLowerCase();
        return items.filter((item) => {
            if (onlyEnabled && (item.disabled === true || item.disable === true)) return false;
            if (statusFilter !== 'all' && item.stitchStatus !== statusFilter) return false;
            if (!needle) return true;
            const title = String(item.title || '').toLowerCase();
            const keys = Array.isArray(item.keys) ? item.keys.join(' ').toLowerCase() : '';
            const content = String(item.content || '').toLowerCase();
            const sourceName = String(item.sourceName || '').toLowerCase();
            return title.includes(needle) || keys.includes(needle) || content.includes(needle) || sourceName.includes(needle);
        });
    }

    function refreshFavoritePanes() {
        if (state.leftKind === 'favorites') syncFavoritesPaneData('left');
        if (state.rightKind === 'favorites') syncFavoritesPaneData('right');
        recomputeAlignment();
    }

    function moveFavoriteById(side, favId, groupId) {
        const settings = getSettings();
        const res = moveFavoriteEntryToGroup(settings, favId, groupId || '');
        if (!res.ok) {
            showToast('error', res.error || '调整收藏分组失败');
            return;
        }
        saveSettings();
        window.dispatchEvent(new Event('wbo:favorites-changed'));
        refreshFavoritePanes();
        const grp = (settings.favoriteEntryGroups || []).find((g) => g.id === groupId);
        showToast('success', grp ? `已归入「${grp.name}」` : '已设为未分组');
        render({ preserveScroll: true });
    }

    /** Bottom-floating 4s undo bar for one-tap un-favorite. */
    function showFavUndoToast(message, record, index) {
        if (state.favUndo?.timer) clearTimeout(state.favUndo.timer);
        const timer = setTimeout(() => {
            if (!state.favUndo) return;
            state.favUndo = null;
            render({ preserveScroll: true });
        }, 4000);
        timer?.unref?.();
        state.favUndo = { record, index, message, timer };
        render({ preserveScroll: true });
    }

    function handleUndoUnfavorite() {
        const pending = state.favUndo;
        if (!pending) return;
        if (pending.timer) clearTimeout(pending.timer);
        const settings = getSettings();
        if (!Array.isArray(settings.favoriteEntries)) settings.favoriteEntries = [];
        const record = pending.record;
        if (record && record.id && !settings.favoriteEntries.some((f) => f.id === record.id)) {
            const at = Math.max(0, Math.min(Number(pending.index) || 0, settings.favoriteEntries.length));
            settings.favoriteEntries.splice(at, 0, record);
            saveSettings();
            window.dispatchEvent(new Event('wbo:favorites-changed'));
        }
        state.favUndo = null;
        refreshFavoritePanes();
        showToast('success', '已恢复收藏');
        render({ preserveScroll: true });
    }

    function handleToggleEntryStar(side, uid, starBtn) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const items = side === 'left' ? state.leftItems : state.rightItems;
        const entry = items.find((e) => e.uid === uid);
        if (!entry) return;

        const settings = getSettings();
        const anchorRect = starBtn?.getBoundingClientRect?.() || null;
        const anchor = anchorRect
            ? { top: anchorRect.top, bottom: anchorRect.bottom, right: anchorRect.right, left: anchorRect.left }
            : null;

        // 收藏库内：★ 直接移出收藏库（一步），底部给出 4 秒「撤销」
        if (kind === 'favorites') {
            const idx = Array.isArray(settings.favoriteEntries)
                ? settings.favoriteEntries.findIndex((f) => f.id === uid)
                : -1;
            const res = removeFavoriteEntryById(settings, uid);
            if (!res.ok) return;
            saveSettings();
            window.dispatchEvent(new Event('wbo:favorites-changed'));
            refreshFavoritePanes();
            showFavUndoToast(`已移出收藏库「${entry.title || '(无标题)'}」`, res.removed, idx);
            return;
        }

        const res = toggleFavoriteEntry(settings, {
            sourceKind: kind,
            sourceName: targetName,
            entry,
        });
        if (!res.ok) return;
        saveSettings();
        window.dispatchEvent(new Event('wbo:favorites-changed'));

        // Update star button in place -> ZERO scrollTop jump
        if (starBtn) {
            starBtn.classList.toggle('is-starred', res.starred);
            starBtn.setAttribute('aria-pressed', res.starred ? 'true' : 'false');
            starBtn.title = res.starred ? '取消收藏（仅移出收藏库）' : '收藏此条目';
            starBtn.innerHTML = wboIcon('star', 14, { filled: res.starred });
        }

        if (res.starred && res.favorite?.id) {
            // 未收藏 → 收藏：弹出轻量分组浮层（不选则留未分组）
            state.favPicker = {
                favId: res.favorite.id,
                entryTitle: entry.title || '(无标题)',
                groupId: res.favorite.groupId || '',
                side,
                anchor,
            };
        } else if (res.removed) {
            if (state.favPicker && state.favPicker.favId === res.removed.id) state.favPicker = null;
            const idx = Array.isArray(settings.favoriteEntries) ? settings.favoriteEntries.length : 0;
            showFavUndoToast(`已取消收藏「${entry.title || '(无标题)'}」`, res.removed, idx);
            // showFavUndoToast already renders; still refresh favorites pane below
        }

        // If the opposite pane is displaying 收藏库, refresh it live
        refreshFavoritePanes();
        if (!state.favUndo) render({ preserveScroll: true });
    }

    /** 收藏库卡片内的分组标签：点击弹出分组选择器 */
    function openFavPickerForFavorite(side, favId, anchorEl) {
        const settings = getSettings();
        const rec = (settings.favoriteEntries || []).find((f) => f.id === favId);
        if (!rec) return;
        const r = anchorEl?.getBoundingClientRect?.();
        state.favPicker = {
            favId,
            entryTitle: rec.title || '(无标题)',
            groupId: rec.groupId || '',
            side,
            removable: true,
            anchor: r ? { top: r.top, bottom: r.bottom, right: r.right, left: r.left } : null,
        };
        render({ preserveScroll: true });
    }

    async function handleCreateFavoriteGroup(side) {
        const name = await openInlineTextPrompt({
            title: '新建收藏分组',
            label: '输入收藏分组名称（如「常用文风」「防抢话规则」「通用补丁」）：',
            placeholder: '例如：常用文风',
            confirmText: '创建分组',
        });
        if (!name || !String(name).trim()) return;
        const settings = getSettings();
        const res = addFavoriteEntryGroup(settings, name);
        if (!res.ok) {
            showToast('error', res.error || '新建收藏分组失败');
            return;
        }
        saveSettings();
        showToast('success', `已创建收藏分组「${res.group.name}」`);
        await loadSide(side, res.group.id);
    }

    async function handleRenameFavoriteGroup(side) {
        const groupId = side === 'left' ? state.leftTarget : state.rightTarget;
        const settings = getSettings();
        const group = (settings.favoriteEntryGroups || []).find((g) => g.id === groupId);
        if (!group) return;
        const nextName = await openInlineTextPrompt({
            title: '重命名收藏分组',
            label: '输入新的收藏分组名称：',
            defaultValue: group.name,
            placeholder: group.name,
            confirmText: '确认重命名',
        });
        if (!nextName || !String(nextName).trim()) return;
        const res = renameFavoriteEntryGroup(settings, groupId, nextName);
        if (!res.ok) {
            showToast('error', res.error || '重命名失败');
            return;
        }
        saveSettings();
        showToast('success', `已重命名为「${res.group.name}」`);
        render({ preserveScroll: true });
    }

    function handleDeleteFavoriteGroup(side) {
        const groupId = side === 'left' ? state.leftTarget : state.rightTarget;
        const settings = getSettings();
        const group = (settings.favoriteEntryGroups || []).find((g) => g.id === groupId);
        if (!group) return;
        const res = deleteFavoriteEntryGroup(settings, groupId);
        if (!res.ok) {
            showToast('error', res.error || '删除分组失败');
            return;
        }
        saveSettings();
        showToast('info', `已删除收藏分组「${group.name}」，组内条目已移入未分组`);
        void loadSide(side, FAVORITE_GROUP_ALL);
    }

    async function toggleEntryEnabledInPlace(side, uid, switchBtn) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const rawList = side === 'left' ? state.leftRawEntries : state.rightRawEntries;
        const items = side === 'left' ? state.leftItems : state.rightItems;
        const entry = items.find((e) => e.uid === uid);
        const rawEntry = rawList.find((e) => String(e.uid) === uid);
        if (!targetName || !entry) return;

        const nextDisabled = !entry.disabled;
        const nextEnabled = !nextDisabled;
        if (switchBtn) switchBtn.disabled = true;

        const res = kind === 'preset'
            ? await savePresetEntryPatch(targetName, uid, { enabled: nextEnabled })
            : await saveWorldbookEntryPatch(targetName, uid, { disable: nextDisabled });

        if (switchBtn) switchBtn.disabled = false;
        if (!res.ok) {
            showToast('error', res.error || '切换条目开关失败');
            return;
        }

        entry.disabled = nextDisabled;
        if (rawEntry) rawEntry.disabled = nextDisabled;
        state.modifiedTargets.add(`${kind}::${targetName}`);

        // Update DOM in place -> ZERO scrollTop jump
        const row = switchBtn?.closest('.wbo-stitch-entry-row');
        if (row) {
            row.classList.toggle('is-on', nextEnabled);
            row.classList.toggle('is-off', nextDisabled);
        }
        if (switchBtn) {
            switchBtn.setAttribute('aria-checked', nextEnabled ? 'true' : 'false');
        }
    }

    async function handleRestoreInitial(side) {
        if (state.stitchBusy) return;
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const snapKey = `${kind}::${targetName}`;
        const snap = state.initialSnapshots.get(snapKey);
        if (!snap) {
            showToast('info', '暂无可恢复的初始快照');
            return;
        }
        state.stitchBusy = true;
        updateCapsuleState();
        const res = await restoreTargetNativeSnapshotDirect(kind, targetName, snap);
        state.stitchBusy = false;
        if (!res.ok) {
            showToast('error', res.error || '恢复失败');
            updateCapsuleState();
            return;
        }
        state.modifiedTargets.delete(snapKey);
        showToast('success', `已将「${targetName}」恢复到最初状态`);
        const scrollSaved = captureScrollPositions();
        const reload = kind === 'preset'
            ? await fetchPresetEntriesForStitch(targetName)
            : await fetchWorldbookEntriesForStitch(targetName);
        if (reload.ok) {
            const nextGroupCfg = kind === 'preset' ? (reload.groupConfig || null) : getWorldbookEntryGroupConfig(targetName);
            if (state.leftKind === kind && state.leftTarget === targetName) {
                state.leftRawEntries = reload.entries;
                state.leftGroupConfig = nextGroupCfg;
            }
            if (state.rightKind === kind && state.rightTarget === targetName) {
                state.rightRawEntries = reload.entries;
                state.rightGroupConfig = nextGroupCfg;
            }
            recomputeAlignment();
        }
        render({ preserveScroll: false });
        restoreScrollPositions(scrollSaved);
    }

    function openEntryInFullDiff(side, uid) {
        const rightByUid = new Map(state.rightItems.map((e) => [e.uid, e]));
        const matchedRight = new Set();
        const pairs = [];
        for (const l of state.leftItems) {
            const r = l.counterpartUid ? (rightByUid.get(l.counterpartUid) || null) : null;
            if (r) matchedRight.add(r.uid);
            pairs.push({ left: l, right: r, title: l.title || r?.title || '(无标题)' });
        }
        for (const r of state.rightItems) {
            if (!matchedRight.has(r.uid)) {
                pairs.push({ left: null, right: r, title: r.title || '(无标题)' });
            }
        }
        let initialIndex = pairs.findIndex((p) => (side === 'left' ? p.left?.uid === uid : p.right?.uid === uid));
        if (initialIndex < 0) initialIndex = 0;

        const labelForSide = (kind, target, fallback) => {
            if (kind === 'favorites') return '收藏库';
            if (!target) return fallback;
            return `${kind === 'preset' ? '预设' : '世界书'} · ${target}`;
        };

        // In-window full-width Compare & Diff (no second stacked modal)
        captureScrollPositions();
        state.inlineDiff = {
            pairs,
            initialIndex,
            leftLabel: labelForSide(state.leftKind, state.leftTarget, '左侧'),
            rightLabel: labelForSide(state.rightKind, state.rightTarget, '右侧'),
            leftKind: state.leftKind === 'favorites' ? 'worldbook' : state.leftKind,
            rightKind: state.rightKind === 'favorites' ? 'worldbook' : state.rightKind,
            leftName: state.leftKind === 'favorites' ? '' : state.leftTarget,
            rightName: state.rightKind === 'favorites' ? '' : state.rightTarget,
            onSaved: ({ side: savedSide, uid: savedUid, content, draft }) => {
                const rawList = savedSide === 'left' ? state.leftRawEntries : state.rightRawEntries;
                const raw = rawList.find((e) => String(e.uid) === String(savedUid));
                if (raw) {
                    raw.content = content;
                    if (draft) {
                        raw.title = draft.title.trim() || raw.title;
                        raw.disabled = !draft.enabled;
                        raw.disable = !draft.enabled;
                        raw.constant = Boolean(draft.constant);
                        raw.keys = String(draft.keysText ?? '').split(/[,，\n]/).map((k) => k.trim()).filter(Boolean);
                        raw.role = draft.role;
                        raw.position = draft.position;
                        raw.depth = draft.depth;
                        raw.order = draft.order;
                    }
                }
                recomputeAlignment();
            },
            onCreated: ({ side: createdSide, entry }) => {
                // 对比页在对面新建条目后，把新条目并入本栏原始数据，关闭对比即可看到
                if (createdSide === 'left') {
                    state.leftRawEntries = [...state.leftRawEntries, entry];
                } else {
                    state.rightRawEntries = [...state.rightRawEntries, entry];
                }
                recomputeAlignment();
            },
        };
        render();
    }

    async function saveInlineEntryFields(side, uid, panelEl) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const rawList = side === 'left' ? state.leftRawEntries : state.rightRawEntries;
        const rawEntry = rawList.find((e) => String(e.uid) === String(uid));
        if (!targetName || !rawEntry || kind === 'favorites') return;

        const title = String(panelEl.querySelector('[data-ie-field="title"]')?.value ?? rawEntry.title ?? '').trim() || '(无标题)';
        const content = String(panelEl.querySelector('[data-ie-field="content"]')?.value ?? rawEntry.content ?? '');
        const depth = Number(panelEl.querySelector('[data-ie-field="depth"]')?.value ?? rawEntry.depth ?? 4);
        const order = Number(panelEl.querySelector('[data-ie-field="order"]')?.value ?? rawEntry.order ?? 100);

        let res;
        if (kind === 'preset') {
            const role = String(panelEl.querySelector('[data-ie-field="role"]')?.value ?? rawEntry.role ?? 'system');
            const pos = Number(panelEl.querySelector('[data-ie-field="position"]')?.value ?? rawEntry.position ?? 0);
            res = await savePresetEntryPatch(targetName, uid, {
                name: title,
                content,
                role,
                injection_position: pos === 1 ? 1 : 0,
                injection_depth: Number.isFinite(depth) ? depth : 4,
                injection_order: Number.isFinite(order) ? order : 100,
            });
            if (res.ok) {
                rawEntry.title = title;
                rawEntry.content = content;
                rawEntry.role = role;
                rawEntry.position = pos === 1 ? 1 : 0;
                rawEntry.depth = Number.isFinite(depth) ? depth : 4;
                rawEntry.order = Number.isFinite(order) ? order : 100;
            }
        } else {
            const constant = panelEl.querySelector('[data-ie-field="constant"]')?.value === '1';
            const keysRaw = String(panelEl.querySelector('[data-ie-field="keys"]')?.value ?? '');
            const keys = keysRaw.split(/[,，\n]/).map((k) => k.trim()).filter(Boolean);
            res = await saveWorldbookEntryPatch(targetName, uid, {
                comment: title,
                content,
                constant,
                selective: !constant,
                key: keys,
                depth: Number.isFinite(depth) ? depth : 4,
                order: Number.isFinite(order) ? order : 100,
            });
            if (res.ok) {
                rawEntry.title = title;
                rawEntry.content = content;
                rawEntry.constant = constant;
                rawEntry.keys = keys;
                rawEntry.depth = Number.isFinite(depth) ? depth : 4;
                rawEntry.order = Number.isFinite(order) ? order : 100;
            }
        }
        if (!res.ok) {
            showToast('error', res.error || '保存原生条目失败');
            return;
        }
        recomputeAlignment();
        state.modifiedTargets.add(`${kind}::${targetName}`);
        showToast('success', `已同步保存「${title}」到酒馆原生数据`);
        render({ preserveScroll: true });
    }

    async function performStitch(direction, uids, { insertBeforeUid = null, dropGroupId = '' } = {}) {
        if (state.stitchBusy) return;
        const srcSide = direction === 'left-to-right' ? 'left' : 'right';
        const dstSide = direction === 'left-to-right' ? 'right' : 'left';
        const srcKind = srcSide === 'left' ? state.leftKind : state.rightKind;
        const dstKind = dstSide === 'left' ? state.leftKind : state.rightKind;
        const srcName = srcSide === 'left' ? state.leftTarget : state.rightTarget;
        const dstName = dstSide === 'left' ? state.leftTarget : state.rightTarget;

        const cleanUids = [...new Set((uids || []).map((u) => String(u)))];
        if (cleanUids.length === 0) return;

        // Dropping from WB/Preset into 收藏库 -> star & add into currently selected favorite group (copy, source kept)
        if (dstKind === 'favorites') {
            if (srcKind === 'favorites') {
                showToast('info', '两栏均为收藏库，请在行内下拉直接移动分组');
                return;
            }
            const srcItems = srcSide === 'left' ? state.leftItems : state.rightItems;
            const byUid = new Map(srcItems.map((e) => [e.uid, e]));
            const targetGroupId = (dstName && dstName !== FAVORITE_GROUP_ALL && dstName !== FAVORITE_GROUP_UNGROUPED) ? dstName : '';
            const settings = getSettings();
            let added = 0;
            for (const u of cleanUids) {
                const entry = byUid.get(u);
                if (!entry) continue;
                const r = upsertFavoriteEntrySnapshot(settings, {
                    sourceKind: srcKind,
                    sourceName: srcName,
                    entry,
                    groupId: targetGroupId,
                });
                if (r.ok) added += 1;
            }
            if (added > 0) {
                saveSettings();
                if (srcSide === 'left') state.leftSelected.clear();
                else state.rightSelected.clear();
                syncFavoritesPaneData(dstSide);
                recomputeAlignment();
                showToast('success', `已收藏 ${added} 条到收藏库`);
                render({ preserveScroll: true });
            }
            return;
        }

        if ((srcKind !== 'favorites' && !srcName) || !dstName) {
            showToast('warning', '请先在目标栏选择世界书或预设');
            return;
        }

        state.stitchBusy = true;
        updateCapsuleState();
        const stitchSettings = getSettings();
        const res = await stitchEntriesCrossTypeDirect({
            sourceKind: srcKind,
            sourceName: srcName,
            sourceUids: cleanUids,
            targetKind: dstKind,
            targetName: dstName,
            skipIdentical: stitchSettings.stitchSkipIdentical !== false,
            conflictMode: stitchSettings.stitchConflictMode === 'overwrite' ? 'overwrite' : 'copy',
            insertBeforeUid,
        });
        state.stitchBusy = false;

        if (!res.ok) {
            showToast('error', res.error || '复制缝合失败');
            updateCapsuleState();
            return;
        }

        const { addedCount, overwrittenCount, skippedCount, changedCount } = res.summary || {};
        if (res.undoRecord && changedCount > 0) {
            state.undoStack.push(res.undoRecord);
            if (state.undoStack.length > 20) state.undoStack.shift();
            state.modifiedTargets.add(`${dstKind}::${dstName}`);
        }
        if (srcSide === 'left') state.leftSelected.clear();
        else state.rightSelected.clear();

        if (changedCount === 0) {
            showToast('info', `未写入新条目（跳过 ${skippedCount || 0} 条相同正文）`);
            render({ preserveScroll: true });
            return;
        }

        const parts = [];
        if (addedCount > 0) parts.push(`新增 ${addedCount} 条`);
        if (overwrittenCount > 0) parts.push(`覆盖 ${overwrittenCount} 条`);
        if (skippedCount > 0) parts.push(`跳过相同 ${skippedCount} 条`);
        showToast('success', `已复制至「${dstName}」：${parts.join('，')}`);

        // When target worldbook uses entry groups and drop landed inside a group, assign new UIDs to that group
        if (dstKind === 'worldbook' && dropGroupId && Array.isArray(res.undoRecord?.addedKeys) && res.undoRecord.addedKeys.length > 0) {
            assignWorldbookEntriesToGroup(dstName, res.undoRecord.addedKeys, dropGroupId);
        }

        const scrollSaved = captureScrollPositions();
        const reload = dstKind === 'preset'
            ? await fetchPresetEntriesForStitch(dstName)
            : await fetchWorldbookEntriesForStitch(dstName);
        if (reload.ok) {
            const nextGroupCfg = dstKind === 'preset'
                ? (reload.groupConfig || null)
                : getWorldbookEntryGroupConfig(dstName);
            const syncBoth = state.leftKind === dstKind && state.leftTarget === dstName
                && state.rightKind === dstKind && state.rightTarget === dstName;
            if (syncBoth || dstSide === 'left') {
                state.leftRawEntries = reload.entries;
                state.leftGroupConfig = nextGroupCfg;
                if (dstKind === 'worldbook' || dstKind === 'preset') {
                    state.leftCache[dstKind] = { target: dstName, entries: reload.entries, groupConfig: nextGroupCfg };
                }
            }
            if (syncBoth || dstSide === 'right') {
                state.rightRawEntries = reload.entries;
                state.rightGroupConfig = nextGroupCfg;
                if (dstKind === 'worldbook' || dstKind === 'preset') {
                    state.rightCache[dstKind] = { target: dstName, entries: reload.entries, groupConfig: nextGroupCfg };
                }
            }
            recomputeAlignment();
        }
        render({ preserveScroll: false });
        restoreScrollPositions(scrollSaved);
    }

    async function performUndo() {
        if (state.stitchBusy || state.undoStack.length === 0) return;
        const record = state.undoStack[state.undoStack.length - 1];
        state.stitchBusy = true;
        updateCapsuleState();
        const res = await undoStitchDirect(record);
        state.stitchBusy = false;
        if (!res.ok) {
            showToast('error', res.error || '撤回失败');
            updateCapsuleState();
            return;
        }
        state.undoStack.pop();
        const targetLabel = record.targetName || record.targetWorldName || '';
        showToast('success', `已撤回对「${targetLabel}」的上次操作`);

        const scrollSaved = captureScrollPositions();
        const targetKind = record.targetKind === 'preset' ? 'preset' : 'worldbook';
        const reload = targetKind === 'preset'
            ? await fetchPresetEntriesForStitch(targetLabel)
            : await fetchWorldbookEntriesForStitch(targetLabel);
        if (reload.ok) {
            const nextGroupCfg = targetKind === 'preset'
                ? (reload.groupConfig || null)
                : getWorldbookEntryGroupConfig(targetLabel);
            if (state.leftKind === targetKind && state.leftTarget === targetLabel) {
                state.leftRawEntries = reload.entries;
                state.leftGroupConfig = nextGroupCfg;
                state.leftCache[targetKind] = { target: targetLabel, entries: reload.entries, groupConfig: nextGroupCfg };
            }
            if (state.rightKind === targetKind && state.rightTarget === targetLabel) {
                state.rightRawEntries = reload.entries;
                state.rightGroupConfig = nextGroupCfg;
                state.rightCache[targetKind] = { target: targetLabel, entries: reload.entries, groupConfig: nextGroupCfg };
            }
            recomputeAlignment();
        }
        render({ preserveScroll: false });
        restoreScrollPositions(scrollSaved);
    }

    async function handleDeleteEntries(side, uids) {
        if (state.stitchBusy) return;
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const cleanUids = [...new Set((uids || []).map((u) => String(u ?? '').trim()).filter(Boolean))];
        if (cleanUids.length === 0) return;

        if (kind === 'favorites') {
            const settings = getSettings();
            let removed = 0;
            for (const id of cleanUids) {
                const r = removeFavoriteEntryById(settings, id);
                if (r.ok) removed += 1;
            }
            if (removed > 0) {
                saveSettings();
                window.dispatchEvent(new Event('wbo:favorites-changed'));
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                const exp = side === 'left' ? state.leftExpanded : state.rightExpanded;
                for (const id of cleanUids) {
                    sel.delete(id);
                    exp.delete(id);
                }
                if (state.leftKind === 'favorites') syncFavoritesPaneData('left');
                if (state.rightKind === 'favorites') syncFavoritesPaneData('right');
                recomputeAlignment();
                showToast('info', `已移出 ${removed} 条收藏`);
                render({ preserveScroll: true });
            }
            return;
        }

        if (!targetName) return;
        state.stitchBusy = true;
        updateCapsuleState();
        const res = kind === 'preset'
            ? await deletePresetEntriesDirect(targetName, cleanUids)
            : await deleteWorldbookEntriesDirect(targetName, cleanUids);
        state.stitchBusy = false;

        if (!res.ok) {
            showToast('error', res.error || '删除条目失败');
            updateCapsuleState();
            return;
        }

        if (res.undoRecord) {
            state.undoStack.push(res.undoRecord);
            if (state.undoStack.length > 20) state.undoStack.shift();
        }
        state.modifiedTargets.add(`${kind}::${targetName}`);
        const sel = side === 'left' ? state.leftSelected : state.rightSelected;
        const exp = side === 'left' ? state.leftExpanded : state.rightExpanded;
        for (const id of cleanUids) {
            sel.delete(id);
            exp.delete(id);
        }

        const scrollSaved = captureScrollPositions();
        const reload = kind === 'preset'
            ? await fetchPresetEntriesForStitch(targetName)
            : await fetchWorldbookEntriesForStitch(targetName);
        if (reload.ok) {
            const nextGroupCfg = kind === 'preset'
                ? (reload.groupConfig || null)
                : getWorldbookEntryGroupConfig(targetName);
            if (state.leftKind === kind && state.leftTarget === targetName) {
                state.leftRawEntries = reload.entries;
                state.leftGroupConfig = nextGroupCfg;
                state.leftCache[kind] = { target: targetName, entries: reload.entries, groupConfig: nextGroupCfg };
            }
            if (state.rightKind === kind && state.rightTarget === targetName) {
                state.rightRawEntries = reload.entries;
                state.rightGroupConfig = nextGroupCfg;
                state.rightCache[kind] = { target: targetName, entries: reload.entries, groupConfig: nextGroupCfg };
            }
            recomputeAlignment();
        }
        showToast('success', `已删除 ${res.deletedCount || cleanUids.length} 条（可点击撤回恢复）`);
        render({ preserveScroll: false });
        restoreScrollPositions(scrollSaved);
    }

    async function handleJumpToFavoriteSource(side, favUid) {
        const items = side === 'left' ? state.leftItems : state.rightItems;
        const entry = items.find((e) => String(e.uid) === String(favUid));
        if (!entry || !entry.sourceName) {
            showToast('info', '该收藏条目未记录来源世界书或预设');
            return;
        }
        const targetKind = entry.sourceKind === 'preset' ? 'preset' : 'worldbook';
        const targetName = String(entry.sourceName).trim();
        const targetSourceUid = String(entry.sourceUid ?? '').trim();
        const targetTitle = String(entry.title ?? '').trim();

        // Clear filters that might hide the jumped entry
        if (side === 'left') {
            state.leftQuery = '';
            state.leftOnlyEnabled = false;
            state.leftStatusFilter = 'all';
        } else {
            state.rightQuery = '';
            state.rightOnlyEnabled = false;
            state.rightStatusFilter = 'all';
        }

        await loadSide(side, targetName, { explicitKind: targetKind });
        const loadedItems = side === 'left' ? state.leftItems : state.rightItems;
        const matched = loadedItems.find((e) => targetSourceUid && String(e.uid) === targetSourceUid)
            || loadedItems.find((e) => targetTitle && String(e.title ?? '').trim() === targetTitle);
        if (!matched) {
            showToast('info', `已载入「${targetName}」，但未找到原条目（可能已删除或重命名）`);
            return;
        }

        // If matched entry is inside a collapsed group, expand that group first
        const groupCfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
        const collapsedSet = side === 'left' ? state.leftCollapsedGroups : state.rightCollapsedGroups;
        if (groupCfg && collapsedSet.size > 0) {
            const gid = groupCfg.assignments?.[String(matched.uid)] || '__ungrouped__';
            if (collapsedSet.has(gid)) {
                collapsedSet.delete(gid);
                render({ preserveScroll: false });
            }
        }

        const listEl = root.querySelector(`[data-pane-list="${side}"]`);
        const rowEl = listEl?.querySelector(`[data-stitch-row="${side}"][data-entry-uid="${String(matched.uid).replace(/"/g, '\\"')}"]`);
        if (rowEl) {
            try { rowEl.scrollIntoView?.({ block: 'center', behavior: 'smooth' }); } catch { /* mock DOM */ }
            rowEl.classList.add('is-jump-highlight');
            setTimeout(() => rowEl.classList.remove('is-jump-highlight'), 1800);
        }
        showToast('success', `已跳转至「${targetName}」· ${matched.title || targetTitle}`);
    }

    async function handleCreateTarget(side) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const isPreset = kind === 'preset';
        const name = await openInlineTextPrompt({
            title: isPreset ? '新建空白预设' : '新建空白世界书',
            label: isPreset ? '输入新预设名称：' : '输入新世界书名称：',
            placeholder: isPreset ? '例如：我的自定义预设' : '例如：我的缝合汇总书',
            confirmText: '创建并载入',
        });
        if (!name || !String(name).trim()) return;
        const res = isPreset
            ? await createEmptyPresetDirect(name)
            : await createEmptyWorldbookDirect(name);
        if (!res.ok) {
            showToast('error', res.error || '新建失败');
            return;
        }
        const createdName = isPreset ? res.presetName : res.worldName;
        showToast('success', `已创建${isPreset ? '空白预设' : '空白世界书'}「${createdName}」`);
        if (isPreset) {
            state.presetNames = [...new Set([...state.presetNames, createdName])].sort(compareZhCn);
        } else if (typeof _callbacks.onRefresh === 'function') {
            _callbacks.onRefresh();
        }
        await loadSide(side, createdName);
    }

    async function handleCreateEntrySubmit(side, formEl) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        if (!targetName) {
            showToast('warning', `请先选择${kind === 'preset' ? '预设' : '世界书'}`);
            return;
        }
        const title = String(formEl.querySelector('[data-new-entry-title]')?.value ?? '').trim();
        const content = String(formEl.querySelector('[data-new-entry-content]')?.value ?? '');
        if (!title) {
            showToast('warning', '请填写条目标题');
            return;
        }
        let res;
        if (kind === 'preset') {
            const role = String(formEl.querySelector('[data-new-entry-role]')?.value ?? 'system');
            res = await createPresetEntryDirect(targetName, { name: title, content, role, enabled: true });
        } else {
            const trigger = String(formEl.querySelector('[data-new-entry-trigger]')?.value ?? 'constant');
            const keysRaw = String(formEl.querySelector('[data-new-entry-keys]')?.value ?? '');
            const keys = keysRaw.split(/[,，\n]/).map((k) => k.trim()).filter(Boolean);
            res = await createWorldbookEntryDirect(targetName, {
                comment: title,
                content,
                constant: trigger === 'constant',
                key: trigger === 'constant' ? [] : keys,
                disable: false,
            });
        }
        if (!res.ok) {
            showToast('error', res.error || '新建条目失败');
            return;
        }
        state.createEntrySide = null;
        showToast('success', `已新建条目「${title}」`);
        const scrollSaved = captureScrollPositions();
        const reload = kind === 'preset'
            ? await fetchPresetEntriesForStitch(targetName)
            : await fetchWorldbookEntriesForStitch(targetName);
        if (reload.ok) {
            if (side === 'left') state.leftRawEntries = reload.entries;
            else state.rightRawEntries = reload.entries;
            recomputeAlignment();
        }
        render({ preserveScroll: false });
        restoreScrollPositions(scrollSaved);
    }

    function updateCapsuleState() {
        const undoBtn = root.querySelector('[data-capsule-undo]');
        if (undoBtn) {
            const cnt = state.undoStack.length;
            undoBtn.hidden = cnt === 0;
            undoBtn.disabled = cnt === 0 || state.stitchBusy;
            undoBtn.title = cnt > 0
                ? `撤回上次操作（可撤回 ${cnt} 次）`
                : '撤回';
            undoBtn.textContent = cnt > 0 ? `撤回 (${cnt})` : '撤回';
        }
        const rulesBtn = root.querySelector('[data-capsule-rules]');
        if (rulesBtn) rulesBtn.classList.toggle('is-active', state.rulesOpen);
    }

    // -------------------------------------------------------------------------
    // Handle-less direct row drag-to-copy (desktop >6px, iOS 260ms long-press)
    // -------------------------------------------------------------------------
    function startRowPointerDrag(ev, rowEl, sourceSide, anchorUid) {
        if (state.stitchBusy) return;
        const targetSide = sourceSide === 'left' ? 'right' : 'left';
        const srcKind = sourceSide === 'left' ? state.leftKind : state.rightKind;
        const dstKind = targetSide === 'left' ? state.leftKind : state.rightKind;
        const srcName = sourceSide === 'left' ? state.leftTarget : state.rightTarget;
        const dstName = targetSide === 'left' ? state.leftTarget : state.rightTarget;

        const isTouch = ev.pointerType === 'touch' || ev.pointerType === 'pen';
        const srcItems = sourceSide === 'left' ? state.leftItems : state.rightItems;
        const srcMulti = sourceSide === 'left' ? state.leftMultiSelect : state.rightMultiSelect;
        const srcSelected = sourceSide === 'left' ? state.leftSelected : state.rightSelected;
        const dragUids = srcMulti && srcSelected.has(anchorUid)
            ? srcItems.filter((item) => srcSelected.has(item.uid)).map((item) => item.uid)
            : [anchorUid];
        if (dragUids.length === 0) return;

        const anchorItem = srcItems.find((i) => i.uid === anchorUid);
        const startX = ev.clientX;
        const startY = ev.clientY;
        const pointerId = ev.pointerId;
        let lastX = startX;
        let lastY = startY;
        let dragging = false;
        let holdTimer = 0;
        let ghost = null;
        let dropMarker = null;
        let currentDrop = null;
        let favDropGroupId = null;

        const sourcePane = root.querySelector(`[data-stitch-pane="${sourceSide}"]`);
        const sourceList = root.querySelector(`[data-pane-list="${sourceSide}"]`);
        const targetPane = root.querySelector(`[data-stitch-pane="${targetSide}"]`);
        const targetList = root.querySelector(`[data-pane-list="${targetSide}"]`);
        const canReorderSamePane = srcKind === 'preset' && Boolean(srcName);
        // 收藏库：可把条目直接拖到上方的收藏分组胶囊上快速移组
        const canFavGroupDrag = srcKind === 'favorites' && dragUids.length === 1;

        const clearDropVisuals = () => {
            if (targetPane) targetPane.classList.remove('is-drop-target');
            if (sourcePane) sourcePane.classList.remove('is-drop-target');
            if (dropMarker) {
                dropMarker.remove();
                dropMarker = null;
            }
            root.querySelectorAll('[data-fav-group-pill].is-fav-drop-target').forEach((el) => el.classList.remove('is-fav-drop-target'));
            favDropGroupId = null;
            currentDrop = null;
        };

        const swallowNextClick = () => {
            const onClick = (clickEv) => {
                try {
                    clickEv.preventDefault();
                    clickEv.stopPropagation();
                } catch { /* ignore */ }
                document.removeEventListener('click', onClick, true);
            };
            document.addEventListener('click', onClick, true);
            setTimeout(() => document.removeEventListener('click', onClick, true), 120);
        };

        const blockTouchScroll = (touchEv) => {
            if (dragging) {
                try { touchEv.preventDefault(); } catch { /* ignore */ }
            }
        };

        const cleanup = () => {
            if (holdTimer) {
                clearTimeout(holdTimer);
                holdTimer = 0;
            }
            activeDragAbort = null;
            root.classList.remove('is-dragging');
            document.body?.classList?.remove('wbo-stitch-dragging-lock');
            clearDropVisuals();
            if (ghost) {
                ghost.remove();
                ghost = null;
            }
            root.querySelectorAll('.wbo-stitch-entry-row.is-dragging-source').forEach((el) => {
                el.classList.remove('is-dragging-source');
            });
            try {
                if (rowEl.hasPointerCapture?.(pointerId)) rowEl.releasePointerCapture(pointerId);
            } catch { /* ignore */ }
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onCancel, true);
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('touchmove', blockTouchScroll, { capture: true });
        };
        activeDragAbort = cleanup;

        const computeDropInPane = (paneEl, listEl, mode, clientX, clientY) => {
            if (!paneEl || !listEl) return null;
            const paneRect = paneEl.getBoundingClientRect();
            const inPane = clientX >= paneRect.left && clientX <= paneRect.right &&
                clientY >= paneRect.top && clientY <= paneRect.bottom;
            if (!inPane) return null;

            const listRect = listEl.getBoundingClientRect();
            const edge = 28;
            if (clientY < listRect.top + edge) listEl.scrollTop -= 10;
            else if (clientY > listRect.bottom - edge) listEl.scrollTop += 10;

            const wraps = [...listEl.querySelectorAll('.wbo-stitch-entry-wrap[data-entry-uid]')];
            let insertBeforeUid = null;
            let dropGroupId = '';
            let markerTop = 4;

            if (wraps.length === 0) {
                markerTop = 8;
            } else {
                let matched = false;
                for (const wrap of wraps) {
                    const r = wrap.getBoundingClientRect();
                    const mid = r.top + r.height / 2;
                    if (clientY < mid) {
                        insertBeforeUid = wrap.getAttribute('data-entry-uid');
                        dropGroupId = wrap.closest('[data-group-section-id]')?.getAttribute('data-group-section-id') || '';
                        markerTop = Math.max(0, r.top - listRect.top + listEl.scrollTop - 2);
                        matched = true;
                        break;
                    }
                }
                if (!matched) {
                    const lastWrap = wraps[wraps.length - 1];
                    const lastRect = lastWrap.getBoundingClientRect();
                    insertBeforeUid = null;
                    dropGroupId = lastWrap.closest('[data-group-section-id]')?.getAttribute('data-group-section-id') || '';
                    markerTop = Math.max(4, lastRect.bottom - listRect.top + listEl.scrollTop + 2);
                }
            }
            return { mode, paneEl, listEl, insertBeforeUid, dropGroupId, markerTop };
        };

        const computeDropInTarget = (clientX, clientY) => {
            if (canReorderSamePane) {
                const sameDrop = computeDropInPane(sourcePane, sourceList, 'reorder-self', clientX, clientY);
                if (sameDrop) return sameDrop;
            }
            const dstReady = dstKind === 'favorites' || Boolean(dstName);
            const bothFavorites = srcKind === 'favorites' && dstKind === 'favorites';
            if (dstReady && !bothFavorites) {
                return computeDropInPane(targetPane, targetList, 'stitch-other', clientX, clientY);
            }
            return null;
        };

        const armDrag = () => {
            holdTimer = 0;
            if (dragging) return;
            const srcReady = srcKind === 'favorites' || Boolean(srcName);
            const dstReady = dstKind === 'favorites' || Boolean(dstName);
            const bothFavorites = srcKind === 'favorites' && dstKind === 'favorites';
            const canCrossPane = srcReady && dstReady && !bothFavorites;
            if (!canCrossPane && !canReorderSamePane && !canFavGroupDrag) {
                cleanup();
                showToast('info', '请先在另一栏选择目标世界书、预设或收藏库，再拖动复制');
                return;
            }
            dragging = true;
            root.classList.add('is-dragging');
            document.body?.classList?.add('wbo-stitch-dragging-lock');
            try { window.getSelection?.()?.removeAllRanges?.(); } catch { /* ignore */ }
            try { rowEl.setPointerCapture?.(pointerId); } catch { /* ignore */ }
            if (isTouch) {
                window.addEventListener('touchmove', blockTouchScroll, { capture: true, passive: false });
            }

            const dragSet = new Set(dragUids);
            root.querySelectorAll(`[data-pane-list="${sourceSide}"] .wbo-stitch-entry-wrap[data-entry-uid]`).forEach((wrap) => {
                if (dragSet.has(wrap.getAttribute('data-entry-uid'))) {
                    wrap.querySelector('.wbo-stitch-entry-row')?.classList.add('is-dragging-source');
                }
            });
            ghost = document.createElement('div');
            ghost.className = 'wbo-stitch-drag-ghost';
            ghost.textContent = dragUids.length > 1
                ? `拖动 ${dragUids.length} 条`
                : `${canFavGroupDrag ? '移组' : (canReorderSamePane && !canCrossPane ? '调序' : '拖动')}：${anchorItem?.title || '条目'}`;
            ghost.style.left = `${lastX + 12}px`;
            ghost.style.top = `${lastY - 20}px`;
            document.body.appendChild(ghost);
        };

        if (isTouch) {
            holdTimer = setTimeout(armDrag, 260);
        }

        const onMove = (moveEv) => {
            if (moveEv.pointerId !== pointerId) return;
            lastX = moveEv.clientX;
            lastY = moveEv.clientY;
            const dist = Math.hypot(lastX - startX, lastY - startY);
            if (!dragging) {
                if (isTouch) {
                    if (dist > 8) cleanup();
                    return;
                }
                if (dist < 10) return;
                armDrag();
                if (!dragging) return;
            }
            if (!isTouch) moveEv.preventDefault();
            if (ghost) {
                ghost.style.left = `${lastX + 12}px`;
                ghost.style.top = `${lastY - 20}px`;
            }
            if (canFavGroupDrag) {
                const hit = document.elementFromPoint?.(lastX, lastY)?.closest?.('[data-fav-group-pill]') || null;
                if (hit) {
                    const gid = hit.getAttribute('data-fav-group-id') || FAVORITE_GROUP_ALL;
                    if (favDropGroupId !== gid) {
                        root.querySelectorAll('[data-fav-group-pill].is-fav-drop-target').forEach((el) => el.classList.remove('is-fav-drop-target'));
                        hit.classList.add('is-fav-drop-target');
                        favDropGroupId = gid;
                    }
                } else if (favDropGroupId) {
                    root.querySelectorAll('[data-fav-group-pill].is-fav-drop-target').forEach((el) => el.classList.remove('is-fav-drop-target'));
                    favDropGroupId = null;
                }
                return;
            }
            const drop = computeDropInTarget(lastX, lastY);
            if (!drop) {
                clearDropVisuals();
                return;
            }
            if (drop.paneEl === targetPane && sourcePane) sourcePane.classList.remove('is-drop-target');
            if (drop.paneEl === sourcePane && targetPane) targetPane.classList.remove('is-drop-target');
            drop.paneEl?.classList.add('is-drop-target');
            if (dropMarker && dropMarker.parentElement !== drop.listEl) {
                dropMarker.remove();
                dropMarker = null;
            }
            if (!dropMarker && drop.listEl) {
                dropMarker = document.createElement('div');
                dropMarker.className = 'wbo-stitch-drop-marker';
                drop.listEl.appendChild(dropMarker);
            }
            if (dropMarker) {
                dropMarker.style.top = `${drop.markerTop}px`;
            }
            currentDrop = { mode: drop.mode, insertBeforeUid: drop.insertBeforeUid, dropGroupId: drop.dropGroupId || '' };
        };

        const onUp = (upEv) => {
            if (upEv.pointerId !== pointerId) return;
            const wasDragging = dragging;
            const drop = wasDragging ? currentDrop : null;
            const favTarget = wasDragging ? favDropGroupId : null;
            const favUid = anchorUid;
            cleanup();
            if (wasDragging) swallowNextClick();
            if (wasDragging && favTarget !== null) {
                if (favTarget !== FAVORITE_GROUP_ALL) moveFavoriteById(sourceSide, favUid, favTarget);
                return;
            }
            if (drop) {
                if (drop.mode === 'reorder-self') {
                    void performPresetEntryReorder(sourceSide, anchorUid, drop.insertBeforeUid, drop.dropGroupId);
                } else {
                    const dir = sourceSide === 'left' ? 'left-to-right' : 'right-to-left';
                    performStitch(dir, dragUids, { insertBeforeUid: drop.insertBeforeUid, dropGroupId: drop.dropGroupId || '' });
                }
            }
        };

        const onCancel = (cancelEv) => {
            if (cancelEv.pointerId !== pointerId) return;
            cleanup();
        };

        const onKeyDown = (keyEv) => {
            if (keyEv.key === 'Escape') cleanup();
        };

        window.addEventListener('pointermove', onMove, { capture: true, passive: false });
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
        window.addEventListener('keydown', onKeyDown, true);
    }

    async function performPresetEntryReorder(side, sourceUid, targetUid, targetGroupId) {
        if (state.stitchBusy) return;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        if (!targetName || !sourceUid) return;
        state.stitchBusy = true;
        updateCapsuleState();
        const res = await reorderPresetEntryDirect(targetName, sourceUid, {
            targetUid,
            targetGroupId: targetGroupId || null,
        });
        state.stitchBusy = false;
        if (!res.ok) {
            showToast('error', res.error || '调整预设条目顺序失败');
            updateCapsuleState();
            return;
        }
        if (res.undoRecord) {
            state.undoStack.push(res.undoRecord);
            if (state.undoStack.length > 20) state.undoStack.shift();
        }
        state.modifiedTargets.add(`preset::${targetName}`);
        const scrollSaved = captureScrollPositions();
        const reload = await fetchPresetEntriesForStitch(targetName);
        if (reload.ok) {
            if (state.leftKind === 'preset' && state.leftTarget === targetName) {
                state.leftRawEntries = reload.entries;
                state.leftGroupConfig = reload.groupConfig || null;
            }
            if (state.rightKind === 'preset' && state.rightTarget === targetName) {
                state.rightRawEntries = reload.entries;
                state.rightGroupConfig = reload.groupConfig || null;
            }
            recomputeAlignment();
        }
        showToast('success', '已更新预设条目顺序');
        render({ preserveScroll: false });
        restoreScrollPositions(scrollSaved);
    }

    async function performPresetGroupReorder(side, sourceGroupId, targetGroupId) {
        if (state.stitchBusy || !sourceGroupId || sourceGroupId === targetGroupId) return;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const gcfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
        if (!targetName || !gcfg?.groups?.length) return;
        const ids = gcfg.groups.map((g) => String(g.id));
        const fromIdx = ids.indexOf(String(sourceGroupId));
        if (fromIdx < 0) return;
        ids.splice(fromIdx, 1);
        if (targetGroupId && ids.includes(String(targetGroupId))) {
            ids.splice(ids.indexOf(String(targetGroupId)), 0, String(sourceGroupId));
        } else {
            ids.push(String(sourceGroupId));
        }

        state.stitchBusy = true;
        updateCapsuleState();
        const res = await reorderPresetPromptGroupsDirect(targetName, ids);
        state.stitchBusy = false;
        if (!res.ok) {
            showToast('error', res.error || '调整预设分组顺序失败');
            updateCapsuleState();
            return;
        }
        if (res.undoRecord) {
            state.undoStack.push(res.undoRecord);
            if (state.undoStack.length > 20) state.undoStack.shift();
        }
        state.modifiedTargets.add(`preset::${targetName}`);
        const scrollSaved = captureScrollPositions();
        const reload = await fetchPresetEntriesForStitch(targetName);
        if (reload.ok) {
            if (state.leftKind === 'preset' && state.leftTarget === targetName) {
                state.leftRawEntries = reload.entries;
                state.leftGroupConfig = reload.groupConfig || null;
            }
            if (state.rightKind === 'preset' && state.rightTarget === targetName) {
                state.rightRawEntries = reload.entries;
                state.rightGroupConfig = reload.groupConfig || null;
            }
            recomputeAlignment();
        }
        showToast('success', '已更新预设分组顺序');
        render({ preserveScroll: false });
        restoreScrollPositions(scrollSaved);
    }

    function startPresetGroupPointerDrag(ev, side, sourceGroupId, gripEl) {
        if (state.stitchBusy) return;
        const listEl = root.querySelector(`[data-pane-list="${side}"]`);
        if (!listEl) return;
        const pointerId = ev.pointerId;
        const startY = ev.clientY;
        let dragging = false;
        let dropMarker = null;
        let targetGroupId = null;
        ev.preventDefault();
        ev.stopPropagation();

        const cleanup = () => {
            if (dropMarker) {
                dropMarker.remove();
                dropMarker = null;
            }
            root.classList.remove('is-dragging');
            try {
                if (gripEl.hasPointerCapture?.(pointerId)) gripEl.releasePointerCapture(pointerId);
            } catch { /* ignore */ }
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onCancel, true);
        };

        const onMove = (moveEv) => {
            if (moveEv.pointerId !== pointerId) return;
            if (!dragging && Math.abs(moveEv.clientY - startY) < 10) return;
            if (!dragging) {
                dragging = true;
                root.classList.add('is-dragging');
                try { gripEl.setPointerCapture?.(pointerId); } catch { /* ignore */ }
            }
            const listRect = listEl.getBoundingClientRect();
            const secs = [...listEl.querySelectorAll('.wbo-stitch-group-sec[data-group-section-id]')]
                .filter((el) => el.getAttribute('data-group-section-id') !== '__ungrouped__');
            let markerTop = 4;
            targetGroupId = null;
            let matched = false;
            for (const sec of secs) {
                const r = sec.getBoundingClientRect();
                if (moveEv.clientY < r.top + r.height / 2) {
                    targetGroupId = sec.getAttribute('data-group-section-id');
                    markerTop = Math.max(0, r.top - listRect.top + listEl.scrollTop - 2);
                    matched = true;
                    break;
                }
            }
            if (!matched && secs.length > 0) {
                const lastRect = secs[secs.length - 1].getBoundingClientRect();
                markerTop = Math.max(4, lastRect.bottom - listRect.top + listEl.scrollTop + 2);
            }
            if (!dropMarker) {
                dropMarker = document.createElement('div');
                dropMarker.className = 'wbo-stitch-drop-marker';
                listEl.appendChild(dropMarker);
            }
            dropMarker.style.top = `${markerTop}px`;
        };

        const onUp = (upEv) => {
            if (upEv.pointerId !== pointerId) return;
            const didDrag = dragging;
            const dstGid = targetGroupId;
            cleanup();
            if (didDrag) {
                const swallow = (clickEv) => {
                    try { clickEv.preventDefault(); clickEv.stopPropagation(); } catch { /* ignore */ }
                    document.removeEventListener('click', swallow, true);
                };
                document.addEventListener('click', swallow, true);
                setTimeout(() => document.removeEventListener('click', swallow, true), 120);
                if (dstGid !== sourceGroupId) {
                    void performPresetGroupReorder(side, sourceGroupId, dstGid);
                }
            }
        };

        const onCancel = (cancelEv) => {
            if (cancelEv.pointerId !== pointerId) return;
            cleanup();
        };

        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
    }

    // -------------------------------------------------------------------------
    // Mobile draggable split divider (adjust top/bottom ratio 25%..75%)
    // -------------------------------------------------------------------------
    function startSplitDividerDrag(ev, handleEl) {
        const panesWrap = root.querySelector('.wbo-stitch-panes');
        if (!panesWrap) return;
        const rect = panesWrap.getBoundingClientRect();
        if (rect.height <= 40) return;
        const pointerId = ev.pointerId;
        ev.preventDefault();
        try { handleEl.setPointerCapture?.(pointerId); } catch { /* ignore */ }

        const onMove = (moveEv) => {
            if (moveEv.pointerId !== pointerId) return;
            const relY = moveEv.clientY - rect.top;
            const pct = Math.max(25, Math.min(75, Math.round((relY / rect.height) * 100)));
            state.splitRatio = pct;
            panesWrap.style.setProperty('--wbo-split-top', `${pct}%`);
            panesWrap.style.setProperty('--wbo-split-bottom', `${100 - pct}%`);
        };
        const onEnd = (endEv) => {
            if (endEv.pointerId !== pointerId) return;
            try {
                if (handleEl.hasPointerCapture?.(pointerId)) handleEl.releasePointerCapture(pointerId);
            } catch { /* ignore */ }
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onEnd, true);
            window.removeEventListener('pointercancel', onEnd, true);
        };
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onEnd, true);
        window.addEventListener('pointercancel', onEnd, true);
    }

    // -------------------------------------------------------------------------
    // Rendering helpers
    // -------------------------------------------------------------------------
    function renderInlinePanelHtml(side, entry) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        if (kind === 'favorites') {
            return `
                <div class="wbo-stitch-inline-panel" data-inline-panel="${esc(side)}:${esc(entry.uid)}">
                    <div class="wbo-stitch-inline-meta">
                        <span>来源：${entry.sourceKind === 'preset' ? '预设' : '世界书'}${entry.sourceName ? ` · ${esc(entry.sourceName)}` : ''} · ${String(entry.content || '').length} 字</span>
                        <div class="wbo-stitch-inline-tools">
                            <button type="button" class="wbo-stitch-chip-btn" data-open-diff="${esc(side)}" data-uid="${esc(entry.uid)}">对比</button>
                        </div>
                    </div>
                    <pre class="wbo-stitch-inline-pre">${esc(entry.content || '（空正文）')}</pre>
                </div>
            `;
        }

        const isPreset = kind === 'preset';
        const keysStr = Array.isArray(entry.keys) ? entry.keys.join(', ') : '';
        return `
            <div class="wbo-stitch-inline-panel" data-inline-panel="${esc(side)}:${esc(entry.uid)}">
                <div class="wbo-stitch-ie-content-field">
                    <div class="wbo-stitch-ie-content-head">
                        <span class="wbo-stitch-ie-content-label">条目内容</span>
                        <button type="button" class="wbo-stitch-row-diff-btn" data-ie-fullscreen="${esc(side)}" data-uid="${esc(entry.uid)}" title="专注编辑正文">放大</button>
                    </div>
                    <textarea class="wbo-stitch-inline-textarea" data-ie-field="content" placeholder="条目正文..." spellcheck="false">${esc(entry.content || '')}</textarea>
                </div>
                <div class="wbo-stitch-ie-adv" data-ie-adv>
                    <button type="button" class="wbo-stitch-ie-adv-toggle" data-ie-adv-toggle aria-expanded="false">
                        <i class="fa-solid fa-chevron-right wbo-chevron" aria-hidden="true"></i>
                        <span>属性设置（标题 / ${isPreset ? 'Role / 位置' : '关键词 / 触发'} / 顺序 / 深度）</span>
                    </button>
                    <div class="wbo-stitch-ie-adv-body" data-ie-adv-body hidden>
                        <div class="wbo-stitch-ie-grid">
                            <label class="wbo-diffview-field is-grow">
                                <span>标题：</span>
                                <input type="text" class="wbo-input wbo-stitch-filter-input" data-ie-field="title" value="${esc(entry.title || '')}" placeholder="条目标题" spellcheck="false">
                            </label>
                            ${isPreset ? `
                                <label class="wbo-diffview-field">
                                    <span>Role：</span>
                                    <select class="wbo-select wbo-stitch-policy-select" data-ie-field="role" aria-label="Role">
                                        <option value="system"${entry.role === 'system' ? ' selected' : ''}>System</option>
                                        <option value="user"${entry.role === 'user' ? ' selected' : ''}>User</option>
                                        <option value="assistant"${entry.role === 'assistant' ? ' selected' : ''}>Assistant</option>
                                    </select>
                                </label>
                                <label class="wbo-diffview-field">
                                    <span>位置：</span>
                                    <select class="wbo-select wbo-stitch-policy-select" data-ie-field="position" aria-label="注入位置">
                                        <option value="0"${Number(entry.position) !== 1 ? ' selected' : ''}>相对</option>
                                        <option value="1"${Number(entry.position) === 1 ? ' selected' : ''}>@D</option>
                                    </select>
                                </label>
                            ` : `
                                <label class="wbo-diffview-field">
                                    <span>触发：</span>
                                    <select class="wbo-select wbo-stitch-policy-select" data-ie-field="constant" aria-label="触发方式">
                                        <option value="1"${entry.constant ? ' selected' : ''}>常驻</option>
                                        <option value="0"${!entry.constant ? ' selected' : ''}>关键词</option>
                                    </select>
                                </label>
                            `}
                            <label class="wbo-diffview-field is-num">
                                <span>深度：</span>
                                <input type="number" class="wbo-input wbo-stitch-num-input" data-ie-field="depth" value="${entry.depth ?? 4}" aria-label="深度">
                            </label>
                            <label class="wbo-diffview-field is-num">
                                <span>顺序：</span>
                                <input type="number" class="wbo-input wbo-stitch-num-input" data-ie-field="order" value="${entry.order ?? 100}" aria-label="顺序">
                            </label>
                        </div>
                        ${!isPreset ? `
                            <div class="wbo-stitch-ie-row">
                                <label class="wbo-diffview-field is-grow">
                                    <span>关键词：</span>
                                    <input type="text" class="wbo-input wbo-stitch-filter-input" data-ie-field="keys" value="${esc(keysStr)}" placeholder="逗号分隔..." spellcheck="false">
                                </label>
                            </div>
                        ` : ''}
                    </div>
                </div>
                <div class="wbo-stitch-inline-foot">
                    <button type="button" class="wbo-stitch-chip-btn is-danger" data-ie-delete="${esc(side)}" data-uid="${esc(entry.uid)}">删除</button>
                    <button type="button" class="wbo-stitch-chip-btn" data-ie-collapse="${esc(side)}" data-uid="${esc(entry.uid)}">收起</button>
                    <button type="button" class="wbo-stitch-chip-btn" data-open-diff="${esc(side)}" data-uid="${esc(entry.uid)}">全幅对比</button>
                    <button type="button" class="wbo-stitch-chip-btn is-primary" data-ie-save="${esc(side)}" data-uid="${esc(entry.uid)}">保存修改</button>
                </div>
            </div>
        `;
    }

    function renderPaneListHtml(side) {
        const isLeft = side === 'left';
        const kind = isLeft ? state.leftKind : state.rightKind;
        const targetName = isLeft ? state.leftTarget : state.rightTarget;
        const items = isLeft ? state.leftItems : state.rightItems;
        const loading = isLeft ? state.loadingLeft : state.loadingRight;
        const multiMode = isLeft ? state.leftMultiSelect : state.rightMultiSelect;
        const selected = isLeft ? state.leftSelected : state.rightSelected;
        const expanded = isLeft ? state.leftExpanded : state.rightExpanded;
        const query = isLeft ? state.leftQuery : state.rightQuery;
        const onlyEnabled = isLeft ? state.leftOnlyEnabled : state.rightOnlyEnabled;
        const paneStatusFilter = isLeft ? state.leftStatusFilter : state.rightStatusFilter;
        const visible = filterEntriesForPane(items, query, { onlyEnabled, statusFilter: paneStatusFilter });

        if (loading) return '<div class="wbo-empty-state">正在读取条目...</div>';
        if (kind !== 'favorites' && !targetName) {
            return `<div class="wbo-empty-state">请选择${kind === 'preset' ? '预设' : '世界书'}</div>`;
        }
        if (visible.length === 0) {
            if (kind === 'favorites') {
                return `<div class="wbo-empty-state">${query ? '没有匹配的收藏条目' : '暂无收藏条目，点击任意条目旁的 ☆ 即可加入收藏'}</div>`;
            }
            return `<div class="wbo-empty-state">${(paneStatusFilter !== 'all' || onlyEnabled || query) ? '当前筛选下没有条目' : '暂无条目'}</div>`;
        }

        const settings = getSettings();
        const favGroups = Array.isArray(settings.favoriteEntryGroups) ? settings.favoriteEntryGroups : [];
        // Disable `仅本侧` / diff color bars whenever either side is 收藏库 (favorites is a curated collection, not a full comparison book)
        const bothComparableBooks = Boolean(
            state.leftTarget && state.rightTarget
            && state.leftKind !== 'favorites'
            && state.rightKind !== 'favorites',
        );

        const renderEntryRowHtml = (entry) => {
            const uidKey = String(entry.uid);
            const checked = multiMode && selected.has(uidKey);
            const isExpanded = expanded.has(uidKey);
            const isDisabled = entry.disabled !== undefined
                ? Boolean(entry.disabled)
                : (entry.disable !== undefined ? Boolean(entry.disable) : false);
            const enabled = !isDisabled;
            // Only highlight `有改动` (amber stripe) in the mixed 「全部」 view when comparing two books/presets;
            // single-status views (仅本侧 / 有改动) and 仅本侧 / 完全相同 stay visually neutral to reduce noise.
            const showModifiedStripe = bothComparableBooks
                && paneStatusFilter === 'all'
                && entry.stitchStatus === 'modified';
            const statusClass = showModifiedStripe ? ' is-status-modified' : '';
            const isFavPane = kind === 'favorites';
            const starred = isFavPane || isEntryFavorited(settings, kind, targetName, entry.uid);
            const sourceKindLabel = entry.sourceKind === 'preset' ? '预设' : '世界书';
            // 来源标签本身就是「跳转原书」：点击载入原书并定位原条目（末尾 ↗ 提示可跳转）
            const sourceTagHtml = isFavPane
                ? (entry.sourceName
                    ? `<button type="button" class="wbo-stitch-src-link" data-fav-jump="${esc(side)}" data-uid="${esc(entry.uid)}" title="载入原书并定位到此条目">
                            <span class="wbo-stitch-src-link-text">${sourceKindLabel} · ${esc(entry.sourceName)}</span>
                            <span class="wbo-stitch-src-link-arrow" aria-hidden="true">${wboIcon('arrow-up-right', 12)}</span>
                       </button>`
                    : `<span class="wbo-stitch-src-link is-static"><span class="wbo-stitch-src-link-text">${sourceKindLabel}</span></span>`)
                : '';
            const favGroupTagHtml = isFavPane
                ? (() => {
                    const grp = favGroups.find((g) => g.id === entry.groupId);
                    const label = grp ? grp.name : '未分组';
                    return `<button type="button" class="wbo-stitch-fav-group-tag" data-fav-group-edit="${esc(side)}" data-fav-id="${esc(entry.uid)}" title="点击调整收藏分组">· ${esc(label)} <span class="wbo-stitch-fav-group-tag-chev" aria-hidden="true">${wboIcon('chevron-down', 12)}</span></button>`;
                })()
                : '';

            return `
                <div class="wbo-stitch-entry-wrap${isExpanded ? ' is-expanded' : ''}" data-entry-wrap="${side}" data-entry-uid="${esc(entry.uid)}">
                    <div class="wbo-stitch-entry-row ${enabled ? 'is-on' : 'is-off'}${checked ? ' is-checked' : ''}${statusClass}${isFavPane ? ' is-fav-row' : ''}" data-stitch-row="${side}" data-entry-uid="${esc(entry.uid)}">
                        <div class="wbo-stitch-entry-top">
                            ${multiMode ? `
                                <label class="wbo-stitch-row-check" title="勾选以批量拖动复制">
                                    <input type="checkbox" class="wbo-stitch-checkbox" data-entry-check="${side}" value="${esc(entry.uid)}" ${checked ? 'checked' : ''}>
                                </label>
                            ` : ''}
                            <button type="button" class="wbo-stitch-entry-main" data-toggle-expand="${side}" data-uid="${esc(entry.uid)}">
                                <span class="wbo-stitch-entry-name" title="${esc(entry.title)}">${esc(entry.title)}</span>
                            </button>
                            ${!isFavPane ? `
                                <div class="wbo-stitch-entry-controls">
                                    <button type="button" class="wbo-stitch-star-btn${starred ? ' is-starred' : ''}" data-entry-star="${esc(side)}" data-uid="${esc(entry.uid)}" aria-pressed="${starred ? 'true' : 'false'}" title="${starred ? '取消收藏' : '收藏此条目'}">${wboIcon('star', 14, { filled: starred })}</button>
                                    <button type="button" class="wbo-stitch-row-diff-btn" data-open-diff="${esc(side)}" data-uid="${esc(entry.uid)}">对比</button>
                                    <button type="button" class="wbo-stitch-switch" role="switch" aria-checked="${enabled ? 'true' : 'false'}" data-entry-switch="${side}" data-uid="${esc(entry.uid)}" title="${enabled ? '点击关闭此条目' : '点击开启此条目'}"></button>
                                </div>
                            ` : ''}
                        </div>
                        ${isFavPane ? `
                            <div class="wbo-stitch-entry-bottom">
                                <div class="wbo-stitch-entry-meta-left">${sourceTagHtml}${favGroupTagHtml}</div>
                                <div class="wbo-stitch-entry-controls">
                                    <button type="button" class="wbo-stitch-star-btn is-starred" data-entry-star="${esc(side)}" data-uid="${esc(entry.uid)}" aria-pressed="true" title="移出收藏库（4 秒内可撤销）">${wboIcon('star', 14, { filled: true })}</button>
                                    <button type="button" class="wbo-stitch-row-diff-btn" data-open-diff="${esc(side)}" data-uid="${esc(entry.uid)}">对比</button>
                                </div>
                            </div>
                        ` : ''}
                    </div>
                    ${isExpanded ? renderInlinePanelHtml(side, entry) : ''}
                </div>
            `;
        };

        const groupCfg = isLeft ? state.leftGroupConfig : state.rightGroupConfig;
        const collapsedSet = isLeft ? state.leftCollapsedGroups : state.rightCollapsedGroups;
        const sections = kind !== 'favorites'
            ? buildGroupedSectionsForEntries(visible, groupCfg, { hideEmpty: Boolean(query || paneStatusFilter !== 'all' || onlyEnabled) })
            : null;

        if (!sections) {
            return visible.map(renderEntryRowHtml).join('');
        }

        return sections.map((sec) => {
            const isCollapsed = collapsedSet.has(sec.id);
            const isGroupOff = sec.enabled === false;
            const showPresetSwitch = kind === 'preset' && sec.id !== '__ungrouped__';
            const enabledInSec = sec.entries.filter((e) => !(e.disabled === true || e.disable === true)).length;
            const countLabel = kind === 'preset'
                ? `${enabledInSec}/${sec.entries.length}`
                : String(sec.entries.length);
            return `
                <div class="wbo-stitch-group-sec${isCollapsed ? ' is-collapsed' : ''}${isGroupOff ? ' is-group-off' : ''}" data-group-section-id="${esc(sec.id)}">
                    <div class="wbo-stitch-group-head-bar">
                        <button type="button" class="wbo-stitch-group-head" data-group-toggle="${side}" data-group-id="${esc(sec.id)}"${showPresetSwitch ? ` data-preset-group-drag="${side}"` : ''} aria-expanded="${isCollapsed ? 'false' : 'true'}"${showPresetSwitch ? ' title="点击折叠/展开，按住上下拖动可调整分组顺序"' : ''}>
                            <span class="wbo-stitch-group-chev" aria-hidden="true"><i class="fa-solid ${isCollapsed ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron"></i></span>
                            <span class="wbo-stitch-group-name">${esc(sec.name)}</span>
                            <span class="wbo-stitch-group-cnt">${countLabel}</span>
                        </button>
                        ${showPresetSwitch ? `<button type="button" class="wbo-stitch-switch wbo-stitch-group-switch" role="switch" aria-checked="${isGroupOff ? 'false' : 'true'}" data-preset-group-switch="${side}" data-group-id="${esc(sec.id)}" title="${isGroupOff ? '点击开启此分组' : '点击关闭此分组'}"></button>` : ''}
                    </div>
                    ${isCollapsed ? '' : `<div class="wbo-stitch-group-body">${sec.entries.map(renderEntryRowHtml).join('')}</div>`}
                </div>
            `;
        }).join('');
    }

    function renderCreateEntryFormHtml(side) {
        if (state.createEntrySide !== side) return '';
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        return `
            <div class="wbo-stitch-create-form" data-create-entry-form="${side}">
                <div class="wbo-stitch-create-row">
                    <input type="text" class="wbo-input wbo-stitch-filter-input" data-new-entry-title placeholder="条目标题..." autocomplete="off" spellcheck="false">
                    ${kind === 'preset' ? `
                        <select class="wbo-select wbo-stitch-policy-select" data-new-entry-role>
                            <option value="system">System</option>
                            <option value="user">User</option>
                            <option value="assistant">Assistant</option>
                        </select>
                    ` : `
                        <select class="wbo-select wbo-stitch-policy-select" data-new-entry-trigger>
                            <option value="constant">常驻</option>
                            <option value="selective">关键词</option>
                        </select>
                    `}
                </div>
                ${kind === 'worldbook' ? `
                    <input type="text" class="wbo-input wbo-stitch-filter-input" data-new-entry-keys placeholder="关键词（逗号分隔，仅关键词触发时生效）" autocomplete="off" spellcheck="false">
                ` : ''}
                <textarea class="wbo-stitch-inline-textarea" data-new-entry-content placeholder="输入条目正文..." spellcheck="false"></textarea>
                <div class="wbo-stitch-inline-foot">
                    <button type="button" class="wbo-stitch-chip-btn" data-create-entry-cancel>取消</button>
                    <button type="button" class="wbo-stitch-chip-btn is-primary" data-create-entry-submit="${side}">创建条目</button>
                </div>
            </div>
        `;
    }

    function renderPaneSelectionBarHtml(side) {
        const multiMode = side === 'left' ? state.leftMultiSelect : state.rightMultiSelect;
        const selected = side === 'left' ? state.leftSelected : state.rightSelected;
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        if (!multiMode) return '';
        return `
            <div class="wbo-stitch-sel-bar" data-pane-sel-bar="${side}">
                <span>已选 <strong>${selected.size}</strong> 条${selected.size > 0 ? ' · 拖任意一条到另一栏整批复制' : ' · 请勾选条目'}</span>
                <div class="wbo-stitch-sel-links">
                    ${selected.size > 0 ? `<button type="button" class="wbo-stitch-chip-btn is-danger" data-batch-delete="${side}">${kind === 'favorites' ? '移出所选' : '批量删除'} (${selected.size})</button>` : ''}
                    ${kind !== 'favorites' ? `<button type="button" class="wbo-stitch-chip-btn" data-select-only="${side}">选独有</button>` : ''}
                    <button type="button" class="wbo-stitch-chip-btn" data-select-clear="${side}">清空</button>
                </div>
            </div>
        `;
    }

    function renderPaneHtml(side, worldList) {
        const isLeft = side === 'left';
        const loadedKind = isLeft ? state.leftKind : state.rightKind;
        const browseKind = isLeft ? state.leftBrowseKind : state.rightBrowseKind;
        const targetName = isLeft ? state.leftTarget : state.rightTarget;
        const items = isLeft ? state.leftItems : state.rightItems;
        const multiMode = isLeft ? state.leftMultiSelect : state.rightMultiSelect;
        const query = isLeft ? state.leftQuery : state.rightQuery;
        const isShowingSameKind = browseKind === loadedKind;
        const isCustomFavGroup = browseKind === 'favorites'
            && isShowingSameKind
            && Boolean(targetName)
            && targetName !== FAVORITE_GROUP_ALL
            && targetName !== FAVORITE_GROUP_UNGROUPED;

        let selectorHtml = '';
        if (browseKind === 'favorites') {
            // 收藏库的分组切换完全交给第 3 行的分组胶囊，第 1 行不再重复放一个「未分组」下拉框，
            // 只保留一个等高占位，保证左右两栏头部高度对称。
            selectorHtml = '';
        } else if (browseKind === 'preset') {
            const selectedVal = isShowingSameKind ? targetName : '';
            const pickerOpen = state.presetPickerSide === side;
            selectorHtml = `
                <div class="wbo-stitch-preset-picker" data-preset-picker="${side}">
                    <button type="button" class="wbo-stitch-preset-trigger${pickerOpen ? ' is-open' : ''}" data-preset-picker-trigger="${side}" aria-expanded="${pickerOpen ? 'true' : 'false'}" title="${esc(selectedVal || '选择预设')}">
                        <span class="wbo-stitch-preset-trigger-text">${esc(selectedVal || '选择预设')}</span>
                        <i class="fa-solid ${pickerOpen ? 'fa-chevron-up' : 'fa-chevron-down'}" aria-hidden="true"></i>
                    </button>
                </div>
            `;
        } else {
            const selectedVal = isShowingSameKind ? targetName : '';
            selectorHtml = `
                <select class="wbo-select wbo-stitch-book-select" data-target-select="${side}" data-target-kind="worldbook" aria-label="选择世界书" title="${esc(selectedVal || '选择世界书')}">
                    <option value="">选择世界书</option>
                    ${worldList.map((n) => `<option value="${esc(n)}"${n === selectedVal ? ' selected' : ''}>${esc(n)}</option>`).join('')}
                </select>
            `;
        }

        const createMenuOpen = state.createMenuSide === side;
        const createMenuHtml = browseKind === 'favorites'
            ? `
                <div class="wbo-stitch-create-wrap">
                    <button type="button" class="wbo-stitch-chip-btn${createMenuOpen ? ' is-active' : ''}" data-create-menu-toggle="${side}">+ 分组 ${wboIcon('chevron-down', 12)}</button>
                </div>
            `
            : `
                <div class="wbo-stitch-create-wrap">
                    <button type="button" class="wbo-stitch-chip-btn${createMenuOpen ? ' is-active' : ''}" data-create-menu-toggle="${side}">+ 新建 ${wboIcon('chevron-down', 12)}</button>
                </div>
            `;

        const groupCfg = isLeft ? state.leftGroupConfig : state.rightGroupConfig;
        const collapsedSet = isLeft ? state.leftCollapsedGroups : state.rightCollapsedGroups;
        const hasGroups = loadedKind !== 'favorites' && Boolean(groupCfg && Array.isArray(groupCfg.groups) && groupCfg.groups.length > 0);
        const allGroupIds = hasGroups ? [...groupCfg.groups.map((g) => g.id), '__ungrouped__'] : [];
        const allGroupsCollapsed = hasGroups && allGroupIds.length > 0 && groupCfg.groups.every((g) => collapsedSet.has(g.id));

        const selected = isLeft ? state.leftSelected : state.rightSelected;
        const multiBtnLabel = multiMode
            ? (selected.size > 0 ? `已选 ${selected.size} 条` : '退出多选')
            : '多选';
        const canRestoreInitial = Boolean(
            (loadedKind === 'worldbook' || loadedKind === 'preset')
            && targetName
            && state.modifiedTargets.has(`${loadedKind}::${targetName}`)
            && state.initialSnapshots.has(`${loadedKind}::${targetName}`),
        );

        return `
            <section class="wbo-stitch-pane" data-stitch-pane="${side}">
                <div class="wbo-stitch-pane-head" data-wbo-drag-handle>
                    <div class="wbo-stitch-head-row1">
                        <div class="wbo-stitch-kind-seg" role="group" aria-label="数据类型">
                            <button type="button" class="wbo-stitch-seg-btn${browseKind === 'worldbook' ? ' is-active' : ''}" data-kind-switch="${side}" data-kind="worldbook">世界书</button>
                            <button type="button" class="wbo-stitch-seg-btn${browseKind === 'preset' ? ' is-active' : ''}" data-kind-switch="${side}" data-kind="preset">预设</button>
                            <button type="button" class="wbo-stitch-seg-btn${browseKind === 'favorites' ? ' is-active' : ''}" data-kind-switch="${side}" data-kind="favorites">收藏库</button>
                        </div>
                        <div class="wbo-stitch-book-wrap${selectorHtml ? '' : ' is-empty'}">
                            ${selectorHtml || '<span class="wbo-stitch-book-placeholder" aria-hidden="true"></span>'}
                        </div>
                    </div>
                    <div class="wbo-stitch-head-row3">
                        <div class="wbo-stitch-search-row">
                            <input type="search" class="wbo-input wbo-stitch-filter-input" data-pane-search="${side}" value="${esc(query)}" placeholder="搜索条目..." autocomplete="off" spellcheck="false">
                            <button type="button" class="wbo-stitch-chip-btn${multiMode ? ' is-active' : ''}" data-toggle-multi="${side}">${multiBtnLabel}</button>
                            ${createMenuHtml}
                        </div>
                        <div class="wbo-stitch-list-bar" data-pane-list-bar="${side}">
                            ${renderStatusFilterStripHtml(side, { hasGroups, allGroupsCollapsed })}
                            ${canRestoreInitial ? `
                                <div class="wbo-stitch-list-bar-right">
                                    <button type="button" class="wbo-stitch-chip-btn" data-restore-initial="${side}" title="放弃本次会话改动并恢复到最初载入状态">恢复到最初</button>
                                </div>
                            ` : ''}
                        </div>
                    </div>
                </div>
                ${renderCreateEntryFormHtml(side)}
                <div class="wbo-stitch-list-tray">
                    <div class="wbo-stitch-list" data-pane-list="${side}">
                        ${renderPaneListHtml(side)}
                    </div>
                </div>
                <div class="wbo-stitch-sel-slot" data-pane-sel-slot="${side}">
                    ${renderPaneSelectionBarHtml(side)}
                </div>
            </section>
        `;
    }

    function renderFavPickerPopoverHtml() {
        if (!state.favPicker) return '';
        const settings = getSettings();
        const favGroups = Array.isArray(settings.favoriteEntryGroups) ? settings.favoriteEntryGroups : [];
        const curGroupId = state.favPicker.groupId || '';
        const isRemovable = Boolean(state.favPicker.removable);
        // 三段 Flex：固定头 / 独立限高滚动分组区 / 固定底（新建 + 移出收藏库）
        return `
            <div class="wbo-stitch-fav-picker" data-stitch-fav-picker role="dialog" aria-label="选择收藏分组">
                <span class="wbo-stitch-sheet-handle" aria-hidden="true"></span>
                <div class="wbo-stitch-fav-picker-head">
                    <span class="wbo-stitch-fav-picker-title" title="${esc(state.favPicker.entryTitle)}">${isRemovable ? '调整' : '已收藏'}「${esc(state.favPicker.entryTitle)}」分组</span>
                    <button type="button" class="wbo-stitch-chip-btn" data-fav-picker-done>完成</button>
                </div>
                <div class="wbo-stitch-fav-picker-groups" data-fav-picker-groups>
                    <button type="button" class="wbo-stitch-status-pill${!curGroupId ? ' is-active' : ''}" data-fav-picker-group="">暂不分组（未分组）</button>
                    ${favGroups.map((g) => `<button type="button" class="wbo-stitch-status-pill${curGroupId === g.id ? ' is-active' : ''}" data-fav-picker-group="${esc(g.id)}">${esc(g.name)}</button>`).join('')}
                </div>
                <div class="wbo-stitch-fav-picker-foot">
                    <div class="wbo-stitch-fav-picker-new">
                        <input type="text" class="wbo-input wbo-stitch-filter-input" data-fav-picker-new-input placeholder="输入新收藏分组名称..." autocomplete="off" spellcheck="false">
                        <button type="button" class="wbo-stitch-chip-btn is-primary" data-fav-picker-new-submit>新建并加入</button>
                    </div>
                    ${isRemovable ? `
                        <div class="wbo-stitch-fav-picker-actions">
                            <button type="button" class="wbo-stitch-chip-btn is-danger" data-fav-picker-remove>移出收藏库</button>
                        </div>
                    ` : ''}
                </div>
            </div>
        `;
    }

    /** Desktop: anchor the picker beside the clicked ★ with viewport flip; mobile: bottom sheet (CSS). */
    function positionFavPicker() {
        const el = root.querySelector('[data-stitch-fav-picker]');
        if (!el || !state.favPicker) return;
        const vw = globalThis.innerWidth || document.documentElement?.clientWidth || 1024;
        if (vw <= 767) return; // bottom-sheet layout is pure CSS
        const anchor = state.favPicker.anchor;
        const rect = el.getBoundingClientRect();
        const w = Math.min(rect.width || 300, vw - 16);
        const h = rect.height || 220;
        const vh = globalThis.innerHeight || document.documentElement?.clientHeight || 768;
        let left = anchor ? anchor.right - w : (vw - w) / 2;
        let top = anchor ? anchor.bottom + 6 : 80;
        if (top + h > vh - 10) top = anchor ? Math.max(10, anchor.top - h - 6) : Math.max(10, vh - h - 10);
        left = Math.max(8, Math.min(left, vw - w - 8));
        top = Math.max(8, Math.min(top, vh - h - 8));
        el.style.left = `${Math.round(left)}px`;
        el.style.top = `${Math.round(top)}px`;
        el.style.width = `${Math.round(w)}px`;
    }

    function renderStatusFilterStripHtml(side, { hasGroups = false, allGroupsCollapsed = false } = {}) {
        const loadedKind = side === 'left' ? state.leftKind : state.rightKind;
        if (loadedKind === 'favorites') {
            const curTarget = (side === 'left' ? state.leftTarget : state.rightTarget) || FAVORITE_GROUP_ALL;
            const settings = getSettings();
            const favGroups = Array.isArray(settings.favoriteEntryGroups) ? settings.favoriteEntryGroups : [];
            const allFavs = Array.isArray(settings.favoriteEntries) ? settings.favoriteEntries : [];
            const countByGid = (gid) => allFavs.filter((f) => String(f.groupId || '') === String(gid || '')).length;
            const favPill = (gid, label, count, active) => `<button type="button" class="wbo-stitch-status-pill is-fav-pill${active ? ' is-active' : ''}" data-fav-group-pill="${side}" data-fav-group-id="${gid}" aria-selected="${active ? 'true' : 'false'}"><span class="wbo-stitch-pill-name">${label}</span><span class="wbo-stitch-pill-count">${count}</span></button>`;
            const expanded = side === 'left' ? state.leftFavStripExpanded : state.rightFavStripExpanded;
            return `
                <div class="wbo-stitch-fav-groups-wrap${expanded ? ' is-expanded' : ''}" data-fav-groups-wrap="${side}">
                    <div class="wbo-stitch-status-strip is-fav-groups" data-fav-group-strip="${side}" role="tablist" aria-label="收藏分组切换">
                        ${favPill(FAVORITE_GROUP_ALL, '全部收藏', allFavs.length, curTarget === FAVORITE_GROUP_ALL)}
                        ${favGroups.map((g) => favPill(esc(g.id), esc(g.name), countByGid(g.id), curTarget === g.id)).join('')}
                        ${favPill(FAVORITE_GROUP_UNGROUPED, '未分组', countByGid(''), curTarget === FAVORITE_GROUP_UNGROUPED)}
                    </div>
                    <button type="button" class="wbo-stitch-fav-groups-expand" data-fav-strip-expand="${side}" aria-expanded="${expanded ? 'true' : 'false'}" title="${expanded ? '收起为单行' : '展开全部分组'}" hidden>${wboIcon(expanded ? 'chevron-up' : 'chevron-down', 12)}</button>
                </div>
            `;
        }
        const s = state.summary;
        const onlyCnt = side === 'left' ? (s.onlyLeft || 0) : (s.onlyRight || 0);
        const onlyEnabled = side === 'left' ? state.leftOnlyEnabled : state.rightOnlyEnabled;
        const cur = side === 'left' ? state.leftStatusFilter : state.rightStatusFilter;
        return `
            <div class="wbo-stitch-status-strip" data-status-strip="${side}" role="tablist" aria-label="条目状态筛选">
                <button type="button" class="wbo-stitch-status-pill${cur === 'all' ? ' is-active' : ''}" data-status-pill="all" data-status-side="${side}" aria-selected="${cur === 'all' ? 'true' : 'false'}">全部</button>
                <button type="button" class="wbo-stitch-status-pill${cur === 'only' ? ' is-active' : ''}" data-status-pill="only" data-status-side="${side}" aria-selected="${cur === 'only' ? 'true' : 'false'}">仅本侧 ${onlyCnt}</button>
                <button type="button" class="wbo-stitch-status-pill${cur === 'modified' ? ' is-active' : ''}" data-status-pill="modified" data-status-side="${side}" aria-selected="${cur === 'modified' ? 'true' : 'false'}"><span class="wbo-stitch-legend-dot is-modified" aria-hidden="true"></span>有改动 ${s.modified || 0}</button>
                <button type="button" class="wbo-stitch-status-pill${cur === 'same' ? ' is-active' : ''}" data-status-pill="same" data-status-side="${side}" aria-selected="${cur === 'same' ? 'true' : 'false'}">相同 ${s.same || 0}</button>
                <span class="wbo-stitch-strip-sep" aria-hidden="true"></span>
                <button type="button" class="wbo-stitch-status-pill is-only-enabled${onlyEnabled ? ' is-active' : ''}" data-only-enabled="${side}" aria-pressed="${onlyEnabled ? 'true' : 'false'}" title="${onlyEnabled ? '点击恢复显示全部条目' : '仅显示当前已启用的条目'}"><span class="wbo-stitch-only-box" aria-hidden="true"></span><span class="wbo-stitch-only-label">${onlyEnabled ? '查看全部' : '只看已开'}</span></button>
                ${hasGroups ? `<button type="button" class="wbo-stitch-status-pill" data-toggle-all-groups="${side}">${allGroupsCollapsed ? '全部展开' : '全部折叠'}</button>` : ''}
            </div>
        `;
    }

    function renderFloatingUndoHtml() {
        const undoCnt = state.undoStack.length;
        return `
            <button type="button" class="wbo-stitch-undo-float-btn" data-capsule-undo title="${undoCnt > 0 ? `撤回上次操作（可撤回 ${undoCnt} 次）` : '撤回'}"${undoCnt === 0 ? ' hidden' : ''}${state.stitchBusy ? ' disabled' : ''}>${undoCnt > 0 ? `撤回 (${undoCnt})` : '撤回'}</button>
        `;
    }

    function renderFavUndoToastHtml() {
        if (!state.favUndo) return '';
        return `
            <div class="wbo-stitch-fav-undo" role="status" aria-live="polite">
                <span class="wbo-stitch-fav-undo-text">${esc(state.favUndo.message || '已移出收藏库')}</span>
                <button type="button" class="wbo-stitch-fav-undo-btn" data-fav-undo>撤销</button>
            </div>
        `;
    }

    function updatePaneSelectionSlot(side) {
        const slot = root.querySelector(`[data-pane-sel-slot="${side}"]`);
        if (slot) {
            slot.innerHTML = renderPaneSelectionBarHtml(side);
            bindPaneSelectionBarEvents(slot);
        }
        const multiBtn = root.querySelector(`[data-toggle-multi="${side}"]`);
        if (multiBtn) {
            const multiMode = side === 'left' ? state.leftMultiSelect : state.rightMultiSelect;
            const selected = side === 'left' ? state.leftSelected : state.rightSelected;
            multiBtn.textContent = multiMode
                ? (selected.size > 0 ? `已选 ${selected.size} 条` : '退出多选')
                : '多选';
            multiBtn.classList.toggle('is-active', multiMode);
        }
    }

    function bindPaneSelectionBarEvents(container) {
        container.querySelectorAll('[data-batch-delete]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-batch-delete');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                if (sel.size === 0) return;
                void handleDeleteEntries(side, [...sel]);
            });
        });
        container.querySelectorAll('[data-select-only]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-select-only');
                const items = side === 'left' ? state.leftItems : state.rightItems;
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                sel.clear();
                for (const item of items) {
                    if (item.stitchStatus === 'only') sel.add(item.uid);
                }
                const listEl = root.querySelector(`[data-pane-list="${side}"]`);
                if (listEl) {
                    listEl.querySelectorAll('[data-entry-check]').forEach((cb) => {
                        const on = sel.has(cb.value);
                        cb.checked = on;
                        cb.closest('.wbo-stitch-entry-row')?.classList.toggle('is-checked', on);
                    });
                }
                updatePaneSelectionSlot(side);
            });
        });
        container.querySelectorAll('[data-select-clear]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-select-clear');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                sel.clear();
                const listEl = root.querySelector(`[data-pane-list="${side}"]`);
                if (listEl) {
                    listEl.querySelectorAll('[data-entry-check]').forEach((cb) => {
                        cb.checked = false;
                        cb.closest('.wbo-stitch-entry-row')?.classList.remove('is-checked');
                    });
                }
                updatePaneSelectionSlot(side);
            });
        });
    }

    function bindPaneListRowEvents(container) {
        // Checkbox toggle in-place -> ZERO scroll jump
        container.querySelectorAll('[data-entry-check]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const side = cb.getAttribute('data-entry-check');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                if (cb.checked) sel.add(cb.value);
                else sel.delete(cb.value);
                cb.closest('.wbo-stitch-entry-row')?.classList.toggle('is-checked', cb.checked);
                updatePaneSelectionSlot(side);
            });
        });

        // Star toggle in-place -> ZERO scroll jump
        container.querySelectorAll('[data-entry-star]').forEach((starBtn) => {
            starBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                handleToggleEntryStar(starBtn.getAttribute('data-entry-star'), starBtn.getAttribute('data-uid'), starBtn);
            });
        });

        // Switch toggle in-place -> ZERO scroll jump
        container.querySelectorAll('[data-entry-switch]').forEach((sw) => {
            sw.addEventListener('click', (ev) => {
                ev.stopPropagation();
                toggleEntryEnabledInPlace(sw.getAttribute('data-entry-switch'), sw.getAttribute('data-uid'), sw);
            });
        });

        // Entry Compare button -> opens independent full-width Diff modal
        container.querySelectorAll('[data-open-diff]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                openEntryInFullDiff(btn.getAttribute('data-open-diff'), btn.getAttribute('data-uid'));
            });
        });

        // Favorite jump-to-source button -> loads source book/preset in current pane & scrolls to entry
        container.querySelectorAll('[data-fav-jump]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                void handleJumpToFavoriteSource(btn.getAttribute('data-fav-jump'), btn.getAttribute('data-uid'));
            });
        });

        // Handle-less direct row drag
        container.querySelectorAll('[data-stitch-row]').forEach((row) => {
            row.addEventListener('pointerdown', (ev) => {
                if (ev.button !== 0 && ev.pointerType === 'mouse') return;
                if (ev.target?.closest?.('.wbo-stitch-row-check, .wbo-stitch-switch, .wbo-stitch-row-diff-btn, .wbo-stitch-star-btn, .wbo-stitch-fav-move-select, input, textarea, select')) return;
                startRowPointerDrag(ev, row, row.getAttribute('data-stitch-row'), row.getAttribute('data-entry-uid'));
            });
        });

        // Preset group drag-to-reorder handle
        container.querySelectorAll('[data-preset-group-drag]').forEach((grip) => {
            grip.addEventListener('pointerdown', (ev) => {
                if (ev.button !== 0 && ev.pointerType === 'mouse') return;
                startPresetGroupPointerDrag(
                    ev,
                    grip.getAttribute('data-preset-group-drag'),
                    grip.getAttribute('data-group-id'),
                    grip,
                );
            });
        });

        // Collapsible entry/preset group headers -> ZERO scroll jump
        container.querySelectorAll('[data-group-toggle]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-group-toggle');
                const gid = btn.getAttribute('data-group-id');
                const collapsed = side === 'left' ? state.leftCollapsedGroups : state.rightCollapsedGroups;
                if (collapsed.has(gid)) collapsed.delete(gid);
                else collapsed.add(gid);
                const listEl = root.querySelector(`[data-pane-list="${side}"]`);
                const savedTop = listEl ? listEl.scrollTop : 0;
                if (listEl) {
                    listEl.innerHTML = renderPaneListHtml(side);
                    bindPaneListRowEvents(listEl);
                    listEl.scrollTop = savedTop;
                }
                const toggleAllBtn = root.querySelector(`[data-toggle-all-groups="${side}"]`);
                const gcfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
                if (toggleAllBtn && gcfg?.groups?.length) {
                    const allOff = gcfg.groups.every((g) => collapsed.has(g.id));
                    toggleAllBtn.textContent = allOff ? '全部展开' : '全部折叠';
                }
            });
        });

        // Preset group real slide toggle switch -> sync native preset file & member rows in place
        container.querySelectorAll('[data-preset-group-switch]').forEach((sw) => {
            sw.addEventListener('click', async (ev) => {
                ev.stopPropagation();
                const side = sw.getAttribute('data-preset-group-switch');
                const gid = sw.getAttribute('data-group-id');
                const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
                const gcfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
                if (!targetName || !gid || !gcfg) return;
                const grp = gcfg.groups.find((g) => g.id === gid);
                if (!grp) return;
                const nextEnabled = grp.enabled === false;
                sw.disabled = true;
                const res = await togglePresetPromptGroupEnabledDirect(targetName, gid, nextEnabled);
                sw.disabled = false;
                if (!res.ok) {
                    showToast('error', res.error || '切换预设分组开关失败');
                    return;
                }
                grp.enabled = nextEnabled;
                const affected = new Set((res.affectedUids || []).map((u) => String(u)));
                const rawList = side === 'left' ? state.leftRawEntries : state.rightRawEntries;
                for (const item of rawList) {
                    if (affected.has(String(item.uid))) {
                        item.disabled = !nextEnabled;
                        item.disable = !nextEnabled;
                    }
                }
                state.modifiedTargets.add(`preset::${targetName}`);
                recomputeAlignment();
                const listEl = root.querySelector(`[data-pane-list="${side}"]`);
                const savedTop = listEl ? listEl.scrollTop : 0;
                if (listEl) {
                    listEl.innerHTML = renderPaneListHtml(side);
                    bindPaneListRowEvents(listEl);
                    listEl.scrollTop = savedTop;
                }
            });
        });

        const openFullscreenBodyEditor = (panel, side, uidKey) => {
            const inlineTa = panel.querySelector('[data-ie-field="content"]');
            const titleVal = String(panel.querySelector('[data-ie-field="title"]')?.value ?? '').trim() || '编辑条目内容';
            const fsOverlay = document.createElement('div');
            fsOverlay.className = 'wbo-stitch-fs-overlay';
            fsOverlay.setAttribute('data-stitch-fs-editor', '1');
            if (modal.classList.contains('wbo-theme-dark')) fsOverlay.classList.add('wbo-theme-dark');
            fsOverlay.innerHTML = `
                <div class="wbo-stitch-fs-shell">
                    <div class="wbo-stitch-fs-topbar">
                        <span class="wbo-stitch-fs-title" title="${esc(titleVal)}">${esc(titleVal)}</span>
                        <div class="wbo-stitch-fs-actions">
                            <button type="button" class="wbo-stitch-chip-btn is-primary" data-fs-save>保存</button>
                            <button type="button" class="wbo-stitch-chip-btn" data-fs-exit>退出全屏</button>
                        </div>
                    </div>
                    <textarea class="wbo-stitch-fs-textarea" data-fs-textarea spellcheck="false">${esc(inlineTa?.value ?? '')}</textarea>
                </div>
            `;
            document.body.appendChild(fsOverlay);
            const fsTa = fsOverlay.querySelector('[data-fs-textarea]');
            const closeFs = () => {
                if (inlineTa && fsTa) inlineTa.value = fsTa.value;
                document.removeEventListener('keydown', onEsc, true);
                fsOverlay.remove();
            };
            const onEsc = (ev) => {
                if (ev.key === 'Escape') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    closeFs();
                }
            };
            document.addEventListener('keydown', onEsc, true);
            fsTa?.addEventListener('input', () => {
                if (inlineTa) inlineTa.value = fsTa.value;
            });
            fsOverlay.querySelector('[data-fs-exit]')?.addEventListener('click', closeFs);
            fsOverlay.querySelector('[data-fs-save]')?.addEventListener('click', async () => {
                if (inlineTa && fsTa) inlineTa.value = fsTa.value;
                await saveInlineEntryFields(side, uidKey, panel);
                closeFs();
            });
        };

        const bindInlinePanelEvents = (panel, wrap, side, uidKey) => {
            if (!panel) return;
            panel.addEventListener('pointerdown', (ev) => ev.stopPropagation());
            panel.querySelectorAll('[data-ie-fullscreen]').forEach((fsBtn) => {
                fsBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    openFullscreenBodyEditor(panel, side, uidKey);
                });
            });
            panel.querySelectorAll('[data-fav-jump]').forEach((jumpBtn) => {
                jumpBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    void handleJumpToFavoriteSource(jumpBtn.getAttribute('data-fav-jump'), jumpBtn.getAttribute('data-uid'));
                });
            });
            panel.querySelectorAll('[data-open-diff]').forEach((diffBtn) => {
                diffBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    openEntryInFullDiff(diffBtn.getAttribute('data-open-diff'), diffBtn.getAttribute('data-uid'));
                });
            });
            panel.querySelectorAll('[data-ie-delete]').forEach((delBtn) => {
                delBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    void handleDeleteEntries(delBtn.getAttribute('data-ie-delete'), [delBtn.getAttribute('data-uid')]);
                });
            });
            panel.querySelectorAll('[data-ie-save]').forEach((saveBtn) => {
                saveBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    saveInlineEntryFields(saveBtn.getAttribute('data-ie-save'), saveBtn.getAttribute('data-uid'), panel);
                });
            });
            panel.querySelectorAll('[data-ie-collapse]').forEach((colBtn) => {
                colBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const expSet = side === 'left' ? state.leftExpanded : state.rightExpanded;
                    expSet.delete(uidKey);
                    wrap.classList.remove('is-expanded');
                    wrap.querySelectorAll('.wbo-stitch-inline-panel').forEach((p) => p.remove());
                });
            });
            panel.querySelectorAll('[data-ie-adv-toggle]').forEach((advBtn) => {
                advBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const body = panel.querySelector('[data-ie-adv-body]');
                    if (!body) return;
                    const nextOpen = body.hidden;
                    body.hidden = !nextOpen;
                    advBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
                    const chev = advBtn.querySelector('.wbo-chevron');
                    if (chev) {
                        chev.classList.toggle('fa-chevron-down', nextOpen);
                        chev.classList.toggle('fa-chevron-right', !nextOpen);
                    }
                });
            });
        };

        // Bind any inline panels already expanded on re-render
        container.querySelectorAll('.wbo-stitch-inline-panel').forEach((panel) => {
            const wrap = panel.closest('.wbo-stitch-entry-wrap');
            if (!wrap) return;
            const side = wrap.getAttribute('data-entry-wrap');
            const uidKey = String(wrap.getAttribute('data-entry-uid') ?? '');
            bindInlinePanelEvents(panel, wrap, side, uidKey);
        });

        // Inline accordion expand / collapse -> 100% deterministic, ZERO scroll jump
        container.querySelectorAll('[data-toggle-expand]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = btn.getAttribute('data-toggle-expand');
                const uidKey = String(btn.getAttribute('data-uid') ?? '');
                const expSet = side === 'left' ? state.leftExpanded : state.rightExpanded;
                const wrap = btn.closest('.wbo-stitch-entry-wrap');
                const items = side === 'left' ? state.leftItems : state.rightItems;
                const entry = items.find((e) => String(e.uid) === uidKey);
                if (!wrap || !entry) return;

                const isCurrentlyOpen = expSet.has(uidKey)
                    || wrap.classList.contains('is-expanded')
                    || Boolean(wrap.querySelector('.wbo-stitch-inline-panel'));

                if (isCurrentlyOpen) {
                    expSet.delete(uidKey);
                    wrap.classList.remove('is-expanded');
                    wrap.querySelectorAll('.wbo-stitch-inline-panel').forEach((p) => p.remove());
                } else {
                    expSet.add(uidKey);
                    wrap.classList.add('is-expanded');
                    const tmp = document.createElement('div');
                    tmp.innerHTML = renderInlinePanelHtml(side, entry);
                    const panel = tmp.firstElementChild || tmp.querySelector('.wbo-stitch-inline-panel');
                    if (panel) {
                        wrap.appendChild(panel);
                        bindInlinePanelEvents(panel, wrap, side, uidKey);
                    }
                }
            });
        });
    }

    function bindAllEvents() {
        // Close button
        root.querySelector('[data-stitch-close]')?.addEventListener('click', closeModal);

        // Kind switcher (世界书 / 预设)
        root.querySelectorAll('[data-kind-switch]').forEach((btn) => {
            btn.addEventListener('click', () => {
                switchSideKind(btn.getAttribute('data-kind-switch'), btn.getAttribute('data-kind'));
            });
        });

        // Searchable preset picker dropdown
        root.querySelectorAll('[data-preset-picker-trigger]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = btn.getAttribute('data-preset-picker-trigger');
                state.presetPickerSide = state.presetPickerSide === side ? null : side;
                state.presetPickerQuery = '';
                render({ preserveScroll: true });
                if (state.presetPickerSide) void ensurePresetListLoaded();
            });
        });
        const bindPresetPickerOpts = (container) => {
            container.querySelectorAll('[data-preset-picker-opt]').forEach((opt) => {
                opt.addEventListener('click', () => {
                    const side = opt.getAttribute('data-preset-picker-opt');
                    const name = opt.getAttribute('data-preset-name') || '';
                    state.presetPickerSide = null;
                    state.presetPickerQuery = '';
                    if (name) void loadSide(side, name, { explicitKind: 'preset' });
                    else render({ preserveScroll: true });
                });
            });
        };
        bindPresetPickerOpts(root);
        root.querySelectorAll('[data-preset-picker-search]').forEach((inp) => {
            inp.addEventListener('input', () => {
                const side = inp.getAttribute('data-preset-picker-search');
                state.presetPickerQuery = inp.value;
                const listEl = root.querySelector(`[data-preset-picker-list="${side}"]`);
                if (!listEl) return;
                const needle = String(inp.value ?? '').trim().toLowerCase();
                const filtered = needle
                    ? state.presetNames.filter((n) => String(n).toLowerCase().includes(needle))
                    : state.presetNames;
                const curTarget = side === 'left' ? state.leftTarget : state.rightTarget;
                const curKind = side === 'left' ? state.leftKind : state.rightKind;
                const selectedVal = curKind === 'preset' ? curTarget : '';
                listEl.innerHTML = filtered.length === 0
                    ? '<div class="wbo-stitch-preset-empty">未找到匹配预设</div>'
                    : filtered.map((n) => `<button type="button" class="wbo-stitch-preset-opt${n === selectedVal ? ' is-selected' : ''}" data-preset-picker-opt="${side}" data-preset-name="${esc(n)}">${esc(n)}</button>`).join('');
                bindPresetPickerOpts(listEl);
            });
        });

        // Target selector (grouped control for worldbooks, native select for favorites)
        root.querySelectorAll('[data-target-select]').forEach((sel) => {
            const side = sel.getAttribute('data-target-select');
            const kind = sel.getAttribute('data-target-kind');
            sel.addEventListener('change', () => {
                loadSide(side, sel.value);
            });
            if (kind === 'worldbook') {
                try {
                    attachGroupedSelectControl(sel, {
                        placeholder: '选择世界书',
                        collapseCharByDefault: false,
                        diagnosticRole: 'stitch-picker',
                    });
                    attachedSelects.add(sel);
                } catch { /* fall back to native select */ }
            }
        });

        // On-demand multi-select toggle (preserves scrollTop)
        root.querySelectorAll('[data-toggle-multi]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-toggle-multi');
                if (side === 'left') {
                    state.leftMultiSelect = !state.leftMultiSelect;
                    if (!state.leftMultiSelect) state.leftSelected.clear();
                } else {
                    state.rightMultiSelect = !state.rightMultiSelect;
                    if (!state.rightMultiSelect) state.rightSelected.clear();
                }
                const listEl = root.querySelector(`[data-pane-list="${side}"]`);
                const savedTop = listEl ? listEl.scrollTop : 0;
                btn.classList.toggle('is-active', side === 'left' ? state.leftMultiSelect : state.rightMultiSelect);
                if (listEl) {
                    listEl.innerHTML = renderPaneListHtml(side);
                    bindPaneListRowEvents(listEl);
                    listEl.scrollTop = savedTop;
                }
                updatePaneSelectionSlot(side);
            });
        });

        // Restore to initial session snapshot
        root.querySelectorAll('[data-restore-initial]').forEach((btn) => {
            btn.addEventListener('click', () => {
                handleRestoreInitial(btn.getAttribute('data-restore-initial'));
            });
        });

        // Compact + 新建 dropdown toggle
        root.querySelectorAll('[data-create-menu-toggle]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = btn.getAttribute('data-create-menu-toggle');
                state.createMenuSide = state.createMenuSide === side ? null : side;
                render({ preserveScroll: true });
            });
        });

        // Favorite group CRUD
        root.querySelectorAll('[data-fav-new-group]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.createMenuSide = null;
                handleCreateFavoriteGroup(btn.getAttribute('data-fav-new-group'));
            });
        });
        root.querySelectorAll('[data-fav-rename-group]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.createMenuSide = null;
                handleRenameFavoriteGroup(btn.getAttribute('data-fav-rename-group'));
            });
        });
        root.querySelectorAll('[data-fav-delete-group]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.createMenuSide = null;
                handleDeleteFavoriteGroup(btn.getAttribute('data-fav-delete-group'));
            });
        });

        // New entry / New target
        root.querySelectorAll('[data-new-entry]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-new-entry');
                state.createMenuSide = null;
                state.createEntrySide = state.createEntrySide === side ? null : side;
                render({ preserveScroll: true });
            });
        });
        root.querySelectorAll('[data-new-target]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.createMenuSide = null;
                handleCreateTarget(btn.getAttribute('data-new-target'));
            });
        });

        // Manager -> Stitch direct HTML5 drag-and-drop linkage (drop worldbook(s) onto either pane;
        // stopPropagation on dragenter/dragover/drop so SillyTavern's native file-drop overlay NEVER activates)
        root.querySelectorAll('[data-stitch-pane]').forEach((paneEl) => {
            const side = paneEl.getAttribute('data-stitch-pane');
            const isInternalBookDrag = (ev) => {
                if (globalThis.__wboInternalBookDrag?.bookNames?.length) return true;
                const types = [...(ev.dataTransfer?.types || [])];
                return types.includes('application/x-wbo-books') || types.includes('text/plain');
            };
            paneEl.addEventListener('dragenter', (ev) => {
                if (!isInternalBookDrag(ev)) return;
                ev.preventDefault();
                ev.stopPropagation();
                paneEl.classList.add('is-drop-target');
            });
            paneEl.addEventListener('dragover', (ev) => {
                if (!isInternalBookDrag(ev)) return;
                ev.preventDefault();
                ev.stopPropagation();
                if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
                paneEl.classList.add('is-drop-target');
            });
            paneEl.addEventListener('dragleave', (ev) => {
                if (!paneEl.contains(ev.relatedTarget)) {
                    paneEl.classList.remove('is-drop-target');
                }
            });
            paneEl.addEventListener('drop', (ev) => {
                paneEl.classList.remove('is-drop-target');
                const dt = ev.dataTransfer;
                let draggedBooks = [];
                const rawJson = dt?.getData?.('application/x-wbo-books') || '';
                if (rawJson) {
                    try {
                        const parsed = JSON.parse(rawJson);
                        if (Array.isArray(parsed)) draggedBooks = parsed.map((x) => String(x ?? '').trim()).filter(Boolean);
                    } catch { /* ignore */ }
                }
                if (draggedBooks.length === 0 && Array.isArray(globalThis.__wboInternalBookDrag?.bookNames)) {
                    draggedBooks = globalThis.__wboInternalBookDrag.bookNames.map((x) => String(x ?? '').trim()).filter(Boolean);
                }
                if (draggedBooks.length === 0 && dt?.getData) {
                    const plain = dt.getData('text/plain') || '';
                    draggedBooks = plain.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
                }
                try { globalThis.__wboInternalBookDrag = null; } catch { /* ignore */ }
                const validSet = new Set(allWorldNames());
                const matched = draggedBooks.filter((n) => validSet.has(n));
                if (matched.length === 0) return;
                ev.preventDefault();
                ev.stopPropagation();
                void loadSide(side, matched[0], { explicitKind: 'worldbook' });
                if (matched.length >= 2) {
                    const otherSide = side === 'left' ? 'right' : 'left';
                    void loadSide(otherSide, matched[1], { explicitKind: 'worldbook' });
                }
            });
        });
        root.querySelector('[data-create-entry-cancel]')?.addEventListener('click', () => {
            state.createEntrySide = null;
            render({ preserveScroll: true });
        });
        root.querySelectorAll('[data-create-entry-submit]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-create-entry-submit');
                const formEl = root.querySelector(`[data-create-entry-form="${side}"]`);
                if (formEl) handleCreateEntrySubmit(side, formEl);
            });
        });

        // Search input
        root.querySelectorAll('[data-pane-search]').forEach((inp) => {
            inp.addEventListener('input', () => {
                const side = inp.getAttribute('data-pane-search');
                if (side === 'left') state.leftQuery = inp.value;
                else state.rightQuery = inp.value;
                const listEl = root.querySelector(`[data-pane-list="${side}"]`);
                if (listEl) {
                    listEl.innerHTML = renderPaneListHtml(side);
                    bindPaneListRowEvents(listEl);
                }
            });
        });

        // Inline favorite group pills (favorites mode)
        root.querySelectorAll('[data-fav-group-pill]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-fav-group-pill');
                const gid = btn.getAttribute('data-fav-group-id') || FAVORITE_GROUP_ALL;
                const curTarget = side === 'left' ? state.leftTarget : state.rightTarget;
                if (curTarget === gid) return;
                void loadSide(side, gid, { explicitKind: 'favorites' });
            });
        });

        // 收藏分组胶囊：⌄ 展开多行 / ⌃ 收起单行
        root.querySelectorAll('[data-fav-strip-expand]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = btn.getAttribute('data-fav-strip-expand');
                if (side === 'left') state.leftFavStripExpanded = !state.leftFavStripExpanded;
                else state.rightFavStripExpanded = !state.rightFavStripExpanded;
                render({ preserveScroll: true });
            });
        });

        root.querySelectorAll('[data-status-pill]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-status-side')
                    || btn.closest('[data-status-strip]')?.getAttribute('data-status-strip')
                    || 'left';
                const next = btn.getAttribute('data-status-pill') || 'all';
                if (side === 'left') {
                    if (state.leftStatusFilter === next) return;
                    state.leftStatusFilter = next;
                } else {
                    if (state.rightStatusFilter === next) return;
                    state.rightStatusFilter = next;
                }
                render({ preserveScroll: true });
            });
        });
        root.querySelectorAll('[data-only-enabled]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-only-enabled');
                if (side === 'left') state.leftOnlyEnabled = !state.leftOnlyEnabled;
                else state.rightOnlyEnabled = !state.rightOnlyEnabled;
                render({ preserveScroll: true });
            });
        });
        root.querySelector('[data-capsule-undo]')?.addEventListener('click', performUndo);
        root.querySelector('[data-fav-undo]')?.addEventListener('click', handleUndoUnfavorite);
        root.querySelectorAll('[data-fav-group-edit]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                openFavPickerForFavorite(btn.getAttribute('data-fav-group-edit'), btn.getAttribute('data-fav-id'), btn);
            });
        });

        // Favorite instant group picker popover
        const favPickerEl = root.querySelector('[data-stitch-fav-picker]');
        if (state.favPicker && favPickerEl) {
            registerOpenPopover({
                id: 'stitch-fav-picker',
                contains: (target) => favPickerEl.contains(target),
                close: () => {
                    if (!state.favPicker) return;
                    state.favPicker = null;
                    render({ preserveScroll: true });
                },
            });
        }
        root.querySelector('[data-fav-picker-done]')?.addEventListener('click', () => {
            state.favPicker = null;
            render({ preserveScroll: true });
        });
        root.querySelector('[data-fav-picker-remove]')?.addEventListener('click', () => {
            if (!state.favPicker) return;
            const settings = getSettings();
            const res = removeFavoriteEntryById(settings, state.favPicker.favId);
            if (!res.ok) {
                showToast('error', res.error || '移出收藏库失败');
                return;
            }
            saveSettings();
            window.dispatchEvent(new Event('wbo:favorites-changed'));
            state.favPicker = null;
            if (state.leftKind === 'favorites') syncFavoritesPaneData('left');
            if (state.rightKind === 'favorites') syncFavoritesPaneData('right');
            recomputeAlignment();
            showToast('info', '已移出收藏库');
            render({ preserveScroll: true });
        });
        root.querySelectorAll('[data-fav-picker-group]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (!state.favPicker) return;
                const nextGid = btn.getAttribute('data-fav-picker-group') || '';
                const settings = getSettings();
                const mv = moveFavoriteEntryToGroup(settings, state.favPicker.favId, nextGid);
                if (mv.ok) {
                    saveSettings();
                    state.favPicker.groupId = nextGid;
                    if (state.leftKind === 'favorites') syncFavoritesPaneData('left');
                    if (state.rightKind === 'favorites') syncFavoritesPaneData('right');
                    recomputeAlignment();
                    showToast('success', nextGid ? '已归入所选收藏分组' : '已设为未分组');
                    render({ preserveScroll: true });
                }
            });
        });
        root.querySelector('[data-fav-picker-new-submit]')?.addEventListener('click', () => {
            if (!state.favPicker) return;
            const inp = root.querySelector('[data-fav-picker-new-input]');
            const name = String(inp?.value ?? '').trim();
            if (!name) {
                showToast('warning', '请输入新收藏分组名称');
                return;
            }
            const settings = getSettings();
            const created = addFavoriteEntryGroup(settings, name);
            if (!created.ok) {
                showToast('error', created.error || '新建收藏分组失败');
                return;
            }
            moveFavoriteEntryToGroup(settings, state.favPicker.favId, created.group.id);
            saveSettings();
            state.favPicker.groupId = created.group.id;
            if (state.leftKind === 'favorites') syncFavoritesPaneData('left');
            if (state.rightKind === 'favorites') syncFavoritesPaneData('right');
            recomputeAlignment();
            showToast('success', `已新建「${created.group.name}」并加入收藏`);
            render({ preserveScroll: true });
        });

        // Mobile split divider
        const splitHandle = root.querySelector('[data-split-handle]');
        if (splitHandle) {
            splitHandle.addEventListener('pointerdown', (ev) => {
                if (ev.button !== 0 && ev.pointerType === 'mouse') return;
                startSplitDividerDrag(ev, splitHandle);
            });
        }

        // One-click collapse/expand all groups per pane
        root.querySelectorAll('[data-toggle-all-groups]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-toggle-all-groups');
                const gcfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
                const collapsed = side === 'left' ? state.leftCollapsedGroups : state.rightCollapsedGroups;
                if (!gcfg?.groups?.length) return;
                const allOff = gcfg.groups.every((g) => collapsed.has(g.id));
                if (allOff) {
                    collapsed.clear();
                } else {
                    for (const g of gcfg.groups) collapsed.add(g.id);
                    collapsed.add('__ungrouped__');
                }
                render({ preserveScroll: true });
            });
        });

        // Continuously remember scrollTop per pane + source/target
        root.querySelectorAll('[data-pane-list]').forEach((listEl) => {
            const side = listEl.getAttribute('data-pane-list');
            listEl.addEventListener('scroll', () => {
                const mem = side === 'left' ? state.leftScrollMem : state.rightScrollMem;
                mem.set(getPaneScrollKey(side), listEl.scrollTop || 0);
            }, { passive: true });
        });

        bindPaneListRowEvents(root);
        bindPaneSelectionBarEvents(root);
    }

    function mountActiveBodyPortals() {
        cleanupBodyPortals();
        const vw = globalThis.innerWidth || document.documentElement?.clientWidth || 1024;
        const vh = globalThis.innerHeight || document.documentElement?.clientHeight || 768;
        const isDark = modal.classList.contains('wbo-theme-dark');

        const attachDismiss = (portalId, portalEl, anchorEl, onDismiss) => {
            const unregister = registerOpenPopover({
                id: portalId,
                contains: (target) => portalEl.contains(target) || Boolean(anchorEl && anchorEl.contains(target)),
                close: onDismiss,
            });
            activePortalCleanup = () => {
                unregister();
                portalEl.remove();
            };
        };

        // 1. Body-mounted + 新建 / + 分组 menu (immune to pane overflow:hidden clipping)
        if (state.createMenuSide) {
            const side = state.createMenuSide;
            const anchor = root.querySelector(`[data-create-menu-toggle="${side}"]`);
            if (anchor) {
                const isLeft = side === 'left';
                const browseKind = isLeft ? state.leftBrowseKind : state.rightBrowseKind;
                const loadedKind = isLeft ? state.leftKind : state.rightKind;
                const targetName = isLeft ? state.leftTarget : state.rightTarget;
                const isShowingSameKind = browseKind === loadedKind;
                const isCustomFavGroup = browseKind === 'favorites'
                    && isShowingSameKind
                    && Boolean(targetName)
                    && targetName !== FAVORITE_GROUP_ALL
                    && targetName !== FAVORITE_GROUP_UNGROUPED;

                const menu = document.createElement('div');
                menu.className = `wbo-stitch-create-menu wbo-stitch-portal-popover${isDark ? ' wbo-theme-dark' : ''}`;
                menu.setAttribute('data-create-menu', side);
                menu.innerHTML = browseKind === 'favorites'
                    ? `
                        <button type="button" class="wbo-stitch-menu-item" data-fav-new-group="${side}">+ 新建收藏分组</button>
                        ${isCustomFavGroup ? `<button type="button" class="wbo-stitch-menu-item" data-fav-rename-group="${side}">重命名当前分组</button>` : ''}
                        ${isCustomFavGroup ? `<button type="button" class="wbo-stitch-menu-item is-danger-item" data-fav-delete-group="${side}">删除当前分组</button>` : ''}
                    `
                    : `
                        <button type="button" class="wbo-stitch-menu-item" data-new-entry="${side}" ${loadedKind === 'favorites' || !targetName ? 'disabled' : ''}>新建条目</button>
                        <button type="button" class="wbo-stitch-menu-item" data-new-target="${side}">${browseKind === 'preset' ? '新建空白预设' : '新建空白世界书'}</button>
                    `;
                document.body.appendChild(menu);

                const rect = anchor.getBoundingClientRect();
                const menuW = Math.max(152, menu.offsetWidth || 156);
                const left = Math.max(8, Math.min(rect.right - menuW, vw - menuW - 8));
                const top = Math.max(8, Math.min(rect.bottom + 4, vh - 110));
                menu.style.left = `${Math.round(left)}px`;
                menu.style.top = `${Math.round(top)}px`;

                menu.querySelectorAll('[data-fav-new-group]').forEach((b) => b.addEventListener('click', () => {
                    state.createMenuSide = null;
                    cleanupBodyPortals();
                    handleCreateFavoriteGroup(side);
                }));
                menu.querySelectorAll('[data-fav-rename-group]').forEach((b) => b.addEventListener('click', () => {
                    state.createMenuSide = null;
                    cleanupBodyPortals();
                    handleRenameFavoriteGroup(side);
                }));
                menu.querySelectorAll('[data-fav-delete-group]').forEach((b) => b.addEventListener('click', () => {
                    state.createMenuSide = null;
                    cleanupBodyPortals();
                    handleDeleteFavoriteGroup(side);
                }));
                menu.querySelectorAll('[data-new-entry]').forEach((b) => b.addEventListener('click', () => {
                    state.createMenuSide = null;
                    state.createEntrySide = state.createEntrySide === side ? null : side;
                    render({ preserveScroll: true });
                }));
                menu.querySelectorAll('[data-new-target]').forEach((b) => b.addEventListener('click', () => {
                    state.createMenuSide = null;
                    cleanupBodyPortals();
                    handleCreateTarget(side);
                }));

                attachDismiss('stitch-create-menu', menu, anchor, () => {
                    if (!state.createMenuSide) return;
                    state.createMenuSide = null;
                    render({ preserveScroll: true });
                });
                return;
            }
        }

        // 2. Body-mounted searchable preset picker popover (immune to pane overflow:hidden clipping)
        if (state.presetPickerSide) {
            const side = state.presetPickerSide;
            const anchor = root.querySelector(`[data-preset-picker-trigger="${side}"]`);
            if (anchor) {
                const isLeft = side === 'left';
                const loadedKind = isLeft ? state.leftKind : state.rightKind;
                const targetName = isLeft ? state.leftTarget : state.rightTarget;
                const selectedVal = loadedKind === 'preset' ? targetName : '';
                const needle = String(state.presetPickerQuery ?? '').trim().toLowerCase();
                const filteredPresets = needle
                    ? state.presetNames.filter((n) => String(n).toLowerCase().includes(needle))
                    : state.presetNames;

                const pop = document.createElement('div');
                pop.className = `wbo-stitch-preset-popover wbo-stitch-portal-popover${isDark ? ' wbo-theme-dark' : ''}`;
                pop.setAttribute('data-preset-picker-popover', side);
                pop.innerHTML = `
                    <input type="search" class="wbo-input wbo-stitch-filter-input" data-preset-picker-search="${side}" value="${esc(state.presetPickerQuery)}" placeholder="搜索预设..." autocomplete="off" spellcheck="false">
                    <div class="wbo-stitch-preset-list" data-preset-picker-list="${side}">
                        ${filteredPresets.length === 0
                            ? '<div class="wbo-stitch-preset-empty">未找到匹配预设</div>'
                            : filteredPresets.map((n) => `<button type="button" class="wbo-stitch-preset-opt${n === selectedVal ? ' is-selected' : ''}" data-preset-picker-opt="${side}" data-preset-name="${esc(n)}">${esc(n)}</button>`).join('')}
                    </div>
                `;
                document.body.appendChild(pop);

                const rect = anchor.getBoundingClientRect();
                const popW = Math.min(Math.max(210, rect.width || 220), vw - 16);
                const left = Math.max(8, Math.min(rect.left, vw - popW - 8));
                const top = Math.max(8, Math.min(rect.bottom + 4, vh - 290));
                pop.style.width = `${Math.round(popW)}px`;
                pop.style.left = `${Math.round(left)}px`;
                pop.style.top = `${Math.round(top)}px`;

                const bindOpts = (container) => {
                    container.querySelectorAll('[data-preset-picker-opt]').forEach((opt) => {
                        opt.addEventListener('click', () => {
                            const name = opt.getAttribute('data-preset-name') || '';
                            state.presetPickerSide = null;
                            state.presetPickerQuery = '';
                            cleanupBodyPortals();
                            if (name) void loadSide(side, name, { explicitKind: 'preset' });
                            else render({ preserveScroll: true });
                        });
                    });
                };
                bindOpts(pop);
                pop.querySelector(`[data-preset-picker-search="${side}"]`)?.addEventListener('input', (e) => {
                    state.presetPickerQuery = e.target.value;
                    const listEl = pop.querySelector(`[data-preset-picker-list="${side}"]`);
                    if (!listEl) return;
                    const q = String(e.target.value ?? '').trim().toLowerCase();
                    const nextList = q
                        ? state.presetNames.filter((n) => String(n).toLowerCase().includes(q))
                        : state.presetNames;
                    listEl.innerHTML = nextList.length === 0
                        ? '<div class="wbo-stitch-preset-empty">未找到匹配预设</div>'
                        : nextList.map((n) => `<button type="button" class="wbo-stitch-preset-opt${n === selectedVal ? ' is-selected' : ''}" data-preset-picker-opt="${side}" data-preset-name="${esc(n)}">${esc(n)}</button>`).join('');
                    bindOpts(listEl);
                });

                attachDismiss('stitch-preset-picker', pop, anchor, () => {
                    if (!state.presetPickerSide) return;
                    state.presetPickerSide = null;
                    state.presetPickerQuery = '';
                    render({ preserveScroll: true });
                });
            }
        }
    }

    /**
     * The filter strip is always one physical row; when the pane is too narrow for every pill
     * (a book that also renders 全部折叠) it scrolls sideways. Flag the overflow so CSS can fade
     * the cut-off edge as a "swipe for more" hint instead of letting a half pill look broken.
     */
    function syncStatusStripOverflowHints() {
        root.querySelectorAll('.wbo-stitch-status-strip').forEach((strip) => {
            if (!strip.dataset.wboOverflowBound) {
                strip.dataset.wboOverflowBound = '1';
                strip.addEventListener('scroll', () => {
                    strip.classList.toggle(
                        'is-scroll-end',
                        strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 2,
                    );
                }, { passive: true });
                // Desktop: vertical wheel over a single-row strip scrolls it sideways
                strip.addEventListener('wheel', (ev) => {
                    if (strip.classList.contains('is-expanded')) return;
                    if (strip.scrollWidth - strip.clientWidth <= 2) return;
                    const delta = Math.abs(ev.deltaY) > Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX;
                    if (!delta) return;
                    strip.scrollLeft += delta;
                    ev.preventDefault();
                }, { passive: false });
            }
            const wrap = strip.closest('[data-fav-groups-wrap]');
            const expanded = Boolean(wrap?.classList.contains('is-expanded'));
            const overflowing = strip.scrollWidth - strip.clientWidth > 2;
            strip.classList.toggle('is-overflowing', overflowing && !expanded);
            strip.classList.toggle(
                'is-scroll-end',
                strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 2,
            );
            const expandBtn = wrap?.querySelector('[data-fav-strip-expand]');
            if (expandBtn) expandBtn.hidden = !(overflowing || expanded);
        });
    }

    function render({ preserveScroll = false } = {}) {
        const saved = preserveScroll ? captureScrollPositions() : null;
        cleanupBodyPortals();
        detachAllGroupedSelects();
        // In-window full-width Compare & Diff mode (zero stacked sub-modal)
        if (state.inlineDiff) {
            root.innerHTML = `<div class="wbo-diffview-root wbo-stitch-inline-diff-root" data-diffview-root></div>`;
            const diffRoot = root.querySelector('[data-diffview-root]');
            mountEntryCompareDiffView(diffRoot, {
                ...state.inlineDiff,
                onClose: () => {
                    state.inlineDiff = null;
                    render({ preserveScroll: false });
                    restorePaneScroll('left');
                    restorePaneScroll('right');
                },
            });
            return;
        }

        const worldList = allWorldNames();
        root.innerHTML = `
            <div class="wbo-stitch-win-chrome" data-wbo-drag-handle>
                <span class="wbo-stitch-win-chrome-spacer"></span>
                <button type="button" class="wbo-stitch-win-close" data-stitch-close title="关闭" aria-label="关闭">${CLOSE_SVG}</button>
            </div>
            ${renderFavPickerPopoverHtml()}
            <div class="wbo-stitch-panes" style="--wbo-split-top:${state.splitRatio}%;--wbo-split-bottom:${100 - state.splitRatio}%;">
                ${renderPaneHtml('left', worldList)}
                <div class="wbo-stitch-mobile-divider" data-split-handle title="拖动调整上下分栏比例" aria-label="调整上下分栏比例">
                    <span class="wbo-stitch-split-bar"></span>
                </div>
                ${renderPaneHtml('right', worldList)}
            </div>
            ${renderFloatingUndoHtml()}
            ${renderFavUndoToastHtml()}
        `;
        bindAllEvents();
        mountActiveBodyPortals();
        positionFavPicker();
        syncStatusStripOverflowHints();
        if (saved) restoreScrollPositions(saved);
    }

    render();
    if (state.leftKind === 'preset' || state.rightKind === 'preset') {
        void ensurePresetListLoaded();
    }
    if (state.leftTarget) void loadSide('left', state.leftTarget);
    if (state.rightTarget) void loadSide('right', state.rightTarget);

    return {
        overlay,
        modal,
        close: closeModal,
    };
}
