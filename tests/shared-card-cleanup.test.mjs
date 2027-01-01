import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    deleteCharacterCard,
    fetchCharacterChats,
    isCharLoreEntryOrphan,
    refreshCharacterList,
    resolveCharLoreEntryKey,
    unbindPrimaryWorldbookFromChar,
} from '../src/host.js';
import { planSharedCardCleanup, loadSharedChatCounts } from '../src/panel-scan-view.js';
import { buildCharacterBindingIndex } from '../src/core/classify.js';
import { summarizeCharacterWorldCoverage } from '../src/core/bindings.js';

const card = (id, day) => ({ avatar: id + '.png', name: '同名角色', date_added: day && Date.UTC(2025, 0, day) });
const group = (...characters) => ({
    worldName: '共用书',
    owners: characters.map(({ avatar, name }) => ({ avatar, charName: name, source: 'primary' })),
});

test('only strictly older cards with a successful zero-chat lookup are preselected', () => {
    const characters = [card('old', 1), card('chat', 2), card('failed', 3), card('current', 4), card('new', 5), card('tie', 5)];
    const counts = new Map(characters.map((ch, i) => [ch.avatar, [0, 2, null, 0, 0, 0][i]]));
    const { cards } = planSharedCardCleanup([group(...characters)], characters, counts, new Set(['current.png']));
    assert.deepEqual([...cards.values()].filter(c => c.checked).map(c => c.avatar), ['old.png']);
    assert.deepEqual([...cards.values()].filter(c => c.disabled).map(c => c.avatar), ['current.png']);
});

test('unknown dates, missing cards and a card newest in another book stay protected', () => {
    const [first, second, last, unknown, missing] = [card('a', 1), card('b', 2), card('c', 3), card('d'), card('e', 1)];
    const characters = [first, second, last, unknown];
    const counts = new Map(characters.map(ch => [ch.avatar, 0]));
    const { groups, cards } = planSharedCardCleanup(
        [group(first, second, last), group(first, second), group(first, unknown, missing)], characters, counts, new Set(),
    );
    assert.equal(cards.size, 5);
    assert.equal(cards.get(missing.avatar).disabled, true);
    assert.ok([...cards.values()].every(c => !c.checked));
    assert.equal(groups[0].rows[1], groups[1].rows[1]);
});

test('shared extras, passive same-name entries, and different-name roles are never preselected', () => {
    const characters = [
        { ...card('a', 1), name: '角色甲', data: { extensions: { world: '甲主书' } } },
        { ...card('b', 2), name: '角色乙', data: { extensions: { world: '乙主书' } } },
        { ...card('c', 1), name: '同名卡', data: { extensions: { world: '' }, character_book: { name: '内嵌共用' } } },
        { ...card('d', 2), name: '同名卡', data: { extensions: { world: '' }, character_book: { name: '内嵌共用' } } },
        { ...card('e', 1), name: '异名甲', data: { extensions: { world: '各自不同' } } },
        { ...card('f', 2), name: '异名乙', data: { extensions: { world: '各自不同' } } },
    ];
    const worldNames = new Set(['甲主书', '乙主书', '附加共用', '内嵌共用', '各自不同']);
    const bindingMap = buildCharacterBindingIndex({
        characters,
        charLore: [
            { name: 'a', extraBooks: ['附加共用'] },
            { name: 'b', extraBooks: ['附加共用'] },
        ],
        worldNamesSet: worldNames,
    });
    const coverage = summarizeCharacterWorldCoverage({ characters, bindingMap, worldNamesSet: worldNames });
    const sharedExtra = coverage.sharedBooks.find((item) => item.worldName === '附加共用');
    assert.deepEqual(sharedExtra.owners.map((owner) => [owner.source, owner.primaryWorld]), [
        ['extra', '甲主书'],
        ['extra', '乙主书'],
    ]);

    const counts = new Map(characters.map((item) => [item.avatar, 0]));
    const { groups, cards } = planSharedCardCleanup(coverage.sharedBooks, characters, counts, new Set());
    assert.equal(groups.find((item) => item.worldName === '附加共用').requiresManualReview, true);
    assert.equal(cards.get('a.png').checked, false, 'zero chats do not make an extra-bound card a duplicate');
    assert.equal(cards.get('b.png').checked, false, 'a different primary world confirms the cards are separate roles');
    assert.equal(cards.get('c.png').checked, false, 'passive embedded-name matches require manual review');
    assert.equal(cards.get('e.png').checked, false, 'different character names are not auto-selected');
    assert.equal(cards.get('a.png').sharedBooks[0].primaryWorld, '甲主书');
});

