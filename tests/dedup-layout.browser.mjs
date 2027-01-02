import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
const suite = process.env.WBO_E2E_SUITE;
const load = file => import(pathToFileURL(resolve(suite, 'lib', file)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const plugin = '/scripts/extensions/third-party/worldbook-organizer/';
async function fixture(run) {
    const server = createMockStServer(); const url = await server.start(); let cdp;
    try { cdp = await launchEdgeCdp(); await run(cdp, url); }
    finally { await cdp?.close(); await server.stop(); }
}
const openDedup = cdp => cdp.evalFn(async path => {
    const { openWorldbookDedupModal } = await import(path + 'src/panel-dedup.js');
    window.dedupLayout = openWorldbookDedupModal({ stack: true });
}, plugin);
const rect = (cdp, selector) => cdp.evalFn(s => {
    const r = document.querySelector(s).getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
}, selector);

test('R44: standard dedup header, equal tabs, compact controls, centered intro and desktop alignment', async () => fixture(async (cdp, url) => {
    for (const viewport of [VIEWPORTS.desktopWide, VIEWPORTS.mobile, { ...VIEWPORTS.mobile, width: 320 }, { ...VIEWPORTS.desktop, height: 370 }, { ...VIEWPORTS.desktop, height: 280 }]) {
        await resetAndBoot(cdp, url, { viewport, seed: createDefaultSeed() });
        await openManager(cdp); const manager = await rect(cdp, '.wbo-manager-modal');
        await openDedup(cdp);
        const layout = await cdp.evalFn(() => {
            const root = document.querySelector('.wbo-dedup-modal');
            const r = el => el.getBoundingClientRect();
            const tabs = [...root.querySelectorAll('[data-dedup-cat]')].map(r);
            const body = root.querySelector('.wbo-dedup-body'); const intro = root.querySelector('.wbo-dedup-intro');
            const close = root.querySelector('[data-dedup-close]'); const cr = r(close);
            return {
                title: root.querySelector('.wbo-modal-header .wbo-modal-title').textContent,
                titleVisible: root.querySelector('.wbo-modal-header').getClientRects().length > 0,
                closes: root.querySelectorAll('.wbo-modal-close, .wbo-stitch-win-close').length,
                closeHit: close.contains(document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2)),
                closeRound: parseFloat(getComputedStyle(close).borderRadius) >= cr.height / 2,
                widths: tabs.map(t => t.width), tops: tabs.map(t => t.top),
                tabsFill: r(root.querySelector('.wbo-dedup-seg')).width - (tabs[2].right - tabs[0].left),
                gap: r(root.querySelector('.wbo-dedup-threshold-pills')).left - r(root.querySelector('.wbo-dedup-threshold-label')).right,
                overflow: Math.max(root.querySelector('.wbo-dedup-root').scrollWidth - root.querySelector('.wbo-dedup-root').clientWidth, body.scrollWidth - body.clientWidth),
                shellOverflow: root.scrollWidth - root.clientWidth,
                shellEdges: [...root.querySelectorAll('[data-resize-dir]')].map(el=>({dir:el.dataset.resizeDir,left:r(el).left,right:r(el).right})),
                rootBounds: { left:r(root).left,right:r(root).right },
                center: (r(intro).top + r(intro).bottom - r(body).top - r(body).bottom) / 2,
                introHeight: r(intro).height, bodyHeight: body.clientHeight,
            };
        });
        console.log('R44 layout', JSON.stringify({ width: viewport.width, height: viewport.height, ...layout }));
        if (process.env.WBO_LAYOUT_SCREENSHOTS) await cdp.screenshot('r44-layout-' + viewport.width + '-' + viewport.height);
        assert.equal(layout.title, '世界书去重'); assert.equal(layout.titleVisible, true);
        assert.equal(layout.closes, 1); assert.ok(layout.closeHit && layout.closeRound, JSON.stringify(layout));
        assert.ok(Math.max(...layout.widths) - Math.min(...layout.widths) <= 1, JSON.stringify(layout));
        assert.ok(Math.max(...layout.tops) - Math.min(...layout.tops) <= 1);
        assert.ok(layout.tabsFill <= 12, JSON.stringify(layout));
        assert.ok(layout.gap >= 0 && layout.gap <= 8, JSON.stringify(layout)); assert.ok(layout.overflow <= 1, JSON.stringify(layout));
        // Resize hit edges intentionally extend 1px beyond the modal border;
        // assert that only their measured extension accounts for shell overflow.
        const resizeOverflow = Math.max(0, ...layout.shellEdges.map(edge => edge.right-layout.rootBounds.right));
        assert.ok(layout.shellOverflow <= Math.max(1, Math.ceil(resizeOverflow)+1), JSON.stringify(layout));
        if (layout.bodyHeight >= layout.introHeight) assert.ok(Math.abs(layout.center) <= 1, JSON.stringify(layout));
        else assert.equal(await cdp.evalFn(() => {
            const body = document.querySelector('.wbo-dedup-body'); body.scrollTop = body.scrollHeight;
            return body.querySelector('.wbo-dedup-intro').getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 1;
        }), true);
        if (!viewport.mobile) {
            const box = await rect(cdp, '.wbo-dedup-modal');
            console.log('R44 alignment', JSON.stringify({ viewport: [viewport.width, viewport.height], topDelta: box.top - manager.top, heightDelta: box.height - manager.height }));
            assert.ok(Math.abs(box.top - manager.top) <= 1 && Math.abs(box.height - manager.height) <= 1, JSON.stringify({ box, manager }));
            const max = '.wbo-dedup-modal [data-wbo-fullscreen-btn]';
            await cdp.clickSelector(max); const maximized = await rect(cdp, '.wbo-dedup-modal');
            assert.ok(maximized.width > box.width && maximized.left >= 0);
            await cdp.clickSelector(max); assert.deepEqual(await rect(cdp, '.wbo-dedup-modal'), box);
        }
        await cdp.clickSelector('[data-dedup-cat="similar"]');
        await cdp.clickSelector('[data-dedup-threshold-val="0.75"]');
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-dedup-threshold-val="0.75"]').getAttribute('aria-pressed')), 'true');
        await cdp.clickSelector('[data-dedup-skip-bound]');
        await cdp.clickSelector('[data-dedup-start]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-dedup-progress-wrap'));
        assert.equal(await cdp.evalFn(() => !!document.querySelector('.wbo-dedup-intro')), false);
        await cdp.clickSelector('[data-dedup-close]');
        assert.equal(await cdp.evalFn(() => !!document.querySelector('.wbo-dedup-modal')), false);
    }
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
}));

