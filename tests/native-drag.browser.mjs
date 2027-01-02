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
            // The fixture scrolls the page by 300px: reserve enough drawer height
            // for all six rows to be hit-testable instead of clipping a drop target.
            document.getElementById('WorldInfo').style.minHeight = '780px';
            const pager = document.createElement('div');
            pager.id = 'world_info_pagination';
            pager.style.cssText = 'position:fixed;top:45px;left:12px;z-index:10';
            pager.innerHTML = '<select style="height:28px"><option>25</option></select>';
            document.getElementById('world_popup_entries_list').before(pager);
            const style = document.createElement('style');
            // Mock's closed right drawer incorrectly covers underlying rows; it must not
            // intercept the hit test for the active WorldInfo drawer.
            style.textContent = `body{min-height:1600px} #right-nav-panel.closedDrawer{pointer-events:none} #world_popup_entries_list{position:fixed;inset:100px 12px 12px;height:auto;max-height:none;overflow:auto}
                #world_popup_entries_list>.world_entry{min-height:50px;box-sizing:border-box}
                .drag-handle{display:inline-flex;align-items:center;justify-content:center;width:24px;height:28px;cursor:grab}`;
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
        const element = document.querySelector(sel);
        const rect = element.getBoundingClientRect();
        const y = Math.round(offset === null ? rect.top + rect.height / 2 : rect.top + Math.max(1, Math.min(offset, rect.height - 2)));
        if (element.matches('.world_entry[uid]') && offset !== null) {
            // The host's row can have transparent gutters. Hit real content within the
            // requested before/after half, rather than guessing from a fixed 50px row.
            const after = offset >= rect.height / 2;
            const ys = [y, ...[0.6, 0.75, 0.9].map(n => Math.round(rect.top + (after ? n : 1 - n) * rect.height))];
            for (const py of ys) for (const fraction of [0.5, 0.2, 0.8, 0.1, 0.9]) {
                const x = Math.round(rect.left + rect.width * fraction);
                if (document.elementFromPoint(x, py)?.closest('.world_entry[uid]') === element) return { x, y: py };
            }
            const anc = [];
            for (let e = element; e; e = e.parentElement) {
                const c = getComputedStyle(e), r = e.getBoundingClientRect();
                anc.push({id:e.id,cls:e.className,top:r.top,bottom:r.bottom,overflow:c.overflow,visibility:c.visibility,pointer:c.pointerEvents,display:c.display,contain:c.contain,contentVisibility:c.contentVisibility,scroll:e.scrollTop});
            }
            throw new Error(`No visible hit for ${sel}: ${JSON.stringify(anc)}, ${document.elementFromPoint(Math.round(rect.left + rect.width / 2), y)?.outerHTML?.slice(0, 180)}`);
        }
        return { x: Math.round(rect.left + rect.width / 2), y };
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

    test(`${device}: group headers keep a clean control row and cannot start group sorting`, async () => {
        await withNative(device, async (cdp) => {
            await cdp.evalFn(async () => {
                const view = window.nativeView = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/native-view.js');
                const config = SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书'];
                delete config.assignments['5'];
                window.nativeActions = { undoLabel: () => '' };
                view.syncNativeEntryGroups(window.nativeActions);
            });
            const state = await cdp.evalFn(() => {
                const heading = document.querySelector('.weg-native-group-heading[data-group-id="a"]');
                return { drag: heading.querySelector('[data-weg-native-group-drag]'), menu: heading.querySelector('.weg-native-group-menu'),
                    pin: heading.querySelector('.weg-native-group-pin'),
                    headerChildren: [...heading.children].map((child) => child.className),
                    ungroupedHeading: document.querySelector('.weg-native-group-heading[data-group-id="__ungrouped__"]'),
                    expanded: heading.querySelector('.weg-native-group-disclosure').getAttribute('aria-expanded') };
            });
            assert.equal(state.drag, null);
            assert.equal(state.menu, null);
            assert.equal(state.pin, null, 'the native drawer no longer renders a group pin button');
            assert.deepEqual(state.headerChildren, ['weg-native-group-disclosure', 'weg-native-group-switch'],
                'count belongs to the disclosure; undo is available in the group workbench');
            assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.weg-native-group-heading[data-group-id="a"] > .weg-native-group-disclosure > .weg-native-group-count'))), true);
            assert.equal(state.ungroupedHeading, null, 'ungrouped entries stay flat without a synthetic folder header');
            assert.equal(state.expanded, 'true');
            await cdp.clickSelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-disclosure');
            await waitForCondition(cdp, () => document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-disclosure').getAttribute('aria-expanded') === 'false');
            await cdp.clickSelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-disclosure');
            await waitForCondition(cdp, () => document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-disclosure').getAttribute('aria-expanded') === 'true');
            await cdp.evalFn(async () => {
                const list = document.getElementById('world_popup_entries_list');
                list.style.height = '180px';
                list.style.maxHeight = '180px';
                list.scrollTop = 90;
                await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            });
            await waitForCondition(cdp, () => document.querySelector('.weg-native-sticky-group[data-group-id="a"]:not([hidden]) .weg-native-group-switch'));
            const stickySwitch = await cdp.evalFn(() => ({
                sticky: document.querySelector('.weg-native-sticky-group[data-group-id="a"] .weg-native-group-switch')?.textContent,
                normal: document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-switch')?.textContent,
                expanded: document.querySelector('.weg-native-group-heading[data-group-id="a"] .weg-native-group-disclosure').getAttribute('aria-expanded'),
            }));
            assert.deepEqual(stickySwitch, { sticky: stickySwitch.normal, normal: stickySwitch.normal, expanded: state.expanded },
                'the sticky clone mirrors the group switch without folding the source heading');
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
            assert.equal(await cdp.evalFn(() => document.querySelector('.weg-native-group-undo')), null,
                'native drawer does not duplicate the workbench undo');
            await cdp.clickSelector('#weg-native-group-manager');
            await waitForCondition(cdp, () => document.querySelector('[data-weg-immediate-undo]:not([hidden]) button:not([disabled])'));
            await cdp.clickSelector('[data-weg-immediate-undo] button');
            await waitForCondition(cdp, () => !document.querySelector('[data-weg-immediate-undo]:not([hidden]) button:not([disabled])'));
            const undone = await getServerState(baseUrl);
            assert.deepEqual(undone.extension_settings.worldbook_entry_groups.books[world].assignments,
                before.extension_settings.worldbook_entry_groups.books[world].assignments, 'workbench undo restores original assignments');
            assert.deepEqual(undone.worldbooks[world], before.worldbooks[world], 'undo never writes worldbook content');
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
            assert.equal(await cdp.evalFn(() => document.querySelector('.weg-native-group-undo')), null,
                'native drawer does not duplicate the workbench undo');
            await cdp.clickSelector('#weg-native-group-manager');
            await waitForCondition(cdp, () => document.querySelector('[data-weg-immediate-undo]:not([hidden]) button:not([disabled])'));
            await cdp.clickSelector('[data-weg-immediate-undo] button');
            await waitForCondition(cdp, () => !document.querySelector('[data-weg-immediate-undo]:not([hidden]) button:not([disabled])'));
            const undone = await getServerState(baseUrl);
            assert.deepEqual(undone.extension_settings.worldbook_entry_groups.books[world].assignments,
                before.extension_settings.worldbook_entry_groups.books[world].assignments, 'workbench undo restores original assignments');
            assert.deepEqual(undone.worldbooks[world], before.worldbooks[world], 'undo never writes worldbook content');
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
                undo: Boolean(heading.querySelector('.weg-native-group-undo:not([hidden])')) };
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

test('native group toggle exposes only workbench undo and restores actual worldbook switches', async () => {
    await withNative('mobile', async (cdp, baseUrl) => {
        const before = (await getServerState(baseUrl)).worldbooks[world];
        assert.equal(await cdp.evalFn(() => document.querySelector('.weg-native-group-undo, .weg-native-restore-backup')), null);
        await cdp.clickSelector('.weg-native-group-heading[data-group-id="a"] [data-weg-native-group-toggle]');
        await waitForCondition(cdp, () => ['0', '2', '4'].every(uid => document.querySelector(`.world_entry[uid="${uid}"]`).classList.contains('disabledWIEntry')));
        assert.equal(await cdp.evalFn(() => document.querySelector('.weg-native-group-undo')), null);
        await cdp.clickSelector('#weg-native-group-manager');
        await waitForCondition(cdp, () => document.querySelector('[data-weg-immediate-undo]:not([hidden]) button:not([disabled])'));
        await cdp.clickSelector('[data-weg-immediate-undo] button');
        await waitForCondition(cdp, () => !document.querySelector('[data-weg-immediate-undo]:not([hidden]) button:not([disabled])'));
        const after = (await getServerState(baseUrl)).worldbooks[world];
        for (const uid of ['0', '1', '2', '3', '4', '5']) {
            assert.equal(after.entries[uid].disable, before.entries[uid].disable);
            assert.equal(after.entries[uid].content, before.entries[uid].content);
        }
    });
});

test('native group toggle then different preset keeps undo scoped to the top action', async () => {
    await withNative('desktop', async (cdp, baseUrl) => {
        const initialBook = (await getServerState(baseUrl)).worldbooks[world];
        await cdp.evalFn(() => {
            const config = SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书'];
            config.togglePresets = [{ id: 'preset-b', name: '仅关闭乙组', states: { 1: true, 3: true, 5: true } }];
        });
        await cdp.clickSelector('.weg-native-group-heading[data-group-id="a"] [data-weg-native-group-toggle]');
        await waitForCondition(cdp, () => ['0', '2', '4'].every(uid => document.querySelector(`.world_entry[uid="${uid}"]`).classList.contains('disabledWIEntry')));
        const beforePreset = await cdp.evalFn(() => JSON.stringify(SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书']));
        assert.equal(await cdp.evalFn(() => document.querySelector('.weg-native-group-undo')), null, 'no stale per-group undo button can overwrite a later action');
        await cdp.clickSelector('#weg-native-group-manager');
        await waitForCondition(cdp, () => document.querySelector('[data-weg-page="presets"]'));
        await cdp.clickSelector('[data-weg-page="presets"]');
        await cdp.clickSelector('[data-weg-preset-action="apply"][data-preset-id="preset-b"]');
        await waitForCondition(cdp, () => document.querySelector('#weg-preset-result') && !document.querySelector('[data-weg-preset-action="apply"]').disabled);
        const savedBook = (await getServerState(baseUrl)).worldbooks[world];
        for (const uid of ['0', '1', '2', '3', '4', '5']) assert.equal(savedBook.entries[uid].disable, true, 'A stays disabled after applying B-only preset');
        assert.equal(await cdp.evalFn(() => JSON.stringify(SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books['原生拖动测试书'])), beforePreset, 'existing backup leaves book config intact');
        assert.equal(await cdp.evalFn(() => document.querySelector('.weg-native-group-undo')), null);
        await cdp.clickSelector('[data-weg-preset-action="undo"]');
        await waitForCondition(cdp, () => document.querySelector('[data-weg-preset-action="undo"]')?.textContent.includes('撤回上一步'));
        const after = (await getServerState(baseUrl)).worldbooks[world];
        for (const uid of ['0', '2', '4']) assert.equal(after.entries[uid].disable, true, 'undoing B must not undo A');
        for (const uid of ['1', '3', '5']) assert.equal(after.entries[uid].disable, false, 'only B preset is undone');
        for (const uid of ['0', '1', '2', '3', '4', '5']) assert.equal(after.entries[uid].content, initialBook.entries[uid].content);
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
                assert.ok(action.height >= 26, 'mobile actions must retain comfortable height');
            }
            assert.equal(before.actions.some((action) => action.height < 26), false, 'direct group controls retain comfortable height');
        }
    });
});

// Actual CDP touchscreen input; the fixture no longer supplies touch-action.
test('R24 mobile: writable handle owns touch, cancellation and hidden state release it', async () => {
    await withNative('mobile', async (cdp, baseUrl) => {
        const before = (await getServerState(baseUrl)).worldbooks[world];
        const styles = await cdp.evalFn(async () => {
            const view = window.r24View = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/native-view.js');
            const list = document.getElementById('world_popup_entries_list');
            window.r24Moves = [];
            window.r24Actions = { moveEntry: (...args) => { r24Moves.push(args); return { ok: false }; }, getReadOnlyUids: () => new Set(['1']) };
            view.syncNativeEntryGroups(r24Actions);
            const row = list.querySelector('.world_entry[uid="2"]');
            const body = document.createElement('span'); body.className = 'r24-body'; body.textContent = 'Selectable content';
            body.style.cssText = 'display:inline-block;min-height:28px;min-width:80px;user-select:text';
            row.prepend(body);
            const handle = row.querySelector('.drag-handle');
            const locked = list.querySelector('.world_entry[uid="1"] .drag-handle');
            window.r24Events = { pointer: [], touch: [], add: 0, remove: 0 };
            list.addEventListener('pointerdown', e => r24Events.pointer.push([e.pointerId, e.pointerType]), true);
            const add = list.addEventListener.bind(list), remove = list.removeEventListener.bind(list);
            list.addEventListener = (type, fn, opts) => { if (type === 'touchmove' && opts?.passive === false) r24Events.add++; return add(type, fn, opts); };
            list.removeEventListener = (type, fn, opts) => { if (type === 'touchmove') r24Events.remove++; return remove(type, fn, opts); };
            const prevent = Event.prototype.preventDefault;
            Event.prototype.preventDefault = function () { const ret = prevent.call(this); if (this.type === 'touchmove') r24Events.touch.push([this.target?.closest?.('.drag-handle') != null, this.defaultPrevented]); return ret; };
            return { handle: getComputedStyle(handle).touchAction, handleSelection: getComputedStyle(handle).userSelect,
                body: getComputedStyle(body).userSelect, bodyAction: getComputedStyle(body).touchAction,
                locked: getComputedStyle(locked).touchAction, readOnly: locked.getAttribute('data-weg-db-readonly') };
        });
        assert.deepEqual(styles, { handle: 'none', handleSelection: 'none', body: 'text', bodyAction: 'auto', locked: 'auto', readOnly: '1' });
        const touch = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ ...p, id: 1 }] : [] });
        const source = await point(cdp, '.world_entry[uid="2"] .drag-handle');
        const dest = await point(cdp, '.world_entry[uid="4"]', 4);
        const clean = () => cdp.evalFn(() => {
            const handle = document.querySelector('.world_entry[uid="2"] .drag-handle');
            return { active: document.querySelectorAll('.weg-native-group-dragging,.weg-native-drop-indicator,.weg-native-drop-into').length,
                add: r24Events.add, remove: r24Events.remove, capture: handle?.hasPointerCapture(r24Events.pointer.at(-1)?.[0]), moves: r24Moves.length };
        });
        await touch('touchStart', source);
        await touch('touchMove', { x: source.x, y: source.y + 12 });
        await touch('touchMove', dest);
        await settle(cdp);
        const active = await cdp.evalFn(() => ({ pointer: r24Events.pointer.at(-1)?.[1], prevented: r24Events.touch.some(([handle, prevented]) => handle && prevented), hostStarts: __hostSortStarts }));
        assert.deepEqual(active, { pointer: 'touch', prevented: true, hostStarts: 0 });
        assert.ok((await clean()).active > 0);
        assert.equal((await clean()).capture, true);
        await touch('touchCancel');
        await settle(cdp);
        assert.deepEqual(await clean(), { active: 0, add: 1, remove: 1, capture: false, moves: 0 });
        await touch('touchStart', source); await touch('touchMove', dest); await settle(cdp);
        assert.ok((await clean()).active > 0);
        await cdp.evalFn(() => {
            Object.defineProperty(document, 'hidden', { configurable: true, value: true });
            document.dispatchEvent(new Event('visibilitychange'));
            delete document.hidden;
        });
        await touch('touchEnd'); await settle(cdp);
        assert.deepEqual(await clean(), { active: 0, add: 2, remove: 2, capture: false, moves: 0 });
        const body = await point(cdp, '.r24-body');
        const beforeBody = await cdp.evalFn(() => r24Events.touch.length);
        await touch('touchStart', body); await touch('touchMove', { x: body.x, y: body.y - 45 }); await touch('touchEnd');
        assert.equal(await cdp.evalFn(n => r24Events.touch.slice(n).some(([, prevented]) => prevented), beforeBody), false);
        assert.equal((await clean()).add, 2);
        const readOnly = await cdp.evalFn(() => {
            const h = document.querySelector('.world_entry[uid="1"] .drag-handle');
            for (const type of ['pointerdown', 'mousedown', 'touchstart', 'dragstart', 'drop']) {
                const event = type === 'pointerdown' ? new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 42, isPrimary: true, button: 0 }) : new Event(type, { bubbles: true, cancelable: true });
                h.dispatchEvent(event);
            }
            return { moves: r24Moves.length, dragging: !!document.querySelector('.weg-native-group-dragging'), hostStarts: __hostSortStarts };
        });
        assert.deepEqual(readOnly, { moves: 0, dragging: false, hostStarts: 0 });
        assert.deepEqual((await getServerState(baseUrl)).worldbooks[world], before);
        await cdp.evalFn(() => r24View.removeNativeEntryGroups());
        assert.equal(await cdp.evalFn(() => getComputedStyle(document.querySelector('.world_entry[uid="2"] .drag-handle')).touchAction), 'auto');
        assert.equal((await clean()).add, (await clean()).remove);
    });
});