test('orphan extra cleanup resolves exact charLore keys through inline and drawer actions', () => {
    const charLore = [{ name: 'a.old', extraBooks: ['旧附加书'] }, { name: 'a', extraBooks: ['角色A附加书'] }];
    assert.equal(resolveCharLoreEntryKey('a.old', charLore), 'a.old');
    assert.equal(resolveCharLoreEntryKey('a.png', charLore, 'a'), 'a');
    assert.equal(resolveCharLoreEntryKey('a.old', [{ name: 'a' }]), 'a', 'an ambiguous avatar-like key needs its exact charLore name');
    assert.equal(resolveCharLoreEntryKey('a.old', [{ name: 'a' }], 'a.old'), 'a.old');
    assert.equal(isCharLoreEntryOrphan('a.old', [{ avatar: 'a.png' }, { avatar: 'a.old.png' }]), false);
    assert.equal(isCharLoreEntryOrphan('a.old', [{ avatar: 'a.png' }]), true);
    assert.equal(isCharLoreEntryOrphan('a.old', []), false, 'an empty character list cannot prove an orphan');

    const source = readFileSync(new URL('../src/panel-scan-view.js', import.meta.url), 'utf8');
    assert.match(source, /data-cov-unbind-extra-key="\$\{esc\(unbindExtraExactKey\)\}"/);
    assert.match(source, /data-cov-unbind-require-orphan="\$\{isOrphanExtra \? 'true' : 'false'\}"/);
    assert.match(source, /data-cov-strip-extra-key="\$\{esc\(btn\.getAttribute\('data-cov-unbind-extra-key'\) \|\| ''\)\}"/);
    assert.match(source, /data-cov-strip-require-orphan="\$\{btn\.getAttribute\('data-cov-unbind-require-orphan'\) === 'true' \? 'true' : 'false'\}"/);
    assert.match(source, /await unbindCoverageExtra\(\{ charKey: targetKey, worldName, exactCharLoreName, requireOrphan,/);
    assert.match(source, /await unbindCoverageExtra\(\{ charKey, worldName, exactCharLoreName, requireOrphan,/);
    assert.match(source, /await unbindExtraWorldbookFromChar\(charKey, worldName, \{\s*exactCharLoreName, requireOrphan, captureUndo: live, requireUndo: live,/);
    assert.match(source, /const live = !requireOrphan/);
});

test('primary unbind rechecks the reviewed source and only clears a confirmed missing worldbook', async (t) => {
    const previousHost = Object.getOwnPropertyDescriptor(globalThis, 'SillyTavern');
    globalThis.SillyTavern = {
        getContext: () => ({
            characters: [{ avatar: 'card.png', name: '角色', data: { extensions: { world: '旧书' } } }],
            characterId: null,
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            saveSettingsDebounced() {},
        }),
    };
    t.after(() => {
        if (previousHost) Object.defineProperty(globalThis, 'SillyTavern', previousHost);
        else delete globalThis.SillyTavern;
    });

    let livePrimary = '新书';
    let directoryNames = ['旧书'];
    const mutations = [];
    t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : {};
        if (url === '/api/worldinfo/list') {
            return Response.json(directoryNames.map((file_id) => ({ file_id })));
        }
        if (url === '/api/characters/get') {
            return Response.json({ avatar: body.avatar_url, data: { extensions: { world: livePrimary } } });
        }
        if (url === '/api/characters/merge-attributes') {
            mutations.push(body);
            return Response.json({ ok: true });
        }
        return Response.json({ ok: true });
    });

    const changedAfterReview = await unbindPrimaryWorldbookFromChar('card.png', null, { expectedPrimary: '旧书' });
    assert.equal(changedAfterReview.ok, false);
    assert.equal(changedAfterReview.stale, true);
    assert.equal(mutations.length, 0, 'a confirmed unbind must not erase a newer primary book');

    livePrimary = '旧书';
    const stillExists = await unbindPrimaryWorldbookFromChar('card.png', null, {
        expectedPrimary: '旧书',
        requireMissingWorldbook: true,
    });
    assert.equal(stillExists.ok, false);
    assert.equal(stillExists.stale, true);
    assert.equal(mutations.length, 0, 'the missing-file cleanup must not clear a book still in the directory');

    directoryNames = [];
    const actuallyMissing = await unbindPrimaryWorldbookFromChar('card.png', null, {
        expectedPrimary: '旧书',
        requireMissingWorldbook: true,
    });
    assert.equal(actuallyMissing.ok, true);
    assert.deepEqual(mutations, [{ avatar: 'card.png', data: { extensions: { world: '' } } }]);
});

test('chat lookup deduplicates cards, caps concurrency at three and distinguishes errors from zero', async t => {
    let active = 0;
    let peak = 0;
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        const { avatar_url: avatar } = JSON.parse(options.body);
        calls.push(avatar);
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setTimeout(resolve, 4));
        active--;
        if (avatar === 'bad') return Response.json({ error: true, chats: [] });
        if (avatar === 'invalid') return Response.json({ unexpected: [] });
        if (avatar === 'fallback') return url.endsWith('/search') ? Response.json({ items: [{}] }) : new Response('', { status: 404 });
        return Response.json([]);
    });
    const signal = new AbortController().signal;
    const counts = await loadSharedChatCounts(['a', 'a', 'b', 'c', 'bad', 'invalid', 'fallback'], signal);
    assert.equal(peak, 3);
    assert.equal(calls.filter(v => v === 'a').length, 1);
    assert.equal(counts.get('a'), 0);
    assert.equal(counts.get('bad'), null);
    assert.equal(counts.get('invalid'), null);
    assert.equal(counts.get('fallback'), 1);
    await assert.rejects(fetchCharacterChats('bad'));
});

test('cancelling stops the queue and aborts in-flight requests without starting fallback reads', async t => {
    const controller = new AbortController();
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
        calls++;
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    });
    const pending = loadSharedChatCounts(['a', 'b', 'c', 'd'], controller.signal, () => assert.fail('late progress'));
    controller.abort();
    assert.equal((await pending).size, 0);
    assert.equal(calls, 3);
});

