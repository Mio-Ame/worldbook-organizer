import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (file) => import(pathToFileURL(resolve(suite, 'lib', file)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const plugin = '/scripts/extensions/third-party/worldbook-organizer/';

function entry(uid, title, content, displayIndex) {
    return { uid, comment: title, key: ['词'], content, displayIndex, disable: false, constant: false, selective: false, position: 4, depth: 4, order: 100 + uid, role: 0 };
}

test('stitch portal menus open/close without rebuilding or scrolling either pane list', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const leftEntries = {};
        leftEntries[0] = entry(0, '长条目', '长正文内容。'.repeat(2400), 0);
        for (let i = 1; i <= 28; i += 1) leftEntries[i] = entry(i, `左条目 ${i}`, `左正文 ${i}`, i);
        const rightEntries = {
            0: entry(0, '语法异常条目', '<div>未闭合标签', 0),
            1: entry(1, '右条目 1', '右正文 1', 1),
        };
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.desktop,
            seed: createDefaultSeed({ worldbooks: { 长书: { entries: leftEntries }, 右书: { entries: rightEntries } } }),
        });
        await cdp.evalFn(async (path) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.__portalStitch = openWorldbookStitchModal({ stack: true, leftBook: '长书', rightBook: '右书' });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('[data-toggle-expand="left"][data-uid="0"]'));
        await cdp.evalFn(() => document.querySelector('[data-toggle-expand="left"][data-uid="0"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-inline-panel'));

        await cdp.evalFn(() => {
            const left = document.querySelector('[data-pane-list="left"]');
            const right = document.querySelector('[data-pane-list="right"]');
            left.scrollTop = Math.floor((left.scrollHeight - left.clientHeight) / 2);
            window.__portalSnapshot = {
                leftNode: left,
                rightNode: right,
                leftRow: left.querySelector('[data-stitch-row="left"][data-entry-uid="15"]'),
                rightRow: right.querySelector('[data-stitch-row="right"][data-entry-uid="1"]'),
                leftTop: left.scrollTop,
                rightTop: right.scrollTop,
                mutations: 0,
            };
            window.__portalObserver = new MutationObserver((records) => {
                window.__portalSnapshot.mutations += records.filter((r) => r.type === 'childList').length;
            });
            window.__portalObserver.observe(left, { childList: true, subtree: true });
            window.__portalObserver.observe(right, { childList: true, subtree: true });
        });
        const initial = await cdp.evalFn(() => ({
            leftTop: window.__portalSnapshot.leftTop,
            leftMax: window.__portalSnapshot.leftNode.scrollHeight - window.__portalSnapshot.leftNode.clientHeight,
            rightTop: window.__portalSnapshot.rightTop,
        }));
        assert.ok(initial.leftMax > 80 && initial.leftTop > 20, 'left pane must be scrolled to its middle before testing portals');

        const assertStable = async (label) => {
            const state = await cdp.evalFn(() => {
                const snap = window.__portalSnapshot;
                const left = document.querySelector('[data-pane-list="left"]');
                const right = document.querySelector('[data-pane-list="right"]');
                return {
                    sameLists: left === snap.leftNode && right === snap.rightNode,
                    sameRows: left.querySelector('[data-stitch-row="left"][data-entry-uid="15"]') === snap.leftRow
                        && right.querySelector('[data-stitch-row="right"][data-entry-uid="1"]') === snap.rightRow,
                    leftTop: left.scrollTop,
                    rightTop: right.scrollTop,
                    mutations: snap.mutations,
                };
            });
            assert.equal(state.sameLists, true, `${label}: pane list nodes replaced`);
            assert.equal(state.sameRows, true, `${label}: pane row nodes replaced`);
            assert.equal(state.leftTop, initial.leftTop, `${label}: left scrollTop moved`);
            assert.equal(state.rightTop, initial.rightTop, `${label}: right scrollTop moved`);
            assert.equal(state.mutations, 0, `${label}: pane list childList mutated`);
        };

        // Bottom pane syntax inspector: open and close.
        await waitForCondition(cdp, () => !!document.querySelector('[data-syntax-panel-toggle="right"]'));
        await cdp.evalFn(() => document.querySelector('[data-syntax-panel-toggle="right"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-syntax-popover="right"]'));
        await assertStable('syntax popover opened');
        await cdp.evalFn(() => document.querySelector('[data-syntax-pop-over="right"]') || document.querySelector('[data-syntax-popover="right"] [data-syntax-pop-close]')?.click());
        await waitForCondition(cdp, () => !document.querySelector('[data-syntax-popover="right"]'));
        await assertStable('syntax popover closed');

        // Top chrome tools menu: open and close.
        await cdp.evalFn(() => document.querySelector('[data-stitch-tools-toggle]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-tools-menu]'));
        await assertStable('tools menu opened');
        await cdp.evalFn(() => document.querySelector('[data-stitch-tools-toggle]').click());
        await waitForCondition(cdp, () => !document.querySelector('[data-stitch-tools-menu]'));
        await assertStable('tools menu closed');

        // Bottom pane +新建 menu: open and close.
        await cdp.evalFn(() => document.querySelector('[data-create-menu-toggle="right"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-create-menu="right"]'));
        await assertStable('create menu opened');
        await cdp.evalFn(() => document.querySelector('[data-create-menu-toggle="right"]').click());
        await waitForCondition(cdp, () => !document.querySelector('[data-create-menu="right"]'));
        await assertStable('create menu closed');

        const observerResult = await cdp.evalFn(() => {
            window.__portalObserver.disconnect();
            return { mutations: window.__portalSnapshot.mutations };
        });
        assert.equal(observerResult.mutations, 0);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('preset picker open/close and async name load never rebuilds either pane list', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const leftEntries = {};
        leftEntries[0] = entry(0, '长条目', '长正文内容。'.repeat(2400), 0);
        for (let i = 1; i <= 24; i += 1) leftEntries[i] = entry(i, `左条目 ${i}`, `左正文 ${i}`, i);
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.desktop,
            seed: createDefaultSeed({ worldbooks: { 长书: { entries: leftEntries } } }),
        });
        await cdp.evalFn(async (pluginPath) => {
            window.__presetStore = {
                预设甲: { prompts: [{ identifier: 'p1', name: '条目', content: '正文', enabled: true }], prompt_order: [] },
            };
            const getContext = SillyTavern.getContext;
            const hostFetch = window.fetch.bind(window);
            window.fetch = async (resource, options) => {
                if (resource === '/api/settings/get') {
                    return Response.json({
                        openai_setting_names: Object.keys(window.__presetStore),
                        openai_settings: Object.values(window.__presetStore).map((p) => JSON.stringify(p)),
                    });
                }
                if (resource === '/api/presets/get') {
                    const { name } = JSON.parse(options.body);
                    const payload = window.__presetStore[name];
                    return payload ? Response.json({ preset: payload }) : new Response(null, { status: 404 });
                }
                return hostFetch(resource, options);
            };
            SillyTavern.getContext = () => ({
                ...getContext(),
                getPresetManager: () => ({
                    getAllPresets: () => Object.keys(window.__presetStore),
                    getCompletionPresetByName: (name) => window.__presetStore[name] || null,
                    savePreset: () => {},
                }),
            });
            const { openWorldbookStitchModal } = await import(pluginPath + 'src/panel-stitch.js');
            window.__portalPresetStitch = openWorldbookStitchModal({ stack: true, leftBook: '长书' });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('[data-toggle-expand="left"][data-uid="0"]'));
        await cdp.evalFn(() => document.querySelector('[data-kind-switch="right"][data-kind="preset"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-preset-picker-trigger="right"]'));
        await cdp.evalFn(() => document.querySelector('[data-toggle-expand="left"][data-uid="0"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-inline-panel'));
        await cdp.evalFn(() => {
            const left = document.querySelector('[data-pane-list="left"]');
            const right = document.querySelector('[data-pane-list="right"]');
            left.scrollTop = Math.floor((left.scrollHeight - left.clientHeight) / 2);
            window.__presetPortalSnapshot = {
                leftNode: left,
                rightNode: right,
                leftTop: left.scrollTop,
                rightTop: right.scrollTop,
                mutations: 0,
            };
            window.__presetPortalObserver = new MutationObserver((records) => {
                window.__presetPortalSnapshot.mutations += records.filter((r) => r.type === 'childList').length;
            });
            window.__presetPortalObserver.observe(left, { childList: true, subtree: true });
            window.__presetPortalObserver.observe(right, { childList: true, subtree: true });
        });
        const initial = await cdp.evalFn(() => ({
            leftTop: window.__presetPortalSnapshot.leftTop,
            leftMax: window.__presetPortalSnapshot.leftNode.scrollHeight - window.__presetPortalSnapshot.leftNode.clientHeight,
        }));
        assert.ok(initial.leftMax > 80 && initial.leftTop > 20, 'left pane must be scrolled before preset picker test');
        const assertStable = async (label) => {
            const state = await cdp.evalFn(() => {
                const snap = window.__presetPortalSnapshot;
                const left = document.querySelector('[data-pane-list="left"]');
                const right = document.querySelector('[data-pane-list="right"]');
                return {
                    sameLists: left === snap.leftNode && right === snap.rightNode,
                    leftTop: left.scrollTop,
                    rightTop: right.scrollTop,
                    mutations: snap.mutations,
                };
            });
            assert.equal(state.sameLists, true, `${label}: pane list nodes replaced`);
            assert.equal(state.leftTop, initial.leftTop, `${label}: left scrollTop moved`);
            assert.equal(state.rightTop, 0, `${label}: right scrollTop moved`);
            assert.equal(state.mutations, 0, `${label}: pane list childList mutated`);
        };
        await cdp.evalFn(() => document.querySelector('[data-preset-picker-trigger="right"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-preset-popover [data-preset-name="预设甲"]'));
        await assertStable('preset picker async load');
        await cdp.evalFn(() => document.querySelector('[data-preset-picker-trigger="right"]').click());
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-preset-popover'));
        await assertStable('preset picker closed');
        await cdp.evalFn(() => {
            window.__presetPortalObserver.disconnect();
        });
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
