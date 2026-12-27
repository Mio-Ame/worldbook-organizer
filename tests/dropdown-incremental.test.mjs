import assert from 'node:assert/strict';
import test from 'node:test';
import { fitBookLabels } from '../src/native-filter/dropdown-bar.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { clearNativeLayout, syncNativeLayout } from '../src/entry-groups/native-view-layout.js';

test('warm labels skip canvas measurements until width, content, font or theme changes', t => {
    let calls = 0;
    let font = '14px sans-serif';
    const context = { measureText(text) { calls++; return { width: text.length * 10 }; } };
    const fonts = { status: 'loaded' };
    const doc = { fonts, createElement: () => ({ getContext: () => context }) };
    for (const [key, value] of Object.entries({ document: doc, getComputedStyle: () => ({ font }) })) {
        const before = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { value, configurable: true });
        t.after(() => {
            if (before) Object.defineProperty(globalThis, key, before);
            else delete globalThis[key];
        });
    }
    const label = { clientWidth: 120, dataset: { wboBookLabel: '超长的世界书名称 example long book title（2）' } };
    const root = { querySelectorAll: () => [label] };
    fitBookLabels(root);
    const fitted = label.textContent;
    assert.ok(fitted.includes('…'));
    label.textContent = 'host reset';
    calls = 0;
    fitBookLabels(root);
    assert.equal(calls, 0);
    assert.equal(label.textContent, fitted);
    for (const change of [
        () => { label.clientWidth += 20; },
        () => { label.dataset.wboBookLabel += '新'; },
        () => { font = '14px serif'; },
        () => { root._wboTypographyEpoch = 1; },
        () => { fonts.status = 'loading'; },
        () => { fonts.status = 'loaded'; },
    ]) {
        calls = 0;
        change();
        fitBookLabels(root);
        assert.ok(calls > 0);
    }
    assert.ok(label.textContent.endsWith('新'));
});

test('native column alignment measures one sample per refresh and follows a replacement row', t => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    t.after(() => { clearNativeLayout(); dom.restore(); });
    const list = dom.doc.createElement('div');
    const header = dom.doc.createElement('div');
    header.id = 'WIEntryHeaderTitlesPC';
    const label = dom.doc.createElement('small');
    label.setAttribute('data-i18n', 'Title/Memo');
    header.appendChild(label);
    list.appendChild(header);
    dom.doc.body.appendChild(list);
    let reads = 0;
    const addRow = uid => {
        const row = dom.doc.createElement('div');
        row.className = 'world_entry';
        row.setAttribute('uid', uid);
        const title = dom.doc.createElement('textarea');
        title.setAttribute('name', 'comment');
        title.offsetWidth = 120;
        title.getClientRects = () => { reads++; return [{}]; };
        row.appendChild(title);
        list.appendChild(row);
        return row;
    };
    const first = addRow('1');
    syncNativeLayout(list, null, null);
    reads = 0;
    syncNativeLayout(list, null, null);
    assert.equal(reads, 1);
    first.remove();
    addRow('2');
    syncNativeLayout(list, null, null);
    assert.equal(reads, 2);
});

test('native entry refresh reads only the current book without saving or normalizing the library', async t => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const proto = globalThis.HTMLElement.prototype;
    proto.replaceChildren = function (...nodes) {
        this.textContent = '';
        this.append(...nodes);
    };
    Object.defineProperty(proto, 'lastElementChild', {
        get() { return this.children.at(-1) || null; }, configurable: true,
    });
    const original = globalThis.SillyTavern;
    const cancelFrame = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = () => {};
    const { syncNativeEntryGroups, removeNativeEntryGroups } = await import('../src/entry-groups/native-view.js');
    t.after(() => {
        removeNativeEntryGroups();
        globalThis.cancelAnimationFrame = cancelFrame;
        delete proto.replaceChildren;
        delete proto.lastElementChild;
        globalThis.SillyTavern = original;
        dom.restore();
    });
    let enumerations = 0;
    let saves = 0;
    const books = new Proxy({ demo: { groups: [{ id: 'g', name: 'Group' }], assignments: { 1: 'g' } } }, {
        ownKeys(target) { enumerations++; return Reflect.ownKeys(target); },
    });
    const context = {
        extensionSettings: { worldbook_entry_groups: { nativeGroupingActive: true, books } },
        saveSettingsDebounced() { saves++; },
    };
    globalThis.SillyTavern = { getContext: () => context };
    const select = dom.doc.createElement('select');
    select.id = 'world_editor_select';
    const opt = dom.doc.createElement('option');
    opt.value = '0';
    opt.textContent = 'demo';
    opt.selected = true;
    select.appendChild(opt);
    const list = dom.doc.createElement('div');
    list.id = 'world_popup_entries_list';
    const row = dom.doc.createElement('div');
    row.className = 'world_entry';
    row.setAttribute('uid', '1');
    list.appendChild(row);
    dom.doc.body.append(select, list);
    syncNativeEntryGroups({});
    syncNativeEntryGroups({});
    assert.ok(list.querySelector('.weg-native-group-heading'));
    assert.equal(enumerations, 0);
    assert.equal(saves, 0);
});
