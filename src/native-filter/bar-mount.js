/**
 * 243-nodedrop: the host may put the real dropdown inside `.select2-container` and expose the
 * container as `select2.$dropdown[0]`. Always resolve to the element that owns `.select2-results`.
 */
export function resolveDropdownNode(el) {
    if (!el) return null;
    if (el.classList?.contains('select2-dropdown')) return el;
    return el.querySelector?.('.select2-dropdown') || el;
}

export const BAR_HOST_SELECTOR = '.select2-results, .select2-results__options, #wbo-mp-list';

function readGeometry({ trigger, icon, search, dropdownSearch, replaceRow, page }) {
    const rect = trigger?.getBoundingClientRect();
    return {
        top: rect?.top ?? null,
        width: rect?.width ?? null,
        iconTop: icon?.getBoundingClientRect().top ?? null,
        searchWidth: search?.getBoundingClientRect().width ?? null,
        dropdownSearchWidth: dropdownSearch?.getBoundingClientRect().width ?? null,
        replaceTop: replaceRow?.getBoundingClientRect().top ?? null,
        scrollWidth: page?.scrollWidth ?? null,
        clientWidth: page?.clientWidth ?? null,
    };
}

/** Mount inside this dropdown's results. Compare with the host's current layout for diagnostics. */
export function mountBarIntoDropdown(dropdownEl, barEl, { results, optionsHost, ...anchors } = {}) {
    const dropdown = resolveDropdownNode(dropdownEl);
    const host = results || dropdown?.querySelector('.select2-results') || dropdown?.querySelector('.select2-results__options');
    const valid = dropdown && host && host !== dropdown && (!dropdown.contains || dropdown.contains(optionsHost || host))
        && (!host.matches || host.matches(BAR_HOST_SELECTOR));
    const failed = { ok: false, impossible: true, barAttachReverted: 0 };
    if (!valid || !barEl) {
        barEl?.remove();
        return failed;
    }
    anchors.page = dropdown.ownerDocument?.documentElement || anchors.trigger?.ownerDocument?.documentElement;
    const before = readGeometry(anchors);
    try {
        if (optionsHost) optionsHost.prepend(host);
        host.prepend(barEl);
    } catch {
        barEl.remove();
        if (optionsHost) host.remove();
        return failed;
    }
    const after = readGeometry(anchors);
    const hostGeometry = { before, after };
    const shifted = after.scrollWidth - after.clientWidth > Math.max(0, before.scrollWidth - before.clientWidth);
    if (shifted || barEl.parentElement !== host) {
        barEl.remove();
        if (optionsHost) host.remove();
        return { ...failed, barAttachReverted: Number(shifted), hostGeometry };
    }
    return { ok: true, impossible: false, placement: 'results-first', barAttachReverted: 0, hostGeometry };
}

function colorChannels(value) {
    const rgb = value.match(/^rgba?\(([^)]+)\)$/);
    if (rgb) {
        const values = rgb[1].match(/[\d.]+/g)?.map(Number) || [];
        if (values.length >= 3) return [...values.slice(0, 3), values[3] ?? 1];
    }
    const srgb = value.match(/^color\(srgb ([^)]+)\)$/);
    if (srgb) {
        const values = srgb[1].match(/[\d.]+/g)?.map(Number) || [];
        if (values.length >= 3) return [...values.slice(0, 3).map((value) => value * 255), values[3] ?? 1];
    }
    return [0, 0, 0, 0];
}

function luminance(channels) {
    const weights = [0.2126, 0.7152, 0.0722];
    return weights.reduce((sum, weight, index) => {
        const value = channels[index] / 255;
        return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    }, 0);
}

/** Give a transparent dropdown an opaque surface compatible with its existing text. */
export function ensureDropdownSurface(root, list) {
    const rootStyle = getComputedStyle(root);
    const text = getComputedStyle(list).color;
    const own = rootStyle.backgroundColor;
    const background = colorChannels(own)[3] === 1 ? own
        : (luminance(colorChannels(text)) > 0.179 ? 'rgb(25, 28, 34)' : 'rgb(255, 255, 255)');
    const original = root.style.getPropertyValue('background-color');
    const priority = root.style.getPropertyPriority('background-color');
    const overridden = background !== own;
    if (overridden) root.style.setProperty('background-color', background, 'important');
    root.style.setProperty('--wbo-dropdown-base', background);
    return () => {
        root.style.removeProperty('--wbo-dropdown-base');
        if (!overridden || root.style.getPropertyValue('background-color') !== background) return;
        if (original) root.style.setProperty('background-color', original, priority);
        else root.style.removeProperty('background-color');
    };
}

export function readDropdownBackground(root, list, theme) {
    const listStyle = getComputedStyle(list);
    const background = listStyle.backgroundColor;
    const base = getComputedStyle(root).backgroundColor;
    const foreground = listStyle.color;
    const row = colorChannels(background);
    const rootColor = colorChannels(base);
    const opaque = row[3] === 1 || rootColor[3] === 1;
    const rendered = row.slice(0, 3).map((value, index) => value * row[3] + rootColor[index] * (1 - row[3]));
    const levels = [luminance(rendered), luminance(colorChannels(foreground))];
    const contrast = opaque ? Number(((Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05)).toFixed(2)) : null;
    return { theme: theme || null, list: background, root: base, foreground, opaque, contrast };
}

export function dropdownGeometryAnchors(dropdown, trigger, icon = null) {
    return {
        trigger, icon,
        search: document.getElementById('world_info_search'),
        dropdownSearch: dropdown.querySelector('input[type="search"], .select2-search__field'),
        replaceRow: document.querySelector('[class$="-wi-search-replace-panel"], [class*="-wi-search-replace-panel "]'),
    };
}
