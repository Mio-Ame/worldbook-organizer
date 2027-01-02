import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EXTRA_CLASSIC_PALETTES, LIQUID_PALETTES, resolveLiquidPalette } from '../src/liquid-palettes.js';
import { normalizeSettings } from '../src/core/settings.js';
import { renderGroupColorPickerHtml } from '../src/panel-manager-dialogs.js';

const read = (rel) => fs.readFileSync(path.resolve(rel), 'utf8');

test('R17 D-4: 3 new 4-char palettes exist in both liquid & classic modes with light/dark CSS tokens', () => {
    const newIds = ['warm-ink', 'honey', 'sunset'];
    const newLabels = ['朱砂绛红', '蜜柚暖黄', '暖杏落日'];

    assert.equal(LIQUID_PALETTES.length, 10);
    assert.ok(LIQUID_PALETTES.every((p) => [...p.label].length === 4));
    assert.deepEqual(EXTRA_CLASSIC_PALETTES.map((p) => p.id), newIds);
    assert.deepEqual(EXTRA_CLASSIC_PALETTES.map((p) => p.label), newLabels);

    const baseCss = read('styles/10-base-window.css');
    const liquidCss = read('styles/95-ui-liquid.css');
    const egLiquidCss = read('styles/96-entry-groups-liquid.css');

    for (const id of newIds) {
        assert.equal(resolveLiquidPalette(id), id);
        assert.equal(normalizeSettings({ liquidPalette: id }).liquidPalette, id);
        assert.equal(normalizeSettings({ themePalette: id }).themePalette, id);

        assert.match(baseCss, new RegExp(`\\[data-wbo-palette="${id}"\\]\\.wbo-theme-light`));
        assert.match(baseCss, new RegExp(`\\[data-wbo-palette="${id}"\\]:not\\(\\.wbo-theme-light\\)`));
        assert.match(liquidCss, new RegExp(`\\.wbo-theme-light\\[data-wbo-liquid-palette="${id}"\\]`));
        assert.match(liquidCss, new RegExp(`:not\\(\\.wbo-theme-light\\)\\[data-wbo-liquid-palette="${id}"\\]`));
        assert.match(liquidCss, new RegExp(`\\.weg-modal[^\\n]*\\.wbo-theme-light\\[data-wbo-liquid-palette="${id}"\\]`));
        assert.match(liquidCss, new RegExp(`\\.weg-modal[^\\n]*:not\\(\\.wbo-theme-light\\)\\[data-wbo-liquid-palette="${id}"\\]`));
    }
    // R19-P1: legacy mist-blue IDs silently migrate to glacier (liquid) / mist-blue (classic)
    assert.equal(resolveLiquidPalette('warm-blue'), 'glacier');
    assert.equal(resolveLiquidPalette('porcelain-blue'), 'glacier');
    assert.equal(normalizeSettings({ liquidPalette: 'warm-blue' }).liquidPalette, 'glacier');
    assert.equal(normalizeSettings({ liquidPalette: 'porcelain-blue' }).liquidPalette, 'glacier');
    assert.equal(normalizeSettings({ themePalette: 'warm-blue' }).themePalette, 'mist-blue');
    assert.equal(normalizeSettings({ themePalette: 'porcelain-blue' }).themePalette, 'mist-blue');
});

test('R17 D-4: custom orb, host orb, and group color picker are unified as circular orbs without bare hex input', () => {
    const settingsJs = read('src/panel-settings.js');
    const listsCss = read('styles/20-manager-lists.css');

    assert.doesNotMatch(settingsJs, /linear-gradient\(135deg, \$\{p\.lightBg\} 46%/);
    assert.match(settingsJs, /wbo-liquid-orb-host-icon/);
    assert.doesNotMatch(settingsJs, /wbo-liquid-orb-custom-label/);

    const inlineHtml = renderGroupColorPickerHtml({ initialColor: '#d9486b', variant: 'inline' });
    const modalHtml = renderGroupColorPickerHtml({ initialColor: '#d9486b', variant: 'modal' });
    for (const html of [inlineHtml, modalHtml]) {
        assert.doesNotMatch(html, /wbo-group-color-hex/);
        assert.doesNotMatch(html, /wbo-group-color-custom-text/);
        assert.match(html, /wbo-group-color-custom-icon/);
        assert.match(html, /class="wbo-sr-only">自定义颜色<\/span>/);
    }
    assert.match(listsCss, /\.wbo-group-color-custom-btn\s*\{[^}]*width:\s*26px;[^}]*border-radius:\s*50%;/s);
    assert.match(listsCss, /\.wbo-group-color-custom-dot\s*\{[^}]*conic-gradient\(/s);
});
