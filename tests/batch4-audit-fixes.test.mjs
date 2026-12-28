import test from 'node:test';
import assert from 'node:assert/strict';
import {
    PAGE_SIZE_OPTIONS,
    armConfirmButton,
    renderPaginationCapsuleHtml,
} from '../src/interaction-primitives.js';

test('B.4: 统一分页器包含 [5, 10, 15, 25, 50] 选项并输出透明外层与居中胶囊结构', () => {
    assert.deepEqual([...PAGE_SIZE_OPTIONS], [5, 10, 15, 25, 50]);
    const html = renderPaginationCapsuleHtml({ page: 2, totalPages: 5, pageSize: 15, totalItems: 68 });
    assert.ok(html.includes('wbo-pagination-wrap'));
    assert.ok(html.includes('wbo-pagination-capsule'));
    assert.ok(html.includes('<option value="15" selected>15 条/页</option>'));
    assert.ok(html.includes('data-wbo-scroll-top'));
});

test('B.3: armConfirmButton 首次点击进入 armed 确认态，第二次点击才触发高危回调', async () => {
    let confirmed = 0;
    const listeners = new Map();
    const fakeBtn = {
        dataset: {},
        innerHTML: '删除',
        textContent: '删除',
        classList: {
            set: new Set(),
            add(c) { this.set.add(c); },
            remove(c) { this.set.delete(c); },
        },
        addEventListener(type, fn) { listeners.set(type, fn); },
        removeEventListener(type) { listeners.delete(type); },
    };
    const dispose = armConfirmButton(fakeBtn, {
        armLabel: '再点确认删除',
        timeoutMs: 3000,
        onConfirm: () => { confirmed += 1; },
    });
    const click = listeners.get('click');
    await click({ preventDefault() {}, stopImmediatePropagation() {} });
    assert.equal(confirmed, 0);
    assert.equal(fakeBtn.dataset.wboArmed, '1');
    assert.equal(fakeBtn.textContent, '再点确认删除');

    await click({ preventDefault() {}, stopImmediatePropagation() {} });
    assert.equal(confirmed, 1);
    assert.equal(fakeBtn.dataset.wboArmed, '0');
    dispose();
});
