import test from 'node:test';
import assert from 'node:assert/strict';
import {editorLeading} from '../src/native-filter/editor-leading.js';
import {SPECIAL_GROUPS as G} from '../src/core/primitives.js';

test('R16 selected real name wins over stale index, never duplicates own tier',()=>{
    const select = {selectedOptions:[{dataset:{wboRealName:'X'},textContent:'alias',value:'0'}]};
    const byName = new Map([['X',{realName:'X',groupId:'one',groupName:'source',charOwners:[{avatar:'a'}]}]]);
    const cross = (view,settings={},mounted=[],avatar='') =>
        editorLeading(select,'stale',byName,view,new Set(mounted),settings,avatar).cross;
    assert.equal(cross('two'),'X');
    assert.equal(cross('one'),null);
    assert.equal(cross(G.ALL),null);
    assert.equal(cross(G.ALL,{editorHiddenGroupIds:['one']}),'X');
    assert.equal(cross('two',{},['X']),null);
    assert.equal(cross('two',{},[],'a'),null);
    assert.equal(cross(G.PINNED,{pinnedBooks:['X']}),null);
});
