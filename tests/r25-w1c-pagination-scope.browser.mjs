import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve, relative, extname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { STYLE_SHEETS, LIQUID_STYLE_SHEETS } from '../src/style-manifest.js';

const require = createRequire(import.meta.url);
const { chromium } = process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = 'http://wbo-r25-w1c.test';
const mime = { '.js':'text/javascript', '.mjs':'text/javascript', '.css':'text/css', '.json':'application/json', '.svg':'image/svg+xml' };
const makeBook = (content, comment='Entry') => ({ entries: { 0: { uid:0, comment, content, key:['key'], depth:4, order:10, disable:false } } });
async function fixture(width, run, {large = false, database = false, scopeGroups = false, delay = 0} = {}) {
    const books = {};
    for (let i=0;i<28;i++) {
        books['Novel '+i+' (1)'] = makeBook('unique '+i);
        books['Novel '+i+' (2)'] = makeBook('unique '+i);
    }
    for (let i=0;i<14;i++) for (const side of ['A','B']) {
        const entries = {};
        for (let j=0;j<5;j++) entries[j] = { uid:j, comment:'Entry '+j, content:'pair '+i+' shared '+(j===4?side:j), key:['key'], order:j*10, disable:false };
        books['Similar '+i+' '+side] = { entries };
    }
    for (let i=0;i<14;i++) {
        books['Variant '+i+' (1)'] = makeBook('old '+i);
        books['Variant '+i+' (2)'] = makeBook('new '+i);
    }
    if (large) for (let i=0;i<4467;i++) books['Large '+String(i).padStart(4,'0')] = makeBook('unique '+i);
    if (database) for (let i=0;i<23;i++) books['Database '+i]=makeBook('memory '+i,'TavernDB-ACU-ReadableDataTable');
    books['Target book'] = makeBook('original', 'Old');
    const names = Object.keys(books);
    const writes = [];
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || process.env.WBO_CHROMIUM, args: ['--no-sandbox','--disable-dev-shm-usage','--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: width<500, hasTouch:width<500 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route(base+'/**', async route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/') return route.fulfill({ contentType:'text/html', body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'+
            [...STYLE_SHEETS,...LIQUID_STYLE_SHEETS].map(s=>'<link rel="stylesheet" href="/'+s+'">').join('')+'<body></body>' });
        if (pathname === '/api/worldinfo/get') {
            const { name } = route.request().postDataJSON();
            if(delay) await new Promise(resolve=>setTimeout(resolve,delay));
            return route.fulfill({ json:books[name] || {}, status:books[name]?200:404 });
        }
        if (pathname === '/api/worldinfo/edit') {
            const { name,data } = route.request().postDataJSON(); books[name]=data; writes.push(name);
            return route.fulfill({ json:{ok:true} });
        }
        if (pathname === '/api/worldinfo/list') return route.fulfill({ json:Object.keys(books).map(file_id=>({file_id})) });
        if (pathname.startsWith('/api/')) return route.fulfill({ json:[] });
        const path=resolve(ROOT,'.'+pathname), rel=relative(ROOT,path);
        if (rel.startsWith('..')||isAbsolute(rel)) return route.abort();
        try { return route.fulfill({ contentType:mime[extname(path)]||'application/octet-stream',body:await readFile(path) }); }
        catch { return route.fulfill({status:404,body:''}); }
    });
    try {
        await page.goto(base);
        await page.evaluate(async ({names,scopeGroups}) => {
            const { normalizeSettings } = await import('/src/core/settings.js');
            const { classifyWorldbooks } = await import('/src/core/classify.js');
            const { bindPanelCallbacks } = await import('/src/panel-window.js');
            const settings=normalizeSettings({ uiStyle:'liquid', pinnedBooks:['Novel 0 (1)'], favoriteEntries:Array.from({length:55},(_,i)=>({id:'f'+i,sourceKind:'worldbook',sourceName:'Original',sourceUid:String(i),title:'Favorite '+i,content:'body '+i,keys:['kw']})) });
            if(scopeGroups){settings.groups=names.map((n,i)=>({id:'scope-'+i,name:'测试组 '+i}));settings.assignments=Object.fromEntries(names.map((n,i)=>[n,'scope-'+i]));}
            window.scopeSaves=0;
            const context={ getWorldInfoNames:()=>names, characters:[], characterId:-1,
                extensionSettings:{worldbook_organizer:settings}, getRequestHeaders:()=>({'Content-Type':'application/json'}), saveSettingsDebounced(){window.scopeSaves++;} };
            window.SillyTavern={getContext:()=>context};
            const classification=classifyWorldbooks({worldNames:names,settings});
            bindPanelCallbacks({getState:()=>({settings,classification,worldNames:names}),onMutation:async()=>{},onRescan:async()=>{}});
            window.w2settings=settings;
        },{names,scopeGroups});
        await run(page,{books,writes});
        assert.deepEqual(errors,[]);
    } finally { await browser.close(); }
}
async function openDedup(page) {
    await page.evaluate(async()=>{
        const { loadWorkbenchStyles }=await import('/src/workbench-styles.js');
        await loadWorkbenchStyles('dedup');
        const { openWorldbookDedupModal }=await import('/src/panel-dedup.js');
        window.handle=openWorldbookDedupModal({stack:true});
        window.handle.modal.querySelector('[data-dedup-start]').click();
    });
    await page.locator('[data-dedup-auto-select]').waitFor({timeout:40000});
}
const scope=(page,key)=>page.locator('[data-wbo-page-scope="'+key+'"]');

async function snapPager(page, key, selector) {
    const host=scope(page,key), button=host.locator('[data-wbo-page-next]');
    await button.waitFor();
    await page.evaluate(sel=>{window.savedTop=document.querySelector(sel);},selector);
    assert.ok(await page.evaluate(()=>Boolean(window.savedTop)),selector);
    const metrics=await host.evaluate(el=>{
        const cap=el.querySelector('.wbo-pagination-capsule');
        const select=cap.querySelector('select'), indicator=cap.querySelector('.wbo-page-indicator');
        const top=cap.querySelector('[data-wbo-scroll-top]'); top.hidden=false;
        const r=cap.getBoundingClientRect(), pr=el.getBoundingClientRect(), cs=getComputedStyle(cap);
        return {height:r.height,width:r.width,overflow:cap.scrollWidth-cap.clientWidth,hostOverflow:Math.max(pr.left-r.left,r.right-pr.right),
            wrap:cs.flexWrap, indicator:getComputedStyle(indicator).whiteSpace, label:indicator.textContent,
            selectWidth:select.getBoundingClientRect().width, minHit:Math.min(...[...cap.querySelectorAll('button,select')].map(x=>x.getBoundingClientRect().height))};
    });
    console.log('R25 pager',key,JSON.stringify(metrics));
    assert.ok(metrics.height<=40 && metrics.overflow<=1 && metrics.hostOverflow<=1 && metrics.minHit>=36,JSON.stringify(metrics));
    assert.equal(metrics.wrap,'nowrap'); assert.equal(metrics.indicator,'nowrap');
    assert.ok(metrics.selectWidth<=96);
    await button.click();
    const identity=await page.evaluate(sel=>window.savedTop===document.querySelector(sel),selector);
    console.log('R25 topbar identity',key,identity);
    if (key.startsWith('dedup-') || key==='organize-pick') assert.equal(identity,true,key);
    await host.locator('[data-wbo-page-prev]').click();
    const size=host.locator('[data-wbo-page-size]'), initialSize=await size.inputValue();
    await size.selectOption(initialSize==='50'?'25':'50');
    const sizeIdentity=await page.evaluate(sel=>window.savedTop===document.querySelector(sel),selector);
    console.log('R25 page size identity',key,sizeIdentity);
    if(key.startsWith('dedup-') || key==='organize-pick')assert.equal(sizeIdentity,true,key);
    await size.selectOption(initialSize);
    return identity && sizeIdentity;
}
for(const width of [320,375]) {
    test('R25 dedup three categories compact pagination and static toolbar '+width,{timeout:90000},async()=>fixture(width,async page=>{
        await openDedup(page);
        for(const category of ['exact','similar','variant']) {
            await page.locator('[data-dedup-cat="'+category+'"]').click();
            await snapPager(page,'dedup-'+category,'.wbo-dedup-seg');
        }
        const sizes=await page.locator('.wbo-dedup-action-row').evaluate(el=>{
            const chip=el.querySelector('.wbo-dedup-skip-chip'), btn=el.querySelector('[data-dedup-start]');
            return [chip.getBoundingClientRect().height,btn.getBoundingClientRect().height,chip.querySelector('input').getBoundingClientRect().height];
        });
        assert.equal(sizes[0],sizes[1]);assert.equal(sizes[2],14);
    }));
}
test('R25 six remaining real consumers, narrow long count and toolbar identity',{timeout:120000},async()=>fixture(375,async page=>{
    const close=()=>page.locator('.wbo-modal-close').last().click();
    await page.evaluate(async()=>{const {createManagerDialogs}=await import('/src/panel-manager-dialogs.js');createManagerDialogs({}, {_batchSelected:new Set(),closeFloatingGroupManager(){}}).openCreateOrRenameGroupModal(null);});
    await snapPager(page,'group-pick','#wbo-gp-pills');await close();
    await page.evaluate(async()=>{const {openGlobalCombosModal}=await import('/src/panel-quick-view.js');openGlobalCombosModal({initialMode:'create'});});
    await snapPager(page,'combo-pick','#wbo-cmb-pill-rows');await close();
    await page.evaluate(async()=>{const {openAiOrganizeModal}=await import('/src/panel-organize.js');openAiOrganizeModal({initialTab:'organize'});});
    await snapPager(page,'organize-pick','#wbo-ai-book-tabs');await close();
    await page.evaluate(async()=>{const {openFavoriteLibraryModal}=await import('/src/panel-favorite-library.js');await openFavoriteLibraryModal();});
    await snapPager(page,'favorite-library','[data-fav-lib-search]');await close();
    await page.evaluate(async()=>{const {openStitchAiModal}=await import('/src/panel-stitch-ai.js');const items=Array.from({length:4467},(_,i)=>({uid:String(i),title:'Entry '+i,content:'body '+i,key:[],disabled:false}));openStitchAiModal({initialTab:'cot',getSettings:()=>window.w2settings,getSidesState:()=>({left:{name:'Source',kind:'worldbook',items},right:{name:'Dest',kind:'worldbook',items:[]}}),saveSettings(){},onApplyActions(){throw Error('must not apply');}});});
    await snapPager(page,'stai-cand','[data-stai-cand-clear]');await close();
    await page.evaluate(async()=>{const {openDatabaseCleanupModal}=await import('/src/panel-db-cleanup.js');await openDatabaseCleanupModal();});
    await snapPager(page,'db-books','[data-db-cleanup-scope]');
},{large:true,database:true}));

async function exerciseScope(page, key, parent, {close=true}={}) {
    const mode=parent.locator('[data-scan-mode]'), trigger=parent.locator('[data-scan-groups]');
    const portal=page.locator('[data-scan-scope-portal="'+key+'"]');
    await mode.waitFor();
    await parent.evaluate(el=>{window.scopeBar=el.querySelector('[data-wbo-scan-scope]');window.preSaves=window.scopeSaves;});
    await mode.selectOption('include');
    await portal.waitFor();
    assert.equal(await portal.evaluate(el=>el.parentElement===document.body || el.parentElement.matches('dialog[open]')),true);
    const boxes=portal.locator('input[type=checkbox]');
    assert.ok(await boxes.count()>=3);
    for(let i=0;i<3;i++)await boxes.nth(i).check();
    await boxes.nth(1).uncheck(); await boxes.nth(1).check();
    assert.equal(await portal.count(),1);
    assert.equal(await page.evaluate(()=>window.scopeSaves-window.preSaves),0);
    await portal.locator('[data-scan-done]').click();
    assert.equal(await portal.count(),0);
    assert.equal(await page.evaluate(key=>window.w2settings.scanScopes[key].groupIds.length,key),3);
    assert.equal(await page.evaluate(()=>window.scopeBar.isConnected),true);
    assert.equal(await page.evaluate(()=>window.scopeSaves-window.preSaves),1);
    await trigger.click();
    await portal.locator('[data-scan-clear]').click();
    await page.keyboard.press('Escape');
    assert.equal(await portal.count(),0);
    assert.equal(await page.evaluate(key=>window.w2settings.scanScopes[key].groupIds.length,key),3);
    await trigger.click();await portal.locator('[data-scan-clear]').click();
    const point=await parent.evaluate(el=>{const r=el.getBoundingClientRect(),portal=document.querySelector('[data-scan-scope-portal]');for(const y of [r.bottom-20,r.top+20,r.top+r.height/2])for(const x of [r.left+8,r.right-8,r.left+r.width/2]){const hit=document.elementFromPoint(x,y);if(hit&&el.contains(hit)&&!portal.contains(hit)&&!hit.closest('button,input,select,label'))return {x,y};}return null;});
    assert.ok(point,'outside hit must remain reachable'); await page.mouse.click(point.x,point.y);
    assert.equal(await portal.count(),0);
    assert.equal(await page.evaluate(key=>window.w2settings.scanScopes[key].groupIds.length,key),0);
    assert.equal(await page.evaluate(()=>window.scopeSaves-window.preSaves),2);
    await trigger.click();
    if(close){await parent.locator('.wbo-modal-close').click();assert.equal(await portal.count(),0);}
}
test('R25 real scope picker in dedup, cleanup, database grouping and search; stale scans cannot repaint',{timeout:90000},async()=>fixture(390,async page=>{
    await page.evaluate(async()=>{const {loadWorkbenchStyles}=await import('/src/workbench-styles.js');await loadWorkbenchStyles('dedup');const {openWorldbookDedupModal}=await import('/src/panel-dedup.js');window.handle=openWorldbookDedupModal({stack:true});window.handle.modal.querySelector('[data-dedup-start]').click();});
    await exerciseScope(page,'dedup',page.locator('.wbo-dedup-modal'));
    await page.evaluate(async()=>{const {openDatabaseCleanupModal}=await import('/src/panel-db-cleanup.js');void openDatabaseCleanupModal();});
    await exerciseScope(page,'cleanup',page.locator('.wbo-db-cleanup-modal'));
    await page.evaluate(async()=>{const {openDatabaseGroupingModal}=await import('/src/panel-db-cleanup.js');void openDatabaseGroupingModal();});
    await exerciseScope(page,'databaseGrouping',page.locator('.wbo-db-grouping-modal'));
    await page.evaluate(async()=>{const {openEntrySearchModal}=await import('/src/panel-search-view.js');openEntrySearchModal('unique');});
    await page.locator('#wbo-es-run-btn').click();
    await exerciseScope(page,'search',page.locator('.wbo-modal').filter({has:page.locator('#wbo-es-scope-picker')}),{close:false});
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#wbo-es-results').evaluate(el=>el.childElementCount),0);
    await page.locator('.wbo-modal-close').last().click();
    assert.equal(await page.locator('[data-scan-scope-portal]').count(),0);
},{database:true,scopeGroups:true,delay:45}));
test('R25 shared scope picker cap, search, disabled/owner abort, missing groups and literal labels',{timeout:30000},async()=>fixture(375,async page=>{
    await page.evaluate(async()=>{
        const {mountScanScopePicker}=await import('/src/scan-scope-picker.js');
        const root=document.createElement('div');root.className='wbo-modal';root.id='scope-fixture';document.body.append(root);
        const groups=Array.from({length:132},(_,i)=>({id:'g'+i,name:i===0?'<img src=x>': 'Group '+i,books:[{realName:'B'+i}]}));
        window.owner=new AbortController();
        window.picker=mountScanScopePicker(root,{key:'bulkGrouping',scope:{mode:'include',groupIds:['missing']},classification:{orderedSections:groups},ownerSignal:window.owner.signal,onChange(){window.changeCount=(window.changeCount||0)+1;}});
    });
    const root=page.locator('#scope-fixture'),portal=page.locator('[data-scan-scope-portal]');
    await root.locator('[data-scan-groups]').click();
    assert.equal(await portal.locator('img').count(),0);
    await portal.locator('[data-scan-group-search]').fill('Group 12');
    assert.ok(await portal.locator('input[type=checkbox]').count()<132);
    await portal.locator('[data-scan-group-search]').fill('');
    await portal.locator('[data-scan-clear]').click();
    await portal.locator('[data-scan-select-all]').click();
    assert.equal(await portal.locator('input:checked').count(),128);
    assert.equal(await portal.locator('input[type=checkbox]:disabled').count(),5);
    await portal.locator('[data-scan-done]').click();
    assert.equal(await page.evaluate(()=>window.picker.read().groupIds.length),128);
    assert.equal(await page.evaluate(()=>window.changeCount),1);
    await root.locator('[data-scan-groups]').click();
    await page.evaluate(()=>window.picker.setDisabled(true));
    assert.equal(await portal.count(),0);
    await page.evaluate(()=>window.picker.setDisabled(false));
    await root.locator('[data-scan-groups]').click();
    await page.evaluate(()=>window.owner.abort());
    assert.equal(await portal.count(),0);
    assert.equal(await root.locator('[data-wbo-scan-scope]').count(),0);
}));

test('R25 real bulk grouping scope: preserve picker while invalidating old generation',{timeout:60000},async()=>{
    const {pathToFileURL}=await import('node:url');
    const suite=process.env.WBO_E2E_SUITE;
    assert.ok(suite,'external WBO regression suite is required');
    const load=name=>import(pathToFileURL(resolve(suite,'lib',name)).href);
    const {createMockStServer}=await load('mock-server.mjs');
    const {launchEdgeCdp,VIEWPORTS}=await load('cdp.mjs');
    const {resetAndBoot,waitForCondition}=await load('assert-helpers.mjs');
    const {createDefaultSeed,makeBook,makeEntry}=await import('./entry-groups-fixtures.mjs');
    const server=createMockStServer();const url=await server.start();let cdp;
    const names=Array.from({length:12},(_,i)=>'Group book '+i);
    const worldbooks=Object.fromEntries(names.map(n=>[n,makeBook([0,1,2,3].map(uid=>makeEntry(uid,{comment:'【背景】资料'+uid,displayIndex:uid})))]));
    try{
        cdp=await launchEdgeCdp();
        await resetAndBoot(cdp,url,{viewport:VIEWPORTS.mobile,seed:createDefaultSeed({characters:[],selected_world_info:[],worldbooks,
            pluginSettings:{autoScanNewCharacters:false,groups:names.map((n,i)=>({id:'grp-'+i,name:'组 '+i})),assignments:Object.fromEntries(names.map((n,i)=>[n,'grp-'+i]))},
            extraPluginSettingsKey:{worldbook_entry_groups:{books:{}}}})});
        await cdp.evalFn(n=>window.dispatchEvent(new CustomEvent('weg:open-panel',{detail:{worldName:n}})),names[0]);
        await waitForCondition(cdp,()=>!!document.querySelector('#weg-body .weg-entry-row'));
        await cdp.clickSelector('#weg-btn-auto-detect');
        await waitForCondition(cdp,()=>!!document.querySelector('[data-weg-scan-scope] [data-scan-mode]'));
        await cdp.evalFn(()=>{
            const original=window.fetch;
            window.fetch=(input,opts)=>input==='/api/worldinfo/get'&&opts?.signal?new Promise(resolve=>setTimeout(()=>resolve(original(input,opts)),300)):original(input,opts);
        });
        await cdp.clickSelector('#weg-detect-scan-all');
        await waitForCondition(cdp,()=>!!document.querySelector('#weg-detect-progress'));
        await cdp.evalFn(()=>{
            window.savedScope=document.querySelector('[data-weg-scan-scope] [data-wbo-scan-scope]');
            const mode=window.savedScope.querySelector('[data-scan-mode]');
            mode.value='include';mode.dispatchEvent(new Event('change',{bubbles:true}));
        });
        await waitForCondition(cdp,()=>!!document.querySelector('[data-scan-scope-portal="bulkGrouping"]'));
        assert.equal(await cdp.evalFn(()=>{const eligible=Array.from(document.querySelectorAll('[data-scan-scope-portal] input[type=checkbox]')).filter(el=>el.value.startsWith('grp-')).slice(0,3);eligible.forEach(el=>el.click());return eligible.length;}),3);
        await cdp.clickSelector('[data-scan-done]');
        await cdp.evalFn(()=>new Promise(resolve=>setTimeout(resolve,500)));
        assert.equal(await cdp.evalFn(()=>window.savedScope.isConnected),true);
        assert.equal(await cdp.evalFn(()=>!!document.querySelector('.weg-detect-results')),false);
        assert.equal(await cdp.evalFn(()=>document.querySelector('#weg-detect-apply-btn').disabled),true);
        assert.equal(await cdp.evalFn(()=>document.querySelectorAll('[data-scan-scope-portal]').length),0);
        await cdp.clickSelector('#weg-detect-scan-all');
        await waitForCondition(cdp,()=>!!document.querySelector('#weg-detect-progress'));
        await cdp.clickSelector('[data-weg-scan-scope] [data-scan-groups]');
        await waitForCondition(cdp,()=>!!document.querySelector('.weg-detect-results'));
        assert.equal(await cdp.evalFn(()=>window.savedScope.isConnected && !!document.querySelector('[data-scan-scope-portal]')),true,'scan completion must not destroy an open draft');
        await cdp.evalFn(()=>document.querySelector('[data-weg-sub-close]').click());
        await waitForCondition(cdp,()=>!document.querySelector('[data-scan-scope-portal]'));
        assert.deepEqual(cdp.getErrors().runtimeErrors,[]);
    }finally{await cdp?.close();await server.stop();}
});
