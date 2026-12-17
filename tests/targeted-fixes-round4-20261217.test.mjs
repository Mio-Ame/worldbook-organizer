import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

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

test('iOS/coarse no-blur guards keep GPU protections without forcing host dropdown opaque backgrounds', () => {
    const css = read('styles/82-quick-exclusions.css');
    assert.doesNotMatch(css, /var\(--wbo-dropdown-shell-opaque-base, var\(--wbo-dropdown-shell-base, var\(--wbo-bg\)\)\)/,
        'the unconditional host-dropdown opaque override from 0cb3125 must stay removed');
    for (const block of [
        css.match(/@supports \(-webkit-touch-callout: none\) \{([\s\S]*?)\n\}/)?.[1] || '',
        css.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n    \}/)?.[1] || '',
    ]) {
        assert.ok(block);
        assert.match(block, /backdrop-filter:\s*none !important;/);
        assert.match(block, /html body \.wbo-modal \*/);
        assert.match(block, /#wbo-mp-list/);
        assert.match(block, /\.wbo-mp-sec-head/);
        assert.match(block, /\.wbo-qhub-popover/);
    }
});

test('host popover font token beats the generic modal font rule', () => {
    const css = read('styles/10-base-window.css');
    assert.match(css, /\.wbo-modal\.wbo-mp-popover\[data-wbo-palette="host"\] \{\s*font-family:\s*var\(--wbo-picker-font, inherit\) !important;\s*\}/);
    assert.match(css, /\.wbo-modal,[\s\S]{0,180}font-family:\s*var\(--wbo-panel-font, inherit\) !important;/);
});

test('bar-mount only exports the opaque shell base in opaqueShellBase mode', () => {
    const barMount = read('src/native-filter/bar-mount.js');
    assert.match(barMount, /if \(opaqueShellBase\) root\.style\.setProperty\('--wbo-dropdown-shell-opaque-base', cssRgb\(shellEffectivePaint\)\);\s*else root\.style\.removeProperty\('--wbo-dropdown-shell-opaque-base'\);/);
    assert.match(barMount, /const shellEffectivePaint = shellPaint\[3\] < 1 \? composite\(shellPaint, panelColor\(shellStyle\)\) : shellPaint;/);
    assert.doesNotMatch(barMount, /export function opaqueShellPaint/);
});
