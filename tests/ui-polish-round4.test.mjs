import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Round 4 #1 & #2: entry accordion & entry groups drop 条目正文 label, move stats to title row, and align fullscreen button on the tool row', () => {
    const accJs = read('src/entry-accordion.js');
    assert.doesNotMatch(accJs, /<span class="wbo-label">条目正文<\/span>/);
    assert.match(accJs, /<div class="wbo-acc-title-head">[\s\S]*?<label class="wbo-label">条目标题（注释）<\/label>[\s\S]*?data-acc-stats/);
    assert.match(accJs, /<div class="wbo-acc-toolbar-right">[\s\S]*?data-acc-find-toggle[\s\S]*?data-acc-fullscreen/);

    const wegJs = read('src/entry-groups/panel-entries.js');
    assert.doesNotMatch(wegJs, /<label class="weg-field-label"[^>]*>条目正文<\/label>/);
    assert.match(wegJs, /<div class="weg-acc-title-head">[\s\S]*?条目标题[\s\S]*?data-weg-acc-field="counter"/);
});

test('Round 4 #3: entry save button is hidden until dirty and stays inline on the same footer row', () => {
    const accJs = read('src/entry-accordion.js');
    assert.match(accJs, /saveBtn\.hidden = !dirty;/);
    assert.match(accJs, /savePrimaryWrap\.hidden = !dirty;/);

    const accCss = read('styles/70-accordion-editor.css');
    assert.match(accCss, /\.wbo-acc-editor-footer \[data-acc-save\]:not\(\.is-dirty\)/);
    assert.doesNotMatch(accCss, /\.wbo-acc-editor-footer\s*\{\s*display:\s*grid;/);

    const wegJs = read('src/entry-groups/panel-entries.js');
    assert.match(wegJs, /data-weg-acc-action="save" hidden/);
    assert.match(wegJs, /saveBtn\.hidden = !\(state\.dirty \|\| isSaving\);/);
});

test('Round 4 #4: common-layer .wbo-tool-switch checkbox override beats generic .wbo-modal input[type="checkbox"] rule', () => {
    const baseCss = read('styles/10-base-window.css');
    const genericIdx = baseCss.indexOf('.wbo-modal input[type="checkbox"]:not(.wbo-show-char-checkbox):not(.wbo-acc-toggle-enable):not(.wbo-switch-input):not([hidden])');
    const guardIdx = baseCss.indexOf('.wbo-modal .wbo-tool-switch > input[type="checkbox"]:not(.wbo-show-char-checkbox):not(.wbo-acc-toggle-enable):not([hidden])');
    assert.ok(genericIdx > 0 && guardIdx > genericIdx, 'tool-switch checkbox guard must appear after generic modal checkbox rule');
    const guardSlice = baseCss.slice(guardIdx, guardIdx + 420);
    assert.match(guardSlice, /position:\s*absolute !important;/);
    assert.match(guardSlice, /width:\s*1px !important;/);
});

test('Round 4 #5: liquid glass flattens nested segmented tracks and stitch top chrome bar', () => {
    const liq95 = read('styles/95-ui-liquid.css');
    assert.match(liq95, /\.wbo-stitch-modal\.wbo-ui-liquid \.wbo-stitch-win-chrome\s*\{\s*background:\s*transparent !important;\s*border-bottom:\s*none !important;/);
    assert.match(liq95, /\.wbo-modal\.wbo-ui-liquid :is\(\.wbo-tabs, \.wbo-dedup-seg[^)]+\)(?::not\([^)]+\))?\s*\{\s*background:\s*transparent !important;\s*border:\s*none !important;/);

    const liq96 = read('styles/96-entry-groups-liquid.css');
    assert.match(liq96, /\.weg-modal\.weg-ui-liquid \.weg-header \.weg-page-tabs,[\s\S]*?background:\s*transparent !important;\s*border:\s*none !important;/);
});
