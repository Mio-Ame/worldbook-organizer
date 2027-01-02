// Real Chromium fixture: synthetic host structure, actual plugin modules and Select2.
// It does not claim WKWebView / physical-device acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const { chromium } = process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:8px}#WorldInfo{width:100%}.flex-container{display:flex;flex-wrap:wrap;gap:4px}.menu_button{min-width:30px;min-height:30px}.closedDrawer{display:none}</style>
<div id="chat"></div><div id="WorldInfo" class="openDrawer">
<div id="WIMultiSelector"><div class="range-block-range"><select id="world_info" multiple></select></div></div>
<div id="world_popup"><div class="flex-container" id="editor-row"><button id="world_create_button">+</button><select id="world_editor_select"></select><button id="world_import_button">I</button></div></div></div>`;
async function fixture(width, t) {
    const page = await browser.newPage({ viewport:{width,height:844},isMobile:width<700,hasTouch:width<700 });
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*', async route=>{
        const path=new URL(route.request().url()).pathname;
        if(path==='/') return route.fulfill({contentType:'text/html', body:html});
        if(!/^\/(src|styles)\/[\w./-]+\.(css|js)$/.test(path)) return route.abort();
        return route.fulfill({body:await readFile(new URL('..'+path,import.meta.url)),contentType:path.endsWith('.css')?'text/css':'text/javascript'});
    });
    await page.goto('http://fixture.local/');
    await page.addScriptTag({path:require.resolve('jquery')});
    await page.addScriptTag({path:require.resolve('select2/dist/js/select2.js')});
    await page.addStyleTag({path:require.resolve('select2/dist/css/select2.css')});
    t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
    return page;
}
test('drawer sharing, replacement and character replacement dialog independent of drawer', async t=>{
    const page=await fixture(390,t);
    const result=await page.evaluate(async()=>{
        const {onWorldInfoDrawerActiveChange}=await import('/src/core/drawer-lifecycle.js');
        const {watchCharacterReplaceDialogs}=await import('/src/character-replace-dialog.js');
        const a=[],b=[];const offA=onWorldInfoDrawerActiveChange(v=>a.push(v)),offB=onWorldInfoDrawerActiveChange(v=>b.push(v));
        const frame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const old=document.getElementById('WorldInfo');old.className='closedDrawer';await frame();
        let mountCount=0;
        const abort=new AbortController();
        watchCharacterReplaceDialogs(abort.signal, (dialog,controls)=>{mountCount++;const row=document.createElement('div');row.className='fixture-replace';controls.append(row);return row;});
        const chat=document.getElementById('chat');
        for(let i=0;i<500;i++)chat.append(document.createElement('span'));
        const dlg=document.createElement('dialog');
        dlg.innerHTML='<div class="popup-controls"><button>Replace with file</button><button>Replace with URL</button><button>Cancel</button></div>';
        document.body.append(dlg);dlg.showModal();await frame();
        const mountedWhileClosed=!!dlg.querySelector('.fixture-replace');
        dlg.close();await frame();
        const detached=!dlg.querySelector('.fixture-replace');
        const replacement=old.cloneNode(true);replacement.className='openDrawer';old.replaceWith(replacement);await frame();
        offA();replacement.className='closedDrawer';await frame();offB();
        const before=b.length;replacement.className='openDrawer';await frame();
        abort.abort();dlg.remove();
        return {a,b,before,mountedWhileClosed,detached,mountCount};
    });
    assert.deepEqual(result.a,[true,false,true]);
    assert.deepEqual(result.b,[true,false,true,false]);
    assert.equal(result.before,result.b.length);
    assert.equal(result.mountedWhileClosed,true);assert.equal(result.detached,true);assert.equal(result.mountCount,1);
});
for(const width of [390,1280]) test(`CFM structural opt-out keeps host Select2 rebuild and group-mode independent at ${width}px`,async t=>{
    const page=await fixture(width,t);
    const result=await page.evaluate(async()=>{
        const core=await import('/src/core.js');
        const native=await import('/src/native-filter.js');
        const settings=core.normalizeSettings({cfmCompatMode:true,dropdownGroupFilterMode:'external',groups:[{id:'a',name:'A'}],assignments:{Book1:'a'}});
        const names=['Book1','Book2','Book3'];
        window.SillyTavern={getContext:()=>({world_names:names,getWorldInfoNames:()=>names,characters:[],powerUserSettings:{},extensionSettings:{worldbook_organizer:settings},saveSettingsDebounced(){}})};
        const classification=core.classifyWorldbooks({worldNames:names,settings,bindingMap:new Map()});
        const select=document.getElementById('world_editor_select'),global=document.getElementById('world_info');
        for(const s of [select,global])for(const [i,name] of names.entries())s.add(new Option(name,String(i)));
        select.value='1';
        $(select).select2({width:'100%'});$(global).select2();
        const hostButton=document.createElement('button');hostButton.className='menu_button';hostButton.dataset.nfType='worldinfo';hostButton.textContent='Folder';
        select.insertAdjacentElement('afterend',hostButton);
        const hostMatcher=$(select).data('select2').options.options.matcher;
        const items=[...select.options];
        native.setNativeFilterContext(classification,settings);
        native.startNativeObservers(()=>{});
        native.applyAllNativeWorldFilters(classification,settings,{force:true});
        const first={selection:select.value,same:items.every((opt,i)=>select.options[i]===opt),matcher:$(select).data('select2').options.options.matcher===hostMatcher,
            ownTrigger:!!document.getElementById('wbo-mobile-editor-trigger'),editorExtHidden:document.getElementById('wbo-ext-editor-group-trigger')?.hidden,
            globalExt:!!document.getElementById('wbo-ext-global-group-trigger'),foreign:hostButton.isConnected};
        // A vendor filter reconstructs the select with an authoritative subset.
        $(select).select2('destroy');select.options[0].remove();$(select).select2({width:'100%'});
        const newMatcher=$(select).data('select2').options.options.matcher;
        native.applyAllNativeWorldFilters(classification,settings,{force:true});
        const second={count:select.options.length,matcher:$(select).data('select2').options.options.matcher===newMatcher,foreign:hostButton.isConnected};
        // Switching only compatibility OFF must not change the chosen native grouping mode.
        settings.cfmCompatMode=false;
        native.applyAllNativeWorldFilters(classification,settings,{force:true});
        const third={mode:settings.dropdownGroupFilterMode,cfm:settings.cfmCompatMode,hostButton:hostButton.isConnected,
            editorExtHidden:document.getElementById('wbo-ext-editor-group-trigger')?.hidden};
        native.teardownNativeFilters();
        return {first,second,third};
    });
    assert.deepEqual(result.first,{selection:'1',same:true,matcher:true,ownTrigger:false,editorExtHidden:true,globalExt:true,foreign:true});
    assert.deepEqual(result.second,{count:2,matcher:true,foreign:true});
    assert.deepEqual(result.third,{mode:'external',cfm:false,hostButton:true,editorExtHidden:false});
});
test('borrowed cleanup touches registered rows only and restores original inline display',async t=>{
    const page=await fixture(1280,t);
    const result=await page.evaluate(async()=>{
        const mod=await import('/src/native-filter/enhanced-observer-utils.js');
        const root=document.createElement('div');root.className='gr-container-enhanced';
        root.innerHTML='<div class="gr-option" style="display:flex">Row</div><div class="untouched" data-wbo-other="keep"></div>';
        document.body.append(root);
        const row=root.firstElementChild,untouched=root.lastElementChild;
        mod.registerBorrowedNode(root,root);mod.registerBorrowedNode(row,root);
        row.dataset.wboEdited='yes';row.classList.add('wbo-has-pin');
        mod.hideBorrowedDisplay(row,root);
        let hits=0;mod.listenOnBorrowed(row,'click',()=>hits++,false,root);row.click();
        const q=root.querySelectorAll.bind(root);
        root.querySelectorAll=sel=>{if(sel==='*')throw Error('full descendant scan');return q(sel);};
        mod.restoreBorrowedPopover(root);row.click();
        return {hits,display:row.style.display,edited:row.dataset.wboEdited??null,untouched:untouched.dataset.wboOther,pin:row.classList.contains('wbo-has-pin')};
    });
    assert.deepEqual(result,{hits:1,display:'flex',edited:null,untouched:'keep',pin:false});
});


test('4667 books: small fold first row, large groups mutually exclusive, minimize/reopen and independent switch',async t=>{
    const page=await fixture(390,t);
    const result=await page.evaluate(async()=>{
        const {FIRST_FRAME_STYLE_SHEETS}=await import('/src/style-manifest.js');
        await Promise.all(FIRST_FRAME_STYLE_SHEETS.map(path=>new Promise(resolve=>{
            const link=document.createElement('link');link.rel='stylesheet';link.href='/'+path;link.onload=resolve;link.onerror=resolve;document.head.append(link);
        })));
        const {normalizeSettings,classifyWorldbooks,SPECIAL_GROUPS}=await import('/src/core.js');
        const {bindPanelCallbacks}=await import('/src/panel-window.js');
        const manager=await import('/src/panel-manager.js');
        const names=Array.from({length:4667},(_,i)=>'Fixture Book '+i);
        const assignments={}; names.slice(0,687).forEach(name=>assignments[name]='a');
        names.slice(687,1834).forEach(name=>assignments[name]='b');assignments[names[1834]]='small';
        names.slice(1835).forEach(name=>assignments[name]='rest');
        const settings=normalizeSettings({activeFilterGroupId:SPECIAL_GROUPS.DEFAULT,autoScanNewCharacters:false,autoCollapseLargeGroups:true,managerBookShortcuts:['entry-groups'],groups:[
            {id:'a',name:'A',collapsed:true},{id:'b',name:'B',collapsed:true},{id:'small',name:'Small',collapsed:true},{id:'rest',name:'Rest',collapsed:true}],assignments});
        const global=document.getElementById('world_info');
        for(const [i,name] of names.entries())global.add(new Option(name,String(i)));
        let optionScan=0,selectedReads=0;
        const qs=global.querySelectorAll.bind(global);global.querySelectorAll=selector=>{if(selector.includes('option'))optionScan++;return qs(selector);};
        const selectedDescriptor=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'selectedOptions');
        Object.defineProperty(global,'selectedOptions',{get(){selectedReads++;return selectedDescriptor.get.call(this);}});
        const ctx={getWorldInfoNames:()=>names,world_names:names,characters:[],powerUserSettings:{},extensionSettings:{worldbook_organizer:settings},saveSettingsDebounced(){}};
        window.SillyTavern={getContext:()=>ctx};
        const cls=classifyWorldbooks({worldNames:names,settings,bindingMap:new Map()});
        const writes=[];
        bindPanelCallbacks({getState:()=>({settings,classification:cls,bindingMap:new Map(),managerRenderRevision:1,worldNames:names}),onMutation:async opt=>{writes.push(opt);},onRescan:async()=>{}});
        const longTasks=[];const perf=new PerformanceObserver(list=>longTasks.push(...list.getEntries().map(e=>e.duration)));if(PerformanceObserver.supportedEntryTypes.includes('longtask'))perf.observe({type:'longtask',buffered:false});
        manager.openManagerModal();
        const frame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const group=id=>document.querySelector('.wbo-group[data-group-id="'+id+'"]');
        const toggle=id=>group(id).querySelector('[data-action="toggle-group-collapse"]');
        const body=id=>group(id).querySelector('.wbo-group-body');
        const nodeCount=document.querySelector('#wbo-mgr-groups-list').querySelectorAll('*').length;
        await frame();optionScan=selectedReads=0;
        const times=[];let immediate=true;
        for(let i=0;i<8;i++){
            const st=performance.now();toggle('small').click();times.push(performance.now()-st);
            immediate&&=!!body('small')?.querySelector('.wbo-book-row');
            await frame();toggle('small').click();await frame();
        }
        times.sort((a,b)=>a-b);
        toggle('a').click();await frame();toggle('b').click();await frame();
        const exclusive=group('a').classList.contains('is-collapsed')&&!body('a')&&settings.groups.find(g=>g.id==='a').collapsed&&!!body('b');
        const initialPreviewSlots=body('b').querySelectorAll('.wbo-book-preview').length;
        let deleteButtons=body('b').querySelectorAll('[data-action="delete-single-book"]').length;
        // R24 routes the destructive action through the row's More menu. Verify
        // that the actual menu still exposes delete instead of demanding a resident icon.
        if(!deleteButtons){
            const more=body('b').querySelector('[data-action="book-more-menu"]');
            more?.click();await frame();
            deleteButtons=document.querySelectorAll('.wbo-book-more-popover [data-more-act="delete-single-book"]').length;
            more?.click();await frame();
        }
        const inactiveShortcuts=body('b').querySelectorAll('[data-book-shortcut="entry-groups"]').length;
        manager.minimizeManagerModal();
        const minimized=!body('b')&&!group('b').classList.contains('is-collapsed')&&!settings.groups.find(g=>g.id==='b').collapsed;
        manager.openManagerModal();await frame();
        const restored=!!body('b')&&!group('b').classList.contains('is-collapsed');
        settings.autoCollapseLargeGroups=false;
        toggle('a').click();await frame();
        const coexist=!!body('a')&&!!body('b');
        const result={immediate,exclusive,initialPreviewSlots,deleteButtons,inactiveShortcuts,minimized,restored,coexist,optionScan,selectedReads,nodeCount,
            p50:times[Math.floor(times.length*.5)],p95:times[Math.min(times.length-1,Math.floor(times.length*.95))],longTasks:longTasks.length,allFoldOnly:writes.every(w=>w.foldOnly||w.uiOnly)};
        perf.disconnect();manager.teardownPanels();return result;
    });
    console.log('R22-34 manager 4667 fixture:',JSON.stringify(result));
    assert.equal(result.immediate,true);assert.equal(result.exclusive,true);
    assert.equal(result.initialPreviewSlots,0);assert.ok(result.deleteButtons>0);assert.equal(result.inactiveShortcuts,0);
    assert.equal(result.minimized,true);assert.equal(result.restored,true);assert.equal(result.coexist,true);
    assert.equal(result.optionScan,0);assert.equal(result.allFoldOnly,true);
});


test('feature stylesheet HTTP failure blocks readiness and retries at global cascade rank',async t=>{
    const page=await fixture(390,t);
    let fail=true;
    const requested=[];
    page.on('request',r=>{if(/\/styles\/9[0-4]/.test(r.url()))requested.push(new URL(r.url()).pathname);});
    await page.route('**/styles/92-dedup-layout.css*',route=>{if(fail){fail=false;return route.abort();}return route.fallback();});
    const result=await page.evaluate(async()=>{
        const {loadWorkbenchStyles,workbenchStylesReady}=await import('/src/workbench-styles.js');
        const liquid=document.createElement('link');liquid.rel='stylesheet';liquid.dataset.wboLiquidSheet='1';liquid.href='/styles/95-ui-liquid.css';document.head.append(liquid);
        const favorite=await loadWorkbenchStyles('favoritePicker');
        const initial=[...document.querySelectorAll('[data-wbo-workbench-style]')].map(l=>new URL(l.href).pathname);
        const failed=await loadWorkbenchStyles('dedup');
        const readyFailed=workbenchStylesReady('dedup');
        const readyFavorite=workbenchStylesReady('favoritePicker');
        const retried=await loadWorkbenchStyles('dedup');
        const links=[...document.querySelectorAll('[data-wbo-workbench-style]')];
        return {favorite,initial,failed,readyFailed,readyFavorite,retried,paths:links.map(l=>new URL(l.href).pathname),ranks:links.map(l=>Number(l.dataset.wboStyleRank)),liquidLast:liquid===document.head.querySelector('link:last-of-type')};
    });
    assert.deepEqual(result.initial,['/styles/90-stitch-dedup.css','/styles/91-workbench-contrast.css']);
    assert.equal(result.favorite,true);assert.equal(result.failed,false);assert.equal(result.readyFailed,false);assert.equal(result.readyFavorite,true);
    assert.equal(result.retried,true);assert.equal(result.paths.length,4);assert.deepEqual(result.ranks,[300,301,303,304]);assert.equal(result.liquidLast,true);
    assert.equal(requested.filter(p=>p.endsWith('92-dedup-layout.css')).length,2);
    assert.equal(requested.filter(p=>p.endsWith('90-stitch-dedup.css')).length,1);
});
test('native dropdown and structurally recognized host folder filter close each other via owner handlers',async t=>{
    const page=await fixture(1280,t);
    const result=await page.evaluate(async()=>{
        const core=await import('/src/core.js');const native=await import('/src/native-filter.js');
        const names=['A','B'];const settings=core.normalizeSettings({cfmCompatMode:false,dropdownGroupFilterMode:'inline'});
        window.SillyTavern={getContext:()=>({world_names:names,getWorldInfoNames:()=>names,characters:[],powerUserSettings:{},extensionSettings:{worldbook_organizer:settings},saveSettingsDebounced(){}})};
        const classification=core.classifyWorldbooks({worldNames:names,settings,bindingMap:new Map()});
        const select=document.getElementById('world_editor_select'),global=document.getElementById('world_info');
        for(const s of [select,global])for(const [i,name] of names.entries())s.add(new Option(name,String(i)));
        $(select).select2({width:'100%'});$(global).select2();
        const button=document.createElement('button');button.className='menu_button';button.dataset.nfType='worldinfo';button.textContent='Folder';select.insertAdjacentElement('afterend',button);
        let hostPanel,hostCloses=0;button.addEventListener('click',()=>{
            if(hostPanel?.isConnected){hostCloses++;hostPanel.remove();return;}
            hostPanel=document.createElement('div');hostPanel.dataset.nfType='worldinfo';hostPanel.textContent='Host Filter Panel';hostPanel.style.cssText='position:absolute;top:60px;width:180px;height:80px';document.body.append(hostPanel);
        });
        native.setNativeFilterContext(classification,settings);native.startNativeObservers(()=>{});native.applyAllNativeWorldFilters(classification,settings,{force:true});
        $(select).select2('open');
        const opened=$(select).data('select2').isOpen();
        button.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse',isPrimary:true}));button.click();
        const foreignOpen=hostPanel?.isConnected,closedNative=!$(select).data('select2').isOpen();
        $(select).select2('open');
        const hostClosed=!hostPanel?.isConnected;
        native.teardownNativeFilters();
        return {opened,foreignOpen,closedNative,hostClosed,hostCloses,button:button.isConnected};
    });
    assert.deepEqual(result,{opened:true,foreignOpen:true,closedNative:true,hostClosed:true,hostCloses:1,button:true});
});
test.after(async()=>browser.close());
