import { onWorldInfoDrawerActiveChange } from '../core/drawer-lifecycle.js';
/**
 * Worldbook Entry Groups — Entry module for SillyTavern & TauriTavern.
 *
 * Lifecycle guarantees:
 * - Zero polling, zero background worldbook scanning, zero multi-floor chat history scanning.
 * - Enhances the native World Info pagination and visible entry rows.
 * - O(1) metadata-based per-chat route restoration on `CHAT_CHANGED` + pre-WorldInfo scene auto-toggle
 *   on `GENERATION_AFTER_COMMANDS`.
 */

import {
    migrateSettingsOnWorldRename,
    MODULE_NAME,
    removeDeletedWorldsFromSettings,
} from './core.js';
import {
    applyWorldbookTogglePlan,
    captureExternalWorldbookSwitchForActiveChat,
    clearRuntimeBookSnapshots,
    ensureWorldInfoModule,
    getCurrentCharacterPrimaryWorldName,
    getCurrentEditorWorldName,
    getHostContext,
    getNativeGroupingPreferences,
    getNativeGroupingState,
    loadWorldbookSummariesUncached,
    loadWorldbookEntryForEditUncached,
    getSettings,
    isWithinSelfWriteWindow,
    saveSettings,
    switchNamedGroupInActiveChat,
    syncSceneGroupsBeforeGeneration,
    syncWorldbookForActiveChat,
} from './host.js';
import {
    bindPanelCallbacks,
    getCurrentModalWorldName,
    handleExternalEntriesUpdated,
    handleEntryGroupsChatChanged,
    handleExternalWorldbookDeleted,
    handleExternalWorldbookRenamed,
    isEntryGroupsModalOpen,
    openEntryGroupsModal,
    refreshOpenModalBook,
    syncAllNativeEntryPoints,
    syncEntryGroupsTheme,
    teardownPanels,
} from './panel.js';
import { hasEnabledLegacyGrouping, isLegacyGroupingMounted } from './legacy.js';
import { isEntryGroupingEnabled } from './feature-gate.js';
import { isDiagnosticCaptureEnabled } from '../core/diag-proxy.js';
let bookTraceApi;
function withBookTrace(name, ...args) {
    if (!isDiagnosticCaptureEnabled()) return;
    bookTraceApi ??= import('../diag-trace.js').catch(() => { bookTraceApi = null; return null; });
    void bookTraceApi.then(api => { if (isDiagnosticCaptureEnabled()) api?.[name](...args); });
}
const beginBookSwitchTiming = () => withBookTrace('beginBookSwitchTiming');
const markBookSwitchEntryMount = count => withBookTrace('markBookSwitchEntryMount', count);
function clearDiagTraces() { void bookTraceApi?.then(api => api?.clearDiagTraces()); }
import { createNativeRowSync } from './native-row-sync.js';
import { insertWboStylesheet } from '../style-loader.js';

let _rowSync = null;
let _initialized = false;
let _lifecycleEpoch = 0;
let _mountJob = null;
let _editorChangeCleanup = null;
let _stylesheet = null;
let _nativeStylesheet = null;
const _registeredSlashParsers = new WeakSet();
let _nativeMountObserver = null;
let _nativeMountTarget = null;
let _greetingSyncTimer = null;
let _chatSwitchSyncTimer = null;
let _externalFollowTimer = null;
let _wboEntriesTimer = null;
let _suppressExternalFollowUntil = 0;
/** @type {Array<{ event: string, handler: Function }>} */
const _boundHostEvents = [];
let _onWboRenamed = null;
let _onWboDeleted = null;
let _onWboEntriesUpdated = null;
let _onWegOpenPanel = null;
let _onMainPanelGroupsSettingChanged = null;

import { showUndoToast } from '../interaction-primitives.js';
import { showToast } from '../host.js';
import { isDatabaseAutoGroupingEnabled } from './database-auto-group-settings.js';
import { loadDatabaseAutoGroupModule } from './database-auto-group-runtime.js';
export { readDatabaseAutoGroupingDiagnostic } from './database-auto-group-runtime.js';

function setEntryGroupsActive(active) {
    const value = Boolean(active);
    if (typeof document !== 'undefined' && document.documentElement) {
        if (value) document.documentElement.setAttribute('data-wbo-entry-groups', 'active');
        else document.documentElement.removeAttribute('data-wbo-entry-groups');
    }
}

export function isEntryGroupingAvailable() {
    return isEntryGroupingEnabled(getHostContext()?.extensionSettings?.worldbook_organizer)
        && (_initialized || isLegacyGroupingMounted());
}

function trackHostEvent(eventSource, eventName, handler) {
    if (!eventSource || !eventName || typeof eventSource.on !== 'function') return;
    eventSource.on(eventName, handler);
    _boundHostEvents.push({ event: eventName, handler });
}

