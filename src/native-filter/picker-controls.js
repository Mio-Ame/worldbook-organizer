export function createPillRenderer(bar, markup) {
    let signature;
    return (items, active) => {
        const next = JSON.stringify(items.map(({ id, label }) => [id, label]));
        const rebuilt = signature !== next;
        if (rebuilt) {
            bar.innerHTML = markup(items);
            signature = next;
        }
        for (const button of bar.querySelectorAll('[data-mp-pill], [data-pop-pill]')) {
            const pillId = button.dataset.mpPill ?? button.dataset.popPill;
            const pressed = pillId === active;
            if (button.getAttribute('aria-pressed') === String(pressed)) continue;
            button.classList.toggle('is-active', pressed);
            button.setAttribute('aria-pressed', String(pressed));
        }
        return rebuilt;
    };
}

export function pillRestoreTask(bar, signal) {
    let cancel;
    const stop = () => { cancel?.(); cancel = null; };
    for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
        bar?.addEventListener(type, stop, { passive: true, capture: true, signal });
    }
    signal.addEventListener('abort', stop);
    return callback => {
        stop();
        if (signal.aborted) return;
        if (globalThis.requestAnimationFrame) {
            let active = true;
            const id = requestAnimationFrame(() => { if (active) callback(); });
            cancel = () => { active = false; globalThis.cancelAnimationFrame?.(id); };
        } else {
            const id = setTimeout(callback, 0);
            cancel = () => clearTimeout(id);
        }
    };
}

const TAP_SLOP = 12;
const moved = (t, e) => Math.hypot(e.clientX - t.x, e.clientY - t.y) > TAP_SLOP
    || e.getCoalescedEvents?.().some(p => Math.hypot(p.clientX - t.x, p.clientY - t.y) > TAP_SLOP);
const scrolled = (box, t) => box.scrollTop !== t.top || box.scrollLeft !== t.left;

// Finish on the document even if a mouse or an uncaptured pointer leaves the list.
// Keep only a short click veto, never a sticky "moved" flag for the next gesture.
export function createListScrollGuard(listEl, signal, restore) {
    const root = listEl.ownerDocument || listEl;
    const options = { passive: true, capture: true, signal };
    let active, recent;
    listEl.addEventListener('pointerdown', e => {
        if (active || e.isPrimary === false) return;
        recent = null;
        active = { target: restore && e.target, id: e.pointerId, x: e.clientX, y: e.clientY,
            top: listEl.scrollTop, left: listEl.scrollLeft, dragged: false };
    }, options);
    const track = e => {
        if (active && e.pointerId === active.id) active.dragged ||= moved(active, e) || scrolled(listEl, active);
    };
    root.addEventListener('pointermove', track, options);
    const finish = e => {
        if (!active || e.pointerId !== active.id) return;
        track(e);
        recent = { ...active, dragged: active.dragged || e.type !== 'pointerup', until: Date.now() + 300 };
        active = null;
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) root.addEventListener(type, finish, options);
    listEl.addEventListener('scroll', e => {
        const gesture = active || recent;
        if (restore?.restored(e)) return;
        if (e.target !== listEl && (!restore || !gesture || !e.target.contains?.(gesture.target))) return;
        if (gesture) gesture.dragged = true;
    }, options);
    return id => {
        const t = active || recent;
        if (signal.aborted || !t || (id > 0 && id !== t.id) || (!active && Date.now() >= t.until)) return false;
        return t.dragged || scrolled(listEl, t);
    };
}

const ghostGuards = new Set();
let teardownGeneration = 0;

export function clearPickerGhostClickGuards() {
    teardownGeneration++;
    for (const dispose of ghostGuards) dispose();
}

// Only retain coordinates and pointer identity across dismissal, never picker DOM.
function guardDismissedTap(doc, { id, x, y }) {
    const dispose = () => {
        doc.removeEventListener('pointerdown', dispose, { capture: true });
        doc.removeEventListener('click', capture, { capture: true });
        clearTimeout(timer);
        ghostGuards.delete(dispose);
    };
    const capture = e => {
        if (!e.isTrusted || e.detail === 0) return;
        const nearby = Math.hypot(e.clientX - x, e.clientY - y) <= 24;
        if (e.pointerId !== id && !nearby) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        dispose();
    };
    const timer = setTimeout(dispose, 350);
    ghostGuards.add(dispose);
    doc.addEventListener('pointerdown', dispose, { capture: true, passive: true });
    doc.addEventListener('click', capture, { capture: true });
}

