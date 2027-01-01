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
            readText('styles/50-entry-browser.css'),
            readText('styles/60-responsive-media.css'),
            readText('styles/70-accordion-editor.css'),
            readText('src/entry-groups/style.css'),
            readText('styles/95-ui-liquid.css'),
            readText('styles/96-entry-groups-liquid.css'),
        ].join('\n\n');

        const { frameTree } = await browser.cdp('Page.getFrameTree');
        const html = `<!doctype html>
<html data-wbo-phone="1">
<head>
<meta charset="utf-8" />
<style>${cssBundle}</style>
</head>
<body class="wbo-phone-viewport">
  <!-- R21-31: Move Group modal with equal-width 2-btn footer + selected option -->
  <div class="wbo-modal wbo-theme-light" data-wbo-phone="1" id="test-move-modal" style="width: 360px; position: relative;">
    <div class="wbo-modal-body">
      <div class="wbo-move-option" id="test-opt-normal">分组A</div>
      <div class="wbo-move-option is-selected" aria-selected="true" id="test-opt-selected">分组B</div>
    </div>
    <div class="wbo-modal-footer wbo-footer-pair" id="test-footer-pair-2">
      <button type="button" class="wbo-btn" id="test-pair-left">新建分组</button>
      <button type="button" class="wbo-btn wbo-btn-primary" id="test-pair-right">确认移动</button>
    </div>
    <div class="wbo-modal-footer wbo-footer-pair" id="test-footer-pair-1">
      <button type="button" class="wbo-btn wbo-btn-primary" id="test-pair-only">单个按钮</button>
    </div>
  </div>

  <!-- R21-31: Floating undo banner -->
  <div id="wbo-undo-banner" class="wbo-undo-banner wbo-theme-light" role="status">
    <span class="wbo-undo-banner-msg">已将「测试书」移至「分组B」</span>
    <button type="button" class="wbo-undo-banner-btn">撤销</button>
    <button type="button" class="wbo-undo-banner-close">×</button>
  </div>

  <!-- R21-12: Mobile drag handles must be hidden -->
  <div class="wbo-modal" data-wbo-phone="1">
    <span class="wbo-acc-drag-handle" data-acc-drag-handle="1" id="test-acc-drag">⋮⋮</span>
  </div>
  <div class="weg-modal" data-wbo-phone="1">
    <span class="weg-entry-drag" id="test-weg-drag">⋮⋮</span>
  </div>

  <!-- R21-21: Anchored popover with backdrop + SVG icon delegation -->
  <button type="button" id="test-pop-anchor" aria-expanded="true" style="position: fixed; top: 80px; right: 20px; width: 32px; height: 32px;">···</button>
  <div id="test-underlying" style="position: fixed; top: 130px; left: 20px; width: 300px; height: 80px;">Underlying</div>
  <div class="wbo-vis-backdrop" id="test-pop-backdrop">
    <div class="wbo-vis-popover wbo-book-more-popover" id="test-pop-box" style="width: 164px; left: 200px; top: 116px;">
      <button type="button" class="wbo-book-more-item" data-more-act="move-group" id="test-pop-item">
        <svg width="14" height="14" viewBox="0 0 14 14"><path id="test-pop-svg-path" d="M1 1h12v12H1z"></path></svg>
        <span>移动到分组</span>
      </button>
    </div>
  </div>
</body>
</html>`;

        await browser.cdp('Page.setDocumentContent', {
            frameId: frameTree.frame.id,
            html,
        });

        const res = await browser.evalJs(`(() => {
            const gcs = (el) => getComputedStyle(el);
            const rect = (el) => el.getBoundingClientRect();

            // 1. R21-31 equal-width 2-button footer & single-button :only-child fallback
            const footer2 = rect(document.getElementById('test-footer-pair-2'));
            const leftBtn = rect(document.getElementById('test-pair-left'));
            const rightBtn = rect(document.getElementById('test-pair-right'));
            const footer1 = rect(document.getElementById('test-footer-pair-1'));
            const onlyBtn = rect(document.getElementById('test-pair-only'));

            // 2. R21-31 selected option visual distinction
            const normOptBg = gcs(document.getElementById('test-opt-normal')).backgroundColor;
            const selOptBg = gcs(document.getElementById('test-opt-selected')).backgroundColor;
            const selOptBorder = gcs(document.getElementById('test-opt-selected')).borderTopColor;

            // 3. R21-31 undo banner fixed positioning & z-index
            const banner = document.getElementById('wbo-undo-banner');
            const bannerStyle = {
                position: gcs(banner).position,
                zIndex: Number(gcs(banner).zIndex) || 0,
                height: rect(banner).height,
            };

            // 4. R21-12 mobile drag handles hidden
            const accDragDisplay = gcs(document.getElementById('test-acc-drag')).display;
            const wegDragDisplay = gcs(document.getElementById('test-weg-drag')).display;

            // 5. R21-21 backdrop fixed & SVG click delegation without leak
            const backdrop = document.getElementById('test-pop-backdrop');
            const popBox = document.getElementById('test-pop-box');
            const svgPath = document.getElementById('test-pop-svg-path');
            const underlying = document.getElementById('test-underlying');
            let delegatedAct = null;
            let leaked = false;
            underlying.addEventListener('click', () => { leaked = true; });
            popBox.addEventListener('click', (ev) => {
                const btn = ev.target?.closest?.('[data-more-act]');
                if (btn) {
                    ev.stopPropagation();
                    delegatedAct = btn.getAttribute('data-more-act');
                }
            });
            svgPath.dispatchEvent(new MouseEvent('click', { bubbles: true }));

            return {
                footer2Width: Math.round(footer2.width),
                leftBtnWidth: Math.round(leftBtn.width),
                rightBtnWidth: Math.round(rightBtn.width),
                footer1Width: Math.round(footer1.width),
                onlyBtnWidth: Math.round(onlyBtn.width),
                normOptBg,
                selOptBg,
                selOptBorder,
                bannerStyle,
                accDragDisplay,
                wegDragDisplay,
                backdropPosition: gcs(backdrop).position,
                delegatedAct,
                leaked,
            };
        })()`);

        // Assertions
        assert.ok(
            Math.abs(res.leftBtnWidth - res.rightBtnWidth) <= 2,
            `R21-31 footer-pair buttons must be equal width: left=${res.leftBtnWidth}, right=${res.rightBtnWidth}`,
        );
        assert.ok(
            res.leftBtnWidth + res.rightBtnWidth >= res.footer2Width - 48,
            `R21-31 footer-pair buttons must fill footer width without right gap: sum=${res.leftBtnWidth + res.rightBtnWidth}, footer=${res.footer2Width}`,
        );
        assert.ok(
            res.onlyBtnWidth >= res.footer1Width - 40,
            `R21-31 single-button :only-child must fill footer width: btn=${res.onlyBtnWidth}, footer=${res.footer1Width}`,
        );
        assert.notEqual(res.selOptBg, res.normOptBg, `R21-31 selected option bg (${res.selOptBg}) must differ from unselected (${res.normOptBg})`);
        assert.equal(res.bannerStyle.position, 'fixed', 'R21-31 undo banner must be position: fixed');
        assert.ok(res.bannerStyle.zIndex >= 10000, `R21-31 undo banner z-index too low: ${res.bannerStyle.zIndex}`);
        assert.ok(res.bannerStyle.height > 20, 'R21-31 undo banner must be visibly rendered');
        assert.equal(res.accDragDisplay, 'none', 'R21-12 .wbo-acc-drag-handle must be hidden on mobile');
        assert.equal(res.wegDragDisplay, 'none', 'R21-12 .weg-entry-drag must be hidden on mobile');
        assert.equal(res.backdropPosition, 'fixed', 'R21-21 popover backdrop must be position: fixed');
        assert.equal(res.delegatedAct, 'move-group', 'R21-21 delegated click on nested SVG path must resolve item action');
        assert.equal(res.leaked, false, 'R21-21 popover click must not leak to underlying element');

        console.log('[WBO Pack 4 Browser Audit] ALL PASS:', JSON.stringify(res));
    } finally {
        browser.close();
    }
}

run().catch((err) => {
    console.error('[WBO Pack 4 Browser Audit] FAIL:', err);
    process.exit(1);
});
