import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';

import {
    WBO_GROUPS_MANIFEST_FILENAME,
    WBO_GROUPS_MANIFEST_FORMAT,
    crc32Bytes,
    isZipFile,
    parseWboGroupsManifest,
    readZipDirectory,
    readZipEntryBytes,
    sanitizeZipEntryName,
} from '../src/zip-reader.js';

/** Raw ZIP builder for tests — allows arbitrary paths, flags, compression methods, and forged sizes. */
function makeRawZip(specs) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let localOffset = 0;

    for (const spec of specs) {
        const nameBytes = encoder.encode(spec.name);
        const rawBytes = spec.raw instanceof Uint8Array
            ? spec.raw
            : encoder.encode(String(spec.raw ?? ''));
        const method = spec.method ?? 0;
        const flags = spec.flags ?? 0x0800;
        const compressed = spec.compressed instanceof Uint8Array
            ? spec.compressed
            : (method === 8 ? new Uint8Array(deflateRawSync(rawBytes)) : rawBytes);
        const crc = spec.crc ?? crc32Bytes(rawBytes);
        const declaredUncompressed = spec.declaredUncompressed ?? rawBytes.byteLength;

        const lfh = new Uint8Array(30 + nameBytes.length);
        const lv = new DataView(lfh.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, flags, true);
        lv.setUint16(8, method, true);
        lv.setUint32(14, crc >>> 0, true);
        lv.setUint32(18, compressed.byteLength >>> 0, true);
        lv.setUint32(22, declaredUncompressed >>> 0, true);
        lv.setUint16(26, nameBytes.length, true);
        lfh.set(nameBytes, 30);

        const cd = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(cd.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, flags, true);
        cv.setUint16(10, method, true);
        cv.setUint32(16, crc >>> 0, true);
        cv.setUint32(20, compressed.byteLength >>> 0, true);
        cv.setUint32(24, declaredUncompressed >>> 0, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint32(42, localOffset >>> 0, true);
        cd.set(nameBytes, 46);

        localParts.push(lfh, compressed);
        centralParts.push(cd);
        localOffset += lfh.byteLength + compressed.byteLength;
    }

    const cdSize = centralParts.reduce((s, p) => s + p.byteLength, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, specs.length, true);
    ev.setUint16(10, specs.length, true);
    ev.setUint32(12, cdSize >>> 0, true);
    ev.setUint32(16, localOffset >>> 0, true);

    const total = localOffset + cdSize + 22;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const part of [...localParts, ...centralParts, eocd]) {
        out.set(part, pos);
        pos += part.byteLength;
    }
    return out;
}

test('zip-reader reads Stored (method 0) and Deflate (method 8) entries one by one with CRC verification', async () => {
    const bookA = JSON.stringify({ name: 'StoredBook', entries: { 0: { uid: 0, content: 'hello' } } });
    const bookB = JSON.stringify({ name: 'DeflateBook', entries: { 0: { uid: 0, content: 'x'.repeat(500) } } });
    const zipBytes = makeRawZip([
        { name: 'StoredBook.json', raw: bookA, method: 0 },
        { name: 'nested/DeflateBook.json', raw: bookB, method: 8 },
    ]);
    const zipBlob = new Blob([zipBytes], { type: 'application/zip' });
    assert.equal(isZipFile({ name: 'pack.zip', type: '' }), true);
    assert.equal(isZipFile({ name: 'book.json', type: 'application/json' }), false);

    const dir = await readZipDirectory(zipBlob);
    assert.equal(dir.entries.length, 2);
    assert.equal(dir.manifestEntry, null);
    assert.equal(dir.rejectedEntries.length, 0);
    assert.deepEqual(dir.entries.map((e) => e.basename), ['StoredBook.json', 'DeflateBook.json']);

    const bytesA = await readZipEntryBytes(zipBlob, dir.entries[0], { maxBytes: 1024 * 1024 });
    const bytesB = await readZipEntryBytes(zipBlob, dir.entries[1], { maxBytes: 1024 * 1024 });
    assert.equal(new TextDecoder().decode(bytesA), bookA);
    assert.equal(new TextDecoder().decode(bytesB), bookB);
});

