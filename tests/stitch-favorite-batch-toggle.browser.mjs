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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const entry = (uid, comment, disable = false) => ({
    uid,
    comment,
    key: ['词'],
    content: `正文 ${comment}`,
    displayIndex: uid,
    constant: false,
    selective: false,
    position: 4,
    depth: 4,
    order: 10 + uid,
    role: 0,
    disable,
});

const favorite = (id, title, disabled) => ({
    id,
    groupId: '',
    sourceKind: 'worldbook',
    sourceName: '收藏来源',
    sourceUid: id,
    title,
    content: `收藏正文 ${title}`,
    disabled,
    constant: true,
    keys: ['词'],
    secondaryKeys: [],
    position: 0,
    depth: 4,
    order: 100,
    role: 'system',
});

test('batch toggle on mobile closes/opens selected entries as one undo step and wraps the footer into two rows', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.mobile,
            seed: createDefaultSeed({ worldbooks: { 左书: { entries: {
                0: entry(0, '条目甲', false),
                1: entry(1, '条目乙', true),
                2: entry(2, '条目丙', false),
            } } } }),
        });
        await cdp.evalFn(async (path) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.__batchStitch = openWorldbookStitchModal({ stack: true, leftBook: '左书' });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-pane="left"] .wbo-stitch-entry-row'));

        const check = async (uids) => {
            await cdp.evalFn((values) => {
                for (const cb of document.querySelectorAll('[data-stitch-pane="left"] [data-entry-check]')) {
                    const want = values.includes(cb.value);
                    if (cb.checked !== want) {
                        cb.checked = want;
                        cb.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                }
            }, uids);
        };
        await cdp.evalFn(() => document.querySelector('[data-toggle-multi-all]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-pane="left"] [data-entry-check]'));
        await check(['0', '1']);
        await waitForCondition(cdp, () => document.querySelector('[data-batch-toggle-enabled="left"]')?.textContent.trim() === '关闭');
        const closedLayout = await cdp.evalFn(() => {
            const btn = document.querySelector('[data-batch-toggle-enabled="left"]');
            const bar = btn.closest('.wbo-stitch-sel-bar');
            const left = bar.querySelector('.wbo-stitch-sel-links:first-child');
            const right = bar.querySelector('.wbo-stitch-sel-links.is-right');
            const b = bar.getBoundingClientRect();
            const l = left.getBoundingClientRect();
            const r = right.getBoundingClientRect();
            return { title: btn.title, label: btn.textContent.trim(), barRight: b.right, leftRight: l.right, rightRight: r.right, rightTop: r.top, leftBottom: l.bottom, scrollWidth: bar.scrollWidth, clientWidth: bar.clientWidth };
        });
        assert.equal(closedLayout.title, '关闭所选 2 条');
        assert.equal(closedLayout.label, '关闭');
        assert.ok(closedLayout.leftRight <= closedLayout.barRight + 1, 'left selection links stay within the bar');
        assert.ok(closedLayout.rightRight <= closedLayout.barRight + 1, 'right action links stay within the bar');
        assert.ok(closedLayout.rightTop >= closedLayout.leftBottom - 1, 'mobile right actions move to their own row below stats/select-all');
        assert.ok(closedLayout.scrollWidth <= closedLayout.clientWidth + 1, 'selection bar has no horizontal overflow');

        await cdp.evalFn(() => document.querySelector('[data-batch-toggle-enabled="left"]').click());
        await sleep(350);
        await waitForCondition(cdp, () => document.querySelector('[data-stitch-row="left"][data-entry-uid="0"]')?.classList.contains('is-off')
            && document.querySelector('[data-batch-toggle-enabled="left"]')?.textContent.trim() === '开启');
        assert.equal(await cdp.evalFn(() => document.querySelector('#toast-container .toast')?.textContent?.includes('成功') || false), false,
            'batch toggle does not emit a success toast');
        assert.match(await cdp.evalFn(() => document.querySelector('[data-capsule-undo="left"]')?.textContent?.trim() || ''), /撤回\s*\(1\)/,
            'batch toggle is recorded as one undo entry');
        await cdp.evalFn(() => document.querySelector('[data-capsule-undo="left"]').click());
        await waitForCondition(cdp, () => document.querySelector('[data-stitch-row="left"][data-entry-uid="0"]')?.classList.contains('is-on')
            && document.querySelector('[data-batch-toggle-enabled="left"]')?.textContent.trim() === '关闭');

        await check(['1']);
        await waitForCondition(cdp, () => document.querySelector('[data-batch-toggle-enabled="left"]')?.textContent.trim() === '开启');
        await cdp.evalFn(() => document.querySelector('[data-batch-toggle-enabled="left"]').click());
        await waitForCondition(cdp, () => document.querySelector('[data-stitch-row="left"][data-entry-uid="1"]')?.classList.contains('is-on'));
        await cdp.evalFn(() => document.querySelector('[data-capsule-undo="left"]').click());
        await waitForCondition(cdp, () => document.querySelector('[data-stitch-row="left"][data-entry-uid="1"]')?.classList.contains('is-off'));
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('favorite pane opens a single copied favorite but preserves disabled state when copying three favorites', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.desktop,
            seed: createDefaultSeed({
                worldbooks: { 目标书: { entries: {} } },
                pluginSettings: {
                    favoriteEntryGroups: [],
                    favoriteEntries: [
                        favorite('f1', '单条已关', true),
                        favorite('f2', '批量已开', false),
                        favorite('f3', '批量已关', true),
                        favorite('f4', '批量关闭二', true),
                    ],
                },
            }),
        });
        await cdp.evalFn(async (path) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.__favStitch = openWorldbookStitchModal({ stack: true, leftKind: 'favorites', rightBook: '目标书' });
        }, plugin);
        await waitForCondition(cdp, () => document.querySelectorAll('[data-stitch-pane="left"] .wbo-stitch-entry-row.is-fav-row').length === 4
            && !!document.querySelector('[data-stitch-pane="right"]'));
        await cdp.evalFn(() => {
            const row = [...document.querySelectorAll('[data-stitch-pane="left"] .wbo-stitch-entry-row.is-fav-row')]
                .find((item) => item.textContent.includes('单条已关'));
            row.querySelector('[data-toggle-expand="left"]').click();
        });
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-pane="left"] .wbo-stitch-inline-pre'));
        const favoritePreview = await cdp.evalFn(() => {
            const row = [...document.querySelectorAll('[data-stitch-pane="left"] .wbo-stitch-entry-row.is-fav-row')]
                .find((item) => item.textContent.includes('单条已关'));
            const panel = row.closest('.wbo-stitch-entry-wrap').querySelector('.wbo-stitch-inline-panel');
            const meta = panel.querySelector('.wbo-stitch-inline-meta');
            return {
                headerHasCompare: !!row.querySelector('[data-open-diff]'),
                panelCompareButtons: panel.querySelectorAll('[data-open-diff]').length,
                metaText: meta?.textContent.trim() || '',
                metaClass: meta?.className || '',
                containsSourceLabel: panel.textContent.includes('来源：'),
                previewText: panel.querySelector('.wbo-stitch-inline-pre')?.textContent || '',
            };
        });
        assert.equal(favoritePreview.headerHasCompare, true, 'favorite card header keeps the compare button');
        assert.equal(favoritePreview.panelCompareButtons, 0, 'expanded favorite preview removes the duplicate compare button');
        assert.equal(favoritePreview.containsSourceLabel, false, 'expanded favorite preview removes duplicated source text');
        assert.match(favoritePreview.metaClass, /is-count-only/);
        assert.equal(favoritePreview.metaText, `正文 · ${favoritePreview.previewText.length} 字`);
        assert.equal(favoritePreview.previewText, '收藏正文 单条已关');
        await cdp.evalFn(() => {
            const row = [...document.querySelectorAll('[data-stitch-pane="left"] .wbo-stitch-entry-row.is-fav-row')]
                .find((item) => item.textContent.includes('单条已关'));
            row.querySelector('[data-toggle-expand="left"]').click();
        });
        await waitForCondition(cdp, () => !document.querySelector('[data-stitch-pane="left"] .wbo-stitch-inline-pre'));
        await cdp.evalFn(() => document.querySelector('[data-toggle-multi-all]').click());
        await waitForCondition(cdp, () => document.querySelectorAll('[data-stitch-pane="left"] [data-entry-check]').length === 4);
        const checkLeft = async (ids) => {
            await cdp.evalFn((values) => {
                for (const cb of document.querySelectorAll('[data-stitch-pane="left"] [data-entry-check]')) {
                    const want = values.includes(cb.value);
                    if (cb.checked !== want) {
                        cb.checked = want;
                        cb.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                }
            }, ids);
        };
        await checkLeft(['f1']);
        await waitForCondition(cdp, () => !!document.querySelector('[data-batch-copy-other="left"]'));
        await cdp.evalFn(() => document.querySelector('[data-batch-copy-other="left"]').click());
        await waitForCondition(cdp, () => [...document.querySelectorAll('[data-stitch-pane="right"] .wbo-stitch-entry-row')]
            .some((row) => row.textContent.includes('单条已关')));
        const afterSingle = await cdp.evalFn(() => {
            const row = (title) => [...document.querySelectorAll('[data-stitch-pane="right"] .wbo-stitch-entry-row')]
                .find((r) => r.textContent.includes(title));
            const fav = SillyTavern.getContext().extensionSettings.worldbook_organizer.favoriteEntries.find((f) => f.id === 'f1');
            return { on: row('单条已关')?.classList.contains('is-on'), off: row('单条已关')?.classList.contains('is-off'), savedDisabled: fav?.disabled };
        });
        assert.deepEqual(afterSingle, { on: true, off: false, savedDisabled: true }, 'single favorite copy opens target row without mutating favorite snapshot');

        await checkLeft(['f2', 'f3', 'f4']);
        await waitForCondition(cdp, () => !!document.querySelector('[data-batch-copy-other="left"]'));
        await cdp.evalFn(() => document.querySelector('[data-batch-copy-other="left"]').click());
        await waitForCondition(cdp, () => ['批量已开', '批量已关', '批量关闭二'].every((title) =>
            [...document.querySelectorAll('[data-stitch-pane="right"] .wbo-stitch-entry-row')].some((row) => row.textContent.includes(title))));
        const multiRows = await cdp.evalFn(() => {
            const rows = [...document.querySelectorAll('[data-stitch-pane="right"] .wbo-stitch-entry-row')];
            const info = (title) => {
                const row = rows.find((r) => r.textContent.includes(title));
                return { on: row?.classList.contains('is-on'), off: row?.classList.contains('is-off') };
            };
            const favorites = SillyTavern.getContext().extensionSettings.worldbook_organizer.favoriteEntries;
            return { on: info('批量已开'), off1: info('批量已关'), off2: info('批量关闭二'), source: favorites.filter((f) => ['f2', 'f3', 'f4'].includes(f.id)).map((f) => f.disabled) };
        });
        assert.deepEqual(multiRows.on, { on: true, off: false });
        assert.deepEqual(multiRows.off1, { on: false, off: true });
        assert.deepEqual(multiRows.off2, { on: false, off: true });
        assert.deepEqual(multiRows.source, [false, true, true], 'multi-copy leaves favorite source states untouched');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
