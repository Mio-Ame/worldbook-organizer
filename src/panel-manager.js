/** Worldbook manager window and event orchestration. */
import { beginBookDrag, endBookDrag } from './book-drag-session.js';
import { writeGroupVisibility } from './core/group-visibility.js';
import { createManagerPillsResizeSync } from './manager-pills-resize.js';
import { createManagerRowQueue } from './manager-row-queue.js';
import { syncChevronIcon, syncIconClass } from './group-chevron-icon.js';
import { scrollContentToItem } from './content-scroll.js';
import { isPhoneLike } from './core/env.js';
import { flushHostScrollGuard } from './scroll-guard.js';
import { MANAGER_BOOK_SHORTCUTS } from './core/settings.js';
import {
    _callbacks,
    _modalWindowCleanupMap,
    _previewCache,
    applyThemeClass,
    attachModalWindowControls,
    applyPanelAdaptiveFlags,
    measureModalGeometry,
    bindDrawerSafeBubbleGuard,
    bringOverlayToFront,
    CHAR_TOGGLE_BTN_ID,
    cleanupOverlayWindowControls,
    CLOSE_SVG,
    closeGroupVisibilityPopover,
    closeSubModal,
    disposePopoverGlobalListeners,
    esc,
    GROUP_MGR_OVERLAY_ID,
    MANAGER_OVERLAY_ID,
    PROMPT_OVERLAY_ID,
    stableWindowHeight,
    sweepStaleTapLayers,
    WAND_ENTRY_ID,
    WI_QUICK_ACTIONS_ID,
} from './panel-window.js';
import {
    applyTauriSurface,
    getActiveGlobalWorldSet,
    getCharactersInMemory,
    getCurrentEditorWorldName,
    getWorldNames,
    showToast,
} from './host.js';
import {
    disconnectNativeCharBtnWidthObserver,
    executeGlobalBooksSwitch,
    openGlobalCombosModal,
    openGroupVisibilityPopover,
    syncNativeQuickActionsUi,
    syncNativeQuickComboTitles,
    takeGlobalSwitchUndo,
} from './panel-quick-view.js';
import {
    findUnscannedShallowCharacters,
    matchesSearch,
    moveSectionOrder,
    promoteSectionToTop,
    pushUndoSnapshot,
    reorderBookInGroup,
    reorderSection,
    SPECIAL_GROUPS,
    togglePinnedBook,
} from './core.js';
import { closePanelsThenOpenNative } from './core/native-host-actions.js';
import {
    _mgrInlineEntrySignal,
    cancelManagerInlineEntrySearch,
    clearManagerInlineEntryResults,
    openBookEntryBrowserModal,
    openEntrySearchModal,
    openManagerSearchOptionsPopover,
    runManagerInlineEntrySearch,
    syncManagerSearchBarUi,
} from './panel-search-view.js';
import { openWorldbookDedupModal as openDedupWorkbench, openWorldbookStitchModal as openStitchWorkbench } from './workbench-entry.js';
import { resetLoadedStitchSessionStore, markManagerRenderRevision, noteStitchWorkbenchOpened } from './core/runtime-handles.js';
import { bindManagerHeaderMenu } from './manager-header-tools.js';
import { createManagerList } from './panel-manager-list.js';
import { attachFoldGestureTrace, recordFoldTraceBranch } from './core/diag-proxy.js';
import { bindManagerActions, createBookActions } from './panel-manager-actions.js';
import { createManagerDialogs, deleteGroupRecordsOnly } from './panel-manager-dialogs.js';
import { wboIcon } from './icons.js';
import { openLazyPanel, openTokenInspectorModal, closeTokenInspectorModal, syncManagerComboStripUi } from './core/runtime-handles.js';

// 与 `entry-groups/feature-gate.js` 同值：条目分组改成懒加载后，那边不再被静态 import，
// 事件名只好两边各留一份常量（改名必须同时改两处）。
const ENTRY_GROUPING_STATE_CHANGED = 'wbo:entry-grouping-state-changed';

const SETTINGS_ROOT_ID = 'wbo-extension-settings';

const ACTIVE_GLOBAL_SECTION_ID = '__active_globals__';

/** Section id for the current chat character's own worldbooks, always shown on top. */
const CURRENT_CHAR_BOOK_SECTION_ID = '__current_char_book__';

let _searchQuery = '';

let _isComposing = false;

let _lastModalListSig = null;

let _batchMode = false;

let _mgrSearchTimer = null;

/** @type {(() => void) | null} */
let _syncFloatingGroupManager = null;

/** @type {Set<string>} */
const _batchSelected = new Set();
const _batchSelectedEmptyGroups = new Set();

/** @type {Map<string, string[]>} */
const _renderedGroupBooksMap = new Map();

// WHY: A group may contain hundreds of books; only a shared row budget bounds the first paint.
const _managerRowQueue = createManagerRowQueue();

/** @type {Map<string, any>} */
const _activePreviewControllers = new Map();

let _hasPendingPinResort = false;

let _hasPendingDeferredListRender = false;

let _lastRenderedSearchQuery = '';

/** @type {string[]} */
let _renderedMovableSectionIds = [];

function openWorldbookStitchModal(...args) { noteStitchWorkbenchOpened(); return openStitchWorkbench(...args); }
function openWorldbookDedupModal(...args) { noteStitchWorkbenchOpened(); return openDedupWorkbench(...args); }

// Read live values when an event fires, including after an asynchronous book switch.
const panel = {
    get batchMode() { return _batchMode; },
    get hasPendingDeferredListRender() { return _hasPendingDeferredListRender; },
    set hasPendingDeferredListRender(value) { _hasPendingDeferredListRender = value; },
    get isComposing() { return _isComposing; },
    get lastModalListSig() { return _lastModalListSig; },
    set lastModalListSig(value) { _lastModalListSig = value; },
    get lastRenderedSearchQuery() { return _lastRenderedSearchQuery; },
    set lastRenderedSearchQuery(value) { _lastRenderedSearchQuery = value; },
    get renderedMovableSectionIds() { return _renderedMovableSectionIds; },
    set renderedMovableSectionIds(value) { _renderedMovableSectionIds = value; },
    get searchQuery() { return _searchQuery; },
    get syncFloatingGroupManager() { return _syncFloatingGroupManager; },
    set syncFloatingGroupManager(value) { _syncFloatingGroupManager = value; },
};

const {
    bindFloatingManagerTools,
    clearGroupRows, foldGroup, getCharTitleModeShortLabel,
    collapseOtherLargeGroups, suspendLargeGroups, resumeLargeGroups,
    cancelBatchSelectionDomSync,
    confirmDiscardDirtyPreviewEditors,
    destroyAllPreviewControllers,
    getRenderedGroupBookNames,
    getVisibleBatchSelectedNames,
    getVisibleBatchSelectedEmptyGroupIds,
    isRenderedEmptyCustomGroup,
    hasAnyDirtyPreviewEditor,
    invalidatePreviewCache,
    isEntryGroupingAvailable,
    openEntryGroupsForBook,
    refreshManagerModalContent,
    renderManagerGroupsListOnly,
    setPreviewCache,
    syncBatchBarUi,
    syncBatchSelectionDom,
    syncManagerPillsExpansion,
    syncPreviewEntryGrouping,
    toggleInlineBookPreview,
} = createManagerList(panel, {
    ACTIVE_GLOBAL_SECTION_ID,
    CURRENT_CHAR_BOOK_SECTION_ID,
    _activePreviewControllers,
    _batchSelected,
    _batchSelectedEmptyGroups,
    _managerRowQueue,
    _renderedGroupBooksMap,
    closeManagerModal,
    getManagerScrollHost,
    syncEmbeddedPanelIndicators,
});

const {
    assignBookToGroup,
    confirmAndDeleteWorldbooks,
    confirmDeleteGroups,
    openAliasNoteModal,
    openBatchMoveModal,
    openCreateOrRenameGroupModal,
    openInlineGroupCreateRow,
    openManageGroupsModal,
    openMoveGroupModal,
} = createManagerDialogs(panel, { _batchSelected, closeFloatingGroupManager });

const { openBookMorePopover, runBookMoreAction, toggleManagerBookGlobal } = createBookActions({
    closeManagerModal,
    confirmAndDeleteWorldbooks,
    confirmDiscardDirtyPreviewEditors,
    hasAnyDirtyPreviewEditor,
    isEntryGroupingAvailable,
    openAliasNoteModal,
    openEntryGroupsForBook,
    openMoveGroupModal,
    syncEmbeddedPanelIndicators,
});

/**
 * Sync the native inline char-toggle icon AND the Group Manager modal (ONLY if open — 0 work when closed!).
 */
function renderEmbeddedPanel({ backgroundCatchUp = false } = {}) {
    if (!_callbacks) return;
    syncNativeQuickActionsUi();

    // Only refresh Group Manager when it is actually open (0 background scanning when closed!)
    if (document.getElementById(MANAGER_OVERLAY_ID)) {
        refreshManagerModalContent({ backgroundCatchUp });
    }
}

let _isSyncingEmbeddedIndicators = false;

/**
 * Lightweight in-place sync when native `#world_info` or `#world_editor_select` changes.
 * Updates both per-row global pills AND group header active counts with zero DOM rebuild!
 */
function syncEmbeddedPanelIndicators() {
    if (_isSyncingEmbeddedIndicators) return;
    _isSyncingEmbeddedIndicators = true;
    try {
        syncNativeQuickComboTitles();
        syncManagerComboStripUi();
    const listEl = document.getElementById('wbo-mgr-groups-list');
    if (!listEl) return;

        const activeGlobals = getActiveGlobalWorldSet();
        const currentEditor = getCurrentEditorWorldName();
        const state = _callbacks?.getState();

        if (state) {
            const { settings, classification } = state;
            const isAllView = settings.activeFilterGroupId === SPECIAL_GROUPS.ALL ||
                (settings.activeFilterGroupId === SPECIAL_GROUPS.DEFAULT && settings.showCharBooks);
            if (isAllView && listEl.dataset.wboActiveGlobals !== JSON.stringify([...activeGlobals])) {
                if (_activePreviewControllers.size > 0) {
                    _hasPendingDeferredListRender = true;
                } else if (renderManagerGroupsListOnly({ skipIndicatorSync: true })) {
                    return;
                }
            }
            const editingMeta = currentEditor ? classification?.byName?.get(currentEditor) : null;
            const q = _searchQuery.trim();
            const searchOpts = {
                searchBookName: settings.mgrSearchInBookName !== false,
                searchCharName: settings.mgrSearchInCharName !== false,
                splitSpaces: Boolean(settings.mgrSearchSplitSpaces),
            };
            const needsBareEditing = Boolean(
                settings.activeFilterGroupId === SPECIAL_GROUPS.DEFAULT &&
                !settings.showCharBooks &&
                editingMeta?.isInCharGroup &&
                (!q || matchesSearch(editingMeta, q, searchOpts)),
            );
            const hasBareEditing = Boolean(listEl.querySelector('.wbo-mgr-bare-editing'));
            const curBareBook = listEl.querySelector('.wbo-mgr-bare-editing .wbo-book-row')?.getAttribute('data-book') || '';
            if (needsBareEditing !== hasBareEditing || (needsBareEditing && curBareBook !== currentEditor)) {
                if (hasAnyDirtyPreviewEditor()) {
                    _hasPendingDeferredListRender = true;
                } else {
                    const rebuilt = renderManagerGroupsListOnly({ skipIndicatorSync: true });
                    if (rebuilt) return;
                }
            }
        }

        listEl.querySelectorAll('.wbo-book-row').forEach((row) => {
            const name = row.getAttribute('data-book');
            if (!name) return;
            const isActive = activeGlobals.has(name);
            const isEditing = currentEditor === name;
            const globalBtn = row.querySelector('[data-action="toggle-global"]');
            // WHY: the extracted global button replaces the default control on this row.
            row.classList.toggle('is-active', isActive && Boolean(globalBtn || row.querySelector('[data-book-shortcut="toggle-global"]')));
            row.classList.toggle('is-editing', isEditing);
            const shortcut = row.querySelector('[data-book-shortcut="toggle-global"]');
            if (shortcut) {
                if (shortcut && shortcut.getAttribute('aria-pressed') !== String(isActive)) {
                    const label = isActive ? '取消全局激活' : '设为全局激活';
                    shortcut.setAttribute('aria-pressed', String(isActive));
                    shortcut.setAttribute('aria-label', label);
                    shortcut.setAttribute('title', label);
                    shortcut.textContent = isActive ? '已全局' : '全局';
                    shortcut.classList.toggle('is-on', isActive);
                }
            }
            const titleLine = row.querySelector('.wbo-book-title-line');
            if (titleLine) {
                const existingBadge = titleLine.querySelector('.wbo-s2-badge.is-editing');
                if (isEditing && !existingBadge) {
                    const badge = document.createElement('span');
                    badge.className = 'wbo-s2-badge is-editing';
                    badge.setAttribute('data-wbo-ui', '1');
                    badge.textContent = '当前编辑';
                    const subEl = titleLine.querySelector('.wbo-book-sub');
                    const anchorEl = subEl || titleLine.querySelector('.wbo-book-title');
                    if (anchorEl) anchorEl.insertAdjacentElement('afterend', badge);
                    else titleLine.appendChild(badge);
                } else if (!isEditing && existingBadge) {
                    existingBadge.remove();
                }
            }
            if (globalBtn) {
                globalBtn.classList.toggle('is-on', isActive);
                globalBtn.innerHTML = isActive
                    ? '<i class="fa-solid fa-check"></i><span>已全局</span>'
                    : '<span>全局</span>';
                globalBtn.setAttribute('title', isActive ? '点击取消全局激活' : '点击设为全局激活');
            }
        });

        // Update each group header active/total counter cleanly in place
        listEl.querySelectorAll('.wbo-group').forEach((groupEl) => {
            const countEl = groupEl.querySelector('.wbo-group-count');
            if (!countEl) return;
            const total = Number(groupEl.getAttribute('data-book-count'));
            if (!Number.isFinite(total)) return;
            const rows = groupEl.querySelectorAll('.wbo-book-row');
            if (rows.length > 0) {
                let activeCount = 0;
                rows.forEach((r) => {
                    const n = r.getAttribute('data-book');
                    if (n && activeGlobals.has(n)) activeCount += 1;
                });
                countEl.textContent = activeCount > 0 ? `${activeCount}/${total}` : `${total}`;
            }
        });
    } finally {
        _isSyncingEmbeddedIndicators = false;
    }
}

