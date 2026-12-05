import { compareZhCn } from './settings.js';
import { hashText64, normalizeEntryText, normalizeEntryTitleKey } from './stitch-text.js';

/** Strip common numeric version and copy suffixes for the separate name-variant view. */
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
    return keys.map((k) => String(k ?? '').trim().toLowerCase()).filter(Boolean).sort().join('|');
}

function canonicalJson(value, worldbook = false, inEntryMap = false) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
    const keys = Object.keys(value);
    if (!inEntryMap) keys.sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' +
        canonicalJson(value[key], false, worldbook && key === 'entries')).join(',') + '}';
}

function canonicalWorldbook(payload) {
    const entries = payload?.entries;
    if (!entries || typeof entries !== 'object' || Object.values(entries).some((entry) =>
        !entry || typeof entry !== 'object' || Array.isArray(entry))) {
        return null;
    }
    // WHY: normalized text is suitable for similarity only. Entry map order, raw strings and
    // all persisted host options participate in the fingerprint used for delete suggestions.
    try {
        return canonicalJson(payload, true);
    } catch {
        return null;
    }
}

export async function verifySuggestedDuplicateDelete(name, suggestion, { load, isProtected, signal }) {
    // WHY: digest matches are discovery hints. A live, lossless comparison must pass before
    // deleting a suggestion, even if a stale result or a digest collision put it in the group.
    const kept = canonicalWorldbook(await load(suggestion.keep, { signal }));
    if (signal.aborted || kept === null || hashText64(kept) !== suggestion.bookHash) {
        throw new Error('推荐保留的世界书已更改或无法读取');
    }
    const candidate = canonicalWorldbook(await load(name, { signal }));
    if (signal.aborted || candidate !== kept) throw new Error('建议删除的世界书已更改或无法读取');
    if (isProtected(name)) throw new Error('建议删除的世界书已启用全局或新建绑定');
}

/** Retain only scalar metadata and compact hashes after each book's raw JSON is read. */
export function buildWorldbookFingerprint(worldName, payload) {
    const entriesObj = payload?.entries && typeof payload.entries === 'object' ? payload.entries : {};
    const rawList = Object.values(entriesObj).filter((entry) => entry && typeof entry === 'object');
    const entryHashes = new Set();
    let nonEmptyCount = 0;
    let totalChars = 0;

    for (const raw of rawList) {
        const title = normalizeEntryTitleKey(raw.comment ?? raw.title ?? '');
        const content = normalizeEntryText(raw.content ?? '');
        const keysSig = entryKeysSignature(raw);
        totalChars += content.length;
        if (!title && !content && !keysSig) continue;
        nonEmptyCount += 1;
        const contentHash = content ? hashText64(content) : hashText64('title:' + title + '|keys:' + keysSig);
        entryHashes.add(contentHash);
    }

    const canonical = nonEmptyCount > 0 ? canonicalWorldbook(payload) : null;
    return {
        worldName: String(worldName ?? ''),
        normalizedName: normalizeBookNameBase(worldName),
        entryCount: rawList.length,
        nonEmptyCount,
        totalChars,
        bookHash: canonical === null ? '' : hashText64(canonical),
        entryHashes,
    };
}

function compareNames(a, b) {
    return compareZhCn(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Choose the safest copy to keep. */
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
        if (boundA !== boundB) return boundB - boundA;
        if (Boolean(ma.isPinned) !== Boolean(mb.isPinned)) return ma.isPinned ? -1 : 1;
        const cntA = Number(ma.entryCount || 0);
        const cntB = Number(mb.entryCount || 0);
        if (cntA !== cntB) return cntB - cntA;
        const suffixA = hasCopySuffix(a);
        const suffixB = hasCopySuffix(b);
        if (suffixA !== suffixB) return suffixA ? 1 : -1;
        return compareNames(a, b);
    });
    return list[0];
}

function appendGroup(groups, key, member) {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(member);
}

function compareSimilarPairs(a, b) {
    return b.similarity - a.similarity || b.sharedCount - a.sharedCount || b.jaccard - a.jaccard ||
        b.containment - a.containment || compareNames(a.bookA, b.bookA) || compareNames(a.bookB, b.bookB);
}

function addTopPair(pairs, pair, limit) {
    if (limit === 0 || (pairs.length >= limit && compareSimilarPairs(pair, pairs.at(-1)) >= 0)) return;
    let low = 0;
    let high = pairs.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (compareSimilarPairs(pair, pairs[mid]) < 0) high = mid;
        else low = mid + 1;
    }
    pairs.splice(low, 0, pair);
    if (pairs.length > limit) pairs.pop();
}

const OPERATIONS_PER_BATCH = 4096;

