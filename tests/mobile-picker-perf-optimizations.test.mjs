import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeSettings, classifyWorldbooks } from '../src/core.js';
import { invalidatePhoneLikeCache } from '../src/core/env.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { fitBookLabels } from '../src/native-filter/dropdown-bar.js';
import { applyPickerListCap, installListScrollAffordance } from '../src/native-filter/picker-height.js';
import { createPickerRows } from '../src/native-filter/picker-rows.js';

function withGlobals(t, values) {
    for (const [name, value] of Object.entries(values)) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, name);
        Object.defineProperty(globalThis, name, {
            value,
            writable: true,
            configurable: true,
        });
        t.after(() => {
            if (previous) Object.defineProperty(globalThis, name, previous);
            else delete globalThis[name];
        });
    }
}

test('mobile picker closes popover & updates trigger label synchronously, then fires host change asynchronously on next frame', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const frames = [];
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancel = globalThis.cancelAnimationFrame;
    const prevSillyTavern = globalThis.SillyTavern;
    globalThis.requestAnimationFrame = (fn) => {
        frames.push(fn);
        return frames.length;
    };
    globalThis.cancelAnimationFrame = () => {};
    globalThis.SillyTavern = {
        getContext: () => ({ world_names: ['AlphaBook', 'BetaBook'] }),
    };

    const { applyAllNativeWorldFilters, teardownNativeFilters } = await import('../src/native-filter.js');
    try {
        const settings = normalizeSettings({
            groups: [{ id: 'g1', name: '测试分组1' }, { id: 'g2', name: '测试分组2' }],
            assignments: { 'AlphaBook': 'g1', 'BetaBook': 'g2' },
            dropdownCollapsed: { g1: false, g2: false },
        });
        const cls = classifyWorldbooks({ worldNames: ['AlphaBook', 'BetaBook'], settings });
        dom.doc.body.innerHTML = '<div id="WorldInfo"><div id="world_popup"><select id="world_editor_select"></select></div></div>';
        const selectEl = dom.doc.getElementById('world_editor_select');
        selectEl.innerHTML = '<option value="">-</option><option value="0">AlphaBook</option><option value="1">BetaBook</option>';

        let changeCount = 0;
        let valueAtChange = null;
        let overlayPresentAtChange = null;
        selectEl.addEventListener('change', () => {
            changeCount += 1;
            valueAtChange = selectEl.value;
            overlayPresentAtChange = Boolean(dom.doc.getElementById('wbo-mobile-picker-overlay'));
        });

        applyAllNativeWorldFilters(cls, settings, { force: true });
        const trigger = dom.doc.querySelector('#wbo-mobile-editor-trigger');
        assert.ok(trigger, 'mobile trigger should exist');
        trigger.click();
        assert.ok(dom.doc.getElementById('wbo-mobile-picker-overlay'), 'picker overlay should open');

        frames.length = 0;
        const row = dom.doc.querySelector('[data-mp-world="BetaBook"]');
        assert.ok(row, 'target row should render');
        // Mutate data-mp-val to a stale value to prove click resolves via liveMap.get(realName) first
        row.setAttribute('data-mp-val', '999');
        row.click();

        // Immediately after click: popover is ALREADY closed, trigger label ALREADY updated,
        // host change event has NOT blocked the click turn yet.
        assert.equal(dom.doc.getElementById('wbo-mobile-picker-overlay'), null, 'picker must close synchronously');
        assert.equal(trigger.querySelector('.wbo-mobile-trigger-text')?.textContent, 'BetaBook', 'trigger label must update synchronously');
        assert.equal(selectEl.value, '1', 'select value should resolve from liveMap.get(realName)');
        assert.equal(changeCount, 0, 'host change must be deferred to next frame');

        // Flush next frame: host change fires now with the selected value
        const pending = frames.splice(0);
        for (const fn of pending) fn();
        assert.equal(changeCount, 1, 'host change should fire asynchronously on next frame');
        assert.equal(valueAtChange, '1');
        assert.equal(overlayPresentAtChange, false, 'overlay must already be gone when host change runs');
    } finally {
        teardownNativeFilters();
        globalThis.requestAnimationFrame = prevRaf;
        globalThis.cancelAnimationFrame = prevCancel;
        if (prevSillyTavern === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prevSillyTavern;
        dom.restore();
    }
});

