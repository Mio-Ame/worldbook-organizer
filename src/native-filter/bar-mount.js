/**
 * 239-barhome: the only place allowed to attach a group bar to a Select2 dropdown.
 * Never append to body / .select2-container / another dropdown.
 */
export function mountBarIntoDropdown(dropdownEl, barEl) {
    if (!dropdownEl || !barEl) return { ok: false, impossible: true };
    const results = dropdownEl.querySelector?.('.select2-results');
    try {
        if (results && results.parentElement === dropdownEl) {
            dropdownEl.insertBefore(barEl, results);
        } else {
            dropdownEl.prepend(barEl);
        }
        if (barEl.parentElement !== dropdownEl) dropdownEl.prepend(barEl);
        if (barEl.parentElement !== dropdownEl) {
            try { barEl.remove?.(); } catch { /* ignore */ }
            return { ok: false, impossible: true };
        }
        return { ok: true, impossible: false, placement: 'dropdown-first' };
    } catch {
        try { dropdownEl.prepend(barEl); } catch { /* ignore */ }
        if (barEl.parentElement === dropdownEl) {
            return { ok: true, impossible: false, placement: 'dropdown-first' };
        }
        try { barEl.remove?.(); } catch { /* ignore */ }
        return { ok: false, impossible: true };
    }
}
