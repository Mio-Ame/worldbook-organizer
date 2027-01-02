import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldSuppressDuplicateToast } from '../src/toast-dedup.js';
import { showToast as showMainToast } from '../src/host.js';
import { showToast as showEntryGroupsToast } from '../src/entry-groups/host.js';
import {
    CHRONO_TOAST_ID,
    createChronoToastElement,
    getChronoToastHandler,
    registerChronoToastHandler,
    __resetChronoToastForTest,
} from '../src/interaction-primitives.js';

test('shouldSuppressDuplicateToast deduplicates within window, allows expired or distinct toasts, and isolates hosts', () => {
    const hostA = { info: () => {}, warning: () => {} };
    const hostB = { info: () => {} };

    assert.equal(shouldSuppressDuplicateToast(hostA, 'info', '相同提示', '标题', { now: 1000 }), false);
    assert.equal(shouldSuppressDuplicateToast(hostA, 'info', '  相同提示 ', '标题', { now: 1500 }), true);
    assert.equal(shouldSuppressDuplicateToast(hostA, 'warning', '相同提示', '标题', { now: 1500 }), false);
    assert.equal(shouldSuppressDuplicateToast(hostA, 'info', '不同提示', '标题', { now: 1500 }), false);
    assert.equal(shouldSuppressDuplicateToast(hostB, 'info', '相同提示', '标题', { now: 1500 }), false);
    assert.equal(shouldSuppressDuplicateToast(hostA, 'info', '相同提示', '标题', { now: 3000 }), false);

    // Swapping a method on the same host object isolates a fresh spy function.
    hostA.info = () => {};
    assert.equal(shouldSuppressDuplicateToast(hostA, 'info', '相同提示', '标题', { now: 3100 }), false);
});

test('shouldSuppressDuplicateToast suppresses stacking when an identical visible DOM toast already exists', (t) => {
    const prevDoc = globalThis.document;
    t.after(() => { globalThis.document = prevDoc; });

    const toastEl = {
        getClientRects: () => [{ width: 200, height: 40 }],
        querySelector: (selector) => {
            if (selector === '.toast-message') return { textContent: '已存在可见提示' };
            if (selector === '.toast-title') return { textContent: '世界书分组管理' };
            return null;
        },
        textContent: '世界书分组管理 已存在可见提示',
    };
    globalThis.document = {
        getElementById: (id) => (id === 'toast-container' ? { querySelectorAll: () => [toastEl] } : null),
    };

    const host = { info: () => {} };
    assert.equal(shouldSuppressDuplicateToast(host, 'info', '已存在可见提示', '世界书分组管理', { now: 5000 }), true);
    assert.equal(shouldSuppressDuplicateToast(host, 'info', '另一条提示', '世界书分组管理', { now: 5000 }), false);
});

test('main and entry-group consumers deduplicate through the same registered Chrono renderer without touching toastr', t => {
    const prior = getChronoToastHandler();
    const prevToastr = globalThis.toastr;
    t.after(() => { __resetChronoToastForTest(); registerChronoToastHandler(prior); globalThis.toastr = prevToastr; });
    const calls = [], legacy = [];
    globalThis.toastr = { info: (...args) => legacy.push(args), warning: (...args) => legacy.push(args) };
    registerChronoToastHandler(({ type, message }) => { calls.push({ type, message }); return () => {}; });

    assert.equal(showMainToast, showEntryGroupsToast);
    showMainToast('info', '重复测试主提示');
    showMainToast('info', '重复测试主提示');
    showEntryGroupsToast('info', '重复测试主提示');
    showEntryGroupsToast('warning', '重复测试条目提示');
    showEntryGroupsToast('warning', '重复测试条目提示');

    assert.equal(legacy.length, 0);
    assert.deepEqual(calls, [{ type: 'info', message: '重复测试主提示' }, { type: 'warning', message: '重复测试条目提示' }]);
    assert.equal(CHRONO_TOAST_ID, 'wbo-chrono-toast');
    assert.equal(typeof createChronoToastElement, 'function');
});
