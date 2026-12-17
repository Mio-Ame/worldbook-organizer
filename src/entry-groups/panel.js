/**
 * Worldbook Entry Groups — Group editor and chat-bound route controls.
 */

import {
    applyPanelAdaptiveFlags, applyPanelFontToElement, attachModalWindowControls, bringOverlayToFront, closeSubModal, createSubModal, getPanelTheme, isDesktopAutoFocusAllowed, openConfirmDialog, UNDO_SVG } from '../panel-window.js';
import { syncGroupChevronIcon } from '../group-chevron-icon.js';
import { restoreContentAnchor, scrollContentToItem } from '../content-scroll.js';

import {
    ENTRY_ACTIVATION_MODES,
    GROUP_MODES,
    SPECIAL_GROUP_UNGROUPED,
    VALID_EDITOR_HEIGHTS,
    WORLD_INFO_POSITION,
    applyAutoGroupProposals,
    applyTextareaTabIndent,
    buildGroupedView,
    cloneBookConfig,
    collectOrphanedOpenDrafts,
    computeEditDirty,
    computeEntryTogglePlan,
    computeRememberedGroupToggle,
    countPinnedEntries,
    createGroupId,
    createTextareaHistory,
    detectAutoGroups,
    estimateEntryTokens,
    extractWorldbookEntrySummaries,
    findNextMatchInText,
    formatGreetingCommentTag,
    formatOrphanedDraftText,
    isBookConfigEmpty,
    matchEntries,
    normalizeAutoGroupSchemes,
    normalizeBookConfig,
    normalizeKeywordList,
    parseEntryKeywordsInput,
    pruneOrphanAssignments,
    reconcileAccordionDraftOnExternalRefresh,
    removeGroupFromBookConfig,
    setEntryPinned,
    setGroupPinned,
    sliceGroupedSectionsForRender,
} from './core.js';
import {
    applyGreetingPresetToWorldbook,
    applyTauriSurface,
    applyWorldbookTogglePlan,
    copyTextToClipboard,
    detectHostColorScheme,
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
    locateEntryInNativeEditor,
    loadWorldbookSummariesUncached,
    recordStateIntoActiveChatIfMatching,
    resolveGreetingCoordinationForBook,
    saveActiveChatBoundProfile,
    saveWorldbookEntryEdit,
    showToast,
} from './host.js';
import { removeNativeEntryPoint, syncNativeEntryPoint } from './native-entry-point.js';
import { attachGroupedSelectControl, closeGroupedSelectControl } from '../native-filter.js';
import { saveWorldbookEntriesOrderDirect } from '../host.js';
import { bindEntryGroupReordering, nativeMixUidOrder, planEntryGroupOrder, planNativeGroupMove, planNativeMixMove } from './entry-reorder.js';
import { captureTogglePreset, computeTogglePresetPlan, upsertTogglePreset } from './toggle-presets.js';
import { renderTogglePresetResult, renderTogglePresetsPage } from './toggle-presets-view.js';
import {
    createDatabaseTableUpdateBinding,
    getDatabaseRuntimeApi,
    loadDatabaseAutoGroupModule,
    mergeDatabaseAutoGroupingUndoConfig,
    peekDatabaseAutoGroupModule,
    setDatabaseAutoGroupingDiagnostic,
} from './database-auto-group-runtime.js';
import { isDatabaseAutoGroupingEnabled, isDatabaseAutoGroupingBookPreferenceEnabled } from './database-auto-group-settings.js';
import { loadDatabaseAutoGroupBeforeFreshRead } from './database-auto-group-fresh-read.js';
import { hasAgentWorldbookMeta, stripAgentWorldbookMeta } from '../database-entry-detect.js';

const MODAL_BACKDROP_ID = 'weg-modal-backdrop';
const FLOATING_MENU_ID = 'weg-floating-menu';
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
let _lastSettingsTab = 'appearance';
let _windowInteractCleanup = null;
let _floatingMenuCleanup = null;
let _modalKeydownCleanup = null;
let _groupNavigationCleanup = null;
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
        notifySettingsChanged();
    } else {
        _callbacks.onNativeDisplayChanged?.();
    }
}

function openNativeEntryManager(options) {
    confirmNativeEntryUse(() => void openEntryGroupsModal(options));
}

function confirmNativeEntryUse(onUse) {
    if (!_callbacks) return;
    if (getSettings().nativeEntryChoiceSeen) return onUse();
    if (_nativeEntryChoiceOverlay?.isConnected) return;
    const callbacks = _callbacks;
    const { overlay, modal } = createSubModal('条目分组', `
        <p>是否使用条目分组功能？</p>
        <p class="wbo-subtle-tip">可在「插件面板 → 设置 → 外观与入口 → 条目分组」开启或隐藏入口。</p>
        <div class="wbo-native-entry-choice-actions">
            <button type="button" class="wbo-btn wbo-btn-primary" data-weg-native-entry-choice="use">确定使用</button>
            <button type="button" class="wbo-btn" data-weg-native-entry-choice="hide">不需要，隐藏入口</button>
        </div>
    `, { stack: true, prompt: true });
    modal.classList.add('wbo-native-entry-choice');
    _nativeEntryChoiceOverlay = overlay;
    modal.querySelector('.wbo-modal-close')?.addEventListener('click', () => {
        if (_nativeEntryChoiceOverlay === overlay) _nativeEntryChoiceOverlay = null;
    });
    modal.querySelectorAll('[data-weg-native-entry-choice]').forEach((button) => {
        button.addEventListener('click', () => {
            if (_callbacks !== callbacks || _nativeEntryChoiceOverlay !== overlay || !overlay.isConnected) return;
            _nativeEntryChoiceOverlay = null;
            closeSubModal({ overlay });
            const hide = button.dataset.wegNativeEntryChoice === 'hide';
            const settings = getSettings();
            settings.nativeEntryChoiceSeen = true;
            if (hide) {
                setNativeEntryButtonVisible(false);
                showToast('info', '已隐藏入口。重新开启：插件面板 → 设置 → 外观与入口 → 条目分组。');
            } else {
                setNativeEntryButtonVisible(true);
                if (_callbacks === callbacks) onUse();
            }
        });
    });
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
        getReadOnlyUids: (worldName, rows) => {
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

function getEntryGroupsTheme(settings) {
    const main = getPanelTheme();
    const palette = settings.palette || 'paper';
    const mode = settings.colorMode || 'auto';
    const followsPalette = settings.followMainPalette ?? (palette === 'paper');
    const followsMode = settings.followMainColorMode ?? (mode === 'auto');
    const modePref = followsMode ? main.mode : mode;
    return {
        palette: followsPalette ? (main.palette === 'classic' ? 'paper' : main.palette) : palette,
        mode: modePref === 'auto' ? detectHostColorScheme() : modePref,
    };
}

function parseWegColor(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw || raw === 'transparent') return [0, 0, 0, 0];
    const hex = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (hex) {
        const digits = hex[1].length <= 4 ? [...hex[1]].map((char) => char + char) : hex[1].match(/../g);
        return [parseInt(digits[0], 16), parseInt(digits[1], 16), parseInt(digits[2], 16),
            digits[3] ? parseInt(digits[3], 16) / 255 : 1];
    }
    const srgb = raw.match(/^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/);
    if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255,
        srgb[4] === undefined ? 1 : Number(srgb[4])];
    if (!/^rgba?\(/.test(raw)) return null;
    const parts = raw.match(/[\d.]+/g)?.map(Number) || [];
    if (parts.length < 3) return null;
    return [parts[0], parts[1], parts[2], parts.length >= 4 ? parts[3] : 1];
}

function wegCompositeColor(front, back) {
    const alpha = front[3] + back[3] * (1 - front[3]);
    if (!alpha) return [0, 0, 0, 0];
    return [...front.slice(0, 3).map((value, index) =>
        (value * front[3] + back[index] * back[3] * (1 - front[3])) / alpha), alpha];
}

function wegColorLuminance(color) {
    return color.slice(0, 3).map((value) => {
        const channel = Math.max(0, Math.min(255, value)) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
}

function wegContrastRatio(first, second) {
    const a = wegColorLuminance(first);
    const b = wegColorLuminance(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function wegColorCss(color) {
    const alpha = Math.max(0, Math.min(1, Number.isFinite(color[3]) ? color[3] : 1));
    const channels = color.slice(0, 3).map((value) => Math.round(value)).join(', ');
    return alpha < 0.999 ? `rgba(${channels}, ${Number(alpha.toFixed(3))})` : `rgb(${channels})`;
}

function sampleHostEntryGroupsPalette(mode) {
    const candidates = [document.getElementById('WorldInfo'), document.querySelector('.drawer-content')].filter(Boolean);
    let foreground = null;
    let background = null;
    let quote = null;
    for (const candidate of candidates) {
        const style = getComputedStyle(candidate);
        if (!foreground) {
            const color = parseWegColor(style.color);
            if (color && color[3] > 0.05) foreground = color;
        }
        if (!background) {
            const color = parseWegColor(style.backgroundColor);
            if (color && color[3] > 0.05) background = color;
        }
        if (!quote) {
            const color = parseWegColor(style.getPropertyValue('--SmartThemeQuoteColor'));
            if (color && color[3] > 0.05) quote = color;
        }
    }
    const fallbackBase = mode === 'dark' ? [31, 34, 41, 1] : [245, 245, 245, 1];
    if (!background) background = fallbackBase;
    else if (background[3] < 1) background = wegCompositeColor(background, fallbackBase);
    if (!foreground) foreground = parseWegColor(mode === 'dark' ? '#e2e8f0' : '#1f2329');
    else if (foreground[3] < 1) foreground = wegCompositeColor(foreground, background);
    const safeForeground = wegColorLuminance(background) < 0.5 ? '#e2e8f0' : '#1f2329';
    const chosenForeground = wegContrastRatio(foreground, background) >= 4.5 ? wegColorCss(foreground) : safeForeground;
    const safeAccent = wegColorLuminance(background) < 0.5 ? '#6ab0a6' : '#2f5e58';
    const chosenAccent = quote && quote[3] >= 1 && wegContrastRatio(quote, background) >= 3
        ? wegColorCss(quote) : safeAccent;
    return { foreground: chosenForeground, accent: chosenAccent, background: wegColorCss(background) };
}

function syncHostModalPaletteSample(modalEl, palette, mode) {
    const properties = ['--weg-fg', '--weg-accent', '--weg-bg-elevated-base'];
    if (!modalEl._wegHostSampleSaved) modalEl._wegHostSampleSaved = {};
    if (palette === 'host') {
        for (const property of properties) {
            if (!(property in modalEl._wegHostSampleSaved)) {
                modalEl._wegHostSampleSaved[property] = {
                    value: modalEl.style.getPropertyValue(property),
                    priority: modalEl.style.getPropertyPriority(property),
                };
            }
        }
        const sample = sampleHostEntryGroupsPalette(mode);
        modalEl.style.setProperty('--weg-fg', sample.foreground);
        modalEl.style.setProperty('--weg-accent', sample.accent);
        modalEl.style.setProperty('--weg-bg-elevated-base', sample.background);
        return;
    }
    for (const property of properties) {
        const saved = modalEl._wegHostSampleSaved[property];
        if (!saved) continue;
        if (saved.value) modalEl.style.setProperty(property, saved.value, saved.priority || '');
        else modalEl.style.removeProperty(property);
    }
    delete modalEl._wegHostSampleSaved;
}

function applyModalThemeAttributes(modalEl) {
    if (!modalEl) return;
    const settings = getSettings();
    const { palette, mode } = getEntryGroupsTheme(settings);
    modalEl.setAttribute('data-weg-palette', palette);
    modalEl.classList.toggle('weg-theme-light', mode === 'light');
    modalEl.classList.toggle('weg-theme-dark', mode !== 'light');
    syncHostModalPaletteSample(modalEl, palette, mode);
    applyPanelFontToElement(modalEl, null, settings.mainPanelFont || 'follow');
}

export function syncEntryGroupsTheme() {
    document.querySelectorAll('.weg-modal, .weg-floating-menu').forEach(applyModalThemeAttributes);
    if (getNativeGroupingPreferences().active) _nativeView?.syncNativeEntryGroupsTheme();
}

function closeFloatingMenu() {
    if (_floatingMenuCleanup) {
        _floatingMenuCleanup();
        _floatingMenuCleanup = null;
    }
    if (typeof document !== 'undefined') {
        document.getElementById(FLOATING_MENU_ID)?.remove();
    }
}

function openFloatingMenu(anchorEl, items) {
    const wasOpen = anchorEl?.getAttribute('aria-expanded') === 'true';
    closeFloatingMenu();
    if (!anchorEl || wasOpen || typeof document === 'undefined') return;

    const menu = document.createElement('div');
    menu.id = FLOATING_MENU_ID;
    menu.className = 'weg-floating-menu';
    menu.setAttribute('role', 'menu');
    applyModalThemeAttributes(menu);
    stopStDrawerCollapsePropagation(menu);

    for (const item of items) {
        if (!item) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `weg-floating-menu-item${item.danger ? ' is-danger' : ''}`;
        btn.disabled = Boolean(item.disabled);
        btn.setAttribute('role', 'menuitem');
        btn.innerHTML = `${item.icon ? `<i class="fa-solid ${esc(item.icon)} weg-menu-icon" aria-hidden="true"></i>` : ''}<span>${esc(item.label)}</span>`;
        btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeFloatingMenu();
            if (!item.disabled) item.onClick();
        });
        menu.appendChild(btn);
    }

    document.body.appendChild(menu);
    anchorEl.setAttribute('aria-expanded', 'true');

    const anchorRect = anchorEl.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;

    let left = anchorRect.right - menuRect.width;
    if (left < pad) left = pad;
    if (left + menuRect.width > vw - pad) left = Math.max(pad, vw - menuRect.width - pad);

    const below = vh - pad - anchorRect.bottom - 4;
    const above = anchorRect.top - 4 - pad;
    const openAbove = menuRect.height > below && above > below;
    const height = Math.max(0, Math.min(menuRect.height, openAbove ? above : below));
    const top = openAbove ? anchorRect.top - 4 - height : anchorRect.bottom + 4;

    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.style.maxHeight = `${Math.floor(height)}px`;

    const onOutsidePointer = (ev) => {
        const target = ev.target instanceof Node ? ev.target : null;
        if (target && (menu.contains(target) || anchorEl.contains(target))) return;
        closeFloatingMenu();
    };
    const onEscape = (ev) => {
        if (ev.key === 'Escape') {
            ev.stopPropagation();
            closeFloatingMenu();
        }
    };

    document.addEventListener('pointerdown', onOutsidePointer, true);
    document.addEventListener('keydown', onEscape, true);

    _floatingMenuCleanup = () => {
        anchorEl.setAttribute('aria-expanded', 'false');
        document.removeEventListener('pointerdown', onOutsidePointer, true);
        document.removeEventListener('keydown', onEscape, true);
    };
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
                    <button type="button" class="weg-icon-btn" data-wbo-fullscreen-btn="entry-groups" title="还原窗口后可移动和调整大小">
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
                        <input type="search" class="weg-input weg-search-input" id="weg-search-input" aria-label="搜索条目" placeholder="搜索条目标题、触发词、正文或 UID…" autocomplete="off" spellcheck="false" />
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
                bookSelect.value = _currentBook;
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
            if (_databaseExpandedSections.has(groupId)) _databaseExpandedSections.delete(groupId);
            else _databaseExpandedSections.add(groupId);
            renderBodyAndFooterOnly();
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
        }
    }
}

export function teardownPanels() {
    setNativeGroupingRequested(false);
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
        document.getElementById(MODAL_BACKDROP_ID)?.remove();
        if (_nativeEntryChoiceOverlay) closeSubModal({ overlay: _nativeEntryChoiceOverlay });
        _nativeEntryChoiceOverlay = null;
        _nativeView?.removeNativeEntryGroups();
        removeNativeEntryPoint();
    }
}

function measureGroupNavigation() {
    if (!_isOpen) return;
    const nav = document.getElementById('weg-group-navigation');
    if (!nav || nav.hidden || nav.clientWidth === 0) return;
    const list = nav.querySelector('#weg-group-nav-list');
    const button = nav.querySelector('#weg-group-nav-expand');
    const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
    const items = [...list.children];
    const singleRowWidth = items.reduce((width, item) => width + item.getBoundingClientRect().width, 0)
        + Math.max(0, items.length - 1) * gap;
    const style = getComputedStyle(nav);
    const available = nav.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const overflowing = singleRowWidth > available + 1;
    button.hidden = !overflowing;
    if (!overflowing) nav.classList.remove('is-expanded');
    const expanded = nav.classList.contains('is-expanded');
    button.setAttribute('aria-expanded', String(expanded));
    button.setAttribute('aria-label', expanded ? '收起分组导航' : '展开所有分组');
    button.title = expanded ? '收起分组导航' : '展开所有分组';
    syncGroupChevronIcon(button, expanded);
}

function renderGroupNavigation(sections) {
    _navigationSections = sections.filter((section) => section.visibleEntries.length > 0);
    const nav = document.getElementById('weg-group-navigation');
    if (!nav) return;
    nav.hidden = _navigationSections.length < 2;
    if (!_navigationSections.some(({ id }) => id === _navigationGroupId)) _navigationGroupId = '';
    const list = nav.querySelector('#weg-group-nav-list');
    const scrollLeft = list.scrollLeft;
    list.innerHTML = _navigationSections.map(({ id, name }) => `<button type="button" class="weg-group-nav-pill" data-weg-group-nav="${esc(id)}" aria-controls="weg-body" ${id === _navigationGroupId ? 'aria-current="true"' : ''} title="${esc(name)}">${esc(name)}</button>`).join('');
    list.scrollLeft = scrollLeft;
    measureGroupNavigation();
    const current = list.querySelector('[aria-current="true"]');
    if (!nav.hidden && current && !nav.classList.contains('is-expanded')) {
        const itemBox = current.getBoundingClientRect();
        const listBox = list.getBoundingClientRect();
        const delta = itemBox.left < listBox.left ? itemBox.left - listBox.left : Math.max(0, itemBox.right - listBox.right);
        if (delta) list.scrollLeft += delta;
    }
}

function navigateToGroup(groupId) {
    const target = _navigationSections.find(({ id }) => id === groupId);
    if (!target || !_currentBook) return;
    const settings = getSettings();
    const bookCfg = getBookConfigMutable(settings, _currentBook);
    const filtering = Boolean(_searchQuery.trim()) || _statusFilter !== 'all';
    if (filtering) _filteredCollapsed.delete(groupId);
    else {
        if (groupId === SPECIAL_GROUP_UNGROUPED) bookCfg.ungroupedCollapsed = false;
        else {
            const group = bookCfg.groups.find(({ id }) => id === groupId);
            if (!group) return;
            group.collapsed = false;
        }
        if (target.effectiveCollapsed) saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);
    }
    // Include only the destination's first batch, not every preceding group.
    _navigationGroupId = groupId;
    document.getElementById('weg-group-navigation')?.classList.remove('is-expanded');
    renderBodyAndFooterOnly();
    const body = document.getElementById('weg-body');
    const card = body?.querySelector(`[data-weg-group-card="${cssEsc(groupId)}"]`);
    if (body && card) scrollContentToItem(body, card, { align: 'start', margin: parseFloat(getComputedStyle(body).paddingTop) || 0 });
}

function toggleGroupCollapse(groupId, heading) {
    if (!_currentBook) return;
    const settings = getSettings();
    const bookCfg = getBookConfigMutable(settings, _currentBook);
    const filtering = Boolean(_searchQuery.trim()) || _statusFilter !== 'all';
    let collapsed = false;

    if (filtering) {
        if (!_filteredCollapsed.has(groupId)) _filteredCollapsed.add(groupId);
        else _filteredCollapsed.delete(groupId);
        collapsed = _filteredCollapsed.has(groupId);
    } else if (groupId === SPECIAL_GROUP_UNGROUPED) {
        if (!bookCfg.groups.length) return;
        bookCfg.ungroupedCollapsed = !bookCfg.ungroupedCollapsed;
        collapsed = bookCfg.ungroupedCollapsed;
    } else {
        const grp = bookCfg.groups.find((g) => g.id === groupId);
        if (!grp) return;
        grp.collapsed = !grp.collapsed;
        collapsed = grp.collapsed;
    }
    if (!filtering) saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);
    // P2-5: toggle the existing card in place; keep the mounted rows/editors and scroll untouched.
    const card = heading?.closest('.weg-group-card');
    if (card instanceof HTMLElement) {
        card.classList.toggle('is-collapsed', collapsed);
        card.querySelectorAll('.weg-entry-list, .weg-group-empty').forEach((list) => {
            if (list instanceof HTMLElement) list.hidden = collapsed;
        });
        const chev = card.querySelector('[data-weg-group-header] .weg-chevron');
        if (chev instanceof HTMLElement) chev.className = `fa-solid fa-chevron-${collapsed ? 'right' : 'down'} weg-chevron`;
    }
}

function toggleCollapseAllGroups(groupIds, collapsed) {
    if (!_currentBook || !groupIds.length) return;
    if (_searchQuery.trim() || _statusFilter !== 'all') {
        _filteredCollapsed.clear();
        if (collapsed) for (const id of groupIds) _filteredCollapsed.add(id);
        renderBodyAndFooterOnly();
        return;
    }
    const settings = getSettings();
    const bookCfg = getBookConfigMutable(settings, _currentBook);
    const targets = new Set(groupIds);
    for (const group of bookCfg.groups) if (targets.has(group.id)) group.collapsed = collapsed;
    if (targets.has(SPECIAL_GROUP_UNGROUPED)) bookCfg.ungroupedCollapsed = collapsed;
    saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);
    renderBodyAndFooterOnly();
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

function toggleSelectAllVisibleEntries() {
    const settings = getSettings();
    const bookCfg = _currentBook ? getBookConfigMutable(settings, _currentBook) : normalizeBookConfig(null);
    toggleSelectedEntries([...getFilteredVisibleEntryUidSet(bookCfg)]);
}

function getFilteredVisibleEntryUidSet(bookCfg) {
    const settings = getSettings();
    const config = bookCfg || normalizeBookConfig(null);
    const actionable = getDatabaseActionableSummaries(_loadedSummaries, config);
    return matchEntries(actionable, _searchQuery, {
        multiTerm: Boolean(settings.searchMultiTerm),
        statusFilter: _statusFilter,
        greetingByUid: _greetingIndex?.byUid || null,
        pinnedEntrySet: new Set(config.pinnedEntryUids || []),
        pinnedGroupSet: new Set(config.pinnedGroupIds || []),
        assignments: config.assignments || {},
    });
}

function pruneSelectedUidsToVisible() {
    if (!_batchMode || _selectedUids.size === 0 || !_currentBook) return 0;
    const bookCfg = getBookConfigMutable(getSettings(), _currentBook);
    const visibleUidSet = getFilteredVisibleEntryUidSet(bookCfg);
    let removed = 0;
    for (const uid of [..._selectedUids]) {
        if (!visibleUidSet.has(uid)) {
            _selectedUids.delete(uid);
            removed += 1;
        }
    }
    return removed;
}

