import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { showToast } from '../src/host.js';

test('showToast renders a temporary noninteractive strip inside the visible top-layer dialog', (t) => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const previousToastr = globalThis.toastr;
    const previousSetTimeout = globalThis.setTimeout;
    t.after(() => {
        globalThis.toastr = previousToastr;
        globalThis.setTimeout = previousSetTimeout;
        dom.restore();
    });

    const timers = [];
    const toastrCalls = [];
    globalThis.setTimeout = (callback) => { timers.push(callback); return timers.length; };
    globalThis.toastr = { error: (...args) => toastrCalls.push(args), info: (...args) => toastrCalls.push(args) };
    const dialog = dom.doc.createElement('dialog');
    dialog.setAttribute('open', '');
    dialog.open = true;
    dom.doc.body.append(dialog);

    showToast('error', '角色替换失败');

    const toast = dialog.querySelector('.wbo-top-layer-toast');
    assert.ok(toast);
    assert.equal(toast.parentElement, dialog);
    assert.equal(toast.textContent, '角色替换失败');
    assert.equal(toast.getAttribute('aria-live'), 'assertive');
    assert.equal(toastrCalls.length, 0);
    assert.equal(timers.length, 1);
    timers[0]();
    assert.equal(toast.isConnected, false);

    dialog.remove();
    showToast('info', '普通页面提示');
    assert.equal(toastrCalls.length, 1);
    assert.equal(toastrCalls[0][0], '普通页面提示');

    const styles = readFileSync(new URL('../styles/10-base-window.css', import.meta.url), 'utf8');
    assert.match(styles, /\.wbo-top-layer-toast\s*\{[^}]*pointer-events:\s*none/s);
    assert.match(styles, /\.wbo-top-layer-toast\s*\{[^}]*background:\s*var\(--wbo-bg-elevated\)/s);
});
