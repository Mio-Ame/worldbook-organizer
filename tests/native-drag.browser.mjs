import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
// Read-only upstream asset snapshot, kept outside the extension and host installation.
const assets = process.env.WBO_NATIVE_DRAG_ASSETS || resolve(tmpdir(), 'wbo-native-drag-assets');
function readHostAsset(name) {
    const snapshot = resolve(assets, 'lib-' + name);
    return readFileSync(existsSync(snapshot) ? snapshot : resolve(assets, name), 'utf8');
}
const jquerySource = readHostAsset('jquery-3.5.1.min.js');
const sortableSource = readHostAsset('jquery-ui.min.js');
const touchSource = readHostAsset('jquery.ui.touch-punch.min.js');
assert.match(sortableSource, /jQuery UI - v1\.13\.2/);
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await import('./entry-groups-fixtures.mjs');
const { getServerState, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

const world = '原生拖动测试书';
const seed = () => createDefaultSeed({
    characters: [], selected_world_info: [],
    worldbooks: { [world]: makeBook(Array.from({ length: 6 }, (_, uid) => makeEntry(uid, {
        comment: `拖动条目 ${uid}`, displayIndex: uid, order: 300 + uid,
    }))) },
    pluginSettings: { autoScanNewCharacters: false },
    extraPluginSettingsKey: { worldbook_entry_groups: { books: { [world]: {
        groups: [{ id: 'a', name: '测试甲组' }, { id: 'b', name: '测试乙组' }],
        assignments: { 0: 'a', 1: 'b', 2: 'a', 3: 'b', 4: 'a', 5: 'b' },
    } } } },
});
const settle = (cdp) => cdp.evalFn(() => new Promise((resolve) => setTimeout(resolve, 100)));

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
            style.textContent = `body{min-height:1600px} #world_popup_entries_list{position:fixed;inset:100px 12px 12px;height:auto;max-height:none;overflow:auto}
                #world_popup_entries_list>.world_entry{min-height:50px;box-sizing:border-box}
                .drag-handle{display:inline-flex;align-items:center;justify-content:center;width:24px;height:28px;cursor:grab;touch-action:none}`;
            document.head.append(style);
            const select = document.getElementById('world_editor_select');
            select.value = [...select.options].find((option) => option.textContent === name).value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, world);
        await waitForCondition(cdp, () => !!document.querySelector('#weg-native-group-enabled:enabled'));
        assert.equal((await cdp.clickSelector('#weg-native-group-enabled')).hit, true, 'native grouping switch must be reachable before scrolling the page');
        if (await cdp.evalFn(() => !!document.querySelector('[data-weg-native-entry-choice="use"]'))) {
            await cdp.clickSelector('[data-weg-native-entry-choice="use"]');
        }
        await waitForCondition(cdp, () => document.querySelectorAll('.weg-native-group-heading').length === 2);
        await cdp.evalFn(() => window.scrollTo(0, 300));
        await cdp.evalFn((jqCode, uiCode, touchCode, mobile) => {
            const mockJquery = window.jQuery;
            const mockDollar = window.$;
            (0, eval)(jqCode);
            (0, eval)(uiCode);
            if (mobile) (0, eval)(touchCode);
            const real = window.jQuery.noConflict(true);
            window.jQuery = mockJquery;
            window.$ = mockDollar;
            window.__nativeRealJquery = real;
            const list = document.getElementById('world_popup_entries_list');
            for (const row of list.querySelectorAll('.world_entry[uid]')) {
                const handle = document.createElement('span');
                handle.className = 'drag-handle';
                handle.textContent = '↕';
                row.append(handle);
            }
            window.__hostSortStarts = 0;
            window.__hostSortStops = 0;
            // Same items/handle contract as the upstream world-info sortable.
            real(list).sortable({ items: '.world_entry', handle: '.drag-handle', delay: 0,
                start() { window.__hostSortStarts++; }, stop() { window.__hostSortStops++; } });
        }, jquerySource, sortableSource, touchSource, device === 'mobile');
        await settle(cdp);
        await run(cdp, baseUrl);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

async function point(cdp, selector, dy = null) {
    return cdp.evalFn((sel, offset) => {
        const rect = document.querySelector(sel).getBoundingClientRect();
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(offset === null ? rect.top + rect.height / 2 : rect.top + offset) };
    }, selector, dy);
}

