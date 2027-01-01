/**
 * Worldbook Organizer — Dual-host adapter for SillyTavern & TauriTavern.
 *
 * Performance & safety rules:
 * - Zero polling, zero periodic disk scanning.
 * - Reads live in-memory state first (`SillyTavern.getContext()` and cached
 *   `/scripts/world-info.js` exports), falling back to a single cached
 *   `/api/settings/get` only when needed.
 * - Direct `/api/worldinfo/get` reads happen ONLY on demand (preview, clues, search,
 *   or rename) without polluting SillyTavern's persistent `worldInfoCache`.
 */

import {
    MODULE_NAME,
    charaFileName,
    computeReorderedEntries,
    createNewRawWorldEntry,
    deepClone,
    extractEntryListItems,
    extractSingleEntryForEdit,
    isPotentiallySensitiveTitle,
    mergeEntryPatchOntoRaw,
    migrateSettingsOnWorldRename,
    normalizeSettings,
    normalizeSuffixOptionsFromSettings,
    parseOptionalFiniteNumber,
    resolveEntryDisplayIndex,
    resolveUniqueWorldbookName,
    searchEntriesInPayload,
    sortEntryListItems,
    updateCachedCharBindings,
} from './core.js';
import { resolveEntryByUid } from './core/entries.js';
import { isInternalPluginWorldbook } from './core/entry-favorites.js';
import { recordDiagnosticCrumb as pushCrumb } from './core/diag-proxy.js';
import { isLowMemMobile, isPhoneLike } from './core/env.js';
import { migratePrimaryWorldbookBindings } from './host-worldbook-rename.js';
import { hasUniqueExactWorldbookName } from './dedup-card-safety.js';
import { validateWorldbookFileName } from './core/worldbook-name.js';
import { shouldSuppressDuplicateToast } from './toast-dedup.js';
import { getChronoToastHandler, showChronoToast } from './interaction-primitives.js';
import { hashText64 } from './core/stitch-text.js';
import { isEntryGroupingEnabledSetting } from './entry-groups/loader.js';

const CUSTOM_API_STORAGE_KEY = 'wbo_custom_api_v1';

let _worldInfoModule = null;
let _worldInfoModuleTried = false;
let _powerUserModule = null;
let _powerUserModuleTried = false;
let _tokenizersModule = null;
let _tokenizersModuleTried = false;
let _cachedSettingsCharLore = null;
let _cachedSettingsWorldNames = null;
/** @type {Array<{ oldName: string, newName: string }>} */
const _pendingRenamedEvents = [];
const _pendingCharacterWorldbookBindings = new Map();

function withCharacterWorldbookBindingLock(avatar, fn) {
    const key = String(avatar ?? '').trim();
    if (!key) return Promise.resolve().then(fn);
    const prev = _pendingCharacterWorldbookBindings.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = prev.catch(() => {}).then(() => gate);
    _pendingCharacterWorldbookBindings.set(key, tail);
    return prev.catch(() => {}).then(async () => {
        try {
            return await fn();
        } finally {
            release();
            if (_pendingCharacterWorldbookBindings.get(key) === tail) {
                _pendingCharacterWorldbookBindings.delete(key);
            }
        }
    });
}

function findCaseInsensitiveName(name, names) {
    const target = String(name ?? '').trim().toLowerCase();
    if (!target || !names) return '';
    for (const candidate of names) {
        const clean = String(candidate ?? '').trim();
        if (clean && clean.toLowerCase() === target) return clean;
    }
    return '';
}

function deleteWorldInfoCacheEntry(cache, name) {
    if (!cache || !name) return;
    if (typeof cache.delete === 'function') {
        cache.delete(name);
    } else if (typeof cache === 'object' && Object.hasOwn(cache, name)) {
        delete cache[name];
    }
}

/**
 * Return SillyTavern / TauriTavern global context safely.
 * @returns {any | null}
 */
export function getHostContext() {
    try {
        return globalThis.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

/**
 * Detect whether the extension is running inside TauriTavern.
 * @returns {boolean}
 */
export function isTauriTavern() {
    return Boolean(globalThis.__TAURITAVERN__ || globalThis.__TAURI_RUNNING__);
}

/**
 * Wait for TauriTavern host readiness if present (no-op on standard SillyTavern).
 */
export async function waitForTauriReadyIfPresent() {
    const readyPromise =
        globalThis.__TAURITAVERN__?.ready ??
        globalThis.__TAURITAVERN_MAIN_READY__ ??
        null;
    if (readyPromise && typeof readyPromise.then === 'function') {
        try {
            await readyPromise;
        } catch {
            // Do not block fallback initialization
        }
    }
}

/**
 * Lazily import `/scripts/world-info.js` once to read in-memory `world_info.charLore`
 * and `selected_world_info` without hitting disk or network.
 * Works identically in both SillyTavern and TauriTavern.
 */
export async function ensureWorldInfoModule() {
    if (_worldInfoModuleTried) return _worldInfoModule;
    _worldInfoModuleTried = true;
    try {
        const url = new URL('/scripts/world-info.js', globalThis.location.href).href;
        _worldInfoModule = await import(/* @vite-ignore */ url);
    } catch {
        _worldInfoModule = null;
    }
    return _worldInfoModule;
}

/**
 * ST 1.14 fallback: load `/scripts/power-user.js` once if `getContext().powerUserSettings`
 * is not exposed on older SillyTavern versions.
 */
export async function ensurePowerUserModule() {
    if (_powerUserModuleTried) return _powerUserModule;
    _powerUserModuleTried = true;
    if (getHostContext()?.powerUserSettings) return null;
    try {
        const url = new URL('/scripts/power-user.js', globalThis.location.href).href;
        _powerUserModule = await import(/* @vite-ignore */ url);
    } catch {
        _powerUserModule = null;
    }
    return _powerUserModule;
}

/**
 * Lazily import /scripts/tokenizers.js once on demand when getContext() does not expose
 * getTokenCountAsync / getTokenCount. Safe in Node/unit tests and older hosts.
 */
export async function ensureTokenizersModule() {
    if (_tokenizersModuleTried) return _tokenizersModule;
    _tokenizersModuleTried = true;
    const ctx = getHostContext();
    if (typeof ctx?.getTokenCountAsync === 'function' || typeof ctx?.getTokenCount === 'function') {
        return null;
    }
    try {
        if (typeof globalThis.location?.href !== 'string') return null;
        const url = new URL('/scripts/tokenizers.js', globalThis.location.href).href;
        _tokenizersModule = await import(/* @vite-ignore */ url);
    } catch {
        _tokenizersModule = null;
    }
    return _tokenizersModule;
}

/**
 * Build request headers compatible with ST 1.14–1.19+ and TauriTavern.
 */
function buildRequestHeaders() {
    const ctx = getHostContext();
    if (typeof ctx?.getRequestHeaders === 'function') {
        return ctx.getRequestHeaders();
    }
    return { 'Content-Type': 'application/json' };
}

/**
 * Read and normalize persisted extension settings in place.
 * @returns {Record<string, any>}
 */
export function getSettings() {
    const ctx = getHostContext();
    if (!ctx?.extensionSettings) {
        return normalizeSettings(null);
    }
    if (!ctx.extensionSettings[MODULE_NAME]) {
        ctx.extensionSettings[MODULE_NAME] = normalizeSettings(null);
    } else {
        const normalized = normalizeSettings(ctx.extensionSettings[MODULE_NAME]);
        Object.assign(ctx.extensionSettings[MODULE_NAME], normalized);
    }
    return ctx.extensionSettings[MODULE_NAME];
}

/**
 * Disk-truth worldbook names for conflict checks inside a write lock. Falls back to the
 * in-memory snapshot only when the host exposes neither list nor settings truth.
 */
export async function fetchLatestWorldbookNamesForConflict() {
    const postJson = async (path) => {
        try {
            const res = await fetch(path, { method: 'POST', headers: buildRequestHeaders(), body: '{}' });
            return res.ok ? await res.json() : null;
        } catch {
            return null;
        }
    };
    let diskNames = null;
    const catalog = await postJson('/api/worldinfo/list');
    if (Array.isArray(catalog) && catalog.every((book) => typeof book?.file_id === 'string')) {
        diskNames = catalog.map((book) => book.file_id);
    }
    if (!Array.isArray(diskNames)) {
        const payload = await postJson('/api/settings/get');
        if (Array.isArray(payload?.world_names)) diskNames = payload.world_names;
    }
    if (!Array.isArray(diskNames)) return null;
    return [...new Set([...getWorldNames(), ...diskNames].map((name) => String(name ?? '').trim()).filter(Boolean))];
}

/** Group metadata for one worldbook when the entry-grouping feature is enabled. */
export function getWorldbookEntryGroupConfig(worldName) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return null;
    if (!isEntryGroupingEnabledSetting(getSettings())) return null;
    const ctx = getHostContext();
    const ext = ctx?.extensionSettings || globalThis.extension_settings || null;
    const bookCfg = ext?.worldbook_entry_groups?.books?.[clean];
    if (!bookCfg || !Array.isArray(bookCfg.groups) || bookCfg.groups.length === 0) return null;
    const groups = bookCfg.groups
        .filter((g) => g && g.id && g.name)
        .map((g) => ({ id: String(g.id), name: String(g.name) }));
    if (groups.length === 0) return null;
    const assignments = bookCfg.assignments && typeof bookCfg.assignments === 'object'
        ? { ...bookCfg.assignments }
        : {};
    return { groups, assignments };
}

/**
 * Emit a decoupled browser CustomEvent so companion extensions can react
 * without creating any module import coupling.
 * @param {string} type
 * @param {Record<string, any>} detail
 */
const pendingSettingsReasons = new Map();
let settingsBroadcastQueued = false;

function dispatchBridgeEvent(type, detail) {
    try {
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent(type, { detail }));
        }
    } catch { /* Nonvisual adapters have no bridge. */ }
}

// Each distinct reason still reaches its existing listeners with the original
// detail contract. A burst of saves broadcasts once; host memory/write ordering
// is unchanged. Explicit callers may flush before an immediate external read.
export function flushSettingsUpdatedBroadcast() {
    settingsBroadcastQueued = false;
    const details = [...pendingSettingsReasons.values()];
    pendingSettingsReasons.clear();
    for (const detail of details) dispatchBridgeEvent('wbo:settings-updated', detail);
}

export function emitBridgeEvent(type, detail) {
    if (type !== 'wbo:settings-updated') return dispatchBridgeEvent(type, detail);
    const reason = detail?.reason ?? '';
    pendingSettingsReasons.set(reason, detail);
    if (settingsBroadcastQueued) return;
    settingsBroadcastQueued = true;
    queueMicrotask(() => { if (settingsBroadcastQueued) flushSettingsUpdatedBroadcast(); });
}

/**
 * Persist extension settings via host debounced saver.
 */
export function saveSettings() {
    const ctx = getHostContext();
    if (typeof ctx?.saveSettingsDebounced === 'function') {
        ctx.saveSettingsDebounced();
    }
    emitBridgeEvent('wbo:settings-updated', { reason: 'save' });
}

/**
 * Fetch `/api/settings/get` ONLY as fallback when in-memory `world-info.js`
 * exports are unavailable or when the user explicitly clicks "Rescan".
 * @param {boolean} [force=false]
 */
export async function syncFallbackSettingsData(force = false) {
    // When live SillyTavern `world-info.js` exports are already loaded in memory,
    // NEVER re-download & JSON-parse the entire multi-MB `/api/settings/get` payload!
    if (_worldInfoModule?.world_info && Array.isArray(_worldInfoModule?.world_names)) {
        return;
    }
    if (!force && _cachedSettingsCharLore !== null) {
        return;
    }

    const ctx = getHostContext();
    try {
        const headers = typeof ctx?.getRequestHeaders === 'function'
            ? ctx.getRequestHeaders()
            : { 'Content-Type': 'application/json' };
        const res = await fetch('/api/settings/get', {
            method: 'POST',
            headers,
            body: JSON.stringify({}),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data?.world_names)) {
            _cachedSettingsWorldNames = data.world_names.filter(Boolean);
        }
        let parsedSettings = data?.settings;
        if (typeof parsedSettings === 'string') {
            try {
                parsedSettings = JSON.parse(parsedSettings);
            } catch {
                parsedSettings = null;
            }
        }
        const charLore =
            parsedSettings?.world_info?.charLore ||
            parsedSettings?.world_info_settings?.world_info?.charLore ||
            data?.world_info?.charLore;
        _cachedSettingsCharLore = Array.isArray(charLore) ? charLore : [];
    } catch {
        if (_cachedSettingsCharLore === null) _cachedSettingsCharLore = [];
    }
}

/**
 * Return all characters currently in host memory (zero disk reads).
 * @returns {Array<any>}
 */
export function getCharactersInMemory() {
    const ctx = getHostContext();
    return Array.isArray(ctx?.characters) ? ctx.characters : [];
}

/**
 * Return current active character avatar if in a single-character chat, else null.
 * @returns {string | null}
 */
export function getCurrentCharacterAvatar() {
    const ctx = getHostContext();
    if (!ctx || ctx.groupId) return null;
    const chid = ctx.characterId;
    if (chid === undefined || chid === null || chid === '') return null;
    const ch = ctx.characters?.[Number(chid)];
    return ch?.avatar ? String(ch.avatar) : null;
}

/**
 * Return in-memory `powerUserSettings` (compatible with ST 1.14–1.19+ and TauriTavern).
 * @returns {Record<string, any> | null}
 */
export function getPowerUserSettings() {
    return getHostContext()?.powerUserSettings || _powerUserModule?.power_user || null;
}

/**
 * Return `world_info.charLore` entries from memory (or cached fallback).
 * @returns {Array<{ name: string, extraBooks?: string[] }>}
 */
export function getCharLoreEntries() {
    if (Array.isArray(_worldInfoModule?.world_info?.charLore)) {
        return _worldInfoModule.world_info.charLore;
    }
    return Array.isArray(_cachedSettingsCharLore) ? _cachedSettingsCharLore : [];
}

let _lastWorldListAuthoritative = false;

/**
 * Whether the most recent `getWorldNames()` call came from an authoritative host source
 * (`ctx.getWorldInfoNames()` or `worldInfoModule.world_names`) rather than a partial DOM fallback.
 * @returns {boolean}
 */
export function isWorldListAuthoritative() {
    return _lastWorldListAuthoritative;
}

// Preserve host order (including internal books) for native option indices.
// The returned array belongs to the host and may be mutated in place.
export function readAuthoritativeWorldNames() {
    const ctx = getHostContext();
    const names = typeof ctx?.getWorldInfoNames === 'function' ? ctx.getWorldInfoNames() : null;
    if (Array.isArray(names) && names.length) return names;
    const fallback = _worldInfoModule?.world_names;
    return Array.isArray(fallback) && fallback.length ? fallback : null;
}

/**
 * Return the authoritative list of worldbook names purely from memory/DOM.
 * @param {string[]} [extraKnownNames=[]]
 * @returns {string[]}
 */
export function getWorldNames(extraKnownNames = [], { includeInternal = false, snapshot } = {}) {
    const source = readAuthoritativeWorldNames();
    if (snapshot) snapshot.names = source?.slice() ?? null;
    const hasAuthoritativeHostList = Boolean(source);
    let names = source || [];
    if (!hasAuthoritativeHostList && Array.isArray(_cachedSettingsWorldNames) && _cachedSettingsWorldNames.length > 0) {
        names = _cachedSettingsWorldNames;
    }
    _lastWorldListAuthoritative = hasAuthoritativeHostList;

    // Only merge `extraKnownNames` (detached DOM options) when host modules are unavailable;
    // when authoritative `world_names` is loaded, NEVER resurrect deleted books from detached maps!
    const sourceList = hasAuthoritativeHostList ? names : [...names, ...extraKnownNames];
    const merged = [];
    const seen = new Set();
    for (const item of sourceList) {
        const clean = String(item ?? '').trim();
        if (clean && (includeInternal || !isInternalPluginWorldbook(clean)) && !seen.has(clean)) {
            seen.add(clean);
            merged.push(clean);
        }
    }

    // Last-resort DOM fallback if host modules haven't populated yet
    if (merged.length === 0 && typeof document !== 'undefined') {
        const sel = document.getElementById('world_editor_select') || document.getElementById('world_info');
        if (sel) {
            sel.querySelectorAll('option').forEach((opt) => {
                const v = opt.value;
                const t = (opt.textContent || '').trim();
                if (v !== '' && t && (includeInternal || !isInternalPluginWorldbook(t)) && !seen.has(t)) {
                    seen.add(t);
                    merged.push(t);
                }
            });
        }
    }

    return merged;
}

/**
 * Return the Set of currently active global worldbooks.
 * Prefers live `#world_info option:checked` in DOM because it updates synchronously
 * on toggle while upstream `selected_world_info` updates asynchronously.
 * @returns {Set<string>}
 */
export function getActiveGlobalWorldSet() {
    if (typeof document !== 'undefined') {
        const sel = document.getElementById('world_info');
        if (sel) {
            const active = new Set();
            const selected = sel.selectedOptions ?? sel.querySelectorAll('option:checked');
            for (const opt of selected) {
                const t = (opt.textContent || '').trim();
                if (opt.value !== '' && t && !isInternalPluginWorldbook(t)) active.add(t);
            }
            return active;
        }
    }
    if (Array.isArray(_worldInfoModule?.selected_world_info)) {
        return new Set(_worldInfoModule.selected_world_info.filter((n) => !isInternalPluginWorldbook(n)));
    }
    return new Set();
}

/**
 * Return the worldbook currently open in the native editor, if any.
 * @returns {string | null}
 */
export function getCurrentEditorWorldName() {
    const sel = document.getElementById('world_editor_select');
    if (!sel) return null;
    const selectedOpt = sel.selectedOptions?.[0];
    if (!selectedOpt || selectedOpt.value === '') return null;
    return (selectedOpt.textContent || '').trim() || null;
}

/**
 * On-demand preview of a single worldbook's entries for in-modal inspection.
 * NEVER called automatically in the background; reads only when the user clicks to expand a book.
 *
 * @param {string} worldName
 * @param {{ forComparison?: boolean }} [options]
 * @returns {Promise<{ total: number, enabledCount: number, entries: Array<{ uid: string, title: string, keys: string[], content: string, disabled: boolean, constant: boolean }> }>}
 */
export async function fetchWorldbookPreviewEntries(worldName, { forComparison = false } = {}) {
    const data = await fetchWorldInfoUncached(worldName);
    const entriesObj = data?.entries;
    if (!entriesObj || typeof entriesObj !== 'object') {
        if (forComparison) throw new Error(`读不到世界书「${worldName}」`);
        return { total: 0, enabledCount: 0, entries: [] };
    }
    const dispVal = (e) =>
        parseOptionalFiniteNumber(e?.displayIndex)
        ?? parseOptionalFiniteNumber(e?.extensions?.display_index)
        ?? parseOptionalFiniteNumber(e?.order)
        ?? parseOptionalFiniteNumber(e?.uid)
        ?? 0;
    const list = Object.values(entriesObj)
        .filter((e) => e && typeof e === 'object')
        .sort((a, b) => dispVal(a) - dispVal(b))
        .map((e, idx) => {
            const keys = Array.isArray(e.key)
                ? e.key.map((k) => String(k || '').trim()).filter(Boolean)
                : [];
            const rawContent = String(e.content ?? '');
            const content = forComparison ? rawContent : rawContent.trim();
            return {
                uid: String(e.uid ?? idx),
                title: String(e.comment || '').trim() || keys.slice(0, 2).join(' / ') || `条目 #${idx + 1}`,
                keys: keys.slice(0, 6),
                content,
                disabled: Boolean(e.disable),
                constant: Boolean(e.constant),
            };
        });
    const enabledCount = list.filter((x) => !x.disabled).length;
    return { total: list.length, enabledCount, entries: list };
}

/**
 * Sync SillyTavern's `worldInfoCache` ONLY if `worldName` is already present in cache.
 * Never populates `worldInfoCache` for uncached books (prevents TT iOS memory bloat).
 * @param {string} worldName
 * @param {any} updatedPayload
 * @returns {Promise<boolean>}
 */
