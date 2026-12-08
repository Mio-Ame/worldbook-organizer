/**
 * Pure core logic for dual-pane alignment and entry stitching.
 */

import { deepClone } from './settings.js';
import { normalizePresetRole } from './core-preset-role.js';
import { hashText64, normalizeEntryText, normalizeEntryTitleKey } from './stitch-text.js';

export { normalizePresetRole } from './core-preset-role.js';
export { hashText64, normalizeEntryText, normalizeEntryTitleKey } from './stitch-text.js';
const WIDE_CHAR_RE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;

/** Display width in "CJK units": a full-width glyph counts 2, everything else 1. */
function charUnits(ch) {
    if (!ch) return 0;
    if (WIDE_CHAR_RE.test(ch)) return 2;
    if (ch === '\t') return 2;
    return 1;
}

function textUnits(text) {
    let total = 0;
    for (const ch of String(text ?? '')) total += charUnits(ch);
    return total;
}

/**
 * Middle-ellipsis for long book / preset names.
 *
 * A trailing `...` eats exactly the part that tells two versions apart (`_v2`, `年下`, `(1)`),
 * so we keep the head prefix and the FULL tail (default 8 chars, clamped 6–10) instead:
 *   `[场景] 撒娇…年下` vs `[场景] 撒娇…年上`
 *
 * @param {string} text
 * @param {number} [maxUnits=30] budget in CJK units (full-width glyph = 2)
 * @param {{tailChars?: number, minUnits?: number}} [opts]
 * @returns {string}
 */
export function middleEllipsis(text, maxUnits = 30, { tailChars = 8, minUnits = 8 } = {}) {
    const s = String(text ?? '');
    if (!s) return '';
    const budget = Math.max(minUnits, Number(maxUnits) || 0);
    if (textUnits(s) <= budget) return s;
    const chars = [...s];
    const tailCount = Math.max(6, Math.min(10, Number(tailChars) || 8));
    if (chars.length <= tailCount + 1) return s;

    let tail = '';
    let tailUsed = 0;
    for (let i = chars.length - 1; i >= 0 && tail.length < tailCount; i -= 1) {
        tail = chars[i] + tail;
        tailUsed += charUnits(chars[i]);
    }
    const headBudget = Math.max(0, budget - tailUsed - 1);
    let head = '';
    let headUsed = 0;
    for (const ch of chars) {
        const w = charUnits(ch);
        if (headUsed + w > headBudget) break;
        head += ch;
        headUsed += w;
    }
    if (!head) return `…${tail}`;
    return `${head}…${tail}`;
}

/**
 * Align entries of two worldbooks for dual-pane comparison and stitching.
 * Each input entry should have { uid, title, keys, content, disabled, constant, position, depth, order }.
 */
export function alignWorldbookEntriesForStitch(entriesA = [], entriesB = [], { contentA, contentB } = {}) {
    const normalizeDisabled = (e) => {
        if (e?.disabled !== undefined) return Boolean(e.disabled);
        if (e?.disable !== undefined) return Boolean(e.disable);
        if (e?.enabled !== undefined) return !e.enabled;
        return false;
    };

    const prepare = (entries, contentInfo) => (entries || []).map((entry, idx) => {
        const content = String(entry?.content ?? '');
        const prepared = contentInfo?.get(content);
        const normalized = prepared?.normalized ?? normalizeEntryText(content);
        return {
            ...entry,
            uid: String(entry?.uid ?? idx),
            disabled: normalizeDisabled(entry),
            title: String(entry?.title ?? entry?.comment ?? '').trim() || '(无标题)',
            _normTitle: normalizeEntryTitleKey(entry?.title ?? entry?.comment ?? ''),
            _normContent: normalized,
            _contentHash: prepared?.hash ?? hashText64(normalized),
        };
    });
    const listA = prepare(entriesA, contentA);
    const listB = prepare(entriesB, contentB);

    const matchedA = new Map(); // idxA -> { idxB, status, titleDiffers }
    const matchedB = new Map(); // idxB -> { idxA, status, titleDiffers }

    const bByTitle = new Map();
    const bByContentHash = new Map();
    for (let j = 0; j < listB.length; j += 1) {
        const b = listB[j];
        if (b._normTitle) {
            if (!bByTitle.has(b._normTitle)) bByTitle.set(b._normTitle, []);
            bByTitle.get(b._normTitle).push(j);
        }
        if (b._normContent) {
            if (!bByContentHash.has(b._contentHash)) bByContentHash.set(b._contentHash, []);
            bByContentHash.get(b._contentHash).push(j);
        }
    }

    // Pass 1: exact same normalized title + exact same normalized content
    for (let i = 0; i < listA.length; i += 1) {
        const a = listA[i];
        if (!a._normTitle) continue;
        const candidates = bByTitle.get(a._normTitle);
        if (!candidates) continue;
        for (const j of candidates) {
            if (matchedB.has(j)) continue;
            if (a._normContent === listB[j]._normContent) {
                matchedA.set(i, { idxB: j, status: 'same', titleDiffers: false });
                matchedB.set(j, { idxA: i, status: 'same', titleDiffers: false });
                break;
            }
        }
    }

    // Pass 2: exact same normalized title with different content -> modified
    for (let i = 0; i < listA.length; i += 1) {
        if (matchedA.has(i)) continue;
        const a = listA[i];
        if (!a._normTitle) continue;
        const candidates = bByTitle.get(a._normTitle);
        if (!candidates) continue;
        for (const j of candidates) {
            if (matchedB.has(j)) continue;
            matchedA.set(i, { idxB: j, status: 'modified', titleDiffers: false });
            matchedB.set(j, { idxA: i, status: 'modified', titleDiffers: false });
            break;
        }
    }

    // Pass 3: exact same non-empty content even if title differs -> same (titleDiffers: true)
    for (let i = 0; i < listA.length; i += 1) {
        if (matchedA.has(i)) continue;
        const a = listA[i];
        if (!a._normContent) continue;
        const candidates = bByContentHash.get(a._contentHash);
        if (!candidates) continue;
        for (const j of candidates) {
            if (matchedB.has(j)) continue;
            const b = listB[j];
            if (b._normContent && a._normContent === b._normContent) {
                matchedA.set(i, { idxB: j, status: 'same', titleDiffers: a._normTitle !== b._normTitle });
                matchedB.set(j, { idxA: i, status: 'same', titleDiffers: a._normTitle !== b._normTitle });
                break;
            }
        }
    }

    let sameCount = 0;
    let modifiedCount = 0;
    let onlyLeftCount = 0;
    let onlyRightCount = 0;

    const stripInternal = (item, match, counterpartList) => {
        const { _normTitle, _normContent, _contentHash, ...rest } = item;
        if (!match) {
            return { ...rest, stitchStatus: 'only', counterpartUid: null, titleDiffers: false };
        }
        const other = counterpartList[match.idxB ?? match.idxA];
        return {
            ...rest,
            stitchStatus: match.status,
            counterpartUid: other ? other.uid : null,
            titleDiffers: Boolean(match.titleDiffers),
        };
    };

    const leftItems = listA.map((item, i) => {
        const m = matchedA.get(i) || null;
        if (!m) onlyLeftCount += 1;
        else if (m.status === 'same') sameCount += 1;
        else if (m.status === 'modified') modifiedCount += 1;
        return stripInternal(item, m, listB);
    });

    const rightItems = listB.map((item, j) => {
        const m = matchedB.get(j) || null;
        if (!m) onlyRightCount += 1;
        return stripInternal(item, m, listA);
    });

    return {
        leftItems,
        rightItems,
        summary: {
            totalLeft: leftItems.length,
            totalRight: rightItems.length,
            same: sameCount,
            modified: modifiedCount,
            onlyLeft: onlyLeftCount,
            onlyRight: onlyRightCount,
        },
    };
}

