import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE_ROOT = resolve(process.env.WBO_SOURCE_ROOT || process.cwd());
const importSource = (relativePath) => import(pathToFileURL(resolve(SOURCE_ROOT, relativePath)).href);
const io = await importSource('src/batch-worldbook-io.js');

const file = (name, payload, reportedSize = undefined) => {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return {
        name,
        size: reportedSize ?? Buffer.byteLength(text),
        text: async () => text,
    };
};
const worldbook = (name, entries = { 0: { uid: 0, comment: name, content: 'body' } }) => ({ name, entries });

function readStoredZipNames(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const decoder = new TextDecoder();
    const names = [];
    let offset = 0;
    while (offset + 30 <= bytes.byteLength && view.getUint32(offset, true) === 0x04034b50) {
        const size = view.getUint32(offset + 18, true);
        const nameLength = view.getUint16(offset + 26, true);
        const extraLength = view.getUint16(offset + 28, true);
        const nameStart = offset + 30;
        names.push(decoder.decode(bytes.subarray(nameStart, nameStart + nameLength)));
        offset = nameStart + nameLength + extraLength + size;
    }
    return names;
}

test('both import profiles keep their exact count, per-file, aggregate and ZIP constants', () => {
    const MB = 1024 ** 2;
    for (const [mobile, maxFiles, per, total, zip] of [[true, 16, 8, 24, 6], [false, 50, 32, 128, 160]]) {
        const limits = io.getBatchIoLimits(mobile);
        assert.deepEqual(limits, { maxFiles, maxFileBytes: per * MB, maxTotalBytes: total * MB, maxZipBytes: zip * MB });
        const check = sizes => io.validateBatchImportFiles(sizes.map((size, i) => file(i + '.json', '', size)), limits);
        const exact = Array(total / per).fill(per * MB);
        const result = check([...exact, 1]);
        assert.equal(result.totalBytes, total * MB);
        assert.ok(result.items.slice(0, -1).every(item => item.status === 'ready'));
        assert.equal(result.items.at(-1).limitCode, 'totalBytes');
        assert.equal(check([per * MB + 1]).items[0].limitCode, 'fileBytes');
        const count = check(Array(maxFiles + 1).fill(1));
        assert.equal(count.items[maxFiles - 1].status, 'ready');
        assert.equal(count.items[maxFiles].limitCode, 'fileCount');
    }
});

