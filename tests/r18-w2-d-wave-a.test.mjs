import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    BOOK_MORE_ACTIONS,
    DRILLDOWN_FILTER_MODE_LABEL,
    DROPDOWN_GROUP_FILTER_MODE_LABELS,
} from '../src/core/settings.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

test('R18W2 D-A1: control semantics (.wbo-switch-input), :has( <= 42, and mask-image cleanup', () => {
    const baseCss = read('styles/10-base-window.css');
    const liquidCss = read('styles/95-ui-liquid.css');
    const entryBrowserCss = read('styles/50-entry-browser.css');
    const replaceCss = read('styles/81-character-replace.css');
    const wegCss = read('src/entry-groups/style.css');
    const quickHubCss = read('styles/80-quick-hub-picker.css');
    const listsCss = read('styles/20-manager-lists.css');

    // Unified .wbo-switch-input replaces legacy attribute whitelist & :has() rules
    assert.match(baseCss, /\.wbo-switch-input:not\(\[hidden\]\)/);
    assert.match(liquidCss, /\.wbo-switch-input/);
    assert.doesNotMatch(baseCss, /input\[type="checkbox"\]:is\(\[data-setting\],\s*\[data-entry-native-button\]/);

    // 6 unconditional horizontal mask-image clips removed across 4 files
    assert.doesNotMatch(baseCss, /#wbo-mp-pills[\s\S]{0,120}mask-image:/);
    assert.doesNotMatch(baseCss, /#wbo-pop-pills[\s\S]{0,120}mask-image:/);
    assert.doesNotMatch(baseCss, /#wbo-settings-tabs \.wbo-tabs,\s*#wbo-mgr-pills[\s\S]{0,120}mask-image:/);
    assert.doesNotMatch(entryBrowserCss, /\.wbo-preview-group-pills[\s\S]{0,120}mask-image:/);
    assert.doesNotMatch(replaceCss, /\.wbo-greeting-filters,\s*\.wbo-settings-filters[\s\S]{0,120}mask-image:/);
    assert.doesNotMatch(wegCss, /\.weg-quick-filters,\s*\.weg-group-nav-list[\s\S]{0,120}mask-image:/);

    // Unified compact pill expand button without hard box-shadow
    assert.match(quickHubCss, /\.wbo-pill-expand-btn/);
    assert.doesNotMatch(listsCss, /\.wbo-pill-expand-btn\s*\{[^}]*box-shadow:\s*0 2px 6px/);

    // Non-protected CSS :has( count <= 42
    const protectedCss = new Set(['styles/30-dropdown-select2.css', 'styles/31-editor-dropdown.css']);
    let hasCount = 0;
    for (const dir of ['styles', 'src/entry-groups']) {
        for (const name of fs.readdirSync(path.join(ROOT, dir))) {
            if (!name.endsWith('.css')) continue;
            const rel = `${dir}/${name}`;
            if (protectedCss.has(rel)) continue;
            hasCount += (read(rel).match(/:has\(/g) || []).length;
        }
    }
    assert.ok(hasCount <= 42, `Expected non-protected CSS :has( <= 42, got ${hasCount}`);
});

test('R18W2 D-A1: settings IA cleanup, unified copy, pinnable actions, and touch slider hit area', () => {
    const settingsJs = read('src/panel-settings.js');
    const baseCss = read('styles/10-base-window.css');
    const liquidCss = read('styles/95-ui-liquid.css');

    // Unified copy constants
    assert.equal(DRILLDOWN_FILTER_MODE_LABEL, '分组目录');
    assert.equal(DROPDOWN_GROUP_FILTER_MODE_LABELS.drilldown, '分组目录');
    assert.doesNotMatch(settingsJs, /二级钻取|常见症状快速调优|工具 ▾/);
    assert.match(settingsJs, /痛点解决/);
    assert.match(settingsJs, /wbo-inline-icon-ref/);

    // Removed settings search & redundant shortcut select; added collapsible low-freq sections & toggle pills
    assert.doesNotMatch(settingsJs, /wbo-settings-search-input|applySettingsSearch/);
    assert.doesNotMatch(settingsJs, /data-setting-select="managerBookShortcut"/);
    assert.match(settingsJs, /wbo-settings-collapse/);
    assert.match(settingsJs, /wbo-toggle-pill-group/);
    assert.match(settingsJs, /wbo-more-pin-btn/);

    // Pinnable actions updated in BOOK_MORE_ACTIONS
    const unbind = BOOK_MORE_ACTIONS.find((a) => a.id === 'unbind-book-from-character');
    const split = BOOK_MORE_ACTIONS.find((a) => a.id === 'split-embedded-book');
    assert.equal(unbind?.pinnable, true);
    assert.equal(split?.pinnable, true);

    // Touch range slider hit area expanded without duplicate thumb selectors
    assert.match(baseCss, /height:\s*36px;/);
    assert.match(baseCss, /touch-action:\s*none;/);
    assert.doesNotMatch(liquidCss, /data-wbo-ios-blur="on"/);
    assert.match(liquidCss, /@supports \(-webkit-touch-callout: none\)[\s\S]*?backdrop-filter:\s*none !important;/);

    // M-21 copy & quick exclusions footer placement
    const searchResJs = read('src/panel-search-results.js');
    assert.match(searchResJs, /进入聊天/);
    assert.doesNotMatch(searchResJs, /角色聊天/);
    const qeJs = read('src/panel-quick-exclusions.js');
    assert.match(qeJs, /data-qe-follow-switch/);
});

test('R18W2 D-A2: Contracts 1-4, dark custom group tint, binding modal, favorite library, single-pill & native-view polish', () => {
    const respCss = read('styles/60-responsive-media.css');
    const baseCss = read('styles/10-base-window.css');
    const liquidCss = read('styles/95-ui-liquid.css');
    const listsCss = read('styles/20-manager-lists.css');
    const nativeCss = read('src/entry-groups/native-view.css');
    const quickViewJs = read('src/panel-quick-view.js');
    const mgrListJs = read('src/panel-manager-list.js');
    const bindJs = read('src/panel-binding.js');
    const favLibJs = read('src/panel-favorite-library.js');
    const accJs = read('src/entry-accordion.js');
    const stitchJs = read('src/panel-stitch.js');
    const mgrJs = read('src/panel-manager.js');

    // Contract 1 (M-03) & Contract 2 (M-07) & M-04
    assert.match(respCss, /var\(--wbo-dropdown-shell-opaque-base,\s*var\(--wbo-dropdown-head-base,\s*var\(--wbo-dropdown-base,\s*#212226\)\)\)/);
    assert.match(respCss, /\[data-wbo-sampled-tone="light"\] \.wbo-dd-group-backbar[\s\S]*?#f2f2ef/);
    assert.doesNotMatch(respCss, /\.wbo-dd-dir-lead\b|\.wbo-dd-dir-dot\b/);
    assert.match(respCss, /\.is-drilldown-dir \.select2-results__options/);
    assert.match(respCss, /\.is-drilldown-group \.wbo-dd-dir-list/);

    // M-05 topbar controls wrapper
    assert.match(baseCss, /\.wbo-wi-topbar-controls\s*\{[\s\S]*?margin-left:\s*auto;/);
    assert.match(quickViewJs, /ensureTopbarControls/);

    // M-15 single-pill hides expand arrow
    assert.match(mgrListJs, /pills\.children\.length > 1 && pills\.clientWidth > 0 && pills\.scrollWidth > pills\.clientWidth/);

    // M-16 binding modal + Contract 3 + no double box + no fieldset cut-through
    assert.match(liquidCss, /\.wbo-bind-combo \*/);
    assert.match(listsCss, /\.wbo-bind-card img\s*\{[\s\S]*?object-position:\s*center 20% !important;/);
    assert.match(bindJs, /openCharacterByAvatar/);
    assert.match(bindJs, /data-bind-help-toggle/);
    assert.match(bindJs, /data-bind-option-card/);
    assert.match(bindJs, /extraBooks/);
    assert.doesNotMatch(bindJs, /<fieldset/);

    // M-17 favorite picker liquid unlock + Favorite Library modal (Contract 4)
    assert.doesNotMatch(liquidCss, /\.wbo-stitch-fav-picker \*/);
    assert.match(favLibJs, /listFavoriteLibraryEntries/);
    assert.match(favLibJs, /openWorldbookStitchModal\(\{\s*leftKind:\s*'favorites',\s*stack:\s*true\s*\}\)/);
    assert.match(accJs, /openFavoriteLibraryModal/);
    assert.match(stitchJs, /openFavoriteLibraryModal/);
    assert.doesNotMatch(stitchJs, /工具 ▾/);
    assert.match(mgrJs, /data-action="open-favorite-library"/);

    // M-19 -> Apple Scheme B dark custom group header (100% opaque neutral charcoal, 0% tint) + left 3x14px accent bar + hide dark dot
    assert.match(liquidCss, /:not\(\.wbo-theme-light\) \.wbo-group:not\(\[data-group-id\^="__"\]\) \.wbo-group-header\s*\{[\s\S]*?--wbo-liquid-sticky-tint:\s*0%;/);
    assert.doesNotMatch(liquidCss, /:not\(\.wbo-theme-light\) \.wbo-group:not\(\[data-group-id\^="__"\]\) \.wbo-group-header \.wbo-group-title-dot/);
    assert.match(baseCss, /\.wbo-modal\[data-wbo-palette="host"\]\.wbo-theme-dark \.wbo-group:not\(\[data-group-id\^="__"\]\) \.wbo-group-header/);

    // M-20 native-view count hit-zone & high-contrast switch track
    assert.match(nativeCss, /\.weg-native-group-disclosure > span:not\(\.weg-native-group-count\)/);
    assert.match(nativeCss, /\.weg-native-group-disclosure > \.weg-native-group-count\s*\{[\s\S]*?margin-inline-start:\s*auto;/);
    assert.match(nativeCss, /var\(--wbo-sw-track-on, var\(--wbo-switch-on-bg, var\(--weg-native-sw-on\)\)\)/);
});

test('R18W2 C×D Integration: Contracts 1-4 align across C-A1/C-A2 providers and D-A2 consumers', () => {
    const barMountJs = read('src/native-filter/bar-mount.js');
    const drilldownJs = read('src/native-filter/drilldown-controller.js');
    const respCss = read('styles/60-responsive-media.css');
    const hostJs = read('src/host.js');
    const bindJs = read('src/panel-binding.js');
    const favStoreJs = read('src/favorite-store.js');
    const favLibJs = read('src/panel-favorite-library.js');
    const nativeJs = read('src/entry-groups/native-view.js');
    const nativeCss = read('src/entry-groups/native-view.css');

    // Contract 1: opaque shell base + sampled light tone
    assert.match(barMountJs, /--wbo-dropdown-shell-opaque-base/);
    assert.match(barMountJs, /data-wbo-sampled-tone/);
    assert.match(respCss, /--wbo-dropdown-shell-opaque-base/);
    assert.match(respCss, /\[data-wbo-sampled-tone="light"\] \.wbo-dd-group-backbar/);

    // Contract 2: drilldown host state classes
    assert.match(drilldownJs, /classList\.toggle\('is-drilldown-dir'/);
    assert.match(drilldownJs, /classList\.toggle\('is-drilldown-group'/);
    assert.match(respCss, /\.is-drilldown-dir \.select2-results__options/);
    assert.match(respCss, /\.is-drilldown-group \.wbo-dd-dir-list/);

    // Contract 3: character binding extended details & jump
    assert.match(hostJs, /export async function inspectCharacterWorldbookBinding[\s\S]*?extraBooks:[\s\S]*?description:[\s\S]*?creatorNotes:[\s\S]*?tags:/);
    assert.match(hostJs, /export async function openCharacterByAvatar/);
    assert.match(bindJs, /openCharacterByAvatar/);
    assert.match(bindJs, /card\.extraBooks/);
    assert.match(bindJs, /card\.creatorNotes/);
    assert.match(bindJs, /card\.description/);
    assert.match(bindJs, /card\.tags/);

    // Contract 4: favorite library direct named imports & internal-book filter
    assert.match(favStoreJs, /export async function listFavoriteLibraryEntries/);
    assert.match(favStoreJs, /export async function writeFavoriteEntriesToWorldbook/);
    assert.match(favLibJs, /import \{ listFavoriteLibraryEntries \} from '\.\/favorite-store\.js';/);
    assert.doesNotMatch(favLibJs, /wbo-fav-lib-writebar|data-fav-lib-close|data-fav-lib-status/);

    // M-20: native group count inside disclosure hit-zone
    assert.match(nativeJs, /button\.append\(count\);/);
    assert.match(nativeCss, /\.weg-native-group-disclosure > span:not\(\.weg-native-group-count\)/);
    assert.match(nativeCss, /\.weg-native-group-disclosure > \.weg-native-group-count/);
});
