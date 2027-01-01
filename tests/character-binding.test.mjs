import assert from 'node:assert/strict';
import test from 'node:test';
import * as host from '../src/host.js';

function setup(t) {
    const avatar = 'test-character.png';
    const card = { avatar, name: '测试角色', data: { extensions: { world: '旧书', custom: 42 } } };
    const character = { avatar, name: card.name, shallow: true };
    const settings = { cachedCharBindings: {} };
    const worlds = ['旧书', '新书'];
    const writes = [];
    const context = { characters: [character], getWorldInfoNames: () => worlds };
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url === '/api/characters/get') {
            assert.deepEqual(JSON.parse(options.body), { avatar_url: avatar });
            return Response.json(card);
        }
        if (url !== '/api/characters/merge-attributes') throw new Error('Unexpected endpoint');
        writes.push(JSON.parse(options.body));
        return new Response(null, { status: 200 });
    });
    const before = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => {
        if (before === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = before;
    });
    assert.equal(typeof host.bindWorldbookToCharacter, 'function');
    return { avatar, settings, character, card, writes, worlds };
}

test('primary binding refuses a stale or unconfirmed replacement', async (t) => {
    const { avatar, settings, card, writes } = setup(t);
    for (const expectedPrimary of [undefined, '', '较早的主书']) {
        const result = await host.bindWorldbookToCharacter(avatar, '新书', { kind: 'primary', expectedPrimary, settings });
        assert.equal(result.ok, false);
    }
    assert.equal(writes.length, 0);
    assert.equal(card.data.extensions.world, '旧书');
    assert.deepEqual(settings.cachedCharBindings, {});
});

test('confirmed primary binding patches only the selected card and updates the shallow cache', async (t) => {
    const { avatar, settings, character, writes } = setup(t);
    const result = await host.bindWorldbookToCharacter(avatar, '新书', { kind: 'primary', expectedPrimary: '旧书', settings });
    assert.equal(result.ok, true);
    assert.deepEqual(writes, [{ avatar, data: { extensions: { world: '新书' } } }]);
    assert.equal(settings.cachedCharBindings[avatar].primary, '新书');
    assert.equal(character.shallow, true);
    assert.equal(character.data, undefined);
});

test('missing worldbook and deleted character cannot start a binding write', async (t) => {
    const { avatar, settings, writes, worlds } = setup(t);
    worlds.pop();
    const res = await host.bindWorldbookToCharacter(avatar, '新书', { kind: 'primary', expectedPrimary: '旧书', settings });
    assert.equal(res.ok, false);
    assert.match(res.error, /发布/);
    const gone = await host.bindWorldbookToCharacter('deleted.png', '旧书', { kind: 'extra', settings });
    assert.equal(gone.ok, false);
    assert.equal(writes.length, 0);
});

