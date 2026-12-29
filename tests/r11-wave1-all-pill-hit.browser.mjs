import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function findBrowserBin() {
    const candidates = [
        process.env.WBO_BROWSER_BIN,
        '/usr/bin/chromium',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium-browser',
    ].filter(Boolean);
    return candidates.find((p) => fs.existsSync(p)) || '';
}

function connectWs(wsUrl) {
    return new Promise((resolve, reject) => {
        const u = new URL(wsUrl);
        const key = crypto.randomBytes(16).toString('base64');
        const req = http.request({
            host: u.hostname,
            port: u.port,
            path: u.pathname + u.search,
            headers: {
                Connection: 'Upgrade',
                Upgrade: 'websocket',
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': key,
            },
        });
        req.on('error', reject);
        req.on('upgrade', (_res, socket, head) => {
            let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
            const listeners = new Set();
            socket.on('data', (chunk) => {
                buf = Buffer.concat([buf, chunk]);
                while (buf.length >= 2) {
                    const b0 = buf[0];
                    const b1 = buf[1];
                    const opcode = b0 & 0x0f;
                    const masked = (b1 & 0x80) !== 0;
                    let len = b1 & 0x7f;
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
                    const maskLen = masked ? 4 : 0;
                    if (buf.length < offset + maskLen + len) return;
                    let payload = buf.subarray(offset + maskLen, offset + maskLen + len);
                    if (masked) {
                        const mask = buf.subarray(offset, offset + 4);
                        payload = Buffer.from(payload);
                        for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
                    }
                    buf = buf.subarray(offset + maskLen + len);
                    if (opcode === 0x01) {
                        const text = payload.toString('utf8');
                        for (const fn of listeners) fn(text);
                    } else if (opcode === 0x08) {
                        socket.end();
                    }
                }
            });
            const sendText = (text) => {
                const payload = Buffer.from(text, 'utf8');
                const mask = crypto.randomBytes(4);
                let header;
                if (payload.length < 126) {
                    header = Buffer.alloc(6);
                    header[0] = 0x81;
                    header[1] = 0x80 | payload.length;
                    mask.copy(header, 2);
                } else if (payload.length < 65536) {
                    header = Buffer.alloc(8);
                    header[0] = 0x81;
                    header[1] = 0x80 | 126;
                    header.writeUInt16BE(payload.length, 2);
                    mask.copy(header, 4);
                } else {
                    header = Buffer.alloc(14);
                    header[0] = 0x81;
                    header[1] = 0x80 | 127;
                    header.writeBigUInt64BE(BigInt(payload.length), 2);
                    mask.copy(header, 10);
                }
                const masked = Buffer.alloc(payload.length);
                for (let i = 0; i < payload.length; i += 1) masked[i] = payload[i] ^ mask[i % 4];
                socket.write(Buffer.concat([header, masked]));
            };
            resolve({
                sendText,
                onMessage: (fn) => listeners.add(fn),
                close: () => { try { socket.destroy(); } catch { /* ignore */ } },
            });
        });
        req.end();
    });
}

function fetchJson(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let data = '';
            res.on('data', (c) => { data += c; });
            res.on('end', () => {
                try { resolve(JSON.parse(data)); }
                catch (e) { reject(e); }
            });
        }).on('error', reject);
    });
}

