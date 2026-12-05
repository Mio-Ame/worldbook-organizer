/**
 * In-Memory Draft State & Session Persistence Engine for Stitch / Compare Workbench (`src/stitch-draft.js`).
 *
 * All mutations inside the Stitch workbench and inline Compare/Diff view operate purely on
 * deep-cloned memory drafts (`draftPayload`), issuing ZERO host write requests (`/api/worldinfo/edit`
 * or `/api/presets/save`) until the user explicitly clicks 「保存」 or 「保存并关闭」.
 *
 * Also persists the current SillyTavern session's selected pane targets, filter states, queries,
 * and scroll positions across modal close / reopen.
 */

import {
    createNewRawWorldEntry,
    deepClone,
    mergeEntryPatchOntoRaw,
} from './core.js';
import {
    allocateUniquePresetIdentifier,
    applyPresetPromptPatch,
    assignPromptToPresetGroup,
    createNewPresetPrompt,
    discoverPresetPromptGroups,
    extractPresetEntriesForStitch,
    mapPresetPromptToWorldbookEntry,
    mapWorldbookEntryToPresetPrompt,
    normalizeEntryTitleKey,
    planEntryMigrationIntoTarget,
    planEntryStitchIntoTarget,
    planPresetPromptMigrationIntoTarget,
    planPresetPromptStitchIntoTarget,
    resolvePresetPromptOrderBucket,
} from './core/stitch.js';
import { allocateUniqueCommentTitle } from './core/stitch.js';
import { extractWorldbookEntriesForStitchFromPayload } from './host.js';
import { planStitchEntryReorder, reorderPresetDraftEntries, reorderWorldbookDraft } from './stitch-reorder.js';
import { getWorldbookEntryGroupConfig } from './host-preset.js';

function createInitialSessionStore() {
    return {
        hasUserSelection: false,
        leftKind: 'worldbook',
        rightKind: 'worldbook',
        leftBrowseKind: 'worldbook',
        rightBrowseKind: 'worldbook',
        leftTarget: '',
        rightTarget: '',
        leftStatusFilter: 'all',
        rightStatusFilter: 'all',
        leftOnlyEnabled: false,
        rightOnlyEnabled: false,
        leftQuery: '',
        rightQuery: '',
        leftCollapsedGroups: new Set(),
        rightCollapsedGroups: new Set(),
        leftScrollMem: new Map(),
        rightScrollMem: new Map(),
        drafts: new Map(), // `${kind}::${name}` -> { kind, name, basePayload, draftPayload, dirty, pendingWbGroupAssigns }
        undoStack: [],     // { targetKey, label, prevPayload, prevDirty, prevPendingAssigns }
    };
}

let _sessionStore = createInitialSessionStore();

export function getStitchSessionStore() {
    return _sessionStore;
}

export function releaseCleanStitchSnapshots(session) {
    const undoTargets = new Set(session.undoStack.map(({ targetKey }) => targetKey));
    for (const [key, draft] of session.drafts) {
        if (!draft.dirty && !undoTargets.has(key)) session.drafts.delete(key);
    }
}

export function resetStitchSessionStore() {
    _sessionStore = createInitialSessionStore();
    return _sessionStore;
}

export function stitchDraftKey(kind, name) {
    const cleanKind = kind === 'preset' ? 'preset' : 'worldbook';
    return `${cleanKind}::${String(name ?? '').trim()}`;
}

export function overlayPendingWbGroupAssigns(baseConfig, pendingAssigns = []) {
    if (!baseConfig || !Array.isArray(pendingAssigns) || pendingAssigns.length === 0) {
        return baseConfig;
    }
    const next = deepClone(baseConfig);
    if (!next.assignments || typeof next.assignments !== 'object') next.assignments = {};
    for (const item of pendingAssigns) {
        if (Array.isArray(item?.orderedGroupIds)) {
            const rank = new Map(item.orderedGroupIds.map((id, index) => [id, index]));
            next.groups.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
            continue;
        }
        if (!item?.groupId || !Array.isArray(item.uids)) continue;
        for (const uid of item.uids) {
            const k = String(uid ?? '').trim();
            if (!k) continue;
            if (item.groupId === '__ungrouped__') delete next.assignments[k];
            else next.assignments[k] = String(item.groupId);
        }
    }
    return next;
}

export function extractEntriesFromDraftPayload(kind, name, payload, pendingWbAssigns = []) {
    if (kind === 'preset') {
        const ext = globalThis.SillyTavern?.getContext?.()?.extensionSettings || null;
        return {
            entries: extractPresetEntriesForStitch(payload),
            groupConfig: discoverPresetPromptGroups(name, payload, ext),
        };
    }
    const baseCfg = getWorldbookEntryGroupConfig(name);
    return {
        entries: extractWorldbookEntriesForStitchFromPayload(payload),
        groupConfig: overlayPendingWbGroupAssigns(baseCfg, pendingWbAssigns),
    };
}

