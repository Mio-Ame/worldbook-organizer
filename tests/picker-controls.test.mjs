import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { teardownNativeFilters } from '../src/native-filter.js';
import {
    bindControlTaps, clearPickerGhostClickGuards, createListScrollGuard,
    createPillRenderer, groupedPickerTargets, pillRestoreTask,
} from '../src/native-filter/picker-controls.js';

test('pill activation keeps nodes and updates pressed state', () => {
    let writes = 0;
    const bar = {
        set innerHTML(_) {
            writes++;
            this.btn = { dataset: { mpPill: 'a' }, classList: { toggle() {} },
                getAttribute() { return this.value; }, setAttribute(_, v) { this.value = v; } };
        },
        querySelectorAll() { return [this.btn]; },
    };
    const paint = createPillRenderer(bar, () => '');
    const items = [{ id: 'a', label: 'A' }];
    paint(items, 'a');
    const node = bar.btn;
    assert.equal(node.value, 'true');
    paint(items, 'b');
    assert.equal(node.value, 'false');
    assert.equal(writes, 1);
    paint([{ id: 'a', label: 'B' }], 'a');
    assert.equal(writes, 2);
});

test('touch cancels queued horizontal restore', async () => {
    const bar = new EventTarget();
    let writes = 0;
    pillRestoreTask(bar, new AbortController().signal)(() => writes++);
    bar.dispatchEvent(new Event('touchstart'));
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(writes, 0);
});

function pointer(el, type, x = 0, id = 1, props = {}) {
    el.dispatchEvent(Object.assign(new Event(type), {
        pointerType: 'touch', pointerId: id, clientX: x, clientY: 0, ...props,
    }));
}

function gesture(t) {
    t.mock.timers.enable({ apis: ['Date'] });
    const list = Object.assign(new EventTarget(), { scrollTop: 80, scrollLeft: 5 });
    const ac = new AbortController();
    const dragged = createListScrollGuard(list, ac.signal);
    const send = (type, x, id) => pointer(list, type, x, id);
    send('pointerdown');
    return { list, ac, dragged, send };
}

test('scroll guard allows 10px pressure drift at nonzero offsets and ignores other fingers', t => {
    const { send, dragged } = gesture(t);
    send('pointerdown', 60, 2);
    send('pointermove', 95, 2);
    send('pointercancel', 95, 2);
    send('pointermove', 10);
    send('pointerup', 10);
    assert.equal(dragged(1), false);
});

for (const [name, drag] of Object.entries({
    scroll: f => f.send('scroll'),
    vertical: f => f.list.scrollTop++,
    horizontal: f => f.list.scrollLeft--,
    excursion: f => f.send('pointermove', 13),
    cancelled: f => f.send('pointercancel'),
    captureLost: f => f.send('lostpointercapture'),
})) test('scroll guard isolates ' + name + ' even without a subsequent click', t => {
    const f = gesture(t);
    drag(f);
    f.send('pointerup');
    assert.equal(f.dragged(1), true);
    assert.equal(f.dragged(2), false);
    f.send('pointerdown');
    f.send('pointerup', 12);
    assert.equal(f.dragged(1), false);
    f.send('pointerdown');
    f.send('pointerup', 13);
    t.mock.timers.tick(300);
    assert.equal(f.dragged(1), false);
    f.ac.abort();
    for (const type of ['pointerdown', 'pointerup', 'pointermove', 'lostpointercapture', 'pointercancel', 'scroll']) {
        assert.equal(getEventListeners(f.list, type).length, 0);
    }
});