const RESTORE_PILL_ID = 'wbo-restore-pill';

/** @type {Array<{ el: HTMLElement, top: number }>} */
let _minimizedScrollSnapshots = [];

/** The single source of truth for "the manager is minimized" (v2.35.233). */
let _managerMinimized = false;

function removeRestorePill() {
    document.getElementById(RESTORE_PILL_ID)?.remove();
    _minimizedScrollSnapshots = [];
}

/**
 * Idempotent pill lifecycle. Every hide/close/disable/visibility path calls this; nobody else
 * creates or removes #wbo-restore-pill. The phone never gets one (the wand reopens the panel).
 */
function syncRestorePill() {
    const overlay = document.getElementById(MANAGER_OVERLAY_ID);
    const existing = document.getElementById(RESTORE_PILL_ID);
    if (!_managerMinimized) {
        if (existing) removeRestorePill();
        return;
    }
    if (!(overlay instanceof HTMLElement) || !overlay.hidden) {
        // The manager is not actually minimized (overlay removed or visible): drop the stale pill.
        _managerMinimized = false;
        if (existing) removeRestorePill();
        return;
    }
    if (isPhoneLike()) {
        if (existing) removeRestorePill();
        return;
    }
    if (existing) return;

    const pill = document.createElement('button');
    pill.id = RESTORE_PILL_ID;
    pill.type = 'button';
    pill.className = 'wbo-restore-pill wbo-theme-scope';
    applyThemeClass(pill);
    pill.innerHTML = `<i class="fa-regular fa-window-restore"></i><span>世界书管理 · 点击恢复</span>`;
    bindDrawerSafeBubbleGuard(pill);
    const stillMinimized = () => {
        const current = document.getElementById(MANAGER_OVERLAY_ID);
        const ok = _managerMinimized && current instanceof HTMLElement && current.hidden;
        if (!ok) {
            _managerMinimized = false;
            syncRestorePill();
        }
        return ok;
    };
    pill.addEventListener('pointerdown', (ev) => {
        if (!stillMinimized()) ev.preventDefault();
    }, true);
    pill.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (!stillMinimized()) return;
        restoreManagerModal();
    });
    document.body.appendChild(pill);
}

function closeFloatingGroupManager() {
    _syncFloatingGroupManager = null;
    const gmOverlay = document.getElementById(GROUP_MGR_OVERLAY_ID);
    if (gmOverlay instanceof HTMLElement) {
        try {
            cleanupOverlayWindowControls(gmOverlay);
        } finally {
            gmOverlay.remove();
        }
    }
}

function restoreManagerModal() {
    const snaps = _minimizedScrollSnapshots;
    _minimizedScrollSnapshots = [];
    _managerMinimized = false;
    sweepStaleTapLayers();
    syncRestorePill();
    const overlay = document.getElementById(MANAGER_OVERLAY_ID);
    const gmOverlay = document.getElementById(GROUP_MGR_OVERLAY_ID);
    if (gmOverlay instanceof HTMLElement) {
        gmOverlay.hidden = false;
        gmOverlay.style.display = '';
    }
    if (!(overlay instanceof HTMLElement)) return;
    overlay.hidden = false;
    overlay.style.display = '';
    bringOverlayToFront(overlay);
    // WHY: reopening must recover invalid geometry without resetting a valid manual window.
    overlay.querySelector('.wbo-manager-modal')?.dispatchEvent(new Event('wbo:window-recover'));
    resumeLargeGroups(overlay.querySelector('#wbo-mgr-groups-list'));
    requestAnimationFrame(() => {
        for (const snap of snaps) {
            if (snap.el.isConnected) snap.el.scrollTop = snap.top;
        }
    });
}

function getManagerScrollHost(listEl) {
    return listEl?.closest('.wbo-touch-window.is-resized')?.querySelector('.wbo-mgr-window-scroll') || listEl;
}

function minimizeManagerModal() {
    const overlay = document.getElementById(MANAGER_OVERLAY_ID);
    if (!(overlay instanceof HTMLElement)) return;
    closeGroupVisibilityPopover();

    // Snapshot scroll positions of scrollable containers so hiding via display:none preserves 100% scroll offset
    const snaps = [];
    const scrollHost = getManagerScrollHost(overlay.querySelector('#wbo-mgr-groups-list'));
    if (scrollHost instanceof HTMLElement) snaps.push({ el: scrollHost, top: scrollHost.scrollTop });
    overlay.querySelectorAll('.wbo-step-scroll').forEach((el) => {
        if (el instanceof HTMLElement && el.scrollTop > 0) snaps.push({ el, top: el.scrollTop });
    });
    _minimizedScrollSnapshots = snaps;
    suspendLargeGroups(overlay.querySelector('#wbo-mgr-groups-list'));

    overlay.hidden = true;
    overlay.style.display = 'none';
    const gmOverlay = document.getElementById(GROUP_MGR_OVERLAY_ID);
    if (gmOverlay instanceof HTMLElement) {
        gmOverlay.hidden = true;
        gmOverlay.style.display = 'none';
    }
    _managerMinimized = true;
    syncRestorePill();
}

// WKWebView may discard the covered chat backing store. Invalidate only its paint,
// without scrolling, changing geometry or leaving a compositing hint behind.
function wakeHostChatAfterManagerClose(overlay) {
    const nav = globalThis.navigator;
    const ios = /iPhone|iPad|iPod/i.test(nav?.userAgent || '')
        || (/Mac/i.test(nav?.platform || '') && nav?.maxTouchPoints > 1);
    if (!ios && !globalThis.__TAURITAVERN_HOST__
        && !overlay.hasAttribute('data-tt-mobile-surface')) return;
    globalThis.requestAnimationFrame?.(() => {
        // A rapid reopen covers the host again; do not touch it in that case.
        if (document.getElementById(MANAGER_OVERLAY_ID)) return;
        const chat = document.getElementById('chat') || document.getElementById('sheld');
        if (!chat?.isConnected) return;
        const value = chat.style.getPropertyValue('transform');
        const priority = chat.style.getPropertyPriority('transform');
        const top = chat.scrollTop;
        const left = chat.scrollLeft;
        chat.style.setProperty('transform', `${value && value !== 'none' ? value : ''} translateZ(0)`, 'important');
        // Commit the temporary layer before restoring it, all within one frame.
        void chat.offsetHeight;
        if (value) chat.style.setProperty('transform', value, priority);
        else chat.style.removeProperty('transform');
        if (chat.scrollTop !== top) chat.scrollTop = top;
        if (chat.scrollLeft !== left) chat.scrollLeft = left;
    });
}

let titleFrame = null;
let titleFrameIsTimeout = false;
function commitTitleMode() {
    if (titleFrame === null) return;
    if (titleFrameIsTimeout) clearTimeout(titleFrame);
    else globalThis.cancelAnimationFrame?.(titleFrame);
    titleFrame = null;
    titleFrameIsTimeout = false;
    void _callbacks?.onMutation({ save: true, titleModeOnly: true });
}

function closeManagerModal() {
    commitTitleMode();
    flushHostScrollGuard();
    cancelBatchSelectionDomSync();
    _managerRowQueue.reset();
    if (typeof clearGroupRows === 'function') clearGroupRows();
    window.removeEventListener(ENTRY_GROUPING_STATE_CHANGED, syncPreviewEntryGrouping);
    _managerMinimized = false;
    // WHY: phones never mount the restore pill, so syncRestorePill cannot release these
    // snapshots. Drop the detached list references and pending debounce before removing the DOM.
    _minimizedScrollSnapshots = [];
    clearTimeout(_mgrSearchTimer);
    _mgrSearchTimer = null;
    syncRestorePill();
    closeFloatingGroupManager();
    _lastRenderedSearchQuery = _searchQuery;
    destroyAllPreviewControllers();
    closeSubModal({ all: true, requestProtected: true });
    cancelManagerInlineEntrySearch();
    closeGroupVisibilityPopover();
    _lastModalListSig = null;
    _batchMode = false;
    _batchSelected.clear();
    if (typeof _batchSelectedEmptyGroups !== 'undefined') _batchSelectedEmptyGroups.clear();
    _renderedGroupBooksMap.clear();
    _previewCache.clear();
    _hasPendingPinResort = false;
    _hasPendingDeferredListRender = false;
    _lastRenderedSearchQuery = '';
    const overlay = document.getElementById(MANAGER_OVERLAY_ID);
    if (overlay) {
        // Each cleanup must run even if its sibling fails; removal is unconditional.
        try {
            cleanupOverlayWindowControls(overlay);
        } finally {
            try {
                overlay._wboRestorePillSyncCleanup?.();
            } finally {
                overlay.remove();
                wakeHostChatAfterManagerClose(overlay);
            }
        }
    }
}

/**
 * Open the standalone Group Manager modal (zero space occupied in `#WorldInfo` when closed!).
 */
function readManagerHostBars(viewportHeight) {
    const readBar = (selectors, isAtEdge) => {
        for (const selector of selectors) {
            const element = document.querySelector(selector);
            if (!element) continue;
            const rect = element.getBoundingClientRect();
            if (!rect.width || !rect.height || !isAtEdge(rect)) continue;
            const style = getComputedStyle(element);
            if (style.visibility === 'visible' && Number(style.opacity) !== 0) return rect;
        }
        return null;
    };
    const middle = viewportHeight / 2;
    const top = readBar(['#top-bar', '#top-settings-holder'], (rect) => rect.bottom > 0 && rect.bottom < middle);
    const composer = readBar(['#form_sheld', '#send_form'], (rect) => rect.top > middle && rect.top < viewportHeight);
    return {
        top: top ? Math.ceil(top.bottom) + 6 : null,
        bottom: composer ? Math.floor(composer.top) - 28 : null,
    };
}

function getManagerOpeningBox(area, hostBars, minHeight) {
    const top = Math.max(area.top, hostBars?.top ?? area.top);
    const bottom = Math.min(area.bottom, hostBars?.bottom ?? area.bottom);
    const fitsAboveComposer = bottom - area.top >= minHeight;
    const preferredTop = bottom - top >= minHeight ? top : area.top;
    const sideGap = Math.min(Math.max(area.left, area.viewportWidth - area.right), Math.floor(area.viewportWidth / 4));
    return {
        left: sideGap,
        top: fitsAboveComposer ? preferredTop : area.top,
        width: area.viewportWidth - sideGap * 2,
        height: fitsAboveComposer ? bottom - preferredTop : area.bottom - area.top,
    };
}

