import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyWorldbooks, installMockNativeFilterDom, normalizeSettings } from './core-prelude.mjs';

test('mobile editor global folding uses the active view store and measures expanded rows', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const native = await import('../src/native-filter.js');
    const querySelector = HTMLElement.prototype.querySelector;
    // The mock selector engine does not implement :scope >.
    HTMLElement.prototype.querySelector = function(selector) {
        if (selector.startsWith(':scope > .')) {
            return [...this.children].find(child => child.matches(selector.slice(9))) || null;
        }
        return querySelector.call(this, selector);
    };
    try {
        const names = ['Global A', 'Global B', 'Global C', 'Global D', 'Favorite'];
        const drawer = dom.doc.createElement('div');
        drawer.id = 'WorldInfo';
        const globalSelect = dom.doc.createElement('select');
        globalSelect.id = 'world_info';
        globalSelect.multiple = true;
        const editor = dom.doc.createElement('select');
        editor.id = 'world_editor_select';
        names.forEach((name, i) => {
            for (const select of [globalSelect, editor]) {
                const option = dom.doc.createElement('option');
                option.value = String(i);
                option.textContent = name;
                if (select === globalSelect && i < 4) option.selected = true;
                select.appendChild(option);
            }
        });
        drawer.appendChild(globalSelect);
        drawer.appendChild(editor);
        dom.doc.body.appendChild(drawer);
        const settings = normalizeSettings({
            groups: [{ id: 'g1', name: 'Group' }], assignments: { Favorite: 'g1' },
            pinnedBooks: ['Favorite'], showNativeOptgroups: true,
        });
        native.applyAllNativeWorldFilters(classifyWorldbooks({ worldNames: names, settings }), settings, { force: true });
        dom.doc.getElementById('wbo-mobile-editor-trigger').click();
        const list = dom.doc.getElementById('wbo-mp-list');
        const head = id => list.querySelector(`[data-mp-toggle="${id}"]`);
        const rows = () => list.querySelector('[data-mp-globals-sec]')?.querySelectorAll('.wbo-mp-row').length;
        assert.equal(head('__globals__').getAttribute('aria-expanded'), 'false');
        head('__globals__').click();
        assert.equal(head('__globals__').getAttribute('aria-expanded'), 'true');
        assert.equal(rows(), 4);
        head('__globals__').click();
        assert.equal(head('__globals__').getAttribute('aria-expanded'), 'false');
        assert.equal(rows(), 0);
        dom.doc.querySelector('[data-mp-pill="__pinned__"]').click();
        if (head('__pinned__').getAttribute('aria-expanded') === 'true') head('__pinned__').click();
        const before = list._wboCapInfo.contentH;
        head('__globals__').click();
        assert.equal(rows(), 4);
        assert.equal(head('__globals__').getAttribute('aria-expanded'), 'true');
        assert.equal(list._wboCapInfo.contentH, before + 4 * 36, 'all four global rows must contribute to contentH');
        assert.equal(list._wboCapInfo.px, before + 4 * 36 + 2, 'the list must fit the expanded rows');
    } finally {
        native.teardownNativeFilters();
        HTMLElement.prototype.querySelector = querySelector;
        dom.restore();
    }
});
