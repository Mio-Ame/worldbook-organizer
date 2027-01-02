import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    attachFoldGestureTrace,
    beginBookSwitchTiming,
    clearDiagTraces,
    isDiagTraceEnabled,
    markBookSwitchAlignDone,
    markBookSwitchEntryMount,
    markBookSwitchSyncEnd,
    markBookSwitchSyncStart,
    readBookSwitchTimings,
    readFoldGestureTraces,
    recordFoldTraceBranch,
} from '../src/diag-trace.js';

import { setDiagnosticCaptureEnabled } from '../src/core/diag-proxy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createMockElement(tag = 'div', attrs = {}) {
    const listeners = new Map();
    const classes = new Set();
    let connected = true;
    let rectHeight = 120;
    const el = {
        tagName: tag.toUpperCase(),
        isConnected: true,
        scrollTop: 0,
        parentElement: null,
        _attrs: { ...attrs },
        _listeners: listeners,
        classList: {
            add: (...c) => c.forEach((x) => classes.add(x)),
            remove: (...c) => c.forEach((x) => classes.delete(x)),
            contains: (c) => classes.has(c),
        },
        getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; },
        setAttribute(k, v) { this._attrs[k] = String(v); },
        hasAttribute(k) { return k in this._attrs; },
        closest(sel) {
            if (sel === '[data-fold-btn]' && this._attrs['data-fold-btn'] !== undefined) return this;
            return this.parentElement ? this.parentElement.closest(sel) : null;
        },
        contains(other) { return other === this; },
        getBoundingClientRect() { return { top: 0, left: 0, width: 200, height: rectHeight }; },
        setRectHeight(h) { rectHeight = h; },
        setConnected(v) { connected = v; this.isConnected = v; },
        addEventListener(type, fn, opts) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
            if (opts && opts.signal) {
                opts.signal.addEventListener('abort', () => {
                    listeners.get(type)?.delete(fn);
                }, { once: true });
            }
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        dispatchEvent(ev) {
            const set = listeners.get(ev.type);
            if (!set) return;
            for (const fn of [...set]) fn(ev);
        },
        listenerCount() {
            let n = 0;
            for (const s of listeners.values()) n += s.size;
            return n;
        },
    };
    return el;
}

function withFakeEnv(fn) {
    const prevElement = globalThis.Element;
    const prevDoc = globalThis.document;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevSetTimeout = globalThis.setTimeout;
    const prevClearTimeout = globalThis.clearTimeout;
    const prevDiagFlag = globalThis.__WBO_DIAG_CAPTURE__;

    const rafQueue = [];
    const timerQueue = [];
    let timerId = 1;

    class FakeElement {}
    const docListeners = new Map();
    const fakeDoc = {
        addEventListener(type, handler, opts) {
            if (!docListeners.has(type)) docListeners.set(type, new Set());
            docListeners.get(type).add(handler);
            if (opts && opts.signal) {
                opts.signal.addEventListener('abort', () => {
                    docListeners.get(type)?.delete(handler);
                }, { once: true });
            }
        },
        removeEventListener(type, handler) {
            docListeners.get(type)?.delete(handler);
        },
        dispatch(ev) {
            const set = docListeners.get(ev.type);
            if (!set) return;
            for (const h of [...set]) h(ev);
        },
        elementFromPoint: () => null,
        listenerCount() {
            let n = 0;
            for (const s of docListeners.values()) n += s.size;
            return n;
        },
    };

    globalThis.Element = FakeElement;
    globalThis.document = fakeDoc;
    globalThis.requestAnimationFrame = (cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
    };
    globalThis.setTimeout = (cb, ms) => {
        const id = timerId++;
        timerQueue.push({ id, cb, ms, cleared: false });
        return id;
    };
    globalThis.clearTimeout = (id) => {
        const item = timerQueue.find((t) => t.id === id);
        if (item) item.cleared = true;
    };

    const flushRaf = () => {
        const copy = rafQueue.splice(0, rafQueue.length);
        for (const cb of copy) cb(performance.now());
    };
    const flushTimers = () => {
        const copy = timerQueue.splice(0, timerQueue.length);
        for (const t of copy) {
            if (!t.cleared) t.cb();
        }
    };

    try {
        return fn({ FakeElement, fakeDoc, flushRaf, flushTimers });
    } finally {
        setDiagnosticCaptureEnabled(false);
        clearDiagTraces();
        globalThis.__WBO_DIAG_CAPTURE__ = prevDiagFlag;
        globalThis.Element = prevElement;
        globalThis.document = prevDoc;
        globalThis.requestAnimationFrame = prevRaf;
        globalThis.setTimeout = prevSetTimeout;
        globalThis.clearTimeout = prevClearTimeout;
    }
}

