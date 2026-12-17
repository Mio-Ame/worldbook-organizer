import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { opaqueShellPaint } from '../src/native-filter/bar-mount.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const styleWithTint = (tint) => ({
    getPropertyValue(property) {
        if (property === '--SmartThemeBlurTintColor') return tint;
        return '';
    },
    color: 'rgb(240, 240, 240)',
});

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

test('iOS/coarse no-blur guards allow only the host picker outer shell to keep its own backdrop variable', () => {
    const css = read('styles/82-quick-exclusions.css');
    assert.doesNotMatch(css, /var\(--wbo-dropdown-shell-opaque-base, var\(--wbo-dropdown-shell-base, var\(--wbo-bg\)\)\)/,
        'the unconditional host-dropdown opaque override from 0cb3125 must stay removed');
    for (const block of [
        css.match(/@supports \(-webkit-touch-callout: none\) \{([\s\S]*?)\n\}/)?.[1] || '',
        css.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n    \}/)?.[1] || '',
    ]) {
        assert.ok(block);
        assert.match(block, /html body \.wbo-modal:not\(\.wbo-mp-popover\[data-wbo-palette="host"\]\),/);
        assert.match(block, /html body \.wbo-modal \*/);
        assert.match(block, /html body \.wbo-mp-popover\[data-wbo-palette\] \*,/);
        assert.match(block, /#wbo-mp-list/);
        assert.match(block, /#wbo-pop-list/);
        assert.match(block, /\.wbo-mp-sec-head/);
        assert.match(block, /\.wbo-dd-group-head/);
        assert.doesNotMatch(block, /^[ \t]*html body \.wbo-mp-popover\[data-wbo-palette\],[ \t]*$/m,
            'the outer mobile picker shell must not be blanket no-blurred');
        assert.doesNotMatch(block, /^[ \t]*html body \.select2-dropdown\[data-wbo-instance-role\],[ \t]*$/m,
            'the outer Select2 dropdown shell must not be blanket no-blurred');
        assert.match(block, /backdrop-filter:\s*none !important;/);
        assert.match(block, /\.wbo-qhub-popover/);
    }
});

test('host popover font token beats the generic modal font rule', () => {
    const css = read('styles/10-base-window.css');
    assert.match(css, /\.wbo-modal\.wbo-mp-popover\[data-wbo-palette="host"\] \{\s*font-family:\s*var\(--wbo-picker-font, inherit\) !important;\s*\}/);
    assert.match(css, /\.wbo-modal,[\s\S]{0,180}font-family:\s*var\(--wbo-panel-font, inherit\) !important;/);
});

test('bar-mount keeps outer shell backdrop, opaque-base opt-in and sampled-tone dataset lifecycle', () => {
    const barMount = read('src/native-filter/bar-mount.js');
    assert.match(barMount, /root\.style\.setProperty\('--wbo-dropdown-shell-backdrop', shellBackdrop \|\| 'none'\);/);
    assert.match(barMount, /root\.style\.setProperty\('--wbo-dropdown-head-backdrop', suppressBackdrop \? 'none'/);
    assert.match(barMount, /root\.style\.setProperty\('--wbo-dropdown-list-backdrop', suppressBackdrop \? 'none'/);
    assert.match(barMount, /if \(backdrop && !suppressBackdrop\)/);
    assert.match(barMount, /if \(opaqueShellBase\) root\.style\.setProperty\('--wbo-dropdown-shell-opaque-base', cssRgb\(shellEffectivePaint\)\);\s*else root\.style\.removeProperty\('--wbo-dropdown-shell-opaque-base'\);/);
    assert.match(barMount, /export function opaqueShellPaint/);
    assert.match(barMount, /const shellEffectivePaint = opaqueShellPaint\(shellPaint, shellStyle\);/);
    assert.match(barMount, /root\.dataset\.wboSampledTone = luminance\(shellEffectivePaint\) < 0\.179 \? 'dark' : 'light';/);
    assert.match(barMount, /delete root\.dataset\.wboSampledTone;/);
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

test('mobile picker callback synchronizes theme classes from sampled tone when following host palette', () => {
    const src = read('src/native-filter/mobile-editor-picker.js');
    assert.match(src, /if \(getOutsideDropdownPalette\(\) === 'host' && popover\.dataset\.wboSampledTone\) \{\s*const isDark = popover\.dataset\.wboSampledTone === 'dark';\s*popover\.classList\.toggle\('wbo-theme-dark', isDark\);\s*popover\.classList\.toggle\('wbo-theme-light', !isDark\);\s*\}/);
});
