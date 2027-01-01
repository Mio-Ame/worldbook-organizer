/**
 * On-demand host-backed storage service for externalized favorite entry bodies.
 *
 * Guarantees:
 * - Zero startup pre-read: nothing fetches `__wbo_favorites_store__` until the user
 *   explicitly opens Favorites / Stitch, stitches from Favorites, or exports/imports config.
 * - Pure SillyTavern worldbook persistence (`/api/worldinfo/get` + `/api/worldinfo/edit`)
 *   without touching `worldInfoCache` or using `localStorage`/`IndexedDB`.
 * - Zero-data-loss migration & import: inline `content` in `settings.favoriteEntries` is
 *   NEVER removed until the store write succeeds AND read-back verification passes.
 */

import {
    deleteWorldbooksFromHost, emitBridgeEvent, fetchWorldbookDirectoryNames, fetchWorldInfoUncached, getHostContext, saveSettings,
    syncWorldInfoCacheIfPresent, withWorldbookWriteLock, writeWorldInfoDirect,
} from './host.js';
import {
    FAVORITE_ENTRIES_STORE_WORLD_NAME,
    LEGACY_FAVORITE_ENTRIES_STORE_WORLD_NAMES,
    buildFavoriteStorePayload,
    extractFavoriteBodiesFromStorePayload,
    extractFavoriteEntriesForStitch,
    favoriteEntryFields,
    isInternalPluginWorldbook,
    hasInlineFavoriteContent,
    resolveFavoriteBody,
    stripInlineFavoriteContent,
    verifyFavoriteStoreReadback,
} from './core/entry-favorites.js';
import { createNewRawWorldEntry, exportConfigData, importConfigData, parseImportConfigPayload } from './core/entries.js';

let _loaded = false;
let _lookup = extractFavoriteBodiesFromStorePayload(null);
/** @type {Promise<any>} */
let _lockChain = Promise.resolve();

function withFavoriteStoreLock(fn) {
    const run = _lockChain.then(fn, fn);
    _lockChain = run.then(() => undefined, () => undefined);
    return run;
}

function replaceMemoryLookup(payload) {
    _lookup = extractFavoriteBodiesFromStorePayload(payload);
    _loaded = true;
    return getFavoriteBodyLookup();
}

export function clearFavoriteStoreMemoryCache() {
    _lookup = extractFavoriteBodiesFromStorePayload(null);
    _loaded = false;
}

export function isFavoriteStoreLoaded() {
    return _loaded;
}

export function getFavoriteBodyLookup() {
    return { ..._lookup };
}

async function migrateLegacyFavoriteStoreIfNeeded(legacyName, legacyPayload, signal) {
    const target = FAVORITE_ENTRIES_STORE_WORLD_NAME;
    const migrated = { ...legacyPayload, name: target };
    const result = await writeWorldInfoDirect(target, migrated);
    if (!result.ok || signal?.aborted) return legacyPayload;
    const readback = await fetchWorldInfoUncached(target, { bypassInFlight: true, signal });
    // WHY: equal row counts can conceal changed IDs or bodies. Retain the original on any discrepancy.
    if (signal?.aborted || JSON.stringify(readback) !== JSON.stringify(migrated)) return legacyPayload;
    await deleteWorldbooksFromHost([legacyName], {
        deferRefresh: true,
        async beforeDelete() {
            const live = await fetchWorldInfoUncached(legacyName, { bypassInFlight: true, signal });
            if (signal?.aborted || JSON.stringify(live) !== JSON.stringify(legacyPayload)) {
                throw new Error('旧收藏库已变更，跳过删除');
            }
        },
    });
    return readback;
}

async function readFavoriteStore({ force = false, signal, forWrite = false } = {}) {
    const failure = () => ({ ok: false, aborted: Boolean(signal?.aborted),
        error: signal?.aborted ? '已取消读取' : '无法读取收藏库，已停止迁移', lookup: getFavoriteBodyLookup() });
    if (signal?.aborted) return failure();
    if (_loaded && !force && !forWrite) return { ok: true, exists: true, lookup: getFavoriteBodyLookup() };
    try {
        for (const name of [FAVORITE_ENTRIES_STORE_WORLD_NAME, ...LEGACY_FAVORITE_ENTRIES_STORE_WORLD_NAMES]) {
            // Never treat an unavailable host as proof that the new store is missing.
            const payload = await fetchWorldInfoUncached(name, { strict: true, signal });
            if (signal?.aborted) return failure();
            if (!payload) continue;
            if (!payload.entries || typeof payload.entries !== 'object') return failure();
            // Some hosts return a blank placeholder for a missing book.
            if (!payload.name && !Object.keys(payload.entries).length) continue;
            const store = name === FAVORITE_ENTRIES_STORE_WORLD_NAME ? payload
                : await migrateLegacyFavoriteStoreIfNeeded(name, payload, signal);
            if (signal?.aborted) return failure();
            if (forWrite && store === payload && name !== FAVORITE_ENTRIES_STORE_WORLD_NAME) return failure();
            return { ok: true, exists: true, lookup: replaceMemoryLookup(store), ...(forWrite ? { payload: store } : {}) };
        }
        return { ok: true, exists: false, lookup: replaceMemoryLookup({ entries: {} }) };
    } catch { return failure(); }
}

