import assert from 'node:assert/strict';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { createReplacementDraft } from '../src/character-replace-card.js';

const clone = (value) => JSON.parse(JSON.stringify(value));
const jsonResponse = (data, init = {}) => ({
    ok: init.ok ?? true, status: init.status ?? 200,
    json: async () => clone(data), text: async () => JSON.stringify(data),
});

function makeReplacementHarness({ card, worldbooks = new Map(), catalogNames = null, afterSave = null, extraCharacters = [] }) {
    let currentCard = clone(card);
    let imports = 0;
    let saves = 0;
    const ctx = {
        characterId: 0,
        characters: [currentCard, ...clone(extraCharacters)],
        extensionSettings: { worldbook_organizer: {} },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        getWorldInfoNames: () => [...worldbooks.keys()],
        getCharacters: async () => ctx.characters,
        convertCharacterBook: (book) => book,
        saveWorldInfo: async (name, payload) => {
            saves++;
            worldbooks.set(name, clone(payload));
            await afterSave?.(name, payload);
        },
        updateWorldInfoList: async () => {},
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async (url, init = {}) => {
        const path = String(url);
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : {};
        if (path.includes('/api/characters/get')) return jsonResponse(clone(currentCard));
        if (path.includes('/api/worldinfo/list')) {
            const names = catalogNames || [...worldbooks.keys()];
            return jsonResponse(names.map((file_id) => ({ file_id })));
        }
        if (path.includes('/api/worldinfo/get')) {
            return worldbooks.has(body.name)
                ? jsonResponse(worldbooks.get(body.name))
                : jsonResponse(null, { ok: false, status: 404 });
        }
        if (path.includes('/api/settings/get')) return jsonResponse({ world_names: catalogNames || [...worldbooks.keys()] });
        if (path.includes('/api/characters/import')) {
            imports++;
            const incoming = JSON.parse(await init.body.get('avatar').text());
            const currentWorld = currentCard.data?.extensions?.world || '';
            currentCard = {
                ...incoming, avatar: card.avatar,
                data: { ...incoming.data, extensions: { ...incoming.data.extensions, world: currentWorld } },
            };
            ctx.characters[0] = currentCard;
            return jsonResponse({ avatar_url: `/characters/${card.avatar}`, replaced: true });
        }
        if (path.includes('/api/characters/merge-attributes')) {
            if (body.avatar === card.avatar) {
                currentCard.data.extensions.world = body.data.extensions.world;
                ctx.characters[0] = currentCard;
            }
            return jsonResponse({ ok: true });
        }
        return jsonResponse({ ok: true });
    };
    return {
        ctx,
        worldbooks,
        get card() { return currentCard; },
        setCard(value) { currentCard = clone(value); ctx.characters[0] = currentCard; },
        get imports() { return imports; },
        get saves() { return saves; },
    };
}

function makeIncomingReplacement(name, bookName) {
    const card = {
        spec: 'chara_card_v2', spec_version: '2.0',
        data: { name, extensions: {}, character_book: { name: bookName, entries: [{ id: 0, keys: ['new'], content: 'new body' }] } },
    };
    return {
        format: 'json',
        file: new File([JSON.stringify(card)], `${name}.json`, { type: 'application/json' }),
        card,
    };
}

function makeBoundReplacementCard(avatar, boundName) {
    return {
        avatar, name: '旧角色', chat: 'saved-chat',
        data: { name: '旧角色', extensions: { world: boundName } },
    };
}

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
            avatar, oldCard: clone(currentCard), boundName: 'OldBook', oldBookFromBinding: true, bookName: 'IncomingBook',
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

test('exclusive bound replacement defaults to an in-place book overwrite without creating a copy', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const previousSt = globalThis.SillyTavern;
    const previousFetch = globalThis.fetch;
    const avatar = 'exclusive.png';
    const original = makeBoundReplacementCard(avatar, 'OnlyBook');
    const oldBook = { entries: {
        0: { uid: 0, comment: '旧条目', content: 'old body' },
        1: { uid: 41, comment: 'TavernDB-ACU-MemoryStart', content: 'preserve hidden data' },
    } };
    const harness = makeReplacementHarness({ card: original, worldbooks: new Map([['OnlyBook', oldBook]]) });
    try {
        const { readReplacementWorldbook, inspectReplacementWorldbookOwnership, commitReplacementCard } = await import('../src/character-replace-host.js');
        const incoming = makeIncomingReplacement('新版角色', 'IncomingBook');
        const source = await readReplacementWorldbook(avatar, incoming);
        assert.deepEqual(await inspectReplacementWorldbookOwnership(source, { refreshCharacters: true }), {
            boundBookCanOverwrite: true, boundBookSharedOwnerCount: 0,
        });
        const result = await commitReplacementCard(source, incoming, {
            entries: { 0: { uid: 0, comment: '新条目', content: 'merged body' } },
        }, { overwriteBoundBook: true });
        assert.equal(result.name, 'OnlyBook');
        assert.equal(harness.saves, 1);
        assert.deepEqual([...harness.worldbooks.keys()], ['OnlyBook']);
        assert.equal(harness.worldbooks.get('OnlyBook').entries['0'].content, 'merged body');
        assert.equal(harness.worldbooks.get('OnlyBook').entries['1'].comment, 'TavernDB-ACU-MemoryStart');
        assert.equal(harness.card.data.extensions.world, 'OnlyBook');
        assert.equal(harness.imports, 1);
    } finally {
        globalThis.SillyTavern = previousSt;
        globalThis.fetch = previousFetch;
        dom.restore();
    }
});

