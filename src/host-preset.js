/**
 * SillyTavern / TauriTavern OpenAI (Chat Completion) Preset host adapter
 * + unified cross-type (Worldbook <-> Preset) stitch & undo operations.
 */

import {
    applyPresetPromptPatch,
    compareZhCn,
    createEmptyPresetData,
    createNewPresetPrompt,
    deepClone,
    discoverPresetPromptGroups,
    extractPresetEntriesForStitch,
    mapPresetPromptToWorldbookEntry,
    planEntryStitchIntoTarget,
    planPresetPromptStitchIntoTarget,
    resolvePresetPromptOrderBucket,
} from './core.js';
import { isEntryGroupingEnabledSetting } from './entry-groups/loader.js';
import {
    fetchWorldInfoUncached,
    getHostContext,
    getSettings,
    stitchWorldbookEntriesDirect,
    syncWorldInfoCacheIfPresent,
    undoWorldbookStitchDirect,
    withWorldbookWriteLock,
} from './host.js';

let _presetManagerModule = null;
let _presetManagerModuleTried = false;
let _cachedPresetNames = null;
const _presetWriteLocks = new Map();

function buildHeaders() {
    const ctx = getHostContext();
    if (typeof ctx?.getRequestHeaders === 'function') {
        return ctx.getRequestHeaders();
    }
    return { 'Content-Type': 'application/json' };
}

export function withPresetWriteLock(presetName, task) {
    const key = String(presetName ?? '').trim();
    const prev = _presetWriteLocks.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(() => task());
    const tracked = run.finally(() => {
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
                _cachedPresetNames = [...new Set(names)].sort(compareZhCn);
                return [..._cachedPresetNames];
            }
        } catch { /* ignore */ }
    }
    if (Array.isArray(_cachedPresetNames)) {
        return [..._cachedPresetNames];
    }
    return [];
}

/**
 * Async list of OpenAI preset names (prefers PresetManager, falls back to `/api/settings/get`).
 */
export async function fetchPresetNames() {
    const pm = await ensurePresetManager();
    const fromPm = extractNamesFromPresetManager(pm);
    if (fromPm) {
        _cachedPresetNames = [...new Set(fromPm)].sort(compareZhCn);
        return [..._cachedPresetNames];
    }
    try {
        const res = await fetch('/api/settings/get', {
            method: 'POST',
            headers: buildHeaders(),
            body: JSON.stringify({}),
        });
        if (res.ok) {
            const data = await res.json();
            const raw = data?.openai_setting_names;
            let names = [];
            if (Array.isArray(raw)) {
                names = raw.map((x) => String(x ?? '').trim()).filter(Boolean);
            } else if (raw && typeof raw === 'object') {
                names = Object.keys(raw).map((x) => String(x ?? '').trim()).filter(Boolean);
            }
            _cachedPresetNames = [...new Set(names)].sort(compareZhCn);
            return [..._cachedPresetNames];
        }
    } catch { /* ignore */ }
    return Array.isArray(_cachedPresetNames) ? [..._cachedPresetNames] : [];
}

async function fetchPresetPayloadUncached(presetName) {
    const clean = String(presetName ?? '').trim();
    if (!clean) return null;

    const pm = await ensurePresetManager();
    if (pm) {
        try {
            if (typeof pm.getCompletionPresetByName === 'function') {
                const raw = pm.getCompletionPresetByName(clean);
                if (raw && typeof raw === 'object') return deepClone(raw);
            }
            if (typeof pm.getPresetSettings === 'function') {
                const raw = pm.getPresetSettings(clean);
                if (raw && typeof raw === 'object') return deepClone(raw);
            }
        } catch { /* fall through to HTTP */ }
    }

    try {
        const res = await fetch('/api/presets/get', {
            method: 'POST',
            headers: buildHeaders(),
            body: JSON.stringify({ apiId: 'openai', name: clean }),
        });
        if (!res.ok) return null;
        const data = await res.json();
        if (data && typeof data === 'object') {
            return data.preset && typeof data.preset === 'object' ? data.preset : data;
        }
    } catch { /* ignore */ }
    return null;
}