function allocateNextNumericUid(entriesObj) {
    let maxUid = -1;
    for (const [k, v] of Object.entries(entriesObj || {})) {
        const n1 = Number(k);
        const n2 = Number(v?.uid);
        if (Number.isInteger(n1) && n1 > maxUid) maxUid = n1;
        if (Number.isInteger(n2) && n2 > maxUid) maxUid = n2;
    }
    return maxUid + 1;
}

export function allocateUniqueCommentTitle(baseTitle, existingTitleKeys) {
    const clean = String(baseTitle ?? '').trim();
    if (!clean) return '';
    if (!existingTitleKeys.has(normalizeEntryTitleKey(clean))) {
        existingTitleKeys.add(normalizeEntryTitleKey(clean));
        return clean;
    }
    let idx = 1;
    while (idx < 9999) {
        const candidate = `${clean} (${idx})`;
        const key = normalizeEntryTitleKey(candidate);
        if (!existingTitleKeys.has(key)) {
            existingTitleKeys.add(key);
            return candidate;
        }
        idx += 1;
    }
    return `${clean} (${Date.now()})`;
}

/**
 * Pure planner for stitching selected raw source entries into a target worldbook's `entries` map.
 * Never mutates inputs; returns the new `entries` map plus an exact undo ledger.
 *
 * @param {Array<Record<string, any>>} sourceRawEntries
 * @param {Record<string, any>} targetEntriesObj
 * @param {{ skipIdentical?: boolean, conflictMode?: 'copy' | 'overwrite' }} [options]
 */
export function planEntryStitchIntoTarget(
    sourceRawEntries = [],
    targetEntriesObj = {},
    { skipIdentical = true, conflictMode = 'copy', insertBeforeUid = null } = {},
) {
    const nextEntriesObj = {};
    if (targetEntriesObj && typeof targetEntriesObj === 'object') {
        for (const [k, v] of Object.entries(targetEntriesObj)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            if (v && typeof v === 'object') {
                nextEntriesObj[k] = deepClone(v);
            }
        }
    }

    const existingTitleKeys = new Set();
    const targetByTitle = new Map(); // normTitle -> Array<entryKey>
    const targetContentHashes = new Map(); // contentHash -> Array<entryKey>

    const indexTargetEntry = (entryKey, entry) => {
        const tKey = normalizeEntryTitleKey(entry?.comment ?? entry?.title ?? '');
        if (tKey) {
            existingTitleKeys.add(tKey);
            if (!targetByTitle.has(tKey)) targetByTitle.set(tKey, []);
            targetByTitle.get(tKey).push(entryKey);
        }
        const normContent = normalizeEntryText(entry?.content ?? '');
        if (normContent) {
            const h = hashText64(normContent);
            if (!targetContentHashes.has(h)) targetContentHashes.set(h, []);
            targetContentHashes.get(h).push(entryKey);
        }
    };

    for (const [k, v] of Object.entries(nextEntriesObj)) {
        indexTargetEntry(k, v);
    }

    const addedUids = [];
    const overwritten = [];
    const skipped = [];

    for (const src of sourceRawEntries || []) {
        if (!src || typeof src !== 'object') continue;
        const srcUid = String(src.uid ?? '');
        const srcTitle = String(src.comment ?? src.title ?? '').trim();
        const srcTitleKey = normalizeEntryTitleKey(srcTitle);
        const srcNormContent = normalizeEntryText(src.content ?? '');
        const srcContentHash = srcNormContent ? hashText64(srcNormContent) : '';

        // 1. Check identical content skip
        if (skipIdentical && srcContentHash && targetContentHashes.has(srcContentHash)) {
            const candidates = targetContentHashes.get(srcContentHash);
            const exactMatchKey = candidates.find((k) => {
                const targetEntry = nextEntriesObj[k];
                return targetEntry && normalizeEntryText(targetEntry.content ?? '') === srcNormContent;
            });
            if (exactMatchKey !== undefined) {
                skipped.push({
                    sourceUid: srcUid,
                    title: srcTitle || '(无标题)',
                    reason: '目标书已存在完全相同正文',
                });
                continue;
            }
        }

        // 2. Check same-title overwrite when conflictMode === 'overwrite'
        const sameTitleKeys = srcTitleKey ? (targetByTitle.get(srcTitleKey) || []) : [];
        if (conflictMode === 'overwrite' && sameTitleKeys.length === 1) {
            const targetKey = sameTitleKeys[0];
            const prev = nextEntriesObj[targetKey];
            const targetUidNum = Number.isFinite(Number(prev?.uid)) ? Number(prev.uid) : targetKey;
            const cloned = deepClone(src);
            cloned.uid = targetUidNum;
            overwritten.push({
                entryKey: targetKey,
                uid: String(targetUidNum),
                title: srcTitle || '(无标题)',
                previousRaw: deepClone(prev),
            });
            nextEntriesObj[targetKey] = cloned;
            if (srcContentHash) {
                if (!targetContentHashes.has(srcContentHash)) targetContentHashes.set(srcContentHash, []);
                targetContentHashes.get(srcContentHash).push(targetKey);
            }
            continue;
        }

        // 3. Append as a new entry (with numbered title suffix if title collides)
        const nextUid = allocateNextNumericUid(nextEntriesObj);
        const uidKey = String(nextUid);
        const cloned = deepClone(src);
        cloned.uid = nextUid;
        if (srcTitle) {
            cloned.comment = allocateUniqueCommentTitle(srcTitle, existingTitleKeys);
        }
        nextEntriesObj[uidKey] = cloned;
        indexTargetEntry(uidKey, cloned);
        addedUids.push({
            entryKey: uidKey,
            uid: uidKey,
            sourceUid: srcUid,
            title: String(cloned.comment || srcTitle || '(无标题)'),
        });
    }

    // Reindex displayIndex when new entries were inserted so dropped entries land at the exact drop slot
    const previousDisplayIndices = {};
    if (addedUids.length > 0) {
        const addedKeySet = new Set(addedUids.map((x) => x.entryKey));
        const existingKeys = Object.keys(nextEntriesObj).filter((k) => !addedKeySet.has(k));
        for (const k of existingKeys) {
            previousDisplayIndices[k] = nextEntriesObj[k]?.displayIndex;
        }
        existingKeys.sort((a, b) => {
            const da = Number(nextEntriesObj[a]?.displayIndex);
            const db = Number(nextEntriesObj[b]?.displayIndex);
            const hasA = Number.isFinite(da);
            const hasB = Number.isFinite(db);
            if (hasA && hasB && da !== db) return da - db;
            if (hasA !== hasB) return hasA ? -1 : 1;
            return Number(nextEntriesObj[a]?.uid ?? a) - Number(nextEntriesObj[b]?.uid ?? b);
        });
        const newKeys = addedUids.map((x) => x.entryKey);
        const beforeStr = insertBeforeUid !== null && insertBeforeUid !== undefined ? String(insertBeforeUid) : '';
        const insertPos = beforeStr
            ? existingKeys.findIndex((k) => String(nextEntriesObj[k]?.uid ?? k) === beforeStr || k === beforeStr)
            : -1;
        const finalOrder = insertPos >= 0
            ? [...existingKeys.slice(0, insertPos), ...newKeys, ...existingKeys.slice(insertPos)]
            : [...existingKeys, ...newKeys];
        finalOrder.forEach((k, idx) => {
            if (nextEntriesObj[k]) nextEntriesObj[k].displayIndex = idx;
        });
    }

    return {
        nextEntriesObj,
        addedUids,
        overwritten,
        skipped,
        previousDisplayIndices,
        summary: {
            addedCount: addedUids.length,
            overwrittenCount: overwritten.length,
            skippedCount: skipped.length,
            changedCount: addedUids.length + overwritten.length,
        },
    };
}

