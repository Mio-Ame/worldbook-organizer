/** Entry group panel lifecycle, book changes and shell events. */
import {
    applyPanelAdaptiveFlags,
    attachModalWindowControls,
    bringOverlayToFront,
    cleanupOverlayWindowControls,
    wakeHostChatAfterLastOverlayClose,
    closeSubModal,
    isDesktopAutoFocusAllowed,
} from '../panel-window.js';
import {
    GROUP_MODES,
    SPECIAL_GROUP_UNGROUPED,
    cloneBookConfig,
    computeEditDirty,
    computeEntryTogglePlan,
    computeRememberedGroupToggle,
    extractWorldbookEntrySummaries,
    formatOrphanedDraftText,
    isBookConfigEmpty,
    normalizeBookConfig,
    pruneOrphanAssignments,
    reconcileAccordionDraftOnExternalRefresh,
    setEntryPinned,
    setGroupPinned,
} from './core.js';
import {
    applyGreetingPresetToWorldbook,
    applyTauriSurface,
    applyWorldbookTogglePlan,
    copyTextToClipboard,
    getActiveChatBoundProfile,
    getCachedWorldInfoEntrySummaries,
    getCachedWorldInfoEntryUids,
    getCurrentChatSaveContext,
    getNativeGroupingPreferences,
    getNativeGroupingState,
    setNativeGroupingRequested,
    getPreferredDefaultBook,
    getSettings,
    getVisibleNativeEditorEntryUids,
    getWorldNames,
    loadWorldbookEntryForEditUncached,
    loadWorldbookSummariesUncached,
    recordStateIntoActiveChatIfMatching,
    resolveGreetingCoordinationForBook,
    saveActiveChatBoundProfile,
    showToast,
} from './host.js';
import { removeNativeEntryPoint, syncNativeEntryPoint } from './native-entry-point.js';
import { attachGroupedSelectControl, canVirtualizeGroupedSelect, closeGroupedSelectControl } from '../native-filter.js';
import { flushHostScrollGuard } from '../scroll-guard.js';
import { attachFoldGestureTrace, recordFoldTraceBranch } from '../diag-trace.js';
import { saveWorldbookEntriesOrderDirect } from '../host.js';
import {
    bindEntryGroupReordering,
    nativeMixUidOrder,
    planEntryGroupOrder,
    planNativeGroupMove,
    planNativeMixMove,
} from './entry-reorder.js';
import {
    createDatabaseTableUpdateBinding,
    getDatabaseRuntimeApi,
    loadDatabaseAutoGroupModule,
    mergeDatabaseAutoGroupingUndoConfig,
    peekDatabaseAutoGroupModule,
    setDatabaseAutoGroupingDiagnostic,
} from './database-auto-group-runtime.js';
import { isDatabaseAutoGroupingEnabled } from './database-auto-group-settings.js';
import { applyModalThemeAttributes, getEntryGroupsTheme } from './panel-theme.js';
import { createPanelDialogs } from './panel-dialogs.js';
import { createEntryView } from './panel-entries.js';

const MODAL_BACKDROP_ID = 'weg-modal-backdrop';

const MAX_UNDO_STEPS = 15;

const INCREMENTAL_RENDER_STEP = 60;
let _callbacks = null;
let _nativeView = null;
let _nativeViewJob = null;
let _nativeEntryChoiceOverlay = null;
let _isOpen = false;
let _currentBook = '';
let _loadingBook = false;
let _writingToggle = false;
let _savingEntryOrder = false;
let _loadError = '';
let _chatGeneration = 0;
let _bookLoadGeneration = 0;
let _databaseRefreshTimer = null;
let _databaseRefreshGeneration = 0;
let _databasePendingRefresh = null;
let _databaseRefreshState = 'off';
let _databaseRefreshMode = 'off';
const _databaseExpandedSections = new Set();

/** @type {Array<any>} */
let _loadedSummaries = [];
let _greetingCharName = '';
let _greetingIndex = null;
let _activePage = 'entries';
let _presetResult = null;
let _presetChangeFilter = 'enabled';
let _presetChangeLimit = 60;
let _editingPresetId = '';
let _searchQuery = '';
let _isComposing = false;

/** @type {'all' | 'pinned' | 'enabled' | 'disabled'} */
let _statusFilter = 'all';
const _filteredCollapsed = new Set();
let _batchMode = false;

/** @type {Set<string>} */
const _selectedUids = new Set();

/** @type {Map<string, Array<any>>} */
const _undoStacks = new Map();
let _submodal = null;
let _windowInteractCleanup = null;
let _modalKeydownCleanup = null;
let _groupNavigationCleanup = null;
let _foldTraceCleanup = null;
let _navigationSections = [];
let _navigationGroupId = '';
let _editorLoadCounter = 0;

/** @type {Map<string, any>} */
const _openEditors = new Map();

/** @type {Map<string, HTMLElement>} */
const _mountedEditorEls = new Map();
let _visibleRenderLimit = INCREMENTAL_RENDER_STEP;
let _freezePinnedOrder = false;
let _sessionGroupOrder = [];

const BOOK_SCOPED_SUBMODAL_TYPES = new Set(['confirm-discard', 'group-form', 'batch-move', 'auto-detect']);
const _databaseTableUpdateBinding = createDatabaseTableUpdateBinding({ onUpdate: scheduleDatabaseTableRefresh });

// Read live values when an event fires, including after an asynchronous book switch.
const panel = {
    get activePage() { return _activePage; },
    get batchMode() { return _batchMode; },
    set batchMode(value) { _batchMode = value; },
    get bookLoadGeneration() { return _bookLoadGeneration; },
    get callbacks() { return _callbacks; },
    get chatGeneration() { return _chatGeneration; },
    get currentBook() { return _currentBook; },
    get databaseRefreshState() { return _databaseRefreshState; },
    get editingPresetId() { return _editingPresetId; },
    set editingPresetId(value) { _editingPresetId = value; },
    get editorLoadCounter() { return _editorLoadCounter; },
    set editorLoadCounter(value) { _editorLoadCounter = value; },
    get freezePinnedOrder() { return _freezePinnedOrder; },
    get greetingCharName() { return _greetingCharName; },
    set greetingCharName(value) { _greetingCharName = value; },
    get greetingIndex() { return _greetingIndex; },
    set greetingIndex(value) { _greetingIndex = value; },
    get isComposing() { return _isComposing; },
    get isOpen() { return _isOpen; },
    get loadError() { return _loadError; },
    get loadedSummaries() { return _loadedSummaries; },
    set loadedSummaries(value) { _loadedSummaries = value; },
    get loadingBook() { return _loadingBook; },
    get nativeEntryChoiceOverlay() { return _nativeEntryChoiceOverlay; },
    set nativeEntryChoiceOverlay(value) { _nativeEntryChoiceOverlay = value; },
    get nativeView() { return _nativeView; },
    get navigationGroupId() { return _navigationGroupId; },
    set navigationGroupId(value) { _navigationGroupId = value; },
    get navigationSections() { return _navigationSections; },
    set navigationSections(value) { _navigationSections = value; },
    get presetChangeFilter() { return _presetChangeFilter; },
    set presetChangeFilter(value) { _presetChangeFilter = value; },
    get presetChangeLimit() { return _presetChangeLimit; },
    set presetChangeLimit(value) { _presetChangeLimit = value; },
    get presetResult() { return _presetResult; },
    set presetResult(value) { _presetResult = value; },
    get searchQuery() { return _searchQuery; },
    get sessionGroupOrder() { return _sessionGroupOrder; },
    set sessionGroupOrder(value) { _sessionGroupOrder = value; },
    get statusFilter() { return _statusFilter; },
    get submodal() { return _submodal; },
    set submodal(value) { _submodal = value; },
    get visibleRenderLimit() { return _visibleRenderLimit; },
    get writingToggle() { return _writingToggle; },
    set writingToggle(value) { _writingToggle = value; },
};

const {
    applySnapshotToMountedForm,
    applyUserTogglePreset,
    collapseAccordionEditorImmediate,
    ensureOperationBackup,
    executeLocateForEntry,
    getFilteredVisibleEntryUidSet,
    getGroupEntryUids,
    handlePresetAction,
    handleSaveAccordionEntry,
    measureGroupNavigation,
    navigateToGroup,
    pruneSelectedUidsToVisible,
    rememberPresetSwitch,
    renderBodyAndFooterOnly,
    renderSaveBindingBar,
    requestCollapseAccordionEditor,
    requestLocateFromAccordion,
    syncEntryPage,
    toggleAccordionEditor,
    toggleGroupCollapse,
    toggleSelectAllVisibleEntries,
    toggleSelectedEntries,
    updateAccordionPanelChrome,
    updatePinButtonElement,
    updateQuickFilterBar,
    updateUndoButtonInPlace,
} = createEntryView(panel, {
    INCREMENTAL_RENDER_STEP,
    MODAL_BACKDROP_ID,
    _databaseExpandedSections,
    _filteredCollapsed,
    _mountedEditorEls,
    _openEditors,
    _selectedUids,
    _undoStacks,
    adoptGroupToggleSummaries,
    closeEntryGroupsModal,
    closeFloatingMenu: (...args) => closeFloatingMenu(...args),
    cssEsc,
    entryDisplayLabel,
    esc,
    flushPendingDatabaseRefresh,
    getBookConfigMutable,
    getDatabaseActionableSummaries,
    getDatabaseGroupingView,
    getDirtyEditorUids,
    getUndoCount,
    getUndoLabel,
    isNarrowViewport,
    makeSafeDomId,
    notifySettingsChanged,
    openFloatingMenu: (...args) => openFloatingMenu(...args),
    pushUndoAction,
    renderSubmodalHost: (...args) => renderSubmodalHost(...args),
    saveBookConfigWithCleanEmpty,
    setGroupToggleBusy,
    syncAllNativeEntryPoints,
    syncDatabaseTableUpdateBinding,
    undoWorldbookGroupChange,
});

const {
    closeFloatingMenu,
    closeSubmodal,
    confirmNativeEntryUse,
    openAutoDetectSubmodal,
    openBatchMoveSubmodal,
    openEntryActionsMenu,
    openFloatingMenu,
    openGroupActionsMenu,
    openGroupFormSubmodal,
    openSettingsSubmodal,
    renderSubmodalHost,
    wireCommonSubmodalClose,
} = createPanelDialogs(panel, {
    MODAL_BACKDROP_ID,
    _openEditors,
    _selectedUids,
    clearAllEditors,
    closeEntryGroupsModal,
    collapseAccordionEditorImmediate,
    entryDisplayLabel,
    esc,
    executeLocateForEntry,
    filterDatabaseMovableForCurrentRuntime,
    getBookConfigMutable,
    getDatabaseActionableSummaries,
    getDirtyEditorUids,
    getFilteredVisibleEntryUidSet,
    getGroupEntryUids,
    handleGroupToggle,
    handleSaveAccordionEntry,
    isNarrowViewport,
    loadBookIntoModal,
    notifySettingsChanged,
    pushUndoSnapshot,
    refreshDatabaseAutoGroupingForPreference,
    renderBodyAndFooterOnly,
    renderModalContents,
    requestLocateFromAccordion,
    saveBookConfigWithCleanEmpty,
    setNativeEntryButtonVisible,
    stopStDrawerCollapsePropagation,
    toggleAccordionEditor,
    togglePinEntry,
    togglePinGroup,
    toggleSelectedEntries,
});

