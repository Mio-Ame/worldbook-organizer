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

test('R17 vendor numeric options, bounded layout, deferred pins and capture delegation', async t => {
    const {cdp,names} = await boot(t,4000);
    const stats = await cdp.evalFn(async books => {
        const { refreshForeignGrouping } = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter/foreign-grouper.js');
        const { setDiagnosticCaptureEnabled } = await import('/scripts/extensions/third-party/worldbook-organizer/src/core/diag-proxy.js');
        await setDiagnosticCaptureEnabled(true);
        const root = document.createElement('div');
        root.className = 'probe-wi-global-selector-dropdown';
        const list = document.createElement('div');
        list.className = 'probe-wi-global-selector-options';
        root.append(list);
        const rows = books.map((name,i) => {
            const row = document.createElement('div');
            row.className = 'probe-wi-global-selector-option';
            row.setAttribute('role','option');
            row.dataset.value = String(i);
            row.textContent = name;
            return row;
        });
        list.append(...rows);
        document.body.append(root);
        const rect = Element.prototype.getBoundingClientRect;
        const closest = Element.prototype.closest;
        let fit = 0, ancestors = 0, hits = 0;
        Element.prototype.getBoundingClientRect = function() {
            if (this.parentNode === list && new Error().stack.includes('fitForeignList')) fit++;
            return rect.call(this);
        };
        const start = performance.now();
        const result = refreshForeignGrouping([list]);
        const openMs = performance.now() - start;
        Element.prototype.getBoundingClientRect = rect;
        const deferred = !rows[1].querySelector('.wbo-s2-pin-btn');
        const ordinary = rows[0].querySelectorAll('.wbo-s2-badge').length;
        Element.prototype.closest = function(selector) {
            if (this.parentNode === list && selector.includes('wbo-dd-collapsed')) ancestors++;
            return closest.call(this,selector);
        };
        list.scrollTop = 1;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        Element.prototype.closest = closest;
        const scrolled = list.scrollTop;
        const head = list.querySelector('[data-wbo-dd-group="folded"]');
        if (head.getAttribute('aria-expanded') !== 'true') head.click();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const button = rows[1].querySelector('.wbo-s2-pin-btn');
        if (!button) throw new Error('Pin not hydrated: ' + JSON.stringify({ head: head.outerHTML.slice(0, 400), row: rows[1].outerHTML.slice(0, 400) }));
        for (const type of ['pointerdown','pointerup','keydown','click']) {
            rows[1].addEventListener(type, () => hits++);
            button.dispatchEvent(type === 'keydown' ? new KeyboardEvent(type,{key:'Enter',bubbles:true})
                : new PointerEvent(type,{bubbles:true,cancelable:true}));
        }
        const pinned = SillyTavern.getContext().extensionSettings.worldbook_organizer.pinnedBooks.includes('1984');
        rows[1].click();
        const order = [...list.querySelectorAll('[role="option"]')].every((row,i) => rows[i] === row);
        const diagnostics = JSON.parse(window.wboBuildDiagnostic('dev')).nativeEntries.foreignGrouping;
        return {openMs, scrolled, fit, ancestors, hits, pinned, order, deferred, ordinary,
            matched:result.matched, samples:diagnostics.actions?.sampledRows};
    },names);
    t.diagnostic(JSON.stringify(stats));
    assert.equal(stats.matched,4000);
    assert.ok(stats.fit > 0 && stats.fit <= 24 && stats.samples > 0 && stats.samples <= 24);
    assert.ok(stats.scrolled > 0 && stats.ancestors < 20);
    assert.ok(stats.pinned && stats.order && stats.deferred);
    assert.equal(stats.ordinary,0);
    assert.equal(stats.hits,1);
    assert.deepEqual(cdp.getErrors().runtimeErrors,[]);
});

test('R17 external editor takeover cancels only editor debounce, including a simultaneous global update',async t => {
    const {cdp} = await boot(t,12);
    const result = await cdp.evalFn(async () => {
        const api = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
        const { isCurrentSelect2Patch } = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter/runtime-state.js');
        const editor = document.getElementById('world_editor_select');
        const global = document.getElementById('world_info');
        let calls = 0;
        api.startNativeObservers(() => calls++);
        const ready = [];
        const wait = ms => new Promise(done => setTimeout(done,ms));
        for (let i = 0; i < 3; i++) {
            const group = document.createElement('optgroup');
            group.append(editor.options[1]);
            editor.append(group);
            if (i === 2) global.append(new Option('extra','12'));
            await wait(i === 0 ? 0 : 55);
            api.syncEditorBeforeOpen();
            delete editor.dataset.wboS2Ready;
            api.syncEditorBeforeOpen();
            jQuery(editor).select2('open');
            ready.push(isCurrentSelect2Patch(jQuery(editor)) && !editor.contains(group));
            jQuery(editor).select2('close');
            await wait(230);
            ready.push(calls);
        }
        api.stopNativeObservers();
        return ready;
    });
    t.diagnostic(JSON.stringify(result));
    assert.deepEqual(result,[true,0,true,0,true,1]);
});

for (const mobile of [false,true]) test('R17 global status follows the 2/3/2 grouping boundary, mobile=' + mobile, async t => {
    const {cdp,names} = await boot(t,8,mobile);
    for (const n of [2,3,2]) {
        await cdp.evalFn((books,mobile) => {
            const global = document.getElementById('world_info');
            for (const option of global.options) option.selected = books.includes(option.textContent);
            jQuery(global).trigger('change');
            if (mobile) document.getElementById('wbo-mobile-editor-trigger').click();
            else jQuery('#world_editor_select').select2('open');
        },names.slice(0,n),mobile);
        await waitForCondition(cdp,()=>Boolean(document.querySelector('.select2-dropdown, #wbo-mp-list')));
        if (!mobile) await cdp.evalFn(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const state = await cdp.evalFn(mobile => {
            const root = document.querySelector(mobile ? '#wbo-mp-list' : '.select2-dropdown');
            const group = root.querySelector('[data-mp-globals-sec], li[data-wbo-dd-group="__globals__"]');
            if (group) {
                const toggle = group.querySelector('[data-mp-toggle], .wbo-dd-group-head');
                if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
            }
            return [Boolean(group), (group || root).querySelectorAll('[data-wbo-global-badge]').length,
                group?.querySelectorAll('.wbo-dd-global-mirror, .wbo-mp-row').length || 0];
        },mobile);
        assert.deepEqual(state,[n===3,n===3 ? 0 : 2,n===3 ? 3 : 0]);
        await cdp.evalFn(mobile => {
            if (mobile) document.querySelector('#wbo-mobile-picker-overlay').click();
            else jQuery('#world_editor_select').select2('close');
        },mobile);
        await waitForCondition(cdp,()=>!document.querySelector('.select2-dropdown, #wbo-mp-list'));
    }
});