// ============================================================================
// SillyTavern / TauriTavern OpenAI Preset normalization & WB <-> Preset mapping
// ============================================================================

const PRESET_DEFAULT_CHAR_ID = 100001;

export function presetRoleToWorldbookRole(role) {
    const r = normalizePresetRole(role);
    if (r === 'user') return 1;
    if (r === 'assistant') return 2;
    return 0;
}

/**
 * Locate the active global prompt_order bucket (preferring character_id 100001, then 100000, then last).
 */
export function resolvePresetPromptOrderBucket(presetData, { createIfMissing = false } = {}) {
    if (!presetData || typeof presetData !== 'object') return null;
    if (!Array.isArray(presetData.prompt_order)) {
        if (!createIfMissing) return null;
        presetData.prompt_order = [];
    }
    let bucket = presetData.prompt_order.find((b) => b && Number(b.character_id) === PRESET_DEFAULT_CHAR_ID)
        || presetData.prompt_order.find((b) => b && Number(b.character_id) === 100000)
        || (presetData.prompt_order.length > 0 ? presetData.prompt_order[presetData.prompt_order.length - 1] : null);
    if (!bucket && createIfMissing) {
        bucket = { character_id: PRESET_DEFAULT_CHAR_ID, order: [] };
        presetData.prompt_order.push(bucket);
    }
    if (bucket && !Array.isArray(bucket.order)) {
        bucket.order = [];
    }
    return bucket;
}

/**
 * Extract unified stitch entry items from a Chat Completion (OpenAI) preset payload.
 */
export function extractPresetEntriesForStitch(presetData) {
    if (!presetData || typeof presetData !== 'object') return [];
    const prompts = Array.isArray(presetData.prompts) ? presetData.prompts : [];
    const byId = new Map();
    for (const p of prompts) {
        if (!p || typeof p !== 'object') continue;
        const id = String(p.identifier ?? '').trim();
        if (!id) continue;
        byId.set(id, p);
    }

    const bucket = resolvePresetPromptOrderBucket(presetData, { createIfMissing: false });
    const orderList = Array.isArray(bucket?.order) ? bucket.order : [];
    const seen = new Set();
    const result = [];

    const pushPrompt = (p, enabled, inOrder) => {
        const id = String(p.identifier ?? '').trim();
        if (!id || seen.has(id)) return;
        seen.add(id);
        result.push({
            uid: id,
            identifier: id,
            title: String(p.name ?? id).trim() || '(无标题)',
            content: String(p.content ?? ''),
            disabled: !enabled,
            enabled: Boolean(enabled),
            role: normalizePresetRole(p.role),
            marker: Boolean(p.marker),
            system_prompt: Boolean(p.system_prompt),
            constant: true,
            keys: [],
            secondaryKeys: [],
            position: Number.isFinite(Number(p.injection_position)) ? Number(p.injection_position) : 0,
            depth: Number.isFinite(Number(p.injection_depth)) ? Number(p.injection_depth) : 4,
            order: Number.isFinite(Number(p.injection_order)) ? Number(p.injection_order) : 100,
            inPromptOrder: Boolean(inOrder),
            sourceKind: 'preset',
        });
    };

    for (const item of orderList) {
        const id = String(item?.identifier ?? '').trim();
        const p = byId.get(id);
        if (!p) continue;
        const enabled = item.enabled !== undefined ? Boolean(item.enabled) : (p.enabled !== false);
        pushPrompt(p, enabled, true);
    }

    for (const p of prompts) {
        if (!p || typeof p !== 'object') continue;
        const id = String(p.identifier ?? '').trim();
        if (!id || seen.has(id)) continue;
        const enabled = p.enabled !== undefined ? Boolean(p.enabled) : false;
        pushPrompt(p, enabled, false);
    }

    const stitchOrder = presetData.extensions?.worldbook_organizer?.stitchEntryOrder;
    if (Array.isArray(stitchOrder)) {
        const rank = new Map(stitchOrder.map((id, index) => [id, index]));
        result.sort((a, b) => (rank.get(a.uid) ?? Infinity) - (rank.get(b.uid) ?? Infinity));
    }
    return result;
}

export function allocateUniquePresetIdentifier(baseName, existingIds = new Set()) {
    const slug = String(baseName ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 24);
    const seed = slug || hashText64(String(baseName ?? 'prompt')).slice(0, 8);
    let candidate = `wbo_${seed}`;
    let seq = 1;
    while (existingIds.has(candidate)) {
        candidate = `wbo_${seed}_${seq}`;
        seq += 1;
    }
    existingIds.add(candidate);
    return candidate;
}

/**
 * Bidirectional mapping: Worldbook raw entry -> Preset prompt object (+ enabled flag).
 */
export function mapWorldbookEntryToPresetPrompt(wbRaw, { identifier = '', existingIds } = {}) {
    const raw = wbRaw && typeof wbRaw === 'object' ? wbRaw : {};
    const title = String(raw.comment ?? raw.title ?? '').trim() || '(无标题)';
    const idSet = existingIds instanceof Set ? existingIds : new Set();
    const cleanId = String(identifier ?? '').trim() || allocateUniquePresetIdentifier(title, idSet);
    const enabled = raw.disable !== undefined ? !raw.disable : (raw.disabled !== undefined ? !raw.disabled : true);
    const pos = Number(raw.position);
    const injectionPosition = pos === 4 ? 1 : 0;
    const injectionDepth = Number.isFinite(Number(raw.depth)) ? Number(raw.depth) : 4;
    const injectionOrder = Number.isFinite(Number(raw.order)) ? Number(raw.order) : 100;

    return {
        prompt: {
            identifier: cleanId,
            name: title,
            system_prompt: false,
            marker: false,
            enabled,
            role: normalizePresetRole(raw.role),
            content: String(raw.content ?? ''),
            injection_position: injectionPosition,
            injection_depth: injectionDepth,
            injection_order: injectionOrder,
            injection_trigger: [],
            forbid_overrides: false,
        },
        enabled,
    };
}

/**
 * Bidirectional mapping: Preset prompt object -> Worldbook raw entry.
 */
