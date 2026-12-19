import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE_ROOT = resolve(process.env.WBO_SOURCE_ROOT || process.cwd());
const importSource = (relativePath) => import(pathToFileURL(resolve(SOURCE_ROOT, relativePath)).href);
const io = await importSource('src/batch-worldbook-io.js');
const nameRules = await importSource('src/core/worldbook-name.js');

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

function isWindowsDeviceFilename(filename) {
    const deviceStem = String(filename).replace(/[. ]+$/g, '').split('.')[0].toLocaleUpperCase();
    return /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/.test(deviceStem);
}

test('import rejects path syntax and Windows reserved device names before writing', async () => {
    const unsafeNames = ['Bad/Name', 'Bad\\Name', 'Tail.', '..'];
    const deviceNames = ['CON', 'nul', 'COM1', 'LPT9', 'AUX'];
    const files = [
        ...unsafeNames.map((name, index) => file(`unsafe-${index}.json`, worldbook(name))),
        ...deviceNames.map((name, index) => file(`device-${index}.json`, worldbook(name))),
    ];
    const writes = [];
    const result = await io.importWorldbooksSequentially(files, {
        saveWorldbook: async (name) => { writes.push(name); return { ok: true, name }; },
        yieldBetween: false,
    });
    assert.deepEqual(result.results.map(({ status }) => status), Array(files.length).fill('failed'));
    assert.deepEqual(writes, []);
    for (const name of unsafeNames) assert.equal(nameRules.validateWorldbookFileName(name).ok, false);
    for (const name of deviceNames) assert.equal(nameRules.validateWorldbookFileName(name).ok, false, `${name} is reserved by Windows`);
});

test('exported names are safe on Windows, including device aliases with extensions', () => {
    for (const rawName of ['CON', 'con.txt', 'NUL', 'AUX', 'PRN', 'COM1', 'COM9', 'LPT1', 'LPT9']) {
        const filename = io.sanitizeExportFilename(rawName);
        assert.equal(isWindowsDeviceFilename(filename), false, `${rawName} must not become reserved ${filename}`);
    }
    for (const rawName of ['console', 'COM10', 'LPT0', 'notes']) {
        const filename = io.sanitizeExportFilename(rawName);
        assert.equal(isWindowsDeviceFilename(filename), false, `${rawName} should remain an ordinary safe filename`);
    }
});

test('filename truncation preserves complete Unicode code points and agrees with ZIP bytes', async () => {
    const rawName = `${'a'.repeat(119)}😀`;
    const filename = io.sanitizeExportFilename(rawName);
    assert.equal([...filename.replace(/\.json$/i, '')].length <= 120, true);
    assert.equal(filename.includes('\uFFFD'), false);
    const baseName = filename.replace(/\.json$/i, '');
    assert.equal(/^[\uD800-\uDBFF]$/.test(baseName.at(-1)), false, 'truncation must not leave an unmatched high surrogate');
    const result = await io.exportWorldbooksSequentially(['plain', rawName], {
        loadWorldbook: async (name) => worldbook(name),
        yieldBetween: false,
    });
    const zipNames = readStoredZipNames(new Uint8Array(await result.blob.arrayBuffer()));
    assert.deepEqual(zipNames, result.exported.map(({ filename }) => filename));
});
test('multi-byte ZIP names match the returned export manifest exactly', async () => {
    const rawName = `${'a'.repeat(119)}😀`;
    const result = await io.exportWorldbooksSequentially(['plain', rawName], {
        loadWorldbook: async (name) => worldbook(name),
        yieldBetween: false,
    });
    const zipNames = readStoredZipNames(new Uint8Array(await result.blob.arrayBuffer()));
    assert.deepEqual(zipNames, result.exported.map(({ filename }) => filename));
});
