import { readWorkbenchStyleSource } from './style-source.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
    avatarFileLabel,
    buildDedupGroupDisplayInfo,
    collectPrimaryCardCleanupCandidates,
    formatVariantSimilarityText,
    getPrimaryCardCleanupWarnings,
    getPrimaryRebindTargets,
    hasUniqueExactWorldbookName,
    samePrimaryBindingSet,
    settleDedupBookRebindings,
} from '../src/dedup-card-safety.js';
import {
    getPrimaryWorldbookBindingAvatarsForDedup,
    getPrimaryWorldbookBindingChangeCandidatesForDedup,
    getPrimaryWorldbookBindingSnapshotForDedup,
} from '../src/host.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('same-name variant similarity follows the keep badge wording', () => {
    const source = read('src/panel-dedup.js');
    const safety = read('src/dedup-card-safety.js');
    assert.equal(formatVariantSimilarityText('较新版', 84), '与较新版相似 84%');
    assert.equal(formatVariantSimilarityText('推荐保留', 84), '与推荐项相似 84%');
    assert.equal(formatVariantSimilarityText('较新版', null), '');
    assert.equal(formatVariantSimilarityText('较新版', undefined), '');
    assert.match(safety, /const prefix = keepLabel === '较新版' \? '与较新版相似' : '与推荐项相似'/);
    assert.match(source, /formatVariantSimilarityText\(keepLabel, similarity\)/);
});

test('dedup session fingerprints are refreshed from editor saves and pruned after deletion', () => {
    const source = read('src/panel-dedup.js');
    assert.match(source, /onSaved: \(\{ side \}\) => scheduleRefreshBookFingerprint/);
    assert.match(source, /onCreated: \(\{ side \}\) => scheduleRefreshBookFingerprint/);
    assert.match(source, /replaceCachedFingerprint\(fp\)/);
    assert.match(source, /state\.fingerprints = state\.fingerprints\.filter\(\(fingerprint\) => !deleted\.has\(fingerprint\.worldName\)\)/);
    assert.match(source, /storeSessionCache\(state\.fingerprints, stateTargets\)/);
});

test('same-day imports show time only when timestamps differ within the group', () => {
    const first = new Date(2025, 10, 10, 14, 32).getTime();
    const second = new Date(2025, 10, 10, 15, 1).getTime();
    const nextDay = new Date(2025, 10, 11, 9, 20).getTime();
    const meta = new Map([
        ['旧版', { charBindings: [{ avatar: 'old.png', charName: '同名', importTimestamp: first }] }],
        ['新版', { charBindings: [{ avatar: 'new.png', charName: '同名', importTimestamp: second }] }],
        ['另日', { charBindings: [{ avatar: 'other.png', charName: '其他', importTimestamp: nextDay }] }],
    ]);
    const { importDatesByBook } = buildDedupGroupDisplayInfo([['旧版', '新版', '另日']], meta, {
        now: new Date(2025, 0, 1).getTime(),
    });
    assert.equal(importDatesByBook.get('旧版'), '11-10 14:32 导入');
    assert.equal(importDatesByBook.get('新版'), '11-10 15:01 导入');
    assert.equal(importDatesByBook.get('另日'), '11-11 导入');
});

test('same-name cards with different avatars receive only conflict file labels', () => {
    const meta = new Map([
        ['书 A', { charBindings: [
            { avatar: 'cards/同名_v1.png', charName: '同名', source: 'primary' },
            { avatar: 'single.png', charName: '独立角色', source: 'extra' },
        ] }],
        ['书 B', { charBindings: [{ avatar: '同名_v2.png', charName: '同名', source: 'primary' }] }],
    ]);
    const { avatarConflictsByBook } = buildDedupGroupDisplayInfo([['书 A', '书 B']], meta);
    assert.deepEqual([...avatarConflictsByBook.get('书 A')], ['cards/同名_v1.png']);
    assert.deepEqual([...avatarConflictsByBook.get('书 B')], ['同名_v2.png']);
    assert.equal(avatarFileLabel('cards/同名_v1.png'), '同名_v1');
});

test('optional character deletion candidates include only live primary bindings', () => {
    const meta = new Map([['待删书', { charBindings: [
        { avatar: 'primary.png', charName: '主卡', source: 'primary', importTime: '11-10 14:32 导入' },
        { avatar: 'extra.png', charName: '附加卡', source: 'extra' },
        { avatar: 'embedded.png', charName: '内嵌卡', source: 'embedded' },
        { avatar: 'orphan.png', charName: '残留卡', source: 'primary', orphan: true },
    ] }]]);
    const candidates = collectPrimaryCardCleanupCandidates(['待删书'], meta);
    assert.deepEqual(candidates.map((candidate) => candidate.avatar), ['primary.png']);
    assert.equal(candidates[0].importTime, '11-10 14:32 导入');
});

