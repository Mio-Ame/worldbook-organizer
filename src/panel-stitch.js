import { matchesSearchTerms } from './core/search-match.js';
import { readBookDrag, endBookDrag } from './book-drag-session.js';
import { renderTriggerModeSegmented, syncSegmentedTracks, wireTriggerModeSegmented } from './interaction-primitives.js';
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

import { armDragReleaseClickGuard, clearDragReleaseClickGuard } from './drag-release-click-guard.js';
import { findStitchGroupDrop, moveBefore, pointInElement } from './stitch-reorder.js';
import { selectTextareaRange } from './textarea-selection.js';
import { focusElementPreventScroll } from './scroll-guard.js';
import { createChunkedDomSync } from './chunked-dom-sync.js';
import { describeStitchUndoRecords, filterStitchUndoRecords, recordStitchUndo } from './stitch-undo.js';
import { isLowMemMobile } from './core/env.js';
import { getStitchJsonImportSizeAction } from './stitch-import-size.js';
import { triggerBlobDownload } from './download-url.js';
import { conflictingStitchEdits, openStitchSplit } from './stitch-fullscreen-split.js';
import { FULLSCREEN_EXPAND_SVG, openFullscreenTextEditor } from './fullscreen-text-editor.js';
import { attachFoldGestureTrace, recordFoldTraceBranch } from './core/diag-proxy.js';

import {
    _callbacks,
    CLOSE_SVG,
    applyPanelFontToElement,
    applyThemeClass,
    bindDrawerSafeBubbleGuard,
    closeSubModal,
    createSubModal,
    esc,
    isDesktopAutoFocusAllowed,
    openConfirmDialog,
    openInlineTextPrompt,
    registerOpenPopover,
} from './panel-window.js';
import { openLazyPanel } from './core/runtime-handles.js';
import {
    createEmptyWorldbookDirect,
    extractWorldbookEntriesForStitchFromPayload,
    fetchWorldInfoUncached,
    getSettings,
    getWorldNames,
    realRenameWorldbook,
    saveSettings,
    showToast,
} from './host.js';
import {
    assignWorldbookEntriesToGroup,
    reorderWorldbookEntryGroups,
    captureTargetNativeSnapshot,
    createEmptyPresetDirect,
    fetchPresetNames,
    fetchPresetPayloadUncached,
    getPresetNamesSync,
    restoreTargetNativeSnapshotDirect,
    saveBookAsCopyDirect,
    saveImportedBookDirect,
    validateImportedBookJson,
} from './host-preset.js';
import {
    applyDraftBatchReplace,
    applyDraftCopyEntryGroup,
    applyDraftCreateEntry,
    applyDraftCreatePresetGroup,
    applyDraftDeleteEntries,
    applyDraftDeletePresetGroupWithEntries,
    applyDraftDissolvePresetGroup,
    getPresetGroupMemberIds,
    applyDraftDuplicateEntry,
    applyDraftMigrateEntries,
    applyDraftPatchEntry,
    applyDraftRenamePresetGroup,
    applyDraftReorderEntries,
    applyDraftReorderPresetGroups,
    applyDraftStitchEntries,
    applyDraftToggleEntry,
    applyDraftToggleEntries,
    applyDraftTogglePresetGroupEnabled,
    buildInlineDraftPatch,
    extractEntriesFromDraftPayload,
    getStitchSessionStore,
    inspectStitchConflicts,
    releaseCleanStitchSnapshots,
    stitchDraftKey,
    trimStitchUndoStack,
} from './stitch-draft.js';
import {
    compareZhCn,
    deepClone,
} from './core.js';
import {
    FAVORITE_GROUP_ALL,
    FAVORITE_GROUP_UNGROUPED,
    addFavoriteEntryGroup,
    alignWorldbookEntriesForStitch,
    buildGroupedSectionsForEntries,
    buildStitchSearchSnippet,
    deleteFavoriteEntryGroup,
    discoverPresetPromptGroups,
    extractFavoriteEntriesForStitch,
    hasInlineFavoriteContent,
    resolveFavoriteBody,
    extractPresetEntriesForStitch,
    findAllSearchHitRanges,
    findMissingPresetRegexScripts,
    highlightSearchText,
    inspectVariableShellCompatibility,
    moveFavoriteEntryToGroup,
    removeFavoriteEntryById,
    renameFavoriteEntryGroup,
    toggleFavoriteEntry,
    upsertFavoriteEntrySnapshot,
} from './core/stitch.js';
import {
    analyzeEntrySyntax,
    reconcileCrossEntrySyntax,
    summarizeSyntaxIssues,
} from './core/syntax.js';
import {
    attachGroupedSelectControl,
    canVirtualizeGroupedSelect,
    closeGroupedSelectControl,
} from './native-filter/grouped-select-control.js';
import { renderStitchInlineActionIcons } from './stitch-entry-footer.js';
import { middleNameHtml } from './middle-name.js';
import {
    ensureFavoriteStoreLoadedAndMigrated,
    getFavoriteBodyLookup,
    isFavoriteStoreLoaded,
    syncFavoriteStoreWithSettings,
} from './favorite-store.js';
import { wboIcon } from './icons.js';
import { loadWorkbenchStyles, workbenchStylesReady } from './workbench-styles.js';
import { anchorReplacePopover } from './stitch-replace-popover.js';
import { prepareStitchEntryContent } from './stitch-entry-content-cache.js';
import { readNewEntryFields, restoreNewEntryFields } from './stitch-entry-form.js';
import {
    captureStitchProjectSnapshot,
    deleteStitchProject,
    formatStitchProjectTime,
    getStitchProject,
    listStitchProjectSummaries,
    planStitchProjectRestore,
    renameStitchProject,
    saveStitchProject,
    summarizeStitchProjectTargets,
} from './stitch-projects.js';

await loadWorkbenchStyles('stitch');

/** 预设显示名：优先取用户设置的别名（不改真实文件名） */
function presetLabel(realName) {
    const clean = String(realName ?? '');
    const alias = String(getSettings()?.presetAliases?.[clean] ?? '').trim();
    return alias || clean;
}

function cssAttrEscape(val) {
    const s = String(val ?? '');
    if (typeof globalThis.CSS?.escape === 'function') return globalThis.CSS.escape(s);
    return s.replace(/["\\\n\r]/g, '\\$&');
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

// Compare the full ordered directory: hosts can replace the middle in place.
export function createStitchDirectory(readNames, compare = compareZhCn) {
    let previous;
    let current;
    return () => {
        const live = readNames();
        if (!previous || previous.length !== live.length || live.some((name, i) => previous[i] !== name)) {
            previous = [...live];
            current = Object.freeze([...new Set(previous)].sort(compare));
        }
        return current;
    };
}
const allWorldNames = createStitchDirectory(getWorldNames);

export function openWorldbookStitchModal({
    leftKind = 'worldbook',
    rightKind = 'worldbook',
    leftBook = '',
    rightBook = '',
    autoPickRightForCompare = false,
    focusEntryUid = '',
    openCompareDirect = false,
    stack = true,
} = {}) {
    if (!workbenchStylesReady('stitch')) {
        void loadWorkbenchStyles('stitch').then(ok => { if (ok) openWorldbookStitchModal(...arguments); });
        return null;
    }
    const initialWorlds = allWorldNames();
    const normalizeKind = (k) => (k === 'preset' ? 'preset' : (k === 'favorites' ? 'favorites' : 'worldbook'));
    const session = getStitchSessionStore();
    // WHY: Loading one explicit target must preserve the other pane from this session.
    const restoreLeft = session.hasUserSelection && !leftBook && leftKind === 'worldbook' && !focusEntryUid;
    const restoreRight = session.hasUserSelection && !rightBook && rightKind === 'worldbook' && !autoPickRightForCompare;

    const validateRestoredTarget = (kind, name) => {
        if (kind === 'favorites') return String(name || FAVORITE_GROUP_ALL);
        if (!name) return '';
        if (kind === 'worldbook') return initialWorlds.includes(name) ? name : '';
        return name; // Presets are validated by the pane loading the target.
    };

    const initLeftKind = restoreLeft ? normalizeKind(session.leftKind) : normalizeKind(leftKind);
    const initRightKind = restoreRight ? normalizeKind(session.rightKind) : normalizeKind(rightKind);
    const initLeftBrowseKind = restoreLeft ? normalizeKind(session.leftBrowseKind) : initLeftKind;
    const initRightBrowseKind = restoreRight ? normalizeKind(session.rightBrowseKind) : initRightKind;
    const defaultLeft = restoreLeft
        ? validateRestoredTarget(initLeftKind, session.leftTarget)
        : (initLeftKind === 'favorites'
            ? FAVORITE_GROUP_ALL
            : (leftBook && (initLeftKind === 'preset' || initialWorlds.includes(leftBook)) ? leftBook : ''));
    const defaultRight = restoreRight
        ? validateRestoredTarget(initRightKind, session.rightTarget)
        : (initRightKind === 'favorites'
            ? FAVORITE_GROUP_ALL
            : (rightBook && (initRightKind === 'preset' || initialWorlds.includes(rightBook)) ? rightBook : ''));

    if (leftBook || rightBook || initLeftKind === 'favorites' || initRightKind === 'favorites') {
        session.hasUserSelection = true;
    }

    const state = {
        leftKind: initLeftKind,
        rightKind: initRightKind,
        leftBrowseKind: initLeftBrowseKind,
        rightBrowseKind: initRightBrowseKind,
        leftTarget: defaultLeft,
        rightTarget: defaultRight,
        leftMemory: {
            worldbook: initLeftKind === 'worldbook' ? defaultLeft : '',
            preset: initLeftKind === 'preset' ? defaultLeft : '',
            favorites: initLeftKind === 'favorites' ? defaultLeft : FAVORITE_GROUP_ALL,
        },
        rightMemory: {
            worldbook: initRightKind === 'worldbook' ? defaultRight : '',
            preset: initRightKind === 'preset' ? defaultRight : '',
            favorites: initRightKind === 'favorites' ? defaultRight : FAVORITE_GROUP_ALL,
        },
        leftCache: { worldbook: null, preset: null },
        rightCache: { worldbook: null, preset: null },
        leftScrollMem: restoreLeft ? new Map(session.leftScrollMem) : new Map(),
        rightScrollMem: restoreRight ? new Map(session.rightScrollMem) : new Map(),
        leftScrollAnchors: new Map(),
        rightScrollAnchors: new Map(),
        inlineDiff: null,          // active in-window compare/diff options | null
        leftGroupConfig: null,
        rightGroupConfig: null,
        leftCollapsedGroups: restoreLeft ? new Set(session.leftCollapsedGroups) : new Set(),
        rightCollapsedGroups: restoreRight ? new Set(session.rightCollapsedGroups) : new Set(),
        presetNames: getPresetNamesSync(),
        presetListLoaded: false,
        leftRawEntries: [],
        rightRawEntries: [],
        leftSyntax: new Map(),   // uid -> { issues, firstLine }
        rightSyntax: new Map(),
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
        inlineEditKeys: new Set(), // draft keys currently switched from highlight preview to textarea
        leftQuery: restoreLeft ? String(session.leftQuery || '') : '',
        rightQuery: restoreRight ? String(session.rightQuery || '') : '',
        leftOnlyEnabled: restoreLeft ? Boolean(session.leftOnlyEnabled) : false,
        rightOnlyEnabled: restoreRight ? Boolean(session.rightOnlyEnabled) : false,
        leftFavStripExpanded: false,
        rightFavStripExpanded: false,
        leftStatusFilter: restoreLeft ? (session.leftStatusFilter || 'all') : 'all',
        rightStatusFilter: restoreRight ? (session.rightStatusFilter || 'all') : 'all',
        skipIdentical: true,
        conflictMode: 'copy', // 'copy' | 'overwrite'
        favPicker: null, // { favId, entryTitle, groupId, side, anchor, removable } | null
        pendingFocusLeftUid: String(focusEntryUid ?? '').trim(),
        pendingCompareDirect: Boolean(openCompareDirect),
        awaitingRightPickForCompare: Boolean(autoPickRightForCompare),
        favUndo: null,   // { id, record, index, message, timer } | null
        presetPickerSide: null, // 'left' | 'right' | null
        presetPickerQuery: '',
        createMenuSide: null, // 'left' | 'right' | null
        presetGroupMenu: null,
        rowActionMenu: null,
        paneToolbox: null, // 'left' | 'right' | null — phone-only compact pane toolbox
        compactFavMenuSide: null, // 'left' | 'right' | null — phone compact favorites group dropdown
        chromeToolsMenu: false, // topbar 工具菜单 body portal
        replacePicker: null, // { targetScope: 'left'|'right'|'both', pairs: Array<{ find, replacement }>, scope: { content, title, keys }, caseSensitive, useRegex, selected:Set }
        syntaxPopoverSide: null, // 'left' | 'right' | null
        virtualTargets: new Map(), // `${kind}::${name}` -> { entries, groupConfig }（仅临时对比，不写盘）
        createEntrySide: null, // 'left' | 'right' | null
        projectNotice: '', // dismissible warning banner shown after restoring a project with missing targets
        splitRatio: 50, // mobile top/bottom split percentage (25..75)
        undoStack: session.undoStack,
        draftEdits: new Map(),       // `${side}\u001f${kind}\u001f${target}\u001f${uid}` -> unsaved inline field edits
    };

    let disposed = false;
    let activeDragAbort = null;
    const paneLoads = { left: 0, right: 0 };
    const paneRead = { left: null, right: null };
    const windowReads = new AbortController();
    const paneContent = { left: new Map(), right: new Map() };
    const paneSearchTimers = { left: 0, right: 0 };
    const activePortalCleanups = new Set();
    let unregisterFavPicker = null;
    let activeInlineDiffView = null;
    let activeAiModal = null;
    let activeProjectsModal = null;
    const attachedSelects = new Set();
    const activeFullscreenDisposers = new Set();
    const pendingFileInputs = new Set();
    const paneSelectionSync = {
        left: createChunkedDomSync({ batchSize: 90 }),
        right: createChunkedDomSync({ batchSize: 90 }),
    };

    const clearPaneSearchTimers = () => {
        for (const s of ['left', 'right']) {
            if (paneSearchTimers[s]) {
                clearTimeout(paneSearchTimers[s]);
                paneSearchTimers[s] = 0;
            }
        }
    };

    const unregisterFavPopover = () => {
        if (typeof unregisterFavPicker === 'function') {
            try { unregisterFavPicker(); } catch { /* ignore */ }
            unregisterFavPicker = null;
        }
    };

    const cleanupBodyPortals = () => {
        unregisterFavPopover();
        for (const cleanup of [...activePortalCleanups]) {
            activePortalCleanups.delete(cleanup);
            try { cleanup.unregister?.(); } catch { /* ignore */ }
            try { cleanup.dispose?.(); } catch { /* ignore */ }
            try { cleanup.remove?.(); } catch { /* ignore */ }
        }
        document.querySelectorAll('.wbo-stitch-portal-popover').forEach((portal) => portal.remove());
    };

    /** Refresh only body-portal menus + trigger ARIA classes; never rebuild either pane list. */
    const refreshOpenPortalMenus = () => {
        if (!modal?.isConnected || !root) return;
        syncChromeToolsButton?.();
        root.querySelectorAll('[data-syntax-panel-toggle]').forEach((btn) => {
            const active = btn.getAttribute('data-syntax-panel-toggle') === state.syntaxPopoverSide;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-expanded', active ? 'true' : 'false');
        });
        root.querySelectorAll('[data-pane-toolbox-toggle]').forEach((btn) => {
            const active = btn.getAttribute('data-pane-toolbox-toggle') === state.paneToolbox;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-expanded', active ? 'true' : 'false');
        });
        root.querySelectorAll('[data-preset-picker-trigger]').forEach((btn) => {
            const active = btn.getAttribute('data-preset-picker-trigger') === state.presetPickerSide;
            btn.classList.toggle('is-open', active);
            btn.setAttribute('aria-expanded', active ? 'true' : 'false');
            const icon = btn.querySelector('i.fa-chevron-up, i.fa-chevron-down');
            if (icon) icon.className = `fa-solid ${active ? 'fa-chevron-up' : 'fa-chevron-down'}`;
        });
        root.querySelectorAll('[data-create-menu-toggle]').forEach((btn) => {
            const active = btn.getAttribute('data-create-menu-toggle') === state.createMenuSide;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-expanded', active ? 'true' : 'false');
        });
        root.querySelectorAll('[data-compact-fav-trigger]').forEach((btn) => {
            const active = btn.getAttribute('data-compact-fav-trigger') === state.compactFavMenuSide;
            btn.classList.toggle('is-open', active);
            btn.setAttribute('aria-expanded', active ? 'true' : 'false');
        });
        cleanupBodyPortals();
        mountActiveBodyPortals();
    };

    const detachAllGroupedSelects = () => {
        for (const sel of attachedSelects) {
            try { closeGroupedSelectControl(sel); } catch { /* ignore */ }
        }
        attachedSelects.clear();
    };

    const detachGroupedSelectsIn = (container) => {
        for (const sel of [...attachedSelects]) {
            if (!container?.contains(sel)) continue;
            try { closeGroupedSelectControl(sel); } catch { /* ignore */ }
            attachedSelects.delete(sel);
        }
    };

    const cleanupActive = () => {
        clearDragReleaseClickGuard(root);
        cleanupBodyPortals();
        detachAllGroupedSelects();
        windowReads.abort();
        for (const controller of Object.values(paneRead)) controller?.abort();
        if (activeDragAbort) {
            activeDragAbort();
            activeDragAbort = null;
        }
    };

    const clearOpenMenuStates = (except = '') => {
        if (except !== 'favPicker') state.favPicker = null;
        if (except !== 'replacePicker') state.replacePicker = null;
        if (except !== 'createMenuSide') state.createMenuSide = null;
        if (except !== 'presetPickerSide') {
            state.presetPickerSide = null;
            state.presetPickerQuery = '';
        }
        if (except !== 'presetGroupMenu') state.presetGroupMenu = null;
        if (except !== 'rowActionMenu') state.rowActionMenu = null;
        if (except !== 'paneToolbox') state.paneToolbox = null;
        if (except !== 'compactFavMenuSide') state.compactFavMenuSide = null;
        if (except !== 'chromeToolsMenu') state.chromeToolsMenu = false;
        if (except !== 'syntaxPopover') state.syntaxPopoverSide = null;
    };

    const onGlobalFavoritesChanged = () => {
        if (disposed || !modal.isConnected || state.inlineDiff) return;
        const favoriteSides = [];
        for (const side of ['left', 'right']) {
            if ((side === 'left' ? state.leftKind : state.rightKind) !== 'favorites') continue;
            syncFavoritesPaneData(side);
            favoriteSides.push(side);
        }
        if (favoriteSides.length > 0) recomputeAlignment();
        // WHY: favorites add/remove/move events also originate from this modal. Rebuilding the
        // whole window here detached the picker anchor and defeated every in-place favorites path.
        for (const side of favoriteSides) {
            refreshPaneDom(side);
            restorePaneScroll(side);
        }
        if (favoriteSides.length > 0 && !isFavoriteStoreLoaded()) {
            void ensureFavoriteStoreLoadedAndMigrated(getSettings()).then((migRes) => {
                if (disposed || !modal.isConnected) return;
                if (!migRes.ok) {
                    showToast('warning', migRes.error || '收藏正文读取失败');
                    return;
                }
                for (const side of favoriteSides) {
                    if ((side === 'left' ? state.leftKind : state.rightKind) === 'favorites') {
                        syncFavoritesPaneData(side);
                        refreshPaneDom(side);
                        restorePaneScroll(side);
                    }
                }
                recomputeAlignment();
            });
        }
        for (const side of ['left', 'right']) {
            if (!favoriteSides.includes(side)) syncFavoriteStarsInPane(side);
        }
    };
    window.addEventListener('wbo:favorites-changed', onGlobalFavoritesChanged);

    const onVisibilityChange = () => {
        if (!document.hidden || disposed) return;
        // WHY: On iOS TauriTavern WKWebView, release clean snapshots & caches before backgrounding so resume does not white-screen.
        state.leftCache = { worldbook: null, preset: null };
        state.rightCache = { worldbook: null, preset: null };
        if (![...document.querySelectorAll('.wbo-stitch-modal:not(.wbo-dedup-modal)')].some((other) => other !== modal)) {
            const committed = commitOpenInlineEditsToDrafts();
            if (!committed.ok) {
                showToast('warning', committed.error || '行内编辑尚未进入草稿，已保留待编辑内容。');
                return;
            }
            if (isLowMemMobile()) trimStitchUndoStack(session, 3);
            releaseCleanStitchSnapshots(session);
        }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    let stripResizeObserver = null;
    let stripRaf = 0;
    function syncStateToSession() {
        session.leftKind = state.leftKind;
        session.rightKind = state.rightKind;
        session.leftBrowseKind = state.leftBrowseKind;
        session.rightBrowseKind = state.rightBrowseKind;
        session.leftTarget = state.leftTarget;
        session.rightTarget = state.rightTarget;
        session.leftStatusFilter = state.leftStatusFilter;
        session.rightStatusFilter = state.rightStatusFilter;
        session.leftOnlyEnabled = state.leftOnlyEnabled;
        session.rightOnlyEnabled = state.rightOnlyEnabled;
        session.leftQuery = state.leftQuery;
        session.rightQuery = state.rightQuery;
        session.leftCollapsedGroups = new Set(state.leftCollapsedGroups);
        session.rightCollapsedGroups = new Set(state.rightCollapsedGroups);
        session.leftScrollMem = new Map(state.leftScrollMem);
        session.rightScrollMem = new Map(state.rightScrollMem);
        if (state.leftTarget || state.rightTarget || state.leftKind === 'favorites' || state.rightKind === 'favorites') {
            session.hasUserSelection = true;
        }
    }

    const getDraftRecord = (kind, name) => {
        if ((kind !== 'worldbook' && kind !== 'preset') || !name) return null;
        return session.drafts.get(stitchDraftKey(kind, name)) || null;
    };

    const isTargetDirty = (kind, name) => Boolean(getDraftRecord(kind, name)?.dirty);

    const hasAnyDirtyTargetDraft = () => {
        for (const rec of session.drafts.values()) {
            if (rec?.dirty) return true;
        }
        return false;
    };

    const disposeStitchModal = () => {
        if (disposed) return;
        const committed = commitOpenInlineEditsToDrafts();
        if (!committed.ok) {
            showToast('error', committed.error || '行内编辑无法进入草稿，已保留工作台。');
            return false;
        }
        disposed = true;
        try {
            const form = captureNewEntryForm();
            if (form) session.newEntryForm = form;
            savePaneScroll('left');
            savePaneScroll('right');
            syncStateToSession();
        } catch { /* ignore */ }
        if (_activeStitchBridge === bridge) _activeStitchBridge = null;
    clearPaneSearchTimers();
    cancelDeferredSyntaxScan();
        paneSelectionSync.left.cancel();
        paneSelectionSync.right.cancel();
        if (state.favUndo?.timer) clearTimeout(state.favUndo.timer);
        state.favUndo = null;
        disposeStitchFoldTrace?.();
        disposeStitchFoldTrace = null;
        stripResizeObserver?.disconnect();
        stripResizeObserver = null;
        paneResizeObserver?.disconnect();
        paneResizeObserver = null;
        if (paneRaf) globalThis.cancelAnimationFrame?.(paneRaf);
        paneRaf = 0;
        if (stripRaf) globalThis.cancelAnimationFrame?.(stripRaf);
        stripRaf = 0;
        window.removeEventListener('wbo:favorites-changed', onGlobalFavoritesChanged);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        for (const disposeFs of [...activeFullscreenDisposers]) {
            try { disposeFs(); } catch { /* ignore */ }
        }
        activeFullscreenDisposers.clear();
        for (const fi of [...pendingFileInputs]) {
            try { fi.remove(); } catch { /* ignore */ }
        }
        pendingFileInputs.clear();
        try { activeAiModal?.close?.(); } catch { /* ignore */ }
        activeAiModal = null;
        try { activeProjectsModal?.close?.(); } catch { /* ignore */ }
        activeProjectsModal = null;
        try { activeInlineDiffView?.destroy?.(); } catch { /* ignore */ }
        activeInlineDiffView = null;
        cleanupActive();
        // WHY: reopen reloads clean books; retaining their snapshots keeps entire books in memory.
        const otherStitchOpen = [...document.querySelectorAll('.wbo-stitch-modal:not(.wbo-dedup-modal)')].some((other) => other !== modal);
        if (!otherStitchOpen) {
            const hasDraftToKeep = hasAnyDirtyTargetDraft() || hasUnsavedDrafts() || Boolean(session.newEntryForm);
            if (!hasDraftToKeep) {
                session.undoStack.length = 0;
            } else if (isLowMemMobile()) {
                trimStitchUndoStack(session, 3);
            }
            releaseCleanStitchSnapshots(session);
        }
        state.virtualTargets.clear();
        paneContent.left.clear();
        paneContent.right.clear();
        state.draftEdits.clear();
        state.inlineEditKeys.clear();
        state.inlineDiff = null;
        state.leftRawEntries = [];
        state.rightRawEntries = [];
        state.leftSyntax.clear();
        state.rightSyntax.clear();
        state.leftItems = [];
        state.rightItems = [];
        state.leftCache = { worldbook: null, preset: null };
        state.rightCache = { worldbook: null, preset: null };
        if (root) root.innerHTML = '';
        return true;
    };

    const bodyHtml = `<div class="wbo-stitch-root" data-stitch-root></div>`;
    const created = createSubModal('', bodyHtml, {
        wide: true,
        pinnedLayout: true,
        stack,
        floating: true,
        windowClass: 'wbo-stitch-modal',
        desktopWindowId: 'stitch',
        onCleanup: disposeStitchModal,
        closeProtection: {
            isProtected: () => Boolean(closePending || state.stitchBusy || hasAnyDirtyTargetDraft() || hasUnsavedDrafts() || activeInlineDiffView?.isCloseProtected()),
            requestClose: () => closeModal(),
        },
    });
    const overlay = created?.overlay || null;
    const modal = created?.modal || null;
    if (!modal) {
        window.removeEventListener('wbo:favorites-changed', onGlobalFavoritesChanged);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        return null;
    }

    modal.classList.add('wbo-stitch-modal');
    const defaultHeader = modal.querySelector('.wbo-modal-header');
    if (defaultHeader) {
        defaultHeader.classList.add('wbo-stitch-hidden-header');
        // WHY: keep the header's own [data-wbo-fullscreen-btn] as the window-control anchor (it lives in a
        // display:none header, so nobody can tap it). The visible chrome no longer has a 最大化 button:
        // on phones it sat right under the thumb and kept firing by accident.
    }

    const root = modal.querySelector('[data-stitch-root]');
    let disposeStitchFoldTrace = attachFoldGestureTrace(root, {
        panel: 'stitch',
        matchTarget: (t) => {
            const groupToggle = t.closest('[data-group-toggle]');
            if (groupToggle) {
                return { kind: 'group-collapse', side: groupToggle.getAttribute('data-group-toggle'), el: groupToggle };
            }
            const expandBtn = t.closest('[data-toggle-expand]');
            if (expandBtn) {
                return { kind: 'entry-expand', side: expandBtn.getAttribute('data-toggle-expand'), el: expandBtn };
            }
            return null;
        },
        readDomState: (el) => {
            if (!(el instanceof Element)) return 'unknown';
            if (!el.isConnected) return 'detached';
            if (el.hasAttribute('data-group-toggle')) {
                const sec = el.closest('.wbo-stitch-group-sec');
                return sec?.classList.contains('is-collapsed') ? 'collapsed' : 'expanded';
            }
            if (el.hasAttribute('data-toggle-expand')) {
                const wrap = el.closest('.wbo-stitch-entry-wrap');
                return wrap?.classList.contains('is-expanded') ? 'expanded' : 'collapsed';
            }
            return 'unknown';
        },
    });

    // Keep the single-row filter strip's overflow hint in sync when the floating window is resized
    // (pointer resize never fires `window.resize`). Mask-only class toggle => no layout loop.
    let lastCompactRowMode = isCompactRowActions();
    if (typeof globalThis.ResizeObserver === 'function') {
        stripResizeObserver = new globalThis.ResizeObserver(() => {
            if (stripRaf) return;
            stripRaf = globalThis.requestAnimationFrame(() => {
                stripRaf = 0;
                if (!modal.isConnected) return;
                syncStatusStripOverflowHints();
                const nextCompact = isCompactRowActions();
                if (nextCompact !== lastCompactRowMode) {
                    lastCompactRowMode = nextCompact;
                    render({ preserveScroll: true });
                }
            });
        });
        stripResizeObserver.observe(modal);
    }

    // ---- Phone short-pane head ----
    // WHY: on phones the two panes are stacked and the user can drag one down to its 120px floor.
    // At that height the 3-row head ate the whole pane, so nothing was left for entries. Below
    // ~205px we fold 类型 / 语法告警 / 状态筛选 / 分组操作 into one 「工具」 popover and keep only
    // the book picker + search row, exactly like the manager's folded button rows.
    let paneResizeObserver = null;
    let paneRaf = 0;
    let deferredSyntaxTimer = 0;
    const PANE_COMPACT_MAX_H = 205;
    const PANE_TALL_ENTER_H = 360;
    const PANE_TALL_EXIT_H = 320;

    function syncPaneCompactHeads() {
        if (!root?.isConnected) return false;
        const vw = globalThis.innerWidth || document.documentElement?.clientWidth || 1024;
        const phone = vw <= 767;
        const panesWrap = root.querySelector('.wbo-stitch-panes');
        const wrapRect = panesWrap?.getBoundingClientRect?.();
        const wrapH = Math.max(0, Number(wrapRect?.height) || 0);
        const dividerH = Math.max(0, Number(root.querySelector('[data-split-handle]')?.getBoundingClientRect?.().height) || 0);
        let changed = false;
        for (const side of ['left', 'right']) {
            const pane = root.querySelector(`[data-stitch-pane="${side}"]`);
            if (!pane) continue;
            const rectH = Math.max(0, Number(pane.getBoundingClientRect?.().height) || 0);
            // WHY: derive tallness from the outer split container, never from a child textarea's
            // own height. A textarea height change must not feed back into this observer.
            let effectiveH = rectH;
            if (wrapH > 0) {
                if (phone) {
                    const ratio = side === 'left' ? state.splitRatio : 100 - state.splitRatio;
                    const availableH = wrapH - dividerH;
                    effectiveH = availableH > 0 ? availableH * (ratio / 100) : rectH;
                } else {
                    effectiveH = wrapH;
                }
            }
            const compact = phone ? (effectiveH > 0 && effectiveH < PANE_COMPACT_MAX_H) : false;
            const wasTall = pane.classList.contains('is-tall-pane');
            // Hysteresis: turn on above 360px, turn off below 320px; the band in-between
            // keeps the previous state so drag boundaries cannot oscillate.
            let tall = wasTall;
            if (compact) tall = false;
            else if (!wasTall && effectiveH > PANE_TALL_ENTER_H) tall = true;
            else if (wasTall && effectiveH < PANE_TALL_EXIT_H) tall = false;
            if (compact !== pane.classList.contains('is-head-compact')) {
                pane.classList.toggle('is-head-compact', compact);
                changed = true;
            }
            if (tall !== pane.classList.contains('is-tall-pane')) {
                pane.classList.toggle('is-tall-pane', tall);
                changed = true;
            }
            if (!compact && state.paneToolbox === side) {
                state.paneToolbox = null;
                cleanupBodyPortals();
            }
            if (!compact && state.compactFavMenuSide === side) {
                state.compactFavMenuSide = null;
                cleanupBodyPortals();
            }
        }
        return changed;
    }

    function ensurePaneResizeObserver() {
        if (typeof globalThis.ResizeObserver !== 'function') return;
        const wrap = root.querySelector('.wbo-stitch-panes');
        paneResizeObserver?.disconnect();
        if (!wrap) return;
        if (!paneResizeObserver) {
            paneResizeObserver = new globalThis.ResizeObserver(() => {
                if (paneRaf) return;
                paneRaf = globalThis.requestAnimationFrame(() => {
                    paneRaf = 0;
                    if (!root?.isConnected) return;
                    syncPaneCompactHeads();
                });
            });
        }
        paneResizeObserver.observe(wrap);
    }

    const DRAFT_SEP = '\u001f';
    const draftKeyFor = (side, kind, target, uid) => `${side}${DRAFT_SEP}${kind}${DRAFT_SEP}${target}${DRAFT_SEP}${uid}`;

    function captureNewEntryForm(onlySide = null) {
        const side = state.createEntrySide;
        if (!side || (onlySide && side !== onlySide)) return null;
        const form = root.querySelector('[data-create-entry-form=' + side + ']');
        if (!form) return null;
        const fields = readNewEntryFields(form);
        if (![fields.title, fields.content, fields.keys].some((value) => value?.trim())
            && (!fields.role || fields.role === 'system') && (!fields.trigger || fields.trigger === 'constant')) return null;
        return { side, kind: state[side + 'Kind'], target: state[side + 'Target'], fields };
    }

    const hasUnsavedDrafts = (onlySide = null) => {
        for (const [k, d] of state.draftEdits.entries()) {
            if (!d?.dirty) continue;
            if (!onlySide || d.side === onlySide || k.startsWith(`${onlySide}${DRAFT_SEP}`)) return true;
        }
        return Boolean(captureNewEntryForm(onlySide));
    };

    const clearDraftsForSide = (side) => {
        for (const [k, d] of [...state.draftEdits.entries()]) {
            if (d?.side === side || k.startsWith(`${side}${DRAFT_SEP}`)) state.draftEdits.delete(k);
        }
    };

    const confirmDiscardDirty = async (onlySide = null, actionLabel = '离开当前页面') => {
        if (!hasUnsavedDrafts(onlySide)) return true;
        const ok = await openConfirmDialog({
            title: '有未保存的编辑',
            message: `当前有未保存的条目修改，确认放弃修改并${actionLabel}吗？`,
            confirmText: '放弃修改',
            cancelText: '留下继续编辑',
            danger: true,
        });
        if (ok) {
            if (!onlySide || state.createEntrySide === onlySide) state.createEntrySide = null;
            if (onlySide) clearDraftsForSide(onlySide);
            else state.draftEdits.clear();
        }
        return ok;
    };

    function openThreeChoiceCloseDialog() {
        return new Promise((resolve) => {
            let settled = false;
            let dlgOverlay = null;
            const finish = (choice) => {
                if (settled) return;
                settled = true;
                document.removeEventListener('keydown', onEsc, true);
                if (dlgOverlay) closeSubModal({ overlay: dlgOverlay });
                resolve(choice);
            };
            const onEsc = (ev) => {
                if (ev.key === 'Escape') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    finish('cancel');
                }
            };
            const dirtyNames = [];
            for (const rec of session.drafts.values()) {
                if (rec?.dirty && rec.name) dirtyNames.push(rec.name);
            }
            const pendingInline = [...state.draftEdits.values()].filter((d) => d?.dirty).length;
            const detailParts = [];
            if (dirtyNames.length > 0) {
                detailParts.push(`${dirtyNames.length} 本：${dirtyNames.slice(0, 3).map((n) => `「${n}」`).join('、')}${dirtyNames.length > 3 ? ` 等` : ''}`);
            }
            if (pendingInline > 0) detailParts.push(`${pendingInline} 条正在编辑`);
            const dirtySummary = detailParts.length > 0
                ? `涉及 ${detailParts.join('；')}，关闭前要怎么处理？`
                : '当前有尚未保存的改动，关闭前要怎么处理？';
            const dlg = createSubModal('存在没有保存的修改', `
                <div class="wbo-confirm-body">
                    <p class="wbo-confirm-msg">${esc(dirtySummary)}</p>
                    <div class="wbo-stitch-close-3choice">
                        <button type="button" class="wbo-btn wbo-btn-danger-ghost" data-wbo-danger-role="secondary-discard" data-wbo-close-discard>放弃修改</button>
                        <div class="wbo-stitch-close-3choice-right">
                            <button type="button" class="wbo-btn" data-wbo-close-keep>保留草稿先关闭</button>
                            <button type="button" class="wbo-btn wbo-btn-primary" data-wbo-close-save>保存并关闭</button>
                        </div>
                    </div>
                </div>
            `, {
                stack: true,
                prompt: true,
                small: true,
                autoHeight: true,
                onCleanup: () => {
                    document.removeEventListener('keydown', onEsc, true);
                    if (!settled) {
                        settled = true;
                        resolve('cancel');
                    }
                },
            });
            dlgOverlay = dlg?.overlay || null;
            const dlgModal = dlg?.modal || null;
            if (!dlgModal) {
                resolve('cancel');
                return;
            }
            document.addEventListener('keydown', onEsc, true);
            dlgModal.querySelector('[data-wbo-close-save]')?.addEventListener('click', () => finish('save'));
            dlgModal.querySelector('[data-wbo-close-keep]')?.addEventListener('click', () => finish('keep'));
            dlgModal.querySelector('[data-wbo-close-discard]')?.addEventListener('click', () => finish('discard'));
        });
    }

    function commitOpenInlineEditsToDrafts(side, keys = null) {
        const pending = [...state.draftEdits].filter(([k]) => !keys || keys.has(k));
        if (conflictingStitchEdits(pending.map(([, draft]) => draft), side)) {
            return { ok: false, error: '同一条目有两份不同的修改，请先核对两侧草稿。' };
        }
        for (const [k, d] of pending) {
            const parts = String(k).split(DRAFT_SEP);
            const entrySide = d?.side ?? parts[0];
            if (!d?.dirty || (side && entrySide !== side)) continue;
            const kind = d?.kind ?? parts[1];
            const targetName = d?.targetName ?? parts[2];
            const uid = d?.uid ?? (parts.length >= 4 ? parts.slice(3).join(DRAFT_SEP) : '');
            if (!kind || !targetName || !uid) {
                return { ok: false, error: '有一条行内编辑缺少目标信息，已保留待编辑内容。' };
            }
            const rec = getDraftRecord(kind, targetName);
            if (!rec?.draftPayload) {
                return { ok: false, error: `无法找到「${targetName}」的草稿基线，已保留待编辑内容。` };
            }
            const patch = buildInlineDraftPatch(kind, d);
            const items = entrySide === 'left' ? state.leftItems : state.rightItems;
            const title = d.title?.trim() || items.find((entry) => String(entry.uid) === uid)?.title || uid;
            const label = d.content !== undefined ? `修改「${title}」正文` : `编辑「${title}」`;
            const res = mutateLoadedDraft(rec, kind, targetName, label, (payload) => applyDraftPatchEntry(kind, payload, uid, patch));
            if (!res?.ok) {
                return { ok: false, error: res?.error || `保存「${title}」的行内编辑失败，已保留待编辑内容。` };
            }
            state.draftEdits.delete(k);
        }
        return { ok: true };
    }

    function markActiveProjectDirty() {
        if (session.activeProjectId && !session.activeProjectDirty) {
            session.activeProjectDirty = true;
            syncProjectsChromeButton();
        }
    }

    async function saveSingleDraftToHost(kind, targetName) {
        const clean = String(targetName ?? '').trim();
        const key = stitchDraftKey(kind, clean);
        const rec = session.drafts.get(key);
        if (!rec?.draftPayload) return { ok: false, error: '未找到待保存的草稿' };
        const payload = rec.draftPayload;
        const pending = rec.pendingWbGroupAssigns || [];
        const res = await restoreTargetNativeSnapshotDirect(kind, clean, payload, { expectedBase: rec.basePayload });
        if (!res.ok) return res;
        if (kind === 'worldbook' && pending.length > 0) {
            for (const item of pending) {
                if (Array.isArray(item?.orderedGroupIds)) {
                    reorderWorldbookEntryGroups(clean, item.orderedGroupIds);
                } else if (item?.groupId && Array.isArray(item.uids) && item.uids.length > 0) {
                    assignWorldbookEntriesToGroup(clean, item.uids, item.groupId);
                }
            }
            rec.pendingWbGroupAssigns = (rec.pendingWbGroupAssigns || []).filter((item) => !pending.includes(item));
        }
        rec.basePayload = payload;
        rec.dirty = rec.draftPayload !== payload || rec.pendingWbGroupAssigns?.length > 0;
        // WHY: An undo snapshot taken before this save cannot restore the saved baseline.
        for (let i = session.undoStack.length - 1; i >= 0; i -= 1) {
            if (session.undoStack[i].targetKey === key) session.undoStack.splice(i, 1);
        }
        invalidateSideCaches(kind, clean);
        markActiveProjectDirty();
        return { ok: true };
    }

    function discardAllDirtyDrafts() {
        for (const [k, rec] of [...session.drafts.entries()]) {
            if (rec?.dirty) {
                if (rec.basePayload) {
                    rec.draftPayload = rec.basePayload;
                    rec.dirty = false;
                    rec.pendingWbGroupAssigns = [];
                } else {
                    session.drafts.delete(k);
                }
            }
        }
        session.undoStack.length = 0;
        state.createEntrySide = null;
        session.newEntryForm = null;
        state.draftEdits.clear();
        markActiveProjectDirty();
    }

    let closePending = false;
    const pendingSplitReads = new Map();
    const closeModal = () => {
        if (state.stitchBusy || closePending) return;
        if (state.inlineDiff && activeInlineDiffView?.isCloseProtected()) {
            activeInlineDiffView.guardDirty(() => closeModal());
            return;
        }
        if (hasAnyDirtyTargetDraft() || hasUnsavedDrafts()) {
            closePending = true;
            void openThreeChoiceCloseDialog().then(async (choice) => {
                if (disposed || choice === 'cancel') return;
                if (pendingSplitReads.size && (choice === 'keep' || choice === 'save')) {
                    await Promise.allSettled([...pendingSplitReads.values()]);
                    if (disposed) return;
                }
                if (choice === 'keep') {
                    const committed = commitOpenInlineEditsToDrafts();
                    if (!committed.ok) {
                        showToast('error', committed.error || '行内编辑无法进入草稿，已保留工作台。');
                        return;
                    }
                    syncStateToSession();
                    if (!disposeStitchModal()) return;
                    closeSubModal({ overlay, force: true });
                    return;
                }
                if (choice === 'discard') {
                    discardAllDirtyDrafts();
                    syncStateToSession();
                    if (!disposeStitchModal()) return;
                    closeSubModal({ overlay, force: true });
                    return;
                }
                if (choice === 'save') {
                    await runBusy(async () => {
                        const form = captureNewEntryForm();
                        if (form && !(await createEntryFromFields(form.side, form.fields))) return;
                        if (disposed) return;
                        const committed = commitOpenInlineEditsToDrafts();
                        if (!committed.ok) {
                            showToast('error', committed.error || '行内编辑无法进入草稿，已保留工作台。');
                            return;
                        }
                        const dirtyList = [...session.drafts.values()].filter((r) => r?.dirty);
                        let saved = 0;
                        for (const rec of dirtyList) {
                            const r = await saveSingleDraftToHost(rec.kind, rec.name);
                            if (disposed) return;
                if (!r.ok) {
                    showToast('error', r.error || `保存「${rec.name}」失败`);
                    if (saved > 0 && modal.isConnected) render({ preserveScroll: true });
                    return;
                }
                            saved += 1;
                        }
                        syncStateToSession();
                        if (saved > 0) showToast('success', `已保存 ${saved} 本修改到酒馆并关闭`);
                        if (!disposeStitchModal()) return;
                        closeSubModal({ overlay, force: true });
                    });
                }
            }).catch(() => {
                showToast('error', '保存草稿失败，请重试');
            }).finally(() => { closePending = false; });
            return;
        }
        syncStateToSession();
        if (!disposeStitchModal()) return;
        closeSubModal({ overlay, force: true });
    };

    const bridge = {
        loadWorldbookSmart(bookName) {
            if (!modal.isConnected) {
                if (_activeStitchBridge === bridge) _activeStitchBridge = null;
                return false;
            }
            const side = !state.leftTarget ? 'left' : (!state.rightTarget ? 'right' : 'left');
            const proceed = () => {
                state.inlineDiff = null;
                activeInlineDiffView?.destroy();
                activeInlineDiffView = null;
                void loadSide(side, bookName, { explicitKind: 'worldbook' });
            };
            if (state.inlineDiff && activeInlineDiffView?.isCloseProtected()) {
                activeInlineDiffView.guardDirty(proceed);
                return true;
            }
            proceed();
            return true;
        },
    };
    _activeStitchBridge = bridge;

    async function ensurePresetListLoaded() {
        if (state.presetListLoaded) return;
        state.presetListLoaded = true;
        const names = await fetchPresetNames({ signal: windowReads.signal });
        if (disposed) return;
        state.presetNames = [...new Set([...state.presetNames, ...names])].sort(compareZhCn);
        // WHY: A picker name list can be stale and must never unload either pane.
        refreshOpenPortalMenus();
    }

    function getPaneScrollKey(side) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const target = side === 'left' ? state.leftTarget : state.rightTarget;
        return `${kind}::${target || ''}`;
    }

    function savePaneScroll(side) {
        const listEl = root.querySelector(`[data-pane-list="${side}"]`);
        // WHY: The loading placeholder has scrollTop 0 before the stored list is restored.
        if (!listEl?.querySelector('[data-entry-wrap]')) return;
        const mem = side === 'left' ? state.leftScrollMem : state.rightScrollMem;
        const key = getPaneScrollKey(side);
        mem.set(key, listEl.scrollTop || 0);
        const anchors = side === 'left' ? state.leftScrollAnchors : state.rightScrollAnchors;
        const anchor = capturePaneListAnchor(listEl);
        if (anchor) anchors.set(key, anchor);
        else anchors.delete(key);
    }

    function capturePaneListAnchor(listEl) {
        if (!listEl) return null;
        const listRect = listEl.getBoundingClientRect();
        const candidates = listEl.querySelectorAll('[data-entry-uid], [data-group-id]');
        let best = null;
        for (const el of candidates) {
            const rect = el.getBoundingClientRect();
            if (!(rect.height > 0) || rect.bottom <= listRect.top + 0.5 || rect.top >= listRect.bottom - 0.5) continue;
            if (!best || rect.top < best.top) {
                const entryId = el.getAttribute('data-entry-uid');
                const groupId = el.getAttribute('data-group-id');
                best = {
                    top: rect.top,
                    kind: entryId !== null ? 'entry' : 'group',
                    id: String(entryId !== null ? entryId : groupId),
                    offset: rect.top - listRect.top,
                };
            }
        }
        if (!best) return null;
        const { top, ...anchor } = best;
        return anchor;
    }

    function restoreListScrollPosition(listEl, side, savedTop, savedAnchor) {
        if (!listEl) return;
        const key = getPaneScrollKey(side);
        const anchors = side === 'left' ? state.leftScrollAnchors : state.rightScrollAnchors;
        const anchor = savedAnchor || anchors.get(key) || null;
        if (anchor && anchor.id) {
            const attr = anchor.kind === 'entry' ? 'data-entry-uid' : 'data-group-id';
            const el = listEl.querySelector(`[${attr}="${cssAttrEscape(String(anchor.id))}"]`);
            if (el && el.getClientRects().length > 0) {
                const listRect = listEl.getBoundingClientRect();
                const currentOffset = el.getBoundingClientRect().top - listRect.top;
                const maxScroll = Math.max(0, (listEl.scrollHeight || 0) - (listEl.clientHeight || 0));
                const next = listEl.scrollTop + (currentOffset - Number(anchor.offset || 0));
                // Test/legacy viewports without live geometry report the anchor at its saved offset even
                // after a fresh DOM mount; in that case the numeric memory is the reliable fallback.
                const geometryMoved = Math.abs(currentOffset - Number(anchor.offset || 0)) > 0.5;
                if (geometryMoved || next > 0 || !(Number(savedTop) > 0)) {
                    listEl.scrollTop = Math.max(0, Math.min(maxScroll, next));
                    return;
                }
            }
        }
        const targetTop = Number.isFinite(savedTop) ? savedTop : (state[side + 'ScrollMem'].get(key) || 0);
        if (targetTop > 0) {
            const maxScroll = Math.max(0, (listEl.scrollHeight || 0) - (listEl.clientHeight || 0));
            listEl.scrollTop = maxScroll > 0 ? Math.min(targetTop, maxScroll) : targetTop;
        }
    }

    function restorePaneScroll(side) {
        const listEl = root.querySelector(`[data-pane-list="${side}"]`);
        if (!listEl) return;
        const savedTop = state[side + 'ScrollMem'].get(getPaneScrollKey(side)) || 0;
        restoreListScrollPosition(listEl, side, savedTop, null);
    }

    function captureScrollPositions(changedSide) {
        const leftList = root.querySelector('[data-pane-list="left"]');
        const rightList = root.querySelector('[data-pane-list="right"]');
        const captureSide = (side, listEl) => {
            const key = getPaneScrollKey(side);
            const mem = state[side + 'ScrollMem'];
            const anchors = state[side + 'ScrollAnchors'];
            if (changedSide === side) {
                return { top: mem.get(key) || 0, anchor: anchors.get(key) || null };
            }
            savePaneScroll(side);
            return {
                top: listEl ? (listEl.scrollTop || 0) : (mem.get(key) || 0),
                anchor: anchors.get(key) || null,
            };
        };
        const left = captureSide('left', leftList);
        const right = captureSide('right', rightList);
        return {
            leftTop: left.top,
            rightTop: right.top,
            leftAnchor: left.anchor,
            rightAnchor: right.anchor,
        };
    }

    function restoreScrollPositions(saved) {
        const leftList = root.querySelector('[data-pane-list="left"]');
        const rightList = root.querySelector('[data-pane-list="right"]');
        restoreListScrollPosition(
            leftList, 'left',
            saved && Number.isFinite(saved.leftTop) ? saved.leftTop : undefined,
            saved?.leftAnchor || null,
        );
        restoreListScrollPosition(
            rightList, 'right',
            saved && Number.isFinite(saved.rightTop) ? saved.rightTop : undefined,
            saved?.rightAnchor || null,
        );
    }

    function buildEntryActiveChecker(kind, groupConfig) {
        if (kind !== 'preset' || !groupConfig) {
            return (entry) => !(entry?.disabled !== undefined ? entry.disabled : entry?.disable);
        }
        const assignments = groupConfig.assignments && typeof groupConfig.assignments === 'object' ? groupConfig.assignments : {};
        const groupEnabled = new Map(
            (Array.isArray(groupConfig.groups) ? groupConfig.groups : []).map((g) => [String(g.id), g.enabled !== false]),
        );
        return (entry) => {
            const selfOff = entry?.disabled !== undefined ? Boolean(entry.disabled) : Boolean(entry?.disable);
            if (selfOff) return false;
            const gid = String(assignments[String(entry.uid)] ?? '').trim();
            if (gid && groupEnabled.has(gid) && groupEnabled.get(gid) === false) return false;
            return true;
        };
    }

function recomputeAlignment({ deferSyntax = false } = {}) {
    const left = prepareStitchEntryContent(state.leftRawEntries, paneContent.left, { skipSyntax: deferSyntax });
    const right = prepareStitchEntryContent(state.rightRawEntries, paneContent.right, { skipSyntax: deferSyntax });
        paneContent.left = left.content;
        paneContent.right = right.content;
        const aligned = alignWorldbookEntriesForStitch(state.leftRawEntries, state.rightRawEntries, {
            contentA: left.content, contentB: right.content,
        });
        state.leftItems = aligned.leftItems;
        state.rightItems = aligned.rightItems;
        state.summary = aligned.summary;
    if (deferSyntax) {
        state.leftSyntax = new Map();
        state.rightSyntax = new Map();
    } else {
        state.leftSyntax = reconcileCrossEntrySyntax(state.leftRawEntries, left.syntax, {
            isActiveFn: buildEntryActiveChecker(state.leftKind, state.leftGroupConfig),
        });
        state.rightSyntax = reconcileCrossEntrySyntax(state.rightRawEntries, right.syntax, {
            isActiveFn: buildEntryActiveChecker(state.rightKind, state.rightGroupConfig),
        });
    }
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
    updateChromeAuditDot();
}

function syncSyntaxIndicatorsLocally() {
    if (disposed || !modal?.isConnected || state.inlineDiff) return;
    for (const side of ['left', 'right']) {
        const syntaxSlot = root.querySelector(`[data-pane-syntax-slot="${side}"]`);
        if (syntaxSlot) {
            syntaxSlot.innerHTML = renderToolbarSyntaxBtnHtml(side);
            syntaxSlot.querySelector('[data-syntax-panel-toggle]')?.addEventListener('click', togglePaneSyntax);
        }
        syncPaneToolboxBadge(side);
        const list = root.querySelector(`[data-pane-list="${side}"]`);
        if (list) {
            const items = side === 'left' ? state.leftItems : state.rightItems;
            const byUid = new Map((items || []).map((entry) => [String(entry.uid), entry]));
            list.querySelectorAll('.wbo-stitch-inline-panel[data-inline-panel]').forEach((panel) => {
                const rawKey = String(panel.getAttribute('data-inline-panel') ?? '');
                const sep = rawKey.indexOf(':');
                const uid = sep >= 0 ? rawKey.slice(sep + 1) : '';
                const entry = byUid.get(uid);
                const nextHtml = entry ? renderInlineSyntaxBannerHtml(side, entry) : '';
                const existingBanner = panel.querySelector('.wbo-stitch-ie-warn-banner[data-jump-issue]');
                if (!nextHtml) {
                    existingBanner?.remove();
                    return;
                }
                const holder = document.createElement('div');
                holder.innerHTML = nextHtml;
                const nextBtn = holder.children[0];
                if (!nextBtn) return;
                nextBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    jumpToSyntaxIssue(nextBtn.getAttribute('data-jump-issue'), nextBtn.getAttribute('data-uid'));
                });
                if (existingBanner) existingBanner.replaceWith(nextBtn);
                else panel.prepend(nextBtn);
            });
        }
    }
    updateChromeAuditDot();
}

function cancelDeferredSyntaxScan() {
    if (!deferredSyntaxTimer) return;
    clearTimeout(deferredSyntaxTimer);
    deferredSyntaxTimer = 0;
}

function scheduleDeferredSyntaxScan() {
    cancelDeferredSyntaxScan();
    deferredSyntaxTimer = setTimeout(() => {
        deferredSyntaxTimer = 0;
        if (disposed || !modal.isConnected || state.inlineDiff) return;
        recomputeAlignment();
        syncSyntaxIndicatorsLocally();
    }, 160);
}

    function syncFavoritesPaneData(side) {
        const groupFilter = (side === 'left' ? state.leftTarget : state.rightTarget) || FAVORITE_GROUP_ALL;
        const entries = extractFavoriteEntriesForStitch(getSettings(), groupFilter, { contentMap: getFavoriteBodyLookup() });
        if (side === 'left') {
            state.leftRawEntries = entries;
            state.loadingLeft = false;
        } else {
            state.rightRawEntries = entries;
            state.loadingRight = false;
        }
    }

    function renderStitchWorldbookOptionsHtml(side, selectedVal, worldList) {
        const hasSyntheticVirtual = Boolean(selectedVal && isVirtualSide(side) && !worldList.includes(selectedVal));
        if (canVirtualizeGroupedSelect()) {
            const activeLabel = hasSyntheticVirtual ? `[临时] ${esc(selectedVal)}` : esc(selectedVal);
            return `<option value="">选择世界书</option>${selectedVal ? `<option value="${esc(selectedVal)}" data-wbo-real-name="${esc(selectedVal)}" selected>${activeLabel}</option>` : ''}`;
        }
        return `<option value="">选择世界书</option>${hasSyntheticVirtual ? `<option value="${esc(selectedVal)}" data-wbo-real-name="${esc(selectedVal)}" selected>[临时] ${esc(selectedVal)}</option>` : ''}${worldList.map((n) => `<option value="${esc(n)}" data-wbo-real-name="${esc(n)}"${n === selectedVal ? ' selected' : ''}>${esc(n)}</option>`).join('')}`;
    }

    function replaceSelectOptions(sel, nodes) {
        if (typeof sel.replaceChildren === 'function') {
            sel.replaceChildren(...nodes);
            return;
        }
        for (const child of [...(sel.childNodes || [])]) child.remove?.();
        for (const node of nodes) sel.appendChild(node);
    }

    function ensureNativeWorldbookSelectFallback(sel) {
        const names = allWorldNames();
        const selected = sel.value;
        const existingValues = new Set(Array.from(sel.options).map((o) => o.value));
        if (names.every((n) => existingValues.has(n))) return;
        const keep = Array.from(sel.options).filter((opt) => !opt.value || (opt.selected && !names.includes(opt.value)));
        const fullOpts = names.map((name) => {
            const opt = document.createElement('option');
            opt.value = opt.textContent = opt.dataset.wboRealName = name;
            return opt;
        });
        replaceSelectOptions(sel, [...keep, ...fullOpts]);
        sel.value = selected;
    }

    function mountStitchWorldbookSelect(sel) {
        try {
            attachGroupedSelectControl(sel, {
                placeholder: '选择世界书',
                collapseCharByDefault: false,
                diagnosticRole: 'stitch-picker',
                candidateSource: allWorldNames,
            });
            if (sel.dataset.wboGroupedControl === '1') {
                attachedSelects.add(sel);
            } else {
                ensureNativeWorldbookSelectFallback(sel);
            }
        } catch {
            ensureNativeWorldbookSelectFallback(sel);
        }
    }

    async function switchPickerTarget(side, sel) {
        const requested = sel.value;
        await loadSide(side, requested);
        if (disposed || !sel.isConnected || sel.value !== requested) return;
        const current = side === 'left' ? state.leftTarget : state.rightTarget;
        if (current !== requested) {
            sel.value = current || '';
            if (sel.dataset.wboGroupedControl === '1') {
                const keep = Array.from(sel.options).filter((opt) => !opt.value || opt.value === sel.value);
                replaceSelectOptions(sel, keep);
                sel.value = current || '';
            }
            attachedSelects.has(sel) && attachGroupedSelectControl(sel);
        }
    }

    async function loadSide(side, targetName, {
        explicitKind = null,
        skipDirtyCheck = false,
        restoring = false,
        preserveCollapsed = false,
        skipSaveScroll = false,
    } = {}) {
        const kind = explicitKind || (side === 'left' ? state.leftBrowseKind : state.rightBrowseKind);
        const clean = kind === 'favorites'
            ? (String(targetName ?? '').trim() || FAVORITE_GROUP_ALL)
            : String(targetName ?? '').trim();

        if (!clean && kind !== 'favorites') {
            // Do not wipe an already-loaded book/preset if user merely picked the placeholder option
            return;
        }
        if (!skipDirtyCheck && hasUnsavedDrafts(side) && !(await confirmDiscardDirty(side, '切换目标'))) {
            if (!disposed) render({ preserveScroll: true });
            return;
        }
        if (disposed) return;
        const committed = commitOpenInlineEditsToDrafts();
        if (!committed.ok) {
            showToast('error', committed.error || '行内编辑无法进入草稿，已保留当前栏。');
            return;
        }
        cancelDeferredSyntaxScan();
        const request = ++paneLoads[side];
        paneRead[side]?.abort();
        const controller = new AbortController();
        paneRead[side] = controller;
        if (state.createEntrySide === side) state.createEntrySide = null;
        clearDraftsForSide(side);
        if (!skipSaveScroll) savePaneScroll(side);

        const prevTarget = side === 'left' ? state.leftTarget : state.rightTarget;
        const prevKind = side === 'left' ? state.leftKind : state.rightKind;
        const sameLoadedTarget = prevKind === kind && prevTarget === clean;

        if (side === 'left') {
            state.leftKind = kind;
            state.leftBrowseKind = kind;
            state.leftTarget = clean;
            state.leftMemory[kind] = clean;
            state.leftSelected.clear();
            state.leftExpanded.clear();
            if (!sameLoadedTarget) {
                if (!preserveCollapsed) state.leftCollapsedGroups.clear();
                state.leftRawEntries = [];
            }
            state.leftGroupConfig = null;
            state.loadingLeft = kind !== 'favorites' && Boolean(clean);
        } else {
            state.rightKind = kind;
            state.rightBrowseKind = kind;
            state.rightTarget = clean;
            state.rightMemory[kind] = clean;
            state.rightSelected.clear();
            state.rightExpanded.clear();
            if (!sameLoadedTarget) {
                if (!preserveCollapsed) state.rightCollapsedGroups.clear();
                state.rightRawEntries = [];
            }
            state.rightGroupConfig = null;
            state.loadingRight = kind !== 'favorites' && Boolean(clean);
        }
        if (!restoring && !sameLoadedTarget) markActiveProjectDirty();
        if (!sameLoadedTarget) recomputeAlignment();
        syncStateToSession();
        // Switching away from a clean book must not keep its full payload resident until exit.
        releaseCleanStitchSnapshots(session);

        if (kind === 'favorites') {
            const curSettings = getSettings();
            const favList = Array.isArray(curSettings?.favoriteEntries) ? curSettings.favoriteEntries : [];
            const hasFavs = favList.length > 0;
            const needsInlineMigration = hasFavs && hasInlineFavoriteContent(curSettings);
            const missingBodyWithoutCache = hasFavs && !isFavoriteStoreLoaded() && favList.some((f) => typeof f?.content !== 'string');
            if (missingBodyWithoutCache) {
                if (side === 'left') state.loadingLeft = true;
                else state.loadingRight = true;
                refreshPaneDom(side);
            } else {
                syncFavoritesPaneData(side);
                const deferSyntax = state.leftRawEntries.length + state.rightRawEntries.length >= 100;
                recomputeAlignment({ deferSyntax });
                refreshPaneDom(side);
                restorePaneScroll(side);
                if (deferSyntax) scheduleDeferredSyntaxScan();
            }
            if (hasFavs && (!isFavoriteStoreLoaded() || needsInlineMigration)) {
                const migRes = await ensureFavoriteStoreLoadedAndMigrated(curSettings, { signal: controller.signal });
                if (disposed || controller.signal.aborted || paneLoads[side] !== request) return;
                if (!migRes.ok) {
                    showToast('warning', migRes.error || '收藏正文迁移写入失败，已保留原内容');
                }
                syncFavoritesPaneData(side);
                const deferSyntax = state.leftRawEntries.length + state.rightRawEntries.length >= 100;
                recomputeAlignment({ deferSyntax });
                refreshPaneDom(side);
                restorePaneScroll(side);
                if (deferSyntax) scheduleDeferredSyntaxScan();
            }
            return;
        }

        refreshPaneDom(side);

        // 临时载入的 JSON（仅对比，不写盘）：直接用内存快照，不读宿主
        const dKey = stitchDraftKey(kind, clean);
        const virtual = state.virtualTargets.get(dKey);
        if (virtual) {
            if (side === 'left') {
                state.loadingLeft = false;
                state.leftRawEntries = virtual.entries;
                state.leftGroupConfig = virtual.groupConfig || null;
                if (!isLowMemMobile()) state.leftCache[kind] = { target: clean, entries: virtual.entries, groupConfig: virtual.groupConfig || null };
            } else {
                state.loadingRight = false;
                state.rightRawEntries = virtual.entries;
                state.rightGroupConfig = virtual.groupConfig || null;
                if (!isLowMemMobile()) state.rightCache[kind] = { target: clean, entries: virtual.entries, groupConfig: virtual.groupConfig || null };
            }
        const deferSyntax = state.leftRawEntries.length + state.rightRawEntries.length >= 100;
        recomputeAlignment({ deferSyntax });
        refreshPaneDom(side);
        restorePaneScroll(side);
        if (deferSyntax) scheduleDeferredSyntaxScan();
        return;
        }

        let rec = session.drafts.get(dKey);
        let loadOk = true;
        if (!rec || !rec.dirty || !rec.draftPayload) {
            const snap = await captureTargetNativeSnapshot(kind, clean, { signal: controller.signal });
            if (disposed || controller.signal.aborted || paneLoads[side] !== request) return;
            const latest = session.drafts.get(dKey);
            if (latest?.dirty) {
                rec = latest;
            } else if (!snap || typeof snap !== 'object') {
                loadOk = false;
            } else {
                rec = {
                    kind,
                    name: clean,
                    // WHY: captureTargetNativeSnapshot already returns a fresh detached clone and every mutator clones copy-on-write.
                    basePayload: snap,
                    draftPayload: snap,
                    dirty: false,
                    pendingWbGroupAssigns: [],
                };
                session.drafts.set(dKey, rec);
            }
        }

        const projected = loadOk && rec?.draftPayload
            ? extractEntriesFromDraftPayload(kind, clean, rec.draftPayload, rec.pendingWbGroupAssigns)
            : { entries: [], groupConfig: null };

        if (side === 'left') {
            state.loadingLeft = false;
            state.leftRawEntries = projected.entries;
            state.leftGroupConfig = projected.groupConfig || null;
                if (loadOk && !isLowMemMobile()) state.leftCache[kind] = { target: clean, entries: projected.entries, groupConfig: projected.groupConfig || null };
        } else {
            state.loadingRight = false;
            state.rightRawEntries = projected.entries;
            state.rightGroupConfig = projected.groupConfig || null;
                if (loadOk && !isLowMemMobile()) state.rightCache[kind] = { target: clean, entries: projected.entries, groupConfig: projected.groupConfig || null };
        }
        if (!loadOk) {
            if (kind === 'preset' && restoring && !(await fetchPresetNames({ signal: controller.signal })).includes(clean)) {
                if (disposed || paneLoads[side] !== request) return;
                state[side + 'Target'] = '';
                state[side + 'Memory'][kind] = '';
                syncStateToSession();
            } else {
                if (disposed || paneLoads[side] !== request) return;
                showToast('error', `读取「${clean}」失败`);
            }
        }
        const deferSyntax = state.leftRawEntries.length + state.rightRawEntries.length >= 100;
        recomputeAlignment({ deferSyntax });
        const savedForm = session.newEntryForm;
        const resumeForm = loadOk && !state.createEntrySide && savedForm?.side === side
            && savedForm.kind === kind && savedForm.target === clean;
        if (resumeForm) state.createEntrySide = side;
        refreshPaneDom(side);
        if (resumeForm) {
            // WHY: Rehydrate only after the exact target finishes loading, never on a different book.
            restoreNewEntryFields(root.querySelector('[data-create-entry-form=' + side + ']'), savedForm.fields);
            session.newEntryForm = null;
        }
        restorePaneScroll(side);
        if (deferSyntax) scheduleDeferredSyntaxScan();
        handlePostSideLoadHooks(side);
    }

    function handlePostSideLoadHooks(side) {
        if (!modal.isConnected || disposed) return;
        if (side === 'left' && state.pendingFocusLeftUid && !state.loadingLeft) {
            const targetUid = state.pendingFocusLeftUid;
            const hit = state.leftItems.find((e) => String(e.uid) === targetUid);
            state.pendingFocusLeftUid = '';
            if (hit) {
                state.leftExpanded.add(String(hit.uid));
                render({ preserveScroll: true, changedSide: 'left' });
                requestAnimationFrame(() => {
                    if (!modal.isConnected) return;
                    const wrap = root.querySelector(`[data-entry-wrap="left"][data-entry-uid="${cssAttrEscape(String(hit.uid))}"]`);
                    const listEl = root.querySelector('[data-pane-list="left"]');
                    if (wrap && listEl) {
                        scrollWithinContainer(listEl, wrap, { block: 'center', behavior: 'auto' });
                        const row = wrap.querySelector('.wbo-stitch-entry-row');
                        if (row) {
                            row.classList.add('is-jump-highlight');
                            setTimeout(() => row.classList.remove('is-jump-highlight'), 1800);
                        }
                    }
                });
            }
        }
        const shouldOpenCompare = !state.loadingLeft
            && !state.loadingRight
            && Boolean(state.leftTarget)
            && Boolean(state.rightTarget)
            && (state.pendingCompareDirect || (side === 'right' && state.awaitingRightPickForCompare));
        if (shouldOpenCompare) {
            state.pendingCompareDirect = false;
            state.awaitingRightPickForCompare = false;
            const firstDiff = state.leftItems.find((e) => e.stitchStatus === 'modified')
                || state.leftItems[0]
                || state.rightItems[0];
            if (firstDiff) {
                const openSide = state.leftItems.includes(firstDiff) ? 'left' : 'right';
                openEntryInFullDiff(openSide, String(firstDiff.uid), { explicit: false });
            }
        }
    }

    async function switchSideKind(side, nextKind) {
        const kind = nextKind === 'preset' ? 'preset' : (nextKind === 'favorites' ? 'favorites' : 'worldbook');
        const curBrowse = side === 'left' ? state.leftBrowseKind : state.rightBrowseKind;
        const curLoadedKind = side === 'left' ? state.leftKind : state.rightKind;
        const curLoadedTarget = side === 'left' ? state.leftTarget : state.rightTarget;
        if (kind === curBrowse && kind === curLoadedKind) return;
        if (hasUnsavedDrafts(side) && !(await confirmDiscardDirty(side, '切换来源类型'))) return;
        if (disposed) return;
        const committed = commitOpenInlineEditsToDrafts();
        if (!committed.ok) {
            showToast('error', committed.error || '行内编辑无法进入草稿，已保留当前栏。');
            return;
        }
        const switchRequest = ++paneLoads[side];
        paneRead[side]?.abort();
        paneRead[side] = null;
        if (state.createEntrySide === side) state.createEntrySide = null;
        clearDraftsForSide(side);

        savePaneScroll(side);

        const mem = side === 'left' ? state.leftMemory : state.rightMemory;
        const cache = side === 'left' ? state.leftCache : state.rightCache;

        // Snapshot current loaded book/preset into per-pane memory & cache before switching away
        if ((curLoadedKind === 'worldbook' || curLoadedKind === 'preset') && curLoadedTarget) {
            mem[curLoadedKind] = curLoadedTarget;
            if (!isLowMemMobile()) {
                cache[curLoadedKind] = {
                    target: curLoadedTarget,
                    entries: side === 'left' ? state.leftRawEntries : state.rightRawEntries,
                    groupConfig: side === 'left' ? state.leftGroupConfig : state.rightGroupConfig,
                };
            }
        }

        // 1. Switching to 收藏库: ALWAYS default to 全部收藏 so users see all favorites immediately
        if (kind === 'favorites') {
            mem.favorites = FAVORITE_GROUP_ALL;
            await loadSide(side, FAVORITE_GROUP_ALL, { explicitKind: 'favorites', skipDirtyCheck: true });
            return;
        }

        // 2. Switching to 世界书 or 预设: restore remembered selection seamlessly if present
        const remembered = mem[kind] || '';
        if (remembered) {
            const cached = cache[kind];
            if (cached && cached.target === remembered) {
                // WHY: cached UI entries alone are not a draft record. Recreate the backing
                // snapshot before showing the cached pane, otherwise an inline edit made after
                // switching back has no draftPayload and is silently skipped on save/close.
                releaseCleanStitchSnapshots(session);
                const snapshotRec = await ensureInitialSnapshot(kind, remembered);
                if (disposed || paneLoads[side] !== switchRequest) return;
                if (!snapshotRec?.draftPayload) {
                    await loadSide(side, remembered, { explicitKind: kind, skipDirtyCheck: true });
                    if (kind === 'preset') await ensurePresetListLoaded();
                    return;
                }
                let resolvedEntries = cached.entries;
                let resolvedGroupConfig = cached.groupConfig;
                if (snapshotRec.dirty) {
                    const projected = extractEntriesFromDraftPayload(
                        kind,
                        remembered,
                        snapshotRec.draftPayload,
                        snapshotRec.pendingWbGroupAssigns,
                    );
                    resolvedEntries = projected.entries;
                    resolvedGroupConfig = projected.groupConfig || null;
                    if (!isLowMemMobile()) {
                        cache[kind] = {
                            target: remembered,
                            entries: resolvedEntries,
                            groupConfig: resolvedGroupConfig,
                        };
                    }
                }
                if (side === 'left') {
                    state.leftKind = kind;
                    state.leftBrowseKind = kind;
                    state.leftTarget = remembered;
                    state.leftRawEntries = resolvedEntries;
                    state.leftGroupConfig = resolvedGroupConfig || null;
                    state.loadingLeft = false;
                    state.leftSelected.clear();
                    state.leftExpanded.clear();
                } else {
                    state.rightKind = kind;
                    state.rightBrowseKind = kind;
                    state.rightTarget = remembered;
                    state.rightRawEntries = resolvedEntries;
                    state.rightGroupConfig = resolvedGroupConfig || null;
                    state.loadingRight = false;
                    state.rightSelected.clear();
                    state.rightExpanded.clear();
                }
                recomputeAlignment();
                refreshPaneDom(side);
                restorePaneScroll(side);
                if (kind === 'preset') await ensurePresetListLoaded();
                return;
            }
            await loadSide(side, remembered, { explicitKind: kind, skipDirtyCheck: true });
            if (kind === 'preset') await ensurePresetListLoaded();
            return;
        }

        // 3. No remembered target for `kind`:
        //    - If currently viewing 收藏库, switch to empty state of `kind`
        //    - If currently viewing another loaded book/preset, keep it visible while browsing dropdown
        //      and update ONLY the kind toggle + selector in place (zero full-pane DOM wipe/flash).
        const keepLoadedContent = curLoadedKind !== 'favorites';
        if (side === 'left') {
            state.leftBrowseKind = kind;
            if (!keepLoadedContent) {
                state.leftKind = kind;
                state.leftTarget = '';
                state.leftRawEntries = [];
                state.leftGroupConfig = null;
            }
        } else {
            state.rightBrowseKind = kind;
            if (!keepLoadedContent) {
                state.rightKind = kind;
                state.rightTarget = '';
                state.rightRawEntries = [];
                state.rightGroupConfig = null;
            }
        }
        if (keepLoadedContent) {
            syncSideBrowseControlsInPlace(side);
            if (kind === 'preset') await ensurePresetListLoaded();
            return;
        }
        state[side === 'left' ? 'loadingLeft' : 'loadingRight'] = false;
        releaseCleanStitchSnapshots(session);
        recomputeAlignment();
        refreshPaneDom(side);
        restorePaneScroll(side);
        if (kind === 'preset') await ensurePresetListLoaded();
    }

    function filterEntriesForPane(items, query, { onlyEnabled = false, statusFilter = 'all' } = {}) {
        const needle = String(query ?? '').trim().toLowerCase();
        return items.filter((item) => {
            if (onlyEnabled && (item.disabled === true || item.disable === true)) return false;
            if (statusFilter !== 'all' && item.stitchStatus !== statusFilter) return false;
            if (!needle) return true;
            const haystack = `${item.title || ''} ${Array.isArray(item.keys) ? item.keys.join(' ') : ''} ${item.content || ''} ${item.sourceName || ''}`;
            return matchesSearchTerms(haystack, needle);
        });
    }

    function syncFavoriteStarsInPane(side) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = String((side === 'left' ? state.leftTarget : state.rightTarget) ?? '').trim();
        if ((kind !== 'worldbook' && kind !== 'preset') || !targetName) return;
        const pane = root.querySelector(`[data-stitch-pane="${side}"]`);
        if (!pane) return;
        const settings = getSettings();
        const normalizedKind = kind === 'preset' ? 'preset' : 'worldbook';
        const starredKeys = new Set(
            (Array.isArray(settings.favoriteEntries) ? settings.favoriteEntries : [])
                .filter((f) => (f?.sourceKind === 'preset' ? 'preset' : 'worldbook') === normalizedKind
                    && String(f?.sourceName ?? '').trim() === targetName)
                .map((f) => String(f?.sourceUid ?? '').trim()),
        );
        pane.querySelectorAll('[data-entry-star]').forEach((starBtn) => {
            const uidKey = String(starBtn.getAttribute('data-uid') ?? '').trim();
            const starred = starredKeys.has(uidKey);
            if (starBtn.classList.contains('is-starred') === starred) return;
            starBtn.classList.toggle('is-starred', starred);
            starBtn.setAttribute('aria-pressed', starred ? 'true' : 'false');
            starBtn.title = starred ? '取消收藏' : '收藏此条目';
            starBtn.innerHTML = wboIcon('star', 14, { filled: starred });
        });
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
    }

/** Bottom-floating 4s undo bar for one-tap un-favorite. */
function refreshFavUndoToastDom() {
    root.querySelectorAll('.wbo-stitch-fav-undo').forEach((el) => el.remove());
    if (!state.favUndo) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = renderFavUndoToastHtml();
    const toast = tmp.firstElementChild;
    if (!toast) return;
    root.appendChild(toast);
    toast.querySelector('[data-fav-undo]')?.addEventListener('click', handleUndoUnfavorite);
}

function closeFavPickerDom() {
    state.favPicker = null;
    unregisterFavPopover();
    root.querySelectorAll('[data-stitch-fav-picker]').forEach((el) => el.remove());
}

    function syncFavPickerSelection(pickerEl, nextGid) {
        pickerEl?.querySelectorAll('[data-fav-picker-group]').forEach((pill) => {
            const active = String(pill.getAttribute('data-fav-picker-group') || '') === String(nextGid ?? '');
            pill.classList.toggle('is-active', active);
            const label = pill.querySelector('span:last-child')?.textContent || '';
            pill.innerHTML = `${active ? `<span class="wbo-stitch-fav-picker-check" aria-hidden="true">${wboIcon('check', 11, { strokeWidth: 2.4 })}</span>` : ''}<span>${esc(label)}</span>`;
        });
    }

    /** Open or rebind only the favorite-group popover; both panes keep their DOM and listeners. */
    function mountFavPickerLocal() {
        unregisterFavPopover();
        root.querySelectorAll('[data-stitch-fav-picker]').forEach((el) => el.remove());
        if (!state.favPicker || disposed || !modal.isConnected || state.inlineDiff) return;
        const tmp = document.createElement('div');
        tmp.innerHTML = renderFavPickerPopoverHtml();
        const picker = tmp.querySelector('[data-stitch-fav-picker]');
        if (!picker) return;
        const panes = root.querySelector('.wbo-stitch-panes');
        if (panes) panes.before(picker);
        else root.appendChild(picker);
        positionFavPicker();
        bindFavPickerEvents(picker);
    }

function showFavUndoToast(message, record, index) {
        if (state.favUndo?.timer) clearTimeout(state.favUndo.timer);
    const timer = setTimeout(() => {
        if (!state.favUndo) return;
        state.favUndo = null;
        refreshFavUndoToastDom();
        }, 4000);
        timer?.unref?.();
    state.favUndo = { record, index, message, timer };
    refreshFavUndoToastDom();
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
            void syncFavoriteStoreWithSettings(settings).then((syncRes) => {
                if (!syncRes.ok) {
                    showToast('warning', syncRes.error || '恢复收藏正文写入失败，已保留原内容');
                }
            });
        }
    state.favUndo = null;
    refreshFavUndoToastDom();
    showToast('success', '已恢复收藏');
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
            const prevRec = idx >= 0 ? settings.favoriteEntries[idx] : null;
            const removedBody = prevRec ? resolveFavoriteBody(prevRec, getFavoriteBodyLookup()) : String(entry.content ?? '');
            const res = removeFavoriteEntryById(settings, uid);
            if (!res.ok) return;
            saveSettings();
            window.dispatchEvent(new Event('wbo:favorites-changed'));
            void syncFavoriteStoreWithSettings(settings, { persistIndexOnSuccess: false });
            showFavUndoToast(`已移出收藏库「${entry.title || '(无标题)'}」`, { ...res.removed, content: removedBody }, idx);
            return;
        }

        const prevIdx = Array.isArray(settings.favoriteEntries)
            ? settings.favoriteEntries.findIndex((f) => f.sourceKind === kind && f.sourceName === targetName && String(f.sourceUid) === String(entry.uid))
            : -1;
        const prevFavRec = prevIdx >= 0 ? settings.favoriteEntries[prevIdx] : null;
        const prevFavBody = prevFavRec ? resolveFavoriteBody(prevFavRec, getFavoriteBodyLookup()) : '';
        const res = toggleFavoriteEntry(settings, {
            sourceKind: kind,
            sourceName: targetName,
            entry,
        });
        if (!res.ok) return;
        saveSettings();
        window.dispatchEvent(new Event('wbo:favorites-changed'));
        if (res.starred) {
            void syncFavoriteStoreWithSettings(settings).then((syncRes) => {
                if (!syncRes.ok) {
                    showToast('warning', syncRes.error || '收藏正文写入内部世界书失败，已保留原内容');
                }
            });
        } else {
            void syncFavoriteStoreWithSettings(settings, { persistIndexOnSuccess: false });
        }

        // Update star button in place -> ZERO scrollTop jump
        if (starBtn) {
            starBtn.classList.toggle('is-starred', res.starred);
            starBtn.setAttribute('aria-pressed', res.starred ? 'true' : 'false');
            starBtn.title = res.starred ? '取消收藏（仅移出收藏库）' : '收藏此条目';
            starBtn.innerHTML = wboIcon('star', 14, { filled: res.starred });
        }

        if (res.starred && res.favorite?.id) {
            // 未收藏 → 收藏：弹出轻量分组浮层（不选则留未分组）
            clearOpenMenuStates('favPicker');
            cleanupBodyPortals();
            state.favPicker = {
                favId: res.favorite.id,
                entryTitle: entry.title || '(无标题)',
                groupId: res.favorite.groupId || '',
                side,
                anchor,
            };
        } else if (res.removed) {
            if (state.favPicker && state.favPicker.favId === res.removed.id) state.favPicker = null;
            const idx = prevIdx >= 0 ? prevIdx : (Array.isArray(settings.favoriteEntries) ? settings.favoriteEntries.length : 0);
            showFavUndoToast(`已取消收藏「${entry.title || '(无标题)'}」`, { ...res.removed, content: prevFavBody }, idx);
            // showFavUndoToast already renders; still refresh favorites pane below
        }

    if (state.favPicker) mountFavPickerLocal();
}

    /** 收藏库卡片内的分组标签：点击弹出分组选择器 */
    function openFavPickerForFavorite(side, favId, anchorEl) {
        const settings = getSettings();
        const rec = (settings.favoriteEntries || []).find((f) => f.id === favId);
        if (!rec) return;
        const r = anchorEl?.getBoundingClientRect?.();
        clearOpenMenuStates('favPicker');
        cleanupBodyPortals();
        state.favPicker = {
            favId,
            entryTitle: rec.title || '(无标题)',
            groupId: rec.groupId || '',
            side,
            removable: true,
            anchor: r ? { top: r.top, bottom: r.bottom, right: r.right, left: r.left } : null,
        };
        mountFavPickerLocal();
    }

    /** 世界书 / 预设多选批量收藏并直接弹出分组选择器（不切走对侧栏） */
    function handleBatchFavoriteEntries(side, uids, anchorEl) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = String(side === 'left' ? state.leftTarget : state.rightTarget || '').trim();
        if (kind === 'favorites' || !targetName) return;
        const cleanUids = [...new Set((uids || []).map((u) => String(u)))];
        if (cleanUids.length === 0) return;

        const items = side === 'left' ? state.leftItems : state.rightItems;
        const byUid = new Map(items.map((e) => [String(e.uid), e]));
        const settings = getSettings();
        const favIds = [];
        const groupIds = [];
        let firstTitle = '';
        for (const u of cleanUids) {
            const entry = byUid.get(u);
            if (!entry) continue;
            const res = upsertFavoriteEntrySnapshot(settings, {
                sourceKind: kind,
                sourceName: targetName,
                entry,
            });
            if (res.ok && res.favorite?.id) {
                favIds.push(res.favorite.id);
                groupIds.push(String(res.favorite.groupId || ''));
                if (!firstTitle) firstTitle = res.favorite.title || entry.title || '(无标题)';
            }
        }
        if (favIds.length === 0) return;

        saveSettings();
        window.dispatchEvent(new Event('wbo:favorites-changed'));
        void syncFavoriteStoreWithSettings(settings).then((syncRes) => {
            if (!syncRes.ok) {
                showToast('warning', syncRes.error || '批量收藏正文写入失败，已保留原内容');
            }
        });
        if (side === 'left') state.leftSelected.clear();
        else state.rightSelected.clear();

        const uniqueGroups = [...new Set(groupIds)];
        const commonGroupId = uniqueGroups.length === 1 ? uniqueGroups[0] : null;
        const r = anchorEl?.getBoundingClientRect?.() || null;
        clearOpenMenuStates('favPicker');
        cleanupBodyPortals();
        state.favPicker = {
            favId: favIds[0],
            favIds,
            entryTitle: favIds.length > 1 ? `已选 ${favIds.length} 条` : firstTitle,
            groupId: commonGroupId,
            side,
            removable: false,
            anchor: r ? { top: r.top, bottom: r.bottom, right: r.right, left: r.left } : null,
        };
        updatePaneSelectionSlot(side);
        mountFavPickerLocal();
    }

    /** 收藏库多选底栏：批量将已选收藏移入指定或新建分组 */
    function handleBatchMoveFavoriteGroup(side, favIds, anchorEl) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        if (kind !== 'favorites') return;
        const cleanIds = [...new Set((favIds || []).map((id) => String(id ?? '').trim()).filter(Boolean))];
        if (cleanIds.length === 0) return;

        const settings = getSettings();
        const byId = new Map((Array.isArray(settings.favoriteEntries) ? settings.favoriteEntries : []).map((f) => [String(f.id), f]));
        const groupIds = [];
        let firstTitle = '';
        for (const id of cleanIds) {
            const rec = byId.get(id);
            if (!rec) continue;
            groupIds.push(String(rec.groupId || ''));
            if (!firstTitle) firstTitle = rec.title || '(无标题)';
        }
        if (groupIds.length === 0) return;

        const uniqueGroups = [...new Set(groupIds)];
        const commonGroupId = uniqueGroups.length === 1 ? uniqueGroups[0] : null;
        const r = anchorEl?.getBoundingClientRect?.() || null;
        clearOpenMenuStates('favPicker');
        cleanupBodyPortals();
        state.favPicker = {
            mode: 'move',
            favId: cleanIds[0],
            favIds: cleanIds,
            entryTitle: cleanIds.length > 1 ? `已选 ${cleanIds.length} 条` : firstTitle,
            groupId: commonGroupId,
            side,
            removable: false,
            clearSelectionOnCommit: true,
            closeOnCommit: true,
            anchor: r ? { top: r.top, bottom: r.bottom, right: r.right, left: r.left } : null,
        };
        mountFavPickerLocal();
    }

    async function handleCreateFavoriteGroup(side) {
        const name = await openInlineTextPrompt({
            title: '新建收藏分组',
            label: '输入收藏分组名称（如「常用文风」「防抢话规则」「通用补丁」）：',
            placeholder: '例如：常用文风',
            confirmText: '新建分组',
        });
        if (disposed || !name || !String(name).trim()) return;
        const settings = getSettings();
        const res = addFavoriteEntryGroup(settings, name);
        if (!res.ok) {
            showToast('error', res.error || '新建收藏分组失败');
            return;
        }
        saveSettings();
        window.dispatchEvent(new Event('wbo:favorites-changed'));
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
            initialValue: group.name,
            placeholder: group.name,
            confirmText: '确认重命名',
        });
        if (disposed || !nextName || !String(nextName).trim()) return;
        const res = renameFavoriteEntryGroup(settings, groupId, nextName);
        if (!res.ok) {
            showToast('error', res.error || '重命名失败');
            return;
        }
        saveSettings();
        window.dispatchEvent(new Event('wbo:favorites-changed'));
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
        window.dispatchEvent(new Event('wbo:favorites-changed'));
        void loadSide(side, FAVORITE_GROUP_ALL);
    }

    /** 临时载入的 JSON 只允许看/对比，不允许写回酒馆（它根本没有对应的宿主文件） */
    function isVirtualSide(side) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const name = String((side === 'left' ? state.leftTarget : state.rightTarget) ?? '');
        return state.virtualTargets.has(`${kind}::${name}`);
    }

    function guardVirtualWrite(side, label = '此操作') {
        if (!isVirtualSide(side)) return false;
        showToast('info', `临时载入的 JSON 仅用于对比，不能${label}`);
        return true;
    }

    async function runBusy(fn) {
        if (state.stitchBusy) return null;
        state.stitchBusy = true;
        updateCapsuleState();
        try {
            return await fn();
        } finally {
            state.stitchBusy = false;
            if (modal.isConnected) updateCapsuleState();
        }
    }

    const _inFlightSnapshots = new Map();

    async function ensureInitialSnapshot(kind, targetName) {
        if (kind !== 'worldbook' && kind !== 'preset') return null;
        const clean = String(targetName ?? '').trim();
        if (!clean) return null;
        const key = stitchDraftKey(kind, clean);
        if (state.virtualTargets.has(key)) return null;
        const existing = session.drafts.get(key);
        if (existing?.draftPayload) return existing;
        if (_inFlightSnapshots.has(key)) return await _inFlightSnapshots.get(key);
        const promise = (async () => {
            const snap = await captureTargetNativeSnapshot(kind, clean, { signal: windowReads.signal });
            if (disposed) return null;
            const latest = session.drafts.get(key);
            if (latest?.draftPayload) return latest;
            if (snap && typeof snap === 'object') {
                const rec = {
                    kind,
                    name: clean,
                    basePayload: snap,
                    draftPayload: snap,
                    dirty: false,
                    pendingWbGroupAssigns: [],
                };
                session.drafts.set(key, rec);
                return rec;
            }
            return null;
        })();
        _inFlightSnapshots.set(key, promise);
        try {
            return await promise;
        } finally {
            if (_inFlightSnapshots.get(key) === promise) {
                _inFlightSnapshots.delete(key);
            }
        }
    }

    function pushUndoRecord(record) {
        if (!record) return;
        return recordStitchUndo(session.undoStack, record, isLowMemMobile() ? 5 : 25);
    }

    function invalidateSideCaches(kind, targetName) {
        const clean = String(targetName ?? '').trim();
        if (!clean || (kind !== 'worldbook' && kind !== 'preset')) return;
        if (state.leftCache[kind]?.target === clean) state.leftCache[kind] = null;
        if (state.rightCache[kind]?.target === clean) state.rightCache[kind] = null;
    }

    function refreshPanesForTarget(kind, targetName) {
        const key = stitchDraftKey(kind, targetName);
        const rec = session.drafts.get(key);
        if (!rec?.draftPayload) return;
        const projected = extractEntriesFromDraftPayload(kind, targetName, rec.draftPayload, rec.pendingWbGroupAssigns);
        if (state.leftKind === kind && state.leftTarget === targetName) {
            state.leftRawEntries = projected.entries;
            state.leftGroupConfig = projected.groupConfig || null;
                if (!isLowMemMobile()) state.leftCache[kind] = { target: targetName, entries: projected.entries, groupConfig: projected.groupConfig || null };
        }
        if (state.rightKind === kind && state.rightTarget === targetName) {
            state.rightRawEntries = projected.entries;
            state.rightGroupConfig = projected.groupConfig || null;
                if (!isLowMemMobile()) state.rightCache[kind] = { target: targetName, entries: projected.entries, groupConfig: projected.groupConfig || null };
        }
        recomputeAlignment();
    }

    async function applyTargetDraftMutation(kind, targetName, label, mutatorFn, toggleKey = null) {
        const rec = await ensureInitialSnapshot(kind, targetName);
        if (!rec?.draftPayload) {
            return { ok: false, error: `无法读取「${targetName}」` };
        }
        return mutateLoadedDraft(rec, kind, targetName, label, mutatorFn, toggleKey);
    }

    function mutateLoadedDraft(rec, kind, targetName, label, mutatorFn, toggleKey = null) {
        // WHY: Draft mutations return new payloads and group assignments. Undo can retain the previous references.
        const prevPayload = rec.draftPayload;
        const prevDirty = Boolean(rec.dirty);
        const prevPendingAssigns = rec.pendingWbGroupAssigns || [];
        const res = mutatorFn(rec.draftPayload, rec);
        if (!res?.ok) return res || { ok: false, error: '草稿修改失败' };
        if (res.changedCount === 0 || res.summary?.changedCount === 0) return res;
        if (toggleKey && res.toggleBefore === res.toggleAfter) return res;
        if (res.nextPayload) {
            rec.draftPayload = res.nextPayload;
        }
        if (Array.isArray(res.nextPendingWbAssigns)) {
            rec.pendingWbGroupAssigns = res.nextPendingWbAssigns;
        }
        rec.dirty = true;
        const key = stitchDraftKey(kind, targetName);
        const cancelled = pushUndoRecord({
            targetKey: key,
            targetKind: kind,
            targetName,
            targetWorldName: targetName,
            label: typeof label === 'function' ? label(res) : label,
            toggleKey,
            toggleBefore: res.toggleBefore,
            toggleAfter: res.toggleAfter,
            prevPayload,
            prevDirty,
            prevPendingAssigns,
            timestamp: Date.now(),
        });
        if (cancelled) {
            rec.draftPayload = cancelled.prevPayload;
            rec.dirty = cancelled.prevDirty;
            rec.pendingWbGroupAssigns = cancelled.prevPendingAssigns;
        }
        invalidateSideCaches(kind, targetName);
        refreshPanesForTarget(kind, targetName);
        markActiveProjectDirty();
        return res;
    }

    /**
     * R26/R38 revised: the tall draft footer bar is gone. The only in-window affordance is a
     * compact 保存 chip that appears in that pane's search row while it has unsaved changes;
     * leaving the window with unsaved drafts prompts to save / keep / discard.
     */
    function renderSaveDraftChipHtml(side) {
        const loadedKind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const dKey = stitchDraftKey(loadedKind, targetName);
        const rec = (loadedKind === 'worldbook' || loadedKind === 'preset') && targetName
            ? session.drafts.get(dKey)
            : null;
        if (!rec?.dirty) return '';
        return `<button type="button" class="wbo-stitch-chip-btn is-primary wbo-stitch-save-chip" data-save-draft="${side}" title="把这栏草稿写回酒馆（保存后可继续编辑）">保存</button>`;
    }

    function hasPaneToolboxIndicator(side) {
        const isLeft = side === 'left';
        const browseKind = isLeft ? state.leftBrowseKind : state.rightBrowseKind;
        const query = String(isLeft ? state.leftQuery : state.rightQuery || '').trim();
        const statusFilter = isLeft ? state.leftStatusFilter : state.rightStatusFilter;
        const onlyEnabled = isLeft ? state.leftOnlyEnabled : state.rightOnlyEnabled;
        if (query) return true;
        if (browseKind !== 'favorites' && (onlyEnabled || statusFilter !== 'all')) return true;
        const warnTotal = collectPaneSyntaxWarnings(side).total;
        return warnTotal > 0;
    }

    function syncPaneToolboxBadge(side) {
        const btn = root?.querySelector(`[data-pane-toolbox-toggle="${side}"]`);
        if (!btn) return;
        const active = hasPaneToolboxIndicator(side);
        btn.classList.toggle('has-indicator', active);
        const dot = btn.querySelector(`[data-pane-toolbox-dot="${side}"]`);
        if (dot) dot.hidden = !active;
    }

    function syncPaneDraftUi(side) {
        const syntaxSlot = root.querySelector(`[data-pane-syntax-slot="${side}"]`);
        if (syntaxSlot) {
            syntaxSlot.innerHTML = renderToolbarSyntaxBtnHtml(side);
            syntaxSlot.querySelector('[data-syntax-panel-toggle]')?.addEventListener('click', togglePaneSyntax);
        }
        syncPaneToolboxBadge(side);
        syncChromeToolsButton();
        const saveSlot = root.querySelector(`[data-pane-save-slot="${side}"]`);
        if (!saveSlot) return;
        saveSlot.innerHTML = renderSaveDraftChipHtml(side);
        bindSaveDraftChip(saveSlot, side);
    }

    function bindSaveDraftChip(container, side) {
        container.querySelector('[data-save-draft]')?.addEventListener('click', () => {
            void handleSaveDraft(side);
        });
    }

    function togglePaneSyntax(ev) {
        ev.stopPropagation();
        const side = ev.currentTarget.getAttribute('data-syntax-panel-toggle');
        const nextSide = state.syntaxPopoverSide === side ? null : side;
        clearOpenMenuStates('syntaxPopover');
        state.syntaxPopoverSide = nextSide;
        refreshOpenPortalMenus();
    }

    async function handleSaveDraft(side) {
        if (guardVirtualWrite(side, '保存草稿')) return;
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        if ((kind !== 'worldbook' && kind !== 'preset') || !targetName) return;
        await runBusy(async () => {
            const committed = commitOpenInlineEditsToDrafts(side);
            if (!committed.ok) {
                showToast('error', committed.error || '行内编辑无法进入草稿，已保留待编辑内容。');
                return;
            }
            const res = await saveSingleDraftToHost(kind, targetName);
            if (disposed) return;
            if (!res.ok) {
                showToast('error', res.error || `保存「${targetName}」失败`);
                return;
            }
            refreshPanesForTarget(kind, targetName);
            showToast('success', `已保存「${targetName}」到酒馆`);
            renderAfterTargetMutation(kind, targetName);
        });
    }

    async function toggleEntryEnabledInPlace(side, uid, switchBtn) {
        if (guardVirtualWrite(side, '修改开关状态')) return;
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const items = side === 'left' ? state.leftItems : state.rightItems;
        const entry = items.find((e) => e.uid === uid);
        if (!targetName || !entry || kind === 'favorites') return;

        await runBusy(async () => {
            const nextDisabled = !entry.disabled;
            const nextEnabled = !nextDisabled;
            if (switchBtn) switchBtn.disabled = true;
            const res = await applyTargetDraftMutation(kind, targetName, `${nextEnabled ? '开启' : '关闭'}「${entry.title}」`, (draftPayload) => (
                applyDraftToggleEntry(kind, draftPayload, uid, nextEnabled)
            ), `entry:${uid}`);
            if (switchBtn) switchBtn.disabled = false;
            if (!res.ok) {
                showToast('error', res.error || '切换条目开关失败');
                return;
            }
            const sharedTarget = state.leftKind === state.rightKind && state.leftTarget === state.rightTarget;
            if (sharedTarget) {
                refreshPaneList('left');
                refreshPaneList('right');
                syncPaneDraftUi('left');
                syncPaneDraftUi('right');
                updateCapsuleState();
                return;
            }
            if (state[side + 'OnlyEnabled'] || state[side + 'StatusFilter'] !== 'all') {
                refreshPaneList(side);
                syncPaneDraftUi('left');
                syncPaneDraftUi('right');
                updateCapsuleState();
                return;
            }

            // Update DOM in place -> ZERO scrollTop jump
            const row = switchBtn?.closest('.wbo-stitch-entry-row');
            if (row) {
                row.classList.toggle('is-on', nextEnabled);
                row.classList.toggle('is-off', nextDisabled);
            }
            if (switchBtn) {
                switchBtn.setAttribute('aria-checked', nextEnabled ? 'true' : 'false');
                switchBtn.title = nextEnabled ? '点击关闭此条目' : '点击开启此条目';
            }
            syncPaneDraftUi('left');
            syncPaneDraftUi('right');
            updateCapsuleState();
        });
    }

    async function handleBatchToggleSelectedEnabled(side, uids, nextEnabled) {
        if (state.stitchBusy || _stitchFlowBusy) return;
        if (guardVirtualWrite(side, '批量修改开关状态')) return;
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        if ((kind !== 'worldbook' && kind !== 'preset') || !targetName || !Array.isArray(uids) || uids.length === 0) return;
        await runBusy(async () => {
            const label = `${nextEnabled ? '开启' : '关闭'}所选 ${uids.length} 条`;
            const res = await applyTargetDraftMutation(
                kind,
                targetName,
                label,
                (draftPayload) => applyDraftToggleEntries(kind, draftPayload, uids, nextEnabled),
            );
            if (disposed || !res?.ok) {
                if (!disposed && res?.error) showToast('error', res.error);
                return;
            }
            if ((res.summary?.changedCount || 0) > 0) renderAfterTargetMutation(kind, targetName);
        });
    }

    function openEntryInFullDiff(side, uid, { explicit = true } = {}) {
        const go = async () => {
            let mountEntryCompareDiffView;
            try {
                ({ mountEntryCompareDiffView } = await import('./panel-stitch-diff.js'));
                if (!await loadWorkbenchStyles('compare')) return;
            } catch (error) {
                if (!disposed) showToast('error', '打开对比失败：' + error.message);
                return;
            }
            if (disposed || !modal.isConnected || state.inlineDiff) return;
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

            const labelForSide = (kind, target, fallback, virtual) => {
                if (kind === 'favorites') return '收藏库';
                if (!target) return fallback;
                return `${virtual ? '[临时] ' : ''}${kind === 'preset' ? '预设' : '世界书'} · ${target}`;
            };

            const leftVirtual = isVirtualSide('left');
            const rightVirtual = isVirtualSide('right');

            // In-window full-width Compare & Diff (mutations go into memory draft until explicit 保存)
            captureScrollPositions();
            state.inlineDiff = {
                mount: mountEntryCompareDiffView,
                pairs,
                initialIndex,
                preserveExplicitSameEntry: explicit,
                leftLabel: labelForSide(state.leftKind, state.leftTarget, '左侧', leftVirtual),
                rightLabel: labelForSide(state.rightKind, state.rightTarget, '右侧', rightVirtual),
                leftKind: state.leftKind === 'favorites' ? 'worldbook' : state.leftKind,
                rightKind: state.rightKind === 'favorites' ? 'worldbook' : state.rightKind,
                leftName: state.leftKind === 'favorites' ? '' : state.leftTarget,
                rightName: state.rightKind === 'favorites' ? '' : state.rightTarget,
                leftReadOnly: leftVirtual || state.leftKind === 'favorites',
                rightReadOnly: rightVirtual || state.rightKind === 'favorites',
                onSaveDraftPatch: async (savedSide, savedUid, patch) => {
                    const sKind = savedSide === 'left' ? state.leftKind : state.rightKind;
                    const sTarget = savedSide === 'left' ? state.leftTarget : state.rightTarget;
                    if (!sTarget || (sKind !== 'worldbook' && sKind !== 'preset')) {
                        return { ok: false, error: '目标不存在' };
                    }
                    const entries = savedSide === 'left' ? state.leftItems : state.rightItems;
                    const title = entries.find((entry) => String(entry.uid) === String(savedUid))?.title ?? savedUid;
                    return applyTargetDraftMutation(sKind, sTarget, `修改「${title}」内容`, (draftPayload) => (
                        applyDraftPatchEntry(sKind, draftPayload, savedUid, patch)
                    ));
                },
                onCreateDraftEntry: async (createdSide, patch) => {
                    const cKind = createdSide === 'left' ? state.leftKind : state.rightKind;
                    const cTarget = createdSide === 'left' ? state.leftTarget : state.rightTarget;
                    if (!cTarget || (cKind !== 'worldbook' && cKind !== 'preset')) {
                        return { ok: false, error: '目标不存在' };
                    }
                    return applyTargetDraftMutation(cKind, cTarget, `新建条目「${patch.title ?? patch.comment ?? patch.name ?? '新建条目'}」`, (draftPayload) => (
                        applyDraftCreateEntry(cKind, draftPayload, patch)
                    ));
                },
            };
            render();
        };

        if (hasUnsavedDrafts()) {
            void confirmDiscardDirty(null, '进入全幅对比').then((ok) => {
                if (ok) void go();
            });
            return;
        }
        void go();
    }

    async function saveInlineEntryFields(side, uid, panelEl, overrideDraft = null) {
        if (guardVirtualWrite(side, '修改草稿')) return false;
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const rawList = side === 'left' ? state.leftRawEntries : state.rightRawEntries;
        const rawEntry = rawList.find((e) => String(e.uid) === String(uid));
        if (!targetName || !rawEntry || kind === 'favorites') return false;

        const dKey = draftKeyFor(side, kind, targetName, uid);
        const storedDraft = state.draftEdits.get(dKey) || null;
        const readInlineNum = (overrideVal, panelSelector, storedVal, rawVal, fallback) => {
            for (const candidate of [overrideVal, panelEl?.querySelector(panelSelector)?.value, storedVal, rawVal]) {
                if (candidate === null || candidate === undefined || String(candidate).trim() === '') continue;
                const parsed = Number(candidate);
                if (Number.isFinite(parsed)) return parsed;
            }
            return fallback;
        };
        const titleEl = panelEl?.querySelector('[data-ie-field="title"]');
        const inputTitle = overrideDraft?.title ?? titleEl?.value ?? storedDraft?.title;
        const content = String(overrideDraft?.content ?? panelEl?.querySelector('[data-ie-field="content"]')?.value ?? storedDraft?.content ?? rawEntry.content ?? '');
        const depth = readInlineNum(overrideDraft?.depth, '[data-ie-field="depth"]', storedDraft?.depth, rawEntry.depth, 4);
        const order = readInlineNum(overrideDraft?.order, '[data-ie-field="order"]', storedDraft?.order, rawEntry.order, 100);

        let savedOk = false;
        await runBusy(async () => {
            let patch;
            let displayTitle;
            if (kind === 'preset') {
                displayTitle = String(inputTitle ?? rawEntry.title ?? '').trim() || '(无标题)';
                const role = String(overrideDraft?.role ?? panelEl?.querySelector('[data-ie-field="role"]')?.value ?? storedDraft?.role ?? rawEntry.role ?? 'system');
                const pos = readInlineNum(overrideDraft?.position, '[data-ie-field="position"]', storedDraft?.position, rawEntry.position, 0);
                patch = {
                    name: displayTitle,
                    content,
                    role,
                    injection_position: pos === 1 ? 1 : 0,
                    injection_depth: Number.isFinite(depth) ? depth : 4,
                    injection_order: Number.isFinite(order) ? order : 100,
                };
            } else {
                const origComment = rawEntry.rawComment !== undefined ? String(rawEntry.rawComment) : String(rawEntry.title ?? '');
                const nextComment = inputTitle !== undefined ? String(inputTitle).trim() : origComment.trim();
                displayTitle = nextComment || origComment.trim() || '(无标题)';
                const constEl = panelEl?.querySelector('[data-ie-field="constant"]');
                const constant = overrideDraft?.constant !== undefined
                    ? Boolean(overrideDraft.constant)
                    : (constEl ? constEl.value === '1' : Boolean(storedDraft?.constant ?? rawEntry.constant));
                const origKeysStr = Array.isArray(rawEntry.keys) ? rawEntry.keys.join(', ') : '';
                const keysEl = panelEl?.querySelector('[data-ie-field="keys"]');
                const keysChanged = overrideDraft?.keys !== undefined
                    || storedDraft?.keys !== undefined
                    || (keysEl != null && keysEl.value.trim() !== origKeysStr.trim());
                patch = {
                    content,
                    constant,
                    depth: Number.isFinite(depth) ? depth : 4,
                    order: Number.isFinite(order) ? order : 100,
                };
                if (inputTitle !== undefined && nextComment !== origComment.trim()) {
                    patch.comment = nextComment;
                }
                if (keysChanged) {
                    const keysRaw = String(overrideDraft?.keys ?? keysEl?.value ?? storedDraft?.keys ?? origKeysStr);
                    patch.key = keysRaw.split(/[,，\n]/).map((k) => k.trim()).filter(Boolean);
                }
            }
            const label = content !== String(rawEntry.content ?? '') ? `修改「${displayTitle}」正文` : `编辑「${displayTitle}」`;
            const res = await applyTargetDraftMutation(kind, targetName, label, (draftPayload) => (
                applyDraftPatchEntry(kind, draftPayload, uid, patch)
            ));
            if (!res.ok) {
                showToast('error', res.error || '更新草稿失败');
                return;
            }
            savedOk = true;
            state.draftEdits.delete(dKey);
            syncInlineSaveBtn(panelEl, false);
            renderAfterTargetMutation(kind, targetName);
        });
        return savedOk;
    }

    function getEffectiveDuplicatePolicy() {
        if (session.duplicateChoice) return session.duplicateChoice;
        const s = getSettings();
        return ['ask', 'copy', 'overwrite', 'skip'].includes(s.stitchDuplicatePolicy)
            ? s.stitchDuplicatePolicy
            : 'ask';
    }

    const DUP_POLICY_OPTIONS = [
        { id: 'ask', short: '询问', desc: '拖入遇到相同/同名条目时弹窗三选一' },
        { id: 'copy', short: '副本', desc: '直接作为编号副本插入' },
        { id: 'overwrite', short: '覆盖', desc: '直接覆盖已有条目' },
        { id: 'skip', short: '跳过', desc: '跳过相同条目，不写入' },
    ];

    function formatDuplicatePolicyChip() {
        const p = getEffectiveDuplicatePolicy();
        const hit = DUP_POLICY_OPTIONS.find((o) => o.id === p) || DUP_POLICY_OPTIONS[0];
        return { short: hit.short, tip: `遇到重复条目：${hit.short}（${hit.desc}）。点击选择其它方式` };
    }

    function getChromeToolsMeta() {
        const auditCount = collectPaneSyntaxWarnings('left').enabled.length + collectPaneSyntaxWarnings('right').enabled.length;
        const projName = String(session.activeProjectName ?? '').trim();
        const hasProject = Boolean(session.activeProjectId && projName);
        const isDirty = Boolean(hasProject && session.activeProjectDirty);
        const dupInfo = formatDuplicatePolicyChip();
        const showDot = auditCount > 0 || isDirty;
        const titleParts = ['批量替换 · 体检 · 项目管理', `当前遇重策略：${dupInfo.short}`];
        if (auditCount > 0) titleParts.push(`体检异常 ${auditCount} 处`);
        if (hasProject) titleParts.push(`项目：${projName}${isDirty ? '（未更新）' : ''}`);
        return { auditCount, projName, hasProject, isDirty, dupInfo, showDot, title: titleParts.join(' · ') };
    }

    function renderChromeToolsButtonHtml() {
        const meta = getChromeToolsMeta();
        return `<button type="button" class="wbo-stitch-chrome-btn is-tools${state.chromeToolsMenu ? ' is-tools-open' : ''}${state.replacePicker ? ' is-active-soft' : ''}" data-stitch-tools-toggle aria-haspopup="menu" aria-expanded="${state.chromeToolsMenu ? 'true' : 'false'}" title="${esc(meta.title)}">${wboIcon('wrench', 13)}<span class="wbo-stitch-tools-label">工具</span>${meta.showDot ? `<span class="wbo-stitch-chrome-dot${meta.auditCount > 0 ? ' is-audit' : ''}${meta.isDirty ? ' is-proj-dirty' : ''}" aria-hidden="true"></span>` : ''}</button>`;
    }

    function syncChromeToolsButton() {
        const btn = root?.querySelector('[data-stitch-tools-toggle]');
        const meta = getChromeToolsMeta();
        if (btn) {
            btn.classList.toggle('is-tools-open', Boolean(state.chromeToolsMenu));
            btn.classList.toggle('is-active-soft', Boolean(state.replacePicker));
            btn.setAttribute('aria-expanded', state.chromeToolsMenu ? 'true' : 'false');
            btn.title = meta.title;
            let dot = btn.querySelector('.wbo-stitch-chrome-dot');
            if (meta.showDot) {
                if (!dot) {
                    dot = document.createElement('span');
                    dot.setAttribute('aria-hidden', 'true');
                    btn.appendChild(dot);
                }
                dot.className = `wbo-stitch-chrome-dot${meta.auditCount > 0 ? ' is-audit' : ''}${meta.isDirty ? ' is-proj-dirty' : ''}`;
            } else {
                dot?.remove();
            }
        }
        const openMenu = document.querySelector('[data-stitch-tools-menu]');
        if (openMenu) {
            const auditItem = openMenu.querySelector('[data-stitch-audit-open]');
            if (auditItem) {
                let badge = auditItem.querySelector('[data-tools-audit-badge]');
                if (meta.auditCount > 0) {
                    if (!badge) {
                        badge = document.createElement('span');
                        badge.className = 'wbo-stitch-tools-badge is-warn';
                        badge.setAttribute('data-tools-audit-badge', '');
                        const rightWrap = auditItem.querySelector('.wbo-stitch-tools-item-right');
                        if (rightWrap) rightWrap.insertBefore(badge, rightWrap.querySelector('svg'));
                        else auditItem.appendChild(badge);
                    }
                    badge.innerHTML = `<span class="wbo-stitch-chrome-dot is-audit" aria-hidden="true"></span>异常 ${meta.auditCount}`;
                } else {
                    badge?.remove();
                }
            }
            const projItem = openMenu.querySelector('[data-stitch-projects-open]');
            if (projItem) {
                projItem.classList.toggle('has-project', meta.hasProject);
                const rightMeta = projItem.querySelector('[data-tools-proj-meta]');
                if (rightMeta) {
                    rightMeta.innerHTML = meta.hasProject
                        ? `<span class="wbo-stitch-tools-proj-name">${esc(meta.projName)}</span>${meta.isDirty ? '<span class="wbo-stitch-chrome-dot is-proj-dirty" aria-hidden="true"></span>' : ''}`
                        : '';
                }
            }
        }
    }

    function updateChromePolicyUi() {
        syncChromeToolsButton();
    }

    function updateChromeAuditDot() {
        syncChromeToolsButton();
    }

    function syncProjectsChromeButton() {
        syncChromeToolsButton();
    }

    function countCurrentDirtyDrafts() {
        const keys = new Set();
        for (const [k, rec] of session.drafts.entries()) {
            if (rec?.dirty) keys.add(k);
        }
        for (const d of state.draftEdits.values()) {
            if (d?.dirty && d.kind && d.targetName) {
                keys.add(stitchDraftKey(d.kind, d.targetName));
            }
        }
        return keys.size;
    }

    async function applyRestoredStitchProject(targetProj) {
        const availableWorlds = allWorldNames();
        let availablePresets = [...state.presetNames];
        if (
            targetProj.leftKind === 'preset'
            || targetProj.rightKind === 'preset'
            || (Array.isArray(targetProj.drafts) && targetProj.drafts.some((d) => d?.kind === 'preset'))
        ) {
            const fetchedPresets = await fetchPresetNames({ signal: windowReads.signal });
            if (disposed) return false;
            availablePresets = fetchedPresets;
            state.presetNames = [...new Set(fetchedPresets)].sort(compareZhCn);
            state.presetListLoaded = true;
        }
        const ctxExt = globalThis.SillyTavern?.getContext?.()?.extensionSettings || globalThis.extension_settings || null;
        const plan = planStitchProjectRestore(targetProj, {
            availableWorldbooks: availableWorlds,
            availablePresets,
            extensionSettings: ctxExt,
        });
        if (!plan.ok) {
            showToast('error', plan.error || '载入缝合项目失败');
            return false;
        }

        clearOpenMenuStates();
        cleanupBodyPortals();
        state.createEntrySide = null;
        session.newEntryForm = null;
        state.draftEdits.clear();
        paneRead.left?.abort();
        paneRead.right?.abort();

        session.drafts = new Map(plan.draftsMapEntries);
        session.undoStack.length = 0;
        session.undoStack.push(...plan.undoStack);
        session.duplicateChoice = plan.workspace.duplicateChoice || '';
        session.activeProjectId = plan.projectMeta.id;
        session.activeProjectName = plan.projectMeta.name;
        session.activeProjectSavedAt = plan.projectMeta.updatedAt;
        session.activeProjectDirty = false;
        session.hasUserSelection = Boolean(
            plan.workspace.leftTarget
            || plan.workspace.rightTarget
            || plan.workspace.leftKind === 'favorites'
            || plan.workspace.rightKind === 'favorites',
        );

        state.virtualTargets = new Map(plan.virtualTargetsEntries);
        state.leftKind = plan.workspace.leftKind;
        state.rightKind = plan.workspace.rightKind;
        state.leftBrowseKind = plan.workspace.leftBrowseKind;
        state.rightBrowseKind = plan.workspace.rightBrowseKind;
        state.leftTarget = plan.workspace.leftTarget;
        state.rightTarget = plan.workspace.rightTarget;
        state.leftMemory = {
            worldbook: plan.workspace.leftKind === 'worldbook' ? plan.workspace.leftTarget : '',
            preset: plan.workspace.leftKind === 'preset' ? plan.workspace.leftTarget : '',
            favorites: plan.workspace.leftKind === 'favorites' ? (plan.workspace.leftTarget || FAVORITE_GROUP_ALL) : FAVORITE_GROUP_ALL,
        };
        state.rightMemory = {
            worldbook: plan.workspace.rightKind === 'worldbook' ? plan.workspace.rightTarget : '',
            preset: plan.workspace.rightKind === 'preset' ? plan.workspace.rightTarget : '',
            favorites: plan.workspace.rightKind === 'favorites' ? (plan.workspace.rightTarget || FAVORITE_GROUP_ALL) : FAVORITE_GROUP_ALL,
        };
        state.leftCache = { worldbook: null, preset: null };
        state.rightCache = { worldbook: null, preset: null };
        state.leftRawEntries = [];
        state.rightRawEntries = [];
        state.leftItems = [];
        state.rightItems = [];
        state.leftGroupConfig = null;
        state.rightGroupConfig = null;
        state.leftSelected.clear();
        state.rightSelected.clear();
        state.leftExpanded.clear();
        state.rightExpanded.clear();
        state.leftStatusFilter = plan.workspace.leftStatusFilter;
        state.rightStatusFilter = plan.workspace.rightStatusFilter;
        state.leftOnlyEnabled = plan.workspace.leftOnlyEnabled;
        state.rightOnlyEnabled = plan.workspace.rightOnlyEnabled;
        state.leftQuery = plan.workspace.leftQuery;
        state.rightQuery = plan.workspace.rightQuery;
        state.leftCollapsedGroups = new Set(plan.workspace.leftCollapsedGroups);
        state.rightCollapsedGroups = new Set(plan.workspace.rightCollapsedGroups);
        state.leftScrollMem = new Map(plan.workspace.leftScrollMem);
        state.rightScrollMem = new Map(plan.workspace.rightScrollMem);
        state.leftScrollAnchors = new Map();
        state.rightScrollAnchors = new Map();
        state.splitRatio = plan.workspace.splitRatio;
        state.loadingLeft = Boolean(state.leftTarget && state.leftKind !== 'favorites');
        state.loadingRight = Boolean(state.rightTarget && state.rightKind !== 'favorites');
        state.projectNotice = plan.warnings.map((w) => w.message).join('；');

        try { activeProjectsModal?.close?.(); } catch { /* ignore */ }
        activeProjectsModal = null;

        recomputeAlignment();
        syncStateToSession();
        render();

        if ((state.leftTarget || state.leftKind === 'favorites') && !disposed) {
            await loadSide('left', state.leftTarget, {
                explicitKind: state.leftKind,
                skipDirtyCheck: true,
                restoring: true,
                preserveCollapsed: true,
                skipSaveScroll: true,
            });
        }
        if ((state.rightTarget || state.rightKind === 'favorites') && !disposed) {
            await loadSide('right', state.rightTarget, {
                explicitKind: state.rightKind,
                skipDirtyCheck: true,
                restoring: true,
                preserveCollapsed: true,
                skipSaveScroll: true,
            });
        }
        if (!disposed) {
            state.leftBrowseKind = plan.workspace.leftBrowseKind;
            state.rightBrowseKind = plan.workspace.rightBrowseKind;
            syncStateToSession();
            render({ preserveScroll: true });
            restorePaneScroll('left');
            restorePaneScroll('right');
            if (plan.warnings.length > 0) {
                showToast('warning', `已载入「${targetProj.name}」，其中 ${plan.warnings.length} 项目标已变更为快照或清空`);
            } else {
                showToast('success', `已载入缝合项目「${targetProj.name}」`);
            }
        }
        return true;
    }

    function openStitchProjectsDialog() {
        clearOpenMenuStates();
        cleanupBodyPortals();
        syncChromeToolsButton();
        if (disposed) return;
        if (activeProjectsModal) {
            try { activeProjectsModal.close(); } catch { /* ignore */ }
            activeProjectsModal = null;
        }
        let projDisposed = false;
        let projOverlay = null;
        let projModal = null;
        let projects = [];
        let loading = true;
        let busy = false;
        const suggestName = () => {
            if (session.activeProjectId && session.activeProjectName) return session.activeProjectName;
            if (state.leftTarget && state.rightTarget) return `${state.leftTarget} ↔ ${state.rightTarget}`.slice(0, 80);
            if (state.leftTarget || state.rightTarget) return String(state.leftTarget || state.rightTarget).slice(0, 80);
            return '缝合项目';
        };
        let draftName = suggestName();
        const notifyProjectStorageFallback = (result) => {
            if (result?.storageFallback) {
                showToast('warning', result.persistenceWarning || '浏览器存储空间不足，缝合项目仅保存在当前页面内存中，关闭或刷新后会丢失。');
            }
        };

        const dlg = createSubModal('缝合项目', '<div class="wbo-stitch-projects-body" data-stitch-projects-body></div>', {
            stack: true,
            floating: true,
            prompt: true,
            autoHeight: true,
            windowClass: 'wbo-stitch-projects-modal',
            onCleanup: () => {
                projDisposed = true;
                activeProjectsModal = null;
            },
        });
        projOverlay = dlg?.overlay || null;
        projModal = dlg?.modal || null;
        if (!projModal) return;
        activeProjectsModal = {
            close: () => {
                if (!projDisposed && projOverlay) closeSubModal({ overlay: projOverlay });
            },
        };

        const renderDialog = () => {
            if (projDisposed || !projModal?.isConnected) return;
            const body = projModal.querySelector('[data-stitch-projects-body]');
            if (!body) return;
            const dirtyCount = countCurrentDirtyDrafts();
            const undoCount = session.undoStack.length;
            const activeId = String(session.activeProjectId || '');
            const activeName = String(session.activeProjectName || '').trim();
            const currentSummary = summarizeStitchProjectTargets({
                leftKind: state.leftKind,
                leftTarget: state.leftTarget,
                rightKind: state.rightKind,
                rightTarget: state.rightTarget,
            });
            body.innerHTML = `
                <div class="wbo-stitch-proj-save-card">
                    <div class="wbo-stitch-proj-current-meta">
                        <span class="wbo-stitch-proj-current-targets" title="${esc(currentSummary)}">当前工作区：${esc(currentSummary)}</span>
                        <div class="wbo-stitch-proj-badges">
                            ${activeId && activeName ? `<span class="wbo-stitch-proj-badge is-active">当前项目：${esc(activeName)}</span>` : ''}
                            ${dirtyCount > 0 ? `<span class="wbo-stitch-proj-badge is-dirty">${dirtyCount} 本未保存修改</span>` : '<span class="wbo-stitch-proj-badge">暂无未保存修改</span>'}
                            ${undoCount > 0 ? `<span class="wbo-stitch-proj-badge">${undoCount} 步撤回</span>` : ''}
                        </div>
                    </div>
                    <div class="wbo-stitch-proj-save-row">
                        <input type="text" class="wbo-input wbo-stitch-filter-input wbo-stitch-proj-name-input" data-proj-name-input value="${esc(draftName)}" placeholder="输入缝合项目名称..." autocomplete="off" spellcheck="false" maxlength="80">
                    </div>
                    <div class="wbo-stitch-proj-save-actions">
                        ${activeId ? `<button type="button" class="wbo-stitch-chip-btn is-primary" data-proj-save-overwrite${busy ? ' disabled' : ''}>更新覆盖当前项目</button>` : ''}
                        <button type="button" class="wbo-stitch-chip-btn${activeId ? '' : ' is-primary'}" data-proj-save-new${busy ? ' disabled' : ''}>${activeId ? '另存为新项目' : '保存当前项目'}</button>
                    </div>
                </div>
                <div class="wbo-stitch-proj-section-head">
                    <span>已保存项目（${projects.length}）</span>
                    <span class="wbo-stitch-proj-section-hint">本地独立存储，不修改酒馆文件</span>
                </div>
                <div class="wbo-stitch-proj-list" data-proj-list>
                    ${loading
                        ? '<div class="wbo-empty-state">正在读取已保存项目...</div>'
                        : (projects.length === 0
                            ? '<div class="wbo-empty-state">暂无已保存的缝合项目，可在上方随时保存当前进度</div>'
                            : projects.map((p) => {
                                const isCurrent = Boolean(activeId && p.id === activeId);
                                const targets = summarizeStitchProjectTargets(p);
                                return `
                                    <div class="wbo-stitch-proj-item${isCurrent ? ' is-current' : ''}" data-proj-item="${esc(p.id)}">
                                        <div class="wbo-stitch-proj-item-main">
                                            <div class="wbo-stitch-proj-item-title-row">
                                                <span class="wbo-stitch-proj-item-name" title="${esc(p.name)}">${esc(p.name)}</span>
                                                ${isCurrent ? '<span class="wbo-stitch-proj-badge is-active">当前</span>' : ''}
                                            </div>
                                            <div class="wbo-stitch-proj-item-targets" title="${esc(targets)}">${esc(targets)}</div>
                                            <div class="wbo-stitch-proj-item-meta">
                                                <span>${esc(formatStitchProjectTime(p.updatedAt))}</span>
                                                ${p.meta?.dirtyDraftCount > 0 ? `<span class="wbo-stitch-proj-badge is-dirty">${p.meta.dirtyDraftCount} 本未保存修改</span>` : ''}
                                                ${p.meta?.virtualCount > 0 ? `<span class="wbo-stitch-proj-badge">${p.meta.virtualCount} 个临时快照</span>` : ''}
                                            </div>
                                        </div>
                                        <div class="wbo-stitch-proj-item-actions">
                                            <button type="button" class="wbo-stitch-chip-btn" data-proj-load="${esc(p.id)}"${busy ? ' disabled' : ''}>载入</button>
                                            <button type="button" class="wbo-stitch-chip-btn" data-proj-rename="${esc(p.id)}"${busy ? ' disabled' : ''}>重命名</button>
                                            <button type="button" class="wbo-stitch-chip-btn is-danger-outline" data-proj-delete="${esc(p.id)}"${busy ? ' disabled' : ''}>删除</button>
                                        </div>
                                    </div>
                                `;
                            }).join(''))}
                </div>
            `;

            const nameInput = body.querySelector('[data-proj-name-input]');
            nameInput?.addEventListener('input', () => {
                draftName = String(nameInput.value ?? '');
            });

            const performSave = async (overwriteCurrent) => {
                if (busy || projDisposed) return;
                const cleanName = String(nameInput?.value ?? draftName ?? '').trim();
                if (!cleanName) {
                    showToast('warning', '请输入缝合项目名称');
                    return;
                }
                busy = true;
                renderDialog();
                try {
                    const committed = commitOpenInlineEditsToDrafts();
                    if (!committed.ok) {
                        showToast('error', committed.error || '行内编辑无法进入草稿，项目未保存。');
                        return;
                    }
                    savePaneScroll('left');
                    savePaneScroll('right');
                    const snapshot = captureStitchProjectSnapshot({
                        name: cleanName,
                        id: overwriteCurrent ? session.activeProjectId : '',
                        state,
                        session,
                    });
                    const saved = await saveStitchProject(snapshot, overwriteCurrent ? { overwriteId: session.activeProjectId } : {});
                    if (projDisposed || disposed) return;
                    if (!saved.ok) {
                        showToast('error', saved.error || '保存缝合项目失败');
                        return;
                    }
                    session.activeProjectId = saved.project.id;
                    session.activeProjectName = saved.project.name;
                    session.activeProjectSavedAt = saved.project.updatedAt;
                    session.activeProjectDirty = Boolean(saved.storageFallback);
                    draftName = saved.project.name;
                    projects = await listStitchProjectSummaries();
                    syncProjectsChromeButton();
                    if (saved.storageFallback) notifyProjectStorageFallback(saved);
                    else showToast('success', overwriteCurrent ? `已更新缝合项目「${saved.project.name}」` : `已保存缝合项目「${saved.project.name}」`);
                } finally {
                    busy = false;
                    if (!projDisposed) renderDialog();
                }
            };

            body.querySelector('[data-proj-save-overwrite]')?.addEventListener('click', () => { void performSave(true); });
            body.querySelector('[data-proj-save-new]')?.addEventListener('click', () => { void performSave(false); });

            body.querySelectorAll('[data-proj-load]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    if (busy || projDisposed) return;
                    const id = btn.getAttribute('data-proj-load') || '';
                    if (!id) return;
                    busy = true;
                    renderDialog();
                    try {
                        const targetProj = await getStitchProject(id);
                        if (projDisposed || disposed) return;
                        if (!targetProj) {
                            showToast('error', '未找到该缝合项目');
                            projects = await listStitchProjectSummaries();
                            return;
                        }
                        if (hasAnyDirtyTargetDraft() || hasUnsavedDrafts()) {
                            const ok = await openConfirmDialog({
                                title: '载入缝合项目',
                                message: `当前工作区有尚未保存到酒馆的修改，载入「${targetProj.name}」会替换当前双栏与草稿，确定继续吗？`,
                                confirmText: '继续载入',
                                cancelText: '取消',
                            });
                            if (!ok || projDisposed || disposed) return;
                        }
                        await applyRestoredStitchProject(targetProj);
                    } finally {
                        busy = false;
                        if (!projDisposed) renderDialog();
                    }
                });
            });

            body.querySelectorAll('[data-proj-rename]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    if (busy || projDisposed) return;
                    const id = btn.getAttribute('data-proj-rename') || '';
                    const item = projects.find((x) => x.id === id);
                    if (!item) return;
                    const nextName = await openInlineTextPrompt({
                        title: '重命名缝合项目',
                        label: '项目名称',
                        initialValue: item.name,
                        placeholder: '输入新的项目名称',
                        confirmText: '重命名',
                    });
                    if (projDisposed || disposed || !nextName) return;
                    busy = true;
                    renderDialog();
                    try {
                        const res = await renameStitchProject(id, nextName);
                        if (projDisposed || disposed) return;
                        if (!res.ok) {
                            showToast('error', res.error || '重命名失败');
                            return;
                        }
                        if (session.activeProjectId === id) {
                            session.activeProjectName = res.project.name;
                            draftName = res.project.name;
                            syncProjectsChromeButton();
                        }
                        projects = await listStitchProjectSummaries();
                        notifyProjectStorageFallback(res);
                    } finally {
                        busy = false;
                        if (!projDisposed) renderDialog();
                    }
                });
            });

            body.querySelectorAll('[data-proj-delete]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    if (busy || projDisposed) return;
                    const id = btn.getAttribute('data-proj-delete') || '';
                    const item = projects.find((x) => x.id === id);
                    if (!item) return;
                    const ok = await openConfirmDialog({
                        title: '删除缝合项目',
                        message: `确定要永久删除缝合项目「${item.name}」吗？\n仅删除本项目记录，绝不影响酒馆里已写入的世界书或预设文件。`,
                        confirmText: '删除项目',
                        cancelText: '取消',
                        danger: true,
                    });
                    if (!ok || projDisposed || disposed) return;
                    busy = true;
                    renderDialog();
                    try {
                        const res = await deleteStitchProject(id);
                        if (projDisposed || disposed) return;
                        if (!res.ok) {
                            showToast('error', res.error || '删除项目失败');
                            return;
                        }
                        if (session.activeProjectId === id) {
                            session.activeProjectId = '';
                            session.activeProjectName = '';
                            session.activeProjectSavedAt = 0;
                            session.activeProjectDirty = false;
                            syncProjectsChromeButton();
                        }
                        projects = await listStitchProjectSummaries();
                        notifyProjectStorageFallback(res);
                    } finally {
                        busy = false;
                        if (!projDisposed) renderDialog();
                    }
                });
            });
        };

        renderDialog();
        void listStitchProjectSummaries().then((list) => {
            if (projDisposed || disposed) return;
            projects = list;
            loading = false;
            renderDialog();
        }).catch(() => {
            if (projDisposed || disposed) return;
            loading = false;
            renderDialog();
        });
    }

    function openStitchConflictDialog({ dstName, inspection }) {
        return new Promise((resolve) => {
            let settled = false;
            let dlgOverlay = null;
            let dlgModal = null;
            const finish = (choice) => {
                if (settled) return;
                settled = true;
                const remember = Boolean(dlgModal?.querySelector('[data-conflict-remember-forever]')?.checked);
                document.removeEventListener('keydown', onEsc, true);
                if (dlgOverlay) closeSubModal({ overlay: dlgOverlay });
                resolve(choice ? { choice, remember } : null);
            };
            const onEsc = (ev) => {
                if (ev.key === 'Escape') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    finish(null);
                }
            };
            const sampleNames = inspection.conflicts.slice(0, 4).map((c) => `「${esc(c.title)}」`).join('、');
            const moreText = inspection.conflicts.length > 4 ? ` 等 ${inspection.conflicts.length} 条` : '';
            const intro = inspection.totalCount <= 1
                ? `目标「${esc(dstName)}」中已存在${inspection.exactContentCount > 0 ? '相同正文或同名' : '同名'}条目 ${sampleNames}。`
                : `待处理 ${inspection.totalCount} 条，其中 ${inspection.conflictCount} 条在「${esc(dstName)}」中已存在相同正文或同名（${sampleNames}${moreText}）。`;
            const skipLabel = inspection.nonConflictCount > 0
                ? `跳过相同，只插入其余 ${inspection.nonConflictCount} 条`
                : '跳过相同条目';

            const dlg = createSubModal('发现重复条目', `
                <div class="wbo-stitch-conflict-body">
                    <p class="wbo-stitch-conflict-msg">${intro}</p>
                    <label class="wbo-stitch-check-label wbo-stitch-conflict-rem">
                        <input type="checkbox" class="wbo-stitch-checkbox" data-conflict-remember-forever>
                        <span>以后都按此处理（可在「工具 → 遇重时」改回）</span>
                    </label>
                    <div class="wbo-stitch-conflict-actions">
                        <button type="button" class="wbo-btn wbo-btn-primary" data-conflict-choice="copy">作为副本插入（加编号）</button>
                        <button type="button" class="wbo-btn wbo-stitch-conflict-secondary" data-conflict-choice="overwrite">覆盖已有条目</button>
                        <button type="button" class="wbo-btn wbo-stitch-conflict-secondary" data-conflict-choice="skip">${esc(skipLabel)}</button>
                        <button type="button" class="wbo-btn wbo-stitch-conflict-cancel" data-conflict-cancel>取消</button>
                    </div>
                </div>
            `, {
                stack: true,
                prompt: true,
                small: true,
                autoHeight: true,
                windowClass: 'wbo-stitch-conflict-modal',
                onCleanup: () => {
                    document.removeEventListener('keydown', onEsc, true);
                    if (!settled) {
                        settled = true;
                        resolve(null);
                    }
                },
            });
            dlgOverlay = dlg?.overlay || null;
            dlgModal = dlg?.modal || null;
            if (!dlgModal) {
                resolve(null);
                return;
            }
            document.addEventListener('keydown', onEsc, true);
            dlgModal.querySelectorAll('[data-conflict-choice]').forEach((btn) => {
                btn.addEventListener('click', () => finish(btn.getAttribute('data-conflict-choice')));
            });
            dlgModal.querySelector('[data-conflict-cancel]')?.addEventListener('click', () => finish(null));
        });
    }

    async function resolveDuplicateStitchPlan({ srcKind, srcName, srcPayload, srcItems, sourceUids, dstKind, dstName, dstPayload }) {
        if (srcKind === dstKind && srcName === dstName) {
            return { cancelled: false, effectiveUids: sourceUids, conflictMode: 'copy', skipIdentical: false, skippedCount: 0 };
        }
        const inspection = inspectStitchConflicts({ srcKind, srcPayload, srcItems, sourceUids, dstKind, dstPayload });
        if (inspection.conflictCount === 0) {
            return { cancelled: false, effectiveUids: sourceUids, conflictMode: 'copy', skipIdentical: false, skippedCount: 0 };
        }
        let policy = getEffectiveDuplicatePolicy();
        if (policy === 'ask') {
            const ans = await openStitchConflictDialog({ dstName, inspection });
            if (disposed || !ans) return { cancelled: true };
            policy = ans.choice;
            if (ans.remember) {
                session.duplicateChoice = policy;
                const settings = getSettings();
                settings.stitchDuplicatePolicy = policy;
                saveSettings();
                updateChromePolicyUi();
            }
        }
        if (policy === 'skip') {
            const conflictSet = new Set(inspection.conflicts.map((c) => String(c.sourceUid)));
            const remaining = sourceUids.filter((u) => !conflictSet.has(String(u)));
            return {
                cancelled: false,
                effectiveUids: remaining,
                conflictMode: 'copy',
                skipIdentical: false,
                skippedCount: sourceUids.length - remaining.length,
            };
        }
        return {
            cancelled: false,
            effectiveUids: sourceUids,
            conflictMode: policy === 'overwrite' ? 'overwrite' : 'copy',
            skipIdentical: false,
            skippedCount: 0,
        };
    }

    function openStitchCompatDialog({ dstName, unreferencedVarShells = [], missingRegexes = [] }) {
        return new Promise((resolve) => {
            let settled = false;
            let dlgOverlay = null;
            let dlgModal = null;
            const finish = (payload) => {
                if (settled) return;
                settled = true;
                document.removeEventListener('keydown', onEsc, true);
                if (dlgOverlay) closeSubModal({ overlay: dlgOverlay });
                resolve(payload);
            };
            const onEsc = (ev) => {
                if (ev.key === 'Escape') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    finish(null);
                }
            };

            const varHtml = unreferencedVarShells.length > 0 ? `
                <div class="wbo-stitch-compat-sec">
                    <div class="wbo-stitch-compat-head">发现 ${unreferencedVarShells.length} 条依赖原预设变量的条目</div>
                    <p class="wbo-stitch-compat-tip">目标「${esc(dstName)}」中未读取下列 setvar/addvar 变量，直接缝入不会生效：</p>
                    <label class="wbo-stitch-check-label wbo-stitch-compat-opt">
                        <input type="checkbox" class="wbo-stitch-checkbox" data-compat-unwrap checked>
                        <span>自动剥离变量外壳，转为直出正文</span>
                    </label>
                    <div class="wbo-stitch-compat-list">
                        ${unreferencedVarShells.slice(0, 6).map((item) => (
                            `<div class="wbo-stitch-compat-item"><b>${esc(item.title)}</b><span>变量：${esc(item.varName)}</span></div>`
                        )).join('')}
                        ${unreferencedVarShells.length > 6 ? `<div class="wbo-stitch-compat-more">…等共 ${unreferencedVarShells.length} 条</div>` : ''}
                    </div>
                </div>
            ` : '';

            const regexHtml = missingRegexes.length > 0 ? `
                <div class="wbo-stitch-compat-sec">
                    <div class="wbo-stitch-compat-head">发现 ${missingRegexes.length} 条来源预设配套正则</div>
                    <p class="wbo-stitch-compat-tip">所选条目包含自定义美化/格式标签，目标「${esc(dstName)}」中缺少以下配套正则：</p>
                    <div class="wbo-stitch-compat-list">
                        ${missingRegexes.map((rx, idx) => `
                            <label class="wbo-stitch-check-label wbo-stitch-compat-rx-row">
                                <input type="checkbox" class="wbo-stitch-checkbox" data-compat-regex-idx="${idx}" ${!rx.disabled ? 'checked' : ''}>
                                <span class="wbo-stitch-compat-rx-name">${esc(rx.scriptName)}</span>
                                <span class="wbo-stitch-compat-rx-tag">${rx.markdownOnly ? '显示美化' : '提示词生效'}${rx.disabled ? ' · 原关' : ''}</span>
                            </label>
                        `).join('')}
                    </div>
                </div>
            ` : '';

            const dlg = createSubModal('缝合兼容提醒', `
                <div class="wbo-stitch-conflict-body">
                    ${varHtml}
                    ${regexHtml}
                    <div class="wbo-stitch-conflict-actions">
                        <button type="button" class="wbo-btn wbo-btn-primary" data-compat-apply>按勾选项缝入</button>
                        <button type="button" class="wbo-btn" data-compat-raw>保持原样缝入</button>
                        <button type="button" class="wbo-btn" data-compat-cancel>取消</button>
                    </div>
                </div>
            `, {
                stack: true,
                prompt: true,
                small: true,
                autoHeight: true,
                windowClass: 'wbo-stitch-conflict-modal',
                onCleanup: () => {
                    document.removeEventListener('keydown', onEsc, true);
                    if (!settled) {
                        settled = true;
                        resolve(null);
                    }
                },
            });
            dlgOverlay = dlg?.overlay || null;
            dlgModal = dlg?.modal || null;
            if (!dlgModal) {
                resolve(null);
                return;
            }
            document.addEventListener('keydown', onEsc, true);
            dlgModal.querySelector('[data-compat-apply]')?.addEventListener('click', () => {
                const unwrap = Boolean(dlgModal?.querySelector('[data-compat-unwrap]')?.checked);
                const selectedRegexIdx = [...(dlgModal?.querySelectorAll('[data-compat-regex-idx]:checked') || [])]
                    .map((cb) => Number(cb.getAttribute('data-compat-regex-idx')))
                    .filter((i) => Number.isInteger(i) && i >= 0);
                finish({ unwrap, selectedRegexIdx });
            });
            dlgModal.querySelector('[data-compat-raw]')?.addEventListener('click', () => finish({ unwrap: false, selectedRegexIdx: [] }));
            dlgModal.querySelector('[data-compat-cancel]')?.addEventListener('click', () => finish(null));
        });
    }

    async function resolveStitchCompatPlan({
        srcKind,
        srcName,
        srcPayload,
        srcItems,
        effectiveUids,
        dstKind,
        dstName,
        dstPayload,
    }) {
        if ((srcKind === dstKind && srcName === dstName) || !dstPayload) {
            return { cancelled: false, contentOverrides: null, mergeRegexScripts: [] };
        }
        const uidSet = new Set((effectiveUids || []).map((u) => String(u)));
        const pickedEntries = (Array.isArray(srcItems) ? srcItems : []).filter((e) => uidSet.has(String(e?.uid)));
        if (pickedEntries.length === 0) {
            return { cancelled: false, contentOverrides: null, mergeRegexScripts: [] };
        }

        const { unreferencedVarShells } = inspectVariableShellCompatibility(pickedEntries, dstPayload, dstKind);
        const missingRegexes = (srcKind === 'preset' && dstKind === 'preset' && srcPayload)
            ? findMissingPresetRegexScripts(pickedEntries, srcPayload, dstPayload)
            : [];

        if (unreferencedVarShells.length === 0 && missingRegexes.length === 0) {
            return { cancelled: false, contentOverrides: null, mergeRegexScripts: [] };
        }

        const ans = await openStitchCompatDialog({ dstName, unreferencedVarShells, missingRegexes });
        if (disposed || !ans) return { cancelled: true, contentOverrides: null, mergeRegexScripts: [] };

        let contentOverrides = null;
        if (ans.unwrap && unreferencedVarShells.length > 0) {
            contentOverrides = new Map();
            for (const item of unreferencedVarShells) {
                contentOverrides.set(item.uid, item.unwrappedContent);
            }
        }
        const mergeRegexScripts = Array.isArray(ans.selectedRegexIdx)
            ? ans.selectedRegexIdx.map((idx) => missingRegexes[idx]).filter(Boolean)
            : [];
        return { cancelled: false, contentOverrides, mergeRegexScripts };
    }

    async function applyAiDraftActions(side, actions = []) {
        if (guardVirtualWrite(side, '应用 AI 建议')) return { ok: false, error: '当前目标只读' };
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        if (!targetName || (kind !== 'worldbook' && kind !== 'preset')) {
            return { ok: false, error: '请选择可写世界书或预设' };
        }
        if (!Array.isArray(actions) || actions.length === 0) {
            return { ok: false, error: '没有可应用的建议条目' };
        }
        let result = null;
        await runBusy(async () => {
            const scrollSaved = captureScrollPositions();
            result = await applyTargetDraftMutation(kind, targetName, `AI 辅助应用 ${actions.length} 项`, (payload, rec) => {
                let curPayload = payload;
                let curPending = deepClone(rec.pendingWbGroupAssigns || []);
                let appliedCount = 0;

                const resolveGroupAndAnchor = (curPay, curPend, act) => {
                    const { entries, groupConfig } = extractEntriesFromDraftPayload(kind, targetName, curPay, curPend);
                    const groups = Array.isArray(groupConfig?.groups) ? groupConfig.groups : [];
                    const matchedGroup = (act.groupId && groups.find((g) => String(g.id) === act.groupId))
                        || (act.groupName && groups.find((g) => String(g.name).trim() === act.groupName));
                    const targetGroupId = matchedGroup ? String(matchedGroup.id) : '';
                    let targetUid = null;
                    const afterUid = act.insertAfterUid || act.disableOriginalUid;
                    if (afterUid) {
                        const idx = entries.findIndex((e) => String(e.uid) === String(afterUid));
                        if (idx >= 0 && idx + 1 < entries.length) {
                            const nextEntry = entries[idx + 1];
                            const nextGid = String(groupConfig?.assignments?.[String(nextEntry.uid)] ?? '').trim();
                            if (!targetGroupId || nextGid === targetGroupId) {
                                targetUid = String(nextEntry.uid);
                            }
                        }
                    }
                    return { targetGroupId, targetUid };
                };

                for (const act of actions) {
                    if (!act || typeof act !== 'object') continue;
                    if (act.type === 'create') {
                        const { targetGroupId, targetUid } = resolveGroupAndAnchor(curPayload, curPending, act);
                        const created = applyDraftCreateEntry(kind, curPayload, {
                            title: act.title || 'AI 新建条目',
                            name: act.title || 'AI 新建条目',
                            content: act.content ?? '',
                            role: act.role,
                            position: act.position,
                            depth: act.depth,
                            order: act.order,
                            constant: act.constant,
                            keys: act.keys,
                            enabled: act.enabled !== false,
                            disable: act.enabled === false,
                        });
                        if (!created.ok) return created;
                        curPayload = created.nextPayload;
                        appliedCount += 1;
                        if (targetGroupId || targetUid !== null) {
                            const reordered = applyDraftReorderEntries(
                                kind, targetName, curPayload, [created.uid],
                                { targetUid, targetGroupId: targetGroupId || '__ungrouped__' },
                                curPending,
                            );
                            if (reordered?.ok && reordered.nextPayload) {
                                curPayload = reordered.nextPayload;
                                if (Array.isArray(reordered.nextPendingWbAssigns)) curPending = reordered.nextPendingWbAssigns;
                            }
                        }
                        if (act.disableOriginalUid) {
                            const toggled = applyDraftToggleEntry(kind, curPayload, act.disableOriginalUid, false);
                            if (toggled.ok && toggled.nextPayload) curPayload = toggled.nextPayload;
                        }
                    } else if (act.type === 'patch' && act.uid) {
                        const patch = buildInlineDraftPatch(kind, {
                            title: act.title || undefined,
                            content: act.content,
                            role: act.role,
                            position: act.position,
                            depth: act.depth,
                            order: act.order,
                            constant: act.constant,
                            keys: Array.isArray(act.keys) ? act.keys.join(', ') : undefined,
                        });
                        const patched = applyDraftPatchEntry(kind, curPayload, act.uid, patch);
                        if (!patched.ok) return patched;
                        curPayload = patched.nextPayload;
                        appliedCount += 1;
                        if (act.enabled !== undefined) {
                            const toggled = applyDraftToggleEntry(kind, curPayload, act.uid, act.enabled);
                            if (toggled.ok && toggled.nextPayload) curPayload = toggled.nextPayload;
                        }
                        if (act.groupId || act.groupName || act.insertAfterUid) {
                            const { targetGroupId, targetUid } = resolveGroupAndAnchor(curPayload, curPending, act);
                            if (targetGroupId || targetUid !== null) {
                                const reordered = applyDraftReorderEntries(
                                    kind, targetName, curPayload, [act.uid],
                                    { targetUid, targetGroupId: targetGroupId || '__ungrouped__' },
                                    curPending,
                                );
                                if (reordered?.ok && reordered.nextPayload) {
                                    curPayload = reordered.nextPayload;
                                    if (Array.isArray(reordered.nextPendingWbAssigns)) curPending = reordered.nextPendingWbAssigns;
                                }
                            }
                        }
                    } else if (act.type === 'move' && act.uid) {
                        if (act.role !== undefined || act.position !== undefined || act.depth !== undefined || act.order !== undefined) {
                            const patch = buildInlineDraftPatch(kind, {
                                role: act.role,
                                position: act.position,
                                depth: act.depth,
                                order: act.order,
                            });
                            const patched = applyDraftPatchEntry(kind, curPayload, act.uid, patch);
                            if (patched.ok && patched.nextPayload) curPayload = patched.nextPayload;
                        }
                        const { targetGroupId, targetUid } = resolveGroupAndAnchor(curPayload, curPending, act);
                        const reordered = applyDraftReorderEntries(
                            kind, targetName, curPayload, [act.uid],
                            { targetUid, targetGroupId: targetGroupId || '__ungrouped__' },
                            curPending,
                        );
                        if (reordered?.ok && reordered.nextPayload) {
                            curPayload = reordered.nextPayload;
                            if (Array.isArray(reordered.nextPendingWbAssigns)) curPending = reordered.nextPendingWbAssigns;
                        }
                        appliedCount += 1;
                    } else if (act.type === 'toggle' && act.uid) {
                        const toggled = applyDraftToggleEntry(kind, curPayload, act.uid, Boolean(act.enabled));
                        if (!toggled.ok) return toggled;
                        curPayload = toggled.nextPayload;
                        appliedCount += 1;
                    }
                }
                return { ok: true, changedCount: appliedCount, nextPayload: curPayload, nextPendingWbAssigns: curPending };
            });
            if (disposed || !result?.ok) return;
            renderAfterTargetMutation(kind, targetName);
            restoreScrollPositions(scrollSaved);
        });
        if (!result?.ok) return { ok: false, error: result?.error || '写入草稿失败' };
        return { ok: true, appliedCount: result.changedCount || actions.length, message: `已应用 ${result.changedCount || actions.length} 项到「${targetName}」草稿` };
    }

    let _openingAiModal = false;

    async function openStitchAiModalForTab(tabName) {
        clearOpenMenuStates();
        cleanupBodyPortals();
        syncChromeToolsButton();
        if (activeAiModal) {
            activeAiModal.setTab(tabName);
            return;
        }
        if (_openingAiModal) return;
        _openingAiModal = true;
        try {
            const { openStitchAiModal } = await import('./panel-stitch-ai.js');
            if (!await loadWorkbenchStyles('ai')) return;
            if (disposed || !modal.isConnected) return;
            activeAiModal = openStitchAiModal({
                initialTab: tabName,
                getSidesState: () => ({
                    left: {
                        kind: state.leftKind,
                        name: state.leftTarget,
                        items: state.leftItems,
                        groupConfig: state.leftGroupConfig,
                        syntax: state.leftSyntax,
                        selectedUids: [...state.leftSelected],
                        isVirtual: isVirtualSide('left'),
                    },
                    right: {
                        kind: state.rightKind,
                        name: state.rightTarget,
                        items: state.rightItems,
                        groupConfig: state.rightGroupConfig,
                        syntax: state.rightSyntax,
                        selectedUids: [...state.rightSelected],
                        isVirtual: isVirtualSide('right'),
                    },
                }),
                getSettings,
                saveSettings,
                onApplyActions: applyAiDraftActions,
                onJumpToEntry: (jumpSide, jumpUid) => {
                    if ((globalThis.innerWidth || 1024) <= 767) activeAiModal?.close?.();
                    jumpToSyntaxIssue(jumpSide, jumpUid, { requireSyntaxIssue: false });
                },
                onClose: () => {
                    activeAiModal = null;
                },
            });
        } catch (err) {
            if (!disposed) showToast('error', `打开 AI 辅助失败：${err?.message || err}`);
        } finally {
            _openingAiModal = false;
        }
    }

    let _stitchFlowBusy = false;

    async function performStitch(direction, uids, { insertBeforeUid = null, dropGroupId = '' } = {}) {
        if (state.stitchBusy || _stitchFlowBusy) return;
        _stitchFlowBusy = true;
        try {
        if (state.loadingLeft || state.loadingRight) {
            showToast('info', '正在读取目标内容，请稍候');
            return;
        }
        const virtSrc = direction === 'left-to-right' ? 'left' : 'right';
        const virtDst = direction === 'left-to-right' ? 'right' : 'left';
        if (isVirtualSide(virtSrc) || isVirtualSide(virtDst)) {
            showToast('info', '临时载入的 JSON 仅用于对比，请先导入保存再缝合');
            return;
        }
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
                render({ preserveScroll: true });
                void syncFavoriteStoreWithSettings(settings).then((syncRes) => {
                    if (!syncRes.ok) {
                        showToast('warning', syncRes.error || '收藏正文写入失败，已保留原内容');
                    }
                });
            }
            return;
        }

        if ((srcKind !== 'favorites' && !srcName) || !dstName) {
            showToast('warning', '请先在目标栏选择世界书或预设');
            return;
        }

        const srcRec = (srcKind === 'worldbook' || srcKind === 'preset')
            ? await ensureInitialSnapshot(srcKind, srcName)
            : null;
        if (disposed) return;
        const dstSnapRec = await ensureInitialSnapshot(dstKind, dstName);
        if (disposed) return;
        const srcItems = srcSide === 'left' ? state.leftItems : state.rightItems;
        const plan = await resolveDuplicateStitchPlan({
            srcKind,
            srcName,
            srcPayload: srcRec?.draftPayload || null,
            srcItems,
            sourceUids: cleanUids,
            dstKind,
            dstName,
            dstPayload: dstSnapRec?.draftPayload || null,
        });
        if (disposed || plan.cancelled) return;
        if (plan.effectiveUids.length === 0) {
            if (srcSide === 'left') state.leftSelected.clear();
            else state.rightSelected.clear();
            showToast('info', `已跳过 ${plan.skippedCount} 条重复条目`);
            renderAfterSingleSideMutation(srcSide);
            return;
        }
        const compatPlan = await resolveStitchCompatPlan({
            srcKind,
            srcName,
            srcPayload: srcRec?.draftPayload || null,
            srcItems,
            effectiveUids: plan.effectiveUids,
            dstKind,
            dstName,
            dstPayload: dstSnapRec?.draftPayload || null,
        });
        if (disposed || compatPlan.cancelled) return;

        await runBusy(async () => {
            const scrollSaved = captureScrollPositions();
            const res = await applyTargetDraftMutation(dstKind, dstName, ({ summary }) => `复制 ${summary.changedCount} 条到「${dstName}」`, (dstDraftPayload, dstRec) => {
                const stitched = applyDraftStitchEntries({
                    srcKind,
                    srcPayload: srcRec?.draftPayload || null,
                    srcItems,
                    sourceUids: plan.effectiveUids,
                    dstKind,
                    dstPayload: dstDraftPayload,
                    skipIdentical: plan.skipIdentical,
                    conflictMode: plan.conflictMode,
                    insertBeforeUid,
                    dropGroupId,
                    contentOverrides: compatPlan.contentOverrides,
                    mergeRegexScripts: compatPlan.mergeRegexScripts,
                });
                if (!stitched.ok) return stitched;
                const changedCount = stitched.summary?.changedCount || 0;
                if (changedCount === 0) {
                    return { ok: false, skippedAll: true, summary: stitched.summary };
                }
                let nextPendingWbAssigns = deepClone(dstRec.pendingWbGroupAssigns || []);
                if (dstKind === 'worldbook' && dropGroupId && dropGroupId !== '__ungrouped__' && Array.isArray(stitched.addedKeys) && stitched.addedKeys.length > 0) {
                    nextPendingWbAssigns.push({ groupId: dropGroupId, uids: stitched.addedKeys });
                }
                return {
                    ok: true,
                    nextPayload: stitched.nextPayload,
                    nextPendingWbAssigns,
                    summary: stitched.summary,
                    addedKeys: stitched.addedKeys,
                };
            });

            if (srcSide === 'left') state.leftSelected.clear();
            else state.rightSelected.clear();

            if (!res.ok) {
                if (res.skippedAll) {
                    showToast('info', '未新增条目');
                    render({ preserveScroll: true });
                    return;
                }
                showToast('error', res.error || '复制缝合失败');
                return;
            }

            const { addedCount = 0, overwrittenCount = 0, regexAddedCount = 0 } = res.summary || {};
            const skippedCount = plan.skippedCount || res.summary?.skippedCount || 0;
            const unwrappedCount = compatPlan.contentOverrides?.size || 0;
            if (overwrittenCount > 0 || skippedCount > 0 || unwrappedCount > 0 || regexAddedCount > 0) {
                const noticeParts = [];
                if (addedCount > 0) noticeParts.push(`新增 ${addedCount} 条`);
                if (overwrittenCount > 0) noticeParts.push(`覆盖 ${overwrittenCount} 条`);
                if (skippedCount > 0) noticeParts.push(`跳过相同 ${skippedCount} 条`);
                if (unwrappedCount > 0) noticeParts.push(`剥离变量壳 ${unwrappedCount} 条`);
                if (regexAddedCount > 0) noticeParts.push(`同步正则 ${regexAddedCount} 条`);
                showToast('info', `已写入「${dstName}」草稿：${noticeParts.join('，')}`);
            }
            render({ preserveScroll: false });
            restoreScrollPositions(scrollSaved);
        });
        } finally {
            _stitchFlowBusy = false;
        }
    }

    /**
     * 迁移到对侧对应位置：有差异条目原位更新对侧同名条目，仅本侧条目插到「上一个双方共有条目」正下方（纯内存草稿）。
     */
    async function handleMigrateToCounterpart(side, uids) {
        if (state.stitchBusy) return;
        if (state.loadingLeft || state.loadingRight) {
            showToast('info', '正在读取目标内容，请稍候');
            return;
        }
        const dstSide = side === 'left' ? 'right' : 'left';
        if (guardVirtualWrite(side, '迁移') || guardVirtualWrite(dstSide, '作为迁移目标')) return;
        const srcKind = side === 'left' ? state.leftKind : state.rightKind;
        const dstKind = dstSide === 'left' ? state.leftKind : state.rightKind;
        const srcName = side === 'left' ? state.leftTarget : state.rightTarget;
        const dstName = dstSide === 'left' ? state.leftTarget : state.rightTarget;
        if (srcKind === 'favorites' || dstKind === 'favorites') {
            showToast('info', '收藏库不支持原位迁移，请使用整批复制');
            return;
        }
        if (!srcName || !dstName) {
            showToast('warning', '请先在两侧分别选择世界书或预设');
            return;
        }
        if (srcKind !== dstKind) {
            showToast('info', '原位迁移仅支持同类型（世界书↔世界书、预设↔预设）');
            return;
        }

        const srcItems = side === 'left' ? state.leftItems : state.rightItems;
        const selectedSet = new Set((uids || []).map((u) => String(u)));
        if (selectedSet.size === 0) {
            showToast('warning', '请先选择要迁移的条目');
            return;
        }

        const srcGroupCfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
        const groupNameById = new Map(
            (Array.isArray(srcGroupCfg?.groups) ? srcGroupCfg.groups : [])
                .map((g) => [String(g.id), String(g.name)]),
        );
        const groupIdByUid = srcGroupCfg?.assignments && typeof srcGroupCfg.assignments === 'object'
            ? srcGroupCfg.assignments
            : {};

        const pairs = [];
        let lastAnchor = '';
        for (const item of srcItems) {
            const uid = String(item.uid);
            const counterpart = item.counterpartUid === null || item.counterpartUid === undefined
                ? ''
                : String(item.counterpartUid);
            if (counterpart) lastAnchor = counterpart;
            if (!selectedSet.has(uid)) continue;
            if (item.stitchStatus === 'same') continue;
            pairs.push({
                sourceUid: uid,
                targetUid: counterpart || null,
                anchorTargetUid: counterpart ? counterpart : (lastAnchor || null),
                groupName: groupNameById.get(String(groupIdByUid[uid] ?? '')) || '',
            });
        }

        if (pairs.length === 0) {
            showToast('info', '所选条目与对侧完全一致，无需迁移');
            return;
        }

        await runBusy(async () => {
            const srcRec = await ensureInitialSnapshot(srcKind, srcName);
            const scrollSaved = captureScrollPositions();
            const res = await applyTargetDraftMutation(dstKind, dstName, ({ summary }) => `迁移 ${summary.changedCount} 条到「${dstName}」`, (dstDraftPayload) => {
                const migrated = applyDraftMigrateEntries({
                    srcKind,
                    srcPayload: srcRec?.draftPayload || null,
                    dstKind,
                    dstPayload: dstDraftPayload,
                    plans: pairs,
                });
                if (!migrated.ok) return migrated;
                if ((migrated.summary?.changedCount || 0) === 0) {
                    return { ok: false, skippedAll: true, summary: migrated.summary };
                }
                return { ok: true, nextPayload: migrated.nextPayload, summary: migrated.summary };
            });

            if (side === 'left') state.leftSelected.clear();
            else state.rightSelected.clear();

            if (!res.ok) {
                if (res.skippedAll) {
                    showToast('info', '没有可迁移的差异（对侧已是最新）');
                    render({ preserveScroll: true });
                    return;
                }
                showToast('error', res.error || '迁移失败');
                return;
            }
            render({ preserveScroll: false });
            restoreScrollPositions(scrollSaved);
        });
    }

    async function performUndo(side = 'left') {
        if (state.stitchBusy) return;
        const records = sideUndoRecords(side);
        if (records.length === 0) return;
        const record = records[records.length - 1];
        const stackIndex = session.undoStack.indexOf(record);
        await runBusy(async () => {
            const targetKey = record.targetKey || stitchDraftKey(record.targetKind, record.targetName || record.targetWorldName || '');
            const rec = session.drafts.get(targetKey);
            if (!rec || !record.prevPayload) {
                if (stackIndex >= 0) session.undoStack.splice(stackIndex, 1);
                showToast('error', '未找到可撤回的内存快照');
                return;
            }
            if (stackIndex >= 0) session.undoStack.splice(stackIndex, 1);
            rec.draftPayload = record.prevPayload;
            rec.dirty = Boolean(record.prevDirty);
            rec.pendingWbGroupAssigns = record.prevPendingAssigns || [];
            invalidateSideCaches(rec.kind, rec.name);

            const scrollSaved = captureScrollPositions();
            refreshPanesForTarget(rec.kind, rec.name);
            markActiveProjectDirty();
            showToast('success', `已撤回：${record.label || '上次修改'}`);
            renderAfterTargetMutation(rec.kind, rec.name);
            restoreScrollPositions(scrollSaved);
        });
    }

    async function handleDeleteEntries(side, uids) {
        if (state.stitchBusy) return;
        if (guardVirtualWrite(side, '删除条目')) return;
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const cleanUids = [...new Set((uids || []).map((u) => String(u ?? '').trim()).filter(Boolean))];
        if (cleanUids.length === 0) return;

        if (kind === 'favorites') {
            if (cleanUids.length > 1) {
                const ok = await openConfirmDialog({
                    title: '移出收藏库',
                    message: `确定要将所选的 ${cleanUids.length} 条从收藏库移出吗？此批量移出不可通过顶部「撤回」恢复。`,
                    confirmText: '确认移出',
                    cancelText: '取消',
                    danger: true,
                });
                if (!ok) return;
            }
            const settings = getSettings();
            let removed = 0;
            let lastRemoved = null;
            let lastIdx = -1;
            for (const id of cleanUids) {
                const curIdx = Array.isArray(settings.favoriteEntries)
                    ? settings.favoriteEntries.findIndex((f) => f.id === id)
                    : -1;
                const curRec = curIdx >= 0 ? settings.favoriteEntries[curIdx] : null;
                const curBody = curRec ? resolveFavoriteBody(curRec, getFavoriteBodyLookup()) : '';
                const r = removeFavoriteEntryById(settings, id);
                if (r.ok) {
                    removed += 1;
                    lastRemoved = { ...r.removed, content: curBody };
                    lastIdx = curIdx;
                }
            }
            if (removed > 0) {
                saveSettings();
                window.dispatchEvent(new Event('wbo:favorites-changed'));
                void syncFavoriteStoreWithSettings(settings, { persistIndexOnSuccess: false });
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                const exp = side === 'left' ? state.leftExpanded : state.rightExpanded;
                for (const id of cleanUids) {
                    sel.delete(id);
                    exp.delete(id);
                }
                if (state.leftKind === 'favorites') syncFavoritesPaneData('left');
                if (state.rightKind === 'favorites') syncFavoritesPaneData('right');
                recomputeAlignment();
                if (removed === 1 && lastRemoved) {
                    showFavUndoToast(`已移出收藏库「${lastRemoved.title || '(无标题)'}」`, lastRemoved, lastIdx);
                } else {
                    render({ preserveScroll: true });
                }
            }
            return;
        }

        if (!targetName) return;
        await runBusy(async () => {
            const scrollSaved = captureScrollPositions();
            const items = side === 'left' ? state.leftItems : state.rightItems;
            const deletedTitle = items.find((entry) => String(entry.uid) === cleanUids[0])?.title || '条目';
            const res = await applyTargetDraftMutation(kind, targetName, ({ deletedCount }) => (
                cleanUids.length > 1 ? `批量删除 ${deletedCount} 条` : `删除「${deletedTitle}」`
            ), (draftPayload) => (
                applyDraftDeleteEntries(kind, draftPayload, cleanUids)
            ));
            if (!res.ok) {
                showToast('error', res.error || '删除条目失败');
                return;
            }
            const sel = side === 'left' ? state.leftSelected : state.rightSelected;
            const exp = side === 'left' ? state.leftExpanded : state.rightExpanded;
            for (const id of cleanUids) {
                sel.delete(id);
                exp.delete(id);
                state.draftEdits.delete(draftKeyFor(side, kind, targetName, id));
            }
            renderAfterTargetMutation(kind, targetName);
            restoreScrollPositions(scrollSaved);
        });
    }

    let _favJumpSeq = 0;

    async function handleJumpToFavoriteSource(side, favUid) {
        const items = side === 'left' ? state.leftItems : state.rightItems;
        const entry = items.find((e) => String(e.uid) === String(favUid));
        if (!entry || !entry.sourceName) {
            showToast('info', '该收藏条目未记录来源世界书或预设');
            return;
        }
        const jumpSeq = ++_favJumpSeq;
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
        if (disposed || jumpSeq !== _favJumpSeq) return;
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
                    refreshPaneList(side);
                }
        }

        const listEl = root.querySelector(`[data-pane-list="${side}"]`);
        const rowEl = listEl?.querySelector(`[data-stitch-row="${side}"][data-entry-uid="${cssAttrEscape(matched.uid)}"]`);
        if (rowEl) {
            try { scrollWithinContainer(listEl, rowEl, { block: 'center' }); } catch { /* mock DOM */ }
            rowEl.classList.add('is-jump-highlight');
            setTimeout(() => rowEl.classList.remove('is-jump-highlight'), 1800);
        }
    }

    /**
     * 重命名当前栏的世界书 / 预设。
     * - 默认「仅改显示名（别名）」：不碰磁盘文件、不触发酒馆重载，0 闪退风险，也不破坏任何绑定；
     * - 世界书可选「同时改原生文件名」：串行 + 防重入 + 先写后删（宿主层实现），并提示绑定影响；
     * - 预设只提供别名（酒馆预设文件名由宿主管理，直接改名会丢注入顺序）。
     */
    function currentBookKind(side) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        return kind === 'preset' ? 'preset' : (kind === 'worldbook' ? 'worldbook' : '');
    }

    function currentBookName(side) {
        return String((side === 'left' ? state.leftTarget : state.rightTarget) ?? '').trim();
    }

    async function handleSaveAsCopy(side) {
        const kind = currentBookKind(side);
        const name = currentBookName(side);
        if (!kind || !name) return;
        const next = await openInlineTextPrompt({
            title: '另存为副本',
            label: '新名称',
            initialValue: `${name} 副本`,
            placeholder: '输入新世界书 / 预设名称',
            confirmText: '另存',
        });
        if (disposed) return;
        const clean = String(next ?? '').trim();
        if (!clean) return;
        const virtual = state.virtualTargets.get(`${kind}::${name}`);
        const committed = commitOpenInlineEditsToDrafts(side);
        if (!committed.ok) {
            showToast('error', committed.error || '行内编辑无法进入草稿，另存已取消。');
            return;
        }
        const draftRec = getDraftRecord(kind, name);
        await runBusy(async () => {
            const payloadToSave = virtual?.rawPayload || draftRec?.draftPayload || null;
            const res = payloadToSave
                ? await saveImportedBookDirect(kind, clean, payloadToSave, { background: true })
                : await saveBookAsCopyDirect(kind, name, clean);
            if (disposed) return;
            if (!res.ok) {
                showToast('error', res.error || '另存失败');
                return;
            }
            if (kind === 'preset') {
                state.presetNames = [...new Set([...state.presetNames, clean])].sort(compareZhCn);
            } else if (typeof _callbacks.onRefresh === 'function') {
                _callbacks.onRefresh();
            }
            showToast('success', `已另存为「${clean}」`);
            await loadSide(side, clean, { explicitKind: kind, skipDirtyCheck: true });
        });
    }

    async function handleExportJson(side) {
        const kind = currentBookKind(side);
        const name = currentBookName(side);
        if (!kind || !name) return;
        const virtual = state.virtualTargets.get(`${kind}::${name}`);
        const draftRec = getDraftRecord(kind, name);
        let payload;
        if (virtual) {
            payload = virtual.rawPayload || null;
        } else if (draftRec?.draftPayload) {
            const committed = commitOpenInlineEditsToDrafts(side);
            if (!committed.ok) {
                showToast('error', committed.error || '行内编辑无法进入草稿，导出已取消。');
                return;
            }
            payload = draftRec.draftPayload;
        } else if (kind === 'preset') {
            payload = await fetchPresetPayloadUncached(name);
        } else {
            payload = await fetchWorldInfoUncached(name);
        }
        if (disposed) return;
        if (!payload || typeof payload !== 'object') {
            showToast('error', `无法读取「${name}」的内容`);
            return;
        }
        try {
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
            triggerBlobDownload(blob, `${name.replace(/[\\/:*?"<>|]/g, '_')}.json`);
            showToast('success', `已导出「${name}」`);
        } catch (err) {
            showToast('error', `导出失败：${err?.message || err}`);
        }
    }

    async function handleImportJson(side) {
        const browseKind = side === 'left' ? state.leftBrowseKind : state.rightBrowseKind;
        let kind = (browseKind === 'worldbook' || browseKind === 'preset')
            ? browseKind
            : (currentBookKind(side) || 'worldbook');
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.json,application/json';
        fileInput.style.display = 'none';
        document.body.appendChild(fileInput);
        pendingFileInputs.add(fileInput);
    const cleanupFileInput = () => {
        pendingFileInputs.delete(fileInput);
        try {
            fileInput.value = '';
            fileInput.remove();
        } catch { /* ignore */ }
        };
        fileInput.addEventListener('cancel', cleanupFileInput);
        fileInput.addEventListener('change', async () => {
        let file = fileInput.files?.[0];
        cleanupFileInput();
        if (!file || disposed) {
            file = null;
            return;
        }
        const fileName = String(file.name ?? '');
        const lowMemoryMobile = isLowMemMobile();
        const sizePolicy = getStitchJsonImportSizeAction(file.size, lowMemoryMobile);
        if (sizePolicy.action === 'block') {
            const limitMb = Math.round(sizePolicy.blockBytes / (1024 * 1024));
            showToast('warning', `文件超过 ${limitMb} MB 安全上限，已阻止读取以避免内存耗尽`);
            file = null;
            return;
        }
        if (sizePolicy.action === 'confirm') {
            const sizeMb = (Number(file.size) / (1024 * 1024)).toFixed(1);
            const limitMb = Math.round(sizePolicy.confirmBytes / (1024 * 1024));
            const proceed = await openConfirmDialog({
                title: '确认读取大型 JSON',
                message: `该文件约 ${sizeMb} MB，超过 ${limitMb} MB 的常规读取提示线。继续读取可能占用较多内存，是否继续？`,
                confirmText: '继续读取',
                cancelText: '取消',
            });
            if (!proceed || disposed) {
                file = null;
                return;
            }
        }
        let raw;
        try {
            raw = await file.text();
        } catch (err) {
            if (!disposed) showToast('error', `读取文件失败：${err?.message || err}`);
            return;
        } finally {
            file = null;
        }
            if (disposed) return;
        let checked = validateImportedBookJson(raw, kind);
        raw = null;
            if (!checked.ok && checked.mismatch && checked.detectedKind) {
                const detectedLabel = checked.detectedKind === 'preset' ? '酒馆预设' : '酒馆世界书';
                const currentLabel = kind === 'preset' ? '预设' : '世界书';
                const switchOk = await openConfirmDialog({
                    title: '文件类型与当前栏不一致',
                    message: `检测到该文件为${detectedLabel}（共 ${checked.count} 条），而当前栏处于「${currentLabel}」模式。是否切换到${detectedLabel}模式并继续导入？`,
                    confirmText: `切换到${checked.detectedKind === 'preset' ? '预设' : '世界书'}并导入`,
                    cancelText: '取消',
                });
                if (disposed || !switchOk) return;
                kind = checked.detectedKind;
                if (side === 'left') state.leftBrowseKind = kind;
                else state.rightBrowseKind = kind;
                checked = { ok: true, kind, data: checked.data, count: checked.count };
            }
            if (!checked.ok) {
                showToast('error', checked.error);
                return;
            }
            const baseName = fileName.replace(/\.json$/i, '').trim()
                || (checked.kind === 'preset' ? '导入的预设' : '导入的世界书');
            const name = await openInlineTextPrompt({
                title: '导入 JSON',
                label: '名称（同时用作临时标识）',
                initialValue: baseName,
                placeholder: '输入载入后的名称',
                confirmText: '继续',
            });
            if (disposed) return;
            const clean = String(name ?? '').trim();
            if (!clean) return;

            // 仅临时载入对比：不写盘，数据只存在本次会话内存
            const tempOnly = await openConfirmDialog({
                title: '选择载入方式',
                message: '是否仅临时载入当前栏做对比 / 缝合？（临时载入只存在内存，不会写入酒馆）',
                confirmText: '仅临时载入',
                cancelText: '保存进酒馆',
                dismissValue: null,
            });
            if (disposed || tempOnly === null) return;
            if (tempOnly) {
                const existingRealLower = new Set(
                    (checked.kind === 'preset' ? state.presetNames : allWorldNames())
                        .map((n) => String(n ?? '').trim().toLowerCase()),
                );
                let virtualName = clean;
                if (existingRealLower.has(virtualName.toLowerCase())
                    || state.virtualTargets.has(`${checked.kind}::${virtualName}`)) {
                    let seq = 1;
                    virtualName = `${clean} (临时)`;
                    while (existingRealLower.has(virtualName.toLowerCase())
                        || state.virtualTargets.has(`${checked.kind}::${virtualName}`)) {
                        seq += 1;
                        virtualName = `${clean} (临时 ${seq})`;
                    }
                }
                const data = checked.data;
                const entries = checked.kind === 'preset'
                    ? extractPresetEntriesForStitch(data)
                    : extractWorldbookEntriesForStitchFromPayload(data);
                const groupConfig = checked.kind === 'preset'
                    ? discoverPresetPromptGroups(virtualName, data, null)
                    : null;
                state.virtualTargets.set(`${checked.kind}::${virtualName}`, {
                    entries,
                    groupConfig,
                    rawPayload: data,
                });
                showToast('info', `已临时载入「${virtualName}」(${entries.length} 条)，不会写入酒馆`);
                await loadSide(side, virtualName, { explicitKind: checked.kind });
                return;
            }
            await runBusy(async () => {
                const res = await saveImportedBookDirect(checked.kind, clean, checked.data);
                if (disposed) return;
                if (!res.ok) {
                    showToast('error', res.error || '导入失败');
                    return;
                }
                if (checked.kind === 'preset') {
                    const refreshed = await fetchPresetNames({ signal: windowReads.signal });
                    if (disposed) return;
                    state.presetNames = [...new Set([...state.presetNames, ...refreshed, clean])].sort(compareZhCn);
                } else if (typeof _callbacks?.onRefresh === 'function') {
                    _callbacks.onRefresh();
                }
                showToast('success', `已导入并保存为「${clean}」`);
                await loadSide(side, clean, { explicitKind: checked.kind });
            });
        });
    cleanupBodyPortals();
    const committed = commitOpenInlineEditsToDrafts();
    if (!committed.ok) {
        showToast('error', committed.error || '行内编辑无法进入草稿，导入已取消。');
        cleanupFileInput();
        return;
    }
    releaseCleanStitchSnapshots(session);
    fileInput.click();
}

    /** 预设分组新建（纯内存草稿，可带选中条目：多选底栏「归入新分组」） */
    async function handleCreatePresetGroup(side, uids = []) {
        if (guardVirtualWrite(side, '新建预设分组')) return;
        const presetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const groupConfig = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
        if (!presetName || (side === 'left' ? state.leftKind : state.rightKind) !== 'preset') return;
        const name = await openInlineTextPrompt({
            title: uids.length > 0 ? `归入新分组（${uids.length} 条）` : '新建预设分组',
            label: '分组名称',
            initialValue: '',
            placeholder: '例如：核心规则',
            confirmText: '创建',
        });
        if (disposed) return;
        const clean = String(name ?? '').trim();
        if (!clean) return;
        await runBusy(async () => {
            const scrollSaved = captureScrollPositions();
            const res = await applyTargetDraftMutation('preset', presetName, `新建分组「${clean}」`, (draftPayload) => (
                applyDraftCreatePresetGroup(draftPayload, clean, uids, { presetName, groupConfig })
            ));
            if (disposed) return;
            if (!res.ok) {
                showToast('error', res.error || '创建预设分组失败');
                return;
            }
            state.presetGroupMenu = null;
            renderAfterTargetMutation('preset', presetName);
            restoreScrollPositions(scrollSaved);
        });
    }

    async function handleRenamePresetGroup(side, groupId) {
        if (guardVirtualWrite(side, '重命名预设分组')) return;
        const presetName = side === 'left' ? state.leftTarget : state.rightTarget;
        if (!presetName || !groupId) return;
        const groupCfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
        const group = (groupCfg?.groups || []).find((g) => String(g.id) === String(groupId));
        const name = await openInlineTextPrompt({
            title: '重命名预设分组',
            label: '新分组名',
            initialValue: group?.name || '',
            placeholder: '输入新的分组名称',
            confirmText: '保存',
        });
        if (disposed) return;
        const clean = String(name ?? '').trim();
        if (!clean || clean === group?.name) return;
        await runBusy(async () => {
            const scrollSaved = captureScrollPositions();
            const res = await applyTargetDraftMutation('preset', presetName, `重命名分组「${clean}」`, (draftPayload) => (
                applyDraftRenamePresetGroup(draftPayload, groupId, clean, { presetName, groupConfig: groupCfg })
            ));
            if (disposed) return;
            if (!res.ok) {
                showToast('error', res.error || '重命名分组失败');
                return;
            }
            state.presetGroupMenu = null;
            renderAfterTargetMutation('preset', presetName);
            restoreScrollPositions(scrollSaved);
        });
    }

    async function handleDissolvePresetGroup(side, groupId) {
        if (guardVirtualWrite(side, '解散预设分组')) return;
        const presetName = side === 'left' ? state.leftTarget : state.rightTarget;
        if (!presetName || !groupId) return;
        const groupCfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
        const group = (groupCfg?.groups || []).find((g) => String(g.id) === String(groupId));
        const confirmed = await openConfirmDialog({
            title: '解散预设分组',
            message: `解散分组「${group?.name || ''}」？组内所有条目会原地保留，不会删除任何条目。`,
            confirmText: '解散分组',
            cancelText: '取消',
            danger: true,
        });
        if (disposed || !confirmed) return;
        await runBusy(async () => {
            const scrollSaved = captureScrollPositions();
            const res = await applyTargetDraftMutation('preset', presetName, '解散分组', (draftPayload) => (
                applyDraftDissolvePresetGroup(draftPayload, groupId, { presetName })
            ));
            if (disposed) return;
            if (!res.ok) {
                showToast('error', res.error || '解散分组失败');
                return;
            }
            state.presetGroupMenu = null;
            renderAfterTargetMutation('preset', presetName);
            restoreScrollPositions(scrollSaved);
        });
    }

    async function handleDeletePresetGroupWithEntries(side, groupId) {
        if (guardVirtualWrite(side, '删除预设分组及条目')) return;
        const presetName = side === 'left' ? state.leftTarget : state.rightTarget;
        if (!presetName || !groupId) return;
        const groupCfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
        const group = (groupCfg?.groups || []).find((g) => String(g.id) === String(groupId));
        const confirmedIds = getPresetGroupMemberIds(groupCfg, groupId);
        const confirmed = await openConfirmDialog({
            title: '删除分组及组内全部条目',
            message: `确定从当前草稿删除分组「${group?.name || ''}」以及组内的 ${confirmedIds.length} 条条目吗？（可通过「撤回」恢复，点击「保存」才写入酒馆）`,
            confirmText: '确认删除分组及条目',
            cancelText: '取消',
            danger: true,
        });
        if (disposed || !confirmed) return;
        await runBusy(async () => {
            const scrollSaved = captureScrollPositions();
            const res = await applyTargetDraftMutation('preset', presetName, `删除分组「${group?.name || ''}」及条目`, (draftPayload) => (
                applyDraftDeletePresetGroupWithEntries(draftPayload, groupId, { presetName, confirmedIds })
            ));
            if (disposed) return;
            if (!res.ok) {
                showToast('error', res.error || '删除分组及条目失败');
                return;
            }
            state.presetGroupMenu = null;
            renderAfterTargetMutation('preset', presetName);
            restoreScrollPositions(scrollSaved);
        });
    }

    async function openRenameTargetDialog(side) {
        if (guardVirtualWrite(side, '重命名')) return;
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const realName = side === 'left' ? state.leftTarget : state.rightTarget;
        if (!realName || kind === 'favorites') return;
        const settings = getSettings();
        const isPreset = kind === 'preset';
        const aliasMap = isPreset ? (settings.presetAliases || {}) : (settings.aliases || {});
        const currentAlias = String(aliasMap[realName] ?? '').trim();
        const worldNames = [...getWorldNames()];

        const { modal, overlay } = createSubModal(
            isPreset ? '重命名预设' : '重命名世界书',
            `
                <div class="wbo-stitch-rename">
                    <div class="wbo-stitch-rename-origin">原文件名：<code>${esc(realName)}</code></div>
                    ${isPreset ? '' : `
                        <div class="wbo-stitch-rename-modes" role="radiogroup" aria-label="重命名方式">
                            <label class="wbo-stitch-rename-mode is-selected">
                                <input type="radio" name="wbo-rename-mode" value="alias" checked>
                                <span><strong>仅改显示名</strong><em>推荐 · 不改文件、不影响绑定</em></span>
                            </label>
                            <label class="wbo-stitch-rename-mode">
                                <input type="radio" name="wbo-rename-mode" value="real">
                                <span><strong>同时修改酒馆原生文件名</strong><em>会写盘并迁移角色卡 / 人设 / 全局绑定</em></span>
                            </label>
                        </div>
                        <div class="wbo-stitch-rename-warn" data-rename-warn hidden>若该书已绑定角色卡、User 人设或全局激活，改名会同步迁移这些绑定；未打开的旧聊天与脚本里写死的书名需自行确认。</div>
                    `}
                    <label class="wbo-stitch-rename-field">
                        <span data-rename-label>${isPreset ? '显示名称' : '显示名称（别名）'}</span>
                        <input type="text" class="wbo-input" data-rename-input value="${esc(currentAlias || realName)}" spellcheck="false" autocomplete="off">
                    </label>
                    <div class="wbo-stitch-rename-status" data-rename-status></div>
                    <div class="wbo-stitch-rename-foot">
                        <button type="button" class="wbo-stitch-chip-btn" data-rename-reset ${currentAlias ? '' : 'hidden'}>恢复原名</button>
                        <span class="wbo-spacer"></span>
                        <button type="button" class="wbo-stitch-chip-btn" data-rename-cancel>取消</button>
                        <button type="button" class="wbo-stitch-chip-btn is-primary" data-rename-save>保存</button>
                    </div>
                </div>
            `,
            { stack: true, small: true, autoHeight: true, windowClass: 'wbo-stitch-rename-modal' },
        );
        if (!modal) return;

        const input = modal.querySelector('[data-rename-input]');
        const statusEl = modal.querySelector('[data-rename-status]');
        const warnEl = modal.querySelector('[data-rename-warn]');
        const labelEl = modal.querySelector('[data-rename-label]');
        const saveBtn = modal.querySelector('[data-rename-save]');
        const getMode = () => modal.querySelector('input[name="wbo-rename-mode"]:checked')?.value || 'alias';
        const setStatus = (text, isError = false) => {
            if (!statusEl) return;
            statusEl.textContent = text || '';
            statusEl.classList.toggle('is-error', Boolean(isError));
        };

        modal.querySelectorAll('input[name="wbo-rename-mode"]').forEach((radio) => {
            radio.addEventListener('change', () => {
                const isReal = getMode() === 'real';
                if (warnEl) warnEl.hidden = !isReal;
                if (labelEl) labelEl.textContent = isReal ? '新文件名' : '显示名称（别名）';
                if (input) input.value = isReal ? realName : (currentAlias || realName);
                setStatus('');
            });
        });

        modal.querySelector('[data-rename-reset]')?.addEventListener('click', () => {
            if (input) input.value = realName;
            setStatus('');
        });
        const close = () => closeSubModal({ overlay });
        modal.querySelector('[data-rename-cancel]')?.addEventListener('click', close);

    const saveImpl = async () => {
            const mode = getMode();
            const value = String(input?.value ?? '').trim();
            const isReal = mode === 'real';

            if (!value) {
                setStatus(isReal ? '文件名不能为空' : '名称不能为空', true);
                return;
            }
            if (/[\\/:*?"<>|]/.test(value)) {
                setStatus('不能包含 \\ / : * ? " < > | 等非法字符', true);
                return;
            }

            if (!isReal) {
                const nextAlias = value === realName ? '' : value;
                if (isPreset) {
                    if (!settings.presetAliases || typeof settings.presetAliases !== 'object') settings.presetAliases = {};
                    if (nextAlias) settings.presetAliases[realName] = nextAlias;
                    else delete settings.presetAliases[realName];
                } else {
                    if (nextAlias) settings.aliases[realName] = nextAlias;
                    else delete settings.aliases[realName];
                }
                saveSettings();
                close();
                showToast('success', nextAlias ? `已改名为「${nextAlias}」` : '已恢复原文件名');
                render({ preserveScroll: true });
                return;
            }

            // 原生改名：与已有书名冲突要提前拦截（不区分大小写）
            if (value.toLowerCase() !== realName.toLowerCase() && worldNames.some((n) => String(n).toLowerCase() === value.toLowerCase())) {
                setStatus(`已存在同名世界书「${value}」`, true);
                return;
            }
            if (value === realName) {
                setStatus('文件名没有变化', true);
                return;
            }
            if (saveBtn instanceof HTMLButtonElement) saveBtn.disabled = true;
            setStatus('正在改名并同步绑定...');
            for (const s of ['left', 'right']) {
                if (state[s + 'Kind'] === 'worldbook' && state[s + 'Target'] === realName) {
                    const committed = commitOpenInlineEditsToDrafts(s);
                    if (!committed.ok) {
                        setStatus(committed.error || '行内编辑未保存，已取消改名。', true);
                        showToast('error', committed.error || '行内编辑未保存，已取消改名。');
                        return;
                    }
                }
            }
        const res = await realRenameWorldbook(realName, value, settings);
            const migratedToNew = Boolean(res.migratedToNew);
            if (!res.ok && !migratedToNew) {
                setStatus(res.error || '改名失败', true);
                showToast('error', res.error || '改名失败');
                return;
            }
            delete settings.aliases[value];
            delete settings.aliases[realName];
            saveSettings();

            const oldDraftKey = stitchDraftKey('worldbook', realName);
            const newDraftKey = stitchDraftKey('worldbook', value);
            const migratedDraft = session.drafts.get(oldDraftKey);
            if (migratedDraft) {
                session.drafts.delete(oldDraftKey);
                if (migratedDraft.dirty) {
                    migratedDraft.name = value;
                    session.drafts.set(newDraftKey, migratedDraft);
                }
            }
            for (const u of session.undoStack) {
                if (u && u.targetKey === oldDraftKey) {
                    u.targetKey = newDraftKey;
                    u.targetName = value;
                    u.targetWorldName = value;
                }
            }
            for (const s of ['left', 'right']) {
                const mem = state[s + 'Memory'];
                if (mem?.worldbook === realName) mem.worldbook = value;
                const cache = state[s + 'Cache'];
                if (cache?.worldbook?.target === realName) cache.worldbook = null;
                const sMem = state[s + 'ScrollMem'];
                const oldScrollKey = `worldbook::${realName}`;
                if (sMem?.has(oldScrollKey)) {
                    const top = sMem.get(oldScrollKey);
                    sMem.delete(oldScrollKey);
                    sMem.set(`worldbook::${value}`, top);
                }
            }
            close();
            if (disposed) return;
            const m = res.migrated || {};
            const summary = [m.chars ? `${m.chars} 张角色卡` : '', m.extras ? `${m.extras} 条附加绑定` : '', m.personas ? `${m.personas} 个人设` : ''].filter(Boolean).join('、');
            if (res.ok) {
                showToast('success', `已改名为「${value}」${summary ? `，同步更新 ${summary}` : ''}`);
            } else {
                showToast('warning', res.error || `已改名为「${value}」，但旧文件清理失败，请稍后手动处理旧文件`);
            }
            const otherSide = side === 'left' ? 'right' : 'left';
            const reloadOther = state[otherSide + 'Kind'] === 'worldbook' && state[otherSide + 'Target'] === realName;
            await loadSide(side, value, { explicitKind: kind, skipDirtyCheck: true });
            if (!disposed && reloadOther) {
                await loadSide(otherSide, value, { explicitKind: 'worldbook', skipDirtyCheck: true });
            }
    };

    let renameSaving = false;
    const save = async () => {
        if (renameSaving) return;
        renameSaving = true;
        if (saveBtn instanceof HTMLButtonElement) saveBtn.disabled = true;
        try {
            await saveImpl();
        } finally {
            renameSaving = false;
            if (saveBtn instanceof HTMLButtonElement) saveBtn.disabled = false;
        }
    };

    saveBtn?.addEventListener('click', save);
        input?.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' && !ev.isComposing) {
                ev.preventDefault();
                void save();
            }
        });
        if (input && isDesktopAutoFocusAllowed()) {
            input.focus({ preventScroll: true });
            input.select();
        }
    }

    async function handleCreateTarget(side) {
        const browseKind = side === 'left' ? state.leftBrowseKind : state.rightBrowseKind;
        const isPreset = browseKind === 'preset';
        const name = await openInlineTextPrompt({
            title: isPreset ? '新建空白预设' : '新建空白世界书',
            label: isPreset ? '输入新预设名称：' : '输入新世界书名称：',
            placeholder: isPreset ? '例如：我的自定义预设' : '例如：我的缝合汇总书',
            confirmText: '创建并载入',
        });
        if (disposed || !name || !String(name).trim()) return;
        const committed = commitOpenInlineEditsToDrafts(side);
        if (!committed.ok) {
            showToast('error', committed.error || '行内编辑无法进入草稿，新建已取消。');
            return;
        }
        await runBusy(async () => {
            const res = isPreset
                ? await createEmptyPresetDirect(name)
                : await createEmptyWorldbookDirect(name);
            if (disposed) return;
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
            await loadSide(side, createdName, { explicitKind: isPreset ? 'preset' : 'worldbook', skipDirtyCheck: true });
        });
    }

    async function createEntryFromFields(side, fields) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        if (!targetName || kind === 'favorites') {
            showToast('warning', `请先选择${kind === 'preset' ? '预设' : '世界书'}`);
            return false;
        }
        const title = String(fields?.title ?? '').trim();
        const content = String(fields?.content ?? '');
        if (!title) {
            showToast('warning', '请填写条目标题');
            return false;
        }
        const scrollSaved = captureScrollPositions();
        let draftFields;
        if (kind === 'preset') {
            const role = String(fields?.role ?? 'system');
            draftFields = { name: title, content, role, enabled: true };
        } else {
            const trigger = String(fields?.trigger ?? 'constant');
            const keysRaw = String(fields?.keys ?? '');
            const keys = keysRaw.split(/[,，\n]/).map((k) => k.trim()).filter(Boolean);
            draftFields = {
                title,
                content,
                constant: trigger === 'constant',
                keys: trigger === 'constant' ? [] : keys,
                disable: false,
            };
        }
        const res = await applyTargetDraftMutation(kind, targetName, `新建条目「${title}」`, (draftPayload) => (
            applyDraftCreateEntry(kind, draftPayload, draftFields)
        ));
        if (disposed) return false;
        if (!res.ok) {
            showToast('error', res.error || '新建条目失败');
            return false;
        }
        state.createEntrySide = null;
        renderAfterTargetMutation(kind, targetName);
        restoreScrollPositions(scrollSaved);
        return true;
    }

    async function handleCreateEntrySubmit(side, formEl) {
        if (guardVirtualWrite(side, '新建条目')) return false;
        const fields = readNewEntryFields(formEl);
        if (!String(fields.title ?? '').trim()) {
            showToast('warning', '请填写条目标题');
            return false;
        }
        return runBusy(() => createEntryFromFields(side, fields));
    }

    function updateCapsuleState() {
        for (const side of ['left', 'right']) {
            const undoBtn = root.querySelector(`[data-capsule-undo="${side}"]`);
            if (!undoBtn) continue;
            const records = sideUndoRecords(side);
            const cnt = records.length;
            undoBtn.hidden = cnt === 0;
            undoBtn.disabled = cnt === 0 || state.stitchBusy;
            undoBtn.title = describeStitchUndoRecords(records);
            undoBtn.textContent = cnt > 0 ? `撤回 (${cnt})` : '撤回';
        }
        updateChromeAuditDot();
    }

    async function duplicateEntryInPane(side, uid) {
        if (guardVirtualWrite(side, '复制条目')) return;
        const { kind, targetName } = side === 'left'
            ? { kind: state.leftKind, targetName: state.leftTarget }
            : { kind: state.rightKind, targetName: state.rightTarget };
        if (!targetName || kind === 'favorites') return;
        const fields = state.draftEdits.get(draftKeyFor(side, kind, targetName, uid));
        await runBusy(async () => {
            const res = await applyTargetDraftMutation(kind, targetName, ({ title }) => `复制为「${title}」`, (payload, record) => (
                applyDraftDuplicateEntry(kind, targetName, payload, uid, record.pendingWbGroupAssigns,
                    fields?.dirty ? buildInlineDraftPatch(kind, fields) : undefined)
            ));
            if (!res.ok) {
                showToast('error', res.error || '复制条目失败');
                return;
            }
            // WHY: opening the fresh copy used to shove the rest of the list out of view.
            // Keep both rows collapsed; the copy is still one tap away from editing.
            const expanded = side === 'left' ? state.leftExpanded : state.rightExpanded;
            expanded.delete(res.uid);
            if (!state.draftEdits.get(draftKeyFor(side, kind, targetName, uid))?.dirty) expanded.delete(uid);
            if (side === 'left') {
                state.leftStatusFilter = 'all';
                state.leftOnlyEnabled = false;
                state.leftQuery = '';
            } else {
                state.rightStatusFilter = 'all';
                state.rightOnlyEnabled = false;
                state.rightQuery = '';
            }
            renderAfterTargetMutation(kind, targetName);
            const list = root.querySelector(`[data-pane-list="${side}"]`);
            const copy = list?.querySelector(`[data-entry-uid="${cssAttrEscape(res.uid)}"]`);
            if (copy) scrollWithinContainer(list, copy, { block: 'center', behavior: 'auto' });
        });
    }

    // -------------------------------------------------------------------------
    // Handle-less direct row drag-to-copy (desktop >6px, iOS 260ms long-press)
    // -------------------------------------------------------------------------
    function startRowPointerDrag(ev, rowEl, sourceSide, anchorUid) {
        if (state.stitchBusy) return;
        activeDragAbort?.();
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
        let emptyDropHint = null;
        let favDropGroupId = null;
        let edgeRaf = 0;
        let edgeTimer = 0;
        let edgeScroller = null;
        let edgeDirection = 0;
    let hitRaf = 0;
    let pendingHit = null;
    const dragWrapCache = new WeakMap();

        const sourcePane = root.querySelector(`[data-stitch-pane="${sourceSide}"]`);
        const sourceList = root.querySelector(`[data-pane-list="${sourceSide}"]`);
        const targetPane = root.querySelector(`[data-stitch-pane="${targetSide}"]`);
        const targetList = root.querySelector(`[data-pane-list="${targetSide}"]`);
        const canReorderSamePane = srcKind !== 'favorites' && Boolean(srcName);
        // 收藏库：可把条目直接拖到本栏上方的收藏分组胶囊上快速移组，也可跨栏复制到另一侧世界书/预设
        const canFavGroupDrag = srcKind === 'favorites' && dragUids.length === 1;

        const updateGhostLabel = (mode = 'neutral', favGroupName = '') => {
            if (!ghost) return;
            const titleText = anchorItem?.title || '条目';
            if (mode === 'fav-group') {
                ghost.textContent = `移入分组：${favGroupName || '分组'}`;
                return;
            }
            if (mode === 'stitch-other') {
                ghost.textContent = dragUids.length > 1
                    ? `复制 ${dragUids.length} 条 (+)`
                    : `复制：${titleText}`;
                return;
            }
            if (mode === 'reorder-self') {
                ghost.textContent = `调序：${titleText}`;
                return;
            }
            const dstReady = dstKind === 'favorites' || Boolean(dstName);
            const bothFavorites = srcKind === 'favorites' && dstKind === 'favorites';
            const canCross = dstReady && !bothFavorites;
            ghost.textContent = dragUids.length > 1
                ? `拖动 ${dragUids.length} 条`
                : `${canCross ? '复制' : '拖动'}：${titleText}`;
        };

        const clearDropVisuals = ({ keepFavHighlight = false } = {}) => {
            if (targetPane) targetPane.classList.remove('is-drop-target');
            if (sourcePane) sourcePane.classList.remove('is-drop-target');
            if (dropMarker) {
                dropMarker.remove();
                dropMarker = null;
            }
            if (emptyDropHint) {
                emptyDropHint.remove();
                emptyDropHint = null;
            }
            if (edgeTimer) { clearTimeout(edgeTimer); edgeTimer = 0; }
            if (edgeRaf) { cancelAnimationFrame(edgeRaf); edgeRaf = 0; }
            edgeDirection = 0;
            edgeScroller = null;
            if (!keepFavHighlight) {
                root.querySelectorAll('[data-fav-group-pill].is-fav-drop-target').forEach((el) => el.classList.remove('is-fav-drop-target'));
                favDropGroupId = null;
            }
        };

        const blockTouchScroll = (touchEv) => {
            if (dragging) {
                try { touchEv.preventDefault(); } catch { /* ignore */ }
            }
        };
        // iOS 长按预设分组头/条目时禁止弹出系统文本选择框与放大镜（输入框内除外）
        const blockNativeSelection = (ev) => {
            const t = ev.target instanceof Element ? ev.target : null;
            if (t?.closest?.('input, textarea, [contenteditable="true"]')) return;
            try { ev.preventDefault(); } catch { /* ignore */ }
        };

        const cleanup = () => {
            if (holdTimer) {
                clearTimeout(holdTimer);
                holdTimer = 0;
            }
            if (activeDragAbort === cleanup) activeDragAbort = null;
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
            window.removeEventListener('blur', cleanup);
            document.removeEventListener('visibilitychange', onVisibilityAbort);
            window.removeEventListener('touchmove', blockTouchScroll, { capture: true });
            window.removeEventListener('contextmenu', blockNativeSelection, true);
            window.removeEventListener('selectstart', blockNativeSelection, true);
            root.querySelectorAll('.wbo-stitch-list').forEach((el) => { el.style.touchAction = ''; });
            if (edgeRaf) { cancelAnimationFrame(edgeRaf); edgeRaf = 0; }
            if (edgeTimer) { clearTimeout(edgeTimer); edgeTimer = 0; }
            if (hitRaf) { cancelAnimationFrame(hitRaf); hitRaf = 0; }
            pendingHit = null;
        };
        activeDragAbort = cleanup;

        const computeDropInPane = (paneEl, listEl, mode, clientX, clientY) => {
            if (!paneEl || !listEl) return null;
            if (!pointInElement(mode === 'reorder-self' ? listEl : paneEl, clientX, clientY)) return null;

            const listRect = listEl.getBoundingClientRect();
            // 手指跨入另一栏时绝不立即滚屏：只有在最外缘 24px 停留 250ms 后才启动 rAF 平滑自动滚
            const edge = 24;
            const atTop = clientY < listRect.top + edge;
            const atBottom = clientY > listRect.bottom - edge;
            if (isTouch && (atTop || atBottom)) {
                const dir = atTop ? -1 : 1;
                if (edgeDirection !== dir || edgeScroller !== listEl) {
                    edgeDirection = dir;
                    edgeScroller = listEl;
                    if (edgeTimer) clearTimeout(edgeTimer);
                    if (edgeRaf) { cancelAnimationFrame(edgeRaf); edgeRaf = 0; }
                    edgeTimer = setTimeout(() => {
                        edgeTimer = 0;
                        const step = () => {
                            if (!dragging || !edgeScroller || !edgeDirection) { edgeRaf = 0; return; }
                            const before = edgeScroller.scrollTop;
                            edgeScroller.scrollTop = before + edgeDirection * 4;
                            if (Math.abs(edgeScroller.scrollTop - before) < 0.5) { edgeRaf = 0; return; }
                            edgeRaf = requestAnimationFrame(step);
                        };
                        edgeRaf = requestAnimationFrame(step);
                    }, 250);
                }
            } else if (edgeDirection !== 0) {
                edgeDirection = 0;
                edgeScroller = null;
                if (edgeTimer) { clearTimeout(edgeTimer); edgeTimer = 0; }
                if (edgeRaf) { cancelAnimationFrame(edgeRaf); edgeRaf = 0; }
            }
            if (!isTouch) {
                if (atTop) listEl.scrollTop -= 10;
                else if (atBottom) listEl.scrollTop += 10;
            }

    const section = findStitchGroupDrop(listEl, clientY);
    const dropGroupId = section?.getAttribute('data-group-section-id') || '';
    const wrapScope = section || listEl;
    let wraps = dragWrapCache.get(wrapScope);
    if (!wraps) {
        wraps = [...wrapScope.querySelectorAll('.wbo-stitch-entry-wrap[data-entry-uid]')];
        dragWrapCache.set(wrapScope, wraps);
    }
    let lo = 0;
    let hi = wraps.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const rect = wraps[mid].getBoundingClientRect();
        if (clientY < rect.top + rect.height / 2) hi = mid;
        else lo = mid + 1;
    }
    const before = wraps[lo];
            const markerEdge = before?.getBoundingClientRect().top
                ?? (wraps.at(-1) || section)?.getBoundingClientRect().bottom
                ?? listRect.top + 8;
            const markerTop = Math.max(0, markerEdge - listRect.top + listEl.scrollTop);
            const insertBeforeUid = before?.getAttribute('data-entry-uid') ?? null;
            return { mode, paneEl, listEl, insertBeforeUid, dropGroupId, markerTop, empty: !section && wraps.length === 0 };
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
            // WHY: Readiness on the opposite side only matters when a cross-pane drop is made.
            dragging = true;
            root.classList.add('is-dragging');
            document.body?.classList?.add('wbo-stitch-dragging-lock');
            try { window.getSelection?.()?.removeAllRanges?.(); } catch { /* ignore */ }
            try { rowEl.setPointerCapture?.(pointerId); } catch { /* ignore */ }
            window.addEventListener('contextmenu', blockNativeSelection, true);
            window.addEventListener('selectstart', blockNativeSelection, true);
            if (isTouch) {
                window.addEventListener('touchmove', blockTouchScroll, { capture: true, passive: false });
                root.querySelectorAll('.wbo-stitch-list').forEach((el) => { el.style.touchAction = 'none'; });
            }

            const dragSet = new Set(dragUids);
            root.querySelectorAll(`[data-pane-list="${sourceSide}"] .wbo-stitch-entry-wrap[data-entry-uid]`).forEach((wrap) => {
                if (dragSet.has(wrap.getAttribute('data-entry-uid'))) {
                    wrap.querySelector('.wbo-stitch-entry-row')?.classList.add('is-dragging-source');
                }
            });
            ghost = document.createElement('div');
            ghost.className = 'wbo-stitch-drag-ghost wbo-theme-scope';
            applyThemeClass(ghost);
            updateGhostLabel();
            // GPU 合成位移：每帧只改 transform，避免 left/top 触发重排（iOS 上卡顿的主因）
            ghost.style.left = '0px';
            ghost.style.top = '0px';
            ghost.style.transform = `translate3d(${lastX + 12}px, ${lastY - 20}px, 0)`;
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
                ghost.style.transform = `translate3d(${lastX + 12}px, ${lastY - 20}px, 0)`;
            }
            if (canFavGroupDrag) {
                // WHY: A favorite can change groups only on its own pills. Across panes it is a copy.
                const hit = document.elementFromPoint?.(lastX, lastY)?.closest?.('[data-fav-group-pill]');
                if (hit && sourcePane?.contains(hit)) {
                    const gid = hit.getAttribute('data-fav-group-id') || FAVORITE_GROUP_ALL;
                    if (favDropGroupId !== gid) {
                        root.querySelectorAll('[data-fav-group-pill].is-fav-drop-target').forEach((el) => el.classList.remove('is-fav-drop-target'));
                        hit.classList.add('is-fav-drop-target');
                        favDropGroupId = gid;
                    }
                    clearDropVisuals({ keepFavHighlight: true });
                    pendingHit = null;
                    updateGhostLabel('fav-group', hit.textContent?.trim());
                    return;
                } else if (favDropGroupId) {
                    root.querySelectorAll('[data-fav-group-pill].is-fav-drop-target').forEach((el) => el.classList.remove('is-fav-drop-target'));
                    favDropGroupId = null;
                }
            }
            // 命中计算放进 rAF 节流，避免每个 touchmove 同步重复触发布局重算
            pendingHit = { x: lastX, y: lastY };
            if (hitRaf) return;
            hitRaf = requestAnimationFrame(() => {
                hitRaf = 0;
                const point = pendingHit;
                pendingHit = null;
                if (!point || !dragging) return;
                const drop = computeDropInTarget(point.x, point.y);
                if (!drop) {
                    clearDropVisuals();
                    updateGhostLabel();
                    return;
                }
                updateGhostLabel(drop.mode);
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
                if (dropMarker) dropMarker.style.top = `${drop.markerTop}px`;
                if (emptyDropHint?.parentElement !== drop.listEl || !drop.empty) {
                    emptyDropHint?.remove();
                    emptyDropHint = null;
                }
                if (drop.empty && drop.mode === 'stitch-other' && dstKind !== 'favorites' && !emptyDropHint) {
                    emptyDropHint = document.createElement('div');
                    emptyDropHint.className = 'wbo-stitch-empty-drop-hint';
                    emptyDropHint.textContent = '松手复制到此处';
                    drop.listEl.appendChild(emptyDropHint);
                }
            });
        };

        const onUp = (upEv) => {
            if (upEv.pointerId !== pointerId) return;
            const wasDragging = dragging;
            const hit = wasDragging && canFavGroupDrag
                ? document.elementFromPoint?.(upEv.clientX, upEv.clientY)?.closest?.('[data-fav-group-pill]')
                : null;
            const favTarget = hit && sourcePane?.contains(hit) ? hit.getAttribute('data-fav-group-id') : null;
            const drop = wasDragging && favTarget === null ? computeDropInTarget(upEv.clientX, upEv.clientY) : null;
            const favUid = anchorUid;
            cleanup();
            if (wasDragging) armDragReleaseClickGuard(root, rowEl, pointerId);
            if (wasDragging && favTarget !== null) {
                if (favTarget !== FAVORITE_GROUP_ALL) moveFavoriteById(sourceSide, favUid, favTarget);
                return;
            }
            if (drop) {
                if (drop.mode === 'reorder-self') {
                    void performEntryReorder(sourceSide, dragUids, drop.insertBeforeUid, drop.dropGroupId);
                } else {
                    const dir = sourceSide === 'left' ? 'left-to-right' : 'right-to-left';
                    performStitch(dir, dragUids, { insertBeforeUid: drop.insertBeforeUid, dropGroupId: drop.dropGroupId || '' });
                }
            } else if (wasDragging && !dstName && dstKind !== 'favorites' && pointInElement(targetPane, upEv.clientX, upEv.clientY)) {
                showToast('info', '请先在另一栏选择目标世界书或预设');
            }
        };

        const onCancel = (cancelEv) => {
            if (cancelEv.pointerId !== pointerId) return;
            cleanup();
        };

        const onKeyDown = (keyEv) => {
            if (keyEv.key === 'Escape') cleanup();
        };
        const onVisibilityAbort = () => {
            if (document.hidden) cleanup();
        };

        window.addEventListener('pointermove', onMove, { capture: true, passive: false });
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('blur', cleanup);
        document.addEventListener('visibilitychange', onVisibilityAbort);
    }

    async function performEntryReorder(side, sourceUids, targetUid, targetGroupId) {
        if (state.stitchBusy || guardVirtualWrite(side, '调整顺序')) return;
        const kind = state[side + 'Kind'];
        const targetName = state[side + 'Target'];
        if (kind === 'favorites' || !targetName) return;
        await runBusy(async () => {
            const res = await applyTargetDraftMutation(kind, targetName, '调整条目顺序', (payload, record) => (
                applyDraftReorderEntries(kind, targetName, payload, sourceUids, { targetUid, targetGroupId }, record.pendingWbGroupAssigns)
            ));
            if (!res.ok) showToast('error', res.error || '调整条目顺序失败');
            else renderAfterTargetMutation(kind, targetName);
        });
    }

    async function performGroupReorder(side, sourceGroupId, targetGroupId) {
        if (state.stitchBusy || !sourceGroupId || sourceGroupId === targetGroupId || guardVirtualWrite(side, '调整分组顺序')) return;
        const kind = state[side + 'Kind'];
        const targetName = state[side + 'Target'];
        const groupConfig = state[side + 'GroupConfig'];
        if (!targetName || kind === 'favorites' || !groupConfig?.groups?.length) return;
        const ids = groupConfig.groups.map((group) => String(group.id));
        const nextIds = moveBefore(ids, new Set([sourceGroupId]), targetGroupId);
        if (nextIds.every((id, index) => id === ids[index])) return;
        await runBusy(async () => {
            const res = await applyTargetDraftMutation(kind, targetName, '调整分组顺序', (payload, record) => (
                kind === 'preset'
                    ? applyDraftReorderPresetGroups(payload, nextIds, groupConfig)
                    : { ok: true, nextPendingWbAssigns: [...record.pendingWbGroupAssigns, { orderedGroupIds: nextIds }] }
            ));
            if (!res.ok) showToast('error', res.error || '调整分组顺序失败');
            else renderAfterTargetMutation(kind, targetName);
        });
    }

/** 整组跨栏复制：源分组不动，目标栏按原顺序整批落入（同名分组优先）。 */
async function handleCopyGroupToOtherPane(side, groupId) {
    if (state.stitchBusy || _stitchFlowBusy) return;
    _stitchFlowBusy = true;
    try {
        return await handleCopyGroupToOtherPaneImpl(side, groupId);
    } finally {
        _stitchFlowBusy = false;
    }
}

async function handleCopyGroupToOtherPaneImpl(side, groupId) {
        if (state.stitchBusy) return;
        if (state.loadingLeft || state.loadingRight) {
            showToast('info', '正在读取目标内容，请稍候');
            return;
        }
        const dstSide = side === 'left' ? 'right' : 'left';
        if (guardVirtualWrite(side, '跨栏拷贝分组') || guardVirtualWrite(dstSide, '作为拷贝目标')) return;
        const srcKind = side === 'left' ? state.leftKind : state.rightKind;
        const dstKind = dstSide === 'left' ? state.leftKind : state.rightKind;
        const srcName = side === 'left' ? state.leftTarget : state.rightTarget;
        const dstName = dstSide === 'left' ? state.leftTarget : state.rightTarget;
        if (srcKind === 'favorites' || dstKind === 'favorites' || !srcName || !dstName) {
            showToast('info', '\u8bf7\u5148\u5728\u53e6\u4e00\u680f\u9009\u62e9\u4e16\u754c\u4e66\u6216\u9884\u8bbe');
            return;
        }
        const groupCfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
        if (srcKind === dstKind && srcName === dstName) {
            showToast('info', '请在另一栏选择一个目标');
            return;
        }
        const sourceEntries = side === 'left' ? state.leftRawEntries : state.rightRawEntries;
        const targetGroups = dstSide === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
        const group = buildGroupedSectionsForEntries(sourceEntries, groupCfg)?.find((item) => item.id === groupId);
        if (!group?.entries.length) {
            showToast('info', '该分组下没有条目');
            return;
        }
        const srcRec = await ensureInitialSnapshot(srcKind, srcName);
        if (disposed) return;
        const dstSnapRec = await ensureInitialSnapshot(dstKind, dstName);
        if (disposed) return;
        const groupUids = group.entries.map((entry) => String(entry.uid));
        const plan = await resolveDuplicateStitchPlan({
            srcKind,
            srcName,
            srcPayload: srcRec?.draftPayload || null,
            srcItems: sourceEntries,
            sourceUids: groupUids,
            dstKind,
            dstName,
            dstPayload: dstSnapRec?.draftPayload || null,
        });
        if (disposed || plan.cancelled) return;
        if (plan.effectiveUids.length === 0) {
            showToast('info', `已跳过 ${plan.skippedCount} 条重复条目`);
            return;
        }
        const compatPlan = await resolveStitchCompatPlan({
            srcKind,
            srcName,
            srcPayload: srcRec?.draftPayload || null,
            srcItems: sourceEntries,
            effectiveUids: plan.effectiveUids,
            dstKind,
            dstName,
            dstPayload: dstSnapRec?.draftPayload || null,
        });
        if (disposed || compatPlan.cancelled) return;
        await runBusy(async () => {
            const res = await applyTargetDraftMutation(dstKind, dstName, ({ summary }) => (
                `复制「${group.name}」的 ${summary.changedCount} 条到「${dstName}」`
            ), (dstPayload, dstRec) => {
                const copied = applyDraftCopyEntryGroup({
                    srcKind,
                    srcPayload: srcRec?.draftPayload,
                    srcGroupName: group.name,
                    sourceUids: plan.effectiveUids,
                    dstKind,
                    dstPayload,
                    skipIdentical: plan.skipIdentical,
                    conflictMode: plan.conflictMode,
                    contentOverrides: compatPlan.contentOverrides,
                    mergeRegexScripts: compatPlan.mergeRegexScripts,
                });
                if (!copied.ok) return copied;
                const match = targetGroups?.groups?.find((item) => item.name === group.name);
                if (dstKind === 'worldbook' && match && copied.addedKeys.length) {
                    copied.nextPendingWbAssigns = [...dstRec.pendingWbGroupAssigns, { groupId: match.id, uids: copied.addedKeys }];
                }
                return copied;
            });
            if (!res.ok) {
                showToast('error', res.error || '整组复制失败');
                return;
            }
            const { addedCount = 0, overwrittenCount = 0, regexAddedCount = 0 } = res.summary || {};
            const skippedCount = plan.skippedCount || 0;
            const unwrappedCount = compatPlan.contentOverrides?.size || 0;
            if (overwrittenCount > 0 || skippedCount > 0 || unwrappedCount > 0 || regexAddedCount > 0) {
                const noticeParts = [];
                if (addedCount > 0) noticeParts.push(`新增 ${addedCount} 条`);
                if (overwrittenCount > 0) noticeParts.push(`覆盖 ${overwrittenCount} 条`);
                if (skippedCount > 0) noticeParts.push(`跳过相同 ${skippedCount} 条`);
                if (unwrappedCount > 0) noticeParts.push(`剥离变量壳 ${unwrappedCount} 条`);
                if (regexAddedCount > 0) noticeParts.push(`同步正则 ${regexAddedCount} 条`);
                showToast('info', `已复制分组至「${dstName}」草稿：${noticeParts.join('，')}`);
            }
            render({ preserveScroll: true });
        });
    }

    function startGroupPointerDrag(ev, side, sourceGroupId, gripEl) {
        if (state.stitchBusy) return;
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        if (kind === 'favorites' || !state[side + 'Target']) return;
        activeDragAbort?.();
        const listEl = root.querySelector(`[data-pane-list="${side}"]`);
        if (!listEl) return;
        const pointerId = ev.pointerId;
        const isTouch = ev.pointerType === 'touch' || ev.pointerType === 'pen';
        const startX = ev.clientX;
        const startY = ev.clientY;
        let dragging = false;
        let holdTimer = 0;
        let dropMarker = null;
        let targetGroupId = null;
        let moveRaf = 0;
        let pendingMove = null;
        const raf = (fn) => (typeof globalThis.requestAnimationFrame === 'function'
            ? globalThis.requestAnimationFrame(fn) : setTimeout(fn, 16));
        const cancelRaf = (id) => (typeof globalThis.cancelAnimationFrame === 'function'
            ? globalThis.cancelAnimationFrame(id) : clearTimeout(id));
        const otherSide = side === 'left' ? 'right' : 'left';
        const otherPane = root.querySelector(`[data-stitch-pane="${otherSide}"]`);
        const otherList = otherPane?.querySelector('[data-pane-list]');
        const dstKind = otherSide === 'left' ? state.leftKind : state.rightKind;
        const dstName = otherSide === 'left' ? state.leftTarget : state.rightTarget;
        const canCopy = Boolean(dstName && dstKind !== 'favorites');
        let targetPaneMarker = null;
        if (!isTouch) {
            ev.preventDefault();
        }
        ev.stopPropagation();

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
            if (moveRaf) {
                cancelRaf(moveRaf);
                moveRaf = 0;
            }
            pendingMove = null;
            if (activeDragAbort === cleanup) activeDragAbort = null;
            if (dropMarker) {
                dropMarker.remove();
                dropMarker = null;
            }
            root.classList.remove('is-dragging');
            document.body?.classList?.remove('wbo-stitch-dragging-lock');
            root.querySelectorAll('.wbo-stitch-pane.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
            if (targetPaneMarker) { targetPaneMarker.remove(); targetPaneMarker = null; }
            try {
                if (gripEl.hasPointerCapture?.(pointerId)) gripEl.releasePointerCapture(pointerId);
            } catch { /* ignore */ }
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onCancel, true);
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('blur', cleanup);
            document.removeEventListener('visibilitychange', onVisibilityAbort);
            window.removeEventListener('touchmove', blockTouchScroll, { capture: true });
        };
        activeDragAbort = cleanup;

        const armDrag = () => {
            holdTimer = 0;
            if (dragging) return;
            dragging = true;
            root.classList.add('is-dragging');
            document.body?.classList?.add('wbo-stitch-dragging-lock');
            try { gripEl.setPointerCapture?.(pointerId); } catch { /* ignore */ }
            if (isTouch) {
                window.addEventListener('touchmove', blockTouchScroll, { capture: true, passive: false });
            }
        };

        if (isTouch) {
            holdTimer = setTimeout(armDrag, 260);
        }

        const applyMove = (point) => {
            const crossPaneDrop = canCopy && pointInElement(otherList, point.x, point.y);
            if (otherPane) otherPane.classList.toggle('is-drop-target', crossPaneDrop);
            if (crossPaneDrop) {
                if (!targetPaneMarker) {
                    targetPaneMarker = document.createElement('div');
                    targetPaneMarker.className = 'wbo-stitch-empty-drop-hint';
                    targetPaneMarker.textContent = '松手复制整组到此处';
                    otherList.appendChild(targetPaneMarker);
                }
                if (dropMarker) { dropMarker.remove(); dropMarker = null; }
                return;
            }
            if (targetPaneMarker) { targetPaneMarker.remove(); targetPaneMarker = null; }
            const listRect = listEl.getBoundingClientRect();
            if (point.x < listRect.left || point.x > listRect.right
                || point.y < listRect.top || point.y > listRect.bottom) {
                targetGroupId = sourceGroupId;
                dropMarker?.remove();
                dropMarker = null;
                return;
            }
            const secs = [...listEl.querySelectorAll('.wbo-stitch-group-sec[data-group-section-id]')]
                .filter((el) => el.getAttribute('data-group-section-id') !== '__ungrouped__');
            let markerTop = 4;
            targetGroupId = null;
            let matched = false;
            for (const sec of secs) {
                const r = sec.getBoundingClientRect();
                if (point.y < r.top + r.height / 2) {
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
        const onMove = (moveEv) => {
            if (moveEv.pointerId !== pointerId) return;
            if (!dragging) {
                if (isTouch) {
                    if (Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY) > 8) cleanup();
                    return;
                }
                if (Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY) < 10) return;
                armDrag();
            }
            if (!isTouch) moveEv.preventDefault();
            pendingMove = { x: moveEv.clientX, y: moveEv.clientY };
            if (moveRaf) return;
            moveRaf = raf(() => {
                moveRaf = 0;
                const point = pendingMove;
                pendingMove = null;
                if (point && dragging) applyMove(point);
            });
        };

        const onUp = (upEv) => {
            if (upEv.pointerId !== pointerId) return;
            if (moveRaf) {
                cancelRaf(moveRaf);
                moveRaf = 0;
            }
            if (pendingMove && dragging) applyMove(pendingMove);
            pendingMove = null;
            const didDrag = dragging;
            const dstGid = targetGroupId;
            const didCross = canCopy && pointInElement(otherList, upEv.clientX, upEv.clientY);
            const didReorder = pointInElement(listEl, upEv.clientX, upEv.clientY) && Boolean(dropMarker);
            cleanup();
            if (didDrag) {
                armDragReleaseClickGuard(root, gripEl, pointerId);
                if (didCross) {
                    void handleCopyGroupToOtherPane(side, sourceGroupId);
                } else if (didReorder && dstGid !== sourceGroupId) {
                    void performGroupReorder(side, sourceGroupId, dstGid);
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
        const onVisibilityAbort = () => {
            if (document.hidden) cleanup();
        };

        window.addEventListener('pointermove', onMove, { capture: true, passive: false });
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('blur', cleanup);
        document.addEventListener('visibilitychange', onVisibilityAbort);
    }

    // -------------------------------------------------------------------------
    // Mobile draggable split divider (adjust top/bottom ratio 25%..75%)
    // -------------------------------------------------------------------------
    function startSplitDividerDrag(ev, handleEl) {
        activeDragAbort?.();
        const panesWrap = root.querySelector('.wbo-stitch-panes');
        if (!panesWrap) return;
        const rect = panesWrap.getBoundingClientRect();
        if (rect.height <= 40) return;
        const pointerId = ev.pointerId;
        ev.preventDefault();
        try { handleEl.setPointerCapture?.(pointerId); } catch { /* ignore */ }

        const cleanup = () => {
            if (activeDragAbort === cleanup) activeDragAbort = null;
            try {
                if (handleEl.hasPointerCapture?.(pointerId)) handleEl.releasePointerCapture(pointerId);
            } catch { /* ignore */ }
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onEnd, true);
            window.removeEventListener('pointercancel', onEnd, true);
            window.removeEventListener('blur', cleanup);
            document.removeEventListener('visibilitychange', onVisibilityAbort);
        };
        activeDragAbort = cleanup;

        const onMove = (moveEv) => {
            if (moveEv.pointerId !== pointerId) return;
            const relY = moveEv.clientY - rect.top;
            const pct = Math.max(25, Math.min(75, Math.round((relY / rect.height) * 100)));
            state.splitRatio = pct;
            panesWrap.style.setProperty('--wbo-split-top', `${pct}%`);
            panesWrap.style.setProperty('--wbo-split-bottom', `${100 - pct}%`);
            if (!paneRaf && typeof globalThis.requestAnimationFrame === 'function') {
                paneRaf = globalThis.requestAnimationFrame(() => {
                    paneRaf = 0;
                    syncPaneCompactHeads();
                });
            }
        };
        const onEnd = (endEv) => {
            if (endEv.pointerId !== pointerId) return;
            cleanup();
        };
        const onVisibilityAbort = () => {
            if (document.hidden) cleanup();
        };
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onEnd, true);
        window.addEventListener('pointercancel', onEnd, true);
        window.addEventListener('blur', cleanup);
        document.addEventListener('visibilitychange', onVisibilityAbort);
    }

    // -------------------------------------------------------------------------
    // Rendering helpers
    // -------------------------------------------------------------------------
    function renderInlinePanelHtml(side, entry) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        if (kind === 'favorites') {
            return `
                <div class="wbo-stitch-inline-panel" data-inline-panel="${esc(side)}:${esc(entry.uid)}">
                    <div class="wbo-stitch-inline-meta is-count-only">
                        <span>正文 · ${String(entry.content || '').length} 字</span>
                    </div>
                    <pre class="wbo-stitch-inline-pre">${esc(entry.content || '（空正文）')}</pre>
                </div>
            `;
        }

        const isPreset = kind === 'preset';
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const draft = state.draftEdits.get(draftKeyFor(side, kind, targetName, entry.uid)) || null;
        const hasPendingEdit = Boolean(draft?.dirty);
        const keysStr = draft?.keys !== undefined
            ? String(draft.keys)
            : (Array.isArray(entry.keys) ? entry.keys.join(', ') : '');
        const origTitle = entry.rawComment !== undefined ? String(entry.rawComment) : String(entry.title || '');
        const dTitle = draft?.title !== undefined ? String(draft.title) : origTitle;
        const dContent = draft?.content !== undefined ? String(draft.content) : String(entry.content || '');
        const safeContent = dContent.startsWith('\n') ? `\n${dContent}` : dContent;
        const dRole = draft?.role !== undefined ? String(draft.role) : String(entry.role || 'system');
        const dPos = draft?.position !== undefined ? Number(draft.position) : Number(entry.position ?? 0);
        const dConst = draft?.constant !== undefined ? Boolean(draft.constant) : Boolean(entry.constant);
        const rawDepth = draft?.depth !== undefined ? draft.depth : entry.depth;
        const rawOrder = draft?.order !== undefined ? draft.order : entry.order;
        const safeDepth = Number.isFinite(Number(rawDepth)) ? Number(rawDepth) : 4;
        const safeOrder = Number.isFinite(Number(rawOrder)) ? Number(rawOrder) : 100;
        const paneQuery = String((side === 'left' ? state.leftQuery : state.rightQuery) ?? '').trim();
        const contentHits = paneQuery ? findAllSearchHitRanges(dContent, paneQuery) : [];
        const inlineKey = draftKeyFor(side, kind, targetName, entry.uid);
        const showHighlightPreview = contentHits.length > 0 && !hasPendingEdit && !state.inlineEditKeys.has(inlineKey);
        const previewHtml = showHighlightPreview
            ? highlightSearchText(dContent, paneQuery, esc, { maxHits: Math.max(1, contentHits.length) })
            : '';
        const hitButtonIndex = showHighlightPreview ? 0 : -1;
        const hitButtonLabel = showHighlightPreview ? `定位命中 1/${contentHits.length}` : `定位命中 (${contentHits.length})`;
        return `
            <div class="wbo-stitch-inline-panel" data-inline-panel="${esc(side)}:${esc(entry.uid)}">
                ${renderInlineSyntaxBannerHtml(side, entry)}
                <div class="wbo-stitch-ie-content-field">
                    ${contentHits.length > 0 ? `<div class="wbo-stitch-ie-content-head">
                        <div class="wbo-stitch-ie-content-head-left">
                            <button type="button" class="wbo-stitch-locate-btn" data-ie-locate-hit="${esc(side)}" data-uid="${esc(entry.uid)}" data-hit-idx="${hitButtonIndex}" title="定位正文中的下一个搜索命中">${wboIcon('search', 11)}<span>${esc(hitButtonLabel)}</span></button>
                        </div>
                    </div>` : ''}
                    ${showHighlightPreview
                        ? `<div class="wbo-stitch-inline-textarea wbo-stitch-inline-preview" data-ie-preview-content data-uid="${esc(entry.uid)}" tabindex="0" role="textbox" aria-readonly="true">${previewHtml}</div>`
                        : `<textarea class="wbo-stitch-inline-textarea" data-ie-field="content" placeholder="条目正文..." spellcheck="false">${esc(safeContent)}</textarea>`}
                </div>
                <div class="wbo-stitch-ie-adv" data-ie-adv>
                    <div class="wbo-stitch-ie-adv-head">
                        <button type="button" class="wbo-stitch-ie-adv-toggle" data-ie-adv-toggle aria-expanded="false" title="属性设置（标题 / ${isPreset ? 'Role / 位置' : '关键词 / 触发'} / 顺序 / 深度）">
                            <i class="fa-solid fa-chevron-right wbo-chevron" aria-hidden="true"></i>
                            <span class="wbo-stitch-ie-adv-label">属性设置</span>
                            <span class="wbo-stitch-ie-adv-hint">（标题 / ${isPreset ? 'Role / 位置' : '关键词 / 触发'} / 顺序 / 深度）</span>
                        </button>
                        <div class="wbo-stitch-ie-adv-actions">
                            ${renderStitchInlineActionIcons({ side, uid: entry.uid, readOnly: isVirtualSide(side) }, esc, {
                                deleteIcon: wboIcon('trash-2', 13),
                                duplicateIcon: wboIcon('copy', 13),
                            })}
                            <button type="button" class="wbo-compact-icon-btn wbo-stitch-zoom-btn" data-ie-fullscreen="${esc(side)}" data-uid="${esc(entry.uid)}" title="全屏编辑" aria-label="全屏编辑">${FULLSCREEN_EXPAND_SVG}</button>
                            <button type="button" class="wbo-stitch-chip-btn wbo-stitch-ie-confirm${hasPendingEdit ? ' is-dirty-confirm' : ''}" data-ie-save="${esc(side)}" data-uid="${esc(entry.uid)}"${isVirtualSide(side) ? ' disabled title="临时载入的 JSON 只读"' : ''}${hasPendingEdit ? '' : ' hidden'}>确认</button>
                        </div>
                    </div>
                    <div class="wbo-stitch-ie-adv-body" data-ie-adv-body hidden>
                        <div class="wbo-stitch-ie-grid">
                            <label class="wbo-diffview-field is-grow">
                                <span>标题</span>
                                <input type="text" class="wbo-input wbo-stitch-filter-input" data-ie-field="title" value="${esc(dTitle)}" placeholder="条目标题" spellcheck="false">
                            </label>
                            ${isPreset ? `
                                <label class="wbo-diffview-field">
                                    <span>Role：</span>
                                    <select class="wbo-select wbo-stitch-policy-select" data-ie-field="role" aria-label="Role">
                                        <option value="system"${dRole === 'system' ? ' selected' : ''}>System</option>
                                        <option value="user"${dRole === 'user' ? ' selected' : ''}>User</option>
                                        <option value="assistant"${dRole === 'assistant' ? ' selected' : ''}>Assistant</option>
                                    </select>
                                </label>
                                <label class="wbo-diffview-field">
                                    <span>位置</span>
                                    <select class="wbo-select wbo-stitch-policy-select" data-ie-field="position" aria-label="注入位置">
                                        <option value="0"${dPos !== 1 ? ' selected' : ''}>相对</option>
                                        <option value="1"${dPos === 1 ? ' selected' : ''}>@D</option>
                                    </select>
                                </label>
                                <label class="wbo-diffview-field is-num">
                                    <span>深度</span>
                                    <input type="number" class="wbo-input wbo-stitch-num-input" data-ie-field="depth" value="${esc(safeDepth)}" aria-label="深度">
                                </label>
                                <label class="wbo-diffview-field is-num">
                                    <span>顺序</span>
                                    <input type="number" class="wbo-input wbo-stitch-num-input" data-ie-field="order" value="${esc(safeOrder)}" aria-label="顺序">
                                </label>
                            ` : `
                                <div class="wbo-stitch-ie-compact-row">
                                    <div class="wbo-diffview-field is-trigger">
                                        <span>触发</span>
                                        ${renderTriggerModeSegmented({
                                            value: dConst ? '1' : '0',
                                            fieldAttr: 'data-ie-field="constant"',
                                            disabled: isVirtualSide(side),
                                            ariaLabel: '触发方式',
                                            values: { constant: '1', selective: '0' },
                                        })}
                                    </div>
                                    <label class="wbo-diffview-field is-num">
                                        <span>深度</span>
                                        <input type="number" class="wbo-input wbo-stitch-num-input" data-ie-field="depth" value="${esc(safeDepth)}" aria-label="深度">
                                    </label>
                                    <label class="wbo-diffview-field is-num">
                                        <span>顺序</span>
                                        <input type="number" class="wbo-input wbo-stitch-num-input" data-ie-field="order" value="${esc(safeOrder)}" aria-label="顺序">
                                    </label>
                                </div>
                            `}
                        </div>
                        ${!isPreset ? `
                            <div class="wbo-stitch-ie-row">
                                <label class="wbo-diffview-field is-grow">
                                    <span>关键词</span>
                                    <input type="text" class="wbo-input wbo-stitch-filter-input" data-ie-field="keys" value="${esc(keysStr)}" placeholder="逗号分隔..." spellcheck="false">
                                </label>
                            </div>
                        ` : ''}
                    </div>
                </div>
            </div>
        `;
    }

    /**
     * 在插件自己的滚动容器里定位到某个元素，**不用 scrollIntoView**。
     * scrollIntoView 会一路滚动所有可滚父级（包括酒馆页面），
     * 在 iOS / TauriTavern 上会把整个页面向上拖走。
     */
    function scrollWithinContainer(container, targetEl, { block = 'center', behavior = 'smooth' } = {}) {
        if (!container || !targetEl) return;
        const cRect = container.getBoundingClientRect();
        const tRect = targetEl.getBoundingClientRect();
        const delta = tRect.top - cRect.top;
        let nextTop;
        if (block === 'center') {
            nextTop = container.scrollTop + delta - (container.clientHeight - tRect.height) / 2;
        } else if (block === 'start') {
            nextTop = container.scrollTop + delta - 6;
        } else {
            nextTop = container.scrollTop + delta + tRect.height - container.clientHeight + 6;
        }
        const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
        const top = Math.max(0, Math.min(maxTop, nextTop));
        if (typeof container.scrollTo === 'function') container.scrollTo({ top, behavior });
        else container.scrollTop = top;
    }

    /** 统计整栏的语法问题（按开启 / 关闭分组，优先提示已开启条目） */
    function collectPaneSyntaxWarnings(side) {
        const items = side === 'left' ? state.leftItems : state.rightItems;
        const map = side === 'left' ? state.leftSyntax : state.rightSyntax;
        const enabled = [];
        const disabled = [];
        if (!map || !items?.length) return { enabled, disabled, total: 0 };
        for (const entry of items) {
            const info = map.get(String(entry.uid));
            if (!info || !Array.isArray(info.issues) || info.issues.length === 0) continue;
            const isOff = entry.disabled !== undefined ? Boolean(entry.disabled) : Boolean(entry.disable);
            const rec = { uid: String(entry.uid), title: String(entry.title || '(无标题)'), info };
            if (isOff) disabled.push(rec);
            else enabled.push(rec);
        }
        return { enabled, disabled, total: enabled.length + disabled.length };
    }

    /** 工具栏集中语法警告按钮（适配手机端无悬停场景） */
    function renderToolbarSyntaxBtnHtml(side) {
        const loadedKind = side === 'left' ? state.leftKind : state.rightKind;
        if (loadedKind === 'favorites') return '';
        const { enabled, disabled, total } = collectPaneSyntaxWarnings(side);
        if (total === 0) return '';
        const active = state.syntaxPopoverSide === side ? ' is-active' : '';
        if (enabled.length > 0) {
            return `<button type="button" class="wbo-stitch-syntax-btn${active}" data-syntax-panel-toggle="${esc(side)}" title="查看语法检查异常（已开 ${enabled.length} 条${disabled.length ? `，已关 ${disabled.length} 条` : ''}）">${wboIcon('alert-triangle', 12)}<span>${enabled.length}</span></button>`;
        }
        return `<button type="button" class="wbo-stitch-syntax-btn is-muted-only${active}" data-syntax-panel-toggle="${esc(side)}" title="仅已关闭条目存在 ${disabled.length} 条语法提示">${wboIcon('alert-triangle', 12)}<span>${disabled.length}</span></button>`;
    }

    /** 展开编辑区顶部紧凑文字提示条（点击定位到出错行） */
    function renderInlineSyntaxBannerHtml(side, entry) {
        const map = side === 'left' ? state.leftSyntax : state.rightSyntax;
        const info = map?.get(String(entry.uid));
        if (!info || !Array.isArray(info.issues) || info.issues.length === 0) return '';
        const firstMsg = String(info.issues[0]?.message || '存在语法异常');
        const tip = summarizeSyntaxIssues(info.issues);
        return `<button type="button" class="wbo-stitch-ie-warn-banner" data-jump-issue="${esc(side)}" data-uid="${esc(entry.uid)}" title="${esc(tip)}">${wboIcon('alert-triangle', 13)}<span>${esc(firstMsg)}${info.issues.length > 1 ? `（共 ${info.issues.length} 处）` : ''} · 点击定位</span></button>`;
    }

    function renderPaneListHtml(side, bodyGroupId = null) {
        const isLeft = side === 'left';
        const kind = isLeft ? state.leftKind : state.rightKind;
        const targetName = isLeft ? state.leftTarget : state.rightTarget;
        const items = isLeft ? state.leftItems : state.rightItems;
        const loading = isLeft ? state.loadingLeft : state.loadingRight;
        const multiMode = isLeft ? state.leftMultiSelect : state.rightMultiSelect;
        const selected = isLeft ? state.leftSelected : state.rightSelected;
        const expanded = isLeft ? state.leftExpanded : state.rightExpanded;
        const compactRowActions = isCompactRowActions();
        const query = isLeft ? state.leftQuery : state.rightQuery;
        const onlyEnabled = isLeft ? state.leftOnlyEnabled : state.rightOnlyEnabled;
        const paneStatusFilter = isLeft ? state.leftStatusFilter : state.rightStatusFilter;
        const visible = filterEntriesForPane(items, query, { onlyEnabled, statusFilter: paneStatusFilter });

        if (loading) return '<div class="wbo-empty-state">正在读取条目...</div>';
        if (kind !== 'favorites' && !targetName) {
            // WHY: the empty state belongs to the *browsed* type. Switching 世界书 → 预设 before picking
            // a book left `leftKind` on worldbook, so the pane still read 「请选择世界书」.
            const browseKind = isLeft ? state.leftBrowseKind : state.rightBrowseKind;
            const what = browseKind === 'preset' ? '预设' : (browseKind === 'favorites' ? '收藏库' : '世界书');
            return `<div class="wbo-empty-state">请选择${what}</div>`;
        }
        if (visible.length === 0) {
            if (kind === 'favorites') {
                return `<div class="wbo-empty-state">${query ? '没有匹配的收藏条目' : '暂无收藏条目，点击任意条目旁的 ☆ 即可加入收藏'}</div>`;
            }
            return `<div class="wbo-empty-state">${(paneStatusFilter !== 'all' || onlyEnabled || query) ? '当前筛选下没有条目' : '暂无条目'}</div>`;
        }

        const settings = getSettings();
        const isFavPane = kind === 'favorites';
        const favGroups = Array.isArray(settings.favoriteEntryGroups) ? settings.favoriteEntryGroups : [];
        const favGroupNameById = isFavPane ? new Map(favGroups.map((g) => [g.id, g.name])) : null;
        const cleanTargetName = String(targetName ?? '').trim();
        const normalizedKind = kind === 'preset' ? 'preset' : 'worldbook';
        const favKeySet = !isFavPane
            ? new Set(
                (Array.isArray(settings.favoriteEntries) ? settings.favoriteEntries : [])
                    .filter((f) => (f?.sourceKind === 'preset' ? 'preset' : 'worldbook') === normalizedKind
                        && String(f?.sourceName ?? '').trim() === cleanTargetName)
                    .map((f) => String(f?.sourceUid ?? '').trim()),
            )
            : null;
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
            const resolveRowDiffPill = (status) => {
                if (isFavPane) {
                    return { cls: 'is-status-neutral', label: '对比', title: '点击打开对比视图' };
                }
                if (!bothComparableBooks) return null;
                if (status === 'modified') {
                    return { cls: 'is-status-modified', label: '有差异', title: '与对侧有差异，点击查看详细对比' };
                }
                if (status === 'only') {
                    return { cls: 'is-status-only', label: '仅本侧', title: '仅本侧存在，点击查看条目内容' };
                }
                if (status === 'same') {
                    return { cls: 'is-status-same', label: '相同', title: '两侧内容一致，点击查看对比' };
                }
                return null;
            };
            const diffPill = resolveRowDiffPill(entry.stitchStatus);
            const statusPillHtml = diffPill
                ? `<button type="button" class="wbo-stitch-row-diff-btn ${diffPill.cls}" data-open-diff="${esc(side)}" data-uid="${esc(entry.uid)}" title="${esc(diffPill.title)}">${diffPill.label}</button>`
                : '';
            const quickRowActionsHtml = `
                <button type="button" class="wbo-stitch-row-act" data-row-copy="${esc(side)}" data-uid="${esc(entry.uid)}" title="复制此条目（写入草稿，可撤回）" aria-label="复制条目">${wboIcon('copy', 14, { strokeWidth: 2 })}</button>
                <button type="button" class="wbo-stitch-row-act is-danger" data-row-delete="${esc(side)}" data-uid="${esc(entry.uid)}" title="删除此条目（写入草稿，可撤回）" aria-label="删除条目">${wboIcon('trash-2', 14, { strokeWidth: 2 })}</button>
            `;
            const starred = isFavPane || favKeySet.has(uidKey.trim());
            const sourceKindLabel = entry.sourceKind === 'preset' ? '预设' : '世界书';
            const sourceText = entry.sourceName ? `${sourceKindLabel} · ${entry.sourceName}` : sourceKindLabel;
            // 来源文字降级为静态次级信息，仅末尾独立 ↗ 图标触发跳回原书，防误触。
            const sourceTagHtml = isFavPane
                ? `<span class="wbo-stitch-src-link${entry.sourceName ? '' : ' is-static'}">
                        <span class="wbo-stitch-src-link-text" title="${esc(sourceText)}">${esc(sourceText)}</span>
                        ${entry.sourceName
                            ? `<button type="button" class="wbo-stitch-src-jump-btn" data-fav-jump="${esc(side)}" data-uid="${esc(entry.uid)}" aria-label="载入原书并定位到此条目" title="载入原书并定位到此条目">${wboIcon('arrow-up-right', 12)}</button>`
                            : ''}
                   </span>`
                : '';
            const favGroupTagHtml = isFavPane
                ? `<button type="button" class="wbo-stitch-fav-group-tag" data-fav-group-edit="${esc(side)}" data-fav-id="${esc(entry.uid)}" title="点击调整收藏分组"><span class="wbo-stitch-fav-group-name">${esc(favGroupNameById.get(entry.groupId) || '未分组')}</span><span class="wbo-stitch-fav-group-chev" aria-hidden="true">${wboIcon('chevron-down', 11)}</span></button>`
                : '';
            const trimmedQuery = String(query ?? '').trim();
            const titleHtml = trimmedQuery ? highlightSearchText(entry.title, trimmedQuery, esc) : esc(entry.title);
            const hitSnippet = !isExpanded && trimmedQuery ? buildStitchSearchSnippet(entry, trimmedQuery, esc) : null;

            return `
                <div class="wbo-stitch-entry-wrap${isExpanded ? ' is-expanded' : ''}" data-entry-wrap="${side}" data-entry-uid="${esc(entry.uid)}">
                    <div class="wbo-stitch-entry-row ${isFavPane || enabled ? 'is-on' : 'is-off'}${checked ? ' is-checked' : ''}${isFavPane ? ' is-fav-row' : ''}" data-stitch-row="${side}" data-entry-uid="${esc(entry.uid)}">
                        <div class="wbo-stitch-entry-top">
                            ${multiMode ? `
                                <label class="wbo-stitch-row-check" title="勾选以批量拖动复制">
                                    <input type="checkbox" class="wbo-stitch-checkbox" data-entry-check="${side}" value="${esc(entry.uid)}" ${checked ? 'checked' : ''}>
                                </label>
                            ` : ''}
                            <button type="button" class="wbo-stitch-entry-main${hitSnippet ? ' has-snippet' : ''}" data-toggle-expand="${side}" data-uid="${esc(entry.uid)}">
                                <span class="wbo-stitch-entry-name" title="${esc(entry.title)}">${titleHtml}</span>
                                ${hitSnippet ? `<span class="wbo-stitch-hit-snippet">${esc(hitSnippet.label)}: ${hitSnippet.html}</span>` : ''}
                            </button>
                            ${!isFavPane ? `
                                <div class="wbo-stitch-entry-controls">
                                    ${compactRowActions ? '' : `<button type="button" class="wbo-stitch-star-btn${starred ? ' is-starred' : ''}" data-entry-star="${esc(side)}" data-uid="${esc(entry.uid)}" aria-pressed="${starred ? 'true' : 'false'}" title="${starred ? '取消收藏' : '收藏此条目'}">${wboIcon('star', 14, { filled: starred })}</button>`}
                                    ${compactRowActions
                                        ? `<button type="button" class="wbo-stitch-row-act is-more" data-row-menu-toggle="${esc(side)}" data-uid="${esc(entry.uid)}" aria-haspopup="menu" aria-expanded="${state.rowActionMenu?.side === side && String(state.rowActionMenu?.uid) === String(entry.uid) ? 'true' : 'false'}" title="更多操作" aria-label="更多操作">${wboIcon('ellipsis', 15, { strokeWidth: 2.2 })}</button>`
                                        : quickRowActionsHtml}
                                    <button type="button" class="wbo-stitch-switch" role="switch" aria-checked="${enabled ? 'true' : 'false'}" data-entry-switch="${side}" data-uid="${esc(entry.uid)}" title="${enabled ? '点击关闭此条目' : '点击开启此条目'}"></button>
                                    ${statusPillHtml}
                                </div>
                            ` : ''}
                        </div>
                        ${isFavPane ? `
                            <div class="wbo-stitch-entry-bottom">
                                <div class="wbo-stitch-entry-meta-left">${favGroupTagHtml}${sourceTagHtml}</div>
                                <div class="wbo-stitch-entry-controls">
                                    <button type="button" class="wbo-stitch-star-btn is-starred" data-entry-star="${esc(side)}" data-uid="${esc(entry.uid)}" aria-pressed="true" title="移出收藏库（4 秒内可撤销）">${wboIcon('star', 14, { filled: true })}</button>
                                    ${statusPillHtml}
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

    if (bodyGroupId !== null) {
        const group = sections?.find(sec => sec.id === bodyGroupId);
        return group?.entries.map(renderEntryRowHtml).join('') || '';
    }
    if (!sections) {
        return visible.map(renderEntryRowHtml).join('');
    }

    const parts = [];
    for (const sec of sections) {
        const shownEntries = sec.entries;
        const isCollapsed = collapsedSet.has(sec.id);
        const isGroupOff = sec.enabled === false;
        const showPresetSwitch = kind === 'preset' && sec.id !== '__ungrouped__';
        const enabledInSec = sec.entries.filter((e) => !(e.disabled === true || e.disable === true)).length;
            const countLabel = kind === 'preset'
                ? `${enabledInSec}/${sec.entries.length}`
                : String(sec.entries.length);
        parts.push(`
        <div class="wbo-stitch-group-sec${isCollapsed ? ' is-collapsed' : ''}${isGroupOff ? ' is-group-off' : ''}" data-group-section-id="${esc(sec.id)}">
                    <div class="wbo-stitch-group-head-bar">
                        <button type="button" class="wbo-stitch-group-head" data-group-toggle="${side}" data-group-id="${esc(sec.id)}"${sec.id !== '__ungrouped__' ? ` data-stitch-group-drag="${side}"` : ''} aria-expanded="${isCollapsed ? 'false' : 'true'}"${showPresetSwitch ? ' title="点击折叠/展开，按住上下拖动可调整分组顺序"' : ''}>
                            <span class="wbo-stitch-group-chev" aria-hidden="true">${wboIcon(isCollapsed ? 'chevron-right' : 'chevron-down', 12, { strokeWidth: 2 })}</span>
                            <span class="wbo-stitch-group-name">${esc(sec.name)}</span>
                            <span class="wbo-stitch-group-cnt">${countLabel}</span>
                        </button>
                        ${showPresetSwitch ? `
                            <div class="wbo-stitch-group-more-wrap">
                                <button type="button" class="wbo-stitch-group-more" data-preset-group-more="${side}" data-group-id="${esc(sec.id)}" aria-label="分组更多操作" title="更多操作">${wboIcon('ellipsis', 15, { strokeWidth: 2.2 })}</button>
                            </div>
                        ` : ''}
                        ${showPresetSwitch ? `<button type="button" class="wbo-stitch-switch wbo-stitch-group-switch" role="switch" aria-checked="${isGroupOff ? 'false' : 'true'}" data-preset-group-switch="${side}" data-group-id="${esc(sec.id)}" title="${isGroupOff ? '点击开启此分组' : '点击关闭此分组'}"></button>` : ''}
                    </div>
        ${isCollapsed ? '' : `<div class="wbo-stitch-group-body">${shownEntries.map(renderEntryRowHtml).join('')}</div>`}
        </div>
        `);
    }
    return parts.join('');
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
                        ${renderTriggerModeSegmented({
                            value: 'constant',
                            fieldAttr: 'data-new-entry-trigger',
                            ariaLabel: '触发方式',
                            values: { constant: 'constant', selective: 'selective' },
                        })}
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

    function getRenderedVisibleUids(side) {
        const listEl = root?.querySelector(`[data-pane-list="${side}"]`);
        if (listEl) {
            const checkboxes = [...listEl.querySelectorAll('[data-entry-check]')];
            if (checkboxes.length > 0) return checkboxes.map((cb) => cb.value);
        }
        const isLeft = side === 'left';
        const kind = isLeft ? state.leftKind : state.rightKind;
        const targetName = isLeft ? state.leftTarget : state.rightTarget;
        const loading = isLeft ? state.loadingLeft : state.loadingRight;
        if (loading || (kind !== 'favorites' && !targetName)) return [];
        const items = isLeft ? state.leftItems : state.rightItems;
        const query = isLeft ? state.leftQuery : state.rightQuery;
        const onlyEnabled = isLeft ? state.leftOnlyEnabled : state.rightOnlyEnabled;
        const statusFilter = isLeft ? state.leftStatusFilter : state.rightStatusFilter;
        const visible = filterEntriesForPane(items, query, { onlyEnabled, statusFilter });
        const groupCfg = isLeft ? state.leftGroupConfig : state.rightGroupConfig;
        if (kind !== 'favorites' && groupCfg && Array.isArray(groupCfg.groups) && groupCfg.groups.length > 0) {
            const collapsedSet = isLeft ? state.leftCollapsedGroups : state.rightCollapsedGroups;
            const sections = buildStitchGroupSections(visible, groupCfg);
            return sections.flatMap((sec) => (collapsedSet.has(sec.id) ? [] : sec.entries.map((e) => String(e.uid))));
        }
        return visible.map((e) => String(e.uid));
    }

    function renderPaneSelectionBarHtml(side) {
        const multiMode = side === 'left' ? state.leftMultiSelect : state.rightMultiSelect;
        const selected = side === 'left' ? state.leftSelected : state.rightSelected;
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        if (!multiMode) return '';
        if (selected.size === 0) {
            return `
                <div class="wbo-stitch-sel-bar is-empty-sel" data-pane-sel-bar="${side}">
                    <div class="wbo-stitch-sel-links">
                        <button type="button" class="wbo-stitch-sel-btn" data-select-all="${side}" data-select-all-mode="select">全选</button>
                        ${kind !== 'favorites' ? `<button type="button" class="wbo-stitch-sel-btn" data-select-only="${side}">选仅本侧</button>` : ''}
                    </div>
                    <span class="wbo-stitch-sel-hint">勾选条目进行批量操作</span>
                </div>
            `;
        }
        const visibleUids = getRenderedVisibleUids(side);
        const allVisibleSelected = visibleUids.length > 0 && visibleUids.every((uid) => selected.has(uid));
        const batchToggleAllowed = kind === 'worldbook' || kind === 'preset';
        const paneItems = side === 'left' ? state.leftItems : state.rightItems;
        const selectedEntries = (paneItems || []).filter((entry) => selected.has(String(entry.uid)));
        const anySelectedEnabled = selectedEntries.some((entry) => {
            const isDisabled = entry.disabled !== undefined
                ? Boolean(entry.disabled)
                : (entry.disable !== undefined ? Boolean(entry.disable) : false);
            return !isDisabled;
        });
        const batchToggleLabel = anySelectedEnabled ? '关闭' : '开启';
        const batchToggleTitle = `${batchToggleLabel}所选 ${selected.size} 条`;
        const vw = globalThis.innerWidth || document.documentElement?.clientWidth || 1024;
        const isMobile = vw <= 767;
        const targetName = String(side === 'left' ? state.leftTarget : state.rightTarget || '').trim();
        const otherSide = side === 'left' ? 'right' : 'left';
        const otherKind = otherSide === 'left' ? state.leftKind : state.rightKind;
        const otherTarget = String(otherSide === 'left' ? state.leftTarget : state.rightTarget || '').trim();
        const canCopyToOther = Boolean(
            otherTarget
            && !(kind === 'favorites' && otherKind === 'favorites')
            && !isVirtualSide(side)
            && !isVirtualSide(otherSide)
            && !state.loadingLeft
            && !state.loadingRight,
        );
        const copyOtherLabel = otherKind === 'favorites'
            ? (side === 'left' ? (isMobile ? '收藏到下栏' : '收藏到右栏') : (isMobile ? '收藏到上栏' : '收藏到左栏'))
            : (side === 'left' ? (isMobile ? '复制到下栏' : '复制到右栏') : (isMobile ? '复制到上栏' : '复制到左栏'));
        const canMigrate = kind !== 'favorites'
            && otherKind === kind
            && Boolean(otherTarget)
            && !isVirtualSide(side)
            && !isVirtualSide(otherSide)
            && !state.loadingLeft
            && !state.loadingRight;
        const canBatchFavorite = kind !== 'favorites'
            && otherKind !== 'favorites'
            && Boolean(targetName)
            && !state.loadingLeft
            && !state.loadingRight;
        return `
            <div class="wbo-stitch-sel-bar is-has-sel" data-pane-sel-bar="${side}">
                <div class="wbo-stitch-sel-links">
                    <span class="wbo-stitch-sel-count" data-sel-count="${side}">已选 ${selected.size} 条</span>
                    <button type="button" class="wbo-stitch-sel-btn" data-select-all="${side}" data-select-all-mode="${allVisibleSelected ? 'unselect' : 'select'}">${allVisibleSelected ? '取消全选' : '全选'}</button>
                    <button type="button" class="wbo-stitch-sel-btn" data-select-clear="${side}">清空</button>
                </div>
                <div class="wbo-stitch-sel-links is-right">
                    ${batchToggleAllowed ? `<button type="button" class="wbo-stitch-sel-btn" data-batch-toggle-enabled="${side}" data-batch-toggle-next="${anySelectedEnabled ? 'off' : 'on'}" title="${esc(batchToggleTitle)}">${wboIcon(anySelectedEnabled ? 'eye-off' : 'check', 12)} ${batchToggleLabel}</button>` : ''}
                    ${canCopyToOther ? `<button type="button" class="wbo-stitch-sel-btn is-primary-soft" data-batch-copy-other="${side}" title="按当前遇重策略把所选条目复制到对侧草稿">${wboIcon('copy', 12)} ${copyOtherLabel}</button>` : ''}
                    ${canMigrate ? `<button type="button" class="wbo-stitch-sel-btn" data-migrate-counterpart="${side}" title="把所选差异写到对侧同名条目的原位置">${wboIcon('arrow-right', 12)} 原位迁移</button>` : ''}
                    ${kind === 'preset' ? `<button type="button" class="wbo-stitch-sel-btn" data-preset-group-selected="${side}">${wboIcon('folder-tree', 12)} 归入新分组</button>` : ''}
                    ${kind === 'favorites' ? `<button type="button" class="wbo-stitch-sel-btn" data-fav-batch-move-group="${side}" title="将已选收藏批量移入目标分组">${wboIcon('folder-tree', 12)} 移入分组</button>` : ''}
                    ${canBatchFavorite ? `<button type="button" class="wbo-stitch-sel-btn is-fav-soft" data-batch-favorite="${side}" title="将所选条目批量加入收藏库并选择分组">${wboIcon('star', 12)} 收藏</button>` : ''}
                    <button type="button" class="wbo-stitch-sel-btn is-danger-soft" data-batch-delete="${side}">${wboIcon('trash-2', 12)} ${kind === 'favorites' ? '移出' : '删除'}</button>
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
            const isVirtualPreset = Boolean(selectedVal && isVirtualSide(side));
            const pickerOpen = state.presetPickerSide === side;
            const displayTitle = selectedVal ? `${isVirtualPreset ? '[临时] ' : ''}${presetLabel(selectedVal)}` : '选择预设';
            selectorHtml = `
                <div class="wbo-stitch-preset-picker" data-preset-picker="${side}">
                    <button type="button" class="wbo-stitch-preset-trigger${pickerOpen ? ' is-open' : ''}" data-preset-picker-trigger="${side}" aria-expanded="${pickerOpen ? 'true' : 'false'}" title="${esc(displayTitle)}">
                        <span class="wbo-stitch-preset-trigger-text">${selectedVal ? middleNameHtml(displayTitle, esc) : '选择预设'}</span>
                        <i class="fa-solid ${pickerOpen ? 'fa-chevron-up' : 'fa-chevron-down'}" aria-hidden="true"></i>
                    </button>
                </div>
            `;
        } else {
            const selectedVal = isShowingSameKind ? targetName : '';
            selectorHtml = `
                <select class="wbo-select wbo-stitch-book-select" data-target-select="${side}" data-target-kind="worldbook" aria-label="选择世界书" title="${esc(selectedVal || '选择世界书')}">
                    ${renderStitchWorldbookOptionsHtml(side, selectedVal, worldList)}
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

        const paneLoading = isLeft ? state.loadingLeft : state.loadingRight;
        const selected = isLeft ? state.leftSelected : state.rightSelected;
        const compactIndicator = hasPaneToolboxIndicator(side);
        let compactFavTitle = '收藏库';
        if (browseKind === 'favorites') {
            const favTarget = isShowingSameKind ? targetName : FAVORITE_GROUP_ALL;
            if (!favTarget || favTarget === FAVORITE_GROUP_ALL) compactFavTitle = '收藏库 · 全部收藏';
            else if (favTarget === FAVORITE_GROUP_UNGROUPED) compactFavTitle = '收藏库 · 未分组';
            else {
                const favGroups = Array.isArray(getSettings().favoriteEntryGroups) ? getSettings().favoriteEntryGroups : [];
                const hitGroup = favGroups.find((g) => g.id === favTarget);
                compactFavTitle = `收藏库 · ${hitGroup?.name || '分组'}`;
            }
        }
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
                            ${selectorHtml || `<div class="wbo-stitch-book-placeholder"><button type="button" class="wbo-stitch-compact-fav-label${state.compactFavMenuSide === side ? ' is-open' : ''}" data-compact-fav-trigger="${side}" aria-haspopup="listbox" aria-expanded="${state.compactFavMenuSide === side ? 'true' : 'false'}" title="${esc(compactFavTitle)}"><span class="wbo-stitch-compact-fav-text">${esc(compactFavTitle)}</span><span class="wbo-stitch-compact-fav-chev" aria-hidden="true">${wboIcon('chevron-down', 12)}</span></button></div>`}
                        </div>
                        <div class="wbo-stitch-syntax-slot" data-pane-syntax-slot="${side}">${renderToolbarSyntaxBtnHtml(side)}</div>
                        <button type="button" class="wbo-stitch-toolbox-btn${state.paneToolbox === side ? ' is-active' : ''}${compactIndicator ? ' has-indicator' : ''}" data-pane-toolbox-toggle="${side}" aria-haspopup="dialog" aria-expanded="${state.paneToolbox === side ? 'true' : 'false'}" title="本栏工具：搜索 / 新建 / 类型 / 筛选"><span class="wbo-stitch-toolbox-glyph" aria-hidden="true">${wboIcon('sliders-horizontal', 14, { strokeWidth: 2 })}</span><span class="wbo-stitch-toolbox-dot" data-pane-toolbox-dot="${side}"${compactIndicator ? '' : ' hidden'} aria-hidden="true"></span></button>
                    </div>
                    <div class="wbo-stitch-head-row3">
                        <div class="wbo-stitch-search-row">
                            <input type="search" class="wbo-input wbo-stitch-filter-input" data-pane-search="${side}" value="${esc(query)}" placeholder="搜索条目..." autocomplete="off" spellcheck="false">
                            ${renderPaneUndoButtonHtml(side)}
                            <span class="wbo-stitch-save-slot" data-pane-save-slot="${side}">${renderSaveDraftChipHtml(side)}</span>
                            ${createMenuHtml}
                        </div>
                        <div class="wbo-stitch-list-bar" data-pane-list-bar="${side}">
                            ${renderStatusFilterStripHtml(side, { hasGroups, allGroupsCollapsed })}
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
        const curGroupId = state.favPicker.groupId;
        const isRemovable = Boolean(state.favPicker.removable);
        const batchCount = Array.isArray(state.favPicker.favIds) ? state.favPicker.favIds.length : 1;
        const isMoveMode = state.favPicker.mode === 'move';
        const pickerTitle = isMoveMode
            ? (batchCount > 1 ? `移入分组（${batchCount} 条）` : '移入分组')
            : (batchCount > 1 ? `归入分组（${batchCount} 条）` : '归入分组');
        const pickerSub = isMoveMode
            ? `选择目标分组或新建分组，将所选 ${batchCount} 条收藏移入`
            : (batchCount > 1
                ? `已将 ${batchCount} 条加入收藏，点选分组即可批量归类`
                : '已加入条目收藏库（跨世界书复用）。不选分组则保存在「未分组」。');
        const renderPickerGroupPill = (gid, label, active) => `
            <button type="button" class="wbo-stitch-status-pill${active ? ' is-active' : ''}" data-fav-picker-group="${esc(gid)}">${active ? `<span class="wbo-stitch-fav-picker-check" aria-hidden="true">${wboIcon('check', 11, { strokeWidth: 2.4 })}</span>` : ''}<span>${esc(label)}</span></button>
        `;
        // 三段 Flex：固定头 / 独立限高滚动分组区 / 固定底（新建 + 移出收藏库）
        return `
            <div class="wbo-stitch-fav-picker" data-stitch-fav-picker role="dialog" aria-label="选择收藏分组">
                <span class="wbo-stitch-sheet-handle" aria-hidden="true"></span>
                <div class="wbo-stitch-fav-picker-head">
                    <span class="wbo-stitch-fav-picker-title">${esc(pickerTitle)}</span>
                    <button type="button" class="wbo-stitch-chip-btn" data-fav-picker-done>关闭</button>
                </div>
                <div class="wbo-stitch-fav-picker-sub">${esc(pickerSub)}</div>
                <div class="wbo-stitch-fav-picker-groups" data-fav-picker-groups>
                    ${renderPickerGroupPill('', '未分组', curGroupId === '')}
                    ${favGroups.map((g) => renderPickerGroupPill(g.id, g.name, curGroupId === g.id)).join('')}
                </div>
                <div class="wbo-stitch-fav-picker-foot">
                    <div class="wbo-stitch-fav-picker-new">
                        <input type="text" class="wbo-input wbo-stitch-filter-input" data-fav-picker-new-input placeholder="搜索或新建分组..." autocomplete="off" spellcheck="false">
                        <button type="button" class="wbo-stitch-chip-btn is-primary" data-fav-picker-new-submit>新建并加入</button>
                    </div>
                    <div class="wbo-stitch-fav-picker-lib-row">
                        <span class="wbo-subtle-tip">查看全部收藏并写入其他世界书</span>
                        <button type="button" class="wbo-stitch-chip-btn" data-fav-picker-open-library>打开条目收藏库</button>
                    </div>
                    ${isRemovable ? `
                        <div class="wbo-stitch-fav-picker-actions">
                            <button type="button" class="wbo-stitch-chip-btn is-danger-ghost" data-fav-picker-remove>${wboIcon('trash-2', 12)}<span>移出收藏库</span></button>
                        </div>
                    ` : ''}
                </div>
            </div>
        `;
    }

    /** Desktop: anchor the picker beside the clicked ★ with viewport/modal-relative coordinates; mobile: bottom sheet (CSS). */
    function positionFavPicker() {
        const el = root.querySelector('[data-stitch-fav-picker]');
        if (!el || !state.favPicker) return;
        const vw = globalThis.innerWidth || document.documentElement?.clientWidth || 1024;
        if (vw <= 767) return; // bottom-sheet layout is pure CSS
        const anchor = state.favPicker.anchor;
        const modalRect = modal.getBoundingClientRect?.() || { left: 0, top: 0, width: vw, height: globalThis.innerHeight || 768 };
        const rect = el.getBoundingClientRect();
        const containerW = modalRect.width > 0 ? modalRect.width : vw;
        const containerH = modalRect.height > 0 ? modalRect.height : (globalThis.innerHeight || 768);
        const w = Math.min(rect.width || 300, containerW - 16);
        const h = rect.height || 220;
        let left = anchor ? (anchor.right - modalRect.left - w) : (containerW - w) / 2;
        let top = anchor ? (anchor.bottom - modalRect.top + 6) : 80;
        if (top + h > containerH - 10) {
            top = anchor ? Math.max(10, (anchor.top - modalRect.top) - h - 6) : Math.max(10, containerH - h - 10);
        }
        left = Math.max(8, Math.min(left, containerW - w - 8));
        top = Math.max(8, Math.min(top, containerH - h - 8));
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
            const favPill = (gid, label, count, active) => `<button type="button" class="wbo-stitch-status-pill is-fav-pill${active ? ' is-active' : ''}" data-fav-group-pill="${side}" data-fav-group-id="${esc(gid)}" aria-selected="${active ? 'true' : 'false'}"><span class="wbo-stitch-pill-name">${esc(label)}</span><span class="wbo-stitch-pill-count">${count}</span></button>`;
            const expanded = side === 'left' ? state.leftFavStripExpanded : state.rightFavStripExpanded;
            return `
                <div class="wbo-stitch-fav-groups-wrap${expanded ? ' is-expanded' : ''}" data-fav-groups-wrap="${side}">
                    <div class="wbo-stitch-status-strip is-fav-groups" data-fav-group-strip="${side}" role="tablist" aria-label="收藏分组切换">
                        ${favPill(FAVORITE_GROUP_ALL, '全部收藏', allFavs.length, curTarget === FAVORITE_GROUP_ALL)}
                        ${favGroups.map((g) => favPill(g.id, g.name, countByGid(g.id), curTarget === g.id)).join('')}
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
                <button type="button" class="wbo-stitch-status-pill${cur === 'only' ? ' is-active' : ''}" data-status-pill="only" data-status-side="${side}" aria-selected="${cur === 'only' ? 'true' : 'false'}"><span class="wbo-stitch-legend-dot is-only" aria-hidden="true"></span>仅本侧 ${onlyCnt}</button>
                <button type="button" class="wbo-stitch-status-pill${cur === 'modified' ? ' is-active' : ''}" data-status-pill="modified" data-status-side="${side}" aria-selected="${cur === 'modified' ? 'true' : 'false'}"><span class="wbo-stitch-legend-dot is-modified" aria-hidden="true"></span>有差异 ${s.modified || 0}</button>
                <button type="button" class="wbo-stitch-status-pill${cur === 'same' ? ' is-active' : ''}" data-status-pill="same" data-status-side="${side}" aria-selected="${cur === 'same' ? 'true' : 'false'}">相同 ${s.same || 0}</button>
            </div>
            <div class="wbo-stitch-filter-actions">
                <button type="button" class="wbo-stitch-status-pill is-only-enabled${onlyEnabled ? ' is-active' : ''}" data-only-enabled="${side}" aria-pressed="${onlyEnabled ? 'true' : 'false'}" title="${onlyEnabled ? '点击取消，显示全部条目' : '仅显示当前已启用的条目'}"><span class="wbo-stitch-only-box" aria-hidden="true">${onlyEnabled ? wboIcon('check', 10, { strokeWidth: 2.6 }) : ''}</span><span class="wbo-stitch-only-label">只看已开</span></button>
                ${hasGroups ? `<button type="button" class="wbo-stitch-status-pill" data-toggle-all-groups="${side}">${allGroupsCollapsed ? '全部展开' : '全部折叠'}</button>` : ''}
            </div>
        `;
    }

    /** Phones collapse the per-row 收藏/复制/删除 into one ··· menu (R43 mobile note). */
    function isCompactRowActions() {
        const vw = globalThis.innerWidth || document.documentElement?.clientWidth || 1024;
        return vw <= 767;
    }

    function sideUndoTargetKey(side) {
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        if (!targetName || (kind !== 'worldbook' && kind !== 'preset')) return '';
        return stitchDraftKey(kind, targetName);
    }

    /** Records belonging to THIS pane's current target: each pane gets its own undo count. */
    function sideUndoRecords(side) {
        return filterStitchUndoRecords(state.undoStack, sideUndoTargetKey(side));
    }

    function renderPaneUndoButtonHtml(side) {
        const records = sideUndoRecords(side);
        const undoCnt = records.length;
        return `
            <button type="button" class="wbo-stitch-chip-btn wbo-stitch-undo-btn" data-capsule-undo="${side}" title="${esc(describeStitchUndoRecords(records))}"${undoCnt === 0 ? ' hidden' : ''}${state.stitchBusy ? ' disabled' : ''}>${undoCnt > 0 ? `撤回 (${undoCnt})` : '撤回'}</button>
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
        syncMultiToggleButton();
    }

    function syncPaneSelectionCheckboxes(side) {
        const listEl = root.querySelector(`[data-pane-list="${side}"]`);
        if (!listEl) return;
        const checkboxes = [...listEl.querySelectorAll('[data-entry-check]')];
        const selected = side === 'left' ? state.leftSelected : state.rightSelected;
        const apply = (checkbox) => {
            const checked = selected.has(String(checkbox.value));
            checkbox.checked = checked;
            checkbox.closest('.wbo-stitch-entry-row')?.classList.toggle('is-checked', checked);
        };
        const sync = paneSelectionSync[side];
        if (checkboxes.length <= 120) {
            sync.cancel();
            for (const checkbox of checkboxes) apply(checkbox);
            return;
        }
        sync.sync(checkboxes, apply, {
            scrollHost: listEl,
            isActive: () => !disposed && listEl.isConnected,
        });
    }

    /**
     * One single multi-select switch for BOTH panes (R27). Each side keeps its own draft bottom bar,
     * its own selection set and its own cross-pane drag behavior — only the entry/exit is merged.
     */
    function renderMultiToggleBtnHtml() {
        const bothOn = state.leftMultiSelect && state.rightMultiSelect;
        const mixed = state.leftMultiSelect !== state.rightMultiSelect;
        const total = state.leftSelected.size + state.rightSelected.size;
        const label = bothOn
            ? (total > 0 ? `已选 ${total} 条` : '退出多选')
            : (mixed ? '多选 · 单栏' : '多选');
        return `
            <button type="button" class="wbo-stitch-chrome-btn wbo-stitch-multi-btn${bothOn ? ' is-multi-on' : ''}${mixed ? ' is-multi-mixed' : ''}" data-toggle-multi-all aria-pressed="${bothOn ? 'true' : 'false'}" title="${bothOn ? '退出多选（左右两栏同时退出）' : '左右两栏同时进入多选；两侧底栏操作与跨栏拖拽仍各自独立'}">
                <span class="wbo-stitch-multi-glyph" aria-hidden="true">${wboIcon('list-check', 13)}</span>
                <span class="wbo-stitch-multi-label">${label}</span>
            </button>
        `;
    }

    function syncMultiToggleButton() {
        const btn = root?.querySelector('[data-toggle-multi-all]');
        if (!btn) return;
        const bothOn = state.leftMultiSelect && state.rightMultiSelect;
        const mixed = state.leftMultiSelect !== state.rightMultiSelect;
        const total = state.leftSelected.size + state.rightSelected.size;
        btn.classList.toggle('is-multi-on', bothOn);
        btn.classList.toggle('is-multi-mixed', mixed);
        btn.setAttribute('aria-pressed', bothOn ? 'true' : 'false');
        const label = btn.querySelector('.wbo-stitch-multi-label');
        if (label) {
            label.textContent = bothOn
                ? (total > 0 ? `已选 ${total} 条` : '退出多选')
                : (mixed ? '多选 · 单栏' : '多选');
        }
        btn.title = bothOn ? '退出多选（左右两栏同时退出）' : '左右两栏同时进入多选；两侧底栏操作与跨栏拖拽仍各自独立';
    }

    function setBothMultiSelect(next) {
        state.leftMultiSelect = next;
        state.rightMultiSelect = next;
        if (!next) {
            state.leftSelected.clear();
            state.rightSelected.clear();
        }
        for (const side of ['left', 'right']) {
            const listEl = root.querySelector(`[data-pane-list="${side}"]`);
            if (!listEl) continue;
            paneSelectionSync[side].cancel();
            const savedTop = listEl.scrollTop;
            listEl.innerHTML = renderPaneListHtml(side);
            bindPaneListRowEvents(listEl);
            listEl.scrollTop = savedTop;
        }
        updatePaneSelectionSlot('left');
        updatePaneSelectionSlot('right');
        syncMultiToggleButton();
    }

    function bindPaneSelectionBarEvents(container) {
        container.querySelectorAll('[data-batch-toggle-enabled]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-batch-toggle-enabled');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                if (sel.size === 0) return;
                const nextEnabled = btn.getAttribute('data-batch-toggle-next') !== 'off';
                void handleBatchToggleSelectedEnabled(side, [...sel], nextEnabled);
            });
        });
        container.querySelectorAll('[data-batch-delete]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-batch-delete');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                if (sel.size === 0) return;
                void handleDeleteEntries(side, [...sel]);
            });
        });
        container.querySelectorAll('[data-batch-copy-other]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-batch-copy-other');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                if (sel.size === 0) return;
                void performStitch(side === 'left' ? 'left-to-right' : 'right-to-left', [...sel]);
            });
        });
        container.querySelectorAll('[data-batch-favorite]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = btn.getAttribute('data-batch-favorite');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                if (sel.size === 0) return;
                handleBatchFavoriteEntries(side, [...sel], btn);
            });
        });
        container.querySelectorAll('[data-fav-batch-move-group]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = btn.getAttribute('data-fav-batch-move-group');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                if (sel.size === 0) return;
                handleBatchMoveFavoriteGroup(side, [...sel], btn);
            });
        });
        container.querySelectorAll('[data-migrate-counterpart]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-migrate-counterpart');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                if (sel.size === 0) return;
                void handleMigrateToCounterpart(side, [...sel]);
            });
        });
        container.querySelectorAll('[data-select-all]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-select-all');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                const visibleUids = getRenderedVisibleUids(side);
                const allSelected = visibleUids.length > 0 && visibleUids.every((uid) => sel.has(uid));
                const nextChecked = !allSelected;
                if (nextChecked) {
                    for (const uid of visibleUids) sel.add(uid);
                } else {
                    for (const uid of visibleUids) sel.delete(uid);
                }
                syncPaneSelectionCheckboxes(side);
                updatePaneSelectionSlot(side);
            });
        });
        container.querySelectorAll('[data-preset-group-selected]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-preset-group-selected');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                if (sel.size === 0) return;
                void handleCreatePresetGroup(side, [...sel]);
            });
        });
        container.querySelectorAll('[data-select-only]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-select-only');
                const items = side === 'left' ? state.leftItems : state.rightItems;
                const query = side === 'left' ? state.leftQuery : state.rightQuery;
                const onlyEnabled = side === 'left' ? state.leftOnlyEnabled : state.rightOnlyEnabled;
                const statusFilter = side === 'left' ? state.leftStatusFilter : state.rightStatusFilter;
                const visibleItems = filterEntriesForPane(items, query, { onlyEnabled, statusFilter });
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                sel.clear();
                for (const item of visibleItems) {
                    if (item.stitchStatus === 'only') sel.add(item.uid);
                }
                syncPaneSelectionCheckboxes(side);
                updatePaneSelectionSlot(side);
            });
        });
        container.querySelectorAll('[data-select-clear]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-select-clear');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                sel.clear();
                syncPaneSelectionCheckboxes(side);
                updatePaneSelectionSlot(side);
            });
        });
    }

    const openFullscreenBodyEditor = (panel, side, uidKey) => {
        // WHY: Switching the underlying pane may release the editor's clean baseline.
        const bases = new Map(['left', 'right'].map(s => {
            const kind = state[s + 'Kind'], name = state[s + 'Target'];
            return [stitchDraftKey(kind, name), getDraftRecord(kind, name)];
        }));
        const publish = (item, value, dirty = true) => {
            if (disposed) return;
            const key = stitchDraftKey(item.kind, item.targetName);
            if (dirty && !session.drafts.has(key) && !pendingSplitReads.has(key)) {
                if (bases.get(key)) session.drafts.set(key, bases.get(key));
                else {
                    const read = ensureInitialSnapshot(item.kind, item.targetName)
                        .catch(() => null).finally(() => pendingSplitReads.delete(key));
                    pendingSplitReads.set(key, read);
                }
            }
            const originIsVirtual = item.readOnly;
            const syncSide = position => {
                const isOriginActiveOnSide = () => state[position + 'Kind'] === item.kind
                    && state[position + 'Target'] === item.targetName;
                if (originIsVirtual || !isOriginActiveOnSide()) return;
                const live = root.querySelector(`[data-entry-wrap="${position}"][data-entry-uid="${cssAttrEscape(item.uid)}"] .wbo-stitch-inline-panel`);
                const textarea = live?.querySelector('[data-ie-field="content"]');
                if (textarea) textarea.value = value;
                if (live) syncInlineSaveBtn(live, dirty);
            };
            ['left', 'right'].forEach(syncSide);
        };
        openStitchSplit({
            state, side, uid: uidKey, isVirtualSide, publish, keyFor: draftKeyFor,
            title: String(panel.querySelector('[data-ie-field="title"]')?.value ?? '').trim() || '全屏编辑',
            initial: panel.querySelector('[data-ie-field="content"]')?.value,
            disposers: activeFullscreenDisposers,
            createEditor: options => openFullscreenTextEditor({ ...options }),
            warn: message => showToast('warning', message),
            apply: buffer => runBusy(async () => {
                if (disposed) return false;
                const keys = new Set();
                for (const item of buffer.touched.values()) {
                    if (buffer.blocked(item)) {
                        showToast('warning', '两侧草稿有冲突，已保留修改。');
                        return false;
                    }
                    for (const key of buffer.pair(item)) keys.add(key);
                    if (!await ensureInitialSnapshot(item.kind, item.targetName) || disposed) {
                        if (!disposed) showToast('error', '无法读取原目标，已保留修改。');
                        return false;
                    }
                }
                const result = commitOpenInlineEditsToDrafts(null, keys);
                if (!result.ok) { showToast('error', result.error); return false; }
                if (keys.size) render({ preserveScroll: true });
                return true;
            }),
        });
    };

    const syncInlineSaveBtn = (panelEl, dirty) => {
        const btn = panelEl?.querySelector?.('[data-ie-save]');
        if (!(btn instanceof HTMLElement)) return;
        const isDirty = Boolean(dirty);
        btn.hidden = !isDirty;
        btn.classList.toggle('is-dirty-confirm', isDirty);
    };

    const bindInlinePanelEvents = (panel, wrap, side, uidKey) => {
        if (!panel || panel.dataset.wboInlineBound === '1') return;
        panel.dataset.wboInlineBound = '1';
        panel.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        const kind = side === 'left' ? state.leftKind : state.rightKind;
        const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
        const dKey = draftKeyFor(side, kind, targetName, uidKey);
        const recordFieldDraft = (fieldEl) => {
            if (kind === 'favorites' || isVirtualSide(side)) return;
            const field = fieldEl.getAttribute('data-ie-field');
            if (!field) return;
            const prev = state.draftEdits.get(dKey) || {};
            const next = { ...prev, side, kind, targetName, uid: uidKey, dirty: true };
            if (field === 'constant') next.constant = fieldEl.value === '1';
            else if (field === 'position' || field === 'depth' || field === 'order') {
                const rawNum = String(fieldEl.value ?? '').trim();
                if (rawNum === '') return;
                const parsed = Number(rawNum);
                if (!Number.isFinite(parsed)) return;
                next[field] = parsed;
            } else {
                next[field] = fieldEl.value;
            }
            state.draftEdits.set(dKey, next);
            syncInlineSaveBtn(panel, true);
        };
        const bindInlineField = (fieldEl) => {
            if (isVirtualSide(side)) {
                fieldEl.disabled = true;
                fieldEl.readOnly = true;
                return;
            }
            const evName = (fieldEl.tagName === 'SELECT' || fieldEl.type === 'hidden') ? 'change' : 'input';
            fieldEl.addEventListener(evName, () => recordFieldDraft(fieldEl));
            if (fieldEl.getAttribute('data-ie-field') === 'content') {
                fieldEl.addEventListener('blur', () => {
                    if (!state.draftEdits.get(dKey)?.dirty) state.inlineEditKeys.delete(dKey);
                });
            }
        };
        panel.querySelectorAll('[data-ie-field]').forEach(bindInlineField);
        wireTriggerModeSegmented(panel);
        const getInlineContent = () => {
            const draftContent = state.draftEdits.get(dKey)?.content;
            if (draftContent !== undefined) return String(draftContent);
            const items = side === 'left' ? state.leftItems : state.rightItems;
            const entry = (items || []).find((item) => String(item.uid) === String(uidKey));
            return String(entry?.content ?? '');
        };
        const switchPreviewToEditor = (preview, { focus = true } = {}) => {
            if (isVirtualSide(side) || !(preview instanceof HTMLElement) || !preview.isConnected) return null;
            state.inlineEditKeys.add(dKey);
            const rawContent = getInlineContent();
            const ta = document.createElement('textarea');
            ta.className = 'wbo-stitch-inline-textarea';
            ta.setAttribute('data-ie-field', 'content');
            ta.placeholder = '条目正文...';
            ta.spellcheck = false;
            ta.value = rawContent.startsWith('\n') ? `\n${rawContent}` : rawContent;
            preview.replaceWith(ta);
            bindInlineField(ta);
            if (focus) {
                focusElementPreventScroll(ta);
                try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch { /* ignore */ }
            }
            return ta;
        };
        const preview = panel.querySelector('[data-ie-preview-content]');
        const scrollPreviewMarkIntoCenter = (target, previewEl) => {
            if (!(target instanceof HTMLElement) || !(previewEl instanceof HTMLElement)) return;
            const centered = target.offsetTop - Math.max(0, (previewEl.clientHeight - target.offsetHeight) / 2);
            previewEl.scrollTop = Math.max(0, centered);
        };
        if (preview instanceof HTMLElement) {
            const marks = [...preview.querySelectorAll('mark.wbo-stitch-hit-mark')];
            if (marks.length > 0) {
                marks[0].classList.add('is-current');
                scrollPreviewMarkIntoCenter(marks[0], preview);
                const locBtn = panel.querySelector('[data-ie-locate-hit]');
                if (locBtn) {
                    locBtn.setAttribute('data-hit-idx', '0');
                    const span = locBtn.querySelector('span');
                    if (span) span.textContent = `定位命中 1/${marks.length}`;
                }
            }
            preview.addEventListener('click', (ev) => {
                ev.stopPropagation();
                switchPreviewToEditor(preview, { focus: true });
            });
            preview.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    switchPreviewToEditor(preview, { focus: true });
                }
            });
        }
        panel.querySelectorAll('[data-jump-issue]').forEach((warnBtn) => {
            warnBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                jumpToSyntaxIssue(warnBtn.getAttribute('data-jump-issue'), warnBtn.getAttribute('data-uid'));
            });
        });
        panel.querySelectorAll('[data-ie-fullscreen]').forEach((fsBtn) => {
            fsBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const preview = panel.querySelector('[data-ie-preview-content]');
                if (preview instanceof HTMLElement) switchPreviewToEditor(preview, { focus: false });
                openFullscreenBodyEditor(panel, side, uidKey);
            });
        });
        panel.querySelectorAll('[data-ie-locate-hit]').forEach((locBtn) => {
            locBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const preview = panel.querySelector('[data-ie-preview-content]');
                if (preview instanceof HTMLElement) {
                    const marks = [...preview.querySelectorAll('mark.wbo-stitch-hit-mark')];
                    if (marks.length === 0) return;
                    const prevIdx = Number(locBtn.getAttribute('data-hit-idx') ?? '0');
                    const curIdx = Number.isFinite(prevIdx) && prevIdx >= 0 ? prevIdx % marks.length : 0;
                    const nextIdx = (curIdx + 1) % marks.length;
                    marks.forEach((mark, i) => mark.classList.toggle('is-current', i === nextIdx));
                    locBtn.setAttribute('data-hit-idx', String(nextIdx));
                    const span = locBtn.querySelector('span');
                    if (span) span.textContent = `定位命中 ${nextIdx + 1}/${marks.length}`;
                    scrollPreviewMarkIntoCenter(marks[nextIdx], preview);
                    return;
                }
                const ta = panel.querySelector('[data-ie-field="content"]');
                if (!(ta instanceof HTMLTextAreaElement)) return;
                const activeQuery = String((side === 'left' ? state.leftQuery : state.rightQuery) ?? '').trim();
                const hits = findAllSearchHitRanges(ta.value, activeQuery);
                if (hits.length === 0) return;
                const rawPrevIdx = Number(locBtn.getAttribute('data-hit-idx'));
                const prevIdx = Number.isFinite(rawPrevIdx) ? rawPrevIdx : -1;
                const nextIdx = ((prevIdx + 1) % hits.length + hits.length) % hits.length;
                locBtn.setAttribute('data-hit-idx', String(nextIdx));
                const span = locBtn.querySelector('span');
                if (span) span.textContent = `定位命中 ${nextIdx + 1}/${hits.length}`;
                if (isDesktopAutoFocusAllowed()) ta.focus({ preventScroll: true });
                selectTextareaRange(ta, hits[nextIdx]);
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
                void saveInlineEntryFields(saveBtn.getAttribute('data-ie-save'), saveBtn.getAttribute('data-uid'), panel);
            });
        });
        panel.querySelector('[data-ie-duplicate]')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            void duplicateEntryInPane(side, uidKey);
        });
        panel.querySelectorAll('[data-ie-collapse]').forEach((colBtn) => {
            colBtn.addEventListener('click', async (ev) => {
                ev.stopPropagation();
                if (state.draftEdits.get(dKey)?.dirty) {
                    const ok = await openConfirmDialog({
                        title: '有未保存的编辑',
                        message: '收起将放弃该条目尚未保存的修改，确定收起吗？',
                        confirmText: '放弃并收起',
                        cancelText: '继续编辑',
                        danger: true,
                    });
                    if (!ok) return;
                    state.draftEdits.delete(dKey);
                }
                const expSet = side === 'left' ? state.leftExpanded : state.rightExpanded;
                expSet.delete(uidKey);
                state.inlineEditKeys.delete(dKey);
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
                    const nextChev = document.createElement('i');
                    nextChev.className = `fa-solid ${nextOpen ? 'fa-chevron-down' : 'fa-chevron-right'} wbo-chevron`;
                    nextChev.setAttribute('aria-hidden', 'true');
                    chev.replaceWith(nextChev);
                }
            });
        });
    };

    function jumpToSyntaxIssue(side, uidKey, { requireSyntaxIssue = true } = {}) {
        clearPaneSearchTimers();
        const key = String(uidKey);
        const info = state[side + 'Syntax']?.get(key);
        const items = state[side + 'Items'];
        const entry = items.find((item) => String(item.uid) === key);
        if (!entry || (requireSyntaxIssue && !info?.issues.length)) return;

        const filters = {
            onlyEnabled: state[side + 'OnlyEnabled'],
            statusFilter: state[side + 'StatusFilter'],
        };
        const queryKey = side + 'Query';
        if (!filterEntriesForPane([entry], state[queryKey]).length) state[queryKey] = '';
        if (!filterEntriesForPane([entry], '', { onlyEnabled: filters.onlyEnabled }).length) state[side + 'OnlyEnabled'] = false;
        if (!filterEntriesForPane([entry], '', { statusFilter: filters.statusFilter }).length) state[side + 'StatusFilter'] = 'all';
        const group = buildGroupedSectionsForEntries(items, state[side + 'GroupConfig'])
            ?.find((section) => section.entries.some((item) => String(item.uid) === key));
        if (group) state[side + 'CollapsedGroups'].delete(group.id);
        state[side + 'Expanded'].add(key);
        refreshPaneDom(side);

        const wrap = root.querySelector(`[data-entry-wrap="${side}"][data-entry-uid="${cssAttrEscape(key)}"]`);
        const panel = wrap?.querySelector('.wbo-stitch-inline-panel');
        const preview = panel?.querySelector('[data-ie-preview-content]');
        if (preview instanceof HTMLElement) preview.click();
        const ta = panel?.querySelector('[data-ie-field="content"]');
        if (!ta) return;
        const row = wrap.querySelector('.wbo-stitch-entry-row');
        row?.classList.add('is-jump-highlight');
        setTimeout(() => row?.classList.remove('is-jump-highlight'), 1800);
        const issue = analyzeEntrySyntax(ta.value).issues[0];
        if (issue) {
            if (isDesktopAutoFocusAllowed()) ta.focus({ preventScroll: true });
            selectTextareaRange(ta, issue);
        }
        scrollWithinContainer(root.querySelector(`[data-pane-list="${side}"]`), ta, { block: 'center', behavior: 'auto' });
    }

    function ensurePaneListDelegation(listEl) {
        if (!listEl || listEl.dataset.wboListDelegated === '1') return;
        listEl.dataset.wboListDelegated = '1';

        listEl.addEventListener('click', async (ev) => {
            const target = ev.target instanceof Element ? ev.target : null;
            if (!target || target.closest('.wbo-stitch-inline-panel')) return;

            const moreBtn = target.closest('[data-preset-group-more]');
            if (moreBtn) {
                ev.stopPropagation();
                const side = moreBtn.getAttribute('data-preset-group-more');
                const gid = moreBtn.getAttribute('data-group-id');
                const cur = state.presetGroupMenu;
                state.presetGroupMenu = (cur?.side === side && cur?.groupId === gid) ? null : { side, groupId: gid };
                refreshOpenPortalMenus();
                return;
            }
            const renameBtn = target.closest('[data-preset-group-rename]');
            if (renameBtn) {
                ev.stopPropagation();
                void handleRenamePresetGroup(renameBtn.getAttribute('data-preset-group-rename'), renameBtn.getAttribute('data-group-id'));
                return;
            }
            const dissolveBtn = target.closest('[data-preset-group-dissolve]');
            if (dissolveBtn) {
                ev.stopPropagation();
                void handleDissolvePresetGroup(dissolveBtn.getAttribute('data-preset-group-dissolve'), dissolveBtn.getAttribute('data-group-id'));
                return;
            }
            const deleteGrpBtn = target.closest('[data-preset-group-delete-all]');
            if (deleteGrpBtn) {
                ev.stopPropagation();
                void handleDeletePresetGroupWithEntries(deleteGrpBtn.getAttribute('data-preset-group-delete-all'), deleteGrpBtn.getAttribute('data-group-id'));
                return;
            }
            const groupSwitch = target.closest('[data-preset-group-switch]');
            if (groupSwitch) {
                ev.stopPropagation();
                const side = groupSwitch.getAttribute('data-preset-group-switch');
                if (guardVirtualWrite(side, '切换预设分组开关')) return;
                const gid = groupSwitch.getAttribute('data-group-id');
                const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
                const gcfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
                if (!targetName || !gid || !gcfg) return;
                const grp = gcfg.groups.find((g) => g.id === gid);
                if (!grp) return;
                await runBusy(async () => {
                    const nextEnabled = grp.enabled === false;
                    const res = await applyTargetDraftMutation('preset', targetName, `${nextEnabled ? '开启' : '关闭'}「${grp.name}」分组`, (payload) => (
                        applyDraftTogglePresetGroupEnabled(payload, gid, nextEnabled, { presetName: targetName, groupConfig: gcfg })
                    ), `group:${gid}`);
                    if (disposed) return;
                    if (!res.ok) {
                        showToast('error', res.error || '切换预设分组开关失败');
                        return;
                    }
                    refreshPaneDom(side);
                    restorePaneScroll(side);
                });
                return;
            }
            const groupToggle = target.closest('[data-group-toggle]');
            if (groupToggle) {
                const side = groupToggle.getAttribute('data-group-toggle');
                const gid = groupToggle.getAttribute('data-group-id');
                const collapsed = side === 'left' ? state.leftCollapsedGroups : state.rightCollapsedGroups;
                const section = groupToggle.closest('.wbo-stitch-group-sec');
                if (!section) {
                    recordFoldTraceBranch('stitch', { kind: 'group-collapse', side, branch: 'short-circuit:no-section', targetEl: groupToggle });
                    return;
                }
                const stateBefore = section.classList.contains('is-collapsed') ? 'collapsed' : 'expanded';
                const hidden = !section.classList.contains('is-collapsed');
                if (hidden) collapsed.add(gid);
                else collapsed.delete(gid);
                section.classList.toggle('is-collapsed', hidden);
                groupToggle.setAttribute('aria-expanded', String(!hidden));
                groupToggle.querySelector('.wbo-stitch-group-chev').innerHTML =
                    wboIcon(hidden ? 'chevron-right' : 'chevron-down', 12, { strokeWidth: 2 });
                section.querySelector('.wbo-stitch-group-body')?.remove();
                if (!hidden) {
                    const body = document.createElement('div');
                    body.className = 'wbo-stitch-group-body';
                    body.innerHTML = renderPaneListHtml(side, gid);
                    section.appendChild(body);
                    bindPaneListRowEvents(body);
                }
                const toggleAllBtn = root.querySelector(`[data-toggle-all-groups="${side}"]`);
                const gcfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
                if (toggleAllBtn && gcfg?.groups?.length) {
                    const allOff = gcfg.groups.every((g) => collapsed.has(g.id));
                    toggleAllBtn.textContent = allOff ? '全部展开' : '全部折叠';
                }
                if (side === 'left' ? state.leftMultiSelect : state.rightMultiSelect) {
                    updatePaneSelectionSlot(side);
                }
                recordFoldTraceBranch('stitch', {
                    kind: 'group-collapse',
                    side,
                    branch: hidden ? 'applied:collapse' : 'applied:expand',
                    targetEl: groupToggle,
                    stateBefore,
                });
                return;
            }
            const jumpWarnBtn = target.closest('[data-jump-issue]');
            if (jumpWarnBtn) {
                ev.stopPropagation();
                jumpToSyntaxIssue(jumpWarnBtn.getAttribute('data-jump-issue'), jumpWarnBtn.getAttribute('data-uid'));
                return;
            }
            const starBtn = target.closest('[data-entry-star]');
            if (starBtn) {
                ev.stopPropagation();
                handleToggleEntryStar(starBtn.getAttribute('data-entry-star'), starBtn.getAttribute('data-uid'), starBtn);
                return;
            }
            const swBtn = target.closest('[data-entry-switch]');
            if (swBtn) {
                ev.stopPropagation();
                toggleEntryEnabledInPlace(swBtn.getAttribute('data-entry-switch'), swBtn.getAttribute('data-uid'), swBtn);
                return;
            }
            const rowMenuBtn = target.closest('[data-row-menu-toggle]');
            if (rowMenuBtn) {
                ev.stopPropagation();
                const menuSide = rowMenuBtn.getAttribute('data-row-menu-toggle');
                const menuUid = rowMenuBtn.getAttribute('data-uid');
                const curMenu = state.rowActionMenu;
                state.rowActionMenu = curMenu && curMenu.side === menuSide && String(curMenu.uid) === String(menuUid)
                    ? null
                    : { side: menuSide, uid: menuUid };
                refreshOpenPortalMenus();
                return;
            }
            const diffBtn = target.closest('[data-open-diff]');
            if (diffBtn) {
                ev.stopPropagation();
                openEntryInFullDiff(diffBtn.getAttribute('data-open-diff'), diffBtn.getAttribute('data-uid'));
                return;
            }
            const rowCopyBtn = target.closest('[data-row-copy]');
            if (rowCopyBtn) {
                ev.stopPropagation();
                void duplicateEntryInPane(rowCopyBtn.getAttribute('data-row-copy'), rowCopyBtn.getAttribute('data-uid'));
                return;
            }
            const rowDeleteBtn = target.closest('[data-row-delete]');
            if (rowDeleteBtn) {
                ev.stopPropagation();
                void handleDeleteEntries(rowDeleteBtn.getAttribute('data-row-delete'), [rowDeleteBtn.getAttribute('data-uid')]);
                return;
            }
            const favJumpBtn = target.closest('[data-fav-jump]');
            if (favJumpBtn) {
                ev.stopPropagation();
                void handleJumpToFavoriteSource(favJumpBtn.getAttribute('data-fav-jump'), favJumpBtn.getAttribute('data-uid'));
                return;
            }
            const favGroupBtn = target.closest('[data-fav-group-edit]');
            if (favGroupBtn) {
                ev.stopPropagation();
                openFavPickerForFavorite(favGroupBtn.getAttribute('data-fav-group-edit'), favGroupBtn.getAttribute('data-fav-id'), favGroupBtn);
                return;
            }
            const expandBtn = target.closest('[data-toggle-expand]');
            if (expandBtn) {
                ev.stopPropagation();
                const side = expandBtn.getAttribute('data-toggle-expand');
                const uidKey = String(expandBtn.getAttribute('data-uid') ?? '');
                const expSet = side === 'left' ? state.leftExpanded : state.rightExpanded;
                const wrap = expandBtn.closest('.wbo-stitch-entry-wrap');
                const items = side === 'left' ? state.leftItems : state.rightItems;
                const entry = items.find((e) => String(e.uid) === uidKey);
                if (!wrap || !entry) {
                    recordFoldTraceBranch('stitch', { kind: 'entry-expand', side, branch: 'short-circuit:no-entry', targetEl: expandBtn });
                    return;
                }

                const isCurrentlyOpen = expSet.has(uidKey)
                    || wrap.classList.contains('is-expanded')
                    || Boolean(wrap.querySelector('.wbo-stitch-inline-panel'));

                if (isCurrentlyOpen) {
                    const kind = side === 'left' ? state.leftKind : state.rightKind;
                    const targetName = side === 'left' ? state.leftTarget : state.rightTarget;
                    const dKey = draftKeyFor(side, kind, targetName, uidKey);
                    let dirtyConfirm = 'clean';
                    if (state.draftEdits.get(dKey)?.dirty) {
                        const ok = await openConfirmDialog({
                            title: '有未保存的编辑',
                            message: '收起将放弃该条目尚未保存的修改，确定收起吗？',
                            confirmText: '放弃并收起',
                            cancelText: '继续编辑',
                            danger: true,
                        });
                        if (disposed || !ok) {
                            recordFoldTraceBranch('stitch', {
                                kind: 'entry-expand',
                                side,
                                branch: 'short-circuit:dirty-cancel',
                                dirtyConfirm: 'cancelled',
                                targetEl: expandBtn,
                                stateBefore: 'expanded',
                            });
                            return;
                        }
                        dirtyConfirm = 'confirmed';
                        state.draftEdits.delete(dKey);
                    }
                    expSet.delete(uidKey);
                    state.inlineEditKeys.delete(dKey);
                    wrap.classList.remove('is-expanded');
                    wrap.querySelectorAll('.wbo-stitch-inline-panel').forEach((p) => p.remove());
                    recordFoldTraceBranch('stitch', {
                        kind: 'entry-expand',
                        side,
                        branch: 'applied:collapse',
                        dirtyConfirm,
                        targetEl: expandBtn,
                        stateBefore: 'expanded',
                    });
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
                    recordFoldTraceBranch('stitch', {
                        kind: 'entry-expand',
                        side,
                        branch: 'applied:expand',
                        slotConnected: Boolean(panel && wrap.isConnected),
                        targetEl: expandBtn,
                        stateBefore: 'collapsed',
                    });
                }
            }
        });

        listEl.addEventListener('change', (ev) => {
            const cb = ev.target instanceof Element ? ev.target.closest('[data-entry-check]') : null;
            if (!cb || cb.closest('.wbo-stitch-inline-panel')) return;
            const side = cb.getAttribute('data-entry-check');
            const sel = side === 'left' ? state.leftSelected : state.rightSelected;
            if (cb.checked) sel.add(cb.value);
            else sel.delete(cb.value);
            cb.closest('.wbo-stitch-entry-row')?.classList.toggle('is-checked', cb.checked);
            updatePaneSelectionSlot(side);
        });

        listEl.addEventListener('pointerdown', (ev) => {
            if (ev.button !== 0 && ev.pointerType === 'mouse') return;
            const target = ev.target instanceof Element ? ev.target : null;
            if (!target || target.closest('.wbo-stitch-inline-panel')) return;

            const grip = target.closest('[data-stitch-group-drag]');
            if (grip) {
                startGroupPointerDrag(
                    ev,
                    grip.getAttribute('data-stitch-group-drag'),
                    grip.getAttribute('data-group-id'),
                    grip,
                );
                return;
            }
            const row = target.closest('[data-stitch-row]');
            if (row) {
                // WHY: the 260ms hold-to-drag used to arm on the row's own action icons, so a slightly
                // slow tap on ··· / 复制 / 删除 was swallowed by the drag (menu "could not open").
                if (target.closest('.wbo-stitch-row-check, .wbo-stitch-switch, .wbo-stitch-row-diff-btn, .wbo-stitch-star-btn, .wbo-stitch-row-act, [data-row-menu-toggle], [data-row-copy], [data-row-delete], .wbo-stitch-fav-move-select, input, textarea, select')) return;
                startRowPointerDrag(ev, row, row.getAttribute('data-stitch-row'), row.getAttribute('data-entry-uid'));
            }
        });
    }

    function bindPaneListRowEvents(container) {
        if (!container) return;
        if (container.matches?.('[data-pane-list]')) ensurePaneListDelegation(container);
        else container.querySelectorAll('[data-pane-list]').forEach(ensurePaneListDelegation);

        // Bind any inline panels already expanded on re-render
        container.querySelectorAll('.wbo-stitch-inline-panel').forEach((panel) => {
            const wrap = panel.closest('.wbo-stitch-entry-wrap');
            if (!wrap) return;
            const side = wrap.getAttribute('data-entry-wrap');
            const uidKey = String(wrap.getAttribute('data-entry-uid') ?? '');
            bindInlinePanelEvents(panel, wrap, side, uidKey);
        });
    }

    function syncOnlyEnabledButton(side) {
        const enabled = side === 'left' ? state.leftOnlyEnabled : state.rightOnlyEnabled;
        root.querySelectorAll(`[data-only-enabled="${side}"]`).forEach((btn) => {
            btn.classList.toggle('is-active', enabled);
            btn.setAttribute('aria-pressed', String(enabled));
            btn.title = enabled ? '点击取消，显示全部条目' : '仅显示当前已启用的条目';
            const onlyBox = btn.querySelector('.wbo-stitch-only-box');
            if (onlyBox) onlyBox.innerHTML = enabled ? wboIcon('check', 10, { strokeWidth: 2.6 }) : '';
            const onlyLabel = btn.querySelector('.wbo-stitch-only-label');
            if (onlyLabel) onlyLabel.textContent = '只看已开';
        });
    }

    function refreshPaneList(side) {
        const list = root.querySelector(`[data-pane-list="${side}"]`);
        if (list) {
            const scrollTop = list.scrollTop;
            list.innerHTML = renderPaneListHtml(side);
            bindPaneListRowEvents(list);
            restoreListScrollPosition(list, side, scrollTop, null);
        }
        syncOnlyEnabledButton(side);
        syncPaneToolboxBadge(side);
        if (side === 'left' ? state.leftMultiSelect : state.rightMultiSelect) {
            updatePaneSelectionSlot(side);
        }
    }

    /**
     * P1-7: replace only one pane. The chrome, the sibling pane's nodes/listeners/scroll and any
     * open favorite popover remain untouched; callers restore this pane's remembered scroll.
     */
    function refreshPaneDom(side) {
        if (disposed || !modal?.isConnected || state.inlineDiff) return;
        const oldPane = root.querySelector(`[data-stitch-pane="${side}"]`);
        if (!oldPane) return;
        detachGroupedSelectsIn(oldPane);
        if (paneSearchTimers[side]) {
            clearTimeout(paneSearchTimers[side]);
            paneSearchTimers[side] = 0;
        }
        const tmp = document.createElement('div');
        tmp.innerHTML = renderPaneHtml(side, allWorldNames());
        const freshPane = tmp.querySelector(`[data-stitch-pane="${side}"]`);
        if (!freshPane) return;
        oldPane.replaceWith(freshPane);
        bindPaneEvents(freshPane);
        syncMultiToggleButton();
        syncPaneCompactHeads();
        ensurePaneResizeObserver();
        const otherSide = side === 'left' ? 'right' : 'left';
        syncPaneDiffBadges(otherSide);
        syncStatusStripOverflowHints();
    }

    /** Open, close or move the inline new-entry form using pane-local renders only. */
    function toggleCreateEntrySide(side) {
        const prevSide = state.createEntrySide;
        state.createEntrySide = prevSide === side ? null : side;
        if ((prevSide === 'left' || prevSide === 'right') && prevSide !== side) {
            refreshPaneDom(prevSide);
            restorePaneScroll(prevSide);
        }
        if (side === 'left' || side === 'right') {
            refreshPaneDom(side);
            restorePaneScroll(side);
        }
    }

    /** Update only the diff/status pills of an unchanged pane, keeping its DOM and scroll state. */
    function syncPaneDiffBadges(side) {
        const list = root?.querySelector(`[data-pane-list="${side}"]`);
        if (!list) return;
        const isLeft = side === 'left';
        const kind = isLeft ? state.leftKind : state.rightKind;
        const isFavPane = kind === 'favorites';
        const bothComparable = Boolean(
            state.leftTarget && state.rightTarget
            && state.leftKind !== 'favorites' && state.rightKind !== 'favorites',
        );
        const items = isLeft ? state.leftItems : state.rightItems;
        const byUid = new Map((items || []).map((entry) => [String(entry.uid), entry]));
        const resolveSpec = (status) => {
            if (isFavPane) return { cls: 'is-status-neutral', label: '对比', title: '点击打开对比视图' };
            if (!bothComparable) return null;
            if (status === 'modified') return { cls: 'is-status-modified', label: '有差异', title: '与对侧有差异，点击查看详细对比' };
            if (status === 'only') return { cls: 'is-status-only', label: '仅本侧', title: '仅本侧存在，点击查看条目内容' };
            if (status === 'same') return { cls: 'is-status-same', label: '相同', title: '两侧内容一致，点击查看对比' };
            return null;
        };
        list.querySelectorAll('.wbo-stitch-entry-wrap[data-entry-uid]').forEach((wrap) => {
            const uid = String(wrap.getAttribute('data-entry-uid') ?? '');
            const entry = byUid.get(uid);
            if (!entry) return;
            const controls = isFavPane
                ? wrap.querySelector('.wbo-stitch-entry-bottom .wbo-stitch-entry-controls')
                : wrap.querySelector('.wbo-stitch-entry-top .wbo-stitch-entry-controls');
            if (!controls) return;
            const existing = controls.querySelector(':scope > [data-open-diff]');
            const spec = resolveSpec(entry.stitchStatus);
            if (!spec) {
                existing?.remove();
                return;
            }
            let btn = existing;
            if (!btn) {
                btn = document.createElement('button');
                btn.type = 'button';
                btn.setAttribute('data-open-diff', side);
                btn.setAttribute('data-uid', uid);
                controls.appendChild(btn);
            } else if (controls.children[controls.children.length - 1] !== btn) {
                controls.appendChild(btn);
            }
            btn.className = `wbo-stitch-row-diff-btn ${spec.cls}`;
            btn.textContent = spec.label;
            btn.title = spec.title;
        });
        if (!isFavPane) {
            const strip = root.querySelector(`[data-status-strip="${side}"]`);
            if (strip) {
                const s = state.summary || {};
                const onlyCnt = isLeft ? (s.onlyLeft || 0) : (s.onlyRight || 0);
                const onlyPill = strip.querySelector('[data-status-pill="only"]');
                const modPill = strip.querySelector('[data-status-pill="modified"]');
                const samePill = strip.querySelector('[data-status-pill="same"]');
                if (onlyPill) onlyPill.innerHTML = `<span class="wbo-stitch-legend-dot is-only" aria-hidden="true"></span>仅本侧 ${onlyCnt}`;
                if (modPill) modPill.innerHTML = `<span class="wbo-stitch-legend-dot is-modified" aria-hidden="true"></span>有差异 ${s.modified || 0}`;
                if (samePill) samePill.textContent = `相同 ${s.same || 0}`;
            }
            syncPaneToolboxBadge(side);
        }
    }

    function toggleReplacePicker() {
        if (state.replacePicker) {
            clearOpenMenuStates('replacePicker');
            state.replacePicker = null;
            refreshOpenPortalMenus();
            return;
        }
        const isWritable = (s) => {
            const kind = s === 'left' ? state.leftKind : state.rightKind;
            const name = s === 'left' ? state.leftTarget : state.rightTarget;
            return Boolean(name && kind !== 'favorites' && !isVirtualSide(s));
        };
        const canLeft = isWritable('left');
        const canRight = isWritable('right');
        if (!canLeft && !canRight) {
            showToast('info', '请先打开至少一本世界书或预设');
            return;
        }
        const sameBook = canLeft && canRight && state.leftKind === state.rightKind && state.leftTarget === state.rightTarget;
        const targetScope = (canLeft && canRight && !sameBook) ? 'both' : (canLeft ? 'left' : 'right');
        clearOpenMenuStates('replacePicker');
        state.replacePicker = {
            targetScope,
            pairs: [{ find: '', replacement: '' }],
            scope: { content: true, title: false, keys: false },
            caseSensitive: false,
            useRegex: false,
            selected: new Set(),
            regexError: '',
        };
        refreshOpenPortalMenus();
    }

    /** Update only the kind segmented buttons and selector control when loaded content did not change. */
    function syncSideBrowseControlsInPlace(side) {
        const paneEl = root.querySelector(`[data-stitch-pane="${side}"]`);
        if (!paneEl) return;
        const isLeft = side === 'left';
        const browseKind = isLeft ? state.leftBrowseKind : state.rightBrowseKind;
        const loadedKind = isLeft ? state.leftKind : state.rightKind;
        const targetName = isLeft ? state.leftTarget : state.rightTarget;
        const isShowingSameKind = browseKind === loadedKind;
        // WHY: switching the picker in place skips the list render, including its empty hint.
        if (!targetName && loadedKind !== 'favorites' && !(isLeft ? state.loadingLeft : state.loadingRight)) {
            const hint = paneEl.querySelector('[data-pane-list] .wbo-empty-state');
            if (hint) hint.textContent = browseKind === 'preset' ? '请选择预设' : '请选择世界书';
        }
        const worldList = allWorldNames();
        paneEl.querySelectorAll('[data-kind-switch]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.getAttribute('data-kind') === browseKind);
        });
        const wrap = paneEl.querySelector('.wbo-stitch-book-wrap');
        if (!wrap) return;
        detachGroupedSelectsIn(wrap);
        let selectorHtml = '';
        if (browseKind === 'preset') {
            const selectedVal = isShowingSameKind ? targetName : '';
            const isVirtualPreset = Boolean(selectedVal && isVirtualSide(side));
            const pickerOpen = state.presetPickerSide === side;
            const displayTitle = selectedVal ? `${isVirtualPreset ? '[临时] ' : ''}${presetLabel(selectedVal)}` : '选择预设';
            selectorHtml = `
                <div class="wbo-stitch-preset-picker" data-preset-picker="${side}">
                    <button type="button" class="wbo-stitch-preset-trigger${pickerOpen ? ' is-open' : ''}" data-preset-picker-trigger="${side}" aria-expanded="${pickerOpen ? 'true' : 'false'}" title="${esc(displayTitle)}">
                        <span class="wbo-stitch-preset-trigger-text">${selectedVal ? middleNameHtml(displayTitle, esc) : '选择预设'}</span>
                        <i class="fa-solid ${pickerOpen ? 'fa-chevron-up' : 'fa-chevron-down'}" aria-hidden="true"></i>
                    </button>
                </div>
            `;
        } else {
            const selectedVal = isShowingSameKind ? targetName : '';
            selectorHtml = `
                <select class="wbo-select wbo-stitch-book-select" data-target-select="${side}" data-target-kind="worldbook" aria-label="选择世界书" title="${esc(selectedVal || '选择世界书')}">
                    ${renderStitchWorldbookOptionsHtml(side, selectedVal, worldList)}
                </select>
            `;
        }
        wrap.classList.toggle('is-empty', !selectorHtml);
        wrap.innerHTML = selectorHtml;
        wrap.querySelectorAll('[data-preset-picker-trigger]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const s = btn.getAttribute('data-preset-picker-trigger');
                const nextOpen = state.presetPickerSide === s ? null : s;
                clearOpenMenuStates('presetPickerSide');
                state.presetPickerSide = nextOpen;
                state.presetPickerQuery = '';
                refreshOpenPortalMenus();
                if (state.presetPickerSide) void ensurePresetListLoaded();
            });
        });
        wrap.querySelectorAll('[data-target-select]').forEach((sel) => {
            const s = sel.getAttribute('data-target-select');
            const k = sel.getAttribute('data-target-kind');
            sel.addEventListener('change', () => {
                void switchPickerTarget(s, sel);
            });
            if (k === 'worldbook') mountStitchWorldbookSelect(sel);
        });
    }

    /** Bind listeners owned by one pane so replacing that pane never duplicates handlers on its sibling. */
    function bindPaneEvents(paneEl) {
        if (!paneEl) return;
        const paneSide = paneEl.getAttribute('data-stitch-pane') || '';
        paneEl.querySelectorAll('[data-pane-save-slot]').forEach((slot) => {
            bindSaveDraftChip(slot, slot.dataset.paneSaveSlot);
        });

        paneEl.querySelectorAll('[data-kind-switch]').forEach((btn) => {
            btn.addEventListener('click', () => {
                switchSideKind(btn.getAttribute('data-kind-switch'), btn.getAttribute('data-kind'));
            });
        });

        paneEl.querySelectorAll('[data-pane-toolbox-toggle]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = btn.getAttribute('data-pane-toolbox-toggle');
                clearOpenMenuStates('paneToolbox');
                state.paneToolbox = state.paneToolbox === side ? null : side;
                refreshOpenPortalMenus();
            });
        });
        paneEl.querySelectorAll('[data-compact-fav-trigger]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = btn.getAttribute('data-compact-fav-trigger');
                clearOpenMenuStates('compactFavMenuSide');
                state.compactFavMenuSide = state.compactFavMenuSide === side ? null : side;
                refreshOpenPortalMenus();
            });
        });

        paneEl.querySelectorAll('[data-preset-picker-trigger]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = btn.getAttribute('data-preset-picker-trigger');
                const nextOpen = state.presetPickerSide === side ? null : side;
                clearOpenMenuStates('presetPickerSide');
                state.presetPickerSide = nextOpen;
                state.presetPickerQuery = '';
                refreshOpenPortalMenus();
                if (state.presetPickerSide) void ensurePresetListLoaded();
            });
        });

        paneEl.querySelectorAll('[data-target-select]').forEach((sel) => {
            const side = sel.getAttribute('data-target-select');
            const kind = sel.getAttribute('data-target-kind');
            sel.addEventListener('change', () => {
                void switchPickerTarget(side, sel);
            });
            if (kind === 'worldbook') mountStitchWorldbookSelect(sel);
        });

        paneEl.querySelectorAll('[data-syntax-panel-toggle]').forEach((btn) => {
            btn.addEventListener('click', togglePaneSyntax);
        });
        paneEl.querySelectorAll('[data-create-menu-toggle]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = btn.getAttribute('data-create-menu-toggle');
                const nextSide = state.createMenuSide === side ? null : side;
                clearOpenMenuStates('createMenuSide');
                state.createMenuSide = nextSide;
                refreshOpenPortalMenus();
            });
        });

        const isInternalBookDrag = (ev) => {
            if (readBookDrag(document)?.length) return true;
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
            if (!paneEl.contains(ev.relatedTarget)) paneEl.classList.remove('is-drop-target');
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
            if (draggedBooks.length === 0 && Array.isArray(readBookDrag(document))) {
                draggedBooks = readBookDrag(document).map((x) => String(x ?? '').trim()).filter(Boolean);
            }
            if (draggedBooks.length === 0 && dt?.getData) {
                const plain = dt.getData('text/plain') || '';
                draggedBooks = plain.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
            }
            endBookDrag(document);
            const validSet = new Set(allWorldNames());
            const matched = draggedBooks.filter((n) => validSet.has(n));
            if (matched.length === 0) return;
            ev.preventDefault();
            ev.stopPropagation();
            const side = paneEl.getAttribute('data-stitch-pane');
            void loadSide(side, matched[0], { explicitKind: 'worldbook' });
            if (matched.length >= 2) {
                const otherSide = side === 'left' ? 'right' : 'left';
                void loadSide(otherSide, matched[1], { explicitKind: 'worldbook' });
            }
        });
        paneEl.querySelector('[data-create-entry-cancel]')?.addEventListener('click', () => {
            const side = state.createEntrySide || paneSide;
            state.createEntrySide = null;
            refreshPaneDom(side);
            restorePaneScroll(side);
        });
        wireTriggerModeSegmented(paneEl);
        paneEl.querySelectorAll('[data-create-entry-submit]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-create-entry-submit');
                const formEl = root.querySelector(`[data-create-entry-form="${side}"]`);
                if (formEl) handleCreateEntrySubmit(side, formEl);
            });
        });

        paneEl.querySelectorAll('[data-pane-search]').forEach((inp) => {
            const side = inp.getAttribute('data-pane-search');
            let composing = false;
            const applyValue = () => {
                const prevValue = String((side === 'left' ? state.leftQuery : state.rightQuery) ?? '');
                if (prevValue !== inp.value) state.inlineEditKeys.clear();
                if (side === 'left') state.leftQuery = inp.value;
                else state.rightQuery = inp.value;
            };
            const flushSearch = () => {
                if (paneSearchTimers[side]) {
                    clearTimeout(paneSearchTimers[side]);
                    paneSearchTimers[side] = 0;
                }
                applyValue();
                refreshPaneList(side);
            };
            const scheduleSearch = () => {
                if (!inp.value) {
                    flushSearch();
                    return;
                }
                if (paneSearchTimers[side]) clearTimeout(paneSearchTimers[side]);
                paneSearchTimers[side] = setTimeout(() => {
                    paneSearchTimers[side] = 0;
                    if (!disposed && modal.isConnected) refreshPaneList(side);
                }, 150);
            };
            inp.addEventListener('input', (ev) => {
                if (composing || ev.isComposing) return;
                applyValue();
                scheduleSearch();
            });
            inp.addEventListener('compositionstart', () => {
                composing = true;
                if (paneSearchTimers[side]) {
                    clearTimeout(paneSearchTimers[side]);
                    paneSearchTimers[side] = 0;
                }
            });
            inp.addEventListener('compositionend', () => {
                composing = false;
                applyValue();
                scheduleSearch();
            });
            inp.addEventListener('change', flushSearch);
            inp.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter' && !ev.isComposing) flushSearch();
            });
        });

        paneEl.querySelectorAll('[data-fav-group-pill]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-fav-group-pill');
                const gid = btn.getAttribute('data-fav-group-id') || FAVORITE_GROUP_ALL;
                const curTarget = side === 'left' ? state.leftTarget : state.rightTarget;
                if (curTarget === gid) return;
                void loadSide(side, gid, { explicitKind: 'favorites' });
            });
        });
        paneEl.querySelectorAll('[data-fav-strip-expand]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = btn.getAttribute('data-fav-strip-expand');
                const expanded = side === 'left' ? !state.leftFavStripExpanded : !state.rightFavStripExpanded;
                if (side === 'left') state.leftFavStripExpanded = expanded;
                else state.rightFavStripExpanded = expanded;
                // P1-2: toggling the pill rail is a class-only change; never rebuild the pane/list.
                const wrap = root.querySelector(`[data-fav-groups-wrap="${side}"]`);
                wrap?.classList.toggle('is-expanded', expanded);
                btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
                btn.title = expanded ? '收起为单行' : '展开全部分组';
                btn.innerHTML = wboIcon(expanded ? 'chevron-up' : 'chevron-down', 12);
                syncStatusStripOverflowHints();
            });
        });
        paneEl.querySelectorAll('[data-status-pill]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-status-side')
                    || btn.closest('[data-status-strip]')?.getAttribute('data-status-strip')
                    || paneSide || 'left';
                const next = btn.getAttribute('data-status-pill') || 'all';
                if (side === 'left') {
                    if (state.leftStatusFilter === next) return;
                    state.leftStatusFilter = next;
                } else {
                    if (state.rightStatusFilter === next) return;
                    state.rightStatusFilter = next;
                }
                for (const pill of btn.parentElement.querySelectorAll('[data-status-pill]')) {
                    const selected = pill === btn;
                    pill.classList.toggle('is-active', selected);
                    pill.setAttribute('aria-selected', String(selected));
                }
                refreshPaneList(side);
            });
        });
        paneEl.querySelectorAll('[data-only-enabled]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-only-enabled');
                const enabled = side === 'left' ? !state.leftOnlyEnabled : !state.rightOnlyEnabled;
                if (side === 'left') state.leftOnlyEnabled = enabled;
                else state.rightOnlyEnabled = enabled;
                refreshPaneList(side);
            });
        });
        paneEl.querySelectorAll('[data-capsule-undo]').forEach((undoBtn) => {
            undoBtn.addEventListener('click', () => { void performUndo(undoBtn.getAttribute('data-capsule-undo') || 'left'); });
        });
        paneEl.querySelectorAll('[data-toggle-all-groups]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-toggle-all-groups');
                const gcfg = side === 'left' ? state.leftGroupConfig : state.rightGroupConfig;
                const collapsed = side === 'left' ? state.leftCollapsedGroups : state.rightCollapsedGroups;
                if (!gcfg?.groups?.length) return;
                const allOff = gcfg.groups.every((g) => collapsed.has(g.id));
                if (allOff) collapsed.clear();
                else {
                    for (const g of gcfg.groups) collapsed.add(g.id);
                    collapsed.add('__ungrouped__');
                }
                btn.textContent = gcfg.groups.every((g) => collapsed.has(g.id)) ? '全部展开' : '全部折叠';
                refreshPaneList(side);
            });
        });
        paneEl.querySelectorAll('[data-pane-list]').forEach((listEl) => {
            const side = listEl.getAttribute('data-pane-list');
            listEl.addEventListener('scroll', () => {
                const mem = side === 'left' ? state.leftScrollMem : state.rightScrollMem;
                mem.set(getPaneScrollKey(side), listEl.scrollTop || 0);
            }, { passive: true });
        });
        bindPaneListRowEvents(paneEl);
        bindPaneSelectionBarEvents(paneEl);
    }

    function bindFavPickerEvents(pickerEl) {
        if (!pickerEl) return;
        unregisterFavPopover();
        unregisterFavPicker = registerOpenPopover({
            id: 'stitch-fav-picker',
            contains: (target) => pickerEl.contains(target),
            close: () => {
                if (!state.favPicker || !modal.isConnected) return;
                closeFavPickerDom();
            },
        });
        pickerEl.querySelector('[data-fav-picker-done]')?.addEventListener('click', closeFavPickerDom);
        pickerEl.querySelector('[data-fav-picker-open-library]')?.addEventListener('click', () => {
            closeFavPickerDom();
            void openLazyPanel(() => import('./panel-favorite-library.js'), 'openFavoriteLibraryModal', { stack: true });
        });
        pickerEl.querySelector('[data-fav-picker-remove]')?.addEventListener('click', () => {
            if (!state.favPicker) return;
            const settings = getSettings();
            const res = removeFavoriteEntryById(settings, state.favPicker.favId);
            if (!res.ok) {
                showToast('error', res.error || '移出收藏库失败');
                return;
            }
            saveSettings();
            window.dispatchEvent(new Event('wbo:favorites-changed'));
            void syncFavoriteStoreWithSettings(settings, { persistIndexOnSuccess: false });
            closeFavPickerDom();
        });
        pickerEl.querySelectorAll('[data-fav-picker-group]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (!state.favPicker) return;
                const nextGid = btn.getAttribute('data-fav-picker-group') || '';
                const settings = getSettings();
                const targetIds = Array.isArray(state.favPicker.favIds) && state.favPicker.favIds.length > 0
                    ? state.favPicker.favIds
                    : [state.favPicker.favId];
                let moved = 0;
                for (const fid of targetIds) {
                    if (moveFavoriteEntryToGroup(settings, fid, nextGid).ok) moved += 1;
                }
                if (moved === 0) return;
                const pickerSide = state.favPicker.side;
                const shouldClear = Boolean(state.favPicker.clearSelectionOnCommit);
                const shouldClose = Boolean(state.favPicker.closeOnCommit);
                state.favPicker.groupId = nextGid;
                if (shouldClear && (pickerSide === 'left' || pickerSide === 'right')) {
                    (pickerSide === 'left' ? state.leftSelected : state.rightSelected).clear();
                }
                saveSettings();
                if (shouldClose) state.favPicker = null;
                window.dispatchEvent(new Event('wbo:favorites-changed'));
                if (shouldClose) closeFavPickerDom();
                else syncFavPickerSelection(pickerEl, nextGid);
                if (shouldClear) updatePaneSelectionSlot(pickerSide);
            });
        });
        const newGroupInput = pickerEl.querySelector('[data-fav-picker-new-input]');
        if (newGroupInput) {
            let favComposing = false;
            const filterFavGroups = () => {
                const needle = String(newGroupInput.value ?? '').trim().toLowerCase();
                pickerEl.querySelectorAll('[data-fav-picker-group]').forEach((btn) => {
                    btn.hidden = Boolean(needle) && !matchesSearchTerms(btn.textContent ?? '', needle);
                });
            };
            newGroupInput.addEventListener('compositionstart', () => { favComposing = true; });
            newGroupInput.addEventListener('compositionend', () => { favComposing = false; filterFavGroups(); });
            newGroupInput.addEventListener('input', (ev) => {
                if (favComposing || ev?.isComposing) return;
                filterFavGroups();
            });
        }
        pickerEl.querySelector('[data-fav-picker-new-submit]')?.addEventListener('click', () => {
            if (!state.favPicker) return;
            const name = String(newGroupInput?.value ?? '').trim();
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
            const targetIds = Array.isArray(state.favPicker.favIds) && state.favPicker.favIds.length > 0
                ? state.favPicker.favIds
                : [state.favPicker.favId];
            for (const fid of targetIds) moveFavoriteEntryToGroup(settings, fid, created.group.id);
            const pickerSide = state.favPicker.side;
            const shouldClear = Boolean(state.favPicker.clearSelectionOnCommit);
            const shouldClose = Boolean(state.favPicker.closeOnCommit);
            state.favPicker.groupId = created.group.id;
            if (shouldClear && (pickerSide === 'left' || pickerSide === 'right')) {
                (pickerSide === 'left' ? state.leftSelected : state.rightSelected).clear();
            }
            saveSettings();
            if (shouldClose) state.favPicker = null;
            window.dispatchEvent(new Event('wbo:favorites-changed'));
            if (shouldClose) {
                closeFavPickerDom();
            } else {
                if (shouldClear) updatePaneSelectionSlot(pickerSide);
                // P0-4: creating a group must not rebuild the window when the picker stays open.
                mountFavPickerLocal();
            }
        });
    }

    function bindAllEvents() {
        root.querySelectorAll('[data-stitch-pane]').forEach(bindPaneEvents);

        // Close button
        root.querySelector('[data-stitch-close]')?.addEventListener('click', closeModal);
        const bindPresetPickerOpts = (container) => {
            container.querySelectorAll('[data-preset-picker-opt]').forEach((opt) => {
                opt.addEventListener('click', () => {
                    const side = opt.getAttribute('data-preset-picker-opt');
                    const name = opt.getAttribute('data-preset-name') || '';
                    state.presetPickerSide = null;
                    state.presetPickerQuery = '';
                if (name) void loadSide(side, name, { explicitKind: 'preset' });
                else refreshOpenPortalMenus();
                });
            });
        };
        bindPresetPickerOpts(root);
        root.querySelectorAll('[data-preset-picker-search]').forEach((inp) => {
            let pickerComposing = false;
            const applyPresetFilter = () => {
                const side = inp.getAttribute('data-preset-picker-search');
                state.presetPickerQuery = inp.value;
                const listEl = root.querySelector(`[data-preset-picker-list="${side}"]`);
                if (!listEl) return;
                const needle = String(inp.value ?? '').trim().toLowerCase();
                const filtered = needle
                    ? state.presetNames.filter((n) => matchesSearchTerms(`${n} ${presetLabel(n)}`, needle))
                    : state.presetNames;
                const curTarget = side === 'left' ? state.leftTarget : state.rightTarget;
                const curKind = side === 'left' ? state.leftKind : state.rightKind;
                const selectedVal = curKind === 'preset' ? curTarget : '';
                listEl.innerHTML = filtered.length === 0
                    ? '<div class="wbo-stitch-preset-empty">未找到匹配预设</div>'
                    : filtered.map((n) => `<button type="button" class="wbo-stitch-preset-opt${n === selectedVal ? ' is-selected' : ''}" data-preset-picker-opt="${side}" data-preset-name="${esc(n)}" title="${esc(n)}">${middleNameHtml(presetLabel(n), esc)}</button>`).join('');
                bindPresetPickerOpts(listEl);
            };
            inp.addEventListener('compositionstart', () => { pickerComposing = true; });
            inp.addEventListener('compositionend', () => { pickerComposing = false; applyPresetFilter(); });
            inp.addEventListener('input', (ev) => {
                if (pickerComposing || ev?.isComposing) return;
                applyPresetFilter();
            });
        });

        root.querySelector('[data-stitch-ai-open]')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            clearOpenMenuStates();
            cleanupBodyPortals();
            syncChromeToolsButton();
            void openStitchAiModalForTab('write');
        });
        root.querySelector('[data-stitch-proj-notice-close]')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.projectNotice = '';
            root.querySelector('[data-stitch-proj-notice]')?.remove();
        });
        root.querySelector('[data-stitch-tools-toggle]')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const willOpen = !state.chromeToolsMenu;
            clearOpenMenuStates('chromeToolsMenu');
            state.chromeToolsMenu = willOpen;
            refreshOpenPortalMenus();
        });

        // Single top-bar multi-select switch (R27): both panes enter/exit together
        root.querySelector('[data-toggle-multi-all]')?.addEventListener('click', () => {
            clearOpenMenuStates();
            cleanupBodyPortals();
            setBothMultiSelect(!(state.leftMultiSelect && state.rightMultiSelect));
        });

        // Restore to initial session snapshot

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
                cleanupBodyPortals();
                toggleCreateEntrySide(side);
            });
        });
        root.querySelectorAll('[data-new-target]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.createMenuSide = null;
                handleCreateTarget(btn.getAttribute('data-new-target'));
            });
        });

        root.querySelector('[data-fav-undo]')?.addEventListener('click', handleUndoUnfavorite);

        // Favorite instant group picker popover
        bindFavPickerEvents(root.querySelector('[data-stitch-fav-picker]'));

        // Mobile split divider
        const splitHandle = root.querySelector('[data-split-handle]');
        if (splitHandle) {
            splitHandle.addEventListener('pointerdown', (ev) => {
                if (ev.button !== 0 && ev.pointerType === 'mouse') return;
                startSplitDividerDrag(ev, splitHandle);
            });
        }

    }

    const REGEX_QUANTIFIER_SRC = String.raw`(?:\{\s*\d+(?:\s*,\s*\d*)?\s*\}|[+*?])`;
    const REGEX_UNBOUNDED_QUANTIFIER_SRC = String.raw`(?:[*+]|\{\s*\d+\s*,\s*\d*\s*\})`;
    const NESTED_QUANTIFIER_RE = new RegExp(String.raw`\((?:[^()\\]|\\.)*${REGEX_QUANTIFIER_SRC}(?:[^()\\]|\\.)*\)\s*${REGEX_QUANTIFIER_SRC}`);
    const ALTERNATION_GROUP_QUANTIFIER_RE = new RegExp(String.raw`\([^()]*\|[^()]*\)\s*${REGEX_QUANTIFIER_SRC}`);
    const NESTED_GROUP_QUANTIFIER_RE = new RegExp(String.raw`\((?:[^()\\]|\\.)*\([^()]*${REGEX_QUANTIFIER_SRC}[^()]*\)(?:[^()\\]|\\.)*\)\s*${REGEX_QUANTIFIER_SRC}`);
    const QUANTIFIED_ATOM_SRC = String.raw`(?:\.[*+]|\[[^\]\r\n]*\]\s*${REGEX_UNBOUNDED_QUANTIFIER_SRC}|\\.\s*${REGEX_UNBOUNDED_QUANTIFIER_SRC}|[A-Za-z0-9]\s*${REGEX_UNBOUNDED_QUANTIFIER_SRC}|\([^()\r\n]*\)\s*${REGEX_UNBOUNDED_QUANTIFIER_SRC})`;
    const REPEATED_UNBOUNDED_QUANTIFIER_RE = new RegExp(`${QUANTIFIED_ATOM_SRC}(?:\\s*${QUANTIFIED_ATOM_SRC})+`);
    const BACKREFERENCE_RE = /\\[1-9]/;
    const UNBOUNDED_WILDCARD_RE = /\.(?:[*+]|\{\s*\d+\s*,\s*\d*\s*\})/g;
    const nestedQuantifiedGroup = (source) => {
        const stack = [];
        const quantifierAt = (pos) => {
            const match = /^(?:\{\s*\d+\s*(?:,\s*\d*\s*)?\}|[*+?])/.exec(source.slice(pos));
            return match ? match[0] : '';
        };
        for (let i = 0; i < source.length; i += 1) {
            const ch = source[i];
            if (ch === '\\') { i += 1; continue; }
            if (ch === '[') {
                i += 1;
                while (i < source.length && source[i] !== ']') {
                    if (source[i] === '\\') i += 1;
                    i += 1;
                }
                continue;
            }
            if (ch === '(') {
                let next = i + 1;
                if (source[next] === '?') {
                    if (source[next + 1] === '<' && source[next + 2] !== '=' && source[next + 2] !== '!') {
                        const closeName = source.indexOf('>', next + 2);
                        if (closeName >= 0) next = closeName + 1;
                    } else {
                        next += source[next + 1] === ':' ? 2 : 1;
                        if (source[i + 1] === '?' && /[=!]/.test(source[i + 2] || '')) next = i + 3;
                        else if (source[i + 1] === '?' && source[i + 2] === '<' && /[=!]/.test(source[i + 3] || '')) next = i + 4;
                    }
                }
                stack.push(false);
                i = Math.max(i, next - 1);
                continue;
            }
            if (ch === ')') {
                const innerQuantified = stack.pop() || false;
                let next = i + 1;
                while (next < source.length && /\s/.test(source[next])) next += 1;
                const outerQuantifier = quantifierAt(next);
                if (innerQuantified && outerQuantifier) return true;
                if (stack.length) stack[stack.length - 1] = stack[stack.length - 1] || innerQuantified || Boolean(outerQuantifier);
                if (outerQuantifier) {
                    let end = next + outerQuantifier.length;
                    while (end < source.length && /\s/.test(source[end])) end += 1;
                    i = end - 1;
                }
                continue;
            }
            const q = quantifierAt(i);
            if (q) {
                if (stack.length) stack[stack.length - 1] = true;
                i += q.length - 1;
            }
        }
        return false;
    };
    const hasRiskyRegexShape = (source) => (
        NESTED_QUANTIFIER_RE.test(source)
        || ALTERNATION_GROUP_QUANTIFIER_RE.test(source)
        || NESTED_GROUP_QUANTIFIER_RE.test(source)
        || REPEATED_UNBOUNDED_QUANTIFIER_RE.test(source)
        || BACKREFERENCE_RE.test(source)
        || nestedQuantifiedGroup(source)
        || (source.match(UNBOUNDED_WILDCARD_RE) || []).length >= 2
    );

    function buildReplaceMatcher(pair, { caseSensitive = false, useRegex = false } = {}) {
        const find = String(pair?.find ?? '');
        if (!find) return { ok: true, re: null };
        const flags = caseSensitive ? 'g' : 'gi';
        if (useRegex) {
            if (find.length > 200) {
                return { ok: false, error: '正则表达式过长（最多 200 字符）' };
            }
            if (hasRiskyRegexShape(find)) {
                return { ok: false, error: '检测到高风险嵌套/连续量词或反向引用，请简化正则表达式' };
            }
            try {
                return { ok: true, re: new RegExp(find, flags) };
            } catch (err) {
                return { ok: false, error: `正则表达式有误：${err?.message || '语法错误'}` };
            }
        }
        const escaped = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return { ok: true, re: new RegExp(escaped, flags) };
    }

    function applyPairListToText(text, compiledPairs, useRegex) {
        let out = String(text ?? '');
        for (const p of compiledPairs) {
            if (!p.re) continue;
            p.re.lastIndex = 0;
            out = useRegex
                ? out.replace(p.re, p.replacement)
                : out.replace(p.re, () => p.replacement);
        }
        return out;
    }

    function replaceHitWithPairs(text, compiledPairs) {
        const src = String(text ?? '');
        for (const p of compiledPairs) {
            if (!p.re) continue;
            p.re.lastIndex = 0;
            const m = p.re.exec(src);
            if (!m) continue;
            const idx = m.index;
            const len = Math.max(1, m[0].length);
            const start = Math.max(0, idx - 30);
            const end = Math.min(src.length, idx + len + 30);
            const snippet = `${start > 0 ? '\u2026' : ''}${src.slice(start, end).replace(/\s+/g, ' ')}${end < src.length ? '\u2026' : ''}`;
            return { hit: true, snippet };
        }
        return { hit: false, snippet: '' };
    }

    function resolveReplaceTargetSides(rp) {
        const isWritable = (s) => {
            const kind = s === 'left' ? state.leftKind : state.rightKind;
            const name = s === 'left' ? state.leftTarget : state.rightTarget;
            return Boolean(name && kind !== 'favorites' && !isVirtualSide(s));
        };
        if (rp?.targetScope === 'left') return isWritable('left') ? ['left'] : [];
        if (rp?.targetScope === 'right') return isWritable('right') ? ['right'] : [];
        const sides = ['left', 'right'].filter(isWritable);
        if (sides.length === 2 && state.leftKind === state.rightKind && state.leftTarget === state.rightTarget) {
            return ['left'];
        }
        return sides;
    }

    /** 逐条预览命中；支持单栏/双栏、多组词对及正则，只渲染命中行前后文。 */
    function computeReplaceHits(rp) {
        rp.regexError = '';
        const pairs = Array.isArray(rp?.pairs) ? rp.pairs : [];
        const compiled = [];
        for (const pair of pairs) {
            if (!String(pair?.find ?? '')) continue;
            const m = buildReplaceMatcher(pair, { caseSensitive: rp.caseSensitive, useRegex: rp.useRegex });
            if (!m.ok) {
                rp.regexError = m.error;
                return [];
            }
            if (m.re) compiled.push({ re: m.re, replacement: String(pair.replacement ?? '') });
        }
        if (compiled.length === 0) return [];
        const sides = resolveReplaceTargetSides(rp);
        if (sides.length === 0) return [];
        const multiSide = sides.length > 1;
        const hits = [];
        const deadline = Date.now() + 32;
        let timedOut = false;
        for (const side of sides) {
            if (timedOut) break;
            const items = side === 'left' ? state.leftItems : state.rightItems;
            for (const entry of items || []) {
                if (Date.now() > deadline) {
                    timedOut = true;
                    break;
                }
                let snippet = '';
                if (rp.scope.content) {
                    const r = replaceHitWithPairs(entry.content, compiled);
                    if (r.hit) snippet = r.snippet;
                }
                if (!snippet && rp.scope.title) {
                    const r = replaceHitWithPairs(entry.title, compiled);
                    if (r.hit) snippet = `\u6807\u9898\uff1a${r.snippet}`;
                }
                if (!snippet && rp.scope.keys) {
                    const r = replaceHitWithPairs((entry.keys || []).join(', '), compiled);
                    if (r.hit) snippet = `\u5173\u952e\u8bcd\uff1a${r.snippet}`;
                }
                if (snippet) {
                    const uid = String(entry.uid);
                    const key = multiSide ? `${side}::${uid}` : uid;
                    hits.push({ key, side, uid, title: String(entry.title || '\u672a\u547d\u540d'), snippet });
                }
            }
        }
        if (timedOut) {
            rp.regexError = '正则匹配耗时超过 32ms（已截断，请缩小查找范围或简化正则）';
        }
        return hits;
    }

    /** 整批替换只在内存里算完，再按栏分别写入草稿（原子撤回）。 */
    async function submitReplace(rp) {
        if (state.loadingLeft || state.loadingRight) {
            showToast('info', '正在读取目标内容，请稍候');
            return;
        }
        const pairs = Array.isArray(rp?.pairs) ? rp.pairs.filter((p) => String(p?.find ?? '')) : [];
        if (pairs.length === 0) {
            showToast('warning', '\u8bf7\u5148\u8f93\u5165\u8981\u67e5\u627e\u7684\u5185\u5bb9');
            return;
        }
        const hits = computeReplaceHits(rp).filter((h) => rp.selected.has(h.key));
        if (rp.regexError) {
            showToast('warning', rp.regexError);
            return;
        }
        if (hits.length === 0) {
            showToast('info', '\u6ca1\u6709\u52fe\u9009\u4efb\u4f55\u8981\u66ff\u6362\u7684\u6761\u76ee');
            return;
        }
        const compiled = [];
        for (const p of pairs) {
            const m = buildReplaceMatcher(p, { caseSensitive: rp.caseSensitive, useRegex: rp.useRegex });
            if (m.ok && m.re) compiled.push({ re: m.re, replacement: String(p.replacement ?? '') });
        }

        const hitsBySide = new Map();
        for (const h of hits) {
            if (!hitsBySide.has(h.side)) hitsBySide.set(h.side, []);
            hitsBySide.get(h.side).push(h);
        }

        await runBusy(async () => {
            let totalChanged = 0;
            for (const [side, sideHits] of hitsBySide.entries()) {
                if (guardVirtualWrite(side, '执行批量替换')) continue;
                const kind = currentBookKind(side);
                const name = currentBookName(side);
                if (!kind || !name) continue;
                const items = side === 'left' ? state.leftItems : state.rightItems;
                const byUid = new Map(items.map((e) => [String(e.uid), e]));
                const patches = sideHits.map((h) => {
                    const entry = byUid.get(h.uid) || {};
                    const patch = { uid: h.uid };
                    if (rp.scope.content) patch.content = applyPairListToText(entry.content, compiled, rp.useRegex);
                    if (rp.scope.title) patch.title = applyPairListToText(entry.title, compiled, rp.useRegex);
                    if (rp.scope.keys) patch.keys = (entry.keys || []).map((k) => applyPairListToText(k, compiled, rp.useRegex));
                    return patch;
                });
                const res = await applyTargetDraftMutation(kind, name, ({ changedCount }) => `批量替换 ${changedCount} 条`, (payload) => (
                    applyDraftBatchReplace(kind, payload, patches)
                ));
                if (!res.ok) {
                    showToast('error', res.error || '批量替换失败');
                    return;
                }
                totalChanged += res.changedCount || 0;
            }
            state.replacePicker = null;
            showToast(totalChanged > 0 ? 'success' : 'info', totalChanged > 0 ? '已在草稿中替换 ' + totalChanged + ' 条' : '没有实际变化');
            render({ preserveScroll: true });
        });
    }

    /**
     * Place a body-mounted popover next to its anchor inside the *visual* viewport.
     *
     * WHY this exists (main-panel `positionBookMoreMenu` lessons, R29 / v2.35.323 / v2.35.390):
     *  - `innerWidth/Height` ignore the iOS keyboard, pinch-zoom and browser chrome; a menu clamped
     *    with them lands under the keyboard ("跑到屏幕外").
     *  - One-shot math silently leaves the menu behind when the visual viewport pans or the phone rotates.
     *  - A fixed `vh - 168` reserve assumes the menu is always 3×44px, so longer menus overflow the screen.
     * This keeps the menu inside the visible box, flips it above when the space below is short,
     * caps its height (scrolls inside), and re-runs on every visualViewport/window change.
     * @returns {() => void} detach
     */
    function positionAnchoredPortal(anchor, menu, { gap = 4, align = 'end', minWidth = 0 } = {}) {
        const vv = globalThis.visualViewport;
        let raf = 0;
        const position = () => {
            if (!anchor?.isConnected || !menu.isConnected) return;
            const a = anchor.getBoundingClientRect();
            const offsetLeft = vv?.offsetLeft ?? 0;
            const offsetTop = vv?.offsetTop ?? 0;
            const vw = vv?.width || globalThis.innerWidth || document.documentElement?.clientWidth || 1024;
            const vh = vv?.height || globalThis.innerHeight || document.documentElement?.clientHeight || 768;
            const minLeft = offsetLeft + 8;
            const maxRight = offsetLeft + vw - 8;
            const minTop = offsetTop + 8;
            const maxBottom = offsetTop + vh - 8;

            menu.style.maxWidth = `${Math.max(120, Math.round(maxRight - minLeft))}px`;
            const menuW = Math.max(minWidth, Math.min(menu.offsetWidth || minWidth || 132, maxRight - minLeft));
            const rawLeft = align === 'end' ? a.right - menuW : a.left;
            const left = Math.max(minLeft, Math.min(rawLeft, maxRight - menuW));
            menu.style.left = `${Math.round(left)}px`;

            const belowEdge = Math.min(Math.max(a.bottom + gap, minTop), maxBottom);
            const aboveEdge = Math.max(Math.min(a.top - gap, maxBottom), minTop);
            const below = Math.max(0, maxBottom - belowEdge);
            const above = Math.max(0, aboveEdge - minTop);
            const wantedH = menu.scrollHeight + 8;
            const openAbove = wantedH > below && above > below;
            const cap = Math.max(72, Math.round(openAbove ? above : below));
            menu.style.setProperty('max-height', `${cap}px`, 'important');
            menu.style.overflowY = 'auto';
            const h = menu.getBoundingClientRect().height;
            const wantedTop = openAbove ? aboveEdge - h : belowEdge;
            const top = Math.max(minTop, Math.min(wantedTop, maxBottom - h));
            menu.style.top = `${Math.round(top)}px`;
        };

        const schedule = () => {
            if (raf) return;
            raf = globalThis.requestAnimationFrame(() => {
                raf = 0;
                position();
            });
        };
        position();
        vv?.addEventListener('resize', schedule, { passive: true });
        vv?.addEventListener('scroll', schedule, { passive: true });
        globalThis.addEventListener('resize', schedule, { passive: true });
        // Scroll events do not bubble, but a capture listener still sees the pane list scroll.
        globalThis.addEventListener('scroll', schedule, { capture: true, passive: true });
        return () => {
            if (raf) globalThis.cancelAnimationFrame?.(raf);
            raf = 0;
            vv?.removeEventListener('resize', schedule);
            vv?.removeEventListener('scroll', schedule);
            globalThis.removeEventListener('resize', schedule);
            globalThis.removeEventListener('scroll', schedule, true);
        };
    }

    function mountActiveBodyPortals() {
        cleanupBodyPortals();
        const vw = globalThis.innerWidth || document.documentElement?.clientWidth || 1024;
        const vh = globalThis.innerHeight || document.documentElement?.clientHeight || 768;

        const applyPortalThemeAndFont = (portalEl) => {
            applyThemeClass(portalEl);
            applyPanelFontToElement(portalEl, modal);
        };

        const attachDismiss = (portalId, portalEl, anchorEl, onDismiss, dispose = null) => {
            bindDrawerSafeBubbleGuard(portalEl);
            const unregister = registerOpenPopover({
                id: portalId,
                contains: (target) => portalEl.contains(target) || Boolean(anchorEl && anchorEl.contains(target)),
                close: onDismiss,
            });
            activePortalCleanups.add({
                unregister,
                dispose,
                remove: () => portalEl.remove(),
            });
        };

        // 0.4 顶栏聚合工具菜单浮层（批量替换 / 体检 / 项目 + 遇重策略）
        if (state.chromeToolsMenu) {
            const toolsAnchor = root.querySelector('[data-stitch-tools-toggle]');
            if (!toolsAnchor) {
                state.chromeToolsMenu = false;
            } else {
                const toolsMeta = getChromeToolsMeta();
                const curPolicy = getEffectiveDuplicatePolicy();
                const curOpt = DUP_POLICY_OPTIONS.find((o) => o.id === curPolicy) || DUP_POLICY_OPTIONS[0];
                const menu = document.createElement('div');
                menu.className = 'wbo-stitch-tools-menu wbo-stitch-portal-popover wbo-theme-scope';
                menu.setAttribute('data-stitch-tools-menu', '');
                menu.setAttribute('role', 'menu');
                applyPortalThemeAndFont(menu);
                menu.innerHTML = `
                    <div class="wbo-stitch-tools-list">
                        <button type="button" class="wbo-stitch-tools-item${state.replacePicker ? ' is-active' : ''}" data-replace-toggle="all" role="menuitem" title="在单栏或双栏中批量查找替换（支持多组与正则）">
                            <span class="wbo-stitch-tools-item-main"><span class="wbo-stitch-tools-item-icon" aria-hidden="true">${wboIcon('search', 14)}</span><span class="wbo-stitch-tools-item-label">批量替换</span></span>
                            <span class="wbo-stitch-tools-item-right">${wboIcon('chevron-right', 12)}</span>
                        </button>
                        <button type="button" class="wbo-stitch-tools-item" data-stitch-audit-open role="menuitem" title="本地检查变量引用、闭合标签与结构问题">
                            <span class="wbo-stitch-tools-item-main"><span class="wbo-stitch-tools-item-icon" aria-hidden="true">${wboIcon('alert-triangle', 14)}</span><span class="wbo-stitch-tools-item-label">体检</span></span>
                            <span class="wbo-stitch-tools-item-right">${toolsMeta.auditCount > 0 ? `<span class="wbo-stitch-tools-badge is-warn" data-tools-audit-badge><span class="wbo-stitch-chrome-dot is-audit" aria-hidden="true"></span>异常 ${toolsMeta.auditCount}</span>` : ''}${wboIcon('chevron-right', 12)}</span>
                        </button>
                        <button type="button" class="wbo-stitch-tools-item${toolsMeta.hasProject ? ' has-project' : ''}" data-stitch-projects-open role="menuitem" aria-haspopup="dialog" title="${toolsMeta.hasProject ? esc(`缝合项目：${toolsMeta.projName}${toolsMeta.isDirty ? '（有未更新改动）' : ''}`) : '保存、载入或删除永久缝合项目（跨刷新与重启保留）'}">
                            <span class="wbo-stitch-tools-item-main"><span class="wbo-stitch-tools-item-icon" aria-hidden="true">${wboIcon('columns-2', 14)}</span><span class="wbo-stitch-tools-item-label">项目</span></span>
                            <span class="wbo-stitch-tools-item-right"><span class="wbo-stitch-tools-meta" data-tools-proj-meta>${toolsMeta.hasProject ? `<span class="wbo-stitch-tools-proj-name">${esc(toolsMeta.projName)}</span>${toolsMeta.isDirty ? '<span class="wbo-stitch-chrome-dot is-proj-dirty" aria-hidden="true"></span>' : ''}` : ''}</span>${wboIcon('chevron-right', 12)}</span>
                        </button>
                    </div>
                    <div class="wbo-stitch-menu-sep"></div>
                    <div class="wbo-stitch-tools-policy">
                        <div class="wbo-stitch-tools-policy-head">
                            <span class="wbo-stitch-tools-policy-title">遇重时</span>
                        </div>
                        <div class="wbo-stitch-tools-policy-desc" data-dup-policy-desc>${esc(curOpt.desc)}</div>
                        <div class="wbo-stitch-kind-seg wbo-stitch-tools-policy-seg wbo-seg-track" role="radiogroup" aria-label="遇到重复条目时">
                            ${DUP_POLICY_OPTIONS.map((o) => `
                                <button type="button" class="wbo-stitch-seg-btn${o.id === curPolicy ? ' is-active' : ''}" data-dup-choice="${o.id}" role="menuitemradio" aria-checked="${o.id === curPolicy ? 'true' : 'false'}" title="${esc(o.desc)}">${esc(o.short)}</button>
                            `).join('')}
                        </div>
                    </div>
                `;
                document.body.appendChild(menu);
                syncSegmentedTracks(menu);
                const stopToolsPosition = positionAnchoredPortal(toolsAnchor, menu, { gap: 6, align: 'end', minWidth: 236 });
                const closeToolsMenu = () => {
                    state.chromeToolsMenu = false;
                    menu.remove();
                    cleanupBodyPortals();
                    syncChromeToolsButton();
                };
                menu.querySelector('[data-replace-toggle]')?.addEventListener('click', (ev2) => {
                    ev2.stopPropagation();
                    state.chromeToolsMenu = false;
                    toggleReplacePicker();
                });
                menu.querySelector('[data-stitch-audit-open]')?.addEventListener('click', (ev2) => {
                    ev2.stopPropagation();
                    closeToolsMenu();
                    void openStitchAiModalForTab('audit');
                });
                menu.querySelector('[data-stitch-projects-open]')?.addEventListener('click', (ev2) => {
                    ev2.stopPropagation();
                    closeToolsMenu();
                    openStitchProjectsDialog();
                });
                menu.querySelectorAll('[data-dup-choice]').forEach((optBtn) => {
                    optBtn.addEventListener('click', (ev2) => {
                        ev2.stopPropagation();
                        const picked = optBtn.getAttribute('data-dup-choice');
                        if (!picked) return;
                        if (!['ask', 'copy', 'overwrite', 'skip'].includes(picked)) return;
                        session.duplicateChoice = picked;
                        const settings = getSettings();
                        settings.stitchDuplicatePolicy = picked;
                        saveSettings();
                        const opt = DUP_POLICY_OPTIONS.find((o) => o.id === picked);
                        menu.querySelectorAll('[data-dup-choice]').forEach((b) => {
                            const active = b.getAttribute('data-dup-choice') === picked;
                            b.classList.toggle('is-active', active);
                            b.setAttribute('aria-checked', active ? 'true' : 'false');
                        });
                        const descEl = menu.querySelector('[data-dup-policy-desc]');
                        if (descEl && opt) descEl.textContent = opt.desc;
                        syncChromeToolsButton();
                    });
                });
                attachDismiss('stitch-tools-menu', menu, toolsAnchor, closeToolsMenu, stopToolsPosition);
            }
        }

        // 0.4b Phone compact-header favorites group selector dropdown (matches worldbook/preset trigger UX)
        if (state.compactFavMenuSide) {
            const favSide = state.compactFavMenuSide;
            const favKind = favSide === 'left' ? state.leftKind : state.rightKind;
            const favBrowse = favSide === 'left' ? state.leftBrowseKind : state.rightBrowseKind;
            const favAnchor = root.querySelector(`[data-compact-fav-trigger="${favSide}"]`);
            if (!favAnchor || favBrowse !== 'favorites' || favAnchor.getClientRects().length === 0) {
                state.compactFavMenuSide = null;
            } else {
                const curTarget = favKind === 'favorites'
                    ? ((favSide === 'left' ? state.leftTarget : state.rightTarget) || FAVORITE_GROUP_ALL)
                    : FAVORITE_GROUP_ALL;
                const settings = getSettings();
                const favGroups = Array.isArray(settings.favoriteEntryGroups) ? settings.favoriteEntryGroups : [];
                const allFavs = Array.isArray(settings.favoriteEntries) ? settings.favoriteEntries : [];
                const countByGid = (gid) => allFavs.filter((f) => String(f.groupId || '') === String(gid || '')).length;
                const renderOpt = (gid, label, cnt) => {
                    const active = curTarget === gid;
                    return `<button type="button" class="wbo-stitch-compact-fav-opt${active ? ' is-selected' : ''}" data-compact-fav-opt="${favSide}" data-fav-group-id="${esc(gid)}" role="option" aria-selected="${active ? 'true' : 'false'}"><span class="wbo-stitch-compact-fav-opt-name">${esc(label)}</span><span class="wbo-stitch-compact-fav-opt-cnt">${cnt}</span></button>`;
                };
                const pop = document.createElement('div');
                pop.className = 'wbo-stitch-compact-fav-popover wbo-stitch-portal-popover wbo-theme-scope';
                pop.setAttribute('data-compact-fav-popover', favSide);
                pop.setAttribute('role', 'listbox');
                applyPortalThemeAndFont(pop);
                pop.innerHTML = [
                    renderOpt(FAVORITE_GROUP_ALL, '全部收藏', allFavs.length),
                    ...favGroups.map((g) => renderOpt(g.id, g.name, countByGid(g.id))),
                    renderOpt(FAVORITE_GROUP_UNGROUPED, '未分组', countByGid('')),
                ].join('');
                document.body.appendChild(pop);
                const anchorW = Math.round(favAnchor.getBoundingClientRect().width || 0);
                const stopCompactFavPos = positionAnchoredPortal(favAnchor, pop, {
                    gap: 4,
                    align: 'start',
                    minWidth: Math.max(180, anchorW),
                });
                const closeCompactFavMenu = () => {
                    if (state.compactFavMenuSide !== favSide) return;
                    state.compactFavMenuSide = null;
                    cleanupBodyPortals();
                    const trig = root.querySelector(`[data-compact-fav-trigger="${favSide}"]`);
                    if (trig) {
                        trig.classList.remove('is-open');
                        trig.setAttribute('aria-expanded', 'false');
                    }
                };
                pop.querySelectorAll('[data-compact-fav-opt]').forEach((optBtn) => {
                    optBtn.addEventListener('click', (ev2) => {
                        ev2.stopPropagation();
                        const gid = optBtn.getAttribute('data-fav-group-id') || FAVORITE_GROUP_ALL;
                        if (gid === curTarget) {
                            closeCompactFavMenu();
                            return;
                        }
                        state.compactFavMenuSide = null;
                        void loadSide(favSide, gid, { explicitKind: 'favorites' });
                    });
                });
                attachDismiss('stitch-compact-fav', pop, favAnchor, closeCompactFavMenu, stopCompactFavPos);
            }
        }

        // 0.5 Per-row ··· menu on phones ([对比差异] / 收藏 / 复制 / 删除), body-mounted so the list can't clip it
        if (state.rowActionMenu) {
            const { side: menuSide, uid: menuUid } = state.rowActionMenu;
            const uidKey = String(menuUid);
            const anchor = root.querySelector(`[data-row-menu-toggle="${cssAttrEscape(menuSide)}"][data-uid="${cssAttrEscape(uidKey)}"]`);
            const paneKind = menuSide === 'left' ? state.leftKind : state.rightKind;
            if (!anchor || paneKind === 'favorites') {
                state.rowActionMenu = null;
            } else {
                const paneTarget = String(menuSide === 'left' ? state.leftTarget : state.rightTarget).trim();
                const normKind = paneKind === 'preset' ? 'preset' : 'worldbook';
                const paneItems = menuSide === 'left' ? state.leftItems : state.rightItems;
                const menuEntry = paneItems.find((e) => String(e.uid) === uidKey) || null;
                const bothComparableBooks = Boolean(
                    state.leftTarget && state.rightTarget
                    && state.leftKind !== 'favorites'
                    && state.rightKind !== 'favorites',
                );
                const canCompareDiff = Boolean(
                    bothComparableBooks
                    && menuEntry
                    && (menuEntry.stitchStatus === 'same' || menuEntry.stitchStatus === 'modified')
                    && menuEntry.counterpartUid != null,
                );
                const settings = getSettings();
                const starProbe = root.querySelector(`[data-entry-star="${cssAttrEscape(menuSide)}"][data-uid="${cssAttrEscape(uidKey)}"]`);
                const starred = starProbe
                    ? starProbe.getAttribute('aria-pressed') === 'true'
                    : (Array.isArray(settings.favoriteEntries) && settings.favoriteEntries.some((f) => (
                        (f?.sourceKind === 'preset' ? 'preset' : 'worldbook') === normKind
                        && String(f?.sourceName ?? '').trim() === paneTarget
                        && String(f?.sourceUid ?? '').trim() === uidKey.trim()
                    )));
                const oppositeSide = menuSide === 'left' ? 'right' : 'left';
                const oppositeKind = oppositeSide === 'left' ? state.leftKind : state.rightKind;
                const oppositeName = String(oppositeSide === 'left' ? state.leftTarget : state.rightTarget || '').trim();
                const canCopyToOther = Boolean(
                    menuEntry
                    && oppositeName
                    && oppositeKind !== 'favorites'
                    && !isVirtualSide(oppositeSide)
                    && !isVirtualSide(menuSide),
                );
                const isMobileMenu = (globalThis.innerWidth || document.documentElement?.clientWidth || 1024) <= 767;
                const copyOtherLabel = menuSide === 'left'
                    ? (isMobileMenu ? '复制到下栏' : '复制到右栏')
                    : (isMobileMenu ? '复制到上栏' : '复制到左栏');
                const menu = document.createElement('div');
                menu.className = 'wbo-stitch-row-menu wbo-stitch-portal-popover wbo-theme-scope';
                menu.setAttribute('data-row-action-menu', menuSide);
                applyPortalThemeAndFont(menu);
                menu.innerHTML = `
                    ${canCopyToOther ? `<button type="button" class="wbo-stitch-menu-item" data-row-menu-send="${esc(menuSide)}" data-uid="${esc(uidKey)}">${copyOtherLabel}</button>` : ''}
                    ${canCompareDiff ? `<button type="button" class="wbo-stitch-menu-item" data-row-menu-diff="${esc(menuSide)}" data-uid="${esc(uidKey)}">对比差异</button>` : ''}
                    <button type="button" class="wbo-stitch-menu-item" data-row-menu-star="${esc(menuSide)}" data-uid="${esc(uidKey)}">${starred ? '取消收藏' : '收藏此条目'}</button>
                    <button type="button" class="wbo-stitch-menu-item" data-row-menu-copy="${esc(menuSide)}" data-uid="${esc(uidKey)}">复制条目</button>
                    <button type="button" class="wbo-stitch-menu-item is-danger-item" data-row-menu-delete="${esc(menuSide)}" data-uid="${esc(uidKey)}">删除条目</button>
                `;
                document.body.appendChild(menu);
                const stopRowMenuPosition = positionAnchoredPortal(anchor, menu, { gap: 4, align: 'end', minWidth: 132 });
                const closeRowMenu = () => {
                    if (!state.rowActionMenu) return;
                    state.rowActionMenu = null;
                    cleanupBodyPortals();
                };
                menu.querySelectorAll('[data-row-menu-send]').forEach((b) => b.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const vSide = b.getAttribute('data-row-menu-send');
                    const vUid = b.getAttribute('data-uid');
                    closeRowMenu();
                    const dir = vSide === 'left' ? 'left-to-right' : 'right-to-left';
                    void performStitch(dir, [vUid]);
                }));
                menu.querySelectorAll('[data-row-menu-diff]').forEach((b) => b.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const vSide = b.getAttribute('data-row-menu-diff');
                    const vUid = b.getAttribute('data-uid');
                    closeRowMenu();
                    openEntryInFullDiff(vSide, vUid);
                }));
                menu.querySelectorAll('[data-row-menu-star]').forEach((b) => b.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const vSide = b.getAttribute('data-row-menu-star');
                    const vUid = b.getAttribute('data-uid');
                    closeRowMenu();
                    handleToggleEntryStar(vSide, vUid, anchor);
                }));
                menu.querySelectorAll('[data-row-menu-copy]').forEach((b) => b.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const vSide = b.getAttribute('data-row-menu-copy');
                    const vUid = b.getAttribute('data-uid');
                    closeRowMenu();
                    void duplicateEntryInPane(vSide, vUid);
                }));
                menu.querySelectorAll('[data-row-menu-delete]').forEach((b) => b.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const vSide = b.getAttribute('data-row-menu-delete');
                    const vUid = b.getAttribute('data-uid');
                    closeRowMenu();
                    void handleDeleteEntries(vSide, [vUid]);
                }));
                attachDismiss('stitch-row-menu', menu, anchor, closeRowMenu, stopRowMenuPosition);
            }
        }

        // 0.6 Phone-only compact pane toolbox: 搜索 / 新建 / 类型 / 状态筛选 / 只看已开 + 折叠 + 语法
        if (state.paneToolbox) {
            const tbSide = state.paneToolbox;
            const tbAnchor = root.querySelector(`[data-pane-toolbox-toggle="${tbSide}"]`);
            if (!tbAnchor || tbAnchor.getClientRects().length === 0) {
                state.paneToolbox = null;
            } else {
                const isLeft = tbSide === 'left';
                const browseKind = isLeft ? state.leftBrowseKind : state.rightBrowseKind;
                const loadedKind = isLeft ? state.leftKind : state.rightKind;
                const curQuery = isLeft ? state.leftQuery : state.rightQuery;
                const curFilter = isLeft ? state.leftStatusFilter : state.rightStatusFilter;
                const onlyEn = isLeft ? state.leftOnlyEnabled : state.rightOnlyEnabled;
                const summary = state.summary || {};
                const onlyCnt = isLeft ? (summary.onlyLeft || 0) : (summary.onlyRight || 0);
                const gcfg = isLeft ? state.leftGroupConfig : state.rightGroupConfig;
                const collapsedSet = isLeft ? state.leftCollapsedGroups : state.rightCollapsedGroups;
                const groupIds = gcfg?.groups?.length ? [...gcfg.groups.map((g) => g.id), '__ungrouped__'] : [];
                const allCollapsed = groupIds.length > 0 && gcfg.groups.every((g) => collapsedSet.has(g.id));
                const warnings = collectPaneSyntaxWarnings(tbSide);
                const warnRecord = warnings.enabled[0] || warnings.disabled[0] || null;
                const undoRecords = sideUndoRecords(tbSide);
                const targetName = isLeft ? state.leftTarget : state.rightTarget;
                const dKey = stitchDraftKey(loadedKind, targetName);
                const isDirty = Boolean((loadedKind === 'worldbook' || loadedKind === 'preset') && targetName && session.drafts.get(dKey)?.dirty);

                const favAll = FAVORITE_GROUP_ALL;
                const favUngrouped = FAVORITE_GROUP_UNGROUPED;
                const settings = getSettings();
                const favGroups = Array.isArray(settings.favoriteEntryGroups) ? settings.favoriteEntryGroups : [];
                const allFavs = Array.isArray(settings.favoriteEntries) ? settings.favoriteEntries : [];
                const countByFav = (gid) => allFavs.filter((f) => String(f.groupId || '') === String(gid || '')).length;
                const curFavTarget = targetName || favAll;

                const filterPill = (value, innerHtml) => `<button type="button" class="wbo-stitch-status-pill${curFilter === value ? ' is-active' : ''}" data-toolbox-filter="${value}" aria-selected="${curFilter === value ? 'true' : 'false'}">${innerHtml}</button>`;

                const menu = document.createElement('div');
                menu.className = 'wbo-stitch-pane-toolbox wbo-stitch-portal-popover wbo-theme-scope';
                menu.setAttribute('data-pane-toolbox-menu', tbSide);
                applyPortalThemeAndFont(menu);
                menu.innerHTML = `
                    <div class="wbo-stitch-toolbox-search-row">
                        <input type="search" class="wbo-input wbo-stitch-filter-input" data-toolbox-search="${tbSide}" value="${esc(curQuery)}" placeholder="搜索条目..." autocomplete="off" spellcheck="false">
                        <button type="button" class="wbo-stitch-chip-btn wbo-stitch-toolbox-create-btn" data-toolbox-create="${tbSide}">${browseKind === 'favorites' ? '+ 分组' : '+ 新建'} ${wboIcon('chevron-down', 12)}</button>
                    </div>
                    <div class="wbo-stitch-toolbox-sec">
                        <div class="wbo-stitch-kind-seg wbo-stitch-toolbox-kind-seg wbo-seg-track" role="group" aria-label="来源类型">
                            <button type="button" class="wbo-stitch-seg-btn${browseKind === 'worldbook' ? ' is-active' : ''}" data-toolbox-kind="worldbook">世界书</button>
                            <button type="button" class="wbo-stitch-seg-btn${browseKind === 'preset' ? ' is-active' : ''}" data-toolbox-kind="preset">预设</button>
                            <button type="button" class="wbo-stitch-seg-btn${browseKind === 'favorites' ? ' is-active' : ''}" data-toolbox-kind="favorites">收藏库</button>
                        </div>
                    </div>
                    <div class="wbo-stitch-toolbox-sec">
                        <div class="wbo-stitch-toolbox-filters">
                            ${browseKind === 'favorites' ? `
                                <button type="button" class="wbo-stitch-status-pill is-fav-pill${curFavTarget === favAll ? ' is-active' : ''}" data-toolbox-fav-group="${esc(favAll)}">全部收藏 ${allFavs.length}</button>
                                ${favGroups.map((g) => `<button type="button" class="wbo-stitch-status-pill is-fav-pill${curFavTarget === g.id ? ' is-active' : ''}" data-toolbox-fav-group="${esc(g.id)}">${esc(g.name)} ${countByFav(g.id)}</button>`).join('')}
                                <button type="button" class="wbo-stitch-status-pill is-fav-pill${curFavTarget === favUngrouped ? ' is-active' : ''}" data-toolbox-fav-group="${esc(favUngrouped)}">未分组 ${countByFav('')}</button>
                            ` : `
                                ${filterPill('all', '全部')}
                                ${filterPill('only', `<span class="wbo-stitch-legend-dot is-only" aria-hidden="true"></span>仅本侧 ${onlyCnt}`)}
                                ${filterPill('modified', `<span class="wbo-stitch-legend-dot is-modified" aria-hidden="true"></span>有差异 ${summary.modified || 0}`)}
                                ${filterPill('same', `相同 ${summary.same || 0}`)}
                            `}
                        </div>
                    </div>
                    ${(browseKind !== 'favorites' || undoRecords.length > 0 || isDirty) ? `
                        <div class="wbo-stitch-toolbox-foot">
                            ${browseKind !== 'favorites' ? `<button type="button" class="wbo-stitch-status-pill is-only-enabled${onlyEn ? ' is-active' : ''}" data-toolbox-only-enabled aria-pressed="${onlyEn ? 'true' : 'false'}" title="${onlyEn ? '点击取消，显示全部条目' : '仅显示当前已启用的条目'}"><span class="wbo-stitch-only-box" aria-hidden="true">${onlyEn ? wboIcon('check', 10, { strokeWidth: 2.6 }) : ''}</span><span class="wbo-stitch-only-label">只看已开</span></button>` : ''}
                            ${(browseKind !== 'favorites' && groupIds.length > 0) ? `<button type="button" class="wbo-stitch-status-pill" data-toolbox-groups>${allCollapsed ? '全部展开' : '全部折叠'}</button>` : ''}
                            ${warnRecord ? `<button type="button" class="wbo-stitch-status-pill is-warn" data-toolbox-syntax title="定位语法检查异常条目">${wboIcon('alert-triangle', 12)}<span>异常 ${warnings.total} 处</span></button>` : ''}
                            ${undoRecords.length > 0 ? `<button type="button" class="wbo-stitch-status-pill" data-toolbox-undo title="撤回最近一次修改">${wboIcon('undo-2', 11)}<span>撤回 (${undoRecords.length})</span></button>` : ''}
                            ${isDirty ? `<button type="button" class="wbo-stitch-chip-btn is-primary wbo-stitch-toolbox-save" data-toolbox-save>保存草稿</button>` : ''}
                        </div>
                    ` : ''}
                `;
                document.body.appendChild(menu);
                syncSegmentedTracks(menu);
                const stopToolboxPosition = positionAnchoredPortal(tbAnchor, menu, { gap: 6, align: 'end', minWidth: 256 });
                const closeToolbox = () => {
                    if (!state.paneToolbox) return;
                    state.paneToolbox = null;
                    refreshOpenPortalMenus();
                };
                const searchInp = menu.querySelector(`[data-toolbox-search="${tbSide}"]`);
                if (searchInp) {
                    let composing = false;
                    const syncSearchValue = () => {
                        const prevValue = String((isLeft ? state.leftQuery : state.rightQuery) ?? '');
                        if (prevValue !== searchInp.value) state.inlineEditKeys.clear();
                        if (isLeft) state.leftQuery = searchInp.value;
                        else state.rightQuery = searchInp.value;
                        const hiddenPaneInp = root.querySelector(`[data-pane-search="${tbSide}"]`);
                        if (hiddenPaneInp) hiddenPaneInp.value = searchInp.value;
                    };
                    const flushToolboxSearch = () => {
                        syncSearchValue();
                        if (paneSearchTimers[tbSide]) {
                            clearTimeout(paneSearchTimers[tbSide]);
                            paneSearchTimers[tbSide] = 0;
                        }
                        refreshPaneList(tbSide);
                    };
                    const scheduleToolboxSearch = () => {
                        syncPaneToolboxBadge(tbSide);
                        if (!searchInp.value) {
                            flushToolboxSearch();
                            return;
                        }
                        if (paneSearchTimers[tbSide]) clearTimeout(paneSearchTimers[tbSide]);
                        paneSearchTimers[tbSide] = setTimeout(() => {
                            paneSearchTimers[tbSide] = 0;
                            if (!disposed && modal.isConnected) refreshPaneList(tbSide);
                        }, 150);
                    };
                    searchInp.addEventListener('input', (ev) => {
                        if (composing || ev.isComposing) return;
                        syncSearchValue();
                        scheduleToolboxSearch();
                    });
                    searchInp.addEventListener('compositionstart', () => {
                        composing = true;
                        if (paneSearchTimers[tbSide]) {
                            clearTimeout(paneSearchTimers[tbSide]);
                            paneSearchTimers[tbSide] = 0;
                        }
                    });
                    searchInp.addEventListener('compositionend', () => {
                        composing = false;
                        syncSearchValue();
                        scheduleToolboxSearch();
                    });
                    searchInp.addEventListener('change', flushToolboxSearch);
                    searchInp.addEventListener('keydown', (ev) => {
                        if (ev.key === 'Enter' && !ev.isComposing) flushToolboxSearch();
                    });
                }
                menu.querySelector('[data-toolbox-create]')?.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                state.paneToolbox = null;
                state.createMenuSide = tbSide;
                refreshOpenPortalMenus();
                });
                menu.querySelectorAll('[data-toolbox-kind]').forEach((b) => b.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const kind = b.getAttribute('data-toolbox-kind');
                closeToolbox();
                if (kind && kind !== browseKind) switchSideKind(tbSide, kind);
                else refreshOpenPortalMenus();
                }));
                menu.querySelectorAll('[data-toolbox-filter]').forEach((b) => b.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const next = b.getAttribute('data-toolbox-filter') || 'all';
                    if (isLeft) state.leftStatusFilter = next;
                    else state.rightStatusFilter = next;
                    closeToolbox();
                    refreshPaneList(tbSide);
                }));
                menu.querySelectorAll('[data-toolbox-fav-group]').forEach((b) => b.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const gid = b.getAttribute('data-toolbox-fav-group') || favAll;
                    closeToolbox();
                    if (gid !== curFavTarget) void loadSide(tbSide, gid, { explicitKind: 'favorites' });
                }));
                menu.querySelector('[data-toolbox-only-enabled]')?.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    if (isLeft) state.leftOnlyEnabled = !state.leftOnlyEnabled;
                    else state.rightOnlyEnabled = !state.rightOnlyEnabled;
                    closeToolbox();
                    refreshPaneList(tbSide);
                });
                menu.querySelector('[data-toolbox-groups]')?.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    if (groupIds.length > 0) {
                        if (allCollapsed) collapsedSet.clear();
                        else {
                            for (const g of gcfg.groups) collapsedSet.add(g.id);
                            collapsedSet.add('__ungrouped__');
                        }
                    }
                    closeToolbox();
                    refreshPaneList(tbSide);
                });
                menu.querySelector('[data-toolbox-syntax]')?.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const record = warnRecord;
                    closeToolbox();
                    if (record) jumpToSyntaxIssue(tbSide, record.uid);
                });
                menu.querySelector('[data-toolbox-undo]')?.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    closeToolbox();
                    void performUndo(tbSide);
                });
                menu.querySelector('[data-toolbox-save]')?.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    closeToolbox();
                    void handleSaveDraft(tbSide);
                });
                attachDismiss('stitch-pane-toolbox', menu, tbAnchor, closeToolbox, stopToolboxPosition);
            }
        }

        if (state.presetGroupMenu) {
            const anchorBtn = root.querySelector(
                `[data-preset-group-more="${cssAttrEscape(state.presetGroupMenu.side)}"][data-group-id="${cssAttrEscape(state.presetGroupMenu.groupId)}"]`,
            );
            if (!anchorBtn) {
                state.presetGroupMenu = null;
            } else {
                const side = state.presetGroupMenu.side;
                const gid = state.presetGroupMenu.groupId;
                const menuEl = document.createElement('div');
                menuEl.className = 'wbo-stitch-group-more-menu wbo-stitch-portal-popover wbo-theme-scope';
                applyPortalThemeAndFont(menuEl);
                menuEl.innerHTML = `
                    <button type="button" data-preset-group-rename="${esc(side)}" data-group-id="${esc(gid)}">重命名分组</button>
                    <button type="button" class="is-danger-item" data-preset-group-dissolve="${esc(side)}" data-group-id="${esc(gid)}">解散分组（保留条目）</button>
                    <button type="button" class="is-danger-item" data-preset-group-delete-all="${esc(side)}" data-group-id="${esc(gid)}">删除分组及条目</button>
                `;
                document.body.appendChild(menuEl);
                const stopPosition = positionAnchoredPortal(anchorBtn, menuEl, { gap: 4, align: 'end', minWidth: 160 });
                const closePresetGroupMenu = () => {
                    if (!state.presetGroupMenu) return;
                    state.presetGroupMenu = null;
                    cleanupBodyPortals();
                };
                menuEl.addEventListener('click', (ev) => {
                    const btn = ev.target instanceof Element ? ev.target.closest('button[data-group-id]') : null;
                    if (!btn) return;
                    ev.stopPropagation();
                    closePresetGroupMenu();
                    if (btn.hasAttribute('data-preset-group-rename')) void handleRenamePresetGroup(side, gid);
                    else if (btn.hasAttribute('data-preset-group-dissolve')) void handleDissolvePresetGroup(side, gid);
                    else if (btn.hasAttribute('data-preset-group-delete-all')) void handleDeletePresetGroupWithEntries(side, gid);
                });
                attachDismiss('stitch-preset-group-menu', menuEl, anchorBtn, closePresetGroupMenu, stopPosition);
            }
        }

        // 0. 单栏/双栏批量查找替换弹层（body 挂载，避免被栏内 overflow 裁切）
        if (state.replacePicker) {
            const rp = state.replacePicker;
            const anchor = root.querySelector('[data-stitch-tools-toggle]') || root.querySelector('[data-replace-toggle]');
            const pop = document.createElement('div');
            pop.className = 'wbo-stitch-replace-popover wbo-stitch-portal-popover wbo-theme-scope';
            pop.setAttribute('data-replace-popover', rp.targetScope || 'both');
            applyPortalThemeAndFont(pop);
            const isMobile = vw <= 767;
            const canSide = (s) => {
                const k = s === 'left' ? state.leftKind : state.rightKind;
                const n = s === 'left' ? state.leftTarget : state.rightTarget;
                return Boolean(n && k !== 'favorites' && !isVirtualSide(s));
            };
            const canLeft = canSide('left');
            const canRight = canSide('right');
            const sameBook = canLeft && canRight && state.leftKind === state.rightKind && state.leftTarget === state.rightTarget;
            const canBoth = canLeft && canRight && !sameBook;
            const renderPairRowHtml = (pair, idx) => `
                <div class="wbo-stitch-replace-pair-row" data-replace-pair="${idx}">
                    <input type="text" class="wbo-input wbo-stitch-filter-input" ${idx === 0 ? 'data-replace-find' : ''} data-replace-pair-find="${idx}" value="${esc(pair.find)}" placeholder="${idx === 0 ? '查找（支持多组或正则）' : `查找词 ${idx + 1}`}" spellcheck="false" autocomplete="off">
                    <input type="text" class="wbo-input wbo-stitch-filter-input" ${idx === 0 ? 'data-replace-with' : ''} data-replace-pair-with="${idx}" value="${esc(pair.replacement)}" placeholder="替换为" spellcheck="false" autocomplete="off">
                        ${idx > 0 ? `<button type="button" class="wbo-stitch-chip-btn wbo-stitch-replace-del-pair" data-replace-del-pair="${idx}" aria-label="删除此组">${wboIcon('x', 12)}</button>` : ''}
                </div>
            `;
            pop.innerHTML = `
                <div class="wbo-stitch-replace-head">
                    <span>批量替换</span>
                    <div class="wbo-stitch-replace-scope-seg" role="group" aria-label="作用范围">
                        <button type="button" class="wbo-stitch-seg-btn${rp.targetScope === 'left' ? ' is-active' : ''}" data-replace-target-scope="left" ${!canLeft ? 'disabled' : ''} title="${esc(state.leftTarget || '')}">${isMobile ? '上栏' : '左栏'}</button>
                        <button type="button" class="wbo-stitch-seg-btn${rp.targetScope === 'right' ? ' is-active' : ''}" data-replace-target-scope="right" ${!canRight ? 'disabled' : ''} title="${esc(state.rightTarget || '')}">${isMobile ? '下栏' : '右栏'}</button>
                        <button type="button" class="wbo-stitch-seg-btn${rp.targetScope === 'both' ? ' is-active' : ''}" data-replace-target-scope="both" ${!canBoth ? 'disabled' : ''} title="${sameBook ? '双栏打开同一目标，单栏替换即可生效' : ''}">双栏</button>
                    </div>
                    <button type="button" class="wbo-icon-btn wbo-stitch-replace-close" data-replace-close aria-label="关闭">${CLOSE_SVG}</button>
                </div>
                <div class="wbo-stitch-replace-fields" data-replace-pairs-wrap>
                    ${rp.pairs.map(renderPairRowHtml).join('')}
                </div>
                <div class="wbo-stitch-replace-opts">
                    <label><input type="checkbox" class="wbo-stitch-checkbox" data-replace-scope="content" ${rp.scope.content ? 'checked' : ''}>正文</label>
                    <label><input type="checkbox" class="wbo-stitch-checkbox" data-replace-scope="title" ${rp.scope.title ? 'checked' : ''}>标题</label>
                    <label><input type="checkbox" class="wbo-stitch-checkbox" data-replace-scope="keys" ${rp.scope.keys ? 'checked' : ''}>关键词</label>
                    <label><input type="checkbox" class="wbo-stitch-checkbox" data-replace-case ${rp.caseSensitive ? 'checked' : ''}>区分大小写</label>
                    <label><input type="checkbox" class="wbo-stitch-checkbox" data-replace-regex ${rp.useRegex ? 'checked' : ''}>正则</label>
                    <button type="button" class="wbo-stitch-chip-btn wbo-stitch-replace-add-btn" data-replace-add-pair>+ 加一组</button>
                </div>
                <div class="wbo-stitch-replace-preview" data-replace-preview></div>
                <div class="wbo-stitch-replace-foot">
                    <button type="button" class="wbo-stitch-chip-btn" data-replace-select-all>全选</button>
                    <span class="wbo-spacer"></span>
                    <button type="button" class="wbo-stitch-chip-btn is-primary" data-replace-submit>替换 0 条</button>
                </div>
            `;
            document.body.appendChild(pop);
            const stopPositioning = anchorReplacePopover(pop, anchor);
            let previewTimer;

            const updateSubmitCount = () => {
                const btn = pop.querySelector('[data-replace-submit]');
                if (btn) btn.textContent = `替换 ${rp.selected.size} 条`;
            };
            const bindPreview = (hits) => {
                const preview = pop.querySelector('[data-replace-preview]');
                if (!preview) return;
                if (rp.regexError) {
                    preview.innerHTML = `<div class="wbo-stitch-replace-empty is-error">${esc(rp.regexError)}</div>`;
                    updateSubmitCount();
                    return;
                }
                const sidesCount = resolveReplaceTargetSides(rp).length;
                preview.innerHTML = hits.length === 0
                    ? `<div class="wbo-stitch-replace-empty">没有匹配条目（${rp.useRegex ? '正则模式' : '纯文本匹配'}）</div>`
                    : hits.map((hit) => `
                        <label class="wbo-stitch-replace-hit">
                            <input type="checkbox" class="wbo-stitch-checkbox" data-replace-hit value="${esc(hit.key)}" ${rp.selected.has(hit.key) ? 'checked' : ''}>
                            <span><b>${sidesCount > 1 ? `[${hit.side === 'left' ? (isMobile ? '上' : '左') : (isMobile ? '下' : '右')}] ` : ''}${esc(hit.title)}</b><em>${esc(hit.snippet)}</em></span>
                        </label>
                    `).join('');
                preview.querySelectorAll('[data-replace-hit]').forEach((cb) => {
                    cb.addEventListener('change', () => {
                        if (cb.checked) rp.selected.add(cb.value);
                        else rp.selected.delete(cb.value);
                        updateSubmitCount();
                    });
                });
                updateSubmitCount();
            };
            const refresh = () => {
                clearTimeout(previewTimer);
                previewTimer = undefined;
                const hits = computeReplaceHits(rp);
                rp.selected = new Set(hits.map((hit) => hit.key));
                rp.refreshPending = false;
                bindPreview(hits);
            };
            const schedulePreview = () => {
                rp.refreshPending = true;
                clearTimeout(previewTimer);
                previewTimer = setTimeout(refresh, 120);
            };
            const bindPairInputs = () => {
                const wrap = pop.querySelector('[data-replace-pairs-wrap]');
                if (!wrap) return;
                wrap.querySelectorAll('[data-replace-pair-find]').forEach((inp) => {
                    const idx = Number(inp.getAttribute('data-replace-pair-find'));
                    const syncFind = () => {
                        if (!rp.pairs[idx] || rp.pairs[idx].find === inp.value) return;
                        rp.pairs[idx].find = inp.value;
                        schedulePreview();
                    };
                    inp.addEventListener('input', (ev) => { if (!ev.isComposing) syncFind(); });
                    inp.addEventListener('compositionend', syncFind);
                });
                wrap.querySelectorAll('[data-replace-pair-with]').forEach((inp) => {
                    const idx = Number(inp.getAttribute('data-replace-pair-with'));
                    inp.addEventListener('input', () => {
                        if (rp.pairs[idx]) rp.pairs[idx].replacement = inp.value;
                    });
                });
                wrap.querySelectorAll('[data-replace-del-pair]').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const idx = Number(btn.getAttribute('data-replace-del-pair'));
                        if (rp.pairs.length > 1 && idx > 0) {
                            rp.pairs.splice(idx, 1);
                            wrap.innerHTML = rp.pairs.map(renderPairRowHtml).join('');
                            bindPairInputs();
                            refresh();
                        }
                    });
                });
            };
            bindPairInputs();

            pop.querySelectorAll('[data-replace-target-scope]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const nextScope = btn.getAttribute('data-replace-target-scope');
                    if (!nextScope || nextScope === rp.targetScope) return;
                    rp.targetScope = nextScope;
                    pop.setAttribute('data-replace-popover', nextScope);
                    pop.querySelectorAll('[data-replace-target-scope]').forEach((b) => {
                        b.classList.toggle('is-active', b === btn);
                    });
                    refresh();
                });
            });
            pop.querySelector('[data-replace-add-pair]')?.addEventListener('click', () => {
                rp.pairs.push({ find: '', replacement: '' });
                const wrap = pop.querySelector('[data-replace-pairs-wrap]');
                if (wrap) {
                    wrap.innerHTML = rp.pairs.map(renderPairRowHtml).join('');
                    bindPairInputs();
                    if (isDesktopAutoFocusAllowed()) {
                        wrap.querySelector(`[data-replace-pair-find="${rp.pairs.length - 1}"]`)?.focus?.({ preventScroll: true });
                    }
                }
            });
            pop.querySelector('[data-replace-close]')?.addEventListener('click', () => {
                state.replacePicker = null;
                refreshOpenPortalMenus();
            });
            pop.querySelectorAll('[data-replace-scope]').forEach((cb) => {
                cb.addEventListener('change', () => {
                    rp.scope[cb.getAttribute('data-replace-scope')] = cb.checked;
                    refresh();
                });
            });
            pop.querySelector('[data-replace-case]')?.addEventListener('change', (ev) => {
                rp.caseSensitive = ev.target.checked;
                refresh();
            });
            pop.querySelector('[data-replace-regex]')?.addEventListener('change', (ev) => {
                rp.useRegex = ev.target.checked;
                refresh();
            });
            pop.querySelector('[data-replace-select-all]')?.addEventListener('click', () => {
                if (previewTimer) refresh();
                const boxes = [...pop.querySelectorAll('[data-replace-hit]')];
                const allOn = boxes.length > 0 && boxes.every((b) => b.checked);
                boxes.forEach((b) => {
                    b.checked = !allOn;
                    if (!allOn) rp.selected.add(b.value);
                    else rp.selected.delete(b.value);
                });
                updateSubmitCount();
            });
            pop.querySelector('[data-replace-submit]')?.addEventListener('click', () => {
                if (previewTimer) refresh();
                void submitReplace(rp);
            });
            if (rp.refreshPending) refresh();
            else bindPreview(computeReplaceHits(rp));

            attachDismiss('stitch-replace', pop, anchor, () => {
                if (!state.replacePicker) return;
                state.replacePicker = null;
                cleanupBodyPortals();
                anchor?.classList.remove('is-active');
                syncChromeToolsButton();
            }, () => {
                clearTimeout(previewTimer);
                stopPositioning();
            });
        }

        // 1. Body-mounted + 新建 / + 分组 menu (immune to pane overflow:hidden clipping)
        if (state.createMenuSide) {
            const side = state.createMenuSide;
            let anchor = root.querySelector(`[data-create-menu-toggle="${side}"]`);
            if (!anchor || anchor.getClientRects().length === 0) {
                anchor = root.querySelector(`[data-pane-toolbox-toggle="${side}"]`);
            }
            if (anchor) {
                const isLeft = side === 'left';
                const browseKind = isLeft ? state.leftBrowseKind : state.rightBrowseKind;
                const loadedKind = isLeft ? state.leftKind : state.rightKind;
                const targetName = isLeft ? state.leftTarget : state.rightTarget;
                const isShowingSameKind = browseKind === loadedKind;
                const canMutateCurrent = Boolean(targetName && loadedKind !== 'favorites' && isShowingSameKind);
                const isCustomFavGroup = browseKind === 'favorites'
                    && isShowingSameKind
                    && Boolean(targetName)
                    && targetName !== FAVORITE_GROUP_ALL
                    && targetName !== FAVORITE_GROUP_UNGROUPED;

                const menu = document.createElement('div');
                menu.className = 'wbo-stitch-create-menu wbo-stitch-portal-popover wbo-theme-scope';
                menu.setAttribute('data-create-menu', side);
                applyPortalThemeAndFont(menu);
                menu.innerHTML = browseKind === 'favorites'
                    ? `
                        <button type="button" class="wbo-stitch-menu-item" data-fav-new-group="${side}">+ 新建收藏分组</button>
                        ${isCustomFavGroup ? `<button type="button" class="wbo-stitch-menu-item" data-fav-rename-group="${side}">重命名当前分组</button>` : ''}
                        ${isCustomFavGroup ? `<button type="button" class="wbo-stitch-menu-item is-danger-item" data-fav-delete-group="${side}">删除当前分组</button>` : ''}
                    `
                    : `
                        <button type="button" class="wbo-stitch-menu-item" data-new-entry="${side}" ${!canMutateCurrent ? 'disabled' : ''}>新建条目</button>
                        <button type="button" class="wbo-stitch-menu-item" data-new-target="${side}">${browseKind === 'preset' ? '新建空白预设' : '新建空白世界书'}</button>
                        <button type="button" class="wbo-stitch-menu-item" data-rename-target="${side}" ${!canMutateCurrent ? 'disabled' : ''}>重命名当前${browseKind === 'preset' ? '预设' : '世界书'}</button>
                        ${browseKind === 'preset' && canMutateCurrent ? `<button type="button" class="wbo-stitch-menu-item" data-preset-new-group="${side}">新建预设分组</button>` : ''}
                        <div class="wbo-stitch-menu-sep"></div>
                        ${canMutateCurrent ? `
                            <button type="button" class="wbo-stitch-menu-item" data-book-save-copy="${side}">另存为副本</button>
                            <button type="button" class="wbo-stitch-menu-item" data-book-export="${side}">导出 JSON</button>
                        ` : ''}
                        <button type="button" class="wbo-stitch-menu-item" data-book-import="${side}">导入 JSON</button>
                    `;
                document.body.appendChild(menu);

                const stopCreateMenuPosition = positionAnchoredPortal(anchor, menu, { gap: 4, align: 'end', minWidth: 152 });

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
                    cleanupBodyPortals();
                    toggleCreateEntrySide(side);
                }));
                menu.querySelectorAll('[data-new-target]').forEach((b) => b.addEventListener('click', () => {
                    state.createMenuSide = null;
                    cleanupBodyPortals();
                    handleCreateTarget(side);
                }));
                menu.querySelectorAll('[data-rename-target]').forEach((b) => b.addEventListener('click', () => {
                    state.createMenuSide = null;
                    cleanupBodyPortals();
                    void openRenameTargetDialog(side);
                }));
                menu.querySelectorAll('[data-preset-new-group]').forEach((b) => b.addEventListener('click', () => {
                    state.createMenuSide = null;
                    cleanupBodyPortals();
                    void handleCreatePresetGroup(side, []);
                }));
                menu.querySelectorAll('[data-book-save-copy]').forEach((b) => b.addEventListener('click', () => {
                    state.createMenuSide = null;
                    cleanupBodyPortals();
                    void handleSaveAsCopy(side);
                }));
                menu.querySelectorAll('[data-book-export]').forEach((b) => b.addEventListener('click', () => {
                    state.createMenuSide = null;
                    cleanupBodyPortals();
                    void handleExportJson(side);
                }));
                menu.querySelectorAll('[data-book-import]').forEach((b) => b.addEventListener('click', () => {
                    state.createMenuSide = null;
                    cleanupBodyPortals();
                    void handleImportJson(side);
                }));

                attachDismiss('stitch-create-menu', menu, anchor, () => {
                    if (!state.createMenuSide) return;
                    state.createMenuSide = null;
                    cleanupBodyPortals();
                    anchor?.classList.remove('is-active');
                }, stopCreateMenuPosition);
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
                    ? state.presetNames.filter((n) => matchesSearchTerms(`${n} ${presetLabel(n)}`, needle))
                    : state.presetNames;

                const pop = document.createElement('div');
                pop.className = 'wbo-stitch-preset-popover wbo-stitch-portal-popover wbo-theme-scope';
                pop.setAttribute('data-preset-picker-popover', side);
                applyPortalThemeAndFont(pop);
                pop.innerHTML = `
                    <input type="search" class="wbo-input wbo-stitch-filter-input" data-preset-picker-search="${side}" value="${esc(state.presetPickerQuery)}" placeholder="搜索预设..." autocomplete="off" spellcheck="false">
                    <div class="wbo-stitch-preset-list" data-preset-picker-list="${side}">
                        ${filteredPresets.length === 0
                            ? '<div class="wbo-stitch-preset-empty">未找到匹配预设</div>'
                            : filteredPresets.map((n) => `<button type="button" class="wbo-stitch-preset-opt${n === selectedVal ? ' is-selected' : ''}" data-preset-picker-opt="${side}" data-preset-name="${esc(n)}" title="${esc(n)}">${esc(presetLabel(n))}</button>`).join('')}
                    </div>
                `;
                document.body.appendChild(pop);

                const rect = anchor.getBoundingClientRect();
                const popW = Math.min(Math.max(300, rect.width || 280), Math.max(200, vw - 24));
                const left = Math.max(12, Math.min(rect.left, vw - popW - 12));
                const top = Math.max(8, Math.min(rect.bottom + 4, vh - 290));
                pop.style.width = `${Math.round(popW)}px`;
                pop.style.left = `${Math.round(left)}px`;
                pop.style.top = `${Math.round(top)}px`;

                pop.addEventListener('click', ev => {
                    const opt = ev.target.closest?.('[data-preset-picker-opt]');
                    if (!opt || !pop.contains(opt)) return;
                    const name = opt.getAttribute('data-preset-name') || '';
                    state.presetPickerSide = null;
                    state.presetPickerQuery = '';
                    cleanupBodyPortals();
                    if (name) void loadSide(side, name, { explicitKind: 'preset' });
                    else refreshOpenPortalMenus();
                });
                const popSearchInp = pop.querySelector(`[data-preset-picker-search="${side}"]`);
                if (popSearchInp) {
                    let popComposing = false;
                    const applyPopPresetFilter = () => {
                        state.presetPickerQuery = popSearchInp.value;
                        const listEl = pop.querySelector(`[data-preset-picker-list="${side}"]`);
                        if (!listEl) return;
                        const q = String(popSearchInp.value ?? '').trim().toLowerCase();
                        const nextList = q
                            ? state.presetNames.filter((n) => matchesSearchTerms(`${n} ${presetLabel(n)}`, q))
                            : state.presetNames;
                        listEl.innerHTML = nextList.length === 0
                            ? '<div class="wbo-stitch-preset-empty">未找到匹配预设</div>'
                            : nextList.map((n) => `<button type="button" class="wbo-stitch-preset-opt${n === selectedVal ? ' is-selected' : ''}" data-preset-picker-opt="${side}" data-preset-name="${esc(n)}" title="${esc(n)}">${esc(presetLabel(n))}</button>`).join('');
                    };
                    popSearchInp.addEventListener('compositionstart', () => { popComposing = true; });
                    popSearchInp.addEventListener('compositionend', () => { popComposing = false; applyPopPresetFilter(); });
                    popSearchInp.addEventListener('input', (e) => {
                        if (popComposing || e?.isComposing) return;
                        applyPopPresetFilter();
                    });
                }

                attachDismiss('stitch-preset-picker', pop, anchor, () => {
                    if (!state.presetPickerSide) return;
                    state.presetPickerSide = null;
                    state.presetPickerQuery = '';
                    cleanupBodyPortals();
                    anchor?.classList.remove('is-open');
                    anchor?.setAttribute('aria-expanded', 'false');
                    const chev = anchor?.querySelector('i, svg');
                    if (chev) {
                        const nextChev = document.createElement('i');
                        nextChev.className = 'fa-solid fa-chevron-down';
                        nextChev.setAttribute('aria-hidden', 'true');
                        chev.replaceWith(nextChev);
                    }
                });
            }
        }

        // 3. Body-mounted syntax warning inspector popover (toolbar summary -> jump to offending entry)
        if (state.syntaxPopoverSide) {
            const side = state.syntaxPopoverSide;
            const anchor = root.querySelector(`[data-syntax-panel-toggle="${side}"]`);
            const { enabled, disabled, total } = collectPaneSyntaxWarnings(side);
            if (anchor && total > 0) {
                const pop = document.createElement('div');
                pop.className = 'wbo-stitch-syntax-popover wbo-stitch-portal-popover wbo-theme-scope';
                pop.setAttribute('data-syntax-popover', side);
                applyPortalThemeAndFont(pop);
                const renderGroupItems = (list, isOff) => list.map((rec) => `
                    <button type="button" class="wbo-stitch-syntax-pop-item${isOff ? ' is-off' : ''}" data-syntax-pop-jump="${side}" data-uid="${esc(rec.uid)}">
                        <span class="wbo-stitch-syntax-pop-title">${esc(rec.title)}</span>
                        <span class="wbo-stitch-syntax-pop-msg">${esc(summarizeSyntaxIssues(rec.info.issues))}</span>
                    </button>
                `).join('');
                pop.innerHTML = `
                    <div class="wbo-stitch-syntax-pop-head">
                        <span>语法异常定位（共 ${total} 条）</span>
                        <button type="button" class="wbo-stitch-chip-btn" data-syntax-pop-close>关闭</button>
                    </div>
                    <div class="wbo-stitch-syntax-pop-list">
                        ${enabled.length > 0 ? `<div class="wbo-stitch-syntax-pop-sec">已开启条目（${enabled.length}）</div>${renderGroupItems(enabled, false)}` : ''}
                        ${disabled.length > 0 ? `<div class="wbo-stitch-syntax-pop-sec">已关闭条目（${disabled.length}）</div>${renderGroupItems(disabled, true)}` : ''}
                    </div>
                `;
                document.body.appendChild(pop);

                const rect = anchor.getBoundingClientRect();
                const effVw = Math.round(globalThis.visualViewport?.width || vw);
                const effVh = Math.round(globalThis.visualViewport?.height || vh);
                const popW = Math.min(360, Math.max(220, effVw - 16));
                const left = Math.max(8, Math.min(rect.right - popW, effVw - popW - 8));
                const spaceBelow = Math.floor(effVh - rect.bottom - 12);
                const spaceAbove = Math.floor(rect.top - 12);
                const capH = Math.min(420, Math.floor(effVh * 0.68), Math.max(150, effVh - 24));
                pop.style.width = `${Math.round(popW)}px`;
                pop.style.left = `${Math.round(left)}px`;
                if (spaceBelow >= 220 || spaceBelow >= spaceAbove) {
                    const top = Math.max(8, Math.round(rect.bottom + 4));
                    const maxH = Math.max(140, Math.min(capH, effVh - top - 12));
                    pop.style.maxHeight = `${maxH}px`;
                    pop.style.top = `${top}px`;
                } else {
                    const maxH = Math.max(140, Math.min(capH, spaceAbove));
                    pop.style.maxHeight = `${maxH}px`;
                    const actualH = Math.min(maxH, Math.ceil(pop.getBoundingClientRect().height || pop.scrollHeight || maxH));
                    const top = Math.max(8, Math.round(rect.top - 4 - actualH));
                    pop.style.top = `${top}px`;
                }

                pop.querySelector('[data-syntax-pop-close]')?.addEventListener('click', () => {
                    state.syntaxPopoverSide = null;
                    refreshOpenPortalMenus();
                });
                pop.querySelectorAll('[data-syntax-pop-jump]').forEach((btn) => {
                    btn.addEventListener('click', (ev) => {
                        ev.stopPropagation();
                        const targetSide = btn.getAttribute('data-syntax-pop-jump');
                        const uid = btn.getAttribute('data-uid');
                        state.syntaxPopoverSide = null;
                        cleanupBodyPortals();
                        if (targetSide && uid) jumpToSyntaxIssue(targetSide, uid);
                    });
                });
                attachDismiss('stitch-syntax-popover', pop, anchor, () => {
                    if (!state.syntaxPopoverSide) return;
                    state.syntaxPopoverSide = null;
                    cleanupBodyPortals();
                    anchor?.classList.remove('is-active');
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
                let stripScrollRaf = 0;
                strip.addEventListener('scroll', () => {
                    if (stripScrollRaf) return;
                    const update = () => {
                        stripScrollRaf = 0;
                        if (!strip.isConnected) return;
                        strip.classList.toggle(
                            'is-scroll-end',
                            strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 2,
                        );
                    };
                    if (typeof globalThis.requestAnimationFrame === 'function') {
                        stripScrollRaf = globalThis.requestAnimationFrame(update);
                    } else {
                        update();
                    }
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

    function renderAfterTargetMutation(kind, targetName) {
        if (!targetName || (kind !== 'worldbook' && kind !== 'preset')) {
            render({ preserveScroll: true });
            return;
        }
        const matchingSides = ['left', 'right'].filter((side) => (
            state[side + 'Kind'] === kind && state[side + 'Target'] === targetName
        ));
        if (!state.inlineDiff && matchingSides.length === 1) {
            render({ preserveScroll: true, changedSide: matchingSides[0] });
        } else {
            render({ preserveScroll: true });
        }
    }

    function renderAfterSingleSideMutation(side) {
        const kind = state[side + 'Kind'];
        const targetName = state[side + 'Target'];
        if (kind === 'favorites') {
            render({ preserveScroll: true });
            return;
        }
        renderAfterTargetMutation(kind, targetName);
    }

    function render({ preserveScroll = false, changedSide } = {}) {
        if (disposed || !modal.isConnected) return;
        if (!state.inlineDiff && (changedSide === 'left' || changedSide === 'right')) {
            paneSelectionSync[changedSide].cancel();
        } else {
            paneSelectionSync.left.cancel();
            paneSelectionSync.right.cancel();
        }
        clearPaneSearchTimers();
        activeDragAbort?.();
        const saved = preserveScroll ? captureScrollPositions(changedSide) : null;
        const formSide = state.createEntrySide;
        const previousForm = formSide && changedSide !== formSide ? root.querySelector('[data-create-entry-form]') : null;
        cleanupBodyPortals();
        detachAllGroupedSelects();
        // In-window full-width Compare & Diff mode (zero stacked sub-modal)
        if (state.inlineDiff) {
            // WHY: A late pane or preset-list read must not recreate a live compare editor.
            if (activeInlineDiffView) return;
            root.innerHTML = `<div class="wbo-diffview-root wbo-stitch-inline-diff-root" data-diffview-root></div>`;
            const diffRoot = root.querySelector('[data-diffview-root]');
            activeInlineDiffView = state.inlineDiff.mount(diffRoot, {
                ...state.inlineDiff,
                onClose: () => {
                    activeInlineDiffView = null;
                    state.inlineDiff = null;
                    render({ preserveScroll: false });
                    restorePaneScroll('left');
                    restorePaneScroll('right');
                },
            });
            return;
        }
        activeInlineDiffView = null;

        // Single-side browse renders keep the untouched pane's DOM (and its listeners/scroll).
        let preservedPane = null;
        if (!state.inlineDiff && (changedSide === 'left' || changedSide === 'right')) {
            const otherSide = changedSide === 'left' ? 'right' : 'left';
            const oldPane = root.querySelector(`[data-stitch-pane="${otherSide}"]`);
            if (oldPane?.querySelector('[data-pane-list]')) preservedPane = { side: otherSide, node: oldPane };
        }

        const worldList = allWorldNames();
        root.innerHTML = `
            <div class="wbo-stitch-win-chrome" data-wbo-drag-handle>
                <div class="wbo-stitch-chrome-left">
                    ${renderMultiToggleBtnHtml()}
                </div>
                <span class="wbo-stitch-chrome-spacer" aria-hidden="true"></span>
                <div class="wbo-stitch-chrome-right">
                    <button type="button" class="wbo-stitch-chrome-btn is-ai" data-stitch-ai-open title="AI 辅助定位、思维链适配与条目撰写">AI 辅助</button>
                    ${renderChromeToolsButtonHtml()}
                    <button type="button" class="wbo-stitch-win-close" data-stitch-close title="关闭" aria-label="关闭">${CLOSE_SVG}</button>
                </div>
            </div>
            ${state.projectNotice ? `
                <div class="wbo-stitch-proj-notice" role="status" data-stitch-proj-notice>
                    <span class="wbo-stitch-proj-notice-text">${esc(state.projectNotice)}</span>
                    <button type="button" class="wbo-stitch-proj-notice-close" data-stitch-proj-notice-close aria-label="关闭提示">${CLOSE_SVG}</button>
                </div>
            ` : ''}
            ${renderFavPickerPopoverHtml()}
            <div class="wbo-stitch-panes" style="--wbo-split-top:${state.splitRatio}%;--wbo-split-bottom:${100 - state.splitRatio}%;">
                ${renderPaneHtml('left', worldList)}
                <div class="wbo-stitch-mobile-divider" data-split-handle title="拖动调整上下分栏比例" aria-label="调整上下分栏比例">
                    <span class="wbo-stitch-split-bar"></span>
                </div>
                ${renderPaneHtml('right', worldList)}
            </div>
            ${renderFavUndoToastHtml()}
        `;
        const nextForm = previousForm && root.querySelector('[data-create-entry-form=' + formSide + ']');
        if (nextForm) restoreNewEntryFields(nextForm, readNewEntryFields(previousForm));
        bindAllEvents();
        if (preservedPane) {
            const freshPane = root.querySelector(`[data-stitch-pane="${preservedPane.side}"]`);
            if (freshPane && preservedPane.node) {
                freshPane.replaceWith(preservedPane.node);
                syncPaneDiffBadges(preservedPane.side);
            }
        }
        // WHY: the head must be folded before the toolbox portal is measured/positioned.
        syncPaneCompactHeads();
        ensurePaneResizeObserver();
        mountActiveBodyPortals();
        positionFavPicker();
        syncStatusStripOverflowHints();
        if (saved) {
            restoreScrollPositions(saved);
            globalThis.requestAnimationFrame?.(() => {
                if (!disposed && root?.isConnected) restoreScrollPositions(saved);
            });
        }
    }

    if (state.leftTarget && state.leftKind !== 'favorites') state.loadingLeft = true;
    if (state.rightTarget && state.rightKind !== 'favorites') state.loadingRight = true;
    render();
    if (state.leftKind === 'preset' || state.rightKind === 'preset') {
        void ensurePresetListLoaded();
    }
    // WHY: Reopen loads serially so two giant payloads do not double-spike RAM on iOS WebKit.
    void (async () => {
        if (state.leftTarget && !disposed) {
            await loadSide('left', state.leftTarget, { explicitKind: state.leftKind, restoring: restoreLeft });
        }
        if (state.rightTarget && !disposed) {
            await loadSide('right', state.rightTarget, { explicitKind: state.rightKind, restoring: restoreRight });
        }
    })();
    if (state.awaitingRightPickForCompare && !state.rightTarget) {
        requestAnimationFrame(() => {
            const rightSel = root.querySelector('[data-target-select="right"], [data-preset-picker-trigger="right"]');
            if (rightSel instanceof HTMLElement && isDesktopAutoFocusAllowed()) {
                try { rightSel.focus({ preventScroll: true }); } catch { /* ignore */ }
            }
        });
    }

    return {
        overlay,
        modal,
        close: closeModal,
    };
}