test('zip-reader skips directories, __MACOSX, hidden dot-files, non-JSON, and blocks path traversal', async () => {
    const manifestJson = JSON.stringify({
        format: WBO_GROUPS_MANIFEST_FORMAT,
        exportedAt: '2026-12-27T00:00:00.000Z',
        groups: [{ id: 'g1', name: '设定组', color: '#4f7cff' }],
        books: { 'Valid.json': { name: 'Valid', groupId: 'g1' } },
    });
    const zipBytes = makeRawZip([
        { name: 'folder/', raw: '' },
        { name: '__MACOSX/._Valid.json', raw: 'mac-resource' },
        { name: '.DS_Store', raw: 'ds' },
        { name: '._hidden.json', raw: '{}' },
        { name: 'README.txt', raw: 'ignore me' },
        { name: '../escape.json', raw: '{}' },
        { name: '/abs/path.json', raw: '{}' },
        { name: 'C:\\win\\abs.json', raw: '{}' },
        { name: WBO_GROUPS_MANIFEST_FILENAME, raw: manifestJson, method: 8 },
        { name: 'sub/Valid.json', raw: JSON.stringify({ name: 'Valid', entries: {} }), method: 0 },
    ]);

    const dir = await readZipDirectory(zipBytes);
    assert.deepEqual(dir.entries.map((e) => e.basename), ['Valid.json']);
    assert.equal(dir.manifestEntry?.basename, WBO_GROUPS_MANIFEST_FILENAME);
    assert.equal(dir.rejectedEntries.length, 3);
    assert.ok(dir.rejectedEntries.every((r) => /不安全路径/.test(r.reason)));

    const manifestBytes = await readZipEntryBytes(zipBytes, dir.manifestEntry, { maxBytes: 64 * 1024 });
    const parsed = parseWboGroupsManifest(manifestBytes);
    assert.ok(parsed);
    assert.equal(parsed.groups.length, 1);
    assert.equal(parsed.booksByFilename.get('valid.json')?.group.name, '设定组');

    assert.equal(sanitizeZipEntryName('bad\u0000name.json').ok, false);
});

test('zip-reader blocks ZIP bombs via declared size and streaming deflate abort, plus encrypted/unsupported methods', async () => {
    // 1. Declared size > maxBytes
    const normalZip = makeRawZip([
        { name: 'Big.json', raw: JSON.stringify({ entries: { 0: { content: 'a'.repeat(5000) } } }), method: 8 },
    ]);
    const normalDir = await readZipDirectory(normalZip);
    await assert.rejects(
        () => readZipEntryBytes(normalZip, normalDir.entries[0], { maxBytes: 1024 }),
        /声明解压体积超过上限/,
    );

    // 2. Forged header: declares 64 bytes, actually inflates to 64 KB
    const bombPayload = new TextEncoder().encode('A'.repeat(64 * 1024));
    const bombZip = makeRawZip([
        {
            name: 'Bomb.json',
            raw: bombPayload,
            method: 8,
            declaredUncompressed: 64,
        },
    ]);
    const bombDir = await readZipDirectory(bombZip);
    await assert.rejects(
        () => readZipEntryBytes(bombZip, bombDir.entries[0], { maxBytes: 1024 }),
        /超过安全上限（已中止读取）/,
    );

    // 3. Encrypted & unsupported method entries fail individually
    const mixedZip = makeRawZip([
        { name: 'Encrypted.json', raw: '{}', method: 0, flags: 0x0801 },
        { name: 'Bzip.json', raw: '{}', method: 12 },
    ]);
    const mixedDir = await readZipDirectory(mixedZip);
    await assert.rejects(() => readZipEntryBytes(mixedZip, mixedDir.entries[0]), /已加密/);
    await assert.rejects(() => readZipEntryBytes(mixedZip, mixedDir.entries[1]), /不支持的 ZIP 压缩算法/);
});

test('zip-reader reports clear error when DecompressionStream is unavailable for Deflate entries', async (t) => {
    const original = globalThis.DecompressionStream;
    t.after(() => { globalThis.DecompressionStream = original; });
    globalThis.DecompressionStream = undefined;

    const zipBytes = makeRawZip([
        { name: 'Deflate.json', raw: JSON.stringify({ entries: { 0: { content: 'z'.repeat(300) } } }), method: 8 },
    ]);
    const dir = await readZipDirectory(zipBytes);
    await assert.rejects(
        () => readZipEntryBytes(zipBytes, dir.entries[0], { maxBytes: 1024 * 1024 }),
        /缺少 DecompressionStream/,
    );
});
