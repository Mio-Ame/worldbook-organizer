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

test('switching the other pane between worldbook, preset and favorites keeps the expanded pane anchored', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const leftEntries = {};
        leftEntries[0] = entry(0, '被展开的长条目', '长正文内容。'.repeat(2600), 0);
        for (let i = 1; i <= 30; i += 1) leftEntries[i] = entry(i, `左条目 ${i}`, `左正文 ${i}`, i);
        const rightEntries = { 0: entry(0, '右侧条目', '右正文', 0) };
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.desktop,
            seed: createDefaultSeed({
                worldbooks: { 左书: { entries: leftEntries }, 右书: { entries: rightEntries } },
                pluginSettings: {
                    favoriteEntryGroups: [{ id: 'grp_anchor', name: '锚点分组' }],
                    favoriteEntries: [{
                        id: 'fav_anchor', groupId: 'grp_anchor', sourceKind: 'worldbook', sourceName: '左书', sourceUid: '1',
                        title: '收藏锚点', content: '收藏正文', disable: false, constant: false, keys: ['词'], secondaryKeys: [], position: 0, depth: 4, order: 100, role: 'system',
                    }],
                },
            }),
        });
        await cdp.evalFn(async (pluginPath) => {
            window.__anchorPresets = {
                预设甲: { prompts: [{ identifier: 'p1', name: '预设条目', content: '预设正文', enabled: true }], prompt_order: [] },
            };
            const getContext = SillyTavern.getContext;
            const hostFetch = window.fetch.bind(window);
            window.fetch = async (resource, options) => {
                if (resource === '/api/settings/get') {
                    return Response.json({
                        openai_setting_names: Object.keys(window.__anchorPresets),
                        openai_settings: Object.values(window.__anchorPresets).map((p) => JSON.stringify(p)),
                    });
                }
                if (resource === '/api/presets/get') {
                    const { name } = JSON.parse(options.body);
                    const payload = window.__anchorPresets[name];
                    return payload ? Response.json({ preset: payload }) : new Response(null, { status: 404 });
                }
                return hostFetch(resource, options);
            };
            SillyTavern.getContext = () => ({
                ...getContext(),
                getPresetManager: () => ({
                    getAllPresets: () => Object.keys(window.__anchorPresets),
                    getCompletionPresetByName: (name) => window.__anchorPresets[name] || null,
                    savePreset: () => {},
                }),
            });
            const { openWorldbookStitchModal } = await import(pluginPath + 'src/panel-stitch.js');
            window.__anchorStitch = openWorldbookStitchModal({ stack: true, leftBook: '左书', rightBook: '右书' });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('[data-toggle-expand="left"][data-uid="0"]'));
        await cdp.evalFn(() => document.querySelector('[data-toggle-expand="left"][data-uid="0"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-inline-panel'));
        await cdp.evalFn(() => {
            const list = document.querySelector('[data-pane-list="left"]');
            list.scrollTop = Math.floor((list.scrollHeight - list.clientHeight) * 0.45);
            const listRect = list.getBoundingClientRect();
            const anchor = list.querySelector('[data-entry-wrap="left"][data-entry-uid="15"]');
            const panel = list.querySelector('.wbo-stitch-inline-panel');
            window.__anchorSnapshot = {
                pane: document.querySelector('[data-stitch-pane="left"]'),
                list,
                anchor,
                panel,
                scrollTop: list.scrollTop,
                anchorOffset: anchor.getBoundingClientRect().top - listRect.top,
                panelTop: panel.getBoundingClientRect().top,
                mutations: 0,
            };
            window.__anchorObserver = new MutationObserver((records) => {
                window.__anchorSnapshot.mutations += records.filter((r) => r.type === 'childList').length;
            });
            window.__anchorObserver.observe(list, { childList: true, subtree: true });
        });
        const initial = await cdp.evalFn(() => {
            const s = window.__anchorSnapshot;
            return { scrollTop: s.scrollTop, anchorOffset: s.anchorOffset, panelTop: s.panelTop, clientHeight: s.list.clientHeight, scrollHeight: s.list.scrollHeight };
        });
        assert.ok(initial.scrollHeight > initial.clientHeight + 100 && initial.scrollTop > 50, 'left pane needs to be scrolled into the middle before switching the other pane');
        const assertAnchored = async (label) => {
            const state = await cdp.evalFn(() => {
                const s = window.__anchorSnapshot;
                const pane = document.querySelector('[data-stitch-pane="left"]');
                const list = document.querySelector('[data-pane-list="left"]');
                const anchor = list?.querySelector('[data-entry-wrap="left"][data-entry-uid="15"]');
                const panel = list?.querySelector('.wbo-stitch-inline-panel');
                const listRect = list.getBoundingClientRect();
                return {
                    samePane: pane === s.pane,
                    sameList: list === s.list,
                    sameAnchor: anchor === s.anchor,
                    samePanel: panel === s.panel,
                    anchorOffset: anchor ? anchor.getBoundingClientRect().top - listRect.top : NaN,
                    panelTop: panel ? panel.getBoundingClientRect().top : NaN,
                    scrollTop: list.scrollTop,
                    mutations: s.mutations,
                };
            });
            assert.equal(state.samePane, true, `${label}: untouched left pane was rebuilt`);
            assert.equal(state.sameList, true, `${label}: left list node was rebuilt`);
            assert.equal(state.sameAnchor, true, `${label}: top anchor entry node was rebuilt`);
            assert.equal(state.samePanel, true, `${label}: expanded editor node was rebuilt`);
            assert.ok(Math.abs(state.anchorOffset - initial.anchorOffset) <= 0.5, `${label}: anchor offset moved by ${state.anchorOffset - initial.anchorOffset}px`);
            assert.ok(Math.abs(state.panelTop - initial.panelTop) <= 0.5, `${label}: expanded editor top moved by ${state.panelTop - initial.panelTop}px`);
            assert.ok(Math.abs(state.scrollTop - initial.scrollTop) <= 0.5, `${label}: scrollTop moved by ${state.scrollTop - initial.scrollTop}px`);
            // Diff/status pills may be inserted or removed in place on the untouched pane;
            // its list, expanded row, editor node and scroll anchor must all stay identical.
        };

        await cdp.evalFn(() => document.querySelector('[data-kind-switch="right"][data-kind="preset"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-preset-picker-trigger="right"]'));
        await assertAnchored('right pane -> preset browse');
        await cdp.evalFn(() => document.querySelector('[data-preset-picker-trigger="right"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-preset-popover [data-preset-name="预设甲"]'));
        await cdp.evalFn(() => document.querySelector('.wbo-stitch-preset-popover [data-preset-name="预设甲"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-row="right"][data-entry-uid="p1"]'));
        await assertAnchored('right pane -> loaded preset');
        await cdp.evalFn(() => document.querySelector('[data-kind-switch="right"][data-kind="favorites"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-fav-group-pill="right"][data-fav-group-id="grp_anchor"]'));
        await assertAnchored('right pane -> favorites');
        await cdp.evalFn(() => document.querySelector('[data-fav-group-pill="right"][data-fav-group-id="grp_anchor"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-row="right"]'));
        await assertAnchored('right pane -> favorites custom group');
        await cdp.evalFn(() => document.querySelector('[data-kind-switch="right"][data-kind="worldbook"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-row="right"][data-entry-uid="0"]'));
        await assertAnchored('right pane -> worldbook');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
        await cdp.evalFn(() => window.__anchorObserver.disconnect());
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
