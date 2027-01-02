import test from 'node:test';
import assert from 'node:assert/strict';
import {
    installMockNativeFilterDom,
    classifyWorldbooks,
    normalizeSettings,
} from './core-prelude.mjs';
import {
    resolveActivePersonaWorldbook,
    resolveCurrentChatWorldbook,
} from '../src/core/bindings.js';
import {
    buildTokenContextKey,
    collectMountedWorldbooks,
} from '../src/core/token-inspector.js';

test('R24-17: resolveActivePersonaWorldbook and resolveCurrentChatWorldbook respect active persona/chat and reject internal books', () => {
    const pu = {
        persona_description_lorebook: 'FallbackPersonaBook',
        persona_descriptions: {
            'user_a.png': { title: 'A', lorebook: 'PersonaABook' },
            'user_b.png': { title: 'B', lorebook: 'PersonaBBook' },
            'user_empty.png': { title: 'Empty', lorebook: '' },
            'user_internal.png': { title: 'Internal', lorebook: '__wbo_favorites_store__' },
        },
    };

    assert.equal(resolveActivePersonaWorldbook({ powerUserSettings: pu, userAvatar: 'user_a.png' }), 'PersonaABook');
    assert.equal(
        resolveActivePersonaWorldbook({ powerUserSettings: pu, userAvatar: 'user_a.png', chatMetadata: { persona: 'user_b.png' } }),
        'PersonaBBook',
        'chat-locked persona overrides default userAvatar',
    );
    assert.equal(
        resolveActivePersonaWorldbook({ powerUserSettings: pu, userAvatar: 'user_empty.png' }),
        '',
        'active persona with explicit empty lorebook must not leak stale persona_description_lorebook',
    );
    assert.equal(
        resolveActivePersonaWorldbook({ powerUserSettings: pu, userAvatar: 'user_internal.png' }),
        '',
        'internal plugin worldbooks are excluded',
    );
    assert.equal(
        resolveActivePersonaWorldbook({ powerUserSettings: pu, userAvatar: 'unlisted.png' }),
        'FallbackPersonaBook',
        'falls back to persona_description_lorebook when active avatar is absent from persona_descriptions',
    );

    assert.equal(resolveCurrentChatWorldbook({ chatMetadata: { world_info: 'CurrentChatBook' } }), 'CurrentChatBook');
    assert.equal(resolveCurrentChatWorldbook({ ctx: { chatMetadata: { world_info: 'CtxChatBook' } } }), 'CtxChatBook');
    assert.equal(resolveCurrentChatWorldbook({ chatMetadata: { world_info: '__wbo_favorites_store__' } }), '');
    assert.equal(resolveCurrentChatWorldbook({ chatMetadata: {} }), '');
});

test('R24-17: collectMountedWorldbooks deduplicates by book name while keeping all 5 source flags independent and isolating group-chat personas', () => {
    const powerUserSettings = {
        persona_description_lorebook: 'SharedBook',
        persona_descriptions: {
            'active_user.png': { title: 'Active', lorebook: 'SharedBook' },
            'other_persona_1.png': { title: 'Other1', lorebook: 'OtherPersonaBook1' },
            'other_persona_2.png': { title: 'Other2', lorebook: 'OtherPersonaBook2' },
        },
    };
    const chars = [
        { avatar: 'alice.png', name: 'Alice', data: { extensions: { world: 'SharedBook' } } },
        { avatar: 'bob.png', name: 'Bob', data: { extensions: { world: 'BobPrimaryBook' } } },
    ];
    const charLore = [
        { name: 'alice', extraBooks: ['SharedBook', 'AliceExtraBook'] },
    ];

    const mounted = collectMountedWorldbooks({
        globalBooks: ['SharedBook', 'GlobalOnlyBook'],
        currentCharacters: chars,
        charLore,
        worldNamesSet: new Set([
            'SharedBook',
            'GlobalOnlyBook',
            'BobPrimaryBook',
            'AliceExtraBook',
            'ChatOnlyBook',
            'OtherPersonaBook1',
            'OtherPersonaBook2',
        ]),
        powerUserSettings,
        userAvatar: 'active_user.png',
        chatMetadata: { world_info: 'ChatOnlyBook' },
    });

    const byName = new Map(mounted.map((item) => [item.name, item]));
    assert.equal(byName.size, 5, 'deduplicated books across all 5 sources without pulling non-current personas');
    assert.equal(byName.has('OtherPersonaBook1'), false, 'group chat must never merge non-current persona lorebook 1');
    assert.equal(byName.has('OtherPersonaBook2'), false, 'group chat must never merge non-current persona lorebook 2');

    const shared = byName.get('SharedBook');
    assert.ok(shared);
    assert.equal(shared.isGlobal, true);
    assert.equal(shared.isCharPrimary, true);
    assert.equal(shared.isCharExtra, true);
    assert.equal(shared.isPersona, true);
    assert.equal(shared.isChat, false);

    const chatOnly = byName.get('ChatOnlyBook');
    assert.ok(chatOnly);
    assert.equal(chatOnly.isChat, true);
    assert.equal(chatOnly.isGlobal, false);
    assert.equal(chatOnly.isCharPrimary, false);
    assert.equal(chatOnly.isCharExtra, false);
    assert.equal(chatOnly.isPersona, false);

    // Same book bound as BOTH persona + chat + global collapses into 1 record with all flags true
    const sameAll = collectMountedWorldbooks({
        globalBooks: ['OmniBook'],
        personaWorld: 'omnibook',
        chatWorld: 'OMNIBOOK',
        worldNamesSet: new Set(['OmniBook']),
    });
    assert.equal(sameAll.length, 1);
    assert.equal(sameAll[0].name, 'OmniBook');
    assert.equal(sameAll[0].isGlobal, true);
    assert.equal(sameAll[0].isPersona, true);
    assert.equal(sameAll[0].isChat, true);
    assert.equal(sameAll[0].isCharPrimary, false);
    assert.equal(sameAll[0].isCharExtra, false);
});