export function mapPresetPromptToWorldbookEntry(promptRaw, { enabled, uid = 0 } = {}) {
    const raw = promptRaw && typeof promptRaw === 'object' ? promptRaw : {};
    const isEnabled = enabled !== undefined
        ? Boolean(enabled)
        : (raw.enabled !== undefined ? Boolean(raw.enabled) : !raw.disabled);
    const title = String(raw.name ?? raw.title ?? raw.identifier ?? '').trim() || '(无标题)';
    const injPos = Number(raw.injection_position ?? raw.position ?? 0);
    const wbPosition = injPos === 1 ? 4 : 0;
    const depth = Number.isFinite(Number(raw.injection_depth ?? raw.depth)) ? Number(raw.injection_depth ?? raw.depth) : 4;
    const order = Number.isFinite(Number(raw.injection_order ?? raw.order)) ? Number(raw.injection_order ?? raw.order) : 100;

    return {
        uid: Number.isFinite(Number(uid)) ? Number(uid) : 0,
        key: [],
        keysecondary: [],
        comment: title,
        content: String(raw.content ?? ''),
        constant: true,
        vectorized: false,
        selective: true,
        selectiveLogic: 0,
        addMemo: true,
        order,
        position: wbPosition,
        disable: !isEnabled,
        excludeRecursion: false,
        preventRecursion: false,
        delayUntilRecursion: false,
        probability: 100,
        useProbability: true,
        depth,
        group: '',
        groupOverride: false,
        groupWeight: 100,
        scanDepth: null,
        caseSensitive: null,
        matchWholeWords: null,
        useGroupScoring: null,
        automationId: '',
        role: presetRoleToWorldbookRole(raw.role),
        sticky: 0,
        cooldown: 0,
        delay: 0,
    };
}

export function createNewPresetPrompt({
    name = '新预设条目',
    content = '',
    role = 'system',
    enabled = true,
    injection_position = 0,
    injection_depth = 4,
    injection_order = 100,
} = {}, existingIds = new Set()) {
    const cleanName = String(name ?? '').trim() || '新预设条目';
    const identifier = allocateUniquePresetIdentifier(cleanName, existingIds);
    return {
        identifier,
        name: cleanName,
        system_prompt: false,
        marker: false,
        enabled: Boolean(enabled),
        role: normalizePresetRole(role),
        content: String(content ?? ''),
        injection_position: Number(injection_position) === 1 ? 1 : 0,
        injection_depth: Number.isFinite(Number(injection_depth)) ? Number(injection_depth) : 4,
        injection_order: Number.isFinite(Number(injection_order)) ? Number(injection_order) : 100,
        injection_trigger: [],
        forbid_overrides: false,
    };
}

export function createEmptyPresetData() {
    return {
        chat_completion_source: 'openai',
        temperature: 1,
        frequency_penalty: 0,
        presence_penalty: 0,
        top_p: 1,
        openai_max_context: 4096,
        openai_max_tokens: 300,
        prompts: [],
        prompt_order: [
            {
                character_id: PRESET_DEFAULT_CHAR_ID,
                order: [],
            },
        ],
    };
}

export function applyPresetPromptPatch(presetData, identifier, patch = {}) {
    if (!presetData || typeof presetData !== 'object') {
        return { ok: false, error: '预设数据无效' };
    }
    const id = String(identifier ?? '').trim();
    if (!id) return { ok: false, error: '条目标识为空' };

    const next = deepClone(presetData);
    if (!Array.isArray(next.prompts)) next.prompts = [];
    const prompt = next.prompts.find((p) => p && String(p.identifier ?? '') === id);
    if (!prompt) return { ok: false, error: `未找到预设条目「${id}」` };

    if (patch.name !== undefined) prompt.name = String(patch.name ?? '').trim() || prompt.name;
    if (patch.title !== undefined) prompt.name = String(patch.title ?? '').trim() || prompt.name;
    if (patch.content !== undefined) prompt.content = String(patch.content ?? '');
    if (patch.role !== undefined) prompt.role = normalizePresetRole(patch.role);
    if (patch.injection_position !== undefined) prompt.injection_position = Number(patch.injection_position) === 1 ? 1 : 0;
    if (patch.injection_depth !== undefined && Number.isFinite(Number(patch.injection_depth))) {
        prompt.injection_depth = Number(patch.injection_depth);
    }
    if (patch.injection_order !== undefined && Number.isFinite(Number(patch.injection_order))) {
        prompt.injection_order = Number(patch.injection_order);
    }

    const enabledPatch = patch.enabled !== undefined
        ? Boolean(patch.enabled)
        : (patch.disable !== undefined ? !patch.disable : (patch.disabled !== undefined ? !patch.disabled : undefined));

    if (enabledPatch !== undefined) {
        prompt.enabled = enabledPatch;
        const bucket = resolvePresetPromptOrderBucket(next, { createIfMissing: true });
        const existingOrder = bucket.order.find((o) => o && String(o.identifier ?? '') === id);
        if (existingOrder) {
            existingOrder.enabled = enabledPatch;
        } else {
            bucket.order.push({ identifier: id, enabled: enabledPatch });
        }
    }

    return { ok: true, nextPresetData: next };
}

/**
 * Pure planner for stitching source entries (worldbook or preset) into a target OpenAI preset.
 * Never mutates inputs; returns `{ nextPresetData, addedIdentifiers, overwritten, skipped, previousPromptOrder, summary }`.
 */
