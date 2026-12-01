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

function readGeometry({ trigger, icon, search, dropdownSearch, replaceRow }) {
    const rect = trigger?.getBoundingClientRect();
    const page = trigger?.ownerDocument?.documentElement;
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

/** Mount only in this dropdown's results and roll back any change to the trigger's geometry. */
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
    const shifted = ['top', 'width', 'iconTop', 'searchWidth', 'dropdownSearchWidth', 'replaceTop'].some((key) => Math.abs(after[key] - before[key]) > 1)
        || after.scrollWidth - after.clientWidth > Math.max(0, before.scrollWidth - before.clientWidth);
    if (shifted || barEl.parentElement !== host) {
        barEl.remove();
        if (optionsHost) host.remove();
        return { ...failed, barAttachReverted: Number(shifted), hostGeometry };
    }
    return { ok: true, impossible: false, placement: 'results-first', barAttachReverted: 0, hostGeometry };
}

export function dropdownGeometryAnchors(dropdown, trigger, icon = null) {
    return {
        trigger, icon,
        search: document.getElementById('world_info_search'),
        dropdownSearch: dropdown.querySelector('input[type="search"], .select2-search__field'),
        replaceRow: document.querySelector('[class$="-wi-search-replace-panel"], [class*="-wi-search-replace-panel "]'),
    };
}
