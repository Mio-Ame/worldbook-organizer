import test from 'node:test';
import assert from 'node:assert/strict';
import * as stitch from '../src/core/stitch-dedup.js';
import { installMockNativeFilterDom, normalizeSettings } from './core-prelude.mjs';

const { buildWorldbookFingerprint, detectDuplicateWorldbooks } = stitch;

function sampleBook() {
    return {
        entries: {
            first: { uid: 0, comment: 'Rule', content: 'A\r\nB', key: ['Fire', 'Water'], keysecondary: ['Wind'], disable: false, depth: 4, order: 10, extra: { first: 1, second: 2 } },
            second: { uid: 1, comment: 'Other', content: 'Other text', key: ['earth'], disable: false, depth: 2, order: 20 },
        },
        hostMetadata: { useAlternateOrder: false, order: ['first', 'second'] },
    };
}

test('strict exact groups preserve worldbook settings, entry order and raw content', () => {
    const fixture = sampleBook();
    const copy = sampleBook();
    copy.entries.first.extra = { second: 2, first: 1 };
    const variants = [
        ['line ending', (book) => { book.entries.first.content = 'A\nB'; }],
        ['primary triggers', (book) => { book.entries.first.key = ['Water', 'Fire']; }],
        ['secondary triggers', (book) => { book.entries.first.keysecondary = ['Earth']; }],
        ['disabled entry', (book) => { book.entries.first.disable = true; }],
        ['insertion depth', (book) => { book.entries.first.depth = 2; }],
        ['insertion order', (book) => { book.entries.first.order = 20; }],
        ['entry order', (book) => { book.entries = { second: book.entries.second, first: book.entries.first }; }],
        ['host metadata', (book) => { book.hostMetadata.useAlternateOrder = true; }],
        ['additional host field', (book) => { book.extensions = { customSettings: [1, 2] }; }],
    ];
    const fingerprints = variants.map(([name, mutate]) => {
        const book = sampleBook();
        mutate(book);
        return buildWorldbookFingerprint(name, book);
    });
    const result = detectDuplicateWorldbooks([
        ...fingerprints,
        buildWorldbookFingerprint('original', fixture),
        buildWorldbookFingerprint('original (1)', copy),
    ]);
    assert.deepEqual(result.exactGroups.map(({ books }) => books), [['original', 'original (1)']]);
    assert.ok(result.similarPairs.some(({ bookA, bookB, jaccard }) =>
        [bookA, bookB].includes('line ending') && [bookA, bookB].includes('original') && jaccard === 1));
});

test('content present in more than 80 books contributes its full similarity score', () => {
    const names = Array.from({ length: 84 }, (_, i) => 'Book ' + String(i).padStart(2, '0'));
    const books = names.map((name) => buildWorldbookFingerprint(name, {
        entries: { 0: { content: 'common A' }, 1: { content: 'common B' }, 2: { content: name } },
    }));
    const options = { similarityThreshold: 0.5, maxSimilarPairs: 3 };
    const expected = [[names[0], names[1]], [names[0], names[2]], [names[0], names[3]]];
    for (const input of [books, [...books].reverse()]) {
        const { similarPairs } = detectDuplicateWorldbooks(input, options);
        assert.deepEqual(similarPairs.map(({ bookA, bookB }) => [bookA, bookB]), expected);
        assert.ok(similarPairs.every(({ sharedCount, jaccard }) => sharedCount === 2 && jaccard === 0.5));
    }
    assert.deepEqual(detectDuplicateWorldbooks(books, { ...options, similarityThreshold: 0.6 }).similarPairs, []);
});

test('the same bounded scorer supplies several thresholds and stops between batches on abort', async () => {
    assert.equal(typeof stitch.scoreDuplicateWorldbooks, 'function', 'interactive scans need resumable scoring');
    const books = Array.from({ length: 90 }, (_, i) => buildWorldbookFingerprint(String(i), {
        entries: { 0: { content: 'common A' }, 1: { content: 'common B' }, 2: { content: String(i) } },
    }));
    const controller = new AbortController();
    const pending = stitch.scoreDuplicateWorldbooks(books, { thresholds: [0.5, 0.75], signal: controller.signal });
    setTimeout(() => controller.abort(), 0);
    assert.equal(await pending, null);
    const scores = await stitch.scoreDuplicateWorldbooks(books, { thresholds: [0.5, 0.75], maxSimilarPairs: 2 });
    for (const threshold of [0.5, 0.75]) {
        assert.deepEqual(scores.get(threshold), detectDuplicateWorldbooks(books, { similarityThreshold: threshold, maxSimilarPairs: 2 }));
    }
});

