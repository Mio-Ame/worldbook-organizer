import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readLf = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

const BROWSER_CANDIDATES = [
    process.env.WBO_BROWSER_BIN,
    process.env.WBO_CHROMIUM,
    process.env.CHROMIUM_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
].filter(Boolean);

const BROWSER_BIN = process.env.WBO_SKIP_BROWSER === '1'
    ? null
    : BROWSER_CANDIDATES.find((candidate) => fs.existsSync(candidate)) || null;

async function launchCdpPage(bin) {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r23-w2a-pill-'));
    const proc = spawn(bin, [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });

    const port = await new Promise((resolve, reject) => {
        let stderr = '';
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for CDP port. stderr=${stderr}`)), 15000);
        proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
            const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
            if (m) {
                clearTimeout(timer);
                resolve(Number(m[1]));
            }
        });
        proc.on('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`Browser exited early (${code}): ${stderr}`));
        });
    });

    const pages = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/json/list`, (res) => {
            let body = '';
            res.on('data', (c) => { body += c; });
            res.on('end', () => resolve(JSON.parse(body)));
        }).on('error', reject);
    });
    const target = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
    if (!target) {
        proc.kill('SIGKILL');
        throw new Error('No CDP page target found');
    }

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', reject, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
            const { resolve, reject } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
        }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
    });
    await send('Page.enable');
    await send('Runtime.enable');

    return {
        send,
        async evalJs(expression) {
            const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (res.exceptionDetails) {
                throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'CDP eval error');
            }
            return res.result?.value;
        },
        async close() {
            try { ws.close(); } catch { /* ignore */ }
            try { proc.kill('SIGKILL'); } catch { /* ignore */ }
            await new Promise((r) => setTimeout(r, 150));
            try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
        },
    };
}

const CSS_BUNDLE = [
    'styles/10-base-window.css',
    'styles/20-manager-lists.css',
    'styles/30-dropdown-select2.css',
    'styles/31-editor-dropdown.css',
    'styles/40-organize-ai.css',
    'styles/50-entry-browser.css',
    'styles/60-responsive-media.css',
    'styles/70-accordion-editor.css',
    'styles/80-quick-hub-picker.css',
    'styles/95-ui-liquid.css',
].map(readLf).join('\n');

const HOSTILE_HOST_AND_THIRD_PARTY_CSS = `
    body { font-family: system-ui, sans-serif; color: #eee; background: #181a1f; }
    button { border-radius: 2px; border: 2px solid #f00; background: #333; color: #ff0; }
    input[type="checkbox"] { filter: drop-shadow(0 0 6px #ff00aa); -webkit-filter: drop-shadow(0 0 6px #ff00aa); }
    input[type="checkbox"]:checked { filter: drop-shadow(0 0 10px #00ffff) !important; -webkit-filter: drop-shadow(0 0 10px #00ffff) !important; }
    input[type="checkbox"]:disabled { filter: drop-shadow(0 0 5px #ff9900) !important; }
    /* Third-party owned outer shell & option rows: WBO pill-shape must NOT force their border-radius */
    .gr-container-enhanced { border-radius: 14px; background: #222; padding: 8px; }
    .gr-container-enhanced .gr-option { border-radius: 4px; padding: 6px; }
`;

