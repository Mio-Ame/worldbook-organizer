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
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

const world = '原生表头几何测试书';
const seed = createDefaultSeed({
    characters: [], selected_world_info: [],
    worldbooks: { [world]: makeBook(Array.from({ length: 6 }, (_, uid) => makeEntry(uid, {
        comment: `表头条目 ${uid}`, displayIndex: uid, order: 500 + uid,
    }))) },
    pluginSettings: { autoScanNewCharacters: false },
    extraPluginSettingsKey: { worldbook_entry_groups: { nativeEntryChoiceSeen: true, books: { [world]: {
        groups: [{ id: 'a', name: '首组' }, { id: 'b', name: '普通组' }],
        assignments: { 0: 'a', 1: 'b', 2: 'a', 3: 'b', 4: 'a', 5: 'b' },
    } } } },
});

async function withNative(verify) {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport: VIEWPORTS.desktop, seed });
        await cdp.evalFn((name) => {
            document.getElementById('WorldInfo').style.display = 'block';
            const pager = document.createElement('div');
            pager.id = 'world_info_pagination';
            pager.style.cssText = 'position:fixed;top:45px;left:12px;z-index:10';
            pager.innerHTML = '<select style="height:28px"><option>25</option></select>';
            document.getElementById('world_popup_entries_list').before(pager);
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
        await verify(cdp);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

async function mountTitleFixture(cdp, nested) {
    await cdp.evalFn(async (nested) => {
        const list = document.getElementById('world_popup_entries_list');
        list.style.cssText = 'position:fixed;top:100px;left:12px;right:12px;height:360px;max-height:360px;overflow:auto';
        for (const [index, row] of [...list.querySelectorAll('.world_entry[uid]')].entries()) {
            row.style.cssText += ';min-height:58px;box-sizing:border-box';
            row.querySelectorAll('.WIEnteryHeaderControls').forEach((node) => node.remove());
            const fields = document.createElement('div');
            fields.className = 'inline-drawer-header WIEnteryHeaderControls';
            fields.style.cssText = 'display:flex;gap:5px;width:100%;height:42px;align-items:center';
            fields.innerHTML = '<textarea name="comment" style="width:180px"></textarea><select name="entryStateSelector" style="width:60px"><option>状态</option></select><select name="position" style="width:120px"><option>位置</option></select><input name="depth" style="width:50px"><input name="order" style="width:60px"><input name="probability" style="width:60px">';
            row.append(fields);
        }
        const header = document.createElement('div');
        header.id = 'WIEntryHeaderTitlesPC';
        header.style.cssText = 'display:flex;align-items:center;min-height:38px;height:38px;box-sizing:border-box;padding:0 7em';
        for (const key of ['Title/Memo', 'Strategy', 'Position', 'Depth', 'Order', 'Trigger %']) {
            const label = document.createElement('small');
            label.textContent = key;
            label.setAttribute('data-i18n', key);
            header.append(label);
        }
        header.firstElementChild.className = 'flex1';
        if (nested) list.querySelector('.world_entry[uid]').prepend(header);
        else list.prepend(header);
        window.expectedNativeTitleHeader = header;
        window.expectedNativeHeaderParent = header.parentNode;
        window.expectedNativeHeaderNext = header.nextSibling;
        window.nativeView = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/native-view.js');
        window.nativeActions = { undoLabel: () => '', toggleGroup: () => {}, pinGroup: () => {} };
        nativeView.syncNativeEntryGroups(nativeActions);
    }, nested);
    await waitForCondition(cdp, () => document.querySelector('#WIEntryHeaderTitlesPC.weg-native-aligned-columns'));
    await cdp.evalFn(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function titleMetrics(cdp) {
    return cdp.evalFn(() => {
        const list = document.getElementById('world_popup_entries_list');
        const header = document.getElementById('WIEntryHeaderTitlesPC');
        const rect = header.getBoundingClientRect();
        return { unique: document.querySelectorAll('#WIEntryHeaderTitlesPC').length,
            sameNode: header === window.expectedNativeTitleHeader,
            direct: header.parentElement === list,
            top: rect.top, height: rect.height,
            aligned: header.classList.contains('weg-native-aligned-columns'),
            visibleLabels: [...header.children].filter((node) => node.getClientRects().length && getComputedStyle(node).display !== 'none').length,
            headerPositions: [...list.querySelectorAll('.weg-native-group-heading')].map((node) => ({ id: node.dataset.groupId, top: node.getBoundingClientRect().top })),
            scroller: { top: list.getBoundingClientRect().top, scrollTop: list.scrollTop } };
    });
}

test('native column header is promoted once and holds first-frame geometry through collapse, reopen and row reorder', async () => {
    await withNative(async (cdp) => {
        for (const nested of [false, true]) {
            await mountTitleFixture(cdp, nested);
            const firstFrame = await titleMetrics(cdp);
            assert.equal(firstFrame.unique, 1);
            assert.equal(firstFrame.sameNode, true, 'host title labels keep their original node and handlers');
            assert.equal(firstFrame.direct, true, `nested=${nested}: title header is an independent list child`);
            assert.equal(firstFrame.aligned, true);
            assert.equal(firstFrame.visibleLabels, 6);
            const nextFrame = await (async () => {
                await cdp.evalFn(() => new Promise((resolve) => requestAnimationFrame(resolve)));
                return titleMetrics(cdp);
            })();
            assert.ok(Math.abs(nextFrame.top - firstFrame.top) <= 1 && Math.abs(nextFrame.height - firstFrame.height) <= 1,
                `first frame must not jump: ${JSON.stringify({ firstFrame, nextFrame })}`);

            for (const id of ['a', 'b']) await cdp.clickSelector(`.weg-native-group-heading[data-group-id="${id}"] .weg-native-group-disclosure`);
            const allCollapsed = await titleMetrics(cdp);
            assert.equal(allCollapsed.direct, true);
            assert.equal(allCollapsed.unique, 1);
            assert.equal(allCollapsed.aligned, true);
            assert.equal(allCollapsed.visibleLabels, 6, `all-collapsed table labels remain visible: ${JSON.stringify(allCollapsed)}`);
            assert.ok(Math.abs(allCollapsed.top - firstFrame.top) <= 1 && Math.abs(allCollapsed.height - firstFrame.height) <= 1,
                `all collapsed geometry must stay stable: ${JSON.stringify({ firstFrame, allCollapsed })}`);

            await cdp.clickSelector('.weg-native-group-heading[data-group-id="b"] .weg-native-group-disclosure');
            await cdp.evalFn(() => {
                const list = document.getElementById('world_popup_entries_list');
                list.append(list.querySelector('.world_entry[uid="5"]'));
                window.nativeView.syncNativeEntryGroups(window.nativeActions);
            });
            await cdp.evalFn(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const rebuilt = await titleMetrics(cdp);
            assert.equal(rebuilt.unique, 1);
            assert.equal(rebuilt.sameNode, true);
            assert.equal(rebuilt.direct, true);
            assert.equal(rebuilt.visibleLabels, 6);
            assert.ok(Math.abs(rebuilt.top - firstFrame.top) <= 1 && Math.abs(rebuilt.height - firstFrame.height) <= 1,
                `reorder/reopen geometry must remain stable: ${JSON.stringify({ firstFrame, rebuilt })}`);

            const restored = await cdp.evalFn((nested) => {
                nativeView.removeNativeEntryGroups();
                const header = document.getElementById('WIEntryHeaderTitlesPC');
                return { sameNode: header === window.expectedNativeTitleHeader,
                    parent: header?.parentNode === window.expectedNativeHeaderParent,
                    directFirst: nested ? null : header === window.expectedNativeHeaderParent.firstChild,
                    next: nested ? header?.nextSibling === window.expectedNativeHeaderNext : null };
            }, nested);
            assert.deepEqual(restored, { sameNode: true, parent: true, directFirst: nested ? null : true, next: nested ? true : null },
                `disable restores direct headers in place and promoted headers to their exact original location: ${JSON.stringify({ nested, restored })}`);
            await cdp.evalFn(() => {
                document.getElementById('WIEntryHeaderTitlesPC')?.remove();
                window.expectedNativeTitleHeader = null;
                nativeView.syncNativeEntryGroups(nativeActions);
            });
        }
    });
});

test('native title header deduplicates a rebuilt host row while a stale promoted header remains', async () => {
    await withNative(async (cdp) => {
        await mountTitleFixture(cdp, true);
        const rebuild = await cdp.evalFn(() => {
            const list = document.getElementById('world_popup_entries_list');
            const oldRow = window.expectedNativeHeaderParent;
            const freshRow = oldRow.cloneNode(true);
            const freshHeader = window.expectedNativeTitleHeader.cloneNode(true);
            freshRow.prepend(freshHeader);
            oldRow.replaceWith(freshRow);
            window.expectedNativeTitleHeader = freshHeader;
            window.expectedNativeHeaderParent = freshRow;
            window.expectedNativeHeaderNext = freshHeader.nextSibling;
            nativeView.syncNativeEntryGroups(nativeActions);
            return { count: list.querySelectorAll('#WIEntryHeaderTitlesPC').length,
                freshConnected: freshHeader.isConnected, oldConnected: list.querySelectorAll('#WIEntryHeaderTitlesPC')[0] === freshHeader };
        });
        const metrics = await titleMetrics(cdp);
        assert.deepEqual(rebuild, { count: 1, freshConnected: true, oldConnected: true },
            `a host row rebuild replaces the stale title header without leaving duplicates: ${JSON.stringify({ rebuild, metrics })}`);
        assert.equal(metrics.unique, 1);
        assert.equal(metrics.sameNode, true);
        assert.equal(metrics.direct, true);
        assert.equal(metrics.visibleLabels, 6);
        const restored = await cdp.evalFn(() => {
            nativeView.removeNativeEntryGroups();
            const header = document.getElementById('WIEntryHeaderTitlesPC');
            return { sameNode: header === window.expectedNativeTitleHeader,
                parent: header?.parentNode === window.expectedNativeHeaderParent,
                next: header?.nextSibling === window.expectedNativeHeaderNext };
        });
        assert.deepEqual(restored, { sameNode: true, parent: true, next: true },
            'disabling after rebuild restores the currently rendered host header to its current host row');
    });
});

test('native group title remains opaque and hierarchical when a host entry is disabled', async () => {
    await withNative(async (cdp) => {
        await cdp.evalFn(async () => {
            const list = document.getElementById('world_popup_entries_list');
            list.style.cssText = 'position:fixed;top:100px;left:12px;right:12px;height:360px;max-height:360px;overflow:auto';
            const hostStyles = document.createElement('style');
            hostStyles.textContent = '.world_entry.disabledWIEntry { opacity: .35 !important; }';
            document.head.append(hostStyles);
            document.querySelector('.world_entry[uid="0"]').classList.add('disabledWIEntry');
            window.nativeView = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/native-view.js');
            window.nativeActions = { undoLabel: () => '' };
            nativeView.syncNativeEntryGroups(nativeActions);
        });
        const sample = () => cdp.evalFn(() => {
            const list = document.getElementById('world_popup_entries_list');
            const headA = document.querySelector('.weg-native-group-heading[data-group-id="a"]');
            const headB = document.querySelector('.weg-native-group-heading[data-group-id="b"]');
            const title = headA.querySelector('.weg-native-group-disclosure');
            const toggle = headA.querySelector('[data-weg-native-group-toggle]');
            const pin = headA.querySelector('.weg-native-group-pin');
            const row = document.querySelector('.world_entry[uid="2"]');
            const lastA = document.querySelector('.world_entry[uid="4"]');
            return { state: headA.dataset.wegGroupState, parentOpacity: getComputedStyle(headA).opacity,
                titleWeight: getComputedStyle(title).fontWeight, stripeWidth: getComputedStyle(headA).borderInlineStartWidth,
                stripeColor: getComputedStyle(headA).borderInlineStartColor, background: getComputedStyle(headA).backgroundColor,
                toggleOpacity: getComputedStyle(toggle).opacity, toggleBorder: getComputedStyle(toggle).borderStyle,
                pinPressed: pin?.getAttribute('aria-pressed'), pinOpacity: pin && getComputedStyle(pin).opacity,
                indent: row.getBoundingClientRect().left - headA.getBoundingClientRect().left,
                groupGap: headB.getBoundingClientRect().top - lastA.getBoundingClientRect().bottom,
                positions: { a: headA.getBoundingClientRect().top, b: headB.getBoundingClientRect().top,
                    lastA: lastA.getBoundingClientRect().bottom, scrollTop: list.scrollTop,
                    orderA: getComputedStyle(lastA).order, orderB: getComputedStyle(headB).order },
                disabledEntryOpacity: getComputedStyle(list.querySelector('.world_entry[uid="0"]')).opacity };
        });
        const active = await sample();
        assert.equal(active.state, 'on');
        assert.equal(active.parentOpacity, '1', `host disabled state must not dim the independent group head: ${JSON.stringify(active)}`);
        assert.equal(active.titleWeight, '600');
        assert.equal(active.stripeWidth, '3px');
        assert.notEqual(active.background, 'rgba(0, 0, 0, 0)');
        assert.equal(active.toggleOpacity, '1');
        assert.equal(active.toggleBorder, 'solid');
        assert.ok(active.indent >= 5, JSON.stringify(active));
        assert.ok(active.groupGap >= 6 && active.groupGap <= 8, JSON.stringify(active));
        assert.equal(active.disabledEntryOpacity, '0.35');
        await cdp.evalFn(() => {
            for (const uid of ['2', '4']) document.querySelector(`.world_entry[uid="${uid}"]`).classList.add('disabledWIEntry');
            nativeView.syncNativeEntryGroups(nativeActions);
        });
        const off = await sample();
        assert.equal(off.state, 'off');
        assert.equal(off.parentOpacity, '1');
        assert.equal(off.titleWeight, '500');
        assert.equal(off.stripeWidth, '3px');
        assert.notEqual(off.stripeColor, active.stripeColor, `off state uses a quiet stripe: ${JSON.stringify({ active, off })}`);
        assert.equal(off.toggleOpacity, '1');
        assert.equal(off.toggleBorder, 'solid');

        const themeReadings = await cdp.evalFn(() => {
            const list = document.getElementById('world_popup_entries_list');
            const heading = document.querySelector('.weg-native-group-heading[data-group-id="a"]');
            const readings = [];
            for (const palette of ['paper', 'ink', 'warm', 'sakura', 'host']) {
                for (const mode of ['light', 'dark']) {
                    list.dataset.wegPalette = palette;
                    list.classList.toggle('weg-theme-light', mode === 'light');
                    list.classList.toggle('weg-theme-dark', mode === 'dark');
                    heading.dataset.wegGroupState = 'on';
                    const activeColor = getComputedStyle(heading).borderInlineStartColor;
                    const activeWeight = getComputedStyle(heading.querySelector('.weg-native-group-disclosure')).fontWeight;
                    heading.dataset.wegGroupState = 'off';
                    readings.push({ palette, mode, activeColor, activeWeight,
                        background: getComputedStyle(heading).backgroundColor,
                        opacity: getComputedStyle(heading).opacity,
                        offColor: getComputedStyle(heading).borderInlineStartColor,
                        offWeight: getComputedStyle(heading.querySelector('.weg-native-group-disclosure')).fontWeight });
                }
            }
            return readings;
        });
        assert.equal(themeReadings.length, 10);
        assert.equal(new Set(themeReadings.map(({ activeColor }) => activeColor)).size >= 5, true,
            `all five palettes contribute their active state color in light/dark modes: ${JSON.stringify(themeReadings)}`);
        for (const reading of themeReadings) {
            assert.equal(reading.opacity, '1', JSON.stringify(reading));
            assert.notEqual(reading.background, 'rgba(0, 0, 0, 0)', JSON.stringify(reading));
            assert.equal(reading.activeWeight, '600', JSON.stringify(reading));
            assert.equal(reading.offWeight, '500', JSON.stringify(reading));
            assert.notEqual(reading.activeColor, reading.offColor, JSON.stringify(reading));
        }
    });
});
