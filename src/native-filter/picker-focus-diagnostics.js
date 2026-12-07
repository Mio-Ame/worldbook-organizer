/** Delayed picker diagnostics belong to the native-filter lifecycle, not the page. */
export function schedulePickerOpenFocus(source, { signal, diagnostics, isMobile }, runtime = globalThis) {
    if (!signal || signal.aborted || !runtime.document || typeof runtime.setTimeout !== 'function') return;
    const cancel = () => runtime.clearTimeout(timer);
    const timer = runtime.setTimeout(() => {
        signal.removeEventListener('abort', cancel);
        // WHY: A stale focus probe after disable would rebind the phone-cache window listeners.
        if (signal.aborted || !runtime.document) return;
        const el = runtime.document.activeElement;
        const isSearchInput = Boolean(el && el.tagName === 'INPUT' && /search/i.test(el.type || ''));
        diagnostics.pickerOpenFocus = {
            source,
            active: el ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}` : 'none',
            isSearchInput,
            valueLen: isSearchInput ? String(el.value || '').length : 0,
            mobile: isMobile(),
            at: Date.now(),
        };
    }, 250);
    signal.addEventListener('abort', cancel, { once: true });
}
