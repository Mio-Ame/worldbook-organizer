import assert from 'node:assert/strict';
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
        await waitForCondition(cdp, () => !!document.querySelector('[data-fse-textarea]'));

        await cdp.evalFn(() => {
            const sel = document.querySelector('[data-target-select="left"]');
            sel.value = '乙书';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitForCondition(cdp, () => document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-entry-name')?.textContent === '乙书原条目');

        await cdp.evalFn(() => {
            const fsTa = document.querySelector('[data-fse-textarea]');
            fsTa.value = '来自全屏编辑器的甲书新正文';
            fsTa.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const writesBeforeApply = server.getStateSnapshot().metrics.worldEditCalls.length;
        await cdp.clickSelector('[data-wbo-editor-footer] [data-editor-save]');
        await waitForCondition(cdp, () => !document.querySelector('[data-fse-textarea]'));
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, writesBeforeApply, 'fullscreen apply stays in draft');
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

test('third-party global selector close tap does not spuriously reopen after press-close on mobile or mousedown-close on desktop', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const books = ['全球书甲', '全球书乙', '散书丙', '散书丁'];
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.mobile,
            seed: createDefaultSeed({
                characters: [],
                selected_world_info: ['全球书甲'],
                worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
                pluginSettings: {
                    autoScanNewCharacters: false,
                    foreignDropdownBar: true,
                    foreignDropdownBarMigrated: true,
                    groups: [{ id: 'g-plot', name: '剧情' }],
                    assignments: { 全球书甲: 'g-plot', 全球书乙: 'g-plot' },
                    globalHiddenGroupIds: [],
                    editorHiddenGroupIds: [],
                },
            }),
        });

        await cdp.evalFn((names) => {
            const host = document.getElementById('WIMultiSelector');
            host.querySelector('.probe-wi-global-selector')?.remove();

            const root = document.createElement('div');
            root.className = 'probe-wi-global-selector';
            root.innerHTML = `
                <div class="probe-wi-global-selector-display" style="padding:8px;border:1px solid #555;display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <span class="probe-wi-tag" style="display:inline-flex;align-items:center;gap:4px">
                        <span>全球书甲</span>
                        <button type="button" class="probe-wi-tag-remove">×</button>
                    </span>
                    <span class="probe-wi-global-selector-placeholder" style="flex:1;min-width:120px">搜索/选择全局世界书...</span>
                </div>`;
            host.prepend(root);

            const display = root.querySelector('.probe-wi-global-selector-display');
            const removeBtn = root.querySelector('.probe-wi-tag-remove');
            let dropdown = null;
            window.__probeForeignMode = 'press-close';
            window.__probeRemoveClicks = 0;

            const closeDropdown = () => {
                dropdown?.remove();
                dropdown = null;
            };
            const openDropdown = () => {
                if (dropdown) return;
                const rect = display.getBoundingClientRect();
                dropdown = document.createElement('div');
                dropdown.className = 'probe-wi-global-selector-dropdown';
                dropdown.style.cssText = `position:fixed;left:${Math.max(8, Math.round(rect.left))}px;top:${Math.round(rect.bottom + 4)}px;width:300px;max-height:280px;z-index:30000;background:#222;color:#eee;display:flex;flex-direction:column`;
                dropdown.innerHTML = `
                    <div class="probe-wi-global-selector-search-box"><input class="probe-wi-global-selector-search" type="search"></div>
                    <div class="probe-wi-global-selector-options" style="flex:1;overflow:auto"></div>`;
                const options = dropdown.querySelector('.probe-wi-global-selector-options');
                for (const name of names) {
                    const row = document.createElement('div');
                    row.className = 'probe-wi-global-selector-option';
                    row.setAttribute('role', 'option');
                    row.dataset.value = name;
                    row.style.height = '28px';
                    row.textContent = name;
                    options.append(row);
                }
                document.body.append(dropdown);
            };

            document.addEventListener('pointerdown', (ev) => {
                if (window.__probeForeignMode !== 'press-close') return;
                if (dropdown && !dropdown.contains(ev.target)) closeDropdown();
            });
            document.addEventListener('mousedown', (ev) => {
                if (window.__probeForeignMode !== 'mousedown-close') return;
                if (dropdown && !dropdown.contains(ev.target)) closeDropdown();
            });
            removeBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                window.__probeRemoveClicks += 1;
            });
            display.addEventListener('click', (ev) => {
                if (ev.target instanceof Element && ev.target.closest('.probe-wi-tag-remove')) return;
                if (dropdown) closeDropdown();
                else openDropdown();
            });
        }, books);

        const touchTap = async (selector) => {
            const pt = await cdp.evalFn((sel) => {
                const el = document.querySelector(sel);
                if (!el) return { error: `Selector not found: ${sel}` };
                try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
                const r = el.getBoundingClientRect();
                return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }, selector);
            if (pt?.error) throw new Error(pt.error);
            await cdp.send('Input.dispatchTouchEvent', {
                type: 'touchStart',
                touchPoints: [{ x: pt.x, y: pt.y, id: 1 }],
            });
            await sleep(40);
            await cdp.send('Input.dispatchTouchEvent', {
                type: 'touchEnd',
                touchPoints: [],
            });
            await sleep(60);
        };

        const waitGroupedOpen = () => waitForCondition(cdp, () => {
            const dd = document.querySelector('.probe-wi-global-selector-dropdown');
            if (!dd || dd.getClientRects().length === 0) return false;
            return Boolean(
                dd.querySelector('.wbo-foreign-dd-bar')
                && dd.querySelector('[data-wbo-foreign-head="1"]')
                && dd.querySelector('.wbo-s2-pin-btn')
                // Ordinary rows are intentionally label-free. Check the mounted surface instead.
                && dd.dataset.wboDropdownMode === 'pills',
            );
        });

        // 1) Mobile tap to open while closed -> opens and groups cleanly.
        await touchTap('.probe-wi-global-selector-placeholder');
        await waitGroupedOpen();

        // 2) Tag-remove button inside display must not be swallowed while dropdown is open.
        await touchTap('.probe-wi-tag-remove');
        assert.equal(await cdp.evalFn(() => window.__probeRemoveClicks), 1, 'tag remove action click must still fire');
        // Press-close outside handler may have closed dropdown on tag tap; re-open if closed.
        if (await cdp.evalFn(() => !document.querySelector('.probe-wi-global-selector-dropdown'))) {
            await touchTap('.probe-wi-global-selector-placeholder');
            await waitGroupedOpen();
        }

        // 3) Mobile tap trigger while open -> closes on press and must STAY closed (no reopen!).
        await touchTap('.probe-wi-global-selector-placeholder');
        await sleep(450);
        const afterCloseMobile = await cdp.evalFn(() => ({
            dropdowns: document.querySelectorAll('.probe-wi-global-selector-dropdown').length,
            guard: JSON.parse(window.wboBuildDiagnostic('dev')).nativeEntries.foreignGrouping.reopenGuard,
        }));
        assert.equal(afterCloseMobile.dropdowns, 0, 'dropdown must stay closed after press-close tap on trigger');
        assert.ok(afterCloseMobile.guard.blocked >= 1, `expected reopenGuard.blocked >= 1, got ${JSON.stringify(afterCloseMobile.guard)}`);

        // 4) Subsequent mobile tap while closed -> opens cleanly on first tap.
        await touchTap('.probe-wi-global-selector-placeholder');
        await waitGroupedOpen();

        // 5) Pure click-to-close widget (still visible until click runs) closes without blocking.
        await cdp.evalFn(() => { window.__probeForeignMode = 'click-close'; });
        await touchTap('.probe-wi-global-selector-placeholder');
        await sleep(250);
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('.probe-wi-global-selector-dropdown').length), 0,
            'click-to-close popup must close cleanly');

        // 6) Desktop mousedown-close + click-toggle race.
        await cdp.setViewport(VIEWPORTS.desktop);
        await cdp.evalFn(() => { window.__probeForeignMode = 'mousedown-close'; });
        await cdp.clickSelector('.probe-wi-global-selector-placeholder');
        await waitGroupedOpen();

        const blockedBeforeDesktopClose = await cdp.evalFn(() => JSON.parse(window.wboBuildDiagnostic('dev')).nativeEntries.foreignGrouping.reopenGuard.blocked);
        await cdp.clickSelector('.probe-wi-global-selector-placeholder');
        await sleep(450);
        const afterCloseDesktop = await cdp.evalFn(() => ({
            dropdowns: document.querySelectorAll('.probe-wi-global-selector-dropdown').length,
            blocked: JSON.parse(window.wboBuildDiagnostic('dev')).nativeEntries.foreignGrouping.reopenGuard.blocked,
        }));
        assert.equal(afterCloseDesktop.dropdowns, 0, 'desktop dropdown must stay closed after mousedown-close + click');
        assert.ok(afterCloseDesktop.blocked > blockedBeforeDesktopClose, 'desktop trailing toggle click must be guarded');

        // Reopens cleanly on next desktop click.
        await cdp.clickSelector('.probe-wi-global-selector-placeholder');
        await waitGroupedOpen();

        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