function cssEsc(val) {
    const str = String(val ?? '');
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
        return CSS.escape(str);
    }
    return str.replace(/["\\]/g, '\\$&');
}

function makeSafeDomId(uid) {
    return String(uid ?? '').replace(/[^a-zA-Z0-9_-]/g, (ch) => `_${ch.charCodeAt(0).toString(16)}_`);
}

function stopStDrawerCollapsePropagation(el) {
    if (!(el instanceof Element)) return;
    for (const evtName of ['pointerdown', 'mousedown', 'touchstart', 'click']) {
        el.addEventListener(evtName, (ev) => {
            ev.stopPropagation();
        });
    }
}

function getDirtyEditorUids() {
    const dirty = [];
    for (const [uid, state] of _openEditors.entries()) {
        if (state?.dirty) dirty.push(uid);
    }
    return dirty;
}

function clearAllEditors({ unmount = true } = {}) {
    ++_editorLoadCounter;
    _openEditors.clear();
    if (unmount) {
        for (const el of _mountedEditorEls.values()) {
            el.remove();
        }
        _mountedEditorEls.clear();
    }
}

function esc(val) {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function isNarrowViewport() {
    if (typeof window === 'undefined') return false;
    return window.__TAURITAVERN_HOST__?.kind === 'mobile'
        || window.innerWidth <= 768 || Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
}

export function bindPanelCallbacks(callbacks) {
    _callbacks = callbacks || null;
}

function notifySettingsChanged() {
    _callbacks?.onSettingsChanged?.();
}

function getBookConfigMutable(settings, worldName) {
    if (!worldName) return normalizeBookConfig(null);
    if (!settings.books || typeof settings.books !== 'object') {
        settings.books = {};
    }
    if (!settings.books[worldName]) {
        settings.books[worldName] = normalizeBookConfig(null);
    } else {
        settings.books[worldName] = normalizeBookConfig(settings.books[worldName]);
    }
    return settings.books[worldName];
}

function getDatabaseGroupingView(
    summaries = _loadedSummaries,
    bookConfig = undefined,
    worldName = _currentBook,
) {
    const targetBook = worldName ?? _currentBook;
    const resolvedConfig = bookConfig ?? normalizeBookConfig(getSettings().books?.[targetBook]);
    if (!isDatabaseAutoGroupingEnabled(getSettings(), targetBook, resolvedConfig)) {
        return { sections: [], readOnlyUids: new Set(), classifiedCount: 0, controlCount: 0 };
    }
    const module = peekDatabaseAutoGroupModule();
    // WHY: Until the lazy classifier is ready, treat every row as non-actionable so a pending import cannot expose a write path.
    return module
        ? module.deriveDatabaseSections(summaries, resolvedConfig.assignments)
        : { sections: [], readOnlyUids: new Set(summaries.map((entry) => String(entry?.uid ?? ''))), classifiedCount: 0, controlCount: 0 };
}

async function loadDatabaseAutoGroupForBook(bookName, bookConfigOverride, { requireCurrent = true } = {}) {
    const settings = getSettings();
    if (!isDatabaseAutoGroupingEnabled(settings, bookName, bookConfigOverride)) return null;
    return loadDatabaseAutoGroupModule(() => (!requireCurrent || (_isOpen && _currentBook === bookName))
        && isDatabaseAutoGroupingEnabled(getSettings(), bookName));
}

function ensureDatabaseAutoGroupModule(bookName, bookConfigOverride) {
    return loadDatabaseAutoGroupForBook(bookName, bookConfigOverride);
}

function preserveDatabaseReadonlyOrder(currentUids, proposedUids, readOnlyUids) {
    const module = peekDatabaseAutoGroupModule();
    if (module) return module.preserveDatabaseReadonlySlots(currentUids, proposedUids, readOnlyUids);
    return readOnlyUids?.size ? currentUids : proposedUids;
}

function filterDatabaseMovableForCurrentRuntime(uids, summaries, assignments, enabled) {
    const module = peekDatabaseAutoGroupModule();
    if (enabled) return module?.filterDatabaseMovableUids(uids, summaries, assignments, { enabled: true }) || [];
    const live = new Set(summaries.map((entry) => String(entry?.uid ?? '')));
    return [...new Set(uids.map((uid) => String(uid ?? '')))].filter((uid) => uid && live.has(uid));
}

function getDatabaseActionableSummaries(
    summaries = _loadedSummaries,
    bookConfig = undefined,
    worldName = _currentBook,
) {
    const targetBook = worldName ?? _currentBook;
    const resolvedConfig = bookConfig ?? normalizeBookConfig(getSettings().books?.[targetBook]);
    const view = getDatabaseGroupingView(summaries, resolvedConfig, targetBook);
    if (!view.readOnlyUids.size) return summaries;
    return summaries.filter((entry) => !view.readOnlyUids.has(String(entry.uid)));
}

function syncDatabaseTableUpdateBinding(bookConfig) {
    const enabled = Boolean(_isOpen && _currentBook && isDatabaseAutoGroupingEnabled(getSettings(), _currentBook, bookConfig));
    const mode = _databaseTableUpdateBinding.update({ enabled, bookName: _currentBook });
    _databaseRefreshMode = mode;
    if (!enabled) {
        ++_databaseRefreshGeneration;
        clearTimeout(_databaseRefreshTimer);
        _databaseRefreshTimer = null;
        _databasePendingRefresh = null;
        _databaseRefreshState = 'off';
    } else if (!['refreshing', 'error'].includes(_databaseRefreshState)) {
        _databaseRefreshState = mode === 'callback' ? 'ready' : 'manual';
    }
    return mode;
}

function retainDatabaseRefreshRequest(bookName, chatGeneration = _chatGeneration) {
    if (!_isOpen || !bookName || _currentBook !== bookName || chatGeneration !== _chatGeneration
        || !isDatabaseAutoGroupingEnabled(getSettings(), bookName)) return false;
    _databasePendingRefresh = { bookName, chatGeneration };
    return true;
}

function flushPendingDatabaseRefresh() {
    if (_writingToggle || !_databasePendingRefresh) return;
    const pending = _databasePendingRefresh;
    _databasePendingRefresh = null;
    if (_isOpen && _currentBook === pending.bookName && _chatGeneration === pending.chatGeneration
        && isDatabaseAutoGroupingEnabled(getSettings(), pending.bookName)) {
        scheduleDatabaseTableRefresh(pending.bookName);
    }
}

function scheduleDatabaseTableRefresh(bookName) {
    if (!_isOpen || !bookName || _currentBook !== bookName
        || !isDatabaseAutoGroupingEnabled(getSettings(), bookName)) return;
    clearTimeout(_databaseRefreshTimer);
    const refreshGeneration = ++_databaseRefreshGeneration;
    const chatGeneration = _chatGeneration;
    const bookLoadGeneration = _bookLoadGeneration;
    _databaseRefreshState = 'refreshing';
    renderBodyAndFooterOnly();
    _databaseRefreshTimer = setTimeout(async () => {
        _databaseRefreshTimer = null;
        if (!_isOpen || _currentBook !== bookName || refreshGeneration !== _databaseRefreshGeneration
            || chatGeneration !== _chatGeneration || bookLoadGeneration !== _bookLoadGeneration
            || !isDatabaseAutoGroupingEnabled(getSettings(), bookName)) return;
        let outcome = null;
        try {
            outcome = await refreshOpenModalBook({ silent: true });
        } catch {
            outcome = { status: 'error', bookName, loadGeneration: _bookLoadGeneration, chatGeneration };
        }
        if (!_isOpen || _currentBook !== bookName || refreshGeneration !== _databaseRefreshGeneration
            || chatGeneration !== _chatGeneration || outcome?.bookName !== bookName
            || outcome?.chatGeneration !== chatGeneration || outcome?.loadGeneration !== _bookLoadGeneration
            || !isDatabaseAutoGroupingEnabled(getSettings(), bookName)) return;
        _databaseRefreshState = outcome.status === 'ready' ? 'ready' : outcome.status === 'error' ? 'error' : _databaseRefreshState;
        renderBodyAndFooterOnly();
        syncAllNativeEntryPoints();
    }, 180);
}

async function refreshDatabaseAutoGroupingForPreference(bookName) {
    if (!_isOpen || !bookName || _currentBook !== bookName) return;
    const settings = getSettings();
    const bookConfig = normalizeBookConfig(settings.books?.[bookName]);
    const enabled = isDatabaseAutoGroupingEnabled(settings, bookName, bookConfig);
    syncDatabaseTableUpdateBinding(bookConfig);
    const refreshGeneration = ++_databaseRefreshGeneration;
    const chatGeneration = _chatGeneration;
    if (!enabled) {
        _databaseRefreshState = 'off';
        renderBodyAndFooterOnly();
        return;
    }
    _databaseRefreshState = 'refreshing';
    _loadingBook = true;
    renderModalContents();
    try {
        const module = await ensureDatabaseAutoGroupModule(bookName, bookConfig);
        if (!_isOpen || _currentBook !== bookName || _chatGeneration !== chatGeneration
            || _databaseRefreshGeneration !== refreshGeneration) return;
        if (isDatabaseAutoGroupingEnabled(getSettings(), bookName) && !module) {
            _loadingBook = false;
            _databaseRefreshState = 'error';
            renderModalContents();
            return;
        }
        if (!isDatabaseAutoGroupingEnabled(getSettings(), bookName)) {
            _loadingBook = false;
            _databaseRefreshState = 'off';
            renderBodyAndFooterOnly();
            return;
        }
        await loadBookIntoModal(bookName, { silent: true, preserveSelection: true });
        syncAllNativeEntryPoints();
    } catch {
        if (_isOpen && _currentBook === bookName && _chatGeneration === chatGeneration
            && _databaseRefreshGeneration === refreshGeneration) {
            _loadingBook = false;
            _databaseRefreshState = 'error';
            renderModalContents();
        }
    }
}

function saveBookConfigWithCleanEmpty(settings, worldName, bookConfig) {
    if (!worldName) return;
    const norm = normalizeBookConfig(bookConfig);
    if (!settings.books || typeof settings.books !== 'object') {
        settings.books = {};
    }
    if (isBookConfigEmpty(norm)) {
        delete settings.books[worldName];
    } else {
        settings.books[worldName] = norm;
    }
    notifySettingsChanged();
}

function pushUndoSnapshot(worldName, bookConfig) {
    pushUndoAction(worldName, { config: cloneBookConfig(bookConfig) });
}

function pushUndoAction(worldName, action) {
    if (!worldName) return;
    if (!_undoStacks.has(worldName)) {
        _undoStacks.set(worldName, []);
    }
    const stack = _undoStacks.get(worldName);
    stack.push(action);
    if (stack.length > MAX_UNDO_STEPS) {
        stack.shift();
    }
}

function getUndoCount(worldName) {
    if (!worldName) return 0;
    return _undoStacks.get(worldName)?.length || 0;
}

function getUndoLabel(worldName) {
    return _undoStacks.get(worldName)?.at(-1)?.label || '撤回上一步';
}

export function canConfigureNativeGrouping() {
    return Boolean(_callbacks);
}

function setNativeGroupingEnabled(enabled) {
    setNativeEntryButtonVisible(enabled);
}

export function setNativeEntryButtonVisible(visible) {
    if (!_callbacks) return;
    const settings = getSettings();
    settings.showNativeEntryBtn = Boolean(visible);
    settings.enableNativeGrouping = Boolean(visible);
    settings.nativeEntryChoiceSeen = true;
    setNativeGroupingRequested(visible);
    notifySettingsChanged();
    document.querySelectorAll('input[data-entry-native-button]').forEach((input) => { input.checked = Boolean(visible); });
    if (_submodal?.type === 'settings') renderSubmodalHost();
}

function setNativeGroupingActive(active) {
    if (!_callbacks || !getNativeGroupingPreferences().enabled) return;
    confirmNativeEntryUse(() => applyNativeGroupingActive(active));
}

function applyNativeGroupingActive(active) {
    if (!_callbacks || !getNativeGroupingPreferences().enabled) return;
    setNativeGroupingRequested(active);
    if (!getNativeGroupingPreferences().hintSeen) {
        getSettings().nativeEntryHintSeen = true;
        showToast('info', '入口开关：插件面板 → 设置 → 外观与入口 → 条目分组。');
    }
    notifySettingsChanged();
}

function openNativeEntryManager(options) {
    confirmNativeEntryUse(() => void openEntryGroupsModal(options));
}

export function syncAllNativeEntryPoints() {
    if (!_callbacks) return;
    syncNativeEntryPoint({
        openPanel: openNativeEntryManager,
        setActive: setNativeGroupingActive,
        revealEntryGroup: (worldName, uid) => _nativeView?.revealNativeEntryGroup(worldName, uid),
    });
    if (!getNativeGroupingPreferences().active) {
        _nativeView?.removeNativeEntryGroups();
        return;
    }
    if (!_nativeView) {
        _nativeViewJob ||= import('./native-view.js').then((view) => {
            _nativeView = view;
            _nativeViewJob = null;
            if (_callbacks && getNativeGroupingPreferences().active) syncAllNativeEntryPoints();
        }).catch((error) => {
            _nativeViewJob = null;
            console.error('[worldbook-organizer] Native grouping load failed', error);
            if (_callbacks) showToast('error', '无法加载原生条目分组，请重试。');
        });
        return _nativeViewJob;
    }
    _nativeView.syncNativeEntryGroups({
        openPanel: openEntryGroupsModal,
        toggleGroup: toggleWorldbookGroup,
        undo: undoWorldbookGroupChange,
        undoLabel: (worldName) => getUndoCount(worldName) ? getUndoLabel(worldName) : '',
        undoToken: (worldName) => _undoStacks.get(worldName)?.at(-1) || null,
        busy: _writingToggle,
        getTheme: getEntryGroupsTheme,
        pinGroup: (worldName, groupId) => changeNativeGroupDisplay(worldName, (config) => setGroupPinned(config, groupId).changed),
        moveGroup: (worldName, from, to, after) => changeNativeGroupDisplay(worldName, (config) => {
            const order = planNativeGroupMove(config, from, to, after);
            if (!order.length) return false;
            config.nativeGroupOrder = order;
            return true;
        }),
        moveEntry: moveNativeEntry,
        getReadOnlyUids: (worldName, rows, view) => {
            if (view?.resolved) return view.readOnlyUids;
            const settings = getSettings();
            const config = normalizeBookConfig(settings.books?.[worldName]);
            if (!isDatabaseAutoGroupingEnabled(settings, worldName, config)) return new Set();
            if (!peekDatabaseAutoGroupModule()) {
                void loadDatabaseAutoGroupForBook(worldName, config, { requireCurrent: false }).then((mod) => {
                    if (mod && _callbacks) syncAllNativeEntryPoints();
                });
            }
            return getDatabaseGroupingView(
                collectInMemorySummariesForNative(worldName, rows),
                config,
                worldName,
            ).readOnlyUids;
        },
        restoreBackup: (worldName) => {
            const backup = normalizeBookConfig(getSettings().books?.[worldName]).toggleBackup;
            if (backup) void applyUserTogglePreset(worldName, { id: 'backup', name: '操作前备份', states: backup.states });
        },
        backupLabel: (worldName) => {
            const backup = getNativeGroupingState(worldName).config?.toggleBackup;
            return backup ? `恢复操作前状态（${new Date(backup.createdAt).toLocaleString()}）` : '';
        },
    });
}

function sortSummariesByNativeMix(worldName, summaries) {
    if (!worldName || !Array.isArray(summaries) || summaries.length === 0) return summaries;
    const config = getSettings().books?.[worldName];
    if (!config) return summaries;
    const order = nativeMixUidOrder(config, summaries.map(({ uid }) => uid));
    const rank = new Map(order.map((uid, index) => [uid, index]));
    return [...summaries].sort((a, b) => (rank.get(a.uid) ?? Infinity) - (rank.get(b.uid) ?? Infinity));
}

function collectInMemorySummariesForNative(worldName, domRows = null) {
    const cached = getCachedWorldInfoEntrySummaries(worldName);
    if (cached.length > 0) return cached;
    if (_currentBook === worldName && _loadedSummaries.length > 0) {
        return _loadedSummaries;
    }
    const rows = Array.isArray(domRows)
        ? domRows
        : (typeof document !== 'undefined'
            ? [...document.querySelectorAll('#world_popup_entries_list .world_entry[uid]')]
            : []);
    if (rows.length === 0) return [];
    return rows.map((row) => {
        const uid = String(row.getAttribute?.('uid') ?? '').trim();
        if (!uid) return null;
        const commentEl = row.querySelector?.('textarea[name="comment"], .we-title');
        const keysEl = row.querySelector?.('textarea[name="key"], input[name="key"]');
        const contentEl = row.querySelector?.('textarea[name="content"]');
        const rawComment = String(commentEl?.value ?? commentEl?.textContent ?? '');
        const rawKeys = String(keysEl?.value ?? keysEl?.textContent ?? '');
        const keys = rawKeys.split(',').map((k) => k.trim()).filter(Boolean);
        return {
            uid,
            comment: rawComment.trim(),
            rawComment,
            keys,
            content: String(contentEl?.value ?? ''),
        };
    }).filter(Boolean);
}

async function moveNativeEntry(worldName, uid, drop) {
    if (!worldName || _writingToggle) return { ok: false };
    const callbacks = _callbacks;
    const settings = getSettings();
    const config = getBookConfigMutable(settings, worldName);
    const uidKey = String(uid);
    if (isDatabaseAutoGroupingEnabled(settings, worldName, config)) {
        await loadDatabaseAutoGroupForBook(worldName, config, { requireCurrent: false });
        if (_callbacks !== callbacks) return { ok: false };
        const nativeSummaries = collectInMemorySummariesForNative(worldName);
        const readonlyUids = getDatabaseGroupingView(nativeSummaries, config, worldName).readOnlyUids;
        if (readonlyUids.has(uidKey)) {
            showToast('info', '数据库自动管理条目为只读，无法拖拽调整分组');
            return { ok: false, readonly: true };
        }
    }
    const beforeConfig = cloneBookConfig(config);
    // R64: read the cached worldbook rows only; dragging writes plugin settings, never host data.
    const cachedUids = getCachedWorldInfoEntryUids(worldName);
    const plan = planNativeMixMove(config, cachedUids.length ? cachedUids : getVisibleNativeEditorEntryUids(), uid, drop);
    if (!plan?.changed || _callbacks !== callbacks) return { ok: false };
    config.nativeMixOrder = plan.tokens;
    if (plan.groupId === SPECIAL_GROUP_UNGROUPED) delete config.assignments[uidKey];
    else config.assignments[uidKey] = plan.groupId;
    pushUndoAction(worldName, { config: beforeConfig, label: '撤回条目移动' });
    saveBookConfigWithCleanEmpty(settings, worldName, config);
    syncAllNativeEntryPoints();
    if (_isOpen && _currentBook === worldName) {
        _loadedSummaries = sortSummariesByNativeMix(worldName, _loadedSummaries);
        renderBodyAndFooterOnly();
    }
    return { ok: true, groupId: plan.groupId, undoToken: _undoStacks.get(worldName)?.at(-1) || null };
}

function changeNativeGroupDisplay(worldName, change) {
    if (!worldName || _writingToggle) return;
    const settings = getSettings();
    const config = getBookConfigMutable(settings, worldName);
    const before = cloneBookConfig(config);
    if (!change(config)) return;
    pushUndoSnapshot(worldName, before);
    saveBookConfigWithCleanEmpty(settings, worldName, config);
    syncAllNativeEntryPoints();
    if (_isOpen && _currentBook === worldName) {
        _freezePinnedOrder = false;
        renderBodyAndFooterOnly();
    }
}

export function isEntryGroupsModalOpen() {
    return _isOpen;
}

export function getCurrentModalWorldName() {
    return _isOpen ? _currentBook : '';
}

export function syncEntryGroupsTheme() {
    document.querySelectorAll('.weg-modal, .weg-floating-menu').forEach(applyModalThemeAttributes);
    if (getNativeGroupingPreferences().active) _nativeView?.syncNativeEntryGroupsTheme();
}

async function loadBookIntoModal(worldName, { silent = false, preserveSelection = false } = {}) {
    const loadGeneration = ++_bookLoadGeneration;
    const chatGeneration = _chatGeneration;
    const clean = String(worldName ?? '').trim();
    const bookChanged = _currentBook !== clean;
    if (bookChanged) {
        _databaseRefreshGeneration += 1;
        _databasePendingRefresh = null;
    }
    _currentBook = clean;
    if (bookChanged) {
        _presetResult = null;
        _editingPresetId = '';
        const presetInput = document.getElementById('weg-preset-name');
        if (presetInput) presetInput.value = '';
        _filteredCollapsed.clear();
        _databaseExpandedSections.clear();
        _navigationGroupId = '';
    }
    _loadError = '';
    if (!preserveSelection) {
        _selectedUids.clear();
    }
    if (bookChanged || !preserveSelection) {
        clearAllEditors();
        _visibleRenderLimit = INCREMENTAL_RENDER_STEP;
        _freezePinnedOrder = false;
    }

    if (!clean) {
        _loadedSummaries = [];
        _greetingCharName = '';
        _greetingIndex = null;
        renderModalContents();
        return { status: 'empty', bookName: clean, loadGeneration, chatGeneration };
    }

    const settings = getSettings();
    if (settings.lastOpenedBook !== clean) {
        settings.lastOpenedBook = clean;
        notifySettingsChanged();
    }

    _loadingBook = true;
    syncDatabaseTableUpdateBinding(normalizeBookConfig(settings.books?.[clean]));
    if (!silent || isDatabaseAutoGroupingEnabled(settings, clean)) {
        renderModalContents();
    }

    if (isDatabaseAutoGroupingEnabled(settings, clean)) {
        try {
            await ensureDatabaseAutoGroupModule(clean, normalizeBookConfig(settings.books?.[clean]));
        } catch (error) {
            if (!_isOpen || _currentBook !== clean || loadGeneration !== _bookLoadGeneration || chatGeneration !== _chatGeneration) {
                return { status: 'stale', bookName: clean, loadGeneration, chatGeneration };
            }
            _loadingBook = false;
            _loadError = '数据库条目分类器加载失败，请重试';
            _databaseRefreshState = 'error';
            _loadedSummaries = [];
            renderModalContents();
            return { status: 'error', bookName: clean, loadGeneration, chatGeneration, error: error?.message || String(error) };
        }
    }

    const [bookResult, greetResult] = await Promise.allSettled([
        loadWorldbookSummariesUncached(clean),
        settings.syncGreetingTags !== false
            ? resolveGreetingCoordinationForBook(clean, { allowFetchShallow: false })
            : Promise.resolve({ characterName: '', greetingIndex: null }),
    ]);
    if (!_isOpen || _currentBook !== clean || loadGeneration !== _bookLoadGeneration || chatGeneration !== _chatGeneration) {
        return { status: 'stale', bookName: clean, loadGeneration, chatGeneration };
    }

    _loadingBook = false;
    const bookRes = bookResult.status === 'fulfilled' ? bookResult.value : { ok: false, error: bookResult.reason?.message || '读取世界书失败' };
    const greetRes = greetResult.status === 'fulfilled' ? greetResult.value : { characterName: '', greetingIndex: null };
    if (!bookRes?.ok) {
        _loadError = bookRes?.error || '读取世界书失败';
        if (isDatabaseAutoGroupingEnabled(getSettings(), clean)) _databaseRefreshState = 'error';
        _loadedSummaries = [];
        _greetingCharName = '';
        _greetingIndex = null;
        renderModalContents();
        return { status: 'error', bookName: clean, loadGeneration, chatGeneration };
    }

    _loadError = '';
    if (isDatabaseAutoGroupingEnabled(getSettings(), clean)) {
        _databaseRefreshState = _databaseRefreshMode === 'manual' ? 'manual' : 'ready';
    }
    _loadedSummaries = sortSummariesByNativeMix(clean, bookRes.summaries);
    _greetingCharName = greetRes.characterName || '';
    _greetingIndex = greetRes.greetingIndex || null;
    void _greetingCharName;

    const curSettings = getSettings();
    if (curSettings.books?.[clean]) {
        const validSet = new Set(_loadedSummaries.map((e) => e.uid));
        const removed = pruneOrphanAssignments(curSettings.books[clean], validSet);
        if (removed > 0) {
            saveBookConfigWithCleanEmpty(curSettings, clean, curSettings.books[clean]);
        }
    }

    if (_selectedUids.size > 0) {
        const validSet = new Set(_loadedSummaries.map((e) => e.uid));
        for (const uid of [..._selectedUids]) {
            if (!validSet.has(uid)) _selectedUids.delete(uid);
        }
    }

    renderModalContents();
    return { status: 'ready', bookName: clean, loadGeneration, chatGeneration };
}

export async function refreshOpenModalBook({ silent = false } = {}) {
    if (!_isOpen || !_currentBook) return { status: 'stale', bookName: _currentBook, loadGeneration: _bookLoadGeneration, chatGeneration: _chatGeneration };
    const bookName = _currentBook;
    const chatGeneration = _chatGeneration;
    if (_writingToggle) {
        retainDatabaseRefreshRequest(bookName, chatGeneration);
        return { status: 'busy', bookName, loadGeneration: _bookLoadGeneration, chatGeneration };
    }
    _freezePinnedOrder = false;
    const loadGeneration = _bookLoadGeneration + 1;
    try {
        if (_openEditors.size > 0) return await handleExternalEntriesUpdated(bookName);
        return await loadBookIntoModal(bookName, { silent, preserveSelection: true });
    } catch (error) {
        return { status: 'error', bookName, loadGeneration, chatGeneration, error: error?.message || String(error) };
    }
}

export function handleEntryGroupsChatChanged() {
    const chatGeneration = ++_chatGeneration;
    const bookName = _currentBook;
    const refreshGeneration = ++_databaseRefreshGeneration;
    if (_isOpen && (!bookName || !isDatabaseAutoGroupingEnabled(getSettings(), bookName))) {
        syncDatabaseTableUpdateBinding(normalizeBookConfig(getSettings().books?.[bookName]));
        renderBodyAndFooterOnly();
        return;
    }
    if (_isOpen && bookName && isDatabaseAutoGroupingEnabled(getSettings(), bookName)) {
        _databaseRefreshState = 'refreshing';
        // WHY: Paint the new chat's pending state immediately; stale loads are intentionally ignored without a render.
        renderBodyAndFooterOnly();
        void refreshOpenModalBook({ silent: true }).then((outcome) => {
            if (_isOpen && _currentBook === bookName && _chatGeneration === chatGeneration
                && _databaseRefreshGeneration === refreshGeneration && outcome?.bookName === bookName
                && outcome?.chatGeneration === chatGeneration && outcome?.loadGeneration === _bookLoadGeneration
                && isDatabaseAutoGroupingEnabled(getSettings(), bookName)) {
                _databaseRefreshState = outcome.status === 'ready' ? 'ready' : outcome.status === 'error' ? 'error' : _databaseRefreshState;
                renderBodyAndFooterOnly();
            }
        }).catch(() => {
            const failedOutcome = { status: 'error', bookName, loadGeneration: _bookLoadGeneration, chatGeneration };
            if (_isOpen && _currentBook === bookName && _chatGeneration === chatGeneration
                && _databaseRefreshGeneration === refreshGeneration && failedOutcome.loadGeneration === _bookLoadGeneration
                && isDatabaseAutoGroupingEnabled(getSettings(), bookName)) {
                _databaseRefreshState = failedOutcome.status;
                renderBodyAndFooterOnly();
            }
        });
    }
}

export async function handleExternalEntriesUpdated(worldName, { showToastOnComplete = false } = {}) {
    const clean = String(worldName ?? '').trim();
    if (!_isOpen || !clean || _currentBook !== clean) return { status: 'stale', bookName: clean, loadGeneration: _bookLoadGeneration, chatGeneration: _chatGeneration };
    if (_writingToggle) {
        retainDatabaseRefreshRequest(clean, _chatGeneration);
        return { status: 'busy', bookName: clean, loadGeneration: _bookLoadGeneration, chatGeneration: _chatGeneration };
    }
    const loadGeneration = ++_bookLoadGeneration;
    const chatGeneration = _chatGeneration;

    if (isDatabaseAutoGroupingEnabled(getSettings(), clean)) {
        try {
            const module = await ensureDatabaseAutoGroupModule(clean);
            if (!_isOpen || _currentBook !== clean || loadGeneration !== _bookLoadGeneration || chatGeneration !== _chatGeneration) {
                return { status: 'stale', bookName: clean, loadGeneration, chatGeneration };
            }
            if (isDatabaseAutoGroupingEnabled(getSettings(), clean) && !module) {
                _databaseRefreshState = 'error';
                _loadError = '数据库条目分类器尚未就绪';
                renderBodyAndFooterOnly();
                return { status: 'error', bookName: clean, loadGeneration, chatGeneration };
            }
        } catch (error) {
            if (_isOpen && _currentBook === clean && loadGeneration === _bookLoadGeneration && chatGeneration === _chatGeneration) {
                _databaseRefreshState = 'error';
                _loadError = '数据库条目分类器加载失败，请重试';
                renderBodyAndFooterOnly();
            }
            return { status: 'error', bookName: clean, loadGeneration, chatGeneration, error: error?.message || String(error) };
        }
    }

    let bookRes;
    try { bookRes = await loadWorldbookSummariesUncached(clean); }
    catch (error) { bookRes = { ok: false, error: error?.message || '刷新世界书失败' }; }
    if (!_isOpen || _currentBook !== clean || loadGeneration !== _bookLoadGeneration || chatGeneration !== _chatGeneration) {
        return { status: 'stale', bookName: clean, loadGeneration, chatGeneration };
    }
    if (!bookRes.ok) {
        _loadError = bookRes.error || '刷新世界书失败';
        if (isDatabaseAutoGroupingEnabled(getSettings(), clean)) _databaseRefreshState = 'error';
        renderBodyAndFooterOnly();
        if (showToastOnComplete) {
            showToast('error', bookRes.error || '刷新世界书失败');
        }
        return { status: 'error', bookName: clean, loadGeneration, chatGeneration };
    }

    _loadError = '';
    _loadedSummaries = sortSummariesByNativeMix(clean, bookRes.summaries);
    const curSettings = getSettings();
    if (curSettings.books?.[clean]) {
        const validSet = new Set(_loadedSummaries.map((e) => e.uid));
        const removed = pruneOrphanAssignments(curSettings.books[clean], validSet);
        if (removed > 0) {
            saveBookConfigWithCleanEmpty(curSettings, clean, curSettings.books[clean]);
        }
    }

    const openUids = [..._openEditors.keys()];
    for (const uid of openUids) {
        const state = _openEditors.get(uid);
        if (!state || state.worldName !== clean || state.loading || state.saving) continue;

        const entryRes = await loadWorldbookEntryForEditUncached(clean, uid);
        if (!_isOpen || _currentBook !== clean || loadGeneration !== _bookLoadGeneration
            || chatGeneration !== _chatGeneration || _openEditors.get(uid) !== state) {
            return { status: 'stale', bookName: clean, loadGeneration, chatGeneration };
        }

        const latestSnap = entryRes.ok ? entryRes.entry : null;
        const rec = reconcileAccordionDraftOnExternalRefresh(state, latestSnap);

        if (rec.action === 'close') {
            collapseAccordionEditorImmediate(uid, { skipRender: true });
            continue;
        }
        if (rec.action === 'warn-deleted') {
            state.externalDeleted = true;
            state.externalStale = true;
            const panelEl = _mountedEditorEls.get(uid);
            if (panelEl) updateAccordionPanelChrome(panelEl, state);
            continue;
        }
        if (rec.action === 'update-clean') {
            state.initialSnapshot = rec.nextInitial;
            state.draft = rec.nextDraft;
            state.dirty = false;
            state.externalStale = false;
            state.externalDeleted = false;
            const panelEl = _mountedEditorEls.get(uid);
            if (panelEl) {
                applySnapshotToMountedForm(panelEl, state);
                updateAccordionPanelChrome(panelEl, state);
            }
            continue;
        }
        if (rec.action === 'keep-dirty-unchanged') {
            state.externalStale = false;
            state.externalDeleted = false;
            continue;
        }
        if (rec.action === 'mark-external-stale') {
            state.initialSnapshot = rec.nextInitial;
            state.externalStale = true;
            state.externalDeleted = false;
            state.dirty = computeEditDirty(state.initialSnapshot, state.draft);
            const panelEl = _mountedEditorEls.get(uid);
            if (panelEl) updateAccordionPanelChrome(panelEl, state);
        }
    }

    renderBodyAndFooterOnly();
    return { status: 'ready', bookName: clean, loadGeneration, chatGeneration };
}

export function handleExternalWorldbookRenamed(oldName, newName) {
    if (_undoStacks.has(oldName)) {
        const actions = _undoStacks.get(oldName);
        for (const action of actions) {
            if (action.previousProfile?.worldName === oldName) {
                action.previousProfile = { ...action.previousProfile, worldName: newName };
            }
        }
        _undoStacks.set(newName, actions);
        _undoStacks.delete(oldName);
    }
    if (_currentBook === oldName) {
        _currentBook = newName;
    }
    for (const state of _openEditors.values()) {
        if (state && state.worldName === oldName) {
            state.worldName = newName;
        }
    }
    if (_isOpen) {
        renderModalContents();
    }
}

export function handleExternalWorldbookDeleted(deletedNames) {
    const delSet = new Set((deletedNames || []).map((n) => String(n ?? '').trim()).filter(Boolean));
    for (const name of delSet) {
        _undoStacks.delete(name);
    }
    for (const [uid, state] of [..._openEditors.entries()]) {
        if (state && delSet.has(state.worldName)) {
            collapseAccordionEditorImmediate(uid, { skipRender: true });
        }
    }
    if (delSet.has(_currentBook)) {
        _batchMode = false;
        _selectedUids.clear();
        if (_submodal && BOOK_SCOPED_SUBMODAL_TYPES.has(_submodal.type)) {
            closeSubmodal();
        }
    }
    if (_isOpen && delSet.has(_currentBook)) {
        const settings = getSettings();
        const fallback = getPreferredDefaultBook(settings);
        void loadBookIntoModal(fallback, { silent: false, preserveSelection: false });
    } else if (_isOpen) {
        renderModalContents();
    } else if (delSet.has(_currentBook)) {
        _currentBook = '';
    }
}

function ensureModalShell() {
    let backdrop = document.getElementById(MODAL_BACKDROP_ID);
    if (backdrop) {
        syncDatabaseAutoGroupingControl(backdrop);
        return backdrop;
    }

    backdrop = document.createElement('div');
    backdrop.id = MODAL_BACKDROP_ID;
    backdrop.className = 'weg-modal-backdrop';
    applyTauriSurface(backdrop, 'backdrop');
    backdrop.addEventListener('wbo:popover-close', closeEntryGroupsModal);

    backdrop.addEventListener('click', (ev) => {
        if (ev.target === backdrop) {
            ev.stopPropagation();
        }
    });

    const databaseRuntimeAvailable = Boolean(getDatabaseRuntimeApi());
    const modal = document.createElement('div');
    modal.className = 'weg-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', '世界书条目分组');
    applyTauriSurface(modal, 'fullscreen-window');
    applyModalThemeAttributes(modal);

    modal.innerHTML = `
        <div class="weg-view weg-list-view" id="weg-list-view">
            <header class="weg-header" data-weg-drag-handle="1">
                <div class="weg-header-title-wrap">
                    <nav class="weg-page-tabs" role="tablist" aria-label="条目管理页面">
                        <button type="button" class="weg-filter-pill is-active" data-weg-page="entries" id="weg-page-entries" role="tab" aria-selected="true" aria-controls="weg-body">条目分组</button>
                        <button type="button" class="weg-filter-pill" data-weg-page="presets" id="weg-page-presets" role="tab" aria-selected="false" aria-controls="weg-save-bar">开关方案</button>
                    </nav>
                    <span class="weg-header-stats" id="weg-header-stats"></span>
                </div>
                <div class="weg-header-actions">
                    <button type="button" class="weg-icon-btn wbo-icon-btn" id="weg-btn-settings" title="外观与联动设置" aria-label="设置">
                        <i class="fa-solid fa-sliders" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="weg-icon-btn wbo-icon-btn" data-wbo-fullscreen-btn="entry-groups" title="还原窗口后可移动和调整大小">
                        <i class="fa-solid fa-compress" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="weg-icon-btn wbo-icon-btn weg-close-btn" id="weg-btn-close" title="关闭窗口" aria-label="关闭">
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                </div>
            </header>

            <div class="weg-toolbar">
                <div class="weg-book-bar">
                    <select class="weg-select weg-book-select" id="weg-book-select" aria-label="选择世界书"></select>
                    <button type="button" class="weg-icon-btn" id="weg-btn-refresh" title="重新读取当前世界书状态" aria-label="刷新">
                        <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                    </button>
                </div>
                <div class="weg-filter-bar">
                    <div class="weg-search-wrap">
                        <i class="fa-solid fa-magnifying-glass weg-search-icon" aria-hidden="true"></i>
                        <input type="search" class="weg-input weg-search-input" id="weg-search-input" aria-label="搜索条目" placeholder="搜索条目标题、触发词、正文或 UID..." autocomplete="off" spellcheck="false" />
                        <button type="button" class="weg-clear-input-btn" id="weg-search-clear" title="清空搜索词" hidden>清空</button>
                    </div>
                </div>
            </div>

            ${databaseRuntimeAvailable ? `<div class="weg-database-auto-control" id="weg-database-auto-control">
                <label class="weg-database-auto-label">
                    <input type="checkbox" id="weg-auto-database-grouping" />
                    <span>自动整理数据库条目</span>
                </label>
                <span class="weg-database-auto-status" id="weg-database-auto-status" role="status">选择世界书后可开启</span>
            </div>` : ''}

            <div class="weg-list-tools">
                <div class="weg-group-tools">
                    <button type="button" class="weg-btn weg-btn-subtle" id="weg-btn-auto-detect" title="预览按条目特征建议的分组">
                        <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> 自动分组
                    </button>
                    <button type="button" class="weg-btn weg-btn-primary" id="weg-btn-new-group">
                        <i class="fa-solid fa-folder-plus" aria-hidden="true"></i> 新建分组
                    </button>
                    <button type="button" class="weg-btn weg-batch-toggle" data-weg-footer-action="enter-batch" aria-pressed="false">
                        <i class="fa-solid fa-list-check" aria-hidden="true"></i> 多选
                    </button>
                </div>
                <div class="weg-filter-tools">
                    <div class="weg-quick-filters" id="weg-quick-filters" role="tablist" aria-label="快捷筛选">
                        <button type="button" class="weg-filter-pill is-active" data-weg-filter="all" role="tab" aria-selected="true">全部</button>
                        <button type="button" class="weg-filter-pill is-pin-pill" id="weg-filter-pinned-pill" data-weg-filter="pinned" role="tab" aria-selected="false">
                            <i class="fa-solid fa-star" aria-hidden="true"></i>
                            <span>已置顶</span>
                            <span class="weg-filter-pill-count" id="weg-filter-pinned-count">(0)</span>
                        </button>
                        <button type="button" class="weg-filter-pill" data-weg-filter="enabled" role="tab" aria-selected="false">已开启</button>
                        <button type="button" class="weg-filter-pill" data-weg-filter="disabled" role="tab" aria-selected="false">已关闭</button>
                    </div>
                    <button type="button" class="weg-btn weg-collapse-all" id="weg-collapse-all" aria-controls="weg-body" hidden>
                        <i class="fa-solid fa-angles-up" aria-hidden="true"></i> <span>全部折叠</span>
                    </button>
                </div>
            </div>

            <nav class="weg-group-navigation" id="weg-group-navigation" aria-label="定位到分组" hidden>
                <div class="weg-group-nav-list" id="weg-group-nav-list"></div>
                <button type="button" class="weg-icon-btn weg-group-nav-expand" id="weg-group-nav-expand" aria-label="展开所有分组" title="展开所有分组" aria-expanded="false" aria-controls="weg-group-nav-list" hidden><i class="fa-solid fa-angles-down" aria-hidden="true"></i></button>
            </nav>

            <div class="weg-save-bar" id="weg-save-bar" role="tabpanel" aria-labelledby="weg-page-presets" hidden></div>

            <main class="weg-body" id="weg-body"></main>

            <footer class="weg-footer" id="weg-footer"></footer>
        </div>

        <div class="weg-submodal-host" id="weg-submodal-host" hidden></div>
    `;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    stopStDrawerCollapsePropagation(modal);
    const subHost = modal.querySelector('#weg-submodal-host');
    if (subHost) stopStDrawerCollapsePropagation(subHost);
    wireShellEvents(modal);

    return backdrop;
}

function syncDatabaseAutoGroupingControl(backdrop) {
    const existing = backdrop?.querySelector('#weg-database-auto-control');
    if (!getDatabaseRuntimeApi()) {
        existing?.remove();
        return;
    }
    if (existing) return;
    const control = document.createElement('div');
    control.className = 'weg-database-auto-control';
    control.id = 'weg-database-auto-control';
    control.innerHTML = `<label class="weg-database-auto-label">
        <input type="checkbox" id="weg-auto-database-grouping" />
        <span>自动整理数据库条目</span>
    </label>
    <span class="weg-database-auto-status" id="weg-database-auto-status" role="status" hidden></span>`;
    backdrop.querySelector('.weg-toolbar')?.insertAdjacentElement('afterend', control);
}

function requestCloseEntryGroupsModal() {
    const dirtyUids = getDirtyEditorUids();
    if (dirtyUids.length > 0) {
        _submodal = {
            type: 'confirm-discard',
            scope: 'modal',
            nextAction: 'close',
            dirtyCount: dirtyUids.length,
        };
        renderSubmodalHost();
        return;
    }
    closeEntryGroupsModal({ force: true });
}

function wireShellEvents(modal) {
    modal.querySelector('.weg-page-tabs')?.addEventListener('click', (ev) => {
        const button = ev.target.closest?.('[data-weg-page]');
        if (!button) return;
        closeFloatingMenu();
        _activePage = button.dataset.wegPage;
        getSettings().lastEntryPage = _activePage;
        notifySettingsChanged();
        syncEntryPage(modal);
    });
    const closeBtn = modal.querySelector('#weg-btn-close');
    const newGroupBtn = modal.querySelector('#weg-btn-new-group');
    const autoDetectBtn = modal.querySelector('#weg-btn-auto-detect');
    const settingsBtn = modal.querySelector('#weg-btn-settings');
    const bookSelect = modal.querySelector('#weg-book-select');
    const refreshBtn = modal.querySelector('#weg-btn-refresh');
    const searchInput = modal.querySelector('#weg-search-input');
    const searchClearBtn = modal.querySelector('#weg-search-clear');
    let searchInputTimer = 0;
    const quickFiltersEl = modal.querySelector('#weg-quick-filters');
    const saveBarEl = modal.querySelector('#weg-save-bar');
    const bodyEl = modal.querySelector('#weg-body');
    const footerEl = modal.querySelector('#weg-footer');
    if (bodyEl) bindEntryGroupReordering(bodyEl, {
        isAllowed: () => !_writingToggle && !_savingEntryOrder && !_batchMode && !_searchQuery.trim() && _statusFilter === 'all',
        onMove: async (draggedUid, targetUid, after) => {
            const worldName = _currentBook;
            let readonlyUids = new Set();
            let previousUids = [];
            _savingEntryOrder = true;
            try {
                const bookConfig = normalizeBookConfig(getSettings().books?.[worldName]);
                const result = await saveWorldbookEntriesOrderDirect(worldName, (entries) => {
                    const summaries = extractWorldbookEntrySummaries({ entries });
                    readonlyUids = getDatabaseGroupingView(summaries, bookConfig, worldName).readOnlyUids;
                    if (readonlyUids.has(String(draggedUid)) || readonlyUids.has(String(targetUid))) return [];
                    previousUids = summaries.map(({ uid }) => uid);
                    const proposed = planEntryGroupOrder(entries, bookConfig, draggedUid, targetUid, after);
                    return preserveDatabaseReadonlyOrder(previousUids, proposed, readonlyUids);
                }, { excludeUids: () => readonlyUids });
                if (!result.ok) { showToast('error', result.error || '保存条目顺序失败'); return; }
                if (result.updatedCount > 0) {
                    if (_isOpen && _currentBook === worldName) {
                        const rank = new Map(result.orderedUids.map((uid, index) => [uid, index]));
                        _loadedSummaries.sort((a, b) => (rank.get(a.uid) ?? Infinity) - (rank.get(b.uid) ?? Infinity));
                        renderBodyAndFooterOnly();
                    }
                    // Keep the native drawer's free-mix order in sync with the manager's row order.
                    const settings = getSettings();
                    const config = getBookConfigMutable(settings, worldName);
                    const targetGroup = config.assignments[String(targetUid)] || SPECIAL_GROUP_UNGROUPED;
                    const drop = targetGroup === SPECIAL_GROUP_UNGROUPED
                        ? { kind: 'top', targetUid, after }
                        : { kind: 'member', targetUid, after };
                    const plan = planNativeMixMove(config, previousUids, draggedUid, drop);
                    if (plan?.changed) {
                        config.nativeMixOrder = plan.tokens;
                        saveBookConfigWithCleanEmpty(settings, worldName, config);
                        syncAllNativeEntryPoints();
                    }
                }
            } finally {
                _savingEntryOrder = false;
            }
        },
    });
    const setBatchMode = (active) => {
        _batchMode = active;
        _selectedUids.clear();
        renderBodyAndFooterOnly();
    };
    modal.querySelector('.weg-batch-toggle')?.addEventListener('click', () => setBatchMode(!_batchMode));

    closeBtn?.addEventListener('click', () => requestCloseEntryGroupsModal());

    newGroupBtn?.addEventListener('click', () => {
        if (!_currentBook) {
            showToast('warning', '请先选择一本世界书');
            return;
        }
        openGroupFormSubmodal(null);
    });

    autoDetectBtn?.addEventListener('click', () => {
        if (!_currentBook || _loadedSummaries.length === 0) {
            showToast('warning', '当前世界书暂无可识别条目');
            return;
        }
        void openAutoDetectSubmodal();
    });

    settingsBtn?.addEventListener('click', () => {
        openSettingsSubmodal();
    });

    bookSelect?.addEventListener('change', (ev) => {
        const nextBook = String(ev.target?.value ?? '').trim();
        if (nextBook === _currentBook) return;
        const dirtyUids = getDirtyEditorUids();
        if (dirtyUids.length > 0) {
            if (bookSelect instanceof HTMLSelectElement) {
                // WHY: dirty confirmation can reject the switch. Keep the old option and discard the tentative one.
                bookSelect.value = _currentBook;
                if (bookSelect.dataset.wboGroupedControl === '1') {
                    for (const option of [...bookSelect.options]) if (!option.selected) option.remove();
                }
            }
            _submodal = {
                type: 'confirm-discard',
                scope: 'modal',
                nextAction: 'switch-book',
                targetBook: nextBook,
                dirtyCount: dirtyUids.length,
            };
            renderSubmodalHost();
            return;
        }
        _batchMode = false;
        _selectedUids.clear();
        void loadBookIntoModal(nextBook, { silent: false, preserveSelection: false });
    });

    refreshBtn?.addEventListener('click', () => {
        if (!_currentBook) return;
        _freezePinnedOrder = false;
        if (_openEditors.size > 0) {
            void handleExternalEntriesUpdated(_currentBook, { showToastOnComplete: true });
        } else {
            void loadBookIntoModal(_currentBook, { silent: false, preserveSelection: true });
        }
    });

    modal.addEventListener('change', (event) => {
        const databaseAutoToggle = event.target;
        if (!(databaseAutoToggle instanceof HTMLInputElement) || databaseAutoToggle.id !== 'weg-auto-database-grouping' || !_currentBook) return;
        const targetBook = _currentBook;
        const settings = getSettings();
        const bookConfig = getBookConfigMutable(settings, targetBook);
        bookConfig.databaseAutoGrouping = databaseAutoToggle.checked;
        const view = getDatabaseGroupingView(_loadedSummaries, bookConfig, targetBook);
        for (const uid of view.readOnlyUids) _selectedUids.delete(uid);
        saveBookConfigWithCleanEmpty(settings, targetBook, bookConfig);
        refreshDatabaseAutoGroupingForPreference(targetBook);
        renderBodyAndFooterOnly();
    });

    if (searchInput instanceof HTMLInputElement) {
        const applySearchInput = () => {
            if (_searchQuery !== searchInput.value) _filteredCollapsed.clear();
            _searchQuery = searchInput.value;
            pruneSelectedUidsToVisible();
            _visibleRenderLimit = INCREMENTAL_RENDER_STEP;
            if (searchClearBtn instanceof HTMLElement) {
                searchClearBtn.hidden = !_searchQuery;
            }
            renderBodyAndFooterOnly();
        };
        searchInput.addEventListener('compositionstart', () => {
            _isComposing = true;
            if (searchInputTimer) {
                clearTimeout(searchInputTimer);
                searchInputTimer = 0;
            }
        });
        searchInput.addEventListener('compositionend', () => {
            _isComposing = false;
            if (searchInputTimer) {
                clearTimeout(searchInputTimer);
                searchInputTimer = 0;
            }
            applySearchInput();
        });
        searchInput.addEventListener('input', (event) => {
            if (_isComposing || event?.isComposing) return;
            if (searchInputTimer) clearTimeout(searchInputTimer);
            if (!searchInput.value) {
                searchInputTimer = 0;
                applySearchInput();
                return;
            }
            searchInputTimer = setTimeout(() => {
                searchInputTimer = 0;
                applySearchInput();
            }, 150);
        });
    }

    searchClearBtn?.addEventListener('click', () => {
        if (searchInput instanceof HTMLInputElement) {
            searchInput.value = '';
            if (isDesktopAutoFocusAllowed()) searchInput.focus({ preventScroll: true });
        }
        _searchQuery = '';
        pruneSelectedUidsToVisible();
        _filteredCollapsed.clear();
        _visibleRenderLimit = INCREMENTAL_RENDER_STEP;
        if (searchClearBtn instanceof HTMLElement) searchClearBtn.hidden = true;
        renderBodyAndFooterOnly();
    });

    quickFiltersEl?.addEventListener('click', (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        const pill = target?.closest('[data-weg-filter]');
        if (!(pill instanceof HTMLElement)) return;
        const nextFilter = pill.getAttribute('data-weg-filter') || 'all';
        if (!['all', 'pinned', 'enabled', 'disabled'].includes(nextFilter)) return;
        if (nextFilter !== _statusFilter) _filteredCollapsed.clear();
        _statusFilter = /** @type {any} */ (nextFilter);
        pruneSelectedUidsToVisible();
        _visibleRenderLimit = INCREMENTAL_RENDER_STEP;
        _freezePinnedOrder = false;
        renderBodyAndFooterOnly();
    });

    modal.querySelector('#weg-group-navigation')?.addEventListener('click', (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        const nav = modal.querySelector('#weg-group-navigation');
        if (target?.closest('#weg-group-nav-expand')) {
            nav.classList.toggle('is-expanded');
            measureGroupNavigation();
            return;
        }
        const button = target?.closest('[data-weg-group-nav]');
        if (!button) return;
        navigateToGroup(button.getAttribute('data-weg-group-nav'));
    });

    saveBarEl?.addEventListener('click', (ev) => {
        const button = ev.target.closest?.('[data-weg-preset-action], [data-weg-change-filter]');
        if (!button || button.disabled) return;
        if (button.dataset.wegChangeFilter) {
            _presetChangeFilter = button.dataset.wegChangeFilter;
            _presetChangeLimit = 60;
            renderSaveBindingBar(saveBarEl);
        } else void handlePresetAction(button);
    });

    // Author presets remain separate from user-owned switch snapshots.
    saveBarEl?.addEventListener('change', async (ev) => {
        const sel = ev.target instanceof HTMLSelectElement ? ev.target : null;
        if (!sel || sel.id !== 'weg-preset-greeting-select' || sel.value === '') return;
        const swipeIdx = Number.parseInt(sel.value, 10);
        sel.value = '';
        if (!Number.isInteger(swipeIdx) || !_currentBook || !_greetingIndex || _writingToggle) return;

        const targetBook = _currentBook;
        const callbacks = _callbacks;
        const chatKey = getCurrentChatSaveContext()?.chatKey;
        const previousProfile = getActiveChatBoundProfile(targetBook).profile;
        _writingToggle = true;
        renderBodyAndFooterOnly();
        try {
            const res = await applyGreetingPresetToWorldbook(targetBook, _greetingIndex, swipeIdx, { isCurrent: () => _callbacks === callbacks });
            if (_callbacks !== callbacks) return;
            if (!res.ok) {
                showToast('error', res.error || '套用开场方案失败');
                return;
            }
            rememberPresetSwitch(targetBook, res, res.routeLabel, { chatKey: res.boundChatKey || (res.savedToChat ? chatKey : ''), previousProfile: res.undoProfileBefore ?? previousProfile });
            showToast('success', `已套用「${res.routeLabel}」${res.savedToChat ? '，并保存聊天快照' : ''}`);
        } catch (error) {
            showToast('error', `切换失败：${error?.message || ''}`);
        } finally {
            if (_callbacks === callbacks) setGroupToggleBusy(false, targetBook);
        }
    });

    saveBarEl?.addEventListener('click', (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        const btn = target.closest('[data-weg-save-action]');
        if (!(btn instanceof HTMLElement) || btn.hasAttribute('disabled')) return;

        const action = btn.getAttribute('data-weg-save-action');
        if (action === 'bind-current') {
            if (!_currentBook || _loadedSummaries.length === 0) return;
            const prof = recordStateIntoActiveChatIfMatching(_currentBook, _loadedSummaries, {
                greetingIndex: _greetingIndex,
                force: true,
            });
            if (prof) {
                syncAllNativeEntryPoints();
                renderBodyAndFooterOnly();
                showToast('success', '已保存当前聊天快照');
            }
        } else if (action === 'unbind-current') {
            saveActiveChatBoundProfile(null);
            syncAllNativeEntryPoints();
            renderBodyAndFooterOnly();
            showToast('info', '已清除聊天快照，当前开关不变');
        }
    });

    bodyEl?.addEventListener('click', async (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;

        const databaseCollapse = target.closest('[data-weg-db-collapse]');
        if (databaseCollapse instanceof HTMLButtonElement) {
            ev.stopPropagation();
            const groupId = databaseCollapse.dataset.wegDbCollapse || '';
            const wasExpanded = _databaseExpandedSections.has(groupId);
            if (wasExpanded) _databaseExpandedSections.delete(groupId);
            else _databaseExpandedSections.add(groupId);
            renderBodyAndFooterOnly();
            recordFoldTraceBranch('entry-groups', {
                kind: 'db-group-collapse',
                branch: wasExpanded ? 'applied:collapse' : 'applied:expand',
                targetEl: databaseCollapse,
                stateBefore: wasExpanded ? 'expanded' : 'collapsed',
            });
            return;
        }

        const deletedActionBtn = target.closest('[data-weg-deleted-action]');
        if (deletedActionBtn instanceof HTMLElement) {
            ev.stopPropagation();
            const action = deletedActionBtn.getAttribute('data-weg-deleted-action');
            const uid = deletedActionBtn.getAttribute('data-weg-deleted-uid') || '';
            const state = uid ? _openEditors.get(uid) : null;
            if (!uid || !state) return;
            if (action === 'copy') {
                state.syncDraftFromDom?.();
                const text = formatOrphanedDraftText(state);
                if (!text) {
                    showToast('info', '草稿内容为空');
                    return;
                }
                const ok = await copyTextToClipboard(text);
                showToast(ok ? 'success' : 'warning', ok ? `已复制「${entryDisplayLabel(uid)}」草稿` : '复制失败，请手动全选下方草稿复制');
            } else if (action === 'discard') {
                collapseAccordionEditorImmediate(uid, { skipRender: true });
                renderBodyAndFooterOnly();
                showToast('info', `已放弃「${entryDisplayLabel(uid)}」的未保存草稿`);
            }
            return;
        }

        if (target.closest('.weg-acc-panel')) {
            return;
        }

        const loadMoreBtn = target.closest('#weg-btn-load-more-60');
        if (loadMoreBtn instanceof HTMLElement) {
            _visibleRenderLimit = Number.isFinite(_visibleRenderLimit)
                ? _visibleRenderLimit + INCREMENTAL_RENDER_STEP
                : INCREMENTAL_RENDER_STEP;
            renderBodyAndFooterOnly();
            return;
        }

        const loadAllBtn = target.closest('#weg-btn-load-all');
        if (loadAllBtn instanceof HTMLElement) {
            _visibleRenderLimit = Infinity;
            renderBodyAndFooterOnly();
            return;
        }

        const pinGrpBtn = target.closest('[data-weg-pin-group]');
        if (pinGrpBtn instanceof HTMLElement) {
            ev.stopPropagation();
            const groupId = pinGrpBtn.getAttribute('data-weg-pin-group') || '';
            if (groupId) togglePinGroup(groupId);
            return;
        }

        const grpToggle = target.closest('[data-weg-group-toggle]');
        if (grpToggle instanceof HTMLElement) {
            ev.stopPropagation();
            const groupId = grpToggle.getAttribute('data-weg-group-toggle') || '';
            void handleGroupToggle(groupId);
            return;
        }

        const grpMenuBtn = target.closest('[data-weg-group-menu]');
        if (grpMenuBtn instanceof HTMLElement) {
            ev.stopPropagation();
            const groupId = grpMenuBtn.getAttribute('data-weg-group-menu') || '';
            openGroupActionsMenu(grpMenuBtn, groupId);
            return;
        }

        const batchCheck = target.closest('[data-weg-group-batch]');
        if (batchCheck instanceof HTMLInputElement) {
            ev.stopPropagation();
            const groupId = batchCheck.dataset.wegGroupBatch;
            const bookCfg = getBookConfigMutable(getSettings(), _currentBook);
            const visibleUidSet = getFilteredVisibleEntryUidSet(bookCfg);
            toggleSelectedEntries(getGroupEntryUids(bookCfg, groupId).filter((uid) => visibleUidSet.has(uid)));
            return;
        }

        const grpHeader = target.closest('[data-weg-group-header]');
        if (grpHeader instanceof HTMLElement) {
            const groupId = grpHeader.getAttribute('data-weg-group-header') || '';
            toggleGroupCollapse(groupId, grpHeader);
            return;
        }

        const pinEntryBtn = target.closest('[data-weg-pin-entry]');
        if (pinEntryBtn instanceof HTMLElement) {
            ev.stopPropagation();
            const uid = pinEntryBtn.getAttribute('data-weg-pin-entry') || '';
            if (uid) togglePinEntry(uid);
            return;
        }

        const entryToggle = target.closest('[data-weg-entry-toggle]');
        if (entryToggle instanceof HTMLElement) {
            ev.stopPropagation();
            const uid = entryToggle.getAttribute('data-weg-entry-toggle') || '';
            const nextEnabled = entryToggle.getAttribute('data-weg-next-enabled') === '1';
            void handleEntryToggle(uid, nextEnabled);
            return;
        }

        const entryMenuBtn = target.closest('[data-weg-entry-menu]');
        if (entryMenuBtn instanceof HTMLElement) {
            ev.stopPropagation();
            const uid = entryMenuBtn.getAttribute('data-weg-entry-menu') || '';
            openEntryActionsMenu(entryMenuBtn, uid);
            return;
        }

        const entryRow = target.closest('[data-weg-entry-row]');
        if (entryRow instanceof HTMLElement) {
            const uid = entryRow.getAttribute('data-weg-entry-row') || '';
            if (!uid) return;
            if (_batchMode) {
                const selected = !_selectedUids.has(uid);
                if (selected) _selectedUids.add(uid);
                else _selectedUids.delete(uid);
                entryRow.classList.toggle('is-selected', selected);
                const countEl = footerEl?.querySelector('.weg-footer-status strong');
                if (countEl) countEl.textContent = String(_selectedUids.size);
                const moveBtn = footerEl?.querySelector('[data-weg-footer-action="batch-move"]');
                if (moveBtn instanceof HTMLButtonElement) moveBtn.disabled = _selectedUids.size === 0;
                return;
            }
            if (!target.closest('button, input, select, a, .weg-switch, .weg-more-btn, .weg-pin-btn')) {
                void toggleAccordionEditor(uid);
            }
        }
    });

    footerEl?.addEventListener('click', (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        const actionBtn = target.closest('[data-weg-footer-action]');
        if (!(actionBtn instanceof HTMLElement) || actionBtn.hasAttribute('disabled')) return;

        const action = actionBtn.getAttribute('data-weg-footer-action');
        if (action === 'exit-batch') {
            setBatchMode(false);
        } else if (action === 'select-visible') {
            toggleSelectAllVisibleEntries();
        } else if (action === 'batch-move') {
            if (_selectedUids.size === 0) {
                showToast('info', '请先点击条目勾选要移动的项');
                return;
            }
            openBatchMoveSubmodal([..._selectedUids]);
        } else if (action === 'undo') {
            void undoWorldbookGroupChange(_currentBook);
        }
    });

    if (_modalKeydownCleanup) {
        _modalKeydownCleanup();
        _modalKeydownCleanup = null;
    }
    const onModalKeydown = (ev) => {
        if (!_isOpen) return;
        const targetEl = ev.target instanceof Element ? ev.target : null;
        const accPanel = targetEl?.closest?.('.weg-acc-panel');
        const accUid = accPanel?.getAttribute('data-weg-acc-uid') || '';
        const accState = accUid ? _openEditors.get(accUid) : null;

        if (ev.isComposing || _isComposing || accState?.composing || ev.keyCode === 229) return;

        if (ev.key === 'Escape') {
            if (closeGroupedSelectControl(bookSelect)) {
                ev.stopPropagation();
                return;
            }
            if (_submodal) {
                ev.stopPropagation();
                closeSubmodal();
                return;
            }
            if (accUid && accState) {
                ev.stopPropagation();
                requestCollapseAccordionEditor(accUid);
            }
            return;
        }

        if (accUid && accState && !_submodal && (ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
            ev.preventDefault();
            void handleSaveAccordionEntry(accUid);
        }
    };
    modal.addEventListener('keydown', onModalKeydown);
    _modalKeydownCleanup = () => {
        modal.removeEventListener('keydown', onModalKeydown);
        if (searchInputTimer) {
            clearTimeout(searchInputTimer);
            searchInputTimer = 0;
        }
    };
}

export async function openEntryGroupsModal(opts = {}) {
    if (typeof document === 'undefined') return;
    const requestedBook = String(opts?.worldName ?? '').trim();

    const settings = getSettings();
    _activePage = settings.lastEntryPage === 'presets' ? 'presets' : 'entries';
    const backdrop = ensureModalShell();
    const modal = backdrop.querySelector('.weg-modal');
    if (modal instanceof HTMLElement) {
        applyModalThemeAttributes(modal);
    }

    clearAllEditors();
    _visibleRenderLimit = INCREMENTAL_RENDER_STEP;
    _freezePinnedOrder = false;

    const reopening = !_isOpen;
    _isOpen = true;
    backdrop.hidden = false;
    bringOverlayToFront(backdrop);
    if (!_groupNavigationCleanup) {
        const navigation = backdrop.querySelector('#weg-group-navigation');
        let frame = 0;
        const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
            if (frame) return;
            frame = requestAnimationFrame(() => { frame = 0; measureGroupNavigation(); });
        }) : null;
        resize?.observe(navigation);
        _groupNavigationCleanup = () => {
            resize?.disconnect();
            if (frame) cancelAnimationFrame(frame);
        };
    }
    if (modal instanceof HTMLElement && !_foldTraceCleanup) {
        _foldTraceCleanup = attachFoldGestureTrace(modal, {
            panel: 'entry-groups',
            matchTarget: (t) => {
                const dbBtn = t.closest('[data-weg-db-collapse]');
                if (dbBtn) return { kind: 'db-group-collapse', el: dbBtn };
                if (t.closest('[data-weg-pin-group], [data-weg-group-toggle], [data-weg-group-menu], [data-weg-group-batch]')) return null;
                const grpHeader = t.closest('[data-weg-group-header]');
                if (grpHeader) return { kind: 'group-collapse', el: grpHeader };
                if (t.closest('.weg-acc-panel, button, input, select, a, .weg-switch, .weg-more-btn, .weg-pin-btn')) return null;
                const entryRow = t.closest('[data-weg-entry-row]');
                if (entryRow) return { kind: 'entry-accordion', el: entryRow };
                return null;
            },
            readDomState: (el) => {
                if (!(el instanceof Element)) return 'unknown';
                if (!el.isConnected) return 'detached';
                if (el.hasAttribute('data-weg-group-header') || el.hasAttribute('data-weg-db-collapse')) {
                    const exp = el.getAttribute('aria-expanded');
                    if (exp === 'true') return 'expanded';
                    if (exp === 'false') return 'collapsed';
                    return el.closest('.weg-group-card')?.classList.contains('is-collapsed') ? 'collapsed' : 'expanded';
                }
                if (el.hasAttribute('data-weg-entry-row')) {
                    return el.classList.contains('is-expanded') ? 'expanded' : 'collapsed';
                }
                return 'unknown';
            },
        });
    }
    if (modal instanceof HTMLElement && !_windowInteractCleanup) {
        const winCleanup = attachModalWindowControls(modal, modal.querySelector('[data-weg-drag-handle]'), { ensureVisibleOnMount: true });
        const adaptiveCleanup = applyPanelAdaptiveFlags(modal);
        _windowInteractCleanup = () => {
            try { winCleanup?.(); } catch { /* ignore */ }
            try { adaptiveCleanup?.(); } catch { /* ignore */ }
        };
    } else if (reopening) {
        modal?.dispatchEvent(new Event('wbo:window-reopened'));
    }

    const names = getWorldNames();
    let targetBook = '';
    if (requestedBook && names.includes(requestedBook)) {
        targetBook = requestedBook;
    } else if (_currentBook && names.includes(_currentBook)) {
        targetBook = _currentBook;
    } else {
        targetBook = getPreferredDefaultBook(settings);
    }

    await loadBookIntoModal(targetBook, { silent: false, preserveSelection: false });

    if (!isNarrowViewport() && _activePage === 'entries') {
        const searchInput = backdrop.querySelector('#weg-search-input');
        if (searchInput instanceof HTMLInputElement) {
            requestAnimationFrame(() => {
                if (searchInput.isConnected && isDesktopAutoFocusAllowed()) searchInput.focus({ preventScroll: true });
            });
        }
    }
}

