import { bindForegroundResume } from './src/native-filter/bar-mount.js';
/**
 * Worldbook Organizer — Entry module for SillyTavern & TauriTavern.
 *
 * Lifecycle guarantees:
 * - Idempotent boot compatible with both SillyTavern (1.14–1.19+) and TauriTavern
 *   deferred extension activation after `APP_READY`.
 * - Zero polling & zero background disk scanning: builds its index purely from
 *   in-memory character/worldbook state + persistent lazy-load cache, refreshing
 *   only on debounced character/worldbook mutation events or explicit user action.
 * - Full deterministic cleanup (`onDisable` / `onClean`) restores native DOM,
 *   detaches observers, and unregisters all host event listeners.
 */

import { createBindingReader } from './src/core/classify.js';
import { cleanupDownloadUrls } from './src/download-url.js';
import { clearFavoriteStoreMemoryCache } from './src/favorite-store.js';
import {
    MODULE_NAME,
    SPECIAL_GROUPS,
    buildPersonaBindingIndex,
    classifyWorldbooks,
    findUnscannedShallowCharacters,
    setCharBooksExcluded,
    syncCharBooksVisibilityFromExclusions,
    promoteSectionToTop,
    pruneStaleWorldbookSettings,
    updateCachedCharBindings,
} from './src/core.js';
import {
    ensurePowerUserModule,
    ensureEmbeddedWorldbookSaved,
    ensureWorldInfoModule,
    fetchFullCharacterOnDemand,
    flushWorldInfoListRefresh,
    getCharLoreEntries,
    getCharactersInMemory,
    getCurrentCharacterAvatar,
    getHostContext,
    getPowerUserSettings,
    getSettings,
    getWorldNames,
    importEmbeddedWorldbookForCharacter,
    isWorldListAuthoritative,
    readAuthoritativeWorldNames,
    migrateLegacyLocalApiConfig,
    saveSettings,
    saveWorldbookFromImport,
    scanShallowCharactersInBatches,
    showToast,
    syncFallbackSettingsData,
    waitForTauriReadyIfPresent,
} from './src/host.js';
import { getDetachedWorldNames, invalidateScriptTreesCache } from './src/native-filter/runtime-state.js';
import { loadNativeFilterRuntime, peekNativeFilterRuntime, syncNativeRuntimeContext, isTokenInspectorOpen,
    captureChatCompletionPromptReady, captureMessageReceivedTokens, clearLastTurnTokenSnapshots,
    recordLastActivatedWorldInfo, stageChatCompletionPromptReady, stageLastActivatedWorldInfo, stageMessageReceivedTokens,
    loadOptionalStyles, unmountOptionalStyle, unmountAllOptionalStyles,
} from './src/core/runtime-handles.js';
import {
    bindPanelCallbacks,
    invalidatePreviewCache,
    openManagerModal,
    renderEmbeddedPanel,
    syncEmbeddedPanelIndicators,
    syncNativeQuickActionsUi,
    teardownPanels,
} from './src/panel.js';
// 条目分组默认关闭 → 只静态引用 loader（它零副作用），真正开启时才 import 整条子图（AGENTS §12）。
import { getEntryGroupingApi, isEntryGroupingEnabledSetting, loadEntryGroupingApi } from './src/entry-groups/loader.js';
import { setNativeScrollEnabled } from './src/content-scroll.js';
import { markManagerRenderRevision, getManagerRenderRevision, closeManagerIfOpen, markManagerSelectionRevision } from './src/core/runtime-handles.js';
// The necessary panel shell owns manager close; do not add an extra entry edge.
const closeManagerModal = () => closeManagerIfOpen();
import { applyImportedWorldbookPlan, createWorldbookImportTracker, planImportedWorldbooks, createLazyImportInterceptor } from './src/import-organizer.js';

import { syncLiquidStyleSheets } from './src/liquid-styles.js';
import { STYLE_ASSET_VERSION, STYLE_SHEETS, FIRST_FRAME_STYLE_SHEETS } from './src/style-manifest.js';
import { insertWboStylesheet, mountNativeDropdownStyles, unmountNativeDropdownStyles } from './src/style-loader.js';
import { createNativeEnhanceGate, isNativeDropdownEnhanceEnabled } from './src/core/native-host-actions.js';
import { recordDiagnosticCrumb as pushCrumb, setCrumbsPersistence, setDiagnosticCaptureEnabled } from './src/core/diag-proxy.js';
import { disposePhoneLike } from './src/core/env.js';
import { recordDiagnosticStartupMark as noteStartupMark } from './src/core/diag-proxy.js';
import { installHostScrollGuard } from './src/scroll-guard.js';

export { STYLE_ASSET_VERSION };
let _initialized = false;
let _entryGroupingGate = null;
let nativeEnhanceGate = null;
let cfmDisplayGate = null;
let _disabled = false;
let _disposeScrollGuard = null;
let _bootCleanup = null;
let _chatImportTimer = null;
let _chatImportSeq = 0;
let _waitCharsTimer = null;
let _initialAutoScanRunning = false;
let _initialAutoScanTimer = null;
let _incrementalAutoScanRunning = false;
let _incrementalAutoScanTimer = null;
let _incrementalAutoScanIdleId = null;
let _autoScanSignal = null;
let _autoScanTask = null;
let _autoScanProgress = null;
let _manualScanRunning = false;
let _toggleFrame = null;
let _toggleTimer = null;
const _autoScanAttemptedAvatars = new Set();
let _debounceTimer = null;
let _idleRefreshId = null;
let _deferredSaveTimer = null;
let _classification = null;
let _classificationInputs = null;

// Only classification and visibility inputs. In particular, do not serialize
// credentials, favorite entry bodies or the host's live selection on a tap.
function classificationSignature(settings, charLore, powerUser) {
    const personas = Object.entries(powerUser?.persona_descriptions || {})
        .map(([id, desc]) => [id, desc?.lorebook, powerUser?.personas?.[id]]);
    return JSON.stringify([
        settings.groups, settings.sectionOrder, settings.assignments, settings.bookOrders,
        settings.aliases, settings.notes, settings.charBookOverrides, settings.pinnedBooks,
        settings.includeExtraCharBooks, settings.includeEmbeddedNameMatch, settings.importOrganize,
        settings.charBookTitleMode, settings.aliasTitleMode, settings.showCharBooks,
        settings.hideCharBooksByDefault, settings.activeFilterGroupId, settings.showNativeOptgroups,
        settings.globalHiddenGroupIds, settings.editorHiddenGroupIds, settings.editorHiddenGroupsFollowGlobal,
        settings.pinCurrentChatCharBookInEditor, getCurrentCharacterAvatar(),
        charLore, personas,
    ]);
}

// Keep primitive binding fields once per classification. A tap compares them
// in place without serializing thousands of cards or their embedded entries.
function checkCharacterBindings(snapshot, characters, cache) {
    const previous = snapshot.bindings;
    const fields = previous || [];
    let i = 0;
    const matches = value => {
        if (previous) return i < fields.length && fields[i++] === value;
        fields.push(value);
        return true;
    };
    if (!matches(characters.length)) return false;
    for (const card of characters) {
        const data = card?.data;
        if (!matches(card?.avatar) || !matches(card?.name || data?.name) || !matches(card?.shallow)
            || !matches(data?.extensions?.world) || !matches(Boolean(data?.character_book))
            || !matches(data?.character_book?.name)) return false;
    }
    for (const avatar in cache) {
        if (!Object.hasOwn(cache, avatar)) continue;
        const entry = cache[avatar];
        if (!matches(avatar) || !matches(entry?.name) || !matches(entry?.primary)
            || !matches(entry?.embedded) || !matches(entry?.embeddedEntryCount) || !matches(entry?.scanned)) return false;
    }
    if (previous) return i === fields.length;
    snapshot.bindings = fields;
    return true;
}

function isPureGlobalActivation() {
    return peekNativeFilterRuntime()?.consumePrimaryGlobalChange() && classificationInputsUnchanged();
}

