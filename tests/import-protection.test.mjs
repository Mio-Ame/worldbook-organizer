import assert from 'node:assert/strict';
import test from 'node:test';
import {
    DEFAULT_SETTINGS,
    exportConfigData,
    extractWorldbookJsonBaseName,
    findCardsWithConflictingEmbeddedBooks,
    importConfigData,
    normalizeSettings,
    resolveUniqueWorldbookName,
} from '../src/core.js';
import { importEmbeddedWorldbookForCharacter } from '../src/host.js';
import {
    createWorldbookImportProtector,
    isValidWorldbookJson,
    planWorldbookFileImport,
} from '../src/worldbook-import-protect.js';

function makeJsonFile(name, payload) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return {
        name,
        async text() {
            return text;
        },
    };
}

function makeChangeEvent(input) {
    let prevented = false;
    let stopped = false;
    return {
        target: input,
        preventDefault() { prevented = true; },
        stopImmediatePropagation() { stopped = true; },
        get prevented() { return prevented; },
        get stopped() { return stopped; },
    };
}

test('resolveUniqueWorldbookName handles non-conflicting, sequential, existing suffix and edge inputs', () => {
    assert.equal(resolveUniqueWorldbookName('新世界书', ['旧书']), '新世界书');
    assert.equal(resolveUniqueWorldbookName('世界书A', ['世界书A']), '世界书A (1)');
    assert.equal(resolveUniqueWorldbookName('世界书A', ['世界书A', '世界书A (1)']), '世界书A (2)');

    // Existing trailing (1) increments cleanly without stacking into "原名 (1) (1)"
    assert.equal(resolveUniqueWorldbookName('原名 (1)', ['原名 (1)']), '原名 (2)');
    assert.equal(resolveUniqueWorldbookName('原名 (1)', ['原名 (1)', '原名 (2)']), '原名 (3)');
    assert.equal(resolveUniqueWorldbookName('原名 (0)', ['原名 (0)']), '原名 (1)');

    // Multi-file sequential allocation against a growing Set never collides
    const taken = new Set(['角色卡书', '角色卡书 (1)']);
    const first = resolveUniqueWorldbookName('角色卡书', taken);
    taken.add(first);
    const second = resolveUniqueWorldbookName('角色卡书', taken);
    taken.add(second);
    const third = resolveUniqueWorldbookName('角色卡书 (1)', taken);
    assert.deepEqual([first, second, third], ['角色卡书 (2)', '角色卡书 (3)', '角色卡书 (4)']);

    // Edge cases
    assert.equal(resolveUniqueWorldbookName('', ['a']), '');
    assert.equal(resolveUniqueWorldbookName('   ', ['a']), '');
    assert.equal(resolveUniqueWorldbookName('(1)', ['(1)']), '(1) (1)');
    assert.equal(resolveUniqueWorldbookName('  书名  ', ['书名']), '书名 (1)');

    assert.equal(extractWorldbookJsonBaseName('测试书.json'), '测试书');
    assert.equal(extractWorldbookJsonBaseName(' 测试书 (1).JSON '), '测试书 (1)');
    assert.equal(extractWorldbookJsonBaseName('notes.txt'), '');
    assert.equal(extractWorldbookJsonBaseName('.json'), '');
});