export async function syncWorldInfoCacheIfPresent(worldName, updatedPayload) {
    await ensureWorldInfoModule();
    const cache = _worldInfoModule?.worldInfoCache;
    let updated = false;
    if (cache && typeof cache.has === 'function' && typeof cache.set === 'function') {
        if (cache.has(worldName)) {
            cache.set(worldName, deepClone(updatedPayload));
            updated = true;
        }
    } else if (cache && typeof cache === 'object' && !(cache instanceof Map) && Object.hasOwn(cache, worldName)) {
        cache[worldName] = deepClone(updatedPayload);
        updated = true;
    }

    if (updated && getCurrentEditorWorldName() === worldName && typeof _worldInfoModule?.reloadEditor === 'function') {
        try {
            _worldInfoModule.reloadEditor(worldName);
        } catch {
            // Non-fatal
        }
    }
    return updated;
}

/**
 * Load lightweight entry list metadata for a single worldbook via uncached `/api/worldinfo/get`.
 * @param {string} worldName
 */
export async function fetchWorldbookEntryList(worldName) {
    let data = await fetchWorldInfoUncached(worldName);
    if (!data || typeof data !== 'object') {
        return { ok: false, total: 0, enabledCount: 0, items: [], error: `无法读取世界书「${worldName}」` };
    }
    const projected = extractEntryListItems(data);
    data = null;
    return { ok: true, ...projected };
}

/**
 * Search full entry bodies + titles + keys of a single worldbook on demand via uncached
 * `/api/worldinfo/get`, immediately releasing the full payload for GC and returning only matched UIDs.
 * @param {string} worldName
 * @param {string} query
 * @returns {Promise<Set<string>>}
 */
export async function fetchWorldbookEntryContentMatchedUids(worldName, query) {
    const cleanQ = String(query ?? '').trim();
    if (!cleanQ) return new Set();
    let data = await fetchWorldInfoUncached(worldName);
    if (!data || typeof data !== 'object') {
        return new Set();
    }
    const res = searchEntriesInPayload(data, cleanQ, {
        searchTitleAndKeys: true,
        searchContent: true,
        includeDisabled: true,
        splitSpaces: false,
        maxHitsPerBook: 10000,
    });
    data = null;
    return new Set((res.hits || []).map((h) => String(h.uid)));
}

/**
 * Load editable fields for a single entry on demand via uncached `/api/worldinfo/get`.
 * @param {string} worldName
 * @param {string | number} uid
 */
export async function fetchSingleWorldbookEntry(worldName, uid) {
    let data = await fetchWorldInfoUncached(worldName);
    if (!data || typeof data !== 'object') {
        return { ok: false, entry: null, error: `无法读取世界书「${worldName}」` };
    }
    const entry = extractSingleEntryForEdit(data, uid);
    data = null;
    if (!entry) {
        return { ok: false, entry: null, error: '未找到对应条目（可能已被外部删除）' };
    }
    return { ok: true, entry };
}

/**
 * Save changes to a single worldbook entry cleanly:
 * 1. Fetches full original JSON via uncached `/api/worldinfo/get`.
 * 2. Locates original `rawEntry` by `uid` and shallow-merges edited fields onto it
 *    (100% lossless for all undisplayed native/extension fields).
 * 3. Writes via `/api/worldinfo/edit` and updates `worldInfoCache` ONLY if already cached.
 *
 * @param {string} worldName
 * @param {string | number} uid
 * @param {Record<string, any>} patch
 */
/**
 * Per-worldbook write serialization queue.
 * WHY: Direct worldbook entry mutations perform read-modify-write over the full JSON payload.
 * Serializing per worldbook prevents rapid consecutive toggles/edits from overwriting each other.
 * @type {Map<string, Promise<any>>}
 */
const _worldbookWriteLocks = new Map();

/**
 * Run an async read-modify-write task sequentially for a given worldbook name.
 * @template T
 * @param {string} worldName
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
export function withWorldbookWriteLock(worldName, task) {
    const key = String(worldName ?? '').trim().toLowerCase();
    if (!key) return Promise.resolve().then(task);
    const prev = _worldbookWriteLocks.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(task);
    const tail = run.catch(() => {}).finally(() => {
        if (_worldbookWriteLocks.get(key) === tail) _worldbookWriteLocks.delete(key);
    });
    _worldbookWriteLocks.set(key, tail);
    return run;
}

export async function saveWorldbookEntryPatch(worldName, uid, patch) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return { ok: false, error: '世界书名称为空' };
    return withWorldbookWriteLock(clean, () => _saveWorldbookEntryPatchUnlocked(clean, uid, patch));
}

async function _saveWorldbookEntryPatchUnlocked(clean, uid, patch) {

    let data = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
    if (!data || typeof data !== 'object' || !data.entries || typeof data.entries !== 'object') {
        return { ok: false, error: `无法读取世界书「${clean}」` };
    }

    const targetUid = String(uid).trim();
    const lookup = resolveEntryByUid(data.entries, targetUid);
    const entryKey = lookup.key;
    if (lookup.ambiguous) {
        data = null;
        return { ok: false, error: '条目 UID 重复，无法安全保存' };
    }
    if (entryKey === null) {
        data = null;
        return { ok: false, error: '未找到对应条目（可能已被删除）' };
    }

    const mergedEntry = mergeEntryPatchOntoRaw(data.entries[entryKey], patch);
    data.entries[entryKey] = mergedEntry;

    try {
        const res = await fetch('/api/worldinfo/edit', {
            method: 'POST',
            headers: buildRequestHeaders(),
            body: JSON.stringify({ name: clean, data }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
        data = null;
        return { ok: false, error: `保存条目失败：${err?.message || err}` };
    }

    await syncWorldInfoCacheIfPresent(clean, data);
    const ctx = getHostContext();
    const et = ctx?.eventTypes || ctx?.event_types || {};
    if (ctx?.eventSource?.emit && et.WORLDINFO_UPDATED) {
        try { await ctx.eventSource.emit(et.WORLDINFO_UPDATED, clean, data); } catch { /* ignore */ }
    }
    emitBridgeEvent('wbo:entries-updated', { worldName: clean });

    const savedEntry = extractSingleEntryForEdit({ entries: { [entryKey]: mergedEntry } }, targetUid);
    data = null;
    return { ok: true, entry: savedEntry };
}

/**
 * Create a new entry in a worldbook via uncached `/api/worldinfo/get` -> `/api/worldinfo/edit`.
 * @param {string} worldName
 * @param {Record<string, any>} [initialFields={}]
 */
export async function createWorldbookEntryDirect(worldName, initialFields = {}) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return { ok: false, error: '世界书名称为空' };
    return withWorldbookWriteLock(clean, () => _createWorldbookEntryDirectUnlocked(clean, initialFields));
}

