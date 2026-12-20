import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    DEFAULT_SETTINGS,
    exportConfigData,
    extractWorldbookJsonBaseName,
    findCardsWithConflictingEmbeddedBooks,
    formatCharacterImportTime,
    formatImportDateSuffix,
    importConfigData,
    normalizeSettings,
    normalizeSuffixOptionsFromSettings,
    parseCharacterImportTimestamp,
    resolveUniqueWorldbookName,
    sanitizeWorldbookSuffix,
} from '../src/core.js';
import { importEmbeddedWorldbookForCharacter } from '../src/host.js';
import {
    collectExistingBookOwners,
    createCharacterFileImportProtector,
    createCharacterImportBookProtector,
    createWorldbookImportProtector,
    isValidWorldbookJson,
    planCharacterCardFileImport,
    planWorldbookFileImport,
} from '../src/worldbook-import-protect.js';
import {
    readReplacementCard,
    rewriteCharacterCardWorldbookFile,
} from '../src/character-replace-card.js';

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

test('character conflict actions warn about native overwrite or shared-book behavior without changing JSON import wording', () => {
    const source = readFileSync(new URL('../src/worldbook-import-protect.js', import.meta.url), 'utf8');
    assert.match(source, /按酒馆原生直接导入（可能覆盖或共用旧书）/);
    assert.match(source, /按酒馆原生导入（可能覆盖或共用）/);
    assert.match(source, /全部按酒馆原生导入（可能覆盖或共用旧书）/);
    assert.match(source, /按酒馆原生直接覆盖「\$\{esc\(single\.originalName\)\}」/);
    assert.doesNotMatch(source, /按酒馆原生直接导入（会覆盖旧书）|按酒馆原生导入（会覆盖）|全部按酒馆原生导入（会覆盖旧书）/);
});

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
                character_book: { name: '', entries: [{ id: 1, content: 'new' }] },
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
    const prevFetch = globalThis.fetch;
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
    globalThis.fetch = async (url) => {
        if (url === '/api/worldinfo/list') return Response.json(worldNames.map((file_id) => ({ file_id })));
        return new Response('', { status: 404 });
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
        if (prevFetch === undefined) delete globalThis.fetch;
        else globalThis.fetch = prevFetch;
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
        if (url === '/api/worldinfo/list') {
            return Response.json(worldNames.map((file_id) => ({ file_id })));
        }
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

test('importEmbeddedWorldbookForCharacter with onlyWhenMissing skips existing bindings & prevents CHAT_CHANGED import loops', async () => {
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const { readFileSync } = await import('node:fs');

    // Static check: index.js CHAT_CHANGED passes onlyWhenMissing: true
    const indexSrc = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
    assert.match(indexSrc, /importEmbeddedWorldbookForCharacter\(avatar,\s*\{[\s\S]*?renameOnConflict:[\s\S]*?onlyWhenMissing:\s*true/);

    const savedBooks = {
        '现存主书': { entries: { 0: { uid: 0, content: '已存在主书' } } },
        '同名冲突书': { entries: { 0: { uid: 0, content: '他人世界书' } } },
    };
    const worldNames = ['现存主书', '同名冲突书'];
    const saveCalls = [];
    const writeCalls = [];
    const settings = normalizeSettings({});

    const characters = [
        {
            name: '已绑卡',
            avatar: 'bound.png',
            data: {
                extensions: { world: '现存主书' },
                character_book: { name: '同名冲突书', entries: [{ id: 1, content: '卡内世界书' }] },
            },
        },
        {
            name: '未绑同名卡',
            avatar: 'unbound-existing.png',
            data: {
                extensions: { world: '' },
                character_book: { name: '现存主书', entries: [{ id: 2, content: '未绑卡内嵌' }] },
            },
        },
        {
            name: '缺失主书卡',
            avatar: 'missing-bound.png',
            data: {
                extensions: { world: '已删旧书' },
                character_book: { name: '同名冲突书', entries: [{ id: 3, content: '补导入内容' }] },
            },
        },
    ];

    globalThis.SillyTavern = {
        getContext() {
            return {
                characters,
                extensionSettings: { worldbook_organizer: settings },
                getWorldInfoNames: () => [...worldNames],
                convertCharacterBook: (book) => ({ entries: { 0: { uid: 0, content: book.entries[0].content } } }),
                saveWorldInfo: async (name, payload) => {
                    saveCalls.push(name);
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
    globalThis.fetch = async (url) => {
        if (url === '/api/worldinfo/list') return Response.json(worldNames.map((file_id) => ({ file_id })));
        return new Response('', { status: 404 });
    };

    try {
        // 1. Bound existing book + onlyWhenMissing + renameOnConflict => exists, 0 saves, 0 binding rewrites
        const r1 = await importEmbeddedWorldbookForCharacter('bound.png', {
            renameOnConflict: true,
            onlyWhenMissing: true,
            settings,
        });
        assert.deepEqual(r1, { status: 'exists', name: '现存主书' });
        assert.equal(saveCalls.length, 0);
        assert.equal(writeCalls.length, 0);
        assert.equal(characters[0].data.extensions.world, '现存主书');

        // 2. Unbound card whose embedded book.name already exists => exists, 0 saves
        const r2 = await importEmbeddedWorldbookForCharacter('unbound-existing.png', {
            renameOnConflict: true,
            onlyWhenMissing: true,
            settings,
        });
        assert.deepEqual(r2, { status: 'exists', name: '现存主书' });
        assert.equal(saveCalls.length, 0);
        assert.equal(writeCalls.length, 0);

        // 3. Missing bound book + conflicting embedded name: imports suffixed once, then second call stops with exists
        const r3First = await importEmbeddedWorldbookForCharacter('missing-bound.png', {
            renameOnConflict: true,
            onlyWhenMissing: true,
            settings,
        });
        assert.deepEqual(r3First, {
            status: 'imported',
            name: '同名冲突书 (1)',
            originalName: '同名冲突书',
            renamed: true,
        });
        assert.equal(characters[2].data.extensions.world, '同名冲突书 (1)');
        assert.deepEqual(saveCalls, ['同名冲突书 (1)']);

        const r3Second = await importEmbeddedWorldbookForCharacter('missing-bound.png', {
            renameOnConflict: true,
            onlyWhenMissing: true,
            settings,
        });
        assert.deepEqual(r3Second, { status: 'exists', name: '同名冲突书 (1)' });
        assert.equal(saveCalls.length, 1, 'second CHAT_CHANGED call must not generate (2)');
        assert.equal(writeCalls.length, 1);

        // 4. Manual save-as (onlyWhenMissing: false + renameOnConflict: true) still saves suffixed copy
        const rManual = await importEmbeddedWorldbookForCharacter('bound.png', {
            renameOnConflict: true,
            onlyWhenMissing: false,
            settings,
        });
        assert.equal(rManual.status, 'imported');
        assert.equal(rManual.name, '同名冲突书 (2)');
        assert.equal(saveCalls.length, 2);
    } finally {
        if (prevST === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prevST;
        if (prevFetch === undefined) delete globalThis.fetch;
        else globalThis.fetch = prevFetch;
    }
});

test('onlyWhenMissing keeps a known binding when the directory listing temporarily omits it', async () => {
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const saveCalls = [];
    const writeCalls = [];
    const character = {
        name: 'Bound card',
        avatar: 'bound-known.png',
        shallow: false,
        data: {
            extensions: { world: 'A' },
            character_book: { name: 'A', entries: [{ id: 1, content: 'embedded' }] },
        },
    };
    const context = {
        characters: [character],
        getWorldInfoNames: () => ['A'],
        convertCharacterBook: (book) => ({ entries: { 0: { uid: 0, content: book.entries[0].content } } }),
        saveWorldInfo: async (name) => { saveCalls.push(name); },
        updateWorldInfoList: async () => {},
        writeExtensionField: async (...args) => { writeCalls.push(args); },
    };
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.fetch = async (url) => url === '/api/worldinfo/list'
        ? Response.json([])
        : new Response('', { status: 404 });
    try {
        const result = await importEmbeddedWorldbookForCharacter('bound-known.png', {
            renameOnConflict: true,
            onlyWhenMissing: true,
        });
        assert.deepEqual(result, { status: 'exists', name: 'A' });
        assert.deepEqual(saveCalls, []);
        assert.deepEqual(writeCalls, []);
        assert.equal(character.data.extensions.world, 'A');
    } finally {
        if (prevST === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = prevST;
        if (prevFetch === undefined) delete globalThis.fetch; else globalThis.fetch = prevFetch;
    }
});

test('embedded import preserves a manual binding changed while worldbook save is pending', async () => {
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    let saveStarted;
    const started = new Promise((resolve) => { saveStarted = resolve; });
    let releaseSave;
    const saveGate = new Promise((resolve) => { releaseSave = resolve; });
    const saveCalls = [];
    const writeCalls = [];
    const character = {
        name: 'Unbound card',
        avatar: 'manual-change.png',
        shallow: false,
        data: {
            extensions: { world: '' },
            character_book: { name: 'A', entries: [{ id: 1, content: 'embedded' }] },
        },
    };
    const context = {
        characters: [character],
        getWorldInfoNames: () => [],
        convertCharacterBook: (book) => ({ entries: { 0: { uid: 0, content: book.entries[0].content } } }),
        saveWorldInfo: async (name) => {
            saveCalls.push(name);
            saveStarted();
            await saveGate;
        },
        updateWorldInfoList: async () => {},
        writeExtensionField: async (...args) => { writeCalls.push(args); },
    };
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.fetch = async (url) => url === '/api/worldinfo/list'
        ? Response.json([])
        : new Response('', { status: 404 });
    try {
        const importing = importEmbeddedWorldbookForCharacter('manual-change.png', {
            renameOnConflict: true,
            onlyWhenMissing: false,
        });
        await started;
        character.data.extensions.world = 'Manual book';
        releaseSave();
        const result = await importing;
        assert.equal(result.status, 'failed');
        assert.equal(result.saved, true);
        assert.equal(result.name, 'A');
        assert.match(result.error, /已保存.*绑定已变化.*未改绑/);
        assert.deepEqual(saveCalls, ['A']);
        assert.deepEqual(writeCalls, []);
        assert.equal(character.data.extensions.world, 'Manual book');
    } finally {
        releaseSave?.();
        if (prevST === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = prevST;
        if (prevFetch === undefined) delete globalThis.fetch; else globalThis.fetch = prevFetch;
    }
});

test('embedded import reports saved state when the later character binding write fails', async () => {
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const savedNames = [];
    const character = {
        name: 'Unbound card',
        avatar: 'binding-write-fails.png',
        shallow: false,
        data: {
            extensions: { world: '' },
            character_book: { name: 'A', entries: [{ id: 1, content: 'embedded' }] },
        },
    };
    const context = {
        characters: [character],
        getWorldInfoNames: () => [],
        convertCharacterBook: () => ({ entries: { 0: { uid: 0, content: 'embedded' } } }),
        saveWorldInfo: async (name) => { savedNames.push(name); },
        updateWorldInfoList: async () => {},
        writeExtensionField: async () => { throw new Error('binding store unavailable'); },
    };
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.fetch = async (url) => url === '/api/worldinfo/list'
        ? Response.json([])
        : new Response('', { status: 404 });
    try {
        const result = await importEmbeddedWorldbookForCharacter('binding-write-fails.png', {
            renameOnConflict: true,
            onlyWhenMissing: false,
        });
        assert.equal(result.status, 'failed');
        assert.equal(result.saved, true);
        assert.equal(result.name, 'A');
        assert.match(result.error, /世界书已保存.*绑定失败.*binding store unavailable/);
        assert.deepEqual(savedNames, ['A']);
        assert.equal(character.data.extensions.world, '');
    } finally {
        if (prevST === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = prevST;
        if (prevFetch === undefined) delete globalThis.fetch; else globalThis.fetch = prevFetch;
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

test('ordinary import renaming retries against the locked directory before choosing a free suffix', async () => {
    const diskNames = new Set(['A', 'A (1)']);
    const attempted = [];
    const writes = [];
    const protector = createWorldbookImportProtector({
        getSettings: () => ({ protectWorldbookImportOverwrite: true, protectWorldbookImportMode: 'ask' }),
        getWorldNames: () => ['A'],
        promptConflict: async ({ plan }) => {
            assert.equal(plan.conflicts[0].suggestedName, 'A (1)');
            return { canceled: false, policies: ['rename'] };
        },
        saveWorldbook: async (name, payload, options) => {
            attempted.push({ name, options });
            if ([...diskNames].some((existing) => existing.toLowerCase() === name.toLowerCase())) {
                return {
                    ok: false, conflict: true, conflictName: name, directoryNames: [...diskNames],
                    error: 'name already exists',
                };
            }
            diskNames.add(name);
            writes.push({ name, payload });
            return { ok: true, name };
        },
        refreshWorldList: async () => {},
        onAfterImport: async () => {},
    });
    const input = {
        id: 'world_import_file', type: 'file', value: 'A.json',
        files: [makeJsonFile('A.json', { entries: { 0: { uid: 0, content: 'new' } } })],
    };
    const result = await protector.handleChange(makeChangeEvent(input));
    assert.deepEqual(attempted.map(({ name }) => name), ['A (1)', 'A (2)']);
    assert.equal(attempted[0].options.batchConflictCheck, true);
    assert.deepEqual(writes.map(({ name }) => name), ['A (2)']);
    assert.ok(diskNames.has('A (1)'), 'the existing A (1) worldbook remains untouched');
    assert.deepEqual(result.saved, ['A (2)']);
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

test('createCharacterImportBookProtector detects post-import same-name/shared character books cleanly', async () => {
    const createCharHarness = ({ characters, worldNames, settings = { protectWorldbookImportOverwrite: true, cachedCharBindings: {} }, fullCards = {} } = {}) => {
        const prompts = [];
        const splitCalls = [];
        const toasts = [];
        let refreshCount = 0;
        let nextChoice = 'rename';

        const protector = createCharacterImportBookProtector({
            delayMs: 0,
            getSettings: () => settings,
            getCharacters: () => characters,
            getWorldNames: () => [...worldNames],
            fetchFullCharacter: async (avatar) => {
                if (fullCards[avatar]) return fullCards[avatar];
                return characters.find((c) => c.avatar === avatar) || null;
            },
            importEmbeddedBook: async (avatar, opts) => {
                splitCalls.push({ avatar, opts });
                const card = fullCards[avatar] || characters.find((c) => c.avatar === avatar);
                const base = card?.data?.character_book?.name || card?.data?.extensions?.world || '角色书';
                const targetName = resolveUniqueWorldbookName(base, worldNames);
                worldNames.push(targetName);
                if (card?.data) {
                    (card.data.extensions ||= {}).world = targetName;
                }
                return { status: 'imported', name: targetName, originalName: base, renamed: true };
            },
            refreshAfterSplit: async () => { refreshCount += 1; },
            showToast: (level, message) => toasts.push({ level, message }),
            promptConflict: async (info) => {
                prompts.push(info);
                return nextChoice;
            },
        });

        return {
            protector,
            prompts,
            splitCalls,
            toasts,
            get refreshCount() { return refreshCount; },
            setChoice(c) { nextChoice = c; },
            setSetting(patch) { Object.assign(settings, patch); },
        };
    };

    // 1. First card owning '世界书A' solely -> 0 prompts
    {
        const characters = [
            {
                name: '角色甲',
                avatar: '角色甲.png',
                shallow: false,
                data: {
                    name: '角色甲',
                    extensions: { world: '世界书A' },
                    character_book: { name: '世界书A', entries: [{ id: 0, content: 'first' }] },
                },
            },
        ];
        const h = createCharHarness({ characters, worldNames: ['世界书A'] });
        await h.protector.handleCharacterImported('角色甲.png');
        assert.equal(h.prompts.length, 0);
        assert.equal(h.splitCalls.length, 0);
    }

    // 2. Second same-name card sharing '世界书A' (even when Card #1 is shallow and unscanned!)
    {
        const characters = [
            { name: '角色甲', avatar: '角色甲.png', shallow: true },
        ];
        const fullCards = {
            '角色甲.png': {
                name: '角色甲',
                avatar: '角色甲.png',
                shallow: false,
                data: {
                    name: '角色甲',
                    extensions: { world: '世界书A' },
                    character_book: { name: '世界书A', entries: [{ id: 0, content: 'card1' }] },
                },
            },
        };
        const worldNames = ['世界书A'];
        const h = createCharHarness({ characters, worldNames, fullCards });
        h.protector.seedBaselineIfEmpty(characters);

        const card2 = {
            name: '角色甲',
            avatar: '角色甲 (1).png',
            shallow: false,
            data: {
                name: '角色甲',
                extensions: { world: '世界书A' },
                character_book: { name: '世界书A', entries: [{ id: 0, content: 'card2' }] },
            },
        };
        characters.push(card2);
        await h.protector.handleCharacterImported('角色甲 (1).png');

        assert.equal(h.prompts.length, 1);
        assert.equal(h.prompts[0].suggestedName, '世界书A (1)');
        assert.deepEqual(h.prompts[0].sharedCharNames, ['角色甲']);
        assert.equal(h.splitCalls.length, 1);
        assert.equal(h.splitCalls[0].avatar, '角色甲 (1).png');
        assert.equal(h.splitCalls[0].opts.renameOnConflict, true);
        assert.equal(card2.data.extensions.world, '世界书A (1)');
        assert.equal(fullCards['角色甲.png'].data.extensions.world, '世界书A');
        assert.equal(h.refreshCount, 1);
        assert.equal(h.toasts[0].level, 'success');
    }

    // 3. Unbound second card with embedded book colliding with '世界书A' + payload without .png + list fallback
    {
        const characters = [
            {
                name: '角色甲',
                avatar: '角色甲.png',
                shallow: false,
                data: { name: '角色甲', extensions: { world: '世界书A' } },
            },
        ];
        const h = createCharHarness({ characters, worldNames: ['世界书A'] });
        h.protector.seedBaselineIfEmpty(characters);

        characters.push({
            name: '角色甲新版',
            avatar: '角色甲新版.png',
            shallow: false,
            data: {
                name: '角色甲新版',
                extensions: { world: '' },
                character_book: { name: '世界书A', entries: [{ id: 0, content: 'unbound-v2' }] },
            },
        });
        // Payload omits .png extension
        await h.protector.handleCharacterImported('角色甲新版');
        assert.equal(h.prompts.length, 1);
        assert.equal(h.prompts[0].conflictName, '世界书A');
        assert.equal(h.prompts[0].suggestedName, '世界书A (1)');

        // Third card caught purely by handleCharacterListLoaded() fallback when CHARACTER_IMPORTED wasn't emitted
        characters.push({
            name: '角色甲第三版',
            avatar: '角色甲第三版.png',
            shallow: false,
            data: {
                name: '角色甲第三版',
                extensions: { world: '' },
                character_book: { name: '世界书A', entries: [{ id: 0, content: 'v3' }] },
            },
        });
        await h.protector.handleCharacterListLoaded();
        assert.equal(h.prompts.length, 2);
        assert.equal(h.prompts[1].suggestedName, '世界书A (2)');

        // Repeated CHARACTER_PAGE_LOADED does NOT re-prompt for already handled avatars
        await h.protector.handleCharacterListLoaded();
        assert.equal(h.prompts.length, 2);
    }

    // 4. protectWorldbookImportOverwrite: false and rename/duplicate baseline sync produce 0 prompts
    {
        const characters = [
            { name: '角色A', avatar: 'A.png', shallow: false, data: { extensions: { world: '共用书' } } },
        ];
        const h = createCharHarness({ characters, worldNames: ['共用书'] });
        h.protector.seedBaselineIfEmpty(characters);

        // User duplicated card -> syncBaseline on CHARACTER_DUPLICATED ignores it
        characters.push({
            name: '角色A (Copy)',
            avatar: 'A (Copy).png',
            shallow: false,
            data: {
                extensions: { world: '共用书' },
                character_book: { name: '共用书', entries: [{ id: 0, content: 'dup' }] },
            },
        });
        h.protector.syncBaseline(characters);
        await h.protector.handleCharacterListLoaded();
        assert.equal(h.prompts.length, 0);

        // Protection disabled
        h.setSetting({ protectWorldbookImportOverwrite: false });
        characters.push({
            name: '角色B',
            avatar: 'B.png',
            shallow: false,
            data: {
                extensions: { world: '共用书' },
                character_book: { name: '共用书', entries: [{ id: 0, content: 'off' }] },
            },
        });
        await h.protector.handleCharacterImported('B.png');
        assert.equal(h.prompts.length, 0);
    }

    // 5. dispose() cancels pending delayed inspection cleanly
    {
        const characters = [
            { name: '老卡', avatar: 'old.png', shallow: false, data: { extensions: { world: '共享书' } } },
        ];
        const prompts = [];
        const protector = createCharacterImportBookProtector({
            delayMs: 50,
            getSettings: () => ({ protectWorldbookImportOverwrite: true }),
            getCharacters: () => characters,
            getWorldNames: () => ['共享书'],
            fetchFullCharacter: async (av) => characters.find((c) => c.avatar === av),
            importEmbeddedBook: async () => ({ status: 'imported', name: '共享书 (1)' }),
            promptConflict: async (info) => { prompts.push(info); return 'rename'; },
        });
        protector.seedBaselineIfEmpty(characters);
        characters.push({
            name: '新卡',
            avatar: 'new.png',
            shallow: false,
            data: {
                extensions: { world: '共享书' },
                character_book: { name: '共享书', entries: [{ id: 0, content: 'new' }] },
            },
        });
        const pending = protector.handleCharacterImported('new.png');
        protector.dispose();
        await pending;
        await new Promise((r) => setTimeout(r, 70));
        assert.equal(prompts.length, 0);
    }
});

function buildTestPngChunk(type, dataBytes) {
    const encoder = new TextEncoder();
    const raw = new Uint8Array(dataBytes.length + 12);
    const view = new DataView(raw.buffer);
    view.setUint32(0, dataBytes.length);
    raw.set(encoder.encode(type), 4);
    raw.set(dataBytes, 8);
    let crc = 0xffffffff;
    for (const byte of raw.subarray(4, raw.length - 4)) {
        crc ^= byte;
        for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    view.setUint32(raw.length - 4, crc ^ 0xffffffff);
    return raw;
}

function makePngCardFile(fileName, card, { keys = ['ccv3', 'chara'] } = {}) {
    const encoder = new TextEncoder();
    const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = buildTestPngChunk('IHDR', Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
    const textChunks = keys.map((key) => {
        const json = encoder.encode(JSON.stringify(card));
        const b64 = Buffer.from(json).toString('base64');
        return buildTestPngChunk('tEXt', encoder.encode(`${key}\0${b64}`));
    });
    const iend = buildTestPngChunk('IEND', new Uint8Array(0));
    return new File([sig, ihdr, ...textChunks, iend], fileName, { type: 'image/png' });
}

test('rewriteCharacterCardWorldbookFile rewrites PNG (ccv3 + chara) and JSON cards cleanly while preserving other data', async () => {
    const baseCard = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: '角色甲',
            description: '保持不变的角色描述',
            extensions: { world: '角色甲原书', custom_flag: 42 },
            character_book: {
                name: '角色甲原书',
                entries: [{ id: 0, comment: '条目一', content: '新卡内容' }],
            },
        },
    };

    const pngFile = makePngCardFile('角色甲.png', baseCard, { keys: ['ccv3', 'chara'] });
    const pngPreview = await readReplacementCard(pngFile);
    const rewrittenPng = rewriteCharacterCardWorldbookFile(pngPreview, '角色甲原书 (1)');
    const reparsedPng = await readReplacementCard(rewrittenPng);
    assert.equal(rewrittenPng.name, '角色甲.png');
    assert.equal(reparsedPng.card.data.extensions.world, '角色甲原书 (1)');
    assert.equal(reparsedPng.card.data.character_book.name, '角色甲原书 (1)');
    assert.equal(reparsedPng.card.data.description, '保持不变的角色描述');
    assert.equal(reparsedPng.card.data.extensions.custom_flag, 42);
    // Verify BOTH ccv3 and chara chunks were updated inside the PNG
    assert.equal(reparsedPng.chunks.filter((c) => c.key === 'ccv3' || c.key === 'chara').length, 2);
    const withoutCcv3 = reparsedPng.chunks.filter((c) => c.key !== 'ccv3');
    const charaChunk = withoutCcv3.find((c) => c.key === 'chara');
    const charaJson = JSON.parse(Buffer.from(new TextDecoder().decode(charaChunk.data.subarray(charaChunk.separator + 1)), 'base64').toString('utf8'));
    assert.equal(charaJson.data.character_book.name, '角色甲原书 (1)');
    assert.equal(charaJson.data.extensions.world, '角色甲原书 (1)');

    const jsonFile = new File([JSON.stringify(baseCard)], '角色甲.json', { type: 'application/json' });
    const jsonPreview = await readReplacementCard(jsonFile);
    const rewrittenJson = rewriteCharacterCardWorldbookFile(jsonPreview, '角色甲原书 (1)');
    const reparsedJson = await readReplacementCard(rewrittenJson);
    assert.equal(reparsedJson.card.data.extensions.world, '角色甲原书 (1)');
    assert.equal(reparsedJson.card.data.character_book.name, '角色甲原书 (1)');
});

test('planCharacterCardFileImport partitions clean cards, conflicting PNG/JSON cards, multi-file duplicates and non-card passthroughs', async () => {
    const pngClean = makePngCardFile('干净卡.png', {
        data: { name: '干净角色', extensions: { world: '新书' }, character_book: { name: '新书', entries: [{ id: 0, content: 'x' }] } },
    });
    const pngConflict = makePngCardFile('冲突卡.png', {
        data: { name: '旧角', extensions: { world: '既有世界书' }, character_book: { name: '既有世界书', entries: [{ id: 0, content: 'y' }] } },
    });
    const jsonEmptyBookName = new File([JSON.stringify({
        data: { name: '空名卡', extensions: {}, character_book: { name: '', entries: [{ id: 0, content: 'z' }] } },
    })], '空名卡.json', { type: 'application/json' });
    const batchDup1 = makePngCardFile('同批一.png', {
        data: { name: '同批', extensions: {}, character_book: { name: '同批独占书', entries: [{ id: 0, content: '1' }] } },
    });
    const batchDup2 = makePngCardFile('同批二.png', {
        data: { name: '同批', extensions: {}, character_book: { name: '同批独占书', entries: [{ id: 0, content: '2' }] } },
    });
    const worldJson = new File([JSON.stringify({ entries: { 0: { uid: 0, content: 'wb' } } })], '普通世界书.json', { type: 'application/json' });
    const charxFile = new File(['zip'], 'card.charx', { type: 'application/octet-stream' });

    const plan = await planCharacterCardFileImport(
        [pngClean, pngConflict, jsonEmptyBookName, batchDup1, batchDup2, worldJson, charxFile],
        ['既有世界书', "空名卡's Lorebook"],
    );

    assert.deepEqual(plan.clean.map((x) => x.targetName), ['新书', '同批独占书']);
    assert.deepEqual(plan.passthrough.map((x) => x.file.name), ['普通世界书.json', 'card.charx']);
    assert.deepEqual(
        plan.conflicts.map((c) => ({ file: c.file.name, originalName: c.originalName, suggestedName: c.suggestedName })),
        [
            { file: '冲突卡.png', originalName: '既有世界书', suggestedName: '既有世界书 (1)' },
            { file: '空名卡.json', originalName: "空名卡's Lorebook", suggestedName: "空名卡's Lorebook (1)" },
            { file: '同批二.png', originalName: '同批独占书', suggestedName: '同批独占书 (1)' },
        ],
    );
});

test('createCharacterFileImportProtector handles clean passthrough, conflict rename, keep, cancel, and toggle off', async () => {
    const createFileHarness = (initialSettings = { protectWorldbookImportOverwrite: true }) => {
        const worldNames = ['同卡书'];
        const forwardedBatches = [];
        const savedFallbacks = [];
        const keepChars = [];
        const toasts = [];
        let refreshCalls = 0;
        let promptCalls = 0;
        let settings = { ...initialSettings };
        let nextDecision = { canceled: true };

        const protector = createCharacterFileImportProtector({
            fallbackDelayMs: 0,
            getSettings: () => settings,
            getWorldNames: () => [...worldNames],
            ensureWorldbookSaved: async (name, book) => {
                savedFallbacks.push({ name, book });
                if (!worldNames.includes(name)) worldNames.push(name);
                return { status: 'created', name };
            },
            refreshAfterImport: async () => { refreshCalls += 1; },
            onExplicitKeep: (charName) => keepChars.push(charName),
            showToast: (level, msg) => toasts.push({ level, msg }),
            promptConflict: async () => { promptCalls += 1; return nextDecision; },
            forwardInputFiles: async (input, files) => {
                forwardedBatches.push(files);
                input.files = files;
                await protector.handleInputChange(makeChangeEvent(input));
                return true;
            },
        });

        return {
            protector,
            forwardedBatches,
            savedFallbacks,
            keepChars,
            toasts,
            get refreshCalls() { return refreshCalls; },
            get promptCalls() { return promptCalls; },
            setSettings(next) { settings = next; },
            setDecision(d) { nextDecision = d; },
        };
    };

    const cleanCard = makePngCardFile('全新角色.png', {
        data: { name: '全新角色', extensions: { world: '全新世界书' }, character_book: { name: '全新世界书', entries: [{ id: 0, content: 'clean' }] } },
    });
    const conflictCard = makePngCardFile('同名新卡.png', {
        data: { name: '角色A', extensions: { world: '同卡书' }, character_book: { name: '同卡书', entries: [{ id: 0, content: 'new-v2' }] } },
    });

    // 1. Clean card -> zero prompts, original file re-forwarded once via bypass
    {
        const h = createFileHarness();
        const input = { id: 'character_import_file', type: 'file', value: 'clean', files: [cleanCard] };
        const ev = makeChangeEvent(input);
        const res = await h.protector.handleInputChange(ev);
        assert.equal(res.action, 'passthrough');
        assert.equal(h.promptCalls, 0);
        assert.equal(h.forwardedBatches.length, 1);
        assert.equal(h.forwardedBatches[0][0], cleanCard);
    }

    // 2. Conflicting card + rename -> forwards rewritten PNG with '(1)' and triggers fallback save check
    {
        const h = createFileHarness();
        h.setDecision({ canceled: false, policies: ['rename'] });
        const input = { id: 'character_import_file', type: 'file', value: 'conflict', files: [conflictCard] };
        const res = await h.protector.handleInputChange(makeChangeEvent(input));
        assert.equal(input.value, '');
        assert.deepEqual(res.renamed, ['同卡书 (1)']);
        assert.equal(h.forwardedBatches.length, 1);
        const forwardedCard = await readReplacementCard(h.forwardedBatches[0][0]);
        assert.equal(forwardedCard.card.data.character_book.name, '同卡书 (1)');
        assert.equal(forwardedCard.card.data.extensions.world, '同卡书 (1)');
        assert.equal(h.savedFallbacks.length, 1);
        assert.equal(h.savedFallbacks[0].name, '同卡书 (1)');
        assert.equal(h.refreshCalls, 1);
        assert.equal(h.toasts[0].level, 'success');
    }

    // 3. Conflicting card + keep -> forwards unmodified original file & calls onExplicitKeep
    {
        const h = createFileHarness();
        h.setDecision({ canceled: false, policies: ['keep'] });
        const input = { id: 'character_import_file', type: 'file', value: 'keep', files: [conflictCard] };
        const res = await h.protector.handleInputChange(makeChangeEvent(input));
        assert.deepEqual(res.renamed, []);
        assert.equal(h.forwardedBatches[0][0], conflictCard);
        assert.deepEqual(h.keepChars, ['角色A']);
        assert.equal(h.savedFallbacks.length, 0);
    }

    // 4. Conflicting card + cancel -> clears input.value, 0 forwards
    {
        const h = createFileHarness();
        h.setDecision({ canceled: true });
        const input = { id: 'character_import_file', type: 'file', value: 'cancel', files: [conflictCard] };
        const res = await h.protector.handleInputChange(makeChangeEvent(input));
        assert.equal(res.action, 'canceled');
        assert.equal(input.value, '');
        assert.equal(h.forwardedBatches.length, 0);
    }

    // 5. Setting OFF -> zero interception
    {
        const h = createFileHarness({ protectWorldbookImportOverwrite: false });
        const input = { id: 'character_import_file', type: 'file', value: 'off', files: [conflictCard] };
        const ev = makeChangeEvent(input);
        const res = await h.protector.handleInputChange(ev);
        assert.deepEqual(res, { action: 'passthrough', intercepted: false });
        assert.equal(ev.prevented, false);
        assert.equal(input.value, 'off');
    }
});

test('parseCharacterImportTimestamp and formatCharacterImportTime handle date_added and ST create_date', () => {
    const nowSameYear = new Date(2026, 11, 15, 15, 0, 0).getTime();
    const addedMs = new Date(2026, 11, 10, 21, 15, 0).getTime();
    assert.equal(parseCharacterImportTimestamp({ date_added: addedMs }), addedMs);
    assert.equal(formatCharacterImportTime({ date_added: addedMs }, nowSameYear), '12-10 21:15 导入');

    // Prior year includes year
    const prevYearMs = new Date(2025, 4, 3, 8, 5, 0).getTime();
    assert.equal(formatCharacterImportTime({ date_added: prevYearMs }, nowSameYear), '2025-05-03 08:05 导入');

    // ST create_date format fallback
    const stCard = { create_date: '2026-12-12 @09h 07m 30s 123ms' };
    assert.ok(parseCharacterImportTimestamp(stCard) > 0);
    assert.equal(formatCharacterImportTime(stCard, nowSameYear), '12-12 09:07 导入');

    // Missing / invalid returns ''
    assert.equal(parseCharacterImportTimestamp({}), null);
    assert.equal(formatCharacterImportTime({}), '');
});

test('onboarding mode settings round-trip and protectors honor auto mode and preference callbacks', async () => {
    assert.equal(DEFAULT_SETTINGS.protectWorldbookImportMode, 'ask');
    assert.equal(DEFAULT_SETTINGS.protectWorldbookImportIntroSeen, false);
    assert.equal(normalizeSettings({ protectWorldbookImportMode: 'invalid' }).protectWorldbookImportMode, 'ask');

    const exported = exportConfigData({
        protectWorldbookImportOverwrite: true,
        protectWorldbookImportMode: 'auto',
        protectWorldbookImportIntroSeen: true,
        groups: [],
    });
    assert.equal(exported.data.protectWorldbookImportMode, 'auto');
    assert.equal(exported.data.protectWorldbookImportIntroSeen, true);

    const target = normalizeSettings({});
    importConfigData(target, exported);
    assert.equal(target.protectWorldbookImportMode, 'auto');
    assert.equal(target.protectWorldbookImportIntroSeen, true);

    // Protector honors dontAskAgain, disableProtection, and auto mode
    const prefUpdates = [];
    let settings = normalizeSettings({});
    const worldNames = ['书X'];
    let promptCalls = 0;
    let nextDecision = { canceled: false, policies: ['rename'], dontAskAgain: true };
    const protector = createCharacterFileImportProtector({
        fallbackDelayMs: 0,
        getSettings: () => settings,
        getWorldNames: () => [...worldNames],
        onPreferenceChange: ({ introSeen, mode, enabled }) => {
            prefUpdates.push({ introSeen, mode, enabled });
            if (introSeen) settings.protectWorldbookImportIntroSeen = true;
            if (mode) settings.protectWorldbookImportMode = mode;
            if (typeof enabled === 'boolean') settings.protectWorldbookImportOverwrite = enabled;
        },
        ensureWorldbookSaved: async (name) => { worldNames.push(name); return { status: 'created', name }; },
        promptConflict: async ({ isFirstTime }) => {
            promptCalls += 1;
            return { ...nextDecision, observedFirstTime: isFirstTime };
        },
        forwardInputFiles: async () => true,
    });

    const card = makePngCardFile('X.png', {
        data: { name: '角色X', extensions: { world: '书X' }, character_book: { name: '书X', entries: [{ id: 0, content: 'x' }] } },
    });

    // 1. First trigger with dontAskAgain switches mode to 'auto'
    const res1 = await protector.handleInputChange(makeChangeEvent({ id: 'character_import_file', type: 'file', value: 'x', files: [card] }));
    assert.deepEqual(res1.renamed, ['书X (1)']);
    assert.equal(promptCalls, 1);
    assert.deepEqual(prefUpdates[0], { introSeen: true, mode: 'auto', enabled: undefined });

    // 2. Subsequent trigger skips prompt completely (mode === 'auto')
    const res2 = await protector.handleInputChange(makeChangeEvent({ id: 'character_import_file', type: 'file', value: 'x2', files: [card] }));
    assert.deepEqual(res2.renamed, ['书X (2)']);
    assert.equal(promptCalls, 1);

    // 3. Explicit disable switches setting off
    settings.protectWorldbookImportMode = 'ask';
    settings.protectWorldbookImportIntroSeen = false;
    nextDecision = { canceled: false, policies: ['keep'], disableProtection: true };
    const res3 = await protector.handleInputChange(makeChangeEvent({ id: 'character_import_file', type: 'file', value: 'x3', files: [card] }));
    assert.deepEqual(res3.renamed, []);
    assert.equal(settings.protectWorldbookImportOverwrite, false);
    assert.equal(settings.protectWorldbookImportIntroSeen, true);
});

test('collectExistingBookOwners finds primary/shallow/extra bindings sorted chronologically and passes them to promptConflict', async () => {
    const nowSameYear = new Date(2026, 11, 15, 15, 0, 0).getTime();
    const olderMs = new Date(2026, 11, 8, 9, 5, 0).getTime();
    const newerMs = new Date(2026, 11, 12, 20, 30, 0).getTime();

    const characters = [
        {
            avatar: 'newer.png',
            name: '新版周之逸',
            date_added: newerMs,
            shallow: true,
        },
        {
            avatar: 'older.png',
            name: '旧版周之逸',
            date_added: olderMs,
            shallow: false,
            data: { name: '旧版周之逸', extensions: { world: '故事开始书' } },
        },
        {
            avatar: 'extra.png',
            name: '附加绑定卡',
            shallow: false,
            data: { name: '附加绑定卡', create_date: '2026-12-10 @21h 15m 00s', extensions: { world: '别的书' } },
        },
    ];
    const cachedCharBindings = {
        'newer.png': { name: '新版周之逸', primary: '故事开始书' },
    };
    const charLore = [
        { file_name: 'extra.png', extraBooks: ['故事开始书'] },
    ];

    const owners = collectExistingBookOwners('故事开始书', {
        characters,
        cachedCharBindings,
        charLore,
        now: nowSameYear,
    });
    assert.deepEqual(
        owners.map((o) => ({ avatar: o.avatar, name: o.name, role: o.role, importTime: o.importTime })),
        [
            { avatar: 'older.png', name: '旧版周之逸', role: '主绑定', importTime: '12-08 09:05 导入' },
            { avatar: 'extra.png', name: '附加绑定卡', role: '附加绑定', importTime: '12-10 21:15 导入' },
            { avatar: 'newer.png', name: '新版周之逸', role: '主绑定', importTime: '12-12 20:30 导入' },
        ],
    );

    const excluded = collectExistingBookOwners('故事开始书', {
        characters,
        cachedCharBindings,
        charLore,
        excludeAvatar: 'newer.png',
        now: nowSameYear,
    });
    assert.deepEqual(excluded.map((o) => o.avatar), ['older.png', 'extra.png']);

    // Propagation into character-file protector & worldbook JSON protector promptConflict plans
    let capturedFileConflict = null;
    const fileProtector = createCharacterFileImportProtector({
        getSettings: () => ({ protectWorldbookImportOverwrite: true, protectWorldbookImportMode: 'ask' }),
        getWorldNames: () => ['故事开始书'],
        getBookOwners: (name) => collectExistingBookOwners(name, { characters, cachedCharBindings, charLore, now: nowSameYear }),
        promptConflict: async ({ plan }) => {
            capturedFileConflict = plan.conflicts[0];
            return { canceled: true };
        },
        forwardInputFiles: async () => true,
    });
    const png = makePngCardFile('DK.png', {
        data: { name: 'DK周之逸', extensions: { world: '故事开始书' }, character_book: { name: '故事开始书', entries: [{ id: 0, content: 'x' }] } },
    });
    await fileProtector.handleInputChange(makeChangeEvent({ id: 'character_import_file', type: 'file', value: 'dk', files: [png] }));
    assert.equal(capturedFileConflict.existingOwners.length, 3);
    assert.equal(capturedFileConflict.existingOwners[0].importTime, '12-08 09:05 导入');

    let capturedBookConflict = null;
    const bookProtector = createWorldbookImportProtector({
        getSettings: () => ({ protectWorldbookImportOverwrite: true, protectWorldbookImportMode: 'ask' }),
        getWorldNames: () => ['故事开始书'],
        getBookOwners: (name) => collectExistingBookOwners(name, { characters, cachedCharBindings, charLore, now: nowSameYear }),
        promptConflict: async ({ plan }) => {
            capturedBookConflict = plan.conflicts[0];
            return { canceled: true };
        },
    });
    await bookProtector.handleChange(makeChangeEvent({
        id: 'world_import_file',
        type: 'file',
        value: 'wb',
        files: [makeJsonFile('故事开始书.json', { entries: { 0: { uid: 0, content: 'wb' } } })],
    }));
    assert.equal(capturedBookConflict.existingOwners.length, 3);
    assert.equal(capturedBookConflict.existingOwners[1].name, '附加绑定卡');
});

test('custom/date import suffix options, settings round-trip, and per-import customNames work end to end', async () => {
    const fixedNow = new Date(2026, 11, 15, 16, 0, 0).getTime();
    assert.equal(formatImportDateSuffix(fixedNow), '12-15');
    assert.equal(sanitizeWorldbookSuffix('  -新版/v2?:*  '), '-新版v2');

    // Date suffix + fallback numeric collision
    assert.equal(
        resolveUniqueWorldbookName('故事书', ['故事书'], { suffixMode: 'date', now: fixedNow }),
        '故事书 12-15',
    );
    assert.equal(
        resolveUniqueWorldbookName('故事书', ['故事书', '故事书 12-15'], { suffixMode: 'date', now: fixedNow }),
        '故事书 12-15 (1)',
    );

    // Custom suffix: punctuation-prefixed vs plain word + collision fallback
    assert.equal(
        resolveUniqueWorldbookName('故事书', ['故事书'], { suffixMode: 'custom', customSuffix: '-新版' }),
        '故事书-新版',
    );
    assert.equal(
        resolveUniqueWorldbookName('故事书', ['故事书', '故事书-新版'], { suffixMode: 'custom', customSuffix: '-新版' }),
        '故事书-新版 (1)',
    );
    assert.equal(
        resolveUniqueWorldbookName('故事书', ['故事书'], { suffixMode: 'custom', customSuffix: '备份' }),
        '故事书 备份',
    );

    // Settings normalize + backup export/import round-trip
    assert.equal(DEFAULT_SETTINGS.protectWorldbookImportSuffixMode, 'number');
    assert.equal(DEFAULT_SETTINGS.protectWorldbookImportCustomSuffix, '');
    assert.deepEqual(
        normalizeSuffixOptionsFromSettings({ protectWorldbookImportSuffixMode: 'bad', protectWorldbookImportCustomSuffix: 'a/b' }),
        { suffixMode: 'number', customSuffix: 'ab' },
    );
    const exported = exportConfigData({
        protectWorldbookImportOverwrite: true,
        protectWorldbookImportSuffixMode: 'custom',
        protectWorldbookImportCustomSuffix: '-新版',
        groups: [],
    });
    const importedTarget = normalizeSettings({});
    importConfigData(importedTarget, exported);
    assert.equal(importedTarget.protectWorldbookImportSuffixMode, 'custom');
    assert.equal(importedTarget.protectWorldbookImportCustomSuffix, '-新版');

    // Worldbook JSON protector uses settings default suffix AND honors customNames override
    const worldNames = ['书Z'];
    const saved = [];
    const bookProtector = createWorldbookImportProtector({
        getSettings: () => ({
            protectWorldbookImportOverwrite: true,
            protectWorldbookImportMode: 'ask',
            protectWorldbookImportSuffixMode: 'custom',
            protectWorldbookImportCustomSuffix: '-备份',
        }),
        getWorldNames: () => [...worldNames],
        saveWorldbook: async (name) => {
            worldNames.push(name);
            saved.push(name);
            return { ok: true, name };
        },
        promptConflict: async ({ plan }) => {
            assert.equal(plan.conflicts[0].suggestedName, '书Z-备份');
            return { canceled: false, policies: ['rename'], customNames: ['手写新书名'] };
        },
    });
    await bookProtector.handleChange(makeChangeEvent({
        id: 'world_import_file',
        type: 'file',
        value: 'z',
        files: [makeJsonFile('书Z.json', { entries: { 0: { uid: 0, content: 'x' } } })],
    }));
    assert.deepEqual(saved, ['手写新书名']);

    // Character file protector passes default suffix + honors customNames override
    const charWorldNames = ['卡书'];
    let forwardedCard = null;
    const fileProtector = createCharacterFileImportProtector({
        fallbackDelayMs: 0,
        getSettings: () => ({
            protectWorldbookImportOverwrite: true,
            protectWorldbookImportMode: 'ask',
            protectWorldbookImportSuffixMode: 'custom',
            protectWorldbookImportCustomSuffix: '-新版',
        }),
        getWorldNames: () => [...charWorldNames],
        promptConflict: async ({ plan }) => {
            assert.equal(plan.conflicts[0].suggestedName, '卡书-新版');
            return { canceled: false, policies: ['rename'], customNames: ['临时改名卡书'] };
        },
        forwardInputFiles: async (_in, files) => {
            forwardedCard = await readReplacementCard(files[0]);
            return true;
        },
        ensureWorldbookSaved: async (name) => ({ status: 'created', name }),
    });
    const png = makePngCardFile('卡.png', {
        data: { name: '卡', extensions: { world: '卡书' }, character_book: { name: '卡书', entries: [{ id: 0, content: 'x' }] } },
    });
    const charRes = await fileProtector.handleInputChange(makeChangeEvent({ id: 'character_import_file', type: 'file', value: 'c', files: [png] }));
    assert.deepEqual(charRes.renamed, ['临时改名卡书']);
    assert.equal(forwardedCard.card.data.character_book.name, '临时改名卡书');
});
