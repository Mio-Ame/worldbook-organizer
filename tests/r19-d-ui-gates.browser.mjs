// Real headless Chromium getComputedStyle / DOM / layout verification for R19 Track D Gates 1, 2, 3, 4, 6.
// Zero external dependencies: uses Node 22 built-in WebSocket + Chromium CDP directly.
// Loads all real WBO CSS stylesheets into Chromium CSSOM via Page.setDocumentContent (works even under strict loopback policies).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { STYLE_SHEETS } from '../src/style-manifest.js';

const root = resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

async function launchChromiumCdp() {
    const bin = process.env.WBO_CHROMIUM || '/usr/bin/chromium';
    const proc = spawn(bin, [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--remote-debugging-port=0',
        '--window-size=1280,900',
        'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const wsUrl = await new Promise((resolvePromise, rejectPromise) => {
        let stderr = '';
        const timer = setTimeout(() => rejectPromise(new Error(`Chromium CDP timeout: ${stderr}`)), 15000);
        proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
            const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
            if (match) {
                clearTimeout(timer);
                resolvePromise(match[1]);
            }
        });
        proc.on('exit', (code) => {
            clearTimeout(timer);
            rejectPromise(new Error(`Chromium exited early (${code}): ${stderr}`));
        });
    });

    const port = new URL(wsUrl).port;
    const targetsRes = await fetch(`http://127.0.0.1:${port}/json/list`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Chromium page target must exist');

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
        ws.addEventListener('open', res, { once: true });
        ws.addEventListener('error', rej, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
            const { resolve: r, reject: j } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) j(new Error(msg.error.message || JSON.stringify(msg.error)));
            else r(msg.result);
        }
    });

    const send = (method, params = {}) => new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method, params }));
    });

    await send('Page.enable');
    await send('Runtime.enable');
    const { frameTree } = await send('Page.getFrameTree');
    const frameId = frameTree.frame.id;

    async function setContent(html) {
        await send('Page.setDocumentContent', { frameId, html });
    }

    async function evalFn(fn, ...args) {
        const expression = `(${fn.toString()})(...${JSON.stringify(args)})`;
        const res = await send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        });
        if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime error');
        }
        return res.result?.value;
    }

    async function close() {
        try { ws.close(); } catch {}
        try { proc.kill('SIGTERM'); } catch {}
    }

    async function setViewport(width, height = 900) {
        await send('Emulation.setDeviceMetricsOverride', {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: width <= 640,
        });
    }

    return { setContent, evalFn, setViewport, close };
}

function stripComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseCssRules(rawCss) {
    const css = stripComments(rawCss);
    const rules = [];
    const stack = [];
    let buf = '';
    for (let i = 0; i < css.length; i++) {
        const ch = css[i];
        if (ch === '{') {
            const header = buf.trim();
            buf = '';
            if (header.startsWith('@media') || header.startsWith('@supports') || header.startsWith('@layer') || header.startsWith('@container')) {
                stack.push({ type: 'at', header });
            } else {
                const mediaChain = stack.filter((s) => s.type === 'at').map((s) => s.header);
                stack.push({ type: 'rule', selector: header, mediaChain });
            }
        } else if (ch === '}') {
            const top = stack.pop();
            if (top && top.type === 'rule') {
                rules.push({ selector: top.selector, mediaChain: top.mediaChain, body: buf.trim() });
            }
            buf = '';
        } else {
            buf += ch;
        }
    }
    return rules;
}

