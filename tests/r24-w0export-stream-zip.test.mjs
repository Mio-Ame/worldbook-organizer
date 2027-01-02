import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateRawSync, crc32 as independentCrc } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { assertZip32Field, assertZip32Layout, createChunkedBlobSink, createZip32Writer, cleanupExpiredExportSessions } from '../src/zip-stream-sink.js';
import { exportWorldbooksSequentially, buildStoredZipParts, crc32 } from '../src/batch-worldbook-io.js';
import { readZipDirectory, readZipEntryBytes } from '../src/zip-reader.js';
import { buildShareFiles } from '../src/download-url.js';

const book = name => ({ entries: { 0: { uid: 0, comment: name, content: name.repeat(40) } } });

/** Independent central directory parsing plus Node zlib decompression/CRC, not WBO's reader. */
function independentlyDecode(buffer) {
    const eocd = buffer.length - 22;
    assert.equal(buffer.readUInt32LE(eocd), 0x06054b50);
    const count = buffer.readUInt16LE(eocd + 10), size = buffer.readUInt32LE(eocd + 12);
    let pos = buffer.readUInt32LE(eocd + 16);
    assert.equal(pos + size, eocd);
    const output = new Map();
    for (let i = 0; i < count; i++) {
        assert.equal(buffer.readUInt32LE(pos), 0x02014b50);
        const method = buffer.readUInt16LE(pos + 10), crc = buffer.readUInt32LE(pos + 16);
        const packed = buffer.readUInt32LE(pos + 20), raw = buffer.readUInt32LE(pos + 24);
        const nameSize = buffer.readUInt16LE(pos + 28), extra = buffer.readUInt16LE(pos + 30), comment = buffer.readUInt16LE(pos + 32);
        const offset = buffer.readUInt32LE(pos + 42), name = buffer.toString('utf8', pos + 46, pos + 46 + nameSize);
        assert.equal(buffer.readUInt32LE(offset), 0x04034b50);
        const start = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
        const bytes = buffer.subarray(start, start + packed);
        const payload = method === 8 ? inflateRawSync(bytes) : bytes;
        assert.equal(payload.length, raw); assert.equal(independentCrc(payload), crc); assert.ok(!output.has(name));
        output.set(name, JSON.parse(payload.toString('utf8')));
        pos += 46 + nameSize + extra + comment;
    }
    assert.equal(pos, eocd); return output;
}

test('ZIP32 rejects equal-to-sentinel fields and accepts their just-below values', () => {
    assert.equal(assertZip32Field(0xfffe, 16), 65534);
    assert.throws(() => assertZip32Field(0xffff, 16), /ZIP32/);
    assert.equal(assertZip32Field(0xfffffffe), 4294967294);
    for (const value of [0xffffffff, 0x100000000, -1, 1.5]) assert.throws(() => assertZip32Field(value), /ZIP32/);
    assert.doesNotThrow(() => assertZip32Layout(65534, 0xffffff00, 200));
    assert.throws(() => assertZip32Layout(65535, 0, 0), /ZIP32/);
    assert.throws(() => assertZip32Layout(1, 0xffffffff, 0), /ZIP32/);
    assert.throws(() => assertZip32Layout(1, 0, 0xffffffff), /ZIP32/);
    assert.throws(() => assertZip32Layout(1, 0xffffff00, 256), /ZIP32/);
    assert.throws(() => buildStoredZipParts(Array(65535).fill({ filename: 'a', data: 'x' })), /ZIP32/);
});

test('4467 distinct books in one real ZIP, manifest, both readers verify every CRC and name', async () => {
    const names = Array.from({ length: 4467 }, (_, i) => `Book-${i}-世界`);
    const result = await exportWorldbooksSequentially(names, {
        lowMemory: true, allowExceedLimit: true, yieldBetween: false, loadWorldbook: async name => book(name),
        includeGroupManifest: true, groupMetadata: { groups: [{ id: 'g', name: 'group' }], assignments: { [names[0]]: 'g' } },
    });
    assert.equal(result.error, undefined); assert.equal(result.volumes.length, 1); assert.equal(result.exported.length, names.length);
    const dir = await readZipDirectory(result.blob, { maxEntries: 5000 });
    assert.equal(dir.totalEntries, 4468); assert.equal(dir.entries.length, 4467); assert.ok(dir.manifestEntry);
    const independent = independentlyDecode(Buffer.from(await result.blob.arrayBuffer()));
    assert.equal(independent.size, 4468);
    for (const [i, entry] of dir.entries.entries()) {
        assert.equal(entry.basename, names[i] + '.json');
        const bytes = await readZipEntryBytes(result.blob, entry, { maxBytes: 8 * 1024 * 1024 });
        const payload = JSON.parse(new TextDecoder().decode(bytes));
        assert.deepEqual(payload, book(names[i])); assert.deepEqual(independent.get(entry.basename), payload);
    }
    assert.deepEqual(JSON.parse(new TextDecoder().decode(await readZipEntryBytes(result.blob, dir.manifestEntry))), independent.get(dir.manifestEntry.basename));
    await result.volumes[0].release();
});

