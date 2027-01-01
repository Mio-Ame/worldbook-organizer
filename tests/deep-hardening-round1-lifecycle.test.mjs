import test from 'node:test';
import assert from 'node:assert/strict';

import { ensureDropdownSurface, disposeAllDropdownSurfaces } from '../src/native-filter/bar-mount.js';
import { applyPickerListCap } from '../src/native-filter/picker-height.js';

function createFakeStyle() {
    const map = new Map();
    return {
        backgroundColor: 'rgb(30, 30, 36)',
        backgroundImage: 'none',
        color: 'rgb(240, 240, 245)',
        opacity: '1',
        backdropFilter: 'none',
        webkitBackdropFilter: 'none',
        filter: 'none',
        fontFamily: 'sans-serif',
        fontSize: '14px',
        lineHeight: '20px',
        paddingTop: '0px',
        paddingBottom: '0px',
        maxHeight: '',
        height: '',
        display: 'block',
        setProperty(k, v) { map.set(k, String(v)); },
        removeProperty(k) { map.delete(k); },
        getPropertyValue(k) { return map.get(k) || ''; },
        getPropertyPriority() { return ''; },
    };
}

function createFakeEl(tag = 'DIV', className = '') {
    const attrs = new Map();
    const el = {
        tagName: tag,
        className,
        isConnected: true,
        hidden: false,
        dataset: {},
        style: createFakeStyle(),
        children: [],
        parentElement: null,
        classList: {
            add() {},
            remove() {},
            contains() { return false; },
            toggle() {},
        },
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        removeAttribute(k) { attrs.delete(k); },
        hasAttribute(k) { return attrs.has(k); },
        getAttributeNames() { return [...attrs.keys()]; },
        matches() { return false; },
        closest() { return null; },
        contains(n) { return n === el; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        getBoundingClientRect() {
            return { top: 0, left: 0, width: 320, height: 120, right: 320, bottom: 120 };
        },
        scrollHeight: 400,
        clientHeight: 120,
    };
    return el;
}

test('Round 1: ensureDropdownSurface is idempotent on repeated calls and self-disposes on disconnect', () => {
    const prevDoc = globalThis.document;
    const prevMO = globalThis.MutationObserver;
    const prevSetInt = globalThis.setInterval;
    const prevClrInt = globalThis.clearInterval;
    const prevTimeout = globalThis.setTimeout;
    const prevClearTimeout = globalThis.clearTimeout;
    const prevRAF = globalThis.requestAnimationFrame;
    const prevCAF = globalThis.cancelAnimationFrame;
    const prevGCS = globalThis.getComputedStyle;

    let liveObservers = 0;
    let totalObserversCreated = 0;
    const observerCallbacks = [];
    let liveIntervals = 0;
    let nextTimerId = 1;
    const activeTimers = new Set();

    globalThis.MutationObserver = class FakeMO {
        constructor(cb) {
            this._cb = cb;
            this._active = false;
            totalObserversCreated += 1;
        }
        observe() {
            if (!this._active) {
                this._active = true;
                liveObservers += 1;
                observerCallbacks.push(this);
            }
        }
        disconnect() {
            if (this._active) {
                this._active = false;
                liveObservers -= 1;
            }
        }
        trigger(records) {
            if (this._active) this._cb(records);
        }
    };
    globalThis.setInterval = () => {
        const id = nextTimerId++;
        activeTimers.add(id);
        liveIntervals = activeTimers.size;
        return id;
    };
    globalThis.clearInterval = (id) => {
        activeTimers.delete(id);
        liveIntervals = activeTimers.size;
    };
    const probes = new Map();
    globalThis.setTimeout = (fn) => { const id = nextTimerId++; probes.set(id, fn); return id; };
    globalThis.clearTimeout = id => probes.delete(id);
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    globalThis.getComputedStyle = (node) => node?.style || createFakeStyle();

    const docEl = createFakeEl('HTML');
    const body = createFakeEl('BODY');
    const head = createFakeEl('HEAD');
    globalThis.document = {
        documentElement: docEl,
        body,
        head,
        hidden: false,
        visibilityState: 'visible',
        styleSheets: [],
    };

    try {
        const root = createFakeEl('DIV', 'wbo-test-root');
        const list = createFakeEl('DIV', 'wbo-test-list');
        root.children.push(list);
        list.parentElement = root;

        let lastHandle = null;
        for (let i = 0; i < 5; i += 1) {
            lastHandle = ensureDropdownSurface(root, list, null, {
                observe: true,
                deferInitialRefresh: true,
                reference: () => null,
            });
        }
        assert.equal(totalObserversCreated, 5);
        assert.equal(liveObservers, 1, 'repeated ensureDropdownSurface must not accumulate MutationObservers');
        assert.equal(liveIntervals, 0, 'no recurring setInterval');
        assert.equal(probes.size, 1, 'only one finite probe chain');

        root.isConnected = false;
        const latestMo = observerCallbacks[observerCallbacks.length - 1];
        latestMo.trigger([{ target: root, type: 'attributes' }]);
        assert.equal(liveObservers, 0, 'detached root must self-dispose MutationObserver on mutation');
        assert.equal(liveIntervals, 0, 'detached root has no interval');
        assert.equal(probes.size, 0, 'detached root clears pending finite probe');

        lastHandle?.();
    } finally {
        disposeAllDropdownSurfaces();
        globalThis.document = prevDoc;
        globalThis.MutationObserver = prevMO;
        globalThis.setInterval = prevSetInt;
        globalThis.clearInterval = prevClrInt;
        globalThis.setTimeout = prevTimeout;
        globalThis.clearTimeout = prevClearTimeout;
        globalThis.requestAnimationFrame = prevRAF;
        globalThis.cancelAnimationFrame = prevCAF;
        globalThis.getComputedStyle = prevGCS;
    }
});

test('Round 1: applyPickerListCap bounds clampedByContainer rAF recompute to prevent infinite loop', () => {
    const prevRAF = globalThis.requestAnimationFrame;
    const prevGCS = globalThis.getComputedStyle;
    const prevInnerHeight = globalThis.innerHeight;
    const prevVisualViewport = globalThis.visualViewport;
    const prevHTMLElement = globalThis.HTMLElement;
    class FakeHTMLElement {}
    globalThis.HTMLElement = FakeHTMLElement;

    const rafQueue = [];
    globalThis.requestAnimationFrame = (fn) => {
        rafQueue.push(fn);
        return rafQueue.length;
    };
    globalThis.getComputedStyle = (node) => node?.style || createFakeStyle();
    globalThis.innerHeight = 900;
    globalThis.visualViewport = { height: 900 };

    try {
        const listEl = Object.assign(new FakeHTMLElement(), createFakeEl('DIV', 'wbo-mp-list'));
        const headEl = Object.assign(new FakeHTMLElement(), createFakeEl('DIV', 'wbo-mp-sec-head'));
        headEl.getBoundingClientRect = () => ({ top: 0, left: 0, width: 300, height: 32, right: 300, bottom: 32 });
        const rowEl = Object.assign(new FakeHTMLElement(), createFakeEl('DIV', 'wbo-mp-row'));
        rowEl.getBoundingClientRect = () => ({ top: 32, left: 0, width: 300, height: 40, right: 300, bottom: 72 });
        const secEl = Object.assign(new FakeHTMLElement(), createFakeEl('DIV', 'wbo-mp-sec'));
        secEl.getBoundingClientRect = () => ({ top: 0, left: 0, width: 300, height: 152, right: 300, bottom: 152 });
        secEl.querySelectorAll = (sel) => (sel.includes('row') ? [rowEl, rowEl, rowEl] : []);
        secEl.querySelector = (sel) => (sel.includes('head') ? headEl : null);

        listEl.getBoundingClientRect = () => ({ top: 100, left: 0, width: 300, height: 80, right: 300, bottom: 180 });
        listEl.scrollHeight = 500;
        listEl.querySelectorAll = (sel) => {
            if (sel.includes('wbo-mp-sec')) return [secEl, secEl];
            if (sel.includes('wbo-mp-row')) return [rowEl, rowEl, rowEl, rowEl];
            return [];
        };
        listEl.querySelector = (sel) => {
            if (sel.includes('wbo-mp-row')) return rowEl;
            if (sel.includes('wbo-mp-sec-head')) return headEl;
            return null;
        };

        applyPickerListCap(listEl, { collapsed: false, isolated: false });
        let framesExecuted = 0;
        while (rafQueue.length > 0 && framesExecuted < 10) {
            const fn = rafQueue.shift();
            framesExecuted += 1;
            fn();
        }
        assert.ok(framesExecuted <= 2, `clamped container must not cause infinite rAF loop (ran ${framesExecuted} frames)`);
        assert.equal(rafQueue.length, 0, 'no further rAF should remain queued after bounded retry');
    } finally {
        globalThis.requestAnimationFrame = prevRAF;
        globalThis.getComputedStyle = prevGCS;
        globalThis.innerHeight = prevInnerHeight;
        globalThis.visualViewport = prevVisualViewport;
        globalThis.HTMLElement = prevHTMLElement;
    }
});
