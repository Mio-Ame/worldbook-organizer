import assert from 'node:assert/strict';
import test from 'node:test';
import { watchGlobalRail } from '../src/native-filter/global-rail-fit.js';
import { bindExpandButton } from '../src/native-filter/expand-button.js';
import { createNativeRowSync } from '../src/entry-groups/native-row-sync.js';

test('expand button owns exactly one click and cancels rejected touches', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const doc = new EventTarget();
    const button = Object.assign(new EventTarget(), {
        ownerDocument: doc, isConnected: true, closest: () => null,
        getAttribute: () => null, contains: node => node === button,
    });
    doc.elementFromPoint = () => button;
    let count = 0;
    const dispose = bindExpandButton(button, () => count++, true);
    const send = (el, type, args) => {
        const ev = new Event(type);
        const data = { pointerType: 'touch', pointerId: 1, isPrimary: true, button: 0,
            clientX: 1, clientY: 1, detail: 1, timeStamp: 1, ...args };
        for (const [key, value] of Object.entries(data)) Object.defineProperty(ev, key, { value });
        el.dispatchEvent(ev);
    };
    const down = () => send(button, 'pointerdown');
    const up = args => send(doc, 'pointerup', args);
    const click = args => send(button, 'click', args);
    const tick = () => t.mock.timers.tick(80);
    down(); up({ clientX: 13 }); t.mock.timers.tick(79);
    assert.equal(count, 0);
    t.mock.timers.tick(1); click();
    assert.equal(count, 1);
    down(); up(); click(); tick();
    assert.equal(count, 2);
    for (const cancel of [
        () => send(doc, 'pointermove', { clientY: 181.7 }),
        () => send(doc, 'pointerdown', { pointerId: 2, isPrimary: false }),
        () => send(doc, 'pointercancel'), () => send(doc, 'scroll'),
        () => send(doc, 'dragstart'), () => up({ timeStamp: 451 }),
        () => { button.disabled = true; }, () => { button.isConnected = false; },
        () => { doc.elementFromPoint = () => null; },
    ]) {
        down(); cancel(); up(); tick();
        button.disabled = false;
        button.isConnected = true;
        doc.elementFromPoint = () => button;
        click();
        assert.equal(count, 2);
    }
    click({ pointerType: '', detail: 0 });
    assert.equal(count, 3);
    down(); up(); dispose(); tick(); click();
    assert.equal(count, 3);
});

test('rotation and keyboard offsets coalesce and release viewport listeners', t => {
    const view = Object.assign(new EventTarget(), { offsetTop: 0, height: 844 });
    let scheduled, calls = 0, height = 340;
    class Box {
        isConnected = true;
        get clientHeight() { return height; }
        getBoundingClientRect() { return { height }; }
        style = { removeProperty() {}, setProperty(key, value) { if (key === 'max-height') height = parseInt(value); } };
    }
    for (const [key, value] of Object.entries({ visualViewport: view, HTMLElement: Box,
        requestAnimationFrame: fn => { scheduled = fn; return 1; },
        cancelAnimationFrame: () => { scheduled = null; } })) {
        const prev = globalThis[key];
        globalThis[key] = value;
        t.after(() => { if (prev === undefined) delete globalThis[key]; else globalThis[key] = prev; });
    }
    const root = { isConnected: true, classList: { contains: () => false },
        getBoundingClientRect: () => ({ top: 110, bottom: 210 + height }) };
    const fit = watchGlobalRail(root, new Box(), null, { _positionDropdown() { calls++; } });
    view.height = 390;
    view.dispatchEvent(new Event('resize'));
    view.offsetTop = 50;
    view.dispatchEvent(new Event('scroll'));
    scheduled();
    assert.deepEqual([calls, height], [1, 230]);
    view.height = 300;
    view.dispatchEvent(new Event('resize'));
    scheduled();
    assert.equal(height, 140);
    view.dispatchEvent(new Event('scroll'));
    fit.dispose();
    view.dispatchEvent(new Event('resize'));
    assert.equal(scheduled, null);
});

test('active list merges batches, rejects previous generation, stale UID and replaced lists, falls back on failure', t => {
    const frames = new Map(), children = new Set();
    let seq = 0, book = 'a', runs = 0, slow = 0, count = 0, fail = false;
    const list = { isConnected: true, contains: node => children.has(node), querySelectorAll: () => children };
    let current = list;
    class Row {
        constructor(uid) { this.uid = uid; }
        getAttribute() { return this.uid; }
        matches(selector) { return selector.startsWith('.world_entry'); }
        querySelector() { return null; }
    }
    const globals = { Element: Row, document: { getElementById: () => current },
        requestAnimationFrame(fn) { frames.set(++seq, fn); return seq; },
        cancelAnimationFrame(id) { frames.delete(id); } };
    for (const [key, value] of Object.entries(globals)) {
        const prev = globalThis[key];
        globalThis[key] = value;
        t.after(() => { if (prev === undefined) delete globalThis[key]; else globalThis[key] = prev; });
    }
    const job = createNativeRowSync({ currentBook: () => book, active: () => true,
        sync() { if (fail) throw Error('host'); runs++; }, defer() { slow++; },
        cancelDeferred() {}, mounted(n) { count = n; } });
    const flush = () => { for (const fn of frames.values()) fn(); frames.clear(); };
    const add = uid => {
        const row = new Row(uid);
        children.add(row);
        job.observe([{ target: list, removedNodes: [], addedNodes: [row] }]);
        return row;
    };
    for (let i = 0; i < 125; i++) add(i);
    assert.equal(frames.size, 1);
    flush();
    assert.deepEqual([count, runs, slow], [125, 1, 0]);
    add(126);
    const old = frames.get(seq);
    book = 'b'; job.change(); book = 'c'; job.change();
    old();
    assert.equal(job.ready(), false);
    children.clear();
    assert.equal(job.ready(), true);
    add(0).uid = 2;
    flush();
    assert.equal(slow, 1);
    fail = true; add(3); flush();
    assert.equal(slow, 2);
    fail = false; add(4); current = {}; flush();
    assert.equal(runs, 1);
    current = list;
    add(5); job.dispose(); flush();
    assert.equal(runs, 1);
});
