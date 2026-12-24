/**
 * SillyTavern / TauriTavern OpenAI (Chat Completion) Preset host adapter
 * + unified cross-type (Worldbook <-> Preset) stitch & undo operations.
 */

import {
    compareZhCn,
    deepClone,
} from './core.js';
import {
    applyPresetPromptPatch,
    assignPromptToPresetGroup,
    createEmptyPresetData,
    createNewPresetPrompt,
    discoverPresetPromptGroups,
    extractPresetEntriesForStitch,
    findDuplicatePresetIdentifiers,
    findAuthoritativePresetGroupHolders,
    mapPresetPromptToWorldbookEntry,
    mapWorldbookEntryToPresetPrompt,
    planEntryMigrationIntoTarget,
    planEntryStitchIntoTarget,
    planPresetPromptMigrationIntoTarget,
    planPresetPromptStitchIntoTarget,
    resolvePresetPromptOrderBucket,
    writePresetGroupMemberAssignment,
} from './core/stitch.js';
import { isEntryGroupingEnabledSetting } from './entry-groups/loader.js';
import { verifyNativeDraftBase } from './host-native-write-safety.js';
import {
    emitBridgeEvent,
    fetchWorldbookDirectoryNames,
    fetchWorldInfoUncached,
    flushWorldInfoListRefresh,
    getHostContext,
    getWorldbookEntryGroupConfig,
    getWorldNames,
    getSettings,
    stitchWorldbookEntriesDirect,
    syncWorldInfoCacheIfPresent,
    undoWorldbookStitchDirect,
    withWorldbookWriteLock,
} from './host.js';
import { isLowMemMobile } from './core/env.js';
import { hydrateFavoriteEntriesWithBodies } from './core/entry-favorites.js';
import { ensureFavoriteStoreLoadedAndMigrated, getFavoriteBodyLookup } from './favorite-store.js';

let _presetManagerModule = null;
let _presetManagerModuleTried = false;
let _cachedPresetNames = null;
let _cachedPresetNamesAt = 0;
let _inFlightPresetNamesFetch = null;
const PRESET_NAMES_CACHE_TTL_MS = 15_000;
const _presetWriteLocks = new Map();
const backgroundPresetNames = new Set();

function invalidatePresetNamesCache() {
    _cachedPresetNamesAt = 0;
}

export function __resetPresetCacheForTest() {
    backgroundPresetNames.clear();
    _cachedPresetNames = null;
    _cachedPresetNamesAt = 0;
    _inFlightPresetNamesFetch = null;
}

function recordPresetNameInCache(clean) {
    if (!clean) return;
    if (!Array.isArray(_cachedPresetNames)) {
        _cachedPresetNames = [clean];
    } else if (!_cachedPresetNames.includes(clean)) {
        _cachedPresetNames = [..._cachedPresetNames, clean].sort(compareZhCn);
    }
    invalidatePresetNamesCache();
}

function buildHeaders() {
    const ctx = getHostContext();
    if (typeof ctx?.getRequestHeaders === 'function') {
        return ctx.getRequestHeaders();
    }
    return { 'Content-Type': 'application/json' };
}

function withPresetWriteLock(presetName, task) {
    const key = String(presetName ?? '').trim().toLowerCase();
    if (!key) return Promise.resolve().then(() => task());
    const prev = _presetWriteLocks.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(() => task());
    const tracked = run.catch(() => {}).finally(() => {
        if (_presetWriteLocks.get(key) === tracked) {
            _presetWriteLocks.delete(key);
        }
    });
    _presetWriteLocks.set(key, tracked);
    return run;
}

async function ensurePresetManager() {
    const ctx = getHostContext();
    if (typeof ctx?.getPresetManager === 'function') {
        try {
            const pm = ctx.getPresetManager('openai');
            if (pm) return pm;
        } catch { /* fall through */ }
    }
    if (!_presetManagerModuleTried) {
        _presetManagerModuleTried = true;
        try {
            if (globalThis.location?.href) {
                const url = new URL('/scripts/preset-manager.js', globalThis.location.href).href;
                _presetManagerModule = await import(/* @vite-ignore */ url);
            }
        } catch {
            _presetManagerModule = null;
        }
    }
    if (typeof _presetManagerModule?.getPresetManager === 'function') {
        try {
            return _presetManagerModule.getPresetManager('openai') || null;
        } catch { /* ignore */ }
    }
    return null;
}

function extractNamesFromPresetManager(pm) {
    if (!pm) return null;
    try {
        if (typeof pm.getAllPresets === 'function') {
            const list = pm.getAllPresets();
            if (Array.isArray(list)) {
                return list.map((x) => String(x ?? '').trim()).filter(Boolean);
            }
        }
        if (typeof pm.getPresetList === 'function') {
            const info = pm.getPresetList();
            const pn = info?.preset_names;
            if (Array.isArray(pn)) {
                return pn.map((x) => String(x ?? '').trim()).filter(Boolean);
            }
            if (pn && typeof pn === 'object') {
                return Object.keys(pn).map((x) => String(x ?? '').trim()).filter(Boolean);
            }
        }
    } catch { /* ignore */ }
    return null;
}

/**
 * Synchronous best-effort list of OpenAI preset names from host memory.
 */
export function getPresetNamesSync() {
    const ctx = getHostContext();
    if (typeof ctx?.getPresetManager === 'function') {
        try {
            const names = extractNamesFromPresetManager(ctx.getPresetManager('openai'));
            if (names) {
                _cachedPresetNames = [...new Set([...names, ...backgroundPresetNames])].sort(compareZhCn);
                return [..._cachedPresetNames];
            }
        } catch { /* ignore */ }
    }
    if (Array.isArray(_cachedPresetNames)) {
        return [..._cachedPresetNames];
    }
    return [];
}

async function readPresetFiles({ signal } = {}) {
    try {
        const res = await fetch('/api/settings/get', {
            method: 'POST',
            headers: buildHeaders(),
            body: '{}',
            signal,
        });
        if (!res.ok) return null;
        const data = await res.json();
        const names = data?.openai_setting_names;
        if (Array.isArray(names)) return { names: names.map(String), payloads: data.openai_settings };
        if (names && typeof names === 'object') return { names: Object.keys(names), payloads: null };
    } catch { /* Older hosts can still serve presets through their manager. */ }
    return null;
}

/**
 * The manager lists in-memory presets. The settings endpoint also lists newly written files.
 */
export async function fetchPresetNames({ signal, forceDisk = false } = {}) {
    if (signal?.aborted) return [];
    if (!forceDisk && Array.isArray(_cachedPresetNames) && _cachedPresetNamesAt > 0 && (Date.now() - _cachedPresetNamesAt) < PRESET_NAMES_CACHE_TTL_MS) {
        return [..._cachedPresetNames];
    }
    if (!forceDisk && !signal && _inFlightPresetNamesFetch) {
        const list = await _inFlightPresetNamesFetch;
        return [...list];
    }
    const run = async () => {
        const names = extractNamesFromPresetManager(await ensurePresetManager());
        if (signal?.aborted) return [];
        const canUseManagerNames = Array.isArray(names) && names.length > 0;
        // WHY: /api/settings/get returns every OpenAI preset body; on iOS that is a 20-80MB
        // transient heap spike while a draft is already in memory. The manager's name list is
        // enough for the picker unless the caller explicitly needs disk truth or manager is empty.
        let files = null;
        if (forceDisk || !canUseManagerNames || !isLowMemMobile()) {
            files = await readPresetFiles({ signal });
            if (signal?.aborted) return [];
        }
        const known = names || files ? [...(names || []), ...(files?.names || [])] : (_cachedPresetNames || []);
        _cachedPresetNames = [...new Set([...known, ...(files ? [] : backgroundPresetNames)])].sort(compareZhCn);
        _cachedPresetNamesAt = Date.now();
        return [..._cachedPresetNames];
    };
    if (!forceDisk && !signal) {
        _inFlightPresetNamesFetch = run();
        try {
            const res = await _inFlightPresetNamesFetch;
            return [...res];
        } finally {
            _inFlightPresetNamesFetch = null;
        }
    }
    return run();
}

export async function fetchPresetPayloadUncached(presetName, { preferFile = false, signal } = {}) {
    const clean = String(presetName ?? '').trim();
    if (!clean || signal?.aborted) return null;
    // WHY: The manager can lag behind file-only writes or external changes to a background preset.
    if (hasBackgroundPresetName(clean)) return await readPresetPayloadFromDisk(clean, { signal });
    if (preferFile) {
        const payload = await readPresetPayloadFromDisk(clean, { signal });
        if (signal?.aborted) return null;
        if (payload) return payload;
    }

    const pm = await ensurePresetManager();
    if (signal?.aborted) return null;
    const identity = inspectPresetNameIdentity(clean, extractNamesFromPresetManager(pm));
    if (!identity.ok && identity.ambiguous) return null;
    if (!identity.ok) {
        // A differently cased manager entry is not proof that it is this exact file.
        return await readPresetPayloadFromDisk(clean, { signal });
    }
    if (pm) {
        try {
            if (typeof pm.getCompletionPresetByName === 'function') {
                const raw = pm.getCompletionPresetByName(clean);
                if (isValidPresetPayload(raw)) return deepClone(raw);
            }
            if (typeof pm.getPresetSettings === 'function') {
                const raw = pm.getPresetSettings(clean);
                if (isValidPresetPayload(raw)) return deepClone(raw);
            }
        } catch { /* fall through to HTTP */ }
    }

    return preferFile ? null : await readPresetPayloadFromDisk(clean, { signal });
}

function isValidPresetPayload(raw) {
    return Boolean(raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw.prompts));
}

async function readPresetPayloadFromDisk(clean, { signal } = {}) {
    try {
        const res = await fetch('/api/presets/get', {
            method: 'POST',
            headers: buildHeaders(),
            body: JSON.stringify({ apiId: 'openai', name: clean }),
            signal,
        });
        if (res.ok) {
            const data = await res.json();
            const candidate = data?.preset ?? data;
            if (!signal?.aborted && isValidPresetPayload(candidate)) return candidate;
        }
    } catch { /* Other hosts include preset contents in settings. */ }

    // WHY: Closing the workbench must not start a full-settings download after an aborted read.
    if (signal?.aborted) return null;
    const files = await readPresetFiles({ signal });
    if (signal?.aborted) return null;
    const index = files?.names.indexOf(clean) ?? -1;
    if (index < 0 || !Array.isArray(files.payloads) || files.payloads.length !== files.names.length) return null;
    try {
        const raw = files.payloads[index];
        const payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return isValidPresetPayload(payload) ? payload : null;
    } catch { return null; }
}

function normalizePresetNameKey(name) {
    return String(name ?? '').trim().toLowerCase();
}

function inspectPresetNameIdentity(name, names) {
    const clean = String(name ?? '').trim();
    if (!clean || !Array.isArray(names)) return { ok: true, known: false, exact: false, ambiguous: false };
    const folded = normalizePresetNameKey(clean);
    const matches = names.map((raw) => String(raw ?? '').trim()).filter((item) => normalizePresetNameKey(item) === folded);
    const exactMatches = matches.filter((item) => item === clean);
    if (matches.length > 1) {
        return {
            ok: false,
            known: true,
            exact: exactMatches.length === 1,
            ambiguous: true,
            error: `预设名称「${clean}」存在大小写重名，无法确认唯一目标，已阻止写入。`,
        };
    }
    if (exactMatches.length === 1) return { ok: true, known: true, exact: true, ambiguous: false };
    if (matches.length === 1) {
        return {
            ok: false,
            known: true,
            exact: false,
            ambiguous: false,
            error: `预设「${clean}」与已存在名称「${matches[0]}」大小写不同，无法确认目标，已阻止写入。`,
        };
    }
    return { ok: true, known: false, exact: false, ambiguous: false };
}

function duplicatePresetIdentifierError(presetData, identifiers) {
    const duplicates = findDuplicatePresetIdentifiers(presetData, identifiers);
    if (!duplicates.length) return '';
    return `预设中存在重复条目标识「${duplicates.join('、')}」，无法确认唯一条目，已阻止写入。`;
}

function findDuplicateWorldbookUids(worldbook, identifiers = null) {
    const wanted = identifiers == null
        ? null
        : new Set((Array.isArray(identifiers) ? identifiers : [identifiers]).map((x) => String(x ?? '').trim()).filter(Boolean));
    const counts = new Map();
    const entries = worldbook?.entries;
    const visit = (entry, key) => {
        if (!entry || typeof entry !== 'object') return;
        const uid = String(entry.uid ?? key).trim();
        if (wanted && !wanted.has(uid)) return;
        counts.set(uid, (counts.get(uid) || 0) + 1);
    };
    if (Array.isArray(entries)) entries.forEach((entry, index) => visit(entry, index));
    else if (entries && typeof entries === 'object') {
        for (const [key, entry] of Object.entries(entries)) visit(entry, key);
    }
    return [...counts.entries()].filter(([, count]) => count > 1).map(([uid]) => uid);
}

