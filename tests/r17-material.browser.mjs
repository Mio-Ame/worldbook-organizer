import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const load = name => import(pathToFileURL(resolve(process.env.WBO_E2E_SUITE, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

async function boot(t, n, mobile = false) {
    const names = Array.from({length:n}, (_, i) => i === 1 ? '1984' : 'sample-' + i);
    const seed = createDefaultSeed({
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(names.map(name => [name, { entries:{} }])),
        pluginSettings: {
            groups:[{id:'open', name:'A'},{id:'folded', name:'B'}],
            assignments:Object.fromEntries(names.map((name,i) => [name, i === 1 ? 'folded' : 'open'])),
            autoScanNewCharacters:false, foreignDropdownBar:true, pinnedBooks:[],
            dropdownCollapsed:{ open:false, folded:true, __globals__:false },
        },
    });
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    await resetAndBoot(cdp, base, {seed, viewport: mobile ? VIEWPORTS.mobile : VIEWPORTS.desktop});
    return {cdp, names};
}

test('R17 one host decision, internal palette and mirror cleanup after rotation', async t => {
    const { cdp } = await boot(t, 4, true);
    const root = '/scripts/extensions/third-party/worldbook-organizer/src/';
    const state = await cdp.evalFn(async root => {
        const win = await import(root+'panel-window.js');
        const cg = await import(root+'native-filter/grouped-select-control.js');
        const sheet = document.createElement('style');
        sheet.textContent = `
            html,body,#WorldInfo { background:#191a1f!important; color:#141416!important }
            #rotation { height:31px!important; min-height:0!important; max-height:none!important; box-sizing:border-box!important; font:500 13px serif!important }
            @media(min-width:650px){ #rotation {height:39px!important} }
            #rotation.changed {font:700 15px monospace!important}
        `;
        document.head.append(sheet);
        const dark = win.detectHostThemeClass();
        const original = window.getComputedStyle;
        let reads = 0;
        try {
            window.getComputedStyle = (...args) => { reads++; return original(...args); };
            for(let i=0;i<50;i++) win.detectHostThemeClass();
        } finally { window.getComputedStyle = original; }
        document.getElementById('WorldInfo').style.setProperty('background-color','#fff','important');
        const light = win.detectHostThemeClass();
        const box = document.createElement('div');
        box.className = 'wbo-modal';
        const sel = document.createElement('select');
        sel.id = 'rotation';
        sel.add(new Option('sample-0','sample-0'));
        box.append(sel);
        document.body.append(box);
        cg.attachGroupedSelectControl(sel);
        const trigger = sel.nextElementSibling;
        trigger.click();
        const palette = document.querySelector('.wbo-mp-popover')?.dataset.wboPalette;
        cg.closeGroupedSelectControl(sel);
        return {dark, reads, light, palette, height:trigger.style.height};
    }, root);
    assert.deepEqual(state,{dark:'wbo-theme-dark', reads:0, light:'wbo-theme-light',palette:'plugin',height:'31px'});
    await cdp.setViewport({...VIEWPORTS.mobile,width:844,height:390});
    const changed = await cdp.evalFn(async root => {
        const et = await import(root+'native-filter/enhanced-theme.js');
        const cg = await import(root+'native-filter/grouped-select-control.js');
        const sel = document.querySelector('#rotation'), trigger = sel.nextElementSibling;
        et.mirrorNativeSelectAppearance(sel, trigger);
        const height = trigger.style.height;
        sel.classList.add('changed');
        et.mirrorNativeSelectAppearance(sel,trigger);
        const size = trigger.style.fontSize;
        const keys = ['height','min-height','max-height','line-height','font-family','font-size','font-weight','padding-left','margin-top','margin-left','margin-right','margin-bottom'];
        const weak = keys.filter(k=>trigger.style.getPropertyPriority(k)!=='important');
        cg.detachGroupedSelectControl(sel);
        return {height, size, weak, dirty: [...trigger.style].filter(k=>trigger.style.getPropertyPriority(k)), mounted:trigger.isConnected};
    }, root);
    assert.deepEqual(changed,{height:'39px',size:'15px',weak:[],dirty:[],mounted:false});
});
