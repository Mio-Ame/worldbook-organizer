import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const sourceRoot = resolve(process.env.WBO_SOURCE_ROOT || process.cwd());
const cardModuleUrl = pathToFileURL(resolve(sourceRoot, 'src/character-replace-card.js')).href;
const entryGroupsUrl = pathToFileURL(resolve(sourceRoot, 'src/entry-groups/core.js')).href;
const cardApi = await import(cardModuleUrl);
const entryGroupsApi = await import(entryGroupsUrl);
const {
    buildReplacementWorldbookUidMap,
    composeReplacementCharacterCard,
    getReplacementUidTargetSet,
    parseReplacementGreetingReferences,
    prepareReplacementFile,
    readReplacementCard,
    readReplacementCardFile,
    rewriteCharacterCardWorldbookFile,
} = cardApi;
const { parseGreetingCommentTags } = entryGroupsApi;

const SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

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
    assert.equal(typeBytes.length, 4);
    const raw = new Uint8Array(data.length + 12);
    const view = new DataView(raw.buffer);
    view.setUint32(0, data.length);
    raw.set(typeBytes, 4);
    raw.set(data, 8);
    view.setUint32(raw.length - 4, crc32(raw.subarray(4, raw.length - 4)));
    return raw;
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
    data[offset++] = 0;
    data[offset++] = 0;
    data[offset++] = 0;
    data[offset++] = 0;
    data[offset++] = 0;
    data.set(text, offset);
    return chunk('iTXt', data);
}

function cardText(card) {
    return Buffer.from(JSON.stringify(card), 'utf8').toString('base64');
}

function png(...chunks) {
    return new File([SIGNATURE, ...chunks, chunk('IEND')], 'card.png', { type: 'image/png' });
}

function chunkTypes(bytes) {
    const out = [];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 8; offset + 12 <= bytes.length;) {
        const length = view.getUint32(offset);
        const end = offset + length + 12;
        if (end > bytes.length) break;
        out.push(decoder.decode(bytes.subarray(offset + 4, offset + 8)));
        if (out.at(-1) === 'IEND') break;
        offset = end;
    }
    return out;
}

function metadataFromChunk(chunkInfo) {
    return JSON.parse(Buffer.from(decoder.decode(chunkInfo.data.subarray(chunkInfo.separator + 1)), 'base64').toString('utf8'));
}

function makeJsonFile(card, name = 'incoming.JSON') {
    return new File([JSON.stringify(card)], name, { type: 'application/json' });
}

test('JSON card read, rewrite, and size/format boundaries preserve card fields', async () => {
    const source = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: '霧雨 🐇',
            description: '繁體中文 / emoji 🐇',
            extensions: { marker: { nested: true }, world: 'old' },
            character_book: { name: 'embedded', entries: [{ id: 1 }] },
        },
        character_book: { name: 'legacy-top-level' },
    };
    const preview = await readReplacementCard(makeJsonFile(source));
    assert.equal(preview.format, 'json');
    assert.deepEqual(preview.card, source);

    const prepared = prepareReplacementFile(preview, '目標書');
    const preparedCard = JSON.parse(await prepared.text());
    assert.equal(preparedCard.data.name, source.data.name);
    assert.equal(preparedCard.data.extensions.world, '目標書');
    assert.deepEqual(preparedCard.data.extensions.marker, { nested: true });
    assert.equal(Object.hasOwn(preparedCard.data, 'character_book'), false);
    assert.equal(Object.hasOwn(preparedCard, 'character_book'), false);

    const rewritten = rewriteCharacterCardWorldbookFile(preview, '重綁書');
    const rewrittenCard = JSON.parse(await rewritten.text());
    assert.equal(rewrittenCard.data.extensions.world, '重綁書');
    assert.equal(rewrittenCard.data.character_book.name, '重綁書');
    assert.equal(rewrittenCard.character_book.name, 'legacy-top-level');

    const originalFilePicker = { name: 'original.png', type: 'image/png', size: 1, async arrayBuffer() { return png(tEXt('chara', cardText(source))).arrayBuffer(); } };
    const asOriginal = await readReplacementCardFile(originalFilePicker);
    assert.equal(asOriginal.format, 'png');
    assert.equal(asOriginal.card.data.name, source.data.name);
    await assert.rejects(readReplacementCard(makeJsonFile({ data: { name: ' ' } })), /请选择带角色数据/);
    await assert.rejects(readReplacementCard({
        name: 'too-big.json', type: 'application/json', size: 32 * 1024 * 1024 + 1,
        async text() { assert.fail('oversize input should be rejected before reading'); },
    }), /角色卡文件过大/);
    await assert.rejects(readReplacementCardFile(makeJsonFile(source)), /请选择保留角色卡数据的原始 PNG/);
});

