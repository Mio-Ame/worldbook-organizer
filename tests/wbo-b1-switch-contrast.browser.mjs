// Real headless Chromium getComputedStyle verification for R20 Wave B1-D:
// Matrix: Classic/Liquid x Light/Dark x Host x Extreme custom colors x Unthemed legacy popover x iOS legacy config
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { STYLE_SHEETS } from '../src/style-manifest.js';

const root = resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

async function launchChromiumCdp() {
    const bin = process.env.WBO_CHROMIUM || '/usr/bin/chromium';
    const proc = spawn(bin, [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--remote-debugging-port=0',
        '--window-size=1280,900',
        'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const wsUrl = await new Promise((res, rej) => {
        let stderr = '';
        const timer = setTimeout(() => rej(new Error(`Chromium CDP timeout: ${stderr}`)), 15000);
        proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
            const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
            if (m) {
                clearTimeout(timer);
                res(m[1]);
            }
        });
        proc.on('exit', (code) => {
            clearTimeout(timer);
            rej(new Error(`Chromium exited early (${code}): ${stderr}`));
        });
    });

    const port = new URL(wsUrl).port;
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Chromium page target must exist');

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
        ws.addEventListener('open', res, { once: true });
        ws.addEventListener('error', rej, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
            const { resolve: r, reject: j } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) j(new Error(msg.error.message || JSON.stringify(msg.error)));
            else r(msg.result);
        }
    });

    const send = (method, params = {}) => new Promise((r, j) => {
        const id = ++seq;
        pending.set(id, { resolve: r, reject: j });
        ws.send(JSON.stringify({ id, method, params }));
    });

    const evalJs = async (expression) => {
        const out = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (out.exceptionDetails) {
            throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
        }
        return out.result?.value;
    };

    return {
        send,
        evalJs,
        async close() {
            try { ws.close(); } catch {}
            try { proc.kill('SIGKILL'); } catch {}
        },
    };
}

function loadAllWboCss() {
    const seen = new Set();
    const chunks = [];
    for (const entry of STYLE_SHEETS) {
        const rel = typeof entry === 'string' ? entry : entry.href;
        if (!rel || seen.has(rel)) continue;
        seen.add(rel);
        chunks.push(`/* === ${rel} === */\n${read(rel)}`);
    }
    for (const extra of ['styles/70-accordion-editor.css', 'styles/90-stitch-dedup.css', 'styles/93-compare-editor.css', 'src/entry-groups/style.css', 'src/entry-groups/native-view.css', 'styles/96-entry-groups-liquid.css']) {
        if (!seen.has(extra)) {
            seen.add(extra);
            chunks.push(`/* === ${extra} === */\n${read(extra)}`);
        }
    }
    return chunks.join('\n');
}

const cssBundle = loadAllWboCss();
const cdp = await launchChromiumCdp();

