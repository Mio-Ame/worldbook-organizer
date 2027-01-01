import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scanWorldbooksForEntryGroups, bulkScanConcurrency } from '../src/entry-groups/bulk-auto-group.js';
import { createWorldbookListQueue, createDeferredGroupFoldStore, createModalFoldQueue } from '../src/worldbook-picker-list.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const opts = extra => ({ bookConfigs: {}, databaseAutoGroupingEnabled:false, strategy:'prefix', onlyUngrouped:true, ...extra });
const payload = () => Response.json({entries:Array.from({length:5},(_,uid)=>({uid,comment:'【背景】条目'+uid,content:'禁止保留正文',key:[],displayIndex:uid}))});

test('R21-19: bounded window preserves contiguous frontier despite out-of-order completion and pause', async t => {
    const controller = new AbortController(), pending = new Map(), requests = [], progress = [];
    let peak=0, active=0;
    t.mock.method(globalThis,'fetch',async (url, options) => {
        assert.equal(url,'/api/worldinfo/get');
        const name=JSON.parse(options.body).name;
        requests.push(name); active++; peak=Math.max(peak,active);
        return new Promise((resolve,reject)=>{
            const finish=()=>{active--;options.signal?.removeEventListener('abort',abort);resolve(payload());};
            const abort=()=>{active--;reject(new DOMException('aborted','AbortError'));};
            options.signal?.addEventListener('abort',abort,{once:true});
            pending.set(name,finish);
        });
    });
    const names=['A','B','C','D','E','F'];
    const scanning=scanWorldbooksForEntryGroups(names,opts({maxConcurrency:3,signal:controller.signal,onProgress:n=>progress.push(n)}));
    await tick();
    assert.deepEqual(requests,['A','B','C']);
    pending.get('C')(); pending.get('B')(); await tick(); await tick();
    assert.deepEqual(progress,[],'a speculative completion must not advance past missing A');
    assert.deepEqual(requests,['A','B','C'],'a slow frontier bounds both active and buffered work');
    pending.get('A')(); await tick(); await tick();
    assert.deepEqual(progress,[1,2,3]);
    assert.deepEqual(requests,['A','B','C','D','E','F']);
    pending.get('F')(); await tick(); controller.abort();
    const first=await scanning;
    assert.equal(first.nextIndex,3);
    assert.deepEqual([...first.plans.keys()],['A','B','C']);
    assert.equal(first.failed.length,0); assert.equal(active,0); assert.equal(peak,3);
    t.mock.reset();
    const resumed=[];
    t.mock.method(globalThis,'fetch',async (url, options)=>{resumed.push(JSON.parse(options.body).name);return payload();});
    const second=await scanWorldbooksForEntryGroups(names,opts({startIndex:first.nextIndex,maxConcurrency:3}));
    assert.deepEqual(resumed,['D','E','F']);
    assert.deepEqual([...second.plans.keys()],['D','E','F']);
    assert.equal(second.nextIndex,6);
    assert(!JSON.stringify([...second.plans]).includes('禁止保留正文'));
});

test('R21-19: low-memory and desktop limits, no per-book hard sleep or shallow character fetch', async t=>{
    assert.equal(bulkScanConcurrency({lowMemory:true,cores:4,maxConcurrency:4}),2);
    assert.equal(bulkScanConcurrency({lowMemory:true,cores:4,maxConcurrency:1}),1);
    assert.equal(bulkScanConcurrency({lowMemory:false,cores:8,maxConcurrency:99}),4);
    let requests=0, active=0, peak=0;
    const prev=globalThis.SillyTavern;
    t.after(()=>{globalThis.SillyTavern=prev;});
    globalThis.SillyTavern={getContext:()=>({characters:[{shallow:true,avatar:'c.png',data:{extensions:{world:'A'}}}],extensionSettings:{worldbook_organizer:{cachedCharBindings:{'c.png':{primary:'A'}}}}})};
    t.mock.method(globalThis,'fetch',async (url)=>{
        assert.equal(url,'/api/worldinfo/get');requests++;active++;peak=Math.max(peak,active);
        await tick();active--;return payload();
    });
    const names=Array.from({length:32},(_,i)=>i===0?'A':'book'+i);
    const result=await scanWorldbooksForEntryGroups(names,opts({strategy:'smart',maxConcurrency:4}));
    assert.equal(result.nextIndex,32);assert.equal(requests,32);assert.equal(peak,4);
});

