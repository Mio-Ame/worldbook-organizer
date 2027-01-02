import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { installMockNativeFilterDom } from './core-prelude.mjs';
import {
    applyPanelFontToElement,
    applyThemeClass,
    bindPanelCallbacks,
    detectHostThemeClass,
} from '../src/panel-window.js';
import { detectHostColorScheme } from '../src/entry-groups/host.js';
import { luminance, opaqueShellPaint } from '../src/native-filter/bar-mount.js';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/core/settings.js';
import { auditWboRedlines } from '../scripts/audit-wbo-redlines.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readLf = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

function findBrowserBin() {
    const candidates = [
        process.env.WBO_CHROME_PATH,
        process.env.CHROME_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        '/usr/bin/chromium',
        '/usr/bin/google-chrome',
    ].filter(Boolean);
    return candidates.find((bin) => fs.existsSync(bin)) || null;
}

function startStaticServer() {
    const mime = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8' };
    const server = http.createServer((req, res) => {
        const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
        if (urlPath === '/__fixture__') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/styles/10-base-window.css"></head><body></body></html>`);
            return;
        }
        const safeRel = urlPath.replace(/^\/+/, '');
        if (!/^(?:index\.js|style\.css|(?:src|styles)\/[\w./-]+\.(?:js|css))$/.test(safeRel)) {
            res.writeHead(404);
            res.end('Not found');
            return;
        }
        const full = path.join(ROOT, safeRel);
        if (!fs.existsSync(full)) {
            res.writeHead(404);
            res.end('Not found');
            return;
        }
        const ext = path.extname(full);
        res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(fs.readFileSync(full));
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
        });
    });
}

async function waitForWsUrl(port, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/json/list`);
            const targets = await res.json();
            const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
            if (page) return page.webSocketDebuggerUrl;
        } catch { /* retry */ }
        await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error('Timed out waiting for Chromium CDP endpoint');
}

async function withChromiumPage(fn) {
    const bin = findBrowserBin();
    assert.ok(bin, 'Chromium/Edge binary must be available for Layer 2 verification');
    const { server, baseUrl } = await startStaticServer();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r24-w0hot-'));
    const debugPort = 21000 + Math.floor(Math.random() * 15000);
    const proc = spawn(bin, [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${userDataDir}`,
        `${baseUrl}/__fixture__`,
    ], { stdio: 'ignore' });

    let ws = null;
    try {
        const wsUrl = await waitForWsUrl(debugPort);
        ws = new WebSocket(wsUrl);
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
                if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                else resolve(msg.result);
            }
        });
        const send = (method, params = {}) => new Promise((resolve, reject) => {
            const id = ++seq;
            pending.set(id, { resolve, reject });
            ws.send(JSON.stringify({ id, method, params }));
        });
        const evalAsync = async (expr) => {
            const out = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
            if (out.exceptionDetails) {
                throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text || 'CDP eval error');
            }
            return out.result?.value;
        };
        await send('Page.enable');
        await send('Runtime.enable');
        // Wait for fixture stylesheet to load.
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
            const ready = await evalAsync(`Boolean(document.styleSheets.length > 0 && document.readyState === 'complete')`);
            if (ready) break;
            await new Promise((r) => setTimeout(r, 80));
        }
        return await fn({ send, evalAsync, baseUrl });
    } finally {
        try { ws?.close(); } catch { /* ignore */ }
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
        await new Promise((r) => setTimeout(r, 150));
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
        await new Promise((resolve) => server.close(resolve));
    }
}

