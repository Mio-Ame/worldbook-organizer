import assert from 'node:assert/strict';
import { WORKBENCH_STYLE_SHEETS } from '../src/style-manifest.js';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (file) => import(pathToFileURL(resolve(suite, 'lib', file)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS, sleep } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const plugin = '/scripts/extensions/third-party/worldbook-organizer/';

test('preset import JSON works when switched to preset tab without pre-selecting a preset and offers auto-switch on mismatch', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const worldbooks = {
            源世界书: {
                entries: {
                    0: { uid: 0, comment: '世界书条目', content: 'WB body', displayIndex: 0 },
                },
            },
        };
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed({ worldbooks }) });

        const importedPresetPayload = {
            prompts: [
                { identifier: 'imp_1', name: '导入规则一', content: '导入正文一', enabled: true, role: 'system' },
                { identifier: 'imp_2', name: '导入规则二', content: '导入正文二', enabled: true, role: 'user' },
            ],
            prompt_order: [
                {
                    character_id: 100001,
                    order: [
                        { identifier: 'imp_1', enabled: true },
                        { identifier: 'imp_2', enabled: true },
                    ],
                },
            ],
            extensions: {
                vendor_pg: {
                    presetPromptGroups: {
                        groups: [{ id: 'imp_grp', name: '导入分组', enabled: true }],
                        prompts: { imp_1: { groupId: 'imp_grp' } },
                    },
                },
            },
        };

        await cdp.evalFn(async (pluginPath) => {
            window.__presetStore = {};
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
                    const payload = Object.hasOwn(window.__presetStore, name) ? window.__presetStore[name] : null;
                    return payload ? Response.json({ preset: payload }) : new Response(null, { status: 404 });
                }
                if (resource === '/api/presets/save') {
                    const { name, preset } = JSON.parse(options.body);
                    window.__presetStore[name] = structuredClone(preset);
                    return Response.json({ name });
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
            window.__stitchImport = openWorldbookStitchModal({ stack: true, leftBook: '源世界书' });
        }, plugin);

        await waitForCondition(cdp, () => !!document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"]'));

        // Switch left tab from 世界书 -> 预设 without picking any preset (loadedKind is still worldbook, browseKind is preset)
        await cdp.clickSelector('[data-kind-switch="left"][data-kind="preset"]');
        await waitForCondition(cdp, () => document.querySelector('[data-kind-switch="left"][data-kind="preset"].is-active'));

        // Verify + 新建 gates stale loaded-worldbook actions while !isShowingSameKind
        await cdp.clickSelector('[data-create-menu-toggle="left"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-create-menu="left"] [data-book-import="left"]'));
        const menuState = await cdp.evalFn(() => ({
            newEntryDisabled: Boolean(document.querySelector('[data-create-menu="left"] [data-new-entry="left"]')?.disabled),
            renameDisabled: Boolean(document.querySelector('[data-create-menu="left"] [data-rename-target="left"]')?.disabled),
            newGroupShown: Boolean(document.querySelector('[data-create-menu="left"] [data-preset-new-group="left"]')),
        }));
        assert.deepEqual(menuState, { newEntryDisabled: true, renameDisabled: true, newGroupShown: false });

        // Stub file input to feed preset JSON
        await cdp.evalFn((jsonText, fileName) => {
            window.__origInputClick = HTMLInputElement.prototype.click;
            HTMLInputElement.prototype.click = function () {
                if (this.type === 'file') {
                    const dt = new DataTransfer();
                    dt.items.add(new File([jsonText], fileName, { type: 'application/json' }));
                    Object.defineProperty(this, 'files', { value: dt.files, configurable: true });
                    this.dispatchEvent(new Event('change', { bubbles: true }));
                    return;
                }
                return window.__origInputClick.apply(this, arguments);
            };
        }, JSON.stringify(importedPresetPayload), '三方导入预设.json');

        await cdp.clickSelector('[data-create-menu="left"] [data-book-import="left"]');
        await waitForCondition(cdp, () => !!document.querySelector('#wbo-inline-prompt-ok'));

        const errorToasts = await cdp.evalFn(() => [...document.querySelectorAll('#toast-container .toast-error')].map((el) => el.textContent));
        assert.deepEqual(errorToasts, [], 'importing preset JSON on preset tab must not emit worldbook format error');

        await cdp.clickSelector('#wbo-inline-prompt-ok');
        await waitForCondition(cdp, () => !!document.querySelector('[data-wbo-confirm-cancel]'));
        await cdp.clickSelector('[data-wbo-confirm-cancel]'); // 保存进酒馆
        await waitForCondition(cdp, () => !!document.querySelector('[data-group-section-id="imp_grp"] [data-entry-uid="imp_1"]'));

        const importedLoaded = await cdp.evalFn(() => ({
            savedNames: Object.keys(window.__presetStore),
            triggerText: document.querySelector('[data-preset-picker-trigger="left"]')?.textContent?.trim(),
            inGroup: Boolean(document.querySelector('[data-group-section-id="imp_grp"] [data-entry-uid="imp_1"]')),
        }));
        assert.equal(importedLoaded.savedNames.includes('三方导入预设'), true);
        assert.ok(importedLoaded.triggerText?.includes('三方导入预设'));
        assert.equal(importedLoaded.inGroup, true);

        // Now switch RIGHT pane (on 世界书 tab) and import the same preset JSON -> should offer auto-switch to 预设模式
        await cdp.clickSelector('[data-create-menu-toggle="right"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-create-menu="right"] [data-book-import="right"]'));
        await cdp.evalFn((jsonText, fileName) => {
            HTMLInputElement.prototype.click = function () {
                if (this.type === 'file') {
                    const dt = new DataTransfer();
                    dt.items.add(new File([jsonText], fileName, { type: 'application/json' }));
                    Object.defineProperty(this, 'files', { value: dt.files, configurable: true });
                    this.dispatchEvent(new Event('change', { bubbles: true }));
                    return;
                }
                return window.__origInputClick.apply(this, arguments);
            };
        }, JSON.stringify(importedPresetPayload), '自动切预设.json');

        await cdp.clickSelector('[data-create-menu="right"] [data-book-import="right"]');
        await waitForCondition(cdp, () => document.querySelector('.wbo-confirm-body')?.textContent?.includes('酒馆预设'));
        await cdp.clickSelector('[data-wbo-confirm-ok]'); // 切换到预设并导入
        await waitForCondition(cdp, () => !!document.querySelector('#wbo-inline-prompt-ok'));
        await cdp.clickSelector('#wbo-inline-prompt-ok');
        await waitForCondition(cdp, () => document.querySelector('.wbo-confirm-body')?.textContent?.includes('仅临时载入'));
        await cdp.clickSelector('[data-wbo-confirm-ok]'); // 仅临时载入
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-pane="right"] [data-entry-wrap="right"][data-entry-uid="imp_1"]'));
        assert.equal(
            await cdp.evalFn(() => document.querySelector('[data-kind-switch="right"][data-kind="preset"]')?.classList.contains('is-active')),
            true,
            'right pane browse tab switches to 预设 after mismatch confirmation',
        );

        await cdp.evalFn(() => {
            if (window.__origInputClick) HTMLInputElement.prototype.click = window.__origInputClick;
        });
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('dragging WB/multi-select/Favorites into expanded and collapsed third-party preset groups persists object groupId and Batch B regressions pass', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const worldbooks = {
            素材世界书: {
                entries: {
                    0: { uid: 0, comment: '拖进展开组', content: 'Expanded drop body', displayIndex: 0 },
                    1: { uid: 1, comment: '多选入折叠一', content: 'Collapsed drop 1', displayIndex: 1 },
                    2: { uid: 2, comment: '多选入折叠二', content: 'Collapsed drop 2', displayIndex: 2 },
                },
            },
        };
        const favoriteEntries = [
            {
                id: 'fav_drop_1',
                sourceKind: 'worldbook',
                sourceName: '其他书',
                sourceUid: '99',
                title: '收藏拖入折叠',
                content: 'Fav to collapsed group',
                keys: [],
                secondaryKeys: [],
                constant: true,
                disabled: false,
                position: 0,
                depth: 4,
                order: 100,
                role: 0,
                groupId: '',
            },
        ];
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.desktop,
            seed: createDefaultSeed({
                worldbooks,
                pluginSettings: { autoScanNewCharacters: false, favoriteEntries },
            }),
        });

        await cdp.evalFn(async (pluginPath) => {
            const targetPreset = {
                prompts: [
                    { identifier: 'p_exp', name: '展开原条目', content: 'Exp orig', enabled: true, role: 'system' },
                    { identifier: 'p_col', name: '折叠原条目', content: 'Col orig', enabled: true, role: 'system' },
                    { identifier: 'p_free', name: '原未分组', content: 'Free orig', enabled: true, role: 'system' },
                ],
                prompt_order: [
                    {
                        character_id: 100001,
                        order: [
                            { identifier: 'p_exp', enabled: true },
                            { identifier: 'p_col', enabled: true },
                            { identifier: 'p_free', enabled: true },
                        ],
                    },
                ],
                extensions: {
                    custom_pg: {
                        presetPromptGroups: {
                            groups: [
                                { id: 'grp_exp', name: '展开组', enabled: true },
                                { id: 'grp_col', name: '折叠组', enabled: true },
                            ],
                            prompts: {
                                p_exp: { groupId: 'grp_exp' },
                                p_col: { groupId: 'grp_col' },
                            },
                        },
                    },
                },
            };
            window.__presetFiles = { 目标预设: targetPreset };
            const getContext = SillyTavern.getContext;
            const hostFetch = window.fetch.bind(window);
            window.fetch = async (resource, options) => {
                if (resource === '/api/settings/get') {
                    return Response.json({
                        openai_setting_names: Object.keys(window.__presetFiles),
                        openai_settings: Object.values(window.__presetFiles).map((p) => JSON.stringify(p)),
                    });
                }
                if (resource === '/api/presets/get') {
                    const { name } = JSON.parse(options.body);
                    const payload = Object.hasOwn(window.__presetFiles, name) ? window.__presetFiles[name] : null;
                    return payload ? Response.json({ preset: payload }) : new Response(null, { status: 404 });
                }
                if (resource === '/api/presets/save') {
                    const { name, preset } = JSON.parse(options.body);
                    window.__presetFiles[name] = structuredClone(preset);
                    return Response.json({ name });
                }
                return hostFetch(resource, options);
            };
            SillyTavern.getContext = () => ({
                ...getContext(),
                getPresetManager: () => ({
                    getAllPresets: () => Object.keys(window.__presetFiles),
                    getCompletionPresetByName: (name) => window.__presetFiles[name] || null,
                    savePreset: () => {},
                }),
            });
            const { openWorldbookStitchModal } = await import(pluginPath + 'src/panel-stitch.js');
            window.__stitchGrp = openWorldbookStitchModal({
                stack: true,
                leftBook: '素材世界书',
                rightBook: '目标预设',
                rightKind: 'preset',
            });
        }, plugin);

        await waitForCondition(cdp, () => (
            Boolean(document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"]'))
            && Boolean(document.querySelector('[data-stitch-pane="right"] [data-group-section-id="grp_exp"] [data-entry-uid="p_exp"]'))
        ));

        // B2 check: open + 新建 popover, click 多选 in a SINGLE click -> closes popover AND arms both panes
        await cdp.clickSelector('[data-create-menu-toggle="left"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-create-menu="left"]'));
        await cdp.clickSelector('[data-toggle-multi-all]');
        await waitForCondition(cdp, () => (
            !document.querySelector('[data-create-menu="left"]')
            && document.querySelector('[data-toggle-multi-all]')?.getAttribute('aria-pressed') === 'true'
        ));
        // Toggle multi back off for first single drag
        await cdp.clickSelector('[data-toggle-multi-all]');
        await waitForCondition(cdp, () => document.querySelector('[data-toggle-multi-all]')?.getAttribute('aria-pressed') === 'false');

        // Collapse 折叠组 before dragging
        await cdp.clickSelector('[data-group-toggle="right"][data-group-id="grp_col"]');
        await waitForCondition(cdp, () => document.querySelector('[data-stitch-pane="right"] [data-group-section-id="grp_col"]')?.classList.contains('is-collapsed'));

        // 1. Single drag WB entry 0 into bottom of 展开组 (just below p_exp)
        const drag1Pts = await cdp.evalFn(() => {
            const src = document.querySelector('[data-stitch-row="left"][data-entry-uid="0"]').getBoundingClientRect();
            const dst = document.querySelector('[data-stitch-row="right"][data-entry-uid="p_exp"]').getBoundingClientRect();
            return [[src.left + src.width / 2, src.top + src.height / 2], [dst.left + dst.width / 2, dst.bottom - 3]];
        });
        await cdp.mouseDrag(drag1Pts[0][0], drag1Pts[0][1], drag1Pts[1][0], drag1Pts[1][1]);
        await waitForCondition(cdp, () => {
            const sec = document.querySelector('[data-stitch-pane="right"] [data-group-section-id="grp_exp"]');
            return [...(sec?.querySelectorAll('.wbo-stitch-entry-name') || [])].some((el) => el.textContent.includes('拖进展开组'));
        });
        const expTitles = await cdp.evalFn(() => [
            ...document.querySelectorAll('[data-stitch-pane="right"] [data-group-section-id="grp_exp"] .wbo-stitch-entry-name'),
        ].map((el) => el.textContent.trim()));
        assert.deepEqual(expTitles, ['展开原条目', '拖进展开组']);

        // 2. Multi-select WB entries 1 & 2 and drag onto COLLAPSED 折叠组 header
        await cdp.clickSelector('[data-toggle-multi-all]');
        await waitForCondition(cdp, () => document.querySelectorAll('[data-entry-check="left"]').length === 3);
        await cdp.evalFn(() => {
            for (const uid of ['1', '2']) {
                const cb = document.querySelector(`[data-entry-check="left"][value="${uid}"]`);
                cb.checked = true;
                cb.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });
        const drag2Pts = await cdp.evalFn(() => {
            const src = document.querySelector('[data-stitch-row="left"][data-entry-uid="1"]').getBoundingClientRect();
            const hdr = document.querySelector('[data-stitch-pane="right"] [data-group-toggle="right"][data-group-id="grp_col"]').getBoundingClientRect();
            return [[src.left + src.width / 2, src.top + src.height / 2], [hdr.left + hdr.width / 2, hdr.top + hdr.height / 2]];
        });
        await cdp.mouseDrag(drag2Pts[0][0], drag2Pts[0][1], drag2Pts[1][0], drag2Pts[1][1]);
        await waitForCondition(cdp, () => document.querySelector('[data-stitch-pane="right"] [data-group-section-id="grp_col"] .wbo-stitch-group-cnt')?.textContent === '3/3');

        // 3. Switch left pane to 收藏库 and drag fav_drop_1 onto COLLAPSED 折叠组
        await cdp.clickSelector('[data-kind-switch="left"][data-kind="favorites"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-row="left"][data-entry-uid="fav_drop_1"]'));
        const drag3Pts = await cdp.evalFn(() => {
            const src = document.querySelector('[data-stitch-row="left"][data-entry-uid="fav_drop_1"]').getBoundingClientRect();
            const hdr = document.querySelector('[data-stitch-pane="right"] [data-group-toggle="right"][data-group-id="grp_col"]').getBoundingClientRect();
            return [[src.left + src.width / 2, src.top + src.height / 2], [hdr.left + hdr.width / 2, hdr.top + hdr.height / 2]];
        });
        await cdp.mouseDrag(drag3Pts[0][0], drag3Pts[0][1], drag3Pts[1][0], drag3Pts[1][1]);
        await waitForCondition(cdp, () => document.querySelector('[data-stitch-pane="right"] [data-group-section-id="grp_col"] .wbo-stitch-group-cnt')?.textContent === '4/4');

        // Expand 折叠组 and confirm ALL 4 items are inside 折叠组 (not 未分组)
        await cdp.clickSelector('[data-group-toggle="right"][data-group-id="grp_col"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-stitch-pane="right"] [data-group-section-id="grp_col"]')?.classList.contains('is-collapsed'));
        const colTitles = await cdp.evalFn(() => [
            ...document.querySelectorAll('[data-stitch-pane="right"] [data-group-section-id="grp_col"] .wbo-stitch-entry-name'),
        ].map((el) => el.textContent.trim()));
        assert.deepEqual(colTitles, ['折叠原条目', '多选入折叠一', '多选入折叠二', '收藏拖入折叠']);

        // Save to mock SillyTavern host -> close -> reopen fresh -> verify persistence & { groupId } object format!
        await cdp.clickSelector('[data-save-draft="right"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-save-draft="right"]'));
        await cdp.clickSelector('[data-stitch-close]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-modal'));

        const savedPreset = await cdp.evalFn(() => window.__presetFiles['目标预设']);
        assert.equal(savedPreset.extensions.worldbook_organizer, undefined, 'saved preset must not create shadowing wbo group container');
        const pgPrompts = savedPreset.extensions.custom_pg.presetPromptGroups.prompts;
        for (const [id, val] of Object.entries(pgPrompts)) {
            assert.equal(typeof val, 'object', `prompt ${id} assignment must remain { groupId } object`);
            assert.equal(typeof val.groupId, 'string');
        }
        const byName = new Map(savedPreset.prompts.map((p) => [p.name, p.identifier]));
        assert.deepEqual(pgPrompts[byName.get('拖进展开组')], { groupId: 'grp_exp' });
        assert.deepEqual(pgPrompts[byName.get('多选入折叠一')], { groupId: 'grp_col' });
        assert.deepEqual(pgPrompts[byName.get('多选入折叠二')], { groupId: 'grp_col' });
        assert.deepEqual(pgPrompts[byName.get('收藏拖入折叠')], { groupId: 'grp_col' });
        assert.deepEqual(
            savedPreset.prompt_order[0].order.map((o) => o.identifier),
            [
                'p_exp',
                byName.get('拖进展开组'),
                'p_col',
                byName.get('多选入折叠一'),
                byName.get('多选入折叠二'),
                byName.get('收藏拖入折叠'),
                'p_free',
            ],
        );

        // B6 check: simulate onDisable removing lazy stylesheet links, reopen Stitch, verify styles re-inject
        await cdp.evalFn(() => {
            document.querySelectorAll('link[data-wbo-workbench-style]').forEach((l) => l.remove());
        });
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('link[data-wbo-workbench-style]').length), 0);
        await cdp.evalFn(async (pluginPath) => {
            const { openWorldbookStitchModal } = await import(pluginPath + 'src/panel-stitch.js');
            window.__stitchReopen = openWorldbookStitchModal({ stack: true, rightBook: '目标预设', rightKind: 'preset' });
        }, plugin);
        await waitForCondition(cdp, () => [...document.querySelectorAll('link[data-wbo-workbench-style]')].some(link => link.sheet));
        assert.deepEqual(await cdp.evalFn(() => [...document.querySelectorAll('link[data-wbo-workbench-style]')]
            .map(link => new URL(link.href).pathname)), WORKBENCH_STYLE_SHEETS.map(path => plugin + path));
        await waitForCondition(cdp, () => {
            const sec = document.querySelector('[data-stitch-pane="right"] [data-group-section-id="grp_col"]');
            return [...(sec?.querySelectorAll('.wbo-stitch-entry-name') || [])].some((el) => el.textContent.includes('收藏拖入折叠'));
        });

        // B4 check: simulate FA replacing <i class="wbo-chevron"> with <svg class="wbo-chevron"> and toggle advanced panel
        await cdp.clickSelector('[data-toggle-expand="right"][data-uid="p_exp"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-ie-adv-toggle]'));
        await cdp.evalFn(() => {
            const adv = document.querySelector('[data-ie-adv-toggle]');
            const chev = adv.querySelector('.wbo-chevron');
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('class', 'svg-inline--fa fa-chevron-right wbo-chevron');
            chev.replaceWith(svg);
        });
        await cdp.clickSelector('[data-ie-adv-toggle]');
        await waitForCondition(cdp, () => document.querySelector('[data-ie-adv-toggle]')?.getAttribute('aria-expanded') === 'true');
        assert.equal(
            await cdp.evalFn(() => Boolean(document.querySelector('[data-ie-adv-toggle] .wbo-chevron.fa-chevron-down'))),
            true,
            'SVG chevron replacement must switch to fa-chevron-down on expand',
        );

        await cdp.clickSelector('[data-stitch-close]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-modal'));

        // B3 check: open Settings -> open diag menu -> close Settings -> #wbo-diag-menu must be cleaned up from body
        await cdp.evalFn(async (pluginPath) => {
            const { openSettingsModal } = await import(pluginPath + 'src/panel-settings.js');
            openSettingsModal();
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('#wbo-modal-diag-btn'));
        await cdp.clickSelector('#wbo-modal-diag-btn');
        await waitForCondition(cdp, () => !!document.getElementById('wbo-diag-menu'));
        await cdp.clickSelector('#wbo-submodal-overlay .wbo-modal-close');
        await waitForCondition(cdp, () => !document.querySelector('#wbo-submodal-overlay'));
        await sleep(30);
        assert.equal(await cdp.evalFn(() => Boolean(document.getElementById('wbo-diag-menu'))), false, 'closing Settings must remove #wbo-diag-menu');

        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