async function _createWorldbookEntryDirectUnlocked(clean, initialFields = {}) {

    let data = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
    if (!data || typeof data !== 'object' || !data.entries || typeof data.entries !== 'object') {
        return { ok: false, error: `无法读取世界书「${clean}」` };
    }

    const newEntry = createNewRawWorldEntry(data.entries, initialFields);
    const uidKey = String(newEntry.uid);
    data.entries[uidKey] = newEntry;

    try {
        const res = await fetch('/api/worldinfo/edit', {
            method: 'POST',
            headers: buildRequestHeaders(),
            body: JSON.stringify({ name: clean, data }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
        data = null;
        return { ok: false, error: `创建条目失败：${err?.message || err}` };
    }

    await syncWorldInfoCacheIfPresent(clean, data);
    const ctx = getHostContext();
    const et = ctx?.eventTypes || ctx?.event_types || {};
    if (ctx?.eventSource?.emit && et.WORLDINFO_UPDATED) {
        try { await ctx.eventSource.emit(et.WORLDINFO_UPDATED, clean, data); } catch { /* ignore */ }
    }
    emitBridgeEvent('wbo:entries-updated', { worldName: clean });

    const createdEntry = extractSingleEntryForEdit({ entries: { [uidKey]: newEntry } }, uidKey);
    data = null;
    return { ok: true, uid: uidKey, entry: createdEntry };
}

/**
 * Delete an entry by UID from a worldbook via uncached `/api/worldinfo/get` -> `/api/worldinfo/edit`.
 * @param {string} worldName
 * @param {string | number} uid
 */
export async function deleteWorldbookEntryDirect(worldName, uid) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return { ok: false, error: '世界书名称为空' };
    if (uid === null || uid === undefined || String(uid).trim() === '') {
        return { ok: false, error: '条目 UID 为空' };
    }
    return withWorldbookWriteLock(clean, () => _deleteWorldbookEntryDirectUnlocked(clean, uid));
}

async function _deleteWorldbookEntryDirectUnlocked(clean, uid) {

    let data = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
    if (!data || typeof data !== 'object' || !data.entries || typeof data.entries !== 'object') {
        return { ok: false, error: `无法读取世界书「${clean}」` };
    }

    const targetUid = String(uid).trim();
    const lookup = resolveEntryByUid(data.entries, targetUid);
    const entryKey = lookup.key;
    if (lookup.ambiguous) {
        data = null;
        return { ok: false, error: '条目 UID 重复，无法安全删除' };
    }
    if (entryKey === null) {
        data = null;
        return { ok: false, error: '未找到对应条目（可能已被删除）' };
    }

    const arrayIdx = Array.isArray(data.entries) && entryKey !== '' ? Number(entryKey) : NaN;
    if (Array.isArray(data.entries) && Number.isInteger(arrayIdx) && arrayIdx >= 0 && arrayIdx < data.entries.length) {
        data.entries.splice(arrayIdx, 1);
    } else {
        delete data.entries[entryKey];
    }

    try {
        const res = await fetch('/api/worldinfo/edit', {
            method: 'POST',
            headers: buildRequestHeaders(),
            body: JSON.stringify({ name: clean, data }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
        data = null;
        return { ok: false, error: `删除条目失败：${err?.message || err}` };
    }

    await syncWorldInfoCacheIfPresent(clean, data);
    const ctx = getHostContext();
    const et = ctx?.eventTypes || ctx?.event_types || {};
    if (ctx?.eventSource?.emit && et.WORLDINFO_UPDATED) {
        try { await ctx.eventSource.emit(et.WORLDINFO_UPDATED, clean, data); } catch { /* ignore */ }
    }
    emitBridgeEvent('wbo:entries-updated', { worldName: clean });

    data = null;
    return { ok: true, uid: targetUid };
}

/**
 * Batch-toggle the `disable` flag on multiple entries in one worldbook using a single
 * read-modify-write cycle under the per-book write lock.
 *
 * @param {string} worldName
 * @param {Iterable<string | number>} uids
 * @param {boolean} disabled
 * @returns {Promise<{ ok: boolean, updatedUids: string[], error?: string }>}
 */
// Compact per-entry version, including UID, storage key (checked separately) and every raw field.
// No entry body is retained by the five-second undo record.
function entryUndoVersion(raw) {
    const text = JSON.stringify(raw);
    return `${text.length}:${hashText64(text)}`;
}

function rawEntryForUndo(entries, uid) {
    if (!entries || typeof entries !== 'object') return null;
    const lookup = resolveEntryByUid(entries, uid);
    if (lookup.ambiguous || lookup.key === null) return null;
    const raw = entries[lookup.key];
    return raw && typeof raw === 'object' ? { key: String(lookup.key), raw } : null;
}

async function writeEntryTogglePayload(name, data) {
    try {
        const res = await fetch('/api/worldinfo/edit', {
            method: 'POST', headers: buildRequestHeaders(), body: JSON.stringify({ name, data }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
        return { ok: false, updatedUids: [], error: `批量更新条目状态失败：${err?.message || err}` };
    }
    await syncWorldInfoCacheIfPresent(name, data);
    const ctx = getHostContext();
    const et = ctx?.eventTypes || ctx?.event_types || {};
    if (ctx?.eventSource?.emit && et.WORLDINFO_UPDATED) {
        try { await ctx.eventSource.emit(et.WORLDINFO_UPDATED, name, data); } catch { /* ignore */ }
    }
    emitBridgeEvent('wbo:entries-updated', { worldName: name });
    return { ok: true };
}

export async function batchSetWorldbookEntriesDisabled(worldName, uids, disabled, { captureUndo = false } = {}) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return { ok: false, updatedUids: [], error: '世界书名称为空' };
    const targetUids = [...new Set(Array.from(uids || [], (u) => String(u ?? '').trim()).filter(Boolean))];
    if (!targetUids.length) return { ok: true, updatedUids: [] };
    return withWorldbookWriteLock(clean, async () => {
        let data = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
        if (!data?.entries || typeof data.entries !== 'object') return { ok: false, updatedUids: [], error: `无法读取世界书「${clean}」` };
        const updatedUids = [], records = [];
        for (const uid of targetUids) {
            const entry = rawEntryForUndo(data.entries, uid);
            if (!entry) continue;
            const { key, raw } = entry;
            if (captureUndo && Boolean(raw.disable) === Boolean(disabled)) continue;
            // Invalid non-scalar flags cannot be safely round-tripped.
            if (captureUndo && raw.disable != null && !['boolean', 'number', 'string'].includes(typeof raw.disable)) continue;
            const before = { present: Object.hasOwn(raw, 'disable'), value: raw.disable };
            raw.disable = Boolean(disabled);
            updatedUids.push(uid);
            if (captureUndo) records.push({ uid, key, before, after: entryUndoVersion(raw) });
        }
        if (!updatedUids.length) return { ok: true, updatedUids };
        const saved = await writeEntryTogglePayload(clean, data);
        if (!saved.ok) return saved;
        if (!captureUndo) return { ok: true, updatedUids };
        data = null;
        // Advertise only versions independently read back after a successful write.
        const live = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
        const verified = records.filter(record => {
            const entry = rawEntryForUndo(live?.entries, record.uid);
            return entry?.key === record.key && entryUndoVersion(entry.raw) === record.after;
        });
        return { ok: true, updatedUids: verified.map(r => r.uid), unverifiedCount: records.length - verified.length,
            undoRecord: verified.length ? { worldName: clean, entries: verified } : null };
    });
}

export async function restoreWorldbookEntryToggle(record) {
    const clean = String(record?.worldName ?? '').trim();
    const records = Array.isArray(record?.entries) ? record.entries : [];
    if (!clean || !records.length) return { ok: false, updatedUids: [], error: '没有可撤销条目' };
    return withWorldbookWriteLock(clean, async () => {
        let data = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
        if (!data?.entries || typeof data.entries !== 'object') return { ok: false, updatedUids: [], error: '世界书已失效，未进行恢复' };
        const expected = [];
        for (const saved of records) {
            const entry = rawEntryForUndo(data.entries, saved.uid);
            if (!entry || entry.key !== saved.key || entryUndoVersion(entry.raw) !== saved.after) continue;
            if (saved.before.present) entry.raw.disable = saved.before.value;
            else delete entry.raw.disable;
            expected.push({ uid: saved.uid, key: saved.key, version: entryUndoVersion(entry.raw) });
        }
        if (!expected.length) return { ok: true, updatedUids: [], skipped: records.length };
        const saved = await writeEntryTogglePayload(clean, data);
        if (!saved.ok) return saved;
        data = null;
        const live = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
        const restored = expected.filter(item => {
            const entry = rawEntryForUndo(live?.entries, item.uid);
            return entry?.key === item.key && entryUndoVersion(entry.raw) === item.version;
        });
        return { ok: true, updatedUids: restored.map(e => e.uid), skipped: records.length - restored.length };
    });
}

/** Restore only a versioned list record; preserve unrelated items and their order.
 * For deleted items, the absence of that UID is the after-state; never overwrite a new item.
 */
export function restoreVersionedListRecord(list, { before, after, index = 0, previousId, nextId, maxItems = Infinity, uniqueName = false } = {}) {
    if (!Array.isArray(list) || !before?.id) return null;
    const id = before.id;
    const matches = list.filter(item => item?.id === id);
    if (after ? (after.id !== id || matches.length !== 1 || JSON.stringify(matches[0]) !== JSON.stringify(after)) : matches.length !== 0) return null;
    if (!after && list.length >= maxItems) return null;
    if (uniqueName && list.some(item => item?.id !== id && String(item?.name || '').trim().toLowerCase() === String(before.name || '').trim().toLowerCase())) return null;
    const next = [...list];
    const restored = deepClone(before);
    if (after) next[next.findIndex(item => item?.id === id)] = restored;
    else {
        const nextIndex = next.findIndex(item => item?.id === nextId);
        const prevIndex = next.findIndex(item => item?.id === previousId);
        const where = nextIndex >= 0 ? nextIndex : prevIndex >= 0 ? prevIndex + 1 : Math.max(0, Math.min(next.length, index));
        next.splice(where, 0, restored);
    }
    return next;
}

/**
 * Persist dragged entry order directly into a worldbook's native `displayIndex` and
 * `extensions.display_index` (plus `originalData.entries` when present), updating
 * `order` / `insertion_order` ONLY when `options.syncOrder === true`.
 *
 * @param {string} worldName
 * @param {Array<string | number> | ((entries: object) => Array<string | number>)} orderedUids
 * @param {{ syncOrder?: boolean, excludeUids?: Iterable<string | number> | ((entries: object) => Iterable<string | number>) }} [options={}]
 * @returns {Promise<{ ok: boolean, updatedCount: number, orderedUids?: string[], updatesByUid?: Record<string, any>, error?: string }>}
 */
export async function saveWorldbookEntriesOrderDirect(worldName, orderedUids, options = {}) {
    const syncOrder = Boolean(options?.syncOrder);
    const excludeUids = options?.excludeUids ?? null;
    const clean = String(worldName ?? '').trim();
    if (!clean) return { ok: false, updatedCount: 0, error: '世界书名称为空' };
    if (typeof orderedUids !== 'function' && (!Array.isArray(orderedUids) || orderedUids.length === 0)) {
        return { ok: false, updatedCount: 0, error: '条目顺序列表为空' };
    }
    return withWorldbookWriteLock(clean, () => _saveWorldbookEntriesOrderDirectUnlocked(clean, orderedUids, syncOrder, excludeUids));
}

async function _saveWorldbookEntriesOrderDirectUnlocked(clean, orderedUids, syncOrder, excludeUids = null) {

    let data = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
    if (!data || typeof data !== 'object' || !data.entries || typeof data.entries !== 'object') {
        data = null;
        return { ok: false, updatedCount: 0, error: `无法读取世界书「${clean}」` };
    }

    const desiredOrder = typeof orderedUids === 'function' ? orderedUids(data.entries) : orderedUids;
    if (!desiredOrder.length) return { ok: true, updatedCount: 0 };
    let plan = computeReorderedEntries(data.entries, desiredOrder, { syncOrder });
    if (plan.updates.length === 0) {
        data = null;
        return { ok: false, updatedCount: 0, error: '未找到可排序的条目' };
    }
    let excludedSet = new Set();
    try {
        const excluded = typeof excludeUids === 'function' ? excludeUids(data.entries) : excludeUids;
        if (excluded && typeof excluded[Symbol.iterator] === 'function') {
            excludedSet = new Set([...excluded].map((uid) => String(uid ?? '').trim()).filter(Boolean));
        }
    } catch {
        data = null;
        return { ok: false, updatedCount: 0, error: '无法确认只读条目的排序保护' };
    }
    // WHY: Dropping protected rows after dense planning would move them out of their original sparse global slots.
    if (excludedSet.size > 0) {
        const currentRows = [];
        const seen = new Set();
        let fallbackIndex = 0;
        for (const [key, entry] of Object.entries(data.entries)) {
            const uid = String(entry?.uid ?? key ?? fallbackIndex).trim();
            const index = fallbackIndex++;
            if (!uid || seen.has(uid) || !entry || typeof entry !== 'object') continue;
            seen.add(uid);
            const order = parseOptionalFiniteNumber(entry.order) ?? 100;
            currentRows.push({
                uid,
                displayIndex: resolveEntryDisplayIndex(entry, key, index),
                order,
            });
        }
        const sortedCurrentRows = sortEntryListItems(currentRows);
        currentRows.splice(0, currentRows.length, ...sortedCurrentRows);
        const writableSlots = currentRows.filter((row) => !excludedSet.has(row.uid));
        const reorderedWritableUids = plan.orderedUids.filter((uid) => !excludedSet.has(String(uid)));
        if (writableSlots.length !== reorderedWritableUids.length) {
            data = null;
            return { ok: false, updatedCount: 0, error: '无法为只读条目保留原排序位置' };
        }
        const slotsByUid = new Map(reorderedWritableUids.map((uid, index) => [uid, writableSlots[index]]));
        plan = {
            ...plan,
            updates: plan.updates.map((update) => {
                if (excludedSet.has(String(update.uid))) return update;
                const slot = slotsByUid.get(update.uid);
                if (!slot) return update;
                return {
                    ...update,
                    displayIndex: slot.displayIndex,
                    ...(syncOrder ? { order: slot.order } : {}),
                };
            }),
        };
        // WHY: Only updates that will be sent to the host may influence the projected reread order.
        const actualUpdates = plan.updates.filter((update) => !excludedSet.has(String(update.uid)));
        const plannedByUid = new Map(actualUpdates.map((update) => [String(update.uid), update]));
        const projectedOrder = sortEntryListItems(currentRows.map((row) => {
            const update = plannedByUid.get(String(row.uid));
            if (!update) return row;
            return {
                ...row,
                displayIndex: update.displayIndex,
                ...(syncOrder && Number.isFinite(update.order) ? { order: update.order } : {}),
            };
        })).map((row) => String(row.uid));
        // WHY: Tied legacy sort coordinates can make a seemingly safe sparse rewrite move a readonly anchor after host sorting.
        if (projectedOrder.length !== plan.orderedUids.length
            || projectedOrder.some((uid, index) => uid !== String(plan.orderedUids[index]))) {
            data = null;
            return { ok: false, updatedCount: 0, error: '无法在保持只读条目原排序位置时完成排序' };
        }
    }
    const updatesToApply = plan.updates.filter((update) => !excludedSet.has(String(update.uid)));
    if (updatesToApply.length === 0) {
        data = null;
        return { ok: true, updatedCount: 0, orderedUids: plan.orderedUids, updatesByUid: {} };
    }
    const updatesByUid = Object.fromEntries(updatesToApply.map((update) => [update.uid, update]));

    const origEntries = data.originalData && typeof data.originalData === 'object'
        ? data.originalData.entries
        : null;
    const origByUid = Array.isArray(origEntries)
        ? new Map(
            origEntries
                .filter((x) => x && typeof x === 'object')
                .map((x) => [String(x.uid ?? x.id ?? ''), x]),
        )
        : null;

    for (const upd of updatesToApply) {
        let entry = null;
        if (Array.isArray(data.entries)) {
            const idx = Number(upd.key);
            const candidate = Number.isInteger(idx) && idx >= 0 ? data.entries[idx] : null;
            if (candidate && typeof candidate === 'object' && String(candidate.uid ?? upd.key) === upd.uid) {
                entry = candidate;
            } else {
                entry = data.entries.find(
                    (e) => e && typeof e === 'object' && String(e.uid ?? '') === upd.uid,
                ) || null;
            }
        } else {
            entry = data.entries[upd.key];
        }
        if (!entry || typeof entry !== 'object') continue;

        entry.displayIndex = upd.displayIndex;
        if (!entry.extensions || typeof entry.extensions !== 'object' || Array.isArray(entry.extensions)) {
            entry.extensions = {};
        }
        entry.extensions.display_index = upd.displayIndex;
        if (syncOrder && Number.isFinite(upd.order)) {
            entry.order = upd.order;
        }

        let orig = null;
        if (origByUid) {
            orig = origByUid.get(upd.uid) || null;
        } else if (origEntries && typeof origEntries === 'object') {
            const hasValidId = (v) => v !== undefined && v !== null && String(v).trim() !== '' && (typeof v !== 'number' || Number.isFinite(v));
            const getOrigId = (obj) => (
                hasValidId(obj.uid) ? String(obj.uid).trim() : (hasValidId(obj.id) ? String(obj.id).trim() : null)
            );
            const byUid = Object.hasOwn(origEntries, upd.uid) ? origEntries[upd.uid] : null;
            const byUidId = (byUid && typeof byUid === 'object') ? getOrigId(byUid) : null;
            const byKey = Object.hasOwn(origEntries, upd.key) ? origEntries[upd.key] : null;
            const byKeyId = (byKey && typeof byKey === 'object') ? getOrigId(byKey) : null;
            if (byUid && typeof byUid === 'object' && byUidId === upd.uid) {
                orig = byUid;
            } else if (byKey && typeof byKey === 'object' && byKeyId === upd.uid) {
                orig = byKey;
            } else {
                orig = Object.values(origEntries).find(
                    (x) => x && typeof x === 'object' && getOrigId(x) === upd.uid,
                ) || null;
                if (!orig) {
                    if (byKey && typeof byKey === 'object' && byKeyId === null && upd.key === upd.uid) {
                        orig = byKey;
                    } else if (byUid && typeof byUid === 'object' && byUidId === null) {
                        orig = byUid;
                    }
                }
            }
        }
        if (orig) {
            if (!orig.extensions || typeof orig.extensions !== 'object' || Array.isArray(orig.extensions)) {
                orig.extensions = {};
            }
            orig.extensions.display_index = upd.displayIndex;
            if (Object.hasOwn(orig, 'displayIndex')) {
                orig.displayIndex = upd.displayIndex;
            }
            if (syncOrder && Number.isFinite(upd.order)) {
                if (Object.hasOwn(orig, 'insertion_order')) {
                    orig.insertion_order = upd.order;
                }
                if (Object.hasOwn(orig, 'order') || !Object.hasOwn(orig, 'insertion_order')) {
                    orig.order = upd.order;
                }
            }
        }
    }

    try {
        const res = await fetch('/api/worldinfo/edit', {
            method: 'POST',
            headers: buildRequestHeaders(),
            body: JSON.stringify({ name: clean, data }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
        data = null;
        return { ok: false, updatedCount: 0, error: `保存条目排序失败：${err?.message || err}` };
    }

    await syncWorldInfoCacheIfPresent(clean, data);
    const ctx = getHostContext();
    const et = ctx?.eventTypes || ctx?.event_types || {};
    if (ctx?.eventSource?.emit && et.WORLDINFO_UPDATED) {
        try { await ctx.eventSource.emit(et.WORLDINFO_UPDATED, clean, data); } catch { /* ignore */ }
    }
    emitBridgeEvent('wbo:entries-updated', { worldName: clean });

    data = null;
    return {
        ok: true,
        updatedCount: updatesToApply.length,
        orderedUids: plan.orderedUids,
        updatesByUid,
    };
}

/**
 * Jump directly to a character card by its avatar filename so users can inspect
 * or fix character-worldbook bindings reported by the scan modal.
 * @param {string} avatar
 * @returns {Promise<boolean>}
 */
export async function openCharacterByAvatar(avatar) {
    const clean = String(avatar ?? '').trim();
    if (!clean) return false;
    const ctx = getHostContext();
    const list = Array.isArray(ctx?.characters) ? ctx.characters : [];
    const chid = list.findIndex((c) => c?.avatar === clean);
    if (chid < 0) return false;

    try {
        // Close WorldInfo drawer if unpinned so the character card is visible
        const wiDrawer = document.getElementById('WorldInfo');
        const wiPin = document.getElementById('WI_panel_pin');
        if (wiDrawer && !wiDrawer.classList.contains('closedDrawer') && !(wiPin instanceof HTMLInputElement && wiPin.checked)) {
            const wiIcon = document.querySelector('#WI-SP-button .drawer-icon');
            if (wiIcon instanceof HTMLElement) wiIcon.click();
        }

        if (typeof ctx?.selectCharacterById === 'function') {
            await ctx.selectCharacterById(chid);
        } else {
    const escapedChid = globalThis.CSS?.escape ? globalThis.CSS.escape(String(chid)) : String(chid);
    const cardEl = document.querySelector(`.character_select[chid="${escapedChid}"]`);
            if (cardEl instanceof HTMLElement) cardEl.click();
        }

        // Ensure right-hand character management drawer is open on the selected character
        const rightDrawer = document.getElementById('right-nav-panel');
        if (rightDrawer && rightDrawer.classList.contains('closedDrawer')) {
            const rightIcon = document.querySelector('#rightNavDrawerIcon');
            if (rightIcon instanceof HTMLElement) rightIcon.click();
        }
        return true;
    } catch {
        return false;
    }
}

/**
 * Strip template/markup noise and compact an entry body into a concise clue snippet.
 * @param {string} content
 * @param {number} maxChars
 * @returns {string}
 */
function compactEntrySnippet(content, maxChars) {
    if (!content || maxChars <= 0) return '';
    const cleaned = String(content)
        .replace(/<%[\s\S]*?%>/g, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<[^>]{1,120}>/g, ' ')
        .replace(/\{\{[^}]{1,80}\}\}/g, ' ')
        .replace(/[`#*_>~|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) return '';
    return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

/**
 * On-demand read of a single worldbook's top entries (enabled entries prioritized)
 * with optional compact content snippets for AI Organize clues.
 * Automatically skips individual entries whose title/keys/snippet contain NSFW
 * or sensitive keywords so a single adult entry inside an otherwise normal book
 * will NOT trigger commercial AI safety refusals!
 * NEVER called automatically in the background!
 *
 * @param {string} worldName
 * @param {number} [maxClues=5]
 * @param {{ snippetChars?: number, filterSensitive?: boolean, statsOut?: { skippedEntries: number } }} [opts]
 * @returns {Promise<string[]>}
 */
export async function fetchWorldbookCluesOnDemand(
    worldName,
    maxClues = 5,
    { snippetChars = 50, filterSensitive = true, statsOut = null } = {},
) {
    const limit = Math.max(1, Math.min(20, Number(maxClues) || 5));
    const maxSnippet = Math.max(0, Math.min(200, Number(snippetChars) || 0));
    const data = await fetchWorldInfoUncached(worldName);
    const entriesObj = data?.entries;
    if (!entriesObj || typeof entriesObj !== 'object') return [];

    // Prioritize enabled entries with meaningful content/titles first
    const dispVal = (e) =>
        parseOptionalFiniteNumber(e?.displayIndex)
        ?? parseOptionalFiniteNumber(e?.extensions?.display_index)
        ?? parseOptionalFiniteNumber(e?.order)
        ?? parseOptionalFiniteNumber(e?.uid)
        ?? 0;
    const allEntries = Object.values(entriesObj)
        .filter((e) => e && typeof e === 'object')
        .sort((a, b) => {
            const da = a.disable ? 1 : 0;
            const db = b.disable ? 1 : 0;
            if (da !== db) return da - db;
            return dispVal(a) - dispVal(b);
        });

    const clues = [];
    for (const entry of allEntries) {
        const fullTitle = String(entry.comment || '').trim();
        const title = fullTitle.slice(0, 32);
        const allKeys = Array.isArray(entry.key)
            ? entry.key.map((k) => String(k || '').trim()).filter(Boolean)
            : [];
        const keys = allKeys.slice(0, 3);
        const head = title
            ? (keys.length > 0 ? `${title}[${keys.join('/')}]` : title)
            : keys.join('/');
        const snippet = compactEntrySnippet(entry.content, maxSnippet);
        const inspectSnippet = compactEntrySnippet(entry.content, Math.max(maxSnippet + 24, 100));

        let line = '';
        if (head && snippet) line = `${head}：${snippet}`;
        else if (head) line = head;
        else if (snippet) line = snippet;

        if (!line) continue;

        // Check full title, all trigger keys, and expanded snippet so truncated sensitive words never leak through
        if (filterSensitive && isPotentiallySensitiveTitle(`${fullTitle} ${allKeys.join(' ')} ${inspectSnippet}`)) {
            if (statsOut) statsOut.skippedEntries = (statsOut.skippedEntries || 0) + 1;
            continue;
        }

        if (!clues.includes(line)) {
            clues.push(line);
        }
        if (clues.length >= limit) break;
    }
    return clues;
}

/**
 * Permanently delete one or more worldbooks from disk via SillyTavern's standard
 * `/api/worldinfo/delete` endpoint, deactivating global selection first if needed,
 * and refreshing the host world list afterward.
 *
 * @param {string[]} worldNames
 * @returns {Promise<{ deleted: string[], failed: Array<{ name: string, error: string }> }>}
 */
let _deleteInFlight = false;

function removeNameFromArrayInPlace(arr, name) {
    if (!Array.isArray(arr)) return;
    let idx = arr.indexOf(name);
    while (idx >= 0) {
        arr.splice(idx, 1);
        idx = arr.indexOf(name);
    }
}

export async function deleteWorldbooksFromHost(worldNames, { beforeDelete, onProgress, deferRefresh = false } = {}) {
    const targets = [...new Set((worldNames || []).map((n) => String(n ?? '').trim()).filter(Boolean))];
    const deleted = [];
    const failed = [];
    if (targets.length === 0) return { deleted, failed };
    // 并发删除会让宿主连续重建列表；TauriTavern（尤其 iOS）上曾因此闪退。单飞 + 串行写锁。
    if (_deleteInFlight) {
        pushCrumb('删除:并发被拒');
        return { deleted, failed: targets.map((name) => ({ name, error: '上一次删除还没结束' })), busy: true };
    }
    _deleteInFlight = true;
    pushCrumb(`删除:开始 ${targets.length} 本`);

    const ctx = getHostContext();
    await ensureWorldInfoModule();
    const isBatch = targets.length > 1;
    const lowMem = isLowMemMobile();
    const fallbackPaceMs = lowMem ? 260 : 60;
    const batchYieldMs = lowMem ? 25 : 10;
    const total = targets.length;

    try {
        for (let i = 0; i < total; i += 1) {
            const name = targets[i];
            let usedHostFallback = false;
            await withWorldbookWriteLock(name, async () => {
                try {
                    const hostDelete = typeof _worldInfoModule?.deleteWorldInfo === 'function'
                        ? _worldInfoModule.deleteWorldInfo
                        : (typeof ctx?.deleteWorldInfo === 'function' ? ctx.deleteWorldInfo : null);
                    // WHY: Revalidate a scanned candidate under its write lock immediately before deleting it.
                    if (beforeDelete) await beforeDelete(name);

                    const cleanupMemoryAfterDirectDelete = () => {
                        deleteWorldInfoCacheEntry(_worldInfoModule?.worldInfoCache, name);
                        deleteWorldInfoCacheEntry(ctx?.worldInfoCache, name);
                        removeNameFromArrayInPlace(_worldInfoModule?.selected_world_info, name);
                        removeNameFromArrayInPlace(_worldInfoModule?.world_names, name);
                        removeNameFromArrayInPlace(ctx?.world_names, name);
                    };

                    if (isBatch && typeof fetch === 'function') {
                        // 批量删除优先直连 /api/worldinfo/delete，避免每本触发宿主重建 700+ 世界书 DOM；
                        // 若接口不可用或异常，平滑回退到宿主 deleteWorldInfo。
                        let directOk = false;
                        let directError = null;
                        try {
                            const res = await fetch('/api/worldinfo/delete', {
                                method: 'POST',
                                headers: buildRequestHeaders(),
                                body: JSON.stringify({ name }),
                            });
                            if (!res?.ok) throw new Error(`HTTP ${res?.status ?? 'ERR'}`);
                            directOk = true;
                        } catch (httpErr) {
                            directError = httpErr;
                        }
                        if (directOk) {
                            cleanupMemoryAfterDirectDelete();
                        } else if (hostDelete) {
                            usedHostFallback = true;
                            const result = await hostDelete(name);
                            if (result === false) throw new Error('宿主拒绝删除');
                            removeNameFromArrayInPlace(_worldInfoModule?.selected_world_info, name);
                        } else {
                            throw directError || new Error('删除请求失败');
                        }
                    } else if (hostDelete) {
                        usedHostFallback = true;
                        const result = await hostDelete(name);
                        if (result === false) throw new Error('宿主拒绝删除');
                        removeNameFromArrayInPlace(_worldInfoModule?.selected_world_info, name);
                    } else {
                        const res = await fetch('/api/worldinfo/delete', {
                            method: 'POST',
                            headers: buildRequestHeaders(),
                            body: JSON.stringify({ name }),
                        });
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        cleanupMemoryAfterDirectDelete();
                    }
                    deleted.push(name);
                    pushCrumb(`删除:成功 ${deleted.length}/${total}`);
                } catch (err) {
                    failed.push({ name, error: String(err?.message || err) });
                    pushCrumb(`删除:失败 ${failed.length}/${total}`);
                }
            });
            try {
                onProgress?.({ done: i + 1, total, currentName: name });
            } catch { /* ignore progress callback errors */ }
            if (isBatch && i + 1 < total) {
                if (usedHostFallback) {
                    await new Promise((resolve) => setTimeout(resolve, fallbackPaceMs));
                } else if ((i + 1) % 15 === 0) {
                    await new Promise((resolve) => setTimeout(resolve, batchYieldMs));
                }
            }
        }
    } finally {
        _deleteInFlight = false;
        pushCrumb(`删除:结束 成功${deleted.length} 失败${failed.length}`);
        if (deleted.length > 0 && !deferRefresh) {
            try { saveSettings(); } catch { /* best-effort persistence after batch delete */ }
            const updateListFn = ctx?.updateWorldInfoList || _worldInfoModule?.updateWorldInfoList;
            if (typeof updateListFn === 'function') {
                try { await updateListFn(); } catch { /* ignore */ }
            }
        }
    }

    if (deleted.length > 0) {
        emitBridgeEvent('wbo:worldbook-deleted', { names: [...deleted] });
    }
    return { deleted, failed };
}

/**
 * Call the host's configured AI model cleanly for worldbook organizing.
 * Prefers `generateRaw` (sends only our tiny prompt without chat history)
 * and falls back to `generateQuietPrompt`.
 *
 * @param {{ systemPrompt: string, userPrompt: string }} prompts
 * @returns {Promise<string>}
 */
export async function callHostAiForOrganize({ systemPrompt, userPrompt }) {
    const ctx = getHostContext();
    if (!ctx) {
        throw new Error('未检测到 SillyTavern / TauriTavern 上下文');
    }

    if (typeof ctx.generateRaw === 'function') {
        const result = await ctx.generateRaw({
            prompt: userPrompt,
            systemPrompt,
            quietToLoud: false,
            instructOverride: false,
        });
        return String(result ?? '');
    }

    if (typeof ctx.generateQuietPrompt === 'function') {
        const result = await ctx.generateQuietPrompt({
            quietPrompt: `${systemPrompt}\n\n${userPrompt}`,
            quietToLoud: false,
            skipWIAN: true,
        });
        return String(result ?? '');
    }

    throw new Error('当前宿主未提供 generateRaw 或 generateQuietPrompt 接口，请改用「复制提示词 / 粘贴 JSON」模式');
}

/**
 * Fetch full character data for a single shallow character on demand (without
 * switching chats). When `allowUnshallow` is false, fetches a transient JSON copy
 * via `/api/characters/get` WITHOUT calling `ctx.unshallowCharacter()` so bulk
 * scans on lazy-loaded libraries never bloat host memory on TT iOS.
 * @param {string} avatar
 * @param {{ allowUnshallow?: boolean, fresh?: boolean }} [opts]
 * @returns {Promise<any | null>}
 */
export async function fetchFullCharacterOnDemand(avatar, { allowUnshallow = true, fresh = false } = {}) {
    const ctx = getHostContext();
    const list = Array.isArray(ctx?.characters) ? ctx.characters : [];
    const chid = list.findIndex((c) => c?.avatar === avatar);
    if (!fresh && chid >= 0 && !list[chid]?.shallow) {
        return list[chid];
    }

    if (!fresh && allowUnshallow && chid >= 0 && typeof ctx?.unshallowCharacter === 'function') {
        try {
            await ctx.unshallowCharacter(chid);
            return ctx.characters?.[chid] || null;
        } catch {
            // Fall through to direct API fetch
        }
    }

    try {
        const headers = typeof ctx?.getRequestHeaders === 'function'
            ? ctx.getRequestHeaders()
            : { 'Content-Type': 'application/json' };
        const res = await fetch('/api/characters/get', {
            method: 'POST',
            headers,
            body: JSON.stringify({ avatar_url: avatar }),
        });
        if (!res.ok) return null;
        return await res.json();
    } catch {
        return null;
    }
}

/**
 * Scan shallow characters in small batches, two cards on phones and three on desktop,
 * without calling `unshallowCharacter`, so full character JSONs are released to GC immediately.
 *
 * @param {Array<{ chid: number, avatar: string, name: string }>} targets
 * @param {{ onChunk?: (summaries: any[], done: number, total: number) => void, onProgress?: (done: number, total: number, currentName: string) => void, signal?: { cancelled: boolean } }} [opts]
 * @returns {Promise<{ scanned: Array<any>, done: number, cancelled: boolean }>}
 */
export async function scanShallowCharactersInBatches(targets, { onProgress, onChunk, signal, batchSize = 3, yieldMs = 30 } = {}) {
    const scanned = [];
    const total = targets.length;
    const width = Number(globalThis.innerWidth) || 0;
    const mobile = isLowMemMobile() || (width > 0 && width <= 680) || globalThis.matchMedia?.('(pointer: coarse)').matches === true || isPhoneLike();
    const step = Math.max(1, Math.min(mobile ? 2 : 3, Math.floor(Number(batchSize)) || 3));
    const pauseMs = Math.max(16, Number(yieldMs) || 30);
    let done = 0;

    let chunkStart = 0;
    for (let i = 0; i < total; i += step) {
        if (signal?.cancelled) {
            // A manual scan can take over while we are yielding between batches.
            if (chunkStart < scanned.length) await onChunk?.(scanned.slice(chunkStart), done, total);
            return { scanned, done, cancelled: true };
        }
        const batch = targets.slice(i, i + step);
        const results = await Promise.all(
            batch.map(async (item) => {
                const full = await fetchFullCharacterOnDemand(item.avatar, { allowUnshallow: false });
                done += 1;
                onProgress?.(done, total, item.name);
                if (!full || !full.avatar) return null;
                // Extract ONLY tiny binding fields (~150B) and drop the multi-MB full character JSON
                // immediately so bulk-importing 20+ cards never spikes memory on mobile WebViews!
                const charName = String(full?.name || full?.data?.name || item.name || '').trim() || full.avatar;
                const rawPrimary = full?.data?.extensions?.world;
                const primary = typeof rawPrimary === 'string' && rawPrimary.trim() ? rawPrimary.trim() : null;
                let embedded = null;
                let embeddedEntryCount = 0;
                if (full?.data?.character_book && typeof full.data.character_book === 'object') {
                    const entries = full.data.character_book.entries;
                    embeddedEntryCount = Array.isArray(entries)
                        ? entries.length
                        : (entries && typeof entries === 'object' ? Object.keys(entries).length : 0);
                    const rawEmb = full.data.character_book.name || `${charName}'s Lorebook`;
                    if (typeof rawEmb === 'string' && rawEmb.trim()) {
                        embedded = rawEmb.trim();
                    }
                }
                return {
                    avatar: full.avatar,
                    name: charName,
                    shallow: false,
                    wboCompactSummary: true,
                    primary,
                    embedded,
                    embeddedEntryCount,
                };
            }),
        );
        for (const summary of results) {
            if (summary && summary.avatar) scanned.push(summary);
        }
        const boundary = done % 12 === 0 || done === total;
        if (boundary || signal?.cancelled) {
            await onChunk?.(scanned.slice(chunkStart), done, total);
            chunkStart = scanned.length;
        }
        if (done < total && !signal?.cancelled) {
            await new Promise((resolve) => {
                const timer = setTimeout(resolve, boundary ? 120 : pauseMs);
                if (signal?.wakeable) signal.wake = () => { clearTimeout(timer); resolve(); };
            });
            if (signal?.wakeable) signal.wake = null;
        }
    }

    return { scanned, done, cancelled: Boolean(signal?.cancelled) };
}

/**
 * Import a character card's embedded `character_book` into SillyTavern / TauriTavern
 * and bind it to the character via standard host APIs.
 * NEVER overwrites an existing worldbook with the same name!
 *
 * @param {string} avatar
 * @param {{ worldNamesSet?: Set<string>, deferRefresh?: boolean, renameOnConflict?: boolean, onlyWhenMissing?: boolean, customTargetName?: string, settings?: Record<string, any> | null }} [opts]
 * @returns {Promise<{ status: 'imported' | 'exists' | 'nobook' | 'failed', name?: string, originalName?: string, renamed?: boolean, saved?: boolean, error?: string }>}
 */
export async function importEmbeddedWorldbookForCharacter(avatar, {
    worldNamesSet,
    deferRefresh = false,
    renameOnConflict = false,
    onlyWhenMissing = false,
    customTargetName = '',
    settings = null,
} = {}) {
    const ctx = getHostContext();
    await ensureWorldInfoModule();

    const fullChar = await fetchFullCharacterOnDemand(avatar, { allowUnshallow: false });
    const list = Array.isArray(ctx?.characters) ? ctx.characters : [];
    const chid = list.findIndex((c) => c?.avatar === avatar);
    const charObj = (chid >= 0 && !list[chid]?.shallow ? list[chid] : fullChar) || null;
    const book = charObj?.data?.character_book;

    if (!charObj || !book || typeof book !== 'object') {
        return { status: 'nobook' };
    }

    const entries = book.entries;
    const count = Array.isArray(entries)
        ? entries.length
        : (entries && typeof entries === 'object' ? Object.keys(entries).length : 0);
    if (count <= 0) {
        return { status: 'nobook' };
    }

    const charName = String(charObj.name || charObj.data?.name || avatar).trim();
    const boundName = String(charObj.data?.extensions?.world || '').trim();
    const embeddedBaseName = String(book.name || `${charName}'s Lorebook`).trim();
    const baseName = renameOnConflict
        ? (embeddedBaseName || boundName)
        : (boundName || embeddedBaseName);
    if (!baseName) return { status: 'nobook' };

    const existingNames = worldNamesSet || new Set(getWorldNames());
    if (onlyWhenMissing) {
        const matchedBound = boundName ? findCaseInsensitiveName(boundName, existingNames) : '';
        if (matchedBound) return { status: 'exists', name: matchedBound };
        const matchedEmbedded = !boundName && embeddedBaseName
            ? findCaseInsensitiveName(embeddedBaseName, existingNames)
            : '';
        if (matchedEmbedded) return { status: 'exists', name: matchedEmbedded };
    }

    const cleanCustomName = String(customTargetName ?? '').trim();
    const suffixOpts = normalizeSuffixOptionsFromSettings(settings || getSettings());
    const convertFn = _worldInfoModule?.convertCharacterBook || ctx?.convertCharacterBook;
    const saveFn = ctx?.saveWorldInfo || _worldInfoModule?.saveWorldInfo;
    const updateListFn = ctx?.updateWorldInfoList || _worldInfoModule?.updateWorldInfoList;

    let targetName = renameOnConflict
        ? (cleanCustomName
            ? resolveUniqueWorldbookName(cleanCustomName, existingNames)
            : resolveUniqueWorldbookName(baseName, existingNames, suffixOpts))
        : baseName;

    if (typeof convertFn !== 'function' || typeof saveFn !== 'function') {
        return { status: 'failed', name: targetName, error: '当前宿主缺少 convertCharacterBook 或 saveWorldInfo 接口' };
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
        let retryName = '';
        const lockedResult = await withWorldbookWriteLock(targetName, async () => {
            let worldbookSaved = false;
            try {
                const directoryNames = await fetchWorldbookDirectoryNames({ includeInternal: true });
                if (!Array.isArray(directoryNames)) {
                    return { status: 'failed', name: targetName, error: '无法核对最新世界书目录，已阻止内嵌导入写入' };
                }
                const latestNames = new Set([
                    ...(worldNamesSet || []),
                    ...getWorldNames(),
                    ...directoryNames,
                ]);
                const liveListPre = Array.isArray(ctx?.characters) ? ctx.characters : [];
                const liveCharPre = liveListPre.find((c) => c?.avatar === avatar) || charObj;
                const liveBoundPre = String(liveCharPre?.data?.extensions?.world ?? '').trim();

                if (onlyWhenMissing) {
                    const matchedBound = liveBoundPre ? findCaseInsensitiveName(liveBoundPre, latestNames) : '';
                    if (matchedBound) return { status: 'exists', name: matchedBound };
                    const matchedEmbedded = !liveBoundPre && embeddedBaseName
                        ? findCaseInsensitiveName(embeddedBaseName, latestNames)
                        : '';
                    if (matchedEmbedded) return { status: 'exists', name: matchedEmbedded };
                }

                const targetConflict = findCaseInsensitiveName(targetName, latestNames);
                if (!renameOnConflict) {
                    const matchedBase = findCaseInsensitiveName(baseName, latestNames) || targetConflict;
                    if (matchedBase) return { status: 'exists', name: matchedBase };
                } else if (targetConflict) {
                    const nextCandidate = cleanCustomName
                        ? resolveUniqueWorldbookName(cleanCustomName, latestNames)
                        : resolveUniqueWorldbookName(baseName, latestNames, suffixOpts);
                    if (nextCandidate && nextCandidate.toLowerCase() !== targetName.toLowerCase()) {
                        retryName = nextCandidate;
                        return null;
                    }
                    return { status: 'failed', name: targetName, error: `目标世界书「${targetConflict}」已存在` };
                }

                const targetCheck = validateWorldbookFileName(targetName);
                if (!targetCheck.ok) return { status: 'failed', name: targetName, error: targetCheck.error };

                const clonedBook = typeof structuredClone === 'function'
                    ? structuredClone(book)
                    : JSON.parse(JSON.stringify(book));
                const converted = convertFn(clonedBook);
                await saveFn(targetName, converted, true);
                worldbookSaved = true;
                if (!deferRefresh && typeof updateListFn === 'function') {
                    await updateListFn();
                }

                const liveBoundBeforeWrite = String(
                    ((Array.isArray(ctx?.characters) ? ctx.characters.find((c) => c?.avatar === avatar) : null) || charObj)
                        ?.data?.extensions?.world ?? '',
                ).trim();
                if (liveBoundBeforeWrite !== targetName) {
                    const bindOutcome = await withCharacterWorldbookBindingLock(avatar, async () => {
                        const liveList = Array.isArray(ctx?.characters) ? ctx.characters : [];
                        const liveChid = liveList.findIndex((c) => c?.avatar === avatar);
                        if (liveChid >= 0 && typeof ctx?.writeExtensionField === 'function') {
                            const livePrimary = String(liveList[liveChid]?.data?.extensions?.world ?? '').trim();
                            if (livePrimary !== boundName) {
                                return {
                                    status: 'failed', saved: true, name: targetName,
                                    error: '世界书已保存，但角色绑定已变化；保留当前绑定，未改绑。',
                                };
                            }
                            await ctx.writeExtensionField(liveChid, 'world', targetName);
                            const currentList = Array.isArray(ctx?.characters) ? ctx.characters : liveList;
                            const updatedIdx = currentList[liveChid]?.avatar === avatar
                                ? liveChid
                                : currentList.findIndex((c) => c?.avatar === avatar);
                            if (updatedIdx >= 0 && currentList[updatedIdx]?.data && !currentList[updatedIdx].shallow) {
                                (currentList[updatedIdx].data.extensions ||= {}).world = targetName;
                            }
                            const cfg = settings || getSettings();
                            if (cfg) {
                                const updatedCard = {
                                    ...charObj,
                                    data: { ...charObj.data, extensions: { ...charObj.data?.extensions, world: targetName } },
                                };
                                cfg.cachedCharBindings = updateCachedCharBindings(cfg.cachedCharBindings, [updatedCard], { pruneDeleted: false }).cached;
                            }
                            if (getCurrentCharacterAvatar() === avatar && ctx?.menuType !== 'create') {
                                const field = globalThis.document?.getElementById('character_world');
                                if (field && (field.value === liveBoundBeforeWrite || !field.value)) {
                                    field.value = targetName;
                                    try { _worldInfoModule?.setWorldInfoButtonClass?.(undefined, true); } catch { /* ignore */ }
                                }
                            }
                        } else if (typeof fetch === 'function') {
                            if (deferRefresh && !hasWorldbookForBinding(targetName) && typeof updateListFn === 'function') {
                                await updateListFn();
                            }
                            const bindRes = await bindWorldbookToCharacter(avatar, targetName, {
                                kind: 'primary',
                                expectedPrimary: boundName,
                                settings: settings || getSettings(),
                                _bypassPendingLock: true,
                            });
                            if (!bindRes.ok) {
                                return {
                                    status: 'failed', saved: true, name: targetName,
                                    error: `世界书已保存，但绑定角色失败：${bindRes.error || '请重新核对角色绑定后重试'}`,
                                };
                            }
                        }
                        return null;
                    });
                    if (bindOutcome) return bindOutcome;
                }

                return {
                    status: 'imported',
                    name: targetName,
                    originalName: baseName,
                    renamed: targetName !== baseName,
                };
            } catch (err) {
                const detail = String(err?.message || err);
                return {
                    status: 'failed',
                    ...(worldbookSaved ? { saved: true } : {}),
                    name: targetName,
                    error: worldbookSaved ? `世界书已保存，但后续刷新或绑定失败：${detail}` : detail,
                };
            }
        });
        if (lockedResult) return lockedResult;
        if (!retryName || retryName.toLowerCase() === targetName.toLowerCase()) break;
        targetName = retryName;
    }
    return { status: 'failed', name: targetName, error: '世界书写入冲突重试次数过多，请重试' };
}

/**
 * Save a validated worldbook JSON payload through the standard host saveWorldInfo +
 * updateWorldInfoList APIs without touching any existing book under another name.
 *
 * @param {string} worldName
 * @param {Record<string, any>} payload
 * @param {{ deferRefresh?: boolean }} [opts]
 * @returns {Promise<{ ok: boolean, name?: string, error?: string }>}
 */
export async function saveWorldbookFromImport(worldName, payload, {
    deferRefresh = false,
    batchConflictCheck = true,
    expectedExistingName = '',
} = {}) {
    const clean = String(worldName ?? '').trim();
    const nameCheck = validateWorldbookFileName(clean);
    if (!nameCheck.ok) return { ok: false, error: nameCheck.error };
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
        || !payload.entries || typeof payload.entries !== 'object' || Array.isArray(payload.entries)) {
        return { ok: false, error: '世界书 JSON 缺少有效的 entries 字段' };
    }

    const ctx = getHostContext();
    await ensureWorldInfoModule();
    const saveFn = ctx?.saveWorldInfo || _worldInfoModule?.saveWorldInfo;
    const updateListFn = ctx?.updateWorldInfoList || _worldInfoModule?.updateWorldInfoList;
    if (typeof saveFn !== 'function') {
        return { ok: false, error: '当前宿主缺少 saveWorldInfo 接口' };
    }

    return withWorldbookWriteLock(clean, async () => {
        try {
            if (batchConflictCheck) {
                const directoryNames = await fetchWorldbookDirectoryNames({ includeInternal: true });
                if (!Array.isArray(directoryNames)) {
                    return { ok: false, name: clean, error: '无法核对最新世界书目录，已阻止导入写入' };
                }
                const liveName = directoryNames.find((name) => String(name).trim().toLocaleLowerCase() === clean.toLocaleLowerCase()) || '';
                const expected = String(expectedExistingName ?? '').trim();
                if (expected) {
                    if (clean !== expected || !hasUniqueExactWorldbookName(directoryNames, expected)) {
                        return { ok: false, name: clean, error: '已确认覆盖的世界书状态发生变化，已阻止写入' };
                    }
                } else if (liveName) {
                    return {
                        ok: false, name: clean, conflict: true, conflictName: liveName, directoryNames,
                        error: '导入期间出现同名世界书，已阻止覆盖；请重试',
                    };
                }
            }
            const copy = deepClone(payload);
            await saveFn(clean, copy, true);
            if (!deferRefresh && typeof updateListFn === 'function') {
                await updateListFn();
            }
            return { ok: true, name: clean };
        } catch (err) {
            return { ok: false, name: clean, error: String(err?.message || err) };
        }
    });
}

/**
 * Fallback saver after rewriting a character card's embedded `character_book`:
 * if the host imported the card without auto-creating the renamed worldbook,
 * convert & save it under `worldName` without touching any existing books.
 *
 * @param {string} worldName
 * @param {Record<string, any>} characterBook
 * @returns {Promise<{ status: 'created' | 'exists' | 'invalid' | 'failed', name?: string, error?: string }>}
 */
export async function ensureEmbeddedWorldbookSaved(worldName, characterBook) {
    const clean = String(worldName ?? '').trim();
    const nameCheck = validateWorldbookFileName(clean);
    if (!nameCheck.ok || !characterBook || typeof characterBook !== 'object') {
        return { status: 'invalid' };
    }
    const entries = characterBook.entries;
    const count = Array.isArray(entries)
        ? entries.length
        : (entries && typeof entries === 'object' ? Object.keys(entries).length : 0);
    if (count <= 0) {
        return { status: 'invalid' };
    }

    const ctx = getHostContext();
    await ensureWorldInfoModule();
    const lowerClean = clean.toLowerCase();

    const convertFn = _worldInfoModule?.convertCharacterBook || ctx?.convertCharacterBook;
    const saveFn = ctx?.saveWorldInfo || _worldInfoModule?.saveWorldInfo;
    const updateListFn = ctx?.updateWorldInfoList || _worldInfoModule?.updateWorldInfoList;
    if (typeof convertFn !== 'function' || typeof saveFn !== 'function') {
        return { status: 'failed', error: '当前宿主缺少 convertCharacterBook 或 saveWorldInfo 接口' };
    }

    return withWorldbookWriteLock(clean, async () => {
        const names = await fetchWorldbookDirectoryNames();
        if (!Array.isArray(names)) {
            return { status: 'failed', error: '无法核对最新世界书目录，已阻止内嵌导入写入' };
        }
        const existing = names.find((name) => String(name ?? '').trim().toLowerCase() === lowerClean);
        if (existing) {
            return { status: 'exists', name: existing };
        }
        try {
            const converted = convertFn(deepClone(characterBook));
            await saveFn(clean, converted, true);
            if (typeof updateListFn === 'function') {
                await updateListFn();
            }
            return { status: 'created', name: clean };
        } catch (err) {
            return { status: 'failed', error: String(err?.message || err) };
        }
    });
}

/**
 * One-time migration from legacy v1.4.0 localStorage custom API config into
 * cross-device `extensionSettings` channels.
 * @param {Record<string, any>} settings
 * @returns {boolean} true if migrated
 */
export function migrateLegacyLocalApiConfig(settings) {
    if (!settings || (Array.isArray(settings.apiChannels) && settings.apiChannels.length > 0)) {
        return false;
    }
    try {
        const raw = globalThis.localStorage?.getItem(CUSTOM_API_STORAGE_KEY);
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        if (!parsed || (!parsed.baseUrl && !parsed.apiKey && !parsed.model)) return false;
        const id = `api_${Date.now().toString(36)}`;
        settings.apiChannels = [{
            id,
            name: parsed.model ? `自定义 · ${parsed.model}` : '自定义 API',
            baseUrl: String(parsed.baseUrl || 'https://api.openai.com/v1').trim(),
            apiKey: String(parsed.apiKey || '').trim(),
            model: String(parsed.model || '').trim(),
        }];
        settings.activeApiChannelId = id;
        if (parsed.provider === 'custom') settings.apiProvider = 'custom';
        globalThis.localStorage?.removeItem(CUSTOM_API_STORAGE_KEY);
        return true;
    } catch {
        return false;
    }
}

/**
 * Test a custom OpenAI-compatible API channel cleanly.
 * @param {{ baseUrl: string, apiKey: string, model: string }} cfg
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
async function testCustomApiChannel({ baseUrl, apiKey, model }) {
    try {
        if (model) {
            const out = await callCustomApiForOrganize({
                baseUrl,
                apiKey,
                model,
                systemPrompt: 'Reply with OK only.',
                userPrompt: 'ping',
            });
            return { ok: true, message: `连接成功（返回：${out.slice(0, 24).trim() || 'OK'}）` };
        }
        const models = await fetchCustomApiModels({ baseUrl, apiKey });
        return { ok: true, message: `连接成功，获取到 ${models.length} 个模型` };
    } catch (err) {
        return { ok: false, message: String(err?.message || err) };
    }
}

/**
 * Read custom OpenAI-compatible API settings from localStorage (device-local,
 * never exported in backup JSON so API keys stay private).
 */
function getCustomApiConfig() {
    const defaults = {
        provider: 'host', // 'host' | 'custom'
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        model: '',
    };
    try {
        const raw = globalThis.localStorage?.getItem(CUSTOM_API_STORAGE_KEY);
        if (!raw) return defaults;
        const parsed = JSON.parse(raw);
        return {
            provider: parsed?.provider === 'custom' ? 'custom' : 'host',
            baseUrl: String(parsed?.baseUrl || defaults.baseUrl).trim(),
            apiKey: String(parsed?.apiKey || '').trim(),
            model: String(parsed?.model || '').trim(),
        };
    } catch {
        return defaults;
    }
}

/**
 * Save custom OpenAI-compatible API settings to localStorage.
 * @param {{ provider?: string, baseUrl?: string, apiKey?: string, model?: string }} next
 */
function saveCustomApiConfig(next) {
    const current = getCustomApiConfig();
    const merged = {
        provider: next.provider === 'custom' ? 'custom' : (next.provider === 'host' ? 'host' : current.provider),
        baseUrl: next.baseUrl !== undefined ? String(next.baseUrl).trim() : current.baseUrl,
        apiKey: next.apiKey !== undefined ? String(next.apiKey).trim() : current.apiKey,
        model: next.model !== undefined ? String(next.model).trim() : current.model,
    };
    try {
        globalThis.localStorage?.setItem(CUSTOM_API_STORAGE_KEY, JSON.stringify(merged));
    } catch {
        // Ignore storage quota errors
    }
    return merged;
}

/**
 * Normalize an OpenAI-compatible base URL into an endpoint URL.
 * @param {string} baseUrl
 * @param {string} suffix
 * @returns {string}
 */
function buildOpenAiEndpoint(baseUrl, suffix) {
    let clean = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!clean) throw new Error('请填写 API Base URL');
    if (clean.endsWith('/chat/completions') && suffix === '/chat/completions') return clean;
    if (clean.endsWith('/chat/completions') && suffix === '/models') {
        clean = clean.slice(0, -'/chat/completions'.length);
    }
    return `${clean}${suffix}`;
}

/**
 * Fetch available model IDs from a custom OpenAI-compatible endpoint.
 * @param {{ baseUrl: string, apiKey: string }} cfg
 * @returns {Promise<string[]>}
 */
export async function fetchCustomApiModels({ baseUrl, apiKey }) {
    const url = buildOpenAiEndpoint(baseUrl, '/models');
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(url, { method: 'GET', headers });
    if (!res.ok) {
        throw new Error(`拉取模型失败 (HTTP ${res.status})`);
    }
    const json = await res.json();
    const list = Array.isArray(json?.data) ? json.data : (Array.isArray(json?.models) ? json.models : []);
    return list
        .map((m) => (typeof m === 'string' ? m : String(m?.id || m?.name || '').trim()))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));
}

/**
 * Call a user-configured OpenAI-compatible API directly for worldbook organizing.
 * @param {{ baseUrl: string, apiKey: string, model: string, systemPrompt: string, userPrompt: string }} params
 * @returns {Promise<string>}
 */
export async function callCustomApiForOrganize({ baseUrl, apiKey, model, systemPrompt, userPrompt, signal }) {
    const cleanModel = String(model || '').trim();
    if (!cleanModel) throw new Error('请填写模型名称');
    const url = buildOpenAiEndpoint(baseUrl, '/chat/completions');
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const fetchOpts = {
        method: 'POST',
        headers,
        body: JSON.stringify({
            model: cleanModel,
            temperature: 0.2,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
            ],
        }),
    };
    if (signal) fetchOpts.signal = signal;
    const res = await fetch(url, fetchOpts);

    if (!res.ok) {
        let detail = '';
        try {
            detail = (await res.text()).slice(0, 180);
        } catch {
            // ignore
        }
        throw new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('');
    }
    throw new Error('自定义 API 未返回有效文本内容');
}

const _inFlightWorldReads = new Map();

/**
 * Fetch a single worldbook payload WITHOUT populating SillyTavern's persistent
 * in-memory `worldInfoCache`, so scanning 300+ worldbooks on mobile / TauriTavern iOS
 * lets GC reclaim every book immediately and prevents OOM crashes!
 * @param {string} worldName
 * @param {{ signal?: AbortSignal, bypassInFlight?: boolean }} [options]
 * @returns {Promise<any | null>}
 */
export async function writeWorldInfoDirect(worldName, data) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return { ok: false, error: '世界书名称为空' };
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { ok: false, error: '世界书数据无效' };
    }
    try {
        const res = await fetch('/api/worldinfo/edit', {
            method: 'POST',
            headers: buildRequestHeaders(),
            body: JSON.stringify({ name: clean, data }),
        });
        if (!res.ok) {
            return { ok: false, status: res.status, error: `写入世界书失败：HTTP ${res.status}` };
        }
        return { ok: true };
    } catch (err) {
        return { ok: false, error: `写入世界书失败：${err?.message || err}` };
    }
}

