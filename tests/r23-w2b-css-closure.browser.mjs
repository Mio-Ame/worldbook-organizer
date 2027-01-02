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
 * R23 W2b-D quantified before/after table for styles/60-responsive-media.css and styles/95-ui-liquid.css.
 * Baseline: origin/dev @ 76a2f85b9b67cf5cececb461c9b41487a8b5f66f (LF normalized).
 * Note: 95-ui-liquid.css adds R23-2 main-panel .wbo-group border contrast & R23-43 flat-mode anti-nested-card
 * rules while still achieving -71 net !important (-83 net combined with 60-responsive-media.css).
 */
const W2B_D_METRICS = [
    {
        file: 'styles/60-responsive-media.css',
        before: { bytes: 45023, selectors: 272, important: 281, hasRaw: 8, hasStripped: 7 },
        afterMax: { bytes: 44599, selectors: 267, important: 269, hasRaw: 8, hasStripped: 7 },
    },
    {
        file: 'styles/95-ui-liquid.css',
        before: { bytes: 109290, selectors: 373, important: 529, hasRaw: 0, hasStripped: 0 },
        afterMax: { bytes: 110488, selectors: 382, important: 458, hasRaw: 0, hasStripped: 0 },
    },
];

test('R23 W2b-D: 60/95 static metrics, dead-selector pruning, R23-2/3/43 contracts, and monotonic N2b ratchet', () => {
    let beforeImp = 0;
    let afterImp = 0;
    for (const row of W2B_D_METRICS) {
        const cur = measureCss(row.file);
        assert.ok(cur.bytes <= row.afterMax.bytes, `${row.file}: bytes ${cur.bytes} > ${row.afterMax.bytes}`);
        assert.ok(cur.selectors <= row.afterMax.selectors, `${row.file}: selectors ${cur.selectors} > ${row.afterMax.selectors}`);
        assert.ok(cur.important <= row.afterMax.important, `${row.file}: !important ${cur.important} > ${row.afterMax.important}`);
        assert.ok(cur.hasRaw <= row.afterMax.hasRaw, `${row.file}: raw :has( ${cur.hasRaw} > ${row.afterMax.hasRaw}`);
        assert.ok(cur.hasStripped <= row.afterMax.hasStripped, `${row.file}: stripped :has( ${cur.hasStripped} > ${row.afterMax.hasStripped}`);
        assert.doesNotMatch(readLf(row.file), /@layer\b/, `${row.file}: must not introduce global @layer`);
        beforeImp += row.before.important;
        afterImp += cur.important;
    }
    assert.equal(beforeImp, 810);
    assert.ok(afterImp <= 727 && afterImp < beforeImp, `Expected 60+95 !important <= 727, got ${afterImp}`);

    const css60 = readLf('styles/60-responsive-media.css');
    const css95 = readLf('styles/95-ui-liquid.css');

    // Pruned dead selectors stay removed
    for (const dead of ['.wbo-api-inline-info', '.wbo-acc-content-tools', '.wbo-acc-content-btns', '.wbo-acc-tool-btn', '.wbo-modal-minimize-btn', '.wbo-prop-grid']) {
        assert.equal(css60.includes(dead), false, `dead selector should stay pruned from 60-responsive-media.css: ${dead}`);
    }
    for (const dead of ['.wbo-dedup-title', '.wbo-modal-minimize-btn', '.wbo-external-ai-drawer', '.wbo-ai-pick-sec-head', '.wbo-replace-section-diff', '.wbo-cov-card', '.wbo-replace-content-head', '.wbo-acc-tool-btn', '.wbo-es-entry-list', '.wbo-tok-entry-list', '.wbo-dedup-group-list']) {
        assert.equal(css95.includes(dead), false, `dead selector should stay pruned from 95-ui-liquid.css: ${dead}`);
    }

    // R23-3: header-only touch selection prevention
    assert.match(css60, /\.wbo-group-header,\s*\n\.wbo-stitch-group-head-bar,\s*\n\.wbo-stitch-group-head\s*\{[^}]*user-select:\s*none;[^}]*-webkit-user-select:\s*none;[^}]*-webkit-touch-callout:\s*none;/s);

    // R23-2: main-panel liquid .wbo-group border contrast (no overflow:hidden)
    assert.match(css95, /\.wbo-manager-modal\.wbo-ui-liquid\.wbo-theme-light:not\(\[data-wbo-layout-mode="flat"\]\) \.wbo-group\s*\{/);
    assert.match(css95, /\.wbo-manager-modal\.wbo-ui-liquid:not\(\.wbo-theme-light\):not\(\[data-wbo-layout-mode="flat"\]\) \.wbo-group\s*\{[^}]*border-color:\s*rgba\(255,\s*255,\s*255,\s*0\.14\)\s*!important;/s);
    const groupBlocks = [...css95.matchAll(/\.wbo-group\s*\{([^}]*)\}/g)].map((m) => m[1]);
    for (const body of groupBlocks) {
        assert.doesNotMatch(body, /overflow(?:-[xy])?\s*:\s*hidden/i, '.wbo-group must never set overflow:hidden');
    }

    // R23-43: flat browsing liquid anti-nested-card
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid\[data-wbo-layout-mode="flat"\] \.wbo-book-preview\s*\{[^}]*background:\s*transparent\s*!important;/s);
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid\[data-wbo-layout-mode="flat"\] \.wbo-book-preview \.wbo-acc-item\s*\{[^}]*background:\s*transparent\s*!important;[^}]*border:\s*0\s*!important;[^}]*box-shadow:\s*none\s*!important;/s);

    // Protected guards & pill-shape linkage intact
    assert.match(css60, /:root\[data-wbo-pill-shape="pill"\]\s*\{\s*--wbo-dd-pill-radius:\s*999px;/);
    assert.match(css95, /@supports\s*\(-webkit-touch-callout:\s*none\)/);

    // Monotonic redline audit & ratchet invariants (strictly <= N2b, never exact ===)
    const audit = auditWboRedlines({ rootDir: ROOT, baseRef: 'HEAD' });
    assert.equal(audit.ok, true, `redline audit failed: ${audit.errors.join('; ')}`);
    assert.equal(audit.cssParenViolationCount, 0);
    assert.ok(
        Number.isInteger(MAX_NON_PROTECTED_IMPORTANT) && MAX_NON_PROTECTED_IMPORTANT > 0 && MAX_NON_PROTECTED_IMPORTANT <= 4980 && MAX_NON_PROTECTED_IMPORTANT < 5063,
        `Expected monotonic N2b ratchet <= 4980 (< 5063), got ${MAX_NON_PROTECTED_IMPORTANT}`,
    );
    assert.ok(audit.nonProtectedImportantCount <= MAX_NON_PROTECTED_IMPORTANT);
    assert.ok(audit.nonProtectedHasRawCount <= MAX_NON_PROTECTED_HAS_RAW);
    assert.ok(audit.nonProtectedHasStrippedCount <= MAX_NON_PROTECTED_HAS_STRIPPED);
});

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
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r23-w2b-close-'));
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
        const timer = setTimeout(() => reject(new Error(`CDP timeout: ${stderr}`)), 15000);
        proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
            const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
            if (m) { clearTimeout(timer); resolve(Number(m[1])); }
        });
        proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Exit ${code}: ${stderr}`)); });
    });

    const pages = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/json/list`, (res) => {
            let body = '';
            res.on('data', (c) => { body += c; });
            res.on('end', () => resolve(JSON.parse(body)));
        }).on('error', reject);
    });
    const target = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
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
            if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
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