function getGroupEntryUids(bookCfg, groupId) {
    return getDatabaseActionableSummaries(_loadedSummaries, bookCfg)
        .filter((entry) => (bookCfg.assignments[entry.uid] || SPECIAL_GROUP_UNGROUPED) === groupId)
        .map((entry) => entry.uid);
}

function syncBatchSelectionUiInPlace(backdrop, uids = []) {
    if (!backdrop) return;
    const changed = new Set(uids.map(String));
    const settings = getSettings();
    const bookCfg = _currentBook ? getBookConfigMutable(settings, _currentBook) : normalizeBookConfig(null);
    const visibleUidSet = getFilteredVisibleEntryUidSet(bookCfg);
    const isFiltering = Boolean(_searchQuery.trim()) || _statusFilter !== 'all';
    backdrop.querySelectorAll('.weg-entry-row[data-weg-entry-row]').forEach((row) => {
        if (!(row instanceof HTMLElement)) return;
        const uid = row.getAttribute('data-weg-entry-row') || '';
        if (changed.size > 0 && !changed.has(String(uid))) return;
        const selected = _selectedUids.has(String(uid));
        row.classList.toggle('is-selected', selected);
        const check = row.querySelector('.weg-entry-main .weg-checkbox');
        if (check instanceof HTMLElement) {
            check.classList.toggle('is-checked', selected);
            check.textContent = selected ? '✓' : '';
        }
    });
    backdrop.querySelectorAll('.weg-group-card[data-weg-group-card]').forEach((card) => {
        if (!(card instanceof HTMLElement)) return;
        const gid = card.getAttribute('data-weg-group-card') || '';
        const uidsInGroup = getGroupEntryUids(bookCfg, gid).filter((uid) => visibleUidSet.has(uid));
        const selectedCount = uidsInGroup.filter((uid) => _selectedUids.has(uid)).length;
        const allSelected = selectedCount > 0 && selectedCount === uidsInGroup.length;
        const mixed = selectedCount > 0 && selectedCount < uidsInGroup.length;
        const batchCheck = card.querySelector('[data-weg-group-batch]');
        if (batchCheck instanceof HTMLInputElement) {
            batchCheck.checked = allSelected;
            batchCheck.indeterminate = mixed;
            if (mixed) batchCheck.setAttribute('data-weg-group-mixed', '');
            else batchCheck.removeAttribute('data-weg-group-mixed');
            batchCheck.setAttribute('aria-label', `${allSelected ? '取消全选' : '全选'} ${card.querySelector('.weg-group-name')?.textContent || ''}的${isFiltering ? '可见' : '全部'}条目`);
        }
    });
    const footerEl = backdrop.querySelector('.weg-modal-footer');
    const countEl = footerEl?.querySelector('.weg-footer-status strong');
    if (countEl) countEl.textContent = String(_selectedUids.size);
    const moveBtn = footerEl?.querySelector('[data-weg-footer-action="batch-move"]');
    if (moveBtn instanceof HTMLButtonElement) moveBtn.disabled = _selectedUids.size === 0;
}

function toggleSelectedEntries(uids) {
    if (!uids.length) return;
    const wasBatchMode = _batchMode;
    _batchMode = true;
    const allSelected = uids.every((uid) => _selectedUids.has(uid));
    for (const uid of uids) {
        if (allSelected) _selectedUids.delete(uid);
        else _selectedUids.add(uid);
    }
    if (!wasBatchMode) {
        renderBodyAndFooterOnly();
        return;
    }
    const backdrop = typeof document !== 'undefined' ? document.getElementById(MODAL_BACKDROP_ID) : null;
    syncBatchSelectionUiInPlace(backdrop, uids);
}

function updateQuickFilterBar(backdrop, bookCfg) {
    if (!backdrop) return;
    const pinnedCount = countPinnedEntries(_loadedSummaries, bookCfg);
    const pinnedCountEl = backdrop.querySelector('#weg-filter-pinned-count');
    if (pinnedCountEl instanceof HTMLElement) {
        pinnedCountEl.textContent = `(${pinnedCount})`;
    }
    backdrop.querySelectorAll('#weg-quick-filters [data-weg-filter]').forEach((btn) => {
        if (!(btn instanceof HTMLElement)) return;
        const active = btn.getAttribute('data-weg-filter') === _statusFilter;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
}

function updateUndoButtonInPlace(backdrop) {
    const undoBtn = backdrop?.querySelector('[data-weg-footer-action="undo"]');
    if (!(undoBtn instanceof HTMLButtonElement)) return;
    const undoCount = getUndoCount(_currentBook);
    undoBtn.hidden = undoCount === 0;
    undoBtn.dataset.undoCount = String(undoCount);
    undoBtn.disabled = _writingToggle || _loadingBook;
    undoBtn.querySelector('span').textContent = getUndoLabel(_currentBook);
}

function updatePinButtonElement(btn, isPinned, itemKind) {
    if (!(btn instanceof HTMLElement)) return;
    const label = itemKind === 'group'
        ? (isPinned ? '取消置顶分组' : '置顶分组')
        : (isPinned ? '取消置顶条目' : '置顶条目');
    btn.classList.toggle('is-pinned', isPinned);
    btn.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    const icon = btn.querySelector('i, svg');
    if (icon) {
        const nextIcon = document.createElement('i');
        nextIcon.className = `fa-${isPinned ? 'solid' : 'regular'} fa-star`;
        nextIcon.setAttribute('aria-hidden', 'true');
        icon.replaceWith(nextIcon);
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

function openGroupActionsMenu(anchorEl, groupId) {
    if (!_currentBook) return;
    const settings = getSettings();
    const bookCfg = getBookConfigMutable(settings, _currentBook);
    const visibleUidSet = getFilteredVisibleEntryUidSet(bookCfg);

    if (groupId === SPECIAL_GROUP_UNGROUPED) {
        const ungroupedUids = getGroupEntryUids(bookCfg, groupId);
        const selectableUngroupedUids = ungroupedUids.filter((uid) => visibleUidSet.has(uid));
        const pinned = bookCfg.pinnedGroupIds.includes(groupId);

        openFloatingMenu(anchorEl, [
            {
                label: '全部开启',
                icon: 'fa-toggle-on',
                disabled: ungroupedUids.length === 0 || _writingToggle,
                onClick: () => void handleGroupToggle(groupId, true, { allEnabled: true }),
            },
            {
                label: pinned ? '取消置顶分组' : '置顶分组',
                icon: 'fa-star',
                onClick: () => togglePinGroup(groupId),
            },
            {
                label: selectableUngroupedUids.length && selectableUngroupedUids.every((uid) => _selectedUids.has(uid)) ? '取消勾选未分组条目' : '全选未分组条目',
                icon: 'fa-check-double',
                disabled: selectableUngroupedUids.length === 0,
                onClick: () => toggleSelectedEntries(selectableUngroupedUids),
            },
            {
                label: '给未分组条目自动分组',
                icon: 'fa-wand-magic-sparkles',
                disabled: ungroupedUids.length === 0,
                onClick: () => {
                    void openAutoDetectSubmodal();
                },
            },
        ]);
        return;
    }

    const idx = bookCfg.groups.findIndex((g) => g.id === groupId);
    const grp = idx >= 0 ? bookCfg.groups[idx] : null;
    if (!grp) return;

    const groupUids = getGroupEntryUids(bookCfg, groupId);
    const selectableGroupUids = groupUids.filter((uid) => visibleUidSet.has(uid));

    const isGroupPinned = Array.isArray(bookCfg.pinnedGroupIds) && bookCfg.pinnedGroupIds.includes(groupId);
    const { saveCtx } = getActiveChatBoundProfile(_currentBook);
    const isCurrentChatBook = Boolean(saveCtx && saveCtx.primaryWorldName === _currentBook);

    openFloatingMenu(anchorEl, [
        ...(grp.mode !== GROUP_MODES.RADIO ? [{
            label: '全部开启',
            icon: 'fa-toggle-on',
            disabled: groupUids.length === 0 || _writingToggle,
            onClick: () => void handleGroupToggle(groupId, true, { allEnabled: true }),
        }] : []),
        ...(isCurrentChatBook && grp.mode !== GROUP_MODES.SCENE ? [{
            label: '切换到此线并记为本档当前阶段',
            icon: 'fa-bookmark',
            disabled: groupUids.length === 0,
            onClick: () => {
                if (grp.mode === GROUP_MODES.NORMAL) {
                    grp.mode = GROUP_MODES.IF_LINE;
                    saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);
                }
                void handleGroupToggle(groupId, true, { forceBindChat: true });
            },
        }] : []),
        {
            label: isGroupPinned ? '取消置顶分组' : '置顶分组',
            icon: 'fa-star',
            onClick: () => togglePinGroup(groupId),
        },
        {
            label: '编辑名称、模式与触发词',
            icon: 'fa-pen',
            onClick: () => openGroupFormSubmodal(grp),
        },
        {
            label: grp.mode === GROUP_MODES.IF_LINE ? '改回普通组' : '设为 IF 线互斥组',
            icon: 'fa-code-branch',
            onClick: () => {
                pushUndoSnapshot(_currentBook, bookCfg);
                grp.mode = grp.mode === GROUP_MODES.IF_LINE ? GROUP_MODES.NORMAL : GROUP_MODES.IF_LINE;
                saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);
                renderModalContents();
            },
        },
        {
            label: grp.mode === GROUP_MODES.SCENE ? '取消情境按需（改为普通组）' : '设为情境按需组（如 NSFW）',
            icon: 'fa-bolt',
            onClick: () => {
                pushUndoSnapshot(_currentBook, bookCfg);
                grp.mode = grp.mode === GROUP_MODES.SCENE ? GROUP_MODES.NORMAL : GROUP_MODES.SCENE;
                saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);
                renderModalContents();
            },
        },
        {
            label: selectableGroupUids.length && selectableGroupUids.every((uid) => _selectedUids.has(uid)) ? '取消勾选本组条目' : '全选本组条目',
            icon: 'fa-check-double',
            disabled: selectableGroupUids.length === 0,
            onClick: () => toggleSelectedEntries(selectableGroupUids),
        },
        {
            label: '复制开场白条目标记',
            icon: 'fa-copy',
            disabled: groupUids.length === 0,
            onClick: async () => {
                const tag = formatGreetingCommentTag(groupUids, 'lore');
                if (!tag) {
                    showToast('warning', '本组没有可复制标记的条目');
                    return;
                }
                const ok = await copyTextToClipboard(tag);
                showToast(ok ? 'success' : 'warning', ok
                    ? `已复制：${tag}`
                    : `请手动复制：${tag}`);
            },
        },
        {
            label: '上移分组',
            icon: 'fa-arrow-up',
            disabled: idx <= 0,
            onClick: () => {
                pushUndoSnapshot(_currentBook, bookCfg);
                const [item] = bookCfg.groups.splice(idx, 1);
                bookCfg.groups.splice(idx - 1, 0, item);
                saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);
                renderBodyAndFooterOnly();
            },
        },
        {
            label: '下移分组',
            icon: 'fa-arrow-down',
            disabled: idx >= bookCfg.groups.length - 1,
            onClick: () => {
                pushUndoSnapshot(_currentBook, bookCfg);
                const [item] = bookCfg.groups.splice(idx, 1);
                bookCfg.groups.splice(idx + 1, 0, item);
                saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);
                renderBodyAndFooterOnly();
            },
        },
        {
            label: '解散分组（条目退回未分组）',
            icon: 'fa-folder-minus',
            danger: true,
            onClick: () => {
                pushUndoSnapshot(_currentBook, bookCfg);
                removeGroupFromBookConfig(bookCfg, groupId);
                saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);
                renderModalContents();
                showToast('info', `已解散分组「${grp.name}」，可随时点底部撤销恢复`);
            },
        },
    ]);
}

function openEntryActionsMenu(anchorEl, uid) {
    if (!_currentBook) return;
    const entry = _loadedSummaries.find((e) => e.uid === uid);
    if (!entry) return;

    const settings = getSettings();
    const bookCfg = getBookConfigMutable(settings, _currentBook);
    const currentGroupId = bookCfg.assignments[uid] || SPECIAL_GROUP_UNGROUPED;
    const isEntryPinned = Array.isArray(bookCfg.pinnedEntryUids) && bookCfg.pinnedEntryUids.includes(uid);

    const isExpanded = _openEditors.has(uid);

    openFloatingMenu(anchorEl, [
        {
            label: isExpanded ? '收起编辑框' : '编辑条目',
            icon: 'fa-pen-to-square',
            onClick: () => {
                void toggleAccordionEditor(uid);
            },
        },
        {
            label: isEntryPinned ? '取消置顶' : '置顶条目',
            icon: 'fa-star',
            onClick: () => togglePinEntry(uid),
        },
        {
            label: '在酒馆原生编辑器中定位',
            icon: 'fa-location-crosshairs',
            onClick: () => {
                if (_openEditors.get(uid)?.dirty) requestLocateFromAccordion(uid);
                else executeLocateForEntry(_currentBook, entry.uid, entry.rawComment || entry.keys?.[0] || '');
            },
        },
        {
            label: '移入其他分组…',
            icon: 'fa-folder-tree',
            onClick: () => openBatchMoveSubmodal([uid]),
        },
        ...(currentGroupId !== SPECIAL_GROUP_UNGROUPED ? [{
            label: '移回未分组',
            icon: 'fa-rotate-left',
            onClick: () => {
                pushUndoSnapshot(_currentBook, bookCfg);
                delete bookCfg.assignments[uid];
                saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);
                renderBodyAndFooterOnly();
            },
        }] : []),
        {
            label: '复制开场白条目标记',
            icon: 'fa-copy',
            onClick: async () => {
                const tag = formatGreetingCommentTag([uid], 'lore');
                if (!tag) return;
                const ok = await copyTextToClipboard(tag);
                if (ok) showToast('success', `已复制：${tag}`);
            },
        },
    ]);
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
        if (names.length === 0) {
            bookSelect.innerHTML = '<option value="">暂无可用世界书</option>';
            bookSelect.disabled = true;
        } else {
            bookSelect.disabled = false;
            bookSelect.innerHTML = names
                .map((n) => `<option value="${esc(n)}"${n === _currentBook ? ' selected' : ''}>${esc(n)}</option>`)
                .join('');
        }
        attachGroupedSelectControl(bookSelect, { collapseCharByDefault: false, diagnosticRole: 'entry-group' });
    }

    renderBodyAndFooterOnly();
    renderSubmodalHost();
}

function syncEntryPage(modal) {
    const presets = _activePage === 'presets';
    modal.querySelectorAll('[data-weg-page]').forEach((button) => {
        const active = button.dataset.wegPage === _activePage;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-selected', String(active));
    });
    for (const selector of ['.weg-filter-bar', '.weg-list-tools', '#weg-body', '#weg-footer']) {
        const element = modal.querySelector(selector);
        if (element) element.hidden = presets;
    }
    const nav = modal.querySelector('#weg-group-navigation');
    if (nav) nav.hidden = presets || _navigationSections.length < 2;
    modal.querySelector('#weg-save-bar').hidden = !presets;
    if (!presets) measureGroupNavigation();
}

function renderSaveBindingBar(saveBarEl) {
    if (!(saveBarEl instanceof HTMLElement)) return;
    const nameDraft = saveBarEl.querySelector('#weg-preset-name')?.value || '';
    const expanded = saveBarEl.querySelector('#weg-preset-result details')?.open === true;
    const { saveCtx, profile } = getActiveChatBoundProfile(_currentBook);
    const chatAvailable = Boolean(saveCtx && saveCtx.primaryWorldName === _currentBook);
    const chatHint = !saveCtx ? '进入角色聊天后可保存聊天快照。'
        : !chatAvailable ? '选择当前聊天的主世界书后可保存聊天快照。' : '';
    const action = _undoStacks.get(_currentBook)?.at(-1);
    const undoHtml = getUndoCount(_currentBook) ? `<button type="button" class="weg-btn weg-btn-primary weg-preset-undo" data-weg-preset-action="undo" ${_writingToggle ? 'disabled' : ''}>${UNDO_SVG}<span>${action?.presetSwitch ? '撤回切换' : '撤回上一步'}</span></button>` : '';
    saveBarEl.innerHTML = renderTogglePresetsPage({
        presets: normalizeBookConfig(getSettings().books?.[_currentBook]).togglePresets,
        greetings: _greetingIndex?.presetGreetings || [], chatHint, profile, chatAvailable,
        busy: _writingToggle || _loadingBook,
        ready: Boolean(_currentBook && _loadedSummaries.length && !_loadError),
        nameDraft, editingId: _editingPresetId, undoHtml,
        backup: normalizeBookConfig(getSettings().books?.[_currentBook]).toggleBackup,
        resultHtml: renderTogglePresetResult(_presetResult, { undoHtml, expanded, filter: _presetChangeFilter, limit: _presetChangeLimit }),
    });
}

function rememberPresetSwitch(worldName, result, name, extra = {}) {
    ensureOperationBackup(worldName, result);
    if (result.changedCount > 0 || result.savedToChat) {
        pushUndoAction(worldName, {
            togglePlan: new Map(result.appliedChanges.map(({ uid, disabled }) => [uid, !disabled])),
            presetSwitch: true, label: '撤回切换', ...extra,
        });
    }
    if (_currentBook === worldName && _isOpen) {
        const byUid = new Map(result.summaries.map((entry) => [entry.uid, entry]));
        _presetResult = { name, changes: result.appliedChanges.map(({ uid, disabled }) => ({ uid, disabled,
            title: byUid.get(uid)?.rawComment || byUid.get(uid)?.keys?.[0] || `条目 #${uid}` })) };
        _presetChangeFilter = result.appliedChanges.some(({ disabled }) => !disabled) ? 'enabled' : 'disabled';
        _presetChangeLimit = 60;
        const page = document.getElementById('weg-save-bar');
        if (page) page.scrollTop = 0;
    }
    adoptGroupToggleSummaries(worldName, result.summaries);
    syncAllNativeEntryPoints();
}

function ensureOperationBackup(worldName, result) {
    if (!result.changedCount) return;
    const settings = getSettings();
    const config = getBookConfigMutable(settings, worldName);
    if (config.toggleBackup) return;
    const changes = new Map(result.appliedChanges.map(({ uid, disabled }) => [uid, !disabled]));
    const snapshot = captureTogglePreset('backup', '操作前', getDatabaseActionableSummaries(result.summaries,
        normalizeBookConfig(getSettings().books?.[worldName]), worldName).map((entry) =>
        changes.has(entry.uid) ? { ...entry, disabled: changes.get(entry.uid) } : entry));
    config.toggleBackup = { createdAt: Date.now(), states: snapshot.states };
    saveBookConfigWithCleanEmpty(settings, worldName, config);
}

async function handlePresetAction(button) {
    if (!_currentBook || _writingToggle || _loadingBook) return;
    const action = button.dataset.wegPresetAction;
    const worldName = _currentBook;
    const settings = getSettings();
    const config = getBookConfigMutable(settings, worldName);
    const preset = config.togglePresets.find((item) => item.id === button.dataset.presetId);
    const input = document.getElementById('weg-preset-name');
    const refresh = () => renderSaveBindingBar(document.getElementById('weg-save-bar'));
    if (action === 'undo') return undoWorldbookGroupChange(worldName);
    if (action === 'more-changes') { _presetChangeLimit += 60; refresh(); return; }
    if (action === 'cancel-rename') { _editingPresetId = ''; if (input) input.value = ''; refresh(); return; }
    if (action === 'save-new') {
        const name = input?.value.trim();
        if (!name) { showToast('warning', '请填写方案名称'); return; }
        if (!_editingPresetId && config.togglePresets.length >= 50) { showToast('warning', '本书最多保存 50 套方案，请先删除不需要的方案'); return; }
        const existing = config.togglePresets.find((item) => item.id === _editingPresetId);
        const saved = existing ? { ...existing, name }
            : captureTogglePreset(createGroupId('preset'), name, getDatabaseActionableSummaries(_loadedSummaries, config, worldName));
        config.togglePresets = upsertTogglePreset(config.togglePresets, saved);
        saveBookConfigWithCleanEmpty(settings, worldName, config);
        _editingPresetId = '';
        if (input) input.value = '';
        refresh();
        showToast('success', '已保存方案');
        return;
    }
    if (action === 'restore-backup') {
        if (!config.toggleBackup) return;
        return applyUserTogglePreset(worldName, { id: 'backup', name: '操作前备份', states: config.toggleBackup.states });
    }
    if (action === 'replace-backup') {
        if (!(await openConfirmDialog({
            title: '替换操作前备份',
            message: '用当前条目开关替换操作前备份？旧备份会被覆盖。',
            confirmText: '替换备份',
            danger: true,
        }))) return;
        config.toggleBackup = { createdAt: Date.now(), states: captureTogglePreset('backup', '操作前',
            getDatabaseActionableSummaries(_loadedSummaries, config, worldName)).states };
        saveBookConfigWithCleanEmpty(settings, worldName, config); refresh(); return;
    }
    if (!preset) return;
    if (action === 'menu') {
        openFloatingMenu(button, [
            { label: '用当前开关更新方案', icon: 'fa-floppy-disk', onClick: async () => {
                if (!(await openConfirmDialog({
                    title: '更新方案',
                    message: `用当前条目开关更新「${preset.name}」？`,
                    confirmText: '更新',
                }))) return;
                const current = getBookConfigMutable(getSettings(), worldName);
                current.togglePresets = upsertTogglePreset(current.togglePresets, captureTogglePreset(preset.id, preset.name,
                    getDatabaseActionableSummaries(_loadedSummaries, current, worldName)));
                saveBookConfigWithCleanEmpty(getSettings(), worldName, current); refresh();
                showToast('success', '已更新方案');
            } },
            { label: '重命名', icon: 'fa-pen', onClick: () => {
                _editingPresetId = preset.id;
                const field = document.getElementById('weg-preset-name');
                if (field) field.value = preset.name;
                refresh();
                document.getElementById('weg-save-bar').scrollTop = 0;
            } },
            { label: '删除方案', icon: 'fa-trash', onClick: async () => {
                if (!(await openConfirmDialog({
                    title: '删除方案',
                    message: `删除方案「${preset.name}」？当前条目开关不会改变。`,
                    confirmText: '删除',
                    danger: true,
                }))) return;
                const current = getBookConfigMutable(getSettings(), worldName);
                current.togglePresets = current.togglePresets.filter((item) => item.id !== preset.id);
                saveBookConfigWithCleanEmpty(getSettings(), worldName, current); refresh();
            } },
        ]);
        return;
    }
    if (action !== 'apply') return;
    return applyUserTogglePreset(worldName, preset);
}

