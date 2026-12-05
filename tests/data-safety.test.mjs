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

test('analyzeEntrySyntax completes linearly on pathological unclosed tags and still detects syntax issues', async () => {
    const { analyzeEntrySyntax } = await import('../src/core/syntax.js');
    const huge = '<foo>' + '<' + 'a'.repeat(50000);
    const t0 = performance.now();
    const res = analyzeEntrySyntax(huge);
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 100, `expected linear <100ms, got ${elapsed.toFixed(1)}ms`);
    assert.ok(Array.isArray(res.issues) && res.issues.length > 0, 'unclosed tag must still produce an issue');

    const macroRes = analyzeEntrySyntax('Hello {{getvar::foo and [[unclosed');
    assert.ok(macroRes.issues.length >= 2, 'unclosed macro and bracket must be detected');
});

test('withWorldbookWriteLock recovers after rejected write so queued writes continue', async () => {
    const order = [];
    await assert.rejects(
        () => withWorldbookWriteLock('RecoverBook', async () => {
            order.push('fail-1');
            throw new Error('simulated disk error');
        }),
        /simulated disk error/,
    );
    const okRes = await withWorldbookWriteLock('recoverbook', async () => {
        order.push('ok-2');
        return 42;
    });
    assert.equal(okRes, 42);
    assert.deepEqual(order, ['fail-1', 'ok-2']);
});

test('saveBookAsCopyDirect and saveImportedBookDirect reject illegal characters and case-insensitive collisions', async () => {
    const { saveBookAsCopyDirect, saveImportedBookDirect } = await import('../src/host-preset.js');
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    let editCalls = 0;
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['ExistingBook'],
            world_names: ['ExistingBook'],
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/edit')) editCalls += 1;
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => ({ entries: { 0: { uid: 0, comment: 'A', content: 'Body' } } }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    try {
        const illegalCopy = await saveBookAsCopyDirect('worldbook', 'ExistingBook', 'bad/name');
        assert.equal(illegalCopy.ok, false);
        assert.match(illegalCopy.error || '', /名称不能包含/);

        const collideCopy = await saveBookAsCopyDirect('worldbook', 'ExistingBook', 'existingbook');
        assert.equal(collideCopy.ok, false);
        assert.match(collideCopy.error || '', /已存在/);

        const illegalImport = await saveImportedBookDirect('bad:name', { entries: {} });
        assert.equal(illegalImport.ok, false);

        const collideImport = await saveImportedBookDirect('existingbook', { entries: {} });
        assert.equal(collideImport.ok, false);

        assert.equal(editCalls, 0, 'rejected saves must never call /api/worldinfo/edit');
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('deleteWorldbookEntriesDirect skips mismatched UIDs, compacts Array entries, and batchReplaceEntriesDirect ignores __proto__ and updates comment', async () => {
    const { deleteWorldbookEntriesDirect, batchReplaceEntriesDirect } = await import('../src/host-preset.js');
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const wbStore = {
        ArrayBook: {
            entries: [
                { uid: 10, comment: 'A', content: 'hello world' },
                { uid: 20, comment: 'B', content: 'keep me' },
            ],
        },
        MapBook: {
            entries: {
                0: { uid: 0, comment: '旧标题foo', content: '正文foo' },
            },
        },
    };
    globalThis.SillyTavern = { getContext: () => ({ saveSettingsDebounced: () => {} }) };
    globalThis.fetch = async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : {};
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => structuredClone(wbStore[body.name] || {}) };
        }
        if (String(url).includes('/api/worldinfo/edit')) {
            wbStore[body.name] = structuredClone(body.data);
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    try {
        const delRes = await deleteWorldbookEntriesDirect('ArrayBook', ['10', '999']);
        assert.equal(delRes.ok, true);
        assert.equal(delRes.deletedCount, 1);
        assert.equal(Array.isArray(wbStore.ArrayBook.entries), true);
        assert.equal(wbStore.ArrayBook.entries.length, 1);
        assert.equal(wbStore.ArrayBook.entries[0].uid, 20);
        assert.ok(!wbStore.ArrayBook.entries.some((e) => e == null));

        const repRes = await batchReplaceEntriesDirect({
            kind: 'worldbook',
            name: 'MapBook',
            patches: [
                { uid: '__proto__', comment: 'injected', content: 'bad' },
                { uid: '0', title: '新标题bar', content: '正文bar' },
            ],
        });
        assert.equal(repRes.ok, true);
        assert.equal(wbStore.MapBook.entries['0'].comment, '新标题bar');
        assert.equal(wbStore.MapBook.entries['0'].content, '正文bar');
        assert.equal(Object.prototype.injected, undefined);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('installHostScrollGuard installs zero MutationObservers and preserves scroll on plugin-internal focus switches', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevMO = globalThis.MutationObserver;
    let moCount = 0;
    globalThis.MutationObserver = class CountingMO {
        constructor() {
            moCount += 1;
        }
        observe() {}
        disconnect() {}
    };
    const { installHostScrollGuard } = await import('../src/scroll-guard.js');
    let dispose = null;
    try {
        let scrollToCalls = 0;
        globalThis.window.scrollY = 120;
        globalThis.window.scrollTo = () => { scrollToCalls += 1; };
        dispose = installHostScrollGuard();
        assert.equal(moCount, 0, 'scroll-guard must not construct any MutationObserver');
        const input = dom.doc.createElement('input');
        input.className = 'wbo-stitch-search';
        dom.doc.body.appendChild(input);
        const focusEvt = new dom.MockEvent('focusin', { bubbles: true });
        Object.defineProperty(focusEvt, 'target', { value: input });
        dom.doc.documentElement.dispatchEvent(focusEvt);
        assert.equal(globalThis.window.scrollY, 120);
        assert.equal(scrollToCalls, 0);
    } finally {
        if (typeof dispose === 'function') dispose();
        globalThis.MutationObserver = prevMO;
        dom.restore();
    }
});
