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

test('inline stitch body: mobile 13.5px highlight preview cycles internal hits and click switches to textarea', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const content = `${'前言里有你，'.repeat(60)}\n${'中段也有[test]和你，'.repeat(40)}\n结尾仍然有你`;
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.mobile,
            seed: createDefaultSeed({
                worldbooks: {
                    预览书: {
                        entries: {
                            0: {
                                uid: 0,
                                comment: '命中正文',
                                key: ['test'],
                                content,
                                displayIndex: 0,
                                constant: false,
                                selective: false,
                                position: 4,
                                depth: 4,
                                order: 10,
                                role: 0,
                            },
                        },
                    },
                },
            }),
        });
        await cdp.evalFn(async (path) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.__previewStitch = openWorldbookStitchModal({ stack: true, leftBook: '预览书' });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('[data-pane-search="left"]'));
        await cdp.evalFn(() => {
            const search = document.querySelector('[data-pane-search="left"]');
            search.value = '你';
            search.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => !!document.querySelector('[data-toggle-expand="left"][data-uid="0"]'));
        await new Promise((r) => setTimeout(r, 220));
        await cdp.clickSelector('[data-toggle-expand="left"][data-uid="0"]');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-inline-preview'));

        const opened = await cdp.evalFn(() => {
            const panel = document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-inline-panel');
            const preview = panel.querySelector('.wbo-stitch-inline-preview');
            const marks = [...preview.querySelectorAll('mark.wbo-stitch-hit-mark')];
            const style = getComputedStyle(preview);
            const loc = panel.querySelector('[data-ie-locate-hit]');
            return {
                preview: !!preview,
                textarea: !!panel.querySelector('[data-ie-field="content"]'),
                marks: marks.length,
                current: marks.findIndex((m) => m.classList.contains('is-current')),
                label: loc.querySelector('span').textContent,
                fontSize: style.fontSize,
                fontFamily: style.fontFamily,
                lineHeight: style.lineHeight,
                whiteSpace: style.whiteSpace,
                overflowY: style.overflowY,
                clientHeight: preview.clientHeight,
                scrollHeight: preview.scrollHeight,
                maxHeight: style.maxHeight,
                scrollBehavior: style.scrollBehavior,
                scrollY: window.scrollY,
            };
        });
        assert.equal(opened.preview, true);
        assert.equal(opened.textarea, false, 'hits open in preview, not a transparent textarea');
        assert.ok(opened.marks >= 2, `all query hits are marked, got ${opened.marks}`);
        assert.equal(opened.current, 0);
        assert.match(opened.label, /^定位命中 1\//);
        assert.equal(opened.fontSize, '13.5px');
        assert.ok(Math.abs(parseFloat(opened.lineHeight) - 20.925) < 0.05, `unexpected line-height ${opened.lineHeight}`);
        assert.equal(opened.whiteSpace, 'pre-wrap');
        assert.equal(opened.overflowY, 'auto');

        await cdp.evalFn(() => {
            const loc = document.querySelector('[data-ie-locate-hit]');
            for (let i = 0; i < 60; i += 1) loc.click();
        });
        const cycled = await cdp.evalFn(() => {
            const preview = document.querySelector('.wbo-stitch-inline-preview');
            const marks = [...preview.querySelectorAll('mark.wbo-stitch-hit-mark')];
            const currentMark = marks.find((m) => m.classList.contains('is-current'));
            return {
                current: marks.findIndex((m) => m.classList.contains('is-current')),
                previewScrollTop: preview.scrollTop,
                windowScrollY: window.scrollY,
                activeTag: document.activeElement?.tagName,
                label: document.querySelector('[data-ie-locate-hit] span').textContent,
                textarea: !!document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] [data-ie-field="content"]'),
                markOffsetTop: currentMark?.offsetTop,
                markOffsetHeight: currentMark?.offsetHeight,
                offsetParentClass: currentMark?.offsetParent?.className,
                clientHeight: preview.clientHeight,
                scrollHeight: preview.scrollHeight,
            };
        });
        assert.equal(cycled.current, 60, 'locate cycles to the next mark');
        assert.ok(cycled.previewScrollTop > 0, `only the preview scroller moves to the current hit: opened=${JSON.stringify({ clientHeight: opened.clientHeight, scrollHeight: opened.scrollHeight, maxHeight: opened.maxHeight, overflowY: opened.overflowY })} cycled=${JSON.stringify(cycled)}`);
        assert.equal(cycled.windowScrollY, opened.scrollY, 'the outer page does not jump');
        assert.notEqual(cycled.activeTag, 'TEXTAREA', 'locating a hit does not open the keyboard');
        assert.equal(cycled.textarea, false);
        assert.match(cycled.label, /^定位命中 61\//);

        await cdp.clickSelector('.wbo-stitch-inline-preview');
        await waitForCondition(cdp, () => document.activeElement?.matches?.('textarea[data-ie-field="content"]'));
        const editing = await cdp.evalFn(() => {
            const panel = document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-inline-panel');
            const ta = panel.querySelector('[data-ie-field="content"]');
            const style = getComputedStyle(ta);
            return {
                preview: !!panel.querySelector('.wbo-stitch-inline-preview'),
                textarea: !!ta,
                focused: document.activeElement === ta,
                valueStarts: ta.value.startsWith('前言里有你'),
                fontSize: style.fontSize,
                lineHeight: parseFloat(style.lineHeight),
            };
        });
        assert.deepEqual(editing, {
            preview: false,
            textarea: true,
            focused: true,
            valueStarts: true,
            fontSize: '13.5px',
            lineHeight: 20.925,
        });
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
