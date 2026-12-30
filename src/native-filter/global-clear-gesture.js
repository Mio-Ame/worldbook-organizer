// Native Select2 clear is independent of picker rows, pill gaps and single-chip removal.
export function createGlobalClearGesture({ primary, selects, visible, trace, execute, signal }) {
    const ids = new WeakMap();
    let nextId = 0;
    let press, guard, merged, timer, observed;
    function token(object) {
        if (!ids.has(object)) ids.set(object, ++nextId);
        return ids.get(object);
    }
    const selected = select => Array.from(select.selectedOptions).filter(o => o.value !== '');
    function resolve(event, record) {
        const button = event.target instanceof Element ? event.target.closest('.select2-selection__clear') : null;
        if (!button) return;
        const reject = reason => { if (record) record.reason = reason; };
        if (!button.closest('#WIMultiSelector')) return reject('outside');
        const selection = button.closest('.select2-selection');
        if (!selection) return reject('missing-selection');
        const instance = el => globalThis.jQuery?.(el).data('select2');
        const select = selects().find(el => instance(el)?.$container?.[0]?.contains(selection));
        if (!select) return reject('unbound');
        const inst = instance(select);
        if (record) Object.assign(record, {
            instance: token(inst), primary: select === primary(), open: !!inst.isOpen?.(),
            signature: selected(select).map(token).join('.'),
        });
        if (select.disabled || button.disabled) return reject('disabled');
        if (typeof inst.trigger !== 'function' || typeof inst.selection?._handleClear !== 'function') return reject('unsupported');
        return { select, inst, button };
    }
    function finish(reason) {
        if (!press) return;
        document.removeEventListener('scroll', scroll, true);
        clearTimeout(timer);
        if (press?.record) press.record.reason = reason;
        press = null;
    }
    function arm(select, record) {
        guard = { select, record, until: Date.now() + 350 };
    }
    function down(event) {
        finish('superseded');
        guard = merged = observed = null;
        if (!(event.target instanceof Element) || !event.target.closest('.select2-selection__clear')) return false;
        const record = trace();
        if (record) Object.assign(record, { mouseDown: false, click: false, reason: 'pressed' });
        const hit = resolve(event, record);
        if (!hit) return true;
        const { select, inst } = hit;
        const open = !!(inst.isOpen?.() || visible(select));
        if (!open) arm(select, record);
        if (record) {
            record.open = open;
            observed = { button: hit.button, record, at: Date.now() };
        }
        if (open || select !== primary() || event.pointerType !== 'touch' || !event.isPrimary || event.button !== 0) {
            if (record) record.reason = open ? 'open-at-down' : 'native-only';
            return true;
        }
        const options = selected(select).map(o => [o, o.value, o.textContent]);
        if (!options.length) { if (record) record.reason = 'empty'; return true; }
        document.addEventListener('scroll', scroll, { capture: true, passive: true });
        press = { ...hit, record, options, id: event.pointerId, x: event.clientX, y: event.clientY, at: Date.now() };
        return true;
    }
    function move(event) {
        if (press && press.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 12) finish('drag');
    }
    function up(event) {
        if (!press || press.id !== event.pointerId) return;
        move(event);
        if (!press) return;
        const tap = press;
        if (Date.now() - tap.at >= 450 || !tap.button.contains(event.target)) return finish('invalid-release');
        // WHY: a missing compatibility mouse event must not clear a rebuilt widget or a newer selection.
        timer = setTimeout(() => {
            if (tap !== press || signal.aborted) return;
            const { select, inst, button, options, record } = tap;
            const current = resolve({ target: button });
            if (!button.isConnected || current?.inst !== inst || current.select !== select || primary() !== select)
                return finish('rebuilt');
            if (inst.isOpen?.() || visible(select)) return finish('opened');
            const live = selected(select);
            if (live.length !== options.length || options.some(([o, value, name], i) =>
                live[i] !== o || o.value !== value || o.textContent !== name)) return finish('selection-changed');
            finish('missing-mouse');
            arm(select, record);
            merged = { select, button, record, at: Date.now() };
            if (execute(select) && record) record.changes++;
        }, 80);
    }
    function mouse(event) {
        if (event.button && event.button !== 0) return;
        const button = event.target instanceof Element && event.target.closest('.select2-selection__clear');
        if (!button) return;
        const hit = resolve(event);
        const recent = merged?.button === button && Date.now() - merged.at < 250;
        const samePress = observed?.button === button && Date.now() - observed.at < 700;
        const record = samePress ? observed.record : recent ? merged.record : trace();
        if (record) {
            if (record.instance == null) resolve(event, record);
            record[event.type === 'click' ? 'click' : 'mouseDown'] = true;
        }
        if (!hit) return;
        if (press) finish(press.button === button ? 'native' : 'rebuilt');
        if (!visible(hit.select)) arm(hit.select, record);
        event.preventDefault();
        event.stopImmediatePropagation?.();
        event.stopPropagation();
        if (recent && merged.select === hit.select) return;
        merged = { ...hit, record, at: Date.now() };
        if (execute(hit.select) && record) {
            record.reason = event.type;
            record.changes++;
        }
    }
    function blockOpening(select) {
        const last = guard;
        guard = null;
        if (last?.select !== select || Date.now() > last.until) return false;
        if (last.record) last.record.openPrevented = true;
        return true;
    }
    const cancel = event => { if (press && press.id === event.pointerId) finish('cancel'); };
    const scroll = () => { if (press) finish('scroll'); };
    function dispose() {
        finish('disposed');
        guard = merged = observed = null;
        document.removeEventListener('scroll', scroll, true);
    }
    return { down, move, up, cancel, mouse, blockOpening, dispose };
}