function classificationInputsUnchanged() {
    if (!_classification || !_classificationInputs?.names
        || !isWorldListAuthoritative()) return false;
    try {
        const names = readAuthoritativeWorldNames();
        const previous = _classificationInputs.names;
        if (!names || names.length !== previous.length) return false;
        for (let i = 0; i < names.length; i++) if (names[i] !== previous[i]) return false;
        // getSettings normalizes and copies large dictionaries. Compare the actual
        // current store against the saved values, including in-place mutations.
        const settings = getHostContext()?.extensionSettings?.[MODULE_NAME];
        return settings && checkCharacterBindings(_classificationInputs, getCharactersInMemory(), settings.cachedCharBindings)
            && _classificationInputs.signature === classificationSignature(settings, getCharLoreEntries(), getPowerUserSettings());
    } catch { return false; }
}
let _openPanelBridgeHandler = null;
let _wegEntriesToggledHandler = null;
const worldbookImports = createWorldbookImportTracker();
const importsAwaitingCharacterScan = new Map();
function updateImportProtectionPreference({ introSeen, mode, enabled } = {}) {
    const cfg = getSettings();
    let dirty = false;
    if (introSeen === true && !cfg.protectWorldbookImportIntroSeen) {
        cfg.protectWorldbookImportIntroSeen = true;
        dirty = true;
    }
    if ((mode === 'ask' || mode === 'auto') && cfg.protectWorldbookImportMode !== mode) {
        cfg.protectWorldbookImportMode = mode;
        dirty = true;
    }
    if (typeof enabled === 'boolean' && cfg.protectWorldbookImportOverwrite !== enabled) {
        cfg.protectWorldbookImportOverwrite = enabled;
        dirty = true;
    }
    if (dirty) saveSettings();
}

let importProtectors = null;
let importProtectorPromise = null;
let importProtectionGeneration = 0;
let importCaptureActive = false;
function currentImportSettings() { return getHostContext()?.extensionSettings?.[MODULE_NAME] ?? getSettings(); }
function protectionEnabled() { return !_disabled && currentImportSettings()?.protectWorldbookImportOverwrite !== false; }
function importRulesEnabled() {
    const cfg = currentImportSettings()?.importOrganize;
    return Boolean(cfg?.rules?.length || cfg?.sensitiveGroupId);
}
function loadImportProtectors() {
    if (!protectionEnabled()) return Promise.resolve(null);
    if (importProtectors) return Promise.resolve(importProtectors);
    if (importProtectorPromise) return importProtectorPromise;
    const generation = importProtectionGeneration;
    const baseline = [...getCharactersInMemory()];
    const pending = import('./src/worldbook-import-protect.js').then(module => {
        if (generation !== importProtectionGeneration || !protectionEnabled()) return null;
        const { collectExistingBookOwners, createWorldbookImportProtector, createCharacterImportBookProtector, createCharacterFileImportProtector } = module;
        function getExistingBookOwnersForImport(worldName, excludeAvatar = '') {
            const cfg = getSettings();
            return collectExistingBookOwners(worldName, {
                characters: getCharactersInMemory(),
                cachedCharBindings: cfg?.cachedCharBindings || {},
                charLore: getCharLoreEntries(),
                excludeAvatar,
            });
        }

        const worldbookImportProtector = createWorldbookImportProtector({
            getSettings,
            getWorldNames,
            getBookOwners: (worldName) => getExistingBookOwnersForImport(worldName),
            trackImports: (fileNames, knownNames) => { if (importRulesEnabled()) worldbookImports.capture(fileNames, knownNames); },
            saveWorldbook: (worldName, payload, opts) => saveWorldbookFromImport(worldName, payload, opts),
            refreshWorldList: () => flushWorldInfoListRefresh(),
            onAfterImport: async () => {
                if (!_disabled) await recomputeAndRender({ save: true });
            },
            onPreferenceChange: updateImportProtectionPreference,
            showToast,
        });
        const characterImportBookProtector = createCharacterImportBookProtector({
            getSettings,
            getCharacters: getCharactersInMemory,
            getWorldNames,
            getBookOwners: (worldName, excludeAvatar) => getExistingBookOwnersForImport(worldName, excludeAvatar),
            fetchFullCharacter: (avatar) => fetchFullCharacterOnDemand(avatar, { allowUnshallow: false }),
            importEmbeddedBook: importEmbeddedWorldbookForCharacter,
            refreshAfterSplit: async () => {
                if (_disabled) return;
                await flushWorldInfoListRefresh();
                if (!_disabled) recomputeAndRender({ save: true });
            },
            onPreferenceChange: updateImportProtectionPreference,
            showToast,
        });
        const characterFileImportProtector = createCharacterFileImportProtector({
            getSettings,
            getWorldNames,
            getBookOwners: (worldName) => getExistingBookOwnersForImport(worldName),
            ensureWorldbookSaved: ensureEmbeddedWorldbookSaved,
            refreshAfterImport: async () => {
                if (_disabled) return;
                await flushWorldInfoListRefresh();
                if (!_disabled) recomputeAndRender({ save: true });
            },
            onExplicitKeep: (charName) => characterImportBookProtector.suppressCharName(charName),
            onPreferenceChange: updateImportProtectionPreference,
            showToast,
        });

        characterImportBookProtector.seedBaselineIfEmpty(baseline);
        return importProtectors = { world: worldbookImportProtector, characterBook: characterImportBookProtector, characterFile: characterFileImportProtector };
    }).finally(() => { if (importProtectorPromise === pending) importProtectorPromise = null; });
    importProtectorPromise = pending;
    return pending;
}
const importInterceptor = createLazyImportInterceptor({
    enabled: protectionEnabled,
    load: loadImportProtectors,
    peek: () => importProtectors,
    runLoaded(api, event, kind) {
        const { world: worldbookImportProtector, characterFile: characterFileImportProtector } = api;
        const handleFailure = err => showToast('error', `导入保护失败：${err?.message || err}`);
        if (kind === 'character') return characterFileImportProtector.handleInputChange(event).catch(handleFailure);
        if (kind === 'drop') return characterFileImportProtector.handleDrop(event).catch(handleFailure);
        return worldbookImportProtector.handleChange(event).catch(handleFailure);
    },
    track: files => {
        if (importRulesEnabled()) worldbookImports.capture(files.map(file => file.name), getWorldNames());
    },
    report: err => showToast('error', `导入保护失败：${err?.message || err}`),
});
function captureWorldbookImport(event) {
    const input = event?.target;
    if (input?.type !== 'file') return;
    if (input.id === 'world_import_file') importInterceptor.capture(event, 'world');
    else if (input.id === 'character_import_file') importInterceptor.capture(event, 'character');
}
function captureCharacterFileDrop(event) {
    if (!protectionEnabled() || event.target?.closest?.('.wbo-modal, [data-wbo-modal], input, textarea')) return;
    const files = Array.from(event.dataTransfer?.files || []);
    if (!files.some(file => /\.(png|json)$/i.test(file.name || '') || /^(image\/png|application\/json)$/i.test(file.type || ''))) return;
    importInterceptor.capture(event, 'drop');
}
function noteNativeSelectionForManager(event) {
    if (event.target?.id === 'world_info' || event.target?.id === 'world_editor_select') markManagerSelectionRevision();
}
function syncImportProtectionListeners({ preload = false } = {}) {
    const enabled = protectionEnabled();
    const capture = !_disabled && (enabled || importRulesEnabled());
    if (capture !== importCaptureActive) {
        importCaptureActive = capture;
        if (capture) document.addEventListener('change', captureWorldbookImport, true);
        else document.removeEventListener('change', captureWorldbookImport, true);
    }
    if (enabled) {
        document.addEventListener('drop', captureCharacterFileDrop, true);
        if (preload) void loadImportProtectors().catch(err => console.warn('[WBO] import protection preload:', err));
    } else {
        document.removeEventListener('drop', captureCharacterFileDrop, true);
        if (importProtectors || importProtectorPromise) {
            importProtectionGeneration++;
            importInterceptor.invalidate();
            importProtectors?.characterFile.dispose();
            importProtectors?.characterBook.dispose();
            importProtectors = null;
            importProtectorPromise = null;
        }
    }
}

function applyNewBookImportRules(settings, worldNames, characters, charLore) {
    const config = settings.importOrganize;
    if (!config?.rules.length && !config?.sensitiveGroupId) {
        worldbookImports.clear();
        importsAwaitingCharacterScan.clear();
        return 0;
    }
    const now = Date.now();
    for (const name of worldbookImports.collect(worldNames, now)) {
        if (importsAwaitingCharacterScan.size >= 128) importsAwaitingCharacterScan.delete(importsAwaitingCharacterScan.keys().next().value);
        importsAwaitingCharacterScan.set(name, now + 5 * 60_000);
    }
    if (!importsAwaitingCharacterScan.size) return 0;
    const live = new Set(worldNames);
    for (const [name, expires] of importsAwaitingCharacterScan) {
        if (expires < now || !live.has(name)) importsAwaitingCharacterScan.delete(name);
    }
    if (!importsAwaitingCharacterScan.size || findUnscannedShallowCharacters(characters, settings.cachedCharBindings).length > 0) return 0;
    const plan = planImportedWorldbooks({ settings, titles: [...importsAwaitingCharacterScan.keys()], characters, charLore });
    importsAwaitingCharacterScan.clear();
    return applyImportedWorldbookPlan(settings, plan);
}

/**
 * Bust stale browser/WebView disk cache on the stylesheets after an extension update
 * without causing a flash of unstyled content.
 *
 * Refresh only the manifest's shared first-frame sheets at original global ranks.
 * Optional panels and native enhancement own their links separately. New links
 * are appended before the stale ones are dropped, once all have settled.
 */