function scheduleOpenModalSync(delayMs = 480) {
    if (!isEntryGroupsModalOpen()) return;

    clearTimeout(_greetingSyncTimer);
    _greetingSyncTimer = setTimeout(() => {
        _greetingSyncTimer = null;
        if (!_initialized || !isEntryGroupsModalOpen()) return;
        if (isWithinSelfWriteWindow()) return;

        const openBook = getCurrentModalWorldName();
        const activeCharBook = getCurrentCharacterPrimaryWorldName();
        if (openBook && (!activeCharBook || openBook === activeCharBook)) {
            void refreshOpenModalBook({ silent: true, reason: 'external-sync' });
        }
    }, delayMs);
}

function scheduleChatSaveRouteSync(reason, delayMs) {
    clearTimeout(_chatSwitchSyncTimer);
    _chatSwitchSyncTimer = setTimeout(async () => {
        _chatSwitchSyncTimer = null;
        if (!_initialized) return;
        const epoch = _lifecycleEpoch;
        const settings = getSettings();
        if (settings.autoSwitchOnChatChange === false) {
            syncAllNativeEntryPoints();
            if (isEntryGroupsModalOpen()) {
                void refreshOpenModalBook({ silent: true, reason });
            }
            return;
        }

        await syncWorldbookForActiveChat({
            reason,
            silentToast: reason === 'floor0-swipe',
            isCurrent: () => _initialized && epoch === _lifecycleEpoch,
        });

        if (!_initialized || epoch !== _lifecycleEpoch) return;
        syncAllNativeEntryPoints();
        if (isEntryGroupsModalOpen()) {
            void refreshOpenModalBook({ silent: true, reason });
        }
    }, delayMs);
}

function disconnectNativeRows() {
    _rowSync?.dispose();
    _rowSync = null;
    _nativeMountObserver?.disconnect();
    _nativeMountObserver = null;
    _nativeMountTarget = null;
}
function stopNativeEditorObserver() {
    disconnectNativeRows();
    _drawerVisibilityDispose?.();
    _drawerVisibilityDispose = null;
}

function syncNativeEditorIntegration() {
    if (!_initialized) return;
    syncAllNativeEntryPoints();
    if (!getNativeGroupingPreferences().active) {
        _mountJob?.();
        _mountJob = null;
        stopNativeEditorObserver();
        return;
    }
    startNativeEditorObserver(scheduleNativeEntrySync);
}

const NATIVE_ENTRY_SYNC_DEBOUNCE_MS = 40;
let _drawerClosedDirty = false;
let _drawerVisibilityDispose = null;

function isWorldInfoDrawerClosed() {
    const drawer = typeof document !== 'undefined' ? document.getElementById('WorldInfo') : null;
    return Boolean(drawer && (drawer.classList.contains('closedDrawer') || drawer.hidden));
}

function scheduleNativeEntrySync() {
    if (!_initialized) return;
    _mountJob?.();
    if (isWorldInfoDrawerClosed()) {
        _drawerClosedDirty = true;
        return;
    }
    const id = setTimeout(() => {
        _mountJob = null;
        if (!_initialized) return;
        if (isWorldInfoDrawerClosed()) {
            _drawerClosedDirty = true;
            return;
        }
        if (!_rowSync || _rowSync.ready()) {
            syncNativeEditorIntegration();
            _nativeMountObserver?.takeRecords?.();
        }
    }, NATIVE_ENTRY_SYNC_DEBOUNCE_MS);
    _mountJob = () => clearTimeout(id);
}

function startNativeEditorObserver(scheduleSync) {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    const drawer = document.getElementById('WorldInfo');
    if (!_drawerVisibilityDispose && drawer) {
        // Set a sentinel before the immediate callback, so re-entry cannot subscribe twice.
        _drawerVisibilityDispose = () => {};
        _drawerVisibilityDispose = onWorldInfoDrawerActiveChange(active => {
            if (!active) {
                _mountJob?.(); _mountJob = null;
                _drawerClosedDirty = true;
                disconnectNativeRows();
            } else if (_initialized && getNativeGroupingPreferences().active) {
                _drawerClosedDirty = false;
                startNativeEditorObserver(scheduleSync);
                scheduleSync();
            }
        });
    }
    if (isWorldInfoDrawerClosed()) return;
    const popup = document.getElementById('world_popup');
    const target = drawer?.contains(popup) ? drawer : popup || drawer;
    if (_nativeMountTarget === target) return;
    disconnectNativeRows();
    _nativeMountTarget = target;
    if (!target) return;

    _rowSync = createNativeRowSync({
        currentBook: getCurrentEditorWorldName,
        active: () => _initialized && getNativeGroupingPreferences().active && !isWorldInfoDrawerClosed(),
        sync: () => {
            if (isWorldInfoDrawerClosed()) {
                _drawerClosedDirty = true;
                return;
            }
            syncNativeEditorIntegration();
        },
        defer: scheduleSync,
        cancelDeferred: () => { _mountJob?.(); _mountJob = null; },
        mounted: markBookSwitchEntryMount,
        takeRecords: () => _nativeMountObserver?.takeRecords?.(),
    });
    _nativeMountObserver = new MutationObserver(_rowSync.observe);
    _nativeMountObserver.observe(target, { childList: true, subtree: true });

}

