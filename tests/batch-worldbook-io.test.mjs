import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { installMockNativeFilterDom, normalizeSettings } from './core-prelude.mjs';
import {
    BATCH_IMPORT_RESTORE_GROUP_ID,
    buildStoredZip,
    createWorldbookExportSession,
    sliceWorldbookExportBatches,
    serializeWorldbookJson,
    crc32,
    collectBatchOverwriteConflicts,
    cleanupBatchWorldbookExportUrls,
    exportBatchWorldbooks,
    exportWorldbooksSequentially,
    getBatchIoLimits,
    getBatchExportLimits,
    importWorldbooksSequentially,
    inspectBatchImportSources,
    openBatchWorldbookImportDialog,
    undoBatchWorldbookImport,
    sanitizeExportFilename,
    scheduleBatchWorldbookExportUrlCleanup,
    validateBatchImportFiles,
} from '../src/batch-worldbook-io.js';
import {
    WBO_GROUPS_MANIFEST_FILENAME,
    WBO_GROUPS_MANIFEST_FORMAT,
    parseWboGroupsManifest,
    readZipDirectory,
    readZipEntryBytes,
} from '../src/zip-reader.js';
import { validateWorldbookFileName } from '../src/core/worldbook-name.js';
import * as host from '../src/host.js';

const book = (name, extra = {}) => ({ name, entries: { 0: { uid: 0, comment: name, content: 'body' } }, ...extra });
const file = (name, payload, size = undefined) => ({
    name,
    size: size ?? Buffer.byteLength(typeof payload === 'string' ? payload : JSON.stringify(payload)),
    text: async () => typeof payload === 'string' ? payload : JSON.stringify(payload),
});

test('batch import preflight skips count, per-file and total-size violations before reading', () => {
    const files = [file('one.json', book('one'), 4), file('two.json', book('two'), 4), file('huge.json', book('huge'), 9), file('extra.json', book('extra'), 1)];
    const { items, totalBytes } = validateBatchImportFiles(files, { maxFiles: 3, maxFileBytes: 8, maxTotalBytes: 6 });
    assert.equal(totalBytes, 4);
    assert.deepEqual(items.map(({ status, reason }) => [status, reason]), [
        ['ready', ''],
        ['skipped', '超过批次总体积上限 6 B'],
        ['skipped', '超过单文件上限 8 B'],
        ['skipped', '超过文件数上限 3'],
    ]);
    assert.equal(getBatchIoLimits(true).maxFileBytes < getBatchIoLimits(false).maxFileBytes, true);
});

test('oversized batch import files are recorded and never parsed or written', async () => {
    let reads = 0;
    let writes = 0;
    const result = await importWorldbooksSequentially([file('Large.json', book('Large'), 9)], {
        limits: { maxFiles: 4, maxFileBytes: 8, maxTotalBytes: 16 },
        readPayload: async () => { reads += 1; return book('Large'); },
        saveWorldbook: async () => { writes += 1; return { ok: true }; },
        yieldBetween: false,
    });
    assert.equal(reads, 0);
    assert.equal(writes, 0);
    assert.equal(result.results[0].status, 'skipped');
    assert.match(result.results[0].reason, /单文件上限/);
});