test('R24-36 unit: explicit dark glass host with light tint & dark token resolves dark, transparent host falls back', (t) => {
    const dom = installMockNativeFilterDom();
    t.after(() => {
        dom.restore();
    });

    const host = dom.doc.createElement('div');
    host.id = 'WorldInfo';
    dom.doc.body.appendChild(host);
    globalThis.getComputedStyle = (el) => el.style;

    for (const node of [dom.doc.documentElement, dom.doc.body]) {
        node.style.backgroundColor = 'rgba(0, 0, 0, 0)';
        node.style.color = 'rgb(34, 34, 34)';
        node.style.setProperty('--SmartThemeBlurTintColor', 'rgba(255, 255, 255, 0.9)');
        node.style.setProperty('--SmartThemeBodyColor', 'rgb(34, 34, 34)');
    }
    // 1. Explicit dark translucent drawer + white computed text over stale light tint & dark body token
    host.style.backgroundColor = 'rgba(18, 18, 23, 0.18)';
    host.style.color = 'rgba(255, 255, 255, 0.984)';
    host.style.setProperty('--SmartThemeBlurTintColor', 'rgba(255, 255, 255, 0.9)');
    host.style.setProperty('--SmartThemeBodyColor', 'rgb(34, 34, 34)');

    assert.equal(detectHostThemeClass(), 'wbo-theme-dark');
    assert.equal(detectHostColorScheme(), 'dark');
    assert.ok(luminance(opaqueShellPaint([18, 18, 23, 0.18], host.style)) < 0.179);

    // 2. Opaque light tint with explicit dark translucent drawer + white ink still stays dark
    host.style.setProperty('--SmartThemeBlurTintColor', 'rgba(250, 248, 244, 1)');
    dom.doc.documentElement.style.setProperty('--SmartThemeBlurTintColor', 'rgba(250, 248, 244, 1)');
    assert.equal(detectHostThemeClass(), 'wbo-theme-dark');
    assert.equal(detectHostColorScheme(), 'dark');
    assert.ok(luminance(opaqueShellPaint([18, 18, 23, 0.18], host.style)) < 0.179);

    // 3. Transparent host drawer falls back to --SmartThemeBlurTintColor
    host.style.backgroundColor = 'rgba(0, 0, 0, 0)';
    host.style.color = 'rgb(34, 34, 34)';
    assert.equal(detectHostThemeClass(), 'wbo-theme-light');
    assert.equal(detectHostColorScheme(), 'light');

    // 4. Transparent host with empty computed color falls back to --SmartThemeBodyColor
    host.style.setProperty('--SmartThemeBlurTintColor', 'rgba(255, 255, 255, 0.08)');
    dom.doc.documentElement.style.setProperty('--SmartThemeBlurTintColor', 'rgba(255, 255, 255, 0.08)');
    dom.doc.body.style.setProperty('--SmartThemeBlurTintColor', 'rgba(255, 255, 255, 0.08)');
    host.style.color = '';
    host.style.setProperty('--SmartThemeBodyColor', '#f4f4f4');
    assert.equal(detectHostThemeClass(), 'wbo-theme-dark');
    assert.equal(detectHostColorScheme(), 'dark');
});

