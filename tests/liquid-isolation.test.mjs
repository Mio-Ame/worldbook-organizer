import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STYLE_SHEETS, LIQUID_STYLE_SHEETS } from '../src/style-manifest.js';
import { syncLiquidStyleSheets } from '../src/liquid-styles.js';
import { normalizeSettings, exportConfigData, importConfigData, classifyWorldbooks } from '../src/core.js';
import { LIQUID_PALETTES, DEFAULT_LIQUID_CUSTOM_ACCENT, normalizeLiquidCustomAccent, computeContrastAccentFg } from '../src/liquid-palettes.js';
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
    assert.equal(normalizeSettings({}).liquidPalette,'paper');
    assert.equal(normalizeSettings({liquidPalette:'warm'}).liquidPalette,'paper');
    const source=normalizeSettings({themePalette:'warm',liquidPalette:'frost',uiStyle:'liquid'});
    const backup=exportConfigData(source), restored=normalizeSettings({});
    assert.equal(importConfigData(restored,backup).ok,true);
    assert.equal(restored.themePalette,'warm');
    assert.equal(restored.liquidPalette,'frost');
    restored.uiStyle='classic';
    assert.equal(restored.liquidPalette,'frost');
    assert.equal(restored.themePalette,'warm');
});

test('settings switches show ten classic or ten glass palettes and never overwrite the other preference', async () => {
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
        assert.equal([...root.querySelectorAll('[data-theme-palette]')].filter(b=>!b.hidden).length,10);
        root.querySelector('[data-ui-style="liquid"]').click(); await Promise.resolve();
        assert.equal([...root.querySelectorAll('[data-liquid-palette]')].filter(b=>!b.hidden).length,10);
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


test('liquid palette labels are all 4 chars and custom accent persists with strict hex validation and contrast fg', async () => {
    assert.equal(LIQUID_PALETTES.length, 10);
    assert.deepEqual(
        LIQUID_PALETTES.map((p) => p.label),
        ['素雅纸墨', '冰川雾蓝', '霜银曜石', '鼠尾草绿', '蜜柚暖黄', '暖杏落日', '雾粉紫烟', '朱砂绛红', '自定义色', '跟随酒馆'],
    );
    assert.ok(LIQUID_PALETTES.every((p) => [...p.label].length === 4));

    assert.equal(normalizeLiquidCustomAccent(''), DEFAULT_LIQUID_CUSTOM_ACCENT);
    assert.equal(normalizeLiquidCustomAccent('#abc'), '#aabbcc');
    assert.equal(normalizeLiquidCustomAccent('#4A78A8'), '#4a78a8');
    assert.equal(normalizeLiquidCustomAccent('red; background:url(javascript:alert(1))'), DEFAULT_LIQUID_CUSTOM_ACCENT);
    assert.equal(normalizeLiquidCustomAccent('rgba(255,0,0,1)'), DEFAULT_LIQUID_CUSTOM_ACCENT);

    assert.equal(computeContrastAccentFg('#1d4ed8'), '#ffffff');
    assert.equal(computeContrastAccentFg('#4a78a8'), '#ffffff');
    assert.equal(computeContrastAccentFg('#facc15'), '#111827');
    assert.equal(computeContrastAccentFg('#e2e8f0'), '#111827');

    const source = normalizeSettings({
        uiStyle: 'liquid',
        liquidPalette: 'custom',
        liquidCustomAccent: '#6b4f8c',
    });
    assert.equal(source.liquidPalette, 'custom');
    assert.equal(source.liquidCustomAccent, '#6b4f8c');
    const backup = exportConfigData(source);
    const restored = normalizeSettings({});
    assert.equal(importConfigData(restored, backup).ok, true);
    assert.equal(restored.liquidPalette, 'custom');
    assert.equal(restored.liquidCustomAccent, '#6b4f8c');

    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const settings = normalizeSettings({ uiStyle: 'liquid', liquidPalette: 'glacier', liquidCustomAccent: '#4a78a8' });
    const panel = await import('../src/panel-window.js');
    const { openSettingsModal } = await import('../src/panel-settings.js');
    panel.bindPanelCallbacks({
        getState: () => ({ settings, classification: classifyWorldbooks({ worldNames: [], settings }), bindingMap: new Map() }),
        onMutation: async () => {},
    });
    try {
        openSettingsModal();
        const root = dom.doc.querySelector('.wbo-settings-font-surface');
        assert.ok(root);
        const matches = root.matches.bind(root);
        root.matches = (selector) => (selector.includes('.wbo-modal:not(.wbo-mp-popover') ? true : matches(selector));
        const orb = root.querySelector('label[data-liquid-palette="custom"]');
        const picker = orb.querySelector('input[type="color"]');
        assert.ok(picker);
        assert.equal(orb.classList.contains('is-active'), false);
        assert.equal(root.querySelector('[data-liquid-custom-bar]'), null);
        picker.click();
        await Promise.resolve();
        assert.equal(settings.liquidPalette, 'custom');
        assert.equal(orb.classList.contains('is-active'), true);
        assert.equal(root.style.getPropertyValue('--wbo-liquid-custom-accent'), '#4a78a8');
        assert.equal(root.style.getPropertyValue('--wbo-liquid-custom-accent-fg'), '#ffffff');

        assert.equal(root.querySelector('[data-liquid-custom-preset], [data-liquid-custom-hex]'), null);
        picker.value = '#9a6b52';
        picker.dispatchEvent(new Event('input', { bubbles: true }));
        picker.dispatchEvent(new Event('change', { bubbles: true }));
        await Promise.resolve();
        assert.equal(settings.liquidCustomAccent, '#9a6b52');
        assert.equal(root.style.getPropertyValue('--wbo-liquid-custom-accent'), '#9a6b52');
    } finally {
        panel.closeSubModal({ all: true, force: true });
        await syncLiquidStyleSheets(false);
        dom.restore();
    }
});
