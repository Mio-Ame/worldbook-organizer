import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
    capDropdownBackdrop,
    cacheDropdownMaterial,
    clearDropdownMaterialCache,
    dropdownMaterialCacheKey,
    ensureDropdownSurface,
    getCachedDropdownMaterial,
    syncDropdownBackgroundLockHeight,
} from '../src/native-filter/bar-mount.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function createStyle(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        backgroundColor: initial.backgroundColor || 'rgba(0, 0, 0, 0)',
        backgroundImage: initial.backgroundImage || 'none',
        backgroundSize: initial.backgroundSize || 'auto',
        backgroundRepeat: initial.backgroundRepeat || 'repeat',
        backgroundPosition: initial.backgroundPosition || '0% 0%',
        backgroundAttachment: initial.backgroundAttachment || 'scroll',
        backgroundClip: initial.backgroundClip || 'border-box',
        color: initial.color || 'rgb(34, 34, 34)',
        opacity: initial.opacity || '1',
        backdropFilter: initial.backdropFilter || 'none',
        webkitBackdropFilter: initial.webkitBackdropFilter || 'none',
        filter: initial.filter || 'none',
        getPropertyValue(property) { return map.get(property) ?? ''; },
        getPropertyPriority() { return ''; },
        setProperty(property, value) { map.set(property, String(value)); },
        removeProperty(property) { map.delete(property); },
    };
}

function createEl(tagName, { className = '', style = {} } = {}) {
    const attrs = new Map();
    return {
        tagName,
        className,
        isConnected: true,
        id: '',
        dataset: {},
        style: createStyle(style),
        children: [],
        parentElement: null,
        getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
        setAttribute(name, value) { attrs.set(name, String(value)); },
        removeAttribute(name) { attrs.delete(name); },
        hasAttribute(name) { return attrs.has(name); },
        getAttributeNames() { return [...attrs.keys()]; },
        getClientRects() { return []; },
        getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; },
        matches() { return false; },
        closest() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
    };
}

test('background lock height uses available viewport space and falls back to 420px', () => {
    const prevDoc = globalThis.document;
    const prevInner = globalThis.innerHeight;
    const root = createEl('DIV');
    root.matches = (selector) => selector === '.select2-dropdown';
    root.getBoundingClientRect = () => ({ top: 200, bottom: 260, height: 60 });
    globalThis.document = { documentElement: { clientHeight: 800 } };
    globalThis.innerHeight = 800;
    try {
        assert.equal(syncDropdownBackgroundLockHeight(root), '592px');
        assert.equal(root.style.getPropertyValue('--wbo-dropdown-bg-lock-h'), '592px');
        root.getBoundingClientRect = () => ({ top: 0, bottom: 0, height: 0 });
        assert.equal(syncDropdownBackgroundLockHeight(root), '420px');
        assert.equal(root.style.getPropertyValue('--wbo-dropdown-bg-lock-h'), '420px');
    } finally {
        globalThis.document = prevDoc;
        globalThis.innerHeight = prevInner;
    }
});

