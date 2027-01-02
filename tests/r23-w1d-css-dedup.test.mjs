import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import {
    MAX_NON_PROTECTED_HAS_RAW,
    MAX_NON_PROTECTED_HAS_STRIPPED,
    MAX_NON_PROTECTED_IMPORTANT,
    auditWboRedlines,
    countCssHasOccurrences,
    findCssParenViolations,
} from '../scripts/audit-wbo-redlines.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const readLf = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

function countCssSelectors(css) {
    const s = css.replace(/\/\*[\s\S]*?\*\//g, '');
    let count = 0;
    let buf = '';
    const stack = [];
    for (let i = 0; i < s.length; i += 1) {
        const ch = s[i];
        if (ch === '{') {
            const header = buf.trim();
            buf = '';
            if (header.startsWith('@')) {
                stack.push({ at: true });
            } else {
                stack.push({ at: false });
                count += header.split(',').map((x) => x.trim()).filter(Boolean).length;
            }
        } else if (ch === '}') {
            buf = '';
            stack.pop();
        } else if (ch === ';' && (!stack.length || stack[stack.length - 1].at)) {
            buf = '';
        } else {
            buf += ch;
        }
    }
    return count;
}

/**
 * R23 W1-D Quantitative Baseline vs After Table (11 on-demand CSS stylesheets).
 * Baseline ref: origin/dev @ d420ae7dd632f1d8badfd5023c1b961507f4d47a (LF git blobs).
 * Whole-repo non-protected !important: 5505 -> 5279 (-226).
 * Non-protected :has(: raw 31 -> 31, stripped 29 -> 29 (non-increasing).
 * R23 W3b-2 approved byte-only increments for favorite sheet / split sizing:
 * 90 +186, 93 +101 against the W1-D after caps. 93 exceeds its historical
 * pre-wave byte count by 90 solely for the authorized layout; preserve its
 * explicit new cap and every selector/important/has ceiling and net reduction.
 */
export const R23_W1D_METRICS_TABLE = Object.freeze([
    Object.freeze({ file: 'styles/90-stitch-dedup.css',        before: { bytes: 178348, selectors: 982, important: 1208, hasRaw: 0, hasStripped: 0 }, after: { bytes: 171620, selectors: 949, important: 1023, hasRaw: 0, hasStripped: 0 } }),
    Object.freeze({ file: 'styles/90b-dedup-workbench.css',    before: { bytes:  13635, selectors:  86, important:   34, hasRaw: 0, hasStripped: 0 }, after: { bytes:  13112, selectors:  84, important:   26, hasRaw: 0, hasStripped: 0 } }),
    Object.freeze({ file: 'styles/90c-stitch-ai.css',          before: { bytes:  20792, selectors: 130, important:   70, hasRaw: 0, hasStripped: 0 }, after: { bytes:  20326, selectors: 126, important:   54, hasRaw: 0, hasStripped: 0 } }),
    Object.freeze({ file: 'styles/91-workbench-contrast.css',  before: { bytes:   9320, selectors:  42, important:   12, hasRaw: 0, hasStripped: 0 }, after: { bytes:   9320, selectors:  42, important:   12, hasRaw: 0, hasStripped: 0 } }),
    Object.freeze({ file: 'styles/92-dedup-layout.css',        before: { bytes:   4990, selectors:  32, important:   10, hasRaw: 0, hasStripped: 0 }, after: { bytes:   4780, selectors:  29, important:    9, hasRaw: 0, hasStripped: 0 } }),
    Object.freeze({ file: 'styles/93-compare-editor.css',      before: { bytes:   8248, selectors:  44, important:   55, hasRaw: 4, hasStripped: 4 }, after: { bytes:   8338, selectors:  44, important:   54, hasRaw: 4, hasStripped: 4 } }),
    Object.freeze({ file: 'styles/94-entry-differences.css',   before: { bytes:   2850, selectors:  19, important:    0, hasRaw: 0, hasStripped: 0 }, after: { bytes:   2850, selectors:  19, important:    0, hasRaw: 0, hasStripped: 0 } }),
    Object.freeze({ file: 'styles/81-character-replace.css',   before: { bytes:  63504, selectors: 468, important:  107, hasRaw: 3, hasStripped: 3 }, after: { bytes:  59460, selectors: 419, important:  105, hasRaw: 3, hasStripped: 3 } }),
    Object.freeze({ file: 'styles/82-entry-search-modal.css',  before: { bytes:  14493, selectors: 100, important:   78, hasRaw: 0, hasStripped: 0 }, after: { bytes:  14394, selectors: 100, important:   69, hasRaw: 0, hasStripped: 0 } }),
    Object.freeze({ file: 'styles/82-quick-exclusions.css',    before: { bytes:  11112, selectors:  94, important:   35, hasRaw: 0, hasStripped: 0 }, after: { bytes:  10943, selectors:  92, important:   33, hasRaw: 0, hasStripped: 0 } }),
    Object.freeze({ file: 'styles/83-token-inspector.css',     before: { bytes:  21837, selectors: 182, important:   11, hasRaw: 0, hasStripped: 0 }, after: { bytes:  21815, selectors: 182, important:    9, hasRaw: 0, hasStripped: 0 } }),
]);

test('R23 W1-D: quantitative before/after metrics for all 11 on-demand CSS sheets stay non-regressing and monotonic', () => {
    let totalBeforeBytes = 0;
    let totalAfterBytes = 0;
    let totalBeforeSel = 0;
    let totalAfterSel = 0;
    let totalBeforeImp = 0;
    let totalAfterImp = 0;

    for (const row of R23_W1D_METRICS_TABLE) {
        const raw = readLf(row.file);
        const bytes = Buffer.byteLength(raw, 'utf8');
        const selectors = countCssSelectors(raw);
        const important = (raw.match(/!important/g) || []).length;
        const has = countCssHasOccurrences(raw);

        assert.ok(bytes <= row.after.bytes, `${row.file} bytes ${bytes} exceeded W1-D ceiling ${row.after.bytes}`);
        const baselineByteAllowance = row.file === 'styles/93-compare-editor.css' ? 90 : 0;
        assert.ok(bytes <= row.before.bytes + baselineByteAllowance, `${row.file} bytes ${bytes} regressed above approved baseline ${row.before.bytes + baselineByteAllowance}`);
        assert.ok(selectors <= row.after.selectors, `${row.file} selectors ${selectors} exceeded W1-D ceiling ${row.after.selectors}`);
        assert.ok(important <= row.after.important, `${row.file} !important ${important} exceeded W1-D ceiling ${row.after.important}`);
        assert.ok(has.raw <= row.before.hasRaw, `${row.file} :has( raw ${has.raw} regressed above ${row.before.hasRaw}`);
        assert.ok(has.stripped <= row.before.hasStripped, `${row.file} :has( stripped ${has.stripped} regressed above ${row.before.hasStripped}`);
        assert.equal(findCssParenViolations(raw).length, 0, `${row.file} must have 0 CSS parenthesis violations`);
        assert.doesNotMatch(raw, /@layer\b/i, `${row.file} must not introduce global @layer`);

        totalBeforeBytes += row.before.bytes;
        totalAfterBytes += bytes;
        totalBeforeSel += row.before.selectors;
        totalAfterSel += selectors;
        totalBeforeImp += row.before.important;
        totalAfterImp += important;
    }

    assert.equal(totalBeforeBytes, 349129);
    assert.ok(totalAfterBytes <= 336958 && totalAfterBytes < totalBeforeBytes, `Expected total bytes <= 336958, got ${totalAfterBytes}`);
    assert.equal(totalBeforeSel, 2179);
    assert.ok(totalAfterSel <= 2086 && totalAfterSel < totalBeforeSel, `Expected total selectors <= 2086, got ${totalAfterSel}`);
    assert.equal(totalBeforeImp, 1620);
    assert.ok(totalAfterImp <= 1394 && totalAfterImp < totalBeforeImp, `Expected total !important <= 1394, got ${totalAfterImp}`);
});

test('R23 W1-D: dead rules pruned, duplicate blocks consolidated, read-only compatibility tail preserved, and redline ratchet tightened', () => {
    const css90 = readLf('styles/90-stitch-dedup.css');
    const css90b = readLf('styles/90b-dedup-workbench.css');
    const css90c = readLf('styles/90c-stitch-ai.css');
    const css92 = readLf('styles/92-dedup-layout.css');
    const css81 = readLf('styles/81-character-replace.css');
    const css82qe = readLf('styles/82-quick-exclusions.css');

    // Pruned dead selectors in 90-stitch-dedup.css
    for (const dead of [
        '.wbo-stitch-draft-footer',
        '.wbo-stitch-win-max',
        '.wbo-stitch-strip-sep',
        '.wbo-stitch-fav-undo',
        '.wbo-stitch-entry-num-meta',
        '.wbo-stitch-badge-slot',
        '.wbo-stitch-entry-preview',
        '.wbo-stitch-dot',
        '.wbo-stitch-group-drag-grip',
        '.wbo-stitch-fs-textarea',
        '.wbo-fav-lib-item-main',
        '.wbo-fav-lib-writebar',
    ]) {
        assert.equal(css90.includes(dead), false, `dead selector should stay pruned from 90-stitch-dedup.css: ${dead}`);
    }

    // W2b-D deferred compatibility tail items (guarded by read-only cross-domain tests)
    assert.match(css90, /\.wbo-stitch-rules-popover\s*\{/, 'keep .wbo-stitch-rules-popover for read-only tests until W2b-D');
    assert.match(css90, /\.wbo-stitch-ie-content-label\s*\{/, 'keep .wbo-stitch-ie-content-label for read-only tests until W2b-D');

    // 90b / 92 / 90c / 82qe dedup & specificity preservation
    assert.equal(css90b.includes('.wbo-dedup-topbar > [data-dedup-close]'), false, 'dead dedup topbar close selector pruned');
    assert.match(css90b, /\.wbo-dedup-root \.wbo-dedup-intro\s*\{[^}]*align-items:\s*flex-start;[^}]*text-align:\s*left;/s);
    assert.equal(css92.includes('.wbo-dedup-threshold-pill '), false);
    assert.equal(css92.includes('.wbo-dedup-threshold-pill.'), false);
    assert.equal(css92.includes('.wbo-dedup-threshold-pill['), false);
    assert.equal((css90c.match(/\.wbo-stai-cfg-modal-foot\s*\{/g) || []).length, 1, '90c cfg modal foot merged into single rule');
    assert.doesNotMatch(css90c, /\.wbo-stai-cfg-modal-foot\s*\{[^}]*padding-top:\s*2px;/s, 'shadowed padding-top: 2px removed');
    assert.equal(css82qe.includes('.wbo-qe-scope-pane[hidden]'), false, 'redundant .wbo-qe-scope-pane[hidden] removed');
    assert.match(css82qe, /@supports \(-webkit-touch-callout: none\)/, 'iOS GPU guard preserved');

    // 81-character-replace.css dead selectors pruned & duplicate root blocks merged
    for (const dead of [
        '.wbo-replace-history-note',
        '.wbo-replace-content-head',
        '.wbo-replace-greeting-only',
        '.wbo-replace-script-only',
        '.wbo-replace-section-diff',
        '.wbo-greeting-reader',
        '.wbo-greeting-line',
        '.wbo-replace-pair-actions',
        '.wbo-greeting-selector-copy',
    ]) {
        assert.equal(css81.includes(dead), false, `dead selector should stay pruned from 81-character-replace.css: ${dead}`);
    }
    for (const singleRootSel of [
        /^\.wbo-replace-section-group\s*\{/gm,
        /^\.wbo-replace-section-group > summary\s*\{/gm,
        /^\.wbo-greeting-navigation\s*\{/gm,
        /^\.wbo-greeting-step\s*\{/gm,
        /^\.wbo-greeting-jump\s*\{/gm,
        /^\.wbo-greeting-options\s*\{/gm,
        /^\.wbo-replace-compare-tools\s*\{/gm,
    ]) {
        assert.equal((css81.match(singleRootSel) || []).length, 1, `expected single consolidated root rule for ${singleRootSel}`);
    }

    // Redline audit & monotonic ratchet invariants (W1-D lowered ceiling to 5279; subsequent waves may only tighten further)
    const audit = auditWboRedlines({ rootDir: ROOT, baseRef: 'HEAD' });
    assert.equal(audit.ok, true, `redline audit failed: ${audit.errors.join('; ')}`);
    assert.equal(audit.cssParenViolationCount, 0);
    assert.ok(
        Number.isInteger(MAX_NON_PROTECTED_IMPORTANT) && MAX_NON_PROTECTED_IMPORTANT > 0 && MAX_NON_PROTECTED_IMPORTANT <= 5279,
        `Expected monotonic W1-D ratchet <= 5279, got ${MAX_NON_PROTECTED_IMPORTANT}`,
    );
    assert.ok(audit.nonProtectedImportantCount < 5505, `Expected !important < 5505, got ${audit.nonProtectedImportantCount}`);
    assert.ok(audit.nonProtectedImportantCount <= MAX_NON_PROTECTED_IMPORTANT);
    assert.ok(audit.nonProtectedHasRawCount <= MAX_NON_PROTECTED_HAS_RAW);
    assert.ok(audit.nonProtectedHasStrippedCount <= MAX_NON_PROTECTED_HAS_STRIPPED);
});

const CHROME_CANDIDATES = [
    process.env.WBO_CHROMIUM,
    process.env.CHROMIUM_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
].filter(Boolean);

const CHROME_BIN = process.env.WBO_SKIP_BROWSER === '1'
    ? null
    : CHROME_CANDIDATES.find((candidate) => fs.existsSync(candidate));

test('R23 W1-D: Chromium computed-style regression across Workbench/Search/Replace/Exclusions/Token (light/dark x liquid/classic x narrow/wide)', {
    skip: !CHROME_BIN && 'Chromium/Chrome/Edge binary not available in this environment',
}, async () => {
    const hostileStCss = `
:root {
  --SmartThemeBodyColor: #22262e;
  --SmartThemeBlurTintColor: rgba(245, 244, 240, 0.85);
  --SmartThemeBorderColor: rgba(34, 38, 46, 0.2);
  --SmartThemeQuoteColor: #5a7fa0;
  --mainFontSize: 15px;
}
body { margin: 0; font-family: system-ui, sans-serif; color: #222; background: #eee; }
button { background: #666; color: #fff; border: 2px solid #333; padding: 8px 14px; border-radius: 3px; font-size: 16px; min-height: 40px; margin: 4px; }
input, select, textarea { background: #ddd; color: #111; border: 2px solid #444; padding: 6px; font-size: 16px; margin: 4px; }
label { margin: 6px; padding: 4px; }
dialog.popup { text-align: center; }
`;
    const sheets = [
        'styles/10-base-window.css',
        'styles/20-manager-lists.css',
        'styles/40-organize-ai.css',
        'styles/50-entry-browser.css',
        'styles/60-responsive-media.css',
        'styles/70-accordion-editor.css',
        'styles/80-quick-hub-picker.css',
        'styles/81-character-replace.css',
        'styles/82-entry-search-modal.css',
        'styles/82-quick-exclusions.css',
        'styles/83-token-inspector.css',
        'styles/90-stitch-dedup.css',
        'styles/90b-dedup-workbench.css',
        'styles/90c-stitch-ai.css',
        'styles/91-workbench-contrast.css',
        'styles/92-dedup-layout.css',
        'styles/93-compare-editor.css',
        'styles/94-entry-differences.css',
        'styles/95-ui-liquid.css',
    ];
    const combinedCss = [hostileStCss, ...sheets.map(readLf)].join('\n/* === SHEET === */\n');

    const buildDoc = (theme, liquid, palette) => {
        const cls = `wbo-modal ${theme} ${liquid}`.trim();
        const pal = `data-wbo-palette="${palette}"`;
        return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>${combinedCss}</style></head><body>
<div class="${cls} wbo-stitch-modal" ${pal} style="position:relative;width:760px;height:640px;">
  <div class="wbo-stitch-root">
    <div class="wbo-stitch-panes">
      <div class="wbo-stitch-pane" data-stitch-pane="left">
        <div class="wbo-stitch-pane-head">
          <div style="display:block;"><button type="button" class="wbo-stitch-chip-btn" id="p-chip">筛选</button></div>
          <button type="button" class="wbo-stitch-menu-item" id="p-menu">菜单</button>
        </div>
        <div class="wbo-stitch-list-tray">
          <div class="wbo-stitch-group-head-bar" id="p-st-sticky"><button type="button" class="wbo-stitch-group-head">核心组</button></div>
        </div>
      </div>
    </div>
  </div>
</div>
<div class="${cls} wbo-stitch-modal wbo-dedup-modal" ${pal} style="position:relative;width:640px;height:520px;">
  <div class="wbo-dedup-root">
    <div class="wbo-dedup-topbar">
      <div class="wbo-dedup-threshold-pills"><button type="button" class="wbo-dedup-threshold-btn is-active" id="p-dd-th">60%</button></div>
    </div>
    <div class="wbo-dedup-body is-unscanned">
      <div class="wbo-empty-state wbo-dedup-intro" id="p-dd-intro"><p>说明</p></div>
      <div class="wbo-dedup-book-row" id="p-dd-row">书</div>
    </div>
  </div>
</div>
<div class="${cls} wbo-stitch-ai-modal" ${pal} style="position:relative;width:600px;height:520px;">
  <div class="wbo-stai-root">
    <div class="wbo-stai-footer"><button type="button" class="wbo-stitch-chip-btn wbo-stai-footer-sec" id="p-ai-sec">复制</button><button type="button" class="wbo-stitch-chip-btn is-primary wbo-stai-footer-pri" id="p-ai-pri">运行</button></div>
    <div class="wbo-stai-cfg-modal-foot" id="p-ai-foot"><button type="button" class="wbo-stitch-chip-btn">保存</button></div>
  </div>
</div>
<div class="${cls} wbo-diffview-modal" ${pal} style="position:relative;width:760px;height:520px;">
  <div class="wbo-diffview-root">
    <div class="wbo-diffview-editor-stage"><div class="wbo-diffview-backdrop" id="p-df-bd">正文</div></div>
  </div>
</div>
<div class="${cls} wbo-replace-comparison" ${pal} style="position:relative;width:720px;height:620px;">
  <div class="wbo-replace-segment-tabs" id="p-rp-tabs"><button type="button" class="wbo-replace-segment-tab" aria-selected="true">开场白</button></div>
  <div class="wbo-greeting-view">
    <div class="wbo-greeting-toolbar" id="p-rp-tb">
      <div class="wbo-greeting-navigation" id="p-rp-nav"><button type="button" class="wbo-greeting-step" id="p-rp-step">‹</button><button type="button" class="wbo-greeting-selector" id="p-rp-sel">首条</button><button type="button" class="wbo-greeting-step">›</button></div>
      <div class="wbo-greeting-jump" id="p-rp-jump"><input type="text"><div class="wbo-greeting-options" id="p-rp-opts"><button type="button" class="wbo-greeting-option">选项</button></div></div>
    </div>
    <div class="wbo-replace-compare-tools" id="p-rp-tools">工具</div>
    <div class="wbo-greeting-difftext"><span class="wbo-diff-hl-line is-add" id="p-rp-hl">新增</span></div>
  </div>
  <details class="wbo-replace-section-group" open id="p-rp-grp"><summary id="p-rp-sum"><span>设定</span></summary></details>
</div>
<div class="wbo-modal-overlay wbo-es-overlay" style="position:relative;display:block;">
  <div class="${cls} wbo-es-window" ${pal} style="position:relative;width:640px;height:480px;">
    <div class="wbo-es-book-head" id="p-es-sticky">
      <div class="wbo-es-book-actions"><button type="button" class="wbo-es-icon-act" id="p-es-icon"><svg></svg></button></div>
    </div>
    <details class="wbo-es-entry"><div class="wbo-es-entry-body-wrap" id="p-es-closed">隐藏</div></details>
  </div>
</div>
<div class="wbo-qhub-popover is-exclusion-view ${theme} ${liquid}" ${pal} id="p-qe-pop" style="position:relative;width:340px;">
  <button type="button" class="wbo-qe-close" id="p-qe-close">×</button>
  <div class="wbo-qe-scope-pane" hidden id="p-qe-hidden">隐藏</div>
</div>
<div class="wbo-modal-overlay wbo-tok-overlay" style="position:relative;display:block;">
  <div class="${cls} wbo-tok-modal" ${pal} style="position:relative;">
    <label class="wbo-tok-disabled-toggle" id="p-tok-dis"><input type="checkbox">显示禁用</label>
    <div class="wbo-tok-book-head" id="p-tok-head">书头</div>
  </div>
</div>
</body></html>`;
    };

    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r23-w1d-test-'));
    const proc = spawn(CHROME_BIN, [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        `--user-data-dir=${userDataDir}`,
        '--remote-debugging-port=0',
        '--window-size=1280,900',
        'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let ws;
    try {
        const wsUrl = await new Promise((resolveUrl, rejectUrl) => {
            let stderr = '';
            const timer = setTimeout(() => rejectUrl(new Error(`Chromium CDP timeout: ${stderr}`)), 15000);
            proc.stderr.on('data', (chunk) => {
                stderr += chunk.toString();
                const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
                if (m) { clearTimeout(timer); resolveUrl(m[1]); }
            });
            proc.on('exit', (code) => { clearTimeout(timer); rejectUrl(new Error(`Chromium exited ${code}: ${stderr}`)); });
        });
        const port = new URL(wsUrl).port;
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const page = targets.find((t) => t.type === 'page') || targets[0];
        ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((res, rej) => {
            ws.addEventListener('open', res, { once: true });
            ws.addEventListener('error', rej, { once: true });
        });
        let seq = 0;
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
        const send = (method, params = {}) => new Promise((res, rej) => {
            const id = ++seq;
            pending.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
        });
        await send('Page.enable');
        await send('Runtime.enable');
        const { frameTree } = await send('Page.getFrameTree');
        const frameId = frameTree.frame.id;

        const matrix = [
            { name: 'light-classic-wide', theme: 'wbo-theme-light', liquid: '', palette: 'classic', w: 1280, h: 900 },
            { name: 'dark-classic-wide', theme: 'wbo-theme-dark', liquid: '', palette: 'classic', w: 1280, h: 900 },
            { name: 'light-liquid-wide', theme: 'wbo-theme-light', liquid: 'wbo-ui-liquid', palette: 'ink', w: 1280, h: 900 },
            { name: 'dark-liquid-wide', theme: 'wbo-theme-dark', liquid: 'wbo-ui-liquid', palette: 'ink', w: 1280, h: 900 },
            { name: 'light-classic-narrow', theme: 'wbo-theme-light', liquid: '', palette: 'classic', w: 390, h: 844 },
            { name: 'dark-liquid-narrow', theme: 'wbo-theme-dark', liquid: 'wbo-ui-liquid', palette: 'host', w: 390, h: 844 },
        ];

        for (const cfg of matrix) {
            await send('Emulation.setDeviceMetricsOverride', {
                width: cfg.w, height: cfg.h, deviceScaleFactor: 1, mobile: cfg.w <= 640,
            });
            await send('Page.setDocumentContent', { frameId, html: buildDoc(cfg.theme, cfg.liquid, cfg.palette) });
            const res = await send('Runtime.evaluate', {
                returnByValue: true,
                expression: `(() => {
                    const cs = (id) => getComputedStyle(document.getElementById(id));
                    return {
                        chip: { display: cs('p-chip').display, alignItems: cs('p-chip').alignItems, justifyContent: cs('p-chip').justifyContent, whiteSpace: cs('p-chip').whiteSpace, boxSizing: cs('p-chip').boxSizing },
                        menu: { display: cs('p-menu').display, alignItems: cs('p-menu').alignItems, textAlign: cs('p-menu').textAlign },
                        stSticky: { position: cs('p-st-sticky').position, bg: cs('p-st-sticky').backgroundColor },
                        ddTh: { display: cs('p-dd-th').display, alignItems: cs('p-dd-th').alignItems, height: cs('p-dd-th').height },
                        ddIntro: { alignItems: cs('p-dd-intro').alignItems, textAlign: cs('p-dd-intro').textAlign, paddingLeft: cs('p-dd-intro').paddingLeft },
                        ddRow: { marginTop: cs('p-dd-row').marginTop },
                        aiSec: { display: cs('p-ai-sec').display, height: cs('p-ai-sec').height, alignItems: cs('p-ai-sec').alignItems },
                        aiPri: { display: cs('p-ai-pri').display, height: cs('p-ai-pri').height },
                        aiFoot: { justifyContent: cs('p-ai-foot').justifyContent, paddingTop: cs('p-ai-foot').paddingTop },
                        dfBd: { color: cs('p-df-bd').color, pointerEvents: cs('p-df-bd').pointerEvents },
                        rpTabs: { display: cs('p-rp-tabs').display },
                        rpNav: { display: cs('p-rp-nav').display, height: cs('p-rp-nav').height },
                        rpStep: { width: cs('p-rp-step').width, fontSize: cs('p-rp-step').fontSize },
                        rpJump: { position: cs('p-rp-jump').position, display: cs('p-rp-jump').display, overflowY: cs('p-rp-jump').overflowY },
                        rpOpts: { display: cs('p-rp-opts').display, flexDirection: cs('p-rp-opts').flexDirection },
                        rpTools: { position: cs('p-rp-tools').position, bg: cs('p-rp-tools').backgroundColor },
                        rpHl: { display: cs('p-rp-hl').display, color: cs('p-rp-hl').color },
                        rpGrp: { marginTop: cs('p-rp-grp').marginTop, overflowY: cs('p-rp-grp').overflowY },
                        rpSum: { display: cs('p-rp-sum').display, paddingLeft: cs('p-rp-sum').paddingLeft },
                        esSticky: { position: cs('p-es-sticky').position, bg: cs('p-es-sticky').backgroundColor },
                        esIcon: { display: cs('p-es-icon').display, alignItems: cs('p-es-icon').alignItems, width: cs('p-es-icon').width, height: cs('p-es-icon').height },
                        esClosed: { display: cs('p-es-closed').display },
                        qePop: { bgImg: cs('p-qe-pop').backgroundImage },
                        qeClose: { display: cs('p-qe-close').display, width: cs('p-qe-close').width, height: cs('p-qe-close').height },
                        qeHidden: { display: cs('p-qe-hidden').display },
                        tokDis: { marginTop: cs('p-tok-dis').marginTop, paddingTop: cs('p-tok-dis').paddingTop },
                        tokHead: { flexWrap: cs('p-tok-head').flexWrap },
                    };
                })()`,
            });
            assert.equal(res.exceptionDetails, undefined, `${cfg.name} eval error`);
            const v = res.result.value;

            // Workbench (Stitch + Dedup + AI + Compare)
            assert.equal(v.chip.display, 'inline-flex', `${cfg.name} chip display`);
            assert.equal(v.chip.alignItems, 'center', `${cfg.name} chip alignItems`);
            assert.equal(v.chip.justifyContent, 'center', `${cfg.name} chip justifyContent`);
            assert.equal(v.chip.whiteSpace, 'nowrap', `${cfg.name} chip whiteSpace`);
            assert.equal(v.chip.boxSizing, 'border-box', `${cfg.name} chip boxSizing`);
            assert.equal(v.menu.display, 'flex', `${cfg.name} menu display`);
            assert.equal(v.menu.textAlign, 'left', `${cfg.name} menu textAlign`);
            assert.notEqual(v.stSticky.bg, 'rgba(0, 0, 0, 0)', `${cfg.name} stitch group head bar keeps opaque surface`);
            assert.match(v.ddTh.display, /^(?:inline-)?flex$/, `${cfg.name} dedup threshold display`);
            assert.equal(v.ddTh.height, '22px', `${cfg.name} dedup threshold height`);
            assert.match(v.ddIntro.alignItems, /^(?:flex-start|flow-start)$/, `${cfg.name} dedup intro beats .wbo-dedup-root .wbo-empty-state`);
            assert.equal(v.ddIntro.textAlign, 'left', `${cfg.name} dedup intro textAlign`);
            assert.equal(v.ddIntro.paddingLeft, '16px', `${cfg.name} dedup intro padding`);
            assert.equal(v.ddRow.marginTop, '0px', `${cfg.name} dedup book row margin`);
            assert.match(v.aiSec.display, /^(?:inline-)?flex$/, `${cfg.name} ai sec display`);
            assert.equal(v.aiSec.height, '34px', `${cfg.name} ai sec height`);
            assert.match(v.aiPri.display, /^(?:inline-)?flex$/, `${cfg.name} ai pri display`);
            assert.equal(v.aiPri.height, '34px', `${cfg.name} ai pri height`);
            assert.match(v.aiFoot.justifyContent, /^(?:flex-end|flow-end)$/, `${cfg.name} ai cfg modal foot merged`);
            assert.equal(v.aiFoot.paddingTop, '10px', `${cfg.name} ai cfg modal foot padding-top`);
            assert.equal(v.dfBd.color, 'rgba(0, 0, 0, 0)', `${cfg.name} diffview backdrop transparent text`);
            assert.equal(v.dfBd.pointerEvents, 'none', `${cfg.name} diffview backdrop pointer-events`);

            // Character Replace
            assert.equal(v.rpTabs.display, 'grid', `${cfg.name} replace tabs grid`);
            assert.equal(v.rpNav.display, 'grid', `${cfg.name} greeting nav grid`);
            assert.equal(v.rpNav.height, '38px', `${cfg.name} greeting nav height`);
            assert.equal(v.rpStep.width, '36px', `${cfg.name} greeting step width`);
            assert.equal(v.rpStep.fontSize, '19px', `${cfg.name} greeting step fontSize`);
            assert.equal(v.rpJump.position, 'absolute', `${cfg.name} greeting jump position`);
            assert.equal(v.rpJump.display, 'flex', `${cfg.name} greeting jump flex`);
            assert.equal(v.rpOpts.display, 'flex', `${cfg.name} greeting options flex`);
            assert.equal(v.rpOpts.flexDirection, 'column', `${cfg.name} greeting options column`);
            assert.equal(v.rpTools.position, 'sticky', `${cfg.name} replace compare tools sticky`);
            assert.notEqual(v.rpTools.bg, 'rgba(0, 0, 0, 0)', `${cfg.name} replace compare tools opaque`);
            assert.equal(v.rpHl.display, 'block', `${cfg.name} diff hl line block`);
            assert.notEqual(v.rpHl.color, 'rgba(0, 0, 0, 0)', `${cfg.name} diff hl line visible fg`);
            assert.equal(v.rpGrp.overflowY, 'visible', `${cfg.name} replace section group overflow`);
            assert.equal(v.rpSum.display, 'flex', `${cfg.name} replace section summary flex`);
            assert.equal(v.rpSum.paddingLeft, '10px', `${cfg.name} replace section summary padding-inline-start`);

            // Entry Search
            assert.equal(v.esSticky.position, 'sticky', `${cfg.name} es book head sticky`);
            assert.match(v.esIcon.display, /^(?:inline-)?flex$/, `${cfg.name} es icon display`);
            assert.equal(v.esIcon.alignItems, 'center', `${cfg.name} es icon alignItems`);
            assert.equal(v.esIcon.width, '26px', `${cfg.name} es icon width`);
            assert.equal(v.esIcon.height, '26px', `${cfg.name} es icon height`);
            assert.equal(v.esClosed.display, 'none', `${cfg.name} closed details body hidden`);

            // Quick Exclusions
            if (cfg.palette === 'host') {
                assert.equal(v.qePop.bgImg, 'none', `${cfg.name} host exclusion popover bg-image none`);
            }
            assert.equal(v.qeClose.display, 'inline-grid', `${cfg.name} qe close inline-grid`);
            assert.equal(v.qeClose.width, '30px', `${cfg.name} qe close width`);
            assert.equal(v.qeHidden.display, 'none', `${cfg.name} qe hidden pane stays display:none`);

            // Token Inspector
            assert.equal(v.tokDis.marginTop, '0px', `${cfg.name} token disabled toggle defeats hostile label margin`);
            assert.equal(v.tokDis.paddingTop, '0px', `${cfg.name} token disabled toggle defeats hostile label padding`);
            if (cfg.w <= 680) {
                assert.equal(v.tokHead.flexWrap, 'nowrap', `${cfg.name} token book head nowrap on mobile`);
            }
        }
    } finally {
        try { ws?.close(); } catch {}
        try { proc.kill('SIGTERM'); } catch {}
        await new Promise((r) => setTimeout(r, 250));
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    }
});
