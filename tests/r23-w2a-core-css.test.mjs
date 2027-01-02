import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
    MAX_NON_PROTECTED_IMPORTANT,
    MAX_NON_PROTECTED_HAS_RAW,
    MAX_NON_PROTECTED_HAS_STRIPPED,
    auditWboRedlines,
} from '../scripts/audit-wbo-redlines.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readLf = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

function measureCss(rel) {
    const raw = readLf(rel);
    const bytes = Buffer.byteLength(raw, 'utf8');
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, '');
    const important = (stripped.match(/!important\b/gi) || []).length;
    const hasRaw = (raw.match(/:has\(/g) || []).length;
    const hasStripped = (stripped.match(/:has\(/g) || []).length;

    let selectors = 0;
    let buf = '';
    const stack = [];
    for (let i = 0; i < stripped.length; i += 1) {
        const ch = stripped[i];
        if (ch === '{') {
            const head = buf.trim().replace(/\s+/g, ' ');
            buf = '';
            if (/^@(?:media|supports|layer|container|keyframes|-webkit-keyframes)\b/.test(head)) {
                stack.push('at');
            } else {
                stack.push('rule');
                if (head && !head.startsWith('@')) {
                    let depth = 0;
                    let count = 1;
                    for (const c of head) {
                        if (c === '(' || c === '[') depth += 1;
                        else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
                        else if (c === ',' && depth === 0) count += 1;
                    }
                    selectors += count;
                }
            }
        } else if (ch === '}') {
            stack.pop();
            buf = '';
        } else {
            buf += ch;
        }
    }
    return { bytes, selectors, important, hasRaw, hasStripped };
}

/**
 * R23 W2a-D quantified before/after table for the 6 first-frame static stylesheets.
 * Baseline: origin/dev @ 1624d5d0d893d561a3650e4a0a42d3aed7a62dfd (LF normalized).
 * Note: R23-22 adds 3 !important (filter: none !important on .wbo-switch-input base/:checked/:disabled),
 * paid entirely from the dedup budget (-216 net across the 6 sheets).
 * R23 W3b-1 approved byte-only deltas vs W2a-D caps: 10 +238, 20 +335,
 * 40 +940, 50 +254 (native color orb/badge, resized footer, flat entry guide,
 * short segment labels). Preserve all selector/important/has caps and the net
 * reduction vs the W2a-D input baseline. W3b-2 approved only 10 +1807 and
 * 50 +109 bytes for explicit font, picker contrast/typography, and capsule
 * layout. Future changes must remain <= these caps.
 */
const W2A_D_METRICS = [
    {
        file: 'styles/10-base-window.css',
        before: { bytes: 221239, selectors: 1493, important: 1294, hasRaw: 3, hasStripped: 2 },
        afterMax: { bytes: 217656, selectors: 1456, important: 1211, hasRaw: 3, hasStripped: 2 },
    },
    {
        file: 'styles/20-manager-lists.css',
        before: { bytes: 77577, selectors: 504, important: 298, hasRaw: 4, hasStripped: 4 },
        afterMax: { bytes: 77230, selectors: 495, important: 272, hasRaw: 4, hasStripped: 4 },
    },
    {
        file: 'styles/40-organize-ai.css',
        before: { bytes: 30688, selectors: 208, important: 226, hasRaw: 0, hasStripped: 0 },
        afterMax: { bytes: 31430, selectors: 208, important: 208, hasRaw: 0, hasStripped: 0 },
    },
    {
        file: 'styles/50-entry-browser.css',
        before: { bytes: 59974, selectors: 393, important: 389, hasRaw: 5, hasStripped: 5 },
        afterMax: { bytes: 59776, selectors: 391, important: 343, hasRaw: 5, hasStripped: 5 },
    },
    {
        file: 'styles/70-accordion-editor.css',
        before: { bytes: 35747, selectors: 267, important: 242, hasRaw: 2, hasStripped: 2 },
        afterMax: { bytes: 35047, selectors: 255, important: 214, hasRaw: 2, hasStripped: 2 },
    },
    {
        file: 'styles/80-quick-hub-picker.css',
        before: { bytes: 26538, selectors: 176, important: 205, hasRaw: 0, hasStripped: 0 },
        afterMax: { bytes: 25810, selectors: 171, important: 190, hasRaw: 0, hasStripped: 0 },
    },
];

test('R23 W2a-D: 6 first-frame stylesheets satisfy quantified bytes/selectors/!important/:has( bounds', () => {
    let beforeBytes = 0;
    let afterBytes = 0;
    let beforeSel = 0;
    let afterSel = 0;
    let beforeImp = 0;
    let afterImp = 0;

    for (const row of W2A_D_METRICS) {
        const cur = measureCss(row.file);
        assert.ok(cur.bytes <= row.afterMax.bytes, `${row.file}: bytes ${cur.bytes} > ${row.afterMax.bytes}`);
        assert.ok(cur.selectors <= row.afterMax.selectors, `${row.file}: selectors ${cur.selectors} > ${row.afterMax.selectors}`);
        assert.ok(cur.important <= row.afterMax.important, `${row.file}: !important ${cur.important} > ${row.afterMax.important}`);
        assert.ok(cur.hasRaw <= row.afterMax.hasRaw, `${row.file}: raw :has( ${cur.hasRaw} > ${row.afterMax.hasRaw}`);
        assert.ok(cur.hasStripped <= row.afterMax.hasStripped, `${row.file}: stripped :has( ${cur.hasStripped} > ${row.afterMax.hasStripped}`);
        assert.doesNotMatch(readLf(row.file), /@layer\b/, `${row.file}: must not introduce global @layer`);

        beforeBytes += row.before.bytes;
        afterBytes += cur.bytes;
        beforeSel += row.before.selectors;
        afterSel += cur.selectors;
        beforeImp += row.before.important;
        afterImp += cur.important;
    }

    assert.equal(beforeBytes, 451763);
    assert.ok(afterBytes <= 446949 && afterBytes < beforeBytes, `Expected 6-sheet bytes <= 446949, got ${afterBytes}`);
    assert.equal(beforeSel, 3041);
    assert.ok(afterSel <= 2976 && afterSel < beforeSel, `Expected 6-sheet selectors <= 2976, got ${afterSel}`);
    assert.equal(beforeImp, 2654);
    assert.ok(afterImp <= 2438 && afterImp < beforeImp, `Expected 6-sheet !important <= 2438, got ${afterImp}`);
});

test('R23 W2a-D: R23-17 pill radius linkage, R23-22 switch filter:none, dead/dup pruning, protected guards, and monotonic N2a ratchet', () => {
    const css10 = readLf('styles/10-base-window.css');
    const css20 = readLf('styles/20-manager-lists.css');
    const css50 = readLf('styles/50-entry-browser.css');
    const css70 = readLf('styles/70-accordion-editor.css');
    const css80 = readLf('styles/80-quick-hub-picker.css');

    // R23-17 (B01): mobile editor picker pills & expand button follow --wbo-dd-pill-radius
    const mpPillBlock = css80.match(/\.wbo-mp-popover\[data-wbo-editor-picker\] \.wbo-pill\s*\{([^}]*)\}/)?.[1] || '';
    const mpExpBlock = css80.match(/\.wbo-mp-popover\[data-wbo-editor-picker\] \.wbo-pill-expand-btn\s*\{([^}]*)\}/)?.[1] || '';
    assert.match(mpPillBlock, /border-radius:\s*var\(--wbo-dd-pill-radius,\s*6px\)\s*!important;/);
    assert.doesNotMatch(mpPillBlock, /border-radius:\s*6px\s*!important;/);
    assert.match(mpExpBlock, /border-radius:\s*var\(--wbo-dd-pill-radius,\s*6px\)\s*!important;/);
    assert.doesNotMatch(mpExpBlock, /border-radius:\s*6px\s*!important;/);

    // R23-22: .wbo-switch-input common layer neutralizes host filter glow while preserving box-shadow
    const swBase = css10.match(/:is\(\.wbo-modal, \.wbo-theme-scope, \.weg-modal\) input\[type="checkbox"\]\.wbo-switch-input:not\(\[hidden\]\)\s*\{([^}]*)\}/)?.[1] || '';
    const swChecked = css10.match(/:is\(\.wbo-modal, \.wbo-theme-scope, \.weg-modal\) input\[type="checkbox"\]\.wbo-switch-input:not\(\[hidden\]\):checked\s*\{([^}]*)\}/)?.[1] || '';
    const swDisabled = css10.match(/:is\(\.wbo-modal, \.wbo-theme-scope, \.weg-modal\) input\[type="checkbox"\]\.wbo-switch-input:disabled\s*\{([^}]*)\}/)?.[1] || '';
    for (const [label, body] of [['base', swBase], [':checked', swChecked], [':disabled', swDisabled]]) {
        assert.match(body, /filter:\s*none\s*!important;/, `.wbo-switch-input ${label} must set filter: none !important`);
        assert.match(body, /-webkit-filter:\s*none;/, `.wbo-switch-input ${label} must set -webkit-filter: none`);
    }
    assert.match(swBase, /box-shadow:\s*inset\s+0 1px 2px/, '.wbo-switch-input base must keep normal inset box-shadow');

    // Pruned dead selectors stay removed
    for (const dead of [
        '.wbo-tool-select',
        '.wbo-diffview-scroll',
        '.wbo-top-layer-toast',
        '.wbo-diffview-content',
        '.wbo-modal-minimize-btn',
        '.wbo-db-preview-title',
        '.wbo-db-preview-tag',
        '.wbo-ios-blur-optin-row',
        '.wbo-ios-blur-warn',
        '.wbo-rescue-apply-btn',
        '.wbo-rescue-rec-tag',
    ]) {
        assert.equal(css10.includes(dead), false, `dead selector should stay pruned from 10-base-window.css: ${dead}`);
    }
    assert.equal(css50.includes('.wbo-import-disable-link'), false);
    for (const dead of ['.wbo-acc-content-tools', '.wbo-acc-content-btns', '.wbo-acc-tool-btn', '.wbo-acc-toolbar-left', '.wbo-prop-grid', '.wbo-acc-editor-grid']) {
        assert.equal(css70.includes(dead), false, `dead selector should stay pruned from 70-accordion-editor.css: ${dead}`);
    }
    for (const dead of ['.wbo-footer-confirm-first', '.wbo-mp-done-btn']) {
        assert.equal(css80.includes(dead), false, `dead selector should stay pruned from 80-quick-hub-picker.css: ${dead}`);
    }

    // Consolidated duplicate blocks stay single
    assert.equal((css10.match(/^#wbo-mp-list,\n#wbo-pop-list,\n\.wbo-mp-list\s*\{/gm) || []).length, 1);
    assert.equal((css10.match(/^\.wbo-ext-group-opt:focus-visible\s*\{/gm) || []).length, 1);
    assert.equal((css10.match(/^\.wbo-ext-group-footer\s*\{/gm) || []).length, 1);
    assert.equal((css20.match(/^\.wbo-pills-rail\s*\{/gm) || []).length, 1);
    assert.equal((css20.match(/^\.wbo-batch-io-modal \.wbo-modal-body\s*\{/gm) || []).length, 1);
    assert.equal((css20.match(/^\.wbo-batch-io-volume-btn\s*\{/gm) || []).length, 1);
    assert.equal((css50.match(/^\.wbo-star-btn\.is-pinned\s*\{/gm) || []).length, 1);

    // Protected guards preserved intact
    assert.match(css10, /@supports\s*\(-webkit-touch-callout:\s*none\)/);
    assert.match(css10, /content-visibility:\s*visible\b/);
    assert.match(css10, /\.wbo-stitch-regex-modal/);
    assert.match(css20, /content-visibility:\s*visible\b/);

    // Monotonic redline audit & ratchet invariants (never exact equality, so future waves can tighten further)
    const audit = auditWboRedlines({ rootDir: ROOT, baseRef: 'HEAD' });
    assert.equal(audit.ok, true, `redline audit failed: ${audit.errors.join('; ')}`);
    assert.equal(audit.cssParenViolationCount, 0);
    assert.ok(MAX_NON_PROTECTED_IMPORTANT <= 5063 && MAX_NON_PROTECTED_IMPORTANT < 5279, `Expected MAX_NON_PROTECTED_IMPORTANT <= 5063 (< 5279), got ${MAX_NON_PROTECTED_IMPORTANT}`);
    assert.ok(audit.nonProtectedImportantCount <= MAX_NON_PROTECTED_IMPORTANT);
    assert.ok(audit.nonProtectedHasRawCount <= MAX_NON_PROTECTED_HAS_RAW);
    assert.ok(audit.nonProtectedHasStrippedCount <= MAX_NON_PROTECTED_HAS_STRIPPED);
});

const CHROME_CANDIDATES = [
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

const CHROME_BIN = process.env.WBO_SKIP_BROWSER === '1'
    ? null
    : CHROME_CANDIDATES.find((candidate) => fs.existsSync(candidate)) || null;

test('R23 W2a-D: 6-matrix Chromium computed-style verification across core sheets under hostile ST CSS', {
    skip: !CHROME_BIN && 'Chrome/Edge/Chromium binary not available',
}, async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r23-w2a-core-'));
    const proc = spawn(CHROME_BIN, [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });

    let ws;
    try {
        const port = await new Promise((resolve, reject) => {
            let stderr = '';
            const timer = setTimeout(() => reject(new Error(`CDP timeout: ${stderr}`)), 15000);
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
                reject(new Error(`Browser exited (${code}): ${stderr}`));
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
        ws = new WebSocket(target.webSocketDebuggerUrl);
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

        const cssBundle = [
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

        const hostileCss = `
            body { font-size: 16px; color: #f0f; }
            button { background: #425; color: #ff0; border: 3px dashed #f00; border-radius: 2px; padding: 12px 20px; }
            input[type="checkbox"]:checked { filter: drop-shadow(0 0 10px #0ff) !important; }
        `;

        const matrices = [
            { name: 'light-classic-wide', theme: 'wbo-theme-light', ui: '', w: 1280, h: 860, mobile: false, pill: 'square' },
            { name: 'dark-classic-wide', theme: 'wbo-theme-dark', ui: '', w: 1280, h: 860, mobile: false, pill: 'pill' },
            { name: 'light-liquid-wide', theme: 'wbo-theme-light', ui: 'wbo-ui-liquid', w: 1280, h: 860, mobile: false, pill: 'square' },
            { name: 'dark-liquid-wide', theme: 'wbo-theme-dark', ui: 'wbo-ui-liquid', w: 1280, h: 860, mobile: false, pill: 'pill' },
            { name: 'dark-classic-narrow', theme: 'wbo-theme-dark', ui: '', w: 390, h: 844, mobile: true, pill: 'square' },
            { name: 'light-liquid-narrow', theme: 'wbo-theme-light', ui: 'wbo-ui-liquid', w: 390, h: 844, mobile: true, pill: 'pill' },
        ];

        for (const m of matrices) {
            await send('Emulation.setDeviceMetricsOverride', {
                width: m.w, height: m.h, deviceScaleFactor: m.mobile ? 2 : 1, mobile: m.mobile,
            });
            const { frameTree } = await send('Page.getFrameTree');
            const html = `<!doctype html><html data-wbo-pill-shape="${m.pill}"><head><meta charset="utf-8" /><style>${hostileCss}\n${cssBundle}</style></head><body class="${m.theme === 'wbo-theme-dark' ? 'dark-mode' : ''}">
                <div class="wbo-modal wbo-manager-modal ${m.theme} ${m.ui}" data-wbo-palette="default" style="position:relative;width:100%;max-width:720px;">
                    <div class="wbo-modal-header"><div class="wbo-modal-title" id="c-title">管理</div></div>
                    <div class="wbo-modal-body">
                        <label class="wbo-tool-switch"><input type="checkbox" checked id="c-tsw-in" /><span class="wbo-switch-track"></span></label>
                        <input type="checkbox" class="wbo-switch-input" id="c-sw-on" checked />
                        <div class="wbo-group"><div class="wbo-group-header" id="c-sticky-grp">分组</div></div>
                        <div class="wbo-es-book-head" id="c-sticky-es">搜索头</div>
                        <div>
                            <button type="button" class="wbo-btn" id="c-btn">按钮</button>
                            <button type="button" class="wbo-preset-chip" id="c-preset">预设</button>
                            <button type="button" class="wbo-star-btn is-pinned" id="c-star">★</button>
                            <button type="button" class="wbo-acc-mini-btn" id="c-acc-mini">复制</button>
                        </div>
                    </div>
                </div>
                <div class="wbo-modal wbo-mp-popover ${m.theme}" data-wbo-editor-picker="1" style="position:relative;">
                    <div class="wbo-pills-rail"><div class="wbo-pills" id="wbo-mp-pills"><button type="button" class="wbo-pill" id="c-ep-pill">分组</button></div><button type="button" class="wbo-pill-expand-btn" id="c-ep-exp">▾</button></div>
                </div>
            </body></html>`;
            await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html });

            const out = await send('Runtime.evaluate', {
                expression: `(() => {
                    const cs = (id) => getComputedStyle(document.getElementById(id));
                    return {
                        titleOverflow: cs('c-title').textOverflow,
                        tswPos: cs('c-tsw-in').position,
                        tswWidth: cs('c-tsw-in').width,
                        swFilter: cs('c-sw-on').filter,
                        swShadow: cs('c-sw-on').boxShadow,
                        stickyGrpBg: cs('c-sticky-grp').backgroundColor,
                        stickyEsBg: cs('c-sticky-es').backgroundColor,
                        btnDisplay: cs('c-btn').display,
                        btnAlign: cs('c-btn').alignItems,
                        presetAlign: cs('c-preset').alignItems,
                        starOpacity: cs('c-star').opacity,
                        accMiniH: cs('c-acc-mini').height,
                        epPillRadius: cs('c-ep-pill').borderRadius,
                        epExpRadius: cs('c-ep-exp').borderRadius,
                    };
                })()`,
                returnByValue: true,
            });
            const v = out.result.value;
            const expectedRadius = m.pill === 'pill' ? '999px' : '6px';
            assert.equal(v.titleOverflow, 'ellipsis', `${m.name}: modal title ellipsis`);
            assert.equal(v.tswPos, 'absolute', `${m.name}: tool-switch hidden input stays absolute`);
            assert.equal(v.tswWidth, '1px', `${m.name}: tool-switch hidden input stays 1px`);
            assert.equal(v.swFilter, 'none', `${m.name}: R23-22 switch filter:none`);
            assert.match(v.swShadow, /inset/, `${m.name}: R23-22 switch keeps inset box-shadow`);
            assert.doesNotMatch(v.stickyGrpBg, /rgba\([^,]+,[^,]+,[^,]+,\s*0(?:\.\d+)?\)/, `${m.name}: group sticky header opaque`);
            assert.doesNotMatch(v.stickyEsBg, /rgba\([^,]+,[^,]+,[^,]+,\s*0(?:\.\d+)?\)/, `${m.name}: entry search sticky header opaque`);
            assert.equal(v.btnDisplay, 'inline-flex', `${m.name}: .wbo-btn display`);
            assert.equal(v.btnAlign, 'center', `${m.name}: .wbo-btn align-items`);
            assert.equal(v.presetAlign, 'center', `${m.name}: 40-organize-ai .wbo-preset-chip align-items`);
            assert.equal(v.starOpacity, '1', `${m.name}: 50-entry-browser .wbo-star-btn.is-pinned opacity`);
            assert.equal(v.accMiniH, '24px', `${m.name}: 70-accordion-editor .wbo-acc-mini-btn height`);
            assert.equal(v.epPillRadius, expectedRadius, `${m.name}: R23-17 mobile editor pill radius`);
            assert.equal(v.epExpRadius, expectedRadius, `${m.name}: R23-17 mobile editor expand radius`);
        }
    } finally {
        try { ws?.close(); } catch { /* ignore */ }
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
        await new Promise((r) => setTimeout(r, 150));
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
});