function ensureFreshStylesheet() {
    if (typeof document === 'undefined' || !document.head) return;
    try {
        const unconditional = FIRST_FRAME_STYLE_SHEETS;
        const targets = unconditional.map((rel) => new URL(`./${rel}?v=${STYLE_ASSET_VERSION}`, import.meta.url).href);
        const links = [...document.querySelectorAll('link[rel="stylesheet"]')];
        const isOwnSheet = (el) => {
            if (el.hasAttribute('data-wbo-workbench-style') || el.hasAttribute('data-wbo-liquid-sheet') || el.hasAttribute('data-wbo-native-dropdown-style') || el.hasAttribute('data-wbo-optional-style')) return false;
            const h = el.getAttribute('href') || '';
            return h.includes('worldbook-organizer/style.css') || h.includes('worldbook-organizer/styles/');
        };
        const existing = links.filter(isOwnSheet);
        if (targets.every((href) => existing.some((el) => el.href === href))) return;
        const fresh = [];
        let pending = targets.length;
        const dropStale = () => {
            pending -= 1;
            if (pending > 0) return;
            for (const old of existing) {
                if (!fresh.includes(old)) old.remove();
            }
        };
        for (let idx = 0; idx < targets.length; idx += 1) {
            const href = targets[idx];
            const rel = unconditional[idx];
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = href;
            link.setAttribute('data-wbo-style-ver', STYLE_ASSET_VERSION);
            link.addEventListener('load', dropStale);
            link.addEventListener('error', dropStale);
            fresh.push(link);
            const layer = rel === 'styles/10-base-window.css' ? 'base' : 'module';
            insertWboStylesheet(document.head, link, layer, STYLE_SHEETS.indexOf(rel));
        }
    } catch {
        // Ignore in non-browser or restricted environments
    }
}
let readBindings = createBindingReader();
let _bindingMap = new Map();
/** @type {Array<{ event: string, handler: Function }>} */
const _boundEvents = [];
let _domWorldInfoChangeHandler = null;
let _domEditorChangeHandler = null;

/**
 * Normalize the return value of `scanShallowCharactersInBatches` (`{ scanned, done, cancelled }`
 * or an array) into the array of scanned character summaries expected by `updateCachedCharBindings`.
 * @param {any} scanResult
 * @returns {Array<any>}
 */
export function extractScannedCharacters(scanResult) {
    if (Array.isArray(scanResult)) return scanResult;
    if (scanResult && Array.isArray(scanResult.scanned)) return scanResult.scanned;
    return [];
}

/**
 * Execute one silent low-concurrency auto-scan catch-up batch and merge scanned
 * summaries into `settings.cachedCharBindings`.
 *
 * @param {object} [opts]
 * @returns {Promise<{ scannedCount: number, changed: boolean, skipped: boolean, cancelled: boolean }>}
 */
export async function runSilentAutoScanBatch({
    targets = [],
    batchSize = 3,
    yieldMs = 30,
    onCheckpoint,
    canFinish = () => true,
    signal = null,
    scanFn = scanShallowCharactersInBatches,
    getSettingsFn = getSettings,
    saveSettingsFn = saveSettings,
    attemptedSet = _autoScanAttemptedAvatars,
    markInitialDone = false,
    checkInitialized = () => _initialized,
} = {}) {
    const settings = getSettingsFn();
    const list = (Array.isArray(targets) ? targets : []).filter(t =>
        t?.avatar && !settings.cachedCharBindings?.[t.avatar]?.scanned);
    const skipped = settings.autoScanNewCharacters === false;
    if (skipped || !list.length) return { scannedCount: 0, changed: false, skipped, cancelled: false };

    let changed = false;
    let committed = 0;
    let pendingPersist = false;
    let changedChunksSinceSave = 0;
    let hasSavedCheckpoint = false;
    const flushPendingCheckpoint = () => {
        if (!pendingPersist) return;
        saveSettingsFn();
        pendingPersist = false;
        changedChunksSinceSave = 0;
        hasSavedCheckpoint = true;
    };
    const onChunk = (cards, done, total) => {
        if (!checkInitialized()) return;
        const latest = getSettingsFn();
        const update = updateCachedCharBindings(latest.cachedCharBindings, cards, { pruneDeleted: false });
        latest.cachedCharBindings = update.cached;
        changed ||= update.changed;
        if (update.changed) {
            pendingPersist = true;
            changedChunksSinceSave += 1;
        }
        for (let i = committed; i < done; i++) attemptedSet?.add(list[i].avatar);
        committed = done;
        // Persist the first changed checkpoint immediately, then amortize later
        // writes across three changed chunks. A final/cancelled tail is flushed below.
        if (pendingPersist && (!hasSavedCheckpoint || changedChunksSinceSave >= 3 || done >= list.length)) {
            flushPendingCheckpoint();
        }
        onCheckpoint?.(done, total);
        if (signal && latest.autoScanNewCharacters === false) signal.cancelled = true;
    };
    const result = await scanFn(list, { batchSize, yieldMs, signal, onChunk });
    const cards = extractScannedCharacters(result);
    const done = result?.done ?? cards.length;
    const cancelled = Boolean(result?.cancelled || signal?.cancelled || !checkInitialized());
    // Older scanners only return their summaries at the end.
    if (!committed && done) onChunk(cards, done, list.length);
    flushPendingCheckpoint();
    if (markInitialDone && !cancelled && done === list.length && cards.length === done && canFinish()) {
        getSettingsFn().hasDoneInitialAutoScan = true;
        saveSettingsFn();
    }
    return { scannedCount: cards.length, changed, skipped, cancelled };
}

function characterListReady(characters) {
    return characters.length > 0 && !characters.includes(undefined)
        && characters.every(ch => ch?.avatar && (ch.shallow || ch.data));
}

function startBackgroundScan(targets, initial) {
    const signal = { cancelled: false, wakeable: true };
    _autoScanSignal = signal;
    _autoScanProgress = { done: 0, total: targets.length };
    renderEmbeddedPanel({ backgroundCatchUp: true });
    _autoScanTask = runSilentAutoScanBatch({
        targets, signal, markInitialDone: initial,
        checkInitialized: () => _initialized && _autoScanSignal === signal,
        canFinish: () => {
            const current = getCharactersInMemory();
            return characterListReady(current) && !findUnscannedShallowCharacters(current, getSettings().cachedCharBindings).length;
        },
        onCheckpoint(done, total) {
            _autoScanProgress = { done, total };
            recomputeAndRender({ save: false, deferGlobal: true, backgroundCatchUp: true, skipNativeFilters: true });
        },
    }).finally(() => {
        if (_autoScanSignal !== signal) return;
        _autoScanSignal = _autoScanTask = _autoScanProgress = null;
        if (_initialized) recomputeAndRender({ save: false, backgroundCatchUp: true });
    });
    return _autoScanTask;
}

let scanForeground, lastCharacterAvatar;
function resumeScan() {
    if (!_initialized || _disabled) return;
    // WHY: don't let an old debounced display refresh tear down the preserved editors later.
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
    cancelPendingIdleRefresh();
    recomputeAndRender({ save: false, deferGlobal: true, backgroundCatchUp: true });
}

function suspendScan() {
    cancelBackgroundScan();
    if (_initialAutoScanTimer != null) {
        clearTimeout(_initialAutoScanTimer);
        _initialAutoScanTimer = null;
        _initialAutoScanRunning = false;
    }
    clearTimeout(_incrementalAutoScanTimer);
    _incrementalAutoScanTimer = null;
    if (_incrementalAutoScanIdleId !== null) {
        globalThis.cancelIdleCallback?.(_incrementalAutoScanIdleId);
        _incrementalAutoScanIdleId = null;
    }
}

function cancelBackgroundScan() {
    if (!_autoScanSignal) return;
    _autoScanSignal.cancelled = true;
    _autoScanSignal.wake?.();
}

async function withManualScan(scan) {
    _manualScanRunning = true;
    try {
        cancelBackgroundScan();
        await _autoScanTask?.catch(() => {});
        return await scan();
    } finally {
        _manualScanRunning = false;
    }
}

