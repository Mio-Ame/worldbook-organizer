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
async function fixture(width, run, {large = false, database = false} = {}) {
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
        await page.evaluate(async names => {
            const { normalizeSettings } = await import('/src/core/settings.js');
            const { classifyWorldbooks } = await import('/src/core/classify.js');
            const { bindPanelCallbacks } = await import('/src/panel-window.js');
            const settings=normalizeSettings({ uiStyle:'liquid', pinnedBooks:['Novel 0 (1)'], favoriteEntries:Array.from({length:55},(_,i)=>({id:'f'+i,sourceKind:'worldbook',sourceName:'Original',sourceUid:String(i),title:'Favorite '+i,content:'body '+i,keys:['kw']})) });
            const context={ getWorldInfoNames:()=>names, characters:[], characterId:-1,
                extensionSettings:{worldbook_organizer:settings}, getRequestHeaders:()=>({'Content-Type':'application/json'}), saveSettingsDebounced(){} };
            window.SillyTavern={getContext:()=>context};
            const classification=classifyWorldbooks({worldNames:names,settings});
            bindPanelCallbacks({getState:()=>({settings,classification,worldNames:names}),onMutation:async()=>{},onRescan:async()=>{}});
            window.w2settings=settings;
        },names);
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
    return identity;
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
    await snapPager(page,'group-pick','#wbo-group-pick-list');await close();
    await page.evaluate(async()=>{const {openGlobalCombosModal}=await import('/src/panel-quick-view.js');openGlobalCombosModal({initialMode:'create'});});
    await snapPager(page,'combo-pick','#wbo-cmb-pick-list');await close();
    await page.evaluate(async()=>{const {openAiOrganizeModal}=await import('/src/panel-organize.js');openAiOrganizeModal({initialTab:'organize'});});
    await snapPager(page,'organize-pick','#wbo-ai-book-list');await close();
    await page.evaluate(async()=>{const {openFavoriteLibraryModal}=await import('/src/panel-favorite-library.js');await openFavoriteLibraryModal();});
    await snapPager(page,'favorite-library','[data-fav-lib-search]');await close();
    await page.evaluate(async()=>{const {openStitchAiModal}=await import('/src/panel-stitch-ai.js');const items=Array.from({length:4467},(_,i)=>({uid:String(i),title:'Entry '+i,content:'body '+i,key:[],disabled:false}));openStitchAiModal({initialTab:'cot',getSettings:()=>window.w2settings,getSidesState:()=>({left:{name:'Source',kind:'worldbook',items},right:{name:'Dest',kind:'worldbook',items:[]}}),saveSettings(){},onApplyActions(){throw Error('must not apply');}});});
    await snapPager(page,'stai-cand','[data-stai-cand-clear]');await close();
    await page.evaluate(async()=>{const {openDatabaseCleanupModal}=await import('/src/panel-db-cleanup.js');await openDatabaseCleanupModal();});
    await snapPager(page,'db-books','[data-db-cleanup-scope]');
},{large:true,database:true}));
