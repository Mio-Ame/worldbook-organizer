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
<link rel="stylesheet" href="/src/entry-groups/style.css">
<link rel="stylesheet" href="/src/entry-groups/native-view.css">
<link rel="stylesheet" href="/styles/95-ui-liquid.css">
<link rel="stylesheet" href="/styles/96-entry-groups-liquid.css">
</head><body></body></html>`);
            return;
        }
        if (urlPath === '/scripts/world-info.js') {
            res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
            res.end('export const world_names = ["主面板书"]; export const world_info = {};');
            return;
        }
        if (urlPath === '/api/worldinfo/get') {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                entries: {
                    1: { uid: 1, comment: '普通设定', key: ['world'], content: '普通正文', disable: false },
                    2: { uid: 2, comment: 'ACU-[test]-总结条目1', key: ['db'], content: '数据库只读正文', disable: false },
                },
            }));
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
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r24-w2d-'));
    const debugPort = 23000 + Math.floor(Math.random() * 13000);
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
        return await fn({ send, evaluate });
    } finally {
        try { ws?.close(); } catch { /* ignore */ }
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
        await new Promise((r) => server.close(() => r()));
        for (let i = 0; i < 6; i += 1) {
            try { fs.rmSync(userDataDir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 120)); }
        }
    }
}

test('R24 W2-D Layer 2: native group three-axis visualShell/shape/hostHeaderSkin, main-panel left alignment & toggle, elastic lists, and takeover badge', { timeout: 60000 }, async () => {
    await withChromiumPage(async ({ send, evaluate }) => {
        for (const viewport of [{ width: 390, height: 844, mobile: true }, { width: 1280, height: 860, mobile: false }]) {
            await send('Emulation.setDeviceMetricsOverride', {
                width: viewport.width,
                height: viewport.height,
                deviceScaleFactor: viewport.mobile ? 2 : 1,
                mobile: viewport.mobile,
            });

            // 1. R24-5 & R24-32: Native group bar three-axis visual decoupling under 4 host themes
            const nativeReport = await evaluate(`(async () => {
                const { syncNativeEntryGroups, syncNativeEntryGroupsTheme, removeNativeEntryGroups } = await import('/src/entry-groups/native-view.js');
                const { normalizeSettings } = await import('/src/entry-groups/core.js');
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 1;
                const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
                const getAlpha = (color) => {
                    ctx2d.clearRect(0, 0, 1, 1);
                    ctx2d.fillStyle = 'rgba(0,0,0,0)';
                    ctx2d.fillStyle = color;
                    ctx2d.fillRect(0, 0, 1, 1);
                    return ctx2d.getImageData(0, 0, 1, 1).data[3];
                };

                const hostThemes = [
                    { id: 'dark-obsidian', drawerBg: '#15151b', headBg: 'rgba(255, 255, 255, 0.14)', border: 'rgb(138, 180, 248)', color: 'rgb(242, 242, 245)' },
                    { id: 'light-parchment', drawerBg: '#f6f3ea', headBg: 'rgba(131, 17, 0, 0.12)', border: 'rgb(176, 148, 132)', color: 'rgb(38, 22, 20)' },
                    { id: 'jade-green', drawerBg: '#eef5f0', headBg: 'rgba(42, 114, 82, 0.16)', border: 'rgb(74, 138, 108)', color: 'rgb(22, 48, 36)' },
                    { id: 'rose-pastel', drawerBg: '#fff2f6', headBg: 'rgba(204, 107, 144, 0.18)', border: 'rgb(224, 145, 176)', color: 'rgb(72, 28, 48)' },
                ];

                const results = [];
                for (const theme of hostThemes) {
                    const wegSettings = normalizeSettings({
                        version: 2,
                        followNativeTheme: true,
                        visualShell: 'new',
                        shape: 'round',
                        hostHeaderSkin: false,
                        books: {
                            '原生测试书': {
                                groups: [{ id: 'g1', name: '世界观核心', mode: 'normal', collapsed: false }],
                                assignments: { 1: 'g1' },
                            },
                        },
                    });
                    window.SillyTavern = {
                        getContext: () => ({
                            extensionSettings: {
                                worldbook_organizer: { entryGroupsEnabled: true, uiStyle: 'liquid' },
                                worldbook_entry_groups: wegSettings,
                            },
                        }),
                    };

                    const drawer = document.createElement('div');
                    drawer.id = 'WorldInfo';
                    drawer.style.cssText = \`background:\${theme.drawerBg};color:\${theme.color};padding:8px;\`;
                    drawer.innerHTML = \`
                        <select id="world_editor_select"><option value="0" selected>原生测试书</option></select>
                        <div id="world_popup_entries_list">
                            <div class="world_entry" uid="1">
                                <div class="inline-drawer-header" style="background:\${theme.headBg};border:1px solid \${theme.border};color:\${theme.color};">Host Entry Header</div>
                            </div>
                        </div>
                    \`;
                    document.body.appendChild(drawer);

                    const list = drawer.querySelector('#world_popup_entries_list');
                    const actions = {
                        getTheme: () => ({ palette: 'paper', mode: theme.id === 'dark-obsidian' ? 'dark' : 'light' }),
                        toggleGroup: async () => {},
                        openManager: () => {},
                    };
                    syncNativeEntryGroups(actions);
                    const heading = list.querySelector('.weg-native-group-heading');
                    const sticky = list.querySelector('.weg-native-sticky-group');
                    sticky.hidden = false;

                    // State A: new + round + liquid
                    wegSettings.uiStyle = 'liquid';
                    wegSettings.visualShell = 'new';
                    wegSettings.shape = 'round';
                    wegSettings.hostHeaderSkin = false;
                    syncNativeEntryGroupsTheme(wegSettings, { updateLayout: false });
                    const roundRadius = parseFloat(getComputedStyle(heading).borderTopLeftRadius);
                    const roundStickyAlpha = getAlpha(getComputedStyle(sticky).backgroundColor);

                    // State B: new + square + hostHeaderSkin=true + liquid
                    wegSettings.shape = 'square';
                    wegSettings.hostHeaderSkin = true;
                    syncNativeEntryGroupsTheme(wegSettings, { updateLayout: false });
                    const squareRadius = parseFloat(getComputedStyle(heading).borderTopLeftRadius);
                    const skinHeadingBg = getComputedStyle(heading).backgroundColor;
                    const skinHeadingBorder = getComputedStyle(heading).borderTopColor;
                    const skinStickyAlpha = getAlpha(getComputedStyle(sticky).backgroundColor);
                    const hostClassLeaked = heading.classList.contains('inline-drawer-header') || sticky.classList.contains('inline-drawer-header');

                    // State C: classic (highest priority)
                    wegSettings.visualShell = 'classic';
                    syncNativeEntryGroupsTheme(wegSettings, { updateLayout: false });
                    const classicRadius = parseFloat(getComputedStyle(heading).borderTopLeftRadius);
                    const classicLiquid = list.classList.contains('weg-ui-liquid');
                    const classicShadow = getComputedStyle(heading).boxShadow;
                    const classicStickyAlpha = getAlpha(getComputedStyle(sticky).backgroundColor);

                    results.push({
                        theme: theme.id,
                        roundRadius,
                        roundStickyAlpha,
                        squareRadius,
                        skinHeadingBg,
                        skinHeadingBorder,
                        expectedBorder: theme.border,
                        skinStickyAlpha,
                        hostClassLeaked,
                        classicRadius,
                        classicLiquid,
                        classicShadow,
                        classicStickyAlpha,
                    });

                    removeNativeEntryGroups();
                    drawer.remove();
                }
                return results;
            })()`);

            for (const r of nativeReport) {
                assert.ok(r.roundRadius >= 100, `${viewport.width}px ${r.theme}: round capsule radius=${r.roundRadius}`);
                assert.equal(r.roundStickyAlpha, 255, `${viewport.width}px ${r.theme}: round sticky must be 100% opaque`);
                assert.equal(r.squareRadius, 8, `${viewport.width}px ${r.theme}: square radius expected 8, got ${r.squareRadius}`);
                assert.equal(r.skinHeadingBorder, r.expectedBorder, `${viewport.width}px ${r.theme}: hostHeaderSkin border mismatch`);
                assert.equal(r.skinStickyAlpha, 255, `${viewport.width}px ${r.theme}: hostHeaderSkin sticky must stay 100% opaque`);
                assert.equal(r.hostClassLeaked, false, `${viewport.width}px ${r.theme}: .inline-drawer-header must never be attached`);
                assert.equal(r.classicRadius, 8, `${viewport.width}px ${r.theme}: classic shell radius expected 8`);
                assert.equal(r.classicLiquid, false, `${viewport.width}px ${r.theme}: classic shell must disable weg-ui-liquid`);
                assert.equal(r.classicShadow, 'none', `${viewport.width}px ${r.theme}: classic shell must clear capsule shadow`);
                assert.equal(r.classicStickyAlpha, 255, `${viewport.width}px ${r.theme}: classic sticky must stay 100% opaque`);
            }

            // 2. R24-37 & R24-38: Main-panel [data-weg-preview-group] left alignment + toggle & search cleanup + DB readonly guard
            const mainPanelReport = await evaluate(`(async () => {
                const { bindPreviewGroups, startEntryGrouping, stopEntryGrouping } = await import('/src/entry-groups/lifecycle.js');
                const { normalizeSettings } = await import('/src/entry-groups/core.js');
                const mainSettings = { entryGroupsEnabled: true, showEntryGroupsInMainPanel: true };
                const wegSettings = normalizeSettings({
                    version: 2,
                    databaseAutoGroupingEnabled: true,
                    enableNativeGrouping: false,
                    books: {
                        '主面板书': {
                            groups: [{ id: 'g1', name: '世界观', mode: 'normal', collapsed: false }],
                            assignments: { 1: 'g1' },
                        },
                    },
                });
                const events = new Map();
                const eventSource = {
                    on(k, f) { if (!events.has(k)) events.set(k, new Set()); events.get(k).add(f); },
                    off(k, f) { events.get(k)?.delete(f); },
                };
                window.SillyTavern = {
                    getContext: () => ({
                        extensionSettings: {
                            worldbook_organizer: mainSettings,
                            worldbook_entry_groups: wegSettings,
                        },
                        eventSource,
                        eventTypes: {},
                        world_names: ['主面板书'],
                        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
                    }),
                };

                window.AutoCardUpdaterAPI = {
                    exportTableAsJson: () => ({}),
                    importTableAsJson: () => {},
                    updateCell: () => {},
                    syncWorldbookEntries: () => {},
                };
                await startEntryGrouping('test');

                const modal = document.createElement('div');
                modal.className = 'wbo-modal wbo-theme-scope wbo-theme-light';
                modal.style.cssText = 'position:fixed;top:0;left:0;width:360px;padding:12px;';
                modal.innerHTML = \`
                    <div class="wbo-book-preview">
                        <div class="wbo-acc-summary"></div>
                        <button type="button" data-acc-extra="open-entry-groups">条目分组</button>
                        <input class="wbo-acc-search" value="">
                        <div class="wbo-acc-list" style="display:flex;flex-direction:column;">
                            <div class="wbo-acc-item" data-acc-uid="1"><span data-acc-drag-handle></span>条目一</div>
                            <div class="wbo-acc-item" data-acc-uid="2"><span data-acc-drag-handle></span><button type="button" data-acc-toggle="2">原编辑按钮</button></div>
                        </div>
                    </div>
                \`;
                document.body.appendChild(modal);

                const preview = modal.querySelector('.wbo-book-preview');
                const handle = bindPreviewGroups(preview, '主面板书');
                for (let i = 0; i < 40 && !preview.querySelector('[data-weg-read-uid="2"]'); i += 1) {
                    await new Promise((r) => setTimeout(r, 25));
                }

                const head = preview.querySelector('[data-weg-preview-group="g1"]');
                const headCs = getComputedStyle(head);
                const justifyContent = headCs.justifyContent;
                const textAlign = headCs.textAlign;
                const headRect = head.getBoundingClientRect();
                const iconRect = head.querySelector('i').getBoundingClientRect();

                // Toggle OFF showEntryGroupsInMainPanel via live setting event: clears visual grouping, preserves DB renderReader & guard
                mainSettings.showEntryGroupsInMainPanel = false;
                window.dispatchEvent(new CustomEvent('wbo:main-panel-groups-setting-changed', { detail: { showEntryGroupsInMainPanel: false } }));
                await new Promise((r) => setTimeout(r, 20));
                const headersWhenOff = preview.querySelectorAll('[data-weg-preview-group]').length;
                const rowOrderWhenOff = preview.querySelector('[data-acc-uid="1"]').style.order;
                const toolbarStillPresent = Boolean(preview.querySelector('[data-acc-extra="open-entry-groups"]'));
                const dbRowOff = preview.querySelector('[data-acc-uid="2"]');
                const dbReadonlyPreservedWhenOff = dbRowOff?.dataset.wegReadonly === 'true' && Boolean(dbRowOff?.querySelector('[data-weg-read-uid="2"]'));
                let leakedWriteClick = false;
                const probeListener = () => { leakedWriteClick = true; };
                dbRowOff.addEventListener('click', probeListener);
                dbRowOff.querySelector('[data-weg-read-uid="2"]')?.click();
                dbRowOff.removeEventListener('click', probeListener);

                // Toggle back ON then search: clears visual grouping, preserves DB renderReader
                mainSettings.showEntryGroupsInMainPanel = true;
                window.dispatchEvent(new CustomEvent('wbo:main-panel-groups-setting-changed', { detail: { showEntryGroupsInMainPanel: true } }));
                await new Promise((r) => setTimeout(r, 20));
                const headersWhenOnAgain = preview.querySelectorAll('[data-weg-preview-group]').length;
                const search = preview.querySelector('.wbo-acc-search');
                search.value = '条目';
                search.dispatchEvent(new Event('input', { bubbles: true }));
                const headersWhenSearching = preview.querySelectorAll('[data-weg-preview-group]').length;
                const dbReadonlyPreservedWhenSearching = dbRowOff?.dataset.wegReadonly === 'true' && Boolean(dbRowOff?.querySelector('[data-weg-read-uid="2"]'));

                handle.dispose();
                stopEntryGrouping();
                delete window.AutoCardUpdaterAPI;
                modal.remove();
                return {
                    justifyContent,
                    textAlign,
                    iconLeftOffset: iconRect.left - headRect.left,
                    headWidth: headRect.width,
                    headersWhenOff,
                    rowOrderWhenOff,
                    toolbarStillPresent,
                    dbReadonlyPreservedWhenOff,
                    guardBlockedBubble: !leakedWriteClick,
                    headersWhenOnAgain,
                    headersWhenSearching,
                    dbReadonlyPreservedWhenSearching,
                };
            })()`);

            assert.ok(['flex-start', 'flow-start', 'start'].includes(mainPanelReport.justifyContent), `${viewport.width}px: preview group must be start-aligned, got ${mainPanelReport.justifyContent}`);
            assert.equal(mainPanelReport.textAlign, 'left', `${viewport.width}px: preview group textAlign must be left`);
            assert.ok(mainPanelReport.iconLeftOffset <= 18, `${viewport.width}px: icon left offset=${mainPanelReport.iconLeftOffset} (should be left-aligned, not centered)`);
            assert.equal(mainPanelReport.headersWhenOff, 0);
            assert.equal(mainPanelReport.rowOrderWhenOff, '');
            assert.equal(mainPanelReport.toolbarStillPresent, true);
            assert.equal(mainPanelReport.dbReadonlyPreservedWhenOff, true, `${viewport.width}px: DB renderReader must stay intact when showEntryGroupsInMainPanel=false`);
            assert.equal(mainPanelReport.guardBlockedBubble, true, `${viewport.width}px: DB readonly guard must keep intercepting clicks when showEntryGroupsInMainPanel=false`);
            assert.ok(mainPanelReport.headersWhenOnAgain >= 1);
            assert.equal(mainPanelReport.headersWhenSearching, 0);
            assert.equal(mainPanelReport.dbReadonlyPreservedWhenSearching, true, `${viewport.width}px: DB renderReader must stay intact when searching`);

            // 3. R24-11 & R24-30: Elastic list heights & aligned high-contrast takeover badge
            const uiReport = await evaluate(`(() => {
                const modal = document.createElement('div');
                modal.className = 'weg-modal weg-theme-dark';
                modal.style.cssText = 'position:fixed;inset:0;';
                modal.innerHTML = \`
                    <div class="weg-move-target-list"></div>
                    <div class="weg-detect-list"></div>
                    <article class="weg-db-derived-row">
                        <span class="weg-db-derived-title">数据库总结条目</span>
                        <span class="weg-agent-takeover-badge">插件接管</span>
                        <span class="weg-db-derived-keys">summary</span>
                    </article>
                \`;
                document.body.appendChild(modal);
                const moveCs = getComputedStyle(modal.querySelector('.weg-move-target-list'));
                const detectCs = getComputedStyle(modal.querySelector('.weg-detect-list'));
                const titleRect = modal.querySelector('.weg-db-derived-title').getBoundingClientRect();
                const badgeEl = modal.querySelector('.weg-agent-takeover-badge');
                const badgeCs = getComputedStyle(badgeEl);
                const badgeRect = badgeEl.getBoundingClientRect();
                const out = {
                    moveMaxH: parseFloat(moveCs.maxHeight),
                    detectMaxH: parseFloat(detectCs.maxHeight),
                    badgeRadius: parseFloat(badgeCs.borderTopLeftRadius),
                    badgeRightOfTitle: badgeRect.left >= titleRect.right - 1,
                    verticalCenterDelta: Math.abs((badgeRect.top + badgeRect.height / 2) - (titleRect.top + titleRect.height / 2)),
                };
                modal.remove();
                return out;
            })()`);

            assert.ok(uiReport.moveMaxH > 220, `${viewport.width}px: elastic move list maxHeight=${uiReport.moveMaxH} should exceed rigid 220px`);
            assert.ok(uiReport.detectMaxH > 320, `${viewport.width}px: elastic detect list maxHeight=${uiReport.detectMaxH} should exceed rigid 320px`);
            assert.ok(uiReport.badgeRadius >= 10, `${viewport.width}px: takeover badge should be pill-rounded`);
            assert.equal(uiReport.badgeRightOfTitle, true, `${viewport.width}px: takeover badge should align in right column`);
            assert.ok(uiReport.verticalCenterDelta <= 4, `${viewport.width}px: takeover badge vertical alignment delta=${uiReport.verticalCenterDelta}`);
        }
    });
});