async function applyUserTogglePreset(worldName, preset) {
    const callbacks = _callbacks;
    try {
        setGroupToggleBusy(true);
        const result = await applyWorldbookTogglePlan(worldName, (summaries) => {
            if (_callbacks !== callbacks) return new Map();
            const config = normalizeBookConfig(getSettings().books?.[worldName]);
            const plan = computeTogglePresetPlan(summaries, preset);
            const module = peekDatabaseAutoGroupModule();
            if (!isDatabaseAutoGroupingEnabled(getSettings(), worldName, config)) return plan;
            return module?.filterDatabaseTogglePlan(plan, summaries, config.assignments, { enabled: true }) || new Map();
        }, { preserveNativePosition: true });
        if (_callbacks !== callbacks) return;
        if (!result.ok) { showToast('error', result.error || '切换失败'); return; }
        rememberPresetSwitch(worldName, result, preset.name);
    } catch (error) { showToast('error', `切换失败：${error?.message || ''}`); }
    finally { if (_callbacks === callbacks) setGroupToggleBusy(false, worldName); }
}

function applySessionOrderToGroupedView(grouped) {
    if (!grouped || !Array.isArray(grouped.sections)) return grouped;
    const groupOrderMap = new Map(_sessionGroupOrder.map((id, idx) => [id, idx]));

    const orderedSections = [...grouped.sections].sort((a, b) => {
        const ia = groupOrderMap.has(a.id) ? groupOrderMap.get(a.id) : Number.MAX_SAFE_INTEGER;
        const ib = groupOrderMap.has(b.id) ? groupOrderMap.get(b.id) : Number.MAX_SAFE_INTEGER;
        return ia - ib;
    });

    return { ...grouped, sections: orderedSections };
}

function renderBodyAndFooterOnly() {
    if (!_isOpen || typeof document === 'undefined') return;
    const backdrop = document.getElementById(MODAL_BACKDROP_ID);
    if (!backdrop) return;

    const statsEl = backdrop.querySelector('#weg-header-stats');
    const saveBarEl = backdrop.querySelector('#weg-save-bar');
    const bodyEl = backdrop.querySelector('#weg-body');
    const footerEl = backdrop.querySelector('#weg-footer');
    if (!(bodyEl instanceof HTMLElement) || !(footerEl instanceof HTMLElement)) return;

    const prevScrollTop = bodyEl.scrollTop;
    const collapseTargets = [];
    let navigationSections = [];
    const settings = getSettings();
    const bookCfg = _currentBook ? getBookConfigMutable(settings, _currentBook) : normalizeBookConfig(null);
    const databaseAutoToggle = backdrop.querySelector('#weg-auto-database-grouping');
    const databaseAutoStatus = backdrop.querySelector('#weg-database-auto-status');
    if (!getDatabaseRuntimeApi()) {
        backdrop.querySelector('#weg-database-auto-control')?.remove();
        backdrop.querySelector('#weg-set-database-auto-global')?.closest('.weg-setting-row')?.remove();
    }
    const databaseEnabled = Boolean(_currentBook && isDatabaseAutoGroupingEnabled(settings, _currentBook, bookCfg));
    const databaseRefreshMode = syncDatabaseTableUpdateBinding(bookCfg);
    const databaseView = databaseEnabled && !_loadingBook
        ? getDatabaseGroupingView(_loadedSummaries, bookCfg)
        : { sections: [], readOnlyUids: new Set(), classifiedCount: 0, controlCount: 0 };
    // WHY: Rows that become database-derived are no longer selectable; drop stale batch selections before rendering counts.
    for (const uid of databaseView.readOnlyUids) _selectedUids.delete(uid);
    setDatabaseAutoGroupingDiagnostic({
        enabled: databaseEnabled,
        recognizedCount: databaseView.classifiedCount,
        refreshState: databaseEnabled ? _databaseRefreshState : 'off',
    });
    const databaseStatusLabel = {
        off: '已关闭',
        ready: '可手动刷新',
        manual: '可手动刷新',
        refreshing: '正在刷新',
        error: '刷新失败，请手动重试',
    }[_databaseRefreshState] || '可手动刷新';
    const databaseRecognizedCount = databaseView.classifiedCount;
    const databaseStatusText = databaseRefreshMode === 'callback' && _databaseRefreshState === 'ready'
        ? `已识别 ${databaseRecognizedCount} 条 · 自动同步中`
        : ['refreshing', 'error'].includes(_databaseRefreshState)
            ? `已识别 ${databaseRecognizedCount} 条 · ${databaseStatusLabel}`
            : `已识别 ${databaseRecognizedCount} 条数据库条目`;
    if (databaseAutoToggle instanceof HTMLInputElement) {
        databaseAutoToggle.checked = isDatabaseAutoGroupingBookPreferenceEnabled(bookCfg);
        databaseAutoToggle.disabled = !_currentBook || _loadingBook || !settings.databaseAutoGroupingEnabled;
    }
    if (databaseAutoStatus instanceof HTMLElement) {
        databaseAutoStatus.hidden = !databaseEnabled;
        databaseAutoStatus.textContent = !_currentBook
            ? '选择世界书后继承默认设置'
            : databaseEnabled
                ? databaseStatusText
                : settings.databaseAutoGroupingEnabled === false ? '总开关已关闭；本书设置会保留' : '本书已关闭';
        const control = backdrop.querySelector('#weg-database-auto-control');
        if (control instanceof HTMLElement) {
            control.dataset.enabled = String(databaseEnabled);
            control.dataset.classified = String(databaseView.classifiedCount);
            control.dataset.refreshMode = databaseRefreshMode;
            control.dataset.refreshState = _databaseRefreshState;
        }
    }

    // Detach live mounted accordion panels before rebuilding list HTML so cursor/undo/focus stay intact
    for (const [uid, panelEl] of [..._mountedEditorEls.entries()]) {
        panelEl.remove();
        if (!_openEditors.has(uid)) {
            _mountedEditorEls.delete(uid);
        }
    }

    const actionableSummaries = databaseView.readOnlyUids.size
        ? _loadedSummaries.filter((entry) => !databaseView.readOnlyUids.has(String(entry.uid)))
        : _loadedSummaries;
    const statsGrouped = buildGroupedView(_loadedSummaries, bookCfg, { sortPinned: !_freezePinnedOrder, sortPinnedEntries: false });
    let grouped = buildGroupedView(actionableSummaries, bookCfg, { sortPinned: !_freezePinnedOrder, sortPinnedEntries: false });
    if (_freezePinnedOrder) {
        grouped = applySessionOrderToGroupedView(grouped);
    } else {
        _sessionGroupOrder = grouped.sections.map((s) => s.id);
    }

    updateQuickFilterBar(backdrop, bookCfg);
    renderSaveBindingBar(saveBarEl);

    if (statsEl instanceof HTMLElement) {
        if (!_currentBook) {
            statsEl.textContent = '';
        } else if (_loadingBook) {
            statsEl.textContent = '正在读取…';
        } else {
            statsEl.textContent = `已开 ${statsGrouped.totalEnabled} / ${statsGrouped.totalEntries} 条`;
        }
    }

    const orphanedDrafts = (_currentBook && !_loadingBook && !_loadError)
        ? collectOrphanedOpenDrafts(_openEditors, _loadedSummaries, _currentBook)
        : [];
    for (const item of orphanedDrafts) {
        const st = _openEditors.get(item.uid);
        if (st) {
            st.externalDeleted = true;
            st.externalStale = true;
        }
    }
    const deletedDraftsHtml = orphanedDrafts.length > 0 ? `
        <div class="weg-deleted-drafts-wrap" id="weg-deleted-drafts-wrap">
            ${orphanedDrafts.map((item) => {
                const titleSuffix = item.title ? `（${item.title}）` : '';
                return `
                    <section class="weg-deleted-draft-card" data-weg-deleted-uid="${esc(item.uid)}">
                        <div class="weg-deleted-draft-head">
                            <div class="weg-deleted-draft-msg">
                                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                                <span>${esc(item.title || `条目 #${item.uid}`)} 已被其他操作删除，已保留你的未保存草稿</span>
                            </div>
                            <div class="weg-deleted-draft-actions">
                                <button type="button" class="weg-mini-btn" data-weg-deleted-action="copy" data-weg-deleted-uid="${esc(item.uid)}">复制草稿</button>
                                <button type="button" class="weg-mini-btn is-danger" data-weg-deleted-action="discard" data-weg-deleted-uid="${esc(item.uid)}">放弃此草稿</button>
                            </div>
                        </div>
                        <div class="weg-acc-slot" data-weg-acc-slot="${esc(item.uid)}"></div>
                    </section>
                `;
            }).join('')}
        </div>
    ` : '';

    if (!_currentBook) {
        bodyEl.innerHTML = `
            <div class="weg-empty-state">
                <p class="weg-empty-title">当前还没有可管理的世界书</p>
                <p class="weg-empty-desc">先在酒馆导入或创建世界书后，即可在这里按分组、IF 线或情境管理条目开关。</p>
            </div>
        `;
    } else if (_loadingBook) {
        bodyEl.innerHTML = `
            <div class="weg-empty-state">
                <p class="weg-empty-title">正在读取「${esc(_currentBook)}」…</p>
                <p class="weg-empty-desc">采用不占宿主缓存的轻量直读方式，仅加载条目摘要。</p>
            </div>
        `;
    } else if (_loadError) {
        bodyEl.innerHTML = `
            <div class="weg-empty-state">
                <p class="weg-empty-title">${esc(_loadError)}</p>
                <p class="weg-empty-desc">请点击上方刷新按钮重试，或检查该世界书文件是否仍存在。</p>
            </div>
        `;
    } else {
        if (_loadedSummaries.length === 0) {
            bodyEl.innerHTML = `${deletedDraftsHtml}
                <div class="weg-empty-state">
                    <p class="weg-empty-title">「${esc(_currentBook)}」里还没有条目</p>
                    <p class="weg-empty-desc">在酒馆原生世界书编辑器添加条目后，点击上方刷新即可开始分组。</p>
                </div>
            `;
        } else {
            const pinnedEntrySet = new Set(grouped.pinnedEntryUids || []);
            const pinnedGroupSet = new Set(grouped.pinnedGroupIds || []);
            const allMatchedUidSet = matchEntries(_loadedSummaries, _searchQuery, {
                multiTerm: Boolean(settings.searchMultiTerm),
                statusFilter: _statusFilter,
                greetingByUid: _greetingIndex?.byUid || null,
                pinnedEntrySet,
                pinnedGroupSet,
                assignments: bookCfg.assignments,
            });
            const matchedUidSet = new Set([...allMatchedUidSet].filter((uid) => !databaseView.readOnlyUids.has(uid)));
            const isFiltering = Boolean(_searchQuery.trim()) || _statusFilter !== 'all';

            const conflictNoticeHtml = grouped.ifLineSummary.hasConflict ? `
                <div class="weg-inline-notice">
                    <span>当前有 ${grouped.ifLineSummary.activeGroupNames.length} 条 IF 线同时存在开启条目（${esc(grouped.ifLineSummary.activeGroupNames.join('、'))}）。开启任意一条 IF 线组将自动收起其余线。</span>
                </div>
            ` : '';

            const candidateSections = [];
            for (const sec of grouped.sections) {
                if (sec.isUngrouped && sec.totalCount === 0
                    && (grouped.sections.length > 1 || databaseView.sections.length > 0)) {
                    continue;
                }
                const visibleEntries = isFiltering
                    ? sec.entries.filter((e) => matchedUidSet.has(e.uid))
                    : sec.entries;
                if (isFiltering && visibleEntries.length === 0) {
                    continue;
                }
                const canCollapse = !sec.isUngrouped || bookCfg.groups.length > 0;
                const candidate = {
                    ...sec,
                    visibleEntries,
                    canCollapse,
                    effectiveCollapsed: canCollapse && (isFiltering ? _filteredCollapsed.has(sec.id) : sec.collapsed),
                };
                candidateSections.push(candidate);
                if (canCollapse) collapseTargets.push(candidate);
            }
            navigationSections = candidateSections;

            const sliced = sliceGroupedSectionsForRender(candidateSections, {
                limit: _visibleRenderLimit,
                alwaysIncludeUids: new Set([
                    ..._openEditors.keys(),
                    ...(candidateSections.find(({ id }) => id === _navigationGroupId)?.visibleEntries || [])
                        .slice(0, INCREMENTAL_RENDER_STEP).map(({ uid }) => uid),
                ]),
                isFiltering,
            });

            const sectionsHtml = [];
            for (const sec of sliced.sections) {
                if (!sec.effectiveCollapsed && sec.renderedEntries.length === 0 && sec.visibleEntries.length > 0) {
                    continue;
                }

                let modeBadge = '';
                if (sec.mode === GROUP_MODES.IF_LINE) {
                    modeBadge = '<span class="weg-badge weg-badge-if" title="同组条目可以一起开启。开启本组会关闭本书其他 IF 线组。">IF 线 · 组间互斥</span>';
                } else if (sec.mode === GROUP_MODES.SCENE) {
                    const sceneAutoOn = settings.enableSceneAutoToggle !== false;
                    modeBadge = `<span class="weg-badge weg-badge-scene" title="${sceneAutoOn ? '日常自动关闭，最近对话出现触发词时当轮自动开启' : '情境自动开关已在设置中关闭，当前仅手动控制'}">情境按需</span>`;
                } else if (sec.mode === GROUP_MODES.RADIO) {
                    modeBadge = '<span class="weg-badge weg-badge-radio" title="开启本组任意一条时，自动关闭本组其余条目">组内单选</span>';
                }

                const hasCollapsedDirty = sec.effectiveCollapsed
                    && sec.entries.some((e) => Boolean(_openEditors.get(e.uid)?.dirty));
                const dirtyBadgeHtml = hasCollapsedDirty
                    ? '<span class="weg-badge weg-badge-dirty" title="该折叠分组内存在未保存的内联编辑草稿">未保存</span>'
                    : '';

                const switchOn = sec.mode === GROUP_MODES.RADIO ? sec.enabledCount > 0 : sec.allEnabled;
                const switchPartial = !switchOn && sec.someEnabled;
                const hasEnabled = sec.allEnabled || sec.someEnabled;
                const toggleLabel = hasEnabled ? '关闭整组并记住搭配' : bookCfg.pausedGroupStates[sec.id] ? '恢复上次搭配' : '开启整组条目';

                let rowsHtml = '';
                if (!sec.effectiveCollapsed) {
                    if (sec.visibleEntries.length === 0) {
                        rowsHtml = `<div class="weg-group-empty">暂无条目，可通过「多选」或条目菜单移入</div>`;
                    } else {
                        rowsHtml = `<div class="weg-entry-list">${sec.renderedEntries.map((entry) => renderEntryItemHtml(entry, pinnedEntrySet.has(entry.uid))).join('')}</div>`;
                    }
                }

                const pinGroupBtnHtml = `<button
                        type="button"
                        class="weg-pin-btn${sec.pinned ? ' is-pinned' : ''}"
                        data-weg-pin-group="${esc(sec.id)}"
                        aria-pressed="${sec.pinned ? 'true' : 'false'}"
                        aria-label="${sec.pinned ? '取消置顶分组' : '置顶分组'}"
                        title="${sec.pinned ? '取消置顶分组' : '置顶分组'}"
                    ><i class="fa-${sec.pinned ? 'solid' : 'regular'} fa-star" aria-hidden="true"></i></button>`;

                const batchScopeEntries = isFiltering ? sec.visibleEntries : sec.entries;
                const batchScopeCount = batchScopeEntries.length;
                const selectedCount = _batchMode ? batchScopeEntries.filter((entry) => _selectedUids.has(entry.uid)).length : 0;
                const allSelected = selectedCount > 0 && selectedCount === batchScopeCount;
                const batchCheckHtml = _batchMode ? `<input type="checkbox" class="weg-group-batch-check"
                    data-weg-group-batch="${esc(sec.id)}" aria-label="${allSelected ? '取消全选' : '全选'} ${esc(sec.name)}的${isFiltering ? '可见' : '全部'}条目"
                    ${allSelected ? 'checked' : ''} ${selectedCount && !allSelected ? 'data-weg-group-mixed' : ''} ${batchScopeCount === 0 ? 'disabled' : ''}>` : '';
                sectionsHtml.push(`
                    <section class="weg-group-card${sec.mode === GROUP_MODES.IF_LINE && sec.enabledCount > 0 ? ' is-active-if' : ''}${sec.pinned ? ' is-pinned' : ''}" data-weg-group-card="${esc(sec.id)}">
                        <div class="weg-group-header"${sec.canCollapse ? ` data-weg-group-header="${esc(sec.id)}"` : ''}>
                            <div class="weg-group-header-main">
                                ${batchCheckHtml}
                                <i class="fa-solid ${sec.canCollapse ? `fa-chevron-${sec.effectiveCollapsed ? 'right' : 'down'}` : 'fa-list-ul'} weg-chevron" aria-hidden="true"></i>
                                <span class="weg-group-name">${esc(sec.name)}</span>
                                ${modeBadge}
                                ${dirtyBadgeHtml}
                                <span class="weg-group-count">${sec.enabledCount}/${sec.totalCount}</span>
                            </div>
                            <div class="weg-row-controls">
                                <button
                                    type="button"
                                    class="weg-switch${switchOn ? ' is-on' : ''}${switchPartial ? ' is-partial' : ''}"
                                    role="switch"
                                    aria-checked="${switchOn ? 'true' : 'false'}"
                                    aria-label="${toggleLabel}：${esc(sec.name)}"
                                    title="${toggleLabel}"
                                    data-weg-group-toggle="${esc(sec.id)}"
                                    ${sec.totalCount === 0 || _writingToggle ? 'disabled' : ''}
                                >
                                    <span class="weg-switch-thumb"></span>
                                </button>
                                <button
                                    type="button"
                                    class="weg-more-btn"
                                    aria-label="分组操作菜单"
                                    aria-expanded="false"
                                    data-weg-group-menu="${esc(sec.id)}"
                                >···</button>
                                ${pinGroupBtnHtml}
                            </div>
                        </div>
                        ${rowsHtml}
                    </section>
                `);
            }

            const databaseSections = databaseView.sections.map((section) => ({
                ...section,
                entries: isFiltering ? section.entries.filter((entry) => allMatchedUidSet.has(entry.uid)) : section.entries,
            })).filter((section) => section.entries.length > 0);
            let databaseShownCount = 0;
            const databaseTotalCount = databaseSections.reduce((count, section) => count + section.entries.length, 0);
            for (const section of databaseSections) {
                const collapsed = !_databaseExpandedSections.has(section.id);
                databaseShownCount += Math.min(section.entries.length, _visibleRenderLimit);
                sectionsHtml.push(peekDatabaseAutoGroupModule()?.renderDatabaseSectionHtml(section, {
                    collapsed,
                    entries: section.entries,
                    limit: _visibleRenderLimit,
                }) || '');
            }

            const allHiddenCount = sliced.hiddenCount + Math.max(0, databaseTotalCount - databaseShownCount);
            const allShownCount = sliced.shownCount + databaseShownCount;
            const allTotalCount = sliced.totalCount + databaseTotalCount;
            const loadMoreHtml = allHiddenCount > 0 ? `
                <div class="weg-load-more-bar" id="weg-load-more-bar">
                    <span class="weg-load-more-info">已显示 ${allShownCount} / ${allTotalCount} 条（还有 ${allHiddenCount} 条未展开）</span>
                    <div class="weg-load-more-actions">
                        <button type="button" class="weg-btn weg-btn-subtle" id="weg-btn-load-more-60">继续加载 ${Math.min(INCREMENTAL_RENDER_STEP, allHiddenCount)} 条</button>
                        <button type="button" class="weg-btn weg-btn-subtle" id="weg-btn-load-all"${allHiddenCount <= INCREMENTAL_RENDER_STEP ? ' hidden' : ''}>展开全部（剩余 ${allHiddenCount} 条）</button>
                    </div>
                </div>
            ` : '';

            if (sectionsHtml.length === 0) {
                const emptyDesc = _statusFilter === 'pinned'
                    ? '点击分组或条目右侧的星标按钮即可置顶常用项。'
                    : '尝试清空搜索词或切回「全部」筛选。';
                bodyEl.innerHTML = `${conflictNoticeHtml}${deletedDraftsHtml}
                    <div class="weg-empty-state">
                        <p class="weg-empty-title">没有匹配的条目</p>
                        <p class="weg-empty-desc">${esc(emptyDesc)}</p>
                    </div>
                `;
            } else {
                bodyEl.innerHTML = `${conflictNoticeHtml}${deletedDraftsHtml}${sectionsHtml.join('')}${loadMoreHtml}`;
            }
        }

        // Re-attach live accordion editor DOM nodes or rehydrate dirty drafts for re-expanded groups & deleted-entry cards
        for (const [uid, state] of [..._openEditors.entries()]) {
            const slot = bodyEl.querySelector(`[data-weg-acc-slot="${cssEsc(uid)}"]`);
            const row = bodyEl.querySelector(`[data-weg-entry-row="${cssEsc(uid)}"]`);
            if (slot instanceof HTMLElement) {
                if (row instanceof HTMLElement) row.classList.add('is-expanded');
                if (_mountedEditorEls.has(uid)) {
                    const existingPanel = _mountedEditorEls.get(uid);
                    slot.appendChild(existingPanel);
                    syncAccordionPanelPreferences(existingPanel);
                    updateAccordionPanelChrome(existingPanel, state);
                } else {
                    const panelEl = createAccordionPanelShell(uid);
                    _mountedEditorEls.set(uid, panelEl);
                    slot.appendChild(panelEl);
                    if (state.loading) {
                        renderAccordionLoadingState(panelEl, uid);
                    } else if (state.error) {
                        renderAccordionErrorState(panelEl, uid, state.error);
                    } else {
                        mountAccordionFormIntoPanel(panelEl, state, { hydrateFromDraft: true });
                    }
                }
            } else {
                const detachedPanel = _mountedEditorEls.get(uid);
                if (detachedPanel) {
                    detachedPanel.remove();
                    _mountedEditorEls.delete(uid);
                }
                if (!state.dirty && !state.externalDeleted) {
                    _openEditors.delete(uid);
                }
            }
        }
    }

    for (const check of bodyEl.querySelectorAll('[data-weg-group-mixed]')) check.indeterminate = true;
    renderGroupNavigation(navigationSections);
    bodyEl.scrollTop = prevScrollTop;

    const undoCount = getUndoCount(_currentBook);
    const undoHtml = `<button type="button" class="weg-btn weg-undo-btn" data-weg-footer-action="undo" data-undo-count="${undoCount}" ${undoCount === 0 ? 'hidden' : ''} ${_writingToggle || _loadingBook ? 'disabled' : ''}>${UNDO_SVG}<span>${getUndoLabel(_currentBook)}</span></button>`;
    const batchToggle = backdrop.querySelector('.weg-batch-toggle');
    if (batchToggle) {
        batchToggle.disabled = _loadedSummaries.length === 0 || _loadingBook;
        batchToggle.setAttribute('aria-pressed', String(_batchMode));
    }
    const collapseAllBtn = backdrop.querySelector('#weg-collapse-all');
    if (collapseAllBtn instanceof HTMLButtonElement) {
        const allCollapsed = collapseTargets.every((section) => section.effectiveCollapsed);
        collapseAllBtn.hidden = collapseTargets.length === 0;
        collapseAllBtn.querySelector('span').textContent = allCollapsed ? '全部展开' : '全部折叠';
        syncGroupChevronIcon(collapseAllBtn, !allCollapsed);
        collapseAllBtn.onclick = () => toggleCollapseAllGroups(collapseTargets.map(({ id }) => id), !allCollapsed);
    }

    if (_batchMode) {
        footerEl.innerHTML = `
            <div class="weg-footer-status-wrap"><div class="weg-footer-status">已选 <strong>${_selectedUids.size}</strong> 条</div>${undoHtml}</div>
            <div class="weg-footer-buttons">
                <button type="button" class="weg-btn weg-btn-subtle" data-weg-footer-action="select-visible">全选当前</button>
                <button type="button" class="weg-btn weg-btn-primary" data-weg-footer-action="batch-move" ${_selectedUids.size === 0 ? 'disabled' : ''}>移入分组…</button>
                <button type="button" class="weg-btn weg-btn-subtle" data-weg-footer-action="exit-batch">完成</button>
            </div>
        `;
    } else {
        const customGroupCount = bookCfg.groups.length;
        const openCount = _openEditors.size;
        const statusText = _writingToggle
            ? '正在单次合并保存世界书…'
            : (_currentBook
                ? (openCount > 0 ? `共 ${customGroupCount} 个自定义分组 · 已展开 ${openCount} 条编辑` : `共 ${customGroupCount} 个自定义分组`)
                : '未选择世界书');
        footerEl.innerHTML = `
            <div class="weg-footer-status-wrap"><div class="weg-footer-status">${esc(statusText)}</div>${undoHtml}</div>
        `;
    }
    syncEntryPage(backdrop.querySelector('.weg-modal'));
}

