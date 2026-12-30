import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const repeats = Number(process.env.WBO_PROFILE_SAMPLES || 3);
const probe = process.env.WBO_V22_PROBE && await readFile(process.env.WBO_V22_PROBE,'utf8');
const sizes = (process.env.WBO_PROFILE_SIZES || '20,200,212,4466').split(',').map(Number);
const output = [];
const round = n => Math.round(n * 100) / 100;
function summary(samples) {
    const result = {};
    for (const key of Object.keys(samples[0])) {
        const values = samples.map(s => s[key]).sort((a,b) => a-b);
        const n = values.length;
        result[key] = [round((values[(n-1)>>1] + values[n>>1])/2), round(values[Math.ceil(.95*n)-1]), round(values[n-1])];
    }
    return result;
}

test('R16 C-2b global picker cold and warm matrix', {timeout: 1800000}, async t => {
    const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
    t.after(() => browser.close());
    const errors = [];
    for (const n of sizes) {
        const groups = Array.from({length:10}, (_,i) => ({id:'grp_'+i,name:'分组'+i}));
        const names = Array.from({length:n},(_,i) => '样本'+String(i).padStart(4,'0'));
        const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
        page.on('pageerror', err => errors.push(err.message));
        try {
            await page.route('**/*', async route => {
                const path = new URL(route.request().url()).pathname;
                if (path === '/') return route.fulfill({contentType:'text/html', body:
                    '<!doctype html><meta name="viewport" content="width=device-width"><div id="WorldInfo" class="openDrawer">' +
                    '<div id="WIMultiSelector"><select multiple id="world_info"></select></div>' +
                    '<div id="world_popup"><select id="world_editor_select"></select></div></div>'});
                if (!/^\/(index|src\/[\w./-]+|styles\/[\w./-]+)\.(js|css)$/.test(path)) return route.abort();
                let body = await readFile(new URL('..'+path,import.meta.url),'utf8');
                if (path.endsWith('/global-dropdown.js')) {
                    for (const [key,begin,end] of [
                        ['index','const reuse = selection?.fold','previousLayout = { rows: ordered'],
                        ['hydrate','const visible = decorateVisibleRows(visualRows, true);','// Host-rendered search rows'],
                    ]) {
                        assert.ok(body.includes(begin) && body.includes(end));
                        body = body.replace(begin, 'const t'+key+' = window.measureOpen && performance.now(); '+begin)
                            .replace(end,'if (window.measureOpen) window.measureOpen.'+key+' += performance.now()-t'+key+'; '+end);
                    }
                }
                return route.fulfill({body,
                    contentType:path.endsWith('.css')?'text/css':'text/javascript'});
            });
            await page.goto('http://fixture.local/');
            await page.addScriptTag({path:require.resolve('jquery')});
            await page.addScriptTag({path:require.resolve('select2/dist/js/select2.js')});
            await page.addStyleTag({path:require.resolve('select2/dist/css/select2.css')});
            await page.evaluate(async ({names,groups}) => {
                const s = document.querySelector('#world_info');
                s.innerHTML = names.map((name,i)=>'<option value="'+i+'">'+name+'</option>').join('');
                document.querySelector('#world_editor_select').innerHTML = '<option></option>'+s.innerHTML;
                $(s).select2({placeholder:'Choose',allowClear:true,width:'100%',closeOnSelect:false});
                const settings = {showNativeOptgroups:true,autoScanNewCharacters:false,dropdownGroupFilterMode:'external',
                    groups,assignments:Object.fromEntries(names.map((name,i)=>[name,'grp_'+(i%10)])),
                    globalHiddenGroupIds:[],editorHiddenGroupIds:[],themeMode:'light',themePalette:'host'};
                const ctx = {world_names:names,getWorldInfoNames:()=>names,characters:[],powerUserSettings:{},
                    extensionSettings:{worldbook_organizer:settings},saveSettingsDebounced(){}};
                window.SillyTavern = {getContext:()=>ctx};
                window.fetch = async () => Response.json({world_info:{charLore:[]}});
                const { STYLE_SHEETS } = await import('/src/style-manifest.js');
                await Promise.all(STYLE_SHEETS.map(href=>new Promise(done=>{
                    const link = Object.assign(document.createElement('link'),{rel:'stylesheet',href:'/'+href,onload:done});
                    document.head.append(link);
                })));
                await import('/index.js');
            },{names,groups});
            await page.waitForFunction(()=>document.getElementById('world_info').dataset.wboS2Ready==='1',null,{timeout:6000});
            for (const mode of ['none','light',probe ? 'v22' : 'builtin']) {
                if (mode === 'v22') await page.addScriptTag({content:probe});
                for (const view of ['folded','single','all']) for (const checked of [false,true]) {
                    const data = await page.evaluate(async ({mode,view,checked,repeats,n}) => {
                        const p = '/src/';
                        const nf = await import(p+'native-filter.js');
                        const settings = (await import(p+'host.js')).getSettings();
                        const { clearDropdownMaterialCache } = await import(p+'native-filter/bar-mount.js');
                        document.getElementById('WorldInfo').classList.remove('closedDrawer');
                        const select = document.getElementById('world_info');
                        const jq = jQuery(select);
                        if (!jq.data('select2')) jq.select2({width:'100%',closeOnSelect:false});
                        const frame = () => new Promise(requestAnimationFrame);
                        const single = view === 'single';
                        const folds = Object.fromEntries(settings.groups.map(g=>[g.id,view === 'folded']));
                        folds.__active_globals__ = view === 'folded';
                        Object.assign(settings,{externalGlobalGroupId:single ? 'grp_1' : '__all__',
                            dropdownCollapsed:folds,dropdownCollapsedSingle:{grp_1:false},diagnosticMode:mode==='builtin'});
                        nf.applyAllNativeWorldFilters(nf._latestClassification, settings, {force:true});
                        jq.val(checked ? [Array.from(select.options).find(o=>o.text==='样本0000').value] : []).trigger('change.select2');
                        await frame(); await frame();
                        const inst = jq.data('select2');
                        const samples = {cold:[],warm:[]};
                        const undo = [];
                        let stats;
                        function timed(obj,key,metric,wrap) {
                            const fn = obj[key];
                            obj[key] = function(...args) {
                                if (!stats) return fn.apply(this,args);
                                const start = performance.now();
                                if (wrap) {
                                    const callback = args[1];
                                    args[1] = data => { stats[metric] += performance.now()-start; return callback(data); };
                                    return fn.apply(this,args);
                                }
                                const result = fn.apply(this,args);
                                stats[metric] += performance.now()-start;
                                return result;
                            };
                            undo.push(()=>{obj[key]=fn;});
                        }
                        if (mode !== 'none') {
                            timed(inst.results,'setClasses','classes');
                            timed(inst.dataAdapter,'query','query',true);
                            timed(inst.results,'append','build');
                            timed(Element.prototype,'getBoundingClientRect','rect');
                        }
                        try {
                            for (let i=0;i<repeats;i++) for (const phase of ['cold','warm']) {
                                if (phase === 'cold') {
                                    clearDropdownMaterialCache();
                                    if (inst.results.$results.children().length) inst.results.clear();
                                }
                                await frame();
                                stats = mode === 'none' ? {} : {query:0,build:0,rect:0,index:0,hydrate:0,classes:0};
                                if (mode !== 'none') window.measureOpen = stats;
                                const previous = inst.dataAdapter.current;
                                const start = performance.now();
                                jq.select2('open');
                                const sync = performance.now()-start;
                                await frame();
                                const first = performance.now()-start;
                                await frame();
                                const second = performance.now()-start;
                                if (inst.dataAdapter.current !== previous) throw Error('adapter not restored');
                                delete window.measureOpen;
                                const sample = {sync,first,second,...stats};
                                stats = null;
                                const list = inst.results.$results[0];
                                const rows = [...list.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')];
                                const shown = rows.filter(r=>!r.classList.contains('wbo-dd-forced-hidden') && !r.classList.contains('wbo-global-group-collapsed'));
                                const info = {view,n,checked,rows:rows.length,shown:shown.length,active:settings.externalGlobalGroupId,
                                    heads:list.querySelectorAll('[data-wbo-dd-group]').length,selected:select.selectedOptions.length,
                                    ready:select.dataset.wboS2Ready};
                                if (info.ready!=='1'||!rows.length||(!single && rows.length!==n)||
                                    (single && rows.length>=n)|| (view==='folded' && shown.length) || (view==='all' && shown.length<n-1)
                                    || info.selected!==Number(checked)) throw Error(JSON.stringify(info));
                                samples[phase].push(sample);
                                jq.select2('close');
                                await frame();
                            }
                        } finally {
                            undo.forEach(f=>f());
                            if (inst.isOpen()) inst.close();
                        }
                        return samples;
                    },{mode,view,checked,repeats,n});
                    for (const [phase,samples] of Object.entries(data)) output.push({n,mode,view,checked,phase,count:samples.length,...summary(samples)});
                    console.log(n,mode,view,Number(checked),output.at(-2).sync,output.at(-1).sync);
                }
            }
        } finally { await page.close(); }
    }
    assert.deepEqual(errors,[]);
    assert.equal(output.length,sizes.length*36);
    if (process.env.WBO_PROFILE_OUT) await writeFile(process.env.WBO_PROFILE_OUT,JSON.stringify(output));
});
