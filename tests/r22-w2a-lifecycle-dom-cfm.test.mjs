import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onWorldInfoDrawerActiveChange } from '../src/core/drawer-lifecycle.js';
import { normalizeSettings } from '../src/core/settings.js';
import { readScanComparisonPair, selectDefaultCompareBooks } from '../src/panel-scan-view.js';
import { WORKBENCH_STYLE_SHEETS, WORKBENCH_FEATURE_ASSETS, STYLE_ASSET_VERSION } from '../src/style-manifest.js';
const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('W2a settings defaults preserve explicit false and true', () => {
    const defaults = normalizeSettings({});
    assert.equal(defaults.autoCollapseLargeGroups, true);
    assert.equal(defaults.cfmCompatMode, false);
    const saved = normalizeSettings({ autoCollapseLargeGroups: false, cfmCompatMode: true, dropdownGroupFilterMode: 'native' });
    assert.equal(saved.autoCollapseLargeGroups, false);
    assert.equal(saved.cfmCompatMode, true);
    assert.equal(saved.dropdownGroupFilterMode, 'native');
});

test('drawer lifecycle shares observations, recovers replacement and last unsubscribe disconnects', () => {
    const all = [], frames = new Map(); let id = 0;
    const root = { parentElement: null }, body = { parentElement: root };
    function drawer(closed = false) {
        return { isConnected: true, parentElement: body, hidden: false, style: {}, closed,
            classList: { contains: key => key === 'closedDrawer' && d.closed } };
        // classList overridden below for individual node
    }
    const create = closed => { const node = drawer(closed); node.classList = { contains: key => key === 'closedDrawer' && node.closed }; return node; };
    let d = create(false);
    class Observer {
        constructor(cb) { this.cb = cb; this.targets = new Set(); all.push(this); }
        observe(target) { this.targets.add(target); }
        disconnect() { this.targets.clear(); }
    }
    const doc = { body, getElementById: () => d, defaultView: { MutationObserver: Observer,
        requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
        cancelAnimationFrame(i) { frames.delete(i); },
    }};
    const flush = () => { for (const [i, fn] of [...frames]) { frames.delete(i); fn(); } };
    const first=[], second=[];
    const a=onWorldInfoDrawerActiveChange(v=>first.push(v),doc);
    const b=onWorldInfoDrawerActiveChange(v=>second.push(v),doc);
    assert.equal(all.length,2);
    assert.deepEqual(first,[true]); assert.deepEqual(second,[true]);
    d.closed=true; all[0].cb([]);
    assert.deepEqual(first,[true,false],'close is notified before the next frame');
    assert.deepEqual(second,first);
    flush();
    assert.deepEqual(first,[true,false]);
    d.closed=false; all[0].cb([]); flush();
    const previous=d; previous.isConnected=false; d=create(false);
    all[1].cb([{addedNodes:[d]}]); flush();
    assert.deepEqual(first,[true,false,true,false,true]);
    assert.deepEqual(second,first);
    assert.ok(all[0].targets.has(d)); assert.ok(!all[0].targets.has(previous));
    a(); assert.ok(all[0].targets.size);
    b(); assert.ok(all.every(o=>o.targets.size===0)); assert.equal(frames.size,0);
    const same = () => {};
    const firstOff = onWorldInfoDrawerActiveChange(same,doc);
    const secondOff = onWorldInfoDrawerActiveChange(same,doc);
    assert.equal(all.length,4,'two identical callback registrations share a new hub');
    firstOff(); assert.ok(all[2].targets.size);
    secondOff(); assert.ok(all.every(o=>o.targets.size===0));
});

test('scan picker chooses names before reading exactly two selected bodies; cancel stays read-only', async () => {
    const names=Array.from({length:12},(_,i)=>({ worldName:'Book'+i, source:i===0?'primary':'extra'}));
    assert.deepEqual(selectDefaultCompareBooks(names),['Book0','Book1']);
    const hits=[]; let active=0, peak=0;
    const fetcher=async name=>{hits.push(name);active++;peak=Math.max(peak,active);await Promise.resolve();active--;return {ok:true,entries:[name]};};
    assert.deepEqual(hits,[]);
    const pair=await readScanComparisonPair('Book4','Book9',{fetcher,lowMem:true});
    assert.deepEqual(hits,['Book4','Book9']); assert.equal(peak,2);
    assert.deepEqual(pair.map(x=>x.entries[0]),hits);
    await readScanComparisonPair('Book1','Book2',{fetcher,current:()=>false});
    assert.equal(hits.length,2);
});

