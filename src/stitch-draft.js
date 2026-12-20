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
    computeReorderedEntries,
    createNewRawWorldEntry,
    deepClone,
    mergeEntryPatchOntoRaw,
} from './core.js';
import {
    allocateUniquePresetIdentifier,
    applyPresetPromptPatch,
    assignPromptToPresetGroup,
    computePresetGroupInsertionAnchor,
    createNewPresetPrompt,
    discoverPresetPromptGroups,
    extractPresetEntriesForStitch,
    findDuplicatePresetIdentifiers,
    findAuthoritativePresetGroupHolders,
    hashText64,
    mapPresetPromptToWorldbookEntry,
    mapWorldbookEntryToPresetPrompt,
    normalizeEntryText,
    normalizeEntryTitleKey,
    planEntryMigrationIntoTarget,
    planEntryStitchIntoTarget,
    planPresetPromptMigrationIntoTarget,
    planPresetPromptStitchIntoTarget,
    presetRoleToWorldbookRole,
    removeIdsFromPresetGroupCollection,
    resolvePresetPromptOrderBucket,
    writePresetGroupMemberAssignment,
} from './core/stitch.js';
import { allocateUniqueCommentTitle } from './core/stitch.js';
import { extractWorldbookEntriesForStitchFromPayload, getWorldbookEntryGroupConfig } from './host.js';
import { moveBefore, planStitchEntryReorder, reorderPresetDraftEntries, reorderWorldbookDraft } from './stitch-reorder.js';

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
        newEntryForm: null,
        duplicateChoice: '', // '' | 'copy' | 'overwrite' | 'skip' (session remember)
        undoStack: [],     // { targetKey, label, prevPayload, prevDirty, prevPendingAssigns }
        activeProjectId: '',
        activeProjectName: '',
        activeProjectSavedAt: 0,
        activeProjectDirty: false,
    };
}

let _sessionStore = null;

export function getStitchSessionStore() {
    if (!_sessionStore) _sessionStore = createInitialSessionStore();
    return _sessionStore;
}

export function releaseCleanStitchSnapshots(session) {
    if (!session?.drafts) return;
    const undoTargets = new Set((session.undoStack || []).map(({ targetKey }) => targetKey));
    for (const [key, draft] of session.drafts) {
        if (!draft.dirty && !undoTargets.has(key)) session.drafts.delete(key);
    }
}

/** Trim the shared undo stack to its newest records without touching remaining draft snapshots. */
export function trimStitchUndoStack(session, maxDepth) {
    if (!Array.isArray(session?.undoStack)) return;
    const limit = Math.max(0, Number(maxDepth) || 0);
    if (limit === 0) {
        session.undoStack.length = 0;
        return;
    }
    if (session.undoStack.length > limit) {
        session.undoStack.splice(0, session.undoStack.length - limit);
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

const PRESET_GROUP_MEMBER_KEYS = ['promptIds', 'identifiers', 'prompts', 'entries', 'members', 'items', 'ids', 'uids'];

function clonePresetPromptGroupObject(group) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) return group;
    const copy = deepClone(group);
    for (const key of PRESET_GROUP_MEMBER_KEYS) {
        if (Array.isArray(group[key]) && !Array.isArray(copy[key])) copy[key] = deepClone(group[key]);
    }
    return copy;
}

function clonePresetPromptGroups(ppg) {
    if (!ppg || typeof ppg !== 'object') return ppg;
    if (Array.isArray(ppg)) return ppg.map(clonePresetPromptGroupObject);
    return deepClone(ppg);
}

/** Copy-on-write shell for a preset payload; untouched prompts/extension buckets keep their references. */
function clonePresetForStructuralMutation(payload) {
    const next = { ...payload };
    if (Array.isArray(payload.prompts)) {
        next.prompts = payload.prompts.map((prompt) => (
            prompt && typeof prompt === 'object' && !Array.isArray(prompt) ? { ...prompt } : prompt
        ));
    }
    if (Array.isArray(payload.prompt_order)) {
        next.prompt_order = payload.prompt_order.map((bucket) => {
            if (!bucket || typeof bucket !== 'object') return bucket;
            return {
                ...bucket,
                ...(Array.isArray(bucket.order)
                    ? { order: bucket.order.map((item) => (item && typeof item === 'object' ? { ...item } : item)) }
                    : {}),
            };
        });
    }
    if (Array.isArray(payload.entries)) next.entries = payload.entries.slice();
    else if (payload.entries && typeof payload.entries === 'object') next.entries = { ...payload.entries };
    for (const key of ['presetPromptGroups', 'prompt_groups', 'promptGroups']) {
        if (payload[key] && typeof payload[key] === 'object') {
            next[key] = clonePresetPromptGroups(payload[key]);
        }
    }
    if (!payload.extensions || typeof payload.extensions !== 'object' || Array.isArray(payload.extensions)) return next;
    const ext = { ...payload.extensions };
    next.extensions = ext;
    for (const [key, bucket] of Object.entries(ext)) {
        if (['presetPromptGroups', 'prompt_groups', 'promptGroups'].includes(key) && bucket && typeof bucket === 'object') {
            ext[key] = clonePresetPromptGroups(bucket);
            continue;
        }
        if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
        if (key === 'presetPromptGroups' || key === 'prompt_groups' || key === 'promptGroups') {
            ext[key] = clonePresetPromptGroups(bucket);
            continue;
        }
        if (key === 'worldbook_organizer') {
            const ownBucket = { ...bucket };
            ext[key] = ownBucket;
            if (ownBucket.presetPromptGroups && typeof ownBucket.presetPromptGroups === 'object') {
                ownBucket.presetPromptGroups = clonePresetPromptGroups(ownBucket.presetPromptGroups);
            }
            continue;
        }
        if (bucket.presetPromptGroups && typeof bucket.presetPromptGroups === 'object') {
            ext[key] = { ...bucket, presetPromptGroups: clonePresetPromptGroups(bucket.presetPromptGroups) };
        }
    }
    if (Array.isArray(ext.entryGrouping)) {
        ext.entryGrouping = deepClone(ext.entryGrouping);
    }
    return next;
}

function cloneDraftPayloadShell(payload) {
    const next = { ...payload };
    if (Array.isArray(payload.prompts)) next.prompts = payload.prompts.slice();
    if (Array.isArray(payload.prompt_order)) next.prompt_order = payload.prompt_order.slice();
    if (Array.isArray(payload.entries)) next.entries = payload.entries.slice();
    else if (payload.entries && typeof payload.entries === 'object') next.entries = { ...payload.entries };
    return next;
}