function buildFixtureHtml() {
    const cssFiles = [
        'styles/10-base-window.css',
        'styles/20-manager-lists.css',
        'styles/30-dropdown-select2.css',
        'styles/31-editor-dropdown.css',
        'styles/60-responsive-media.css',
    ];
    const inlineCss = cssFiles.map((rel) => {
        const text = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
        return `/* === ${rel} === */\n${text}`;
    }).join('\n');

    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${inlineCss}</style>
<style>
  body { margin: 0; padding: 12px; background: #1b1d22; color: #e8eaed; font-family: system-ui, sans-serif; }
  .host-box { width: 346px; margin-bottom: 18px; position: relative; background: #202328; --wbo-dropdown-base: #202328; --wbo-surface: #202328; --wbo-dropdown-ink: #e8eaed; border: 1px solid #444; }
  .select2-results__options { max-height: 120px; overflow: auto; margin: 0; padding: 0; list-style: none; }
  .select2-results__option { padding: 6px 10px; }
  .wbo-pop-wrap { --wbo-enhanced-base: #202328; --wbo-script-bg: #202328; --wbo-script-fg: #e8eaed; }
</style>
</head>
<body>
  <select id="world_info" multiple hidden>
    <option value="0" selected>测试书甲</option>
    <option value="1">测试书乙</option>
    <option value="2">测试书丙</option>
  </select>
  <div id="global-dropdown" class="select2-dropdown host-box" data-wbo-instance-role="global">
    <div class="wbo-dd-filter-bar wbo-global-dd-bar" data-test-bar="global"></div>
    <div class="select2-results">
      <ul class="select2-results__options">
        <li class="select2-results__option" data-wbo-group="g1">测试书甲</li>
        <li class="select2-results__option" data-wbo-group="g2">测试书乙</li>
        <li class="select2-results__option" data-wbo-group="g3">测试书丙</li>
      </ul>
    </div>
  </div>
  <div id="editor-dropdown" class="select2-dropdown host-box" data-wbo-instance-role="editor">
    <div class="wbo-dd-filter-bar" data-test-bar="editor"></div>
  </div>
  <div id="gr-global-dropdown-container" class="host-box wbo-pop-wrap" data-wbo-enhanced-style="1" data-wbo-popover-role="global">
    <div class="wbo-dd-filter-bar wbo-pop-filter-bar" data-test-bar="enhanced"></div>
  </div>
<script>
  const GROUPS = Array.from({ length: 30 }, (_, i) => ({
    id: 'g' + (i + 1),
    label: '测试分组' + String(i + 1).padStart(2, '0') + (i % 3 === 0 ? '较长名称' : ''),
  }));
  window.__STATE__ = {
    global: { active: 'g2', allSwitchCount: 0, expandToggleCount: 0, foldState: { g1: false, g2: true }, savedScrollLeft: 0 },
    editor: { active: 'g1', allSwitchCount: 0, expandToggleCount: 0 },
    enhanced: { active: 'g3', allSwitchCount: 0, expandToggleCount: 0 },
  };
  function mountBar(barEl, key) {
    const st = window.__STATE__[key];
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'wbo-dd-pill is-pinned-all' + (st.active === '__all__' ? ' is-active' : '');
    allBtn.setAttribute('data-wbo-pill', '__all__');
    allBtn.setAttribute('aria-pressed', String(st.active === '__all__'));
    allBtn.textContent = '全部';

    const divider = document.createElement('span');
    divider.className = 'wbo-dd-divider';
    divider.setAttribute('aria-hidden', 'true');

    const scrollEl = document.createElement('div');
    scrollEl.className = 'wbo-dd-pill-scroll';
    for (const g of GROUPS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wbo-dd-pill' + (st.active === g.id ? ' is-active' : '');
      btn.setAttribute('data-wbo-pill', g.id);
      btn.setAttribute('aria-pressed', String(st.active === g.id));
      btn.textContent = g.label;
      scrollEl.appendChild(btn);
    }

    const expandBtn = document.createElement('button');
    expandBtn.type = 'button';
    expandBtn.className = 'wbo-dd-expand-btn wbo-pill-expand-btn';
    expandBtn.setAttribute('aria-expanded', 'false');
    expandBtn.innerHTML = '<i class="wbo-toolbar-chevron" aria-hidden="true"></i>';

    // Exact DOM order from src/native-filter/dropdown-bar.js:422
    barEl.append(allBtn, divider, scrollEl, expandBtn);
    barEl.style.setProperty('--wbo-all-pill-reserve', (allBtn.offsetWidth + 12) + 'px');

    barEl.addEventListener('click', (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      const exp = target?.closest('.wbo-pill-expand-btn');
      if (exp) {
        st.expandToggleCount += 1;
        const next = !barEl.classList.contains('is-expanded');
        if (next) st.savedScrollLeft = scrollEl.scrollLeft;
        barEl.classList.toggle('is-expanded', next);
        exp.setAttribute('aria-expanded', String(next));
        barEl.style.setProperty('--wbo-all-pill-reserve', (allBtn.offsetWidth + 12) + 'px');
        if (!next) scrollEl.scrollLeft = st.savedScrollLeft;
        return;
      }
      const pill = target?.closest('.wbo-dd-pill');
      if (!pill) return;
      const pid = pill.getAttribute('data-wbo-pill');
      if (pid === '__all__') st.allSwitchCount += 1;
      st.active = pid;
      for (const p of barEl.querySelectorAll('.wbo-dd-pill')) {
        const isAct = p.getAttribute('data-wbo-pill') === pid;
        p.classList.toggle('is-active', isAct);
        p.setAttribute('aria-pressed', String(isAct));
      }
    });
  }
  mountBar(document.querySelector('[data-test-bar="global"]'), 'global');
  mountBar(document.querySelector('[data-test-bar="editor"]'), 'editor');
  mountBar(document.querySelector('[data-test-bar="enhanced"]'), 'enhanced');
  window.__WBO_FIXTURE_READY__ = true;
</script>
</body>
</html>`;
}

async function launchChromiumCdp(htmlContent) {
    const bin = findBrowserBin();
    if (!bin) throw new Error('Chromium binary not found');
    const port = 19222 + Math.floor(Math.random() * 10000);
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-cdp-'));
    const proc = spawn(bin, [
        '--headless=new',
        '--no-proxy-server',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${userDataDir}`,
        'about:blank',
    ], { stdio: 'ignore' });

    let target = null;
    for (let i = 0; i < 60; i += 1) {
        try {
            const list = await fetchJson(`http://127.0.0.1:${port}/json/list`);
            target = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
            if (target) break;
        } catch { /* wait */ }
        await new Promise((r) => setTimeout(r, 100));
    }
    if (!target) {
        proc.kill('SIGKILL');
        throw new Error('Failed to connect to Chromium CDP');
    }

    const ws = await connectWs(target.webSocketDebuggerUrl);
    let seq = 0;
    const pending = new Map();
    ws.onMessage((raw) => {
        const msg = JSON.parse(raw);
        if (msg.id && pending.has(msg.id)) {
            const { resolve, reject } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
        }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++seq;
        const timer = setTimeout(() => {
            if (pending.has(id)) {
                pending.delete(id);
                reject(new Error(`CDP timeout on ${method}`));
            }
        }, 8000);
        pending.set(id, {
            resolve: (v) => { clearTimeout(timer); resolve(v); },
            reject: (e) => { clearTimeout(timer); reject(e); },
        });
        ws.sendText(JSON.stringify({ id, method, params }));
    });
    const evalFn = async (fn, ...args) => {
        const expr = `(${fn.toString()})(...${JSON.stringify(args)})`;
        const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
        if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime.evaluate failed');
        }
        return res.result?.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', {
        width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
    });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

    const { frameTree } = await send('Page.getFrameTree');
    await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html: htmlContent });

    for (let i = 0; i < 60; i += 1) {
        const ready = await evalFn(() => Boolean(window.__WBO_FIXTURE_READY__));
        if (ready) break;
        await new Promise((r) => setTimeout(r, 50));
    }

    return {
        send,
        evalFn,
        async tapPoint(x, y) {
            await send('Input.dispatchTouchEvent', {
                type: 'touchStart',
                touchPoints: [{ x, y, id: 1, radiusX: 1, radiusY: 1, force: 1 }],
            });
            await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await evalFn(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        },
        async close() {
            ws.close();
            proc.kill('SIGKILL');
            try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
        },
    };
}

