import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { syncChevronIcon, syncGroupChevronIcon } from '../src/group-chevron-icon.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import {
    MAX_NON_PROTECTED_IMPORTANT,
    MAX_NON_PROTECTED_HAS_RAW,
    MAX_NON_PROTECTED_HAS_STRIPPED,
    auditWboRedlines,
} from '../scripts/audit-wbo-redlines.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readLf = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

test('R23-38: unified collapsible card on .weg-acc-advanced & chevron arrows on dialog summaries', () => {
    const entriesJs = readLf('src/entry-groups/panel-entries.js');
    const dialogsJs = readLf('src/entry-groups/panel-dialogs.js');
    const styleCss = readLf('src/entry-groups/style.css');

    // Outer <details class="weg-acc-advanced"> carries title, collapsed summary meta, and chevron icon
    assert.match(entriesJs, /<details class="weg-acc-advanced"[\s\S]*?<summary class="weg-acc-advanced-summary">[\s\S]*?触发与插入设置[\s\S]*?data-weg-acc-field="advanced-meta"[\s\S]*?fa-solid fa-chevron-down weg-details-chev/);
    assert.match(entriesJs, /function formatAdvancedSummaryMeta\(/);

    // Dialog summaries carry rotating chevron icons
    assert.match(dialogsJs, /<details class="weg-detect-status"><summary class="weg-details-summary"><span>查看读取失败的世界书<\/span><i class="fa-solid fa-chevron-down weg-details-chev" aria-hidden="true"><\/i><\/summary>/);
    assert.match(dialogsJs, /<details class="weg-detect-options"><summary class="weg-details-summary"><span>调整扫描设置<\/span><i class="fa-solid fa-chevron-down weg-details-chev" aria-hidden="true"><\/i><\/summary>/);

    // Outer card owns border, radius, subtle bg; fields use top divider; chevron rotates 180deg when [open]
    assert.match(styleCss, /\.weg-acc-advanced\s*\{[^}]*border:\s*1px solid var\(--weg-border\);[^}]*border-radius:\s*var\(--wbo-liquid-row-radius,\s*12px\);/s);
    assert.match(styleCss, /\.weg-acc-advanced-fields\s*\{[^}]*border-top:\s*1px solid var\(--weg-border\);/s);
    assert.match(styleCss, /\.weg-acc-advanced\[open\] > summary > \.weg-details-chev,[\s\S]*?transform:\s*rotate\(180deg\);/);
    assert.doesNotMatch(styleCss, /\.weg-detect-options > summary::before\s*\{/, 'old CSS-rotated triangle pseudo-element removed');
});

test('R23-39: redo SVG removes double mirror and 原生定位 moves into editor toolbar while .weg-acc-actions hides when clean', () => {
    const entriesJs = readLf('src/entry-groups/panel-entries.js');
    const styleCss = readLf('src/entry-groups/style.css');

    // Redo SVG double-mirror rule deleted; REDO_SVG path points right (m15 14 5-5-5-5)
    assert.doesNotMatch(styleCss, /\[data-weg-acc-action="redo"\]\s+\.wbo-undo-svg/);
    assert.match(entriesJs, /const REDO_SVG = '<svg class="wbo-undo-svg"[^>]*><path d="m15 14 5-5-5-5"\/>/);

    // 原生定位 is now a compact .weg-editor-tool-btn inside .weg-acc-editor-tools (preserving round10 copy/icon)
    const toolsSlice = entriesJs.match(/<div class="weg-acc-editor-tools">([\s\S]*?)<\/div>\s*<\/div>/)?.[1] || '';
    assert.match(toolsSlice, /class="weg-editor-tool-btn" data-weg-acc-action="locate"[^>]*>\$\{wboIcon\('external-link', 12\)\} 原生定位<\/button>/);

    // .weg-acc-actions starts hidden without locate button and toggles hidden based on status/dirty/saving
    const actionsSlice = entriesJs.match(/<div class="weg-acc-actions" hidden>([\s\S]*?)<\/div>\s*<\/div>\s*`;/)?.[1] || '';
    assert.ok(actionsSlice.length > 0, '.weg-acc-actions must start hidden in template');
    assert.doesNotMatch(actionsSlice, /data-weg-acc-action="locate"/, 'locate button must no longer live in .weg-acc-actions');
    assert.match(entriesJs, /actionsEl\.hidden = !\(Boolean\(statusText\) \|\| Boolean\(state\.dirty \|\| isSaving\)\);/);
    assert.match(styleCss, /\.weg-acc-actions\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
});

test('R23-40: #weg-group-nav-expand uses single chevron (syncChevronIcon) & circular styling, prefix denoised, and double chevron reserved for collapse-all', () => {
    const entriesJs = readLf('src/entry-groups/panel-entries.js');
    const styleCss = readLf('src/entry-groups/style.css');

    // Panel wiring: #weg-group-nav-expand uses syncChevronIcon; #weg-collapse-all keeps syncGroupChevronIcon
    assert.match(entriesJs, /import\s*\{\s*syncChevronIcon,\s*syncGroupChevronIcon\s*\}\s*from\s*'\.\.\/group-chevron-icon\.js'/);
    assert.match(entriesJs, /button\.title = expanded \? '收起分组导航' : '展开所有分组';\s*\n\s*syncChevronIcon\(button, expanded \? 'up' : 'down', ''\);/);
    assert.match(entriesJs, /syncGroupChevronIcon\(collapseAllBtn, !allCollapsed\);/);

    // Circular expand button, borderless transparent prefix, and right-edge scroll fade mask
    assert.match(styleCss, /\.weg-icon-btn\.weg-group-nav-expand\s*\{[^}]*border-radius:\s*999px;/s);
    assert.match(styleCss, /\.weg-group-nav-prefix\s*\{[^}]*background:\s*transparent;/s);
    assert.match(styleCss, /\.weg-group-navigation:not\(\.is-expanded\) \.weg-group-nav-list\s*\{[^}]*mask-image:\s*linear-gradient/s);

    // Runtime unit check: syncChevronIcon flips <button> icon & survives host <i> -> <svg> replacement
    const dom = installMockNativeFilterDom();
    try {
        const navBtn = dom.doc.createElement('button');
        const initialI = dom.doc.createElement('i');
        initialI.className = 'fa-solid fa-angles-down';
        navBtn.appendChild(initialI);

        syncChevronIcon(navBtn, 'down', '');
        assert.equal(navBtn.querySelector('i').className, 'fa-solid fa-chevron-down');
        syncChevronIcon(navBtn, 'up', '');
        assert.equal(navBtn.querySelector('i').className, 'fa-solid fa-chevron-up');

        // Simulate host Font Awesome converting <i> into <svg>
        const fakeSvg = dom.doc.createElement('svg');
        fakeSvg.className = 'svg-inline--fa';
        navBtn.querySelector('i').replaceWith(fakeSvg);
        syncChevronIcon(navBtn, 'down', '');
        assert.equal(navBtn.querySelector('i')?.className, 'fa-solid fa-chevron-down');

        // Meanwhile syncGroupChevronIcon still drives fa-angles-* for collapse-all
        const allBtn = dom.doc.createElement('button');
        const allI = dom.doc.createElement('i');
        allBtn.appendChild(allI);
        syncGroupChevronIcon(allBtn, true);
        assert.equal(allBtn.querySelector('i').className, 'fa-solid fa-angles-up');
        syncGroupChevronIcon(allBtn, false);
        assert.equal(allBtn.querySelector('i').className, 'fa-solid fa-angles-down');
    } finally {
        dom.restore();
    }

    // Zero ratchet regression on style.css and repo-wide redlines
    const stripped = styleCss.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok((stripped.match(/!important\b/gi) || []).length <= 160, 'src/entry-groups/style.css must stay <= 160 !important');
    assert.ok((stripped.match(/:has\(/g) || []).length <= 2, 'src/entry-groups/style.css must stay <= 2 :has(');
    const audit = auditWboRedlines({ rootDir: ROOT, baseRef: 'HEAD' });
    assert.equal(audit.ok, true, `redline audit failed: ${audit.errors.join('; ')}`);
    assert.ok(audit.nonProtectedImportantCount <= MAX_NON_PROTECTED_IMPORTANT && MAX_NON_PROTECTED_IMPORTANT <= 4980);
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

test('R23 W3a-D Chromium computed-style verification (R23-38/39/40 across light/dark x classic/liquid x 390/1280)', {
    skip: !BROWSER_BIN && 'Chrome/Edge/Chromium binary not available',
}, async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r23-w3a-'));
    const proc = spawn(BROWSER_BIN, [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
        '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });

    let ws;
    try {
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
            'src/entry-groups/style.css',
            'styles/96-entry-groups-liquid.css',
        ].map(readLf).join('\n');

        const scenarios = [
            { name: 'light-classic-1280', theme: 'weg-theme-light', ui: '', w: 1280, h: 860, mobile: false },
            { name: 'dark-liquid-390', theme: 'weg-theme-dark', ui: 'weg-ui-liquid', w: 390, h: 844, mobile: true },
        ];

        for (const sc of scenarios) {
            await send('Emulation.setDeviceMetricsOverride', {
                width: sc.w, height: sc.h, deviceScaleFactor: sc.mobile ? 2 : 1, mobile: sc.mobile,
            });
            const { frameTree } = await send('Page.getFrameTree');
            const html = `<!doctype html><html><head><meta charset="utf-8" /><style>${cssBundle}</style></head><body>
              <div class="weg-modal ${sc.theme} ${sc.ui}" data-weg-palette="paper" style="position:relative;width:100%;max-width:700px;">
                <nav class="weg-group-navigation" id="weg-group-navigation">
                  <span class="weg-group-nav-prefix" id="nav-prefix"><i class="fa-solid fa-layer-group"></i><span>分组</span></span>
                  <div class="weg-group-nav-list" id="weg-group-nav-list">
                    <button type="button" class="weg-group-nav-pill">分组一</button>
                    <button type="button" class="weg-group-nav-pill">分组二</button>
                  </div>
                  <button type="button" class="weg-icon-btn weg-group-nav-expand" id="weg-group-nav-expand"><i class="fa-solid fa-chevron-down"></i></button>
                </nav>
                <div class="weg-body">
                  <details class="weg-acc-advanced" id="adv-box">
                    <summary class="weg-acc-advanced-summary" id="adv-sum">
                      <span class="weg-acc-advanced-title">触发与插入设置</span>
                      <span class="weg-acc-advanced-meta" id="adv-meta">关键词 · 角色定义前 · #100</span>
                      <i class="fa-solid fa-chevron-down weg-details-chev" id="adv-chev"></i>
                    </summary>
                    <div class="weg-acc-advanced-fields" id="adv-fields">字段</div>
                  </details>
                  <div class="weg-acc-editor-tools">
                    <button type="button" class="weg-editor-tool-btn" data-weg-acc-action="redo" id="btn-redo">
                      <svg class="wbo-undo-svg" id="redo-svg" viewBox="0 0 24 24" width="13" height="13"></svg><span>重做</span>
                    </button>
                    <button type="button" class="weg-editor-tool-btn" data-weg-acc-action="locate" id="btn-locate">原生定位</button>
                  </div>
                  <div class="weg-acc-actions" id="acc-actions" hidden>
                    <span class="weg-acc-status" data-weg-acc-field="status" hidden></span>
                    <div class="weg-acc-action-btns"><button type="button" class="weg-btn weg-btn-primary" data-weg-acc-action="save" hidden>保存</button></div>
                  </div>
                  <details class="weg-detect-status" id="det-fail">
                    <summary class="weg-details-summary"><span>查看读取失败的世界书</span><i class="fa-solid fa-chevron-down weg-details-chev" id="det-fail-chev"></i></summary>
                    <ul><li>书A</li></ul>
                  </details>
                  <details class="weg-detect-options" id="det-opt">
                    <summary class="weg-details-summary"><span>调整扫描设置</span><i class="fa-solid fa-chevron-down weg-details-chev" id="det-opt-chev"></i></summary>
                    <div>设置项</div>
                  </details>
                </div>
              </div>
            </body></html>`;
            await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html });

            const res = await send('Runtime.evaluate', {
                expression: `(() => {
                    const cs = (id) => getComputedStyle(document.getElementById(id));
                    const closedMetaDisplay = cs('adv-meta').display;
                    const closedChevTransform = cs('adv-chev').transform;
                    const cleanActionsDisplay = cs('acc-actions').display;

                    document.getElementById('adv-box').open = true;
                    document.getElementById('det-fail').open = true;
                    document.getElementById('det-opt').open = true;
                    for (const id of ['adv-chev', 'det-fail-chev', 'det-opt-chev']) {
                        const el = document.getElementById(id);
                        void getComputedStyle(el).transform;
                        for (const anim of el.getAnimations()) anim.finish();
                    }
                    const openMetaDisplay = cs('adv-meta').display;
                    const openChevTransform = cs('adv-chev').transform;
                    const detFailOpenTransform = cs('det-fail-chev').transform;
                    const detOptOpenTransform = cs('det-opt-chev').transform;

                    const actions = document.getElementById('acc-actions');
                    actions.hidden = false;
                    actions.classList.add('is-dirty');
                    const dirtyActionsDisplay = cs('acc-actions').display;
                    const dirtyActionsPosition = cs('acc-actions').position;

                    const navListMaskCollapsed = cs('weg-group-nav-list').webkitMaskImage || cs('weg-group-nav-list').maskImage;
                    document.getElementById('weg-group-navigation').classList.add('is-expanded');
                    const navListMaskExpanded = cs('weg-group-nav-list').webkitMaskImage || cs('weg-group-nav-list').maskImage;

                    return {
                        advBorder: cs('adv-box').borderTopWidth,
                        advRadius: cs('adv-box').borderTopLeftRadius,
                        advSumBorder: cs('adv-sum').borderTopWidth,
                        advFieldsBorderTop: cs('adv-fields').borderTopWidth,
                        closedMetaDisplay,
                        openMetaDisplay,
                        closedChevTransform,
                        openChevTransform,
                        detFailOpenTransform,
                        detOptOpenTransform,
                        redoSvgTransform: cs('redo-svg').transform,
                        locateDisplay: cs('btn-locate').display,
                        cleanActionsDisplay,
                        dirtyActionsDisplay,
                        dirtyActionsPosition,
                        expandRadius: cs('weg-group-nav-expand').borderTopLeftRadius,
                        prefixBg: cs('nav-prefix').backgroundColor,
                        navListMaskCollapsed,
                        navListMaskExpanded,
                    };
                })()`,
                returnByValue: true,
            });
            const v = res.result.value;

            // R23-38 assertions
            assert.equal(v.advBorder, '1px', `${sc.name}: .weg-acc-advanced outer border`);
            assert.equal(v.advRadius, '12px', `${sc.name}: .weg-acc-advanced outer radius`);
            assert.equal(v.advSumBorder, '0px', `${sc.name}: summary should not double-border`);
            assert.equal(v.advFieldsBorderTop, '1px', `${sc.name}: fields top divider`);
            assert.notEqual(v.closedMetaDisplay, 'none', `${sc.name}: collapsed meta visible`);
            assert.equal(v.openMetaDisplay, 'none', `${sc.name}: open meta hidden`);
            assert.equal(v.closedChevTransform, 'none', `${sc.name}: closed chevron unrotated`);
            assert.match(v.openChevTransform, /matrix\(-1/, `${sc.name}: open chevron rotated 180deg`);
            assert.match(v.detFailOpenTransform, /matrix\(-1/, `${sc.name}: failed-books summary chevron rotated 180deg`);
            assert.match(v.detOptOpenTransform, /matrix\(-1/, `${sc.name}: scan-options summary chevron rotated 180deg`);

            // R23-39 assertions
            assert.equal(v.redoSvgTransform, 'none', `${sc.name}: redo SVG must not be scaleX(-1) double-mirrored`);
            assert.match(v.locateDisplay, /^(?:inline-)?flex$/, `${sc.name}: 原生定位 compact toolbar button`);
            assert.equal(v.cleanActionsDisplay, 'none', `${sc.name}: clean .weg-acc-actions hidden with 0 height`);
            assert.equal(v.dirtyActionsDisplay, 'flex', `${sc.name}: dirty .weg-acc-actions visible`);
            assert.equal(v.dirtyActionsPosition, 'sticky', `${sc.name}: dirty .weg-acc-actions stays sticky`);

            // R23-40 assertions
            assert.equal(v.expandRadius, '999px', `${sc.name}: #weg-group-nav-expand circular`);
            assert.equal(v.prefixBg, 'rgba(0, 0, 0, 0)', `${sc.name}: .weg-group-nav-prefix transparent`);
            assert.match(v.navListMaskCollapsed, /linear-gradient/, `${sc.name}: collapsed nav list right-edge fade mask`);
            assert.equal(v.navListMaskExpanded, 'none', `${sc.name}: expanded nav list clears fade mask`);
        }
    } finally {
        try { ws?.close(); } catch { /* ignore */ }
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
        await new Promise((r) => setTimeout(r, 150));
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
});
