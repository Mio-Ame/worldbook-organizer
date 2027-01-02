import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotScanScope, normalizeScanScope, readScanScope, storeScanScope } from '../src/core/scan-scope.js';
import { scanWorldbooksForEntryGroups } from '../src/entry-groups/bulk-auto-group.js';
const a={realName:'a'},b={realName:'b'},c={realName:'c',isInCharGroup:true},gone={realName:'gone'};
const classification={byName:new Map([a,b,c,gone].map(x=>[x.realName,x])),orderedSections:[{id:'A',name:'交换名称',books:[a,gone]},{id:'B',name:'交换名称',books:[b]},{id:'C',name:'角色',books:[c]},{id:'empty',books:[]}]};
const snap=scope=>snapshotScanScope({worldNames:['a','b','b','c','not-classified'],classification,scope});
test('R24-18 stable group id intersects current names, include/exclude and invalid fail closed',()=>{
    assert.deepEqual(snap({mode:'include',groupIds:['A']}).names,['a']);
    assert.deepEqual(snap({mode:'exclude',groupIds:['A','C']}).names,['b']);
    assert.deepEqual(snap({mode:'nonchar',groupIds:[]}).names,['a','b']);
    assert.deepEqual(snap({mode:'all',groupIds:[]}).names,['a','b','c']);
    for(const mode of ['include','exclude'])for(const groupIds of [[],['deleted'],['empty'],['A','deleted']]){
        const plan=snap({mode,groupIds});assert.equal(plan.valid,false);assert.deepEqual(plan.names,[]);
    }
    const plan=snap({mode:'include',groupIds:['A']});assert.ok(Object.isFrozen(plan.names));assert.ok(Object.isFrozen(plan.scope.groupIds));
});
test('R24-18 invalid bulk snapshot performs zero scan, progress, write or proposal',async()=>{
    let progress=0;
    const res=await scanWorldbooksForEntryGroups(['a','b'],{scopeSnapshot:snap({mode:'exclude',groupIds:['deleted']}),onProgress:()=>progress++});
    assert.equal(res.total,0);assert.equal(res.plans.size,0);assert.equal(res.failed.length,0);assert.equal(progress,0);
});
test('R24-18 legacy search memory and feature scope isolation',()=>{
    const settings={entrySearchScope:'A'};
    assert.deepEqual(readScanScope(settings,'search'),{mode:'include',groupIds:['A']});
    storeScanScope(settings,'dedup',{mode:'exclude',groupIds:['B','B']});
    assert.deepEqual(readScanScope(settings,'dedup'),{mode:'exclude',groupIds:['B']});
    assert.deepEqual(readScanScope(settings,'cleanup'),{mode:'all',groupIds:[]});
    assert.deepEqual(normalizeScanScope({mode:'include',groupIds:['A',null,' A ','B']}),{mode:'include',groupIds:['A','B']});
});
