/**
 * Worldbook Entry Groups — Dual-host adapter for SillyTavern & TauriTavern.
 *
 * Key guarantees:
 * 1. Zero chat-history scanning: `CHAT_CHANGED` reads ONLY `chatMetadata` (~200B, O(1)),
 *    so 100MB+ / multi-thousand-floor chats never incur regex loops or memory spikes.
 * 2. In-save timeline progression (e.g. 18岁 -> 30岁): switching an IF-line group updates
 *    the save's `chatMetadata` stage immediately and is never reverted by floor-0 openings.
 * 3. Pre-WorldInfo scene auto-toggle (`GENERATION_AFTER_COMMANDS`): inspects ONLY the latest
 *    1–2 turn snippets (~1200 chars max) with a zero-I/O fast path on normal turns, enabling
 *    `scene` (e.g. NSFW) groups right before `getWorldInfoPrompt` and cooling down automatically.
 */

import { withWorldbookWriteLock } from '../host.js';
import { deepClone } from '../core.js';
import { loadDatabaseAutoGroupModule, peekDatabaseAutoGroupModule } from './database-auto-group-runtime.js';
import { prepareDatabaseAutoGroupWriteGuard } from './database-auto-group-write-guard.js';
import { isDatabaseAutoGroupingEnabled } from './database-auto-group-settings.js';
import {
    GROUP_MODES,
    MODULE_NAME,
    WORLD_INFO_POSITION,
    applyEntryEditToPayload,
    applyTogglePlanToPayload,
    buildChatProfileFromCurrentState,
    buildGreetingCoordinationIndex,
    buildInitialProfileFromFloorZero,
    computeChatProfileRestorePlan,
    computeGreetingPresetPlan,
    computeGroupTogglePlan,
    evaluateSceneAutoToggle,
    extractEditableEntrySnapshot,
    extractExternalScriptRouteLabel,
    extractWorldbookEntrySummaries,
    findRawEntryInPayload,
    normalizeBookConfig,
    normalizeChatProfile,
    normalizeSettings,
    upsertStoredChatProfile,
} from './core.js';
import { findScrollableContent, scrollNativeWorldEntry } from '../content-scroll.js';
import { shouldSuppressDuplicateToast } from '../toast-dedup.js';

let _worldInfoModule = null;
let _worldInfoModuleTried = false;
let _selfWriteGuardUntil = 0;
let _nativeGroupingRequested = false;

/** @type {Map<string, Record<string, number>>} chatKey -> (groupId -> remainingCooldownTurns) */
const _sceneCooldownByChat = new Map();
/** @type {Map<string, Map<string, boolean>>} worldName -> (uid -> disabled) lightweight state cache */
const _knownEntryDisabledByBook = new Map();
const _bannersByDisabledSnapshot = new WeakMap();

function findDuplicateTargetEntryUid(entriesObj, targetUids) {
    if (!entriesObj || typeof entriesObj !== 'object') return '';
    const targets = new Set([...targetUids].map((uid) => String(uid ?? '').trim()).filter(Boolean));
    if (targets.size === 0) return '';

    const counts = new Map();
    const pairs = Array.isArray(entriesObj)
        ? entriesObj.map((entry, index) => [String(index), entry])
        : Object.entries(entriesObj);
    for (const [fallbackKey, entry] of pairs) {
        if (!entry || typeof entry !== 'object') continue;
        const uid = String(entry.uid ?? entry.id ?? fallbackKey).trim();
        if (!targets.has(uid)) continue;
        const count = (counts.get(uid) || 0) + 1;
        if (count > 1) return uid;
        counts.set(uid, count);
    }
    return '';
}

export function getHostContext() {
    try {
        return globalThis.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

export function isTauriTavern() {
    return Boolean(globalThis.__TAURITAVERN__ || globalThis.__TAURI_RUNNING__);
}

export function applyTauriSurface(el, surface) {
    if (!el || !isTauriTavern()) return;
    el.setAttribute('data-tt-mobile-surface', surface);
}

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

function buildRequestHeaders() {
    const ctx = getHostContext();
    if (typeof ctx?.getRequestHeaders === 'function') {
        return ctx.getRequestHeaders();
    }
    return { 'Content-Type': 'application/json' };
}

export function emitBridgeEvent(type, detail = {}) {
    try {
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent(type, { detail }));
        }
    } catch {
        // Ignore in headless/non-browser runtimes
    }
}

function getSettingsContainer() {
    const ctx = getHostContext();
    return ctx?.extensionSettings || globalThis.extension_settings;
}

export function getNativeGroupingPreferences() {
    const settings = getSettingsContainer()?.[MODULE_NAME];
    const enabled = settings?.enableNativeGrouping !== false;
    const showButton = enabled && settings?.showNativeEntryBtn !== false;
    const requested = typeof settings?.nativeGroupingActive === 'boolean'
        ? settings.nativeGroupingActive
        : _nativeGroupingRequested;
    return { enabled, active: showButton && requested,
        showButton, hintSeen: settings?.nativeEntryHintSeen === true };
}

export function setNativeGroupingRequested(active, { persist = true } = {}) {
    const next = Boolean(active) && getNativeGroupingPreferences().enabled;
    _nativeGroupingRequested = next;
    if (!persist) return;
    const container = getSettingsContainer();
    if (container && typeof container === 'object') {
        const settings = container[MODULE_NAME] || getSettings();
        if (settings && typeof settings === 'object') {
            settings.nativeGroupingActive = next;
        }
    }
}

/**
 * Read-only view of the cached worldbook rows in native display order.
 * WHY: R64 drag persistence must keep hidden pages' tokens without writing the host worldbook.
 */
export function getCachedWorldInfoEntryUids(worldName) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return [];
    const cache = _worldInfoModule?.worldInfoCache;
    const cached = cache instanceof Map ? cache.get(clean) : cache?.[clean];
    const entries = cached?.entries;
    if (!entries || typeof entries !== 'object') return [];
    return Object.entries(entries)
        .filter(([, entry]) => entry && typeof entry === 'object')
        .map(([key, entry]) => ({
            uid: String(entry.uid ?? key),
            displayIndex: Number(entry.displayIndex),
            insertion: Number(entry.insertion_order ?? entry.order),
        }))
        .sort((a, b) => {
            const aIndex = Number.isFinite(a.displayIndex) ? a.displayIndex : Infinity;
            const bIndex = Number.isFinite(b.displayIndex) ? b.displayIndex : Infinity;
            if (aIndex !== bIndex) return aIndex - bIndex;
            const aOrder = Number.isFinite(a.insertion) ? a.insertion : Infinity;
            const bOrder = Number.isFinite(b.insertion) ? b.insertion : Infinity;
            if (aOrder !== bOrder) return aOrder - bOrder;
            return a.uid.localeCompare(b.uid, 'en', { numeric: true });
        })
        .map((item) => item.uid);
}

/**
 * Read-only entry summaries from the host `worldInfoCache` when available (zero disk I/O).
 */
export function getCachedWorldInfoEntrySummaries(worldName) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return [];
    const cache = _worldInfoModule?.worldInfoCache;
    const cached = cache instanceof Map ? cache.get(clean) : cache?.[clean];
    if (!cached || typeof cached !== 'object' || !cached.entries || typeof cached.entries !== 'object') return [];
    return extractWorldbookEntrySummaries(cached);
}

/** Visible native editor rows in DOM order; used only when the host cache is not populated yet. */
export function getVisibleNativeEditorEntryUids() {
    if (typeof document === 'undefined') return [];
    const list = document.getElementById('world_popup_entries_list');
    if (!list) return [];
    return [...list.querySelectorAll(':scope > .world_entry[uid]')].map((row) => row.getAttribute('uid'));
}

export function getNativeGroupingState(worldName) {
    const settings = getSettingsContainer()?.[MODULE_NAME];
    const disabledByUid = _knownEntryDisabledByBook.get(worldName);
    return {
        config: settings?.books?.[worldName],
        showButton: getNativeGroupingPreferences().showButton,
        themeSettings: settings,
        disabledByUid,
        banners: _bannersByDisabledSnapshot.get(disabledByUid),
    };
}

export function getSettings() {
    const container = getSettingsContainer();
    if (!container || typeof container !== 'object') {
        return normalizeSettings(null);
    }
    if (!container[MODULE_NAME]) {
        container[MODULE_NAME] = normalizeSettings(null);
    } else {
        const previousVersion = container[MODULE_NAME].version;
        const normalized = normalizeSettings(container[MODULE_NAME]);
        Object.assign(container[MODULE_NAME], normalized);
        if (normalized.version !== previousVersion) getHostContext()?.saveSettingsDebounced?.();
    }
    return container[MODULE_NAME];
}

