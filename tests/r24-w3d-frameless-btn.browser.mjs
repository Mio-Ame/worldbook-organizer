import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.svg': 'image/svg+xml',
};

function findBrowserBinary() {
    const candidates = [
        process.env.WBO_CHROMIUM,
        process.env.CHROMIUM_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/usr/bin/google-chrome',
    ].filter(Boolean);
    return candidates.find((p) => fs.existsSync(p)) || null;
}

function startStaticServer() {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
            if (urlPath === '/__fixture__.html') {
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/styles/10-base-window.css">
<link rel="stylesheet" href="/styles/90-stitch-dedup.css">
<link rel="stylesheet" href="/styles/90b-dedup-workbench.css">
<link rel="stylesheet" href="/styles/95-ui-liquid.css">
<link rel="stylesheet" href="/src/entry-groups/native-view.css">
<style id="host-theme-style"></style>
</head>
<body><div id="stage"></div></body>
</html>`);
                return;
            }
            const safeRel = path.normalize(urlPath.replace(/^\/+/, ''));
            const full = path.join(ROOT, safeRel);
            if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
                res.writeHead(404);
                res.end('Not found');
                return;
            }
            const ext = path.extname(full).toLowerCase();
            res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
            fs.createReadStream(full).pipe(res);
        });
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
        });
    });
}

async function launchCdpSession(binary, url) {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r24-w3d-cdp-'));
    const proc = spawn(binary, [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        url,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const wsUrl = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for Chromium DevTools WS URL')), 15000);
        let stderr = '';
        proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
            const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
            if (m) {
                clearTimeout(timer);
                resolve(m[1]);
            }
        });
        proc.once('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`Browser exited early (${code}): ${stderr}`));
        });
    });

    const port = new URL(wsUrl).port;
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const pageTarget = pages.find((p) => p.type === 'page') || pages[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'expected page target WS URL');

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', reject, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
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
        const res = await send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        });
        if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation failed');
        }
        return res.result?.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url });
    for (let i = 0; i < 60; i += 1) {
        const ready = await evaluate('document.readyState');
        if (ready === 'complete') break;
        await new Promise((r) => setTimeout(r, 50));
    }

    return {
        send,
        evaluate,
        async close() {
            try { ws.close(); } catch { /* ignore */ }
            try { proc.kill('SIGTERM'); } catch { /* ignore */ }
            await new Promise((r) => setTimeout(r, 120));
            try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
        },
    };
}

test('R24 W3-D Chromium: R24-6 dual char-button placement, R24-16 frameless vs framed theme alignment, and W2 R24-1/R24-10 CSS tail', async (t) => {
    const binary = findBrowserBinary();
    if (!binary) {
        t.skip('No local Chromium/Edge binary available');
        return;
    }

    const { server, baseUrl } = await startStaticServer();
    let session = null;
    try {
        session = await launchCdpSession(binary, `${baseUrl}/__fixture__.html`);

        for (const viewport of [{ width: 390, height: 844, mobile: true }, { width: 1280, height: 860, mobile: false }]) {
            await session.send('Emulation.setDeviceMetricsOverride', {
                width: viewport.width,
                height: viewport.height,
                deviceScaleFactor: 1,
                mobile: viewport.mobile,
            });

            const res = await session.evaluate(`(async () => {
                const { syncFramelessNativeButtons } = await import('/src/native-filter/bar-mount.js');
                const { syncNativeQuickActionsUi } = await import('/src/panel-quick-view.js');
                const { syncNativeEntryPoint, removeNativeEntryPoint } = await import('/src/entry-groups/native-entry-point.js');
                const { bindPanelCallbacks } = await import('/src/panel-window.js');
                const { normalizeSettings } = await import('/src/core/settings.js');
                const { classifyWorldbooks } = await import('/src/core/classify.js');

                const themeStyle = document.getElementById('host-theme-style');
                const stage = document.getElementById('stage');

                // Theme A: Frameless .menu_button (e.g. soft green borderless buttons beside bordered select)
                const FRAMELESS_CSS = \`
                    #WorldInfo { background: rgb(243, 249, 244); color: rgb(32, 60, 44); padding: 8px; }
                    #WorldInfo .menu_button { border: 0; border-radius: 4px; background: transparent; color: rgb(32, 60, 44); box-shadow: none; }
                    #WorldInfo select { border: 1px solid rgb(96, 152, 114); border-radius: 8px; background: rgb(235, 246, 238); color: rgb(32, 60, 44); height: 32px; }
                    #world_import_button { width: 34px; height: 32px; display: inline-flex; align-items: center; justify-content: center; }
                \`;
                // Theme B: Framed .menu_button (e.g. warm dark bordered buttons) -> must have ZERO intrusion
                const FRAMED_CSS = \`
                    #WorldInfo { background: rgb(26, 23, 20); color: rgb(232, 220, 198); padding: 8px; }
                    #WorldInfo .menu_button { border: 1px solid rgb(180, 150, 95); border-radius: 5px; background: rgb(42, 38, 32); color: rgb(232, 220, 198); box-shadow: none; }
                    #WorldInfo select { border: 1px solid rgb(140, 115, 70); border-radius: 6px; background: rgb(36, 32, 27); color: rgb(232, 220, 198); height: 32px; }
                    #world_import_button { width: 34px; height: 32px; display: inline-flex; align-items: center; justify-content: center; }
                \`;

                const settings = normalizeSettings({
                    nativeQuickActionsMode: 'split',
                    nativeCharTogglePosition: 'topbar',
                    showCharBooks: true,
                    entryGroupsEnabled: true,
                    worldbook_entry_groups: { nativeEnabled: true, nativeActive: false, showNativeButton: true },
                });
                const worldNames = ['SampleBook'];
                const classification = classifyWorldbooks({ worldNames, settings });
                window.SillyTavern = {
                    getContext: () => ({
                        extensionSettings: {
                            worldbook_organizer: settings,
                            worldbook_entry_groups: settings.worldbook_entry_groups,
                        },
                    }),
                };
                bindPanelCallbacks({
                    getState: () => ({ settings, classification, worldNames }),
                    onMutation: async () => {},
                    onRescan: async () => {},
                });

                stage.innerHTML = \`
                    <div id="WorldInfo">
                        <div class="flex-container" style="display:flex;align-items:center;gap:6px;">
                            <div id="WI_panel_pin_div"></div>
                            <h3>World Info</h3>
                        </div>
                        <div id="editor-row" class="flex-container" style="display:flex;align-items:center;gap:6px;">
                            <select id="world_editor_select"><option value="1" selected>SampleBook</option></select>
                            <div id="world_import_button" class="menu_button">Import</div>
                        </div>
                        <div id="world_info_pagination">
                            <div class="paginationjs">
                                <div class="paginationjs-size-changer">
                                    <select id="page-size-sel"><option value="25" selected>25</option></select>
                                </div>
                            </div>
                        </div>
                        <div id="world_popup_entries_list"></div>
                    </div>
                \`;

                // 1. Frameless theme check (topbar char btn + quick btns + native entry controls)
                themeStyle.textContent = FRAMELESS_CSS;
                syncNativeQuickActionsUi();
                syncNativeEntryPoint({ openPanel: () => {}, setActive: () => {} });

                const charTop = document.getElementById('wbo-hdr-show-char');
                const comboBtn = document.getElementById('wbo-wi-combo-btn');
                const entryMgr = document.getElementById('weg-native-group-manager');
                const entrySw = document.getElementById('weg-native-group-enabled');
                const readBtn = (el) => {
                    void getComputedStyle(el).borderTopColor;
                    for (const anim of el.getAnimations?.() || []) anim.finish();
                    const cs = getComputedStyle(el);
                    const r = el.getBoundingClientRect();
                    return {
                        slot: el.dataset.wboCharSlot || '',
                        framelessAttr: el.getAttribute('data-wbo-frameless-align'),
                        framelessVar: el.style.getPropertyValue('--wbo-frameless-border'),
                        borderTopWidth: cs.borderTopWidth,
                        borderTopColor: cs.borderTopColor,
                        borderRadius: cs.borderTopLeftRadius,
                        bg: cs.backgroundColor,
                        width: Math.round(r.width),
                        height: Math.round(r.height),
                    };
                };
                const framelessTopbar = {
                    charBtn: readBtn(charTop),
                    comboBtn: readBtn(comboBtn),
                    entryMgr: readBtn(entryMgr),
                    entrySw: readBtn(entrySw),
                };

                // 2. Switch char button to editor position (R24-6 dual-position separation)
                settings.nativeCharTogglePosition = 'editor';
                syncNativeQuickActionsUi();
                const charEditor = document.getElementById('wbo-hdr-show-char');
                const framelessEditorChar = readBtn(charEditor);

                // 3. Switch host CSS to Framed theme -> ZERO intrusion check
                themeStyle.textContent = FRAMED_CSS;
                settings.nativeCharTogglePosition = 'topbar';
                syncNativeQuickActionsUi();
                syncNativeEntryPoint({ openPanel: () => {}, setActive: () => {} });
                const framed = {
                    charBtn: readBtn(document.getElementById('wbo-hdr-show-char')),
                    comboBtn: readBtn(document.getElementById('wbo-wi-combo-btn')),
                    entryMgr: readBtn(document.getElementById('weg-native-group-manager')),
                    entrySw: readBtn(document.getElementById('weg-native-group-enabled')),
                };
                removeNativeEntryPoint();

                // 4. W2 CSS Visual Tail: R24-1 (fav card nowrap tags + standalone epc liquid vs fav-lib flat item) + R24-10 (dedup card-head liquid)
                const tailResults = [];
                for (const light of [false, true]) {
                    const themeCls = light ? 'wbo-theme-light' : 'wbo-theme-dark';
                    stage.innerHTML = \`
                        <div class="wbo-modal wbo-dedup-modal wbo-ui-liquid \${themeCls}" data-wbo-palette="paper" data-wbo-liquid-palette="paper" style="width:360px;">
                            <div class="wbo-dedup-card">
                                <div class="wbo-dedup-card-head"><span>Group A</span></div>
                            </div>
                            <div class="wbo-fav-lib-target-bar">
                                <label class="wbo-fav-lib-target-label">
                                    <span class="wbo-tag">目标书</span>
                                    <select class="wbo-select"><option>TargetWorld</option></select>
                                </label>
                            </div>
                            <div class="wbo-fav-lib-list">
                                <article class="wbo-epc-card wbo-fav-lib-item">
                                    <div class="wbo-epc-head">
                                        <span class="wbo-epc-title">Favorite Entry Title</span>
                                        <span class="wbo-epc-badges"><small class="wbo-epc-badge">常用收藏分组</small></span>
                                    </div>
                                </article>
                            </div>
                            <article class="wbo-epc-card" id="standalone-epc">
                                <div class="wbo-epc-head">
                                    <span class="wbo-epc-title">Standalone Preview</span>
                                    <span class="wbo-epc-badges"><small class="wbo-epc-badge">预览标签</small></span>
                                </div>
                            </article>
                        </div>
                    \`;
                    const headCs = getComputedStyle(stage.querySelector('.wbo-dedup-card-head'));
                    const targetSpan = stage.querySelector('.wbo-fav-lib-target-label > span');
                    const targetSpanCs = getComputedStyle(targetSpan);
                    const badge = stage.querySelector('.wbo-epc-badge');
                    const badgeCs = getComputedStyle(badge);
                    const favItemCs = getComputedStyle(stage.querySelector('.wbo-fav-lib-item'));
                    const standaloneCs = getComputedStyle(stage.querySelector('#standalone-epc'));
                    tailResults.push({
                        light,
                        dedupHeadBg: headCs.backgroundColor,
                        dedupHeadShadow: headCs.boxShadow,
                        targetLabelWhiteSpace: targetSpanCs.whiteSpace,
                        targetLabelOverflow: targetSpan.scrollWidth - targetSpan.clientWidth,
                        badgeWhiteSpace: badgeCs.whiteSpace,
                        favItemBg: favItemCs.backgroundColor,
                        standaloneBg: standaloneCs.backgroundColor,
                    });
                }

                return { framelessTopbar, framelessEditorChar, framed, tailResults };
            })()`);

            // Assert R24-6 dual-position separation
            assert.equal(res.framelessTopbar.charBtn.slot, 'topbar');
            assert.equal(res.framelessTopbar.charBtn.width, 26, `viewport ${viewport.width}: topbar char btn must be 26px`);
            assert.equal(res.framelessTopbar.charBtn.height, 26, `viewport ${viewport.width}: topbar char btn height must be 26px`);
            assert.equal(res.framelessEditorChar.slot, 'editor');
            assert.equal(res.framelessEditorChar.width, 34, `viewport ${viewport.width}: editor char btn must match sibling #world_import_button (34px)`);

            // Assert R24-16 frameless theme alignment to same-row <select>
            for (const [label, btn] of Object.entries(res.framelessTopbar)) {
                assert.equal(btn.framelessAttr, '1', `${label} should align under frameless theme`);
                assert.equal(btn.borderTopWidth, '1px', `${label} borderWidth should match select`);
                assert.equal(btn.borderTopColor, 'rgb(96, 152, 114)', `${label} borderColor should match select`);
                assert.equal(btn.borderRadius, '8px', `${label} borderRadius should match select`);
            }

            // Assert R24-16 framed theme ZERO intrusion
            for (const [label, btn] of Object.entries(res.framed)) {
                assert.equal(btn.framelessAttr, null, `${label} must have 0 intrusion on framed theme`);
                assert.equal(btn.framelessVar, '', `${label} must clear --wbo-frameless-border on framed theme`);
                assert.equal(btn.borderTopColor, 'rgb(180, 150, 95)', `${label} must preserve host framed borderColor`);
                assert.equal(btn.bg, 'rgb(42, 38, 32)', `${label} must preserve host framed backgroundColor`);
            }

            // Assert W2 CSS Visual Tail (R24-1 + R24-10)
            for (const row of res.tailResults) {
                assert.equal(row.dedupHeadBg, 'rgba(0, 0, 0, 0)', `R24-10 liquid dedup card-head must be transparent (light=${row.light})`);
                assert.equal(row.dedupHeadShadow, 'none', `R24-10 liquid dedup card-head must have no inset rim shadow (light=${row.light})`);
                assert.equal(row.targetLabelWhiteSpace, 'nowrap', 'R24-1 favorite target label must not wrap');
                assert.ok(row.targetLabelOverflow <= 1, 'R24-1 favorite target label must not overflow');
                assert.equal(row.badgeWhiteSpace, 'nowrap', 'R24-1 epc badge must not wrap');
                assert.equal(row.favItemBg, 'rgba(0, 0, 0, 0)', 'R24-1 fav-lib item inside list stays flat without nested card');
                assert.notEqual(row.standaloneBg, 'rgba(0, 0, 0, 0)', 'R24-1 standalone epc card gets liquid card background');
            }
        }
    } finally {
        if (session) await session.close();
        await new Promise((r) => server.close(r));
    }
});
