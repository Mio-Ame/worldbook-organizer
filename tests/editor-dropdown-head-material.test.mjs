import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { ensureDropdownSurface } from '../src/native-filter/bar-mount.js';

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
        getBoundingClientRect() { return { width: 0, height: 0 }; },
        matches() { return false; },
        closest() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
    };
}

function sampleEditorMaterial({ rootStyle, listStyle, noBlur = false }) {
    const prevDoc = globalThis.document;
    const prevGcs = globalThis.getComputedStyle;
    const body = createEl('BODY');
    body.classList = { contains: (name) => noBlur && name === 'no-blur' };
    globalThis.document = { documentElement: createEl('HTML'), body, styleSheets: [], getElementById: () => null };
    globalThis.getComputedStyle = (el) => el?.style || createStyle();
    try {
        const root = createEl('DIV', { className: 'select2-dropdown', style: rootStyle });
        root.dataset.wboInstanceRole = 'editor';
        const list = createEl('UL', { className: 'select2-results__options', style: listStyle });
        list.parentElement = root;
        for (const node of [root, list]) node.style.setProperty('--SmartThemeBlurTintColor', 'rgba(250, 248, 244, 1)');
        const dispose = ensureDropdownSurface(root, list, null, { observe: false });
        const result = {
            base: root.style.getPropertyValue('--wbo-dropdown-base'),
            head: root.style.getPropertyValue('--wbo-dropdown-head-base'),
            cover: root.style.getPropertyValue('--wbo-shared-head-cover'),
            listBackground: list.style.getPropertyValue('background-color'),
            shellBackdrop: root.style.getPropertyValue('--wbo-dropdown-shell-backdrop'),
            shellBase: root.style.getPropertyValue('--wbo-dropdown-shell-base'),
        };
        dispose();
        return result;
    } finally {
        globalThis.document = prevDoc;
        globalThis.getComputedStyle = prevGcs;
    }
}