test('cleanup warns when retained books have no character or a different character name', () => {
    const candidate = { charName: '目标角色', books: ['删除书'] };
    const unbound = new Map([
        ['删除书', { charBindings: [{ avatar: 'target.png', charName: '目标角色', source: 'primary' }] }],
        ['保留书', { charBindings: [] }],
    ]);
    assert.deepEqual(getPrimaryCardCleanupWarnings(candidate, ['删除书'], [['删除书', '保留书']], unbound), ['保留书未绑定角色']);
    const different = new Map([
        ['删除书', { charBindings: [{ avatar: 'target.png', charName: '目标角色', source: 'primary' }] }],
        ['保留书', { charBindings: [{ avatar: 'branch.png', charName: '分支角色', source: 'primary' }] }],
    ]);
    assert.deepEqual(getPrimaryCardCleanupWarnings(candidate, ['删除书'], [['删除书', '保留书']], different), ['角色名不同']);
});

test('primary rebind targets come only from same groups and exclude every selected book', () => {
    const candidate = { books: ['Delete A', 'Delete B'] };
    assert.deepEqual(getPrimaryRebindTargets(candidate, ['Delete A', 'Delete B'], [
        ['Delete A', 'Keep A'],
        ['Delete B', 'Keep B', 'Delete A'],
        ['Unrelated', 'Keep C'],
    ]), ['Keep A', 'Keep B']);
    assert.equal(samePrimaryBindingSet(['a.png', 'b.png'], ['b.png', 'a.png']), true);
    assert.equal(samePrimaryBindingSet(['a.png'], ['a.png', 'new.png']), false);
    assert.equal(samePrimaryBindingSet(['a.png'], []), false);
});

test('dedup rebind settlement keeps an earlier verified book out of a later partial result', () => {
    const firstBook = { candidate: { avatar: 'first.png' }, targetName: 'Keep A' };
    const secondBook = { candidate: { avatar: 'second.png' }, targetName: 'Keep B' };
    const changedInSecondBook = { candidate: { avatar: 'changed.png' }, targetName: 'Keep C', changed: true };
    const cleanupResult = { rebound: [], partialRebound: [] };

    settleDedupBookRebindings(cleanupResult, [firstBook], { verified: true });
    settleDedupBookRebindings(cleanupResult, [secondBook], { partialRebound: [changedInSecondBook] });

    assert.deepEqual(cleanupResult.rebound, [firstBook]);
    assert.deepEqual(cleanupResult.partialRebound, [secondBook, changedInSecondBook]);
});

test('dedup directory identity requires one exact identifier with no case-folded collision', () => {
    assert.equal(hasUniqueExactWorldbookName(['Original', 'Original (1)'], 'Original (1)'), true);
    assert.equal(hasUniqueExactWorldbookName(['ORIGINAL (1)'], 'Original (1)'), false);
    assert.equal(hasUniqueExactWorldbookName(['Original (1)', 'ORIGINAL (1)'], 'Original (1)'), false);
    assert.equal(hasUniqueExactWorldbookName(null, 'Original (1)'), false);
});

