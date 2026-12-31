import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
const load = name => import(pathToFileURL(resolve(process.env.WBO_E2E_SUITE, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');


async function waitForStableRendering(cdp) {
    let quiet = 0;
    let previous = '';
    for (let attempt = 0; attempt < 30 && quiet < 3; attempt++) {
        await new Promise(done => setTimeout(done, 150));
        const metrics = (await cdp.send('Performance.getMetrics')).metrics;
        const key = JSON.stringify(metrics.filter(entry => ['LayoutCount','RecalcStyleCount'].includes(entry.name)));
        quiet = key === previous ? quiet + 1 : 0;
        previous = key;
    }
    assert.ok(quiet >= 3, 'layout, transitions and observer follow-up must settle before sampling');
}

for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
    test(`${viewport.name}: a large manager group stays within the first-paint node budget`, async t => {
        const groups = Array.from({ length: 3 }, (_, i) => ({ id: `budget-${i}`, name: `Budget ${i}`, collapsed: false }));
        const assignments = Object.fromEntries(groups.flatMap(group => Array.from({ length: 40 }, (_, i) => [`budget-book-${group.id}-${i}`, group.id])));
        const names = [...Object.keys(assignments), 'budget-ungrouped'];
        const fixture = createDefaultSeed({ characters: [], selected_world_info: [],
            worldbooks: Object.fromEntries(names.map(name => [name, { entries: {} }])),
            pluginSettings: { autoScanNewCharacters: false, showCharBooks: true, hideCharBooksByDefault: false,
                activeFilterGroupId: '__all__', groups, assignments, pinnedBooks: [],
                globalHiddenGroupIds: [], editorHiddenGroupIds: [], groupPanelExpanded: false } });
        const server = createMockStServer();
        const baseUrl = await server.start();
        let cdp;
        try {
            cdp = await launchEdgeCdp();
            await resetAndBoot(cdp, baseUrl, { viewport, seed: fixture });
            await cdp.evalFn(async () => { await document.fonts.ready; });
            await cdp.send('Performance.enable');
            // Importing is not opening: the first manager DOM is still built inside the measured task.
            await cdp.evalFn(() => import('/scripts/extensions/third-party/worldbook-organizer/src/panel-manager.js').then(() => null));
            await waitForStableRendering(cdp);
            const before = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({name,value}) => [name,value]));
            const counts = await cdp.evalFn(async () => {
                const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-manager.js');
                const read = () => {
                    const modal = document.querySelector('.wbo-manager-modal');
                    return { elements: modal.querySelectorAll('*').length, rows: modal.querySelectorAll('.wbo-book-row').length,
                        pending: modal.querySelectorAll('[data-wbo-defer-group]').length,
                        toggleInitialized: modal.querySelector('#wbo-mgr-show-char').defaultChecked };
                };
                panel.openManagerModal();
                const synchronous = read();
                const firstFrame = await new Promise(done => requestAnimationFrame(() => done(read())));
                return { synchronous, firstFrame };
            });
            const firstMetrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({name,value}) => [name,value]));
            t.diagnostic(JSON.stringify({ counts, firstLayout: firstMetrics.LayoutCount-before.LayoutCount,
                firstStyles: firstMetrics.RecalcStyleCount-before.RecalcStyleCount }));
            assert.equal(counts.synchronous.toggleInitialized, true, 'initial state must precede the first layout');
            assert.ok(counts.synchronous.elements <= 600, JSON.stringify(counts));
            assert.ok(counts.firstFrame.elements <= 600, JSON.stringify(counts));
            assert.ok(counts.synchronous.rows > 0 && counts.firstFrame.pending > 0, JSON.stringify(counts));
            await waitForCondition(cdp, () => !document.querySelector('#wbo-mgr-groups-list [data-wbo-defer-group]'));
            assert.equal(await cdp.evalFn(() => document.querySelectorAll('#wbo-mgr-groups-list .wbo-book-row').length), names.length);
            // Hydration markers disappear before layout/paint; include all follow-up work.
            await waitForStableRendering(cdp);
            const settled = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({name,value}) => [name,value]));
            const performance = { layouts: settled.LayoutCount-before.LayoutCount, styles: settled.RecalcStyleCount-before.RecalcStyleCount };
            t.diagnostic(JSON.stringify(performance));
            const scroll = await cdp.evalFn(async () => {
                const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-manager.js');
                const list = document.getElementById('wbo-mgr-groups-list');
                const modal = list.closest('.wbo-manager-modal');
                const host = modal.matches('.wbo-touch-window.is-resized')
                    ? modal.querySelector('.wbo-mgr-window-scroll') : list;
                host.scrollTop = 1800;
                // Desktop content-visibility may realize newly visible rows on the next frame.
                await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
                const before = host.scrollTop;
                const editor = document.getElementById('world_editor_select');
                editor.selectedIndex = editor.selectedIndex === 1 ? 2 : 1;
                const rendered = panel.renderManagerGroupsListOnly();
                const immediate = host.scrollTop;
                await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
                return { before, immediate, after: host.scrollTop, rendered,
                    rows: list.querySelectorAll('.wbo-book-row').length,
                    pending: list.querySelectorAll('[data-wbo-defer-group]').length };
            });
            t.diagnostic(JSON.stringify({scroll}));
            assert.equal(scroll.rendered, true);
            assert.equal(scroll.rows, names.length);
            assert.equal(scroll.pending, 0);
            assert.ok(scroll.before > 0 && Math.abs(scroll.immediate-scroll.before) <= 2
                && Math.abs(scroll.after-scroll.before) <= 2, JSON.stringify(scroll));
            assert.ok(performance.layouts <= 11, JSON.stringify(performance));
            assert.ok(performance.styles <= 16, JSON.stringify(performance));
            await cdp.evalFn(async () => {
                const list = document.getElementById('wbo-mgr-groups-list');
                const modal = list.closest('.wbo-manager-modal');
                const host = modal.matches('.wbo-touch-window.is-resized')
                    ? modal.querySelector('.wbo-mgr-window-scroll') : list;
                host.scrollTop = 0;
                await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            });
            assert.ok((await cdp.clickSelector('#wbo-mgr-pills [data-group-id="budget-1"]')).hit);
            await waitForCondition(cdp, () => document.querySelectorAll('#wbo-mgr-groups-list .wbo-book-row').length === 40);
            assert.equal(await cdp.evalFn(() => document.querySelectorAll('#wbo-mgr-groups-list [data-wbo-defer-group]').length), 0);
            assert.ok((await cdp.clickSelector('#wbo-mgr-pills [data-group-id="__default__"]')).hit);
            const state = await cdp.evalFn(() => {
                const list = document.querySelector('#wbo-mgr-groups-list');
                const before = list.querySelectorAll('.wbo-book-row').length;
                const pending = list.querySelectorAll('[data-wbo-defer-group]').length;
                document.querySelector('#wbo-mgr-batch-btn').click();
                const unchanged = list.querySelectorAll('.wbo-book-row').length === before
                    && list.querySelectorAll('[data-wbo-defer-group]').length === pending;
                const active = list.classList.contains('is-batch-mode');
                document.querySelector('.wbo-batch-done-btn').click();
                return [unchanged, active, list.classList.contains('is-batch-mode')];
            });
            assert.deepEqual(state, [true, true, false]);
            await cdp.typeInto('#wbo-mgr-search-input', 'budget-book-budget-2-39');
            await waitForCondition(cdp, () => document.querySelectorAll('#wbo-mgr-groups-list .wbo-book-row').length === 1);
            assert.equal(await cdp.evalFn(() => document.querySelectorAll('#wbo-mgr-groups-list [data-wbo-defer-group]').length), 0);
            await cdp.evalFn(async () => (await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-manager.js')).closeManagerModal());
            assert.deepEqual(cdp.getErrors().runtimeErrors, []);
        } finally {
            await cdp?.close();
            await server.stop();
        }
    });
}