test('batch import renames repeated names serially with automatic numeric suffixes', async () => {
    const saved = [];
    const result = await importWorldbooksSequentially([
        file('Book.json', book('Book')),
        file('Book-again.json', book('Book')),
    ], {
        policy: 'rename',
        existingNames: ['Book'],
        saveWorldbook: async (name) => { saved.push(name); return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.deepEqual(saved, ['Book (1)', 'Book (2)']);
    assert.deepEqual(result.summary, { success: 2, skipped: 0, renamed: 2, failed: 0 });
    assert.deepEqual(result.results.map((item) => item.status), ['renamed', 'renamed']);
});

test('batch import supports skip, confirmed overwrite, and rejected overwrite', async () => {
    const calls = [];
    let confirm = false;
    const files = [file('Keep.json', book('Keep')), file('Keep2.json', book('Keep'))];
    const result = await importWorldbooksSequentially(files, {
        policy: 'overwrite',
        existingNames: ['Keep'],
        confirmOverwrite: async ({ targetName }) => { calls.push(`confirm:${targetName}`); return confirm; },
        saveWorldbook: async (name) => { calls.push(`save:${name}`); return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.deepEqual(calls, ['confirm:Keep', 'confirm:Keep']);
    assert.equal(result.summary.skipped, 2);
    assert.equal(result.summary.success, 0);

    confirm = true;
    calls.length = 0;
    const overwritten = await importWorldbooksSequentially([files[0]], {
        policy: 'overwrite', existingNames: ['Keep'],
        confirmOverwrite: async () => true,
        saveWorldbook: async (name) => { calls.push(name); return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.deepEqual(calls, ['Keep']);
    assert.equal(overwritten.results[0].status, 'overwritten');

    const skipped = await importWorldbooksSequentially([file('Keep.json', book('Keep'))], {
        policy: 'skip', existingNames: ['Keep'],
        saveWorldbook: async () => assert.fail('skip policy must not write'),
        yieldBetween: false,
    });
    assert.equal(skipped.results[0].status, 'skipped');
});

test('batch overwrite preview confirms once for all name collisions and cancellation writes nothing', async () => {
    const files = [file('One.json', book('Shared')), file('Two.json', book('Shared')), file('Other.json', book('Other'))];
    const conflicts = await collectBatchOverwriteConflicts(files, ['Shared']);
    assert.deepEqual(conflicts, [
        { targetName: 'Shared', filename: 'One.json', incomingName: 'Shared' },
        { targetName: 'Shared', filename: 'Two.json', incomingName: 'Shared' },
    ]);

    let confirmationCalls = 0;
    const writes = [];
    const accepted = await importWorldbooksSequentially(files, {
        policy: 'overwrite', existingNames: ['Shared'],
        confirmBatchOverwrite: async (items) => { confirmationCalls += 1; assert.equal(items.length, 2); return true; },
        saveWorldbook: async (name) => { writes.push(name); return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.equal(confirmationCalls, 1, 'the aggregate callback runs once before the serial write loop');
    assert.deepEqual(writes, ['Shared', 'Shared', 'Other']);
    assert.deepEqual(accepted.results.map(item => item.status), ['overwritten', 'overwritten', 'imported']);

    confirmationCalls = 0;
    writes.length = 0;
    const cancelled = await importWorldbooksSequentially(files, {
        policy: 'overwrite', existingNames: ['Shared'],
        confirmBatchOverwrite: async (items) => { confirmationCalls += 1; assert.equal(items.length, 2); return false; },
        saveWorldbook: async (name) => { writes.push(name); return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.equal(cancelled.cancelled, true);
    assert.equal(confirmationCalls, 1);
    assert.deepEqual(writes, [], 'declining the summary aborts the entire batch before any file is written');
});

test('batch import checks a concurrent conflict before writing and keeps confirmed overwrite scoped', async () => {
    const attempted = [];
    const renamed = await importWorldbooksSequentially([file('Race.json', book('Race'))], {
        policy: 'rename',
        existingNames: [],
        saveWorldbook: async (name, _payload, options) => {
            attempted.push([name, options]);
            return attempted.length === 1
                ? { ok: false, conflict: true, conflictName: 'Race', error: 'collision' }
                : { ok: true, name };
        },
        yieldBetween: false,
    });
    assert.deepEqual(attempted.map(([name]) => name), ['Race', 'Race (1)']);
    assert.equal(attempted[0][1].batchConflictCheck, true);
    assert.equal(attempted[0][1].expectedExistingName, '');
    assert.equal(renamed.results[0].name, 'Race (1)');

    const overwriteOptions = [];
    await importWorldbooksSequentially([file('Known.json', book('Known'))], {
        policy: 'overwrite',
        existingNames: ['Known'],
        confirmOverwrite: async () => true,
        saveWorldbook: async (_name, _payload, options) => {
            overwriteOptions.push(options);
            return { ok: true, name: 'Known' };
        },
        yieldBetween: false,
    });
    assert.equal(overwriteOptions[0].expectedExistingName, 'Known');
});

test('host batch saver rechecks disk conflicts under the worldbook write lock', async (t) => {
    const directory = [];
    const writes = [];
    const context = {
        extensionSettings: { worldbook_organizer: {} },
        getWorldInfoNames: () => directory,
        saveWorldInfo: async (name, payload) => writes.push([name, payload]),
        updateWorldInfoList: async () => {},
    };
    const previousTavern = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => {
        if (previousTavern === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = previousTavern;
    });
    t.mock.method(globalThis, 'fetch', async (url) => {
        if (url !== '/api/worldinfo/list') throw new Error(`Unexpected endpoint: ${url}`);
        return Response.json(directory.map((file_id) => ({ file_id })));
    });

    directory.push('Conflict');
    const refused = await host.saveWorldbookFromImport('Conflict', book('Conflict'), {
        deferRefresh: true, batchConflictCheck: true,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.conflict, true);
    assert.equal(writes.length, 0);

    const allowed = await host.saveWorldbookFromImport('Conflict', book('replacement'), {
        deferRefresh: true, batchConflictCheck: true, expectedExistingName: 'Conflict',
    });
    assert.equal(allowed.ok, true);
    assert.equal(writes.length, 1);

    const stale = await host.saveWorldbookFromImport('Conflict', book('replacement'), {
        deferRefresh: true, batchConflictCheck: true, expectedExistingName: 'Other',
    });
    assert.equal(stale.ok, false);
    assert.match(stale.error, /状态发生变化/);
    assert.equal(writes.length, 1);
});

test('host import and create writes stop when both fresh directory sources fail', async (t) => {
    const writes = [];
    const context = {
        extensionSettings: { worldbook_organizer: {} },
        getWorldInfoNames: () => ['Stale', 'Embedded'],
        convertCharacterBook: (value) => value,
        saveWorldInfo: async (name, payload) => writes.push([name, payload]),
        updateWorldInfoList: async () => {},
    };
    const previousTavern = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => {
        if (previousTavern === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = previousTavern;
    });
    t.mock.method(globalThis, 'fetch', async (url) => {
        if (url !== '/api/worldinfo/list' && url !== '/api/settings/get') throw new Error(`Unexpected endpoint: ${url}`);
        return new Response('', { status: 503 });
    });

    const imported = await host.saveWorldbookFromImport('Stale', book('Stale'), { deferRefresh: true });
    assert.equal(imported.ok, false);
    assert.match(imported.error, /无法核对最新世界书目录/);
    const created = await host.createEmptyWorldbookDirect('New Book');
    assert.equal(created.ok, false);
    assert.match(created.error, /无法核对最新世界书目录/);
    const embedded = await host.ensureEmbeddedWorldbookSaved('Embedded', { entries: { 0: { uid: 0 } } });
    assert.equal(embedded.status, 'failed');
    assert.match(embedded.error, /无法核对最新世界书目录/);
    assert.deepEqual(writes, [], 'stale host memory never authorizes a worldbook write');
});

test('overwrite requires an exact unique target and export preserves real empty books', async (t) => {
    const writes = [];
    const context = {
        extensionSettings: { worldbook_organizer: {} },
        getWorldInfoNames: () => ['Book', 'book'],
        saveWorldInfo: async (name) => writes.push(name),
        updateWorldInfoList: async () => {},
    };
    const previousTavern = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => {
        if (previousTavern === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = previousTavern;
    });
    t.mock.method(globalThis, 'fetch', async (url) => {
        if (url !== '/api/worldinfo/list') throw new Error(`Unexpected endpoint: ${url}`);
        return Response.json([{ file_id: 'Book' }, { file_id: 'book' }]);
    });
    const ambiguous = await host.saveWorldbookFromImport('Book', book('replacement'), {
        deferRefresh: true, batchConflictCheck: true, expectedExistingName: 'Book',
    });
    assert.equal(ambiguous.ok, false);
    assert.match(ambiguous.error, /状态发生变化/);
    assert.deepEqual(writes, []);

    let loads = 0;
    const rejected = await exportWorldbooksSequentially(['Book'], {
        existingNames: ['Book', 'book'],
        loadWorldbook: async () => { loads += 1; return { entries: {} }; },
        yieldBetween: false,
    });
    assert.equal(loads, 0, 'an ambiguous case-folded identifier is rejected before loading');
    assert.match(rejected.failed[0].error, /标识已变化、不唯一/);

    const empty = await exportWorldbooksSequentially(['Empty'], {
        existingNames: ['Empty'],
        loadWorldbook: async () => ({ entries: {} }),
        yieldBetween: false,
    });
    assert.equal(empty.blob.type, 'application/json');
    assert.deepEqual(JSON.parse(await empty.blob.text()).entries, {}, 'a genuinely empty book remains exportable');
});

test('reserved device names are rejected on import and sanitized on export', () => {
    for (const name of ['CON', 'nul.txt', 'COM1', 'LPT³']) {
        assert.equal(validateWorldbookFileName(name).ok, false, `${name} is reserved on Windows`);
    }
    for (const name of ['CON', 'nul.txt', 'COM1', 'LPT³']) {
        assert.doesNotMatch(sanitizeExportFilename(name), /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i);
    }
});

test('oversized export is rejected before JSON.stringify creates the output string', async (t) => {
    const originalStringify = JSON.stringify;
    let stringifyCalls = 0;
    JSON.stringify = function countedStringify(...args) {
        stringifyCalls += 1;
        return originalStringify.apply(this, args);
    };
    t.after(() => { JSON.stringify = originalStringify; });
    const result = await exportWorldbooksSequentially(['Large'], {
        loadWorldbook: async () => book('Large', { 0: { uid: 0, content: 'x'.repeat(4096) } }),
        limits: { maxFiles: 1, maxFileBytes: 256, maxTotalBytes: 256, maxZipBytes: 512 },
        yieldBetween: false,
    });
    assert.equal(result.blob, null);
    assert.match(result.failed[0].error, /导出文件超过上限/);
    assert.equal(stringifyCalls, 0, 'the bounded estimator rejects before allocating the serialized JSON');
});

test('batch import assigns groups and reports independent parse/save failures', async () => {
    const assignments = [];
    const result = await importWorldbooksSequentially([
        file('Grouped.json', book('Grouped')),
        file('Invalid.json', '{'),
        file('Rejected.json', book('Rejected')),
    ], {
        policy: 'rename',
        groupId: 'group-a',
        existingNames: [],
        saveWorldbook: async (name) => name === 'Rejected' ? { ok: false, error: '宿主保存失败' } : { ok: true, name },
        assignGroup: (name, groupId) => assignments.push([name, groupId]),
        yieldBetween: false,
    });
    assert.deepEqual(assignments, [['Grouped', 'group-a']]);
    assert.deepEqual(result.summary, { success: 1, skipped: 0, renamed: 0, failed: 2 });
    assert.match(result.results[1].reason, /JSON|Unexpected/i);
    assert.match(result.results[2].reason, /宿主保存失败/);
});

test('single export is JSON and multi export is a STORE ZIP with valid CRC32 records', async () => {
    const payloads = new Map([['one', book('one')], ['two', book('two')]]);
    const loadWorldbook = async (name) => payloads.get(name);
    const single = await exportWorldbooksSequentially(['one'], { loadWorldbook, yieldBetween: false });
    assert.equal(single.filename, 'one.json');
    assert.equal(single.blob.type, 'application/json');
    assert.equal(JSON.parse(await single.blob.text()).name, 'one');

    const multi = await exportWorldbooksSequentially(['one', 'two'], { loadWorldbook, yieldBetween: false, compress: false });
    assert.equal(multi.filename, 'worldbooks.zip');
    assert.equal(multi.blob.type, 'application/zip');
    assert.equal(multi.exported[0].data, undefined, 'returned export summary releases retained entry buffers');
    const bytes = new Uint8Array(await multi.blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    let offset = 0;
    let localCount = 0;
    while (view.getUint32(offset, true) === 0x04034b50) {
        const crc = view.getUint32(offset + 14, true);
        const size = view.getUint32(offset + 18, true);
        const nameLength = view.getUint16(offset + 26, true);
        const extraLength = view.getUint16(offset + 28, true);
        const dataStart = offset + 30 + nameLength + extraLength;
        const entryBytes = bytes.slice(dataStart, dataStart + size);
        assert.equal(view.getUint16(offset + 8, true), 0, 'compress: false uses STORE without compression');
        assert.equal(view.getUint16(offset + 12, true), 33, 'ZIP local records use a valid DOS date');
        assert.equal(crc32(entryBytes), crc);
        localCount += 1;
        offset = dataStart + size;
    }
    assert.equal(localCount, 2);
    assert.equal(view.getUint32(offset, true), 0x02014b50);
    assert.equal(view.getUint16(offset + 14, true), 33, 'ZIP central records use a valid DOS date');
    assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50);
    assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('export filenames clean invalid characters and avoid collisions after cleaning', () => {
    const used = new Set();
    assert.equal(sanitizeExportFilename('A/B', used), 'A_B.json');
    assert.equal(sanitizeExportFilename('A?B', used), 'A_B (1).json');
    assert.deepEqual([...used], ['A_B.json', 'A_B (1).json']);
});

test('multi export reports failures and enforces the ZIP total-size limit', async () => {
    const result = await exportWorldbooksSequentially(['good', 'missing'], {
        loadWorldbook: async (name) => name === 'good' ? book('good') : null,
        yieldBetween: false,
    });
    assert.ok(result.blob);
    assert.equal(result.exported.length, 1);
    assert.equal(result.failed.length, 1);
    const oversized = await exportWorldbooksSequentially(['good'], {
        loadWorldbook: async () => book('good'),
        limits: { maxFiles: 1, maxFileBytes: 1, maxTotalBytes: 1, maxZipBytes: 1 },
        yieldBetween: false,
    });
    assert.equal(oversized.blob, null);
    assert.match(oversized.error, /超过上限/);
});

test('export treats an unavailable directory as unavailable and rejects an empty Tauri response', async () => {
    let loads = 0;
    const unavailable = await exportWorldbooksSequentially(['Missing'], {
        existingNames: null,
        loadWorldbook: async () => { loads += 1; return book('Missing'); },
        yieldBetween: false,
    });
    assert.equal(loads, 0, 'no worldbook read runs while the directory itself is unavailable');
    assert.equal(unavailable.blob, null);
    assert.match(unavailable.error, /无法取得世界书目录/);
    assert.match(unavailable.failed[0].error, /无法取得世界书目录/);
    assert.doesNotMatch(unavailable.error, /文件已不在当前目录/);

    const emptyTauriResponse = await exportWorldbooksSequentially(['Missing'], {
        existingNames: ['Missing'],
        loadWorldbook: async () => ({}),
        yieldBetween: false,
    });
    assert.equal(emptyTauriResponse.blob, null);
    assert.match(emptyTauriResponse.failed[0].error, /有效的 entries/);
});

test('low-memory import and export budgets stay separate and page lifecycle revokes download URLs', async (t) => {
    assert.equal(getBatchExportLimits(true).maxFiles, 30);
    assert.notEqual(getBatchExportLimits(true).maxZipBytes, getBatchIoLimits(true).maxZipBytes);
    assert.equal(getBatchIoLimits(true).maxZipBytes, 6 * 1024 * 1024);
    assert.ok(getBatchIoLimits(true).maxZipBytes < getBatchIoLimits(false).maxZipBytes);

    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const handlers = new Map();
    globalThis.window = {
        addEventListener: (type, handler) => handlers.set(type, handler),
        removeEventListener: (type, handler) => {
            if (handlers.get(type) === handler) handlers.delete(type);
        },
    };
    const revoked = [];
    t.mock.method(URL, 'revokeObjectURL', (url) => revoked.push(url));
    t.after(() => {
        cleanupBatchWorldbookExportUrls();
        if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
        else delete globalThis.window;
    });

    scheduleBatchWorldbookExportUrlCleanup('blob:wbo-test', 30_000);
    assert.equal(typeof handlers.get('pagehide'), 'function');
    assert.equal(typeof handlers.get('unload'), 'function');
    handlers.get('pagehide')();
    await new Promise((resolve) => setTimeout(resolve, 35));
    assert.deepEqual(revoked, ['blob:wbo-test'], 'pagehide revokes once and cancels its delayed timer');
    assert.equal(handlers.size, 0, 'both lifecycle listeners are removed after cleanup');
});

test('batch export exception releases exporting lock and re-enables close', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const previousFetch = globalThis.fetch;
    const previousTavern = globalThis.SillyTavern;
    let releaseDirectory;
    const directoryGate = new Promise((resolve) => { releaseDirectory = resolve; });
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({}) }) };
    globalThis.fetch = async (url) => {
        const path = String(url);
        if (path.includes('/api/worldinfo/list')) {
            await directoryGate;
            return { ok: true, json: async () => [{ file_id: 'Book' }] };
        }
        if (path.includes('/api/worldinfo/get')) return { ok: true, json: async () => book('Book') };
        throw new Error(`Unexpected request: ${path}`);
    };

    try {
        const pending = exportBatchWorldbooks(['Book'], { lowMemory: true });
        const overlay = dom.doc.querySelector('.wbo-batch-io-modal')?.closest('.wbo-submodal-overlay');
        const progress = overlay?.querySelector('[data-batch-export-progress]');
        const close = overlay?.querySelector('.wbo-modal-close');
        assert.ok(overlay && progress && close);
        let progressText = progress.textContent;
        let injectOnce = true;
        Object.defineProperty(progress, 'textContent', {
            configurable: true,
            get: () => progressText,
            set: (value) => {
                if (injectOnce) {
                    injectOnce = false;
                    throw new Error('injected progress update failure');
                }
                progressText = String(value ?? '');
            },
        });
        releaseDirectory();

        const result = await pending;
        assert.match(result.error, /injected progress update failure/);
        assert.equal(close.disabled, false);
        close.click();
        assert.equal(overlay.isConnected, false, 'the export modal is closable after an unexpected failure');
    } finally {
        releaseDirectory();
        globalThis.fetch = previousFetch;
        globalThis.SillyTavern = previousTavern;
        dom.restore();
    }
});

test('buildStoredZip handles empty and malformed input safely', () => {
    assert.throws(() => buildStoredZip([]), /没有可导出/);
    assert.throws(() => buildStoredZip([{ filename: 'x.json', data: 'abc' }], { maxBytes: 1 }), /超过上限/);
});

test('P0-5: rename policy retries up to 8 times on conflict and merges directoryNames into reserved', async () => {
    const attempts = [];
    const result = await importWorldbooksSequentially([file('Conflict.json', book('Conflict'))], {
        policy: 'rename',
        existingNames: ['Conflict'],
        saveWorldbook: async (name) => {
            attempts.push(name);
            if (attempts.length === 1) {
                return { ok: false, conflict: true, conflictName: name, directoryNames: ['Conflict', 'Conflict (1)', 'Conflict (2)'] };
            }
            if (attempts.length === 2) {
                return { ok: false, conflict: true, conflictName: name, directoryNames: ['Conflict (3)', 'Conflict (4)'] };
            }
            if (attempts.length === 3) {
                return { ok: false, conflict: true, conflictName: name, directoryNames: ['Conflict (5)'] };
            }
            return { ok: true, name };
        },
        yieldBetween: false,
    });
    assert.deepEqual(attempts, ['Conflict (1)', 'Conflict (3)', 'Conflict (5)', 'Conflict (6)']);
    assert.equal(result.summary.success, 1);
    assert.equal(result.summary.renamed, 1);
    assert.equal(result.results[0].name, 'Conflict (6)');

    let capAttempts = 0;
    const capped = await importWorldbooksSequentially([file('Loop.json', book('Loop'))], {
        policy: 'rename',
        existingNames: ['Loop'],
        saveWorldbook: async (name) => {
            capAttempts += 1;
            return { ok: false, conflict: true, conflictName: name, directoryNames: [name] };
        },
        yieldBetween: false,
    });
    assert.equal(capAttempts, 9, '1 initial attempt + 8 conflict retries');
    assert.equal(capped.summary.failed, 1);
});

test('splitVolumes writes real blob.size to every volume bytes and never reports 0 B', async () => {
    const big = (label) => ({
        entries: {
            0: { uid: 0, key: [label], comment: label, content: label.repeat(600) },
        },
    });
    const result = await exportWorldbooksSequentially(['VolA', 'VolB', 'VolC'], {
        loadWorldbook: async (name) => big(name),
        limits: { maxFiles: 10, maxFileBytes: 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024, maxZipBytes: 4000 },
        splitVolumes: true,
        compress: false,
        yieldBetween: false,
    });
    assert.ok(Array.isArray(result.volumes) && result.volumes.length >= 2, 'should split into multiple volumes');
    for (const vol of result.volumes) {
        assert.ok(vol.blob && vol.blob.size > 0, 'each volume blob must be non-empty');
        assert.equal(vol.bytes, vol.blob.size, 'volume bytes must equal actual blob.size');
    }
});

test('exportBatchWorldbooks renders collapsible details (collapsed on all-success, expanded on failure)', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const previousFetch = globalThis.fetch;
    const previousTavern = globalThis.SillyTavern;
    const previousCreateObjectURL = URL.createObjectURL;
    const previousRevokeObjectURL = URL.revokeObjectURL;
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({}) }) };
    URL.createObjectURL = () => 'blob:mock-url';
    URL.revokeObjectURL = () => {};

    try {
        // Case 1: all succeed -> details collapsed
        globalThis.fetch = async (url) => {
            const path = String(url);
            if (path.includes('/api/worldinfo/list')) return { ok: true, json: async () => [{ file_id: 'BookA' }, { file_id: 'BookB' }] };
            if (path.includes('/api/worldinfo/get')) return { ok: true, json: async () => book('Book') };
            throw new Error(`Unexpected request: ${path}`);
        };
        const okDialog = await exportBatchWorldbooks(['BookA', 'BookB'], { lowMemory: true });
        const okRes = await okDialog.runNext();
        assert.equal(okRes.failed.length, 0);
        const modal1 = dom.doc.querySelector('.wbo-batch-io-modal');
        const details1 = modal1?.querySelector('[data-batch-export-details]');
        const summary1 = modal1?.querySelector('[data-batch-export-details-summary]');
        assert.ok(details1 && summary1);
        assert.equal(details1.hidden, false);
        assert.equal(details1.open, false, 'details should be collapsed by default when all succeed');
        assert.match(summary1.textContent, /查看 2 条导出明细/);
        modal1?.querySelector('.wbo-modal-close')?.click();

        // Case 2: partial failure -> details expanded
        globalThis.fetch = async (url, opts) => {
            const path = String(url);
            if (path.includes('/api/worldinfo/list')) return { ok: true, json: async () => [{ file_id: 'BookA' }, { file_id: 'BookFail' }] };
            if (path.includes('/api/worldinfo/get')) {
                const body = JSON.parse(String(opts?.body || '{}'));
                if (body.name === 'BookFail') return { ok: false, status: 500, json: async () => ({}) };
                return { ok: true, json: async () => book('BookA') };
            }
            throw new Error(`Unexpected request: ${path}`);
        };
        const failDialog = await exportBatchWorldbooks(['BookA', 'BookFail'], { lowMemory: true });
        const failRes = await failDialog.runNext();
        assert.equal(failRes.failed.length, 2);
        assert.equal(failRes.incomplete, true); assert.equal(failRes.blob, null);
        assert.equal(failRes.missingCount, 2);
        const modal2 = dom.doc.querySelector('.wbo-batch-io-modal');
        const details2 = modal2?.querySelector('[data-batch-export-details]');
        const summary2 = modal2?.querySelector('[data-batch-export-details-summary]');
        assert.ok(details2 && summary2);
        assert.equal(details2.hidden, false);
        assert.equal(details2.open, true, 'details should be expanded by default when any item fails');
        assert.match(summary2.textContent, /含 2 条失败/);
        modal2?.querySelector('.wbo-modal-close')?.click();
    } finally {
        globalThis.fetch = previousFetch;
        globalThis.SillyTavern = previousTavern;
        URL.createObjectURL = previousCreateObjectURL;
        URL.revokeObjectURL = previousRevokeObjectURL;
        dom.restore();
    }
});

test('DEFLATE compression shrinks repetitive worldbooks into 1 volume and round-trips valid ZIP records', async () => {
    const big = (label) => ({
        name: label,
        entries: {
            0: { uid: 0, key: [label], comment: label, content: `${label} 世界书正文内容 `.repeat(400) },
        },
    });
    const result = await exportWorldbooksSequentially(['Book1', 'Book2', 'Book3', 'Book4'], {
        loadWorldbook: async (name) => big(name),
        limits: { maxFiles: 10, maxFileBytes: 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024, maxZipBytes: 8000 },
        splitVolumes: true,
        compress: true,
        yieldBetween: false,
    });
    assert.equal(result.volumes.length, 1, 'DEFLATE packs ~40KB raw JSON into 1 compact volume');
    assert.ok(result.blob.size < 4000, `compressed ZIP (${result.blob.size} B) should be much smaller than raw JSON`);
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    let offset = 0;
    let decodedCount = 0;
    while (view.getUint32(offset, true) === 0x04034b50) {
        const method = view.getUint16(offset + 8, true);
        const crc = view.getUint32(offset + 14, true);
        const compSize = view.getUint32(offset + 18, true);
        const rawSize = view.getUint32(offset + 22, true);
        const nameLen = view.getUint16(offset + 26, true);
        const extraLen = view.getUint16(offset + 28, true);
        const dataStart = offset + 30 + nameLen + extraLen;
        const compBytes = bytes.slice(dataStart, dataStart + compSize);
        assert.equal(method, 8, 'large repetitive entries should use DEFLATE (method 8)');
        const inflated = new Uint8Array(await new Response(new Blob([compBytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
        assert.equal(inflated.byteLength, rawSize);
        assert.equal(crc32(inflated), crc);
        assert.ok(JSON.parse(new TextDecoder().decode(inflated)).entries);
        decodedCount += 1;
        offset = dataStart + compSize;
    }
    assert.equal(decodedCount, 4);
});

test('mobile export uses native File share sheet with real filenames instead of blob UUIDs', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const previousFetch = globalThis.fetch;
    const previousTavern = globalThis.SillyTavern;
    const previousNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const sharedBatches = [];
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
            canShare: ({ files }) => Array.isArray(files) && files.length > 0 && files.every((f) => f instanceof File),
            share: async ({ files }) => { sharedBatches.push(files.map((f) => f.name)); },
        },
    });
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({}) }) };
    globalThis.fetch = async (url) => {
        const path = String(url);
        if (path.includes('/api/worldinfo/list')) return { ok: true, json: async () => [{ file_id: 'BookA' }, { file_id: 'BookB' }] };
        if (path.includes('/api/worldinfo/get')) return { ok: true, json: async () => book('Book') };
        throw new Error(`Unexpected request: ${path}`);
    };
    try {
        const dialog = await exportBatchWorldbooks(['BookA', 'BookB'], { lowMemory: true });
        await dialog.runNext();
        const modal = dom.doc.querySelector('.wbo-batch-io-modal');
        const shareBtn = modal?.querySelector('[data-save-volume]');
        assert.ok(shareBtn, 'mobile export renders primary save button');
        shareBtn.click();
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.deepEqual(sharedBatches, [['worldbooks.zip']], 'shares real File.name rather than blob UUID');
        modal?.querySelector('.wbo-modal-close')?.click();
    } finally {
        globalThis.fetch = previousFetch;
        globalThis.SillyTavern = previousTavern;
        if (previousNav) Object.defineProperty(globalThis, 'navigator', previousNav);
        else delete globalThis.navigator;
        dom.restore();
    }
});

test('safe export slices names only and releases the previous batch before any next read', async () => {
    const names = Array.from({ length: 215 }, (_, i) => `Book${i}`);
    assert.deepEqual(sliceWorldbookExportBatches(names, 30).map(b => b.length), [30,30,30,30,30,30,30,5]);
    // 215 / 30 = 8 batches; the UI derives the count rather than using example numbers.
    assert.deepEqual(sliceWorldbookExportBatches(names, 50).map(b => b.length), [50,50,50,50,15]);
    assert.equal(sliceWorldbookExportBatches([' A ', 'A', '', 'B']).flat().join(','), 'A,B');
    const reads = [];
    let releases = 0, previous;
    const session = createWorldbookExportSession(names, {
        batchSize: 30, compact: true, cleanupUrls: () => { releases++; },
        exportBatch: async (batch, options) => {
            if (previous) {
                assert.equal(previous.blob, null);
                assert.equal(previous.volumes.length, 0);
            }
            assert.equal(releases, reads.length + 1);
            assert.equal(options.compact, true);
            reads.push(batch.slice());
            const blob = new Blob(['zip']);
            return { blob, filename: 'worldbooks.zip', volumes: [{ blob, filename: 'worldbooks.zip' }], exported: [], failed: [] };
        },
    });
    assert.equal(reads.length, 0, 'constructing a session never fetches books');
    previous = await session.next();
    assert.equal(previous.filename, 'worldbooks-batch1of8.zip');
    assert.equal(reads.flat().length, 30);
    const oldVolume = previous.volumes[0];
    const current = await session.next();
    assert.equal(oldVolume.blob, null);
    assert.equal(reads.flat().length, 60);
    assert.equal(current.filename, 'worldbooks-batch2of8.zip');
    session.dispose();
    assert.equal(current.blob, null);
    assert.equal(current.volumes.length, 0);
    assert.equal(await session.next(), null);
});

test('batch session blocks concurrent next and releases a late result after forced close', async () => {
    let finish, reads = 0;
    const session = createWorldbookExportSession(['A','B'], { exportBatch: () => {
        reads++;
        return new Promise(resolve => { finish = resolve; });
    } });
    const pending = session.next();
    assert.equal(await session.next(), null);
    assert.equal(reads, 1);
    session.dispose();
    const blob = new Blob(['bytes']);
    const late = { blob, volumes: [{ blob }] };
    finish(late);
    assert.equal(await pending, null);
    assert.equal(late.blob, null);
    assert.deepEqual(late.volumes, []);
});

test('compact JSON is import-compatible and budgets actual compact UTF-8 bytes before serialization', async () => {
    const payload = book('中文😀', { array: [null, '\n"\\', true, { deep: 'x' }] });
    const expected = JSON.stringify(payload);
    const bytes = Buffer.byteLength(expected);
    assert.equal(serializeWorldbookJson(payload, { compact: true, maxBytes: bytes }), expected);
    assert.throws(() => serializeWorldbookJson(payload, { compact: true, maxBytes: bytes - 1 }), /上限/);
    assert.throws(() => serializeWorldbookJson(payload, { maxBytes: bytes }), /上限/);
    const result = await exportWorldbooksSequentially(['A'], { loadWorldbook: async () => payload, compact: true, yieldBetween: false });
    assert.equal(result.filename, 'A.json');
    assert.equal(await result.blob.text(), expected);
    assert.deepEqual(JSON.parse(await result.blob.text()), payload);
});

test('export yields an extra 20ms every 15 books, only when yielding is enabled', async t => {
    const delays = [];
    t.mock.method(globalThis, 'setTimeout', (fn, ms) => { delays.push(ms); queueMicrotask(fn); });
    const names = Array.from({length: 31}, (_, i) => `B${i}`);
    const options = { loadWorldbook: async () => book('A'), compact: true, compress: false };
    await exportWorldbooksSequentially(names, options);
    assert.equal(delays.filter(ms => ms === 20).length, 2);
    delays.length = 0;
    await exportWorldbooksSequentially(names, { ...options, yieldBetween: false });
    assert.deepEqual(delays, []);
});

test('mobile export config defers reads, warns on all mode and retains only the active batch', async t => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const names = Array.from({length: 65}, (_, i) => `B${i}`);
    const reads = [], revoked = [];
    const previousTavern = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({}) }) };
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (String(url).includes('/list')) return { ok: true, json: async () => names.map(file_id => ({ file_id })) };
        const name = JSON.parse(options.body).name;
        reads.push(name);
        return { ok: true, json: async () => book(name) };
    });
    t.mock.method(URL, 'createObjectURL', () => 'blob:previous-batch');
    t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url));
    try {
        const dialog = await exportBatchWorldbooks(names, { lowMemory: true });
        const {modal} = dialog;
        const single = modal.querySelector('[data-export-mode="single"]');
        const safe = modal.querySelector('[data-export-mode="safe"]');
        const volume = modal.querySelector('[data-export-mode="volume"]');
        const compact = modal.querySelector('[data-export-compact]');
        assert.equal(reads.length, 0);
        assert.equal(safe.checked, true);
        assert.equal(compact.checked, false);
        assert.equal(modal.querySelector('[data-batch-export-progress]').hidden, true);
        assert.equal(modal.querySelector('[data-export-batch-row]').hidden, false);
        assert.equal(modal.querySelector('[data-export-volume-row]').hidden, true);
        assert.equal(modal.querySelector('[data-export-batch-size]').value, '30');
        safe.checked = false; single.checked = true;
        single.dispatchEvent(new Event('change', {bubbles: true}));
        assert.equal(modal.querySelector('[data-export-risk]').hidden, false);
        assert.equal(modal.querySelector('[data-export-batch-row]').hidden, true);
        assert.equal(modal.querySelector('[data-export-volume-row]').hidden, true);
        single.checked = false; volume.checked = true;
        volume.dispatchEvent(new Event('change', {bubbles: true}));
        assert.equal(modal.querySelector('[data-export-risk]').hidden, false);
        assert.equal(modal.querySelector('[data-export-volume-row]').hidden, false);
        volume.checked = false; safe.checked = true;
        safe.dispatchEvent(new Event('change', {bubbles: true}));
        assert.equal(modal.querySelector('[data-export-risk]').hidden, true);
        const first = await dialog.runNext();
        assert.equal(reads.length, 30);
        assert.match(modal.querySelector('[data-batch-export-start]').textContent, /第 2 \/ 3 批/);
        modal.querySelector('[data-save-volume]').click();
        await new Promise(resolve => setTimeout(resolve, 10));
        const second = await dialog.runNext();
        assert.deepEqual(revoked, ['blob:previous-batch']);
        assert.equal(first.blob, null);
        assert.equal(first.volumes.length, 0);
        assert.equal(reads.length, 60);
        modal.querySelector('.wbo-modal-close').click();
        assert.equal(second.blob, null);
        assert.equal(second.volumes.length, 0);
    } finally {
        cleanupBatchWorldbookExportUrls();
        globalThis.SillyTavern = previousTavern;
        dom.restore();
    }
});

