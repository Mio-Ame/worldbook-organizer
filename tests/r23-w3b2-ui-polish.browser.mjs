import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
const base='/scripts/extensions/third-party/worldbook-organizer/';
const entry=(uid,title,content)=>({uid,comment:title,key:['key'],keysecondary:[],content,disable:false,constant:true,position:2,depth:4,order:uid});
async function boot(page) {
    await page.addInitScript(base=>{
        window.base=base;
        const events=new Map();
        const eventSource={
            on(k,f){if(!events.has(k))events.set(k,new Set());events.get(k).add(f);},
            off(k,f){events.get(k)?.delete(f);},
            once(k,f){const w=()=>{eventSource.off(k,w);f();};eventSource.on(k,w);},
            count(k){return events.get(k)?.size;}
        };
        const context={extensionSettings:{worldbook_organizer:{
            nativeDropdownEnhanceEnabled:false, diagnosticMode:false, entryGroupsEnabled:false,
            autoScanNewCharacters:false, uiStyle:'liquid', themeMode:'auto', mainPanelFont:'follow',
            groups:[{id:'g',name:'G'}],assignments:{A:'g',B:'g'},
            favoriteEntryGroups:[{id:'fg', name:'收藏测试'}], favoriteEntries:[]
        }},eventSource,eventTypes:Object.fromEntries(['APP_READY','MESSAGE_RECEIVED','CHAT_CHANGED','WORLD_INFO_ACTIVATED','CHAT_COMPLETION_PROMPT_READY','WORLDINFO_SETTINGS_UPDATED','EXTENSION_SETTINGS_LOADED'].map(k=>[k,k])),
        world_names:['A','B'],characters:[],chat:[],powerUserSettings:{},saveSettingsDebounced(){},getRequestHeaders(){return {}}};
        window.SillyTavern={getContext:()=>context};
    },base);
    await page.route('**/*',async route=>{
        const path=new URL(route.request().url()).pathname;
        if(path==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><meta name="viewport" content="width=device-width"><style id="host-theme">:root {--SmartThemeBodyColor:#f2f2f2;--SmartThemeBlurTintColor:rgba(255,255,255,.1);background:#15151b;color:#f2f2f2} body {background:#15151b;color:#f2f2f2} #WorldInfo,#world_popup {background:rgba(255,255,255,.08);color:var(--SmartThemeBodyColor)} body * {font-family: 'Courier New' !important}</style>
            <link rel="stylesheet" href="${base}style.css"><div id="extensionsMenu"><button id="extensionsMenuButton">Menu</button></div><div id="WorldInfo" class="openDrawer"><div class="flex-container"><span id="WI_panel_pin_div">WI</span></div><div id="WIMultiSelector"><select multiple id="world_info"><option value="0" selected>A</option><option value="1">B</option></select></div><div id="world_popup"><div class="flex-container"><select id="world_editor_select"><option value="0">A</option><option value="1">B</option></select><button id="world_import_button">I</button></div><div id="world_popup_entries_list"></div></div></div>`});
        if(path==='/scripts/world-info.js')return route.fulfill({contentType:'text/javascript',body:'export const world_names=["A","B"],world_info={charLore:[]},selected_world_info=["A"];'});
        if(path==='/api/worldinfo/get') {
            const body=route.request().postDataJSON()||{};
            const b=body.name==='B';
            return route.fulfill({json:{entries:{1:entry(1,b?'对侧很长很长的世界书标题gypqj😀':'本侧标题gypqj😀', '内容'.repeat(180)),2:entry(2,'第二条','另外的内容')}}});
        }
        if(path.startsWith('/api/'))return route.fulfill({json:path.endsWith('/list')?[{file_id:'A'},{file_id:'B'}]:{}});
        const rel=path.slice(base.length);
        if(!path.startsWith(base)||!/^(?:index\.js|style\.css|(?:src|styles)\/[\w./-]+\.(?:css|js))$/.test(rel))return route.abort();
        return route.fulfill({body:await readFile(new URL('../'+rel,import.meta.url)),contentType:rel.endsWith('.css')?'text/css':'text/javascript'});
    });
    await page.goto('http://fixture.local/');
    await page.addScriptTag({path:process.env.WBO_JQUERY||require.resolve('jquery')});
    await page.evaluate(async()=>{window.entry=await import(base+'index.js');});
    await page.waitForFunction(()=>SillyTavern.getContext().eventSource.count('MESSAGE_RECEIVED')===1);
}
test('R23 W3b2 real Medusa host alpha and CSS-only theme switch', {timeout:30000}, async t=>{
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await boot(page);
        const tones=await page.evaluate(async()=>{
            const panel=await import(base+'src/panel-window.js');
            const group=await import(base+'src/entry-groups/host.js');
            const theme=()=>[panel.detectHostThemeClass(),group.detectHostColorScheme()];
            const dark=theme();
            const sheet=document.querySelector('#host-theme');
            const old=sheet.textContent;
            sheet.textContent=old.replaceAll('#15151b','#faf9f7').replaceAll('#f2f2f2','#1b1b20');
            const light=theme();
            sheet.textContent=old;
            return {dark,light,again:theme()};
        });
        assert.deepEqual(tones,{dark:['wbo-theme-dark','dark'],light:['wbo-theme-light','light'],again:['wbo-theme-dark','dark']});
    const sampled=await page.evaluate(async()=>{
        const {opaqueShellPaint,luminance}=await import(base+'src/native-filter/bar-mount.js');
        const css=getComputedStyle(document.querySelector('#world_popup'));
        return luminance(opaqueShellPaint([255,255,255,.08],css));
    });
    assert.ok(sampled<.179, String(sampled));
});
for (const width of [390,1280]) {
    test('R23 W3b2 actual UI accordion, stitch split and favorite at '+width,{timeout:90000},async t=>{
        const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
        t.after(()=>browser.close());
        const page=await browser.newPage({viewport:{width,height:width===390?844:800},hasTouch:width===390,isMobile:width===390});
        page.setDefaultTimeout(12000);
        const errors=[];page.on('pageerror',e=>errors.push(e.message));
        await boot(page);
        await page.locator('#wbo-wand-entry, [title="打开世界书分组管理"]').first().click();
        const manager=page.locator('.wbo-manager-modal');
        // Exercise the shared fixed-height capsules with their real optional domain styles too.
        const probeSheets=[];
        for (const css of ['styles/40-organize-ai.css','styles/80-quick-hub-picker.css','styles/83-token-inspector.css']) {
            probeSheets.push(await page.addStyleTag({content:await readFile(new URL('../'+css,import.meta.url),'utf8')}));
        }
        const shared=await page.evaluate(()=>{
            const modal=document.querySelector('.wbo-manager-modal'), fixture=document.createElement('div');
            fixture.style.cssText='position:absolute;visibility:hidden;width:240px';
            fixture.innerHTML=['wbo-palette-chip','wbo-redo-chip','wbo-qhub-tab','wbo-tok-tab','wbo-tok-seg','wbo-tok-badge','wbo-stitch-chip-btn','wbo-stitch-seg-btn'].map(c=>`<button class="${c}">很长的胶囊名称</button>`).join('')+'<div class="wbo-cov-tab-bar"><button class="wbo-pill">很长的类别名称</button></div>';
            modal.append(fixture);
            const controls=[...fixture.querySelectorAll('button')].map(el=>{const cs=getComputedStyle(el);return{cls:el.className,white:cs.whiteSpace,overflow:cs.overflowX,ellipsis:cs.textOverflow};});
            fixture.remove();
            const picker=document.createElement('div');
            picker.className='wbo-modal wbo-mp-popover wbo-theme-light';
            picker.style.cssText='position:absolute;visibility:hidden;--wbo-fg:#202020;--wbo-surface:#fff;--wbo-dropdown-ink:#202020';
            picker.innerHTML='<div id="wbo-pop-pills"><button class="wbo-pill">未选</button><button class="wbo-pill is-active">选中</button></div><div class="wbo-mp-sec"><div class="wbo-mp-row-title">gypqj😀</div></div>';
            modal.append(picker);
            const [off,on]=picker.querySelectorAll('button'),title=picker.querySelector('.wbo-mp-row-title'), cs=getComputedStyle(title);
            const result={controls,ratio:parseFloat(cs.lineHeight)/parseFloat(cs.fontSize),off:getComputedStyle(off).borderColor,on:getComputedStyle(on).borderColor,fillOff:getComputedStyle(off).backgroundColor,fillOn:getComputedStyle(on).backgroundColor,weight:getComputedStyle(on).fontWeight};
            picker.remove();return result;
        });
        assert.ok(shared.controls.every(c=>c.white==='nowrap' && c.overflow==='hidden' && c.ellipsis==='ellipsis'),JSON.stringify(shared));
        assert.ok(shared.ratio>=1.34 && shared.ratio<1.36,JSON.stringify(shared));
        assert.notEqual(shared.off,shared.on);assert.notEqual(shared.fillOff,shared.fillOn);
        assert.ok(Number(shared.weight)>=600);
        for (const sheet of probeSheets) await sheet.evaluate(el=>el.remove());
        await manager.locator('[data-book="A"] .wbo-book-main').click();
        await manager.locator('[data-acc-toggle="1"]').click();
        await manager.locator('[data-acc-fullscreen]').waitFor();
        const footer=await manager.locator('.wbo-acc-editor-footer').evaluate(el=>{
            const buttons=[...el.querySelectorAll('.wbo-acc-footer-tools>button')],tops=buttons.map(b=>b.getBoundingClientRect().top);
            return {labels:buttons.map(b=>b.textContent.trim()),tops,status:getComputedStyle(el.querySelector('[data-acc-status]')).display,title:el.querySelector('[data-acc-delete]').title};
        });
        assert.deepEqual(footer.labels,['原生定位','缝合','删除']);
        assert.equal(footer.title,'永久删除此条目');
        assert.equal(footer.status,'none');
        assert.ok(Math.max(...footer.tops)-Math.min(...footer.tops)<=1,JSON.stringify(footer));
        const fonts=await page.evaluate(async()=>{
            const panel=await import(base+'src/panel-window.js');
            const root=document.querySelector('.wbo-manager-modal');
            const out={};
            for(const mode of ['system','sans','serif']){
                panel.applyPanelFontToElement(root,null,mode);
                const field=root.querySelector('[data-acc-field="comment"]');
                const label=root.querySelector('.wbo-acc-meta-title');
                out[mode]=[getComputedStyle(root).fontFamily,getComputedStyle(field).fontFamily,getComputedStyle(label).fontFamily,getComputedStyle(root).getPropertyValue('--wbo-panel-font')];
            }
            return out;
        });
        for(const [mode,vals] of Object.entries(fonts)){
            const expected=mode==='system'?'system-ui':mode==='sans'?'sans-serif':'serif';
            assert.ok(vals.every(v=>v.includes(expected)),JSON.stringify({mode,vals}));
            assert.ok(vals.every(v=>!v.includes('Courier New')),JSON.stringify({mode,vals}));
        }
        await manager.locator('[data-acc-star="1"]').click();
        const pop=page.locator('.wbo-acc-fav-popover');
        await pop.waitFor();
        await pop.locator('[data-acc-fav-group="fg"]').click();
        const fav=await pop.evaluate(el=>{
            const active=el.querySelector('[data-acc-fav-group="fg"]'), off=el.querySelector('[data-acc-fav-group=""]'), r=el.getBoundingClientRect();
            return {radius:getComputedStyle(active).borderTopLeftRadius,selected:active.classList.contains('is-active'),check:!!active.querySelector('.wbo-stitch-fav-picker-check'),contrast:getComputedStyle(active).backgroundColor!==getComputedStyle(off).backgroundColor,handle:getComputedStyle(el.querySelector('.wbo-stitch-sheet-handle')).display,bottom:r.bottom,width:r.width,primary:getComputedStyle(el.querySelector('[data-acc-fav-new-submit]')).backgroundColor,surface:getComputedStyle(el).backgroundColor, liquid:el.classList.contains('wbo-ui-liquid'), accent:getComputedStyle(el).getPropertyValue('--wbo-liquid-accent').trim()};
        });
        assert.equal(fav.radius,'999px');
        assert.equal(fav.liquid,true);
        assert.notEqual(fav.primary,fav.surface);
        assert.ok(fav.selected && fav.check && fav.contrast,JSON.stringify(fav));
        if(width===390){assert.equal(fav.handle,'block');assert.ok(Math.abs(fav.bottom-844)<=2);assert.ok(Math.abs(fav.width-390)<=2);}
        await pop.locator('[data-acc-fav-done]').click();
        await manager.locator('[data-acc-fullscreen]').click();
        const fs=page.locator('.wbo-fullscreen-editor-modal').last();
        await fs.locator('[data-fse-textarea]').waitFor();
        const single=await fs.evaluate(el=>({h:el.getBoundingClientRect().height,ta:el.querySelector('textarea').getBoundingClientRect().height,fw:el.querySelector('[data-fse-apply]').getBoundingClientRect().width}));
        assert.ok(single.ta>single.h*.30,JSON.stringify(single));
        await fs.locator('[data-fse-cancel]').click();
        await page.evaluate(async()=>{const {openWorldbookStitchModal}=await import(base+'src/panel-stitch.js');openWorldbookStitchModal({leftBook:'A',rightBook:'B'});});
        const stitch=page.locator('.wbo-stitch-modal');
        await stitch.locator('[data-toggle-expand="left"][data-uid="1"]').waitFor();
        const multi=await stitch.locator('.wbo-stitch-multi-btn').evaluate(el=>{const cs=getComputedStyle(el);return{border:cs.borderTopWidth,radius:cs.borderTopLeftRadius,bg:cs.backgroundColor};});
        assert.equal(multi.border,'1px');
        assert.equal(multi.radius,'999px');
        await stitch.locator('[data-toggle-expand="left"][data-uid="1"]').click();
        await stitch.locator('[data-ie-fullscreen="left"][data-uid="1"]').click();
        const split=page.locator('.wbo-split-editor');
        await split.locator('.wbo-split-peer-select').waitFor();
        await split.locator('.wbo-split-peer-select').selectOption('1');
        await split.locator('[data-split-textarea]').waitFor();
        const splitMetrics=await split.evaluate(el=>{
            const r=el.getBoundingClientRect(), ta=[...el.querySelectorAll('.wbo-fse-textarea')].filter(e=>e.getBoundingClientRect().height>0).map(e=>e.getBoundingClientRect().height);
            const select=el.querySelector('.wbo-split-peer-select'),title=select.parentElement.querySelector('span');
            return{h:r.height,ta,body:el.querySelector('.wbo-split-panes').getBoundingClientRect().height,sw:select.getBoundingClientRect().width,tw:title.getBoundingClientRect().width,head:select.parentElement.getBoundingClientRect().width,overflow:select.parentElement.scrollWidth-select.parentElement.clientWidth,back:el.querySelector('[data-editor-back]')?.getBoundingClientRect().width,apply:el.querySelector('[data-fse-apply]').getBoundingClientRect().width};
        });
        assert.ok(splitMetrics.ta.length===2 && splitMetrics.ta.every(h=>h>100),JSON.stringify(splitMetrics));
        assert.ok(splitMetrics.body>splitMetrics.h*.60,JSON.stringify(splitMetrics));
        assert.ok(splitMetrics.tw>0&& splitMetrics.sw<=splitMetrics.head*.43&& splitMetrics.overflow<=1,JSON.stringify(splitMetrics));
        assert.ok(splitMetrics.apply>splitMetrics.back,JSON.stringify(splitMetrics));
        if(width===390) {
            await page.setViewportSize({width:390,height:520});
            await page.waitForFunction(()=>document.querySelector('.wbo-split-editor').getBoundingClientRect().height<=521);
            const short=await split.evaluate(el=>({h:el.getBoundingClientRect().height,p:el.querySelector('.wbo-split-panes').getBoundingClientRect().height,foot:el.querySelector('.wbo-fse-footer').getBoundingClientRect().bottom}));
            assert.ok(short.p>short.h*.60 && short.foot<=521,JSON.stringify(short));
            await page.setViewportSize({width:390,height:844});
            await page.waitForFunction(()=>document.querySelector('.wbo-split-editor').getBoundingClientRect().height>=840);
        }
        await split.locator('[data-editor-back]').click();
        if(width===390){
            await stitch.locator('[data-row-menu-toggle="right"][data-uid="1"]').click();
            await page.locator('[data-row-menu-star="right"][data-uid="1"]').click();
        }else await stitch.locator('[data-entry-star="right"][data-uid="1"]').click();
        const sf=stitch.locator('[data-stitch-fav-picker]');
        await sf.waitFor();
        await sf.locator('[data-fav-picker-group="fg"]').click();
        const sfActive=await sf.locator('[data-fav-picker-group="fg"]').evaluate(el=>({radius:getComputedStyle(el).borderTopLeftRadius,check:!!el.querySelector('.wbo-stitch-fav-picker-check'),active:el.classList.contains('is-active')}));
        assert.deepEqual(sfActive,{radius:'999px',check:true,active:true});
        t.diagnostic(JSON.stringify({width,shared,footer,fonts,fav,single,multi,splitMetrics,sfActive}));
        assert.deepEqual(errors,[]);
    });
}
