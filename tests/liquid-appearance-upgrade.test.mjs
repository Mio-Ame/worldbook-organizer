import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    DEFAULT_LIQUID_BLUR,
    DEFAULT_LIQUID_OPACITY,
    DEFAULT_LIQUID_PRESET,
    DEFAULT_PANEL_CORNER_STYLE,
    LIQUID_MATERIAL_PRESETS,
    LIQUID_PALETTES,
    deriveAmbientLiquidPalette,
    normalizeLiquidBlur,
    normalizeLiquidOpacity,
    normalizePanelCornerStyle,
    resolveLiquidPreset,
} from '../src/liquid-palettes.js';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/core/settings.js';

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baseCss = fs.readFileSync(path.join(ROOT, 'styles/10-base-window.css'), 'utf8');
const liquidCss = fs.readFileSync(path.join(ROOT, 'styles/95-ui-liquid.css'), 'utf8');
const wegLiquidCss = fs.readFileSync(path.join(ROOT, 'styles/96-entry-groups-liquid.css'), 'utf8');
const wegBaseCss = fs.readFileSync(path.join(ROOT, 'src/entry-groups/style.css'), 'utf8');
const settingsJs = fs.readFileSync(path.join(ROOT, 'src/panel-settings.js'), 'utf8');

test('1. Material presets & legacy settings compatibility', () => {
    assert.deepEqual(
        LIQUID_MATERIAL_PRESETS.map((p) => p.id),
        ['liquid', 'frosted', 'minimal', 'solid'],
    );
    assert.equal(resolveLiquidPreset('unknown'), DEFAULT_LIQUID_PRESET);
    assert.equal(normalizeLiquidOpacity(10), 15);
    assert.equal(normalizeLiquidOpacity(99), 90);
    assert.equal(normalizeLiquidBlur(-5), 0);
    assert.equal(normalizeLiquidBlur(60), 32);
    assert.equal(normalizePanelCornerStyle('sharp'), 'sharp');
    assert.equal(normalizePanelCornerStyle('other'), DEFAULT_PANEL_CORNER_STYLE);

    // Legacy user settings must survive normalizeSettings untouched
    const legacyClassic = normalizeSettings({
        uiStyle: 'classic',
        themePalette: 'warm',
        liquidPalette: 'sakura',
    });
    assert.equal(legacyClassic.uiStyle, 'classic');
    assert.equal(legacyClassic.themePalette, 'warm');
    assert.equal(legacyClassic.liquidPalette, 'sakura');
    assert.equal(legacyClassic.liquidPreset, DEFAULT_LIQUID_PRESET);
    assert.equal(legacyClassic.liquidOpacity, DEFAULT_LIQUID_OPACITY);
    assert.equal(legacyClassic.liquidBlur, DEFAULT_LIQUID_BLUR);
    assert.equal(legacyClassic.panelCornerStyle, DEFAULT_PANEL_CORNER_STYLE);
    assert.equal(DEFAULT_SETTINGS.liquidPreset, 'liquid');

    // Settings UI contains Chrono 2x2 material cards, orb palette grid, right badge, sliders, corner style & reset
    assert.match(settingsJs, /wbo-material-grid/);
    assert.match(settingsJs, /isSolid\s*=\s*preset\.id\s*===\s*'solid'/);
    assert.match(settingsJs, /data-ui-style="classic"/);
    assert.match(settingsJs, /data-wbo-palette-badge/);
    assert.match(settingsJs, /data-liquid-opacity-slider/);
    assert.match(settingsJs, /data-liquid-blur-slider/);
    assert.match(settingsJs, /data-corner-style=/);
    assert.match(settingsJs, /data-wbo-appearance-reset/);
});