function scheduleIdleAutoScanCatchUp(settings, characters) {
    if (globalThis.document?.hidden) return;
    if (
        !settings ||
        settings.autoScanNewCharacters === false ||
        _initialAutoScanRunning ||
        _incrementalAutoScanRunning ||
        !Array.isArray(characters) ||
        characters.length === 0
    ) {
        return;
    }

    const pending = findUnscannedShallowCharacters(characters, settings.cachedCharBindings)
        .filter((item) => item?.avatar && !_autoScanAttemptedAvatars.has(item.avatar));
    if (pending.length === 0) return;

    clearTimeout(_incrementalAutoScanTimer);
    const runIncrementalScan = async () => {
        if (!_initialized || _manualScanRunning || _incrementalAutoScanRunning || _initialAutoScanRunning) return;
        const curSettings = getSettings();
        if (curSettings.autoScanNewCharacters === false) return;
        const freshTargets = findUnscannedShallowCharacters(getCharactersInMemory(), curSettings.cachedCharBindings)
            .filter((item) => item?.avatar && !_autoScanAttemptedAvatars.has(item.avatar));
        if (freshTargets.length === 0) return;

        _incrementalAutoScanRunning = true;
        try {
            await startBackgroundScan(freshTargets, false);
        } catch {
            // Manual scan remains available.
        } finally {
            _incrementalAutoScanRunning = false;
            if (_initialized && !_disabled && !_manualScanRunning) {
                scheduleIdleAutoScanCatchUp(getSettings(), getCharactersInMemory());
            }
        }
    };

    _incrementalAutoScanTimer = setTimeout(() => {
        _incrementalAutoScanTimer = null;
        if (!_initialized || _disabled) return;
        if (typeof globalThis.requestIdleCallback === 'function') {
            if (_incrementalAutoScanIdleId !== null) {
                globalThis.cancelIdleCallback?.(_incrementalAutoScanIdleId);
            }
            _incrementalAutoScanIdleId = globalThis.requestIdleCallback(() => {
                _incrementalAutoScanIdleId = null;
                if (!_initialized || _disabled) return;
                void runIncrementalScan();
            }, { timeout: 2000 });
        } else {
            void runIncrementalScan();
        }
    }, 2200);
}

/**
 * Recompute in-memory classification and synchronize both the embedded panel
 * and native `#world_info` / `#world_editor_select` controls.
 * Zero disk I/O!
 *
 * @param {{ save?: boolean }} [opts]
 */

/**
 * 面包屑是否落盘（AGENTS §21）。
 *
 * 判据只有一个、且只看**用户显式配置**：`settings.diagnosticUploadUrl` 非空。
 * 不要用 `resolveUploadTarget()` 的返回值判断 —— 那里有内置默认端点，永远非空，
 * 等于"永远落盘"，就回到"无开关的 localStorage 写"了。
 * @param {Record<string, any> | null | undefined} settings
 */
function syncCrumbPersistence(settings) {
    try {
        setCrumbsPersistence(Boolean(String(settings?.diagnosticUploadUrl || '').trim()));
        setDiagnosticCaptureEnabled(settings?.diagnosticMode === true);
    } catch { /* never break boot */ }
}

/**
 * 条目分组的 gate 懒创建（AGENTS §12）：
 * - `{ sync: true }`：建好之后立刻同步一次（启动时用户本来就开着、或用户刚打开开关）；
 * - 不传：只保证 gate 存在，供设置面板读状态。
 * 模块本身只在第一次调用时 `import()`，关闭状态下整条子图不会被求值。
 */
async function ensureEntryGroupingGate({ sync = false } = {}) {
    if (_disabled) return null;
    const api = getEntryGroupingApi() || await loadEntryGroupingApi();
    // A dynamic import can finish after the extension has been disabled.
    if (_disabled) return null;
    if (!_entryGroupingGate) {
        _entryGroupingGate = api.gate.configureEntryGroupingFeatureGate({
            getSettings,
            start: api.lifecycle.startEntryGrouping,
            stop: api.lifecycle.stopEntryGrouping,
            styleVersion: STYLE_ASSET_VERSION,
            onRevealNativeEditor: closeManagerModal,
        });
    }
    if (sync) await _entryGroupingGate.sync();
    return _entryGroupingGate;
}

/** 设置面板勾/取消「条目分组」：开 = 加载 + 安装；关 = sync 到关闭态（逐个回收 + 广播事件）。 */
async function setEntryGroupingEnabled(enabled) {
    if (enabled) {
        return Boolean(await ensureEntryGroupingGate({ sync: true }));
    }
    // 注意：这里必须走 `gate.sync()` 而不是 `gate.dispose()`——dispose 不广播
    // `wbo:entry-grouping-state-changed`，已经渲染出来的「条目分组」按钮就不会被立刻摘掉。
    // dispose 只留给 onDisable（整插件卸载）用。
    if (_entryGroupingGate) {
        await _entryGroupingGate.sync();
        return true;
    }
    // 从没加载过 = 没有运行中的实例，什么都不用回收。
    getEntryGroupingApi()?.lifecycle?.stopEntryGrouping?.();
    return true;
}

// Independent opt-in: never import or observe CFM from the native enhancement gate.
function syncCfmWorldbookDisplay(classification, settings) {
    if (_disabled || !settings?.cfmWorldbookDisplayEnabled || typeof document === 'undefined') {
        cfmDisplayGate?.dispose(); cfmDisplayGate = null;
        return;
    }
    if (!cfmDisplayGate) {
        const ctrl = new AbortController();
        let instance = null, frame = 0, loading = null;
        const gate = {
            classification, settings,
            dispose() {
                ctrl.abort(); if(frame) cancelAnimationFrame(frame); frame=0;
                instance?.dispose(); instance=null;
            },
            sync() {
                if (ctrl.signal.aborted) return;
                const list = document.getElementById('cfm-worldinfo-right-list');
                if (!list?.isConnected) {instance?.dispose();instance=null;return;}
                if (instance?.list === list) {instance.update(gate.classification,gate.settings);return;}
                instance?.dispose();instance=null;
                if (loading) return;
                loading=import('./src/native-filter/cfm-worldbook-display.js').then(api=>{
                    if(ctrl.signal.aborted||cfmDisplayGate!==gate)return;
                    const current=document.getElementById('cfm-worldinfo-right-list');
                    if(current?.isConnected) instance=api.mountCfmWorldbookDisplay(current,{classification:gate.classification,settings:gate.settings,onListReplaced:schedule});
                }).catch(err=>console.warn('[WBO] CFM display:',err)).finally(()=>{loading=null;});
            },
        };
        function schedule() {if(!frame&&!ctrl.signal.aborted)frame=requestAnimationFrame(()=>{frame=0;gate.sync();});}
        // CFM builds and replaces its view in its own handlers. No observer is
        // installed before the list exists; enabled clicks check after the host turn.
        for(const event of ['click','focusin','pointerdown'])document.addEventListener(event,schedule,{capture:true,passive:true,signal:ctrl.signal});
        cfmDisplayGate=gate;
    }
    cfmDisplayGate.classification=classification;cfmDisplayGate.settings=settings;cfmDisplayGate.sync();
}

function syncNativeEnhancement(classification, settings, options = {}) {
    if (_disabled || !classification) return Promise.resolve(false);
    if (!nativeEnhanceGate) nativeEnhanceGate = createNativeEnhanceGate({
        loadNative: loadNativeFilterRuntime,
        mountStyles: signal => Promise.all([mountNativeDropdownStyles({ signal, version: STYLE_ASSET_VERSION, baseUrl: new URL('./', import.meta.url).href }),
            loadOptionalStyles(['styles/81-character-replace.css'], { signal })]).then(results => results.every(Boolean)),
        unmountStyles: () => { unmountNativeDropdownStyles(); unmountOptionalStyle('styles/81-character-replace.css'); },
        updateContext: syncNativeRuntimeContext,
        onError: error => console.warn('[WorldbookOrganizer] native dropdown enhancement:', error),
    });
    return nativeEnhanceGate.sync(classification, settings, { ...options, onUpstreamChanged: () => scheduleRefresh(380) });
}

