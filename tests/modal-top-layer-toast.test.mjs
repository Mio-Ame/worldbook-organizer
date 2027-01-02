import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { showToast } from '../src/host.js';
import '../src/panel-window.js';
import {
    __resetChronoToastForTest,
    bindNoticeBottomClearance,
    createChronoToastElement,
    measureVisibleBottomBarClearance,
    syncChronoToastShape,
} from '../src/interaction-primitives.js';

test('showToast renders the singleton noninteractive Chrono notification in the visible top-layer dialog', t => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const previousToastr = globalThis.toastr;
    const previousSetTimeout = globalThis.setTimeout;
    t.after(() => {
        __resetChronoToastForTest();
        globalThis.toastr = previousToastr;
        globalThis.setTimeout = previousSetTimeout;
        dom.restore();
    });

    const timers = [];
    const toastrCalls = [];
    globalThis.setTimeout = callback => { timers.push(callback); return timers.length; };
    globalThis.toastr = { error: (...args) => toastrCalls.push(args), info: (...args) => toastrCalls.push(args) };
    const dialog = dom.doc.createElement('dialog');
    dialog.setAttribute('open', '');
    dialog.open = true;
    dom.doc.body.append(dialog);

    showToast('error', '角色替换失败 <img src=x>');
    const toast = dialog.querySelector('.wbo-chrono-toast');
    assert.ok(toast);
    assert.equal(toast.parentElement, dialog);
    assert.equal(toast.textContent, '角色替换失败 <img src=x>');
    assert.equal(toast.querySelector('img'), null);
    assert.equal(toast.getAttribute('aria-live'), 'assertive');
    assert.equal(toastrCalls.length, 0);
    assert.ok(timers.length >= 1);
    timers.at(-1)();
    assert.equal(toast.isConnected, false);

    dialog.remove();
    showToast('info', '普通页面提示');
    assert.equal(toastrCalls.length, 0);
    const next = dom.doc.body.querySelector('.wbo-chrono-toast');
    assert.equal(next.textContent, '普通页面提示');
    assert.equal(next.getAttribute('aria-live'), 'polite');
    assert.equal(dom.doc.querySelectorAll('.wbo-chrono-toast').length, 1);
    const styles = readFileSync(new URL('../styles/10-base-window.css', import.meta.url), 'utf8');
    assert.match(styles, /\.wbo-chrono-toast\s*\{[^}]*pointer-events:\s*none/s);
    assert.match(styles, /\.wbo-chrono-toast\s*\{[^}]*background:\s*var\(--wbo-bg-elevated/s);
    assert.match(styles, /\.wbo-chrono-toast\.is-multiline\s*\{\s*border-radius:\s*14px;\s*\}/);
});

test('R24-2: dual-entry Toast contract, real-height multiline radius, and bottom-bar + visualViewport clearance without ResizeObserver/setInterval', t => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevVV = globalThis.window?.visualViewport;
    let vvListeners = 0;
    const mockVV = {
        height: 600,
        offsetTop: 0,
        addEventListener: () => { vvListeners += 1; },
        removeEventListener: () => { vvListeners -= 1; },
    };
    globalThis.window.visualViewport = mockVV;
    t.after(() => {
        __resetChronoToastForTest();
        globalThis.window.visualViewport = prevVV;
        dom.restore();
    });

    // Dual-entry structural parity
    const directEl = createChronoToastElement(dom.doc, { type: 'warning', message: '测试消息' });
    assert.equal(directEl.id, 'wbo-chrono-toast');
    assert.equal(directEl.getAttribute('role'), 'status');
    assert.equal(directEl.dataset.wboToastType, 'warning');
    assert.equal(directEl.classList.contains('wbo-theme-scope'), true);
    assert.equal(directEl.classList.contains('wbo-chrono-toast-warning'), true);

    showToast('warning', '测试消息');
    const rendered = dom.doc.getElementById('wbo-chrono-toast');
    assert.ok(rendered);
    assert.equal(rendered.getAttribute('role'), directEl.getAttribute('role'));
    assert.equal(rendered.dataset.wboToastType, directEl.dataset.wboToastType);
    assert.equal(rendered.classList.contains('wbo-theme-scope'), true);
    assert.equal(rendered.classList.contains('wbo-chrono-toast-warning'), true);
    assert.equal(vvListeners, 2);
    __resetChronoToastForTest();
    assert.equal(vvListeners, 0);

    // Real rendered height drives multiline radius (not char count)
    globalThis.getComputedStyle = () => ({
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        lineHeight: '18px',
        paddingTop: '9px',
        paddingBottom: '9px',
        fontSize: '12.5px',
    });
    directEl.getBoundingClientRect = () => ({ width: 120, height: 36, top: 700, bottom: 736 });
    assert.equal(syncChronoToastShape(directEl), false);
    assert.equal(directEl.classList.contains('is-multiline'), false);

    directEl.getBoundingClientRect = () => ({ width: 120, height: 58, top: 680, bottom: 738 });
    assert.equal(syncChronoToastShape(directEl), true);
    assert.equal(directEl.classList.contains('is-multiline'), true);
    assert.equal(directEl.dataset.wboToastMultiline, '1');

    // Bottom clearance combines visible bottom bar + visualViewport keyboard offset, and unbinds cleanly
    dom.doc.documentElement.clientHeight = 844;
    const batchBar = dom.doc.createElement('div');
    batchBar.className = 'wbo-batch-bar';
    batchBar.getBoundingClientRect = () => ({ width: 360, height: 52, top: 548, bottom: 600 });
    dom.doc.body.append(batchBar);
    dom.doc.body.append(directEl);
    assert.equal(measureVisibleBottomBarClearance(dom.doc, directEl), 62);

    const stop = bindNoticeBottomClearance(directEl);
    assert.equal(vvListeners, 2);
    // keyboard offset = 844 - 600 = 244; barClearance = 62 -> total offset = 306px
    assert.equal(directEl.style.bottom, 'calc(max(18px, env(safe-area-inset-bottom, 0px)) + 306px)');
    stop();
    assert.equal(vvListeners, 0);

    // Zero ResizeObserver or setInterval introduced in interaction-primitives.js Toast/notice helpers
    const primCode = readFileSync(new URL('../src/interaction-primitives.js', import.meta.url), 'utf8')
        .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    const toastSlice = primCode.slice(primCode.indexOf('CHRONO_TOAST_ID'), primCode.indexOf('export function dismissChronoToast'));
    assert.doesNotMatch(toastSlice, /\bResizeObserver\b/);
    assert.doesNotMatch(primCode, /\bsetInterval\b/);
});
