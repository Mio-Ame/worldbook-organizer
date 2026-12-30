// Cache only a real identity and its offset, never a list or a row. Resolve the identity
// against the freshly sorted, expanded books; no old absolute row position is reused.
const lastVisible = new WeakMap();
export function rememberDeepRow(select, list, key) {
    lastVisible.delete(select);
    if (list.scrollTop < 6000) return;
    const rows = list.querySelectorAll('.wbo-mp-row');
    const top = list.getBoundingClientRect().top;
    let lo = 0, hi = rows.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (rows[mid].getBoundingClientRect().top < top) lo = mid + 1;
        else hi = mid;
    }
    const row = rows[lo];
    const name = row?.querySelector('[data-mp-world]')?.dataset.mpWorld;
    if (name) lastVisible.set(select, { key, saved:list.scrollTop, name, offset:row.getBoundingClientRect().top - top });
}

export function priorityRow(select, restore) {
    const last = lastVisible.get(select);
    if (!restore || restore.saved < 6000) return null;
    return restore.anchor || (last?.key === restore.key && last.saved === restore.saved ? last : null);
}

// WHY: include one real target neighborhood in the opening budget. Keep every inserted
// row, fill the gap first, then append the tail. No spacers or scrolling window.
export function splitPriority(books, count, priority) {
    if (!priority || books.length <= count || count < 48) return null;
    const at = books.findIndex(book => book.realName === priority.name);
    if (at < count) return null;
    const start = Math.min(at - 8, books.length - 36);
    return { head:count - 36, start, end:start + 36 };
}