function overlayPendingWbGroupAssigns(baseConfig, pendingAssigns = []) {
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
    const holders = findAuthoritativePresetGroupHolders(payload);
    return holders.stitchLayout || holders.thirdParty[0]?.ppg || holders.own || null;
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

function resolveEditablePresetGroupHolder(next, {
    presetName = '',
    groupConfig = null,
    extensionSettings = undefined,
    createIfMissing = false,
} = {}) {
    const holders = findAuthoritativePresetGroupHolders(next);
    if (holders.stitchLayout) return { kind: 'ppg', ppg: holders.stitchLayout, isThirdParty: false };
    if (holders.thirdParty.length > 0) return { kind: 'ppg', ppg: holders.thirdParty[0].ppg, isThirdParty: true };
    if (holders.own) return { kind: 'ppg', ppg: holders.own, isThirdParty: false };
    if (holders.rangeGroups) return { kind: 'range', rangeGroups: holders.rangeGroups };

    let extSettings = extensionSettings;
    if (extSettings === undefined) {
        try {
            extSettings = globalThis.SillyTavern?.getContext?.()?.extensionSettings || null;
        } catch {
            extSettings = null;
        }
    }
    const discovered = groupConfig || discoverPresetPromptGroups(presetName, next, extSettings);
    if (!discovered) {
        if (!createIfMissing) return null;
        return { kind: 'ppg', ppg: ensurePresetGroupsNode(next), isThirdParty: false };
    }
    return { kind: 'ppg', ppg: editableStitchPresetGroups(next, discovered), isThirdParty: false };
}

function syncInclusiveRangeBounds(payload, orderedUids, nextGroupOf) {
    const rangeGroups = Array.isArray(payload?.extensions?.entryGrouping)
        ? payload.extensions.entryGrouping
        : null;
    if (!rangeGroups) return;
    for (let idx = 0; idx < rangeGroups.length; idx += 1) {
        const rg = rangeGroups[idx];
        if (!rg || rg.mode === 'exclusive') continue;
        const rgId = String(rg.id ?? `eg_${idx}`).trim();
        const members = orderedUids.filter((id) => nextGroupOf(id) === rgId);
        const startVal = members[0] || '';
        const endVal = members[members.length - 1] || '';
        if ('startIdentifier' in rg || (!('startId' in rg) && !('start' in rg))) rg.startIdentifier = startVal;
        else if ('startId' in rg) rg.startId = startVal;
        else rg.start = startVal;
        if ('endIdentifier' in rg || (!('endId' in rg) && !('end' in rg))) rg.endIdentifier = endVal;
        else if ('endId' in rg) rg.endId = endVal;
        else rg.end = endVal;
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

function findDuplicateWorldbookUids(payload, identifiers = null) {
    const wanted = identifiers == null
        ? null
        : new Set((Array.isArray(identifiers) ? identifiers : [identifiers]).map((x) => String(x ?? '').trim()).filter(Boolean));
    const counts = new Map();
    const entries = payload?.entries;
    if (Array.isArray(entries)) {
        entries.forEach((entry, index) => {
            if (!entry || typeof entry !== 'object') return;
            const id = String(entry.uid ?? index).trim();
            if (wanted && !wanted.has(id)) return;
            counts.set(id, (counts.get(id) || 0) + 1);
        });
    } else if (entries && typeof entries === 'object') {
        for (const [key, entry] of Object.entries(entries)) {
            if (!entry || typeof entry !== 'object') continue;
            const id = String(entry.uid ?? key).trim();
            if (wanted && !wanted.has(id)) continue;
            counts.set(id, (counts.get(id) || 0) + 1);
        }
    }
    return [...counts.entries()].filter(([, count]) => count > 1).map(([id]) => id);
}

function ambiguousDraftIdentifierError(kind, payload, identifiers = null) {
    const duplicates = kind === 'preset'
        ? findDuplicatePresetIdentifiers(payload, identifiers)
        : findDuplicateWorldbookUids(payload, identifiers);
    if (!duplicates.length) return '';
    return `存在重复条目标识「${duplicates.join('、')}」，无法确认唯一条目，已阻止写入。`;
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
    const ambiguous = ambiguousDraftIdentifierError(kind, payload, [cleanUid]);
    if (ambiguous) return { ok: false, error: ambiguous };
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
    if (!payload.entries || typeof payload.entries !== 'object') return { ok: false, error: '未找到目标条目' };
    const nextEntries = Array.isArray(payload.entries) ? payload.entries.slice() : { ...payload.entries };
    const next = { ...payload, entries: nextEntries };
    const ref = findWorldEntryRef(next.entries, cleanUid);
    if (!ref) return { ok: false, error: '未找到目标条目' };
    const toggleState = (entry) => JSON.stringify([
        Boolean(entry.disable ?? (entry.enabled === undefined ? false : !entry.enabled)),
        entry.enabled ?? null,
    ]);
    const toggleBefore = toggleState(ref.entry);
    const entryCopy = { ...ref.entry };
    entryCopy.disable = !nextEnabled;
    if (entryCopy.enabled !== undefined) entryCopy.enabled = Boolean(nextEnabled);
    next.entries[ref.key] = entryCopy;
    return { ok: true, nextPayload: next, toggleBefore, toggleAfter: toggleState(entryCopy) };
}

/**
 * Toggle any number of selected entries in one draft mutation so the UI records a single undo step.
 * Missing ids are ignored; unchanged entries do not inflate changedCount.
 */
export function applyDraftToggleEntries(kind, payload, uids, nextEnabled) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '草稿数据无效' };
    const cleanUids = [...new Set((uids || []).map((uid) => String(uid ?? '').trim()).filter(Boolean))];
    if (cleanUids.length === 0) return { ok: false, error: '未选择条目' };
    const ambiguous = ambiguousDraftIdentifierError(kind, payload, cleanUids);
    if (ambiguous) return { ok: false, error: ambiguous };
    const nextOn = Boolean(nextEnabled);
    const changedUids = [];
    const beforeStates = [];
    const afterStates = [];
    if (kind === 'preset') {
        if (!Array.isArray(payload.prompts)) return { ok: false, error: '预设草稿无效' };
        const next = clonePresetForStructuralMutation(payload);
        if (!Array.isArray(next.prompt_order)) next.prompt_order = [];
        const bucket = resolvePresetPromptOrderBucket(next, { createIfMissing: true });
        if (!bucket) return { ok: false, error: '预设草稿无效' };
        if (!Array.isArray(bucket.order)) bucket.order = [];
        const promptIndexById = new Map(next.prompts.map((prompt, index) => [String(prompt?.identifier ?? ''), index]));
        const orderById = new Map(bucket.order.map((item) => [String(item?.identifier ?? ''), item]));
        for (const uid of cleanUids) {
            const promptIndex = promptIndexById.get(uid);
            const prompt = promptIndex === undefined ? null : next.prompts[promptIndex];
            if (!prompt || typeof prompt !== 'object') continue;
            const orderEntry = orderById.get(uid);
            const effectiveBefore = orderEntry ? Boolean(orderEntry.enabled ?? prompt.enabled) : Boolean(prompt.enabled);
            const before = JSON.stringify([Boolean(prompt.enabled ?? effectiveBefore), effectiveBefore]);
            next.prompts[promptIndex] = { ...prompt, enabled: nextOn };
            if (orderEntry) {
                orderEntry.enabled = nextOn;
            } else {
                const added = { identifier: uid, enabled: nextOn };
                bucket.order.push(added);
                orderById.set(uid, added);
            }
            const after = JSON.stringify([nextOn, nextOn]);
            if (before !== after) {
                changedUids.push(uid);
                beforeStates.push(before);
                afterStates.push(after);
            }
        }
        if (changedUids.length === 0) {
            return { ok: true, nextPayload: payload, summary: { changedCount: 0, changedUids: [] }, changedCount: 0, changedUids: [], toggleBefore: '', toggleAfter: '' };
        }
        return {
            ok: true,
            nextPayload: next,
            summary: { changedCount: changedUids.length, changedUids },
            changedCount: changedUids.length,
            changedUids,
            toggleBefore: JSON.stringify(beforeStates),
            toggleAfter: JSON.stringify(afterStates),
        };
    }
    if (!payload.entries || typeof payload.entries !== 'object') return { ok: false, error: '世界书草稿无效' };
    const next = cloneDraftPayloadShell(payload);
    const toggleState = (entry) => JSON.stringify([
        Boolean(entry.disable ?? (entry.enabled === undefined ? false : !entry.enabled)),
        entry.enabled ?? null,
    ]);
    for (const uid of cleanUids) {
        const ref = findWorldEntryRef(next.entries, uid);
        if (!ref) continue;
        const before = toggleState(ref.entry);
        const entryCopy = { ...ref.entry, disable: !nextOn };
        if (entryCopy.enabled !== undefined) entryCopy.enabled = nextOn;
        const after = toggleState(entryCopy);
        if (before === after) continue;
        next.entries[ref.key] = entryCopy;
        changedUids.push(uid);
        beforeStates.push(before);
        afterStates.push(after);
    }
    if (changedUids.length === 0) {
        return { ok: true, nextPayload: payload, summary: { changedCount: 0, changedUids: [] }, changedCount: 0, changedUids: [], toggleBefore: '', toggleAfter: '' };
    }
    return {
        ok: true,
        nextPayload: next,
        summary: { changedCount: changedUids.length, changedUids },
        changedCount: changedUids.length,
        changedUids,
        toggleBefore: JSON.stringify(beforeStates),
        toggleAfter: JSON.stringify(afterStates),
    };
}

export function buildInlineDraftPatch(kind, fields) {
    const patch = {};
    const preset = kind === 'preset';
    // WHY: The fullscreen editor may record only the body; untouched fields must survive.
    if (fields.title !== undefined) {
        patch[preset ? 'name' : 'comment'] = preset
            ? (String(fields.title).trim() || '(无标题)')
            : String(fields.title).trim();
    }
    if (fields.content !== undefined) patch.content = String(fields.content);
    if (Number.isFinite(fields.depth)) patch[preset ? 'injection_depth' : 'depth'] = fields.depth;
    if (Number.isFinite(fields.order)) patch[preset ? 'injection_order' : 'order'] = fields.order;
    if (preset) {
        if (fields.role !== undefined) patch.role = fields.role;
        if (fields.position !== undefined) patch.injection_position = Number(fields.position) === 1 ? 1 : 0;
    } else {
        if (fields.constant !== undefined) {
            patch.constant = Boolean(fields.constant);
        }
        if (fields.keys !== undefined) patch.key = String(fields.keys).split(/[,，\n]/).map((key) => key.trim()).filter(Boolean);
    }
    return patch;
}

export function applyDraftPatchEntry(kind, payload, uid, patch = {}) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '草稿数据无效' };
    const cleanUid = String(uid ?? '').trim();
    if (!cleanUid) return { ok: false, error: '条目标识无效' };
    const ambiguous = ambiguousDraftIdentifierError(kind, payload, [cleanUid]);
    if (ambiguous) return { ok: false, error: ambiguous };
    if (kind === 'preset') {
        const res = applyPresetPromptPatch(payload, cleanUid, patch);
        if (!res.ok) return res;
        return { ok: true, nextPayload: res.nextPresetData };
    }
    if (!payload.entries || typeof payload.entries !== 'object') return { ok: false, error: '未找到目标条目' };
    const ref = findWorldEntryRef(payload.entries, cleanUid);
    if (!ref) return { ok: false, error: '未找到目标条目' };
    const merged = mergeEntryPatchOntoRaw(ref.entry, patch);
    const nextEntries = Array.isArray(payload.entries) ? payload.entries.slice() : { ...payload.entries };
    nextEntries[ref.key] = merged;
    return { ok: true, nextPayload: { ...payload, entries: nextEntries } };
}

