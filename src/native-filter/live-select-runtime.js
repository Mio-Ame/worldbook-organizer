import { NATIVE_ACTION_HINT, NATIVE_ACTION_TEXT } from './runtime-state.js';

/**
 * The LIVE element for the `<select>` our enhanced control wraps. A host dialog can be re-created
 * while our control still points at the previous element; resolving by id guarantees the change
 * event is dispatched on the element the host actually listens to.
 * @param {HTMLSelectElement | null} selectEl
 * @returns {HTMLSelectElement | null}
 */

export function liveDialogSelectFor(selectEl) {
    try {
        if (!(selectEl instanceof HTMLSelectElement) || !selectEl.id) return null;
        const byId = document.getElementById(selectEl.id);
        return byId instanceof HTMLSelectElement && byId !== selectEl ? byId : null;
    } catch { return null; }
}

/**
 * Everything the plugin itself renders. An "obstruction" that belongs to this list is *our own*
 * panel, not a host bug — the report must not confuse the two.
 */

const OWN_UI_SELECTOR = '.wbo-modal, .wbo-btn, .wbo-diag-menu, [data-wbo-ui], [data-wbo-popover-role],'
    + ' .gr-container-enhanced, .wbo-enhanced-search-panel, .wbo-pop-filter-bar, .wbo-mp-backdrop,'
    + ' .wbo-mp-popover, .wbo-mp-row, .wbo-s2-item, #wbo-mobile-editor-trigger,'
    + ' .wbo-popup-select-trigger, #wbo-mobile-picker-overlay, .wbo-pin-box';

/**
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */

export function isOwnUiElement(el) {
    try {
        return el instanceof Element && Boolean(el.closest?.(OWN_UI_SELECTOR));
    } catch { return false; }
}

/**
 * Does this element look like one of the native row actions? Text is capped so a whole row can
 * never match through its title/body text.
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */

export function nativeActionLike(el) {
    if (!(el instanceof Element)) return false;
    try {
        const cls = String(el.getAttribute?.('class') ?? el.className ?? '');
        if (NATIVE_ACTION_HINT.test(cls)) return true;
        const text = String(el.textContent || '').trim();
        const label = `${text.length > 24 ? '' : text} ${el.getAttribute?.('title') || ''} ${el.getAttribute?.('aria-label') || ''}`;
        return label.trim().length > 0 && NATIVE_ACTION_TEXT.test(label);
    } catch { return false; }
}

/**
 * Resolve the element that carries the action. SillyTavern builds without a `button`/`[title]`
 * wrapper put the handler on a plain span or svg, so the raw target is checked too — but only
 * inside a `.world_entry` row, which keeps ordinary row clicks out of the instrumentation.
 * @param {Element | null} target
 * @returns {Element | null}
 */

export function resolveNativeActionTarget(target) {
    if (!(target instanceof Element)) return null;
    try {
        const direct = target.closest('button, .menu_button, [data-action], .fa-copy, .world_entry_action, i, [title]');
        if (direct && nativeActionLike(direct)) return direct;
        const row = target.closest('.world_entry');
        if (!row) return direct || null;
        let node = target;
        for (let depth = 0; depth < 3 && node instanceof Element && node !== row; depth += 1) {
            if (nativeActionLike(node)) return node;
            node = node.parentElement;
        }
        return direct || null;
    } catch { return null; }
}