export function planPresetPromptStitchIntoTarget(
    sourceEntries = [],
    targetPresetData = {},
    { skipIdentical = true, conflictMode = 'copy', insertBeforeUid = null, sourceKind = 'auto' } = {},
) {
    const nextPresetData = targetPresetData && typeof targetPresetData === 'object'
        ? deepClone(targetPresetData)
        : createEmptyPresetData();
    if (!Array.isArray(nextPresetData.prompts)) nextPresetData.prompts = [];

    const bucket = resolvePresetPromptOrderBucket(nextPresetData, { createIfMissing: true });
    const previousPromptOrder = deepClone(bucket.order);

    const existingIds = new Set(
        nextPresetData.prompts.map((p) => String(p?.identifier ?? '').trim()).filter(Boolean),
    );
    const existingTitleKeys = new Set();
    const targetByTitle = new Map(); // normTitle -> Array<identifier>
    const targetContentHashes = new Map(); // contentHash -> Array<identifier>

    const indexTargetPrompt = (prompt) => {
        const id = String(prompt?.identifier ?? '').trim();
        if (!id) return;
        existingIds.add(id);
        const tKey = normalizeEntryTitleKey(prompt?.name ?? '');
        if (tKey) {
            existingTitleKeys.add(tKey);
            if (!targetByTitle.has(tKey)) targetByTitle.set(tKey, []);
            targetByTitle.get(tKey).push(id);
        }
        const normContent = normalizeEntryText(prompt?.content ?? '');
        if (normContent) {
            const h = hashText64(normContent);
            if (!targetContentHashes.has(h)) targetContentHashes.set(h, []);
            targetContentHashes.get(h).push(id);
        }
    };

    for (const p of nextPresetData.prompts) {
        if (p && typeof p === 'object') indexTargetPrompt(p);
    }

    const addedIdentifiers = [];
    const overwritten = [];
    const skipped = [];

    for (const src of sourceEntries || []) {
        if (!src || typeof src !== 'object') continue;
        const isPresetSource = sourceKind === 'preset'
            || (sourceKind === 'auto' && ('identifier' in src || src.sourceKind === 'preset') && !('comment' in src));

        const srcUid = String(src.identifier ?? src.uid ?? '');
        const srcTitle = String(isPresetSource ? (src.name ?? src.title ?? '') : (src.comment ?? src.title ?? '')).trim();
        const srcTitleKey = normalizeEntryTitleKey(srcTitle);
        const srcNormContent = normalizeEntryText(src.content ?? '');
        const srcContentHash = srcNormContent ? hashText64(srcNormContent) : '';

        // 1. Skip identical content
        if (skipIdentical && srcContentHash && targetContentHashes.has(srcContentHash)) {
            const candidates = targetContentHashes.get(srcContentHash);
            const exactMatchId = candidates.find((id) => {
                const tp = nextPresetData.prompts.find((p) => String(p?.identifier ?? '') === id);
                return tp && normalizeEntryText(tp.content ?? '') === srcNormContent;
            });
            if (exactMatchId !== undefined) {
                skipped.push({
                    sourceUid: srcUid,
                    title: srcTitle || '(无标题)',
                    reason: '目标预设已存在完全相同正文',
                });
                continue;
            }
        }

        // Convert source item into preset prompt shape
        let mappedPrompt;
        let mappedEnabled;
        if (isPresetSource) {
            mappedEnabled = src.enabled !== undefined ? Boolean(src.enabled) : !src.disabled;
            mappedPrompt = {
                ...deepClone(src),
                name: srcTitle || '(无标题)',
                content: String(src.content ?? ''),
                role: normalizePresetRole(src.role),
                system_prompt: false,
                marker: false,
                enabled: mappedEnabled,
            };
        } else {
            const mapped = mapWorldbookEntryToPresetPrompt(src, { existingIds });
            mappedPrompt = mapped.prompt;
            mappedEnabled = mapped.enabled;
        }

        // 2. Overwrite same-title prompt when conflictMode === 'overwrite'
        const sameTitleIds = srcTitleKey ? (targetByTitle.get(srcTitleKey) || []) : [];
        if (conflictMode === 'overwrite' && sameTitleIds.length === 1) {
            const targetId = sameTitleIds[0];
            const idx = nextPresetData.prompts.findIndex((p) => String(p?.identifier ?? '') === targetId);
            if (idx >= 0 && !nextPresetData.prompts[idx].marker) {
                const prev = nextPresetData.prompts[idx];
                overwritten.push({
                    identifier: targetId,
                    title: srcTitle || '(无标题)',
                    previousRaw: deepClone(prev),
                });
                mappedPrompt.identifier = targetId;
                mappedPrompt.system_prompt = Boolean(prev.system_prompt);
                nextPresetData.prompts[idx] = mappedPrompt;
                const orderEntry = bucket.order.find((o) => o && String(o.identifier ?? '') === targetId);
                if (orderEntry) orderEntry.enabled = mappedEnabled;
                if (srcContentHash) {
                    if (!targetContentHashes.has(srcContentHash)) targetContentHashes.set(srcContentHash, []);
                    targetContentHashes.get(srcContentHash).push(targetId);
                }
                continue;
            }
        }

        // 3. Append as new prompt with unique identifier & numbered title if colliding
        const newId = allocateUniquePresetIdentifier(srcTitle || 'prompt', existingIds);
        mappedPrompt.identifier = newId;
        if (srcTitle) {
            mappedPrompt.name = allocateUniqueCommentTitle(srcTitle, existingTitleKeys);
        }
        nextPresetData.prompts.push(mappedPrompt);
        indexTargetPrompt(mappedPrompt);
        addedIdentifiers.push({
            identifier: newId,
            sourceUid: srcUid,
            title: String(mappedPrompt.name || srcTitle || '(无标题)'),
            enabled: mappedEnabled,
        });
    }

    // Insert newly added identifiers into prompt_order at the exact drop slot
    if (addedIdentifiers.length > 0) {
        const newOrderItems = addedIdentifiers.map((x) => ({
            identifier: x.identifier,
            enabled: Boolean(x.enabled),
        }));
        const beforeStr = insertBeforeUid !== null && insertBeforeUid !== undefined ? String(insertBeforeUid) : '';
        const insertPos = beforeStr
            ? bucket.order.findIndex((o) => String(o?.identifier ?? '') === beforeStr)
            : -1;
        if (insertPos >= 0) {
            bucket.order.splice(insertPos, 0, ...newOrderItems);
        } else {
            bucket.order.push(...newOrderItems);
        }
    }

    return {
        nextPresetData,
        addedIdentifiers,
        overwritten,
        skipped,
        previousPromptOrder,
        summary: {
            addedCount: addedIdentifiers.length,
            overwrittenCount: overwritten.length,
            skippedCount: skipped.length,
            changedCount: addedIdentifiers.length + overwritten.length,
        },
    };
}

// ============================================================================
// Entry-Level Favorites & Custom Favorite Groups (Worldbook & Preset universal)
// ============================================================================

export { FAVORITE_GROUP_ALL, FAVORITE_GROUP_UNGROUPED, buildFavoriteEntryOriginKey, findFavoriteEntryByOrigin, isEntryFavorited, toggleFavoriteEntry, upsertFavoriteEntrySnapshot, removeFavoriteEntryById, addFavoriteEntryGroup, renameFavoriteEntryGroup, deleteFavoriteEntryGroup, moveFavoriteEntryToGroup, extractFavoriteEntriesForStitch } from './entry-favorites.js';

// ============================================================================
// Entry Grouping Adapter (Worldbook Entry Groups + Structural Preset Groups)
// ============================================================================

function parseGroupCollectionShape(rawCollection, validIds) {
    if (!rawCollection || typeof rawCollection !== 'object') return null;

    // Shape A: { groups: [...], assignments|prompts: { [uid]: groupId | { groupId } } }
    if (Array.isArray(rawCollection.groups)) {
        const groups = [];
        const assignments = {};
        const groupIdSet = new Set();
        for (let idx = 0; idx < rawCollection.groups.length; idx += 1) {
            const g = rawCollection.groups[idx];
            if (!g || typeof g !== 'object') continue;
            const id = String(g.id ?? g.groupId ?? `pg_${idx}`).trim();
            const name = String(g.name ?? g.title ?? g.label ?? '').trim();
            if (!id || !name || groupIdSet.has(id)) continue;
            groupIdSet.add(id);
            groups.push({ id, name, enabled: g.enabled !== false });
            const memberList = g.identifiers || g.promptIds || g.prompts || g.entries || g.members || g.items || g.ids || g.uids;
            if (Array.isArray(memberList)) {
                for (const m of memberList) {
                    const uid = String(typeof m === 'object' ? (m?.identifier ?? m?.uid ?? m?.id ?? '') : (m ?? '')).trim();
                    if (uid && (!validIds || validIds.has(uid))) assignments[uid] = id;
                }
            }
        }
        const assignMap = (rawCollection.assignments && typeof rawCollection.assignments === 'object')
            ? rawCollection.assignments
            : (rawCollection.prompts && !Array.isArray(rawCollection.prompts) && typeof rawCollection.prompts === 'object'
                ? rawCollection.prompts
                : null);
        if (assignMap) {
            for (const [uid, rawVal] of Object.entries(assignMap)) {
                const cleanGid = String(typeof rawVal === 'object' ? (rawVal?.groupId ?? rawVal?.group ?? rawVal?.id ?? '') : (rawVal ?? '')).trim();
                if (groupIdSet.has(cleanGid) && (!validIds || validIds.has(String(uid)))) {
                    assignments[String(uid)] = cleanGid;
                }
            }
        }
        // 空分组也要能被发现：新建分组时可能还没有成员，若这里返回 null 会导致刚建的分组「消失」
        if (groups.length > 0) {
            return { groups, assignments };
        }
        return null;
    }

    // Shape B: Array<{ id?, name/title, identifiers/prompts/entries/members/ids }>
    if (Array.isArray(rawCollection)) {
        return parseGroupCollectionShape({ groups: rawCollection }, validIds);
    }

    // Shape C: Record<identifier, groupName> (flat map of promptId -> groupName)
    const entries = Object.entries(rawCollection);
    if (entries.length === 0) return null;
    const isStringMap = entries.every(([, v]) => typeof v === 'string');
    if (isStringMap) {
        const groupByName = new Map();
        const groups = [];
        const assignments = {};
        for (const [uid, gNameRaw] of entries) {
            const gName = String(gNameRaw ?? '').trim();
            if (!gName || (validIds && !validIds.has(uid))) continue;
            let gid = groupByName.get(gName);
            if (!gid) {
                gid = `pg_${groups.length}`;
                groupByName.set(gName, gid);
                groups.push({ id: gid, name: gName });
            }
            assignments[uid] = gid;
        }
        if (groups.length > 0 && Object.keys(assignments).length > 0) {
            return { groups, assignments };
        }
    }
    return null;
}

