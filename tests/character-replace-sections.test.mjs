import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    alignReplacementGreetings, buildReplacementWorldbookUidMap, compareReplacementSettings, composeReplacementCharacterCard,
    getReplacementScriptSections, prepareReplacementFile, readReplacementCard,
} from '../src/character-replace-card.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { mountReplacementSections } from '../src/character-replace-sections.js';
import { parseGreetingCommentTags } from '../src/entry-groups/core.js';

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

const cardFile = (card, name = 'incoming.json') => new File([JSON.stringify(card)], name, { type: 'application/json' });

function createMockSectionRoot() {
    class MockElement {
        constructor(dataset) { this.dataset = dataset; this.hidden = false; this.focused = false; }
        closest(selector) { return selector === '[data-section-choice]' && this.dataset.sectionChoice ? this : null; }
        focus() { this.focused = true; }
    }
    return {
        buttons: [], sections: [], html: '', renders: 0, listeners: new Map(),
        set innerHTML(html) {
            this.renders++;
            this.html = html;
            this.buttons = [...html.matchAll(/<button\b([^>]*)>/g)].map(([, raw]) => {
                const dataset = {};
                for (const [, key, value] of raw.matchAll(/\b(data-[\w-]+)="([^"]*)"/g)) {
                    const property = key.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
                    dataset[property] = value;
                }
                return new MockElement(dataset);
            });
            this.sections = [...html.matchAll(/<section\b[^>]*data-replace-section-body="([^"]+)"[^>]*>/g)]
                .map(([, view]) => ({ dataset: { replaceSectionBody: view }, hidden: false }));
        },
        get innerHTML() { return this.html; },
        addEventListener(type, listener) { this.listeners.set(type, listener); },
        querySelectorAll(selector) {
            if (selector === '[data-section-choice]') return this.buttons;
            if (selector === '[data-replace-section-body]') return this.sections;
            return [];
        },
        contains(element) { return this.buttons.includes(element); },
        click(button) { this.listeners.get('click')?.({ target: button }); },
        choose(section, key, value) {
            const button = this.buttons.find((item) => item.dataset.sectionChoice === section
                && item.dataset.choiceKey === key && item.dataset.choiceValue === value);
            assert.ok(button, `missing ${section}:${key}:${value} button`);
            this.click(button);
        },
    };
}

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

test('section choice clicks preserve greetings, settings, regex, and embedded-script selections separately', () => {
    const oldCard = { data: {
        first_mes: 'old opening', description: 'old description',
        extensions: {
            regex_scripts: [{ id: 'rx-a', scriptName: 'Regex A', findRegex: 'old regex' }],
            tavern_helper: { scripts: [{ type: 'script', id: 'th-a', name: 'Helper A', content: 'old helper' }] },
        },
    } };
    const newCard = { data: {
        first_mes: 'new opening', description: 'new description',
        extensions: {
            regex_scripts: [{ id: 'rx-a', scriptName: 'Regex A', findRegex: 'new regex' }],
            tavern_helper: { scripts: [{ type: 'script', id: 'th-a', name: 'Helper A', content: 'new helper' }] },
        },
    } };
    const sections = getReplacementScriptSections(oldCard, newCard);
    const root = createMockSectionRoot();
    const mounted = mountReplacementSections(root, { oldCard, newCard, parseTags: parseGreetingCommentTags });
    assert.equal(mounted.hasChanges(), false, 'unselected replacement choices start at the default');
    const firstRenderCount = root.renders;
    root.choose('greetings', 'g-o0-n0', 'old');
    root.choose('greetings', 'g-o0-n0', 'old');
    assert.equal(root.renders, firstRenderCount, 'a choice updates only its own controls without rerendering the section model');
    assert.equal(mounted.getChoices().greetings['g-o0-n0'], 'old', 'repeating the selected old choice must not switch to new');
    root.choose('settings', 'description', 'old');
    root.choose('regex', sections.regex[0].key, 'old');
    root.choose('tavern', sections.tavern[0].key, 'old');
    assert.equal(mounted.hasChanges(), true);

    assert.deepEqual(mounted.getChoices(), {
        greetings: { 'g-o0-n0': 'old' },
        settings: { description: 'old' },
        scripts: {
            regex: { [sections.regex[0].key]: 'old' },
            tavern: { [sections.tavern[0].key]: 'old' },
        },
    });
    const composed = composeReplacementCharacterCard({ oldCard, newCard, choices: mounted.getChoices() });
    assert.equal(composed.card.data.first_mes, 'old opening');
    assert.equal(composed.card.data.description, 'old description');
    assert.equal(composed.card.data.extensions.regex_scripts[0].findRegex, 'old regex');
    assert.equal(composed.card.data.extensions.tavern_helper.scripts[0].content, 'old helper');
    root.choose('greetings', 'g-o0-n0', 'new');
    root.choose('settings', 'description', 'new');
    root.choose('regex', sections.regex[0].key, 'new');
    root.choose('tavern', sections.tavern[0].key, 'new');
    assert.equal(mounted.hasChanges(), false, 'restoring every section to its default must clear the dirty state');
    mounted.destroy();
});