test('dedup screens 804 cards once, isolates unrelated failures, and fresh-reads only affected candidates', async (t) => {
    const targetBooks = ['Book A', 'Book B', 'Book C'];
    const targetCards = Array.from({ length: 800 }, (_, index) => ({
        avatar: `target-${index}.png`,
        name: `Target ${index}`,
        world: targetBooks[index % targetBooks.length],
    }));
    const unrelatedCards = Array.from({ length: 4 }, (_, index) => ({
        avatar: `unrelated-${index}.png`,
        name: `Unrelated ${index}`,
        world: 'Other book',
    }));
    const characters = [...targetCards, ...unrelatedCards].map(({ avatar, name }) => ({ avatar, name, shallow: true }));
    const previousHost = Object.getOwnPropertyDescriptor(globalThis, 'SillyTavern');
    globalThis.SillyTavern = { getContext: () => ({ characters }) };
    t.after(() => {
        if (previousHost) Object.defineProperty(globalThis, 'SillyTavern', previousHost);
        else delete globalThis.SillyTavern;
    });

    const failedReads = new Set(['target-0.png', 'unrelated-0.png']);
    const requested = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, '/api/characters/get');
        const { avatar_url: avatar } = JSON.parse(options.body);
        requested.push(avatar);
        if (failedReads.has(avatar)) return { ok: false, status: 503 };
        const target = targetCards.find((card) => card.avatar === avatar);
        return Response.json({ avatar, data: { extensions: { world: target?.world || 'Other book' } } });
    });

    const snapshot = await getPrimaryWorldbookBindingSnapshotForDedup();
    assert.equal(snapshot.total, 804);
    assert.equal(requested.length, 804, 'the shared screening snapshot reads each character once');
    assert.deepEqual(new Set(snapshot.failedAvatars), new Set(['target-0.png', 'unrelated-0.png']));

    const candidatesByBook = new Map(targetBooks.map((bookName) => [bookName, new Map()]));
    for (const card of targetCards) candidatesByBook.get(card.world).set(card.avatar, card.world);
    const screened = new Map();
    for (const bookName of targetBooks) {
        screened.set(bookName, await getPrimaryWorldbookBindingAvatarsForDedup(bookName, {
            snapshot,
            expectedBindings: candidatesByBook.get(bookName),
        }));
    }
    assert.equal(requested.length, 804, 'checking all three books reuses the same full-library snapshot');
    assert.equal(screened.get('Book A').ok, false, 'a failed read for a source candidate blocks that source');
    for (const bookName of ['Book B', 'Book C']) {
        assert.equal(screened.get(bookName).ok, true, 'unrelated read failures do not block another source');
        assert.deepEqual(new Set(screened.get(bookName).avatars), new Set([...candidatesByBook.get(bookName).keys()]));
    }

    failedReads.clear();
    const bookBCandidates = candidatesByBook.get('Book B');
    const fresh = await getPrimaryWorldbookBindingAvatarsForDedup('Book B', {
        expectedBindings: bookBCandidates,
        avatars: [...bookBCandidates.keys()],
    });
    assert.equal(fresh.ok, true);
    assert.equal(fresh.total, bookBCandidates.size);
    assert.equal(requested.length, 804 + bookBCandidates.size, 'final fresh verification reads candidates only');
});

test('dedup recheck candidates include new avatars and live or persisted primary changes', (t) => {
    const characters = [
        { avatar: 'memory-changed.png', data: { extensions: { world: 'Original' } } },
        { avatar: 'cache-changed.png', shallow: true },
        { avatar: 'stable.png', data: { extensions: { world: 'Other' } } },
        { avatar: 'late.png', data: { extensions: { world: 'Original' } } },
    ];
    const previousHost = Object.getOwnPropertyDescriptor(globalThis, 'SillyTavern');
    globalThis.SillyTavern = { getContext: () => ({
        characters,
        extensionSettings: { worldbook_organizer: { cachedCharBindings: {
            'memory-changed.png': { primary: 'Third' },
            'cache-changed.png': { primary: 'Original' },
            'stable.png': { primary: 'Other' },
            'late.png': { primary: 'Original' },
        } } },
    }) };
    t.after(() => {
        if (previousHost) Object.defineProperty(globalThis, 'SillyTavern', previousHost);
        else delete globalThis.SillyTavern;
    });

    const snapshot = {
        startAvatars: ['memory-changed.png', 'cache-changed.png', 'stable.png'],
        records: [
            { avatar: 'memory-changed.png', primary: 'Third' },
            { avatar: 'cache-changed.png', primary: 'Third' },
            { avatar: 'stable.png', primary: 'Other' },
        ],
    };
    assert.deepEqual(new Set(getPrimaryWorldbookBindingChangeCandidatesForDedup(snapshot, 'Original')),
        new Set(['memory-changed.png', 'cache-changed.png', 'late.png']));
});

