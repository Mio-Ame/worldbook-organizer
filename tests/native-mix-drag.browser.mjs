import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await import('./entry-groups-fixtures.mjs');
const { getServerState, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

const world = '原生混排拖动书';
const seed = () => createDefaultSeed({
    characters: [], selected_world_info: [],
    worldbooks: { [world]: makeBook(Array.from({ length: 6 }, (_, uid) => makeEntry(uid, {
        comment: `混排条目 ${uid}`, displayIndex: uid, order: 300 + uid,
    }))) },
    pluginSettings: { autoScanNewCharacters: false },
    extraPluginSettingsKey: { worldbook_entry_groups: { books: { [world]: {
        groups: [{ id: 'a', name: '甲组' }, { id: 'b', name: '乙组' }],
        assignments: { 0: 'a', 1: 'b', 2: 'a', 3: 'b', 4: 'a', 5: 'b' },
    } } } },
});

const settle = (cdp) => cdp.evalFn(() => new Promise((resolve) => setTimeout(resolve, 120)));

async function withNative(device, run) {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport: VIEWPORTS[device], seed: seed() });
        await cdp.evalFn((name) => {
            document.getElementById('WorldInfo').style.display = 'block';
            const pager = document.createElement('div');
            pager.id = 'world_info_pagination';
            pager.style.cssText = 'position:fixed;top:45px;left:12px;z-index:10';
            pager.innerHTML = '<select style="height:28px"><option>25</option></select>';
            document.getElementById('world_popup_entries_list').before(pager);
            const style = document.createElement('style');
            style.textContent = `#WorldInfo #world_popup_entries_list{position:fixed;inset:110px 12px 12px;height:auto;max-height:none;overflow:auto}
                #world_popup_entries_list>.world_entry{min-height:50px;box-sizing:border-box}
                .drag-handle{display:inline-flex;align-items:center;justify-content:center;width:24px;height:28px;cursor:grab}`;
            document.head.append(style);
            const select = document.getElementById('world_editor_select');
            select.value = [...select.options].find((option) => option.textContent === name).value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, world);
        await waitForCondition(cdp, () => !!document.querySelector('#weg-native-group-enabled:enabled'));
        await cdp.clickSelector('#weg-native-group-enabled');
        if (await cdp.evalFn(() => !!document.querySelector('[data-weg-native-entry-choice="use"]'))) {
            await cdp.clickSelector('[data-weg-native-entry-choice="use"]');
        }
        await waitForCondition(cdp, () => document.querySelectorAll('.weg-native-group-heading').length === 2);
        await cdp.evalFn(() => {
            const list = document.getElementById('world_popup_entries_list');
            for (const row of list.querySelectorAll('.world_entry[uid]')) {
                const handle = document.createElement('span');
                handle.className = 'drag-handle';
                handle.textContent = '↕';
                row.append(handle);
            }
        });
        await settle(cdp);
        await run(cdp, baseUrl);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

test('R11 real batches sync once per frame, never mid-drag', async () => {
    await withNative('desktop', async cdp => {
        const from = await point(cdp, '.world_entry[uid="2"] .drag-handle');
        const mouse = (type, buttons) => cdp.send('Input.dispatchMouseEvent', {
            type, ...from, button: 'left', buttons, clickCount: 1,
        });
        await mouse('mousePressed', 1);
        const during = await cdp.evalFn(async () => {
            const list = document.getElementById('world_popup_entries_list');
            const query = list.querySelectorAll.bind(list);
            window.syncCount = 0;
            list.querySelectorAll = selector => {
                if (selector === '.world_entry[uid]:not(.ui-sortable-helper):not(.ui-sortable-placeholder)') window.syncCount++;
                return query(selector);
            };
            window.batchRows = start => {
                for (let i = start; i < start + 25; i++) {
                    const row = document.createElement('div');
                    row.className = 'world_entry';
                    row.setAttribute('uid', i);
                    list.append(row);
                }
            };
            window.batchRows(10);
            await new Promise(resolve => setTimeout(resolve, 100));
            return [!!list.querySelector('.weg-native-group-dragging'), window.syncCount];
        });
        assert.deepEqual(during, [true, 0]);
        await mouse('mouseReleased', 0);
        await waitForCondition(cdp, () => window.syncCount > 0);
        await settle(cdp);
        const counts = await cdp.evalFn(async () => {
            const result = [];
            for (let i = 0; i < 4; i++) {
                window.syncCount = 0;
                window.batchRows(40 + 25 * i);
                await Promise.resolve();
                await new Promise(resolve => requestAnimationFrame(resolve));
                result.push(window.syncCount);
            }
            return result;
        });
        assert.deepEqual(counts, [1, 1, 1, 1]);
    });
});

const point = (cdp, selector, dy = null) => cdp.evalFn((sel, offset) => {
    const rect = document.querySelector(sel).getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(offset === null ? rect.top + rect.height / 2 : rect.top + Math.max(1, Math.min(offset, rect.height - 2))) };
}, selector, dy);
const visualOrder = (cdp) => cdp.evalFn(() => [...document.querySelectorAll('#world_popup_entries_list > .world_entry[uid]')]
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((row) => Number(row.getAttribute('uid'))));
const configOf = (cdp) => cdp.evalFn(() => SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生混排拖动书']);

async function drag(cdp, device, from, to) {
    if (device !== 'mobile') return cdp.mouseDrag(from.x, from.y, to.x, to.y);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...from, id: 1 }] });
    for (let i = 1; i <= 8; i += 1) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{
            x: Math.round(from.x + (to.x - from.x) * i / 8), y: Math.round(from.y + (to.y - from.y) * i / 8), id: 1,
        }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

