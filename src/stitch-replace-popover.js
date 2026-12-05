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
        const maxHeight = Math.min(520, Math.max(0, vh - edge * 2));
        const preferredTop = rect ? rect.bottom + 4 : viewTop + edge;
        const top = Math.max(viewTop + edge, Math.min(preferredTop, viewTop + vh - maxHeight - edge));
        Object.assign(popover.style, { width: width + 'px', left: left + 'px', top: top + 'px', maxHeight: maxHeight + 'px' });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(position); };
    position();
    window.addEventListener('resize', schedule);
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    return () => {
        if (frame) cancelAnimationFrame(frame);
        window.removeEventListener('resize', schedule);
        viewport?.removeEventListener('resize', schedule);
        viewport?.removeEventListener('scroll', schedule);
    };
}
