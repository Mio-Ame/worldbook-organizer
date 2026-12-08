import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
import { createDefaultSeed, makeBook, makeEntry } from './entry-groups-fixtures.mjs';

const seed = () => createDefaultSeed({
    characters: [],
    selected_world_info: [],
    worldbooks: {
        '测试书甲': makeBook([makeEntry(0, { comment: '条目一' })]),
        '测试书乙': makeBook([]),
    },
    pluginSettings: {
        autoScanNewCharacters: false,
        groups: [{ id: 'g-a', name: '测试分组甲' }],
        assignments: { '测试书甲': 'g-a' },
    },
});

async function openManager(cdp) {
    await cdp.clickSelector('#extensionsMenuButton');
    await cdp.clickSelector('#wbo-wand-entry');
    await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-manager-overlay .wbo-modal')));
}

async function inkCenters(cdp, wrapSelector) {
    const layout = await cdp.evalFn((selector) => {
        const wrap = document.querySelector(selector);
        const input = wrap.querySelector('input');
        const icon = wrap.querySelector('i');
        const ir = input.getBoundingClientRect();
        const ic = icon.getBoundingClientRect();
        return { input: { left: ir.left, right: ir.right, top: ir.top, bottom: ir.bottom },
            icon: { left: ic.left, right: ic.right, top: ic.top, bottom: ic.bottom } };
    }, wrapSelector);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const ink = await cdp.evalFn(async (png, rects) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + png;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        const sx = image.width / innerWidth, sy = image.height / innerHeight;
        const box = (x, y, w, h) => {
            const left = Math.max(0, Math.floor(x * sx));
            const top = Math.max(0, Math.floor(y * sy));
            const width = Math.max(1, Math.min(image.width - left, Math.ceil(w * sx)));
            const height = Math.max(1, Math.min(image.height - top, Math.ceil(h * sy)));
            const data = context.getImageData(left, top, width, height).data;
            let minY = Infinity, maxY = -1, count = 0;
            for (let i = 0; i < data.length; i += 4) {
                if (data[i + 3] < 128) continue;
                const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
                if (lum >= 170) continue;
                const row = Math.floor((i / 4) / width);
                minY = Math.min(minY, row); maxY = Math.max(maxY, row); count++;
            }
            return count ? { found: true, center: top + (minY + maxY) / 2 } : { found: false };
        };
        const icon = box(rects.icon.left - 1, rects.input.top + 2, rects.icon.right - rects.icon.left + 2, rects.input.bottom - rects.input.top - 4);
        const text = box(rects.input.left + 1, rects.input.top + 2, rects.input.right - rects.input.left - 3, rects.input.bottom - rects.input.top - 4);
        return { icon, text };
    }, shot.data, layout);
    return { layout, ink };
}

async function assertRow(cdp, wrapSelector, buttonSelector, label) {
    const sizes = await cdp.evalFn((wrapSel, buttonSel) => {
        const wrap = document.querySelector(wrapSel);
        const button = document.querySelector(buttonSel);
        const wr = wrap.getBoundingClientRect();
        const br = button.getBoundingClientRect();
        return { wrapH: wr.height, buttonH: br.height, wrapTop: wr.top, buttonTop: br.top,
            wrapBottom: wr.bottom, buttonBottom: br.bottom };
    }, wrapSelector, buttonSelector);
    assert.ok(Math.abs(sizes.wrapH - sizes.buttonH) <= 1
        && Math.abs(sizes.wrapTop - sizes.buttonTop) <= 1
        && Math.abs(sizes.wrapBottom - sizes.buttonBottom) <= 1,
    `${label}: search shell must match the adjacent button box: ${JSON.stringify(sizes)}`);
    // WHY: host global `input` rules add a bottom margin / taller line-height; the shell must win.
    const reset = await cdp.evalFn((sel) => {
        const input = document.querySelector(sel).querySelector('input');
        const cs = getComputedStyle(input);
        return { marginTop: cs.marginTop, marginBottom: cs.marginBottom,
            paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom,
            lineHeight: cs.lineHeight, border: cs.borderTopWidth };
    }, wrapSelector);
    for (const [key, value] of Object.entries(reset)) {
        if (key === 'lineHeight') continue;
        assert.ok(Math.abs(Number.parseFloat(value) || 0) <= 0.5,
            `${label}: input ${key} must be reset: ${JSON.stringify(reset)}`);
    }
    assert.equal(reset.lineHeight, 'normal', `${label}: input line-height must be reset: ${JSON.stringify(reset)}`);
    const { ink, layout } = await inkCenters(cdp, wrapSelector);
    assert.ok(ink.icon.found && ink.text.found, `${label}: glyph/text must be visible: ${JSON.stringify(ink)}`);
    assert.ok(Math.abs(ink.icon.center - ink.text.center) <= 1,
        `${label}: magnifier ink must share the text midline: ${JSON.stringify(ink)}`);
    assert.ok(layout.input.left >= layout.icon.right + 4,
        `${label}: text must start after the magnifier: ${JSON.stringify(layout)}`);
}