function findPresetPromptGroupsNode(payload) {
    if (!payload?.extensions || typeof payload.extensions !== 'object') return null;
    const layout = payload.extensions.worldbook_organizer?.presetPromptGroups;
    if (layout?.stitchLayout === true) return layout;
    for (const val of Object.values(payload.extensions)) {
        if (val && typeof val === 'object' && val.presetPromptGroups && typeof val.presetPromptGroups === 'object') {
            return val.presetPromptGroups;
        }
    }
    return null;
}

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

function findWorldEntryRef(entriesContainer, uidStr) {
    if (!entriesContainer || typeof entriesContainer !== 'object') return null;
    if (Array.isArray(entriesContainer)) {
        const idx = entriesContainer.findIndex((e, i) => e && String(e.uid ?? i) === uidStr);
        return idx >= 0 ? { key: idx, entry: entriesContainer[idx], isArray: true } : null;
    }
    const keyedEntry = entriesContainer[uidStr];
    if (Object.hasOwn(entriesContainer, uidStr) && keyedEntry && String(keyedEntry.uid ?? uidStr) === uidStr) {
        return { key: uidStr, entry: keyedEntry, isArray: false };
    }
    for (const [k, v] of Object.entries(entriesContainer)) {
        if (v && typeof v === 'object' && String(v.uid ?? k) === uidStr) {
            return { key: k, entry: v, isArray: false };
        }
    }
    return null;
}

function buildWorldEntriesKeyMap(payload) {
    const map = {};
    const container = payload?.entries;
    if (!container || typeof container !== 'object') return map;
    if (Array.isArray(container)) {
        container.forEach((v, idx) => {
            if (v && typeof v === 'object') {
                map[String(v.uid ?? idx)] = v;
            }
        });
        return map;
    }
    for (const [k, v] of Object.entries(container)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (v && typeof v === 'object') map[k] = v;
    }
    return map;
}

function applyWorldRawEntriesBack(payload, nextEntriesMap) {
    if (Array.isArray(payload.entries)) {
        payload.entries = Object.values(nextEntriesMap);
    } else {
        payload.entries = nextEntriesMap;
    }
}

export function applyDraftToggleEntry(kind, payload, uid, nextEnabled) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '草稿数据无效' };
    const cleanUid = String(uid ?? '').trim();
    if (!cleanUid) return { ok: false, error: '条目标识无效' };
    if (kind === 'preset') {
        const res = applyPresetPromptPatch(payload, cleanUid, { enabled: Boolean(nextEnabled) });
        if (!res.ok) return res;
        const prompt = payload.prompts.find((entry) => String(entry?.identifier ?? '') === cleanUid);
        const buckets = (Array.isArray(payload.prompt_order) ? payload.prompt_order : [])
            .map((bucket) => bucket && { ...bucket });
        const order = resolvePresetPromptOrderBucket({ prompt_order: buckets })?.order;
        const orderEntry = order?.find((entry) => String(entry?.identifier ?? '') === cleanUid);
        const effectiveEnabled = orderEntry ? Boolean(orderEntry.enabled ?? (prompt.enabled !== false)) : Boolean(prompt.enabled);
        const toggleBefore = JSON.stringify([Boolean(prompt.enabled ?? effectiveEnabled), effectiveEnabled]);
        const toggleAfter = JSON.stringify([Boolean(nextEnabled), Boolean(nextEnabled)]);
        return { ...res, nextPayload: res.nextPresetData, toggleBefore, toggleAfter };
    }
    const next = deepClone(payload);
    if (!next.entries || typeof next.entries !== 'object') next.entries = {};
    const ref = findWorldEntryRef(next.entries, cleanUid);
    if (!ref) return { ok: false, error: '未找到目标条目' };
    const toggleState = () => JSON.stringify([
        Boolean(ref.entry.disable ?? (ref.entry.enabled === undefined ? false : !ref.entry.enabled)),
        ref.entry.enabled ?? null,
    ]);
    const toggleBefore = toggleState();
    ref.entry.disable = !nextEnabled;
    if (ref.entry.enabled !== undefined) ref.entry.enabled = Boolean(nextEnabled);
    return { ok: true, nextPayload: next, toggleBefore, toggleAfter: toggleState() };
}