export async function loadFavoriteStoreOnDemand(opts = {}) {
    return withFavoriteStoreLock(() => readFavoriteStore(opts));
}

function hasLookupBody(fav, lookup) {
    if (!fav || !lookup) return false;
    const storeUid = fav.storeUid !== undefined && fav.storeUid !== null ? String(fav.storeUid).trim() : '';
    const favId = String(fav.id ?? '').trim();
    if (favId && lookup.byFavId?.has(favId)) return true;
    const owner = lookup.ownerByUid?.get(storeUid);
    return Boolean(storeUid && lookup.byStoreUid?.has(storeUid) && (!owner || !favId || owner === favId));
}

function findUnresolvedExternalizedFavorites(favorites, { extraBodiesByFavId = null, existingPayload = null } = {}) {
    const existingLookup = existingPayload ? extractFavoriteBodiesFromStorePayload(existingPayload) : null;
    const memLookup = getFavoriteBodyLookup();
    const unresolved = [];
    for (const fav of Array.isArray(favorites) ? favorites : []) {
        if (!fav || typeof fav !== 'object') continue;
        const favId = String(fav.id ?? '').trim();
        if (!favId) continue;
        if (extraBodiesByFavId instanceof Map && extraBodiesByFavId.has(favId)) continue;
        if (extraBodiesByFavId && typeof extraBodiesByFavId === 'object' && Object.hasOwn(extraBodiesByFavId, favId)) continue;
        if (typeof fav.content === 'string') continue;
        if (existingLookup && hasLookupBody(fav, existingLookup)) continue;
        if (hasLookupBody(fav, memLookup)) continue;
        unresolved.push(favId);
    }
    return unresolved;
}

function collectBodiesByFavId(favorites, { extraBodiesByFavId = null, existingPayload = null } = {}) {
    const bodiesByFavId = new Map();
    const existingLookup = existingPayload ? extractFavoriteBodiesFromStorePayload(existingPayload) : null;
    const memLookup = getFavoriteBodyLookup();
    for (const fav of Array.isArray(favorites) ? favorites : []) {
        if (!fav || typeof fav !== 'object') continue;
        const favId = String(fav.id ?? '').trim();
        if (!favId) continue;
        if (extraBodiesByFavId instanceof Map && extraBodiesByFavId.has(favId)) {
            bodiesByFavId.set(favId, String(extraBodiesByFavId.get(favId) ?? ''));
        } else if (extraBodiesByFavId && typeof extraBodiesByFavId === 'object' && Object.hasOwn(extraBodiesByFavId, favId)) {
            bodiesByFavId.set(favId, String(extraBodiesByFavId[favId] ?? ''));
        } else if (typeof fav.content === 'string') {
            bodiesByFavId.set(favId, fav.content);
        } else if (hasLookupBody(fav, existingLookup)) {
            bodiesByFavId.set(favId, resolveFavoriteBody(fav, existingLookup));
        } else {
            bodiesByFavId.set(favId, resolveFavoriteBody(fav, memLookup));
        }
    }
    return bodiesByFavId;
}

async function persistAndVerifyFavoriteStore(favorites, { existingPayload = null, bodiesByFavId = null, signal } = {}) {
    const built = buildFavoriteStorePayload({
        existingPayload,
        favorites,
        bodiesByFavId,
    });
    const writeRes = await writeWorldInfoDirect(FAVORITE_ENTRIES_STORE_WORLD_NAME, built.payload);
    if (!writeRes.ok) {
        return { ok: false, error: writeRes.error || '写入收藏正文存储失败' };
    }
    const readback = await fetchWorldInfoUncached(FAVORITE_ENTRIES_STORE_WORLD_NAME, {
        bypassInFlight: true,
        signal,
    });
    if (signal?.aborted) {
        return { ok: false, aborted: true, error: '已取消校验' };
    }
    const verify = verifyFavoriteStoreReadback(readback, built.expectedByFavId);
    if (!verify.ok) {
        return { ok: false, error: verify.error || '回读校验收藏正文存储失败' };
    }
    const lookup = replaceMemoryLookup(readback);
    return {
        ok: true,
        lookup,
        uidByFavId: built.uidByFavId,
        entryCount: built.entryCount,
    };
}

