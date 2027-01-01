import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { STYLE_SHEETS, FIRST_FRAME_STYLE_SHEETS, OPTIONAL_STYLE_SHEETS } from '../src/style-manifest.js';
import { NATIVE_DROPDOWN_STYLES } from '../src/style-loader.js';
import { createNativeEnhanceGate, isNativeDropdownEnhanceEnabled, setGlobalWorldsBatch, openWorldInNativeEditor } from '../src/core/native-host-actions.js';

const ROOT = resolve(import.meta.dirname, '..');

test('style.css @import entries and src/style-manifest.js match and exist on disk', () => {
    const styleCss = readFileSync(resolve(ROOT, 'style.css'), 'utf8');
    const imports = [...styleCss.matchAll(/@import\s+url\(\s*['"]\.\/([^'"]+)['"]\s*\)\s*;/g)].map((m) => m[1]);
    assert.ok(imports.length > 0, 'style.css must contain at least one @import');
    assert.deepEqual(imports, FIRST_FRAME_STYLE_SHEETS, 'static imports match unconditional manifest order');
    assert.deepEqual(STYLE_SHEETS.slice(2,4), NATIVE_DROPDOWN_STYLES);
    assert.equal(new Set([...imports, ...OPTIONAL_STYLE_SHEETS, ...NATIVE_DROPDOWN_STYLES]).size, STYLE_SHEETS.length);
    for (const relPath of STYLE_SHEETS) {
        const fullPath = resolve(ROOT, relPath);
        assert.equal(existsSync(fullPath), true, `Missing stylesheet referenced by style.css: ${relPath}`);
    }
});

test('native enhancement gate ignores stale imports, stops native only, and defaults on', async () => {
    let resolveImport;
    const calls = [];
    const api = { setNativeFilterContext() {}, startNativeObservers() { calls.push('start'); },
        applyAllNativeWorldFilters() { calls.push('apply'); }, teardownNativeFilters(opts) { calls.push(opts.nativeOnly); } };
    const gate = createNativeEnhanceGate({loadNative:()=>new Promise(r=>{resolveImport=r}),mountStyles:async()=>true,unmountStyles:()=>calls.push('unmount')});
    assert.equal(isNativeDropdownEnhanceEnabled({}),true);
    assert.equal(isNativeDropdownEnhanceEnabled({dropdownGroupFilterMode:'native'}),false);
    const pending = gate.sync({}, {});
    await Promise.resolve();
    await gate.sync({}, {nativeDropdownEnhanceEnabled:false});
    resolveImport(api);
    assert.equal(await pending,false);
    assert.deepEqual(calls,['unmount']);
    assert.equal(await gate.sync({},{}),true);
    await gate.sync({}, {nativeDropdownEnhanceEnabled:false});
    assert.deepEqual(calls,['unmount','start','apply',true,'unmount']);
});

test('lightweight host actions work on the current native option universe with no enhancement loaded', t => {
    const old = [globalThis.document, globalThis.jQuery];
    t.after(() => [globalThis.document, globalThis.jQuery] = old);
    const options = [{value:'0',textContent:'甲书',selected:true},{value:'1',textContent:'乙书',selected:false}];
    let changes=0;
    const global={options,dispatchEvent(){changes++;}};
    const editor={options:options.map(o=>({...o})),value:'0',dispatchEvent(){changes++;}};
    globalThis.jQuery=undefined;
    globalThis.document={getElementById:id=>id==='world_info'?global:id==='world_editor_select'?editor:null};
    const invalid=setGlobalWorldsBatch(['乙书','外部过滤中的书']);
    assert.equal(invalid.ok,false);
    assert.equal(changes,0);
    assert.deepEqual(options.map(o=>o.selected),[true,false]);
    assert.equal(setGlobalWorldsBatch(['乙书']).ok,true);
    assert.deepEqual(options.map(o=>o.selected),[false,true]);
    assert.equal(changes,1);
    assert.equal(openWorldInNativeEditor('乙书'),true);
    assert.equal(editor.value,'1');
    assert.equal(changes,2);
    assert.equal(openWorldInNativeEditor('外部过滤中的书'),false);
    assert.equal(changes,2);
});