function closeEntryGroupsModal() {
    flushHostScrollGuard();
    closeFloatingMenu();
    _bookLoadGeneration += 1;
    _databaseRefreshGeneration += 1;
    _databaseTableUpdateBinding.dispose();
    clearTimeout(_databaseRefreshTimer);
    _databaseRefreshTimer = null;
    _databasePendingRefresh = null;
    _databaseRefreshState = 'off';
    _databaseRefreshMode = 'off';
    setDatabaseAutoGroupingDiagnostic({ enabled: false, recognizedCount: 0, refreshState: 'off' });
    _databaseExpandedSections.clear();
    _submodal?.bulk?.controller.abort();
    _submodal = null;
    _isOpen = false;
    _loadingBook = false;
    _loadError = '';
    _loadedSummaries = [];
    _greetingCharName = '';
    _greetingIndex = null;
    _presetResult = null;
    _editingPresetId = '';
    _batchMode = false;
    _filteredCollapsed.clear();
    _selectedUids.clear();
    _visibleRenderLimit = INCREMENTAL_RENDER_STEP;
    _freezePinnedOrder = false;
    _sessionGroupOrder = [];
    _groupNavigationCleanup?.();
    _groupNavigationCleanup = null;
    _foldTraceCleanup?.();
    _foldTraceCleanup = null;
    _navigationSections = [];
    _navigationGroupId = '';
    clearAllEditors();

    if (typeof document !== 'undefined') {
        const backdrop = document.getElementById(MODAL_BACKDROP_ID);
        if (backdrop) {
            closeGroupedSelectControl(backdrop.querySelector('#weg-book-select'));
            backdrop.hidden = true;
            const bodyEl = backdrop.querySelector('#weg-body');
            if (bodyEl) bodyEl.innerHTML = '';
            const navigation = backdrop.querySelector('#weg-group-navigation');
            if (navigation) {
                navigation.hidden = true;
                navigation.classList.remove('is-expanded');
                navigation.querySelector('#weg-group-nav-list').innerHTML = '';
            }
            const subHost = backdrop.querySelector('#weg-submodal-host');
            if (subHost instanceof HTMLElement) {
                subHost.hidden = true;
                subHost.innerHTML = '';
            }
            if (!document.querySelector('.wbo-modal-overlay')) {
                wakeHostChatAfterLastOverlayClose(backdrop);
            }
        }
    }
}

