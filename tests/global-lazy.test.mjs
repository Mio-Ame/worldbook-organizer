import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyWorldbooks, normalizeSettings, SPECIAL_GROUPS } from '../src/core.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import * as api from '../src/native-filter.js';
import * as state from '../src/native-filter/runtime-state.js';
import { globalOptionTemplate, enhanceOpenGlobalDropdown } from '../src/native-filter/global-dropdown.js';

function setup(t) {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const { doc } = dom;
    const names = ['A', 'B', 'C'];
    const old = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ({ world_names: names }) };
    t.after(() => {
        delete globalThis.jQuery;
        api.teardownNativeFilters();
        dom.restore();
        globalThis.SillyTavern = old;
    });
    doc.body.innerHTML = '<div id="WorldInfo"><div id="world_popup"><select id="world_editor_select"></select></div><div id="WIMultiSelector"><select id="world_info"></select></div></div>';
    const editor = doc.getElementById('world_editor_select');
    const global = doc.getElementById('world_info');
    global.multiple = true;
    const options = names.map((n, i) => '<option value="' + i + '">' + n + '</option>').join('');
    editor.innerHTML = '<option value="">-</option>' + options;
    global.innerHTML = options;
    const settings = normalizeSettings({ groups: ['x', 'y'].map(id => ({ id, name: id })),
        assignments: { A: 'x', B: 'y', C: 'y' }, editorHiddenGroupIds: ['x'], showNativeOptgroups: true,
        dropdownCollapsed: { x: true, y: false } });
    api.applyAllNativeWorldFilters(classifyWorldbooks({ worldNames: names, settings }), settings);
    state.setActiveGlobalPillId(SPECIAL_GROUPS.ALL);
    state.setSessionGlobalPillId(SPECIAL_GROUPS.ALL);
    const mount = () => {
        global.options.find(o => o.textContent === 'A').selected = true;
        api.globalSelectionChangedForEditor();
    };
    return { doc, dom, editor, global, mount, attached: () => editor.options.some(o => o.textContent === 'A') };
}

test('closed editor coalesces global changes until opening and preserves selection', t => {
    const { editor, mount, attached } = setup(t);
    editor.value = '1';
    mount();
    mount();
    assert.equal(attached(), false);
    assert.equal(api.syncEditorBeforeOpen(), true);
    assert.equal(attached(), true);
    assert.equal(api.syncEditorBeforeOpen(), false);
    assert.equal(editor.value, '1');
});

test('open mobile editor immediately refreshes native and visible books', t => {
    const { doc, mount, attached } = setup(t);
    const overlay = doc.createElement('div');
    overlay.id = 'wbo-mobile-picker-overlay';
    doc.body.appendChild(overlay);
    let calls = 0;
    overlay._wboRefreshBooks = () => calls++;
    mount();
    assert.equal(attached(), true);
    assert.equal(calls, 1);
});

test('native jump flushes before attaching a hidden exception', t => {
    const { mount, attached } = setup(t);
    mount();
    assert.equal(api.ensureEditorOptionAttached('B'), '1');
    assert.equal(attached(), true);
});

test('window capture flushes before third party document pointerdown reads', t => {
    const { editor, dom, mount, attached } = setup(t);
    api.startNativeObservers(() => {});
    mount();
    for (const fn of dom.winListeners.get('pointerdown') || []) fn({ type: 'pointerdown', target: editor });
    assert.equal(attached(), true);
});

function dropdown(t) {
    const cancel = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = () => {};
    t.after(() => { globalThis.cancelAnimationFrame = cancel; });
    const { doc, global } = setup(t);
    const dropdown = doc.createElement('div');
    dropdown.className = 'select2-dropdown';
    dropdown.innerHTML = '<span class="select2-results"><ul class="select2-results__options"></ul></span>';
    doc.body.appendChild(dropdown);
    const list = dropdown.querySelector('ul');
    const row = doc.createElement('li');
    row.className = 'select2-results__option';
    let queries = 0;
    const inst = { $dropdown: [dropdown], $results: [list], on() {}, off() {},
        trigger(type) { if (type === 'query') queries++; } };
    globalThis.jQuery = el => el === global ? { data: () => inst, on() {}, off() {}, val: () => [] } : el;
    const stub = globalOptionTemplate({ id: '0', text: 'A' }, true);
    row.appendChild(stub);
    Object.defineProperty(row, 'firstElementChild', { get: () => row.children[0] });
    list.appendChild(row);
    global.dataset.wboS2Ready = '1';
    enhanceOpenGlobalDropdown(global);
    return { global, row, list, queries: () => queries };
}

test('all-stub global open skips requery and expands to full title, star and SVG', t => {
    const { row, list, queries } = dropdown(t);
    assert.equal(queries(), 0);
    assert.equal(row.firstElementChild.dataset.wboDeferredWorld, 'A');
    assert.equal(row.querySelector('svg'), null);
    const head = list.querySelector('[data-wbo-dd-group="x"]');
    for (const type of ['pointerdown', 'click']) head.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
    assert.ok(row.querySelector('.wbo-s2-title'));
    assert.ok(row.querySelector('.wbo-s2-pin-btn'));
    assert.ok(row.querySelector('svg'));
});

test('zero selection delta with intact rows skips query, detached result forces fallback', t => {
    const { global, row, queries } = dropdown(t);
    global.dispatchEvent(new Event('change'));
    assert.equal(queries(), 0);
    row.remove();
    global.dispatchEvent(new Event('change'));
    assert.equal(queries(), 1);
});
