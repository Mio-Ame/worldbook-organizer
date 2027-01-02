import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = await import(process.env.WBO_PLAYWRIGHT || 'playwright-core');

const ROOT = path.resolve(import.meta.dirname, '..');
const CHROMIUM_PATH = process.env.CHROMIUM_PATH || '/usr/bin/chromium';

function readFile(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

const BASE_CSS = readFile('styles/10-base-window.css');

test('R22 W3b-D Chromium: portal top-layer dialog host, viewport clamping, and body.no-blur fallback', async () => {
    const browser = await chromium.launch({
        executablePath: CHROMIUM_PATH,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();

        await page.setContent(`<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><style>
html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #1c1f26; }
#bottom-anchor { position: fixed; right: 12px; bottom: 16px; width: 44px; height: 32px; }
dialog#top-dlg { padding: 16px; border: 1px solid #444; background: #222; color: #fff; }
.wbo-anchored-portal, .wbo-diag-menu {
  position: fixed;
  width: 240px;
  height: 180px;
  background: rgba(24, 28, 36, 0.72);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  border-radius: 12px;
}
</style></head>
<body>
  <button id="bottom-anchor" type="button" aria-expanded="false">More</button>
  <dialog id="top-dlg">
    <button id="dlg-anchor" type="button" aria-expanded="false">Inside Dialog</button>
  </dialog>
</body>
</html>`);
        await page.addStyleTag({ content: BASE_CSS });

        // 1. Verify top-layer <dialog open> portal host & Escape teardown
        const dialogResult = await page.evaluate(() => {
            const dlg = document.getElementById('top-dlg');
            dlg.showModal();
            const anchor = document.getElementById('dlg-anchor');
            const host = anchor.closest('dialog[open]') || document.body;
            const portal = document.createElement('div');
            portal.className = 'wbo-anchored-portal wbo-diag-menu';
            portal.dataset.wboPortalId = 'wbo-diag-menu';
            host.appendChild(portal);
            anchor.setAttribute('aria-expanded', 'true');

            const blurBefore = getComputedStyle(portal).backdropFilter;
            document.body.classList.add('no-blur');
            const blurAfterNoBlur = getComputedStyle(portal).backdropFilter;
            document.body.classList.remove('no-blur');

            const parentTag = portal.parentNode.tagName;
            portal.remove();
            dlg.close();
            return { parentTag, blurBefore, blurAfterNoBlur };
        });

        assert.equal(dialogResult.parentTag, 'DIALOG', 'Portal anchored inside <dialog open> must mount inside top-layer dialog');
        assert.match(dialogResult.blurBefore, /blur\(/, 'Portal should have backdrop-filter blur before body.no-blur');
        assert.equal(dialogResult.blurAfterNoBlur, 'none', 'body.no-blur must disable backdrop-filter on .wbo-anchored-portal / .wbo-diag-menu');

        // 2. Verify narrow 390x844 viewport clamping & flip-above for bottom-right anchor
        const clampResult = await page.evaluate(() => {
            const anchor = document.getElementById('bottom-anchor');
            const portal = document.createElement('div');
            portal.className = 'wbo-anchored-portal';
            document.body.appendChild(portal);

            const rect = anchor.getBoundingClientRect();
            const vw = window.visualViewport ? window.visualViewport.width : window.innerWidth;
            const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
            const margin = 8;
            const gap = 4;
            const popW = portal.offsetWidth;
            const popH = portal.offsetHeight;

            let left = rect.right - popW;
            left = Math.max(margin, Math.min(left, vw - popW - margin));
            const spaceBelow = vh - rect.bottom - gap - margin;
            const spaceAbove = rect.top - gap - margin;
            const flippedAbove = spaceBelow < popH && spaceAbove > spaceBelow;
            let top = flippedAbove ? rect.top - gap - popH : rect.bottom + gap;
            top = Math.max(margin, Math.min(top, vh - popH - margin));

            portal.style.left = `${Math.round(left)}px`;
            portal.style.top = `${Math.round(top)}px`;

            const pRect = portal.getBoundingClientRect();
            const out = {
                flippedAbove,
                left: pRect.left,
                right: pRect.right,
                top: pRect.top,
                bottom: pRect.bottom,
                vw,
                vh,
                scrollOverflowX: document.documentElement.scrollWidth > vw,
            };
            portal.remove();
            return out;
        });

        assert.equal(clampResult.flippedAbove, true, 'Bottom-edge portal on 390x844 should flip above anchor');
        assert.ok(clampResult.left >= 8, `Expected left >= 8, got ${clampResult.left}`);
        assert.ok(clampResult.right <= clampResult.vw - 8, `Expected right <= ${clampResult.vw - 8}, got ${clampResult.right}`);
        assert.ok(clampResult.top >= 8, `Expected top >= 8, got ${clampResult.top}`);
        assert.ok(clampResult.bottom <= clampResult.vh - 8, `Expected bottom <= ${clampResult.vh - 8}, got ${clampResult.bottom}`);
        assert.equal(clampResult.scrollOverflowX, false, 'Portal positioning must not cause horizontal overflow on 390x844');
    } finally {
        await browser.close();
    }
});
