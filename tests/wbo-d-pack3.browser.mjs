import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function findChrome() {
    for (const p of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) {
        if (existsSync(p)) return p;
    }
    throw new Error('No Chromium/Chrome binary found');
}

async function launchBrowser() {
    const bin = findChrome();
    const port = 9400 + Math.floor(Math.random() * 400);
    const proc = spawn(bin, [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--no-proxy-server',
        `--remote-debugging-port=${port}`,
        'about:blank',
    ], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, http_proxy: '', https_proxy: '', HTTP_PROXY: '', HTTPS_PROXY: '', all_proxy: '', ALL_PROXY: '' },
    });

    let wsUrl = null;
    for (let i = 0; i < 60; i++) {
        try {
            const list = await new Promise((res, rej) => {
                http.get(`http://127.0.0.1:${port}/json/list`, (r) => {
                    let d = '';
                    r.on('data', (c) => { d += c; });
                    r.on('end', () => {
                        try { res(JSON.parse(d)); } catch (e) { rej(e); }
                    });
                }).on('error', rej);
            });
            const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
            if (page) {
                wsUrl = page.webSocketDebuggerUrl;
                break;
            }
        } catch {
            // wait
        }
        await new Promise((r) => setTimeout(r, 150));
    }
    if (!wsUrl) {
        proc.kill('SIGKILL');
        throw new Error('Failed to connect to Chromium CDP');
    }

    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
        ws.addEventListener('open', res, { once: true });
        ws.addEventListener('error', rej, { once: true });
    });

    let msgId = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
            const { res, rej } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
            else res(msg.result);
        }
    });

    const cdp = (method, params = {}) => new Promise((res, rej) => {
        const id = ++msgId;
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params }));
    });

    const evalJs = async (expression) => {
        const out = await cdp('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        });
        if (out.exceptionDetails) {
            throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text || 'JS error');
        }
        return out.result?.value;
    };

    const close = () => {
        try { ws.close(); } catch {}
        try { proc.kill('SIGKILL'); } catch {}
    };

    return { cdp, evalJs, close };
}