test('native share uses bytes and a filename title; failures are visible, logged and never auto-downloaded', async t => {
    const { shareFiles } = await import('../src/download-url.js');
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const attempts = [], warnings = [];
    const NativeFile = globalThis.File;
    t.mock.method(globalThis, 'File', class extends NativeFile {
        constructor(parts, name, options) {
            assert.ok(parts[0] instanceof Blob, 'native share wraps Blob directly without double-copying via arrayBuffer');
            super(parts, name, options);
        }
    });
    const nav = { share: async args => { attempts.push(args); } };
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: nav });
    t.mock.method(console, 'warn', (...args) => warnings.push(args));
    try {
        await shareFiles([{ filename: 'worldbooks-batch1of7.zip', blob: new Blob([new Uint8Array([80,75,1])], {type:'application/zip'}) }]);
        assert.equal(attempts[0].title, 'worldbooks-batch1of7.zip');
        assert.equal(attempts[0].files[0].name, attempts[0].title);
        assert.deepEqual([...new Uint8Array(await attempts[0].files[0].arrayBuffer())], [80,75,1]);
        nav.share = async () => { throw new DOMException('share blocked', 'NotAllowedError'); };
        const failed = await shareFiles([{filename:'a.zip',blob:new Blob(['a'])}]);
        assert.equal(failed.notAllowed, true);
        assert.equal(warnings[0][1].name, 'NotAllowedError');
        assert.equal(warnings[0][1].message, 'share blocked');
        nav.share = async () => { throw new DOMException('cancelled', 'AbortError'); };
        assert.equal((await shareFiles([{blob:new Blob(['b'])}])).cancelled, true);
        assert.equal(warnings.length, 1, 'user cancellation is quiet');
    } finally {
        if (previous) Object.defineProperty(globalThis, 'navigator', previous); else delete globalThis.navigator;
    }
});

