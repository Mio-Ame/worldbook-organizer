import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('filter bar disposers and lifecycle cleanup hooks are wired across dropdown surfaces', () => {
    const nativeFilter = read('src/native-filter.js') + read('src/native-filter/dropdown-bar.js') + read('src/native-filter/runtime-state.js') + read('src/native-filter/enhanced-theme.js');
    const editorDropdown = read('src/native-filter/editor-dropdown.js');
    const desktopExtras = read('src/native-filter/desktop-extras.js');
    const enhancedPopover = read('src/native-filter/enhanced-popover.js');
    const enhancedObserver = read('src/native-filter/enhanced-observer-utils.js');

    assert.match(nativeFilter, /container\._wboPresetFilterBarDispose = built\.dispose/);
    assert.match(nativeFilter, /function clearEnhancedPresetGroups[\s\S]{0,240}container\._wboPresetFilterBarDispose\?\.\(\)/);
    assert.match(editorDropdown, /disposeFilterBar = built\.dispose/);
    assert.match(editorDropdown, /try \{ disposeFilterBar\?\.\(\); \}[\s\S]{0,120}filterBar\?\.remove\(\)/);
    assert.match(editorDropdown, /const onSearchDiag = \(\) => pushDiagAction\('search-editor'\)/);
    assert.match(editorDropdown, /searchBinding = bindDebouncedImeSearch\(searchInput, term => \{\s*onSearchDiag\(\)/);
    assert.match(editorDropdown, /searchBinding\?\.dispose\(\)/);
    assert.match(desktopExtras, /results\.querySelectorAll\(':scope > li'\)\.forEach\(\(li\) => \{\s*if \(li instanceof HTMLElement\) li\.style\.display = '';/);
    assert.match(desktopExtras, /try \{ built\.dispose\?\.\(\); \}[\s\S]{0,80}barEl\.remove\(\)/);
    assert.match(enhancedPopover, /containerEl\._wboFilterBarDispose = built\.dispose/);
    assert.match(enhancedPopover, /try \{ containerEl\._wboFilterBarDispose\?\.\(\); \}[\s\S]{0,160}querySelectorAll\('\.wbo-pop-filter-bar'\)/);
    assert.match(enhancedObserver, /try \{ container\._wboFilterBarDispose\?\.\(\); \}[\s\S]{0,100}delete container\._wboFilterBarDispose/);
    assert.match(enhancedObserver, /try \{ container\._wboPresetFilterBarDispose\?\.\(\); \}[\s\S]{0,100}delete container\._wboPresetFilterBarDispose/);

    assert.match(nativeFilter, /const _activeGlobalSyncDisposers = new Set\(\)/);
    assert.match(nativeFilter, /for \(const dispose of \[\.\.\._activeGlobalSyncDisposers\]\)[\s\S]{0,140}dispose\(\)/);
    assert.match(enhancedPopover, /disposeGlobalSync\._wboContainer = containerEl/);
    assert.match(enhancedPopover, /_activeGlobalSyncDisposers\.add\(disposeGlobalSync\)/);
    assert.match(enhancedPopover, /_activeGlobalSyncDisposers\.delete\(disposeGlobalSync\)/);

    assert.match(nativeFilter, /export function cancelPendingSurfaceRefresh\(\)[\s\S]{0,220}cancelAnimationFrame\(_surfaceRefreshFrame\)/);
    assert.match(nativeFilter, /export function stopNativeObservers\(\{ nativeOnly = false \} = \{\}\)[\s\S]{0,500}cancelPendingSurfaceRefresh\(\)/);
    assert.match(enhancedObserver, /cancelPendingSurfaceRefresh\(\)/);
});

test('restoreBorrowedPopover restores the list host, removes the search panel, and releases disposers', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const { restoreBorrowedPopover, hideBorrowedDisplay } = await import('../src/native-filter/enhanced-observer-utils.js');
    try {
        const container = dom.doc.createElement('div');
        container.className = 'gr-container-enhanced';
        dom.doc.body.appendChild(container);
        const listHost = dom.doc.createElement('div');
        listHost.className = 'gr-options-container';
        listHost.style.display = 'flex';
        container.appendChild(listHost);
        hideBorrowedDisplay(listHost, container);
        const panel = dom.doc.createElement('div');
        panel.className = 'wbo-enhanced-search-panel is-in-flow';
        container.appendChild(panel);
        container.classList.add('wbo-enhanced-searching');
        container._wboSearchPanel = panel;
        container._wboSearchPanelListHost = listHost;
        container._wboSearchPanelMount = container;
        let disconnected = 0;
        container._wboSearchPanelWatcher = { disconnect() { disconnected += 1; } };
        const calls = { filter: 0, preset: 0, global: 0 };
        container._wboFilterBarDispose = () => { calls.filter += 1; };
        container._wboPresetFilterBarDispose = () => { calls.preset += 1; };
        container._wboDisposeGlobalSync = () => { calls.global += 1; };
        const onPin = () => {};
        container._wboOnPinChanged = onPin;

        restoreBorrowedPopover(container);

        assert.deepEqual(calls, { filter: 1, preset: 1, global: 1 });
        assert.equal(disconnected, 1, 'search-panel watcher disconnects on restore');
        assert.equal(container._wboSearchPanelWatcher, null);
        assert.equal(container._wboSearchPanel, null);
        assert.equal(container._wboSearchPanelListHost, null);
        assert.equal(container._wboSearchPanelMount, null);
        assert.equal(container._wboFilterBarDispose, undefined);
        assert.equal(container._wboPresetFilterBarDispose, undefined);
        assert.equal(container._wboDisposeGlobalSync, undefined);
        assert.equal(container._wboOnPinChanged, undefined);
        assert.equal(listHost.style.getPropertyValue('display'), 'flex', 'original borrowed listHost display is restored');
        assert.equal(panel.isConnected, false, 'residual search panel node is removed');
        assert.equal(container.classList.contains('wbo-enhanced-searching'), false);
    } finally {
        dom.restore();
    }
});

test('enhanced search panel cleanup and fallback mount classes are guarded', () => {
    const enhancedPopover = read('src/native-filter/enhanced-popover.js');
    const enhancedObserver = read('src/native-filter/enhanced-observer-utils.js');
    assert.match(enhancedPopover, /panel\.className = 'wbo-enhanced-search-panel';/);
    assert.match(enhancedPopover, /if \(listParent\) \{\s*panel\.classList\.add\('is-in-flow'\)/);
    assert.match(enhancedPopover, /\} else \{\s*panel\.classList\.remove\('is-in-flow'\)/);
    assert.match(enhancedPopover, /if \(viewport\?\.addEventListener\) \{\s*listenPanel\(viewport, 'resize', (?:schedulePositionEnhancedSearchPanel|positionEnhancedSearchPanel)\);\s*listenPanel\(viewport, 'scroll', (?:schedulePositionEnhancedSearchPanel|positionEnhancedSearchPanel)\);/);
    assert.match(enhancedPopover, /containerEl\._wboRemoveSearchPanel = removeEnhancedSearchPanel/);
    assert.match(enhancedObserver, /container\._wboRemoveSearchPanel\?\.\(\)/);
    assert.match(enhancedObserver, /restoreBorrowedDisplay\(searchPanelHost\)/);
});

test('narrow-screen and iOS backdrop CSS compatibility patches are scoped correctly', () => {
    const responsive = read('styles/60-responsive-media.css');
    const baseWindow = read('styles/10-base-window.css');
    const select2 = read('styles/30-dropdown-select2.css');
    const quickExclusions = read('styles/82-quick-exclusions.css');
    const entryGroupsStyle = read('src/entry-groups/style.css');
    const entryGroupsBrowser = read('tests/entry-groups.browser.mjs');
    const barMount = read('src/native-filter/bar-mount.js');
    const grouped = read('src/native-filter/grouped-select-control.js');

    const promptBlock = responsive.match(/\.wbo-prompt-modal\s*\{([\s\S]*?)\n\s{4}\}/);
    assert.ok(promptBlock);
    assert.match(promptBlock[1], /min-width:\s*0 !important;/);
    const autoHeightBlock = responsive.match(/\.wbo-modal\.is-auto-height:not\(\.wbo-es-window\)\s*\{([\s\S]*?)\}/);
    assert.ok(autoHeightBlock);
    assert.match(autoHeightBlock[1], /min-width:\s*0 !important;/);

    assert.doesNotMatch(baseWindow, /@supports \(backdrop-filter: blur\(1px\)\)\s*\{/);
    assert.doesNotMatch(select2, /@supports \(backdrop-filter: blur\(1px\)\)\s*\{/);
    assert.match(baseWindow, /@supports \(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\) \{/);
    assert.equal((select2.match(/@supports \(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\) \{/g) || []).length, 4,
        'group-head material, dropdown shell glass, third-party host surface and lightweight control resets use the combined supports guard');
    assert.match(barMount, /style\.webkitBackdropFilter/);
    assert.match(grouped, /style\.webkitBackdropFilter/);

    const iosBlocks = quickExclusions.match(/@supports \(-webkit-touch-callout: none\)[\s\S]*?\n\}/g) || [];
    assert.equal(iosBlocks.length, 1);
    const iosBlock = iosBlocks[0];
    assert.match(iosBlock, /\.wbo-book-more-popover/);
    assert.match(iosBlock, /\.wbo-vis-popover/);
    assert.match(iosBlock, /\.wbo-qhub-popover/);
    assert.match(iosBlock, /var\(--wbo-dropdown-shell-opaque-base, var\(--wbo-modal-host-bg, var\(--wbo-bg/);
    assert.match(quickExclusions, /@media \(pointer: coarse\)[\s\S]{0,2200}wbo-book-more-popover[\s\S]{0,2200}var\(--wbo-dropdown-shell-opaque-base/);

    const entryGroupsMobile = entryGroupsStyle.match(/@media \(max-width: 767px\), \(pointer: coarse\) \{([\s\S]*?)\n\}/);
    assert.ok(entryGroupsMobile);
    assert.match(entryGroupsMobile[1], /\.weg-modal select,/);
    assert.match(entryGroupsMobile[1], /font-size:\s*13px !important;/);
    assert.match(entryGroupsBrowser, /assert\.deepEqual\(size, \[36, '13px'\]\)/);
});

test('dropdown empty hints share the aligned subtle empty-state styling', () => {
    const select2 = read('styles/30-dropdown-select2.css');
    const block = select2.match(/\[data-wbo-mirror-sig\] \.wbo-dd-empty,\s*\.select2-dropdown \.wbo-dd-empty,\s*\[data-wbo-editor-pin-empty\] \{\s*([\s\S]*?)\n\}/);
    assert.ok(block, 'empty hint selector must cover mirror, global/editor Select2 and editor pin-empty states');
    const body = block[1];
    assert.match(body, /padding:\s*8px 12px 8px 24px;/);
    assert.match(body, /font-size:\s*0\.9em;/);
    assert.match(body, /line-height:\s*1\.4;/);
    assert.match(body, /list-style:\s*none;/);
    assert.match(body, /opacity:\s*0\.62;/);
    assert.match(body, /pointer-events:\s*none;/);
});

test('low-contrast checkbox outlines apply identically to checked and unchecked boxes', () => {
    const select2 = read('styles/30-dropdown-select2.css');
    const block = select2.match(/\/\* Boost detected low-contrast[\s\S]*?\/\* 267:/);
    assert.ok(block, 'unchecked outline block must exist');
    const css = block[0];
    assert.match(css, /checked and unchecked boxes alike/i);
    assert.match(css, /\[data-wbo-unchecked-before\][^\n]*::before/);
    assert.match(css, /\[data-wbo-unchecked-after\][^\n]*::after/);
    assert.match(css, /\[data-wbo-unchecked-control\][^\n]*input\[type="checkbox"\]/);
    assert.match(css, /\[data-wbo-unchecked-control\][^\n]*\[role="checkbox"\]/);
    assert.doesNotMatch(css, /:not\(\[aria-selected="true"\]\)/);
    assert.doesNotMatch(css, /:not\(:checked\)/);
    assert.doesNotMatch(css, /aria-checked="false"/);
});

test('mobile and grouped pickers apply the host font synchronously before heavy refresh', () => {
    const mobilePicker = read('src/native-filter/mobile-editor-picker.js');
    const grouped = read('src/native-filter/grouped-select-control.js');
    assert.match(mobilePicker, /popover\._wboRefreshSurface = releasePopoverSurface\.refresh;\s*const initialFont = syncWorldbookPickerFont\(popover, selectEl\);\s*if \(initialFont && triggerEl\.style\.fontFamily !== initialFont\) triggerEl\.style\.fontFamily = initialFont;/);
    assert.match(mobilePicker, /deferInitialRefresh: true/);
    assert.match(grouped, /popover\._wboRefreshSurface = disposePopoverSurface\.refresh;\s*const initialFont = syncWorldbookPickerFont\(popover, selectEl\);\s*if \(initialFont && trigger\.style\.fontFamily !== initialFont\) trigger\.style\.setProperty\('font-family', initialFont, 'important'\);/);
    const openBody = grouped.match(/const openPopover = \(\) => \{([\s\S]*?)\n    trigger\.addEventListener\('click'/);
    assert.ok(openBody, 'openPopover body found');
    const fontIndex = openBody[1].indexOf('const initialFont = syncWorldbookPickerFont(popover, selectEl);');
    const renderPillsIndex = openBody[1].lastIndexOf('renderPills();');
    const renderListIndex = openBody[1].indexOf('renderList();', renderPillsIndex);
    assert.ok(fontIndex >= 0 && renderPillsIndex > fontIndex && renderListIndex > fontIndex,
        'font sync runs before the picker renders/shows its list');
});
