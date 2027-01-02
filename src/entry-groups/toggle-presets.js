const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const TOGGLE_PRESET_MODES = Object.freeze({
    FULL: 'full',
    PARTIAL: 'partial',
});

export const MAX_ENTRY_NAME_SUMMARY_LEN = 32;
export const MAX_ENTRY_NAMES_COUNT = 200;

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;

function normalizeKey(value) {
    const key = typeof value === 'string' ? value.trim()
        : Number.isSafeInteger(value) && value >= 0 ? String(value) : '';
    return key && !UNSAFE_KEYS.has(key) ? key : '';
}

export function normalizePresetMode(raw) {
    return raw === TOGGLE_PRESET_MODES.PARTIAL ? TOGGLE_PRESET_MODES.PARTIAL : TOGGLE_PRESET_MODES.FULL;
}

export function normalizeEntryNameSummary(raw) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';
    if (cleaned.length <= MAX_ENTRY_NAME_SUMMARY_LEN) return cleaned;
    return `${cleaned.slice(0, MAX_ENTRY_NAME_SUMMARY_LEN - 1).trimEnd()}…`;
}

/**
 * Extract only a minimal display label from an entry summary.
 * Strictly never reads `entry.content` or any body text.
 */
export function extractEntryNameSummary(entry) {
    if (!isRecord(entry)) return '';
    for (const field of ['rawComment', 'comment', 'title']) {
        const val = own(entry, field);
        if (typeof val === 'string') {
            const summary = normalizeEntryNameSummary(val);
            if (summary) return summary;
        }
    }
    const keys = own(entry, 'keys');
    if (Array.isArray(keys)) {
        for (const key of keys) {
            if (typeof key === 'string') {
                const summary = normalizeEntryNameSummary(key);
                if (summary) return summary;
            }
        }
    }
    return '';
}

function normalizeStates(raw) {
    const states = {};
    for (const [key, disabled] of isRecord(raw) ? Object.entries(raw) : []) {
        const uid = normalizeKey(key);
        if (uid && typeof disabled === 'boolean' && !Object.hasOwn(states, uid)) states[uid] = disabled;
    }
    return states;
}

function normalizeEntryNames(raw, states) {
    const names = {};
    if (!isRecord(raw) || !isRecord(states)) return names;
    let count = 0;
    for (const [key, rawLabel] of Object.entries(raw)) {
        if (count >= MAX_ENTRY_NAMES_COUNT) break;
        const uid = normalizeKey(key);
        if (!uid || !Object.hasOwn(states, uid) || Object.hasOwn(names, uid)) continue;
        const summary = normalizeEntryNameSummary(rawLabel);
        if (!summary) continue;
        names[uid] = summary;
        count += 1;
    }
    return names;
}

function normalizePreset(raw) {
    const rawId = own(raw, 'id');
    const rawName = own(raw, 'name');
    const id = typeof rawId === 'string' ? normalizeKey(rawId) : '';
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!id || !name) return null;
    const states = normalizeStates(own(raw, 'states'));
    const mode = normalizePresetMode(own(raw, 'mode'));
    const entryNames = normalizeEntryNames(own(raw, 'entryNames'), states);
    const out = { id, name, mode, states };
    if (Object.keys(entryNames).length > 0) out.entryNames = entryNames;
    return out;
}

// Accept entry summaries only; no worldbook body, author greeting or chat data is read.
function collectActionableEntries(entries) {
    const byUid = new Map();
    const duplicateUids = new Set();
    for (const entry of Array.isArray(entries) ? entries : []) {
        if (own(entry, 'isPureBanner') === true) continue;
        const uid = normalizeKey(own(entry, 'uid'));
        const disabled = own(entry, 'disabled');
        if (!uid || typeof disabled !== 'boolean') continue;
        if (byUid.has(uid)) {
            duplicateUids.add(uid);
            continue;
        }
        byUid.set(uid, {
            uid,
            disabled,
            name: extractEntryNameSummary(entry),
        });
    }
    return { byUid, duplicateUids };
}

/** Return detached user presets, keeping the first valid occurrence of each ID. */
export function normalizeTogglePresets(raw) {
    const presets = [];
    const seen = new Set();
    for (const value of Array.isArray(raw) ? raw : []) {
        const preset = normalizePreset(value);
        if (!preset || seen.has(preset.id)) continue;
        seen.add(preset.id);
        presets.push(preset);
    }
    return presets;
}

/**
 * Capture switch states (plus optional minimal `entryNames` summaries).
 * Supports both `full` (default) and `partial` (subset via `includeUids`).
 * Invalid metadata returns null; empty snapshots are valid.
 */