test('findCardsWithConflictingEmbeddedBooks detects missing/unbound conflicts and shared worldbooks', () => {
    const worldNamesSet = new Set(['旧卡世界书', '共有世界书', '共有世界书 (1)']);
    const characters = [
        {
            name: '旧卡',
            avatar: 'old.png',
            data: {
                extensions: { world: '共有世界书' },
                character_book: { name: '共有世界书', entries: [{ id: 1, content: 'old' }] },
            },
        },
        {
            name: '新版共享卡',
            avatar: 'new_shared.png',
            data: {
                extensions: { world: '共有世界书' },
                character_book: { name: '共有世界书', entries: [{ id: 1, content: 'new' }] },
            },
        },
        {
            name: '未绑定重名卡',
            avatar: 'unbound.png',
            data: {
                extensions: { world: '' },
                character_book: { name: '旧卡世界书', entries: { 0: { uid: 0, content: 'unbound' } } },
            },
        },
        {
            name: '浅加载未绑定重名卡',
            avatar: 'shallow_unbound.png',
            shallow: true,
        },
    ];

    const cachedCharBindings = {
        'shallow_unbound.png': {
            primary: '',
            embedded: '旧卡世界书 (1)',
            embeddedEntryCount: 3,
        },
    };

    const hits = findCardsWithConflictingEmbeddedBooks({
        characters,
        worldNamesSet: new Set(['旧卡世界书', '旧卡世界书 (1)', '共有世界书', '共有世界书 (1)']),
        cachedCharBindings,
    });

    assert.equal(hits.length, 4);
    assert.deepEqual(
        hits.map((h) => ({ avatar: h.avatar, reason: h.reason, importName: h.importName, suggestedName: h.suggestedName })),
        [
            { avatar: 'old.png', reason: 'shared', importName: '共有世界书', suggestedName: '共有世界书 (2)' },
            { avatar: 'new_shared.png', reason: 'shared', importName: '共有世界书', suggestedName: '共有世界书 (2)' },
            { avatar: 'unbound.png', reason: 'conflict_unbound', importName: '旧卡世界书', suggestedName: '旧卡世界书 (2)' },
            { avatar: 'shallow_unbound.png', reason: 'conflict_unbound', importName: '旧卡世界书 (1)', suggestedName: '旧卡世界书 (2)' },
        ],
    );
});