test('PNG reads prefer V3 metadata independent of chunk order and preserve ancillary bytes on avatar replacement', async () => {
    const v2 = { data: { name: 'V2 card', extensions: { version: 2 } } };
    const v3 = { spec: 'chara_card_v3', data: { name: 'V3 卡片', extensions: { version: 3, keep: 'value' } } };
    const replacement = { spec: 'chara_card_v3', data: { name: '替换卡', extensions: { other: '保留' } } };
    const ancillaryBefore = chunk('pHYs', Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]));
    const note = tEXt('note', 'keep-this-metadata');
    const photo = chunk('IDAT', Uint8Array.from([0, 1, 2, 3]));
    const original = png(
        ancillaryBefore,
        tEXt('chara', cardText(v2)),
        note,
        tEXt('ccv3', cardText(v3)),
        photo,
    );
    const preview = await readReplacementCard(original);
    assert.equal(preview.card.data.name, 'V3 卡片', 'ccv3 should win over chara even when it comes later');
    assert.deepEqual(chunkTypes(new Uint8Array(await original.arrayBuffer())), ['pHYs', 'tEXt', 'tEXt', 'tEXt', 'IDAT', 'IEND']);

    const incoming = await readReplacementCard(makeJsonFile(replacement, 'new.json'));
    const output = prepareReplacementFile(incoming, '迁入书', { card: replacement, avatarPreview: preview });
    const outputPreview = await readReplacementCard(output);
    assert.equal(outputPreview.card.data.name, '替换卡');
    assert.equal(outputPreview.card.data.extensions.world, '迁入书');
    assert.deepEqual(outputPreview.card.data.extensions.other, '保留');
    assert.deepEqual(chunkTypes(new Uint8Array(await output.arrayBuffer())), ['pHYs', 'tEXt', 'tEXt', 'tEXt', 'IDAT', 'IEND']);
    assert.deepEqual(outputPreview.chunks.filter((item) => item.type !== 'IEND' && item.key !== 'chara' && item.key !== 'ccv3').map((item) => [...item.raw]), [
        [...ancillaryBefore], [...note], [...photo],
    ], 'non-card chunks retain their exact bytes and relative order');
    const cards = outputPreview.chunks.filter((item) => item.key === 'chara' || item.key === 'ccv3');
    assert.deepEqual(cards.map((item) => item.key), ['chara', 'ccv3']);
    assert.deepEqual(cards.map(metadataFromChunk), [outputPreview.card, outputPreview.card]);
});

test('iTXt-only cards keep readable metadata and valid CRCs when the binding is rewritten', async () => {
    const source = { spec: 'chara_card_v3', data: { name: 'iTXt source', extensions: { marker: true } } };
    const incoming = await readReplacementCard(png(iTXt('ccv3', cardText(source))));
    const prepared = prepareReplacementFile(incoming, 'iTXt merged book');
    const reread = await readReplacementCard(prepared);
    assert.equal(reread.card.data.extensions.world, 'iTXt merged book');
    assert.equal(reread.card.data.extensions.marker, true);
    assert.deepEqual(reread.chunks.filter((item) => item.key === 'ccv3').map((item) => item.type), ['iTXt']);
    assert.ok(reread.chunks.every((item) => item.crcValid), 'every written PNG chunk must retain a valid CRC');
});

test('damaged text metadata is skipped while a later sound tEXt card remains readable', async () => {
    const damagedCard = tEXt('ccv3', '%%not-valid-base64%%');
    const noSeparator = chunk('tEXt', encoder.encode('broken card metadata without NUL'));
    const damagedItext = chunk('iTXt', encoder.encode('chara\0\x01')); // truncated iTXt header
    const fallback = { data: { name: 'fallback card', extensions: {} } };
    const parsed = await readReplacementCard(png(damagedCard, noSeparator, damagedItext, tEXt('chara', cardText(fallback))));
    assert.equal(parsed.card.data.name, 'fallback card');
    assert.equal(parsed.chunks.length, 5, 'all source chunks through IEND remain represented for round trips');
});

