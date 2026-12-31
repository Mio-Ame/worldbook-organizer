import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { invalidatePhoneLikeCache, isIosWebKit, isLowMemMobile } from '../src/core/env.js';
import {
    buildStitchSearchSnippet,
    findAllSearchHitRanges,
    highlightSearchText,
} from '../src/core/stitch.js';
import { buildWorldbookFingerprint, detectDuplicateWorldbooks } from '../src/core/stitch-dedup.js';
import { releaseCleanStitchSnapshots, trimStitchUndoStack } from '../src/stitch-draft.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('low-memory mobile bucket covers TauriTavern, iOS WebKit, and regular phone-like hosts', () => {
    const prevTauri = globalThis.__TAURI_RUNNING__;
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
        delete globalThis.__TAURI_RUNNING__;
        delete globalThis.__TAURITAVERN__;
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32', maxTouchPoints: 0, hardwareConcurrency: 8, deviceMemory: 8 } });
        globalThis.innerWidth = 1280;
        globalThis.innerHeight = 860;
        invalidatePhoneLikeCache();
        assert.equal(isIosWebKit(), false);
        assert.equal(isLowMemMobile(), false);

        globalThis.__TAURI_RUNNING__ = true;
        assert.equal(isLowMemMobile(), true, 'TauriTavern host always opts into the conservative memory bucket');
        delete globalThis.__TAURI_RUNNING__;

        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1', platform: 'iPhone', maxTouchPoints: 5, hardwareConcurrency: 6 } });
        invalidatePhoneLikeCache();
        assert.equal(isIosWebKit(), true);
        assert.equal(isLowMemMobile(), true, 'iOS WebKit is low-memory even with a tall reported viewport');

        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)', platform: 'Linux armv8l', maxTouchPoints: 5, hardwareConcurrency: 8 } });
        globalThis.innerWidth = 390;
        globalThis.innerHeight = 844;
        invalidatePhoneLikeCache();
        assert.equal(isLowMemMobile(), true, 'regular coarse phone bucket remains covered');
    } finally {
        if (prevTauri === undefined) delete globalThis.__TAURI_RUNNING__;
        else globalThis.__TAURI_RUNNING__ = prevTauri;
        if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
        invalidatePhoneLikeCache();
    }
});

test('undo trimming and clean snapshot release keep only live drafts', () => {
    const session = {
        undoStack: Array.from({ length: 6 }, (_, i) => ({ targetKey: i < 3 ? 'old' : 'a', label: String(i) })),
        drafts: new Map([
            ['a', { dirty: false }],
            ['b', { dirty: false }],
            ['c', { dirty: true }],
        ]),
    };
    trimStitchUndoStack(session, 3);
    assert.deepEqual(session.undoStack.map((r) => r.label), ['3', '4', '5']);
    releaseCleanStitchSnapshots(session);
    assert.equal(session.drafts.has('a'), true, 'snapshot referenced by the retained undo stack stays');
    assert.equal(session.drafts.has('b'), false, 'unreferenced clean snapshot is released');
    assert.equal(session.drafts.has('c'), true, 'dirty draft stays');
    trimStitchUndoStack(session, 0);
    assert.equal(session.undoStack.length, 0);
});

test('fingerprints drop unused count maps and name variants carry similarity metadata', () => {
    const unique = buildWorldbookFingerprint('文风包 v1', {
        entries: { 0: { comment: 'A', content: '共同正文' }, 1: { comment: 'B', content: '旧正文' } },
    });
    const variant = buildWorldbookFingerprint('文风包 v2', {
        entries: { 0: { comment: 'A', content: '共同正文' }, 1: { comment: 'B', content: '完全不同的新版正文' } },
    });
    assert.equal(unique.entryHashCounts, null, 'unique-content book omits the duplicate-count map');
    const duplicate = buildWorldbookFingerprint('重复内容书', {
        entries: { 0: { comment: 'A', content: '同一正文' }, 1: { comment: 'B', content: '同一正文' } },
    });
    assert.ok(duplicate.entryHashCounts instanceof Map);
    assert.equal(Math.max(...duplicate.entryHashCounts.values()), 2);

    const result = detectDuplicateWorldbooks([unique, variant], { similarityThreshold: 0.99 });
    assert.equal(result.nameVariantGroups.length, 1);
    const group = result.nameVariantGroups[0];
    assert.equal(group.pairSimilarities.length, 1);
    assert.equal(group.pairSimilarities[0].similarity, 33);
    assert.equal(group.similarityMin, 33);
    assert.equal(group.similarityMax, 33);
    assert.equal(group.books[1].similarityToFirst, 33);
});