export function buildInlineDraftPatch(kind, fields) {
    const patch = {};
    const preset = kind === 'preset';
    // WHY: The fullscreen editor may record only the body; untouched fields must survive.
    if (fields.title !== undefined) patch[preset ? 'name' : 'comment'] = String(fields.title).trim() || '(无标题)';
    if (fields.content !== undefined) patch.content = String(fields.content);
    if (Number.isFinite(fields.depth)) patch[preset ? 'injection_depth' : 'depth'] = fields.depth;
    if (Number.isFinite(fields.order)) patch[preset ? 'injection_order' : 'order'] = fields.order;
    if (preset) {
        if (fields.role !== undefined) patch.role = fields.role;
        if (fields.position !== undefined) patch.injection_position = Number(fields.position) === 1 ? 1 : 0;
    } else {
        if (fields.constant !== undefined) {
            patch.constant = Boolean(fields.constant);
            patch.selective = !patch.constant;
        }
        if (fields.keys !== undefined) patch.key = String(fields.keys).split(/[,，\n]/).map((key) => key.trim()).filter(Boolean);
    }
    return patch;
}

export function applyDraftPatchEntry(kind, payload, uid, patch = {}) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '草稿数据无效' };
    const cleanUid = String(uid ?? '').trim();
    if (!cleanUid) return { ok: false, error: '条目标识无效' };
    if (kind === 'preset') {
        const res = applyPresetPromptPatch(payload, cleanUid, patch);
        if (!res.ok) return res;
        return { ok: true, nextPayload: res.nextPresetData };
    }
    const next = deepClone(payload);
    if (!next.entries || typeof next.entries !== 'object') next.entries = {};
    const ref = findWorldEntryRef(next.entries, cleanUid);
    if (!ref) return { ok: false, error: '未找到目标条目' };
    const merged = mergeEntryPatchOntoRaw(ref.entry, patch);
    if (ref.isArray) next.entries[ref.key] = merged;
    else next.entries[ref.key] = merged;
    return { ok: true, nextPayload: next };
}

export function applyDraftCreateEntry(kind, payload, initialFields = {}) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '草稿数据无效' };
    const next = deepClone(payload);
    if (kind === 'preset') {
        if (!Array.isArray(next.prompts)) next.prompts = [];
        const existingIds = new Set(next.prompts.map((p) => String(p?.identifier ?? '')).filter(Boolean));
        const name = String(initialFields.name ?? initialFields.title ?? '新建条目').trim() || '新建条目';
        const identifier = allocateUniquePresetIdentifier(name, existingIds);
        const created = createNewPresetPrompt({
            identifier,
            name,
            content: String(initialFields.content ?? ''),
            role: initialFields.role || 'system',
            enabled: initialFields.enabled !== false,
            position: initialFields.position ?? initialFields.injection_position ?? 0,
            depth: initialFields.depth ?? initialFields.injection_depth ?? 4,
            order: initialFields.order ?? initialFields.injection_order ?? 100,
        });
        next.prompts.push(created);
        const bucket = resolvePresetPromptOrderBucket(next, { createIfMissing: true });
        bucket.order.push({ identifier, enabled: created.enabled !== false });
        return { ok: true, uid: identifier, nextPayload: next };
    }
    if (!next.entries || typeof next.entries !== 'object') next.entries = {};
    const title = String(initialFields.title ?? initialFields.comment ?? '新建条目').trim() || '新建条目';
    // WHY: The native factory allocates the UID and reads comment/key from its patch.
    const raw = createNewRawWorldEntry(next.entries, {
        comment: title,
        key: initialFields.keys ?? initialFields.key ?? [],
        content: String(initialFields.content ?? ''),
        constant: initialFields.constant !== undefined ? Boolean(initialFields.constant) : true,
        disable: initialFields.disable !== undefined ? Boolean(initialFields.disable) : false,
    });
    if (Number.isFinite(Number(initialFields.position))) raw.position = Number(initialFields.position);
    if (Number.isFinite(Number(initialFields.depth))) raw.depth = Number(initialFields.depth);
    if (Number.isFinite(Number(initialFields.order))) raw.order = Number(initialFields.order);
    if (Array.isArray(next.entries)) next.entries.push(raw);
    else next.entries[raw.uid] = raw;
    return { ok: true, uid: String(raw.uid), nextPayload: next };
}

