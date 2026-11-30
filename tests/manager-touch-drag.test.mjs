import assert from 'node:assert/strict';
import test from 'node:test';

test('touch handle resolves the drop under the finger, and cancel never drops', async () => {
    const { bindManagerTouchDrag } = await import('../src/manager-touch-drag.js');
    const root = new EventTarget();
    const handle = { closest: (selector) => selector.includes('drag-handle') ? handle : null };
    const target = { name: 'destination' };
    root.contains = (el) => el === handle || el === target;
    root.ownerDocument = { elementFromPoint: () => target };
    root.setPointerCapture = () => {};
    root.releasePointerCapture = () => {};
    root.hasPointerCapture = () => true;
    root.querySelector = () => null;
    const calls = [];
    const dispose = bindManagerTouchDrag(root, {
        start: (ev) => calls.push(['start', ev.target]),
        over: (ev) => calls.push(['over', ev.target]),
        drop: (ev) => calls.push(['drop', ev.target]),
        cancel: () => calls.push(['cancel']),
    });
    const send = (type, values = {}) => {
        const ev = new Event(type, { cancelable: true });
        Object.defineProperties(ev, Object.fromEntries(Object.entries({ pointerId: 1, pointerType: 'touch',
            isPrimary: true, button: 0, clientX: 20, clientY: 80, target: handle, ...values })
            .map(([key, value]) => [key, { value }])));
        root.dispatchEvent(ev);
        return ev;
    };
    assert.equal(send('pointerdown').defaultPrevented, true);
    send('pointerup');
    assert.equal(calls.some(([kind]) => kind === 'drop'), false, 'a tap is not a drag');
    send('pointerdown');
    send('pointermove', { clientY: 40 });
    send('pointerup', { clientY: 30 });
    assert.deepEqual(calls.filter(([kind]) => kind !== 'cancel'), [
        ['start', handle], ['over', target], ['over', target], ['drop', target],
    ], 'pointer capture must not make the source the drop destination');
    calls.length = 0;
    send('pointerdown');
    send('pointermove', { clientY: 30 });
    send('pointercancel');
    assert.equal(calls.some(([kind]) => kind === 'drop'), false);
    assert.equal(calls.at(-1)[0], 'cancel');
    calls.length = 0;
    send('pointerdown', { pointerType: 'mouse' });
    send('pointermove', { pointerType: 'mouse', clientY: 30 });
    send('pointerup', { pointerType: 'mouse', clientY: 30 });
    assert.deepEqual(calls, [], 'desktop HTML drag must not run twice');
    dispose();
    send('pointerdown');
    send('pointermove', { clientY: 30 });
    send('pointerup', { clientY: 30 });
    assert.equal(calls.some(([kind]) => kind === 'drop'), false, 'disposing removes touch listeners');
});

test('active touch frames stop when the document is hidden or the manager is detached', async () => {
    const { bindManagerTouchDrag } = await import('../src/manager-touch-drag.js');
    const root = new EventTarget();
    const doc = new EventTarget();
    const handle = { closest: () => handle };
    root.contains = () => true;
    root.ownerDocument = doc;
    root.isConnected = true;
    doc.elementFromPoint = () => handle;
    root.querySelector = () => null;
    const frames = new Map();
    let id = 0;
    let cancelled = 0;
    const originalRaf = globalThis.requestAnimationFrame;
    const originalCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (fn) => { frames.set(++id, fn); return id; };
    globalThis.cancelAnimationFrame = (key) => frames.delete(key);
    const dispose = bindManagerTouchDrag(root, { start() {}, over() {}, drop() {}, cancel() { cancelled++; } });
    const send = (type, y) => {
        const event = new Event(type, { cancelable: true });
        Object.defineProperties(event, Object.fromEntries(Object.entries({ target: handle, pointerType: 'touch',
            pointerId: 1, isPrimary: true, button: 0, clientX: 20, clientY: y }).map(([key, value]) => [key, { value }])));
        root.dispatchEvent(event);
    };
    try {
        send('pointerdown', 80); send('pointermove', 40);
        assert.equal(frames.size, 1);
        doc.hidden = true;
        doc.dispatchEvent(new Event('visibilitychange'));
        assert.equal(frames.size, 0, 'backgrounding must release active animation work');
        assert.equal(cancelled, 1);
        doc.hidden = false;
        send('pointerdown', 80); send('pointermove', 40);
        root.isConnected = false;
        const pending = [...frames.values()]; frames.clear(); pending.forEach((fn) => fn());
        assert.equal(frames.size, 0, 'detaching must not requeue a drag frame');
        assert.equal(cancelled, 2);
    } finally {
        dispose();
        globalThis.requestAnimationFrame = originalRaf;
        globalThis.cancelAnimationFrame = originalCancel;
    }
});