async function snapshot(cdp) {
    return cdp.evalFn(() => {
        const list = document.getElementById('world_popup_entries_list');
        return {
            page: scrollY, scroll: list.scrollTop, top: list.getBoundingClientRect().top,
            rows: [...list.querySelectorAll('.world_entry[uid]:not(.ui-sortable-helper)')].map((row) => ({
                uid: row.getAttribute('uid'), top: row.getBoundingClientRect().top, height: row.getBoundingClientRect().height,
                order: getComputedStyle(row).order,
            })),
            placeholders: [...list.querySelectorAll('.ui-sortable-placeholder')].map((row) => ({
                uid: row.getAttribute('uid'), top: row.getBoundingClientRect().top, height: row.getBoundingClientRect().height,
                order: getComputedStyle(row).order,
            })), starts: window.__hostSortStarts, stops: window.__hostSortStops,
        };
    });
}

async function mouseStart(cdp, p, dx = 10, dy = 5) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + dx, y: p.y + dy, button: 'left' });
    await settle(cdp);
}
const mouseEnd = (cdp, p) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button: 'left', clickCount: 1 });
const visualOrder = (cdp) => cdp.evalFn(() => [...document.querySelectorAll('#world_popup_entries_list > .world_entry[uid]')]
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((row) => Number(row.getAttribute('uid'))));

async function drag(cdp, device, from, to) {
    if (device !== 'mobile') return cdp.mouseDrag(from.x, from.y, to.x, to.y);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...from, id: 1 }] });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{
        x: Math.round(from.x + (to.x - from.x) * i / 8), y: Math.round(from.y + (to.y - from.y) * i / 8), id: 1,
    }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test('native entry drag keeps other groups stationary while held, not merely after release', async () => {
    await withNative('desktop', async (cdp) => {
        const before = await snapshot(cdp);
        const from = await point(cdp, '.world_entry[uid="1"] .drag-handle');
        await mouseStart(cdp, from);
        const held = await snapshot(cdp);
        await mouseEnd(cdp, { x: from.x + 10, y: from.y + 5 });
        const after = await snapshot(cdp);
        for (const uid of ['0', '2', '4']) {
            const initial = before.rows.find((row) => row.uid === uid);
            const current = held.rows.find((row) => row.uid === uid);
            assert.ok(Math.abs(current.top - initial.top) <= 1, `another group moved during drag: ${JSON.stringify({ before, held, after })}`);
        }
        assert.equal(held.page, before.page);
        assert.equal(held.scroll, before.scroll);
        assert.equal(held.top, before.top);
    });
});

