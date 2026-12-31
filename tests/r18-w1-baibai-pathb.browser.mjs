import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const load = name => import(pathToFileURL(resolve(process.env.WBO_E2E_SUITE, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot } = await load('assert-helpers.mjs');

test('R18-W1 C-1: Path B mobile overlay covers BaiBai Select2 with 0 select2:open and G#50 outer-edge tap accuracy', async (t) => {
    const names = Array.from({ length: 40 }, (_, i) => `Book-${i + 1}`);
    const seed = createDefaultSeed({
        characters: [],
        selected_world_info: [],
        worldbooks: Object.fromEntries(names.map((n) => [n, { entries: {} }])),
        pluginSettings: {
            groups: [{ id: 'g1', name: '组一' }, { id: 'g2', name: '组二' }],
            assignments: Object.fromEntries(names.map((n, i) => [n, i % 2 === 0 ? 'g1' : 'g2'])),
            autoScanNewCharacters: false,
            foreignDropdownBar: true,
        },
    });
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    await resetAndBoot(cdp, base, { seed, viewport: VIEWPORTS.mobile });

    const res = await cdp.evalFn(async () => {
        const select = document.getElementById('world_editor_select');
        const $ = window.jQuery;
        if (!select || !$) return { skipped: true };
        // Simulate BaiBai initializing Select2 on mobile
        const s2Container = document.createElement('span');
        s2Container.className = 'select2 select2-container select2-container--default';
        s2Container.style.display = 'inline-block';
        s2Container.style.width = '220px';
        s2Container.style.height = '38px';
        select.classList.add('select2-hidden-accessible');
        select.insertAdjacentElement('afterend', s2Container);
        $(select).data('select2', { $container: $(s2Container), $dropdown: $() });

        let select2OpenCount = 0;
        let changeCount = 0;
        let changeS2Count = 0;
        $(select).on('select2:open.r18test', () => { select2OpenCount += 1; });
        $(select).on('change.r18test', () => { changeCount += 1; });
        $(select).on('change.select2', () => { changeS2Count += 1; });

        const { applyAllNativeWorldFilters } = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
        const settings = window.SillyTavern.getContext().extensionSettings.worldbook_organizer;
        const { classifyAllWorldbooks } = await import('/scripts/extensions/third-party/worldbook-organizer/src/core.js');
        const cls = classifyAllWorldbooks([...select.options].filter(o => o.value !== '').map(o => o.textContent.trim()), settings, []);
        applyAllNativeWorldFilters(cls, settings, { force: true });

        const trigger = document.getElementById('wbo-mobile-editor-trigger');
        const hasOverlay = Boolean(trigger?.classList.contains('wbo-mobile-trigger-overlay'));
        const hasHost = Boolean(s2Container.classList.contains('wbo-mobile-trigger-host'));

        // Dispatch select2:opening to verify preventDefault guard
        const openEv = $.Event('select2:opening');
        $(select).trigger(openEv);
        const openingPrevented = openEv.isDefaultPrevented();

        // Click overlay trigger to open WBO mobile picker
        trigger?.click();
        await new Promise((r) => setTimeout(r, 80));
        const popover = document.getElementById('wbo-mobile-editor-picker');
        const firstRow = popover?.querySelector('.wbo-mp-row');
        const firstBtn = firstRow?.querySelector('[data-mp-val]');
        const expectedVal = firstBtn?.getAttribute('data-mp-val') || '';
        // Tap outer edge of .wbo-mp-row
        firstRow?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 80));

        return {
            hasOverlay,
            hasHost,
            openingPrevented,
            select2OpenCount,
            expectedVal,
            actualVal: select.value,
            changeCount,
            changeS2Count,
        };
    });
    assert.equal(res.hasOverlay, true);
    assert.equal(res.hasHost, true);
    assert.equal(res.openingPrevented, true);
    assert.equal(res.select2OpenCount, 0);
    assert.equal(res.actualVal, res.expectedVal);
    assert.ok(res.changeCount >= 1);
    assert.ok(res.changeS2Count >= 1);
});
