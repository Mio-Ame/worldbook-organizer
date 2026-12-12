import assert from 'node:assert/strict';
import test from 'node:test';
import {
    computeNativeMixLayout,
    nativeMixUidOrder,
    planNativeMixMove,
} from '../src/entry-groups/entry-reorder.js';

const groups = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }];
const config = {
    groups,
    assignments: { 0: 'a', 1: 'a', 2: 'b', 3: 'b' },
};
const uids = ['0', '1', '2', '3', '4', '5'];
const withPlan = (plan) => ({
    ...config,
    assignments: plan.groupId === '__ungrouped__'
        ? Object.fromEntries(Object.entries(config.assignments).filter(([uid]) => uid !== plan.moved))
        : { ...config.assignments, [plan.moved]: plan.groupId },
    nativeMixOrder: plan.tokens,
});

test('legacy config without mix order keeps groups first and ungrouped entries in native order', () => {
    const layout = computeNativeMixLayout(config, uids);
    assert.deepEqual(layout.tokenStrings, ['g:a', 'g:b', 'e:0', 'e:1', 'e:2', 'e:3', 'e:4', 'e:5']);
    assert.deepEqual(layout.orderedRowUids, ['0', '1', '2', '3', '4', '5']);
    assert.deepEqual(layout.groupMembers.get('a'), ['0', '1']);
    assert.deepEqual(layout.groupMembers.get('b'), ['2', '3']);
});

test('mix order interleaves top-level entries between folders and keeps in-group order', () => {
    const mixed = { ...config, nativeMixOrder: ['e:5', 'g:a', 'e:4', 'g:b', 'e:1', 'e:0', 'e:3', 'e:2'] };
    const layout = computeNativeMixLayout(mixed, uids);
    assert.deepEqual(layout.orderedRowUids, ['5', '1', '0', '4', '3', '2']);
    assert.equal(layout.groupOrder.get('a') < layout.groupOrder.get('b'), true);
    assert.deepEqual(nativeMixUidOrder(mixed, uids), ['5', '1', '0', '4', '3', '2']);
});

test('pinned folders keep their slot but are ordered before other folders', () => {
    const mixed = { ...config, nativeMixOrder: ['g:a', 'e:4', 'g:b'], pinnedGroupIds: ['b'] };
    const layout = computeNativeMixLayout(mixed, uids);
    assert.deepEqual(layout.tokenStrings.slice(0, 3), ['g:b', 'e:4', 'g:a']);
    assert.equal(layout.groupOrder.get('b') < layout.groupOrder.get('a'), true);
});

test('dropping on a folder body appends into that folder without touching other tokens', () => {
    const plan = planNativeMixMove(config, uids, '4', { kind: 'group', groupId: 'a' });
    assert.ok(plan?.changed);
    assert.equal(plan.groupId, 'a');
    assert.deepEqual(plan.tokens, ['g:a', 'e:4', 'g:b', 'e:0', 'e:1', 'e:2', 'e:3', 'e:5']);
    const layout = computeNativeMixLayout({ ...config, assignments: { ...config.assignments, 4: 'a' }, nativeMixOrder: plan.tokens }, uids);
    assert.deepEqual(layout.groupMembers.get('a'), ['4', '0', '1']);
});

test('dropping between two folders returns the entry to the top level', () => {
    const mixed = { ...config, nativeMixOrder: ['g:a', 'e:4', 'g:b'] };
    const plan = planNativeMixMove(mixed, uids, '0', { kind: 'top', beforeGroupId: 'b' });
    assert.equal(plan.groupId, '__ungrouped__');
    const layout = computeNativeMixLayout(withPlan({ ...plan, moved: '0' }), uids);
    assert.deepEqual(layout.groupMembers.get('a'), ['1']);
    assert.equal(layout.rowOrder.get('0') < layout.rowOrder.get('2'), true);
    assert.equal(layout.tokenStrings.indexOf('e:0') < layout.tokenStrings.indexOf('g:b'), true);
});

test('member drops reorder inside the destination folder', () => {
    const plan = planNativeMixMove(config, uids, '0', { kind: 'member', targetUid: '3', after: true });
    assert.equal(plan.groupId, 'b');
    const layout = computeNativeMixLayout(withPlan({ ...plan, moved: '0' }), uids);
    assert.deepEqual(layout.groupMembers.get('b'), ['2', '3', '0']);
    assert.deepEqual(layout.groupMembers.get('a'), ['1']);
});

test('hidden rows keep their stored tokens when only the visible page moves', () => {
    const mixed = { ...config, nativeMixOrder: ['g:a', 'e:9', 'g:b', 'e:8'] };
    const plan = planNativeMixMove(mixed, ['0', '1', '2', '3'], '0', { kind: 'top', after: true });
    assert.equal(plan.tokens.includes('e:9'), true);
    assert.equal(plan.tokens.includes('e:8'), true);
    assert.equal(plan.tokens.at(-1), 'e:0');
});

test('moving an already positioned entry reports no change', () => {
    const mixed = { ...config, nativeMixOrder: ['g:a', 'e:0', 'e:1', 'g:b', 'e:2', 'e:3'] };
    const plan = planNativeMixMove(mixed, uids, '1', { kind: 'member', targetUid: '0', after: true });
    assert.equal(plan.changed, false);
});
