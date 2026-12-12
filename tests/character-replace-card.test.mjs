import assert from 'node:assert/strict';
import test from 'node:test';
import { createReplacementDraft, pairReplacementEntries, prepareReplacementFile, readReplacementCard } from '../src/character-replace-card.js';

const card = {
    spec: 'chara_card_v2', spec_version: '2.0',
    data: { name: '测试角色', extensions: { other: true }, character_book: { entries: [] } },
};

test('JSON preparation preserves card data and sets only the merged worldbook binding', async () => {
    const preview = await readReplacementCard(new File([JSON.stringify(card)], '角色.json'));
    const next = await prepareReplacementFile(preview, '合并书').text().then(JSON.parse);
    assert.deepEqual(next, { ...card, data: { ...card.data, extensions: { other: true, world: '合并书' } } });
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
    const left = createReplacementDraft(old, extract);
    const right = createReplacementDraft(incoming, extract);
    assert.deepEqual(pairReplacementEntries([...left.entries.values()], [...right.entries.values()]).map(p => [p.left?.title, p.right?.title]),
        [['旧稿', undefined], [undefined, '新稿']]);
    assert.deepEqual(right.add({ content: '旧稿迁移' }, left.raw(0)), { ok: true, uid: '1' });
    assert.equal(right.draft.entries[1].cooldown, 4);
    assert.equal(right.draft.entries[1].content, '旧稿迁移');
    assert.deepEqual(left.add({ content: '新稿迁移' }, right.raw(0)), { ok: true, uid: '1' });
    assert.equal(left.draft.entries[1].content, '新稿迁移');
    assert.equal(old.entries[1], undefined);
    assert.equal(incoming.entries[1], undefined);
});