test('shared bound replacement cannot overwrite and saves the incoming book as a new book', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const previousSt = globalThis.SillyTavern;
    const previousFetch = globalThis.fetch;
    const avatar = 'shared.png';
    const original = makeBoundReplacementCard(avatar, 'SharedBook');
    const oldBook = { entries: { 0: { uid: 0, comment: '共享旧条目', content: 'keep this' } } };
    const other = { avatar: 'other.png', name: '其他角色', data: { name: '其他角色', extensions: { world: 'SharedBook' } } };
    const harness = makeReplacementHarness({ card: original, worldbooks: new Map([['SharedBook', oldBook]]), extraCharacters: [other] });
    try {
        const { readReplacementWorldbook, inspectReplacementWorldbookOwnership, commitReplacementCard } = await import('../src/character-replace-host.js');
        const incoming = makeIncomingReplacement('新版角色', 'IncomingBook');
        const source = await readReplacementWorldbook(avatar, incoming);
        assert.deepEqual(await inspectReplacementWorldbookOwnership(source, { refreshCharacters: true }), {
            boundBookCanOverwrite: false, boundBookSharedOwnerCount: 1,
        });
        await assert.rejects(commitReplacementCard(source, incoming, { entries: { 0: { uid: 0, content: 'merged body' } } }, {
            overwriteBoundBook: true,
        }), /其他 1 个角色使用/);
        assert.equal(harness.worldbooks.get('SharedBook').entries['0'].content, 'keep this');

        const result = await commitReplacementCard(source, incoming, {
            entries: { 0: { uid: 0, comment: '新条目', content: 'merged body' } },
        });
        assert.equal(result.name, 'IncomingBook');
        assert.equal(harness.worldbooks.get('SharedBook').entries['0'].content, 'keep this');
        assert.equal(harness.worldbooks.get('IncomingBook').entries['0'].content, 'merged body');
        assert.equal(harness.card.data.extensions.world, 'IncomingBook');
    } finally {
        globalThis.SillyTavern = previousSt;
        globalThis.fetch = previousFetch;
        dom.restore();
    }
});

test('copying a replacement book strips its existing merge suffix before numbering collisions', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const previousSt = globalThis.SillyTavern;
    const previousFetch = globalThis.fetch;
    const avatar = 'suffix.png';
    const rootName = 'IncomingBook';
    const harness = makeReplacementHarness({
        card: makeBoundReplacementCard(avatar, 'OldBook'),
        worldbooks: new Map([
            ['OldBook', { entries: { 0: { uid: 0, content: 'old body' } } }],
            [rootName, { entries: { 0: { uid: 0, content: 'existing copy' } } }],
        ]),
    });
    try {
        const { readReplacementWorldbook, commitReplacementCard } = await import('../src/character-replace-host.js');
        const incoming = makeIncomingReplacement('新版角色', `${rootName} · 替换合并`);
        const source = await readReplacementWorldbook(avatar, incoming);
        const result = await commitReplacementCard(source, incoming, { entries: { 0: { uid: 0, content: 'new body' } } });
        assert.equal(result.name, `${rootName} (2)`);
        assert.equal(harness.worldbooks.has(`${rootName} · 替换合并`), false);
        assert.equal(harness.worldbooks.has(`${rootName} · 替换合并 · 替换合并`), false);
        assert.equal(harness.card.data.extensions.world, `${rootName} (2)`);
    } finally {
        globalThis.SillyTavern = previousSt;
        globalThis.fetch = previousFetch;
        dom.restore();
    }
});

