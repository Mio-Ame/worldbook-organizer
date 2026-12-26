import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STYLE_SHEETS, LIQUID_STYLE_SHEETS } from '../src/style-manifest.js';
import { syncLiquidStyleSheets } from '../src/liquid-styles.js';
import { normalizeSettings, exportConfigData, importConfigData, classifyWorldbooks } from '../src/core.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const read = path => readFileSync(new URL('../'+path, import.meta.url), 'utf8');
test('classic startup has no liquid assets, including the entry-group base sheet', () => {
    assert.equal(STYLE_SHEETS.some(s=>/9[56]-/.test(s)), false);
    assert.doesNotMatch(read('style.css'), /95-ui-liquid|96-entry-groups-liquid/);
    assert.doesNotMatch(read('src/entry-groups/style.css'), /weg-ui-liquid|weg-liq-/);
    assert.equal(LIQUID_STYLE_SHEETS.length, 2);
});

test('liquid links load once, settle on rapid disable, and retry failed assets', async t => {
    const before = globalThis.document, children = [];
    t.after(()=>{globalThis.document=before;});
    globalThis.document = {
        head: { querySelectorAll:()=>children.slice(), appendChild:l=>children.push(l) },
        createElement:()=>{
            const handlers=new Map();
            return {setAttribute(){}, addEventListener:(type,fn)=>handlers.set(type,fn), removeEventListener:type=>handlers.delete(type),
                emit(type){handlers.get(type)?.();}, remove(){const i=children.indexOf(this);if(i>=0)children.splice(i,1);} };
        },
    };
    await syncLiquidStyleSheets(false);
    assert.equal(children.length,0);
    const first=syncLiquidStyleSheets(true);
    const same=syncLiquidStyleSheets(true);
    assert.equal(children.length,2);
    assert.ok(children.every(l=>l.href.includes('?v=')));
    await syncLiquidStyleSheets(false);
    assert.equal(children.length,0,'disable removes links immediately');
    assert.deepEqual(await first,[false,false]);
    assert.deepEqual(await same,[false,false]);
    const retry=syncLiquidStyleSheets(true);
    children.slice().forEach(l=>l.emit('load'));
    assert.deepEqual(await retry,[true,true]);
    const urls=children.map(l=>l.href);
    await syncLiquidStyleSheets(true);
    assert.deepEqual(children.map(l=>l.href),urls);
    await syncLiquidStyleSheets(false);
    const failed=syncLiquidStyleSheets(true);
    children[0].emit('error'); children[0].emit('load');
    assert.deepEqual(await failed,[false,true]);
    const recover=syncLiquidStyleSheets(true);
    children.at(-1).emit('load');
    assert.deepEqual(await recover,[true,true]);
    await syncLiquidStyleSheets(false);
});

test('classic and glass palette preferences survive backup/import independently', () => {
    assert.equal(normalizeSettings({}).themePalette,'classic');
    assert.equal(normalizeSettings({}).liquidPalette,'glacier');
    assert.equal(normalizeSettings({liquidPalette:'warm'}).liquidPalette,'glacier');
    const source=normalizeSettings({themePalette:'warm',liquidPalette:'frost',uiStyle:'liquid'});
    const backup=exportConfigData(source), restored=normalizeSettings({});
    assert.equal(importConfigData(restored,backup).ok,true);
    assert.equal(restored.themePalette,'warm');
    assert.equal(restored.liquidPalette,'frost');
    restored.uiStyle='classic';
    assert.equal(restored.liquidPalette,'frost');
    assert.equal(restored.themePalette,'warm');
});

test('settings switches show seven classic or five glass palettes and never overwrite the other preference', async () => {
    const dom=installMockNativeFilterDom({innerWidth:390,innerHeight:844});
    const settings=normalizeSettings({themePalette:'warm'});
    const panel=await import('../src/panel-window.js');
    const {openSettingsModal}=await import('../src/panel-settings.js');
    panel.bindPanelCallbacks({getState:()=>({settings,classification:classifyWorldbooks({worldNames:[],settings}),bindingMap:new Map()}),onMutation:async()=>{}});
    try {
        openSettingsModal();
        const root=dom.doc.querySelector('.wbo-settings-font-surface');
        assert.ok(root);
        // The lightweight DOM mock cannot parse comma lists inside :not().
        const matches = root.matches.bind(root);
        root.matches = selector => selector.includes('.wbo-modal:not(.wbo-mp-popover') ? true : matches(selector);
        assert.equal([...root.querySelectorAll('[data-theme-palette]')].filter(b=>!b.hidden).length,7);
        root.querySelector('[data-ui-style="liquid"]').click(); await Promise.resolve();
        assert.equal([...root.querySelectorAll('[data-liquid-palette]')].filter(b=>!b.hidden).length,5);
        assert.equal([...root.querySelectorAll('[data-theme-palette]')].filter(b=>!b.hidden).length,0);
        root.querySelector('[data-liquid-palette="sage"]').click(); await Promise.resolve();
        assert.equal(settings.liquidPalette,'sage');
        assert.equal(root.getAttribute('data-wbo-palette'),'sage');
        assert.equal(settings.themePalette,'warm');
        root.querySelector('[data-ui-style="classic"]').click(); await Promise.resolve();
        assert.equal(settings.themePalette,'warm');
        assert.equal(settings.liquidPalette,'sage');
        assert.equal(dom.doc.querySelectorAll('[data-wbo-liquid-sheet]').length,0);
        assert.equal(root.classList.contains('wbo-ui-liquid'),false);
    } finally {
        panel.closeSubModal({all:true,force:true});
        await syncLiquidStyleSheets(false);
        dom.restore();
    }
});
