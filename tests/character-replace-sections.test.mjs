import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    alignReplacementGreetings, buildReplacementWorldbookUidMap, composeReplacementCharacterCard,
    getReplacementScriptSections, prepareReplacementFile, readReplacementCard,
} from '../src/character-replace-card.js';
import { parseGreetingCommentTags } from '../src/entry-groups/core.js';

const cardFile = (card, name = 'incoming.json') => new File([JSON.stringify(card)], name, { type: 'application/json' });

test('greeting alignment retains an old-only alternative at the end and remaps its annotations', async () => {
    const oldCard = {
        data: {
            first_mes: '<!-- title: opening -->\nOpening text <!-- lore: 4 -->',
            alternate_greetings: [
                '<!-- title: shared -->\nOld shared greeting <!-- lore: 4 -->',
                '<!-- title: legacy -->\nLegacy greeting <!-- exclude: 99 -->',
            ],
        },
    };
    const newCard = {
        data: {
            first_mes: '<!-- title: opening -->\nOpening text <!-- lore: 8 -->',
            alternate_greetings: [
                '<!-- title: shared -->\nNew shared greeting <!-- lore: 8 -->',
                '<!-- title: added -->\nAdded scene <!-- exclude: 9 -->',
            ],
        },
    };
    const rows = alignReplacementGreetings(oldCard, newCard, parseGreetingCommentTags);
    const shared = rows.find((row) => row.oldIndex === 1 && row.newIndex === 1);
    const legacy = rows.find((row) => row.oldIndex === 2 && row.newIndex === -1);
    assert.equal(shared.status, 'modified');
    assert.equal(legacy.status, 'oldOnly');

    const uidMap = buildReplacementWorldbookUidMap(
        [{ uid: 4, title: 'Entry A', content: 'same body' }],
        [{ uid: 8, title: 'Entry A', content: 'same body' }],
    );
    const result = composeReplacementCharacterCard({
        oldCard, newCard, parseTags: parseGreetingCommentTags, uidMap, targetUids: new Set(['8', '9']),
        choices: { greetings: { [shared.key]: 'old', [legacy.key]: 'old' } },
    });
    assert.match(result.card.data.alternate_greetings[0], /Old shared greeting/);
    assert.match(result.card.data.alternate_greetings[0], /<!-- lore: 8 -->/);
    assert.match(result.card.data.alternate_greetings[1], /Added scene/);
    assert.match(result.card.data.alternate_greetings[2], /Legacy greeting/);
    assert.match(result.card.data.alternate_greetings[2], /<!-- exclude: 99 -->/);
    assert.deepEqual(result.invalidGreetingUids.map((item) => item.key), ['exclude:99']);
});

test('greeting references report invalid ids while worldbook mappings include migrated old entries', () => {
    const uidMap = buildReplacementWorldbookUidMap(
        [{ uid: 2, title: 'Entry A', content: 'same body' }],
        [{ uid: 12, title: 'Entry A', content: 'same body' }],
        [{ sourceSide: 'left', sourceUid: '3', targetSide: 'right', targetUid: '13' }],
    );
    assert.equal(uidMap.get('2'), '12');
    assert.equal(uidMap.get('3'), '13');
    const composed = composeReplacementCharacterCard({
        oldCard: { data: { first_mes: '<!-- title: opening -->\n<!-- lore: 2, 3, 404 -->' } },
        newCard: { data: { first_mes: '' } }, parseTags: parseGreetingCommentTags,
        uidMap, targetUids: new Set(['12', '13']),
        choices: { greetings: { 'g-o0-n0': 'old' } },
    });
    assert.match(composed.card.data.first_mes, /<!-- lore: 12, 13, 404 -->/);
    assert.deepEqual(composed.invalidGreetingUids.map((item) => item.key), ['lore:404']);
});

