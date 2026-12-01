import test from 'node:test';
import assert from 'node:assert/strict';

import { allGroupsExpandLimit } from '../../src/core/settings.js';

test('R16: mobile default is seven rows and desktop and tablet are eight', () => {
    assert.equal(allGroupsExpandLimit({ allGroupsExpandLimit: 'auto' }, { mobile: true, tablet: false }), 7);
    assert.equal(allGroupsExpandLimit({ allGroupsExpandLimit: 'auto' }, { mobile: false, tablet: false }), 8);
    assert.equal(allGroupsExpandLimit({ allGroupsExpandLimit: 'auto' }, { mobile: true, tablet: true }), 8);
});

test('247: explicit allGroupsExpandLimit still wins', () => {
    assert.equal(allGroupsExpandLimit({ allGroupsExpandLimit: '4' }, { mobile: true }), 4);
    assert.equal(allGroupsExpandLimit({ allGroupsExpandLimit: 3 }, { mobile: false }), 3);
});