export function teardownPanels() {
    setNativeGroupingRequested(false, { persist: false });
    _callbacks = null;
    _writingToggle = false;
    _savingEntryOrder = false;
    closeEntryGroupsModal();
    if (_windowInteractCleanup) {
        _windowInteractCleanup();
        _windowInteractCleanup = null;
    }
    if (_modalKeydownCleanup) {
        _modalKeydownCleanup();
        _modalKeydownCleanup = null;
    }
    _undoStacks.clear();
    if (typeof document !== 'undefined') {
        const backdropEl = document.getElementById(MODAL_BACKDROP_ID);
        if (backdropEl) {
            try {
                cleanupOverlayWindowControls(backdropEl);
            } finally {
                backdropEl.remove();
            }
        }
        if (_nativeEntryChoiceOverlay) closeSubModal({ overlay: _nativeEntryChoiceOverlay });
        _nativeEntryChoiceOverlay = null;
        _nativeView?.removeNativeEntryGroups();
        removeNativeEntryPoint();
    }
}

async function undoWorldbookGroupChange(worldName) {
    const stack = _undoStacks.get(worldName);
    const action = stack?.at(-1);
    if (!action || _writingToggle || (_loadingBook && _currentBook === worldName)) return;
    if (action.config) {
        let restoredOrder = action.orderUids;
        if (action.orderUids) {
            const callbacks = _callbacks;
            let readonlyUids = new Set();
            // WHY: An order undo recorded before enabling database grouping cannot restore derived rows' slots or config.
            setGroupToggleBusy(true);
            try {
                const result = await saveWorldbookEntriesOrderDirect(worldName, (entries) => {
                    if (_callbacks !== callbacks) return [];
                    const config = normalizeBookConfig(getSettings().books?.[worldName]);
                    const summaries = extractWorldbookEntrySummaries({ entries });
                    readonlyUids = getDatabaseGroupingView(summaries, config, worldName).readOnlyUids;
                    restoredOrder = preserveDatabaseReadonlyOrder(
                        summaries.map(({ uid }) => uid), action.orderUids, readonlyUids,
                    );
                    return restoredOrder;
                }, { excludeUids: () => readonlyUids });
                if (_callbacks !== callbacks) return;
                if (!result.ok) { showToast('error', result.error || '撤回条目移动失败'); return; }
                restoredOrder = result.orderedUids || restoredOrder;
                if (_currentBook === worldName) {
                    const rank = new Map(restoredOrder.map((uid, index) => [uid, index]));
                    _loadedSummaries.sort((a, b) => (rank.get(a.uid) ?? Infinity) - (rank.get(b.uid) ?? Infinity));
                }
            } finally { if (_callbacks === callbacks) setGroupToggleBusy(false); }
        }
        stack.pop();
        if (_currentBook === worldName) _freezePinnedOrder = false;
        const current = normalizeBookConfig(getSettings().books?.[worldName]);
        saveBookConfigWithCleanEmpty(getSettings(), worldName, {
            ...mergeDatabaseAutoGroupingUndoConfig(action.config, current),
            togglePresets: current.togglePresets,
            toggleBackup: current.toggleBackup,
        });
        syncAllNativeEntryPoints();
        if (action.orderUids) _nativeView?.applyNativeEntryOrder(worldName, restoredOrder || action.orderUids);
        if (_isOpen && _currentBook === worldName) renderModalContents();
        showToast('info', '已撤销上一步分组操作');
        return;
    }

    const callbacks = _callbacks;
    try {
        setGroupToggleBusy(true);
        const result = await applyWorldbookTogglePlan(worldName,
            () => _callbacks === callbacks ? action.togglePlan : new Map(), { preserveNativePosition: true });
        if (_callbacks !== callbacks) return;
        if (!result.ok) {
            showToast('error', result.error || '撤销整组开关失败');
            return;
        }
        const index = stack.lastIndexOf(action);
        if (index !== -1) stack.splice(index, 1);
        if (action.pausedGroupStates) {
            const settings = getSettings();
            const config = normalizeBookConfig(settings.books?.[worldName]);
            config.pausedGroupStates = action.pausedGroupStates;
            saveBookConfigWithCleanEmpty(settings, worldName, config);
        }
        adoptGroupToggleSummaries(worldName, result.summaries);
        if (action.chatKey && action.chatKey === getCurrentChatSaveContext()?.chatKey) {
            if (action.presetSwitch) saveActiveChatBoundProfile(action.previousProfile || null);
            else recordStateIntoActiveChatIfMatching(worldName, result.summaries, {
                greetingIndex: _currentBook === worldName ? _greetingIndex : null,
                force: action.forceBindChat,
            });
        }
        if (action.presetSwitch && _currentBook === worldName && _presetResult) {
            _presetResult = { ..._presetResult, undone: true, changes: [] };
        }
        showToast('info', '已撤回上一步开关操作');
    } catch (error) {
        showToast('error', `撤销未完成，请重试。${error?.message || ''}`);
    } finally {
        if (_callbacks === callbacks) setGroupToggleBusy(false, worldName);
    }
}

