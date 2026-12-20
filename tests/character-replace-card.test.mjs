import assert from 'node:assert/strict';
import test from 'node:test';
import { createReplacementDraft, pairReplacementEntries, summarizeReplacementEntries, prepareReplacementFile, readReplacementCard } from '../src/character-replace-card.js';

const card = {
    spec: 'chara_card_v2', spec_version: '2.0',
    data: { name: '测试角色', extensions: { other: true }, character_book: { entries: [] } },
};

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

test('JSON preparation preserves card data and sets only the merged worldbook binding', async () => {
    const preview = await readReplacementCard(new File([JSON.stringify(card)], '角色.json'));
    const next = await prepareReplacementFile(preview, '合并书').text().then(JSON.parse);
    const { character_book: _removedEmbedded, ...restData } = card.data;
    assert.deepEqual(next, { ...card, data: { ...restData, extensions: { other: true, world: '合并书' } } });
    assert.equal(preview.card.data.extensions.world, undefined);
    await assert.rejects(readReplacementCard(new File(['{}'], '非角色.json')), /请选择带角色数据/);
});

test('PNG selects supported character metadata and can re-encode the binding', async () => {
    const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const makeChunk = (type, data) => {
        const blob = new Uint8Array(12 + data.length);
        new DataView(blob.buffer).setUint32(0, data.length);
        blob.set(Buffer.from(type), 4);
        blob.set(data, 8);
        new DataView(blob.buffer).setUint32(blob.length - 4, crc32(blob.subarray(4, blob.length - 4)));
        return blob;
    };
    const data = Buffer.from('chara\0' + Buffer.from(JSON.stringify(card)).toString('base64'));
    const file = new File([signature, makeChunk('tEXt', data), makeChunk('IEND', Buffer.alloc(0))], '新卡.png');
    const preview = await readReplacementCard(file);
    assert.equal(preview.card.data.name, card.data.name);
    const output = await readReplacementCard(prepareReplacementFile(preview, '合并书'));
    assert.equal(output.card.data.extensions.world, '合并书');
    assert.equal(output.card.data.extensions.other, true);
    await assert.rejects(readReplacementCard(new File([signature], '截断.png')), /不完整/);
});

test('draft transfer preserves raw flags, allocates a new uid, and leaves the base unmodified', () => {
    const extract = (data) => Object.values(data.entries).map(entry => ({ uid: entry.uid, title: entry.comment }));
    const old = { entries: { 0: { uid: 0, comment: '旧稿', content: '旧正文', cooldown: 4, displayIndex: 0 } } };
    const incoming = { entries: { 0: { uid: 0, comment: '新稿', content: '新正文', displayIndex: 0 } } };
    const left = createReplacementDraft(old);
    const right = createReplacementDraft(incoming);
    assert.deepEqual(pairReplacementEntries(extract(left.draft), extract(right.draft)).map(p => [p.left?.title, p.right?.title]),
        [['旧稿', undefined], [undefined, '新稿']]);
    assert.deepEqual(right.add({ content: '旧稿迁移' }, left.raw(0)), { ok: true, uid: '1' });
    assert.equal(right.draft.entries[1].cooldown, 4);
    assert.equal(right.draft.entries[1].content, '旧稿迁移');
    assert.deepEqual(left.add({ content: '新稿迁移' }, right.raw(0)), { ok: true, uid: '1' });
    assert.equal(left.draft.entries[1].content, '新稿迁移');
    assert.equal(old.entries[1], undefined);
    assert.equal(incoming.entries[1], undefined);
});

test('replacement drafts reject duplicate effective UIDs before entries can target the wrong row', () => {
    const payload = { entries: {
        a: { uid: 7, comment: 'A', content: 'apple' },
        b: { uid: 7, comment: 'B', content: 'melon' },
    } };
    assert.throws(() => createReplacementDraft(payload), (error) => {
        assert.match(error.message, /重复的条目 UID 7/);
        assert.match(error.message, /键「a」和「b」/);
        return true;
    });
});

test('stitch overview separates only-old, only-new and changed entries from identical entries', () => {
    const left = [
        { uid: 0, title: '相同', content: '甲\r\n乙' },
        { uid: 1, title: '旧名称', content: '正文保留' },
        { uid: 2, title: '触发改变', content: '设置正文', keys: ['旧'] },
        { uid: 3, title: '旧卡独有', content: '旧内容' },
    ];
    const right = [
        { uid: 5, title: '相同', content: '甲\n乙' },
        { uid: 6, title: '新名称', content: '正文保留' },
        { uid: 7, title: '触发改变', content: '设置正文', keys: ['新'] },
        { uid: 8, title: '新卡独有', content: '新内容' },
    ];
    const pairs = pairReplacementEntries(left, right);
    assert.deepEqual(pairs.map(({ left, right, status }) => [left?.uid, right?.uid, status]), [
        ['2', '7', 'modified'], ['1', '6', 'modified'], ['3', undefined, 'oldOnly'], [undefined, '8', 'newOnly'], ['0', '5', 'same'],
    ]);
    assert.deepEqual(summarizeReplacementEntries(pairs), { same: 1, modified: 2, oldOnly: 1, newOnly: 1 });
    assert.deepEqual(summarizeReplacementEntries([]), { same: 0, modified: 0, oldOnly: 0, newOnly: 0 });
});
