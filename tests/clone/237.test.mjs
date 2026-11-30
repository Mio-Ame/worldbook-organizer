import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyDropdownCauses } from '../../src/native-filter/dropdown-audit.js';

const base = {
    groups: 3, pills: 4, hasGroupsData: true, placement: 'host', barInside: true,
    clipped: false, rebuilt: false, mounted: 0, visibleRows: 12,
};

test('C1 noGroups: zero groups from this select falls back to full classification', () => {
    assert.deepEqual(classifyDropdownCauses({ ...base, groups: 0, usedGroupsFallback: true }), ['noGroups']);
});

test('C1 noWrap: results wrap has no usable parent', () => {
    assert.deepEqual(classifyDropdownCauses({ ...base, placement: 'results' }), ['noWrap']);
});

test('C1 notInserted: the bar landed outside this dropdown', () => {
    assert.deepEqual(classifyDropdownCauses({ ...base, barInside: false }), ['notInserted']);
});

test('C1 clipped: the bar is present but visually clipped', () => {
    assert.deepEqual(classifyDropdownCauses({ ...base, clipped: true }), ['clipped']);
});

test('C1 rebuiltAfterOpen: the dropdown was rebuilt after opening', () => {
    assert.deepEqual(classifyDropdownCauses({ ...base, rebuilt: true }), ['rebuiltAfterOpen']);
});

test('C1 mountFilter: mounted rows are filtered out but the bar still exists', () => {
    assert.deepEqual(classifyDropdownCauses({ ...base, mounted: 3, visibleRows: 0 }), ['mountFilter']);
});

test('C1 clean dropdown reports no reason', () => {
    assert.deepEqual(classifyDropdownCauses(base), []);
});
