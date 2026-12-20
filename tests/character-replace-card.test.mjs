import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGreetingCommentTags } from '../src/entry-groups/core.js';
import { alignReplacementGreetings, compareReplacementSettings, composeReplacementCharacterCard, createReplacementDraft, getReplacementScriptSections, normalizeLineEndings, pairReplacementEntries, summarizeReplacementEntries, prepareReplacementFile, readReplacementCard } from '../src/character-replace-card.js';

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

test('unrelated alternates never pair by leftover position, even with missing titles', () => {
    for (const [leftTitle, rightTitle] of [['', ''], ['故乡', ''], ['', '海底'], ['故乡', '海底']]) {
        const oldText = (leftTitle ? `<!-- title: ${leftTitle} -->` : '') + '小镇的石板路上，落满了金黄的银杏叶。';
        const newText = (rightTitle ? `<!-- title: ${rightTitle} -->` : '') + '深潜器打开探照灯，扫描远处鲸群。';
        const oldCard = { data: { first_mes: '<!-- title: 故乡 -->日出', alternate_greetings: [oldText] } };
        const newCard = { data: { first_mes: '<!-- title: 海底 -->星夜', alternate_greetings: [newText] } };
        const rows = alignReplacementGreetings(oldCard, newCard, parseGreetingCommentTags);
        assert.deepEqual(rows.map(({ oldIndex, newIndex, status }) => [oldIndex, newIndex, status]), [
            [0, 0, 'modified'], [-1, 1, 'newOnly'], [1, -1, 'oldOnly'],
        ]);
        assert.equal(rows[0].title, '首条开场白');
        const result = composeReplacementCharacterCard({
            oldCard, newCard, parseTags: parseGreetingCommentTags, choices: { greetings: { [rows[2].key]: 'old' } },
        });
        assert.deepEqual(result.card.data.alternate_greetings, [newText, oldText]);
    }
});

test('title and sufficiently similar untagged body still pair across reordered alternatives', () => {
    const body = '沿着安静的小路走到尽头，你看见一座刚修建完成的红色小木屋。';
    const oldCard = { data: { alternate_greetings: [body, '<!-- title: 车站 -->春雨', '…'] } };
    const newCard = { data: { alternate_greetings: ['<!-- title: 车站 -->秋风', body.replace('红色', '蓝色'), '…'] } };
    const rows = alignReplacementGreetings(oldCard, newCard, parseGreetingCommentTags);
    assert.deepEqual(rows.map(({ oldIndex, newIndex, status }) => [oldIndex, newIndex, status]), [
        [0, 0, 'same'], [2, 1, 'modified'], [1, 2, 'modified'], [3, 3, 'same'],
    ]);
});

test('CRLF and LF are equivalent for greeting alignment and character settings', () => {
    assert.equal(normalizeLineEndings('甲\r\n乙\r丙'), '甲\n乙\n丙');
    const oldCard = { data: { first_mes: '首段\r\n次段', description: '描述甲\r\n描述乙', scenario: '场景' } };
    const newCard = { data: { first_mes: '首段\n次段', description: '描述甲\n描述乙', scenario: '新场景' } };
    const greetings = alignReplacementGreetings(oldCard, newCard);
    assert.equal(greetings[0].status, 'same');
    assert.deepEqual(compareReplacementSettings(oldCard, newCard).map(({ field }) => field), ['scenario']);
});

test('CRLF and LF are equivalent inside regex and embedded-script fields', () => {
    const oldCard = { data: { extensions: {
        regex_scripts: [{ id: 'r', scriptName: 'Regex', findRegex: '甲\r\n乙' }],
        tavern_helper: { scripts: [{ type: 'script', id: 's', name: 'Helper', content: '<p>甲</p>\r\n乙' }] },
    } } };
    const newCard = { data: { extensions: {
        regex_scripts: [{ id: 'r', scriptName: 'Regex', findRegex: '甲\n乙' }],
        tavern_helper: { scripts: [{ type: 'script', id: 's', name: 'Helper', content: '<p>甲</p>\n乙' }] },
    } } };
    const sections = getReplacementScriptSections(oldCard, newCard);
    assert.equal(sections.regex[0].status, 'same');
    assert.equal(sections.tavern[0].status, 'same');
});

test('new-only greetings and scripts can be skipped and mes_example can retain the old value', () => {
    const oldCard = { data: {
        first_mes: '旧首条', mes_example: '旧示例对话', extensions: { regex_scripts: [], tavern_helper: { scripts: [] } },
    } };
    const newCard = { data: {
        first_mes: '新首条', mes_example: '新版示例对话',
        alternate_greetings: ['新增备选开场白'],
        extensions: {
            regex_scripts: [{ id: 'new-rx', scriptName: '新增正则', findRegex: 'a' }],
            tavern_helper: { scripts: [{ type: 'script', id: 'new-th', name: '新增内置脚本', content: 'script' }] },
        },
    } };
    const greetings = alignReplacementGreetings(oldCard, newCard);
    const addedGreeting = greetings.find(row => row.status === 'newOnly');
    const sections = getReplacementScriptSections(oldCard, newCard);
    const composed = composeReplacementCharacterCard({
        oldCard, newCard,
        choices: {
            greetings: { [addedGreeting.key]: 'skip' },
            settings: { mes_example: 'old' },
            scripts: { regex: { [sections.regex[0].key]: 'skip' }, tavern: { [sections.tavern[0].key]: 'skip' } },
        },
    });
    assert.deepEqual(composed.card.data.alternate_greetings, [], 'a skipped added alternate is removed from the new card');
    assert.equal(composed.card.data.mes_example, '旧示例对话');
    assert.deepEqual(composed.card.data.extensions.regex_scripts, []);
    assert.deepEqual(composed.card.data.extensions.tavern_helper.scripts, []);

    const firstGreeting = composeReplacementCharacterCard({
        oldCard: { data: {} }, newCard: { data: { first_mes: 'first', alternate_greetings: ['alt'] } },
        choices: { greetings: { 'g-o-1-n0': 'skip', 'g-o-1-n1': 'skip' } },
    });
    assert.equal(firstGreeting.card.data.first_mes, 'first', 'the first greeting cannot be skipped');
    assert.deepEqual(firstGreeting.card.data.alternate_greetings, []);
});