test('R45: desktop clear-selection shares search row, phone has no extra row, clear actions stay distinct', async () => fixture(async (cdp, url) => {
    for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
        await resetAndBoot(cdp, url, { viewport, seed: createDefaultSeed() });
        await cdp.evalFn(async path => {
            const host = document.createElement('div'); host.style.cssText = 'position:fixed;top:80px;left:20px';
            const select = document.createElement('select'); select.id = 'r45-select';
            select.add(new Option('', '')); select.add(new Option('普通测试书', '普通测试书', true, true));
            select.add(new Option('收藏测试书', '收藏测试书')); host.append(select); document.body.append(host);
            window.r45Changes = 0; select.addEventListener('change', () => window.r45Changes++);
            const { attachGroupedSelectControl } = await import(path + 'src/native-filter.js');
            attachGroupedSelectControl(select); host.querySelector('.wbo-popup-select-trigger').click();
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('#wbo-pop-clear'));
        const geometry = await cdp.evalFn(() => {
            const button = document.querySelector('#wbo-pop-clear'); const pop = button.closest('.wbo-mp-popover');
            const top = pop.querySelector('.wbo-mp-top'); const search = pop.querySelector('#wbo-pop-search');
            const br = button.getBoundingClientRect(), sr = search.getBoundingClientRect();
            return { nested: button.parentElement === top, visible: button.getClientRects().length > 0,
                center: (br.top + br.bottom - sr.top - sr.bottom) / 2,
                gap: pop.querySelector('.wbo-mp-pills-row').getBoundingClientRect().top - top.getBoundingClientRect().bottom };
        });
        console.log('R45 layout', JSON.stringify({ width: viewport.width, ...geometry }));
        assert.equal(geometry.nested, true, JSON.stringify(geometry));
        assert.equal(geometry.visible, !viewport.mobile); assert.equal(geometry.gap, 0);
        if (!viewport.mobile) assert.ok(Math.abs(geometry.center) <= 1, JSON.stringify(geometry));
        await cdp.typeInto('#wbo-pop-search', '普通');
        await cdp.clickSelector('#wbo-pop-search + .wbo-mp-search-clear');
        assert.deepEqual(await cdp.evalFn(() => [document.querySelector('#wbo-pop-search').value, document.querySelector('#r45-select').value, window.r45Changes]), ['', '普通测试书', 0]);
        if (!viewport.mobile) {
            await cdp.clickSelector('#wbo-pop-clear');
            assert.deepEqual(await cdp.evalFn(() => [document.querySelector('#r45-select').value, window.r45Changes]), ['', 1]);
            await cdp.evalFn(() => document.querySelector('#r45-select').parentElement.querySelector('.wbo-popup-select-trigger').click());
            assert.equal(await cdp.evalFn(() => document.querySelector('#wbo-pop-clear').getClientRects().length), 0);
        }
    }
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
}));

