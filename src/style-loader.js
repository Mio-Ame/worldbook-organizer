/** Deterministic cascade: base → module → workbench → entry-groups → liquid. */
export const STYLE_LAYER_BASE = Object.freeze({
    base: 100,
    module: 200,
    workbench: 300,
    'entry-groups': 400,
    liquid: 500,
});

function inferLinkRank(el) {
    const explicit = Number(el?.getAttribute?.('data-wbo-style-rank'));
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
    if (el?.hasAttribute?.('data-wbo-liquid-sheet')) return STYLE_LAYER_BASE.liquid;
    if (el?.hasAttribute?.('data-wbo-workbench-style')) return STYLE_LAYER_BASE.workbench;
    const href = String(el?.getAttribute?.('href') || '');
    if (href.includes('entry-groups/native-view.css')) return STYLE_LAYER_BASE['entry-groups'] + 1;
    if (href.includes('entry-groups/style.css')) return STYLE_LAYER_BASE['entry-groups'];
    if (href.includes('styles/10-base-window.css') || href.includes('worldbook-organizer/style.css')) {
        return STYLE_LAYER_BASE.base;
    }
    if (el?.hasAttribute?.('data-wbo-style-ver') || href.includes('worldbook-organizer/styles/')) {
        return STYLE_LAYER_BASE.module;
    }
    return null;
}

/**
 * Compute a deterministic cascade rank for a stylesheet layer and item index.
 * @param {'base'|'module'|'workbench'|'entry-groups'|'liquid'} layer
 * @param {number} [index=0]
 * @returns {number}
 */
export function getStyleLayerRank(layer, index = 0) {
    const base = STYLE_LAYER_BASE[layer] ?? STYLE_LAYER_BASE.module;
    const offset = Number.isFinite(index) ? Math.max(0, Math.min(99, Math.trunc(index))) : 0;
    return base + offset;
}

/**
 * Insert a `<link>` element into `head` at the deterministic position for `(layer, index)`.
 * Guarantees identical final DOM order regardless of which module loads first.
 * @param {HTMLElement} head
 * @param {HTMLLinkElement} link
 * @param {'base'|'module'|'workbench'|'entry-groups'|'liquid'} layer
 * @param {number} [index=0]
 * @returns {HTMLLinkElement}
 */
export function insertWboStylesheet(head, link, layer, index = 0) {
    const rank = getStyleLayerRank(layer, index);
    link.setAttribute?.('data-wbo-style-layer', layer);
    link.setAttribute?.('data-wbo-style-rank', String(rank));
    if (!head) return link;
    const existing = typeof head.querySelectorAll === 'function'
        ? [...head.querySelectorAll('link[rel="stylesheet"]')]
        : (head.children ? [...head.children] : []);
    let anchor = null;
    for (const node of existing) {
        if (node === link) continue;
        if (node.parentNode && node.parentNode !== head) continue;
        const nodeRank = inferLinkRank(node);
        if (nodeRank !== null && nodeRank > rank) {
            anchor = node;
            break;
        }
    }
    if (!anchor && rank < STYLE_LAYER_BASE.liquid && typeof head.querySelector === 'function') {
        const liq = head.querySelector('[data-wbo-liquid-sheet]');
        if (liq && liq !== link) anchor = liq;
    }
    if (anchor && typeof head.insertBefore === 'function') head.insertBefore(link, anchor);
    else if (typeof head.appendChild === 'function') head.appendChild(link);
    else if (typeof head.append === 'function') head.append(link);
    return link;
}


// Keep the original global ranks even though style.css no longer imports them.
export const NATIVE_DROPDOWN_STYLES = Object.freeze([
    'styles/30-dropdown-select2.css', 'styles/31-editor-dropdown.css',
]);

export function unmountNativeDropdownStyles(doc = globalThis.document) {
    if (!doc) return;
    doc.documentElement?.removeAttribute('data-wbo-native-enhance');
    for (const link of doc.querySelectorAll('link[data-wbo-native-dropdown-style]')) link.remove();
}

export function mountNativeDropdownStyles({ doc = globalThis.document, version, baseUrl, signal } = {}) {
    if (signal?.aborted || !doc) return Promise.resolve(false);
    // Nonvisual adapters have no stylesheet host; real browsers require a head.
    if (!doc.head) return Promise.resolve(!doc.defaultView);
    const load = NATIVE_DROPDOWN_STYLES.map((rel, i) => new Promise(resolve => {
        const href = new URL(rel + '?v=' + version, baseUrl).href;
        const previous = [...doc.querySelectorAll('link[data-wbo-native-dropdown-style]')].find(link => link.href === href);
        if (previous?.sheet) { resolve(true); return; }
        const link = previous || doc.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.setAttribute('data-wbo-native-dropdown-style', '1');
        const finish = ok => {
            link.removeEventListener('load', loaded);
            link.removeEventListener('error', failed);
            signal?.removeEventListener('abort', aborted);
            resolve(ok);
        };
        const loaded = () => finish(true);
        const failed = () => finish(false);
        const aborted = () => { link.remove(); finish(false); };
        link.addEventListener('load', loaded, { once: true });
        link.addEventListener('error', failed, { once: true });
        signal?.addEventListener('abort', aborted, { once: true });
        if (!previous) insertWboStylesheet(doc.head, link, 'module', i + 2);
    }));
    return Promise.all(load).then(results => {
        if (signal?.aborted || results.some(ok => !ok)) return false;
        doc.documentElement?.setAttribute('data-wbo-native-enhance', '1');
        return true;
    });
}