function duplicateWorldbookUidError(worldbook, identifiers) {
    const duplicates = findDuplicateWorldbookUids(worldbook, identifiers);
    if (!duplicates.length) return '';
    return `世界书中存在重复条目标识「${duplicates.join('、')}」，无法确认唯一条目，已阻止写入。`;
}

function hasBackgroundPresetName(name) {
    const clean = String(name ?? '').trim();
    return Boolean(clean && backgroundPresetNames.has(clean));
}

function removeFromBackgroundPresetNames(name) {
    const clean = String(name ?? '').trim();
    if (clean) backgroundPresetNames.delete(clean);
}

function getActivePresetName(pm, ctx = getHostContext()) {
    try {
        if (typeof pm?.getSelectedPresetName === 'function') {
            const v = String(pm.getSelectedPresetName() ?? '').trim();
            if (v) return v;
        }
        const info = (typeof pm?.getPresetList === 'function' ? pm.getPresetList() : null)
            || (pm?.presetList && typeof pm.presetList === 'object' ? pm.presetList : null);
        if (info) {
            const fromSettings = String(info?.settings?.preset_settings_openai ?? '').trim();
            if (fromSettings) return fromSettings;
            if (typeof pm?.getSelectedPreset === 'function') {
                const sel = pm.getSelectedPreset();
                if (sel !== undefined && sel !== null) {
                    const pn = info.preset_names;
                    if (Array.isArray(pn)) {
                        if (typeof sel === 'number' || /^\d+$/.test(String(sel))) {
                            const byIdx = String(pn[Number(sel)] ?? '').trim();
                            if (byIdx) return byIdx;
                        } else if (typeof sel === 'string') {
                            const cleanSel = String(sel).trim();
                            const exact = pn.filter((n) => String(n ?? '').trim() === cleanSel);
                            if (exact.length === 1) return cleanSel;
                            const folded = pn.filter((n) => normalizePresetNameKey(n) === normalizePresetNameKey(cleanSel));
                            if (folded.length === 1) return String(folded[0]).trim();
                            if (folded.length > 1) return '';
                        }
                    } else if (pn && typeof pn === 'object') {
                        const hit = Object.entries(pn).find(([, val]) => val === sel || String(val) === String(sel));
                        if (hit) return String(hit[0]).trim();
                        if (typeof sel === 'string' && Object.hasOwn(pn, sel)) {
                            const direct = String(sel).trim();
                            if (direct) return direct;
                        }
                    }
                }
            }
        }
    } catch { /* fall through */ }
    const fromCtx = String(ctx?.chatCompletionSettings?.preset_settings_openai ?? '').trim();
    if (fromCtx) return fromCtx;
    const fromGlobal = String(globalThis.oai_settings?.preset_settings_openai ?? '').trim();
    if (fromGlobal) return fromGlobal;
    const fromDom = String(globalThis.document?.querySelector?.('#settings_preset_openai')?.selectedOptions?.[0]?.textContent ?? '').trim();
    if (fromDom) return fromDom;
    return '';
}

function syncPresetManagerCacheEntry(pm, presetName, presetData) {
    try {
        const info = (typeof pm?.getPresetList === 'function' ? pm.getPresetList() : null)
            || (pm?.presetList && typeof pm.presetList === 'object' ? pm.presetList : null);
        if (!info || !info.presets) return false;
        const clean = String(presetName ?? '').trim();
        if (!clean) return false;
        if (Array.isArray(info.presets)) {
            let idx = -1;
            if (Array.isArray(info.preset_names)) {
                const exact = info.preset_names.map((n, i) => String(n ?? '').trim() === clean ? i : -1).filter((i) => i >= 0);
                if (exact.length !== 1) return false;
                [idx] = exact;
            } else if (info.preset_names && typeof info.preset_names === 'object') {
                const exactKeys = Object.keys(info.preset_names).filter((k) => String(k).trim() === clean);
                if (exactKeys.length !== 1) return false;
                const rawIdx = Number(info.preset_names[exactKeys[0]]);
                if (Number.isInteger(rawIdx)) idx = rawIdx;
            }
            const hasFoldedCollision = extractNamesFromPresetManager(pm)?.filter((n) => (
                normalizePresetNameKey(n) === normalizePresetNameKey(clean)
            )).length > 1;
            if (idx < 0 && typeof pm?.findPreset === 'function' && !hasFoldedCollision) {
                const found = pm.findPreset(presetName);
                if (typeof found === 'number' && Number.isInteger(found)) idx = found;
            }
            if (idx >= 0 && idx < info.presets.length) {
                info.presets[idx] = typeof info.presets[idx] === 'string'
                    ? JSON.stringify(presetData)
                    : deepClone(presetData);
                return true;
            }
            return false;
        }
        if (typeof info.presets === 'object') {
            const exactKeys = Object.keys(info.presets).filter((k) => String(k).trim() === clean);
            if (exactKeys.length === 1) {
                const matchedKey = exactKeys[0];
                info.presets[matchedKey] = typeof info.presets[matchedKey] === 'string'
                    ? JSON.stringify(presetData)
                    : deepClone(presetData);
                return true;
            }
        }
    } catch { /* non-fatal */ }
    return false;
}

