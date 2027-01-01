import { normalizePresetRole } from './core-preset-role.js';

export const FAVORITE_GROUP_ALL = '__all__';
export const FAVORITE_GROUP_UNGROUPED = '__ungrouped__';
export const FAVORITE_ENTRIES_STORE_WORLD_NAME = '【世界书使用优化插件】收藏库条目';
export const LEGACY_FAVORITE_ENTRIES_STORE_WORLD_NAMES = Object.freeze([
    '世界书使用优化插件 · 收藏库条目',
    '__wbo_favorites_store__',
]);

const FAVORITES_STORE_NAME_SET = new Set([
    FAVORITE_ENTRIES_STORE_WORLD_NAME.toLowerCase(),
    ...LEGACY_FAVORITE_ENTRIES_STORE_WORLD_NAMES.map((n) => n.toLowerCase()),
]);

export function isFavoritesStoreBook(name) {
    const clean = String(name ?? '').trim().toLowerCase();
    return Boolean(clean) && FAVORITES_STORE_NAME_SET.has(clean);
}

export function isInternalPluginWorldbook(name) {
    return isFavoritesStoreBook(name);
}

export function hasInlineFavoriteContent(settings) {
    const list = Array.isArray(settings?.favoriteEntries) ? settings.favoriteEntries : [];
    return list.some((f) => f && typeof f === 'object' && typeof f.content === 'string');
}

function isNonNegativeIntString(val) {
    const s = String(val ?? '').trim();
    return /^\d+$/.test(s);
}

export function extractFavoriteBodiesFromStorePayload(payload) {
    const byStoreUid = new Map();
    const ownerByUid = new Map();
    const byFavId = new Map();
    const rawEntries = payload?.entries;
    const list = Array.isArray(rawEntries)
        ? rawEntries
        : (rawEntries && typeof rawEntries === 'object' ? Object.entries(rawEntries) : []);
    for (const item of list) {
        const entry = Array.isArray(item) ? item[1] : item;
        const fallbackKey = Array.isArray(item) ? item[0] : undefined;
        if (!entry || typeof entry !== 'object') continue;
        const rawUid = entry.uid !== undefined && entry.uid !== null ? entry.uid : fallbackKey;
        const uid = rawUid !== undefined && rawUid !== null ? String(rawUid).trim() : '';
        const content = typeof entry.content === 'string' ? entry.content : String(entry.content ?? '');
        if (uid) byStoreUid.set(uid, content);
        const favId = String(entry?.extensions?.wboFavoriteId ?? '').trim();
        if (favId) byFavId.set(favId, content);
        if (favId && uid) ownerByUid.set(uid, favId);
    }
    return { byStoreUid, byFavId, ownerByUid };
}

export function resolveFavoriteBody(fav, bodyLookup = null) {
    if (!fav || typeof fav !== 'object') return '';
    const storeUid = fav.storeUid !== undefined && fav.storeUid !== null ? String(fav.storeUid).trim() : '';
    const favId = String(fav.id ?? '').trim();
    if (bodyLookup) {
        if (bodyLookup instanceof Map) {
            if (storeUid && bodyLookup.has(storeUid)) return String(bodyLookup.get(storeUid) ?? '');
            if (favId && bodyLookup.has(favId)) return String(bodyLookup.get(favId) ?? '');
        } else if (typeof bodyLookup === 'object') {
            const byUid = bodyLookup.byStoreUid;
            const byId = bodyLookup.byFavId;
            // WHY: stable material IDs survive UID reuse across imports and migrations.
            if (byId instanceof Map && favId && byId.has(favId)) return String(byId.get(favId) ?? '');
            const owner = bodyLookup.ownerByUid?.get(storeUid);
            if (byUid instanceof Map && storeUid && byUid.has(storeUid) && (!owner || !favId || owner === favId)) {
                return String(byUid.get(storeUid) ?? '');
            }
        }
    }
    return typeof fav.content === 'string' ? fav.content : '';
}