test('dynamic database entry UIDs stay reserved and hidden-entry collisions block old-book writes', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const previousSt = globalThis.SillyTavern;
    const previousFetch = globalThis.fetch;
    const avatar = 'dynamic.png';
    const oldCard = {
        avatar, name: 'Dynamic', data: { name: 'Dynamic', extensions: { world: 'OldBook' } },
    };
    const oldBook = { entries: {
        0: { uid: 0, comment: 'Visible entry', content: 'visible body' },
        'db-uid': { uid: 1, comment: 'TavernDB-ACU-WrapperStart', content: 'automatic data' },
        2: { uid: 50, comment: 'TavernDB-ACU-MemoryStart', content: 'automatic keyed data' },
    } };
    const harness = makeReplacementHarness({ card: oldCard, worldbooks: new Map([['OldBook', oldBook]]) });
    try {
        const { readReplacementWorldbook, commitReplacementOldBook } = await import('../src/character-replace-host.js');
        const source = await readReplacementWorldbook(avatar, { card: { data: { name: 'New', character_book: { entries: {} } } } });
        assert.equal(source.skippedDatabaseEntries.length, 2);

        const colliding = createReplacementDraft(source.oldBook);
        assert.deepEqual(colliding.add({ comment: 'Collision' }), { ok: true, uid: '1' });
        await assert.rejects(commitReplacementOldBook(source, colliding.draft), /UID 1.*冲突/);
        assert.equal(harness.saves, 0, 'a collision must stop before writing the book');

        const reserved = createReplacementDraft(source.oldBook, source.skippedDatabaseEntries);
        assert.deepEqual(reserved.add({ comment: 'Migrated entry' }), { ok: true, uid: '3' });
        const saved = await commitReplacementOldBook(source, reserved.draft);
        assert.equal(saved.name, 'OldBook');
        assert.equal(harness.worldbooks.get('OldBook').entries['db-uid'].comment, 'TavernDB-ACU-WrapperStart');
        assert.equal(harness.worldbooks.get('OldBook').entries['2'].uid, 50);
        assert.equal(harness.worldbooks.get('OldBook').entries['3'].comment, 'Migrated entry');
    } finally {
        globalThis.SillyTavern = previousSt;
        globalThis.fetch = previousFetch;
        dom.restore();
    }
});

test('replacement stops before writing when the old card greeting or scripts changed after comparison', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const previousSt = globalThis.SillyTavern;
    const previousFetch = globalThis.fetch;
    const avatar = 'changed.png';
    const card = { avatar, name: 'Old', data: {
        name: 'Old', first_mes: 'snapshot greeting', extensions: { world: 'OldBook', regex_scripts: [{ id: 'script', content: 'before' }] },
    } };
    const harness = makeReplacementHarness({
        card,
        worldbooks: new Map([['OldBook', { entries: { 0: { uid: 0, comment: 'Entry', content: 'body' } } }]]),
    });
    try {
        const { readReplacementWorldbook, commitReplacementCard } = await import('../src/character-replace-host.js');
        const incoming = {
            format: 'json', file: new File([JSON.stringify({ data: { name: 'New' } })], 'new.json'),
            card: { data: { name: 'New', character_book: { entries: [] } } },
        };
        const source = await readReplacementWorldbook(avatar, incoming);
        harness.setCard({ ...card, data: { ...card.data, first_mes: 'changed greeting' } });
        await assert.rejects(commitReplacementCard(source, incoming, { entries: {} }), /旧角色卡设定、开场白或脚本已变化/);
        assert.equal(harness.saves, 0);
        assert.equal(harness.imports, 0);
    } finally {
        globalThis.SillyTavern = previousSt;
        globalThis.fetch = previousFetch;
        dom.restore();
    }
});

test('replacement rechecks the character after book save and reports the saved-but-not-imported state', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const previousSt = globalThis.SillyTavern;
    const previousFetch = globalThis.fetch;
    const avatar = 'changed-after-save.png';
    const card = { avatar, name: 'Old', data: { name: 'Old', first_mes: 'same', extensions: { world: 'OldBook' } } };
    const harness = makeReplacementHarness({
        card,
        worldbooks: new Map([['OldBook', { entries: { 0: { uid: 0, comment: 'Entry', content: 'body' } } }]]),
        afterSave: async () => harness.setCard({ ...harness.card, data: { ...harness.card.data, personality: 'changed during save' } }),
    });
    try {
        const { readReplacementWorldbook, commitReplacementCard } = await import('../src/character-replace-host.js');
        const incoming = {
            format: 'json', file: new File([JSON.stringify({ data: { name: 'New' } })], 'new.json'),
            card: { data: { name: 'New', character_book: { entries: [] } } },
        };
        const source = await readReplacementWorldbook(avatar, incoming);
        let failure;
        try {
            await commitReplacementCard(source, incoming, { entries: {} });
        } catch (error) {
            failure = error;
        }
        assert.ok(failure);
        assert.match(failure.message, /已保存，但角色导入尚未开始/);
        assert.match(failure.message, /设定、开场白或脚本已变化/);
        assert.equal(failure.wroteBook, true);
        assert.equal(failure.importAttempted, false);
        assert.equal(harness.saves, 1);
        assert.equal(harness.imports, 0);
    } finally {
        globalThis.SillyTavern = previousSt;
        globalThis.fetch = previousFetch;
        dom.restore();
    }
});