async function persistPresetPayload(presetName, presetData, { background = false, preferBackgroundWhenUnknown = true } = {}) {
    const clean = String(presetName ?? '').trim();
    const pm = await ensurePresetManager();
    const ctx = getHostContext();
    const activeName = getActivePresetName(pm, ctx);
    if (activeName && activeName !== clean && normalizePresetNameKey(activeName) === normalizePresetNameKey(clean)) {
        return {
            ok: false,
            error: `预设「${clean}」与当前激活名称「${activeName}」大小写不同，无法确认目标，已阻止写入。`,
        };
    }
    const registeredNames = extractNamesFromPresetManager(pm);
    const identity = inspectPresetNameIdentity(clean, registeredNames);
    if (!identity.ok) return { ok: false, error: identity.error };
    const isActivePreset = Boolean(activeName && activeName === clean);
    const isKnownInactivePreset = Boolean(activeName && activeName !== clean && identity.exact);
    const isRegistered = Boolean(identity.exact);

    // WHY: pm.savePreset syncs live oai_settings & UI, but it also selects the saved preset.
    // Use pm.savePreset when saving the currently active preset (so changes apply immediately),
    // and keep disk-only writes for known inactive/new/guarded-unknown presets.
    let usePresetManager = false;
    if (!background && pm && typeof pm.savePreset === 'function') {
        if (isActivePreset) {
            usePresetManager = true;
        } else if (isKnownInactivePreset || preferBackgroundWhenUnknown) {
            usePresetManager = false;
        } else {
            usePresetManager = !hasBackgroundPresetName(clean) && isRegistered;
        }
    }

    if (usePresetManager) {
        try {
            await pm.savePreset(clean, presetData);
            removeFromBackgroundPresetNames(clean);
            if (typeof ctx?.saveSettingsDebounced === 'function') {
                ctx.saveSettingsDebounced();
            }
            invalidatePresetNamesCache();
            return { ok: true };
        } catch (err) {
            return { ok: false, error: `保存预设失败：${err?.message || err}` };
        }
    }

    const isUnlistedInManager = Array.isArray(registeredNames) && !isRegistered;
    const isolated = background || isKnownInactivePreset || preferBackgroundWhenUnknown || isUnlistedInManager || hasBackgroundPresetName(clean);
    try {
        const res = await fetch('/api/presets/save', {
            method: 'POST',
            headers: buildHeaders(),
            body: JSON.stringify({ apiId: 'openai', name: clean, preset: presetData }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        syncPresetManagerCacheEntry(pm, clean, presetData);
        if (isolated) backgroundPresetNames.add(clean);
        if (Array.isArray(_cachedPresetNames) && !_cachedPresetNames.includes(clean)) {
            _cachedPresetNames = [..._cachedPresetNames, clean].sort(compareZhCn);
        }
        invalidatePresetNamesCache();
        return { ok: true };
    } catch (err) {
        return { ok: false, error: `保存预设失败：${err?.message || err}` };
    }
}

/**
 * Fetch normalized stitch entries + optional structural prompt groups from a Chat Completion preset.
 */
async function fetchPresetEntriesForStitch(presetName) {
    const clean = String(presetName ?? '').trim();
    if (!clean) return { ok: false, error: '预设名称为空', entries: [], groupConfig: null };
    const payload = await fetchPresetPayloadUncached(clean);
    if (!payload || typeof payload !== 'object') {
        return { ok: false, error: `无法读取预设「${clean}」`, entries: [], groupConfig: null };
    }
    const ctx = getHostContext();
    const extSettings = ctx?.extensionSettings || globalThis.extension_settings || null;
    return {
        ok: true,
        presetName: clean,
        entries: extractPresetEntriesForStitch(payload),
        groupConfig: discoverPresetPromptGroups(clean, payload, extSettings),
    };
}

// Kept as a named re-export so existing host-preset callers keep their public import path.
export { getWorldbookEntryGroupConfig };

/**
 * Assign newly stitched worldbook entry UIDs into a specific entry group when dropped into that group.
 */
export function assignWorldbookEntriesToGroup(worldName, uids = [], groupId = '') {
    const clean = String(worldName ?? '').trim();
    const cleanGid = String(groupId ?? '').trim();
    if (!clean || !cleanGid || !Array.isArray(uids) || uids.length === 0) {
        return false;
    }
    if (!isEntryGroupingEnabledSetting(getSettings())) return false;
    const ctx = getHostContext();
    const ext = ctx?.extensionSettings || globalThis.extension_settings || null;
    const bookCfg = ext?.worldbook_entry_groups?.books?.[clean];
    if (!bookCfg || !Array.isArray(bookCfg.groups)) return false;
    if (cleanGid !== '__ungrouped__' && !bookCfg.groups.some((g) => String(g?.id ?? '') === cleanGid)) return false;
    if (!bookCfg.assignments || typeof bookCfg.assignments !== 'object') bookCfg.assignments = {};
    for (const uid of uids) {
        if (cleanGid === '__ungrouped__') delete bookCfg.assignments[String(uid)];
        else bookCfg.assignments[String(uid)] = cleanGid;
    }
    if (typeof ctx?.saveSettingsDebounced === 'function') {
        ctx.saveSettingsDebounced();
    }
    return true;
}

export function reorderWorldbookEntryGroups(worldName, orderedGroupIds) {
    const ctx = getHostContext();
    const ext = ctx?.extensionSettings || globalThis.extension_settings;
    const config = ext?.worldbook_entry_groups?.books?.[worldName];
    if (!Array.isArray(config?.groups)) return false;
    const rank = new Map(orderedGroupIds.map((id, index) => [id, index]));
    config.groups.sort((a, b) => (rank.get(String(a.id)) ?? Infinity) - (rank.get(String(b.id)) ?? Infinity));
    ctx?.saveSettingsDebounced?.();
    return true;
}

/**
 * Save a patch (`enabled`/`disable`, `name`, `content`, `role`, `injection_depth`, `injection_order`)
 * onto a single prompt in a preset.
 */
export async function savePresetEntryPatch(presetName, identifier, patch = {}) {
    const clean = String(presetName ?? '').trim();
    const id = String(identifier ?? '').trim();
    if (!clean || !id) return { ok: false, error: '预设名称或条目标识为空' };

    return withPresetWriteLock(clean, async () => {
        const payload = await fetchPresetPayloadUncached(clean);
        if (!payload || typeof payload !== 'object') {
            return { ok: false, error: `无法读取预设「${clean}」` };
        }
        const ambiguous = duplicatePresetIdentifierError(payload, [id]);
        if (ambiguous) return { ok: false, error: ambiguous };
        const applied = applyPresetPromptPatch(payload, id, patch);
        if (!applied.ok) return applied;
        const saved = await persistPresetPayload(clean, applied.nextPresetData);
        if (!saved.ok) return saved;
        return { ok: true };
    });
}

/**
 * Toggle a preset prompt group's enabled state and sync all member prompts in the native preset file.
 */
export async function togglePresetPromptGroupEnabledDirect(presetName, groupId, enabled) {
    const clean = String(presetName ?? '').trim();
    const gid = String(groupId ?? '').trim();
    if (!clean || !gid || gid === '__ungrouped__') {
        return { ok: false, error: '预设名称或分组标识无效' };
    }
    const nextOn = Boolean(enabled);

    return withPresetWriteLock(clean, async () => {
        const payload = await fetchPresetPayloadUncached(clean);
        if (!payload || typeof payload !== 'object') {
            return { ok: false, error: `无法读取预设「${clean}」` };
        }

        // Structurally locate presetPromptGroups inside payload.extensions (no hardcoded vendor namespace)
        let ppg = null;
        if (payload.extensions && typeof payload.extensions === 'object') {
            for (const val of Object.values(payload.extensions)) {
                if (val && typeof val === 'object' && val.presetPromptGroups && typeof val.presetPromptGroups === 'object') {
                    ppg = val.presetPromptGroups;
                    break;
                }
            }
        }
        if (!ppg || !Array.isArray(ppg.groups)) {
            return { ok: false, error: '未在预设中找到分组配置' };
        }

        const targetGroup = ppg.groups.find((g) => String(g?.id ?? '').trim() === gid);
        if (!targetGroup) {
            return { ok: false, error: '未找到目标预设分组' };
        }
        targetGroup.enabled = nextOn;

        const memberIds = new Set();
        const collectAssigned = (mapObj) => {
            if (!mapObj || typeof mapObj !== 'object') return;
            for (const [pid, assignedGid] of Object.entries(mapObj)) {
                const rawVal = typeof assignedGid === 'object'
                    ? (assignedGid?.groupId ?? assignedGid?.group ?? assignedGid?.id ?? '')
                    : assignedGid;
                if (String(rawVal ?? '').trim() === gid) memberIds.add(String(pid));
            }
        };
        collectAssigned(ppg.prompts);
        collectAssigned(ppg.assignments);
        const directIds = targetGroup.promptIds || targetGroup.identifiers || targetGroup.prompts;
        if (Array.isArray(directIds)) {
            for (const pid of directIds) {
                const s = String(pid ?? '').trim();
                if (s) memberIds.add(s);
            }
        }

        if (Array.isArray(payload.prompts)) {
            for (const p of payload.prompts) {
                if (p && memberIds.has(String(p.identifier ?? ''))) {
                    p.enabled = nextOn;
                }
            }
        }
        if (Array.isArray(payload.prompt_order)) {
            for (const bucket of payload.prompt_order) {
                if (!Array.isArray(bucket?.order)) continue;
                for (const item of bucket.order) {
                    if (item && memberIds.has(String(item.identifier ?? ''))) {
                        item.enabled = nextOn;
                    }
                }
            }
        }

        const saved = await persistPresetPayload(clean, payload);
        if (!saved.ok) return saved;
        return { ok: true, enabled: nextOn, affectedUids: [...memberIds] };
    });
}

function findPresetPromptGroupsNode(payload) {
    if (!payload?.extensions || typeof payload.extensions !== 'object') return null;
    for (const val of Object.values(payload.extensions)) {
        if (val && typeof val === 'object' && val.presetPromptGroups && typeof val.presetPromptGroups === 'object') {
            return val.presetPromptGroups;
        }
    }
    return null;
}

function removeIdsFromPresetGroupNode(ppg, idSet) {
    if (!ppg || typeof ppg !== 'object' || !(idSet instanceof Set) || idSet.size === 0) return;
    for (const dictKey of ['prompts', 'assignments']) {
        const dict = ppg[dictKey];
        if (!dict || typeof dict !== 'object' || Array.isArray(dict)) continue;
        for (const pid of Object.keys(dict)) {
            if (idSet.has(String(pid).trim())) delete dict[pid];
        }
    }
    if (Array.isArray(ppg.groups)) {
        for (const g of ppg.groups) {
            if (!g || typeof g !== 'object') continue;
            for (const arrKey of ['promptIds', 'identifiers', 'prompts']) {
                if (Array.isArray(g[arrKey])) {
                    g[arrKey] = g[arrKey].filter((item) => {
                        const s = String(typeof item === 'object' ? (item?.identifier ?? item?.uid ?? item?.id ?? '') : (item ?? '')).trim();
                        return !idSet.has(s);
                    });
                }
            }
        }
    }
}

/**
 * Reorder preset prompt groups inside `presetData.extensions.*.presetPromptGroups.groups`
 * and persist back to the native preset file (returns an undoRecord for atomic undo).
 */
export async function reorderPresetPromptGroupsDirect(presetName, orderedGroupIds = []) {
    const clean = String(presetName ?? '').trim();
    if (!clean || !Array.isArray(orderedGroupIds) || orderedGroupIds.length === 0) {
        return { ok: false, error: '预设名称或分组顺序为空' };
    }

    return withPresetWriteLock(clean, async () => {
        const payload = await fetchPresetPayloadUncached(clean);
        if (!payload || typeof payload !== 'object') {
            return { ok: false, error: `无法读取预设「${clean}」` };
        }
        const ppg = findPresetPromptGroupsNode(payload);
        if (!ppg || !Array.isArray(ppg.groups) || ppg.groups.length < 2) {
            return { ok: false, error: '未在预设中找到可调序的分组' };
        }
        const prevSnapshot = deepClone(payload);
        const byId = new Map(ppg.groups.map((g) => [String(g?.id ?? ''), g]));
        const nextGroups = [];
        const seen = new Set();
        for (const rawId of orderedGroupIds) {
            const id = String(rawId ?? '').trim();
            if (!id || seen.has(id) || !byId.has(id)) continue;
            seen.add(id);
            nextGroups.push(byId.get(id));
        }
        for (const g of ppg.groups) {
            const id = String(g?.id ?? '');
            if (!seen.has(id)) nextGroups.push(g);
        }
        ppg.groups = nextGroups;

        const saved = await persistPresetPayload(clean, payload);
        if (!saved.ok) return saved;
        return {
            ok: true,
            undoRecord: {
                targetKind: 'preset',
                targetName: clean,
                targetWorldName: clean,
                previousFullPayload: prevSnapshot,
                timestamp: Date.now(),
            },
        };
    });
}

/**
 * 预设分组 CRUD（兼容柏宝箱结构：extensions.<vendor>.presetPromptGroups = { groups, prompts }）。
 * 写入时如果预设已有第三方厂商命名空间就复用它，否则落到 `worldbook_organizer` 命名空间，
 * 这样新建/改名/解散出来的分组能被原插件与酒馆继续识别。
 */
function ensurePresetGroupsNode(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const existing = findPresetPromptGroupsNode(payload);
    if (existing) return existing;
    if (!payload.extensions || typeof payload.extensions !== 'object' || Array.isArray(payload.extensions)) {
        payload.extensions = {};
    }
    if (!payload.extensions.worldbook_organizer || typeof payload.extensions.worldbook_organizer !== 'object') {
        payload.extensions.worldbook_organizer = {};
    }
    const node = { groups: [], prompts: {} };
    payload.extensions.worldbook_organizer.presetPromptGroups = node;
    return node;
}

function presetGroupUndoRecord(clean, prevSnapshot) {
    return {
        targetKind: 'preset',
        targetName: clean,
        targetWorldName: clean,
        previousFullPayload: prevSnapshot,
        op: 'preset-group',
        timestamp: Date.now(),
    };
}

/**
 * 新建预设分组。uids 可选：传入时把这些条目归进新组（首尾条目由调用方按顺序给出）。
 */
async function createPresetPromptGroupDirect(presetName, groupName, uids = []) {
    const clean = String(presetName ?? '').trim();
    const name = String(groupName ?? '').trim();
    if (!clean) return { ok: false, error: '未指定预设' };
    if (!name) return { ok: false, error: '分组名不能为空' };
    const ids = [...new Set((Array.isArray(uids) ? uids : []).map((u) => String(u ?? '').trim()).filter(Boolean))];

    return withPresetWriteLock(clean, async () => {
        const payload = await fetchPresetPayloadUncached(clean);
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.prompts)) {
            return { ok: false, error: `无法读取预设「${clean}」` };
        }
        const prevSnapshot = deepClone(payload);
        const ppg = ensurePresetGroupsNode(payload);
        if (!Array.isArray(ppg.groups)) ppg.groups = [];
        if (!ppg.prompts || typeof ppg.prompts !== 'object' || Array.isArray(ppg.prompts)) ppg.prompts = {};
        if (ppg.groups.some((g) => String(g?.name ?? '').trim() === name)) {
            return { ok: false, error: `已存在同名预设分组「${name}」` };
        }
        const used = new Set(ppg.groups.map((g) => String(g?.id ?? '')));
        let seq = ppg.groups.length + 1;
        let id = `pg_${seq}`;
        while (used.has(id)) { seq += 1; id = `pg_${seq}`; }
        const holders = findAuthoritativePresetGroupHolders(payload);
        const isThirdParty = holders.thirdParty.some((h) => h.ppg === ppg);
        const hasMemberArrays = ppg.groups.some((g) => g && Array.isArray(g.promptIds));
        const nextGroup = hasMemberArrays || !isThirdParty
            ? { id, name, enabled: true, promptIds: [] }
            : { id, name, enabled: true };
        ppg.groups.push(nextGroup);
        for (const pid of ids) {
            writePresetGroupMemberAssignment(ppg, pid, id, { isThirdParty });
        }
        const saved = await persistPresetPayload(clean, payload);
        if (!saved.ok) return saved;
        return { ok: true, groupId: id, assigned: ids.length, undoRecord: presetGroupUndoRecord(clean, prevSnapshot) };
    });
}

/** 重命名预设分组（只改显示名，成员归属与注入顺序不变）。 */
async function renamePresetPromptGroupDirect(presetName, groupId, newName) {
    const clean = String(presetName ?? '').trim();
    const gid = String(groupId ?? '').trim();
    const name = String(newName ?? '').trim();
    if (!clean || !gid) return { ok: false, error: '预设或分组标识无效' };
    if (!name) return { ok: false, error: '分组名不能为空' };

    return withPresetWriteLock(clean, async () => {
        const payload = await fetchPresetPayloadUncached(clean);
        if (!payload || typeof payload !== 'object') return { ok: false, error: `无法读取预设「${clean}」` };
        const ppg = findPresetPromptGroupsNode(payload);
        if (!ppg || !Array.isArray(ppg.groups)) return { ok: false, error: '未在预设中找到分组配置' };
        const group = ppg.groups.find((g) => String(g?.id ?? '') === gid);
        if (!group) return { ok: false, error: '未找到目标预设分组' };
        if (ppg.groups.some((g) => g !== group && String(g?.name ?? '').trim() === name)) {
            return { ok: false, error: `已存在同名预设分组「${name}」` };
        }
        const prevSnapshot = deepClone(payload);
        group.name = name;
        group.title = name; // 兼容按 title 读取分组名的第三方插件
        const saved = await persistPresetPayload(clean, payload);
        if (!saved.ok) return saved;
        return { ok: true, groupId: gid, undoRecord: presetGroupUndoRecord(clean, prevSnapshot) };
    });
}

/**
 * 解散预设分组：只移除分组标识/边界，组内全部条目**原地完整保留**，绝不删除 prompt。
 */
async function dissolvePresetPromptGroupDirect(presetName, groupId) {
    const clean = String(presetName ?? '').trim();
    const gid = String(groupId ?? '').trim();
    if (!clean || !gid || gid === '__ungrouped__') return { ok: false, error: '预设或分组标识无效' };

    return withPresetWriteLock(clean, async () => {
        const payload = await fetchPresetPayloadUncached(clean);
        if (!payload || typeof payload !== 'object') return { ok: false, error: `无法读取预设「${clean}」` };
        const ppg = findPresetPromptGroupsNode(payload);
        if (!ppg || !Array.isArray(ppg.groups)) return { ok: false, error: '未在预设中找到分组配置' };
        const idx = ppg.groups.findIndex((g) => String(g?.id ?? '') === gid);
        if (idx < 0) return { ok: false, error: '未找到目标预设分组' };
        const prevSnapshot = deepClone(payload);
        const beforeCount = Array.isArray(payload.prompts) ? payload.prompts.length : 0;
        const dissolvedName = String(ppg.groups[idx]?.name ?? ppg.groups[idx]?.title ?? '').trim();
        ppg.groups.splice(idx, 1);
        for (const dictKey of ['prompts', 'assignments']) {
            const dict = ppg[dictKey];
            if (!dict || typeof dict !== 'object' || Array.isArray(dict)) continue;
            for (const [pid, assigned] of Object.entries(dict)) {
                const g = typeof assigned === 'object' ? (assigned?.groupId ?? assigned?.group ?? assigned?.id) : assigned;
                const val = String(g ?? '').trim();
                if (val === gid || (dissolvedName && val === dissolvedName)) delete dict[pid];
            }
        }
        // 清掉 prompt 上的内联分组字段，但保留 prompt 本体与全部正文
        if (Array.isArray(payload.prompts)) {
            for (const p of payload.prompts) {
                if (!p || typeof p !== 'object') continue;
                for (const field of ['group', 'category', 'folder']) {
                    const fVal = String(p[field] ?? '').trim();
                    if (fVal && (fVal === gid || (dissolvedName && fVal === dissolvedName))) {
                        delete p[field];
                    }
                }
            }
        }
        const afterCount = Array.isArray(payload.prompts) ? payload.prompts.length : 0;
        if (afterCount !== beforeCount) {
            return { ok: false, error: '解散分组时检测到条目数量变化，已取消写入以保护数据' };
        }
        const saved = await persistPresetPayload(clean, payload);
        if (!saved.ok) return saved;
        return { ok: true, keptEntries: afterCount, undoRecord: presetGroupUndoRecord(clean, prevSnapshot) };
    });
}

/**
 * Delete a 柏宝箱 preset prompt group AND all member prompts belonging to it atomically.
 * Captures the pre-delete full payload in `undoRecord` so a single undo restores group + entries.
 */
export async function deletePresetPromptGroupWithEntriesDirect(presetName, groupId) {
    const clean = String(presetName ?? '').trim();
    const gid = String(groupId ?? '').trim();
    if (!clean || !gid || gid === '__ungrouped__') return { ok: false, error: '预设或分组标识无效' };

    return withPresetWriteLock(clean, async () => {
        const payload = await fetchPresetPayloadUncached(clean);
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.prompts)) {
            return { ok: false, error: `无法读取预设「${clean}」` };
        }
        const ppg = findPresetPromptGroupsNode(payload);
        if (!ppg || !Array.isArray(ppg.groups)) return { ok: false, error: '未在预设中找到分组配置' };
        const idx = ppg.groups.findIndex((g) => String(g?.id ?? '') === gid);
        if (idx < 0) return { ok: false, error: '未找到目标预设分组' };
        const prevSnapshot = deepClone(payload);
        const grp = ppg.groups[idx];
        const deletedGroupName = String(grp?.name ?? grp?.title ?? gid).trim() || gid;

        // Collect all prompt identifiers assigned to this group across dicts, group arrays, and inline fields
        const idSet = new Set();
        for (const dictKey of ['prompts', 'assignments']) {
            const dict = ppg[dictKey];
            if (!dict || typeof dict !== 'object' || Array.isArray(dict)) continue;
            for (const [pid, assigned] of Object.entries(dict)) {
                const g = typeof assigned === 'object' ? (assigned?.groupId ?? assigned?.group ?? assigned?.id) : assigned;
                const val = String(g ?? '').trim();
                if (val === gid || val === deletedGroupName) idSet.add(String(pid).trim());
            }
        }
        for (const arrKey of ['promptIds', 'identifiers', 'prompts', 'entries', 'members', 'ids']) {
            if (!Array.isArray(grp[arrKey])) continue;
            for (const item of grp[arrKey]) {
                const pid = String(typeof item === 'object' ? (item?.identifier ?? item?.uid ?? item?.id ?? '') : (item ?? '')).trim();
                if (pid) idSet.add(pid);
            }
        }
        for (const p of payload.prompts) {
            if (!p || typeof p !== 'object') continue;
            const pid = String(p.identifier ?? '').trim();
            if (!pid) continue;
            for (const field of ['group', 'category', 'folder']) {
                const fVal = String(p[field] ?? '').trim();
                if (fVal && (fVal === gid || fVal === deletedGroupName)) idSet.add(pid);
            }
        }

        const duplicateIds = findDuplicatePresetIdentifiers(payload, [...idSet]);
        if (duplicateIds.length) {
            return { ok: false, error: `预设分组包含重复条目标识「${duplicateIds.join('、')}」，无法确认唯一条目，已阻止删除。` };
        }

        // Remove the group + clean references
        ppg.groups.splice(idx, 1);
        removeIdsFromPresetGroupNode(ppg, idSet);
        for (const dictKey of ['prompts', 'assignments']) {
            const dict = ppg[dictKey];
            if (!dict || typeof dict !== 'object' || Array.isArray(dict)) continue;
            for (const [pid, assigned] of Object.entries(dict)) {
                const g = typeof assigned === 'object' ? (assigned?.groupId ?? assigned?.group ?? assigned?.id) : assigned;
                const val = String(g ?? '').trim();
                if (val === gid || val === deletedGroupName) delete dict[pid];
            }
        }

        // Remove all member prompts from `prompts` and every `prompt_order` bucket
        const beforeCount = payload.prompts.length;
        if (idSet.size > 0) {
            payload.prompts = payload.prompts.filter((p) => !idSet.has(String(p?.identifier ?? '').trim()));
            if (Array.isArray(payload.prompt_order)) {
                for (const bucket of payload.prompt_order) {
                    if (bucket && Array.isArray(bucket.order)) {
                        bucket.order = bucket.order.filter((o) => !idSet.has(String(o?.identifier ?? '').trim()));
                    }
                }
            }
        }
        const deletedEntryCount = Math.max(0, beforeCount - payload.prompts.length);

        const saved = await persistPresetPayload(clean, payload);
        if (!saved.ok) return saved;
        return {
            ok: true,
            deletedGroupName,
            deletedEntryCount,
            undoRecord: presetGroupUndoRecord(clean, prevSnapshot),
        };
    });
}