export function saveSettings() {
    const ctx = getHostContext();
    if (typeof ctx?.saveSettingsDebounced === 'function') {
        ctx.saveSettingsDebounced();
    }
    emitBridgeEvent('weg:settings-updated', { reason: 'save' });
}

export function isWithinSelfWriteWindow() {
    return Date.now() < _selfWriteGuardUntil;
}

function cacheLightDisabledSnapshot(worldName, summaries) {
    if (!worldName || !Array.isArray(summaries)) return;
    if (_knownEntryDisabledByBook.size > 12 && !_knownEntryDisabledByBook.has(worldName)) {
        const oldest = _knownEntryDisabledByBook.keys().next().value;
        if (oldest !== undefined) _knownEntryDisabledByBook.delete(oldest);
    }
    const disabledByUid = new Map();
    const banners = new Set();
    for (const entry of summaries) {
        disabledByUid.set(entry.uid, Boolean(entry.disabled));
        if (entry.isPureBanner) banners.add(entry.uid);
    }
    _knownEntryDisabledByBook.set(worldName, disabledByUid);
    _bannersByDisabledSnapshot.set(disabledByUid, banners);
}

export function clearRuntimeBookSnapshots(worldName = '') {
    if (worldName) {
        _knownEntryDisabledByBook.delete(worldName);
    } else {
        _knownEntryDisabledByBook.clear();
        _sceneCooldownByChat.clear();
    }
}

export function getWorldNames() {
    const ctx = getHostContext();
    let rawList = [];

    if (typeof ctx?.getWorldInfoNames === 'function') {
        const list = ctx.getWorldInfoNames();
        if (Array.isArray(list) && list.length > 0) {
            rawList = list;
        }
    }
    if (rawList.length === 0 && Array.isArray(_worldInfoModule?.world_names) && _worldInfoModule.world_names.length > 0) {
        rawList = _worldInfoModule.world_names;
    }

    const seen = new Set();
    const cleanList = [];
    for (const item of rawList) {
        const name = String(item ?? '').trim();
        if (name && !seen.has(name)) {
            seen.add(name);
            cleanList.push(name);
        }
    }

    if (cleanList.length === 0 && typeof document !== 'undefined') {
        const sel = document.getElementById('world_editor_select') || document.getElementById('world_info');
        if (sel) {
            sel.querySelectorAll('option').forEach((opt) => {
                const t = (opt.textContent || '').trim();
                if (opt.value !== '' && t && !seen.has(t)) {
                    seen.add(t);
                    cleanList.push(t);
                }
            });
        }
    }

    return cleanList;
}

export function getCurrentEditorWorldName() {
    if (typeof document === 'undefined') return null;
    const sel = document.getElementById('world_editor_select');
    if (!sel) return null;
    const selectedOpt = sel.selectedOptions?.[0];
    if (!selectedOpt || selectedOpt.value === '') return null;
    return (selectedOpt.textContent || '').trim() || null;
}

export function getCurrentCharacterPrimaryWorldName() {
    const ctx = getHostContext();
    if (!ctx) return null;

    if (!ctx.groupId && ctx.characterId !== undefined && ctx.characterId !== null && ctx.characterId !== '') {
        const ch = ctx.characters?.[Number(ctx.characterId)];
        const charWorld = ch?.data?.extensions?.world;
        if (typeof charWorld === 'string' && charWorld.trim()) {
            return charWorld.trim();
        }
        const wboCached = ctx?.extensionSettings?.worldbook_organizer?.cachedCharBindings?.[ch?.avatar];
        if (typeof wboCached?.primary === 'string' && wboCached.primary.trim()) {
            return wboCached.primary.trim();
        }
    }

    const chatWorld = ctx?.chatMetadata?.world_info;
    if (typeof chatWorld === 'string' && chatWorld.trim()) {
        return chatWorld.trim();
    }

    return null;
}

/**
 * O(1) chat identity lookup — reads ONLY lightweight scalar properties, NEVER iterates `ctx.chat`.
 */
export function getCurrentChatSaveContext() {
    const ctx = getHostContext();
    if (!ctx) return null;

    let rawChatId = '';
    if (typeof ctx.getCurrentChatId === 'function') {
        try {
            rawChatId = String(ctx.getCurrentChatId() ?? '').trim();
        } catch {
            rawChatId = '';
        }
    }
    if (!rawChatId) {
        rawChatId = String(ctx.chatId ?? '').trim();
    }

    let avatarKey = '';
    let characterName = '';
    if (ctx.groupId) {
        avatarKey = `group_${ctx.groupId}`;
        characterName = '群聊';
    } else if (ctx.characterId !== undefined && ctx.characterId !== null && ctx.characterId !== '') {
        const ch = ctx.characters?.[Number(ctx.characterId)];
        avatarKey = String(ch?.avatar ?? '').trim();
        characterName = String(ch?.name || ch?.data?.name || '').trim();
        if (!rawChatId && ch?.chat) {
            rawChatId = String(ch.chat).trim();
        }
    }

    if (!rawChatId) return null;

    const primaryWorldName = getCurrentCharacterPrimaryWorldName() || '';
    const floorCount = Array.isArray(ctx.chat) ? ctx.chat.length : 0;

    return {
        chatId: rawChatId,
        chatKey: `${avatarKey || 'chat'}::${rawChatId}`,
        characterName,
        primaryWorldName,
        floorCount,
    };
}

/**
 * O(1) read of the bound route profile for the active chat save.
 */
export function getActiveChatBoundProfile(expectedWorldName = '') {
    const saveCtx = getCurrentChatSaveContext();
    if (!saveCtx) return { saveCtx: null, profile: null };

    const ctx = getHostContext();
    const settings = getSettings();

    const metaProfile = normalizeChatProfile(ctx?.chatMetadata?.[MODULE_NAME]);
    const storedProfile = normalizeChatProfile(settings.chatProfiles?.[saveCtx.chatKey]);
    const candidate = metaProfile || storedProfile || null;

    const cleanExpected = String(expectedWorldName ?? '').trim();
    if (candidate && cleanExpected && candidate.worldName !== cleanExpected) {
        return { saveCtx, profile: null };
    }

    return { saveCtx, profile: candidate };
}

/**
 * Persist a route profile into BOTH `chatMetadata` AND `settings.chatProfiles`.
 */
export function saveActiveChatBoundProfile(rawProfile) {
    const saveCtx = getCurrentChatSaveContext();
    if (!saveCtx) return false;

    const ctx = getHostContext();
    const settings = getSettings();
    const norm = rawProfile ? normalizeChatProfile(rawProfile) : null;

    if (ctx?.chatMetadata && typeof ctx.chatMetadata === 'object') {
        if (norm) {
            ctx.chatMetadata[MODULE_NAME] = norm;
        } else {
            delete ctx.chatMetadata[MODULE_NAME];
        }
        if (typeof ctx.saveMetadataDebounced === 'function') {
            try { ctx.saveMetadataDebounced(); } catch { /* ignore */ }
        } else if (typeof ctx.saveMetadata === 'function') {
            try { void ctx.saveMetadata(); } catch { /* ignore */ }
        }
    }

    upsertStoredChatProfile(settings, saveCtx.chatKey, norm);
    saveSettings();
    return true;
}

export function getPreferredDefaultBook(settings) {
    const names = getWorldNames();
    if (names.length === 0) return '';
    const nameSet = new Set(names);

    const editorBook = getCurrentEditorWorldName();
    if (editorBook && nameSet.has(editorBook)) return editorBook;

    const charBook = getCurrentCharacterPrimaryWorldName();
    if (charBook && nameSet.has(charBook)) return charBook;

    const lastBook = String(settings?.lastOpenedBook ?? '').trim();
    if (lastBook && nameSet.has(lastBook)) return lastBook;

    return names[0];
}

const _inFlightWorldReads = new Map();

async function fetchWorldInfoUncached(worldName, signal, { bypassInFlight = false, requireApiSuccess = false } = {}) {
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
            if (res.ok) {
                return await res.json();
            }
        } catch {
            // Fallback below
        }

        // Whole-book writes must be based on the fresh API payload. A cached host
        // loader may return a stale copy after a failed API read and overwrite newer data.
        if (requireApiSuccess) return null;
        if (signal?.aborted) return null;
        try {
            const ctx = getHostContext();
            await ensureWorldInfoModule();
            if (signal?.aborted) return null;
            const loader = ctx?.loadWorldInfo || _worldInfoModule?.loadWorldInfo;
            if (typeof loader === 'function') {
                return await loader(clean);
            }
        } catch {
            // Ignore
        }
        return null;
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