test('fitBookLabels reuses one singleton canvas, calls getComputedStyle once, separates reads/writes, and binary-searches truncation', (t) => {
    let canvasCreated = 0;
    let styleCalls = 0;
    let measureCalls = 0;
    const ops = [];

    const mockCtx = {
        font: '',
        measureText(str) {
            measureCalls += 1;
            return { width: String(str).length * 10 };
        },
    };
    const mockDocument = {
        createElement(tag) {
            if (tag === 'canvas') canvasCreated += 1;
            return { getContext: () => mockCtx };
        },
    };

    const makeLabel = (fullText, clientWidth) => {
        let _text = fullText;
        return {
            dataset: { wboBookLabel: fullText },
            get clientWidth() {
                ops.push('read');
                return clientWidth;
            },
            get textContent() {
                return _text;
            },
            set textContent(v) {
                ops.push('write');
                _text = v;
            },
        };
    };

    const shortLabel = makeLabel('短书名', 200);
    const longFull = '这是一个非常非常非常非常非常非常非常非常非常非常非常长的世界书名称（2）';
    const longLabel = makeLabel(longFull, 140); // max 14 chars at 10px each
    const root = {
        querySelectorAll: () => [shortLabel, longLabel],
    };

    withGlobals(t, {
        document: mockDocument,
        getComputedStyle: () => {
            styleCalls += 1;
            return { font: '400 13px sans-serif' };
        },
    });

    fitBookLabels(root);
    // Call a second time on the same document to prove canvas singleton reuse
    fitBookLabels(root);

    assert.equal(canvasCreated, 1, 'should create offscreen canvas only once per document');
    assert.equal(styleCalls, 2, 'should call getComputedStyle only once per fitBookLabels invocation (not per row)');
    assert.equal(shortLabel.textContent, '短书名', 'non-overflowing label must stay unchanged');
    assert.equal(longLabel.textContent.length, 14, 'binary search must find exact max fitting length');
    assert.ok(longLabel.textContent.includes('…'), 'truncated label must use middle ellipsis');
    assert.ok(longLabel.textContent.endsWith('名称（2）'), 'truncated label must preserve version suffix');
    assert.ok(measureCalls <= 16, `expected O(log L) measureText calls across 2 runs, got ${measureCalls}`);

    const firstWriteIdx = ops.indexOf('write');
    assert.ok(firstWriteIdx >= 2, `expected batch reads before writes, ops=${ops.join(',')}`);
});