test('feature css path promises overlap without duplicate links; failure retries just missing asset in global rank', async () => {
    const links=[];
    const doc={head:{children:links,querySelector(){return null;},insertBefore(link,before){links.splice(links.indexOf(before),0,link);link.isConnected=true;},appendChild(link){links.push(link);link.isConnected=true;}},
        createElement(){const handlers=new Map(), attrs=new Map(); return {dataset:{},isConnected:false,
            setAttribute(k,v){attrs.set(k,v);},getAttribute(k){return attrs.get(k);},hasAttribute(k){return attrs.has(k);},
            addEventListener(k,fn){handlers.set(k,fn);},removeEventListener(k){handlers.delete(k);},
            emit(k){handlers.get(k)?.();},remove(){const i=links.indexOf(this);if(i>=0)links.splice(i,1);this.isConnected=false;}};}};
    const code=source('src/workbench-styles.js').replace(/^import\s+\{[^}]+\}\s+from\s+'\.\/style-manifest\.js';\n/,
        'const STYLE_ASSET_VERSION='+JSON.stringify(STYLE_ASSET_VERSION)+',WORKBENCH_STYLE_SHEETS='+JSON.stringify(WORKBENCH_STYLE_SHEETS)+',WORKBENCH_FEATURE_ASSETS='+JSON.stringify(WORKBENCH_FEATURE_ASSETS)+';\n')
        .replace("from './style-loader.js'",'from '+JSON.stringify(new URL('../src/style-loader.js',import.meta.url).href))
        .replaceAll('import.meta.url',JSON.stringify('https://fixture.invalid/src/workbench-styles.js'));
    const {loadWorkbenchStyles,workbenchStylesReady}=await import('data:text/javascript,'+encodeURIComponent(code));
    const favorites=loadWorkbenchStyles('favoritePicker',doc), dedup=loadWorkbenchStyles('dedup',doc);
    const expected=WORKBENCH_STYLE_SHEETS.filter(p=>new Set([...WORKBENCH_FEATURE_ASSETS.favoritePicker,...WORKBENCH_FEATURE_ASSETS.dedup]).has(p));
    assert.deepEqual(links.map(l=>new URL(l.href).pathname.slice(1)),expected);
    for(const link of [...links]) link.emit(link.href.includes('92-dedup')?'error':'load');
    assert.equal(await favorites,true);assert.equal(await dedup,false);assert.equal(workbenchStylesReady('dedup',doc),false);
    const retry=loadWorkbenchStyles('dedup',doc);
    assert.equal(links.length,expected.length);
    links.find(l=>l.href.includes('92-dedup')).emit('load');
    assert.equal(await retry,true);
    assert.equal(workbenchStylesReady('dedup',doc),true);
    assert.deepEqual(links.map(l=>new URL(l.href).pathname.slice(1)),expected);
});

test('lazy preview/cleanup and static diagnostic boundaries remain scoped', () => {
    assert.doesNotMatch(source('src/panel-manager-list.js'), /<div class="wbo-book-preview" hidden><\/div>/);
    assert.match(source('src/panel-token-inspector.js'), /previewEl\?\.remove\(\)/);
    assert.doesNotMatch(source('src/native-filter/enhanced-observer-utils.js'), /querySelectorAll\('\*'\)/);
    for (const file of ['entry-groups/panel.js','entry-groups/lifecycle.js','entry-groups/native-view-layout.js','panel-search-view.js','panel-stitch.js']) {
        assert.match(source('src/'+file),/core\/diag-proxy\.js/);
        assert.doesNotMatch(source('src/'+file),/from\s+['"][^'"]*\/diag-(?:trace|stats)\.js['"]/);
    }
});