async function waitFor(getValue) {
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
        const value = getValue();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail('Timed out waiting for fixture state');
}

function startDedupScan(modal) {
    // A changed session target starts its fresh scan during open; clicking the scan toggle
    // while that work is active would cancel it instead of waiting for the result.
    if (modal.querySelector('[data-dedup-session-reuse], [data-dedup-progress-text]')) return;
    modal.querySelector('[data-dedup-start]')?.click();
}

test('confirmation refreshes suggested deletions and still deletes manually checked similar books', async () => {
    const dom = installMockNativeFilterDom();
    const previousHost = globalThis.SillyTavern;
    const previousFetch = globalThis.fetch;
    const books = new Map([['Original', sampleBook()], ['Original (1)', sampleBook()], ['Similar', sampleBook()]]);
    books.get('Similar').entries.first.comment = 'Related rule';
    const calls = [];
    const settings = normalizeSettings({});
    let completed = 0;
    let handle;
    globalThis.SillyTavern = { getContext: () => ({ getWorldInfoNames: () => [...books.keys()], extensionSettings: {} }) };
    globalThis.fetch = async (url, init) => {
        const { name } = JSON.parse(init.body);
        calls.push([url, name]);
        if (url === '/api/worldinfo/get') return { ok: books.has(name), json: async () => structuredClone(books.get(name)) };
        if (url === '/api/worldinfo/delete') books.delete(name);
        return { ok: true, json: async () => ({}) };
    };
    try {
        const { bindPanelCallbacks } = await import('../src/panel-window.js');
        bindPanelCallbacks({ getState: () => ({ settings }), onMutation: async () => { completed += 1; } });
        const { openWorldbookDedupModal } = await import('../src/panel-dedup.js');
        handle = openWorldbookDedupModal({ stack: true });
        const query = (selector) => handle.modal.querySelector(selector);
        const checkbox = (bookName) => [...handle.modal.querySelectorAll('[data-dedup-del-check]')].find((item) => item.value === bookName);
        startDedupScan(handle.modal);
        const suggest = await waitFor(() => query('[data-dedup-auto-select]'));
        suggest.click();
        assert.equal(checkbox('Original (1)').checked, true);
        query('[data-dedup-cat="similar"]').click();
        const manual = checkbox('Similar');
        manual.checked = true;
        manual.dispatchEvent(new Event('change', { bubbles: true }));
        query('[data-dedup-exec-del]').click();
        const confirm = dom.doc.querySelector('[data-dedup-confirm-delete]');
        assert.ok(confirm);
        assert.equal(calls.filter(([url]) => url === '/api/worldinfo/delete').length, 0);
        calls.length = 0;
        books.get('Original (1)').entries.first.keysecondary = ['Changed since scan'];
        confirm.click();
        await waitFor(() => completed === 1);
        assert.deepEqual(calls, [
            ['/api/worldinfo/get', 'Original'],
            ['/api/worldinfo/get', 'Original (1)'],
            ['/api/worldinfo/delete', 'Similar'],
        ]);
        assert.equal(books.has('Original (1)'), true);
        assert.equal(books.has('Similar'), false);

        // A fresh exact copy still goes through the normal permanent delete route.
        await waitFor(() => !query('[data-dedup-progress-text]'));
        books.set('Original (1)', sampleBook());
        query('[data-dedup-cat="exact"]').click();
        startDedupScan(handle.modal);
        (await waitFor(() => query('[data-dedup-auto-select]'))).click();
        query('[data-dedup-exec-del]').click();
        calls.length = 0;
        dom.doc.querySelector('[data-dedup-confirm-delete]').click();
        await waitFor(() => completed === 2);
        assert.deepEqual(calls, [
            ['/api/worldinfo/get', 'Original'],
            ['/api/worldinfo/get', 'Original (1)'],
            ['/api/worldinfo/delete', 'Original (1)'],
        ]);
        assert.equal(books.has('Original'), true);
        assert.equal(books.has('Original (1)'), false);
    } finally {
        handle?.close();
        globalThis.SillyTavern = previousHost;
        globalThis.fetch = previousFetch;
        dom.restore();
    }
});
