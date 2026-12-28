import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Round 2 #1: no blanket 16px font-size override on modal inputs/selects/textareas', () => {
    const baseCss = read('styles/10-base-window.css');
    assert.doesNotMatch(baseCss, /@supports \(-webkit-touch-callout: none\) \{[\s\S]*?font-size:\s*16px !important;/);
});

test('Round 2 #2: fullscreen expand button is flush-right and compact in both accordion and entry-groups', () => {
    const accCss = read('styles/70-accordion-editor.css');
    assert.match(accCss, /\.wbo-acc-expand-btn\s*\{[^}]*margin-left:\s*auto !important;/);
    const baseCss = read('styles/10-base-window.css');
    assert.doesNotMatch(baseCss, /@media \(pointer: coarse\) \{[\s\S]*?\.wbo-acc-mini-btn/);
    const wegCss = read('src/entry-groups/style.css');
    assert.match(wegCss, /\.weg-acc-expand-btn\s*\{[^}]*width:\s*26px;/);
});

test('Round 2 #3: fullscreen editor removes confusing/no-op 等宽 toggle button', () => {
    const fse = read('src/fullscreen-text-editor.js');
    assert.ok(!fse.includes('data-fse-mono'));
    assert.ok(!fse.includes('dataset.fseMono'));
    assert.ok(!fse.includes("'等宽'"));
});

test('Round 2 #4: mobile/touch liquid shells stay 100% opaque to prevent ghost capsule bleed-through, and single-button accordion footer spans full width', () => {
    const liq95 = read('styles/95-ui-liquid.css');
    assert.match(liq95, /\.wbo-modal\.wbo-ui-liquid:is\(\.wbo-touch-window:not\(\.is-resized\), \[data-wbo-full\], \[data-tt-mobile-surface\]\)\s*\{[^}]*background-color:\s*var\(--wbo-liquid-canvas-base\) !important;/);
    const liq96 = read('styles/96-entry-groups-liquid.css');
    assert.match(liq96, /\.weg-modal\.weg-ui-liquid:is\(\.wbo-touch-window:not\(\.is-resized\), \[data-wbo-full\], \[data-tt-mobile-surface\]\)\s*\{[^}]*background-color:\s*var\(--weg-liq-canvas-base\) !important;/);
    const accCss = read('styles/70-accordion-editor.css');
    assert.match(accCss, /\.wbo-acc-footer-primary\s*\{[^}]*display:\s*inline-flex;/);
});

test('Round 2 #5: scrollbars are hidden strictly inside WBO and WEG namespaces without polluting host', () => {
    const baseCss = read('styles/10-base-window.css');
    assert.match(baseCss, /:is\(\.wbo-modal,[^)]+\) \*\s*\{[^}]*scrollbar-width:\s*none;/);
    assert.match(baseCss, /:is\(\.wbo-modal,[^)]+\) \*::-webkit-scrollbar\s*\{[^}]*display:\s*none;/);
    const wegCss = read('src/entry-groups/style.css');
    assert.match(wegCss, /\.weg-modal,\s*\.weg-modal \*\s*\{[^}]*scrollbar-width:\s*none;/);
    assert.match(wegCss, /\.weg-modal::-webkit-scrollbar,\s*\.weg-modal \*::-webkit-scrollbar\s*\{[^}]*display:\s*none;/);
});

test('Round 2 #6: compact toolbox button is a clean single icon with zero text/triangle/dot/tooltip', () => {
    const pm = read('src/panel-manager.js');
    assert.ok(!pm.includes('wbo-mgr-tools-pill-label'));
    assert.ok(!pm.includes('wbo-mgr-tools-dot'));
    assert.ok(!pm.includes('工具 ▾'));
    const pml = read('src/panel-manager-list.js');
    assert.ok(!pml.includes('wbo-mgr-tools-onboard-tip'));
    assert.ok(!pml.includes('syncCompactToolsOnboardTip'));
    const baseCss = read('styles/10-base-window.css');
    assert.ok(!baseCss.includes('.wbo-mgr-tools-pill-label'));
    assert.ok(!baseCss.includes('.wbo-mgr-tools-onboard-tip'));
});