async function run() {
    const browser = await launchBrowser();
    try {
        await browser.cdp('Page.enable');
        await browser.cdp('Runtime.enable');
        await browser.cdp('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
        });

        const cssBundle = [
            readText('styles/10-base-window.css'),
            readText('styles/20-manager-lists.css'),
            readText('styles/30-dropdown-select2.css'),
            readText('styles/31-editor-dropdown.css'),
            readText('styles/60-responsive-media.css'),
            readText('styles/70-accordion-editor.css'),
            readText('src/entry-groups/style.css'),
            readText('styles/95-ui-liquid.css'),
            readText('styles/96-entry-groups-liquid.css'),
        ].join('\n\n');

        const { frameTree } = await browser.cdp('Page.getFrameTree');
        const html = `<!doctype html>
<html data-wbo-pill-shape="square" data-wbo-phone="1">
<head>
<meta charset="utf-8" />
<style>${cssBundle}</style>
</head>
<body class="wbo-phone-viewport">
  <!-- 1. R21-14 .weg-more-btn -->
  <div class="weg-modal wbo-ui-liquid" data-wbo-theme="light">
    <button type="button" class="weg-more-btn" id="test-weg-more">···</button>
    <span class="weg-entry-drag" id="test-weg-drag">⋮⋮</span>
    <details id="test-weg-details"><summary id="test-weg-summary">Group Details</summary><div>Body</div></details>
  </div>

  <!-- 2. R21-2 .wbo-dd-pill -->
  <div class="wbo-dd-inline-pills">
    <span class="wbo-dd-pill" id="test-dd-pill">Worldbook A</span>
  </div>

  <!-- 3. R21-5 emphasis pill contrast in light liquid modal -->
  <div class="wbo-modal wbo-ui-liquid wbo-theme-light" data-wbo-palette="sky" data-wbo-phone="1" id="test-liquid-modal">
    <div class="wbo-cmb-pill-rows">
      <button type="button" class="wbo-pill is-emphasis" id="test-emphasis-pill">主操作</button>
      <button type="button" class="wbo-pill" id="test-normal-pill">普通按钮</button>
    </div>
    <span class="wbo-acc-drag-handle" data-acc-drag-handle="1" id="test-acc-drag">⋮⋮</span>
    <details id="test-wbo-details"><summary id="test-wbo-summary">Section</summary><div>Content</div></details>
  </div>

  <!-- 4. R21-25 directory / title font-size parity -->
  <div class="wbo-dd-dir-row" id="test-dir-row"><span class="wbo-dd-dir-name" id="test-dir-name">分组名</span></div>
  <div class="select2-dropdown" data-wbo-instance-role="global"><ul class="select2-results__options"><li class="select2-results__option"><span class="wbo-s2-title" id="test-s2-title">书目名</span></li></ul></div>
  <div class="wbo-mp-popover"><div class="wbo-mp-row-title" id="test-mp-title">移动端书目名</div></div>

  <!-- 5. R21-11 portal menu click-through simulation -->
  <div id="test-mgr-flyout" class="wbo-mgr-flyout">
    <div id="test-underlying-row">Underlying Row</div>
  </div>
  <div id="wbo-mgr-tools-menu" class="wbo-mgr-tools-menu is-floating-portal">
    <button type="button" id="test-portal-item">Portal Action</button>
  </div>
</body>
</html>`;

        await browser.cdp('Page.setDocumentContent', {
            frameId: frameTree.frame.id,
            html,
        });

        // Verify all computed metrics inside real Chromium
        const res = await browser.evalJs(`(() => {
            const gcs = (el) => getComputedStyle(el);

            // 1. R21-14 .weg-more-btn no overflow
            const moreBtn = document.getElementById('test-weg-more');
            const moreMetrics = {
                scrollWidth: moreBtn.scrollWidth,
                clientWidth: moreBtn.clientWidth,
                overflow: gcs(moreBtn).overflow,
            };

            // 2. R21-2 pill radius linkage
            const pill = document.getElementById('test-dd-pill');
            document.documentElement.dataset.wboPillShape = 'square';
            const squareRadius = gcs(pill).borderTopLeftRadius;
            document.documentElement.dataset.wboPillShape = 'pill';
            const pillRadius = gcs(pill).borderTopLeftRadius;

            // 3. R21-5 emphasis pill contrast
            const emp = document.getElementById('test-emphasis-pill');
            const norm = document.getElementById('test-normal-pill');
            const empBg = gcs(emp).backgroundColor;
            const empColor = gcs(emp).color;
            const normBg = gcs(norm).backgroundColor;

            // 4. R21-12 mobile drag handle visible
            const accDrag = document.getElementById('test-acc-drag');
            const wegDrag = document.getElementById('test-weg-drag');
            const accDragStyle = {
                display: gcs(accDrag).display,
                width: parseFloat(gcs(accDrag).width),
                touchAction: gcs(accDrag).touchAction,
            };
            const wegDragStyle = {
                display: gcs(wegDrag).display,
                width: parseFloat(gcs(wegDrag).width),
                touchAction: gcs(wegDrag).touchAction,
            };

            // 5. R21-13 no native triangle on <details><summary>
            const wboSum = gcs(document.getElementById('test-wbo-summary')).listStyleType;
            const wegSum = gcs(document.getElementById('test-weg-summary')).listStyleType;

            // 6. R21-25 font-size parity
            const fsDirRow = gcs(document.getElementById('test-dir-row')).fontSize;
            const fsDirName = gcs(document.getElementById('test-dir-name')).fontSize;
            const fsS2 = gcs(document.getElementById('test-s2-title')).fontSize;
            const fsMp = gcs(document.getElementById('test-mp-title')).fontSize;

            // 7. R21-11 portal submenu ownership check
            let flyoutClosed = false;
            let leakedToRow = false;
            const flyout = document.getElementById('test-mgr-flyout');
            const portalItem = document.getElementById('test-portal-item');
            const row = document.getElementById('test-underlying-row');
            row.addEventListener('click', () => { leakedToRow = true; });
            const onDocPointerDown = (e) => {
                const t = e.target;
                const insideFlyout = flyout.contains(t);
                const insidePortal = Boolean(t.closest?.('#wbo-mgr-tools-menu, .wbo-mgr-tools-menu.is-floating-portal'));
                if (!insideFlyout && !insidePortal) flyoutClosed = true;
            };
            document.addEventListener('pointerdown', onDocPointerDown, true);
            portalItem.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
            portalItem.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            document.removeEventListener('pointerdown', onDocPointerDown, true);

            return {
                moreMetrics,
                squareRadius,
                pillRadius,
                empBg,
                empColor,
                normBg,
                accDragStyle,
                wegDragStyle,
                wboSum,
                wegSum,
                fsDirRow,
                fsDirName,
                fsS2,
                fsMp,
                flyoutClosed,
                leakedToRow,
            };
        })()`);

        // Assertions
        assert.ok(
            res.moreMetrics.scrollWidth <= res.moreMetrics.clientWidth,
            `R21-14 .weg-more-btn overflow: scrollWidth=${res.moreMetrics.scrollWidth} > clientWidth=${res.moreMetrics.clientWidth}`,
        );
        assert.equal(res.squareRadius, '6px', `R21-2 square radius expected 6px, got ${res.squareRadius}`);
        assert.equal(res.pillRadius, '999px', `R21-2 pill radius expected 999px, got ${res.pillRadius}`);
        assert.notEqual(res.empBg, res.normBg, `R21-5 emphasis pill bg (${res.empBg}) should differ from normal pill bg (${res.normBg})`);
        assert.notEqual(res.empBg, 'rgba(255, 255, 255, 0.72)', 'R21-5 emphasis pill must not get light frosted white bg');
        assert.notEqual(res.accDragStyle.display, 'none', 'R21-12 .wbo-acc-drag-handle must be visible on mobile');
        assert.ok(res.accDragStyle.width > 0, `R21-12 .wbo-acc-drag-handle width=${res.accDragStyle.width}`);
        assert.equal(res.accDragStyle.touchAction, 'none', 'R21-12 .wbo-acc-drag-handle touch-action: none');
        assert.notEqual(res.wegDragStyle.display, 'none', 'R21-12 .weg-entry-drag must be visible on mobile');
        assert.ok(res.wegDragStyle.width > 0, `R21-12 .weg-entry-drag width=${res.wegDragStyle.width}`);
        assert.equal(res.wegDragStyle.touchAction, 'none', 'R21-12 .weg-entry-drag touch-action: none');
        assert.equal(res.wboSum, 'none', 'R21-13 .wbo-modal summary list-style-type must be none');
        assert.equal(res.wegSum, 'none', 'R21-13 .weg-modal summary list-style-type must be none');
        assert.equal(res.fsDirRow, '13px', 'R21-25 .wbo-dd-dir-row font-size');
        assert.equal(res.fsDirName, '13px', 'R21-25 .wbo-dd-dir-name font-size');
        assert.equal(res.fsS2, '13px', 'R21-25 .wbo-s2-title font-size');
        assert.equal(res.fsMp, '13px', 'R21-25 .wbo-mp-row-title font-size');
        assert.equal(res.flyoutClosed, false, 'R21-11 portal menu click must not close parent flyout');
        assert.equal(res.leakedToRow, false, 'R21-11 portal menu click must not leak to underlying row');

        console.log('[WBO Pack 3 Browser Audit] ALL PASS:', JSON.stringify(res));
    } finally {
        browser.close();
    }
}

run().catch((err) => {
    console.error('[WBO Pack 3 Browser Audit] FAIL:', err);
    process.exit(1);
});
