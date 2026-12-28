import test from 'node:test';
import assert from 'node:assert/strict';
import { fitMiddleLabel, installCharacterFitQueue, syncMobileEditorCharacterRows } from '../src/native-filter/dropdown-bar.js';
import { createPickerRows } from '../src/native-filter/picker-rows.js';

function globals(t, values) {
    for (const [key, value] of Object.entries(values)) {
        const saved = Object.getOwnPropertyDescriptor(globalThis, key);
        globalThis[key] = value;
        t.after(() => {
            if (saved) Object.defineProperty(globalThis, key, saved);
            else delete globalThis[key];
        });
    }
}

function fixture(t) {
    const frames = new Map(), fonts = new EventTarget(), ac = new AbortController();
    let id = 0, scroll = 0, resize, disconnected = 0, outerReads = 0, rectReads = 0;
    const reads = [];
    const context = { measureText: s => ({ width: s.length * 10 }) };
    globals(t, {
        document: { fonts, createElement: () => ({ getContext: () => context }) },
        getComputedStyle: () => ({ font: '12px sans-serif' }),
        requestAnimationFrame: fn => { frames.set(++id, fn); return id; },
        cancelAnimationFrame: token => frames.delete(token),
        ResizeObserver: class {
            constructor(fn) { resize = width => fn([{ contentRect: { width } }]); }
            observe() { resize(300); }
            disconnect() { disconnected++; }
        },
    });
    const rows = Array.from({ length: 100 }, (_, i) => {
        const label = { dataset: { wboBookLabel: 'long-book-title-' + i + '（2）' },
            get clientWidth() { reads.push(i); return 90; } };
        return { label, classList: { contains: () => true },
            getBoundingClientRect: () => { rectReads++; return { top: i * 52 - scroll, bottom: (i + 1) * 52 - scroll }; },
            querySelectorAll: selector => selector.includes('book-label') ? [label]
                : [{ get clientWidth() { outerReads++; return 120; } }] };
    });
    const list = Object.assign(new EventTarget(), {
        isConnected: true, dataset: { wboCharacterLayout: 'double' },
        getBoundingClientRect: () => { rectReads++; return { top: 0, bottom: 260 }; },
        getElementsByClassName: () => rows, contains: row => rows.includes(row),
        querySelectorAll: sel => rows.flatMap(row => row.querySelectorAll(sel)),
    });
    const refresh = () => syncMobileEditorCharacterRows(list);
    const queue = installCharacterFitQueue(list, refresh, ac.signal);
    t.after(() => ac.abort());
    function tick() {
        const [key, run] = frames.entries().next().value;
        frames.delete(key);
        run();
    }
    return { rows, list, frames, reads, queue, fonts, refresh, tick, resize,
        scroll() { scroll = 80 * 52; list.dispatchEvent(new Event('scroll')); },
        outer: () => outerReads, rects: () => rectReads, resetRects: () => { rectReads = 0; },
        close: () => ac.abort(), disconnected: () => disconnected };
}

test('locked double append defers reads to rAF and skips layout reads while fitting labels', t => {
    const f = fixture(t);
    syncMobileEditorCharacterRows(f.list, f.rows.slice(0, 2));
    assert.equal(f.outer(), 0);
    assert.equal(f.rects(), 0);
    assert.deepEqual(f.reads, []);
    assert.equal(f.frames.size, 1);
    f.tick();
    assert.equal(f.outer(), 0);
    assert.deepEqual(f.reads, [0, 1]);
    assert.match(f.rows[0].label.textContent, /….*（2）$/);
});

test('drain pause skips background slicing with zero sync reads, fits on scroll, and resumes on complete', t => {
    const f = fixture(t);
    f.queue.setPaused(true);
    syncMobileEditorCharacterRows(f.list, f.rows.slice(0, 90));
    assert.equal(f.outer(), 0);
    assert.equal(f.rects(), 0);
    assert.deepEqual(f.reads, []);
    assert.equal(f.frames.size, 0);

    // Scrolling during drain schedules a viewport-only pass without starting background slicing.
    f.scroll();
    assert.equal(f.frames.size, 1);
    f.tick();
    assert.ok(f.reads.includes(80));
    assert.ok(f.reads.every(i => i >= 75));
    assert.equal(f.frames.size, 0);

    // Resuming after drain finishes schedules background slicing for the remaining rows.
    f.reads.length = 0;
    f.queue.setPaused(false);
    assert.equal(f.frames.size, 1);
    f.tick();
    assert.equal(f.reads.length, 16);
    assert.equal(f.frames.size, 1);

    // Cancel drops pending frames and prevents stale callbacks or scroll from leaking work.
    const stale = f.frames.values().next().value;
    f.queue.cancel();
    stale();
    f.reads.length = 0;
    f.scroll();
    assert.equal(f.frames.size, 0);
    assert.deepEqual(f.reads, []);
});

