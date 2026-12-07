/** Coalesce width changes without treating the pill rail's own height changes as resizes. */
export function createManagerPillsResizeSync(sync, runtime = globalThis) {
    let width = null;
    let frame = null;
    let disposed = false;
    const observe = (entries) => {
        if (disposed) return;
        const next = entries?.[0]?.contentRect?.width;
        if (!Number.isFinite(next) || next === width) return;
        // WHY: a time-based echo guard discarded real widths during quick desktop/mobile changes.
        width = next;
        if (frame !== null) return;
        frame = runtime.requestAnimationFrame(() => {
            frame = null;
            if (!disposed) sync();
        });
    };
    observe.dispose = () => {
        disposed = true;
        if (frame !== null) runtime.cancelAnimationFrame(frame);
        frame = null;
    };
    return observe;
}