export function captureTogglePreset(id, name, entries, {
    mode = TOGGLE_PRESET_MODES.FULL,
    includeUids = null,
    includeEntryNames = true,
} = {}) {
    const normalizedMode = normalizePresetMode(mode);
    const { byUid } = collectActionableEntries(entries);
    let allowed = null;
    if (includeUids !== null && includeUids !== undefined) {
        allowed = new Set();
        for (const rawUid of includeUids) {
            const uid = normalizeKey(rawUid);
            if (uid) allowed.add(uid);
        }
    }
    const states = {};
    const entryNames = {};
    let nameCount = 0;
    for (const [uid, info] of byUid.entries()) {
        if (allowed && !allowed.has(uid)) continue;
        states[uid] = info.disabled;
        if (includeEntryNames && info.name && nameCount < MAX_ENTRY_NAMES_COUNT) {
            entryNames[uid] = info.name;
            nameCount += 1;
        }
    }
    return normalizePreset({ id, name, mode: normalizedMode, states, entryNames });
}

/**
 * Strictly validate UID matching before applying a preset.
 * Rejects writes when:
 * - target worldbook has duplicate UIDs for any recorded preset UID (`uid-duplicate`);
 * - preset records UIDs but none exist in the target worldbook (`uid-mismatch`);
 * - a recorded UID has a stored `entryNames` summary that disagrees with the live entry's summary (`uid-name-mismatch`).
 * Unrecorded entries in the target worldbook are never touched in either `full` or `partial` mode.
 */
export function validateTogglePresetMatch(entries, preset) {
    const saved = normalizeStates(own(preset, 'states'));
    const savedNames = normalizeEntryNames(own(preset, 'entryNames'), saved);
    const mode = normalizePresetMode(own(preset, 'mode'));
    const recordedUids = Object.keys(saved);
    const { byUid, duplicateUids } = collectActionableEntries(entries);

    const matchedUids = [];
    const missingUids = [];
    const mismatchedNames = [];
    const conflictingDuplicates = [];

    for (const uid of recordedUids) {
        if (duplicateUids.has(uid)) conflictingDuplicates.push(uid);
        if (!byUid.has(uid)) {
            missingUids.push(uid);
            continue;
        }
        matchedUids.push(uid);
        const expected = Object.hasOwn(savedNames, uid) ? savedNames[uid] : '';
        const actual = byUid.get(uid)?.name || '';
        if (expected && actual && expected !== actual) {
            mismatchedNames.push({ uid, expected, actual });
        }
    }

    let untouchedCount = 0;
    for (const uid of byUid.keys()) {
        if (!Object.hasOwn(saved, uid)) untouchedCount += 1;
    }

    if (conflictingDuplicates.length > 0) {
        return {
            ok: false,
            reason: 'uid-duplicate',
            error: `目标世界书存在重复条目 UID（#${conflictingDuplicates[0]}），已拒绝写入`,
            mode,
            recordedCount: recordedUids.length,
            matchedUids,
            missingUids,
            mismatchedNames,
            duplicateUids: conflictingDuplicates,
            untouchedCount,
        };
    }

    if (recordedUids.length > 0 && matchedUids.length === 0) {
        return {
            ok: false,
            reason: 'uid-mismatch',
            error: '当前世界书不含该方案记录的任何条目 UID，已拒绝写入',
            mode,
            recordedCount: recordedUids.length,
            matchedUids,
            missingUids,
            mismatchedNames,
            duplicateUids: conflictingDuplicates,
            untouchedCount,
        };
    }

    if (mismatchedNames.length > 0) {
        const first = mismatchedNames[0];
        return {
            ok: false,
            reason: 'uid-name-mismatch',
            error: `条目 #${first.uid} 摘要不匹配（方案记录「${first.expected}」，当前为「${first.actual}」），已拒绝写入`,
            mode,
            recordedCount: recordedUids.length,
            matchedUids,
            missingUids,
            mismatchedNames,
            duplicateUids: conflictingDuplicates,
            untouchedCount,
        };
    }

    return {
        ok: true,
        reason: '',
        error: '',
        mode,
        recordedCount: recordedUids.length,
        matchedUids,
        missingUids,
        mismatchedNames,
        duplicateUids: conflictingDuplicates,
        untouchedCount,
    };
}

/**
 * Evaluate UID validation, raw diff plan, optional write-plan filter (e.g. DB read-only guard),
 * and compute `diffCount` strictly from the filtered actual write plan.
 */
