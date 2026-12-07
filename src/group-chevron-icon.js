/** Keep group navigation controls independent of host Font Awesome DOM conversion. */
export function syncGroupChevronIcon(button, pointsUp) {
    const icon = button.querySelector('i');
    if (icon) {
        icon.className = `fa-solid fa-angles-${pointsUp ? 'up' : 'down'}`;
        return;
    }
    // WHY: host icon renderers replace <i> with SVG; a missing <i> must not abort rendering or clicks.
    const pathData = pointsUp ? 'M3 8l5-5 5 5M3 13l5-5 5 5' : 'M3 3l5 5 5-5M3 8l5 5 5-5';
    if (button.querySelector('svg[data-wbo-group-chevron] path')?.getAttribute('d') === pathData) return;
    const svg = button.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', width: '14', height: '14',
        'aria-hidden': 'true', 'data-wbo-group-chevron': '', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' })) {
        svg.setAttribute(key, value);
    }
    const path = button.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', pathData);
    svg.appendChild(path);
    const oldSvg = button.querySelector('svg');
    if (oldSvg) oldSvg.replaceWith(svg);
    else button.prepend(svg);
}
