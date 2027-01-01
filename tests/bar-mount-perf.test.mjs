import test from 'node:test';
import assert from 'node:assert/strict';
import {
    disposeAllDropdownSurfaces,
    ensureDropdownSurface,
    syncDropdownTypography,
} from '../src/native-filter/bar-mount.js';

function createMockStyle(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        fontSize: initial.fontSize || '',
        fontWeight: initial.fontWeight || '',
        lineHeight: initial.lineHeight || '',
        fontFamily: initial.fontFamily || 'sans-serif',
        backgroundColor: initial.backgroundColor || 'rgb(255, 255, 255)',
        backgroundImage: initial.backgroundImage || 'none',
        backgroundSize: initial.backgroundSize || 'auto',
        backgroundRepeat: initial.backgroundRepeat || 'repeat',
        backgroundPosition: initial.backgroundPosition || '0% 0%',
        backgroundAttachment: initial.backgroundAttachment || 'scroll',
        color: initial.color || 'rgb(34, 34, 34)',
        opacity: initial.opacity || '1',
        backdropFilter: initial.backdropFilter || 'none',
        filter: initial.filter || 'none',
        getPropertyValue(prop) {
            return map.get(prop) ?? '';
        },
        getPropertyPriority() {
            return '';
        },
        setProperty(prop, val) {
            map.set(prop, String(val));
        },
        removeProperty(prop) {
            map.delete(prop);
        },
    };
}

function createMockEl(tagName = 'DIV', { className = '', style = {} } = {}) {
    const attrs = new Map();
    const el = {
        tagName,
        className,
        isConnected: true,
        dataset: {},
        style: createMockStyle(style),
        children: [],
        get childElementCount() {
            return this.children.length;
        },
        getAttribute(name) {
            return attrs.has(name) ? attrs.get(name) : null;
        },
        setAttribute(name, value) {
            attrs.set(name, String(value));
        },
        removeAttribute(name) {
            attrs.delete(name);
        },
        hasAttribute(name) {
            return attrs.has(name);
        },
        getAttributeNames() {
            return [...attrs.keys()];
        },
        matches() {
            return false;
        },
        closest() {
            return null;
        },
        querySelector() {
            return this.children[0] || null;
        },
        querySelectorAll() {
            return this.children;
        },
    };
    return el;
}

test('syncDropdownTypography caches computed style reads until invalidated', () => {
    const prevDoc = globalThis.document;
    const prevGcs = globalThis.getComputedStyle;
    const prevW = globalThis.innerWidth;
    const prevH = globalThis.innerHeight;

    let gcsCalls = 0;
    let bookFontSize = '14px';
    const docEl = createMockEl('HTML');
    const bodyEl = createMockEl('BODY');
    globalThis.document = { documentElement: docEl, body: bodyEl, styleSheets: [] };
    globalThis.innerWidth = 390;
    globalThis.innerHeight = 844;
    globalThis.getComputedStyle = (el) => {
        gcsCalls++;
        if (el.className.includes('wbo-s2-title')) {
            return createMockStyle({ fontSize: bookFontSize, fontWeight: '400', lineHeight: '20px' });
        }
        return createMockStyle({ fontSize: '13px', fontWeight: '600', lineHeight: '18px' });
    };

    try {
        const scope = createMockEl('DIV');
        const list = createMockEl('UL');
        const title = createMockEl('SPAN', { className: 'wbo-s2-title' });
        const head = createMockEl('LI', { className: 'wbo-global-group-head' });
        list.children.push(title);

        const first = syncDropdownTypography(list, head, scope);
        assert.equal(first.book.fontSize, '14px');
        assert.equal(gcsCalls, 2);

        // Repeated calls under unchanged epoch/viewport/theme must hit cache (0 getComputedStyle).
        const second = syncDropdownTypography(list, head, scope);
        assert.deepEqual(second, first);
        assert.equal(gcsCalls, 2);

        // Mutating returned object must not corrupt cached values.
        second.book.fontSize = '99px';
        assert.equal(syncDropdownTypography(list, head, scope).book.fontSize, '14px');
        assert.equal(gcsCalls, 2);

        // Epoch bump (triggered by ensureDropdownSurface.refresh) invalidates cache.
        bookFontSize = '16px';
        scope._wboTypographyEpoch = (scope._wboTypographyEpoch || 0) + 1;
        const third = syncDropdownTypography(list, head, scope);
        assert.equal(third.book.fontSize, '16px');
        assert.equal(scope.style.getPropertyValue('--wbo-dropdown-book-size'), '16px');
        assert.equal(gcsCalls, 4);

        // Viewport width change also invalidates cache.
        globalThis.innerWidth = 1024;
        syncDropdownTypography(list, head, scope);
        assert.equal(gcsCalls, 6);
    } finally {
        globalThis.document = prevDoc;
        globalThis.getComputedStyle = prevGcs;
        globalThis.innerWidth = prevW;
        globalThis.innerHeight = prevH;
    }
});

