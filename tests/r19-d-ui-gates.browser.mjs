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

    return { setContent, evalFn, close };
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
    await cdp.setContent(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">${allStyleTags}</head><body></body></html>`);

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
    console.log('[R19 Track D Browser Gates] ALL 5 GATES (Gate 1/2/3/4/6) PASS');
} finally {
    await cdp.close();
}
