import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCfmPresetTree, filterCfmPresets } from '../src/native-filter/cfm-preset-tree.js';
test('R24-23 CFM actual flat parentId tree, descendant filter, foreign config unchanged',()=>{
    const config={'ST-Char-Folder-Manager':{resourceFolderTree:{presets:{root:{displayName:'根'},child:{parentId:'root',displayName:'子'},other:{displayName:'另外'},loop:{parentId:'loop'},bad:{parentId:'missing'}}},presetGroups:{a:'child',b:'root',c:'other',d:'loop',e:'bad'}}};
    const before=JSON.stringify(config);
    const result=buildCfmPresetTree(config,['a','b','c','d','e','f']);
    assert.deepEqual(filterCfmPresets(result,'root',result.presetNames),['a','b']);
    assert.deepEqual(filterCfmPresets(result,'child',result.presetNames),['a']);
    assert.deepEqual(result.ungrouped,['d','e','f']);assert.equal(JSON.stringify(config),before);
    assert.equal(result.groups.find(x=>x.id==='child').name,'根 / 子');
});
test('R24-23 cycles, node/depth budgets and absent CFM degrade without reads/writes',()=>{
    const config={'ST-Char-Folder-Manager':{resourceFolderTree:{presets:{a:{parentId:'b'},b:{parentId:'a'},r:{},deep:{parentId:'r'}}},presetGroups:{x:'a',y:'deep'}}};
    assert.equal(buildCfmPresetTree(config,['x','y'],{maxDepth:1}),null);
    assert.equal(buildCfmPresetTree(config,['x','y'],{maxNodes:2}),null);
    assert.equal(buildCfmPresetTree({},['x']),null);
    assert.equal(filterCfmPresets(null,'x',['x','y']).length,2);
});