test('importEmbeddedWorldbookForCharacter respects renameOnConflict via writeExtensionField and preserves old card binding', async () => {
    const prevST = globalThis.SillyTavern;
    const savedBooks = {
        '世界书A': { entries: { 0: { uid: 0, content: '旧书内容' } } },
    };
    const worldNames = ['世界书A'];
    const characters = [
        {
            name: '老角色卡',
            avatar: 'old-card.png',
            data: {
                extensions: { world: '世界书A' },
                character_book: { name: '世界书A', entries: [{ id: 1, content: '老卡内嵌' }] },
            },
        },
        {
            name: '新角色卡',
            avatar: 'new-card.png',
            data: {
                extensions: { world: '世界书A' },
                character_book: { name: '世界书A', entries: [{ id: 1, content: '新卡内嵌' }] },
            },
        },
    ];
    const writeCalls = [];
    const settings = normalizeSettings({});

    globalThis.SillyTavern = {
        getContext() {
            return {
                characters,
                extensionSettings: { worldbook_organizer: settings },
                getWorldInfoNames: () => [...worldNames],
                convertCharacterBook: (book) => ({ entries: { 0: { uid: 0, content: book.entries[0].content } } }),
                saveWorldInfo: async (name, payload) => {
                    savedBooks[name] = payload;
                    if (!worldNames.includes(name)) worldNames.push(name);
                },
                updateWorldInfoList: async () => {},
                writeExtensionField: async (chid, key, val) => {
                    writeCalls.push({ chid, key, val });
                },
            };
        },
    };

    try {
        // Default mode skips existing name without mutating anything
        const skipped = await importEmbeddedWorldbookForCharacter('new-card.png', {
            worldNamesSet: new Set(worldNames),
            settings,
        });
        assert.equal(skipped.status, 'exists');
        assert.equal(skipped.name, '世界书A');
        assert.equal(writeCalls.length, 0);
        assert.equal(Object.keys(savedBooks).length, 1);

        // renameOnConflict saves to (1) and updates ONLY new-card.png
        const imported = await importEmbeddedWorldbookForCharacter('new-card.png', {
            worldNamesSet: new Set(worldNames),
            renameOnConflict: true,
            settings,
        });
        assert.deepEqual(imported, {
            status: 'imported',
            name: '世界书A (1)',
            originalName: '世界书A',
            renamed: true,
        });
        assert.equal(savedBooks['世界书A'].entries[0].content, '旧书内容');
        assert.equal(savedBooks['世界书A (1)'].entries[0].content, '新卡内嵌');
        assert.deepEqual(writeCalls, [{ chid: 1, key: 'world', val: '世界书A (1)' }]);
        assert.equal(characters[0].data.extensions.world, '世界书A');
        assert.equal(characters[1].data.extensions.world, '世界书A (1)');
    } finally {
        if (prevST === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prevST;
    }
});

test('importEmbeddedWorldbookForCharacter falls back to merge-attributes API when writeExtensionField is absent', async () => {
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;

    const worldNames = ['共用书'];
    const savedBooks = {
        '共用书': { entries: { 0: { uid: 0, content: '原版书' } } },
    };
    const characters = [
        {
            name: '老卡',
            avatar: 'old.png',
            data: { extensions: { world: '共用书' } },
        },
        {
            name: '新卡',
            avatar: 'new.png',
            data: {
                extensions: { world: '共用书' },
                character_book: { name: '共用书', entries: [{ id: 1, content: '新卡独立书' }] },
            },
        },
    ];
    const mergeRequests = [];
    const settings = normalizeSettings({});

    globalThis.fetch = async (url, init = {}) => {
        if (url === '/api/characters/get') {
            const { avatar_url } = JSON.parse(init.body);
            const card = characters.find((c) => c.avatar === avatar_url);
            return new Response(JSON.stringify(card), { status: 200 });
        }
        if (url === '/api/characters/merge-attributes') {
            const body = JSON.parse(init.body);
            mergeRequests.push(body);
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
    };

    globalThis.SillyTavern = {
        getContext() {
            return {
                characters,
                extensionSettings: { worldbook_organizer: settings },
                getWorldInfoNames: () => [...worldNames],
                convertCharacterBook: (book) => ({ entries: { 0: { uid: 0, content: book.entries[0].content } } }),
                saveWorldInfo: async (name, payload) => {
                    savedBooks[name] = payload;
                    if (!worldNames.includes(name)) worldNames.push(name);
                },
                updateWorldInfoList: async () => {},
            };
        },
    };

    try {
        const res = await importEmbeddedWorldbookForCharacter('new.png', {
            renameOnConflict: true,
            settings,
        });
        assert.deepEqual(res, {
            status: 'imported',
            name: '共用书 (1)',
            originalName: '共用书',
            renamed: true,
        });
        assert.deepEqual(mergeRequests, [
            { avatar: 'new.png', data: { extensions: { world: '共用书 (1)' } } },
        ]);
        assert.equal(characters[0].data.extensions.world, '共用书');
        assert.equal(characters[1].data.extensions.world, '共用书 (1)');
        assert.equal(savedBooks['共用书'].entries[0].content, '原版书');
    } finally {
        if (prevST === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prevST;
        if (prevFetch === undefined) delete globalThis.fetch;
        else globalThis.fetch = prevFetch;
    }
});

test('isValidWorldbookJson and planWorldbookFileImport validate entries and allocate sequential names', () => {
    assert.equal(isValidWorldbookJson({ entries: {} }), true);
    assert.equal(isValidWorldbookJson({ entries: { 0: { uid: 0 } } }), true);
    assert.equal(isValidWorldbookJson({ entries: [] }), false);
    assert.equal(isValidWorldbookJson({}), false);
    assert.equal(isValidWorldbookJson(null), false);

    const plan = planWorldbookFileImport(
        [
            makeJsonFile('新书.json', { entries: {} }),
            makeJsonFile('旧书.json', { entries: {} }),
            makeJsonFile('旧书.json', { entries: {} }),
            makeJsonFile('旧书 (1).json', { entries: {} }),
            makeJsonFile('说明.txt', 'plain text'),
        ],
        ['旧书', '旧书 (1)'],
    );

    assert.deepEqual(plan.clean.map((x) => x.targetName), ['新书']);
    assert.deepEqual(plan.passthrough.map((x) => x.file.name), ['说明.txt']);
    assert.deepEqual(
        plan.conflicts.map((x) => ({ originalName: x.originalName, suggestedName: x.suggestedName })),
        [
            { originalName: '旧书', suggestedName: '旧书 (2)' },
            { originalName: '旧书', suggestedName: '旧书 (3)' },
            { originalName: '旧书 (1)', suggestedName: '旧书 (4)' },
        ],
    );
});

test('createWorldbookImportProtector covers passthrough, rename, overwrite, cancel, toggle off, invalid JSON and mixed batches', async () => {
    const createHarness = (initialSettings = { protectWorldbookImportOverwrite: true }) => {
        const worldNames = ['旧书', '旧书 (1)'];
        const savedCalls = [];
        const forwardedCalls = [];
        const trackedCalls = [];
        const toasts = [];
        let refreshCalls = 0;
        let afterImportCalls = 0;
        let settings = { ...initialSettings };
        let nextDecision = { canceled: true };

        const protector = createWorldbookImportProtector({
            getSettings: () => settings,
            getWorldNames: () => [...worldNames],
            trackImports: (fileNames, beforeNames) => trackedCalls.push({ fileNames, beforeNames }),
            saveWorldbook: async (name, payload, opts) => {
                savedCalls.push({ name, payload, opts });
                if (!worldNames.includes(name)) worldNames.push(name);
                return { ok: true, name };
            },
            refreshWorldList: async () => { refreshCalls += 1; },
            onAfterImport: async () => { afterImportCalls += 1; },
            showToast: (level, message) => toasts.push({ level, message }),
            promptConflict: async () => nextDecision,
            forwardNativeFiles: async (input, files) => {
                forwardedCalls.push(files.map((f) => f.name));
                // Simulate native re-dispatch hitting the same protector while bypass is active
                input.files = files;
                await protector.handleChange(makeChangeEvent(input));
                return true;
            },
        });

        return {
            protector,
            worldNames,
            savedCalls,
            forwardedCalls,
            trackedCalls,
            toasts,
            get refreshCalls() { return refreshCalls; },
            get afterImportCalls() { return afterImportCalls; },
            setSettings(next) { settings = next; },
            setDecision(decision) { nextDecision = decision; },
        };
    };

    // 1. Non-conflicting import passes through untouched
    {
        const h = createHarness();
        const input = { id: 'world_import_file', type: 'file', value: 'C:\\fakepath\\全新书.json', files: [makeJsonFile('全新书.json', { entries: {} })] };
        const ev = makeChangeEvent(input);
        const res = await h.protector.handleChange(ev);
        assert.deepEqual(res, { action: 'passthrough', intercepted: false });
        assert.equal(ev.prevented, false);
        assert.equal(ev.stopped, false);
        assert.equal(input.value, 'C:\\fakepath\\全新书.json');
        assert.equal(h.savedCalls.length, 0);
        assert.equal(h.trackedCalls.length, 1);
    }

    // 2. Conflicting import -> user chooses "save as (1)"
    {
        const h = createHarness();
        h.setDecision({ canceled: false, policies: ['rename'] });
        const payload = { entries: { 0: { uid: 0, comment: 'A', content: 'body' } } };
        const input = { id: 'world_import_file', type: 'file', value: 'C:\\fakepath\\旧书.json', files: [makeJsonFile('旧书.json', payload)] };
        const ev = makeChangeEvent(input);
        const res = await h.protector.handleChange(ev);
        assert.equal(ev.prevented, true);
        assert.equal(ev.stopped, true);
        assert.equal(input.value, '');
        assert.deepEqual(res.saved, ['旧书 (2)']);
        assert.equal(h.savedCalls.length, 1);
        assert.equal(h.savedCalls[0].name, '旧书 (2)');
        assert.equal(h.trackedCalls[0].fileNames[0], '旧书 (2).json');
        assert.equal(h.refreshCalls, 1);
        assert.equal(h.afterImportCalls, 1);
        assert.equal(h.toasts[0].level, 'success');
    }

    // 2b. Invalid JSON or JSON missing valid entries is rejected with 0 writes
    {
        const h = createHarness();
        h.setDecision({ canceled: false, policies: ['rename', 'rename'] });
        const input = {
            id: 'world_import_file',
            type: 'file',
            value: 'bad',
            files: [
                makeJsonFile('旧书.json', '{not json'),
                makeJsonFile('旧书 (1).json', { entries: ['invalid-array'] }),
            ],
        };
        const res = await h.protector.handleChange(makeChangeEvent(input));
        assert.equal(h.savedCalls.length, 0);
        assert.equal(res.saved.length, 0);
        assert.equal(res.errors.length, 2);
        assert.equal(h.toasts.at(-1).level, 'error');
    }

    // 3. Conflicting import -> user chooses "overwrite" (bypass avoids modal re-entry)
    {
        const h = createHarness();
        h.setDecision({ canceled: false, policies: ['overwrite'] });
        const input = { id: 'world_import_file', type: 'file', value: 'C:\\fakepath\\旧书.json', files: [makeJsonFile('旧书.json', { entries: {} })] };
        const ev = makeChangeEvent(input);
        const res = await h.protector.handleChange(ev);
        assert.equal(ev.prevented, true);
        assert.deepEqual(h.forwardedCalls, [['旧书.json']]);
        assert.equal(res.forwarded, 1);
        assert.equal(h.savedCalls.length, 0);
    }

    // 4. Conflicting import -> cancel writes nothing and clears input.value so re-selection works
    {
        const h = createHarness();
        h.setDecision({ canceled: true });
        const input = { id: 'world_import_file', type: 'file', value: 'C:\\fakepath\\旧书.json', files: [makeJsonFile('旧书.json', { entries: {} })] };
        const ev = makeChangeEvent(input);
        const res = await h.protector.handleChange(ev);
        assert.deepEqual(res, { action: 'canceled', intercepted: true, saved: [], forwarded: 0 });
        assert.equal(input.value, '');
        assert.equal(h.savedCalls.length, 0);
        assert.equal(h.forwardedCalls.length, 0);
        assert.equal(h.trackedCalls.length, 0);
    }

    // 5. Setting disabled -> completely unintercepted
    {
        const h = createHarness({ protectWorldbookImportOverwrite: false });
        const input = { id: 'world_import_file', type: 'file', value: 'C:\\fakepath\\旧书.json', files: [makeJsonFile('旧书.json', { entries: {} })] };
        const ev = makeChangeEvent(input);
        const res = await h.protector.handleChange(ev);
        assert.deepEqual(res, { action: 'passthrough', intercepted: false });
        assert.equal(ev.prevented, false);
        assert.equal(ev.stopped, false);
        assert.equal(input.value, 'C:\\fakepath\\旧书.json');
    }

    // 6. Mixed batch -> clean file forwarded, duplicates & conflicts safely saved sequentially
    {
        const h = createHarness();
        h.setDecision({ canceled: false, policies: ['rename', 'rename', 'skip'] });
        const input = {
            id: 'world_import_file',
            type: 'file',
            value: 'multi',
            files: [
                makeJsonFile('全新书.json', { entries: {} }),
                makeJsonFile('旧书.json', { entries: { 0: { uid: 0, content: 'A' } } }),
                makeJsonFile('旧书.json', { entries: { 0: { uid: 0, content: 'B' } } }),
                makeJsonFile('旧书 (1).json', { entries: { 0: { uid: 0, content: 'skip me' } } }),
            ],
        };
        const res = await h.protector.handleChange(makeChangeEvent(input));
        assert.deepEqual(res.saved, ['旧书 (2)', '旧书 (3)']);
        assert.deepEqual(h.forwardedCalls, [['全新书.json']]);
        assert.equal(res.forwarded, 1);
    }
});

test('protectWorldbookImportOverwrite normalizes and round-trips through backup export/import', () => {
    assert.equal(DEFAULT_SETTINGS.protectWorldbookImportOverwrite, true);
    assert.equal(normalizeSettings({}).protectWorldbookImportOverwrite, true);
    assert.equal(normalizeSettings({ protectWorldbookImportOverwrite: false }).protectWorldbookImportOverwrite, false);

    const exported = exportConfigData({ protectWorldbookImportOverwrite: false, groups: [] });
    assert.equal(exported.data.protectWorldbookImportOverwrite, false);

    const target = normalizeSettings({});
    const imported = importConfigData(target, exported);
    assert.equal(imported.ok, true);
    assert.equal(target.protectWorldbookImportOverwrite, false);
});