function buildEntryRowInnerHtml(entry, isPinned = false) {
    const isEnabled = !entry.disabled;
    const isSelected = _selectedUids.has(entry.uid);
    const hasAgentMeta = hasAgentWorldbookMeta(entry);
    const displayTitle = hasAgentMeta
        ? (stripAgentWorldbookMeta(entry.title) || entry.title)
        : entry.title;
    const agentTakeoverBadgeHtml = hasAgentMeta
        ? '<span class="weg-agent-takeover-badge" title="Agent 接管条目（只读）：保留原分组与原始标题" aria-label="Agent 接管（只读）">Agent 接管</span>'
        : '';

    let dotClass = 'is-normal';
    let dotTitle = '关键词触发条目';
    if (entry.constant) {
        dotClass = 'is-constant';
        dotTitle = '常驻条目（蓝灯）';
    } else if (entry.vectorized) {
        dotClass = 'is-vector';
        dotTitle = '向量触发条目';
    }

    let greetingBadgeHtml = '';
    const greetMeta = _greetingIndex?.byUid?.get?.(entry.uid);
    if (greetMeta) {
        const incList = greetMeta.includeGreetings;
        const excList = greetMeta.excludeGreetings;
        if (incList.length > 0) {
            const first = incList[0];
            const shortText = incList.length === 1
                ? `被${first.label}引用`
                : `被 ${incList.length} 条开场白引用`;
            const fullTip = `被以下开场白引用：${incList.map((g) => (g.title ? `${g.label} · ${g.title}` : g.label)).join('、')}。套用对应开场方案时开启此条目。`;
            greetingBadgeHtml = `<span class="weg-greet-tag" title="${esc(fullTip)}">${esc(shortText)}</span>`;
        } else if (excList.length > 0) {
            const fullTip = `套用${excList.map((g) => (g.title ? `${g.label} · ${g.title}` : g.label)).join('、')}的方案时关闭此条目。`;
            greetingBadgeHtml = `<span class="weg-greet-tag is-exclude" title="${esc(fullTip)}">指定开场方案中关闭</span>`;
        }
    }

    const keysPreview = entry.keys.length > 0 ? `触发词：${entry.keys.join('、')}` : '无触发词';
    const rowTooltip = `[#${entry.uid}] ${displayTitle}\n${keysPreview}`;

    const batchCheckboxHtml = _batchMode
        ? `<span class="weg-checkbox${isSelected ? ' is-checked' : ''}" aria-hidden="true">${isSelected ? '✓' : ''}</span>`
        : '';

    return `
        <div class="weg-entry-main" title="${esc(rowTooltip)}">
            ${batchCheckboxHtml}
            ${!_batchMode && !_searchQuery.trim() && _statusFilter === 'all'
                ? '<span class="weg-entry-drag" data-weg-entry-drag title="拖动调整组内顺序"><i class="fa-solid fa-grip-vertical" aria-hidden="true"></i></span>' : ''}
            <span class="weg-strategy-dot ${dotClass}" title="${esc(dotTitle)}"></span>
            <span class="weg-entry-uid" title="#${esc(entry.uid)}" hidden aria-hidden="true">#${esc(entry.uid)}</span>
            <span class="weg-entry-title">${esc(displayTitle)}</span>
            ${agentTakeoverBadgeHtml}
            ${greetingBadgeHtml}
        </div>
        <div class="weg-row-controls">
            <button
                type="button"
                class="weg-switch weg-switch-sm${isEnabled ? ' is-on' : ''}"
                role="switch"
                aria-checked="${isEnabled ? 'true' : 'false'}"
                aria-label="切换条目 ${esc(displayTitle)}"
                data-weg-entry-toggle="${esc(entry.uid)}"
                data-weg-next-enabled="${isEnabled ? '0' : '1'}"
                ${_writingToggle ? 'disabled' : ''}
            >
                <span class="weg-switch-thumb"></span>
            </button>
            <button
                type="button"
                class="weg-more-btn"
                aria-label="条目操作菜单"
                aria-expanded="false"
                data-weg-entry-menu="${esc(entry.uid)}"
            >···</button>
            <button
                type="button"
                class="weg-pin-btn${isPinned ? ' is-pinned' : ''}"
                data-weg-pin-entry="${esc(entry.uid)}"
                aria-pressed="${isPinned ? 'true' : 'false'}"
                aria-label="${isPinned ? '取消置顶条目' : '置顶条目'}"
                title="${isPinned ? '取消置顶条目' : '置顶条目'}"
            ><i class="fa-${isPinned ? 'solid' : 'regular'} fa-star" aria-hidden="true"></i></button>
        </div>
    `;
}

function renderEntryItemHtml(entry, isPinned = false) {
    const isEnabled = !entry.disabled;
    const isSelected = _selectedUids.has(entry.uid);
    const isExpanded = _openEditors.has(entry.uid);

    return `
        <div class="weg-entry-item" data-weg-entry-item="${esc(entry.uid)}">
            <div class="weg-entry-row${isEnabled ? '' : ' is-disabled'}${isPinned ? ' is-pinned' : ''}${isExpanded ? ' is-expanded' : ''}${_batchMode ? ' is-batch' : ''}${isSelected ? ' is-selected' : ''}" data-weg-entry-row="${esc(entry.uid)}">
                ${buildEntryRowInnerHtml(entry, isPinned)}
            </div>
            <div class="weg-acc-slot" data-weg-acc-slot="${esc(entry.uid)}"></div>
        </div>
    `;
}

// ============================================================================
// Multi-Open Inline Accordion Editor (Lazy Mount + Immediate Clean Unmount)
// ============================================================================

function createAccordionPanelShell(uid) {
    const panel = document.createElement('div');
    panel.className = 'weg-acc-panel';
    panel.setAttribute('data-weg-acc-uid', String(uid));
    return panel;
}

function renderAccordionLoadingState(panelEl, uid) {
    panelEl.innerHTML = `
        <div class="weg-acc-state-box">
            <span>正在读取条目 #${esc(uid)}…</span>
            <button type="button" class="weg-btn weg-btn-subtle weg-acc-mini-btn" data-weg-acc-action="collapse">收起</button>
        </div>
    `;
    panelEl.querySelector('[data-weg-acc-action="collapse"]')?.addEventListener('click', () => {
        requestCollapseAccordionEditor(uid);
    });
}

function renderAccordionErrorState(panelEl, uid, errorMsg) {
    panelEl.innerHTML = `
        <div class="weg-acc-state-box is-error">
            <span>${esc(errorMsg || '读取条目失败')}</span>
            <button type="button" class="weg-btn weg-btn-subtle weg-acc-mini-btn" data-weg-acc-action="collapse">收起</button>
        </div>
    `;
    panelEl.querySelector('[data-weg-acc-action="collapse"]')?.addEventListener('click', () => {
        requestCollapseAccordionEditor(uid);
    });
}

