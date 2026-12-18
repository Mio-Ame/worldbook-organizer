import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

const globals = Array.from({ length: 10 }, (_, i) => `Global ${i + 1}`);
const favorite = 'Favorite';
const seed = createDefaultSeed({
    characters: [],
    selected_world_info: globals,
    worldbooks: Object.fromEntries([...globals, favorite].map(name => [name, { entries: {} }])),
    pluginSettings: {
        autoScanNewCharacters: false, showNativeOptgroups: true,
        groups: [{ id: 'test-group', name: 'Test group' }],
        assignments: { [favorite]: 'test-group' }, pinnedBooks: [favorite],
        globalHiddenGroupIds: [], editorHiddenGroupIds: [], allGroupsExpandLimit: 7,
    },
});

async function withPicker(verify) {
    const server = createMockStServer();
    let cdp;
    try {
        const url = await server.start();
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.mobile, query: 'mobile=1', seed });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list [data-mp-toggle="__globals__"]'));
        await verify(cdp);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

const readSection = (cdp, id) => cdp.evalFn(id => {
    const list = document.getElementById('wbo-mp-list');
    const head = list.querySelector(`[data-mp-toggle="${id}"]`);
    return {
        expanded: head?.getAttribute('aria-expanded'),
        rows: head?.parentElement.querySelectorAll('.wbo-mp-row').length || 0,
    };
}, id);

const readHeight = cdp => cdp.evalFn(() => {
    const list = document.getElementById('wbo-mp-list');
    const info = list._wboCapInfo;
    const contentH = [...list.querySelectorAll('.wbo-mp-sec')].reduce((sum, section) => {
        if (!section.getClientRects().length) return sum;
        const head = section.querySelector(':scope > .wbo-mp-sec-head');
        let height = head?.getClientRects().length ? head.getBoundingClientRect().height : 0;
        const body = section.querySelector(':scope > .wbo-mp-sec-body');
        if (body?.getClientRects().length) {
            for (const child of body.children) {
                if (child.getClientRects().length) height += child.getBoundingClientRect().height;
            }
        }
        return sum + height;
    }, 0);
    return {
        active: list.dataset.wboActivePill,
        contentH: info.contentH,
        renderedContentH: Math.ceil(contentH),
        px: info.px,
        actual: list.clientHeight,
        effective: info.pxEffective,
        rowH: info.rowH,
        rowHeights: info.rowHeights,
        rowSum: info.rowSum,
        limit: info.capGroups,
        capPx: info.capPx,
        hostSpaceH: info.containerH,
        mode: info.mode,
    };
});

function assertHeight(measured, label) {
    assert.equal(measured.contentH, measured.renderedContentH, `${label}: contentH reflects rendered rows ${JSON.stringify(measured)}`);
    const nRowSum = measured.rowHeights.slice(0, measured.limit).reduce((sum, height) => sum + height, 0)
        + Math.max(0, measured.limit - measured.rowHeights.length) * measured.rowH;
    assert.ok(Math.abs(measured.rowSum - nRowSum) <= measured.limit, `${label}: N-row sum uses the measured row heights ${JSON.stringify(measured)}`);
    const slack = Math.max(6, Math.ceil(measured.rowH * 0.2));
    const ceiling = Math.min(measured.rowSum + slack, measured.capPx, measured.hostSpaceH);
    const target = measured.mode === 'collapsed' || measured.active !== '__all__'
        ? Math.min(measured.contentH + 2, ceiling)
        : ceiling;
    assert.equal(measured.px, target, `${label}: target follows content and N-row ceiling ${JSON.stringify(measured)}`);
    assert.ok(measured.px <= ceiling, `${label}: target stays within the N-row ceiling ${JSON.stringify(measured)}`);
    assert.ok(Math.abs(measured.actual - measured.effective) <= 2, `${label}: diagnostic effective height matches clientHeight ${JSON.stringify(measured)}`);
    assert.ok(Math.abs(measured.actual - measured.px) <= 2, `${label}: rendered list matches target height ${JSON.stringify(measured)}`);
}

test('mobile all view expands and collapses global books within the configured row ceiling', async () => withPicker(async cdp => {
    const head = '#wbo-mp-list [data-mp-toggle="__globals__"]';
    const state = () => readSection(cdp, '__globals__');
    assert.deepEqual(await state(), { expanded: 'false', rows: 0 });
    await cdp.clickSelector(head);
    assert.deepEqual(await state(), { expanded: 'true', rows: globals.length });
    const expanded = await readHeight(cdp);
    assert.equal(expanded.active, '__all__');
    assertHeight(expanded, 'all view global expansion');
    await cdp.clickSelector(head);
    assert.deepEqual(await state(), { expanded: 'false', rows: 0 });
}));

test('mobile favorites and regular single-group views include expanded globals in their height', async () => withPicker(async cdp => {
    const pinnedPill = '#wbo-mp-pills [data-mp-pill="__pinned__"]';
    const globalsPill = '#wbo-mp-pills [data-mp-pill="__globals__"]';
    const groupPill = '#wbo-mp-pills [data-mp-pill="test-group"]';
    const pinned = '#wbo-mp-list [data-mp-toggle="__pinned__"]';
    const global = '#wbo-mp-list [data-mp-toggle="__globals__"]';

    await cdp.clickSelector(pinnedPill);
    assert.equal(await cdp.evalFn(() => document.getElementById('wbo-mp-list').dataset.wboActivePill), '__pinned__');
    await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list [data-mp-toggle="__pinned__"]'));
    if ((await readSection(cdp, '__pinned__')).expanded === 'false') await cdp.clickSelector(pinned);
    assert.deepEqual(await readSection(cdp, '__pinned__'), { expanded: 'true', rows: 1 });
    assertHeight(await readHeight(cdp), 'favorites section expansion');

    await cdp.clickSelector(pinned);
    const pinnedBase = await readHeight(cdp);
    await cdp.clickSelector(global);
    assert.deepEqual(await readSection(cdp, '__globals__'), { expanded: 'true', rows: globals.length });
    const pinnedWithGlobals = await readHeight(cdp);
    assert.equal(pinnedWithGlobals.active, '__pinned__');
    assert.equal(pinnedWithGlobals.contentH, pinnedBase.contentH + globals.length * 36);
    assertHeight(pinnedWithGlobals, 'favorites view global expansion');

    // The dedicated global pill must keep its plain key, while other views use a namespaced key.
    await cdp.clickSelector(globalsPill);
    assert.equal(await cdp.evalFn(() => document.getElementById('wbo-mp-list').dataset.wboActivePill), '__globals__');
    await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list [data-mp-toggle="__globals__"]'));
    await cdp.clickSelector(groupPill);
    const group = '#wbo-mp-list [data-mp-toggle="test-group"]';
    await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list [data-mp-toggle="test-group"]'));
    if ((await readSection(cdp, 'test-group')).expanded === 'true') await cdp.clickSelector(group);
    const groupBase = await readHeight(cdp);
    await cdp.clickSelector(global);
    assert.deepEqual(await readSection(cdp, '__globals__'), { expanded: 'true', rows: globals.length });
    const groupWithGlobals = await readHeight(cdp);
    assert.equal(groupWithGlobals.active, 'test-group');
    assert.equal(groupWithGlobals.contentH, groupBase.contentH + globals.length * 36);
    assertHeight(groupWithGlobals, 'regular single-group view global expansion');
}));