test('settings, regex entries, and embedded scripts align by stable identity and allow retaining old data', () => {
    const oldCard = { data: {
        description: 'old description', personality: 'shared',
        extensions: {
            extra: 'keep extension',
            regex_scripts: [
                { id: 'rx-a', scriptName: 'Script A', findRegex: 'old pattern', replaceString: 'old result' },
                { id: 'rx-old', scriptName: 'Old Script', findRegex: 'old-only' },
            ],
            tavern_helper: { version: 2, scripts: [
                { type: 'script', id: 'th-a', name: 'Helper A', enabled: true, content: 'old helper', button: { label: 'old' }, data: { value: 1 } },
                { type: 'script', id: 'th-old', name: 'Old Helper', enabled: true, content: 'retained helper', button: {}, data: {} },
            ] },
        },
    } };
    const newCard = { data: {
        description: 'new description', personality: 'shared',
        extensions: {
            extra: 'keep extension',
            regex_scripts: [
                { id: 'rx-a', scriptName: 'Script A', findRegex: 'new pattern', replaceString: 'new result' },
                { id: 'rx-new', scriptName: 'New Script', findRegex: 'new-only' },
            ],
            tavern_helper: { version: 3, scripts: [
                { type: 'script', id: 'th-a', name: 'Helper A', enabled: false, content: 'new helper', button: { label: 'new' }, data: { value: 2 } },
                { type: 'script', id: 'th-new', name: 'New Helper', enabled: true, content: 'new-only', button: {}, data: {} },
            ] },
        },
    } };
    const sections = getReplacementScriptSections(oldCard, newCard);
    const oldRegex = sections.regex.find((row) => row.old?.id === 'rx-old');
    const changedRegex = sections.regex.find((row) => row.old?.id === 'rx-a');
    const oldHelper = sections.tavern.find((row) => row.old?.id === 'th-old');
    const changedHelper = sections.tavern.find((row) => row.old?.id === 'th-a');
    assert.equal(oldRegex.status, 'oldOnly');
    assert.equal(changedRegex.status, 'modified');
    assert.equal(sections.regex.find((row) => row.new?.id === 'rx-new').status, 'newOnly');
    assert.equal(oldHelper.status, 'oldOnly');
    assert.equal(changedHelper.status, 'modified');
    assert.equal(sections.tavern.find((row) => row.new?.id === 'th-new').status, 'newOnly');

    const result = composeReplacementCharacterCard({ oldCard, newCard, choices: {
        settings: { description: 'old' },
        scripts: {
            regex: { [changedRegex.key]: 'old', [oldRegex.key]: 'old' },
            tavern: { [changedHelper.key]: 'old', [oldHelper.key]: 'old' },
        },
    } });
    assert.equal(result.card.data.description, 'old description');
    assert.equal(result.card.data.personality, 'shared');
    assert.equal(result.card.data.extensions.extra, 'keep extension');
    assert.deepEqual(result.card.data.extensions.regex_scripts.map((item) => item.id), ['rx-a', 'rx-new', 'rx-old']);
    assert.equal(result.card.data.extensions.regex_scripts[0].findRegex, 'old pattern');
    assert.deepEqual(result.card.data.extensions.tavern_helper.scripts.map((item) => item.id), ['th-a', 'th-new', 'th-old']);
    assert.equal(result.card.data.extensions.tavern_helper.scripts[0].content, 'old helper');
    assert.equal(result.card.data.extensions.tavern_helper.version, 3);
});

test('final composed JSON writeback keeps unselected fields and binds the merged worldbook', async () => {
    const oldCard = { data: { description: 'old', extensions: { marker: { kept: true } } } };
    const newCard = { spec: 'card', data: { name: 'New card', description: 'new', extensions: { marker: { kept: true } }, character_book: { entries: [] } } };
    const composed = composeReplacementCharacterCard({ oldCard, newCard, choices: { settings: { description: 'old' } } });
    const preview = await readReplacementCard(cardFile(newCard));
    const written = JSON.parse(await prepareReplacementFile(preview, 'Merged book', { card: composed.card }).text());
    assert.equal(written.data.description, 'old');
    assert.deepEqual(written.data.extensions.marker, { kept: true });
    assert.equal(written.data.extensions.world, 'Merged book');
    assert.equal(Object.hasOwn(written.data, 'character_book'), false);
});

test('keeping the old avatar uses its PNG image chunks with the selected incoming card data', async () => {
    const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const chunk = (type, data) => {
        const raw = new Uint8Array(12 + data.length);
        new DataView(raw.buffer).setUint32(0, data.length);
        raw.set(new TextEncoder().encode(type), 4);
        raw.set(data, 8);
        return raw;
    };
    const metadata = (key, value) => new TextEncoder().encode(`${key}\0${value}`);
    const oldCard = { data: { name: 'Old', extensions: { marker: 'old' } } };
    const incomingCard = { data: { name: 'New', extensions: { marker: 'new' } } };
    const oldPng = new File([
        signature,
        chunk('tEXt', metadata('note', 'preserved-image-metadata')),
        chunk('tEXt', metadata('ccv3', Buffer.from(JSON.stringify(oldCard)).toString('base64'))),
        chunk('IEND', new Uint8Array()),
    ], 'avatar.png', { type: 'image/png' });
    const avatarPreview = await readReplacementCard(oldPng);
    const incoming = await readReplacementCard(cardFile(incomingCard));
    const written = await readReplacementCard(prepareReplacementFile(incoming, 'Merged book', { card: incomingCard, avatarPreview }));
    assert.equal(written.format, 'png');
    assert.equal(written.card.data.name, 'New');
    assert.equal(written.card.data.extensions.world, 'Merged book');
    assert.ok(written.chunks.some((item) => item.key === 'note'));
});

test('replacement dialog wires the three draft tabs, chat note, and unchecked avatar option', () => {
    const panel = readFileSync(new URL('../src/panel-character-replace.js', import.meta.url), 'utf8');
    assert.match(panel, /data-replace-section-tab="worldbook"/);
    assert.match(panel, /data-replace-section-tab="greetings"/);
    assert.match(panel, /data-replace-section-tab="settings"/);
    assert.match(panel, /原地替换会保留当前角色的全部历史聊天记录/);
    assert.match(panel, /data-wbo-replace-keep-avatar/);
    assert.match(panel, /commitReplacementCard\(source, incoming, right\.draft, \{ card: composition\.card, keepAvatar: keepOldAvatar \}\)/);
    assert.doesNotMatch(panel, /globalThis\.confirm\s*\(/);
});
