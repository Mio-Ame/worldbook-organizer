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

const CHEVRON_DIRECTIONS = new Set(['left', 'right', 'up', 'down']);

/**
 * Set the glyph classes on an icon node, surviving host Font Awesome -> SVG conversion.
 *
 * WHY: `SVGElement.className` is a read-only `SVGAnimatedString`; assigning it throws and aborts
 * the whole click handler. A foreign node also cannot change its own glyph, so swap in a fresh
 * `<i>` and let the host converter take it again.
 */
export function syncIconClass(node, classes) {
    if (!node) return;
    if (node.tagName === 'I' && typeof node.className === 'string') {
        if (node.className !== classes) node.className = classes;
        return;
    }
    // Host converters copy the original classes onto their <svg> (plus their own); skipping already
    // correct glyphs keeps frequent syncs (pill rails, stars) from rebuilding the icon every time.
    if (node.classList && classes.split(/\s+/).every((name) => node.classList.contains(name))) return;
    const doc = node.ownerDocument || globalThis.document;
    if (!doc) return;
    const icon = doc.createElement('i');
    icon.className = classes;
    icon.setAttribute('aria-hidden', 'true');
    node.replaceWith(icon);
}

/** Flip a chevron node (or button containing one) to `direction`, surviving host Font Awesome -> SVG conversion. */
export function syncChevronIcon(node, direction, className = 'wbo-chevron') {
    if (!node) return;
    const dir = CHEVRON_DIRECTIONS.has(direction) ? direction : 'down';
    const classes = `fa-solid fa-chevron-${dir}${className ? ` ${className}` : ''}`;
    if (node.tagName === 'BUTTON') {
        const inner = node.querySelector('i, svg');
        if (inner) {
            syncIconClass(inner, classes);
            return;
        }
        const doc = node.ownerDocument || globalThis.document;
        if (!doc) return;
        const icon = doc.createElement('i');
        icon.className = classes;
        icon.setAttribute('aria-hidden', 'true');
        node.prepend(icon);
        return;
    }
    syncIconClass(node, classes);
}