test('diag-trace is disabled by default with zero writes and clears cleanly', () => {
    withFakeEnv(() => {
        globalThis.__WBO_DIAG_CAPTURE__ = false;
        setDiagnosticCaptureEnabled(false);
        assert.equal(isDiagTraceEnabled(), false);

        recordFoldTraceBranch('manager', { kind: 'group-collapse', branch: 'applied' });
        beginBookSwitchTiming();
        markBookSwitchEntryMount(5);
        markBookSwitchSyncStart();
        markBookSwitchSyncEnd(5, 2);

        assert.deepEqual(readFoldGestureTraces(), []);
        assert.deepEqual(readBookSwitchTimings(), []);
    });
});

test('fold gesture trace distinguishes missing-click, short-circuit, overwritten-by-rerender, applied, and leaves zero listeners on dispose', () => {
    withFakeEnv(({ FakeElement, fakeDoc, flushRaf, flushTimers }) => {
        setDiagnosticCaptureEnabled(true);
        assert.equal(isDiagTraceEnabled(), true);

        const container = Object.assign(Object.create(FakeElement.prototype), createMockElement('div'));
        const btn = Object.assign(Object.create(FakeElement.prototype), createMockElement('button', { 'data-fold-btn': '1', 'aria-expanded': 'true' }));
        btn.parentElement = container;
        fakeDoc.elementFromPoint = () => btn;

        const dispose = attachFoldGestureTrace(container, {
            panel: 'manager',
            matchTarget: (t) => (t.closest('[data-fold-btn]') ? { kind: 'group-collapse', el: btn } : null),
            readDomState: (el) => (el.getAttribute('aria-expanded') === 'true' ? 'expanded' : 'collapsed'),
        });

        assert.ok(container.listenerCount() > 0);

        // Case 1: missing-click (pointerdown -> pointerup without click)
        container.dispatchEvent({ type: 'pointerdown', target: btn, pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 80 });
        container.dispatchEvent({ type: 'pointerup', target: btn, pointerId: 1, clientX: 51, clientY: 81 });
        flushTimers();
        flushRaf();

        // Case 2: short-circuit (click observed, groupRows cache miss)
        container.dispatchEvent({ type: 'pointerdown', target: btn, pointerId: 2, pointerType: 'touch', clientX: 50, clientY: 80 });
        container.dispatchEvent({ type: 'pointerup', target: btn, pointerId: 2, clientX: 50, clientY: 80 });
        recordFoldTraceBranch('manager', {
            kind: 'group-collapse',
            branch: 'short-circuit:no-group-rows',
            cacheHit: false,
            targetEl: btn,
            stateBefore: 'expanded',
        });
        flushRaf();

        // Case 3: overwritten-by-rerender (applied synchronously -> DOM flips back before next frame)
        container.dispatchEvent({ type: 'pointerdown', target: btn, pointerId: 3, pointerType: 'touch', clientX: 50, clientY: 80 });
        container.dispatchEvent({ type: 'pointerup', target: btn, pointerId: 3, clientX: 50, clientY: 80 });
        btn.setAttribute('aria-expanded', 'false');
        recordFoldTraceBranch('manager', {
            kind: 'group-collapse',
            branch: 'applied:collapse',
            cacheHit: true,
            targetEl: btn,
            stateBefore: 'expanded',
        });
        // Simulate rerender reverting state before next animation frame
        btn.setAttribute('aria-expanded', 'true');
        flushRaf();

        // Case 4: applied cleanly (state holds on next frame)
        container.dispatchEvent({ type: 'pointerdown', target: btn, pointerId: 4, pointerType: 'mouse', clientX: 50, clientY: 80 });
        container.dispatchEvent({ type: 'pointerup', target: btn, pointerId: 4, clientX: 50, clientY: 80 });
        btn.setAttribute('aria-expanded', 'false');
        recordFoldTraceBranch('manager', {
            kind: 'group-collapse',
            branch: 'applied:collapse',
            cacheHit: true,
            slotConnected: true,
            loadSeq: 7,
            dirtyConfirm: 'clean',
            targetEl: btn,
            stateBefore: 'expanded',
        });
        flushRaf();

        const traces = readFoldGestureTraces();
        assert.equal(traces.length, 4);
        assert.equal(traces[0].outcome, 'missing-click');
        assert.equal(traces[0].clickObserved, false);
        assert.equal(traces[0].upHitSelf, true);

        assert.equal(traces[1].outcome, 'short-circuit');
        assert.equal(traces[1].clickObserved, true);
        assert.equal(traces[1].cacheHit, false);
        assert.equal(traces[1].branch, 'short-circuit:no-group-rows');

        assert.equal(traces[2].outcome, 'overwritten-by-rerender');
        assert.equal(traces[2].stateBefore.expanded, true);
        assert.equal(traces[2].stateAfterSync.collapsed, true);
        assert.equal(traces[2].stateNextFrame.expanded, true);

        assert.equal(traces[3].outcome, 'applied');
        assert.equal(traces[3].stateBefore.expanded, true);
        assert.equal(traces[3].stateAfterSync.collapsed, true);
        assert.equal(traces[3].stateNextFrame.collapsed, true);
        assert.equal(traces[3].loadSeq, 7);
        assert.equal(traces[3].dirtyConfirm, 'clean');

        // Dispose must remove all listeners
        dispose();
        assert.equal(container.listenerCount(), 0);
        assert.equal(fakeDoc.listenerCount(), 0);

        clearDiagTraces();
        assert.equal(readFoldGestureTraces().length, 0);
    });
});

