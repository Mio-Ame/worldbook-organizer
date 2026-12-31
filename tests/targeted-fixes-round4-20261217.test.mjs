import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { ensureDropdownSurface, opaqueShellPaint } from '../src/native-filter/bar-mount.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const styleWithTint = (tint) => ({
    getPropertyValue(property) {
        if (property === '--SmartThemeBlurTintColor') return tint;
        return '';
    },
    color: 'rgb(240, 240, 240)',
});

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

test('mobile All-pill keeps its own opaque fill and subtle side shadow without solid mask boxes', () => {
    const css = read('styles/10-base-window.css');
    assert.doesNotMatch(css, /--wbo-mp-all-mask-bg/);
    assert.doesNotMatch(css, /-10px 0 0 4px/);
    assert.doesNotMatch(css, /0 0 0 4px var\(--wbo-mp-all-mask-bg\)/);
    const fixedBlock = css.match(/\.wbo-mp-popover\[data-wbo-fixed-host-texture\] #wbo-mp-pills > \.wbo-pill:first-of-type \{([\s\S]*?)\}/);
    assert.ok(fixedBlock);
    assert.match(fixedBlock[1], /background-color:\s*var\(--wbo-dropdown-shell-opaque-base, var\(--wbo-surface\)\) !important;/);
    assert.match(fixedBlock[1], /box-shadow:\s*8px 0 8px -8px rgba\(0, 0, 0, \.10\) !important;/);
    const darkFallback = css.match(/\.wbo-mp-popover\[data-wbo-palette="host"\]\.wbo-theme-dark #wbo-mp-pills > \.wbo-pill:first-of-type \{([\s\S]*?)\}/);
    assert.ok(darkFallback);
    assert.doesNotMatch(darkFallback[1], /#252831/);
    assert.match(darkFallback[1], /var\(--wbo-dropdown-shell-opaque-base, var\(--wbo-surface\)\)/);
    const activeFallback = css.match(/\.wbo-mp-popover\[data-wbo-palette="host"\]\.wbo-theme-dark #wbo-mp-pills > \.wbo-pill:first-of-type\.is-active \{([\s\S]*?)\}/);
    assert.ok(activeFallback);
    assert.doesNotMatch(activeFallback[1], /#252831/);
});

test('iOS/coarse GPU guard protects heavy modals only and leaves dropdown surfaces fully host-glazed', () => {
    const css = read('styles/82-quick-exclusions.css');
    assert.doesNotMatch(css, /var\(--wbo-dropdown-shell-opaque-base, var\(--wbo-dropdown-shell-base, var\(--wbo-bg\)\)\)/,
        'the unconditional host-dropdown opaque override from 0cb3125 must stay removed');
    for (const block of [
        css.match(/@supports \(-webkit-touch-callout: none\) \{([\s\S]*?)\n\}/)?.[1] || '',
        css.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n    \}/)?.[1] || '',
    ]) {
        assert.ok(block);
        assert.match(block, /\.wbo-modal:not\(\.wbo-mp-popover\),/);
        assert.match(block, /\.wbo-modal:not\(\.wbo-mp-popover\) > :is\(\.wbo-modal-header, \.wbo-modal-body, \.wbo-modal-footer/);
        assert.doesNotMatch(block, / \*[,{]/, 'must not use universal descendant wildcards');
        assert.match(block, /\.wbo-stitch-portal-popover,/);
        assert.match(block, /\.wbo-acc-fav-popover,/);
        assert.match(block, /backdrop-filter:\s*none !important;/);
        assert.match(block, /\.wbo-qhub-popover/);
        assert.doesNotMatch(block, /\.wbo-mp-popover\[|#wbo-mp-list|#wbo-pop-list|\.wbo-mp-sec-head|\.select2-dropdown|\.wbo-dd-group-head/,
            'dropdown shells, lists and group heads must not be blanket no-blurred');
    }
});

test('host popover font token beats the generic modal font rule', () => {
    const css = read('styles/10-base-window.css');
    assert.match(css, /\.wbo-modal\.wbo-mp-popover\[data-wbo-palette="host"\] \{\s*font-family:\s*var\(--wbo-picker-font, inherit\) !important;\s*\}/);
    assert.match(css, /\.wbo-modal,[\s\S]{0,180}font-family:\s*var\(--wbo-panel-font, inherit\) !important;/);
});

test('bar-mount keeps full host backdrop material and only makes the shared head cover opaque without host glass', () => {
    const barMount = read('src/native-filter/bar-mount.js');
    assert.doesNotMatch(barMount, /suppressBackdrop|isLowMemMobile/);
    assert.match(barMount, /setStyleIfChanged\(root, '--wbo-dropdown-head-backdrop', listBackdrop \|\| rowBackdrop \|\| 'none'\);/);
    assert.match(barMount, /const cappedShellBackdrop = capDropdownBackdrop\(shellBackdrop\) \|\| 'none';/);
    assert.match(barMount, /setStyleIfChanged\(root, '--wbo-dropdown-shell-backdrop', cappedShellBackdrop\);/);
    assert.match(barMount, /setStyleIfChanged\(root, '--wbo-dropdown-list-backdrop', listBackdrop \|\| 'none'\);/);
    assert.match(barMount, /if \(backdrop\) setStyleIfChanged\(root, '--wbo-dropdown-backdrop', backdrop\);/);
    assert.match(barMount, /const hasHostGlass = Boolean\(shellBackdrop \|\| listBackdrop \|\| backdrop\);/);
    assert.match(barMount, /const blocksOpaqueHeadCover = hasHostGlass \|\| translucentSharedHeadHost;/);
    assert.match(barMount, /if \(!blocksOpaqueHeadCover && \(list\.id === 'wbo-pop-list'/);
    assert.match(barMount, /if \(opaqueShellBase\) setStyleIfChanged\(root, '--wbo-dropdown-shell-opaque-base', cssRgb\(shellEffectivePaint\)\);\s*else removeStyleIfPresent\(root, '--wbo-dropdown-shell-opaque-base'\);/);
    assert.match(barMount, /export function opaqueShellPaint/);
    assert.match(barMount, /const shellEffectivePaint = opaqueShellPaint\(shellPaint, shellStyle\);/);
    assert.match(barMount, /const finalSampledTone = luminance\(finalShellEffectivePaint\) < 0\.179 \? 'dark' : 'light';/);
    assert.match(barMount, /delete root\.dataset\.wboSampledTone;/);
});

test('bar-mount derives readable surface and dropdown ink from tone-aware opaqueShellPaint', () => {
    const barMount = read('src/native-filter/bar-mount.js');
    assert.match(barMount, /readableSurface = opaqueShellPaint\(surface, probeStyle\)/);
    assert.match(barMount, /surface = opaqueShellPaint\(paint, probeStyle\)/);
    assert.doesNotMatch(barMount, /composite\(surface, panelColor\(getComputedStyle\(probe\)\)\)/);
    assert.doesNotMatch(barMount, /composite\(paint, panelColor\(getComputedStyle\(probe\)\)\)/);
});

test('opaqueShellPaint composites low-alpha host surfaces against tone-matched solid bases', () => {
    const darkOnLightTint = opaqueShellPaint([18, 18, 23, 0.18], styleWithTint('rgba(250, 248, 244, 1)'));
    assert.equal(darkOnLightTint[3], 1);
    assert.ok(darkOnLightTint[0] < 60 && darkOnLightTint[1] < 60 && darkOnLightTint[2] < 70,
        `dark translucent host should stay charcoal, got ${darkOnLightTint}`);

    const lightOnDarkTint = opaqueShellPaint([250, 248, 244, 0.25], styleWithTint('rgba(18, 18, 23, 1)'));
    assert.equal(lightOnDarkTint[3], 1);
    assert.ok(lightOnDarkTint[0] > 220 && lightOnDarkTint[1] > 220 && lightOnDarkTint[2] > 220,
        `light translucent host should stay warm light, got ${lightOnDarkTint}`);

    assert.deepEqual(opaqueShellPaint([20, 24, 30, 1], styleWithTint('rgba(250, 248, 244, 1)')), [20, 24, 30, 1]);
});

test('light SmartTheme tint with dark glass Select2 yields light dropdown ink and sampled dark tone', () => {
    const prevDoc = globalThis.document;
    const prevGcs = globalThis.getComputedStyle;
    const docEl = createEl('HTML');
    const body = createEl('BODY');
    globalThis.document = { documentElement: docEl, body, styleSheets: [] };
    globalThis.getComputedStyle = (el) => el?.style || createStyle();
    try {
        const root = createEl('DIV', { className: 'select2-dropdown wbo-theme-light' });
        const list = createEl('UL', { className: 'select2-results__options' });
        list.parentElement = root;
        root.style.backgroundColor = 'rgba(18, 18, 23, 0.18)';
        root.style.color = 'rgb(34, 34, 34)';
        root.style.backdropFilter = 'blur(18px)';
        root.style.webkitBackdropFilter = 'blur(18px)';
        root.style.setProperty('--SmartThemeBlurTintColor', 'rgba(250, 248, 244, 1)');
        list.style.backgroundColor = 'rgba(18, 18, 23, 0.18)';
        list.style.color = 'rgb(34, 34, 34)';
        list.style.setProperty('--SmartThemeBlurTintColor', 'rgba(250, 248, 244, 1)');

        const dispose = ensureDropdownSurface(root, list, null, { observe: false });
        assert.equal(root.dataset.wboSampledTone, 'dark');
        const ink = root.style.getPropertyValue('--wbo-dropdown-ink');
        const channels = (ink.match(/[\d.]+/g) || []).map(Number);
        assert.equal(channels.length, 3, `ink should be an rgb color, got ${ink}`);
        assert.ok(channels[0] > 180 && channels[1] > 180 && channels[2] > 180,
            `dropdown ink should be light against dark glass, got ${ink}`);
        dispose();
        assert.equal(root.dataset.wboSampledTone, undefined);
    } finally {
        globalThis.document = prevDoc;
        globalThis.getComputedStyle = prevGcs;
    }
});

test('translucent host foreground keeps its alpha in dropdown ink and shell ink', () => {
    const prevDoc = globalThis.document;
    const prevGcs = globalThis.getComputedStyle;
    const docEl = createEl('HTML');
    const body = createEl('BODY');
    globalThis.document = { documentElement: docEl, body, styleSheets: [] };
    globalThis.getComputedStyle = (el) => el?.style || createStyle();
    try {
        const root = createEl('DIV', { className: 'select2-dropdown wbo-theme-light' });
        const list = createEl('UL', { className: 'select2-results__options' });
        list.parentElement = root;
        root.style.backgroundColor = 'rgb(250, 250, 250)';
        root.style.color = 'rgba(34, 34, 34, 0.55)';
        list.style.backgroundColor = 'rgb(250, 250, 250)';
        list.style.color = 'rgba(34, 34, 34, 0.55)';
        const dispose = ensureDropdownSurface(root, list, null, { observe: false });
        assert.equal(root.style.getPropertyValue('--wbo-dropdown-ink'), 'rgba(34, 34, 34, 0.550)');
        assert.equal(root.style.getPropertyValue('--wbo-dropdown-shell-ink'), 'rgba(34, 34, 34, 0.550)');
        dispose();
    } finally {
        globalThis.document = prevDoc;
        globalThis.getComputedStyle = prevGcs;
    }
});

test('sampled dark mobile host overrides local tokens and search/pill text, icon and selected colors', () => {
    const css = read('styles/10-base-window.css');
    const tokenRule = css.match(/\.wbo-mp-popover\[data-wbo-palette="host"\]\[data-wbo-sampled-tone="dark"\] \{([\s\S]*?)\n\}/);
    assert.ok(tokenRule);
    const tokens = tokenRule[1];
    assert.match(tokens, /--wbo-fg:\s*var\(--wbo-dropdown-shell-ink, #f5f5f7\);/);
    assert.match(tokens, /--wbo-fg-muted:\s*color-mix\(in srgb, var\(--wbo-fg\) 68%, transparent\);/);
    assert.match(tokens, /--wbo-bg:\s*var\(--wbo-dropdown-shell-base, rgba\(20, 22, 28, 0\.72\)\);/);
    assert.match(tokens, /--wbo-bg-elevated:\s*color-mix\(in srgb, var\(--wbo-fg\) 8%, var\(--wbo-bg\)\);/);
    assert.match(tokens, /--wbo-surface:\s*color-mix\(in srgb, var\(--wbo-fg\) 10%, rgba\(20, 22, 28, 0\.45\)\);/);
    assert.match(tokens, /--wbo-surface-hover:\s*color-mix\(in srgb, var\(--wbo-fg\) 16%, rgba\(20, 22, 28, 0\.58\)\);/);
    assert.match(tokens, /--wbo-border:\s*color-mix\(in srgb, var\(--wbo-fg\) 22%, transparent\);/);
    assert.match(tokens, /--wbo-border-strong:\s*color-mix\(in srgb, var\(--wbo-fg\) 38%, transparent\);/);
    const scope = '\\.wbo-mp-popover\\[data-wbo-palette="host"\\]\\[data-wbo-sampled-tone="dark"\\]';
    assert.match(css, new RegExp(`${scope} #wbo-mp-search(?:,[^{]*)? \\{[^}]*color:\\s*var\\(--wbo-fg\\) !important;[^}]*-webkit-text-fill-color:\\s*var\\(--wbo-fg\\) !important;`));
    assert.match(css, new RegExp(`${scope} #wbo-mp-search::placeholder(?:,[^{]*)? \\{[^}]*color:\\s*var\\(--wbo-fg-muted\\) !important;[^}]*-webkit-text-fill-color:\\s*var\\(--wbo-fg-muted\\) !important;`));
    assert.match(css, new RegExp(`${scope} \\.wbo-mp-top \\.wbo-picker-search > i \\{[^}]*color:\\s*var\\(--wbo-fg-muted\\) !important;`));
    assert.match(css, new RegExp(`${scope} #wbo-mp-pills > \\.wbo-pill(?:,[^{]*)? \\{[^}]*background-color:\\s*var\\(--wbo-surface\\) !important;[^}]*color:\\s*var\\(--wbo-fg\\) !important;`));
    assert.match(css, new RegExp(`${scope} #wbo-mp-pills > \\.wbo-pill\\.is-active(?:,[^{]*)? \\{[^}]*background-color:\\s*var\\(--wbo-surface-hover\\) !important;[^}]*color:\\s*var\\(--wbo-fg\\) !important;`));
});

test('mobile picker callback synchronizes theme classes from sampled tone when following host palette', () => {
    const src = read('src/native-filter/mobile-editor-picker.js');
    assert.match(src, /if \(getOutsideDropdownPalette\(\) === 'host' && popover\.dataset\.wboSampledTone\) \{\s*const isDark = popover\.dataset\.wboSampledTone === 'dark';\s*popover\.classList\.toggle\('wbo-theme-dark', isDark\);\s*popover\.classList\.toggle\('wbo-theme-light', !isDark\);\s*\}/);
});

test('global dropdown group heads pin -webkit-text-fill-color to the sampled ink', () => {
    const css = read('styles/30-dropdown-select2.css');
    const rule = css.match(/\.select2-results__group\.wbo-dd-group-head,\s*\.gr-group-label\.wbo-dd-group-head \{([\s\S]*?)\n\}/);
    assert.ok(rule);
    assert.match(rule[1], /color:\s*var\(--wbo-dropdown-ink, currentColor\) !important;/);
    assert.match(rule[1], /-webkit-text-fill-color:\s*var\(--wbo-dropdown-ink, currentColor\) !important;/);
    const globalRule = css.match(/\.select2-results__group\.wbo-dd-group-head:is\(\.wbo-global-group-head, \.wbo-global-group-heading\),\s*\.wbo-foreign-group-head \{([\s\S]*?)\n\}/);
    assert.ok(globalRule);
    assert.match(globalRule[1], /color:\s*var\(--wbo-dropdown-ink, inherit\) !important;/);
    assert.match(globalRule[1], /-webkit-text-fill-color:\s*var\(--wbo-dropdown-ink, inherit\) !important;/);
});

test('mobile host picker keeps a single outer shell blur and transparent results backing', () => {
    const css = read('styles/10-base-window.css');
    const supportsBlock = css.match(/@supports \(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\) \{([\s\S]*?)\n\}/)?.[1] || '';
    assert.ok(supportsBlock);
    assert.match(supportsBlock, /\.wbo-mp-popover\[data-wbo-palette="host"\] \{\s*-webkit-backdrop-filter:\s*var\(--wbo-dropdown-shell-backdrop, var\(--wbo-dropdown-backdrop, none\)\) !important;\s*backdrop-filter:\s*var\(--wbo-dropdown-shell-backdrop, var\(--wbo-dropdown-backdrop, none\)\) !important;/);
    assert.doesNotMatch(supportsBlock, /#wbo-mp-list,|#wbo-pop-list,/,
        'the results lists must not be nested backdrop layers inside the blurred shell');
    assert.doesNotMatch(supportsBlock, /#wbo-mp-list[^{]*\{[^}]*backdrop-filter:\s*var\(--wbo-dropdown-list-backdrop/);
    const listRule = css.match(/\.wbo-mp-popover\[data-wbo-palette="host"\] #wbo-mp-list,\s*\.wbo-mp-popover\[data-wbo-palette="host"\] #wbo-pop-list \{([\s\S]*?)\n\}/);
    assert.ok(listRule);
    assert.match(listRule[1], /background-color:\s*transparent !important;/);
});

test('fixed-texture active pills use only their border without an inset double outline', () => {
    const css = read('styles/10-base-window.css');
    const active = css.match(/\.wbo-mp-popover\[data-wbo-fixed-host-texture\] #wbo-mp-pills > \.wbo-pill\.is-active \{([\s\S]*?)\}/);
    assert.ok(active);
    assert.doesNotMatch(active[1], /inset 0 0 0 1px/);
    const firstActive = css.match(/\.wbo-mp-popover\[data-wbo-fixed-host-texture\] #wbo-mp-pills > \.wbo-pill:first-of-type\.is-active \{([\s\S]*?)\}/);
    assert.ok(firstActive);
    assert.doesNotMatch(firstActive[1], /inset 0 0 0 1px/);
    assert.match(firstActive[1], /box-shadow:\s*8px 0 8px -8px rgba\(0, 0, 0, \.10\) !important;/);
    const expandedActive = css.match(/\.wbo-mp-popover\[data-wbo-fixed-host-texture\] #wbo-mp-pills\.is-expanded > \.wbo-pill:first-of-type\.is-active \{([\s\S]*?)\}/);
    assert.ok(expandedActive);
    assert.doesNotMatch(expandedActive[1], /inset 0 0 0 1px/);
    assert.match(expandedActive[1], /box-shadow:\s*none !important;/);
});

test('sampled dark host pill first-of-type and active first-of-type use shared surface tokens', () => {
    const css = read('styles/10-base-window.css');
    const scope = '\\.wbo-mp-popover\\[data-wbo-palette="host"\\]\\[data-wbo-sampled-tone="dark"\\]';
    assert.match(css, new RegExp(`${scope} #wbo-mp-pills > \\.wbo-pill:first-of-type \\{[^}]*background-color:\\s*var\\(--wbo-surface\\) !important;[^}]*background-image:\\s*none !important;`));
    assert.match(css, new RegExp(`${scope} #wbo-mp-pills > \\.wbo-pill:first-of-type\\.is-active \\{[^}]*background-color:\\s*var\\(--wbo-surface-hover\\) !important;[^}]*background-image:\\s*none !important;`));
});

test('exclusion editor shares host glass material, keeps opaque device guards and clears action link fills', () => {
    const css = read('styles/82-quick-exclusions.css');
    const panelQuick = read('src/panel-quick-view.js');
    assert.doesNotMatch(css, /\.wbo-qhub-popover\.is-exclusion-view\s*\{[^}]*border-radius:\s*14px/s,
        'exclusion view no longer overrides quick-hub radius/shadow');
    const hostRule = css.match(/\.wbo-qhub-popover\.is-exclusion-view\[data-wbo-palette="host"\]\s*\{([\s\S]*?)\n\}/);
    assert.ok(hostRule);
    assert.match(hostRule[1], /background-color:\s*var\(--wbo-dropdown-shell-opaque-base, var\(--wbo-dropdown-shell-base, var\(--wbo-dropdown-base, #f5f3ef\)\)\) !important;/);
    assert.match(hostRule[1], /--wbo-bg:\s*var\(--wbo-dropdown-shell-opaque-base, var\(--wbo-dropdown-shell-base, var\(--wbo-dropdown-base, #f5f3ef\)\)\);/);
    const fallback = css.match(/\.wbo-qhub-popover\[data-wbo-palette="host"\]\[data-wbo-qhub-opaque-fallback="1"\]\s*\{([\s\S]*?)\n\}/);
    assert.ok(fallback);
    assert.match(fallback[1], /--wbo-dropdown-shell-opaque-base/);
    assert.match(panelQuick, /syncOpaqueFallback/);
    assert.match(panelQuick, /data-wbo-qhub-opaque-fallback/);
    const actionBtnRule = css.match(/\.wbo-qhub-popover\.is-exclusion-view \.wbo-qe-action-btn\s*\{([\s\S]*?)\n\}/);
    assert.ok(actionBtnRule);
    assert.match(actionBtnRule[1], /background:\s*var\(--wbo-surface\);/);
    assert.match(actionBtnRule[1], /border:\s*1px solid var\(--wbo-border\);/);
    assert.match(actionBtnRule[1], /box-shadow:\s*none;/);
    const hoverRule = css.match(/\.wbo-qhub-popover\.is-exclusion-view \.wbo-qe-action-btn:hover\s*\{([\s\S]*?)\n\}/);
    assert.ok(hoverRule);
    assert.match(hoverRule[1], /background:\s*var\(--wbo-surface-hover\);/);
    for (const guard of [
        css.match(/@supports \(-webkit-touch-callout: none\) \{([\s\S]*?)\n\}/)?.[1] || '',
        css.match(/@supports \(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\) \{\s*@media \(pointer: coarse\) \{([\s\S]*?)\n    \}\s*\n\}/)?.[1] || '',
    ]) {
        assert.ok(guard, 'iOS/coarse guard block exists');
        assert.match(guard, /\.wbo-qhub-popover\.is-exclusion-view\[data-wbo-palette="host"\]/);
        assert.match(guard, /--wbo-dropdown-shell-opaque-base/);
    }
});

test('Select2 group containers and nested option lists cannot inherit a host highlight background', () => {
    const css = read('styles/30-dropdown-select2.css');
    const block = css.match(/\.select2-dropdown\[data-wbo-instance-role\] li\.select2-results__option--group,\s*\.select2-dropdown\[data-wbo-instance-role\] li\.select2-results__option--group:hover,\s*\.select2-dropdown\[data-wbo-instance-role\] ul\.select2-results__options--nested \{([\s\S]*?)\n\}/);
    assert.ok(block);
    assert.match(block[1], /background:\s*transparent !important;/);
    assert.match(block[1], /background-image:\s*none !important;/);
    assert.match(css, /\.wbo-dd-group-head/);
});
