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

import { deleteWorldbooksFromHost, fetchWorldInfoUncached, saveSettings, writeWorldInfoDirect } from './host.js';
import {
    FAVORITE_ENTRIES_STORE_WORLD_NAME,
    LEGACY_FAVORITE_ENTRIES_STORE_WORLD_NAMES,
    buildFavoriteStorePayload,
    extractFavoriteBodiesFromStorePayload,
    hasInlineFavoriteContent,
    resolveFavoriteBody,
    stripInlineFavoriteContent,
    verifyFavoriteStoreReadback,
} from './core/entry-favorites.js';
import { exportConfigData, importConfigData, parseImportConfigPayload } from './core/entries.js';

let _loaded = false;
/** @type {Map<string, string>} */
let _bodiesByStoreUid = new Map();
/** @type {Map<string, string>} */
let _bodiesByFavId = new Map();
/** @type {Promise<any>} */
let _lockChain = Promise.resolve();

function withFavoriteStoreLock(fn) {
    const run = _lockChain.then(fn, fn);
    _lockChain = run.then(() => undefined, () => undefined);
    return run;
}

function replaceMemoryLookup(payload) {
    const extracted = extractFavoriteBodiesFromStorePayload(payload);
    _bodiesByStoreUid = extracted.byStoreUid;
    _bodiesByFavId = extracted.byFavId;
    _loaded = true;
    return getFavoriteBodyLookup();
}

export function clearFavoriteStoreMemoryCache() {
    _bodiesByStoreUid = new Map();
    _bodiesByFavId = new Map();
    _loaded = false;
}

export function isFavoriteStoreLoaded() {
    return _loaded;
}

export function getFavoriteBodyLookup() {
    return {
        byStoreUid: _bodiesByStoreUid,
        byFavId: _bodiesByFavId,
    };
}

async function migrateLegacyFavoriteStoreIfNeeded(legacyName, legacyPayload, { signal } = {}) {
    if (!legacyPayload || typeof legacyPayload !== 'object') return legacyPayload;
    const migratedPayload = { ...legacyPayload, name: FAVORITE_ENTRIES_STORE_WORLD_NAME };
    try {
        const writeRes = await writeWorldInfoDirect(FAVORITE_ENTRIES_STORE_WORLD_NAME, migratedPayload);
        if (!writeRes?.ok) return legacyPayload;
        const readback = await fetchWorldInfoUncached(FAVORITE_ENTRIES_STORE_WORLD_NAME, {
            bypassInFlight: true,
            signal,
        });
        if (signal?.aborted || !readback || typeof readback !== 'object') return legacyPayload;
        const legacyExtracted = extractFavoriteBodiesFromStorePayload(legacyPayload);
        const newExtracted = extractFavoriteBodiesFromStorePayload(readback);
        if (newExtracted.byStoreUid.size >= legacyExtracted.byStoreUid.size && newExtracted.byFavId.size >= legacyExtracted.byFavId.size) {
                try { await deleteWorldbooksFromHost([legacyName], { deferRefresh: true }); } catch { /* keep legacy filtered if delete fails */ }
            return readback;
        }
    } catch {
        // Fall back to serving legacy payload in-memory without data loss.
    }
    return legacyPayload;
}

export async function loadFavoriteStoreOnDemand({ force = false, signal } = {}) {
    if (_loaded && !force) {
        return { ok: true, exists: true, lookup: getFavoriteBodyLookup() };
    }
    let payload = await fetchWorldInfoUncached(FAVORITE_ENTRIES_STORE_WORLD_NAME, {
        bypassInFlight: force,
        signal,
    });
    if (signal?.aborted) {
        return { ok: false, aborted: true, lookup: getFavoriteBodyLookup() };
    }
    if (!payload || typeof payload !== 'object') {
        for (const legacyName of LEGACY_FAVORITE_ENTRIES_STORE_WORLD_NAMES) {
            const legacyPayload = await fetchWorldInfoUncached(legacyName, {
                bypassInFlight: force,
                signal,
            });
            if (signal?.aborted) {
                return { ok: false, aborted: true, lookup: getFavoriteBodyLookup() };
            }
            if (legacyPayload && typeof legacyPayload === 'object') {
                payload = await migrateLegacyFavoriteStoreIfNeeded(legacyName, legacyPayload, { signal });
                break;
            }
        }
    }
    if (!payload || typeof payload !== 'object') {
        _bodiesByStoreUid = new Map();
        _bodiesByFavId = new Map();
        _loaded = true;
        return { ok: true, exists: false, lookup: getFavoriteBodyLookup() };
    }
    const lookup = replaceMemoryLookup(payload);
    return { ok: true, exists: true, lookup };
}

function hasLookupBody(fav, lookup) {
    if (!fav || !lookup) return false;
    const storeUid = fav.storeUid !== undefined && fav.storeUid !== null ? String(fav.storeUid).trim() : '';
    const favId = String(fav.id ?? '').trim();
    if (lookup.byStoreUid instanceof Map && storeUid && lookup.byStoreUid.has(storeUid)) return true;
    if (lookup.byFavId instanceof Map && favId && lookup.byFavId.has(favId)) return true;
    return false;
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
        } else if (existingLookup) {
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
        const loadRes = await loadFavoriteStoreOnDemand({ force: forceReload, signal });
        if (loadRes.aborted) {
            return { ok: false, migrated: false, aborted: true, count: 0, lookup: getFavoriteBodyLookup() };
        }
        if (!hasInlineFavoriteContent(settings)) {
            return { ok: true, migrated: false, count: 0, lookup: getFavoriteBodyLookup() };
        }
        const favorites = Array.isArray(settings?.favoriteEntries) ? settings.favoriteEntries : [];
        const freshPayload = await fetchWorldInfoUncached(FAVORITE_ENTRIES_STORE_WORLD_NAME, {
            bypassInFlight: true,
            signal,
        });
        if (signal?.aborted) {
            return { ok: false, migrated: false, aborted: true, count: 0, lookup: getFavoriteBodyLookup() };
        }
        if (!freshPayload && findUnresolvedExternalizedFavorites(favorites, { existingPayload: freshPayload }).length > 0) {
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
        const existingPayload = await fetchWorldInfoUncached(FAVORITE_ENTRIES_STORE_WORLD_NAME, {
            bypassInFlight: true,
            signal,
        });
        if (signal?.aborted) {
            return { ok: false, aborted: true, error: '已取消同步', lookup: getFavoriteBodyLookup() };
        }
        if (existingPayload && !_loaded) {
            replaceMemoryLookup(existingPayload);
        }
        if (!existingPayload && findUnresolvedExternalizedFavorites(favorites, { extraBodiesByFavId, existingPayload }).length > 0) {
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