function buildFixtureHtml(themeClass, uiClass) {
    return `<!doctype html>
<html data-wbo-pill-shape="square">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>${HOSTILE_HOST_AND_THIRD_PARTY_CSS}\n${CSS_BUNDLE}</style>
</head>
<body class="${themeClass === 'wbo-theme-dark' ? 'dark-mode' : ''}">

<!-- Entry 1: Global Select2 dropdown -->
<div class="select2-dropdown" id="entry-global">
  <div class="wbo-dd-filter-bar wbo-global-dd-bar">
    <button type="button" class="wbo-dd-pill is-pinned-all is-active" id="pill-global-all">全部</button>
    <div class="wbo-dd-pill-scroll">
      <button type="button" class="wbo-dd-pill" id="pill-global-group">分组一</button>
    </div>
  </div>
</div>

<!-- Entry 2: Desktop Editor Select2 dropdown -->
<div class="select2-dropdown" data-wbo-instance-role="editor" id="entry-desktop-editor">
  <div class="wbo-dd-filter-bar">
    <button type="button" class="wbo-dd-pill is-pinned-all is-active" id="pill-desktop-editor-all">全部</button>
    <div class="wbo-dd-pill-scroll">
      <button type="button" class="wbo-dd-pill" id="pill-desktop-editor-group">分组一</button>
    </div>
  </div>
</div>

<!-- Entry 3: Mobile Editor picker popover (R23-17 B01 target) -->
<div class="wbo-modal wbo-mp-popover ${themeClass}" data-wbo-editor-picker="1" id="entry-mobile-editor" style="position:relative;">
  <div class="wbo-mp-pills-row">
    <div class="wbo-pills-rail">
      <div class="wbo-pills" id="wbo-mp-pills">
        <button type="button" class="wbo-pill is-active" id="pill-mobile-editor-all">全部</button>
        <button type="button" class="wbo-pill" id="pill-mobile-editor-group">分组一</button>
      </div>
      <button type="button" class="wbo-pill-expand-btn" id="pill-mobile-editor-expand">▾</button>
    </div>
  </div>
</div>

<!-- Entry 4: Multi selector & binding enhanced filter bar -->
<div id="WIMultiSelector">
  <div data-wbo-popover-role="global" id="entry-multi">
    <div class="wbo-dd-filter-bar wbo-pop-filter-bar">
      <button type="button" class="wbo-dd-pill is-pinned-all is-active" id="pill-multi-all">全部</button>
      <div class="wbo-dd-pill-scroll">
        <button type="button" class="wbo-dd-pill" id="pill-multi-group">分组一</button>
      </div>
    </div>
  </div>
</div>
<div class="select2-dropdown" id="entry-multi-bind">
  <div class="wbo-dd-filter-bar wbo-bind-dd-bar">
    <button type="button" class="wbo-dd-pill" id="pill-multi-bind-group">分组一</button>
  </div>
</div>

<!-- Entry 5: Third-party enhanced popover (GR) — plugin-owned pills vs third-party owned shell/option -->
<div class="gr-container-enhanced" data-wbo-enhanced-style="1" id="gr-outer-shell">
  <div class="wbo-dd-filter-bar wbo-foreign-dd-bar">
    <button type="button" class="wbo-dd-pill is-pinned-all is-active" id="pill-gr-all">全部</button>
    <div class="wbo-dd-pill-scroll">
      <button type="button" class="wbo-dd-pill" id="pill-gr-group">分组一</button>
    </div>
  </div>
  <div class="gr-option" id="gr-third-party-option">第三方条目</div>
</div>

<!-- R23-22 Switch anti-glow under hostile ST checkbox drop-shadow -->
<div class="wbo-modal wbo-manager-modal ${themeClass} ${uiClass}" data-wbo-palette="default" style="position:relative;">
  <label class="wbo-switch-line"><span>关</span><input type="checkbox" class="wbo-switch-input" id="sw-off" /></label>
  <label class="wbo-switch-line"><span>开</span><input type="checkbox" class="wbo-switch-input" id="sw-on" checked /></label>
  <label class="wbo-switch-line"><span>禁</span><input type="checkbox" class="wbo-switch-input" id="sw-dis" disabled /></label>
</div>

</body>
</html>`;
}

