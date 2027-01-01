import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { showToast } from '../src/host.js';
import '../src/panel-window.js';
import { __resetChronoToastForTest } from '../src/interaction-primitives.js';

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
});