function* scanDuplicates(fingerprints, thresholds, containmentThreshold, maxSimilarPairs) {
    const list = (fingerprints || []).filter((fp) => fp?.worldName).sort((a, b) => compareNames(a.worldName, b.worldName));
    const byHash = new Map();
    const byNormName = new Map();
    const postings = new Map();
    let operations = 0;
    for (const [index, fp] of list.entries()) {
        if (fp.bookHash) appendGroup(byHash, fp.bookHash, fp);
        if (fp.normalizedName) appendGroup(byNormName, fp.normalizedName, fp);
        for (const hash of fp.entryHashes || []) {
            appendGroup(postings, hash, index);
            if (++operations % OPERATIONS_PER_BATCH === 0) yield;
        }
    }

    const exactGroups = [];
    for (const [bookHash, members] of byHash) {
        if (members.length < 2) continue;
        exactGroups.push({
            id: 'exact:' + bookHash,
            bookHash,
            entryCount: members[0].entryCount,
            nonEmptyCount: members[0].nonEmptyCount,
            books: members.map((fp) => fp.worldName),
        });
    }
    exactGroups.sort((a, b) => b.books.length - a.books.length || compareNames(a.books[0], b.books[0]));

    const nameVariantGroups = [];
    for (const [baseName, members] of byNormName) {
        if (members.length < 2) continue;
        const firstHash = members[0].bookHash;
        if (firstHash && members.every((fp) => fp.bookHash === firstHash)) continue;
        nameVariantGroups.push({
            baseName,
            books: members.map(({ worldName, entryCount, totalChars }) => ({ worldName, entryCount, totalChars })),
        });
    }
    nameVariantGroups.sort((a, b) => b.books.length - a.books.length || compareNames(a.baseName, b.baseName));

    const results = new Map(thresholds.map((threshold) => [threshold, {
        scannedCount: list.length, exactGroups, similarPairs: [], nameVariantGroups,
    }]));
    if (maxSimilarPairs === 0 || byHash.size === 1 && byHash.values().next().value.length === list.length) return results;

    // WHY: common hashes count too. Keep candidate counts for just one book and compare the
    // exact group hashes directly, so neither common nor exact pairs require quadratic storage.
    const sharedCounts = new Uint32Array(list.length);
    const candidates = [];
    for (const [i, fpA] of list.entries()) {
        for (const hash of fpA.entryHashes || []) {
            const indices = postings.get(hash);
            for (let offset = indices.length - 1; offset >= 0 && indices[offset] > i; offset -= 1) {
                if (++operations % OPERATIONS_PER_BATCH === 0) yield;
                const j = indices[offset];
                if (fpA.bookHash && fpA.bookHash === list[j].bookHash) continue;
                if (sharedCounts[j] === 0) candidates.push(j);
                sharedCounts[j] += 1;
            }
            if (++operations % OPERATIONS_PER_BATCH === 0) yield;
        }
        for (const j of candidates) {
            const sharedCount = sharedCounts[j];
            sharedCounts[j] = 0;
            const fpB = list[j];
            const sizeA = fpA.entryHashes.size;
            const sizeB = fpB.entryHashes.size;
            const jaccard = sharedCount / (sizeA + sizeB - sharedCount);
            const containment = sharedCount / Math.min(sizeA, sizeB);
            const qualifiesByContainment = containment >= containmentThreshold && sharedCount >= 2;
            let pair;
            for (const [threshold, result] of results) {
                if (jaccard < threshold && !qualifiesByContainment) continue;
                pair ??= makeSimilarPair(fpA, fpB, sizeA, sizeB, sharedCount, jaccard, containment, containmentThreshold);
                addTopPair(result.similarPairs, pair, maxSimilarPairs);
            }
            if (++operations % OPERATIONS_PER_BATCH === 0) yield;
        }
        candidates.length = 0;
    }
    return results;
}

function makeSimilarPair(fpA, fpB, sizeA, sizeB, sharedCount, jaccard, containment, containmentThreshold) {
    const fullContainment = containment >= 0.99 && sizeA !== sizeB;
    const kind = fullContainment ? (sizeA > sizeB ? 'contains-b' : 'contains-a')
        : (containment >= containmentThreshold && sizeA !== sizeB ? 'subset' : 'similar');
    const round = (value) => Math.round(value * 1000) / 1000;
    return {
        bookA: fpA.worldName,
        bookB: fpB.worldName,
        countA: fpA.entryCount,
        countB: fpB.entryCount,
        sharedCount,
        jaccard: round(jaccard),
        containment: round(containment),
        similarity: round(fullContainment ? containment : jaccard),
        kind,
    };
}

export function detectDuplicateWorldbooks(fingerprints = [], {
    similarityThreshold = 0.6, containmentThreshold = 0.8, maxSimilarPairs = 120,
} = {}) {
    const scan = scanDuplicates(fingerprints, [similarityThreshold], containmentThreshold, maxSimilarPairs);
    let step = scan.next();
    while (!step.done) step = scan.next();
    return step.value.get(similarityThreshold);
}

/** Cache a bounded result for each interactive threshold in a single pass. */
export async function scoreDuplicateWorldbooks(fingerprints = [], {
    thresholds = [0.6], containmentThreshold = 0.8, maxSimilarPairs = 120, signal,
} = {}) {
    const scan = scanDuplicates(fingerprints, thresholds, containmentThreshold, maxSimilarPairs);
    while (!signal?.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (signal?.aborted) break;
        const step = scan.next();
        if (step.done) return step.value;
    }
    return null;
}
