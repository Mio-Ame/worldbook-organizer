import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function findChrome() {
    for (const p of [
        process.env.WBO_BROWSER_BIN,
        process.env.CHROMIUM_PATH,
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/usr/bin/google-chrome',
    ].filter(Boolean)) {
        if (existsSync(p)) return p;
    }
    throw new Error('No Chromium/Chrome binary found');
}

function connectWs(wsUrl) {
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
                    header = Buffer.from([0x81, 0x80 | payload.length]);
                } else if (payload.length < 65536) {
                    header = Buffer.alloc(4);
                    header[0] = 0x81; header[1] = 0xfe; header.writeUInt16BE(payload.length, 2);
                } else {
                    header = Buffer.alloc(10);
                    header[0] = 0x81; header[1] = 0xff; header.writeBigUInt64BE(BigInt(payload.length), 2);
                }
                const masked = Buffer.alloc(payload.length);
                for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
                sock.write(Buffer.concat([header, mask, masked]));
            },
            close() { sock.destroy(); },
        };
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
                    len = buf.readUInt16BE(2); offset = 4;
                } else if (len === 127) {
                    if (buf.length < 10) return;
                    len = Number(buf.readBigUInt64BE(2)); offset = 10;
                }
                if (buf.length < offset + len) return;
                const payload = buf.subarray(offset, offset + len);
                buf = buf.subarray(offset + len);
                if (opcode === 1) emit('message', { data: payload.toString('utf8') });
            }
        });
        sock.on('error', rej);
    });
}

async function launchPage() {
    const bin = findChrome();
    const port = 9300 + Math.floor(Math.random() * 500);
    const proc = spawn(bin, [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${port}`,
        'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });

    let wsUrl = '';
    for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 150));
        try {
            const list = await new Promise((res, rej) => {
                http.get(`http://127.0.0.1:${port}/json/list`, (resp) => {
                    let data = '';
                    resp.on('data', (c) => { data += c; });
                    resp.on('end', () => res(JSON.parse(data)));
                }).on('error', rej);
            });
            const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
            if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
        } catch {}
    }
    if (!wsUrl) { proc.kill('SIGKILL'); throw new Error('Failed to connect to Chromium CDP'); }

    const ws = await connectWs(wsUrl);
    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id && pending.has(msg.id)) {
            const { res, rej } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) rej(new Error(msg.error.message));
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
    return {
        send,
        async evalJs(expression) {
            const out = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (out.exceptionDetails) throw new Error(out.exceptionDetails.text || JSON.stringify(out.exceptionDetails));
            return out.result?.value;
        },
        close() {
            ws.close();
            proc.kill('SIGKILL');
        },
    };
}

const cssBundle = [
    'styles/10-base-window.css',
    'styles/20-manager-lists.css',
    'styles/40-organize-ai.css',
    'styles/50-entry-browser.css',
    'styles/60-responsive-media.css',
    'styles/90-stitch-dedup.css',
    'styles/95-ui-liquid.css',
].map(readText).join('\n');

const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>${cssBundle}</style>
</head>
<body>
<div class="wbo-modal wbo-stitch-modal wbo-theme-dark wbo-ui-liquid" id="root" style="width:360px;padding:12px;">
  <label class="wbo-ai-pick-row" id="ai-row"><input type="checkbox" id="ai-cb" /><span>AI Row</span></label>
  <label class="wbo-stitch-rename-mode" id="merge-a"><input type="radio" name="m" value="a" /><span>A</span></label>
  <label class="wbo-stitch-rename-mode" id="merge-b"><input type="radio" name="m" value="b" /><span>B</span></label>
  <label class="wbo-batch-export-option" id="exp-row"><input type="radio" name="exp" value="1" /><span>Export</span></label>
  <label class="wbo-del-group-books-opt" id="del-row"><input type="checkbox" id="del-cb" /><span>Del</span></label>
  <label class="wbo-tool-switch" id="sw-on"><input type="checkbox" checked /><span class="wbo-switch-track" aria-hidden="true"></span></label>
  <label class="wbo-tool-switch" id="sw-dis"><input type="checkbox" disabled /><span class="wbo-switch-track" aria-hidden="true"></span></label>
</div>
</body>
</html>`;

const page = await launchPage();
try {
    await page.send('Emulation.setDeviceMetricsOverride', {
        width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
    });
    const { frameTree } = await page.send('Page.getFrameTree');
    await page.send('Page.setDocumentContent', { frameId: frameTree.frame.id, html });

    const res = await page.evalJs(`(() => {
        const bg = (id) => getComputedStyle(document.getElementById(id)).backgroundColor;
        const bc = (id) => getComputedStyle(document.getElementById(id)).borderColor;

        const aiBefore = bg('ai-row');
        document.getElementById('ai-row').classList.add('is-selected');
        const aiAfter = bg('ai-row');

        const mergeBefore = bc('merge-a');
        document.getElementById('merge-a').classList.add('is-selected');
        const mergeAfter = bc('merge-a');

        const expBefore = bg('exp-row');
        document.getElementById('exp-row').classList.add('is-selected');
        const expAfter = bg('exp-row');

        const delBefore = bg('del-row');
        document.getElementById('del-row').classList.add('is-selected');
        const delAfter = bg('del-row');

        const trackOn = getComputedStyle(document.querySelector('#sw-on > .wbo-switch-track'));
        const trackDis = getComputedStyle(document.querySelector('#sw-dis > .wbo-switch-track'));
        const swEl = document.getElementById('sw-on');
        const swStyle = getComputedStyle(swEl);
        const swRect = swEl.getBoundingClientRect();

        return {
            aiChanged: aiBefore !== aiAfter,
            mergeChanged: mergeBefore !== mergeAfter,
            expChanged: expBefore !== expAfter,
            delChanged: delBefore !== delAfter,
            trackBoxShadow: trackOn.boxShadow,
            disOpacity: parseFloat(trackDis.opacity),
            disCursor: trackDis.cursor,
            mobileSwWidth: swRect.width,
            mobileSwHeight: swRect.height,
            mobileSwMinHeight: parseFloat(swStyle.minHeight),
            mobileSwMinWidth: parseFloat(swStyle.minWidth),
        };
    })()`);

    assert.equal(res.aiChanged, true, 'R21-8 .wbo-ai-pick-row.is-selected must change visual style');
    assert.equal(res.mergeChanged, true, 'R21-8 .wbo-stitch-rename-mode.is-selected must change border style');
    assert.equal(res.expChanged, true, 'R21-8 .wbo-batch-export-option.is-selected must change visual style');
    assert.equal(res.delChanged, true, 'R21-8 .wbo-del-group-books-opt.is-selected must change visual style');
    assert.ok(res.trackBoxShadow === 'none' || res.trackBoxShadow.includes('inset'), `R21-24 .wbo-switch-track must have zero outer glow, got ${res.trackBoxShadow}`);
    assert.ok(Math.abs(res.disOpacity - 0.45) < 0.05, `R21-24 disabled track opacity expected ~0.45, got ${res.disOpacity}`);
    assert.equal(res.disCursor, 'not-allowed', 'R21-24 disabled track cursor must be not-allowed');
    assert.ok(res.mobileSwHeight >= 30 && res.mobileSwWidth >= 36, `R21-24 mobile switch rect expected >=36x30, got ${res.mobileSwWidth}x${res.mobileSwHeight}`);

    console.log('[R21 W3b-D Browser Regression] PASS (4/4 checks: is-selected-visual-sync, switch-zero-glow, switch-disabled-state, mobile-touch-target)');
} finally {
    page.close();
}