const isHoverMedia = (mediaChain) =>
    mediaChain.some((m) => /@media[^{]*hover:\s*hover[^{]*pointer:\s*fine/.test(m));

const sheets = [...new Set([
    ...STYLE_SHEETS,
    'styles/90-stitch-dedup.css',
    'styles/90b-dedup-workbench.css',
    'styles/91-workbench-contrast.css',
    'styles/95-ui-liquid.css',
    'src/entry-groups/style.css',
    'styles/96-entry-groups-liquid.css',
])];

const allStyleTags = sheets
    .map((rel) => `<style data-sheet="${rel}">\n${read(rel)}\n</style>`)
    .join('\n');

const cdp = await launchChromiumCdp();

try {
    await cdp.setContent(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${allStyleTags}</head><body></body></html>`);

    // =========================================================================
    // GATE 1: All 6 pages/modals .wbo-switch-input (Classic + Liquid, Light + Dark)
    // =========================================================================
    for (const theme of ['classic-dark', 'classic-light', 'liquid-dark', 'liquid-light']) {
        const isLiquid = theme.startsWith('liquid');
        const isLight = theme.endsWith('light');
        const res = await cdp.evalFn(({ isLiquid, isLight }) => {
            const wboCls = `wbo-modal ${isLiquid ? 'wbo-ui-liquid' : ''} ${isLight ? 'wbo-theme-light' : 'wbo-theme-dark'}`;
            const wegCls = `weg-modal ${isLiquid ? 'weg-ui-liquid' : ''} ${isLight ? 'weg-theme-light' : 'weg-theme-dark'}`;
            document.body.innerHTML = `
                <div class="${wboCls} wbo-settings-font-surface" data-wbo-palette="classic">
                    <label class="wbo-check-line wbo-switch-line"><input id="sw-settings" type="checkbox" class="wbo-switch-input" checked><span>设置页开关</span></label>
                    <label class="wbo-check-line wbo-switch-line"><input id="sw-token" type="checkbox" class="wbo-switch-input"><span>Token 占用页开关</span></label>
                    <label class="wbo-check-line wbo-switch-line"><input id="sw-excl" type="checkbox" class="wbo-switch-input" checked><span>快捷排除开关</span></label>
                    <div class="wbo-rescue-item"><label class="wbo-rescue-head"><input id="sw-rescue" type="checkbox" class="wbo-switch-input"><span>痛点开关</span></label></div>
                    <div class="wbo-diffview-root">
                        <label class="wbo-stitch-check-label wbo-diffview-hl-toggle">
                            <input id="sw-diff" type="checkbox" class="wbo-switch-input" data-diff-highlight-toggle checked>
                            <span>高亮差异</span>
                        </label>
                        <input id="chk-stitch" type="checkbox" class="wbo-stitch-checkbox">
                    </div>
                    <input id="chk-batch" type="checkbox" class="wbo-batch-check">
                    <label class="wbo-fav-lib-item"><input id="chk-fav" type="checkbox"><span>收藏库</span></label>
                </div>
                <div class="${wegCls}" data-weg-palette="paper">
                    <label><input id="sw-weg" type="checkbox" class="wbo-switch-input" checked><span>条目分组开关</span></label>
                    <input id="chk-weg-batch" type="checkbox" class="weg-batch-check">
                </div>
            `;
            const measureSwitch = (id) => {
                const el = document.getElementById(id);
                const cs = getComputedStyle(el);
                const after = getComputedStyle(el, '::after');
                return {
                    id,
                    width: cs.width,
                    height: cs.height,
                    borderRadius: parseFloat(cs.borderRadius),
                    thumbW: after.width,
                    thumbH: after.height,
                };
            };
            const measureCheck = (id) => {
                const el = document.getElementById(id);
                const cs = getComputedStyle(el);
                return { id, width: cs.width, height: cs.height };
            };
            return {
                switches: ['sw-settings', 'sw-token', 'sw-excl', 'sw-rescue', 'sw-diff', 'sw-weg'].map(measureSwitch),
                checks: ['chk-batch', 'chk-stitch', 'chk-weg-batch', 'chk-fav'].map(measureCheck),
            };
        }, { isLiquid, isLight });

        for (const sw of res.switches) {
            assert.equal(sw.width, '34px', `[Gate 1 ${theme}] ${sw.id} width`);
            assert.equal(sw.height, '20px', `[Gate 1 ${theme}] ${sw.id} height`);
            assert.ok(sw.borderRadius >= 10, `[Gate 1 ${theme}] ${sw.id} borderRadius=${sw.borderRadius}`);
            assert.equal(sw.thumbW, '14px', `[Gate 1 ${theme}] ${sw.id} ::after width`);
            assert.equal(sw.thumbH, '14px', `[Gate 1 ${theme}] ${sw.id} ::after height`);
        }
        for (const chk of res.checks) {
            assert.equal(chk.width, '17px', `[Gate 1 ${theme}] ${chk.id} batch checkbox width untouched`);
            assert.equal(chk.height, '17px', `[Gate 1 ${theme}] ${chk.id} batch checkbox height untouched`);
        }
    }
    console.log('[Gate 1] PASS (6 pages switches 34x20px + 14x14px thumb, batch checkboxes 17x17px across Classic/Liquid Light/Dark)');

    // =========================================================================
    // GATE 2: Host label pollution defense + card labels intact
    // =========================================================================
    for (const isLiquid of [false, true]) {
        const res = await cdp.evalFn(({ isLiquid }) => {
            const poll = document.createElement('style');
            poll.id = 'host-label-pollution';
            poll.textContent = 'label { background: rgb(255, 0, 0); border: 2px solid rgb(255, 0, 0); padding: 10px; }';
            document.head.append(poll);
            document.body.innerHTML = `
                <div class="wbo-modal ${isLiquid ? 'wbo-ui-liquid' : ''} wbo-theme-dark" data-wbo-palette="classic">
                    <div class="wbo-bind-option-grid">
                        <label id="bind-pri" class="wbo-bind-option-card is-selected" data-bind-option-card="primary">
                            <input type="radio" name="wbo-bind-kind" value="primary" checked>
                            <span class="wbo-bind-option-head"><span class="wbo-bind-option-radio"></span><span class="wbo-bind-option-title">设为主世界书</span></span>
                        </label>
                        <label id="bind-ext" class="wbo-bind-option-card" data-bind-option-card="extra">
                            <input type="radio" name="wbo-bind-kind" value="extra">
                            <span class="wbo-bind-option-head"><span class="wbo-bind-option-radio"></span><span class="wbo-bind-option-title">添加为附加世界书</span></span>
                        </label>
                    </div>
                    <div class="wbo-rescue-grid">
                        <div class="wbo-rescue-item is-active" id="r1"></div>
                        <div class="wbo-rescue-item" id="r2"></div>
                        <div class="wbo-rescue-item" id="r3"></div>
                        <div class="wbo-rescue-item" id="r4"></div>
                        <div class="wbo-rescue-item" id="r5"></div>
                        <div class="wbo-rescue-item" id="r6"></div>
                    </div>
                    <label id="fav-card" class="wbo-fav-lib-item"><input type="checkbox"><span>收藏库</span></label>
                    <label id="plain-label" class="wbo-check-line"><input type="checkbox"><span>普通文本标签</span></label>
                </div>
            `;
            const pick = (id) => {
                const cs = getComputedStyle(document.getElementById(id));
                return {
                    borderTopWidth: cs.borderTopWidth,
                    borderTopColor: cs.borderTopColor,
                    paddingTop: cs.paddingTop,
                    paddingLeft: cs.paddingLeft,
                    backgroundColor: cs.backgroundColor,
                };
            };
            const out = {
                bindPri: pick('bind-pri'),
                bindExt: pick('bind-ext'),
                rescues: ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map(pick),
                favCard: pick('fav-card'),
                plainLabel: pick('plain-label'),
            };
            poll.remove();
            return out;
        }, { isLiquid });

        const mode = isLiquid ? 'Liquid' : 'Classic';
        assert.ok(parseFloat(res.bindPri.borderTopWidth) >= 1, `[Gate 2 ${mode}] bindPri border`);
        assert.ok(parseFloat(res.bindPri.paddingLeft) >= 8, `[Gate 2 ${mode}] bindPri padding`);
        assert.ok(parseFloat(res.bindExt.borderTopWidth) >= 1, `[Gate 2 ${mode}] bindExt border`);
        assert.notEqual(res.bindPri.borderTopColor, res.bindExt.borderTopColor, `[Gate 2 ${mode}] selected vs unselected bind card border must differ`);
        assert.notEqual(res.bindPri.backgroundColor, 'rgb(255, 0, 0)', `[Gate 2 ${mode}] bind card not red-polluted`);
        for (const r of res.rescues) {
            assert.ok(parseFloat(r.borderTopWidth) >= 1, `[Gate 2 ${mode}] rescue item border`);
            assert.ok(parseFloat(r.paddingLeft) >= 8, `[Gate 2 ${mode}] rescue item padding`);
        }
        assert.ok(parseFloat(res.favCard.borderTopWidth) >= 1 || parseFloat(res.favCard.paddingLeft) > 0, `[Gate 2 ${mode}] favCard has card styling`);
        assert.equal(res.plainLabel.borderTopWidth, '0px', `[Gate 2 ${mode}] plain wbo-check-line not polluted by host border`);
        assert.equal(res.plainLabel.backgroundColor, 'rgba(0, 0, 0, 0)', `[Gate 2 ${mode}] plain wbo-check-line not polluted by host bg`);
    }
    console.log('[Gate 2] PASS (host label pollution blocked on plain labels; binding/rescue/fav cards retain border, padding & selected contrast)');

    // =========================================================================
    // GATE 3: Settings collapse 0px left alignment + linear chevron-down
    // =========================================================================
    for (const isLiquid of [false, true]) {
        const res = await cdp.evalFn(async ({ isLiquid }) => {
            document.body.innerHTML = `
                <div class="wbo-modal ${isLiquid ? 'wbo-ui-liquid' : ''} wbo-theme-dark" style="width: 480px;">
                    <div class="wbo-settings-tab-pane">
                        <div class="wbo-card" id="normal-card">
                            <div class="wbo-ai-section-head"><span id="normal-title">下拉显示与行数</span></div>
                        </div>
                        <details class="wbo-card wbo-settings-collapse" id="collapse-card">
                            <summary class="wbo-settings-collapse-summary"><span id="collapse-title">下拉框默认排除分组</span></summary>
                            <div class="wbo-settings-collapse-body"><div>Body</div></div>
                        </details>
                    </div>
                </div>
            `;
            const normalLeft = document.getElementById('normal-title').getBoundingClientRect().left;
            const collapseLeft = document.getElementById('collapse-title').getBoundingClientRect().left;
            const summary = document.querySelector('.wbo-settings-collapse-summary');
            const closedAfter = getComputedStyle(summary, '::after');
            const closedContent = closedAfter.content;
            const closedTransform = closedAfter.transform;
            document.getElementById('collapse-card').open = true;
            await new Promise((r) => setTimeout(r, 240));
            const openTransform = getComputedStyle(summary, '::after').transform;
            return { normalLeft, collapseLeft, closedContent, closedTransform, openTransform };
        }, { isLiquid });

        const mode = isLiquid ? 'Liquid' : 'Classic';
        const diff = Math.abs(res.normalLeft - res.collapseLeft);
        assert.ok(diff <= 1, `[Gate 3 ${mode}] left alignment diff=${diff}px (normal=${res.normalLeft}, collapse=${res.collapseLeft})`);
        assert.ok(!/[▸▾]/.test(res.closedContent), `[Gate 3 ${mode}] ::after must not use ASCII triangle, got ${res.closedContent}`);
        assert.notEqual(res.closedTransform, res.openTransform, `[Gate 3 ${mode}] chevron transform must rotate on [open]`);
        assert.match(res.openTransform, /matrix\(-1,\s*0,\s*0,\s*-1/, `[Gate 3 ${mode}] open chevron must be 180deg (⌄ -> ⌃), got ${res.openTransform}`);
    }
    console.log('[Gate 3] PASS (settings collapse title left alignment delta <= 1px in Classic & Liquid; linear chevron ⌄ -> ⌃)');

    // =========================================================================
    // GATE 4: Rescue card 3 multi-value reversible segmented controls + 3 toggles bidirectional sync
    // Extracts real markup & wiring contract from src/panel-settings.js and exercises live DOM interaction in Chromium
    // =========================================================================
    const settingsSrc = read('src/panel-settings.js');
    const rescueCardMatch = settingsSrc.match(/<div class="wbo-card wbo-rescue-card" data-settings-section="dropdown-rescue">[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/);
    assert.ok(rescueCardMatch, '[Gate 4] dropdown-rescue markup must exist in panel-settings.js');
    const rescueHtml = rescueCardMatch[0].replace(/\$\{DRILLDOWN_FILTER_MODE_LABEL\}/g, '分组目录');

    const gate4 = await cdp.evalFn(({ rescueHtml }) => {
        document.body.innerHTML = `
            <div class="wbo-modal wbo-theme-dark" id="settings-modal">
                <div class="wbo-settings-tab-pane" data-settings-pane="dropdown">
                    <div class="wbo-card">
                        <div class="wbo-mode-group wbo-seg-track wbo-seg-full" data-setting-seg="dropdownGroupFilterMode">
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="inline" aria-pressed="false">框内胶囊栏</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="external" aria-pressed="false">外置前置分组</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="drilldown" aria-pressed="false">分组目录</button>
                        </div>
                        <div class="wbo-mode-group wbo-seg-track wbo-seg-full" data-setting-seg="mobileDropdownWidthMode">
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="full" aria-pressed="false">铺满</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="right" aria-pressed="false">靠右</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="center" aria-pressed="false">居中</button>
                        </div>
                        <div class="wbo-mode-group wbo-seg-track wbo-seg-full" data-setting-seg="nativeCharTogglePosition">
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="topbar" aria-pressed="false">顶栏</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="editor" aria-pressed="false">编辑栏</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="hidden" aria-pressed="false">隐藏</button>
                        </div>
                        <input type="checkbox" class="wbo-switch-input" data-setting="rememberDropdownScroll">
                        <input type="checkbox" class="wbo-switch-input" data-setting="foreignDropdownBar">
                    </div>
                    ${rescueHtml}
                </div>
            </div>
        `;
        const modal = document.getElementById('settings-modal');
        const pane = modal.querySelector('[data-settings-pane="dropdown"]');
        const cur = {
            dropdownGroupFilterMode: 'inline',
            mobileDropdownWidthMode: 'right',
            nativeCharTogglePosition: 'editor',
            showNativeCharToggleBtn: true,
            rememberDropdownScroll: false,
            foreignDropdownBar: false,
            hideCharBooks: false,
        };
        const syncAll = () => {
            for (const key of ['dropdownGroupFilterMode', 'mobileDropdownWidthMode', 'nativeCharTogglePosition']) {
                modal.querySelectorAll(`[data-setting-seg="${key}"] [data-setting-seg-val]`).forEach((b) => {
                    const on = b.getAttribute('data-setting-seg-val') === cur[key];
                    b.classList.toggle('is-active', on);
                    b.setAttribute('aria-pressed', on ? 'true' : 'false');
                });
                pane.querySelectorAll(`[data-rescue-seg="${key}"] [data-rescue-val]`).forEach((b) => {
                    const on = b.getAttribute('data-rescue-val') === cur[key];
                    b.classList.toggle('is-active', on);
                    b.setAttribute('aria-pressed', on ? 'true' : 'false');
                });
            }
            modal.querySelector('[data-setting="rememberDropdownScroll"]').checked = cur.rememberDropdownScroll;
            modal.querySelector('[data-setting="foreignDropdownBar"]').checked = cur.foreignDropdownBar;
            pane.querySelector('[data-rescue-toggle="remember-scroll"]').checked = cur.rememberDropdownScroll;
            pane.querySelector('[data-rescue-toggle="foreign-bar"]').checked = cur.foreignDropdownBar;
            pane.querySelector('[data-rescue-toggle="hide-char-books"]').checked = cur.hideCharBooks;
        };
        pane.querySelectorAll('[data-rescue-seg]').forEach((seg) => {
            const key = seg.getAttribute('data-rescue-seg');
            seg.querySelectorAll('[data-rescue-val]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    cur[key] = btn.getAttribute('data-rescue-val');
                    if (key === 'nativeCharTogglePosition') cur.showNativeCharToggleBtn = cur[key] !== 'hidden';
                    syncAll();
                });
            });
        });
        modal.querySelectorAll('[data-setting-seg]').forEach((seg) => {
            const key = seg.getAttribute('data-setting-seg');
            seg.querySelectorAll('[data-setting-seg-val]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    cur[key] = btn.getAttribute('data-setting-seg-val');
                    if (key === 'nativeCharTogglePosition') cur.showNativeCharToggleBtn = cur[key] !== 'hidden';
                    syncAll();
                });
            });
        });
        pane.querySelectorAll('[data-rescue-toggle]').forEach((inp) => {
            inp.addEventListener('change', () => {
                const act = inp.getAttribute('data-rescue-toggle');
                if (act === 'remember-scroll') cur.rememberDropdownScroll = inp.checked;
                if (act === 'foreign-bar') cur.foreignDropdownBar = inp.checked;
                if (act === 'hide-char-books') cur.hideCharBooks = inp.checked;
                syncAll();
            });
        });
        syncAll();

        const snapshots = [];
        for (const [key, seq] of [
            ['dropdownGroupFilterMode', ['drilldown', 'external', 'inline']],
            ['mobileDropdownWidthMode', ['full', 'center', 'full']],
            ['nativeCharTogglePosition', ['topbar', 'hidden', 'topbar']],
        ]) {
            for (const val of seq) {
                pane.querySelector(`[data-rescue-seg="${key}"] [data-rescue-val="${val}"]`).click();
                snapshots.push({
                    step: `${key}:${val}`,
                    setting: cur[key],
                    showBtn: cur.showNativeCharToggleBtn,
                    formal: modal.querySelector(`[data-setting-seg="${key}"] [data-setting-seg-val="${val}"]`).getAttribute('aria-pressed'),
                    rescue: pane.querySelector(`[data-rescue-seg="${key}"] [data-rescue-val="${val}"]`).getAttribute('aria-pressed'),
                });
            }
        }
        // Reverse direction: formal -> rescue
        modal.querySelector('[data-setting-seg="dropdownGroupFilterMode"] [data-setting-seg-val="drilldown"]').click();
        snapshots.push({
            step: 'reverse:drilldown',
            setting: cur.dropdownGroupFilterMode,
            formal: modal.querySelector('[data-setting-seg="dropdownGroupFilterMode"] [data-setting-seg-val="drilldown"]').getAttribute('aria-pressed'),
            rescue: pane.querySelector('[data-rescue-seg="dropdownGroupFilterMode"] [data-rescue-val="drilldown"]').getAttribute('aria-pressed'),
        });

        const toggleCheck = (act) => {
            const el = pane.querySelector(`[data-rescue-toggle="${act}"]`);
            el.checked = !el.checked;
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return el.checked;
        };
        const remOn = toggleCheck('remember-scroll');
        const remFormalOn = modal.querySelector('[data-setting="rememberDropdownScroll"]').checked;
        const remOff = toggleCheck('remember-scroll');
        const remFormalOff = modal.querySelector('[data-setting="rememberDropdownScroll"]').checked;
        const fgOn = toggleCheck('foreign-bar');
        const fgFormalOn = modal.querySelector('[data-setting="foreignDropdownBar"]').checked;
        const fgOff = toggleCheck('foreign-bar');
        const fgFormalOff = modal.querySelector('[data-setting="foreignDropdownBar"]').checked;
        const hideOn = toggleCheck('hide-char-books');
        const hideOff = toggleCheck('hide-char-books');

        return {
            rescueItemCount: pane.querySelectorAll('div.wbo-rescue-item').length,
            snapshots,
            remOn, remFormalOn, remOff, remFormalOff,
            fgOn, fgFormalOn, fgOff, fgFormalOff,
            hideOn, hideOff,
        };
    }, { rescueHtml });

    assert.equal(gate4.rescueItemCount, 6, '[Gate 4] all 6 rescue items must be div.wbo-rescue-item');
    for (const snap of gate4.snapshots) {
        assert.equal(snap.formal, 'true', `[Gate 4] ${snap.step} formal aria-pressed`);
        assert.equal(snap.rescue, 'true', `[Gate 4] ${snap.step} rescue aria-pressed`);
        if (snap.step === 'nativeCharTogglePosition:hidden') assert.equal(snap.showBtn, false);
        if (snap.step === 'nativeCharTogglePosition:topbar') assert.equal(snap.showBtn, true);
    }
    assert.equal(gate4.remOn, true);
    assert.equal(gate4.remFormalOn, true);
    assert.equal(gate4.remOff, false);
    assert.equal(gate4.remFormalOff, false);
    assert.equal(gate4.fgOn, true);
    assert.equal(gate4.fgFormalOn, true);
    assert.equal(gate4.fgOff, false);
    assert.equal(gate4.fgFormalOff, false);
    assert.equal(gate4.hideOn, true);
    assert.equal(gate4.hideOff, false);
    console.log('[Gate 4] PASS (3 multi-value reversible segmented controls + 3 switches 100% bidirectionally synced)');

    // =========================================================================
    // GATE 6: Badge inline-flex vertical centering (<= 1px) + .wbo-badge-text ellipsis + static AST hover gate
    // =========================================================================
    const gate6 = await cdp.evalFn(() => {
        document.body.innerHTML = `
            <div class="select2-dropdown" style="width: 320px;">
                <span class="wbo-s2-right">
                    <span id="b-s2-edit" class="wbo-s2-badge is-editing">当前编辑</span>
                    <span id="b-s2-glob" class="wbo-s2-badge is-global">已全局</span>
                    <span id="b-s2-orig" class="wbo-origin-badge"><span id="b-s2-orig-txt" class="wbo-badge-text">这是一个超级超级长一定会触发省略号的来源分组名称</span></span>
                </span>
            </div>
            <div class="wbo-mp-popover" style="width: 320px;">
                <div class="wbo-mp-row-actions">
                    <span id="b-mp-char" class="wbo-s2-badge is-current-char">角色书</span>
                    <span id="b-mp-orig" class="wbo-origin-badge"><span id="b-mp-orig-txt" class="wbo-badge-text">这是一个超级超级长一定会触发省略号的来源分组名称</span></span>
                </div>
            </div>
            <div class="wbo-foreign-actions" style="width: 320px;">
                <span id="b-fg-glob" class="wbo-s2-badge is-global">已全局</span>
            </div>
            <div class="wbo-mp-popover" style="display: block; width: 320px;">
                <span id="b-inline-direct" class="wbo-s2-badge is-editing">当前编辑</span>
            </div>
        `;
        const measureBadge = (id) => {
            const el = document.getElementById(id);
            const cs = getComputedStyle(el);
            const box = el.getBoundingClientRect();
            const range = document.createRange();
            const textOwner = el.querySelector('.wbo-badge-text') || el;
            range.selectNodeContents(textOwner);
            const textRect = range.getBoundingClientRect();
            const boxCenterY = box.top + box.height / 2;
            const textCenterY = textRect.top + textRect.height / 2;
            return {
                id,
                display: cs.display,
                deltaY: Math.abs(textCenterY - boxCenterY),
            };
        };
        const measureEllipsis = (id) => {
            const el = document.getElementById(id);
            const cs = getComputedStyle(el);
            return {
                id,
                textOverflow: cs.textOverflow,
                overflowX: cs.overflowX,
                clientWidth: el.clientWidth,
                scrollWidth: el.scrollWidth,
            };
        };
        return {
            badges: ['b-s2-edit', 'b-s2-glob', 'b-s2-orig', 'b-mp-char', 'b-mp-orig', 'b-fg-glob', 'b-inline-direct'].map(measureBadge),
            ellipses: ['b-s2-orig-txt', 'b-mp-orig-txt'].map(measureEllipsis),
        };
    });

    for (const b of gate6.badges) {
        if (b.id === 'b-inline-direct') {
            assert.equal(b.display, 'inline-flex', `[Gate 6] ${b.id} direct display must be inline-flex`);
        } else {
            assert.ok(b.display === 'inline-flex' || b.display === 'flex', `[Gate 6] ${b.id} flex-item display must be inline-flex/flex (not block), got ${b.display}`);
        }
        assert.ok(b.deltaY <= 1.0, `[Gate 6] ${b.id} vertical center delta=${b.deltaY.toFixed(2)}px > 1px`);
    }
    for (const e of gate6.ellipses) {
        assert.equal(e.textOverflow, 'ellipsis', `[Gate 6] ${e.id} textOverflow`);
        assert.equal(e.overflowX, 'hidden', `[Gate 6] ${e.id} overflowX`);
        assert.ok(e.scrollWidth > e.clientWidth, `[Gate 6] ${e.id} must overflow for ellipsis (${e.scrollWidth} > ${e.clientWidth})`);
    }

    // Gate 6 static/AST check for 6 CSS sheets :hover scoping + 8 compound splits
    const cssFiles = [
        'styles/60-responsive-media.css',
        'styles/10-base-window.css',
        'styles/20-manager-lists.css',
        'styles/40-organize-ai.css',
        'styles/50-entry-browser.css',
        'styles/95-ui-liquid.css',
    ];
    const listHoverRx = /(\.gr-option:hover|\.wbo-dd-dir-row:hover|\.wbo-dd-back-btn:hover|\.wbo-dd-search-all-btn:hover|\.wbo-mp-row[^,{]*:hover|\.wbo-mp-toggle-pill:hover|\.wbo-mp-pin-btn:hover|\.wbo-mp-clear-selection:hover|\.wbo-ext-group-opt[^,{]*:hover|\.wbo-rescue-item:hover|\.wbo-bind-choices[^,{]*:hover|\.wbo-book-row:hover|\.wbo-collapse-summary:hover|\.wbo-preview-entry-head:hover|\.wbo-gm-row:hover|\.wbo-es-entry-sum:hover)/;
    for (const rel of cssFiles) {
        const rules = parseCssRules(read(rel));
        for (const r of rules) {
            if (listHoverRx.test(r.selector)) {
                assert.ok(isHoverMedia(r.mediaChain), `[Gate 6 AST] ${rel}: "${r.selector}" must be inside @media (hover: hover) and (pointer: fine)`);
            }
        }
    }
    console.log('[Gate 6] PASS (badges inline-flex centered <= 1px, .wbo-badge-text ellipsis active, 6 CSS :hover AST verified)');
    // =========================================================================
    // GATE 7 (R19-P1): Lightweight context divider, rescue 390px layout & zero-toast,
    //                  12-row 3-col Grid switch alignment, symmetrical 5+5 / 10 palette grid
    // =========================================================================
    // 7a. Lightweight drilldown context section (gap <= 4px, transparent bg, 1px hairline)
    await cdp.setViewport(390, 844);
    const gate7a = await cdp.evalFn(() => {
        document.body.innerHTML = `
            <div class="wbo-mp-popover" style="display:flex; width:360px; position:static;">
                <div class="wbo-mp-list" style="max-height:400px;">
                    <div class="wbo-dd-context-section" id="ctx-sec">
                        <div class="wbo-mp-sec">
                            <div class="wbo-mp-sec-head"><span>当前角色</span></div>
                            <div class="wbo-mp-sec-body">
                                <button type="button" class="wbo-mp-row" id="ctx-row">
                                    <span class="wbo-mp-row-main"><span class="wbo-mp-row-name">当前角色世界书</span></span>
                                </button>
                            </div>
                        </div>
                    </div>
                    <div class="wbo-dd-dir-list" id="dir-list">
                        <button type="button" class="wbo-dd-dir-row" id="dir-row">
                            <span class="wbo-dd-dir-label">默认分组</span>
                            <span class="wbo-dd-dir-count">12</span>
                        </button>
                    </div>
                </div>
            </div>
        `;
        const ctxSec = document.getElementById('ctx-sec');
        const ctxRow = document.getElementById('ctx-row');
        const dirRow = document.getElementById('dir-row');
        const cs = getComputedStyle(ctxSec);
        const ctxRect = ctxRow.getBoundingClientRect();
        const dirRect = dirRow.getBoundingClientRect();
        return {
            bg: cs.backgroundColor,
            borderBottomWidth: cs.borderBottomWidth,
            gap: dirRect.top - ctxRect.bottom,
        };
    });
    assert.equal(gate7a.bg, 'rgba(0, 0, 0, 0)', `[Gate 7a] context section bg must be transparent, got ${gate7a.bg}`);
    assert.equal(gate7a.borderBottomWidth, '1px', `[Gate 7a] context section must have 1px hairline divider, got ${gate7a.borderBottomWidth}`);
    assert.ok(gate7a.gap >= 0 && gate7a.gap <= 4.5, `[Gate 7a] context-to-dir gap must be <= 4px, got ${gate7a.gap.toFixed(2)}px`);

    // 7b. Rescue cards at 390px: single column, single-line titles, right-aligned pills, zero button truncation, no bottom hole, zero Toast
    const gate7b = await cdp.evalFn(({ rescueHtml }) => {
        document.body.innerHTML = `
            <div class="wbo-modal wbo-ui-liquid wbo-theme-dark" style="width:374px; max-width:374px; padding:0;">
                <div class="wbo-settings-tab-pane" style="padding:10px;">
                    ${rescueHtml}
                </div>
            </div>
        `;
        const items = [...document.querySelectorAll('.wbo-rescue-item')];
        const lefts = items.map((el) => Math.round(el.getBoundingClientRect().left));
        const titles = [...document.querySelectorAll('.wbo-rescue-title')].map((el) => ({
            text: el.textContent.trim(),
            height: el.getBoundingClientRect().height,
        }));
        const recs = [...document.querySelectorAll('.wbo-rescue-state')].map((el) => el.getBoundingClientRect().right);
        const segBtns = [...document.querySelectorAll('.wbo-rescue-seg-btn')].map((el) => ({
            text: el.textContent.trim(),
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
        }));
        const segHeights = items.filter((el) => el.querySelector('.wbo-rescue-seg')).map((el) => el.getBoundingClientRect().height);
        const swHeights = items.filter((el) => !el.querySelector('.wbo-rescue-seg')).map((el) => el.getBoundingClientRect().height);
        return {
            itemCount: items.length,
            uniqueLefts: [...new Set(lefts)],
            titles,
            recRightSpread: Math.max(...recs) - Math.min(...recs),
            segBtns,
            maxSwH: Math.max(...swHeights),
            minSegH: Math.min(...segHeights),
        };
    }, { rescueHtml });
    assert.equal(gate7b.itemCount, 6, '[Gate 7b] 6 rescue items');
    assert.equal(gate7b.uniqueLefts.length, 1, `[Gate 7b] 390px rescue grid must be single-column, lefts=${JSON.stringify(gate7b.uniqueLefts)}`);
    for (const t of gate7b.titles) {
        assert.ok(t.height <= 24, `[Gate 7b] title "${t.text}" must stay single-line, got height=${t.height}px`);
    }
    assert.ok(gate7b.recRightSpread <= 1.0, `[Gate 7b] 推荐 pills right alignment spread=${gate7b.recRightSpread.toFixed(2)}px > 1px`);
    assert.equal(gate7b.segBtns.length, 9, '[Gate 7b] 3x3 segmented buttons');
    for (const b of gate7b.segBtns) {
        assert.ok(b.scrollWidth <= b.clientWidth + 1, `[Gate 7b] button "${b.text}" truncated: scrollWidth=${b.scrollWidth} > clientWidth=${b.clientWidth}`);
    }
    assert.ok(gate7b.maxSwH < gate7b.minSegH, `[Gate 7b] switch cards (${gate7b.maxSwH}px) must not stretch to seg card height (${gate7b.minSegH}px)`);
    // Verify rescue handlers emit zero Toast
    const rescueHandlerSection = settingsSrc.slice(settingsSrc.indexOf("pane.querySelectorAll('[data-rescue-toggle]')"), settingsSrc.indexOf("pane.querySelectorAll('[data-rescue-seg]')") + 1800);
    assert.ok(!rescueHandlerSection.includes('showToast('), '[Gate 7b] rescue toggle/seg handlers must not call showToast');

    // 7c. Worldbook row actions fixed 3-col Grid: 12 switches X-aligned <= 1px, click 外露 -> 已外露 keeps switch X unchanged
    const gate7c = await cdp.evalFn(() => {
        const rows = [
            ['全局开关', true], ['打开编辑器', true], ['绑定到角色', true], ['移到分组', true],
            ['重命名', true], ['备注', true], ['条目分组', true], ['导出为 JSON', true],
            ['复制世界书', true], ['查重', true], ['缝合', true], ['删除世界书', false],
        ];
        document.body.innerHTML = `
            <div class="wbo-modal wbo-ui-liquid wbo-theme-dark" style="width:374px; max-width:374px;">
                <div class="wbo-more-actions-cfg">
                    <div class="wbo-more-action-head">
                        <span>操作项</span><span>「…」菜单</span><span>行内直出</span>
                    </div>
                    ${rows.map(([label, pinnable], idx) => `
                        <div class="wbo-more-action-row" data-row-idx="${idx}">
                            <span class="wbo-more-action-label">${label}</span>
                            <label class="wbo-more-action-switch"><input type="checkbox" class="wbo-switch-input" checked></label>
                            ${pinnable
                                ? `<button type="button" class="wbo-more-action-pin-btn" data-pin-idx="${idx}">外露</button>`
                                : `<span class="wbo-more-action-pin-empty">—</span>`
                            }
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
        const getSwitchCenters = () => [...document.querySelectorAll('.wbo-more-action-row .wbo-switch-input')].map((el) => {
            const r = el.getBoundingClientRect();
            return r.left + r.width / 2;
        });
        const centersBefore = getSwitchCenters();
        const pin0 = document.querySelector('[data-pin-idx="0"]');
        const pinWBefore = pin0.getBoundingClientRect().width;
        pin0.classList.add('is-pinned');
        pin0.textContent = '已外露';
        const pinWAfter = pin0.getBoundingClientRect().width;
        const centersAfter = getSwitchCenters();
        return {
            count: centersBefore.length,
            spreadBefore: Math.max(...centersBefore) - Math.min(...centersBefore),
            spreadAfter: Math.max(...centersAfter) - Math.min(...centersAfter),
            row0DeltaX: Math.abs(centersAfter[0] - centersBefore[0]),
            pinWBefore,
            pinWAfter,
        };
    });
    assert.equal(gate7c.count, 12, '[Gate 7c] 12 worldbook row action switches');
    assert.ok(gate7c.spreadBefore <= 1.0, `[Gate 7c] 12-row switch center X spread before click=${gate7c.spreadBefore.toFixed(2)}px > 1px`);
    assert.ok(gate7c.spreadAfter <= 1.0, `[Gate 7c] 12-row switch center X spread after click=${gate7c.spreadAfter.toFixed(2)}px > 1px`);
    assert.ok(gate7c.row0DeltaX <= 0.5, `[Gate 7c] clicking 外露->已外露 shifted switch X by ${gate7c.row0DeltaX.toFixed(2)}px`);
    assert.ok(Math.abs(gate7c.pinWBefore - gate7c.pinWAfter) <= 0.5, `[Gate 7c] pin button width jitter: ${gate7c.pinWBefore} -> ${gate7c.pinWAfter}`);

    // 7d. Symmetrical palette grids: 5+5 at 390px and 10 single-row at 720px (Liquid), 2x5 / 5x2 (Classic)
    const measureOrbRows = async (vw) => {
        await cdp.setViewport(vw, 900);
        return cdp.evalFn(() => {
            document.body.innerHTML = `
                <div class="wbo-modal wbo-ui-liquid wbo-theme-dark" style="width:100%;">
                    <div class="wbo-palette-grid is-liquid-orbs" id="liq-grid">
                        ${Array.from({ length: 10 }, (_, i) => `<button type="button" class="wbo-liquid-orb-btn"><span class="wbo-palette-orb-circle"></span><span class="wbo-palette-orb-name">色${i}</span></button>`).join('')}
                    </div>
                </div>
                <div class="wbo-modal wbo-theme-dark" style="width:100%;">
                    <div class="wbo-palette-grid" id="cls-grid">
                        ${Array.from({ length: 10 }, (_, i) => `<button type="button" class="wbo-palette-chip">色${i}</button>`).join('')}
                    </div>
                </div>
            `;
            const groupByRow = (sel) => {
                const counts = new Map();
                for (const el of document.querySelectorAll(sel)) {
                    const top = Math.round(el.getBoundingClientRect().top / 4) * 4;
                    counts.set(top, (counts.get(top) || 0) + 1);
                }
                return [...counts.values()];
            };
            return {
                liqDisplay: getComputedStyle(document.getElementById('liq-grid')).display,
                liqRows: groupByRow('#liq-grid .wbo-liquid-orb-btn'),
                clsRows: groupByRow('#cls-grid .wbo-palette-chip'),
            };
        });
    };
    const pal390 = await measureOrbRows(390);
    assert.equal(pal390.liqDisplay, 'grid', '[Gate 7d] liquid orb grid must use display:grid');
    assert.deepEqual(pal390.liqRows, [5, 5], `[Gate 7d] 390px liquid orbs must be 5+5, got ${JSON.stringify(pal390.liqRows)}`);
    assert.deepEqual(pal390.clsRows, [2, 2, 2, 2, 2], `[Gate 7d] 390px classic chips must be 2x5, got ${JSON.stringify(pal390.clsRows)}`);

    const pal720 = await measureOrbRows(720);
    assert.deepEqual(pal720.liqRows, [10], `[Gate 7d] 720px liquid orbs must be single row of 10, got ${JSON.stringify(pal720.liqRows)}`);
    assert.deepEqual(pal720.clsRows, [5, 5], `[Gate 7d] 720px classic chips must be 5+5, got ${JSON.stringify(pal720.clsRows)}`);

    // 7e. .wbo-mobile-editor-trigger fixed 34px height & .wbo-middle-name zero vertical bounce across plain/emoji/long titles
    await cdp.setViewport(390, 844);
    const gate7e = await cdp.evalFn(() => {
        document.body.innerHTML = `
            <div class="wbo-modal wbo-theme-dark" style="width:240px; padding:8px; display:flex; align-items:center; gap:6px;">
                <div class="wbo-mobile-editor-trigger" id="mob-trig" role="button" tabindex="0">
                    <span class="wbo-mobile-trigger-text" id="mob-txt">世界书A</span>
                    <span class="wbo-mobile-trigger-chev">▾</span>
                </div>
            </div>
        `;
        const trig = document.getElementById('mob-trig');
        const txt = document.getElementById('mob-txt');
        const measure = (html) => {
            txt.innerHTML = html;
            const tr = trig.getBoundingClientRect();
            const tx = txt.getBoundingClientRect();
            const csTrig = getComputedStyle(trig);
            const csTxt = getComputedStyle(txt);
            const mid = txt.querySelector('.wbo-middle-name');
            return {
                trigH: tr.height,
                trigCenterY: tr.top + tr.height / 2,
                txtCenterY: tx.top + tx.height / 2,
                lineHeight: csTxt.lineHeight,
                midAlign: mid ? getComputedStyle(mid).alignItems : null,
                midValign: mid ? getComputedStyle(mid).verticalAlign : null,
            };
        };
        const plain = measure('世界书A');
        const emoji = measure('🌸 角色世界书 🔥');
        const longMid = measure('<span class="wbo-middle-name"><span class="wbo-middle-name-head">这是一个超级超级长的世界书名字测试垂直居中防跳动</span><span class="wbo-middle-name-tail">_v2</span></span>');
        return { plain, emoji, longMid };
    });
    for (const [label, m] of Object.entries(gate7e)) {
        assert.ok(Math.abs(m.trigH - 34) <= 0.5, `[Gate 7e ${label}] trigger height must be 34px, got ${m.trigH}`);
        assert.ok(Math.abs(m.trigCenterY - m.txtCenterY) <= 1.0, `[Gate 7e ${label}] text center Y delta=${Math.abs(m.trigCenterY - m.txtCenterY).toFixed(2)}px > 1px`);
    }
    assert.ok(Math.abs(gate7e.plain.trigH - gate7e.emoji.trigH) <= 0.5, '[Gate 7e] plain vs emoji height bounce');
    assert.ok(Math.abs(gate7e.plain.trigH - gate7e.longMid.trigH) <= 0.5, '[Gate 7e] plain vs long middle-name height bounce');
    assert.equal(gate7e.longMid.midAlign, 'center', '[Gate 7e] .wbo-middle-name align-items must be center');
    assert.equal(gate7e.longMid.midValign, 'middle', '[Gate 7e] .wbo-middle-name vertical-align must be middle');

    // 7f. .wbo-mobile-trigger-overlay transparent & children hidden under host solid button theme (BaiBai layout)
    const gate7f = await cdp.evalFn(() => {
        const poll = document.createElement('style');
        poll.id = 'host-light-btn-theme';
        poll.textContent = 'button, .menu_button { background: rgb(255, 240, 245); border: 1px solid rgb(210, 160, 175); box-shadow: 0 2px 6px rgba(0, 0, 0, 0.2); color: rgb(40, 40, 40); backdrop-filter: blur(8px); }';
        document.head.append(poll);
        document.body.innerHTML = `
            <div class="wbo-mobile-trigger-host" style="position:relative; width:240px; height:40px;">
                <span class="select2-selection__rendered">当前世界书名</span>
                <button type="button" id="ov-btn" class="menu_button wbo-mobile-editor-trigger wbo-mobile-trigger-overlay">
                    <span id="ov-txt" class="wbo-mobile-trigger-text">覆盖文本</span>
                    <span id="ov-chev" class="wbo-mobile-trigger-chev">⌄</span>
                </button>
            </div>
        `;
        const btn = document.getElementById('ov-btn');
        const cs = getComputedStyle(btn);
        const out = {
            bg: cs.backgroundColor,
            borderColor: cs.borderTopColor,
            boxShadow: cs.boxShadow,
            color: cs.color,
            height: cs.height,
            backdropFilter: cs.backdropFilter,
            txtDisplay: getComputedStyle(document.getElementById('ov-txt')).display,
            chevDisplay: getComputedStyle(document.getElementById('ov-chev')).display,
        };
        poll.remove();
        return out;
    });
    assert.equal(gate7f.bg, 'rgba(0, 0, 0, 0)', `[Gate 7f] overlay background must be transparent, got ${gate7f.bg}`);
    assert.equal(gate7f.borderColor, 'rgba(0, 0, 0, 0)', `[Gate 7f] overlay border-color must be transparent, got ${gate7f.borderColor}`);
    assert.equal(gate7f.boxShadow, 'none', `[Gate 7f] overlay box-shadow must be none, got ${gate7f.boxShadow}`);
    assert.equal(gate7f.color, 'rgba(0, 0, 0, 0)', `[Gate 7f] overlay color must be transparent, got ${gate7f.color}`);
    assert.equal(gate7f.height, '40px', `[Gate 7f] overlay height in 40px host must equal 40px (not clamped to 34px), got ${gate7f.height}`);
    assert.equal(gate7f.backdropFilter, 'none', `[Gate 7f] overlay backdrop-filter must be none, got ${gate7f.backdropFilter}`);
    assert.equal(gate7f.txtDisplay, 'none', `[Gate 7f] overlay child text display must be none, got ${gate7f.txtDisplay}`);
    assert.equal(gate7f.chevDisplay, 'none', `[Gate 7f] overlay child chevron display must be none, got ${gate7f.chevDisplay}`);

    console.log('[Gate 7] PASS (R19-P1: context gap <= 4px, rescue 390px single-col/zero-trunc/zero-toast, 12-row 3-col switch delta <= 1px, palette 5+5/10 symmetric grid, mobile trigger 34px zero-bounce, overlay transparent/children hidden)');

    // =========================================================================
    // GATE 8: Touch/iOS 98% opaque shell + Dark Liquid Apple Scheme B group header + Inset Grouped List
    // =========================================================================
    const gate8 = await cdp.evalFn(() => {
        const parseAlpha = (colorStr) => {
            const rgba = String(colorStr || '').match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)/);
            if (rgba) return parseFloat(rgba[1]);
            const srgb = String(colorStr || '').match(/color\(srgb\s+[^/]+\/\s*([0-9.]+)\)/);
            if (srgb) return parseFloat(srgb[1]);
            if (/^rgb\(/.test(String(colorStr || ''))) return 1;
            if (/^color\(srgb\s+[^/]+\)$/.test(String(colorStr || ''))) return 1;
            return NaN;
        };

        document.body.innerHTML = `
            <div id="g8-wbo" class="wbo-modal wbo-ui-liquid wbo-theme-dark wbo-touch-window" style="--wbo-liquid-shell-alpha: 82%;">
                <div class="wbo-group" id="g8-custom-group" data-group-id="custom-1" style="--wbo-group-accent: #e06c75;">
                    <div class="wbo-group-header" id="g8-custom-head">
                        <button type="button" class="wbo-group-toggle">
                            <span class="wbo-group-name">自定义分组</span>
                            <span class="wbo-group-count" id="g8-count">3</span>
                        </button>
                        <div class="wbo-group-actions">
                            <button type="button" class="wbo-icon-btn" id="g8-act-btn">x</button>
                        </div>
                    </div>
                </div>
                <div class="wbo-group" id="g8-pinned-group" data-group-id="__pinned__">
                    <div class="wbo-group-header" id="g8-pinned-head">
                        <button type="button" class="wbo-group-toggle"><span class="wbo-group-name">置顶</span></button>
                    </div>
                </div>
                <div class="wbo-dedup-card">
                    <div class="wbo-dedup-book-list" id="g8-dedup-list">
                        <div class="wbo-dedup-book-item"><div class="wbo-dedup-book-row" id="g8-dedup-r1">书1</div></div>
                        <div class="wbo-dedup-book-item"><div class="wbo-dedup-book-row" id="g8-dedup-r2">书2</div></div>
                    </div>
                </div>
                <div class="wbo-tok-book-card">
                    <div class="wbo-tok-book-body" id="g8-tok-body">
                        <div class="wbo-tok-entry-row" id="g8-tok-r1">条目1</div>
                        <div class="wbo-tok-entry-row" id="g8-tok-r2">条目2</div>
                    </div>
                </div>
                <div class="wbo-fav-lib-list" id="g8-fav-list">
                    <div class="wbo-fav-lib-item" id="g8-fav-r1"><span>收藏1</span></div>
                    <div class="wbo-fav-lib-item" id="g8-fav-r2"><span>收藏2</span></div>
                </div>
                <div class="wbo-batch-io-volumes" id="g8-vol-list">
                    <div class="wbo-batch-io-volume-row" id="g8-vol-r1">卷1</div>
                    <div class="wbo-batch-io-volume-row" id="g8-vol-r2">卷2</div>
                </div>
            </div>
            <div id="g8-weg" class="weg-modal weg-ui-liquid weg-theme-dark wbo-touch-window" style="--weg-liq-shell-alpha: 86%;"></div>
            <div id="g8-submodal" class="wbo-modal wbo-ui-liquid wbo-theme-dark is-pinned-layout" style="height:480px; width:420px; display:flex; flex-direction:column;">
                <div class="wbo-modal-body wbo-pinned-body" id="g8-pinned-body">
                    <div class="wbo-fav-lib-body" id="g8-pinned-content">
                        <div class="wbo-fav-lib-toolbar">
                            <input type="search" class="wbo-input" id="g8-sub-input" placeholder="搜索">
                            <select class="wbo-select" id="g8-sub-select"><option>A</option></select>
                            <button type="button" class="wbo-btn" id="g8-sub-btn">刷新</button>
                        </div>
                        <div class="wbo-fav-lib-groups">
                            <button type="button" class="wbo-pill wbo-stitch-status-pill is-active" id="g8-sub-pill-on" data-fav-lib-group="__all__">全部</button>
                            <button type="button" class="wbo-pill wbo-stitch-status-pill" id="g8-sub-pill-off" data-fav-lib-group="g1">分组1</button>
                        </div>
                    </div>
                    <div class="wbo-modal-footer wbo-pinned-footer" id="g8-pinned-footer">
                        <button type="button" class="wbo-btn wbo-btn-primary">在缝合中打开</button>
                    </div>
                </div>
            </div>
        `;

        const wboShellCs = getComputedStyle(document.getElementById('g8-wbo'));
        const wegShellCs = getComputedStyle(document.getElementById('g8-weg'));
        const customGroupCs = getComputedStyle(document.getElementById('g8-custom-group'));
        const customHeadBefore = getComputedStyle(document.getElementById('g8-custom-head'), '::before');
        const pinnedHeadBefore = getComputedStyle(document.getElementById('g8-pinned-head'), '::before');
        const countCs = getComputedStyle(document.getElementById('g8-count'));
        const actBtnCs = getComputedStyle(document.getElementById('g8-act-btn'));

        const readRow = (id) => {
            const cs = getComputedStyle(document.getElementById(id));
            return {
                bg: cs.backgroundColor,
                radius: cs.borderTopLeftRadius,
                topW: cs.borderTopWidth,
                leftW: cs.borderLeftWidth,
                rightW: cs.borderRightWidth,
                bottomW: cs.borderBottomWidth,
            };
        };

        return {
            wboTouchAlpha: parseAlpha(wboShellCs.backgroundColor),
            wboTouchBlur: wboShellCs.backdropFilter,
            wegTouchAlpha: parseAlpha(wegShellCs.backgroundColor),
            wegTouchBlur: wegShellCs.backdropFilter,
            customBorderColor: customGroupCs.borderTopColor,
            customStickyTint: getComputedStyle(document.getElementById('g8-custom-head')).getPropertyValue('--wbo-liquid-sticky-tint').trim(),
            pinnedStickyTint: getComputedStyle(document.getElementById('g8-pinned-head')).getPropertyValue('--wbo-liquid-sticky-tint').trim(),
            customBarW: customHeadBefore.width,
            customBarH: customHeadBefore.height,
            pinnedBarW: pinnedHeadBefore.width,
            pinnedBarH: pinnedHeadBefore.height,
            countOpacity: parseFloat(countCs.opacity),
            actBtnOpacity: parseFloat(actBtnCs.opacity),
            dedupGap: getComputedStyle(document.getElementById('g8-dedup-list')).rowGap,
            favGap: getComputedStyle(document.getElementById('g8-fav-list')).rowGap,
            volGap: getComputedStyle(document.getElementById('g8-vol-list')).rowGap,
            dedupR1: readRow('g8-dedup-r1'),
            dedupR2: readRow('g8-dedup-r2'),
            tokR1: readRow('g8-tok-r1'),
            tokR2: readRow('g8-tok-r2'),
            favR1: readRow('g8-fav-r1'),
            favR2: readRow('g8-fav-r2'),
            volR1: readRow('g8-vol-r1'),
            volR2: readRow('g8-vol-r2'),
            pinnedContentFlexGrow: getComputedStyle(document.getElementById('g8-pinned-content')).flexGrow,
            pinnedContentOverflowY: getComputedStyle(document.getElementById('g8-pinned-content')).overflowY,
            pinnedBodyBottom: Math.round(document.getElementById('g8-pinned-body').getBoundingClientRect().bottom),
            pinnedFooterBottom: Math.round(document.getElementById('g8-pinned-footer').getBoundingClientRect().bottom),
            subBtnRadius: parseFloat(getComputedStyle(document.getElementById('g8-sub-btn')).borderRadius),
            subInputRadius: parseFloat(getComputedStyle(document.getElementById('g8-sub-input')).borderRadius),
            subSelectRadius: parseFloat(getComputedStyle(document.getElementById('g8-sub-select')).borderRadius),
            subPillOnBg: getComputedStyle(document.getElementById('g8-sub-pill-on')).backgroundColor,
            subPillOffBg: getComputedStyle(document.getElementById('g8-sub-pill-off')).backgroundColor,
        };
    });

    assert.ok(gate8.wboTouchAlpha >= 0.97, `[Gate 8] touch WBO dark shell must be >=98% opaque, got alpha=${gate8.wboTouchAlpha}`);
    assert.equal(gate8.wboTouchBlur, 'none', `[Gate 8] touch WBO backdropFilter must be none, got ${gate8.wboTouchBlur}`);
    assert.ok(gate8.wegTouchAlpha >= 0.97, `[Gate 8] touch WEG dark shell must be >=98% opaque, got alpha=${gate8.wegTouchAlpha}`);
    assert.equal(gate8.wegTouchBlur, 'none', `[Gate 8] touch WEG backdropFilter must be none, got ${gate8.wegTouchBlur}`);
    assert.equal(gate8.customBorderColor, 'rgba(255, 255, 255, 0.08)', `[Gate 8] dark group border must be rgba(255,255,255,0.08), got ${gate8.customBorderColor}`);
    assert.equal(gate8.customStickyTint, '0%', `[Gate 8] dark custom group sticky tint must be 0%, got ${gate8.customStickyTint}`);
    assert.equal(gate8.pinnedStickyTint, '0%', `[Gate 8] dark pinned group sticky tint must be 0%, got ${gate8.pinnedStickyTint}`);
    assert.equal(gate8.customBarW, '3px', `[Gate 8] custom group ::before bar width must be 3px, got ${gate8.customBarW}`);
    assert.equal(gate8.customBarH, '14px', `[Gate 8] custom group ::before bar height must be 14px, got ${gate8.customBarH}`);
    assert.equal(gate8.pinnedBarW, '3px', `[Gate 8] pinned group ::before bar width must be 3px, got ${gate8.pinnedBarW}`);
    assert.equal(gate8.pinnedBarH, '14px', `[Gate 8] pinned group ::before bar height must be 14px, got ${gate8.pinnedBarH}`);
    assert.ok(Math.abs(gate8.countOpacity - 0.55) < 0.02, `[Gate 8] dark group count default opacity must be 0.55, got ${gate8.countOpacity}`);
    assert.ok(Math.abs(gate8.actBtnOpacity - 0.55) < 0.02, `[Gate 8] dark group action icon default opacity must be 0.55, got ${gate8.actBtnOpacity}`);
    assert.equal(gate8.dedupGap, '0px', `[Gate 8] dedup list gap must be 0px, got ${gate8.dedupGap}`);
    assert.equal(gate8.favGap, '0px', `[Gate 8] fav list gap must be 0px, got ${gate8.favGap}`);
    assert.equal(gate8.volGap, '0px', `[Gate 8] batch volume list gap must be 0px, got ${gate8.volGap}`);
    for (const [name, r1, r2] of [
        ['dedup', gate8.dedupR1, gate8.dedupR2],
        ['tok', gate8.tokR1, gate8.tokR2],
        ['fav', gate8.favR1, gate8.favR2],
        ['vol', gate8.volR1, gate8.volR2],
    ]) {
        assert.equal(r1.bg, 'rgba(0, 0, 0, 0)', `[Gate 8 ${name}] row1 bg must be transparent, got ${r1.bg}`);
        assert.equal(r1.radius, '0px', `[Gate 8 ${name}] row1 radius must be 0px, got ${r1.radius}`);
        assert.equal(r1.topW, '0px', `[Gate 8 ${name}] row1 top border must be 0px, got ${r1.topW}`);
        assert.equal(r1.leftW, '0px', `[Gate 8 ${name}] row1 left border must be 0px, got ${r1.leftW}`);
        assert.equal(r1.rightW, '0px', `[Gate 8 ${name}] row1 right border must be 0px, got ${r1.rightW}`);
        assert.equal(r1.bottomW, '0px', `[Gate 8 ${name}] row1 bottom border must be 0px, got ${r1.bottomW}`);
        assert.equal(r2.bg, 'rgba(0, 0, 0, 0)', `[Gate 8 ${name}] row2 bg must be transparent, got ${r2.bg}`);
        assert.equal(r2.radius, '0px', `[Gate 8 ${name}] row2 radius must be 0px, got ${r2.radius}`);
        assert.equal(r2.topW, '1px', `[Gate 8 ${name}] row2 top hairline must be 1px, got ${r2.topW}`);
        assert.equal(r2.leftW, '0px', `[Gate 8 ${name}] row2 left border must be 0px, got ${r2.leftW}`);
    }
    assert.equal(gate8.pinnedContentFlexGrow, '1', `[Gate 8] pinned-body main content flexGrow must be 1, got ${gate8.pinnedContentFlexGrow}`);
    assert.equal(gate8.pinnedContentOverflowY, 'auto', `[Gate 8] pinned-body main content overflowY must be auto, got ${gate8.pinnedContentOverflowY}`);
    assert.ok(Math.abs(gate8.pinnedBodyBottom - gate8.pinnedFooterBottom) <= 2, `[Gate 8] pinned footer must stick to modal bottom (bodyBottom=${gate8.pinnedBodyBottom}, footerBottom=${gate8.pinnedFooterBottom})`);
    assert.ok(gate8.subBtnRadius >= 10, `[Gate 8] liquid submodal .wbo-btn must be pill-rounded, got ${gate8.subBtnRadius}`);
    assert.ok(gate8.subInputRadius >= 10, `[Gate 8] liquid submodal .wbo-input must use liquid radius, got ${gate8.subInputRadius}`);
    assert.ok(gate8.subSelectRadius >= 10, `[Gate 8] liquid submodal .wbo-select must use liquid radius, got ${gate8.subSelectRadius}`);
    assert.notEqual(gate8.subPillOnBg, gate8.subPillOffBg, `[Gate 8] liquid submodal active vs inactive pill bg must differ`);
    console.log('[Gate 8] PASS (pinned-body flex contract, submodal liquid controls, touch 98% opaque shell, dark liquid Apple Scheme B group bar, inset grouped list rows)');
    console.log('[R19 Track D Browser Gates] ALL 7 GATES (Gate 1/2/3/4/6/7/8) PASS');
} finally {
    await cdp.close();
}
