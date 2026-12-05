/**
 * Pure core logic for worldbook duplicate detection, dual-pane comparison,
 * line-level diff, and entry stitching (copy / overwrite / undo planning).
 */

import { compareZhCn, deepClone } from './settings.js';

function fnv1a32(str, seed = 0x811c9dc5) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; i += 1) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

export function hashText64(text) {
    const s = String(text ?? '');
    return `${fnv1a32(s, 0x811c9dc5)}${fnv1a32(s, 0x9e3779b9)}`;
}

export function normalizeEntryText(text) {
    return String(text ?? '').replace(/\r\n?/g, '\n').trim();
}

export function normalizeEntryTitleKey(title) {
    return String(title ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Strip common copy/version suffixes from a worldbook name to spot likely name variants:
 * e.g. "文风增强 (1)", "文风增强（2）", "文风增强_副本", "文风增强 v2.1" -> "文风增强".
 */
export function normalizeBookNameBase(name) {
    let s = String(name ?? '').trim().toLowerCase();
    if (!s) return '';
    let prev = '';
    while (s !== prev) {
        prev = s;
        s = s
            .replace(/\s*[\(（]\s*(?:\d+|copy|副本|备份|旧|新)\s*[\)）]\s*$/i, '')
            .replace(/[\s._-]+(?:copy|副本|备份|backup|old|new|bak)\s*\d*$/i, '')
            .replace(/[\s._-]+v\d+(?:\.\d+)*[a-z]?$/i, '')
            .trim();
    }
    return s.replace(/\s+/g, ' ');
}

function entryKeysSignature(raw) {
    const keys = Array.isArray(raw?.key) ? raw.key : (Array.isArray(raw?.keys) ? raw.keys : []);
    return keys
        .map((k) => String(k ?? '').trim().toLowerCase())
        .filter(Boolean)
        .sort()
        .join('|');
}

/**
 * Extract a tiny memory-safe fingerprint from a raw worldbook payload.
 * Peak retention per book is only a Set of 16-char entry hashes + scalar counts.
 */
export function buildWorldbookFingerprint(worldName, payload) {
    const entriesObj = payload?.entries && typeof payload.entries === 'object' ? payload.entries : {};
    const rawList = Object.values(entriesObj).filter((e) => e && typeof e === 'object');
    const entryHashes = new Set();
    const entrySignatureList = [];
    let nonEmptyCount = 0;
    let totalChars = 0;

    for (const raw of rawList) {
        const title = normalizeEntryTitleKey(raw.comment ?? raw.title ?? '');
        const content = normalizeEntryText(raw.content ?? '');
        const keysSig = entryKeysSignature(raw);
        totalChars += content.length;
        if (!title && !content && !keysSig) continue;
        nonEmptyCount += 1;
        const contentHash = content ? hashText64(content) : hashText64(`title:${title}|keys:${keysSig}`);
        entryHashes.add(contentHash);
        entrySignatureList.push(`${title}::${keysSig}::${contentHash}`);
    }

    entrySignatureList.sort();
    const bookHash = nonEmptyCount > 0 ? hashText64(entrySignatureList.join('\n')) : '';

    return {
        worldName: String(worldName ?? ''),
        normalizedName: normalizeBookNameBase(worldName),
        entryCount: rawList.length,
        nonEmptyCount,
        totalChars,
        bookHash,
        entryHashes,
    };
}

/**
 * Choose the safest book to keep in a duplicate group:
 * active global > character/persona bound > pinned > more entries > cleaner name.
 */
export function chooseRecommendedKeepBook(bookNames = [], metaByName = new Map()) {
    const list = [...(bookNames || [])];
    if (list.length <= 1) return list[0] || '';
    const hasCopySuffix = (name) => /(?:\(\d+\)|（\d+）|副本|copy|backup)/i.test(String(name ?? ''));
    list.sort((a, b) => {
        const ma = metaByName.get(a) || {};
        const mb = metaByName.get(b) || {};
        if (Boolean(ma.isGlobal) !== Boolean(mb.isGlobal)) return ma.isGlobal ? -1 : 1;
        const boundA = Number(ma.boundCount || 0);
        const boundB = Number(mb.boundCount || 0);
        if ((boundA > 0) !== (boundB > 0)) return boundA > 0 ? -1 : 1;
        if (boundA !== boundB) return boundB - boundA;
        if (Boolean(ma.isPinned) !== Boolean(mb.isPinned)) return ma.isPinned ? -1 : 1;
        const cntA = Number(ma.entryCount || 0);
        const cntB = Number(mb.entryCount || 0);
        if (cntA !== cntB) return cntB - cntA;
        const suffixA = hasCopySuffix(a);
        const suffixB = hasCopySuffix(b);
        if (suffixA !== suffixB) return suffixA ? 1 : -1;
        return compareZhCn(a, b);
    });
    return list[0];
}

/**
 * Detect exact duplicates, high-similarity / containment pairs, and name-variant groups
 * from an array of lightweight worldbook fingerprints.
 */
export function detectDuplicateWorldbooks(
    fingerprints = [],
    { similarityThreshold = 0.6, containmentThreshold = 0.8, maxSimilarPairs = 120 } = {},
) {
    const list = (fingerprints || []).filter((fp) => fp && fp.worldName);

    // 1. Exact duplicate groups (identical non-empty entry signatures)
    const byHash = new Map();
    for (const fp of list) {
        if (!fp.bookHash || fp.nonEmptyCount === 0) continue;
        if (!byHash.has(fp.bookHash)) byHash.set(fp.bookHash, []);
        byHash.get(fp.bookHash).push(fp);
    }

    const exactGroups = [];
    const exactPairKeys = new Set();
    for (const [bookHash, members] of byHash.entries()) {
        if (members.length < 2) continue;
        members.sort((a, b) => compareZhCn(a.worldName, b.worldName));
        exactGroups.push({
            id: `exact:${bookHash}`,
            bookHash,
            entryCount: members[0].entryCount,
            nonEmptyCount: members[0].nonEmptyCount,
            books: members.map((m) => m.worldName),
        });
        for (let i = 0; i < members.length; i += 1) {
            for (let j = i + 1; j < members.length; j += 1) {
                const pairKey = [members[i].worldName, members[j].worldName].sort().join('\0');
                exactPairKeys.add(pairKey);
            }
        }
    }
    exactGroups.sort((a, b) => b.books.length - a.books.length || compareZhCn(a.books[0], b.books[0]));

    // 2. High similarity / containment pairs via inverted index on entry hashes (fast even for 500+ books)
    const hashToBookIdx = new Map();
    for (let i = 0; i < list.length; i += 1) {
        const fp = list[i];
        if (!fp.entryHashes || fp.entryHashes.size === 0) continue;
        for (const h of fp.entryHashes) {
            let arr = hashToBookIdx.get(h);
            if (!arr) {
                arr = [];
                hashToBookIdx.set(h, arr);
            }
            arr.push(i);
        }
    }

    const pairSharedCounts = new Map();
    for (const indices of hashToBookIdx.values()) {
        if (indices.length < 2 || indices.length > 80) continue;
        for (let a = 0; a < indices.length; a += 1) {
            for (let b = a + 1; b < indices.length; b += 1) {
                const i = indices[a];
                const j = indices[b];
                const key = `${i}:${j}`;
                pairSharedCounts.set(key, (pairSharedCounts.get(key) || 0) + 1);
            }
        }
    }

    const similarPairs = [];
    for (const [key, shared] of pairSharedCounts.entries()) {
        const [iStr, jStr] = key.split(':');
        const fpA = list[Number(iStr)];
        const fpB = list[Number(jStr)];
        const pairKey = [fpA.worldName, fpB.worldName].sort().join('\0');
        if (exactPairKeys.has(pairKey)) continue;

        const sizeA = fpA.entryHashes.size;
        const sizeB = fpB.entryHashes.size;
        const union = sizeA + sizeB - shared;
        const minSize = Math.min(sizeA, sizeB);
        if (union <= 0 || minSize <= 0) continue;

        const jaccard = shared / union;
        const containment = shared / minSize;
        if (jaccard < similarityThreshold && !(containment >= containmentThreshold && shared >= 2)) {
            continue;
        }
        const kind = containment >= 0.99 && sizeA !== sizeB
            ? (sizeA > sizeB ? 'contains-b' : 'contains-a')
            : (containment >= containmentThreshold && sizeA !== sizeB ? 'subset' : 'similar');

        similarPairs.push({
            bookA: fpA.worldName,
            bookB: fpB.worldName,
            countA: fpA.entryCount,
            countB: fpB.entryCount,
            sharedCount: shared,
            jaccard: Math.round(jaccard * 1000) / 1000,
            containment: Math.round(containment * 1000) / 1000,
            kind,
        });
    }

    similarPairs.sort((a, b) =>
        b.jaccard - a.jaccard ||
        b.containment - a.containment ||
        b.sharedCount - a.sharedCount ||
        compareZhCn(a.bookA, b.bookA)
    );
    if (similarPairs.length > maxSimilarPairs) {
        similarPairs.length = maxSimilarPairs;
    }

    // 3. Name variant groups (excluding groups already fully covered by one exactGroup)
    const byNormName = new Map();
    for (const fp of list) {
        if (!fp.normalizedName) continue;
        if (!byNormName.has(fp.normalizedName)) byNormName.set(fp.normalizedName, []);
        byNormName.get(fp.normalizedName).push(fp);
    }

    const nameVariantGroups = [];
    for (const [baseName, members] of byNormName.entries()) {
        if (members.length < 2) continue;
        const distinctHashes = new Set(members.map((m) => m.bookHash || `empty:${m.worldName}`));
        if (distinctHashes.size === 1 && members[0].bookHash) {
            // Already reported as a 100% exact duplicate group
            continue;
        }
        members.sort((a, b) => compareZhCn(a.worldName, b.worldName));
        nameVariantGroups.push({
            baseName,
            books: members.map((m) => ({
                worldName: m.worldName,
                entryCount: m.entryCount,
                totalChars: m.totalChars,
            })),
        });
    }
    nameVariantGroups.sort((a, b) => b.books.length - a.books.length || compareZhCn(a.baseName, b.baseName));

    return {
        scannedCount: list.length,
        exactGroups,
        similarPairs,
        nameVariantGroups,
    };
}

/**
 * Align entries of two worldbooks for dual-pane comparison and stitching.
 * Each input entry should have { uid, title, keys, content, disabled, constant, position, depth, order }.
 */
export function alignWorldbookEntriesForStitch(entriesA = [], entriesB = []) {
    const listA = (entriesA || []).map((e, idx) => ({
        ...e,
        uid: String(e?.uid ?? idx),
        title: String(e?.title ?? e?.comment ?? '').trim() || '(无标题)',
        _normTitle: normalizeEntryTitleKey(e?.title ?? e?.comment ?? ''),
        _normContent: normalizeEntryText(e?.content ?? ''),
        _contentHash: hashText64(normalizeEntryText(e?.content ?? '')),
    }));
    const listB = (entriesB || []).map((e, idx) => ({
        ...e,
        uid: String(e?.uid ?? idx),
        title: String(e?.title ?? e?.comment ?? '').trim() || '(无标题)',
        _normTitle: normalizeEntryTitleKey(e?.title ?? e?.comment ?? ''),
        _normContent: normalizeEntryText(e?.content ?? ''),
        _contentHash: hashText64(normalizeEntryText(e?.content ?? '')),
    }));

    const matchedA = new Map(); // idxA -> { idxB, status, titleDiffers }
    const matchedB = new Map(); // idxB -> { idxA, status, titleDiffers }

    // Pass 1: exact same normalized title + exact same normalized content
    for (let i = 0; i < listA.length; i += 1) {
        const a = listA[i];
        if (!a._normTitle) continue;
        for (let j = 0; j < listB.length; j += 1) {
            if (matchedB.has(j)) continue;
            const b = listB[j];
            if (a._normTitle === b._normTitle && a._normContent === b._normContent) {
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
        for (let j = 0; j < listB.length; j += 1) {
            if (matchedB.has(j)) continue;
            const b = listB[j];
            if (a._normTitle === b._normTitle) {
                matchedA.set(i, { idxB: j, status: 'modified', titleDiffers: false });
                matchedB.set(j, { idxA: i, status: 'modified', titleDiffers: false });
                break;
            }
        }
    }

    // Pass 3: exact same non-empty content even if title differs -> same (titleDiffers: true)
    for (let i = 0; i < listA.length; i += 1) {
        if (matchedA.has(i)) continue;
        const a = listA[i];
        if (!a._normContent) continue;
        for (let j = 0; j < listB.length; j += 1) {
            if (matchedB.has(j)) continue;
            const b = listB[j];
            if (b._normContent && a._contentHash === b._contentHash && a._normContent === b._normContent) {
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

/**
 * Lightweight line-level LCS diff with a hard complexity cap so very large entries
 * never stall mobile browsers.
 */
export function computeLineDiff(textA = '', textB = '', { maxCells = 160000 } = {}) {
    const linesA = String(textA ?? '').replace(/\r\n?/g, '\n').split('\n');
    const linesB = String(textB ?? '').replace(/\r\n?/g, '\n').split('\n');

    // Trim common prefix & suffix first to drastically shrink DP table
    let start = 0;
    const minLen = Math.min(linesA.length, linesB.length);
    while (start < minLen && linesA[start] === linesB[start]) start += 1;

    let endA = linesA.length - 1;
    let endB = linesB.length - 1;
    while (endA >= start && endB >= start && linesA[endA] === linesB[endB]) {
        endA -= 1;
        endB -= 1;
    }

    const result = [];
    for (let i = 0; i < start; i += 1) {
        result.push({ type: 'same', text: linesA[i], lineA: i + 1, lineB: i + 1 });
    }

    const midA = linesA.slice(start, endA + 1);
    const midB = linesB.slice(start, endB + 1);
    const m = midA.length;
    const n = midB.length;

    if (m === 0 && n === 0) {
        // identical
    } else if (m === 0) {
        for (let j = 0; j < n; j += 1) {
            result.push({ type: 'add', text: midB[j], lineA: null, lineB: start + j + 1 });
        }
    } else if (n === 0) {
        for (let i = 0; i < m; i += 1) {
            result.push({ type: 'del', text: midA[i], lineA: start + i + 1, lineB: null });
        }
    } else if (m * n > maxCells) {
        // Safe linear fallback when diff region is huge
        for (let i = 0; i < m; i += 1) {
            result.push({ type: 'del', text: midA[i], lineA: start + i + 1, lineB: null });
        }
        for (let j = 0; j < n; j += 1) {
            result.push({ type: 'add', text: midB[j], lineA: null, lineB: start + j + 1 });
        }
    } else {
        const dp = new Uint32Array((m + 1) * (n + 1));
        const stride = n + 1;
        for (let i = m - 1; i >= 0; i -= 1) {
            for (let j = n - 1; j >= 0; j -= 1) {
                if (midA[i] === midB[j]) {
                    dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
                } else {
                    const down = dp[(i + 1) * stride + j];
                    const right = dp[i * stride + (j + 1)];
                    dp[i * stride + j] = down >= right ? down : right;
                }
            }
        }
        let i = 0;
        let j = 0;
        while (i < m && j < n) {
            if (midA[i] === midB[j]) {
                result.push({ type: 'same', text: midA[i], lineA: start + i + 1, lineB: start + j + 1 });
                i += 1;
                j += 1;
            } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
                result.push({ type: 'del', text: midA[i], lineA: start + i + 1, lineB: null });
                i += 1;
            } else {
                result.push({ type: 'add', text: midB[j], lineA: null, lineB: start + j + 1 });
                j += 1;
            }
        }
        while (i < m) {
            result.push({ type: 'del', text: midA[i], lineA: start + i + 1, lineB: null });
            i += 1;
        }
        while (j < n) {
            result.push({ type: 'add', text: midB[j], lineA: null, lineB: start + j + 1 });
            j += 1;
        }
    }

    for (let i = endA + 1, j = endB + 1; i < linesA.length; i += 1, j += 1) {
        result.push({ type: 'same', text: linesA[i], lineA: i + 1, lineB: j + 1 });
    }

    return result;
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

function allocateUniqueCommentTitle(baseTitle, existingTitleKeys) {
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
