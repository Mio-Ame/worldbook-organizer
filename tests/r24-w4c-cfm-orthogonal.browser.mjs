import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
const {chromium}=createRequire(import.meta.url)('playwright');
test('R24-21 CFM independent OFF/ON, actual vendor row identity, pre-select-all, rebuild and teardown',async()=>{
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium'});
    try{
        const page=await browser.newPage({viewport:{width:390,height:844}});
        page.setDefaultTimeout(5000);
        const requests=[];
        await page.route('**/*',async route=>{
            const path=new URL(route.request().url()).pathname;requests.push(path);
            if(path==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><div id="WorldInfo"></div><div id="cfm-worldinfo-view"><div class="cfm-right-pane"><div class="cfm-right-header"><button class="cfm-multisel-toggle cfm-multisel-toggle-worldinfo">多选</button></div></div></div>'});
            if(!/^\/(?:index\.js|src\/[\w./-]+\.js|styles\/[\w./-]+\.css|style\.css)$/.test(path))return route.abort();
            return route.fulfill({body:await readFile(new URL('..'+path,import.meta.url)),contentType:path.endsWith('.css')?'text/css':'text/javascript'});
        });
        await page.goto('http://fixture.local/');
        await page.evaluate(async()=>{
            const names=['Original role book','Plain'];
            const cfg={nativeDropdownEnhanceEnabled:false,cfmCompatMode:true,cfmWorldbookDisplayEnabled:false,showCharBooks:false,charBookTitleMode:'char_only',aliases:{Plain:'Alias'},aliasTitleMode:'alias_only',autoScanNewCharacters:false};
            const ctx={world_names:names,getWorldInfoNames:()=>names,characters:[{avatar:'a.png',name:'Role',data:{extensions:{world:names[0]}}}],extensionSettings:{worldbook_organizer:cfg,'ST-Char-Folder-Manager':{presetGroups:{x:'a'}}},powerUserSettings:{},saveSettingsDebounced(){}};
            window.SillyTavern={getContext:()=>ctx};
            const Native=window.MutationObserver;window.cfmLive=new Set();window.cfmCreated=0;
            window.MutationObserver=class extends Native{
                observe(target,options){if(target.matches?.('.cfm-right-pane,#cfm-worldinfo-view')){if(!cfmLive.has(this))cfmCreated++;cfmLive.add(this);}return super.observe(target,options);}
                disconnect(){cfmLive.delete(this);return super.disconnect();}
            };
            window.fetch=async()=>Response.json({world_info:{charLore:[]}});
            window.app=await import('/index.js');
            window.pw=await import('/src/panel-window.js');
            window.cfg=cfg;
            window.makeList=()=>{const list=document.createElement('div');list.id='cfm-worldinfo-right-list';list.innerHTML='<div class="cfm-row cfm-row-char" data-res-id="Original role book" data-wi-name="Original role book"><span class="cfm-worldinfo-name-text">Vendor Role</span></div><div class="cfm-row cfm-row-char" data-res-id="Plain"><span class="cfm-worldinfo-name-text">Vendor Plain</span></div>';return list;};
        });
        await page.waitForFunction(()=>window.pw?._callbacks);
        // Enabling without the real list still must not load or observe CFM.
        await page.evaluate(async()=>{cfg.cfmWorldbookDisplayEnabled=true;await pw._callbacks.onMutation({save:true,uiOnly:true});});
        await page.waitForTimeout(80);
        assert.equal(requests.filter(p=>p.includes('cfm-worldbook-display.js')).length,0);
        assert.equal(await page.evaluate(()=>cfmLive.size),0);
        await page.evaluate(()=>{document.querySelector('.cfm-right-pane').append(makeList());document.body.click();});
        await page.waitForSelector('[data-wbo-cfm-control]');
        const role=page.locator('[data-res-id="Original role book"]');
        const plain=page.locator('[data-res-id="Plain"]');
        assert.equal(await role.getAttribute('data-wi-name'),'Original role book');
        assert.equal(await role.locator('.cfm-worldinfo-name-text').textContent(),'Role');
        assert.equal(await plain.locator('.cfm-worldinfo-name-text').textContent(),'Alias');
        assert.equal(await role.getAttribute('data-wbo-cfm-hidden'),'1');
        assert.equal(requests.filter(p=>p==='/src/native-filter.js').length,0);
        assert.equal(await page.evaluate(()=>cfmLive.size),1);
        await page.evaluate(()=>{
            const b=document.querySelector('.cfm-multisel-toggle');
            b.addEventListener('click',()=>{
                window.beforeSelectAll=document.querySelector('[data-res-id="Original role book"]').hasAttribute('data-wbo-cfm-hidden');
                b.classList.toggle('cfm-multisel-active');
            });
        });
        await page.locator('.cfm-multisel-toggle').click();
        assert.equal(await page.evaluate(()=>beforeSelectAll),false);
        assert.equal(await role.getAttribute('data-wbo-cfm-hidden'),null);
        await page.locator('.cfm-multisel-toggle').click();
        await page.waitForFunction(()=>document.querySelector('[data-res-id="Original role book"]').hasAttribute('data-wbo-cfm-hidden'));
        await page.evaluate(()=>{document.getElementById('cfm-worldinfo-right-list').replaceWith(makeList());});
        await page.waitForFunction(()=>document.querySelector('[data-res-id="Original role book"]').hasAttribute('data-wbo-cfm-hidden')&&cfmLive.size===1);
        await page.evaluate(()=>{document.querySelector('[data-res-id="Plain"] .cfm-worldinfo-name-text').textContent='Vendor updated';});
        await page.waitForFunction(()=>document.querySelector('[data-res-id="Plain"] .cfm-worldinfo-name-text').textContent==='Alias');
        await page.evaluate(async()=>{cfg.cfmWorldbookDisplayEnabled=false;await pw._callbacks.onMutation({save:true,uiOnly:true});});
        assert.equal(await role.locator('.cfm-worldinfo-name-text').textContent(),'Vendor Role');
        assert.equal(await plain.locator('.cfm-worldinfo-name-text').textContent(),'Vendor updated');
        assert.equal(await role.getAttribute('data-wbo-cfm-hidden'),null);
        assert.equal(await page.evaluate(()=>cfmLive.size),0);
        assert.equal(await page.locator('[data-wbo-cfm-control]').count(),0);
        assert.equal(await page.evaluate(()=>cfg.cfmCompatMode),true);
        await page.evaluate(async()=>{cfg.cfmWorldbookDisplayEnabled=true;await pw._callbacks.onMutation({save:true,uiOnly:true});});
        await page.waitForFunction(()=>cfmLive.size===1);
        await page.evaluate(()=>{window.removedCfm=document.getElementById('cfm-worldinfo-view');removedCfm.remove();});
        await page.waitForFunction(()=>cfmLive.size===0);
        assert.equal(await page.evaluate(()=>removedCfm.querySelector('[data-wbo-cfm-hidden]')),null);
        assert.equal(await page.evaluate(()=>removedCfm.querySelector('[data-wbo-cfm-control]')),null);
        await page.evaluate(()=>app.onDisable());
    }finally{await browser.close();}
});
