import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { normalizeSettings, classifyWorldbooks } from '../src/core.js';
import { syncLiquidStyleSheets } from '../src/liquid-styles.js';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
test('R23 W3b1 compact fields and four equal single-row segments', () => {
    const base = read('styles/10-base-window.css');
    const lists = read('styles/20-manager-lists.css');
    const entries = read('styles/50-entry-browser.css');
    assert.match(base, /:where\(\.wbo-input, \.wbo-select, \.wbo-textarea, \.wbo-search-input\)\s*\{[^}]*width:\s*100%;/);
    assert.doesNotMatch(base, /\.wbo-input,\s*\.wbo-select,\s*\.wbo-textarea,\s*\.wbo-search-input\s*\{[^}]*width:\s*100%\s*!important/);
    assert.match(base, /\.wbo-rescue-seg\s*\{[^}]*grid-auto-flow:\s*column;[^}]*grid-auto-columns:\s*minmax\(0, 1fr\)/);
    assert.match(entries, /\.wbo-mode-chip\s*\{[^}]*white-space:\s*nowrap;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*text-align:\s*center/);
    assert.match(lists, /\.wbo-touch-window\.is-resized \.wbo-modal-footer\s*\{[^}]*padding-inline-end:\s*52px/);
    assert.doesNotMatch(lists, /\.wbo-touch-window:has\(> \.wbo-resize-se\) \.wbo-modal-footer/);
});

test('R23 W3b1 settings actual lazy panes, short titles and native color input', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const settings = normalizeSettings({ uiStyle: 'liquid', liquidPalette: 'glacier', settingsLastTab: 'appearance', liquidCustomAccent: '#4a78a8' });
    await import('../src/core/runtime-handles.js');
    const panel = await import('../src/panel-window.js');
    const { openSettingsModal } = await import('../src/panel-settings.js');
    let writes = 0;
    panel.bindPanelCallbacks({
        getState: () => ({ settings, classification: classifyWorldbooks({ worldNames: [], settings }), bindingMap: new Map() }),
        onMutation: async () => { writes++; },
    });
    try {
        openSettingsModal();
        const root = dom.doc.querySelector('.wbo-settings-font-surface');
        const matches = root.matches.bind(root);
        root.matches = selector => selector.includes('.wbo-modal:not(.wbo-mp-popover') || matches(selector);
        assert.equal(root.querySelector('.wbo-pinned-footer'), null);
        assert.equal(root.querySelector('[data-liquid-custom-bar], [data-liquid-custom-hex], [data-liquid-custom-preset]'), null);
        const orb = root.querySelector('label[data-liquid-palette="custom"]');
        const input = orb.querySelector('input[type="color"]');
        assert.ok(input);
        assert.equal(orb.classList.contains('is-active'), false);
        input.value = '#9a6b52';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await Promise.resolve();
        assert.equal(settings.liquidPalette, 'custom');
        assert.equal(settings.liquidCustomAccent, '#9a6b52');
        assert.equal(orb.classList.contains('is-active'), true);
        assert.match(root.querySelector('[data-wbo-palette-badge]').textContent, /#9a6b52/);
        await new Promise(resolve => setTimeout(resolve, 30));
        assert.ok(writes > 0);
        assert.deepEqual([...root.querySelectorAll('[data-liquid-preset]')].map(x => x.getAttribute('data-liquid-preset')), ['liquid', 'solid', 'frosted', 'minimal']);
        assert.equal(root.querySelectorAll('.wbo-material-badge').length, 2);
        assert.equal(root.querySelector('#wbo-modal-export-btn'), null);
        root.querySelector('[data-settings-tab="dropdown"]').click();
        const labels = ['框内胶囊','前置分组','目录钻取','原生下拉'];
        for (const selector of ['[data-setting-seg="dropdownGroupFilterMode"] > button','[data-rescue-seg="dropdownGroupFilterMode"] > button']) {
            const btns = [...root.querySelectorAll(selector)];
            assert.deepEqual(btns.map(b=>b.textContent.trim()), labels);
            assert.ok(btns.every(b=>b.getAttribute('title')?.length > 4));
        }
        root.querySelector('[data-settings-tab="data"]').click();
        const data = root.querySelector('[data-settings-pane="data"]');
        assert.ok(data.querySelector('#wbo-modal-export-btn'));
        assert.ok(data.querySelector('#wbo-modal-import-btn'));
        assert.ok(data.querySelector('#wbo-modal-import-file'));
        const file = data.querySelector('#wbo-modal-import-file');
        let clicks = 0;
        file.click = () => { clicks++; };
        data.querySelector('#wbo-modal-import-btn').click();
        root.querySelector('[data-settings-tab="advanced"]').click();
        assert.ok(root.querySelector('[data-settings-pane="advanced"] #wbo-modal-diag-btn'));
        root.querySelector('[data-settings-tab="data"]').click();
        data.querySelector('#wbo-modal-import-btn').click();
        assert.equal(clicks, 2, 'lazy mount attaches exactly once per control');
    } finally {
        panel.closeSubModal({ all: true, force: true });
        await syncLiquidStyleSheets(false);
        dom.restore();
    }
});
