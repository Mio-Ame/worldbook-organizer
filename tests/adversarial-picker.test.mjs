import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSettings, classifyWorldbooks } from '../src/core.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';

test('editor keeps only the latest pending selection across reopen, clear and drawer hide', async t => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const { requestAnimationFrame, cancelAnimationFrame, SillyTavern } = globalThis;
    const frames = [];
    const worldNames = ['AlphaBook', 'BetaBook'];
    globalThis.requestAnimationFrame = fn => frames.push(fn);
    globalThis.cancelAnimationFrame = () => {};
    globalThis.SillyTavern = { getContext: () => ({ world_names: worldNames }) };
    const { applyAllNativeWorldFilters, teardownNativeFilters } = await import('../src/native-filter.js');
    t.after(() => {
        teardownNativeFilters();
        Object.assign(globalThis, { requestAnimationFrame, cancelAnimationFrame, SillyTavern });
        dom.restore();
    });
    const settings = normalizeSettings({
        groups: [{ id: 'g1', name: 'Group' }, { id: 'g2', name: 'Other' }],
        assignments: { AlphaBook: 'g1', BetaBook: 'g2' }, dropdownCollapsed: { g1: false, g2: false },
    });
    dom.doc.body.innerHTML = '<div id="WorldInfo"><div id="world_popup"><select id="world_editor_select"></select></div></div>';
    const select = dom.doc.getElementById('world_editor_select');
    select.innerHTML = '<option value="">-</option><option value="0">AlphaBook</option><option value="1">BetaBook</option>';
    const changes = [];
    select.addEventListener('change', () => changes.push(select.value));
    applyAllNativeWorldFilters(classifyWorldbooks({ worldNames, settings }), settings, { force: true });
    const trigger = dom.doc.querySelector('#wbo-mobile-editor-trigger');
    const choose = name => {
        trigger.click();
        dom.doc.querySelector(name ? `[data-mp-world="${name}"]` : '#wbo-mp-clear').click();
    };
    const flush = () => frames.splice(0).forEach(fn => fn());
    choose('AlphaBook');
    choose('BetaBook');
    choose('AlphaBook');
    assert.deepEqual(changes, []);
    flush();
    assert.deepEqual(changes, ['0']);
    choose('BetaBook');
    choose('');
    flush();
    assert.deepEqual(changes, ['0', '']);
    choose('AlphaBook');
    select.value = '1';
    flush();
    assert.equal(trigger.querySelector('.wbo-mobile-trigger-text').textContent, 'BetaBook');
    choose('AlphaBook');
    dom.doc.getElementById('WorldInfo').hidden = true;
    flush();
    assert.deepEqual(changes, ['0', '', '0']);
});
