import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deriveAmbientLiquidPalette } from '../src/liquid-palettes.js';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

test('Round 7 #1 & #2: transparent overlays (zero dimming), floating/submodal liquid glass rounded corners & elevation on mobile/desktop', () => {
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');

    // No dimmed overlay scrim in either sheet
    assert.match(css95, /\.wbo-modal-overlay:is\(\.wbo-submodal-overlay:not\(\.wbo-floating-overlay\), \.wbo-prompt-overlay, \.wbo-gm-floating-overlay\)\s*\{\s*background:\s*transparent !important;/);
    assert.match(css96, /\.weg-modal\.weg-ui-liquid\.weg-theme-light \.weg-submodal-host,\s*\.weg-modal\.weg-ui-liquid:not\(\.weg-theme-light\) \.weg-submodal-host\s*\{\s*background:\s*transparent !important;/);

    // [data-tt-mobile-surface] must NOT unconditionally flatten border-radius to 0px or strip drop shadow
    assert.doesNotMatch(css95, /:is\(\.wbo-touch-window:not\(\.is-resized\), \[data-wbo-full\], \[data-tt-mobile-surface\]\)/);
    assert.doesNotMatch(css96, /:is\(\.wbo-touch-window:not\(\.is-resized\), \[data-wbo-full\], \[data-tt-mobile-surface\]\)/);

    // Floating/submodal shells retain specular inner rim + multi-layer drop shadow
    assert.match(css95, /inset 0 1\.5px 0 rgba\(255,\s*255,\s*255,\s*(?:0\.4[0-9]|0\.5[0-5]?)\)/);
    assert.match(css96, /inset 0 1\.5px 0 rgba\(255,\s*255,\s*255,\s*(?:0\.4[0-9]|0\.5[0-5]?)\)/);
});

test('Round 7 #3: custom bright yellow (#ffea00) preserves true bright yellow CTA with dark ink instead of olive-brown', () => {
    const lightYellow = deriveAmbientLiquidPalette('#ffea00', 'light', { preserveAccent: true });
    assert.equal(lightYellow.cta, '#ffea00', 'bright yellow CTA must stay #ffea00');
    assert.equal(lightYellow.ctaFg, '#111827', 'bright yellow CTA must use crisp dark ink');

    const darkYellow = deriveAmbientLiquidPalette('#ffea00', 'dark', { preserveAccent: true });
    assert.equal(darkYellow.cta, '#ffea00', 'dark mode bright yellow CTA must stay #ffea00');
    assert.equal(darkYellow.ctaFg, '#111827', 'dark mode bright yellow CTA must use crisp dark ink');

    // Panel theme callers must pass preserveAccent for custom palette
    const panelWindow = read('src/panel-window.js');
    const egTheme = read('src/entry-groups/panel-theme.js');
    assert.match(panelWindow, /preserveAccent:\s*liquidPalette === 'custom'/);
    assert.match(panelWindow, /preserveAccent:\s*theme\.liquidPalette === 'custom'/);
    assert.match(egTheme, /preserveAccent:\s*palette === 'custom'/);
});

test('Round 7 #4: fullscreen entry editors open in read-first state without auto-focusing textarea', () => {
    const fse = read('src/fullscreen-text-editor.js');
    const stitch = read('src/panel-stitch.js');
    assert.doesNotMatch(fse, /ta\.focus\s*\(/);
    assert.doesNotMatch(stitch, /fsTa\.focus\s*\(/);
});
