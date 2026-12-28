import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    alignReplacementGreetings, buildReplacementWorldbookUidMap, compareReplacementSettings, composeReplacementCharacterCard,
    getReplacementScriptSections, prepareReplacementFile, readReplacementCard,
} from '../src/character-replace-card.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { changedScriptFields, flattenScriptFields, mountReplacementSections } from '../src/character-replace-sections.js';
import { computeDetailedLineDiff } from '../src/core/stitch-diff.js';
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
    assert.doesNotMatch(panel, /data-wbo-replace-history-note|原地替换会保留当前角色的全部历史聊天记录/);
    assert.match(panel, /原聊天会保留/);
    assert.match(panel, /data-wbo-replace-keep-avatar/);
    assert.match(panel, /commitReplacementCard\(source, incoming, right\.draft,\s*\{[\s\S]*?card: composition\.card, keepAvatar: keepOldAvatar, overwriteBoundBook: overwriteChoice/);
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


test('compact reader pairs similar paragraphs across blank lines and only marks paired wording changes', t => {
    const ops = computeDetailedLineDiff('他推开门，走进房间。\n\n他拿起桌上的信。', '他推开门，走进屋里。\n\n他拿起桌上的信。');
    const deleted = ops.filter(item => item.type === 'del');
    const added = ops.filter(item => item.type === 'add');
    assert.equal(deleted.length, 1);
    assert.equal(added.length, 1);
    assert.equal(deleted[0].pairedModified, true);
    assert.equal(added[0].pairedModified, true);
    assert.ok(deleted[0].segments.some(item => item.type === 'del' && item.text === '房间'));
    assert.ok(added[0].segments.some(item => item.type === 'add' && item.text === '屋里'));
    const { root } = mountGreetingDom(t, { first_mes: '第一段' }, { first_mes: '第一段\n\n一整段全新内容' });
    assert.equal(root.querySelector('mark'), null);
    assert.match(root.textContent, /一整段全新内容/);
});

test('CRLF-only greeting changes and association comparisons stay unchanged', t => {
    const first_mes = '<!-- title: 首条 -->\r\n<!-- lore: 7 -->\r\n第一段\r\n第二段';
    const equivalent = first_mes.replace(/\r\n/g, '\n');
    const { root, view } = mountGreetingDom(t, { first_mes }, { first_mes: equivalent }, {
        uidMap: new Map([['7', '7']]),
        targetBook: { entries: { 7: { comment: '条目' } } },
    });
    assert.equal(view.getCounts().greetings, 0);
    assert.doesNotMatch(root.textContent, /关联条目变化|展开完整正文|展开全文/);
});

test('pure deletion keeps a soft diff row without a full-row mark', t => {
    const { root } = mountGreetingDom(t,
        { first_mes: '第一段\n\n一整段已经删除的旧内容' },
        { first_mes: '第一段' });
    assert.equal(root.querySelector('mark'), null);
    assert.match(root.textContent, /一整段已经删除的旧内容/);
});

test('greeting focus navigation, search and filters preserve decisions for every row', t => {
    const { tab, view } = mountGreetingDom(t,
        { first_mes: '首条旧稿', alternate_greetings: [
            '<!-- title: 公共车站 -->旧版列车停在月台。',
            '<!-- title: 旧卡独有 -->沧海潜水器正在巡视珊瑚群。',
        ] },
        { first_mes: '首条新版', alternate_greetings: [
            '<!-- title: 公共车站 -->新版列车停在月台。',
            '<!-- title: 新卡新增 -->火箭升空穿过红色云层。',
        ] });
    const picker = tab.querySelector('[data-greeting-select]');
    assert.equal(picker.options.length, 4);
    assert.match(tab.querySelector('[data-greeting-current-title]').textContent, /首条开场白/);
    const search = tab.querySelector('[data-greeting-search]');
    const choose = key => {
        picker.value = key;
        picker.dispatchEvent(new Event('change', { bubbles: true }));
    };
    choose('g-o0-n0');
    tab.querySelector('[data-greeting-decision] [data-choice-value="old"]').click();
    assert.equal(view.getChoices().greetings['g-o0-n0'], 'old');
    const oldOnlyOption = picker.options.find(option => option.textContent.includes('旧卡独有'));
    assert.ok(oldOnlyOption);
    choose(oldOnlyOption.value);
    tab.querySelector('[data-greeting-decision] [data-choice-value="old"]').click();
    assert.equal(view.getChoices().greetings[oldOnlyOption.value], 'old');
    assert.equal(tab.querySelector('[data-greeting-current-status]').textContent, '仅旧卡');
    tab.querySelector('[data-greeting-filter="newOnly"]').click();
    assert.equal(picker.options.length, 1);
    assert.match(tab.querySelector('[data-greeting-focus]').textContent, /新卡新增/);
    search.value = '火箭升空穿过红色云层';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    assert.equal(picker.options.length, 1);
    assert.match(tab.querySelector('[data-greeting-focus]').textContent, /新卡新增/);
    search.value = '没有结果';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    assert.match(tab.querySelector('[data-greeting-focus]').textContent, /没有符合条件/);
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    tab.querySelector('[data-greeting-filter="all"]').click();
    assert.equal(picker.options.length, 4);
    const oldAgain = picker.options.find(option => option.textContent.includes('旧卡独有'));
    choose(oldAgain.value);
    assert.equal(view.getChoices().greetings['g-o0-n0'], 'old');
    assert.equal(view.getChoices().greetings[oldAgain.value], 'old');
    tab.querySelector('[data-greeting-step="prev"]').click();
    assert.match(tab.querySelector('[data-greeting-count]').textContent, /3 \/ 4/);
    tab.querySelector('[data-greeting-step="next"]').click();
    assert.match(tab.querySelector('[data-greeting-count]').textContent, /4 \/ 4/);
});

test('replacement settings and regex scripts show changed fields and literal multiline content', t => {
    const { root, tab } = mountGreetingDom(t,
        { first_mes: 'same', description: '旧设定第一行\r\n共有设定',
            extensions: { regex_scripts: [{ id: 'rx', scriptName: '命名规则', enabled: true,
                findRegex: '^旧名字$\n第二条匹配', replaceString: '<b>旧输出</b>\n保留行', scope: 'all' }] } },
        { first_mes: 'same', description: '新设定第一行\n共有设定',
            extensions: { regex_scripts: [{ id: 'rx', scriptName: '命名规则', enabled: true,
                findRegex: '^新名字$\n第二条匹配', replaceString: '<b>新输出</b>\n保留行', scope: 'all' }] } });
    assert.match(tab.textContent, /没有符合条件/);
    const settings = root.querySelector('[data-replace-section-body="settings"]');
    assert.match(settings.textContent, /角色设定差异/);
    assert.match(settings.textContent, /正则脚本/);
    assert.match(settings.textContent, /匹配正则/);
    assert.match(settings.textContent, /替换正文/);
    assert.match(settings.textContent, /旧名字/);
    assert.match(settings.textContent, /新名字/);
    assert.match(settings.textContent, /旧输出/);
    assert.match(settings.textContent, /新输出/);
    assert.doesNotMatch(settings.textContent, /行级 Diff|wbo-diffview-lno/);
    assert.equal(settings.textContent.includes('\\n'), false);
    assert.equal(settings.querySelectorAll('[data-diff-lines-step]').length, 0);
    const script = settings.querySelector('.wbo-replace-script-card');
    assert.ok(script.querySelector('[data-section-choice="regex"]'));
    assert.ok(script.querySelector('[data-compare-mode]'), 'expanded long script fields use the clean compare/new view controls');
    assert.equal(script.querySelectorAll('[data-compare-mode]').length, 3, 'long script fields share one three-mode toolbar');
    script.querySelector('[data-compare-mode][data-mode="new"]').click();
    assert.equal(script.querySelectorAll('[data-compare-highlight]').length, 1, 'long script fields share one highlight toggle');
});

test('greeting comparison defaults to compact differences and switches to clean full versions', t => {
    const shared = Array.from({ length: 8 }, (_, index) => `共有上下文第${index + 1}行`);
    const oldText = [...shared.slice(0, 3), '旧版本中段', ...shared.slice(3)].join('\n');
    const newText = [...shared.slice(0, 3), '新版中段', ...shared.slice(3)].join('\n');
    const { root, tab } = mountGreetingDom(t, { first_mes: oldText }, { first_mes: newText });
    const focus = tab.querySelector('[data-greeting-focus]');
    const compare = focus.querySelector('[data-compare-box]');
    assert.ok(compare.querySelector('[data-compare-mode][data-mode="diff"][aria-pressed="true"]'));
    assert.ok(compare.querySelector('[data-reader-action="gap"]'), 'matching runs collapse between the changed line and one-line context');
    assert.doesNotMatch(focus.textContent, /开场白/ , 'the card does not repeat the current selector title');
    assert.equal(focus.querySelectorAll('.wbo-replace-reading-pane').length, 0, 'diff-first view does not stack two full-text panes');
    compare.querySelector('[data-compare-mode][data-mode="old"]').click();
    assert.match(focus.textContent, /旧版本中段/);
    const highlight = focus.querySelector('[data-compare-highlight]');
    assert.ok(highlight?.checked);
    highlight.click();
    highlight.checked = false;
    highlight.dispatchEvent(new Event('change', { bubbles: true }));
    assert.equal(focus.querySelectorAll('mark.wbo-diff-tok-add, mark.wbo-diff-tok-del').length, 0, 'disabling highlights yields plain reading');
    focus.querySelector('[data-compare-mode][data-mode="new"]').click();
    assert.match(focus.textContent, /新版中段/);
    assert.equal(focus.querySelector('[data-compare-highlight]').checked, false, 'highlight choice survives switching versions');
    assert.ok(tab.querySelector('.wbo-greeting-selector-chevron'));
    const sectionSource = readFileSync(new URL('../src/character-replace-sections.js', import.meta.url), 'utf8');
    assert.doesNotMatch(sectionSource, /<small data-greeting-current-status/);
    const css = readFileSync(new URL('../styles/81-character-replace.css', import.meta.url), 'utf8');
    assert.match(css, /\.wbo-greeting-navigation\s*\{[^}]*grid-template-columns:\s*36px minmax\(0, 1fr\) 36px/s);
    assert.match(css, /\.wbo-replace-compare-tools\s*\{[^}]*position:\s*sticky/s);
    assert.match(css, /\.wbo-replace-reading-panes\.is-single\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/s);
});

test('new-only greeting and script skip choices compose symmetrically and batch presets persist', t => {
    const { root, tab, view } = mountGreetingDom(t,
        { first_mes: '旧首条', alternate_greetings: ['旧版共同开场白'], mes_example: '旧示例' },
        { first_mes: '新版首条', alternate_greetings: ['新版共同开场白', '新卡独有开场白'], mes_example: '新示例',
            extensions: { regex_scripts: [{ id: 'new-rx', scriptName: '新增规则', findRegex: '^x$' }] } });
    const select = tab.querySelector('[data-greeting-select]');
    const addedOption = [...select.options].find(option => option.textContent.includes('新增'));
    assert.ok(addedOption);
    select.value = addedOption.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const skip = tab.querySelector('[data-greeting-decision] [data-choice-value="skip"]');
    assert.ok(skip, 'new-only greetings offer an explicit skip choice');
    skip.click();
    assert.equal(view.getChoices().greetings[addedOption.value], 'skip');
    const script = root.querySelector('.wbo-replace-script-card');
    assert.ok(script.querySelector('[data-choice-value="skip"]'), 'new-only scripts offer the same skip choice');
    script.querySelector('[data-choice-value="skip"]').click();
    tab.querySelector('[data-batch-preset="greetings-old"]').click();
    assert.equal(view.getChoices().greetings['g-o0-n0'], 'old');
    assert.equal(view.getChoices().greetings[addedOption.value], 'skip');
    tab.querySelector('[data-greeting-filter="newOnly"]').click();
    tab.querySelector('[data-greeting-filter="all"]').click();
    assert.equal(view.getChoices().greetings['g-o0-n0'], 'old', 'changing greeting filters does not clear batch decisions');
    root.querySelector('[data-batch-preset="settings-old"]').click();
    assert.equal(view.getChoices().settings.mes_example, 'old');
    const result = composeReplacementCharacterCard({ oldCard: { data: {
        first_mes: '旧首条', alternate_greetings: ['旧版共同开场白'], mes_example: '旧示例', extensions: { regex_scripts: [] },
    } }, newCard: { data: {
        first_mes: '新版首条', alternate_greetings: ['新版共同开场白', '新卡独有开场白'], mes_example: '新示例',
        extensions: { regex_scripts: [{ id: 'new-rx', scriptName: '新增规则', findRegex: '^x$' }] },
    } }, choices: view.getChoices() });
    assert.deepEqual(result.card.data.alternate_greetings, ['旧版共同开场白'], 'the batch old-version preset is reflected in the composed card');
    assert.deepEqual(result.card.data.extensions.regex_scripts, []);
});

test('greeting search dropdown opens without auto-focus and remains dismissible', t => {
    const { root, tab } = mountGreetingDom(t,
        { first_mes: '旧稿', alternate_greetings: ['旧备选'] },
        { first_mes: '新稿', alternate_greetings: ['新备选'] });
    const selector = tab.querySelector('[data-greeting-selector]');
    const dropdown = tab.querySelector('[data-greeting-dropdown]');
    const search = tab.querySelector('[data-greeting-search]');
    selector.click();
    assert.equal(dropdown.hidden, false);
    assert.notEqual(globalThis.document.activeElement, search, 'opening the dropdown does not summon the mobile keyboard');
    selector.click();
    assert.equal(dropdown.hidden, true, 'tapping the selector again closes the dropdown');
    selector.click();
    root.click();
    assert.equal(dropdown.hidden, true, 'a blank area click closes the dropdown');
    const css = readFileSync(new URL('../styles/81-character-replace.css', import.meta.url), 'utf8');
    assert.match(css, /\.wbo-greeting-options\s*\{[^}]*-webkit-overflow-scrolling:\s*touch/s);
    assert.match(css, /\.wbo-greeting-jump\s*\{[^}]*max-height:\s*min\(50dvh, 300px\)/s);
});

test('script UUID ids stay out of real field diffs and id-only updates get a light note', t => {
    const uuid1 = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
    const uuid2 = '2c1d79f0-5a4b-4f8e-9e0c-1a2b3c4d5e6f';
    const oldCard = { data: { first_mes: 'same', extensions: { regex_scripts: [
        { id: uuid1, scriptName: 'Matcher', findRegex: '^old$', replaceString: 'same output' },
        { id: '8bfa5f6c-7d3c-4b2a-9d1e-0f1a2b3c4d5e', scriptName: 'Stable', findRegex: '^same$', replaceString: 'same' },
    ] } } };
    const newCard = { data: { first_mes: 'same', extensions: { regex_scripts: [
        { id: uuid2, scriptName: 'Matcher', findRegex: '^new$', replaceString: 'same output' },
        { id: '9c0e6a1d-8f4b-4c3d-a2e1-1b2c3d4e5f60', scriptName: 'Stable', findRegex: '^same$', replaceString: 'same' },
    ] } } };
    const { root } = mountGreetingDom(t, oldCard.data, newCard.data);
    const settings = root.querySelector('[data-replace-section-body="settings"]');
    assert.doesNotMatch(settings.textContent, new RegExp(`${uuid1}|${uuid2}`));
    assert.match(settings.textContent, /匹配正则：\^old\$ → \^new\$/);
    assert.match(settings.textContent, /仅内部编号变化，规则内容未变/);
});

test('dense one-sided greeting is fully visible by default without an expand control', t => {
    const many = Array.from({ length: 410 }, (_, i) => '新增段落【' + i + '】').join('\n');
    const { root, tab } = mountGreetingDom(t, { first_mes: '共同首条' },
        { first_mes: '共同首条', alternate_greetings: [many] });
    const picker = tab.querySelector('[data-greeting-select]');
    assert.equal(picker.options.length, 1);
    assert.match(tab.querySelector('[data-greeting-focus]').textContent, /新增/);
    assert.match(tab.querySelector('[data-greeting-focus]').textContent, /新增段落【409】/);
    assert.equal(tab.querySelector('[data-diff-lines-step]'), null);
    assert.doesNotMatch(tab.textContent, /上一页|下一页/);
    assert.equal(tab.querySelector('[data-greeting-focus] [data-reader-action="full"]'), null);
    const panel = readFileSync(new URL('../src/panel-character-replace.js', import.meta.url), 'utf8');
    assert.doesNotMatch(panel, /data-wbo-replace-history-note/);
    assert.match(panel, /原聊天会保留/);
    const summaries = root.querySelectorAll('[data-replace-section-body="settings"] summary');
    const emptySummary = summaries.find(summary => summary.textContent.includes('内置脚本'));
    assert.ok(emptySummary.classList.contains('is-empty'));
    assert.equal(emptySummary.parentElement.hasAttribute('open'), false);
    assert.equal(emptySummary.parentElement.hidden, true, 'zero-count groups stay hidden in the all filter');
});

test('replace section labels use tiered copy and long setting fields render a bottom collapse button', t => {
    const longOld = Array.from({ length: 8 }, (_, index) => `旧角色描述第${index + 1}行：这是一段用于测试长文底部收起入口的描述内容。`).join('\n');
    const longNew = Array.from({ length: 8 }, (_, index) => `新角色描述第${index + 1}行：这是一段用于测试长文底部收起入口的更新内容。`).join('\n');
    const { root } = mountGreetingDom(t,
        { first_mes: 'same', description: longOld, personality: '旧性格' },
        { first_mes: 'same', description: longNew, personality: '新性格' });
    const settings = root.querySelector('[data-replace-section-body="settings"]');
    const descExpand = settings.querySelector('[data-setting-expand="description"]');
    const descBody = settings.querySelector('[data-setting-body="description"]');
    const descCollapse = settings.querySelector('[data-setting-collapse="description"]');
    const shortCollapse = settings.querySelector('[data-setting-collapse="personality"]');
    const readerToggle = descBody.querySelector('[data-reader-action="full"]');

    assert.equal(descExpand.firstChild.textContent, '展开');
    assert.equal(readerToggle.textContent, '展开完整正文');
    assert.ok(descCollapse, 'long setting fields must provide a bottom collapse button');
    assert.equal(shortCollapse, null, 'short setting fields should not add a redundant bottom collapse button');

    descExpand.click();
    assert.equal(descBody.hidden, false);
    assert.equal(descExpand.getAttribute('aria-expanded'), 'true');
    assert.equal(descExpand.firstChild.textContent, '收起');

    readerToggle.click();
    const expandedToggle = descBody.querySelector('[data-reader-action="full"]');
    assert.equal(expandedToggle.textContent, '只看改动行');
    assert.equal(expandedToggle.getAttribute('aria-expanded'), 'true');

    descCollapse.click();
    assert.equal(descBody.hidden, true);
    assert.equal(descExpand.getAttribute('aria-expanded'), 'false');
    assert.equal(descExpand.firstChild.textContent, '展开');
});

test('character replace CSS keeps resize unlock, transparent sticky filter row, aligned toggles, footer layout and confirm isolation', () => {
    const stitchCss = readFileSync(new URL('../styles/90-stitch-dedup.css', import.meta.url), 'utf8');
    assert.match(stitchCss, /\.wbo-modal\.wbo-diffview-modal:not\(\.wbo-dedup-modal,\s*\[data-wbo-desktop-window\],\s*\.is-resized\)/);

    const css = readFileSync(new URL('../styles/81-character-replace.css', import.meta.url), 'utf8');
    const settingsFiltersBlock = css.match(/\.wbo-settings-filters\s*\{[^}]*\}/s)?.[0] || '';
    assert.match(settingsFiltersBlock, /background:\s*transparent/);
    assert.doesNotMatch(settingsFiltersBlock, /position:\s*sticky/);
    assert.match(css, /\.wbo-settings-filter-row\s*\{[^}]*position:\s*sticky[^}]*justify-content:\s*space-between/s);
    assert.match(css, /\.wbo-replace-comparison \.wbo-settings-filter,\s*\.wbo-replace-comparison \.wbo-replace-batch-presets > button\s*\{[^}]*appearance:\s*none/s);
    assert.match(css, /\.wbo-replace-view-switch\s*\{[^}]*align-items:\s*center[^}]*flex-wrap:\s*nowrap/s);
    assert.match(css, /\.wbo-replace-comparison \.wbo-replace-view-switch > button\s*\{[^}]*min-height:\s*25px[^}]*padding:\s*2px 8px[^}]*appearance:\s*none/s);
    assert.match(css, /\.wbo-replace-comparison \.wbo-replace-expand-card,\s*\.wbo-replace-comparison \.wbo-compact-toggle\s*\{[^}]*border-radius:\s*999px/s);
    assert.match(css, /\.wbo-replace-comparison\.wbo-modal \.wbo-modal-footer\s*\{[^}]*display:\s*flex !important[^}]*justify-content:\s*flex-end/s);
    assert.match(css, /\.wbo-replace-comparison \.wbo-replace-choice\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--wbo-st-active\)[^}]*color:\s*var\(--wbo-st-active-fg\)/s);
    assert.match(css, /@media \(min-width: 768px\)\s*\{\s*\.wbo-replace-comparison \.wbo-replace-view-switch > button\[data-mode="dual"\]\s*\{\s*display:\s*inline-flex;\s*\}\s*\.wbo-greeting-decision\s*\{[^}]*justify-content:\s*flex-end/s);
    assert.match(css, /\.wbo-modal\.wbo-replace-confirm-modal\s*\{[^}]*text-align:\s*left !important/s);
    assert.match(css, /\.wbo-modal\.wbo-replace-confirm-modal \.wbo-modal-footer\.wbo-footer-pair\s*\{[^}]*border-top:\s*1px solid var\(--wbo-border\)/s);

    const confirmStart = css.indexOf('.wbo-modal.wbo-replace-confirm-modal');
    const confirmEnd = css.indexOf('/* Responsive scrollbar alignment', confirmStart);
    const confirmBlock = css.slice(confirmStart, confirmEnd >= 0 ? confirmEnd : undefined);
    assert.doesNotMatch(confirmBlock, /#[\da-f]{3,8}\b|rgba?\(|hsla?\(/i, 'confirm modal isolation rules must use CSS variables only');
});

