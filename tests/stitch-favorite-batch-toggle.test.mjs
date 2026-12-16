import assert from 'node:assert/strict';
import test from 'node:test';

import { applyDraftStitchEntries, applyDraftToggleEntries } from '../src/stitch-draft.js';

const favoriteItem = (uid, title, disabled, sourceKind = 'worldbook') => ({
    uid,
    favoriteId: uid,
    title,
    content: `正文 ${title}`,
    disabled,
    constant: true,
    keys: ['词'],
    secondaryKeys: [],
    position: 0,
    depth: 4,
    order: 100,
    role: 'system',
    sourceKind,
    sourceName: '收藏来源',
    sourceUid: uid,
    groupId: '',
    isFavoriteItem: true,
});

test('single favorite copy opens the new target entry while multi-favorite and direct copies preserve state', () => {
    const favorites = [
        favoriteItem('f1', '单条已关', true),
        favoriteItem('f2', '批量已开', false),
        favoriteItem('f3', '批量已关', true),
        favoriteItem('pf1', '预设收藏已关', true, 'preset'),
    ];
    const dstPayload = { entries: { 0: { uid: 0, comment: '已有', content: '已有正文', disable: false, order: 0, displayIndex: 0 } } };

    const single = applyDraftStitchEntries({
        srcKind: 'favorites', srcItems: favorites, sourceUids: ['f1'],
        dstKind: 'worldbook', dstPayload, skipIdentical: false, conflictMode: 'copy',
    });
    assert.equal(single.ok, true);
    const singleAdded = Object.values(single.nextPayload.entries).find((entry) => entry.comment === '单条已关');
    assert.equal(singleAdded.disable, false, 'single favorite from a disabled source is enabled in target');
    assert.equal(favorites[0].disabled, true, 'favorite source snapshot stays untouched');

    const multi = applyDraftStitchEntries({
        srcKind: 'favorites', srcItems: favorites, sourceUids: ['f1', 'f2', 'f3'],
        dstKind: 'worldbook', dstPayload, skipIdentical: false, conflictMode: 'copy',
    });
    assert.equal(multi.ok, true);
    const byTitle = new Map(Object.values(multi.nextPayload.entries).map((entry) => [entry.comment, entry]));
    assert.equal(byTitle.get('单条已关').disable, true, 'multi-copy keeps disabled favorite disabled');
    assert.equal(byTitle.get('批量已开').disable, false);
    assert.equal(byTitle.get('批量已关').disable, true);

    const singlePresetFav = applyDraftStitchEntries({
        srcKind: 'favorites', srcItems: favorites, sourceUids: ['pf1'],
        dstKind: 'worldbook', dstPayload, skipIdentical: false, conflictMode: 'copy',
    });
    const presetFavAdded = Object.values(singlePresetFav.nextPayload.entries).find((entry) => entry.comment === '预设收藏已关');
    assert.equal(presetFavAdded.disable, false, 'single preset favorite maps to an enabled worldbook entry');

    const directSrc = { entries: { 7: { uid: 7, comment: '直接拖入已关', content: '直接正文', disable: true, order: 1 } } };
    const direct = applyDraftStitchEntries({
        srcKind: 'worldbook', srcPayload: directSrc, srcItems: [], sourceUids: ['7'],
        dstKind: 'worldbook', dstPayload, skipIdentical: false, conflictMode: 'copy',
    });
    const directAdded = Object.values(direct.nextPayload.entries).find((entry) => entry.comment === '直接拖入已关');
    assert.equal(directAdded.disable, true, 'worldbook-to-worldbook copy keeps its original disabled state');
});

