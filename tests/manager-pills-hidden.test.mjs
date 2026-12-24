import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { addCustomGroup, classifyWorldbooks, installMockNativeFilterDom, normalizeSettings } from './core-prelude.mjs';
import { createManagerList } from '../src/panel-manager-list.js';
import { bindPanelCallbacks, disposePopoverGlobalListeners } from '../src/panel-window.js';

const source = readFileSync(new URL('../src/panel-manager-list.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const binding = source.slice(source.indexOf('function syncManagerPillsExpansion('), source.indexOf('/**\n     * Refresh the Group Manager', source.indexOf('function syncManagerPillsExpansion(')));

test('a hidden compact pill rail preserves expansion until it has a measurable width', () => {
    const classes = new Set(['is-expanded']);
    const pills = { clientWidth: 0, scrollWidth: 0, children: Array(42), scrollLeft: 0, scrollTop: 0,
        classList: { contains: value => classes.has(value), remove: value => classes.delete(value), toggle: (value, on) => on ? classes.add(value) : classes.delete(value) } };
    const subbar = { clientWidth: 0, dataset: {}, classList: pills.classList };
    const toggle = { hidden: false, style: { removeProperty() {} }, title: '', getAttribute() {}, setAttribute() {}, querySelector() {} };
    const overlay = { querySelector: selector => ({ '.wbo-mgr-subbar': subbar, '#wbo-mgr-pills': pills, '#wbo-mgr-pills-expand': toggle })[selector] };
    const sync = vm.runInNewContext('(' + binding + ')', { getManagerScrollHost: () => null, syncChevronIcon: () => {} });
    sync(overlay, true);
    assert.equal(classes.has('is-expanded'), true, 'display:none is not evidence that the single row fits');
    assert.equal(toggle.hidden, false);
    assert.equal(subbar.dataset.wboPillsSig, undefined, 'hidden geometry must not poison the measurement cache');
});

test('showing the overflow toggle does not invalidate its own pill-width measurement', () => {
    let writes = 0;
    const classes = () => ({ contains: () => false, remove() { writes++; }, toggle() { writes++; } });
    const rail = { clientWidth: 300 };
    const pills = { clientWidth: 300, scrollWidth: 650, children: Array(8), scrollLeft: 0, scrollTop: 0,
        parentElement: rail, classList: classes() };
    const subbar = { clientWidth: 450, dataset: {}, classList: classes() };
    const attrs = new Map();
    const toggle = { hidden: true, title: '', style: { removeProperty() { writes++; } },
        getAttribute: key => attrs.get(key), setAttribute: (key, val) => attrs.set(key, val), querySelector() {} };
    const overlay = { querySelector: selector => ({ '.wbo-mgr-subbar': subbar, '#wbo-mgr-pills': pills, '#wbo-mgr-pills-expand': toggle })[selector] };
    const sync = vm.runInNewContext('(' + binding + ')', { getManagerScrollHost: () => null, syncChevronIcon: () => {} });
    sync(overlay, false);
    assert.equal(toggle.hidden, false);
    pills.clientWidth = 268; // Showing the button shrinks the pills, while the available rail is unchanged.
    const previous = writes;
    sync(overlay, false);
    assert.equal(writes, previous, 'the initial ResizeObserver echo must not repeat measure-write-measure');
    rail.clientWidth = 250;
    pills.clientWidth = 218;
    sync(overlay, false);
    assert.ok(writes > previous, 'a real available-width change still remeasures');
});

test('create and manage buttons stay on the pill row before and after custom groups exist', () => {
    const { doc, restore } = installMockNativeFilterDom();
    try {
        doc.body.innerHTML = `<div id="wbo-manager-overlay">
            <div id="wbo-mgr-groupbar"><div class="wbo-mgr-group-actions"><button id="wbo-mgr-list-create-btn"></button><button id="wbo-mgr-manage-groups-btn"></button></div></div>
        </div>`;
        const settings = normalizeSettings({ pinnedBooks: ['测试书'] });
        bindPanelCallbacks({ getState: () => ({
            settings, classification: classifyWorldbooks({ settings, worldNames: ['测试书'] }),
        }) });
        const { refreshManagerModalContent } = createManagerList({}, {});
        const check = () => {
            refreshManagerModalContent();
            assert.equal(doc.getElementById('wbo-mgr-groupbar').hidden, false);
            assert.equal(doc.querySelector('.wbo-mgr-group-actions').hidden, false);
            assert.equal(doc.getElementById('wbo-mgr-list-create-btn').hidden, false);
            assert.equal(doc.getElementById('wbo-mgr-manage-groups-btn').hidden, false);
        };
        check();
        addCustomGroup(settings, { name: '测试组' });
        check();
        settings.groups = [];
        check();
    } finally {
        bindPanelCallbacks(null);
        disposePopoverGlobalListeners();
        restore();
    }
});
