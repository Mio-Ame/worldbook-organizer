export function positionBookMoreMenu(anchor, menu, backdrop) {
    const viewport = globalThis.visualViewport;
    const position = () => {
        const anchorRect = anchor.getBoundingClientRect();
        const origin = backdrop.getBoundingClientRect();
        const offsetLeft = viewport?.offsetLeft ?? 0;
        const offsetTop = viewport?.offsetTop ?? 0;
        const left = offsetLeft + 10;
        const right = offsetLeft + (viewport?.width || globalThis.innerWidth) - 10;
        const top = offsetTop + 10;
        const bottom = offsetTop + (viewport?.height || globalThis.innerHeight) - 10;
        const width = Math.max(0, Math.min(164, right - left));
        const x = Math.max(left, Math.min(anchorRect.right - width, right - width));
        menu.style.width = `${width}px`;
        menu.style.left = `${x - origin.left - (backdrop.clientLeft || 0)}px`;

        const aboveEdge = Math.min(anchorRect.top - 4, bottom);
        const belowEdge = Math.max(anchorRect.bottom + 4, top);
        const above = Math.max(0, aboveEdge - top);
        const below = Math.max(0, bottom - belowEdge);
        const menuHeight = menu.getBoundingClientRect().height;
        const contentHeight = menu.scrollHeight + Math.max(0, menuHeight - menu.clientHeight);
        const openAbove = contentHeight > below && above > below;
        menu.style.setProperty('max-height', `${openAbove ? above : below}px`, 'important');
        const height = menu.getBoundingClientRect().height;
        const y = openAbove ? aboveEdge - height : belowEdge;
        const clampedY = Math.max(top, Math.min(y, bottom - height));
        menu.style.top = `${clampedY - origin.top - (backdrop.clientTop || 0)}px`;
    };

    // WHY: on phones the keyboard and browser chrome can shrink or pan the visual viewport alone.
    position();
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position, { passive: true });
    // WHY: v2.35.323 also repositioned on window resize, even without a visualViewport event.
    globalThis.addEventListener('resize', position);
    return () => {
        viewport?.removeEventListener('resize', position);
        viewport?.removeEventListener('scroll', position);
        globalThis.removeEventListener('resize', position);
    };
}