test('R21-20#6: global chunk budget; collapse/cancel rejects stale frame and preserves round robin', ()=>{
    let id=0; const frames=new Map();
    const runtime={requestAnimationFrame:fn=>{frames.set(++id,fn);return id;},cancelAnimationFrame:n=>frames.delete(n)};
    const queue=createWorldbookListQueue({batchSize:48,runtime}), mounted=[];
    const rows=Array.from({length:100},(_,i)=>i);
    queue.enqueue('a',rows,{append:items=>mounted.push(...items.map(i=>'a'+i))});
    queue.enqueue('b',rows,{append:items=>mounted.push(...items.map(i=>'b'+i))});
    const run=()=>{const [key,fn]=frames.entries().next().value;frames.delete(key);fn();};
    assert.equal(mounted.length,0);run();
    assert.equal(mounted.length,48);assert(mounted.includes('a23'));assert(mounted.includes('b23'));
    queue.cancel('a');run();assert.equal(mounted.filter(x=>x.startsWith('a')).length,24);
    const stale=frames.values().next().value;
    queue.cancelAll();stale?.();
    assert.equal(frames.size,0);assert.equal(queue.pending,0);
});

test('R21-20#6: closing a retained modal cancels queued rows even before the next RAF', ()=>{
    let callback, disconnected=0, frame;
    const runtime={ requestAnimationFrame:fn=>{frame=fn;return 1;},cancelAnimationFrame(){frame=null;},
        MutationObserver:class { constructor(cb){callback=cb;}observe(){}disconnect(){disconnected++;} } };
    const queue=createModalFoldQueue({runtime});
    const root={hidden:false}, body={isConnected:true,querySelector:()=>({})};
    queue.enqueue('g',Array.from({length:100},(_,i)=>i),{append:()=>assert.fail('stale mount')});
    queue.watch(body,root);
    const stale=frame;
    root.hidden=true;callback();
    assert.equal(queue.pending,0);assert.equal(frame,null);assert.equal(disconnected,1);stale();
});

test('R21-20#6: debounced folds merge changes into latest stage, not a stale full snapshot', ()=>{
    const config={name:'original',groups:[{id:'a',collapsed:false},{id:'b',collapsed:false}],ungroupedCollapsed:false};
    let owner={}, fn=null, writes=0;
    const runtime={setTimeout(cb){fn=cb;return 1;},clearTimeout(){fn=null;}};
    const store=createDeferredGroupFoldStore({readSettings:()=>({}),readConfig:()=>structuredClone(config),
        writeConfig:(_,name,next)=>{assert.equal(name,'book');Object.assign(config,next);writes++;},
        getOwner:()=>owner,ungroupedId:'ungrouped',runtime});
    const originalOwner=owner;owner=undefined;assert.equal(store.read({},'book').groups[0].collapsed,false);owner=originalOwner;
    store.enqueue('book',[['a',true]]);store.enqueue('book',[['b',true],['a',false]]);
    assert.equal(writes,0);assert.equal(store.read({},'book').groups[1].collapsed,true);
    config.name='edited during debounce';config.groups.push({id:'new',collapsed:false});fn();
    assert.equal(writes,1);assert.equal(config.name,'edited during debounce');assert.deepEqual(config.groups.map(g=>g.collapsed),[false,true,false]);
    store.enqueue('book',[['a',true]]);owner={};fn();assert.equal(writes,1,'disable/owner replacement invalidates old writes');
});

