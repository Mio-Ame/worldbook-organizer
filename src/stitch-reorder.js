import {
    computeReorderedEntries,
    deepClone,
} from './core.js';
import {
    extractPresetEntriesForStitch,
    resolvePresetPromptOrderBucket,
} from './core/stitch.js';

export function moveBefore(items, movedIds, beforeId, uidOf = (id) => id) {
    const picked = items.filter((item) => movedIds.has(uidOf(item)));
    const remaining = items.filter((item) => !movedIds.has(uidOf(item)));
    const index = remaining.findIndex((item) => uidOf(item) === beforeId);
    remaining.splice(index < 0 ? remaining.length : index, 0, ...picked);
    return remaining;
}

export function planStitchEntryReorder(entries, groupConfig, sourceUids, { targetUid, targetGroupId }) {
    const ordered = entries.map((item) => String(item.uid));
    const moved = new Set(sourceUids.map(String));
    const assignments = groupConfig?.assignments || {};
    const validGroups = new Set(groupConfig?.groups?.map(({ id }) => String(id)));
    const groupOf = (id) => validGroups.has(assignments[id]) ? assignments[id] : '__ungrouped__';
    const targetGroup = validGroups.has(targetGroupId) ? targetGroupId : '__ungrouped__';
    const target = targetUid == null ? null : String(targetUid);
    if (!ordered.some((id) => moved.has(id))) return null;

    const anchorIndex = ordered.indexOf(target);
    const groupIds = ordered.filter((id) => groupOf(id) === targetGroup);
    const remainingGroupIds = groupIds.filter((id) => !moved.has(id));
    let before = anchorIndex >= 0
        ? ordered.slice(anchorIndex).find((id) => !moved.has(id) && groupOf(id) === targetGroup)
        : undefined;
    if (before === undefined && remainingGroupIds.length) {
        const groupEnd = ordered.lastIndexOf(remainingGroupIds.at(-1));
        before = ordered.slice(groupEnd + 1).find((id) => !moved.has(id));
    }
    if (before === undefined && remainingGroupIds.length === 0 && targetGroup !== '__ungrouped__' && groupConfig?.groups?.length) {
        const gIdx = groupConfig.groups.findIndex((g) => String(g.id) === targetGroup);
        if (gIdx >= 0) {
            for (let i = gIdx + 1; i < groupConfig.groups.length; i += 1) {
                const nextGid = String(groupConfig.groups[i].id);
                const firstNext = ordered.find((id) => !moved.has(id) && groupOf(id) === nextGid);
                if (firstNext !== undefined) {
                    before = firstNext;
                    break;
                }
            }
            if (before === undefined) {
                for (let i = gIdx - 1; i >= 0; i -= 1) {
                    const prevGid = String(groupConfig.groups[i].id);
                    const prevRemaining = ordered.filter((id) => !moved.has(id) && groupOf(id) === prevGid);
                    if (prevRemaining.length > 0) {
                        const prevEnd = ordered.lastIndexOf(prevRemaining.at(-1));
                        before = ordered.slice(prevEnd + 1).find((id) => !moved.has(id));
                        break;
                    }
                }
            }
            if (before === undefined) {
                const firstUngrouped = ordered.find((id) => !moved.has(id) && groupOf(id) === '__ungrouped__');
                if (firstUngrouped !== undefined) before = firstUngrouped;
            }
        }
    }
    const groupChanged = Boolean(groupConfig && ordered.some((id) => moved.has(id) && groupOf(id) !== targetGroup));
    if (!groupChanged && groupIds.every((id) => moved.has(id))) return null;
    const next = moveBefore(ordered, moved, before);
    const nextGroupIds = next.filter((id) => groupOf(id) === targetGroup);
    if (!groupChanged && nextGroupIds.every((id, i) => id === groupIds[i])) return null;
    return { orderedUids: next, moved, before, targetGroup, groupChanged };
}

export function reorderWorldbookDraft(payload, orderedUids) {
    const next = deepClone(payload);
    const originals = next.originalData?.entries;
    const byId = new Map(Object.entries(originals || {}).map(([key, entry]) => [String(entry?.uid ?? entry?.id ?? key), entry]));
    for (const { key, uid, displayIndex } of computeReorderedEntries(next.entries, orderedUids).updates) {
        const raw = next.entries[key];
        raw.displayIndex = displayIndex;
        if (!raw.extensions || typeof raw.extensions !== 'object' || Array.isArray(raw.extensions)) raw.extensions = {};
        raw.extensions.display_index = displayIndex;
        const original = byId.get(uid);
        if (!original) continue;
        if (!original.extensions || typeof original.extensions !== 'object' || Array.isArray(original.extensions)) original.extensions = {};
        original.extensions.display_index = displayIndex;
        if (Object.hasOwn(original, 'displayIndex')) original.displayIndex = displayIndex;
    }
    return next;
}

export function reorderPresetDraftEntries(payload, { orderedUids, moved, before }) {
    const next = deepClone(payload);
    const uidOf = (item) => String(item?.identifier ?? '');
    next.prompts = moveBefore(next.prompts, moved, before, uidOf);
    const active = resolvePresetPromptOrderBucket(next, { createIfMissing: false });
    for (const bucket of Array.isArray(next.prompt_order) ? next.prompt_order : []) {
        if (!Array.isArray(bucket?.order)) continue;
        if (bucket === active) {
            const rank = new Map(orderedUids.map((id, index) => [id, index]));
            const known = bucket.order.filter((item) => rank.has(uidOf(item)))
                .sort((a, b) => rank.get(uidOf(a)) - rank.get(uidOf(b)));
            let index = 0;
            bucket.order = bucket.order.map((item) => rank.has(uidOf(item)) ? known[index++] : item);
        } else {
            bucket.order = moveBefore(bucket.order, moved, before, uidOf);
        }
    }

    // WHY: Workbench ordering may interleave prompts missing from native prompt_order.
    // Preserve native membership and use a display sequence for that interleaving.
    const owner = next.extensions?.worldbook_organizer;
    if (owner && typeof owner === 'object') delete owner.stitchEntryOrder;
    if (extractPresetEntriesForStitch(next).some((entry, i) => entry.uid !== orderedUids[i])) {
        if (!next.extensions || typeof next.extensions !== 'object' || Array.isArray(next.extensions)) next.extensions = {};
        if (!next.extensions.worldbook_organizer || typeof next.extensions.worldbook_organizer !== 'object') {
            next.extensions.worldbook_organizer = {};
        }
        next.extensions.worldbook_organizer.stitchEntryOrder = orderedUids;
    }
    return next;
}

export function findStitchGroupDrop(list, clientY) {
    const sections = [...list.querySelectorAll('[data-group-section-id]')];
    return sections.find((section) => clientY < section.getBoundingClientRect().bottom) || sections.at(-1);
}

export function pointInElement(element, x, y) {
    const rect = element?.getBoundingClientRect();
    return Boolean(rect && rect.width > 0 && rect.height > 0
        && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
}