function setGroupToggleBusy(busy, updatedBook) {
    _writingToggle = busy;
    syncAllNativeEntryPoints();
    if (_isOpen) {
        if (_currentBook === updatedBook) renderModalContents();
        else renderBodyAndFooterOnly();
    }
    if (!busy) flushPendingDatabaseRefresh();
}

function handleGroupToggle(groupId, targetEnabled, options) {
    if (!_loadingBook) return toggleWorldbookGroup(_currentBook, groupId, targetEnabled, options);
}

async function toggleWorldbookGroup(worldName, groupId, targetEnabled, { forceBindChat = false, allEnabled = false } = {}) {
    if (!worldName || _writingToggle) return;
    let bookCfg = normalizeBookConfig(getSettings().books?.[worldName]);
    let group = bookCfg.groups.find((item) => item.id === groupId);
    if (!group && groupId !== SPECIAL_GROUP_UNGROUPED) return;
    const chatKey = getCurrentChatSaveContext()?.chatKey;
    const callbacks = _callbacks;
    let action;
    let pausedBefore;

    try {
        setGroupToggleBusy(true);
        const result = await applyWorldbookTogglePlan(worldName, (summaries) => {
            if (_callbacks !== callbacks) return new Map();
            bookCfg = normalizeBookConfig(getSettings().books?.[worldName]);
            group = bookCfg.groups.find((item) => item.id === groupId);
            pausedBefore = cloneBookConfig(bookCfg).pausedGroupStates;
            const actionableSummaries = getDatabaseActionableSummaries(summaries, bookCfg, worldName);
            action = computeRememberedGroupToggle(actionableSummaries, bookCfg, groupId, targetEnabled, { allEnabled });
            targetEnabled = action.targetEnabled;
            return action.plan;
        }, { preserveNativePosition: true });
        if (_callbacks !== callbacks) return;
        if (!result.ok) {
            showToast('error', result.error || '切换整组开关失败');
            return;
        }
        if (action) {
            const settings = getSettings();
            const config = normalizeBookConfig(settings.books?.[worldName]);
            config.pausedGroupStates = action.pausedGroupStates;
            saveBookConfigWithCleanEmpty(settings, worldName, config);
        }
        ensureOperationBackup(worldName, result);
        adoptGroupToggleSummaries(worldName, result.summaries);

        const activatingRoute = group?.mode === GROUP_MODES.IF_LINE && targetEnabled
            && result.summaries.some((entry) => !entry.isPureBanner && !entry.disabled && bookCfg.assignments[entry.uid] === groupId);
        let bound = null;
        if (chatKey === getCurrentChatSaveContext()?.chatKey && (group?.mode !== GROUP_MODES.SCENE || forceBindChat)) {
            bound = recordStateIntoActiveChatIfMatching(worldName, result.summaries, {
                preferredIfGroupId: activatingRoute ? group.id : '',
                customLabel: activatingRoute ? group.name : '',
                greetingIndex: _currentBook === worldName ? _greetingIndex : null,
                force: forceBindChat,
            });
        }
        if (result.changedCount > 0) {
            pushUndoAction(worldName, {
                togglePlan: new Map(result.appliedChanges.map(({ uid, disabled }) => [uid, !disabled])),
                pausedGroupStates: pausedBefore,
                chatKey: bound ? chatKey : '',
                forceBindChat,
            });
        }

        if (activatingRoute) {
            showToast('success', bound
                ? `已切换本档阶段至「${group.name}」`
                : `已切换至「${group.name}」，其余 IF 线已自动关闭`);
        }
    } catch (error) {
        showToast('error', `整组切换未完成，请重试。${error?.message || ''}`);
    } finally {
        if (_callbacks === callbacks) setGroupToggleBusy(false, worldName);
    }
}

