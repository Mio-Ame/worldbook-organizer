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
    assert.match(css95, /\.wbo-tok-filter-group > button\.wbo-tok-seg:is\(\.is-active, \.is-blue\.is-active, \.is-green\.is-active\)/);

    // 2. Neutral group cards have crisp borders in light & dark liquid glass
    assert.match(css95, /\.wbo-theme-light \.wbo-group:is\(\[data-group-id="__ungrouped__"\], \[data-group-id="__character__"\], \[data-group-id="__current_char__"\]\)[\s\S]*border-color:\s*rgba\(15, 23, 42, 0\.16\) !important;/);
    assert.match(css95, /\.wbo-theme-light \.wbo-group\[data-group-id="__active_global__"\]\s*\{[\s\S]*border-color:\s*color-mix\(/);
    assert.match(css95, /:not\(\.wbo-theme-light\) \.wbo-group:is\(\[data-group-id="__ungrouped__"\], \[data-group-id="__character__"\], \[data-group-id="__current_char__"\]\)[\s\S]*border-color:\s*rgba\(255, 255, 255, 0\.18\) !important;/);

    // 3. 四合一 UI copy updated while preserving 'merged' enum value
    assert.match(settingsJs, /\{\s*id:\s*'merged',\s*label:\s*'四合一按钮'\s*\}/);
    assert.match(settingsJs, /四合一包含组合、排除分组、搜条目和 Token 占用。/);
    assert.doesNotMatch(settingsJs, /三合一/);
});