test('R23-17 (B01) & R23-22: 5 dropdown pill entries live square<->pill switching + switch filter:none without disturbing box-shadow', {
    skip: !BROWSER_BIN && 'Chrome/Edge/Chromium binary not available',
}, async () => {
    const page = await launchCdpPage(BROWSER_BIN);
    try {
        const scenarios = [
            { name: 'mobile-dark-classic', theme: 'wbo-theme-dark', ui: '', w: 390, h: 844, mobile: true },
            { name: 'mobile-light-liquid', theme: 'wbo-theme-light', ui: 'wbo-ui-liquid', w: 390, h: 844, mobile: true },
            { name: 'desktop-dark-liquid', theme: 'wbo-theme-dark', ui: 'wbo-ui-liquid', w: 1280, h: 860, mobile: false },
            { name: 'desktop-light-classic', theme: 'wbo-theme-light', ui: '', w: 1280, h: 860, mobile: false },
        ];

        const pillIds = [
            'pill-global-all',
            'pill-global-group',
            'pill-desktop-editor-all',
            'pill-desktop-editor-group',
            'pill-mobile-editor-all',
            'pill-mobile-editor-group',
            'pill-mobile-editor-expand',
            'pill-multi-all',
            'pill-multi-group',
            'pill-multi-bind-group',
            'pill-gr-all',
            'pill-gr-group',
        ];

        for (const sc of scenarios) {
            await page.send('Emulation.setDeviceMetricsOverride', {
                width: sc.w, height: sc.h, deviceScaleFactor: sc.mobile ? 2 : 1, mobile: sc.mobile,
            });
            const { frameTree } = await page.send('Page.getFrameTree');
            await page.send('Page.setDocumentContent', {
                frameId: frameTree.frame.id,
                html: buildFixtureHtml(sc.theme, sc.ui),
            });

            const res = await page.evalJs(`(() => {
                const ids = ${JSON.stringify(pillIds)};
                const readRadii = () => Object.fromEntries(ids.map((id) => [id, getComputedStyle(document.getElementById(id)).borderRadius]));
                const readThirdParty = () => ({
                    shell: getComputedStyle(document.getElementById('gr-outer-shell')).borderRadius,
                    option: getComputedStyle(document.getElementById('gr-third-party-option')).borderRadius,
                });

                // Initial square mode
                document.documentElement.dataset.wboPillShape = 'square';
                const squareRadii = readRadii();
                const squareThirdParty = readThirdParty();

                // Live switch to pill mode
                document.documentElement.dataset.wboPillShape = 'pill';
                const pillRadii = readRadii();
                const pillThirdParty = readThirdParty();

                // Live switch back to square mode
                document.documentElement.dataset.wboPillShape = 'square';
                const backSquareRadii = readRadii();

                // R23-22 switch computed filter & box-shadow
                const switches = ['sw-off', 'sw-on', 'sw-dis'].map((id) => {
                    const cs = getComputedStyle(document.getElementById(id));
                    return { id, filter: cs.filter, boxShadow: cs.boxShadow };
                });

                return { squareRadii, pillRadii, backSquareRadii, squareThirdParty, pillThirdParty, switches };
            })()`);

            for (const id of pillIds) {
                assert.equal(res.squareRadii[id], '6px', `${sc.name}: ${id} expected 6px in square mode`);
                assert.equal(res.pillRadii[id], '999px', `${sc.name}: ${id} expected 999px in pill mode`);
                assert.equal(res.backSquareRadii[id], '6px', `${sc.name}: ${id} expected 6px after toggling back to square`);
            }

            // Third-party owned outer shell & option rows must remain untouched across pill-shape toggles
            assert.equal(res.squareThirdParty.shell, '14px', `${sc.name}: GR outer shell must keep third-party radius`);
            assert.equal(res.pillThirdParty.shell, '14px', `${sc.name}: GR outer shell must not be forced in pill mode`);
            assert.equal(res.squareThirdParty.option, '4px', `${sc.name}: GR option row must keep third-party radius`);
            assert.equal(res.pillThirdParty.option, '4px', `${sc.name}: GR option row must not be forced in pill mode`);

            // R23-22: switch filter: none + preserved normal inset box-shadow
            for (const sw of res.switches) {
                assert.equal(sw.filter, 'none', `${sc.name}: ${sw.id} must neutralize host checkbox filter glow`);
                assert.notEqual(sw.boxShadow, 'none', `${sc.name}: ${sw.id} must preserve normal track box-shadow`);
                assert.match(sw.boxShadow, /inset/, `${sc.name}: ${sw.id} track box-shadow should remain inset`);
            }
        }
    } finally {
        await page.close();
    }
});
