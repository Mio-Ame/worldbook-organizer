/**
 * Pure domain logic and lightweight in-memory snapshot store for the on-demand
 * Worldbook Token Inspector panel.
 *
 * Design guarantees:
 * - Zero DOM dependency, zero polling, zero startup preload.
 * - Last-activated snapshot retains ONLY `{ bookName, uid }` references (never entry text).
 * - Token counting strips raw `content` immediately from returned entries so GC can reclaim
 *   worldbook payloads right after counting finishes.
 */

import { charaFileName } from './settings.js';
import { parseOptionalFiniteNumber } from './entries.js';

export const MAX_ACTIVATED_SNAPSHOT_ITEMS = 2000;

const CJK_CHAR_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/g;

/** @type {{ recordedAt: number, items: Array<{ bookName: string, uid: string }>, keys: Set<string> } | null} */
let _lastActivatedSnapshot = null;

/**
 * Extract deduplicated `{ bookName, uid }` pairs from a host `WORLD_INFO_ACTIVATED` payload.
 * Never retains entry bodies, titles, or keys.
 *
 * @param {any} rawPayload
 * @returns {Array<{ bookName: string, uid: string }>}
 */
export function extractActivatedWorldInfoRefs(rawPayload) {
    const rawList = Array.isArray(rawPayload)
        ? rawPayload
        : (Array.isArray(rawPayload?.entries)
            ? rawPayload.entries
            : (Array.isArray(rawPayload?.activatedEntries) ? rawPayload.activatedEntries : []));

    const items = [];
    const seen = new Set();
    for (const entry of rawList) {
        if (!entry || typeof entry !== 'object') continue;
        const bookName = String(entry.world ?? entry.bookName ?? entry.book ?? '').trim();
        const rawUid = entry.uid;
        if (!bookName || rawUid === null || rawUid === undefined) continue;
        const uid = String(rawUid).trim();
        if (!uid) continue;
        const key = `${bookName}\0${uid}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ bookName, uid });
        if (items.length >= MAX_ACTIVATED_SNAPSHOT_ITEMS) break;
    }
    return items;
}

/**
 * Record the latest `WORLD_INFO_ACTIVATED` event snapshot in memory.
 * Calling this replaces the previous snapshot so memory stays strictly bounded.
 *
 * @param {any} rawPayload
 * @param {number} [now=Date.now()]
 * @returns {{ recordedAt: number, count: number }}
 */
export function recordLastActivatedWorldInfo(rawPayload, now = Date.now()) {
    const items = extractActivatedWorldInfoRefs(rawPayload);
    const keys = new Set(items.map((item) => `${item.bookName}\0${item.uid}`));
    _lastActivatedSnapshot = { recordedAt: now, items, keys };
    return { recordedAt: now, count: items.length };
}

/**
 * Read a defensive copy of the most recent activated-world-info snapshot, or `null` if none recorded yet.
 * @returns {{ recordedAt: number, items: Array<{ bookName: string, uid: string }>, keys: Set<string> } | null}
 */
export function getLastActivatedWorldInfoSnapshot() {
    if (!_lastActivatedSnapshot) return null;
    return {
        recordedAt: _lastActivatedSnapshot.recordedAt,
        items: _lastActivatedSnapshot.items.map((item) => ({ bookName: item.bookName, uid: item.uid })),
        keys: new Set(_lastActivatedSnapshot.keys),
    };
}

/**
 * Clear the in-memory activated snapshot (e.g. on chat switch or extension disable).
 */
export function clearLastActivatedWorldInfo() {
    _lastActivatedSnapshot = null;
}

/**
 * Lightweight local token estimate used only when no host tokenizer is available or it fails.
 * @param {string | null | undefined} text
 * @returns {number}
 */
export function estimateTokenCountFallback(text) {
    const s = String(text ?? '');
    if (!s.trim()) return 0;
    const cjkMatches = s.match(CJK_CHAR_RE);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    const otherCount = Math.max(0, s.length - cjkCount);
    return Math.max(1, Math.ceil(cjkCount * 0.75 + otherCount / 3.8));
}

/**
 * Resolve the best available tokenizer from the SillyTavern / TauriTavern context.
 * @param {any} ctx
 * @returns {{ mode: 'async' | 'sync' | 'estimate', count: (text: string) => number | Promise<number> }}
 */
export function resolveTokenCounter(ctx) {
    if (typeof ctx?.getTokenCountAsync === 'function') {
        return {
            mode: 'async',
            count: (text) => ctx.getTokenCountAsync(text),
        };
    }
    if (typeof ctx?.getTokenCount === 'function') {
        return {
            mode: 'sync',
            count: (text) => ctx.getTokenCount(text),
        };
    }
    return {
        mode: 'estimate',
        count: (text) => estimateTokenCountFallback(text),
    };
}

/**
 * Extract raw entry descriptors (including `content` strictly for temporary token counting)
 * sorted in SillyTavern's native display order.
 *
 * @param {any} payload
 * @returns {Array<{ uid: string, title: string, constant: boolean, disabled: boolean, order: number, displayIndex: number, originalIndex: number, content: string }>}
 */
export function extractRawEntriesForTokenCount(payload) {
    const entriesObj = payload?.entries;
    if (!entriesObj || typeof entriesObj !== 'object') return [];

    const dispVal = (e, fallback) =>
        parseOptionalFiniteNumber(e?.displayIndex)
        ?? parseOptionalFiniteNumber(e?.extensions?.display_index)
        ?? parseOptionalFiniteNumber(e?.order)
        ?? parseOptionalFiniteNumber(e?.uid)
        ?? fallback;

    const list = Object.entries(entriesObj)
        .filter(([, e]) => e && typeof e === 'object')
        .map(([key, e], idx) => {
            const keys = Array.isArray(e.key)
                ? e.key.map((k) => String(k ?? '').trim()).filter(Boolean)
                : [];
            const uid = String(e.uid ?? key).trim();
            const title = String(e.comment || '').trim() || keys.slice(0, 2).join(' / ') || `条目 #${idx + 1}`;
            const order = parseOptionalFiniteNumber(e.order) ?? 100;
            const displayIndex = dispVal(e, idx);
            return {
                uid,
                title,
                constant: Boolean(e.constant),
                disabled: Boolean(e.disable),
                order,
                displayIndex,
                content: String(e.content ?? ''),
            };
        })
        .sort((a, b) => a.displayIndex - b.displayIndex || a.order - b.order || a.uid.localeCompare(b.uid));

    return list.map((entry, idx) => ({ ...entry, originalIndex: idx }));
}