test('desktop export defaults to single ZIP with no iOS warning, left Close / right Start, and omits 1/1 batch text', async t => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const names = Array.from({ length: 45 }, (_, i) => `D${i}`);
    const previousTavern = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({}) }) };
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (String(url).includes('/list')) return { ok: true, json: async () => names.map(file_id => ({ file_id })) };
        const name = JSON.parse(options.body).name;
        return { ok: true, json: async () => book(name) };
    });
    try {
        const dialog = await exportBatchWorldbooks(names, { lowMemory: false });
        const { modal } = dialog;
        assert.equal(modal.querySelector('[data-export-mode="single"]').checked, true);
        assert.equal(modal.querySelector('[data-export-risk]').hidden, true, 'desktop never shows mobile iOS warning');
        assert.equal(modal.querySelector('[data-batch-export-progress]').hidden, true);
        const footerBtns = [...modal.querySelectorAll('.wbo-modal-footer button')];
        assert.equal(footerBtns.length, 1, 'Redundant bottom close button is removed; top-right close handles dismissal');
        assert.equal(footerBtns[0].hasAttribute('data-batch-export-start'), true, 'Start button is the sole footer action');
        assert.equal(modal.querySelector('.wbo-modal-footer').classList.contains('is-single-action'), true, 'Single-action footer class is synced');
        await dialog.runNext();
        const progressText = modal.querySelector('[data-batch-export-progress]').textContent;
        assert.doesNotMatch(progressText, /第\s*1\s*\/\s*1\s*批/);
        assert.match(progressText, /已导出 45 本/);
        const volBtns = [...modal.querySelectorAll('.wbo-batch-io-volume-row button')];
        assert.equal(volBtns.length, 1, 'desktop volume card renders single compact download button');
        assert.equal(volBtns[0].textContent.trim(), '下载');
        modal.querySelector('.wbo-modal-close').click();
    } finally {
        cleanupBatchWorldbookExportUrls();
        globalThis.SillyTavern = previousTavern;
        dom.restore();
    }
});

