import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('fullscreen liquid shells force opaque --wbo-liquid-shell-bg / --weg-liq-shell-bg and exclude iOS blur bleed-through', () => {
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid:is\(\.wbo-touch-window:not\(\.is-resized\), \[data-wbo-full\]\)[^\{]*\{[^}]*--wbo-liquid-shell-bg:\s*var\(--wbo-liquid-canvas-base\);/);
    assert.match(css96, /\.weg-modal\.weg-ui-liquid:is\(\.wbo-touch-window:not\(\.is-resized\), \[data-wbo-full\]\)\s*\{[^}]*--wbo-liquid-shell-bg:\s*var\(--wbo-liquid-canvas-base\);/);
    // R18 Wave A retired the main-modal iOS live-blur opt-in; shell alpha replaces it.
    assert.doesNotMatch(css95, /data-wbo-ios-blur/);
    assert.match(css95, /--wbo-liquid-shell-alpha/);
    // R20 Wave B1-D completely seals the legacy data-wbo-ios-blur="on" bypass in 96-entry-groups-liquid.css as well.
    assert.doesNotMatch(css96, /data-wbo-ios-blur/);
});

test('header fullscreen/maximize ghost icons do not keep a permanent grey circle on .is-active', () => {
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');
    assert.match(css95, /button\.wbo-icon-btn:not\(\.wbo-modal-fullscreen-btn\)/);
    assert.match(css95, /button\.wbo-modal-fullscreen-btn:is\(:hover, :active, :focus-visible\)/);
    assert.doesNotMatch(css95, /\.wbo-stitch-win-max:is\([^)]*\.is-active/);
    assert.match(css96, /\.wbo-icon-btn:not\(\[data-wbo-fullscreen-btn\]\)/);
    assert.match(css96, /\.wbo-icon-btn\[data-wbo-fullscreen-btn\]:is\(:hover, :active, :focus-visible\)/);
});

test('dark-mode liquid active filter pills and chips have elevated contrast', () => {
    const css95 = read('styles/95-ui-liquid.css');
    assert.match(css95, /\.wbo-manager-modal\.wbo-ui-liquid:not\(\.wbo-theme-light\) #wbo-mgr-pills > button\.wbo-pill\.is-active\s*\{[^}]*color-mix\(in srgb, var\(--wbo-liquid-accent\) 26%, var\(--wbo-liquid-sticky-base\)\)/);
    assert.match(css95, /:is\(\.wbo-modal, \.wbo-stitch-pane-toolbox, \.wbo-stitch-tools-menu\)\.wbo-ui-liquid:not\(\.wbo-theme-light\)[\s\S]*?color-mix\(in srgb, var\(--wbo-liquid-accent\) 24%, var\(--wbo-liquid-sticky-base\)\)/);
});