for (const device of ['desktop', 'mobile']) {
    test(`${device}: folders and top-level entries mix freely and drags only write plugin settings`, async () => {
        await withNative(device, async (cdp, baseUrl) => {
            assert.deepEqual(await visualOrder(cdp), [0, 2, 4, 1, 3, 5], 'folders render first without a synthetic 未分组 block');
            assert.equal(await cdp.evalFn(() => document.querySelectorAll('.weg-native-group-heading[data-group-id="__ungrouped__"]').length), 0);
            assert.equal(await cdp.evalFn(() => document.querySelectorAll('.weg-native-group-pin, .weg-native-group-menu').length), 0,
                'native headers no longer render a pin or menu');
            assert.deepEqual(await cdp.evalFn(() => [...document.querySelector('.weg-native-group-heading').children].map((child) => child.className)),
                ['weg-native-group-disclosure', 'weg-native-group-switch'],
                'count is nested in disclosure, no standalone undo button, and switch closes the row');
            assert.equal(await cdp.evalFn(() => document.querySelectorAll('.weg-native-group-heading > .weg-native-group-disclosure > .weg-native-group-count').length), 2);
            const before = await getServerState(baseUrl);

            await drag(cdp, device, await point(cdp, '.world_entry[uid="2"] .drag-handle'), await point(cdp, '.world_entry[uid="3"]', 45));
            await waitForCondition(cdp, () => SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生混排拖动书'].assignments['2'] === 'b');
            const moved = await configOf(cdp);
            assert.ok(moved.nativeMixOrder.includes('e:2'), 'the drop persists the free-mix token order');
            await waitForCondition(cdp, () => JSON.stringify([...document.querySelectorAll('#world_popup_entries_list > .world_entry[uid]')]
                .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
                .map((row) => Number(row.getAttribute('uid')))) === JSON.stringify([0, 4, 1, 3, 2, 5]));

            // Hovering a folder body moves the row into that folder.
            await drag(cdp, device, await point(cdp, '.world_entry[uid="5"] .drag-handle'), await point(cdp, '.weg-native-group-heading[data-group-id="a"]'));
            await waitForCondition(cdp, () => SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生混排拖动书'].assignments['5'] === 'a');
            await settle(cdp);

            // The gap between two folders returns the row to the flat top level.
            const gap = await cdp.evalFn(() => {
                const list = document.getElementById('world_popup_entries_list');
                const headingB = list.querySelector('.weg-native-group-heading[data-group-id="b"]').getBoundingClientRect();
                const listRect = list.getBoundingClientRect();
                // A folder's upper 6px band means "between folders" (back to the flat top level).
                return { x: Math.round(listRect.left + listRect.width / 2), y: Math.round(headingB.top + 2) };
            });
            await drag(cdp, device, await point(cdp, '.world_entry[uid="0"] .drag-handle'), gap);
            await waitForCondition(cdp, () => !SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生混排拖动书'].assignments['0']);
            const flat = await cdp.evalFn(() => {
                const row = document.querySelector('.world_entry[uid="0"]');
                return { member: row.classList.contains('weg-native-group-member') };
            });
            assert.equal(flat.member, false, 'an entry dropped between folders becomes a plain top-level row');
            await waitForCondition(cdp, () => JSON.stringify([...document.querySelectorAll('#world_popup_entries_list > .world_entry[uid]')]
                .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
                .map((row) => Number(row.getAttribute('uid')))) === JSON.stringify([5, 4, 0, 1, 3, 2]));

            assert.deepEqual((await getServerState(baseUrl)).worldbooks, before.worldbooks,
                'opening, dragging, folding and moving to the top level never write the worldbook');
        });
    });
}
