import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const baseCss = fs.readFileSync(new URL('../styles/10-base-window.css', import.meta.url), 'utf8');
const managerCss = fs.readFileSync(new URL('../styles/20-manager-lists.css', import.meta.url), 'utf8');
const mediaCss = fs.readFileSync(new URL('../styles/60-responsive-media.css', import.meta.url), 'utf8');
const accCss = fs.readFileSync(new URL('../styles/70-accordion-editor.css', import.meta.url), 'utf8');
const liquidCss = fs.readFileSync(new URL('../styles/95-ui-liquid.css', import.meta.url), 'utf8');
const egLiquidCss = fs.readFileSync(new URL('../styles/96-entry-groups-liquid.css', import.meta.url), 'utf8');

test('Round 5 #1: header icon buttons stay strictly square/circular on coarse pointer (no 30x36 ovals)', () => {
    assert.match(baseCss, /@media\s*\(pointer:\s*coarse\)[\s\S]*?\.wbo-modal-header\s+\.wbo-icon-btn[\s\S]*?width:\s*36px\s*!important;[\s\S]*?height:\s*36px\s*!important;[\s\S]*?aspect-ratio:\s*1\s*\/\s*1;/);
    assert.match(managerCss, /\.wbo-touch-window\s+\.wbo-mgr-floating-tools-btn:not\(\[hidden\]\)[\s\S]*?min-height:\s*30px\s*!important;[\s\S]*?aspect-ratio:\s*1\s*\/\s*1;/);
    assert.match(managerCss, /@media\s*\(pointer:\s*coarse\)[\s\S]*?\.wbo-manager-modal\.wbo-touch-window\s+\.wbo-icon-btn\.wbo-modal-fullscreen-btn[\s\S]*?width:\s*36px\s*!important;[\s\S]*?height:\s*36px\s*!important;/);
    assert.match(mediaCss, /@media\s*\(pointer:\s*coarse\)[\s\S]*?\.wbo-modal-header\s+\.wbo-mgr-floating-tools-btn[\s\S]*?width:\s*36px\s*!important;[\s\S]*?min-height:\s*36px\s*!important;/);
});

test('Round 5 #2: touch/mobile/no-blur/iOS sticky headers are 100% opaque (zero bleed-through)', () => {
    assert.doesNotMatch(liquidCss, /color-mix\(in srgb,\s*var\(--wbo-liquid-canvas-base\)\s*56%,\s*transparent\)/);
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid:is\(\.wbo-touch-window,\s*\[data-tt-mobile-surface\]\)\s*:is\([\s\S]*?\.wbo-modal-header[\s\S]*?\)\s*,\s*\.wbo-modal\.wbo-ui-liquid\.wbo-touch-window\.is-resized\s+\.wbo-mgr-window-scroll\s+\.wbo-modal-header-top,\s*body\.no-blur\s+\.wbo-modal\.wbo-ui-liquid\s*:is\([\s\S]*?\.wbo-modal-header[\s\S]*?\)\s*\{\s*background:\s*var\(--wbo-liquid-header-bg\)\s+var\(--wbo-liquid-canvas-base\)\s*!important;/);
    assert.match(liquidCss, /@supports\s*\(-webkit-touch-callout:\s*none\)[\s\S]*?\.wbo-modal-header-top[\s\S]*?background:\s*var\(--wbo-liquid-header-bg\)\s+var\(--wbo-liquid-canvas-base\)\s*!important;/);
});

test('Round 5 #3: expanded entry cards get subtle accent-tinted border & soft shadow in Accordion & Entry Groups', () => {
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid\s+\.wbo-book-preview\s+\.wbo-acc-item\.is-expanded\s*\{[\s\S]*?border:\s*1px\s+solid\s+color-mix\([\s\S]*?--wbo-liquid-accent[\s\S]*?box-shadow:/);
    assert.match(accCss, /\.wbo-acc-item\.is-expanded\s*\{[\s\S]*?border-color:\s*color-mix\([\s\S]*?--wbo-accent[\s\S]*?box-shadow:/);
    assert.match(egLiquidCss, /\.weg-modal\.weg-ui-liquid\s+\.weg-entry-row\.is-expanded\s*\{[\s\S]*?border-color:\s*color-mix\([\s\S]*?--wbo-liquid-accent[\s\S]*?box-shadow:/);
});