test('head observer ignores title and metadata mutations but refreshes for style and link nodes', (t) => {
    const previous = new Map(['document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver']
        .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const observers = [];
    const frames = new Map();
    let frameId = 0;
    const docEl = createMockEl('HTML');
    const bodyEl = createMockEl('BODY');
    const head = {
        tagName: 'HEAD',
        contains(node) { return node === this || node?.parentElement === this || node?.parentElement?.parentElement === this; },
    };
    globalThis.document = { documentElement: docEl, body: bodyEl, head, styleSheets: [], visibilityState: 'visible' };
    globalThis.getComputedStyle = () => createMockStyle();
    globalThis.innerWidth = 390;
    globalThis.innerHeight = 844;
    globalThis.requestAnimationFrame = (fn) => { const id = ++frameId; frames.set(id, fn); return id; };
    globalThis.cancelAnimationFrame = (id) => frames.delete(id);
    globalThis.MutationObserver = class MockObserver {
        constructor(callback) { this.callback = callback; this.targets = []; observers.push(this); }
        observe(target, options) { this.targets.push({ target, options }); }
        disconnect() {}
    };
    t.after(() => {
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    });

    const root = createMockEl('DIV');
    const list = createMockEl('UL');
    const dispose = ensureDropdownSurface(root, list, null, { observe: true, deferInitialRefresh: true });
    const headObserver = observers.find((observer) => observer.targets.some(({ target }) => target === head));
    assert.ok(headObserver, 'head observer is installed');
    const title = { nodeType: 1, tagName: 'TITLE', parentElement: head };
    const meta = { nodeType: 1, tagName: 'META', parentElement: head };
    headObserver.callback([
        { type: 'childList', target: head, addedNodes: [title, meta], removedNodes: [] },
        { type: 'characterData', target: { nodeType: 3, parentElement: title } },
    ]);
    assert.equal(frames.size, 0, 'document title/meta churn does not schedule dropdown work');

    const style = { nodeType: 1, tagName: 'STYLE', parentElement: head };
    const link = { nodeType: 1, tagName: 'LINK', parentElement: head };
    headObserver.callback([{ type: 'childList', target: head, addedNodes: [style, link], removedNodes: [] }]);
    assert.equal(frames.size, 1, 'stylesheet insertion schedules one coalesced refresh');
    assert.equal(headObserver.targets.find(({ target }) => target === head)?.options.characterData, undefined, 'head observer omits characterData churn');
    dispose();
});

test('finite event-driven paint probe skips reference() when CSSOM is unchanged and cleans up on detach or global dispose', () => {
    const prevDoc = globalThis.document;
    const prevGcs = globalThis.getComputedStyle;
    const prevSetInterval = globalThis.setInterval;
    const prevSetTimeout = globalThis.setTimeout;
    const prevClearTimeout = globalThis.clearTimeout;
    const prevClearInterval = globalThis.clearInterval;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    const prevMO = globalThis.MutationObserver;

    const timers = new Map(), events = new Map();
    let nextId = 1;
    let referenceCalls = 0;
    let cssText = 'body .select2-dropdown { background-color: rgb(255, 255, 255); }';
    const docEl = createMockEl('HTML');
    const bodyEl = createMockEl('BODY');
    const styleSheet = {
        ownerNode: { tagName: 'STYLE' },
        cssRules: [{
            selectorText: 'body .select2-dropdown',
            get cssText() { return cssText; },
        }],
    };
    globalThis.document = {
        documentElement: docEl,
        body: bodyEl,
        head: null,
        hidden: false,
        styleSheets: [styleSheet],
        addEventListener(type, fn) { events.set(type, fn); },
        removeEventListener(type, fn) { if (events.get(type) === fn) events.delete(type); },
    };
    globalThis.getComputedStyle = (el) => el.style || createMockStyle();
    globalThis.setInterval = () => assert.fail('R21 forbids permanent paint interval');
    globalThis.setTimeout = (fn) => {
        const id = nextId++;
        timers.set(id, fn);
        return id;
    };
    globalThis.clearTimeout = id => { timers.delete(id); };
    const tick = () => {
        const [id, fn] = timers.entries().next().value;
        timers.delete(id);
        fn();
    };
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    globalThis.MutationObserver = class {
        observe() {}
        disconnect() {}
    };

    try {
        const root = createMockEl('DIV');
        let rectReads = 0;
        root.getClientRects = () => {
            rectReads += 1;
            return [{ width: 100, height: 100 }];
        };
        const list = createMockEl('UL');
        const makeRef = () => {
            referenceCalls++;
            const refRoot = createMockEl('DIV');
            const refList = createMockEl('UL');
            return { root: refRoot, list: refList, dispose() {} };
        };

        const dispose = ensureDropdownSurface(root, list, null, { observe: true, reference: makeRef });
        assert.equal(referenceCalls, 1, 'initial refresh calls reference() once');
        assert.equal(timers.size, 1, 'one bounded probe is scheduled');

        // Unchanged CSSOM: 3 ticks should NOT call reference() again or force layout reads.
        tick();
        tick();
        tick();
        assert.equal(referenceCalls, 1, 'unchanged CSSOM ticks skip reference() DOM probe');
        assert.equal(rectReads, 0, 'PERF-3: paint probe must never call getClientRects()');

        // Hidden root skips CSSOM probe cleanly without touching reference().
        root.hidden = true;
        cssText = 'body .select2-dropdown { background-color: rgb(10, 20, 30); }';
        tick();
        assert.equal(referenceCalls, 1, 'hidden root skips reference() probe even after CSSOM change');
        root.hidden = false;
        assert.equal(timers.size, 0, 'hidden surface stops probing');
        events.get('focusin')();

        // Simulated CSSOM rule edit on visible root: next tick MUST probe reference().
        cssText = 'body .select2-dropdown { background-color: rgb(49, 62, 75); }';
        tick();
        assert.equal(referenceCalls, 2, 'CSSOM rule change triggers reference() probe');
        assert.equal(rectReads, 0, 'PERF-3: getClientRects() remains 0 after CSSOM rule change');

        // Detached root self-disposes on next tick.
        root.isConnected = false;
        tick();
        assert.equal(timers.size, 0, 'detached root clears its finite probe automatically');
        dispose();

        // fontSource-only surface WITHOUT reference registers zero polling timers.
        const rootFontOnly = createMockEl('DIV');
        const listFontOnly = createMockEl('UL');
        const disposeFontOnly = ensureDropdownSurface(rootFontOnly, listFontOnly, null, { observe: true, fontSource: bodyEl });
        assert.equal(timers.size, 0, 'fontSource-only surface without reference registers zero probes');
        disposeFontOnly();

        // disposeAllDropdownSurfaces clears any still-open surface probes.
        const root2 = createMockEl('DIV');
        const list2 = createMockEl('UL');
        ensureDropdownSurface(root2, list2, null, { observe: true, reference: makeRef });
        assert.equal(timers.size, 1);
        disposeAllDropdownSurfaces();
        assert.equal(timers.size, 0, 'disposeAllDropdownSurfaces clears all remaining probes');

        // P0-1: observe:false surfaces have no self-cleaning timer/observer and own lifecycle.
        // The global safety net must not retain their detached DOM through a dispose closure.
        const root3 = createMockEl('DIV');
        const list3 = createMockEl('UL');
        const dispose3 = ensureDropdownSurface(root3, list3, null, { observe: false });
        const appliedBeforeDispose = root3.style.getPropertyValue('--wbo-dropdown-base');
        assert.notEqual(appliedBeforeDispose, '');
        disposeAllDropdownSurfaces();
        assert.equal(root3.style.getPropertyValue('--wbo-dropdown-base'), appliedBeforeDispose,
            'observe:false surface stays caller-owned during global dispose');
        dispose3();
        assert.equal(root3.style.getPropertyValue('--wbo-dropdown-base'), '',
            'caller dispose still releases the observe:false surface');
    } finally {
        disposeAllDropdownSurfaces();
        globalThis.document = prevDoc;
        globalThis.getComputedStyle = prevGcs;
        globalThis.setInterval = prevSetInterval;
        globalThis.clearInterval = prevClearInterval;
        globalThis.setTimeout = prevSetTimeout;
        globalThis.clearTimeout = prevClearTimeout;
        globalThis.requestAnimationFrame = prevRaf;
        globalThis.cancelAnimationFrame = prevCancelRaf;
        globalThis.MutationObserver = prevMO;
    }
});
