/**
 * 240-groupsource: the only classification → group-pill projection.
 * Never look at select options, mounted globals, or mobileGlobalNames here.
 */
export function groupsFromSections(sections = [], {
    pinnedCount = 0,
    pinnedId = '__pinned__',
    excludeBooks = new Set(),
} = {}) {
    const excluded = excludeBooks instanceof Set ? excludeBooks : new Set(excludeBooks || []);
    const groups = (Array.isArray(sections) ? sections : [])
        .map((section) => {
            if (!section) return null;
            const books = Array.isArray(section.books) ? section.books : [];
            const count = books.filter((book) => {
                const name = typeof book === 'string' ? book : (book?.name || book?.title || '');
                return !excluded.has(name);
            }).length;
            if (count <= 0) return null;
            return { id: section.id, label: `${section.name} ${count}`, count };
        })
        .filter(Boolean);
    if (pinnedCount > 0 && !groups.some((group) => group.id === pinnedId)) {
        groups.unshift({ id: pinnedId, label: `已收藏 ${pinnedCount}`, count: pinnedCount });
    }
    return groups;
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
            const baseLabel = head.getAttribute('data-wbo-group-label')
                || (head.textContent || '').trim();
            const count = Number(head.getAttribute('data-wbo-group-count')) || 0;
            return { id, label: count > 0 ? `${baseLabel} ${count}` : baseLabel, count };
        })
        .filter(Boolean);
}
