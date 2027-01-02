import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('native group heading child controls override theme palette variables with currentColor', () => {
    const css = read('src/entry-groups/native-view.css');
    assert.match(css, /:is\(\.weg-native-group-heading, \.weg-native-sticky-group\)\[data-weg-group-state="on"\] \.weg-native-group-disclosure > span:not\(\.weg-native-group-count\) \{\s*color:\s*inherit !important;/);
    assert.match(css, /:is\(\.weg-native-group-heading, \.weg-native-sticky-group\)\[data-weg-group-state="off"\] \.weg-native-group-disclosure > span:not\(\.weg-native-group-count\) \{\s*color:\s*color-mix\(in srgb, currentColor 70%, transparent\) !important;/);
    assert.match(css, /\.weg-native-group-count,\s*#WorldInfo #world_popup_entries_list\.weg-native-sorted-groups :is\(\.weg-native-group-heading, \.weg-native-sticky-group\) \.weg-native-group-chevron \{\s*color:\s*color-mix\(in srgb, currentColor 70%, transparent\) !important;/);
    assert.doesNotMatch(css, /button\.weg-native-group-switch \{[^}]*border-color:[^}]*!important;/);
    assert.doesNotMatch(css, /\.weg-native-group-switch:not\(:disabled\):hover \{\s*background:/);
});

test('native sticky group uses sampled and built-in palette fallback chain', () => {
    const css = read('src/entry-groups/native-view.css');
    const matches = css.match(/background-color:\s*var\(--weg-native-sticky-bg, var\(--weg-bg-elevated-base, var\(--weg-bg-elevated, #1f222a\)\)\) !important;/g) || [];
    assert.equal(matches.length, 2);
    assert.doesNotMatch(css, /background-color:\s*var\(--weg-bg-elevated-base, var\(--weg-bg-base, #1f222a\)\)/);
});

test('native group heading and switch chrome are reset without backdrop filtering', () => {
    const css = read('src/entry-groups/native-view.css');
    const reset = css.match(/#WorldInfo #world_popup_entries_list\.weg-native-sorted-groups > \.weg-native-group-heading > :is\(button\.weg-native-group-disclosure, button\.weg-native-group-drag\),[\s\S]*?\{([\s\S]*?)\n\}/);
    assert.ok(reset);
    for (const declaration of ['border: 0 !important;', 'border-radius: 0 !important;', 'background: transparent !important;',
        'background-image: none !important;', 'box-shadow: none !important;']) {
        assert.ok(reset[1].includes(declaration), `missing reset declaration: ${declaration}`);
    }
    assert.doesNotMatch(css, /#weg-native-entry-controls > :is\(#weg-native-group-manager, #weg-native-group-enabled\) \{\s*box-shadow:\s*none !important;/);
    assert.match(css, /@supports \(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\) \{[\s\S]*button\.weg-native-group-disclosure[\s\S]*backdrop-filter:\s*none !important;\s*-webkit-backdrop-filter:\s*none !important;/);
});

test('entry-groups host modal palette reuses main panel host quote & ambient liquid resolver without steel-blue fallback', () => {
    const panel = read('src/entry-groups/panel-theme.js');
    assert.match(panel, /readHostThemeVar\(modalEl,\s*'--SmartThemeQuoteColor'\)/);
    assert.match(panel, /deriveAmbientLiquidPalette\(/);
    assert.match(panel, /applyAmbientLiquidVars\(modalEl,\s*ambient,\s*'wbo'\)/);
    assert.doesNotMatch(panel, /#47768e|#9ebfd2|sampleHostEntryGroupsPalette/);
});

test('bar-mount composites low-alpha shell and surface when blur is ineffective under no-blur', () => {
    const source = read('src/native-filter/bar-mount.js');
    assert.match(source, /document\?\.body\?\.classList\?\.contains\('no-blur'\)/);
    assert.match(source, /const hasEffectiveGlassBlur = glass && \(!bodyNoBlur \|\| targetHasMeasuredBlur\);/);
    assert.match(source, /if \(!hasEffectiveGlassBlur && shellPaint\[3\] < 0\.55 && !hasOpaqueShellImage\) \{\s*shellPaint = opaqueShellPaint\(shellPaint, shellStyle\);\s*if \(surface\[3\] < 0\.55\) surface = opaqueShellPaint\(surface, probeStyle\);/);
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

test('character replace native buttons defer surface to host menu_button and use equal-width grid (R17 D-1)', () => {
    const css = read('styles/81-character-replace.css');
    assert.doesNotMatch(css, /--SmartThemeBodyColor|--SmartThemeBlurTintColor|#78869a|#54799b/i);
    assert.doesNotMatch(css, /\.wbo-replace-file-face\s*\{[^}]*background:\s*var\(--wbo-surface/);
    assert.match(css, /\.wbo-replace-host-controls\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(css, /\.wbo-replace-host-controls:has\(\[data-wbo-replace-image\]\)\s*\{[^}]*grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/);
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

test('R24-36 and R24-39 host theme guard and :not(#wbo-font-guard) specificity boost stay intact', () => {
    const panelWindow = read('src/panel-window.js');
    const barMount = read('src/native-filter/bar-mount.js');
    const baseCss = read('styles/10-base-window.css');
    const settingsJs = read('src/panel-settings.js');

    assert.match(panelWindow, /if \(nodes\[i\] === host && !layer\[3\]\) paint = composite\(tint, paint\);/);
    assert.match(panelWindow, /const hostColor = colorChannels\(styles\.at\(-1\)\?\.color \|\| ''\);\s*const ink = hostColor\[3\] \? hostColor : tokenInk;/);
    assert.match(barMount, /const computed = colorChannels\(style\?\.color \|\| ''\);\s*const ink = computed\[3\] \? computed : token;/);

    assert.match(baseCss, /:is\(\.wbo-modal:not\(\.wbo-mp-popover\):not\(\.wbo-qhub-popover\),[^)]*\.wbo-acc-fav-popover[^)]*\):not\(#wbo-font-guard\):is\(\[data-wbo-main-panel-font="system"\], \[data-wbo-main-panel-font="sans"\], \[data-wbo-main-panel-font="serif"\]\)/);
    for (const tag of ['h5', 'h6', 'td', 'th', 'legend', 'a', 'em', 'b']) {
        assert.match(baseCss, new RegExp(`:is\\([^)]*\\b${tag}\\b[^)]*\\):not\\(:where\\(`), `missing descendant tag ${tag}`);
    }
    assert.match(baseCss, /:not\(:where\(svg, svg \*, \[class\*="fa-"\], \.fa, \.fa-solid, \.fa-regular, \.is-mono, \.is-mono \*, code, code \*, pre, pre \*/);

    assert.match(panelWindow, /settings\?\.mainPanelFont \|\| 'system'/);
    assert.match(settingsJs, /cur\.mainPanelFont = 'system';/);
    assert.match(settingsJs, /fontValue: 'system'/);
});
