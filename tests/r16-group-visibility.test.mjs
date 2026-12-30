import test from 'node:test';
import assert from 'node:assert/strict';
import { SPECIAL_GROUPS as G } from '../src/core/primitives.js';
import { writeGroupVisibility as write } from '../src/core/group-visibility.js';
import { normalizeSettings } from '../src/core/settings.js';

const fixture = () => normalizeSettings({ groups:[{id:'grp_a',name:'同名'},{id:'grp_b',name:'同名'}],
    externalGlobalGroupId:'grp_a',externalEditorGroupId:'grp_a',
    globalHiddenGroupIds:[],editorHiddenGroupIds:['grp_b'],editorHiddenGroupsFollowGlobal:false });

test('R16 import, follow, fallback, independent snapshot and no-op', () => {
    const s = fixture();
    const apply = op => write(s, op);
    assert.deepEqual(apply({type:'follow',enabled:true}).changedScopes,['editor']);
    const toggle = {type:'toggle',scope:'global',id:'grp_a',excluded:true};
    assert.deepEqual(apply(toggle),{changedScopes:['global','editor'],effectiveExcludedChanged:true,
        fallbackActiveGroups:{global:G.ALL,editor:G.ALL}});
    assert.deepEqual(apply(toggle).changedScopes,[]);
    assert.deepEqual(apply({type:'copy',scope:'editor'}).changedScopes,[]);
    assert.deepEqual(apply({...toggle,scope:'editor'}).changedScopes,[]);
    apply({type:'shared-character',scope:'global',excluded:true});
    assert.deepEqual(s.editorHiddenGroupIds,['grp_b']);
    apply({type:'follow',enabled:false});
    assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(s))).editorHiddenGroupIds,['grp_b']);
    assert.deepEqual(s.globalHiddenGroupIds,[G.CHARACTER,'grp_a']);
});

test('R16 single vs shared character, invert, both copy directions, unchanged effective follow', () => {
    const s = fixture();
    write(s,{type:'toggle',scope:'global',id:G.CHARACTER});
    assert.deepEqual(s.editorHiddenGroupIds,['grp_b']);
    write(s,{type:'legacy-toggle',scope:'editorHiddenGroupIds',id:G.CHARACTER});
    assert.ok(s.editorHiddenGroupIds.includes(G.CHARACTER));
    write(s,{type:'copy',scope:'global'});
    assert.deepEqual(s.globalHiddenGroupIds,s.editorHiddenGroupIds);
    write(s,{type:'invert',scope:'global',ids:[G.CHARACTER,'grp_a','grp_b']});
    write(s,{type:'copy',scope:'editor'});
    assert.deepEqual(s.editorHiddenGroupIds,['grp_a']);
    assert.notEqual(s.editorHiddenGroupIds,s.globalHiddenGroupIds);
    assert.deepEqual(write(s,{type:'follow',enabled:true}),{changedScopes:['editor'],effectiveExcludedChanged:false,fallbackActiveGroups:{}});
});