test('large incompressible data, sanitized duplicate filenames, and confirmed per-book ceiling', async () => {
    const payload = randomBytes(3 * 1024 * 1024).toString('base64');
    const names = ['A:one', 'A?one', 'B'];
    const result = await exportWorldbooksSequentially(names, { allowExceedLimit: true, lowMemory: true, yieldBetween: false,
        compress: false, loadWorldbook: async name => ({ entries: { 0: { content: payload + name } } }) });
    assert.equal(result.exported.length, 3); assert.equal(result.volumes.length, 1);
    assert.deepEqual(result.exported.map(e => e.filename), ['A_one.json', 'A_one (1).json', 'B.json']);
    const decoded = independentlyDecode(Buffer.from(await result.blob.arrayBuffer()));
    for (const [i, name] of names.entries()) assert.equal(decoded.get(result.exported[i].filename).entries[0].content, payload + name);
    let reads = 0;
    const failed = await exportWorldbooksSequentially(names, { allowExceedLimit: true, lowMemory: true, yieldBetween: false,
        loadWorldbook: async () => { reads++; return { entries: { 0: { content: 'x'.repeat(9 * 1024 * 1024) } } }; } });
    assert.equal(reads, 1); assert.equal(failed.incomplete, true); assert.equal(failed.blob, null); assert.equal(failed.missingCount, 3);
    assert.equal(failed.failed.length, 3); assert.match(failed.failed[0].error, /上限/);
});

test('mid-write failure never swaps sinks, no more reads or partial archive; fresh retry and cancellation', async () => {
    const names = ['one', 'two', 'three'];
    let creations = 0, writes = 0, aborts = 0, reads = 0;
    const opts = { allowExceedLimit: true, lowMemory: true, yieldBetween: false, loadWorldbook: async n => { reads++; return book(n); } };
    const failed = await exportWorldbooksSequentially(names, { ...opts, createSink: async () => {
        creations++;
        return { async write() { if (++writes === 2) throw new DOMException('fixture short write', 'QuotaExceededError'); }, async abort() { aborts++; }, async finish() { assert.fail('incomplete ZIP cannot finish'); } };
    } });
    assert.equal(creations, 1); assert.equal(reads, 1); assert.ok(aborts >= 1); assert.equal(failed.blob, null);
    assert.equal(failed.incomplete, true); assert.equal(failed.missingCount, 3); assert.match(failed.error, /short write/);
    for (let i = 0; i < 2; i++) {
        const ctr = new AbortController();
        const result = await exportWorldbooksSequentially(names, { ...opts, signal: ctr.signal,
            onProgress: () => ctr.abort() });
        assert.equal(result.cancelled, true); assert.equal(result.blob, null); assert.equal(result.missingCount, 3);
    }
    const retry = await exportWorldbooksSequentially(names, opts);
    assert.equal(retry.exported.length, 3); assert.equal(retry.volumes.length, 1);
    const missing = await exportWorldbooksSequentially(names, { ...opts, loadWorldbook: async n => { if (n === 'two') throw new Error('gone'); return book(n); } });
    assert.equal(missing.incomplete, true); assert.equal(missing.blob, null); assert.equal(missing.failed.length, 3);
    assert.match(missing.failed.find(e => e.name === 'two').error, /gone/);
});

test('chunked Blob writes preserve actual ZIP CRC and share filename without rewrapping a matching File', async () => {
    const sink = createChunkedBlobSink(); const writer = createZip32Writer(sink);
    const raw = new TextEncoder().encode(JSON.stringify(book('one')));
    await writer.append({ filename: 'one.json', data: raw, crc: crc32(raw) });
    const result = await writer.finish(); assert.equal(result.kind, 'blob');
    const file = new File([result.blob], 'worldbooks.zip', { type: 'application/zip' });
    assert.equal(buildShareFiles([{ blob: file, filename: file.name }])[0], file);
});

test('cleanup refuses active locks and uncertain ready sessions, only expires closed leases', async () => {
    const now = Date.now(), old = now - 8 * 24 * 60 * 60 * 1000;
    const ids = ['active', 'ready', 'retained', 'abandoned'].map(x => `${old}-${x}-abcdefghijk`);
    const removed = [];
    const dirs = ids.map((id, i) => [id, { kind: 'directory', async getFileHandle(name) {
        if ((i === 0 || i === 1) && name === 'ready' || i === 2 && name === 'retained') return { async getFile() { return { lastModified: old }; } };
        throw new DOMException('missing', 'NotFoundError');
    } }]);
    const root = { async *entries() { yield* dirs; }, async removeEntry(id) { removed.push(id); } };
    const locks = { async request(name, opts, cb) { assert.equal(opts.ifAvailable, true); return cb(name.endsWith(ids[0]) ? null : {}); } };
    await cleanupExpiredExportSessions(root, { locks: null, now }); assert.deepEqual(removed, []);
    await cleanupExpiredExportSessions(root, { locks, now }); assert.deepEqual(removed, [ids[2], ids[3]]);
});