export function buildFavoriteStorePayload({ existingPayload = null, favorites = [], bodiesByFavId = null } = {}) {
    const existingLookup = extractFavoriteBodiesFromStorePayload(existingPayload);
    const existingUidByFavId = new Map();
    const rawExisting = existingPayload?.entries;
    const existingList = Array.isArray(rawExisting)
        ? rawExisting
        : (rawExisting && typeof rawExisting === 'object' ? Object.entries(rawExisting) : []);
    for (const item of existingList) {
        const entry = Array.isArray(item) ? item[1] : item;
        const fallbackKey = Array.isArray(item) ? item[0] : undefined;
        if (!entry || typeof entry !== 'object') continue;
        const favId = String(entry?.extensions?.wboFavoriteId ?? '').trim();
        const rawUid = entry.uid !== undefined && entry.uid !== null ? entry.uid : fallbackKey;
        const uid = rawUid !== undefined && rawUid !== null ? String(rawUid).trim() : '';
        if (favId && isNonNegativeIntString(uid) && !existingUidByFavId.has(favId)) {
            existingUidByFavId.set(favId, uid);
        }
    }

    const entries = {};
    const uidByFavId = new Map();
    const expectedByFavId = new Map();
    const usedUids = new Set();
    let nextUid = 0;

    const allocUid = (preferred) => {
        if (isNonNegativeIntString(preferred)) {
            const norm = String(Number(preferred));
            if (!usedUids.has(norm)) {
                usedUids.add(norm);
                return norm;
            }
        }
        while (usedUids.has(String(nextUid))) nextUid += 1;
        const chosen = String(nextUid);
        usedUids.add(chosen);
        nextUid += 1;
        return chosen;
    };

    const list = Array.isArray(favorites) ? favorites : [];
    for (const fav of list) {
        if (!fav || typeof fav !== 'object') continue;
        const favId = String(fav.id ?? '').trim();
        if (!favId || uidByFavId.has(favId)) continue;
        const preferred = isNonNegativeIntString(fav.storeUid)
            ? String(Number(fav.storeUid))
            : (existingUidByFavId.get(favId) || '');
        const uidStr = allocUid(preferred);
        const uidNum = Number(uidStr);

        let body = '';
        if (bodiesByFavId instanceof Map && bodiesByFavId.has(favId)) {
            body = String(bodiesByFavId.get(favId) ?? '');
        } else if (bodiesByFavId && typeof bodiesByFavId === 'object' && Object.hasOwn(bodiesByFavId, favId)) {
            body = String(bodiesByFavId[favId] ?? '');
        } else if (typeof fav.content === 'string') {
            body = fav.content;
        } else {
            body = resolveFavoriteBody(fav, existingLookup);
        }

        entries[uidStr] = {
            uid: uidNum,
            key: [],
            keysecondary: [],
            comment: String(fav.title || favId || ''),
            content: body,
            constant: false,
            selective: false,
            order: 100,
            position: 0,
            disable: true,
            extensions: { wboFavoriteId: favId },
        };
        uidByFavId.set(favId, uidStr);
        expectedByFavId.set(favId, { storeUid: uidStr, content: body });
    }

    return {
        payload: {
            entries,
            name: FAVORITE_ENTRIES_STORE_WORLD_NAME,
        },
        uidByFavId,
        expectedByFavId,
        entryCount: expectedByFavId.size,
    };
}

export function verifyFavoriteStoreReadback(readbackPayload, expectedByFavId) {
    if (!readbackPayload || typeof readbackPayload !== 'object'
        || !readbackPayload.entries || typeof readbackPayload.entries !== 'object'
        || Array.isArray(readbackPayload.entries)) {
        return { ok: false, error: '回读收藏正文存储失败：格式无效' };
    }
    const entries = readbackPayload.entries;
    const expectedMap = expectedByFavId instanceof Map ? expectedByFavId : new Map();
    const keys = Object.keys(entries);
    if (keys.length !== expectedMap.size) {
        return { ok: false, error: `回读条目数不一致（期望 ${expectedMap.size}，实际 ${keys.length}）` };
    }
    for (const [favId, expected] of expectedMap.entries()) {
        const entry = entries[expected.storeUid];
        if (!entry || typeof entry !== 'object') {
            return { ok: false, error: `回读缺失收藏条目（${favId}）` };
        }
        const readFavId = String(entry?.extensions?.wboFavoriteId ?? '').trim();
        if (readFavId !== favId) {
            return { ok: false, error: `回读条目标识不匹配（${favId}）` };
        }
        const actualContent = typeof entry.content === 'string' ? entry.content : String(entry.content ?? '');
        if (actualContent.length !== expected.content.length || actualContent !== expected.content) {
            return { ok: false, error: `回读条目正文校验失败（${favId}）` };
        }
    }
    return { ok: true };
}

export function stripInlineFavoriteContent(settings, uidByFavId = null) {
    const list = Array.isArray(settings?.favoriteEntries) ? settings.favoriteEntries : [];
    let stripped = 0;
    for (const fav of list) {
        if (!fav || typeof fav !== 'object') continue;
        if (uidByFavId instanceof Map && uidByFavId.has(fav.id)) {
            fav.storeUid = String(uidByFavId.get(fav.id));
        }
        if (Object.hasOwn(fav, 'content')) {
            delete fav.content;
            stripped += 1;
        }
    }
    return stripped;
}