export async function fetchWorldInfoUncached(worldName, { signal, bypassInFlight = false, strict = false } = {}) {
    if (strict) bypassInFlight = true;
    const clean = String(worldName ?? '').trim();
    if (!clean) return null;
    if (!bypassInFlight && !signal && _inFlightWorldReads.has(clean)) {
        return _inFlightWorldReads.get(clean);
    }
    const reqPromise = (async () => {
        try {
            const res = await fetch('/api/worldinfo/get', {
                method: 'POST',
                headers: buildRequestHeaders(),
                body: JSON.stringify({ name: clean }),
                signal,
            });
            if (res.ok) return await res.json();
            if (strict && res.status !== 404) throw new Error('无法确认世界书是否存在');
            return null;
        } catch (error) {
            if (strict) throw error;
            return null;
        }
    })();
    if (!bypassInFlight && !signal) {
        _inFlightWorldReads.set(clean, reqPromise);
        try {
            return await reqPromise;
        } finally {
            if (_inFlightWorldReads.get(clean) === reqPromise) {
                _inFlightWorldReads.delete(clean);
            }
        }
    }
    return reqPromise;
}

/**
 * Low-memory, streaming cross-worldbook entry search designed for large libraries
 * (including mobile WKWebView / TauriTavern iOS):
 * - Bypasses `worldInfoCache` so each worker holds at most one raw book.
 * - Yields every 8 books or 16ms so UI & Stop button stay responsive.
 * - Emits matches incrementally per book as soon as found.
 *
 * @param {object} params
 * @param {string[]} params.worldNames
 * @param {(payload: any, worldName: string) => { hits: any[], totalMatchesInBook: number }} params.matcher
 * @param {number} [params.concurrency=4]
 * @param {{ cancelled: boolean }} [params.signal]
 * @param {(result: { worldName: string, hits: any[], totalMatchesInBook: number }) => void} [params.onBookResult]
 * @param {(info: { done: number, total: number, hitCount: number, matchedBooks: number, currentName: string }) => void} [params.onProgress]
 * @returns {Promise<{ done: number, total: number, hitCount: number, matchedBooks: number, cancelled: boolean, capped: boolean }>}
 */