test('dedup confirmation defaults to books only, offers mutually exclusive cleanup or verified rebind', () => {
    const source = read('src/panel-dedup.js');
    const dialogs = read('src/panel-manager-dialogs.js');
    const safety = read('src/dedup-card-safety.js');
    assert.match(source, /value="books" checked/);
    assert.match(source, /value="rebind"/);
    assert.match(source, /value="cards"/);
    assert.doesNotMatch(source, /type="radio" class="wbo-stitch-checkbox"/);
    assert.match(source, /id="wbo-dedup-delete-card-chats"><span>同时删除这些角色的聊天记录（默认保留）/);
    assert.match(source, /const deleteChats = confirmModal\.querySelector\('#wbo-dedup-delete-card-chats'\)\?\.checked === true/);
    assert.match(source, /await deleteCharacterCard\(candidate\.avatar,\s*\{\s*deleteChats,/);
    assert.ok(
        source.indexOf('const deleteChats = confirmModal.querySelector(\'#wbo-dedup-delete-card-chats\')?.checked === true')
            < source.indexOf('sharedBindingSnapshot = await getPrimaryWorldbookBindingSnapshotForDedup'),
        'the reviewed chat choice is captured before the first asynchronous host read',
    );
    assert.match(safety, /binding\?\.source !== 'primary'/);
    assert.match(source, /inspectCharacterWorldbookBinding\(candidate\.avatar\)/);
    assert.match(source, /await deleteCharacterCard\(candidate\.avatar,\s*\{\s*deleteChats,/);
    assert.match(source, /await refreshCharacterList\(\)/);
    assert.match(source, /await refreshDedupAfterDelete\(bookResult\.deleted \|\| \[\]\)/);
    assert.match(source, /rebindPrimaryWorldbookForDedup\(candidate\.avatar, targetName, name, getSettings\(\)\)/);
    assert.match(source, /getPrimaryWorldbookBindingSnapshotForDedup\(/);
    assert.match(source, /getPrimaryWorldbookBindingChangeCandidatesForDedup\(sharedBindingSnapshot, name\)/);
    assert.match(source, /snapshot: sharedBindingSnapshot/);
    assert.match(source, /avatars: \[\.\.\.finalCheckAvatars\]/);
    assert.match(source, /const changedRebindings = finalBindings\.bindingMismatches \|\| \[\]/);
    assert.match(source, /settleDedupBookRebindings\(cleanupResult, bookRebound, \{ verified: true \}\)/);
    assert.match(source, /settleDedupBookRebindings\(cleanupResult, bookRebound, \{\s*partialRebound: bookPartialRebound,/);
    assert.match(source, /samePrimaryBindingSet\(planned\.map\(\(candidate\) => candidate\.avatar\), bindingSnapshot\.avatars\)/);
    assert.match(source, /samePrimaryBindingSet\(expectedFinalSet, finalBindings\.avatars\)/);
    assert.match(source, /fetchWorldbookDirectoryNames\(\)/);
    assert.match(source, /hasUniqueExactWorldbookName\(directoryNames, name\)/);
    assert.match(source, /bookPartialRebound\.push\(\{ candidate, targetName: moved\.name \|\| targetName \}\)/);
    assert.ok(
        source.indexOf('const directoryNames = await fetchWorldbookDirectoryNames()')
            < source.indexOf('settleDedupBookRebindings(cleanupResult, bookRebound, { verified: true })'),
        'successful rebound entries are committed only after source and target directory checks',
    );
    assert.match(source, /改绑状态未确认/);
    assert.match(source, /全部验证成功后才删除原书/);
    assert.match(source, /保留书未绑定角色 \/ 角色名不同，请确认不是唯一角色卡或不同分支卡/);
    assert.match(dialogs, /skipConfirm = false/);
    assert.match(dialogs, /await afterDelete\?\.\(res\)/);
    assert.match(source, /已删除 \$\{bookResult\.deleted\?\.length \|\| 0\} 本世界书、改绑成功 \$\{cleanupResult\.rebound\.length\} 张角色卡.*清理 \$\{cleanupResult\.deleted\.length\} 张角色卡/);
});

test('dedup delete confirmation keeps mobile lists aligned, warning compact and actions ordered safely', () => {
    const source = read('src/panel-dedup.js');
    const styles = readWorkbenchStyleSource();

    assert.match(source, /const visibleLines = lines\.slice\(0, 4\)/);
    assert.match(source, /等共 \$\{lines\.length\} 本已绑定角色卡/);
    assert.match(source, /仅删除世界书<\/strong>：保留角色卡，不改动其世界书绑定/);
    assert.match(source, /改绑到保留书后删除<\/strong>：把角色卡改绑到同组未勾选的保留书（支持用未绑定新书顶替），确认生效后再删旧书/);
    assert.match(source, /同时清理主绑定角色卡<\/strong>：一并删除绑定到这些旧书的角色卡（默认保留聊天记录）/);
    assert.match(source, /<button type="button" class="wbo-btn" data-dedup-cancel-delete>取消<\/button>\s*<button type="button" class="wbo-btn wbo-btn-danger" data-dedup-confirm-delete>确认删除<\/button>/);
    assert.match(source, /windowClass: 'wbo-dedup-delete-confirm-modal'/);

    assert.match(styles, /\.wbo-dedup-rebind-list\s*\{[^}]*padding-left:\s*0;[^}]*margin-inline:\s*0;/s);
    assert.match(styles, /\[data-dedup-card-cleanup-list\]\s*\{[^}]*padding-left:\s*0;[^}]*margin-inline:\s*0;/s);
    assert.doesNotMatch(styles, /\.wbo-dedup-rebind-list\s*\{[^}]*max-height:\s*24vh/s);
    assert.match(styles, /\.wbo-dedup-rebind-row\s*\{[^}]*width:\s*100%;[^}]*text-align:\s*left;/s);
    assert.match(styles, /\.wbo-dedup-rebind-row\s*\{[^}]*justify-items:\s*start;/s);
    assert.match(styles, /\.wbo-dedup-delete-confirm-modal \.wbo-modal-footer\.wbo-footer-pair\s*\{[^}]*width:\s*100%;[^}]*box-sizing:\s*border-box;[^}]*margin-inline:\s*0;/s);
});
