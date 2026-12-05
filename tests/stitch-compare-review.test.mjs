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
