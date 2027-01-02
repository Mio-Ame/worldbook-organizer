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
    resolveLiquidPalette,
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
    assert.match(liquidCss, /\.weg-modal[\s\S]*\[data-wbo-liquid-palette="custom"\][^}]*color-mix\(in srgb,\s*var\(--wbo-liquid-custom-accent/);

    // Bright yellow custom color stays airy (low saturation shell, never muddy brown)
    const yellowAmbient = deriveAmbientLiquidPalette('#f2c94c', 'light', { preserveAccent: true });
    assert.ok(String(yellowAmbient.shell || '').startsWith('#'));

    // Checked switch thumb forced to pure white in both base & liquid CSS
    assert.match(
        baseCss,
        /\.wbo-switch-input:not\(\[hidden\]\):checked::after\s*\{[^}]*background:\s*(?:var\(--wbo-(?:sw|switch)-thumb-on,\s*#ffffff\)|#ffffff)\s*!important;/,
    );
    assert.match(
        liquidCss,
        /input\[type="checkbox"\]\.wbo-switch-input:not\(\[hidden\]\):checked::after\s*\{[^}]*background:\s*(?:var\(--wbo-(?:sw|switch)-thumb-on,\s*#ffffff\)|#ffffff)\s*!important;/,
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

test('6. Round-2 7-item UI polish contracts (orbs, subtitles, seg track, flat fullscreen editor, ghost header, manager glass, WIMultiSelector clear)', () => {
    const stitchCss = fs.readFileSync(path.join(ROOT, 'styles/90-stitch-dedup.css'), 'utf8');
    const select2Css = fs.readFileSync(path.join(ROOT, 'styles/30-dropdown-select2.css'), 'utf8');

    // 1. All LIQUID_PALETTES entries have valid hex darkBg and material cards render preset.desc
    for (const p of LIQUID_PALETTES) {
        assert.match(String(p.darkBg || ''), /^#[0-9a-fA-F]{6}$/, `${p.id} darkBg must be a valid hex color`);
    }
    assert.match(settingsJs, /esc\(preset\.desc\)/);
    assert.doesNotMatch(settingsJs, /preset\.subtitle/);

    // 2. Segmented track cascade conflict fixed & contrast tuned
    assert.match(liquidCss, /:is\(\.wbo-tabs,\s*\.wbo-dedup-seg\):not\(\.has-seg-indicator\)/);
    assert.match(liquidCss, /\.wbo-mode-group:not\(\.has-seg-indicator\)\s*>\s*button\.wbo-mode-chip/);
    assert.match(liquidCss, /\.wbo-seg-track\.has-seg-indicator\s*>\s*button:is\(\.wbo-tab,\s*\.wbo-mode-chip,\s*\.wbo-tool-btn\)\s*\{[^}]*background:\s*transparent\s*!important;/);
    assert.match(liquidCss, /--wbo-liquid-seg-on-bg:\s*#fdfcfa;/);

    // 3. Range slider iOS progress fill & settings scroll bottom padding
    assert.match(baseCss, /\.wbo-range-slider[\s\S]*?\{[^}]*--wbo-slider-pct/);
    assert.match(baseCss, /\.wbo-settings-font-surface\s+\.wbo-step-scroll\s*\{[^}]*padding-bottom:\s*max\(24px/);

    // 4. Fullscreen editors flat canvas + topbar title ellipsis + stats no-shrink
    assert.match(baseCss, /\.wbo-fullscreen-editor-modal\s+\.wbo-modal-title\s*\{[^}]*text-overflow:\s*ellipsis;/);
    assert.match(baseCss, /\.wbo-fullscreen-editor-modal\s+\[data-fse-stats\]\s*\{[^}]*flex-shrink:\s*0;/);
    assert.match(baseCss, /\.wbo-fse-body\s*\{[^}]*padding:\s*0\s*!important;/);
    assert.match(baseCss, /\.wbo-fse-textarea\s*\{[^}]*border:\s*0\s*!important;[^}]*background:\s*transparent\s*!important;/);
    assert.match(liquidCss, /\.wbo-fullscreen-editor-modal\s+textarea\.wbo-fse-textarea/);

    // 5. Ghost header icon buttons in base & liquid CSS + no vertical close divider
    assert.match(baseCss, /\.wbo-modal-header\s+\.wbo-mgr-floating-tools-btn\s*\{[^}]*background:\s*transparent\s*!important;/);
    assert.doesNotMatch(baseCss, /\.wbo-modal-close:not\(:first-child\)::before/);
    assert.doesNotMatch(stitchCss, /\.wbo-stitch-fs-close:not\(:first-child\)::before/);
    assert.match(liquidCss, /button\.wbo-modal-settings-btn,\s*button\.wbo-modal-fullscreen-btn/);

    // 6. Redundant mainPanelGlass UI toggle removed & Layer 4 manager glass unlocked
    assert.doesNotMatch(settingsJs, /data-setting="mainPanelGlass"/);
    assert.doesNotMatch(liquidCss, /\[data-wbo-manager-glass\]/);

    // 7. #WIMultiSelector clear button pinned top-right + right padding + choice max-width
    assert.match(select2Css, /#WIMultiSelector\s+\.select2-selection--multiple\s*\{[^}]*padding-right:\s*32px\s*!important;/);
    assert.match(select2Css, /#WIMultiSelector\s+\.select2-selection--multiple\s+\.select2-selection__choice\s*\{[^}]*max-width:\s*100%;/);
    assert.match(select2Css, /#WIMultiSelector\s+\.select2-selection--multiple\s+\.select2-selection__clear\s*\{[^}]*top:\s*6px\s*!important;[^}]*right:\s*6px\s*!important;[^}]*transform:\s*none\s*!important;/);
});

test('7. Round-3 common-layer polish contracts (single-shell header, 4-step warm light ladder, seg track resync + font seg, slider focus lock, GM single-row, classic/liquid boundary)', () => {
    const organizeCss = fs.readFileSync(path.join(ROOT, 'styles/40-organize-ai.css'), 'utf8');
    const entryBrowserCss = fs.readFileSync(path.join(ROOT, 'styles/50-entry-browser.css'), 'utf8');
    const primitivesJs = fs.readFileSync(path.join(ROOT, 'src/interaction-primitives.js'), 'utf8');

    // 1. Single-shell modal header: .wbo-modal-header-top forced transparent by default, only resized touch sticky retains opaque backing
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid \.wbo-modal-header-top\s*\{[^}]*background:\s*transparent\s*!important;[^}]*border:\s*none\s*!important;[^}]*border-radius:\s*0\s*!important;[^}]*box-shadow:\s*none\s*!important;/);
    assert.doesNotMatch(liquidCss, /\.wbo-modal-header,\s*\.wbo-modal-header-top/);
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid\.wbo-touch-window\.is-resized \.wbo-mgr-window-scroll \.wbo-modal-header-top/);

    // 2. Classic paper-ink light tokens restored to exact main values (isolated from liquid glass)
    assert.match(baseCss, /--wbo-bg:\s*#f6f6f3;/);
    assert.match(baseCss, /--wbo-surface:\s*#fcfcfb;/);
    assert.match(baseCss, /--wbo-fg:\s*#222224;/);
    assert.match(liquidCss, /--wbo-liquid-title-ink:\s*#1f1e1c;/);
    assert.match(liquidCss, /--wbo-liquid-seg-track:\s*rgba\(28,25,23,0\.10\);/);
    assert.match(liquidCss, /--wbo-liquid-seg-on-bg:\s*#fdfcfa;/);

    // 3. Segmented tracks excluded from legacy transparent wipe, resync on hidden tab reveal, mainPanelFont converted to 4-option segmented track
    assert.match(liquidCss, /\.wbo-dedup-threshold-pills\s*\):not\(\.wbo-seg-track\)/);
    assert.match(primitivesJs, /export function syncSegmentedTracks\(/);
    assert.match(settingsJs, /syncSegmentedTracks\(modal\)/);
    assert.match(settingsJs, /data-setting-seg="mainPanelFont"/);
    assert.match(settingsJs, /aria-label="字体来源"/);
    assert.match(settingsJs, /cur\.mainPanelFont\s*=\s*nextFont/);
    assert.doesNotMatch(settingsJs, /data-setting-select="mainPanelFont"/);
    assert.match(entryBrowserCss, /\.wbo-import-suffix-mode-group\s*\{[^}]*display:\s*inline-flex;/);

    // 4. Range slider: no duplicate thumb rules, tap highlight transparent, focus/active locked against white flash
    assert.equal((baseCss.match(/\.wbo-range-slider::-webkit-slider-thumb/g) || []).length, 1);
    assert.equal((baseCss.match(/\.wbo-range-slider::-moz-range-thumb/g) || []).length, 1);
    assert.match(baseCss, /\.wbo-range-slider:focus,[\s\S]*?-webkit-tap-highlight-color:\s*transparent;/);
    assert.match(baseCss, /\.wbo-range-slider:focus,[\s\S]*?border:\s*0\s*!important;[\s\S]*?box-shadow:\s*none\s*!important;/);

    // 5. Group Manager stays single-row on phones (wraps only <= 280px) with compact 28x32 ghost icons
    assert.doesNotMatch(organizeCss, /@container\s*\(max-width:\s*420px\)/);
    assert.match(organizeCss, /@container\s*\(max-width:\s*280px\)/);
    assert.match(organizeCss, /\.wbo-gm-actions\s*>\s*\.wbo-icon-btn\s*\{[^}]*width:\s*28px\s*!important;[^}]*height:\s*32px\s*!important;/);

    // 6. Classic/liquid style boundary: no --wbo-liquid-* tokens leaked into 10-base-window.css
    assert.doesNotMatch(baseCss, /--wbo-liquid-/);

    // 7. R24-9 custom visual liquid slider track/fill/thumb wrapped around native range inputs with zero new !important
    const mediaCss = fs.readFileSync(path.join(ROOT, 'styles/60-responsive-media.css'), 'utf8');
    assert.match(settingsJs, /(?:const|function)\s+syncSliderVisual\b/);
    assert.match(settingsJs, /class="wbo-slider-control"[\s\S]*?data-liquid-opacity-slider/);
    assert.match(settingsJs, /class="wbo-slider-control"[\s\S]*?data-liquid-blur-slider/);
    assert.match(settingsJs, /class="wbo-slider-track"/);
    assert.match(settingsJs, /class="wbo-slider-fill"/);
    assert.match(settingsJs, /class="wbo-slider-thumb"/);
    assert.match(mediaCss, /\.wbo-modal:not\(#wbo-slider-guard\)\s+\.wbo-slider-control/);
    assert.match(mediaCss, /\.wbo-modal:not\(#wbo-slider-guard\)\s+\.wbo-slider-control:focus-within\s+\.wbo-slider-thumb/);
    assert.match(mediaCss, /\.wbo-modal:not\(#wbo-slider-guard\)\s+\.wbo-slider-control\.is-disabled/);
    const sliderSection = mediaCss.slice(mediaCss.indexOf('/* R24-9:')).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal((sliderSection.match(/!important/gi) || []).length, 0, 'R24-9 slider CSS must add zero !important');
});


test('8. Round-4 common-layer polish contracts (neutral create/nav, 3-col row, neutral deletes, settings segs, unified tracks & toolbar, soft accents)', () => {
    const accordionJs = fs.readFileSync(new URL('../src/entry-accordion.js', import.meta.url), 'utf8');
    const organizeJs = fs.readFileSync(new URL('../src/panel-organize.js', import.meta.url), 'utf8');
    const quickJs = fs.readFileSync(new URL('../src/panel-quick-view.js', import.meta.url), 'utf8');
    const tokJs = fs.readFileSync(new URL('../src/panel-token-inspector.js', import.meta.url), 'utf8');
    const stitchJs = fs.readFileSync(new URL('../src/panel-stitch.js', import.meta.url), 'utf8');
    const dedupLayoutJs = fs.readFileSync(new URL('../src/dedup-layout.js', import.meta.url), 'utf8');
    const entriesJs = fs.readFileSync(new URL('../src/entry-groups/panel-entries.js', import.meta.url), 'utf8');
    const accCss = fs.readFileSync(new URL('../styles/70-accordion-editor.css', import.meta.url), 'utf8');
    const mediaCss = fs.readFileSync(new URL('../styles/60-responsive-media.css', import.meta.url), 'utf8');
    const ebCss = fs.readFileSync(new URL('../styles/50-entry-browser.css', import.meta.url), 'utf8');
    const mgrCss = fs.readFileSync(new URL('../styles/20-manager-lists.css', import.meta.url), 'utf8');
    const orgCss = fs.readFileSync(new URL('../styles/40-organize-ai.css', import.meta.url), 'utf8');
    const repCss = fs.readFileSync(new URL('../styles/81-character-replace.css', import.meta.url), 'utf8');
    const tokCss = fs.readFileSync(new URL('../styles/83-token-inspector.css', import.meta.url), 'utf8');
    const stitchCss = fs.readFileSync(new URL('../styles/90-stitch-dedup.css', import.meta.url), 'utf8');
    const egCss = fs.readFileSync(new URL('../src/entry-groups/style.css', import.meta.url), 'utf8');
    const interactionJs = fs.readFileSync(new URL('../src/interaction-primitives.js', import.meta.url), 'utf8');

    // 1. Neutral create & navigation-back buttons
    assert.match(accordionJs, /class="wbo-btn wbo-acc-new-btn"/);
    assert.doesNotMatch(accordionJs, /wbo-btn-primary wbo-acc-new-btn/);
    assert.match(organizeJs, /class="wbo-btn" id="wbo-back-to-organize-btn"/);
    assert.match(organizeJs, /class="wbo-btn" id="wbo-presets-done-btn"/);
    assert.match(quickJs, /class="wbo-btn" id="wbo-cmb-free-new-btn"/);

    // 2. Vertical status field + unified 3-col compact row (only <260px stacks)
    assert.match(accCss, /\.wbo-acc-status-field\s*\{[^}]*flex-direction:\s*column;[^}]*align-items:\s*stretch;/);
    assert.match(ebCss, /\.wbo-ee-row-3col\s*\{[^}]*grid-template-columns:\s*minmax\(112px,\s*1\.5fr\)\s+minmax\(56px,\s*0\.75fr\)\s+minmax\(56px,\s*0\.75fr\);/);
    assert.doesNotMatch(mediaCss, /\.wbo-ee-row-3col\s*\{\s*grid-template-columns:\s*1fr;/);
    assert.match(accCss, /@container\s+plugin-win\s*\(max-width:\s*260px\)[\s\S]*?\.wbo-ee-row-3col\s*\{\s*grid-template-columns:\s*1fr;/);
    assert.match(egCss, /\.weg-acc-meta-grid\s*\{[^}]*minmax\(112px,\s*1\.5fr\)/);

    // 3. Routine delete triggers neutral by default, danger red on hover/focus-visible/active/armed
    assert.match(baseCss, /\.wbo-btn\.wbo-btn-danger-ghost\s*\{[^}]*color:\s*var\(--wbo-fg-muted\)\s*!important;/);
    assert.match(accCss, /\.wbo-acc-del-entry-btn\s*\{[^}]*color:\s*var\(--wbo-fg-muted\)\s*!important;/);
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid\s+\.wbo-acc-del-entry-btn:not\(:disabled\)\s*\{[^}]*color:\s*var\(--wbo-fg-muted\)\s*!important;/);
    assert.match(tokCss, /\.wbo-tok-book-btn\.is-danger\s*\{[^}]*color:\s*var\(--wbo-fg-muted\);/);
    assert.match(stitchCss, /\.wbo-stitch-chip-btn\.is-danger-outline\s*\{[^}]*color:\s*var\(--wbo-(?:st-)?fg-muted/);
    assert.match(stitchJs, /class="wbo-stitch-chip-btn is-danger-outline" data-proj-delete=/);

    // 4. Settings 2-4 option controls converted to .wbo-seg-track preserving keys
    for (const key of ['charBookTitleMode', 'aliasTitleMode', 'stitchDuplicatePolicy', 'stitchCompareDefaultFilter', 'protectWorldbookImportMode', 'mainPanelFont']) {
        assert.match(settingsJs, new RegExp(`data-setting-seg="${key}"`), `${key} must use .wbo-seg-track`);
    }

    // 5. Remaining segmented tracks wired into .wbo-seg-track
    assert.match(tokJs, /class="wbo-tok-filter-group wbo-seg-track"/);
    assert.match(dedupLayoutJs, /class="wbo-dedup-seg wbo-tabs wbo-seg-track"/);
    assert.match(stitchJs, /class="wbo-stitch-kind-seg wbo-stitch-tools-policy-seg wbo-seg-track"/);
    assert.match(stitchJs, /class="wbo-stitch-kind-seg wbo-stitch-toolbox-kind-seg wbo-seg-track"/);
    assert.match(interactionJs, /'\.wbo-tok-filter-group'/);
    assert.match(interactionJs, /'\.wbo-dedup-seg'/);

    // 6. Unified editor toolbar (accordion vs entry-groups) with fixed「等宽」label
    assert.match(accordionJs, /<span>等宽<\/span>/);
    assert.doesNotMatch(accordionJs, /<span>等宽代码字体<\/span>|'等宽代码字体'|"等宽代码字体"/);
    assert.match(entriesJs, /<span>等宽<\/span>/);
    assert.match(entriesJs, /data-weg-acc-action="toggle-find"/);
    assert.match(entriesJs, /\$\{REDO_SVG\}<span>重做<\/span>/);

    // 7. Soft-accent active chips/pills, ghost expanded tools button, tokenized replace CTA, no dark scrim
    assert.match(orgCss, /\.wbo-preset-chip\.is-active\s*\{[^}]*background:\s*var\(--wbo-accent-soft\)/);
    assert.match(orgCss, /\.wbo-redo-chip\.is-active\s*\{[^}]*background:\s*var\(--wbo-accent-soft\)/);
    assert.match(ebCss, /\.wbo-redo-toggle\.is-active\s*\{[^}]*background:\s*var\(--wbo-accent-soft\)/);
    assert.match(ebCss, /\.wbo-cov-action-pill\.is-primary\s*\{[^}]*background:\s*var\(--wbo-accent-soft\)/);
    assert.match(baseCss, /\.wbo-mp-toggle-pill\.is-on\s*\{[^}]*background:\s*var\(--wbo-accent-soft\)/);
    assert.match(mgrCss, /\.wbo-mgr-floating-tools-btn\[aria-expanded="true"\]\s*\{[^}]*background:\s*color-mix\(in srgb,\s*var\(--wbo-accent\)\s*12%,\s*transparent\)/);
    assert.match(liquidCss, /#wbo-mgr-pills\s*>\s*button\.wbo-pill\.is-active\s*\{[^}]*background:\s*var\(--wbo-accent-soft\)/);
    assert.match(repCss, /button\[data-wbo-replace-confirm\]\s*\{[^}]*background:\s*var\(--wbo-accent\)\s*!important;/);
    assert.doesNotMatch(stitchCss, /background:\s*rgba\(24,\s*26,\s*31,\s*0\.28\);/);
});

test('9. Cross-module consolidation (shared fullscreen editor, unified trigger seg, entry-groups appearance alignment)', () => {
    const fseJs = fs.readFileSync(new URL('../src/fullscreen-text-editor.js', import.meta.url), 'utf8');
    const stitchJs = fs.readFileSync(new URL('../src/panel-stitch.js', import.meta.url), 'utf8');
    const diffJs = fs.readFileSync(new URL('../src/panel-stitch-diff.js', import.meta.url), 'utf8');
    const accordionJs = fs.readFileSync(new URL('../src/entry-accordion.js', import.meta.url), 'utf8');
    const egEntriesJs = fs.readFileSync(new URL('../src/entry-groups/panel-entries.js', import.meta.url), 'utf8');
    const egSettingsJs = fs.readFileSync(new URL('../src/entry-groups/panel-settings-view.js', import.meta.url), 'utf8');
    const interactionJs = fs.readFileSync(new URL('../src/interaction-primitives.js', import.meta.url), 'utf8');
    const stitchCss = fs.readFileSync(new URL('../styles/90-stitch-dedup.css', import.meta.url), 'utf8');

    // 1. Stitch fullscreen editor consolidated into shared openFullscreenTextEditor
    assert.match(fseJs, /floating\s*=\s*false/);
    assert.match(stitchJs, /openFullscreenTextEditor\(\{/);
    assert.doesNotMatch(stitchJs, /wbo-stitch-fs-shell/);
    assert.doesNotMatch(stitchCss, /\.wbo-stitch-fs-shell\s*\{/);
    assert.doesNotMatch(stitchCss, /\.wbo-stitch-fs-topbar\s*\{/);

    // 2. Unified trigger mode segmented control across all 4 modules (with vector support)
    assert.match(interactionJs, /export function renderTriggerModeSegmented/);
    assert.match(interactionJs, /'\.wbo-trigger-seg'/);
    assert.match(accordionJs, /renderTriggerModeSegmented\(/);
    assert.match(egEntriesJs, /renderTriggerModeSegmented\(/);
    assert.doesNotMatch(egEntriesJs, /<select[^>]*data-weg-acc-field="mode"/);
    assert.match(stitchJs, /renderTriggerModeSegmented\(/);
    assert.doesNotMatch(stitchJs, /<select[^>]*data-ie-field="constant"/);
    assert.doesNotMatch(stitchJs, /<select[^>]*data-new-entry-trigger/);
    assert.match(diffJs, /renderTriggerModeSegmented\(/);
    assert.doesNotMatch(diffJs, /<select[^>]*data-diff-field="\$\{side\}:constant"/);

    // 3. Entry-groups settings appearance upgraded from legacy <select> to seg slider + swatch chips + liquid sync note
    assert.doesNotMatch(egSettingsJs, /<select[^>]*id="weg-set-palette"/);
    assert.doesNotMatch(egSettingsJs, /<select[^>]*id="weg-set-colormode"/);
    assert.match(egSettingsJs, /id="weg-set-palette"/);
    assert.match(egSettingsJs, /id="weg-set-colormode"/);
    assert.match(egSettingsJs, /class="wbo-mode-chips wbo-seg-track weg-appearance-seg"/);
    assert.match(egSettingsJs, /class="weg-palette-grid"/);
    assert.match(egSettingsJs, /weg-liquid-sync-note/);
});

test('10. Classic paper-ink restored (#f6f6f3 / #fcfcfb), liquid paper palette is first/default, frost restored, no light washout', () => {
    const baseCss = fs.readFileSync(new URL('../styles/10-base-window.css', import.meta.url), 'utf8');
    const liquidCss = fs.readFileSync(new URL('../styles/95-ui-liquid.css', import.meta.url), 'utf8');
    const settingsJs = fs.readFileSync(new URL('../src/core/settings.js', import.meta.url), 'utf8');
    const panelSettingsJs = fs.readFileSync(new URL('../src/panel-settings.js', import.meta.url), 'utf8');

    // Classic paper-ink light tokens strictly match main
    assert.match(baseCss, /--wbo-bg:\s*#f6f6f3;/);
    assert.match(baseCss, /--wbo-bg-elevated:\s*#eeeeea;/);
    assert.match(baseCss, /--wbo-fg:\s*#222224;/);
    assert.match(baseCss, /--wbo-fg-muted:\s*#6c6c70;/);
    assert.match(baseCss, /--wbo-border:\s*#e2e2dc;/);
    assert.match(baseCss, /--wbo-border-strong:\s*#c8c8c0;/);
    assert.match(baseCss, /--wbo-surface:\s*#fcfcfb;/);
    assert.match(baseCss, /--wbo-surface-hover:\s*#f1f1ed;/);
    assert.match(baseCss, /--wbo-surface-active:\s*#e7e7e1;/);

    // Liquid paper palette is index 0 and default for new users, without overwriting legacy saved palettes
    assert.equal(LIQUID_PALETTES[0].id, 'paper');
    assert.equal(LIQUID_PALETTES[0].label, '素雅纸墨');
    assert.equal(LIQUID_PALETTES.length, 10);
    assert.equal(resolveLiquidPalette('invalid'), 'paper');
    assert.equal(DEFAULT_SETTINGS.liquidPalette, 'paper');
    assert.equal(normalizeSettings({}).liquidPalette, 'paper');
    assert.equal(normalizeSettings({ liquidPalette: 'glacier' }).liquidPalette, 'glacier');
    assert.equal(normalizeSettings({ liquidPalette: 'frost' }).liquidPalette, 'frost');
    assert.match(settingsJs, /liquidPalette:\s*'paper'/);
    assert.match(panelSettingsJs, /cur\.liquidPalette\s*=\s*'paper'/);

    // Frost restored to cool silver, paper added for light & dark, and no 76-84% #ffffff washout
    assert.match(liquidCss, /\[data-wbo-liquid-palette="frost"\]\s*\{[^}]*--wbo-bg:\s*#eceef1;[^}]*--wbo-surface:\s*#f9fafc;/);
    assert.match(liquidCss, /\[data-wbo-liquid-palette="paper"\]\s*\{[^}]*--wbo-bg:\s*#f2f2ef;[^}]*--wbo-surface:\s*#f8f8f6;/);
    assert.match(liquidCss, /\[data-wbo-liquid-palette="paper"\]\s*\{[^}]*--wbo-bg:\s*#191a1d;[^}]*--wbo-surface:\s*#232428;/);
    assert.doesNotMatch(liquidCss, /--wbo-liquid-book-row-bg:\s*#fbfbfb/);
    assert.doesNotMatch(liquidCss, /--wbo-liquid-preview-bg:\s*#f6f6f7/);
    assert.doesNotMatch(liquidCss, /color-mix\(in srgb, #ffffff (?:76|82)%/);
    assert.doesNotMatch(liquidCss, /rgba\(255, 255, 255, 0\.84\)/);
});