function fixture(t, dataset, { close = false, dragged, start } = {}) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const doc = new EventTarget(), box = new EventTarget(), ac = new AbortController();
    const button = { isConnected: true, dataset, closest: () => button };
    doc.closest = box.closest = doc.elementFromPoint = () => button;
    box.contains = b => b === button;
    box.scrollTop = 14;
    box.scrollLeft = 7;
    const actions = [];
    const targets = Object.keys(dataset).some(k => k.startsWith('pop')) ? groupedPickerTargets : undefined;
    bindControlTaps(doc, box, box, (_, action) => {
        actions.push(action);
        if (close) ac.abort();
    }, ac.signal, { targets, dragged });
    const send = (type, x, id, props) => pointer(doc, 'pointer' + type, x, id, props);
    send('down', 0, 1, start);
    t.after(() => { ac.abort(); clearPickerGhostClickGuards(); });
    return { send, box, doc, button, actions, ac,
        click: () => pointer(box, 'click', 0, 1, { detail: 1 }),
        finish() { send('up'); t.mock.timers.tick(100); }, count: () => actions.length };
}

for (const [field, action] of Object.entries({
    mpPill: 'pill', mpToggle: 'toggle', mpVal: 'val', mpPin: 'pin',
    popPill: 'pill', popToggle: 'toggle', popVal: 'val', popPin: 'pin', popToggleVal: 'toggle-val',
})) {
    test(field + ' compensates once at 80ms and ignores late click', t => {
        const f = fixture(t, { [field]: 'a' });
        f.send('move', 12);
        f.send('up');
        pointer(f.doc, 'lostpointercapture');
        t.mock.timers.tick(79);
        assert.equal(f.count(), 0);
        t.mock.timers.tick(1);
        assert.deepEqual(f.actions, [action]);
        f.click();
        assert.equal(f.count(), 1);
        f.send('down');
        f.finish();
        assert.equal(f.count(), 2);
    });
}
test('native click wins', t => {
    const f = fixture(t, { mpToggle: 'a' });
    f.send('up');
    f.click();
    t.mock.timers.tick(100);
    assert.equal(f.count(), 1);
});
test('pin wins over the surrounding book and toggle', t => {
    const f = fixture(t, { popPin: 'a', popVal: '1', popToggleVal: '1' });
    f.finish();
    f.click();
    assert.deepEqual(f.actions, ['pin']);
});
for (const [name, action] of Object.entries({
    excursion: f => f.send('move', 13), scroll: f => f.box.dispatchEvent(new Event('scroll')),
    offset: f => f.box.scrollTop++, cancel: f => f.send('cancel'), multi: f => f.send('down', 0, 2),
    hold: (_, t) => t.mock.timers.tick(450), close: f => f.ac.abort(),
    contextMenu: f => f.doc.dispatchEvent(new Event('contextmenu')),
    lost: f => pointer(f.doc, 'lostpointercapture'),
    offTarget: f => f.doc.elementFromPoint = () => null,
    wrongPointer: f => f.send('up', 0, 1, { pointerType: 'mouse' }),
    coalesced: f => f.send('move', 1, 1, { getCoalescedEvents: () => [{ clientX: 14, clientY: 0 }] }),
})) test('reject ' + name, t => {
    const f = fixture(t, { mpVal: 'a' });
    action(f, t);
    f.finish();
    assert.equal(f.count(), 0);
});

for (const [name, action] of Object.entries({
    scroll: f => f.box.dispatchEvent(new Event('scroll')),
    horizontal: f => f.box.scrollLeft++,
    disabled: f => f.button.disabled = true,
    disconnected: f => f.button.isConnected = false,
    renamed: f => f.button.dataset.mpWorld = 'other',
    nextTouch: f => f.send('down', 0, 2),
    aborted: f => f.ac.abort(),
})) test('revalidate before compensation after ' + name, t => {
    const f = fixture(t, { mpVal: '1', mpWorld: 'A' });
    f.send('up');
    t.mock.timers.tick(79);
    action(f);
    t.mock.timers.tick(1);
    assert.equal(f.count(), 0);
});

for (const start of [{ pointerType: 'mouse' }, { pointerType: 'pen' }, { isPrimary: false }]) {
    test('no compensation for ' + JSON.stringify(start), t => {
        const f = fixture(t, { mpVal: 'A' }, { start });
        f.finish();
        assert.equal(f.count(), 0);
    });
}
test('scroll veto applies to native and missing clicks', t => {
    const f = fixture(t, { popVal: '1' }, { dragged: () => true });
    f.finish();
    f.click();
    assert.equal(f.count(), 0);
});