test('unbound old-book writes reacquire the fresh candidate name lock before saving', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const previousSt = globalThis.SillyTavern;
    const previousFetch = globalThis.fetch;
    const avatar = 'unbound.png';
    const card = { avatar, name: 'Unbound', data: { name: 'Unbound', extensions: {}, character_book: { entries: { 0: { uid: 0, comment: 'Entry' } } } } };
    const conflictingName = 'Unbound世界书 · 替换合并';
    const harness = makeReplacementHarness({ card, catalogNames: [conflictingName] });
    try {
        const { readReplacementWorldbook, commitReplacementOldBook } = await import('../src/character-replace-host.js');
        const { withWorldbookWriteLock } = await import('../src/host.js');
        const source = await readReplacementWorldbook(avatar, { card: { data: { name: 'New', character_book: { entries: {} } } } });
        const draft = createReplacementDraft(source.oldBook);
        const freshName = `${conflictingName} (2)`;
        let releaseHeldLock;
        let heldLockReady = false;
        const heldLockGate = new Promise((resolve) => { releaseHeldLock = resolve; });
        const heldLock = withWorldbookWriteLock(freshName, async () => {
            heldLockReady = true;
            await heldLockGate;
        });
        while (!heldLockReady) await new Promise((resolve) => setTimeout(resolve, 0));
        try {
            const pendingCommit = commitReplacementOldBook(source, draft.draft);
            await new Promise((resolve) => setTimeout(resolve, 20));
            assert.equal(harness.saves, 0, 'the commit waits on the lock for its refreshed candidate name');
            releaseHeldLock();
            await heldLock;
            const saved = await pendingCommit;
            assert.equal(saved.name, freshName);
            assert.equal(harness.saves, 1);
            assert.equal(harness.worldbooks.has(conflictingName), false);
            assert.equal(harness.worldbooks.get(freshName).entries[0].comment, 'Entry');
        } finally {
            releaseHeldLock();
            await heldLock;
        }
    } finally {
        globalThis.SillyTavern = previousSt;
        globalThis.fetch = previousFetch;
        dom.restore();
    }
});

test('P0-1: post-import refresh failure keeps the overwritten worldbook instead of rolling back', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const previousSt = globalThis.SillyTavern;
    const previousFetch = globalThis.fetch;
    const avatar = 'post-import-fail.png';
    const card = { avatar, name: 'Old', data: { name: 'Old', first_mes: 'same', extensions: { world: 'OldBook' } } };
    const harness = makeReplacementHarness({
        card,
        worldbooks: new Map([['OldBook', { entries: { 0: { uid: 0, comment: 'OldEntry', content: 'old body' } } }]]),
    });
    const origGetCharacters = harness.ctx.getCharacters;
    let getCharsCalls = 0;
    harness.ctx.getCharacters = async () => {
        getCharsCalls += 1;
        if (getCharsCalls >= 2) throw new Error('network flake during refresh');
        return origGetCharacters();
    };
    try {
        const { readReplacementWorldbook, commitReplacementCard } = await import('../src/character-replace-host.js');
        const incoming = {
            format: 'json',
            file: new File([JSON.stringify({ data: { name: 'New' } })], 'new.json'),
            card: { data: { name: 'New', character_book: { entries: [] } } },
        };
        const source = await readReplacementWorldbook(avatar, incoming);
        const newDraft = { entries: { 0: { uid: 0, comment: 'NewEntry', content: 'new body' } } };
        let failure;
        try {
            await commitReplacementCard(source, incoming, newDraft, { overwriteBoundBook: true });
        } catch (err) {
            failure = err;
        }
        assert.ok(failure, 'should throw the post-import refresh failure');
        assert.equal(failure.importSucceeded, true);
        assert.equal(failure.rolledBack, false);
        assert.equal(harness.imports, 1);
        assert.equal(harness.saves, 1, 'must NOT overwrite book a second time to roll back');
        assert.equal(harness.worldbooks.get('OldBook').entries['0'].comment, 'NewEntry');
        assert.match(failure.message, /新角色卡与合并世界书.*已写入成功.*手动刷新/);
    } finally {
        globalThis.SillyTavern = previousSt;
        globalThis.fetch = previousFetch;
        dom.restore();
    }
});