test('R24-39 unit: missing mainPanelFont fallback and appearance reset align with DEFAULT_SETTINGS.mainPanelFont (system)', (t) => {
    assert.equal(DEFAULT_SETTINGS.mainPanelFont, 'system');
    assert.equal(normalizeSettings({}).mainPanelFont, 'system');

    const dom = installMockNativeFilterDom();
    t.after(() => {
        bindPanelCallbacks(null);
        dom.restore();
    });

    const settings = { themeMode: 'dark', themePalette: 'classic', uiStyle: 'classic' };
    bindPanelCallbacks({ getState: () => ({ settings }) });

    const modal = dom.doc.createElement('div');
    modal.className = 'wbo-modal wbo-manager-modal';
    dom.doc.body.appendChild(modal);
    applyThemeClass(modal);
    assert.equal(modal.dataset.wboMainPanelFont, 'system');
    assert.match(modal.style.getPropertyValue('--wbo-panel-font'), /system-ui/);

    const favPopover = dom.doc.createElement('div');
    favPopover.className = 'wbo-acc-fav-popover wbo-theme-scope';
    dom.doc.body.appendChild(favPopover);
    applyPanelFontToElement(favPopover);
    assert.equal(favPopover.dataset.wboMainPanelFont, 'system');
    assert.match(favPopover.style.getPropertyValue('--wbo-panel-font'), /system-ui/);

    // Explicit 'follow' remains available when user chooses it.
    settings.mainPanelFont = 'follow';
    applyPanelFontToElement(modal);
    assert.equal(modal.dataset.wboMainPanelFont, 'follow');

    // Static guard on panel-settings.js fallback & reset alignment.
    const settingsJs = readLf('src/panel-settings.js');
    assert.match(settingsJs, /const syncMainPanelFont = \(value = _callbacks\?\.getState\?\.\(\)\?\.settings\?\.mainPanelFont \|\| settings\.mainPanelFont \|\| 'system'\)/);
    assert.match(settingsJs, /const fontVal = \['follow', 'system', 'sans', 'serif'\]\.includes\(cur\.mainPanelFont\) \? cur\.mainPanelFont : 'system';/);
    const resetBlock = settingsJs.match(/querySelector\('\[data-wbo-appearance-reset\]'\)\?\.addEventListener\('click',[\s\S]*?showToast\('success', '已恢复外观默认设置'\);/);
    assert.ok(resetBlock, 'appearance reset block must exist');
    assert.match(resetBlock[0], /cur\.mainPanelFont = 'system';/);
    assert.match(resetBlock[0], /fontValue: 'system'/);
    assert.doesNotMatch(resetBlock[0], /'follow'/);
});

test('R24 W0-hot-D redline & byte-cap monotonic guard (0 new !important, 0 new :has(, 10-base-window <= 217656B)', () => {
    const baseCss = readLf('styles/10-base-window.css');
    const bytes = Buffer.byteLength(baseCss, 'utf8');
    assert.ok(bytes <= 217656, `styles/10-base-window.css bytes ${bytes} exceeded cap 217656`);

    const audit = auditWboRedlines({ rootDir: ROOT });
    assert.equal(audit.ok, true, JSON.stringify(audit.errors));
    assert.ok(audit.nonProtectedImportantCount <= 4961, `!important regressed: ${audit.nonProtectedImportantCount} > 4961`);
    assert.ok(audit.nonProtectedHasRawCount <= 30, `:has( raw regressed: ${audit.nonProtectedHasRawCount} > 30`);
    assert.ok(audit.nonProtectedHasStrippedCount <= 28, `:has( stripped regressed: ${audit.nonProtectedHasStrippedCount} > 28`);
    assert.equal(audit.cssParenViolationCount, 0);
});

test('R24-36 + R24-39 Chromium live verification: real high-specificity :is() host theme, 4 font modes, protected boundaries & reset persistence', { timeout: 60000 }, async () => {
    await withChromiumPage(async ({ evalAsync }) => {
        // 1. Verify R24-36 in real Chromium with real CSSOM rules and actual modules.
        const themeResults = await evalAsync(`(async () => {
            const win = await import('/src/panel-window.js');
            const egHost = await import('/src/entry-groups/host.js');
            const bar = await import('/src/native-filter/bar-mount.js');

            const host = document.createElement('div');
            host.id = 'WorldInfo';
            host.className = 'drawer-content';
            document.body.append(host);

            const style = document.createElement('style');
            style.id = 'r24-theme-fixture';
            document.head.append(style);

            // Case A: Explicit dark translucent drawer (#1212172e) + white computed ink (#fffffffb)
            //         while :root carries stale light --SmartThemeBlurTintColor & dark --SmartThemeBodyColor.
            style.textContent = \`
                :root {
                    --SmartThemeBlurTintColor: rgba(255, 255, 255, 0.9);
                    --SmartThemeBodyColor: #333333;
                }
                html, body { background: transparent !important; color: #333333 !important; }
                #WorldInfo, .drawer-content {
                    background-color: #1212172e !important;
                    color: #fffffffb !important;
                }
            \`;
            const darkGlass = {
                themeClass: win.detectHostThemeClass(),
                scheme: egHost.detectHostColorScheme(),
                shellLum: bar.luminance(bar.opaqueShellPaint([18, 18, 23, 0.18], getComputedStyle(host))),
            };

            // Verify caching does not re-probe getComputedStyle when unchanged.
            const origGcs = window.getComputedStyle;
            let reads = 0;
            window.getComputedStyle = (...args) => { reads++; return origGcs(...args); };
            try {
                for (let i = 0; i < 20; i++) win.detectHostThemeClass();
            } finally {
                window.getComputedStyle = origGcs;
            }

            // Case B: Transparent host drawer falls back to light --SmartThemeBlurTintColor.
            style.textContent = \`
                :root {
                    --SmartThemeBlurTintColor: rgb(255, 253, 247);
                    --SmartThemeBodyColor: rgb(99, 66, 54);
                }
                html, body { background: transparent !important; color: rgb(99, 66, 54) !important; }
                #WorldInfo, .drawer-content {
                    background-color: transparent !important;
                    color: rgb(99, 66, 54) !important;
                }
            \`;
            const transparentLight = {
                themeClass: win.detectHostThemeClass(),
                scheme: egHost.detectHostColorScheme(),
            };

            // Case C: Switch back to dark translucent host via live CSSOM mutation (no class change).
            style.textContent = \`
                :root {
                    --SmartThemeBlurTintColor: rgba(250, 248, 244, 1);
                    --SmartThemeBodyColor: #222222;
                }
                html, body { background: transparent !important; color: #222222 !important; }
                #WorldInfo, .drawer-content {
                    background-color: #1212172e !important;
                    color: #fffffffb !important;
                }
            \`;
            const backToDark = {
                themeClass: win.detectHostThemeClass(),
                scheme: egHost.detectHostColorScheme(),
                shellLum: bar.luminance(bar.opaqueShellPaint([18, 18, 23, 0.18], getComputedStyle(host))),
            };

            return { darkGlass, reads, transparentLight, backToDark };
        })()`);

        assert.equal(themeResults.darkGlass.themeClass, 'wbo-theme-dark');
        assert.equal(themeResults.darkGlass.scheme, 'dark');
        assert.ok(themeResults.darkGlass.shellLum < 0.179, JSON.stringify(themeResults.darkGlass));
        assert.equal(themeResults.reads, 0, 'cached host theme check must not re-invoke getComputedStyle');
        assert.equal(themeResults.transparentLight.themeClass, 'wbo-theme-light');
        assert.equal(themeResults.transparentLight.scheme, 'light');
        assert.equal(themeResults.backToDark.themeClass, 'wbo-theme-dark');
        assert.equal(themeResults.backToDark.scheme, 'dark');
        assert.ok(themeResults.backToDark.shellLum < 0.179, JSON.stringify(themeResults.backToDark));

        // 2. Verify R24-39 under REAL full high-specificity :is() host font rule (0,8,3) !important.
        const fontResults = await evalAsync(`(async () => {
            const win = await import('/src/panel-window.js');
            const hijackStyle = document.createElement('style');
            hijackStyle.id = 'r24-hijack-font';
            hijackStyle.textContent = \`
                body { font-family: "HostBodyFont", cursive; }
                /* Exact (0,8,3) !important specificity-inflated :is() host font rule */
                html body :is(body, p, span:not(.fa):not(.fa-solid):not(.fa-regular):not(.fa-brands):not(.fas):not(.far):not(.fab), div, a, li, td, th, label, button, input, select, textarea, h1, h2, h3, h4, h5, h6, strong, em, b, small, summary, legend, .drawer-content span:not(.fa):not(.fa-solid):not(.fa-regular):not(.fa-brands):not(.fas):not(.far):not(.fab)) {
                    font-family: "HostHijackScript", cursive !important;
                }
                #r24-test-root :is(.fa, .fa-solid, .fa-regular) { font-family: "FontAwesomeMock" !important; }
                #r24-test-root :is(code, pre, .is-mono, code *, pre *, .is-mono *) { font-family: "JetBrainsMonoMock", monospace !important; }
                #r24-test-root :is(svg, svg *) { font-family: "SvgGlyphMock" !important; }
                .select2-container, .select2-container * { font-family: "Select2HostMock"; }
                .wbo-mp-popover[data-wbo-palette="host"] { --wbo-picker-font: "PickerHostMock"; }
            \`;
            document.head.append(hijackStyle);

            document.body.id = 'r24-test-root';
            const drawer = document.getElementById('WorldInfo');
            const hostText = document.createElement('span');
            hostText.id = 'host-external-span';
            hostText.textContent = 'Host text';
            drawer.append(hostText);

            const hostSelect2 = document.createElement('div');
            hostSelect2.className = 'select2-container';
            hostSelect2.innerHTML = '<span id="host-select2-text" class="select2-selection__rendered">Native Select2</span>';
            drawer.append(hostSelect2);

            const modal = document.createElement('div');
            modal.className = 'wbo-modal wbo-manager-modal';
            modal.innerHTML = \`
                <h1 id="t-h1">H1</h1><h5 id="t-h5">H5</h5><h6 id="t-h6">H6</h6>
                <fieldset><legend id="t-legend">Legend</legend></fieldset>
                <table><thead><tr><th id="t-th">TH</th></tr></thead><tbody><tr><td id="t-td">TD</td></tr></tbody></table>
                <label id="t-label">Label</label>
                <button id="t-btn" type="button"><span id="t-span">Btn</span></button>
                <input id="t-input" value="in" />
                <select id="t-select"><option id="t-opt">Opt</option></select>
                <textarea id="t-ta">ta</textarea>
                <a id="t-a" href="#">Link</a><em id="t-em">Em</em><b id="t-b">Bold</b>
                <i id="t-fa-solid" class="fa-solid fa-star"></i>
                <span id="t-fa-span" class="fa fa-check"></span>
                <svg id="t-svg"><text id="t-svg-text">SVG</text></svg>
                <code id="t-code"><span id="t-code-span">code</span></code>
                <pre id="t-pre"><span id="t-pre-span">pre</span></pre>
                <div id="t-mono" class="is-mono"><span id="t-mono-span">mono</span></div>
            \`;
            document.body.append(modal);

            const favPop = document.createElement('div');
            favPop.className = 'wbo-acc-fav-popover wbo-theme-scope';
            favPop.innerHTML = '<div id="fav-title">Fav</div><button type="button"><span id="fav-btn-span">Add</span></button>';
            document.body.append(favPop);

            const stitchPortal = document.createElement('div');
            stitchPortal.className = 'wbo-stitch-portal-popover wbo-theme-scope';
            stitchPortal.innerHTML = '<span id="stitch-span">Stitch</span>';
            document.body.append(stitchPortal);

            const wegModal = document.createElement('div');
            wegModal.className = 'weg-modal';
            wegModal.innerHTML = '<span id="weg-span">EntryGroups</span>';
            document.body.append(wegModal);

            const wegMenu = document.createElement('div');
            wegMenu.className = 'weg-floating-menu';
            wegMenu.innerHTML = '<button id="weg-menu-btn" type="button">Menu</button>';
            document.body.append(wegMenu);

            const hostPicker = document.createElement('div');
            hostPicker.className = 'wbo-modal wbo-mp-popover';
            hostPicker.setAttribute('data-wbo-palette', 'host');
            hostPicker.innerHTML = '<span id="picker-span">Picker</span>';
            document.body.append(hostPicker);

            const surfaces = [modal, favPop, stitchPortal, wegModal, wegMenu];
            const controlledIds = [
                't-h1', 't-h5', 't-h6', 't-legend', 't-th', 't-td', 't-label',
                't-btn', 't-span', 't-input', 't-select', 't-opt', 't-ta',
                't-a', 't-em', 't-b', 'fav-title', 'fav-btn-span',
                'stitch-span', 'weg-span', 'weg-menu-btn',
            ];
            const modes = {};
            for (const mode of ['system', 'sans', 'serif', 'follow']) {
                for (const s of surfaces) win.applyPanelFontToElement(s, null, mode);
                hostPicker.dataset.wboMainPanelFont = mode;
                const snap = {
                    roots: surfaces.map((s) => getComputedStyle(s).fontFamily),
                    controlled: Object.fromEntries(controlledIds.map((id) => [id, getComputedStyle(document.getElementById(id)).fontFamily])),
                    faSolid: getComputedStyle(document.getElementById('t-fa-solid')).fontFamily,
                    faSpan: getComputedStyle(document.getElementById('t-fa-span')).fontFamily,
                    svgText: getComputedStyle(document.getElementById('t-svg-text')).fontFamily,
                    code: getComputedStyle(document.getElementById('t-code')).fontFamily,
                    codeSpan: getComputedStyle(document.getElementById('t-code-span')).fontFamily,
                    preSpan: getComputedStyle(document.getElementById('t-pre-span')).fontFamily,
                    mono: getComputedStyle(document.getElementById('t-mono')).fontFamily,
                    monoSpan: getComputedStyle(document.getElementById('t-mono-span')).fontFamily,
                    hostSpan: getComputedStyle(hostText).fontFamily,
                    hostSelect2: getComputedStyle(document.getElementById('host-select2-text')).fontFamily,
                    hostPickerRoot: getComputedStyle(hostPicker).fontFamily,
                };
                modes[mode] = snap;
            }
            return modes;
        })()`);

        const expectedToken = { system: /system-ui/, sans: /\bsans-serif\b/, serif: /\bserif\b/ };
        for (const mode of ['system', 'sans', 'serif']) {
            const m = fontResults[mode];
            for (const rootFont of m.roots) {
                assert.match(rootFont, expectedToken[mode], `${mode} root font: ${rootFont}`);
                assert.doesNotMatch(rootFont, /HostHijackScript/, `${mode} root hijacked: ${rootFont}`);
            }
            for (const [id, font] of Object.entries(m.controlled)) {
                assert.match(font, expectedToken[mode], `${mode} #${id} font: ${font}`);
                assert.doesNotMatch(font, /HostHijackScript/, `${mode} #${id} hijacked: ${font}`);
            }
            // Protected boundaries must remain completely untouched
            assert.match(m.faSolid, /FontAwesomeMock/, `${mode} fa-solid protected`);
            assert.match(m.faSpan, /FontAwesomeMock/, `${mode} fa span protected`);
            assert.match(m.svgText, /SvgGlyphMock/, `${mode} svg text protected`);
            assert.match(m.code, /JetBrainsMonoMock|monospace/, `${mode} code protected`);
            assert.match(m.codeSpan, /JetBrainsMonoMock|monospace/, `${mode} code span protected`);
            assert.match(m.preSpan, /JetBrainsMonoMock|monospace/, `${mode} pre span protected`);
            assert.match(m.mono, /JetBrainsMonoMock|monospace/, `${mode} .is-mono protected`);
            assert.match(m.monoSpan, /JetBrainsMonoMock|monospace/, `${mode} .is-mono span protected`);
            assert.match(m.hostSpan, /HostHijackScript/, `${mode} external host span untouched`);
            assert.doesNotMatch(m.hostSelect2, /system-ui/, `${mode} native Select2 untouched`);
            assert.doesNotMatch(m.hostPickerRoot, expectedToken[mode], `${mode} host-palette mobile picker is not forced to panel font`);
            assert.match(m.hostPickerRoot, /HostHijackScript|PickerHostMock/, `${mode} host-palette mobile picker follows host font`);
        }

        // 'follow' mode must NOT force system/sans/serif; it yields to the host theme.
        const follow = fontResults.follow;
        assert.match(follow.controlled['t-span'], /HostHijackScript/, `follow mode respects host theme: ${follow.controlled['t-span']}`);
        assert.match(follow.controlled['t-h5'], /HostHijackScript/, `follow mode h5 respects host theme: ${follow.controlled['t-h5']}`);

        // 3. Verify clicking "恢复外观默认设置" resets mainPanelFont from 'follow' -> 'system' and persists across modal reopen.
        const resetResult = await evalAsync(`(async () => {
            const win = await import('/src/panel-window.js');
            const settingsMod = await import('/src/panel-settings.js');
            const state = {
                settings: {
                    themeMode: 'auto',
                    themePalette: 'classic',
                    uiStyle: 'classic',
                    mainPanelFont: 'follow',
                    groups: [],
                    assignments: {},
                    globalHiddenGroupIds: [],
                    editorHiddenGroupIds: [],
                },
                books: [],
                classification: { sections: [] },
            };
            win.bindPanelCallbacks({
                getState: () => state,
                onMutation: async () => {},
            });
            const mgr = document.querySelector('.wbo-manager-modal');
            win.applyThemeClass(mgr);
            const beforeReset = {
                setting: state.settings.mainPanelFont,
                dataset: mgr.dataset.wboMainPanelFont,
                spanFont: getComputedStyle(document.getElementById('t-span')).fontFamily,
            };
            settingsMod.openSettingsModal();
            const settingsModal = document.querySelector('.wbo-settings-font-surface');
            const resetBtn = settingsModal?.querySelector('[data-wbo-appearance-reset]');
            resetBtn?.click();
            // Flush microtask/rAF appearance batch scheduler
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))));
            const activeChip = settingsModal?.querySelector('[data-main-panel-font].is-active')?.getAttribute('data-main-panel-font');
            const afterReset = {
                setting: state.settings.mainPanelFont,
                activeChip,
                dataset: mgr.dataset.wboMainPanelFont,
                spanFont: getComputedStyle(document.getElementById('t-span')).fontFamily,
            };
            // Close settings and simulate reopening a fresh modal
            settingsModal?.querySelector('.wbo-modal-close')?.click();
            const reopened = document.createElement('div');
            reopened.className = 'wbo-modal wbo-manager-modal';
            reopened.innerHTML = '<span id="reopened-span">Reopened</span>';
            document.body.append(reopened);
            win.applyThemeClass(reopened);
            const afterReopen = {
                dataset: reopened.dataset.wboMainPanelFont,
                spanFont: getComputedStyle(document.getElementById('reopened-span')).fontFamily,
            };
            reopened.remove();
            return { beforeReset, afterReset, afterReopen };
        })()`);

        assert.equal(resetResult.beforeReset.setting, 'follow');
        assert.equal(resetResult.beforeReset.dataset, 'follow');
        assert.match(resetResult.beforeReset.spanFont, /HostHijackScript/);

        assert.equal(resetResult.afterReset.setting, 'system');
        assert.equal(resetResult.afterReset.activeChip, 'system');
        assert.equal(resetResult.afterReset.dataset, 'system');
        assert.match(resetResult.afterReset.spanFont, /system-ui/);
        assert.doesNotMatch(resetResult.afterReset.spanFont, /HostHijackScript/);

        assert.equal(resetResult.afterReopen.dataset, 'system');
        assert.match(resetResult.afterReopen.spanFont, /system-ui/);
        assert.doesNotMatch(resetResult.afterReopen.spanFont, /HostHijackScript/);
    });
});
