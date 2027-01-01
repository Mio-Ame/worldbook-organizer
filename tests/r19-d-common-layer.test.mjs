import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

function stripComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Lightweight CSS block parser that tracks @media nesting and extracts
 * every style rule's selector list and active @media chain.
 */
function parseCssRules(rawCss) {
    const css = stripComments(rawCss);
    const rules = [];
    const stack = [];
    let buf = '';
    for (let i = 0; i < css.length; i++) {
        const ch = css[i];
        if (ch === '{') {
            const header = buf.trim();
            buf = '';
            if (header.startsWith('@media') || header.startsWith('@supports') || header.startsWith('@layer') || header.startsWith('@container')) {
                stack.push({ type: 'at', header });
            } else {
                const mediaChain = stack.filter((s) => s.type === 'at').map((s) => s.header);
                stack.push({ type: 'rule', selector: header, mediaChain, bodyStart: i + 1 });
            }
        } else if (ch === '}') {
            const top = stack.pop();
            if (top && top.type === 'rule') {
                rules.push({
                    selector: top.selector,
                    mediaChain: top.mediaChain,
                    body: buf.trim(),
                });
            }
            buf = '';
        } else {
            buf += ch;
        }
    }
    return rules;
}

const isHoverMedia = (mediaChain) =>
    mediaChain.some((m) => /@media[^{]*hover:\s*hover[^{]*pointer:\s*fine/.test(m));

test('R19-1: universal .wbo-switch-input common layer & checkbox exclusions across all sheets', () => {
    const base = read('styles/10-base-window.css');
    const liquid = read('styles/95-ui-liquid.css');
    const dedup = read('styles/90-stitch-dedup.css');
    const egStyle = read('src/entry-groups/style.css');
    const egLiquid = read('styles/96-entry-groups-liquid.css');
    const diffJs = read('src/panel-stitch-diff.js');

    // All 7 generic checkbox rules in 10-base-window.css exclude .wbo-switch-input
    const baseCheckMatches = base.match(/\.wbo-modal input\[type="checkbox"\]:not\(\.wbo-show-char-checkbox\):not\(\.wbo-acc-toggle-enable\):not\(\.wbo-switch-input\)/g) || [];
    assert.equal(baseCheckMatches.length, 7, '10-base-window.css should exclude .wbo-switch-input on all 7 generic checkbox rules');

    // 10-base-window.css switch rule includes box-sizing & max-width/max-height
    const switchBlock = base.match(/:is\(\.wbo-modal, \.wbo-theme-scope, \.weg-modal\) input\[type="checkbox"\]\.wbo-switch-input:not\(\[hidden\]\)\s*\{([\s\S]*?)\n\}/);
    assert.ok(switchBlock, 'common .wbo-switch-input block must exist');
    assert.match(switchBlock[1], /box-sizing:\s*border-box\s*!important/);
    assert.match(switchBlock[1], /max-width:\s*34px\s*!important/);
    assert.match(switchBlock[1], /max-height:\s*20px\s*!important/);

    // 95-ui-liquid.css replaces attribute whitelist with .wbo-switch-input and uses border-color: transparent
    assert.doesNotMatch(liquid, /\[data-entry-native-button\],\s*\[data-header-tool-toggle\]/);
    assert.match(liquid, /:is\(\.wbo-modal, \.wbo-theme-scope, \.weg-modal\)\.wbo-ui-liquid input\[type="checkbox"\]\.wbo-switch-input:not\(\[hidden\]\)/);
    assert.match(liquid, /border-color:\s*transparent\s*!important/);
    assert.match(liquid, /@supports\s*\(-webkit-touch-callout:\s*none\)/);

    // panel-stitch-diff.js removed wbo-stitch-checkbox from highlight toggle
    assert.doesNotMatch(diffJs, /class="wbo-stitch-checkbox wbo-switch-input"/);
    assert.match(diffJs, /class="wbo-switch-input" data-diff-highlight-toggle/);

    // 90-stitch-dedup.css, entry-groups/style.css, 96-entry-groups-liquid.css exclude .wbo-switch-input
    assert.match(dedup, /\.wbo-diffview-hl-toggle > input\[type="checkbox"\]\.wbo-stitch-checkbox:not\(\.wbo-switch-input\):not\(\[hidden\]\)/);
    assert.equal((egStyle.match(/\.weg-modal input\[type="checkbox"\]:not\(\.wbo-switch-input\):not\(\[hidden\]\)/g) || []).length, 6);
    assert.match(egLiquid, /\.weg-modal\.weg-ui-liquid input\[type="checkbox"\]\.wbo-switch-input:not\(\[hidden\]\)/);
    assert.match(egLiquid, /@supports\s*\(-webkit-touch-callout:\s*none\)/);
});

test('R19-2: label reset drops !important and adds (0,1,1) host-pollution guard + binding card structure', () => {
    const base = read('styles/10-base-window.css');
    const lists = read('styles/20-manager-lists.css');
    const bindingJs = read('src/panel-binding.js');

    const whereLabel = base.match(/:where\(\.wbo-modal label\)\s*\{([\s\S]*?)\n\}/);
    assert.ok(whereLabel, ':where(.wbo-modal label) base reset must exist');
    assert.doesNotMatch(whereLabel[1], /!important/, ':where(.wbo-modal label) must not use !important');

    const plainGuard = base.match(/\.wbo-modal label:where\(:not\(\[class\]\),\s*\.wbo-check-line,\s*\.wbo-switch-line,\s*\.wbo-field,\s*\.wbo-setting-label\)\s*\{([\s\S]*?)\n\}/);
    assert.ok(plainGuard, '(0,1,1) regular text label reset guard must exist');
    assert.doesNotMatch(plainGuard[1], /!important/, 'regular label guard must not use !important');

    assert.match(lists, /\.wbo-modal \.wbo-bind-option-card,\s*\n\.wbo-bind-option-card\s*\{/);
    assert.match(lists, /\.wbo-bind-option-radio\s*\{/);
    assert.match(bindingJs, /wbo-bind-option-radio/);
    assert.match(bindingJs, /aria-checked/);
});

test('R19-3: settings collapse 0px alignment & linear chevron-down (no ASCII triangle)', () => {
    const base = read('styles/10-base-window.css');
    assert.match(base, /\.wbo-settings-tab-pane > details\.wbo-card\.wbo-settings-collapse/);
    const summaryBlock = base.match(/\.wbo-settings-collapse > summary\.wbo-settings-collapse-summary\s*\{([\s\S]*?)\n\}/);
    assert.ok(summaryBlock);
    assert.match(summaryBlock[1], /padding:\s*10px 12px;/);
    const bodyBlock = base.match(/\.wbo-settings-collapse-body\s*\{([\s\S]*?)\n\}/);
    assert.ok(bodyBlock);
    assert.match(bodyBlock[1], /padding:\s*0 12px 10px;/);
    const afterBlock = base.match(/\.wbo-settings-collapse > summary\.wbo-settings-collapse-summary::after\s*\{([\s\S]*?)\n\}/);
    assert.ok(afterBlock);
    assert.doesNotMatch(afterBlock[1], /▸|▾/);
    assert.match(afterBlock[1], /content:\s*""/);
    assert.match(base, /\.wbo-settings-collapse\[open\] > summary\.wbo-settings-collapse-summary::after\s*\{[\s\S]*?rotate\(180deg\)/);
});

test('R19-4: rescue card 6 unified div items with 3 in-place reversible segmented controls & bidirectional sync', () => {
    const settingsJs = read('src/panel-settings.js');
    assert.equal((settingsJs.match(/<div class="wbo-rescue-item" data-rescue-action="/g) || []).length, 6, 'all 6 rescue items must use <div class="wbo-rescue-item">');
    assert.doesNotMatch(settingsJs, /data-rescue-apply=/, 'one-way apply buttons should be replaced by reversible segmented controls');
    assert.match(settingsJs, /data-rescue-seg="dropdownGroupFilterMode"/);
    assert.match(settingsJs, /data-rescue-seg="mobileDropdownWidthMode"/);
    assert.match(settingsJs, /data-rescue-seg="nativeCharTogglePosition"/);
    assert.equal((settingsJs.match(/data-rescue-toggle="/g) || []).length, 3);
    assert.match(settingsJs, /closeAllOpenWorldDropdowns\(\)/);
    assert.match(settingsJs, /clearPendingSearchTimers\(\)/);
});

test('R19-7 & R19-8: directory typography, Contract #1/#2, and static CSS AST :hover + 8-split verification', () => {
    const resp = read('styles/60-responsive-media.css');
    const base = read('styles/10-base-window.css');
    const hub = read('styles/80-quick-hub-picker.css');

    // Contract #1 & directory typography
    assert.match(resp, /\.wbo-dd-context-section\[hidden\]\s*\{[\s\S]*?display:\s*none\s*!important;/);
    assert.match(resp, /\.wbo-dd-context-section:not\(\[hidden\]\)\s*\{/);
    assert.match(resp, /\.wbo-dd-dir-row\s*\{[\s\S]*?font-size:\s*13px;/);
    assert.match(resp, /\.wbo-dd-dir-count\s*\{[\s\S]*?font-size:\s*11\.5px;/);

    // Contract #2 badge centering & .wbo-badge-text
    assert.match(base, /\.wbo-s2-badge > \.wbo-badge-text,\s*\n\.wbo-origin-badge > \.wbo-badge-text\s*\{[\s\S]*?text-overflow:\s*ellipsis;/);
    assert.match(hub, /\.select2-dropdown \.wbo-s2-right \.wbo-s2-badge[\s\S]*?display:\s*inline-flex\s*!important;/);
    assert.doesNotMatch(hub, /\.select2-dropdown \.wbo-s2-right \.wbo-s2-badge[\s\S]*?display:\s*block\s*!important;/);

    // No :not(:hover) on .wbo-mp-row
    assert.doesNotMatch(base, /\.wbo-mp-row:not\(:hover\)/);

    // Static AST check: all list/directory :hover rules in the 6 CSS files are inside @media (hover: hover) and (pointer: fine)
    const targetFiles = [
        'styles/60-responsive-media.css',
        'styles/10-base-window.css',
        'styles/20-manager-lists.css',
        'styles/40-organize-ai.css',
        'styles/50-entry-browser.css',
        'styles/95-ui-liquid.css',
    ];
    const listHoverPattern = /(\.gr-option:hover|\.wbo-dd-dir-row:hover|\.wbo-dd-back-btn:hover|\.wbo-dd-search-all-btn:hover|\.wbo-mp-row[^,{]*:hover|\.wbo-mp-toggle-pill:hover|\.wbo-mp-pin-btn:hover|\.wbo-mp-clear-selection:hover|\.wbo-ext-group-opt[^,{]*:hover|\.wbo-rescue-item:hover|\.wbo-bind-choices[^,{]*:hover|\.wbo-book-row:hover|\.wbo-collapse-summary:hover|\.wbo-preview-entry-head:hover|\.wbo-gm-row:hover|\.wbo-es-entry-sum:hover)/;
    for (const file of targetFiles) {
        const rules = parseCssRules(read(file));
        for (const r of rules) {
            if (listHoverPattern.test(r.selector)) {
                assert.ok(isHoverMedia(r.mediaChain), `${file}: list/dir :hover rule "${r.selector}" must be inside @media (hover: hover) and (pointer: fine)`);
            }
        }
    }

    // Verify all 8 compound-split non-hover states remain OUTSIDE @media (hover: hover)
    const checkOutside = (file, regex, label) => {
        const rules = parseCssRules(read(file));
        const found = rules.some((r) => regex.test(r.selector) && !isHoverMedia(r.mediaChain));
        assert.ok(found, `${file}: ${label} must stay OUTSIDE @media (hover: hover) and (pointer: fine)`);
    };
    checkOutside('styles/60-responsive-media.css', /\.gr-option\.selected,\s*\.wbo-dd-pill\.is-active/, 'split #1 (.gr-option.selected / .wbo-dd-pill.is-active)');
    checkOutside('styles/60-responsive-media.css', /\.wbo-dd-dir-row:focus-visible/, 'split #2a (.wbo-dd-dir-row:focus-visible)');
    checkOutside('styles/60-responsive-media.css', /\.wbo-dd-back-btn:focus-visible/, 'split #2b (.wbo-dd-back-btn:focus-visible)');
    checkOutside('styles/10-base-window.css', /\.wbo-mp-row\.is-multi-row:active/, 'split #3a (.wbo-mp-row.is-multi-row:active)');
    checkOutside('styles/10-base-window.css', /^\.wbo-mp-row:active$/, 'split #3b (.wbo-mp-row:active)');
    checkOutside('styles/10-base-window.css', /#wbo-mp-list \.wbo-mp-row\.is-selected/, 'split #4 (host .wbo-mp-row.is-selected)');
    checkOutside('styles/10-base-window.css', /\.wbo-ext-group-opt:focus-visible/, 'split #5a (.wbo-ext-group-opt:focus-visible)');
    checkOutside('styles/10-base-window.css', /\.wbo-rescue-item:focus-visible/, 'split #5b (.wbo-rescue-item:focus-visible)');
    checkOutside('styles/20-manager-lists.css', /\.wbo-bind-choices > \[role="option"\]:is\(\.is-active, \[aria-selected="true"\]\)/, 'split #6 (.wbo-bind-choices active/selected)');
    checkOutside('styles/50-entry-browser.css', /^\.wbo-star-btn\.is-pinned$/, 'split #7 (.wbo-star-btn.is-pinned)');
});