export function applyDraftCreateEntry(kind, payload, initialFields = {}) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '草稿数据无效' };
    if (kind === 'preset') {
        const next = clonePresetForStructuralMutation(payload);
        if (!Array.isArray(next.prompts)) next.prompts = [];
        const existingIds = new Set(next.prompts.map((p) => String(p?.identifier ?? '').trim()).filter(Boolean));
        for (const b of Array.isArray(next.prompt_order) ? next.prompt_order : []) {
            for (const item of Array.isArray(b?.order) ? b.order : []) {
                const oid = String(item?.identifier ?? '').trim();
                if (oid) existingIds.add(oid);
            }
        }
        const name = String(initialFields.name ?? initialFields.title ?? '新建条目').trim() || '新建条目';
        const created = createNewPresetPrompt({
            name,
            content: String(initialFields.content ?? ''),
            role: initialFields.role || 'system',
            enabled: initialFields.enabled !== false,
            injection_position: initialFields.injection_position ?? initialFields.position ?? 0,
            injection_depth: initialFields.injection_depth ?? initialFields.depth ?? 4,
            injection_order: initialFields.injection_order ?? initialFields.order ?? 100,
        }, existingIds);
        next.prompts.push(created);
        const bucket = resolvePresetPromptOrderBucket(next, { createIfMissing: true });
        bucket.order.push({ identifier: created.identifier, enabled: created.enabled !== false });
        return { ok: true, uid: created.identifier, nextPayload: next };
    }
    const entries = payload.entries && typeof payload.entries === 'object'
        ? (Array.isArray(payload.entries) ? payload.entries.slice() : { ...payload.entries })
        : {};
    const next = { ...payload, entries };
    const title = String(initialFields.title ?? initialFields.comment ?? '新建条目').trim() || '新建条目';
    // WHY: The native factory allocates the UID and reads comment/key from its patch.
    const raw = createNewRawWorldEntry(entries, {
        comment: title,
        key: initialFields.keys ?? initialFields.key ?? [],
        keysecondary: initialFields.keysecondary ?? initialFields.secondaryKeys ?? [],
        content: String(initialFields.content ?? ''),
        constant: initialFields.constant !== undefined ? Boolean(initialFields.constant) : true,
        disable: initialFields.disable !== undefined ? Boolean(initialFields.disable) : false,
        position: initialFields.position,
        depth: initialFields.depth,
        order: initialFields.order,
        role: initialFields.role !== undefined
            ? (Number.isFinite(Number(initialFields.role)) ? Number(initialFields.role) : presetRoleToWorldbookRole(initialFields.role))
            : undefined,
    });
    if (Array.isArray(entries)) entries.push(raw);
    else entries[raw.uid] = raw;
    return { ok: true, uid: String(raw.uid), nextPayload: next };
}

export function applyDraftDeleteEntries(kind, payload, uids = []) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '草稿数据无效' };
    const idSet = new Set((Array.isArray(uids) ? uids : []).map((u) => String(u ?? '').trim()).filter(Boolean));
    if (idSet.size === 0) return { ok: false, error: '未选择要删除的条目' };
    const ambiguous = ambiguousDraftIdentifierError(kind, payload, [...idSet]);
    if (ambiguous) return { ok: false, error: ambiguous };

    if (kind === 'preset') {
        const next = clonePresetForStructuralMutation(payload);
        const orig = Array.isArray(payload.prompts) ? payload.prompts : [];
        let deletedCount = 0;
        next.prompts = orig.filter((p) => {
            const id = String(p?.identifier ?? '').trim();
            if (id && idSet.has(id)) {
                deletedCount += 1;
                return false;
            }
            return true;
        });
        if (Array.isArray(payload.prompt_order)) {
            next.prompt_order = payload.prompt_order.map((b) => {
                if (!b || !Array.isArray(b.order)) return b;
                const filteredOrder = b.order.filter((o) => !idSet.has(String(o?.identifier ?? '').trim()));
                if (deletedCount === 0 && filteredOrder.length < b.order.length) {
                    deletedCount = b.order.length - filteredOrder.length;
                }
                return filteredOrder.length === b.order.length ? b : { ...b, order: filteredOrder };
            });
        }
        if (deletedCount === 0) return { ok: false, error: '未在预设中找到要删除的条目' };
        const holders = findAuthoritativePresetGroupHolders(next);
        for (const { ppg } of holders.thirdParty) removeIdsFromPresetGroupCollection(ppg, idSet);
        if (holders.own) removeIdsFromPresetGroupCollection(holders.own, idSet);
        for (const cand of holders.topLevelCandidates) removeIdsFromPresetGroupCollection(cand, idSet);
        if (holders.rangeGroups) {
            const oldConfig = discoverPresetPromptGroups('', payload, null);
            const remainingOrder = extractPresetEntriesForStitch(next).map((e) => String(e.uid));
            for (const rg of holders.rangeGroups) {
                if (!rg || rg.mode === 'exclusive') continue;
                const rgId = String(rg.id ?? '').trim();
                const startId = String(rg.startIdentifier ?? rg.startId ?? rg.start ?? '').trim();
                const endId = String(rg.endIdentifier ?? rg.endId ?? rg.end ?? '').trim();
                if (!idSet.has(startId) && !idSet.has(endId)) continue;
                const surviving = remainingOrder.filter((id) => oldConfig?.assignments?.[id] === rgId && !idSet.has(id));
                const nextStart = surviving[0] || '';
                const nextEnd = surviving[surviving.length - 1] || '';
                if ('startIdentifier' in rg || (!('startId' in rg) && !('start' in rg))) rg.startIdentifier = nextStart;
                else if ('startId' in rg) rg.startId = nextStart;
                else rg.start = nextStart;
                if ('endIdentifier' in rg || (!('endId' in rg) && !('end' in rg))) rg.endIdentifier = nextEnd;
                else if ('endId' in rg) rg.endId = nextEnd;
                else rg.end = nextEnd;
            }
        }
        return { ok: true, deletedCount, nextPayload: next };
    }

    if (!payload.entries || typeof payload.entries !== 'object') return { ok: false, error: '世界书数据无效' };
    let deletedCount = 0;
    let nextEntries;
    if (Array.isArray(payload.entries)) {
        nextEntries = [];
        for (let i = 0; i < payload.entries.length; i += 1) {
            const e = payload.entries[i];
            const entryUid = String(e?.uid ?? i);
            if (idSet.has(entryUid)) deletedCount += 1;
            else nextEntries.push(e);
        }
    } else {
        nextEntries = {};
        for (const key of Object.keys(payload.entries)) {
            if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
            const e = payload.entries[key];
            const entryUid = String(e?.uid ?? key);
            if (idSet.has(entryUid)) deletedCount += 1;
            else nextEntries[key] = e;
        }
    }
    if (deletedCount === 0) return { ok: false, error: '未在世界书中找到要删除的条目' };
    return { ok: true, deletedCount, nextPayload: { ...payload, entries: nextEntries } };
}