function openManagerModal() {
    if (!_callbacks) return;
    window.addEventListener(ENTRY_GROUPING_STATE_CHANGED, syncPreviewEntryGrouping);
    const triggerPanelCatchupScanIfNeeded = () => {
        const curSettings = _callbacks?.getState?.()?.settings;
        if (!curSettings || curSettings.autoScanNewCharacters === false) return;
        const unscanned = findUnscannedShallowCharacters(
            getCharactersInMemory(),
            curSettings.cachedCharBindings,
        );
        if (unscanned.length > 0) {
            void _callbacks.onMutation({ save: false, uiOnly: true, catchupScan: true });
        }
    };
    if (document.getElementById(MANAGER_OVERLAY_ID)) {
        restoreManagerModal();
        if (_hasPendingPinResort) {
            _hasPendingPinResort = false;
            void _callbacks.onMutation({ save: false });
        } else {
            refreshManagerModalContent();
        }
        triggerPanelCatchupScanIfNeeded();
        return;
    }

    _lastModalListSig = null;
    _hasPendingPinResort = false;
    sweepStaleTapLayers();
    const overlay = document.createElement('div');
    overlay.id = MANAGER_OVERLAY_ID;
    overlay.className = 'wbo-modal-overlay wbo-floating-overlay';
    applyTauriSurface(overlay, 'backdrop');
    // WHY: This full-viewport container must stay transparent even when host styles color backdrops.
    overlay.style.setProperty('background', 'transparent', 'important');

    const modal = document.createElement('div');
    modal.className = 'wbo-modal wbo-manager-modal';
    applyThemeClass(modal);
    modal.dataset.wboMainPanelFont = _callbacks.getState()?.settings?.mainPanelFont || 'follow';
    applyTauriSurface(modal, 'fullscreen-window');
    const desktopHeight = stableWindowHeight(Math.max(globalThis.innerHeight || 0, 560), 0.84, 720);
    modal.style.setProperty('--wbo-stable-h', `${desktopHeight}px`);
    // WHY: Seed the checked state before geometry reads; opening must not animate a false off state.
    const showCharBooks = Boolean(_callbacks.getState()?.settings?.showCharBooks);
    modal.innerHTML = `<div class="wbo-mgr-window-scroll">
        <div class="wbo-modal-header wbo-draggable-header">
            <div class="wbo-modal-header-top">
                <span class="wbo-modal-title"><span class="wbo-manager-title-mark" aria-hidden="true"><i class="fa-solid fa-book-open"></i></span>世界书分组管理</span>
                <div class="wbo-modal-header-actions">
                    <span class="wbo-mgr-header-divider" aria-hidden="true"></span>
                    <button type="button" class="wbo-icon-btn wbo-modal-settings-btn" data-action="open-settings-modal" title="显示与行为设置" aria-label="设置">
                        <i class="fa-solid fa-gear"></i>
                    </button>
                    <button type="button" class="wbo-icon-btn wbo-mgr-floating-tools-btn" id="wbo-mgr-floating-tools-btn" aria-label="工具箱" aria-controls="wbo-mgr-floating-tools" aria-expanded="false" title="工具箱：展开或收起搜索与分组工具">
                        <i class="fa-solid fa-toolbox" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="wbo-icon-btn wbo-modal-fullscreen-btn" data-wbo-fullscreen-btn="manager" title="还原窗口后可移动和调整大小">
                        <i class="fa-solid fa-compress" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="wbo-icon-btn wbo-modal-close" aria-label="关闭" title="关闭">
                        ${CLOSE_SVG}
                    </button>
                </div>
            </div>
            <div class="wbo-mgr-header-tools">
                <button type="button" class="wbo-tool-btn" data-header-tool="organize" data-action="open-ai-organize" title="本地一键整理 / AI 智能整理" data-wbo-surface="mgr-tool-btn">
                    <i class="fa-solid fa-wand-magic-sparkles"></i>
                    <span>整理</span>
                </button>
                <button type="button" class="wbo-tool-btn" id="wbo-mgr-combo-btn" data-header-tool="combo" data-action="open-combos-modal" title="选择全局书并保存为组合" data-wbo-surface="mgr-tool-btn">
                    <i class="fa-solid fa-bookmark"></i>
                    <span id="wbo-mgr-combo-label">组合</span>
                </button>
                <button type="button" class="wbo-tool-btn" id="wbo-mgr-scan-btn" data-header-tool="scan" data-action="open-scan-modal" title="扫描角色书" data-wbo-surface="mgr-tool-btn">
                    <i class="fa-solid fa-arrows-rotate"></i>
                    <span id="wbo-mgr-scan-label">扫描</span>
                    <span id="wbo-mgr-scan-badge" class="wbo-tool-badge" hidden></span>
                </button>
                <button type="button" class="wbo-tool-btn" id="wbo-mgr-dedup-btn" data-header-tool="dedup" data-action="open-dedup-modal" title="重复世界书检测与安全清理" data-wbo-surface="mgr-tool-btn">
                    <i class="fa-solid fa-copy"></i>
                    <span>去重</span>
                </button>
                <button type="button" class="wbo-tool-btn" id="wbo-mgr-stitch-btn" data-header-tool="stitch" data-action="open-stitch-modal" title="世界书与预设双栏互缝工作台" data-wbo-surface="mgr-tool-btn">
                    <i class="fa-solid fa-code-compare"></i>
                    <span>缝合</span>
                </button>
                <div class="wbo-mgr-tools-menu-wrap">
                    <button type="button" class="wbo-tool-btn wbo-mgr-tools-menu-trigger" data-action="toggle-manager-tools" title="打开工具菜单" aria-haspopup="menu" aria-controls="wbo-mgr-tools-menu" aria-expanded="false" data-wbo-surface="mgr-tool-btn">
                        <i class="fa-solid fa-wrench" aria-hidden="true"></i>
                        <span>工具</span>
                    </button>
                    <div class="wbo-mgr-tools-menu" id="wbo-mgr-tools-menu" role="menu" aria-label="工具" hidden>
                        <div class="wbo-mgr-tools-menu-items" id="wbo-mgr-tools-menu-items">
                            <button type="button" class="wbo-tool-btn" id="wbo-mgr-batch-import-btn" data-header-tool="import" data-action="batch-import" role="menuitem" title="批量导入世界书" data-wbo-surface="mgr-tool-btn">
                                <i class="fa-solid fa-file-import" aria-hidden="true"></i>
                                <span>导入</span>
                            </button>
                            <button type="button" class="wbo-tool-btn" id="wbo-mgr-batch-export-btn" data-header-tool="export" data-action="start-batch-export" role="menuitem" title="进入批量勾选模式并导出选中的世界书" data-wbo-surface="mgr-tool-btn">
                                <i class="fa-solid fa-file-export" aria-hidden="true"></i>
                                <span>导出</span>
                            </button>
                            <button type="button" class="wbo-tool-btn" id="wbo-mgr-export-all-btn" data-header-tool="export-all" data-action="export-all-worldbooks" role="menuitem" title="一键导出全部世界书（超限时自动分卷打包）" data-wbo-surface="mgr-tool-btn">
                                <i class="fa-solid fa-box-archive" aria-hidden="true"></i>
                                <span>导出全部</span>
                            </button>
                            <button type="button" class="wbo-tool-btn" id="wbo-mgr-token-btn" data-header-tool="token" data-action="open-token-inspector" role="menuitem" title="按需查看当前世界书与条目的 Token 占用并快速开关" data-wbo-surface="mgr-tool-btn">
                                ${wboIcon('bar-chart-3', 13)}
                                <span>占用</span>
                            </button>
                            <button type="button" class="wbo-tool-btn" id="wbo-mgr-entry-groups-btn" data-header-tool="entry-groups" data-action="open-entry-groups" role="menuitem" title="按世界书查看与管理条目分组" data-wbo-surface="mgr-tool-btn">
                                <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
                                <span>条目分组</span>
                            </button>
                            <button type="button" class="wbo-tool-btn" id="wbo-mgr-favorite-library-btn" data-header-tool="favorite-library" data-action="open-favorite-library" role="menuitem" title="浏览已收藏的常用条目并直接写入目标世界书" data-wbo-surface="mgr-tool-btn">
                                ${wboIcon('star', 13)}
                                <span>条目收藏库</span>
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
        <div class="wbo-mgr-subbar">
            <div class="wbo-mgr-groupbar" id="wbo-mgr-groupbar">
                <div class="wbo-pills-rail">
                    <div class="wbo-pills" id="wbo-mgr-pills"></div>
                    <button type="button" class="wbo-pill-expand-btn" id="wbo-mgr-pills-expand" data-action="toggle-pills-expand" title="展开查看全部分组" aria-controls="wbo-mgr-pills" aria-expanded="false" hidden>
                        <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
                    </button>
                </div>
                <div class="wbo-mgr-group-actions">
                    <button type="button" class="wbo-tool-btn" id="wbo-mgr-list-create-btn" data-action="create-group" title="新建自定义分组" data-wbo-surface="mgr-tool-btn">
                        <i class="fa-solid fa-folder-plus"></i>
                        <span>新建分组</span>
                    </button>
                    <button type="button" class="wbo-tool-btn" id="wbo-mgr-manage-groups-btn" data-action="open-manage-groups" title="集中查看、排序、合并或批量删除分组" data-wbo-surface="mgr-tool-btn">
                        <i class="fa-solid fa-sliders"></i>
                        <span>管理分组</span>
                    </button>
                </div>
            </div>
            <div class="wbo-mgr-listbar">
                <div class="wbo-mgr-search-row">
                    <div class="wbo-search-wrap">
                        <i class="fa-solid fa-magnifying-glass"></i>
                        <input type="search" class="wbo-search-input" id="wbo-mgr-search-input" value="${esc(_searchQuery)}" placeholder="搜索世界书 / 角色名..." autocomplete="off" spellcheck="false">
                    </div>
                    <button type="button" class="wbo-tool-btn" id="wbo-mgr-entry-go-btn" data-action="run-inline-entry-search" title="按当前关键词搜索条目内容" hidden data-wbo-surface="mgr-tool-btn">
                        <i class="fa-solid fa-magnifying-glass"></i>
                        <span id="wbo-mgr-entry-go-label">搜索</span>
                    </button>
                    <button type="button" class="wbo-tool-btn wbo-search-opts-btn" id="wbo-mgr-search-opts-btn" data-action="open-mgr-search-opts" title="设置搜索范围（世界书名 / 角色名 / 条目内容 / 空格多词）" data-wbo-surface="mgr-tool-btn">
                        <i class="fa-solid fa-sliders"></i>
                    </button>
                </div>
                <div class="wbo-mgr-list-tools">
                    <label class="wbo-tool-switch" title="开启后显示角色卡世界书，关闭则隐藏">
                        <input type="checkbox" class="wbo-show-char-checkbox" id="wbo-mgr-show-char"${showCharBooks ? ' checked' : ''}>
                        <span class="wbo-switch-track" aria-hidden="true"></span>
                        <span id="wbo-mgr-char-label">角色书 0</span>
                    </label>
                    <button type="button" class="wbo-tool-btn" id="wbo-mgr-batch-btn" data-action="toggle-batch-mode" title="批量勾选世界书移入分组、解除分组或删除" data-wbo-surface="mgr-tool-btn">
                        <i class="fa-solid fa-list-check"></i>
                        <span>批量</span>
                    </button>
                </div>
            </div>
            <div class="wbo-es-history-row wbo-mgr-hist-row" id="wbo-mgr-hist-row" hidden></div>
            <div class="wbo-mgr-scan-prompt" id="wbo-mgr-scan-prompt" hidden></div>
        </div>
        <div class="wbo-mgr-es-box" id="wbo-mgr-es-box" hidden></div>
        <div class="wbo-batch-bar" id="wbo-batch-bar" hidden>
            <div class="wbo-batch-bar-top">
                <span class="wbo-batch-count" id="wbo-batch-count">已选 0 本</span>
                <div class="wbo-batch-top-actions">
                    <button type="button" class="wbo-link-btn" id="wbo-batch-toggle-all" data-action="batch-toggle-visible">全选 (0)</button>
                    <button type="button" class="wbo-link-btn wbo-batch-done-btn" data-action="toggle-batch-mode">退出多选</button>
                </div>
            </div>
            <div class="wbo-batch-bar-actions">
                <button type="button" class="wbo-btn wbo-btn-soft-primary" id="wbo-batch-move-btn" data-action="batch-move" disabled>移入分组</button>
                <button type="button" class="wbo-btn" id="wbo-batch-ungroup-btn" data-action="batch-ungroup" disabled title="解除选中世界书的自定义分组，恢复到未分组">解除分组</button>
                <button type="button" class="wbo-btn" id="wbo-batch-compare-pair-btn" data-action="batch-compare-pair" hidden>对比差异</button>
                <button type="button" class="wbo-btn wbo-btn-soft-primary" id="wbo-batch-stitch-pair-btn" data-action="batch-stitch-pair" hidden>双栏缝合</button>
                <button type="button" class="wbo-btn" id="wbo-batch-export-btn" data-action="batch-export" disabled>导出选中</button>
                <button type="button" class="wbo-btn wbo-btn-danger-ghost is-armed" data-wbo-danger-role="batch-primary" id="wbo-batch-del-btn" data-action="batch-delete" disabled>删除选中</button>
            </div>
        </div>
        <input type="file" id="wbo-batch-import-input" multiple accept=".json,.zip,application/json,application/zip" hidden>
        <div class="wbo-groups-list wbo-mgr-list" id="wbo-mgr-groups-list" title="拖动分组或世界书可调整顺序与归组"></div>
    </div><div class="wbo-mgr-floating-tools" id="wbo-mgr-floating-tools" role="region" aria-label="世界书工具" hidden></div>`;

    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    // WHY: do not wait for the first pointerdown to raise the panel — a host layer above 9990 would
    // swallow that very tap and leave the panel self-locked under it.
    bringOverlayToFront(overlay);
    _managerMinimized = false;
    syncRestorePill();
    if (!overlay._wboRestorePillSyncBound) {
        overlay._wboRestorePillSyncBound = true;
        const onVisibility = () => {
            if (document.hidden) {
                // WHY: Release cached worldbook entry previews when switching away from TauriTavern
                // so iOS/Android WebView background memory stays low and avoids white-screen kills.
                _previewCache.clear();
                return;
            }
            syncRestorePill();
        };
        document.addEventListener('visibilitychange', onVisibility);
        const observer = new MutationObserver(() => {
            if (!document.hidden) syncRestorePill();
        });
        observer.observe(overlay, { attributes: true, attributeFilter: ['hidden', 'style', 'class'] });
        overlay._wboRestorePillSyncCleanup = () => {
            document.removeEventListener('visibilitychange', onVisibility);
            observer.disconnect();
        };
    }

    // Isolate modal events from SillyTavern's unpinned-drawer auto-closer, and close ONLY via the `×` button!
    bindDrawerSafeBubbleGuard(modal);
    modal.addEventListener('pointerdown', () => bringOverlayToFront(overlay), true);
    // 打开弹窗只量一次（AGENTS §23）：把同一份 rect 喂给"定位"和"自适应标记"，
    // 之前这两处各自 getBoundingClientRect() 一次，中间还夹着 style 写 → 两次强制布局。
    const measuredAtOpen = measureModalGeometry(modal);
    const cleanupWinCtrl = attachModalWindowControls(modal, modal.querySelector('.wbo-modal-header'), {
        desktopWindowId: 'manager',
        initialMobileBox: (safeArea) => getManagerOpeningBox(safeArea, readManagerHostBars(safeArea.viewportHeight), 250),
        measured: measuredAtOpen,
    });
    // 之前这一行把 `applyPanelAdaptiveFlags` 的返回值丢掉了（AGENTS §21）：
    // 它内部挂了一条 window.resize，于是每开一次主管理器就多一条，实测 13 → 14 → 16 从不回落。
    const cleanupAdaptive = applyPanelAdaptiveFlags(modal, { measured: measuredAtOpen });
    const closeFloatingTools = bindFloatingManagerTools(modal);
    const syncPillsOnResize = createManagerPillsResizeSync(() => {
        if (overlay.isConnected) syncManagerPillsExpansion(overlay, _callbacks?.getState()?.settings?.groupPanelExpanded);
    });
    const pillsResizeObserver = typeof globalThis.ResizeObserver === 'function'
        ? new globalThis.ResizeObserver(syncPillsOnResize)
        : null;
    pillsResizeObserver?.observe(modal.querySelector('#wbo-mgr-pills'));
    _modalWindowCleanupMap.set(modal, () => {
        pillsResizeObserver?.disconnect();
        syncPillsOnResize.dispose();
        cleanupAdaptive?.();
        closeFloatingTools.dispose();
        cleanupWinCtrl();
    });
    modal.querySelector('.wbo-modal-close')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (hasAnyDirtyPreviewEditor()) {
            void confirmDiscardDirtyPreviewEditors('关闭管理器').then((ok) => {
                if (ok) closeManagerModal();
            });
            return;
        }
        closeManagerModal();
    });

    const applyManagerSearchChange = (nextQuery, { searchInputEl = null, triggerEntrySearch = false } = {}) => {
        if (hasAnyDirtyPreviewEditor() && nextQuery !== _lastRenderedSearchQuery) {
            void confirmDiscardDirtyPreviewEditors('搜索筛选').then((ok) => {
                if (!modal.isConnected) return;
                if (!ok) {
                    _searchQuery = _lastRenderedSearchQuery;
                    if (searchInputEl instanceof HTMLInputElement) searchInputEl.value = _lastRenderedSearchQuery;
                    return;
                }
                _searchQuery = nextQuery;
                if (searchInputEl instanceof HTMLInputElement) searchInputEl.value = nextQuery;
                if (!_searchQuery.trim()) clearManagerInlineEntryResults();
                renderManagerGroupsListOnly();
                if (triggerEntrySearch) void runManagerInlineEntrySearch();
            });
            return;
        }
        _searchQuery = nextQuery;
        if (!_searchQuery.trim()) clearManagerInlineEntryResults();
        renderManagerGroupsListOnly();
        if (triggerEntrySearch) void runManagerInlineEntrySearch();
    };

    // IME-safe debounced search input inside modal (smooth even with 500+ worldbooks)
    const searchInput = modal.querySelector('#wbo-mgr-search-input');
    if (searchInput instanceof HTMLInputElement) {
        searchInput.addEventListener('compositionstart', () => { _isComposing = true; });
        searchInput.addEventListener('compositionend', () => {
            _isComposing = false;
            clearTimeout(_mgrSearchTimer);
            applyManagerSearchChange(searchInput.value, { searchInputEl: searchInput });
        });
        searchInput.addEventListener('input', () => {
            if (_isComposing) return;
            const val = searchInput.value;
            if (!hasAnyDirtyPreviewEditor()) {
                _searchQuery = val;
                if (!val.trim()) clearManagerInlineEntryResults();
            }
            clearTimeout(_mgrSearchTimer);
            _mgrSearchTimer = setTimeout(() => {
                applyManagerSearchChange(searchInput.value, { searchInputEl: searchInput });
            }, 80);
        });
        searchInput.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229 || _isComposing) return;
            if (ev.key === 'Enter') {
                closeFloatingTools();
                const curSettings = _callbacks?.getState?.()?.settings;
                if (curSettings?.mgrSearchInEntries) {
                    ev.preventDefault();
                    void runManagerInlineEntrySearch();
                }
            }
        });
    }

    modal.querySelector('#wbo-mgr-hist-row')?.addEventListener('click', (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target || !_callbacks) return;
        const { settings } = _callbacks.getState();
        if (target.closest('#wbo-mgr-hist-clear')) {
            settings.entrySearchHistory = [];
            syncManagerSearchBarUi();
            void _callbacks.onMutation({ save: true, uiOnly: true });
            return;
        }
        const delBtn = target.closest('[data-mgr-hist-del]');
        if (delBtn) {
            const term = delBtn.getAttribute('data-mgr-hist-del') || '';
            settings.entrySearchHistory = (settings.entrySearchHistory || []).filter((x) => x !== term);
            syncManagerSearchBarUi();
            void _callbacks.onMutation({ save: true, uiOnly: true });
            return;
        }
        const pickBtn = target.closest('[data-mgr-hist-pick]');
        if (pickBtn) {
            const term = pickBtn.getAttribute('data-mgr-hist-pick') || '';
            applyManagerSearchChange(term, {
                searchInputEl: searchInput instanceof HTMLInputElement ? searchInput : null,
                triggerEntrySearch: Boolean(settings.mgrSearchInEntries),
            });
        }
    });

    modal.querySelector('#wbo-mgr-es-box')?.addEventListener('click', (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        if (target.closest('[data-mgr-es-clear]')) {
            clearManagerInlineEntryResults();
            return;
        }
        const inPluginBtn = target.closest('[data-es-inplugin]');
        if (inPluginBtn) {
            ev.preventDefault();
            ev.stopPropagation();
            const worldName = inPluginBtn.getAttribute('data-es-inplugin');
            const uid = inPluginBtn.getAttribute('data-es-uid');
            if (!worldName) return;
            const meta = _callbacks?.getState?.()?.classification?.byName?.get(worldName)
                || { realName: worldName, primaryTitle: worldName };
            openBookEntryBrowserModal(meta, { initialUid: uid || null });
            return;
        }
        const openBtn = target.closest('[data-es-open]');
        if (openBtn) {
            ev.preventDefault();
            ev.stopPropagation();
            const worldName = openBtn.getAttribute('data-es-open');
            const uid = openBtn.getAttribute('data-es-uid');
            if (!worldName) return;
            if (hasAnyDirtyPreviewEditor()) {
                void confirmDiscardDirtyPreviewEditors('打开原生编辑器').then((ok) => {
                    if (!ok) return;
                    cancelManagerInlineEntrySearch();
                    closePanelsThenOpenNative(worldName, { focusUid: uid || null, closeManagerModalFn: closeManagerModal });
                });
                return;
            }
            cancelManagerInlineEntrySearch();
            closePanelsThenOpenNative(worldName, { focusUid: uid || null, closeManagerModalFn: closeManagerModal });
        }
    });

    modal.querySelector('#wbo-mgr-show-char')?.addEventListener('change', async (ev) => {
        const cb = ev.currentTarget;
        if (!(cb instanceof HTMLInputElement)) return;
        if (hasAnyDirtyPreviewEditor() && !(await confirmDiscardDirtyPreviewEditors('切换角色书显示'))) {
            cb.checked = !cb.checked;
            return;
        }
        const { settings } = _callbacks.getState();
        // 总开关：排除列表一起改，否则小人图标按列表算，会和这个复选自相矛盾。
        if (!writeGroupVisibility(settings, { type: 'shared-character', scope: 'global', excluded: !cb.checked }).changedScopes.length) return;
        if (!settings.showCharBooks && settings.activeFilterGroupId === SPECIAL_GROUPS.CHARACTER) {
            settings.activeFilterGroupId = SPECIAL_GROUPS.DEFAULT;
        }
        if (settings.showCharBooks) {
            settings.charGroupCollapsed = false;
            promoteSectionToTop(settings, SPECIAL_GROUPS.CHARACTER);
        }
        await _callbacks.onMutation({ save: true, charToggleOnly: true });
    });

    // Smooth horizontal wheel scroll on the single-row group pill strip (disabled when expanded to multi-row)
    const pillsRow = modal.querySelector('#wbo-mgr-pills');
    if (pillsRow instanceof HTMLElement) {
        pillsRow.addEventListener('wheel', (ev) => {
            if (!pillsRow.classList.contains('is-expanded') && Math.abs(ev.deltaY) > Math.abs(ev.deltaX) && pillsRow.scrollWidth > pillsRow.clientWidth) {
                ev.preventDefault();
                pillsRow.scrollLeft += ev.deltaY;
            }
        }, { passive: false });
    }

    // Drag & Drop inside Group Manager:
    // 1. Drag any `.wbo-book-row` (collapsed OR with expanded `.wbo-book-preview`!) onto another `.wbo-book-row`
    //    in the same group to reorder (`bookOrders`), or onto any `.wbo-group` / `.wbo-pill` to move groups
    //    (in batch mode, dragging a checked book moves ALL checked books together!).
    // 2. Drag any `.wbo-group-header` onto another `.wbo-group` to reorder sections!
    /** @type {{ type: 'book', bookNames: string[], sourceGroupId: string } | { type: 'group', groupId: string } | null} */
    let dragState = null;

    let _hostDragGuardCleanup = null;
    const removeHostDragGuard = () => {
        if (typeof _hostDragGuardCleanup === 'function') {
            try { _hostDragGuardCleanup(); } catch { /* ignore */ }
            _hostDragGuardCleanup = null;
        }
        endBookDrag(document);
    };
    const installHostDragGuard = (bookNames, sourceGroupId) => {
        removeHostDragGuard();
        beginBookDrag(document, bookNames);
        // Block SillyTavern's document/window file-drop white overlay while dragging books between plugin modals
        const onHostDrag = (ev) => {
            const t = ev.target instanceof Element ? ev.target : null;
            if (t?.closest?.('.wbo-manager-modal, .wbo-stitch-modal')) return;
            ev.preventDefault();
            ev.stopPropagation();
        };
        const onHostDragEnd = () => removeHostDragGuard();
        window.addEventListener('dragenter', onHostDrag, true);
        window.addEventListener('dragover', onHostDrag, true);
        window.addEventListener('drop', onHostDrag, true);
        window.addEventListener('dragend', onHostDragEnd, true);
        _hostDragGuardCleanup = () => {
            window.removeEventListener('dragenter', onHostDrag, true);
            window.removeEventListener('dragover', onHostDrag, true);
            window.removeEventListener('drop', onHostDrag, true);
            window.removeEventListener('dragend', onHostDragEnd, true);
        };
    };

    const clearDropHighlights = () => {
        removeHostDragGuard();
        modal.classList.remove('is-book-dragging');
        modal.querySelectorAll('.wbo-drop-target, .wbo-drop-before, .wbo-drop-after, .is-dragging').forEach((el) => {
            el.classList.remove('wbo-drop-target', 'wbo-drop-before', 'wbo-drop-after', 'is-dragging');
        });
    };

    const clearTempDraggable = () => {
        modal.querySelectorAll('#wbo-mgr-groups-list [draggable="true"]').forEach((el) => {
            el.removeAttribute('draggable');
        });
    };

    let lastNonMousePointerAt = 0;
    const enableHandleDraggable = (ev) => {
        if (ev.type === 'pointerdown' && ev.pointerType && ev.pointerType !== 'mouse') {
            lastNonMousePointerAt = Date.now();
            return;
        }
        if (ev.type === 'mousedown' && (ev.sourceCapabilities?.firesTouchEvents || (Date.now() - lastNonMousePointerAt < 800))) {
            return;
        }
        if (ev.pointerType && ev.pointerType !== 'mouse') return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        if (target.closest('.wbo-book-preview')) return;
        const bookHandle = target.closest('.wbo-drag-handle');
        if (bookHandle) {
            const bookRow = bookHandle.closest('.wbo-book-row[data-book]');
            if (bookRow) bookRow.setAttribute('draggable', 'true');
            return;
        }
        const bookRowMain = target.closest('.wbo-book-main');
        if (bookRowMain && !target.closest('button, input, select, textarea, a, label, .wbo-book-actions')) {
            const bookRow = bookRowMain.closest('.wbo-book-row[data-book]');
            if (bookRow) bookRow.setAttribute('draggable', 'true');
            return;
        }
        const groupHandle = target.closest('.wbo-group-drag-handle');
        if (groupHandle) {
            const groupHeader = groupHandle.closest('.wbo-group-header[data-drag-group-id]');
            if (groupHeader) groupHeader.setAttribute('draggable', 'true');
            return;
        }
    };
    modal.addEventListener('pointerdown', enableHandleDraggable, true);
    modal.addEventListener('mousedown', enableHandleDraggable, true);
    modal.addEventListener('pointerup', clearTempDraggable, true);
    modal.addEventListener('mouseup', clearTempDraggable, true);

    const startManagerDrag = (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        if (target.closest('.wbo-book-preview')) return;

        const bookRow = target.closest('.wbo-book-row[data-book]');
        if (bookRow instanceof HTMLElement) {
            const bookName = bookRow.getAttribute('data-book');
            if (!bookName) return;
            const sourceGroupId = bookRow.closest('.wbo-group[data-group-id]')?.getAttribute('data-group-id') || '';
            const bookNames = (_batchMode && _batchSelected.has(bookName) && _batchSelected.size > 1)
                ? [..._batchSelected]
                : [bookName];
            dragState = { type: 'book', bookNames, sourceGroupId };
            installHostDragGuard(bookNames, sourceGroupId);
            modal.classList.add('is-book-dragging');
            if (ev.dataTransfer) {
                ev.dataTransfer.effectAllowed = 'copyMove';
                ev.dataTransfer.setData('text/plain', bookNames.join('\n'));
                try {
                    ev.dataTransfer.setData('application/x-wbo-books', JSON.stringify(bookNames));
                } catch { /* ignore */ }
                try {
                    ev.dataTransfer.setDragImage?.(bookRow, 20, 16);
                } catch { /* ignore */ }
            }
            if (bookNames.length > 1) {
                const nameSet = new Set(bookNames);
                modal.querySelectorAll('#wbo-mgr-groups-list .wbo-book-row[data-book]').forEach((r) => {
                    if (nameSet.has(r.getAttribute('data-book') || '')) r.classList.add('is-dragging');
                });
            } else {
                bookRow.classList.add('is-dragging');
            }
            return;
        }

        const groupHeader = target.closest('.wbo-group-header[data-drag-group-id]');
        if (groupHeader instanceof HTMLElement) {
            const groupId = groupHeader.getAttribute('data-drag-group-id');
            if (!groupId) return;
            dragState = { type: 'group', groupId };
            if (ev.dataTransfer) {
                ev.dataTransfer.effectAllowed = 'move';
                ev.dataTransfer.setData('text/plain', groupId);
            }
            groupHeader.closest('.wbo-group')?.classList.add('is-dragging');
        }
    };

    const updateManagerDrag = (ev) => {
        if (!dragState) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;

        modal.querySelectorAll('.wbo-drop-target, .wbo-drop-before, .wbo-drop-after').forEach((el) => {
            el.classList.remove('wbo-drop-target', 'wbo-drop-before', 'wbo-drop-after');
        });
        if (dragState.type === 'book') {
            const dropPill = target.closest('.wbo-pill[data-group-id]');
            const pillGid = dropPill?.getAttribute('data-group-id');
            const validPill = dropPill && pillGid && pillGid !== SPECIAL_GROUPS.DEFAULT && pillGid !== SPECIAL_GROUPS.ALL && pillGid !== SPECIAL_GROUPS.PINNED
                ? dropPill
                : null;
            if (validPill) {
                ev.preventDefault();
                if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
                modal.querySelectorAll('.wbo-drop-before, .wbo-drop-after').forEach((el) => el.classList.remove('wbo-drop-before', 'wbo-drop-after'));
                if (!validPill.classList.contains('wbo-drop-target')) {
                    modal.querySelectorAll('.wbo-drop-target').forEach((el) => el.classList.remove('wbo-drop-target'));
                    validPill.classList.add('wbo-drop-target');
                }
                return;
            }

            const targetBookRow = target.closest('.wbo-book-row[data-book]');
            const targetBookItem = targetBookRow?.closest('.wbo-book-item[data-book]') || target.closest('.wbo-book-item[data-book]');
            const targetGroup = target.closest('.wbo-group[data-group-id]');
            const targetGid = targetGroup?.getAttribute('data-group-id') || '';
            if (targetGid === ACTIVE_GLOBAL_SECTION_ID) return;

            if (
                targetBookItem instanceof HTMLElement &&
                targetGid &&
                targetGid === dragState.sourceGroupId &&
                targetGid !== SPECIAL_GROUPS.PINNED &&
                dragState.bookNames.length === 1 &&
                targetBookItem.getAttribute('data-book') !== dragState.bookNames[0]
            ) {
                ev.preventDefault();
                if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
                modal.querySelectorAll('.wbo-drop-target').forEach((el) => el.classList.remove('wbo-drop-target'));
                const rowRect = (targetBookRow || targetBookItem).getBoundingClientRect();
                const isBefore = ev.clientY < rowRect.top + rowRect.height / 2;
                modal.querySelectorAll('.wbo-drop-before, .wbo-drop-after').forEach((el) => {
                    if (el !== targetBookItem) el.classList.remove('wbo-drop-before', 'wbo-drop-after');
                });
                targetBookItem.classList.toggle('wbo-drop-before', isBefore);
                targetBookItem.classList.toggle('wbo-drop-after', !isBefore);
                return;
            }

            if (targetGroup && targetGid && targetGid !== SPECIAL_GROUPS.PINNED) {
                ev.preventDefault();
                if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
                modal.querySelectorAll('.wbo-drop-before, .wbo-drop-after').forEach((el) => el.classList.remove('wbo-drop-before', 'wbo-drop-after'));
                if (!targetGroup.classList.contains('wbo-drop-target')) {
                    modal.querySelectorAll('.wbo-drop-target').forEach((el) => el.classList.remove('wbo-drop-target'));
                    targetGroup.classList.add('wbo-drop-target');
                }
            }
            return;
        }

        if (dragState.type === 'group') {
            const targetGroup = target.closest('.wbo-group[data-group-id]');
            if (!(targetGroup instanceof HTMLElement)) return;
            const targetHeader = targetGroup.querySelector('.wbo-group-header[data-drag-group-id]');
            const targetId = targetHeader?.getAttribute('data-drag-group-id') || '';
            if (!targetId || targetId === dragState.groupId) return;

            ev.preventDefault();
            if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
            const rect = targetGroup.getBoundingClientRect();
            const isBefore = ev.clientY < rect.top + rect.height / 2;
            modal.querySelectorAll('.wbo-drop-before, .wbo-drop-after').forEach((el) => {
                if (el !== targetGroup) el.classList.remove('wbo-drop-before', 'wbo-drop-after');
            });
            targetGroup.classList.toggle('wbo-drop-before', isBefore);
            targetGroup.classList.toggle('wbo-drop-after', !isBefore);
        }
    };

    const dropManagerDrag = async (ev) => {
        if (!dragState || !_callbacks) return;
        const activeDrag = dragState;
        const target = ev.target instanceof Element ? ev.target : null;
        const { settings, classification } = _callbacks.getState();

        if (activeDrag.type === 'book' && target) {
            const dropPill = target.closest('.wbo-pill[data-group-id]');
            const pillGid = dropPill?.getAttribute('data-group-id');
            const validPillGid = pillGid && pillGid !== SPECIAL_GROUPS.DEFAULT && pillGid !== SPECIAL_GROUPS.ALL && pillGid !== SPECIAL_GROUPS.PINNED ? pillGid : null;
            const dropGroup = target.closest('.wbo-group[data-group-id]');
            const dropGroupId = dropGroup?.getAttribute('data-group-id') || null;
            const targetBookItem = target.closest('.wbo-book-item[data-book]');
            const targetBookName = targetBookItem?.getAttribute('data-book') || '';
            const isSameGroupReorder = Boolean(
                !validPillGid &&
                targetBookItem instanceof HTMLElement &&
                dropGroupId &&
                dropGroupId === activeDrag.sourceGroupId &&
                dropGroupId !== SPECIAL_GROUPS.PINNED &&
                activeDrag.bookNames.length === 1 &&
                targetBookName &&
                targetBookName !== activeDrag.bookNames[0] &&
                (targetBookItem.classList.contains('wbo-drop-before') || targetBookItem.classList.contains('wbo-drop-after')),
            );
            const reorderPos = targetBookItem?.classList.contains('wbo-drop-after') ? 'after' : 'before';

            clearDropHighlights();
            dragState = null;

            if (isSameGroupReorder) {
                ev.preventDefault();
                const draggedBook = activeDrag.bookNames[0];
                const currentOrder = _renderedGroupBooksMap.get(dropGroupId) || [];
                if (reorderBookInGroup(settings, dropGroupId, draggedBook, targetBookName, reorderPos, currentOrder)) {
                    const sec = (classification.orderedSections || []).find((s) => s.id === dropGroupId);
                    if (sec && Array.isArray(sec.books)) {
                        const orderIdx = new Map((settings.bookOrders?.[dropGroupId] || []).map((n, i) => [n, i]));
                        sec.books.sort((a, b) => (orderIdx.get(a.realName) ?? 999999) - (orderIdx.get(b.realName) ?? 999999));
                        _renderedGroupBooksMap.set(dropGroupId, sec.books.map((b) => b.realName));
                    }
                    const bodyEl = dropGroup?.querySelector('.wbo-group-body');
                    const draggedItem = bodyEl?.querySelector(`.wbo-book-item[data-book="${CSS.escape(draggedBook)}"]`);
                    if (bodyEl && draggedItem instanceof HTMLElement && targetBookItem instanceof HTMLElement) {
                        bodyEl.insertBefore(draggedItem, reorderPos === 'after' ? targetBookItem.nextSibling : targetBookItem);
                    }
                    _lastModalListSig = null;
                    await _callbacks.onMutation({ save: true, pinInPlaceOnly: true });
                }
                return;
            }

            const targetGroupId = validPillGid || (dropGroupId && dropGroupId !== SPECIAL_GROUPS.PINNED && dropGroupId !== ACTIVE_GLOBAL_SECTION_ID ? dropGroupId : null);
            if (!targetGroupId) return;

            ev.preventDefault();
            let movedCount = 0;
            let lastTitle = '';
            for (const name of activeDrag.bookNames) {
                const meta = classification.byName.get(name);
                if (meta && assignBookToGroup(settings, meta, targetGroupId)) {
                    movedCount += 1;
                    lastTitle = meta.primaryTitle;
                }
            }
            if (movedCount > 0) {
                if (activeDrag.bookNames.length > 1) {
                    cancelBatchSelectionDomSync();
                    _batchSelected.clear();
                    _batchSelectedEmptyGroups.clear();
                }
                await _callbacks.onMutation({ save: true });
                const targetName = targetGroupId === SPECIAL_GROUPS.UNGROUPED
                    ? '未分组'
                    : targetGroupId === SPECIAL_GROUPS.CHARACTER
                        ? '角色书'
                        : settings.groups.find((g) => g.id === targetGroupId)?.name || '分组';
                const msg = movedCount > 1
                    ? `已将 ${movedCount} 本世界书移入「${targetName}」`
                    : `已将「${lastTitle}」移入「${targetName}」`;
                showToast('success', msg);
            }
            return;
        }

        if (activeDrag.type === 'group' && target) {
            const targetGroup = target.closest('.wbo-group[data-group-id]');
            const targetHeader = targetGroup?.querySelector('.wbo-group-header[data-drag-group-id]');
            const targetId = targetHeader?.getAttribute('data-drag-group-id') || '';
            const pos = targetGroup?.classList.contains('wbo-drop-after') ? 'after' : 'before';
            clearDropHighlights();
            dragState = null;
            if (!targetId || targetId === activeDrag.groupId) return;

            ev.preventDefault();
            if (reorderSection(settings, activeDrag.groupId, targetId, pos)) {
                await _callbacks.onMutation({ save: true });
            }
            return;
        }

        clearDropHighlights();
        dragState = null;
    };

    const cancelManagerDrag = () => {
        clearTempDraggable();
        clearDropHighlights();
        dragState = null;
    };
    // WHY: Prevent internal HTML5 row/group drags from bubbling to SillyTavern's global
    // document/window file-drop listeners, which otherwise flash a white full-page drop mask.
    const stopHostFileDropOverlay = (ev) => {
        if (!dragState) return;
        ev.stopPropagation();
    };
    const stopHostFileDragOver = (ev) => {
        if (!dragState) return;
        ev.preventDefault();
        ev.stopPropagation();
    };
    overlay.addEventListener('dragenter', stopHostFileDropOverlay);
    overlay.addEventListener('dragover', stopHostFileDragOver);
    overlay.addEventListener('dragleave', stopHostFileDropOverlay);
    overlay.addEventListener('drop', stopHostFileDropOverlay);
    modal.addEventListener('dragstart', (ev) => {
        startManagerDrag(ev);
        if (dragState) ev.stopPropagation();
    });
    modal.addEventListener('dragenter', stopHostFileDropOverlay);
    modal.addEventListener('dragover', (ev) => {
        if (dragState) ev.stopPropagation();
        updateManagerDrag(ev);
    });
    modal.addEventListener('drop', (ev) => {
        if (dragState) ev.stopPropagation();
        void dropManagerDrag(ev);
    });
    modal.addEventListener('dragend', (ev) => {
        ev.stopPropagation();
        cancelManagerDrag();
    });
    let cleanupTouchDrag = () => {};
    let touchDragDisposed = false;
    // Diagnostics used by touch dragging must not pull the native graph into cold startup.
    void import('./manager-touch-drag.js').then(({ bindManagerTouchDrag }) => {
        if (!touchDragDisposed && modal.isConnected) cleanupTouchDrag = bindManagerTouchDrag(modal, {
            start: startManagerDrag, over: updateManagerDrag, drop: dropManagerDrag, cancel: cancelManagerDrag,
        });
    }).catch(() => {});

    const readManagerFoldState = (el) => {
        const grp = el?.closest?.('.wbo-group');
        if (grp) {
            return {
                collapsed: grp.classList.contains('is-collapsed'),
                expanded: !grp.classList.contains('is-collapsed'),
                bodyMounted: Boolean(grp.querySelector('.wbo-group-body')),
                connected: grp.isConnected,
            };
        }
        const item = el?.closest?.('.wbo-book-item');
        const preview = item?.querySelector?.('.wbo-book-preview');
        if (preview) {
            return {
                collapsed: preview.hidden,
                expanded: !preview.hidden,
                bodyMounted: Boolean(preview.childElementCount),
                connected: preview.isConnected,
            };
        }
        return null;
    };
    const disposeFoldTrace = attachFoldGestureTrace(modal, {
        panel: 'manager',
        matchTarget: (target) => {
            const grpBtn = target.closest('.wbo-group-toggle[data-action="toggle-group-collapse"]');
            if (grpBtn) return { kind: 'group', el: grpBtn };
            const bookBtn = target.closest('.wbo-book-main[data-action="toggle-book-preview"]');
            if (bookBtn && !_batchMode) return { kind: 'accordion', el: bookBtn };
            return null;
        },
        readDomState: readManagerFoldState,
    });
    const cleanupManager = _modalWindowCleanupMap.get(modal);
    const managerHeaderMenu = bindManagerHeaderMenu(modal);
    _modalWindowCleanupMap.set(modal, () => {
        disposeFoldTrace();
        removeHostDragGuard();
        touchDragDisposed = true;
        cleanupTouchDrag();
        managerHeaderMenu.dispose();
        cleanupManager?.();
    });

    modal.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target || target.tagName === 'BUTTON' || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;
        const mainBtn = target.closest('.wbo-book-main[data-action]');
        if (mainBtn instanceof HTMLElement) {
            ev.preventDefault();
            mainBtn.click();
        }
    });

    modal.addEventListener('click', async (ev) => {
        const hit = ev.target instanceof Element ? ev.target : null;
        const target = hit?.closest('[data-action]') || (_batchMode && hit?.closest('.wbo-book-row'));
        if (!target || !_callbacks) return;

        const action = target.getAttribute('data-action');
        if (_batchMode && (!action || action === 'toggle-book-preview' || action === 'book-shortcut')) {
            const row = target.closest('.wbo-book-row');
            const name = row?.getAttribute('data-book');
            if (!name) return;
            if (_batchSelected.has(name)) _batchSelected.delete(name);
            else _batchSelected.add(name);
            row.classList.toggle('is-batch-selected', _batchSelected.has(name));
            syncBatchBarUi();
            return;
        }
        const { settings, classification } = _callbacks.getState();

        if ((target.closest('#wbo-mgr-floating-tools') || target.closest('#wbo-mgr-tools-menu.is-floating-portal')) && [
            'select-filter', 'create-group', 'open-manage-groups', 'open-ai-organize',
            'open-combos-modal', 'open-scan-modal', 'open-stitch-modal', 'open-dedup-modal', 'toggle-batch-mode', 'run-inline-entry-search',
            'batch-import', 'start-batch-export', 'export-all-worldbooks', 'open-token-inspector', 'open-entry-groups', 'open-favorite-library',
        ].includes(action)) closeFloatingTools();

        switch (action) {
            case 'toggle-manager-tools': {
                managerHeaderMenu.toggle();
                break;
            }
            case 'batch-import': {
                modal.querySelector('#wbo-batch-import-input')?.click();
                break;
            }
            case 'start-batch-export': {
                if (hasAnyDirtyPreviewEditor() && !(await confirmDiscardDirtyPreviewEditors('进入批量导出'))) return;
                if (!_batchMode) {
                    cancelBatchSelectionDomSync();
                    _batchMode = true;
                    syncBatchBarUi();
                }
                const batchBar = modal.querySelector('#wbo-batch-bar');
                const exportBtn = modal.querySelector('#wbo-batch-export-btn');
                batchBar?.scrollIntoView?.({ block: 'nearest' });
                if (exportBtn instanceof HTMLElement) {
                    exportBtn.classList.remove('is-export-spotlight');
                    void exportBtn.offsetWidth;
                    exportBtn.classList.add('is-export-spotlight');
                    clearTimeout(exportBtn._wboSpotlightTimer);
                    exportBtn._wboSpotlightTimer = setTimeout(() => {
                        exportBtn.classList.remove('is-export-spotlight');
                    }, 1650);
                }
                break;
            }
            case 'export-all-worldbooks': {
                if (modal._wboBatchActionBusy) break;
                const allBooks = [...new Set(Array.from(getWorldNames() || [], (n) => String(n ?? '').trim()).filter(Boolean))];
                if (allBooks.length === 0) {
                    showToast('info', '当前没有可导出的世界书');
                    break;
                }
                const charBookSet = new Set(
                    Array.from(classification?.characterBooks || [], (b) => String(b?.name ?? b ?? '').trim()).filter(Boolean),
                );
                const charBooks = allBooks.filter((name) => charBookSet.has(name));
                const generalBooks = allBooks.filter((name) => !charBookSet.has(name));
                modal._wboBatchActionBusy = true;
                try {
                    await (await import('./batch-worldbook-io.js')).exportBatchWorldbooks(allBooks, {
                        title: '导出全部世界书',
                        scopeOptions: charBooks.length > 0 ? { generalBooks, charBooks } : null,
                    });
                } finally {
                    modal._wboBatchActionBusy = false;
                }
                break;
            }
            case 'batch-export': {
                if (modal._wboBatchActionBusy) break;
                const books = getVisibleBatchSelectedNames();
                if (books.length > 0) {
                    modal._wboBatchActionBusy = true;
                    try {
                        await (await import('./batch-worldbook-io.js')).exportBatchWorldbooks(books);
                    } finally {
                        modal._wboBatchActionBusy = false;
                    }
                }
                break;
            }
            case 'reveal-char-books': {
                if (hasAnyDirtyPreviewEditor() && !(await confirmDiscardDirtyPreviewEditors('显示角色书'))) return;
                // 管理器里点"显示角色书"= 总开关：显隐 + 两个下拉的排除列表一起放开，
                // 否则图标按排除列表算，会依旧是划掉的小人（自相矛盾）。
                if (!writeGroupVisibility(settings, { type: 'shared-character', scope: 'global', excluded: false }).changedScopes.length) break;
                settings.charGroupCollapsed = false;
                promoteSectionToTop(settings, SPECIAL_GROUPS.CHARACTER);
                await _callbacks.onMutation({ save: true, charToggleOnly: true });
                break;
            }
            case 'select-filter': {
                const gid = target.getAttribute('data-group-id') || SPECIAL_GROUPS.DEFAULT;
                if (gid !== settings.activeFilterGroupId && hasAnyDirtyPreviewEditor() && !(await confirmDiscardDirtyPreviewEditors('切换分组'))) {
                    return;
                }
                settings.activeFilterGroupId = gid;
                if (gid === SPECIAL_GROUPS.CHARACTER) {
                    settings.charGroupCollapsed = false;
                }
                if (_hasPendingPinResort) {
                    _hasPendingPinResort = false;
                    await _callbacks.onMutation({ save: true });
                } else {
                    refreshManagerModalContent();
                    await _callbacks.onMutation({ save: true, uiOnly: true });
                }
                break;
            }
            case 'toggle-group-collapse': {
                const hasDirty = hasAnyDirtyPreviewEditor();
                if (hasDirty && !(await confirmDiscardDirtyPreviewEditors('折叠分组'))) {
                    recordFoldTraceBranch('manager', { kind: 'group', branch: 'short-circuit:dirty-cancel', dirtyConfirm: 'cancelled', targetEl: target, readDomState: readManagerFoldState });
                    return;
                }
                const gid = target.getAttribute('data-group-id');
                const group = target.closest('.wbo-group');
                if (!gid || !group?.isConnected) {
                    recordFoldTraceBranch('manager', { kind: 'group', branch: 'short-circuit:disconnected', slotConnected: Boolean(group?.isConnected), dirtyConfirm: hasDirty ? 'confirmed' : 'none', targetEl: target, readDomState: readManagerFoldState });
                    return;
                }
                const searching = Boolean(_lastRenderedSearchQuery.trim());
                const collapse = !group.classList.contains('is-collapsed');
                if (!searching) {
                    const field = new Map([
                        [SPECIAL_GROUPS.CHARACTER, 'charGroupCollapsed'],
                        [SPECIAL_GROUPS.UNGROUPED, 'ungroupedCollapsed'],
                        [SPECIAL_GROUPS.PINNED, 'pinnedGroupCollapsed'],
                        [CURRENT_CHAR_BOOK_SECTION_ID, 'currentCharGroupCollapsed'],
                        [ACTIVE_GLOBAL_SECTION_ID, 'activeGlobalGroupCollapsed'],
                    ]).get(gid);
                    if (field) settings[field] = collapse;
                    else {
                        const grp = settings.groups.find(g => g.id === gid);
                        if (!grp) {
                            recordFoldTraceBranch('manager', { kind: 'group', branch: 'short-circuit:group-not-found', slotConnected: group.isConnected, dirtyConfirm: hasDirty ? 'confirmed' : 'none', targetEl: target, readDomState: readManagerFoldState });
                            return;
                        }
                        grp.collapsed = collapse;
                    }
                }
                if (!collapse) collapseOtherLargeGroups(group, settings, searching);
                const foldRes = foldGroup(group, gid, collapse, settings, searching);
                target.setAttribute('aria-expanded', String(!collapse));
                const chev = target.querySelector('.wbo-chevron');
                if (chev && collapse) syncChevronIcon(chev, 'right', 'wbo-chevron');
                else if (chev) syncChevronIcon(chev, 'down', 'wbo-chevron');
                recordFoldTraceBranch('manager', {
                    kind: 'group',
                    branch: foldRes?.applied ? 'applied' : (foldRes?.cacheHit === false ? 'short-circuit:no-group-rows' : 'short-circuit:disconnected'),
                    cacheHit: foldRes?.cacheHit ?? null,
                    slotConnected: foldRes?.connected ?? group.isConnected,
                    dirtyConfirm: hasDirty ? 'confirmed' : 'none',
                    targetEl: target,
                    readDomState: readManagerFoldState,
                });
                if (collapse) scrollContentToItem(modal.querySelector('#wbo-mgr-groups-list'), group);
                if (!searching) await _callbacks.onMutation({ save: true, foldOnly: true });
                break;
            }
            case 'move-section-up': {
                const gid = target.getAttribute('data-group-id');
                if (gid && moveSectionOrder(settings, gid, -1, _renderedMovableSectionIds)) {
                    await _callbacks.onMutation({ save: true });
                }
                break;
            }
            case 'move-section-down': {
                const gid = target.getAttribute('data-group-id');
                if (gid && moveSectionOrder(settings, gid, 1, _renderedMovableSectionIds)) {
                    await _callbacks.onMutation({ save: true });
                }
                break;
            }
            case 'create-group': {
                openInlineGroupCreateRow(modal.querySelector('.wbo-mgr-subbar'));
                break;
            }
            case 'open-group-visibility': {
                const gid = target.getAttribute('data-group-id');
                const gname = target.getAttribute('data-group-name') || '分组';
                if (gid && target instanceof HTMLElement) {
                    openGroupVisibilityPopover(target, gid, gname);
                }
                break;
            }
            case 'open-mgr-search-opts': {
                if (target instanceof HTMLElement) {
                    openManagerSearchOptionsPopover(target);
                }
                break;
            }
            case 'run-inline-entry-search': {
                if (_mgrInlineEntrySignal) {
                    cancelManagerInlineEntrySearch();
                    syncManagerSearchBarUi();
                } else {
                    void runManagerInlineEntrySearch();
                }
                break;
            }
            case 'enable-and-run-entry-search': {
                settings.mgrSearchInEntries = true;
                syncManagerSearchBarUi();
                await _callbacks.onMutation({ save: true, uiOnly: true });
                void runManagerInlineEntrySearch();
                break;
            }
            case 'open-entry-search': {
                openEntrySearchModal(_searchQuery.trim());
                break;
            }
            case 'open-manage-groups': {
                openManageGroupsModal();
                break;
            }
            case 'rename-group': {
                const gid = target.getAttribute('data-group-id');
                const grp = settings.groups.find((g) => g.id === gid);
                if (grp) openCreateOrRenameGroupModal(grp);
                break;
            }
            case 'delete-group': {
                const gid = target.getAttribute('data-group-id');
                if (!gid) return;
                await confirmDeleteGroups([gid], { stack: true, pushUndo: true });
                break;
            }
            case 'toggle-global': {
                const row = target.closest('.wbo-book-row');
                const bookName = row?.getAttribute('data-book');
                if (!bookName) return;
                toggleManagerBookGlobal(bookName);
                break;
            }
            case 'toggle-batch-mode': {
                if (hasAnyDirtyPreviewEditor() && !(await confirmDiscardDirtyPreviewEditors('切换批量模式'))) return;
                cancelBatchSelectionDomSync();
                _batchMode = !_batchMode;
                if (!_batchMode) {
                    _batchSelected.clear();
                    _batchSelectedEmptyGroups.clear();
                }
                // WHY: Keep live previews and the deferred row queue intact across multi-select.
                syncBatchBarUi();
                break;
            }
            case 'toggle-batch-group': {
                const groupEl = target.closest('.wbo-group[data-group-id]');
                if (!groupEl) return;
                const gid = groupEl.getAttribute('data-group-id') || '';
                const names = getRenderedGroupBookNames(groupEl);
                const cb = target instanceof HTMLInputElement ? target : groupEl.querySelector('.wbo-batch-group-check');
                if (names.length === 0) {
                    if (!isRenderedEmptyCustomGroup(gid)) return;
                    const nextChecked = cb instanceof HTMLInputElement ? cb.checked : !_batchSelectedEmptyGroups.has(gid);
                    if (nextChecked) _batchSelectedEmptyGroups.add(gid);
                    else _batchSelectedEmptyGroups.delete(gid);
                    if (cb instanceof HTMLInputElement) cb.checked = nextChecked;
                    syncBatchBarUi();
                    break;
                }
                const nextChecked = cb instanceof HTMLInputElement ? cb.checked : !names.every((n) => _batchSelected.has(n));
                for (const n of names) {
                    if (nextChecked) _batchSelected.add(n);
                    else _batchSelected.delete(n);
                }
                syncBatchSelectionDom(names);
                break;
            }
            case 'toggle-pills-expand': {
                if (target.hidden) break;
                settings.groupPanelExpanded = target.getAttribute('aria-expanded') !== 'true';
                syncManagerPillsExpansion(overlay, settings.groupPanelExpanded);
                await _callbacks.onMutation({ save: true, uiOnly: true });
                break;
            }
            case 'open-combos-modal': {
                openGlobalCombosModal();
                break;
            }
            case 'apply-global-combo': {
                const cid = target.getAttribute('data-combo-id') || '';
                const preset = (settings.globalPresets || []).find((p) => p.id === cid);
                if (preset) {
                    const res = executeGlobalBooksSwitch(preset.books, {
                        mode: 'replace',
                        label: `启用「${preset.name}」`,
                    });
                    if (res.ok) {
                        const missHint = res.missing.length > 0 ? `（跳过 ${res.missing.length} 本不存在项）` : '';
                        showToast('success', `已切换至全局组合「${preset.name}」（共开启 ${res.nextActive.length} 本）${missHint}`);
                    }
                }
                break;
            }
            case 'undo-global-combo': {
                const snap = takeGlobalSwitchUndo();
                if (snap) {
                    const res = executeGlobalBooksSwitch(snap.prevBooks, {
                        mode: 'replace',
                        recordUndo: false,
                    });
                    if (res.ok) {
                        showToast('info', `已撤回，恢复切换前的 ${res.nextActive.length} 本全局书`);
                    }
                }
                break;
            }
            case 'batch-toggle-visible': {
                const groupEls = Array.from(modal.querySelectorAll('#wbo-mgr-groups-list .wbo-group[data-group-id]'));
                const allNames = groupEls.flatMap((g) => getRenderedGroupBookNames(g));
                const allSelected =
                    allNames.length > 0 &&
                    allNames.every((name) => _batchSelected.has(name));
                if (allSelected) {
                    allNames.forEach((name) => _batchSelected.delete(name));
                } else {
                    allNames.forEach((name) => _batchSelected.add(name));
                }
                syncBatchSelectionDom(allNames);
                break;
            }
            case 'batch-stitch-pair': {
                const books = getVisibleBatchSelectedNames();
                if (books.length !== 2) break;
                openWorldbookStitchModal({
                    leftKind: 'worldbook',
                    rightKind: 'worldbook',
                    leftBook: books[0],
                    rightBook: books[1],
                    stack: true,
                });
                break;
            }
            case 'batch-compare-pair': {
                const books = getVisibleBatchSelectedNames();
                if (books.length !== 2) break;
                openWorldbookStitchModal({
                    leftKind: 'worldbook',
                    rightKind: 'worldbook',
                    leftBook: books[0],
                    rightBook: books[1],
                    openCompareDirect: true,
                    stack: true,
                });
                break;
            }
            case 'batch-move': {
                const books = getVisibleBatchSelectedNames();
                if (books.length > 0) openBatchMoveModal(books);
                break;
            }
            case 'batch-ungroup': {
                const selectedBooks = getVisibleBatchSelectedNames();
                const assignedGroupIds = new Set(Object.values(settings.assignments || {}).filter(Boolean));
                const selectedEmptyGroupIds = getVisibleBatchSelectedEmptyGroupIds().filter(
                    (gid) => (settings.groups || []).some((g) => g.id === gid) && !assignedGroupIds.has(gid),
                );
                if (selectedBooks.length === 0 && selectedEmptyGroupIds.length === 0) { syncBatchBarUi(); break; }
                if (selectedBooks.length === 0 && selectedEmptyGroupIds.length > 0) {
                    const { removedNames } = deleteGroupRecordsOnly(settings, selectedEmptyGroupIds, {
                        pushUndo: true,
                        undoLabel: '解散空分组',
                    });
                    cancelBatchSelectionDomSync();
                    _batchSelectedEmptyGroups.clear();
                    await _callbacks.onMutation({ save: true });
                    showToast(
                        removedNames.length > 0 ? 'success' : 'info',
                        removedNames.length > 0 ? `已解散 ${removedNames.length} 个空分组` : '未找到可解散的空分组',
                    );
                    break;
                }
                if (selectedEmptyGroupIds.length > 0) {
                    pushUndoSnapshot(settings, {
                        count: selectedBooks.length + selectedEmptyGroupIds.length,
                        label: '解除分组并解散空分组',
                    });
                }
                let ungroupedCount = 0;
                for (const name of selectedBooks) {
                    let changedThis = false;
                    if (settings.assignments && name in settings.assignments) {
                        delete settings.assignments[name];
                        changedThis = true;
                    }
                    // If a real character-bound book was pulled out, or an unbound/embedded book was manually included, reset cleanly
                    const meta = classification.byName.get(name);
                    const hasRealBinding = Boolean(
                        (meta?.charOwners || []).some((o) => o && o.source !== 'embedded'),
                    );
                    if (hasRealBinding && settings.charBookOverrides?.[name] === 'exclude_from_char') {
                        delete settings.charBookOverrides[name];
                        changedThis = true;
                    } else if (settings.charBookOverrides?.[name] === 'include_in_char') {
                        if (meta?.isCharBound && !hasRealBinding) {
                            settings.charBookOverrides ||= {};
                            settings.charBookOverrides[name] = 'exclude_from_char';
                        } else {
                            delete settings.charBookOverrides[name];
                        }
                        changedThis = true;
                    }
                    if (changedThis) ungroupedCount += 1;
                }
                let dissolvedCount = 0;
                if (selectedEmptyGroupIds.length > 0) {
                    const { removedNames } = deleteGroupRecordsOnly(settings, selectedEmptyGroupIds, { pushUndo: false });
                    dissolvedCount = removedNames.length;
                }
                cancelBatchSelectionDomSync();
                _batchSelected.clear();
                _batchSelectedEmptyGroups.clear();
                await _callbacks.onMutation({ save: true });
                if (dissolvedCount > 0) {
                    showToast(
                        'success',
                        ungroupedCount > 0
                            ? `已解除 ${ungroupedCount} 本世界书的分组，并解散 ${dissolvedCount} 个空分组`
                            : `选中的世界书原本就未分组，已解散 ${dissolvedCount} 个空分组`,
                    );
                } else {
                    showToast(
                        ungroupedCount > 0 ? 'success' : 'info',
                        ungroupedCount > 0 ? `已解除 ${ungroupedCount} 本世界书的分组` : '选中的世界书原本就未分组',
                    );
                }
                break;
            }
            case 'batch-delete': {
                if (modal._wboBatchActionBusy) break;
                modal._wboBatchActionBusy = true;
                try {
                    const books = getVisibleBatchSelectedNames();
                    if (books.length > 0) {
                        await confirmAndDeleteWorldbooks(books);
                        break;
                    }
                    const assignedGroupIds = new Set(Object.values(settings.assignments || {}).filter(Boolean));
                    const selectedEmptyGroupIds = getVisibleBatchSelectedEmptyGroupIds().filter(
                        (gid) => (settings.groups || []).some((g) => g.id === gid) && !assignedGroupIds.has(gid),
                    );
                    if (selectedEmptyGroupIds.length > 0) {
                        const { removedNames } = deleteGroupRecordsOnly(settings, selectedEmptyGroupIds, {
                            pushUndo: true,
                            undoLabel: '解散空分组',
                        });
                        cancelBatchSelectionDomSync();
                        _batchSelectedEmptyGroups.clear();
                        await _callbacks.onMutation({ save: true });
                        showToast(
                            removedNames.length > 0 ? 'success' : 'info',
                            removedNames.length > 0 ? `已解散 ${removedNames.length} 个空分组` : '未找到可解散的空分组',
                        );
                    } else {
                        syncBatchBarUi();
                    }
                } finally {
                    modal._wboBatchActionBusy = false;
                }
                break;
            }
            case 'delete-single-book': {
                const holder = target.closest('.wbo-book-item, .wbo-book-row');
                const bookName = holder?.getAttribute('data-book');
                if (bookName) {
                    await confirmAndDeleteWorldbooks([bookName]);
                }
                break;
            }
            case 'toggle-book-preview': {
                const itemEl = target.closest('.wbo-book-item');
                const bookName = itemEl?.getAttribute('data-book');
                if (itemEl instanceof HTMLElement && bookName) {
                    await toggleInlineBookPreview(itemEl, bookName);
                }
                break;
            }
            case 'toggle-pin-book': {
                const holder = target.closest('.wbo-book-item, .wbo-book-row');
                const bookName = holder?.getAttribute('data-book');
                if (bookName) {
                    const nextPinned = togglePinnedBook(settings, bookName);
                    const meta = classification.byName.get(bookName);
                    if (meta) {
                        meta.isPinned = nextPinned;
                        markManagerRenderRevision();
                    }
                    const pinnedSet = new Set(Array.isArray(settings.pinnedBooks) ? settings.pinnedBooks : []);
                    classification.pinnedBooks = [...classification.byName.values()].filter((b) => pinnedSet.has(b.realName));
                    classification.pinnedCount = classification.pinnedBooks.length;
                    _hasPendingPinResort = true;

                    // Update star buttons in-place WITHOUT re-rendering or scrolling/teleporting the row!
                    const listEl = modal.querySelector('#wbo-mgr-groups-list');
                    listEl?.querySelectorAll(`.wbo-book-item[data-book="${CSS.escape(bookName)}"] .wbo-star-btn`).forEach((btn) => {
                        btn.classList.toggle('is-pinned', nextPinned);
                        btn.setAttribute('aria-pressed', nextPinned ? 'true' : 'false');
                        btn.setAttribute('title', nextPinned ? '取消收藏' : '收藏此世界书');
                        syncIconClass(btn.querySelector('i, svg'),
                            `${nextPinned ? 'fa-solid' : 'fa-regular'} fa-star`);
                    });

                    // Update `★ 已收藏` filter pill count in-place
                    const pillsEl = modal.querySelector('#wbo-mgr-pills');
                    if (pillsEl) {
                        let pinnedPill = pillsEl.querySelector(`.wbo-pill[data-group-id="${CSS.escape(SPECIAL_GROUPS.PINNED)}"]`);
                        if (pinnedPill) {
                            const cntEl = pinnedPill.querySelector('.wbo-pill-count');
                            if (cntEl) cntEl.textContent = String(classification.pinnedCount);
                        } else if (classification.pinnedCount > 0) {
                            const newPill = document.createElement('button');
                            newPill.type = 'button';
                            newPill.className = 'wbo-pill';
                            newPill.setAttribute('data-action', 'select-filter');
                            newPill.setAttribute('data-group-id', SPECIAL_GROUPS.PINNED);
                            newPill.innerHTML = `<span>★ 已收藏</span><span class="wbo-pill-count">${classification.pinnedCount}</span>`;
                            const firstPill = pillsEl.querySelector('.wbo-pill');
                            if (firstPill) firstPill.insertAdjacentElement('afterend', newPill);
                            else pillsEl.appendChild(newPill);
                        }
                        syncManagerPillsExpansion(overlay, settings.groupPanelExpanded);
                    }

                    await _callbacks.onMutation({ save: true, pinInPlaceOnly: true });
                }
                break;
            }
            case 'book-more-menu': {
                const row = target.closest('.wbo-book-row');
                const bookName = row?.getAttribute('data-book');
                const meta = bookName ? classification.byName.get(bookName) : null;
                if (meta && target instanceof HTMLElement) {
                    openBookMorePopover(target, meta);
                }
                break;
            }
            case 'book-shortcut': {
                const action = target.getAttribute('data-book-shortcut');
                const bookName = target.closest('.wbo-book-row')?.getAttribute('data-book');
                const meta = bookName ? classification.byName.get(bookName) : null;
                if (meta && Object.hasOwn(MANAGER_BOOK_SHORTCUTS, action)) await runBookMoreAction(action, meta);
                break;
            }
            case 'open-ai-organize': {
                openLazyPanel(() => import('./panel-organize.js'), 'openAiOrganizeModal');
                break;
            }
            case 'open-local-organize': {
                openLazyPanel(() => import('./panel-organize.js'), 'openAiOrganizeModal', { initialTab: 'local' });
                break;
            }
            case 'open-scan-modal': {
                document.getElementById('wbo-mgr-scan-btn')?.blur?.();
                openLazyPanel(() => import('./panel-scan-view.js'), 'openScanAndImportModal');
                break;
            }
            case 'open-stitch-modal': {
                document.getElementById('wbo-mgr-stitch-btn')?.blur?.();
                void openWorldbookStitchModal({ stack: true }, { source: modal });
                break;
            }
            case 'open-dedup-modal': {
                document.getElementById('wbo-mgr-dedup-btn')?.blur?.();
                void openWorldbookDedupModal({ stack: true }, modal);
                break;
            }
            case 'open-scan-prompt-action': {
                const targetTab = target.getAttribute('data-scan-tab') || '';
                document.getElementById('wbo-mgr-scan-btn')?.blur?.();
                openLazyPanel(() => import('./panel-scan-view.js'), 'openScanAndImportModal', { initialTab: targetTab });
                break;
            }
            case 'open-settings-modal': {
                openLazyPanel(() => import('./panel-settings.js'), 'openSettingsModal');
                break;
            }
            case 'open-token-inspector': {
                openTokenInspectorModal({ stack: true });
                break;
            }
            case 'open-entry-groups': {
                if (settings?.entryGroupsEnabled !== true) {
                    if (typeof _callbacks?.onEntryGroupingToggle === 'function') {
                        const enabled = await _callbacks.onEntryGroupingToggle(true);
                        if (!enabled) {
                            showToast('info', '请先在「设置 → 条目分组」中开启条目分组功能');
                            break;
                        }
                    } else {
                        showToast('info', '请先在「设置 → 条目分组」中开启条目分组功能');
                        break;
                    }
                }
                const targetBook =
                    getCurrentEditorWorldName()
                    || classification?.allBooks?.[0]?.realName
                    || (getWorldNames() || [])[0]
                    || '';
                openEntryGroupsForBook(targetBook);
                break;
            }
            case 'open-favorite-library': {
                void openLazyPanel(() => import('./panel-favorite-library.js'), 'openFavoriteLibraryModal', { stack: true });
                break;
            }
            case 'cycle-char-title-mode': {
                const order = ['char_with_sub', 'char_only', 'original'];
                const curIdx = order.indexOf(settings.charBookTitleMode);
                const nextMode = order[(curIdx + 1) % order.length];
                settings.charBookTitleMode = nextMode;
                target.querySelector('span').textContent = getCharTitleModeShortLabel(nextMode);
                _managerRowQueue.reset();
                document.getElementById('wbo-mobile-picker-overlay')?._wboCancelBookRows?.();
                if (titleFrame === null) {
                    if (typeof globalThis.requestAnimationFrame === 'function') {
                        titleFrameIsTimeout = false;
                        titleFrame = globalThis.requestAnimationFrame(commitTitleMode);
                    } else {
                        titleFrameIsTimeout = true;
                        titleFrame = setTimeout(commitTitleMode, 0);
                    }
                }
                break;
            }
        }
    });

    modal.querySelector('#wbo-batch-import-input')?.addEventListener('change', async (ev) => {
        const input = ev.currentTarget;
        const files = Array.from(input?.files || []);
        if (input instanceof HTMLInputElement) input.value = '';
        if (files.length > 0 && !modal._wboBatchImportOpening) {
            modal._wboBatchImportOpening = true;
            try {
                await (await import('./batch-worldbook-io.js')).openBatchWorldbookImportDialog(files, {
                    onRepickFiles: () => modal.querySelector('#wbo-batch-import-input')?.click(),
                });
            } finally {
                modal._wboBatchImportOpening = false;
            }
        }
    });

    refreshManagerModalContent();
    triggerPanelCatchupScanIfNeeded();
}

