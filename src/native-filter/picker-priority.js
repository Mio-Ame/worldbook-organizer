// Cache only a real identity and its offset, never a list or a row. Resolve the identity
// against the freshly sorted, expanded books; no old absolute row position is reused.
const lastVisible = new WeakMap();
export function rememberDeepRow(select, list, key) {
    let views = lastVisible.get(select);
    if (!views) lastVisible.set(select, views = new Map());
    views.delete(key);
    if (!(list.scrollTop > 0)) return;
    const rows = list.querySelectorAll('.wbo-mp-row, .is-collapsed > .wbo-mp-sec-head');
    const top = list.getBoundingClientRect().top;
    let lo = 0, hi = rows.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (rows[mid].getBoundingClientRect().top < top) lo = mid + 1;
        else hi = mid;
    }
    const row = rows[lo];
    const name = row?.querySelector('[data-mp-world]')?.dataset.mpWorld;
    const header = row?.dataset.mpToggle;
    if (name || header) views.set(key, { saved: list.scrollTop, name, header, offset: row.getBoundingClientRect().top - top });
}

export function priorityRow(select, restore) {
    if (!restore) return null;
    const last = lastVisible.get(select)?.get(restore.key);
    return restore.anchor || (last?.saved === restore.saved ? last : null);
}

// WHY: include one real target neighborhood in the opening budget. Keep every inserted
// row, fill the gap first, then append the tail. No spacers or scrolling window.
export function splitPriority(books, count, priority) {
    if (!priority) return null;
    // A planned interval may cross several section bodies, including an empty prefix.
    if (priority.range) {
        const { head, start, end } = priority.range;
        const offset = priority.cursor;
        priority.cursor += books.length;
        if (offset >= end || priority.cursor <= head) return null;
        const local = index => Math.max(0, Math.min(books.length, index - offset));
        return { head: local(head), start: local(start), end: local(end) };
    }
    const at = books.findIndex(book => book.realName === priority.name);
    if (at < 0 || books.length <= count || at + 12 < count || count <= 0) return null;
    const length = Math.min(count, 36);
    const start = Math.min(Math.max(count - length, at - Math.floor(length / 3)), books.length - length);
    return { head: count - length, start, end: start + length };
}
