import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const css = source('styles/10-base-window.css');
const liquid = source('styles/95-ui-liquid.css');
const bar = source('src/native-filter/bar-mount.js');

test('external lists consume the contrast backing once above the 18% host shell, independent of light palette tokens', () => {
    const list = css.match(/\.wbo-ext-group-popover \.wbo-ext-group-list\s*\{([^}]+)\}/)[1];
    assert.match(list, /position: relative/);
    assert.match(list, /z-index: 1/);
    assert.equal(list.match(/--wbo-dropdown-contrast-backing/g)?.length, 1);
    assert.match(css, /\.wbo-ext-group-popover\[data-wbo-palette="host"\]\s*\{\s*background-color: var\(--wbo-dropdown-shell-base/);
    assert.match(css, /\.wbo-ext-group-opt :is\(span, svg\)\s*\{[^}]+-webkit-text-fill-color: currentColor !important/);
    assert.doesNotMatch(liquid, /\.wbo-ext-group-list\s*\{[^}]+background: transparent/);
    assert.match(liquid, /\.wbo-ext-group-popover\.wbo-ui-liquid:not\(\[data-wbo-palette="host"\]\)/);
});

test('both cache hits reuse the opaque fallback without storing external paint in the mobile snapshot', () => {
    for (const hit of ['cachedFast', 'cachedSnapshot']) {
        assert.ok(bar.includes('applyDropdownMaterialSnapshot(root, list, ' + hit + ', { opaqueShellBase })'));
    }
    const receivers = bar.split('\n').filter(line => line.includes('.wbo-ext-group-popover'));
    assert.equal(receivers.length, 1);
    assert.ok(receivers[0].includes("requestedOpaqueBase || root?.matches?.('.wbo-ext-group-popover, .wbo-mp-popover')"));
    assert.ok(bar.includes('            opaqueShellBase,'));
    assert.match(bar, /opaqueBase: cssRgb\(shellEffectivePaint\)/);
});

test('inline frame removal is scoped to managed global Select2 fields and keeps a focus indicator', () => {
    assert.match(css, /#WIMultiSelector #world_info\[data-wbo-s2-ready\][^{]+:is\(input, textarea\)\.select2-search__field\s*\{[^}]+border: 0 !important/);
    assert.match(css, /\.select2-selection:focus-within\s*\{\s*outline:/);
});