export function applyDraftBatchReplace(kind, payload, patches = []) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '草稿数据无效' };
    const list = Array.isArray(patches) ? patches : [];
    const preset = kind === 'preset';
    const patchUids = list.map((patch) => String(patch?.uid ?? '').trim()).filter(Boolean);
    const ambiguous = ambiguousDraftIdentifierError(preset ? 'preset' : 'worldbook', payload, patchUids);
    if (ambiguous) return { ok: false, error: ambiguous };
    const next = cloneDraftPayloadShell(payload);
    if (preset) {
        next.prompts = Array.isArray(payload.prompts) ? payload.prompts.slice() : [];
    } else if (Array.isArray(payload.entries)) {
        next.entries = payload.entries.slice();
    } else {
        next.entries = payload.entries && typeof payload.entries === 'object' ? { ...payload.entries } : {};
    }
    const byUid = new Map();
    if (preset) {
        next.prompts.forEach((entry, index) => {
            if (entry && typeof entry === 'object') byUid.set(String(entry.identifier ?? ''), { array: true, key: index, entry });
        });
    } else if (Array.isArray(next.entries)) {
        next.entries.forEach((entry, index) => {
            if (entry && typeof entry === 'object') byUid.set(String(entry.uid ?? index), { array: true, key: index, entry });
        });
    } else {
        for (const [key, entry] of Object.entries(next.entries)) {
            if (entry && typeof entry === 'object') byUid.set(String(entry.uid ?? key), { array: false, key, entry });
        }
    }
    const titleKey = preset ? 'name' : 'comment';
    let changedCount = 0;
    for (const p of list) {
        const loc = byUid.get(String(p?.uid ?? ''));
        if (!loc) continue;
        // WHY: The replacement form supplies title and keys, while native books store comment and key.
        const changes = { content: p.content, [titleKey]: p.title };
        if (!preset && Array.isArray(p.keys)) changes.key = p.keys;
        let changed = false;
        let entryCopy = null;
        for (const [key, value] of Object.entries(changes)) {
            if (value === undefined) continue;
            const old = loc.entry[key];
            if (Array.isArray(value)) {
                if (Array.isArray(old) && old.length === value.length && value.every((item, i) => item === old[i])) continue;
                if (!entryCopy) entryCopy = { ...loc.entry };
                entryCopy[key] = [...value];
            } else {
                const text = String(value);
                if (text === String(old ?? '')) continue;
                if (!entryCopy) entryCopy = { ...loc.entry };
                entryCopy[key] = text;
            }
            changed = true;
        }
        if (changed && entryCopy) {
            if (preset) next.prompts[loc.key] = entryCopy;
            else next.entries[loc.key] = entryCopy;
            loc.entry = entryCopy;
            changedCount += 1;
        }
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

export function inspectStitchConflicts({
    srcKind = 'worldbook',
    srcPayload = null,
    srcItems = [],
    sourceUids = [],
    dstKind = 'worldbook',
    dstPayload = null,
} = {}) {
    const cleanUids = [...new Set((sourceUids || []).map((u) => String(u ?? '').trim()).filter(Boolean))];
    if (cleanUids.length === 0 || !dstPayload || typeof dstPayload !== 'object') {
        return { totalCount: cleanUids.length, conflictCount: 0, exactContentCount: 0, sameTitleCount: 0, nonConflictCount: cleanUids.length, conflicts: [] };
    }
    const rawList = resolveSourceRawListForStitch(srcKind, srcPayload, srcItems, cleanUids);
    const byNormTitle = new Map();
    const byContentHash = new Map();

    const indexTarget = (uid, title, content) => {
        const cleanTitle = String(title ?? '').trim();
        const tKey = normalizeEntryTitleKey(cleanTitle);
        const normContent = normalizeEntryText(content ?? '');
        const hash = normContent ? hashText64(normContent) : '';
        const rec = { uid: String(uid), title: cleanTitle || '(无标题)', normContent };
        if (tKey) {
            if (!byNormTitle.has(tKey)) byNormTitle.set(tKey, []);
            byNormTitle.get(tKey).push(rec);
        }
        if (hash) {
            if (!byContentHash.has(hash)) byContentHash.set(hash, []);
            byContentHash.get(hash).push(rec);
        }
    };

    if (dstKind === 'preset') {
        for (const p of Array.isArray(dstPayload.prompts) ? dstPayload.prompts : []) {
            if (!p || typeof p !== 'object' || p.marker || !p.identifier) continue;
            indexTarget(String(p.identifier), p.name ?? '', p.content ?? '');
        }
    } else {
        for (const [k, e] of Object.entries(buildWorldEntriesKeyMap(dstPayload))) {
            indexTarget(String(e?.uid ?? k), e?.comment ?? e?.title ?? '', e?.content ?? '');
        }
    }

    const conflicts = [];
    let exactContentCount = 0;
    let sameTitleCount = 0;
    for (const src of rawList) {
        const srcUid = String(src?.identifier ?? src?.uid ?? '');
        const srcTitle = String(src?.comment ?? src?.name ?? src?.title ?? '').trim();
        const tKey = normalizeEntryTitleKey(srcTitle);
        const normContent = normalizeEntryText(src?.content ?? '');
        const hash = normContent ? hashText64(normContent) : '';
        const titleHits = tKey ? (byNormTitle.get(tKey) || []) : [];
        const contentHits = hash
            ? (byContentHash.get(hash) || []).filter((item) => item.normContent === normContent)
            : [];
        if (contentHits.length === 0 && titleHits.length === 0) continue;
        const hit = contentHits[0] || titleHits[0];
        const matchType = contentHits.length > 0 && titleHits.length > 0
            ? 'both'
            : (contentHits.length > 0 ? 'content' : 'title');
        if (contentHits.length > 0) exactContentCount += 1;
        if (titleHits.length > 0) sameTitleCount += 1;
        conflicts.push({
            sourceUid: srcUid,
            title: srcTitle || '(无标题)',
            matchType,
            targetUid: hit.uid,
            targetTitle: hit.title,
        });
    }

    return {
        totalCount: rawList.length,
        conflictCount: conflicts.length,
        exactContentCount,
        sameTitleCount,
        nonConflictCount: Math.max(0, rawList.length - conflicts.length),
        conflicts,
    };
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
    dropGroupId = '',
    contentOverrides = null,
    mergeRegexScripts = [],
} = {}) {
    if (!dstPayload || typeof dstPayload !== 'object') return { ok: false, error: '目标数据无效' };
    const cleanUids = [...new Set((sourceUids || []).map((u) => String(u ?? '').trim()).filter(Boolean))];
    if (cleanUids.length === 0) return { ok: false, error: '未选择源条目' };
    if (srcKind === 'preset' || srcKind === 'worldbook') {
        const ambiguousSource = ambiguousDraftIdentifierError(srcKind, srcPayload, cleanUids);
        if (ambiguousSource) return { ok: false, error: ambiguousSource };
    }

    const resolvedRawList = resolveSourceRawListForStitch(srcKind, srcPayload, srcItems, cleanUids);
    if (resolvedRawList.length === 0) return { ok: false, error: '未找到所选来源条目' };
    const rawList = contentOverrides instanceof Map && contentOverrides.size > 0
        ? resolvedRawList.map((src) => {
            const key = String(src?.identifier ?? src?.uid ?? '');
            if (!contentOverrides.has(key)) return src;
            return { ...src, content: contentOverrides.get(key) };
        })
        : resolvedRawList;
    const enableSingleFavorite = srcKind === 'favorites' && cleanUids.length === 1;

    const nextDst = cloneDraftPayloadShell(dstPayload);
    if (dstKind === 'worldbook') {
        const ambiguousTarget = ambiguousDraftIdentifierError('worldbook', dstPayload);
        if (ambiguousTarget) return { ok: false, error: ambiguousTarget };
        let wbInputs = rawList.map((src) => {
            if (srcKind === 'worldbook' || src.comment !== undefined) return src;
            if (srcKind === 'favorites' && src.sourceKind !== 'preset') {
                return createNewRawWorldEntry({}, {
                    comment: src.title || '',
                    key: src.keys || [],
                    keysecondary: src.secondaryKeys || [],
                    content: src.content || '',
                    constant: src.constant !== undefined ? src.constant : true,
                    disable: Boolean(src.disabled),
                    position: src.position,
                    depth: src.depth,
                    order: src.order,
                    role: src.role !== undefined
                        ? (Number.isFinite(Number(src.role)) ? Number(src.role) : presetRoleToWorldbookRole(src.role))
                        : undefined,
                });
            }
            return mapPresetPromptToWorldbookEntry(src, { enabled: src.enabled !== undefined ? src.enabled : !src.disabled });
        });
        if (enableSingleFavorite) {
            wbInputs = wbInputs.map((input) => (input && typeof input === 'object' ? { ...input, disable: false } : input));
        }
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

    let presetInputs = rawList.map((src) => {
        if (srcKind === 'preset' || (srcKind === 'favorites' && src.sourceKind === 'preset')) return src;
        if (srcKind === 'favorites') {
            const m = mapWorldbookEntryToPresetPrompt({
                comment: src.title || '',
                content: src.content || '',
                disable: Boolean(src.disabled),
                position: src.position,
                depth: src.depth,
                order: src.order,
                role: src.role,
            }, {});
            return { ...m.prompt, enabled: m.enabled };
        }
        const m = mapWorldbookEntryToPresetPrompt(src, {});
        return { ...m.prompt, enabled: m.enabled };
    });
    const ambiguousTarget = ambiguousDraftIdentifierError('preset', dstPayload);
    if (ambiguousTarget) return { ok: false, error: ambiguousTarget };
    if (enableSingleFavorite) {
        presetInputs = presetInputs.map((input) => (input && typeof input === 'object' ? { ...input, enabled: true } : input));
    }
    const cleanDropGroupId = String(dropGroupId ?? '').trim();
    const { insertBeforeUid: resolvedBefore, insertAfterUid: resolvedAfter } = cleanDropGroupId
        ? computePresetGroupInsertionAnchor(nextDst, cleanDropGroupId, insertBeforeUid)
        : { insertBeforeUid, insertAfterUid: null };
    const plan = planPresetPromptStitchIntoTarget(presetInputs, nextDst, {
        skipIdentical,
        conflictMode,
        insertBeforeUid: resolvedBefore,
        insertAfterUid: resolvedAfter,
        sourceKind: 'preset',
    });
    if (plan.summary.changedCount === 0) {
        return { ok: true, nextPayload: nextDst, summary: plan.summary, addedKeys: [] };
    }
    if (cleanDropGroupId && cleanDropGroupId !== '__ungrouped__' && Array.isArray(plan.addedIdentifiers) && plan.addedIdentifiers.length > 0) {
        let prevAnchor = resolvedAfter;
        for (let i = 0; i < plan.addedIdentifiers.length; i += 1) {
            const newId = String(plan.addedIdentifiers[i].identifier);
            assignPromptToPresetGroup(plan.nextPresetData, newId, cleanDropGroupId, {
                insertBeforeId: i === 0 ? resolvedBefore : null,
                insertAfterId: prevAnchor,
                createIfMissing: false,
            });
            prevAnchor = newId;
        }
    }
    let regexAddedCount = 0;
    if (Array.isArray(mergeRegexScripts) && mergeRegexScripts.length > 0) {
        if (!plan.nextPresetData.extensions || typeof plan.nextPresetData.extensions !== 'object' || Array.isArray(plan.nextPresetData.extensions)) {
            plan.nextPresetData.extensions = {};
        }
        if (!Array.isArray(plan.nextPresetData.extensions.regex_scripts)) {
            plan.nextPresetData.extensions.regex_scripts = [];
        }
        const targetScripts = plan.nextPresetData.extensions.regex_scripts;
        const existingIds = new Set(targetScripts.map((r) => String(r?.id ?? '').trim()).filter(Boolean));
        const existingFinds = new Set(targetScripts.map((r) => String(r?.findRegex ?? '').trim()).filter(Boolean));
        for (const item of mergeRegexScripts) {
            const rawScript = item?.raw && typeof item.raw === 'object' ? item.raw : item;
            if (!rawScript || typeof rawScript !== 'object') continue;
            const rid = String(rawScript.id ?? '').trim();
            const rfind = String(rawScript.findRegex ?? '').trim();
            if (!rfind || (rid && existingIds.has(rid)) || existingFinds.has(rfind)) continue;
            targetScripts.push(deepClone(rawScript));
            if (rid) existingIds.add(rid);
            existingFinds.add(rfind);
            regexAddedCount += 1;
        }
    }
    return {
        ok: true,
        nextPayload: plan.nextPresetData,
        summary: { ...plan.summary, regexAddedCount },
        addedKeys: plan.addedIdentifiers.map(({ identifier }) => String(identifier)),
        regexAddedCount,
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
    if (srcKind === 'preset' || srcKind === 'worldbook') {
        const ambiguousSource = ambiguousDraftIdentifierError(srcKind, srcPayload, cleanPlans.map((p) => String(p.sourceUid)));
        if (ambiguousSource) return { ok: false, error: ambiguousSource };
    }
    const ambiguousTarget = ambiguousDraftIdentifierError(dstKind === 'preset' ? 'preset' : 'worldbook', dstPayload);
    if (ambiguousTarget) return { ok: false, error: ambiguousTarget };

    const rawList = resolveSourceRawListForStitch(srcKind, srcPayload, [], cleanPlans.map((p) => String(p.sourceUid)));
    if (rawList.length === 0) return { ok: false, error: '未找到所选来源条目' };

    const nextDst = cloneDraftPayloadShell(dstPayload);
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
    contentOverrides = null,
    mergeRegexScripts = [],
} = {}) {
    const stitchRes = applyDraftStitchEntries({
        srcKind,
        srcPayload,
        sourceUids,
        dstKind,
        dstPayload,
        skipIdentical,
        conflictMode,
        contentOverrides,
        mergeRegexScripts,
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
        regexAddedCount: stitchRes.regexAddedCount || 0,
    };
}

export function applyDraftCreatePresetGroup(payload, groupName, uids = [], options = {}) {
    const name = String(groupName ?? '').trim();
    if (!payload || !Array.isArray(payload.prompts)) return { ok: false, error: '预设数据无效' };
    if (!name) return { ok: false, error: '分组名不能为空' };
    const next = clonePresetForStructuralMutation(payload);
    const holders = findAuthoritativePresetGroupHolders(next);
    if (!holders.stitchLayout && !holders.thirdParty.length && !holders.own && holders.rangeGroups) {
        const discovered = options.groupConfig || discoverPresetPromptGroups(options.presetName || '', next, options.extensionSettings ?? null);
        editableStitchPresetGroups(next, discovered || { groups: [], assignments: {} });
    }
    const resolved = resolveEditablePresetGroupHolder(next, { ...options, createIfMissing: true });
    const ppg = resolved.ppg;
    if (!Array.isArray(ppg.groups)) ppg.groups = [];
    if (!ppg.prompts || typeof ppg.prompts !== 'object' || Array.isArray(ppg.prompts)) ppg.prompts = {};
    if (ppg.groups.some((g) => String(g?.name ?? '').trim() === name)) {
        return { ok: false, error: `已存在同名预设分组「${name}」` };
    }
    const used = new Set(ppg.groups.map((g, idx) => String(g?.id ?? g?.groupId ?? `pg_${idx}`)));
    let seq = ppg.groups.length + 1;
    let id = `pg_${seq}`;
    while (used.has(id)) { seq += 1; id = `pg_${seq}`; }
    const isThirdParty = resolved.isThirdParty;
    const hasMemberArrays = ppg.groups.some((g) => g && Array.isArray(g.promptIds));
    ppg.groups.push(hasMemberArrays || !isThirdParty
        ? { id, name, enabled: true, promptIds: [] }
        : { id, name, enabled: true });
    const ids = [...new Set((Array.isArray(uids) ? uids : []).map((u) => String(u ?? '').trim()).filter(Boolean))];
    for (const pid of ids) {
        writePresetGroupMemberAssignment(ppg, pid, id, { isThirdParty });
    }
    return { ok: true, groupId: id, assigned: ids.length, nextPayload: next };
}

export function applyDraftRenamePresetGroup(payload, groupId, newName, options = {}) {
    const gid = String(groupId ?? '').trim();
    const name = String(newName ?? '').trim();
    if (!payload || !gid || !name) return { ok: false, error: '分组名或标识无效' };
    const next = clonePresetForStructuralMutation(payload);
    const resolved = resolveEditablePresetGroupHolder(next, options);
    if (resolved?.kind === 'ppg' && Array.isArray(resolved.ppg?.groups)) {
        const groups = resolved.ppg.groups;
        const group = groups.find((g, idx) => String(g?.id ?? g?.groupId ?? `pg_${idx}`).trim() === gid);
        if (!group) return { ok: false, error: '未找到目标预设分组' };
        if (groups.some((g) => g !== group && String(g?.name ?? g?.title ?? '').trim() === name)) {
            return { ok: false, error: `已存在同名预设分组「${name}」` };
        }
        group.name = name;
        group.title = name;
        return { ok: true, groupId: gid, nextPayload: next };
    }
    if (resolved?.kind === 'range') {
        const rg = resolved.rangeGroups.find((r, idx) => String(r?.id ?? `eg_${idx}`).trim() === gid);
        if (!rg) return { ok: false, error: '未找到目标预设分组' };
        if (resolved.rangeGroups.some((r) => r !== rg && String(r?.name ?? r?.title ?? '').trim() === name)) {
            return { ok: false, error: `已存在同名预设分组「${name}」` };
        }
        rg.name = name;
        if ('title' in rg) rg.title = name;
        return { ok: true, groupId: gid, nextPayload: next };
    }
    return { ok: false, error: '未在预设中找到分组配置' };
}

export function getPresetGroupMemberIds(groupConfig, groupId) {
    const gid = String(groupId);
    return Object.keys(groupConfig?.assignments || {}).filter((uid) => groupConfig.assignments[uid] === gid);
}

function removePresetGroup(payload, groupId, { presetName = '', confirmedIds, deleteEntries = false } = {}) {
    const gid = String(groupId ?? '').trim();
    if (!Array.isArray(payload?.prompts) || !gid || gid === '__ungrouped__') {
        return { ok: false, error: '预设或分组标识无效' };
    }
    const { groupConfig } = extractEntriesFromDraftPayload('preset', presetName, payload);
    const group = groupConfig?.groups.find((candidate) => candidate.id === gid);
    if (!group) return { ok: false, error: '未找到目标预设分组' };
    // WHY: Only effective displayed membership is safe to delete. Legacy fields may describe a different group.
    const idSet = new Set(getPresetGroupMemberIds(groupConfig, gid));
    if (deleteEntries) {
        const ambiguous = ambiguousDraftIdentifierError('preset', payload, [...idSet]);
        if (ambiguous) return { ok: false, error: ambiguous };
    }
    if (confirmedIds && (confirmedIds.length !== idSet.size || confirmedIds.some((id) => !idSet.has(id)))) {
        return { ok: false, error: '组内条目已变化，请重新确认' };
    }
    const next = clonePresetForStructuralMutation(payload);
    const holders = findAuthoritativePresetGroupHolders(next);
    if (!holders.stitchLayout && !holders.thirdParty.length && !holders.own && holders.rangeGroups) {
        const rgIdx = holders.rangeGroups.findIndex((r, idx) => String(r?.id ?? `eg_${idx}`).trim() === gid);
        if (rgIdx >= 0) holders.rangeGroups.splice(rgIdx, 1);
    } else {
        const layout = editableStitchPresetGroups(next, groupConfig);
        layout.groups = layout.groups
            .map((candidate, index) => ({ ...candidate, id: String(candidate?.id ?? candidate?.groupId ?? ('pg_' + index)).trim() }))
            .filter((candidate) => candidate.id !== gid);
        removeIdsFromPresetGroupCollection(layout, idSet);
        for (const dictKey of ['prompts', 'assignments']) {
            const dict = layout[dictKey];
            if (!dict || typeof dict !== 'object' || Array.isArray(dict)) continue;
            for (const [pid, assigned] of Object.entries(dict)) {
                const rawVal = typeof assigned === 'object' ? (assigned?.groupId ?? assigned?.group ?? assigned?.id) : assigned;
                if (String(rawVal ?? '').trim() === gid) delete dict[pid];
            }
        }
    }
    if (!deleteEntries) return { ok: true, dissolvedName: group.name, nextPayload: next };
    next.prompts = next.prompts.filter((prompt) => !idSet.has(String(prompt?.identifier ?? '').trim()));
    for (const bucket of Array.isArray(next.prompt_order) ? next.prompt_order : []) {
        if (Array.isArray(bucket?.order)) {
            bucket.order = bucket.order.filter((item) => !idSet.has(String(item?.identifier ?? '').trim()));
        }
    }
    return { ok: true, deletedGroupName: group.name, deletedEntryCount: payload.prompts.length - next.prompts.length, nextPayload: next };
}

export function applyDraftDissolvePresetGroup(payload, groupId, options) {
    return removePresetGroup(payload, groupId, options);
}

export function applyDraftDeletePresetGroupWithEntries(payload, groupId, options) {
    return removePresetGroup(payload, groupId, { ...options, deleteEntries: true });
}

export function applyDraftTogglePresetGroupEnabled(payload, groupId, enabled, options = {}) {
    const gid = String(groupId ?? '').trim();
    if (!payload || !gid || gid === '__ungrouped__') return { ok: false, error: '预设或分组标识无效' };
    const nextOn = Boolean(enabled);
    const next = clonePresetForStructuralMutation(payload);
    const resolved = resolveEditablePresetGroupHolder(next, options);

    let targetGroup = null;
    const memberIds = new Set();
    if (resolved?.kind === 'ppg' && Array.isArray(resolved.ppg?.groups)) {
        const ppg = resolved.ppg;
        targetGroup = ppg.groups.find((g, idx) => String(g?.id ?? g?.groupId ?? `pg_${idx}`).trim() === gid) || null;
        if (!targetGroup) return { ok: false, error: '未找到目标预设分组' };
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
        for (const arrKey of ['promptIds', 'identifiers', 'prompts', 'entries', 'members', 'items', 'ids', 'uids']) {
            const directIds = targetGroup[arrKey];
            if (!Array.isArray(directIds)) continue;
            for (const pid of directIds) {
                const s = String(typeof pid === 'object' ? (pid?.identifier ?? pid?.uid ?? pid?.id ?? '') : (pid ?? '')).trim();
                if (s) memberIds.add(s);
            }
        }
    } else if (resolved?.kind === 'range') {
        targetGroup = resolved.rangeGroups.find((r, idx) => String(r?.id ?? `eg_${idx}`).trim() === gid) || null;
        if (!targetGroup) return { ok: false, error: '未找到目标预设分组' };
        const discovered = discoverPresetPromptGroups(options.presetName || '', next, options.extensionSettings ?? null);
        for (const [pid, assignedGid] of Object.entries(discovered?.assignments || {})) {
            if (assignedGid === gid) memberIds.add(pid);
        }
    } else {
        return { ok: false, error: '未在预设中找到分组配置' };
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
    const next = clonePresetForStructuralMutation(payload);
    const holders = findAuthoritativePresetGroupHolders(next);
    if (!holders.stitchLayout && !holders.thirdParty.length && !holders.own && holders.rangeGroups) {
        if (holders.rangeGroups.length < 2) return { ok: false, error: '未在预设中找到可调序的分组' };
        const byId = new Map(holders.rangeGroups.map((r, idx) => [String(r?.id ?? `eg_${idx}`), r]));
        const nextRanges = [];
        const seen = new Set();
        for (const rawId of orderedGroupIds) {
            const id = String(rawId ?? '').trim();
            if (!id || seen.has(id) || !byId.has(id)) continue;
            seen.add(id);
            nextRanges.push(byId.get(id));
        }
        for (const r of holders.rangeGroups) {
            const id = String(r?.id ?? '');
            if (!seen.has(id)) nextRanges.push(r);
        }
        next.extensions.entryGrouping = nextRanges;
        return { ok: true, nextPayload: next };
    }
    const resolved = groupConfig
        ? { kind: 'ppg', ppg: editableStitchPresetGroups(next, groupConfig) }
        : resolveEditablePresetGroupHolder(next, {});
    const ppg = resolved?.ppg || null;
    if (!ppg || !Array.isArray(ppg.groups) || ppg.groups.length < 2) {
        return { ok: false, error: '未在预设中找到可调序的分组' };
    }
    const byId = new Map(ppg.groups.map((g) => [String(g?.id ?? g?.groupId ?? ''), g]));
    const nextGroups = [];
    const seen = new Set();
    for (const rawId of orderedGroupIds) {
        const id = String(rawId ?? '').trim();
        if (!id || seen.has(id) || !byId.has(id)) continue;
        seen.add(id);
        nextGroups.push(byId.get(id));
    }
    for (const g of ppg.groups) {
        const id = String(g?.id ?? g?.groupId ?? '');
        if (!seen.has(id)) nextGroups.push(g);
    }
    ppg.groups = nextGroups;
    if (holders.own && ppg === holders.own) {
        ppg.stitchLayout = true;
    }
    return { ok: true, nextPayload: next };
}

function editableStitchPresetGroups(payload, groupConfig) {
    const holders = findAuthoritativePresetGroupHolders(payload);
    if (holders.stitchLayout) return holders.stitchLayout;
    if (holders.thirdParty.length > 0) return holders.thirdParty[0].ppg;
    if (holders.own) return holders.own;
    if (!payload.extensions || typeof payload.extensions !== 'object' || Array.isArray(payload.extensions)) payload.extensions = {};
    const rawOwner = payload.extensions.worldbook_organizer;
    const owner = rawOwner && typeof rawOwner === 'object' && !Array.isArray(rawOwner)
        ? rawOwner
        : (payload.extensions.worldbook_organizer = {});
    owner.presetPromptGroups = {
        stitchLayout: true,
        groups: deepClone(groupConfig?.groups || []),
        prompts: { ...(groupConfig?.assignments || {}) },
    };
    return owner.presetPromptGroups;
}

export function applyDraftReorderEntries(kind, name, payload, sourceUids, drop, pending = []) {
    const touchedIds = [...new Set([
        ...(Array.isArray(sourceUids) ? sourceUids : []),
        ...(drop?.targetUid == null ? [] : [drop.targetUid]),
    ].map((uid) => String(uid ?? '').trim()).filter(Boolean))];
    const ambiguous = ambiguousDraftIdentifierError(kind, payload, touchedIds);
    if (ambiguous) return { ok: false, error: ambiguous };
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

    const holdersBefore = findAuthoritativePresetGroupHolders(payload);
    if (
        drop?.targetUid == null
        && !holdersBefore.stitchLayout
        && !holdersBefore.thirdParty.length
        && !holdersBefore.own
        && holdersBefore.rangeGroups
        && plan.targetGroup !== '__ungrouped__'
    ) {
        const anchor = computePresetGroupInsertionAnchor(payload, plan.targetGroup, null, { excludeIds: plan.moved });
        const rg = holdersBefore.rangeGroups.find((r, idx) => String(r?.id ?? `eg_${idx}`).trim() === plan.targetGroup);
        if (rg?.mode === 'exclusive' && anchor.insertBeforeUid) {
            const movedArr = entries.map((e) => String(e.uid)).filter((id) => plan.moved.has(id));
            const remaining = entries.map((e) => String(e.uid)).filter((id) => !plan.moved.has(id));
            const insertIdx = remaining.indexOf(String(anchor.insertBeforeUid));
            if (insertIdx >= 0) {
                remaining.splice(insertIdx, 0, ...movedArr);
                plan.orderedUids = remaining;
                plan.before = String(anchor.insertBeforeUid);
            }
        }
    }

    const next = reorderPresetDraftEntries(payload, plan);
    const holdersAfter = findAuthoritativePresetGroupHolders(next);
    if (!holdersAfter.stitchLayout && !holdersAfter.thirdParty.length && !holdersAfter.own && holdersAfter.rangeGroups) {
        const oldAssignments = groupConfig?.assignments || {};
        syncInclusiveRangeBounds(next, plan.orderedUids, (id) => (
            plan.moved.has(id)
                ? (plan.targetGroup === '__ungrouped__' ? '' : plan.targetGroup)
                : (oldAssignments[id] || '')
        ));
    } else if (plan.groupChanged) {
        const targetHolders = holdersAfter.thirdParty.length > 0 && !holdersAfter.stitchLayout
            ? holdersAfter.thirdParty.map((h) => ({ ppg: h.ppg, isThirdParty: true }))
            : [{ ppg: editableStitchPresetGroups(next, groupConfig), isThirdParty: false }];
        for (const { ppg, isThirdParty } of targetHolders) {
            const orderedMoved = plan.orderedUids.filter((id) => plan.moved.has(id));
            for (const uid of orderedMoved) {
                writePresetGroupMemberAssignment(ppg, uid, plan.targetGroup, {
                    isThirdParty,
                    insertBeforeId: plan.before || null,
                });
            }
        }
    }
    return { ok: true, nextPayload: next };
}

export function applyDraftDuplicateEntry(kind, name, payload, uid, pending = [], patch) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '草稿数据无效' };
    const ambiguous = ambiguousDraftIdentifierError(kind, payload, [uid]);
    if (ambiguous) return { ok: false, error: ambiguous };
    const { entries, groupConfig } = extractEntriesFromDraftPayload(kind, name, payload, pending);
    const index = entries.findIndex((entry) => String(entry.uid) === uid);
    if (index < 0) return { ok: false, error: '未找到要复制的条目' };
    const source = entries[index];
    const ids = entries.map((entry) => String(entry.uid));
    const groupId = groupConfig?.assignments?.[uid];
    const titles = new Set(entries.map((entry) => normalizeEntryTitleKey(entry.title)));

    if (kind === 'worldbook') {
        if (!payload.entries || typeof payload.entries !== 'object') return { ok: false, error: '未找到要复制的条目' };
        const ref = findWorldEntryRef(payload.entries, String(uid));
        if (!ref) return { ok: false, error: '未找到要复制的条目' };
        const effectiveRaw = patch ? mergeEntryPatchOntoRaw(ref.entry, patch) : ref.entry;
        const baseTitle = String(effectiveRaw.comment || source.title);
        titles.add(normalizeEntryTitleKey(baseTitle));
        const title = allocateUniqueCommentTitle(baseTitle, titles);
        const newUid = createNewRawWorldEntry(payload.entries).uid;
        const copy = { ...deepClone(effectiveRaw), uid: newUid, comment: title };
        const nextEntries = Array.isArray(payload.entries) ? payload.entries.slice() : { ...payload.entries };
        if (Array.isArray(nextEntries)) nextEntries.push(copy);
        else nextEntries[newUid] = copy;
        const copyId = String(newUid);
        ids.splice(index + 1, 0, copyId);

        const nextPayload = { ...payload, entries: nextEntries };
        let origEntries = payload.originalData?.entries;
        let origById = null;
        let nextOrigEntries = null;
        if (origEntries && typeof origEntries === 'object') {
            nextOrigEntries = Array.isArray(origEntries) ? origEntries.slice() : { ...origEntries };
            origById = new Map(Object.entries(nextOrigEntries).map(([k, entry]) => [String(entry?.uid ?? entry?.id ?? k), { k, entry }]));
        }
        for (const { key, uid: uKey, displayIndex } of computeReorderedEntries(nextEntries, ids).updates) {
            const raw = nextEntries[key];
            if (raw) {
                const rawExt = raw.extensions && typeof raw.extensions === 'object' && !Array.isArray(raw.extensions) ? raw.extensions : null;
                if (raw.displayIndex !== displayIndex || rawExt?.display_index !== displayIndex) {
                    nextEntries[key] = {
                        ...raw,
                        displayIndex,
                        extensions: { ...(rawExt || {}), display_index: displayIndex },
                    };
                }
            }
            const origHit = origById?.get(uKey);
            if (origHit?.entry && typeof origHit.entry === 'object') {
                const origEntry = origHit.entry;
                const origExt = origEntry.extensions && typeof origEntry.extensions === 'object' && !Array.isArray(origEntry.extensions) ? origEntry.extensions : null;
                const clonedOrig = {
                    ...origEntry,
                    extensions: { ...(origExt || {}), display_index: displayIndex },
                };
                if (Object.hasOwn(origEntry, 'displayIndex')) clonedOrig.displayIndex = displayIndex;
                nextOrigEntries[origHit.k] = clonedOrig;
            }
        }
        if (nextOrigEntries) {
            nextPayload.originalData = { ...payload.originalData, entries: nextOrigEntries };
        }
        return {
            ok: true, uid: copyId, title, nextPayload,
            nextPendingWbAssigns: groupId ? [...pending, { groupId, uids: [copyId] }] : pending,
        };
    }

    const srcPrompts = Array.isArray(payload.prompts) ? payload.prompts : [];
    const rawPrompt = srcPrompts.find((prompt) => String(prompt?.identifier ?? '') === uid);
    if (!rawPrompt) return { ok: false, error: '未找到要复制的条目' };
    let copySource = deepClone(rawPrompt);
    if (patch) {
        const patchedRes = applyPresetPromptPatch({ prompts: [copySource], prompt_order: [] }, uid, patch);
        if (!patchedRes.ok) return patchedRes;
        copySource = patchedRes.nextPresetData.prompts[0];
    }
    const baseTitle = String(copySource.name || source.title);
    titles.add(normalizeEntryTitleKey(baseTitle));
    const title = allocateUniqueCommentTitle(baseTitle, titles);
    const identifiers = new Set(ids);
    const srcBuckets = Array.isArray(payload.prompt_order) ? payload.prompt_order : [];
    for (const bucket of srcBuckets) {
        if (!Array.isArray(bucket?.order)) continue;
        for (const item of bucket.order) identifiers.add(String(item?.identifier ?? ''));
    }
    const copyId = allocateUniquePresetIdentifier(baseTitle, identifiers);
    const rawIndex = srcPrompts.findIndex((prompt) => String(prompt?.identifier ?? '') === uid);
    const copyPrompt = { ...copySource, identifier: copyId, name: title };

    ids.splice(index + 1, 0, copyId);
    const moved = new Set([copyId]);
    const beforeId = ids[index + 2];
    const uidOf = (item) => String(item?.identifier ?? '');

    const tempPrompts = srcPrompts.slice();
    tempPrompts.splice(rawIndex + 1, 0, copyPrompt);
    const nextPrompts = moveBefore(tempPrompts, moved, beforeId, uidOf);

    const next = { ...payload, prompts: nextPrompts };
    if (Array.isArray(payload.prompt_order)) {
        const nextBuckets = payload.prompt_order.map((b) => (b && typeof b === 'object' ? { ...b } : b));
        next.prompt_order = nextBuckets;
        const activeBucket = resolvePresetPromptOrderBucket(next, { createIfMissing: false });
        for (const bucket of nextBuckets) {
            if (!Array.isArray(bucket?.order)) continue;
            const orderList = bucket.order.slice();
            const orderIndex = orderList.findIndex((item) => String(item?.identifier ?? '') === uid);
            // WHY: Preserve enabled state and custom order fields per native preset bucket.
            if (orderIndex >= 0) {
                orderList.splice(orderIndex + 1, 0, { ...deepClone(orderList[orderIndex]), identifier: copyId });
            }
            if (bucket === activeBucket) {
                const rank = new Map(ids.map((id, i) => [id, i]));
                const known = orderList.filter((item) => rank.has(uidOf(item)))
                    .sort((a, b) => rank.get(uidOf(a)) - rank.get(uidOf(b)));
                let kIdx = 0;
                bucket.order = orderList.map((item) => (rank.has(uidOf(item)) ? known[kIdx++] : item));
            } else {
                bucket.order = moveBefore(orderList, moved, beforeId, uidOf);
            }
        }
    }

    // Clone only extensions container when group metadata or stitchEntryOrder needs mutation.
    const needsGroupAssign = Boolean(groupId && groupConfig?.groups?.some((group) => group.id === groupId));
    const currentEntriesOrder = extractPresetEntriesForStitch(next);
    const needsStitchOrder = currentEntriesOrder.some((entry, i) => entry.uid !== ids[i]);
    const hasExistingStitchOrder = Boolean(payload.extensions?.worldbook_organizer && Object.hasOwn(payload.extensions.worldbook_organizer, 'stitchEntryOrder'));
    if (needsGroupAssign || needsStitchOrder || hasExistingStitchOrder) {
        next.extensions = payload.extensions && typeof payload.extensions === 'object' && !Array.isArray(payload.extensions)
            ? deepClone(payload.extensions)
            : {};
        const owner = next.extensions.worldbook_organizer;
        if (owner && typeof owner === 'object') delete owner.stitchEntryOrder;
        if (needsStitchOrder) {
            if (!next.extensions.worldbook_organizer || typeof next.extensions.worldbook_organizer !== 'object') {
                next.extensions.worldbook_organizer = {};
            }
            next.extensions.worldbook_organizer.stitchEntryOrder = ids;
        }
        if (needsGroupAssign) {
            const holders = findAuthoritativePresetGroupHolders(next);
            if (!holders.stitchLayout && !holders.thirdParty.length && !holders.own && holders.rangeGroups) {
                syncInclusiveRangeBounds(next, ids, (id) => (id === copyId ? groupId : (groupConfig.assignments?.[id] || '')));
            } else {
                const targetHolders = holders.thirdParty.length > 0 && !holders.stitchLayout
                    ? holders.thirdParty.map((h) => ({ ppg: h.ppg, isThirdParty: true }))
                    : [{ ppg: editableStitchPresetGroups(next, groupConfig), isThirdParty: false }];
                for (const { ppg, isThirdParty } of targetHolders) {
                    writePresetGroupMemberAssignment(ppg, copyId, groupId, { isThirdParty, insertAfterId: uid });
                }
            }
        }
    }

    return { ok: true, uid: copyId, title, nextPayload: next };
}
