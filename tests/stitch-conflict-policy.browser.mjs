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

async function openStitch(cdp, key) {
    await cdp.evalFn(async ({ path, keyName }) => {
        const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
        window[keyName] = openWorldbookStitchModal({ stack: true, leftBook: '左书', rightBook: '右书' });
    }, { path: plugin, keyName: key });
    await waitForCondition(cdp, () => !!document.querySelector('[data-entry-wrap="left"][data-entry-uid="0"]')
        && !!document.querySelector('[data-entry-wrap="right"][data-entry-uid="0"]'));
}

async function selectLeftAndCopy(cdp) {
    await cdp.evalFn(() => {
        if (!document.querySelector('[data-batch-copy-other="left"]')) document.querySelector('[data-toggle-multi-all]').click();
    });
    await waitForCondition(cdp, () => !!document.querySelector('[data-entry-check="left"]'));
    await cdp.evalFn(() => {
        const cb = document.querySelector('[data-entry-check="left"]');
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await waitForCondition(cdp, () => !!document.querySelector('[data-batch-copy-other="left"]'));
    await cdp.evalFn(() => document.querySelector('[data-batch-copy-other="left"]').click());
}

test('duplicate conflict dialog stacks full-width actions and remember-forever persists copy policy across reopen', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const entry = {
            uid: 0,
            comment: '同名条目',
            key: ['关键词'],
            content: '同样的正文内容，用来触发重复条目。',
            displayIndex: 0,
            constant: false,
            selective: false,
            position: 4,
            depth: 4,
            order: 10,
            role: 0,
        };
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.mobile,
            seed: createDefaultSeed({
                worldbooks: {
                    左书: { entries: { 0: { ...entry } } },
                    右书: { entries: { 0: { ...entry, content: '略有不同的目标正文。' } } },
                },
            }),
        });
        await openStitch(cdp, '__conflictStitch1');
        await selectLeftAndCopy(cdp);
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-conflict-modal'));

        const layout = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-stitch-conflict-modal');
            const actions = modal.querySelector('.wbo-stitch-conflict-actions');
            const buttons = [...actions.querySelectorAll('button')];
            const style = getComputedStyle(actions);
            const rects = buttons.map((b) => {
                const r = b.getBoundingClientRect();
                return { left: r.left, right: r.right, width: r.width, height: r.height };
            });
            const remember = modal.querySelector('[data-conflict-remember-forever]');
            const modalRoot = document.querySelector('.wbo-stitch-modal');
            const title = modal.querySelector('.wbo-modal-title');
            return {
                flexDirection: style.flexDirection,
                gap: style.gap,
                justify: style.justifyContent,
                rects,
                containerWidth: actions.getBoundingClientRect().width,
                labels: buttons.map((b) => b.textContent.trim()),
                primary: buttons.filter((b) => b.classList.contains('wbo-btn-primary')).map((b) => b.textContent.trim()),
                secondaries: buttons.filter((b) => b.classList.contains('wbo-stitch-conflict-secondary')).length,
                cancels: buttons.filter((b) => b.classList.contains('wbo-stitch-conflict-cancel')).length,
                rememberText: remember?.parentElement?.textContent?.trim() || '',
                fontFamily: getComputedStyle(modal).fontFamily,
                stitchFontFamily: modalRoot ? getComputedStyle(modalRoot).fontFamily : '',
                titleFontFamily: title ? getComputedStyle(title).fontFamily : '',
                buttonFontFamily: getComputedStyle(buttons[0]).fontFamily,
                textSizeAdjust: getComputedStyle(modal).getPropertyValue('-webkit-text-size-adjust'),
                titleSelect: title ? getComputedStyle(title).userSelect : '',
                buttonSelect: getComputedStyle(buttons[0]).userSelect,
                checkboxSelect: getComputedStyle(remember).userSelect,
            };
        });
        assert.equal(layout.flexDirection, 'column');
        assert.equal(layout.gap, '8px');
        assert.equal(layout.justify, 'stretch');
        assert.equal(layout.rects.length, 4);
        assert.ok(layout.rects.every((r) => Math.abs(r.width - layout.containerWidth) < 1.5), 'all four buttons are full width');
        assert.ok(layout.rects.every((r) => Math.abs(r.left - layout.rects[0].left) < 1), 'all buttons share the same left edge');
        assert.deepEqual(layout.labels, ['作为副本插入（加编号）', '覆盖已有条目', '跳过相同条目', '取消']);
        assert.deepEqual(layout.primary, ['作为副本插入（加编号）']);
        assert.equal(layout.secondaries, 2);
        assert.equal(layout.cancels, 1);
        assert.match(layout.rememberText, /以后都按此处理（可在「工具 → 遇重时」改回）/);
        assert.equal(layout.fontFamily, layout.stitchFontFamily, 'conflict dialog inherits the exact stitch modal font');
        assert.equal(layout.titleFontFamily, layout.fontFamily);
        assert.equal(layout.buttonFontFamily, layout.fontFamily);
        assert.equal(layout.textSizeAdjust, '100%', 'modal root locks WebKit text-size-adjust');
        assert.equal(layout.titleSelect, 'none', 'dialog title blocks touch text selection');
        assert.equal(layout.buttonSelect, 'none', 'dialog buttons block touch text selection');
        assert.equal(layout.checkboxSelect, 'text', 'the actual checkbox/input keeps text selection capability');

        await cdp.evalFn(() => {
            const remember = document.querySelector('[data-conflict-remember-forever]');
            remember.checked = true;
            document.querySelector('[data-conflict-choice="copy"]').click();
        });
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-conflict-modal'));
        const savedPolicy = await cdp.evalFn(() => window.SillyTavern.getContext().extensionSettings.worldbook_organizer.stitchDuplicatePolicy);
        assert.equal(savedPolicy, 'copy', 'remember-forever writes the persistent settings field');
        await waitForCondition(cdp, () => document.querySelectorAll('[data-entry-wrap="right"]').length >= 2);
        await sleep(250);
        await cdp.evalFn(() => window.__conflictStitch1.close());
        await waitForCondition(cdp, () => !!document.querySelector('[data-wbo-close-discard]'));
        await cdp.evalFn(() => document.querySelector('[data-wbo-close-discard]').click());
        await waitForCondition(cdp, () => !document.querySelector('[data-stitch-tools-toggle]'));

        await openStitch(cdp, '__conflictStitch2');
        await selectLeftAndCopy(cdp);
        await sleep(250);
        assert.equal(await cdp.evalFn(() => !!document.querySelector('.wbo-stitch-conflict-modal')), false,
            'reopening and copying again follows the remembered copy policy without asking');

        await cdp.evalFn(() => document.querySelector('[data-stitch-tools-toggle]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-tools-menu]'));
        const tools = await cdp.evalFn(() => {
            const menu = document.querySelector('[data-stitch-tools-menu]');
            const active = menu.querySelector('[data-dup-choice].is-active');
            return {
                active: active?.getAttribute('data-dup-choice'),
                checked: active?.getAttribute('aria-checked'),
                desc: menu.querySelector('[data-dup-policy-desc]')?.textContent?.trim(),
                fontFamily: getComputedStyle(menu).fontFamily,
                itemFontFamily: getComputedStyle(menu.querySelector('.wbo-stitch-tools-item')).fontFamily,
                descSelect: getComputedStyle(menu.querySelector('[data-dup-policy-desc]')).userSelect,
                textSizeAdjust: getComputedStyle(menu).getPropertyValue('-webkit-text-size-adjust'),
            };
        });
        assert.deepEqual({ active: tools.active, checked: tools.checked, desc: tools.desc }, { active: 'copy', checked: 'true', desc: '直接作为编号副本插入' });
        const stitchFont = await cdp.evalFn(() => getComputedStyle(document.querySelector('.wbo-stitch-modal')).fontFamily);
        assert.equal(tools.fontFamily, stitchFont, 'tools portal inherits the stitch modal font');
        assert.equal(tools.itemFontFamily, tools.fontFamily, 'tool item labels inherit the portal font');
        assert.equal(tools.descSelect, 'none', 'dropdown option chrome blocks touch selection');
        assert.equal(tools.textSizeAdjust, '100%');

        await cdp.evalFn(() => document.querySelector('[data-dup-choice="ask"]').click());
        const resetPolicy = await cdp.evalFn(() => ({
            saved: window.SillyTavern.getContext().extensionSettings.worldbook_organizer.stitchDuplicatePolicy,
            active: document.querySelector('[data-stitch-tools-menu] [data-dup-choice].is-active')?.getAttribute('data-dup-choice'),
        }));
        assert.deepEqual(resetPolicy, { saved: 'ask', active: 'ask' }, 'tools → 遇重时 can switch back to ask and persists it');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
