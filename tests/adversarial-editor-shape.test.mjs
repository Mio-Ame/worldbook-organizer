import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSettings, classifyWorldbooks } from '../src/core.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';

test('first open reuses our optgroups but repairs host flattening with unchanged names', async t => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const previous = globalThis.SillyTavern;
    const worldNames = ['BookA', 'BookB'];
    globalThis.SillyTavern = { getContext: () => ({ world_names: worldNames }) };
    const api = await import('../src/native-filter.js');
    t.after(() => {
        api.teardownNativeFilters();
        globalThis.SillyTavern = previous;
        dom.restore();
    });
    dom.doc.body.innerHTML = '<div id="WorldInfo"><div id="world_popup"><select id="world_editor_select"></select></div></div>';
    const select = dom.doc.getElementById('world_editor_select');
    const flat = '<option value="">-</option><option value="0">BookA</option><option value="1">BookB</option>';
    select.innerHTML = flat;
    const settings = normalizeSettings({
        showNativeOptgroups: true,
        groups: [{ id: 'g1', name: 'A' }, { id: 'g2', name: 'B' }],
        assignments: { BookA: 'g1', BookB: 'g2' },
    });
    api.applyAllNativeWorldFilters(classifyWorldbooks({ worldNames, settings }), settings, { force: true });
    const head = select.querySelector('optgroup[data-wbo-group]');
    assert.ok(head);
    assert.equal(api.syncEditorBeforeOpen(), false);
    assert.strictEqual(select.querySelector('optgroup'), head);
    select.innerHTML = flat;
    assert.equal(api.syncEditorBeforeOpen(), true);
    assert.equal(select.querySelectorAll('optgroup').length, 2);
});
