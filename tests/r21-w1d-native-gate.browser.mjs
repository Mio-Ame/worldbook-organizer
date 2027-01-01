// Real Chromium + jQuery Select2. Host layout reproduces the two reported
// third-party contracts without loading or altering third-party plugins.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { STYLE_SHEETS } from '../src/style-manifest.js';
const baselineMode = process.env.WBO_W1D_BASELINE === '1';
const require = createRequire(import.meta.url);
const { chromium } = process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });

async function fixture({ width = 390, wide = true, mobile = width < 700, mode = 'external', track = false } = {}) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile });
    const errors = [], nativeRequests = [];
    page.on('request', request => { if (/\/styles\/3[01]-/.test(new URL(request.url()).pathname)) nativeRequests.push(request.url()); });
    page.on('pageerror', e => errors.push(e.message));
    if (track) await page.addInitScript(() => {
        const observers = new Map(), timers = new Map(), listeners = new Map();
        const owned = () => (new Error().stack || '').split('\n').some(line => /\/src\/(native-filter(?:\/|\.js)|core\/env\.js)/.test(line));
        for (const key of ['MutationObserver','ResizeObserver']) {
            const Original=window[key];
            if (!Original) continue;
            window[key]=class extends Original {
                constructor(cb){super(cb);this.wboOwned=owned();}
                observe(...args){if(this.wboOwned) observers.set(this,new Error().stack.split('\n').slice(1,4).join('\n'));return super.observe(...args);}
                disconnect(){observers.delete(this);return super.disconnect();}
            };
        }
        for(const [start,stop] of [['setTimeout','clearTimeout'],['setInterval','clearInterval'],['requestAnimationFrame','cancelAnimationFrame']]){
            const begin=window[start],end=window[stop];
            window[start]=function(fn,...args){
                if(!owned()||typeof fn!=='function')return begin.call(this,fn,...args);
                let id;const origin=new Error().stack.split('\n').slice(1,4).join('\n');
                id=begin.call(this,(...cb)=>{if(start!=='setInterval')timers.delete(id);return fn(...cb);},...args);
                timers.set(id,origin);return id;
            };
            window[stop]=function(id){timers.delete(id);return end.call(this,id);};
        }
        const add=EventTarget.prototype.addEventListener, remove=EventTarget.prototype.removeEventListener;
        EventTarget.prototype.addEventListener=function(type,fn,options){
            if((this===window||this===document||this===document.body)&&owned()&&fn){
                const capture=typeof options==='boolean'?options:Boolean(options?.capture);
                if(!options?.once && !options?.signal?.aborted && ![...listeners.values()].some(r=>r.target===this&&r.type===type&&r.fn===fn&&r.capture===capture)){
                    const token={};listeners.set(token,{target:this,type,fn,capture,signal:options?.signal});
                    options?.signal?.addEventListener('abort',()=>listeners.delete(token),{once:true});
                }
            }
            return add.call(this,type,fn,options);
        };
        EventTarget.prototype.removeEventListener=function(type,fn,options){
            const capture=typeof options==='boolean'?options:Boolean(options?.capture);
            for(const [token,r] of listeners)if(r.target===this&&r.type===type&&r.fn===fn&&r.capture===capture)listeners.delete(token);
            return remove.call(this,type,fn,options);
        };
        window.wboResources=()=>({observers:[...observers.values()],timers:[...timers.values()],listeners:[...listeners.values()].map(x=>x.type)});
    });
    await page.route('**/*', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({contentType:'text/html', body:
            '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
            STYLE_SHEETS.filter(s=>baselineMode || !/styles\/3[01]-/.test(s)).map(s => '<link rel="stylesheet" data-wbo-style-rank="'+(200+STYLE_SHEETS.indexOf(s))+'" href="/'+s+'">').join('') +
            '<style>body{margin:8px}#WorldInfo{width:100%;font-size:16px}#world_popup .flex-container{display:flex;flex-wrap:wrap;align-items:center;gap:4px;width:100%}' +
            '#world_popup button.menu_button{flex:0 0 32px;width:32px;height:30px}#world_popup select{height:32px;min-width:0}#world_popup .select2-container{max-width:100%}</style>' +
            '<div id="WorldInfo" class="openDrawer"><div id="WIMultiSelector"><select id="world_info" multiple></select></div><div id="world_popup"><div class="flex-container" id="host-row">' +
            '<button id="world_create_button" class="menu_button">+</button><select id="world_editor_select"></select>' +
            '<button id="world_import_button" class="menu_button">I</button>' +
            Array.from({length:7}, (_,i)=>'<button class="menu_button">B'+i+'</button>').join('') +
            '</div></div></div>'});
        if (!/^\/(src|styles)\/[\w./-]+\.(css|js)$/.test(path)) return route.abort();
        return route.fulfill({body: await readFile(new URL('..'+path, import.meta.url)),contentType:path.endsWith('.css')?'text/css':'text/javascript'});
    });
    await page.goto('http://fixture.local/');
    await page.addScriptTag({path: require.resolve('jquery')});
    await page.addScriptTag({path: require.resolve('select2/dist/js/select2.js')});
    await page.addStyleTag({path: require.resolve('select2/dist/css/select2.css')});
    await page.evaluate(async ({wide,mode,baselineMode}) => {
        const core = await import('/src/core.js');
        const native = await import('/src/native-filter.js');
        const names = ['伙伴们，开武魂！完整长世界书名😎😎','乙书','丙书','丁书'];
        const settings = core.normalizeSettings({dropdownGroupFilterMode:mode,groups:[{id:'a',name:'甲组'},{id:'b',name:'乙组'}],assignments:{[names[0]]:'a','乙书':'a','丙书':'b','丁书':'b'}});
        window.SillyTavern = {getContext:()=>({world_names:names,getWorldInfoNames:()=>names,characters:[],powerUserSettings:{},extensionSettings:{worldbook_organizer:settings},saveSettingsDebounced(){}})};
        const cls = core.classifyWorldbooks({worldNames:names,settings,bindingMap:new Map()});
        const sel = document.getElementById('world_editor_select'), row=document.getElementById('host-row');
        for(const s of [sel,document.getElementById('world_info')]) for(const [i,n] of names.entries()) s.add(new Option(n,String(i)));
        sel.value='0';
        const initSelect2 = () => {
            $(sel).select2({width:wide?'100%':'100px'});
            return $(sel).data('select2');
        };
        const host = initSelect2();
        window.fixture = {sel,row,settings,cls,host,native, initSelect2, width:()=>$(sel).data('select2').$container[0].getBoundingClientRect().width,
            probe:()=>({width:$(sel).data('select2').$container[0].getBoundingClientRect().width,row:row.getBoundingClientRect().width,
                paired:sel.classList.contains('wbo-ext-paired-select'),adjacent:sel.nextElementSibling===$(sel).data('select2').$container[0],
                flex:getComputedStyle($(sel).data('select2').$container[0]).flexBasis,
                options:[...sel.options].map(o=>o.textContent),value:sel.value,
                patched:$(sel).data('select2').options.options.matcher!==host.options.options.matcher})};
        if (!baselineMode) {
        const {createNativeEnhanceGate} = await import('/src/core/native-host-actions.js');
        const {mountNativeDropdownStyles,unmountNativeDropdownStyles}=await import('/src/style-loader.js');
        const gate = createNativeEnhanceGate({
            loadNative:()=>Promise.resolve(native),
            mountStyles:signal=>mountNativeDropdownStyles({signal,version:'fixture',baseUrl:location.href}),
            unmountStyles:()=>unmountNativeDropdownStyles(),
            updateContext:(c,s,enabled)=>native.setNativeFilterContext(c,s,{enabled}),
        });
        fixture.gate = gate;
        }
        window.fixture.originalMatcher = host.options.options.matcher;
        window.fixture.originalWidth = fixture.width();
        window.fixture.cfm = () => {
            const btn=document.createElement('button');btn.className='cfm-nf-btn menu_button fa-folder-tree';btn.dataset.nfType='worldinfo';sel.after(btn);return btn;
        };
        window.fixture.rebuild = () => {
            $(sel).select2('destroy');
            return initSelect2();
        };
    }, {wide,mode,baselineMode});
    return {page,errors,nativeRequests};
}