/**
 * Register `/weg [分组名 | 世界书名称]` slash command:
 * - `/weg` -> opens panel
 * - `/weg 分组名` -> switches a matching group in the active chat.
 * - `/weg 世界书名` -> opens that worldbook in panel
 */
function registerSlashCommand(ctx) {
    try {
        const { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } = ctx || {};
        if (!SlashCommandParser || !SlashCommand || _registeredSlashParsers.has(SlashCommandParser)) return;

        SlashCommandParser.addCommandObject(
            SlashCommand.fromProps({
                name: 'weg',
                callback: async (_namedArgs, unnamedArgs) => {
                    if (!_initialized || !isEntryGroupingAvailable()) return '';
                    const epoch = _lifecycleEpoch;
                    const arg = String(unnamedArgs ?? '').trim();
                    if (!arg) {
                        await openEntryGroupsModal();
                        return 'opened';
                    }
                    const switched = await switchNamedGroupInActiveChat(arg, { isCurrent: () => _initialized && epoch === _lifecycleEpoch });
                    if (!_initialized || epoch !== _lifecycleEpoch) return '';
                    if (switched.matched) {
                        syncAllNativeEntryPoints();
                        if (isEntryGroupsModalOpen()) {
                            void refreshOpenModalBook({ silent: true, reason: 'slash-switch' });
                        }
                        return switched.groupName || arg;
                    }
                    await openEntryGroupsModal({ worldName: arg });
                    return arg;
                },
                unnamedArgumentList: SlashCommandArgument && ARGUMENT_TYPE ? [
                    SlashCommandArgument.fromProps({
                        description: '可选：分组名称或世界书名称',
                        typeList: [ARGUMENT_TYPE.STRING],
                        isRequired: false,
                    }),
                ] : [],
                helpString: '打开世界书条目分组面板，或直接切换本档分组路线：/weg [分组名|世界书名称]',
            }),
        );
        _registeredSlashParsers.add(SlashCommandParser);
    } catch {
        // Non-fatal
    }
}

