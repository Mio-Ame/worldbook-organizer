import assert from 'node:assert/strict';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const clone = (value) => JSON.parse(JSON.stringify(value));
const jsonResponse = (data, init = {}) => ({
    ok: init.ok ?? true, status: init.status ?? 200,
    json: async () => clone(data), text: async () => JSON.stringify(data),
});

test('replacement confirmation follows explicit replace receipt with a guarded worldbook bind', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const previousSt = globalThis.SillyTavern;
    const previousFetch = globalThis.fetch;
    const avatar = 'current.png';
    let currentCard = {
        avatar, name: 'Current', chat: 'saved-chat', data: { name: 'Current', extensions: { world: 'OldBook' } },
    };
    const worldNames = ['OldBook'];
    const worldbooks = new Map([['OldBook', { entries: { 0: { uid: 0, comment: 'Old entry', content: 'old body' } } }]]);
    let importCount = 0;
    let bindCount = 0;
    let listRefreshes = 0;
    let listRefreshesWhenBound = -1;
    let chatOpened = '';
    const ctx = {
        characterId: 0,
        characters: [currentCard],
        extensionSettings: { worldbook_organizer: {} },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        getWorldInfoNames: () => [...worldNames],
        getCharacters: async () => ctx.characters,
        selectCharacterById: async (id) => { ctx.characterId = id; },
        openCharacterChat: async (name) => { chatOpened = name; },
        convertCharacterBook: (book) => book,
        saveWorldInfo: async (name, payload) => {
            worldbooks.set(name, clone(payload));
        },
        updateWorldInfoList: async () => {
            listRefreshes++;
            worldNames.splice(0, worldNames.length, ...worldbooks.keys());
        },
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async (url, init = {}) => {
        const path = String(url);
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : {};
        if (path.includes('/api/characters/get')) return jsonResponse(clone(currentCard));
        if (path.includes('/api/worldinfo/list')) return jsonResponse([...worldbooks.keys()].map((file_id) => ({ file_id })));
        if (path.includes('/api/worldinfo/get')) {
            return worldbooks.has(body.name)
                ? jsonResponse(worldbooks.get(body.name))
                : jsonResponse(null, { ok: false, status: 404 });
        }
        if (path.includes('/api/characters/import')) {
            importCount++;
            const form = init.body;
            const incoming = JSON.parse(await form.get('avatar').text());
            // The host replaces the card but keeps its previous binding until the explicit rebind.
            currentCard = {
                ...incoming, avatar, name: incoming.data.name,
                data: { ...incoming.data, extensions: { ...incoming.data.extensions, world: 'OldBook' } },
            };
            ctx.characters[0] = currentCard;
            return jsonResponse({ avatar_url: `/characters/${avatar}`, replaced: true });
        }
        if (path.includes('/api/characters/merge-attributes')) {
            if (!worldNames.includes(body.data.extensions.world)) return jsonResponse({ ok: false }, { ok: false, status: 404 });
            bindCount++;
            listRefreshesWhenBound = listRefreshes;
            currentCard.data.extensions.world = body.data.extensions.world;
            ctx.characters[0] = currentCard;
            return jsonResponse({ ok: true });
        }
        return jsonResponse({ ok: true });
    };
    try {
        const { commitReplacementCard } = await import('../src/character-replace-host.js');
        const incoming = {
            format: 'json',
            file: new File([JSON.stringify({ data: { name: 'Incoming' } })], 'incoming.json', { type: 'application/json' }),
            card: { data: { name: 'Incoming', extensions: {}, character_book: { entries: [] } } },
        };
        const source = {
            avatar, boundName: 'OldBook', oldBookFromBinding: true, bookName: 'IncomingBook',
            oldBook: worldbooks.get('OldBook'), rawOldBook: worldbooks.get('OldBook'), skippedDatabaseEntries: [],
        };
        const result = await commitReplacementCard(source, incoming, { entries: { 0: { uid: 0, comment: 'New entry', content: 'new body' } } });
        assert.equal(importCount, 1);
        assert.equal(bindCount, 1);
        assert.ok(listRefreshesWhenBound > 0, 'the new book list must be refreshed before binding');
        assert.equal(currentCard.data.extensions.world, result.name);
        assert.equal(result.chatRestored, true);
        assert.equal(chatOpened, 'saved-chat');
    } finally {
        globalThis.SillyTavern = previousSt;
        globalThis.fetch = previousFetch;
        dom.restore();
    }
});