function dismiss(t) {
    const f = fixture(t, { mpVal: 'A' }, { close: true });
    const schedule = t.mock.method(globalThis, 'setTimeout');
    const clear = t.mock.method(globalThis, 'clearTimeout');
    f.send('up');
    t.mock.timers.tick(80);
    assert.deepEqual(f.actions, ['val']);
    const types = ['pointerdown', 'keydown', 'mousedown', 'touchstart', 'focusin', 'click'];
    const listeners = () => types.filter(k => getEventListeners(f.doc, k).length);
    assert.deepEqual(listeners(), types);
    const fire = (type, props = {}) => {
        const e = Object.assign(new Event(type, { cancelable: type !== 'focusin' }), props);
        Object.defineProperty(e, 'isTrusted', { value: props.trusted ?? true });
        let leaked = false;
        const underlying = () => { leaked = true; };
        f.doc.addEventListener(type, underlying);
        f.doc.dispatchEvent(e);
        f.doc.removeEventListener(type, underlying);
        if (e.cancelable) assert.equal(leaked, !e.defaultPrevented);
        return !leaked;
    };
    const timer = schedule.mock.calls.find(call => call.arguments[1] === 350).result;
    const assertClean = () => {
        assert.deepEqual(listeners(), []);
        assert.ok(clear.mock.calls.some(call => call.arguments[0] === timer));
    };
    const click = props => fire('click', { pointerId: 1, detail: 1, clientX: 0, clientY: 0, ...props });
    return { ...f, fire, click, listeners, types, assertClean };
}

for (const [ms, props] of [[90, { clientX: 100 }], [300, { pointerId: 9, clientX: 24 }]]) {
    test('dismissal blocks exactly one trusted late click at ' + ms + 'ms', t => {
        const f = dismiss(t);
        t.mock.timers.tick(ms - 80);
        assert.equal(f.click(props), true);
        f.assertClean();
        assert.equal(f.click(props), false);
    });
}
test('keyboard, untrusted and unrelated clicks are let through, guard self-expires', t => {
    const f = dismiss(t);
    assert.equal(f.click({ detail: 0 }), false);
    assert.equal(f.click({ trusted: false }), false);
    assert.equal(f.click({ pointerId: 8, clientX: 25 }), false);
    t.mock.timers.tick(349);
    assert.deepEqual(f.listeners(), f.types);
    t.mock.timers.tick(1);
    f.assertClean();
    assert.equal(f.click(), false);
});
test('delayed touch and compatibility mouse cannot focus through the closed picker before click', t => {
    const f = dismiss(t);
    const point = { clientX: 24, clientY: 0 };
    t.mock.timers.tick(349);
    assert.equal(f.fire('touchstart', { changedTouches: [point], detail: 0 }), true);
    assert.equal(f.fire('mousedown', point), true);
    assert.equal(f.click({ pointerId: 0, ...point }), true);
    f.assertClean();
});

test('untrusted, distant and multitouch starts do not get swallowed', t => {
    const f = dismiss(t);
    const point = { clientX: 0, clientY: 0 };
    assert.equal(f.fire('mousedown', { ...point, trusted: false }), false);
    assert.equal(f.fire('mousedown', { ...point, clientY: 25 }), false);
    assert.equal(f.fire('touchstart', { touches: [point, point] }), false);
    assert.equal(f.fire('touchstart', { touches: [{ ...point, clientY: 25 }] }), false);
    assert.equal(f.fire('touchstart', { touches: [point], trusted: false }), false);
    t.mock.timers.tick(350);
    f.assertClean();
    assert.equal(f.fire('mousedown', point), false);
});

test('keyboard navigation immediately disarms dismissal', t => {
    const f = dismiss(t);
    assert.equal(f.fire('keydown', { key: 'Tab' }), false);
    f.assertClean();
});

