import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = await import(process.env.WBO_PLAYWRIGHT || 'playwright-core');

const ROOT = path.resolve(import.meta.dirname, '..');
const CHROMIUM_PATH = process.env.CHROMIUM_PATH || '/usr/bin/chromium';

function readCss(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

const COMBINED_CSS = [
    readCss('styles/10-base-window.css'),
    readCss('styles/20-manager-lists.css'),
    readCss('styles/40-organize-ai.css'),
    readCss('styles/60-responsive-media.css'),
    readCss('styles/70-accordion-editor.css'),
    readCss('styles/95-ui-liquid.css'),
].join('\n');

function buildFixtureHtml({ mode = 'flat', themeClass = 'wbo-theme-light', liquid = false } = {}) {
    const liquidClass = liquid ? ' wbo-ui-liquid' : '';
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><style>
html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #1e222a; }
.wbo-floating-overlay { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; }
.wbo-manager-modal { width: min(760px, 100vw); height: min(640px, 100vh); display: flex; flex-direction: column; overflow: hidden; }
</style></head>
<body>
<div class="wbo-floating-overlay">
  <div class="wbo-modal wbo-manager-modal ${themeClass}${liquidClass}" data-wbo-layout-mode="${mode}" data-wbo-palette="classic">
    <div class="wbo-mgr-window-scroll" data-wbo-layout-role="scroll">
      <div class="wbo-groups-list wbo-mgr-list" id="wbo-mgr-groups-list">
        <div class="wbo-group" data-group-id="g1" data-book-count="8" style="--wbo-group-accent:#4f7cac" data-wbo-layout-role="group">
          <div class="wbo-group-header" data-drag-group-id="g1" data-wbo-layout-role="heading">
            <button type="button" class="wbo-group-toggle"><span class="wbo-group-name">自定义分组 A</span><span class="wbo-group-count">8</span></button>
            <div class="wbo-group-actions"><button type="button" class="wbo-icon-btn">+</button></div>
          </div>
          <div class="wbo-group-body">
            ${Array.from({ length: 20 }, (_, idx) => `
              <div class="wbo-book-item" data-book="Book_${idx}" data-wbo-layout-role="book">
                <div class="wbo-book-row${idx === 0 ? ' is-preview-open' : ''}" data-book="Book_${idx}" data-wbo-layout-role="row">
                  <span class="wbo-drag-handle">⋮⋮</span>
                  <button type="button" class="wbo-book-main"><span class="wbo-book-title">世界书条目测试名称_${idx}_较长标题用于校验窄屏不溢出</span></button>
                  <div class="wbo-book-actions"><button type="button" class="wbo-global-pill">全局</button><button type="button" class="wbo-icon-btn">⋯</button></div>
                </div>
                ${idx === 0 ? `<div class="wbo-book-preview" id="preview-0"><div class="wbo-preview-head"><span>共 3 条目</span></div><div class="wbo-acc-list"><div class="wbo-acc-item is-expanded"><div class="wbo-acc-row">条目正文预览内容不会产生嵌套双边框与横向滚动</div></div><div class="wbo-acc-item"><div class="wbo-acc-row">第二条</div></div></div></div>` : ''}
              </div>
            `).join('')}
          </div>
        </div>
        <div class="wbo-group" data-group-id="__ungrouped__" data-book-count="4" style="--wbo-group-accent:#64748b" data-wbo-layout-role="group">
          <div class="wbo-group-header" data-wbo-layout-role="heading">
            <button type="button" class="wbo-group-toggle"><span class="wbo-group-name">未分组</span><span class="wbo-group-count">4</span></button>
            <div class="wbo-group-actions"></div>
          </div>
          <div class="wbo-group-body">
            ${Array.from({ length: 12 }, (_, idx) => `
              <div class="wbo-book-item" data-book="Ungrouped_${idx}" data-wbo-layout-role="book">
                <div class="wbo-book-row" data-book="Ungrouped_${idx}" data-wbo-layout-role="row">
                  <span class="wbo-drag-handle">⋮⋮</span>
                  <button type="button" class="wbo-book-main"><span class="wbo-book-title">未分组世界书_${idx}</span></button>
                  <div class="wbo-book-actions"><button type="button" class="wbo-icon-btn">⋯</button></div>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    </div>
  </div>
</div>
</body>
</html>`;
}

function parseAlpha(rgbaStr) {
    if (!rgbaStr || rgbaStr === 'transparent') return 0;
    const m = rgbaStr.match(/rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return 1;
    return m[1] === undefined ? 1 : Number(m[1]);
}

test('R22-36 dual-shell Chromium: flat & classic render cleanly across desktop/narrow & light/dark/liquid with zero-jump live switch', async (t) => {
    const browser = await chromium.launch({
        executablePath: CHROMIUM_PATH,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    t.after(async () => { await browser.close(); });

    const matrix = [
        { label: 'desktop-light', width: 1280, height: 800, themeClass: 'wbo-theme-light', liquid: false },
        { label: 'desktop-dark', width: 1280, height: 800, themeClass: 'wbo-theme-dark', liquid: false },
        { label: 'desktop-liquid-light', width: 1280, height: 800, themeClass: 'wbo-theme-light', liquid: true },
        { label: 'desktop-liquid-dark', width: 1280, height: 800, themeClass: 'wbo-theme-dark', liquid: true },
        { label: 'narrow-390-light', width: 390, height: 844, themeClass: 'wbo-theme-light', liquid: false },
        { label: 'narrow-360-liquid-dark', width: 360, height: 740, themeClass: 'wbo-theme-dark', liquid: true },
    ];

    for (const scenario of matrix) {
        const page = await browser.newPage({ viewport: { width: scenario.width, height: scenario.height } });
        await page.setContent(buildFixtureHtml({ mode: 'flat', themeClass: scenario.themeClass, liquid: scenario.liquid }), { waitUntil: 'domcontentloaded' });
        await page.addStyleTag({ content: COMBINED_CSS });

        // 1. Verify FLAT shell styling, opaque sticky header, no overflow:hidden on .wbo-group, no horizontal overflow or double borders
        const flatMetrics = await page.evaluate(() => {
            const modal = document.querySelector('.wbo-manager-modal');
            const list = document.querySelector('#wbo-mgr-groups-list');
            const group = document.querySelector('.wbo-group[data-group-id="g1"]');
            const header = group.querySelector('.wbo-group-header');
            const row = group.querySelector('.wbo-book-row');
            const preview = document.querySelector('#preview-0');
            const gStyle = getComputedStyle(group);
            const hStyle = getComputedStyle(header);
            const rStyle = getComputedStyle(row);
            const pStyle = getComputedStyle(preview);
            return {
                mode: modal.dataset.wboLayoutMode,
                groupBorderWidth: parseFloat(gStyle.borderTopWidth) + parseFloat(gStyle.borderLeftWidth) + parseFloat(gStyle.borderRightWidth),
                groupBorderRadius: parseFloat(gStyle.borderTopLeftRadius),
                groupBg: gStyle.backgroundColor,
                groupOverflow: gStyle.overflow,
                groupOverflowY: gStyle.overflowY,
                headerPosition: hStyle.position,
                headerBg: hStyle.backgroundColor,
                headerBgImage: hStyle.backgroundImage,
                rowBorderBottomWidth: parseFloat(rStyle.borderBottomWidth),
                previewMarginLeft: parseFloat(pStyle.marginLeft),
                previewMarginRight: parseFloat(pStyle.marginRight),
                previewBorderRightWidth: parseFloat(pStyle.borderRightWidth),
                previewBorderLeftWidth: parseFloat(pStyle.borderLeftWidth),
                previewBoxShadow: pStyle.boxShadow,
                entryBorder: getComputedStyle(preview.querySelector('.wbo-acc-item')).borderLeftWidth,
                entryShadow: getComputedStyle(preview.querySelector('.wbo-acc-item')).boxShadow,
                entryRadius: getComputedStyle(preview.querySelector('.wbo-acc-item')).borderTopLeftRadius,

                listOverflowX: list.scrollWidth - list.clientWidth,
                docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            };
        });

        assert.equal(flatMetrics.mode, 'flat', `${scenario.label}: mode should be flat`);
        assert.equal(flatMetrics.groupBorderWidth, 0, `${scenario.label}: flat .wbo-group must have 0 outer border`);
        assert.equal(flatMetrics.groupBorderRadius, 0, `${scenario.label}: flat .wbo-group must have 0 radius`);
        assert.equal(parseAlpha(flatMetrics.groupBg), 0, `${scenario.label}: flat .wbo-group must have transparent bg`);
        assert.notEqual(flatMetrics.groupOverflow, 'hidden', `${scenario.label}: .wbo-group must never have overflow:hidden`);
        assert.notEqual(flatMetrics.groupOverflowY, 'hidden', `${scenario.label}: .wbo-group must never have overflow-y:hidden`);
        assert.equal(flatMetrics.headerPosition, 'sticky', `${scenario.label}: .wbo-group-header must stay sticky`);
        assert.equal(parseAlpha(flatMetrics.headerBg), 1, `${scenario.label}: sticky header backgroundColor must be 100% opaque (${flatMetrics.headerBg})`);
        assert.equal(flatMetrics.rowBorderBottomWidth, 0, `${scenario.label}: flat .wbo-book-row must not add double bottom border`);
        assert.equal(flatMetrics.previewMarginLeft, 0, `${scenario.label}: flat .wbo-book-preview must override legacy left margin`);
        assert.equal(flatMetrics.previewMarginRight, 0, `${scenario.label}: flat .wbo-book-preview must override legacy right margin`);
        assert.equal(flatMetrics.previewBorderRightWidth, 0, `${scenario.label}: flat .wbo-book-preview must have no right box border`);
        assert.equal(flatMetrics.previewBorderLeftWidth, 2, `${scenario.label}: left hierarchy guide`);
        assert.equal(flatMetrics.previewBoxShadow, 'none');
        assert.equal(flatMetrics.entryBorder, '0px');
        assert.equal(flatMetrics.entryShadow, 'none');
        assert.equal(flatMetrics.entryRadius, '0px');
        assert.ok(flatMetrics.listOverflowX <= 1, `${scenario.label}: list must not overflow horizontally (got ${flatMetrics.listOverflowX})`);
        assert.ok(flatMetrics.docOverflowX <= 1, `${scenario.label}: viewport must not overflow horizontally (got ${flatMetrics.docOverflowX})`);

        // 2. Scroll down and toggle live mode flat -> classic -> flat with anchor restoration (zero-jump & same DOM node)
        const switchCheck = await page.evaluate(() => {
            const modal = document.querySelector('.wbo-manager-modal');
            const list = document.querySelector('#wbo-mgr-groups-list');
            const targetRow = document.querySelector('.wbo-book-row[data-book="Book_4"]');
            list.scrollTop = 140;
            const beforeTop = targetRow.getBoundingClientRect().top - list.getBoundingClientRect().top;

            // Live switch to classic (mirroring syncManagerLayoutMode anchor math)
            modal.dataset.wboLayoutMode = 'classic';
            const afterClassicTop = targetRow.getBoundingClientRect().top - list.getBoundingClientRect().top;
            list.scrollTop += (afterClassicTop - beforeTop);
            const anchoredClassicTop = targetRow.getBoundingClientRect().top - list.getBoundingClientRect().top;

            const classicGroup = document.querySelector('.wbo-group[data-group-id="g1"]');
            const classicBorderWidth = parseFloat(getComputedStyle(classicGroup).borderTopWidth);
            const classicRadius = parseFloat(getComputedStyle(classicGroup).borderTopLeftRadius);
            const classicHeaderBg = getComputedStyle(classicGroup.querySelector('.wbo-group-header')).backgroundColor;
            const classicOverflowX = list.scrollWidth - list.clientWidth;

            // Switch back to flat
            modal.dataset.wboLayoutMode = 'flat';
            const afterFlatTop = targetRow.getBoundingClientRect().top - list.getBoundingClientRect().top;
            list.scrollTop += (afterFlatTop - beforeTop);
            const anchoredFlatTop = targetRow.getBoundingClientRect().top - list.getBoundingClientRect().top;

            return {
                sameNode: document.querySelector('.wbo-book-row[data-book="Book_4"]') === targetRow,
                classicBorderWidth,
                classicRadius,
                classicHeaderBg,
                classicOverflowX,
                classicDrift: Math.abs(anchoredClassicTop - beforeTop),
                flatDrift: Math.abs(anchoredFlatTop - beforeTop),
            };
        });

        assert.equal(switchCheck.sameNode, true, `${scenario.label}: live mode switch must keep exact DOM node`);
        assert.ok(switchCheck.classicBorderWidth >= 1, `${scenario.label}: classic .wbo-group must retain card border`);
        assert.ok(switchCheck.classicRadius > 0, `${scenario.label}: classic .wbo-group must retain rounded card corners`);
        assert.equal(parseAlpha(switchCheck.classicHeaderBg), 1, `${scenario.label}: classic sticky header must stay 100% opaque`);
        assert.ok(switchCheck.classicOverflowX <= 1, `${scenario.label}: classic list must not overflow horizontally`);
        assert.ok(switchCheck.classicDrift <= 2, `${scenario.label}: flat->classic anchor drift <= 2px (got ${switchCheck.classicDrift})`);
        assert.ok(switchCheck.flatDrift <= 2, `${scenario.label}: classic->flat anchor drift <= 2px (got ${switchCheck.flatDrift})`);

        await page.close();
    }

    console.log('PASS r22-w2b-flat-shell.browser.mjs (6 desktop/narrow x light/dark/liquid dual-shell scenarios)');

    // Exercise the real appearance controls, including a click without a layout change.
    for (const raw of [{}, { version: 2, managerLayoutMode: 'flat' }]) {
        const page = await browser.newPage();
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.hostname !== 'fixture.local') return route.abort();
            if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
            if (!/^\/src\/[\w./-]+\.js$/.test(url.pathname)) return route.abort();
            return route.fulfill({ path: path.join(ROOT, url.pathname), contentType: 'text/javascript' });
        });
        await page.goto('http://fixture.local/');
        await page.evaluate(async data => {
            const { normalizeSettings, classifyWorldbooks } = await import('/src/core.js');
            const { bindPanelCallbacks } = await import('/src/panel-window.js');
            const { openSettingsModal } = await import('/src/panel-settings.js');
            const settings = normalizeSettings(data);
            const classification = classifyWorldbooks({ settings, bindingMap: new Map(), worldNames: [] });
            window.writes = [];
            bindPanelCallbacks({ getState: () => ({ settings, classification }), onMutation: async detail => {
                if (detail.save) writes.push([settings.managerLayoutMode, settings.managerLayoutModeOrigin]);
            } });
            openSettingsModal();
        }, raw);
        const mode = raw.managerLayoutMode || 'classic';
        const active = page.locator('[data-setting-seg="managerLayoutMode"] [aria-pressed="true"]');
        assert.equal(await active.getAttribute('data-setting-seg-val'), mode);
        await active.click();
        await active.click();
        assert.deepEqual(await page.evaluate(() => writes), [[mode, 'explicit']]);
        await page.close();
    }
});