function defaultYield() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Count tokens for a list of raw entries in abortable, main-thread-yielding batches.
 * Immediately drops `content` from returned descriptors so large bodies are eligible for GC.
 *
 * @param {Array<{ uid: string, title: string, constant: boolean, disabled: boolean, order: number, displayIndex: number, originalIndex: number, content: string }>} rawEntries
 * @param {{ counter?: { mode?: string, count: (text: string) => number | Promise<number> }, signal?: AbortSignal | null, batchSize?: number, yieldFn?: () => Promise<void>, onProgress?: (done: number, total: number) => void }} [opts]
 * @returns {Promise<{ aborted: boolean, isEstimated: boolean, entries: Array<{ uid: string, title: string, constant: boolean, disabled: boolean, tokens: number, order: number, displayIndex: number, originalIndex: number }> }>}
 */
export async function countEntriesTokensBatched(rawEntries, {
    counter = { mode: 'estimate', count: estimateTokenCountFallback },
    signal = null,
    batchSize = 16,
    yieldFn = defaultYield,
    onProgress = null,
} = {}) {
    const list = Array.isArray(rawEntries) ? rawEntries : [];
    const safeBatchSize = Math.max(1, Number(batchSize) || 16);
    const out = [];
    let isEstimated = counter?.mode === 'estimate';
    let degraded = isEstimated;

    for (let i = 0; i < list.length; i += 1) {
        if (signal?.aborted) {
            return { aborted: true, isEstimated, entries: [] };
        }
        const raw = list[i];
        const text = String(raw?.content ?? '');
        let tokens = 0;
        if (text.trim()) {
            if (degraded || typeof counter?.count !== 'function') {
                tokens = estimateTokenCountFallback(text);
                isEstimated = true;
            } else {
                try {
                    const value = await counter.count(text);
                    if (signal?.aborted) {
                        return { aborted: true, isEstimated, entries: [] };
                    }
                    const num = Number(value);
                    if (Number.isFinite(num) && num >= 0) {
                        tokens = Math.round(num);
                    } else {
                        tokens = estimateTokenCountFallback(text);
                        isEstimated = true;
                        degraded = true;
                    }
                } catch {
                    if (signal?.aborted) {
                        return { aborted: true, isEstimated, entries: [] };
                    }
                    tokens = estimateTokenCountFallback(text);
                    isEstimated = true;
                    degraded = true;
                }
            }
        }
        out.push({
            uid: raw.uid,
            title: raw.title,
            constant: Boolean(raw.constant),
            disabled: Boolean(raw.disabled),
            tokens,
            order: raw.order,
            displayIndex: raw.displayIndex,
            originalIndex: raw.originalIndex,
        });

        const done = i + 1;
        if (done % safeBatchSize === 0 && done < list.length) {
            onProgress?.(done, list.length);
            await yieldFn();
            if (signal?.aborted) {
                return { aborted: true, isEstimated, entries: [] };
            }
        }
    }

    onProgress?.(list.length, list.length);
    return { aborted: false, isEstimated, entries: out };
}

