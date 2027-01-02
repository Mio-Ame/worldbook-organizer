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
const base = 'http://wbo-r24-w2c.test';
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
            const settings=normalizeSettings({ uiStyle:'liquid', pinnedBooks:['Novel 0 (1)'], favoriteEntries:[{ id:'f1', sourceKind:'worldbook',sourceName:'Original',sourceUid:'0',title:'New favorite',content:'new body',keys:['kw'] }] });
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
for(const width of [390,1280]) {
    test('R24 W2-C '+width+': real dedup page and footer, global keyed selection, cancel, visibility, combo pages', {timeout:90000}, async()=>fixture(width,async page=>{
        await openDedup(page);
        const root=page.locator('.wbo-dedup-modal');
        assert.equal(await root.locator('.wbo-dedup-card').count(),10);
        const cardStyle=await root.locator('.wbo-dedup-card').first().evaluate(el=>({
            shadow:getComputedStyle(el).boxShadow,
            head:getComputedStyle(el.querySelector('.wbo-dedup-card-head')).backgroundColor,
            badges:[...el.querySelectorAll('.wbo-dedup-book-badges .wbo-stitch-badge')].map(b=>({width:parseFloat(getComputedStyle(b).borderTopWidth),radius:parseFloat(getComputedStyle(b).borderRadius)}))
        }));
        assert.equal(cardStyle.shadow,'none');
        assert.equal(cardStyle.head,'rgba(0, 0, 0, 0)');
        assert.ok(cardStyle.badges.length && cardStyle.badges.every(b=>b.width>=1 && b.radius>=10));
        const body = root.locator('.wbo-dedup-body');
        const height=await body.evaluate(el=>el.clientHeight);
        assert.equal(await root.locator('.wbo-dedup-footer-slot').evaluate(el=>el.getBoundingClientRect().height),0);
        const first=root.locator('[data-dedup-del-check]').first();
        const firstName=await first.getAttribute('value');
        await first.check();
        assert.equal(await root.locator('[data-dedup-selected-count]').textContent(),'1');
        assert.ok(await root.locator('.wbo-dedup-footer-slot').evaluate(el=>el.getBoundingClientRect().height)>0);
        assert.equal(await root.locator('.wbo-dedup-footer').evaluate(el=>getComputedStyle(el).borderTopWidth),'0px');
        await scope(page,'dedup-exact').locator('[data-wbo-page-next]').click();
        assert.equal(await root.locator('[data-dedup-del-check]').evaluateAll((els,name)=>els.some(el=>el.value===name),firstName),false);
        await root.locator('[data-dedup-del-check]').first().check();
        assert.equal(await root.locator('[data-dedup-selected-count]').textContent(),'2');
        await scope(page,'dedup-exact').locator('[data-wbo-page-prev]').click();
        assert.equal(await root.locator('[data-dedup-del-check]').evaluateAll((els,name)=>els.find(el=>el.value===name)?.checked,firstName),true);
        await root.locator('[data-dedup-exec-del]').click();
        const confirm=page.locator('.wbo-dedup-delete-confirm-modal');
        await confirm.waitFor();
        await confirm.locator('.wbo-modal-close').click();
        assert.equal(await root.locator('[data-dedup-selected-count]').textContent(),'2');
        await root.locator('[data-dedup-clear-del]').click();
        assert.equal(await root.locator('.wbo-dedup-footer-slot').evaluate(el=>el.getBoundingClientRect().height),0);
        assert.ok(Math.abs(await body.evaluate(el=>el.clientHeight)-height)<=2);
        await root.locator('[data-dedup-cat="variant"]').click();
        assert.equal(await root.locator('.wbo-dedup-card').count(),10);
        await scope(page,'dedup-variant').locator('[data-wbo-page-next]').click();
        assert.ok(await root.locator('.wbo-dedup-card').count()>0);
        await root.locator('[data-dedup-cat="similar"]').click();
        assert.equal(await root.locator('.wbo-dedup-card').count(),10);
        await scope(page,'dedup-similar').locator('[data-wbo-page-next]').click();
        assert.ok(await root.locator('.wbo-dedup-card').count()>0);
        await root.locator('[data-dedup-cat="exact"]').click();
        await page.evaluate(()=>{ document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('pageshow')); });
        assert.ok(await root.locator('.wbo-dedup-card').count()<=10);
        await root.locator('[data-dedup-close]').click();
        await page.evaluate(async()=>{
            const { openGlobalCombosModal }=await import('/src/panel-quick-view.js');
            openGlobalCombosModal({initialMode:'create'});
        });
        const list=page.locator('#wbo-cmb-pick-list');
        await list.waitFor();
        const firstCheck=list.locator('.wbo-cmb-book-check').first();
        await firstCheck.check();
        const firstBook=await firstCheck.getAttribute('value');
        assert.ok(await list.locator('.wbo-cmb-book-check').count()<=25);
        await scope(page,'combo-pick').locator('[data-wbo-page-next]').click();
        await list.locator('.wbo-cmb-book-check').first().check();
        assert.match(await page.locator('#wbo-cmb-picked-badge').textContent(),/2/);
        await scope(page,'combo-pick').locator('[data-wbo-page-prev]').click();
        assert.equal(await list.locator('.wbo-cmb-book-check').evaluateAll((els,name)=>els.find(el=>el.value===name)?.checked,firstBook),true);
        await page.locator('#wbo-cmb-clear-pick-btn').click();
        assert.match(await page.locator('#wbo-cmb-picked-badge').textContent(),/0/);
    }));
}
test('R24 W2-C real favorites: confirmation cancellation, stale revision zero writes, safe retry and precise undo',{timeout:60000},async()=>fixture(390,async(page,{books,writes})=>{
    await page.evaluate(async()=>{ const {openFavoriteLibraryModal}=await import('/src/panel-favorite-library.js');await openFavoriteLibraryModal(); });
    const modal=page.locator('.wbo-modal').filter({has:page.locator('[data-fav-lib-list]')});
    await modal.locator('[data-epc-action="write"]').waitFor();
    const label=modal.locator('.wbo-fav-lib-target-label > span');
    assert.ok(await label.evaluate(el=>{const st=getComputedStyle(el);return st.whiteSpace==='nowrap' && el.scrollWidth<=el.clientWidth+1;}));
    await modal.locator('[data-epc-toggle]').first().click();
    await modal.locator('[data-epc-text]').first().waitFor();
    await modal.locator('[data-epc-fullscreen]').first().click();
    const readOnly=page.locator('.wbo-fullscreen-editor-modal [data-fse-textarea]');
    await readOnly.waitFor();
    assert.equal(await readOnly.getAttribute('readonly'),'');
    await page.locator('.wbo-fullscreen-editor-modal [data-fse-close]').click();
    const select=modal.locator('[data-fav-lib-target-book]');
    await select.evaluate(el=>{el.value='Target book';el.dispatchEvent(new Event('change',{bubbles:true}));});
    const button=modal.locator('[data-epc-action="write"]').first();
    await button.click();
    await page.locator('[data-wbo-confirm-cancel]').click();
    assert.equal(writes.filter(n=>n==='Target book').length,0);
    await button.click();
    await page.locator('[data-wbo-confirm-ok]').waitFor();
    books['Target book'].entries[0].content='updated';
    await page.locator('[data-wbo-confirm-ok]').click();
    await page.waitForFunction(()=>!document.querySelector('[data-epc-action="write"]').disabled);
    assert.equal(writes.filter(n=>n==='Target book').length,0);
    await button.click();
    await page.locator('[data-wbo-confirm-ok]').click();
    await page.locator('.wbo-undo-banner-btn').waitFor();
    assert.equal(Object.keys(books['Target book'].entries).length,2);
    await page.locator('.wbo-undo-banner-btn').click();
    await page.waitForTimeout(150);
    assert.deepEqual(Object.keys(books['Target book'].entries),['0']);
    assert.equal(books['Target book'].entries[0].content,'updated');
}));