test('flattenScriptFields and changedScriptFields eliminate empty keys, normalize empties, filter metadata and map full paths', () => {
    const flatEmpty = flattenScriptFields({
        id: 'rx-1',
        type: 'script',
        info: '   ',
        export_with: { data: true, button: false },
        trimStrings: [],
        emptyArr: [],
        emptyObj: {},
        nestedEmpty: { a: null, b: '' },
        enabled: true,
        button: { enabled: false, buttons: [] },
        placement: [1, 2, 1],
        substituteRegex: 2,
    });
    assert.equal(flatEmpty.has(''), false, 'empty objects/arrays must never emit an empty key');
    assert.equal(flatEmpty.has('type'), false);
    assert.equal(flatEmpty.has('info'), false);
    assert.equal(flatEmpty.has('export_with.data'), false);
    assert.equal(flatEmpty.has('trimStrings'), false);
    assert.equal(flatEmpty.has('emptyArr'), false);
    assert.equal(flatEmpty.has('emptyObj'), false);
    assert.equal(flatEmpty.has('nestedEmpty.a'), false);
    assert.equal(flatEmpty.has('button.buttons'), false);
    assert.equal(flatEmpty.get('placement'), '用户输入、AI 输出');
    assert.equal(flatEmpty.get('enabled'), 'true');
    assert.equal(flatEmpty.get('button.enabled'), 'false');

    const equivDiff = changedScriptFields({
        status: 'modified',
        old: { trimStrings: [], emptyObj: {}, info: '', type: 'a', export_with: { x: 1 }, note: null },
        new: { trimStrings: null, emptyObj: undefined, info: '  ', type: 'b', export_with: { x: 2 }, note: '' },
    });
    assert.deepEqual(equivDiff, [], 'equivalent empties and internal metadata must not produce diffs');

    const mapped = changedScriptFields({
        status: 'modified',
        old: { enabled: false, button: { enabled: true }, placement: [1], substituteRegex: 0, trimStrings: ['a'] },
        new: { enabled: true, button: { enabled: false }, placement: [1, 2], substituteRegex: 2, trimStrings: ['a', 'b'] },
    });
    const byKey = new Map(mapped.map(item => [item.key, item]));
    assert.equal(byKey.get('enabled')?.label, '脚本启用');
    assert.equal(byKey.get('button.enabled')?.label, '按钮启用');
    assert.equal(byKey.get('placement')?.label, '作用范围');
    assert.equal(byKey.get('placement')?.newValue, '用户输入、AI 输出');
    assert.equal(byKey.get('substituteRegex')?.label, '正则宏替换');
    assert.equal(byKey.get('trimStrings')?.label, '裁剪文本');
});

