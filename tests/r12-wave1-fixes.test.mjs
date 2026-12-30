import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('D0: manager header tools menu always portals to modal root and cleans up scroll listeners', async () => {
    const src = read('src/manager-header-tools.js');
    assert.match(src, /is-floating-portal/, 'uses unified modal portal class');
    assert.match(src, /\.wbo-mgr-window-scroll/, 'listens to .wbo-mgr-window-scroll for repositioning');
    assert.doesNotMatch(src, /menu\.style\.fontSize/, 'no inline font-size style on menu');

    const { bindManagerHeaderMenu } = await import('../src/manager-header-tools.js');
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    try {
        const modal = dom.doc.createElement('div');
        modal.className = 'wbo-modal wbo-mgr-modal';
        modal.getBoundingClientRect = () => ({ left: 100, top: 60, right: 900, bottom: 720, width: 800, height: 660 });
        modal.innerHTML = `
            <div class="wbo-mgr-window-scroll">
                <div class="wbo-mgr-header">
                    <div id="wbo-mgr-floating-tools">
                        <div class="wbo-mgr-tools-menu-wrap">
                            <button type="button" class="wbo-mgr-tools-menu-trigger" aria-expanded="false">工具</button>
                            <div class="wbo-mgr-tools-menu" id="wbo-mgr-tools-menu" hidden>
                                <button type="button" data-header-tool="scan">扫描</button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        dom.doc.body.append(modal);
        const btn = modal.querySelector('.wbo-mgr-tools-menu-trigger');
        const menu = modal.querySelector('#wbo-mgr-tools-menu');
        const wrap = modal.querySelector('.wbo-mgr-tools-menu-wrap');
        const winScroll = modal.querySelector('.wbo-mgr-window-scroll');
        btn.getBoundingClientRect = () => ({ left: 600, top: 90, right: 660, bottom: 120, width: 60, height: 30 });
        menu.getBoundingClientRect = () => ({ left: 0, top: 0, right: 160, bottom: 120, width: 160, height: 120 });

        let addedScroll = 0;
        let removedScroll = 0;
        const origAdd = winScroll.addEventListener.bind(winScroll);
        const origRem = winScroll.removeEventListener.bind(winScroll);
        winScroll.addEventListener = (type, fn, opts) => { if (type === 'scroll') addedScroll += 1; return origAdd(type, fn, opts); };
        winScroll.removeEventListener = (type, fn, opts) => { if (type === 'scroll') removedScroll += 1; return origRem(type, fn, opts); };

        const ctrl = bindManagerHeaderMenu(modal);
        ctrl.toggle();
        assert.equal(menu.hidden, false, 'menu opens');
        assert.equal(menu.parentElement, modal, 'menu is always portalled directly to modal root');
        assert.equal(menu.classList.contains('is-floating-portal'), true);
        assert.equal(addedScroll, 1, 'scroll listener attached to .wbo-mgr-window-scroll');

        ctrl.close();
        assert.equal(menu.hidden, true);
        assert.equal(menu.parentElement, wrap, 'menu restores to wrap on close');
        assert.equal(menu.classList.contains('is-floating-portal'), false);
        assert.equal(removedScroll, 1, 'scroll listener removed on close with zero leaks');
        ctrl.dispose();
    } finally {
        dom.restore();
    }
});

test('D0b: worldbook row more-menu includes single-book export using realName only', () => {
    const src = read('src/panel-manager-actions.js');
    assert.match(src, /data-more-act="export-single-book"[\s\S]*?导出/);
    assert.match(src, /case 'export-single-book':[\s\S]*?exportWorldbooksSequentially\(\[book\.realName\]/);
});

test('D1: #WIMultiSelector 0->1 height floor, pure sibling collapse (no :has), and railFit.runNow sync hook', async () => {
    const css = read('styles/10-base-window.css');
    assert.match(css, /#WIMultiSelector\s+\.select2-selection--multiple\s*\{[^}]*min-height:\s*41px;/);
    assert.match(css, /#WIMultiSelector\s+\.select2-selection--multiple\s+\.select2-selection__choice\s*~\s*\.select2-search--inline/);
    assert.match(css, /#WIMultiSelector\s+\.select2-selection--multiple\s+\.select2-selection__rendered:not\(:empty\)\s*~\s*\.select2-search--inline/);

    const dropdownSrc = read('src/native-filter/global-dropdown.js');
    assert.match(dropdownSrc, /railFit\.runNow\(\)/, 'global-dropdown invokes railFit.runNow() on change');

    const { watchGlobalRail } = await import('../src/native-filter/global-rail-fit.js');
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 800 });
    try {
        const root = dom.doc.createElement('div');
        const list = dom.doc.createElement('ul');
        const selection = dom.doc.createElement('span');
        const dropdown = dom.doc.createElement('div');
        root.append(list);
        dom.doc.body.append(root, selection, dropdown);
        let calls = 0;
        const origRect = root.getBoundingClientRect.bind(root);
        root.getBoundingClientRect = () => { calls += 1; return { left: 0, top: 100, right: 300, bottom: 400, width: 300, height: 300 }; };
        list.getBoundingClientRect = () => ({ left: 0, top: 140, right: 300, bottom: 400, width: 300, height: 260 });
        const railFit = watchGlobalRail(root, list, selection, dropdown);
        assert.equal(typeof railFit.runNow, 'function');
        const before = calls;
        railFit.runNow();
        assert.ok(calls > before, 'runNow executes synchronously without waiting for rAF');
        railFit.dispose();
    } finally {
        dom.restore();
    }
});

test('D1b: #WIMultiSelector .select2-selection__clear merges N+1 clear-all into single change and fast path', () => {
    const src = read('src/native-filter.js');
    assert.match(src, /let pendingGlobalClearChange = null;/);
    const gesture = read('src/native-filter/global-clear-gesture.js');
    assert.ok(gesture.includes("closest('.select2-selection__clear')"));
    assert.ok(gesture.includes("if (!button.closest('#WIMultiSelector'))"));
    assert.ok(src.includes('clearGesture.blockOpening(ev.target)'));
    assert.match(src, /selectedOptions[\s\S]*?opt\.selected = false/);
    assert.ok(gesture.includes('guard = { select, record, until: Date.now() + 350 }'));
    assert.match(src, /pendingGlobalClearChange = \{ select, changedAt: Date\.now\(\) \}/);
});

test('D2: picker row hit-area, group header drag restricted to handle, and settings lazy tab mounting', async () => {
    const pickerSrc = read('src/native-filter/picker-controls.js');
    assert.match(pickerSrc, /el\?\.closest\?\.\('\[data-mp-pin\], \[data-pop-pin\]'\)/, 'pin buttons stay isolated');
    assert.match(pickerSrc, /el\?\.closest\?\.\('\.wbo-mp-row'\)/, 'entire row resolves to selection button');

    const managerSrc = read('src/panel-manager.js');
    assert.match(managerSrc, /const groupHandle = target\.closest\('\.wbo-group-drag-handle'\);[\s\S]*?groupHeader\.setAttribute\('draggable', 'true'\)/, 'group header drag only activates from drag handle');
    assert.doesNotMatch(managerSrc, /target\.closest\('\.wbo-group-header\[data-drag-group-id\]'\);\s*\n\s*if \(groupHeader && !target\.closest/, 'group header blank area no longer triggers drag');

    // Runtime check for settings lazy tab mounting
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 800 });
    const panelWindow = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { openSettingsModal } = await import('../src/panel-settings.js');
    const prevCallbacks = panelWindow._callbacks;
    const settings = normalizeSettings({ settingsLastTab: 'appearance' });
    try {
        panelWindow.bindPanelCallbacks({
            getState: () => ({ settings, classification: null }),
            onMutation: async () => {},
        });
        openSettingsModal();
        const appearancePane = dom.doc.querySelector('[data-settings-pane="appearance"]');
        const worldbookPane = dom.doc.querySelector('[data-settings-pane="worldbook"]');
        const advancedPane = dom.doc.querySelector('[data-settings-pane="advanced"]');
        assert.ok(appearancePane.children.length > 0, 'active initial tab is mounted');
        assert.equal(worldbookPane.children.length, 0, 'inactive worldbook tab is lazy (0 children initially)');
        assert.equal(advancedPane.children.length, 0, 'inactive advanced tab is lazy (0 children initially)');

        dom.doc.querySelector('[data-settings-tab="worldbook"]').click();
        assert.ok(worldbookPane.children.length > 0, 'worldbook tab mounts on first click');
        const rememberCb = worldbookPane.querySelector('input[data-setting="rememberDropdownScroll"]');
        assert.ok(rememberCb, 'D3 checkbox exists inside worldbook tab');
        assert.equal(rememberCb.checked, true, 'D3 checkbox defaults to checked');
    } finally {
        panelWindow.bindPanelCallbacks(prevCallbacks);
        panelWindow.closeSubModal({ all: true, force: true });
        dom.restore();
    }
});

test('D3: rememberDropdownScroll defaults true, disables scroll save/restore when false, preserves pill memory', async () => {
    const { normalizeSettings } = await import('../src/core/settings.js');
    assert.equal(normalizeSettings({}).rememberDropdownScroll, true);
    assert.equal(normalizeSettings({ rememberDropdownScroll: false }).rememberDropdownScroll, false);

    const editorSrc = read('src/native-filter/editor-dropdown.js');
    assert.match(editorSrc, /const shouldRememberScroll = \(\) => _latestSettings\?\.rememberDropdownScroll !== false;/);
    assert.match(editorSrc, /decorateGroupItems\(\);\s*\n\s*if \(hasSavedListScroll \|\| hasSavedPillScroll\) \{\s*\n\s*applySavedScrollPositions\(\);/);

    const mobileSrc = read('src/native-filter/mobile-editor-picker.js');
    assert.match(mobileSrc, /const shouldRememberScroll = \(\) => _latestSettings\?\.rememberDropdownScroll !== false;/);

    const globalSrc = read('src/native-filter/global-dropdown.js');
    assert.match(globalSrc, /const rememberScroll = _latestSettings\?\.rememberDropdownScroll !== false;/);
});

test('D4: opaque sticky section head in host palette, native-view geometry cache, and nowrap narrow numeric headers', async () => {
    const baseCss = read('styles/10-base-window.css');
    assert.doesNotMatch(
        baseCss,
        /\.wbo-mp-popover\[data-wbo-palette="host"\]\s+#wbo-mp-list\s+\.wbo-mp-sec-head\s*\{[^}]*background-color:\s*transparent\s*!important/,
        'host palette mobile picker section head must not be transparent'
    );
    assert.match(
        baseCss,
        /\.wbo-mp-popover\[data-wbo-palette="host"\]\s+#wbo-mp-list\s+\.wbo-mp-sec-head\s*\{[^}]*var\(--wbo-shared-head-cover,\s*var\(--wbo-dropdown-head-base,\s*var\(--wbo-bg-elevated\)\)\)\s*!important/
    );

    const nvCss = read('src/entry-groups/native-view.css');
    assert.doesNotMatch(nvCss, /#WIEntryHeaderTitlesPC\s*\{[^}]*background:\s*transparent\s*!important;/, 'R17 D-1: #WIEntryHeaderTitlesPC defers background to host theme');
    assert.match(nvCss, /:is\(\[data-i18n="Depth"\],\s*\[data-i18n="Order"\],\s*\[data-i18n="Trigger %"\]\)[\s\S]*?width:\s*max-content\s*!important;[\s\S]*?white-space:\s*nowrap;/);

    const layoutSrc = read('src/entry-groups/native-view-layout.js');
    assert.match(layoutSrc, /let cachedColumnGeometry = null;/);
    assert.match(layoutSrc, /keepGeometryCache/);
    assert.match(layoutSrc, /cachedColumnGeometry\.clientWidth === list\.clientWidth/);
});