export async function ensureFavoriteStoreLoadedAndMigrated(
    settings,
    { saveSettingsFn = saveSettings, forceReload = false, signal } = {},
) {
    return withFavoriteStoreLock(async () => {
        const inline = hasInlineFavoriteContent(settings);
        const loadRes = await readFavoriteStore({ force: forceReload, signal, forWrite: inline });
        if (!loadRes.ok) return { ...loadRes, migrated: false, count: 0 };
        if (!inline) {
            return { ok: true, migrated: false, count: 0, lookup: getFavoriteBodyLookup() };
        }
        const favorites = Array.isArray(settings?.favoriteEntries) ? settings.favoriteEntries : [];
        const freshPayload = loadRes.payload;
        if (findUnresolvedExternalizedFavorites(favorites, { existingPayload: freshPayload }).length > 0) {
            return {
                ok: false,
                migrated: false,
                count: 0,
                error: '无法读取现有收藏正文存储，已取消写入以防覆盖已有收藏',
                lookup: getFavoriteBodyLookup(),
            };
        }
        const bodiesByFavId = collectBodiesByFavId(favorites, { existingPayload: freshPayload });
        const persistRes = await persistAndVerifyFavoriteStore(favorites, {
            existingPayload: freshPayload,
            bodiesByFavId,
            signal,
        });
        if (!persistRes.ok) {
            // Zero-data-loss guarantee: never strip inline content when write or verification fails.
            return {
                ok: false,
                migrated: false,
                count: 0,
                error: `${persistRes.error}；已保留原 settings.json 中的收藏正文`,
                lookup: getFavoriteBodyLookup(),
            };
        }
        const stripped = stripInlineFavoriteContent(settings, persistRes.uidByFavId);
        if (typeof saveSettingsFn === 'function') saveSettingsFn();
        return {
            ok: true,
            migrated: true,
            count: stripped,
            lookup: persistRes.lookup,
        };
    });
}

export async function syncFavoriteStoreWithSettings(
    settings,
    { saveSettingsFn = saveSettings, extraBodiesByFavId = null, persistIndexOnSuccess = true, signal } = {},
) {
    return withFavoriteStoreLock(async () => {
        const favorites = Array.isArray(settings?.favoriteEntries) ? settings.favoriteEntries : [];
        // WHY: the first action after upgrading may be a star toggle, before any library view loads.
        const loaded = await readFavoriteStore({ forWrite: true, signal });
        if (!loaded.ok) return loaded;
        const existingPayload = loaded.payload;
        if (findUnresolvedExternalizedFavorites(favorites, { extraBodiesByFavId, existingPayload }).length > 0) {
            return {
                ok: false,
                error: '无法读取现有收藏正文存储，已取消写入以防覆盖已有收藏',
                lookup: getFavoriteBodyLookup(),
            };
        }
        const bodiesByFavId = collectBodiesByFavId(favorites, {
            extraBodiesByFavId,
            existingPayload,
        });
        const persistRes = await persistAndVerifyFavoriteStore(favorites, {
            existingPayload,
            bodiesByFavId,
            signal,
        });
        if (!persistRes.ok) {
            // Keep inline content intact on failure so nothing is lost.
            return {
                ok: false,
                error: `${persistRes.error}；已保留收藏正文防止丢失`,
                lookup: getFavoriteBodyLookup(),
            };
        }
        stripInlineFavoriteContent(settings, persistRes.uidByFavId);
        if (persistIndexOnSuccess && typeof saveSettingsFn === 'function') {
            saveSettingsFn();
        }
        return {
            ok: true,
            lookup: persistRes.lookup,
            entryCount: persistRes.entryCount,
        };
    });
}

export async function exportConfigDataWithFavorites(settings, { includeFavoriteBodies = true } = {}) {
    if (includeFavoriteBodies && Array.isArray(settings?.favoriteEntries) && settings.favoriteEntries.length > 0) {
        await loadFavoriteStoreOnDemand();
    }
    return exportConfigData(settings, {
        favoriteBodiesLookup: includeFavoriteBodies ? getFavoriteBodyLookup() : null,
    });
}

