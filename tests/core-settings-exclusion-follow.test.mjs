import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, SPECIAL_GROUPS, exportConfigData, getEffectiveHiddenGroupIds, importConfigData, isBookVisibleInSelector, isCharBooksExcluded, normalizeSettings, setCharBooksExcluded, shouldRevealAllExcludedGroups, syncCharBooksVisibilityFromExclusions } from '../src/core.js';

test('legacy settings default to independent exclusions', () => {
    const settings = normalizeSettings({ groups: [{ id: 'g-editor', name: 'editor' }, { id: 'g-global', name: 'global' }], editorHiddenGroupIds: ['g-editor'], globalHiddenGroupIds: ['g-global'] });
    assert.equal(settings.editorHiddenGroupsFollowGlobal, false);
    assert.deepEqual(getEffectiveHiddenGroupIds(settings, 'editor'), ['g-editor']);
    assert.deepEqual(getEffectiveHiddenGroupIds(settings, 'global'), ['g-global']);
});

test('editor exclusions follow live globals without overwriting the saved editor snapshot', () => {
    const settings = normalizeSettings({ groups: [{ id: 'g-global', name: 'global' }, { id: 'g-next', name: 'next' }, { id: 'g-editor', name: 'editor' }], globalHiddenGroupIds: ['g-global'], editorHiddenGroupIds: ['g-editor'] });
    const snapshot = [...settings.editorHiddenGroupIds];
    settings.editorHiddenGroupsFollowGlobal = true;
    settings.showCharBooks = true;
    assert.equal(shouldRevealAllExcludedGroups(settings, 'editor'), false);
    assert.equal(shouldRevealAllExcludedGroups(settings, 'global'), false);
    assert.deepEqual(getEffectiveHiddenGroupIds(settings, 'editor'), ['g-global']);
    settings.globalHiddenGroupIds = ['g-next'];
    assert.deepEqual(getEffectiveHiddenGroupIds(settings, 'editor'), ['g-next']);
    assert.deepEqual(settings.editorHiddenGroupIds, snapshot);
    assert.equal(isCharBooksExcluded({ ...settings, globalHiddenGroupIds: [SPECIAL_GROUPS.CHARACTER] }), true);
    setCharBooksExcluded(settings, true);
    assert.equal(settings.globalHiddenGroupIds.includes(SPECIAL_GROUPS.CHARACTER), true);
    assert.deepEqual(settings.editorHiddenGroupIds, snapshot);
    settings.editorHiddenGroupsFollowGlobal = false;
    settings.showCharBooks = true;
    assert.deepEqual(getEffectiveHiddenGroupIds(settings, 'editor'), snapshot);
    assert.equal(shouldRevealAllExcludedGroups(settings, 'editor'), true, 'independent mode keeps the legacy reveal-all behavior');
});

test('character visibility writes preserve editor snapshot while following', () => {
    const settings = { ...DEFAULT_SETTINGS, globalHiddenGroupIds: [], editorHiddenGroupIds: ['g-old'], editorHiddenGroupsFollowGlobal: true };
    setCharBooksExcluded(settings, true);
    assert.deepEqual(settings.globalHiddenGroupIds, [SPECIAL_GROUPS.CHARACTER]);
    assert.deepEqual(settings.editorHiddenGroupIds, ['g-old']);
    setCharBooksExcluded(settings, false);
    assert.deepEqual(settings.globalHiddenGroupIds, []);
    assert.deepEqual(settings.editorHiddenGroupIds, ['g-old']);
});

test('backup export preserves the independent editor snapshot while follow mode is active', () => {
    const settings = normalizeSettings({
        groups: [{ id: 'g-global', name: 'global' }, { id: 'g-editor', name: 'editor' }],
        globalHiddenGroupIds: ['g-global'], editorHiddenGroupIds: ['g-editor'], editorHiddenGroupsFollowGlobal: true,
    });
    const exported = exportConfigData(settings);
    assert.deepEqual(exported.data.editorHiddenGroupIds, ['g-editor']);
    assert.equal(exported.data.editorHiddenGroupsFollowGlobal, true);
    const restored = normalizeSettings(null);
    assert.equal(importConfigData(restored, exported).ok, true);
    assert.equal(restored.editorHiddenGroupsFollowGlobal, true);
    assert.deepEqual(restored.editorHiddenGroupIds, ['g-editor']);
    assert.deepEqual(getEffectiveHiddenGroupIds(restored, 'editor'), ['g-global']);
});

test('follow mode applies the same hidden ordinary group to both selector scopes', () => {
    const settings = normalizeSettings({
        showCharBooks: true,
        groups: [{ id: 'g-hidden', name: 'ordinary' }],
        globalHiddenGroupIds: ['g-hidden'],
        editorHiddenGroupIds: ['g-hidden'],
    });
    assert.equal(syncCharBooksVisibilityFromExclusions(settings), true);
    assert.equal(settings.showCharBooks, true, 'the unrelated role-book toggle stays enabled');
    const ordinary = { groupId: 'g-hidden', isInCharGroup: false };
    const roleBook = { groupId: SPECIAL_GROUPS.CHARACTER, isInCharGroup: true };
    const visible = (scope, extra = {}) => isBookVisibleInSelector({
        bookMeta: ordinary,
        activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
        showCharBooks: shouldRevealAllExcludedGroups(settings, scope),
        hiddenGroupIds: getEffectiveHiddenGroupIds(settings, scope),
        ...extra,
    });
    assert.deepEqual(getEffectiveHiddenGroupIds(settings, 'global'), getEffectiveHiddenGroupIds(settings, 'editor'));
    assert.equal(visible('global'), true, 'legacy independent mode still reveals all when the toggle is on');
    assert.equal(visible('editor'), true);

    settings.editorHiddenGroupsFollowGlobal = true;
    assert.deepEqual(getEffectiveHiddenGroupIds(settings, 'global'), ['g-hidden']);
    assert.deepEqual(getEffectiveHiddenGroupIds(settings, 'editor'), ['g-hidden']);
    for (const scope of ['global', 'editor']) {
        assert.equal(shouldRevealAllExcludedGroups(settings, scope), false);
        assert.equal(isBookVisibleInSelector({
            bookMeta: ordinary,
            activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
            showCharBooks: shouldRevealAllExcludedGroups(settings, scope),
            hiddenGroupIds: getEffectiveHiddenGroupIds(settings, scope),
        }), false, scope + ' hides the excluded ordinary group');
        assert.equal(isBookVisibleInSelector({
            bookMeta: roleBook,
            activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
            showCharBooks: shouldRevealAllExcludedGroups(settings, scope),
            hiddenGroupIds: getEffectiveHiddenGroupIds(settings, scope),
        }), true, scope + ' keeps role books visible when their group is not excluded');
        assert.equal(visible(scope, { isSelected: true }), true, scope + ' keeps active selections visible');
        assert.equal(visible(scope, { isCurrentlyEditing: true }), true, scope + ' keeps the current editor book visible');
    }

    settings.editorHiddenGroupsFollowGlobal = false;
    assert.equal(visible('global'), true, 'turning follow off restores legacy global behavior');
    assert.equal(visible('editor'), true, 'turning follow off restores legacy editor behavior');
});