export async function searchWorldbookEntriesStream({
    worldNames = [], matcher, concurrency = 4, signal, onBookResult, onProgress, cache,
    readBook = fetchWorldInfoUncached,
}) {
    const list = Array.isArray(worldNames) ? worldNames : [];
    const total = list.length;
    const workers = Math.max(1, Math.min(isLowMemMobile() ? 3 : 4, Math.trunc(concurrency) || 4));
    const abortSignal = signal?.abortSignal
        || (typeof AbortSignal !== 'undefined' && signal instanceof AbortSignal ? signal : undefined);
    const stopped = () => Boolean(signal?.cancelled || abortSignal?.aborted);
    let done = 0, hitCount = 0, matchedBooks = 0, cursor = 0;
    let yieldedAt = Date.now(), yieldedDone = 0, pause = null;
    async function worker() {
        while (cursor < total && !stopped()) {
            const worldName = list[cursor++];
            let payload;
            try {
                const cached = cache?.get(worldName);
                payload = cached ?? await readBook(worldName,
                    abortSignal ? { signal: abortSignal, bypassInFlight: true } : undefined);
                if (stopped()) return;
                const result = payload && matcher(payload, worldName);
                if (result?.hits?.length) {
                    if (!cached) cache?.set(worldName, payload);
                    hitCount += result.hits.length;
                    matchedBooks++;
                    onBookResult?.({ worldName, hits: result.hits, totalMatchesInBook: result.totalMatchesInBook || result.hits.length });
                }
            } catch (error) {
                if (!stopped()) throw error;
                return;
            } finally {
                payload = null;
            }
            done++;
            onProgress?.({ done, total, hitCount, matchedBooks, currentName: worldName });
            // WHY: Share one yield across workers instead of sleeping after every mobile request.
            if (!pause && (done - yieldedDone >= 8 || Date.now() - yieldedAt >= 16)) {
                pause = new Promise(resolve => setTimeout(resolve, 0)).then(() => {
                    yieldedAt = Date.now();
                    yieldedDone = done;
                    pause = null;
                });
            }
            if (pause) await pause;
        }
    }
    await Promise.all(Array.from({ length: Math.min(workers, total) }, worker));
    return { done, total, hitCount, matchedBooks, cancelled: stopped(), capped: false };
}

/**
 * Discard queued `wbo:worldbook-renamed` bridge events (both forward and reverse)
 * for forward rename pairs that were successfully rolled back BEFORE `flushWorldInfoListRefresh()`.
 * Note: If a forward rename was already flushed before rollback (e.g. post-batch rollback),
 * its forward event is no longer in `_pendingRenamedEvents`, so the reverse rollback event
 * is preserved so companion extensions can revert the book name cleanly.
 *
 * @param {Array<{ oldName: string, newName: string }>} rolledBackPairs
 * @returns {number} number of discarded pending event entries
 */
export function discardPendingRenamedEventsForRollback(rolledBackPairs = []) {
    if (!Array.isArray(rolledBackPairs) || rolledBackPairs.length === 0) return 0;
    const cancelKeys = new Set();
    for (const p of rolledBackPairs) {
        const o = String(p?.oldName ?? '').trim();
        const n = String(p?.newName ?? '').trim();
        if (!o || !n) continue;
        const fwdKey = `${o}\0${n}`;
        const hasPendingForward = _pendingRenamedEvents.some((ev) => `${ev.oldName}\0${ev.newName}` === fwdKey);
        if (hasPendingForward) {
            cancelKeys.add(fwdKey);
            cancelKeys.add(`${n}\0${o}`);
        }
    }
    if (cancelKeys.size === 0) return 0;
    let removed = 0;
    for (let i = _pendingRenamedEvents.length - 1; i >= 0; i -= 1) {
        const ev = _pendingRenamedEvents[i];
        if (cancelKeys.has(`${ev.oldName}\0${ev.newName}`)) {
            _pendingRenamedEvents.splice(i, 1);
            removed += 1;
        }
    }
    return removed;
}

/**
 * Clear all queued `wbo:worldbook-renamed` bridge events without emitting them.
 */
export function clearPendingRenamedEvents() {
    _pendingRenamedEvents.length = 0;
}

/**
 * Flush SillyTavern's worldbook list once after a batch of file renames/deletes,
 * and emit any queued `wbo:worldbook-renamed` bridge events strictly AFTER `world_names` refreshes.
 */
export async function flushWorldInfoListRefresh() {
    if (_renameRefreshTimer) {
        clearTimeout(_renameRefreshTimer);
        _renameRefreshTimer = 0;
    }
    const ctx = getHostContext();
    await ensureWorldInfoModule();
    saveSettings();
    const updateListFn = ctx?.updateWorldInfoList || _worldInfoModule?.updateWorldInfoList;
    if (typeof updateListFn === 'function') {
        try { await updateListFn(); } catch { /* ignore */ }
    }
    const pendingRenames = _pendingRenamedEvents.splice(0, _pendingRenamedEvents.length);
    for (const ev of pendingRenames) {
        emitBridgeEvent('wbo:worldbook-renamed', ev);
    }
}

/**
 * Truly rename a worldbook on disk AND migrate all live bindings safely:
 * 1. Save new file first (abort before deleting old if anything fails or collides)
 * 2. Update character primary bindings and retain both files if any write fails
 * 3. Update all User Persona bindings (`power_user.persona_descriptions` + active persona)
 * 4. Update all character extra bindings (`world_info.charLore[].extraBooks`)
 * 5. Update current chat binding (`chat_metadata.world_info`)
 * 6. Update active global selection (`selected_world_info`) & plugin metadata
 * 7. Delete old file (and refresh host list unless `deferRefresh: true` for fast batch mode)
 *
 * @param {string} oldName
 * @param {string} newName
 * @param {Record<string, any>} pluginSettings
 * @param {{ deferRefresh?: boolean, existingNamesSet?: Set<string> | null }} [opts]
 * @returns {Promise<{ ok: boolean, error?: string, migrated?: { chars: number, extras: number, personas: number, currentChat: boolean, globalActive: boolean } }>}
 */
async function realRenameWorldbookUnlocked(oldName, newName, pluginSettings, { deferRefresh = false, existingNamesSet = null } = {}) {
    const cleanOld = String(oldName ?? '').trim();
    const cleanNew = String(newName ?? '').trim();
    if (!cleanOld || !cleanNew) return { ok: false, error: '名称不能为空' };
    if (cleanOld === cleanNew) return { ok: true, migrated: { chars: 0, extras: 0, personas: 0, currentChat: false, globalActive: false } };
    // WHY: Windows/macOS/mobile filesystems are case-insensitive; writing `newName` then deleting
    // `oldName` when they differ only by case would permanently delete the worldbook file!
    if (cleanOld.toLowerCase() === cleanNew.toLowerCase()) {
        return { ok: false, error: '暂不支持仅修改大小写重命名，避免大小写不敏感文件系统误删原文件' };
    }

    const newNameCheck = validateWorldbookFileName(cleanNew);
    if (!newNameCheck.ok) return { ok: false, error: newNameCheck.error };

    const ctx = getHostContext();
    await ensureWorldInfoModule();
    await ensurePowerUserModule();

    const localConflict = existingNamesSet ? findCaseInsensitiveName(cleanNew, existingNamesSet) : '';
    if (localConflict) {
        return { ok: false, error: `已存在同名世界书「${localConflict}」（不区分大小写）` };
    }
    const diskNames = await fetchWorldbookDirectoryNames({ includeInternal: true });
    if (!Array.isArray(diskNames)) {
        return { ok: false, error: '无法核对最新世界书目录，已阻止重命名写入' };
    }
    if (!hasUniqueExactWorldbookName(diskNames, cleanOld)) {
        return { ok: false, error: `原世界书「${cleanOld}」已不存在或标识不唯一，已阻止重命名` };
    }
    const diskConflict = findCaseInsensitiveName(cleanNew, diskNames);
    if (diskConflict) {
        return { ok: false, error: `已存在同名世界书「${diskConflict}」（不区分大小写）` };
    }

    // Step 1: Load original worldbook content without bloating host `worldInfoCache`
    // (critical on memory-constrained mobile WebViews like TauriTavern iOS).
    let data = await fetchWorldInfoUncached(cleanOld, { bypassInFlight: true });
    if (!data || typeof data !== 'object' || !('entries' in data)) {
        return { ok: false, error: `无法读取原世界书「${cleanOld}」` };
    }

    // Step 2: Save to new filename FIRST (never delete old before new succeeds!)
    // Always write via `/api/worldinfo/edit` directly so ST doesn't duplicate the book in
    // `worldInfoCache` or run `updateWorldInfoList()` twice during a single rename.
    try {
        const saveRes = await fetch('/api/worldinfo/edit', {
            method: 'POST',
            headers: buildRequestHeaders(),
            body: JSON.stringify({ name: cleanNew, data }),
        });
        if (!saveRes.ok) throw new Error(`HTTP ${saveRes.status}`);
    } catch (err) {
        return { ok: false, error: `写入新世界书失败：${err?.message || err}` };
    }
    const afterCreateNames = await fetchWorldbookDirectoryNames({ includeInternal: true });
    if (!Array.isArray(afterCreateNames)
        || !hasUniqueExactWorldbookName(afterCreateNames, cleanOld)
        || !hasUniqueExactWorldbookName(afterCreateNames, cleanNew)) {
        if (existingNamesSet && Array.isArray(afterCreateNames)
            && hasUniqueExactWorldbookName(afterCreateNames, cleanNew)) existingNamesSet.add(cleanNew);
        return {
            ok: false,
            migratedToNew: Array.isArray(afterCreateNames) && hasUniqueExactWorldbookName(afterCreateNames, cleanNew),
            error: '无法重新核对重命名后的世界书目录，已保留原世界书并阻止后续改绑与删除',
            migrated: { chars: 0, extras: 0, personas: 0, currentChat: false, globalActive: false },
        };
    }
    // Release potentially large worldbook payload immediately for mobile GC before list refresh
    data = null;

    const migrated = {
        chars: 0,
        extras: 0,
        personas: 0,
        currentChat: false,
        globalActive: false,
    };

    const primary = await migratePrimaryWorldbookBindings(
        getCharactersInMemory(),
        pluginSettings?.cachedCharBindings,
        cleanOld,
        cleanNew,
        buildRequestHeaders,
        (avatar) => fetchFullCharacterOnDemand(avatar, { fresh: false }),
        (avatar, migrate) => withCharacterWorldbookBindingLock(avatar, migrate),
    );
    migrated.chars = primary.count;
    // WHY: The old file is still required by any character whose primary binding failed to save.
    if (primary.failures.length > 0) {
        if (existingNamesSet) existingNamesSet.add(cleanNew);
        if (!deferRefresh) {
            try { saveSettings(); } catch { /* The partial rename still needs to be reported. */ }
            const updateListFn = ctx?.updateWorldInfoList || _worldInfoModule?.updateWorldInfoList;
            if (typeof updateListFn === 'function') {
                try { await updateListFn(); } catch { /* ignore */ }
            }
        }
        const failures = primary.failures.map(({ avatar, error }) => `${avatar}（${error}）`).join('、');
        return {
            ok: false,
            bindingFailures: primary.failures,
            error: `已创建「${cleanNew}」，旧文件「${cleanOld}」仍保留。以下角色的主要知识书迁移失败：${failures}。请重新扫描并核对两本书的绑定，再处理旧文件。`,
            migrated,
        };
    }

    const activeField = globalThis.document?.getElementById('character_world');
    if (activeField && activeField.value === cleanOld) {
        activeField.value = cleanNew;
        try { _worldInfoModule?.setWorldInfoButtonClass?.(undefined, true); } catch { /* ignore */ }
    }

    // Step 3: Migrate character extra bindings (`world_info.charLore`)
    const charLore = _worldInfoModule?.world_info?.charLore;
    if (Array.isArray(charLore)) {
        for (const item of charLore) {
            if (Array.isArray(item?.extraBooks) && item.extraBooks.includes(cleanOld)) {
                item.extraBooks = [...new Set(item.extraBooks.map((b) => (b === cleanOld ? cleanNew : b)))];
                migrated.extras += 1;
            }
        }
    }

    // Step 4: Migrate User Persona bindings (`power_user.persona_descriptions` + active persona)
    const pu = getPowerUserSettings();
    if (pu) {
        if (pu.persona_description_lorebook === cleanOld) {
            pu.persona_description_lorebook = cleanNew;
        }
        const descs = pu.persona_descriptions;
        if (descs && typeof descs === 'object') {
            for (const desc of Object.values(descs)) {
                if (desc && typeof desc === 'object' && desc.lorebook === cleanOld) {
                    desc.lorebook = cleanNew;
                    migrated.personas += 1;
                }
            }
        }
    }

    // Step 5: Migrate current chat-bound worldbook (`chatMetadata.world_info`)
    if (ctx?.chatMetadata?.world_info === cleanOld) {
        ctx.chatMetadata.world_info = cleanNew;
        migrated.currentChat = true;
        if (typeof ctx.saveMetadata === 'function') {
            try {
                await ctx.saveMetadata();
            } catch (err) {
                // Metadata persistence failed: restore the in-memory chat binding too, otherwise
                // the chat points at the new name while global selection/plugin settings still use old.
                ctx.chatMetadata.world_info = cleanOld;
                migrated.currentChat = false;
                if (existingNamesSet) existingNamesSet.add(cleanNew);
                try { saveSettings(); } catch { /* best-effort persist earlier migrations */ }
                if (!deferRefresh) {
                    const updateListFn = ctx?.updateWorldInfoList || _worldInfoModule?.updateWorldInfoList;
                    if (typeof updateListFn === 'function') {
                        try { await updateListFn(); } catch { /* ignore */ }
                    }
                }
                const message = `已创建「${cleanNew}」，但聊天绑定元数据保存失败：${err?.message || err}。旧文件「${cleanOld}」已保留，请重新尝试重命名或扫描核对绑定。`;
                showToast('warning', message);
                return {
                    ok: false,
                    migratedToNew: true,
                    metadataSaveFailed: true,
                    error: message,
                    migrated,
                };
            }
        }
    }

    // Preserve global active status.
    const wasGlobalActive = getActiveGlobalWorldSet().has(cleanOld);
    if (wasGlobalActive && Array.isArray(_worldInfoModule?.selected_world_info)) {
        const idx = _worldInfoModule.selected_world_info.indexOf(cleanOld);
        if (idx >= 0) {
            _worldInfoModule.selected_world_info[idx] = cleanNew;
            migrated.globalActive = true;
        }
    }

    // Migrate plugin metadata and save host settings.
    if (pluginSettings) {
        migrateSettingsOnWorldRename(pluginSettings, cleanOld, cleanNew);
    }
    if (!deferRefresh) {
        saveSettings();
    }

    // Delete the old file and refresh the host list (deferred in batch mode).
    const beforeDeleteNames = await fetchWorldbookDirectoryNames();
    if (!Array.isArray(beforeDeleteNames)
        || !hasUniqueExactWorldbookName(beforeDeleteNames, cleanOld)
        || !hasUniqueExactWorldbookName(beforeDeleteNames, cleanNew)) {
        return {
            ok: false,
            migratedToNew: true,
            error: '无法重新核对重命名后的世界书目录，已阻止删除原世界书',
            migrated,
        };
    }
    try {
        const delRes = await fetch('/api/worldinfo/delete', {
            method: 'POST',
            headers: buildRequestHeaders(),
            body: JSON.stringify({ name: cleanOld }),
        });
        if (!delRes.ok) {
            throw new Error(`HTTP ${delRes.status}`);
        }
    } catch (err) {
        if (existingNamesSet) existingNamesSet.add(cleanNew);
        return {
            ok: false,
            migratedToNew: true,
            deleteOldFailed: true,
            error: `已创建新文件并迁移绑定，但删除旧文件失败：${err?.message || err}`,
            migrated,
        };
    }

    deleteWorldInfoCacheEntry(_worldInfoModule?.worldInfoCache, cleanOld);
    deleteWorldInfoCacheEntry(ctx?.worldInfoCache, cleanOld);

    if (existingNamesSet) {
        existingNamesSet.delete(cleanOld);
        existingNamesSet.add(cleanNew);
    }

    if (deferRefresh) {
        _pendingRenamedEvents.push({ oldName: cleanOld, newName: cleanNew });
    } else {
        const updateListFn = ctx?.updateWorldInfoList || _worldInfoModule?.updateWorldInfoList;
        if (typeof updateListFn === 'function') {
            try { await updateListFn(); } catch { /* ignore */ }
        }
        emitBridgeEvent('wbo:worldbook-renamed', { oldName: cleanOld, newName: cleanNew });
    }

    return { ok: true, migrated };
}