/**
 * Reorder a single preset entry within `prompt_order` & `prompts` and optionally move it
 * into another preset prompt group (`targetGroupId`), persisting back to the native preset file.
 */
export async function reorderPresetEntryDirect(presetName, sourceUid, { targetUid = null, targetGroupId = null } = {}) {
    const clean = String(presetName ?? '').trim();
    const srcId = String(sourceUid ?? '').trim();
    const dstId = targetUid !== null && targetUid !== undefined ? String(targetUid).trim() : '';
    if (!clean || !srcId) return { ok: false, error: '预设名称或条目标识为空' };
    if (srcId === dstId && targetGroupId === null) return { ok: true, changed: false };

    return withPresetWriteLock(clean, async () => {
        const payload = await fetchPresetPayloadUncached(clean);
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.prompts)) {
            return { ok: false, error: `无法读取预设「${clean}」` };
        }
        const duplicateIds = findDuplicatePresetIdentifiers(payload, [srcId, dstId]);
        if (duplicateIds.length) {
            return { ok: false, error: `预设中存在重复条目标识「${duplicateIds.join('、')}」，无法确认唯一条目，已阻止移动。` };
        }
        const prevSnapshot = deepClone(payload);

        // 1. Reorder inside `prompt_order` buckets
        const bucket = resolvePresetPromptOrderBucket(payload, { createIfMissing: true });
        if (Array.isArray(bucket?.order)) {
            const fromIdx = bucket.order.findIndex((item) => String(item?.identifier ?? '') === srcId);
            if (fromIdx >= 0) {
                const [moved] = bucket.order.splice(fromIdx, 1);
                if (dstId) {
                    const toIdx = bucket.order.findIndex((item) => String(item?.identifier ?? '') === dstId);
                    if (toIdx >= 0) bucket.order.splice(toIdx, 0, moved);
                    else bucket.order.push(moved);
                } else {
                    bucket.order.push(moved);
                }
            }
        }

        // 2. Keep `prompts` array order consistent
        if (Array.isArray(payload.prompts)) {
            const fromIdx = payload.prompts.findIndex((p) => String(p?.identifier ?? '') === srcId);
            if (fromIdx >= 0) {
                const [moved] = payload.prompts.splice(fromIdx, 1);
                if (dstId) {
                    const toIdx = payload.prompts.findIndex((p) => String(p?.identifier ?? '') === dstId);
                    if (toIdx >= 0) payload.prompts.splice(toIdx, 0, moved);
                    else payload.prompts.push(moved);
                } else {
                    payload.prompts.push(moved);
                }
            }
        }

        // 3. Optionally move across presetPromptGroups
        if (targetGroupId !== null && targetGroupId !== undefined) {
            const holders = findAuthoritativePresetGroupHolders(payload);
            const targetHolders = holders.thirdParty.length > 0
                ? holders.thirdParty.map((h) => ({ ppg: h.ppg, isThirdParty: true }))
                : (holders.own ? [{ ppg: holders.own, isThirdParty: false }] : []);
            const cleanGid = String(targetGroupId).trim();
            for (const { ppg, isThirdParty } of targetHolders) {
                writePresetGroupMemberAssignment(ppg, srcId, cleanGid, { isThirdParty, insertBeforeId: dstId || null });
            }
        }

        const saved = await persistPresetPayload(clean, payload);
        if (!saved.ok) return saved;
        return {
            ok: true,
            changed: true,
            undoRecord: {
                targetKind: 'preset',
                targetName: clean,
                targetWorldName: clean,
                previousFullPayload: prevSnapshot,
                timestamp: Date.now(),
            },
        };
    });
}

/**
 * Create a new prompt entry (System / User / Assistant) directly inside a preset.
 */
export async function createPresetEntryDirect(presetName, initialFields = {}) {
    const clean = String(presetName ?? '').trim();
    if (!clean) return { ok: false, error: '预设名称为空' };

    return withPresetWriteLock(clean, async () => {
        const payload = await fetchPresetPayloadUncached(clean);
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.prompts)) {
            return { ok: false, error: `无法读取预设「${clean}」` };
        }
        const existingIds = new Set(payload.prompts.map((p) => String(p?.identifier ?? '').trim()).filter(Boolean));
        const prompt = createNewPresetPrompt(initialFields, existingIds);
        payload.prompts.push(prompt);
        const bucket = resolvePresetPromptOrderBucket(payload, { createIfMissing: true });
        bucket.order.push({ identifier: prompt.identifier, enabled: Boolean(prompt.enabled) });

        const saved = await persistPresetPayload(clean, payload);
        if (!saved.ok) return saved;
        return { ok: true, identifier: prompt.identifier, prompt };
    });
}

/**
 * Create a new empty Chat Completion preset with case-insensitive collision check.
 */
