import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { bindEditorStats } from '../src/core/editor-tokenizer.js';
import { createEditorDirty } from '../src/core/editor-dirty.js';
import { splitDraftBuffer } from '../src/stitch-fullscreen-split.js';

function fixture(t, ctx) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const previous = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ctx };
    t.after(() => {
        if (previous === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = previous;
    });
    const bind = (value) => {
        const field = Object.assign(new EventTarget(), { value, isConnected: true });
        const label = { textContent: '', isConnected: true };
        const stats = bindEditorStats(field, label);
        t.after(stats.dispose);
        const send = (type, text = field.value) => {
            field.value = text;
            field.dispatchEvent(new Event(type));
        };
        return { field, label, send, stats };
    };
    const tick = async ms => { t.mock.timers.tick(ms); await flush(); };
    return { bind, tick };
}

test('synchronous host count waits for IME commit and the 400 / 800 ms length boundary', async t => {
    const counts = [];
    const { bind, tick } = fixture(t, { getTokenCount(text) { counts.push(text.length); return 12; } });
    const { label, send } = bind('start');
    send('compositionstart');
    send('input', '组字');
    assert.equal(label.textContent, '2 字 · … tokens');
    await tick(1000);
    send('compositionend', 'a'.repeat(50_000));
    await tick(399);
    assert.deepEqual(counts, []);
    await tick(1);
    assert.equal(label.textContent, '50000 字 · 12 tokens');
    send('input', 'a'.repeat(50_001));
    await tick(799);
    assert.deepEqual(counts, [50_000]);
    await tick(1);
    assert.deepEqual(counts, [50_000, 50_001]);
});

test('two independent sides keep only the latest queued input, without rendering stale or disposed results', async t => {
    const calls = [];
    const { bind, tick } = fixture(t, {
        getTokenCountAsync: text => new Promise(resolve => calls.push({ text, resolve })),
        getTokenCount: () => assert.fail('async host takes precedence'),
    });
    const a = bind('alpha'), b = bind('beta');
    await tick(400);
    assert.deepEqual(calls.map(c => c.text), ['alpha', 'beta']);
    a.send('input', 'old');
    await tick(400);
    a.send('input', 'latest');
    await tick(400);
    assert.equal(calls.length, 2);
    calls[1].resolve(0);
    calls[0].resolve(99);
    await flush();
    assert.equal(b.label.textContent, '4 字 · 0 tokens');
    assert.equal(a.label.textContent, '6 字 · … tokens');
    assert.deepEqual(calls.map(c => c.text), ['alpha', 'beta', 'latest']);
    a.stats.dispose();
    a.send('input', 'closed');
    calls[2].resolve(33);
    await tick(800);
    assert.equal(a.label.textContent, '6 字 · … tokens');
    assert.equal(calls.length, 3);
});

test('switching entries with identical text still invalidates an in-flight response', async t => {
    let finish;
    const { bind, tick } = fixture(t, { getTokenCountAsync: () => new Promise(resolve => { finish = resolve; }) });
    const a = bind('same');
    await tick(400);
    a.stats.refresh();
    finish(7);
    await flush();
    assert.equal(a.label.textContent, '4 字 · … tokens');
    await tick(400);
    finish(8);
    await flush();
    assert.equal(a.label.textContent, '4 字 · 8 tokens');
});

test('absent or broken tokenizer is visibly estimated, and later host availability is retried', async t => {
    const ctx = {};
    const { bind, tick } = fixture(t, ctx);
    const a = bind('text');
    assert.doesNotMatch(a.label.textContent, /估算|Promise/);
    await tick(400);
    assert.match(a.label.textContent, /估算 · 分词器不可用/);
    for (const getTokenCount of [() => NaN, async () => { throw Error('offline'); }]) {
        ctx.getTokenCount = getTokenCount;
        a.send('input', 'again');
        await tick(400);
        assert.match(a.label.textContent, /估算 · 分词器不可用/);
    }
    ctx.getTokenCount = () => 17;
    a.send('input', 'ok');
    await tick(400);
    assert.equal(a.label.textContent, '2 字 · 17 tokens');
});

test('body and metadata baseline snapshots are immutable and independent, including undo', () => {
    const meta = { key: ['k'], enabled: true };
    const a = createEditorDirty('A', meta), b = createEditorDirty('B', meta);
    meta.key.push('changed');
    assert.equal(a.isDirty('A', meta), true);
    a.reset('saved', meta);
    assert.equal(b.isDirty('B', meta), true);
    meta.key.pop();
    assert.equal(b.isDirty('B', { enabled: true, key: ['k'] }), false);
    assert.equal(a.isDirty('saved', meta), true);
    assert.equal(b.isDirty('new', meta), true);
});

test('reverting one split body clears only its own draft and preserves unrelated metadata', () => {
    const drafts = new Map();
    const buffer = splitDraftBuffer(drafts, (...args) => JSON.stringify(args), () => {}, assert.fail);
    const a = { side: 'left', targetName: 'A', kind: 'worldbook', uid: '0', content: 'base' };
    const b = { ...a, side: 'right', targetName: 'B' };
    const [key] = buffer.pair(a);
    drafts.set(key, { ...a, title: 'changed', dirty: true });
    buffer.update(a, 'edited');
    buffer.update(b, 'peer');
    buffer.update(a, 'base');
    assert.equal(buffer.value(a), 'base');
    assert.equal(drafts.get(key).title, 'changed');
    assert.deepEqual([...buffer.touched.values()], [b]);
    buffer.update(b, 'base');
    assert.equal(buffer.touched.size, 0);
    assert.equal(drafts.size, 1);
});
