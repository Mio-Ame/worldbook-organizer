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

test('installListScrollAffordance preserves translucent clip-path on mobile with zero elementFromPoint calls', (t) => {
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
        const list = dom.doc.createElement('ul');
        list.id = 'wbo-mp-list';
        list._rect = { top: 100, bottom: 400, left: 0, right: 360, width: 360, height: 300 };
        list.clientHeight = 300;
        const sec = dom.doc.createElement('li');
        sec.className = 'wbo-mp-sec';
        sec._rect = { top: -20, bottom: 312, left: 0, right: 360, width: 360, height: 332 };
        const head = dom.doc.createElement('div');
        head.className = 'wbo-mp-sec-head';
        head.dataset.mpToggle = 'g1';
        head._rect = { top: 100, bottom: 132, left: 0, right: 360, width: 360, height: 32 };
        const body = dom.doc.createElement('div');
        body.className = 'wbo-mp-sec-body';
        body._rect = { top: 12, bottom: 312, left: 0, right: 360, width: 360, height: 300 };
        sec.appendChild(head);
        sec.appendChild(body);
        list.appendChild(sec);
        popover.appendChild(list);
        dom.doc.body.appendChild(popover);

        const handle = installListScrollAffordance(list);
        list.scrollTop = 120;
        list._wboSyncStickyHeadOcclusionNow();
        assert.equal(list._wboStickyHeadOcclusion?.enabled, true);
        assert.equal(list._wboStickyHeadOcclusion?.clippedBodies, 1);
        assert.match(body.style.getPropertyValue('clip-path'), /^inset\(\d+(?:\.\d+)?px 0px 0px 0px\)$/);
        assert.equal(elementFromPointCalls, 0, 'mobile scroll should never call elementFromPoint');
        handle.disconnect();
    } finally {
        if (prevCancelRaf === undefined) delete globalThis.cancelAnimationFrame;
        else globalThis.cancelAnimationFrame = prevCancelRaf;
        dom.restore();
    }
});

test('closePanelsThenOpenNative closes panels synchronously before scheduling next-frame native open', async (t) => {
    const { closePanelsThenOpenNative } = await import('../src/native-filter.js');
    const order = [];
    const frames = [];
    withGlobals(t, {
        requestAnimationFrame(fn) {
            frames.push(fn);
            return frames.length;
        },
    });
    closePanelsThenOpenNative('Book A', {
        closeSubModalFn: () => order.push('close-sub'),
        closeManagerModalFn: () => order.push('close-manager'),
    });
    assert.deepEqual(order, ['close-sub', 'close-manager'], 'panels must close synchronously before next frame');
    assert.equal(frames.length, 1, 'openWorldInNativeEditor must be scheduled on next frame');
});