async function persistPresetPayload(presetName, presetData) {
    const clean = String(presetName ?? '').trim();
    const pm = await ensurePresetManager();
    if (pm && typeof pm.savePreset === 'function') {
        try {
            await pm.savePreset(clean, presetData);
            const ctx = getHostContext();
            if (typeof ctx?.saveSettingsDebounced === 'function') {
                ctx.saveSettingsDebounced();
            }
            return { ok: true };
        } catch (err) {
            return { ok: false, error: `保存预设失败：${err?.message || err}` };
        }
    }

    try {
        const res = await fetch('/api/presets/save', {
            method: 'POST',
            headers: buildHeaders(),
            body: JSON.stringify({ apiId: 'openai', name: clean, preset: presetData }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (Array.isArray(_cachedPresetNames) && !_cachedPresetNames.includes(clean)) {
            _cachedPresetNames = [..._cachedPresetNames, clean].sort(compareZhCn);
        }
        return { ok: true };
    } catch (err) {
        return { ok: false, error: `保存预设失败：${err?.message || err}` };
    }
}

/**
 * Fetch normalized stitch entries + optional structural prompt groups from a Chat Completion preset.
 */
export async function fetchPresetEntriesForStitch(presetName) {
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

/**
 * Read the plugin's own Worldbook Entry Groups config for `worldName` if the feature is enabled.
 * Returns `{ groups: [{ id, name }], assignments: { [uid]: groupId } }` or `null`.
 */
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
 * Assign newly stitched worldbook entry UIDs into a specific entry group when dropped into that group.
 */
export function assignWorldbookEntriesToGroup(worldName, uids = [], groupId = '') {
    const clean = String(worldName ?? '').trim();
    const cleanGid = String(groupId ?? '').trim();
    if (!clean || !cleanGid || cleanGid === '__ungrouped__' || !Array.isArray(uids) || uids.length === 0) {
        return false;
    }
    if (!isEntryGroupingEnabledSetting(getSettings())) return false;
    const ctx = getHostContext();
    const ext = ctx?.extensionSettings || globalThis.extension_settings || null;
    const bookCfg = ext?.worldbook_entry_groups?.books?.[clean];
    if (!bookCfg || !Array.isArray(bookCfg.groups)) return false;
    if (!bookCfg.groups.some((g) => String(g?.id ?? '') === cleanGid)) return false;
    if (!bookCfg.assignments || typeof bookCfg.assignments !== 'object') bookCfg.assignments = {};
    for (const uid of uids) {
        bookCfg.assignments[String(uid)] = cleanGid;
    }
    if (typeof ctx?.saveSettingsDebounced === 'function') {
        ctx.saveSettingsDebounced();
    }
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
        if (ppg.prompts && typeof ppg.prompts === 'object') {
            for (const [pid, assignedGid] of Object.entries(ppg.prompts)) {
                if (String(assignedGid ?? '').trim() === gid) memberIds.add(String(pid));
            }
        }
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
        if (!payload || typeof payload !== 'object') {
            return { ok: false, error: `无法读取预设「${clean}」` };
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
            const ppg = findPresetPromptGroupsNode(payload);
            if (ppg && typeof ppg === 'object') {
                if (!ppg.prompts || typeof ppg.prompts !== 'object') ppg.prompts = {};
                const cleanGid = String(targetGroupId).trim();
                if (!cleanGid || cleanGid === '__ungrouped__') {
                    delete ppg.prompts[srcId];
                } else {
                    ppg.prompts[srcId] = cleanGid;
                }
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
        if (!payload || typeof payload !== 'object') {
            return { ok: false, error: `无法读取预设「${clean}」` };
        }
        if (!Array.isArray(payload.prompts)) payload.prompts = [];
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
    const existing = await fetchPresetNames();
    const conflict = existing.find((n) => String(n ?? '').trim().toLowerCase() === clean.toLowerCase());
    if (conflict) {
        return { ok: false, error: `已存在同名预设「${conflict}」` };
    }

    return withPresetWriteLock(clean, async () => {
        const emptyPreset = createEmptyPresetData();
        const saved = await persistPresetPayload(clean, emptyPreset);
        if (!saved.ok) return saved;
        if (Array.isArray(_cachedPresetNames) && !_cachedPresetNames.includes(clean)) {
            _cachedPresetNames = [..._cachedPresetNames, clean].sort(compareZhCn);
        }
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

    // Helper: resolve selected favorite records in exact user order
    const resolveSelectedFavorites = () => {
        const pool = Array.isArray(sourceFavoriteItems)
            ? sourceFavoriteItems
            : (Array.isArray(getSettings()?.favoriteEntries) ? getSettings().favoriteEntries : []);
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
            let dstData = await fetchWorldInfoUncached(dstName);
            if (!dstData || typeof dstData !== 'object') {
                return { ok: false, error: `无法读取目标世界书「${dstName}」` };
            }
            if (!dstData.entries || typeof dstData.entries !== 'object') {
                dstData.entries = {};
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
                role: 0,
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
        if (!dstPreset || typeof dstPreset !== 'object') {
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
 * Capture a full raw native snapshot of a worldbook or preset so the user can
 * click "恢复到最初" at any time during the session to restore it cleanly.
 */
export async function captureTargetNativeSnapshot(kind, targetName) {
    const clean = String(targetName ?? '').trim();
    if (!clean) return null;
    if (kind === 'preset') {
        const payload = await fetchPresetPayloadUncached(clean);
        return payload && typeof payload === 'object' ? deepClone(payload) : null;
    }
    if (kind === 'worldbook') {
        const payload = await fetchWorldInfoUncached(clean);
        return payload && typeof payload === 'object' ? deepClone(payload) : null;
    }
    return null;
}

/**
 * Restore a previously captured native worldbook or preset snapshot back to the host.
 */
export async function restoreTargetNativeSnapshotDirect(kind, targetName, snapshotPayload) {
    const clean = String(targetName ?? '').trim();
    if (!clean || !snapshotPayload || typeof snapshotPayload !== 'object') {
        return { ok: false, error: '没有可恢复的初始快照' };
    }
    const cloned = deepClone(snapshotPayload);
    if (kind === 'preset') {
        return withPresetWriteLock(clean, async () => persistPresetPayload(clean, cloned));
    }
    return withWorldbookWriteLock(clean, async () => {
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
        const data = await fetchWorldInfoUncached(clean);
        if (!data || typeof data !== 'object' || !data.entries || typeof data.entries !== 'object') {
            return { ok: false, error: `无法读取世界书「${clean}」` };
        }
        const previousFullPayload = deepClone(data);
        let deletedCount = 0;
        for (const key of Object.keys(data.entries)) {
            const entry = data.entries[key];
            const entryUid = String(entry?.uid ?? key);
            if (uidSet.has(entryUid) || uidSet.has(String(key))) {
                delete data.entries[key];
                deletedCount += 1;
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

        const bucket = resolvePresetPromptOrderBucket(presetData, { createIfMissing: false });
        if (bucket && Array.isArray(bucket.order)) {
            const beforeLen = bucket.order.length;
            bucket.order = bucket.order.filter((o) => !idSet.has(String(o?.identifier ?? '').trim()));
            if (deletedCount === 0 && bucket.order.length < beforeLen) {
                deletedCount = beforeLen - bucket.order.length;
            }
        }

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
        return restoreTargetNativeSnapshotDirect('worldbook', dstName, undoRecord.previousFullPayload);
    }
    return undoWorldbookStitchDirect(undoRecord);
}