test('applyPickerListCap skips full row DOM/getComputedStyle/measureRowGeometry reads when diagnostics are disabled', (t) => {
    let qsaAllRowsCalls = 0;
    let computedStyleCalls = 0;
    let bodyRowRectCalls = 0;

    class MockElement {
        dataset = {};
        classList = { contains: () => true };
        style = { removeProperty() {}, setProperty() {} };
        closest() { return null; }
        querySelector() { return null; }
        querySelectorAll() { return []; }
        getClientRects() { return [1]; }
        getBoundingClientRect() {
            bodyRowRectCalls += 1;
            const top = (this.index || 0) * 36;
            return { top, height: 36, bottom: top + 36 };
        }
    }

    withGlobals(t, {
        HTMLElement: MockElement,
        innerHeight: 844,
        innerWidth: 390,
        document: { getElementById() { return null; } },
        getComputedStyle: () => {
            computedStyleCalls += 1;
            return { paddingTop: '0px', paddingBottom: '0px' };
        },
    });

    const list = new MockElement();
    list.dataset.wboInstanceRole = 'editor';
    const section = new MockElement();
    const body = new MockElement();
    body.children = Array.from({ length: 200 }, (_, index) => Object.assign(new MockElement(), { index }));
    section.querySelector = (sel) => (sel.endsWith('body') ? body : sel.endsWith('row') ? body.children[0] : null);
    section.querySelectorAll = () => body.children;
    list.querySelector = (sel) => (sel === '.wbo-mp-row' ? body.children[0] : null);
    list.querySelectorAll = (sel) => {
        if (sel === '.wbo-mp-row, .wbo-mp-sec-head') {
            qsaAllRowsCalls += 1;
            return body.children;
        }
        return sel.startsWith('.wbo-mp-sec') ? [section] : [];
    };
    Object.defineProperty(list, 'clientHeight', { get: () => parseInt(list.dataset.wboListMax) || 0 });
    list.getBoundingClientRect = () => ({ top: 0, bottom: list.clientHeight });

    const info = applyPickerListCap(list);
    assert.ok(info, 'applyPickerListCap should return info');
    assert.equal(qsaAllRowsCalls, 0, 'non-diagnostic mode must not query .wbo-mp-row, .wbo-mp-sec-head');
    assert.equal(computedStyleCalls, 0, 'non-diagnostic mode must not call getComputedStyle(listEl)');
    assert.ok(info.visibleBookRows >= 7, 'visibleBookRows must still be computed from prefix heights');
    for (const key of ['rowHExact', 'listBottom', 'lastVisibleRowBottom', 'paddingTop', 'paddingBottom', 'visibleBookRows', 'rowsVisible']) {
        assert.ok(Object.prototype.hasOwnProperty.call(info, key), `missing diagnostic key: ${key}`);
    }
    assert.ok(bodyRowRectCalls < 25, `only visible prefix should be measured, got ${bodyRowRectCalls}`);
});

test('expanding a >24-book normal group in mobile picker mounts rows incrementally without rebuilding the whole list', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const frames = new Map();
    let seq = 0;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (fn) => {
        const id = ++seq;
        frames.set(id, fn);
        return id;
    };
    globalThis.cancelAnimationFrame = (id) => frames.delete(id);

    const { applyAllNativeWorldFilters, teardownNativeFilters } = await import('../src/native-filter.js');
    try {
        const bigBooks = Array.from({ length: 45 }, (_, i) => `BigBook_${i}`);
        const smallBooks = ['SmallBook_0', 'SmallBook_1'];
        const allNames = [...smallBooks, ...bigBooks];
        const assignments = {};
        for (const b of smallBooks) assignments[b] = 'g_small';
        for (const b of bigBooks) assignments[b] = 'g_big';

        const settings = normalizeSettings({
            groups: [
                { id: 'g_small', name: '小组' },
                { id: 'g_big', name: '大组' },
            ],
            assignments,
            dropdownCollapsed: { g_small: false, g_big: true },
        });
        const cls = classifyWorldbooks({ worldNames: allNames, settings });
        dom.doc.body.innerHTML = '<div id="WorldInfo"><div id="world_popup"><select id="world_editor_select"></select></div></div>';
        const selectEl = dom.doc.getElementById('world_editor_select');
        selectEl.innerHTML = '<option value="">-</option>' + allNames.map((n, i) => `<option value="${i}">${n}</option>`).join('');

        applyAllNativeWorldFilters(cls, settings, { force: true });
        dom.doc.querySelector('#wbo-mobile-editor-trigger').click();

        const smallSecBefore = dom.doc.querySelector('[data-mp-toggle="g_small"]')?.closest('.wbo-mp-sec');
        const bigToggle = dom.doc.querySelector('[data-mp-toggle="g_big"]');
        const bigSec = bigToggle?.closest('.wbo-mp-sec');
        assert.ok(smallSecBefore && bigToggle && bigSec);
        assert.equal(bigSec.classList.contains('is-collapsed'), true);

        frames.clear();
        bigToggle.click();

        // Sibling section DOM node must stay identical (proves no full renderList rebuild!)
        const smallSecAfter = dom.doc.querySelector('[data-mp-toggle="g_small"]')?.closest('.wbo-mp-sec');
        assert.strictEqual(smallSecAfter, smallSecBefore, 'expanding >24-book group must not rebuild sibling sections');

        // Initial chunk of 24 rows mounted synchronously inside the expanded group + tail queued
        const bigBody = bigSec.querySelector('.wbo-mp-sec-body');
        assert.ok(bigBody, 'expanded >24-book group should create its own .wbo-mp-sec-body');
        assert.equal(bigBody.querySelectorAll('.wbo-mp-row').length, 24, 'initial chunk should render 24 rows');
        const queuedFlush = [...frames.values()].filter((fn) => fn.name === 'flushDeferredRows');
        assert.equal(queuedFlush.length, 1, 'remaining rows should be queued incrementally via createPickerRows');

        // Collapsing the group cancels its incremental queue cleanly
        bigToggle.click();
        const remainingFlush = [...frames.values()].filter((fn) => fn.name === 'flushDeferredRows');
        assert.equal(remainingFlush.length, 0, 'collapsing group must cancel pending incremental flush');
    } finally {
        teardownNativeFilters();
        globalThis.requestAnimationFrame = prevRaf;
        globalThis.cancelAnimationFrame = prevCancel;
        dom.restore();
    }
});