export function buildFilteredTogglePresetPlan(entries, preset, { filterPlan = null } = {}) {
    const validation = validateTogglePresetMatch(entries, preset);
    if (!validation.ok) {
        return {
            ...validation,
            plan: new Map(),
            rawDiffCount: 0,
            diffCount: 0,
            enabledCount: 0,
            disabledCount: 0,
            filteredOutCount: 0,
        };
    }

    const saved = normalizeStates(own(preset, 'states'));
    const { byUid } = collectActionableEntries(entries);
    const rawPlan = new Map();
    for (const [uid, info] of byUid.entries()) {
        if (Object.hasOwn(saved, uid) && saved[uid] !== info.disabled) {
            rawPlan.set(uid, saved[uid]);
        }
    }

    const filteredRaw = typeof filterPlan === 'function' ? filterPlan(new Map(rawPlan), entries) : rawPlan;
    const plan = new Map();
    if (filteredRaw instanceof Map) {
        for (const [uid, nextDisabled] of filteredRaw.entries()) {
            if (rawPlan.has(uid) && typeof nextDisabled === 'boolean') {
                plan.set(uid, nextDisabled);
            }
        }
    }

    let enabledCount = 0;
    let disabledCount = 0;
    for (const nextDisabled of plan.values()) {
        if (nextDisabled) disabledCount += 1;
        else enabledCount += 1;
    }

    return {
        ...validation,
        plan,
        rawDiffCount: rawPlan.size,
        diffCount: plan.size,
        enabledCount,
        disabledCount,
        filteredOutCount: Math.max(0, rawPlan.size - plan.size),
    };
}

/**
 * Explicit user choices override current switches; unrecorded entries remain untouched.
 * Refuses writes (returns empty Map) whenever UID validation fails.
 */
export function computeTogglePresetPlan(entries, preset, options = {}) {
    return buildFilteredTogglePresetPlan(entries, preset, options).plan;
}

/** Replace in place or append. The caller enforces the fifty-preset creation limit. */
export function upsertTogglePreset(presets, preset) {
    const result = normalizeTogglePresets(presets);
    const candidate = normalizePreset(preset);
    if (!candidate) return result;
    const index = result.findIndex(item => item.id === candidate.id);
    if (index < 0) result.push(candidate);
    else result[index] = candidate;
    return result;
}

/**
 * Compute a deterministic revision fingerprint for a worldbook's actionable switch states.
 * Used to bind singleton preset undo strictly to `target + revision`.
 */
export function computeToggleBookRevision(entries) {
    const { byUid } = collectActionableEntries(entries);
    const pairs = [...byUid.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([uid, info]) => `${uid}=${info.disabled ? 1 : 0}`);
    return `v1:${pairs.length}:${pairs.join(',')}`;
}

/**
 * Singleton preset undo store strictly bound to `{ target, revision }`.
 * Setting a new record replaces any prior preset undo across all worldbooks.
 */
export function createSingletonPresetUndoStore() {
    /** @type {{ target: string, revision: string, presetId: string, presetName: string, reversePlan: Map<string, boolean>, createdAt: number } | null} */
    let current = null;

    const cloneRecord = (rec) => (rec ? {
        target: rec.target,
        revision: rec.revision,
        presetId: rec.presetId,
        presetName: rec.presetName,
        reversePlan: new Map(rec.reversePlan),
        createdAt: rec.createdAt,
    } : null);

    return {
        get() {
            return cloneRecord(current);
        },
        set({ target, revision, presetId = '', presetName = '', reversePlan, createdAt = Date.now() } = {}) {
            const cleanTarget = String(target ?? '').trim();
            const cleanRevision = String(revision ?? '').trim();
            if (!cleanTarget || !cleanRevision || !(reversePlan instanceof Map) || reversePlan.size === 0) {
                current = null;
                return null;
            }
            const cleanPlan = new Map();
            for (const [rawUid, disabled] of reversePlan.entries()) {
                const uid = normalizeKey(rawUid);
                if (uid && typeof disabled === 'boolean') cleanPlan.set(uid, disabled);
            }
            if (cleanPlan.size === 0) {
                current = null;
                return null;
            }
            current = {
                target: cleanTarget,
                revision: cleanRevision,
                presetId: String(presetId ?? '').trim(),
                presetName: String(presetName ?? '').trim(),
                reversePlan: cleanPlan,
                createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
            };
            return cloneRecord(current);
        },
        canUndo({ target, revision } = {}) {
            if (!current) return { ok: false, reason: 'none', record: null };
            const cleanTarget = String(target ?? '').trim();
            const cleanRevision = String(revision ?? '').trim();
            if (!cleanTarget || current.target !== cleanTarget) {
                return { ok: false, reason: 'target-mismatch', record: null };
            }
            if (!cleanRevision || current.revision !== cleanRevision) {
                return { ok: false, reason: 'revision-mismatch', record: null };
            }
            return { ok: true, reason: '', record: cloneRecord(current) };
        },
        consume({ target, revision } = {}) {
            const check = this.canUndo({ target, revision });
            if (!check.ok) return check;
            current = null;
            return check;
        },
        clear(matchTarget = null) {
            if (!current) return;
            if (matchTarget === null || matchTarget === undefined || current.target === String(matchTarget).trim()) {
                current = null;
            }
        },
    };
}