export async function createEmptyPresetDirect(presetName) {
    const clean = String(presetName ?? '').trim();
    if (!clean) return { ok: false, error: '预设名称不能为空' };
    if (/[\\/:*?"<>|]/.test(clean)) {
        return { ok: false, error: '预设名称不能包含 \\ / : * ? " < > |' };
    }
    return withPresetWriteLock(clean, async () => {
        const conflict = (await fetchPresetNames({ forceDisk: true })).find((name) => name.toLowerCase() === clean.toLowerCase());
        if (conflict) return { ok: false, error: `已存在同名预设「${conflict}」` };
        const saved = await persistPresetPayload(clean, createEmptyPresetData(), { background: true });
        if (!saved.ok) return saved;
        recordPresetNameInCache(clean);
        return { ok: true, presetName: clean };
    });
}

/**
 * Unified cross-type stitch: supports WB/Preset/Favorites -> WB/Preset.
 */
export async function stitchEntriesCrossTypeDirect({
    sourceKind = 'worldbook',
    sourceName = '',
    sourceUids = [],
    sourceFavoriteItems = null,
    targetKind = 'worldbook',
    targetName = '',
    skipIdentical = true,
    conflictMode = 'copy',
    insertBeforeUid = null,
} = {}) {
    const srcKind = sourceKind === 'preset' ? 'preset' : (sourceKind === 'favorites' ? 'favorites' : 'worldbook');
    const dstKind = targetKind === 'preset' ? 'preset' : 'worldbook';
    const srcName = String(sourceName ?? '').trim();
    const dstName = String(targetName ?? '').trim();
    const orderedUids = [...new Set((sourceUids || []).map((u) => String(u)))];

    if ((srcKind !== 'favorites' && !srcName) || !dstName) return { ok: false, error: '来源或目标为空' };
    if (orderedUids.length === 0) return { ok: false, error: '请先选择要缝合的条目' };
    const isSameTarget = srcKind === dstKind && srcName === dstName;
    const effectiveSkipIdentical = isSameTarget ? false : Boolean(skipIdentical);
    const effectiveConflictMode = isSameTarget ? 'copy' : (conflictMode === 'overwrite' ? 'overwrite' : 'copy');

    let hydratedFavoritePool = null;
    if (srcKind === 'favorites') {
        const rawPool = Array.isArray(sourceFavoriteItems)
            ? sourceFavoriteItems
            : (Array.isArray(getSettings()?.favoriteEntries) ? getSettings().favoriteEntries : []);
        if (rawPool.some((f) => typeof f?.content !== 'string')) {
            await ensureFavoriteStoreLoadedAndMigrated(getSettings());
            hydratedFavoritePool = hydrateFavoriteEntriesWithBodies(rawPool, getFavoriteBodyLookup());
        } else {
            hydratedFavoritePool = rawPool;
        }
    }

    // Helper: resolve selected favorite records in exact user order
    const resolveSelectedFavorites = () => {
        const pool = Array.isArray(hydratedFavoritePool)
            ? hydratedFavoritePool
            : (Array.isArray(sourceFavoriteItems)
                ? sourceFavoriteItems
                : (Array.isArray(getSettings()?.favoriteEntries) ? getSettings().favoriteEntries : []));
        const byId = new Map(pool.map((f) => [String(f.id ?? f.uid ?? ''), f]));
        return orderedUids.map((id) => byId.get(id)).filter(Boolean);
    };

    // 1. WB -> WB: delegate to existing battle-tested path
    if (srcKind === 'worldbook' && dstKind === 'worldbook') {
        const res = await stitchWorldbookEntriesDirect(srcName, orderedUids, dstName, {
            skipIdentical,
            conflictMode,
            insertBeforeUid,
        });
        if (res.ok && res.undoRecord) {
            res.undoRecord.targetKind = 'worldbook';
            res.undoRecord.sourceKind = 'worldbook';
        }
        return res;
    }

    // 2. Preset -> WB OR Favorites -> WB
    if ((srcKind === 'preset' || srcKind === 'favorites') && dstKind === 'worldbook') {
        let selectedMapped = [];
        if (srcKind === 'preset') {
            const srcPreset = await fetchPresetPayloadUncached(srcName);
            if (!srcPreset || typeof srcPreset !== 'object') {
                return { ok: false, error: `无法读取来源预设「${srcName}」` };
            }
            const extracted = extractPresetEntriesForStitch(srcPreset);
            const byId = new Map(extracted.map((e) => [e.uid, e]));
            selectedMapped = orderedUids
                .map((id) => byId.get(id))
                .filter(Boolean)
                .map((item) => mapPresetPromptToWorldbookEntry(item, { enabled: !item.disabled }));
        } else {
            const favs = resolveSelectedFavorites();
            selectedMapped = favs.map((fav) => {
                if (fav.sourceKind === 'preset') {
                    return mapPresetPromptToWorldbookEntry(fav, { enabled: !fav.disabled });
                }
                const base = mapPresetPromptToWorldbookEntry(fav, { enabled: !fav.disabled });
                base.constant = fav.constant !== undefined ? Boolean(fav.constant) : true;
                base.key = Array.isArray(fav.keys) ? [...fav.keys] : [];
                base.keysecondary = Array.isArray(fav.secondaryKeys) ? [...fav.secondaryKeys] : [];
                base.position = Number.isFinite(Number(fav.position)) ? Number(fav.position) : 0;
                return base;
            });
        }

        if (selectedMapped.length === 0) {
            return { ok: false, error: '未在来源中找到所选条目' };
        }

        return withWorldbookWriteLock(dstName, async () => {
            let dstData = await fetchWorldInfoUncached(dstName, { bypassInFlight: true });
            if (!dstData || typeof dstData !== 'object' || !dstData.entries || typeof dstData.entries !== 'object') {
                return { ok: false, error: `无法读取目标世界书「${dstName}」` };
            }

            const plan = planEntryStitchIntoTarget(selectedMapped, dstData.entries, {
                skipIdentical: Boolean(skipIdentical),
                conflictMode: conflictMode === 'overwrite' ? 'overwrite' : 'copy',
                insertBeforeUid,
            });
            if (plan.summary.changedCount === 0) {
                dstData = null;
                return { ok: true, summary: plan.summary, skipped: plan.skipped, undoRecord: null };
            }

            dstData.entries = plan.nextEntriesObj;
            try {
                const res = await fetch('/api/worldinfo/edit', {
                    method: 'POST',
                    headers: buildHeaders(),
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
            dstData = null;

            return {
                ok: true,
                summary: plan.summary,
                skipped: plan.skipped,
                undoRecord: {
                    sourceKind: srcKind,
                    targetKind: 'worldbook',
                    sourceWorldName: srcKind === 'favorites' ? '收藏库' : srcName,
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

    // 3. WB / Preset / Favorites -> Preset
    let selectedSourceItems = [];
    let plannerSourceKind = srcKind;
    if (srcKind === 'worldbook') {
        const srcData = await fetchWorldInfoUncached(srcName);
        if (!srcData || typeof srcData !== 'object' || !srcData.entries || typeof srcData.entries !== 'object') {
            return { ok: false, error: `无法读取来源世界书「${srcName}」` };
        }
        const byUid = new Map();
        for (const [k, v] of Object.entries(srcData.entries)) {
            if (!v || typeof v !== 'object') continue;
            byUid.set(String(v.uid ?? k), v);
        }
        selectedSourceItems = orderedUids.map((u) => byUid.get(u)).filter(Boolean);
    } else if (srcKind === 'favorites') {
        plannerSourceKind = 'auto';
        selectedSourceItems = resolveSelectedFavorites().map((fav) => {
            if (fav.sourceKind === 'preset') {
                return {
                    identifier: fav.sourceUid || fav.id,
                    name: fav.title,
                    content: fav.content,
                    enabled: !fav.disabled,
                    role: fav.role || 'system',
                    injection_position: fav.position === 1 ? 1 : 0,
                    injection_depth: fav.depth ?? 4,
                    injection_order: fav.order ?? 100,
                    sourceKind: 'preset',
                };
            }
            return {
                uid: fav.sourceUid || fav.id,
                comment: fav.title,
                content: fav.content,
                disable: Boolean(fav.disabled),
                position: fav.position ?? 0,
                depth: fav.depth ?? 4,
                order: fav.order ?? 100,
                role: fav.role ?? 0,
            };
        });
    } else {
        const srcPreset = await fetchPresetPayloadUncached(srcName);
        if (!srcPreset || typeof srcPreset !== 'object') {
            return { ok: false, error: `无法读取来源预设「${srcName}」` };
        }
        const extracted = extractPresetEntriesForStitch(srcPreset);
        const byId = new Map(extracted.map((e) => [e.uid, e]));
        const rawById = new Map(
            (Array.isArray(srcPreset.prompts) ? srcPreset.prompts : [])
                .filter((p) => p && p.identifier)
                .map((p) => [String(p.identifier), p]),
        );
        selectedSourceItems = orderedUids
            .map((id) => {
                const raw = rawById.get(id);
                const ext = byId.get(id);
                if (!raw && !ext) return null;
                return {
                    ...(raw ? deepClone(raw) : {}),
                    identifier: id,
                    name: ext?.title ?? raw?.name ?? id,
                    content: ext?.content ?? raw?.content ?? '',
                    enabled: ext ? !ext.disabled : (raw?.enabled !== false),
                    role: ext?.role ?? raw?.role ?? 'system',
                    sourceKind: 'preset',
                };
            })
            .filter(Boolean);
    }

    if (selectedSourceItems.length === 0) {
        return { ok: false, error: '未在来源中找到所选条目' };
    }

    return withPresetWriteLock(dstName, async () => {
        const dstPreset = await fetchPresetPayloadUncached(dstName);
        if (!dstPreset || typeof dstPreset !== 'object' || !Array.isArray(dstPreset.prompts)) {
            return { ok: false, error: `无法读取目标预设「${dstName}」` };
        }

        const plan = planPresetPromptStitchIntoTarget(selectedSourceItems, dstPreset, {
            skipIdentical: effectiveSkipIdentical,
            conflictMode: effectiveConflictMode,
            insertBeforeUid,
            sourceKind: plannerSourceKind,
        });

        if (plan.summary.changedCount === 0) {
            return { ok: true, summary: plan.summary, skipped: plan.skipped, undoRecord: null };
        }

        const saved = await persistPresetPayload(dstName, plan.nextPresetData);
        if (!saved.ok) return saved;

        return {
            ok: true,
            summary: plan.summary,
            skipped: plan.skipped,
            undoRecord: {
                sourceKind: srcKind,
                targetKind: 'preset',
                sourceName: srcName,
                targetName: dstName,
                targetWorldName: dstName,
                addedIdentifiers: plan.addedIdentifiers.map((x) => x.identifier),
                overwritten: plan.overwritten,
                previousPromptOrder: plan.previousPromptOrder,
                summary: plan.summary,
                timestamp: Date.now(),
            },
        };
    });
}

/**
 * Migrate entries to the counterpart's **original position** (new/old book or preset upgrade).
 *
 * `pairs` comes from the stitch alignment the UI already computed:
 *   `{ sourceUid, targetUid | null, anchorTargetUid | null, groupName? }`
 * - `targetUid` 命中 → 对侧同名条目**原位更新**（保留 uid / 顺序 / 分组归属）；
 * - 无 `targetUid` → 插到 `anchorTargetUid` 正下方（无锚点则追加）。
 * 整批只在内存里算完再**一次性写回**，撤回用整册快照，TauriTavern 上不会连续触发宿主保存。
 */
export async function migrateEntriesToCounterpartDirect({
    sourceKind = 'worldbook',
    sourceName = '',
    targetKind = 'worldbook',
    targetName = '',
    pairs = [],
} = {}) {
    const srcKind = sourceKind === 'preset' ? 'preset' : 'worldbook';
    const dstKind = targetKind === 'preset' ? 'preset' : 'worldbook';
    const srcName = String(sourceName ?? '').trim();
    const dstName = String(targetName ?? '').trim();
    const plan = (Array.isArray(pairs) ? pairs : []).filter((p) => p && String(p.sourceUid ?? '').trim());
    if (!srcName || !dstName) return { ok: false, error: '来源或目标为空' };
    if (plan.length === 0) return { ok: false, error: '请先选择要迁移的条目' };

    // ---- read source ----
    let sourceWorldEntries = [];
    let sourcePresetItems = [];
    if (srcKind === 'worldbook') {
        const srcData = await fetchWorldInfoUncached(srcName);
        if (!srcData || typeof srcData !== 'object' || !srcData.entries || typeof srcData.entries !== 'object') {
            return { ok: false, error: `无法读取来源世界书「${srcName}」` };
        }
        const byUid = new Map();
        for (const [k, v] of Object.entries(srcData.entries)) {
            if (v && typeof v === 'object') byUid.set(String(v.uid ?? k), v);
        }
        sourceWorldEntries = plan.map((p) => byUid.get(String(p.sourceUid))).filter(Boolean);
        if (sourceWorldEntries.length === 0) return { ok: false, error: '未在来源世界书中找到所选条目' };
        if (dstKind === 'preset') {
            sourcePresetItems = sourceWorldEntries.map((e) => {
                const mapped = mapWorldbookEntryToPresetPrompt(e, {});
                return {
                    ...mapped.prompt,
                    enabled: mapped.enabled,
                    identifier: String(e.uid ?? ''),
                    sourceKind: 'worldbook',
                };
            });
        }
    } else {
        const srcPreset = await fetchPresetPayloadUncached(srcName);
        if (!srcPreset || typeof srcPreset !== 'object') {
            return { ok: false, error: `无法读取来源预设「${srcName}」` };
        }
        const extracted = extractPresetEntriesForStitch(srcPreset);
        const rawById = new Map(
            (Array.isArray(srcPreset.prompts) ? srcPreset.prompts : [])
                .filter((p) => p && p.identifier)
                .map((p) => [String(p.identifier), p]),
        );
        const extById = new Map(extracted.map((e) => [String(e.uid), e]));
        sourcePresetItems = plan.map((p) => {
            const id = String(p.sourceUid);
            const raw = rawById.get(id);
            const ext = extById.get(id);
            if (!raw && !ext) return null;
            return {
                ...(raw ? deepClone(raw) : {}),
                identifier: id,
                name: ext?.title ?? raw?.name ?? id,
                content: ext?.content ?? raw?.content ?? '',
                enabled: ext ? !ext.disabled : (raw?.enabled !== false),
                role: ext?.role ?? raw?.role ?? 'system',
                injection_position: ext?.position === 1 || raw?.injection_position === 1 ? 1 : 0,
                injection_depth: ext?.depth ?? raw?.injection_depth ?? 4,
                injection_order: ext?.order ?? raw?.injection_order ?? 100,
                sourceKind: 'preset',
            };
        }).filter(Boolean);
        if (sourcePresetItems.length === 0) return { ok: false, error: '未在来源预设中找到所选条目' };
        if (dstKind === 'worldbook') {
            sourceWorldEntries = sourcePresetItems.map((item) => ({
                ...mapPresetPromptToWorldbookEntry(item, { enabled: item.enabled !== false }),
                uid: item.identifier,
            }));
        }
    }

    if (dstKind === 'worldbook') {
        return withWorldbookWriteLock(dstName, async () => {
        let dstData = await fetchWorldInfoUncached(dstName, { bypassInFlight: true });
            if (!dstData || typeof dstData !== 'object' || !dstData.entries || typeof dstData.entries !== 'object') {
                return { ok: false, error: `无法读取目标世界书「${dstName}」` };
            }
            const previousFullPayload = deepClone(dstData);
            const result = planEntryMigrationIntoTarget(sourceWorldEntries, dstData.entries, plan);
            if (result.summary.changedCount === 0) {
                dstData = null;
                return { ok: true, summary: result.summary, missing: result.missing, undoRecord: null };
            }
            dstData.entries = result.nextEntriesObj;
            try {
                const res = await fetch('/api/worldinfo/edit', {
                    method: 'POST',
                    headers: buildHeaders(),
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
            dstData = null;
            return {
                ok: true,
                summary: result.summary,
                missing: result.missing,
                undoRecord: {
                    op: 'migrate',
                    sourceKind: srcKind,
                    targetKind: 'worldbook',
                    sourceName: srcName,
                    targetName: dstName,
                    targetWorldName: dstName,
                    previousFullPayload,
                    summary: result.summary,
                    timestamp: Date.now(),
                },
            };
        });
    }

    return withPresetWriteLock(dstName, async () => {
        const dstPreset = await fetchPresetPayloadUncached(dstName);
        if (!dstPreset || typeof dstPreset !== 'object' || !Array.isArray(dstPreset.prompts)) {
            return { ok: false, error: `无法读取目标预设「${dstName}」` };
        }
        const previousFullPayload = deepClone(dstPreset);
        const result = planPresetPromptMigrationIntoTarget(sourcePresetItems, dstPreset, plan);
        if (result.summary.changedCount === 0) {
            return { ok: true, summary: result.summary, missing: result.missing, undoRecord: null };
        }
        const saved = await persistPresetPayload(dstName, result.nextPresetData);
        if (!saved.ok) return saved;
        return {
            ok: true,
            summary: result.summary,
            missing: result.missing,
            undoRecord: {
                op: 'migrate',
                sourceKind: srcKind,
                targetKind: 'preset',
                sourceName: srcName,
                targetName: dstName,
                targetWorldName: dstName,
                previousFullPayload,
                summary: result.summary,
                timestamp: Date.now(),
            },
        };
    });
}

/** 从 `groupConfig` 里取出一个分组的成员 uid（按条目当前顺序），以及分组显示名。 */
function resolveGroupMembers(groupConfig, groupId, orderedUids) {
    const gid = String(groupId ?? '');
    const group = (groupConfig?.groups || []).find((g) => String(g?.id ?? '') === gid);
    if (!group) return { name: '', uids: [] };
    const assignments = groupConfig?.assignments && typeof groupConfig.assignments === 'object'
        ? groupConfig.assignments : {};
    const inGroup = new Set(
        Object.entries(assignments)
            .filter(([, v]) => String(typeof v === 'object' ? (v?.groupId ?? v?.group ?? v?.id) : v) === gid)
            .map(([uid]) => String(uid)),
    );
    const members = (orderedUids || []).filter((uid) => inGroup.has(String(uid)));
    // 兼容「成员列表直接写在 group 上」的结构
    const direct = group.identifiers || group.prompts || group.entries || group.members || group.ids || group.promptIds;
    if (Array.isArray(direct) && members.length === 0) {
        for (const item of direct) {
            const uid = String(typeof item === 'object' ? (item?.identifier ?? item?.uid ?? item?.id ?? '') : item);
            if (uid) members.push(uid);
        }
    }
    return { name: String(group.name ?? group.title ?? group.label ?? ''), uids: [...new Set(members)] };
}

/**
 * 整组跨栏拖拽缝合：把源栏一个分组连同组内全部条目按原顺序整批复制到目标栏，
 * 源组不动；目标侧若支持分组则保留同名分组结构。全批只在内存算完写一次，接入整批撤回。
 */
export async function copyEntryGroupToTargetDirect({
    sourceKind = 'worldbook', sourceName = '', groupId = '',
    targetKind = 'worldbook', targetName = '',
} = {}) {
    const srcKind = sourceKind === 'preset' ? 'preset' : 'worldbook';
    const dstKind = targetKind === 'preset' ? 'preset' : 'worldbook';
    const src = String(sourceName ?? '').trim();
    const dst = String(targetName ?? '').trim();
    const gid = String(groupId ?? '').trim();
    if (!src || !dst || !gid || gid === '__ungrouped__') return { ok: false, error: '分组或目标栏无效' };
    if (srcKind === dstKind && src === dst) return { ok: false, error: '请在另一栏选择一个目标' };

    // source entries (ordered) + group config
    let orderedUids = [];
    let srcGroupCfg = null;
    if (srcKind === 'worldbook') {
        const data = await fetchWorldInfoUncached(src);
        if (!data?.entries || typeof data.entries !== 'object') return { ok: false, error: `无法读取世界书「${src}」` };
        orderedUids = Object.values(data.entries)
            .sort((a, b) => (Number(a?.displayIndex ?? 0) - Number(b?.displayIndex ?? 0)))
            .map((e) => String(e?.uid ?? ''));
        srcGroupCfg = getWorldbookEntryGroupConfig(src);
    } else {
        const data = await fetchPresetPayloadUncached(src);
        if (!data?.prompts || !Array.isArray(data.prompts)) return { ok: false, error: `无法读取预设「${src}」` };
        const extracted = extractPresetEntriesForStitch(data);
        orderedUids = extracted.map((e) => String(e.uid));
        const ctx = getHostContext();
        const extSettings = ctx?.extensionSettings || globalThis.extension_settings || null;
        srcGroupCfg = discoverPresetPromptGroups(src, data, extSettings);
    }
    const group = resolveGroupMembers(srcGroupCfg, gid, orderedUids);
    if (group.uids.length === 0) return { ok: false, error: '该分组下没有条目' };

    if (dstKind === 'worldbook') {
        return withWorldbookWriteLock(dst, async () => {
        const data = await fetchWorldInfoUncached(dst, { bypassInFlight: true });
            if (!data?.entries || typeof data.entries !== 'object') return { ok: false, error: `无法读取目标世界书「${dst}」` };
            const previousFullPayload = deepClone(data);
            const srcData = srcKind === 'worldbook'
            ? await fetchWorldInfoUncached(src, { bypassInFlight: true })
                : await fetchPresetPayloadUncached(src);
            if (!srcData) return { ok: false, error: '读取源分组失败' };
            let sourceRaw = [];
            if (srcKind === 'worldbook') {
                sourceRaw = group.uids.map((uid) => Object.values(srcData.entries || {}).find((e) => String(e?.uid ?? '') === uid)).filter(Boolean);
            } else {
                const extById = new Map(extractPresetEntriesForStitch(srcData).map((e) => [String(e.uid), e]));
                const rawById = new Map((srcData.prompts || []).map((p) => [String(p?.identifier ?? ''), p]));
                sourceRaw = group.uids.map((uid) => {
                    const p = rawById.get(uid);
                    const ext = extById.get(uid);
                    if (!p && !ext) return null;
                    const item = { ...(p || {}), ...(ext ? { name: ext.title, content: ext.content, role: ext.role, injection_position: ext.position, injection_depth: ext.depth, injection_order: ext.order } : {}) };
                    const enabled = ext ? !ext.disabled : (p?.enabled !== false);
                    return mapPresetPromptToWorldbookEntry(item, { enabled });
                }).filter(Boolean);
            }
            if (sourceRaw.length === 0) return { ok: false, error: '未找到分组内的条目' };
            const plan = planEntryStitchIntoTarget(sourceRaw, data.entries, {
                skipIdentical: false, conflictMode: 'copy',
            });
            if (plan.summary.changedCount === 0) return { ok: true, copiedCount: 0, undoRecord: null };
            data.entries = plan.nextEntriesObj;
            try {
                const res = await fetch('/api/worldinfo/edit', {
                    method: 'POST', headers: buildHeaders(), body: JSON.stringify({ name: dst, data }),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
            } catch (err) {
                return { ok: false, error: `整组复制失败：${err?.message || err}` };
            }
            await syncWorldInfoCacheIfPresent(dst, data);
            const ctx = getHostContext();
            const et = ctx?.eventTypes || ctx?.event_types || {};
            if (ctx?.eventSource?.emit && et.WORLDINFO_UPDATED) {
                try { await ctx.eventSource.emit(et.WORLDINFO_UPDATED, dst, data); } catch { /* ignore */ }
            }
            emitBridgeEvent('wbo:entries-updated', { worldName: dst });
            // 目标世界书有分组体系时，把新条目归入同名分组
            if (group.name) {
                try {
                    const dstCfg = getWorldbookEntryGroupConfig(dst);
                    const matched = (dstCfg?.groups || []).find((g) => String(g?.name ?? '') === group.name);
                    if (matched) assignWorldbookEntriesToGroup(dst, plan.addedUids.map((x) => x.entryKey), String(matched.id));
                } catch { /* non-fatal */ }
            }
            return {
                ok: true,
                copiedCount: plan.summary.addedUids ?? plan.addedUids.length,
                undoRecord: {
                    op: 'group-copy', targetKind: 'worldbook', targetName: dst, targetWorldName: dst,
                    previousFullPayload, addedKeys: plan.addedUids.map((x) => x.entryKey),
                    previousDisplayIndices: plan.previousDisplayIndices || {},
                    summary: plan.summary, timestamp: Date.now(),
                },
            };
        });
    }

    return withPresetWriteLock(dst, async () => {
        const data = await fetchPresetPayloadUncached(dst);
        if (!data || !Array.isArray(data.prompts)) return { ok: false, error: `无法读取目标预设「${dst}」` };
        const previousFullPayload = deepClone(data);
        const srcData = srcKind === 'preset'
            ? await fetchPresetPayloadUncached(src)
            : await fetchWorldInfoUncached(src);
        if (!srcData) return { ok: false, error: '读取源分组失败' };
        let sourceItems = [];
        if (srcKind === 'preset') {
            const extById = new Map(extractPresetEntriesForStitch(srcData).map((e) => [String(e.uid), e]));
            const rawById = new Map((srcData.prompts || []).map((p) => [String(p?.identifier ?? ''), p]));
            sourceItems = group.uids.map((uid) => {
                const p = rawById.get(uid);
                const ext = extById.get(uid);
                if (!p && !ext) return null;
                return {
                    ...(p || {}),
                    identifier: uid,
                    name: ext?.title ?? p?.name ?? uid,
                    content: ext?.content ?? p?.content ?? '',
                    enabled: ext ? !ext.disabled : (p?.enabled !== false),
                    role: ext?.role ?? p?.role ?? 'system',
                    injection_position: ext?.position ?? p?.injection_position ?? 0,
                    injection_depth: ext?.depth ?? p?.injection_depth ?? 4,
                    injection_order: ext?.order ?? p?.injection_order ?? 100,
                };
            }).filter(Boolean);
        } else {
            const entriesObj = srcData.entries || {};
            sourceItems = group.uids.map((uid) => (
                Object.values(entriesObj).find((x) => x && typeof x === 'object' && String(x.uid ?? '') === uid) || null
            )).filter(Boolean);
        }
        if (sourceItems.length === 0) return { ok: false, error: '未找到分组内的条目' };
        const plan = planPresetPromptStitchIntoTarget(sourceItems, data, {
            skipIdentical: false, conflictMode: 'copy', sourceKind: srcKind,
        });
        if (plan.summary.changedCount === 0) return { ok: true, copiedCount: 0, undoRecord: null };
        // 分组归属在写回前一次性并入内存快照，确保整批只写一次宿主文件
        if (group.name && plan.addedIdentifiers?.length) {
            let ppg = findPresetPromptGroupsNode(plan.nextPresetData) || ensurePresetGroupsNode(plan.nextPresetData);
            if (!Array.isArray(ppg.groups)) ppg.groups = [];
            if (!ppg.prompts || typeof ppg.prompts !== 'object' || Array.isArray(ppg.prompts)) ppg.prompts = {};
            let targetGroup = ppg.groups.find((g) => String(g?.name ?? g?.title ?? '') === group.name);
            if (!targetGroup) {
                let seq = ppg.groups.length + 1;
                let newGid = `pg_${seq}`;
                while (ppg.groups.some((g) => String(g?.id ?? '') === newGid)) { seq += 1; newGid = `pg_${seq}`; }
                targetGroup = { id: newGid, name: group.name, enabled: true, promptIds: [] };
                ppg.groups.push(targetGroup);
            }
            const holders = findAuthoritativePresetGroupHolders(plan.nextPresetData);
            const isThirdParty = holders.thirdParty.some((h) => h.ppg === ppg);
            const gid = String(targetGroup.id ?? '');
            for (const item of plan.addedIdentifiers) {
                writePresetGroupMemberAssignment(ppg, item.identifier, gid, { isThirdParty });
                try { assignPromptToPresetGroup(plan.nextPresetData, item.identifier, group.name); } catch { /* non-fatal */ }
            }
        }
        const saved = await persistPresetPayload(dst, plan.nextPresetData);
        if (!saved.ok) return saved;
        return {
            ok: true,
            copiedCount: plan.addedIdentifiers.length,
            undoRecord: {
                op: 'group-copy', targetKind: 'preset', targetName: dst, targetWorldName: dst,
                previousFullPayload, addedIdentifiers: plan.addedIdentifiers.map((x) => x.identifier),
                overwritten: plan.overwritten, previousPromptOrder: plan.previousPromptOrder || [],
                summary: plan.summary, timestamp: Date.now(),
            },
        };
    });
}

/**
 * 单本批量查找替换的**唯一写回点**：整批改动先在内存里算完，再只写一次宿主文件。
 * 逐条循环写 I/O 会在 TauriTavern / iOS WebView 上直接闪退，这里严格禁止。
 *
 * @param {{kind: 'worldbook'|'preset', name: string, patches: Array<{uid: string, content?: string, title?: string, keys?: string[]}>}} args
 */
export async function batchReplaceEntriesDirect({ kind = 'worldbook', name = '', patches = [] } = {}) {
    const clean = String(name ?? '').trim();
    const dstKind = kind === 'preset' ? 'preset' : 'worldbook';
    const changes = (Array.isArray(patches) ? patches : []).filter((p) => p && String(p.uid ?? '').trim());
    if (!clean) return { ok: false, error: '未指定目标世界书或预设' };
    if (changes.length === 0) return { ok: false, error: '没有要替换的条目' };

    if (dstKind === 'worldbook') {
        return withWorldbookWriteLock(clean, async () => {
            const data = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
            if (!data || typeof data !== 'object' || !data.entries || typeof data.entries !== 'object') {
                return { ok: false, error: `无法读取世界书「${clean}」` };
            }
            const ambiguous = duplicateWorldbookUidError(data, changes.map((patch) => String(patch.uid ?? '').trim()));
            if (ambiguous) return { ok: false, error: ambiguous };
            const previousFullPayload = deepClone(data);
            const entryByUid = new Map();
            for (const [k, e] of Object.entries(data.entries)) {
                if (!e || typeof e !== 'object') continue;
                entryByUid.set(String(e.uid ?? k), e);
                if (!Object.hasOwn(entryByUid, k) && !entryByUid.has(String(k))) {
                    entryByUid.set(String(k), e);
                }
            }
            let changed = 0;
            for (const patch of changes) {
                const uid = String(patch.uid ?? '');
                const entry = entryByUid.get(uid);
                if (!entry || typeof entry !== 'object') continue;
                let touched = false;
                if (patch.content !== undefined && String(entry.content ?? '') !== String(patch.content)) {
                    entry.content = String(patch.content);
                    touched = true;
                }
                if (patch.title !== undefined && String(entry.comment ?? '') !== String(patch.title)) {
                    entry.comment = String(patch.title);
                    touched = true;
                }
                if (patch.keys !== undefined) {
                    const nextKeys = [...patch.keys];
                    const prevKeys = Array.isArray(entry.key) ? entry.key : [];
                    if (prevKeys.length !== nextKeys.length || nextKeys.some((v, i) => v !== prevKeys[i])) {
                        entry.key = nextKeys;
                        touched = true;
                    }
                }
                if (touched) changed += 1;
            }
            if (changed === 0) return { ok: true, changedCount: 0, undoRecord: null };
            try {
                const res = await fetch('/api/worldinfo/edit', {
                    method: 'POST',
                    headers: buildHeaders(),
                    body: JSON.stringify({ name: clean, data }),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
            } catch (err) {
                return { ok: false, error: `批量替换世界书失败：${err?.message || err}` };
            }
            await syncWorldInfoCacheIfPresent(clean, data);
            const ctx = getHostContext();
            const et = ctx?.eventTypes || ctx?.event_types || {};
            if (ctx?.eventSource?.emit && et.WORLDINFO_UPDATED) {
                try { await ctx.eventSource.emit(et.WORLDINFO_UPDATED, clean, data); } catch { /* ignore */ }
            }
            return {
                ok: true,
                changedCount: changed,
                undoRecord: {
                    op: 'batch-replace',
                    targetKind: 'worldbook',
                    targetName: clean,
                    targetWorldName: clean,
                    previousFullPayload,
                    summary: { changedCount: changed },
                    timestamp: Date.now(),
                },
            };
        });
    }

    return withPresetWriteLock(clean, async () => {
        const payload = await fetchPresetPayloadUncached(clean);
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.prompts)) {
            return { ok: false, error: `无法读取预设「${clean}」` };
        }
        const ambiguous = duplicatePresetIdentifierError(payload, changes.map((patch) => String(patch.uid ?? '').trim()));
        if (ambiguous) return { ok: false, error: ambiguous };
        const previousFullPayload = deepClone(payload);
        const byId = new Map(payload.prompts.map((p) => [String(p?.identifier ?? ''), p]));
        let changed = 0;
        for (const patch of changes) {
            const prompt = byId.get(String(patch.uid));
            if (!prompt) continue;
            let touched = false;
            if (patch.content !== undefined) { prompt.content = String(patch.content); touched = true; }
            if (patch.title !== undefined) { prompt.name = String(patch.title); touched = true; }
            if (touched) changed += 1;
        }
        if (changed === 0) return { ok: true, changedCount: 0, undoRecord: null };
        const saved = await persistPresetPayload(clean, payload);
        if (!saved.ok) return saved;
        return {
            ok: true,
            changedCount: changed,
            undoRecord: {
                op: 'batch-replace',
                targetKind: 'preset',
                targetName: clean,
                targetWorldName: clean,
                previousFullPayload,
                summary: { changedCount: changed },
                timestamp: Date.now(),
            },
        };
    });
}

/**
 * 把当前栏的世界书 / 预设另存为新副本（不覆盖原文件）。
 * 世界书与预设都只做一次写回，避免 TauriTavern 连续 I/O 触发闪退。
 */
export async function saveBookAsCopyDirect(kind, sourceName, newName) {
    const srcKind = kind === 'preset' ? 'preset' : 'worldbook';
    const cleanSrc = String(sourceName ?? '').trim();
    const cleanNew = String(newName ?? '').trim();
    if (!cleanSrc || !cleanNew) return { ok: false, error: '来源名或副本名不能为空' };
    if (cleanSrc === cleanNew) return { ok: false, error: '副本名不能与原名相同' };
    if (/[\\/:*?"<>|]/.test(cleanNew)) return { ok: false, error: '名称不能包含 \\ / : * ? " < > |' };

    if (srcKind === 'worldbook') {
        const lowerNew = cleanNew.toLowerCase();
        const existingConflict = getWorldNames().find((n) => String(n ?? '').trim().toLowerCase() === lowerNew);
        if (existingConflict) return { ok: false, error: `已存在同名世界书「${existingConflict}」` };
        const data = await fetchWorldInfoUncached(cleanSrc);
        if (!data || typeof data !== 'object') return { ok: false, error: `无法读取世界书「${cleanSrc}」` };
        return withWorldbookWriteLock(cleanNew, async () => {
            const directoryNames = await fetchWorldbookDirectoryNames();
            if (!Array.isArray(directoryNames)) return { ok: false, error: '无法核对最新世界书目录，已阻止另存写入。' };
            const conflictInside = directoryNames.find((n) => String(n ?? '').trim().toLowerCase() === lowerNew);
            if (conflictInside) return { ok: false, error: `已存在同名世界书「${conflictInside}」` };
            try {
                const res = await fetch('/api/worldinfo/edit', {
                    method: 'POST',
                    headers: buildHeaders(),
                    body: JSON.stringify({ name: cleanNew, data: deepClone(data) }),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
            } catch (err) {
                return { ok: false, error: `另存世界书失败：${err?.message || err}` };
            }
            await flushWorldInfoListRefresh();
            return { ok: true, kind: 'worldbook', name: cleanNew };
        });
    }

    return withPresetWriteLock(cleanNew, async () => {
        const names = await fetchPresetNames({ forceDisk: true });
        if (names.some((name) => name.toLowerCase() === cleanNew.toLowerCase())) {
            return { ok: false, error: `已存在同名预设「${cleanNew}」` };
        }
        const payload = await fetchPresetPayloadUncached(cleanSrc);
        if (!payload || typeof payload !== 'object') return { ok: false, error: `无法读取预设「${cleanSrc}」` };
        const saved = await persistPresetPayload(cleanNew, payload, { background: true });
        if (!saved.ok) return saved;
        recordPresetNameInCache(cleanNew);
        return { ok: true, kind: 'preset', name: cleanNew };
    });
}

/** 校验导入的 JSON 是酒馆世界书 / 预设结构，并给出安全的名字建议与跨格式切换提示。 */
export function validateImportedBookJson(raw, expectedKind = 'worldbook') {
    let data = raw;
    if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch { return { ok: false, error: 'JSON 解析失败' }; }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { ok: false, error: 'JSON 根节点必须是对象' };
    }
    const isWorldbook = Boolean(data.entries && typeof data.entries === 'object');
    const isPreset = Array.isArray(data.prompts) || Array.isArray(data.prompt_order);
    const wbCount = isWorldbook
        ? (Array.isArray(data.entries) ? data.entries.length : Object.keys(data.entries).length)
        : 0;
    const presetCount = isPreset
        ? (Array.isArray(data.prompts)
            ? data.prompts.length
            : (Array.isArray(data.prompt_order?.[0]?.order) ? data.prompt_order[0].order.length : 0))
        : 0;

    if (expectedKind === 'worldbook') {
        if (isWorldbook) {
            const ambiguous = duplicateWorldbookUidError(data);
            if (ambiguous) return { ok: false, error: ambiguous };
            return { ok: true, kind: 'worldbook', data, count: wbCount };
        }
        if (isPreset) {
            return {
                ok: false,
                mismatch: true,
                detectedKind: 'preset',
                expectedKind: 'worldbook',
                data,
                count: presetCount,
                error: '这是一个酒馆预设 JSON，而非世界书 JSON',
            };
        }
        return { ok: false, error: '这个文件不是酒馆世界书（缺少 entries 对象）' };
    }

    if (expectedKind === 'preset') {
        if (isPreset) {
            const ambiguous = duplicatePresetIdentifierError(data);
            if (ambiguous) return { ok: false, error: ambiguous };
            return { ok: true, kind: 'preset', data, count: presetCount };
        }
        if (isWorldbook) {
            return {
                ok: false,
                mismatch: true,
                detectedKind: 'worldbook',
                expectedKind: 'preset',
                data,
                count: wbCount,
                error: '这是一个酒馆世界书 JSON，而非预设 JSON',
            };
        }
        return { ok: false, error: '这个文件不是酒馆预设（缺少 prompts / prompt_order）' };
    }

    if (!isWorldbook && !isPreset) return { ok: false, error: '无法识别的酒馆文件结构' };
    const resolvedKind = isPreset ? 'preset' : 'worldbook';
    const ambiguous = resolvedKind === 'preset'
        ? duplicatePresetIdentifierError(data)
        : duplicateWorldbookUidError(data);
    if (ambiguous) return { ok: false, error: ambiguous };
    return {
        ok: true,
        kind: resolvedKind,
        data,
        count: resolvedKind === 'preset' ? presetCount : wbCount,
    };
}

/**
 * 把导入的 JSON 写进酒馆（作为新书 / 新预设，绝不覆盖已有文件）。
 */
export async function saveImportedBookDirect(kind, name, payload, { background = true } = {}) {
    const clean = String(name ?? '').trim();
    const cleanKind = kind === 'preset' ? 'preset' : 'worldbook';
    if (!clean) return { ok: false, error: '请输入导入后的名称' };
    if (/[\\/:*?"<>|]/.test(clean)) return { ok: false, error: '名称不能包含 \\ / : * ? " < > |' };
    const checked = validateImportedBookJson(payload, cleanKind);
    if (!checked.ok) return checked;
    if (cleanKind === 'worldbook') {
        const lowerClean = clean.toLowerCase();
        const conflict = getWorldNames().find((n) => String(n ?? '').trim().toLowerCase() === lowerClean);
        if (conflict) return { ok: false, error: `已存在同名世界书「${conflict}」` };
        return withWorldbookWriteLock(clean, async () => {
            const directoryNames = await fetchWorldbookDirectoryNames();
            if (!Array.isArray(directoryNames)) return { ok: false, error: '无法核对最新世界书目录，已阻止导入写入。' };
            const conflictInside = directoryNames.find((n) => String(n ?? '').trim().toLowerCase() === lowerClean);
            if (conflictInside) return { ok: false, error: `已存在同名世界书「${conflictInside}」` };
            try {
                const res = await fetch('/api/worldinfo/edit', {
                    method: 'POST',
                    headers: buildHeaders(),
                    body: JSON.stringify({ name: clean, data: checked.data }),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
            } catch (err) {
                return { ok: false, error: `导入世界书失败：${err?.message || err}` };
            }
            await flushWorldInfoListRefresh();
            return { ok: true, kind: 'worldbook', name: clean };
        });
    }
    return withPresetWriteLock(clean, async () => {
        const names = await fetchPresetNames({ forceDisk: true });
        if (names.some((name) => name.toLowerCase() === clean.toLowerCase())) {
            return { ok: false, error: `已存在同名预设「${clean}」` };
        }
        const savePayload = Array.isArray(checked.data.prompts)
            ? checked.data
            : { ...deepClone(checked.data), prompts: [] };
        const saved = await persistPresetPayload(clean, savePayload, { background });
        if (!saved.ok) return saved;
        recordPresetNameInCache(clean);
        return { ok: true, kind: 'preset', name: clean };
    });
}

/**
 * Capture a full raw native snapshot of a worldbook or preset so the user can
 * click "恢复到最初" at any time during the session to restore it cleanly.
 */
export async function captureTargetNativeSnapshot(kind, targetName, { signal } = {}) {
    const clean = String(targetName ?? '').trim();
    if (!clean || signal?.aborted) return null;
    if (kind === 'preset') {
        const payload = await fetchPresetPayloadUncached(clean, { preferFile: true, signal });
        return isValidPresetPayload(payload) ? payload : null;
    }
    if (kind === 'worldbook') {
        const payload = await fetchWorldInfoUncached(clean, { signal, bypassInFlight: true });
        if (signal?.aborted) return null;
        return payload && typeof payload === 'object' && payload.entries && typeof payload.entries === 'object' ? payload : null;
    }
    return null;
}

/**
 * Restore a previously captured native worldbook or preset snapshot back to the host.
 */
export async function restoreTargetNativeSnapshotDirect(kind, targetName, snapshotPayload, options = {}) {
    const clean = String(targetName ?? '').trim();
    if (!clean || !snapshotPayload || typeof snapshotPayload !== 'object') {
        return { ok: false, error: '没有可恢复的初始快照' };
    }
    const cloned = deepClone(snapshotPayload);
    const verifyBase = Object.hasOwn(options, 'expectedBase');
    if (kind === 'preset') {
        return withPresetWriteLock(clean, async () => {
            // WHY: Checking and writing under the same lock prevents a queued save from overwriting a newer one.
            if (verifyBase) {
                const current = await readPresetPayloadFromDisk(clean);
                const verified = await verifyNativeDraftBase(kind, clean, options.expectedBase, current, buildHeaders);
                if (!verified.ok) return verified;
            }
            return persistPresetPayload(clean, cloned, { preferBackgroundWhenUnknown: verifyBase });
        });
    }
    return withWorldbookWriteLock(clean, async () => {
        if (verifyBase) {
            const current = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
            const verified = await verifyNativeDraftBase(kind, clean, options.expectedBase, current, buildHeaders);
            if (!verified.ok) return verified;
        }
        try {
            const res = await fetch('/api/worldinfo/edit', {
                method: 'POST',
                headers: buildHeaders(),
                body: JSON.stringify({ name: clean, data: cloned }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
        } catch (err) {
            return { ok: false, error: `恢复世界书失败：${err?.message || err}` };
        }
        await syncWorldInfoCacheIfPresent(clean, cloned);
        const ctx = getHostContext();
        const et = ctx?.eventTypes || ctx?.event_types || {};
        if (ctx?.eventSource?.emit && et.WORLDINFO_UPDATED) {
            try { await ctx.eventSource.emit(et.WORLDINFO_UPDATED, clean, cloned); } catch { /* ignore */ }
        }
        emitBridgeEvent('wbo:entries-updated', { worldName: clean });
        return { ok: true };
    });
}

/**
 * Delete one or more worldbook entries directly with full-snapshot undo support.
 * @param {string} worldName
 * @param {Array<string | number>} uids
 */
export async function deleteWorldbookEntriesDirect(worldName, uids) {
    const clean = String(worldName ?? '').trim();
    const uidSet = new Set((Array.isArray(uids) ? uids : []).map((u) => String(u ?? '').trim()).filter(Boolean));
    if (!clean) return { ok: false, error: '未指定目标世界书' };
    if (uidSet.size === 0) return { ok: false, error: '未选择要删除的条目' };

    return withWorldbookWriteLock(clean, async () => {
        const data = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
        if (!data || typeof data !== 'object' || !data.entries || typeof data.entries !== 'object') {
            return { ok: false, error: `无法读取世界书「${clean}」` };
        }
        const ambiguous = duplicateWorldbookUidError(data, [...uidSet]);
        if (ambiguous) return { ok: false, error: ambiguous };
        const previousFullPayload = deepClone(data);
        let deletedCount = 0;
        if (Array.isArray(data.entries)) {
            const kept = [];
            for (let i = 0; i < data.entries.length; i += 1) {
                const entry = data.entries[i];
                const entryUid = String(entry?.uid ?? i);
                if (uidSet.has(entryUid)) {
                    deletedCount += 1;
                } else {
                    kept.push(entry);
                }
            }
            data.entries = kept;
        } else {
            for (const key of Object.keys(data.entries)) {
                const entry = data.entries[key];
                const entryUid = String(entry?.uid ?? key);
                if (uidSet.has(entryUid)) {
                    delete data.entries[key];
                    deletedCount += 1;
                }
            }
        }
        if (deletedCount === 0) {
            return { ok: false, error: '未在世界书中找到要删除的条目' };
        }
        try {
            const res = await fetch('/api/worldinfo/edit', {
                method: 'POST',
                headers: buildHeaders(),
                body: JSON.stringify({ name: clean, data }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
        } catch (err) {
            return { ok: false, error: `删除世界书条目失败：${err?.message || err}` };
        }
        await syncWorldInfoCacheIfPresent(clean, data);
        const ctx = getHostContext();
        const et = ctx?.eventTypes || ctx?.event_types || {};
        if (ctx?.eventSource?.emit && et.WORLDINFO_UPDATED) {
            try { await ctx.eventSource.emit(et.WORLDINFO_UPDATED, clean, data); } catch { /* ignore */ }
        }
        return {
            ok: true,
            deletedCount,
            undoRecord: {
                op: 'delete',
                targetKind: 'worldbook',
                targetName: clean,
                targetWorldName: clean,
                previousFullPayload,
                summary: { deletedCount, changedCount: deletedCount },
                timestamp: Date.now(),
            },
        };
    });
}

/**
 * Delete one or more preset prompts directly with full-snapshot undo support.
 * @param {string} presetName
 * @param {Array<string>} identifiers
 */
export async function deletePresetEntriesDirect(presetName, identifiers) {
    const clean = String(presetName ?? '').trim();
    const idSet = new Set((Array.isArray(identifiers) ? identifiers : []).map((x) => String(x ?? '').trim()).filter(Boolean));
    if (!clean) return { ok: false, error: '未指定目标预设' };
    if (idSet.size === 0) return { ok: false, error: '未选择要删除的条目' };

    return withPresetWriteLock(clean, async () => {
        const presetData = await fetchPresetPayloadUncached(clean);
        if (!presetData || typeof presetData !== 'object') {
            return { ok: false, error: `无法读取预设「${clean}」` };
        }
        const ambiguous = duplicatePresetIdentifierError(presetData, [...idSet]);
        if (ambiguous) return { ok: false, error: ambiguous };
        const previousFullPayload = deepClone(presetData);
        const origPrompts = Array.isArray(presetData.prompts) ? presetData.prompts : [];
        let deletedCount = 0;
        presetData.prompts = origPrompts.filter((p) => {
            const id = String(p?.identifier ?? '').trim();
            if (id && idSet.has(id)) {
                deletedCount += 1;
                return false;
            }
            return true;
        });

        if (Array.isArray(presetData.prompt_order)) {
            for (const b of presetData.prompt_order) {
                if (!b || !Array.isArray(b.order)) continue;
                const beforeLen = b.order.length;
                b.order = b.order.filter((o) => !idSet.has(String(o?.identifier ?? '').trim()));
                if (deletedCount === 0 && b.order.length < beforeLen) {
                    deletedCount = beforeLen - b.order.length;
                }
            }
        }
        const ppg = findPresetPromptGroupsNode(presetData);
        if (ppg) removeIdsFromPresetGroupNode(ppg, idSet);

        if (deletedCount === 0) {
            return { ok: false, error: '未在预设中找到要删除的条目' };
        }

        const saved = await persistPresetPayload(clean, presetData);
        if (!saved.ok) return saved;
        return {
            ok: true,
            deletedCount,
            undoRecord: {
                op: 'delete',
                targetKind: 'preset',
                targetName: clean,
                targetWorldName: clean,
                previousFullPayload,
                summary: { deletedCount, changedCount: deletedCount },
                timestamp: Date.now(),
            },
        };
    });
}

/**
 * Unified atomic undo for both worldbook and preset stitch / delete operations.
 */
export async function undoStitchDirect(undoRecord) {
    if (!undoRecord) return { ok: false, error: '没有可撤回的缝合记录' };
    if (undoRecord.targetKind === 'preset') {
        const dstName = String(undoRecord.targetName ?? undoRecord.targetWorldName ?? '').trim();
        if (!dstName) return { ok: false, error: '没有可撤回的预设记录' };
        return withPresetWriteLock(dstName, async () => {
            if (undoRecord.previousFullPayload && typeof undoRecord.previousFullPayload === 'object') {
                return persistPresetPayload(dstName, deepClone(undoRecord.previousFullPayload));
            }
            const dstPreset = await fetchPresetPayloadUncached(dstName);
            if (!dstPreset || typeof dstPreset !== 'object') {
                return { ok: false, error: `无法读取目标预设「${dstName}」` };
            }
            if (!Array.isArray(dstPreset.prompts)) dstPreset.prompts = [];
            const addedSet = new Set((undoRecord.addedIdentifiers || []).map((x) => String(x)));
            dstPreset.prompts = dstPreset.prompts.filter((p) => !addedSet.has(String(p?.identifier ?? '')));
            const ppg = findPresetPromptGroupsNode(dstPreset);
            if (ppg && addedSet.size > 0) removeIdsFromPresetGroupNode(ppg, addedSet);

            for (const item of undoRecord.overwritten || []) {
                if (!item?.identifier || !item?.previousRaw) continue;
                const idx = dstPreset.prompts.findIndex((p) => String(p?.identifier ?? '') === String(item.identifier));
                if (idx >= 0) dstPreset.prompts[idx] = deepClone(item.previousRaw);
                else dstPreset.prompts.push(deepClone(item.previousRaw));
            }

            if (Array.isArray(undoRecord.previousPromptOrder)) {
                const bucket = resolvePresetPromptOrderBucket(dstPreset, { createIfMissing: true });
                bucket.order = deepClone(undoRecord.previousPromptOrder);
            }

            return persistPresetPayload(dstName, dstPreset);
        });
    }
    if (undoRecord.previousFullPayload && typeof undoRecord.previousFullPayload === 'object') {
        const dstName = String(undoRecord.targetName ?? undoRecord.targetWorldName ?? '').trim();
        if (!dstName) return { ok: false, error: '没有可撤回的世界书记录' };
        const res = await restoreTargetNativeSnapshotDirect('worldbook', dstName, undoRecord.previousFullPayload);
        if (res?.ok && undoRecord.op === 'group-copy' && Array.isArray(undoRecord.addedKeys) && undoRecord.addedKeys.length > 0) {
            try {
                const ctx = getHostContext();
                const ext = ctx?.extensionSettings || globalThis.extension_settings || null;
                const assignments = ext?.worldbook_entry_groups?.books?.[dstName]?.assignments;
                if (assignments && typeof assignments === 'object') {
                    for (const k of undoRecord.addedKeys) delete assignments[String(k)];
                    if (typeof ctx?.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
                }
            } catch { /* non-fatal */ }
        }
        return res;
    }
    return undoWorldbookStitchDirect(undoRecord);
}
