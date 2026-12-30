// WHY: jQuery :selected reads selectedIndex per option. With no selection this scans
// the entire list on every read, twice in Select2's synchronous opening stack.
export function fastEmptySelection(select, $) {
    if (!select?.multiple || select.options.length < 200 || select.selectedOptions.length) return;
    const adapter = $(select).data('select2')?.dataAdapter;
    const amd = $.fn?.select2?.amd;
    if (adapter?.$element?.[0] !== select || !amd?.require || Object.hasOwn(adapter, 'current')) return;
    let original;
    try { original = amd.require('select2/data/select').prototype.current; } catch { return; }
    if (typeof original !== 'function' || adapter.current !== original || !Object.isExtensible(adapter)) return;
    function current(callback) {
        if (this === adapter && !select.selectedOptions.length) return callback([]);
        return original.apply(this, arguments);
    }
    try { adapter.current = current; } catch { return; }
    queueMicrotask(() => {
        if (adapter.current === current) delete adapter.current;
    });
}