test('next pointerdown immediately disarms dismissal', t => {
    const f = dismiss(t);
    f.send('down');
    f.assertClean();
    assert.equal(f.click(), false);
});
test('teardown disarms an independent dismissal guard', t => {
    const f = dismiss(t);
    const dom = installMockNativeFilterDom();
    try { teardownNativeFilters(); } finally { dom.restore(); }
    f.assertClean();
    assert.equal(f.click(), false);
});

test('scrollBox !== pills cancels on scrollBox horizontal scroll, compensates pinned outer button, and deduplicates trailing click', t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const doc = new EventTarget();
    const pills = new EventTarget();
    const scrollBox = new EventTarget();
    const allBtn = { isConnected: true, dataset: { wboPill: '__all__' }, closest: sel => sel === '[data-wbo-pill]' ? allBtn : null };
    const groupBtn = { isConnected: true, dataset: { wboPill: 'g1' }, closest: sel => sel === '[data-wbo-pill]' ? groupBtn : null };
    pills.contains = el => el === allBtn || el === groupBtn;
    pills.scrollTop = 0;
    pills.scrollLeft = 0;
    scrollBox.contains = el => el === groupBtn;
    scrollBox.scrollTop = 0;
    scrollBox.scrollLeft = 0;
    let hitEl = groupBtn;
    doc.elementFromPoint = () => hitEl;
    const ac = new AbortController();
    const activated = [];
    bindControlTaps(doc, pills, null, (button, action) => {
        activated.push([button.dataset.wboPill, action]);
    }, ac.signal, {
        targets: [['pill', '[data-wbo-pill]', 'wboPill']],
        scrollBox,
    });
    t.after(() => { ac.abort(); clearPickerGhostClickGuards(); });

    const ev = (type, target, props = {}) => {
        const e = Object.assign(new Event(type), props);
        Object.defineProperty(e, 'target', { value: target });
        return e;
    };

    // 1. Horizontal scroll offset on scrollBox cancels pointerup fallback
    hitEl = groupBtn;
    doc.dispatchEvent(ev('pointerdown', groupBtn, { pointerType: 'touch', pointerId: 1, clientX: 20, clientY: 0 }));
    scrollBox.scrollLeft = 18;
    doc.dispatchEvent(ev('pointerup', groupBtn, { pointerType: 'touch', pointerId: 1, clientX: 20, clientY: 0 }));
    t.mock.timers.tick(100);
    assert.equal(activated.length, 0);

    // 1b. scroll event on scrollBox cancels pending fallback
    doc.dispatchEvent(ev('pointerdown', groupBtn, { pointerType: 'touch', pointerId: 2, clientX: 20, clientY: 0 }));
    scrollBox.dispatchEvent(new Event('scroll'));
    doc.dispatchEvent(ev('pointerup', groupBtn, { pointerType: 'touch', pointerId: 2, clientX: 20, clientY: 0 }));
    t.mock.timers.tick(100);
    assert.equal(activated.length, 0);

    // 2. Pinned "全部" button inside pills but outside scrollBox is compensated by pointerup
    hitEl = allBtn;
    doc.dispatchEvent(ev('pointerdown', allBtn, { pointerType: 'touch', pointerId: 3, clientX: 5, clientY: 0 }));
    doc.dispatchEvent(ev('pointerup', allBtn, { pointerType: 'touch', pointerId: 3, clientX: 5, clientY: 0 }));
    t.mock.timers.tick(80);
    assert.deepEqual(activated, [['__all__', 'pill']]);

    // 3. Trailing native click is deduplicated by completed
    pills.dispatchEvent(ev('click', allBtn, { pointerId: 3, detail: 1 }));
    assert.deepEqual(activated, [['__all__', 'pill']]);

    // Cleanup removes scrollBox scroll listener and pills click listener
    ac.abort();
    assert.equal(getEventListeners(scrollBox, 'scroll').length, 0);
    assert.equal(getEventListeners(pills, 'click').length, 0);
});
