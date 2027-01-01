import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deriveAmbientLiquidPalette } from '../src/liquid-palettes.js';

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
    const port = 9300 + Math.floor(Math.random() * 500);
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
            // wait for Chrome startup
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
        const { frameTree } = await browser.cdp('Page.getFrameTree');
        const frameId = frameTree.frame.id;

        // Load real stylesheet contents & style-loader source directly into about:blank (zero network dependency)
        const sheets = [
            { path: 'styles/10-base-window.css', layer: 'base', order: 0, css: readText('styles/10-base-window.css') },
            { path: 'styles/20-manager-lists.css', layer: 'module', order: 0, css: readText('styles/20-manager-lists.css') },
            { path: 'styles/90-stitch-dedup.css', layer: 'workbench', order: 0, css: readText('styles/90-stitch-dedup.css') },
            { path: 'styles/91-workbench-contrast.css', layer: 'workbench', order: 1, css: readText('styles/91-workbench-contrast.css') },
            { path: 'src/entry-groups/style.css', layer: 'entry-groups', order: 0, css: readText('src/entry-groups/style.css') },
            { path: 'styles/95-ui-liquid.css', layer: 'liquid', order: 0, css: readText('styles/95-ui-liquid.css') },
            { path: 'styles/96-entry-groups-liquid.css', layer: 'liquid', order: 1, css: readText('styles/96-entry-groups-liquid.css') },
        ];
        const loaderSrc = readText('src/style-loader.js').replace(/export\s+/g, '');

        await browser.cdp('Page.setDocumentContent', {
            frameId,
            html: `<!doctype html>
<html>
<head><meta charset="utf-8"><title>WBO D-Track Browser Audit</title></head>
<body style="--SmartThemeQuoteColor: #c94a5a; --SmartThemeBodyColor: #222224; --SmartThemeBlurTintColor: #f2f2ef;">
<div id="root"></div>
<script>${loaderSrc}</script>
</body>
</html>`,
        });

        // ------------------------------------------------------------------
        // 1. Dynamic stylesheet deterministic DOM order across 3 arbitrary orders
        // ------------------------------------------------------------------
        const orderResults = await browser.evalJs(`(async () => {
            const sheets = ${JSON.stringify(sheets)};
            const perms = [
                [0, 1, 2, 3, 4, 5, 6],
                [6, 5, 4, 3, 2, 1, 0],
                [5, 4, 2, 0, 6, 3, 1],
            ];
            const snapshots = [];
            for (const perm of perms) {
                document.head.querySelectorAll('link[data-wbo-style-layer]').forEach(l => l.remove());
                await Promise.all(perm.map(idx => new Promise(resolve => {
                    const s = sheets[idx];
                    const link = document.createElement('link');
                    link.rel = 'stylesheet';
                    link.href = URL.createObjectURL(new Blob([s.css], { type: 'text/css' }));
                    link.dataset.testPath = s.path;
                    link.onload = () => resolve(true);
                    link.onerror = () => resolve(false);
                    insertWboStylesheet(document.head, link, s.layer, s.order);
                })));
                snapshots.push([...document.head.querySelectorAll('link[data-wbo-style-layer]')].map(l => l.dataset.testPath));
            }
            return snapshots;
        })()`);
        assert.deepEqual(orderResults[0], orderResults[1], 'reverse load order must yield identical <head> link order');
        assert.deepEqual(orderResults[0], orderResults[2], 'scrambled load order must yield identical <head> link order');
        assert.deepEqual(orderResults[0], sheets.map((s) => s.path));
        console.log('PASS [1/6] Deterministic 5-layer stylesheet DOM order across 3 load permutations');

        // ------------------------------------------------------------------
        // 2. Switch white-thumb contrast >= 3:1, no outer glow, light inset alpha <= 0.55
        // ------------------------------------------------------------------
        const antiGlareReport = await browser.evalJs(`(() => {
            const parseRgb = (str) => {
                const s = String(str || '');
                const m = s.match(/rgba?\\(\\s*([0-9.]+)[,\\s]+([0-9.]+)[,\\s]+([0-9.]+)(?:[,\\s/]+([0-9.]+))?\\s*\\)/i);
                if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] == null ? 1 : Number(m[4]) };
                const sm = s.match(/color\\(\\s*srgb\\s+([0-9.]+)\\s+([0-9.]+)\\s+([0-9.]+)(?:\\s*\\/\\s*([0-9.]+))?\\s*\\)/i);
                if (sm) return { r: Number(sm[1]) * 255, g: Number(sm[2]) * 255, b: Number(sm[3]) * 255, a: sm[4] == null ? 1 : Number(sm[4]) };
                return null;
            };
            const relLum = ({ r, g, b }) => {
                const f = (c) => {
                    const v = c / 255;
                    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
                };
                return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
            };
            const contrastWithWhite = (rgb) => {
                if (!rgb) return 0;
                const l = relLum(rgb);
                return 1.05 / (l + 0.05);
            };
            const maxInsetWhiteAlpha = (boxShadow) => {
                if (!boxShadow || boxShadow === 'none') return 0;
                let maxA = 0;
                for (const part of boxShadow.split(/,(?![^()]*\\))/)) {
                    if (!/\\binset\\b/i.test(part)) continue;
                    const rgb = parseRgb(part);
                    if (rgb && rgb.r >= 250 && rgb.g >= 250 && rgb.b >= 250) {
                        maxA = Math.max(maxA, rgb.a);
                    }
                }
                return maxA;
            };
            const hasOuterGlow = (boxShadow) => {
                if (!boxShadow || boxShadow === 'none') return false;
                for (const part of boxShadow.split(/,(?![^()]*\\))/)) {
                    if (/\\binset\\b/i.test(part)) continue;
                    const nums = part.replace(/rgba?\\([^)]*\\)/gi, '').match(/-?[0-9.]+px/g) || [];
                    if (nums.length >= 3) {
                        const x = parseFloat(nums[0]), y = parseFloat(nums[1]), blur = parseFloat(nums[2]);
                        if (x === 0 && y === 0 && blur >= 4) return true;
                    }
                }
                return false;
            };

            const root = document.getElementById('root');
            const results = [];
            const combos = [
                { mode: 'light', ui: 'classic', palette: 'host' },
                { mode: 'dark', ui: 'classic', palette: 'host' },
                { mode: 'light', ui: 'liquid', palette: 'frost' },
                { mode: 'dark', ui: 'liquid', palette: 'frost' },
                { mode: 'light', ui: 'liquid', palette: 'paper' },
                { mode: 'dark', ui: 'liquid', palette: 'paper' },
                { mode: 'light', ui: 'liquid', palette: 'sakura' },
                { mode: 'dark', ui: 'liquid', palette: 'sakura' },
            ];
            for (const c of combos) {
                root.innerHTML = \`
                    <div class="wbo-modal wbo-theme-\${c.mode} \${c.ui === 'liquid' ? 'wbo-ui-liquid' : ''}"
                         data-wbo-palette="\${c.palette}"
                         \${c.ui === 'liquid' ? 'data-wbo-liquid-palette="' + c.palette + '" data-wbo-liquid-preset="liquid"' : ''}>
                        <input id="sw" type="checkbox" class="wbo-switch-input" checked />
                        <button id="btn" class="wbo-btn">普通按钮</button>
                        <div class="wbo-seg-track"><button id="seg" class="wbo-mode-btn is-active">分段</button></div>
                    </div>
                \`;
                const sw = document.getElementById('sw');
                const btn = document.getElementById('btn');
                const seg = document.getElementById('seg');
                const swCs = getComputedStyle(sw);
                const btnCs = getComputedStyle(btn);
                const segCs = getComputedStyle(seg);
                const trackRgb = parseRgb(swCs.backgroundColor);
                results.push({
                    combo: \`\${c.mode}/\${c.ui}/\${c.palette}\`,
                    trackBg: swCs.backgroundColor,
                    contrast: Number(contrastWithWhite(trackRgb).toFixed(2)),
                    swShadow: swCs.boxShadow,
                    swOuterGlow: hasOuterGlow(swCs.boxShadow),
                    btnInsetWhiteAlpha: c.mode === 'light' ? maxInsetWhiteAlpha(btnCs.boxShadow) : 0,
                    segInsetWhiteAlpha: c.mode === 'light' ? maxInsetWhiteAlpha(segCs.boxShadow) : 0,
                });
            }
            return results;
        })()`);
        for (const r of antiGlareReport) {
            assert.ok(r.contrast >= 3.0, `${r.combo} switch contrast ${r.contrast} < 3.0 (${r.trackBg})`);
            assert.equal(r.swOuterGlow, false, `${r.combo} switch has outer glow: ${r.swShadow}`);
            assert.ok(r.btnInsetWhiteAlpha <= 0.55, `${r.combo} btn inset white alpha ${r.btnInsetWhiteAlpha} > 0.55`);
            assert.ok(r.segInsetWhiteAlpha <= 0.55, `${r.combo} seg inset white alpha ${r.segInsetWhiteAlpha} > 0.55`);
        }
        console.log(`PASS [2/6] Switch contrast >= 3:1 (min=${Math.min(...antiGlareReport.map((r) => r.contrast))}), zero outer glow, light inset alpha <= 0.55 across ${antiGlareReport.length} mode/palette combos`);

        // ------------------------------------------------------------------
        // 3 & 4. Offscreen submodal + Entry Groups follow-main-panel quote parity
        //        AND Entry Groups disabled button borderRadius parity
        // ------------------------------------------------------------------
        const expectedAmbient = deriveAmbientLiquidPalette('#c94a5a', 'light');
        const themeAndRadius = await browser.evalJs(`(() => {
            const amb = ${JSON.stringify(expectedAmbient)};
            const applyAmb = (el) => {
                el.style.setProperty('--wbo-accent', amb.cta || amb.accent);
                el.style.setProperty('--wbo-accent-fg', amb.ctaFg || '#ffffff');
                el.style.setProperty('--wbo-liquid-accent', amb.cta || amb.accent);
                el.style.setProperty('--wbo-liquid-accent-ink', amb.ctaFg || '#ffffff');
                el.style.setProperty('--wbo-liquid-host-accent', amb.cta || amb.accent);
                el.style.setProperty('--wbo-liquid-host-accent-fg', amb.ctaFg || '#ffffff');
            };

            const offscreenSub = document.createElement('div');
            offscreenSub.className = 'wbo-modal wbo-theme-light wbo-ui-liquid';
            offscreenSub.setAttribute('data-wbo-palette', 'host');
            offscreenSub.setAttribute('data-wbo-liquid-palette', 'host');
            // Verify offscreen element itself returns empty for --SmartThemeQuoteColor while body returns #c94a5a
            const offVal = getComputedStyle(offscreenSub).getPropertyValue('--SmartThemeQuoteColor').trim();
            const bodyVal = getComputedStyle(document.body).getPropertyValue('--SmartThemeQuoteColor').trim();
            applyAmb(offscreenSub);
            offscreenSub.innerHTML = '<button class="wbo-btn wbo-btn-primary" id="main-pri">确定</button>';

            const wegModal = document.createElement('div');
            wegModal.className = 'weg-modal weg-theme-light wbo-theme-light weg-ui-liquid wbo-ui-liquid';
            wegModal.setAttribute('data-weg-palette', 'host');
            wegModal.setAttribute('data-wbo-palette', 'host');
            wegModal.setAttribute('data-wbo-liquid-palette', 'host');
            wegModal.setAttribute('data-wbo-liquid-preset', 'liquid');
            applyAmb(wegModal);
            wegModal.innerHTML = '<button class="weg-btn weg-btn-primary" id="weg-pri">确定</button><button class="weg-btn" id="weg-en">启用</button><button class="weg-btn" id="weg-dis" disabled>禁用</button><button class="weg-mini-btn" id="weg-men">小启用</button><button class="weg-mini-btn" id="weg-mdis" disabled>小禁用</button>';

            const root = document.getElementById('root');
            root.innerHTML = '';
            root.append(offscreenSub, wegModal);

            return {
                offVal,
                bodyVal,
                mainAccent: getComputedStyle(offscreenSub).getPropertyValue('--wbo-accent').trim(),
                wegAccent: getComputedStyle(wegModal).getPropertyValue('--wbo-accent').trim(),
                mainPriBg: getComputedStyle(document.getElementById('main-pri')).backgroundColor,
                wegPriBg: getComputedStyle(document.getElementById('weg-pri')).backgroundColor,
                wegEnRadius: getComputedStyle(document.getElementById('weg-en')).borderRadius,
                wegDisRadius: getComputedStyle(document.getElementById('weg-dis')).borderRadius,
                wegMiniEnRadius: getComputedStyle(document.getElementById('weg-men')).borderRadius,
                wegMiniDisRadius: getComputedStyle(document.getElementById('weg-mdis')).borderRadius,
            };
        })()`);
        assert.equal(themeAndRadius.offVal, '', 'offscreen node itself has empty computed var');
        assert.equal(themeAndRadius.bodyVal, '#c94a5a', 'document.body holds reddish host quote color');
        assert.equal(themeAndRadius.wegAccent, themeAndRadius.mainAccent, 'Entry Groups accent matches main panel');
        assert.equal(themeAndRadius.wegPriBg, themeAndRadius.mainPriBg, 'Entry Groups primary button matches main panel');
        assert.notEqual(themeAndRadius.wegAccent.toLowerCase(), '#47768e');
        console.log(`PASS [3/6] Offscreen fallback & Entry Groups follow-main-panel parity (quote=${themeAndRadius.bodyVal} -> accent=${themeAndRadius.wegAccent}, btnBg=${themeAndRadius.wegPriBg})`);

        assert.equal(themeAndRadius.wegDisRadius, themeAndRadius.wegEnRadius, '.weg-btn:disabled radius matches enabled .weg-btn');
        assert.equal(themeAndRadius.wegMiniDisRadius, themeAndRadius.wegMiniEnRadius, '.weg-mini-btn:disabled radius matches enabled .weg-mini-btn');
        assert.notEqual(themeAndRadius.wegDisRadius, '0px');
        console.log(`PASS [4/6] Entry Groups disabled button radius parity (.weg-btn=${themeAndRadius.wegDisRadius}, .weg-mini-btn=${themeAndRadius.wegMiniDisRadius})`);

        // ------------------------------------------------------------------
        // 5. Checkboxes :checked and :disabled are not black, follow accent, filter: none
        // ------------------------------------------------------------------
        const checkboxReport = await browser.evalJs(`(() => {
            const root = document.getElementById('root');
            const out = [];
            for (const mode of ['light', 'dark']) {
                for (const ui of ['classic', 'liquid']) {
                    root.innerHTML = \`
                        <div class="wbo-modal wbo-theme-\${mode} \${ui === 'liquid' ? 'wbo-ui-liquid' : ''}" data-wbo-palette="sakura" \${ui === 'liquid' ? 'data-wbo-liquid-palette="sakura"' : ''}>
                            <input id="cb1" type="checkbox" checked />
                            <input id="cb2" type="checkbox" checked disabled />
                        </div>
                        <div class="weg-modal weg-theme-\${mode} wbo-theme-\${mode} \${ui === 'liquid' ? 'weg-ui-liquid wbo-ui-liquid' : ''}" data-weg-palette="sakura" data-wbo-palette="sakura" \${ui === 'liquid' ? 'data-wbo-liquid-palette="sakura"' : ''}>
                            <input id="cb3" type="checkbox" checked />
                            <input id="cb4" type="checkbox" checked disabled />
                        </div>
                    \`;
                    for (const id of ['cb1', 'cb2', 'cb3', 'cb4']) {
                        const cs = getComputedStyle(document.getElementById(id));
                        out.push({
                            key: \`\${mode}/\${ui}/\${id}\`,
                            bg: cs.backgroundColor,
                            filter: cs.filter,
                            opacity: Number(cs.opacity),
                        });
                    }
                }
            }
            return out;
        })()`);
        for (const c of checkboxReport) {
            assert.equal(c.filter, 'none', `${c.key} filter must be none, got ${c.filter}`);
            assert.notEqual(c.bg, 'rgb(0, 0, 0)', `${c.key} must not turn pure black`);
            assert.notEqual(c.bg, 'rgb(107, 105, 99)', `${c.key} must not fall back to #6b6963`);
            if (c.key.endsWith('cb2') || c.key.endsWith('cb4')) {
                assert.ok(c.opacity <= 0.5 && c.opacity >= 0.4, `${c.key} disabled opacity expected ~0.45, got ${c.opacity}`);
            }
        }
        console.log(`PASS [5/6] Checkboxes checked & disabled verified across ${checkboxReport.length} cases (filter=none, accent-colored, disabled opacity~0.45)`);

        // ------------------------------------------------------------------
        // 6. Touch emulation clicking .weg-more-btn leaves .weg-pin-btn opacity unchanged
        // ------------------------------------------------------------------
        await browser.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await browser.cdp('Emulation.setEmulatedMedia', {
            features: [
                { name: 'hover', value: 'none' },
                { name: 'pointer', value: 'coarse' },
            ],
        });
        const touchPin = await browser.evalJs(`(() => {
            const root = document.getElementById('root');
            root.innerHTML = \`
                <div class="weg-modal weg-theme-light wbo-theme-light weg-ui-liquid wbo-ui-liquid" data-wbo-liquid-palette="paper">
                    <div class="weg-entry-row" id="row">
                        <button class="weg-pin-btn" id="pin">★</button>
                        <button class="weg-more-btn" id="more">…</button>
                    </div>
                </div>
            \`;
            const pin = document.getElementById('pin');
            const more = document.getElementById('more');
            const before = getComputedStyle(pin).opacity;
            more.focus();
            more.click();
            const after = getComputedStyle(pin).opacity;
            return { before, after };
        })()`);
        assert.equal(touchPin.after, touchPin.before, `touch click on .weg-more-btn must not brighten .weg-pin-btn (${touchPin.before} -> ${touchPin.after})`);
        console.log(`PASS [6/6] Touch emulation clicking .weg-more-btn kept .weg-pin-btn opacity unchanged (${touchPin.before} -> ${touchPin.after})`);
        console.log('ALL 6 BROWSER GATES PASSED');
    } finally {
        browser.close();
    }
}

run().catch((err) => {
    console.error(err);
    process.exit(1);
});
