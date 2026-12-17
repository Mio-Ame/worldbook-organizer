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

test('iOS/coarse no-blur guards give host popovers and Select2 dropdowns a high-specificity opaque fallback', () => {
    const css = read('styles/82-quick-exclusions.css');
    const expectedSelectors = [
        'html body .wbo-mp-popover[data-wbo-palette="host"]',
        'html body .wbo-mp-popover[data-wbo-palette="host"] #wbo-mp-list',
        'html body .wbo-mp-popover[data-wbo-palette="host"] #wbo-pop-list',
        'html body .wbo-mp-popover[data-wbo-palette="host"] .wbo-mp-sec-head',
        'html body .select2-dropdown[data-wbo-instance-role]',
        'html body .select2-dropdown[data-wbo-instance-role] .select2-results',
        'html body .select2-dropdown[data-wbo-instance-role] .wbo-dd-group-head',
    ];
    for (const block of [
        css.match(/@supports \(-webkit-touch-callout: none\) \{([\s\S]*?)\n\}/)?.[1] || '',
        css.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n    \}/)?.[1] || '',
    ]) {
        assert.ok(block);
        for (const selector of expectedSelectors) assert.ok(block.includes(selector), selector);
        assert.match(block, /background-color:\s*var\(--wbo-dropdown-shell-opaque-base, var\(--wbo-dropdown-shell-base, var\(--wbo-bg\)\)\) !important;/);
        assert.match(block, /backdrop-filter:\s*none !important;/);
        assert.match(block, /html body \.wbo-modal \*/);
        assert.match(block, /#wbo-mp-list/);
        assert.match(block, /\.wbo-mp-sec-head/);
    }
});

test('host popover font token beats the generic modal font rule', () => {
    const css = read('styles/10-base-window.css');
    assert.match(css, /\.wbo-modal\.wbo-mp-popover\[data-wbo-palette="host"\] \{\s*font-family:\s*var\(--wbo-picker-font, inherit\) !important;\s*\}/);
    assert.match(css, /\.wbo-modal,[\s\S]{0,180}font-family:\s*var\(--wbo-panel-font, inherit\) !important;/);
});

test('opaqueShellPaint composites low-alpha dark and light host surfaces against matching solid bases', () => {
    const darkOnLightTint = opaqueShellPaint([18, 18, 23, 0.18], styleWithTint('rgba(250, 248, 244, 1)'));
    assert.equal(darkOnLightTint[3], 1);
    assert.ok(darkOnLightTint[0] < 60 && darkOnLightTint[1] < 60 && darkOnLightTint[2] < 70,
        `dark translucent host should stay charcoal, got ${darkOnLightTint}`);

    const lightOnDarkTint = opaqueShellPaint([250, 248, 244, 0.25], styleWithTint('rgba(18, 18, 23, 1)'));
    assert.equal(lightOnDarkTint[3], 1);
    assert.ok(lightOnDarkTint[0] > 220 && lightOnDarkTint[1] > 220 && lightOnDarkTint[2] > 220,
        `light translucent host should stay warm light, got ${lightOnDarkTint}`);

    assert.deepEqual(opaqueShellPaint([20, 24, 30, 1], styleWithTint('rgba(250, 248, 244, 1)')), [20, 24, 30, 1]);

    const barMount = read('src/native-filter/bar-mount.js');
    assert.match(barMount, /root\.style\.setProperty\('--wbo-dropdown-shell-opaque-base', cssRgb\(shellEffectivePaint\)\);/);
    assert.match(barMount, /const shellEffectivePaint = opaqueShellPaint\(shellPaint, shellStyle\);/);
});