test('chunked-dom-sync binary-searches visible slice for large monotonic lists', async (t) => {
    const { createChunkedDomSync } = await import('../src/chunked-dom-sync.js');
    const frames = [];
    withGlobals(t, {
        innerHeight: 600,
        requestAnimationFrame(fn) {
            frames.push(fn);
            return frames.length;
        },
        cancelAnimationFrame() {},
    });
    let rectReads = 0;
    const items = Array.from({ length: 100 }, (_, i) => ({
        idx: i,
        getBoundingClientRect() {
            rectReads += 1;
            const top = i * 40;
            return { top, bottom: top + 40, height: 40 };
        },
    }));
    const scrollHost = {
        clientTop: 0,
        clientHeight: 200,
        getBoundingClientRect: () => ({ top: 400, bottom: 600, height: 200 }),
    };
    const applied = [];
    const syncer = createChunkedDomSync({ batchSize: 50 });
    syncer.sync(items, (item) => applied.push(item.idx), { scrollHost });
    // Visible window [400, 600) => indices 10..14
    assert.deepEqual(applied, [10, 11, 12, 13, 14]);
    assert.ok(rectReads < 25, `expected O(log N) rect reads via binary search, got ${rectReads}`);
    while (frames.length) frames.shift()();
    assert.equal(applied.length, 100);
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

test('global dropdown 900-book open: gates diagnostics, batch-mounts via DocumentFragment, and lazily decorates collapsed rows on expand', async (t) => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevJQ = globalThis.jQuery;
    const { applyAllNativeWorldFilters, teardownNativeFilters } = await import('../src/native-filter.js');
    const { enhanceOpenGlobalDropdown } = await import('../src/native-filter/global-dropdown.js');
    const { normalizeSettings, classifyWorldbooks, SPECIAL_GROUPS } = await import('./core-prelude.mjs');

    let elementFromPointCalls = 0;
    dom.doc.elementFromPoint = () => {
        elementFromPointCalls += 1;
        return null;
    };

    try {
        teardownNativeFilters();
        const books = Array.from({ length: 900 }, (_, i) => `GlobalBook_${String(i).padStart(3, '0')}`);
        const groups = Array.from({ length: 12 }, (_, g) => ({ id: `grp_${g}`, name: `分组${g}`, color: '#888' }));
        const groupAssignments = {};
        for (let i = 0; i < books.length; i += 1) {
            groupAssignments[books[i]] = `grp_${i % groups.length}`;
        }
        const settings = normalizeSettings({
            groups,
            assignments: groupAssignments,
            allGroupsExpandLimit: 2,
            dropdownCollapsed: { grp_0: false, grp_1: false, grp_2: true, grp_3: true },
        });
        const classification = classifyWorldbooks({ worldNames: books, settings, bindingMap: new Map() });

        const drawer = dom.doc.createElement('div');
        drawer.id = 'WorldInfo';
        const selectionHost = dom.doc.createElement('div');
        selectionHost.id = 'WIMultiSelector';
        const globalSel = dom.doc.createElement('select');
        globalSel.id = 'world_info';
        globalSel.multiple = true;
        for (const name of books) {
            const opt = dom.doc.createElement('option');
            opt.value = name;
            opt.textContent = name;
            globalSel.appendChild(opt);
        }
        selectionHost.appendChild(globalSel);
        drawer.appendChild(selectionHost);
        dom.doc.body.appendChild(drawer);

        const dropdownEl = dom.doc.createElement('div');
        dropdownEl.className = 'select2-dropdown';
        const resultsWrap = dom.doc.createElement('span');
        resultsWrap.className = 'select2-results';
        const resultsList = dom.doc.createElement('ul');
        resultsList.className = 'select2-results__options';
        for (const name of books) {
            const li = dom.doc.createElement('li');
            li.className = 'select2-results__option select2-results__option--selectable';
            li.innerHTML = `<span class="wbo-s2-item" data-wbo-world="${name}"><span class="wbo-s2-main"><span class="wbo-s2-title" data-wbo-book-label="${name}_VeryLongTitleForTruncationCheck">${name}_VeryLongTitleForTruncationCheck</span></span><span class="wbo-s2-right"></span></span>`;
            resultsList.appendChild(li);
        }
        resultsWrap.appendChild(resultsList);
        dropdownEl.appendChild(resultsWrap);
        dom.doc.body.appendChild(dropdownEl);

        let listAppendCalls = 0;
        const origAppend = resultsList.append.bind(resultsList);
        resultsList.append = (...nodes) => {
            listAppendCalls += 1;
            return origAppend(...nodes);
        };

        const mockInst = {
            $dropdown: [dropdownEl],
            $results: [resultsList],
            on() {},
            off() {},
            trigger() {},
        };
        globalThis.jQuery = (sel) => ({
            data: (k) => (k === 'select2' ? mockInst : null),
            val: () => [],
            trigger() {},
            on() {},
            off() {},
        });

        applyAllNativeWorldFilters(classification, settings);
        enhanceOpenGlobalDropdown(globalSel);

        // 1. Non-diagnostic open: zero elementFromPoint calls
        assert.equal(elementFromPointCalls, 0, 'non-diagnostic 900-book open must never call elementFromPoint');

        // 2. DocumentFragment batch mount: far fewer than 900 resultsList.append calls
        assert.ok(listAppendCalls <= 5, `expected batched DocumentFragment append, got ${listAppendCalls} append calls`);

        // 3. Lazy decoration: collapsed grp_2 rows have NO pin button on initial open, while expanded grp_0 rows DO
        const grp0Rows = [...resultsList.querySelectorAll('li[data-wbo-fold-row-group="grp_0"]')];
        const grp2Rows = [...resultsList.querySelectorAll('li[data-wbo-fold-row-group="grp_2"]')];
        assert.equal(grp0Rows.length, 75);
        assert.equal(grp2Rows.length, 75);
        assert.ok(grp0Rows[0].querySelector('.wbo-s2-pin-btn'), 'expanded group row should receive pin button on open');
        assert.equal(grp2Rows[0].querySelector('.wbo-s2-pin-btn'), null, 'collapsed group row must skip pin button on initial open');

        // Clicking collapsed grp_2 header expands it and lazily decorates its rows
        const grp2Head = resultsList.querySelector('li.wbo-dd-group-head[data-wbo-dd-group="grp_2"]');
        assert.ok(grp2Head, 'grp_2 heading should exist');
        grp2Head.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
        grp2Head.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }));
        assert.equal(grp2Rows[0].classList.contains('wbo-global-group-collapsed'), false, 'grp_2 should expand on click');
        assert.ok(grp2Rows[0].querySelector('.wbo-s2-pin-btn'), 'expanded grp_2 row should lazily receive pin button');

        // Static check: layoutGlobalGroupRows aligns in-place via reverse cursor (no DocumentFragment full detach) and syncResults calls enforceSelect2GroupOrder once
        const gdSrc = readFileSync(new URL('../src/native-filter/global-dropdown.js', import.meta.url), 'utf8');
        assert.doesNotMatch(gdSrc, /document\.createDocumentFragment\(\)/);
        assert.match(gdSrc, /node\.nextElementSibling !== next/);
        assert.match(gdSrc, /resultsList\.insertBefore\(node, next\)/);
        assert.equal((gdSrc.match(/enforceSelect2GroupOrder\(resultsList\)/g) || []).length, 1);
    } finally {
        teardownNativeFilters();
        globalThis.jQuery = prevJQ;
        dom.restore();
    }
});