function recomputeAndRender({ save = false, deferGlobal = false, backgroundCatchUp = false, skipNativeFilters = false } = {}, titleModeOnly = false) {
    if (_disabled) return;
    peekNativeFilterRuntime()?.invalidatePrimaryGlobalChange();
    _classificationInputs = null;
    const settings = getSettings();
    const characters = getCharactersInMemory();
    importProtectors?.characterBook.seedBaselineIfEmpty(characters);

    // Update lazy-load cache purely from already-loaded in-memory characters
    const { cached, changed } = updateCachedCharBindings(settings.cachedCharBindings, characters, {
        pruneDeleted: (settings.hasDoneInitialAutoScan || settings.autoScanNewCharacters === false) && characterListReady(characters),
    });
    if (changed) {
        settings.cachedCharBindings = cached;
        save = true;
    }

    const snapshot = {};
    const worldNames = getWorldNames(getDetachedWorldNames(), { snapshot });
    const worldNamesSet = new Set(worldNames);
    const avatar = getCurrentCharacterAvatar();
    // A rename can leave the count unchanged. Compare identities before replacing the snapshot.
    if (backgroundCatchUp && _classification && (avatar !== lastCharacterAvatar
        || _classification.byName.size !== worldNamesSet.size
        || worldNames.some(name => !_classification.byName.has(name)))) backgroundCatchUp = false;
    lastCharacterAvatar = avatar;
    peekNativeFilterRuntime()?.pruneDetachedWorldNames(worldNamesSet);
    // WHY: Never prune user groups/aliases/notes/presets when getWorldNames() fell back to a
    // partial DOM <select> before host modules finished populating; only prune on authoritative lists.
    if (isWorldListAuthoritative() && pruneStaleWorldbookSettings(settings, worldNamesSet)) {
        save = true;
    }
    const charLore = getCharLoreEntries();
    const powerUser = getPowerUserSettings();
    if (_initialized) syncImportProtectionListeners({ preload: true });
    const importedMovedCount = applyNewBookImportRules(settings, worldNames, characters, charLore);
    if (importedMovedCount > 0) save = true;

    _bindingMap = readBindings({
        characters,
        charLore,
        cachedCharBindings: settings.cachedCharBindings,
        worldNamesSet,
        includeExtraCharBooks: Boolean(settings.includeExtraCharBooks),
        includeEmbeddedNameMatch: Boolean(settings.includeEmbeddedNameMatch),
    });

    const personaMap = buildPersonaBindingIndex(powerUser);

    markManagerRenderRevision();
    _classification = classifyWorldbooks({
        worldNames,
        bindingMap: _bindingMap,
        personaMap,
        settings,
    });

    if (settings.activeFilterGroupId === SPECIAL_GROUPS.UNGROUPED && !_classification.ungroupedBooks.length) {
        settings.activeFilterGroupId = SPECIAL_GROUPS.DEFAULT;
        save = true;
    }
    if (snapshot.names && !skipNativeFilters) {
        try {
            snapshot.signature = classificationSignature(settings, charLore, powerUser);
            checkCharacterBindings(snapshot, characters, settings.cachedCharBindings);
            _classificationInputs = snapshot;
        } catch { /* Unsupported host data must fall back to a normal refresh. */ }
    }
    if (save) {
        clearTimeout(_deferredSaveTimer);
        if (deferGlobal) {
            _deferredSaveTimer = setTimeout(() => {
                _deferredSaveTimer = null;
                if (_initialized) saveSettings();
            }, 300);
        } else {
            _deferredSaveTimer = null;
            saveSettings();
        }
    }

    syncCfmWorldbookDisplay(_classification,settings);
    if (titleModeOnly) void syncNativeEnhancement(_classification, settings, { deferClosedEditor: true });
    else if (!skipNativeFilters || !isNativeDropdownEnhanceEnabled(settings) || !nativeEnhanceGate?.active) void syncNativeEnhancement(_classification, settings, { deferGlobal });
    renderEmbeddedPanel({ backgroundCatchUp });
    if (importedMovedCount > 0) showToast('success', `已按标题将 ${importedMovedCount} 本导入世界书归组`);

    if (settings.autoScanNewCharacters === false) cancelBackgroundScan();
    if (_manualScanRunning || _initialAutoScanRunning || _incrementalAutoScanRunning || settings.autoScanNewCharacters === false) return;
    if (globalThis.document?.hidden) return;
    if (settings.hasDoneInitialAutoScan) {
        scheduleIdleAutoScanCatchUp(settings, characters);
        return;
    }
    // Even a fully cached first snapshot can just be the first page of the host list.
    if (!characterListReady(characters)) return;
    const avatars = characters.map(ch => ch.avatar);
    _initialAutoScanRunning = true;
    _initialAutoScanTimer = setTimeout(async () => {
        _initialAutoScanTimer = null;
        try {
            if (!_initialized || _manualScanRunning || _incrementalAutoScanRunning) return;
            const latest = getSettings();
            const current = getCharactersInMemory();
            if (latest.autoScanNewCharacters === false || !characterListReady(current)) return;
            const pending = findUnscannedShallowCharacters(current, latest.cachedCharBindings);
            if (!pending.length) {
                if (avatars.length !== current.length || current.some((ch, i) => avatars[i] !== ch.avatar)) {
                    scheduleRefresh(120);
                    return;
                }
                latest.hasDoneInitialAutoScan = true;
                saveSettings();
            } else {
                const targets = pending.filter(t => !_autoScanAttemptedAvatars.has(t.avatar));
                if (!targets.length) return;
                const result = await startBackgroundScan(targets, true);
                if (!_initialized || result.cancelled || result.skipped) return;
                if (!latest.hasDoneInitialAutoScan) scheduleRefresh(120);
            }
            if (_classification?.charCount > 0 && latest.hideCharBooksByDefault) {
                showToast('info', `已自动识别并收纳 ${_classification.charCount} 本角色书，点「角色书」开关可随时查看`);
            }
        } catch {
            // A later host refresh or manual scan can resume from the last checkpoint.
        } finally {
            _initialAutoScanRunning = false;
        }
    }, 900);
}

/**
 * Ultra-lightweight fast-path when ONLY `showCharBooks` (and optional section promotion) changed:
 * reuses the existing in-memory `_classification` without rescanning characters or re-sorting 200+ books,
 * paints the open view first and moves background option work out of the tap frame.
 * @param {{ save?: boolean }} [opts]
 */
function applyCharToggleFastPath({ save = true } = {}) {
    if (!_classification) {
        recomputeAndRender({ save });
        return;
    }
    const settings = getSettings();
    const order = Array.isArray(settings.sectionOrder) ? settings.sectionOrder : _classification.sectionOrder;
    if (Array.isArray(order) && Array.isArray(_classification.orderedSections)) {
        const byId = new Map(_classification.orderedSections.map((s) => [s.id, s]));
        const reordered = [];
        for (const id of order) {
            const sec = byId.get(id);
            if (sec) {
                reordered.push(sec);
                byId.delete(id);
            }
        }
        for (const rest of byId.values()) reordered.push(rest);
        _classification.orderedSections = reordered;
        _classification.sectionOrder = [...order];
    }

    const checkbox = document.getElementById('wbo-mgr-show-char');
    if (checkbox) checkbox.checked = Boolean(settings.showCharBooks);
    if (_toggleFrame !== null) cancelAnimationFrame(_toggleFrame);
    clearTimeout(_toggleTimer);
    _toggleFrame = requestAnimationFrame(() => {
        _toggleFrame = null;
        if (!_initialized || _disabled || !_classification) return;
        if (document.getElementById('wbo-manager-overlay') || document.getElementById('wbo-gm-floating-overlay')) {
            renderEmbeddedPanel();
        }
        if (nativeEnhanceGate?.active) peekNativeFilterRuntime()?.refreshOpenWorldPicker(_classification, settings);
        _toggleTimer = setTimeout(() => {
            _toggleTimer = null;
            if (_initialized && !_disabled && _classification) {
                void syncNativeEnhancement(_classification, getSettings(), { deferGlobal: true });
            }
        }, 0);
    });

    if (save) {
        clearTimeout(_deferredSaveTimer);
        _deferredSaveTimer = setTimeout(() => {
            _deferredSaveTimer = null;
            if (_initialized) saveSettings();
        }, 120);
    }
}

function cancelPendingIdleRefresh() {
    if (_idleRefreshId !== null) {
        if (typeof globalThis.cancelIdleCallback === 'function') {
            try { globalThis.cancelIdleCallback(_idleRefreshId); } catch { /* ignore */ }
        }
        _idleRefreshId = null;
    }
}

/**
 * Debounced refresh triggered by character or worldbook mutation events.
 * @param {number} [delayMs=450]
 */
let _indicatorSyncFrame = null;
let _indicatorSyncTimer = null;

function cancelEmbeddedPanelIndicatorSync() {
    if (_indicatorSyncFrame !== null) {
        globalThis.cancelAnimationFrame?.(_indicatorSyncFrame);
        _indicatorSyncFrame = null;
    }
    if (_indicatorSyncTimer !== null) {
        clearTimeout(_indicatorSyncTimer);
        _indicatorSyncTimer = null;
    }
}

function scheduleEmbeddedPanelIndicatorSync() {
    if (_indicatorSyncFrame !== null || _indicatorSyncTimer !== null) return;
    const run = () => {
        _indicatorSyncFrame = null;
        _indicatorSyncTimer = null;
        if (!_initialized) return;
        syncEmbeddedPanelIndicators();
    };
    if (typeof globalThis.requestAnimationFrame === 'function') {
        _indicatorSyncFrame = globalThis.requestAnimationFrame(run);
    } else {
        _indicatorSyncTimer = setTimeout(run, 0);
    }
}

