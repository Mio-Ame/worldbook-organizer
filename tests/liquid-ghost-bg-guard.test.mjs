import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

function stripComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function findRuleBlocks(css) {
    const clean = stripComments(css);
    const blocks = [];
    let i = 0;
    const n = clean.length;
    function walk(endChar = null) {
        while (i < n) {
            while (i < n && /\s/.test(clean[i])) i++;
            if (i >= n || (endChar && clean[i] === endChar)) {
                if (endChar && i < n && clean[i] === endChar) i++;
                return;
            }
            const start = i;
            while (i < n && !'{};'.includes(clean[i])) i++;
            if (i >= n) return;
            if (clean[i] === ';') { i++; continue; }
            if (clean[i] === '}') { i++; return; }
            const selector = clean.slice(start, i).trim();
            i++;
            if (/^@(media|supports|layer)\b/i.test(selector)) {
                walk('}');
            } else if (selector.startsWith('@')) {
                let depth = 1;
                while (i < n && depth > 0) {
                    if (clean[i] === '{') depth++;
                    else if (clean[i] === '}') depth--;
                    i++;
                }
            } else {
                const bodyStart = i;
                let depth = 1;
                while (i < n && depth > 0) {
                    if (clean[i] === '{') depth++;
                    else if (clean[i] === '}') depth--;
                    i++;
                }
                blocks.push({ selector, body: clean.slice(bodyStart, i - 1).trim() });
            }
        }
    }
    walk();
    return blocks;
}

function hasTransparentImportant(blocks, token) {
    return blocks.some((b) =>
        b.selector.includes(token)
        && /background(?:-color)?\s*:\s*transparent\s*!important\s*;/i.test(b.body)
    );
}

test('Liquid Glass Class A layout wrappers & footers stay background: transparent !important (zero ghost strips)', () => {
    const blocks95 = findRuleBlocks(read('styles/95-ui-liquid.css'));
    const blocks96 = findRuleBlocks(read('styles/96-entry-groups-liquid.css'));

    const requiredTransparent95 = [
        '.wbo-modal-footer',
        '.wbo-footer-pair',
        '.wbo-modal-footer.wbo-pinned-footer',
        '.wbo-dedup-footer',
        '.wbo-stitch-draft-footer',
        '.wbo-acc-editor-footer',
        '.wbo-ai-footer',
        '.wbo-batch-bar',
        '.wbo-mgr-subbar',
        '.wbo-pinned-tabs-bar',
        '.wbo-cov-tab-bar',
        '.wbo-cov-orphan-bar',
        '.wbo-cov-action-strip',
        '.wbo-sens-confirm-bar',
        '.wbo-acc-find-bar',
        '.wbo-acc-more-bar',
        '.wbo-settings-filter-row',
        '.wbo-replace-section-group',
        '.wbo-replace-pair-list',
        '.wbo-stitch-sel-bar',
        '.wbo-stitch-status-strip',
        '.wbo-stitch-group-body',
        '.wbo-dedup-sec-bar',
        '.wbo-dedup-rebind-row',
        '.wbo-diffview-col-pick-wrap',
        '.wbo-es-results',
        '.wbo-es-entry-body-scroll',
        '.wbo-tok-entry-preview',
        '.wbo-book-row',
        '.wbo-book-preview',
    ];
    for (const sel of requiredTransparent95) {
        assert.ok(
            hasTransparentImportant(blocks95, sel),
            `Expected ${sel} to be explicitly reset to background: transparent !important in styles/95-ui-liquid.css`
        );
    }

    const requiredTransparent96 = [
        '.weg-footer',
        '.weg-submodal-footer',
        '.weg-body',
        '.weg-toolbar',
        '.weg-list-tools',
        '.weg-save-bar',
        '#weg-save-bar',
        '.weg-group-navigation',
        '.weg-load-more-bar',
        '.weg-entry-row',
    ];
    for (const sel of requiredTransparent96) {
        assert.ok(
            hasTransparentImportant(blocks96, sel),
            `Expected ${sel} to be explicitly reset to background: transparent !important in styles/96-entry-groups-liquid.css`
        );
    }

    // No modal footer rule in 95 or 96 may paint var(--wbo-liquid-footer-bg) / var(--weg-liq-footer-bg)
    assert.doesNotMatch(
        read('styles/95-ui-liquid.css'),
        /\.wbo-modal-footer[\s\S]{0,240}background\s*:\s*var\(--wbo-liquid-footer-bg\)/,
        '95-ui-liquid.css must not paint --wbo-liquid-footer-bg on .wbo-modal-footer'
    );
    assert.doesNotMatch(
        read('styles/96-entry-groups-liquid.css'),
        /\.weg-footer[\s\S]{0,160}background\s*:\s*var\(--weg-liq-footer-bg\)/,
        '96-entry-groups-liquid.css must not paint --weg-liq-footer-bg on .weg-footer'
    );
});

