/** Keep native group pin state visible after host icon conversion. */
export function syncGroupPinIcon(button, pinned) {
    const icon = button.querySelector('i');
    if (icon) {
        icon.className = `${pinned ? 'fa-solid' : 'fa-regular'} fa-star`;
        return;
    }
    // WHY: SVG className is read-only; refreshing a host-converted star must not abort group controls.
    const fill = pinned ? 'currentColor' : 'none';
    if (button.querySelector('svg[data-wbo-group-pin]')?.getAttribute('fill') === fill) return;
    const svg = button.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: '14', height: '14',
        'aria-hidden': 'true', 'data-wbo-group-pin': '', fill, stroke: 'currentColor', 'stroke-width': '1.5' })) {
        svg.setAttribute(key, value);
    }
    const path = button.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'm12 2 3.09 6.26L22 9.27l-5 4.87L18.18 21 12 17.77 5.82 21 7 14.14 2 9.27l6.91-1.01Z');
    svg.appendChild(path);
    const oldSvg = button.querySelector('svg');
    if (oldSvg) oldSvg.replaceWith(svg);
    else button.prepend(svg);
}