for (const device of ['desktop', 'mobile']) {
    test(`${device}: native entry drop reports row or group-tail target exactly once`, async () => {
        await withNative(device, async (cdp) => {
            await cdp.evalFn(async () => {
                const view = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/native-view.js');
                window.nativeMoves = [];
                view.syncNativeEntryGroups({ undoLabel: () => '', moveEntry: (...args) => window.nativeMoves.push(args) });
            });
            const from = await point(cdp, '.world_entry[uid="2"] .drag-handle');
            const to = await point(cdp, '.world_entry[uid="3"]', 45);
            const hit = await cdp.evalFn((source, target) => ({
                source: document.elementFromPoint(source.x, source.y)?.closest('.world_entry[uid]')?.getAttribute('uid'),
                handle: Boolean(document.elementFromPoint(source.x, source.y)?.closest('.drag-handle')),
                target: document.elementFromPoint(target.x, target.y)?.closest('.world_entry[uid]')?.getAttribute('uid'),
            }), from, to);
            assert.deepEqual(hit, { source: '2', handle: true, target: '3' }, `drag coordinates must hit the visible source handle and target row: ${JSON.stringify({ from, to, hit })}`);
            await drag(cdp, device, from, to);
            assert.deepEqual(await cdp.evalFn(() => window.nativeMoves), [[world, '2', { kind: 'member', groupId: 'b', targetUid: '3', after: true }]],
                'a row drop must commit exactly once using the hit row as its insertion target');
            await drag(cdp, device, await point(cdp, '.world_entry[uid="2"] .drag-handle'), await point(cdp, '[data-group-id="b"] .weg-native-group-disclosure'));
            assert.deepEqual(await cdp.evalFn(() => window.nativeMoves), [
                [world, '2', { kind: 'member', groupId: 'b', targetUid: '3', after: true }],
                [world, '2', { kind: 'group', groupId: 'b' }],
            ], 'hovering the folder body moves the entry into that folder');
            await drag(cdp, device, await point(cdp, '.world_entry[uid="4"] .drag-handle'), await point(cdp, '.world_entry[uid="2"]', 4));
            assert.deepEqual(await cdp.evalFn(() => window.nativeMoves), [
                [world, '2', { kind: 'member', groupId: 'b', targetUid: '3', after: true }],
                [world, '2', { kind: 'group', groupId: 'b' }],
                [world, '4', { kind: 'member', groupId: 'a', targetUid: '2', after: false }],
            ], 'same-group reorder uses the same row-target contract');
            assert.equal(await cdp.evalFn(() => window.__hostSortStarts), 0);
        });
    });

    test(`${device}: group headers have inline pin controls and cannot start group sorting`, async () => {
        await withNative(device, async (cdp) => {
            await cdp.evalFn(async () => {
                const view = window.nativeView = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/native-view.js');
                window.pinCalls = [];
                const config = SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书'];
                delete config.assignments['5'];
                view.syncNativeEntryGroups({ undoLabel: () => '', pinGroup: (...args) => {
                    window.pinCalls.push(args);
                    config.pinnedGroupIds = config.pinnedGroupIds?.includes(args[1]) ? [] : [args[1]];
                    view.syncNativeEntryGroups(window.nativeActions);
                }, moveGroup: () => { throw new Error('group sorting belongs to the manager'); } });
                window.nativeActions = { undoLabel: () => '', pinGroup: (...args) => {
                    window.pinCalls.push(args);
                    config.pinnedGroupIds = config.pinnedGroupIds?.includes(args[1]) ? [] : [args[1]];
                    view.syncNativeEntryGroups(window.nativeActions);
                } };
                view.syncNativeEntryGroups(window.nativeActions);
            });
            const state = await cdp.evalFn(() => {
                const heading = document.querySelector('.weg-native-group-heading[data-group-id="a"]');
                return { drag: heading.querySelector('[data-weg-native-group-drag]'), menu: heading.querySelector('.weg-native-group-menu'),
                    pin: heading.querySelector('.weg-native-group-pin'),
                    ungroupedHeading: document.querySelector('.weg-native-group-heading[data-group-id="__ungrouped__"]'),
                    expanded: heading.querySelector('.weg-native-group-disclosure').getAttribute('aria-expanded') };
            });
            assert.equal(state.drag, null);
            assert.equal(state.menu, null);
            assert.ok(state.pin, 'a real group gets a direct star button');
            assert.equal(state.ungroupedHeading, null, 'ungrouped entries stay flat without a synthetic folder header');
            await cdp.clickSelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-pin');
            assert.deepEqual(await cdp.evalFn(() => pinCalls), [[world, 'a']]);
            assert.equal(await cdp.evalFn(() => document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-pin').getAttribute('aria-pressed')), 'true');
            assert.equal(await cdp.evalFn(() => document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-disclosure').getAttribute('aria-expanded')), state.expanded,
                'pin clicks do not also fold the group');
            await cdp.evalFn(async () => {
                const list = document.getElementById('world_popup_entries_list');
                list.style.height = '180px';
                list.style.maxHeight = '180px';
                list.scrollTop = 90;
                await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            });
            await waitForCondition(cdp, () => document.querySelector('.weg-native-sticky-group[data-group-id="a"]:not([hidden]) .weg-native-group-pin'));
            await cdp.clickSelector('.weg-native-sticky-group[data-group-id="a"] .weg-native-group-pin');
            const stickyPin = await cdp.evalFn(() => ({
                normal: document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-pin').getAttribute('aria-pressed'),
                sticky: document.querySelector('.weg-native-sticky-group[data-group-id="a"] .weg-native-group-pin').getAttribute('aria-pressed'),
                expanded: document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-disclosure').getAttribute('aria-expanded'),
            }));
            assert.deepEqual(stickyPin, { normal: 'false', sticky: 'false', expanded: state.expanded },
                'the sticky clone shares the persisted pin state and its click does not toggle the source disclosure');
            assert.deepEqual(await cdp.evalFn(() => pinCalls), [[world, 'a'], [world, 'a']]);
            assert.equal(await cdp.evalFn(() => window.__hostSortStarts), 0, 'group headers no longer start host or plugin sorting');
        });
    });

    test(`${device}: native entry moves across groups through settings only, never the worldbook`, async () => {
        await withNative(device, async (cdp, baseUrl) => {
            const before = await getServerState(baseUrl);
            const from = await point(cdp, '.world_entry[uid="2"] .drag-handle');
            const to = await point(cdp, '.world_entry[uid="3"]', 45);
            await drag(cdp, device, from, to);
            await waitForCondition(cdp, () => SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书'].assignments['2'] === 'b');
            const config = await cdp.evalFn(() => SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书']);
            assert.equal(config.assignments['2'], 'b', 'the drop updates the plugin group assignment');
            assert.ok(config.nativeMixOrder.includes('e:2'), 'the mixed order stores the moved entry token');
            const state = await getServerState(baseUrl);
            assert.deepEqual(state.worldbooks[world], before.worldbooks[world], 'dragging writes no host worldbook data');
            assert.deepEqual(state.extension_settings.worldbook_entry_groups.books[world].groups,
                before.extension_settings.worldbook_entry_groups.books[world].groups);
            await settle(cdp);
            assert.deepEqual((await visualOrder(cdp)).filter((uid) => [1, 2, 3, 5].includes(uid)), [1, 3, 2, 5], 'successful save must immediately update visible destination order without a host rerender');
            assert.equal(await cdp.evalFn(() => window.__hostSortStarts), 0, 'grouped pointer drag must not also run the host DOM-order writer');
            assert.equal(await cdp.evalFn(() => document.querySelector('[data-group-id="b"] .weg-native-group-undo').hidden), false,
                'the destination group offers the undo for the entry move');
        });
    });

    test(`${device}: native entry can reorder within its group and preserve unrelated order`, async () => {
        await withNative(device, async (cdp, baseUrl) => {
            const before = await getServerState(baseUrl);
            await drag(cdp, device, await point(cdp, '.world_entry[uid="4"] .drag-handle'), await point(cdp, '.world_entry[uid="2"]', 4));
            await waitForCondition(cdp, async () => {
                const config = SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书'];
                const tokens = config.nativeMixOrder || [];
                return tokens.indexOf('e:4') !== -1 && tokens.indexOf('e:4') < tokens.indexOf('e:2');
            });
            const state = await getServerState(baseUrl);
            assert.deepEqual(state.extension_settings.worldbook_entry_groups.books[world].assignments,
                before.extension_settings.worldbook_entry_groups.books[world].assignments);
            assert.deepEqual(state.worldbooks[world], before.worldbooks[world], 'same-group reorder also leaves the worldbook untouched');
            await settle(cdp);
            assert.deepEqual((await visualOrder(cdp)).filter((uid) => [0, 2, 4].includes(uid)), [0, 4, 2], 'same-group drag must visibly move the row after saving');
            assert.deepEqual((await visualOrder(cdp)).filter((uid) => [1, 3, 5].includes(uid)), [1, 3, 5]);
            assert.equal(await cdp.evalFn(() => document.querySelector('[data-group-id="a"] .weg-native-group-undo').hidden), false,
                'the source group offers the undo for the entry move');
        });
    });
}

test('cancel and disable clear drag decoration; disabled native grouping leaves host sortable usable', async () => {
    await withNative('desktop', async (cdp, baseUrl) => {
        const before = await getServerState(baseUrl);
        await cdp.evalFn(async () => {
            window.nativeView = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/native-view.js');
            window.nativeMoves = [];
            nativeView.syncNativeEntryGroups({ undoLabel: () => '', moveEntry: (...args) => nativeMoves.push(args) });
        });
        const from = await point(cdp, '.world_entry[uid="4"] .drag-handle');
        const to = await point(cdp, '.world_entry[uid="2"]', 4);
        await mouseStart(cdp, from, to.x - from.x, to.y - from.y);
        await cdp.evalFn(() => document.querySelector('.world_entry[uid="4"]').dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 })));
        await mouseEnd(cdp, to);
        assert.deepEqual(await cdp.evalFn(() => nativeMoves), []);
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('.weg-native-group-dragging, .weg-native-drop-indicator, .weg-native-drop-into').length), 0);
        await mouseStart(cdp, from, to.x - from.x, to.y - from.y);
        await cdp.evalFn(() => nativeView.removeNativeEntryGroups());
        await mouseEnd(cdp, to);
        assert.deepEqual(await cdp.evalFn(() => nativeMoves), []);
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('.weg-native-group-dragging, .weg-native-drop-indicator, .weg-native-drop-into, .weg-native-group-heading').length), 0);
        const nativeFrom = await point(cdp, '.world_entry[uid="1"] .drag-handle');
        await mouseStart(cdp, nativeFrom);
        const held = await snapshot(cdp);
        assert.equal(held.starts, 1, 'disabled grouping must release the native sortable handle');
        assert.equal(held.placeholders.length, 1);
        await mouseEnd(cdp, { x: nativeFrom.x + 10, y: nativeFrom.y + 5 });
        assert.deepEqual((await getServerState(baseUrl)).worldbooks, before.worldbooks);
    });
});