export async function startEntryGrouping(styleVersion, { onRevealNativeEditor } = {}) {
    const ctx = getHostContext();
    if (!isEntryGroupingEnabled(ctx?.extensionSettings?.worldbook_organizer)) {
        setEntryGroupsActive(false);
        return;
    }
    if (_initialized) return;
    if (!ctx || typeof document === 'undefined') {
        setEntryGroupsActive(false);
        return;
    }
    const epoch = ++_lifecycleEpoch;
    if (await hasEnabledLegacyGrouping(ctx) || epoch !== _lifecycleEpoch
        || !isEntryGroupingEnabled(getHostContext()?.extensionSettings?.worldbook_organizer)) return;
    await ensureWorldInfoModule();
    if (epoch !== _lifecycleEpoch
        || !isEntryGroupingEnabled(getHostContext()?.extensionSettings?.worldbook_organizer)
        || isLegacyGroupingMounted(ctx)) return;
    _initialized = true;
    setEntryGroupsActive(true);
    getSettings();

    if (document.head) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = new URL(`./style.css?v=${encodeURIComponent(styleVersion)}`, import.meta.url).href;
        insertWboStylesheet(document.head, link, 'entry-groups', 0);
        _stylesheet = link;

        const nativeLink = document.createElement('link');
        nativeLink.rel = 'stylesheet';
        nativeLink.href = new URL(`./native-view.css?v=${encodeURIComponent(styleVersion)}`, import.meta.url).href;
        insertWboStylesheet(document.head, nativeLink, 'entry-groups', 1);
        _nativeStylesheet = nativeLink;
    }

    bindPanelCallbacks({
        onRevealNativeEditor,
        onBookSummaries: (book, rows) => previewUpdates.get(book)?.(rows),
        onNativeDisplayChanged: syncNativeEditorIntegration,
        onSettingsChanged: () => {
            saveSettings();
            for (const update of previewUpdates.values()) update();
            syncNativeEditorIntegration();
        },
    });

    await syncAllNativeEntryPoints();
    if (!_initialized || epoch !== _lifecycleEpoch) return;
    if (!isEntryGroupingEnabled(getHostContext()?.extensionSettings?.worldbook_organizer)) {
        stopEntryGrouping();
        return;
    }

    if (typeof window !== 'undefined') {
        window.addEventListener('wbo:panel-theme-changed', syncEntryGroupsTheme);
        if (!_onWboRenamed) {
            _onWboRenamed = (ev) => {
                const oldName = String(ev?.detail?.oldName ?? '').trim();
                const newName = String(ev?.detail?.newName ?? '').trim();
                if (!oldName || !newName) return;
                clearRuntimeBookSnapshots(oldName);
                const settings = getSettings();
                if (migrateSettingsOnWorldRename(settings, oldName, newName)) {
                    saveSettings();
                }
                const liveCtx = getHostContext();
                if (liveCtx?.chatMetadata?.[MODULE_NAME]?.worldName === oldName) {
                    liveCtx.chatMetadata[MODULE_NAME].worldName = newName;
                    if (typeof liveCtx.saveMetadataDebounced === 'function') {
                        try { liveCtx.saveMetadataDebounced(); } catch { /* ignore */ }
                    } else if (typeof liveCtx.saveMetadata === 'function') {
                        try { void liveCtx.saveMetadata(); } catch { /* ignore */ }
                    }
                }
                handleExternalWorldbookRenamed(oldName, newName);
                syncAllNativeEntryPoints();
            };
            window.addEventListener('wbo:worldbook-renamed', _onWboRenamed);
        }

        if (!_onWboDeleted) {
            _onWboDeleted = (ev) => {
                const names = Array.isArray(ev?.detail?.names) ? ev.detail.names : [];
                if (names.length === 0) return;
                const delSet = new Set(names.map((n) => String(n ?? '').trim()).filter(Boolean));
                for (const n of delSet) clearRuntimeBookSnapshots(n);
                const settings = getSettings();
                if (removeDeletedWorldsFromSettings(settings, names)) {
                    saveSettings();
                }
                const liveCtx = getHostContext();
                const boundMetaWorld = String(liveCtx?.chatMetadata?.[MODULE_NAME]?.worldName ?? '').trim();
                if (boundMetaWorld && delSet.has(boundMetaWorld)) {
                    delete liveCtx.chatMetadata[MODULE_NAME];
                    if (typeof liveCtx.saveMetadataDebounced === 'function') {
                        try { liveCtx.saveMetadataDebounced(); } catch { /* ignore */ }
                    } else if (typeof liveCtx.saveMetadata === 'function') {
                        try { void liveCtx.saveMetadata(); } catch { /* ignore */ }
                    }
                }
                handleExternalWorldbookDeleted(names);
                syncAllNativeEntryPoints();
            };
            window.addEventListener('wbo:worldbook-deleted', _onWboDeleted);
        }

        if (!_onWegOpenPanel) {
            _onWegOpenPanel = (ev) => {
                const worldName = String(ev?.detail?.worldName ?? '').trim();
                void openEntryGroupsModal(worldName ? { worldName } : {});
            };
            window.addEventListener('weg:open-panel', _onWegOpenPanel);
        }

        if (!_onMainPanelGroupsSettingChanged) {
            _onMainPanelGroupsSettingChanged = () => {
                for (const update of previewUpdates.values()) update();
            };
            window.addEventListener('wbo:main-panel-groups-setting-changed', _onMainPanelGroupsSettingChanged);
        }

        if (!_onWboEntriesUpdated) {
            _onWboEntriesUpdated = (ev) => {
                const worldName = String(ev?.detail?.worldName ?? '').trim();
                if (!worldName) return;
                clearRuntimeBookSnapshots(worldName);
                if (!isEntryGroupsModalOpen()) return;
                if (getCurrentModalWorldName() !== worldName) return;
                clearTimeout(_wboEntriesTimer);
                _wboEntriesTimer = setTimeout(() => {
                    _wboEntriesTimer = null;
                    if (!_initialized || !isEntryGroupsModalOpen()) return;
                    if (getCurrentModalWorldName() !== worldName) return;
                    void handleExternalEntriesUpdated(worldName);
                }, 120);
            };
            window.addEventListener('wbo:entries-updated', _onWboEntriesUpdated);
        }
    }

    const eventSource = ctx.eventSource;
    const et = ctx.eventTypes || ctx.event_types || {};

    syncNativeEditorIntegration();

    const onEditorChange = (event) => {
        if (event.target?.id === 'world_editor_select') {
            _rowSync?.change();
            beginBookSwitchTiming();
            scheduleNativeEntrySync();
        }
    };
    const jqDocument = typeof globalThis.jQuery === 'function' ? globalThis.jQuery(document) : null;
    if (jqDocument?.on && jqDocument?.off) {
        // Delegation also receives synthetic change events when the editor select is replaced.
        jqDocument.on('change.wegNativeEntry', '#world_editor_select', onEditorChange);
        _editorChangeCleanup = () => jqDocument.off('change.wegNativeEntry', onEditorChange);
    } else {
        document.addEventListener('change', onEditorChange);
        _editorChangeCleanup = () => document.removeEventListener('change', onEditorChange);
    }

    trackHostEvent(eventSource, et.APP_READY, scheduleNativeEntrySync);
    trackHostEvent(eventSource, et.EXTENSION_SETTINGS_LOADED, scheduleNativeEntrySync);
    trackHostEvent(eventSource, et.WORLDINFO_SETTINGS_UPDATED, () => {
        if (isEntryGroupsModalOpen() && !isWithinSelfWriteWindow()) {
            scheduleOpenModalSync(380);
        }
    });
    trackHostEvent(eventSource, et.WORLDINFO_ENTRIES_LOADED, scheduleNativeEntrySync);
    trackHostEvent(eventSource, et.WORLDINFO_UPDATED, (worldName) => {
        const cleanUpdated = worldName ? String(worldName).trim() : '';
        if (cleanUpdated) clearRuntimeBookSnapshots(cleanUpdated);
        if (isWithinSelfWriteWindow()) return;

        // Follow external script worldbook switches (unless right in the middle of a chat switch!)
        if (Date.now() > _suppressExternalFollowUntil) {
            clearTimeout(_externalFollowTimer);
            _externalFollowTimer = setTimeout(async () => {
                _externalFollowTimer = null;
                if (!_initialized || isWithinSelfWriteWindow() || Date.now() <= _suppressExternalFollowUntil) return;
                await captureExternalWorldbookSwitchForActiveChat(cleanUpdated);
                syncAllNativeEntryPoints();
            }, 460);
        }

        if (!isEntryGroupsModalOpen()) return;
        const openBook = getCurrentModalWorldName();
        if (!cleanUpdated || cleanUpdated === openBook) {
            scheduleOpenModalSync(320);
        }
    });

    trackHostEvent(eventSource, et.MESSAGE_SWIPED, (msgId) => {
        if (Number(msgId) === 0 || msgId === undefined) {
            scheduleChatSaveRouteSync('floor0-swipe', 520);
        }
    });
    trackHostEvent(eventSource, et.CHARACTER_MESSAGE_RENDERED, (msgId) => {
        if (Number(msgId) === 0) {
            scheduleOpenModalSync(480);
        }
    });

    // O(1) metadata restore when switching chat saves (`CHAT_CHANGED`)
    trackHostEvent(eventSource, et.CHAT_CHANGED, () => {
        handleEntryGroupsChatChanged();
        // Suppress external floor-0 script echo during the first 900ms of a chat switch so our saved route wins!
        _suppressExternalFollowUntil = Date.now() + 900;
        clearTimeout(_externalFollowTimer);
        _externalFollowTimer = null;
        scheduleNativeEntrySync();
        scheduleChatSaveRouteSync('chat-changed', 650);
    });

    // Awaited pre-WorldInfo hook: turns `scene` (NSFW) groups ON/OFF right before prompt assembly!
    trackHostEvent(eventSource, et.GENERATION_AFTER_COMMANDS, async (type, _opts, dryRun) => {
        const epoch = _lifecycleEpoch;
        const res = await syncSceneGroupsBeforeGeneration(type, Boolean(dryRun), { isCurrent: () => _initialized && epoch === _lifecycleEpoch });
        if (!_initialized || epoch !== _lifecycleEpoch) return;
        if (res.changedCount > 0 && isEntryGroupsModalOpen()) {
            void refreshOpenModalBook({ silent: true, reason: 'scene-auto' });
        }
    });

    registerSlashCommand(ctx);
}