test('same-content greeting reference changes remain visible with invalid source-side warnings', () => {
    const greeting = '<!-- lore: 4 -->hello';
    const oldCard = { data: { first_mes: greeting } };
    const newCard = { data: { first_mes: greeting } };
    const uidMap = buildReplacementWorldbookUidMap(
        [{ uid: 4, title: 'Removed entry', content: 'removed body' }],
        [{ uid: 4, title: 'Unrelated entry', content: 'different body' }, { uid: 8, title: 'Other entry', content: 'other body' }],
    );
    assert.equal(uidMap.has('4'), false);
    const root = createMockSectionRoot();
    const mounted = mountReplacementSections(root, {
        oldCard, newCard, parseTags: parseGreetingCommentTags, uidMap,
        targetBook: { entries: [
            { uid: 4, comment: 'Unrelated entry', content: 'different body' },
            { uid: 8, comment: 'Other entry', content: 'other body' },
        ] },
    });
    assert.equal(mounted.getCounts().greetings, 1);
    assert.match(root.html, /同号碰撞 UID 4/);
    assert.match(root.html, /Unrelated entry/);
    assert.match(root.html, /替换时将清除此引用/);
    assert.match(root.html, /role="alert"/);
    root.choose('greetings', 'g-o0-n0', 'old');
    const composed = composeReplacementCharacterCard({
        oldCard, newCard, parseTags: parseGreetingCommentTags, uidMap, targetUids: new Set(['4', '8']),
        choices: mounted.getChoices(),
    });
    assert.equal(composed.card.data.first_mes, 'hello', 'a colliding lore UID must be removed so it cannot activate the unrelated target entry');
    assert.deepEqual(composed.invalidGreetingUids.map(({ key, reason }) => ({ key, reason })), [{ key: 'lore:4', reason: 'collision' }]);
    mounted.destroy();
});