test('queued single-layout append defers narrow layout flip to rAF read phase and triggers full refit', t => {
    const f = fixture(t);
    f.list.dataset.wboCharacterLayout = 'single';
    syncMobileEditorCharacterRows(f.list, f.rows.slice(10, 12));
    assert.equal(f.outer(), 0);
    assert.equal(f.rects(), 0);
    assert.deepEqual(f.reads, []);
    assert.equal(f.list.dataset.wboCharacterLayout, 'single');
    f.tick();
    assert.equal(f.list.dataset.wboCharacterLayout, 'double');
    assert.ok(f.outer() > 0);
    assert.ok(f.reads.includes(0));
});

test('estimate and exact fallback preserve maximal prefix and suffix at every width', () => {
    for (const full of ['i'.repeat(80) + '宽宽宽（1）', '宽'.repeat(55) + 'i'.repeat(27) + '（2）']) {
        const measure = s => [...s].reduce((n, c) => n + (c === 'i' ? 3 : 14), 0);
        for (let width = 1; width < measure(full); width++) {
            let expected;
            for (let n = 5; n < full.length; n++) {
                const tail = Math.min(6, n - 2);
                const text = full.slice(0, n - tail - 1) + '…' + full.slice(-tail);
                if (n === 5 || measure(text) <= width) expected = text;
            }
            assert.equal(fitMiddleLabel(full, width, measure(full), measure), expected);
        }
    }
});

test('viewport ahead of backlog after fast scroll', t => {
    const f = fixture(t);
    f.refresh();
    assert.equal(f.reads.length, 8);
    f.reads.length = 0;
    f.scroll();
    f.tick();
    assert.ok(f.reads.slice(0, 5).includes(80));
    assert.equal(f.reads.length, 16);
});

test('font loading, theme epoch and width invalidate stale batches', t => {
    const f = fixture(t);
    f.refresh();
    const old = f.frames.values().next().value;
    f.reads.length = 0;
    f.fonts.dispatchEvent(new Event('loadingdone'));
    old();
    assert.equal(f.reads.length, 8);
    f.list._wboTypographyEpoch++;
    f.tick();
    assert.equal(f.reads.length, 16);
    f.resize(400);
    f.tick();
    assert.equal(f.reads.length, 24);
    assert.equal(f.frames.size, 1);
});

test('switch cancels pending work and close releases resize, font and scroll tasks', t => {
    const f = fixture(t);
    f.refresh();
    const old = f.frames.values().next().value;
    f.queue.cancel();
    old();
    assert.equal(f.frames.size, 0);
    f.refresh();
    f.resize(320);
    f.close();
    f.scroll();
    f.fonts.dispatchEvent(new Event('loadingdone'));
    assert.equal(f.frames.size, 0);
    assert.equal(f.disconnected(), 1);
    assert.equal(f.reads.length, 16);
});

test('paused scroll throttles viewport fits and yields picker-rows insertAdjacentHTML by one frame', t => {
    const f = fixture(t);
    let now = 1000;
    const origNow = Date.now;
    Date.now = () => now;
    t.after(() => { Date.now = origNow; });

    let inserts = 0;
    const marker = {
        dataset: { wboTail: '0' },
        isConnected: true,
        previousSibling: null,
        previousElementSibling: null,
        insertAdjacentHTML() { inserts++; },
        remove() {},
    };
    const wrap = { isConnected: true, querySelectorAll: () => [marker] };
    const rowQueue = createPickerRows(wrap, 0, null, null, { batchSize: 1, scrollList: f.list });
    rowQueue.html(['a', 'b', 'c'], String);
    rowQueue.mount();

    f.queue.setPaused(true);
    syncMobileEditorCharacterRows(f.list, f.rows.slice(0, 90));

    // First scroll during drain sets _wboYieldDrainFrame and schedules a character-fit read frame.
    f.scroll();
    assert.equal(f.list._wboYieldDrainFrame, true);
    assert.equal(f.frames.size, 2); // 1 for picker-rows, 1 for character-fit

    // Tick both callbacks in the same animation frame: picker-rows yields (0 inserts), character-fit reads cleanly.
    const batch1 = [...f.frames.entries()];
    f.frames.clear();
    for (const [, fn] of batch1) fn();
    assert.equal(inserts, 0);
    assert.equal(f.list._wboYieldDrainFrame, false);
    assert.ok(f.reads.includes(80));

    // Subsequent scroll within 120ms throttle window does NOT schedule another immediate character-fit rAF.
    f.reads.length = 0;
    now += 30;
    f.scroll();
    // Only picker-rows' deferred frame is queued; character-fit is throttled.
    assert.equal(f.frames.size, 1);

    // Next frame executes the deferred picker-rows write cleanly with zero character-fit reads.
    f.tick();
    assert.equal(inserts, 1);
    assert.deepEqual(f.reads, []);

    // Cancel clears yield flag and pending timers cleanly.
    f.list._wboYieldDrainFrame = true;
    rowQueue.cancel();
    f.queue.cancel();
    assert.equal(f.list._wboYieldDrainFrame, false);
});
