// W5-C: instrument real Chromium observers before importing actual index.js.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { OPTIONAL_STYLE_SHEETS } from '../src/style-manifest.js';
const require = createRequire(import.meta.url);
const { chromium } = process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
const prefix = '/scripts/extensions/third-party/worldbook-organizer/';
const optionalJs = new Set([
    'src/native-filter.js', 'src/panel-organize.js', 'src/panel-scan-view.js', 'src/panel-settings.js',
    'src/panel-favorite-library.js', 'src/panel-token-inspector.js', 'src/core/token-inspector.js',
    'src/batch-worldbook-io.js', 'src/panel-stitch.js', 'src/panel-dedup.js', 'src/panel-character-replace.js',
    'src/manager-touch-drag.js', 'src/entry-groups/panel.js',
    ...readdirSync(new URL('../src/native-filter/', import.meta.url)).filter(name => name.endsWith('.js') && !['runtime-state.js','bar-mount.js'].includes(name))
        .map(name => 'src/native-filter/' + name),
]);
const optionalCss = new Set([...OPTIONAL_STYLE_SHEETS, 'styles/30-dropdown-select2.css', 'styles/31-editor-dropdown.css']);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args:['--no-sandbox'] });
try {
    for (const width of [390,1280]) {
        const page = await browser.newPage({ viewport:{width,height:844}, hasTouch:width===390, isMobile:width===390 });
        const requests = [], errors = [];
        page.setDefaultTimeout(10000);
        page.on('pageerror', e=>errors.push(e.message));
        page.on('request', r=>{ const p=new URL(r.url()).pathname; if(p.startsWith(prefix)) requests.push(p.slice(prefix.length)); });
        await page.addInitScript(() => {
            const NativeMO=window.MutationObserver;
            const live=new Map(), otherLive=new Map(), births=[], maxima=[];
            let peak=0, callbacks=0, totalRecords=0, observations=0, disconnects=0;
            window.MutationObserver=class extends NativeMO {
                constructor(fn){
                    super((records,observer)=>{if(this.owned){callbacks++;totalRecords+=records.length;}return fn(records,observer);});
                    this.source=(new Error().stack || '').split('\n').slice(2,6).join('\n');
                    this.owned=/worldbook-organizer\/(?:index\.js|src\/)/.test(this.source);
                    if(this.owned)births.push(this.source);
                }
                observe(target,options){
                    const result=super.observe(target,options);
                    if(!this.owned){otherLive.set(this,this.source);return result;}
                    observations++;
                    if(!live.has(this))live.set(this,new Map());
                    live.get(this).set(target,JSON.stringify(options));
                    if(live.size>peak){peak=live.size;maxima.push({peak,sources:[...live].map(([o,targets])=>({source:o.source,targets:[...targets].map(([node,opts])=>({node:node.id||node.nodeName,opts}))}))});}
                    return result;
                }
                disconnect(){if(this.owned){disconnects++;live.delete(this);}else otherLive.delete(this);return super.disconnect();}
            };
            window.snapshotMO=()=>({live:live.size,nonWbo:[...otherLive.values()],peak,births:births.length,callbacks,totalRecords,observations,disconnects,maxima,
                active:[...live].map(([o,targets])=>({source:o.source,targets:[...targets].map(([node,opts])=>({node:node.id||node.nodeName,opts,attached:node.isConnected}))}))});
            const listeners = new Map();
            const events = {
                on(name,fn){ if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn); },
                once(name,fn){const wrapper=(...args)=>{events.off(name,wrapper);return fn(...args);};events.on(name,wrapper);},
                off(name,fn){listeners.get(name)?.delete(fn);},
                emit(name,...args){ for(const fn of [...(listeners.get(name)||[])])fn(...args); },
                count(name){return listeners.get(name)?.size||0;},
            };
            const ctx = {
                eventSource:events,eventTypes:Object.fromEntries(['APP_READY','WORLD_INFO_ACTIVATED','CHAT_COMPLETION_PROMPT_READY','MESSAGE_RECEIVED','CHAT_CHANGED','WORLDINFO_SETTINGS_UPDATED','EXTENSION_SETTINGS_LOADED'].map(x=>[x,x])),
                extensionSettings:{worldbook_organizer:{nativeDropdownEnhanceEnabled:false,entryGroupsEnabled:false,autoScanNewCharacters:false,showNativeTokenBtn:true,uiStyle:'classic',groups:[{id:'g',name:'测试组'}],assignments:{'甲书':'g'},themeMode:'light'}},
                characters:[{avatar:'fixture.png',name:'测试角色',data:{extensions:{}}}],world_names:['甲书','乙书','丙书'],powerUserSettings:{},
                chat:[],saveSettingsDebounced(){},getRequestHeaders(){return {'Content-Type':'application/json'};},
                getTokenCountAsync: async text=>{window.tokenCalls++;return String(text).length;},
            };
            window.tokenCalls=0; window.host=ctx; window.SillyTavern={getContext:()=>ctx};
        });
        await page.route('**/*', async route => {
            const pathname=new URL(route.request().url()).pathname;
            if(pathname==='/') return route.fulfill({contentType:'text/html',body:`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
                <link rel="stylesheet" href="${prefix}style.css">
                <style>body{font:16px sans-serif} #WorldInfo .flex-container{display:flex;align-items:center} #world_import_button{width:36px;height:32px}</style>
                <div id="extensionsMenu"><button id="extensionsMenuButton">菜单</button></div>
                <div id="WorldInfo" class="openDrawer"><div class="flex-container"><span id="WI_panel_pin_div">世界书</span></div>
                <div id="WIMultiSelector"><select multiple id="world_info"><option value="0" selected>甲书</option><option value="1">乙书</option><option value="2">丙书</option></select></div>
                <div id="world_popup"><div class="flex-container"><select id="world_editor_select"><option value="0">甲书</option><option value="1">乙书</option><option value="2">丙书</option></select><button id="world_import_button">I</button></div><div id="world_popup_entries_list"><div class="world_entry" uid="0">Sample</div></div></div></div><div id="cfm-worldinfo-view"><div class="cfm-right-pane"><div class="cfm-right-header"></div><div id="cfm-worldinfo-right-list"><div class="cfm-row" data-res-id="甲书"><span class="cfm-worldinfo-name-text">vendor</span></div></div></div></div>`});
            if(pathname==='/scripts/world-info.js')return route.fulfill({contentType:'text/javascript',body:'export const world_names=["甲书","乙书","丙书"],world_info={charLore:[]},selected_world_info=["甲书"];'});
            if(pathname.startsWith('/api/')) {
                const data=pathname.includes('worldinfo/get')?{entries:{0:{uid:0,comment:'题目',content:'正文',key:[],disable:false,order:100}}}
                    :pathname.includes('worldinfo/list')?[{file_id:'甲书'},{file_id:'乙书'},{file_id:'丙书'}]:{};
                return route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
            }
            if(pathname.startsWith(prefix)) {
                const rel=pathname.slice(prefix.length);
                if(!/^(?:index\.js|style\.css|(?:src|styles)\/[\w./-]+\.(?:css|js))$/.test(rel))return route.abort();
                return route.fulfill({contentType:rel.endsWith('.css')?'text/css':'text/javascript',body:await readFile(new URL('../'+rel,import.meta.url))});
            }
            return route.abort();
        });
        await page.goto('http://fixture.local/');
        await page.addScriptTag({path:require.resolve('jquery')});
        await page.addScriptTag({path:require.resolve('select2/dist/js/select2.js')});await page.addStyleTag({path:require.resolve('select2/dist/css/select2.css')});
        await page.evaluate(()=>{window.originalDrawer=document.getElementById('WorldInfo').cloneNode(true);});
        await page.evaluate(async prefix => { window.entry = await import(prefix+'index.js'); },prefix);
        await page.waitForFunction(()=>host.eventSource.count('MESSAGE_RECEIVED')===1,{timeout:10000});
        await page.waitForTimeout(850);

        const cold=await page.evaluate(()=>snapshotMO());
        console.log('cold',width,JSON.stringify(cold));
        assert.equal(cold.live,0, 'cold feature OFF must have no live observers');
        await page.evaluate(async prefix=>{
            window.panel=await import(prefix+'src/panel-window.js');
            window.setting=host.extensionSettings.worldbook_organizer;
            window.frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            window.setVisibility=hidden=>{
                Object.defineProperty(document,'hidden',{value:hidden,configurable:true});
                document.dispatchEvent(new Event('visibilitychange'));
                if(!hidden)window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
            };
        },prefix);
        const steps=[];
        for(let i=0;i<50;i++){
            const enabled=await page.evaluate(async ({i,width})=>{
                setting.nativeDropdownEnhanceEnabled=true;
                setting.cfmWorldbookDisplayEnabled=true;
                setting.entryGroupsEnabled=false;
                setting.dropdownGroupFilterMode=width===390?'external':'inline';
                setting.foreignDropdownBar=true;
                // Desktop fixture uses the actual host Select2 library.
                if(width===1280){const select=jQuery('#world_editor_select');if(!select.data('select2'))select.select2({width:'100%'});}
                const globalSelect=jQuery('#world_info');if(!globalSelect.data('select2'))globalSelect.select2({width:'100%'});
                await panel._callbacks.onMutation({save:false,uiOnly:true});
                await frame();
                return {gate:document.documentElement.getAttribute('data-wbo-native-enhance'),live:snapshotMO().live};
            },{i,width});
            assert.equal(enabled.gate,'1');assert.ok(enabled.live>0);
            if(width===390) await page.waitForSelector('#wbo-mobile-editor-trigger',{state:'attached'});
            // Exercise actual native picker, not a test-only mock observer component.
            const result=await page.evaluate(async ({width})=>{
                if(width===390){
                    const trigger=document.getElementById('wbo-mobile-editor-trigger');
                    if(!trigger)return {opened:false,reason:'missing mobile trigger'};
                    trigger.click();await frame();
                    const found=Boolean(document.querySelector('.wbo-mp-overlay, #wbo-mobile-picker-overlay, .wbo-mp-popover'));
                    trigger.click();await frame();
                    return {opened:found};
                }
                const select=jQuery('#world_editor_select');
                if(!select.data('select2'))return {opened:false,reason:'missing Select2'};
                select.select2('open');await frame();
                const opened=Boolean(document.querySelector('.select2-container--open .select2-dropdown'));
                select.select2('close');await frame();
                return {opened};
            },{width});
            assert.equal(result.opened,true,JSON.stringify({i,width,...result}));
            const globalOpened=await page.evaluate(async()=>{
                const select=jQuery('#world_info');select.select2('open');await frame();
                const opened=Boolean(document.querySelector('.select2-container--open .select2-dropdown'));
                select.select2('close');await frame();return opened;
            });
            assert.equal(globalOpened,true, 'actual global Select2 opens and closes');
            if(i%10===0){
                // Run the real manager, settings and grouping lifecycle while
                // the native enhancement and independent CFM display are ON.
                await page.locator('#wbo-wand-entry, [title="世界书整理器"]').first().click();
                await page.waitForSelector('#wbo-manager-overlay .wbo-book-row');
                await page.locator('#wbo-manager-overlay [data-action="open-settings-modal"]').click();
                await page.waitForSelector('[data-settings-tab="groups"]');
                await page.locator('[data-settings-tab="groups"]').click();
                await page.locator('input[data-setting="entryGroupsEnabled"]').check();
                await page.waitForFunction(()=>document.documentElement.getAttribute('data-wbo-entry-groups')==='active');
                await page.locator('.wbo-settings-font-surface .wbo-modal-close').click();
                await page.evaluate(()=>window.dispatchEvent(new CustomEvent('weg:open-panel',{detail:{worldName:'甲书'}})));
                await page.waitForSelector('#weg-modal-backdrop:not([hidden])');
                await page.locator('#weg-btn-close').click();
                await page.locator('#wbo-manager-overlay [data-action="open-settings-modal"]').click();
                await page.locator('[data-settings-tab="groups"]').click();
                await page.locator('input[data-setting="entryGroupsEnabled"]').uncheck();
                await page.waitForFunction(()=>document.documentElement.getAttribute('data-wbo-entry-groups')!=='active');
                await page.locator('.wbo-settings-font-surface .wbo-modal-close').click();
                await page.evaluate(async prefix=>{(await import(prefix+'src/panel-manager.js')).closeManagerModal();await frame();},prefix);
            }
            const after=await page.evaluate(async ({i,width})=>{
                // Force a real host node replacement while all relevant features are active.
                if(width===1280){const select=jQuery('#world_editor_select');if(select.data('select2'))select.select2('destroy');}
                const globalSelect=jQuery('#world_info');if(globalSelect.data('select2'))globalSelect.select2('destroy');
                const old=document.getElementById('WorldInfo');old.replaceWith(originalDrawer.cloneNode(true));
                host.eventSource.emit('WORLDINFO_SETTINGS_UPDATED');
                await frame();
                setVisibility(true);await frame();setVisibility(false);await frame();
                setting.nativeDropdownEnhanceEnabled=false;
                setting.cfmWorldbookDisplayEnabled=false;
                setting.entryGroupsEnabled=false;
                await panel._callbacks.onMutation({save:false,uiOnly:true});
                await frame();
                const snapshot=snapshotMO();
                return {gate:document.documentElement.hasAttribute('data-wbo-native-enhance'),live:snapshot.live,peak:snapshot.peak,active:snapshot.active};
            },{i,width});
            steps.push({cycle:i+1,enabled:enabled.live,after:after.live,peak:after.peak});
            if(after.live)console.log('OFF residual',width,i,JSON.stringify(after.active));
            assert.equal(after.gate,false);
            assert.equal(after.live,0,JSON.stringify({width,i,active:after.active}));
        }
        await page.evaluate(()=>entry.onDisable());
        await page.waitForTimeout(200);
        const result=await page.evaluate(()=>snapshotMO());
        console.log(JSON.stringify({width,cycles:steps.length,cold:cold.live,peak:result.peak,closed:result.live,physicalConstructions:result.births,observations:result.observations,disconnects:result.disconnects,callbacks:result.callbacks,records:result.totalRecords,steps,peakOwners:result.maxima.at(-1)?.sources}));
        assert.equal(result.live,0,JSON.stringify(result.active));
        assert.ok(result.peak<=20,JSON.stringify(result.maxima.at(-1)));
        assert.equal(errors.length,0,JSON.stringify(errors));
        assert(result.callbacks>0 && result.totalRecords>0);
        await page.close();
    }
} finally { await browser.close(); }
