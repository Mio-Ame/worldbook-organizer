import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const load = name => import(pathToFileURL(resolve(process.env.WBO_E2E_SUITE, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');

function fixture(total) {
    const size = Math.min(1200, total);
    const names = Array.from({ length: total }, (_, i) => 'sample-' + String(i).padStart(4, '0'));
    return createDefaultSeed({
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(names.map(name => [name, { entries: {} }])),
        pluginSettings: {
            groups: [{ id: 'large', name: 'A', collapsed: false }, { id: 'other', name: 'B', collapsed: true }],
            assignments: Object.fromEntries(names.map((name, i) => [name, i < size ? 'large' : 'other'])),
            pinnedBooks: [], activeFilterGroupId: '__all__', autoScanNewCharacters: false,
            globalHiddenGroupIds: [], editorHiddenGroupIds: [], groupPanelExpanded: false,
        },
    });
}

for (const total of [141, 4466]) {
    test('C2 manager fold, idle cap, scroll, selection and cleanup at ' + total, { timeout: 90000 }, async t => {
        const server = createMockStServer();
        const base = await server.start();
        t.after(() => server.stop());
        const cdp = await launchEdgeCdp();
        t.after(() => cdp.close());
        await resetAndBoot(cdp, base, { seed: fixture(total), viewport: VIEWPORTS.desktop });
        const size = Math.min(total, 1200);
        const open = () => cdp.evalFn(async () => {
            const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-manager.js');
            panel.openManagerModal();
        });
        const close = () => cdp.evalFn(async () => {
            const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-manager.js');
            panel.closeManagerModal();
            await new Promise(r => setTimeout(r, 1000));
            return document.querySelectorAll('.wbo-manager-modal, #wbo-mgr-groups-list').length;
        });
        const capped = () => waitForCondition(cdp, () =>
            document.querySelectorAll('.wbo-group[data-group-id="large"] .wbo-book-row').length === 120, 10000);
        const allRows = () => waitForCondition(cdp, () => {
            const group = document.querySelector('.wbo-group[data-group-id="large"]');
            return group && group.querySelectorAll('.wbo-book-row').length === Number(group.dataset.bookCount);
        }, 15000);
        const listenerCount = async () => {
            const counts = [];
            for (const expression of ['window', 'document', 'visualViewport']) {
                const { result } = await cdp.send('Runtime.evaluate', { expression });
                const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId, depth: 0 });
                counts.push(listeners.length);
                await cdp.send('Runtime.releaseObject', { objectId: result.objectId });
            }
            return counts;
        };
        await open();
        await capped();
        await new Promise(r => setTimeout(r, 450));
        const idle = await cdp.evalFn(() => {
            const list = document.querySelector('#wbo-mgr-groups-list');
            const rows = list.querySelectorAll('.wbo-book-row').length;
            list.scrollTop = list.scrollHeight;
            return rows;
        });
        assert.equal(idle, 120);
        await allRows();
        if (total === 4466) {
            const drift = await cdp.evalFn(async () => {
                const list = document.querySelector('#wbo-mgr-groups-list');
                const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                list.scrollTop = 9769;
                await frame();
                const before = list.scrollTop;
                document.querySelector('#wbo-mgr-batch-btn').click();
                await frame();
                const during = list.scrollTop;
                document.querySelector('.wbo-batch-done-btn').click();
                await frame();
                return [before, during, list.scrollTop];
            });
            t.diagnostic(JSON.stringify({drift}));
            assert.deepEqual(drift, [9769, 9769, 9769]);
        }
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('#wbo-mgr-groups-list .wbo-book-row').length), size);
        await cdp.evalFn(() => { document.querySelector('#wbo-mgr-groups-list').scrollTop = 0; });
        await new Promise(r => setTimeout(r, 300));
        const folds = await cdp.evalFn(async () => {
            const group = document.querySelector('.wbo-group[data-group-id="large"]');
            const button = group.querySelector('.wbo-group-toggle');
            const oldBody = group.querySelector('.wbo-group-body');
            const frame = () => new Promise(r => requestAnimationFrame(r));
            function check(expanded) {
                const chevron = button.querySelector('.wbo-chevron');
                if (!group.isConnected || group.classList.contains('is-collapsed') === expanded
                    || button.getAttribute('aria-expanded') !== String(expanded)
                    || !chevron?.classList.contains(expanded ? 'fa-chevron-down' : 'fa-chevron-right')
                    || group.querySelectorAll('.wbo-group-body').length !== Number(expanded)) {
                    throw Error('fold state mismatch ' + button.outerHTML.slice(0, 400));
                }
            }
            const timings = [];
            for (let i = 0; i < 6; i++) {
                await frame();
                const start = performance.now();
                button.click();
                const sync = performance.now() - start;
                const expanded = Boolean(i % 2);
                await frame();
                timings.push({ expanded, sync, frame: performance.now() - start });
                check(expanded);
                if (!i) {
                    if (oldBody.isConnected || !oldBody.hidden) throw Error('stale interactive body');
                    const deadline = Date.now() + 5000;
                    while (oldBody.childNodes.length && Date.now() < deadline) await frame();
                    if (oldBody.childNodes.length) throw Error('detached body did not drain');
                }
            }
            for (let i = 0; i < 10; i++) {
                button.click();
                await Promise.resolve();
                check(Boolean(i % 2));
            }
            return timings;
        });
        t.diagnostic(JSON.stringify({ total, size, idle, folds }));
        assert.ok(folds.every(f => f.frame < 50));
        assert.ok(folds.filter(f => !f.expanded).every(f => f.sync < 10));
        await capped();
        const mode = await cdp.evalFn(() => {
            const list = document.querySelector('#wbo-mgr-groups-list');
            const group = list.querySelector('.wbo-group[data-group-id="large"]');
            const initial = list.querySelectorAll('*').length;
            const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
            let rebuilds = 0;
            Object.defineProperty(list, 'innerHTML', { ...descriptor, set(html) {
                rebuilds++;
                descriptor.set.call(this, html);
            } });
            const observer = new MutationObserver(() => {});
            observer.observe(list, {childList:true, subtree:true});
            const start = performance.now();
            document.querySelector('#wbo-mgr-batch-btn').click();
            const elapsed = performance.now() - start;
            const delta = list.querySelectorAll('*').length - initial;
            const writes = observer.takeRecords().length;
            observer.disconnect();
            delete list.innerHTML;
            if (rebuilds !== 0) throw new Error('batch innerHTML writes: ' + rebuilds);
            group.querySelector('.wbo-batch-group-check').click();
            return { delta, elapsed, writes, rows: group.querySelectorAll('.wbo-book-row').length,
                checked: group.querySelector('.wbo-batch-group-check').checked,
                inputs: list.querySelectorAll('.wbo-book-row .wbo-batch-check').length };
        });
        t.diagnostic(JSON.stringify({ total, mode }));
        assert.deepEqual({...mode, elapsed:0}, {delta:0,elapsed:0,writes:0,rows:120,checked:true,inputs:0});
        await cdp.evalFn(() => {
            const list = document.querySelector('#wbo-mgr-groups-list');
            list.scrollTop = list.scrollHeight;
        });
        await allRows();
        const selected = () => cdp.evalFn(() => document.querySelectorAll('.wbo-group[data-group-id="large"] .wbo-book-row.is-batch-selected').length);
        assert.equal(await selected(), size);
        await cdp.evalFn(() => document.querySelector('.wbo-group[data-group-id="large"] .wbo-batch-group-check').click());
        await waitForCondition(cdp, () => !document.querySelector('.wbo-book-row.is-batch-selected'));
        await cdp.clickSelector('#wbo-batch-toggle-all');
        await waitForCondition(cdp, () => {
            const group = document.querySelector('.wbo-group[data-group-id="large"]');
            return group.querySelectorAll('.wbo-book-row.is-batch-selected').length === Number(group.dataset.bookCount);
        });
        const exit = await cdp.evalFn(() => {
            const list = document.querySelector('#wbo-mgr-groups-list');
            const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
            let rebuilds = 0;
            Object.defineProperty(list, 'innerHTML', { ...descriptor, set(html) {
                rebuilds++;
                descriptor.set.call(this, html);
            } });
            const observer = new MutationObserver(() => {});
            observer.observe(list, {childList:true, subtree:true});
            document.querySelector('.wbo-batch-done-btn').click();
            const writes = observer.takeRecords().length;
            observer.disconnect();
            delete list.innerHTML;
            if (rebuilds !== 0) throw new Error('batch innerHTML writes: ' + rebuilds);
            return [writes, list.querySelectorAll('.is-batch-selected, .wbo-batch-group-check:checked, .wbo-batch-group-check:indeterminate').length];
        });
        assert.deepEqual(exit,[0,0]);
        assert.equal(await close(), 0);
        const before = await listenerCount();
        for (let i = 0; i < 3; i++) {
            await open();
            await capped();
            assert.equal(await close(), 0);
            assert.deepEqual(await listenerCount(), before);
        }
        t.diagnostic('window/document/visualViewport listeners after warm-up and 3 cycles: ' + before.join('/'));
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    });
}
