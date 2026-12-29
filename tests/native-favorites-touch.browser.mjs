import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

async function withHost(verify, viewport = VIEWPORTS.mobile, settings = {}) {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport, seed: createDefaultSeed({
            worldbooks: { '测试书甲': { entries: {} }, '测试书乙': { entries: {} } },
            selected_world_info: ['测试书甲'],
            pluginSettings: {
                autoScanNewCharacters: false, pinnedBooks: [],
                groups: [{ id: 'g-a', name: '测试分组甲' }, { id: 'g-b', name: '测试分组乙' }],
                assignments: { '测试书甲': 'g-a', '测试书乙': 'g-b' },
                ...settings,
            },
        }) });
        await verify(cdp, baseUrl);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

for (const kind of ['mobile-editor', 'desktop-editor', 'native-global', 'enhanced-global']) {
    test(`${kind} favorites use the saved label and can collapse and reopen`, async () => {
        await withHost(async (cdp) => {
            if (kind === 'mobile-editor') {
                await openManager(cdp);
                await cdp.clickSelector('.wbo-manager-modal .wbo-modal-close');
                await cdp.clickSelector('#wbo-mobile-editor-trigger');
            }
            else if (kind === 'desktop-editor') await cdp.evalFn(() => window.jQuery('#world_editor_select').select2('open'));
            else if (kind === 'native-global') await cdp.clickSelector('#WIMultiSelector .select2-container');
            else await cdp.evalFn(() => window.__ST_TEST_HELPERS__.openGrGlobalPopover());
            await waitForCondition(cdp, () => !!document.querySelector('[data-mp-pill="__pinned__"], [data-wbo-pill="__pinned__"]'));
            const pill = kind === 'mobile-editor' ? '[data-mp-pill="__pinned__"]' : '[data-wbo-pill="__pinned__"]';
            const active = await cdp.evalFn((sel) => document.querySelector(sel).classList.contains('is-active'), pill);
            if (!active) await cdp.clickSelector(pill);
            assert.match(await cdp.evalFn((sel) => document.querySelector(sel).textContent, pill), /已收藏/);
            const head = kind === 'mobile-editor' ? '[data-mp-toggle="__pinned__"]'
                : kind === 'desktop-editor' ? 'li[data-wbo-dd-group="__pinned__"] > .select2-results__group.wbo-dd-group-head'
                    : kind === 'native-global' ? '.wbo-global-group-heading'
                        : '.wbo-pop-section[data-wbo-dd-group="__pinned__"] > .wbo-dd-group-head';
            assert.equal(await cdp.evalFn((sel) => {
                const el = document.querySelector(sel);
                return Boolean(el && !el.hidden && !el.matches('.is-static, .is-isolated'));
            }, head), true, 'favorites heading must be interactive, with the same chevron as other groups');
            const row = kind === 'mobile-editor' ? '[data-mp-world="测试书乙"]'
                : kind === 'desktop-editor' ? 'li[data-wbo-dd-group="__pinned__"] [data-pin-world="测试书乙"]'
                : kind === 'enhanced-global' ? '#gr-global-dropdown-container [data-pin-world="测试书乙"]'
                    : '.select2-dropdown [data-pin-world="测试书乙"]';
            await cdp.clickSelector(head);
            assert.equal(await cdp.evalFn((sel) => (document.querySelector(sel)?.getBoundingClientRect().height || 0) > 0, row), false);
            await cdp.clickSelector(head);
            assert.equal(await cdp.evalFn((sel) => document.querySelector(sel)?.getBoundingClientRect().height > 0, row), true);
            if (kind === 'desktop-editor') {
                const summary = await cdp.evalFn((sel) => {
                    const h = document.querySelector(sel);
                    return { text: h.textContent, count: h.dataset.wboGroupCount,
                        rows: [...document.querySelectorAll('.select2-dropdown [data-pin-world="测试书乙"]')]
                            .filter(el => el.getClientRects().length > 0).length,
                        icon: Boolean(h.querySelector('[data-wbo-fold-icon]')) };
                }, head);
                assert.match(summary.text, /已收藏.*1/);
                assert.equal(summary.count, '1');
                assert.equal(summary.rows, 1, 'a favorite must be visible once, not again in its origin group');
                assert.equal(summary.icon, true);
                // Select the book label, not its independent favorite toggle.
                await cdp.clickSelector('li[data-wbo-dd-group="__pinned__"] li[data-wbo-mirror-of="测试书乙"] .wbo-s2-title');
                assert.equal(await cdp.evalFn(() => document.getElementById('world_editor_select').selectedOptions[0]?.textContent.trim()), '测试书乙');
            }
            if (kind === 'enhanced-global') {
                await cdp.clickSelector('[data-wbo-pill="g-b"]');
                // In an ordinary group the favorite lives under its origin heading, not a second favorites block.
                assert.equal(await cdp.evalFn(sel => document.querySelector(sel)?.getClientRects().length > 0, head), false);
                const originHead = '#gr-global-dropdown-container .wbo-pop-section[data-wbo-dd-group="g-b"] > .wbo-dd-group-head';
                await cdp.clickSelector(originHead);
                assert.equal(await cdp.evalFn((sel) => (document.querySelector(sel)?.getBoundingClientRect().height || 0) > 0, row), false,
                    'the visible origin group also folds its favorited row');
                assert.equal(await cdp.evalFn(sel => document.querySelector(sel)?.getAttribute('aria-expanded'), originHead), 'false');
                await cdp.clickSelector(originHead);
                assert.equal(await cdp.evalFn((sel) => document.querySelector(sel)?.getBoundingClientRect().height > 0, row), true);
                assert.equal(await cdp.evalFn(sel => document.querySelector(sel)?.getAttribute('aria-expanded'), originHead), 'true');
            }
        }, kind === 'mobile-editor' || kind === 'enhanced-global' ? VIEWPORTS.mobile : VIEWPORTS.desktop,
        { pinnedBooks: ['测试书乙'] });
    });
}

