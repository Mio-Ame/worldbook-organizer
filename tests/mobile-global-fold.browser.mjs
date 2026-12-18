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

const globals = Array.from({ length: 4 }, (_, i) => `Global ${i + 1}`);
const favorite = 'Favorite';
const seed = createDefaultSeed({
    characters: [],
    selected_world_info: globals,
    worldbooks: Object.fromEntries([...globals, favorite].map(name => [name, { entries: {} }])),
    pluginSettings: {
        autoScanNewCharacters: false, showNativeOptgroups: true,
        groups: [{ id: 'test-group', name: 'Test group' }],
        assignments: { [favorite]: 'test-group' }, pinnedBooks: [favorite],
        globalHiddenGroupIds: [], editorHiddenGroupIds: [],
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

test('mobile all view expands and collapses global books', async () => withPicker(async cdp => {
    const head = '#wbo-mp-list [data-mp-toggle="__globals__"]';
    const state = () => cdp.evalFn(() => {
        const head = document.querySelector('#wbo-mp-list [data-mp-toggle="__globals__"]');
        return {
            active: document.querySelector('#wbo-mp-pills .is-active')?.dataset.mpPill,
            expanded: head?.getAttribute('aria-expanded'),
            rows: head?.parentElement.querySelectorAll('.wbo-mp-row').length,
        };
    });
    assert.deepEqual(await state(), { active: '__all__', expanded: 'false', rows: 0 });
    await cdp.clickSelector(head);
    assert.deepEqual(await state(), { active: '__all__', expanded: 'true', rows: globals.length });
    await cdp.clickSelector(head);
    assert.deepEqual(await state(), { active: '__all__', expanded: 'false', rows: 0 });
}));

test('mobile favorites view measures expanded globals in the list height', async () => withPicker(async cdp => {
    await cdp.clickSelector('#wbo-mp-pills [data-mp-pill="__pinned__"]');
    const pinned = '#wbo-mp-list [data-mp-toggle="__pinned__"]';
    const global = '#wbo-mp-list [data-mp-toggle="__globals__"]';
    await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list [data-mp-toggle="__pinned__"]'));
    if (await cdp.evalFn(() => document.querySelector('#wbo-mp-list [data-mp-toggle="__pinned__"]').getAttribute('aria-expanded') === 'true')) {
        await cdp.clickSelector(pinned);
    }
    assert.equal(await cdp.evalFn(() => document.querySelector('#wbo-mp-list [data-mp-toggle="__pinned__"]').getAttribute('aria-expanded')), 'false');
    await cdp.clickSelector(global);
    const measured = await cdp.evalFn(() => {
        const list = document.getElementById('wbo-mp-list');
        const head = list.querySelector('[data-mp-toggle="__globals__"]');
        const rows = [...head.parentElement.querySelectorAll('.wbo-mp-row')];
        const info = list._wboCapInfo;
        const headHeight = [...list.querySelectorAll('.wbo-mp-sec-head')].reduce((sum, el) => sum + el.getBoundingClientRect().height, 0);
        const rowsHeight = rows.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0);
        return {
            expanded: head.getAttribute('aria-expanded'), rows: rows.length,
            contentH: info.contentH, expected: Math.ceil(headHeight + rowsHeight),
            px: info.px, actual: list.clientHeight, effective: info.pxEffective,
            limit: info.capGroups, rowH: info.rowH,
        };
    });
    assert.equal(measured.expanded, 'true');
    assert.equal(measured.rows, globals.length);
    assert.equal(measured.contentH, measured.expected, JSON.stringify(measured));
    assert.ok(measured.px >= Math.min(measured.contentH, measured.rowH * measured.limit) - 2, JSON.stringify(measured));
    assert.ok(Math.abs(measured.actual - measured.effective) <= 2, JSON.stringify(measured));
}));
