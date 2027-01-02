import assert from 'node:assert/strict';
import test from 'node:test';
import {
    createWorldbookExportSession, exportWorldbooksSequentially, getBatchExportLimits,
    getBatchIoLimits, chooseOversizeExport, serializeWorldbookJson,
} from '../src/batch-worldbook-io.js';

const MB = 1024 ** 2;
const names = n => Array.from({ length: n }, (_, i) => 'B' + i);
const book = content => ({ entries: { 0: { uid: 0, content } } });
const fixture = { lowMemory: true, yieldBetween: false, compress: false, loadWorldbook: async name => book(name) };
const limits = getBatchExportLimits(true);

test('mobile import is frozen independently of ZIP working and download budgets', () => {
    assert.deepEqual(getBatchIoLimits(true), {
        maxFiles: 16, maxFileBytes: 8 * MB, maxTotalBytes: 24 * MB, maxZipBytes: 6 * MB,
    });
    assert.deepEqual(getBatchIoLimits(false), {
        maxFiles: 50, maxFileBytes: 32 * MB, maxTotalBytes: 128 * MB, maxZipBytes: 160 * MB,
    });
    for (const budget of [limits, getBatchExportLimits(false)]) {
        assert.ok(Object.isFrozen(budget));
        assert.ok(budget.hardBytes + 6 * budget.maxFileBytes <= budget.peakBytes);
        assert.ok(3 * budget.hardBytes <= budget.peakBytes);
    }
});

for (const n of [16, 30, 80, 4467]) {
    test(n + ' books use bounded serial batches and release the previous Blob before reading', async () => {
        const input = names(n), seen = [];
        let previous, calls = 0, released = 0, largest = 0;
        const session = createWorldbookExportSession(input, {
            ...fixture, batchSize: 30, cleanupUrls() { released++; },
            async loadWorldbook(name) {
                if (previous) assert.equal(previous.blob, null);
                assert.equal(released, Math.floor(calls++ / 30) + 1);
                return book(name);
            },
        });
        assert.equal(calls, 0);
        assert.equal(session.batchCount, Math.ceil(n / 30));
        while (session.hasNext) {
            previous = await session.next();
            assert.equal(previous.failed.length, 0);
            assert.equal(previous.volumes.length, 1);
            assert.ok(previous.exported.length <= 30);
            assert.equal(previous.blob.size, previous.volumes[0].bytes);
            largest = Math.max(largest, previous.blob.size);
            seen.push(...previous.exported.map(e => e.filename));
        }
        assert.deepEqual(seen, input.map(name => name + '.json'));
        assert.equal(calls, n);
        session.dispose();
        assert.equal(previous.blob, null);
        assert.deepEqual(previous.volumes, []);
        console.log(n, 'books;', session.batchCount, 'batches; largest fixture ZIP', largest, 'bytes');
    });
}

test('single ZIP keeps recommendations but explicit opt-in supports 4467 books', async () => {
    assert.equal((await exportWorldbooksSequentially(names(30), fixture)).exported.length, 30);
    assert.equal((await exportWorldbooksSequentially(names(80), fixture)).limitCode, 'fileCount');
    assert.equal((await exportWorldbooksSequentially(names(80), { ...fixture, allowExceedLimit: true })).exported.length, 80);
    let reads = 0;
    const deniedByDefault = await exportWorldbooksSequentially(names(4467), { ...fixture, loadWorldbook() { reads++; } });
    assert.equal(reads, 0); assert.equal(deniedByDefault.limitCode, 'hardCount');
    const result = await exportWorldbooksSequentially(names(4467), {
        ...fixture, allowExceedLimit: true, loadWorldbook(name) { reads++; return book(name); },
    });
    assert.equal(reads, 4467); assert.equal(result.exported.length, 4467); assert.equal(result.volumes.length, 1);
    assert.equal(await chooseOversizeExport(async () => 'single', '128 本', () => false, 'hardCount'), 'single');
});

