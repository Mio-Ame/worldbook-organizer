/**
 * Shared anchored popover primitive for WBO (R21-21).
 *
 * Consolidates the 4 mobile/touch hardening guarantees originally proven in
 * `openBookMorePopover`:
 * 1. Anti-Android-squeeze: dynamic `visualViewport` + `resize` + `scroll` positioning
 *    and `max-height` clamping inside a transparent backdrop.
 * 2. Anti-sticky-open & anti-touch-click-through: strict `aria-expanded` toggle on anchor,
 *    outside dismiss via `pointerdown -> pointerup (<= 10px) -> setTimeout(0)` + backdrop click.
 * 3. Anti-dead-click: container-level delegated `click` / `change` listeners so host/icon
 *    libraries replacing `<i>` with `<svg>` never drop click handlers.
 * 4. Anti-screen-residue: unified `registerOpenPopover` + `wbo:popover-close` lifecycle so
 *    Escape, window switch, modal close, or opening another popover tears down cleanly.
 */

import {
    applyPanelFontToElement,
    applyThemeClass,
    bindDrawerSafeBubbleGuard,
    closeGroupVisibilityPopover,
    isDesktopAutoFocusAllowed,
    registerOpenPopover,
} from './panel-window.js';

const INTERACTIVE_FOCUS_SELECTOR = 'button, input, select, textarea, a[href], summary, [contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex="-1"]), [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="menuitem"]';

/**
 * Dynamically position an anchored popover within `visualViewport` bounds and
 * clamp `max-height` to prevent Android / mobile soft-keyboard squeeze.
 *
 * @param {HTMLElement} anchor
 * @param {HTMLElement} pop
 * @param {HTMLElement} backdrop
 * @param {{ width?: number, margin?: number, gap?: number }} [opts]
 * @returns {{ reposition: () => void, stop: () => void }}
 */
export function positionAnchoredPopover(anchor, pop, backdrop, {
    width: preferredWidth = 164,
    margin = 10,
    gap = 4,
} = {}) {
    const viewport = globalThis.visualViewport;
    const position = () => {
        if (!anchor.isConnected || !pop.isConnected || !backdrop.isConnected) return;
        const anchorRect = anchor.getBoundingClientRect();
        const origin = backdrop.getBoundingClientRect();
        const offsetLeft = viewport?.offsetLeft ?? 0;
        const offsetTop = viewport?.offsetTop ?? 0;
        const vw = viewport?.width || globalThis.innerWidth || document.documentElement?.clientWidth || 390;
        const vh = viewport?.height || globalThis.innerHeight || document.documentElement?.clientHeight || 800;
        const left = offsetLeft + margin;
        const right = offsetLeft + vw - margin;
        const top = offsetTop + margin;
        const bottom = offsetTop + vh - margin;

        const width = Math.max(0, Math.min(preferredWidth, right - left));
        const x = Math.max(left, Math.min(anchorRect.right - width, right - width));
        pop.style.width = `${Math.round(width)}px`;
        pop.style.left = `${Math.round(x - origin.left - (backdrop.clientLeft || 0))}px`;

        const aboveEdge = Math.min(anchorRect.top - gap, bottom);
        const belowEdge = Math.max(anchorRect.bottom + gap, top);
        const above = Math.max(0, aboveEdge - top);
        const below = Math.max(0, bottom - belowEdge);
        const menuHeight = pop.getBoundingClientRect().height;
        const contentHeight = pop.scrollHeight + Math.max(0, menuHeight - pop.clientHeight);
        const openAbove = contentHeight > below && above > below;
        pop.style.setProperty('max-height', `${Math.max(48, Math.floor(openAbove ? above : below))}px`, 'important');
        const height = pop.getBoundingClientRect().height;
        const y = openAbove ? aboveEdge - height : belowEdge;
        const clampedY = Math.max(top, Math.min(y, bottom - height));
        pop.style.top = `${Math.round(clampedY - origin.top - (backdrop.clientTop || 0))}px`;
        pop.style.bottom = 'auto';
    };

    position();
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position, { passive: true });
    globalThis.addEventListener('resize', position);
    return {
        reposition: position,
        stop() {
            viewport?.removeEventListener('resize', position);
            viewport?.removeEventListener('scroll', position);
            globalThis.removeEventListener('resize', position);
        },
    };
}

/**
 * Open a hardened anchored popover with toggle semantics, delegated events, and
 * full lifecycle registration.
 *
 * @param {{
 *   anchor: HTMLElement,
 *   id?: string,
 *   popoverKey?: string,
 *   toggleKey?: string,
 *   className?: string,
 *   backdropClassName?: string,
 *   html?: string,
 *   render?: (pop: HTMLElement) => void,
 *   width?: number,
 *   margin?: number,
 *   gap?: number,
 *   dataset?: Record<string, string>,
 *   applyTheme?: boolean,
 *   applyFont?: boolean,
 *   itemSelector?: string,
 *   onItemClick?: (item: Element, ev: MouseEvent, handle: { close: (restoreFocus?: boolean) => void, pop: HTMLElement, backdrop: HTMLElement }) => void | Promise<void>,
 *   onChange?: (target: Element, ev: Event, handle: { close: (restoreFocus?: boolean) => void, pop: HTMLElement, backdrop: HTMLElement }) => void | Promise<void>,
 *   autoFocusSelector?: string,
 *   onClose?: () => void,
 * }} options
 * @returns {{ backdrop: HTMLElement, pop: HTMLElement, close: (restoreFocus?: boolean) => void, reposition: () => void } | null}
 */