export function stopEntryGrouping() {
    _lifecycleEpoch += 1;
    const wasInitialized = _initialized;
    _initialized = false;
    setEntryGroupsActive(false);
    if (!wasInitialized) return;
    _editorChangeCleanup?.();
    _editorChangeCleanup = null;
    _mountJob?.();
    _mountJob = null;
    _stylesheet?.remove();
    _stylesheet = null;
    _nativeStylesheet?.remove();
    _nativeStylesheet = null;
    clearTimeout(_greetingSyncTimer);
    _greetingSyncTimer = null;
    clearTimeout(_chatSwitchSyncTimer);
    _chatSwitchSyncTimer = null;
    clearTimeout(_externalFollowTimer);
    _externalFollowTimer = null;
    clearTimeout(_wboEntriesTimer);
    _wboEntriesTimer = null;

    stopNativeEditorObserver();

    if (typeof window !== 'undefined') {
        window.removeEventListener('wbo:panel-theme-changed', syncEntryGroupsTheme);
        if (_onWboRenamed) {
            window.removeEventListener('wbo:worldbook-renamed', _onWboRenamed);
            _onWboRenamed = null;
        }
        if (_onWboDeleted) {
            window.removeEventListener('wbo:worldbook-deleted', _onWboDeleted);
            _onWboDeleted = null;
        }
        if (_onWboEntriesUpdated) {
            window.removeEventListener('wbo:entries-updated', _onWboEntriesUpdated);
            _onWboEntriesUpdated = null;
        }
        if (_onWegOpenPanel) {
            window.removeEventListener('weg:open-panel', _onWegOpenPanel);
            _onWegOpenPanel = null;
        }
        if (_onMainPanelGroupsSettingChanged) {
            window.removeEventListener('wbo:main-panel-groups-setting-changed', _onMainPanelGroupsSettingChanged);
            _onMainPanelGroupsSettingChanged = null;
        }
    }

    const ctx = getHostContext();
    const eventSource = ctx?.eventSource;
    if (eventSource) {
        const removeFn = eventSource.removeListener || eventSource.off;
        if (typeof removeFn === 'function') {
            for (const { event, handler } of _boundHostEvents) {
                try {
                    removeFn.call(eventSource, event, handler);
                } catch {
                    // Ignore
                }
            }
        }
    }
    _boundHostEvents.length = 0;

    clearRuntimeBookSnapshots();
    clearDiagTraces();
    teardownPanels();
}

const previewUpdates = new Map();

