import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyWorldbooks, normalizeSettings, SPECIAL_GROUPS } from '../src/core.js';
import { buildDropdownModel, GLOBALS_BLOCK } from '../src/native-filter/dropdown-model.js';
import { groupsFromSections } from '../src/native-filter/group-source.js';
import { bookGroupLabel, GLOBALS_LABEL } from '../src/worldbook-labels.js';

test('only built-in groups get short labels, even with identically named user groups', () => {
    const settings = normalizeSettings({
        groups: [{ id: 'custom', name: '角色世界书' }],
        assignments: { B: 'custom' }, charBookOverrides: { A: 'include_in_char' },
        globalHiddenGroupIds: [SPECIAL_GROUPS.CHARACTER],
    });
    const names = ['A', 'B', 'C'];
    const { byName, orderedSections } = classifyWorldbooks({ worldNames: names, settings, bindingMap: new Map() });
    const model = buildDropdownModel({ names, sections: orderedSections, metaFor: name => byName.get(name), mounted: new Set(['C']) });
    const labels = new Map(model.blocks.map(b => [b.id, b.label]));
    assert.equal(labels.get(GLOBALS_BLOCK), '已开启的全局');
    assert.equal(GLOBALS_LABEL, '全局');
    assert.equal(labels.get(SPECIAL_GROUPS.CHARACTER), '角色书');
    assert.equal(labels.get('custom'), '角色世界书');
    assert.equal(bookGroupLabel(byName.get('A')), '角色书');
    assert.equal(bookGroupLabel(byName.get('B')), '角色世界书');
    const pills = groupsFromSections(orderedSections);
    assert.equal(pills.find(p => p.id === SPECIAL_GROUPS.CHARACTER).label, '角色书 1');
    assert.equal(pills.find(p => p.id === 'custom').label, '角色世界书 1');
    assert.equal(byName.get('A').groupName, '角色世界书');
    assert.equal(orderedSections.find(s => s.id === SPECIAL_GROUPS.CHARACTER).name, '角色世界书');
    assert.deepEqual(settings.globalHiddenGroupIds, [SPECIAL_GROUPS.CHARACTER]);
});
