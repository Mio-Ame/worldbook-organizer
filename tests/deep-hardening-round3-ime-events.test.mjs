import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Round 3: panel-stitch-ai search inputs enforce IME composition guard, debounce, and cleanup', () => {
    const src = readFileSync('src/panel-stitch-ai.js', 'utf8');
    assert.match(src, /bindPickSearchInput\s*\(\s*root\.querySelector\('\[data-stai-cand-search\]'\)/);
    assert.match(src, /bindPickSearchInput\s*\(\s*root\.querySelector\('\[data-stai-opt-search\]'\)/);
    assert.match(src, /addEventListener\('compositionstart'/);
    assert.match(src, /addEventListener\('compositionend'/);
    assert.match(src, /if\s*\(\s*composing\s*\|\|\s*ev\?\.isComposing\s*\)\s*return;/);
    assert.match(src, /clearPickSearchTimers\(\);/);
});

test('Round 3: high-frequency scroll/resize listeners in panel-search-view and panel-stitch use passive + rAF', () => {
    const searchSrc = readFileSync('src/panel-search-view.js', 'utf8');
    assert.match(searchSrc, /viewport\?\.addEventListener\('scroll',\s*scheduleSizeToViewport,\s*\{\s*passive:\s*true\s*\}\)/);
    assert.match(searchSrc, /viewport\?\.addEventListener\('resize',\s*scheduleSizeToViewport,\s*\{\s*passive:\s*true\s*\}\)/);
    assert.match(searchSrc, /globalThis\.cancelAnimationFrame\?\.\(viewportRaf\)/);

    const stitchSrc = readFileSync('src/panel-stitch.js', 'utf8');
    assert.match(stitchSrc, /vv\?\.addEventListener\('scroll',\s*schedule,\s*\{\s*passive:\s*true\s*\}\)/);
    assert.match(stitchSrc, /globalThis\.addEventListener\('scroll',\s*schedule,\s*\{\s*capture:\s*true,\s*passive:\s*true\s*\}\)/);
    assert.match(stitchSrc, /let stripScrollRaf = 0;/);
});

test('Round 3: entry-accordion and panel-stitch picker filters ignore IME composing events', () => {
    const accSrc = readFileSync('src/entry-accordion.js', 'utf8');
    assert.match(accSrc, /if\s*\(\s*findComposing\s*\|\|\s*ev\?\.isComposing\s*\)\s*return;/);
    assert.match(accSrc, /if\s*\(\s*composing\s*\|\|\s*ev\?\.isComposing\s*\)\s*return;/);
    assert.match(accSrc, /if\s*\(\s*accFilterComposing\s*\|\|\s*ev\?\.isComposing\s*\)\s*return;/);

    const stitchSrc = readFileSync('src/panel-stitch.js', 'utf8');
    assert.match(stitchSrc, /if\s*\(\s*favComposing\s*\|\|\s*ev\?\.isComposing\s*\)\s*return;/);
    assert.match(stitchSrc, /if\s*\(\s*pickerComposing\s*\|\|\s*ev\?\.isComposing\s*\)\s*return;/);
    assert.match(stitchSrc, /if\s*\(\s*popComposing\s*\|\|\s*e\?\.isComposing\s*\)\s*return;/);
});
