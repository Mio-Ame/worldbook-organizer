import { deepClone } from './core.js';

const otherSide = side => side === 'left' ? 'right' : 'left';
const sourceKey = (side, uid) => `${side}:${String(uid)}`;

function unchangedSnapshot(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
}

export function createReplacementMigrationManager() {
    const records = new Map();
    const get = (side, uid) => records.get(sourceKey(side, uid)) || null;

    function track(sourceSide, sourceUid, targetSide, targetUid, drafts) {
        const key = sourceKey(sourceSide, sourceUid);
        const existing = records.get(key);
        if (existing) return { ok: true, alreadyMigrated: true, targetUid: existing.targetUid };
        const target = drafts[targetSide]?.raw(targetUid);
        if (!target) return { ok: false, error: '找不到已迁入的新条目。' };
        const record = {
            sourceSide, sourceUid: String(sourceUid), targetSide, targetUid: String(targetUid),
            snapshot: deepClone(target),
        };
        records.set(key, record);
        return { ok: true, targetUid: record.targetUid };
    }

    return {
        get,
        values: () => [...records.values()].map(record => ({ ...record })),
        track,
        migrate(sourceSide, sourceUid, drafts) {
            const existing = get(sourceSide, sourceUid);
            if (existing) return { ok: true, alreadyMigrated: true, targetUid: existing.targetUid };
            const source = drafts[sourceSide];
            const targetSide = otherSide(sourceSide);
            const raw = source?.raw(sourceUid);
            if (!raw) return { ok: false, error: '找不到来源草稿条目。' };
            const result = drafts[targetSide]?.add({}, raw);
            if (!result?.ok) return result || { ok: false, error: '无法迁入目标草稿。' };
            return track(sourceSide, sourceUid, targetSide, result.uid, drafts);
        },
        migrateMany(sourceSide, uids, drafts) {
            let migrated = 0;
            let alreadyMigrated = 0;
            const seen = new Set();
            for (const uid of uids || []) {
                const stableUid = String(uid);
                if (seen.has(stableUid)) continue;
                seen.add(stableUid);
                const result = this.migrate(sourceSide, stableUid, drafts);
                if (result.ok && result.alreadyMigrated) alreadyMigrated++;
                else if (result.ok) migrated++;
            }
            return { migrated, alreadyMigrated };
        },
        undo(sourceSide, sourceUid, drafts, confirmEdited) {
            const key = sourceKey(sourceSide, sourceUid);
            const record = records.get(key);
            if (!record) return { ok: false, error: '这条记录没有迁入目标草稿。' };
            const raw = drafts[record.targetSide]?.raw(record.targetUid);
            if (raw && !unchangedSnapshot(raw, record.snapshot)
                && (typeof confirmEdited !== 'function' || !confirmEdited(record))) {
                return { ok: false, canceled: true, edited: true };
            }
            if (raw) drafts[record.targetSide].remove(record.targetUid);
            records.delete(key);
            return { ok: true, removed: Boolean(raw) };
        },
    };
}