export function applyDraftDeleteEntries(kind, payload, uids = []) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '草稿数据无效' };
    const idSet = new Set((Array.isArray(uids) ? uids : []).map((u) => String(u ?? '').trim()).filter(Boolean));
    if (idSet.size === 0) return { ok: false, error: '未选择要删除的条目' };
    const next = deepClone(payload);

    if (kind === 'preset') {
        const orig = Array.isArray(next.prompts) ? next.prompts : [];
        let deletedCount = 0;
        next.prompts = orig.filter((p) => {
            const id = String(p?.identifier ?? '').trim();
            if (id && idSet.has(id)) {
                deletedCount += 1;
                return false;
            }
            return true;
        });
        if (Array.isArray(next.prompt_order)) {
            for (const b of next.prompt_order) {
                if (!b || !Array.isArray(b.order)) continue;
                const beforeLen = b.order.length;
                b.order = b.order.filter((o) => !idSet.has(String(o?.identifier ?? '').trim()));
                if (deletedCount === 0 && b.order.length < beforeLen) deletedCount = beforeLen - b.order.length;
            }
        }
        const ppg = findPresetPromptGroupsNode(next);
        if (ppg) removeIdsFromPresetGroupNode(ppg, idSet);
        if (deletedCount === 0) return { ok: false, error: '未在预设中找到要删除的条目' };
        return { ok: true, deletedCount, nextPayload: next };
    }

    if (!next.entries || typeof next.entries !== 'object') return { ok: false, error: '世界书数据无效' };
    let deletedCount = 0;
    if (Array.isArray(next.entries)) {
        const kept = [];
        for (let i = 0; i < next.entries.length; i += 1) {
            const e = next.entries[i];
            const entryUid = String(e?.uid ?? i);
            if (idSet.has(entryUid)) deletedCount += 1;
            else kept.push(e);
        }
        next.entries = kept;
    } else {
        for (const key of Object.keys(next.entries)) {
            const e = next.entries[key];
            const entryUid = String(e?.uid ?? key);
            if (idSet.has(entryUid)) {
                delete next.entries[key];
                deletedCount += 1;
            }
        }
    }
    if (deletedCount === 0) return { ok: false, error: '未在世界书中找到要删除的条目' };
    return { ok: true, deletedCount, nextPayload: next };
}

export function applyDraftBatchReplace(kind, payload, patches = []) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '草稿数据无效' };
    const list = Array.isArray(patches) ? patches : [];
    const next = deepClone(payload);
    const preset = kind === 'preset';
    const entries = preset ? next.prompts : next.entries;
    const byUid = new Map(Object.entries(entries || {}).flatMap(([key, entry]) => (
        entry && typeof entry === 'object' ? [[String(preset ? entry.identifier : entry.uid ?? key), entry]] : []
    )));
    const titleKey = preset ? 'name' : 'comment';
    let changedCount = 0;
    for (const p of list) {
        const entry = byUid.get(String(p?.uid ?? ''));
        if (!entry) continue;
        // WHY: The replacement form supplies title and keys, while native books store comment and key.
        const changes = { content: p.content, [titleKey]: p.title };
        if (!preset && Array.isArray(p.keys)) changes.key = p.keys;
        let changed = false;
        for (const [key, value] of Object.entries(changes)) {
            if (value === undefined) continue;
            const old = entry[key];
            if (Array.isArray(value)) {
                if (Array.isArray(old) && old.length === value.length && value.every((item, i) => item === old[i])) continue;
                entry[key] = [...value];
            } else {
                const text = String(value);
                if (text === String(old ?? '')) continue;
                entry[key] = text;
            }
            changed = true;
        }
        if (changed) changedCount += 1;
    }
    return { ok: true, changedCount, nextPayload: next };
}