test('export with includeGroupManifest writes manifest without inflating book count and restores groups on ZIP import', async () => {
    const books = {
        LoreA: book('LoreA'),
        LoreB: book('LoreB'),
        LooseC: book('LooseC'),
    };
    const exportSettings = {
        groups: [
            { id: 'grp_world', name: '世界观', color: '#4f7cff' },
            { id: 'grp_style', name: '文风设定', color: '#e06c75' },
            { id: 'grp_unused', name: '未用到分组', color: '#98c379' },
        ],
        assignments: {
            LoreA: 'grp_world',
            LoreB: 'grp_style',
            LooseC: 'grp_nonexistent',
        },
    };

    const exported = await exportWorldbooksSequentially(['LoreA', 'LoreB', 'LooseC'], {
        loadWorldbook: async (name) => books[name],
        yieldBetween: false,
        includeGroupManifest: true,
        groupMetadata: exportSettings,
    });
    assert.equal(exported.error, undefined);
    assert.equal(exported.exported.length, 3);
    assert.equal(exported.volumes[0].count, 3, 'manifest must not count as a worldbook');

    const dir = await readZipDirectory(exported.blob);
    assert.equal(dir.entries.length, 3);
    assert.equal(dir.manifestEntry?.basename, WBO_GROUPS_MANIFEST_FILENAME);
    const manifestBytes = await readZipEntryBytes(exported.blob, dir.manifestEntry);
    const manifest = parseWboGroupsManifest(manifestBytes);
    assert.equal(manifest.format, WBO_GROUPS_MANIFEST_FORMAT);
    assert.deepEqual(manifest.groups.map((g) => g.name), ['世界观', '文风设定']);
    assert.equal(manifest.books['LooseC.json'], undefined);

    const zipFile = new File([exported.blob], 'worldbooks.zip', { type: 'application/zip' });
    const targetSettings = {
        groups: [{ id: 'existing_world', name: ' 世界观 ', color: '#111111' }],
        assignments: {},
        sectionOrder: [],
    };
    const savedBooks = [];
    const imported = await importWorldbooksSequentially([zipFile], {
        policy: 'rename',
        existingNames: [],
        groupId: BATCH_IMPORT_RESTORE_GROUP_ID,
        saveWorldbook: async (name, payload) => { savedBooks.push({ name, payload }); return { ok: true, name }; },
        ensureManifestGroup: (mg) => {
            const existing = targetSettings.groups.find((g) => g.name.trim().toLowerCase() === mg.name.trim().toLowerCase());
            if (existing) return existing.id;
            const created = { id: `new_${targetSettings.groups.length}`, name: mg.name, color: mg.color };
            targetSettings.groups.push(created);
            return created.id;
        },
        assignGroup: (name, gid) => { targetSettings.assignments[name] = gid; },
        yieldBetween: false,
    });

    assert.equal(imported.summary.success, 3);
    assert.equal(imported.summary.failed, 0);
    assert.deepEqual(savedBooks.map((b) => b.name), ['LoreA', 'LoreB', 'LooseC']);
    assert.equal(targetSettings.assignments.LoreA, 'existing_world');
    const createdStyle = targetSettings.groups.find((g) => g.name === '文风设定');
    assert.ok(createdStyle);
    assert.equal(createdStyle.color, '#e06c75');
    assert.equal(targetSettings.assignments.LoreB, createdStyle.id);
    assert.equal(targetSettings.assignments.LooseC, undefined);
});

test('splitVolumes with includeGroupManifest embeds independent per-volume subset manifests', async () => {
    const big = (name, ch) => ({
        name,
        entries: { 0: { uid: 0, comment: name, content: ch.repeat(1800) } },
    });
    const books = {
        PartA: big('PartA', 'a'),
        PartB: big('PartB', 'b'),
    };
    const groupMetadata = {
        groups: [
            { id: 'ga', name: '分组A', color: '#3b82f6' },
            { id: 'gb', name: '分组B', color: '#10b981' },
        ],
        assignments: { PartA: 'ga', PartB: 'gb' },
    };

    const exported = await exportWorldbooksSequentially(['PartA', 'PartB'], {
        loadWorldbook: async (name) => books[name],
        compress: false,
        splitVolumes: true,
        includeGroupManifest: true,
        groupMetadata,
        limits: { maxFiles: 10, maxFileBytes: 10 * 1024, maxTotalBytes: 20 * 1024, maxZipBytes: 3200 },
        yieldBetween: false,
    });
    assert.equal(exported.volumes.length, 2);
    assert.equal(exported.volumes[0].count, 1);
    assert.equal(exported.volumes[1].count, 1);

    const dir0 = await readZipDirectory(exported.volumes[0].blob);
    const dir1 = await readZipDirectory(exported.volumes[1].blob);
    assert.ok(dir0.manifestEntry);
    assert.ok(dir1.manifestEntry);
    const m0 = parseWboGroupsManifest(await readZipEntryBytes(exported.volumes[0].blob, dir0.manifestEntry));
    const m1 = parseWboGroupsManifest(await readZipEntryBytes(exported.volumes[1].blob, dir1.manifestEntry));
    assert.deepEqual(m0.groups.map((g) => g.name), ['分组A']);
    assert.deepEqual(m1.groups.map((g) => g.name), ['分组B']);
});

