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

        const jaccardRounded = Math.round(jaccard * 1000) / 1000;
        const containmentRounded = Math.round(containment * 1000) / 1000;
        const similarity = (kind === 'contains-a' || kind === 'contains-b')
            ? containmentRounded
            : jaccardRounded;

        similarPairs.push({
            bookA: fpA.worldName,
            bookB: fpB.worldName,
            countA: fpA.entryCount,
            countB: fpB.entryCount,
            sharedCount: shared,
            jaccard: jaccardRounded,
            containment: containmentRounded,
            similarity,
            kind,
        });
    }

    similarPairs.sort((a, b) =>
        b.similarity - a.similarity ||
        b.sharedCount - a.sharedCount ||
        b.jaccard - a.jaccard ||
        b.containment - a.containment ||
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
    const normalizeDisabled = (e) => {
        if (e?.disabled !== undefined) return Boolean(e.disabled);
        if (e?.disable !== undefined) return Boolean(e.disable);
        if (e?.enabled !== undefined) return !e.enabled;
        return false;
    };

    const listA = (entriesA || []).map((e, idx) => ({
        ...e,
        uid: String(e?.uid ?? idx),
        disabled: normalizeDisabled(e),
        title: String(e?.title ?? e?.comment ?? '').trim() || '(无标题)',
        _normTitle: normalizeEntryTitleKey(e?.title ?? e?.comment ?? ''),
        _normContent: normalizeEntryText(e?.content ?? ''),
        _contentHash: hashText64(normalizeEntryText(e?.content ?? '')),
    }));
    const listB = (entriesB || []).map((e, idx) => ({
        ...e,
        uid: String(e?.uid ?? idx),
        disabled: normalizeDisabled(e),
        title: String(e?.title ?? e?.comment ?? '').trim() || '(无标题)',
        _normTitle: normalizeEntryTitleKey(e?.title ?? e?.comment ?? ''),
        _normContent: normalizeEntryText(e?.content ?? ''),
        _contentHash: hashText64(normalizeEntryText(e?.content ?? '')),
    }));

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

const INLINE_DIFF_TOKEN_RE = /[A-Za-z0-9_]+|[ \t]+|[\s\S]/g;

function tokenizeDiffLine(line) {
    const s = String(line ?? '');
    if (!s) return [];
    return s.match(INLINE_DIFF_TOKEN_RE) || [];
}

function pushMergedSegment(list, type, text) {
    if (!text) return;
    const last = list[list.length - 1];
    if (last && last.type === type) {
        last.text += text;
    } else {
        list.push({ type, text });
    }
}

/**
 * Character/word-level inline diff between two single lines.
 * Returns `{ leftSegments, rightSegments }` where `type` is `'same' | 'del' | 'add'`.
 */
export function computeInlineTokenDiff(lineA = '', lineB = '', { maxCells = 60000 } = {}) {
    const aStr = String(lineA ?? '');
    const bStr = String(lineB ?? '');
    if (aStr === bStr) {
        return {
            leftSegments: aStr ? [{ type: 'same', text: aStr }] : [],
            rightSegments: bStr ? [{ type: 'same', text: bStr }] : [],
        };
    }
    const toksA = tokenizeDiffLine(aStr);
    const toksB = tokenizeDiffLine(bStr);

    let start = 0;
    const minLen = Math.min(toksA.length, toksB.length);
    while (start < minLen && toksA[start] === toksB[start]) start += 1;

    let endA = toksA.length - 1;
    let endB = toksB.length - 1;
    while (endA >= start && endB >= start && toksA[endA] === toksB[endB]) {
        endA -= 1;
        endB -= 1;
    }

    const leftSegments = [];
    const rightSegments = [];
    if (start > 0) {
        const prefixText = toksA.slice(0, start).join('');
        pushMergedSegment(leftSegments, 'same', prefixText);
        pushMergedSegment(rightSegments, 'same', prefixText);
    }

    const midA = toksA.slice(start, endA + 1);
    const midB = toksB.slice(start, endB + 1);
    const m = midA.length;
    const n = midB.length;

    if (m === 0 && n > 0) {
        pushMergedSegment(rightSegments, 'add', midB.join(''));
    } else if (n === 0 && m > 0) {
        pushMergedSegment(leftSegments, 'del', midA.join(''));
    } else if (m > 0 && n > 0) {
        if (m * n > maxCells) {
            pushMergedSegment(leftSegments, 'del', midA.join(''));
            pushMergedSegment(rightSegments, 'add', midB.join(''));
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
                    pushMergedSegment(leftSegments, 'same', midA[i]);
                    pushMergedSegment(rightSegments, 'same', midB[j]);
                    i += 1;
                    j += 1;
                } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
                    pushMergedSegment(leftSegments, 'del', midA[i]);
                    i += 1;
                } else {
                    pushMergedSegment(rightSegments, 'add', midB[j]);
                    j += 1;
                }
            }
            while (i < m) {
                pushMergedSegment(leftSegments, 'del', midA[i]);
                i += 1;
            }
            while (j < n) {
                pushMergedSegment(rightSegments, 'add', midB[j]);
                j += 1;
            }
        }
    }

    if (endA + 1 < toksA.length) {
        const suffixText = toksA.slice(endA + 1).join('');
        pushMergedSegment(leftSegments, 'same', suffixText);
        pushMergedSegment(rightSegments, 'same', suffixText);
    }

    // WHY: Incidental punctuation and single-character matches obscure heavily rewritten lines.
    const compact = (segments, changedType) => {
        const result = [];
        segments.forEach((seg, index) => {
            const isolated = seg.type === 'same'
                && segments[index - 1]?.type === changedType
                && segments[index + 1]?.type === changedType
                && ([...seg.text.trim()].length <= 1 || !/[\p{L}\p{N}]/u.test(seg.text));
            pushMergedSegment(result, isolated ? changedType : seg.type, seg.text);
        });
        return result;
    };
    const left = compact(leftSegments, 'del');
    const right = compact(rightSegments, 'add');
    const meaningfulLength = (text) => (text.match(/[\p{L}\p{N}\p{S}]/gu) || []).length;
    const length = meaningfulLength(aStr) + meaningfulLength(bStr);
    const shared = [...left, ...right].reduce((sum, seg) => sum + (seg.type === 'same' ? meaningfulLength(seg.text) : 0), 0);
    if (aStr && bStr && length > 0 && shared / length < 0.45) {
        return { leftSegments: [{ type: 'del', text: aStr }], rightSegments: [{ type: 'add', text: bStr }] };
    }
    return { leftSegments: left, rightSegments: right };
}

