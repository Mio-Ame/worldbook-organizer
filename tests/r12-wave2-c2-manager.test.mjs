import assert from 'node:assert/strict';
import test from 'node:test';
import { createManagerRowQueue } from '../src/manager-row-queue.js';

function harness() {
    const jobs = new Set(), listeners = new Set();
    const post = fn => { jobs.add(fn); return fn; };
    const cancel = fn => jobs.delete(fn);
    const runtime = {
        requestAnimationFrame: post, cancelAnimationFrame: cancel,
        requestIdleCallback: post, cancelIdleCallback: cancel,
    };
    const body = id => ({
        isConnected: true, rows: [], bottom: 2000,
        getAttribute: () => id, removeAttribute() {}, classList: { remove() {} },
        insertAdjacentHTML(_, text) { this.rows.push(...JSON.parse(text)); },
        getBoundingClientRect() { return { bottom: this.bottom }; },
    });
    const a = body('a'), b = body('b');
    const list = {
        isConnected: true, querySelectorAll: () => [a, b],
        getBoundingClientRect: () => ({ top: 100, bottom: 600 }),
        addEventListener: (_, fn) => listeners.add(fn),
        removeEventListener: (_, fn) => listeners.delete(fn),
    };
    function drain() {
        let n = 0;
        while (jobs.size) {
            assert.ok(++n < 150, 'no busy loop while paused');
            const fn = jobs.values().next().value;
            jobs.delete(fn);
            fn();
        }
    }
    return { queue: createManagerRowQueue({ runtime }), jobs, listeners, a, b, list, drain };
}

const books = Array.from({ length: 1200 }, (_, i) => i);
test('per-group cap includes initial rows and does not starve other groups', () => {
    const { queue, listeners, a, b, list, drain } = harness();
    a.rows = queue.partition('a', books);
    b.rows = queue.partition('b', books.slice(0, 40));
    queue.schedule(list, rows => JSON.stringify(rows));
    drain();
    assert.equal(a.rows.length, 120);
    assert.equal(b.rows.length, 40);
    listeners.forEach(fn => fn());
    drain();
    assert.equal(a.rows.length, 120);
    a.bottom = 999;
    listeners.forEach(fn => fn());
    drain();
    assert.deepEqual(a.rows, books);
    assert.equal(listeners.size, 0);
    assert.equal(queue.has('a'), false);
});

test('full search/batch results still yield between chunks, reset cancels paused scroll', () => {
    const { queue, jobs, listeners, a, list, drain } = harness();
    a.rows = queue.partition('a', books);
    queue.schedule(list, rows => JSON.stringify(rows), undefined, { complete: true });
    assert.equal(a.rows.length, 8);
    drain();
    assert.deepEqual(a.rows, books);
    queue.reset();
    a.rows = queue.partition('a', books);
    queue.schedule(list, rows => JSON.stringify(rows));
    drain();
    listeners.forEach(fn => fn());
    queue.reset();
    assert.equal(listeners.size + jobs.size, 0);
    assert.equal(a.rows.length, 120);
});

test('discard detaches first and bounded disposal cannot resume after re-expansion or reset', () => {
    const { queue, jobs, drain } = harness();
    const body = {
        childElementCount: 1200, isConnected: true,
        remove() { this.isConnected = false; },
        get lastChild() { return this.childElementCount && { remove: () => this.childElementCount-- }; },
    };
    queue.discardBody('a', body);
    assert.equal(body.hidden, true);
    assert.equal(body.isConnected, false);
    assert.equal(body.childElementCount, 1200);
    const stale = jobs.values().next().value;
    jobs.delete(stale);
    stale();
    assert.equal(body.childElementCount, 1170);
    queue.cancelGroup('a');
    stale();
    assert.equal(body.childElementCount, 1170);
    assert.equal(jobs.size, 0);
    queue.discardBody('a', body);
    queue.reset();
    assert.equal(jobs.size, 0);
    queue.discardBody('a', body);
    drain();
    assert.equal(body.childElementCount, 0);
});