// Project group headings onto the accordion's direct children. It still owns paging,
// search and editor identity, including dirty editors hidden by a collapsed group.
export function bindPreviewGroups(host, book) {
    const list = host.querySelector('.wbo-acc-list');
    if (!list) return;
    const search = host.querySelector('.wbo-acc-search');
    const sort = host.querySelector('[data-acc-sort]');
    let disabledByUid = new Map(), busy = false;
    const switches = new WeakMap(), folds = new WeakMap();
    const headers = new Map(), folded = new Map(), originals = new WeakMap();

    let generation = 0, disposed = false, waiting = false, module, config, database, markers;
    const observer = new MutationObserver(records => {
        if (records.some(record => record.target === list || record.target.parentElement === list)) sync();
    });
    const resetRow = row => {
        row.style.removeProperty('order');
        row.style.removeProperty('display');
        if (!originals.has(row)) return;
        row.replaceChildren(...originals.get(row));
        originals.delete(row);
        row.removeAttribute('data-weg-readonly');
        row.removeAttribute('aria-readonly');
    };
    function renderReader(row, uid, entry) {
        if (originals.has(row)) {
            const read = row.querySelector('[data-weg-read-uid]');
            if (read && read.textContent !== entry.title + ' · 只读') read.textContent = entry.title + ' · 只读';
            return;
        }
        originals.set(row, [...row.childNodes]);
        const read = document.createElement('button');
        read.type = 'button';
        read.className = 'wbo-acc-row wbo-acc-row-main';
        read.dataset.wegReadUid = uid;
        read.setAttribute('aria-expanded', 'false');
        read.textContent = entry.title + ' · 只读';
        row.dataset.wegReadonly = 'true';
        row.setAttribute('aria-readonly', 'true');
        row.replaceChildren(read);
    }
    function writableMembers(rows, state, id) {
        const cfg = state.config;
        if (!cfg?.groups?.some(group => group.id === id)) return [];
        const dbEnabled = isDatabaseAutoGroupingEnabled(state.themeSettings, book, cfg);
        if (dbEnabled && !module) return [];
        return rows.filter(row => cfg.assignments?.[row.uid] === id
            && !(dbEnabled && module.isReadOnlyDatabaseEntry(row, cfg.assignments)));
    }
    const rowIdentity = row => {
        // No full content copy retained by the five-second undo callback.
        let hash = 2166136261;
        const value = row.searchText || '';
        for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
        return JSON.stringify([row.uid, row.rawComment, row.title, row.keys, row.order, row.displayIndex, value.length, hash]);
    };
    const canGroup = () => !disposed && !waiting && (sort?.value || 'custom') === 'custom'
        && !search?.value.trim() && getHostContext()?.extensionSettings?.worldbook_organizer?.showEntryGroupsInMainPanel !== false;
    // Use the same shared write lock as the native group toggle. Read membership and
    // disabled status only after that lock's uncached book read, not from the DOM.
    async function toggleGroup(event, id, control, head) {
        if (!event.isTrusted || busy || !canGroup() || headers.get(id) !== head
            || switches.get(head) !== control || !control.isConnected) return;
        busy = true;
        sync();
        let before = new Map();
        try {
            const result = await applyWorldbookTogglePlan(book, rows => {
                if (!canGroup() || headers.get(id) !== head) return new Map();
                const members = writableMembers(rows, getNativeGroupingState(book), id);
                if (!members.length) return new Map();
                const disable = members.every(row => !row.disabled);
                before = new Map(members.filter(row => Boolean(row.disabled) !== disable)
                    .map(row => [row.uid, Boolean(row.disabled)]));
                return new Map([...before.keys()].map(uid => [uid, disable]));
            }, { preserveNativePosition: true });
            if (!result.ok) { showToast('error', result.error); return; }
            disabledByUid = new Map(result.summaries.map(row => [row.uid, Boolean(row.disabled)]));
            if (!result.changedCount) return;
            const applied = new Map(result.appliedChanges.map(row => [row.uid, Boolean(row.disabled)]));
            const restore = new Map([...applied].map(([uid]) => [uid, before.get(uid)]));
            const identities = new Map(result.summaries.filter(row => applied.has(row.uid)).map(row => [row.uid, rowIdentity(row)]));
            showUndoToast({ message: '已切换 ' + applied.size + ' 条', onUndo: async () => {
                if (disposed || !host.isConnected) { showToast('warning', '原世界书已关闭，未撤销'); return; }
                let valid = false;
                const undone = await applyWorldbookTogglePlan(book, rows => {
                    const fresh = new Map(writableMembers(rows, getNativeGroupingState(book), id)
                        .map(row => [row.uid, row]));
                    valid = [...applied].every(([uid, disabled]) => fresh.has(uid)
                        && Boolean(fresh.get(uid).disabled) === disabled && rowIdentity(fresh.get(uid)) === identities.get(uid));
                    return valid ? restore : new Map();
                }, { preserveNativePosition: true });
                if (!undone.ok || !valid || undone.changedCount !== restore.size) {
                    showToast('warning', undone.error || '条目状态已改变，未撤销');
                    return;
                }
                disabledByUid = new Map(undone.summaries.map(row => [row.uid, Boolean(row.disabled)]));
                sync();
                showToast('success', '已撤销 ' + undone.changedCount + ' 条');
            } });
        } catch (error) {
            showToast('error', error?.message || '切换分组失败');
        } finally {
            busy = false;
            sync();
        }
    }
    function sync() {
        if (disposed || waiting) return;
        observer.disconnect();
        if (!config?.groups?.length && !database?.size && !headers.size && !list.querySelector('[data-weg-readonly]')) return;
        const groups = new Map((config?.groups || []).map(group => [group.id, group]));
        const visible = new Map();
        const rows = list.querySelectorAll(':scope > [data-acc-uid]');
        for (const row of rows) {
            const uid = row.dataset.accUid;
            const protectedEntry = database?.get(uid);
            if (protectedEntry) renderReader(row, uid, protectedEntry);
            else if (originals.has(row)) resetRow(row);
            const handle = row.querySelector('[data-acc-drag-handle]');
            if (handle && handle.hidden !== Boolean(database?.size)) handle.hidden = Boolean(database?.size);
            const id = protectedEntry?.id || config?.assignments?.[uid];
            if (protectedEntry) groups.set(id, protectedEntry);
            const key = groups.has(id) ? id : null;
            if (!visible.has(key)) visible.set(key, []);
            visible.get(key).push(row);
        }
        const showInMainPanel = getHostContext()?.extensionSettings?.worldbook_organizer?.showEntryGroupsInMainPanel !== false;
        const searching = Boolean(search?.value.trim());
        const grouped = showInMainPanel && !searching && (sort?.value || 'custom') === 'custom'
            && [...groups.keys()].some(id => visible.has(id));
        const used = new Set();
        if (!grouped) {
            for (const row of rows) {
                row.style.removeProperty('order');
                row.style.removeProperty('display');
            }
            for (const [id, head] of headers) {
                head.remove();
                headers.delete(id);
            }
            observer.observe(list, { childList: true, attributes: true, attributeFilter: ['hidden'], subtree: true });
            return;
        }
        let order = 0;
        for (const [id, group] of [...groups, [null, { name: '未分组' }]]) {
            const members = visible.get(id);
            if (!members) continue;
            const count = members.reduce((n, row) => n + Number(!row.hidden), 0);
            const collapsed = folded.get(id) ?? Boolean(group.collapsed);
            if (count) {
                used.add(id);
                let head = headers.get(id);
                if (!head) {
                    head = document.createElement('div');
                    head.className = 'wbo-acc-row weg-preview-group-row';
                    head.style.background = 'var(--wbo-bg-elevated)';
                    head.style.borderBottom = '1px solid var(--wbo-border)';
                    const fold = document.createElement('button');
                    fold.type = 'button';
                    fold.className = 'wbo-btn wbo-acc-row-main';
                    fold.dataset.wegPreviewGroup = id ?? '__ungrouped__';
                    fold.addEventListener('click', () => {
                        folded.set(id, fold.getAttribute('aria-expanded') === 'true');
                        sync();
                    });
                    head.append(fold);
                    folds.set(head, fold);
                    if (config?.groups?.some(item => item.id === id) && !String(id).startsWith('db:')) {
                        const button = document.createElement('button');
                        button.type = 'button';
                        button.className = 'wbo-btn wbo-acc-group-switch';
                        button.style.flex = 'none';
                        button.style.minWidth = '44px';
                        button.style.fontVariantNumeric = 'tabular-nums';
                        button.dataset.wegPreviewToggle = id;
                        button.setAttribute('role', 'switch');
                        button.addEventListener('click', event => void toggleGroup(event, id, button, head));
                        switches.set(head, button);
                        head.append(button);
                    }
                    list.append(head);
                    headers.set(id, head);
                }
                head.style.order = String(order++);
                const fold = folds.get(head);
                const label = group.name + ' (' + count + ')';
                if (fold.textContent !== label || fold.getAttribute('aria-expanded') !== String(!collapsed)) {
                    fold.setAttribute('aria-expanded', String(!collapsed));
                    fold.innerHTML = '<i aria-hidden="true" class="fa-solid fa-chevron-' + (collapsed ? 'right' : 'down') + '"></i>';
                    fold.append(document.createTextNode(label));
                }
                const control = switches.get(head);
                if (control) {
                    const ids = [...disabledByUid.keys()].filter(uid => config?.assignments?.[uid] === id && !database?.has(uid));
                    const enabled = ids.filter(uid => !disabledByUid.get(uid)).length;
                    control.textContent = enabled + '/' + ids.length;
                    control.setAttribute('aria-checked', String(ids.length > 0 && enabled === ids.length));
                    control.classList.toggle('is-active', ids.length > 0 && enabled === ids.length);
                    control.setAttribute('aria-label', group.name + '：切换分组条目开关');
                    control.disabled = busy || !ids.length;
                }
            }
            for (const row of members) {
                row.style.order = String(order);
                row.style.display = collapsed ? 'none' : '';
            }
            order++;
        }
        for (const [id, head] of headers) if (!used.has(id)) { head.remove(); headers.delete(id); }
        observer.observe(list, { childList: true, attributes: true, attributeFilter: ['hidden'], subtree: true });
    }
    function guard(event) {
        const target = event.target;
        const row = target.closest?.('[data-acc-uid]');
        const action = target.closest?.('[data-acc-enable],[data-acc-toggle],[data-acc-star]');
        const uid = action?.dataset.accEnable ?? action?.dataset.accToggle ?? action?.dataset.accStar;
        // WHY: the flat accordion delegates by UID. Do not trust a forged control's parent.
        if (!waiting && !database?.has(uid) && !originals.has(row)
            // The flat drag writer renumbers every UID, including protected slots.
            && !(database?.size && event.type === 'pointerdown' && target.closest?.('.wbo-acc-row'))) return;
        event.stopImmediatePropagation();
        if (event.type === 'change' || event.type === 'click') event.preventDefault();
        const reader = target.closest?.('[data-weg-read-uid]');
        if (!waiting && event.type === 'click' && reader && database?.has(reader.dataset.wegReadUid)) {
            void module.toggleDatabaseReader(reader, uid => loadWorldbookEntryForEditUncached(book, uid));
        }
    }
    const events = ['click', 'change', 'pointerdown', 'dragstart'];
    function applyMarkers(rows) {
        markers = rows.map(({ uid, rawComment, title, disabled }) => ({ uid, rawComment, title, disabled }));
        disabledByUid = new Map(rows.map(row => [row.uid, Boolean(row.disabled)]));
        const next = new Map();
        const view = module.deriveDatabaseSections(markers, config?.assignments);
        for (const section of view.sections) for (const entry of section.entries) {
            next.set(String(entry.uid), { id: 'db:' + section.id, name: section.name, title: entry.title });
        }
        database = next;
    }
    async function refresh(reuse = false) {
        const ticket = ++generation;
        const state = getNativeGroupingState(book);
        config = state.config;
        const enabled = isDatabaseAutoGroupingEnabled(state.themeSettings, book, config);
        if (!enabled) {
            database = null;
            if (!reuse) markers = null;
            if (state.disabledByUid) disabledByUid = new Map(state.disabledByUid);
            else if (config?.groups?.length && !reuse) {
                const result = await loadWorldbookSummariesUncached(book);
                if (disposed || ticket !== generation) return;
                if (result.ok) disabledByUid = new Map(result.summaries.map(row => [row.uid, Boolean(row.disabled)]));
            }
        } else if (reuse && markers) {
            // WHY: preference changes must not cause another read alongside the group modal.
            applyMarkers(markers);
        } else {
            list.hidden = list.inert = waiting = true;
            try {
                const [loaded, result] = await Promise.all([
                    loadDatabaseAutoGroupModule(() => !disposed && ticket === generation && isEntryGroupingAvailable()),
                    loadWorldbookSummariesUncached(book),
                ]);
                if (disposed || ticket !== generation) return;
                if (!loaded || !result.ok) throw new Error();
                module = loaded;
                applyMarkers(result.summaries);
            } catch {
                if (!disposed && ticket === generation) {
                    host.querySelector('.wbo-acc-summary').textContent = '数据库条目保护暂不可用，请重新展开';
                }
                return;
            }
        }
        list.hidden = list.inert = waiting = false;
        sync();
    }
    function update(rows) {
        if (rows) {
            if (!waiting) {
                disabledByUid = new Map(rows.map(row => [String(row.uid), Boolean(row.disabled)]));
                if (database) applyMarkers(rows);
                sync();
            }
        } else void refresh(true);
    }
    const onSearchInput = () => sync();
    const onPreviewState = event => {
        if (event.target !== host || event.detail?.worldName !== book || !Array.isArray(event.detail?.items)) return;
        disabledByUid = new Map(event.detail.items.map(row => [String(row.uid), Boolean(row.disable)]));
        sync();
    };
    host.addEventListener('wbo:preview-entry-state', onPreviewState);
    sort?.addEventListener('change', onSearchInput);
    search?.addEventListener?.('input', onSearchInput);
    for (const type of events) host.addEventListener(type, guard, true);
    previewUpdates.set(book, update);
    void refresh();
    return {
        refresh,
        dispose() {
            disposed = true;
            ++generation;
            observer.disconnect();
            search?.removeEventListener?.('input', onSearchInput);
            sort?.removeEventListener('change', onSearchInput);
            host.removeEventListener('wbo:preview-entry-state', onPreviewState);
            if (previewUpdates.get(book) === update) previewUpdates.delete(book);
            for (const type of events) host.removeEventListener(type, guard, true);
            for (const head of headers.values()) head.remove();
            for (const row of list.querySelectorAll(':scope > [data-acc-uid]')) resetRow(row);
            for (const handle of list.querySelectorAll('[data-acc-drag-handle]')) handle.hidden = false;
            list.hidden = list.inert = false;
        },
    };
}