export async function importConfigDataWithFavorites(
    settings,
    jsonText,
    { saveSettingsFn = saveSettings } = {},
) {
    return withFavoriteStoreLock(async () => {
        const parsed = parseImportConfigPayload(jsonText, settings);
        if (!parsed.ok) {
            return { ok: false, error: parsed.error };
        }
        if (!parsed.hasFavoriteEntriesKey) {
            const res = importConfigData(settings, jsonText);
            if (!res.ok) return res;
            if (typeof saveSettingsFn === 'function') saveSettingsFn();
            return { ok: true, stats: res.stats, migratedFavoritesCount: 0 };
        }

        const importedFavs = parsed.normalizedData.favoriteEntries;
        const existingPayload = await fetchWorldInfoUncached(FAVORITE_ENTRIES_STORE_WORLD_NAME, {
            bypassInFlight: true,
        });
        if (existingPayload && !_loaded) {
            replaceMemoryLookup(existingPayload);
        }
        const bodiesByFavId = collectBodiesByFavId(importedFavs, { existingPayload });
        const persistRes = await persistAndVerifyFavoriteStore(importedFavs, {
            existingPayload,
            bodiesByFavId,
        });
        if (!persistRes.ok) {
            return {
                ok: false,
                error: `写入收藏正文存储失败，已取消导入以防丢失收藏内容：${persistRes.error}`,
            };
        }

        const res = importConfigData(settings, jsonText);
        if (!res.ok) return res;
        const stripped = stripInlineFavoriteContent(settings, persistRes.uidByFavId);
        if (typeof saveSettingsFn === 'function') saveSettingsFn();
        return {
            ok: true,
            stats: res.stats,
            migratedFavoritesCount: stripped,
        };
    });
}

export async function listFavoriteLibraryEntries({ settings, force = false, signal } = {}) {
    const failed = error => ({ ok: false, items: [], groups: [], error });
    if (!settings || typeof settings !== 'object') return failed('缺少收藏索引');
    const result = await ensureFavoriteStoreLoadedAndMigrated(settings, { forceReload: force, signal });
    if (signal?.aborted || !result.ok) return failed(result.error || '已取消读取');
    const groups = new Map([['', { id: '', name: '未分组', count: 0 }]]);
    for (const group of settings.favoriteEntryGroups || []) {
        if (group?.id) groups.set(group.id, { id: group.id, name: String(group.name || '未命名分组'), count: 0 });
    }
    const items = [];
    for (const entry of extractFavoriteEntriesForStitch(settings, undefined, { contentMap: result.lookup })) {
        const id = entry.favoriteId;
        if (!hasLookupBody({ id, storeUid: entry.storeUid }, result.lookup)) return failed('收藏正文缺失，请刷新后重试');
        const group = groups.get(entry.groupId) || groups.get('');
        group.count++;
        items.push({ id, groupId: group.id, title: entry.title, keys: entry.keys,
            content: entry.content, rawEntry: favoriteEntryFields(entry) });
    }
    return { ok: true, groups: [...groups.values()], items };
}

export async function writeFavoriteEntriesToWorldbook({ entries, targetWorldbook } = {}) {
    const name = String(targetWorldbook ?? '').trim();
    const failed = error => ({ ok: false, addedCount: 0, targetWorldbook: name, error });
    if (!name || isInternalPluginWorldbook(name)) return failed('请选择普通目标世界书');
    if (!Array.isArray(entries) || !entries.length) return failed('请先选择收藏条目');
    const fields = entries.map(favoriteEntryFields);
    if (fields.some(item => !item)) return failed('条目缺少正文，已取消写入');
    return withWorldbookWriteLock(name, async () => {
        const book = await fetchWorldInfoUncached(name, { bypassInFlight: true });
        if (!book?.entries || typeof book.entries !== 'object') return failed('无法读取目标世界书');
        if (!book.name && !Object.keys(book.entries).length) {
            // A missing book can also yield HTTP 200 with an empty entries object.
            const names = await fetchWorldbookDirectoryNames();
            if (!names?.includes(name)) return failed('目标世界书不存在或无法核实');
        }
        // Reserve object keys as well as embedded UIDs, including books imported with mismatched IDs.
        const used = new Set();
        let displayIndex = -1;
        for (const [key, entry] of Object.entries(book.entries)) {
            used.add(Number(key));
            used.add(Number(entry?.uid));
            const index = Number(entry?.displayIndex);
            if (Number.isFinite(index)) displayIndex = Math.max(displayIndex, index);
        }
        let uid = 0;
        for (const patch of fields) {
            while (used.has(uid)) ++uid;
            const entry = createNewRawWorldEntry({}, patch);
            entry.uid = uid++;
            entry.displayIndex = ++displayIndex;
            if (Array.isArray(book.entries)) book.entries.push(entry);
            else book.entries[entry.uid] = entry;
        }
        const result = await writeWorldInfoDirect(name, book);
        if (!result.ok) return failed(result.error);
        // A committed append must not be reported as retryable if an optional host listener fails.
        try {
            await syncWorldInfoCacheIfPresent(name, book);
            const ctx = getHostContext();
            const event = (ctx?.eventTypes || ctx?.event_types)?.WORLDINFO_UPDATED;
            if (event) await ctx.eventSource?.emit?.(event, name, book);
        } catch { /* best effort */ }
        emitBridgeEvent('wbo:entries-updated', { worldName: name });
        return { ok: true, addedCount: fields.length, targetWorldbook: name };
    });
}