try {
    if (baselineMode) {
        // Run this branch from the pre-fix checkout (copy this fixture there).
        const {page,errors}=await fixture();
        try {
            const baseline=await page.evaluate(()=>{
                const f=fixture, before=f.probe();
                f.native.applyAllNativeWorldFilters(f.cls,f.settings,{force:true});
                const compressed=f.probe(),cfm=f.cfm(),broken=f.probe(),fresh=f.rebuild(),matcher=fresh.options.options.matcher;
                f.native.applyAllNativeWorldFilters(f.cls,f.settings,{force:true});
                return {before,compressed,broken,rebuild:{...f.probe(),repatched:fresh.options.options.matcher!==matcher,cfm:cfm.isConnected}};
            });
            assert.ok(baseline.before.width>=baseline.before.row*.9);
            assert.ok(baseline.compressed.width<baseline.compressed.row*.65);
            assert.equal(baseline.broken.adjacent,false);
            assert.equal(baseline.rebuild.repatched,false);
            assert.equal(baseline.rebuild.cfm,true);
            assert.deepEqual(errors,[]);
            console.log('BASELINE',JSON.stringify(baseline));
        } finally {await page.close();}
    } else {
    for (const width of [375,390,440,1280]) for (const mode of ['inline','external','drilldown']) {
        for (const wide of [true,false]) {
            const {page,errors,nativeRequests}=await fixture({width,wide,mode});
            assert.equal(nativeRequests.length,0,'cold fixture may not fetch protected native CSS');
            try {
                const result=await page.evaluate(async ({wide})=>{
                    const f=fixture;
                    const original=f.probe();
                    const initialInstance=$(f.sel).data('select2');
                    const initialMatcher=initialInstance.options.options.matcher;
                    let changes=0; $(f.sel).on('change.hostFixture',()=>changes++);
                    const refresh=()=>f.gate.sync(f.cls,f.settings,{onUpstreamChanged:()=>void f.gate.sync(f.cls,f.settings,{force:true})});
                    f.settings.nativeDropdownEnhanceEnabled=false;
                    await refresh();
                    const coldOff={...f.probe(),sheets:document.querySelectorAll('[data-wbo-native-dropdown-style]').length};
                    f.settings.nativeDropdownEnhanceEnabled=true;
                    if (!await refresh()) throw Error('gate failed to enable');
                    const on={...f.probe(),sheets:document.querySelectorAll('[data-wbo-native-dropdown-style]').length,
                        patched:initialInstance.options.options.matcher!==initialMatcher,
                        overlay:document.getElementById('wbo-mobile-editor-trigger')?.parentElement===initialInstance.$container[0]};
                    const cfm=f.cfm();
                    // CFM inserts its button between select and bound Select2; it later detaches/reattaches options and rebuilds.
                    const broken=f.probe();
                    const detached=[...f.sel.options].find(o=>o.value==='3');detached.remove();
                    const fresh=f.rebuild();
                    const matcher=fresh.options.options.matcher;
                    await refresh();
                    await new Promise(r=>setTimeout(r,80));
                    const rebuilt={...f.probe(),repatched:fresh.options.options.matcher!==matcher,
                        overlay:document.getElementById('wbo-mobile-editor-trigger')?.parentElement===fresh.$container[0]};
                    const globalButton=document.createElement('button');globalButton.dataset.nfType='global';globalButton.className='cfm-nf-btn';document.querySelector('#WIMultiSelector').append(globalButton);
                    const modal=document.createElement('div');modal.className='wbo-modal-overlay';const inner=document.createElement('select');inner.add(new Option('乙书','1'));inner.add(new Option('丙书','2'));modal.append(inner);document.body.append(modal);
                    const grouped=await import('/src/native-filter/grouped-select-control.js');
                    grouped.attachGroupedSelectControl(inner);
                    const innerControl=grouped.groupedSelectControls.get(inner);
                    innerControl.trigger.click();
                    f.settings.nativeDropdownEnhanceEnabled=false;
                    await refresh();
                    await new Promise(r=>setTimeout(r,80));
                    const off={...f.probe(),sheets:document.querySelectorAll('[data-wbo-native-dropdown-style]').length,
                        attr:document.documentElement.hasAttribute('data-wbo-native-enhance'),
                        sameInstance:$(f.sel).data('select2')===fresh,restored: fresh.options.options.matcher===matcher,
                        cfm:cfm.isConnected,globalButton:globalButton.isConnected, internal:innerControl.trigger.isConnected,
                        open:innerControl.trigger.getAttribute('aria-expanded'),
                        residue:document.querySelectorAll('#WorldInfo .wbo-ext-group-trigger,#WorldInfo .wbo-editor-trigger-anchor,#WorldInfo .wbo-ext-paired-select,#WorldInfo .wbo-mobile-trigger-host,#WorldInfo .wbo-editor-wide-anchor,#WorldInfo .wbo-ext-editor-display').length};
                    $(f.sel).val('1').trigger('change');
                    off.hostChanges=changes;
                    f.sel.value='0';$(f.sel).trigger('change.select2');
                    grouped.detachGroupedSelectControl(inner); modal.remove();
                    f.sel.append(detached);
                    const freshAgain=f.rebuild();
                    f.settings.nativeDropdownEnhanceEnabled=true;
                    await refresh();
                    const reon={...f.probe(),sheets:document.querySelectorAll('[data-wbo-native-dropdown-style]').length,
                        sameInstance:$(f.sel).data('select2')===freshAgain};
                    f.gate.dispose();
                    return {original,coldOff,on,broken,rebuilt,off,reon};
                },{wide});
                const {original,coldOff,on,broken,rebuilt,off,reon}=result;
                console.log(width,mode,wide?'wide':'compact',JSON.stringify(result));
                assert.equal(coldOff.sheets,0);
                assert.equal(on.sheets,2);
                assert.ok(on.patched);
                assert.equal(broken.adjacent,false);
                assert.ok(rebuilt.repatched);
                if(width<700) assert.ok(rebuilt.overlay);
                assert.equal(off.sheets,0);
                assert.equal(off.attr,false);
                assert.equal(off.residue,0);
                assert.equal(off.sameInstance,true);
                assert.equal(off.restored,true);
                assert.ok(off.cfm && off.globalButton && off.internal);
                assert.equal(off.open,'true');
                assert.equal(off.options.length,3);
                assert.equal(off.value,'0');
                assert.equal(off.hostChanges,1);
                assert.equal(reon.options.length,4);
                assert.equal(reon.sheets,2);
                assert.equal(reon.sameInstance,true);
                for(const measurement of [on,broken,rebuilt,off,reon]){
                    if(wide) assert.ok(measurement.width>=measurement.row*.9,JSON.stringify(measurement));
                    else assert.ok(Math.abs(measurement.width-original.width)<=2,JSON.stringify(measurement));
                }
                assert.deepEqual(errors,[]);
            } finally {await page.close();}
        }
    }
    // Stress the actual gate with CFM first, then late host layout changes.
    const {page,errors}=await fixture({width:390,wide:false,mode:'external',track:true});
    try {
        const stress=await page.evaluate(async()=>{
            const f=fixture,btn=f.cfm(),ready=()=>f.gate.sync(f.cls,f.settings,{onUpstreamChanged:()=>void ready()});
            // The third-party filter may be active before WBO ever starts.
            [...f.sel.options].find(o=>o.value==='3').remove();
            const foreignGroup=document.createElement('optgroup');foreignGroup.label='CFM preserved group';
            foreignGroup.append(...[...f.sel.options].filter(o=>o.value==='1'||o.value==='2'));f.sel.append(foreignGroup);
            window.foreignGroup=foreignGroup;

            f.settings.nativeDropdownEnhanceEnabled=false;
            await ready();
            const cold=wboResources();
            for(let i=0;i<3;i++){
                f.settings.nativeDropdownEnhanceEnabled=true;
                if(!await ready())throw Error('enable failed');
                f.settings.nativeDropdownEnhanceEnabled=false;
                await ready();
            }
            const switches=[];
            for(let i=0;i<10;i++){
                f.settings.nativeDropdownEnhanceEnabled=i%2===0;
                switches.push(ready());
            }
            await Promise.all(switches);
            await new Promise(r=>setTimeout(r,250));
            const fast={sheets:document.querySelectorAll('[data-wbo-native-dropdown-style]').length,resources:wboResources()};
            f.settings.nativeDropdownEnhanceEnabled=true;
            await ready();
            const active=wboResources();
            $(f.sel).data('select2').$container[0].style.width='100%';
            f.row.style.fontSize='22px';
            document.documentElement.style.setProperty('--SmartThemeBlurTintColor','rgba(40,40,40,1)');
            return {cold,fast,active,wide:f.probe(),cfm:btn.isConnected};
        });
        const trigger=page.locator('#wbo-mobile-editor-trigger');
        await trigger.tap();
        await page.locator('#wbo-mobile-picker-overlay').waitFor();
        await page.setViewportSize({width:844,height:390});
        await page.waitForTimeout(100);
        const final=await page.evaluate(async()=>{
            const f=fixture, rotated=f.probe();
            f.settings.dropdownGroupFilterMode='native';
            await f.gate.sync(f.cls,f.settings);
            await new Promise(r=>setTimeout(r,250));
            return {rotated,foreignGroup:foreignGroup.parentElement===f.sel,foreignOrder:[...f.sel.options].map(o=>o.value),resources:wboResources(),sheets:document.querySelectorAll('[data-wbo-native-dropdown-style]').length,
                residue:document.querySelectorAll('#WorldInfo [class*="wbo-mobile-trigger"],#WorldInfo .wbo-ext-group-trigger').length};
        });
        console.log('STRESS',JSON.stringify({stress,final}));
        assert.equal(stress.fast.sheets,0);
        assert.ok(stress.active.observers.length>0 && stress.active.listeners.length>0, 'resource tracker sees running native scope');
        assert.ok(stress.cfm);
        assert.ok(stress.wide.width>=stress.wide.row*.9);
        assert.ok(final.rotated.width>=final.rotated.row*.9);
        assert.equal(final.sheets,0);
        assert.equal(final.foreignGroup,true);
        assert.deepEqual(final.foreignOrder,['0','1','2']);
        assert.equal(final.residue,0);
        for (const snapshot of [stress.cold,stress.fast.resources,final.resources]) {
            assert.deepEqual(snapshot.observers,[]);
            assert.deepEqual(snapshot.timers,[]);
            assert.deepEqual(snapshot.listeners,[]);
        }
        assert.deepEqual(errors,[]);
    } finally {await page.close();}
    }
} finally {await browser.close();}
