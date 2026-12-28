// Use the final DOM order, never the order in which groups were expanded.
// A zero box breaks monotonicity. Fall back to a bounded scan and let the
// regular background batch make progress even when layout is unavailable.
export function viewportBatch(list, rows, pending, limit) {
    const box = list.getBoundingClientRect();
    const top = box.top - 160;
    const bottom = (box.height > 0 ? Math.min(box.bottom, box.top + 520) : box.bottom) + 160;
    const near = [];
    let lo = 0, hi = rows.length, budget = 48;
    while (lo < hi && budget > 0) {
        const mid = (lo + hi) >> 1;
        const rect = rows[mid].getBoundingClientRect();
        budget--;
        if (!rect.height) break;
        if (rect.bottom < top) lo = mid + 1;
        else hi = mid;
    }
    for (let i = lo; i < rows.length && budget-- > 0 && near.length < limit; i++) {
        const row = rows[i];
        const rect = row.getBoundingClientRect();
        if (!rect.height) continue;
        if (rect.top > bottom) break;
        if (rect.bottom >= top && pending.delete(row) && row.isConnected) near.push(row);
    }
    return near;
}
