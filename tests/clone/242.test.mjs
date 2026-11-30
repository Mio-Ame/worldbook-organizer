import assert from 'node:assert/strict';
import test from 'node:test';

import { groupsFromSections, groupsRawFromSections } from '../../src/native-filter/group-source.js';

// 242-selfcheck fixture: seven classification sections, but the runtime section snapshot does
// not carry the `books` arrays (headings still come from the rendered rows). The old filter
// counted `section.books.length` and dropped all seven.
const sectionsWithoutBooks = Array.from({ length: 7 }, (_, index) => ({
    id: `g-${index}`,
    name: `分组${index}`,
}));

test('242 self-check: groupsRaw is 7, groups is 0, and the raw source keeps all seven ids', () => {
    const raw = groupsRawFromSections(sectionsWithoutBooks);
    const filtered = groupsFromSections(sectionsWithoutBooks);
    // readGroups() falls back to raw when the only filter removes everything; this is the
    // effective value the bar is built from.
    const effective = filtered.length > 0 ? filtered : raw;
    const dropped = raw.filter((group) => !filtered.some((kept) => kept.id === group.id));
    assert.equal(raw.length, 7);
    assert.equal(filtered.length, 0);
    assert.equal(effective.length, 7);
    assert.deepEqual(dropped.map((group) => group.id), sectionsWithoutBooks.map((section) => section.id));
});

test('242 self-check: only books.length > 0 filters groups; metadata objects count as books', () => {
    const withBooks = sectionsWithoutBooks.map((section, index) => ({
        ...section,
        books: [{ realName: `书${index}`, isPinned: false }],
    }));
    assert.equal(groupsRawFromSections(withBooks).length, 7);
    assert.equal(groupsFromSections(withBooks).length, 7);
});
