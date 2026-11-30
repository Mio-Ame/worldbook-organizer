/**
 * 243-nodedrop: the host may put the real dropdown inside `.select2-container` and expose the
 * container as `select2.$dropdown[0]`. Always resolve to the element that owns `.select2-results`.
 */
export function resolveDropdownNode(el) {
    if (!el) return null;
    if (el.classList?.contains('select2-dropdown')) return el;
    return el.querySelector?.('.select2-dropdown') || el;
}

/**
 * 239-barhome: the only place allowed to attach a group bar to a Select2 dropdown.
 * Never append to body / .select2-container / another dropdown.
 */
export function mountBarIntoDropdown(dropdownEl, barEl) {
    if (!dropdownEl || !barEl) return { ok: false, impossible: true };
    const dropdownNode = resolveDropdownNode(dropdownEl);
    if (!dropdownNode) return { ok: false, impossible: true };
    const results = dropdownNode.querySelector?.('.select2-results');
    const resultsParent = results?.parentElement || null;
    try {
        if (results && resultsParent === dropdownNode) {
            dropdownNode.insertBefore(barEl, results);
        } else if (resultsParent && resultsParent.parentElement === dropdownNode) {
            // .select2-dropdown > <results wrapper> > .select2-results
            dropdownNode.insertBefore(barEl, resultsParent);
        } else {
            dropdownNode.prepend(barEl);
        }
        if (barEl.parentElement !== dropdownNode) dropdownNode.prepend(barEl);
        if (barEl.parentElement !== dropdownNode) {
            try { barEl.remove?.(); } catch { /* ignore */ }
            return { ok: false, impossible: true };
        }
        return { ok: true, impossible: false, placement: 'dropdown-first' };
    } catch {
        try { dropdownNode.prepend(barEl); } catch { /* ignore */ }
        if (barEl.parentElement === dropdownNode) {
            return { ok: true, impossible: false, placement: 'dropdown-first' };
        }
        try { barEl.remove?.(); } catch { /* ignore */ }
        return { ok: false, impossible: true };
    }
}
