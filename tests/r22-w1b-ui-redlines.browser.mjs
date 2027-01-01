// Isolated Chromium layout & visual regression test for R22 Wave 1b (W1b-D).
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

let browser;
try {
    browser = await chromium.launch({
        executablePath: process.env.WBO_CHROMIUM || '/usr/bin/chromium',
        headless: true,
        args: ['--no-sandbox'],
    });
    const page = await browser.newPage();

    for (const width of [360, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await page.setContent(`<!doctype html>
<html>
<head><meta charset="utf-8"></head>
<body class="wbo-theme-light">
    <div class="wbo-modal wbo-ui-liquid wbo-theme-light" id="test-modal" style="position:relative;width:calc(100vw - 24px);max-width:420px;margin:12px auto;">
        <div class="wbo-modal-body" style="padding:12px;">
            <div class="wbo-rescue-seg" id="test-seg-4">
                <button type="button" class="wbo-rescue-seg-btn">内嵌</button>
                <button type="button" class="wbo-rescue-seg-btn">外置</button>
                <button type="button" class="wbo-rescue-seg-btn">逐层</button>
                <button type="button" class="wbo-rescue-seg-btn">原生</button>
            </div>
            <p class="wbo-empty-state" id="test-empty">暂无数据</p>
            <div class="wbo-tok-book-head" id="test-tok-head">
                <button type="button" class="wbo-tok-book-toggle">
                    <span class="wbo-tok-book-info">超长世界书标题测试一二三四五六七八九十超长标题</span>
                </button>
                <div class="wbo-tok-book-actions">
                    <button type="button" class="wbo-btn">开关</button>
                </div>
            </div>
            <div class="wbo-topbar-char-slot has-visible-char-btn"></div>
            <div class="wbo-wi-quick-actions" id="test-quick-actions">
                <div id="wbo-wi-merged-btn" class="menu_button wbo-wi-quick-btn wbo-wi-quick-btn-icon" role="button" aria-label="快捷"><i class="fa-solid fa-sliders"></i></div>
            </div>
            <div class="wbo-cov-table-head" id="test-cov-head">表头</div>
            <div class="wbo-acc-editor-footer is-dirty" id="test-dirty-footer">待保存</div>
            <div class="wbo-modal-footer wbo-footer-pair is-single-action" id="test-footer">
                <button type="button" class="wbo-btn" id="btn-a" hidden>取消</button>
                <button type="button" class="wbo-btn wbo-btn-primary" id="btn-b">开始执行</button>
            </div>
        </div>
    </div>
</body>
</html>`);
        await page.addStyleTag({ content: combinedCss });

        const metrics = await page.evaluate(() => {
            const parseAlpha = (bg) => {
                if (!bg || bg === 'transparent') return 0;
                const m = bg.match(/rgba?\(([^)]+)\)/i);
                if (!m) return 1;
                const parts = m[1].split(/[,/]/).map((s) => s.trim()).filter(Boolean);
                return parts.length >= 4 ? parseFloat(parts[3]) : 1;
            };
            const segBtns = [...document.querySelectorAll('#test-seg-4 > button')].map((b) => b.getBoundingClientRect());
            const segTops = segBtns.map((r) => Math.round(r.top));
            const segWidths = segBtns.map((r) => r.width);

            const footerEl = document.getElementById('test-footer');
            const btnB = document.getElementById('btn-b');
            const footerRect = footerEl.getBoundingClientRect();
            const btnBRect = btnB.getBoundingClientRect();

            const emptyStyle = getComputedStyle(document.getElementById('test-empty'));
            const tokHeadStyle = getComputedStyle(document.getElementById('test-tok-head'));
            const tokActionsRect = document.querySelector('#test-tok-head .wbo-tok-book-actions').getBoundingClientRect();
            const tokHeadRect = document.getElementById('test-tok-head').getBoundingClientRect();

            const mergedRect = document.getElementById('wbo-wi-merged-btn').getBoundingClientRect();
            const dividerDisplay = getComputedStyle(document.getElementById('test-quick-actions'), '::before').display;
            const dirtyBg = getComputedStyle(document.getElementById('test-dirty-footer')).backgroundColor;

            return {
                segTopSpread: Math.max(...segTops) - Math.min(...segTops),
                segWidthSpread: Math.max(...segWidths) - Math.min(...segWidths),
                singleBtnWidthRatio: btnBRect.width / Math.max(1, footerRect.width),
                emptyPaddingTop: parseFloat(emptyStyle.paddingTop),
                emptyTextAlign: emptyStyle.textAlign,
                tokFlexWrap: tokHeadStyle.flexWrap,
                tokActionsSameRow: Math.abs(tokActionsRect.top - tokHeadRect.top) < 20,
                mergedWidth: Math.round(mergedRect.width),
                mergedHeight: Math.round(mergedRect.height),
                dividerDisplay,
                dirtyAlpha: parseAlpha(dirtyBg),
            };
        });

        assert.ok(metrics.segTopSpread <= 2, `${width}px: .wbo-rescue-seg 4 buttons must stay on 1 row (spread=${metrics.segTopSpread})`);
        assert.ok(metrics.segWidthSpread <= 2, `${width}px: .wbo-rescue-seg 4 buttons must have equal widths (spread=${metrics.segWidthSpread})`);
        assert.ok(metrics.singleBtnWidthRatio > 0.85, `${width}px: single-action button spans full footer width (ratio=${metrics.singleBtnWidthRatio.toFixed(2)})`);
        assert.ok(metrics.emptyPaddingTop >= 20, `${width}px: .wbo-empty-state has vertical breathing room`);
        assert.equal(metrics.emptyTextAlign, 'center', `${width}px: .wbo-empty-state is centered`);
        assert.equal(metrics.tokFlexWrap, 'nowrap', `${width}px: .wbo-tok-book-head stays nowrap on mobile`);
        assert.equal(metrics.tokActionsSameRow, true, `${width}px: .wbo-tok-book-actions stays on same row`);
        assert.equal(metrics.mergedWidth, 26, `${width}px: #wbo-wi-merged-btn is 26px wide`);
        assert.equal(metrics.mergedHeight, 26, `${width}px: #wbo-wi-merged-btn is 26px tall`);
        assert.equal(metrics.dividerDisplay, 'none', `${width}px: topbar | divider is removed`);
        assert.equal(metrics.dirtyAlpha, 1, `${width}px: .wbo-acc-editor-footer.is-dirty is 100% opaque`);
        console.log(`PASS: ${width}px; R22-35 4-col single row, R22-9 is-single-action full width, R22-3 empty-state, R22-32 tok-book-head nowrap, R22-31 26x26 icon & no divider, R22-15 opaque dirty bar`);
    }
} finally {
    await browser?.close();
}