test('native group actions explain partial, paused and empty states with counts and exact undo label', async () => {
    await withNative('mobile', async (cdp) => {
        const controls = () => cdp.evalFn(() => {
            const heading = document.querySelector('[data-group-id="a"].weg-native-group-heading');
            return { action: heading.querySelector('[data-weg-native-group-toggle]')?.textContent,
                count: heading.querySelector('.weg-native-group-count')?.textContent,
                undo: heading.querySelector('.weg-native-group-undo') && !heading.querySelector('.weg-native-group-undo').hidden };
        });
        await cdp.evalFn(async () => {
            window.nativeView = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/native-view.js');
            window.nativeTextActions = { undoLabel: () => '撤回切换' };
            document.querySelector('.world_entry[uid="2"]').classList.add('disabledWIEntry');
            nativeView.syncNativeEntryGroups(nativeTextActions);
        });
        assert.deepEqual(await controls(), { action: '关闭本组', count: '已开 2/3 条', undo: false }, 'a generic book undo is not shown on every group');
        await cdp.evalFn(() => {
            for (const uid of ['0', '4']) document.querySelector(`.world_entry[uid="${uid}"]`).classList.add('disabledWIEntry');
            nativeView.syncNativeEntryGroups(nativeTextActions);
        });
        assert.deepEqual(await controls(), { action: '开启本组', count: '已开 0/3 条', undo: false });
        await cdp.evalFn(() => {
            SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书'].pausedGroupStates = { a: { 0: false, 2: true, 4: false } };
            nativeView.syncNativeEntryGroups(nativeTextActions);
        });
        assert.deepEqual(await controls(), { action: '恢复本组', count: '已开 0/3 条', undo: false });
    });
});