async function tap(cdp, selector, move = 0) {
    const point = await cdp.evalFn((sel) => {
        const el = document.querySelector(sel);
        el.scrollIntoView({ block: 'nearest' });
        const r = el.getBoundingClientRect();
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        return { x, y, id: 1, visible: r.width > 0 && r.height > 0 && r.left >= -1 && r.right <= innerWidth + 1,
            hit: el.contains(document.elementFromPoint(x, y)) };
    }, selector);
    assert.equal(point.visible, true, 'the real-touch target must remain fully within the narrow viewport');
    assert.equal(point.hit, true, 'the real-touch target must hit the star, not a hidden row or another element');
    const { visible, hit, ...touch } = point;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch] });
    if (move) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...touch, y: touch.y + move }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.evalFn(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

for (const enhanced of [false, true]) {
    test(`mobile ${enhanced ? 'enhanced' : 'native'} global favorite responds once per real touch without selecting the book`, async () => {
        await withHost(async (cdp, baseUrl) => {
            if (enhanced) await cdp.evalFn(() => window.__ST_TEST_HELPERS__.openGrGlobalPopover());
            else {
                await cdp.setViewport(VIEWPORTS.mobile);
                await cdp.clickSelector('#WIMultiSelector .select2-container');
            }
            const root = enhanced ? '#gr-global-dropdown-container' : '.select2-dropdown';
            const pin = `${root} [data-pin-world="测试书乙"]`;
            await waitForCondition(cdp, () => !!document.querySelector('[data-pin-world="测试书乙"]'));
            const favorites = () => cdp.evalFn(() => SillyTavern.getContext().extensionSettings.worldbook_organizer.pinnedBooks);
            const selection = () => cdp.evalFn(() => [...document.getElementById('world_info').selectedOptions].map((o) => o.textContent));
            const before = await selection();
            await tap(cdp, pin);
            assert.deepEqual(await favorites(), ['测试书乙'], 'touch should add favorite');
            assert.deepEqual(await selection(), before, 'favorite must not change enabled global books');
            assert.equal(await cdp.evalFn((sel) => document.querySelector(sel)?.getAttribute('aria-pressed'), pin), 'true');
            if (!enhanced) {
                // Pinning regroups the row into the saved collapsed favorites block; reveal it before touching again.
                const head = root + ' .wbo-global-group-head[data-wbo-dd-group="__pinned__"]';
                if (await cdp.evalFn(sel => document.querySelector(sel)?.getAttribute('aria-expanded') === 'false', head)) {
                    await cdp.clickSelector(head);
                }
            }
            await tap(cdp, pin);
            assert.deepEqual(await favorites(), [], 'second touch should remove favorite exactly once');
            await tap(cdp, pin, 45);
            assert.deepEqual(await favorites(), [], 'a drag starting on the star must not favorite');
            await cdp.evalFn((sel) => document.querySelector(sel).click(), pin);
            assert.deepEqual(await favorites(), ['测试书乙'], 'keyboard/programmatic click remains available');
            assert.deepEqual(await selection(), before);
            assert.equal(await cdp.evalFn((sel) => document.querySelector(sel).getBoundingClientRect().height > 0, root), true);
            await waitForCondition(cdp, async () => {
                const saved = await fetch('/__test/state').then((r) => r.json());
                return saved.extension_settings.worldbook_organizer.pinnedBooks.includes('测试书乙');
            });
            await cdp.navigate(baseUrl);
            await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-wand-entry')));
            assert.deepEqual(await favorites(), ['测试书乙'], 'favorite survives a reload');
            assert.deepEqual(await selection(), before);
        }, enhanced ? VIEWPORTS.mobile : VIEWPORTS.desktop);
    });
}

for (const width of [360, 390]) {
    test(`mobile enhanced favorite regroup keeps the ${width}px popup bounded while pills scroll and expand`, async (t) => {
        await withHost(async (cdp) => {
            await cdp.evalFn(() => window.__ST_TEST_HELPERS__.openGrGlobalPopover());
            const root = '#gr-global-dropdown-container';
            const pin = `${root} [data-pin-world="测试书乙"]`;
            await waitForCondition(cdp, () => !!document.querySelector('#gr-global-dropdown-container [data-pin-world="测试书乙"]'));
            await tap(cdp, pin);
            // Regrouping restores saved pill scroll at 35/110/210ms; measure user scrolling after that phase.
            await new Promise(resolve => setTimeout(resolve, 240));
            const measure = () => {
                const pop = document.querySelector('#gr-global-dropdown-container');
                const bar = pop.querySelector('.wbo-pop-filter-bar');
                const rail = bar.querySelector('.wbo-dd-pill-scroll');
                const rect = pop.getBoundingClientRect();
                const pills = [...rail.querySelectorAll('.wbo-dd-pill')].filter(el => el.getClientRects().length);
                return {
                    left: rect.left, right: rect.right, viewport: innerWidth,
                    maxScroll: rail.scrollWidth - rail.clientWidth, scroll: rail.scrollLeft,
                    expanded: bar.classList.contains('is-expanded'),
                    rows: new Set(pills.map(el => Math.round(el.getBoundingClientRect().top))).size,
                    folds: [...pop.querySelectorAll('.wbo-dd-group-head')].map(el => [el.textContent, el.getAttribute('aria-expanded')]),
                };
            };
            const bounded = (state) => assert.ok(state.left >= -1 && state.right <= state.viewport + 1,
                `popup must not push touch targets beyond the viewport: ${JSON.stringify(state)}`);
            const before = await cdp.evalFn(measure);
            bounded(before);
            assert.ok(before.maxScroll > 0, 'the narrow rail must retain horizontal scrolling');
            await cdp.evalFn(() => {
                const rail = document.querySelector('#gr-global-dropdown-container .wbo-dd-pill-scroll');
                rail.scrollLeft = rail.scrollWidth;
            });
            const scrolled = await cdp.evalFn(measure);
            assert.ok(Math.abs(scrolled.scroll - scrolled.maxScroll) <= 2, JSON.stringify(scrolled));
            const expand = `${root} .wbo-dd-expand-btn`;
            await cdp.clickSelector(expand);
            const expanded = await cdp.evalFn(measure);
            bounded(expanded);
            assert.equal(expanded.expanded, true);
            assert.ok(expanded.rows >= 2, 'expanded pills must wrap, not disappear');
            assert.deepEqual(expanded.folds, before.folds, 'expanding pills must not fold book groups');
            await cdp.clickSelector(expand);
            const restored = await cdp.evalFn(measure);
            bounded(restored);
            assert.equal(restored.expanded, false);
            assert.ok(restored.maxScroll > 0);
            assert.deepEqual(restored.folds, before.folds);
            await tap(cdp, pin);
            assert.deepEqual(await cdp.evalFn(() => SillyTavern.getContext().extensionSettings.worldbook_organizer.pinnedBooks), []);
            t.diagnostic(JSON.stringify({ width, before, scrolled, expanded, restored }));
        }, { ...VIEWPORTS.mobile, name: `${width}x844`, width }, {
            groups: [{ id: 'g-a', name: '用于验证横滑的较长分组甲' }, { id: 'g-b', name: '用于验证横滑的较长分组乙' }],
        });
    });
}

test('R11 Wave 1: expanded global pill bar hits pinned 全部 at center and inner edge before and after vertical scroll', async () => {
    const groups = Array.from({ length: 24 }, (_, i) => ({ id: `g-${i + 1}`, name: `展开测试分组${String(i + 1).padStart(2, '0')}` }));
    const assignments = { '测试书甲': 'g-1', '测试书乙': 'g-2' };
    await withHost(async (cdp) => {
        await cdp.clickSelector('#WIMultiSelector .select2-container');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-global-dd-bar .is-pinned-all'));
        await cdp.clickSelector('.wbo-global-dd-bar [data-wbo-pill="g-2"]');
        const beforeSelection = await cdp.evalFn(() => [...document.getElementById('world_info').selectedOptions].map((o) => o.textContent));
        const beforeMounted = await cdp.evalFn(() => document.getElementById('world_info').options.length);
        const expandSel = '.wbo-global-dd-bar .wbo-pill-expand-btn';
        await cdp.clickSelector(expandSel);
        await waitForCondition(cdp, () => document.querySelector('.wbo-global-dd-bar')?.classList.contains('is-expanded'));
        const probeAllHit = async () => cdp.evalFn(() => {
            const bar = document.querySelector('.wbo-global-dd-bar');
            const all = bar.querySelector('.is-pinned-all');
            const exp = bar.querySelector('.wbo-pill-expand-btn');
            const r = all.getBoundingClientRect();
            const cHit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            const eHit = document.elementFromPoint(r.right - 2, r.top + r.height / 2);
            const re = exp.getBoundingClientRect();
            const expHit = document.elementFromPoint(re.left + re.width / 2, re.top + re.height / 2);
            return {
                centerSelf: cHit === all || all.contains(cHit),
                edgeSelf: eHit === all || all.contains(eHit),
                expSelf: expHit === exp || exp.contains(expHit),
                center: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
                edge: { x: r.right - 2, y: r.top + r.height / 2 },
            };
        });
        const hit1 = await probeAllHit();
        assert.equal(hit1.centerSelf, true, 'expanded 全部 center must hit itself');
        assert.equal(hit1.edgeSelf, true, 'expanded 全部 inner edge must hit itself');
        assert.equal(hit1.expSelf, true, 'expand arrow must hit itself');
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...hit1.center, id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitForCondition(cdp, () => document.querySelector('.wbo-global-dd-bar .is-pinned-all')?.classList.contains('is-active'));
        await cdp.clickSelector('.wbo-global-dd-bar [data-wbo-pill="g-2"]');
        await cdp.evalFn(() => {
            const rail = document.querySelector('.wbo-global-dd-bar .wbo-dd-pill-scroll');
            if (rail) rail.scrollTop = 44;
        });
        const hit2 = await probeAllHit();
        assert.equal(hit2.centerSelf, true, 'after vertical scroll, 全部 center must still hit itself');
        assert.equal(hit2.edgeSelf, true, 'after vertical scroll, 全部 inner edge must still hit itself');
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...hit2.edge, id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitForCondition(cdp, () => document.querySelector('.wbo-global-dd-bar .is-pinned-all')?.classList.contains('is-active'));
        assert.deepEqual(await cdp.evalFn(() => [...document.getElementById('world_info').selectedOptions].map((o) => o.textContent)), beforeSelection);
        assert.equal(await cdp.evalFn(() => document.getElementById('world_info').options.length), beforeMounted);
    }, VIEWPORTS.mobile, { groups, assignments });
});