function syncAccordionPanelPreferences(panelEl) {
    if (!(panelEl instanceof HTMLElement)) return;
    const settings = getSettings();
    const isMono = Boolean(settings.editorMonospace);
    const heightSize = VALID_EDITOR_HEIGHTS.includes(settings.editorHeightSize) ? settings.editorHeightSize : 'M';

    panelEl.setAttribute('data-weg-height', heightSize);
    const textarea = panelEl.querySelector('[data-weg-acc-field="content"]');
    if (textarea instanceof HTMLTextAreaElement) {
        textarea.classList.toggle('is-monospace', isMono);
        textarea.classList.remove('is-size-s', 'is-size-m', 'is-size-l');
        textarea.classList.add(`is-size-${heightSize.toLowerCase()}`);
    }
    const monoBtn = panelEl.querySelector('[data-weg-acc-action="toggle-monospace"]');
    if (monoBtn instanceof HTMLElement) {
        monoBtn.classList.toggle('is-active', isMono);
        monoBtn.setAttribute('aria-pressed', isMono ? 'true' : 'false');
    }
    panelEl.querySelectorAll('[data-weg-acc-height]').forEach((btn) => {
        if (!(btn instanceof HTMLElement)) return;
        const active = btn.getAttribute('data-weg-acc-height') === heightSize;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
}

function syncAllMountedAccordionPreferences() {
    for (const panelEl of _mountedEditorEls.values()) {
        syncAccordionPanelPreferences(panelEl);
    }
}

function updateAccordionPanelChrome(panelEl, state) {
    if (!(panelEl instanceof HTMLElement) || !state) return;

    const statusEl = panelEl.querySelector('[data-weg-acc-field="status"]');
    const saveBtn = panelEl.querySelector('[data-weg-acc-action="save"]');
    const collapseBtn = panelEl.querySelector('[data-weg-acc-action="collapse"]');
    const locateBtn = panelEl.querySelector('[data-weg-acc-action="locate"]');
    const staleBanner = panelEl.querySelector('[data-weg-acc-field="stale-banner"]');
    const staleMsgEl = panelEl.querySelector('[data-weg-acc-field="stale-msg"]');
    const reloadLatestBtn = panelEl.querySelector('[data-weg-acc-action="reload-latest"]');
    const undoBtn = panelEl.querySelector('[data-weg-acc-action="undo"]');
    const redoBtn = panelEl.querySelector('[data-weg-acc-action="redo"]');

    if (undoBtn instanceof HTMLButtonElement) {
        undoBtn.disabled = !state.history?.canUndo?.() || Boolean(state.saving);
    }
    if (redoBtn instanceof HTMLButtonElement) {
        redoBtn.disabled = !state.history?.canRedo?.() || Boolean(state.saving);
    }

    if (staleBanner instanceof HTMLElement) {
        staleBanner.hidden = !state.externalStale;
        if (staleMsgEl instanceof HTMLElement) {
            staleMsgEl.textContent = state.externalDeleted
                ? '该条目已被其他操作删除（已保留你的未保存草稿）'
                : '该条目已被外部更新（已保留你的未保存草稿）';
        }
        if (reloadLatestBtn instanceof HTMLElement) {
            reloadLatestBtn.hidden = Boolean(state.externalDeleted);
        }
    }

    if (statusEl instanceof HTMLElement) {
        statusEl.classList.toggle('is-dirty', Boolean(state.dirty || state.externalDeleted));
        if (state.saving) {
            statusEl.textContent = '正在保存…';
        } else if (state.error) {
            statusEl.textContent = state.error;
        } else if (state.externalDeleted) {
            statusEl.textContent = '条目已在外部删除，可复制草稿或放弃';
        } else if (state.dirty) {
            statusEl.textContent = '有未保存的修改';
        } else {
            statusEl.textContent = '其余原生高级字段原样保留';
        }
    }

    const isSaving = Boolean(state.saving);
    const isExtDeleted = Boolean(state.externalDeleted);
    const disableSave = state.loading || isSaving || Boolean(state.error) || isExtDeleted;
    if (saveBtn instanceof HTMLButtonElement) saveBtn.disabled = disableSave;
    if (collapseBtn instanceof HTMLButtonElement) collapseBtn.disabled = isSaving;
    if (locateBtn instanceof HTMLButtonElement) locateBtn.disabled = isSaving || Boolean(state.loading) || isExtDeleted;
}

function applySnapshotToMountedForm(panelEl, state) {
    if (!(panelEl instanceof HTMLElement) || !state?.draft) return;
    const data = state.draft;

    const commentInput = panelEl.querySelector('[data-weg-acc-field="comment"]');
    const enabledSwitch = panelEl.querySelector('[data-weg-acc-field="enabled"]');
    const modeSelect = panelEl.querySelector('[data-weg-acc-field="mode"]');
    const posSelect = panelEl.querySelector('[data-weg-acc-field="position"]');
    const depthInput = panelEl.querySelector('[data-weg-acc-field="depth"]');
    const orderInput = panelEl.querySelector('[data-weg-acc-field="order"]');
    const keysInput = panelEl.querySelector('[data-weg-acc-field="key"]');
    const keys2Input = panelEl.querySelector('[data-weg-acc-field="keysecondary"]');
    const contentArea = panelEl.querySelector('[data-weg-acc-field="content"]');
    const counterEl = panelEl.querySelector('[data-weg-acc-field="counter"]');

    if (commentInput instanceof HTMLInputElement) commentInput.value = String(data.comment ?? '');
    if (enabledSwitch instanceof HTMLElement) {
        const on = Boolean(data.enabled);
        enabledSwitch.setAttribute('aria-checked', on ? 'true' : 'false');
        enabledSwitch.classList.toggle('is-on', on);
    }
    if (modeSelect instanceof HTMLSelectElement) modeSelect.value = String(data.mode ?? ENTRY_ACTIVATION_MODES.SELECTIVE);
    if (posSelect instanceof HTMLSelectElement) posSelect.value = String(data.position ?? WORLD_INFO_POSITION.BEFORE);
    if (depthInput instanceof HTMLInputElement) {
        depthInput.value = String(data.depth ?? 4);
        depthInput.disabled = Number(data.position) !== WORLD_INFO_POSITION.AT_DEPTH;
    }
    if (orderInput instanceof HTMLInputElement) orderInput.value = String(data.order ?? 100);
    if (keysInput instanceof HTMLInputElement) keysInput.value = Array.isArray(data.key) ? data.key.join(', ') : '';
    if (keys2Input instanceof HTMLInputElement) keys2Input.value = Array.isArray(data.keysecondary) ? data.keysecondary.join(', ') : '';
    if (contentArea instanceof HTMLTextAreaElement) contentArea.value = String(data.content ?? '');
    if (state.history && !state.dirty) {
        state.history.reset(String(data.content ?? ''), 0, 0);
    }
    if (counterEl instanceof HTMLElement) {
        const text = String(data.content ?? '');
        counterEl.textContent = `${text.length} 字 · ≈ ${estimateEntryTokens(text)} tokens`;
    }
}

function mountAccordionFormIntoPanel(panelEl, state, { hydrateFromDraft = false } = {}) {
    const uid = state.uid;
    const entry = hydrateFromDraft && state.draft ? state.draft : state.initialSnapshot;
    if (!entry) return;

    const safeId = makeSafeDomId(uid);
    const showVectorOption = entry.mode === ENTRY_ACTIVATION_MODES.VECTORIZED;
    const isAtDepth = entry.position === WORLD_INFO_POSITION.AT_DEPTH;
    const settings = getSettings();
    const isMono = Boolean(settings.editorMonospace);
    const heightSize = VALID_EDITOR_HEIGHTS.includes(settings.editorHeightSize) ? settings.editorHeightSize : 'M';
    const contentText = String(entry.content ?? '');
    if (!state.history) {
        state.history = createTextareaHistory(contentText, 0, 0);
    }

    panelEl.setAttribute('data-weg-height', heightSize);
    panelEl.innerHTML = `
        <div class="weg-acc-stale-banner" data-weg-acc-field="stale-banner" ${state.externalStale ? '' : 'hidden'}>
            <span class="weg-acc-stale-msg" data-weg-acc-field="stale-msg"></span>
            <button type="button" class="weg-mini-btn" data-weg-acc-action="reload-latest" ${state.externalDeleted ? 'hidden' : ''}>载入最新</button>
        </div>

        <div class="weg-acc-form">
            <div class="weg-acc-top-row">
                <div class="weg-acc-title-col">
                    <label class="weg-field-label" for="weg-acc-comment-${safeId}">条目标题</label>
                    <div class="weg-input-with-clear">
                        <input type="text" class="weg-input" id="weg-acc-comment-${safeId}" data-weg-acc-field="comment" placeholder="填写条目标题或备注…" autocomplete="off" spellcheck="false" />
                        <button type="button" class="weg-clear-input-btn" data-weg-acc-clear="comment">清空</button>
                    </div>
                </div>
                <div class="weg-acc-enable-col">
                    <span class="weg-field-label">启用</span>
                    <button
                        type="button"
                        class="weg-switch${entry.enabled ? ' is-on' : ''}"
                        id="weg-acc-enabled-${safeId}"
                        data-weg-acc-field="enabled"
                        role="switch"
                        aria-checked="${entry.enabled ? 'true' : 'false'}"
                        aria-label="切换条目启用状态"
                    >
                        <span class="weg-switch-thumb"></span>
                    </button>
                </div>
            </div>

            <details class="weg-acc-advanced" ${state.advancedOpen ? 'open' : ''}>
                <summary>触发与插入设置</summary>
                <div class="weg-acc-advanced-fields">
            <div class="weg-acc-meta-grid">
                <div class="weg-acc-field">
                    <label class="weg-field-label" for="weg-acc-mode-${safeId}">触发方式</label>
                    <select class="weg-select" id="weg-acc-mode-${safeId}" data-weg-acc-field="mode">
                        <option value="${ENTRY_ACTIVATION_MODES.CONSTANT}">蓝灯 · 常驻生效</option>
                        <option value="${ENTRY_ACTIVATION_MODES.SELECTIVE}">绿灯 · 关键词触发</option>
                        ${showVectorOption ? `<option value="${ENTRY_ACTIVATION_MODES.VECTORIZED}">紫灯 · 向量触发</option>` : ''}
                    </select>
                </div>
                <div class="weg-acc-field">
                    <label class="weg-field-label" for="weg-acc-position-${safeId}">插入位置</label>
                    <select class="weg-select" id="weg-acc-position-${safeId}" data-weg-acc-field="position">
                        <option value="${WORLD_INFO_POSITION.BEFORE}">角色定义前</option>
                        <option value="${WORLD_INFO_POSITION.AFTER}">角色定义后</option>
                        <option value="${WORLD_INFO_POSITION.AN_TOP}">作者注释前</option>
                        <option value="${WORLD_INFO_POSITION.AN_BOTTOM}">作者注释后</option>
                        <option value="${WORLD_INFO_POSITION.AT_DEPTH}">指定深度 (@D)</option>
                        <option value="${WORLD_INFO_POSITION.EM_TOP}">示范对话前</option>
                        <option value="${WORLD_INFO_POSITION.EM_BOTTOM}">示范对话后</option>
                        <option value="${WORLD_INFO_POSITION.OUTLET}">输出槽 (Outlet)</option>
                    </select>
                </div>
                <div class="weg-acc-field">
                    <label class="weg-field-label" for="weg-acc-depth-${safeId}">深度</label>
                    <input type="number" class="weg-input weg-acc-depth-input" id="weg-acc-depth-${safeId}" data-weg-acc-field="depth" min="0" max="999" step="1" ${isAtDepth ? '' : 'disabled'} />
                </div>
                <div class="weg-acc-field">
                    <label class="weg-field-label" for="weg-acc-order-${safeId}">顺序</label>
                    <input type="number" class="weg-input" id="weg-acc-order-${safeId}" data-weg-acc-field="order" min="0" max="9999" step="1" />
                </div>
            </div>

            <div class="weg-acc-keys-grid">
                <div class="weg-acc-field">
                    <label class="weg-field-label" for="weg-acc-keys-${safeId}">主触发词 <span class="weg-field-hint">(逗号分隔，支持正则)</span></label>
                    <div class="weg-input-with-clear">
                        <input type="text" class="weg-input" id="weg-acc-keys-${safeId}" data-weg-acc-field="key" placeholder="例如：王都, 皇城" autocomplete="off" spellcheck="false" />
                        <button type="button" class="weg-clear-input-btn" data-weg-acc-clear="key">清空</button>
                    </div>
                </div>
                <div class="weg-acc-field">
                    <label class="weg-field-label" for="weg-acc-keys2-${safeId}">次触发词 <span class="weg-field-hint">(常驻模式可留空)</span></label>
                    <div class="weg-input-with-clear">
                        <input type="text" class="weg-input" id="weg-acc-keys2-${safeId}" data-weg-acc-field="keysecondary" placeholder="可选过滤词…" autocomplete="off" spellcheck="false" />
                        <button type="button" class="weg-clear-input-btn" data-weg-acc-clear="keysecondary">清空</button>
                    </div>
                </div>
            </div>
                </div>
            </details>

            <div class="weg-acc-content-wrap">
                <div class="weg-acc-content-head">
                    <label class="weg-field-label" for="weg-acc-content-${safeId}">条目正文</label>
                    <div class="weg-acc-editor-tools">
                        <button
                            type="button"
                            class="weg-editor-tool-btn"
                            data-weg-acc-action="undo"
                            title="撤回正文改动 (Ctrl+Z)"
                            disabled
                        >${UNDO_SVG} 撤回</button>
                        <button
                            type="button"
                            class="weg-editor-tool-btn"
                            data-weg-acc-action="redo"
                            title="取消撤回 (Ctrl+Y / Ctrl+Shift+Z)"
                            disabled
                        >${UNDO_SVG} 重做</button>
                        <button
                            type="button"
                            class="weg-editor-tool-btn"
                            data-weg-acc-action="copy-content"
                            title="复制完整条目正文"
                        >复制正文</button>
                        <button
                            type="button"
                            class="weg-editor-tool-btn${isMono ? ' is-active' : ''}"
                            data-weg-acc-action="toggle-monospace"
                            aria-pressed="${isMono ? 'true' : 'false'}"
                            title="切换等宽代码字体 / 常规字体"
                        >等宽代码字体</button>
                        <div class="weg-size-seg" role="group" aria-label="编辑框高度">
                            <button type="button" class="weg-size-seg-btn${heightSize === 'S' ? ' is-active' : ''}" data-weg-acc-height="S" aria-pressed="${heightSize === 'S' ? 'true' : 'false'}" title="紧凑高度">S</button>
                            <button type="button" class="weg-size-seg-btn${heightSize === 'M' ? ' is-active' : ''}" data-weg-acc-height="M" aria-pressed="${heightSize === 'M' ? 'true' : 'false'}" title="标准高度">M</button>
                            <button type="button" class="weg-size-seg-btn${heightSize === 'L' ? ' is-active' : ''}" data-weg-acc-height="L" aria-pressed="${heightSize === 'L' ? 'true' : 'false'}" title="加高视图">L</button>
                        </div>
                        <span class="weg-acc-counter" data-weg-acc-field="counter">${contentText.length} 字 · ≈ ${estimateEntryTokens(contentText)} tokens</span>
                    </div>
                </div>
                <div class="weg-acc-find-row">
                    <input
                        type="text"
                        class="weg-input weg-acc-find-input"
                        id="weg-acc-find-${safeId}"
                        data-weg-acc-field="find-query"
                        placeholder="框内查找正文关键词…"
                        autocomplete="off"
                        spellcheck="false"
                    />
                    <span class="weg-acc-find-count" data-weg-acc-field="find-count"></span>
                    <button type="button" class="weg-editor-tool-btn" data-weg-acc-action="find-prev" title="定位上一个匹配">上一个</button>
                    <button type="button" class="weg-editor-tool-btn" data-weg-acc-action="find-next" title="定位下一个匹配">下一个</button>
                </div>
                <textarea
                    class="weg-textarea weg-acc-textarea${isMono ? ' is-monospace' : ''} is-size-${heightSize.toLowerCase()}"
                    id="weg-acc-content-${safeId}"
                    data-weg-acc-field="content"
                    spellcheck="false"
                    placeholder="填写该条目触发后注入的正文内容…（支持 Tab / Shift+Tab 缩进与 Ctrl+Z 撤回）"
                ></textarea>
            </div>

            <div class="weg-acc-actions">
                <span class="weg-acc-status" data-weg-acc-field="status"></span>
                <div class="weg-acc-action-btns">
                    <button type="button" class="weg-btn weg-btn-subtle" data-weg-acc-action="locate" title="在酒馆原生编辑器中定位此条目">跳原生定位</button>
                    <button type="button" class="weg-btn weg-btn-subtle" data-weg-acc-action="collapse">收起</button>
                    <button type="button" class="weg-btn weg-btn-primary" data-weg-acc-action="save">保存</button>
                </div>
            </div>
        </div>
    `;

    applySnapshotToMountedForm(panelEl, state);
    const advanced = panelEl.querySelector('.weg-acc-advanced');
    advanced.addEventListener('toggle', () => { state.advancedOpen = advanced.open; });

    const commentInput = panelEl.querySelector('[data-weg-acc-field="comment"]');
    const enabledSwitch = panelEl.querySelector('[data-weg-acc-field="enabled"]');
    const modeSelect = panelEl.querySelector('[data-weg-acc-field="mode"]');
    const posSelect = panelEl.querySelector('[data-weg-acc-field="position"]');
    const depthInput = panelEl.querySelector('[data-weg-acc-field="depth"]');
    const orderInput = panelEl.querySelector('[data-weg-acc-field="order"]');
    const keysInput = panelEl.querySelector('[data-weg-acc-field="key"]');
    const keys2Input = panelEl.querySelector('[data-weg-acc-field="keysecondary"]');
    const contentArea = panelEl.querySelector('[data-weg-acc-field="content"]');
    const counterEl = panelEl.querySelector('[data-weg-acc-field="counter"]');
    const findInput = panelEl.querySelector('[data-weg-acc-field="find-query"]');
    const findCountEl = panelEl.querySelector('[data-weg-acc-field="find-count"]');

    const syncDraftFromDom = () => {
        if (!_openEditors.has(uid) || !state.initialSnapshot) return;
        const init = state.initialSnapshot;
        const posVal = posSelect instanceof HTMLSelectElement
            ? Number.parseInt(posSelect.value, 10)
            : init.position;
        const parsedDepth = depthInput instanceof HTMLInputElement
            ? Number.parseInt(depthInput.value, 10)
            : init.depth;
        const parsedOrder = orderInput instanceof HTMLInputElement
            ? Number(orderInput.value)
            : init.order;

        const nextPos = Number.isInteger(posVal) ? posVal : init.position;
        const nextDepth = Number.isInteger(parsedDepth)
            ? Math.max(0, Math.min(1000, parsedDepth))
            : init.depth;
        const nextOrder = Number.isFinite(parsedOrder) ? Math.round(parsedOrder) : init.order;
        const nextContent = contentArea instanceof HTMLTextAreaElement ? contentArea.value : init.content;

        if (depthInput instanceof HTMLInputElement) {
            depthInput.disabled = nextPos !== WORLD_INFO_POSITION.AT_DEPTH;
        }
        if (counterEl instanceof HTMLElement) {
            counterEl.textContent = `${nextContent.length} 字 · ≈ ${estimateEntryTokens(nextContent)} tokens`;
        }

        state.draft = {
            uid: init.uid,
            comment: commentInput instanceof HTMLInputElement ? commentInput.value : init.comment,
            enabled: enabledSwitch instanceof HTMLElement
                ? enabledSwitch.getAttribute('aria-checked') === 'true'
                : init.enabled,
            mode: modeSelect instanceof HTMLSelectElement ? modeSelect.value : init.mode,
            position: nextPos,
            depth: nextDepth,
            order: nextOrder,
            key: keysInput instanceof HTMLInputElement ? parseEntryKeywordsInput(keysInput.value) : init.key,
            keysecondary: keys2Input instanceof HTMLInputElement ? parseEntryKeywordsInput(keys2Input.value) : init.keysecondary,
            content: nextContent,
        };
        state.dirty = computeEditDirty(init, state.draft);
        updateAccordionPanelChrome(panelEl, state);
    };

    state.syncDraftFromDom = syncDraftFromDom;

    const applyHistorySnap = (snap) => {
        if (!snap || !(contentArea instanceof HTMLTextAreaElement)) return;
        contentArea.value = snap.value;
        if (isDesktopAutoFocusAllowed()) contentArea.focus({ preventScroll: true });
        contentArea.setSelectionRange(snap.selectionStart, snap.selectionEnd);
        syncDraftFromDom();
    };

    const performUndo = () => {
        const snap = state.history?.undo?.();
        if (snap) applyHistorySnap(snap);
    };

    const performRedo = () => {
        const snap = state.history?.redo?.();
        if (snap) applyHistorySnap(snap);
    };

    const performFind = (direction) => {
        if (!(contentArea instanceof HTMLTextAreaElement) || !(findInput instanceof HTMLInputElement)) return;
        const query = findInput.value;
        if (!query) {
            if (findCountEl instanceof HTMLElement) findCountEl.textContent = '';
            return;
        }
        const fromIdx = direction === 'prev' ? contentArea.selectionStart : contentArea.selectionEnd;
        const res = findNextMatchInText(contentArea.value, query, fromIdx, { direction });
        if (findCountEl instanceof HTMLElement) {
            findCountEl.textContent = res.found ? `${res.matchIndex + 1}/${res.totalMatches}` : '0/0';
        }
        if (!res.found) {
            showToast('info', '未找到匹配内容');
            return;
        }
        if (isDesktopAutoFocusAllowed()) contentArea.focus({ preventScroll: true });
        contentArea.setSelectionRange(res.start, res.end);
    };

    const formEl = panelEl.querySelector('.weg-acc-form');
    if (formEl instanceof HTMLElement) {
        formEl.addEventListener('compositionstart', () => {
            state.composing = true;
        });
        formEl.addEventListener('compositionend', (ev) => {
            state.composing = false;
            if (ev.target === contentArea && contentArea instanceof HTMLTextAreaElement) {
                state.history?.push?.(contentArea.value, contentArea.selectionStart, contentArea.selectionEnd);
            }
            syncDraftFromDom();
        });
        formEl.addEventListener('input', (ev) => {
            if (state.composing) return;
            if (ev.target === findInput) {
                if (findCountEl instanceof HTMLElement) {
                    const q = findInput.value;
                    if (!q) {
                        findCountEl.textContent = '';
                    } else if (contentArea instanceof HTMLTextAreaElement) {
                        const probe = findNextMatchInText(contentArea.value, q, 0, { direction: 'next' });
                        findCountEl.textContent = probe.found ? `${probe.totalMatches} 处` : '0/0';
                    }
                }
                return;
            }
            if (ev.target === contentArea && contentArea instanceof HTMLTextAreaElement) {
                state.history?.push?.(contentArea.value, contentArea.selectionStart, contentArea.selectionEnd);
            }
            syncDraftFromDom();
        });
        formEl.addEventListener('change', (ev) => {
            if (ev.target === findInput) return;
            syncDraftFromDom();
        });
    }

    if (findInput instanceof HTMLInputElement) {
        findInput.addEventListener('keydown', (ev) => {
            if (ev.isComposing || state.composing || ev.keyCode === 229) return;
            if (ev.key === 'Enter') {
                ev.preventDefault();
                performFind(ev.shiftKey ? 'prev' : 'next');
            }
        });
    }

    if (contentArea instanceof HTMLTextAreaElement) {
        contentArea.addEventListener('keydown', (ev) => {
            if (ev.isComposing || state.composing || ev.keyCode === 229) return;
            if (ev.key === 'Tab') {
                ev.preventDefault();
                const res = applyTextareaTabIndent(
                    contentArea.value,
                    contentArea.selectionStart,
                    contentArea.selectionEnd,
                    { shiftKey: ev.shiftKey, indentStr: '  ' },
                );
                contentArea.value = res.value;
                contentArea.selectionStart = res.selectionStart;
                contentArea.selectionEnd = res.selectionEnd;
                state.history?.push?.(res.value, res.selectionStart, res.selectionEnd);
                syncDraftFromDom();
                return;
            }
            if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
                const lower = ev.key.toLowerCase();
                if (lower === 'z' && !ev.shiftKey) {
                    ev.preventDefault();
                    performUndo();
                } else if ((lower === 'y' && !ev.shiftKey) || (lower === 'z' && ev.shiftKey)) {
                    ev.preventDefault();
                    performRedo();
                }
            }
        });
    }

    panelEl.querySelector('[data-weg-acc-action="undo"]')?.addEventListener('click', performUndo);
    panelEl.querySelector('[data-weg-acc-action="redo"]')?.addEventListener('click', performRedo);
    panelEl.querySelector('[data-weg-acc-action="find-prev"]')?.addEventListener('click', () => performFind('prev'));
    panelEl.querySelector('[data-weg-acc-action="find-next"]')?.addEventListener('click', () => performFind('next'));
    panelEl.querySelector('[data-weg-acc-action="copy-content"]')?.addEventListener('click', async () => {
        if (!(contentArea instanceof HTMLTextAreaElement)) return;
        if (!contentArea.value) {
            showToast('info', '条目正文为空');
            return;
        }
        const ok = await copyTextToClipboard(contentArea.value);
        showToast(ok ? 'success' : 'warning', ok ? '已复制条目正文' : '复制失败，请手动全选复制');
    });

    enabledSwitch?.addEventListener('click', () => {
        if (!(enabledSwitch instanceof HTMLElement)) return;
        const nextOn = enabledSwitch.getAttribute('aria-checked') !== 'true';
        enabledSwitch.setAttribute('aria-checked', nextOn ? 'true' : 'false');
        enabledSwitch.classList.toggle('is-on', nextOn);
        syncDraftFromDom();
    });

    panelEl.querySelectorAll('[data-weg-acc-clear]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const field = btn.getAttribute('data-weg-acc-clear');
            const inp = field ? panelEl.querySelector(`[data-weg-acc-field="${field}"]`) : null;
            if (inp instanceof HTMLInputElement) {
                inp.value = '';
                syncDraftFromDom();
                if (isDesktopAutoFocusAllowed()) inp.focus({ preventScroll: true });
            }
        });
    });

    panelEl.querySelector('[data-weg-acc-action="toggle-monospace"]')?.addEventListener('click', () => {
        const cur = getSettings();
        cur.editorMonospace = !cur.editorMonospace;
        notifySettingsChanged();
        syncAllMountedAccordionPreferences();
    });

    panelEl.querySelectorAll('[data-weg-acc-height]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const size = btn.getAttribute('data-weg-acc-height');
            if (!size || !VALID_EDITOR_HEIGHTS.includes(size)) return;
            const cur = getSettings();
            cur.editorHeightSize = size;
            notifySettingsChanged();
            syncAllMountedAccordionPreferences();
        });
    });

    panelEl.querySelector('[data-weg-acc-action="save"]')?.addEventListener('click', () => {
        void handleSaveAccordionEntry(uid);
    });

    panelEl.querySelector('[data-weg-acc-action="collapse"]')?.addEventListener('click', () => {
        requestCollapseAccordionEditor(uid);
    });

    panelEl.querySelector('[data-weg-acc-action="locate"]')?.addEventListener('click', () => {
        requestLocateFromAccordion(uid);
    });

    panelEl.querySelector('[data-weg-acc-action="reload-latest"]')?.addEventListener('click', () => {
        if (state.externalDeleted || !state.initialSnapshot) {
            showToast('warning', '该条目已在外部删除');
            return;
        }
        state.draft = {
            ...state.initialSnapshot,
            key: [...state.initialSnapshot.key],
            keysecondary: [...state.initialSnapshot.keysecondary],
        };
        state.dirty = false;
        state.externalStale = false;
        state.externalDeleted = false;
        applySnapshotToMountedForm(panelEl, state);
        updateAccordionPanelChrome(panelEl, state);
    });

    updateAccordionPanelChrome(panelEl, state);
}

async function toggleAccordionEditor(uid) {
    const targetUid = String(uid ?? '').trim();
    if (!targetUid) return;
    if (_openEditors.has(targetUid)) {
        requestCollapseAccordionEditor(targetUid);
        return;
    }
    await openAccordionEditor(targetUid);
}

async function openAccordionEditor(uid) {
    if (typeof document === 'undefined' || !_isOpen || !_currentBook) return;
    const targetUid = String(uid ?? '').trim();
    const targetBook = _currentBook;
    if (!targetUid) return;
    if (_openEditors.has(targetUid)) return;

    const loadSeq = ++_editorLoadCounter;
    const state = {
        uid: targetUid,
        worldName: targetBook,
        loadSeq,
        loading: true,
        saving: false,
        dirty: false,
        error: '',
        externalStale: false,
        externalDeleted: false,
        composing: false,
        initialSnapshot: null,
        draft: null,
        syncDraftFromDom: null,
    };
    _openEditors.set(targetUid, state);

    const backdrop = document.getElementById(MODAL_BACKDROP_ID);
    const slot = backdrop?.querySelector(`[data-weg-acc-slot="${cssEsc(targetUid)}"]`);
    const row = backdrop?.querySelector(`[data-weg-entry-row="${cssEsc(targetUid)}"]`);
    if (row instanceof HTMLElement) row.classList.add('is-expanded');

    let panelEl = _mountedEditorEls.get(targetUid);
    if (!panelEl) {
        panelEl = createAccordionPanelShell(targetUid);
        _mountedEditorEls.set(targetUid, panelEl);
    }
    if (slot instanceof HTMLElement) {
        slot.appendChild(panelEl);
        renderAccordionLoadingState(panelEl, targetUid);
    }
    updateFooterOpenEditorCount(backdrop);

    let res = await loadWorldbookEntryForEditUncached(targetBook, targetUid);
    const liveState = _openEditors.get(targetUid);
    if (!liveState || liveState.loadSeq !== loadSeq || !_isOpen) {
        return;
    }
    if (liveState.worldName !== _currentBook) {
        if (!res.ok) {
            res = await loadWorldbookEntryForEditUncached(liveState.worldName, targetUid);
            if (!_openEditors.has(targetUid) || _openEditors.get(targetUid).loadSeq !== loadSeq || !_isOpen) {
                return;
            }
        }
        if (liveState.worldName !== _currentBook) {
            collapseAccordionEditorImmediate(targetUid);
            return;
        }
    }

    const activePanel = _mountedEditorEls.get(targetUid);
    if (!res.ok || !res.entry) {
        liveState.loading = false;
        liveState.error = res.error || '读取条目失败';
        if (activePanel) {
            renderAccordionErrorState(activePanel, targetUid, liveState.error);
        }
        return;
    }

    liveState.loading = false;
    liveState.initialSnapshot = res.entry;
    liveState.draft = {
        ...res.entry,
        key: [...res.entry.key],
        keysecondary: [...res.entry.keysecondary],
    };

    if (activePanel) {
        mountAccordionFormIntoPanel(activePanel, liveState, { hydrateFromDraft: false });
    }
}

function updateFooterOpenEditorCount(backdrop) {
    if (!backdrop || _batchMode || _writingToggle || !_currentBook) return;
    const footerStatus = backdrop.querySelector('.weg-footer-status');
    if (!(footerStatus instanceof HTMLElement)) return;
    const settings = getSettings();
    const customGroupCount = getBookConfigMutable(settings, _currentBook).groups.length;
    const openCount = _openEditors.size;
    footerStatus.textContent = openCount > 0
        ? `共 ${customGroupCount} 个自定义分组 · 已展开 ${openCount} 条编辑`
        : `共 ${customGroupCount} 个自定义分组`;
}

function collapseAccordionEditorImmediate(uid, { skipRender = false } = {}) {
    const targetUid = String(uid ?? '').trim();
    if (!targetUid) return;
    const state = _openEditors.get(targetUid);
    if (state) {
        state.loadSeq = -1;
    }
    _openEditors.delete(targetUid);

    const panelEl = _mountedEditorEls.get(targetUid);
    if (panelEl) {
        panelEl.remove();
        _mountedEditorEls.delete(targetUid);
    }

    if (typeof document !== 'undefined') {
        const backdrop = document.getElementById(MODAL_BACKDROP_ID);
        const row = backdrop?.querySelector(`[data-weg-entry-row="${cssEsc(targetUid)}"]`);
        if (row instanceof HTMLElement) row.classList.remove('is-expanded');
        const deletedCard = backdrop?.querySelector(`.weg-deleted-draft-card[data-weg-deleted-uid="${cssEsc(targetUid)}"]`);
        if (deletedCard instanceof HTMLElement) {
            const wrap = deletedCard.parentElement;
            deletedCard.remove();
            if (wrap instanceof HTMLElement && wrap.children.length === 0) {
                wrap.remove();
            }
        }
        if (!skipRender) {
            updateFooterOpenEditorCount(backdrop);
        }
    }
}

function requestCollapseAccordionEditor(uid) {
    const targetUid = String(uid ?? '').trim();
    const state = _openEditors.get(targetUid);
    if (!state) return;
    if (state.saving) return;
    if (state.dirty) {
        _submodal = {
            type: 'confirm-discard',
            scope: 'accordion',
            uid: targetUid,
            nextAction: 'collapse',
        };
        renderSubmodalHost();
        return;
    }
    collapseAccordionEditorImmediate(targetUid);
}

function requestLocateFromAccordion(uid) {
    const targetUid = String(uid ?? '').trim();
    const state = _openEditors.get(targetUid);
    if (!state || state.loading || state.saving) return;
    if (state.dirty) {
        _submodal = {
            type: 'confirm-discard',
            scope: 'accordion',
            uid: targetUid,
            nextAction: 'locate',
        };
        renderSubmodalHost();
        return;
    }
    executeLocateForEntry(
        state.worldName || _currentBook,
        targetUid,
        state.draft?.comment || state.initialSnapshot?.comment || state.draft?.key?.[0] || '',
    );
}

function executeLocateForEntry(worldName, uid, hint) {
    if (!worldName || !uid) return;
    const narrow = isNarrowViewport();
    const shouldClose = narrow || getSettings().closeOnLocate !== false;
    if (shouldClose) {
        const dirtyCount = getDirtyEditorUids().length;
        if (dirtyCount > 0) {
            _submodal = { type: 'confirm-discard', scope: 'modal', nextAction: 'locate', targetBook: worldName, uid, hint, dirtyCount };
            renderSubmodalHost();
            return;
        }
        closeEntryGroupsModal();
    }
    if (narrow) _callbacks?.onRevealNativeEditor?.();
    if (getNativeGroupingPreferences().active) _nativeView?.revealNativeEntryGroup(worldName, uid);
    void locateEntryInNativeEditor(worldName, uid, hint).then((ok) => {
        if (!ok) showToast('info', `未能定位「${worldName}」的「${entryDisplayLabel(uid)}」`);
    });
}

function refreshEntryRowAndStatsInPlace(uid, disabledChanged) {
    if (typeof document === 'undefined') return;
    const backdrop = document.getElementById(MODAL_BACKDROP_ID);
    if (!backdrop) return;
    const settings = getSettings();
    const bookCfg = _currentBook ? getBookConfigMutable(settings, _currentBook) : normalizeBookConfig(null);
    const entry = _loadedSummaries.find((e) => e.uid === uid);

    if (entry) {
        const row = backdrop.querySelector(`.weg-entry-row[data-weg-entry-row="${cssEsc(uid)}"]`);
        if (row instanceof HTMLElement) {
            const isPinned = Array.isArray(bookCfg.pinnedEntryUids) && bookCfg.pinnedEntryUids.includes(uid);
            row.classList.toggle('is-disabled', Boolean(entry.disabled));
            row.classList.toggle('is-pinned', isPinned);
            row.classList.toggle('is-expanded', _openEditors.has(uid));
            row.innerHTML = buildEntryRowInnerHtml(entry, isPinned);
        }
    }

    if (disabledChanged) {
        const grouped = buildGroupedView(_loadedSummaries, bookCfg, { sortPinned: false });
        const statsEl = backdrop.querySelector('#weg-header-stats');
        if (statsEl instanceof HTMLElement) {
            statsEl.textContent = `已开 ${grouped.totalEnabled} / ${grouped.totalEntries} 条`;
        }
        for (const sec of grouped.sections) {
            const card = backdrop.querySelector(`.weg-group-card[data-weg-group-card="${cssEsc(sec.id)}"]`);
            if (!(card instanceof HTMLElement)) continue;
            const countEl = card.querySelector('.weg-group-count');
            if (countEl instanceof HTMLElement) {
                countEl.textContent = `${sec.enabledCount}/${sec.totalCount}`;
            }
            const sw = card.querySelector(`[data-weg-group-toggle="${cssEsc(sec.id)}"]`);
            if (sw instanceof HTMLElement) {
                const switchOn = sec.mode === GROUP_MODES.RADIO ? sec.enabledCount > 0 : sec.allEnabled;
                const switchPartial = !switchOn && sec.someEnabled;
                sw.classList.toggle('is-on', switchOn);
                sw.classList.toggle('is-partial', switchPartial);
                sw.setAttribute('aria-checked', switchOn ? 'true' : 'false');
                const hasEnabled = sec.allEnabled || sec.someEnabled;
                const label = hasEnabled ? '关闭整组并记住搭配' : bookCfg.pausedGroupStates[sec.id] ? '恢复上次搭配' : '开启整组条目';
                sw.setAttribute('title', label);
                sw.setAttribute('aria-label', `${label}：${sec.name}`);
            }
        }
        renderSaveBindingBar(backdrop.querySelector('#weg-save-bar'));
    }
}