test('book-switch staged timing captures change, mount batches, syncGroupRows, alignment, and 2-frame height deltas anonymously', () => {
    withFakeEnv(({ FakeElement, flushRaf }) => {
        setDiagnosticCaptureEnabled(true);

        const listEl = Object.assign(Object.create(FakeElement.prototype), createMockElement('div'));
        const headingEl = Object.assign(Object.create(FakeElement.prototype), createMockElement('div'));
        listEl.setRectHeight(420);
        headingEl.setRectHeight(36);

        const rec = beginBookSwitchTiming();
        assert.ok(rec);
        assert.equal(rec.switchSeq, 1);

        markBookSwitchEntryMount(12);
        markBookSwitchEntryMount(48);
        markBookSwitchSyncStart();
        markBookSwitchSyncEnd(48, 4);
        markBookSwitchAlignDone(listEl, headingEl);

        // Frame 1: list grows by 40px, heading stays 36px
        listEl.setRectHeight(460);
        flushRaf();

        // Frame 2: list settles at 460px, heading changes to 40px (+4px)
        headingEl.setRectHeight(40);
        flushRaf();

        const timings = readBookSwitchTimings();
        assert.equal(timings.length, 1);
        const t = timings[0];
        assert.equal(t.switchSeq, 1);
        assert.equal(t.mountBatches, 2);
        assert.equal(t.mountedRowCount, 48);
        assert.equal(t.syncRowCount, 48);
        assert.equal(t.syncGroupCount, 4);
        assert.equal(typeof t.tChange, 'number');
        assert.equal(typeof t.tFirstEntryMount, 'number');
        assert.equal(typeof t.tLastEntryMount, 'number');
        assert.equal(typeof t.tSyncStart, 'number');
        assert.equal(typeof t.tSyncEnd, 'number');
        assert.equal(typeof t.tAlignDone, 'number');
        assert.equal(t.frame1.dListH, 40);
        assert.equal(t.frame1.dHeadH, 0);
        assert.equal(t.frame2.dListH, 40);
        assert.equal(t.frame2.dHeadH, 4);

        // Strict anonymity check: only numeric/enum fields, no book/group/content strings
        const serialized = JSON.stringify({ foldGestures: readFoldGestureTraces(), bookSwitchTimings: timings });
        assert.doesNotMatch(serialized, /worldName|bookName|groupName|comment|content/i);
    });
});

test('source contracts wire all three panels, native book-switch stages, teardown cleanup, and diagnostics export', () => {
    const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

    assert.match(read('src/panel-manager.js'), /attachFoldGestureTrace/);
    assert.match(read('src/panel-manager.js'), /recordFoldTraceBranch/);
    assert.match(read('src/panel-manager-list.js'), /recordFoldTraceBranch/);

    assert.match(read('src/entry-groups/panel.js'), /attachFoldGestureTrace/);
    assert.match(read('src/entry-groups/panel.js'), /_foldTraceCleanup\?\.\(\)/);
    assert.match(read('src/entry-groups/panel-entries.js'), /recordFoldTraceBranch/);

    assert.match(read('src/panel-stitch.js'), /attachFoldGestureTrace/);
    assert.match(read('src/panel-stitch.js'), /disposeStitchFoldTrace\?\.\(\)/);
    assert.match(read('src/panel-stitch.js'), /recordFoldTraceBranch/);

    assert.match(read('src/entry-groups/lifecycle.js'), /beginBookSwitchTiming/);
    assert.match(read('src/entry-groups/lifecycle.js'), /markBookSwitchEntryMount/);
    assert.match(read('src/entry-groups/lifecycle.js'), /clearDiagTraces/);

    assert.match(read('src/entry-groups/native-view.js'), /markBookSwitchSyncStart/);
    assert.match(read('src/entry-groups/native-view.js'), /markBookSwitchSyncEnd/);

    assert.match(read('src/entry-groups/native-view-layout.js'), /markBookSwitchAlignDone/);

    const diagSrc = read('src/native-filter/diagnostics.js');
    assert.match(diagSrc, /result\.foldGestures\s*=\s*readFoldGestureTraces\(\)/);
    assert.match(diagSrc, /result\.bookSwitchTimings\s*=\s*readBookSwitchTimings\(\)/);
    assert.match(read('src/native-filter.js'), /clearDiagTraces/);
});
