import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join, dirname, relative } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function findChrome() {
    for (const p of [process.env.WBO_BROWSER_BIN, process.env.CHROMIUM_PATH, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].filter(Boolean)) {
        if (existsSync(p)) return p;
    }
    throw new Error('No Chromium/Chrome binary found');
}

function connectWsFallback(wsUrl) {
    return new Promise((res, rej) => {
        const u = new URL(wsUrl);
        const key = crypto.randomBytes(16).toString('base64');
        const sock = net.connect(Number(u.port), u.hostname, () => {
            sock.write(
                `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
                `Host: ${u.host}\r\n` +
                `Upgrade: websocket\r\n` +
                `Connection: Upgrade\r\n` +
                `Sec-WebSocket-Key: ${key}\r\n` +
                `Sec-WebSocket-Version: 13\r\n\r\n`,
            );
        });
        let upgraded = false;
        let buf = Buffer.alloc(0);
        const listeners = new Map();
        const emit = (type, ev) => {
            for (const fn of listeners.get(type) || []) fn(ev);
        };
        const api = {
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type).add(fn);
            },
            send(text) {
                const payload = Buffer.from(text, 'utf8');
                const mask = crypto.randomBytes(4);
                let header;
                if (payload.length < 126) {
                    header = Buffer.alloc(2);
                    header[0] = 0x81;
                    header[1] = 0x80 | payload.length;
                } else if (payload.length < 65536) {
                    header = Buffer.alloc(4);
                    header[0] = 0x81;
                    header[1] = 0x80 | 126;
                    header.writeUInt16BE(payload.length, 2);
                } else {
                    header = Buffer.alloc(10);
                    header[0] = 0x81;
                    header[1] = 0x80 | 127;
                    header.writeBigUInt64BE(BigInt(payload.length), 2);
                }
                const masked = Buffer.alloc(payload.length);
                for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
                sock.write(Buffer.concat([header, mask, masked]));
            },
            close() {
                try { sock.end(); } catch {}
            },
        };
        sock.on('error', (err) => {
            if (!upgraded) rej(err);
            else emit('error', err);
        });
        sock.on('data', (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            if (!upgraded) {
                const idx = buf.indexOf('\r\n\r\n');
                if (idx === -1) return;
                upgraded = true;
                buf = buf.subarray(idx + 4);
                res(api);
            }
            while (buf.length >= 2) {
                const opcode = buf[0] & 0x0f;
                let len = buf[1] & 0x7f;
                let offset = 2;
                if (len === 126) {
                    if (buf.length < 4) return;
                    len = buf.readUInt16BE(2);
                    offset = 4;
                } else if (len === 127) {
                    if (buf.length < 10) return;
                    len = Number(buf.readBigUInt64BE(2));
                    offset = 10;
                }
                if (buf.length < offset + len) return;
                const data = buf.subarray(offset, offset + len);
                buf = buf.subarray(offset + len);
                if (opcode === 1) emit('message', { data: data.toString('utf8') });
                else if (opcode === 8) sock.end();
            }
        });
    });
}

async function openWs(wsUrl) {
    if (typeof globalThis.WebSocket === 'function') {
        const ws = new WebSocket(wsUrl);
        await new Promise((res, rej) => {
            ws.addEventListener('open', res, { once: true });
            ws.addEventListener('error', rej, { once: true });
        });
        return ws;
    }
    return connectWsFallback(wsUrl);
}

/**
 * Recursively collect real ES modules from `src/` into a data-URL importmap so
 * Chromium can execute the genuine `panel-window.js` and `panel-manager-dialogs.js`
 * inside `Page.setDocumentContent` without requiring loopback HTTP navigation.
 */
function buildRealModuleImportMap(entryRelPaths) {
    const imports = {};
    const visited = new Set();

    const visit = (absPath) => {
        const norm = resolve(absPath);
        if (visited.has(norm) || !norm.startsWith(ROOT) || !existsSync(norm)) return;
        visited.add(norm);
        const relKey = '@wbo/' + relative(ROOT, norm).replace(/\\/g, '/');
        let code = readFileSync(norm, 'utf8');
        const dir = dirname(norm);
        code = code.replace(
            /((?:import|export)\s+(?:[^'"]*?\s+from\s+)?|import\s*\(\s*)(['"])(\.{1,2}\/[^'"]+)\2/g,
            (match, prefix, quote, spec) => {
                const target = resolve(dir, spec);
                if (!target.startsWith(ROOT) || !existsSync(target)) return match;
                visit(target);
                const targetKey = '@wbo/' + relative(ROOT, target).replace(/\\/g, '/');
                return `${prefix}${quote}${targetKey}${quote}`;
            },
        );
        imports[relKey] = 'data:text/javascript;base64,' + Buffer.from(code, 'utf8').toString('base64');
    };

    for (const rel of entryRelPaths) visit(join(ROOT, rel));
    return { imports };
}

async function launchBrowser() {
    const bin = findChrome();
    const port = 9500 + Math.floor(Math.random() * 350);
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
            // retry
        }
        await new Promise((r) => setTimeout(r, 120));
    }
    if (!wsUrl) {
        proc.kill('SIGKILL');
        throw new Error('Failed to connect to Chromium CDP');
    }

    const ws = await openWs(wsUrl);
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
        await browser.cdp('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
        });
        await browser.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

        const cssBundle = [
            readText('styles/10-base-window.css'),
            readText('styles/20-manager-lists.css'),
            readText('styles/60-responsive-media.css'),
        ].join('\n\n');
        const importMap = buildRealModuleImportMap([
            'src/panel-window.js',
            'src/panel-manager-dialogs.js',
        ]);

        const { frameTree } = await browser.cdp('Page.getFrameTree');
        const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<style>${cssBundle}</style>
<style>
  :root {
    --tt-inset-top: 59px;
    --tt-inset-bottom: 34px;
    --tt-inset-left: 0px;
    --tt-inset-right: 0px;
  }
  body { margin: 0; padding: 0; background: #141820; color: #f1f5f9; }
</style>
<script type="importmap">${JSON.stringify(importMap)}</script>
</head>
<body>
  <div id="wbo-manager-overlay" class="wbo-modal-overlay wbo-floating-overlay" style="display:none;"></div>
</body>
</html>`;

        await browser.cdp('Page.setDocumentContent', {
            frameId: frameTree.frame.id,
            html,
        });

        // Boot real modules + controllable visualViewport shim inside Chromium
        const boot = await browser.evalJs(`(async () => {
            const listeners = new Map();
            const mockVv = {
                width: 390,
                height: 844,
                offsetLeft: 0,
                offsetTop: 0,
                scale: 1,
                addEventListener(type, fn) {
                    if (!listeners.has(type)) listeners.set(type, new Set());
                    listeners.get(type).add(fn);
                },
                removeEventListener(type, fn) {
                    listeners.get(type)?.delete(fn);
                },
                dispatchEvent(ev) {
                    for (const fn of listeners.get(ev.type) || []) fn(ev);
                    return true;
                },
            };
            Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => mockVv });
            window.__setMockVv = (patch) => {
                Object.assign(mockVv, patch);
                mockVv.dispatchEvent(new Event('resize'));
            };

            // In-memory localStorage shim (about:blank may disallow native localStorage)
            const memStore = new Map();
            const storageShim = {
                getItem: (k) => (memStore.has(String(k)) ? memStore.get(String(k)) : null),
                setItem: (k, v) => { memStore.set(String(k), String(v)); },
                removeItem: (k) => { memStore.delete(String(k)); },
                clear: () => { memStore.clear(); },
                key: (i) => [...memStore.keys()][i] ?? null,
                get length() { return memStore.size; },
            };
            try {
                window.localStorage.setItem('__wbo_probe', '1');
                window.localStorage.removeItem('__wbo_probe');
            } catch {
                Object.defineProperty(window, 'localStorage', { configurable: true, get: () => storageShim });
            }

            const pw = await import('@wbo/src/panel-window.js');
            const pmd = await import('@wbo/src/panel-manager-dialogs.js');
            const state = {
                settings: {
                    groups: [
                        { id: 'g1', name: '现代都市', color: '#4f86f7' },
                        { id: 'g2', name: '西幻世界', color: '#34c759' },
                        { id: 'g3', name: '悬疑推理', color: '#ff9f0a' },
                    ],
                    assignments: { 'BookA': 'g1', 'BookB': 'g2' },
                    bookOrders: {},
                    hiddenGroups: [],
                    charBookOverrides: {},
                },
                classification: {
                    customGroups: [
                        { id: 'g1', name: '现代都市', color: '#4f86f7', books: ['BookA'] },
                        { id: 'g2', name: '西幻世界', color: '#34c759', books: ['BookB'] },
                        { id: 'g3', name: '悬疑推理', color: '#ff9f0a', books: [] },
                    ],
                },
            };
            const callbacks = {
                getState: () => state,
                onMutation: async () => {},
            };
            pw.bindPanelCallbacks(callbacks);
            const panel = { syncFloatingGroupManager: null };
            const closeFloatingGroupManager = () => {
                const gmOverlay = document.getElementById(pw.GROUP_MGR_OVERLAY_ID);
                if (gmOverlay instanceof HTMLElement) {
                    try { pw.cleanupOverlayWindowControls(gmOverlay); } finally { gmOverlay.remove(); }
                }
            };
            const dialogs = pmd.createManagerDialogs(panel, {
                _batchSelected: new Set(),
                closeFloatingGroupManager,
            });
            window.__wbo = { pw, pmd, panel, dialogs, closeFloatingGroupManager };
            localStorage.clear();
            return true;
        })()`);
        assert.equal(boot, true);

        // 1. R21-39: Dynamic Island safe area (single-counted), capability split, no undefined persistKey
        const t1 = await browser.evalJs(`(() => {
            const { pw, dialogs, closeFloatingGroupManager } = window.__wbo;
            dialogs.openManageGroupsModal();
            const overlay = document.getElementById(pw.GROUP_MGR_OVERLAY_ID);
            const modal = overlay.querySelector('.wbo-gm-floating-panel');
            const rect = modal.getBoundingClientRect();
            const ovPadTop = parseFloat(getComputedStyle(overlay).paddingTop) || 0;
            const modalPadTop = parseFloat(getComputedStyle(modal).paddingTop) || 0;
            const hasResized = modal.classList.contains('is-resized');
            const hasTouchWin = modal.classList.contains('wbo-touch-window');
            const undefStorage = localStorage.getItem('wbo-window-size:undefined');

            // Also verify a regular floating submodal gets safe-area padding on its overlay
            const sub = pw.createSubModal('浮窗测试', '<div style="height:260px">content</div>', {
                floating: true,
                stack: true,
                initialMobileBox: { width: 320, height: 320 },
            });
            const subOvPadTop = parseFloat(getComputedStyle(sub.overlay).paddingTop) || 0;
            const subRect = sub.modal.getBoundingClientRect();
            pw.closeSubModal({ overlay: sub.overlay });
            closeFloatingGroupManager();
            return {
                rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height, bottom: rect.bottom },
                ovPadTop,
                modalPadTop,
                hasResized,
                hasTouchWin,
                undefStorage,
                subOvPadTop,
                subTop: subRect.top,
            };
        })()`);
        assert.equal(t1.hasResized, true, 'Group Manager must enter floating resized mode via attachModalWindowControls');
        assert.equal(t1.hasTouchWin, false, 'Group Manager has no fullscreen btn so wbo-touch-window must be false');
        assert.equal(t1.undefStorage, null, 'Must never write wbo-window-size:undefined');
        assert.equal(t1.ovPadTop, 59, 'Merged floating overlay rule must apply 59px safe-area top inset');
        assert.equal(t1.modalPadTop, 0, 'Resized modal itself must have 0 padding so safe area is single-counted');
        assert.ok(t1.rect.top >= 59, `Group Manager top (${t1.rect.top}) must clear 59px Dynamic Island`);
        assert.ok(t1.rect.bottom <= 844 - 34 + 1, `Group Manager bottom (${t1.rect.bottom}) must clear 34px bottom inset`);
        assert.equal(t1.subOvPadTop, 59, 'Generic floating submodal overlay must also apply 59px safe-area top inset');
        assert.ok(t1.subTop >= 59, `Generic floating submodal top (${t1.subTop}) must clear Dynamic Island`);

        // 2. R21-39: Real visualViewport offsetTop + tiny keyboard min-height unlock + focus/IME scroll fit + post-keyboard restore
        const t2 = await browser.evalJs(`(async () => {
            const { pw, dialogs, closeFloatingGroupManager } = window.__wbo;
            dialogs.openManageGroupsModal();
            const overlay = document.getElementById(pw.GROUP_MGR_OVERLAY_ID);
            const modal = overlay.querySelector('.wbo-gm-floating-panel');
            const scrollHost = modal.querySelector('.wbo-step-scroll');
            const beforeRect = modal.getBoundingClientRect();
            const boxBefore = { left: beforeRect.left, top: beforeRect.top, width: beforeRect.width, height: beforeRect.height };

            // Open inline create row and focus input
            modal.querySelector('#wbo-gm-new-btn').click();
            const input = modal.querySelector('input[type="text"], .wbo-input');
            input.focus();

            // Simulate tiny virtual keyboard viewport with offsetTop=20, height=230
            window.__setMockVv({ width: 390, height: 230, offsetTop: 20, offsetLeft: 0 });
            const kbRect = modal.getBoundingClientRect();
            const kbMinHeight = modal.style.minHeight;
            const kbScrollMaxH = scrollHost.style.maxHeight;

            // Simulate keyboard dismiss
            input.blur();
            window.__setMockVv({ width: 390, height: 844, offsetTop: 0, offsetLeft: 0 });
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const afterRect = modal.getBoundingClientRect();
            const afterScrollMaxH = scrollHost.style.maxHeight;
            const undefStorage = localStorage.getItem('wbo-window-size:undefined');

            closeFloatingGroupManager();
            return {
                boxBefore,
                kbRect: { top: kbRect.top, height: kbRect.height, bottom: kbRect.bottom },
                kbMinHeight,
                kbScrollMaxH,
                afterRect: { left: afterRect.left, top: afterRect.top, width: afterRect.width, height: afterRect.height },
                afterScrollMaxH,
                undefStorage,
            };
        })()`);
        assert.equal(t2.kbMinHeight, '0px', 'Tiny keyboard state must unlock hard 250px min-height');
        assert.ok(t2.kbRect.height < 250, `Tiny keyboard modal height (${t2.kbRect.height}) must shrink below 250px`);
        assert.ok(t2.kbRect.top >= 20 + 59 - 1, `Keyboard modal top (${t2.kbRect.top}) must respect vv.offsetTop (20) + safeTop (59)`);
        assert.ok(t2.kbRect.bottom <= 20 + 230 - 34 + 1, `Keyboard modal bottom (${t2.kbRect.bottom}) must stay inside visualViewport`);
        assert.ok(Boolean(t2.kbScrollMaxH), 'Keyboard state must adjust internal scroll container max-height');
        assert.equal(t2.afterScrollMaxH, '', 'Dismissing keyboard must clear temporary scroll container max-height');
        assert.ok(Math.abs(t2.afterRect.height - t2.boxBefore.height) <= 2, `Post-keyboard height (${t2.afterRect.height}) must restore original (${t2.boxBefore.height})`);
        assert.ok(Math.abs(t2.afterRect.top - t2.boxBefore.top) <= 2, `Post-keyboard top (${t2.afterRect.top}) must restore original (${t2.boxBefore.top})`);
        assert.equal(t2.undefStorage, null, 'Keyboard transitions must never write wbo-window-size:undefined');

        // 3. R21-39: Prompt / auto-height unaffected
        const t3 = await browser.evalJs(`(() => {
            const { pw } = window.__wbo;
            const p = pw.createSubModal('确认操作', '<p>正文</p>', {
                stack: true,
                prompt: true,
                autoHeight: true,
                small: true,
            });
            const promptResized = p.modal.classList.contains('is-resized');
            const promptTouch = p.modal.classList.contains('wbo-touch-window');
            const promptPadTop = parseFloat(getComputedStyle(p.overlay).paddingTop) || 0;
            pw.closeSubModal({ overlay: p.overlay });
            return { promptResized, promptTouch, promptPadTop };
        })()`);
        assert.equal(t3.promptResized, false, 'Prompt/auto-height modal must not be forced into is-resized');
        assert.equal(t3.promptTouch, false, 'Prompt/auto-height modal must not get wbo-touch-window');
        assert.equal(t3.promptPadTop, 59, 'Prompt overlay L908-920 safe-area padding must remain intact');

        // 4. R21-26#4: 10x open/close Group Manager DOM leak audit
        const t4 = await browser.evalJs(`(() => {
            const { pw, panel, dialogs, closeFloatingGroupManager } = window.__wbo;
            const baselineNodes = document.body.querySelectorAll('*').length;
            const deltas = [];
            for (let i = 0; i < 10; i++) {
                dialogs.openManageGroupsModal();
                const overlay = document.getElementById(pw.GROUP_MGR_OVERLAY_ID);
                if (i % 2 === 0) {
                    overlay.querySelector('#wbo-gm-new-btn')?.click();
                }
                closeFloatingGroupManager();
                deltas.push(document.body.querySelectorAll('*').length - baselineNodes);
            }
            return {
                baselineNodes,
                deltas,
                maxDelta: Math.max(...deltas),
                remainingGm: document.querySelectorAll('#wbo-gm-floating-overlay, .wbo-gm-floating-panel, .wbo-resize-edge').length,
                syncRefCleared: panel.syncFloatingGroupManager === null,
                undefStorage: localStorage.getItem('wbo-window-size:undefined'),
            };
        })()`);
        assert.equal(t4.maxDelta, 0, `10x open/close Group Manager must have 0 DOM leak delta, got ${JSON.stringify(t4.deltas)}`);
        assert.equal(t4.remainingGm, 0, 'Zero orphaned Group Manager or resize-edge nodes may remain');
        assert.equal(t4.syncRefCleared, true, 'panel.syncFloatingGroupManager must be cleared on close');
        assert.equal(t4.undefStorage, null, '10x open/close must never write wbo-window-size:undefined');

        // 5. B06: suspendParentOverlay reference-set suspend/resume protocol
        const t5 = await browser.evalJs(`(() => {
            const { pw } = window.__wbo;
            const parent = pw.createSubModal('去重工作台', '<div class="wbo-step-scroll" style="height:180px;overflow:auto;"><div style="height:900px;">items</div></div>', {
                wide: true,
                pinnedLayout: true,
                windowClass: 'wbo-dedup-modal',
            });
            const scrollEl = parent.modal.querySelector('.wbo-step-scroll');
            scrollEl.scrollTop = 180;
            const beforeScroll = scrollEl.scrollTop;

            // Open C1 suspending parent by HTMLElement
            const c1 = pw.createSubModal('删除确认 1', '<p>confirm 1</p>', {
                stack: true,
                prompt: true,
                autoHeight: true,
                suspendParentOverlay: parent.overlay,
            });
            const afterC1 = {
                isSet: parent.overlay._suspendedByOverlays instanceof Set,
                size: parent.overlay._suspendedByOverlays?.size ?? -1,
                display: parent.overlay.style.display,
                heavyAttr: parent.overlay.getAttribute('data-wbo-heavy-suspended'),
                ariaHidden: parent.overlay.getAttribute('aria-hidden'),
            };

            // Open nested C2 suspending same parent by string ID
            const c2 = pw.createSubModal('删除确认 2', '<p>confirm 2</p>', {
                stack: true,
                prompt: true,
                autoHeight: true,
                suspendParentOverlay: parent.overlay.id,
            });
            const sizeWithC2 = parent.overlay._suspendedByOverlays?.size ?? -1;

            // Close C2 -> parent MUST stay suspended (size 1)
            pw.closeSubModal({ overlay: c2.overlay });
            const afterCloseC2 = {
                size: parent.overlay._suspendedByOverlays?.size ?? -1,
                display: parent.overlay.style.display,
                ariaHidden: parent.overlay.getAttribute('aria-hidden'),
            };

            // Duplicate close C2 -> idempotent, no throw, parent still suspended
            pw.closeSubModal({ overlay: c2.overlay });
            const afterDupCloseC2 = {
                size: parent.overlay._suspendedByOverlays?.size ?? -1,
                display: parent.overlay.style.display,
            };

            // Close C1 -> parent restores visibility, aria-hidden, and scrollTop
            pw.closeSubModal({ overlay: c1.overlay });
            const afterCloseC1 = {
                size: parent.overlay._suspendedByOverlays?.size ?? -1,
                display: parent.overlay.style.display,
                heavyAttr: parent.overlay.getAttribute('data-wbo-heavy-suspended'),
                ariaHidden: parent.overlay.getAttribute('aria-hidden'),
                scrollTop: scrollEl.scrollTop,
            };

            // closeSubModal('all') string path
            const c3 = pw.createSubModal('删除确认 3', '<p>confirm 3</p>', {
                stack: true,
                prompt: true,
                autoHeight: true,
                suspendParentOverlay: parent.overlay,
            });
            const suspendedByC3 = parent.overlay.style.display === 'none';
            pw.closeSubModal('all');
            const remainingSubmodals = document.querySelectorAll('.wbo-submodal-overlay').length;

            return {
                beforeScroll,
                afterC1,
                sizeWithC2,
                afterCloseC2,
                afterDupCloseC2,
                afterCloseC1,
                suspendedByC3,
                remainingSubmodals,
            };
        })()`);
        assert.equal(t5.beforeScroll, 180, 'Parent scroll container must be scrolled to 180px before suspend');
        assert.equal(t5.afterC1.isSet, true, 'Parent overlay must track _suspendedByOverlays as a Set');
        assert.equal(t5.afterC1.size, 1, 'Size must be 1 after C1 mounts');
        assert.equal(t5.afterC1.display, 'none', 'Parent overlay must be hidden when suspended');
        assert.equal(t5.afterC1.heavyAttr, '1', 'Parent overlay must carry data-wbo-heavy-suspended="1"');
        assert.equal(t5.afterC1.ariaHidden, 'true', 'Parent overlay must carry aria-hidden="true" while suspended');
        assert.equal(t5.sizeWithC2, 2, 'Nested C2 must increment _suspendedByOverlays size to 2');
        assert.equal(t5.afterCloseC2.size, 1, 'Closing top nested C2 must decrement size to 1');
        assert.equal(t5.afterCloseC2.display, 'none', 'Closing top nested C2 must NOT prematurely restore parent');
        assert.equal(t5.afterCloseC2.ariaHidden, 'true', 'Parent aria-hidden must remain true while C1 is open');
        assert.equal(t5.afterDupCloseC2.size, 1, 'Duplicate close of C2 must be idempotent');
        assert.equal(t5.afterDupCloseC2.display, 'none', 'Duplicate close of C2 must keep parent suspended');
        assert.equal(t5.afterCloseC1.size, 0, 'Closing last child C1 must drop size to 0');
        assert.equal(t5.afterCloseC1.display, '', 'Parent display must restore when size returns to 0');
        assert.equal(t5.afterCloseC1.heavyAttr, null, 'data-wbo-heavy-suspended must be removed on restore');
        assert.equal(t5.afterCloseC1.ariaHidden, null, 'aria-hidden must be restored on resume');
        assert.equal(t5.afterCloseC1.scrollTop, 180, 'Parent scrollTop must be restored on resume');
        assert.equal(t5.suspendedByC3, true, 'C3 must suspend parent');
        assert.equal(t5.remainingSubmodals, 0, "closeSubModal('all') must remove all submodal overlays cleanly");

        console.log('[R21 W1a-D Mobile Window Browser Regression] PASS (5/5 checks: dynamic-island-safe-area, visualViewport-keyboard-restore, prompt-desktop-isolation, gm-10x-zero-leak, suspendParentOverlay-refcount-protocol)');
    } finally {
        browser.close();
    }
}

run().catch((err) => {
    console.error('[R21 W1a-D Mobile Window Browser Regression] FAIL:', err);
    process.exit(1);
});
