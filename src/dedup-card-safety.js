/** Pure display and safety helpers for the duplicate-worldbook view. */

export function avatarFileLabel(avatar) {
    const clean = String(avatar ?? '').trim().split(/[\\/]/).pop() || '';
    return clean.replace(/\.[^.]+$/, '');
}

export function formatVariantSimilarityText(keepLabel, similarity) {
    if (similarity == null || similarity === '') return '';
    const value = Number(similarity);
    if (!Number.isFinite(value)) return '';
    const prefix = keepLabel === '较新版' ? '与较新版相似' : '与推荐项相似';
    return `${prefix} ${value}%`;
}

function latestImportTimestamp(meta) {
    let latest = 0;
    for (const binding of Array.isArray(meta?.charBindings) ? meta.charBindings : []) {
        const timestamp = Number(binding?.importTimestamp || 0);
        if (Number.isFinite(timestamp) && timestamp > latest) latest = timestamp;
    }
    return latest;
}

function dayKey(timestamp) {
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export function formatDedupImportDate(timestamp, { includeTime = false, now = Date.now() } = {}) {
    const value = Number(timestamp);
    if (!Number.isFinite(value) || value <= 0) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const pad = (number) => String(number).padStart(2, '0');
    const md = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    const dateLabel = date.getFullYear() === new Date(now).getFullYear()
        ? md
        : `${date.getFullYear()}-${md}`;
    const time = includeTime ? ` ${pad(date.getHours())}:${pad(date.getMinutes())}` : '';
    return `${dateLabel}${time} 导入`;
}

/** Build per-book import labels and same-name avatar disambiguators for result groups. */
export function buildDedupGroupDisplayInfo(groups, metaMap, { now = Date.now() } = {}) {
    const importDatesByBook = new Map();
    const avatarConflictsByBook = new Map();

    for (const rawGroup of Array.isArray(groups) ? groups : []) {
        const books = [...new Set((rawGroup || []).map((name) => String(name ?? '').trim()).filter(Boolean))];
        const timestamps = new Map();
        const namesToAvatars = new Map();
        for (const book of books) {
            const meta = metaMap?.get?.(book) || {};
            const timestamp = latestImportTimestamp(meta);
            if (timestamp) timestamps.set(book, timestamp);
            for (const binding of Array.isArray(meta.charBindings) ? meta.charBindings : []) {
                const name = String(binding?.charName ?? '').trim();
                const avatar = String(binding?.avatar ?? '').trim();
                if (!name || !avatar) continue;
                if (!namesToAvatars.has(name)) namesToAvatars.set(name, new Set());
                namesToAvatars.get(name).add(avatar);
            }
        }

        const datesToBooks = new Map();
        for (const [book, timestamp] of timestamps) {
            const key = dayKey(timestamp);
            if (!datesToBooks.has(key)) datesToBooks.set(key, []);
            datesToBooks.get(key).push([book, timestamp]);
        }
        for (const [book, timestamp] of timestamps) {
            const sameDay = datesToBooks.get(dayKey(timestamp)) || [];
            const distinctTimes = new Set(sameDay.map(([, value]) => value));
            importDatesByBook.set(book, formatDedupImportDate(timestamp, {
                includeTime: sameDay.length > 1 && distinctTimes.size > 1,
                now,
            }));
        }

        const conflictingAvatars = new Set();
        for (const avatars of namesToAvatars.values()) {
            if (avatars.size > 1) for (const avatar of avatars) conflictingAvatars.add(avatar);
        }
        if (conflictingAvatars.size > 0) {
            for (const book of books) {
                const avatars = (metaMap?.get?.(book)?.charBindings || [])
                    .map((binding) => String(binding?.avatar ?? '').trim())
                    .filter((avatar) => conflictingAvatars.has(avatar));
                if (avatars.length > 0) {
                    const merged = avatarConflictsByBook.get(book) || new Set();
                    for (const avatar of avatars) merged.add(avatar);
                    avatarConflictsByBook.set(book, merged);
                }
            }
        }
    }
    return { importDatesByBook, avatarConflictsByBook };
}

/** Only live primary bindings are eligible; extra, embedded and orphan refs stay out. */
export function collectPrimaryCardCleanupCandidates(targetBooks, metaMap) {
    const candidates = new Map();
    for (const book of targetBooks || []) {
        for (const binding of metaMap?.get?.(book)?.charBindings || []) {
            if (binding?.source !== 'primary' || binding?.orphan) continue;
            const avatar = String(binding?.avatar ?? '').trim();
            if (!avatar) continue;
            const candidate = candidates.get(avatar) || {
                avatar,
                charName: String(binding?.charName ?? '').trim() || avatarFileLabel(avatar),
                importTime: String(binding?.importTime ?? '').trim(),
                books: new Set(),
            };
            candidate.books.add(book);
            if (!candidate.importTime && binding?.importTime) candidate.importTime = String(binding.importTime);
            candidates.set(avatar, candidate);
        }
    }
    return [...candidates.values()].map((candidate) => ({ ...candidate, books: [...candidate.books] }));
}

/** Retained books from the same visible duplicate group that can receive this primary binding. */
export function getPrimaryRebindTargets(candidate, targetBooks, groups) {
    const targetSet = new Set(targetBooks || []);
    const retained = new Set();
    for (const book of candidate?.books || []) {
        for (const group of groups || []) {
            if (!Array.isArray(group) || !group.includes(book)) continue;
            for (const name of group) {
                if (name && !targetSet.has(name)) retained.add(name);
            }
        }
    }
    return [...retained];
}

/** Strict set comparison used before a migration can authorize deleting a source book. */
export function samePrimaryBindingSet(expectedAvatars, liveAvatars) {
    const expected = new Set(Array.from(expectedAvatars || [], (avatar) => String(avatar ?? '').trim()).filter(Boolean));
    const live = new Set(Array.from(liveAvatars || [], (avatar) => String(avatar ?? '').trim()).filter(Boolean));
    return expected.size === live.size && [...expected].every((avatar) => live.has(avatar));
}

/** Settle only one source-book's migrations after its binding and directory checks finish. */
export function settleDedupBookRebindings(cleanupResult, bookRebound, { verified = false, partialRebound = [], rolledBack = [] } = {}) {
    if (verified) {
        cleanupResult.rebound.push(...bookRebound, ...partialRebound);
        return cleanupResult.rebound;
    }
    const rolledBackAvatars = new Set(
        Array.from(rolledBack || [], (item) => String(item?.candidate?.avatar ?? '').trim()).filter(Boolean),
    );
    const remaining = [...bookRebound, ...partialRebound].filter((item) => {
        const avatar = String(item?.candidate?.avatar ?? '').trim();
        return !avatar || !rolledBackAvatars.has(avatar);
    });
    cleanupResult.partialRebound.push(...remaining);
    return cleanupResult.partialRebound;
}

/** Best-effort reverse rollback of already-rebound cards back to their original source worldbook. */
export async function rollbackDedupBookRebindings(
    reboundEntries,
    originalBookName,
    { rebindFn, settings = null, onProgress = null } = {},
) {
    const cleanOriginal = String(originalBookName ?? '').trim();
    const rolledBack = [];
    const rollbackFailed = [];
    if (!cleanOriginal || typeof rebindFn !== 'function' || !Array.isArray(reboundEntries) || reboundEntries.length === 0) {
        return { rolledBack, rollbackFailed };
    }
    const uniqueByAvatar = new Map();
    for (const entry of reboundEntries) {
        const avatar = String(entry?.candidate?.avatar ?? '').trim();
        if (!avatar || entry?.missing === true || entry?.unread === true) continue;
        // Never overwrite an external binding mutation detected during final verification.
        if (Object.hasOwn(entry, 'actual')) {
            const actualBook = String(entry.actual ?? '').trim();
            const targetBook = String(entry.targetName ?? '').trim();
            if (actualBook !== targetBook) continue;
        }
        uniqueByAvatar.set(avatar, entry);
    }
    const targets = [...uniqueByAvatar.values()].reverse();
    let done = 0;
    for (const item of targets) {
        done += 1;
        onProgress?.(done, targets.length, item);
        const expectedCurrent = String(item?.targetName || '').trim();
        try {
            const moved = await rebindFn(item.candidate.avatar, cleanOriginal, expectedCurrent, settings);
            if (moved?.ok) {
                rolledBack.push({
                    candidate: item.candidate,
                    fromBook: expectedCurrent,
                    restoredBook: cleanOriginal,
                });
            } else {
                rollbackFailed.push({
                    ...item,
                    error: String(moved?.error || '回滚失败'),
                });
            }
        } catch (err) {
            rollbackFailed.push({
                ...item,
                error: String(err?.message || err || '回滚失败'),
            });
        }
    }
    return { rolledBack, rollbackFailed };
}

/** Format a concise Chinese rollback outcome summary for user-facing alerts and toasts. */
export function formatDedupRollbackSummary({ rolledBack = [], rollbackFailed = [] } = {}, originalBookName = '') {
    const cleanOriginal = String(originalBookName ?? '').trim();
    const okCount = Array.isArray(rolledBack) ? rolledBack.length : 0;
    const failCount = Array.isArray(rollbackFailed) ? rollbackFailed.length : 0;
    if (okCount === 0 && failCount === 0) return '';
    const failedNames = failCount > 0
        ? rollbackFailed.slice(0, 2).map((item) => item?.candidate?.charName || item?.candidate?.avatar || '未知角色').join('、')
        : '';
    if (okCount > 0 && failCount === 0) {
        return cleanOriginal
            ? `已自动回滚 ${okCount} 张角色卡恢复绑定「${cleanOriginal}」`
            : `已自动回滚 ${okCount} 张角色卡`;
    }
    if (okCount > 0 && failCount > 0) {
        return `已自动回滚 ${okCount} 张角色卡；另有 ${failCount} 张回滚失败（${failedNames}），请手动核对`;
    }
    return `自动回滚 ${failCount} 张角色卡失败（${failedNames}），请手动核对`;
}

/** Match a user-confirmed file identifier exactly and reject case-folded collisions. */
export function hasUniqueExactWorldbookName(directoryNames, expectedName) {
    if (!Array.isArray(directoryNames)) return false;
    const exactName = String(expectedName ?? '').trim();
    if (!exactName) return false;
    const foldedName = exactName.toLocaleLowerCase();
    let exactMatches = 0;
    let foldedMatches = 0;
    for (const rawName of directoryNames) {
        const name = String(rawName ?? '').trim();
        if (name === exactName) exactMatches += 1;
        if (name.toLocaleLowerCase() === foldedName) foldedMatches += 1;
    }
    return exactMatches === 1 && foldedMatches === 1;
}

/** Return the two high-risk reasons that must be shown before optional card deletion. */
export function getPrimaryCardCleanupWarnings(candidate, targetBooks, groups, metaMap) {
    const targetSet = new Set(targetBooks || []);
    const warnings = new Set();
    for (const book of candidate?.books || []) {
        for (const group of groups || []) {
            if (!group.includes(book)) continue;
            const retainedBooks = group.filter((name) => !targetSet.has(name));
            if (retainedBooks.length === 0) continue;
            const retainedBindings = retainedBooks.flatMap((name) => metaMap?.get?.(name)?.charBindings || [])
                .filter((binding) => !binding?.orphan && String(binding?.avatar ?? '').trim());
            if (retainedBindings.length === 0) warnings.add('保留书未绑定角色');
            else if (!retainedBindings.some((binding) => String(binding?.charName ?? '').trim() === candidate.charName)) {
                warnings.add('角色名不同');
            }
        }
    }
    return [...warnings];
}
