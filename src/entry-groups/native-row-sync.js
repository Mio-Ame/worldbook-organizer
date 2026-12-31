const ROW = '.world_entry[uid]:not(.ui-sortable-helper):not(.ui-sortable-placeholder)';
const PART = '#world_popup, #world_info_pagination, #world_info_pagination select, #world_popup_entries_list, #WIEntryHeaderTitlesPC';
const activeList = () => document.getElementById('world_popup_entries_list');
const isForeignMobileOverlayNode = (node) => {
    if (!(node instanceof Element)) return false;
    if (typeof node.className === 'string' && node.className.includes('bai-bai-wi-mobile-')) return true;
    return Boolean(node.closest?.('[class*="bai-bai-wi-mobile-"]'));
};

// WHY: Host rows can arrive over several mutations, and two consecutive
// books can reuse the very same UIDs. Track node identity across a switch.
export function createNativeRowSync({ currentBook, active, sync, defer, cancelDeferred, mounted, takeRecords }) {
    let frame = null, generation = 0, batch = null, stopped = false;
    let book = currentBook();
    let list = activeList();
    let rows = new Set(list?.querySelectorAll(ROW));
    const stale = new Set();

    function cancel() {
        generation++;
        if (frame !== null) globalThis.cancelAnimationFrame?.(frame);
        frame = batch = null;
        cancelDeferred();
    }
    function change() {
        cancel();
        const next = currentBook();
        if (next === book) return;
        for (const row of rows) stale.add(row);
        rows = new Set();
        book = next;
    }
    function ready() {
        if (stopped || currentBook() !== book || activeList() !== list) return false;
        for (const row of stale) {
            if (list?.contains(row)) return false;
            stale.delete(row);
        }
        return true;
    }
    function enqueue(row) {
        cancelDeferred();
        batch = { row, list, book, uid: row.getAttribute('uid') };
        if (frame !== null) return;
        if (typeof requestAnimationFrame !== 'function') return defer();
        const epoch = generation;
        frame = requestAnimationFrame(() => {
            if (epoch !== generation || stopped) return;
            const job = batch;
            frame = batch = null;
            if (!active() || job.list !== activeList() || job.book !== currentBook()) return;
            if (!ready() || !list?.isConnected || !list.contains(job.row)
                || !job.row.matches(ROW) || job.row.getAttribute('uid') !== job.uid) return defer();
            cancelDeferred();
            try { sync(); takeRecords?.(); } catch { defer(); }
        });
    }
    function observe(records) {
        if (stopped) return;
        if (currentBook() !== book) change();
        const next = activeList();
        let changed = next !== list;
        if (changed) {
            cancel();
            list = next;
            rows.clear();
            stale.clear();
        }
        let added;
        function visit(node, insert) {
            if (!(node instanceof Element) || isForeignMobileOverlayNode(node)) return;
            // The layout helper promotes this exact header out of a host row.
            if (node.id === 'WIEntryHeaderTitlesPC' && insert && records.some(record =>
                record.target.closest?.('.world_entry[uid]') && [...record.removedNodes].includes(node))) return;
            if (node.matches(PART) || node.querySelector(PART)) changed = true;
            const candidates = node.matches(ROW) ? [node] : node.querySelectorAll(ROW);
            for (const row of candidates) {
                if (!insert) {
                    if (!list?.contains(row)) {
                        if (rows.delete(row) || stale.delete(row)) changed = true;
                    }
                } else if (list?.contains(row) && !rows.has(row) && !stale.has(row)) {
                    rows.add(row);
                    added = row;
                }
            }
        }
        for (const record of records) {
            if (record.target.closest?.('.world_entry[uid]') || isForeignMobileOverlayNode(record.target)) continue;
            for (const node of record.removedNodes) visit(node, false);
            for (const node of record.addedNodes) visit(node, true);
        }
        if (added) {
            mounted(rows.size);
            if (book && active()) return enqueue(added);
            changed = true;
        }
        if (changed && frame === null) defer();
    }
    return { change, observe, ready, dispose() {
        stopped = true;
        cancel();
        rows.clear();
        stale.clear();
    } };
}