/**
 * Structurally discover preset prompt groups from preset payload or host extensionSettings
 * without coupling to any third-party extension identifier.
 */
export function discoverPresetPromptGroups(presetName, presetData = null, extensionSettings = null) {
    const cleanName = String(presetName ?? '').trim();
    const prompts = Array.isArray(presetData?.prompts) ? presetData.prompts : [];
    const validIds = prompts.length > 0
        ? new Set(prompts.map((p) => String(p?.identifier ?? '').trim()).filter(Boolean))
        : null;

    const stitchLayout = presetData?.extensions?.worldbook_organizer?.presetPromptGroups;
    if (stitchLayout?.stitchLayout === true) return parseGroupCollectionShape(stitchLayout, validIds);

    // 1. Check inline group/category fields on prompts themselves
    if (prompts.length > 0) {
        const inlineMap = {};
        let hasInline = false;
        for (const p of prompts) {
            const id = String(p?.identifier ?? '').trim();
            const g = String(p?.group ?? p?.category ?? p?.folder ?? '').trim();
            if (id && g) {
                inlineMap[id] = g;
                hasInline = true;
            }
        }
        if (hasInline) {
            const parsed = parseGroupCollectionShape(inlineMap, validIds);
            if (parsed) return parsed;
        }
    }

    // 2. Check preset-level embedded group definitions (including `extensions.<any>.presetPromptGroups`)
    if (presetData && typeof presetData === 'object') {
        const candidates = [
            presetData.presetPromptGroups,
            presetData.prompt_groups,
            presetData.promptGroups,
            presetData.groups,
            presetData.extensions?.presetPromptGroups,
            presetData.extensions?.promptGroups,
            presetData.extensions?.prompt_groups,
            presetData.extensions?.groups,
        ];
        if (presetData.extensions && typeof presetData.extensions === 'object') {
            for (const extBucket of Object.values(presetData.extensions)) {
                if (!extBucket || typeof extBucket !== 'object') continue;
                if (extBucket.presetPromptGroups) candidates.push(extBucket.presetPromptGroups);
                if (extBucket.promptGroups) candidates.push(extBucket.promptGroups);
                if (extBucket.groups) candidates.push(extBucket);
            }
        }
        for (const cand of candidates) {
            const parsed = parseGroupCollectionShape(cand, validIds);
            if (parsed) return parsed;
        }
    }

    // 3. Structural scan of host extensionSettings for preset-scoped group collections
    if (cleanName && extensionSettings && typeof extensionSettings === 'object') {
        const lowerName = cleanName.toLowerCase();
        const containerKeys = [
            'presetGroups',
            'promptGroups',
            'presetPromptGroups',
            'prompt_groups',
            'preset_groups',
            'groupsByPreset',
            'presets',
        ];
        for (const [extKey, extVal] of Object.entries(extensionSettings)) {
            if (!extVal || typeof extVal !== 'object' || extKey === 'worldbook_organizer' || extKey === 'worldbook_entry_groups') {
                continue;
            }
            for (const cKey of containerKeys) {
                const container = extVal[cKey];
                if (!container || typeof container !== 'object') continue;
                let presetBucket = Object.hasOwn(container, cleanName) ? container[cleanName] : null;
                if (!presetBucket) {
                    const matchedKey = Object.keys(container).find((k) => k.trim().toLowerCase() === lowerName);
                    if (matchedKey) presetBucket = container[matchedKey];
                }
                const parsed = parseGroupCollectionShape(presetBucket, validIds);
                if (parsed) return parsed;
            }
        }
    }

    return null;
}

/**
 * Partition entries into collapsible group sections given `{ groups: [{ id, name }], assignments: { [uid]: groupId } }`.
 * Returns `null` when no groups exist (caller renders flat list).
 */
export function buildGroupedSectionsForEntries(entries = [], groupConfig = null, { hideEmpty = false } = {}) {
    if (!groupConfig || !Array.isArray(groupConfig.groups) || groupConfig.groups.length === 0) {
        return null;
    }
    const assignments = groupConfig.assignments && typeof groupConfig.assignments === 'object'
        ? groupConfig.assignments
        : {};
    const byGroup = new Map();
    const validIds = new Set();
    for (const g of groupConfig.groups) {
        if (!g || !g.id || !g.name) continue;
        validIds.add(String(g.id));
        byGroup.set(String(g.id), []);
    }
    if (validIds.size === 0) return null;

    const ungrouped = [];
    for (const entry of entries || []) {
        const uid = String(entry?.uid ?? '');
        const rawGid = Object.hasOwn(assignments, uid) ? assignments[uid] : '';
        const gid = String(rawGid ?? '').trim();
        if (gid && validIds.has(gid)) {
            byGroup.get(gid).push(entry);
        } else {
            ungrouped.push(entry);
        }
    }

    const sections = [];
    for (const g of groupConfig.groups) {
        const id = String(g.id);
        if (!byGroup.has(id)) continue;
        const list = byGroup.get(id);
        if (hideEmpty && list.length === 0) continue;
        sections.push({ id, name: String(g.name), enabled: g.enabled !== false, entries: list });
    }
    if (ungrouped.length > 0) {
        sections.push({ id: '__ungrouped__', name: '未分组', entries: ungrouped });
    }
    return sections.length > 0 ? sections : null;
}

// ============================================================================
// In-place migration ("迁移到对侧对应位置")
// ============================================================================

/** Order entry keys the same way the host displays them (displayIndex, then uid). */
function orderWorldbookKeys(entriesObj = {}) {
    return Object.keys(entriesObj || {}).sort((a, b) => {
        const ea = entriesObj[a];
        const eb = entriesObj[b];
        const da = Number(ea?.displayIndex);
        const db = Number(eb?.displayIndex);
        const hasA = Number.isFinite(da);
        const hasB = Number.isFinite(db);
        if (hasA && hasB && da !== db) return da - db;
        if (hasA !== hasB) return hasA ? -1 : 1;
        return Number(ea?.uid ?? a) - Number(eb?.uid ?? b);
    });
}