/**
 * 手机端行内长按起手（AGENTS §24 / §27）。
 * 关键点：`pointerdown` 不许 `preventDefault`；260ms 到点才真正开始；
 * `pointercancel` / `lostpointercapture` 必须走 cancel；位移 > 8px 让位给滚动。
 */
function createRowDragFixture() {
    const root = new EventTarget();
    const row = { kind: 'row' };
    const target = {
        closest(selector) {
            if (selector.startsWith('button, input')) return null;          // 不是可交互元素
            if (selector.startsWith('.wbo-book-row')) return row;           // 命中行
            return null;
        },
    };
    root.contains = (el) => el === row;
    root.ownerDocument = { elementFromPoint: () => row };
    root.setPointerCapture = () => {};
    root.releasePointerCapture = () => {};
    root.hasPointerCapture = () => true;
    root.querySelector = () => null;
    const calls = [];
    const dispose = bindManagerTouchDragFor(root, calls);
    const send = (type, values = {}) => {
        const ev = new Event(type, { cancelable: true });
        Object.defineProperties(ev, Object.fromEntries(Object.entries({ pointerId: 7, pointerType: 'touch',
            isPrimary: true, button: 0, clientX: 30, clientY: 200, target, ...values })
            .map(([key, value]) => [key, { value }])));
        root.dispatchEvent(ev);
        return ev;
    };
    return { root, row, calls, send, dispose };
}

let bindManagerTouchDragFor = () => () => {};

test('row long-press arms after 260ms without preventDefault on pointerdown', async () => {
    const { bindManagerTouchDrag } = await import('../src/manager-touch-drag.js');
    bindManagerTouchDragFor = (root, calls) => bindManagerTouchDrag(root, {
        start: (ev) => calls.push(['start', ev.target]),
        over: (ev) => calls.push(['over', ev.target]),
        drop: (ev) => calls.push(['drop', ev.target]),
        cancel: () => calls.push(['cancel']),
    });
    const { row, calls, send, dispose } = createRowDragFixture();
    try {
        const down = send('pointerdown');
        assert.equal(down.defaultPrevented, false, 'row press must not claim the gesture');
        // 按住不动（< 3px）→ 必须成功起手
        send('pointermove', { clientY: 201 });
        await new Promise((resolve) => setTimeout(resolve, 320));
        assert.deepEqual(calls, [['start', row]], 'a still finger must arm the drag');
        send('pointermove', { clientY: 150 });
        send('pointerup', { clientY: 140 });
        // 抬手指时先按最终位置再 over 一次、然后才 drop（保证落点是最新的）。
        assert.deepEqual(calls.slice(1).map(([kind]) => kind), ['over', 'over', 'drop']);
    } finally { dispose(); }
});

test('row long-press yields to scrolling when the finger moves more than 8px', async () => {
    const { bindManagerTouchDrag } = await import('../src/manager-touch-drag.js');
    bindManagerTouchDragFor = (root, calls) => bindManagerTouchDrag(root, {
        start: (ev) => calls.push(['start', ev.target]),
        over: (ev) => calls.push(['over', ev.target]),
        drop: (ev) => calls.push(['drop', ev.target]),
        cancel: () => calls.push(['cancel']),
    });
    const { calls, send, dispose } = createRowDragFixture();
    try {
        send('pointerdown');
        send('pointermove', { clientY: 240 });
        await new Promise((resolve) => setTimeout(resolve, 320));
        assert.deepEqual(calls, [], 'scrolling must never start a drag');
        send('pointerup', { clientY: 240 });
        assert.deepEqual(calls, []);
    } finally { dispose(); }
});

test('pointercancel and lostpointercapture abort an armed row drag instead of dropping', async () => {
    const { bindManagerTouchDrag } = await import('../src/manager-touch-drag.js');
    bindManagerTouchDragFor = (root, calls) => bindManagerTouchDrag(root, {
        start: (ev) => calls.push(['start', ev.target]),
        over: (ev) => calls.push(['over', ev.target]),
        drop: (ev) => calls.push(['drop', ev.target]),
        cancel: () => calls.push(['cancel']),
    });
    const first = createRowDragFixture();
    try {
        first.send('pointerdown');
        await new Promise((resolve) => setTimeout(resolve, 320));
        assert.deepEqual(first.calls, [['start', first.row]]);
        first.send('pointercancel', { clientY: 320 });
        assert.deepEqual(first.calls.slice(1), [['cancel']], 'iOS scroll takeover must cancel, not drop');
        first.calls.length = 0;
        first.send('pointerdown');
        await new Promise((resolve) => setTimeout(resolve, 320));
        first.send('lostpointercapture', { clientY: 320 });
        assert.equal(first.calls.some(([kind]) => kind === 'drop'), false);
        assert.equal(first.calls.at(-1)[0], 'cancel');
    } finally { first.dispose(); }
});