test('Liquid Glass preserves 4 opaque sticky headers and header icon button specificity', () => {
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');

    // 4 sticky headers stay 100% opaque solid
    assert.match(css95, /:is\(\.wbo-group-header, \.wbo-stitch-group-head-bar, \.wbo-es-book-head\)[\s\S]*background:\s*linear-gradient\(var\(--wbo-liquid-sticky-wash\), var\(--wbo-liquid-sticky-wash\)\) var\(--wbo-liquid-neutral\) !important;/);
    assert.match(css96, /\.weg-group-header[\s\S]*background:\s*linear-gradient\(var\(--weg-liq-sticky-wash\), var\(--weg-liq-sticky-wash\)\) var\(--weg-liq-neutral\) !important;/);

    // Specificity leaks on header icon buttons are neutralized
    assert.match(css95, /\.wbo-es-overlay \.wbo-modal\.wbo-ui-liquid \.wbo-modal-header \.wbo-modal-close/);
    assert.match(css95, /\.wbo-stitch-modal\.wbo-ui-liquid:not\(\.wbo-dedup-modal\) \.wbo-stitch-win-chrome \.wbo-stitch-win-max/);
    assert.match(css96, /\.weg-modal\.weg-ui-liquid \.weg-header \.weg-header-actions \.wbo-icon-btn/);
});