test('R24 W2-C real 4467-name group/organize list and 4467-entry AI picker stay bounded across pages and selection', {timeout:90000}, async()=>fixture(390,async page=>{
    await page.evaluate(async()=>{
        const {createManagerDialogs}=await import('/src/panel-manager-dialogs.js');
        createManagerDialogs({}, {_batchSelected:new Set(),closeFloatingGroupManager(){}}).openCreateOrRenameGroupModal(null);
    });
    const gp=page.locator('#wbo-group-pick-list');
    await gp.waitFor();
    assert.ok(await gp.locator('.wbo-group-pick-check').count()<=25);
    const first=gp.locator('.wbo-group-pick-check').first(), name=await first.getAttribute('value');
    await first.check();
    await scope(page,'group-pick').locator('[data-wbo-page-next]').click();
    await gp.locator('.wbo-group-pick-check').first().check();
    assert.match(await page.locator('#wbo-gp-picked-badge').textContent(),/2/);
    await scope(page,'group-pick').locator('[data-wbo-page-prev]').click();
    assert.equal(await gp.locator('.wbo-group-pick-check').evaluateAll((els,name)=>els.find(el=>el.value===name)?.checked,name),true);
    await page.locator('.wbo-modal-close').last().click();
    await page.evaluate(async()=>{const {openAiOrganizeModal}=await import('/src/panel-organize.js');openAiOrganizeModal({initialTab:'organize'});});
    const ai=page.locator('#wbo-ai-book-list');
    await ai.waitFor();
    await ai.locator('.wbo-ai-book-check').first().waitFor();
    assert.ok(await ai.locator('.wbo-ai-book-check').count()<=25);
    await page.locator('#wbo-pick-none').click();
    const aiFirst=ai.locator('.wbo-ai-book-check').first(), aiName=await aiFirst.getAttribute('value');
    await aiFirst.check();
    await scope(page,'organize-pick').locator('[data-wbo-page-next]').click();
    await ai.locator('.wbo-ai-book-check').first().check();
    await scope(page,'organize-pick').locator('[data-wbo-page-prev]').click();
    assert.equal(await ai.locator('.wbo-ai-book-check').evaluateAll((els,name)=>els.find(el=>el.value===name)?.checked,aiName),true);
    await page.locator('.wbo-modal-close').last().click();
    await page.evaluate(async()=>{
        const {openStitchAiModal}=await import('/src/panel-stitch-ai.js');
        const items=Array.from({length:4467},(_,i)=>({uid:String(i),title:'Entry '+i,content:'body '+i,key:[],disabled:false}));
        openStitchAiModal({initialTab:'cot',getSettings:()=>window.w2settings,
            getSidesState:()=>({left:{name:'Source',kind:'worldbook',items},right:{name:'Dest',kind:'worldbook',items:[]}}),
            saveSettings(){},onApplyActions(){throw Error('must not apply');}});
    });
    const cand=page.locator('[data-stai-cand-list]');
    await cand.waitFor();
    assert.equal(await cand.locator('[data-stai-cand-check]').count(),25);
    const firstUid=await cand.locator('[data-stai-cand-check]').first().getAttribute('data-stai-cand-check');
    await cand.locator('[data-stai-cand-check]').first().check();
    await scope(page,'stai-cand').locator('[data-wbo-page-next]').click();
    await cand.locator('[data-stai-cand-check]').first().check();
    assert.match(await page.locator('[data-stai-cand-clear]').textContent(),/2/);
    await scope(page,'stai-cand').locator('[data-wbo-page-prev]').click();
    assert.equal(await cand.locator('[data-stai-cand-check]').evaluateAll((els,uid)=>els.find(el=>el.getAttribute('data-stai-cand-check')===uid)?.checked,firstUid),true);
    await page.locator('[data-stai-cand-clear]').click();
    assert.match(await page.locator('[data-stai-cand-clear]').textContent(),/0/);
}, {large:true}));

