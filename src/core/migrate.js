/**
 * 条目迁移的**计划层**（纯函数，不碰宿主）。
 *
 * 为什么单独一层：迁移是唯一会写用户数据的操作，必须做到"先把整份计划算清楚 → 用户确认 → 一次性落地"。
 * 这一层只负责算：
 *   - 每条源条目最终是 新建 / 覆盖 / 另存副本 / 跳过；
 *   - 副本的新名字（`标题（1）`、`标题 副本（2）`…），并保证与目标书现有标题、以及本批已生成的名字都不撞；
 *   - 插入锚点（目标书里的前后两条 uid），供落地层一次性重排。
 *
 * 落地层（写宿主）不在这里：它拿这份计划去调 saveWorldbookEntryPatch / createWorldbookEntryDirect /
 * saveWorldbookEntriesOrderDirect，失败整册回滚。这样计划可以不带 DOM 穷举测试。
 */

/** @param {unknown} value */
function normalizeTitle(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/** 匹配用：大小写与首尾空白不参与。 */
function titleKey(value) {
    return normalizeTitle(value).toLowerCase();
}

/**
 * 生成一个不与 `used` 冲突的标题。
 * @param {string} base
 * @param {Set<string>} used 已占用的 key 集合（会被就地更新）
 * @param {boolean} withSuffix 是否用「副本」字样（否则用中文括号序号）
 * @returns {string}
 */
export function makeUniqueEntryTitle(base, used, withSuffix = false) {
    const clean = normalizeTitle(base) || '未命名条目';
    const candidates = () => {
        if (!withSuffix) {
            return (index) => (index === 0 ? `${clean}（1）` : `${clean}（${index + 1}）`);
        }
        return (index) => (index === 0 ? `${clean} 副本` : `${clean} 副本（${index + 1}）`);
    };
    const build = candidates();
    for (let index = 0; index < 5000; index += 1) {
        const candidate = build(index);
        if (!used.has(titleKey(candidate))) return candidate;
    }
    return `${clean}（${Date.now()}）`;
}

/**
 * @typedef {Object} MigrateEntryLike
 * @property {string} uid
 * @property {string} [title]
 * @property {string} [comment]
 */

/**
 * @typedef {Object} MigrationOptions
 * @property {'skip'|'overwrite'|'copy'} [onConflict] 目标书已有同名条目时怎么办（默认 skip）
 * @property {'top'|'end'|{ afterUid?: string }} [position] 插入位置（默认 end）
 * @property {boolean} [addCopySuffix] 副本是否带「副本」字样（默认中文括号序号）
 * @property {string[]} [selectedUids] 只迁这些源条目；省略 = 全部
 */

/**
 * 算出整份迁移计划。纯函数：不改任何入参。
 * @param {{ sourceEntries?: MigrateEntryLike[], targetEntries?: MigrateEntryLike[], options?: MigrationOptions }} input
 */
export function planEntryMigration({ sourceEntries = [], targetEntries = [], options = {} } = {}) {
    const onConflict = ['skip', 'overwrite', 'copy'].includes(options.onConflict) ? options.onConflict : 'skip';
    const position = options.position ?? 'end';
    const addCopySuffix = Boolean(options.addCopySuffix);
    const warnings = [];

    const sources = (Array.isArray(sourceEntries) ? sourceEntries : [])
        .filter((entry) => entry && entry.uid !== undefined && entry.uid !== null)
        .map((entry) => ({
            uid: String(entry.uid),
            title: normalizeTitle(entry.title ?? entry.comment) || `条目 ${entry.uid}`,
        }));
    const targets = (Array.isArray(targetEntries) ? targetEntries : [])
        .filter((entry) => entry && entry.uid !== undefined && entry.uid !== null)
        .map((entry) => ({
            uid: String(entry.uid),
            title: normalizeTitle(entry.title ?? entry.comment) || `条目 ${entry.uid}`,
        }));

    // 目标书已有标题（保留首次出现的 uid，覆盖时就落到它身上）
    const targetByKey = new Map();
    const used = new Set();
    for (const entry of targets) {
        const key = titleKey(entry.title);
        used.add(key);
        if (!targetByKey.has(key)) targetByKey.set(key, entry);
    }

    const selection = Array.isArray(options.selectedUids) && options.selectedUids.length
        ? new Set(options.selectedUids.map((uid) => String(uid)))
        : null;
    if (selection) {
        for (const uid of selection) {
            if (!sources.some((entry) => entry.uid === uid)) warnings.push(`源书里没有条目 ${uid}，已忽略`);
        }
    }

    const rows = [];
    const counts = { create: 0, overwrite: 0, copy: 0, skip: 0 };
    for (const entry of sources) {
        if (selection && !selection.has(entry.uid)) continue;
        const key = titleKey(entry.title);
        const existing = targetByKey.get(key);
        if (!existing) {
            used.add(key);
            rows.push({ sourceUid: entry.uid, sourceTitle: entry.title, action: 'create', finalTitle: entry.title });
            counts.create += 1;
            continue;
        }
        if (onConflict === 'skip') {
            rows.push({
                sourceUid: entry.uid,
                sourceTitle: entry.title,
                action: 'skip',
                targetUid: existing.uid,
                reason: '目标书已有同名条目',
            });
            counts.skip += 1;
            continue;
        }
        if (onConflict === 'overwrite') {
            rows.push({
                sourceUid: entry.uid,
                sourceTitle: entry.title,
                action: 'overwrite',
                targetUid: existing.uid,
                finalTitle: existing.title,
            });
            counts.overwrite += 1;
            continue;
        }
        const finalTitle = makeUniqueEntryTitle(entry.title, used, addCopySuffix);
        used.add(titleKey(finalTitle));
        rows.push({ sourceUid: entry.uid, sourceTitle: entry.title, action: 'copy', finalTitle });
        counts.copy += 1;
    }

    // 插入位置：只描述"插在哪两条之间"，落地层据此一次性重排，避免逐条插入造成 displayIndex 断裂。
    let afterUid = null;
    let beforeUid = null;
    if (position === 'top') {
        beforeUid = targets[0]?.uid ?? null;
    } else if (position && typeof position === 'object' && position.afterUid) {
        const index = targets.findIndex((entry) => entry.uid === String(position.afterUid));
        if (index >= 0) {
            afterUid = targets[index].uid;
            beforeUid = targets[index + 1]?.uid ?? null;
        } else {
            warnings.push(`插入位置引用的条目 ${position.afterUid} 不在目标书里，已改为追加到末尾`);
            afterUid = targets[targets.length - 1]?.uid ?? null;
        }
    } else {
        afterUid = targets[targets.length - 1]?.uid ?? null;
    }

    const placed = rows.filter((row) => row.action !== 'skip');
    return {
        ok: true,
        rows,
        counts,
        total: rows.length,
        placed: placed.length,
        anchor: { afterUid, beforeUid },
        targetCountBefore: targets.length,
        targetCountAfter: targets.length + counts.create + counts.copy,
        warnings,
    };
}

/** Keep historical v1/v2 output intact for staged upgrades. */
export function migrateManagerLayout(source, { version: targetVersion, managerLayoutMode: defaultMode }) {
    const previousVersion = Number.isInteger(source.version) && source.version > 0 ? source.version : 1;
    const version = Math.max(previousVersion, targetVersion);
    const mode = Object.hasOwn(source, 'managerLayoutMode') ? source.managerLayoutMode : undefined;
    const valid = mode === 'flat' || mode === 'classic';
    const stagedDefault = previousVersion < 2 && mode === 'classic' && source.managerLayoutModePendingDefault === true;
    const explicit = valid && !stagedDefault;
    if (targetVersion >= 3) {
        // WHY: v2 stored flat even without a click. Its origin cannot be inferred from the value.
        // Trusted v3+ 'default' records advance to the target release default; explicit/preserved/unknown origins keep valid modes.
        const origin = previousVersion >= 3 && Object.hasOwn(source, 'managerLayoutModeOrigin')
            ? source.managerLayoutModeOrigin : undefined;
        const useDefault = !explicit || (origin === 'default' && (previousVersion <= targetVersion || mode === defaultMode));
        return {
            version,
            managerLayoutMode: useDefault ? defaultMode : mode,
            managerLayoutModeOrigin: useDefault ? 'default' : origin === 'explicit' ? 'explicit' : 'preserved',
            managerLayoutModePendingDefault: false,
        };
    }
    return {
        version,
        managerLayoutMode: explicit ? mode : defaultMode,
        managerLayoutModePendingDefault: version < 2 && !explicit,
    };
}