function resolveSourceRawListForStitch(srcKind, srcPayload, srcItems, cleanUids) {
    const uidSet = new Set(cleanUids);
    if (srcKind === 'favorites') {
        return (srcItems || []).filter((e) => uidSet.has(String(e.uid)));
    }
    if (srcKind === 'preset') {
        const rawById = new Map(
            (Array.isArray(srcPayload?.prompts) ? srcPayload.prompts : [])
                .filter((p) => p && p.identifier)
                .map((p) => [String(p.identifier), p]),
        );
        const extracted = extractPresetEntriesForStitch(srcPayload);
        const extById = new Map(extracted.map((e) => [String(e.uid), e]));
        return cleanUids.map((id) => {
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
    }
    const byUid = new Map();
    const container = srcPayload?.entries;
    if (Array.isArray(container)) {
        container.forEach((v, idx) => { if (v && typeof v === 'object') byUid.set(String(v.uid ?? idx), v); });
    } else if (container && typeof container === 'object') {
        for (const [k, v] of Object.entries(container)) {
            if (v && typeof v === 'object') byUid.set(String(v.uid ?? k), v);
        }
    }
    return cleanUids.map((id) => byUid.get(id)).filter(Boolean);
}

export function applyDraftStitchEntries({
    srcKind = 'worldbook',
    srcPayload = null,
    srcItems = [],
    sourceUids = [],
    dstKind = 'worldbook',
    dstPayload = null,
    skipIdentical = true,
    conflictMode = 'copy',
    insertBeforeUid = null,
} = {}) {
    if (!dstPayload || typeof dstPayload !== 'object') return { ok: false, error: '目标数据无效' };
    const cleanUids = [...new Set((sourceUids || []).map((u) => String(u ?? '').trim()).filter(Boolean))];
    if (cleanUids.length === 0) return { ok: false, error: '未选择源条目' };

    const rawList = resolveSourceRawListForStitch(srcKind, srcPayload, srcItems, cleanUids);
    if (rawList.length === 0) return { ok: false, error: '未找到所选来源条目' };

    const nextDst = deepClone(dstPayload);
    if (dstKind === 'worldbook') {
        const wbInputs = rawList.map((src) => {
            if (srcKind === 'worldbook' || src.comment !== undefined) return src;
            if (srcKind === 'favorites' && src.sourceKind !== 'preset') {
                return createNewRawWorldEntry({}, {
                    comment: src.title || '',
                    key: src.keys || [],
                    content: src.content || '',
                    constant: src.constant !== undefined ? src.constant : true,
                    disable: Boolean(src.disabled),
                });
            }
            return mapPresetPromptToWorldbookEntry(src, { enabled: src.enabled !== undefined ? src.enabled : !src.disabled });
        });
        const dstMap = buildWorldEntriesKeyMap(nextDst);
        const plan = planEntryStitchIntoTarget(wbInputs, dstMap, { skipIdentical, conflictMode, insertBeforeUid });
        if (plan.summary.changedCount === 0) {
            return { ok: true, nextPayload: nextDst, summary: plan.summary, addedKeys: [] };
        }
        applyWorldRawEntriesBack(nextDst, plan.nextEntriesObj);
        return {
            ok: true,
            nextPayload: nextDst,
            summary: plan.summary,
            // WHY: Group assignments must use the new target keys returned by the planner.
            addedKeys: plan.addedUids.map(({ entryKey }) => String(entryKey)),
        };
    }

    const presetInputs = rawList.map((src) => {
        if (srcKind === 'preset' || (srcKind === 'favorites' && src.sourceKind === 'preset')) return src;
        if (srcKind === 'favorites') {
            return mapWorldbookEntryToPresetPrompt({
                comment: src.title || '',
                content: src.content || '',
                disable: Boolean(src.disabled),
                position: src.position,
                depth: src.depth,
                order: src.order,
            }, {}).prompt;
        }
        const m = mapWorldbookEntryToPresetPrompt(src, {});
        return { ...m.prompt, enabled: m.enabled };
    });
    const plan = planPresetPromptStitchIntoTarget(presetInputs, nextDst, {
        skipIdentical,
        conflictMode,
        insertBeforeUid,
        sourceKind: srcKind,
    });
    if (plan.summary.changedCount === 0) {
        return { ok: true, nextPayload: nextDst, summary: plan.summary, addedKeys: [] };
    }
    return {
        ok: true,
        nextPayload: plan.nextPresetData,
        summary: plan.summary,
        addedKeys: plan.addedIdentifiers.map(({ identifier }) => String(identifier)),
    };
}

export function applyDraftMigrateEntries({
    srcKind = 'worldbook',
    srcPayload = null,
    dstKind = 'worldbook',
    dstPayload = null,
    plans = [],
} = {}) {
    if (!srcPayload || !dstPayload) return { ok: false, error: '来源或目标数据无效' };
    const cleanPlans = (Array.isArray(plans) ? plans : []).filter((p) => p && String(p.sourceUid ?? '').trim());
    if (cleanPlans.length === 0) return { ok: false, error: '请先选择要迁移的条目' };

    const rawList = resolveSourceRawListForStitch(srcKind, srcPayload, [], cleanPlans.map((p) => String(p.sourceUid)));
    if (rawList.length === 0) return { ok: false, error: '未找到所选来源条目' };

    const nextDst = deepClone(dstPayload);
    if (dstKind === 'worldbook') {
        const wbSources = srcKind === 'worldbook'
            ? rawList
            : rawList.map((item) => ({
                ...mapPresetPromptToWorldbookEntry(item, { enabled: item.enabled !== false }),
                uid: item.identifier,
            }));
        const result = planEntryMigrationIntoTarget(wbSources, buildWorldEntriesKeyMap(nextDst), cleanPlans);
        if (result.summary.changedCount > 0) {
            applyWorldRawEntriesBack(nextDst, result.nextEntriesObj);
        }
        return { ok: true, nextPayload: nextDst, summary: result.summary, missing: result.missing };
    }

    const presetSources = srcKind === 'preset'
        ? rawList
        : rawList.map((e) => {
            const m = mapWorldbookEntryToPresetPrompt(e, {});
            return { ...m.prompt, enabled: m.enabled, identifier: String(e.uid ?? ''), sourceKind: 'worldbook' };
        });
    const result = planPresetPromptMigrationIntoTarget(presetSources, nextDst, cleanPlans);
    return {
        ok: true,
        nextPayload: result.summary.changedCount > 0 ? result.nextPresetData : nextDst,
        summary: result.summary,
        missing: result.missing,
    };
}

export function applyDraftCopyEntryGroup({
    srcKind = 'worldbook',
    srcPayload = null,
    srcGroupName = '',
    sourceUids = [],
    dstKind = 'worldbook',
    dstPayload = null,
    skipIdentical = true,
    conflictMode = 'copy',
} = {}) {
    const stitchRes = applyDraftStitchEntries({
        srcKind,
        srcPayload,
        sourceUids,
        dstKind,
        dstPayload,
        skipIdentical,
        conflictMode,
    });
    if (!stitchRes.ok) return stitchRes;
    let nextPayload = stitchRes.nextPayload;
    const cleanGroupName = String(srcGroupName ?? '').trim();
    let targetGroupId = '';
    if (dstKind === 'preset' && cleanGroupName && Array.isArray(stitchRes.addedKeys) && stitchRes.addedKeys.length > 0) {
        for (const id of stitchRes.addedKeys) {
            targetGroupId = assignPromptToPresetGroup(nextPayload, id, cleanGroupName) || targetGroupId;
        }
    }
    return {
        ok: true,
        nextPayload,
        summary: stitchRes.summary,
        addedKeys: stitchRes.addedKeys,
        targetGroupId,
    };
}

export function applyDraftCreatePresetGroup(payload, groupName, uids = []) {
    const name = String(groupName ?? '').trim();
    if (!payload || !Array.isArray(payload.prompts)) return { ok: false, error: '预设数据无效' };
    if (!name) return { ok: false, error: '分组名不能为空' };
    const next = deepClone(payload);
    const ppg = ensurePresetGroupsNode(next);
    if (!Array.isArray(ppg.groups)) ppg.groups = [];
    if (!ppg.prompts || typeof ppg.prompts !== 'object' || Array.isArray(ppg.prompts)) ppg.prompts = {};
    if (ppg.groups.some((g) => String(g?.name ?? '').trim() === name)) {
        return { ok: false, error: `已存在同名预设分组「${name}」` };
    }
    const used = new Set(ppg.groups.map((g) => String(g?.id ?? '')));
    let seq = ppg.groups.length + 1;
    let id = `pg_${seq}`;
    while (used.has(id)) { seq += 1; id = `pg_${seq}`; }
    ppg.groups.push({ id, name, enabled: true, promptIds: [] });
    const ids = [...new Set((Array.isArray(uids) ? uids : []).map((u) => String(u ?? '').trim()).filter(Boolean))];
    for (const pid of ids) ppg.prompts[pid] = id;
    return { ok: true, groupId: id, assigned: ids.length, nextPayload: next };
}

export function applyDraftRenamePresetGroup(payload, groupId, newName) {
    const gid = String(groupId ?? '').trim();
    const name = String(newName ?? '').trim();
    if (!payload || !gid || !name) return { ok: false, error: '分组名或标识无效' };
    const next = deepClone(payload);
    const ppg = findPresetPromptGroupsNode(next);
    if (!ppg || !Array.isArray(ppg.groups)) return { ok: false, error: '未在预设中找到分组配置' };
    const group = ppg.groups.find((g) => String(g?.id ?? '') === gid);
    if (!group) return { ok: false, error: '未找到目标预设分组' };
    if (ppg.groups.some((g) => g !== group && String(g?.name ?? '').trim() === name)) {
        return { ok: false, error: `已存在同名预设分组「${name}」` };
    }
    group.name = name;
    group.title = name;
    return { ok: true, groupId: gid, nextPayload: next };
}

export function applyDraftDissolvePresetGroup(payload, groupId) {
    const gid = String(groupId ?? '').trim();
    if (!payload || !gid || gid === '__ungrouped__') return { ok: false, error: '预设或分组标识无效' };
    const next = deepClone(payload);
    const ppg = findPresetPromptGroupsNode(next);
    if (!ppg || !Array.isArray(ppg.groups)) return { ok: false, error: '未在预设中找到分组配置' };
    const idx = ppg.groups.findIndex((g) => String(g?.id ?? '') === gid);
    if (idx < 0) return { ok: false, error: '未找到目标预设分组' };
    const grp = ppg.groups[idx];
    const dissolvedName = String(grp?.name ?? grp?.title ?? gid).trim() || gid;
    ppg.groups.splice(idx, 1);
    for (const dictKey of ['prompts', 'assignments']) {
        const dict = ppg[dictKey];
        if (!dict || typeof dict !== 'object' || Array.isArray(dict)) continue;
        for (const [pid, assigned] of Object.entries(dict)) {
            const g = typeof assigned === 'object' ? (assigned?.groupId ?? assigned?.group ?? assigned?.id) : assigned;
            if (String(g ?? '').trim() === gid) delete dict[pid];
        }
    }
    if (Array.isArray(next.prompts)) {
        for (const p of next.prompts) {
            if (!p || typeof p !== 'object') continue;
            for (const field of ['group', 'category', 'folder']) {
                const fVal = String(p[field] ?? '').trim();
                if (fVal && (fVal === gid || fVal === dissolvedName)) delete p[field];
            }
        }
    }
    return { ok: true, dissolvedName, nextPayload: next };
}

export function applyDraftDeletePresetGroupWithEntries(payload, groupId) {
    const gid = String(groupId ?? '').trim();
    if (!payload || !Array.isArray(payload.prompts) || !gid || gid === '__ungrouped__') {
        return { ok: false, error: '预设或分组标识无效' };
    }
    const next = deepClone(payload);
    const ppg = findPresetPromptGroupsNode(next);
    if (!ppg || !Array.isArray(ppg.groups)) return { ok: false, error: '未在预设中找到分组配置' };
    const idx = ppg.groups.findIndex((g) => String(g?.id ?? '') === gid);
    if (idx < 0) return { ok: false, error: '未找到目标预设分组' };
    const grp = ppg.groups[idx];
    const deletedGroupName = String(grp?.name ?? grp?.title ?? gid).trim() || gid;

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
    for (const p of next.prompts) {
        if (!p || typeof p !== 'object') continue;
        const pid = String(p.identifier ?? '').trim();
        if (!pid) continue;
        for (const field of ['group', 'category', 'folder']) {
            const fVal = String(p[field] ?? '').trim();
            if (fVal && (fVal === gid || fVal === deletedGroupName)) idSet.add(pid);
        }
    }

    ppg.groups.splice(idx, 1);
    removeIdsFromPresetGroupNode(ppg, idSet);
    const beforeCount = next.prompts.length;
    if (idSet.size > 0) {
        next.prompts = next.prompts.filter((p) => !idSet.has(String(p?.identifier ?? '').trim()));
        if (Array.isArray(next.prompt_order)) {
            for (const bucket of next.prompt_order) {
                if (bucket && Array.isArray(bucket.order)) {
                    bucket.order = bucket.order.filter((o) => !idSet.has(String(o?.identifier ?? '').trim()));
                }
            }
        }
    }
    return {
        ok: true,
        deletedGroupName,
        deletedEntryCount: Math.max(0, beforeCount - next.prompts.length),
        nextPayload: next,
    };
}

export function applyDraftTogglePresetGroupEnabled(payload, groupId, enabled) {
    const gid = String(groupId ?? '').trim();
    if (!payload || !gid || gid === '__ungrouped__') return { ok: false, error: '预设或分组标识无效' };
    const nextOn = Boolean(enabled);
    const next = deepClone(payload);
    const ppg = findPresetPromptGroupsNode(next);
    if (!ppg || !Array.isArray(ppg.groups)) return { ok: false, error: '未在预设中找到分组配置' };
    const targetGroup = ppg.groups.find((g) => String(g?.id ?? '').trim() === gid);
    if (!targetGroup) return { ok: false, error: '未找到目标预设分组' };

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

    const toggled = [{ item: targetGroup, enabled: targetGroup.enabled !== false }];
    const projected = new Map(extractPresetEntriesForStitch(next).map((entry) => [entry.uid, entry.enabled]));
    const collectMembers = (list, fallback) => {
        for (const item of list) {
            if (item && memberIds.has(String(item.identifier ?? ''))) {
                toggled.push({ item, enabled: Boolean(item.enabled ?? fallback(item.identifier)) });
            }
        }
    };
    const effectiveEnabled = (id) => projected.get(String(id));
    if (Array.isArray(next.prompts)) collectMembers(next.prompts, effectiveEnabled);
    if (Array.isArray(next.prompt_order)) {
        for (const bucket of next.prompt_order) {
            if (Array.isArray(bucket?.order)) collectMembers(bucket.order, effectiveEnabled);
        }
    }
    // WHY: An enabled group can contain disabled members, so the group flag alone cannot cancel undo.
    const toggleBefore = JSON.stringify(toggled.map(({ enabled }) => enabled));
    for (const { item } of toggled) item.enabled = nextOn;
    const toggleAfter = JSON.stringify(toggled.map(() => nextOn));
    return { ok: true, enabled: nextOn, affectedUids: [...memberIds], nextPayload: next, toggleBefore, toggleAfter };
}

export function applyDraftReorderPresetGroups(payload, orderedGroupIds = [], groupConfig = null) {
    if (!payload || !Array.isArray(orderedGroupIds) || orderedGroupIds.length === 0) {
        return { ok: false, error: '预设数据或分组顺序为空' };
    }
    const next = deepClone(payload);
    const ppg = groupConfig ? editableStitchPresetGroups(next, groupConfig) : findPresetPromptGroupsNode(next);
    if (!ppg || !Array.isArray(ppg.groups) || ppg.groups.length < 2) {
        return { ok: false, error: '未在预设中找到可调序的分组' };
    }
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
    return { ok: true, nextPayload: next };
}

function editableStitchPresetGroups(payload, groupConfig) {
    if (!payload.extensions || typeof payload.extensions !== 'object' || Array.isArray(payload.extensions)) payload.extensions = {};
    const owner = payload.extensions.worldbook_organizer ??= {};
    const existing = owner.presetPromptGroups;
    if (existing?.stitchLayout === true) return existing;
    // Keep third-party representations intact and persist the editable layout in the preset itself.
    owner.presetPromptGroups = {
        stitchLayout: true,
        groups: deepClone(groupConfig.groups),
        prompts: { ...groupConfig.assignments },
    };
    return owner.presetPromptGroups;
}

export function applyDraftReorderEntries(kind, name, payload, sourceUids, drop, pending = []) {
    const { entries, groupConfig } = extractEntriesFromDraftPayload(kind, name, payload, pending);
    const plan = planStitchEntryReorder(entries, groupConfig, sourceUids, drop);
    if (!plan) return { ok: true, changedCount: 0 };
    if (kind === 'worldbook') {
        const nextPayload = reorderWorldbookDraft(payload, plan.orderedUids);
        const nextPendingWbAssigns = plan.groupChanged
            ? [...pending, { groupId: plan.targetGroup, uids: [...plan.moved] }]
            : pending;
        return { ok: true, nextPayload, nextPendingWbAssigns };
    }

    const next = reorderPresetDraftEntries(payload, plan);
    if (plan.groupChanged) {
        const groups = editableStitchPresetGroups(next, groupConfig);
        for (const uid of plan.moved) {
            if (plan.targetGroup === '__ungrouped__') delete groups.prompts[uid];
            else groups.prompts[uid] = plan.targetGroup;
        }
    }
    return { ok: true, nextPayload: next };
}

export function applyDraftDuplicateEntry(kind, name, payload, uid, pending = [], patch) {
    const { entries, groupConfig } = extractEntriesFromDraftPayload(kind, name, payload, pending);
    const index = entries.findIndex((entry) => String(entry.uid) === uid);
    if (index < 0) return { ok: false, error: '未找到要复制的条目' };
    const source = entries[index];
    const ids = entries.map((entry) => String(entry.uid));
    const groupId = groupConfig?.assignments?.[uid];
    const patched = patch ? applyDraftPatchEntry(kind, payload, uid, patch) : null;
    if (patched && !patched.ok) return patched;
    const sourcePayload = patched?.nextPayload ?? payload;
    const titles = new Set(entries.map((entry) => normalizeEntryTitleKey(entry.title)));
    const next = deepClone(payload);

    if (kind === 'worldbook') {
        const raw = findWorldEntryRef(sourcePayload.entries, uid).entry;
        const baseTitle = String(raw.comment || source.title);
        titles.add(normalizeEntryTitleKey(baseTitle));
        const title = allocateUniqueCommentTitle(baseTitle, titles);
        const newUid = createNewRawWorldEntry(next.entries).uid;
        const copy = { ...deepClone(raw), uid: newUid, comment: title };
        if (Array.isArray(next.entries)) next.entries.push(copy);
        else next.entries[newUid] = copy;
        const copyId = String(newUid);
        ids.splice(index + 1, 0, copyId);
        return {
            ok: true, uid: copyId, title, nextPayload: reorderWorldbookDraft(next, ids),
            nextPendingWbAssigns: groupId ? [...pending, { groupId, uids: [copyId] }] : pending,
        };
    }

    const raw = sourcePayload.prompts.find((prompt) => String(prompt?.identifier ?? '') === uid);
    const baseTitle = String(raw.name || source.title);
    titles.add(normalizeEntryTitleKey(baseTitle));
    const title = allocateUniqueCommentTitle(baseTitle, titles);
    const identifiers = new Set(ids);
    const buckets = Array.isArray(next.prompt_order) ? next.prompt_order : [];
    for (const bucket of buckets) {
        if (!Array.isArray(bucket?.order)) continue;
        for (const item of bucket.order) identifiers.add(String(item?.identifier ?? ''));
    }
    const copyId = allocateUniquePresetIdentifier(baseTitle, identifiers);
    const rawIndex = next.prompts.findIndex((prompt) => String(prompt?.identifier ?? '') === uid);
    next.prompts.splice(rawIndex + 1, 0, { ...deepClone(raw), identifier: copyId, name: title });
    for (const bucket of buckets) {
        if (!Array.isArray(bucket?.order)) continue;
        const orderIndex = bucket.order.findIndex((item) => String(item?.identifier ?? '') === uid);
        // WHY: Preserve enabled state and custom order fields per native preset bucket.
        if (orderIndex >= 0) bucket.order.splice(orderIndex + 1, 0, { ...deepClone(bucket.order[orderIndex]), identifier: copyId });
    }
    if (groupId && groupConfig.groups.some((group) => group.id === groupId)) {
        editableStitchPresetGroups(next, groupConfig).prompts[copyId] = groupId;
    }
    ids.splice(index + 1, 0, copyId);
    return {
        ok: true, uid: copyId, title,
        nextPayload: reorderPresetDraftEntries(next, { orderedUids: ids, moved: new Set([copyId]), before: ids[index + 2] }),
    };
}