test('three compressible UTF-8 bodies stream into one ZIP when confirmed, safe modes split by raw bytes', async () => {
    const payload = book('界'.repeat(2 * MB));
    const bytes = Buffer.byteLength(serializeWorldbookJson(payload));
    const reads = [];
    const options = { ...fixture, compress: true, loadWorldbook: async name => { reads.push(name); return payload; } };
    const result = await exportWorldbooksSequentially(names(3), { ...options, allowExceedLimit: true });
    assert.equal(result.exported.length, 3);
    assert.equal(result.volumes.length, 1); assert.ok(result.rawBytes > limits.hardBytes);
    assert.equal(await chooseOversizeExport(async opts => {
        assert.equal(opts.singleText, '仍要单包导出'); return true;
    }, '16 MB', () => false, 'hardBytes'), 'safe');
    for (const mode of ['safe', 'volume']) {
        reads.length = 0;
        const session = createWorldbookExportSession(names(3), { ...options, mode });
        for (let i = 0; i < 3; i++) {
            const part = await session.next();
            assert.deepEqual(part.exported, [{ filename: 'B' + i + '.json' }]);
            assert.equal(part.rawBytes, bytes);
            assert.ok(part.blob.size <= limits.hardBytes);
            if (i === 0) assert.deepEqual(reads, ['B0', 'B1'], 'no prefetch beyond the boundary');
        }
        assert.deepEqual(reads, ['B0', 'B1', 'B1', 'B2', 'B2']);
        assert.equal(session.hasNext, false);
        session.dispose();
    }
});

test('ZIP headers count at the hard byte boundary and no opt-in bypasses a single oversized book', async () => {
    const overhead = Buffer.byteLength(serializeWorldbookJson(book('')));
    const headerBytes = 22 + 2 * (76 + 2 * Buffer.byteLength('B0.json'));
    const payload = book('a'.repeat(limits.maxFileBytes - overhead));
    const smaller = extra => book('a'.repeat(limits.maxFileBytes - overhead - headerBytes + extra));
    const run = extra => exportWorldbooksSequentially(names(2), {
        ...fixture, compact: false, allowExceedLimit: true, loadWorldbook: name => name === 'B0' ? payload : smaller(extra),
    });
    assert.equal((await run(0)).blob.size, limits.hardBytes);
    const larger = await run(1);
    assert.equal(larger.blob.size, limits.hardBytes + 1);
    assert.equal(larger.volumes.length, 1);
    const loadWorldbook = name => name === 'B1' ? book('a'.repeat(limits.maxFileBytes)) : book(name);
    const single = await exportWorldbooksSequentially(['B1'], { ...fixture, loadWorldbook, allowExceedLimit: true });
    assert.equal(single.blob, null);
    assert.match(single.error, /超过上限/);
    const session = createWorldbookExportSession(names(3), { ...fixture, loadWorldbook, allowLargeFiles: true });
    const part = await session.next();
    assert.deepEqual(part.exported.map(e => e.filename), ['B0.json', 'B2.json']);
    assert.deepEqual(part.failed.map(e => e.name), ['B1']);
    assert.equal(part.volumes.length, 1);
    session.dispose();
});

test('dispose aborts an in-flight loader, discards the result and prevents later work', async () => {
    let calls = 0, release, signal;
    const session = createWorldbookExportSession(names(30), {
        ...fixture, loadWorldbook(name, options) {
            calls++;
            signal = options.signal;
            return new Promise(resolve => { release = () => resolve(book(name)); });
        },
    });
    const pending = session.next();
    session.dispose();
    assert.equal(signal.aborted, true);
    release();
    assert.equal(await pending, null);
    assert.equal(await session.next({ retry: true }), null);
    assert.equal(calls, 1);
});

test('exception retry repeats only the interrupted batch and never retries a successful result', async () => {
    const calls = [];
    const session = createWorldbookExportSession(names(3), {
        ...fixture, batchSize: 1, exportBatch(batch, options) {
            calls.push(batch[0]);
            if (calls.length === 2) throw new Error('interrupted');
            return exportWorldbooksSequentially(batch, options);
        },
    });
    const first = await session.next();
    assert.match((await session.next()).error, /interrupted/);
    assert.equal(first.blob, null);
    assert.equal(session.canRetry, true);
    assert.ok((await session.next({ retry: true })).blob);
    assert.equal(await session.next({ retry: true }), null);
    assert.ok((await session.next()).blob);
    assert.deepEqual(calls, ['B0', 'B1', 'B1', 'B2']);
    session.dispose();
});
