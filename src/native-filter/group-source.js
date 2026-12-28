import { groupLabel } from '../worldbook-labels.js';
/**
 * 241-nofilter: the only allowed filter is books.length > 0.
 * Never filter by mounted state, visible rows, select options, or mobileGlobalNames.
 */
export function groupsRawFromSections(sections = [], {
    pinnedCount = 0,
    pinnedId = '__pinned__',
    byNameCounts = null,
} = {}) {
    const raw = (Array.isArray(sections) ? sections : [])
        .map((section) => {
            if (!section) return null;
            const fallbackCount = Array.isArray(section.books) ? section.books.length : 0;
            const count = byNameCounts instanceof Map
                ? (byNameCounts.get(section.id) || 0)
                : fallbackCount;
            return { id: section.id, label: `${groupLabel(section.id, section.name)} ${count}`, count };
        })
        .filter(Boolean);
    if (pinnedCount > 0 && !raw.some((group) => group.id === pinnedId)) {
        raw.unshift({ id: pinnedId, label: `已收藏 ${pinnedCount}`, count: pinnedCount });
    }
    return raw;
}

/** Aggregate real book counts by groupId; sections only provide id/name/order. */
export function groupCountsByName(byName) {
    const counts = new Map();
    for (const meta of (byName?.values?.() || [])) {
        const gid = meta?.groupId;
        if (!gid) continue;
        counts.set(gid, (counts.get(gid) || 0) + 1);
    }
    return counts;
}

export function groupsFromSections(sections = [], options = {}) {
    return groupsRawFromSections(sections, options).filter((group) => group.count > 0);
}

/**
 * Last-resort source when the classification snapshot is empty but headings were already
 * inserted: every heading must carry data-wbo-group-id.
 */
export function groupsFromHeads(heads = []) {
    return (Array.isArray(heads) ? heads : [])
        .map((head) => {
            const id = head?.getAttribute?.('data-wbo-group-id');
            if (!id) return null;
            const baseLabel = groupLabel(id, head.getAttribute('data-wbo-group-label')
                || (head.textContent || '').trim());
            const count = Number(head.getAttribute('data-wbo-group-count')) || 0;
            return { id, label: count > 0 ? `${baseLabel} ${count}` : baseLabel, count };
        })
        .filter(Boolean);
}