test('R21-20#6 / R21-16: locked iOS fallback and active label/copy hook', ()=>{
    const css=readFileSync(new URL('../src/entry-groups/native-view.css',import.meta.url),'utf8');
    assert.match(css,/@supports \(-webkit-touch-callout: none\)\s*\{[\s\S]*?content-visibility: visible/);
    assert.match(css,/\.weg-entry-row:not\(\.is-expanded\)\s*\{\s*content-visibility: auto/);
    const source=readFileSync(new URL('../src/entry-groups/panel-entries.js',import.meta.url),'utf8');
    assert.match(source,/batchToggle\.classList\.toggle\('is-active', panel\.batchMode\)/);
    assert.match(source,/panel\.batchMode \? '退出批量' : '批量'/);
    assert.match(source,/data-weg-acc-action="copy-content" data-weg-copy-content/);
});

// Run explicitly with WBO_W2B_BROWSER=1; Node full tests need no browser dependency.
test('R21 Chromium: live entry-group fold, dirty DOM, selection, in-place bulk and common picker', {skip:process.env.WBO_W2B_BROWSER !== '1'}, async () => {
    const {createRequire}=await import('node:module');
    const {readFile}=await import('node:fs/promises');
const require = createRequire(import.meta.url);
const { chromium } = process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
const prefix = '/scripts/extensions/third-party/worldbook-organizer/';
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
                extensionSettings:{worldbook_organizer:{nativeDropdownEnhanceEnabled:false,entryGroupsEnabled:true,autoScanNewCharacters:false,showNativeTokenBtn:true,uiStyle:'classic',groups:[{id:'g',name:'测试组'}],assignments:{'甲书':'g'},themeMode:'light'},worldbook_entry_groups:{books:{'甲书':{groups:[{id:'g1',name:'大组一',collapsed:true},{id:'g2',name:'大组二',collapsed:false}],assignments:Object.fromEntries(Array.from({length:240},(_,i)=>[String(i),i<120?'g1':'g2']))}}}},
                characters:[{avatar:'fixture.png',name:'测试角色',data:{extensions:{}}}],world_names:['甲书','乙书','丙书'],powerUserSettings:{},
                chat:[],saveSettingsDebounced(){window.saveCalls++;},getRequestHeaders(){return {'Content-Type':'application/json'};},
                getTokenCountAsync: async text=>{window.tokenCalls++;return String(text).length;},
            };
            window.saveCalls=0; window.tokenCalls=0; window.host=ctx; window.SillyTavern={getContext:()=>ctx};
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
                const data=pathname.includes('worldinfo/get')?{entries:Object.fromEntries(Array.from({length:240},(_,uid)=>[uid,{uid,comment:'条目'+uid,content:'正文'+uid,key:[],keysecondary:[],disable:false,order:uid,displayIndex:uid,constant:false,selective:true}]))}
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

        await page.waitForFunction(()=>document.documentElement.getAttribute('data-wbo-entry-groups')==='active');
        await page.evaluate(()=>window.dispatchEvent(new CustomEvent('weg:open-panel',{detail:{worldName:'甲书'}})));
        await page.waitForSelector('[data-weg-group-header="g1"]');
        if (width===390 && await page.locator('.weg-group-nav-prefix').count()) {
            const overflow=await page.evaluate(()=>{
                const nav=document.getElementById('weg-group-navigation'), list=document.getElementById('weg-group-nav-list');
                nav.style.width='310px';
                const style=getComputedStyle(nav), available=nav.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
                const prefixWidth=nav.querySelector('.weg-group-nav-prefix').getBoundingClientRect().width;
                const pills=[...list.children], gap=parseFloat(getComputedStyle(list).columnGap)||0;
                const target=(available-prefixWidth/2-gap)/pills.length;
                pills.forEach(pill=>{pill.style.width=target+'px';pill.style.maxWidth='none';});
                return {prefixWidth,available};
            });
            assert(overflow.prefixWidth>0);
            await page.waitForFunction(()=>!document.getElementById('weg-group-nav-expand').hidden);
            await page.evaluate(()=>{const nav=document.getElementById('weg-group-navigation');nav.style.removeProperty('width');for(const pill of nav.querySelectorAll('[data-weg-group-nav]')){pill.style.removeProperty('width');pill.style.removeProperty('max-width');}});
        }
        const first=await page.evaluate(()=>{
            const card=document.querySelector('[data-weg-group-card="g1"]');
            const header=card.querySelector('[data-weg-group-header]');
            window.firstHeader=header;
            window.beforeSave=saveCalls;
            header.click();
            return { count:card.querySelectorAll('[data-weg-entry-item]').length, collapsed:card.classList.contains('is-collapsed'), saves:saveCalls-beforeSave };
        });
        assert.equal(first.collapsed,false);
        assert(first.count>0&&first.count<=24,'first frame bounded: '+JSON.stringify(first));
        assert.equal(first.saves,0,'DOM precedes settings write');
        await page.waitForFunction(()=>document.querySelector('[data-weg-group-card="g1"]').querySelectorAll('[data-weg-entry-item]').length===120);
        await page.locator('[data-weg-entry-row="0"] .weg-entry-main, [data-weg-entry-row="0"] .weg-row-main').first().click();
        const editor=page.locator('[data-weg-acc-uid="0"] [data-weg-acc-field="content"]');
        await editor.fill('必须保存的草稿');
        await page.locator('.weg-batch-toggle').click();
        await page.locator('[data-weg-entry-row="1"]').click();
        assert(await page.locator('[data-weg-entry-row="1"]').evaluate(el=>el.classList.contains('is-batch-selected')));
        const anchorDelta = await page.evaluate(()=>{
            window.dirtyNode=document.querySelector('[data-weg-acc-uid="0"]');
            const body=document.getElementById('weg-body'), header=document.querySelector('[data-weg-group-header="g1"]');
            body.scrollTop=200;
            const before=header.getBoundingClientRect().top-body.getBoundingClientRect().top;
            header.click();
            return Math.abs(header.getBoundingClientRect().top-body.getBoundingClientRect().top-before);
        });
        assert(anchorDelta<=3,'collapse must preserve header viewport offset: '+anchorDelta);
        const collapsed=await page.evaluate(()=>{
            const card=document.querySelector('[data-weg-group-card="g1"]');
            return {count:card.querySelectorAll('[data-weg-entry-item]').length, dirty:card.querySelector('[data-weg-acc-uid="0"]')===dirtyNode, hidden:card.querySelector('.weg-entry-list')?.hidden, header:card.querySelector('[data-weg-group-header]')===firstHeader};
        });
        assert.deepEqual(collapsed,{count:1,dirty:true,hidden:true,header:true});
        await page.evaluate(()=>document.querySelector('[data-weg-group-header="g1"]').click());
        await page.waitForFunction(()=>document.querySelector('[data-weg-group-card="g1"]').querySelectorAll('[data-weg-entry-item]').length===120);
        assert.equal(await editor.inputValue(),'必须保存的草稿');
        assert(await page.evaluate(()=>document.querySelector('[data-weg-acc-uid="0"]')===dirtyNode));
        assert(await page.locator('[data-weg-entry-row="1"]').evaluate(el=>el.classList.contains('is-batch-selected')));
        // All collapse/expand cannot replace group headings or dirty editor nodes.
        await page.evaluate(()=>{
            window.heads=[...document.querySelectorAll('[data-weg-group-header]')];
            document.getElementById('weg-collapse-all').click();
        });
        assert(await page.evaluate(()=>heads.every(el=>el.isConnected&&el.closest('.weg-group-card').classList.contains('is-collapsed'))));
        await page.evaluate(()=>document.getElementById('weg-collapse-all').click());
        await page.waitForFunction(()=>heads.every(el=>el.isConnected&&!el.closest('.weg-group-card').classList.contains('is-collapsed')));
        assert.equal(await editor.inputValue(),'必须保存的草稿');
        assert(await page.evaluate(()=>document.querySelector('[data-weg-acc-uid="0"]')===dirtyNode));
        assert.equal(await page.locator('.weg-batch-toggle').getAttribute('aria-pressed'),'true');
        assert(await page.locator('.weg-batch-toggle').evaluate(el=>el.classList.contains('is-active')&&el.textContent.includes('退出批量')));
        assert.equal(await page.locator('[data-weg-copy-content]').count(),1);
        // Shared picker exercises real DOM and generation-cancel on group switch.
        const picker=await page.evaluate(async prefix=>{
            const {mountWorldbookPickerList}=await import(prefix+'src/worldbook-picker-list.js');
            const pills=document.createElement('div'), list=document.createElement('div');
            document.body.append(pills,list);
            const picker=mountWorldbookPickerList({pills,list,groups:[{id:'a',label:'甲',items:Array.from({length:300},(_,i)=>'A'+i)},{id:'b',label:'乙',items:['B0','B1']}],activeGroupId:'a',renderItem:item=>{const el=document.createElement('div');el.textContent=item;return el;}});
            const first=list.childElementCount;
            pills.querySelector('[data-wbo-picker-group="b"]').click();
            await new Promise(r=>setTimeout(r,100));
            const second=[...list.children].map(el=>el.textContent);
            picker.dispose();return {first,second,cleared:list.childElementCount};
        },prefix);
        assert.deepEqual(picker,{first:24,second:['B0','B1'],cleared:0});
        assert.deepEqual(errors,[]);
        await page.waitForTimeout(150);
        console.log(JSON.stringify({width,first: first.count,retainedDirty:collapsed.count,reopened:120,bulkHeaders:true,picker:true,anchorDelta,saves:await page.evaluate(()=>saveCalls)}));
        await page.close();
    }
} finally { await browser.close(); }
});
