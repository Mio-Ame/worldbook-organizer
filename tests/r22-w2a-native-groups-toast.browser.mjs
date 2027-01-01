// Isolated Chromium layout & visual regression test for R22 Wave 2a (W2a-D).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { STYLE_SHEETS } from '../src/style-manifest.js';

const { chromium } = await import(process.env.WBO_PLAYWRIGHT || 'playwright-core');
const root = resolve(import.meta.dirname, '..');

let combinedCss = '';
for (const rel of STYLE_SHEETS) {
    combinedCss += `\n/* ${rel} */\n` + await readFile(resolve(root, rel), 'utf8');
}
for (const extra of ['src/entry-groups/style.css', 'src/entry-groups/native-view.css', 'styles/96-entry-groups-liquid.css']) {
    combinedCss += `\n/* ${extra} */\n` + await readFile(resolve(root, extra), 'utf8');
}

function parseRgbaAlpha(colorStr) {
    const m = String(colorStr || '').match(/rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+(?:\s*,\s*([\d.]+))?\s*\)/);
    if (!m) return 0;
    return m[1] === undefined ? 1 : Number(m[1]);
}

let browser;
try {
    browser = await chromium.launch({
        executablePath: process.env.WBO_CHROMIUM || '/usr/bin/chromium',
        headless: true,
        args: ['--no-sandbox'],
    });
    const page = await browser.newPage();
    await page.setViewportSize({ width: 390, height: 844 });

    for (const mode of ['weg-theme-light', 'weg-theme-dark']) {
        await page.setContent(`<!doctype html>
<html>
<head><meta charset="utf-8"></head>
<body class="${mode === 'weg-theme-light' ? 'wbo-theme-light' : 'wbo-theme-dark'}">
    <div id="world_popup_entries_list" class="weg-native-sorted-groups weg-native-themed weg-ui-liquid ${mode}">
        <div class="weg-native-list-sticky">
            <div>
                <div class="weg-native-sticky-group" data-group-id="g1">
                    <button type="button" class="weg-native-group-disclosure">
                        <i class="weg-native-group-chevron"></i>
                        <span>主线设定</span>
                        <span class="weg-native-group-count">本页 2 / 共 5（已开 3）</span>
                    </button>
                    <button type="button" class="weg-native-group-switch" role="checkbox" aria-checked="mixed">关闭本组</button>
                </div>
            </div>
        </div>
        <div class="weg-native-group-heading" data-group-id="g1">
            <button type="button" class="weg-native-group-disclosure">
                <i class="weg-native-group-chevron"></i>
                <span>主线设定</span>
                <span class="weg-native-group-count">本页 2 / 共 5（已开 3）</span>
            </button>
            <button type="button" class="weg-native-group-switch" role="checkbox" aria-checked="mixed">关闭本组</button>
        </div>
        <div class="world_entry weg-native-group-member" uid="1">
            <textarea name="comment">角色背景正文可选中</textarea>
        </div>
    </div>
    <div class="wbo-groups-list wbo-mgr-list" id="mgr-list"></div>
    <dialog open id="top-dialog">
        <div id="wbo-chrono-toast" class="wbo-chrono-toast wbo-chrono-toast-success" role="status">已保存设置</div>
    </dialog>
</body>
</html>`);
        await page.addStyleTag({ content: combinedCss });

        const metrics = await page.evaluate(() => {
            const list = document.getElementById('world_popup_entries_list');
            const heading = list.querySelector('.weg-native-group-heading');
            const sticky = list.querySelector('.weg-native-sticky-group');
            const entry = list.querySelector('.world_entry');
            const mgrList = document.getElementById('mgr-list');
            const toast = document.getElementById('wbo-chrono-toast');
            const dialog = document.getElementById('top-dialog');

            const listCs = getComputedStyle(list);
            const headingCs = getComputedStyle(heading);
            const stickyCs = getComputedStyle(sticky);
            const entryCs = getComputedStyle(entry);
            const mgrCs = getComputedStyle(mgrList);
            const toastCs = getComputedStyle(toast);

            return {
                listContain: listCs.contain,
                mgrContain: mgrCs.contain,
                headingRadius: parseFloat(headingCs.borderTopLeftRadius) || 0,
                headingUserSelect: headingCs.userSelect || headingCs.webkitUserSelect,
                entryUserSelect: entryCs.userSelect || entryCs.webkitUserSelect,
                stickyOpacity: Number(stickyCs.opacity),
                stickyBg: stickyCs.backgroundColor,
                stickyRadius: parseFloat(stickyCs.borderTopLeftRadius) || 0,
                toastInsideDialog: dialog.contains(toast),
                toastPointerEvents: toastCs.pointerEvents,
                toastRadius: parseFloat(toastCs.borderTopLeftRadius) || 0,
            };
        });

        assert.equal(metrics.listContain, 'layout style', `${mode}: native list must use contain: layout style (no paint)`);
        assert.equal(metrics.mgrContain, 'layout style', `${mode}: manager list must use contain: layout style (no paint)`);
        assert.ok(metrics.headingRadius >= 16, `${mode}: native group heading must be pill/capsule (got ${metrics.headingRadius}px)`);
        assert.equal(metrics.headingUserSelect, 'none', `${mode}: heading must have user-select: none`);
        assert.notEqual(metrics.entryUserSelect, 'none', `${mode}: entry body must remain selectable`);
        assert.equal(metrics.stickyOpacity, 1, `${mode}: sticky group must be 100% opaque`);
        assert.equal(parseRgbaAlpha(metrics.stickyBg), 1, `${mode}: sticky group background must be 100% opaque (got ${metrics.stickyBg})`);
        assert.ok(metrics.stickyRadius >= 16, `${mode}: sticky group must be pill/capsule`);
        assert.equal(metrics.toastInsideDialog, true, `${mode}: Chrono Toast mounts inside top-layer open dialog`);
        assert.equal(metrics.toastPointerEvents, 'none', `${mode}: Chrono Toast is non-interactive`);
        assert.ok(metrics.toastRadius >= 16, `${mode}: Chrono Toast has pill radius`);
    }

    console.log('PASS r22-w2a-native-groups-toast.browser.mjs (light & dark liquid capsule, opaque sticky, user-select isolation, contain: layout style, top-layer Chrono Toast)');
} finally {
    await browser?.close();
}
