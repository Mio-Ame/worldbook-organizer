// Real browser cold start via the manifest CSS and actual index.js; no pre-importing feature modules.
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
            const created = [];
            const record = kind => created.push({ kind, stack: new Error().stack });
            for (const name of ['MutationObserver','ResizeObserver','IntersectionObserver']) {
                const Original = window[name]; if (!Original) continue;
                window[name] = class extends Original { constructor(...args) { super(...args); record(name); } };
            }
            for (const name of ['setTimeout','setInterval','requestAnimationFrame','requestIdleCallback']) {
                const original = window[name]; if (!original) continue;
                window[name] = function(...args) { record(name); return original.apply(this,args); };
            }
            window.resourceBirths = created;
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
                <div id="world_popup"><div class="flex-container"><select id="world_editor_select"><option value="0">甲书</option><option value="1">乙书</option><option value="2">丙书</option></select><button id="world_import_button">I</button></div><div id="world_popup_entries_list"></div></div></div>`});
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
        await page.evaluate(async prefix => { window.entry = await import(prefix+'index.js'); },prefix);
        await page.waitForFunction(()=>host.eventSource.count('MESSAGE_RECEIVED')===1,{timeout:10000});
        await page.waitForTimeout(850);
        let coldRequests=requests.filter(p=>optionalJs.has(p)||optionalCss.has(p));
        assert.deepEqual(coldRequests,[], 'cold OFF optional requests');
        const coldResources=await page.evaluate(()=>resourceBirths.filter(r=>/\/src\/native-filter(?:\.js|\/)/.test(r.stack)));
        assert.deepEqual(coldResources,[], 'cold OFF native observer/timer/RAF construction');
        assert.equal(await page.locator('[data-wbo-native-enhance]').count(),0);
        // The latest turn must stage without a token counter or even requesting its module.
        await page.evaluate(()=>{
            host.eventSource.emit('WORLD_INFO_ACTIVATED',[{world:'甲书',uid:0,content:'正文'}]);
            host.eventSource.emit('CHAT_COMPLETION_PROMPT_READY',{messages:[{role:'user',content:'旧轮'},{role:'assistant',content:'旧'}]});
            host.eventSource.emit('CHAT_COMPLETION_PROMPT_READY',{messages:[{role:'user',content:'最新轮次'}]});
            host.chat=[{mes:'最新回复',is_user:false}];
            host.eventSource.emit('MESSAGE_RECEIVED',0);
        });
        assert.equal(await page.evaluate(()=>tokenCalls),0);
        assert.deepEqual(requests.filter(p=>optionalJs.has(p)||optionalCss.has(p)),[]);
        // Main panel is still present and usable.
        await page.locator('#wbo-wand-entry, [title="打开世界书分组管理"]').first().click();
        await page.waitForSelector('#wbo-manager-overlay .wbo-book-row');
        assert(await page.locator('#wbo-manager-overlay').isVisible());
        assert.equal(await page.locator('#wbo-manager-overlay [data-book="甲书"]').count()>0,true);
        // Open settings via actual header; enable entry grouping while native enhancement stays OFF.
        await page.locator('#wbo-manager-overlay [data-action="open-settings-modal"]').click();
        await page.waitForSelector('[data-settings-tab="groups"]');
        await page.locator('[data-settings-tab="groups"]').click();
        await page.locator('input[data-setting="entryGroupsEnabled"]').check();
        await page.waitForFunction(()=>document.documentElement.getAttribute('data-wbo-entry-groups')==='active');
        await page.locator('.wbo-settings-font-surface .wbo-modal-close').click();
        // Actual entry-group panel event, same entry route as manager tools.
        await page.evaluate(()=>window.dispatchEvent(new CustomEvent('weg:open-panel',{detail:{worldName:'甲书'}})));
        await page.waitForSelector('#weg-modal-backdrop:not([hidden])');
        await page.waitForSelector('#weg-book-select[data-wbo-grouped-control]', {state:'attached'});
        const picker=page.locator('#weg-modal-backdrop .wbo-popup-select-trigger');
        await picker.first().click();
        await page.waitForFunction(()=>[...document.querySelectorAll('[role="listbox"],.wbo-mp-popover')].some(el=>el.textContent.includes('乙书')));
        assert(!requests.includes('src/native-filter.js'),'internal picker does not load native enhancement hub');
        assert.equal(await page.locator('[data-wbo-native-enhance]').count(),0);
        const second = page.locator('.wbo-mp-popover [data-pop-val="乙书"]');
        await second.waitFor({state:'visible'});
        await page.locator('.wbo-mp-popover [data-pop-pin="乙书"]').first().click();
        assert(await page.evaluate(()=>host.extensionSettings.worldbook_organizer.pinnedBooks.includes('乙书')));
        await second.click();
        await page.waitForFunction(()=>document.getElementById('weg-book-select')?.value==='乙书');
        // Token open actually materializes the staged latest turn.
        await page.evaluate(async prefix=>{
            const {openTokenInspectorModal}=await import(prefix+'src/core/runtime-handles.js');
            await openTokenInspectorModal({stack:true});
        },prefix);
        await page.waitForSelector('.wbo-tok-overlay');
        const token=await page.evaluate(async prefix=>{
            const core=await import(prefix+'src/core/token-inspector.js');
            await core.materializePendingLastTurnSnapshots({ctx:host});
            return { prompt:core.getLastPromptBreakdownSnapshot(),reply:core.getLastReplyTokenSnapshot(),act:core.getLastActivatedWorldInfoSnapshot(),calls:tokenCalls };
        },prefix);
        assert.equal(token.reply?.tokens,4,'last reply staged from message index');
        assert.equal(token.prompt?.total,4,'only latest prompt staged');
        assert.equal(token.act?.items?.[0]?.bookName,'甲书');
        assert(token.calls>0);
        assert(requests.includes('styles/83-token-inspector.css'));
        // After a genuinely cold OFF boot, use the real settings callback to
        // enable and then disable the optional native runtime. Rank / unload stay intact.
        await page.evaluate(async prefix=>{
            const {closeTokenInspectorModal}=await import(prefix+'src/core/runtime-handles.js');
            closeTokenInspectorModal();
            const { _callbacks }=await import(prefix+'src/panel-window.js');
            const settings=host.extensionSettings.worldbook_organizer;
            settings.nativeDropdownEnhanceEnabled=true;
            settings.dropdownGroupFilterMode='inline';
            await _callbacks.onMutation({save:false,uiOnly:true});
        },prefix);
        await page.waitForSelector('html[data-wbo-native-enhance="1"]',{state:'attached'});
        assert(requests.includes('src/native-filter.js'));
        assert(requests.includes('styles/81-character-replace.css'));
        const ranks=await page.evaluate(()=>[...document.querySelectorAll('link[data-wbo-style-rank]')].map(link=>Number(link.getAttribute('data-wbo-style-rank'))));
        assert.deepEqual(ranks,[...ranks].sort((a,b)=>a-b));
        await page.evaluate(async prefix=>{
            const { _callbacks }=await import(prefix+'src/panel-window.js');
            host.extensionSettings.worldbook_organizer.nativeDropdownEnhanceEnabled=false;
            await _callbacks.onMutation({save:false,uiOnly:true});
        },prefix);
        assert.equal(await page.locator('[data-wbo-native-enhance]').count(),0);
        assert.equal(await page.locator('link[data-wbo-native-dropdown-style],link[data-wbo-optional-style="styles/81-character-replace.css"]').count(),0);
        assert.deepEqual(errors,[]);
        await page.evaluate(()=>entry.onDisable());
        console.log(JSON.stringify({width,coldOptionalRequests:coldRequests.length,coldNativeResources:coldResources.length,mainPanel:true,internalPicker:true,lastTurn:true,errors:errors.length}));
        await page.close();
    }
} finally { await browser.close(); }
