import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldSuppressDuplicateToast } from '../src/toast-dedup.js';
import { showToast as showMainToast } from '../src/host.js';
import { showToast as showEntryGroupsToast } from '../src/entry-groups/host.js';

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

test('host showToast and entry-groups host showToast deduplicate rapid identical notifications', (t) => {
    const prevToastr = globalThis.toastr;
    t.after(() => { globalThis.toastr = prevToastr; });

    const calls = [];
    globalThis.toastr = {
        info: (message, title) => calls.push({ type: 'info', message, title }),
        success: (message, title) => calls.push({ type: 'success', message, title }),
        warning: (message, title) => calls.push({ type: 'warning', message, title }),
        error: (message, title) => calls.push({ type: 'error', message, title }),
    };

    showMainToast('info', '重复测试主提示');
    showMainToast('info', '重复测试主提示');
    showEntryGroupsToast('warning', '重复测试条目提示');
    showEntryGroupsToast('warning', '重复测试条目提示');

    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], { type: 'info', message: '重复测试主提示', title: '世界书分组管理' });
    assert.deepEqual(calls[1], { type: 'warning', message: '重复测试条目提示', title: '世界书条目分组' });
});