/**
 * Collect all worldbooks currently mounted for the active context:
 * active global books + current chat character(s) primary bindings + extra bindings.
 * Keeps `isGlobal`, `isCharPrimary`, and `isCharExtra` as three strictly independent flags
 * so books that are both global and bound to the current character retain every badge.
 *
 * @param {{ globalBooks?: Iterable<string>, currentCharacter?: any, currentCharacters?: Array<any>, charLore?: Array<any>, cachedCharBindings?: Record<string, any>, bindingMap?: Map<string, Array<{ avatar: string, charName?: string, source: string, orphan?: boolean }>> | null, worldNamesSet?: Set<string> | null }} [opts]
 * @returns {Array<{ name: string, isGlobal: boolean, isCharPrimary: boolean, isCharExtra: boolean, charName: string, charAvatar: string, globalActive: boolean, mountedActive: boolean, originalIndex: number }>}
 */
export function collectMountedWorldbooks({
    globalBooks = [],
    currentCharacter = null,
    currentCharacters = null,
    charLore = [],
    cachedCharBindings = {},
    bindingMap = null,
    worldNamesSet = null,
} = {}) {
    const hasFilterSet = worldNamesSet instanceof Set && worldNamesSet.size > 0;
    const worldNameByLower = new Map();
    if (hasFilterSet) {
        for (const n of worldNamesSet) {
            const clean = String(n ?? '').trim();
            if (clean && !worldNameByLower.has(clean.toLowerCase())) {
                worldNameByLower.set(clean.toLowerCase(), clean);
            }
        }
    }

    const byName = new Map();
    const byLower = new Map();

    const ensureRecord = (rawName) => {
        const clean = String(rawName ?? '').trim();
        if (!clean) return null;
        const lower = clean.toLowerCase();
        let name = clean;
        if (hasFilterSet) {
            if (worldNamesSet.has(clean)) {
                name = clean;
            } else if (worldNameByLower.has(lower)) {
                name = worldNameByLower.get(lower);
            } else {
                return null;
            }
        } else if (byLower.has(lower)) {
            return byLower.get(lower);
        }
        let rec = byName.get(name) || byLower.get(lower);
        if (!rec) {
            rec = {
                name,
                isGlobal: false,
                isCharPrimary: false,
                isCharExtra: false,
                charName: '',
                charAvatar: '',
                globalActive: false,
                mountedActive: true,
                originalIndex: byName.size,
            };
            byName.set(name, rec);
            byLower.set(lower, rec);
        }
        return rec;
    };

    for (const book of globalBooks || []) {
        const rec = ensureRecord(book);
        if (rec) {
            rec.isGlobal = true;
            rec.globalActive = true;
        }
    }

    const activeChars = [];
    const seenAvatars = new Set();
    const sourceChars = Array.isArray(currentCharacters) && currentCharacters.length > 0
        ? currentCharacters
        : (currentCharacter ? [currentCharacter] : []);

    for (const ch of sourceChars) {
        if (!ch || typeof ch !== 'object') continue;
        const avatar = String(ch.avatar ?? '').trim();
        if (!avatar) continue;
        const avatarLower = avatar.toLowerCase();
        if (seenAvatars.has(avatarLower)) continue;
        seenAvatars.add(avatarLower);
        const charName = String(ch.name || ch?.data?.name || charaFileName(avatar) || '').trim();
        activeChars.push({
            ch,
            avatar,
            avatarLower,
            avatarStem: charaFileName(avatar).toLowerCase(),
            charName,
            charNameLower: charName.toLowerCase(),
        });
    }

    const loreList = Array.isArray(charLore) ? charLore : [];
    for (const info of activeChars) {
        const { ch, avatar, avatarLower, avatarStem, charName, charNameLower } = info;
        const primary = String(
            ch?.data?.extensions?.world
            || cachedCharBindings?.[avatar]?.primary
            || '',
        ).trim();
        if (primary) {
            const rec = ensureRecord(primary);
            if (rec) {
                rec.isCharPrimary = true;
                if (!rec.charName) rec.charName = charName;
                if (!rec.charAvatar) rec.charAvatar = avatar;
            }
        }

        for (const item of loreList) {
            if (!item || typeof item !== 'object') continue;
            const candidates = [item.name, item.avatar]
                .filter((v) => typeof v === 'string' && v.trim())
                .map((v) => v.trim());
            const matches = candidates.some((c) => {
                const cLower = c.toLowerCase();
                const cStem = charaFileName(c).toLowerCase();
                return cLower === avatarLower
                    || cStem === avatarStem
                    || (Boolean(charNameLower) && cLower === charNameLower);
            });
            if (!matches) continue;
            for (const extra of Array.isArray(item.extraBooks) ? item.extraBooks : []) {
                const rec = ensureRecord(extra);
                if (rec) {
                    rec.isCharExtra = true;
                    if (!rec.charName) rec.charName = charName;
                    if (!rec.charAvatar) rec.charAvatar = avatar;
                }
            }
        }
    }

    // Cross-enrich from live bindingMap so any primary/extra binding already resolved by core
    // classification is never missed due to shallow cards or differing avatar/key casing.
    if (bindingMap && typeof bindingMap.entries === 'function' && activeChars.length > 0) {
        const infoByAvatarLower = new Map(activeChars.map((info) => [info.avatarLower, info]));
        for (const [worldName, owners] of bindingMap.entries()) {
            if (!Array.isArray(owners)) continue;
            for (const owner of owners) {
                if (!owner || owner.orphan) continue;
                const ownerAvatar = String(owner.avatar ?? '').trim();
                const matched = ownerAvatar ? infoByAvatarLower.get(ownerAvatar.toLowerCase()) : null;
                if (!matched) continue;
                if (owner.source !== 'primary' && owner.source !== 'extra') continue;
                const rec = ensureRecord(worldName);
                if (!rec) continue;
                if (owner.source === 'primary') rec.isCharPrimary = true;
                else if (owner.source === 'extra') rec.isCharExtra = true;
                if (!rec.charName) rec.charName = owner.charName || matched.charName;
                if (!rec.charAvatar) rec.charAvatar = matched.avatar;
            }
        }
    }

    return [...byName.values()];
}