/**
 * Migrate source entries into a target worldbook **preserving both sides' positions**:
 *   - `plans[i].targetUid` 命中 → 原位更新对侧同名条目（保留目标 uid / displayIndex / 分组归属）；
 *   - `plans[i].targetUid` 为空 → 插到 `anchorTargetUid` 对应条目**正下方**，无锚点则按顺序追加。
 *
 * @param {Array<object>} sourceEntries raw worldbook-shaped entries (must carry `uid`)
 * @param {object} targetEntriesObj `worldbook.entries`
 * @param {Array<{sourceUid: string, targetUid?: string|null, anchorTargetUid?: string|null}>} plans
 */
export function planEntryMigrationIntoTarget(sourceEntries = [], targetEntriesObj = {}, plans = []) {
    const nextEntriesObj = {};
    for (const [k, v] of Object.entries(targetEntriesObj || {})) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (v && typeof v === 'object') nextEntriesObj[k] = deepClone(v);
    }

    const byUid = new Map();
    const sourceByUid = new Map();
    for (const [k, v] of Object.entries(nextEntriesObj)) {
        byUid.set(String(v?.uid ?? k), k);
    }
    for (const src of sourceEntries || []) {
        if (!src || typeof src !== 'object') continue;
        sourceByUid.set(String(src.uid ?? ''), src);
    }

    const updated = [];
    const inserted = [];
    const missing = [];

    // 1) In-place updates: keep uid + displayIndex, replace the rest.
    for (const plan of plans || []) {
        const srcUid = String(plan?.sourceUid ?? '');
        const targetUid = plan?.targetUid === null || plan?.targetUid === undefined ? '' : String(plan.targetUid);
        if (!targetUid) continue;
        const key = byUid.get(targetUid);
        const src = sourceByUid.get(srcUid);
        if (!key || !src) {
            missing.push({ sourceUid: srcUid, targetUid, reason: key ? '来源条目不存在' : '对侧同名条目不存在' });
            continue;
        }
        const prev = nextEntriesObj[key];
        const merged = deepClone(src);
        merged.uid = Number.isFinite(Number(prev?.uid)) ? Number(prev.uid) : prev?.uid;
        if (prev && prev.displayIndex !== undefined) merged.displayIndex = prev.displayIndex;
        // 分组归属（世界书条目分组）属于目标书，不从源书带过来
        for (const field of ['group', 'groupId', 'group_id']) {
            if (prev && prev[field] !== undefined) merged[field] = prev[field];
            else delete merged[field];
        }
        nextEntriesObj[key] = merged;
        updated.push({ sourceUid: srcUid, targetUid, entryKey: key });
    }

    // 2) Inserts: ordered by the anchor's position, keeping batch order for anchor-less items.
    const order = orderWorldbookKeys(nextEntriesObj);
    let maxUid = -1;
    for (const [k, v] of Object.entries(nextEntriesObj)) {
        const n1 = Number(k);
        const n2 = Number(v?.uid);
        if (Number.isInteger(n1) && n1 > maxUid) maxUid = n1;
        if (Number.isInteger(n2) && n2 > maxUid) maxUid = n2;
    }
    let lastInsertedKey = '';
    const lastInsertedByAnchor = new Map();
    for (const plan of plans || []) {
        const srcUid = String(plan?.sourceUid ?? '');
        const targetUid = plan?.targetUid === null || plan?.targetUid === undefined ? '' : String(plan.targetUid);
        if (targetUid) continue; // already updated in place
        const src = sourceByUid.get(srcUid);
        if (!src) {
            missing.push({ sourceUid: srcUid, targetUid: '', reason: '来源条目不存在' });
            continue;
        }
        const anchorUid = plan?.anchorTargetUid === null || plan?.anchorTargetUid === undefined
            ? ''
            : String(plan.anchorTargetUid);
        const effectiveAnchorUid = anchorUid ? (lastInsertedByAnchor.get(anchorUid) || anchorUid) : '';
        const anchorKey = effectiveAnchorUid ? byUid.get(effectiveAnchorUid) : (lastInsertedKey ? byUid.get(lastInsertedKey) : '');
        maxUid += 1;
        const newKey = String(maxUid);
        const cloned = deepClone(src);
        cloned.uid = maxUid;
        nextEntriesObj[newKey] = cloned;
        byUid.set(String(maxUid), newKey);
        const pos = anchorKey ? order.indexOf(anchorKey) : -1;
        if (pos >= 0) order.splice(pos + 1, 0, newKey);
        else order.push(newKey);
        lastInsertedKey = String(maxUid);
        if (anchorUid) lastInsertedByAnchor.set(anchorUid, String(maxUid));
        inserted.push({ sourceUid: srcUid, entryKey: newKey, uid: String(maxUid), title: String(cloned.comment ?? cloned.title ?? '') });
    }

    order.forEach((key, idx) => {
        if (nextEntriesObj[key]) nextEntriesObj[key].displayIndex = idx;
    });

    return {
        nextEntriesObj,
        updated,
        inserted,
        missing,
        summary: {
            updatedCount: updated.length,
            insertedCount: inserted.length,
            missingCount: missing.length,
            changedCount: updated.length + inserted.length,
        },
    };
}

/**
 * Same in-place migration for presets: matched prompts are patched in place (identifier kept,
 * order position kept); unmatched prompts are inserted right below their anchor inside both
 * `prompts` and the prompt-order bucket, and optionally dropped into the matching 柏宝箱 group.
 */