/** 改名重入锁：TauriTavern / iOS WebView 上并发读写同名文件会直接闪退。 */
let _renameInFlight = null;
/** 延迟刷新合并器：一批改名只触发一次宿主列表重绘。 */
let _renameRefreshTimer = 0;

function scheduleRenameListRefresh() {
    if (typeof setTimeout !== 'function') return;
    if (_renameRefreshTimer) clearTimeout(_renameRefreshTimer);
    _renameRefreshTimer = setTimeout(() => {
        _renameRefreshTimer = 0;
        const events = _pendingRenamedEvents.splice(0, _pendingRenamedEvents.length);
        if (events.length === 0) return;
        const ctx = getHostContext();
        const updateListFn = ctx?.updateWorldInfoList || _worldInfoModule?.updateWorldInfoList;
        if (typeof updateListFn === 'function') {
            try { Promise.resolve(updateListFn()).catch(() => {}); } catch { /* ignore */ }
        }
        for (const ev of events) emitBridgeEvent('wbo:worldbook-renamed', ev);
    }, 260);
}

/**
 * 世界书重命名（带防重入锁 + 单次延迟刷新 + 可读错误）。
 * 串行执行、先写新文件再删旧文件（见 {@link realRenameWorldbookUnlocked}），
 * 失败时回传中文原因而不是把异常抛给宿主（宿主抛出会直接白屏）。
 */
export async function realRenameWorldbook(oldName, newName, pluginSettings, opts = {}) {
    if (_renameInFlight) {
        return { ok: false, error: `正在改名「${_renameInFlight}」，请稍候再试` };
    }
    const cleanOld = String(oldName ?? '').trim();
    const cleanNew = String(newName ?? '').trim();
    _renameInFlight = cleanOld || '世界书';
    try {
        const lockKeys = [...new Set([cleanOld.toLowerCase(), cleanNew.toLowerCase()].filter(Boolean))].sort();
        const run = () => realRenameWorldbookUnlocked(oldName, newName, pluginSettings, opts);
        let res;
        if (lockKeys.length === 2) {
            res = await withWorldbookWriteLock(lockKeys[0], () => withWorldbookWriteLock(lockKeys[1], run));
        } else if (lockKeys.length === 1) {
            res = await withWorldbookWriteLock(lockKeys[0], run);
        } else {
            res = await run();
        }
        if (res?.ok && opts.debounceRefresh) scheduleRenameListRefresh();
        return res;
    } catch (err) {
        return { ok: false, error: `改名失败：${err?.message || err}` };
    } finally {
        _renameInFlight = null;
    }
}

/** Resolve one charLore key without stripping a dot from an orphan key such as `a.old`. */
export function resolveCharLoreEntryKey(charKeyOrAvatar, charLore = [], exactCharLoreName = '') {
    const explicit = String(exactCharLoreName ?? '').trim();
    if (explicit) return explicit;
    const requested = String(charKeyOrAvatar ?? '').trim();
    if (!requested) return '';
    if (Array.isArray(charLore) && charLore.some((entry) => String(entry?.name ?? '').trim() === requested)) {
        return requested;
    }
    return charaFileName(requested) || requested;
}

export function isCharLoreEntryOrphan(charLoreName, characters = []) {
    const exactKey = String(charLoreName ?? '').trim();
    if (!exactKey || !Array.isArray(characters) || characters.length === 0) return false;
    return !characters.some((card) => charaFileName(card?.avatar) === exactKey);
}

/**
 * Remove a specific extra worldbook binding from `world_info.charLore` for a character
 * (also works for deleted/orphan character entries!).
 * @param {string} charKeyOrAvatar
 * @param {string} worldName
 * @param {{ deferSave?: boolean }} [opts]
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
export async function unbindExtraWorldbookFromChar(charKeyOrAvatar, worldName, {
    deferSave = false,
    exactCharLoreName = '',
    requireOrphan = false, captureUndo = false, requireUndo = false,
} = {}) {
    const cleanWorld = String(worldName ?? '').trim();
    const requestedKey = String(charKeyOrAvatar ?? '').trim();
    if (!requestedKey || !cleanWorld) return { ok: false, error: '参数无效' };

    return withCharacterWorldbookBindingLock(requestedKey, async () => {
        await ensureWorldInfoModule();
        const charLore = _worldInfoModule?.world_info?.charLore;
        if (!Array.isArray(charLore)) {
            return { ok: false, error: '未能访问酒馆附加世界书列表' };
        }
        const exactKey = resolveCharLoreEntryKey(requestedKey, charLore, exactCharLoreName);
        if (requireOrphan && !isCharLoreEntryOrphan(exactKey, getCharactersInMemory())) {
            return { ok: false, stale: true, error: '该角色卡已重新出现，请重新扫描后清理' };
        }

        if (requireUndo && (requireOrphan || exactKey !== charaFileName(requestedKey)
            || !(await fetchWorldbookDirectoryNames())?.includes(cleanWorld))) {
            return { ok: false, stale: true, error: '无法确认有效可恢复的附加绑定，请重新扫描' };
        }
        const undoBinding = (captureUndo || requireUndo) && !requireOrphan
            ? makeUnbindUndo(requestedKey, 'extra', cleanWorld, await inspectCharacterWorldbookBinding(requestedKey))
            : null;
        if (requireUndo && !undoBinding) return { ok: false, stale: true, error: '无法确认当前有效附加绑定，请重新扫描' };
        let removed = false;
        for (let i = charLore.length - 1; i >= 0; i -= 1) {
            const entry = charLore[i];
            const entryKey = String(entry?.name ?? '').trim();
            if (entryKey !== exactKey) continue;
            if (Array.isArray(entry.extraBooks) && entry.extraBooks.includes(cleanWorld)) {
                entry.extraBooks = entry.extraBooks.filter((b) => b !== cleanWorld);
                removed = true;
                if (entry.extraBooks.length === 0) {
                    charLore.splice(i, 1);
                }
            }
        }

        if (!removed) {
            return { ok: false, error: '未找到对应的附加世界书绑定记录' };
        }

        if (!deferSave) {
            saveSettings();
        }
        const verified = await verifyUnboundBinding(undoBinding);
        return verified ? { ok: true, undoBinding } : { ok: true };
    });
}

function hasWorldbookForBinding(worldName) {
    const names = getHostContext()?.getWorldInfoNames?.() ?? _worldInfoModule?.world_names;
    return (Array.isArray(names) ? names : getWorldNames()).includes(worldName);
}

function readPrimaryWorldbook(card) {
    const world = card?.data?.extensions?.world;
    return typeof world === 'string' ? world.trim() : '';
}

/** Only the binding fields participate in the undo version check. */
export function characterBindingSnapshot(binding) {
    if (!binding) return null;
    const primary = String(binding.primary ?? '').trim();
    const extraBooks = [...new Set((Array.isArray(binding.extraBooks) ? binding.extraBooks : [])
        .filter(value => typeof value === 'string').map(value => value.trim()).filter(value => value && value !== primary))];
    return { primary, extraBooks };
}

export function sameCharacterBindingSnapshot(a, b) {
    const left = characterBindingSnapshot(a), right = characterBindingSnapshot(b);
    return Boolean(left && right && left.primary === right.primary
        && left.extraBooks.length === right.extraBooks.length
        && left.extraBooks.every((book, index) => book === right.extraBooks[index]));
}

function makeUnbindUndo(avatar, kind, worldName, binding) {
    const before = characterBindingSnapshot(binding);
    if (!before || (kind === 'primary' ? before.primary !== worldName : !before.extraBooks.includes(worldName))) return null;
    const after = kind === 'primary' ? { ...before, primary: '' }
        : { ...before, extraBooks: before.extraBooks.filter(name => name !== worldName) };
    return { avatar, kind, worldName, before, after };
}

async function verifyUnboundBinding(record) {
    if (!record) return false;
    try { return sameCharacterBindingSnapshot(await inspectCharacterWorldbookBinding(record.avatar), record.after); }
    catch { return false; }
}

export async function restoreUnboundCharacterWorldbook(record, settings) {
    if (!record?.before || !record?.after) return { ok: false, stale: true, error: '绑定记录缺失' };
    return bindWorldbookToCharacter(record.avatar, record.worldName, {
        kind: record.kind, expectedPrimary: record.after.primary, expectedBinding: record.after,
        restoreExtraOrder: record.kind === 'extra' ? record.before.extraBooks : null, settings,
    });
}

export async function inspectCharacterWorldbookBinding(avatar) {
    if (!getCharactersInMemory().some((card) => card?.avatar === avatar)) return null;
    const card = await fetchFullCharacterOnDemand(avatar, { fresh: true });
    if (card?.avatar !== avatar || !card.data || card.shallow) return null;
    const key = charaFileName(avatar);
    const lore = getCharLoreEntries().find(item => item?.name === key);
    const cleanList = values => Array.isArray(values)
        ? [...new Set(values.filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean))] : [];
    const primary = readPrimaryWorldbook(card);
    return {
        avatar, name: card.name || card.data.name || key, primary,
        extraBooks: cleanList(lore?.extraBooks ?? card.data.extensions?.extraBooks ?? card.data.extraBooks ?? card.extraBooks)
            .filter(book => book !== primary),
        description: String(card.data.description ?? card.description ?? '').trim(),
        creatorNotes: String(card.data.creator_notes ?? card.creator_notes ?? card.creatorcomment ?? '').trim(),
        tags: cleanList(card.data.tags ?? card.tags),
    };
}

/**
 * Bind one reviewed character/book pair. A primary write requires the previously
 * displayed name, including the empty string when the character has no primary.
 */
export async function bindWorldbookToCharacter(avatar, worldName, { kind, expectedPrimary, expectedBinding, restoreExtraOrder, settings, _bypassPendingLock = false } = {}) {
    if (kind !== 'primary' && kind !== 'extra') return { ok: false, error: '请先选择绑定方式' };
    if (!avatar || !getCharactersInMemory().some((card) => card?.avatar === avatar)) {
        return { ok: false, error: '找不到这张角色卡，请重新选择' };
    }
    if (!worldName || !hasWorldbookForBinding(worldName)) {
        return { ok: false, error: '找不到这本世界书。请回角色的发布处找，导入后再绑定。' };
    }
    let releaseBindingLock = null;
    let bindingGate = null;
    const bindingLockKey = String(avatar ?? '').trim();
    if (!_bypassPendingLock) {
        if (_pendingCharacterWorldbookBindings.has(bindingLockKey)) return { ok: false, error: '正在保存这张角色卡，请稍等' };
        bindingGate = new Promise((resolve) => { releaseBindingLock = resolve; });
        _pendingCharacterWorldbookBindings.set(bindingLockKey, bindingGate);
    }

    try {
        const card = await fetchFullCharacterOnDemand(avatar, { fresh: true });
        if (card?.avatar !== avatar || !card.data || card.shallow) {
            return { ok: false, error: '读不到这张角色卡，请重新选择' };
        }
        const worldInfoModule = kind === 'extra' || expectedBinding ? await ensureWorldInfoModule() : _worldInfoModule;
        if (!getCharactersInMemory().some((current) => current?.avatar === avatar)) {
            return { ok: false, error: '找不到这张角色卡，请重新选择' };
        }
        if (!hasWorldbookForBinding(worldName)) {
            return { ok: false, error: '找不到这本世界书。请回角色的发布处找，导入后再绑定。' };
        }
        const primary = readPrimaryWorldbook(card);
        if (expectedBinding) {
            const lore = worldInfoModule?.world_info?.charLore?.find(item => item?.name === charaFileName(avatar));
            const current = { primary, extraBooks: lore?.extraBooks ?? card.data.extensions?.extraBooks ?? card.data.extraBooks ?? card.extraBooks };
            if (!sameCharacterBindingSnapshot(current, expectedBinding)) {
                return { ok: false, stale: true, error: '解除绑定后角色绑定已变化，未覆盖新改动' };
            }
            if (kind === 'extra' && restoreExtraOrder) {
                const proposed = characterBindingSnapshot({ primary, extraBooks: restoreExtraOrder });
                const removed = proposed?.extraBooks.filter(name => name !== worldName);
                if (!proposed?.extraBooks.includes(worldName) || !sameCharacterBindingSnapshot({ primary, extraBooks: removed }, expectedBinding)) {
                    return { ok: false, stale: true, error: '无法核对原附加书顺序' };
                }
            }
        }

        if (kind === 'extra') {
            if (primary === worldName) return { ok: true, already: true };
            const worldInfo = worldInfoModule?.world_info;
            const key = charaFileName(avatar);
            if (!key || !worldInfo || typeof getHostContext()?.saveSettingsDebounced !== 'function' ||
                (worldInfo.charLore != null && !Array.isArray(worldInfo.charLore))) {
                return { ok: false, error: '酒馆的附加世界书列表暂不可用' };
            }
            const charLore = worldInfo.charLore ?? [];
            const entry = charLore.find((item) => item?.name === key);
            const originalBooks = entry?.extraBooks;
            const previous = Array.isArray(originalBooks) ? originalBooks : [];
            if (previous.includes(worldName)) return { ok: true, already: true };
            const originalLore = worldInfo.charLore;
            const nextBooks = expectedBinding && restoreExtraOrder ? [...restoreExtraOrder] : [...previous, worldName];
            if (entry) entry.extraBooks = nextBooks;
            else charLore.push({ name: key, extraBooks: nextBooks });
            worldInfo.charLore = charLore;
            try {
                saveSettings();
            } catch (error) {
                if (entry) entry.extraBooks = originalBooks;
                else charLore.pop();
                worldInfo.charLore = originalLore;
                throw error;
            }
            return { ok: true };
        }

        if (expectedPrimary !== primary) {
            return { ok: false, stale: true, error: '主世界书已变化，请重新核对后再绑定' };
        }
        if (primary === worldName) return { ok: true, already: true };
        const result = await fetch('/api/characters/merge-attributes', {
            method: 'POST',
            headers: buildRequestHeaders(),
            body: JSON.stringify({ avatar, data: { extensions: { world: worldName } } }),
        });
        if (!result.ok) return { ok: false, error: `酒馆保存失败（HTTP ${result.status}）` };

        const current = getCharactersInMemory().find((item) => item?.avatar === avatar);
        if (current?.data && !current.shallow) {
            (current.data.extensions ||= {}).world = worldName;
        }
        if (settings) {
            const savedCard = { ...card, data: { ...card.data, extensions: { ...card.data.extensions, world: worldName } } };
            settings.cachedCharBindings = updateCachedCharBindings(settings.cachedCharBindings, [savedCard], { pruneDeleted: false }).cached;
        }
        if (getCurrentCharacterAvatar() === avatar && getHostContext()?.menuType !== 'create') {
            const field = globalThis.document?.getElementById('character_world');
            if (field && field.value === primary) {
                field.value = worldName;
                // The native indicator is optional and runs after the card is saved.
                try { worldInfoModule?.setWorldInfoButtonClass?.(undefined, true); } catch { /* ignore */ }
            }
        }
        return { ok: true };
    } catch {
        return { ok: false, error: '保存失败，请确认酒馆可用后重试' };
    } finally {
        if (!_bypassPendingLock) {
            releaseBindingLock?.();
            if (_pendingCharacterWorldbookBindings.get(bindingLockKey) === bindingGate) {
                _pendingCharacterWorldbookBindings.delete(bindingLockKey);
            }
        }
    }
}

export async function fetchWorldbookDirectoryNames({ includeInternal = false } = {}) {
    const filterList = (list) => [...new Set(
        list
            .map((name) => String(name ?? '').trim())
            .filter((name) => Boolean(name) && (includeInternal || !isInternalPluginWorldbook(name))),
    )];
    const postJson = async (path) => {
        try {
            const res = await fetch(path, {
                method: 'POST',
                headers: buildRequestHeaders(),
                body: '{}',
            });
            return res.ok ? await res.json() : null;
        } catch {
            return null;
        }
    };
    const catalog = await postJson('/api/worldinfo/list');
    if (Array.isArray(catalog) && catalog.every((book) => typeof book?.file_id === 'string')) {
        return filterList(catalog.map((book) => book.file_id));
    }
    const settings = await postJson('/api/settings/get');
    if (Array.isArray(settings?.world_names)) {
        return filterList(settings.world_names);
    }
    return null;
}

/**
 * Read one fresh snapshot for a dedup deletion batch. Failed reads remain attached to their
 * avatar so callers can block only when a failed card is one of that batch's candidates.
 */