function scheduleRefresh(delayMs = 550) {
    peekNativeFilterRuntime()?.invalidatePrimaryGlobalChange();
    clearTimeout(_debounceTimer);
    cancelPendingIdleRefresh();
    _debounceTimer = setTimeout(() => {
        _debounceTimer = null;
        if (!_initialized) return;
        const run = () => {
            _idleRefreshId = null;
            if (!_initialized || scanForeground?.paused) return;
            recomputeAndRender({ save: false, deferGlobal: true });
        };
        if (delayMs <= 120 || typeof globalThis.requestIdleCallback !== 'function') {
            run();
        } else {
            let ran = false;
            const id = globalThis.requestIdleCallback(() => {
                ran = true;
                run();
            }, { timeout: 1200 });
            if (!ran) _idleRefreshId = id;
        }
    }, delayMs);
}

/**
 * Manual rescan requested by the user (only time fallback `/api/settings/get` is forced).
 */
async function performManualRescan() {
    _autoScanAttemptedAvatars.clear();
    await ensureWorldInfoModule();
    await syncFallbackSettingsData(true);
    recomputeAndRender({ save: true });
}

/**
 * Subscribe safely to host eventSource with cleanup tracking.
 * @param {any} eventSource
 * @param {string | undefined} eventName
 * @param {Function} handler
 */
function trackHostEvent(eventSource, eventName, handler) {
    if (!eventSource || !eventName || typeof eventSource.on !== 'function') return;
    eventSource.on(eventName, handler);
    _boundEvents.push({ event: eventName, handler });
}

/**
 * Register lightweight `/wbo` slash command when `SlashCommandParser` is available.
 */
function registerSlashCommands(ctx) {
    try {
        const { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } = ctx || {};
        if (!SlashCommandParser || !SlashCommand || !SlashCommandArgument || !ARGUMENT_TYPE) return;

        SlashCommandParser.addCommandObject(
            SlashCommand.fromProps({
                name: 'wbo',
                callback: async (_namedArgs, unnamedArgs) => {
                    if (_disabled) return '';
                    const action = String(unnamedArgs ?? '').trim().toLowerCase() || 'toggle';
                    const settings = getSettings();
                    if (action === 'show') {
                        // 总开关：显隐标志 + 两个下拉的排除列表一起改，别让图标和下拉框各说各话。
                        setCharBooksExcluded(settings, false);
                        settings.charGroupCollapsed = false;
                        promoteSectionToTop(settings, SPECIAL_GROUPS.CHARACTER);
                        recomputeAndRender({ save: true });
                        return 'shown';
                    }
                    if (action === 'hide') {
                        setCharBooksExcluded(settings, true);
                        if (settings.activeFilterGroupId === SPECIAL_GROUPS.CHARACTER) {
                            settings.activeFilterGroupId = SPECIAL_GROUPS.DEFAULT;
                        }
                        recomputeAndRender({ save: true });
                        return 'hidden';
                    }
                    if (action === 'rescan') {
                        await performManualRescan();
                        showToast('success', '已重新扫描角色书绑定');
                        return 'rescanned';
                    }
                    // toggle：显隐标志与两个下拉的排除列表一起翻。
                    setCharBooksExcluded(settings, Boolean(settings.showCharBooks));
                    if (settings.showCharBooks) {
                        settings.charGroupCollapsed = false;
                        promoteSectionToTop(settings, SPECIAL_GROUPS.CHARACTER);
                    } else if (settings.activeFilterGroupId === SPECIAL_GROUPS.CHARACTER) {
                        settings.activeFilterGroupId = SPECIAL_GROUPS.DEFAULT;
                    }
                    recomputeAndRender({ save: true });
                    return settings.showCharBooks ? 'shown' : 'hidden';
                },
                unnamedArgumentList: [
                    SlashCommandArgument.fromProps({
                        description: 'toggle | show | hide | rescan',
                        typeList: [ARGUMENT_TYPE.STRING],
                        isRequired: false,
                        enumList: ['toggle', 'show', 'hide', 'rescan'],
                    }),
                ],
                helpString: '切换角色书显隐或重新扫描绑定：/wbo [toggle|show|hide|rescan]',
            }),
        );
    } catch {
        // Non-fatal if host slash command API differs
    }
}

/**
 * Main idempotent initialization routine.
 */