test('plain external ZIP without manifest imports cleanly with rename, skip, and batch overwrite policies', async () => {
    const zipBytes = buildStoredZip([
        { filename: 'Alpha.json', data: JSON.stringify(book('Alpha')) },
        { filename: 'Beta.json', data: JSON.stringify(book('Beta')) },
    ]);
    const zipFile = new File([zipBytes], 'external.zip', { type: 'application/zip' });

    const inspection = await inspectBatchImportSources([zipFile]);
    assert.equal(inspection.hasGroupManifest, false);
    assert.equal(inspection.zipCount, 1);
    assert.equal(inspection.items.length, 2);

    const renamedWrites = [];
    const renameRes = await importWorldbooksSequentially([zipFile], {
        policy: 'rename',
        existingNames: ['Alpha'],
        saveWorldbook: async (name) => { renamedWrites.push(name); return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.equal(renameRes.summary.success, 2);
    assert.equal(renameRes.summary.renamed, 1);
    assert.deepEqual(renamedWrites, ['Alpha (1)', 'Beta']);

    const skipWrites = [];
    const skipRes = await importWorldbooksSequentially([zipFile], {
        policy: 'skip',
        existingNames: ['Alpha'],
        saveWorldbook: async (name) => { skipWrites.push(name); return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.equal(skipRes.summary.success, 1);
    assert.equal(skipRes.summary.skipped, 1);
    assert.deepEqual(skipWrites, ['Beta']);

    const overwriteWrites = [];
    let seenConflicts = [];
    const overwriteRes = await importWorldbooksSequentially([zipFile], {
        policy: 'overwrite',
        existingNames: ['Alpha'],
        confirmBatchOverwrite: async (conflicts) => { seenConflicts = conflicts; return true; },
        saveWorldbook: async (name) => { overwriteWrites.push(name); return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.equal(seenConflicts.length, 1);
    assert.equal(seenConflicts[0].targetName, 'Alpha');
    assert.equal(overwriteRes.summary.success, 2);
    assert.deepEqual(overwriteWrites, ['Alpha', 'Beta']);
});

test('openBatchWorldbookImportDialog auto-selects manifest restore option when ZIP has manifest, and panel accepts .zip', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const panel = await import('../src/panel-window.js');
    const settings = normalizeSettings({
        groups: [{ id: 'g_keep', name: '已有分组', color: '#4f7cff' }],
        assignments: { BookOne: 'g_keep' },
    });
    panel.bindPanelCallbacks({
        getState: () => ({ settings }),
        onMutation: async () => {},
    });
    try {
        const exportedWithManifest = await exportWorldbooksSequentially(['BookOne', 'BookTwo'], {
            loadWorldbook: async (name) => book(name),
            includeGroupManifest: true,
            groupMetadata: settings,
            yieldBetween: false,
        });
        const zipWithManifest = new File([exportedWithManifest.blob], 'with-groups.zip', { type: 'application/zip' });
        const dlg1 = await openBatchWorldbookImportDialog([zipWithManifest], { lowMemory: false });
        const rename = dlg1.modal.querySelector('[data-batch-import-policy] option[value="rename"]');
        assert.equal(rename.textContent, '自动编号重命名');
        assert.equal(rename.hasAttribute('selected'), true);
        const select1 = dlg1.modal.querySelector('[data-batch-import-group]');
        assert.equal(select1.value, BATCH_IMPORT_RESTORE_GROUP_ID);
        assert.match(select1.textContent || '', /按压缩包原分组还原/);
        panel.closeSubModal({ all: true, force: true });

        const plainZip = new File(
            [buildStoredZip([{ filename: 'Plain.json', data: JSON.stringify(book('Plain')) }])],
            'plain.zip',
            { type: 'application/zip' },
        );
        const dlg2 = await openBatchWorldbookImportDialog([plainZip], { lowMemory: false });
        const select2 = dlg2.modal.querySelector('[data-batch-import-group]');
        assert.equal(select2.value, '');
        assert.doesNotMatch(select2.textContent || '', /按压缩包原分组还原/);
        panel.closeSubModal({ all: true, force: true });

        const panelManagerSrc = readFileSync(new URL('../src/panel-manager.js', import.meta.url), 'utf8');
        assert.match(panelManagerSrc, /id="wbo-batch-import-input"[^>]*accept="\.json,\.zip,application\/json,application\/zip"/);
    } finally {
        panel.closeSubModal({ all: true, force: true });
        dom.restore();
    }
});

test('ZIP import with 25 books under lowMemory imports all 25 books without 16-book truncation while keeping per-file guard', async () => {
    const entries = Array.from({ length: 25 }, (_, i) => ({
        filename: `Book_${String(i + 1).padStart(2, '0')}.json`,
        data: JSON.stringify(book(`Book_${String(i + 1).padStart(2, '0')}`)),
    }));
    const zipBytes = buildStoredZip(entries);
    const zipFile = new File([zipBytes], 'many-books.zip', { type: 'application/zip' });
    const lowMemLimits = getBatchIoLimits(true);
    assert.equal(lowMemLimits.maxFiles, 16);

    const saved = [];
    const res = await importWorldbooksSequentially([zipFile], {
        policy: 'rename',
        limits: lowMemLimits,
        existingNames: [],
        saveWorldbook: async (name) => { saved.push(name); return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.equal(res.summary.success, 25);
    assert.equal(res.summary.skipped, 0);
    assert.equal(res.summary.failed, 0);
    assert.equal(saved.length, 25);

    // Per-file limit still blocks an oversized entry without truncating valid ones
    const withOversized = buildStoredZip([
        { filename: 'Small.json', data: JSON.stringify(book('Small')) },
        { filename: 'Huge.json', data: JSON.stringify({ name: 'Huge', entries: { 0: { uid: 0, content: 'x'.repeat(2000) } } }) },
    ]);
    const overRes = await importWorldbooksSequentially([new File([withOversized], 'mixed.zip', { type: 'application/zip' })], {
        policy: 'rename',
        limits: { maxFiles: 1, maxFileBytes: 512, maxTotalBytes: 512 },
        existingNames: [],
        saveWorldbook: async (name) => ({ ok: true, name }),
        yieldBetween: false,
    });
    assert.equal(overRes.summary.success, 1);
    assert.equal(overRes.summary.skipped, 1);
    assert.match(overRes.results[1].reason, /单文件上限/);
});

test('exportBatchWorldbooks scope switch defaults to excluding character books and toggles live to all books', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const panel = await import('../src/panel-window.js');
    const settings = normalizeSettings({});
    panel.bindPanelCallbacks({ getState: () => ({ settings }), onMutation: async () => {} });
    try {
        const generalBooks = Array.from({ length: 12 }, (_, i) => `Gen${i + 1}`);
        const charBooks = Array.from({ length: 40 }, (_, i) => `Char${i + 1}`);
        const allBooks = [...generalBooks, ...charBooks];

        const dlg = await exportBatchWorldbooks(allBooks, {
            lowMemory: true,
            title: '导出全部世界书',
            scopeOptions: { generalBooks, charBooks },
        });
        const scopeGroup = dlg.modal.querySelector('[data-export-scope-group]');
        const genBtn = dlg.modal.querySelector('[data-export-scope="general"]');
        const allBtn = dlg.modal.querySelector('[data-export-scope="all"]');
        const estimate = dlg.modal.querySelector('[data-export-estimate]');
        const risk = dlg.modal.querySelector('[data-export-risk]');

        assert.ok(scopeGroup);
        assert.equal(genBtn.classList.contains('is-active'), true);
        assert.equal(allBtn.classList.contains('is-active'), false);
        assert.match(estimate.textContent || '', /12/);
        assert.equal(risk.hidden, true, '12 general books on mobile should not show >30 risk warning');

        // Toggle to include character books (52 total on mobile -> shows risk warning)
        allBtn.click();
        assert.equal(allBtn.classList.contains('is-active'), true);
        assert.equal(genBtn.classList.contains('is-active'), false);
        assert.match(estimate.textContent || '', /52/);
        assert.equal(risk.hidden, false);
        panel.closeSubModal({ all: true, force: true });

        // When no character books exist, scope switch is not rendered
        const dlgNoChar = await exportBatchWorldbooks(generalBooks, {
            lowMemory: true,
            title: '导出全部世界书',
            scopeOptions: null,
        });
        assert.equal(dlgNoChar.modal.querySelector('[data-export-scope-group]'), null);
        panel.closeSubModal({ all: true, force: true });
    } finally {
        panel.closeSubModal({ all: true, force: true });
        dom.restore();
    }
});

test('import dialog uses concise summary card and collapsible details; start-batch-export uses spotlight without toast', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const panel = await import('../src/panel-window.js');
    const settings = normalizeSettings({});
    panel.bindPanelCallbacks({ getState: () => ({ settings }), onMutation: async () => {} });
    try {
        const zipFile = new File(
            [buildStoredZip([{ filename: 'Solo.json', data: JSON.stringify(book('Solo')) }])],
            'solo.zip',
            { type: 'application/zip' },
        );
        const dlg = await openBatchWorldbookImportDialog([zipFile], { lowMemory: true });
        const summary = dlg.modal.querySelector('[data-batch-import-summary]');
        const formCard = dlg.modal.querySelector('[data-batch-import-form]');
        const details = dlg.modal.querySelector('[data-batch-import-details]');
        assert.ok(summary);
        assert.ok(formCard);
        assert.ok(details);
        assert.doesNotMatch(dlg.modal.textContent || '', /上限：每批/);
        assert.doesNotMatch(dlg.modal.textContent || '', /当前按文件名预估/);
        panel.closeSubModal({ all: true, force: true });

        const pmSrc = readFileSync(new URL('../src/panel-manager.js', import.meta.url), 'utf8');
        assert.doesNotMatch(pmSrc, /已进入批量模式：勾选世界书后点底部/);
        assert.match(pmSrc, /is-export-spotlight/);
    } finally {
        panel.closeSubModal({ all: true, force: true });
        dom.restore();
    }
});

test('batch import undo deletes only newly created (imported/renamed) books and never deletes overwritten books', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const panel = await import('../src/panel-window.js');
    const settings = normalizeSettings({});
    let mutationCalls = 0;
    panel.bindPanelCallbacks({
        getState: () => ({ settings }),
        onMutation: async () => { mutationCalls += 1; },
    });
    try {
        const existingNames = ['ExistingBook'];
        const files = [
            new File([JSON.stringify(book('ExistingBook'))], 'ExistingBook.json', { type: 'application/json' }),
            new File([JSON.stringify(book('BrandNew'))], 'BrandNew.json', { type: 'application/json' }),
            new File([JSON.stringify(book('AnotherNew'))], 'AnotherNew.json', { type: 'application/json' }),
        ];
        const confirmMessages = [];
        const deletedCalls = [];
        let flushCalls = 0;

        // First: overwrite policy -> ExistingBook is overwritten, BrandNew is imported, AnotherNew is renamed by host
        const dlg = await openBatchWorldbookImportDialog(files, {
            lowMemory: true,
            fetchExistingNames: async () => [...existingNames],
            saveWorldbook: async (name, _payload, opts) => {
                if (opts?.expectedExistingName) return { ok: true, name: opts.expectedExistingName };
                if (name === 'AnotherNew') return { ok: true, name: 'AnotherNew (1)' };
                return { ok: true, name };
            },
            deleteWorldbooks: async (names) => {
                deletedCalls.push([...names]);
                return { deleted: [...names], failed: [] };
            },
            flushRefresh: async () => { flushCalls += 1; },
            confirmDialog: async (opts) => {
                confirmMessages.push(opts?.message || '');
                return true;
            },
            yieldBetween: false,
        });

        const policySelect = dlg.modal.querySelector('[data-batch-import-policy]');
        policySelect.value = 'overwrite';
        const startBtn = dlg.modal.querySelector('[data-batch-import-start]');
        const undoBtn = dlg.modal.querySelector('[data-batch-import-undo]');
        assert.equal(undoBtn.hidden, true);

        startBtn.click();
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(undoBtn.hidden, false, 'undo button appears when createdBooks.length > 0');
        assert.equal(confirmMessages.length, 1, 'overwrite batch confirmation was shown');

        undoBtn.click();
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(confirmMessages.length, 2, 'undo confirmation was shown');
        assert.match(confirmMessages[1], /本次覆盖写入的 1 本已有世界书不会被还原，仅删除新建的 2 本/);
        assert.deepEqual(deletedCalls, [['BrandNew', 'AnotherNew (1)']]);
        assert.equal(deletedCalls.flat().includes('ExistingBook'), false, 'overwritten existing book must never be deleted');
        assert.equal(undoBtn.hidden, true, 'undo button hides after completion');
        assert.equal(flushCalls, 2, 'flushRefresh runs once after import and once after undo');
        assert.equal(mutationCalls, 2, 'onMutation runs once after import and once after undo');
        panel.closeSubModal({ all: true, force: true });

        // Second: when ALL imported files are overwritten (0 newly created books), undo button stays hidden
        const overwriteOnlyDlg = await openBatchWorldbookImportDialog([
            new File([JSON.stringify(book('ExistingBook'))], 'ExistingBook.json', { type: 'application/json' }),
        ], {
            lowMemory: true,
            fetchExistingNames: async () => ['ExistingBook'],
            saveWorldbook: async (name) => ({ ok: true, name }),
            flushRefresh: async () => {},
            confirmDialog: async () => true,
            yieldBetween: false,
        });
        overwriteOnlyDlg.modal.querySelector('[data-batch-import-policy]').value = 'overwrite';
        overwriteOnlyDlg.modal.querySelector('[data-batch-import-start]').click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(overwriteOnlyDlg.modal.querySelector('[data-batch-import-undo]').hidden, true);
        panel.closeSubModal({ all: true, force: true });
    } finally {
        panel.closeSubModal({ all: true, force: true });
        dom.restore();
    }
});

test('batch import undo cleans only newly created empty groups and preserves pre-existing or non-empty groups', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const panel = await import('../src/panel-window.js');
    const settings = normalizeSettings({
        groups: [{ id: 'g_existing', name: '既有分组', color: '#3b82f6' }],
        assignments: { OldBook: 'g_existing' },
    });
    panel.bindPanelCallbacks({
        getState: () => ({ settings }),
        onMutation: async () => {},
    });
    try {
        const manifest = {
            format: 'wbo-batch-groups-v1',
            exportedAt: '2026-12-26T00:00:00.000Z',
            groups: [
                { id: 'm1', name: '既有分组', color: '#3b82f6' },
                { id: 'm2', name: '全新空分组', color: '#10b981' },
                { id: 'm3', name: '全新占用分组', color: '#f59e0b' },
            ],
            books: {
                'BookA.json': { name: 'BookA', groupId: 'm1' },
                'BookB.json': { name: 'BookB', groupId: 'm2' },
                'BookC.json': { name: 'BookC', groupId: 'm3' },
            },
        };
        const zipFile = new File(
            [buildStoredZip([
                { filename: 'BookA.json', data: JSON.stringify(book('BookA')) },
                { filename: 'BookB.json', data: JSON.stringify(book('BookB')) },
                { filename: 'BookC.json', data: JSON.stringify(book('BookC')) },
                { filename: '_wbo-groups-manifest.json', data: JSON.stringify(manifest) },
            ])],
            'manifest-undo.zip',
            { type: 'application/zip' },
        );
        const deletedNames = [];
        const confirmMessages = [];
        const dlg = await openBatchWorldbookImportDialog([zipFile], {
            lowMemory: true,
            fetchExistingNames: async () => ['OldBook'],
            saveWorldbook: async (name) => ({ ok: true, name }),
            deleteWorldbooks: async (names) => {
                deletedNames.push(...names);
                return { deleted: [...names], failed: [] };
            },
            flushRefresh: async () => {},
            confirmDialog: async (opts) => {
                confirmMessages.push(opts?.message || '');
                return true;
            },
            yieldBetween: false,
        });

        dlg.modal.querySelector('[data-batch-import-start]').click();
        await new Promise((r) => setTimeout(r, 30));

        const occupiedGroup = settings.groups.find((g) => g.name === '全新占用分组');
        const emptyNewGroup = settings.groups.find((g) => g.name === '全新空分组');
        assert.ok(occupiedGroup && emptyNewGroup, 'both missing manifest groups were created');

        // Simulate another worldbook being assigned to 全新占用分组 before undo
        settings.assignments.OtherBook = occupiedGroup.id;

        dlg.modal.querySelector('[data-batch-import-undo]').click();
        await new Promise((r) => setTimeout(r, 30));

        assert.deepEqual(deletedNames, ['BookA', 'BookB', 'BookC']);
        assert.match(confirmMessages[0], /清理本次新建且无其他世界书的 1 个分组/);
        assert.equal(settings.groups.some((g) => g.id === 'g_existing'), true, 'pre-existing group must be kept');
        assert.equal(settings.groups.some((g) => g.id === occupiedGroup.id), true, 'non-empty newly created group must be kept');
        assert.equal(settings.groups.some((g) => g.id === emptyNewGroup.id), false, 'empty newly created group must be removed');
        assert.equal(settings.assignments.BookA, undefined);
        assert.equal(settings.assignments.BookB, undefined);
        assert.equal(settings.assignments.BookC, undefined);
        assert.equal(settings.assignments.OtherBook, occupiedGroup.id);
        assert.match(dlg.modal.querySelector('[data-batch-import-progress]').textContent || '', /删除 3 本新建世界书，清理 1 个新建分组/);
        panel.closeSubModal({ all: true, force: true });
    } finally {
        panel.closeSubModal({ all: true, force: true });
        dom.restore();
    }
});

test('undoBatchWorldbookImport deletes strictly serially, reports progress, and keeps group when a member delete fails', async () => {
    const settings = normalizeSettings({
        groups: [
            { id: 'g_new_ok', name: '可清理组' },
            { id: 'g_new_fail', name: '有失败书组' },
        ],
        assignments: {
            B1: 'g_new_ok',
            B2: 'g_new_fail',
            B3: 'g_new_ok',
        },
    });
    let inFlight = 0;
    let maxInFlight = 0;
    const callOrder = [];
    const progressLog = [];
    let flushCount = 0;
    let mutationCount = 0;

    let receivedDeferRefresh = false;
    const res = await undoBatchWorldbookImport({
        createdBooks: ['B1', 'B2', 'B3'],
        createdGroupIds: ['g_new_ok', 'g_new_fail'],
        settings,
        deleteWorldbooks: async (names, opts = {}) => {
            receivedDeferRefresh = opts.deferRefresh === true;
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            const deleted = [];
            const failed = [];
            for (let i = 0; i < names.length; i += 1) {
                const name = names[i];
                callOrder.push(name);
                await new Promise((r) => setTimeout(r, 2));
                if (name === 'B2') failed.push({ name: 'B2', error: '磁盘忙' });
                else deleted.push(name);
                opts.onProgress?.({ done: i + 1, total: names.length, currentName: name });
            }
            inFlight -= 1;
            return { deleted, failed };
        },
        flushRefresh: async () => { flushCount += 1; },
        onMutation: async () => { mutationCount += 1; },
        onProgress: ({ done, total, currentName }) => {
            progressLog.push(`${done}/${total}:${currentName}`);
        },
        yieldBetween: false,
    });

    assert.equal(receivedDeferRefresh, true, 'undo must pass deferRefresh: true to avoid redundant host list rebuilds');
    assert.equal(maxInFlight, 1, 'deletions must never run concurrently');
    assert.deepEqual(callOrder, ['B1', 'B2', 'B3']);
    assert.deepEqual(res.deleted, ['B1', 'B3']);
    assert.deepEqual(res.failed, [{ name: 'B2', error: '磁盘忙' }]);
    assert.deepEqual(res.removedGroupIds, ['g_new_ok']);
    assert.equal(settings.groups.some((g) => g.id === 'g_new_ok'), false);
    assert.equal(settings.groups.some((g) => g.id === 'g_new_fail'), true, 'group with undeleted book stays intact');
    assert.equal(settings.assignments.B2, 'g_new_fail');
    assert.equal(flushCount, 1);
    assert.equal(mutationCount, 1);
    assert.equal(progressLog.includes('1/3:B1'), true);
    assert.equal(progressLog.includes('3/3:B3'), true);
});

test('batch import skips per-book directory fetch when existingNames are prefetched, flushes once, and wires repick button', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const panel = await import('../src/panel-window.js');
    const settings = normalizeSettings({});
    panel.bindPanelCallbacks({
        getState: () => ({ settings }),
        onMutation: async () => {},
    });
    try {
        const saveOpts = [];
        let fetchNamesCalls = 0;
        let flushCalls = 0;
        let repickCount = 0;
        const dlg = await openBatchWorldbookImportDialog([
            new File([JSON.stringify(book('Fast1'))], 'Fast1.json', { type: 'application/json' }),
            new File([JSON.stringify(book('Fast2'))], 'Fast2.json', { type: 'application/json' }),
        ], {
            lowMemory: true,
            fetchExistingNames: async () => {
                fetchNamesCalls += 1;
                return ['ExistingA'];
            },
            saveWorldbook: async (name, _payload, opts) => {
                saveOpts.push({ name, ...opts });
                return { ok: true, name };
            },
            flushRefresh: async () => { flushCalls += 1; },
            onRepickFiles: () => { repickCount += 1; },
            yieldBetween: false,
        });

        const repickBtn = dlg.modal.querySelector('[data-batch-import-repick]');
        const closeBtn = dlg.modal.querySelector('.wbo-modal-close');
        const startBtn = dlg.modal.querySelector('[data-batch-import-start]');
        assert.equal(repickBtn.hidden, true, 'repick button stays hidden before import completes');

        startBtn.click();
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(fetchNamesCalls, 1, 'directory names fetched once up front');
        assert.equal(saveOpts.length, 2);
        assert.equal(saveOpts.every((o) => o.deferRefresh === true && o.batchConflictCheck === false), true, 'per-book directory check skipped when prefetched');
        assert.equal(flushCalls, 1, 'host list flushed once at end of import');
        assert.equal(startBtn.hidden, true, 'start button hidden after completion');
        assert.equal(repickBtn.hidden, false, 'repick button visible after completion');
        assert.equal(closeBtn.hidden, false, 'close button visible after completion');

        assert.equal(dlg.modal.querySelector('[data-batch-import-undo-row]'), null, 'no floating undo row above footer divider');
        const footerEl = dlg.modal.querySelector('[data-batch-import-footer]');
        assert.equal(footerEl.classList.contains('is-triple'), false, 'without redundant bottom close, undo + repick uses symmetric 2-column layout');
        assert.equal(footerEl.classList.contains('is-single-action'), false);
        const footerButtons = [...dlg.modal.querySelectorAll('.wbo-modal-footer.wbo-footer-pair > .wbo-btn:not([hidden])')];
        assert.deepEqual(footerButtons.map((b) => b.textContent.trim()), ['撤销导入', '重新选取']);

        repickBtn.click();
        assert.equal(repickCount, 1, 'clicking repick triggers file picker callback');
        assert.equal(dlg.overlay.isConnected, false, 'clicking repick closes finished modal');
    } finally {
        panel.closeSubModal({ all: true, force: true });
        dom.restore();
    }
});

test('unsupported archives (.rar, .7z) report clear unzip hint instead of generic error', async () => {
    const rar = new File(['dummy'], 'books.rar', { type: 'application/x-rar-compressed' });
    const sevenZ = new File(['dummy'], 'books.7z', { type: 'application/x-7z-compressed' });
    const preflight = validateBatchImportFiles([rar, sevenZ]);
    assert.equal(preflight.items[0].status, 'skipped');
    assert.equal(preflight.items[0].reason, '暂仅支持 .zip 与 .json，请先解压后再导入');
    assert.equal(preflight.items[1].status, 'skipped');
    assert.equal(preflight.items[1].reason, '暂仅支持 .zip 与 .json，请先解压后再导入');

    const inspected = await inspectBatchImportSources([rar, sevenZ], getBatchIoLimits(true), { autoBatch: true });
    assert.equal(inspected.items[0].reason, '暂仅支持 .zip 与 .json，请先解压后再导入');
    assert.equal(inspected.items[1].reason, '暂仅支持 .zip 与 .json，请先解压后再导入');
});

test('deleteWorldbooksFromHost batch (>1) deletes serially via POST, cleans memory, reports monotonic onProgress, and refreshes once', async (t) => {
    let inFlight = 0;
    let maxInFlight = 0;
    const deletedViaHttp = [];
    let hostDeleteCalls = 0;
    let updateListCalls = 0;
    let saveSettingsCalls = 0;
    const worldNames = ['DelA', 'DelB', 'DelC', 'KeepD'];
    const cache = new Map([['DelA', {}], ['DelB', {}], ['DelC', {}], ['KeepD', {}]]);
    const context = {
        extensionSettings: { worldbook_organizer: {} },
        world_names: worldNames,
        worldInfoCache: cache,
        saveSettingsDebounced: () => { saveSettingsCalls += 1; },
        deleteWorldInfo: async () => { hostDeleteCalls += 1; return true; },
        updateWorldInfoList: async () => { updateListCalls += 1; },
    };
    const previousTavern = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => {
        if (previousTavern === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = previousTavern;
    });
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        if (url !== '/api/worldinfo/delete') throw new Error(`Unexpected url: ${url}`);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const body = JSON.parse(init.body);
        deletedViaHttp.push(body.name);
        await new Promise((r) => setTimeout(r, 4));
        inFlight -= 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const progressEvents = [];
    const res = await host.deleteWorldbooksFromHost(['DelA', 'DelB', 'DelC'], {
        onProgress: (ev) => progressEvents.push(ev),
    });

    assert.deepEqual(res.deleted, ['DelA', 'DelB', 'DelC']);
    assert.deepEqual(res.failed, []);
    assert.deepEqual(deletedViaHttp, ['DelA', 'DelB', 'DelC']);
    assert.equal(maxInFlight, 1, 'batch delete must remain strictly serial');
    assert.equal(hostDeleteCalls, 0, 'batch delete skips per-book hostDelete DOM rebuilds when HTTP succeeds');
    assert.equal(updateListCalls, 1, 'updateWorldInfoList runs exactly once at the end');
    assert.equal(saveSettingsCalls, 1, 'saveSettings runs exactly once at the end');
    assert.deepEqual(worldNames, ['KeepD'], 'world_names cleaned in memory');
    assert.equal(cache.has('DelA'), false);
    assert.equal(cache.has('KeepD'), true);
    assert.deepEqual(progressEvents, [
        { done: 1, total: 3, currentName: 'DelA' },
        { done: 2, total: 3, currentName: 'DelB' },
        { done: 3, total: 3, currentName: 'DelC' },
    ]);
});

test('batch import footer uses 2-column symmetric layout when no undoable items exist and after undo completes', async () => {
    const dom = installMockNativeFilterDom();
    try {
        const panel = await import('../src/panel-window.js');
        const settings = normalizeSettings({ groups: [], assignments: {} });
        panel.bindPanelCallbacks({
            getState: () => ({ settings }),
            onMutation: async () => {},
        });

        // Case 1: all skipped -> no undoable items -> 2 columns (重新选取 | 关闭)
        const dlgSkip = await openBatchWorldbookImportDialog([
            new File([JSON.stringify(book('DupBook'))], 'DupBook.json', { type: 'application/json' }),
        ], {
            fetchExistingNames: async () => ['DupBook'],
            saveWorldbook: async () => ({ ok: true, name: 'DupBook' }),
            flushRefresh: async () => {},
            yieldBetween: false,
        });
        dlgSkip.modal.querySelector('[data-batch-import-policy]').value = 'skip';
        dlgSkip.modal.querySelector('[data-batch-import-start]').click();
        await new Promise((r) => setTimeout(r, 30));

        const skipFooter = dlgSkip.modal.querySelector('[data-batch-import-footer]');
        assert.equal(skipFooter.classList.contains('is-triple'), false, 'footer never uses 3-column when nothing to undo');
        assert.equal(skipFooter.classList.contains('is-single-action'), true, 'single remaining repick action spans full width');
        const skipBtns = [...skipFooter.querySelectorAll('> .wbo-btn:not([hidden])')];
        assert.deepEqual(skipBtns.map((b) => b.textContent.trim()), ['重新选取']);
        panel.closeSubModal({ all: true, force: true });

        // Case 2: created books -> 3 columns, then after undo -> collapses cleanly to 2 columns
        const dlgUndo = await openBatchWorldbookImportDialog([
            new File([JSON.stringify(book('UndoLayoutBook'))], 'UndoLayoutBook.json', { type: 'application/json' }),
        ], {
            fetchExistingNames: async () => [],
            saveWorldbook: async (name) => ({ ok: true, name }),
            deleteWorldbooks: async (names) => ({ deleted: [...names], failed: [] }),
            flushRefresh: async () => {},
            confirmDialog: async () => true,
            yieldBetween: false,
        });
        dlgUndo.modal.querySelector('[data-batch-import-start]').click();
        await new Promise((r) => setTimeout(r, 30));

        const undoFooter = dlgUndo.modal.querySelector('[data-batch-import-footer]');
        assert.equal(undoFooter.classList.contains('is-triple'), false);
        assert.equal(undoFooter.classList.contains('is-single-action'), false);
        assert.deepEqual(
            [...undoFooter.querySelectorAll('> .wbo-btn:not([hidden])')].map((b) => b.textContent.trim()),
            ['撤销导入', '重新选取'],
        );

        dlgUndo.modal.querySelector('[data-batch-import-undo]').click();
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(undoFooter.classList.contains('is-triple'), false);
        assert.equal(undoFooter.classList.contains('is-single-action'), true, 'footer collapses to full-width single-action after undo');
        assert.deepEqual(
            [...undoFooter.querySelectorAll('> .wbo-btn:not([hidden])')].map((b) => b.textContent.trim()),
            ['重新选取'],
        );
    } finally {
        const panel = await import('../src/panel-window.js');
        panel.closeSubModal({ all: true, force: true });
        dom.restore();
    }
});
