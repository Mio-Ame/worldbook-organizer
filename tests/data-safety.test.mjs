import test from 'node:test';
import assert from 'node:assert/strict';
import {
    getWorldNames,
    isWorldListAuthoritative,
    realRenameWorldbook,
    withWorldbookWriteLock,
} from '../src/host.js';

test('withWorldbookWriteLock serializes concurrent writes to the same worldbook', async () => {
    const order = [];
    const first = withWorldbookWriteLock('StoryBook', async () => {
        order.push('start-1');
        await new Promise((r) => setTimeout(r, 25));
        order.push('end-1');
        return 'r1';
    });
    const second = withWorldbookWriteLock('storybook', async () => {
        order.push('start-2');
        order.push('end-2');
        return 'r2';
    });
    const [r1, r2] = await Promise.all([first, second]);
    assert.equal(r1, 'r1');
    assert.equal(r2, 'r2');
    assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2']);
});

test('realRenameWorldbook rejects case-only renames and case-insensitive collisions before touching disk', async () => {
    let fetchCalls = 0;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => {
        fetchCalls += 1;
        throw new Error('fetch should not be called on rejected rename');
    };
    try {
        const existing = new Set(['MyBook', 'BookA', 'BookB']);
        const caseOnly = await realRenameWorldbook('MyBook', 'mybook', null, { existingNamesSet: existing });
        assert.equal(caseOnly.ok, false);
        assert.match(caseOnly.error || '', /大小写/);

        const collision = await realRenameWorldbook('BookA', 'bookb', null, { existingNamesSet: existing });
        assert.equal(collision.ok, false);
        assert.match(collision.error || '', /BookB/);

        assert.equal(fetchCalls, 0);
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('isWorldListAuthoritative is false without host world_names and true with ctx.getWorldInfoNames()', () => {
    const prevST = globalThis.SillyTavern;
    try {
        globalThis.SillyTavern = { getContext: () => ({}) };
        getWorldNames(['FallbackOnly']);
        assert.equal(isWorldListAuthoritative(), false);

        globalThis.SillyTavern = { getContext: () => ({ getWorldInfoNames: () => ['Book1', 'Book2'] }) };
        const list = getWorldNames();
        assert.deepEqual(list, ['Book1', 'Book2']);
        assert.equal(isWorldListAuthoritative(), true);
    } finally {
        globalThis.SillyTavern = prevST;
    }
});
