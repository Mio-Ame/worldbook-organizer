import assert from 'node:assert/strict';
import test from 'node:test';

import { groupsFromSections, groupsRawFromSections } from '../../src/native-filter/group-source.js';

const sections = Array.from({ length: 7 }, (_, index) => ({
    id: `g-${index}`,
    name: `分组${index}`,
    books: [{ realName: `书${index}` }],
}));

test('the only filter is books.length > 0: seven non-empty groups survive', () => {
    const raw = groupsRawFromSections(sections);
    assert.equal(raw.length, 7);
    assert.equal(groupsFromSections(sections).length, 7);
    assert.equal(groupsFromSections(sections).length, raw.length);
});

test('empty groups are the only ones removed from the raw source', () => {
    const raw = groupsRawFromSections([
        ...sections,
        { id: 'g-empty', name: '空组', books: [] },
    ]);
    const groups = groupsFromSections([
        ...sections,
        { id: 'g-empty', name: '空组', books: [] },
    ]);
    assert.equal(raw.length, 8);
    assert.equal(groups.length, 7);
    assert.equal(groups.some((group) => group.id === 'g-empty'), false);
});