test('native undo appears only after this group changes and disappears when undone', async () => {
    await withNative('mobile', async (cdp) => {
        await cdp.evalFn(async () => {
            const view = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/native-view.js');
            window.nativeUndoLabel = '';
            window.nativeUndoToken = null;
            window.nativeGroupUndo = () => {};
            window.nativeActions = { undoLabel: () => nativeUndoLabel, undoToken: () => nativeUndoToken, toggleGroup: async (_book, groupId) => {
                for (const row of document.querySelectorAll('.world_entry[uid]')) {
                    if (row.getAttribute('uid') === '0' || row.getAttribute('uid') === '2' || row.getAttribute('uid') === '4') row.classList.add('disabledWIEntry');
                }
                nativeUndoLabel = `撤回「${groupId}」开关`;
                nativeUndoToken = { groupId };
                view.syncNativeEntryGroups(nativeActions);
            }, undo: async () => {
                nativeUndoLabel = '';
                nativeUndoToken = null;
                for (const uid of ['0', '2', '4']) document.querySelector(`.world_entry[uid="${uid}"]`).classList.remove('disabledWIEntry');
                view.syncNativeEntryGroups(nativeActions);
            } };
            view.syncNativeEntryGroups(nativeActions);
        });
        const undo = '.weg-native-group-heading[data-group-id="a"] .weg-native-group-undo';
        assert.equal(await cdp.evalFn((sel) => !!document.querySelector(sel) && !document.querySelector(sel).hidden, undo), false);
        assert.equal(await cdp.evalFn(() => document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-menu, .weg-native-restore-backup')), null,
            'backup recovery is not in the native drawer header');
        await cdp.clickSelector('.weg-native-group-heading[data-group-id="a"] [data-weg-native-group-toggle]');
        await waitForCondition(cdp, () => document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-undo:not([hidden])'));
        assert.equal(await cdp.evalFn((sel) => document.querySelector(sel).getAttribute('aria-label'), undo), '撤回「a」开关');
        await cdp.clickSelector(undo);
        await waitForCondition(cdp, () => document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-undo[hidden]'));
    });
});

test('native group undo hides when a different group preset becomes the book stack top', async () => {
    await withNative('desktop', async (cdp, baseUrl) => {
        const initialBook = (await getServerState(baseUrl)).worldbooks[world];
        await cdp.evalFn(() => {
            const config = SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书'];
            config.togglePresets = [{ id: 'preset-b', name: '仅关闭乙组', states: { 1: true, 3: true, 5: true } }];
        });
        await cdp.clickSelector('.weg-native-group-heading[data-group-id="a"] [data-weg-native-group-toggle]');
        await waitForCondition(cdp, () => document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-undo:not([hidden])'));
        const beforePreset = await cdp.evalFn(() => ({
            groupA: [...document.querySelectorAll('.world_entry[uid]')].filter((row) => ['0', '2', '4'].includes(row.getAttribute('uid')))
                .map((row) => row.classList.contains('disabledWIEntry')),
            config: JSON.stringify(SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书']),
        }));
        assert.deepEqual(beforePreset.groupA, [true, true, true]);
        await cdp.evalFn(async () => {
            const list = document.getElementById('world_popup_entries_list');
            list.style.height = '180px';
            list.style.maxHeight = '180px';
            list.scrollTop = 90;
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        await waitForCondition(cdp, () => document.querySelector('.weg-native-sticky-group[data-group-id="a"]:not([hidden]) .weg-native-group-undo:not([hidden])'));
        await cdp.evalFn(() => {
            window.staleNativeUndoButtons = [
                document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-undo'),
                document.querySelector('.weg-native-sticky-group[data-group-id="a"] .weg-native-group-undo'),
            ];
        });
        await cdp.clickSelector('#weg-native-group-manager');
        await waitForCondition(cdp, () => document.querySelector('[data-weg-page="presets"]'));
        await cdp.clickSelector('[data-weg-page="presets"]');
        await cdp.clickSelector('[data-weg-preset-action="apply"][data-preset-id="preset-b"]');
        await waitForCondition(cdp, () => document.querySelector('#weg-preset-result')
            && !document.querySelector('[data-weg-preset-action="apply"]').disabled);
        await waitForCondition(cdp, () => document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-undo[hidden]'));
        const afterPreset = await cdp.evalFn(() => ({
            groupA: [...document.querySelectorAll('.world_entry[uid]')].filter((row) => ['0', '2', '4'].includes(row.getAttribute('uid')))
                .map((row) => row.classList.contains('disabledWIEntry')),
            groupBUidStates: Object.fromEntries(['1', '3', '5'].map((uid) => [uid,
                document.querySelector(`.world_entry[uid="${uid}"]`).classList.contains('disabledWIEntry')])),
            config: JSON.stringify(SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书']),
            groupAUndoHidden: document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-undo').hidden,
            groupBUndoHidden: document.querySelector('.weg-native-group-heading[data-group-id="b"] .weg-native-group-undo').hidden,
        }));
        assert.deepEqual(afterPreset.groupA, beforePreset.groupA, 'the preset changes only B, leaving A snapshot-equivalent');
        assert.deepEqual(afterPreset.groupBUidStates, { 1: true, 3: true, 5: true });
        assert.equal(afterPreset.config, beforePreset.config, 'the existing backup keeps the book config byte-for-byte stable');
        assert.deepEqual([afterPreset.groupAUndoHidden, afterPreset.groupBUndoHidden], [true, true],
            'the previous A action is no longer the book stack top, so neither group can offer it');
        await cdp.evalFn(() => {
            for (const button of window.staleNativeUndoButtons) {
                button.hidden = false;
                button.disabled = false;
                button.click();
            }
        });
        await settle(cdp);
        const savedBook = (await getServerState(baseUrl)).worldbooks[world];
        for (const uid of ['0', '2', '4']) assert.equal(savedBook.entries[uid].disable, true, 'A remains disabled after the B-only preset');
        for (const uid of ['1', '3', '5']) assert.equal(savedBook.entries[uid].disable, true, 'the B-only preset takes effect');
        assert.equal(initialBook.entries['0'].content, savedBook.entries['0'].content, 'toggle actions preserve worldbook content');
    });
});

test('native drag waits for success and ignores late results from a disabled grouping session', async () => {
    await withNative('desktop', async (cdp) => {
        await cdp.evalFn(async () => {
            window.nativeView = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/native-view.js');
            window.delayedActions = { undoLabel: () => '', moveEntry: () => new Promise((resolve) => { window.finishMove = resolve; }) };
            nativeView.syncNativeEntryGroups(delayedActions);
        });
        const before = await visualOrder(cdp);
        await drag(cdp, 'desktop', await point(cdp, '.world_entry[uid="4"] .drag-handle'), await point(cdp, '.world_entry[uid="2"]', 4));
        assert.deepEqual(await visualOrder(cdp), before, 'do not visually commit before the save succeeds');
        await cdp.evalFn(() => finishMove(undefined));
        await settle(cdp);
        assert.deepEqual(await visualOrder(cdp), before, 'a failed save cannot change visible order');
        await drag(cdp, 'desktop', await point(cdp, '.world_entry[uid="4"] .drag-handle'), await point(cdp, '.world_entry[uid="2"]', 4));
        await cdp.evalFn(() => {
            nativeView.removeNativeEntryGroups();
            nativeView.syncNativeEntryGroups(delayedActions);
            finishMove({ ok: true, groupId: 'a', undoToken: null });
        });
        await settle(cdp);
        assert.deepEqual(await visualOrder(cdp), before, 'a result from the old disabled session must not reorder the newly enabled view');
    });
});

test('native group controls and inline pin fit 320px, 360px and 390px without growing the heading', async () => {
    await withNative('mobile', async (cdp) => {
        await cdp.evalFn(async () => {
            const view = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/native-view.js');
            SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书'].groups[0].name = '用于验证窄屏不挤占操作按钮的较长分组标题';
            view.syncNativeEntryGroups({ undoLabel: () => '' });
        });
        for (const width of [320, 360, 390]) {
            await cdp.resizeViewport(width, 844);
            await settle(cdp);
            const measure = () => cdp.evalFn(() => {
                const group = document.querySelector('.weg-native-group-heading[data-group-id="a"]');
                const bounds = group.getBoundingClientRect();
                return { width: innerWidth, height: bounds.height, client: group.clientWidth, scroll: group.scrollWidth,
                    actions: [...group.querySelectorAll('.weg-native-group-pin, [data-weg-native-group-toggle], .weg-native-group-undo:not([hidden])')]
                        .map((button) => { const r = button.getBoundingClientRect(); return { left: r.left, right: r.right, height: r.height, client: button.clientWidth, scroll: button.scrollWidth }; }),
                    menu: group.querySelector('.weg-native-group-menu'),
                    left: bounds.left, right: bounds.right };
            });
            const before = await measure();
            assert.equal(before.menu, null);
            assert.ok(before.scroll <= before.client + 1, `group toolbar overflow at ${width}px: ${JSON.stringify(before)}`);
            for (const action of before.actions) {
                assert.ok(action.left >= before.left && action.right <= before.right + 1, JSON.stringify(before));
                assert.ok(action.scroll <= action.client + 1, 'action text must fit its own button');
                assert.ok(action.height >= 44, 'mobile actions must retain touch height');
            }
            assert.equal(before.actions.some((action) => action.height < 44), false, 'direct group controls retain a touch target');
        }
    });
});