export async function getPrimaryWorldbookBindingSnapshotForDedup({ onProgress, avatars = null } = {}) {
    const characters = getCharactersInMemory();
    const characterTargetsByAvatar = new Map();
    for (const card of Array.isArray(characters) ? characters : []) {
        const avatar = String(card?.avatar ?? '').trim();
        if (!avatar || characterTargetsByAvatar.has(avatar)) continue;
        characterTargetsByAvatar.set(avatar, { avatar, name: String(card?.name || card?.data?.name || '').trim() });
    }
    const characterTargets = [...characterTargetsByAvatar.values()];
    const requestedAvatars = avatars == null
        ? null
        : new Set(Array.from(avatars, (avatar) => String(avatar ?? '').trim()).filter(Boolean));
    const targets = requestedAvatars
        ? characterTargets.filter((card) => requestedAvatars.has(card.avatar))
        : characterTargets;
    const startAvatarSet = new Set(characterTargets.map((card) => card.avatar));
    const records = [];
    const failedAvatars = [];
    const batchSize = isLowMemMobile() ? 1 : 2;
    let done = 0;
    for (let index = 0; index < targets.length; index += batchSize) {
        const batch = targets.slice(index, index + batchSize);
        const summaries = await Promise.all(batch.map(async (target) => {
            const full = await fetchFullCharacterOnDemand(target.avatar, { fresh: true, allowUnshallow: false });
            if (full?.avatar !== target.avatar || !full.data || full.shallow) return null;
            const rawPrimary = full.data?.extensions?.world;
            return {
                avatar: target.avatar,
                primary: typeof rawPrimary === 'string' && rawPrimary.trim() ? rawPrimary.trim() : null,
            };
        }));
        for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
            done += 1;
            onProgress?.(done, targets.length, batch[batchIndex].name);
            if (!summaries[batchIndex]) failedAvatars.push(batch[batchIndex].avatar);
            else records.push(summaries[batchIndex]);
        }
        if (done < targets.length) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const latestCharacters = getCharactersInMemory();
    const liveAvatars = [...new Set((Array.isArray(latestCharacters) ? latestCharacters : [])
        .map((card) => String(card?.avatar ?? '').trim()).filter(Boolean))];
    return {
        records,
        failedAvatars,
        startAvatars: [...startAvatarSet],
        liveAvatars,
        total: done,
    };
}

/**
 * Return only avatars whose lightweight live or persisted binding state changed after the
 * shared fresh snapshot. Callers fresh-read this small set before authorizing source deletion.
 */
export function getPrimaryWorldbookBindingChangeCandidatesForDedup(snapshot, worldName) {
    const cleanWorld = String(worldName ?? '').trim();
    if (!snapshot || !cleanWorld) return [];
    const baselineByAvatar = new Map((snapshot.records || []).map((record) => [record.avatar, record]));
    const baselineAvatarSet = new Set(snapshot.startAvatars || []);
    const cachedBindings = getSettings()?.cachedCharBindings || {};
    const changedAvatars = new Set();
    const normalizePrimary = (value) => typeof value === 'string' && value.trim() ? value.trim() : null;

    for (const card of getCharactersInMemory()) {
        const avatar = String(card?.avatar ?? '').trim();
        if (!avatar) continue;
        const baseline = baselineByAvatar.get(avatar);
        const isNew = !baselineAvatarSet.has(avatar);
        const hasLivePrimary = !card?.shallow && Boolean(card?.data && typeof card.data === 'object');
        const livePrimary = hasLivePrimary ? normalizePrimary(card.data?.extensions?.world) : null;
        const cached = cachedBindings?.[avatar];
        const hasCachedPrimary = Boolean(cached && Object.hasOwn(cached, 'primary'));
        const cachedPrimary = hasCachedPrimary ? normalizePrimary(cached.primary) : null;

        if (isNew
            || (baseline && hasLivePrimary && livePrimary !== baseline.primary)
            || (baseline && hasCachedPrimary && cachedPrimary !== baseline.primary)
            || (hasLivePrimary && hasCachedPrimary && livePrimary !== cachedPrimary)
            || livePrimary === cleanWorld
            || cachedPrimary === cleanWorld) {
            changedAvatars.add(avatar);
        }
    }
    return [...changedAvatars];
}

/** Fresh binding summary; an optional shared snapshot avoids rescanning the full character list. */
export async function getPrimaryWorldbookBindingAvatarsForDedup(worldName, {
    onProgress,
    expectedBindings = null,
    snapshot = null,
    avatars = null,
} = {}) {
    const cleanWorld = String(worldName ?? '').trim();
    if (!cleanWorld) return { ok: false, avatars: [], error: '世界书名称为空' };
    const expectedEntries = expectedBindings instanceof Map
        ? [...expectedBindings.entries()]
        : Object.entries(expectedBindings || {});
    const expectedByAvatar = new Map(expectedEntries
        .map(([avatar, primary]) => [String(avatar ?? '').trim(), String(primary ?? '').trim()])
        .filter(([avatar]) => avatar));
    const requiredAvatars = new Set(expectedByAvatar.keys());
    if (avatars != null) {
        for (const avatar of avatars) {
            const cleanAvatar = String(avatar ?? '').trim();
            if (cleanAvatar) requiredAvatars.add(cleanAvatar);
        }
    }
    const readAvatars = avatars == null ? [...expectedByAvatar.keys()] : avatars;
    const bindingSnapshot = snapshot || await getPrimaryWorldbookBindingSnapshotForDedup({
        onProgress,
        avatars: avatars == null && expectedByAvatar.size === 0 ? null : readAvatars,
    });
    const scannedByAvatar = new Map((bindingSnapshot.records || []).map((card) => [card.avatar, card]));
    const failedSet = new Set(bindingSnapshot.failedAvatars || []);
    const startAvatarSet = new Set(bindingSnapshot.startAvatars || []);
    const liveAvatarSet = new Set(bindingSnapshot.liveAvatars || []);
    const bindings = [...expectedByAvatar].map(([avatar, expected]) => {
        const live = scannedByAvatar.get(avatar);
        const missing = !startAvatarSet.has(avatar) || !liveAvatarSet.has(avatar);
        const unread = failedSet.has(avatar);
        return {
            avatar,
            expected,
            actual: live?.primary ?? null,
            missing,
            ...(unread ? { unread: true } : {}),
        };
    });
    const bindingMismatches = bindings.filter((binding) => binding.missing || binding.unread || binding.actual !== binding.expected);
    const unreadRequired = [...requiredAvatars].some((avatar) => {
        const missing = !startAvatarSet.has(avatar) || !liveAvatarSet.has(avatar);
        return missing || failedSet.has(avatar) || !scannedByAvatar.has(avatar);
    });
    return {
        ok: !unreadRequired,
        avatars: (bindingSnapshot.records || [])
            .filter((card) => card.primary === cleanWorld)
            .map((card) => String(card.avatar ?? '').trim())
            .filter(Boolean),
        total: bindingSnapshot.total || 0,
        bindings,
        bindingMismatches,
        failedAvatars: [...failedSet],
        error: unreadRequired ? '无法重新核对受影响角色主绑定，已阻止删除' : '',
    };
}

/**
 * Rebind a reviewed primary character worldbook under the shared per-avatar write lock.
 * Both source and target are re-read immediately before the write and the binding is read back
 * before the caller may delete the old book.
 * @param {string} avatar
 * @param {string} targetWorldName
 * @param {string} expectedPrimary
 * @param {Record<string, any> | null} [settings]
 */
export async function rebindPrimaryWorldbookForDedup(avatar, targetWorldName, expectedPrimary, settings = null) {
    const cleanAvatar = String(avatar ?? '').trim();
    const cleanTarget = String(targetWorldName ?? '').trim();
    const expected = String(expectedPrimary ?? '').trim();
    if (!cleanAvatar || !cleanTarget || !expected) return { ok: false, error: '改绑信息不完整' };

    return withCharacterWorldbookBindingLock(cleanAvatar, async () => {
        const live = await inspectCharacterWorldbookBinding(cleanAvatar);
        if (!live) return { ok: false, error: '无法重新读取角色卡主绑定' };
        if (live.primary !== expected) return { ok: false, stale: true, error: '角色卡主绑定已变化，已阻止删除原世界书' };

        const diskNames = await fetchWorldbookDirectoryNames();
        if (!Array.isArray(diskNames)) return { ok: false, error: '无法核对最新世界书目录，已阻止改绑' };
        if (!hasUniqueExactWorldbookName(diskNames, expected)) {
            return { ok: false, error: '原世界书已不存在、标识已变化或存在重名歧义，已阻止改绑' };
        }
        if (!hasUniqueExactWorldbookName(diskNames, cleanTarget)) {
            return { ok: false, error: '保留目标世界书已不存在、标识已变化或存在重名歧义，已阻止改绑' };
        }
        const matchedTarget = cleanTarget;

        const ctx = getHostContext();
        await ensureWorldInfoModule();
        const updateListFn = ctx?.updateWorldInfoList || _worldInfoModule?.updateWorldInfoList;
        if (typeof updateListFn === 'function') await updateListFn();
        if (!hasWorldbookForBinding(matchedTarget)) {
            return { ok: false, error: '宿主列表未确认保留目标世界书，已阻止删除原世界书' };
        }

        const write = await bindWorldbookToCharacter(cleanAvatar, matchedTarget, {
            kind: 'primary',
            expectedPrimary: live.primary,
            settings: settings || getSettings(),
            _bypassPendingLock: true,
        });
        if (!write?.ok) {
            const afterFailedWrite = await inspectCharacterWorldbookBinding(cleanAvatar);
            const changed = Boolean(afterFailedWrite && afterFailedWrite.primary !== live.primary);
            return {
                ok: false,
                changed,
                avatar: cleanAvatar,
                previous: live.primary,
                name: afterFailedWrite?.primary || '',
                error: write?.error || '角色卡主绑定写回失败',
            };
        }

        const verified = await inspectCharacterWorldbookBinding(cleanAvatar);
        if (!verified || verified.primary !== matchedTarget) {
            return {
                ok: false,
                changed: Boolean(verified && verified.primary !== live.primary),
                avatar: cleanAvatar,
                previous: live.primary,
                name: verified?.primary || '',
                error: '主绑定写回后回读不一致，已阻止删除原世界书',
            };
        }
        try { saveSettings(); } catch (error) {
            return {
                ok: false,
                changed: true,
                avatar: cleanAvatar,
                previous: live.primary,
                name: matchedTarget,
                error: `角色绑定缓存保存失败：${String(error?.message || error)}`,
            };
        }
        return { ok: true, avatar: cleanAvatar, previous: live.primary, name: matchedTarget };
    });
}

/**
 * Clear a character card's primary worldbook binding (`extensions.world = ''`),
 * e.g. to clean up a broken reference to a deleted worldbook file.
 * @param {string} avatar
 * @param {Record<string, any>} [pluginSettings]
 * @param {{ expectedPrimary?: string, requireMissingWorldbook?: boolean }} [options]
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
export async function unbindPrimaryWorldbookFromChar(avatar, pluginSettings = null, options = {}) {
    const cleanAvatar = String(avatar ?? '').trim();
    if (!cleanAvatar) return { ok: false, error: '角色标识为空' };
    const hasExpectedPrimary = Object.hasOwn(options || {}, 'expectedPrimary');
    const expectedPrimary = hasExpectedPrimary ? String(options.expectedPrimary ?? '').trim() : '';
    const requireMissingWorldbook = options?.requireMissingWorldbook === true;
    if (requireMissingWorldbook && (!hasExpectedPrimary || !expectedPrimary)) {
        return { ok: false, error: '缺少待核对的失效主绑定名称' };
    }

    return withCharacterWorldbookBindingLock(cleanAvatar, async () => {
        if (requireMissingWorldbook) {
            const directoryNames = await fetchWorldbookDirectoryNames();
            if (!Array.isArray(directoryNames)) {
                return { ok: false, error: '无法核对最新世界书目录，已保留角色主绑定' };
            }
            const expectedLower = expectedPrimary.toLowerCase();
            if (directoryNames.some((name) => String(name ?? '').trim().toLowerCase() === expectedLower)) {
                return { ok: false, stale: true, error: '该世界书仍存在，已保留角色主绑定' };
            }
        }
        const undoDirectory = options.requireUndo ? await fetchWorldbookDirectoryNames() : null;
        if (options.requireUndo && (requireMissingWorldbook || !Array.isArray(undoDirectory))) {
            return { ok: false, stale: true, error: '无法确认世界书目录，已保留原绑定' };
        }
        let undoBinding = null;
        if (hasExpectedPrimary || options.captureUndo || options.requireUndo) {
            const live = await inspectCharacterWorldbookBinding(cleanAvatar);
            if (!live) return { ok: false, error: '无法重新读取角色卡主绑定，已保留原设置' };
            if (hasExpectedPrimary && live.primary !== expectedPrimary) {
                return { ok: false, stale: true, error: '角色卡主绑定已变化，已保留新绑定' };
            }
            if ((options.captureUndo || options.requireUndo) && !requireMissingWorldbook && live.primary) undoBinding = makeUnbindUndo(cleanAvatar, 'primary', live.primary, live);
            if (options.requireUndo && (!undoBinding || !undoDirectory.includes(live.primary))) {
                return { ok: false, stale: true, error: '无法确认有效可恢复的主绑定，请重新扫描' };
            }
        }
        const ctx = getHostContext();
        try {
            const res = await fetch('/api/characters/merge-attributes', {
                method: 'POST',
                headers: buildRequestHeaders(),
                body: JSON.stringify({
                    avatar: cleanAvatar,
                    data: { extensions: { world: '' } },
                }),
            });
            if (!res.ok) {
                const liveChars = getCharactersInMemory();
                const liveChid = liveChars.findIndex((c) => c?.avatar === cleanAvatar);
                if (liveChid >= 0 && typeof ctx?.writeExtensionField === 'function') {
                    await ctx.writeExtensionField(liveChid, 'world', '');
                } else {
                    throw new Error(`HTTP ${res.status}`);
                }
            }
            const characters = getCharactersInMemory();
            const chid = characters.findIndex((c) => c?.avatar === cleanAvatar);
            if (chid >= 0 && characters[chid]?.data?.extensions) {
                characters[chid].data.extensions.world = '';
            }
            if (pluginSettings?.cachedCharBindings?.[cleanAvatar]) {
                pluginSettings.cachedCharBindings[cleanAvatar].primary = null;
            }
            if (getCurrentCharacterAvatar() === cleanAvatar && ctx?.menuType !== 'create') {
                const field = globalThis.document?.getElementById('character_world');
                if (field && field.value) {
                    field.value = '';
                    try { _worldInfoModule?.setWorldInfoButtonClass?.(undefined, false); } catch { /* ignore */ }
                }
            }
            saveSettings();
            const verified = await verifyUnboundBinding(undoBinding);
            return verified ? { ok: true, undoBinding } : { ok: true };
        } catch (err) {
            return { ok: false, error: String(err?.message || err) };
        }
    });
}

/**
 * Clear a User Persona's worldbook binding (`persona_descriptions[pid].lorebook = ''`
 * and active `persona_description_lorebook` when matching) without touching disk files.
 * @param {string} pid
 * @param {string} [expectedWorld='']
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
export async function unbindWorldbookFromPersona(pid, expectedWorld = '') {
    const cleanPid = String(pid ?? '').trim();
    const cleanWorld = String(expectedWorld ?? '').trim();
    if (!cleanPid) return { ok: false, error: '人设标识为空' };

    await ensurePowerUserModule();
    const pu = getPowerUserSettings();
    if (!pu) return { ok: false, error: '未能访问人设配置' };

    let changed = false;
    if (cleanPid !== '__active__' && pu.persona_descriptions?.[cleanPid] && typeof pu.persona_descriptions[cleanPid] === 'object') {
        const cur = String(pu.persona_descriptions[cleanPid].lorebook ?? '').trim();
        if (!cleanWorld || cur === cleanWorld) {
            pu.persona_descriptions[cleanPid].lorebook = '';
            changed = true;
        }
    }
    const activePersonaKey = String(pu.persona ?? '').trim();
    const otherPersonaStillUsesWorld = Boolean(
        cleanWorld &&
        pu.persona_descriptions &&
        typeof pu.persona_descriptions === 'object' &&
        Object.entries(pu.persona_descriptions).some(
            ([k, v]) => k !== cleanPid && v && typeof v === 'object' && String(v.lorebook ?? '').trim() === cleanWorld,
        ),
    );
    const shouldClearActiveLorebook =
        cleanPid === '__active__' ||
        (activePersonaKey && activePersonaKey === cleanPid) ||
        (!activePersonaKey && !otherPersonaStillUsesWorld);
    if (shouldClearActiveLorebook) {
        if (cleanWorld && String(pu.persona_description_lorebook ?? '').trim() === cleanWorld) {
            pu.persona_description_lorebook = '';
            changed = true;
        } else if (cleanPid === '__active__' && pu.persona_description_lorebook) {
            pu.persona_description_lorebook = '';
            changed = true;
        }
    }

    if (!changed) return { ok: false, error: '未找到对应的人设世界书绑定' };
    saveSettings();
    return { ok: true };
}

/**
 * Apply TauriTavern mobile surface attribute cleanly when applicable.
 * @param {HTMLElement | null} el
 * @param {'fullscreen-window' | 'backdrop' | 'free-window'} surface
 */
export function applyTauriSurface(el, surface) {
    if (!el || !isTauriTavern()) return;
    el.setAttribute('data-tt-mobile-surface', surface);
}

/**
 * Display a non-intrusive toast notification.
 * @param {'success' | 'info' | 'warning' | 'error'} type
 * @param {string} message
 */
export function topVisibleOpenDialog() {
    const doc = globalThis.document;
    if (!doc?.querySelectorAll) return null;
    const visible = dialog => {
        try {
            if (dialog.hidden) return false;
            const style = globalThis.getComputedStyle?.(dialog);
            const rect = dialog.getBoundingClientRect?.();
            return style?.display !== 'none' && style?.visibility !== 'hidden'
                && (!rect || (rect.width > 0 && rect.height > 0));
        } catch { return false; }
    };
    let dialogs = [];
    try { dialogs = [...doc.querySelectorAll('dialog:modal')].filter(visible); } catch { /* older host */ }
    if (!dialogs.length) dialogs = [...doc.querySelectorAll('dialog[open]')].filter(visible);
    const active = doc.activeElement?.closest?.('dialog[open]');
    return dialogs.includes(active) ? active : dialogs.at(-1) || null;
}

export function showToast(type, message) {
    const raw = String(message ?? '').trim();
    const safeType = ['success', 'info', 'warning', 'error'].includes(type) ? type : 'info';
    const doc = globalThis.document;
    // One deduplication domain across both WBO surfaces, independent of host notification libraries.
    if (shouldSuppressDuplicateToast(doc || getChronoToastHandler() || globalThis, safeType, raw)) return;
    if (!doc && !getChronoToastHandler()) {
        console.log(`[WorldbookOrganizer][${safeType}] ${raw}`);
        return;
    }
    return showChronoToast({ type: safeType, message: raw,
        durationMs: safeType === 'error' ? 4800 : 3600, host: topVisibleOpenDialog() });
}

/** A failed or unrecognized response must never be mistaken for zero chats. */
export async function fetchCharacterChats(avatar, { signal } = {}) {
    const clean = String(avatar ?? '').trim();
    if (!clean) throw new Error('缺少角色卡文件名');
    const attempts = [
        { url: '/api/characters/chats', body: { avatar_url: clean } },
        { url: '/api/chats/search', body: { avatar_url: clean, query: '' } },
    ];
    for (const { url, body } of attempts) {
        signal?.throwIfAborted?.();
        try {
            const res = await fetch(url, {
                method: 'POST', headers: buildRequestHeaders(), body: JSON.stringify(body), signal,
            });
            if (!res.ok) continue;
            const payload = await res.json();
            signal?.throwIfAborted?.();
            if (payload?.error) continue;
            if (Array.isArray(payload)) return payload;
            for (const key of ['chats', 'chatList', 'data', 'items']) {
                if (Array.isArray(payload?.[key])) return payload[key];
            }
        } catch (err) {
            if (signal?.aborted) throw err;
        }
    }
    throw new Error('无法查询聊天记录');
}

