import assert from 'node:assert/strict';
import test from 'node:test';
import { computeDetailedLineDiff, computeInlineTokenDiff } from '../src/core/stitch-diff.js';
import { analyzeEntrySyntax } from '../src/core/syntax.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';

test('detailed diff uses line highlights when the inline work budget runs out', () => {
    const left = Array.from({ length: 10 }, (_, i) => '第' + i + '行共享前缀旧版本共享结尾');
    const right = left.map((line) => line.replace('旧版本', '新内容'));
    const diff = computeDetailedLineDiff(left.join('\n'), right.join('\n'), { maxInlineCells: 80 });
    const deleted = diff.filter(({ type }) => type === 'del');
    const added = diff.filter(({ type }) => type === 'add');
    assert.deepEqual(deleted.map(({ text }) => text), left);
    assert.deepEqual(added.map(({ text }) => text), right);
    assert.equal(deleted[0].segments.find(({ type }) => type === 'del').text, '旧版本');
    assert.equal(deleted.at(-1).pairedModified, undefined);
    assert.equal(added.at(-1).pairedModified, undefined);
});

test('detailed diff paints a rewritten line as a single deletion and addition', () => {
    const [left, right] = computeDetailedLineDiff('厨房拿着汤锅', '海湾吹起冬雪');
    assert.deepEqual(left, { type: 'del', text: '厨房拿着汤锅', lineA: 1, lineB: null });
    assert.deepEqual(right, { type: 'add', text: '海湾吹起冬雪', lineA: null, lineB: 1 });
});

test('inline diff keeps a changed emoji within one segment', () => {
    const { leftSegments, rightSegments } = computeInlineTokenDiff('相同前缀😀保持结尾', '相同前缀😄保持结尾');
    assert.deepEqual(leftSegments.find(({ type }) => type === 'del'), { type: 'del', text: '😀' });
    assert.deepEqual(rightSegments.find(({ type }) => type === 'add'), { type: 'add', text: '😄' });
});

test('bracket warnings select the earliest unmatched bracket', () => {
    const text = '😀) content (';
    const [issue] = analyzeEntrySyntax(text).issues;
    assert.equal(issue.start, 2);
    assert.equal(text.slice(issue.start, issue.end), ')');
});

test('compare warning selects the original tag using textarea offsets after CRLF and emoji', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const host = dom.doc.createElement('div');
    dom.doc.body.appendChild(host);
    let view;
    try {
        const { mountEntryCompareDiffView } = await import('../src/panel-stitch-diff.js');
        const value = '上段\n😀这一行有 <MiXeD attr="value"> 和其余正文';
        view = mountEntryCompareDiffView(host, {
            pairs: [{ left: { uid: 'l', content: '上段\n完好' }, right: { uid: 'r', content: value.replace('\n', '\r\n') } }],
        });
        const textarea = host.querySelector('[data-diff-field="right:content"]');
        textarea.value = value;
        textarea.setSelectionRange = (start, end) => {
            textarea.selectionStart = start;
            textarea.selectionEnd = end;
        };
        host.querySelector('[data-diff-warn]').click();
        assert.equal(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd), '<MiXeD attr="value">');
    } finally {
        view?.destroy();
        dom.restore();
    }
});

test('line diff keeps a late edit reachable without rendering all rows at once', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const host = dom.doc.createElement('div');
    dom.doc.body.appendChild(host);
    let view;
    try {
        const { mountEntryCompareDiffView } = await import('../src/panel-stitch-diff.js');
        const left = Array.from({ length: 800 }, (_, i) => String(i));
        const right = left.slice();
        right[699] = '第700行的修改';
        view = mountEntryCompareDiffView(host, { pairs: [{ left: { uid: 'l', content: left.join('\n') }, right: { uid: 'r', content: right.join('\n') } }] });
        host.querySelector('[data-diff-mode="line-diff"]').click();
        assert.match(host.querySelector('[data-diffview-unified]').textContent, /第700行的修改/);
        assert.ok(host.querySelectorAll('.wbo-diffview-line').length <= 200);
        host.querySelector('[data-diff-lines-step="-1"]').click();
        assert.doesNotMatch(host.querySelector('[data-diffview-unified]').textContent, /第700行的修改/);
    } finally {
        view?.destroy();
        dom.restore();
    }
});

test('Diff view destroy clears both jump-search debounce timers', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const host = dom.doc.createElement('div');
    dom.doc.body.appendChild(host);
    const previousSetTimeout = Object.getOwnPropertyDescriptor(globalThis, 'setTimeout');
    const previousClearTimeout = Object.getOwnPropertyDescriptor(globalThis, 'clearTimeout');
    const pending = new Set();
    const cleared = new Set();
    let timerId = 0;
    globalThis.setTimeout = (callback, delay, ...args) => {
        if (delay === 120) {
            const id = ++timerId;
            pending.add(id);
            return id;
        }
        return previousSetTimeout.value(callback, delay, ...args);
    };
    globalThis.clearTimeout = (id) => {
        if (pending.delete(id)) {
            cleared.add(id);
            return;
        }
        previousClearTimeout.value(id);
    };
    let view;
    try {
        const { mountEntryCompareDiffView } = await import('../src/panel-stitch-diff.js');
        view = mountEntryCompareDiffView(host, {
            pairs: [{
                left: { uid: 'l', title: '旧标题', content: '旧正文' },
                right: { uid: 'r', title: '新标题', content: '新正文' },
            }],
        });
        host.querySelector('[data-diff-jump-toggle]').click();
        let input = host.querySelector('[data-diff-jump-popover] [data-diff-jump-search]');
        input.value = '旧';
        input.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        assert.equal(pending.size, 1, 'the in-place popover search owns a timer');

        host.querySelector('[data-diff-jump-popover] [data-diff-jump-filter="modified"]').click();
        input = host.querySelector('[data-diff-jump-popover] [data-diff-jump-search]');
        input.value = '新';
        input.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        assert.equal(pending.size, 2, 'rerendered search and prior popover timers can coexist');

        view.destroy();
        view = null;
        assert.equal(pending.size, 0);
        assert.equal(cleared.size, 2, 'cleanupView clears both view-scoped timers');
    } finally {
        view?.destroy();
        if (previousSetTimeout) Object.defineProperty(globalThis, 'setTimeout', previousSetTimeout);
        else delete globalThis.setTimeout;
        if (previousClearTimeout) Object.defineProperty(globalThis, 'clearTimeout', previousClearTimeout);
        else delete globalThis.clearTimeout;
        dom.restore();
    }
});
