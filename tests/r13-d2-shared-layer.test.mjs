import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderPaginationCapsuleHtml } from '../src/interaction-primitives.js';

const read = (p) => fs.readFileSync(p, 'utf8');

test('D2.1: all remaining business <select> controls carry wbo-select and liquid whitelist stays intact', () => {
    const batchIo = read('src/batch-worldbook-io.js');
    assert.match(batchIo, /<select class="wbo-select wbo-batch-export-select" data-export-batch-size/);
    assert.match(batchIo, /<select class="wbo-select wbo-batch-export-select" data-export-volume-limit/);
    assert.doesNotMatch(batchIo, /<select class="wbo-input wbo-batch-export-select"/);

    const pagHtml = renderPaginationCapsuleHtml({ page: 1, totalPages: 3, pageSize: 25, totalItems: 60 });
    assert.match(pagHtml, /<select class="wbo-select wbo-page-size-select" data-wbo-page-size/);

    const splitJs = read('src/stitch-fullscreen-split.js');
    assert.match(splitJs, /wbo-select wbo-split-peer-select/);

    const liquidCss = read('styles/95-ui-liquid.css');
    assert.match(liquidCss, /select:is\(\.wbo-select,\s*\.wbo-input,\s*\.wbo-page-size-select\):not\(\.wbo-popup-select-trigger\)/);
    assert.match(liquidCss, /\.wbo-mp-popover \*,\s*\.select2-container \*,\s*\.select2-dropdown \*,\s*\.wbo-ext-sticky-slot \*/);
});

test('D2.2: fullscreen editor family preserves mobile safe-area-inset-top and unified L2 liquid shell', () => {
    const baseCss = read('styles/10-base-window.css');
    const stitchCss = read('styles/90-stitch-dedup.css');
    const compareCss = read('styles/93-compare-editor.css');
    const liquidCss = read('styles/95-ui-liquid.css');

    assert.doesNotMatch(stitchCss, /\.wbo-stitch-fs-modal\s*\{[^}]*padding:\s*0\s*!important;/);
    assert.match(stitchCss, /\.wbo-stitch-fs-modal:not\(\.is-resized\)\s*\{[^}]*padding-top:\s*var\(--tt-inset-top,\s*env\(safe-area-inset-top,\s*0px\)\)\s*!important;/s);
    assert.match(baseCss, /\.wbo-modal\.wbo-fullscreen-editor-modal:not\(\.is-resized\)\s*\{[^}]*padding-top:\s*var\(--tt-inset-top,\s*env\(safe-area-inset-top,\s*0px\)\)\s*!important;/s);

    assert.match(compareCss, /\.wbo-split-editor\.wbo-stitch-fs-modal\s+\.wbo-fse-footer\s*\{[^}]*padding:\s*8px 14px max\(10px,\s*env\(safe-area-inset-bottom,\s*0px\)\)\s*!important;/s);
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid\.wbo-fullscreen-editor-modal\s+\.wbo-fse-meta-bar/);
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid\.wbo-fullscreen-editor-modal\s+\.wbo-fse-toolbar,\s*\n\.wbo-modal\.wbo-ui-liquid\.wbo-fullscreen-editor-modal\s+\.wbo-split-head/);
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid\.wbo-fullscreen-editor-modal\s+\.wbo-fse-tool-btn\s*\{[^}]*background:\s*transparent\s*!important;/s);
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid\.wbo-fullscreen-editor-modal\s+\.wbo-fse-footer\s*\{[^}]*border-top:\s*1px solid var\(--wbo-liquid-hairline\)\s*!important;/s);
});

test('D2.3: charter P0/P1/P2 non-sticky cleanups applied without touching 4 opaque sticky headers', () => {
    const baseCss = read('styles/10-base-window.css');
    const stitchCss = read('styles/90-stitch-dedup.css');
    const liquidCss = read('styles/95-ui-liquid.css');
    const egLiquidCss = read('styles/96-entry-groups-liquid.css');

    // P0: :where() de-escalated global label reset excludes the 5 affected controls and clears box-shadow
    assert.match(baseCss, /:where\(\.wbo-modal label\):not\(:where\([^)]*\.wbo-group-color-custom-btn[^)]*\.wbo-liquid-color-picker-wrap[^)]*\.wbo-del-group-books-opt[^)]*\.wbo-stitch-compat-rx-row[^)]*\.wbo-batch-export-toggle[^)]*\)\)\s*\{[^}]*box-shadow:\s*none\s*!important;/s);

    // P1: single carrying layer for custom orb, custom bar, material card, batch export option/subcard
    assert.match(liquidCss, /\.wbo-settings-font-surface\.wbo-ui-liquid\s+\.wbo-liquid-orb-btn\.is-custom-orb\s*\{[^}]*box-shadow:\s*none\s*!important;/s);
    assert.match(liquidCss, /\.wbo-settings-font-surface\.wbo-ui-liquid\s+\.wbo-liquid-custom-bar\s*\{[^}]*background:\s*transparent;[^}]*border-top:\s*1px solid var\(--wbo-liquid-hairline\);/s);
    assert.match(liquidCss, /\.wbo-modal\.wbo-settings-font-surface\.wbo-ui-liquid\s+\.wbo-material-card\s*\{[^}]*box-shadow:\s*none\s*!important;/s);
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid\s+\.wbo-batch-export-option\s*\{[^}]*box-shadow:\s*none\s*!important;/s);
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid\s+\.wbo-batch-export-subcard\s*\{[^}]*box-shadow:\s*none\s*!important;/s);

    // P2: inactive segmented buttons transparent; diffview back button ghost
    assert.match(stitchCss, /\.wbo-diffview-back-btn\s*\{[^}]*border:\s*1px solid transparent\s*!important;[^}]*background:\s*transparent\s*!important;/s);
    assert.match(egLiquidCss, /\.weg-modal\.weg-ui-liquid\s+\.weg-header\s+\.weg-page-tabs\s+\.weg-filter-pill,[\s\S]*?background:\s*transparent\s*!important;\s*border:\s*1px solid transparent\s*!important;\s*box-shadow:\s*none\s*!important;/);

    // 4 sticky headers remain 100% opaque
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid\s+:is\(\.wbo-group-header,\s*\.wbo-stitch-group-head-bar,\s*\.wbo-es-book-head\)\s*\{[^}]*linear-gradient\(var\(--wbo-liquid-sticky-wash\),\s*var\(--wbo-liquid-sticky-wash\)\)\s*var\(--wbo-liquid-neutral\)\s*!important;/s);
    assert.match(egLiquidCss, /\.weg-modal\.weg-ui-liquid\s+\.weg-group-header\s*\{[^}]*linear-gradient\(var\(--weg-liq-sticky-wash\),\s*var\(--weg-liq-sticky-wash\)\)\s*var\(--weg-liq-neutral\)\s*!important;/s);
});