export function openAnchoredPopover(options) {
    const {
        anchor,
        id = 'wbo-vis-popover-backdrop',
        popoverKey = id,
        toggleKey = '',
        className = 'wbo-modal wbo-vis-popover',
        backdropClassName = 'wbo-vis-backdrop',
        html = '',
        render = null,
        width = 164,
        margin = 10,
        gap = 4,
        dataset = null,
        applyTheme = true,
        applyFont = false,
        itemSelector = '',
        onItemClick = null,
        onChange = null,
        autoFocusSelector = '',
        onClose = null,
    } = options || {};

    if (!(anchor instanceof Element)) return null;

    const existingById = document.getElementById(id);
    const sameAnchorOpen = anchor.getAttribute('aria-expanded') === 'true'
        || Boolean(existingById && toggleKey && existingById.dataset.wboToggleKey === toggleKey);

    closeGroupVisibilityPopover();
    if (sameAnchorOpen) return null;

    const backdrop = document.createElement('div');
    backdrop.id = id;
    backdrop.className = backdropClassName;
    if (toggleKey) backdrop.dataset.wboToggleKey = toggleKey;
    if (dataset && typeof dataset === 'object') {
        for (const [k, v] of Object.entries(dataset)) {
            if (v !== undefined && v !== null) backdrop.dataset[k] = String(v);
        }
    }

    const pop = document.createElement('div');
    pop.className = className;
    if (applyTheme) applyThemeClass(pop);
    if (applyFont) applyPanelFontToElement(pop);
    if (html) pop.innerHTML = html;
    if (typeof render === 'function') render(pop);

    backdrop.appendChild(pop);
    document.body.appendChild(backdrop);
    anchor.setAttribute('aria-expanded', 'true');
    bindDrawerSafeBubbleGuard(backdrop);
    bindDrawerSafeBubbleGuard(pop);

    const { reposition, stop: stopPositioning } = positionAnchoredPopover(anchor, pop, backdrop, {
        width,
        margin,
        gap,
    });

    let closed = false;
    let outsidePointer = null;
    let unregisterPopover = () => {};

    const isOutsideTarget = (target) => {
        if (!(target instanceof Node)) return false;
        return !pop.contains(target) && !anchor.contains(target);
    };

    const shouldPreserveOutsideFocus = (target) => {
        const element = target instanceof Element ? target : target?.parentElement;
        return Boolean(element?.closest(INTERACTIVE_FOCUS_SELECTOR));
    };

    const outsideHost = document.documentElement || document;

    const teardown = () => {
        if (closed) return;
        closed = true;
        anchor.setAttribute('aria-expanded', 'false');
        stopPositioning();
        document.removeEventListener('keydown', onKeyDown, true);
        outsideHost.removeEventListener('pointerdown', onOutsidePress, true);
        document.removeEventListener('pointerup', onOutsidePointerUp, true);
        document.removeEventListener('pointercancel', onOutsidePointerCancel, true);
        outsidePointer = null;
        unregisterPopover();
        if (backdrop.isConnected) backdrop.remove();
        if (typeof onClose === 'function') {
            try { onClose(); } catch { /* ignore */ }
        }
    };

    const close = (restoreFocus = false) => {
        if (closed) return;
        teardown();
        if (restoreFocus && anchor.isConnected && isDesktopAutoFocusAllowed()) {
            anchor.focus?.({ preventScroll: true });
        }
    };

    const onKeyDown = (ev) => {
        if (!backdrop.isConnected) {
            teardown();
            return;
        }
        if (ev.key === 'Escape') {
            ev.stopPropagation();
            close(true);
        }
    };

    function onOutsidePress(ev) {
        if (ev.isPrimary === false || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
        outsidePointer = isOutsideTarget(ev.target)
            ? { pointerId: ev.pointerId, x: ev.clientX, y: ev.clientY }
            : null;
    }

    const onOutsidePointerUp = (ev) => {
        if (ev.isPrimary === false || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
        const start = outsidePointer;
        if (!start || start.pointerId !== ev.pointerId) return;
        outsidePointer = null;
        if (!isOutsideTarget(ev.target)) return;
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 10) return;
        const restoreFocus = !shouldPreserveOutsideFocus(ev.target);
        globalThis.setTimeout(() => {
            if (backdrop.isConnected) close(restoreFocus);
        }, 0);
    };

    const onOutsidePointerCancel = (ev) => {
        if (outsidePointer && outsidePointer.pointerId === ev.pointerId) outsidePointer = null;
    };

    backdrop.addEventListener('wbo:popover-close', teardown, { once: true });
    document.addEventListener('keydown', onKeyDown, true);
    outsideHost.addEventListener('pointerdown', onOutsidePress, true);
    document.addEventListener('pointerup', onOutsidePointerUp, true);
    document.addEventListener('pointercancel', onOutsidePointerCancel, true);

    unregisterPopover = registerOpenPopover({
        id: popoverKey,
        managedOutsideClose: true,
        contains: (target) => backdrop.contains(target) || anchor.contains(target),
        close: () => close(false),
    });

    backdrop.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (ev.target === backdrop) close(true);
    });

    const handle = { backdrop, pop, close, reposition };

    if (itemSelector && typeof onItemClick === 'function') {
        pop.addEventListener('click', (ev) => {
            const item = ev.target instanceof Element ? ev.target.closest(itemSelector) : null;
            if (!item || !pop.contains(item)) return;
            ev.stopPropagation();
            void onItemClick(item, ev, handle);
        });
    }

    if (typeof onChange === 'function') {
        pop.addEventListener('change', (ev) => {
            const target = ev.target instanceof Element ? ev.target : null;
            if (!target || !pop.contains(target)) return;
            void onChange(target, ev, handle);
        });
    }

    if (autoFocusSelector && isDesktopAutoFocusAllowed()) {
        pop.querySelector(autoFocusSelector)?.focus?.({ preventScroll: true });
    }

    return handle;
}
