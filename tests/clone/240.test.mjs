import assert from 'node:assert/strict';
import test from 'node:test';

import { groupsFromHeads, groupsFromSections } from '../../src/native-filter/group-source.js';

const sections = Array.from({ length: 7 }, (_, index) => ({
    id: `g-${index}`,
    name: `分组${index}`,
    books: [`书${index}`],
}));

test('groupsFromSections reads all seven groups without looking at select options', () => {
    const groups = groupsFromSections(sections, { pinnedCount: 0 });
    assert.equal(groups.length, 7);
    assert.deepEqual(groups.map((group) => group.id), sections.map((section) => section.id));
    assert.equal(groups[0].label, '分组0 1');
});

test('groupsFromHeads reconstructs the fallback from title data-wbo-group-id', () => {
    const heads = sections.map((section) => ({
        getAttribute(name) {
            if (name === 'data-wbo-group-id') return section.id;
            if (name === 'data-wbo-group-label') return section.name;
            if (name === 'data-wbo-group-count') return '1';
            return null;
        },
        textContent: `${section.name} (1)`,
    }));
    const groups = groupsFromHeads(heads);
    assert.equal(groups.length, 7);
    assert.equal(groups[6].id, 'g-6');
    assert.equal(groups[6].label, '分组6 1');
});