test('dedup primary rebinding serializes per-avatar writes and verifies each fresh readback', async (t) => {
    const avatar = 'serial-character.png';
    const character = { avatar, name: '串行角色', shallow: true };
    const context = {
        characters: [character],
        getWorldInfoNames: () => ['旧书', '保留书甲', '保留书乙'],
        updateWorldInfoList: async () => {},
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        saveSettingsDebounced: () => {},
        extensionSettings: { worldbook_organizer: {} },
    };
    const settings = { cachedCharBindings: {} };
    let primary = '旧书';
    let activeWrites = 0;
    let maxConcurrentWrites = 0;
    let writes = 0;
    const prevST = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => {
        if (prevST === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prevST;
    });
    t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
        if (url === '/api/worldinfo/list') {
            return Response.json(['旧书', '保留书甲', '保留书乙'].map((file_id) => ({ file_id })));
        }
        if (url === '/api/characters/get') {
            return Response.json({ avatar, name: '串行角色', data: { extensions: { world: primary } } });
        }
        if (url === '/api/characters/merge-attributes') {
            const body = JSON.parse(options.body);
            const next = body.data.extensions.world;
            writes += 1;
            activeWrites += 1;
            maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
            await new Promise((resolve) => setTimeout(resolve, 20));
            primary = next;
            activeWrites -= 1;
            return new Response(null, { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
    });

    const firstPromise = host.rebindPrimaryWorldbookForDedup(avatar, '保留书甲', '旧书', settings);
    const blockedBind = await host.bindWorldbookToCharacter(avatar, '保留书乙', {
        kind: 'primary', expectedPrimary: '旧书', settings,
    });
    assert.equal(blockedBind.ok, false);
    assert.match(blockedBind.error, /正在保存这张角色卡/);
    const secondPromise = host.rebindPrimaryWorldbookForDedup(avatar, '保留书乙', '旧书', settings);
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    assert.equal(first.ok, true);
    assert.equal(first.name, '保留书甲');
    assert.equal(second.ok, false);
    assert.equal(second.stale, true);
    assert.match(second.error, /主绑定已变化/);
    assert.equal(primary, '保留书甲');
    assert.equal(writes, 1);
    assert.equal(maxConcurrentWrites, 1);
    assert.equal(settings.cachedCharBindings[avatar].primary, '保留书甲');
});

test('dedup primary rebinding refuses an invalid retained target before writing', async (t) => {
    const avatar = 'invalid-target.png';
    const context = {
        characters: [{ avatar, name: '保留角色', shallow: true }],
        getWorldInfoNames: () => ['旧书', '保留书'],
        updateWorldInfoList: async () => {},
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        saveSettingsDebounced: () => {},
        extensionSettings: { worldbook_organizer: {} },
    };
    let writes = 0;
    const prevST = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => {
        if (prevST === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prevST;
    });
    t.mock.method(globalThis, 'fetch', async (url) => {
        if (url === '/api/worldinfo/list') return Response.json([{ file_id: '旧书' }]);
        if (url === '/api/characters/get') return Response.json({ avatar, name: '保留角色', data: { extensions: { world: '旧书' } } });
        if (url === '/api/characters/merge-attributes') { writes += 1; return new Response(null, { status: 200 }); }
        throw new Error(`Unexpected fetch: ${url}`);
    });
    const result = await host.rebindPrimaryWorldbookForDedup(avatar, '保留书', '旧书', { cachedCharBindings: {} });
    assert.equal(result.ok, false);
    assert.match(result.error, /已不存在/);
    assert.equal(writes, 0);
});

test('dedup primary rebinding reports a changed card when writeback readback is inconsistent', async (t) => {
    const avatar = 'inconsistent-readback.png';
    const context = {
        characters: [{ avatar, name: '读回异常角色', shallow: true }],
        getWorldInfoNames: () => ['旧书', '保留书'],
        updateWorldInfoList: async () => {},
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        saveSettingsDebounced: () => {},
        extensionSettings: { worldbook_organizer: {} },
    };
    let primary = '旧书';
    const prevST = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => {
        if (prevST === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prevST;
    });
    t.mock.method(globalThis, 'fetch', async (url) => {
        if (url === '/api/worldinfo/list') return Response.json([{ file_id: '旧书' }, { file_id: '保留书' }]);
        if (url === '/api/characters/get') return Response.json({ avatar, name: '读回异常角色', data: { extensions: { world: primary } } });
        if (url === '/api/characters/merge-attributes') {
            primary = '第三方改动';
            return new Response(null, { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
    });
    const result = await host.rebindPrimaryWorldbookForDedup(avatar, '保留书', '旧书', { cachedCharBindings: {} });
    assert.equal(result.ok, false);
    assert.equal(result.changed, true);
    assert.equal(result.name, '第三方改动');
    assert.match(result.error, /回读不一致/);
});

test('dedup binding-set verification fetches every card fresh and serially in low-memory mode', async (t) => {
    const context = {
        characters: [
            { avatar: 'first.png', name: 'First', data: { extensions: { world: 'Stale cache' } } },
            { avatar: 'second.png', name: 'Second', shallow: true },
        ],
    };
    const cards = new Map([
        ['first.png', { avatar: 'first.png', name: 'First', data: { extensions: { world: 'Source' } } }],
        ['second.png', { avatar: 'second.png', name: 'Second', data: { extensions: { world: 'Keep' } } }],
    ]);
    const prevST = globalThis.SillyTavern;
    const prevTauri = globalThis.__TAURITAVERN__;
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.__TAURITAVERN__ = true;
    t.after(() => {
        if (prevST === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prevST;
        if (prevTauri === undefined) delete globalThis.__TAURITAVERN__;
        else globalThis.__TAURITAVERN__ = prevTauri;
    });
    let activeReads = 0;
    let maxConcurrentReads = 0;
    let reads = 0;
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
        const avatar = JSON.parse(options.body).avatar_url;
        reads += 1;
        activeReads += 1;
        maxConcurrentReads = Math.max(maxConcurrentReads, activeReads);
        await new Promise((resolve) => setTimeout(resolve, 5));
        activeReads -= 1;
        return Response.json(cards.get(avatar));
    });

    const result = await host.getPrimaryWorldbookBindingAvatarsForDedup('Source', {
        expectedBindings: new Map([['first.png', 'Source'], ['second.png', 'Keep']]),
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.avatars, ['first.png']);
    assert.equal(result.total, 2);
    assert.deepEqual(result.bindingMismatches, []);
    assert.deepEqual(result.bindings, [
        { avatar: 'first.png', expected: 'Source', actual: 'Source', missing: false },
        { avatar: 'second.png', expected: 'Keep', actual: 'Keep', missing: false },
    ]);
    assert.equal(maxConcurrentReads, 1);
    assert.equal(reads, 2);
});

test('fresh final binding summaries detect changed, cleared, and missing rebind targets', async (t) => {
    const first = { avatar: 'first.png', name: 'First', shallow: true };
    const second = { avatar: 'second.png', name: 'Second', shallow: true };
    const context = { characters: [first, second] };
    const primaries = new Map([['first.png', 'Keep A'], ['second.png', 'Keep B']]);
    const previousST = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => {
        if (previousST === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = previousST;
    });
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
        const avatar = JSON.parse(options.body).avatar_url;
        return Response.json({ avatar, name: avatar, data: { extensions: { world: primaries.get(avatar) || '' } } });
    });
    const expectedBindings = new Map([['first.png', 'Keep A'], ['second.png', 'Keep B']]);
    const checked = await host.getPrimaryWorldbookBindingAvatarsForDedup('Old', { expectedBindings });
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.avatars, []);
    assert.deepEqual(checked.bindingMismatches, []);

    primaries.set('first.png', 'Third');
    const changed = await host.getPrimaryWorldbookBindingAvatarsForDedup('Old', { expectedBindings });
    assert.deepEqual(changed.bindingMismatches, [
        { avatar: 'first.png', expected: 'Keep A', actual: 'Third', missing: false },
    ]);

    primaries.set('first.png', '');
    const cleared = await host.getPrimaryWorldbookBindingAvatarsForDedup('Old', { expectedBindings });
    assert.deepEqual(cleared.bindingMismatches, [
        { avatar: 'first.png', expected: 'Keep A', actual: null, missing: false },
    ]);

    primaries.set('first.png', 'Keep A');
    context.characters = [second];
    const missing = await host.getPrimaryWorldbookBindingAvatarsForDedup('Old', { expectedBindings });
    assert.deepEqual(missing.bindingMismatches, [
        { avatar: 'first.png', expected: 'Keep A', actual: null, missing: true },
    ]);
});

test('inspect reads full binding details without mutating the shallow card or writing', async t => {
    const { avatar, card, writes, character } = setup(t);
    Object.assign(card.data, { description: ' 描述 ', creator_notes: ' 备注 ', tags: ['甲', '', '甲', '乙'] });
    card.data.extensions.extraBooks = ['旧书', ' 附加 ', '附加'];
    assert.deepEqual(await host.inspectCharacterWorldbookBinding(avatar), {
        avatar, name: card.name, primary: '旧书', extraBooks: ['附加'],
        description: '描述', creatorNotes: '备注', tags: ['甲', '乙'],
    });
    assert.equal(character.data, undefined);
    assert.equal(await host.inspectCharacterWorldbookBinding('missing.png'), null);
    assert.equal(writes.length, 0);
});
