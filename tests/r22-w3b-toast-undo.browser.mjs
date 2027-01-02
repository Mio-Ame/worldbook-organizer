// Chromium acceptance: real dialog top layer, singleton Undo and real combo UI.
// The visualViewport keyboard fixture is synthetic; physical WKWebView is not claimed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const { chromium } = process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
test.after(() => browser.close());

async function fixture(t) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    t.after(() => context.close());
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'fixture.local') return route.abort();
        if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles/10-base-window.css"><div id="chat"></div><div id="WorldInfo"></div><dialog id="real"><button id="inside">inside</button></dialog><dialog id="hidden" open hidden style="display:none">hidden</dialog>`});
        if (!/^\/(src|styles)\/[\w./-]+\.(css|js)$/.test(url.pathname)) return route.abort();
        try { return route.fulfill({body: await readFile(new URL('..'+url.pathname, import.meta.url)), contentType: url.pathname.endsWith('.css')?'text/css':'text/javascript'}); }
        catch { return route.abort(); }
    });
    await page.goto('http://fixture.local/');
    await page.evaluate(async () => {
        window.host = await import('/src/host.js');
        window.panel = await import('/src/panel-window.js');
        window.primitives = await import('/src/interaction-primitives.js');
        window.legacy = 0;
        window.toastr = Object.fromEntries(['success','info','warning','error'].map(x => [x,()=>window.legacy++]));
    });
    return {page,errors};
}
test('visible native dialog, literal XSS text, dedup, keyboard shift and singleton undo priority', async t => {
    const {page, errors} = await fixture(t);
    await page.evaluate(() => {
        const viewport = new EventTarget();
        Object.assign(viewport,{width:390,height:500,offsetTop:0,offsetLeft:0});
        window.viewportFixture=viewport;
        window.listenerCounts={resize:0,scroll:0};
        const add=viewport.addEventListener.bind(viewport), remove=viewport.removeEventListener.bind(viewport);
        viewport.addEventListener=(type,...args)=>{listenerCounts[type]++;add(type,...args);};
        viewport.removeEventListener=(type,...args)=>{listenerCounts[type]--;remove(type,...args);};
        Object.defineProperty(window,'visualViewport',{configurable:true,value:viewport});
        document.getElementById('real').showModal();
        host.showToast('success','普通通知');
    });
    assert.equal(await page.locator('#real .wbo-chrono-toast').count(),1);
    assert.equal(await page.locator('#hidden .wbo-chrono-toast').count(),0);
    const toast = page.locator('.wbo-chrono-toast');
    assert.ok((await toast.boundingBox()).y < 500);
    await page.evaluate(() => {
        window.originalToast=document.querySelector('.wbo-chrono-toast');
        host.showToast('success','普通通知');
    });
    assert.equal(await page.evaluate(()=>originalToast===document.querySelector('.wbo-chrono-toast')),true);
    await page.evaluate(() => {
        window.undoCalls=0;
        panel.showUndoBanner({message:'撤销一次',durationMs:0,onUndo:()=>undoCalls++});
        host.showToast('success','被排队');
        host.showToast('error','<img src=x onerror=alert(1)>');
    });
    assert.equal(await page.locator('.wbo-chrono-toast').count(),0);
    assert.equal(await page.locator('#real .wbo-undo-banner').count(),1);
    assert.deepEqual(await page.evaluate(()=>listenerCounts),{resize:1,scroll:1});
    await page.evaluate(()=>{viewportFixture.height=430;viewportFixture.dispatchEvent(new Event('resize'));});
    assert.ok((await page.locator('.wbo-undo-banner').boundingBox()).y < 430);
    await page.locator('.wbo-undo-banner-btn').click();
    assert.equal(await page.evaluate(()=>undoCalls),1);
    assert.equal(await toast.textContent(),'<img src=x onerror=alert(1)>');
    assert.equal(await toast.locator('img').count(),0);
    assert.equal(await toast.getAttribute('aria-live'),'assertive');
    assert.equal(await page.evaluate(()=>legacy),0);
    await page.evaluate(()=>primitives.dismissChronoToast());
    assert.deepEqual(await page.evaluate(()=>listenerCounts),{resize:0,scroll:0});
    assert.deepEqual(errors,[]);
});
test('real combination delete directly, undo restores just that ID and refuses a recreated ID', async t => {
    const {page, errors} = await fixture(t);
    await page.evaluate(async()=>{
        const {normalizeSettings,classifyWorldbooks}=await import('/src/core.js');
        const {openGlobalCombosModal}=await import('/src/panel-quick-view.js');
        const names=['Alpha','Beta'];
        const settings=normalizeSettings({globalPresets:[
            {id:'a',name:'组合甲',books:['Alpha'],createdAt:1,updatedAt:1},
            {id:'b',name:'组合乙',books:['Beta'],createdAt:2,updatedAt:2},
        ]});
        window.settingsFixture=settings;
        window.saves=0;
        window.SillyTavern={getContext:()=>({extensionSettings:{worldbook_organizer:settings},getWorldInfoNames:()=>names,world_names:names,characters:[],saveSettingsDebounced(){}})};
        panel.bindPanelCallbacks({getState:()=>({settings,classification:classifyWorldbooks({worldNames:names,settings,bindingMap:new Map()})}),onMutation:async()=>{saves++;}});
        openGlobalCombosModal();
    });
    const deleteA=page.locator('[data-cmb-act="delete"][data-cmb-id="a"]');
    await deleteA.click();
    await page.locator('.wbo-undo-banner').waitFor();
    assert.deepEqual(await page.evaluate(()=>settingsFixture.globalPresets.map(x=>x.id)),['b']);
    assert.equal(await page.locator('.wbo-confirm-modal').count(),0);
    await page.evaluate(()=>{settingsFixture.globalPresets[0].name='更新乙';});
    await page.locator('.wbo-undo-banner-btn').click();
    await deleteA.waitFor();
    assert.deepEqual(await page.evaluate(()=>settingsFixture.globalPresets.map(x=>[x.id,x.name])),[['a','组合甲'],['b','更新乙']]);
    await deleteA.click();
    await page.locator('.wbo-undo-banner').waitFor();
    await page.evaluate(()=>settingsFixture.globalPresets.push({id:'a',name:'新甲',books:['Beta'],updatedAt:99}));
    await page.locator('.wbo-undo-banner-btn').click();
    await page.locator('.wbo-chrono-toast').waitFor();
    assert.deepEqual(await page.evaluate(()=>settingsFixture.globalPresets.map(x=>[x.id,x.name])),[['b','更新乙'],['a','新甲']]);
    assert.equal(await page.evaluate(()=>saves),3);
    assert.deepEqual(errors,[]);
});
test('real host extra binding preserves order, rejects stale versions and keeps orphan guard', async t => {
    const {page,errors}=await fixture(t);
    await page.route('**/scripts/world-info.js', route=>route.fulfill({contentType:'text/javascript',body:`export const world_names=['Main','A','B','C','Orphan'];export const world_info={charLore:[{name:'hero',extraBooks:['A','B','C']},{name:'gone',extraBooks:['Orphan']}]};`}));
    await page.route('**/api/worldinfo/list',route=>route.fulfill({json:['Main','A','B','C','Orphan'].map(file_id=>({file_id}))}));
    await page.route('**/api/characters/get',route=>route.fulfill({json:{avatar:'hero.png',data:{extensions:{world:'Main'}}}}));
    const result=await page.evaluate(async()=>{
        let saves=0;
        window.SillyTavern={getContext:()=>({characters:[{avatar:'hero.png',shallow:true}],getWorldInfoNames:()=>['Main','A','B','C','Orphan'],saveSettingsDebounced:()=>saves++})};
        const {world_info}=await import('/scripts/world-info.js');
        const removed=await host.unbindExtraWorldbookFromChar('hero.png','B',{exactCharLoreName:'hero',captureUndo:true,requireUndo:true});
        const after=[...world_info.charLore[0].extraBooks];
        world_info.charLore[0].extraBooks=['C','A'];
        const stale=await host.restoreUnboundCharacterWorldbook(removed.undoBinding,{});
        const staleOrder=[...world_info.charLore[0].extraBooks];
        world_info.charLore[0].extraBooks=after;
        const undone=await host.restoreUnboundCharacterWorldbook(removed.undoBinding,{});
        const restored=[...world_info.charLore[0].extraBooks];
        const refused=await host.unbindExtraWorldbookFromChar('gone','Orphan',{exactCharLoreName:'gone',requireUndo:true});
        const guarded=await host.unbindExtraWorldbookFromChar('hero','B',{exactCharLoreName:'hero',requireOrphan:true});
        return {removed,after,stale,staleOrder,undone,restored,refused,guarded,orphan:[...world_info.charLore[1].extraBooks],saves};
    });
    assert.equal(result.removed.ok,true);
    assert.ok(result.removed.undoBinding);
    assert.deepEqual(result.after,['A','C']);
    assert.equal(result.stale.stale,true);
    assert.deepEqual(result.staleOrder,['C','A']);
    assert.equal(result.undone.ok,true);
    assert.deepEqual(result.restored,['A','B','C']);
    assert.equal(result.refused.ok,false);
    assert.equal(result.guarded.stale,true);
    assert.deepEqual(result.orphan,['Orphan']);
    assert.equal(result.saves,2);
    assert.deepEqual(errors,[]);
});

test('default undo expires after five seconds and replacement owns its full interval', async t => {
    const { page, errors } = await fixture(t);
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
    await page.evaluate(() => panel.showUndoBanner({ message: 'first' }));
    await page.clock.runFor(3000);
    await page.evaluate(() => panel.showUndoBanner({ message: 'second' }));
    await page.clock.runFor(4999);
    assert.deepEqual(await page.locator('.wbo-undo-banner-msg').allTextContents(), ['second']);
    await page.clock.runFor(1);
    assert.equal(await page.locator('.wbo-undo-banner').count(), 0);
    assert.deepEqual(errors, []);
});