test('R24 W2-C database cleanup uses full model selection across pages, cancelling never writes',{timeout:60000},async()=>fixture(390,async(page,{writes})=>{
    await page.evaluate(async()=>{const {openDatabaseCleanupModal}=await import('/src/panel-db-cleanup.js');await openDatabaseCleanupModal();});
    const result=page.locator('[data-db-cleanup-results]');
    await result.locator('[data-db-cleanup-book-check]').first().waitFor();
    const apply=page.locator('[data-db-cleanup-apply]');
    for (let n=0;n<3;n++) {
        assert.ok(await result.locator('[data-db-cleanup-book-check]').count()<=10);
        await result.locator('[data-db-cleanup-book-check]').evaluateAll(boxes=>boxes.forEach(box=>{if(box.checked)box.click();}));
        assert.equal(await apply.isEnabled(),n<2);
        if (n<2) await scope(page,'db-books').locator('[data-wbo-page-next]').click();
    }
    await scope(page,'db-books').locator('[data-wbo-page-prev]').click();
    assert.equal(await result.locator('[data-db-cleanup-book-check]:checked').count(),0);
    await result.locator('[data-db-cleanup-book-check]').first().check();
    assert.equal(await apply.isEnabled(),true);
    assert.deepEqual(writes,[]);
    await page.locator('.wbo-db-cleanup-modal .wbo-modal-close').click();
    assert.deepEqual(writes,[]);
},{database:true}));
