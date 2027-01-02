import { beginPickerGesture } from '../core/diag-proxy.js';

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

const DISMISS_GUARD_MS = 350;
const ghostGuards = new Set();
let teardownGeneration = 0;

export function clearPickerGhostClickGuards() {
    teardownGeneration++;
    for (const dispose of ghostGuards) dispose();
}

// Only retain coordinates and pointer identity across dismissal, never picker DOM.
function guardDismissedTap(doc, { id, x, y }) {
    const types = ['pointerdown', 'keydown', 'touchstart', 'mousedown', 'focusin', 'click'];
    const dispose = () => {
        for (const type of types) doc.removeEventListener(type, capture, { capture: true });
        clearTimeout(timer);
        ghostGuards.delete(dispose);
    };
    const until = Date.now() + DISMISS_GUARD_MS;
    const capture = e => {
        if (e.type === 'pointerdown' || e.type === 'keydown' || Date.now() >= until) return dispose();
        if (!e.isTrusted) return;
        // WHY: WebKit can focus the exposed editor before click. focusin is not cancelable.
        if (e.type === 'focusin') {
            const field = e.target;
            const input = field.matches?.('input, textarea') && !field.readOnly
                && /^(textarea|text|search|number|email|tel|url|password)$/.test(field.type);
            if (!input && !field.isContentEditable) return;
            if (!field.contains(doc.elementFromPoint(x, y))) return;
            e.stopImmediatePropagation();
            field.blur();
            return;
        }
        if (e.type === 'click' && e.detail === 0) return;
        const touch = e.type === 'touchstart';
        if (touch && (e.touches?.length > 1 || e.changedTouches?.length > 1)) return;
        const point = touch ? e.changedTouches?.[0] || e.touches?.[0] : e;
        const nearby = point && Math.hypot(point.clientX - x, point.clientY - y) <= 24;
        if (!nearby && (id == null || e.pointerId !== id)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        // A delayed press and its click belong to the same gesture.
        if (e.type === 'click') dispose();
    };
    const timer = setTimeout(dispose, DISMISS_GUARD_MS);
    ghostGuards.add(dispose);
    for (const type of types) doc.addEventListener(type, capture, { capture: true, passive: false });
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

const traceSharedPicker = action => beginPickerGesture('shared', action);
const traceMobilePicker = action => beginPickerGesture('mobile', action);

// Native clicks and the WKWebView fallback share one action, never a synthetic click.
export function bindControlTaps(doc, pills, list, activate, signal, {
    targets = editorTargets, key = controlKey, dragged = () => false, scrollBox = pills, restore,
    trace = targets === groupedPickerTargets ? traceSharedPicker : traceMobilePicker,
} = {}) {
    const control = el => {
        for (const [action, selector, field] of targets) {
            const button = el?.closest?.(selector);
            if (button?.dataset[field] == null) continue;
            const box = action === 'pill' ? pills : list;
            if (box?.contains(button)) return { button, box, action, field };
        }
        const row = el?.closest?.('.wbo-mp-row');
        if (row && list?.contains(row) && !el?.closest?.('[data-mp-pin], [data-pop-pin]') && !el?.closest?.('button:not([data-mp-val]):not([data-pop-val]):not([data-pop-toggle-val])')) {
            if (targets === groupedPickerTargets) {
                const toggleBtn = row.querySelector?.('[data-pop-toggle-val]');
                if (toggleBtn?.dataset?.popToggleVal != null) {
                    return { button: toggleBtn, box: list, action: 'toggle-val', field: 'popToggleVal' };
                }
                const valBtn = row.querySelector?.('[data-pop-val]');
                if (valBtn?.dataset?.popVal != null) {
                    return { button: valBtn, box: list, action: 'val', field: 'popVal' };
                }
            } else {
                const valBtn = row.querySelector?.('[data-mp-val]');
                if (valBtn?.dataset?.mpVal != null) {
                    return { button: valBtn, box: list, action: 'val', field: 'mpVal' };
                }
            }
        }
    };
    const runAction = (button, action, record, touch) => {
        const generation = teardownGeneration;
        activate(button, action, record);
        if (touch && generation === teardownGeneration && (signal.aborted || !button.isConnected)) guardDismissedTap(doc, touch);
    };
    let tap, timer, completed, lockedRowTap;
    const cancel = (reason = 'superseded') => {
        clearTimeout(timer);
        if (tap) {
            if (tap.record && reason) tap.record.cancel = typeof reason === 'string' ? reason : reason.type;
            restore?.clear();
        }
        tap = null;
    };
    const pointers = new Set();
    const listen = (el, type, fn) => el?.addEventListener(type, fn, { signal, capture: true, passive: true });
    signal.addEventListener('abort', cancel, { once: true });
    listen(doc, 'pointerdown', e => {
        cancel(pointers.size ? 'multitouch' : 'superseded');
        if (e.pointerType !== 'touch') { restore?.clear(); completed = null; return; }
        pointers.add(e.pointerId);
        if (pointers.size !== 1 || e.isPrimary === false) return restore?.clear();
        // WHY: A new primary gesture owns its click even when WebKit omits the click pointerId.
        completed = null;
        const hit = control(e.target);
        if (!hit) return restore?.clear();
        const { button, box, field, action } = hit;
        const scroller = action === 'pill' || scrollBox?.contains?.(button) ? (scrollBox || box) : box;
        tap = { ...hit, record: trace?.(action), scrollBox: scroller, key: key(button, field), id: e.pointerId, x: e.clientX, y: e.clientY,
            left: scroller.scrollLeft, top: scroller.scrollTop, start: Date.now() };
        lockedRowTap = (action === 'val' || action === 'toggle-val')
            ? { button, action, field, key: tap.key, id: e.pointerId, until: Date.now() + 700 }
            : null;
        restore?.start(tap);
    });
    const invalid = t => signal.aborted ? 'abort' : !t.button.isConnected ? 'detached'
        : t.button.disabled ? 'disabled' : !t.box.contains(t.button) || key(t.button, t.field) !== t.key ? 'replaced'
        : scrolled(t.scrollBox, t) ? 'scroll' : t.box === list && dragged(t.id, t.button) ? 'drag' : '';
    listen(doc, 'pointermove', e => {
        if (tap && tap.id === e.pointerId) {
            const reason = moved(tap, e) ? 'motion' : invalid(tap);
            if (reason) cancel(reason);
        }
    });
    listen(doc, 'pointercancel', e => { pointers.delete(e.pointerId); cancel('pointercancel'); });
    listen(doc, 'lostpointercapture', e => {
        // Implicit capture is normally released just AFTER pointerup.
        if (pointers.delete(e.pointerId) && tap?.id === e.pointerId) cancel('capture');
    });
    listen(doc, 'contextmenu', cancel);
    listen(doc, 'pointerup', e => {
        const t = tap;
        if (!pointers.delete(e.pointerId) || !t || t.id !== e.pointerId) return;
        const reason = e.pointerType !== 'touch' || e.isPrimary === false ? 'pointer'
            : moved(t, e) ? 'motion' : Date.now() - t.start >= 450 ? 'duration' : invalid(t);
        const pointEl = (!reason || t.record) ? doc.elementFromPoint?.(e.clientX, e.clientY) : null;
        const hit = (!reason || t.record) && control(pointEl);
        if (t.record) Object.assign(t.record, { up: hit?.action || 'outside', same: hit?.button === t.button,
            dx: e.clientX - t.x, dy: e.clientY - t.y, top: t.scrollBox.scrollTop - t.top, left: t.scrollBox.scrollLeft - t.left });
        const isRowLock = t.action === 'val' || t.action === 'toggle-val';
        const outerEdgeOk = isRowLock && !reason && Boolean(pointEl && t.box?.contains?.(pointEl)) && hit?.action !== 'pin';
        if (reason || (hit?.button !== t.button && !outerEdgeOk)) return cancel(reason || 'hit');
        if (isRowLock) lockedRowTap = { button: t.button, action: t.action, field: t.field, key: t.key, id: t.id, until: Date.now() + 700 };
        timer = setTimeout(() => {
            cancel(null);
            const why = invalid(t);
            if (why) { if (t.record) t.record.cancel = why; return; }
            if (t.record) t.record.path = '80ms';
            completed = { key: t.key, action: t.action, id: t.id, until: Date.now() + 700 };
            runAction(t.button, t.action, t.record, t);
        }, 80);
    });
    const click = (e, target = e.target) => {
        const hit = control(target);
        if (!hit || signal.aborted) return;
        let { button, field, action, box } = hit;
        if (action === 'pin') {
            e.preventDefault();
            e.stopPropagation();
        }
        const id = e.pointerId > 0 ? e.pointerId : null;
        const now = Date.now();
        if (completed && now < completed.until
            && (completed.key === key(button, field)
                || ((completed.action === 'val' || completed.action === 'toggle-val')
                    && (action === 'val' || action === 'toggle-val')))
            && (id ? id === completed.id : e.detail !== 0 && !tap)) {
            completed = null;
            lockedRowTap = null;
            return;
        }
        if ((action === 'val' || action === 'toggle-val')
            && lockedRowTap && now < lockedRowTap.until
            && (!id || id === lockedRowTap.id)
            && lockedRowTap.button.isConnected
            && key(lockedRowTap.button, lockedRowTap.field) === lockedRowTap.key
            && button !== lockedRowTap.button) {
            button = lockedRowTap.button;
            field = lockedRowTap.field;
            action = lockedRowTap.action;
        }
        lockedRowTap = null;
        const touch = e.isTrusted && e.detail !== 0 && action === 'val' && tap?.button === button ? tap : null;
        const record = tap?.button === button ? tap.record : trace?.(action);
        cancel(tap?.button === button ? null : 'different-click');
        completed = null;
        if (box === list && (id || e.detail !== 0) && dragged(id, button)) {
            if (record) record.cancel = 'drag';
            return;
        }
        if (record) record.path = 'click';
        runAction(button, action, record, touch);
    };
    for (const box of new Set([scrollBox || pills, list])) {
        listen(box, 'scroll', e => { if (tap?.scrollBox === e.target && !restore?.restored(e)) cancel('scroll'); });
    }
    for (const box of new Set([pills, list])) {
        box?.addEventListener('click', click, { signal });
    }
    return click;
}