test('mobile picker writes its computed max height to the background lock and defers toolbar paint', () => {
    const mobile = read('src/native-filter/mobile-editor-picker.js');
    assert.match(mobile, /let maxH = 420;/);
    assert.match(mobile, /maxH = Math\.max\(120, Math\.min\(capH, availAbove\)\);/);
    assert.match(mobile, /maxH = Math\.max\(120, Math\.min\(capH, availBelow\)\);/);
    assert.match(mobile, /popover\.style\.setProperty\('--wbo-dropdown-bg-lock-h', `\$\{maxH\}px`\);/);
    assert.match(mobile, /paintAllFrame = globalThis\.requestAnimationFrame\(\(\) => \{/);
    assert.match(mobile, /globalThis\.cancelAnimationFrame\(paintAllFrame\);/);
    assert.doesNotMatch(mobile, /const paintPinnedAll = \(\) => \{\s*const all = pillsEl\?\.querySelector\([^)]*\);\s*if \(!all \|\| getComputedStyle\(all\)/);
});

test('non-fixed host background moves to locked shell pseudo layers while content stays above', () => {
    const base = read('styles/10-base-window.css');
    const select2 = read('styles/30-dropdown-select2.css');
    const mobileList = base.match(/\.wbo-mp-popover\[data-wbo-palette="host"\] #wbo-mp-list,\s*\.wbo-mp-popover\[data-wbo-palette="host"\] #wbo-pop-list \{([\s\S]*?)\n\}/);
    assert.ok(mobileList);
    assert.match(mobileList[1], /background-color:\s*transparent !important;/);
    assert.match(mobileList[1], /background-image:\s*var\(--wbo-dropdown-list-image, none\) !important;/);
    assert.match(mobileList[1], /background-size:\s*var\(--wbo-dropdown-list-image-size, auto\) !important;/);
    assert.doesNotMatch(mobileList[1], /--wbo-dropdown-image/);
    for (const css of [base, select2]) {
        assert.match(css, /:not\(\[data-wbo-fixed-host-texture\]\)::before \{\s*content: '';\s*position: absolute;\s*top: 0;\s*left: 0;\s*right: 0;\s*height: var\(--wbo-dropdown-bg-lock-h, 100%\);/);
        assert.match(css, /pointer-events: none;\s*z-index: 0;/);
        assert.match(css, /contain: layout style;/);
        assert.doesNotMatch(css, /contain: layout style paint/);
    }
    assert.match(select2, /\.select2-dropdown\[data-wbo-instance-role\]:not\(\[data-wbo-fixed-host-texture\]\) \{\s*background-image: none !important;\s*overflow: hidden !important;\s*\}/);
    assert.match(base, /:not\(\[data-wbo-fixed-host-texture\]\) :is\(\.wbo-mp-top, \.wbo-mp-pills-row, #wbo-mp-list, #wbo-pop-list\) \{\s*position: relative !important;\s*z-index: 1;/);
    const select2LayerRule = select2.match(/\.select2-dropdown\[data-wbo-instance-role\]:not\(\[data-wbo-fixed-host-texture\]\)[^{]*\{([\s\S]*?)\n\}/g)?.find((rule) => rule.includes('z-index: 1;'));
    assert.ok(select2LayerRule);
    assert.match(select2LayerRule, /:not\(\[data-wbo-fixed-host-texture\]\) > \*,/);
    assert.match(select2LayerRule, /\.wbo-global-search,/);
    assert.match(select2LayerRule, /\.wbo-search-wrap,/);
    assert.match(select2LayerRule, /position: relative !important;\s*z-index: 1;/);
});

test('capDropdownBackdrop caps only oversized blur on iOS/coarse pointer and keeps other filters', () => {
    assert.equal(capDropdownBackdrop('blur(26px) saturate(1.4) contrast(1.1)', true), 'blur(14px) saturate(1.4) contrast(1.1)');
    assert.equal(capDropdownBackdrop('saturate(1.3) blur(22px) contrast(1.05)', true), 'saturate(1.3) blur(14px) contrast(1.05)');
    assert.equal(capDropdownBackdrop('blur(16px) saturate(1.2)', true), 'blur(16px) saturate(1.2)');
    assert.equal(capDropdownBackdrop('blur(8px)', true), 'blur(8px)');
    assert.equal(capDropdownBackdrop('blur(26px) saturate(1.4)', false), 'blur(26px) saturate(1.4)');
    assert.equal(capDropdownBackdrop('none', true), 'none');
    const barMount = read('src/native-filter/bar-mount.js');
    assert.match(barMount, /const cappedShellBackdrop = capDropdownBackdrop\(shellBackdrop\) \|\| 'none';/);
    assert.match(barMount, /setStyleIfChanged\(root, '--wbo-dropdown-shell-backdrop', cappedShellBackdrop\);/);
});

test('dropdown material cache hits apply snapshots without reference sampling and invalidates on theme changes', () => {
    const prevDoc = globalThis.document;
    const prevGcs = globalThis.getComputedStyle;
    const docEl = createEl('HTML');
    const body = createEl('BODY');
    const worldInfo = createEl('DIV');
    globalThis.document = {
        documentElement: docEl, body, styleSheets: [],
        getElementById: (id) => id === 'WorldInfo' ? worldInfo : null,
    };
    globalThis.getComputedStyle = (el) => el?.style || createStyle();
    clearDropdownMaterialCache();
    try {
        const keyA = dropdownMaterialCacheKey('theme-a', '#WorldInfo');
        assert.equal(keyA, dropdownMaterialCacheKey('theme-a', '#WorldInfo'));
        docEl.style.backgroundColor = 'rgb(18, 18, 23)';
        const keyB = dropdownMaterialCacheKey('theme-a', '#WorldInfo');
        assert.notEqual(keyA, keyB, 'host style changes must invalidate the cache key');

        const refRoot = createEl('DIV');
        const refList = createEl('UL');
        refRoot.style.backgroundColor = 'rgb(250, 248, 244)';
        refRoot.style.color = 'rgb(34, 34, 34)';
        refList.style.backgroundColor = 'rgb(250, 248, 244)';
        refList.style.color = 'rgb(34, 34, 34)';
        const targetRoot = createEl('DIV');
        const targetList = createEl('UL');
        const dispose = ensureDropdownSurface(targetRoot, targetList, null, {
            observe: false,
            reference: () => ({ root: refRoot, list: refList, cacheKey: keyB, dispose() {} }),
        });
        const snapshot = getCachedDropdownMaterial(keyB);
        assert.ok(snapshot);
        assert.ok(snapshot.styles['--wbo-dropdown-ink']);
        dispose();

        clearDropdownMaterialCache();
        assert.equal(getCachedDropdownMaterial(keyB), null);
        cacheDropdownMaterial(keyB, snapshot);
        assert.ok(getCachedDropdownMaterial(keyB));

        let gcsCalls = 0;
        globalThis.getComputedStyle = (el) => { gcsCalls += 1; return el?.style || createStyle(); };
        const hitRoot = createEl('DIV');
        const hitList = createEl('UL');
        const hitDispose = ensureDropdownSurface(hitRoot, hitList, null, {
            observe: false,
            reference: () => ({ cachedSnapshot: snapshot, cacheKey: keyB, kind: 'host-material-cache', dispose() {} }),
        });
        assert.ok(gcsCalls <= 6, `cached open should skip reference sampling, got ${gcsCalls} getComputedStyle calls`);
        assert.equal(hitRoot.style.getPropertyValue('--wbo-dropdown-ink'), snapshot.styles['--wbo-dropdown-ink']);
        assert.equal(hitRoot.style.getPropertyValue('--wbo-dropdown-shell-base'), snapshot.styles['--wbo-dropdown-shell-base']);
        hitDispose();
    } finally {
        clearDropdownMaterialCache();
        globalThis.document = prevDoc;
        globalThis.getComputedStyle = prevGcs;
    }
});

test('host reference cache lookup happens before probe creation and perf fast paths are guarded', () => {
    const native = read('src/native-filter.js') + read('src/native-filter/enhanced-theme.js');
    const cacheLookup = native.indexOf('getCachedDropdownMaterial(cacheKey)');
    const selectors = native.indexOf('const selectors = [', native.indexOf('function createHostWorldbookSurfaceReference'));
    assert.ok(cacheLookup > 0 && selectors > cacheLookup, 'cache hit must return before connected/probe surface lookup');
    assert.match(native, /function flushDeferredGlobalFilter\(\)/);
    assert.match(native, /flushDeferredGlobalFilter\(\);\s*closeAllOpenWorldDropdowns\(\{ except: 'global' \}\);/);
    const index = read('index.js');
    assert.match(index, /if \(document\.getElementById\('wbo-manager-overlay'\) \|\| document\.getElementById\('wbo-gm-floating-overlay'\)\) \{\s*renderEmbeddedPanel\(\);/);
});