/**
 * Line diff augmented with per-line character/word `segments` for paired `del`/`add` hunks
 * so UI highlights only the exact changed spans rather than whole unchanged sentences.
 */
export function computeDetailedLineDiff(textA = '', textB = '', options = {}) {
    const rawOps = computeLineDiff(textA, textB, options);
    const out = rawOps.map((op) => ({ ...op }));
    let idx = 0;
    while (idx < out.length) {
        if (out[idx].type === 'same') {
            idx += 1;
            continue;
        }
        const dels = [];
        const adds = [];
        while (idx < out.length && out[idx].type !== 'same') {
            if (out[idx].type === 'del') dels.push(out[idx]);
            else adds.push(out[idx]);
            idx += 1;
        }
        const pairCount = Math.min(dels.length, adds.length);
        for (let k = 0; k < pairCount; k += 1) {
            const { leftSegments, rightSegments } = computeInlineTokenDiff(dels[k].text, adds[k].text);
            dels[k].pairedModified = true;
            dels[k].segments = leftSegments;
            adds[k].pairedModified = true;
            adds[k].segments = rightSegments;
        }
    }
    return out;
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
// Side-by-side diff builder (for independent full-width Compare & Diff view)
// ============================================================================

/**
 * Convert `computeLineDiff` output into aligned side-by-side rows where
 * contiguous del/add blocks are paired row-by-row for easy visual comparison.
 */
export function computeSideBySideDiff(textA = '', textB = '', options = {}) {
    const lines = computeLineDiff(textA, textB, options);
    const rows = [];
    let i = 0;
    while (i < lines.length) {
        const cur = lines[i];
        if (cur.type === 'same') {
            rows.push({
                left: { lineNo: cur.lineA, text: cur.text, type: 'same' },
                right: { lineNo: cur.lineB, text: cur.text, type: 'same' },
            });
            i += 1;
            continue;
        }
        const dels = [];
        const adds = [];
        while (i < lines.length && lines[i].type !== 'same') {
            if (lines[i].type === 'del') dels.push(lines[i]);
            else adds.push(lines[i]);
            i += 1;
        }
        const maxLen = Math.max(dels.length, adds.length);
        for (let k = 0; k < maxLen; k += 1) {
            const d = dels[k] || null;
            const a = adds[k] || null;
            rows.push({
                left: d ? { lineNo: d.lineA, text: d.text, type: 'del' } : { lineNo: null, text: '', type: 'empty' },
                right: a ? { lineNo: a.lineB, text: a.text, type: 'add' } : { lineNo: null, text: '', type: 'empty' },
            });
        }
    }
    return rows;
}

// ============================================================================
// SillyTavern / TauriTavern OpenAI Preset normalization & WB <-> Preset mapping
// ============================================================================

const PRESET_DEFAULT_CHAR_ID = 100001;
const VALID_PRESET_ROLES = new Set(['system', 'user', 'assistant']);

export function normalizePresetRole(role) {
    if (role === 1 || role === '1') return 'user';
    if (role === 2 || role === '2') return 'assistant';
    const clean = String(role ?? '').trim().toLowerCase();
    return VALID_PRESET_ROLES.has(clean) ? clean : 'system';
}

function presetRoleToWorldbookRole(role) {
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

export const FAVORITE_GROUP_ALL = '__all__';
export const FAVORITE_GROUP_UNGROUPED = '__ungrouped__';

export function buildFavoriteEntryOriginKey(sourceKind, sourceName, sourceUid) {
    const kind = sourceKind === 'preset' ? 'preset' : 'worldbook';
    return `${kind}::${String(sourceName ?? '').trim()}::${String(sourceUid ?? '').trim()}`;
}

export function findFavoriteEntryByOrigin(settings, sourceKind, sourceName, sourceUid) {
    const list = Array.isArray(settings?.favoriteEntries) ? settings.favoriteEntries : [];
    const targetKey = buildFavoriteEntryOriginKey(sourceKind, sourceName, sourceUid);
    return list.find((f) => buildFavoriteEntryOriginKey(f.sourceKind, f.sourceName, f.sourceUid) === targetKey) || null;
}

export function isEntryFavorited(settings, sourceKind, sourceName, sourceUid) {
    return Boolean(findFavoriteEntryByOrigin(settings, sourceKind, sourceName, sourceUid));
}

function createFavoriteRecordId(existingIds) {
    let candidate = `fav_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    while (existingIds.has(candidate)) {
        candidate = `fav_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    }
    return candidate;
}

export function toggleFavoriteEntry(settings, { sourceKind = 'worldbook', sourceName = '', entry = null, groupId = '' } = {}) {
    if (!settings || typeof settings !== 'object' || !entry) {
        return { ok: false, starred: false };
    }
    if (!Array.isArray(settings.favoriteEntries)) settings.favoriteEntries = [];
    if (!Array.isArray(settings.favoriteEntryGroups)) settings.favoriteEntryGroups = [];

    const kind = sourceKind === 'preset' ? 'preset' : 'worldbook';
    const cleanName = String(sourceName ?? '').trim();
    const uid = String(entry.uid ?? entry.identifier ?? '').trim();
    const originKey = buildFavoriteEntryOriginKey(kind, cleanName, uid);

    const existingIdx = settings.favoriteEntries.findIndex(
        (f) => buildFavoriteEntryOriginKey(f.sourceKind, f.sourceName, f.sourceUid) === originKey,
    );
    if (existingIdx >= 0) {
        const [removed] = settings.favoriteEntries.splice(existingIdx, 1);
        return { ok: true, starred: false, removed };
    }

    const validGroupIds = new Set(settings.favoriteEntryGroups.map((g) => g.id));
    const cleanGroupId = typeof groupId === 'string' && validGroupIds.has(groupId.trim()) ? groupId.trim() : '';
    const existingIds = new Set(settings.favoriteEntries.map((f) => f.id));
    const now = Date.now();
    const favorite = {
        id: createFavoriteRecordId(existingIds),
        groupId: cleanGroupId,
        sourceKind: kind,
        sourceName: cleanName,
        sourceUid: uid,
        title: String(entry.title ?? entry.comment ?? entry.name ?? '').trim() || '(无标题)',
        content: String(entry.content ?? ''),
        disabled: Boolean(entry.disabled ?? entry.disable),
        constant: entry.constant !== undefined ? Boolean(entry.constant) : true,
        keys: Array.isArray(entry.keys) ? entry.keys.map((k) => String(k ?? '').trim()).filter(Boolean) : [],
        secondaryKeys: Array.isArray(entry.secondaryKeys) ? entry.secondaryKeys.map((k) => String(k ?? '').trim()).filter(Boolean) : [],
        position: Number.isFinite(Number(entry.position)) ? Number(entry.position) : 0,
        depth: Number.isFinite(Number(entry.depth)) ? Number(entry.depth) : 4,
        order: Number.isFinite(Number(entry.order)) ? Number(entry.order) : 100,
        role: normalizePresetRole(entry.role),
        createdAt: now,
        updatedAt: now,
    };
    settings.favoriteEntries.push(favorite);
    return { ok: true, starred: true, favorite };
}

export function upsertFavoriteEntrySnapshot(settings, { sourceKind = 'worldbook', sourceName = '', entry = null, groupId = '' } = {}) {
    if (!settings || typeof settings !== 'object' || !entry) return { ok: false };
    if (!Array.isArray(settings.favoriteEntries)) settings.favoriteEntries = [];
    if (!Array.isArray(settings.favoriteEntryGroups)) settings.favoriteEntryGroups = [];

    const kind = sourceKind === 'preset' ? 'preset' : 'worldbook';
    const cleanName = String(sourceName ?? '').trim();
    const uid = String(entry.uid ?? entry.identifier ?? '').trim();
    const existing = findFavoriteEntryByOrigin(settings, kind, cleanName, uid);
    const validGroupIds = new Set(settings.favoriteEntryGroups.map((g) => g.id));
    const cleanGroupId = typeof groupId === 'string' && validGroupIds.has(groupId.trim()) ? groupId.trim() : '';

    if (existing) {
        existing.title = String(entry.title ?? entry.comment ?? entry.name ?? existing.title).trim() || '(无标题)';
        existing.content = String(entry.content ?? '');
        existing.disabled = Boolean(entry.disabled ?? entry.disable);
        if (cleanGroupId) existing.groupId = cleanGroupId;
        existing.updatedAt = Date.now();
        return { ok: true, created: false, favorite: existing };
    }
    const res = toggleFavoriteEntry(settings, { sourceKind: kind, sourceName: cleanName, entry, groupId: cleanGroupId });
    return { ok: res.ok, created: true, favorite: res.favorite };
}

export function removeFavoriteEntryById(settings, favoriteId) {
    if (!settings || !Array.isArray(settings.favoriteEntries)) return { ok: false };
    const id = String(favoriteId ?? '').trim();
    const idx = settings.favoriteEntries.findIndex((f) => f.id === id);
    if (idx < 0) return { ok: false };
    const [removed] = settings.favoriteEntries.splice(idx, 1);
    return { ok: true, removed };
}

export function addFavoriteEntryGroup(settings, name) {
    if (!settings || typeof settings !== 'object') return { ok: false, error: '配置无效' };
    const clean = String(name ?? '').trim();
    if (!clean) return { ok: false, error: '收藏分组名称不能为空' };
    if (!Array.isArray(settings.favoriteEntryGroups)) settings.favoriteEntryGroups = [];
    const dup = settings.favoriteEntryGroups.find((g) => g.name.toLowerCase() === clean.toLowerCase());
    if (dup) return { ok: false, error: `已存在同名收藏分组「${dup.name}」` };
    const id = `fg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const group = { id, name: clean };
    settings.favoriteEntryGroups.push(group);
    return { ok: true, group };
}

export function renameFavoriteEntryGroup(settings, groupId, nextName) {
    if (!settings || !Array.isArray(settings.favoriteEntryGroups)) return { ok: false, error: '分组不存在' };
    const id = String(groupId ?? '').trim();
    const clean = String(nextName ?? '').trim();
    if (!clean) return { ok: false, error: '收藏分组名称不能为空' };
    const target = settings.favoriteEntryGroups.find((g) => g.id === id);
    if (!target) return { ok: false, error: '未找到指定收藏分组' };
    const dup = settings.favoriteEntryGroups.find((g) => g.id !== id && g.name.toLowerCase() === clean.toLowerCase());
    if (dup) return { ok: false, error: `已存在同名收藏分组「${dup.name}」` };
    target.name = clean;
    return { ok: true, group: target };
}

export function deleteFavoriteEntryGroup(settings, groupId) {
    if (!settings || !Array.isArray(settings.favoriteEntryGroups)) return { ok: false, error: '分组不存在' };
    const id = String(groupId ?? '').trim();
    const idx = settings.favoriteEntryGroups.findIndex((g) => g.id === id);
    if (idx < 0) return { ok: false, error: '未找到指定收藏分组' };
    const [removed] = settings.favoriteEntryGroups.splice(idx, 1);
    if (Array.isArray(settings.favoriteEntries)) {
        for (const fav of settings.favoriteEntries) {
            if (fav.groupId === id) fav.groupId = '';
        }
    }
    return { ok: true, removed };
}

export function moveFavoriteEntryToGroup(settings, favoriteId, groupId) {
    if (!settings || !Array.isArray(settings.favoriteEntries)) return { ok: false, error: '收藏条目不存在' };
    const id = String(favoriteId ?? '').trim();
    const fav = settings.favoriteEntries.find((f) => f.id === id);
    if (!fav) return { ok: false, error: '未找到收藏条目' };
    const cleanGroupId = String(groupId ?? '').trim();
    if (!cleanGroupId || cleanGroupId === FAVORITE_GROUP_UNGROUPED) {
        fav.groupId = '';
        fav.updatedAt = Date.now();
        return { ok: true, favorite: fav };
    }
    const valid = (settings.favoriteEntryGroups || []).some((g) => g.id === cleanGroupId);
    if (!valid) return { ok: false, error: '目标收藏分组不存在' };
    fav.groupId = cleanGroupId;
    fav.updatedAt = Date.now();
    return { ok: true, favorite: fav };
}

export function extractFavoriteEntriesForStitch(settings, groupFilter = FAVORITE_GROUP_ALL) {
    const list = Array.isArray(settings?.favoriteEntries) ? settings.favoriteEntries : [];
    const filter = String(groupFilter ?? FAVORITE_GROUP_ALL).trim() || FAVORITE_GROUP_ALL;
    return list
        .filter((f) => {
            if (filter === FAVORITE_GROUP_ALL) return true;
            if (filter === FAVORITE_GROUP_UNGROUPED) return !f.groupId;
            return f.groupId === filter;
        })
        .map((f) => ({
            uid: f.id,
            favoriteId: f.id,
            title: f.title || '(无标题)',
            content: String(f.content ?? ''),
            disabled: Boolean(f.disabled),
            constant: f.constant !== undefined ? Boolean(f.constant) : true,
            keys: Array.isArray(f.keys) ? [...f.keys] : [],
            secondaryKeys: Array.isArray(f.secondaryKeys) ? [...f.secondaryKeys] : [],
            position: Number.isFinite(Number(f.position)) ? Number(f.position) : 0,
            depth: Number.isFinite(Number(f.depth)) ? Number(f.depth) : 4,
            order: Number.isFinite(Number(f.order)) ? Number(f.order) : 100,
            role: normalizePresetRole(f.role),
            sourceKind: f.sourceKind === 'preset' ? 'preset' : 'worldbook',
            sourceName: String(f.sourceName ?? ''),
            sourceUid: String(f.sourceUid ?? ''),
            groupId: String(f.groupId ?? ''),
            isFavoriteItem: true,
        }));
}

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
