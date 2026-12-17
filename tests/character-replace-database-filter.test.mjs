import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const clone = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
const jsonResponse = (data, init = {}) => ({
    ok: init.ok ?? true, status: init.status ?? 200,
    json: async () => clone(data), text: async () => JSON.stringify(data),
});
const entry = (uid, comment, content = `body-${uid}`) => ({ uid, comment, content, key: [comment] });

function oldCardWithEmbedded(entries) {
    return {
        avatar: 'old.png', name: 'Hero',
        data: {
            name: 'Hero', extensions: { world: 'MissingBook' },
            character_book: { name: 'Old Backup', entries },
        },
    };
}
function incomingCard(entries = [{ uid: 0, comment: 'new', content: 'New body' }]) {
    return { card: { data: { name: 'Hero', character_book: { name: 'Incoming', entries } } } };
}

test('replacement comparison skips DB projections/control but keeps imported TXT and normal entries', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevStructuredClone = globalThis.structuredClone;
    const oldEntries = {
        0: entry(0, '普通设定'),
        1: entry(1, 'TavernDB-ACU-AgentWorldbookConfig: enabled'),
        2: entry(2, 'ACU-[scope]-总结条目1'),
        3: entry(3, '外部导入-用户资料手册'),
        4: entry(4, 'TavernDB-ACU-CustomExport-人物-1'),
        5: entry(5, '角色原本条目 <!-- ACU_SKILL_META_START {"x":1} ACU_SKILL_META_END -->'),
    };
    const oldCard = oldCardWithEmbedded(oldEntries);
    const ctx = {
        characterId: 0, characters: [oldCard], extensionSettings: { worldbook_organizer: {} },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        convertCharacterBook: (book) => book,
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/characters/get')) return jsonResponse(ctx.characters[0]);
        if (String(url).includes('/api/worldinfo/list')) return jsonResponse([]);
        if (String(url).includes('/api/worldinfo/get')) return jsonResponse(null, { ok: false, status: 404 });
        return jsonResponse({});
    };
    globalThis.structuredClone = undefined;
    try {
        const { readReplacementWorldbook } = await import('../src/character-replace-host.js');
        const result = await readReplacementWorldbook('old.png', incomingCard());
        assert.equal(result.skippedDatabaseCount, 3);
        assert.equal(result.skippedDatabaseEntries.length, 3);
        assert.deepEqual(Object.values(result.oldBook.entries).map((item) => item.uid), [0, 3, 5]);
        assert.equal(result.oldBook.entries[3].comment, '外部导入-用户资料手册');
        assert.match(result.oldBook.entries[5].comment, /ACU_SKILL_META_START/);
        assert.deepEqual(Object.values(result.rawOldBook.entries).map((item) => item.uid), [0, 1, 2, 3, 4, 5]);
        assert.equal(result.newBook.entries[0].content, 'New body');

        const ordinaryCard = oldCardWithEmbedded({ 0: entry(0, '普通设定') });
        ctx.characters[0] = ordinaryCard;
        const ordinary = await readReplacementWorldbook('old.png', incomingCard());
        assert.equal(ordinary.skippedDatabaseCount, 0);
        assert.equal(ordinary.skippedDatabaseEntries.length, 0);
        assert.deepEqual(Object.values(ordinary.oldBook.entries).map((item) => item.uid), [0]);
    } finally {
        globalThis.structuredClone = prevStructuredClone;
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('saving an edited old book preserves skipped database entries and still verifies against the raw snapshot', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    try {
        const avatar = 'hero.png';
        const oldPayload = {
            name: 'OldBook',
            entries: {
                0: entry(0, '普通设定'),
                1: entry(1, 'TavernDB-ACU-AgentWorldbookConfig: enabled'),
                2: entry(2, '外部导入-手册'),
            },
        };
        const card = {
            avatar, name: 'Hero', chat: 'chat-1.json',
            data: { name: 'Hero', extensions: { world: 'OldBook' } },
        };
        let savedPayload = null;
        let listRefreshes = 0;
        let chatOpened = '';
        const ctx = {
            characters: [card], characterId: 0,
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            convertCharacterBook: (book) => book,
            getCharacters: async () => ctx.characters,
            selectCharacterById: async () => {},
            openCharacterChat: async (name) => { chatOpened = name; },
            updateWorldInfoList: async () => { listRefreshes += 1; },
            saveWorldInfo: async (name, payload) => { savedPayload = { name, payload }; },
        };
        globalThis.SillyTavern = { getContext: () => ctx };
        globalThis.fetch = async (url, init = {}) => {
            const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
            if (String(url).includes('/api/characters/get')) return jsonResponse(card);
            if (String(url).includes('/api/worldinfo/get')) return jsonResponse(oldPayload);
            if (String(url).includes('/api/worldinfo/list')) return jsonResponse([{ file_id: 'OldBook' }]);
            return jsonResponse({});
        };
        const { readReplacementWorldbook, commitReplacementOldBook } = await import('../src/character-replace-host.js');
        const source = await readReplacementWorldbook(avatar, incomingCard());
        assert.equal(source.skippedDatabaseCount, 1);
        const draft = clone(source.oldBook);
        draft.entries[0].content = '已编辑的普通设定';
        const result = await commitReplacementOldBook(source, draft);
        assert.equal(result.name, 'OldBook');
        assert.ok(savedPayload, 'old worldbook should be written back');
        assert.equal(savedPayload.name, 'OldBook');
        assert.deepEqual(Object.values(savedPayload.payload.entries).map((item) => item.uid), [0, 1, 2]);
        assert.equal(savedPayload.payload.entries[0].content, '已编辑的普通设定');
        assert.equal(savedPayload.payload.entries[1].comment, 'TavernDB-ACU-AgentWorldbookConfig: enabled');
        assert.equal(savedPayload.payload.entries[2].comment, '外部导入-手册');
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('comparison UI contains the conditional skip notice and exact copy', () => {
    const source = readFileSync(new URL('../src/panel-character-replace.js', import.meta.url), 'utf8');
    assert.match(source, /data-wbo-replace-db-skip/);
    assert.match(source, /const skippedDatabaseCount = Number\(bookSource\.skippedDatabaseCount\) \|\| 0;/);
    assert.match(source, /dbSkipNote\.hidden = skippedDatabaseCount < 1;/);
    assert.match(source, /已自动跳过 \$\{skippedDatabaseCount\} 条数据库动态条目（随聊天存档自动同步，无需手动迁移）/);
    const css = readFileSync(new URL('../styles/81-character-replace.css', import.meta.url), 'utf8');
    assert.match(css, /\.wbo-replace-db-skip-note\[hidden\]\s*\{\s*display:\s*none !important;/);
});

test('preserving skipped database entries uses an incrementing suffix instead of looping on existing preserved keys', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    try {
        const avatar = 'hero.png';
        const oldPayload = {
            entries: {
                0: entry(0, '普通设定'),
                1: entry(1, 'TavernDB-ACU-AgentWorldbookConfig: enabled'),
            },
        };
        const card = { avatar, name: 'Hero', data: { name: 'Hero', extensions: { world: 'OldBook' } } };
        let savedPayload = null;
        const ctx = {
            characters: [card], characterId: 0,
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            convertCharacterBook: (book) => book,
            saveWorldInfo: async (name, payload) => { savedPayload = { name, payload }; },
            updateWorldInfoList: async () => {},
        };
        globalThis.SillyTavern = { getContext: () => ctx };
        globalThis.fetch = async (url, init = {}) => {
            const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
            if (String(url).includes('/api/characters/get')) return jsonResponse(card);
            if (String(url).includes('/api/worldinfo/get')) return jsonResponse(oldPayload);
            if (String(url).includes('/api/worldinfo/list')) return jsonResponse([{ file_id: 'OldBook' }]);
            return jsonResponse({});
        };
        const { readReplacementWorldbook, commitReplacementOldBook } = await import('../src/character-replace-host.js');
        const source = await readReplacementWorldbook(avatar, incomingCard());
        assert.equal(source.skippedDatabaseCount, 1);
        const draft = clone(source.oldBook);
        draft.entries['1'] = { uid: 101, comment: '已有同键手写条目', content: 'handwritten' };
        draft.entries['__preserved_1'] = { uid: 102, comment: '已有旧保留键', content: 'old preserved' };
        draft.entries['__preserved_1_1'] = { uid: 103, comment: '已有递增键', content: 'existing sequence' };
        const result = await commitReplacementOldBook(source, draft);
        assert.equal(result.name, 'OldBook');
        assert.ok(savedPayload);
        const savedEntries = savedPayload.payload.entries;
        assert.equal(savedEntries['__preserved_1_2'].uid, 1);
        assert.equal(savedEntries['__preserved_1_2'].comment, 'TavernDB-ACU-AgentWorldbookConfig: enabled');
        assert.equal(savedEntries['1'].uid, 101);
        assert.equal(savedEntries['__preserved_1'].uid, 102);
        assert.equal(savedEntries['__preserved_1_1'].uid, 103);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});