test('single favorite copy opens a new preset prompt while multi-favorite preset copy preserves enabled values', () => {
    const favorites = [
        favoriteItem('pf1', '预设单条已关', true, 'preset'),
        favoriteItem('pf2', '预设批量已开', false, 'preset'),
        favoriteItem('pf3', '预设批量已关', true, 'preset'),
    ];
    const presetPayload = {
        prompts: [{ identifier: 'existing', name: '已有条目', content: '已有', enabled: true }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'existing', enabled: true }] }],
    };
    const single = applyDraftStitchEntries({
        srcKind: 'favorites', srcItems: favorites, sourceUids: ['pf1'],
        dstKind: 'preset', dstPayload: presetPayload, skipIdentical: false, conflictMode: 'copy',
    });
    assert.equal(single.ok, true);
    const singlePrompt = single.nextPayload.prompts.find((prompt) => prompt.name === '预设单条已关');
    assert.equal(singlePrompt.enabled, true, 'single favorite preset prompt opens enabled');
    const singleOrder = single.nextPayload.prompt_order[0].order.find((item) => item.identifier === singlePrompt.identifier);
    assert.equal(singleOrder.enabled, true, 'single favorite preset order entry opens enabled');

    const multi = applyDraftStitchEntries({
        srcKind: 'favorites', srcItems: favorites, sourceUids: ['pf1', 'pf2', 'pf3'],
        dstKind: 'preset', dstPayload: presetPayload, skipIdentical: false, conflictMode: 'copy',
    });
    const prompts = new Map(multi.nextPayload.prompts.map((prompt) => [prompt.name, prompt]));
    assert.equal(prompts.get('预设单条已关').enabled, false);
    assert.equal(prompts.get('预设批量已开').enabled, true);
    assert.equal(prompts.get('预设批量已关').enabled, false);
    assert.equal(favorites[0].disabled, true, 'favorite source stays disabled in storage snapshot');
});

test('batch toggle mutates selected worldbook entries once and reports only entries that changed', () => {
    const payload = { entries: {
        0: { uid: 0, comment: '甲', content: '甲', disable: false },
        1: { uid: 1, comment: '乙', content: '乙', disable: true },
        2: { uid: 2, comment: '丙', content: '丙', disable: false },
    } };
    const closed = applyDraftToggleEntries('worldbook', payload, ['0', '1', '2'], false);
    assert.equal(closed.ok, true);
    assert.equal(closed.summary.changedCount, 2);
    assert.deepEqual(closed.changedUids, ['0', '2']);
    assert.equal(closed.nextPayload.entries[0].disable, true);
    assert.equal(closed.nextPayload.entries[1].disable, true);
    assert.equal(closed.nextPayload.entries[2].disable, true);
    assert.equal(payload.entries[0].disable, false, 'input draft payload is not mutated');

    const opened = applyDraftToggleEntries('worldbook', closed.nextPayload, ['0', '1', '2'], true);
    assert.equal(opened.ok, true);
    assert.equal(opened.summary.changedCount, 3);
    assert.ok(Object.values(opened.nextPayload.entries).every((entry) => entry.disable === false));
});

test('batch toggle mutates selected preset prompts and the active prompt_order bucket together', () => {
    const payload = {
        prompts: [
            { identifier: 'a', name: 'A', content: 'A', enabled: true },
            { identifier: 'b', name: 'B', content: 'B', enabled: false },
            { identifier: 'c', name: 'C', content: 'C', enabled: true },
        ],
        prompt_order: [{
            character_id: 100001,
            order: [
                { identifier: 'a', enabled: true },
                { identifier: 'b', enabled: false },
                { identifier: 'c', enabled: true },
            ],
        }],
    };
    const closed = applyDraftToggleEntries('preset', payload, ['a', 'b', 'c'], false);
    assert.equal(closed.ok, true);
    assert.equal(closed.summary.changedCount, 2);
    assert.deepEqual(closed.changedUids, ['a', 'c']);
    assert.ok(closed.nextPayload.prompts.every((prompt) => prompt.enabled === false));
    assert.ok(closed.nextPayload.prompt_order[0].order.every((item) => item.enabled === false));
    assert.equal(payload.prompts[0].enabled, true, 'input preset payload is not mutated');

    const opened = applyDraftToggleEntries('preset', closed.nextPayload, ['a', 'b', 'c'], true);
    assert.equal(opened.ok, true);
    assert.equal(opened.summary.changedCount, 3);
    assert.ok(opened.nextPayload.prompts.every((prompt) => prompt.enabled === true));
    assert.ok(opened.nextPayload.prompt_order[0].order.every((item) => item.enabled === true));
});
