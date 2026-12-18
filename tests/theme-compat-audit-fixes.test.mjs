import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('native group heading child controls override theme palette variables with currentColor', () => {
    const css = read('src/entry-groups/native-view.css');
    assert.match(css, /:is\(\.weg-native-group-heading, \.weg-native-sticky-group\)\[data-weg-group-state="on"\] \.weg-native-group-disclosure > span \{\s*color:\s*inherit !important;/);
    assert.match(css, /:is\(\.weg-native-group-heading, \.weg-native-sticky-group\)\[data-weg-group-state="off"\] \.weg-native-group-disclosure > span \{\s*color:\s*color-mix\(in srgb, currentColor 70%, transparent\) !important;/);
    assert.match(css, /\.weg-native-group-count,\s*#WorldInfo #world_popup_entries_list\.weg-native-sorted-groups :is\(\.weg-native-group-heading, \.weg-native-sticky-group\) \.weg-native-group-chevron \{\s*color:\s*color-mix\(in srgb, currentColor 70%, transparent\) !important;/);
    assert.match(css, /button\.weg-native-group-switch \{\s*border-color:\s*color-mix\(in srgb, currentColor 24%, transparent\) !important;/);
    assert.match(css, /\.weg-native-group-disclosure:not\(:disabled\):hover,\s*#WorldInfo #world_popup_entries_list\.weg-native-sorted-groups :is\(\.weg-native-group-heading, \.weg-native-sticky-group\) \.weg-native-group-switch:not\(:disabled\):hover,\s*#WorldInfo #world_popup_entries_list\.weg-native-sorted-groups :is\(\.weg-native-group-heading, \.weg-native-sticky-group\) \.weg-native-group-undo:not\(:disabled\):hover \{\s*background:\s*color-mix\(in srgb, currentColor 11%, transparent\) !important;/);
});

test('native sticky group uses sampled and built-in palette fallback chain', () => {
    const css = read('src/entry-groups/native-view.css');
    const matches = css.match(/background-color:\s*var\(--weg-native-sticky-bg, var\(--weg-bg-elevated-base, var\(--weg-bg-elevated, #1f222a\)\)\) !important;/g) || [];
    assert.equal(matches.length, 2);
    assert.doesNotMatch(css, /background-color:\s*var\(--weg-bg-elevated-base, var\(--weg-bg-base, #1f222a\)\)/);
});

test('native group undo and switch chrome are reset without backdrop filtering', () => {
    const css = read('src/entry-groups/native-view.css');
    const reset = css.match(/#WorldInfo #world_popup_entries_list\.weg-native-sorted-groups > \.weg-native-group-heading > :is\(button\.weg-native-group-disclosure, button\.weg-native-group-drag, button\.weg-native-group-undo\),[\s\S]*?\{([\s\S]*?)\n\}/);
    assert.ok(reset);
    for (const declaration of ['border: 0 !important;', 'border-radius: 0 !important;', 'background: transparent !important;',
        'background-image: none !important;', 'box-shadow: none !important;']) {
        assert.ok(reset[1].includes(declaration), `missing reset declaration: ${declaration}`);
    }
    assert.match(css, /#weg-native-entry-controls > :is\(#weg-native-group-manager, #weg-native-group-enabled\) \{\s*box-shadow:\s*none !important;/);
    assert.match(css, /button\.weg-native-group-switch \{\s*border-color:[^}]*box-shadow:\s*none !important;/);
    assert.match(css, /@supports \(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\) \{[\s\S]*button\.weg-native-group-undo[\s\S]*button\.weg-native-group-switch \{\s*backdrop-filter:\s*none !important;\s*-webkit-backdrop-filter:\s*none !important;/);
});

test('entry-groups host modal palette samples real host colors and uses a contrast-safe foreground fallback', () => {
    const panel = read('src/entry-groups/panel-theme.js');
    assert.match(panel, /document\.getElementById\('WorldInfo'\), document\.querySelector\('\.drawer-content'\)/);
    assert.match(panel, /const style = getComputedStyle\(candidate\);/);
    assert.match(panel, /wegContrastRatio\(foreground, background\) >= 4\.5/);
    assert.match(panel, /#e2e8f0/);
    assert.match(panel, /#1f2329/);
    assert.match(panel, /modalEl\.style\.setProperty\('--weg-fg', sample\.foreground\);/);
    assert.match(panel, /modalEl\.style\.setProperty\('--weg-bg-elevated-base', sample\.background\);/);
    assert.match(panel, /syncHostModalPaletteSample\(modalEl, palette, mode\);/);
});

test('bar-mount composites low-alpha shell and surface when blur is ineffective under no-blur', () => {
    const source = read('src/native-filter/bar-mount.js');
    assert.match(source, /document\?\.body\?\.classList\?\.contains\('no-blur'\)/);
    assert.match(source, /const hasEffectiveGlassBlur = glass && \(!bodyNoBlur \|\| targetHasMeasuredBlur\);/);
    assert.match(source, /if \(!hasEffectiveGlassBlur && shellPaint\[3\] < 0\.55 && !hasOpaqueShellImage\) \{\s*shellPaint = opaqueShellPaint\(shellPaint, shellStyle\);\s*if \(surface\[3\] < 0\.55\) surface = opaqueShellPaint\(surface, getComputedStyle\(probe\)\);/);
});

test('high-frequency dropdown controls reset host blur and chrome declarations', () => {
    const responsive = read('styles/60-responsive-media.css');
    const dropdown = read('styles/30-dropdown-select2.css');
    const pinBlock = responsive.match(/\.wbo-s2-pin-btn \{([\s\S]*?)\n\}/)?.[1] || '';
    const pillBlock = dropdown.match(/\n\.wbo-dd-pill \{([\s\S]*?)\n\}/)?.[1] || '';
    assert.match(responsive, /@supports \(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\) \{\s*\.wbo-s2-pin-btn \{\s*backdrop-filter:\s*none !important;\s*-webkit-backdrop-filter:\s*none !important;/);
    assert.match(dropdown, /@supports \(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\) \{\s*\.wbo-dd-pill,[\s\S]*button\.wbo-global-group-heading,[\s\S]*\.wbo-extras-search-clear \{\s*backdrop-filter:\s*none !important;\s*-webkit-backdrop-filter:\s*none !important;/);
    const globalHeading = dropdown.match(/button\.wbo-global-group-heading \{([\s\S]*?)\n\}/)?.[1] || '';
    for (const property of ['border', 'border-radius', 'background', 'background-image', 'box-shadow']) {
        assert.match(globalHeading, new RegExp(`${property}:.*!important;`));
    }
    const extrasClear = dropdown.match(/character-extra-desktop"\] \.wbo-extras-search-clear \{([\s\S]*?)\n\}/)?.[1] || '';
    for (const property of ['border', 'border-radius', 'background', 'box-shadow']) {
        assert.match(extrasClear, new RegExp(`${property}:.*!important;`));
    }
});

test('character replace native buttons no longer bind SmartTheme palette fallbacks', () => {
    const css = read('styles/81-character-replace.css');
    assert.doesNotMatch(css, /--SmartThemeBodyColor|--SmartThemeBlurTintColor/);
    assert.match(css, /border:\s*1px solid var\(--wbo-border-strong, color-mix\(in srgb, currentColor 24%, transparent\)\);/);
    assert.match(css, /background:\s*var\(--wbo-surface, color-mix\(in srgb, currentColor 8%, transparent\)\);/);
    assert.match(css, /color:\s*var\(--wbo-fg, inherit\);/);
});

test('enhanced dropdown samples #WorldInfo foreground and validates it against the tone base', () => {
    const source = read('src/native-filter/enhanced-theme.js');
    const responsive = read('styles/60-responsive-media.css');
    assert.match(source, /parseEnhancedColor\(getComputedStyle\(document\.getElementById\('WorldInfo'\) \|\| document\.body\)\.color\)/);
    assert.match(source, /enhancedContrastRatio\(effective, base\) >= 4\.5/);
    assert.match(source, /element\.style\.setProperty\('--wbo-enhanced-fg', chosen\);/);
    assert.doesNotMatch(responsive, /--wbo-enhanced-fg:\s*var\(--SmartThemeBodyColor/);
    assert.match(responsive, /color:\s*var\(--wbo-enhanced-fg, currentColor\) !important;/);
});