test('PNG framing errors and damaged JSON inputs fail with stable user-facing errors', async () => {
    await assert.rejects(readReplacementCard(new File([new Uint8Array(24)], 'bad.png', { type: 'image/png' })), /PNG 文件格式不正确/);
    const incomplete = new Uint8Array([...SIGNATURE, ...chunk('tEXt', encoder.encode('chara\0x')).slice(0, 10)]);
    await assert.rejects(readReplacementCard(new File([incomplete], 'truncated.png', { type: 'image/png' })), /PNG 文件不完整/);
    await assert.rejects(readReplacementCard(new File(['{no json'], 'broken.json', { type: 'application/json' })), SyntaxError);
    await assert.rejects(readReplacementCard(new File(['abc'], 'ambiguous.bin', { type: 'application/octet-stream' })), /请选择本地 PNG 或 JSON/);
});

test('UID mapping uses exact content matches and explicit left-to-right migrations only', () => {
    const oldEntries = [
        { uid: 4, title: 'Old title A', content: 'shared body A' },
        { uid: 8, title: 'Old title B', content: 'shared body B' },
    ];
    const newEntries = [
        { uid: 5, title: 'Unrelated same-number entry', content: 'different body' },
        { uid: 14, title: 'Renamed A', content: 'shared body A' },
        { uid: 18, title: 'Renamed B', content: 'shared body B' },
    ];
    const map = buildReplacementWorldbookUidMap(oldEntries, newEntries, [
        { sourceSide: 'left', targetSide: 'right', sourceUid: 99, targetUid: 19 },
        { sourceSide: 'right', targetSide: 'left', sourceUid: 5, targetUid: 4 },
        { sourceSide: 'left', targetSide: 'right', sourceUid: 8, targetUid: 777 },
        { sourceSide: 'left', targetSide: 'left', sourceUid: 100, targetUid: 200 },
    ]);
    assert.deepEqual([...map], [['4', '14'], ['8', '777'], ['99', '19']]);
    assert.deepEqual([...getReplacementUidTargetSet({ entries: {
        a: { uid: 14 }, b: { uid: 18 }, c: { comment: 'implicit key UID' },
    } })].sort(), ['14', '18', 'c']);
});

test('fullwidth UID labels, multiple and nested comments rewrite mappings and same-number collisions safely', () => {
    const oldGreeting = 'before <!-- wrapper <!-- lore：4，5，6，4 --> inside -->'
        + ' and <!-- lore: 8, 8 --> <!-- exclude：5，8，9 --> after';
    const newGreeting = 'new opening';
    const oldCard = { data: { first_mes: oldGreeting } };
    const newCard = { data: { first_mes: newGreeting } };
    assert.deepEqual(parseReplacementGreetingReferences(oldGreeting), {
        loreUids: ['4', '5', '6', '8'],
        excludeUids: ['5', '8', '9'],
    });

    const uidMap = buildReplacementWorldbookUidMap(
        [
            { uid: 4, title: 'Old title A', content: 'shared body A' },
            { uid: 8, title: 'Old title B', content: 'shared body B' },
        ],
        [
            { uid: 5, title: 'Unrelated same-number entry', content: 'different body' },
            { uid: 14, title: 'Renamed A', content: 'shared body A' },
            { uid: 18, title: 'Renamed B', content: 'shared body B' },
        ],
    );
    const targetBook = { entries: {
        5: { uid: 5, comment: 'Unrelated same-number entry', content: 'different body' },
        14: { uid: 14, comment: 'Renamed A', content: 'shared body A' },
        18: { uid: 18, comment: 'Renamed B', content: 'shared body B' },
    } };
    const targetUids = getReplacementUidTargetSet(targetBook);
    const composed = composeReplacementCharacterCard({
        oldCard,
        newCard,
        parseTags: parseGreetingCommentTags,
        uidMap,
        targetUids,
        choices: { greetings: { 'g-o0-n0': 'old' } },
    });
    assert.equal(composed.card.data.first_mes,
        'before <!-- wrapper <!-- lore：14, 6 --> inside --> and <!-- lore: 18 --> <!-- exclude：18, 9 --> after');
    assert.deepEqual(composed.invalidGreetingUids.map(({ key, reason }) => ({ key, reason })), [
        { key: 'lore:5', reason: 'collision' },
        { key: 'lore:6', reason: 'missing' },
        { key: 'exclude:5', reason: 'collision' },
        { key: 'exclude:9', reason: 'missing' },
    ]);
});