async function handleSaveAccordionEntry(uid) {
    const targetUid = String(uid ?? '').trim();
    const state = _openEditors.get(targetUid);
    if (!state || state.loading || state.saving || _writingToggle || state.error) {
        return false;
    }

    state.syncDraftFromDom?.();
    const draft = state.draft;
    if (!draft) return false;

    const targetBook = state.worldName;
    state.saving = true;
    _writingToggle = true;

    const panelEl = _mountedEditorEls.get(targetUid);
    if (panelEl) updateAccordionPanelChrome(panelEl, state);

    let res;
    try {
        res = await saveWorldbookEntryEdit(targetBook, targetUid, {
            comment: draft.comment,
            enabled: draft.enabled,
            mode: draft.mode,
            key: draft.key,
            keysecondary: draft.keysecondary,
            position: draft.position,
            depth: draft.depth,
            order: draft.order,
            content: draft.content,
        });
    } finally {
        _writingToggle = false;
        flushPendingDatabaseRefresh();
    }

    if (!_isOpen || _openEditors.get(targetUid) !== state || state.worldName !== targetBook || _currentBook !== targetBook) {
        if (_openEditors.get(targetUid) === state) {
            state.saving = false;
            const activePanel = _mountedEditorEls.get(targetUid);
            if (activePanel) updateAccordionPanelChrome(activePanel, state);
            if (_isOpen && !res?.ok) {
                showToast('error', res?.error || '世界书已切换或改名，请重新保存');
            }
        }
        return false;
    }

    state.saving = false;
    if (!res?.ok) {
        const activePanel = _mountedEditorEls.get(targetUid);
        if (activePanel) updateAccordionPanelChrome(activePanel, state);
        showToast('error', res?.error || '保存条目失败');
        return false;
    }

    _loadedSummaries = res.summaries;
    if (res.disabledChanged) {
        recordStateIntoActiveChatIfMatching(targetBook, _loadedSummaries, {
            greetingIndex: _greetingIndex,
        });
    }
    syncAllNativeEntryPoints();

    state.initialSnapshot = res.entry;
    state.draft = {
        ...res.entry,
        key: [...res.entry.key],
        keysecondary: [...res.entry.keysecondary],
    };
    state.dirty = false;
    state.externalStale = false;
    state.externalDeleted = false;

    const activePanel = _mountedEditorEls.get(targetUid);
    if (activePanel) {
        applySnapshotToMountedForm(activePanel, state);
        updateAccordionPanelChrome(activePanel, state);
    }
    refreshEntryRowAndStatsInPlace(targetUid, res.disabledChanged);
    showToast('success', `「${entryDisplayLabel(targetUid)}」已保存`);
    return true;
}

// ============================================================================
// Submodals
// ============================================================================

function closeSubmodal() {
    _submodal?.bulk?.controller.abort();
    _submodal = null;
    renderSubmodalHost();
}

function openGroupFormSubmodal(existingGroup = null) {
    _submodal = {
        type: 'group-form',
        groupId: existingGroup?.id || null,
        initialName: existingGroup?.name || '',
        mode: existingGroup?.mode || GROUP_MODES.NORMAL,
        sceneKeywordsText: (existingGroup?.sceneKeywords || []).join(', '),
        cooldownTurns: existingGroup?.cooldownTurns || 2,
    };
    renderSubmodalHost();
}

function openBatchMoveSubmodal(uids) {
    _submodal = {
        type: 'batch-move',
        uids: [...new Set(uids)],
    };
    renderSubmodalHost();
}

async function openAutoDetectSubmodal() {
    const targetBook = _currentBook;

    if (!_greetingIndex && targetBook) {
        const res = await resolveGreetingCoordinationForBook(targetBook, { allowFetchShallow: true });
        if (!_isOpen || _currentBook !== targetBook) return;
        if (res.greetingIndex) {
            _greetingCharName = res.characterName || '';
            _greetingIndex = res.greetingIndex;
        }
    }

    _submodal = {
        type: 'auto-detect',
        strategy: 'smart',
        onlyUngrouped: true,
    };
    refreshAutoGroupPreview(_submodal);
    renderSubmodalHost();
}

function getAutoGroupRules(settings, strategy) {
    return settings.autoGroupSchemes.find((scheme) => `custom:${scheme.id}` === strategy)?.rules;
}

function selectedProposalCount(state) {
    const lists = state.bulk ? state.bulk.plans.values() : [state.proposals];
    let count = 0;
    for (const proposals of lists) count += proposals.filter((proposal) => proposal.checked).length;
    return count;
}

async function runAutoGroupScan(state, host, { continuing = false } = {}) {
    if (_submodal !== state || state.bulk?.phase === 'scanning') return;
    state.bulk?.controller.abort();
    const previous = state.bulk;
    const worldNames = continuing && previous?.worldNames ? previous.worldNames : [...new Set(getWorldNames())];
    const bulk = continuing ? previous : {
        phase: 'scanning',
        plans: new Map(),
        strategy: previous?.strategy ?? state.strategy,
        onlyUngrouped: previous?.onlyUngrouped ?? state.onlyUngrouped,
        worldNames,
        total: worldNames.length,
        done: 0,
        failed: [],
    };
    if (!bulk) return;
    bulk.controller = new AbortController();
    bulk.phase = 'scanning';
    const settings = getSettings();
    state.bulk = bulk;
    const { signal } = bulk.controller;
    const { scanWorldbooksForEntryGroups } = await import('./bulk-auto-group.js');
    if (_submodal !== state || state.bulk !== bulk || signal.aborted) return;
    do {
        renderSubmodalHost();
        const result = await scanWorldbooksForEntryGroups(worldNames, {
            bookConfigs: settings.books,
            databaseAutoGroupingEnabled: settings.databaseAutoGroupingEnabled,
            strategy: bulk.strategy,
            customRules: getAutoGroupRules(settings, bulk.strategy),
            onlyUngrouped: bulk.onlyUngrouped,
            startIndex: bulk.done,
            batchSize: settings.autoGroupBatchSize ?? 20,
            signal,
            onProgress(done) {
                if (_submodal !== state || state.bulk !== bulk) return;
                bulk.done = done;
                const meter = host.querySelector('#weg-detect-progress');
                if (meter) meter.textContent = `正在扫描 ${done} / ${bulk.total} 本世界书`;
            },
        });
        if (_submodal !== state || state.bulk !== bulk) return;
        for (const [world, plans] of result.plans) bulk.plans.set(world, plans);
        bulk.failed.push(...result.failed);
        bulk.done = result.nextIndex;
        if (signal.aborted || settings.autoGroupAutoContinue === false || bulk.done >= bulk.total) break;
    } while (bulk.done < bulk.total);
    bulk.phase = 'ready';
    bulk.activeBook = bulk.plans.has(bulk.activeBook) ? bulk.activeBook
        : bulk.plans.has(_currentBook) ? _currentBook : bulk.plans.keys().next().value;
    renderSubmodalHost();
    const body = host.querySelector('.weg-submodal-body');
    if (body) body.scrollTop = 0;
}

function selectedAutoGroups(proposals, assignments, onlyUngrouped) {
    const chosen = proposals.filter((proposal) => proposal.checked);
    return onlyUngrouped ? chosen.map((proposal) => ({
        ...proposal,
        uids: proposal.uids.filter((uid) => !assignments[uid]),
    })).filter((proposal) => proposal.uids.length) : chosen;
}

async function applyBulkAutoGroups(state) {
    const bulk = state?.bulk;
    if (!bulk || state.applying) return;
    state.applying = true;
    bulk.phase = 'applying';
    renderSubmodalHost();

    let skippedBooks = 0;
    let booksChanged = 0;
    let groupsApplied = 0;
    const finishInterruptedApply = () => {
        if (!booksChanged) return;
        showToast('info', `全库应用已中止，已提交 ${booksChanged} 本，可在各书撤销`);
        if (_isOpen) renderModalContents();
    };
    try {
        const available = new Set(getWorldNames());
        for (const [worldName, proposals] of bulk.plans) {
            if (_submodal !== state || state.bulk !== bulk || bulk.controller.signal.aborted) {
                finishInterruptedApply();
                return;
            }
            if (!available.has(worldName)) continue;
            const prepared = await loadDatabaseAutoGroupBeforeFreshRead({
                worldName,
                getSettings,
                normalizeBookConfig,
                isCurrent: () => _submodal === state && state.bulk === bulk && !bulk.controller.signal.aborted,
                peekModule: peekDatabaseAutoGroupModule,
                loadModule: loadDatabaseAutoGroupModule,
                // WHY: Preview UIDs can stale during lazy import; read each book only after protection is ready.
                readFresh: () => loadWorldbookSummariesUncached(worldName, { signal: bulk.controller.signal }),
            });
            if (_submodal !== state || state.bulk !== bulk || bulk.controller.signal.aborted || prepared.status === 'stale') {
                finishInterruptedApply();
                return;
            }
            if (prepared.status === 'error' || prepared.status === 'unavailable' || !prepared.fresh?.ok) {
                skippedBooks += 1;
                continue;
            }
            const fresh = prepared.fresh;

            // WHY: Re-read settings after the last await so a closed window or changed readonly set cannot apply stale proposals.
            const settings = getSettings();
            const oldCfg = normalizeBookConfig(settings.books?.[worldName]);
            const dbEnabled = isDatabaseAutoGroupingEnabled(settings, worldName, oldCfg);
            const dbModule = dbEnabled ? prepared.module || peekDatabaseAutoGroupModule() : null;
            if (dbEnabled && !dbModule) {
                skippedBooks += 1;
                continue;
            }
            const safeProposals = dbEnabled
                ? dbModule.filterDatabaseGroupProposals(proposals, fresh.summaries, oldCfg.assignments, {
                    enabled: true,
                    onlyUngrouped: bulk.onlyUngrouped,
                })
                : proposals.map((proposal) => ({
                    ...proposal,
                    uids: proposal.uids.filter((uid) => fresh.summaries.some((entry) => String(entry.uid) === String(uid))),
                })).filter((proposal) => proposal.uids.length > 0);
            const chosen = selectedAutoGroups(safeProposals, oldCfg.assignments, bulk.onlyUngrouped);
            if (!chosen.length) continue;
            const nextCfg = applyAutoGroupProposals(oldCfg, chosen);
            if (JSON.stringify(oldCfg) === JSON.stringify(nextCfg)) continue;
            if (_submodal !== state || state.bulk !== bulk || bulk.controller.signal.aborted) {
                finishInterruptedApply();
                return;
            }
            pushUndoSnapshot(worldName, oldCfg);
            saveBookConfigWithCleanEmpty(settings, worldName, nextCfg);
            booksChanged++;
            groupsApplied += chosen.length;
        }
        closeSubmodal();
        renderModalContents();
        const skippedLabel = skippedBooks ? `；${skippedBooks} 本无法复核，已跳过` : '';
        showToast(booksChanged ? 'success' : 'info', booksChanged
            ? `已为 ${booksChanged} 本世界书应用 ${groupsApplied} 个分组${skippedLabel}，可在各书撤销分组操作。如需全部还原，可在条目分组设置中点击「解散全部」，将所有世界书的条目恢复为未分组。`
            : skippedBooks ? `有 ${skippedBooks} 本世界书无法复核，未应用这些书的分组建议。` : '所选条目分组没有变化。');
    } catch {
        showToast('error', booksChanged
            ? `全库复核中断，已提交 ${booksChanged} 本，可在各书撤销。`
            : '复核全库分组建议失败，未应用未复核的书目。');
    } finally {
        state.applying = false;
        if (_submodal === state && state.bulk === bulk) {
            bulk.phase = 'ready';
            renderSubmodalHost();
        }
    }
}

function invalidateBulkPreview(bulk, strategy, onlyUngrouped) {
    Object.assign(bulk, { phase: 'idle', strategy, onlyUngrouped, plans: new Map(), failed: [], activeBook: '', worldNames: null, done: 0, total: 0 });
}

function openSettingsSubmodal() {
    _submodal = { type: 'settings' };
    renderSubmodalHost();
}

function refreshAutoGroupPreview(state) {
    const settings = getSettings();
    const rules = getAutoGroupRules(settings, state.strategy);
    const actionable = getDatabaseActionableSummaries(_loadedSummaries,
        normalizeBookConfig(settings.books?.[_currentBook]));
    const agentMetaUids = new Set(actionable.filter((entry) => hasAgentWorldbookMeta(entry))
        .map((entry) => String(entry?.uid ?? '')));
    const proposals = detectAutoGroups(actionable, {
        strategy: state.strategy,
        onlyUngrouped: state.onlyUngrouped,
        existingAssignments: settings.books[_currentBook]?.assignments,
        greetingIndex: _greetingIndex,
        customRules: rules,
    }).map((item) => ({ ...item, uids: item.uids.filter((uid) => !agentMetaUids.has(String(uid))) }))
        .filter((item) => item.uids.length > 0);
    state.proposals = proposals.map((item) => ({ ...item, checked: true, mode: item.suggestedMode }));
}

function renderAutoGroupSchemeEditor(host, state) {
    const { id, name, rules } = state.schemeDraft;
    const settings = getSettings();
    host.innerHTML = `
        <div class="weg-submodal-card weg-submodal-wide" role="dialog" aria-label="自定义分组方案">
            <div class="weg-submodal-header">
                <span class="weg-submodal-title">自定义分组方案</span>
                <button type="button" class="weg-icon-btn" data-weg-scheme-back aria-label="返回"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
            <div class="weg-submodal-body weg-scheme-editor">
                <label>编辑方案
                    <select class="weg-select" id="weg-scheme-select">
                        <option value="">新建方案</option>
                        ${settings.autoGroupSchemes.map((scheme) => `<option value="${esc(scheme.id)}" ${id === scheme.id ? 'selected' : ''}>${esc(scheme.name)}</option>`).join('')}
                    </select>
                </label>
                <label>方案名称
                    <input class="weg-input" type="text" spellcheck="false" autocomplete="off" id="weg-scheme-name" value="${esc(name)}" />
                </label>
                <p class="weg-detect-status">按顺序检查条目标题。多个关键词用逗号隔开，命中任一词即归入这一组。</p>
                <div class="weg-scheme-rules">
                    ${rules.map((rule, index) => `
                        <div class="weg-scheme-rule" data-weg-scheme-rule>
                            <label>标题关键词<input class="weg-input" type="text" spellcheck="false" autocomplete="off" data-weg-scheme-keywords value="${esc(rule.keywords)}" /></label>
                            <label>归入分组<input class="weg-input" type="text" spellcheck="false" autocomplete="off" data-weg-scheme-group value="${esc(rule.group)}" /></label>
                            <button type="button" class="weg-icon-btn" data-weg-scheme-remove="${index}" aria-label="删除这条规则" ${rules.length === 1 ? 'disabled' : ''}><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                        </div>
                    `).join('')}
                </div>
                <button type="button" class="weg-btn" id="weg-scheme-add"><i class="fa-solid fa-plus" aria-hidden="true"></i> 添加规则</button>
            </div>
            <div class="weg-submodal-footer">
                <button type="button" class="weg-btn weg-btn-primary" id="weg-scheme-save">保存方案</button>
                <button type="button" class="weg-btn" data-weg-scheme-back>取消</button>
            </div>
        </div>
    `;
    const readDraft = () => ({
        id,
        name: host.querySelector('#weg-scheme-name').value.trim(),
        rules: [...host.querySelectorAll('[data-weg-scheme-rule]')].map((row) => ({
            keywords: row.querySelector('[data-weg-scheme-keywords]').value,
            group: row.querySelector('[data-weg-scheme-group]').value,
        })),
    });
    host.querySelectorAll('[data-weg-scheme-back]').forEach((button) => button.addEventListener('click', () => {
        delete state.schemeDraft;
        renderSubmodalHost();
    }));
    host.querySelector('#weg-scheme-select').addEventListener('change', (event) => {
        openAutoGroupSchemeDraft(state, event.target.value);
    });
    host.querySelector('#weg-scheme-add').addEventListener('click', () => {
        state.schemeDraft = readDraft();
        state.schemeDraft.rules.push({ keywords: '', group: '' });
        renderSubmodalHost();
    });
    host.querySelectorAll('[data-weg-scheme-remove]').forEach((button) => button.addEventListener('click', () => {
        state.schemeDraft = readDraft();
        state.schemeDraft.rules.splice(Number(button.dataset.wegSchemeRemove), 1);
        renderSubmodalHost();
    }));
    host.querySelector('#weg-scheme-save').addEventListener('click', () => {
        const draft = readDraft();
        const [scheme] = normalizeAutoGroupSchemes([{ ...draft, id: draft.id || createGroupId('scheme') }]);
        if (!scheme || scheme.rules.length !== draft.rules.length) {
            showToast('info', '请填写方案名称和每条规则的关键词、分组名称。');
            return;
        }
        const latest = getSettings();
        if (latest.autoGroupSchemes.some((item) => item.id !== scheme.id && item.name === scheme.name)) {
            showToast('info', '已有同名方案，请换个名称。');
            return;
        }
        const index = latest.autoGroupSchemes.findIndex((item) => item.id === scheme.id);
        if (index === -1) latest.autoGroupSchemes.push(scheme);
        else latest.autoGroupSchemes[index] = scheme;
        notifySettingsChanged();
        const strategy = `custom:${scheme.id}`;
        if (state.bulk) invalidateBulkPreview(state.bulk, strategy, state.bulk.onlyUngrouped);
        else {
            state.strategy = strategy;
            refreshAutoGroupPreview(state);
        }
        delete state.schemeDraft;
        renderSubmodalHost();
    });
}

function openAutoGroupSchemeDraft(state, id) {
    const scheme = getSettings().autoGroupSchemes.find((item) => item.id === id);
    state.schemeDraft = scheme ? {
        ...scheme,
        rules: scheme.rules.map(({ group, keywords }) => ({ group, keywords: keywords.join('，') })),
    } : { id: '', name: '', rules: [{ group: '', keywords: '' }] };
    renderSubmodalHost();
}

