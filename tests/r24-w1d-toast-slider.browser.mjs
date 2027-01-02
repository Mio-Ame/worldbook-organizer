import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function findBrowserBin() {
    const candidates = [
        process.env.CHROMIUM_PATH,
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
            res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/style.css">
<link rel="stylesheet" href="/styles/95-ui-liquid.css">
</head><body></body></html>`);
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
            resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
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
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r24-w1d-ts-'));
    const debugPort = 22000 + Math.floor(Math.random() * 14000);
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
        ws.addEventListener('message', (evt) => {
            const msg = JSON.parse(String(evt.data));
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
        const evaluate = async (expression) => {
            const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
            if (res.exceptionDetails) {
                throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed');
            }
            return res.result?.value;
        };
        await send('Page.enable');
        await send('Runtime.enable');
        await evaluate(`new Promise((r) => document.readyState === 'complete' ? r() : window.addEventListener('load', r, { once: true }))`);
        return await fn({ send, evaluate, baseUrl });
    } finally {
        try { ws?.close(); } catch { /* ignore */ }
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
        await new Promise((r) => server.close(() => r()));
        for (let i = 0; i < 6; i += 1) {
            try { fs.rmSync(userDataDir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 120)); }
        }
    }
}

test('R24 W1-D Layer 2: Toast unified contract, real-height multiline radius, liquid glass, bottom clearance, warm-ink palette, and custom slider under 4 hostile host themes', { timeout: 60000 }, async () => {
    await withChromiumPage(async ({ send, evaluate }) => {
        await send('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
        });

        // 1. R24-2: Toast single-line vs multi-line radius, liquid glass, bottom clearance
        const toastResult = await evaluate(`(async () => {
            const prim = await import('/src/interaction-primitives.js');
            const pal = await import('/src/liquid-palettes.js');

            // Visible bottom bar fixture
            const bar = document.createElement('div');
            bar.className = 'wbo-batch-bar';
            bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:0;height:52px;display:flex;align-items:center;z-index:100;';
            bar.textContent = '批量操作栏';
            document.body.appendChild(bar);

            const single = prim.createChronoToastElement(document, { type: 'info', message: '已保存' });
            single.classList.add('wbo-ui-liquid', 'wbo-theme-dark');
            single.dataset.wboLiquidPalette = 'warm-ink';
            pal.applyAmbientLiquidVars(single, pal.deriveAmbientLiquidPalette('#831100', 'dark', { darkSeed: '#d95341' }), 'wbo');
            document.body.appendChild(single);
            const stopSingle = prim.bindNoticeBottomClearance(single);
            const singleMultiline = prim.syncChronoToastShape(single);
            const singleCs = getComputedStyle(single);
            const singleRect = single.getBoundingClientRect();
            const barRect = bar.getBoundingClientRect();

            const multi = prim.createChronoToastElement(document, {
                type: 'warning',
                message: '这是一条用于真实测量换行高度的长提示消息，在窄屏手机视口中一定会折成两行或更多行，以验证真实行数圆角切换。',
            });
            multi.id = 'wbo-chrono-toast-multi';
            multi.classList.add('wbo-ui-liquid', 'wbo-theme-light');
            multi.dataset.wboLiquidPalette = 'warm-ink';
            pal.applyAmbientLiquidVars(multi, pal.deriveAmbientLiquidPalette('#831100', 'light', { darkSeed: '#d95341' }), 'wbo');
            document.body.appendChild(multi);
            const multiMultiline = prim.syncChronoToastShape(multi);
            const multiCs = getComputedStyle(multi);

            const out = {
                singleRole: single.getAttribute('role'),
                singleType: single.getAttribute('data-wbo-toast-type'),
                singleHasScope: single.classList.contains('wbo-theme-scope'),
                singleMultiline,
                singleRadius: parseFloat(singleCs.borderTopLeftRadius),
                singleBackdrop: singleCs.backdropFilter || singleCs.webkitBackdropFilter || '',
                singleBottomClear: singleRect.bottom <= barRect.top - 4,
                singleBottomPx: parseFloat(singleCs.bottom),
                multiMultiline,
                multiRadius: parseFloat(multiCs.borderTopLeftRadius),
                multiBg: multiCs.backgroundColor,
                singleBg: singleCs.backgroundColor,
            };

            stopSingle();
            single.remove();
            multi.remove();
            bar.remove();

            return out;
        })()`);

        assert.equal(toastResult.singleRole, 'status');
        assert.equal(toastResult.singleType, 'info');
        assert.equal(toastResult.singleHasScope, true);
        assert.equal(toastResult.singleMultiline, false);
        assert.ok(toastResult.singleRadius >= 100, `single-line toast pill radius expected >=100, got ${toastResult.singleRadius}`);
        assert.match(toastResult.singleBackdrop, /blur\(/i, `liquid toast should apply backdrop-filter blur in Chromium, got ${toastResult.singleBackdrop}`);
        assert.equal(toastResult.singleBottomClear, true, `toast must clear visible bottom bar: ${JSON.stringify(toastResult)}`);
        assert.ok(toastResult.singleBottomPx >= 60, `toast bottom clearance should exceed 52px bar, got ${toastResult.singleBottomPx}`);
        assert.equal(toastResult.multiMultiline, true);
        assert.equal(toastResult.multiRadius, 14, `multiline toast radius expected 14px, got ${toastResult.multiRadius}`);
        assert.notEqual(toastResult.singleBg, toastResult.multiBg, 'dark vs light liquid toast surfaces should differ');

        // 2. R24-3: warm-ink 朱砂绛红 light (#831100) & dark (#d95341) rendered tokens
        const paletteResult = await evaluate(`(async () => {
            const pal = await import('/src/liquid-palettes.js');
            const makeProbe = (cls, mode, isLiquid) => {
                const el = document.createElement('div');
                el.className = 'wbo-modal wbo-theme-scope ' + cls;
                el.dataset.wboPalette = 'warm-ink';
                if (isLiquid) {
                    el.dataset.wboLiquidPalette = 'warm-ink';
                    pal.applyAmbientLiquidVars(el, pal.deriveAmbientLiquidPalette('#831100', mode, { darkSeed: '#d95341' }), 'wbo');
                }
                el.innerHTML = '<button class="wbo-btn wbo-btn-primary">主操作</button>';
                document.body.appendChild(el);
                const cs = getComputedStyle(el);
                const btnCs = getComputedStyle(el.querySelector('button'));
                const out = {
                    accent: cs.getPropertyValue('--wbo-accent').trim(),
                    btnBg: btnCs.backgroundColor,
                    btnColor: btnCs.color,
                };
                el.remove();
                return out;
            };
            const item = pal.LIQUID_PALETTES.find((p) => p.id === 'warm-ink');
            return {
                label: item?.label,
                classicLight: makeProbe('wbo-theme-light', 'light', false),
                classicDark: makeProbe('wbo-theme-dark', 'dark', false),
                liquidLight: makeProbe('wbo-ui-liquid wbo-theme-light', 'light', true),
                liquidDark: makeProbe('wbo-ui-liquid wbo-theme-dark', 'dark', true),
            };
        })()`);

        assert.equal(paletteResult.label, '朱砂绛红');
        assert.equal(paletteResult.classicLight.accent.toLowerCase(), '#831100');
        assert.equal(paletteResult.classicDark.accent.toLowerCase(), '#d95341');
        assert.equal(paletteResult.liquidLight.accent.toLowerCase(), '#831100');
        assert.equal(paletteResult.liquidDark.accent.toLowerCase(), '#d95341');

        // 3. R24-9: Custom visual slider under 4 hostile host theme styles + drag / focus-within / disabled
        const sliderResult = await evaluate(`(async () => {
            const hostileThemes = [
                {
                    id: 'theme-profile-a',
                    css: 'input[type="range"] { -webkit-appearance: auto; appearance: auto; accent-color: #d4af37; background: #1c1610; border: 2px solid #d4af37; filter: drop-shadow(0 0 8px #ffd700); } span { filter: sepia(0.2); }',
                },
                {
                    id: 'theme-profile-b',
                    css: 'input[type="range"] { -webkit-appearance: none; background: linear-gradient(90deg, #1b4332, #95d5b2); height: 14px; border-radius: 2px; box-shadow: 0 0 12px #52b788; } .wbo-modal span { border-radius: 0; }',
                },
                {
                    id: 'theme-profile-c',
                    css: ':root { --SmartThemeBodyColor: #f2f2f2; --SmartThemeBlurTintColor: rgba(255,255,255,0.08); } input[type="range"] { background: rgba(255,255,255,0.12); box-shadow: inset 0 0 6px #fff; opacity: 0.9; }',
                },
                {
                    id: 'theme-profile-d',
                    css: 'input[type="range"] { accent-color: #ff69b4; background: #fff0f6; border: 1px solid #ff85c0; height: 2px; } input[type="range"]::-webkit-slider-thumb { background: #ff1493; width: 28px; height: 28px; }',
                },
            ];

            const syncSlider = (input, val) => {
                const min = Number(input.min || 0);
                const max = Number(input.max || 100);
                const num = Math.max(min, Math.min(max, Number(val)));
                const pct = max > min ? ((num - min) / (max - min)) * 100 : 0;
                const pctCss = pct.toFixed(2) + '%';
                input.style.setProperty('--wbo-slider-pct', pctCss);
                const control = input.closest('[data-wbo-slider-control]');
                if (control) {
                    control.style.setProperty('--wbo-slider-pct', pctCss);
                    control.classList.toggle('is-disabled', !!input.disabled);
                }
            };

            const reports = [];
            for (const theme of hostileThemes) {
                const styleEl = document.createElement('style');
                styleEl.textContent = theme.css;
                document.head.appendChild(styleEl);

                const modal = document.createElement('div');
                modal.className = 'wbo-modal wbo-theme-scope wbo-ui-liquid wbo-theme-light';
                modal.dataset.wboLiquidPalette = 'warm-ink';
                modal.style.cssText = 'position:fixed;top:24px;left:16px;width:320px;padding:16px;--wbo-accent:#831100;--wbo-fg:#261614;';
                modal.innerHTML = \`
                    <span class="wbo-slider-control" data-wbo-slider-control>
                        <span class="wbo-slider-track" aria-hidden="true">
                            <span class="wbo-slider-fill" data-wbo-slider-fill></span>
                            <span class="wbo-slider-thumb" data-wbo-slider-thumb></span>
                        </span>
                        <input type="range" class="wbo-range-slider" min="0" max="100" step="1" value="35" data-liquid-opacity-slider>
                    </span>
                    <span class="wbo-slider-control is-disabled" data-wbo-slider-control>
                        <span class="wbo-slider-track" aria-hidden="true">
                            <span class="wbo-slider-fill" data-wbo-slider-fill></span>
                            <span class="wbo-slider-thumb" data-wbo-slider-thumb></span>
                        </span>
                        <input type="range" class="wbo-range-slider" min="0" max="40" step="1" value="18" disabled data-liquid-blur-slider>
                    </span>
                \`;
                document.body.appendChild(modal);

                const opInput = modal.querySelector('[data-liquid-opacity-slider]');
                const blurInput = modal.querySelector('[data-liquid-blur-slider]');
                opInput.addEventListener('input', () => syncSlider(opInput, opInput.value));
                syncSlider(opInput, opInput.value);
                syncSlider(blurInput, blurInput.value);

                const opControl = opInput.closest('[data-wbo-slider-control]');
                const track = opControl.querySelector('.wbo-slider-track');
                const fill = opControl.querySelector('.wbo-slider-fill');
                const thumb = opControl.querySelector('.wbo-slider-thumb');

                const trackRect = track.getBoundingClientRect();
                const fillBefore = fill.getBoundingClientRect().width;
                const thumbBefore = thumb.getBoundingClientRect().left + thumb.getBoundingClientRect().width / 2;
                const shadowBefore = getComputedStyle(thumb).boxShadow;

                // Focus-within check
                opInput.focus();
                const shadowFocused = getComputedStyle(thumb).boxShadow;

                // Value drag/input update check (35 -> 80)
                opInput.value = '80';
                opInput.dispatchEvent(new Event('input', { bubbles: true }));
                const fillAfter = fill.getBoundingClientRect().width;
                const thumbAfter = thumb.getBoundingClientRect().left + thumb.getBoundingClientRect().width / 2;

                const blurControl = blurInput.closest('[data-wbo-slider-control]');
                const blurControlCs = getComputedStyle(blurControl);
                const blurInputCs = getComputedStyle(blurInput);

                reports.push({
                    theme: theme.id,
                    trackVisible: getComputedStyle(track).visibility === 'visible' && parseFloat(getComputedStyle(track).opacity) === 1 && trackRect.width > 200 && trackRect.height >= 5,
                    fillVisible: getComputedStyle(fill).visibility === 'visible' && parseFloat(getComputedStyle(fill).opacity) === 1,
                    thumbVisible: getComputedStyle(thumb).visibility === 'visible' && parseFloat(getComputedStyle(thumb).opacity) === 1,
                    inputOverlayTransparent: parseFloat(getComputedStyle(opInput).opacity) === 0,
                    fillRatioBefore: fillBefore / trackRect.width,
                    fillRatioAfter: fillAfter / trackRect.width,
                    thumbMovedRight: thumbAfter > thumbBefore + 80,
                    focusRingChanged: shadowFocused !== shadowBefore,
                    disabledOpacity: parseFloat(blurControlCs.opacity),
                    disabledPointerEvents: blurInputCs.pointerEvents,
                });

                modal.remove();
                styleEl.remove();
            }
            return reports;
        })()`);

        assert.equal(sliderResult.length, 4);
        for (const r of sliderResult) {
            assert.equal(r.trackVisible, true, `${r.theme}: track must remain visible`);
            assert.equal(r.fillVisible, true, `${r.theme}: fill must remain visible`);
            assert.equal(r.thumbVisible, true, `${r.theme}: thumb must remain visible`);
            assert.equal(r.inputOverlayTransparent, true, `${r.theme}: native range overlay must stay transparent`);
            assert.ok(Math.abs(r.fillRatioBefore - 0.35) < 0.04, `${r.theme}: fillRatioBefore=${r.fillRatioBefore}`);
            assert.ok(Math.abs(r.fillRatioAfter - 0.80) < 0.04, `${r.theme}: fillRatioAfter=${r.fillRatioAfter}`);
            assert.equal(r.thumbMovedRight, true, `${r.theme}: thumb must advance right when value changes`);
            assert.equal(r.focusRingChanged, true, `${r.theme}: :focus-within must apply focus ring`);
            assert.ok(r.disabledOpacity < 0.6, `${r.theme}: disabled slider opacity=${r.disabledOpacity}`);
            assert.equal(r.disabledPointerEvents, 'none', `${r.theme}: disabled range must block pointer events`);
        }
    });
});