test('R44: desktop manual position/size survives maximize, reopen and refresh; resize while maximized stays fitted', async () => fixture(async (cdp, url) => {
    await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktopWide, seed: createDefaultSeed() });
    await openDedup(cdp);
    const initial = await rect(cdp, '.wbo-dedup-modal');
    const header = await rect(cdp, '.wbo-dedup-modal .wbo-modal-header');
    await cdp.mouseDrag(header.left + header.width / 2, header.top + 20, header.left + header.width / 2 + 65, header.top + 50);
    const moved = await rect(cdp, '.wbo-dedup-modal'); assert.ok(Math.abs(moved.left - initial.left - 65) <= 1);
    const edge = await rect(cdp, '.wbo-dedup-modal [data-resize-dir="se"]');
    await cdp.mouseDrag(edge.left + edge.width / 2, edge.top + edge.height / 2, edge.left + edge.width / 2 + 50, edge.top + edge.height / 2 - 45);
    const manual = await rect(cdp, '.wbo-dedup-modal'); assert.ok(manual.width > moved.width && manual.height < moved.height);
    const max = '.wbo-dedup-modal [data-wbo-fullscreen-btn]';
    await cdp.clickSelector(max); await cdp.resizeViewport(1200, 780);
    const maximized = await rect(cdp, '.wbo-dedup-modal');
    assert.deepEqual(maximized, { left: 16, top: 16, width: 1168, height: 748 });
    await cdp.resizeViewport(VIEWPORTS.desktopWide.width, VIEWPORTS.desktopWide.height);
    await cdp.clickSelector(max); assert.deepEqual(await rect(cdp, '.wbo-dedup-modal'), manual);
    const saved = await cdp.evalFn(() => JSON.parse(localStorage.getItem('wbo-desktop-window:dedup')));
    assert.deepEqual(saved, manual);
    await cdp.clickSelector('[data-dedup-close]'); await openDedup(cdp);
    assert.deepEqual(await rect(cdp, '.wbo-dedup-modal'), manual);
    await cdp.reload(); await openDedup(cdp);
    assert.deepEqual(await rect(cdp, '.wbo-dedup-modal'), manual);
    console.log('R44 remembered', JSON.stringify({ initial, manual, restored: await rect(cdp, '.wbo-dedup-modal') }));
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
}));

test('R45: ordinary phone editor picker keeps search and pills adjacent with clear-selection hidden', async () => fixture(async (cdp, url) => {
    await resetAndBoot(cdp, url, { viewport: VIEWPORTS.mobile, seed: createDefaultSeed() });
    await cdp.evalFn(async path => {
        const { openMobileEditorPickerSheet } = await import(path + 'src/native-filter/mobile-editor-picker.js');
        openMobileEditorPickerSheet();
    }, plugin);
    await waitForCondition(cdp, () => !!document.querySelector('#wbo-mp-search'));
    const layout = await cdp.evalFn(() => {
        const input = document.querySelector('#wbo-mp-search'); const top = input.closest('.wbo-mp-top');
        const pop = top.closest('.wbo-mp-popover');
        return { clearVisible: pop.querySelector('#wbo-mp-clear').getClientRects().length,
            nested: top.contains(pop.querySelector('#wbo-mp-clear')),
            gap: pop.querySelector('.wbo-mp-pills-row').getBoundingClientRect().top - top.getBoundingClientRect().bottom };
    });
    assert.deepEqual(layout, { clearVisible: 0, nested: true, gap: 0 });
    const selected = await cdp.evalFn(() => document.querySelector('#world_editor_select').value);
    await cdp.typeInto('#wbo-mp-search', '测试');
    await cdp.clickSelector('#wbo-mp-search + .wbo-mp-search-clear');
    assert.deepEqual(await cdp.evalFn(() => [document.querySelector('#wbo-mp-search').value, document.querySelector('#world_editor_select').value]), ['', selected]);
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
}));