function renderSubmodalHost() {
    if (typeof document === 'undefined') return;
    const host = document.querySelector(`#${MODAL_BACKDROP_ID} #weg-submodal-host`);
    if (!(host instanceof HTMLElement)) return;

    if (!_submodal) {
        host.hidden = true;
        host.innerHTML = '';
        return;
    }

    host.hidden = false;

    if (_submodal.type === 'confirm-discard') {
        const scope = _submodal.scope || 'accordion';
        const nextAction = _submodal.nextAction || 'collapse';
        if (scope === 'modal') {
            const dirtyCount = _submodal.dirtyCount || getDirtyEditorUids().length;
            const targetBook = _submodal.targetBook || '';
            const { uid, hint } = _submodal;
            host.innerHTML = `
                <div class="weg-submodal-card weg-submodal-compact" role="dialog" aria-label="放弃未保存的修改">
                    <div class="weg-submodal-header">
                        <span class="weg-submodal-title">有未保存的修改</span>
                        <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                    </div>
                    <div class="weg-submodal-body">
                        <p class="weg-empty-desc">当前有 ${dirtyCount} 个展开的条目存在未保存修改，离开后这些改动将会丢失。</p>
                    </div>
                    <div class="weg-submodal-footer weg-discard-footer">
                        <button type="button" class="weg-btn weg-btn-danger" id="weg-discard-drop-btn">放弃全部修改</button>
                        <button type="button" class="weg-btn weg-btn-subtle" id="weg-discard-stay-btn">继续编辑</button>
                    </div>
                </div>
            `;
            wireCommonSubmodalClose(host);
            host.querySelector('#weg-discard-stay-btn')?.addEventListener('click', () => closeSubmodal());
            host.querySelector('#weg-discard-drop-btn')?.addEventListener('click', () => {
                closeSubmodal();
                clearAllEditors();
                if (nextAction === 'switch-book') {
                    _batchMode = false;
                    _selectedUids.clear();
                    void loadBookIntoModal(targetBook, { silent: false, preserveSelection: false });
                } else if (nextAction === 'locate') {
                    executeLocateForEntry(targetBook, uid, hint);
                } else {
                    closeEntryGroupsModal();
                }
            });
            return;
        }

        const uid = _submodal.uid || '';
        const targetState = _openEditors.get(uid);
        const isExtDeleted = Boolean(targetState?.externalDeleted);
        const saveLabel = nextAction === 'locate' ? '保存并定位' : '保存并收起';
        const promptBody = isExtDeleted
            ? `「${esc(entryDisplayLabel(uid))}」已被其他操作删除，但还保留着未保存草稿，放弃后这些改动将会丢失。`
            : `「${esc(entryDisplayLabel(uid))}」还有尚未保存的修改，收起或离开后这些改动将会丢失。`;
        host.innerHTML = `
            <div class="weg-submodal-card weg-submodal-compact" role="dialog" aria-label="放弃未保存的修改">
                <div class="weg-submodal-header">
                    <span class="weg-submodal-title">有未保存的修改</span>
                    <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="weg-submodal-body">
                    <p class="weg-empty-desc">${promptBody}</p>
                </div>
                <div class="weg-submodal-footer weg-discard-footer">
                    ${isExtDeleted ? '' : `<button type="button" class="weg-btn weg-btn-primary" id="weg-discard-save-btn">${saveLabel}</button>`}
                    <button type="button" class="weg-btn weg-btn-danger" id="weg-discard-drop-btn">放弃修改</button>
                    <button type="button" class="weg-btn weg-btn-subtle" id="weg-discard-stay-btn">继续编辑</button>
                </div>
            </div>
        `;
        wireCommonSubmodalClose(host);
        host.querySelector('#weg-discard-stay-btn')?.addEventListener('click', () => closeSubmodal());
        host.querySelector('#weg-discard-drop-btn')?.addEventListener('click', () => {
            const state = _openEditors.get(uid);
            const snapWorld = state?.worldName || _currentBook;
            const snapHint = state?.draft?.comment || state?.initialSnapshot?.comment || state?.draft?.key?.[0] || '';
            closeSubmodal();
            collapseAccordionEditorImmediate(uid);
            if (nextAction === 'locate') {
                executeLocateForEntry(snapWorld, uid, snapHint);
            }
        });
        host.querySelector('#weg-discard-save-btn')?.addEventListener('click', async () => {
            const state = _openEditors.get(uid);
            const snapWorld = state?.worldName || _currentBook;
            const snapHint = state?.draft?.comment || state?.initialSnapshot?.comment || state?.draft?.key?.[0] || '';
            closeSubmodal();
            const ok = await handleSaveAccordionEntry(uid);
            if (!ok) return;
            if (nextAction === 'locate') {
                executeLocateForEntry(snapWorld, uid, snapHint);
            } else {
                collapseAccordionEditorImmediate(uid);
            }
        });
        return;
    }

    if (_submodal.type === 'group-form') {
        const isEdit = Boolean(_submodal.groupId);
        const showSceneOpts = _submodal.mode === GROUP_MODES.SCENE;
        host.innerHTML = `
            <div class="weg-submodal-card" role="dialog" aria-label="${isEdit ? '编辑分组' : '新建分组'}">
                <div class="weg-submodal-header">
                    <span class="weg-submodal-title">${isEdit ? '编辑分组' : '新建分组'}</span>
                    <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="weg-submodal-body">
                    <label class="weg-field-label" for="weg-group-name-input">分组名称</label>
                    <div class="weg-input-with-clear">
                        <input type="text" class="weg-input" id="weg-group-name-input" value="${esc(_submodal.initialName)}" placeholder="例如：支线 A / 场景组" maxlength="40" autocomplete="off" spellcheck="false" />
                        <button type="button" class="weg-clear-input-btn" id="weg-group-name-clear">清空</button>
                    </div>

                    <div class="weg-field-label weg-field-label--spaced">开关联动模式</div>
                    <div class="weg-mode-options" id="weg-group-mode-list">
                        ${renderModeOptionHtml(GROUP_MODES.NORMAL, _submodal.mode, '普通组', '整组一键全开或全关，与其他分组互不影响')}
                        ${renderModeOptionHtml(GROUP_MODES.IF_LINE, _submodal.mode, 'IF 线（组间互斥）', '同组条目可以一起开启。开启本组会关闭本书其他 IF 线组。')}
                        ${renderModeOptionHtml(GROUP_MODES.SCENE, _submodal.mode, '情境按需组（如 NSFW）', '日常对话保持关闭；最近消息出现触发词时当轮自动开启，脱离剧情后自动关回')}
                        ${renderModeOptionHtml(GROUP_MODES.RADIO, _submodal.mode, '组内单选组', '开启本组内任意一条时，自动关闭本组其余条目')}
                    </div>

                    <div class="weg-scene-extra" id="weg-scene-extra" ${showSceneOpts ? '' : 'hidden'}>
                    <label class="weg-field-label weg-field-label--spaced" for="weg-scene-kw-input">自定义情境触发词（留空则使用内置亲密剧情词库）</label>
                        <div class="weg-input-with-clear">
                            <input type="text" class="weg-input" id="weg-scene-kw-input" value="${esc(_submodal.sceneKeywordsText)}" placeholder="多个词用逗号分隔" autocomplete="off" spellcheck="false" />
                            <button type="button" class="weg-clear-input-btn" id="weg-scene-kw-clear">清空</button>
                        </div>
                        <div class="weg-scene-cooldown-row">
                            <span>脱离触发词后继续保持开启轮数</span>
                            <input type="number" class="weg-input weg-cooldown-input" id="weg-scene-cooldown-input" min="1" max="10" value="${Number(_submodal.cooldownTurns) || 2}" />
                        </div>
                    </div>
                </div>
                <div class="weg-submodal-footer">
                    <button type="button" class="weg-btn weg-btn-primary" id="weg-group-save-btn">${isEdit ? '保存修改' : '创建分组'}</button>
                    <button type="button" class="weg-btn weg-btn-subtle" data-weg-sub-close="1">取消</button>
                </div>
            </div>
        `;
        wireGroupFormSubmodal(host);
        return;
    }

    if (_submodal.type === 'batch-move') {
        const settings = getSettings();
        const bookCfg = getBookConfigMutable(settings, _currentBook);
        const count = _submodal.uids.length;

        const modeNameMap = {
            [GROUP_MODES.NORMAL]: '普通组',
            [GROUP_MODES.IF_LINE]: 'IF 线 · 组间互斥',
            [GROUP_MODES.SCENE]: '情境按需',
            [GROUP_MODES.RADIO]: '组内单选',
        };

        const groupItemsHtml = bookCfg.groups.map((g) => `
            <button type="button" class="weg-move-target-btn" data-weg-move-target="${esc(g.id)}">
                <span class="weg-move-target-name">${esc(g.name)}</span>
                <span class="weg-move-target-meta">${esc(modeNameMap[g.mode] || '普通组')}</span>
            </button>
        `).join('');

        host.innerHTML = `
            <div class="weg-submodal-card weg-move-card" role="dialog" aria-label="移动条目到分组">
                <div class="weg-submodal-header">
                    <span class="weg-submodal-title">移动已选的 ${count} 个条目</span>
                    <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="weg-submodal-body">
                    <div class="weg-field-label">选择已有分组</div>
                    <div class="weg-move-target-list">
                        ${groupItemsHtml || '<div class="weg-group-empty">当前还没有自定义分组，可在下方直接新建并移入</div>'}
                        <button type="button" class="weg-move-target-btn is-muted" data-weg-move-target="${SPECIAL_GROUP_UNGROUPED}">
                            <span class="weg-move-target-name">移回「未分组」</span>
                            <span class="weg-move-target-meta">解除分组归属</span>
                        </button>
                    </div>

                    <div class="weg-field-label weg-field-label--spaced">或直接新建分组并移入</div>
                    <div class="weg-inline-new-group">
                        <div class="weg-input-with-clear">
                            <input type="text" class="weg-input" id="weg-quick-new-group-input" placeholder="输入新分组名称…" maxlength="40" autocomplete="off" spellcheck="false" />
                            <button type="button" class="weg-clear-input-btn" id="weg-quick-new-clear">清空</button>
                        </div>
                        <button type="button" class="weg-btn weg-btn-primary" id="weg-quick-new-move-btn">新建并移入</button>
                    </div>
                </div>
                <div class="weg-submodal-footer">
                    <button type="button" class="weg-btn weg-btn-subtle" data-weg-sub-close="1">取消</button>
                </div>
            </div>
        `;
        wireBatchMoveSubmodal(host);
        return;
    }

    if (_submodal.type === 'auto-detect') {
        const state = _submodal;
        if (state.schemeDraft) {
            renderAutoGroupSchemeEditor(host, state);
            return;
        }
        const { bulk } = state;
        const active = bulk || state;
        const scanning = bulk?.phase === 'scanning';
        const applying = Boolean(state.applying || bulk?.phase === 'applying');
        const scanReady = bulk?.phase === 'ready';
        const settings = getSettings();
        const proposals = bulk ? (bulk.plans.get(bulk.activeBook) || []) : state.proposals;
        const checkedCount = selectedProposalCount(state);
        const titles = new Map(_loadedSummaries.map(({ uid, title }) => [uid, title]));
        const sourceLabelMap = {
            scene: '情境识别',
            greeting: '开场白标签',
            divider: '分隔条区间',
            prefix: '标题前缀',
            custom: '标题关键词',
        };

        // WHY: A missing suggestion does not mean the book could not be read.
        const readCount = scanReady ? bulk.done - bulk.failed.length : 0;
        let emptyTitle = scanReady ? '已读取的世界书没有分组建议' : '当前世界书没有分组建议';
        let emptyHint = active.onlyUngrouped
            ? '这次只检查了未分组条目。取消勾选「仅识别未分组条目」可检查全部条目。'
            : '可以换一种识别方案再试。';
        if (scanReady && readCount === 0) {
            emptyTitle = bulk.total ? '本次还没有成功读取世界书' : '书库中没有可扫描的世界书';
            emptyHint = bulk.failed.length ? '展开上方的失败清单查看书名。' : '请确认要扫描的书已保存到书库。';
        }
        const listHtml = proposals.length === 0
            ? `<div class="weg-empty-state weg-empty-compact">
                <p class="weg-empty-title">${emptyTitle}</p>
                <p class="weg-empty-desc">${emptyHint}</p>
               </div>`
            : proposals.map((p, idx) => {
                const examples = p.examples || p.uids.slice(0, 3).map((uid) => ({ uid, title: titles.get(uid) || `条目 #${uid}` }));
                return `
                <div class="weg-detect-row">
                    <label class="weg-detect-check-label">
                        <input type="checkbox" data-weg-detect-idx="${idx}" ${p.checked ? 'checked' : ''} />
                        <span class="weg-detect-name">${esc(p.name)}</span>
                        <span class="weg-badge">${esc(sourceLabelMap[p.source] || '自动')}</span>
                        <span class="weg-group-count">${p.uids.length} 条</span>
                    </label>
                    <select class="weg-select weg-detect-mode-select" data-weg-detect-mode="${idx}" aria-label="分组模式">
                        <option value="${GROUP_MODES.NORMAL}" ${p.mode === GROUP_MODES.NORMAL ? 'selected' : ''}>普通组</option>
                        <option value="${GROUP_MODES.IF_LINE}" ${p.mode === GROUP_MODES.IF_LINE ? 'selected' : ''}>IF 线（组间互斥）</option>
                        <option value="${GROUP_MODES.SCENE}" ${p.mode === GROUP_MODES.SCENE ? 'selected' : ''}>情境按需</option>
                        <option value="${GROUP_MODES.RADIO}" ${p.mode === GROUP_MODES.RADIO ? 'selected' : ''}>组内单选</option>
                    </select>
                    <div class="weg-detect-examples"><span>条目示例${p.uids.length > examples.length ? `（前 ${examples.length} 条）` : ''}</span><ul>${examples.map(({ title }) => `<li>${esc(title)}</li>`).join('')}</ul></div>
                </div>
            `;
            }).join('');

        const title = bulk ? '所有世界书 · 自动分组' : '自动分组预览';
        const customOptions = getSettings().autoGroupSchemes.map(({ id, name }) => {
            const value = `custom:${id}`;
            return `<option value="${esc(value)}" ${active.strategy === value ? 'selected' : ''}>${esc(name)}</option>`;
        }).join('');
        const proposalCount = bulk ? [...bulk.plans.values()].reduce((count, items) => count + items.length, 0) : proposals.length;
        const resultsHeader = scanReady ? `<section class="weg-detect-results">
            <p role="status" class="weg-detect-status">已处理 ${bulk.done} / ${bulk.total} 本 · 有分组建议 ${bulk.plans.size} 本（${proposalCount} 组） · 已读取但无建议 ${readCount - bulk.plans.size} 本 · ${bulk.failed.length} 本读取失败</p>
            ${bulk.failed.length ? `<details class="weg-detect-status"><summary>查看读取失败的世界书</summary><ul>${bulk.failed.map((name) => `<li>${esc(name)}</li>`).join('')}</ul></details>` : ''}
            ${bulk.plans.size ? `<label class="weg-detect-book-result">
                <span>查看哪本书的分组建议${bulk.plans.size > 1 ? `（共 ${bulk.plans.size} 本，点击切换）` : ''}</span>
                <select id="weg-detect-preview-book" class="weg-select">${[...bulk.plans].map(([world, items]) =>
                    `<option value="${esc(world)}" ${bulk.activeBook === world ? 'selected' : ''}>${esc(world)}（${items.filter((item) => item.checked).length}/${items.length} 组）</option>`
                ).join('')}</select>
            </label>` : ''}
            <p class="weg-detect-preview-note">以下仅为预览，点击「应用所选分组」后才生效。</p>
            <h3 class="weg-detect-result-heading">${bulk.activeBook ? `「${esc(bulk.activeBook)}」的分组建议` : '分组建议'}</h3>
            </section>
        ` : '';

        host.innerHTML = `
            <div class="weg-submodal-card weg-submodal-wide" role="dialog" aria-label="${title}">
                <div class="weg-submodal-header">
                    <span class="weg-submodal-title">${title}</span>
                    <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="weg-submodal-body">
                    ${scanReady ? '<details class="weg-detect-options"><summary>调整扫描设置</summary>' : ''}
                    <div class="weg-detect-controls">
                        <div class="weg-detect-strategy-field">
                            <div class="weg-detect-strategy-caption"><label for="weg-detect-strategy">识别方案</label><span aria-hidden="true">·</span><small id="weg-detect-strategy-hint">点击切换</small></div>
                            <select class="weg-select" id="weg-detect-strategy" aria-describedby="weg-detect-strategy-hint" ${scanning || applying ? 'disabled' : ''}>
                            <option value="smart" ${active.strategy === 'smart' ? 'selected' : ''}>智能综合识别（含 NSFW / 前缀 / 分隔条）</option>
                            <option value="scene" ${active.strategy === 'scene' ? 'selected' : ''}>仅识别亲密剧情 (NSFW) 条目</option>
                            <option value="prefix" ${active.strategy === 'prefix' ? 'selected' : ''}>仅按标题前缀（如【世界观】/ 18岁线-）</option>
                            <option value="divider" ${active.strategy === 'divider' ? 'selected' : ''}>仅按分隔条区间（如 === 设定 ===）</option>
                            <option value="greeting" ${active.strategy === 'greeting' ? 'selected' : ''}>仅按作者在开场白中标记的条目</option>
                            ${customOptions}
                            </select>
                        </div>
                        <label class="weg-inline-check">
                            <input type="checkbox" id="weg-detect-only-ungrouped" ${active.onlyUngrouped ? 'checked' : ''} ${scanning || applying ? 'disabled' : ''} />
                            <span>仅识别未分组条目</span>
                        </label>
                    </div>
                    <div class="weg-detect-batch-controls">
                        <label for="weg-detect-batch-size">每批扫描 <select class="weg-select" id="weg-detect-batch-size" ${scanning || applying ? 'disabled' : ''}>${[5, 10, 20, 50].map((size) => `<option value="${size}" ${(settings.autoGroupBatchSize ?? 20) === size ? 'selected' : ''}>${size} 本</option>`).join('')}</select></label>
                        <label class="weg-inline-check"><input type="checkbox" id="weg-detect-auto-continue" ${settings.autoGroupAutoContinue !== false ? 'checked' : ''} ${scanning || applying ? 'disabled' : ''}>分批自动继续</label>
                    </div>
                    ${scanReady ? '</details>' : ''}
                    <div class="weg-detect-actions">
                        <button type="button" class="weg-btn" id="weg-detect-scan-all" aria-describedby="weg-detect-scan-scope" ${scanning || applying ? 'disabled' : ''}><i class="fa-solid fa-layer-group" aria-hidden="true"></i>${bulk?.phase === 'ready' ? '重新扫描书库' : '扫描书库'}</button>
                        ${scanReady && bulk.done < bulk.total ? '<button type="button" class="weg-btn weg-btn-primary" id="weg-detect-continue">继续扫描下一批</button>' : ''}
                        ${scanning ? '<button type="button" class="weg-btn" id="weg-detect-stop">停止扫描</button>' : ''}
                        <button type="button" class="weg-btn" id="weg-detect-manage-schemes" ${scanning || applying ? 'disabled' : ''}><i class="fa-solid fa-sliders" aria-hidden="true"></i> 管理自定义方案</button>
                    </div>
                    <p class="weg-detect-status" id="weg-detect-scan-scope">只扫描书库中已保存的世界书。仅内嵌在角色卡里的书需先导入书库。</p>
                    ${scanning ? `<p id="weg-detect-progress" class="weg-detect-status" role="status">正在扫描 ${bulk.done} / ${bulk.total} 本世界书</p>`
                        : applying ? '<p class="weg-detect-status" role="status">正在重新读取所选书目并移除已变化的条目…</p>' : resultsHeader}
                    ${bulk?.phase === 'idle' ? '<p class="weg-detect-status">方案已更新，点击扫描取得新建议。</p>' : ''}
                    ${!active.onlyUngrouped ? '<p class="weg-detect-status">应用时，选中的建议可移动已有分组里的条目。</p>' : ''}
                    ${!bulk || bulk.phase === 'ready' ? `<div class="weg-detect-list">${listHtml}</div>` : ''}
                </div>
                <div class="weg-submodal-footer">
                    <button type="button" class="weg-btn weg-btn-primary" id="weg-detect-apply-btn" ${scanning || applying || checkedCount === 0 ? 'disabled' : ''}>${applying ? '正在复核…' : `应用所选分组 (${checkedCount})`}</button>
                    ${bulk ? `<button type="button" class="weg-btn" id="weg-detect-back" ${applying ? 'disabled' : ''}>${scanning ? '取消扫描' : '返回当前书'}</button>`
                    : '<button type="button" class="weg-btn weg-btn-subtle" data-weg-sub-close="1">取消</button>'}
                </div>
            </div>
        `;
        wireAutoDetectSubmodal(host);
        return;
    }

    if (_submodal.type === 'settings') {
        const settings = getSettings();
        const hasBookGroups = Boolean(_currentBook && settings.books?.[_currentBook]);
        const hasLibraryGroups = Object.values(settings.books).some((config) => config.groups.length > 0);
        const palette = settings.followMainPalette ? 'follow' : settings.palette;
        const colorMode = settings.followMainColorMode ? 'follow' : settings.colorMode;
        const tabs = [['appearance', '外观'], ['native', '原生编辑器'], ['chat', '聊天联动'], ['reset', '重置与清理']];
        host.innerHTML = `
            <div class="weg-submodal-card weg-settings-card" role="dialog" aria-label="条目分组设置">
                <div class="weg-submodal-header">
                    <span class="weg-submodal-title">条目分组设置</span>
                    <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="weg-settings-tabs" role="tablist" aria-label="设置分类">
                    ${tabs.map(([id, title]) => `<button type="button" class="weg-settings-tab${_lastSettingsTab === id ? ' is-active' : ''}" id="weg-settings-tab-${id}" data-weg-settings-tab="${id}" role="tab" aria-controls="weg-settings-pane-${id}" aria-selected="${_lastSettingsTab === id}" tabindex="${_lastSettingsTab === id ? '0' : '-1'}">${title}</button>`).join('')}
                </div>
                <div class="weg-submodal-body weg-settings-list">
                    <section class="weg-settings-section" id="weg-settings-pane-appearance" data-weg-settings-pane="appearance" role="tabpanel" aria-labelledby="weg-settings-tab-appearance"${_lastSettingsTab === 'appearance' ? '' : ' hidden'}>
                    <h3 class="weg-settings-section-title" id="weg-settings-appearance-title">外观</h3>
                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">弹窗配色方案</div>
                        </div>
                        <select class="weg-select weg-setting-control" id="weg-set-palette">
                            <option value="follow" ${palette === 'follow' ? 'selected' : ''}>跟随主面板</option>
                            <option value="paper" ${palette === 'paper' ? 'selected' : ''}>素雅纸墨</option>
                            <option value="ink" ${palette === 'ink' ? 'selected' : ''}>素纸青岚</option>
                            <option value="warm" ${palette === 'warm' ? 'selected' : ''}>暖笺琥珀</option>
                            <option value="sakura" ${palette === 'sakura' ? 'selected' : ''}>雾粉紫烟</option>
                            <option value="host" ${palette === 'host' ? 'selected' : ''}>跟随酒馆</option>
                        </select>
                    </div>

                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">明暗模式</div>
                        </div>
                        <select class="weg-select weg-setting-control" id="weg-set-colormode">
                            <option value="follow" ${colorMode === 'follow' ? 'selected' : ''}>跟随主面板</option>
                            <option value="auto" ${colorMode === 'auto' ? 'selected' : ''}>跟随酒馆</option>
                            <option value="light" ${colorMode === 'light' ? 'selected' : ''}>浅色模式</option>
                            <option value="dark" ${colorMode === 'dark' ? 'selected' : ''}>深色模式</option>
                        </select>
                    </div>
                    </section>

                    <section class="weg-settings-section" id="weg-settings-pane-native" data-weg-settings-pane="native" role="tabpanel" aria-labelledby="weg-settings-tab-native"${_lastSettingsTab === 'native' ? '' : ' hidden'}>
                    <h3 class="weg-settings-section-title" id="weg-settings-native-title">原生编辑器</h3>
                    <div class="weg-setting-row weg-setting-featured">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name" id="weg-native-btn-label">使用条目分组</div>
                            <div class="weg-setting-desc">关闭后隐藏入口，保留分组记录。</div>
                        </div>
                        <button type="button" class="weg-switch${getNativeGroupingPreferences().showButton ? ' is-on' : ''}" id="weg-set-native-btn" role="switch" aria-labelledby="weg-native-btn-label" aria-checked="${getNativeGroupingPreferences().showButton}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>

                    ${getDatabaseRuntimeApi() ? `<div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name" id="weg-db-auto-global-label">自动整理数据库条目</div>
                            <div class="weg-setting-desc">默认开启；关闭后暂停所有书的只读派生视图与更新监听，保留每本书的设置。</div>
                        </div>
                        <button type="button" class="weg-switch${settings.databaseAutoGroupingEnabled ? ' is-on' : ''}" id="weg-set-database-auto-global" role="switch" aria-labelledby="weg-db-auto-global-label" aria-checked="${settings.databaseAutoGroupingEnabled}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>` : ''}
                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name" id="weg-native-theme-label">原生分组跟随酒馆主题</div>
                            <div class="weg-setting-desc">关闭后跟随本面板配色。</div>
                        </div>
                        <button type="button" class="weg-switch${settings.followNativeTheme ? ' is-on' : ''}" id="weg-set-native-theme" role="switch" aria-labelledby="weg-native-theme-label" aria-checked="${settings.followNativeTheme}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>

                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">电脑宽屏定位时关闭本窗口</div>
                            <div class="weg-setting-desc">手机与窄屏定位时自动让出原生编辑器</div>
                        </div>
                        <button type="button" class="weg-switch${settings.closeOnLocate !== false ? ' is-on' : ''}" id="weg-set-close-locate" role="switch" aria-checked="${settings.closeOnLocate !== false}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>
                    </section>

                    <section class="weg-settings-section" id="weg-settings-pane-chat" data-weg-settings-pane="chat" role="tabpanel" aria-labelledby="weg-settings-tab-chat"${_lastSettingsTab === 'chat' ? '' : ' hidden'}>
                    <h3 class="weg-settings-section-title" id="weg-settings-chat-title">聊天联动</h3>
                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">切换聊天存档时自动恢复本档路线 <span class="weg-test-feature">测试功能</span></div>
                            <div class="weg-setting-desc">按本档记录恢复 IF 线。</div>
                        </div>
                        <button type="button" class="weg-switch${settings.autoSwitchOnChatChange !== false ? ' is-on' : ''}" id="weg-set-auto-chat-switch" role="switch" aria-checked="${settings.autoSwitchOnChatChange !== false}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>

                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">按最近对话自动开关情境组（如 NSFW） <span class="weg-test-feature">测试功能</span></div>
                            <div class="weg-setting-desc">按最近 1～2 条消息判断。</div>
                        </div>
                        <button type="button" class="weg-switch${settings.enableSceneAutoToggle !== false ? ' is-on' : ''}" id="weg-set-scene-auto" role="switch" aria-checked="${settings.enableSceneAutoToggle !== false}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>
                    </section>

                    <section class="weg-settings-section" id="weg-settings-pane-reset" data-weg-settings-pane="reset" role="tabpanel" aria-labelledby="weg-settings-tab-reset"${_lastSettingsTab === 'reset' ? '' : ' hidden'}>
                    <h3 class="weg-settings-section-title" id="weg-settings-reset-title">重置与清理</h3>
                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">${_currentBook ? `重置「${esc(_currentBook)}」的分组与置顶` : '重置本书分组与置顶'}</div>
                            <div class="weg-setting-desc">仅清除此书分组和置顶，保留条目。</div>
                        </div>
                        <button type="button" class="weg-btn weg-btn-danger weg-setting-control" id="weg-set-clear-book" ${hasBookGroups ? '' : 'disabled'}>重置本书</button>
                    </div>
                    <div class="weg-setting-row weg-library-danger">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">解散所有世界书的条目分组</div>
                            <div class="weg-setting-desc">所有条目回到未分组，保留条目内容、顺序和收藏。完成后可逐本撤销。</div>
                        </div>
                        <button type="button" class="weg-btn weg-btn-danger weg-setting-control" id="weg-dissolve-all-books" ${hasLibraryGroups ? '' : 'disabled'}>解散全部</button>
                    </div>
                    </section>
                </div>
                <div class="weg-submodal-footer">
                    <button type="button" class="weg-btn weg-btn-primary" data-weg-sub-close="1">完成</button>
                </div>
            </div>
        `;
        wireSettingsSubmodal(host);
    }
}

function renderModeOptionHtml(modeValue, selectedMode, title, desc) {
    const active = modeValue === selectedMode;
    return `
        <label class="weg-mode-card${active ? ' is-active' : ''}">
            <input type="radio" name="weg_group_mode" value="${esc(modeValue)}" ${active ? 'checked' : ''} />
            <div class="weg-mode-card-body">
                <div class="weg-mode-card-title">${esc(title)}</div>
                <div class="weg-mode-card-desc">${esc(desc)}</div>
            </div>
        </label>
    `;
}

function wireCommonSubmodalClose(host) {
    host.querySelectorAll('[data-weg-sub-close]').forEach((btn) => {
        btn.addEventListener('click', () => closeSubmodal());
    });
}

function wireGroupFormSubmodal(host) {
    wireCommonSubmodalClose(host);
    const nameInput = host.querySelector('#weg-group-name-input');
    const clearBtn = host.querySelector('#weg-group-name-clear');
    const sceneExtra = host.querySelector('#weg-scene-extra');
    const sceneKwInput = host.querySelector('#weg-scene-kw-input');
    const sceneKwClear = host.querySelector('#weg-scene-kw-clear');
    const cooldownInput = host.querySelector('#weg-scene-cooldown-input');
    const saveBtn = host.querySelector('#weg-group-save-btn');
    const modeRadios = host.querySelectorAll('input[name="weg_group_mode"]');

    if (nameInput instanceof HTMLInputElement && !isNarrowViewport()) {
        requestAnimationFrame(() => {
            if (!nameInput.isConnected || !isDesktopAutoFocusAllowed()) return;
            nameInput.focus({ preventScroll: true });
            nameInput.select();
        });
    }

    clearBtn?.addEventListener('click', () => {
        if (nameInput instanceof HTMLInputElement) {
            nameInput.value = '';
            if (isDesktopAutoFocusAllowed()) nameInput.focus({ preventScroll: true });
        }
    });

    sceneKwClear?.addEventListener('click', () => {
        if (sceneKwInput instanceof HTMLInputElement) {
            sceneKwInput.value = '';
            if (isDesktopAutoFocusAllowed()) sceneKwInput.focus({ preventScroll: true });
        }
    });

    modeRadios.forEach((radio) => {
        radio.addEventListener('change', () => {
            if (!_submodal) return;
            _submodal.mode = radio.value;
            if (sceneExtra instanceof HTMLElement) {
                sceneExtra.hidden = radio.value !== GROUP_MODES.SCENE;
            }
            host.querySelectorAll('.weg-mode-card').forEach((card) => {
                const inp = card.querySelector('input[name="weg_group_mode"]');
                card.classList.toggle('is-active', Boolean(inp?.checked));
            });
        });
    });

    const submit = () => {
        if (!_submodal || !_currentBook) return;
        const rawName = nameInput instanceof HTMLInputElement ? nameInput.value.trim() : '';
        if (!rawName) {
            showToast('warning', '请填写分组名称');
            return;
        }

        const settings = getSettings();
        const bookCfg = getBookConfigMutable(settings, _currentBook);
        const duplicate = bookCfg.groups.find((g) => g.name === rawName && g.id !== _submodal.groupId);
        if (duplicate) {
            showToast('warning', `已存在同名分组「${rawName}」`);
            return;
        }

        pushUndoSnapshot(_currentBook, bookCfg);
        const chosenMode = (
            _submodal.mode === GROUP_MODES.IF_LINE ||
            _submodal.mode === GROUP_MODES.RADIO ||
            _submodal.mode === GROUP_MODES.SCENE
        )
            ? _submodal.mode
            : GROUP_MODES.NORMAL;

        const kwList = sceneKwInput instanceof HTMLInputElement
            ? normalizeKeywordList(sceneKwInput.value)
            : [];
        const rawCd = cooldownInput instanceof HTMLInputElement
            ? Number.parseInt(cooldownInput.value, 10)
            : 2;
        const cooldownTurns = Number.isInteger(rawCd) ? Math.max(1, Math.min(10, rawCd)) : 2;

        if (_submodal.groupId) {
            const target = bookCfg.groups.find((g) => g.id === _submodal.groupId);
            if (target) {
                target.name = rawName;
                target.mode = chosenMode;
                target.sceneKeywords = kwList;
                target.cooldownTurns = cooldownTurns;
            }
        } else {
            bookCfg.groups.push({
                id: createGroupId('grp'),
                name: rawName,
                mode: chosenMode,
                collapsed: false,
                sceneKeywords: kwList,
                cooldownTurns,
            });
        }

        saveBookConfigWithCleanEmpty(settings, _currentBook, bookCfg);
        closeSubmodal();
        renderModalContents();
    };

    saveBtn?.addEventListener('click', submit);
    let nameComposing = false;
    nameInput?.addEventListener('compositionstart', () => {
        nameComposing = true;
    });
    nameInput?.addEventListener('compositionend', () => {
        nameComposing = false;
    });
    nameInput?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.isComposing && !nameComposing && !_isComposing && ev.keyCode !== 229) {
            ev.preventDefault();
            submit();
        }
    });
}

function wireBatchMoveSubmodal(host) {
    wireCommonSubmodalClose(host);
    const uids = _submodal?.uids || [];
    let moveInFlight = false;
    const quickInput = host.querySelector('#weg-quick-new-group-input');
    const quickClear = host.querySelector('#weg-quick-new-clear');
    const quickMoveBtn = host.querySelector('#weg-quick-new-move-btn');

    const resolveMoveSelection = async () => {
        if (!_currentBook || uids.length === 0 || moveInFlight) return null;
        const worldName = _currentBook;
        const submodal = _submodal;
        const bookLoadGeneration = _bookLoadGeneration;
        const chatGeneration = _chatGeneration;
        moveInFlight = true;
        try {
            const isCurrent = () => _isOpen && _currentBook === worldName && _submodal === submodal
                && bookLoadGeneration === _bookLoadGeneration && chatGeneration === _chatGeneration;
            const prepared = await loadDatabaseAutoGroupBeforeFreshRead({
                worldName,
                getSettings,
                normalizeBookConfig,
                isCurrent,
                peekModule: peekDatabaseAutoGroupModule,
                loadModule: loadDatabaseAutoGroupModule,
                // WHY: Recheck selected UIDs only after any first-time classifier load has completed.
                readFresh: () => loadWorldbookSummariesUncached(worldName),
            });
            if (!isCurrent() || prepared.status === 'stale') return null;
            if (prepared.status === 'error' || !prepared.fresh?.ok) {
                showToast('error', '无法重新读取所选条目，未移动分组。');
                return null;
            }
            if (prepared.status === 'unavailable') {
                showToast('error', '数据库条目保护尚未准备好，未移动分组。');
                return null;
            }
            const fresh = prepared.fresh;
            const settings = getSettings();
            const bookConfig = getBookConfigMutable(settings, worldName);
            const databaseEnabled = isDatabaseAutoGroupingEnabled(settings, worldName, bookConfig);
            const dbModule = databaseEnabled ? prepared.module || peekDatabaseAutoGroupModule() : null;
            if (databaseEnabled && !dbModule) {
                showToast('error', '数据库条目保护尚未准备好，未移动分组。');
                return null;
            }
            const eligible = filterDatabaseMovableForCurrentRuntime(uids, fresh.summaries, bookConfig.assignments, databaseEnabled);
            return { worldName, submodal, settings, bookConfig, eligible, skipped: uids.length - eligible.length };
        } catch {
            if (_isOpen && _currentBook === worldName && _submodal === submodal) {
                showToast('error', '无法重新读取所选条目，未移动分组。');
            }
            return null;
        } finally {
            moveInFlight = false;
        }
    };

    const commitMove = (resolved, targetGroupId, targetLabel, newGroupName = '') => {
        const { worldName, bookConfig: bookCfg, settings, eligible, skipped } = resolved;
        const changed = eligible.filter((uid) => (bookCfg.assignments[uid] || SPECIAL_GROUP_UNGROUPED) !== targetGroupId);
        if (!changed.length) {
            closeSubmodal();
            showToast('info', skipped
                ? `所选条目已变化、只读或已在「${targetLabel}」，未移动。`
                : `所选条目已在「${targetLabel}」`);
            return;
        }
        pushUndoSnapshot(worldName, bookCfg);

        if (newGroupName) {
            bookCfg.groups.push({
                id: targetGroupId,
                name: newGroupName,
                mode: GROUP_MODES.NORMAL,
                collapsed: false,
                sceneKeywords: [],
                cooldownTurns: 2,
            });
        }

        for (const uid of changed) {
            if (targetGroupId === SPECIAL_GROUP_UNGROUPED) {
                delete bookCfg.assignments[uid];
            } else {
                bookCfg.assignments[uid] = targetGroupId;
            }
        }

        saveBookConfigWithCleanEmpty(settings, worldName, bookCfg);
        for (const uid of uids) _selectedUids.delete(uid);
        closeSubmodal();
        renderModalContents();
        showToast('success', `已将 ${changed.length} 个条目移入「${targetLabel}」${skipped ? `，跳过 ${skipped} 个已变化或只读条目` : ''}`);
    };

    const applyMoveToGroupId = async (targetGroupId, targetLabel) => {
        const resolved = await resolveMoveSelection();
        if (!resolved || _submodal !== resolved.submodal || _currentBook !== resolved.worldName) return;
        commitMove(resolved, targetGroupId, targetLabel);
    };

    host.querySelectorAll('[data-weg-move-target]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const gid = btn.getAttribute('data-weg-move-target') || SPECIAL_GROUP_UNGROUPED;
            const settings = getSettings();
            const bookCfg = getBookConfigMutable(settings, _currentBook);
            const label = gid === SPECIAL_GROUP_UNGROUPED
                ? '未分组'
                : (bookCfg.groups.find((g) => g.id === gid)?.name || '目标分组');
            void applyMoveToGroupId(gid, label);
        });
    });

    quickClear?.addEventListener('click', () => {
        if (quickInput instanceof HTMLInputElement) {
            quickInput.value = '';
            if (isDesktopAutoFocusAllowed()) quickInput.focus({ preventScroll: true });
        }
    });

    const createAndMove = async () => {
        const name = quickInput instanceof HTMLInputElement ? quickInput.value.trim() : '';
        if (!name) {
            showToast('warning', '请先输入新分组名称');
            return;
        }
        const resolved = await resolveMoveSelection();
        if (!resolved || _submodal !== resolved.submodal || _currentBook !== resolved.worldName) return;
        const existing = resolved.bookConfig.groups.find((g) => g.name === name);
        if (existing) {
            commitMove(resolved, existing.id, existing.name);
            return;
        }
        commitMove(resolved, createGroupId('grp'), name, name);
    };

    quickMoveBtn?.addEventListener('click', createAndMove);
    let quickComposing = false;
    quickInput?.addEventListener('compositionstart', () => {
        quickComposing = true;
    });
    quickInput?.addEventListener('compositionend', () => {
        quickComposing = false;
    });
    quickInput?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.isComposing && !quickComposing && !_isComposing && ev.keyCode !== 229) {
            ev.preventDefault();
            createAndMove();
        }
    });
}

function wireAutoDetectSubmodal(host) {
    wireCommonSubmodalClose(host);
    const state = _submodal;
    const bulk = state.bulk;
    const strategySelect = host.querySelector('#weg-detect-strategy');
    const onlyUngroupedCheck = host.querySelector('#weg-detect-only-ungrouped');
    const applyBtn = host.querySelector('#weg-detect-apply-btn');
    const previewSelect = host.querySelector('#weg-detect-preview-book');
    const proposals = bulk ? (bulk.plans.get(bulk.activeBook) || []) : state.proposals;

    const recomputeProposals = () => {
        if (bulk) invalidateBulkPreview(bulk, strategySelect.value, onlyUngroupedCheck.checked);
        else {
            state.strategy = strategySelect.value;
            state.onlyUngrouped = onlyUngroupedCheck.checked;
            refreshAutoGroupPreview(state);
        }
        renderSubmodalHost();
    };

    strategySelect?.addEventListener('change', recomputeProposals);
    onlyUngroupedCheck?.addEventListener('change', recomputeProposals);
    host.querySelector('#weg-detect-scan-all')?.addEventListener('click', () => { void runAutoGroupScan(state, host); });
    host.querySelector('#weg-detect-continue')?.addEventListener('click', () => { void runAutoGroupScan(state, host, { continuing: true }); });
    host.querySelector('#weg-detect-stop')?.addEventListener('click', () => { bulk.controller.abort(); });
    host.querySelector('#weg-detect-batch-size')?.addEventListener('change', (event) => {
        const size = Number(event.target.value);
        if (![5, 10, 20, 50].includes(size)) return;
        getSettings().autoGroupBatchSize = size;
        notifySettingsChanged();
    });
    host.querySelector('#weg-detect-auto-continue')?.addEventListener('change', (event) => {
        getSettings().autoGroupAutoContinue = event.target.checked;
        notifySettingsChanged();
    });
    host.querySelector('#weg-detect-back')?.addEventListener('click', () => {
        bulk.controller.abort();
        delete state.bulk;
        renderSubmodalHost();
    });
    host.querySelector('#weg-detect-manage-schemes')?.addEventListener('click', () => {
        const strategy = (bulk || state).strategy;
        openAutoGroupSchemeDraft(state, strategy.startsWith('custom:') ? strategy.slice(7) : '');
    });
    previewSelect?.addEventListener('change', () => {
        bulk.activeBook = previewSelect.value;
        renderSubmodalHost();
    });

    host.querySelectorAll('[data-weg-detect-idx]').forEach((cb) => {
        cb.addEventListener('change', () => {
            const idx = Number(cb.getAttribute('data-weg-detect-idx'));
            if (proposals[idx]) proposals[idx].checked = cb.checked;
            if (previewSelect?.selectedOptions[0]) {
                previewSelect.selectedOptions[0].textContent = `${bulk.activeBook}（${proposals.filter((p) => p.checked).length}/${proposals.length} 组）`;
            }
            const checkedCount = selectedProposalCount(state);
            if (applyBtn instanceof HTMLButtonElement) {
                applyBtn.disabled = checkedCount === 0;
                applyBtn.textContent = `应用所选分组 (${checkedCount})`;
            }
        });
    });

    host.querySelectorAll('[data-weg-detect-mode]').forEach((sel) => {
        sel.addEventListener('change', () => {
            const idx = Number(sel.getAttribute('data-weg-detect-mode'));
            if (proposals[idx]) proposals[idx].mode = sel.value;
        });
    });

    applyBtn?.addEventListener('click', () => {
        if (_submodal !== state || !_currentBook) return;
        if (bulk) {
            void applyBulkAutoGroups(state);
            return;
        }
        const settings = getSettings();
        const bookCfg = getBookConfigMutable(settings, _currentBook);
        const chosen = selectedAutoGroups(proposals, bookCfg.assignments, state.onlyUngrouped);
        if (!chosen.length) {
            refreshAutoGroupPreview(state);
            renderSubmodalHost();
            showToast('info', '所选条目已有分组。');
            return;
        }
        pushUndoSnapshot(_currentBook, bookCfg);

        const nextCfg = applyAutoGroupProposals(bookCfg, chosen);
        saveBookConfigWithCleanEmpty(settings, _currentBook, nextCfg);
        closeSubmodal();
        renderModalContents();
            showToast('success', `已生成 ${chosen.length} 个条目分组，可在底部撤销。`);
    });
}

function wireSettingsSubmodal(host) {
    wireCommonSubmodalClose(host);
    const settings = getSettings();
    const tabs = [...host.querySelectorAll('[data-weg-settings-tab]')];
    const selectTab = (tab) => {
        _lastSettingsTab = tab.dataset.wegSettingsTab;
        for (const button of tabs) {
            const active = button === tab;
            button.classList.toggle('is-active', active);
            button.setAttribute('aria-selected', String(active));
            button.tabIndex = active ? 0 : -1;
        }
        host.querySelectorAll('[data-weg-settings-pane]').forEach((pane) => {
            pane.hidden = pane.dataset.wegSettingsPane !== _lastSettingsTab;
        });
        host.querySelector('.weg-submodal-body').scrollTop = 0;
    };
    tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => selectTab(tab));
        tab.addEventListener('keydown', (event) => {
            let next;
            if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
            else if (event.key === 'ArrowLeft') next = tabs[(index + tabs.length - 1) % tabs.length];
            else if (event.key === 'Home') next = tabs[0];
            else if (event.key === 'End') next = tabs.at(-1);
            if (!next) return;
            event.preventDefault();
            selectTab(next);
            if (isDesktopAutoFocusAllowed()) next.focus({ preventScroll: true });
        });
    });

    const autoChatSwitch = host.querySelector('#weg-set-auto-chat-switch');
    const sceneAutoSwitch = host.querySelector('#weg-set-scene-auto');
    const paletteSel = host.querySelector('#weg-set-palette');
    const modeSel = host.querySelector('#weg-set-colormode');
    const nativeBtnSwitch = host.querySelector('#weg-set-native-btn');
    const nativeThemeSwitch = host.querySelector('#weg-set-native-theme');
    const databaseAutoGlobalSwitch = host.querySelector('#weg-set-database-auto-global');
    const closeLocateSwitch = host.querySelector('#weg-set-close-locate');
    const clearBookBtn = host.querySelector('#weg-set-clear-book');
    const dissolveAllBtn = host.querySelector('#weg-dissolve-all-books');

    paletteSel?.addEventListener('change', () => {
        if (paletteSel instanceof HTMLSelectElement) {
            settings.followMainPalette = paletteSel.value === 'follow';
            if (!settings.followMainPalette) settings.palette = paletteSel.value;
            notifySettingsChanged();
            renderModalContents();
        }
    });

    modeSel?.addEventListener('change', () => {
        if (modeSel instanceof HTMLSelectElement) {
            settings.followMainColorMode = modeSel.value === 'follow';
            if (!settings.followMainColorMode) settings.colorMode = modeSel.value;
            notifySettingsChanged();
            renderModalContents();
        }
    });

    const bindSwitch = (el, key, onAfter) => {
        el?.addEventListener('click', () => {
            settings[key] = !settings[key];
            notifySettingsChanged();
            onAfter?.();
            renderSubmodalHost();
            renderBodyAndFooterOnly();
        });
    };

    bindSwitch(autoChatSwitch, 'autoSwitchOnChatChange');
    bindSwitch(sceneAutoSwitch, 'enableSceneAutoToggle');
    nativeBtnSwitch?.addEventListener('click', () => setNativeEntryButtonVisible(!getNativeGroupingPreferences().showButton));
    databaseAutoGlobalSwitch?.addEventListener('click', () => {
        settings.databaseAutoGroupingEnabled = settings.databaseAutoGroupingEnabled === false;
        notifySettingsChanged();
        if (_currentBook) void refreshDatabaseAutoGroupingForPreference(_currentBook);
        renderSubmodalHost();
        renderBodyAndFooterOnly();
    });
    bindSwitch(nativeThemeSwitch, 'followNativeTheme');
    bindSwitch(closeLocateSwitch, 'closeOnLocate');

    clearBookBtn?.addEventListener('click', () => {
        if (!_currentBook || !settings.books?.[_currentBook]) return;
        pushUndoSnapshot(_currentBook, settings.books[_currentBook]);
        const current = settings.books[_currentBook];
        const resetConfig = mergeDatabaseAutoGroupingUndoConfig({
            togglePresets: current.togglePresets,
            toggleBackup: current.toggleBackup,
        }, current);
        saveBookConfigWithCleanEmpty(settings, _currentBook, resetConfig);
        closeSubmodal();
        renderModalContents();
        showToast('info', `已重置「${_currentBook}」的分组和置顶，点底部撤销可恢复。`);
    });
    dissolveAllBtn?.addEventListener('click', async () => {
        const latest = getSettings();
        const allGroupedBooks = Object.entries(latest.books).filter(([, config]) => config.groups.length > 0);
        if (!allGroupedBooks.length) return;
        const groupCount = allGroupedBooks.reduce((sum, [, config]) => sum + config.groups.length, 0);
        if (!(await openConfirmDialog({
            title: '解散条目分组',
            message: `解散 ${allGroupedBooks.length} 本世界书的 ${groupCount} 个条目分组？条目会回到未分组，可以逐本撤销。`,
            confirmText: '确认解散',
            danger: true,
        }))) return;
        for (const [book, config] of allGroupedBooks) {
            pushUndoSnapshot(book, config);
            const dissolved = {
                ...config,
                groups: [],
                assignments: {},
                pausedGroupStates: {},
                pinnedGroupIds: config.pinnedGroupIds.filter((id) => id === SPECIAL_GROUP_UNGROUPED),
                ungroupedCollapsed: false,
            };
            if (isBookConfigEmpty(dissolved)) delete latest.books[book];
            else latest.books[book] = dissolved;
        }
        notifySettingsChanged();
        closeSubmodal();
        renderModalContents();
        showToast('info', `已解散 ${allGroupedBooks.length} 本世界书的 ${groupCount} 个条目分组。`);
    });
}
