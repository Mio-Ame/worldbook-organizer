import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await import('./entry-groups-fixtures.mjs');
const world = '图标转换回归书';
for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
    test(`${viewport.name}: native group header drops pin/menu and keeps its disclosure usable after SVG conversion`, async () => {
        const fixture = createDefaultSeed({ characters: [], selected_world_info: [],
            worldbooks: { [world]: makeBook([makeEntry(0), makeEntry(1)]) },
            extraPluginSettingsKey: { worldbook_entry_groups: { books: { [world]: {
                groups: [{ id: 'a', name: '甲组' }, { id: 'b', name: '乙组' }], assignments: { 0: 'a', 1: 'b' },
            } } } },
        });
        const server = createMockStServer();
        const baseUrl = await server.start();
        let cdp;
        try {
            cdp = await launchEdgeCdp();
            await resetAndBoot(cdp, baseUrl, { viewport, seed: fixture });
            await cdp.evalFn(name => {
                document.getElementById('WorldInfo').style.display = 'block';
                document.getElementById('world_popup_entries_list').style.cssText = 'height:500px;max-height:500px';
                const select = document.getElementById('world_editor_select');
                select.value = [...select.options].find(option => option.textContent === name).value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            }, world);
            await waitForCondition(cdp, () => !!document.querySelector('#weg-native-group-enabled:enabled'));
            await cdp.clickSelector('#weg-native-group-enabled');
            if (await cdp.evalFn(() => !!document.querySelector('[data-weg-native-entry-choice="use"]'))) {
                await cdp.clickSelector('[data-weg-native-entry-choice="use"]');
            }
            await waitForCondition(cdp, () => document.querySelectorAll('.weg-native-group-heading').length === 2);
            assert.deepEqual(await cdp.evalFn(() => ({
                pins: document.querySelectorAll('.weg-native-group-pin').length,
                menus: document.querySelectorAll('.weg-native-group-menu').length,
                children: [...document.querySelector('.weg-native-group-heading[data-group-id="b"]').children].map((child) => child.className),
            })), {
                pins: 0,
                menus: 0,
                children: ['weg-native-group-disclosure', 'weg-native-group-undo', 'weg-native-group-count', 'weg-native-group-switch'],
            }, 'native group headers keep only disclosure, undo, count and switch');

            const fold = '.weg-native-group-heading[data-group-id="b"] .weg-native-group-disclosure';
            // WHY: Host SVG icon handling must not break our own disclosure control.
            await cdp.evalFn(selector => {
                const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                document.querySelector(selector).querySelector('i').replaceWith(svg);
            }, fold);
            const before = await cdp.evalFn(selector => document.querySelector(selector).getAttribute('aria-expanded'), fold);
            assert.equal((await cdp.clickSelector(fold)).hit, true);
            assert.notEqual(await cdp.evalFn(selector => document.querySelector(selector).getAttribute('aria-expanded'), fold), before);
            assert.deepEqual(server.getStateSnapshot().worldbooks[world], fixture.worldbooks[world]);
            assert.deepEqual(cdp.getErrors().runtimeErrors, []);
        } finally {
            await cdp?.close();
            await server.stop();
        }
    });
}