test('new-only and old-only script cards omit arrows, show concise 2-4 line summaries and fold secondary config', t => {
    const { root } = mountGreetingDom(t,
        {
            first_mes: 'same',
            extensions: {
                regex_scripts: [
                    {
                        id: 'old-only-rx',
                        scriptName: '旧卡脚本',
                        disabled: true,
                        findRegex: '^legacy$',
                        placement: [1],
                        runOnEdit: true,
                        minDepth: 1,
                        maxDepth: 4,
                        trimStrings: ['旧裁剪'],
                        replaceString: '旧替换\n第二行',
                    },
                ],
            },
        },
        {
            first_mes: 'same',
            extensions: {
                regex_scripts: [
                    {
                        id: 'new-only-rx',
                        scriptName: '新增脚本',
                        type: 'regex',
                        info: '',
                        export_with: { extra: 1 },
                        enabled: true,
                        findRegex: '^new$',
                        placement: [1, 2],
                        substituteRegex: 1,
                        runOnEdit: false,
                        markdownOnly: true,
                        promptOnly: false,
                        minDepth: 0,
                        maxDepth: 10,
                        trimStrings: ['去头', '去尾'],
                        replaceString: '新替换第一行\n新替换第二行',
                    },
                ],
            },
        });
    const settings = root.querySelector('[data-replace-section-body="settings"]');
    const cards = settings.querySelectorAll('.wbo-replace-script-card');
    const newCard = cards.find(card => card.textContent.includes('新增脚本'));
    const oldCard = cards.find(card => card.textContent.includes('旧卡脚本'));
    assert.ok(newCard && oldCard);

    assert.doesNotMatch(newCard.textContent, /未设置 →|→ 未设置|export_with|作用范围 · 1/);
    assert.doesNotMatch(oldCard.textContent, /未设置 →|→ 未设置/);
    assert.match(newCard.querySelector('.wbo-replace-script-compact-fields').textContent, /脚本启用：启用/);
    assert.match(newCard.querySelector('.wbo-replace-script-compact-fields').textContent, /作用范围：用户输入、AI 输出/);
    assert.match(oldCard.querySelector('.wbo-replace-script-compact-fields').textContent, /脚本启用：停用/);

    const newSummaryLines = newCard.querySelectorAll('.wbo-replace-script-compact-fields > div');
    assert.ok(newSummaryLines.length >= 2 && newSummaryLines.length <= 4, `expected 2-4 summary lines, got ${newSummaryLines.length}`);
    const expanded = newCard.querySelector('[data-script-body]');
    assert.equal(expanded.hidden, true);
    assert.match(expanded.textContent, /其他配置/);
    assert.match(expanded.textContent, /正则宏替换/);
    assert.match(expanded.textContent, /原始替换/);
    assert.match(expanded.textContent, /裁剪文本/);
    assert.match(expanded.textContent, /去头、去尾/);
    assert.ok(newCard.querySelector('[data-script-expand]'), 'cards with secondary config or long fields must have an expand toggle');
});

