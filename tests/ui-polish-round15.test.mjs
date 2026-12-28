import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('dark-mode liquid glass custom group cards use neutral Apple-style surface/border with vibrant colored title dot', () => {
    const css95 = read('styles/95-ui-liquid.css');
    const css20 = read('styles/20-manager-lists.css');
    // Classic mode keeps .wbo-group-title-dot hidden
    assert.match(css20, /\.wbo-group-title-dot\s*\{\s*display:\s*none;\s*\}/);
    // Dark liquid glass removes full-card muddy tint and colored outer stroke
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid:not\(\.wbo-theme-light\) \.wbo-group:not\(\[data-group-id\^="__"\]\)\s*\{\s*border-color:\s*rgba\(255,\s*255,\s*255,\s*0\.16\) !important;\s*\}/);
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid:not\(\.wbo-theme-light\) \.wbo-group:not\(\[data-group-id\^="__"\]\) \.wbo-group-header\s*\{\s*--wbo-liquid-sticky-tint:\s*0%;\s*\}/);
    // Dark liquid glass shows the vibrant colored dot on custom groups
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid:not\(\.wbo-theme-light\) \.wbo-group:not\(\[data-group-id\^="__"\]\) \.wbo-group-header \.wbo-group-title-dot\s*\{[^}]*display:\s*inline-block !important;[^}]*background:\s*color-mix\(in srgb, var\(--wbo-group-accent, var\(--wbo-liquid-accent\)\) 88%, #ffffff 12%\);/);
});
