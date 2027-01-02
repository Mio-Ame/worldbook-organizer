import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderPaginationCapsuleHtml } from '../src/interaction-primitives.js';
import { normalizeScanScope, snapshotScanScope, readScanScope, storeScanScope } from '../src/core/scan-scope.js';
const read=f=>fs.readFileSync(new URL('../'+f,import.meta.url),'utf8');

test('R25 compact shared pager still preserves count, accessible transitions and business select contract',()=>{
    const html=renderPaginationCapsuleHtml({page:1,totalPages:179,totalItems:4467,pageSize:25});
    assert.match(html,/1\/179 · 4467条/);
    assert.match(html,/data-wbo-page-prev disabled aria-label="上一页"/);
    assert.match(html,/data-wbo-page-next aria-label="下一页"/);
    assert.match(html,/class="wbo-page-size-select" data-wbo-page-size/);
    assert.doesNotMatch(html,/class="wbo-select/);
});
test('R25 pure scope model: four modes, five isolated keys, invalid exclusions never broaden, cap stable',()=>{
    const names=Array.from({length:140},(_,i)=>'Book '+i);
    const books=names.map(realName=>({realName}));
    const cls={byName:new Map(books.map(b=>[b.realName,b])),orderedSections:books.map((b,i)=>({id:'g'+i,books:[b]}))};
    const snapshot=scope=>snapshotScanScope({worldNames:names,classification:cls,scope});
    for(const mode of ['include','exclude']) for(const groupIds of [[],['missing'],['g0','missing']]){
        assert.equal(snapshot({mode,groupIds}).valid,false);
        assert.deepEqual(snapshot({mode,groupIds}).names,[]);
    }
    assert.equal(snapshot({mode:'exclude',groupIds:['g0']}).names.length,139);
    assert.equal(normalizeScanScope({mode:'include',groupIds:cls.orderedSections.map(g=>g.id)}).groupIds.length,128);
    const settings={};
    for(const [i,key] of ['search','dedup','cleanup','databaseGrouping','bulkGrouping'].entries())storeScanScope(settings,key,{mode:'include',groupIds:['g'+i]});
    for(const [i,key] of ['search','dedup','cleanup','databaseGrouping','bulkGrouping'].entries())assert.deepEqual(readScanScope(settings,key).groupIds,['g'+i]);
    assert.doesNotMatch(read('src/core/scan-scope.js'),/innerHTML|<select|style=|mountScanScopePicker/);
    const ui=read('src/scan-scope-picker.js');
    assert.doesNotMatch(ui,/<select[^>]*multiple|new MutationObserver\(|style="/);
    assert.ok(ui.split('\n').length<=400);
});
test('R25 all four consumers migrate with explicit disposal and generation barriers',()=>{
    const panels=['src/panel-dedup.js','src/panel-db-cleanup.js','src/panel-search-view.js','src/entry-groups/panel-dialogs.js'];
    let count=0;
    for(const path of panels){
        const src=read(path);assert.match(src,/from ['"][^'"]*scan-scope-picker\.js['"]/);
        assert.match(src,/scopePicker\?\.dispose\(\)/);count+=(src.match(/mountScanScopePicker\(/g)||[]).length;
    }
    assert.equal(count,5);
    assert.match(read(panels[0]),/state\.signal !== signal/);
    assert.match(read(panels[1]),/scanController!==generation/);
    assert.match(read(panels[2]),/activeSignal !== signal/);
    assert.match(read(panels[3]),/bulk\.controller\.signal !== signal/);
});