test('greeting reference rendering uses a simplified entry fallback when target entries have no title', () => {
    const oldCard = { data: { first_mes: '<!-- lore: 4 -->Hello' } };
    const newCard = { data: { first_mes: 'New hello' } };
    const root = createMockSectionRoot();
    const mounted = mountReplacementSections(root, {
        oldCard, newCard, parseTags: parseGreetingCommentTags,
        uidMap: new Map([['4', '8']]),
        targetBook: { entries: [{ uid: 8, content: 'Target body' }] },
    });
    assert.match(root.html, /条目 #8/);
    assert.doesNotMatch(root.html, /條目 #8/);
    mounted.destroy();
});

test('identical stale greeting annotations produce a warning and cannot map to a different target uid', () => {
    const greeting = '<!-- lore: 4 -->hello';
    const oldCard = { data: { first_mes: greeting } };
    const newCard = { data: { first_mes: greeting } };
    const uidMap = buildReplacementWorldbookUidMap(
        [{ uid: 4, title: 'Removed entry', content: 'old body' }],
        [{ uid: 8, title: 'Unrelated entry', content: 'target body' }],
    );
    const root = createMockSectionRoot();
    const mounted = mountReplacementSections(root, {
        oldCard, newCard, parseTags: parseGreetingCommentTags, uidMap,
        targetBook: { entries: [{ uid: 8, comment: 'Unrelated entry', content: 'target body' }] },
    });
    assert.equal(mounted.getCounts().greetings, 1);
    assert.match(root.html, /未映射 UID 4/);
    assert.match(root.html, /替换时保留原注释/);
    root.choose('greetings', 'g-o0-n0', 'old');
    const composed = composeReplacementCharacterCard({
        oldCard, newCard, parseTags: parseGreetingCommentTags, uidMap, targetUids: new Set(['8']),
        choices: mounted.getChoices(),
    });
    assert.equal(composed.card.data.first_mes, greeting);
    assert.deepEqual(composed.invalidGreetingUids.map(({ key, reason }) => ({ key, reason })), [{ key: 'lore:4', reason: 'missing' }]);
    mounted.destroy();
});

test('old lore and exclude tags remove same-number collisions but preserve missing ids and mapped ids', () => {
    const oldGreeting = '<!-- lore: 4, 5, 6 -->Hello <!-- exclude: 4 -->';
    const oldCard = { data: { first_mes: oldGreeting } };
    const newCard = { data: { first_mes: 'New hello' } };
    const root = createMockSectionRoot();
    const mounted = mountReplacementSections(root, {
        oldCard, newCard, parseTags: parseGreetingCommentTags,
        uidMap: new Map([['5', '8']]),
        targetBook: { entries: [
            { uid: 4, comment: 'Unrelated target entry', content: 'different body' },
            { uid: 8, comment: 'Mapped target entry', content: 'same body' },
        ] },
    });
    assert.match(root.html, /同号碰撞 UID 4/);
    assert.match(root.html, /未映射 UID 6/);
    root.choose('greetings', 'g-o0-n0', 'old');
    const composed = composeReplacementCharacterCard({
        oldCard, newCard, parseTags: parseGreetingCommentTags,
        uidMap: new Map([['5', '8']]), targetUids: new Set(['4', '8']),
        choices: mounted.getChoices(),
    });
    assert.equal(composed.card.data.first_mes, '<!-- lore: 8, 6 -->Hello ');
    assert.deepEqual(composed.invalidGreetingUids.map(({ key, reason }) => ({ key, reason })), [
        { key: 'lore:4', reason: 'collision' },
        { key: 'lore:6', reason: 'missing' },
        { key: 'exclude:4', reason: 'collision' },
    ]);
    mounted.destroy();
});

test('every repeated lore and exclude annotation is previewed, counted, and cleared', () => {
    const greeting = '<!-- lore: 4 --><!-- lore: 4 -->hello<!-- exclude: 4 --><!-- exclude: 4 -->';
    const oldCard = { data: { first_mes: greeting } };
    const newCard = { data: { first_mes: greeting } };
    const root = createMockSectionRoot();
    const mounted = mountReplacementSections(root, {
        oldCard, newCard, parseTags: parseGreetingCommentTags,
        uidMap: new Map(),
        targetBook: { entries: [{ uid: 4, comment: 'Unrelated entry', content: 'target body' }] },
    });
    assert.equal(root.html.match(/同号碰撞 UID 4/g)?.length, 4, 'preview must expose each repeated lore/exclude annotation');
    root.choose('greetings', 'g-o0-n0', 'old');
    const composed = composeReplacementCharacterCard({
        oldCard, newCard, parseTags: parseGreetingCommentTags, uidMap: new Map(), targetUids: new Set(['4']),
        choices: mounted.getChoices(),
    });
    assert.equal(composed.card.data.first_mes, 'hello');
    assert.deepEqual(composed.invalidGreetingUids.map(({ key, reason }) => ({ key, reason })), [
        { key: 'lore:4', reason: 'collision' },
        { key: 'lore:4', reason: 'collision' },
        { key: 'exclude:4', reason: 'collision' },
        { key: 'exclude:4', reason: 'collision' },
    ]);
    mounted.destroy();
});

test('separate fullwidth lore annotations map each different UID independently', () => {
    const oldGreeting = '<!-- lore：4，5 -->hello<!-- lore: 6 -->';
    const newGreeting = '<!-- lore：14，15 -->hello<!-- lore: 16 -->';
    const oldCard = { data: { first_mes: oldGreeting } };
    const newCard = { data: { first_mes: newGreeting } };
    const uidMap = new Map([['4', '14'], ['5', '15'], ['6', '16']]);
    const root = createMockSectionRoot();
    const mounted = mountReplacementSections(root, {
        oldCard, newCard, parseTags: parseGreetingCommentTags, uidMap,
        targetBook: { entries: [
            { uid: 14, comment: 'Mapped 14', content: 'a' },
            { uid: 15, comment: 'Mapped 15', content: 'b' },
            { uid: 16, comment: 'Mapped 16', content: 'c' },
        ] },
    });
    assert.match(root.html, /Mapped 14/);
    assert.match(root.html, /Mapped 15/);
    assert.match(root.html, /Mapped 16/);
    root.choose('greetings', 'g-o0-n0', 'old');
    const composed = composeReplacementCharacterCard({
        oldCard, newCard, parseTags: parseGreetingCommentTags, uidMap, targetUids: new Set(['14', '15', '16']),
        choices: mounted.getChoices(),
    });
    assert.equal(composed.card.data.first_mes, '<!-- lore：14, 15 -->hello<!-- lore: 16 -->');
    assert.deepEqual(composed.invalidGreetingUids, []);
    mounted.destroy();
});

test('lore annotations after a long title are previewed and collision-cleaned past the shared parser limit', () => {
    const longTitle = `<!-- title: ${'长'.repeat(1300)} -->`;
    const greeting = `${longTitle}<!-- lore: 4 -->hello`;
    const oldCard = { data: { first_mes: greeting } };
    const newCard = { data: { first_mes: greeting } };
    const root = createMockSectionRoot();
    const mounted = mountReplacementSections(root, {
        oldCard, newCard, parseTags: parseGreetingCommentTags, uidMap: new Map(),
        targetBook: { entries: [{ uid: 4, comment: 'Unrelated entry', content: 'target body' }] },
    });
    assert.equal(mounted.getCounts().greetings, 1, 'the reference beyond character 1200 must keep this greeting visible');
    assert.match(root.html, /同号碰撞 UID 4/);
    root.choose('greetings', 'g-o0-n0', 'old');
    const composed = composeReplacementCharacterCard({
        oldCard, newCard, parseTags: parseGreetingCommentTags, uidMap: new Map(), targetUids: new Set(['4']),
        choices: mounted.getChoices(),
    });
    assert.equal(composed.card.data.first_mes, `${longTitle}hello`);
    assert.deepEqual(composed.invalidGreetingUids.map(({ key, reason }) => ({ key, reason })), [{ key: 'lore:4', reason: 'collision' }]);
    mounted.destroy();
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

test('restoring an old-only greeting to skip clears the replacement selection dirty state', () => {
    const oldCard = { data: { first_mes: 'old opening', alternate_greetings: ['old-only scene'] } };
    const newCard = { data: { first_mes: 'new opening', alternate_greetings: [] } };
    const root = createMockSectionRoot();
    const mounted = mountReplacementSections(root, { oldCard, newCard, parseTags: parseGreetingCommentTags });
    assert.equal(mounted.hasChanges(), false);
    root.choose('greetings', 'g-o1-n-1', 'old');
    assert.equal(mounted.hasChanges(), true);
    root.choose('greetings', 'g-o1-n-1', 'skip');
    assert.equal(mounted.hasChanges(), false, 'skipping the old-only greeting restores the default');
    mounted.destroy();
});

test('old direct tavern scripts stay optional while folder-only and nested folders survive merge', () => {
    const oldCard = { data: { extensions: { tavern_helper: { version: 1, scripts: [
        { type: 'script', id: 'old-direct', name: 'Old direct', content: 'keep only when selected' },
    ] } } } };
    const newFolder = {
        type: 'folder', id: 'folder-new', name: 'New folder', children: [
            { type: 'folder', id: 'nested-folder', name: 'Nested', children: [
                { type: 'script', id: 'nested-new', name: 'Nested new', content: 'preserve nested script' },
            ] },
        ],
    };
    const newCard = { data: { extensions: { tavern_helper: { version: 2, scripts: [newFolder] } } } };
    const sections = getReplacementScriptSections(oldCard, newCard);
    const oldOnly = sections.tavern.find((row) => row.old?.id === 'old-direct');
    assert.equal(oldOnly.status, 'oldOnly');
    const defaultResult = composeReplacementCharacterCard({ oldCard, newCard });
    assert.deepEqual(defaultResult.card.data.extensions.tavern_helper.scripts, [newFolder]);
    const appendedResult = composeReplacementCharacterCard({
        oldCard, newCard, choices: { scripts: { tavern: { [oldOnly.key]: 'old' } } },
    });
    assert.equal(appendedResult.card.data.extensions.tavern_helper.scripts[0].type, 'folder');
    assert.deepEqual(appendedResult.card.data.extensions.tavern_helper.scripts[0].children, newFolder.children);
    assert.equal(appendedResult.card.data.extensions.tavern_helper.scripts[1].id, 'old-direct');
});

test('retained old scripts survive a direct-array to wrapped-script-container change', () => {
    const oldCard = { data: { extensions: { tavern_helper: [
        { type: 'script', id: 'old-direct', name: 'Old direct', content: 'retain' },
    ] } } };
    const newCard = { data: { extensions: { tavern_helper: { version: 2, scripts: [
        { type: 'script', id: 'new-direct', name: 'New direct', content: 'keep new' },
    ] } } } };
    const sections = getReplacementScriptSections(oldCard, newCard);
    const oldOnly = sections.tavern.find((row) => row.old?.id === 'old-direct');
    assert.equal(oldOnly.status, 'oldOnly');
    const result = composeReplacementCharacterCard({
        oldCard, newCard, choices: { scripts: { tavern: { [oldOnly.key]: 'old' } } },
    });
    assert.deepEqual(result.card.data.extensions.tavern_helper.scripts.map((item) => item.id), ['new-direct', 'old-direct']);
});

test('retained old direct scripts append to a new helper array without flattening its folders', () => {
    const oldScript = { type: 'script', id: 'keep', name: 'Keep', content: 'old script' };
    const newFolder = {
        type: 'folder', name: 'root', scripts: [{ type: 'script', id: 'N', name: 'New', content: 'new script' }],
    };
    const oldCard = { data: { extensions: { tavern_helper: [oldScript] } } };
    const newCard = { data: { extensions: { tavern_helper: [newFolder] } } };
    const oldOnly = getReplacementScriptSections(oldCard, newCard).tavern.find((row) => row.old?.id === 'keep');
    const result = composeReplacementCharacterCard({
        oldCard, newCard, choices: { scripts: { tavern: { [oldOnly.key]: 'old' } } },
    });
    assert.deepEqual(result.card.data.extensions.tavern_helper, [newFolder, oldScript]);
});

test('retained old direct scripts append beside new helper folders and keep nested arrays intact', () => {
    const oldScript = { type: 'script', id: 'keep', name: 'Keep', content: 'old script' };
    const newFolder = {
        type: 'folder', name: 'root', scripts: [{ type: 'script', id: 'N', name: 'New', content: 'new script' }],
    };
    const oldCard = { data: { extensions: { tavern_helper: [oldScript] } } };
    const newCard = { data: { extensions: { tavern_helper: { folders: [newFolder], marker: true } } } };
    const oldOnly = getReplacementScriptSections(oldCard, newCard).tavern.find((row) => row.old?.id === 'keep');
    const result = composeReplacementCharacterCard({
        oldCard, newCard, choices: { scripts: { tavern: { [oldOnly.key]: 'old' } } },
    });
    assert.deepEqual(result.card.data.extensions.tavern_helper, { folders: [newFolder], marker: true, scripts: [oldScript] });
});

test('keeping a missing old setting deletes the new card field', () => {
    const oldCard = { data: { name: 'Old' } };
    const newCard = { data: { name: 'New', description: 'new description' } };
    const setting = compareReplacementSettings(oldCard, newCard).find((item) => item.field === 'description');
    assert.equal(setting.oldValue, '（未设置）');
    const result = composeReplacementCharacterCard({
        oldCard, newCard, choices: { settings: { description: 'old' } },
    });
    assert.equal(Object.hasOwn(result.card.data, 'description'), false);
});

test('sparse object keys provide implicit UIDs for greeting references', () => {
    const oldCard = { data: { first_mes: '<!-- lore: 42 -->old greeting' } };
    const newCard = { data: { first_mes: 'new greeting' } };
    const root = createMockSectionRoot();
    const mounted = mountReplacementSections(root, {
        oldCard, newCard, parseTags: parseGreetingCommentTags,
        uidMap: new Map([['42', '42']]),
        targetBook: { entries: { 42: { comment: 'Sparse target', content: 'target body' } } },
    });
    assert.match(root.html, /Sparse target/);
    assert.doesNotMatch(root.html, /未映射 UID 42/);
    mounted.destroy();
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
        new DataView(raw.buffer).setUint32(raw.length - 4, crc32(raw.subarray(4, raw.length - 4)));
        return raw;
    };
    const metadata = (key, value) => new TextEncoder().encode(`${key}\0${value}`);
    const oldCard = { data: { name: 'Old', extensions: { marker: 'old' } } };
    const incomingCard = { data: { name: 'New', extensions: { marker: 'new' } } };
    const oldPng = new File([
        signature,
        chunk('tEXt', metadata('note', 'preserved-image-metadata')),
        chunk('tEXt', metadata('chara', Buffer.from(JSON.stringify(oldCard)).toString('base64'))),
        chunk('tEXt', metadata('ccv3', Buffer.from(JSON.stringify(oldCard)).toString('base64'))),
        chunk('IEND', new Uint8Array()),
    ], 'avatar.png', { type: 'image/png' });
    const avatarPreview = await readReplacementCard(oldPng);
    const incoming = await readReplacementCard(cardFile(incomingCard));
    const prepared = prepareReplacementFile(incoming, 'Merged book', { card: incomingCard, avatarPreview });
    const written = await readReplacementCard(prepared);
    assert.equal(written.format, 'png');
    assert.equal(written.card.data.name, 'New');
    assert.equal(written.card.data.extensions.world, 'Merged book');
    assert.ok(written.chunks.some((item) => item.key === 'note'));
    const metadataChunks = written.chunks.filter((item) => item.key === 'chara' || item.key === 'ccv3');
    assert.deepEqual(metadataChunks.map((item) => item.key), ['chara', 'ccv3']);
    const decodedMetadata = metadataChunks.map((item) => JSON.parse(Buffer.from(
        new TextDecoder().decode(item.data.subarray(item.separator + 1)), 'base64',
    ).toString('utf8')));
    assert.deepEqual(decodedMetadata[0], decodedMetadata[1], 'V2 chara and V3 ccv3 blocks must contain the same replacement card');
    assert.equal(decodedMetadata[0].data.extensions.world, 'Merged book');
});

test('keeping a chara-only old PNG with JSON input adds a matching ccv3 block', async () => {
    const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const chunk = (type, data) => {
        const raw = new Uint8Array(12 + data.length);
        new DataView(raw.buffer).setUint32(0, data.length);
        raw.set(new TextEncoder().encode(type), 4);
        raw.set(data, 8);
        new DataView(raw.buffer).setUint32(raw.length - 4, crc32(raw.subarray(4, raw.length - 4)));
        return raw;
    };
    const oldCard = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Old', extensions: {} } };
    const incomingCard = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'New', extensions: {} } };
    const oldPng = new File([
        signature,
        chunk('tEXt', new TextEncoder().encode(`chara\0${Buffer.from(JSON.stringify(oldCard)).toString('base64')}`)),
        chunk('IEND', new Uint8Array()),
    ], 'avatar.png', { type: 'image/png' });
    const avatarPreview = await readReplacementCard(oldPng);
    const incoming = await readReplacementCard(cardFile(incomingCard));
    const written = await readReplacementCard(prepareReplacementFile(incoming, 'Merged book', { card: incomingCard, avatarPreview }));
    const metadataChunks = written.chunks.filter((item) => item.key === 'chara' || item.key === 'ccv3');
    assert.deepEqual(metadataChunks.map((item) => item.key), ['chara', 'ccv3'], 'the V2 block must stay and the missing V3 block must be added');
    const decodedMetadata = metadataChunks.map((item) => JSON.parse(Buffer.from(
        new TextDecoder().decode(item.data.subarray(item.separator + 1)), 'base64',
    ).toString('utf8')));
    assert.deepEqual(decodedMetadata[0], decodedMetadata[1]);
    assert.equal(decodedMetadata[0].data.name, 'New');
    assert.equal(decodedMetadata[0].data.extensions.world, 'Merged book');
});

test('replacement dialog wires the three draft tabs, chat note, and unchecked avatar option', () => {
    const panel = readFileSync(new URL('../src/panel-character-replace.js', import.meta.url), 'utf8');
    assert.match(panel, /data-replace-section-tab="worldbook"/);
    assert.match(panel, /data-replace-section-tab="greetings"/);
    assert.match(panel, /data-replace-section-tab="settings"/);
    assert.match(panel, /原地替换会保留当前角色的全部历史聊天记录/);
    assert.match(panel, /data-wbo-replace-keep-avatar/);
    assert.match(panel, /commitReplacementCard\(source, incoming, right\.draft, \{ card: composition\.card, keepAvatar: keepOldAvatar \}\)/);
    assert.equal(panel.match(/sectionsView\?\.hasChanges\?\.\(\)/g)?.length, 2, 'both close protection and discard confirmation must include section selections');
    assert.match(panel, /closeProtection:\s*\{[\s\S]*?sectionsView\?\.hasChanges\?\.\(\)\s*\|\|\s*keepAvatar\?\.checked/);
    assert.match(panel, /const mayDiscardDraft = async \(\) => finished \|\| !\([\s\S]*?sectionsView\?\.hasChanges\?\.\(\)\s*\|\|\s*keepAvatar\.checked/);
    assert.match(panel, /与目标书现有 UID 同号，替换时会从注释中清除，避免误触发无关条目/);
    assert.match(panel, /在目标书中不存在，会原样保留/);
    assert.match(panel, /if \(replacing\) \{[\s\S]*?composeReplacementCharacterCard/);
    assert.match(panel, /const invalidCount = composition\?\.invalidGreetingUids\.length \|\| 0/);
    assert.match(panel, /composition\?\.invalidGreetingUids\.filter\(\(item\) => item\.reason === 'collision'\)\.length \|\| 0/);
    assert.doesNotMatch(panel, /globalThis\.confirm\s*\(/);
});

function mountGreetingDom(t, oldData, newData, options = {}) {
    const { doc, restore } = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    t.after(restore);
    const root = doc.createElement('div');
    doc.body.appendChild(root);
    const view = mountReplacementSections(root, {
        oldCard: { data: oldData }, newCard: { data: newData }, parseTags: parseGreetingCommentTags, ...options,
    });
    t.after(() => view.destroy());
    return { root, view, tab: root.querySelector('[data-replace-section-body="greetings"]') };
}

test('compact greeting changes show only one line of context, fold gaps and expand without code gutters', t => {
    const lines = Array.from({ length: 500 }, (_, i) => `段落【${i}】`);
    lines[250] = '夜色中，列车慢慢驶向海边。';
    const oldText = lines.join('\n');
    const newText = oldText.replace('慢慢', '缓缓').replace('段落【499】', '终点站。');
    const { tab } = mountGreetingDom(t, { first_mes: oldText }, { first_mes: newText });
    assert.match(tab.textContent, /首条开场白/);
    assert.match(tab.textContent, /\+2 \/ -2 行/);
    assert.doesNotMatch(tab.textContent, /行级 Diff|段落【0】|段落【248】|段落【252】/);
    for (const i of [249, 251, 498]) assert.ok(tab.textContent.includes(`段落【${i}】`));
    assert.equal(tab.querySelector('.wbo-diffview-lno'), null);
    assert.equal(tab.querySelector('.wbo-diffview-line-head'), null);
    assert.equal(tab.querySelector('.is-del mark').textContent, '慢慢');
    assert.equal(tab.querySelector('.is-add mark').textContent, '缓缓');
    const gaps = tab.querySelectorAll('[data-greeting-action="gap"]');
    assert.deepEqual(gaps.map(button => button.textContent), ['… 省略 249 行相同内容', '… 省略 246 行相同内容']);
    gaps[0].click();
    assert.match(tab.textContent, /段落【0】/);
    assert.doesNotMatch(tab.textContent, /段落【252】/);
    const toggle = () => tab.querySelector('[data-greeting-action="full"]');
    assert.equal(toggle().textContent, '展开全文');
    toggle().click();
    assert.equal(toggle().textContent, '仅看差异');
    assert.equal(tab.querySelector('[data-greeting-action="gap"]'), null);
    for (const line of lines) assert.ok(tab.textContent.includes(line), line);
    toggle().click();
    assert.equal(tab.querySelectorAll('[data-greeting-action="gap"]').length, 2);
    assert.doesNotMatch(tab.textContent, /段落【0】|段落【252】/);
});

test('only an association changed: show both linked entries, no greeting body or diff', t => {
    const first_mes = '<!-- title: 误导标题 --><!-- lore: 7 -->这段没有变化';
    const { tab, view } = mountGreetingDom(t, { first_mes }, { first_mes }, {
        uidMap: new Map([['7', '12']]),
        targetBook: { entries: { 7: { comment: '新条目' }, 12: { comment: '迁移条目' } } },
    });
    assert.equal(view.getCounts().greetings, 1);
    assert.equal(tab.querySelector('.wbo-replace-content-head strong').textContent, '首条开场白');
    assert.equal(tab.querySelector('.wbo-replace-section-status').textContent, '关联条目变化');
    assert.equal(tab.querySelector('[data-greeting-filter="modified"]').textContent, '有修改 (1)');
    assert.match(tab.querySelector('.is-old').textContent, /迁移条目/);
    assert.match(tab.querySelector('.is-new').textContent, /新条目/);
    assert.doesNotMatch(tab.textContent, /这段没有变化|展开全文|行级 Diff/);
    assert.equal(tab.querySelector('[data-greeting-reader]'), null);
    tab.querySelector('[data-choice-value="old"]').click();
    assert.equal(view.getChoices().greetings['g-o0-n0'], 'old');
});

test('greeting filters preserve choices and three-line previews across categories and tabs', t => {
    const { tab, view } = mountGreetingDom(t,
        { first_mes: '原文', alternate_greetings: ['<!-- title: 森林 -->\n甲\n乙\n丙\n丁'] },
        { first_mes: '新版', alternate_greetings: ['<!-- title: 新城 -->\n一\n二\n三\n四'] });
    const filter = status => tab.querySelector(`[data-greeting-filter="${status}"]`).click();
    const visible = () => tab.querySelectorAll('[data-greeting-status]').filter(card => !card.hidden);
    assert.deepEqual(tab.querySelectorAll('[data-greeting-filter]').map(pill => pill.textContent),
        ['全部 (3)', '新增 (1)', '有修改 (1)', '仅旧卡 (1)']);
    for (const [status, preview, last] of [['newOnly', '一\n二\n三', '四'], ['oldOnly', '甲\n乙\n丙', '丁']]) {
        filter(status);
        assert.deepEqual(visible().map(card => card.dataset.greetingStatus), [status]);
        const card = visible()[0];
        assert.equal(card.querySelector('.wbo-replace-greeting-only').textContent, preview);
        card.querySelector('[data-greeting-action="full"]').click();
        assert.ok(card.querySelector('.wbo-replace-greeting-only').textContent.endsWith(last));
        assert.equal(card.querySelector('[data-greeting-action="full"]').textContent, '收起');
        card.querySelector('[data-greeting-action="full"]').click();
        assert.equal(card.querySelector('.wbo-replace-greeting-only').textContent, preview);
    }
    visible()[0].querySelector('[data-section-choice]').click();
    filter('modified');
    visible()[0].querySelector('[data-choice-value="old"]').click();
    filter('newOnly');
    view.setView('settings');
    view.setView('greetings');
    filter('all');
    assert.equal(visible().length, 3);
    assert.deepEqual(view.getChoices().greetings, { 'g-o0-n0': 'old', 'g-o1-n-1': 'old' });
    assert.equal(tab.querySelectorAll('[data-section-choice][aria-pressed="true"]').length, 2);
    filter('modified');
    visible()[0].querySelector('[data-choice-value="new"]').click();
    filter('all');
    assert.deepEqual(view.getChoices().greetings, { 'g-o0-n0': 'new', 'g-o1-n-1': 'old' });
});

test('a last-line replacement keeps the preceding line and escapes fully changed text', t => {
    const prefix = '第一段\n第二段\n保留这一行\n';
    const { tab } = mountGreetingDom(t, { first_mes: prefix + '旅程结束' },
        { first_mes: prefix + '<img src=x>' + 'x'.repeat(800) });
    assert.equal(tab.querySelector('.wbo-greeting-gap').textContent, '… 省略 2 行相同内容');
    assert.equal(tab.querySelector('.is-same').textContent, '保留这一行');
    assert.ok(tab.querySelector('.is-add mark').textContent.includes('x'.repeat(800)));
    assert.equal(tab.querySelector('img'), null);
    assert.doesNotMatch(tab.textContent, /第一段|第二段/);
    tab.querySelector('[data-greeting-action="full"]').click();
    assert.match(tab.textContent, /第一段\n第二段/);
});

test('dense changes stay bounded and every page remains reachable', t => {
    const { tab } = mountGreetingDom(t, { first_mes: '开场' },
        { first_mes: '开场\n' + Array.from({ length: 410 }, (_, i) => `追加【${i}】`).join('\n') });
    const seen = [];
    for (let page = 0; page < 3; page++) {
        const lines = tab.querySelectorAll('.wbo-greeting-line');
        assert.ok(lines.length <= 160);
        seen.push(...lines.map(line => line.textContent));
        if (page < 2) tab.querySelector('[data-greeting-action="next"]').click();
    }
    assert.deepEqual(seen, ['开场', ...Array.from({ length: 410 }, (_, i) => `追加【${i}】`)]);
    tab.querySelector('[data-greeting-action="prev"]').click();
    assert.ok(tab.textContent.includes('追加【159】'));
});