export function hydrateFavoriteEntriesWithBodies(favoriteEntries = [], bodyLookup = null) {
    const list = Array.isArray(favoriteEntries) ? favoriteEntries : [];
    return list.map((f) => ({
        ...f,
        content: resolveFavoriteBody(f, bodyLookup),
    }));
}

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

function normalizeSnapshotKeywords(primary, alternate) {
    const values = Array.isArray(primary) ? primary : (Array.isArray(alternate) ? alternate : []);
    return values.map((value) => String(value ?? '').trim()).filter(Boolean);
}

function applyFavoriteEntrySnapshot(favorite, entry, { omitInlineContent = false } = {}) {
    favorite.title = String(entry.title ?? entry.comment ?? entry.name ?? favorite.title ?? '').trim() || '(无标题)';
    if (!omitInlineContent) {
        favorite.content = String(entry.content ?? '');
    } else if (Object.hasOwn(favorite, 'content')) {
        delete favorite.content;
    }
    const storeUid = entry.storeUid !== undefined && entry.storeUid !== null
        ? String(entry.storeUid).trim()
        : (favorite.storeUid !== undefined && favorite.storeUid !== null ? String(favorite.storeUid).trim() : '');
    if (storeUid) favorite.storeUid = storeUid;
    favorite.disabled = Boolean(entry.disabled ?? entry.disable);
    favorite.constant = entry.constant !== undefined ? Boolean(entry.constant) : true;
    favorite.keys = normalizeSnapshotKeywords(entry.keys, entry.key);
    favorite.secondaryKeys = normalizeSnapshotKeywords(entry.secondaryKeys, entry.keysecondary);
    favorite.position = Number.isFinite(Number(entry.position)) ? Number(entry.position) : 0;
    favorite.depth = Number.isFinite(Number(entry.depth)) ? Number(entry.depth) : 4;
    favorite.order = Number.isFinite(Number(entry.order)) ? Number(entry.order) : 100;
    favorite.role = normalizePresetRole(entry.role);
    return favorite;
}

export function toggleFavoriteEntry(settings, { sourceKind = 'worldbook', sourceName = '', entry = null, groupId = '', omitInlineContent = false } = {}) {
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
    const favorite = applyFavoriteEntrySnapshot({
        id: createFavoriteRecordId(existingIds),
        groupId: cleanGroupId,
        sourceKind: kind,
        sourceName: cleanName,
        sourceUid: uid,
    }, entry, { omitInlineContent });
    Object.assign(favorite, {
        createdAt: now,
        updatedAt: now,
    });
    settings.favoriteEntries.push(favorite);
    return { ok: true, starred: true, favorite };
}

export function upsertFavoriteEntrySnapshot(settings, { sourceKind = 'worldbook', sourceName = '', entry = null, groupId = '', omitInlineContent = false } = {}) {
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
        applyFavoriteEntrySnapshot(existing, entry, { omitInlineContent });
        if (cleanGroupId) existing.groupId = cleanGroupId;
        existing.updatedAt = Date.now();
        return { ok: true, created: false, favorite: existing };
    }
    const res = toggleFavoriteEntry(settings, { sourceKind: kind, sourceName: cleanName, entry, groupId: cleanGroupId, omitInlineContent });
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

export function extractFavoriteEntriesForStitch(settings, groupFilter = FAVORITE_GROUP_ALL, { contentMap = null } = {}) {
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
            ...(f.storeUid != null ? { storeUid: String(f.storeUid) } : {}),
            title: f.title || '(无标题)',
            content: resolveFavoriteBody(f, contentMap),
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

// Copy only material fields. Source view pinning and favorites metadata never enter a target book.
export function favoriteEntryFields(item) {
    const raw = item?.rawEntry ?? item;
    if (!raw || typeof raw !== 'object' || typeof (item.content ?? raw.content) !== 'string') return null;
    return {
        comment: String(item.title ?? raw.comment ?? raw.title ?? '').trim() || '(无标题)',
        content: item.content ?? raw.content,
        key: normalizeSnapshotKeywords(item.keys ?? raw.keys, raw.key),
        keysecondary: normalizeSnapshotKeywords(raw.secondaryKeys, raw.keysecondary),
        disable: Boolean(raw.disable ?? raw.disabled),
        constant: Boolean(raw.constant),
        selective: raw.selective ?? !raw.constant,
        position: raw.position,
        depth: raw.depth,
        order: raw.order,
        role: raw.role,
    };
}
