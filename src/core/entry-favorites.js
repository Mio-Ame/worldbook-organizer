import { normalizePresetRole } from './core-preset-role.js';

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

function normalizeSnapshotKeywords(primary, alternate) {
    const values = Array.isArray(primary) ? primary : (Array.isArray(alternate) ? alternate : []);
    return values.map((value) => String(value ?? '').trim()).filter(Boolean);
}

function applyFavoriteEntrySnapshot(favorite, entry) {
    favorite.title = String(entry.title ?? entry.comment ?? entry.name ?? favorite.title ?? '').trim() || '(无标题)';
    favorite.content = String(entry.content ?? '');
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
    const favorite = applyFavoriteEntrySnapshot({
        id: createFavoriteRecordId(existingIds),
        groupId: cleanGroupId,
        sourceKind: kind,
        sourceName: cleanName,
        sourceUid: uid,
    }, entry);
    Object.assign(favorite, {
        createdAt: now,
        updatedAt: now,
    });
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
        applyFavoriteEntrySnapshot(existing, entry);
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