test('batch import accepts exact per-file and aggregate byte limits, and preflight-skips the next byte', async () => {
    let reads = 0;
    let writes = 0;
    const limits = { maxFiles: 4, maxFileBytes: 4, maxTotalBytes: 6, maxZipBytes: 10 };
    const files = [
        file('first.json', 'null'),
        file('second.json', '{}'),
        file('per-file-over.json', 'null '),
        file('total-over.json', 'x'),
    ];
    const preflight = io.validateBatchImportFiles(files, limits);
    assert.equal(preflight.totalBytes, 6);
    assert.deepEqual(preflight.items.map(({ status, reason }) => [status, reason]), [
        ['ready', ''], ['ready', ''], ['skipped', '超过单文件上限 4 B'], ['skipped', '超过批次总体积上限 6 B'],
    ]);
    const result = await io.importWorldbooksSequentially(files, {
        limits,
        readPayload: async () => { reads += 1; return worldbook(`book-${reads}`); },
        saveWorldbook: async (name) => { writes += 1; return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.equal(reads, 2, 'files rejected by preflight are never read');
    assert.equal(writes, 2);
    assert.deepEqual(result.results.map(({ status }) => status), ['imported', 'imported', 'skipped', 'skipped']);
    assert.equal(result.totalBytes, 6);

    const countBoundary = io.validateBatchImportFiles(
        [file('one.json', ''), file('two.json', ''), file('third.json', '')],
        { ...limits, maxFiles: 2 },
    );
    assert.deepEqual(countBoundary.items.map(({ status }) => status), ['ready', 'ready', 'skipped']);
    assert.match(countBoundary.items[2].reason, /文件数上限/);
});

test('batch import contains malformed JSON, invalid payload shapes, and a rejected saver while continuing later files', async () => {
    const writes = [];
    const files = [
        file('truncated.json', '{"name":"broken","entries":'),
        file('array-root.json', '[]'),
        file('array-entries.json', JSON.stringify({ name: 'bad-shape', entries: [] })),
        file('save-error.json', worldbook('save-error')),
        file('last.json', worldbook('last')),
    ];
    const result = await io.importWorldbooksSequentially(files, {
        saveWorldbook: async (name, payload) => {
            writes.push([name, payload]);
            if (name === 'save-error') throw new Error('injected write failure');
            return { ok: true, name };
        },
        yieldBetween: false,
    });
    assert.deepEqual(result.results.map(({ status }) => status), ['failed', 'failed', 'failed', 'failed', 'imported']);
    assert.match(result.results[0].reason, /JSON|Unexpected/i);
    assert.match(result.results[1].reason, /entries/i);
    assert.match(result.results[2].reason, /entries/i);
    assert.match(result.results[3].reason, /injected write failure/);
    assert.deepEqual(writes.map(([name]) => name), ['save-error', 'last']);
    assert.deepEqual(result.summary, { success: 1, skipped: 0, renamed: 0, failed: 4 });
});

test('oversized import and export entries are rejected without retaining or writing their payloads', async () => {
    let reads = 0;
    let writes = 0;
    const rejectedImport = await io.importWorldbooksSequentially(
        [file('large.json', 'x'.repeat(1025))],
        {
            limits: { maxFiles: 1, maxFileBytes: 1024, maxTotalBytes: 2048, maxZipBytes: 2048 },
            readPayload: async () => { reads += 1; return worldbook('large'); },
            saveWorldbook: async () => { writes += 1; return { ok: true }; },
            yieldBetween: false,
        },
    );
    assert.equal(reads, 0);
    assert.equal(writes, 0);
    assert.equal(rejectedImport.results[0].status, 'skipped');
    assert.match(rejectedImport.results[0].reason, /单文件上限/);

    const largePayload = worldbook('large-export', { 1: { uid: 1, content: '界'.repeat(5000) } });
    const exported = await io.exportWorldbooksSequentially(['large-export'], {
        loadWorldbook: async () => largePayload,
        limits: { maxFiles: 1, maxFileBytes: 1000, maxTotalBytes: 1000, maxZipBytes: 2000 },
        yieldBetween: false,
    });
    assert.equal(exported.blob, null);
    assert.equal(exported.exported.length, 0);
    assert.equal(exported.failed.length, 1);
    assert.match(exported.failed[0].error, /导出文件.*超过上限/);
});

test('duplicate entry UIDs and escaped Unicode/control text survive import, serialization, and export', async () => {
    const payload = {
        name: 'Duplicate UIDs',
        entries: {
            alpha: { uid: 73, comment: 'line\nbreak', content: '表情 😀 & <tag>\u0000' },
            beta: { uid: 73, comment: 'same UID is allowed', content: '第二条' },
        },
    };
    let savedPayload;
    const imported = await io.importWorldbooksSequentially([file('dupe.json', payload)], {
        saveWorldbook: async (name, value) => { savedPayload = structuredClone(value); return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.equal(imported.results[0].status, 'imported');
    assert.equal(Object.keys(savedPayload.entries).length, 2);
    assert.equal(savedPayload.entries.alpha.uid, savedPayload.entries.beta.uid);
    assert.deepEqual(savedPayload, payload);

    const serialized = io.serializeWorldbookJson(payload);
    assert.equal(JSON.parse(serialized).entries.alpha.content, payload.entries.alpha.content);
    assert.match(serialized, /\\u0000/);
    const exported = await io.exportWorldbooksSequentially(['Duplicate UIDs'], {
        loadWorldbook: async () => payload,
        yieldBetween: false,
    });
    assert.equal(exported.blob.type, 'application/json');
    const roundTrip = JSON.parse(await exported.blob.text());
    assert.equal(roundTrip.entries.alpha.uid, roundTrip.entries.beta.uid);
    assert.equal(Object.keys(roundTrip.entries).length, 2);
    assert.equal(roundTrip.entries.alpha.content, payload.entries.alpha.content);
});

test('export sanitizes special characters and assigns stable unique names after cleanup collisions', async () => {
    const names = ['A/B', 'A?B', 'Book', 'book', 'dots..and...tail.', 'line\nname'];
    const books = new Map(names.map((name) => [name, worldbook(name)]));
    const result = await io.exportWorldbooksSequentially(names, {
        loadWorldbook: async (name) => books.get(name),
        yieldBetween: false,
    });
    assert.equal(result.failed.length, 0);
    const outputNames = result.exported.map(({ filename }) => filename);
    assert.equal(outputNames[0], 'A_B.json');
    assert.equal(outputNames[1], 'A_B (1).json');
    assert.equal(outputNames[2], 'Book.json');
    assert.equal(outputNames[3], 'book (1).json');
    assert.equal(new Set(outputNames.map((name) => name.toLocaleLowerCase())).size, outputNames.length);
    assert.equal(io.sanitizeExportFilename('dots..and...tail. '), 'dots_and_tail.json');
    assert.equal(io.sanitizeExportFilename(''), 'worldbook.json');
    for (const filename of outputNames) {
        assert.doesNotMatch(filename, /[\\/:*?"<>|\x00-\x1f\x7f]/);
        assert.doesNotMatch(filename, /[. ]+\.json$/i);
    }
    const zipNames = readStoredZipNames(new Uint8Array(await result.blob.arrayBuffer()));
    assert.deepEqual(zipNames, outputNames);
});

test('single JSON and multi-file ZIP accept the exact export byte ceiling and reject one byte less', async () => {
    const one = worldbook('One', { 0: { uid: 0, content: '😀' } });
    const oneBytes = new TextEncoder().encode(io.serializeWorldbookJson(one)).byteLength;
    const singleExact = await io.exportWorldbooksSequentially(['One'], {
        loadWorldbook: async () => one,
        limits: { maxFiles: 2, maxFileBytes: oneBytes, maxTotalBytes: oneBytes, maxZipBytes: oneBytes },
        yieldBetween: false,
    });
    assert.equal(singleExact.blob.size, oneBytes);
    const singleUnder = await io.exportWorldbooksSequentially(['One'], {
        loadWorldbook: async () => one,
        limits: { maxFiles: 2, maxFileBytes: oneBytes, maxTotalBytes: oneBytes - 1, maxZipBytes: oneBytes },
        yieldBetween: false,
    });
    assert.equal(singleUnder.blob, null);
    assert.match(singleUnder.failed[0].error, /超过上限/);

    const two = worldbook('Two', { 0: { uid: 0, content: '两本' } });
    const archiveBytes = io.buildStoredZip([
        { filename: 'One.json', data: new TextEncoder().encode(io.serializeWorldbookJson(one)) },
        { filename: 'Two.json', data: new TextEncoder().encode(io.serializeWorldbookJson(two)) },
    ]).byteLength;
    const load = async (name) => name === 'One' ? one : two;
    const zipExact = await io.exportWorldbooksSequentially(['One', 'Two'], {
        loadWorldbook: load,
        limits: { maxFiles: 2, maxFileBytes: archiveBytes, maxTotalBytes: archiveBytes, maxZipBytes: archiveBytes },
        compress: false,
        yieldBetween: false,
    });
    assert.equal(zipExact.blob.size, archiveBytes);
    const zipUnder = await io.exportWorldbooksSequentially(['One', 'Two'], {
        loadWorldbook: load,
        limits: { maxFiles: 2, maxFileBytes: archiveBytes, maxTotalBytes: archiveBytes, maxZipBytes: archiveBytes - 1 },
        compress: false,
        yieldBetween: false,
    });
    assert.equal(zipUnder.blob, null);
    assert.match(zipUnder.error, /ZIP 总体积超过上限/);
});

test('export isolates loader and serialization failures while producing valid books', async () => {
    const cyclic = worldbook('cyclic');
    cyclic.entries.loop = cyclic.entries;
    const result = await io.exportWorldbooksSequentially(['good', 'throw', 'cyclic'], {
        loadWorldbook: async (name) => {
            if (name === 'throw') throw new Error('injected loader failure');
            return name === 'good' ? worldbook('good') : cyclic;
        },
        yieldBetween: false,
    });
    assert.ok(result.blob);
    assert.equal(result.exported.length, 1);
    assert.deepEqual(result.exported, [{ filename: 'good.json' }]);
    assert.deepEqual(result.failed.map(({ name }) => name), ['throw', 'cyclic']);
    assert.match(result.failed[0].error, /injected loader failure/);
    assert.match(result.failed[1].error, /circular|cyclic|serialize/i);
});