test('search highlight and locator helpers are bounded on long bodies', () => {
    const marked = highlightSearchText('测试 测试 测试 测试 测试', '测试', (v) => v);
    assert.equal((marked.match(/<mark /g) || []).length, 3, 'default highlight cap stops at 3 hits');
    const hits = findAllSearchHitRanges('a a a a a', 'a', { limit: 2 });
    assert.equal(hits.length, 2);
    const huge = `${'前文 '.repeat(5000)}[目标]${' 后文'.repeat(5000)}`;
    const snippet = buildStitchSearchSnippet({ title: '长条目', keys: [], content: huge }, '[目标]', (v) => v);
    assert.equal(snippet?.label, '正文');
    assert.match(snippet?.html || '', /<mark class="wbo-stitch-hit-mark">\[目标\]<\/mark>/);
    assert.ok((snippet?.html || '').length < 300, 'snippet only scans/highlights a small window');
});

test('iOS/mobile hardening guardrails stay wired in runtime sources and CSS', () => {
    const stitchJs = read('src/panel-stitch.js');
    const dedupJs = read('src/panel-dedup.js');
    const scanJs = read('src/panel-scan-view.js');
    const windowJs = read('src/panel-window.js');
    const stitchCss = read('styles/90-stitch-dedup.css');
    const baseCss = read('styles/82-quick-exclusions.css');

    assert.doesNotMatch(stitchJs, /isTauriTavern\(/);
    assert.doesNotMatch(dedupJs, /isTauriTavern\(/);
    assert.match(stitchJs, /recordStitchUndo\(session\.undoStack,\s*record,\s*isLowMemMobile\(\)\s*\?\s*5\s*:\s*25\)/);
    assert.ok(!/paneResizeObserver\.observe\(pane\)/.test(stitchJs), 'observer must not subscribe to child pane geometry');
    assert.match(stitchJs, /PANE_TALL_ENTER_H\s*=\s*360/);
    assert.match(stitchJs, /PANE_TALL_EXIT_H\s*=\s*320/);
    assert.match(stitchJs, /compositionstart/);
    assert.match(stitchJs, /ev\.isComposing/);
    assert.match(stitchJs, /\},\s*150\);/);

    assert.match(dedupJs, /const thresholds = lowMem \? \[state\.threshold\] : SIMILARITY_THRESHOLDS;/);
    assert.match(dedupJs, /scanPreviewKeys|state\.scoredResults = null;/);
    assert.match(scanJs, /previewCache = createSearchCache\(\)/);
    assert.match(scanJs, /onCleanup: \(\) => \{\s*cancelSignal\.cancelled = true;\s*previewCache\.clear\(\)/);
    assert.match(windowJs, /syncHeavyModalLayers\(\)/);
    assert.match(windowJs, /data-wbo-heavy-suspended/);

    assert.doesNotMatch(stitchCss, /field-sizing\s*:/);
    assert.match(stitchCss, /min-height:\s*112px;[\s\S]{0,120}max-height:\s*220px;/);
    assert.match(stitchCss, /min-height:\s*180px;[\s\S]{0,120}max-height:\s*300px;/);
    assert.match(stitchCss, /\.wbo-dedup-book-badges > span\.wbo-stitch-badge,[\s\S]{0,200}height:\s*20px;/);
    assert.match(stitchCss, /\.wbo-stitch-badge\[aria-expanded="true"\] \.wbo-dedup-badge-chev[\s\S]{0,80}rotate\(90deg\)/);
    const iosGuard = baseCss.match(/@supports \(-webkit-touch-callout: none\) \{([\s\S]*?)\n\}/)?.[1] || '';
    const coarseGuard = baseCss.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n    \}/)?.[1] || '';
    for (const guard of [iosGuard, coarseGuard]) {
        assert.ok(guard, 'iOS/coarse GPU guard block must exist');
        assert.match(guard, /\.wbo-modal:not\(\.wbo-mp-popover\),/);
        assert.match(guard, /\.wbo-modal:not\(\.wbo-mp-popover\) > :is\(\.wbo-modal-header, \.wbo-modal-body, \.wbo-modal-footer/);
        assert.doesNotMatch(guard, / \*[,{]/, 'no universal descendant wildcard inside GPU guard');
        assert.match(guard, /-webkit-backdrop-filter:\s*none !important;/);
        assert.match(guard, /backdrop-filter:\s*none !important;/);
        assert.doesNotMatch(guard, /\.wbo-mp-popover\[|#wbo-mp-list|#wbo-pop-list|\.wbo-mp-sec-head|\.select2-dropdown|\.wbo-dd-group-head/,
            'dropdown shells/lists/group heads stay outside the no-blur guard');
    }
});
