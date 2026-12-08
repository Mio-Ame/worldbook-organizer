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

test('mobile global fallback detaches when third-party selector or late Select2 attaches so only one selector is visible', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.mobile,
            seed: createDefaultSeed({
                characters: [],
                selected_world_info: [],
                worldbooks: { 全球书甲: { entries: {} }, 全球书乙: { entries: {} } },
                pluginSettings: { autoScanNewCharacters: false, globalHiddenGroupIds: [], editorHiddenGroupIds: [] },
            }),
        });

        const visibleFallbackCount = () => cdp.evalFn(() => [...document.querySelectorAll('#WIMultiSelector .wbo-popup-select-trigger')]
            .filter((el) => el.getClientRects().length > 0 && el.getBoundingClientRect().height > 0).length);

        await waitForCondition(cdp, () => [...document.querySelectorAll('#WIMultiSelector .wbo-popup-select-trigger')]
            .filter((el) => el.getClientRects().length > 0 && el.getBoundingClientRect().height > 0).length === 1);
        assert.equal(await visibleFallbackCount(), 1, 'bare mobile host without Select2 starts with 1 fallback trigger');

        // Inject a third-party self-built global selector inside #WIMultiSelector.
        await cdp.evalFn(() => {
            const host = document.getElementById('WIMultiSelector');
            const custom = document.createElement('div');
            custom.className = 'probe-wi-global-selector';
            custom.innerHTML = '<div class="probe-wi-global-selector-display">搜索/选择全局世界书...</div>';
            host.prepend(custom);
        });
        await waitForCondition(cdp, () => !document.querySelector('#WIMultiSelector .wbo-popup-select-trigger'));
        assert.equal(await visibleFallbackCount(), 0, 'fallback trigger must detach when third-party global selector mounts');

        // Remove the third-party node -> fallback restores cleanly.
        await cdp.evalFn(() => document.querySelector('#WIMultiSelector .probe-wi-global-selector')?.remove());
        await waitForCondition(cdp, () => [...document.querySelectorAll('#WIMultiSelector .wbo-popup-select-trigger')]
            .filter((el) => el.getClientRects().length > 0 && el.getBoundingClientRect().height > 0).length === 1);

        // Late-initialize Select2 on #world_info after plugin boot -> fallback must detach so only 1 global box remains.
        await cdp.evalFn(() => {
            window.jQuery('#world_info').select2({ width: '100%', closeOnSelect: false });
        });
        await waitForCondition(cdp, () => !document.querySelector('#WIMultiSelector .wbo-popup-select-trigger'));
        const finalState = await cdp.evalFn(() => ({
            fallbacks: document.querySelectorAll('#WIMultiSelector .wbo-popup-select-trigger').length,
            visibleSelect2: [...document.querySelectorAll('#WIMultiSelector .select2-container')]
                .filter((el) => el.getClientRects().length > 0 && el.getBoundingClientRect().height > 0).length,
        }));
        assert.deepEqual(finalState, { fallbacks: 0, visibleSelect2: 1 });
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('P0-1/P0-4/toast restraint: stitch preserves untitled >6 keywords + selective, pins fullscreen save to origin book, and suppresses syntax-jump/duplicate toasts', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const tenKeys = Array.from({ length: 10 }, (_, idx) => `kw_${idx + 1}`);
        const worldbooks = {
            甲书: { entries: {
                0: {
                    uid: 0,
                    comment: '',
                    key: tenKeys,
                    content: '前文\n\n\n<fish>未闭合行',
                    displayIndex: 0,
                    constant: false,
                    selective: false,
                    position: 4,
                    depth: 2,
                    order: 15,
                    role: 2,
                },
            } },
            乙书: { entries: {
                0: {
                    uid: 0,
                    comment: '乙书原条目',
                    key: ['b_key'],
                    content: '乙书原始正文不可串改',
                    displayIndex: 0,
                    constant: true,
                    selective: false,
                },
            } },
        };
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed({ worldbooks }) });

        // Open Stitch workbench with 甲书 on the left.
        await cdp.evalFn(async (path) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.__p0Stitch = openWorldbookStitchModal({ stack: true, leftBook: '甲书' });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('[data-toggle-expand="left"][data-uid="0"]'));

        // Toast dedup check via host showToast.
        await cdp.evalFn(async (path) => {
            const { showToast } = await import(path + 'src/host.js');
            showToast('info', '重复提示测试');
            showToast('info', '重复提示测试');
        }, plugin);
        await waitForCondition(cdp, () => [...document.querySelectorAll('#toast-container .toast')].some((el) => el.textContent.includes('重复提示测试')));
        const dupCount = await cdp.evalFn(() => [...document.querySelectorAll('#toast-container .toast')]
            .filter((el) => el.textContent.includes('重复提示测试')).length);
        assert.equal(dupCount, 1, 'rapid identical showToast calls must not stack');
        await cdp.evalFn(() => { document.getElementById('toast-container')?.replaceChildren(); });

        // Expand entry 0, verify syntax warning jump emits ZERO toasts, verify title input stays empty, edit body only and save inline.
        await cdp.clickSelector('[data-toggle-expand="left"][data-uid="0"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-jump-issue="left"][data-uid="0"]'));
        await cdp.clickSelector('[data-jump-issue="left"][data-uid="0"]');
        await cdp.clickSelector('[data-jump-issue="left"][data-uid="0"]');
        const jumpToasts = await cdp.evalFn(() => document.querySelectorAll('#toast-container .toast').length);
        assert.equal(jumpToasts, 0, 'clicking syntax warning jump must not pop a toast');

        const titleInputVal = await cdp.evalFn(() => document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] [data-ie-field="title"]').value);
        assert.equal(titleInputVal, '', 'untitled worldbook entry must not prefill (无标题) into the title input');

        await cdp.evalFn(() => {
            const body = document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] textarea[data-ie-field="content"]');
            body.value = '甲书只改了正文';
            body.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await cdp.clickSelector('[data-ie-save="left"][data-uid="0"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-save-draft="left"]'));
        await cdp.clickSelector('[data-save-draft="left"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-save-draft="left"]'));

        const savedSnap1 = server.getStateSnapshot();
        const savedEntry0 = savedSnap1.worldbooks['甲书'].entries[0];
        assert.equal(savedEntry0.comment, '', 'empty comment must remain empty string');
        assert.deepEqual(savedEntry0.key, tenKeys, 'all 10 keywords must survive inline edit');
        assert.equal(savedEntry0.selective, false, 'selective=false must remain intact when constant is unchanged');
        assert.equal(savedEntry0.content, '甲书只改了正文');

        // P0-4: Open fullscreen floating editor on 甲书 uid 0, switch left pane to 乙书 (which also has uid 0), edit and save!
        if (!(await cdp.evalFn(() => !!document.querySelector('[data-ie-fullscreen="left"][data-uid="0"]')))) {
            await cdp.clickSelector('[data-toggle-expand="left"][data-uid="0"]');
        }
        await waitForCondition(cdp, () => !!document.querySelector('[data-ie-fullscreen="left"][data-uid="0"]'));
        await cdp.clickSelector('[data-ie-fullscreen="left"][data-uid="0"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-fs-textarea]'));

        await cdp.evalFn(() => {
            const sel = document.querySelector('[data-target-select="left"]');
            sel.value = '乙书';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitForCondition(cdp, () => document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-entry-name')?.textContent === '乙书原条目');

        await cdp.evalFn(() => {
            const fsTa = document.querySelector('[data-fs-textarea]');
            fsTa.value = '来自全屏编辑器的甲书新正文';
            fsTa.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await cdp.clickSelector('[data-fs-save]');
        await waitForCondition(cdp, () => !document.querySelector('[data-fs-textarea]'));
        assert.equal(await cdp.evalFn(() => !!document.querySelector('[data-save-draft="left"]')), false, 'newly shown book 乙书 must remain clean');

        // Switch back to 甲书 and save draft to disk -> 乙书 uid 0 must stay untouched, 甲书 uid 0 must get the fullscreen edit.
        await cdp.evalFn(() => {
            const sel = document.querySelector('[data-target-select="left"]');
            sel.value = '甲书';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitForCondition(cdp, () => !!document.querySelector('[data-save-draft="left"]'));
        await cdp.clickSelector('[data-save-draft="left"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-save-draft="left"]'));
        const savedSnap2 = server.getStateSnapshot();
        assert.equal(savedSnap2.worldbooks['乙书'].entries[0].content, '乙书原始正文不可串改', 'switching panes must prevent writing fullscreen edit to newly selected book');
        assert.equal(savedSnap2.worldbooks['甲书'].entries[0].content, '来自全屏编辑器的甲书新正文', 'fullscreen save must land on origin book 甲书');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
