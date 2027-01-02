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
<link rel="stylesheet" href="/styles/93-compare-editor.css">
<link rel="stylesheet" href="/styles/95-ui-liquid.css">
<link rel="stylesheet" href="/src/entry-groups/style.css">
<link rel="stylesheet" href="/styles/96-entry-groups-liquid.css">
<style>:root { --tt-inset-bottom: 34px; } body { margin: 0; }</style>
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
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r24-w1d-ft-'));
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

test('R24 W1-D Layer 2: all 4 mobile footer categories keep safe-area clearance, zero overflow, and clean button geometry at 375px & 390px', { timeout: 60000 }, async () => {
    await withChromiumPage(async ({ send, evaluate }) => {
        for (const viewport of [{ width: 375, height: 812 }, { width: 390, height: 844 }]) {
            await send('Emulation.setDeviceMetricsOverride', {
                width: viewport.width,
                height: viewport.height,
                deviceScaleFactor: 2,
                mobile: true,
            });

            const results = await evaluate(`(() => {
                const cases = [
                    {
                        name: '1a-fullscreen-editor-2btn',
                        html: '<div class="wbo-modal wbo-fullscreen-editor-modal wbo-ui-liquid wbo-theme-dark" style="position:fixed;inset:0;width:100vw;height:100vh;"><div class="wbo-modal-footer wbo-fse-footer" data-wbo-editor-footer><button class="wbo-btn" data-editor-back data-fse-cancel>返回</button><button class="wbo-btn wbo-btn-primary" data-fse-apply>应用修改</button></div></div>',
                        footerSel: '.wbo-fse-footer',
                        btnSel: '.wbo-btn',
                    },
                    {
                        name: '1b-fullscreen-editor-3btn',
                        html: '<div class="wbo-modal wbo-fullscreen-editor-modal wbo-ui-liquid wbo-theme-light" style="position:fixed;inset:0;width:100vw;height:100vh;"><div class="wbo-modal-footer wbo-fse-footer" data-wbo-editor-footer><button class="wbo-btn" data-editor-back data-fse-cancel>返回</button><button class="wbo-btn" data-fse-apply>仅应用</button><button class="wbo-btn wbo-btn-primary" data-editor-save data-fse-save>保存</button></div></div>',
                        footerSel: '.wbo-fse-footer',
                        btnSel: '.wbo-btn',
                    },
                    {
                        name: '1c-split-editor-footer',
                        html: '<div class="wbo-modal wbo-fullscreen-editor-modal wbo-split-editor wbo-stitch-fs-modal wbo-theme-dark" style="position:fixed;inset:0;width:100vw;height:100vh;"><div class="wbo-modal-footer wbo-fse-footer" data-wbo-editor-footer><button class="wbo-btn" data-editor-back>返回</button><button class="wbo-btn wbo-btn-primary" data-fse-apply>应用到正文</button></div></div>',
                        footerSel: '.wbo-fse-footer',
                        btnSel: '.wbo-btn',
                    },
                    {
                        name: '2a-db-cleanup-footer',
                        html: '<div class="wbo-modal wbo-db-cleanup-modal wbo-ui-liquid wbo-theme-dark" style="position:fixed;inset:0;width:100vw;height:100vh;"><div class="wbo-modal-footer wbo-db-cleanup-footer"><button class="wbo-btn wbo-db-cleanup-rescan">重新扫描</button><button class="wbo-btn">取消</button><button class="wbo-btn wbo-btn-primary">清理选中</button></div></div>',
                        footerSel: '.wbo-db-cleanup-footer',
                        btnSel: '.wbo-btn',
                    },
                    {
                        name: '2b-db-memory-footer',
                        html: '<div class="wbo-modal wbo-theme-light" style="position:fixed;inset:0;width:100vw;height:100vh;"><div class="wbo-modal-footer wbo-db-memory-footer"><button class="wbo-btn">关闭</button><button class="wbo-btn wbo-btn-primary">保存配置</button></div></div>',
                        footerSel: '.wbo-db-memory-footer',
                        btnSel: '.wbo-btn',
                        equalWidth: true,
                    },
                    {
                        name: '3a-entry-groups-main-footer',
                        html: '<div class="weg-modal weg-ui-liquid weg-theme-dark" style="position:fixed;inset:0;width:100vw;height:100vh;"><div class="weg-footer"><div class="weg-footer-status">已选 3 项</div><div class="weg-footer-buttons"><button class="weg-btn">取消</button><button class="weg-btn weg-btn-primary">移动分组</button></div></div></div>',
                        footerSel: '.weg-footer',
                        btnSel: '.weg-btn',
                        equalWidth: true,
                    },
                    {
                        name: '3b-entry-groups-move-submodal-footer',
                        html: '<div class="weg-modal weg-ui-liquid weg-theme-light" style="position:fixed;inset:0;width:100vw;height:100vh;"><div class="weg-submodal-host"><div class="weg-submodal-card"><div class="weg-submodal-footer"><button class="weg-btn">取消</button><button class="weg-btn weg-btn-primary">确认移动</button></div></div></div></div>',
                        footerSel: '.weg-submodal-footer',
                        btnSel: '.weg-btn',
                        equalWidth: true,
                    },
                    {
                        name: '4a-pinned-footer',
                        html: '<div class="wbo-modal wbo-ui-liquid wbo-theme-dark" style="position:fixed;inset:0;width:100vw;height:100vh;"><div class="wbo-modal-footer wbo-pinned-footer"><button class="wbo-btn">重置</button><button class="wbo-btn">取消</button><button class="wbo-btn wbo-btn-primary">完成</button></div></div>',
                        footerSel: '.wbo-pinned-footer',
                        btnSel: '.wbo-btn',
                    },
                    {
                        name: '4b-confirm-pair-footer',
                        html: '<div class="wbo-modal wbo-confirm-modal wbo-ui-liquid wbo-theme-light" style="position:fixed;inset:0;width:100vw;height:100vh;"><div class="wbo-modal-footer wbo-footer-pair"><button class="wbo-btn">取消</button><button class="wbo-btn wbo-btn-primary">确定删除</button></div></div>',
                        footerSel: '.wbo-footer-pair',
                        btnSel: '.wbo-btn',
                        equalWidth: true,
                    },
                ];

                const out = [];
                for (const c of cases) {
                    const host = document.createElement('div');
                    host.innerHTML = c.html;
                    document.body.appendChild(host);
                    const footer = host.querySelector(c.footerSel);
                    const cs = getComputedStyle(footer);
                    const fRect = footer.getBoundingClientRect();
                    const btns = [...footer.querySelectorAll(c.btnSel)].map((b) => {
                        const r = b.getBoundingClientRect();
                        return {
                            text: b.textContent.trim(),
                            width: r.width,
                            height: r.height,
                            left: r.left,
                            right: r.right,
                        };
                    });
                    out.push({
                        name: c.name,
                        equalWidth: !!c.equalWidth,
                        paddingBottom: parseFloat(cs.paddingBottom),
                        overflowX: footer.scrollWidth - footer.clientWidth,
                        footerLeft: fRect.left,
                        footerRight: fRect.right,
                        btns,
                    });
                    host.remove();
                }
                return out;
            })()`);

            for (const r of results) {
                if (r.name === '1c-split-editor-footer') {
                    // Preserves D2.2 read-only env(safe-area-inset-bottom) !important contract in styles/93-compare-editor.css
                    assert.ok(r.paddingBottom >= 10, `${viewport.width}px ${r.name}: paddingBottom ${r.paddingBottom} < 10`);
                    const splitCss = fs.readFileSync(path.join(ROOT, 'styles/93-compare-editor.css'), 'utf8');
                    assert.match(splitCss, /\.wbo-split-editor\.wbo-stitch-fs-modal\s+\.wbo-fse-footer\s*\{[^}]*max\(10px,\s*env\(safe-area-inset-bottom,\s*0px\)\)\s*!important;/s);
                } else {
                    assert.ok(r.paddingBottom >= 34, `${viewport.width}px ${r.name}: paddingBottom ${r.paddingBottom} < 34`);
                }
                assert.ok(r.overflowX <= 1, `${viewport.width}px ${r.name}: horizontal overflow ${r.overflowX}px`);
                assert.ok(r.btns.length >= 2, `${viewport.width}px ${r.name}: expected >=2 buttons`);
                for (const b of r.btns) {
                    assert.ok(b.width >= 44, `${viewport.width}px ${r.name} btn "${b.text}" crushed width=${b.width}`);
                    assert.ok(b.height >= 28 && b.height <= 48, `${viewport.width}px ${r.name} btn "${b.text}" height=${b.height}`);
                    assert.ok(b.left >= r.footerLeft - 1 && b.right <= r.footerRight + 1, `${viewport.width}px ${r.name} btn "${b.text}" clipped outside footer`);
                }
                if (r.equalWidth && r.btns.length === 2) {
                    const diff = Math.abs(r.btns[0].width - r.btns[1].width);
                    assert.ok(diff <= 2, `${viewport.width}px ${r.name}: pair buttons unequal widths ${r.btns[0].width} vs ${r.btns[1].width}`);
                }
            }
        }
    });
});
