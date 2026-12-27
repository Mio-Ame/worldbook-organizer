import test from 'node:test';
import assert from 'node:assert/strict';

import { highlightSearchText, buildStitchSearchSnippet } from '../src/core/stitch.js';
import { middleNameHtml } from '../src/middle-name.js';
import { createRenderedDiff, renderDiffBackdrop, renderLineDiff } from '../src/stitch-diff-render.js';
import { esc } from '../src/panel-window.js';

const XSS_PAYLOADS = [
    '<img src=x onerror=alert(1)>',
    '"><svg onload=alert(1)>',
    "'><script>alert('xss')</script>",
    '世界书 <iframe src="javascript:alert(1)"> & "测试"',
];

test('Round 2: highlightSearchText escapes XSS payloads even when escapeFn is omitted', () => {
    for (const payload of XSS_PAYLOADS) {
        const htmlDefault = highlightSearchText(payload, 'alert');
        assert.doesNotMatch(htmlDefault, /<(?:img|svg|script|iframe)\b/i, `default escape must neutralize ${payload}`);
        assert.ok(htmlDefault.includes('<mark class="wbo-stitch-hit-mark">alert</mark>'));

        const htmlWithEsc = highlightSearchText(payload, 'onerror', esc);
        assert.doesNotMatch(htmlWithEsc, /<(?:img|svg|script|iframe)\b/i);
    }
});

test('Round 2: buildStitchSearchSnippet escapes XSS payloads in keys and content by default', () => {
    for (const payload of XSS_PAYLOADS) {
        const res = buildStitchSearchSnippet(
            { title: 'Normal Title', keys: [payload], content: `prefix ${payload} suffix` },
            'alert',
        );
        assert.ok(res && typeof res.html === 'string');
        assert.doesNotMatch(res.html, /<(?:img|svg|script|iframe)\b/i, `snippet must neutralize ${payload}`);
    }
});

test('Round 2: middleNameHtml escapes XSS payloads both with and without custom escaper', () => {
    for (const payload of XSS_PAYLOADS) {
        const outDefault = middleNameHtml(payload);
        assert.doesNotMatch(outDefault, /<(?:img|svg|script|iframe)\b/i);
        assert.ok(outDefault.includes('&lt;') || outDefault.includes('&quot;'));

        const outCustom = middleNameHtml(payload, esc);
        assert.doesNotMatch(outCustom, /<(?:img|svg|script|iframe)\b/i);
    }
});

test('Round 2: diff renderer escapes XSS payloads in entry content and book labels', () => {
    const left = XSS_PAYLOADS[0];
    const right = XSS_PAYLOADS[1];
    const diff = createRenderedDiff(left, right);
    const leftBackdrop = renderDiffBackdrop('left', diff);
    const rightBackdrop = renderDiffBackdrop('right', diff);
    assert.doesNotMatch(leftBackdrop, /<(?:img|svg|script)\b/i);
    assert.doesNotMatch(rightBackdrop, /<(?:img|svg|script)\b/i);

    const lineDiff = renderLineDiff(diff, XSS_PAYLOADS[0], XSS_PAYLOADS[1]);
    assert.doesNotMatch(lineDiff, /<(?:img|svg|script)\b/i);
    assert.ok(lineDiff.includes('&lt;img'));
    assert.ok(lineDiff.includes('&quot;&gt;&lt;svg'));
});