/**
 * Remove all DOM nodes mounted by this panel module cleanly.
 */
function teardownPanels() {
    if (document.querySelector('[data-stitch-root]')) noteStitchWorkbenchOpened();
    _isSyncingEmbeddedIndicators = false;
    _searchQuery = '';
    _lastRenderedSearchQuery = _searchQuery;
    destroyAllPreviewControllers();
    _managerMinimized = false;
    syncRestorePill();
    cancelManagerInlineEntrySearch();
    closeGroupVisibilityPopover();
    clearTimeout(_mgrSearchTimer);
    _mgrSearchTimer = null;
    disconnectNativeCharBtnWidthObserver();
    document.getElementById(PROMPT_OVERLAY_ID)?.remove();
    closeFloatingGroupManager();
    closeTokenInspectorModal();
    closeSubModal({ all: true, force: true });
    closeManagerModal();
    document.getElementById(CHAR_TOGGLE_BTN_ID)?.remove();
    document.getElementById(WI_QUICK_ACTIONS_ID)?.remove();
    document.getElementById('wbo-header-bar')?.remove();
    document.getElementById(WAND_ENTRY_ID)?.remove();
    document.getElementById(SETTINGS_ROOT_ID)?.remove();
    resetLoadedStitchSessionStore();
    disposePopoverGlobalListeners();
}

bindManagerActions({
    openManagerModal,
    syncEmbeddedPanelIndicators,
    renderManagerGroupsListOnly,
    closeManagerModal,
    confirmAndDeleteWorldbooks,
    setPreviewCache,
    _activePreviewControllers,
    getManagerSearchQuery: () => _searchQuery,
});

export {
    _activePreviewControllers,
    _searchQuery,
    closeManagerModal,
    confirmAndDeleteWorldbooks,
    invalidatePreviewCache,
    minimizeManagerModal,
    openManagerModal,
    renderEmbeddedPanel,
    renderManagerGroupsListOnly,
    setPreviewCache,
    syncEmbeddedPanelIndicators,
    teardownPanels,
};