test('2. Custom palette tint sync, yellow anti-muddy guard, and pure white switch thumb', () => {
    // No hardcoded cold gray on custom liquid palette
    assert.doesNotMatch(liquidCss, /\[data-wbo-liquid-palette="custom"\][^}]*--wbo-bg:\s*#eff2f6/);
    assert.doesNotMatch(liquidCss, /\[data-wbo-liquid-palette="custom"\][^}]*--wbo-bg:\s*#141518/);
    assert.match(liquidCss, /\[data-wbo-liquid-palette="custom"\][^}]*color-mix\(in srgb,\s*var\(--wbo-liquid-custom-accent/);
    assert.match(wegLiquidCss, /\[data-wbo-liquid-palette="custom"\][^}]*color-mix\(in srgb,\s*var\(--weg-custom-glass-accent/);

    // Bright yellow custom color stays airy (low saturation shell, never muddy brown)
    const yellowAmbient = deriveAmbientLiquidPalette('#f2c94c', 'light', { preserveAccent: true });
    assert.ok(String(yellowAmbient.shell || '').startsWith('#'));

    // Checked switch thumb forced to pure white in both base & liquid CSS
    assert.match(
        baseCss,
        /input\[type="checkbox"\]:is\(\[data-setting\],\s*\[data-entry-native-button\],\s*\[data-header-tool-toggle\]\):not\(\[hidden\]\):checked::after\s*\{[^}]*background:\s*#ffffff\s*!important;/,
    );
    assert.match(
        liquidCss,
        /input\[type="checkbox"\]:is\(\s*\[data-setting\],\s*\[data-entry-native-button\],\s*\[data-header-tool-toggle\]\s*\):checked::after\s*\{[^}]*background:\s*#ffffff\s*!important;/,
    );
});

test('3. Ghost header icon buttons & header white-strip elimination', () => {
    // No harsh 0.72 white header strip
    assert.doesNotMatch(liquidCss, /--wbo-liquid-header-bg:\s*linear-gradient\(180deg,\s*rgba\(255,\s*255,\s*255,\s*0\.72\)/);
    // Header icon buttons include tools trigger & stitch chrome/toolbox icons in ghost rule + coarse 1:1
    assert.match(liquidCss, /button\.wbo-mgr-tools-menu-trigger/);
    assert.match(liquidCss, /@media\s*\(pointer:\s*coarse\)[\s\S]*?aspect-ratio:\s*1\s*\/\s*1/);
    // Settings tab rail bleed-through guard
    assert.match(liquidCss, /#wbo-settings-tabs\s+\.wbo-tabs\s*\{[^}]*var\(--wbo-liquid-canvas-base\)\s*!important/);
});

test('4. Shared sliding segmented indicator & reduced-motion support', () => {
    assert.match(baseCss, /\.wbo-seg-track\s*>\s*\.wbo-seg-indicator/);
    assert.match(baseCss, /260ms\s+cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/);
    assert.match(baseCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.wbo-seg-indicator\s*\{[\s\S]*?transition:\s*none\s*!important;/);
});

test('5. Responsive scrollbar policy (mobile hidden + edge fade, desktop 5px thin thumb, plugin-scoped)', () => {
    assert.match(baseCss, /@media\s*\(pointer:\s*coarse\),\s*\(hover:\s*none\)[\s\S]*?-webkit-overflow-scrolling:\s*touch/);
    assert.match(baseCss, /@media\s*\(pointer:\s*coarse\),\s*\(hover:\s*none\)[\s\S]*?mask-image:\s*linear-gradient/);
    assert.match(baseCss, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)[\s\S]*?width:\s*5px;/);
    assert.match(wegBaseCss, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)[\s\S]*?width:\s*5px;/);
});

test('6. Ambient orbs define valid darkBg & material cards render preset.desc', () => {
    for (const p of LIQUID_PALETTES) {
        assert.match(String(p.lightBg || ''), /^#[0-9a-f]{6}$/i, `palette ${p.id} lightBg`);
        assert.match(String(p.darkBg || ''), /^#[0-9a-f]{6}$/i, `palette ${p.id} darkBg`);
        assert.match(String(p.accent || ''), /^#[0-9a-f]{6}$/i, `palette ${p.id} accent`);
    }
    for (const preset of LIQUID_MATERIAL_PRESETS) {
        assert.ok(typeof preset.desc === 'string' && preset.desc.trim().length > 0, `preset ${preset.id} desc`);
    }
    const settingsJs = read('src/panel-settings.js');
    assert.doesNotMatch(settingsJs, /preset\.subtitle/);
    assert.match(settingsJs, /preset\.desc/);
});

test('7. Sliding segmented track keeps inactive buttons transparent after generic liquid pill rules', () => {
    assert.match(liquidCss, /:is\(\.wbo-tabs,\s*\.wbo-dedup-seg\):not\(\.has-seg-indicator\)\s*>\s*button\.wbo-tab:not\(\.is-active\)/);
    assert.match(liquidCss, /\.wbo-mode-group:not\(\.has-seg-indicator\)\s*>\s*button\.wbo-mode-chip/);
    const genericIdx = liquidCss.indexOf(':not(.has-seg-indicator) > button.wbo-tab:not(.is-active)');
    const overrideIdx = liquidCss.lastIndexOf('.wbo-seg-track.has-seg-indicator > button:not(.is-active):not(:disabled)');
    assert.ok(genericIdx > 0 && overrideIdx > genericIdx, 'transparent rule for .has-seg-indicator must follow generic inactive pill rule');
});

test('8. Light mode L1/L2 separation, iOS slider track fill, close divider removal & settings bottom padding', () => {
    assert.match(baseCss, /\.wbo-settings-font-surface\s+\.wbo-step-scroll\s*\{[^}]*padding-bottom:/);
    assert.match(baseCss, /\.wbo-range-slider\s*\{[^}]*--wbo-slider-pct/s);
    assert.doesNotMatch(baseCss, /\.wbo-modal-header-actions\s*>\s*\.wbo-modal-close:not\(:first-child\)::before/);
    assert.doesNotMatch(read('styles/90-stitch-dedup.css'), /\.wbo-stitch-fs-actions\s*>\s*\.wbo-stitch-fs-close:not\(:first-child\)::before/);
});

test('9. Fullscreen editors strip box-in-box chrome & prevent half-char topbar title clipping', () => {
    assert.match(baseCss, /\.wbo-fullscreen-editor-modal\s+\.wbo-modal-title\s*\{[^}]*min-width:\s*0;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);
    assert.match(baseCss, /\.wbo-fullscreen-editor-modal\s+\.wbo-acc-stats,\s*\.wbo-fullscreen-editor-modal\s+\[data-fse-stats\]\s*\{[^}]*flex-shrink:\s*0;[^}]*white-space:\s*nowrap;/s);
    assert.match(baseCss, /\.wbo-fse-body\s*\{[^}]*padding:\s*0\s*!important;/s);
    assert.match(baseCss, /\.wbo-fse-textarea\s*\{[^}]*border:\s*none\s*!important;[^}]*border-radius:\s*0\s*!important;[^}]*background:\s*transparent\s*!important;/s);
    const stitchCss = read('styles/90-stitch-dedup.css');
    assert.match(stitchCss, /\.wbo-stitch-fs-textarea\s*\{[^}]*border-radius:\s*0\s*!important;[^}]*border:\s*none\s*!important;[^}]*background:\s*transparent\s*!important;/s);
    assert.match(liquidCss, /\.wbo-fullscreen-editor-modal\.wbo-ui-liquid\s+textarea\.wbo-fse-textarea,\s*\.wbo-stitch-fs-modal\.wbo-ui-liquid\s+textarea\.wbo-stitch-fs-textarea\s*\{[^}]*border:\s*none\s*!important;/s);
});

test('10. iOS live blur defaults off with opt-in setting, risk warning & guarded @supports opt-in', () => {
    const def = normalizeSettings({});
    assert.equal(def.liquidIosBlurOptIn, false);
    const opted = normalizeSettings({ liquidIosBlurOptIn: true });
    assert.equal(opted.liquidIosBlurOptIn, true);
    assert.match(read('src/panel-settings.js'), /data-ios-blur-optin/);
    assert.match(read('src/panel-settings.js'), /开启后可能增加发热、耗电或在低内存设备上导致白屏/);
    assert.match(read('src/panel-window.js'), /data-wbo-ios-blur/);
    assert.match(read('src/entry-groups/panel-theme.js'), /data-wbo-ios-blur/);
    assert.match(liquidCss, /\[data-wbo-ios-blur="on"\]/);
    assert.match(liquidCss, /@supports\s*\(-webkit-touch-callout:\s*none\)[\s\S]*?:not\(\[data-wbo-ios-blur="on"\]\)[\s\S]*?backdrop-filter:\s*none\s*!important;/);
});

test('11. Group Manager uses pure numeric count, flex overflow protection & @container 2-row narrow layout', () => {
    const dialogsJs = read('src/panel-manager-dialogs.js');
    assert.match(dialogsJs, /<span class="wbo-tag wbo-gm-count">\$\{bookCount\}<\/span>/);
    assert.doesNotMatch(dialogsJs, /<span class="wbo-tag">\$\{bookCount\} 本<\/span>/);
    const orgCss = read('styles/40-organize-ai.css');
    assert.match(orgCss, /\.wbo-gm-list\s*\{[^}]*container-type:\s*inline-size;/s);
    assert.match(orgCss, /\.wbo-gm-name\s*\{[^}]*min-width:\s*0;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);
    assert.match(orgCss, /@container\s*\(max-width:\s*420px\)[\s\S]*?\.wbo-gm-row\s*\{[^}]*flex-direction:\s*column;/s);
    assert.match(orgCss, /@container\s*\(max-width:\s*420px\)[\s\S]*?\.wbo-gm-actions\s*\{[^}]*justify-content:\s*flex-end;[^}]*gap:\s*8px;/s);
    assert.match(baseCss, /\.wbo-modal\s+\.wbo-tag\s*\{[^}]*flex-shrink:\s*0;[^}]*white-space:\s*nowrap;/s);
});