test('deletion checks the live chat, preserves chats by default and only posts to character delete', async t => {
    let refreshes = 0;
    const ctx = { characters: [card('a', 1), card('b', 2)], characterId: 0, getCharacters() { refreshes++; } };
    const old = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ctx };
    t.after(() => { if (old) globalThis.SillyTavern = old; else delete globalThis.SillyTavern; });
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
        requests.push([url, opts.method, JSON.parse(opts.body)]);
        return new Response('OK');
    });
    await assert.rejects(deleteCharacterCard('a.png'), /当前对话/);
    await deleteCharacterCard('b.png');
    ctx.characterId = 1;
    await assert.rejects(deleteCharacterCard('b.png'), /当前对话/);
    await deleteCharacterCard('a.png', { deleteChats: true });
    await refreshCharacterList();
    assert.deepEqual(requests, [
        ['/api/characters/delete', 'POST', { avatar_url: 'b.png', delete_chats: false }],
        ['/api/characters/delete', 'POST', { avatar_url: 'a.png', delete_chats: true }],
    ]);
    assert.equal(refreshes, 1);
});

test('shared pane uses the new explanation, existing save-as action and an opt-in chat checkbox', () => {
    const source = readFileSync(new URL('../src/panel-scan-view.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /只更新了开场白|拆为独立书/);
    assert.match(source, /原因可能是重复导入了同一张角色卡，或同时保留了新旧版本。/);
    assert.match(source, /data-cov-import-rename=.*title="将自动另存为.*并仅绑定此卡，不覆盖旧书">独立另存</);
    assert.match(source, /key: 'shared'[\s\S]*?class="wbo-btn" data-cleanup-shared>批量清理重复旧卡</);
    assert.match(source, /<input type="checkbox" data-delete-chats>/);
});

test('shared-book coverage renders one card per book with full-width metadata and theme-derived accents', () => {
    const source = readFileSync(new URL('../src/panel-scan-view.js', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../styles/50-entry-browser.css', import.meta.url), 'utf8');
    const groups = readFileSync(new URL('../styles/20-manager-lists.css', import.meta.url), 'utf8');
    assert.match(source, /data-cov-shared-owner="\$\{esc\(o\.avatar\)\}"[\s\S]*?class="wbo-cov-shared-owner-top"/);
    assert.match(source, /data-jump-world="\$\{esc\(s\.worldName\)\}"[\s\S]*?data-cov-preview="\$\{esc\(s\.worldName\)\}"/);
    assert.match(source, /class="wbo-cov-owner-meta"/);
    assert.match(css, /\.wbo-cov-shared-list\s*\{[^}]*display:\s*grid;[^}]*gap:\s*10px;[^}]*padding:\s*0;[^}]*border:\s*none;[^}]*background:\s*transparent;/s);
    assert.match(css, /\.wbo-cov-row-wrap\.wbo-cov-shared-card\s*\{[^}]*overflow:\s*hidden;[^}]*border:\s*1px solid var\(--wbo-border\);[^}]*border-radius:\s*10px;[^}]*background:\s*var\(--wbo-surface\);/s);
    assert.match(css, /data-cleanup-shared[\s\S]*?var\(--wbo-danger\)/);
    assert.match(groups, /\.wbo-group-body\s*\{[^}]*border-radius:\s*0 0 9px 9px;[^}]*overflow:\s*hidden;/s);
});
