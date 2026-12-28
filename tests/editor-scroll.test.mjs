import test from 'node:test';
import assert from 'node:assert/strict';
import { editorScroll } from '../src/native-filter/editor-scroll.js';
import { bindControlTaps, createListScrollGuard } from '../src/native-filter/picker-controls.js';
import { viewportBatch } from '../src/native-filter/hydration-viewport.js';

function fixture(t) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const list = Object.assign(new EventTarget(), { scrollTop: 0, scrollLeft: 0 });
    const button = { dataset: { mpVal: '1' }, isConnected: true, closest: () => button };
    list.contains = el => el === button;
    list.closest = list.elementFromPoint = () => button;
    const ac = new AbortController();
    t.after(() => ac.abort());
    let actions = 0, pending = true;
    const restore = editorScroll(list, ac.signal, () => { pending = false; });
    const dragged = createListScrollGuard(list, ac.signal, restore);
    bindControlTaps(list, null, list, () => actions++, ac.signal, { dragged, restore });
    const send = (type, id = 1) => list.dispatchEvent(Object.assign(new Event(type), {
        pointerType: 'touch', pointerId: id, clientX: 10, clientY: 10, detail: 1,
    }));
    return { list, restore, send, ac, actions: () => actions, write: () => pending && restore.write(list, 298) };
}

for (const native of [true, false]) {
    for (const phase of ['early', 'delivered', 'during', 'after', '79ms', 'unknown', 'twice', 'expired',
        'drag', 'return', 'wheel', 'second', 'capture', 'cancel', 'view', 'close', 'horizontal', 'noop']) {
        test('editor restore ' + phase + (native ? ' native' : ' fallback'), t => {
            const { list, send, restore, write, actions, ac } = fixture(t);
            if (phase === 'noop') list.scrollTop = 298;
            if (!['early', 'unknown'].includes(phase)) write();
            if (phase === 'delivered') send('scroll');
            if (phase === 'expired') t.mock.timers.tick(100);
            send('pointerdown');
            if (phase === 'early') {
                write();
                assert.equal(list.scrollTop, 0);
            }
            if (phase === 'during') send('scroll');
            if (phase === 'view') restore.reset();
            if (phase === 'second') send('pointerdown', 2);
            if (phase === 'capture') send('lostpointercapture');
            if (phase === 'cancel') send('pointercancel');
            if (phase === 'close') ac.abort();
            if (phase === 'horizontal') list.scrollLeft++;
            if (phase === 'wheel') send('wheel');
            if (phase === 'drag' || phase === 'return') {
                list.scrollTop = 310;
                send('scroll');
                if (phase === 'return') list.scrollTop = 298;
            }
            send('pointerup');
            if (phase === '79ms') t.mock.timers.tick(79);
            if (!['early', 'delivered', 'during'].includes(phase)) send('scroll');
            if (phase === 'twice') send('scroll');
            if (native) send('click');
            t.mock.timers.tick(100);
            if (!native) send('click');
            assert.equal(actions(), Number(['early', 'delivered', 'during', 'after', '79ms'].includes(phase)));
        });
    }
}

for (const count of [160, 1600]) test('viewport budget for variable height rows ' + count, t => {
    let reads = 0, offset = 0;
    const list = { getBoundingClientRect: () => ({ top: 0, bottom: 400, height: 400 }) };
    const rows = Array.from({ length: count }, (_, i) => ({
        isConnected: true,
        getBoundingClientRect() {
            reads++;
            const top = i * 40 + (i % 2) * 4 - offset;
            const height = i % 2 ? 36 : 44;
            return { top, bottom: top + height, height };
        },
    }));
    for (const index of [0, count / 2, count - 10, 20]) {
        reads = 0;
        offset = index * 40;
        const near = viewportBatch(list, rows, new Set(rows), 28);
        assert.ok(near.includes(rows[index]));
        assert.ok(reads <= 48);
        t.diagnostic('row ' + index + ' reads ' + reads);
    }
});

test('nested restoration consumes one notice per scroller and invalidates stale cap work', t => {
    const { list, restore, send } = fixture(t);
    const inner = { scrollTop: 0, scrollLeft: 0, contains: () => true };
    const cap = restore.cap({ isolated: true });
    assert.ok(cap.current() && cap.position());
    restore.write(list, 20);
    restore.write(inner, 92);
    assert.ok(!cap.position());
    send('pointerdown');
    assert.ok(restore.restored({ target: inner }));
    assert.ok(restore.restored({ target: list }));
    assert.ok(!restore.restored({ target: inner }));
    restore.reset();
    assert.ok(!cap.current());
    const next = restore.cap({});
    assert.ok(next.position());
    send('wheel');
    assert.ok(next.current() && !next.position());
});

test('multiple bodies yield and drain on one list clock', async t => {
    const { createPickerRows, isPickerDraining } = await import('../src/native-filter/picker-rows.js');
    const frames = new Map(), writes = [], states = [];
    const previous = globalThis.requestAnimationFrame, cancel = globalThis.cancelAnimationFrame;
    let id = 0;
    globalThis.requestAnimationFrame = fn => { frames.set(++id, fn); return id; };
    globalThis.cancelAnimationFrame = key => frames.delete(key);
    t.after(() => {
        globalThis.requestAnimationFrame = previous;
        globalThis.cancelAnimationFrame = cancel;
    });
    const list = { _wboSetDraining: value => states.push(value) };
    const start = name => {
        const marker = {
            dataset: { wboTail: '0' }, isConnected: true, remove() {},
            insertAdjacentHTML(_, html) { writes.push(html); },
        };
        const body = { isConnected: true, querySelectorAll: () => [marker] };
        const queue = createPickerRows(body, 0, null, null, { batchSize: 1, scrollList: list });
        queue.html([1, 2], i => name + i);
        queue.mount();
        return queue;
    };
    const tick = () => {
        assert.equal(frames.size, 1);
        for (const [key, fn] of [...frames]) if (frames.delete(key)) fn();
    };
    const a = start('a'), b = start('b');
    list._wboYieldDrainFrame = true;
    tick();
    assert.deepEqual(writes, []);
    tick();
    tick();
    a.cancel();
    a.cancel();
    assert.ok(isPickerDraining(list));
    tick();
    assert.ok(!b.pending && !isPickerDraining(list));
    assert.equal(frames.size, 0);
    assert.deepEqual(writes, ['a1', 'b1', 'b2']);
    assert.deepEqual(states, [true, false]);
});