export async function loadWorldbookSummariesUncached(worldName, { signal } = {}) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return { ok: false, summaries: [], error: '未选择世界书' };

    let payload = await fetchWorldInfoUncached(clean, signal);
    if (!payload || typeof payload !== 'object' || !('entries' in payload)) {
        return { ok: false, summaries: [], error: `无法读取世界书「${clean}」` };
    }

    const summaries = extractWorldbookEntrySummaries(payload);
    payload = null;
    cacheLightDisabledSnapshot(clean, summaries);

    return { ok: true, summaries };
}

export async function loadWorldbookEntryForEditUncached(worldName, uid) {
    const clean = String(worldName ?? '').trim();
    const targetUid = String(uid ?? '').trim();
    if (!clean || !targetUid) {
        return { ok: false, entry: null, error: '缺少目标世界书或条目 UID' };
    }

    let payload = await fetchWorldInfoUncached(clean);
    if (!payload || typeof payload !== 'object' || !('entries' in payload)) {
        payload = null;
        return { ok: false, entry: null, error: `无法读取世界书「${clean}」` };
    }

    const found = findRawEntryInPayload(payload, targetUid);
    if (!found) {
        payload = null;
        return { ok: false, entry: null, error: `未找到条目 #${targetUid}` };
    }

    const entry = extractEditableEntrySnapshot(found.entry, targetUid);
    payload = null;
    return { ok: true, entry };
}