async function init() {
    if (_initialized || _disabled) return;
    _initialized = true;
    try {
        setNativeScrollEnabled(true);
        // 根治 iOS / TauriTavern 上「整页向上漂移」：聚焦前记位置，失焦后 50ms 复位宿主滚动
        _disposeScrollGuard?.();
        _disposeScrollGuard = installHostScrollGuard();

        await waitForTauriReadyIfPresent();
        if (_disabled) {
            _initialized = false;
            return;
        }
        const ctx = getHostContext();
        if (!ctx) {
            _initialized = false;
            return;
        }

        const settings = getSettings();
        // Load unconditional layers before enabling native-only CSS.
        ensureFreshStylesheet();
        syncLiquidStyleSheets(settings.uiStyle === 'liquid');
        // 「角色书显隐」统一由排除列表推导（与小人图标、两个下拉框同一口径）。
        // 旧逻辑是"只要有任何一个默认排除组就一律隐藏角色书"，会出现
        // "角色书没被排除、图标却划掉"的自相矛盾。
        if (!syncCharBooksVisibilityFromExclusions(settings)
            && settings.activeFilterGroupId === SPECIAL_GROUPS.CHARACTER) {
            settings.activeFilterGroupId = SPECIAL_GROUPS.DEFAULT;
        }

        // Migrate legacy v1.4.0 localStorage API config into cross-device extensionSettings once
        if (migrateLegacyLocalApiConfig(settings)) {
            saveSettings();
        }

        // Load in-memory world-info & power-user modules once (with ST 1.14 fallbacks)
        await ensureWorldInfoModule();
        if (_disabled) {
            _initialized = false;
            return;
        }
        await ensurePowerUserModule();
        if (_disabled) {
            _initialized = false;
            return;
        }
        await syncFallbackSettingsData(false);
        if (_disabled) {
            _initialized = false;
            return;
        }

    bindPanelCallbacks({
        withManualScan,
        getState: () => ({
            autoScanProgress: _autoScanProgress,
            settings: getSettings(),
            bindingMap: _bindingMap,
            managerRenderRevision: getManagerRenderRevision(),
            classification: _classification || classifyWorldbooks({ worldNames: [], bindingMap: new Map(), settings: getSettings() }),
        }),
        onMutation: async ({ save = true, modeOnly = false, titleModeOnly = false, uiOnly = false, charToggleOnly = false, pinInPlaceOnly = false, catchupScan = false, quickActionsOnly = false, foldOnly = false } = {}) => {
            if (foldOnly) {
                if (save) {
                    clearTimeout(_deferredSaveTimer);
                    _deferredSaveTimer = setTimeout(() => {
                        _deferredSaveTimer = null;
                        if (_initialized) saveSettings();
                    }, 120);
                }
                return;
            }
            markManagerRenderRevision();
            syncCfmWorldbookDisplay(_classification,getSettings());
            peekNativeFilterRuntime()?.invalidatePrimaryGlobalChange();
            if (typeof document !== 'undefined' && document.documentElement) {
                const shape = getSettings()?.dropdownPillShape === 'pill' ? 'pill' : 'square';
                if (document.documentElement.dataset.wboPillShape !== shape) document.documentElement.dataset.wboPillShape = shape;
            }
            if (modeOnly) {
                if (_toggleFrame !== null) cancelAnimationFrame(_toggleFrame);
                clearTimeout(_toggleTimer);
                _toggleFrame = _toggleTimer = null;
                if (classificationInputsUnchanged()) {
                    clearTimeout(_deferredSaveTimer);
                    _deferredSaveTimer = null;
                    if (save) saveSettings();
                    await syncNativeEnhancement(_classification, getSettings(), { modeOnly: true });
                    return;
                }
            }
            if (uiOnly) {
                const settings = getSettings();
                if (!isNativeDropdownEnhanceEnabled(settings) || !nativeEnhanceGate?.active) await syncNativeEnhancement(_classification, settings);
                if (_autoScanSignal && getSettings().autoScanNewCharacters === false) cancelBackgroundScan();
                if (save) saveSettings();
                // 诊断上传地址是面包屑落盘的唯一开关（AGENTS §21），改完立刻生效。
                syncCrumbPersistence(getSettings());
                syncImportProtectionListeners({ preload: true });
                // 设置里可能刚开关了第三方脚本的适配（AGENTS §26）：脚本树缓存要立刻作废。
                invalidateScriptTreesCache();
                if (quickActionsOnly) {
                    syncNativeQuickActionsUi();
                }
                if (catchupScan) {
                    scheduleIdleAutoScanCatchUp(getSettings(), getCharactersInMemory());
                }
                return;
            }
            if (pinInPlaceOnly && _classification) {
                if (save) {
                    clearTimeout(_deferredSaveTimer);
                    _deferredSaveTimer = setTimeout(() => {
                        _deferredSaveTimer = null;
                        if (_initialized) saveSettings();
                    }, 120);
                }
                void syncNativeEnhancement(_classification, getSettings(), { deferGlobal: true });
                return;
            }
            if (charToggleOnly && _classification) {
                applyCharToggleFastPath({ save });
                return;
            }
            recomputeAndRender({ save }, titleModeOnly);
        },
        onRescan: performManualRescan,
        onEntryGroupingToggle: setEntryGroupingEnabled,
    });

    // Remove any legacy extension-drawer mount from earlier versions (settings now live in Group Manager)
    document.getElementById('wbo-extension-settings')?.remove();

    recomputeAndRender({ save: false });
    await nativeEnhanceGate?.ready;
    if (_disabled) return;
    scanForeground = bindForegroundResume(resumeScan, suspendScan);
    syncImportProtectionListeners({ preload: true });

    // The native enhancement gate owns native observers; main panel
    // keeps lightweight indicator events independently.

    document.addEventListener('change', noteNativeSelectionForManager, true);
    // Listen to native select changes so checkboxes & active indicators stay in sync
    // WITHOUT full DOM innerHTML rebuilds (preserves scroll position & IME state!)
    const $ = globalThis.jQuery;
    if ($) {
        _domWorldInfoChangeHandler = (ev) => {
            markManagerSelectionRevision();
            peekNativeFilterRuntime()?.notePrimaryGlobalChange(ev?.target);
            scheduleEmbeddedPanelIndicatorSync();
            // Active globals sit at the top of the editor picker, so invalidate its ordering.
            if (nativeEnhanceGate?.active) {
                peekNativeFilterRuntime()?.globalSelectionChangedForEditor();
                peekNativeFilterRuntime()?.scheduleMobileEditorTriggerPlacement();
            }
        };
        _domEditorChangeHandler = () => {
            markManagerSelectionRevision();
            peekNativeFilterRuntime()?.invalidatePrimaryGlobalChange();
            const sel = document.getElementById('world_editor_select');
            const selectedOpt = sel?.selectedOptions?.[0];
            const name = selectedOpt && selectedOpt.value !== '' ? (selectedOpt.textContent || '').trim() : null;
            if (nativeEnhanceGate?.active) {
                peekNativeFilterRuntime()?.setCurrentlyEditingWorld(name);
                peekNativeFilterRuntime()?.syncMobileEditorTriggerLabel();
            }
            syncEmbeddedPanelIndicators();
        };
        $(document).on('change.wbo', '#world_info', _domWorldInfoChangeHandler);
        $(document).on('change.wbo', '#world_editor_select', _domEditorChangeHandler);
    }

    // Subscribe to low-frequency character/worldbook events; turn-level Token snapshots are gated & deferred.
    const eventSource = ctx.eventSource;
    const et = ctx.eventTypes || ctx.event_types || {};

    const onCharOrWorldChanged = () => scheduleRefresh(700);
    const onCharStructureChanged = () => {
        importProtectors?.characterBook.syncBaseline(getCharactersInMemory());
        onCharOrWorldChanged();
    };
    trackHostEvent(eventSource, et.CHARACTER_EDITED, onCharOrWorldChanged);
    trackHostEvent(eventSource, et.CHARACTER_DELETED, onCharStructureChanged);
    trackHostEvent(eventSource, et.CHARACTER_RENAMED, onCharStructureChanged);
    trackHostEvent(eventSource, et.CHARACTER_DUPLICATED, onCharStructureChanged);
    trackHostEvent(eventSource, et.CHARACTER_IMPORTED, (importedArg) => {
        onCharOrWorldChanged();
        if (protectionEnabled()) void loadImportProtectors().then(api => api?.characterBook.handleCharacterImported(importedArg)).catch(console.warn);
    });
    trackHostEvent(eventSource, et.CHARACTER_PAGE_LOADED, () => {
        onCharOrWorldChanged();
        if (protectionEnabled()) void loadImportProtectors().then(api => api?.characterBook.handleCharacterListLoaded()).catch(console.warn);
    });
    trackHostEvent(eventSource, et.WORLDINFO_SETTINGS_UPDATED, () => {
        if (!isPureGlobalActivation()) scheduleRefresh(80);
    });
    // Token Inspector turn tracking: skip completely when disabled & closed; when enabled & closed,
    // stage only the latest 1 turn without calling getTokenCountAsync until the user opens the panel.
    const shouldTrackTurnTokens = () => isTokenInspectorOpen() || getSettings()?.showNativeTokenBtn !== false;
    const wiActivatedEvent = et.WORLD_INFO_ACTIVATED || et.WORLDINFO_ACTIVATED;
    if (wiActivatedEvent) {
        trackHostEvent(eventSource, wiActivatedEvent, (payload) => {
            if (!shouldTrackTurnTokens()) return;
            try {
                if (isTokenInspectorOpen()) recordLastActivatedWorldInfo(payload, Date.now(), getHostContext());
                else stageLastActivatedWorldInfo(payload, Date.now());
            } catch { /* ignore */ }
        });
    }
    if (et.CHAT_COMPLETION_PROMPT_READY) {
        trackHostEvent(eventSource, et.CHAT_COMPLETION_PROMPT_READY, (eventData) => {
            if (!shouldTrackTurnTokens()) return;
            if (isTokenInspectorOpen()) {
                void captureChatCompletionPromptReady(eventData, { ctx: getHostContext() }).catch(() => {});
            } else {
                stageChatCompletionPromptReady(eventData, Date.now());
            }
        });
    }
    if (et.MESSAGE_RECEIVED) {
        trackHostEvent(eventSource, et.MESSAGE_RECEIVED, (msgArg) => {
            if (!shouldTrackTurnTokens()) return;
            if (isTokenInspectorOpen()) {
                void captureMessageReceivedTokens(msgArg, { ctx: getHostContext() }).catch(() => {});
            } else {
                stageMessageReceivedTokens(msgArg, { ctx: getHostContext() });
            }
        });
    }

    // When user opens a character's hidden lorebook directly via the character card globe icon,
    // keep that book temporarily visible in `#world_editor_select`.
    trackHostEvent(eventSource, et.WORLDINFO_ENTRIES_LOADED, (worldName) => {
        peekNativeFilterRuntime()?.invalidatePrimaryGlobalChange();
        if (nativeEnhanceGate?.active && typeof worldName === 'string' && worldName.trim()) {
            const trimmed = worldName.trim();
            peekNativeFilterRuntime()?.setCurrentlyEditingWorld(trimmed);
            const editorEl = document.getElementById('world_editor_select');
            let present = false;
            if (editorEl && editorEl.options) {
                for (let i = 0; i < editorEl.options.length; i += 1) {
                    const opt = editorEl.options[i];
                    if ((opt.dataset?.wboRealName || opt.textContent?.trim() || '') === trimmed) {
                        present = true;
                        break;
                    }
                }
            }
            if (!present) scheduleRefresh(120);
            else peekNativeFilterRuntime()?.syncMobileEditorTriggerLabel();
        }
    });

    // Always rescan once APP_READY fires (in SillyTavern, `getCharacters()` finishes right before APP_READY!)
    if (typeof document !== 'undefined' && document.documentElement) {
        const shape = getSettings()?.dropdownPillShape === 'pill' ? 'pill' : 'square';
        if (document.documentElement.dataset.wboPillShape !== shape) document.documentElement.dataset.wboPillShape = shape;
    }
    trackHostEvent(eventSource, et.APP_READY, () => scheduleRefresh(120));
    trackHostEvent(eventSource, et.EXTENSION_SETTINGS_LOADED, () => scheduleRefresh(200));

    // When switching to a chat with a shallow character that just became unshallowed,
    // refresh in-memory cache once gently (no disk scan), and optionally auto-import
    // its missing embedded lorebook if user enabled that setting.
    trackHostEvent(eventSource, et.CHAT_CHANGED, () => {
        // Clear last-turn token snapshots on chat change (single listener keeps host count at 1).
        if (typeof clearLastTurnTokenSnapshots === 'function') clearLastTurnTokenSnapshots();
        scheduleRefresh(220);
        clearTimeout(_chatImportTimer);
        _chatImportTimer = null;
        const seq = ++_chatImportSeq;
        const curSettings = getSettings();
        if (curSettings.autoImportMissingCharBook) {
            _chatImportTimer = setTimeout(async () => {
                _chatImportTimer = null;
                if (_disabled || !_initialized || seq !== _chatImportSeq) return;
                const avatar = getCurrentCharacterAvatar();
                if (!avatar) return;
                try {
                    const res = await importEmbeddedWorldbookForCharacter(avatar, {
                        renameOnConflict: curSettings.protectWorldbookImportOverwrite !== false,
                        onlyWhenMissing: true,
                        settings: curSettings,
                    });
                    if (_disabled || !_initialized || seq !== _chatImportSeq) return;
                    if (getCurrentCharacterAvatar() !== avatar) return;
                    if (res.status === 'imported') {
                        showToast('info', `已自动导入角色内嵌世界书「${res.name}」并归入角色分组`);
                        recomputeAndRender({ save: true });
                    } else if (res.saved) {
                        showToast('warning', res.error || `已保存世界书「${res.name}」，但未能确认角色绑定，请检查当前绑定。`);
                        recomputeAndRender({ save: false });
                    }
                } catch (err) {
                    console.warn('[WorldbookOrganizer] CHAT_CHANGED auto-import failed:', err);
                }
            }, 900);
        }
    });

    // One-time gentle fallback if characters finished loading right after early init
    if (!characterListReady(getCharactersInMemory())) {
        let retries = 0;
        const waitCharsOnce = () => {
            _waitCharsTimer = null;
            if (!_initialized) return;
            if (characterListReady(getCharactersInMemory())) {
                recomputeAndRender({ save: false });
                return;
            }
            if (retries < 6) {
                retries += 1;
                _waitCharsTimer = setTimeout(waitCharsOnce, 700);
            }
        };
        _waitCharsTimer = setTimeout(waitCharsOnce, 700);
    }

    if (!_openPanelBridgeHandler && typeof window !== 'undefined') {
        _openPanelBridgeHandler = () => {
            openManagerModal();
        };
        window.addEventListener('wbo:open-panel', _openPanelBridgeHandler);
    }
    if (!_wegEntriesToggledHandler && typeof window !== 'undefined') {
        _wegEntriesToggledHandler = (ev) => {
            const worldName = String(ev?.detail?.worldName ?? '').trim();
            invalidatePreviewCache(worldName || null);
        };
        window.addEventListener('weg:entries-toggled', _wegEntriesToggledHandler);
        window.addEventListener('weg:entry-saved', _wegEntriesToggledHandler);
    }

    registerSlashCommands(ctx);
    // 条目分组只在用户真的开启时才加载整条子图（默认关闭 → 这里什么都不会 import）。
    if (isEntryGroupingEnabledSetting(settings)) {
        await ensureEntryGroupingGate({ sync: true });
        if (_disabled) return;
    }
        // 面包屑默认只进内存；只有用户**显式配了**诊断上传地址才允许落盘（AGENTS §12 / §21）。
        syncCrumbPersistence(settings);
        pushCrumb(`插件:启动 v${STYLE_ASSET_VERSION}`);
        noteStartupMark('ready');
    } catch (err) {
        _initialized = false;
        console.error('[WorldbookOrganizer] init failed:', err);
    }
}

