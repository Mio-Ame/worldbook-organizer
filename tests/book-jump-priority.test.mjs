import assert from 'node:assert/strict';
import test from 'node:test';

import { excludeActiveGlobalFavorites, getBookJumpPriorityNames, prioritizeBookJumpSections } from '../src/native-filter/book-jump-priority.js';

const book = (realName, isPinned = false, value = realName) => ({
    realName, primaryTitle: realName, subtitle: '', searchableText: realName.toLowerCase(), value, selected: false, isPinned,
});

test('book-jump priority keeps current-role tier before active globals and prunes promoted duplicates', () => {
    const classification = {
        byName: new Map([
            ['角色乙', { isPinned: false, charOwners: [{ avatar: 'alice.png' }] }],
            ['角色甲', { isPinned: true, charOwners: [{ avatar: 'alice.png' }] }],
            ['全局乙', { isPinned: true, charOwners: [] }],
            ['全局甲', { isPinned: false, charOwners: [] }],
            ['普通书', { isPinned: false, charOwners: [] }],
        ]),
    };
    const result = prioritizeBookJumpSections({
        bareBooks: [book('角色乙'), book('角色甲')],
        sections: [
            { id: 'one', name: '一组', color: '#aaa', books: [book('普通书'), book('全局乙'), book('角色甲')] },
            { id: 'two', name: '二组', color: '#bbb', books: [book('全局甲'), book('全局乙')] },
        ],
        classification,
        activeGlobalNames: new Set(['全局甲', '全局乙']),
        currentAvatar: 'alice.png',
    });

    assert.deepEqual(result.bareBooks.map(item => item.realName), ['角色甲', '角色乙', '全局乙', '全局甲']);
    assert.deepEqual(result.sections.map(section => section.books.map(item => item.realName)), [['普通书']]);
});

test('book-jump favorites exclude active global intersections and count the exact difference', () => {
    const result = excludeActiveGlobalFavorites(
        [book('本地甲', true), book('全局收藏', true), book('本地乙', true)],
        new Set(['全局收藏']),
    );

    assert.deepEqual(result.books.map(item => item.realName), ['本地甲', '本地乙']);
    assert.equal(result.hiddenByGlobals, 1);
});
test('book-jump prefilter exemptions keep current-role and active-global books visible', () => {
    const classification = {
        byName: new Map([
            ['角色主书', { charOwners: [{ avatar: 'alice.png' }] }],
            ['角色普通书', { charOwners: [{ avatar: 'other.png' }] }],
            ['归角色组的全局书', { charOwners: [] }],
        ]),
    };
    assert.deepEqual([...getBookJumpPriorityNames(
        ['角色主书', '角色普通书', '归角色组的全局书'],
        classification,
        new Set(['归角色组的全局书']),
        'alice.png',
    )], ['角色主书', '归角色组的全局书']);
});