/** Include group participants when the host is in a group chat. */
export function currentChatAvatars() {
    const ctx = getHostContext();
    const current = getCurrentCharacterAvatar();
    if (current) return new Set([current]);
    if (!ctx?.groupId) return new Set();
    const group = ctx.groups?.find?.(item => String(item.id) === String(ctx.groupId));
    return new Set(group?.members || []);
}

export async function deleteCharacterCard(avatar, { deleteChats = false } = {}) {
    const clean = String(avatar ?? '').trim();
    if (!clean || /[/\\\0]/.test(clean) || clean === '.' || clean === '..') throw new Error('角色卡文件名无效');
    if (currentChatAvatars().has(clean)) throw new Error('无法删除当前对话中的角色');
    const response = await fetch('/api/characters/delete', {
        method: 'POST',
        headers: buildRequestHeaders(),
        body: JSON.stringify({ avatar_url: clean, delete_chats: deleteChats === true }),
    });
    if (!response.ok) throw new Error(`删除角色卡失败（HTTP ${response.status}）`);
    if (response.headers?.get('content-type')?.includes('application/json')) {
        const result = await response.json();
        if (result?.error || result?.success === false) throw new Error('宿主未确认删除角色卡');
    }
}

export async function refreshCharacterList() {
    const ctx = getHostContext();
    const host = typeof ctx?.getCharacters === 'function'
        ? ctx
        : await import(new URL('/script.js', globalThis.location.href).href);
    await host.getCharacters();
}

export async function openCharacterChatFile(avatar, fileName = '') {
    const ok = await openCharacterByAvatar(avatar);
    if (!ok) return false;
    const target = String(fileName ?? '').trim();
    if (!target) return true;
    const ctx = getHostContext();
    const hostOpen = typeof ctx?.openCharacterChat === 'function' ? ctx.openCharacterChat : null;
    if (hostOpen) {
        try { await hostOpen(target); return true; } catch { /* fall through */ }
    }
    try {
        const url = new URL('/script.js', globalThis.location.href).href;
        const mod = await import(/* @vite-ignore */ url);
        if (typeof mod.openCharacterChat === 'function') {
            await mod.openCharacterChat(target);
            return true;
        }
    } catch { /* ignore */ }
    return false;
}

/**
 * 取某个聊天档的"最近一句话"节选，供"去角色聊天"里辨认（最多 80 字）。
 * 只读最后几条消息，不做全量解析；失败一律返回空串。
 * @param {string} avatar
 * @param {string} fileName
 * @returns {Promise<string>}
 */
async function fetchChatSnippet(avatar, fileName, charName = '') {
    const cleanAvatar = String(avatar ?? '').trim();
    const cleanFile = String(fileName ?? '').trim();
    const cleanChar = String(charName ?? '').trim() || cleanAvatar.replace(/\.[a-z0-9]+$/i, '');
    if (!cleanAvatar || !cleanFile) return '';
    try {
        const res = await fetch('/api/chats/get', {
            method: 'POST',
            headers: buildRequestHeaders(),
            body: JSON.stringify({ ch_name: cleanChar, file_name: cleanFile, avatar_url: cleanAvatar }),
        });
        if (!res.ok) return '';
        const payload = await res.json();
        const list = Array.isArray(payload)
            ? payload
            : (Array.isArray(payload?.messages) ? payload.messages
                : (Array.isArray(payload?.chat) ? payload.chat
                    : (Array.isArray(payload?.data) ? payload.data : [])));
        if (!list.length) return '';
        for (let index = list.length - 1; index >= Math.max(0, list.length - 6); index -= 1) {
            const text = String(list[index]?.mes ?? '').replace(/\s+/g, ' ').trim();
            if (text) return text.slice(0, 80);
        }
        return '';
    } catch {
        return '';
    }
}

/**
 * Fetch a worldbook's full entry list (including full content for diffing) without polluting cache.
 * @param {string} worldName
 */
/**
 * Extract stitch-compatible entry list directly from an already fetched worldbook payload.
 * Used both by `fetchWorldbookEntriesForStitch` and in-memory Stitch draft projections.
 */
export function extractWorldbookEntriesForStitchFromPayload(data) {
    if (!data || typeof data !== 'object') return [];
    const projected = extractEntryListItems(data);
    const items = Array.isArray(projected?.items) ? projected.items : [];
    const rawMap = new Map();
    if (data.entries && typeof data.entries === 'object') {
        for (const [k, v] of Object.entries(data.entries)) {
            if (!v || typeof v !== 'object') continue;
            const uid = String(v.uid ?? k);
            rawMap.set(uid, v);
        }
    }
    return items.map((item) => {
        const raw = rawMap.get(String(item.uid)) || null;
        const isDisabled = raw?.disable !== undefined
            ? Boolean(raw.disable)
            : (raw?.enabled !== undefined ? !raw.enabled : Boolean(item.disable));
        const fullKeys = Array.isArray(raw?.key)
            ? raw.key.map((x) => String(x ?? '').trim()).filter(Boolean)
            : (Array.isArray(item.keys) ? [...item.keys] : []);
        const rawComment = raw ? String(raw.comment ?? '') : String(item.title ?? '');
        return {
            ...item,
            keys: fullKeys,
            rawComment,
            selective: raw?.selective !== undefined ? Boolean(raw.selective) : Boolean(item.selective),
            disable: isDisabled,
            disabled: isDisabled,
            content: String(raw?.content ?? ''),
            secondaryKeys: Array.isArray(raw?.keysecondary) ? raw.keysecondary.map((x) => String(x ?? '').trim()).filter(Boolean) : [],
            position: Number.isFinite(Number(raw?.position)) ? Number(raw.position) : 0,
            depth: Number.isFinite(Number(raw?.depth)) ? Number(raw.depth) : 4,
            order: Number.isFinite(Number(raw?.order)) ? Number(raw.order) : 100,
            role: Number.isFinite(Number(raw?.role)) ? Number(raw.role) : 0,
        };
    });
}

export async function fetchWorldbookEntriesForStitch(worldName, options) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return { ok: false, error: '世界书名称为空', entries: [] };
    const data = await fetchWorldInfoUncached(clean, options);
    if (!data || typeof data !== 'object') {
        return { ok: false, error: `无法读取世界书「${clean}」`, entries: [] };
    }
    return { ok: true, worldName: clean, entries: extractWorldbookEntriesForStitchFromPayload(data) };
}

/**
 * Low-memory streaming fingerprint scanner for duplicate worldbook detection.
 * Bypasses `worldInfoCache` so peak RAM stays minimal even on mobile WKWebView.
 */
export async function scanWorldbookFingerprintsStream({
    worldNames = [],
    concurrency = 4,
    signal,
    onProgress,
} = {}) {
    const { buildWorldbookFingerprint } = await import('./core/stitch-dedup.js');
    let skipDatabaseEntry;
    try {
        const { classifyDatabaseEntry } = await import('./database-entry-detect.js');
        skipDatabaseEntry = classifyDatabaseEntry;
    } catch { /* Dedup still works when the database classifier is unavailable. */ }
    const list = Array.isArray(worldNames) ? worldNames.filter(Boolean) : [];
    const total = list.length;
    const fingerprints = [];
    let done = 0;
    let cursor = 0;
    const lowMem = isLowMemMobile();
    const workers = lowMem
        ? Math.max(1, Math.min(2, Number(concurrency) || 2))
        : Math.max(1, Math.min(4, Number(concurrency) || 4));
    const isCancelled = () => Boolean(signal?.aborted || signal?.cancelled);
    const releaseFingerprints = () => { fingerprints.length = 0; };
    let lastYieldDone = 0;
    let lastYieldAt = Date.now();
    let yieldPending = null;

    const yieldIfNeeded = async () => {
        const now = Date.now();
        if (done - lastYieldDone < 8 && now - lastYieldAt < 12) return;
        if (!yieldPending) {
            lastYieldDone = done;
            lastYieldAt = now;
            yieldPending = new Promise((resolve) => setTimeout(resolve, 0));
        }
        const pending = yieldPending;
        await pending;
        if (yieldPending === pending) yieldPending = null;
    };

    const runWorker = async () => {
        while (cursor < total && !isCancelled()) {
            const idx = cursor;
            cursor += 1;
            const worldName = list[idx];
            let payload = await fetchWorldInfoUncached(worldName, { signal: signal?.addEventListener ? signal : undefined });
            if (isCancelled()) {
                payload = null;
                return;
            }
            if (payload && typeof payload === 'object') {
                fingerprints.push(buildWorldbookFingerprint(worldName, payload, { skipEntry: skipDatabaseEntry }));
            }
            payload = null;
            done += 1;
            if (typeof onProgress === 'function') {
                try {
                    onProgress({ done, total, currentName: worldName });
                } catch { /* ignore */ }
            }
            await yieldIfNeeded();
        }
    };

    signal?.addEventListener?.('abort', releaseFingerprints, { once: true });
    try {
        await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, total)) }, () => runWorker()));
    } finally {
        signal?.removeEventListener?.('abort', releaseFingerprints);
    }
    if (isCancelled()) releaseFingerprints();
    return {
        fingerprints,
        done,
        total,
        cancelled: isCancelled(),
    };
}

/**
 * Atomically stitch selected entries from `sourceWorldName` into `targetWorldName`.
 * Preserves all entry metadata (keys, constant, position, depth, order, disable, etc.)
 * and returns an exact undo record so the entire batch can be reverted cleanly.
 */
export async function stitchWorldbookEntriesDirect(
    sourceWorldName,
    sourceUids = [],
    targetWorldName,
    { skipIdentical = true, conflictMode = 'copy', insertBeforeUid = null } = {},
) {
    const srcName = String(sourceWorldName ?? '').trim();
    const dstName = String(targetWorldName ?? '').trim();
    const orderedUids = [...new Set((sourceUids || []).map((u) => String(u)))];
    if (!srcName || !dstName) return { ok: false, error: '来源或目标世界书为空' };
    if (orderedUids.length === 0) return { ok: false, error: '请先选择要缝合的条目' };
    const isSameBook = srcName === dstName;
    const effectiveSkipIdentical = isSameBook ? false : Boolean(skipIdentical);
    const effectiveConflictMode = isSameBook ? 'copy' : (conflictMode === 'overwrite' ? 'overwrite' : 'copy');

    return withWorldbookWriteLock(dstName, async () => {
        let srcData = await fetchWorldInfoUncached(srcName, { bypassInFlight: true });
        if (!srcData || typeof srcData !== 'object' || !srcData.entries || typeof srcData.entries !== 'object') {
            return { ok: false, error: `无法读取来源世界书「${srcName}」` };
        }
        const byUid = new Map();
        for (const [k, v] of Object.entries(srcData.entries)) {
            if (!v || typeof v !== 'object') continue;
            byUid.set(String(v.uid ?? k), v);
        }
        const selectedRaw = orderedUids.map((u) => byUid.get(u)).filter(Boolean);
        srcData = null;
        if (selectedRaw.length === 0) {
            return { ok: false, error: '未在来源世界书中找到所选条目' };
        }

        let dstData = await fetchWorldInfoUncached(dstName, { bypassInFlight: true });
        if (!dstData || typeof dstData !== 'object' || !dstData.entries || typeof dstData.entries !== 'object') {
            return { ok: false, error: `无法读取目标世界书「${dstName}」` };
        }

        const { planEntryStitchIntoTarget } = await import('./core/stitch.js');
        const plan = planEntryStitchIntoTarget(selectedRaw, dstData.entries, {
            skipIdentical: effectiveSkipIdentical,
            conflictMode: effectiveConflictMode,
            insertBeforeUid,
        });

        if (plan.summary.changedCount === 0) {
            dstData = null;
            return {
                ok: true,
                summary: plan.summary,
                skipped: plan.skipped,
                undoRecord: null,
            };
        }

        dstData.entries = plan.nextEntriesObj;
        try {
            const res = await fetch('/api/worldinfo/edit', {
                method: 'POST',
                headers: buildRequestHeaders(),
                body: JSON.stringify({ name: dstName, data: dstData }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
        } catch (err) {
            dstData = null;
            return { ok: false, error: `写入目标世界书失败：${err?.message || err}` };
        }

        await syncWorldInfoCacheIfPresent(dstName, dstData);
        const ctx = getHostContext();
        const et = ctx?.eventTypes || ctx?.event_types || {};
        if (ctx?.eventSource?.emit && et.WORLDINFO_UPDATED) {
            try { await ctx.eventSource.emit(et.WORLDINFO_UPDATED, dstName, dstData); } catch { /* ignore */ }
        }
        emitBridgeEvent('wbo:entries-updated', { worldName: dstName });
        dstData = null;

        return {
            ok: true,
            summary: plan.summary,
            skipped: plan.skipped,
            undoRecord: {
                sourceWorldName: srcName,
                targetWorldName: dstName,
                addedKeys: plan.addedUids.map((x) => x.entryKey),
                overwritten: plan.overwritten,
                previousDisplayIndices: plan.previousDisplayIndices || {},
                summary: plan.summary,
                timestamp: Date.now(),
            },
        };
    });
}

/**
 * Revert a previous `stitchWorldbookEntriesDirect` batch atomically.
 */
export async function undoWorldbookStitchDirect(undoRecord) {
    const dstName = String(undoRecord?.targetWorldName ?? '').trim();
    if (!dstName) return { ok: false, error: '没有可撤回的缝合记录' };
    return withWorldbookWriteLock(dstName, async () => {
        let dstData = await fetchWorldInfoUncached(dstName, { bypassInFlight: true });
        if (!dstData || typeof dstData !== 'object' || !dstData.entries || typeof dstData.entries !== 'object') {
            return { ok: false, error: `无法读取目标世界书「${dstName}」` };
        }
        for (const key of undoRecord.addedKeys || []) {
            if (Object.hasOwn(dstData.entries, key)) {
                delete dstData.entries[key];
            }
        }
        for (const item of undoRecord.overwritten || []) {
            if (item?.entryKey && item?.previousRaw) {
                dstData.entries[item.entryKey] = deepClone(item.previousRaw);
            }
        }
        for (const [key, prevIdx] of Object.entries(undoRecord.previousDisplayIndices || {})) {
            if (!Object.hasOwn(dstData.entries, key) || !dstData.entries[key]) continue;
            if (prevIdx === undefined) delete dstData.entries[key].displayIndex;
            else dstData.entries[key].displayIndex = prevIdx;
        }
        try {
            const res = await fetch('/api/worldinfo/edit', {
                method: 'POST',
                headers: buildRequestHeaders(),
                body: JSON.stringify({ name: dstName, data: dstData }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
        } catch (err) {
            dstData = null;
            return { ok: false, error: `撤回缝合失败：${err?.message || err}` };
        }

        await syncWorldInfoCacheIfPresent(dstName, dstData);
        const ctx = getHostContext();
        const et = ctx?.eventTypes || ctx?.event_types || {};
        if (ctx?.eventSource?.emit && et.WORLDINFO_UPDATED) {
            try { await ctx.eventSource.emit(et.WORLDINFO_UPDATED, dstName, dstData); } catch { /* ignore */ }
        }
        emitBridgeEvent('wbo:entries-updated', { worldName: dstName });
        dstData = null;
        return { ok: true };
    });
}

/**
 * Create a new empty worldbook with case-insensitive collision guard.
 */
export async function createEmptyWorldbookDirect(worldName) {
    const clean = String(worldName ?? '').trim();
    const nameCheck = validateWorldbookFileName(clean);
    if (!nameCheck.ok) return { ok: false, error: nameCheck.error };

    return withWorldbookWriteLock(clean, async () => {
        const namesForConflict = await fetchWorldbookDirectoryNames({ includeInternal: true });
        if (!Array.isArray(namesForConflict)) {
            return { ok: false, error: '无法核对最新世界书目录，已阻止新建写入' };
        }
        const conflictInside = namesForConflict.find((n) => String(n ?? '').trim().toLowerCase() === clean.toLowerCase());
        if (conflictInside) {
            return { ok: false, error: `已存在同名世界书「${conflictInside}」` };
        }
        const emptyData = { entries: {} };
        try {
            const res = await fetch('/api/worldinfo/edit', {
                method: 'POST',
                headers: buildRequestHeaders(),
                body: JSON.stringify({ name: clean, data: emptyData }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
        } catch (err) {
            return { ok: false, error: `新建世界书失败：${err?.message || err}` };
        }
        await syncWorldInfoCacheIfPresent(clean, emptyData);
        await flushWorldInfoListRefresh();
        emitBridgeEvent('wbo:entries-updated', { worldName: clean });
        return { ok: true, worldName: clean };
    });
}

/** Clipboard gateway; the synchronous fallback is limited to a user-triggered copy. */
export async function copyTextToClipboard(text) {
    let content;
    try { content = String(text ?? ''); } catch { return false; }
    try {
        const clipboard = globalThis.navigator?.clipboard;
        if (typeof clipboard?.writeText === 'function') {
            await clipboard.writeText(content);
            return true;
        }
    } catch { /* HTTP, denied or unsupported modern API: try the local fallback. */ }
    if (!content || typeof document === 'undefined' || !document?.body) return false;

    let field, active, selection, selectionState, inputSelection, view;
    const ranges = [], scroll = new Map();
    let viewportX, viewportY;
    const rememberScroll = element => {
        for (let node = element; node; node = node.parentElement) {
            if (!scroll.has(node)) scroll.set(node, [node.scrollLeft, node.scrollTop]);
        }
    };
    try {
        active = document.activeElement;
        view = document.defaultView;
        viewportX = view?.scrollX;
        viewportY = view?.scrollY;
        rememberScroll(active);
        rememberScroll(document.scrollingElement);
        if (typeof active?.selectionStart === 'number') {
            inputSelection = [active.selectionStart, active.selectionEnd, active.selectionDirection];
        }
        selection = document.getSelection?.();
        if (selection) {
            for (let i = 0; i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i).cloneRange());
            if (ranges.length === 1) selectionState = [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset];
        }

        // Native modal dialogs make the rest of body inert. Keep the temporary
        // control inside the active top-layer dialog rather than fighting focus.
        let dialog;
        try {
            dialog = active?.closest?.('dialog:modal') || [...document.querySelectorAll('dialog:modal')].at(-1);
        } catch {
            dialog = active?.closest?.('dialog[open]');
        }
        const parent = dialog || document.body;
        rememberScroll(parent);
        field = document.createElement('textarea');
        field.value = content;
        field.readOnly = true;
        field.tabIndex = -1;
        field.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
        parent.appendChild(field);
        field.focus({ preventScroll: true });
        field.select();
        field.setSelectionRange(0, field.value.length);
        // Never copy an unrelated active selection if focus/selection was refused.
        if (document.activeElement !== field || field.selectionStart !== 0 || field.selectionEnd !== field.value.length) return false;
        // R22-10: the sole authorized legacy copy operation.
        return document.execCommand('copy') === true;
    } catch {
        return false;
    } finally {
        try { field?.remove(); } catch { /* cleanup must not change the copy result */ }
        try { if (field && active?.isConnected && document.activeElement !== active) active.focus({ preventScroll: true }); } catch { /* detached or unfocusable */ }
        try {
            if (field && selection) {
                selection.removeAllRanges();
                if (selectionState?.[0]?.isConnected && selectionState[2]?.isConnected && typeof selection.setBaseAndExtent === 'function') {
                    selection.setBaseAndExtent(...selectionState);
                } else {
                    for (const range of ranges) selection.addRange(range);
                }
            }
        } catch { /* original range was removed by the host */ }
        try { if (field && inputSelection && active?.isConnected) active.setSelectionRange(...inputSelection); } catch { /* input type changed */ }
        for (const [node, [left, top]] of scroll) {
            try {
                if (Number.isFinite(left) && node.scrollLeft !== left) node.scrollLeft = left;
                if (Number.isFinite(top) && node.scrollTop !== top) node.scrollTop = top;
            } catch { /* host removed the scroller */ }
        }
        try {
            if (Number.isFinite(viewportX) && Number.isFinite(viewportY) && (view.scrollX !== viewportX || view.scrollY !== viewportY)) {
                view.scrollTo(viewportX, viewportY);
            }
        } catch { /* no viewport */ }
    }
}
