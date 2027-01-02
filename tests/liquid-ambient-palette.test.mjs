import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    applyAmbientLiquidVars,
    clearAmbientLiquidVars,
    deriveAmbientLiquidPalette,
    EXTRA_CLASSIC_PALETTES,
    getLiquidPaletteSeed,
    LIQUID_PALETTES,
    rgbToHsl,
} from '../src/liquid-palettes.js';
import { DEFAULT_SETTINGS } from '../src/core/settings.js';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

function hexToRgb(hex) {
    const clean = hex.replace('#', '');
    return [
        parseInt(clean.slice(0, 2), 16),
        parseInt(clean.slice(2, 4), 16),
        parseInt(clean.slice(4, 6), 16),
    ];
}

function hexLum(hex) {
    const ch = hexToRgb(hex).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrastRatio(a, b) {
    const l1 = hexLum(a);
    const l2 = hexLum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function extractHslaHue(str) {
    const m = String(str).match(/hsla\(\s*(\d+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)\s*\)/i);
    return m ? { h: Number(m[1]), s: Number(m[2]), l: Number(m[3]), a: Number(m[4]) } : null;
}

test('Single-hue ambient derivation: sakura + cherry pink (#f29cb8) + hazy blue (#6c8fb8) + frost in light & dark modes', () => {
    const cases = [
        { name: 'sakura', ...getLiquidPaletteSeed('sakura') },
        { name: 'custom-cherry-pink', ...getLiquidPaletteSeed('custom', '#f29cb8') },
        { name: 'custom-hazy-blue', ...getLiquidPaletteSeed('custom', '#6c8fb8') },
        { name: 'frost', ...getLiquidPaletteSeed('frost') },
    ];

    for (const c of cases) {
        // --- Light mode ---
        const light = deriveAmbientLiquidPalette(c.seed, 'light', { neutral: c.neutral });
        if (c.neutral) {
            assert.equal(light.shellS, 0, `${c.name} light neutral shell S must be 0`);
            assert.equal(light.shellL, 96, `${c.name} light neutral shell L must be 96`);
        } else {
            assert.ok(light.shellS >= 11 && light.shellS <= 18, `${c.name} light shellS=${light.shellS} in [11,18]`);
            assert.ok(light.shellL >= 94 && light.shellL <= 95.5, `${c.name} light shellL=${light.shellL} in [94,95.5]`);
            // Hue unity across hairline, cardBorder, btnBg, segTrack
            const hl = extractHslaHue(light.hairline);
            const cb = extractHslaHue(light.cardBorder);
            assert.ok(hl && cb, `${c.name} light hairlines must be hsla`);
            assert.equal(hl.h, light.hue, `${c.name} light hairline hue matches seed hue`);
            assert.equal(cb.h, light.hue, `${c.name} light cardBorder hue matches seed hue`);
            assert.ok(cb.a >= 0.095 && cb.a <= 0.11, `${c.name} light cardBorder alpha=${cb.a} in [0.095,0.11]`);
        }
        // Light tile is brighter than shell and not harsh #ffffff
        const [, , tileL] = rgbToHsl(hexToRgb(light.tile));
        assert.ok(tileL > light.shellL && tileL < 99.5, `${c.name} light tileL=${tileL.toFixed(1)} brighter than shellL=${light.shellL}`);
        assert.notEqual(light.tile.toLowerCase(), '#ffffff', `${c.name} light tile avoids harsh #ffffff`);
        // WCAG >= 4.5 for light accentInk on tile and light CTA
        assert.ok(contrastRatio(light.accentInk, light.tile) >= 4.5, `${c.name} light accentInk ${light.accentInk} on ${light.tile} >= 4.5`);
        assert.ok(contrastRatio(light.cta, light.ctaFg) >= 4.5, `${c.name} light CTA ${light.cta}/${light.ctaFg} >= 4.5`);

        // --- Dark mode ---
        const dark = deriveAmbientLiquidPalette(c.seed, 'dark', { neutral: c.neutral });
        assert.ok(dark.shellL >= 8 && dark.shellL <= 9, `${c.name} dark shellL=${dark.shellL} in [8,9]`);
        if (c.neutral) {
            assert.equal(dark.shellS, 0, `${c.name} dark neutral shellS=0`);
            assert.equal(dark.cardBorder, 'rgba(255, 255, 255, 0.10)', `${c.name} dark neutral cardBorder=rgba(255,255,255,0.10)`);
        } else {
            assert.ok(dark.shellS >= 6 && dark.shellS <= 14, `${c.name} dark shellS=${dark.shellS} in [6,14]`);
            const cb = extractHslaHue(dark.cardBorder);
            assert.ok(cb && cb.h === dark.hue && cb.a >= 0.14 && cb.a <= 0.18, `${c.name} dark cardBorder same-hue alpha in [0.14,0.18]`);
        }
        // Dark tile & button: translucent L=88% alpha in [0.07,0.09], no white top-gradient
        const tileHsla = extractHslaHue(dark.tile);
        assert.ok(tileHsla && tileHsla.l === 88 && tileHsla.a >= 0.07 && tileHsla.a <= 0.09, `${c.name} dark tile hsla(h,s,88%,0.07-0.09)`);
        assert.ok(!/linear-gradient/i.test(dark.btnBg), `${c.name} dark btnBg has no plastic top-gradient`);
        assert.equal(dark.rimTop, 'rgba(255, 255, 255, 0.12)', `${c.name} dark rimTop subtle 0.12`);
        // WCAG >= 4.5 for dark accentInk on tileSolid and dark CTA
        assert.ok(contrastRatio(dark.accentInk, dark.tileSolid) >= 4.5, `${c.name} dark accentInk ${dark.accentInk} on ${dark.tileSolid} >= 4.5`);
        assert.ok(contrastRatio(dark.cta, dark.ctaFg) >= 4.5, `${c.name} dark CTA ${dark.cta}/${dark.ctaFg} >= 4.5`);
    }
});

test('applyAmbientLiquidVars and clearAmbientLiquidVars maintain classic zero-pollution', () => {
    const map = new Map();
    const fakeEl = {
        style: {
            setProperty: (k, v) => map.set(k, v),
            removeProperty: (k) => map.delete(k),
        },
    };
    const tokens = deriveAmbientLiquidPalette('#f29cb8', 'light');
    applyAmbientLiquidVars(fakeEl, tokens, 'wbo');
    assert.ok(map.get('--wbo-liquid-card-bg') === tokens.tile);
    assert.ok(map.get('--wbo-liquid-stitch-indicator') === tokens.stitchIndicator);
    clearAmbientLiquidVars(fakeEl, 'wbo');
    assert.equal(map.size, 0, 'all WBO ambient inline vars removed on classic switch');

    applyAmbientLiquidVars(fakeEl, tokens, 'weg');
    assert.equal(map.get('--weg-surface'), tokens.tileSolid);
    assert.equal(map.has('--weg-liq-card-bg'), false, 'deprecated --weg-liq-* tokens are no longer emitted');
    clearAmbientLiquidVars(fakeEl, 'weg');
    assert.equal(map.size, 0, 'all WEG ambient inline vars removed on classic switch');
});

test('CSS hard constraints: no-blur 98% opacity, pinned dark amber cap, stitch harmony, 4 opaque sticky headers', () => {
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');

    // Main manager panel directly follows material preset (no redundant [data-wbo-manager-glass] gate); touch/no-blur/iOS keep 0.98
    assert.doesNotMatch(css95, /\.wbo-modal\.wbo-ui-liquid\.wbo-manager-modal:not\(\[data-wbo-manager-glass\]\)/);
    assert.match(css95, /@supports \(-webkit-touch-callout: none\)[\s\S]*backdrop-filter:\s*none !important;/);
    assert.match(css96, /@supports \(-webkit-touch-callout: none\)[\s\S]*--wbo-liquid-shell-bg:\s*color-mix\(in srgb, var\(--wbo-liquid-canvas-base\) 98%, transparent\)/);
    assert.match(css95, /@supports \(-webkit-touch-callout: none\)[\s\S]*--wbo-liquid-shell-bg:\s*color-mix\(in srgb, var\(--wbo-liquid-canvas-base\) 98%, transparent\)/);

    // Apple Scheme B dark mode: pinned & custom groups use 0% header tint + neutral border + left 3x14px accent bar
    assert.match(css95, /\[data-group-id="__pinned__"\] \.wbo-group-header\s*\{[^}]*--wbo-group-accent:\s*#e5a93c;[^}]*--wbo-liquid-sticky-tint:\s*0%;/s);

    // Stitch list tray & harmonized pane top indicator
    assert.match(css95, /--wbo-st-tray:\s*var\(--wbo-liquid-tile-soft\);/);
    assert.match(css95, /\.wbo-stitch-pane > \.wbo-stitch-pane-head[\s\S]*border-top:\s*2px solid var\(--wbo-liquid-stitch-indicator/);
    assert.match(css95, /\.wbo-stitch-pane\.is-drop-target[\s\S]*box-shadow:\s*inset 0 0 0 2px var\(--wbo-liquid-accent\)/);

    // All 4 sticky headers keep 100% opaque solid backing
    assert.match(css95, /:is\(\.wbo-group-header, \.wbo-stitch-group-head-bar, \.wbo-es-book-head\)[\s\S]*background:\s*linear-gradient\(var\(--wbo-liquid-sticky-wash\), var\(--wbo-liquid-sticky-wash\)\) var\(--wbo-liquid-neutral\) !important;/);
    assert.match(css96, /\.weg-group-header[\s\S]*background:\s*linear-gradient\(var\(--wbo-liquid-sticky-wash\), var\(--wbo-liquid-sticky-wash\)\) var\(--wbo-liquid-neutral\) !important;/);

    // Zero overflow: hidden on .wbo-group / .weg-group-card
    assert.doesNotMatch(css95, /\.wbo-group\s*\{[^}]*overflow:\s*hidden/);
    assert.doesNotMatch(css96, /\.weg-group-card\s*\{[^}]*overflow:\s*hidden/);

    // R24-2: Unified liquid glass Toast & Undo Banner stay inside @supports with iOS fallback
    assert.match(css95, /:is\(\.wbo-chrono-toast,\s*\.wbo-undo-banner\)\.wbo-theme-scope\.wbo-ui-liquid/);
    assert.match(css95, /@supports \(-webkit-touch-callout: none\)[\s\S]*?:is\(\.wbo-chrono-toast,\s*\.wbo-undo-banner\)\.wbo-theme-scope\.wbo-ui-liquid[\s\S]*?backdrop-filter:\s*none !important;/);
});

test('R24-3: warm-ink palette updates to 朱砂绛红 (#831100 light / #d95341 dark) preserving ID, order, default, and WCAG contrast', () => {
    const idx = LIQUID_PALETTES.findIndex((p) => p.id === 'warm-ink');
    assert.equal(idx, 7, 'warm-ink must keep its original list position');
    assert.equal(DEFAULT_SETTINGS.liquidPalette, 'paper', 'default palette remains paper');
    assert.equal(LIQUID_PALETTES[idx].label, '朱砂绛红');
    assert.equal(LIQUID_PALETTES[idx].accent, '#831100');
    assert.equal(LIQUID_PALETTES[idx].darkAccent, '#d95341');

    const classicWarmInk = EXTRA_CLASSIC_PALETTES.find((p) => p.id === 'warm-ink');
    assert.ok(classicWarmInk);
    assert.equal(classicWarmInk.label, '朱砂绛红');
    assert.equal(classicWarmInk.accent, '#831100');

    const seed = getLiquidPaletteSeed('warm-ink');
    assert.equal(seed.seed, '#831100');
    assert.equal(seed.darkSeed, '#d95341');
    assert.equal(seed.neutral, false);

    const light = deriveAmbientLiquidPalette(seed.seed, 'light', { neutral: seed.neutral, darkSeed: seed.darkSeed });
    assert.equal(light.cta, '#831100');
    assert.ok(contrastRatio(light.accentInk, light.tile) >= 4.5, `light accentInk ${light.accentInk} on ${light.tile}`);
    assert.ok(contrastRatio(light.cta, light.ctaFg) >= 4.5, `light CTA ${light.cta}/${light.ctaFg}`);

    const dark = deriveAmbientLiquidPalette(seed.seed, 'dark', { neutral: seed.neutral, darkSeed: seed.darkSeed });
    assert.equal(dark.cta, '#d95341');
    assert.ok(contrastRatio(dark.accentInk, dark.tileSolid) >= 4.5, `dark accentInk ${dark.accentInk} on ${dark.tileSolid}`);
    assert.ok(contrastRatio(dark.cta, dark.ctaFg) >= 4.5, `dark CTA ${dark.cta}/${dark.ctaFg}`);
});
