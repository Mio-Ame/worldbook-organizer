import assert from 'node:assert/strict';
import test from 'node:test';
import { createManagerRowQueue } from '../src/manager-row-queue.js';

test('the first row budget is shared across groups regardless of group size', () => {
    const queue = createManagerRowQueue({ firstRows: 8 });
    assert.equal(queue.partition('large', Array.from({length: 40}, (_, i) => i), null).length, 8);
    assert.deepEqual(queue.partition('next', [40, 41], null), []);
    assert.ok(queue.has('large') && queue.has('next'));
    assert.deepEqual(queue.partition('search', [90, 91], null, false), [90, 91]);
});

test('rows hydrate after the paint callback, append without replacing a live preview, and cancel on reset', () => {
    let next = 0;
    const frames = new Map(), idles = new Map();
    const runtime = {
        requestAnimationFrame: fn => { frames.set(++next, fn); return next; },
        cancelAnimationFrame: id => frames.delete(id),
        requestIdleCallback: fn => { idles.set(++next, fn); return next; },
        cancelIdleCallback: id => idles.delete(id),
    };
    const queue = createManagerRowQueue({firstRows: 1, runtime});
    let appended = '';
    const body = { getAttribute: () => 'a', insertAdjacentHTML: (where, text) => { assert.equal(where, 'beforeend'); appended += text; },
        removeAttribute() {}, classList: { remove() {} } };
    const list = { isConnected: true, querySelectorAll: () => [body] };
    const run = callbacks => { const work = [...callbacks.values()]; callbacks.clear(); work.forEach(fn => fn()); };
    assert.deepEqual(queue.partition('a', ['first', 'last'], 'live'), ['first']);
    queue.schedule(list, (rows, context) => { assert.equal(context, 'live'); return rows.join(); });
    run(frames);
    assert.equal(appended, '', 'first-frame callbacks still see the bounded DOM');
    run(idles);
    assert.equal(appended, 'last');
    queue.reset();
    queue.partition('a', ['new', 'stale'], null);
    queue.schedule(list, rows => rows.join());
    run(frames);
    queue.reset();
    run(idles);
    assert.equal(appended, 'last', 'closing or rerendering cancels pending rows');
});

test('timer fallback cancels on reset and stale callbacks cannot append into a new generation', () => {
    let next = 0;
    const frames = new Map(), timers = new Map();
    const runtime = {
        requestAnimationFrame: fn => { frames.set(++next, fn); return next; },
        cancelAnimationFrame: id => frames.delete(id),
        setTimeout: fn => { timers.set(++next, fn); return next; },
        clearTimeout: id => timers.delete(id),
    };
    const queue = createManagerRowQueue({ firstRows: 0, runtime });
    let appended = '';
    const body = { getAttribute: () => 'a', insertAdjacentHTML: (_where, html) => { appended += html; },
        removeAttribute() {}, classList: { remove() {} } };
    const list = { isConnected: true, querySelectorAll: () => [body] };
    const run = callbacks => { const work = [...callbacks.values()]; callbacks.clear(); work.forEach(fn => fn()); };
    queue.partition('a', ['old'], null);
    queue.schedule(list, rows => rows.join());
    run(frames);
    const stale = [...timers.values()][0];
    queue.reset();
    assert.equal(timers.size, 0);
    queue.partition('a', ['new'], null);
    stale();
    assert.equal(appended, '');
    assert.ok(queue.has('a'));
    queue.schedule(list, rows => rows.join());
    run(frames);
    run(timers);
    assert.equal(appended, 'new');
    assert.equal(queue.has('a'), false);
});

test('detached manager lists receive no deferred DOM writes', () => {
    let callback;
    const queue = createManagerRowQueue({ firstRows: 0, runtime: {
        requestAnimationFrame: fn => { callback = fn; return 1; },
        requestIdleCallback: () => { assert.fail('must not schedule work for a detached list'); },
    } });
    queue.partition('a', ['row'], null);
    queue.schedule({ isConnected: false }, () => assert.fail('must not render detached rows'));
    callback();
    queue.reset();
    assert.equal(queue.has('a'), false);
});