test('installListScrollAffordance uses solid-heading strategy on mobile without elementFromPoint', (t) => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    withGlobals(t, {
        navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', maxTouchPoints: 5 },
    });
    invalidatePhoneLikeCache();
    t.after(() => invalidatePhoneLikeCache());

    let elementFromPointCalls = 0;
    dom.doc.elementFromPoint = () => {
        elementFromPointCalls += 1;
        return null;
    };
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = () => {};
    try {
        const popover = dom.doc.createElement('div');
        popover.className = 'wbo-mp-popover';
        popover.dataset.wboPalette = 'host';
        // Intentionally do NOT set --wbo-shared-head-cover
        const list = dom.doc.createElement('ul');
        list.id = 'wbo-mp-list';
        popover.appendChild(list);
        dom.doc.body.appendChild(popover);

        const handle = installListScrollAffordance(list);
        list.scrollTop = 120;
        list._wboSyncStickyHeadOcclusionNow();
        assert.equal(list._wboStickyHeadOcclusion?.strategy, 'solid-heading');
        assert.equal(elementFromPointCalls, 0, 'mobile scroll should never call elementFromPoint');
        handle.disconnect();
    } finally {
        if (prevCancelRaf === undefined) delete globalThis.cancelAnimationFrame;
        else globalThis.cancelAnimationFrame = prevCancelRaf;
        dom.restore();
    }
});

test('createPickerRows supports custom mobile batchSize and defaults to 24; lifecycle uses trailing debounce', (t) => {
    let next;
    withGlobals(t, {
        requestAnimationFrame(fn) { next = fn; return 1; },
        cancelAnimationFrame() { next = null; },
    });
    const appended = [];
    const marker = {
        isConnected: true,
        dataset: { wboTail: '0' },
        insertAdjacentHTML(_pos, html) {
            appended.push(html.length);
            for (const _ of html) this.previousElementSibling = { previousElementSibling: this.previousElementSibling };
        },
        remove() {},
    };
    const list = { isConnected: true, querySelectorAll: () => [marker] };
    const queue = createPickerRows(list, 10, null, null, { batchSize: 20 });
    queue.html(Array(55).fill('a'), String);
    queue.mount();
    next();
    next();
    next();
    assert.deepEqual(appended, [20, 20, 5]);

    const lifecycleSrc = readFileSync(new URL('../src/entry-groups/lifecycle.js', import.meta.url), 'utf8');
    assert.match(lifecycleSrc, /NATIVE_ENTRY_SYNC_DEBOUNCE_MS\s*=\s*40/);
    assert.match(lifecycleSrc, /function scheduleNativeEntrySync\(\)\s*\{\s*if \(!_initialized\) return;\s*_mountJob\?\.\(\);/);
});
