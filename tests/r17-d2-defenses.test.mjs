import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/core/settings.js';

const read = (rel) => fs.readFileSync(path.resolve(rel), 'utf8');

test('R17 D-2: default mainPanelFont is system and explicit descendant font/placeholder guards replace :where()', () => {
    assert.equal(DEFAULT_SETTINGS.mainPanelFont, 'system');
    assert.equal(normalizeSettings(null).mainPanelFont, 'system');

    const baseCss = read('styles/10-base-window.css');
    const dedupCss = read('styles/90-stitch-dedup.css');
    const wegCss = read('src/entry-groups/style.css');

    assert.doesNotMatch(baseCss, /\.wbo-modal\s+:where\(button,\s*input,\s*select,\s*textarea\)/);
    assert.match(baseCss, /\.wbo-modal:not\(\.wbo-mp-popover\):not\(\.wbo-qhub-popover\)\s+button,[\s\S]*?font-family:\s*var\(--wbo-panel-font,\s*inherit\)\s*!important;/);
    assert.match(baseCss, /\.wbo-modal:not\(\.wbo-mp-popover\):not\(\.wbo-qhub-popover\)\s+input::placeholder[\s\S]*?color:\s*var\(--wbo-fg-muted\)\s*!important;[\s\S]*?text-shadow:\s*none\s*!important;/);

    assert.doesNotMatch(dedupCss, /\.wbo-stitch-portal-popover\s+:where\(button,\s*input,\s*select,\s*textarea\)/);
    assert.match(dedupCss, /\.wbo-stitch-portal-popover\s+button,[\s\S]*?font-family:\s*var\(--wbo-panel-font,\s*inherit\)\s*!important;/);

    assert.match(wegCss, /\.weg-modal\s+button,[\s\S]*?font-family:\s*var\(--wbo-panel-font,\s*inherit\)\s*!important;/);
    assert.match(wegCss, /\.weg-modal\s+input::placeholder[\s\S]*?color:\s*var\(--weg-fg-muted\)\s*!important;/);
});

test('R17 D-2: checkbox/radio box-model, range slider anti-glow, icon alignment, and back button guards', () => {
    const baseCss = read('styles/10-base-window.css');
    const wegCss = read('src/entry-groups/style.css');

    assert.match(baseCss, /\.wbo-i\s*\{[\s\S]*?display:\s*inline-block;[\s\S]*?vertical-align:\s*-0\.15em;/);
    assert.match(baseCss, /\.wbo-mobile-editor-trigger\s*\{[\s\S]*?margin:\s*0\s*!important;/);
    assert.match(baseCss, /\.wbo-mobile-trigger-text\s*\{[\s\S]*?max-height:\s*100%\s*!important;[\s\S]*?font-family:\s*inherit\s*!important;/);
    assert.match(baseCss, /\.wbo-modal\s+input\[type="checkbox"\][\s\S]*?max-width:\s*17px\s*!important;[\s\S]*?max-height:\s*17px\s*!important;/);
    assert.match(baseCss, /\.wbo-modal\s+input\[type="radio"\][\s\S]*?max-width:\s*16px\s*!important;[\s\S]*?max-height:\s*16px\s*!important;/);
    assert.match(baseCss, /\.wbo-range-slider[\s\S]*?filter:\s*none\s*!important;[\s\S]*?text-shadow:\s*none\s*!important;/);
    assert.match(baseCss, /\.wbo-ext-manage-head\s+\[data-ext-action="back"\]\s*\{[\s\S]*?display:\s*inline-flex\s*!important;[\s\S]*?width:\s*36px\s*!important;/);

    assert.match(wegCss, /\.weg-modal\s+input\[type="checkbox"\]:not\(\[hidden\]\)\s*\{[\s\S]*?max-width:\s*17px\s*!important;[\s\S]*?box-sizing:\s*border-box\s*!important;/);
    assert.match(wegCss, /\.weg-modal\s+input\[type="radio"\]:not\(\[hidden\]\)\s*\{[\s\S]*?width:\s*16px\s*!important;[\s\S]*?max-height:\s*16px\s*!important;/);
    assert.match(wegCss, /\.weg-btn-primary#weg-btn-new-group\s*\{[\s\S]*?border-color:\s*var\(--weg-border-strong\);/);
});

test('R17 D-2: cardized legends/details, quick-hub opaque backing, and pill expand outline token', () => {
    const listsCss = read('styles/20-manager-lists.css');
    const qhubCss = read('styles/80-quick-hub-picker.css');
    const exclCss = read('styles/82-quick-exclusions.css');
    const replaceCss = read('styles/81-character-replace.css');
    const dedupCss = read('styles/90-stitch-dedup.css');
    const wegCss = read('src/entry-groups/style.css');

    assert.match(listsCss, /\.wbo-bind-help\s*\{[\s\S]*?grid-column:\s*1\s*\/\s*-1;[\s\S]*?border-radius:\s*8px;/);
    assert.match(listsCss, /\.wbo-bind-card\s+img\s*\{[\s\S]*?object-fit:\s*cover\s*!important;[\s\S]*?object-position:\s*center\s+center\s*!important;/);
    assert.match(listsCss, /\.wbo-bind-options\s*>\s*legend\s*\{[\s\S]*?float:\s*left;[\s\S]*?width:\s*100%;/);
    assert.match(listsCss, /\.wbo-pill-expand-btn[\s\S]*?border:\s*1px\s+solid\s+var\(--wbo-mp-pill-outline-color,\s*var\(--wbo-border-strong\)\)\s*!important;/);

    assert.match(qhubCss, /\.wbo-qhub-popover\[data-wbo-palette="host"\]\.wbo-theme-light\s*\{[^}]*--wbo-bg:\s*var\(--wbo-dropdown-shell-base,\s*var\(--wbo-dropdown-base,\s*#faf8f4\)\);/s);
    assert.doesNotMatch(qhubCss, /\.wbo-qhub-popover\[data-wbo-palette="host"\]\.wbo-theme-light\s*\{[^}]*border-color:\s*color-mix\(in srgb,\s*var\(--wbo-fg\)\s*22%/s);
    assert.match(exclCss, /\.wbo-qhub-popover\.is-exclusion-view\[data-wbo-palette="host"\]\s*\{[^}]*background-color:\s*var\(--wbo-dropdown-shell-base,\s*var\(--wbo-dropdown-base,\s*#f5f3ef\)\)\s*!important;/s);
    assert.doesNotMatch(exclCss, /\.wbo-qhub-popover\.is-exclusion-view\[data-wbo-palette="host"\]\s*\{[^}]*border-color:\s*color-mix\(in srgb,\s*var\(--wbo-fg\)\s*22%/s);
    assert.match(exclCss, /\.wbo-qhub-popover\[data-wbo-palette="host"\]\[data-wbo-qhub-opaque-fallback="1"\]\s*\{[^}]*--wbo-dropdown-shell-opaque-base/s);
    assert.match(replaceCss, /\.wbo-replace-confirm-choices\s*>\s*legend\s*\{[\s\S]*?float:\s*left;[\s\S]*?width:\s*100%;/);
    assert.match(dedupCss, /\.wbo-dedup-delete-plan\s+legend\s*\{[\s\S]*?float:\s*left;[\s\S]*?width:\s*100%;/);
    assert.match(wegCss, /\.weg-preset-result\s+details\s*\{[\s\S]*?border-radius:\s*8px;/);
    assert.match(wegCss, /\.weg-detect-status\s*\{[\s\S]*?border-radius:\s*8px;/);
});
