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
    samePrimaryBindingSet,
} from '../src/dedup-card-safety.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('same-name variant similarity follows the keep badge wording', () => {
    const source = read('src/panel-dedup.js');
    const safety = read('src/dedup-card-safety.js');
    assert.equal(formatVariantSimilarityText('较新版', 84), '与较新版相似 84%');
    assert.equal(formatVariantSimilarityText('推荐保留', 84), '与推荐项相似 84%');
    assert.match(safety, /const prefix = keepLabel === '较新版' \? '与较新版相似' : '与推荐项相似'/);
    assert.match(source, /formatVariantSimilarityText\(keepLabel, similarity\)/);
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

test('dedup confirmation defaults to books only, offers mutually exclusive cleanup or verified rebind', () => {
    const source = read('src/panel-dedup.js');
    const dialogs = read('src/panel-manager-dialogs.js');
    const safety = read('src/dedup-card-safety.js');
    assert.match(source, /value="books" checked/);
    assert.match(source, /value="rebind"/);
    assert.match(source, /value="cards"/);
    assert.doesNotMatch(source, /type="radio" class="wbo-stitch-checkbox"/);
    assert.match(source, /id="wbo-dedup-delete-card-chats"><span>同时删除这些角色的聊天记录（默认保留）/);
    assert.match(source, /deleteChats: confirmModal\.querySelector\('#wbo-dedup-delete-card-chats'\)\?\.checked === true/);
    assert.match(safety, /binding\?\.source !== 'primary'/);
    assert.match(source, /inspectCharacterWorldbookBinding\(candidate\.avatar\)/);
    assert.match(source, /await deleteCharacterCard\(candidate\.avatar,\s*\{\s*deleteChats:/);
    assert.match(source, /await refreshCharacterList\(\)/);
    assert.match(source, /await refreshDedupAfterDelete\(bookResult\.deleted \|\| \[\]\)/);
    assert.match(source, /rebindPrimaryWorldbookForDedup\(candidate\.avatar, targetName, name, getSettings\(\)\)/);
    assert.match(source, /expectedBindings: deletePlan === 'rebind' \? expectedRebindings : null/);
    assert.match(source, /const changedRebindings = finalBindings\.bindingMismatches \|\| \[\]/);
    assert.match(source, /cleanupResult\.partialRebound\.push\(\{\s*candidate: moved\.candidate,/);
    assert.match(source, /samePrimaryBindingSet\(planned\.map\(\(candidate\) => candidate\.avatar\), bindingSnapshot\.avatars\)/);
    assert.match(source, /samePrimaryBindingSet\(expectedFinalSet, finalBindings\.avatars\)/);
    assert.match(source, /fetchWorldbookDirectoryNames\(\)/);
    assert.match(source, /cleanupResult\.partialRebound\.push\(\{ candidate, targetName: moved\.name \|\| targetName \}\)/);
    assert.match(source, /改绑状态未确认/);
    assert.match(source, /全部验证成功后才删除原书/);
    assert.match(source, /保留书未绑定角色 \/ 角色名不同，请确认不是唯一角色卡或不同分支卡/);
    assert.match(dialogs, /skipConfirm = false/);
    assert.match(dialogs, /await afterDelete\?\.\(res\)/);
    assert.match(source, /已删除 \$\{bookResult\.deleted\?\.length \|\| 0\} 本世界书、改绑成功 \$\{cleanupResult\.rebound\.length\} 张角色卡.*清理 \$\{cleanupResult\.deleted\.length\} 张角色卡/);
});
