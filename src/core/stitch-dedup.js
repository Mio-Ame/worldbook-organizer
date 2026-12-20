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

/**
 * Database projections can be regenerated from the database and control metadata
 * does not carry lore. Imported external text is user content and remains part of
 * duplicate comparison and delete verification.
 *
 * `skipEntry` may return either a boolean predicate result or the database
 * classifier's category string.
 */
export function shouldSkipDedupEntry(entry, skipEntry) {
    if (typeof skipEntry !== 'function') return false;
    const result = skipEntry(entry);
    return result !== 'imported' && Boolean(result);
}

export function filterDedupComparableEntries(entries, skipEntry) {
    return (Array.isArray(entries) ? entries : []).filter((entry) => !shouldSkipDedupEntry(entry, skipEntry));
}

function filterFingerprintEntries(entries, skipEntry) {
    if (!entries || typeof entries !== 'object') return { entries, changed: false };
    if (Array.isArray(entries)) {
        const filtered = entries.filter((entry) => !entry || typeof entry !== 'object' || !shouldSkipDedupEntry(entry, skipEntry));
        return { entries: filtered.length === entries.length ? entries : filtered, changed: filtered.length !== entries.length };
    }
    const filtered = {};
    let changed = false;
    for (const [key, entry] of Object.entries(entries)) {
        if (entry && typeof entry === 'object' && shouldSkipDedupEntry(entry, skipEntry)) {
            changed = true;
            continue;
        }
        filtered[key] = entry;
    }
    return { entries: changed ? filtered : entries, changed };
}

function filterFingerprintPayload(payload, skipEntry) {
    if (typeof skipEntry !== 'function' || !payload || typeof payload !== 'object') return payload;
    let next = payload;
    const top = filterFingerprintEntries(payload.entries, skipEntry);
    if (top.changed) next = { ...next, entries: top.entries };
    const original = payload.originalData;
    if (original && typeof original === 'object') {
        const nested = filterFingerprintEntries(original.entries, skipEntry);
        if (nested.changed) next = { ...next, originalData: { ...original, entries: nested.entries } };
    }
    return next;
}

export async function verifySuggestedDuplicateDelete(name, suggestion, { load, isProtected, signal, skipEntry } = {}) {
    // WHY: digest matches are discovery hints. A live, lossless comparison must pass before
    // deleting a suggestion, even if a stale result or a digest collision put it in the group.
    const kept = canonicalWorldbook(filterFingerprintPayload(await load(suggestion.keep, { signal }), skipEntry));
    if (signal?.aborted || kept === null || hashText64(kept) !== suggestion.bookHash) {
        throw new Error('推荐保留的世界书已更改或无法读取');
    }
    const candidate = canonicalWorldbook(filterFingerprintPayload(await load(name, { signal }), skipEntry));
    if (signal?.aborted || candidate !== kept) throw new Error('建议删除的世界书已更改或无法读取');
    if (isProtected(name)) throw new Error('建议删除的世界书已启用全局或新建绑定');
}

/** Retain only scalar metadata and compact hashes after each book's raw JSON is read. */
export function buildWorldbookFingerprint(worldName, payload, options = {}) {
    const effectivePayload = filterFingerprintPayload(payload, options?.skipEntry);
    const entriesObj = effectivePayload?.entries && typeof effectivePayload.entries === 'object' ? effectivePayload.entries : {};
    const rawList = Object.values(entriesObj).filter((entry) => entry && typeof entry === 'object');
    const entryHashes = new Set();
    const entryHashCounts = new Map();
    let hasDuplicateHash = false;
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
        const previousCount = entryHashCounts.get(contentHash) || 0;
        if (previousCount > 0) hasDuplicateHash = true;
        entryHashCounts.set(contentHash, previousCount + 1);
    }

    const canonical = nonEmptyCount > 0 ? canonicalWorldbook(effectivePayload) : null;
    return {
        worldName: String(worldName ?? ''),
        normalizedName: normalizeBookNameBase(worldName),
        entryCount: rawList.length,
        nonEmptyCount,
        totalChars,
        bookHash: canonical === null ? '' : hashText64(canonical),
        entryHashes,
        // Most books have unique entry bodies; only keep the multiplicity map when it
        // actually carries information. This releases one Map of hashes per normal book.
        entryHashCounts: hasDuplicateHash ? entryHashCounts : null,
    };
}