function parseAlpha(colorStr) {
    if (!colorStr || colorStr === 'transparent') return 0;
    const rgba = String(colorStr).match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/i);
    if (rgba) return Number(rgba[1]);
    const srgb = String(colorStr).match(/color\([^/]+\/\s*([\d.]+)\)/i);
    if (srgb) return Number(srgb[1]);
    return 1;
}

test('R23 W2b-D Chromium closure: R23-2 group borders, R23-3 header-only no-select, R23-43 flat anti-nested-card, and 60/95 zero-regression across light/dark x liquid/classic x 390/1280', {
    skip: !BROWSER_BIN && 'Chrome/Edge/Chromium binary not available',
}, async () => {
    const cssBundle = [
        'styles/10-base-window.css', 'styles/20-manager-lists.css', 'styles/30-dropdown-select2.css',
        'styles/31-editor-dropdown.css', 'styles/40-organize-ai.css', 'styles/50-entry-browser.css',
        'styles/60-responsive-media.css', 'styles/70-accordion-editor.css', 'styles/80-quick-hub-picker.css',
        'styles/81-character-replace.css', 'styles/82-entry-search-modal.css', 'styles/82-quick-exclusions.css',
        'styles/83-token-inspector.css', 'styles/90-stitch-dedup.css', 'styles/90b-dedup-workbench.css',
        'styles/90c-stitch-ai.css', 'styles/91-workbench-contrast.css', 'styles/92-dedup-layout.css',
        'styles/93-compare-editor.css', 'styles/94-entry-differences.css', 'styles/95-ui-liquid.css',
    ].map(readLf).join('\n');

    const hostileCss = `
        body { font-size: 16px; color: #f0f; }
        button { background: #425; color: #ff0; border: 3px dashed #f00; padding: 12px 20px; }
        input[type="checkbox"]:checked { filter: drop-shadow(0 0 10px #0ff) !important; }
    `;

    const scenarios = [
        { name: 'light-liquid-classic-1280', theme: 'wbo-theme-light', ui: 'wbo-ui-liquid', layout: 'classic', w: 1280, h: 860, mobile: false },
        { name: 'dark-liquid-classic-1280', theme: 'wbo-theme-dark', ui: 'wbo-ui-liquid', layout: 'classic', w: 1280, h: 860, mobile: false },
        { name: 'light-liquid-flat-390', theme: 'wbo-theme-light', ui: 'wbo-ui-liquid', layout: 'flat', w: 390, h: 844, mobile: true },
        { name: 'dark-liquid-flat-390', theme: 'wbo-theme-dark', ui: 'wbo-ui-liquid', layout: 'flat', w: 390, h: 844, mobile: true },
        { name: 'dark-classic-flat-390', theme: 'wbo-theme-dark', ui: '', layout: 'flat', w: 390, h: 844, mobile: true },
        { name: 'light-classic-classic-1280', theme: 'wbo-theme-light', ui: '', layout: 'classic', w: 1280, h: 860, mobile: false },
    ];

    const page = await launchCdpPage(BROWSER_BIN);
    try {
        for (const sc of scenarios) {
            await page.send('Emulation.setDeviceMetricsOverride', {
                width: sc.w, height: sc.h, deviceScaleFactor: sc.mobile ? 2 : 1, mobile: sc.mobile,
            });
            const { frameTree } = await page.send('Page.getFrameTree');
            const html = `<!doctype html><html data-wbo-pill-shape="pill"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><style>${hostileCss}\n${cssBundle}</style></head><body class="${sc.theme === 'wbo-theme-dark' ? 'dark-mode' : ''}">
              <div class="wbo-modal wbo-manager-modal ${sc.theme} ${sc.ui}" data-wbo-layout-mode="${sc.layout}" data-wbo-palette="classic" data-wbo-liquid-palette="paper" style="position:relative;width:100%;max-width:760px;">
                <div class="wbo-modal-body">
                  <div class="wbo-groups-list">
                    <div class="wbo-group" id="g-custom" data-group-id="custom-1" style="--wbo-group-accent:#4f7cac;">
                      <div class="wbo-group-header" id="g-head"><button type="button" class="wbo-group-toggle"><span class="wbo-group-name">分组一</span></button></div>
                      <div class="wbo-group-body">
                        <div class="wbo-book-item">
                          <div class="wbo-book-row is-active"><button type="button" class="wbo-book-main">示例书</button></div>
                          <div class="wbo-book-preview" id="preview-box">
                            <div class="wbo-preview-head">共 2 条</div>
                            <div class="wbo-acc-list" id="acc-list">
                              <div class="wbo-acc-item" id="acc-1"><div class="wbo-acc-row">条目一</div><textarea class="wbo-textarea" id="acc-ta">正文可复制</textarea></div>
                              <div class="wbo-acc-item is-expanded" id="acc-2"><div class="wbo-acc-row">条目二</div></div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                    <div class="wbo-group" id="g-ungrouped" data-group-id="__ungrouped__"><div class="wbo-group-header">未分组</div></div>
                  </div>
                  <div class="wbo-es-book-card"><div class="wbo-es-book-head" id="es-head">搜索吸顶头</div><div class="wbo-es-entry-body" id="es-body">搜索正文可选</div></div>
                </div>
              </div>
              <div class="wbo-modal wbo-stitch-modal ${sc.theme} ${sc.ui}" data-wbo-palette="classic" data-wbo-liquid-palette="paper" style="position:relative;width:100%;max-width:760px;">
                <div class="wbo-stitch-pane">
                  <div class="wbo-stitch-group-head-bar" id="st-head-bar"><button type="button" class="wbo-stitch-group-head" id="st-head">缝合分组</button></div>
                  <div class="wbo-stitch-inline-preview" id="st-preview">缝合正文可选</div>
                </div>
              </div>
              <div class="select2-dropdown"><div class="wbo-dd-filter-bar wbo-global-dd-bar"><button type="button" class="wbo-dd-pill" id="dd-pill">分组</button></div></div>
            </body></html>`;
            await page.send('Page.setDocumentContent', { frameId: frameTree.frame.id, html });

            const v = await page.evalJs(`(() => {
                const cs = (id) => getComputedStyle(document.getElementById(id));
                return {
                    gCustom: {
                        borderW: cs('g-custom').borderTopWidth,
                        borderColor: cs('g-custom').borderTopColor,
                        overflow: cs('g-custom').overflow,
                        overflowY: cs('g-custom').overflowY,
                    },
                    gUngrouped: {
                        borderW: cs('g-ungrouped').borderTopWidth,
                        borderColor: cs('g-ungrouped').borderTopColor,
                    },
                    gHead: { select: cs('g-head').userSelect, bg: cs('g-head').backgroundColor },
                    stHeadBar: { select: cs('st-head-bar').userSelect, bg: cs('st-head-bar').backgroundColor },
                    stHead: { select: cs('st-head').userSelect },
                    esHead: { bg: cs('es-head').backgroundColor },
                    accTaSelect: cs('acc-ta').userSelect,
                    esBodySelect: cs('es-body').userSelect,
                    stPreviewSelect: cs('st-preview').userSelect,
                    preview: {
                        bg: cs('preview-box').backgroundColor,
                        borderR: cs('preview-box').borderRightWidth,
                        shadow: cs('preview-box').boxShadow,
                        radius: cs('preview-box').borderTopLeftRadius,
                    },
                    accListGap: cs('acc-list').gap,
                    acc1: {
                        bg: cs('acc-1').backgroundColor,
                        borderR: cs('acc-1').borderRightWidth,
                        borderB: cs('acc-1').borderBottomWidth,
                        radius: cs('acc-1').borderTopLeftRadius,
                        shadow: cs('acc-1').boxShadow,
                    },
                    acc2: {
                        borderR: cs('acc-2').borderRightWidth,
                        borderB: cs('acc-2').borderBottomWidth,
                        radius: cs('acc-2').borderTopLeftRadius,
                        shadow: cs('acc-2').boxShadow,
                    },
                    ddPillRadius: cs('dd-pill').borderRadius,
                };
            })()`);

            const isLiquid = sc.ui === 'wbo-ui-liquid';
            const isLight = sc.theme === 'wbo-theme-light';
            const isFlat = sc.layout === 'flat';

            // Never overflow:hidden on .wbo-group
            assert.notEqual(v.gCustom.overflow, 'hidden', `${sc.name}: .wbo-group overflow must not be hidden`);
            assert.notEqual(v.gCustom.overflowY, 'hidden', `${sc.name}: .wbo-group overflowY must not be hidden`);

            // R23-2: Main-panel liquid .wbo-group borders
            if (isLiquid && !isFlat) {
                assert.equal(v.gCustom.borderW, '1px', `${sc.name}: classic liquid .wbo-group keeps 1px border`);
                const customAlpha = parseAlpha(v.gCustom.borderColor);
                const ungAlpha = parseAlpha(v.gUngrouped.borderColor);
                if (isLight) {
                    assert.ok(customAlpha >= 0.35, `${sc.name}: light custom group border alpha >= 0.35, got ${v.gCustom.borderColor}`);
                    assert.ok(ungAlpha >= 0.22, `${sc.name}: light ungrouped border alpha >= 0.22, got ${v.gUngrouped.borderColor}`);
                } else {
                    assert.equal(v.gCustom.borderColor, 'rgba(255, 255, 255, 0.14)', `${sc.name}: dark main-panel group border expected 0.14`);
                    assert.equal(v.gUngrouped.borderColor, 'rgba(255, 255, 255, 0.14)', `${sc.name}: dark main-panel ungrouped border expected 0.14`);
                }
            } else if (isFlat) {
                assert.equal(v.gCustom.borderW, '0px', `${sc.name}: flat .wbo-group must have 0px outer border`);
            }

            // R23-43: Liquid flat preview & .wbo-acc-item de-nested
            if (isLiquid && isFlat) {
                assert.equal(parseAlpha(v.preview.bg), 0, `${sc.name}: flat liquid .wbo-book-preview bg must be transparent`);
                assert.equal(v.preview.borderR, '0px', `${sc.name}: flat liquid .wbo-book-preview no right border`);
                assert.equal(v.preview.shadow, 'none', `${sc.name}: flat liquid .wbo-book-preview no shadow`);
                assert.equal(v.accListGap, '0px', `${sc.name}: flat liquid .wbo-acc-list gap 0px`);
                assert.equal(parseAlpha(v.acc1.bg), 0, `${sc.name}: flat liquid .wbo-acc-item bg must be transparent`);
                assert.equal(v.acc1.borderR, '0px', `${sc.name}: flat liquid .wbo-acc-item no right card border`);
                assert.equal(v.acc1.borderB, '0px', `${sc.name}: flat liquid .wbo-acc-item no bottom card border`);
                assert.equal(v.acc1.radius, '0px', `${sc.name}: flat liquid .wbo-acc-item radius 0px`);
                assert.equal(v.acc1.shadow, 'none', `${sc.name}: flat liquid .wbo-acc-item no card shadow`);
                assert.equal(v.acc2.borderR, '0px', `${sc.name}: flat liquid expanded .wbo-acc-item no right card border`);
                assert.equal(v.acc2.radius, '0px', `${sc.name}: flat liquid expanded .wbo-acc-item radius 0px`);
                assert.equal(v.acc2.shadow, 'none', `${sc.name}: flat liquid expanded .wbo-acc-item no card shadow`);
            }

            // R23-3: Headers non-selectable; bodies & textareas remain selectable
            assert.equal(v.gHead.select, 'none', `${sc.name}: .wbo-group-header must be user-select: none`);
            assert.equal(v.stHeadBar.select, 'none', `${sc.name}: .wbo-stitch-group-head-bar must be user-select: none`);
            assert.equal(v.stHead.select, 'none', `${sc.name}: .wbo-stitch-group-head must be user-select: none`);
            assert.equal(v.accTaSelect, 'text', `${sc.name}: entry textarea must remain user-select: text`);
            assert.equal(v.esBodySelect, 'text', `${sc.name}: entry search body must remain user-select: text`);
            assert.equal(v.stPreviewSelect, 'text', `${sc.name}: stitch inline preview must remain user-select: text`);

            // Opaque sticky headers & pill-shape linkage preserved
            assert.equal(parseAlpha(v.gHead.bg), 1, `${sc.name}: .wbo-group-header must remain 100% opaque`);
            assert.equal(parseAlpha(v.stHeadBar.bg), 1, `${sc.name}: .wbo-stitch-group-head-bar must remain 100% opaque`);
            assert.equal(parseAlpha(v.esHead.bg), 1, `${sc.name}: .wbo-es-book-head must remain 100% opaque`);
            assert.equal(v.ddPillRadius, '999px', `${sc.name}: :root[data-wbo-pill-shape="pill"] linkage preserved`);
        }
    } finally {
        await page.close();
    }
});