function syncEntryToggleBusyInPlace() {
    const backdrop = typeof document !== 'undefined' ? document.getElementById(MODAL_BACKDROP_ID) : null;
    if (!backdrop) return;
    backdrop.querySelectorAll('[data-weg-entry-toggle], [data-weg-group-toggle]').forEach((btn) => {
        if (btn instanceof HTMLButtonElement) btn.disabled = _writingToggle || _loadingBook;
    });
    updateUndoButtonInPlace(backdrop);
}

function entryDisplayLabel(uid) {
    const hit = _loadedSummaries.find((entry) => String(entry.uid) === String(uid));
    return hit?.title || hit?.rawComment || `条目 #${uid}`;
}

function syncEntryToggleResultInPlace(backdrop, changedUids) {
    if (!backdrop || !_currentBook) return;
    const settings = getSettings();
    const bookCfg = normalizeBookConfig(settings.books?.[_currentBook]);
    for (const uid of changedUids) {
        const entry = _loadedSummaries.find((item) => item.uid === uid);
        const row = backdrop.querySelector(`.weg-entry-row[data-weg-entry-row="${cssEsc(uid)}"]`);
        if (!entry || !(row instanceof HTMLElement)) continue;
        const enabled = !entry.disabled;
        row.classList.toggle('is-disabled', !enabled);
        const btn = row.querySelector(`[data-weg-entry-toggle="${cssEsc(uid)}"]`);
        if (btn instanceof HTMLElement) {
            btn.classList.toggle('is-on', enabled);
            btn.setAttribute('aria-checked', enabled ? 'true' : 'false');
            btn.setAttribute('data-weg-next-enabled', enabled ? '0' : '1');
            if (btn instanceof HTMLButtonElement) btn.disabled = _writingToggle;
        }
    }
    const actionable = getDatabaseActionableSummaries(_loadedSummaries, bookCfg);
    backdrop.querySelectorAll('.weg-group-card[data-weg-group-card]').forEach((card) => {
        if (!(card instanceof HTMLElement)) return;
        const gid = card.getAttribute('data-weg-group-card') || '';
        const group = bookCfg.groups.find((item) => item.id === gid);
        const entries = actionable.filter((entry) => (bookCfg.assignments[entry.uid] || SPECIAL_GROUP_UNGROUPED) === gid);
        if (!group && gid !== SPECIAL_GROUP_UNGROUPED) return;
        const enabledCount = entries.filter((entry) => !entry.disabled).length;
        const total = entries.length;
        const switchOn = group?.mode === GROUP_MODES.RADIO ? enabledCount > 0 : enabledCount === total && total > 0;
        const partial = !switchOn && enabledCount > 0;
        const hasEnabled = enabledCount > 0;
        const toggleLabel = hasEnabled ? '关闭整组并记住搭配' : bookCfg.pausedGroupStates[gid] ? '恢复上次搭配' : '开启整组条目';
        const countEl = card.querySelector('.weg-group-count');
        if (countEl) countEl.textContent = `${enabledCount}/${total}`;
        const switchBtn = card.querySelector('[data-weg-group-toggle]');
        if (switchBtn instanceof HTMLElement) {
            switchBtn.classList.toggle('is-on', switchOn);
            switchBtn.classList.toggle('is-partial', partial);
            switchBtn.setAttribute('aria-checked', switchOn ? 'true' : 'false');
            switchBtn.setAttribute('aria-label', `${toggleLabel}：${group?.name || '未分组'}`);
            switchBtn.setAttribute('title', toggleLabel);
            if (switchBtn instanceof HTMLButtonElement) switchBtn.disabled = total === 0 || _writingToggle;
        }
    });
    updateQuickFilterBar(backdrop, bookCfg);
    updateUndoButtonInPlace(backdrop);
}

