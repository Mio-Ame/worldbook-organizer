/** Small, event-driven compatibility helpers; no observers, timers or saved-data writes. */
export function syncWindowFullscreenIcon(button, floating) {
    const icon = button.querySelector('i');
    if (icon) {
        icon.className = `fa-solid ${floating ? 'fa-expand' : 'fa-compress'}`;
        return;
    }
    // WHY: host icon renderers may replace <i> with SVG; never abort window setup on a missing <i>.
    const svg = button.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    const path = button.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', floating
        ? 'M6 2H2v4m8-4h4v4M2 10v4h4m8-4v4h-4'
        : 'M2 6h4V2m4 0v4h4M6 14v-4H2m8 4v-4h4');
    svg.appendChild(path);
    button.replaceChildren(svg);
}

export function recoverWindowOnReopen(modal, bounds, restore) {
    const rect = modal.getBoundingClientRect();
    const valid = ['left', 'top', 'width', 'height'].every(key => Number.isFinite(rect[key]))
        && rect.width > 0 && rect.height > 0
        && rect.left >= -1 && rect.top >= -1
        && rect.left + rect.width <= bounds.vw + 1
        && rect.top + rect.height <= bounds.vh + 1;
    if (valid) return false;
    // WHY: showing an existing overlay cannot recover a window whose geometry is still outside the viewport.
    restore();
    return true;
}