// Ordered by action priority, including when the touched node is an SVG child.
const editorTargets = [
    ['pin', '[data-mp-pin]', 'mpPin'],
    ['val', '[data-mp-val]', 'mpVal'],
    ['toggle', '[data-mp-toggle]', 'mpToggle'],
    ['pill', '[data-mp-pill]', 'mpPill'],
];
export const groupedPickerTargets = [
    ['pin', '[data-pop-pin]', 'popPin'],
    ['toggle-val', '[data-pop-toggle-val]', 'popToggleVal'],
    ['val', '[data-pop-val]', 'popVal'],
    ['toggle', '[data-pop-toggle]', 'popToggle'],
    ['pill', '[data-pop-pill]', 'popPill'],
];
const controlKey = (button, field) => JSON.stringify([field, button.dataset[field], button.dataset.mpWorld]);

// Native clicks and the WKWebView fallback share one action, never a synthetic click.
export function bindControlTaps(doc, pills, list, activate, signal, {
    targets = editorTargets, key = controlKey, dragged = () => false, scrollBox = pills, restore,
} = {}) {
    const control = el => {
        for (const [action, selector, field] of targets) {
            const button = el?.closest?.(selector);
            if (button?.dataset[field] == null) continue;
            const box = action === 'pill' ? pills : list;
            if (box?.contains(button)) return { button, box, action, field };
        }
    };
    let tap, timer, completed;
    const cancel = () => { clearTimeout(timer); if (tap) restore?.clear(); tap = null; };
    const pointers = new Set();
    const listen = (el, type, fn) => el?.addEventListener(type, fn, { signal, capture: true, passive: true });
    signal.addEventListener('abort', cancel, { once: true });
    listen(doc, 'pointerdown', e => {
        cancel();
        if (e.pointerType !== 'touch') { restore?.clear(); completed = null; return; }
        if (completed?.id === e.pointerId) completed = null;
        pointers.add(e.pointerId);
        if (pointers.size !== 1 || e.isPrimary === false) return restore?.clear();
        const hit = control(e.target);
        if (!hit) return restore?.clear();
        const { button, box, field, action } = hit;
        const scroller = action === 'pill' ? (scrollBox || box) : box;
        tap = { ...hit, scrollBox: scroller, key: key(button, field), id: e.pointerId, x: e.clientX, y: e.clientY,
            left: scroller.scrollLeft, top: scroller.scrollTop, start: Date.now() };
        restore?.start(tap);
    });
    const valid = t => !signal.aborted && t.button.isConnected && !t.button.disabled && t.box.contains(t.button)
        && key(t.button, t.field) === t.key && !scrolled(t.scrollBox, t) && (t.box !== list || !dragged(t.id));
    listen(doc, 'pointermove', e => {
        if (tap && tap.id === e.pointerId && (moved(tap, e) || !valid(tap))) cancel();
    });
    listen(doc, 'pointercancel', e => { pointers.delete(e.pointerId); cancel(); });
    listen(doc, 'lostpointercapture', e => {
        // Implicit capture is normally released just AFTER pointerup.
        if (pointers.delete(e.pointerId) && tap?.id === e.pointerId) cancel();
    });
    listen(doc, 'contextmenu', cancel);
    listen(doc, 'pointerup', e => {
        const t = tap;
        if (!pointers.delete(e.pointerId) || !t || t.id !== e.pointerId) return;
        if (e.pointerType !== 'touch' || e.isPrimary === false || moved(t, e) || Date.now() - t.start >= 450 || !valid(t)
            || control(doc.elementFromPoint?.(e.clientX, e.clientY))?.button !== t.button) return cancel();
        timer = setTimeout(() => {
            cancel();
            if (!valid(t)) return;
            completed = { key: t.key, id: t.id, until: Date.now() + 700 };
            const generation = teardownGeneration;
            activate(t.button, t.action);
            if (generation === teardownGeneration && (signal.aborted || !t.button.isConnected)) guardDismissedTap(doc, t);
        }, 80);
    });
    const click = (e, target = e.target) => {
        const hit = control(target);
        if (!hit || signal.aborted) return;
        const { button, field, action, box } = hit;
        if (action === 'pin') {
            e.preventDefault();
            e.stopPropagation();
        }
        const id = e.pointerId > 0 ? e.pointerId : null;
        if (completed && Date.now() < completed.until && completed.key === key(button, field)
            && (id ? id === completed.id : e.detail !== 0 && !tap)) {
            completed = null;
            return;
        }
        cancel();
        completed = null;
        if (box === list && (id || e.detail !== 0) && dragged(id)) return;
        activate(button, action);
    };
    for (const box of new Set([scrollBox || pills, list])) {
        listen(box, 'scroll', e => { if (tap?.scrollBox === e.target && !restore?.restored(e)) cancel(); });
    }
    for (const box of new Set([pills, list])) {
        box?.addEventListener('click', click, { signal });
    }
    return click;
}
