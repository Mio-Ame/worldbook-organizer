export function anchorReplacePopover(popover, anchor) {
    const viewport = window.visualViewport;
    const edge = 8;
    let frame = 0;
    const position = () => {
        frame = 0;
        const rect = anchor?.getBoundingClientRect();
        const viewLeft = viewport?.offsetLeft || 0;
        const viewTop = viewport?.offsetTop || 0;
        const vw = viewport?.width || window.innerWidth;
        const vh = viewport?.height || window.innerHeight;
        const width = Math.min(420, Math.max(300, rect?.width || 320), Math.max(0, vw - edge * 2));
        const left = Math.max(viewLeft + edge, Math.min(rect ? rect.right - width : viewLeft + (vw - width) / 2, viewLeft + vw - width - edge));
        const maxHeight = Math.min(520, Math.max(180, vh - edge * 2));
        const actualH = Math.min(maxHeight, popover.offsetHeight || popover.scrollHeight || 260);
        const spaceBelow = rect ? (viewTop + vh - edge - (rect.bottom + 4)) : maxHeight;
        const spaceAbove = rect ? ((rect.top - 4) - (viewTop + edge)) : 0;
        let top;
        let effectiveMaxH;
        if (rect && spaceBelow < actualH && spaceAbove > spaceBelow) {
            effectiveMaxH = Math.min(maxHeight, Math.max(160, Math.floor(spaceAbove)));
            const placedH = Math.min(actualH, effectiveMaxH);
            top = Math.max(viewTop + edge, rect.top - 4 - placedH);
        } else {
            const preferredTop = rect ? rect.bottom + 4 : viewTop + edge;
            top = Math.max(viewTop + edge, Math.min(preferredTop, viewTop + vh - actualH - edge));
            effectiveMaxH = Math.min(maxHeight, Math.max(160, Math.floor(viewTop + vh - edge - top)));
        }
        Object.assign(popover.style, {
            width: `${Math.round(width)}px`,
            left: `${Math.round(left)}px`,
            top: `${Math.round(top)}px`,
            maxHeight: `${Math.round(effectiveMaxH)}px`,
        });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(position); };
    position();
    let resizeObs = null;
    if (typeof globalThis.ResizeObserver === 'function') {
        resizeObs = new globalThis.ResizeObserver(schedule);
        resizeObs.observe(popover);
    }
    window.addEventListener('resize', schedule);
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule, { passive: true });
    return () => {
        if (frame) cancelAnimationFrame(frame);
        resizeObs?.disconnect();
        window.removeEventListener('resize', schedule);
        viewport?.removeEventListener('resize', schedule);
        viewport?.removeEventListener('scroll', schedule);
    };
}
