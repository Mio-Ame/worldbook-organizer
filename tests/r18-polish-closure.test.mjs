import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('R18 polish #1: .wbo-mp-popover gets 100% opaque shell base in bar-mount and base CSS', () => {
    const barMount = fs.readFileSync('src/native-filter/bar-mount.js', 'utf8');
    const baseCss = fs.readFileSync('styles/10-base-window.css', 'utf8');
    assert.ok(barMount.includes(".wbo-ext-group-popover, .wbo-mp-popover"), 'bar-mount must include .wbo-mp-popover in opaqueShellBase');
    assert.match(baseCss, /\.wbo-mp-popover\[data-wbo-palette="host"\]\s*\{[\s\S]*?--wbo-dropdown-shell-opaque-base/);
});

test('R18 polish #2: drilldown backbar [hidden] guard, external sibling mount, and directory/backbar visual polish', () => {
    const mediaCss = fs.readFileSync('styles/60-responsive-media.css', 'utf8');
    const ctrlJs = fs.readFileSync('src/native-filter/drilldown-controller.js', 'utf8');
    const mobileJs = fs.readFileSync('src/native-filter/mobile-editor-picker.js', 'utf8');
    const groupedJs = fs.readFileSync('src/native-filter/grouped-select-control.js', 'utf8');
    const foreignJs = fs.readFileSync('src/native-filter/foreign-grouper.js', 'utf8');

    assert.match(mediaCss, /\.wbo-dd-group-backbar\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
    assert.ok(mediaCss.includes('font-variant-numeric: tabular-nums'));
    assert.doesNotMatch(ctrlJs, /wbo-dd-dir-(?:lead|dot)/);
    assert.match(ctrlJs, /wbo-dd-dir-count[\s\S]*wbo-dd-dir-chev/);
    assert.ok(ctrlJs.includes('<span>返回</span>'));
    assert.ok(mobileJs.includes('id="wbo-mp-dd-backbar"'));
    assert.ok(!mobileJs.includes('listEl.appendChild(backbar)'));
    assert.ok(groupedJs.includes('id="wbo-pop-dd-backbar"'));
    assert.ok(!groupedJs.includes('listEl.appendChild(backbar)'));
    assert.ok(foreignJs.includes('listParent.insertBefore(offState.backbarEl, list)'));
});

test('R18 polish #3: entry-groups switch uses currentColor color-mix tracks and pure white thumb', () => {
    const nativeCss = fs.readFileSync('src/entry-groups/native-view.css', 'utf8');
    assert.ok(nativeCss.includes('color-mix(in srgb, currentColor 34%, transparent)'));
    assert.ok(nativeCss.includes('var(--wbo-sw-track-on, var(--wbo-switch-on-bg, var(--weg-native-sw-on)))'));
    assert.ok(nativeCss.includes('background: #ffffff;'));
    assert.equal(nativeCss.includes('#2f7d6e'), false);
    assert.doesNotMatch(nativeCss, /\.weg-native-entry-track\s*>\s*span\s*\{[^}]*#1c1e22/);
});

test('R18 polish #4: topbar char/ext slot sits right-aligned next to quick-actions and inherits currentColor', () => {
    const baseCss = fs.readFileSync('styles/10-base-window.css', 'utf8');
    const quickJs = fs.readFileSync('src/panel-quick-view.js', 'utf8');
    assert.match(baseCss, /\.wbo-topbar-char-slot\s*\{[\s\S]*?margin-left:\s*auto;/);
    assert.ok(baseCss.includes('.wbo-topbar-char-slot:not(:empty) + .wbo-wi-quick-actions'));
    assert.ok(baseCss.includes('.wbo-topbar-char-slot > .wbo-native-char-btn'));
    assert.ok(baseCss.includes('.wbo-topbar-char-slot > .wbo-ext-group-trigger'));
    assert.ok(quickJs.includes("const inTopbar = targetHost.classList?.contains('wbo-topbar-char-slot');"));
});

test('R18 polish #5 & #6: 6 settings tabs, mobile flex 1 0 auto, full-width 3-seg, interactive rescue cards with Toast', () => {
    const settingsJs = fs.readFileSync('src/panel-settings.js', 'utf8');
    const baseCss = fs.readFileSync('styles/10-base-window.css', 'utf8');
    assert.ok(settingsJs.includes("const SETTINGS_TAB_IDS = ['appearance', 'dropdown', 'groups', 'organize', 'data', 'advanced'];"));
    assert.ok(settingsJs.includes('wbo-setting-stack-row'));
    assert.ok(settingsJs.includes('wbo-mode-group wbo-seg-track wbo-seg-full'));
    assert.equal((settingsJs.match(/class="wbo-rescue-item"/g) || []).length, 6);
    assert.ok(!settingsJs.includes("showToast('success', toastMsg)"));
    assert.ok(baseCss.includes('.wbo-rescue-title'));
    assert.ok(baseCss.includes('.wbo-rescue-desc'));
    assert.ok(baseCss.includes('.wbo-rescue-state'));
    assert.match(baseCss, /@media \(max-width: 680px\)\s*\{[\s\S]*?#wbo-settings-tabs \.wbo-tab\s*\{[\s\S]*?flex:\s*1 0 auto;/);
});