try {
    await cdp.send('Page.enable');
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const frameId = frameTree.frame.id;

    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  /* Host hostile checkbox ::before injection to verify ::before cleanup */
  input[type="checkbox"]::before { content: "X"; display: inline-block; width: 12px; height: 12px; background: red; }
  ${cssBundle}
</style>
</head>
<body style="background:#ffffff;color:#111111;margin:0;padding:12px;">
  <div id="stage"></div>
</body>
</html>`;

    await cdp.send('Page.setDocumentContent', { frameId, html });
    await new Promise((r) => setTimeout(r, 120));

    const results = await cdp.evalJs(`(() => {
        function parseOklch(str) {
            const m = str.match(/oklch\\(\\s*([\\d.eE+-]+%?|none)\\s+([\\d.eE+-]+%?|none)\\s+([\\d.eE+-]+(?:deg|rad|grad|turn)?|none)(?:\\s*\\/\\s*([\\d.eE+-]+%?|none))?\\s*\\)/i);
            if (!m) return null;
            const parseUnit = (raw, pctScale) => {
                if (!raw || raw.toLowerCase() === 'none') return 0;
                return raw.endsWith('%') ? (Number(raw.slice(0, -1)) / 100) * pctScale : Number(raw);
            };
            const parseHueRad = (raw) => {
                if (!raw || raw.toLowerCase() === 'none') return 0;
                const low = raw.toLowerCase();
                if (low.endsWith('rad')) return Number(low.slice(0, -3));
                if (low.endsWith('grad')) return Number(low.slice(0, -4)) * (Math.PI / 200);
                if (low.endsWith('turn')) return Number(low.slice(0, -4)) * (Math.PI * 2);
                const deg = low.endsWith('deg') ? Number(low.slice(0, -3)) : Number(low);
                return (deg * Math.PI) / 180;
            };
            const L = parseUnit(m[1], 1);
            const C = parseUnit(m[2], 0.4);
            const hRad = parseHueRad(m[3]);
            const alpha = m[4] === undefined ? 1 : parseUnit(m[4], 1);
            const a = C * Math.cos(hRad);
            const b = C * Math.sin(hRad);
            const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
            const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
            const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
            const l = l_ * l_ * l_;
            const mv = m_ * m_ * m_;
            const s = s_ * s_ * s_;
            const toSrgb255 = (lin) => {
                const c = Math.max(0, Math.min(1, lin));
                const gamma = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
                return Math.max(0, Math.min(255, Math.round(gamma * 255 * 1000) / 1000));
            };
            const rLin = +4.0767416621 * l - 3.3077115913 * mv + 0.2309699292 * s;
            const gLin = -1.2684380046 * l + 2.6097574011 * mv - 0.3413193965 * s;
            const bLin = -0.0041960863 * l - 0.7034186147 * mv + 1.7076147010 * s;
            return [toSrgb255(rLin), toSrgb255(gLin), toSrgb255(bLin), Math.max(0, Math.min(1, alpha))];
        }
        function parseRgba(str) {
            if (!str || str === 'transparent') return [0, 0, 0, 0];
            if (/^oklch\\(/i.test(str.trim())) {
                const oklch = parseOklch(str);
                if (oklch) return oklch;
            }
            const srgb = str.match(/color\\(srgb\\s+([\\d.eE+-]+)\\s+([\\d.eE+-]+)\\s+([\\d.eE+-]+)(?:\\s*\\/\\s*([\\d.eE+-]+))?\\s*\\)/i);
            if (srgb) {
                return [
                    Math.max(0, Math.min(255, Number(srgb[1]) * 255)),
                    Math.max(0, Math.min(255, Number(srgb[2]) * 255)),
                    Math.max(0, Math.min(255, Number(srgb[3]) * 255)),
                    srgb[4] === undefined ? 1 : Number(srgb[4]),
                ];
            }
            const m = str.match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,\\s/]+([\\d.]+))?\\s*\\)/i);
            if (!m) return null;
            return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        }
        function composite(fg, bg) {
            const a = fg[3];
            return [
                fg[0] * a + bg[0] * (1 - a),
                fg[1] * a + bg[1] * (1 - a),
                fg[2] * a + bg[2] * (1 - a),
                1
            ];
        }
        function relLum([r, g, b]) {
            const f = (c) => {
                const s = c / 255;
                return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
            };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        }
        function contrast(c1, c2) {
            const l1 = relLum(c1), l2 = relLum(c2);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        }
        function effectiveBg(el) {
            const chain = [];
            let cur = el;
            while (cur && cur.nodeType === 1) {
                const c = parseRgba(getComputedStyle(cur).backgroundColor);
                if (c && c[3] > 0) chain.unshift(c);
                cur = cur.parentElement;
            }
            let acc = [255, 255, 255, 1];
            for (const layer of chain) acc = composite(layer, acc);
            return acc;
        }

        const stage = document.getElementById('stage');
        const report = { switchChecks: [], failures: [], extraChecks: {} };

        // 1. Matrix of themes x appearances x palettes x extreme custom colors
        const matrix = [
            { name: 'classic-dark-paper', cls: 'wbo-modal wbo-theme-dark', attrs: {} },
            { name: 'classic-light-paper', cls: 'wbo-modal wbo-theme-light', attrs: {} },
            { name: 'classic-dark-ink', cls: 'wbo-modal wbo-theme-dark', attrs: { 'data-wbo-palette': 'ink' } },
            { name: 'classic-light-ink', cls: 'wbo-modal wbo-theme-light', attrs: { 'data-wbo-palette': 'ink' } },
            { name: 'classic-dark-warm', cls: 'wbo-modal wbo-theme-dark', attrs: { 'data-wbo-palette': 'warm' } },
            { name: 'classic-light-sakura', cls: 'wbo-modal wbo-theme-light', attrs: { 'data-wbo-palette': 'sakura' } },
            { name: 'classic-dark-sakura', cls: 'wbo-modal wbo-theme-dark', attrs: { 'data-wbo-palette': 'sakura' } },
            { name: 'classic-host-light-extreme-white', cls: 'wbo-modal wbo-theme-light', attrs: { 'data-wbo-palette': 'host' }, style: '--SmartThemeBlurTintColor:#ffffff;--SmartThemeBodyColor:#1f2329;--SmartThemeQuoteColor:#ffffff;' },
            { name: 'classic-host-dark-extreme-yellow', cls: 'wbo-modal wbo-theme-dark', attrs: { 'data-wbo-palette': 'host' }, style: '--SmartThemeBlurTintColor:#181a1f;--SmartThemeBodyColor:#ffffff;--SmartThemeQuoteColor:#ffff00;' },
            { name: 'liquid-dark-frost', cls: 'wbo-modal wbo-ui-liquid wbo-theme-dark', attrs: { 'data-wbo-liquid-palette': 'frost' } },
            { name: 'liquid-light-paper', cls: 'wbo-modal wbo-ui-liquid wbo-theme-light', attrs: { 'data-wbo-liquid-palette': 'paper' } },
            { name: 'liquid-light-sakura', cls: 'wbo-modal wbo-ui-liquid wbo-theme-light', attrs: { 'data-wbo-liquid-palette': 'sakura' } },
            { name: 'liquid-dark-honey', cls: 'wbo-modal wbo-ui-liquid wbo-theme-dark', attrs: { 'data-wbo-liquid-palette': 'honey' } },
            { name: 'liquid-light-custom-white', cls: 'wbo-modal wbo-ui-liquid wbo-theme-light', attrs: { 'data-wbo-liquid-palette': 'custom' }, style: '--wbo-liquid-custom-accent:#ffffff;' },
            { name: 'liquid-light-custom-yellow', cls: 'wbo-modal wbo-ui-liquid wbo-theme-light', attrs: { 'data-wbo-liquid-palette': 'custom' }, style: '--wbo-liquid-custom-accent:#ffff00;' },
            { name: 'liquid-dark-custom-black', cls: 'wbo-modal wbo-ui-liquid wbo-theme-dark', attrs: { 'data-wbo-liquid-palette': 'custom' }, style: '--wbo-liquid-custom-accent:#000000;' },
        ];

        for (const cfg of matrix) {
            const box = document.createElement('div');
            box.className = cfg.cls;
            for (const [k, v] of Object.entries(cfg.attrs)) box.setAttribute(k, v);
            if (cfg.style) box.setAttribute('style', cfg.style);
            box.innerHTML = '<input type="checkbox" class="wbo-switch-input sw-off" /><input type="checkbox" class="wbo-switch-input sw-on" checked />';
            stage.appendChild(box);

            for (const state of ['off', 'on']) {
                const sw = box.querySelector('.sw-' + state);
                const parentBg = effectiveBg(box);
                const trackRgba = parseRgba(getComputedStyle(sw).backgroundColor);
                const compTrack = composite(trackRgba, parentBg);
                const thumbRgba = parseRgba(getComputedStyle(sw, '::after').backgroundColor);
                const beforeContent = getComputedStyle(sw, '::before').content;
                const cr = contrast(thumbRgba, compTrack);
                report.switchChecks.push({ name: cfg.name + ':' + state, cr: Number(cr.toFixed(2)), thumb: thumbRgba, beforeContent });
                if (cr < 3.0) report.failures.push(cfg.name + ':' + state + ' contrast=' + cr.toFixed(2));
                if (thumbRgba[0] !== 255 || thumbRgba[1] !== 255 || thumbRgba[2] !== 255) {
                    report.failures.push(cfg.name + ':' + state + ' non-white thumb=' + JSON.stringify(thumbRgba));
                }
                if (beforeContent !== 'none') {
                    report.failures.push(cfg.name + ':' + state + ' host ::before leaked: ' + beforeContent);
                }
            }
        }

        // 2. Entry groups Liquid: #weg-auto-database-grouping + .weg-switch + #weg-btn-new-group + iOS legacy data-wbo-ios-blur="on"
        for (const mode of ['dark', 'light']) {
            const weg = document.createElement('div');
            weg.className = 'weg-modal weg-ui-liquid ' + (mode === 'light' ? 'weg-theme-light' : 'weg-theme-dark') + ' wbo-touch-window';
            weg.setAttribute('data-wbo-liquid-palette', mode === 'light' ? 'paper' : 'frost');
            weg.setAttribute('data-wbo-ios-blur', 'on');
            weg.innerHTML = \`
                <input id="weg-auto-database-grouping" type="checkbox" class="wbo-switch-input weg-db-off" />
                <input type="checkbox" class="wbo-switch-input weg-db-on" checked />
                <button class="weg-switch weg-sw-off" aria-checked="false"><span class="weg-switch-thumb"></span></button>
                <button class="weg-switch is-on weg-sw-on" aria-checked="true"><span class="weg-switch-thumb"></span></button>
                <button id="weg-btn-new-group" class="weg-btn weg-btn-primary">新建分组</button>
                <button class="weg-btn weg-btn-neutral-ref">普通按钮</button>
                <button class="weg-btn weg-btn-primary weg-btn-real-primary">保存</button>
                <div class="weg-group-card"><div class="weg-group-header">组头</div></div>
                <div data-weg-stage-bar><span data-weg-stage-count>0</span></div>
            \`;
            stage.appendChild(weg);
            const parentBg = effectiveBg(weg);

            // #weg-auto-database-grouping OFF & ON
            for (const st of ['off', 'on']) {
                const el = weg.querySelector('.weg-db-' + st);
                const compTrack = composite(parseRgba(getComputedStyle(el).backgroundColor), parentBg);
                const thumb = parseRgba(getComputedStyle(el, '::after').backgroundColor);
                const cr = contrast(thumb, compTrack);
                if (cr < 3.0 || thumb[0] !== 255) report.failures.push('weg-auto-db-' + mode + ':' + st + ' cr=' + cr.toFixed(2) + ' thumb=' + JSON.stringify(thumb));
            }
            // .weg-switch OFF & ON
            for (const st of ['off', 'on']) {
                const el = weg.querySelector('.weg-sw-' + st);
                const compTrack = composite(parseRgba(getComputedStyle(el).backgroundColor), parentBg);
                const thumb = parseRgba(getComputedStyle(el.querySelector('.weg-switch-thumb')).backgroundColor);
                const cr = contrast(thumb, compTrack);
                if (cr < 3.0 || thumb[0] !== 255) report.failures.push('weg-switch-' + mode + ':' + st + ' cr=' + cr.toFixed(2));
            }
            // #weg-btn-new-group must match neutral button, NOT solid accent primary button
            const newGroupCs = getComputedStyle(weg.querySelector('#weg-btn-new-group'));
            const neutralCs = getComputedStyle(weg.querySelector('.weg-btn-neutral-ref'));
            const primaryCs = getComputedStyle(weg.querySelector('.weg-btn-real-primary'));
            if (newGroupCs.backgroundColor !== neutralCs.backgroundColor || newGroupCs.color !== neutralCs.color) {
                report.failures.push('weg-btn-new-group-' + mode + ' mismatch neutral: ' + newGroupCs.backgroundColor + ' vs ' + neutralCs.backgroundColor);
            }
            if (newGroupCs.backgroundColor === primaryCs.backgroundColor && newGroupCs.backgroundImage === primaryCs.backgroundImage) {
                report.failures.push('weg-btn-new-group-' + mode + ' still looks like primary solid block');
            }
            // iOS legacy data-wbo-ios-blur="on" on touch window must still be backdrop-filter: none
            const wegBf = getComputedStyle(weg).backdropFilter;
            if (wegBf !== 'none') report.failures.push('weg-ios-blur-leak-' + mode + ': ' + wegBf);

            // WB-03 stage bar hidden when no staged changes, visible when .has-staged-changes
            const stageBar = weg.querySelector('[data-weg-stage-bar]');
            if (getComputedStyle(stageBar).display !== 'none') {
                report.failures.push('weg-stage-bar-not-hidden-' + mode);
            }
            weg.classList.add('has-staged-changes');
            if (getComputedStyle(stageBar).display !== 'flex') {
                report.failures.push('weg-stage-bar-not-flex-' + mode);
            }
        }

        // 2b. Classic dark solid (non-liquid) .weg-modal: verify .weg-switch-thumb is pure white #ffffff (zero legacy dark override)
        for (const pal of ['', 'ink', 'warm', 'sakura', 'host', 'glacier', 'sage']) {
            const cWeg = document.createElement('div');
            cWeg.className = 'weg-modal weg-theme-dark';
            if (pal) cWeg.setAttribute('data-weg-palette', pal);
            cWeg.innerHTML = '<button class="weg-switch csw-off"><span class="weg-switch-thumb"></span></button><button class="weg-switch is-on csw-on"><span class="weg-switch-thumb"></span></button>';
            stage.appendChild(cWeg);
            const pBg = effectiveBg(cWeg);
            for (const st of ['off', 'on']) {
                const el = cWeg.querySelector('.csw-' + st);
                const compTrack = composite(parseRgba(getComputedStyle(el).backgroundColor), pBg);
                const thumb = parseRgba(getComputedStyle(el.querySelector('.weg-switch-thumb')).backgroundColor);
                const cr = contrast(thumb, compTrack);
                if (thumb[0] !== 255 || thumb[1] !== 255 || thumb[2] !== 255) {
                    report.failures.push('classic-dark-weg-thumb-' + (pal || 'default') + ':' + st + ' non-white=' + JSON.stringify(thumb));
                }
                if (cr < 3.0) {
                    report.failures.push('classic-dark-weg-contrast-' + (pal || 'default') + ':' + st + ' cr=' + cr.toFixed(2));
                }
            }
        }

        // 2c. Bare native #world_popup host DOM (NO .wbo-theme-* / NO .weg-modal ancestor) across light/pink/dark host themes
        const bareHosts = [
            { name: 'bare-host-light', bg: '#ffffff', fg: '#1f2329', quote: '#4a5568' },
            { name: 'bare-host-pink', bg: '#fdf2f6', fg: '#3a222b', quote: '#d66c96' },
            { name: 'bare-host-dark', bg: '#1a1c22', fg: '#e2e8f0', quote: '#8ab4f8' },
        ];
        for (const h of bareHosts) {
            const hostWrap = document.createElement('div');
            hostWrap.setAttribute('style', \`background:\${h.bg};color:\${h.fg};--SmartThemeQuoteColor:\${h.quote};\`);
            stage.appendChild(hostWrap);
            const pBg = parseRgba(getComputedStyle(hostWrap).backgroundColor);
            const probeDefs = [
                {
                    label: '.ng-off',
                    html: '<div id="weg-native-entry-controls"><button type="button" id="weg-native-group-manager" class="menu_button weg-native-entry-manager"><span class="weg-native-entry-label">管理分组</span></button><button type="button" id="weg-native-group-enabled" class="menu_button weg-native-entry-switch" role="switch" aria-checked="false"><span class="weg-native-visibility-label">分组</span><span class="weg-native-entry-track" aria-hidden="true"><span></span></span></button></div>',
                    selector: '#weg-native-group-enabled',
                },
                {
                    label: '.ng-on',
                    html: '<div id="weg-native-entry-controls"><button type="button" id="weg-native-group-manager" class="menu_button weg-native-entry-manager"><span class="weg-native-entry-label">管理分组</span></button><button type="button" id="weg-native-group-enabled" class="menu_button weg-native-entry-switch" role="switch" aria-checked="true"><span class="weg-native-visibility-label">分组</span><span class="weg-native-entry-track" aria-hidden="true"><span></span></span></button></div>',
                    selector: '#weg-native-group-enabled',
                },
                {
                    label: '.ne-off',
                    html: '<button type="button" class="weg-native-entry-switch ne-off" role="switch" aria-checked="false"><span class="weg-native-entry-track"><span></span></span></button>',
                    selector: '.ne-off',
                },
                {
                    label: '.ne-on',
                    html: '<button type="button" class="weg-native-entry-switch ne-on" role="switch" aria-checked="true"><span class="weg-native-entry-track"><span></span></span></button>',
                    selector: '.ne-on',
                },
            ];
            for (const probe of probeDefs) {
                hostWrap.innerHTML = probe.html;
                const track = hostWrap.querySelector(probe.selector + ' .weg-native-entry-track');
                const thumb = track.querySelector('span');
                const rawBg = parseRgba(getComputedStyle(track).backgroundColor);
                if (!rawBg || rawBg[3] === 0) {
                    report.failures.push(h.name + ':' + probe.label + ' track background is transparent!');
                    continue;
                }
                const compTrack = composite(rawBg, pBg);
                const thumbRgba = parseRgba(getComputedStyle(thumb).backgroundColor);
                const cr = contrast(thumbRgba, compTrack);
                if (thumbRgba[0] !== 255 || thumbRgba[1] !== 255 || thumbRgba[2] !== 255) {
                    report.failures.push(h.name + ':' + probe.label + ' non-white thumb=' + JSON.stringify(thumbRgba));
                }
                if (cr < 3.0) {
                    report.failures.push(h.name + ':' + probe.label + ' cr=' + cr.toFixed(2));
                }
            }
            hostWrap.remove();
        }

        // 3. Unthemed legacy popover (.wbo-qhub-popover.is-exclusion-view without .wbo-theme-light/.wbo-theme-dark)
        const legacyPop = document.createElement('div');
        legacyPop.className = 'wbo-qhub-popover is-exclusion-view';
        legacyPop.style.background = '#ffffff';
        legacyPop.innerHTML = \`
            <button class="wbo-qe-follow-switch qe-off" aria-checked="false"><span class="wbo-qe-switch-track"><span></span></span></button>
            <button class="wbo-qe-follow-switch qe-on" aria-checked="true"><span class="wbo-qe-switch-track"><span></span></span></button>
        \`;
        stage.appendChild(legacyPop);
        for (const st of ['off', 'on']) {
            const track = legacyPop.querySelector('.qe-' + st + ' .wbo-qe-switch-track');
            const thumb = track.querySelector('span');
            const compTrack = composite(parseRgba(getComputedStyle(track).backgroundColor), [255, 255, 255, 1]);
            const thumbRgba = parseRgba(getComputedStyle(thumb).backgroundColor);
            const cr = contrast(thumbRgba, compTrack);
            if (cr < 3.0 || thumbRgba[0] !== 255) report.failures.push('unthemed-legacy-qe-' + st + ' cr=' + cr.toFixed(2));
        }

        // 4. Dropdown mode isolation
        const ddWrap = document.createElement('div');
        ddWrap.setAttribute('data-wbo-dropdown-mode', 'pills');
        ddWrap.innerHTML = '<button class="wbo-ext-group-trigger">G</button><div class="wbo-dd-dir-list">D</div><div class="wbo-dd-group-backbar">B</div>';
        stage.appendChild(ddWrap);
        if (getComputedStyle(ddWrap.querySelector('.wbo-ext-group-trigger')).display !== 'none') report.failures.push('pills mode leaked ext trigger');
        if (getComputedStyle(ddWrap.querySelector('.wbo-dd-dir-list')).display !== 'none') report.failures.push('pills mode leaked dd-dir-list');

        ddWrap.setAttribute('data-wbo-dropdown-mode', 'external');
        if (getComputedStyle(ddWrap.querySelector('.wbo-dd-group-backbar')).display !== 'none') report.failures.push('external mode leaked backbar');

        ddWrap.setAttribute('data-wbo-dropdown-mode', 'drilldown');
        if (getComputedStyle(ddWrap.querySelector('.wbo-ext-group-trigger')).display !== 'none') report.failures.push('drilldown mode leaked ext trigger');

        // 5. WB-06 360px diffview-dimensions-bar no horizontal overflow
        const diffHost = document.createElement('div');
        diffHost.style.width = '360px';
        diffHost.innerHTML = \`
            <div class="wbo-diffview-dimensions-bar">
                <span class="wbo-diffview-dim-summary">对比维度：名称 / 关键词 / 启用状态 / 内容正文（长文本自动换行）</span>
                <span data-diff-syntax-slot><button type="button" style="white-space:nowrap;">语法定位</button></span>
            </div>
        \`;
        stage.appendChild(diffHost);
        const dimBar = diffHost.querySelector('.wbo-diffview-dimensions-bar');
        const slotCs = getComputedStyle(diffHost.querySelector('[data-diff-syntax-slot]'));
        if (dimBar.scrollWidth > dimBar.clientWidth + 1) report.failures.push('diffview-dimensions-bar overflow: ' + dimBar.scrollWidth + '>' + dimBar.clientWidth);
        if (slotCs.flexShrink !== '0') report.failures.push('data-diff-syntax-slot flexShrink=' + slotCs.flexShrink);

        // 6. Mobile editor picker .wbo-mp-popover neutral dark host surface & 6px pill alignment
        const mp = document.createElement('div');
        mp.className = 'wbo-modal wbo-mp-popover';
        mp.setAttribute('data-wbo-palette', 'host');
        mp.setAttribute('data-wbo-sampled-tone', 'dark');
        mp.setAttribute('data-wbo-editor-picker', '1');
        mp.innerHTML = '<button class="wbo-pill is-active" aria-pressed="true">全部</button><button class="wbo-pill-expand-btn">+</button>';
        stage.appendChild(mp);
        const mpBg = parseRgba(getComputedStyle(mp).backgroundColor);
        if (!mpBg || mpBg[0] !== mpBg[1] || mpBg[1] !== mpBg[2]) {
            report.failures.push('mp-popover dark host bg not neutral: ' + JSON.stringify(mpBg));
        }
        const pillRadius = getComputedStyle(mp.querySelector('.wbo-pill')).borderRadius;
        const expandRadius = getComputedStyle(mp.querySelector('.wbo-pill-expand-btn')).borderRadius;
        if (pillRadius !== '6px') report.failures.push('mp-popover .wbo-pill radius=' + pillRadius);
        if (expandRadius !== '6px') report.failures.push('mp-popover .wbo-pill-expand-btn radius=' + expandRadius);

        report.extraChecks.totalSwitchChecks = report.switchChecks.length;
        return report;
    })()`);

    console.log(`[wbo-b1-switch-contrast.browser] checked ${results.extraChecks.totalSwitchChecks} matrix switch states + weg/legacy/iOS/dropdown/diffview`);
    assert.deepEqual(results.failures, [], `Browser gate failures:\n${results.failures.join('\n')}`);
    console.log('[wbo-b1-switch-contrast.browser] PASS');
} finally {
    await cdp.close();
}
