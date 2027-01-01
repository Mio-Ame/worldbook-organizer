import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('dark-mode liquid glass custom group cards use accent-mixed border without title dot', () => {
    const css95 = read('styles/95-ui-liquid.css');
    const css20 = read('styles/20-manager-lists.css');
    // Classic mode keeps .wbo-group-title-dot hidden
    assert.match(css20, /\.wbo-group-title-dot\s*\{\s*display:\s*none;\s*\}/);
    // Apple Scheme B: dark liquid glass group cards use neutral 0.08 border + 0% sticky tint + left 3x14px accent pill bar, dot retired
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid:not\(\.wbo-theme-light\) \.wbo-group:not\(\[data-group-id\^="__"\]\)\s*\{\s*border-color:\s*rgba\(255, 255, 255, 0\.08\) !important;\s*\}/);
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid:not\(\.wbo-theme-light\) \.wbo-group:not\(\[data-group-id\^="__"\]\) \.wbo-group-header\s*\{\s*--wbo-liquid-sticky-tint:\s*0%;\s*\}/);
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid:not\(\.wbo-theme-light\) \.wbo-group:is\(:not\(\[data-group-id\^="__"\]\), \[data-group-id="__pinned__"\]\) \.wbo-group-header::before\s*\{[^}]*width:\s*3px;[^}]*height:\s*14px;[^}]*border-radius:\s*999px;[^}]*background:\s*var\(--wbo-group-accent/s);
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid \.wbo-group-header \.wbo-group-title-dot\s*\{\s*display:\s*none !important;\s*\}/);
});