test('R11 Wave 1: expanded global/editor/enhanced pill bars hit pinned "全部" at center & inner edge before and after vertical scroll', async (t) => {
    if (!findBrowserBin()) {
        t.skip('No local Chromium binary available');
        return;
    }
    const cdp = await launchChromiumCdp(buildFixtureHtml());
    t.after(async () => {
        await cdp.close();
    });

    // 1. Single-row horizontal scroll to the end works cleanly before expanding
    const singleRow = await cdp.evalFn(() => {
        const bar = document.querySelector('[data-test-bar="global"]');
        const rail = bar.querySelector('.wbo-dd-pill-scroll');
        const maxScroll = rail.scrollWidth - rail.clientWidth;
        rail.scrollLeft = rail.scrollWidth;
        return { maxScroll, atEnd: Math.abs(rail.scrollLeft - maxScroll) <= 2 };
    });
    assert.ok(singleRow.maxScroll > 0, 'single-row rail must be horizontally scrollable');
    assert.equal(singleRow.atEnd, true, 'single-row rail must scroll all the way to the end');

    // 2. Verify keyboard Tab order keeps allBtn -> scroll pills -> expandBtn (DOM order untouched)
    const tabOrder = await cdp.evalFn(() => {
        const bar = document.querySelector('[data-test-bar="global"]');
        const buttons = [...bar.querySelectorAll('button')];
        return {
            firstIsAll: buttons[0]?.classList.contains('is-pinned-all'),
            lastIsExpand: buttons[buttons.length - 1]?.classList.contains('wbo-pill-expand-btn'),
            count: buttons.length,
        };
    });
    assert.equal(tabOrder.firstIsAll, true, 'allBtn must remain first in Tab/DOM order');
    assert.equal(tabOrder.lastIsExpand, true, 'expandBtn must remain last in Tab/DOM order');

    // 3. Expand global bar (non-all group g2 is active), verify coordinate hit at center AND inner edge
    const expandRect = await cdp.evalFn(() => {
        const r = document.querySelector('[data-test-bar="global"] .wbo-pill-expand-btn').getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await cdp.tapPoint(expandRect.x, expandRect.y);
    await new Promise((r) => setTimeout(r, 180));

    const checkHits = async (barAttr) => cdp.evalFn((attr) => {
        const bar = document.querySelector(`[data-test-bar="${attr}"]`);
        const all = bar.querySelector('.is-pinned-all');
        const exp = bar.querySelector('.wbo-pill-expand-btn');
        const rail = bar.querySelector('.wbo-dd-pill-scroll');
        const rAll = all.getBoundingClientRect();
        const rExp = exp.getBoundingClientRect();
        const centerTarget = document.elementFromPoint(rAll.left + rAll.width / 2, rAll.top + rAll.height / 2);
        const innerEdgeTarget = document.elementFromPoint(rAll.right - 2, rAll.top + rAll.height / 2);
        const expTarget = document.elementFromPoint(rExp.left + rExp.width / 2, rExp.top + rExp.height / 2);
        const csAll = getComputedStyle(all);
        const csExp = getComputedStyle(exp);
        return {
            expanded: bar.classList.contains('is-expanded'),
            centerHitSelf: centerTarget === all || all.contains(centerTarget),
            centerHitClass: String(centerTarget?.className || ''),
            innerEdgeHitSelf: innerEdgeTarget === all || all.contains(innerEdgeTarget),
            innerEdgeHitClass: String(innerEdgeTarget?.className || ''),
            expandHitSelf: expTarget === exp || exp.contains(expTarget),
            allZ: Number(csAll.zIndex) || 0,
            expZ: Number(csExp.zIndex) || 0,
            allOpacity: Number(csAll.opacity),
            allBg: csAll.backgroundColor,
            allCenter: { x: rAll.left + rAll.width / 2, y: rAll.top + rAll.height / 2 },
            allInnerEdge: { x: rAll.right - 2, y: rAll.top + rAll.height / 2 },
            expCenter: { x: rExp.left + rExp.width / 2, y: rExp.top + rExp.height / 2 },
            railScrollable: rail.scrollHeight > rail.clientHeight,
            railScrollTop: rail.scrollTop,
        };
    }, barAttr);

    const beforeScroll = await checkHits('global');
    assert.equal(beforeScroll.expanded, true, 'global bar must be expanded');
    assert.equal(beforeScroll.centerHitSelf, true, `center of 全部 must hit itself, got "${beforeScroll.centerHitClass}"`);
    assert.equal(beforeScroll.innerEdgeHitSelf, true, `inner edge of 全部 must hit itself, got "${beforeScroll.innerEdgeHitClass}"`);
    assert.equal(beforeScroll.expandHitSelf, true, 'expand arrow must still hit itself');
    assert.ok(beforeScroll.allZ > 0 && beforeScroll.allZ < beforeScroll.expZ,
        `全部 z-index (${beforeScroll.allZ}) must be > 0 and strictly < expandBtn (${beforeScroll.expZ})`);
    assert.equal(beforeScroll.allOpacity, 1, 'expanded 全部 must be opaque (no bleed-through)');

    // 4. Real touch tap on center of "全部" switches back to __all__ exactly 1 time
    const select2Before = await cdp.evalFn(() => [...document.getElementById('world_info').selectedOptions].map((o) => o.textContent));
    await cdp.tapPoint(beforeScroll.allCenter.x, beforeScroll.allCenter.y);
    const afterTap1 = await cdp.evalFn(() => ({
        state: window.__STATE__.global,
        selected: [...document.getElementById('world_info').selectedOptions].map((o) => o.textContent),
        optionCount: document.getElementById('world_info').options.length,
    }));
    assert.equal(afterTap1.state.active, '__all__', 'tapping 全部 must switch active pill to __all__');
    assert.equal(afterTap1.state.allSwitchCount, 1, 'tapping 全部 must fire exactly once');
    assert.equal(afterTap1.state.expandToggleCount, 1, 'tapping 全部 must not toggle expand arrow');
    assert.deepEqual(afterTap1.selected, select2Before, 'Select2 selected values must remain unchanged');
    assert.equal(afterTap1.optionCount, 3, 'mounted Select2 option set must remain unchanged');

    // 5. Re-select a non-all pill in the scrollable rail via real coordinates, then vertically scroll past row 1
    const secondRowPill = await cdp.evalFn(() => {
        const bar = document.querySelector('[data-test-bar="global"]');
        const rail = bar.querySelector('.wbo-dd-pill-scroll');
        const allRect = bar.querySelector('.is-pinned-all').getBoundingClientRect();
        const candidate = [...rail.querySelectorAll('.wbo-dd-pill')].find((el) => {
            const r = el.getBoundingClientRect();
            return r.top > allRect.bottom + 2 && r.bottom <= rail.getBoundingClientRect().bottom;
        });
        if (!candidate) return null;
        const r = candidate.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
            id: candidate.getAttribute('data-wbo-pill'),
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
            hitSelf: hit === candidate || candidate.contains(hit),
        };
    });
    assert.ok(secondRowPill, 'subsequent pill in scrollable rail must be visible');
    assert.equal(secondRowPill.hitSelf, true, 'subsequent pill must be directly hittable');
    await cdp.tapPoint(secondRowPill.x, secondRowPill.y);
    assert.equal(await cdp.evalFn(() => window.__STATE__.global.active), secondRowPill.id);

    // Vertically scroll rail past first row and re-test center + inner edge of 全部
    await cdp.evalFn(() => {
        const rail = document.querySelector('[data-test-bar="global"] .wbo-dd-pill-scroll');
        rail.scrollTop = 44;
    });
    const afterScroll = await checkHits('global');
    assert.ok(afterScroll.railScrollTop >= 30 || !afterScroll.railScrollable, 'rail scrolled past first row');
    assert.equal(afterScroll.centerHitSelf, true, `after vertical scroll, center of 全部 must hit itself, got "${afterScroll.centerHitClass}"`);
    assert.equal(afterScroll.innerEdgeHitSelf, true, `after vertical scroll, inner edge of 全部 must hit itself, got "${afterScroll.innerEdgeHitClass}"`);
    await cdp.tapPoint(afterScroll.allInnerEdge.x, afterScroll.allInnerEdge.y);
    const afterTap2 = await cdp.evalFn(() => window.__STATE__.global);
    assert.equal(afterTap2.active, '__all__', 'inner-edge tap after vertical scroll must switch back to __all__');
    assert.equal(afterTap2.allSwitchCount, 2, 'second tap must increment switch count by exactly 1');
    assert.deepEqual(afterTap2.foldState, { g1: false, g2: true }, 'fold memory must be preserved');

    // 6. Collapse back and verify scrollLeft memory is restored
    await cdp.tapPoint(afterScroll.expCenter.x, afterScroll.expCenter.y);
    const collapsedState = await cdp.evalFn(() => {
        const bar = document.querySelector('[data-test-bar="global"]');
        const rail = bar.querySelector('.wbo-dd-pill-scroll');
        return {
            expanded: bar.classList.contains('is-expanded'),
            scrollLeft: rail.scrollLeft,
            savedScrollLeft: window.__STATE__.global.savedScrollLeft,
            expandToggleCount: window.__STATE__.global.expandToggleCount,
        };
    });
    assert.equal(collapsedState.expanded, false, 'expand arrow must collapse bar');
    assert.equal(collapsedState.expandToggleCount, 2);
    assert.ok(Math.abs(collapsedState.scrollLeft - collapsedState.savedScrollLeft) <= 2, 'scroll memory must be preserved on collapse');

    // 7. Editor dropdown (.wbo-dd-filter-bar) & third-party enhanced popover (.wbo-pop-filter-bar) have zero regressions
    for (const barAttr of ['editor', 'enhanced']) {
        const btnPt = await cdp.evalFn((attr) => {
            const r = document.querySelector(`[data-test-bar="${attr}"] .wbo-pill-expand-btn`).getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, barAttr);
        await cdp.tapPoint(btnPt.x, btnPt.y);
        const res = await checkHits(barAttr);
        assert.equal(res.expanded, true, `${barAttr} bar must expand`);
        assert.equal(res.centerHitSelf, true, `${barAttr} center of 全部 must hit itself, got "${res.centerHitClass}"`);
        assert.equal(res.innerEdgeHitSelf, true, `${barAttr} inner edge of 全部 must hit itself, got "${res.innerEdgeHitClass}"`);
        assert.equal(res.expandHitSelf, true, `${barAttr} expand arrow must hit itself`);
    }
});