/**
 * Summarize token distribution for one book's entries.
 * Disabled entries are strictly excluded from blue/green/enabled token totals.
 *
 * @param {Array<{ uid: string, constant?: boolean, disabled?: boolean, tokens?: number }>} entries
 * @param {{ hitUids?: Set<string> | null }} [opts]
 */
export function summarizeBookEntries(entries, { hitUids = null } = {}) {
    const scopeSet = hitUids instanceof Set ? hitUids : null;
    let totalEntries = 0;
    let enabledCount = 0;
    let disabledCount = 0;
    let blueCount = 0;
    let greenCount = 0;
    let blueTokens = 0;
    let greenTokens = 0;
    let disabledTokens = 0;

    for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry) continue;
        if (scopeSet && !scopeSet.has(String(entry.uid))) continue;
        totalEntries += 1;
        const tokens = Math.max(0, Number(entry.tokens) || 0);
        if (entry.disabled) {
            disabledCount += 1;
            disabledTokens += tokens;
            continue;
        }
        enabledCount += 1;
        if (entry.constant) {
            blueCount += 1;
            blueTokens += tokens;
        } else {
            greenCount += 1;
            greenTokens += tokens;
        }
    }

    return {
        totalEntries,
        enabledCount,
        disabledCount,
        blueCount,
        greenCount,
        blueTokens,
        greenTokens,
        enabledTokens: blueTokens + greenTokens,
        disabledTokens,
    };
}