async function handleEntryToggle(uid, targetEnabled) {
    if (!_currentBook || _writingToggle || _loadingBook) return;
    const settings = getSettings();
    const bookCfg = getBookConfigMutable(settings, _currentBook);
    const plan = computeEntryTogglePlan(_loadedSummaries, bookCfg, uid, targetEnabled);
    if (plan.size === 0) return;

    _writingToggle = true;
    syncEntryToggleBusyInPlace();

    const targetBook = _currentBook;
    let res;
    try {
        res = await applyWorldbookTogglePlan(targetBook, plan);
    } catch (error) {
        res = { ok: false, error: error?.message || '切换条目状态失败' };
    } finally {
        _writingToggle = false;
        flushPendingDatabaseRefresh();
    }

    if (!_isOpen || _currentBook !== targetBook) {
        if (_isOpen) {
            renderBodyAndFooterOnly();
        }
        return;
    }
    if (!res.ok) {
        showToast('error', res.error || '切换条目状态失败');
        if (_statusFilter === 'enabled' || _statusFilter === 'disabled') renderBodyAndFooterOnly();
        else {
            syncEntryToggleBusyInPlace();
            syncEntryToggleResultInPlace(document.getElementById(MODAL_BACKDROP_ID), [...plan.keys()]);
        }
        return;
    }

    adoptGroupToggleSummaries(targetBook, res.summaries);
    recordStateIntoActiveChatIfMatching(targetBook, _loadedSummaries, {
        greetingIndex: _greetingIndex,
    });
    syncAllNativeEntryPoints();
    if (_statusFilter === 'enabled' || _statusFilter === 'disabled') {
        renderBodyAndFooterOnly();
    } else {
        syncEntryToggleBusyInPlace();
        syncEntryToggleResultInPlace(document.getElementById(MODAL_BACKDROP_ID), [...plan.keys()]);
    }
}