export function planPresetPromptMigrationIntoTarget(sourceItems = [], targetPresetData = {}, plans = []) {
    const nextPresetData = targetPresetData && typeof targetPresetData === 'object'
        ? deepClone(targetPresetData)
        : createEmptyPresetData();
    if (!Array.isArray(nextPresetData.prompts)) nextPresetData.prompts = [];
    const bucket = resolvePresetPromptOrderBucket(nextPresetData, { createIfMissing: true });

    const byId = new Map();
    for (const p of nextPresetData.prompts) {
        const id = String(p?.identifier ?? '').trim();
        if (id) byId.set(id, p);
    }
    const sourceById = new Map();
    for (const item of sourceItems || []) {
        if (!item || typeof item !== 'object') continue;
        const id = String(item.identifier ?? item.uid ?? '').trim();
        if (id) sourceById.set(id, item);
    }

    const updated = [];
    const inserted = [];
    const missing = [];
    const existingIds = new Set(byId.keys());

    const orderIndexOf = (id) => bucket.order.findIndex((o) => String(o?.identifier ?? '') === String(id));

    let lastInsertedId = '';
    const lastInsertedByAnchor = new Map();
    for (const plan of plans || []) {
        const srcUid = String(plan?.sourceUid ?? '');
        const targetUid = plan?.targetUid === null || plan?.targetUid === undefined ? '' : String(plan.targetUid);
        const src = sourceById.get(srcUid);
        if (!src) {
            missing.push({ sourceUid: srcUid, targetUid, reason: '来源条目不存在' });
            continue;
        }

        if (targetUid) {
            const prompt = byId.get(targetUid);
            if (!prompt) {
                missing.push({ sourceUid: srcUid, targetUid, reason: '对侧同名条目不存在' });
                continue;
            }
            if (prompt.marker) {
                missing.push({ sourceUid: srcUid, targetUid, reason: '系统占位条目不可覆盖' });
                continue;
            }
            const patch = {
                name: src.name ?? prompt.name,
                content: src.content ?? prompt.content,
                enabled: src.enabled !== undefined ? Boolean(src.enabled) : prompt.enabled,
                role: src.role ?? prompt.role,
                injection_position: src.injection_position ?? prompt.injection_position,
                injection_depth: src.injection_depth ?? prompt.injection_depth,
                injection_order: src.injection_order ?? prompt.injection_order,
                forbid_overrides: src.forbid_overrides ?? prompt.forbid_overrides,
            };
            for (const [k, v] of Object.entries(patch)) {
                if (v !== undefined) prompt[k] = v;
            }
            const oIdx = orderIndexOf(targetUid);
            if (oIdx >= 0 && prompt.enabled !== undefined) {
                bucket.order[oIdx].enabled = Boolean(prompt.enabled);
            }
            updated.push({ sourceUid: srcUid, targetUid, title: String(prompt.name ?? '') });
            continue;
        }

        const anchorId = plan?.anchorTargetUid === null || plan?.anchorTargetUid === undefined
            ? ''
            : String(plan.anchorTargetUid);
        const effectiveAnchorId = anchorId ? (lastInsertedByAnchor.get(anchorId) || anchorId) : '';
        const anchor = effectiveAnchorId && byId.has(effectiveAnchorId)
            ? effectiveAnchorId
            : (lastInsertedId && byId.has(lastInsertedId) ? lastInsertedId : '');
        const created = createNewPresetPrompt({
            name: String(src.name ?? src.title ?? '新条目'),
            content: String(src.content ?? ''),
            enabled: src.enabled !== undefined ? Boolean(src.enabled) : true,
            role: src.role ?? 'system',
            injection_position: src.injection_position ?? 0,
            injection_depth: src.injection_depth ?? 4,
            injection_order: src.injection_order ?? 100,
        }, existingIds);
        const newId = String(created.identifier ?? '').trim();
        if (!newId) {
            missing.push({ sourceUid: srcUid, targetUid: '', reason: '无法分配新的预设条目标识' });
            continue;
        }
        const anchorPromptIdx = anchor ? nextPresetData.prompts.findIndex((p) => String(p?.identifier ?? '') === anchor) : -1;
        if (anchorPromptIdx >= 0) nextPresetData.prompts.splice(anchorPromptIdx + 1, 0, created);
        else nextPresetData.prompts.push(created);
        const anchorOrderIdx = anchor ? orderIndexOf(anchor) : -1;
        if (anchorOrderIdx >= 0) bucket.order.splice(anchorOrderIdx + 1, 0, { identifier: newId, enabled: Boolean(created.enabled) });
        else bucket.order.push({ identifier: newId, enabled: Boolean(created.enabled) });
        byId.set(newId, created);
        existingIds.add(newId);
        lastInsertedId = newId;
        if (anchorId) lastInsertedByAnchor.set(anchorId, newId);
        if (plan?.groupName) assignPromptToPresetGroup(nextPresetData, newId, String(plan.groupName));
        inserted.push({ sourceUid: srcUid, targetUid: newId, title: String(created.name ?? '') });
    }

    return {
        nextPresetData,
        updated,
        inserted,
        missing,
        summary: {
            updatedCount: updated.length,
            insertedCount: inserted.length,
            missingCount: missing.length,
            changedCount: updated.length + inserted.length,
        },
    };
}

/**
 * Put `promptId` into the preset group named `groupName`, writing back in whatever shape the
 * preset already uses (inline field on the prompt, or a group collection with assignments/members).
 * Returns `true` when the group was found and updated.
 */
export function assignPromptToPresetGroup(presetData, promptId, groupName) {
    const clean = String(groupName ?? '').trim();
    const id = String(promptId ?? '').trim();
    if (!presetData || !clean || !id) return false;
    const prompts = Array.isArray(presetData.prompts) ? presetData.prompts : [];
    const prompt = prompts.find((p) => String(p?.identifier ?? '') === id);
    if (!prompt) return false;

    const layout = presetData.extensions?.worldbook_organizer?.presetPromptGroups;
    // Shape A: inline groups remain authoritative until a workbench layout is saved.
    if (layout?.stitchLayout !== true) {
        for (const field of ['group', 'category', 'folder']) {
            if (prompt[field] !== undefined && prompt[field] !== '') {
                prompt[field] = clean;
                return true;
            }
        }
    }

    // Check `extensions.<vendor>.presetPromptGroups` (e.g. 柏宝箱) first if present
    if (presetData.extensions && typeof presetData.extensions === 'object') {
        const groupNodes = layout?.stitchLayout === true
            ? [layout]
            : Object.values(presetData.extensions).map((ext) => ext?.presetPromptGroups);
        for (const ppg of groupNodes) {
            if (!ppg || typeof ppg !== 'object' || !Array.isArray(ppg.groups)) continue;
            let target = ppg.groups.find((g) => String(g?.name ?? g?.title ?? '').trim() === clean);
            if (!target) {
                let seq = ppg.groups.length + 1;
                let gid = `pg_${Date.now().toString(36)}_${seq}`;
                const taken = new Set(ppg.groups.map((g) => String(g?.id ?? '')));
                while (taken.has(gid)) { seq += 1; gid = `pg_${Date.now().toString(36)}_${seq}`; }
                target = { id: gid, name: clean, enabled: true };
                ppg.groups.push(target);
            }
            if (!ppg.prompts || typeof ppg.prompts !== 'object' || Array.isArray(ppg.prompts)) {
                ppg.prompts = {};
            }
            ppg.prompts[id] = String(target.id ?? clean);
            return true;
        }
    }

    const collections = [
        presetData.presetPromptGroups,
        presetData.prompt_groups,
        presetData.promptGroups,
        presetData.groups,
        presetData.extensions?.presetPromptGroups,
        presetData.extensions?.promptGroups,
        presetData.extensions?.prompt_groups,
    ].filter((c) => c && typeof c === 'object');
    for (const collection of collections) {
        const groups = Array.isArray(collection)
            ? collection
            : (Array.isArray(collection.groups) ? collection.groups : null);
        if (!groups) continue;
        const target = groups.find((g) => String(g?.name ?? g?.title ?? '').trim() === clean);
        if (!target) continue;
        // Member list shapes: identifiers / promptIds / prompts / entries / members / ids
        for (const field of ['identifiers', 'promptIds', 'prompts', 'entries', 'members', 'ids']) {
            if (Array.isArray(target[field])) {
                if (!target[field].map((x) => String(x)).includes(id)) target[field].push(id);
                return true;
            }
        }
        const assignments = collection && !Array.isArray(collection)
            ? (collection.assignments && typeof collection.assignments === 'object'
                ? collection.assignments
                : (collection.prompts && !Array.isArray(collection.prompts) && typeof collection.prompts === 'object' ? collection.prompts : null))
            : null;
        if (assignments) {
            assignments[id] = String(target.id ?? target.name ?? clean);
            return true;
        }
        target.identifiers = [id];
        return true;
    }
    return false;
}