function escapeCssAttr(value) {
    const str = String(value ?? '');
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
        return CSS.escape(str);
    }
    return str.replace(/["\\]/g, '\\$&');
}

export function syncWorldInfoCacheMap(cache, worldName, updatedPayload, appliedChanges) {
    if (cache instanceof Map && cache.has(worldName)) {
        const cachedObj = cache.get(worldName);
        if (cachedObj && typeof cachedObj === 'object' && cachedObj.entries && typeof cachedObj.entries === 'object') {
            const changeMap = new Map(
                (appliedChanges || []).map((c) => [String(c.uid), Boolean(c.disabled)]),
            );
            for (const [k, entry] of Object.entries(cachedObj.entries)) {
                if (!entry || typeof entry !== 'object') continue;
                const uid = String(entry.uid ?? k);
                if (changeMap.has(uid)) {
                    const nextDisabled = changeMap.get(uid);
                    if ('disable' in entry || !('enabled' in entry)) {
                        entry.disable = nextDisabled;
                    }
                    if ('enabled' in entry) {
                        entry.enabled = !nextDisabled;
                    }
                }
            }
            if (Array.isArray(cachedObj.originalData?.entries)) {
                for (const orig of cachedObj.originalData.entries) {
                    if (!orig || typeof orig !== 'object') continue;
                    const uid = String(orig.uid ?? '');
                    if (changeMap.has(uid)) {
                        orig.enabled = !changeMap.get(uid);
                    }
                }
            }
            cache.set(worldName, cachedObj);
        } else {
            cache.set(worldName, updatedPayload);
        }
        return true;
    }

    if (cache && typeof cache === 'object' && !(cache instanceof Map) && Object.hasOwn(cache, worldName)) {
        cache[worldName] = updatedPayload;
        return true;
    }

    return false;
}

function patchCachedWorldObjSingleEntry(cachedObj, targetUid, updatedEntry) {
    if (!cachedObj || typeof cachedObj !== 'object' || !cachedObj.entries || typeof cachedObj.entries !== 'object') {
        return false;
    }
    const found = findRawEntryInPayload(cachedObj, targetUid);
    if (!found) return false;

    cachedObj.entries[found.keyOrIndex] = {
        ...found.entry,
        ...deepClone(updatedEntry),
    };

    if (Array.isArray(cachedObj.originalData?.entries)) {
        const orig = cachedObj.originalData.entries.find(
            (item) => item && String(item.uid ?? item.id ?? '').trim() === targetUid,
        );
        if (orig && typeof orig === 'object') {
            orig.comment = updatedEntry.comment ?? orig.comment;
            const nextDisabled = 'disable' in updatedEntry
                ? Boolean(updatedEntry.disable)
                : ('enabled' in updatedEntry ? !updatedEntry.enabled : false);
            orig.enabled = !nextDisabled;
            if ('constant' in updatedEntry) orig.constant = Boolean(updatedEntry.constant);
            if ('selective' in updatedEntry) orig.selective = Boolean(updatedEntry.selective);
            if (Array.isArray(updatedEntry.key)) orig.keys = [...updatedEntry.key];
            if (Array.isArray(updatedEntry.keysecondary)) orig.secondary_keys = [...updatedEntry.keysecondary];
            if ('order' in updatedEntry) orig.insertion_order = updatedEntry.order;
            if ('content' in updatedEntry) orig.content = updatedEntry.content;
            if ('position' in updatedEntry) {
                orig.position = updatedEntry.position === WORLD_INFO_POSITION.BEFORE
                    ? 'before_char'
                    : (updatedEntry.position === WORLD_INFO_POSITION.AFTER ? 'after_char' : updatedEntry.position);
            }
            if (orig.extensions && typeof orig.extensions === 'object') {
                if ('position' in updatedEntry) orig.extensions.position = updatedEntry.position;
                if ('depth' in updatedEntry) orig.extensions.depth = updatedEntry.depth;
                if ('vectorized' in updatedEntry) orig.extensions.vectorized = Boolean(updatedEntry.vectorized);
                if ('role' in updatedEntry && orig.extensions.role == null) orig.extensions.role = updatedEntry.role;
            }
        }
    }

    return true;
}

export function syncWorldInfoCacheEntry(cache, worldName, uid, updatedEntry) {
    const clean = String(worldName ?? '').trim();
    const targetUid = String(uid ?? '').trim();
    if (!clean || !targetUid || !updatedEntry || typeof updatedEntry !== 'object') return false;

    if (cache instanceof Map && cache.has(clean)) {
        const cachedObj = cache.get(clean);
        if (!patchCachedWorldObjSingleEntry(cachedObj, targetUid, updatedEntry)) {
            return false;
        }
        cache.set(clean, cachedObj);
        return true;
    }

    if (cache && typeof cache === 'object' && !(cache instanceof Map) && Object.hasOwn(cache, clean)) {
        return patchCachedWorldObjSingleEntry(cache[clean], targetUid, updatedEntry);
    }

    return false;
}

export function syncNativeEditorDomFallback(listEl, appliedChanges) {
    if (!listEl || !Array.isArray(appliedChanges)) return 0;
    const rows = appliedChanges.length > 1 ? listEl.querySelectorAll?.('.world_entry[uid]') : null;
    const rowsByUid = rows ? new Map(Array.from(rows, (row) => [row.getAttribute('uid'), row])) : null;
    let updated = 0;
    for (const { uid, disabled } of appliedChanges) {
        const row = rowsByUid ? rowsByUid.get(String(uid)) : listEl.querySelector(`.world_entry[uid="${escapeCssAttr(String(uid))}"]`);
        if (!row) continue;
        const nextDisabled = Boolean(disabled);
        row.classList.toggle('disabledWIEntry', nextDisabled);
        const killSwitch = row.querySelector('.killSwitch, [name="entryKillSwitch"]');
        if (killSwitch) {
            killSwitch.classList.toggle('fa-toggle-off', nextDisabled);
            killSwitch.classList.toggle('fa-toggle-on', !nextDisabled);
            killSwitch.classList?.remove('disabled');
        }
        updated += 1;
    }
    return updated;
}

function syncCurrentNativePageAfterGroupToggle(listEl, appliedChanges) {
    if (!listEl?.isConnected || !Array.isArray(appliedChanges) || appliedChanges.length === 0) return false;
    const rows = [...listEl.querySelectorAll('.world_entry[uid]')];
    if (rows.length === 0) return false;

    const changedUids = new Set(appliedChanges.map((change) => String(change?.uid ?? '')));
    const pageTargets = rows.filter((row) => changedUids.has(String(row.getAttribute('uid') ?? '')));
    const hasEveryTargetSwitch = pageTargets.every((row) => row.querySelector('.killSwitch, [name="entryKillSwitch"]'));
    const updated = syncNativeEditorDomFallback(listEl, appliedChanges);
    // WHY: The cache is synced before this call. Off-page UIDs have no current row to redraw, so rebuild only for an empty page or an incomplete rendered target.
    return hasEveryTargetSwitch && updated === pageTargets.length;
}

function getNativePagination() {
    const pagination = document.getElementById('world_info_pagination');
    const $ = globalThis.jQuery;
    return pagination && typeof $ === 'function' ? $(pagination) : null;
}

async function refreshNativeEditorAfterGroupToggle(worldName, list, appliedChanges) {
    if (!Array.isArray(appliedChanges) || appliedChanges.length === 0) return;
    if (syncCurrentNativePageAfterGroupToggle(list, appliedChanges)) return;
    const first = list?.querySelector('.world_entry[uid]');
    const scroller = findScrollableContent(first || list, document.getElementById('WorldInfo')?.parentElement);
    const scrollTop = scroller?.scrollTop;
    const minHeightBefore = list?.style?.getPropertyValue('min-height') || '';
    const minHeightPriorityBefore = list?.style?.getPropertyPriority('min-height') || '';
    const listHeight = list?.getBoundingClientRect?.().height || 0;
    if (listHeight > 0) list.style.setProperty('min-height', `${listHeight}px`);
    let page = 1;
    try {
        page = Number(getNativePagination()?.pagination?.('getCurrentPageNum')) || 1;
    } catch {
        // Some hosts supply a different pager.
    }
    try {
        if (typeof _worldInfoModule.showWorldEditor === 'function') await _worldInfoModule.showWorldEditor(worldName);
        else await _worldInfoModule.reloadEditor(worldName);
        if (!first || !list) return;
        const stillEditing = () => list.isConnected && getCurrentEditorWorldName() === worldName;
        const rendered = await waitForCondition(
            () => !stillEditing() || (!first.isConnected && list.querySelector('.world_entry[uid]')),
            { timeoutMs: 1500, intervalMs: 32 },
        );
        if (!stillEditing()) return;
        if (rendered && page > 1) {
            const pager = getNativePagination();
            if (Number(pager?.pagination?.('getCurrentPageNum')) !== page) {
                const selector = `.world_entry[uid="${escapeCssAttr(first.getAttribute('uid'))}"]`;
                pager?.pagination?.('go', page);
                await waitForCondition(() => !stillEditing() || list.querySelector(selector), { timeoutMs: 1500, intervalMs: 32 });
            }
        }
        if (!stillEditing()) return;
        syncNativeEditorDomFallback(list, appliedChanges);
    } finally {
        if (list?.style) {
            if (minHeightBefore) list.style.setProperty('min-height', minHeightBefore, minHeightPriorityBefore);
            else list.style.removeProperty('min-height');
        }
        if (scroller?.isConnected && getCurrentEditorWorldName() === worldName && Number.isFinite(scrollTop)) scroller.scrollTop = scrollTop;
    }
}

async function syncHostCacheAndOpenEditorIfPresent(worldName, updatedPayload, appliedChanges, preserveNativePosition) {
    await ensureWorldInfoModule();
    const cache = _worldInfoModule?.worldInfoCache;
    const wasInCache = syncWorldInfoCacheMap(cache, worldName, updatedPayload, appliedChanges);

    if (getCurrentEditorWorldName() === worldName && typeof document !== 'undefined') {
        const listEl = document.getElementById('world_popup_entries_list');
        if (wasInCache && (typeof _worldInfoModule?.reloadEditor === 'function'
            || (preserveNativePosition && typeof _worldInfoModule?.showWorldEditor === 'function'))) {
            try {
                if (preserveNativePosition) await refreshNativeEditorAfterGroupToggle(worldName, listEl, appliedChanges);
                else _worldInfoModule.reloadEditor(worldName);
                return;
            } catch {
                // Fall back to lightweight DOM class sync below
            }
        }

        if (getCurrentEditorWorldName() === worldName) syncNativeEditorDomFallback(listEl, appliedChanges);
    }
}

export async function applyWorldbookTogglePlan(worldName, togglePlan, { preserveNativePosition = false } = {}) {
    const clean = String(worldName ?? '').trim();
    if (!clean) {
        return { ok: false, changedCount: 0, appliedChanges: [], summaries: [], error: '未选择世界书' };
    }
    return withWorldbookWriteLock(clean, () => _applyWorldbookTogglePlanUnlocked(clean, togglePlan, preserveNativePosition));
}

async function _applyWorldbookTogglePlanUnlocked(clean, togglePlan, preserveNativePosition) {
    let databaseGuard;
    try {
        // WHY: Load the classifier before the final full-book read so a third-party table write cannot be overwritten by an older payload.
        const preparedGuard = prepareDatabaseAutoGroupWriteGuard({
            worldName: clean,
            getSettings,
            peekModule: peekDatabaseAutoGroupModule,
            loadModule: loadDatabaseAutoGroupModule,
        });
        databaseGuard = preparedGuard && typeof preparedGuard.then === 'function' ? await preparedGuard : preparedGuard;
    } catch {
        return { ok: false, changedCount: 0, appliedChanges: [], summaries: [], error: '数据库条目保护暂不可用，未写入世界书' };
    }
    let payload = await fetchWorldInfoUncached(clean, undefined, { bypassInFlight: true, requireApiSuccess: true });
    if (!payload || typeof payload !== 'object' || !('entries' in payload)) {
        return { ok: false, changedCount: 0, appliedChanges: [], summaries: [], error: `无法读取世界书「${clean}」` };
    }

    const currentSettings = getSettings();
    const currentBookConfig = currentSettings.books?.[clean];
    const databaseEnabled = isDatabaseAutoGroupingEnabled(currentSettings, clean, currentBookConfig);
    if (databaseEnabled && !databaseGuard?.module) {
        payload = null;
        return { ok: false, changedCount: 0, appliedChanges: [], summaries: [], error: '数据库条目保护尚未就绪，未写入世界书' };
    }
    const summaries = extractWorldbookEntrySummaries(payload);
    const requestedPlan = typeof togglePlan === 'function' ? togglePlan(summaries) : togglePlan;
    // Recheck current settings and markers under the shared write lock after the last await.
    const plan = databaseEnabled
        ? databaseGuard.module.filterDatabaseTogglePlan(requestedPlan, summaries, currentBookConfig?.assignments, { enabled: true })
        : requestedPlan;
    const duplicateUid = plan instanceof Map
        ? findDuplicateTargetEntryUid(payload.entries, plan.keys())
        : '';
    if (duplicateUid) {
        payload = null;
        return { ok: false, changedCount: 0, appliedChanges: [], summaries, error: '目标条目 UID 重复，未写入世界书' };
    }
    const { changedCount, appliedChanges } = applyTogglePlanToPayload(payload, plan);
    if (changedCount === 0) {
        payload = null;
        cacheLightDisabledSnapshot(clean, summaries);
        return { ok: true, changedCount: 0, appliedChanges: [], summaries };
    }

    _selfWriteGuardUntil = Date.now() + 1200;

    try {
        const res = await fetch('/api/worldinfo/edit', {
            method: 'POST',
            headers: buildRequestHeaders(),
            body: JSON.stringify({ name: clean, data: payload }),
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }
    } catch (err) {
        payload = null;
        return {
            ok: false,
            changedCount: 0,
            appliedChanges: [],
            summaries: [],
            error: `保存世界书失败：${err?.message || err}`,
        };
    }

    _selfWriteGuardUntil = Date.now() + 1200;

    await syncHostCacheAndOpenEditorIfPresent(clean, payload, appliedChanges, preserveNativePosition);

    const changes = new Map(appliedChanges.map(({ uid, disabled }) => [uid, disabled]));
    for (const entry of summaries) {
        if (changes.has(entry.uid)) entry.disabled = changes.get(entry.uid);
    }
    payload = null;
    cacheLightDisabledSnapshot(clean, summaries);

    emitBridgeEvent('weg:entries-toggled', {
        worldName: clean,
        changedCount,
        changes: appliedChanges,
    });

    return {
        ok: true,
        changedCount,
        appliedChanges,
        summaries,
    };
}

export async function saveWorldbookEntryEdit(worldName, uid, editPatch = {}) {
    const clean = String(worldName ?? '').trim();
    const targetUid = String(uid ?? '').trim();
    if (!clean || !targetUid) {
        return { ok: false, error: '未选择世界书或条目' };
    }
    return withWorldbookWriteLock(clean, () => _saveWorldbookEntryEditUnlocked(clean, targetUid, editPatch));
}

async function _saveWorldbookEntryEditUnlocked(clean, targetUid, editPatch = {}) {
    let databaseGuard;
    try {
        // WHY: Resolve protection before reading the payload that will be written back whole.
        const preparedGuard = prepareDatabaseAutoGroupWriteGuard({
            worldName: clean,
            getSettings,
            peekModule: peekDatabaseAutoGroupModule,
            loadModule: loadDatabaseAutoGroupModule,
        });
        databaseGuard = preparedGuard && typeof preparedGuard.then === 'function' ? await preparedGuard : preparedGuard;
    } catch {
        return { ok: false, error: '数据库条目保护暂不可用，旧编辑草稿未保存' };
    }
    let payload = await fetchWorldInfoUncached(clean, undefined, { bypassInFlight: true, requireApiSuccess: true });
    if (!payload || typeof payload !== 'object' || !('entries' in payload)) {
        payload = null;
        return { ok: false, error: `无法读取世界书「${clean}」` };
    }
    if (findDuplicateTargetEntryUid(payload.entries, [targetUid])) {
        payload = null;
        return { ok: false, error: '目标条目 UID 重复，旧编辑草稿未保存' };
    }

    const latestSettings = getSettings();
    const latestBookConfig = normalizeBookConfig(latestSettings.books?.[clean]);
    const databaseEnabled = isDatabaseAutoGroupingEnabled(latestSettings, clean, latestBookConfig);
    if (databaseEnabled && !databaseGuard?.module) {
        payload = null;
        return { ok: false, error: '数据库条目保护尚未就绪，旧编辑草稿未保存' };
    }
    if (databaseEnabled) {
        const currentSummaries = extractWorldbookEntrySummaries(payload);
        const { readOnlyUids } = databaseGuard.module.deriveDatabaseSections(currentSummaries, latestBookConfig.assignments);
        // WHY: Re-read assignments after lazy import so an in-flight settings change cannot make a derived row writable.
        if (readOnlyUids.has(targetUid)) {
            payload = null;
            return { ok: false, error: '该数据库条目当前由只读整理视图管理，旧编辑草稿未保存' };
        }
    }

    const editRes = applyEntryEditToPayload(payload, targetUid, editPatch);
    if (!editRes.ok) {
        payload = null;
        return { ok: false, error: editRes.error || '未找到目标条目' };
    }

    _selfWriteGuardUntil = Date.now() + 1200;

    try {
        const res = await fetch('/api/worldinfo/edit', {
            method: 'POST',
            headers: buildRequestHeaders(),
            body: JSON.stringify({ name: clean, data: payload }),
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }
    } catch (err) {
        payload = null;
        return {
            ok: false,
            error: `保存条目失败：${err?.message || err}`,
        };
    }

    _selfWriteGuardUntil = Date.now() + 1200;

    await ensureWorldInfoModule();
    const cache = _worldInfoModule?.worldInfoCache;
    const wasInCache = syncWorldInfoCacheEntry(cache, clean, targetUid, editRes.updatedEntry);

    if (getCurrentEditorWorldName() === clean && typeof document !== 'undefined') {
        let reloaded = false;
        if (wasInCache && typeof _worldInfoModule?.reloadEditor === 'function') {
            try {
                _worldInfoModule.reloadEditor(clean);
                reloaded = true;
            } catch {
                // Fall back to lightweight DOM class sync below
            }
        }
        if (!reloaded && editRes.disabledChanged) {
            const listEl = document.getElementById('world_popup_entries_list');
            syncNativeEditorDomFallback(listEl, [{ uid: targetUid, disabled: editRes.nextDisabled }]);
        }
    }

    const summaries = extractWorldbookEntrySummaries(payload);
    const entry = extractEditableEntrySnapshot(editRes.updatedEntry, targetUid);
    payload = null;
    cacheLightDisabledSnapshot(clean, summaries);

    emitBridgeEvent('weg:entry-saved', {
        worldName: clean,
        uid: targetUid,
        comment: entry.comment,
        disabled: Boolean(editRes.nextDisabled),
    });

    if (editRes.disabledChanged) {
        emitBridgeEvent('weg:entries-toggled', {
            worldName: clean,
            changedCount: 1,
            changes: [{ uid: targetUid, disabled: Boolean(editRes.nextDisabled) }],
        });
    }

    return {
        ok: true,
        entry,
        summaries,
        disabledChanged: editRes.disabledChanged,
    };
}

export async function resolveGreetingCoordinationForBook(worldName, { allowFetchShallow = false } = {}) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return { characterName: '', greetingIndex: null };

    const ctx = getHostContext();
    const characters = Array.isArray(ctx?.characters) ? ctx.characters : [];

    if (ctx && !ctx.groupId && ctx.characterId !== undefined && ctx.characterId !== null && ctx.characterId !== '') {
        const activeChar = characters[Number(ctx.characterId)];
        const activeBook = getCurrentCharacterPrimaryWorldName();
        if (activeChar && activeBook === clean) {
            const msg0 = ctx.chat?.[0];
            const swipes = Array.isArray(msg0?.swipes) && msg0.swipes.length > 0 ? msg0.swipes : null;
            const currentSwipeId = Number.isInteger(msg0?.swipe_id) ? msg0.swipe_id : null;
            const idx = buildGreetingCoordinationIndex({
                swipes,
                firstMes: activeChar.first_mes || activeChar.data?.first_mes || '',
                alternateGreetings: activeChar.data?.alternate_greetings || [],
                currentSwipeId,
            });
            return {
                characterName: String(activeChar.name || activeChar.data?.name || '').trim(),
                greetingIndex: idx,
            };
        }
    }

    const matchedLoaded = characters.find(
        (ch) => ch && !ch.shallow && String(ch?.data?.extensions?.world ?? '').trim() === clean,
    );
    if (matchedLoaded) {
        const idx = buildGreetingCoordinationIndex({
            firstMes: matchedLoaded.first_mes || matchedLoaded.data?.first_mes || '',
            alternateGreetings: matchedLoaded.data?.alternate_greetings || [],
            currentSwipeId: null,
        });
        return {
            characterName: String(matchedLoaded.name || matchedLoaded.data?.name || '').trim(),
            greetingIndex: idx,
        };
    }

    if (allowFetchShallow) {
        const wboBindings = ctx?.extensionSettings?.worldbook_organizer?.cachedCharBindings;
        let targetAvatar = null;
        if (wboBindings && typeof wboBindings === 'object') {
            for (const [avatar, meta] of Object.entries(wboBindings)) {
                if (meta?.primary === clean) {
                    targetAvatar = avatar;
                    break;
                }
            }
        }
        if (targetAvatar) {
            try {
                const res = await fetch('/api/characters/get', {
                    method: 'POST',
                    headers: buildRequestHeaders(),
                    body: JSON.stringify({ avatar_url: targetAvatar }),
                });
                if (res.ok) {
                    let fullChar = await res.json();
                    const idx = buildGreetingCoordinationIndex({
                        firstMes: fullChar?.first_mes || fullChar?.data?.first_mes || '',
                        alternateGreetings: fullChar?.data?.alternate_greetings || [],
                        currentSwipeId: null,
                    });
                    const charName = String(fullChar?.name || fullChar?.data?.name || '').trim();
                    fullChar = null;
                    return { characterName: charName, greetingIndex: idx };
                }
            } catch {
                // Ignore
            }
        }
    }

    return { characterName: '', greetingIndex: null };
}

/**
 * Pure O(1) metadata-driven save route restoration!
 * - NEVER scans or iterates multi-floor chat history (100% safe on 500MB+ chat files).
 * - Only inspects `chat[0]` header (~1.2KB slice) when `chat.length === 1` (freshly created 1-message save).
 * - Once bound in `chatMetadata` (e.g. `18岁线`, or later switched to `30岁线` mid-save), restores `chatMetadata` directly!
 */
export async function syncWorldbookForActiveChat({ reason = 'chat-changed', silentToast = false, isCurrent = () => true } = {}) {
    const stopped = (worldName = '', routeLabel = '') => ({
        synced: false, changedCount: 0, routeLabel, worldName, cancelled: true,
    });
    if (!isCurrent()) return stopped();
    const settings = getSettings();
    if (reason !== 'manual' && settings.autoSwitchOnChatChange === false) {
        return { synced: false, changedCount: 0, routeLabel: '', worldName: '' };
    }

    const ctx = getHostContext();
    const saveCtx = getCurrentChatSaveContext();
    if (!ctx || !saveCtx || !saveCtx.primaryWorldName) {
        return { synced: false, changedCount: 0, routeLabel: '', worldName: '' };
    }

    const worldName = saveCtx.primaryWorldName;
    const bookConfig = normalizeBookConfig(settings.books?.[worldName]);
    let { profile } = getActiveChatBoundProfile(worldName);
    if (reason !== 'manual' && !settings.books?.[worldName] && !profile) {
        return { synced: false, changedCount: 0, routeLabel: '', worldName };
    }

    // ONLY inspect floor 0 header when the chat is a brand-new 1-floor opening (`floorCount === 1`)!
    if (saveCtx.floorCount === 1 && (!profile || reason === 'floor0-swipe')) {
        const floorZeroHeader = String(ctx.chat?.[0]?.mes ?? '').slice(0, 1200);
        if (floorZeroHeader.includes('<!--')) {
            const { greetingIndex } = await resolveGreetingCoordinationForBook(worldName, { allowFetchShallow: false });
            if (!isCurrent()) return stopped(worldName, profile?.routeLabel || '');
            const initial = buildInitialProfileFromFloorZero({
                worldName,
                floorZeroMes: floorZeroHeader,
                greetingIndex,
                bookConfig,
            });
            if (initial) {
                profile = initial;
                saveActiveChatBoundProfile(profile);
            }
        }
    }

    if (!profile) {
        return { synced: false, changedCount: 0, routeLabel: '', worldName };
    }

    const readRes = await loadWorldbookSummariesUncached(worldName);
    if (!isCurrent()) return stopped(worldName, profile.routeLabel);
    if (!readRes.ok || readRes.summaries.length === 0) {
        return { synced: false, changedCount: 0, routeLabel: profile.routeLabel, worldName };
    }

    const restorePlan = computeChatProfileRestorePlan(readRes.summaries, bookConfig, profile);
    if (restorePlan.size === 0) {
        return { synced: true, changedCount: 0, routeLabel: profile.routeLabel, worldName };
    }

    let cancelledBeforeWrite = false;
    const writeRes = await applyWorldbookTogglePlan(worldName, (summaries) => {
        if (!isCurrent()) { cancelledBeforeWrite = true; return new Map(); }
        const freshPlan = computeChatProfileRestorePlan(summaries, bookConfig, profile);
        if (!isCurrent()) { cancelledBeforeWrite = true; return new Map(); }
        return freshPlan;
    });
    if (cancelledBeforeWrite) return stopped(worldName, profile.routeLabel);
    // A write already sent cannot be cancelled; only suppress a stale success toast.
    if (writeRes.ok && writeRes.changedCount > 0 && !silentToast && isCurrent()) {
        showToast('info', `已按当前存档切换至「${profile.routeLabel}」`);
    }

    return {
        synced: Boolean(writeRes.ok),
        changedCount: writeRes.changedCount || 0,
        routeLabel: profile.routeLabel,
        worldName,
    };
}

/**
 * Switch a named group (e.g. `/weg 30岁线`) directly in the active character's primary worldbook
 * and update the active chat save's stage binding (supports instant 18岁 -> 30岁 mid-save jump!).
 *
 * @param {string} groupNameQuery
 * @returns {Promise<{ matched: boolean, groupName?: string, error?: string }>}
 */
export async function switchNamedGroupInActiveChat(groupNameQuery, { isCurrent = () => true } = {}) {
    const query = String(groupNameQuery ?? '').trim();
    if (!query) return { matched: false };
    const chatKey = getCurrentChatSaveContext()?.chatKey || '';
    const stillCurrent = () => isCurrent() && (getCurrentChatSaveContext()?.chatKey || '') === chatKey;
    const stopped = (groupName = '') => ({
        matched: Boolean(groupName), ...(groupName ? { groupName } : {}), cancelled: true, error: '操作已停止',
    });
    if (!stillCurrent()) return stopped();

    const worldName = getCurrentCharacterPrimaryWorldName();
    if (!worldName) return { matched: false };

    const settings = getSettings();
    const bookCfg = normalizeBookConfig(settings.books?.[worldName]);
    if (bookCfg.groups.length === 0) return { matched: false };

    const targetGrp = bookCfg.groups.find((g) => g.name === query)
        || bookCfg.groups.find((g) => g.name.toLowerCase() === query.toLowerCase());
    if (!targetGrp) return { matched: false };

    const readRes = await loadWorldbookSummariesUncached(worldName);
    if (!stillCurrent()) return stopped(targetGrp.name);
    if (!readRes.ok) return { matched: true, groupName: targetGrp.name, error: readRes.error };

    const plan = computeGroupTogglePlan(readRes.summaries, bookCfg, targetGrp.id, true);
    let latestSummaries = readRes.summaries;
    if (plan.size > 0) {
        let cancelledBeforeWrite = false;
        const writeRes = await applyWorldbookTogglePlan(worldName, (summaries) => {
            if (!stillCurrent()) { cancelledBeforeWrite = true; return new Map(); }
            const freshPlan = computeGroupTogglePlan(summaries, bookCfg, targetGrp.id, true);
            if (!stillCurrent()) { cancelledBeforeWrite = true; return new Map(); }
            return freshPlan;
        });
        if (cancelledBeforeWrite) return stopped(targetGrp.name);
        if (!writeRes.ok) return { matched: true, groupName: targetGrp.name, error: writeRes.error };
        latestSummaries = writeRes.summaries;
    }

    if (stillCurrent()) {
        recordStateIntoActiveChatIfMatching(worldName, latestSummaries, {
            preferredIfGroupId: targetGrp.mode === GROUP_MODES.IF_LINE ? targetGrp.id : '',
            customLabel: targetGrp.name,
            force: true,
        });
    }

    if (stillCurrent()) showToast('success', `已切换本档至「${targetGrp.name}」`);
    return { matched: true, groupName: targetGrp.name };
}

/**
 * Pre-WorldInfo generation hook (`GENERATION_AFTER_COMMANDS`):
 * Automatically enables `scene` groups (e.g. NSFW lore) right before SillyTavern calls
 * `getWorldInfoPrompt()` when recent dialogue hits scene cues, and automatically turns them
 * back OFF once the conversation returns to normal plot!
 *
 * Fast-path: 0ms & 0 I/O when no `scene` groups exist or when state requires no transition!
 */
export async function syncSceneGroupsBeforeGeneration(type, dryRun = false, { isCurrent = () => true } = {}) {
    if (dryRun || type === 'quiet') return { changedCount: 0 };
    const stopped = () => ({ changedCount: 0, cancelled: true });
    if (!isCurrent()) return stopped();

    const settings = getSettings();
    if (settings.enableSceneAutoToggle === false) return { changedCount: 0 };

    const ctx = getHostContext();
    const saveCtx = getCurrentChatSaveContext();
    if (!ctx || !saveCtx || !saveCtx.primaryWorldName) return { changedCount: 0 };
    const stillCurrent = () => isCurrent() && getCurrentChatSaveContext()?.chatKey === saveCtx.chatKey;

    const worldName = saveCtx.primaryWorldName;
    const bookConfig = normalizeBookConfig(settings.books?.[worldName]);
    if (!bookConfig.groups.some((g) => g.mode === GROUP_MODES.SCENE)) {
        return { changedCount: 0 };
    }

    // Read ONLY the tail ~600 chars of the latest 2 messages (never touches earlier chat history!)
    const chatArr = Array.isArray(ctx.chat) ? ctx.chat : [];
    const tailCount = Math.min(2, chatArr.length);
    const snippets = [];
    for (let i = chatArr.length - tailCount; i < chatArr.length; i += 1) {
        const raw = String(chatArr[i]?.mes ?? '');
        if (raw) snippets.push(raw.slice(-600));
    }
    const recentText = snippets.join('\n');

    // Use lightweight in-memory disabled snapshot (or `worldInfoCache`) first to avoid `fetch` on idle turns!
    await ensureWorldInfoModule();
    if (!stillCurrent()) return stopped();
    let probeEntries = null;
    const hostCache = _worldInfoModule?.worldInfoCache;
    if (hostCache instanceof Map && hostCache.has(worldName)) {
        const cachedPayload = hostCache.get(worldName);
        if (cachedPayload?.entries) {
            probeEntries = Object.entries(cachedPayload.entries).map(([k, e]) => ({
                uid: String(e?.uid ?? k),
                disabled: Boolean(e?.disable),
            }));
        }
    } else if (_knownEntryDisabledByBook.has(worldName)) {
        const knownMap = _knownEntryDisabledByBook.get(worldName);
        probeEntries = [...knownMap.entries()].map(([uid, disabled]) => ({ uid, disabled }));
    }

    if (!probeEntries) {
        const readRes = await loadWorldbookSummariesUncached(worldName);
        if (!stillCurrent()) return stopped();
        if (!readRes.ok) return { changedCount: 0 };
        probeEntries = readRes.summaries;
    }

    const prevCooldown = _sceneCooldownByChat.get(saveCtx.chatKey) || {};
    let evalRes = evaluateSceneAutoToggle({
        entries: probeEntries,
        bookConfig,
        recentText,
        cooldownByGroupId: prevCooldown,
    });
    if (evalRes.togglePlan.size === 0) {
        _sceneCooldownByChat.set(saveCtx.chatKey, evalRes.nextCooldownByGroupId);
        return { changedCount: 0 };
    }

    let cancelledBeforeWrite = false;
    const writeRes = await applyWorldbookTogglePlan(worldName, (summaries) => {
        if (!stillCurrent()) { cancelledBeforeWrite = true; return new Map(); }
        evalRes = evaluateSceneAutoToggle({
            entries: summaries, bookConfig, recentText, cooldownByGroupId: prevCooldown,
        });
        if (!stillCurrent()) { cancelledBeforeWrite = true; return new Map(); }
        return evalRes.togglePlan;
    });
    if (cancelledBeforeWrite) return stopped();
    if (stillCurrent()) _sceneCooldownByChat.set(saveCtx.chatKey, evalRes.nextCooldownByGroupId);
    if (writeRes.ok && writeRes.changedCount > 0 && stillCurrent()) {
        if (evalRes.activatedGroups.length > 0) {
            showToast('info', `检测到剧情信号，已临时开启「${evalRes.activatedGroups.join('、')}」`);
        } else if (evalRes.deactivatedGroups.length > 0) {
            showToast('info', `剧情已恢复日常，已自动收起「${evalRes.deactivatedGroups.join('、')}」`);
        }
    }

    return {
        changedCount: writeRes.changedCount || 0,
        activatedGroups: evalRes.activatedGroups,
        deactivatedGroups: evalRes.deactivatedGroups,
    };
}

export function recordStateIntoActiveChatIfMatching(worldName, summaries, opts = {}) {
    const cleanWorld = String(worldName ?? '').trim();
    if (!cleanWorld) return null;

    const settings = getSettings();
    if (!opts.force && settings.autoSwitchOnChatChange === false) return null;

    const ctx = getHostContext();
    const saveCtx = getCurrentChatSaveContext();
    if (!saveCtx || saveCtx.primaryWorldName !== cleanWorld) return null;

    const bookConfig = normalizeBookConfig(settings.books?.[cleanWorld]);
    const externalRouteHint = extractExternalScriptRouteLabel(ctx?.chatMetadata);
    const profile = buildChatProfileFromCurrentState(cleanWorld, summaries, bookConfig, {
        ...opts,
        externalRouteHint,
    });
    if (!profile) return null;

    saveActiveChatBoundProfile(profile);
    return profile;
}

/**
 * Automatically follow & snapshot worldbook switches made by any author's script
 * (e.g. `setLorebookEntries` triggered by custom route buttons or opening managers) into the
 * active chat save's `chatMetadata` so switching saves later restores all layers seamlessly!
 */
export async function captureExternalWorldbookSwitchForActiveChat(worldName = '') {
    const settings = getSettings();
    if (settings.autoSwitchOnChatChange === false || isWithinSelfWriteWindow()) return null;

    const saveCtx = getCurrentChatSaveContext();
    if (!saveCtx || !saveCtx.primaryWorldName) return null;
    if (worldName && String(worldName).trim() !== saveCtx.primaryWorldName) return null;
    if (!settings.books?.[saveCtx.primaryWorldName] && !getActiveChatBoundProfile(saveCtx.primaryWorldName).profile) return null;

    const readRes = await loadWorldbookSummariesUncached(saveCtx.primaryWorldName);
    if (!readRes.ok || readRes.summaries.length === 0) return null;

    if (isWithinSelfWriteWindow()) return null;
    const liveSaveCtx = getCurrentChatSaveContext();
    if (!liveSaveCtx || liveSaveCtx.chatKey !== saveCtx.chatKey || liveSaveCtx.primaryWorldName !== saveCtx.primaryWorldName) {
        return null;
    }

    return recordStateIntoActiveChatIfMatching(saveCtx.primaryWorldName, readRes.summaries);
}

/**
 * Apply a character card's greeting preset (`<!-- lore / exclude -->`) in 1 single disk write
 * and lock the resulting multi-group entry combination onto the active chat save!
 */
export async function applyGreetingPresetToWorldbook(worldName, greetingIndex, swipeIndex, { isCurrent = () => true } = {}) {
    const cleanWorld = String(worldName ?? '').trim();
    if (!cleanWorld || !greetingIndex) {
        return { ok: false, error: '没有可用的开场方案' };
    }
    const stopped = () => ({ ok: false, cancelled: true, error: '操作已停止' });
    if (!isCurrent()) return stopped();
    const { saveCtx, profile: undoProfileBefore } = getActiveChatBoundProfile(cleanWorld);
    const chatKey = saveCtx?.chatKey || '';

    const readRes = await loadWorldbookSummariesUncached(cleanWorld);
    if (!isCurrent()) return stopped();
    if (!readRes.ok) {
        return { ok: false, error: readRes.error };
    }

    const preset = computeGreetingPresetPlan(readRes.summaries, greetingIndex, swipeIndex);
    if (!preset) {
        return { ok: false, error: '作者未在这条开场白中标记条目' };
    }

    let cancelledBeforeWrite = false;
    const writeRes = await applyWorldbookTogglePlan(cleanWorld, (summaries) => {
        if (!isCurrent()) { cancelledBeforeWrite = true; return new Map(); }
        const freshPreset = computeGreetingPresetPlan(summaries, greetingIndex, swipeIndex);
        if (!isCurrent()) { cancelledBeforeWrite = true; return new Map(); }
        return freshPreset?.plan || new Map();
    });
    if (cancelledBeforeWrite) return stopped();
    if (!writeRes.ok) {
        return { ok: false, error: writeRes.error };
    }

    const profile = isCurrent() && chatKey && getCurrentChatSaveContext()?.chatKey === chatKey
        ? recordStateIntoActiveChatIfMatching(cleanWorld, writeRes.summaries, {
            customLabel: preset.routeLabel,
            force: true,
        }) : null;

    return {
        ok: true,
        changedCount: writeRes.changedCount,
        appliedChanges: writeRes.appliedChanges,
        undoProfileBefore,
        routeLabel: preset.routeLabel,
        savedToChat: Boolean(profile),
        boundChatKey: profile ? chatKey : '',
        summaries: writeRes.summaries,
    };
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition(predicate, { timeoutMs = 1200, intervalMs = 80 } = {}) {
    const start = Date.now();
    while (true) {
        const val = predicate();
        if (val) return val;
        if (Date.now() - start >= timeoutMs) return null;
        await sleep(intervalMs);
    }
}

export async function locateEntryInNativeEditor(worldName, uid, entryTitle = '', opts = {}) {
    const cleanWorld = String(worldName ?? '').trim();
    const uidStr = String(uid ?? '').trim();
    if (!cleanWorld || !uidStr || typeof document === 'undefined') return false;

    const {
        initialWaitMs = 160,
        searchDebounceMs = 420,
        pollIntervalMs = 80,
        pollTimeoutMs = 600,
        pageWaitMs = 120,
    } = opts && typeof opts === 'object' ? opts : {};
    const initialListTimeoutMs = typeof opts?.pollTimeoutMs === 'number' ? opts.pollTimeoutMs : 800;

    const rawHint = String(entryTitle ?? '').trim();
    const searchTerm = (!rawHint || /^未命名条目 #\d+$/.test(rawHint)) ? uidStr : rawHint;

    const findEntryEl = () => document.getElementById('world_popup_entries_list')
        ?.querySelector?.(`.world_entry[uid="${escapeCssAttr(uidStr)}"]`) || null;
    const highlightElement = (entryEl) => {
        scrollNativeWorldEntry(entryEl);
        entryEl.classList?.remove('weg-entry-locate-flash');
        void entryEl.offsetWidth;
        entryEl.classList?.add('weg-entry-locate-flash');
        setTimeout(() => entryEl.classList?.remove('weg-entry-locate-flash'), 2000);
    };

    const nativeApi = globalThis.__TAURITAVERN__?.api?.worldInfo;
    if (typeof nativeApi?.openEntry === 'function') {
        const drawer = document.getElementById('WorldInfo');
        const page = document.scrollingElement;
        const drawerTop = drawer?.scrollTop;
        const pageTop = page?.scrollTop;
        try {
            const result = await nativeApi.openEntry({ world: cleanWorld, uid: uidStr });
            if (result?.opened) {
                const entry = getCurrentEditorWorldName() === cleanWorld ? findEntryEl() : null;
                if (entry) {
                    if (drawer && drawer.scrollTop !== drawerTop) drawer.scrollTop = drawerTop;
                    if (page && page.scrollTop !== pageTop) page.scrollTop = pageTop;
                    highlightElement(entry);
                }
                return true;
            }
        } catch {
            // Older hosts can still use the editor's DOM navigation.
        }
    }

    const ctx = getHostContext();
    await ensureWorldInfoModule();

    const drawer = document.getElementById('WorldInfo');
    if (drawer && drawer.classList?.contains('closedDrawer')) {
        const icon = document.querySelector('#WI-SP-button .drawer-icon');
        if (icon && typeof icon.click === 'function') icon.click();
    }

    const selectEl = document.getElementById('world_editor_select');
    if (!selectEl) return false;

    const et = ctx?.eventTypes || ctx?.event_types || {};
    if (ctx?.eventSource && et.WORLDINFO_ENTRIES_LOADED && typeof ctx.eventSource.emit === 'function') {
        try {
            ctx.eventSource.emit(et.WORLDINFO_ENTRIES_LOADED, cleanWorld);
        } catch {
            // Non-fatal
        }
    }

    let targetOpt = Array.from(selectEl.querySelectorAll('option')).find(
        (opt) => opt.value !== '' && (opt.textContent || '').trim() === cleanWorld,
    );

    if (!targetOpt) {
        const allNames = getWorldNames();
        const worldIdx = allNames.indexOf(cleanWorld);
        if (worldIdx >= 0) {
            const tempOpt = document.createElement('option');
            tempOpt.value = String(worldIdx);
            tempOpt.textContent = cleanWorld;
            selectEl.appendChild(tempOpt);
            targetOpt = tempOpt;
        }
    }

    if (!targetOpt) return false;

    if (getCurrentEditorWorldName() !== cleanWorld) {
        const $ = globalThis.jQuery;
        if ($) {
            $(selectEl).val(targetOpt.value).trigger('change');
        } else {
            selectEl.value = targetOpt.value;
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }

    const isInputLike = (el) => Boolean(
        el && typeof el === 'object'
        && typeof el.value === 'string'
        && typeof el.dispatchEvent === 'function'
        && ((typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement) || el.tagName === 'INPUT'),
    );

    await sleep(initialWaitMs);
    await waitForCondition(() => {
        if (findEntryEl()) return true;
        const list = document.getElementById('world_popup_entries_list');
        return Boolean(list && list.children && list.children.length > 0);
    }, { timeoutMs: initialListTimeoutMs, intervalMs: pollIntervalMs });

    let found = findEntryEl();
    if (found) {
        highlightElement(found);
        return true;
    }

    const searchInputEl = document.getElementById('world_info_search');
    const searchInput = isInputLike(searchInputEl) ? searchInputEl : null;

    // Step 1: Clear any pre-existing search filter first so it never blocks target search or pagination
    if (searchInput && searchInput.value.trim() !== '') {
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(searchDebounceMs);
        found = await waitForCondition(findEntryEl, { timeoutMs: pollTimeoutMs, intervalMs: pollIntervalMs });
        if (found) {
            highlightElement(found);
            return true;
        }
    }

    // Step 2: Search using rawComment / trigger key / UID
    if (searchInput && searchTerm) {
        searchInput.value = searchTerm;
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(searchDebounceMs);
        found = await waitForCondition(findEntryEl, { timeoutMs: pollTimeoutMs, intervalMs: pollIntervalMs });
        if (found) {
            highlightElement(found);
            return true;
        }
    }

    // Unconditionally clear non-empty search before Step 3 pagination (even if unrelated entries matched on page 1)
    if (searchInput && searchInput.value.trim() !== '') {
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(searchDebounceMs);
        found = await waitForCondition(findEntryEl, { timeoutMs: pollTimeoutMs, intervalMs: pollIntervalMs });
        if (found) {
            highlightElement(found);
            return true;
        }
    }

    // Step 3: Traverse `#world_info_pagination` pages for >25-entry worldbooks
    const pagEl = document.getElementById('world_info_pagination');
    if (pagEl) {
        const $ = globalThis.jQuery;
        let usedJqPagination = false;
        if (typeof $ === 'function') {
            try {
                const $pag = $(pagEl);
                if ($pag && typeof $pag.pagination === 'function') {
                    const totalPages = Number($pag.pagination('getTotalPage')) || 0;
                    const currentPage = Number($pag.pagination('getCurrentPageNum')) || 1;
                    if (totalPages > 1) {
                        usedJqPagination = true;
                        const maxPages = Math.min(totalPages, 25);
                        for (let page = 1; page <= maxPages; page += 1) {
                            if (page === currentPage) continue;
                            $pag.pagination('go', page);
                            await sleep(pageWaitMs);
                            found = await waitForCondition(findEntryEl, { timeoutMs: pollTimeoutMs, intervalMs: pollIntervalMs });
                            if (found) {
                                highlightElement(found);
                                return true;
                            }
                        }
                    }
                }
            } catch {
                // Fall back to clicking next page button below
            }
        }

        if (!usedJqPagination) {
            const firstBtn = pagEl.querySelector?.('.paginationjs-first:not(.disabled) a')
                || pagEl.querySelector?.('.paginationjs-first:not(.disabled)')
                || pagEl.querySelector?.('.paginationjs-page[data-num="1"]:not(.active):not(.disabled) a')
                || pagEl.querySelector?.('.paginationjs-page[data-num="1"]:not(.active):not(.disabled)');
            if (firstBtn && typeof firstBtn.click === 'function') {
                firstBtn.click();
                await sleep(pageWaitMs);
                found = await waitForCondition(findEntryEl, { timeoutMs: pollTimeoutMs, intervalMs: pollIntervalMs });
                if (found) {
                    highlightElement(found);
                    return true;
                }
            } else {
                for (let step = 0; step < 24; step += 1) {
                    const prevBtn = pagEl.querySelector?.('.paginationjs-prev:not(.disabled) a')
                        || pagEl.querySelector?.('.paginationjs-prev:not(.disabled)');
                    if (!prevBtn || typeof prevBtn.click !== 'function') break;
                    prevBtn.click();
                    await sleep(pageWaitMs);
                    found = await waitForCondition(findEntryEl, { timeoutMs: pollTimeoutMs, intervalMs: pollIntervalMs });
                    if (found) {
                        highlightElement(found);
                        return true;
                    }
                }
            }

            for (let step = 0; step < 24; step += 1) {
                const nextBtn = pagEl.querySelector?.('.paginationjs-next:not(.disabled) a')
                    || pagEl.querySelector?.('.paginationjs-next:not(.disabled)');
                if (!nextBtn || typeof nextBtn.click !== 'function') break;
                nextBtn.click();
                await sleep(pageWaitMs);
                found = await waitForCondition(findEntryEl, { timeoutMs: pollTimeoutMs, intervalMs: pollIntervalMs });
                if (found) {
                    highlightElement(found);
                    return true;
                }
            }
        }
    }

    return false;
}

export async function copyTextToClipboard(text) {
    const content = String(text ?? '');
    if (!content) return false;
    try {
        if (globalThis.navigator?.clipboard?.writeText) {
            await globalThis.navigator.clipboard.writeText(content);
            return true;
        }
    } catch {
        // Clipboard API unavailable or blocked
    }
    return false;
}

export function detectHostColorScheme() {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return 'dark';
    try {
        const probe = document.getElementById('world_popup') || document.getElementById('WorldInfo') || document.body;
        const style = probe ? getComputedStyle(probe) : null;
        if (style) {
            const rawBg = style.backgroundColor || '';
            const bgMatch = rawBg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
            if (bgMatch) {
                const alpha = bgMatch[4] === undefined ? 1 : Number(bgMatch[4]);
                if (alpha > 0.05) {
                    const r = Number(bgMatch[1]);
                    const g = Number(bgMatch[2]);
                    const b = Number(bgMatch[3]);
                    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
                    if (luminance > 0.56) return 'light';
                    if (luminance < 0.44) return 'dark';
                }
            }
            const rawFg = style.color || '';
            const fgMatch = rawFg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
            if (fgMatch) {
                const fgAlpha = fgMatch[4] === undefined ? 1 : Number(fgMatch[4]);
                if (fgAlpha > 0.05) {
                    const r = Number(fgMatch[1]);
                    const g = Number(fgMatch[2]);
                    const b = Number(fgMatch[3]);
                    const fgLuminance = 0.299 * r + 0.587 * g + 0.114 * b;
                    return fgLuminance < 140 ? 'light' : 'dark';
                }
            }
        }
    } catch {
        // Ignore
    }
    if (globalThis.matchMedia?.('(prefers-color-scheme: light)')?.matches) {
        return 'light';
    }
    return 'dark';
}

function escapeToastHtml(text) {
    return String(text ?? '').replace(/[&<>"']/g, (ch) => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
}

export function showToast(type, message) {
    const toastr = globalThis.toastr;
    if (toastr && typeof toastr[type] === 'function') {
        const raw = String(message ?? '');
        if (shouldSuppressDuplicateToast(toastr, type, raw, '世界书条目分组')) return;
        if (toastr.options?.escapeHtml === true) {
            toastr[type](raw, '世界书条目分组', { escapeHtml: true });
        } else {
            toastr[type](escapeToastHtml(raw), '世界书条目分组', { escapeHtml: false });
        }
    } else {
        console.log(`[WorldbookEntryGroups][${type}] ${message}`);
    }
}
