import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyDropdownCauses } from '../../src/native-filter/dropdown-audit.js';

const base = {
    groups: 3, pills: 4, hasGroupsData: true, placement: 'host',
    clipped: false, rebuilt: false, mounted: 0, visibleRows: 12,
};

test('C1 noGroups: zero groups from this select falls back to full classification', () => {
    assert.deepEqual(classifyDropdownCauses({ ...base, groups: 0, usedGroupsFallback: true }), ['noGroups']);
});

test('C1 noWrap: results wrap has no usable parent', () => {
    assert.deepEqual(classifyDropdownCauses({ ...base, placement: 'results' }), ['noWrap']);
});

test('C1 reinserted: the first self-check failed and the bar was reinserted once', () => {
    assert.deepEqual(classifyDropdownCauses({ ...base, reinserted: true }), ['reinserted']);
});

test('C1 impossible: even the fallback insertion point failed', () => {
    assert.deepEqual(classifyDropdownCauses({ ...base, impossible: true }), ['impossible']);
});

test('C1 clipped: a genuinely clipped bar is reported', () => {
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
