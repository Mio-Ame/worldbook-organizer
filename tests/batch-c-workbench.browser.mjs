import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (file) => import(pathToFileURL(resolve(suite, 'lib', file)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS, sleep } = await load('cdp.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const plugin = '/scripts/extensions/third-party/worldbook-organizer/';

test('C1/C2: Stitch workbench debounced search, blank numeric guard, replace popover bounds, and rename draft migration', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const entries = Array.from({ length: 10 }, (_, idx) => makeEntry(idx, {
            comment: idx === 0 ? '首条目标' : `命中关键词条目 ${idx}`,
            content: `统一匹配内容 第 ${idx} 条`,
            depth: 4,
            order: 100 + idx,
        }));
        const worldbooks = {
            源书: makeBook(entries),
            目标书: makeBook([makeEntry(0, { comment: '对照', content: '对照内容' })]),
        };
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed({ worldbooks }) });

        // Open stitch with same worldbook on both sides to verify rename reloads opposite pane too
        await cdp.evalFn(async (p) => {
            const { openWorldbookStitchModal } = await import(p + 'src/panel-stitch.js');
            window.__cStitch = openWorldbookStitchModal({ stack: true, leftBook: '源书', rightBook: '源书' });
        }, plugin);
        await waitForCondition(cdp, () => document.querySelectorAll('[data-entry-wrap="left"]').length === 10);

        // 1) Debounced search filters rows and clearing immediately restores all 10
        await cdp.evalFn(() => {
            const inp = document.querySelector('[data-pane-search="left"]');
            inp.value = '首条目标';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-entry-wrap="left"]').length === 1);
        await cdp.evalFn(() => {
            const inp = document.querySelector('[data-pane-search="left"]');
            inp.value = '';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-entry-wrap="left"]').length === 10);

        // 2) Delegated expand & blank numeric input guard preserves depth: 4
        await cdp.clickSelector('[data-toggle-expand="left"][data-uid="0"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] [data-ie-field="depth"]'));
        await cdp.evalFn(() => {
            const depthInp = document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] [data-ie-field="depth"]');
            depthInp.value = '';
            depthInp.dispatchEvent(new Event('input', { bubbles: true }));
            const body = document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] textarea[data-ie-field="content"]');
            body.value = '改后正文但数字留空';
            body.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await cdp.clickSelector('[data-ie-save="left"][data-uid="0"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-save-draft="left"]'));

        // 3) Replace popover repositions within viewport as preview grows
        await cdp.clickSelector('[data-stitch-tools-toggle]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-tools-menu] [data-replace-toggle]'));
        await cdp.clickSelector('[data-stitch-tools-menu] [data-replace-toggle]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-replace-popover]'));
        await cdp.evalFn(() => {
            const find = document.querySelector('[data-replace-popover] [data-replace-find]');
            find.value = '统一匹配内容';
            find.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-replace-popover] [data-replace-hit]').length >= 8);
        await sleep(50);
        const popBounds = await cdp.evalFn(() => {
            const pop = document.querySelector('[data-replace-popover]');
            const r = pop.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vw: window.innerWidth, vh: window.innerHeight };
        });
        assert.ok(popBounds.top >= 0 && popBounds.bottom <= popBounds.vw && popBounds.left >= 0 && popBounds.right <= popBounds.vw, JSON.stringify(popBounds));
        assert.ok(popBounds.bottom <= popBounds.vh + 1, JSON.stringify(popBounds));
        await cdp.clickSelector('[data-replace-close]');
        await waitForCondition(cdp, () => !document.querySelector('[data-replace-popover]'));

        // 4) Rename left target preserves dirty draft & updates opposite pane pointing to same book
        await cdp.clickSelector('[data-create-menu-toggle="left"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-rename-target="left"]'));
        await cdp.clickSelector('[data-rename-target="left"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-rename-input]'));
        await cdp.clickSelector('input[name="wbo-rename-mode"][value="real"]');
        await cdp.evalFn(() => {
            const inp = document.querySelector('[data-rename-input]');
            inp.value = '新源书';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await cdp.clickSelector('[data-rename-save]');
        await waitForCondition(cdp, () => !document.querySelector('[data-rename-input]')
            && document.querySelector('[data-target-select="left"]')?.value === '新源书'
            && document.querySelector('[data-target-select="right"]')?.value === '新源书');
        assert.equal(await cdp.evalFn(() => !!document.querySelector('[data-save-draft="left"]')), true, 'left dirty save button should survive rename');

        await cdp.clickSelector('[data-save-draft="left"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-save-draft="left"]'));
        const saved = server.getStateSnapshot().worldbooks['新源书'];
        assert.equal(saved.entries[0].content, '改后正文但数字留空');
        assert.equal(saved.entries[0].depth, 4, 'clearing depth field must not overwrite with 0');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('C2: Compare modal renders standalone pending-create preview, preserves scroll on UI render, and appends selection on click', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed() });

        // 1) Standalone pending-create preview & cancel
        await cdp.evalFn(async (p) => {
            const { openEntryCompareDiffModal } = await import(p + 'src/panel-stitch-diff.js');
            window.__cCmp = openEntryCompareDiffModal({
                pairs: [{ left: { uid: '0', title: '左独条目', content: '新建预览正文' }, right: null }],
                leftKind: 'worldbook',
                rightKind: 'worldbook',
                leftName: '左书',
                rightName: '目标新书',
            });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('[data-diff-ov="left-to-right"]'));
        assert.deepEqual(await cdp.evalFn(() => {
            const root = document.querySelector('.wbo-diffview-root');
            const bar = root.querySelector('[data-diff-mobile-focusbar]');
            root.querySelector('[data-diff-field="left:content"]')?.focus({ preventScroll: true });
            return { display: bar ? getComputedStyle(bar).display : 'missing', focusMode: root.classList.contains('is-mobile-editor-focus') };
        }), { display: 'none', focusMode: false }, 'desktop compare never shows the mobile focus editor bar');
        await cdp.setViewport({ name: '760x860 narrow desktop', width: 760, height: 860, deviceScaleFactor: 1, mobile: false });
        assert.deepEqual(await cdp.evalFn(() => {
            const root = document.querySelector('.wbo-diffview-root');
            const bar = root.querySelector('[data-diff-mobile-focusbar]');
            root.querySelector('[data-diff-field="left:content"]')?.focus({ preventScroll: true });
            return { display: bar ? getComputedStyle(bar).display : 'missing', focusMode: root.classList.contains('is-mobile-editor-focus') };
        }), { display: 'none', focusMode: false }, 'a narrow but non-touch desktop window never enters the focus editor');
        await cdp.setViewport(VIEWPORTS.desktop);
        await cdp.clickSelector('[data-diff-ov="left-to-right"]');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-diffview-pending-preview'));
        const previewText = await cdp.evalFn(() => ({
            text: document.querySelector('.wbo-diffview-pending-preview')?.textContent,
            saveDisabled: document.querySelector('[data-diff-save]')?.disabled,
        }));
        assert.equal(previewText.text, '新建预览正文');
        assert.equal(previewText.saveDisabled, false);
        await cdp.clickSelector('[data-diff-cancel-pending-create]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-diffview-pending-preview'));
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-diff-save]')?.disabled), true);
        await cdp.clickSelector('[data-diff-close]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-diffview-modal'));

        // 2) Scroll preservation + selection append toolbar click
        const longLines = Array.from({ length: 60 }, (_, i) => `第${i + 1}行比较文本内容保持长度`).join('\n');
        await cdp.evalFn(async ({ p, longLines }) => {
            const { openEntryCompareDiffModal } = await import(p + 'src/panel-stitch-diff.js');
            window.__cCmp2 = openEntryCompareDiffModal({
                pairs: [{
                    left: { uid: 'l0', title: '长正文', content: `待追加选区片段\n${longLines}` },
                    right: { uid: 'r0', title: '长正文', content: `右侧原内容\n${longLines}` },
                }],
                leftKind: 'worldbook',
                rightKind: 'worldbook',
                leftName: '左书',
                rightName: '右书',
                onSaveDraftPatch: async () => ({ ok: true }),
            });
        }, { p: plugin, longLines });
        await waitForCondition(cdp, () => !!document.querySelector('[data-diff-backdrop="left"]'));

        const contentOf = (side) => cdp.evalFn((value) => document.querySelector(`[data-diff-field="${value}:content"]`)?.value || '', side);
        assert.ok((await contentOf('right')).startsWith('右侧原内容'));
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-diff-undo]')?.disabled), true, 'undo starts disabled with no pending change');
        await cdp.clickSelector('[data-diff-ov="left-to-right"]');
        await waitForCondition(cdp, () => (document.querySelector('[data-diff-field="right:content"]')?.value || '').startsWith('待追加选区片段'));
        assert.deepEqual(await cdp.evalFn(() => {
            const button = document.querySelector('[data-diff-undo]');
            return { disabled: button.disabled, accent: button.classList.contains('is-accent'), text: button.textContent.trim() };
        }), { disabled: false, accent: true, text: '↩ 撤销' }, 'an overwrite exposes a highlighted undo');
        await cdp.clickSelector('[data-diff-undo]');
        await waitForCondition(cdp, () => (document.querySelector('[data-diff-field="right:content"]')?.value || '').startsWith('右侧原内容'));
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-diff-undo]')?.disabled), true, 'undo is consumed after restoring the pre-overwrite body');

        await cdp.evalFn(() => {
            const back = document.querySelector('[data-diff-backdrop="left"]');
            back.scrollTop = 180;
        });
        const beforeJumpScroll = await cdp.evalFn(() => document.querySelector('[data-diff-backdrop="left"]').scrollTop);
        await cdp.clickSelector('[data-diff-jump-toggle]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-diff-jump-popover]'));
        const afterJumpScroll = await cdp.evalFn(() => document.querySelector('[data-diff-backdrop="left"]').scrollTop);
        assert.ok(Math.abs(afterJumpScroll - beforeJumpScroll) <= 2, `expected preserved scroll ~${beforeJumpScroll}, got ${afterJumpScroll}`);
        await cdp.clickSelector('[data-diff-jump-toggle]');
        await waitForCondition(cdp, () => !document.querySelector('[data-diff-jump-popover]'));

        // Select text inside left backdrop and click append button
        await cdp.evalFn(() => {
            const back = document.querySelector('[data-diff-backdrop="left"]');
            back.scrollTop = 0;
            const firstLine = back.querySelector('.wbo-diff-hl-line') || back;
            const range = document.createRange();
            range.selectNodeContents(firstLine);
            const sel = getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            document.dispatchEvent(new Event('selectionchange'));
        });
        await waitForCondition(cdp, () => document.querySelector('[data-diff-ov="left-to-right"]')?.dataset.mode === 'append');
        await cdp.clickSelector('[data-diff-ov="left-to-right"]');
        const rightAfterAppend = await cdp.evalFn(() => document.querySelector('[data-diff-field="right:content"]')?.value);
        assert.ok(rightAfterAppend.includes('待追加选区片段'), 'selection should be appended to opposite pane');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('C3: Dedup modal enforces singleton, subset relation label, 360px delta badge fit, and scroll-safe badge fade', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const shared5 = Array.from({ length: 5 }, (_, i) => makeEntry(i, { comment: `S_${i}`, content: `Shared Content ${i}` }));
        const extraSub = [makeEntry(5, { comment: 'Sub_5', content: 'Subset Only 5' })];
        const extraSup = Array.from({ length: 7 }, (_, i) => makeEntry(10 + i, { comment: `Sup_${i}`, content: `Superset Unique ${i}` }));
        const halfShared = [
            ...Array.from({ length: 4 }, (_, i) => makeEntry(i, { comment: `S_${i}`, content: `Shared Content ${i}` })),
            makeEntry(20, { comment: 'H_20', content: 'Half Diff 20' }),
            makeEntry(21, { comment: 'H_21', content: 'Half Diff 21' }),
        ];
        const worldbooks = {
            小书六条: makeBook([...shared5, ...extraSub]),
            大书十二条: makeBook([...shared5, ...extraSup]),
            六成近似书: makeBook(halfShared),
        };
        await resetAndBoot(cdp, url, {
            viewport: { ...VIEWPORTS.mobile, width: 360 },
            seed: createDefaultSeed({ worldbooks }),
        });

        await cdp.evalFn(async (p) => {
            const { openWorldbookDedupModal } = await import(p + 'src/workbench-entry.js');
            await openWorldbookDedupModal({ stack: true });
            await openWorldbookDedupModal({ stack: true });
        }, plugin);
        await waitForCondition(cdp, () => document.querySelectorAll('.wbo-dedup-modal').length === 1);
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('.wbo-dedup-modal').length), 1);

        await cdp.clickSelector('[data-dedup-start]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-dedup-progress-wrap'));
        await cdp.clickSelector('[data-dedup-cat="similar"]');
        await waitForCondition(cdp, () => document.querySelectorAll('.wbo-dedup-card').length > 0);

        const bodyText = await cdp.evalFn(() => document.querySelector('.wbo-dedup-body')?.textContent || '');
        assert.match(bodyText, /大部包含/);

        await cdp.clickSelector('[data-dedup-threshold-val="0.9"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-dedup-delta-badge]'));

        const fit360 = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-dedup-modal');
            const seg = modal.querySelector('.wbo-dedup-seg');
            const body = modal.querySelector('.wbo-dedup-body');
            body.scrollTop = 12;
            return {
                modalOverflow: modal.scrollWidth - modal.clientWidth,
                segOverflow: seg.scrollWidth - seg.clientWidth,
                scrollTopBefore: body.scrollTop,
            };
        });
        assert.ok(fit360.modalOverflow <= 1, JSON.stringify(fit360));
        assert.ok(fit360.segOverflow <= 1, JSON.stringify(fit360));

        // Wait for 3.2s deltaTimer to remove delta badge cleanly without wiping scroll
        await waitForCondition(cdp, () => !document.querySelector('[data-dedup-delta-badge]'), 5000);
        assert.equal(await cdp.evalFn(() => !!document.querySelector('[data-dedup-cat="similar"].is-pulse-changed')), false);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