/**
 * Cleanly remove all listeners, observers, and DOM mounts, restoring native selects.
 */
export function onDisable() {
    syncLiquidStyleSheets(false);
    _disabled = true;
    _classificationInputs = null;
    readBindings = createBindingReader();
    _bindingMap = new Map();
    ++_chatImportSeq;
    clearLastTurnTokenSnapshots();
    clearFavoriteStoreMemoryCache();
    // 面包屑落盘 + 手机判定缓存失效监听随扩展一起关掉（AGENTS §12 / §21）。
    setCrumbsPersistence(false);
    setDiagnosticCaptureEnabled(false);
    cleanupDownloadUrls();
    _disposeScrollGuard?.();
    _disposeScrollGuard = null;
    _bootCleanup?.();
    _bootCleanup = null;
    clearTimeout(_chatImportTimer);
    _chatImportTimer = null;
    clearTimeout(_waitCharsTimer);
    _waitCharsTimer = null;
    setNativeScrollEnabled(false);
    scanForeground?.dispose();
    scanForeground = null;
    globalThis.document?.removeEventListener?.('change', captureWorldbookImport, true);
    globalThis.document?.removeEventListener?.('drop', captureCharacterFileDrop, true);
    globalThis.document?.removeEventListener?.('change', noteNativeSelectionForManager, true);
    importCaptureActive = false;
    importProtectionGeneration++;
    importInterceptor.invalidate();
    importProtectors?.characterFile.dispose();
    importProtectors?.characterBook.dispose();
    importProtectors = importProtectorPromise = null;
    worldbookImports.clear();
    importsAwaitingCharacterScan.clear();
    if (_openPanelBridgeHandler && typeof window !== 'undefined') {
        window.removeEventListener('wbo:open-panel', _openPanelBridgeHandler);
        _openPanelBridgeHandler = null;
    }
    if (_wegEntriesToggledHandler && typeof window !== 'undefined') {
        window.removeEventListener('weg:entries-toggled', _wegEntriesToggledHandler);
        window.removeEventListener('weg:entry-saved', _wegEntriesToggledHandler);
        _wegEntriesToggledHandler = null;
    }
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
    cancelPendingIdleRefresh();
    cancelEmbeddedPanelIndicatorSync();
    clearTimeout(_deferredSaveTimer);
    _deferredSaveTimer = null;
    if (_toggleFrame !== null) cancelAnimationFrame(_toggleFrame);
    _toggleFrame = null;
    clearTimeout(_toggleTimer);
    _toggleTimer = null;
    clearTimeout(_initialAutoScanTimer);
    _initialAutoScanTimer = null;
    _initialAutoScanRunning = false;
    clearTimeout(_incrementalAutoScanTimer);
    _incrementalAutoScanTimer = null;
    if (_incrementalAutoScanIdleId !== null) {
        globalThis.cancelIdleCallback?.(_incrementalAutoScanIdleId);
        _incrementalAutoScanIdleId = null;
    }
    _incrementalAutoScanRunning = false;
    cancelBackgroundScan();
    _autoScanSignal = null;
    _autoScanTask = _autoScanProgress = null;
    _autoScanAttemptedAvatars.clear();

    const ctx = getHostContext();
    const eventSource = ctx?.eventSource;
    const off = typeof eventSource?.removeListener === 'function'
        ? eventSource.removeListener
        : (typeof eventSource?.off === 'function' ? eventSource.off : null);
    if (eventSource && off) {
        for (const { event, handler } of _boundEvents) {
            try {
                off.call(eventSource, event, handler);
            } catch {
                // Ignore
            }
        }
    }
    _boundEvents.length = 0;

    const $ = globalThis.jQuery;
    if ($) {
        $(document).off('.wbo');
    }
    _domWorldInfoChangeHandler = null;
    _domEditorChangeHandler = null;

    if (_entryGroupingGate) _entryGroupingGate.dispose();
    else getEntryGroupingApi()?.lifecycle?.stopEntryGrouping?.();
    _entryGroupingGate = null;
    try {
        cfmDisplayGate?.dispose(); cfmDisplayGate=null;
        nativeEnhanceGate?.dispose();
        nativeEnhanceGate = null;
        peekNativeFilterRuntime()?.teardownNativeFilters();
        teardownPanels();
        unmountAllOptionalStyles();
    } finally {
        // Closing the last modal may itself call isLowMemMobile().
        disposePhoneLike();
    }
    const assetRoot = new URL('./', import.meta.url).href;
    document.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
        if (link.href.startsWith(assetRoot)) link.remove();
    });
    _initialized = false;
}

export const onClean = onDisable;

// Schedule deferred boot cleanly on both SillyTavern (1.14–1.19+) and TauriTavern
function boot() {
    // 静态 import 图的代价在这里结束（模块体已全部求值），和 init 完成一起进诊断：真机上看这两个数。
    noteStartupMark('boot');
    const timers = new Set();
    let idle = null;
    const later = (fn, delay) => {
        const id = setTimeout(() => {
            timers.delete(id);
            if (!_disabled) fn();
        }, delay);
        timers.add(id);
    };
    const start = () => {
        if (_disabled) return;
        if (typeof globalThis.requestIdleCallback === 'function') {
            if (idle !== null) return;
            idle = globalThis.requestIdleCallback(() => { idle = null; void init(); }, { timeout: 1500 });
        } else {
            later(() => { void init(); }, 250);
        }
    };

    const ctx = getHostContext();
    const eventSource = ctx?.eventSource;
    const et = ctx?.eventTypes || ctx?.event_types;

    _bootCleanup = () => {
        for (const id of timers) clearTimeout(id);
        timers.clear();
        if (idle !== null) globalThis.cancelIdleCallback?.(idle);
        idle = null;
        document.removeEventListener('DOMContentLoaded', start);
        const off = eventSource?.removeListener || eventSource?.off;
        if (et?.APP_READY && typeof off === 'function') off.call(eventSource, et.APP_READY, start);
    };

    if (eventSource && et?.APP_READY) {
        eventSource.once(et.APP_READY, start);
    }

    if (typeof globalThis.jQuery === 'function') {
        globalThis.jQuery(() => {
            // Fallback if APP_READY already fired before deferred extension activation
            if (!_disabled) later(start, 400);
        });
    } else if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
}

boot();