test('Polish: sakura light rose pink accent, Token filter segmented pill track, crisp neutral group borders, and 四合一 copy', () => {
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');
    const settingsJs = read('src/panel-settings.js');
    const palettesJs = read('src/liquid-palettes.js');

    // 1a. Sakura light rose pink (#cc6b90 / #cf6e93) in palettes & both liquid sheets
    assert.match(palettesJs, /id:\s*'sakura'[\s\S]*accent:\s*'#cc6b90'/);
    assert.match(css95, /\[data-wbo-liquid-palette="sakura"\][\s\S]*#cc6b90/);
    assert.match(css96, /\[data-wbo-liquid-palette="sakura"\][\s\S]*#cc6b90/);

    // 1b. Token Inspector filter group uses rounded liquid segmented pill track + frosted active slider
    assert.match(css95, /\.wbo-tok-tabs,\s*\.wbo-tok-filter-group/);
    assert.match(css95, /\.wbo-tok-filter-group(?::not\(\.has-seg-indicator\))? > button\.wbo-tok-seg:is\(\.is-active, \.is-blue\.is-active, \.is-green\.is-active\)/);

    // 2. Special group cards use real DOM data-group-id values with crisp borders in light & dark liquid glass
    assert.match(css95, /\.wbo-theme-light \.wbo-group:is\(\[data-group-id="__ungrouped__"\], \[data-group-id="__char__"\]\)\s*\{[^}]*border-color:\s*rgba\(15, 23, 42, 0\.20\) !important;[^}]*0 1px 4px rgba\(15, 23, 42, 0\.07\) !important;/s);
    assert.match(css95, /\.wbo-theme-light \.wbo-group\[data-group-id="__active_globals__"\]\s*\{[^}]*border-color:\s*rgba\(45, 98, 88, 0\.32\) !important;/s);
    assert.match(css95, /\.wbo-theme-light \.wbo-group\[data-group-id="__current_char_book__"\]\s*\{[^}]*border-color:\s*rgba\(132, 82, 168, 0\.32\) !important;/s);
    assert.match(css95, /:not\(\.wbo-theme-light\) \.wbo-group:is\(\[data-group-id="__ungrouped__"\], \[data-group-id="__char__"\]\)\s*\{[^}]*border-color:\s*rgba\(255, 255, 255, 0\.16\) !important;/s);
    assert.match(css95, /:not\(\.wbo-theme-light\) \.wbo-group\[data-group-id="__active_globals__"\]\s*\{[^}]*border-color:\s*rgba\(110, 190, 172, 0\.28\) !important;/s);
    assert.match(css95, /:not\(\.wbo-theme-light\) \.wbo-group\[data-group-id="__current_char_book__"\]\s*\{[^}]*border-color:\s*rgba\(198, 156, 232, 0\.30\) !important;/s);

    // 3. 四合一 UI copy updated while preserving 'merged' enum value
    assert.match(settingsJs, /\{\s*id:\s*'merged',\s*label:\s*'四合一按钮'\s*\}/);
    assert.match(settingsJs, /四合一包含组合、排除分组、搜条目和 Token 占用。/);
    assert.doesNotMatch(settingsJs, /三合一/);
});

test('Liquid glass expanded book rows stay clean neutral without double borders, submodals elevate with scrim, and paper is first/default', () => {
    const liquidCss = read('styles/95-ui-liquid.css');
    const wegLiquidCss = read('styles/96-entry-groups-liquid.css');
    const palettesJs = read('src/liquid-palettes.js');
    const settingsJs = read('src/core/settings.js');

    // 1. Clean neutral book row & preview drawer surfaces (zero cold-blue cast, zero left accent bar, neutral hover)
    assert.match(liquidCss, /--wbo-liquid-book-row-bg:\s*color-mix\(in srgb, var\(--wbo-liquid-canvas-base\)/);
    assert.match(liquidCss, /--wbo-liquid-book-row-bg:\s*color-mix\(in srgb, var\(--wbo-liquid-sticky-base\)/);
    assert.match(liquidCss, /--wbo-liquid-preview-bg:\s*color-mix\(in srgb, var\(--wbo-liquid-canvas-base\)/);
    assert.match(liquidCss, /--wbo-liquid-preview-bg:\s*color-mix\(in srgb, var\(--wbo-liquid-sticky-base\)/);
    assert.doesNotMatch(liquidCss, /#f8f9fc|#1a1c24/);
    assert.doesNotMatch(wegLiquidCss, /#f8f9fc|#1a1c24|inset 3px 0 0/);
    // R15 D1: the 3px inset active bar is scoped to the external group popover only;
    // book rows/group bodies stay bar-free.
    assert.doesNotMatch(liquidCss, /\.(wbo-book-row|wbo-group-body)[^{]*\{[^}]*inset 3px 0 0/s);
    assert.match(liquidCss, /\.wbo-group-body\s*\{[^}]*background:\s*var\(--wbo-liquid-book-row-bg\)\s*!important;[^}]*border-top:\s*none\s*!important;/s);
    assert.match(liquidCss, /\.wbo-book-row\s*\{[^}]*background:\s*var\(--wbo-liquid-book-row-bg\)\s*!important;[^}]*border:\s*none\s*!important;/s);
    assert.match(liquidCss, /\.wbo-book-row\.is-active[^}]*background:\s*var\(--wbo-liquid-book-row-bg\)\s*!important;[^}]*box-shadow:\s*none\s*!important;/s);
    assert.match(liquidCss, /\.wbo-book-preview\s*\{[^}]*background:\s*var\(--wbo-liquid-preview-bg\)\s*!important;/s);
    assert.match(liquidCss, /\.wbo-theme-light \.wbo-book-preview \.wbo-acc-item\s*\{[^}]*background:\s*var\(--wbo-liquid-card-bg\)\s*!important;/s);
    assert.match(liquidCss, /\.wbo-theme-light \.wbo-group \.wbo-book-row:hover\s*\{[^}]*rgba\(15, 23, 42, 0\.035\)\s*!important;/s);
    assert.match(liquidCss, /:not\(\.wbo-theme-light\) \.wbo-group \.wbo-book-row:hover\s*\{[^}]*rgba\(255, 255, 255, 0\.05\)\s*!important;/s);
    assert.match(wegLiquidCss, /\.weg-theme-light \.weg-entry-row:hover\s*\{[^}]*rgba\(15, 23, 42, 0\.035\)\s*!important;/s);
    assert.match(wegLiquidCss, /:not\(\.weg-theme-light\) \.weg-entry-row:hover\s*\{[^}]*rgba\(255, 255, 255, 0\.05\)\s*!important;/s);
    // Custom group & pinned group outer wrappers must not paint colored backgrounds over the expanded list
    assert.doesNotMatch(liquidCss, /\.wbo-group:not\(\[data-group-id\^="__"\]\)\s*\{[^}]*background:/s);
    assert.doesNotMatch(liquidCss, /\.wbo-group\[data-group-id="__pinned__"\]\s*\{[^}]*background:/s);

    // 2. Single divider under .wbo-group-header (legacy 0 1px 0 box-shadow suppressed with !important)
    assert.match(liquidCss, /\.wbo-group-header\s*\{[^}]*box-shadow:\s*inset 0 1px 0 var\(--wbo-liquid-rim-top\)\s*!important;/s);

    // 3. Sub-modal backdrop scrim, anti-bleed opaque surface & floating shadow/border in WBO + WEG
    assert.match(liquidCss, /\.wbo-modal-overlay:is\(\.wbo-submodal-overlay:not\(\.wbo-floating-overlay\), \.wbo-prompt-overlay, \.wbo-gm-floating-overlay\)\s*\{[^}]*background:\s*transparent !important;/s);
    assert.doesNotMatch(liquidCss, /\.wbo-modal-overlay:is\([^)]*\)[^}]*rgba\((?:15, 23, 42, 0\.30|0, 0, 0, 0\.55)\)/s);
    assert.match(liquidCss, /:is\(\.wbo-submodal-overlay, \.wbo-prompt-overlay, \.wbo-gm-floating-overlay\) > \.wbo-modal\.wbo-ui-liquid\.wbo-theme-light\s*\{[^}]*border:\s*1px solid color-mix\(in srgb, var\(--wbo-liquid-accent\) 18%, rgba\(15, 23, 42, 0\.16\)\)\s*!important;[^}]*box-shadow:\s*0 24px 60px rgba\(15, 23, 42, 0\.24\)/s);
    assert.match(wegLiquidCss, /\.weg-modal\.weg-ui-liquid\.weg-theme-light \.weg-submodal-host,[\s\S]*?\.weg-submodal-host\s*\{[^}]*background:\s*transparent !important;/s);
    assert.match(wegLiquidCss, /\.weg-modal\.weg-ui-liquid\.weg-theme-light \.weg-submodal-card\s*\{[^}]*border:\s*1px solid color-mix\(in srgb, var\(--weg-liq-accent\) 18%, rgba\(15, 23, 42, 0\.16\)\)\s*!important;/s);

    // 4. Default liquid palette is paper (素雅纸墨) and listed first in LIQUID_PALETTES
    assert.match(settingsJs, /liquidPalette:\s*'paper'/);
    assert.match(palettesJs, /LIQUID_PALETTES\s*=\s*Object\.freeze\(\[\s*\{\s*id:\s*'paper',\s*label:\s*'素雅纸墨'/s);
});