/**
 * Aggregate top-level token metrics across all inspected books.
 *
 * @param {Array<{ mountedActive?: boolean, isEstimated?: boolean, summary?: ReturnType<typeof summarizeBookEntries>, entries?: Array<any> }>} books
 * @param {{ mode?: 'preview' | 'last-hit' }} [opts]
 */
export function summarizeAllBooks(books, { mode = 'preview' } = {}) {
    const list = Array.isArray(books) ? books : [];
    let activeBookCount = 0;
    let enabledEntryCount = 0;
    let blueCount = 0;
    let greenCount = 0;
    let blueTokens = 0;
    let greenTokens = 0;
    let isEstimated = false;

    for (const book of list) {
        if (!book) continue;
        if (book.isEstimated) isEstimated = true;
        if (mode !== 'last-hit' && book.mountedActive === false) continue;
        activeBookCount += 1;
        const s = book.summary || summarizeBookEntries(book.entries || []);
        enabledEntryCount += s.enabledCount;
        blueCount += s.blueCount;
        greenCount += s.greenCount;
        blueTokens += s.blueTokens;
        greenTokens += s.greenTokens;
    }

    return {
        activeBookCount,
        totalBookCount: list.length,
        enabledEntryCount,
        blueCount,
        greenCount,
        blueTokens,
        greenTokens,
        totalTokens: blueTokens + greenTokens,
        isEstimated,
    };
}

/**
 * Filter and sort inspected worldbooks & their entries without mutating source objects.
 *
 * @param {Array<any>} books
 * @param {{ query?: string, lightFilter?: 'all' | 'blue' | 'green', sortBy?: 'tokens-desc' | 'original', showDisabled?: boolean, keepVisibleKeys?: Set<string> | null, mode?: 'preview' | 'last-hit' }} [opts]
 */
export function filterAndSortInspectorBooks(books, {
    query = '',
    lightFilter = 'all',
    sortBy = 'tokens-desc',
    showDisabled = false,
    keepVisibleKeys = null,
    mode = 'preview',
} = {}) {
    const q = String(query ?? '').trim().toLowerCase();
    const keptSet = keepVisibleKeys instanceof Set ? keepVisibleKeys : null;
    const out = [];

    for (const book of Array.isArray(books) ? books : []) {
        if (!book) continue;
        const bookNameLower = String(book.name ?? '').toLowerCase();
        const displayTitleLower = String(book.displayTitle ?? '').toLowerCase();
        const bookMatchesQuery = !q || bookNameLower.includes(q) || displayTitleLower.includes(q);

        const filteredEntries = [];
        for (const entry of Array.isArray(book.entries) ? book.entries : []) {
            if (!entry) continue;
            if (lightFilter === 'blue' && !entry.constant) continue;
            if (lightFilter === 'green' && entry.constant) continue;
            const entryKey = `${book.name}\0${entry.uid}`;
            if (entry.disabled && !showDisabled && !keptSet?.has(entryKey)) continue;
            if (!bookMatchesQuery) {
                const titleLower = String(entry.title ?? '').toLowerCase();
                if (!titleLower.includes(q)) continue;
            }
            filteredEntries.push(entry);
        }

        if (q && !bookMatchesQuery && filteredEntries.length === 0) continue;

        filteredEntries.sort((a, b) => {
            if (sortBy === 'original') {
                return (a.originalIndex ?? 0) - (b.originalIndex ?? 0);
            }
            return ((b.tokens ?? 0) - (a.tokens ?? 0)) || ((a.originalIndex ?? 0) - (b.originalIndex ?? 0));
        });

        const summary = book.summary || summarizeBookEntries(book.entries || []);
        out.push({
            book,
            summary,
            entries: filteredEntries,
        });
    }

    out.sort((a, b) => {
        if (sortBy === 'original') {
            return (a.book.originalIndex ?? 0) - (b.book.originalIndex ?? 0);
        }
        const aTokens = mode === 'last-hit' || a.book.mountedActive !== false ? a.summary.enabledTokens : -1;
        const bTokens = mode === 'last-hit' || b.book.mountedActive !== false ? b.summary.enabledTokens : -1;
        return (bTokens - aTokens) || ((a.book.originalIndex ?? 0) - (b.book.originalIndex ?? 0));
    });

    return out;
}
