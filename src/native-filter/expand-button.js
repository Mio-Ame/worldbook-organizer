import { createSharedThemeObserver } from '../core/theme-observer.js';
// WHY: Select2 stops bubbling at the toolbar. Arbitrate only its own expand
// button, leaving pill selection, mouse and keyboard activation independent.
export function bindExpandButton(button, toggle, touch) {
    const doc = button.ownerDocument || document;
    let pending, blocked = false;
    const available = () => button.isConnected && !button.hidden && !button.disabled
        && button.getAttribute('aria-disabled') !== 'true' && !button.closest('[hidden], [inert]');
    const reset = () => {
        clearTimeout(pending?.timer);
        pending?.events.abort();
        pending?.watch?.disconnect();
        pending = null;
    };
    const cancel = () => { reset(); blocked = true; };
    const down = e => {
        if (pending && !pending.released && pending.id !== e.pointerId) return cancel();
        reset();
        blocked = false;
        if (e.pointerType !== 'touch') return;
        if (!e.isPrimary || e.button !== 0 || !available()) return cancel();
        const events = new AbortController();
        const opts = { capture: true, passive: true, signal: events.signal };
        const press = pending = { id: e.pointerId, events };
        const invalid = ev => Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 12
            || ev.timeStamp - e.timeStamp >= 450 || !available();
        doc.addEventListener('pointerdown', ev => {
            if (!press.released && ev.pointerId !== press.id) cancel();
            else reset();
        }, opts);
        doc.addEventListener('pointermove', ev => {
            if (!press.released && ev.pointerId === press.id && invalid(ev)) cancel();
        }, opts);
        for (const type of ['pointercancel', 'contextmenu', 'dragstart', 'scroll']) {
            doc.addEventListener(type, cancel, opts);
        }
        if (typeof MutationObserver === 'function') {
            press.watch = createSharedThemeObserver(cancel);
            press.watch.observe(button, { attributes: true, attributeFilter: ['hidden', 'disabled', 'aria-disabled'] });
        }
        doc.addEventListener('pointerup', ev => {
            if (press.released || ev.pointerId !== press.id) return;
            if (invalid(ev) || !button.contains(doc.elementFromPoint(ev.clientX, ev.clientY))) return cancel();
            press.released = true;
            press.timer = setTimeout(() => {
                cancel();
                if (available()) toggle();
            }, 80);
        }, opts);
    };
    function click(ev) {
        ev.preventDefault();
        ev.stopPropagation();
        const keyboard = ev.detail === 0 && !ev.pointerType;
        if (touch && !keyboard && blocked) return;
        reset();
        if (button.hidden || button.disabled || (touch && !available())) return;
        toggle();
    }
    if (touch) button.addEventListener('pointerdown', down);
    button.addEventListener('click', click);
    return () => {
        reset();
        button.removeEventListener('pointerdown', down);
        button.removeEventListener('click', click);
    };
}
