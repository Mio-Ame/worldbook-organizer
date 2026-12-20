import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const sourceRoot = resolve(process.env.WBO_SOURCE_ROOT || process.cwd());
const cardModuleUrl = pathToFileURL(resolve(sourceRoot, 'src/character-replace-card.js')).href;
const { readReplacementCard } = await import(cardModuleUrl);
const SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const encoder = new TextEncoder();

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data = new Uint8Array()) {
    const typeBytes = encoder.encode(type);
    const raw = new Uint8Array(data.length + 12);
    const view = new DataView(raw.buffer);
    view.setUint32(0, data.length);
    raw.set(typeBytes, 4);
    raw.set(data, 8);
    view.setUint32(raw.length - 4, crc32(raw.subarray(4, raw.length - 4)));
    return raw;
}

function corruptCrc(raw) {
    const copy = raw.slice();
    copy[copy.length - 1] ^= 0x80;
    return copy;
}

function tEXt(key, value) {
    return chunk('tEXt', encoder.encode(`${key}\0${value}`));
}

function iTXt(key, value) {
    const keyword = encoder.encode(key);
    const text = encoder.encode(value);
    const data = new Uint8Array(keyword.length + 5 + text.length);
    let offset = 0;
    data.set(keyword, offset); offset += keyword.length;
    data[offset++] = 0; // keyword terminator
    data[offset++] = 0; // uncompressed
    data[offset++] = 0; // compression method
    data[offset++] = 0; // language terminator
    data[offset++] = 0; // translated keyword terminator
    data.set(text, offset);
    return chunk('iTXt', data);
}

function cardText(card) {
    return Buffer.from(JSON.stringify(card), 'utf8').toString('base64');
}

function png(...chunks) {
    return new File([SIGNATURE, ...chunks, chunk('IEND')], 'card.png', { type: 'image/png' });
}

test('PNG metadata with an invalid chunk checksum is rejected before trying later card metadata', async () => {
    const damagedV3 = { data: { name: 'CRC-corrupt card', extensions: {} } };
    const validV2 = { data: { name: 'valid fallback card', extensions: {} } };
    const corruptedChunk = corruptCrc(tEXt('ccv3', cardText(damagedV3)));
    const parsed = await readReplacementCard(png(corruptedChunk, tEXt('chara', cardText(validV2))));
    assert.equal(parsed.card.data.name, 'valid fallback card', 'a CRC-invalid metadata chunk must not supply trusted card JSON');
    assert.equal(parsed.chunks.find((item) => item.key === 'ccv3').crcValid, false);
    assert.equal(parsed.chunks.find((item) => item.key === 'chara').crcValid, true);
});

test('iTXt-only character card metadata decodes as a card', async () => {
    const source = { spec: 'chara_card_v3', data: { name: 'iTXt 卡', extensions: { world: '图书' } } };
    const parsed = await readReplacementCard(png(iTXt('ccv3', cardText(source))));
    assert.deepEqual(parsed.card, source);
    assert.equal(parsed.chunks.find((item) => item.key === 'ccv3').type, 'iTXt');
    assert.equal(parsed.chunks.find((item) => item.key === 'ccv3').crcValid, true);
});
