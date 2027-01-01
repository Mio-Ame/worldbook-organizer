import assert from 'node:assert/strict';
import test from 'node:test';
import { pickerRestoreBudget } from '../src/native-filter/picker-rows.js';
import { rememberDeepRow, splitPriority, priorityRow } from '../src/native-filter/picker-priority.js';

test('R16 real deep rows precede gap fill without losing or duplicating any names', () => {
    for (const size of [477,4466]) {
        const books = Array.from({length:size},(_,realName)=>({realName}));
        for (const name of [180,350,471,size-1]) {
            const {head,start,end} = splitPriority(books,180,{name});
            assert.equal(head + end - start,180);
            assert.ok(start <= name && name < end);
            assert.deepEqual([...books.slice(0,head),...books.slice(head,start),...books.slice(start,end),...books.slice(end)],books);
        }
        assert.equal(splitPriority(books,180,{name:80}),null);
        assert.equal(splitPriority(books,180,{name:'removed'}),null);
        for (const saved of [3108, 5999, 6000]) {
            assert.equal(priorityRow({}, { saved, anchor: { name: 90 } }).name, 90);
        }
    }
});

test('mobile bound display clears the native mirror on entry and on later theme refreshes', async () => {
    const { installMockNativeFilterDom, classifyWorldbooks, normalizeSettings } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const { invalidatePhoneLikeCache } = await import('../src/core/env.js');
    const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { maxTouchPoints: 1, userAgent: 'Mobile' } });
    invalidatePhoneLikeCache();
    const native = await import('../src/native-filter.js');
    try {
        const popup = dom.doc.createElement('div');
        popup.id = 'world_popup';
        const select = dom.doc.createElement('select');
        select.id = 'world_editor_select';
        const names = ['A', 'B'];
        for (const [i, name] of names.entries()) {
            const option = dom.doc.createElement('option');
            option.value = String(i);
            option.textContent = name;
            select.appendChild(option);
        }
        dom.doc.body.appendChild(popup);
        popup.appendChild(select);
        const settings = normalizeSettings({ showNativeOptgroups: true, groups: [{ id: 'one', name: 'One' }], assignments: { A: 'one' } });
        const cls = classifyWorldbooks({ worldNames: names, settings, bindingMap: new Map() });
        const apply = () => native.applyAllNativeWorldFilters(cls, settings, { force: true });
        const computed = globalThis.getComputedStyle;
        globalThis.getComputedStyle = el => ({ ...computed(el), backdropFilter: 'blur(8px)' });
        apply();
        const trigger = dom.doc.getElementById('wbo-mobile-editor-trigger');
        const value = prop => trigger.style.getPropertyValue(prop);
        native.mirrorNativeSelectAppearance(select, trigger);
        for (const key of ['background-color', 'border-top', 'backdrop-filter']) {
            assert.ok(value(key) && value(key) !== 'none', key);
        }
        const bound = dom.doc.createElement('span');
        popup.appendChild(bound);
        const jq = { data: key => key === 'select2' ? { $container: [bound] } : null, off() { return this; }, on() { return this; } };
        globalThis.jQuery = () => jq;
        native.applyDropdownModeChange(cls, settings);
        assert.ok(trigger.classList.contains('wbo-mobile-trigger-overlay'));
        assert.equal(trigger.parentElement, bound);
        const transparent = () => {
            for (const key of ['background-color', 'border', 'border-top', 'border-bottom', 'border-left',
                'border-right', 'backdrop-filter', '-webkit-backdrop-filter']) assert.equal(value(key), '', key);
        };
        transparent();
        native.mirrorNativeSelectAppearance(select, trigger);
        transparent();
    } finally {
        delete globalThis.jQuery;
        native.teardownNativeFilters();
        dom.restore();
        if (navigator) Object.defineProperty(globalThis, 'navigator', navigator);
        else delete globalThis.navigator;
        invalidatePhoneLikeCache();
    }
});

test('cross-section priority reserves both sides of a collapsed header and drops deleted anchors', () => {
    const books = n => Array.from({ length: n }, (_, i) => ({ realName: 'b' + i }));
    const first = books(240), tail = books(100);
    const sections = [{ books: first }, { sec: { id: 'fold' }, collapsed: true, books: books(500) }, { books: tail }];
    const select = {};
    const row = { dataset: { mpToggle: 'fold' }, querySelector: () => null, getBoundingClientRect: () => ({ top: 81 }) };
    rememberDeepRow(select, { scrollTop: 5999, querySelectorAll: () => [row], getBoundingClientRect: () => ({ top: 16 }) }, 'all');
    const restore = { saved: 5999, key: 'all' };
    restore.priority = priorityRow(select, restore);
    assert.equal(restore.priority.offset, 65);
    assert.equal(priorityRow(select, { ...restore, key: 'other' }), null);
    assert.equal(pickerRestoreBudget(restore, [], [], sections), 60);
    assert.deepEqual(splitPriority(first, 60, restore.priority), { head: 24, start: 224, end: 240 });
    assert.deepEqual(splitPriority(tail, 20, restore.priority), { head: 0, start: 0, end: 20 });
    restore.priority = { name: 'deleted' };
    assert.equal(pickerRestoreBudget(restore, [], [], sections), 180);
    assert.equal(restore.priority, null);
});
