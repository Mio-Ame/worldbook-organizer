import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('R17 D-3: zero-DOM batch mode pseudo-checkboxes & shortcut hiding (Demands 14/15)', () => {
    const listsCss = read('styles/20-manager-lists.css');
    const wegCss = read('src/entry-groups/style.css');
    const baseCss = read('styles/10-base-window.css');

    assert.match(listsCss, /\.is-batch-mode\s+\.wbo-book-row::before\s*\{[\s\S]*?border-radius:\s*5px;/);
    assert.match(listsCss, /\.is-batch-mode\s+\.wbo-book-row\.is-batch-selected::before\s*\{[\s\S]*?stroke='%23f6f4ef'[\s\S]*?stroke-linecap='round'/);
    assert.match(listsCss, /\.is-batch-mode\s+\.wbo-book-shortcut\s*\{\s*display:\s*none\s*!important;\s*\}/);

    assert.match(wegCss, /\.is-batch-mode\s+\.weg-entry-row::before\s*\{[\s\S]*?border-radius:\s*5px;/);
    assert.match(wegCss, /\.is-batch-mode\s+\.weg-entry-row\.is-batch-selected::before\s*\{[\s\S]*?stroke='%23f6f4ef'[\s\S]*?stroke-linecap='round'/);

    assert.match(baseCss, /background-color:\s*var\(--wbo-check-ink,\s*#f6f4ef\)\s*!important;/);
    assert.match(wegCss, /background-color:\s*var\(--wbo-check-ink,\s*#f6f4ef\);/);
});

test('R17 D-3: paper palette decouples switch & checkbox fill from pure black (Demand 12)', () => {
    const liquidCss = read('styles/95-ui-liquid.css');
    const wegLiquidCss = read('styles/96-entry-groups-liquid.css');

    assert.match(
        liquidCss,
        /\.wbo-ui-liquid\.wbo-theme-light\[data-wbo-liquid-palette="paper"\]\s*\{[\s\S]*?--wbo-liquid-track-on:\s*#6b6963;[\s\S]*?--wbo-track-on:\s*#6b6963;[\s\S]*?--wbo-check-on:\s*#6b6963;/
    );
    assert.match(
        liquidCss,
        /--wbo-sw-track-on:\s*var\(--wbo-liquid-track-on,\s*var\(--wbo-liquid-accent\)\);/
    );
    assert.match(
        wegLiquidCss,
        /\.weg-ui-liquid\.weg-theme-light\[data-wbo-liquid-palette="paper"\]\s*\{[\s\S]*?--weg-track-on:\s*#6b6963;[\s\S]*?--weg-check-on:\s*#6b6963;/
    );
    assert.match(
        wegLiquidCss,
        /\.weg-modal\.weg-ui-liquid\s+\.weg-switch\.is-on\s*\{[\s\S]*?background:\s*var\(--wbo-sw-track-on,\s*var\(--weg-track-on,\s*var\(--weg-liq-accent\)\)\)\s*!important;/
    );
});

test('R17 D-3: dark liquid glass anti-glare borders & no double bright top line (Demand 34)', () => {
    const liquidCss = read('styles/95-ui-liquid.css');
    const wegLiquidCss = read('styles/96-entry-groups-liquid.css');

    assert.match(liquidCss, /--wbo-liquid-card-border:\s*rgba\(255,255,255,0\.07\);/);
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid:not\(\.wbo-theme-light\)\s+\.wbo-group-header\s*\{\s*box-shadow:\s*none\s*!important;\s*\}/);
    assert.doesNotMatch(liquidCss, /\[data-wbo-liquid-preset="liquid"\]\s*\{[\s\S]*?--wbo-liquid-card-shadow:\s*inset 0 1px 0 rgba\(255,\s*255,\s*255,\s*0\.24\)/);

    assert.match(wegLiquidCss, /--weg-liq-card-border:\s*rgba\(255,255,255,0\.07\);/);
    assert.match(wegLiquidCss, /\.weg-modal\.weg-ui-liquid:not\(\.weg-theme-light\)\s+\.weg-group-header\s*\{\s*box-shadow:\s*none\s*!important;\s*\}/);
    assert.doesNotMatch(wegLiquidCss, /\[data-wbo-liquid-preset="liquid"\]\s*\{[\s\S]*?--weg-liq-card-shadow:\s*inset 0 1px 0 rgba\(255,\s*255,\s*255,\s*0\.24\)/);
});

test('R17 D-3: external menu CSS polish without emerald switch or dark footer pill (Demand 56)', () => {
    const baseCss = read('styles/10-base-window.css');

    assert.doesNotMatch(baseCss, /#4ea87f/i);
    assert.match(baseCss, /\.wbo-ext-manage-head\s*\{[\s\S]*?padding:\s*6px 8px;[\s\S]*?border-bottom:\s*1px solid/);
    assert.match(baseCss, /\.wbo-modal\.wbo-ext-group-popover\s+\.wbo-ext-footer-char\.is-active\s*\{[\s\S]*?background:\s*transparent\s*!important;/);
});

test('R17 D-3: iOS sticky hover guarded by (hover: hover) and (pointer: fine) (Demand 68)', () => {
    const liquidCss = read('styles/95-ui-liquid.css');
    const wegCss = read('src/entry-groups/style.css');

    assert.match(
        liquidCss,
        /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*\.wbo-modal\.wbo-ui-liquid\s+:is\(\.wbo-group-actions,\s*\.wbo-book-row\)\s+\.wbo-icon-btn:hover\s*\{/
    );
    assert.match(
        wegCss,
        /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*\.weg-pin-btn:hover\s*\{/
    );
});