// WHY: SillyTavern's global input rules inject a bottom margin, asymmetric padding and a tall
// line-height; centering the margin box inside our flex shell pushes the text above the magnifier.
async function installHostInputStyles(cdp) {
    await cdp.evalFn(() => {
        const style = document.createElement('style');
        style.id = 'host-global-input-styles';
        style.textContent = `
            input[type="search"], input[type="text"], .text_pole {
                margin: 0 0 10px !important;
                padding: 5px 4px 7px !important;
                line-height: 2 !important;
                height: 34px !important;
                border: 1px solid #8a8a8a !important;
                background: #fff !important;
            }
        `;
        document.head.append(style);
    });
}

for (const hostile of [false, true]) {
    for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
        test(`search shells share one midline with icons and adjacent buttons at ${viewport.name}${hostile ? ' (host input styles)' : ''}`, async () => {
            const server = createMockStServer();
            const baseUrl = await server.start();
            let cdp;
            try {
                cdp = await launchEdgeCdp();
                await resetAndBoot(cdp, baseUrl, { viewport, seed: seed() });
                if (hostile) await installHostInputStyles(cdp);
                await openManager(cdp);
                await assertRow(cdp, '.wbo-mgr-search-row .wbo-search-wrap', '.wbo-search-opts-btn', 'manager search');

                await cdp.clickSelector('.wbo-book-item[data-book="测试书甲"] .wbo-book-main');
                await waitForCondition(cdp, () => document.querySelector('.wbo-acc-search-wrap input'));
                await assertRow(cdp, '.wbo-acc-search-wrap', '.wbo-acc-new-btn', 'entry toolbar search');

                await cdp.clickSelector('[data-action="open-stitch-modal"]');
                await waitForCondition(cdp, () => document.querySelector('.wbo-stitch-search-row input'));
                const stitch = await cdp.evalFn(() => {
                    const input = document.querySelector('.wbo-stitch-search-row input');
                    const button = [...document.querySelectorAll('.wbo-stitch-search-row .wbo-stitch-chip-btn')]
                        .find((el) => !el.hidden && el.getClientRects().length > 0);
                    const ir = input.getBoundingClientRect();
                    const br = button.getBoundingClientRect();
                    return { inputH: ir.height, buttonH: br.height, inputTop: ir.top, buttonTop: br.top,
                        inputBottom: ir.bottom, buttonBottom: br.bottom };
                });
                assert.ok(Math.abs(stitch.inputH - stitch.buttonH) <= 1
                    && Math.abs(stitch.inputTop - stitch.buttonTop) <= 1
                    && Math.abs(stitch.inputBottom - stitch.buttonBottom) <= 1,
                `stitch search must match its chip buttons: ${JSON.stringify(stitch)}`);

                if (await cdp.evalFn(() => Boolean(document.getElementById('wbo-wi-entry-search-btn')))) {
                    await cdp.evalFn(() => document.getElementById('wbo-wi-entry-search-btn').click());
                    await waitForCondition(cdp, () => document.querySelector('.wbo-es-input-wrap'));
                    await assertRow(cdp, '.wbo-es-input-wrap', '.wbo-es-top > .wbo-btn', 'entry search');
                }
            } finally {
                await cdp?.close();
                await server.stop();
            }
        });
    }
}

test('mobile picker search shell shares the midline with its done button', async () => {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport: VIEWPORTS.mobile, seed: seed() });
        await installHostInputStyles(cdp);
        await cdp.evalFn(() => {
            const rendered = jQuery('#world_editor_select').data('select2')?.$container?.[0]?.querySelector('.select2-selection__rendered');
            if (rendered) rendered.id = 'select2-world_editor_select-container';
            const drawer = document.getElementById('WorldInfo');
            drawer.classList.add('openDrawer');
            drawer.classList.remove('closedDrawer');
            drawer.style.display = 'block';
        });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => document.querySelector('#wbo-mobile-picker-overlay .wbo-mp-top .wbo-search-wrap'));
        const shellH = await cdp.evalFn(() => Math.round(
            document.querySelector('#wbo-mobile-picker-overlay .wbo-mp-top .wbo-search-wrap').getBoundingClientRect().height,
        ));
        assert.equal(shellH, 34, 'mobile picker search shell keeps its 34px touch row height');
        const { ink, layout } = await inkCenters(cdp, '#wbo-mobile-picker-overlay .wbo-mp-top .wbo-search-wrap');
        assert.ok(ink.icon.found && ink.text.found, `mobile picker glyph/text must be visible: ${JSON.stringify(ink)}`);
        assert.ok(Math.abs(ink.icon.center - ink.text.center) <= 1,
            `mobile picker magnifier must share the text midline: ${JSON.stringify(ink)}`);
        assert.ok(layout.input.left >= layout.icon.right + 4,
            `mobile picker text must start after the magnifier: ${JSON.stringify(layout)}`);
        const reset = await cdp.evalFn(() => {
            const input = document.querySelector('#wbo-mobile-picker-overlay .wbo-mp-top .wbo-search-wrap input');
            const cs = getComputedStyle(input);
            return { marginTop: cs.marginTop, marginBottom: cs.marginBottom,
                paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, lineHeight: cs.lineHeight };
        });
        for (const [key, value] of Object.entries(reset)) {
            if (key === 'lineHeight') continue;
            assert.ok(Math.abs(Number.parseFloat(value) || 0) <= 0.5,
                `mobile picker input ${key} must be reset: ${JSON.stringify(reset)}`);
        }
        assert.equal(reset.lineHeight, 'normal',
            `mobile picker input line-height must be reset: ${JSON.stringify(reset)}`);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