test('desktop font clamp token, fine-pointer drag handle hiding and clean drag hint are wired', () => {
    const replaceCss = readFileSync(new URL('../styles/81-character-replace.css', import.meta.url), 'utf8');
    assert.match(replaceCss, /--wbo-replace-font-base:\s*clamp\(13px,\s*var\(--mainFontSize,\s*14px\),\s*18px\);/);
    assert.match(replaceCss, /\.wbo-modal\.wbo-replace-comparison \.wbo-diffview-root :is\([\s\S]*?\.wbo-diffview-textarea[\s\S]*?\.wbo-diffview-backdrop[\s\S]*?font-size:\s*var\(--wbo-replace-font-base\);/);

    const listCss = readFileSync(new URL('../styles/20-manager-lists.css', import.meta.url), 'utf8');
    assert.match(listCss, /@media \(hover: hover\) and \(pointer: fine\)\s*\{[\s\S]*?\.wbo-modal:not\(\[data-wbo-phone\]\) \.wbo-drag-handle,[\s\S]*?opacity:\s*0;\s*pointer-events:\s*none;/);
    const fineGroupBlock = listCss.match(/\.wbo-modal:not\(\[data-wbo-phone\]\) \.wbo-group-header\s*\{[^}]*\}/s)?.[0] || '';
    assert.doesNotMatch(fineGroupBlock, /position:\s*relative/, 'sticky group header positioning must remain intact');

    const accCss = readFileSync(new URL('../styles/70-accordion-editor.css', import.meta.url), 'utf8');
    assert.match(accCss, /@media \(hover: hover\) and \(pointer: fine\)\s*\{[\s\S]*?\.wbo-modal:not\(\[data-wbo-phone\]\) \.wbo-acc-drag-handle\s*\{[\s\S]*?opacity:\s*0;\s*pointer-events:\s*none;/);

    const managerSrc = readFileSync(new URL('../src/panel-manager.js', import.meta.url), 'utf8');
    assert.doesNotMatch(managerSrc, /拖动分组左侧 ⋮⋮/);
    assert.match(managerSrc, /const groupHeader = target\.closest\('\.wbo-group-header\[data-drag-group-id\]'\);/);
});