test('editor and extra dropdown group heads follow sampled material instead of hard-coded beige', () => {
    const editorCss = readFileSync(new URL('../styles/31-editor-dropdown.css', import.meta.url), 'utf8');
    const extraCss = readFileSync(new URL('../styles/30-dropdown-select2.css', import.meta.url), 'utf8');
    const fallback = 'var(--wbo-shared-head-cover, var(--wbo-dropdown-head-base, var(--wbo-dropdown-base, transparent))) !important';
    assert.ok(editorCss.includes(`background-color: ${fallback};`));
    assert.ok(extraCss.includes(`background-color: ${fallback};`));
    assert.doesNotMatch(editorCss, /background-color:[^;]*#faf8f4/);
    const extraHeadRule = extraCss.match(/\.select2-dropdown\[data-wbo-instance-role="character-extra-desktop"\] \.wbo-dd-group-head \{([\s\S]*?)\n\}/);
    assert.ok(extraHeadRule);
    assert.doesNotMatch(extraHeadRule[1], /var\(--wbo-bg-elevated|#faf8f4/);
});

test('transparent frosted editor material never receives an opaque warm shared-head cover or head base', () => {
    const glass = sampleEditorMaterial({
        rootStyle: { backgroundColor: 'rgba(255, 255, 255, 0.4)', backdropFilter: 'blur(10px)' },
        listStyle: { backgroundColor: 'rgba(0, 0, 0, 0)' },
    });
    assert.equal(glass.base, 'rgba(255, 255, 255, 0.400)');
    assert.equal(glass.head, 'rgba(0, 0, 0, 0.000)');
    assert.equal(glass.cover, '', 'host glass keeps transparent material and never forces the warm opaque cover');

    const warmGlass = sampleEditorMaterial({
        rootStyle: { backgroundColor: 'rgba(255, 255, 255, 0.4)', backdropFilter: 'blur(10px)' },
        listStyle: { backgroundColor: 'rgba(242, 242, 239, 0.98)' },
    });
    assert.equal(warmGlass.cover, '');
    assert.equal(warmGlass.head, 'rgba(0, 0, 0, 0.000)',
        'a near-opaque warm row layer must not become the editor heading base under a glass shell');

    const transparent = sampleEditorMaterial({
        rootStyle: { backgroundColor: 'rgba(0, 0, 0, 0)' },
        listStyle: { backgroundColor: 'rgba(0, 0, 0, 0)' },
    });
    assert.equal(transparent.cover, '', 'an all-transparent editor host must not synthesize an opaque warm cover');
    assert.equal(transparent.head, 'rgba(0, 0, 0, 0.000)');

    const solid = sampleEditorMaterial({
        rootStyle: { backgroundColor: 'rgb(242, 242, 239)' },
        listStyle: { backgroundColor: 'rgba(0, 0, 0, 0)' },
    });
    assert.equal(solid.cover, 'rgb(242, 242, 239)', 'ordinary opaque hosts keep their sampled opaque sticky cover');
});

test('light frosted editor keeps a transparent list instead of forcing an opaque white background', () => {
    const lightGlass = sampleEditorMaterial({
        rootStyle: {
            backgroundColor: 'rgba(246, 249, 252, 0.38)',
            backdropFilter: 'blur(18px)',
            color: 'rgb(32, 42, 54)',
        },
        listStyle: {
            backgroundColor: 'rgba(0, 0, 0, 0)',
            color: 'rgb(32, 42, 54)',
        },
    });
    assert.equal(lightGlass.listBackground, '', 'readable dark text on a light glass backing must not rewrite list background inline');
    assert.equal(lightGlass.base, 'rgba(246, 249, 252, 0.380)');
    assert.match(lightGlass.shellBackdrop, /blur\(18px\)/);
    assert.equal(lightGlass.cover, '', 'glass list keeps the shell material instead of an opaque cover');
});

test('no-blur mode composites low-alpha shell and list surfaces unless real blur is effective', () => {
    const noBlur = sampleEditorMaterial({
        rootStyle: { backgroundColor: 'rgba(18, 18, 23, 0.18)', color: 'rgb(240, 245, 250)' },
        listStyle: { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(240, 245, 250)' },
        noBlur: true,
    });
    assert.match(noBlur.shellBase, /^rgb\(/);
    assert.doesNotMatch(noBlur.shellBase, /rgba\(/);
    assert.match(noBlur.base, /^rgb\(/);
    const normalGlass = sampleEditorMaterial({
        rootStyle: { backgroundColor: 'rgba(18, 18, 23, 0.18)', backdropFilter: 'blur(26px)', color: 'rgb(240, 245, 250)' },
        listStyle: { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(240, 245, 250)' },
    });
    assert.match(normalGlass.shellBase, /^rgba\(18, 18, 23, 0\.180\)$/);
    assert.match(normalGlass.shellBackdrop, /blur\(26px\)/);
});

test('foreign global dropdown follows host material and shares scroll occlusion wiring', () => {
    const css = readFileSync(new URL('../styles/30-dropdown-select2.css', import.meta.url), 'utf8');
    const foreignSource = readFileSync(new URL('../src/native-filter/foreign-grouper.js', import.meta.url), 'utf8');
    const editorSource = readFileSync(new URL('../src/native-filter/editor-dropdown.js', import.meta.url), 'utf8');
    const extrasSource = readFileSync(new URL('../src/native-filter/desktop-extras.js', import.meta.url), 'utf8');
    const globalSource = readFileSync(new URL('../src/native-filter/global-dropdown.js', import.meta.url), 'utf8');
    const barMountSource = readFileSync(new URL('../src/native-filter/bar-mount.js', import.meta.url), 'utf8');

    assert.match(foreignSource, /createHostWorldbookSurfaceReference\(surfaceContext, \{ excludeRoot: root, targetKind: 'select2' \}\)/);
    assert.match(foreignSource, /getOutsideDropdownPalette\(\) === 'host'/);
    assert.match(foreignSource, /data-wbo-foreign-surface/);
    assert.match(foreignSource, /setProperty\('backdrop-filter', shellBackdrop, 'important'\)/);
    assert.match(foreignSource, /setProperty\('-webkit-backdrop-filter', shellBackdrop, 'important'\)/);
    assert.match(foreignSource, /opaqueShellPaint/);
    assert.match(foreignSource, /data-wbo-foreign-opaque-fallback/);
    assert.match(foreignSource, /restoreForeignInlineBackdrop/);
    assert.match(foreignSource, /syncForeignHeadTop/);
    assert.match(foreignSource, /installGlobalScrollOcclusion\(list,/);
    assert.match(editorSource, /installGlobalScrollOcclusion\(resultsList,/);
    assert.match(editorSource, /getOutsideDropdownPalette\(\) === 'host'/);
    assert.match(editorSource, /hasHostGlassBackdrop\(surfaceContext\)/);
    assert.match(editorSource, /createHostWorldbookSurfaceReference\(surfaceContext, \{ excludeRoot: dropdownEl, targetKind: 'select2' \}\)/);
    assert.match(extrasSource, /installGlobalScrollOcclusion\(resultsList,/);
    assert.match(globalSource, /from '\.\/scroll-occlusion\.js'/);
    assert.doesNotMatch(globalSource, /function installGlobalScrollOcclusion\(/);

    const hostSurface = css.match(/\[data-wbo-foreign-surface="host"\] \{([\s\S]*?)\n\}/);
    assert.ok(hostSurface);
    assert.match(hostSurface[1], /background-color:\s*var\(--wbo-dropdown-shell-base, var\(--wbo-dropdown-base, transparent\)\) !important;/);
    const hostGlass = css.match(/@supports \(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\) \{\s*html body \[data-wbo-foreign-surface="host"\] \{([\s\S]*?)\n    \}/);
    assert.ok(hostGlass);
    assert.match(hostGlass[1], /backdrop-filter:\s*var\(--wbo-dropdown-shell-backdrop, none\) !important;/);
    const foreignSearch = css.match(/\[data-wbo-foreign-surface="host"\] :is\(input\[class\*="-wi-global-selector-search"\], \[class\*="-wi-global-selector-search-box"\] input\) \{([\s\S]*?)\n\}/);
    assert.ok(foreignSearch);
    assert.match(foreignSearch[1], /color:\s*var\(--wbo-dropdown-shell-ink, var\(--wbo-dropdown-ink, inherit\)\) !important;/);
    assert.match(foreignSearch[1], /background-color:\s*color-mix\(in srgb, var\(--wbo-dropdown-shell-ink, currentColor\) 8%, transparent\) !important;/);
    const foreignOptionInk = css.match(/\[data-wbo-foreign-surface="host"\] \.wbo-foreign-option,\s*\[data-wbo-foreign-surface="host"\] \.wbo-foreign-option > \[data-wbo-foreign-title\] \{([\s\S]*?)\n\}/);
    assert.ok(foreignOptionInk);
    assert.match(foreignOptionInk[1], /color:\s*var\(--wbo-dropdown-shell-ink, var\(--wbo-dropdown-ink, inherit\)\) !important;/);
    assert.match(foreignOptionInk[1], /-webkit-text-fill-color:\s*var\(--wbo-dropdown-shell-ink, var\(--wbo-dropdown-ink, inherit\)\) !important;/);
    assert.match(css, /\[data-wbo-foreign-surface="host"\] \.wbo-foreign-option:hover \{\s*background-color:\s*color-mix\(in srgb, var\(--wbo-dropdown-shell-ink, currentColor\) 10%, transparent\) !important;/);
    const foreignBadgeInk = css.match(/\[data-wbo-foreign-surface="host"\] \.wbo-foreign-actions > \[data-wbo-badge-label\] \{([\s\S]*?)\n\}/);
    assert.ok(foreignBadgeInk);
    assert.match(foreignBadgeInk[1], /color:\s*color-mix\(in srgb, var\(--wbo-dropdown-shell-ink, var\(--wbo-dropdown-ink, currentColor\)\) 78%, transparent\) !important;/);
    assert.match(foreignBadgeInk[1], /border-color:\s*color-mix\(in srgb, var\(--wbo-dropdown-shell-ink, var\(--wbo-dropdown-ink, currentColor\)\) 24%, transparent\) !important;/);
    assert.match(css, /\[data-wbo-foreign-surface="host"\] \.wbo-foreign-actions > \.wbo-s2-pin-btn:not\(\.is-pinned\) \{\s*color:\s*color-mix\(in srgb, var\(--wbo-dropdown-shell-ink, var\(--wbo-dropdown-ink, currentColor\)\) 65%, transparent\) !important;\s*-webkit-text-fill-color:\s*currentColor !important;/);
    const foreignClear = css.match(/\[data-wbo-foreign-surface="host"\] \[class\*="-wi-global-selector-search-box"\] :is\(button, \[class\*="clear"\]\) \{([\s\S]*?)\n\}/);
    assert.ok(foreignClear);
    assert.match(foreignClear[1], /color:\s*var\(--wbo-dropdown-shell-ink, var\(--wbo-dropdown-ink, inherit\)\) !important;/);
    assert.match(foreignClear[1], /-webkit-text-fill-color:\s*var\(--wbo-dropdown-shell-ink, var\(--wbo-dropdown-ink, inherit\)\) !important;/);
    const barSlot = css.match(/\.wbo-foreign-bar-slot \{([\s\S]*?)\n\}/);
    assert.ok(barSlot);
    assert.match(barSlot[1], /z-index:\s*3;/);
    const glassSlot = css.match(/\[data-wbo-foreign-surface="host"\] \.wbo-foreign-bar-slot \{([\s\S]*?)\n\}/);
    assert.ok(glassSlot);
    assert.match(glassSlot[1], /background:\s*transparent !important;/);
    assert.match(glassSlot[1], /box-shadow:\s*none !important;/);
    const clipRule = css.match(/:is\(\.select2-results__option, \.wbo-foreign-option\)\[style\*="--wbo-global-book-clip"\] \{([\s\S]*?)\n\}/);
    assert.ok(clipRule);
    assert.match(clipRule[1], /clip-path:\s*inset\(var\(--wbo-global-book-clip\) 0 0\);/);
    assert.match(barMountSource, /paint\[3\] > 0 \? composite\(paint, opaqueShellPaint\(shellPaint, shellStyle\)\) : opaqueShellPaint\(shellPaint, shellStyle\)/);
    assert.doesNotMatch(barMountSource, /const levels = \[luminance\(paint\), luminance\(fg\)\];/);
});
