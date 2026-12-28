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

// Touch implicitly captures the pointer. Hit-test again on release even if event.target
// still points to the original child icon. Never synthesize clicks on book actions.
export function bindControlTaps(doc, pills, list, activate, signal, root = doc) {
    const control = el => el?.closest?.('[data-mp-pill], [data-mp-toggle], [data-pop-pill], [data-pop-toggle]');
    const key = el => {
        const pillId = el?.dataset.mpPill ?? el?.dataset.popPill;
        if (pillId != null) return 'pill:' + pillId;
        const toggleId = el?.dataset.mpToggle ?? el?.dataset.popToggle;
        if (toggleId != null) return 'fold:' + toggleId;
        return null;
    };
    let tap, timer, completed;
    const cancel = () => { clearTimeout(timer); tap = null; };
    const pointers = new Set();
    const listen = (el, type, fn) => el?.addEventListener(type, fn, { signal, capture: true, passive: true });
    signal.addEventListener('abort', cancel);
    listen(root, 'pointerdown', e => {
        cancel();
        if (e.pointerType !== 'touch') { completed = null; return; }
        pointers.add(e.pointerId);
        if (pointers.size !== 1 || e.isPrimary === false) return;
        const button = control(e.target);
        const isPill = button && (button.dataset.mpPill != null || button.dataset.popPill != null);
        const box = button && (isPill ? pills : list);
        if (!box?.contains(button)) return;
        tap = { button, box, key: key(button), id: e.pointerId, x: e.clientX, y: e.clientY,
            left: box.scrollLeft, top: box.scrollTop, start: Date.now() };
    });
    const valid = t => t.button.isConnected && !t.button.disabled && t.box.contains(t.button)
        && key(t.button) === t.key && t.left === t.box.scrollLeft && t.top === t.box.scrollTop;
    const moved = e => Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8;
    listen(doc, 'pointermove', e => {
        if (tap && tap.id === e.pointerId && (moved(e) || e.getCoalescedEvents?.().some(moved) || !valid(tap))) cancel();
    });
    listen(doc, 'pointercancel', e => { pointers.delete(e.pointerId); cancel(); });
    listen(doc, 'contextmenu', cancel);
    for (const box of [pills, list]) listen(box, 'scroll', e => {
        if (tap?.box === e.target) cancel();
    });
    listen(doc, 'pointerup', e => {
        pointers.delete(e.pointerId);
        const t = tap;
        if (!t || t.id !== e.pointerId) return;
        if (moved(e) || Date.now() - t.start >= 450 || !valid(t)
            || control(doc.elementFromPoint(e.clientX, e.clientY)) !== t.button) return cancel();
        timer = setTimeout(() => {
            cancel();
            if (!valid(t) || signal.aborted) return;
            completed = { ...t, until: Date.now() + 700 };
            activate(t.button);
        }, 80);
    });
    return (e, button) => {
        const id = e.pointerId > 0 ? e.pointerId : null;
        if (completed && Date.now() < completed.until && completed.key === key(button)
            && (id ? id === completed.id : e.detail !== 0 && !tap)) {
            completed = null;
            return;
        }
        cancel();
        completed = null;
        activate(button);
    };
}