function compareNames(a, b) {
    return compareZhCn(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

function entrySetSimilarity(fpA, fpB) {
    const hashesA = fpA?.entryHashes instanceof Set ? fpA.entryHashes : new Set(fpA?.entryHashes || []);
    const hashesB = fpB?.entryHashes instanceof Set ? fpB.entryHashes : new Set(fpB?.entryHashes || []);
    if (hashesA.size === 0 && hashesB.size === 0) return 1;
    const [smaller, larger] = hashesA.size <= hashesB.size ? [hashesA, hashesB] : [hashesB, hashesA];
    let shared = 0;
    for (const hash of smaller) {
        if (larger.has(hash)) shared += 1;
    }
    const union = hashesA.size + hashesB.size - shared;
    return union > 0 ? shared / union : 0;
}

/** Choose the safest copy to keep. */
export function chooseRecommendedKeepBook(bookNames = [], metaByName = new Map(), { preferLatest = false } = {}) {
    const list = [...(bookNames || [])];
    if (list.length <= 1) return list[0] || '';
    const hasCopySuffix = (name) => /(?:\(\d+\)|（\d+）|副本|copy|backup)/i.test(String(name ?? ''));
    const versionRank = (name) => {
        const text = String(name ?? '');
        const paren = /[（(]\s*(\d+)\s*[）)]\s*$/.exec(text);
        if (paren) return Number(paren[1]);
        const v = /(?:^|[\s_-])v(\d+(?:\.\d+)*)\s*$/i.exec(text);
        if (v) return Number(v[1].split('.').map((part, i) => Number(part) * (1000 ** (4 - i))).reduce((a, b) => a + b, 0));
        return null;
    };
    list.sort((a, b) => {
        const ma = metaByName.get(a) || {};
        const mb = metaByName.get(b) || {};
        if (Boolean(ma.isGlobal) !== Boolean(mb.isGlobal)) return ma.isGlobal ? -1 : 1;
        const boundA = Number(ma.boundCount || 0);
        const boundB = Number(mb.boundCount || 0);
        if (boundA !== boundB) return boundB - boundA;
        if (Boolean(ma.isPinned) !== Boolean(mb.isPinned)) return ma.isPinned ? -1 : 1;
        const importedA = Number.isFinite(Number(ma.latestImportMs)) ? Number(ma.latestImportMs) : 0;
        const importedB = Number.isFinite(Number(mb.latestImportMs)) ? Number(mb.latestImportMs) : 0;
        if (preferLatest && importedA !== importedB) return importedB - importedA;
        const cntA = Number(ma.entryCount || 0);
        const cntB = Number(mb.entryCount || 0);
        if (cntA !== cntB) return cntB - cntA;
        if (importedA !== importedB) return importedB - importedA;
        const rankA = versionRank(a);
        const rankB = versionRank(b);
        if (preferLatest) {
            // No-timestamp newest preference: explicit copies rank below the base name,
            // while (2) > (1) > base and v2 > base remain natural newest-first ordering.
            const latestRank = (name, rank) => (/(?:副本|copy|backup)/i.test(String(name ?? '')) ? -1 : (rank ?? 0));
            const latestA = latestRank(a, rankA);
            const latestB = latestRank(b, rankB);
            if (latestA !== latestB) return latestB - latestA;
        } else {
            if (rankA !== null && rankB !== null && rankA !== rankB) return rankB - rankA;
        }
        const suffixA = hasCopySuffix(a);
        const suffixB = hasCopySuffix(b);
        if (!preferLatest && suffixA !== suffixB) return suffixA ? 1 : -1;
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
    const reps = [];
    const repByHash = new Map();
    for (const fp of list) {
        if (fp.normalizedName) appendGroup(byNormName, fp.normalizedName, fp);
        if (fp.bookHash) {
            appendGroup(byHash, fp.bookHash, fp);
            let rep = repByHash.get(fp.bookHash);
            if (rep) {
                rep.members.push(fp);
                continue;
            }
            rep = { fp, members: [fp] };
            repByHash.set(fp.bookHash, rep);
            reps.push(rep);
        } else {
            reps.push({ fp, members: [fp] });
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
        const pairSimilarities = [];
        let similarityMin = 100;
        let similarityMax = 0;
        for (let i = 0; i < members.length; i += 1) {
            for (let j = i + 1; j < members.length; j += 1) {
                const similarity = Math.round(entrySetSimilarity(members[i], members[j]) * 100);
                pairSimilarities.push({
                    bookA: members[i].worldName,
                    bookB: members[j].worldName,
                    similarity,
                });
                if (similarity < similarityMin) similarityMin = similarity;
                if (similarity > similarityMax) similarityMax = similarity;
            }
        }
        const firstBook = members[0];
        const books = members.map((fp, index) => ({
            worldName: fp.worldName,
            entryCount: fp.entryCount,
            totalChars: fp.totalChars,
            similarityToFirst: index === 0 ? 100 : Math.round(entrySetSimilarity(fp, firstBook) * 100),
        }));
        nameVariantGroups.push({
            baseName,
            books,
            similarityMin,
            similarityMax,
            pairSimilarities,
        });
    }
    nameVariantGroups.sort((a, b) => b.books.length - a.books.length || compareNames(a.baseName, b.baseName));

    const postings = new Map();
    let operations = 0;
    for (const [index, rep] of reps.entries()) {
        for (const hash of rep.fp.entryHashes || []) {
            appendGroup(postings, hash, index);
            if (++operations % OPERATIONS_PER_BATCH === 0) yield;
        }
    }

    const results = new Map(thresholds.map((threshold) => [threshold, {
        scannedCount: list.length, exactGroups, similarPairs: [], nameVariantGroups,
    }]));
    if (maxSimilarPairs === 0 || reps.length <= 1) return results;

    // WHY: Collapse exact copies into one representative before intersecting postings,
    // then expand surviving candidate pairs so duplicate copies never pay O(K^2) work.
    const sharedCounts = new Uint32Array(reps.length);
    const candidates = [];
    for (const [i, repA] of reps.entries()) {
        const fpA = repA.fp;
        for (const hash of fpA.entryHashes || []) {
            const indices = postings.get(hash);
            for (let offset = indices.length - 1; offset >= 0 && indices[offset] > i; offset -= 1) {
                if (++operations % OPERATIONS_PER_BATCH === 0) yield;
                const j = indices[offset];
                if (sharedCounts[j] === 0) candidates.push(j);
                sharedCounts[j] += 1;
            }
            if (++operations % OPERATIONS_PER_BATCH === 0) yield;
        }
        for (const j of candidates) {
            const sharedCount = sharedCounts[j];
            sharedCounts[j] = 0;
            const repB = reps[j];
            const fpB = repB.fp;
            const sizeA = fpA.entryHashes.size;
            const sizeB = fpB.entryHashes.size;
            const jaccard = sharedCount / (sizeA + sizeB - sharedCount);
            const matchedEntryCount = countOneToOneEntryMatches(fpA, fpB);
            const smallEntryCount = Math.min(fpA.entryCount, fpB.entryCount);
            const largeEntryCount = Math.max(fpA.entryCount, fpB.entryCount);
            const containment = smallEntryCount > 0 ? matchedEntryCount / smallEntryCount : 0;
            const entryCountGap = largeEntryCount - smallEntryCount;
            const hasMaterialSizeGap = entryCountGap >= 5 || entryCountGap >= smallEntryCount * 0.1;
            const qualifiesByContainment = hasMaterialSizeGap && containment >= Math.max(0.9, containmentThreshold);
            const passing = [];
            for (const [threshold, result] of results) {
                if (jaccard >= threshold || qualifiesByContainment) passing.push(result);
            }
            if (passing.length > 0) {
                for (const mA of repA.members) {
                    for (const mB of repB.members) {
                        const [first, second] = compareNames(mA.worldName, mB.worldName) <= 0 ? [mA, mB] : [mB, mA];
                        const pair = makeSimilarPair(
                            first, second, first.entryCount, second.entryCount,
                            sharedCount, matchedEntryCount, jaccard, containment, qualifiesByContainment,
                        );
                        for (const result of passing) {
                            addTopPair(result.similarPairs, pair, maxSimilarPairs);
                        }
                    }
                }
            }
            if (++operations % OPERATIONS_PER_BATCH === 0) yield;
        }
        candidates.length = 0;
    }
    return results;
}

function countOneToOneEntryMatches(fpA, fpB) {
    const hashesA = fpA.entryHashes instanceof Set ? fpA.entryHashes : new Set(fpA.entryHashes || []);
    const hashesB = fpB.entryHashes instanceof Set ? fpB.entryHashes : new Set(fpB.entryHashes || []);
    const countsA = fpA.entryHashCounts || null;
    const countsB = fpB.entryHashCounts || null;
    if (!countsA || !countsB) {
        // A missing count map means every hash in that book is unique.
        const [setSmaller, setLarger] = hashesA.size <= hashesB.size ? [hashesA, hashesB] : [hashesB, hashesA];
        let matched = 0;
        for (const hash of setSmaller) {
            if (setLarger.has(hash)) matched += 1;
        }
        return matched;
    }
    let matched = 0;
    const [smaller, larger] = countsA.size <= countsB.size ? [countsA, countsB] : [countsB, countsA];
    for (const [hash, count] of smaller) matched += Math.min(count, larger.get(hash) || 0);
    return matched;
}

function makeSimilarPair(fpA, fpB, sizeA, sizeB, sharedCount, matchedEntryCount, jaccard, containment, qualifiesByContainment) {
    const fullContainment = qualifiesByContainment
        && matchedEntryCount === Math.min(sizeA, sizeB) && sizeA !== sizeB;
    const kind = fullContainment ? (sizeA > sizeB ? 'contains-b' : 'contains-a')
        : (qualifiesByContainment ? 'subset' : 'similar');
    const round = (value) => Math.round(value * 1000) / 1000;
    return {
        bookA: fpA.worldName,
        bookB: fpB.worldName,
        countA: fpA.entryCount,
        countB: fpB.entryCount,
        sharedCount,
        matchedEntryCount,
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

const nowMs = () => globalThis.performance?.now?.() ?? Date.now();

/** Cache a bounded result for each interactive threshold in a single pass. */
export async function scoreDuplicateWorldbooks(fingerprints = [], {
    thresholds = [0.6], containmentThreshold = 0.8, maxSimilarPairs = 120, signal,
} = {}) {
    const scan = scanDuplicates(fingerprints, thresholds, containmentThreshold, maxSimilarPairs);
    let firstTurn = true;
    while (!signal?.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (signal?.aborted) break;
        if (firstTurn) {
            firstTurn = false;
            const step = scan.next();
            if (step.done) return step.value;
            continue;
        }
        const deadline = nowMs() + 8;
        do {
            const step = scan.next();
            if (step.done) return step.value;
        } while (!signal?.aborted && nowMs() < deadline);
    }
    return null;
}