function adoptGroupToggleSummaries(worldName, summaries) {
    if (!_isOpen || _currentBook !== worldName) return;
    _loadedSummaries = summaries;
    for (const [openUid, state] of _openEditors.entries()) {
        if (state && !state.dirty && state.initialSnapshot) {
            const matchSum = _loadedSummaries.find((s) => s.uid === openUid);
            if (matchSum && Boolean(state.initialSnapshot.enabled) !== !matchSum.disabled) {
                state.initialSnapshot.enabled = !matchSum.disabled;
                if (state.draft) state.draft.enabled = !matchSum.disabled;
                const panelEl = _mountedEditorEls.get(openUid);
                if (panelEl) applySnapshotToMountedForm(panelEl, state);
            }
        }
    }
}

function togglePinGroup(groupId) {
    if (!_currentBook || _loadingBook) return;
    const settings = getSettings();
    const bookCfg = getBookConfigMutable(settings, _currentBook);
    const snapshot = cloneBookConfig(bookCfg);
    const res = setGroupPinned(bookCfg, groupId);
    if (!res.changed) return;

    pushUndoSnapshot(_currentBook, snapshot);
    _freezePinnedOrder = true;
    saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);

    const backdrop = typeof document !== 'undefined' ? document.getElementById(MODAL_BACKDROP_ID) : null;
    if (backdrop) {
        const card = backdrop.querySelector(`.weg-group-card[data-weg-group-card="${cssEsc(groupId)}"]`);
        if (card instanceof HTMLElement) {
            card.classList.toggle('is-pinned', res.pinned);
            const pinBtn = card.querySelector(`[data-weg-pin-group="${cssEsc(groupId)}"]`);
            updatePinButtonElement(pinBtn, res.pinned, 'group');
        }
        updateQuickFilterBar(backdrop, bookCfg);
        updateUndoButtonInPlace(backdrop);
    }
}

function togglePinEntry(uid) {
    if (!_currentBook || _loadingBook) return;
    const settings = getSettings();
    const bookCfg = getBookConfigMutable(settings, _currentBook);
    const snapshot = cloneBookConfig(bookCfg);
    const res = setEntryPinned(bookCfg, uid);
    if (!res.changed) return;

    pushUndoSnapshot(_currentBook, snapshot);
    saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);

    const backdrop = typeof document !== 'undefined' ? document.getElementById(MODAL_BACKDROP_ID) : null;
    syncAllNativeEntryPoints();
    if (_statusFilter === 'pinned') {
        renderBodyAndFooterOnly();
    } else if (backdrop) {
        const row = backdrop.querySelector(`.weg-entry-row[data-weg-entry-row="${cssEsc(uid)}"]`);
        if (row instanceof HTMLElement) {
            row.classList.toggle('is-pinned', res.pinned);
            const pinBtn = row.querySelector(`[data-weg-pin-entry="${cssEsc(uid)}"]`);
            updatePinButtonElement(pinBtn, res.pinned, 'entry');
        }
        updateQuickFilterBar(backdrop, bookCfg);
        updateUndoButtonInPlace(backdrop);
    }
}

function renderModalContents() {
    if (!_isOpen || typeof document === 'undefined') return;
    const backdrop = document.getElementById(MODAL_BACKDROP_ID);
    if (!backdrop) return;

    const modal = backdrop.querySelector('.weg-modal');
    if (modal instanceof HTMLElement) {
        applyModalThemeAttributes(modal);
    }

    const bookSelect = backdrop.querySelector('#weg-book-select');
    if (bookSelect instanceof HTMLSelectElement) {
        const names = getWorldNames();
        const current = names.includes(_currentBook) ? _currentBook : names[0];
        const lightweight = canVirtualizeGroupedSelect();
        const visible = lightweight && current ? [current] : names;
        bookSelect.disabled = !names.length;
        bookSelect.innerHTML = names.length ? visible
            .map(n => '<option value="' + esc(n) + '"' + (n === current ? ' selected' : '') + '>' + esc(n) + '</option>').join('')
            : '<option value="">暂无可用世界书</option>';
        attachGroupedSelectControl(bookSelect, {
            collapseCharByDefault: false, diagnosticRole: 'entry-group', candidateSource: getWorldNames,
        });
    }

    renderBodyAndFooterOnly();
    renderSubmodalHost();
}