test('R24-17: Token Inspector renders persona/chat badges and strictly discards stale async results on chat/avatar switch', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;

    const listeners = new Map();
    const eventSource = {
        on(ev, fn) {
            if (!listeners.has(ev)) listeners.set(ev, new Set());
            listeners.get(ev).add(fn);
        },
        removeListener(ev, fn) { listeners.get(ev)?.delete(fn); },
        emit(ev, ...args) { for (const fn of [...(listeners.get(ev) || [])]) fn(...args); },
    };

    const allBooks = {
        BookGlobal: { entries: { 0: { uid: 0, comment: 'G1', content: 'global entry body', constant: true, disable: false } } },
        BookPersonaA: { entries: { 0: { uid: 0, comment: 'PA1', content: 'persona A body', constant: true, disable: false } } },
        BookChatA: { entries: { 0: { uid: 0, comment: 'CA1', content: 'chat A body', constant: false, disable: false } } },
        BookPersonaB: { entries: { 0: { uid: 0, comment: 'PB1', content: 'persona B body', constant: true, disable: false } } },
        BookChatB: { entries: { 0: { uid: 0, comment: 'CB1', content: 'chat B body', constant: false, disable: false } } },
    };

    let activeCtx = {
        chatId: 'chat-A',
        groupId: null,
        characterId: 0,
        characters: [
            { avatar: 'charA.png', name: 'CharA', data: { extensions: { world: '' } } },
            { avatar: 'charB.png', name: 'CharB', data: { extensions: { world: '' } } },
        ],
        userAvatar: 'personaA.png',
        chatMetadata: { world_info: 'BookChatA' },
        powerUserSettings: {
            persona_descriptions: {
                'personaA.png': { lorebook: 'BookPersonaA' },
                'personaB.png': { lorebook: 'BookPersonaB' },
            },
        },
        getWorldInfoNames: () => Object.keys(allBooks),
        getTokenCount: (text) => Math.max(1, String(text || '').length),
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        eventSource,
        eventTypes: {
            CHAT_CHANGED: 'chat_id_changed',
            WORLDINFO_SETTINGS_UPDATED: 'worldinfo_settings_updated',
            CHARACTER_EDITED: 'character_edited',
            WORLD_INFO_ACTIVATED: 'world_info_activated',
            CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
            MESSAGE_RECEIVED: 'message_received',
        },
        chat: [],
    };

    assert.notEqual(
        buildTokenContextKey(activeCtx, activeCtx.powerUserSettings),
        buildTokenContextKey({ ...activeCtx, chatId: 'chat-B', characterId: 1, userAvatar: 'personaB.png', chatMetadata: { world_info: 'BookChatB' } }, activeCtx.powerUserSettings),
    );

    const wiDrawer = dom.doc.createElement('div');
    wiDrawer.id = 'WorldInfo';
    const globalSel = dom.doc.createElement('select');
    globalSel.id = 'world_info';
    globalSel.multiple = true;
    Object.keys(allBooks).forEach((name, idx) => {
        const opt = dom.doc.createElement('option');
        opt.value = String(idx);
        opt.textContent = name;
        opt.selected = name === 'BookGlobal';
        globalSel.appendChild(opt);
    });
    wiDrawer.appendChild(globalSel);
    dom.doc.body.appendChild(wiDrawer);

    /** @type {Array<{ name: string, resolve: () => void }>} */
    const heldFetches = [];
    let holdChatA = true;
    globalThis.SillyTavern = { getContext: () => activeCtx };
    globalThis.fetch = async (url, opts = {}) => {
        const body = opts.body ? JSON.parse(opts.body) : {};
        const name = body.name;
        if (holdChatA && (name === 'BookPersonaA' || name === 'BookChatA')) {
            await new Promise((resolve) => {
                heldFetches.push({ name, resolve });
                opts.signal?.addEventListener?.('abort', resolve, { once: true });
            });
        }
        return {
            ok: Boolean(allBooks[name]),
            status: allBooks[name] ? 200 : 404,
            json: async () => structuredClone(allBooks[name] || { entries: {} }),
        };
    };

    try {
        const { bindPanelCallbacks } = await import('../src/panel-window.js');
        const { openTokenInspectorModal, closeTokenInspectorModal } = await import('../src/panel-token-inspector.js');

        const settings = normalizeSettings({});
        const worldNames = Object.keys(allBooks);
        const classification = classifyWorldbooks({ worldNames, settings });
        bindPanelCallbacks({
            getState: () => ({ settings, classification, worldNames, bindingMap: new Map() }),
            onMutation: async () => {},
            onRescan: async () => {},
        });

        openTokenInspectorModal();
        // Wait until Chat A's fetch for BookPersonaA is in-flight
        for (let i = 0; i < 40 && heldFetches.length === 0; i += 1) {
            await new Promise((r) => setTimeout(r, 10));
        }
        assert.ok(heldFetches.length >= 1, 'Chat A fetch should be in-flight');

        // Switch context to Chat B + Persona B BEFORE Chat A resolves (without even waiting for debounce)
        holdChatA = false;
        activeCtx = {
            ...activeCtx,
            chatId: 'chat-B',
            characterId: 1,
            userAvatar: 'personaB.png',
            chatMetadata: { world_info: 'BookChatB' },
        };
        // Release Chat A's stale fetch WITHOUT emitting CHAT_CHANGED yet -> context fingerprint guard must drop it!
        for (const item of heldFetches.splice(0)) item.resolve();
        await new Promise((r) => setTimeout(r, 40));

        const staleCards = [...dom.doc.querySelectorAll('[data-tok-book-card]')].map((el) => el.getAttribute('data-tok-book-card'));
        assert.equal(staleCards.includes('BookPersonaA'), false, 'stale Persona A result must be discarded after context switch');
        assert.equal(staleCards.includes('BookChatA'), false, 'stale Chat A result must be discarded after context switch');

        // Now emit CHAT_CHANGED so inspector loads Chat B cleanly
        eventSource.emit('chat_id_changed');
        for (let i = 0; i < 60; i += 1) {
            const names = [...dom.doc.querySelectorAll('[data-tok-book-card]')].map((el) => el.getAttribute('data-tok-book-card'));
            if (names.includes('BookPersonaB') && names.includes('BookChatB')) break;
            await new Promise((r) => setTimeout(r, 20));
        }

        const cards = [...dom.doc.querySelectorAll('[data-tok-book-card]')];
        const cardNames = cards.map((el) => el.getAttribute('data-tok-book-card'));
        assert.ok(cardNames.includes('BookGlobal'), 'global book present');
        assert.ok(cardNames.includes('BookPersonaB'), 'active Persona B book present');
        assert.ok(cardNames.includes('BookChatB'), 'active Chat B book present');
        assert.equal(cardNames.includes('BookPersonaA'), false, 'old Persona A absent');
        assert.equal(cardNames.includes('BookChatA'), false, 'old Chat A absent');

        const personaCard = cards.find((el) => el.getAttribute('data-tok-book-card') === 'BookPersonaB');
        const chatCard = cards.find((el) => el.getAttribute('data-tok-book-card') === 'BookChatB');
        assert.equal(personaCard.querySelector('.wbo-tok-badge.is-persona')?.textContent, '人设');
        assert.equal(chatCard.querySelector('.wbo-tok-badge.is-chat')?.textContent, '当前聊天');

        closeTokenInspectorModal();
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});
