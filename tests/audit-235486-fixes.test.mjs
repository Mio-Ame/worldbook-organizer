import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('audit 2.35.486 P0-1/P2-1: observer-less dropdown surfaces stay caller-owned and keep host backdrop material', () => {
    const bar = read('src/native-filter/bar-mount.js');
    assert.doesNotMatch(bar, /suppressBackdrop|isLowMemMobile/);
    assert.match(bar, /setStyleIfChanged\(root, '--wbo-dropdown-head-backdrop', listBackdrop \|\| rowBackdrop \|\| 'none'\);/);
    assert.match(bar, /const cappedShellBackdrop = capDropdownBackdrop\(shellBackdrop\) \|\| 'none';/);
    assert.match(bar, /setStyleIfChanged\(root, '--wbo-dropdown-shell-backdrop', cappedShellBackdrop\);/);
    assert.match(bar, /setStyleIfChanged\(root, '--wbo-dropdown-list-backdrop', listBackdrop \|\| 'none'\);/);
    assert.match(bar, /if \(observe\) activeDropdownSurfaces\.add\(dispose\);/);

    const quick = read('src/panel-quick-view.js');
    assert.match(quick, /const disposeQuickHubSurface = ensureDropdownSurface\(pop, qhubBodyEl, syncOpaqueFallback,/);
    assert.match(quick, /reference: \(\) => createHostWorldbookSurfaceReference\(anchorEl, \{ targetKind: 'qhub' \}\),\s*opaqueShellBase: true,\s*observe: false,/);
    assert.match(quick, /_modalWindowCleanupMap\.set\(pop, \(\) => \{\s*pop\.removeAttribute\('data-wbo-qhub-opaque-fallback'\);\s*disposeQuickHubSurface\(\);\s*\}\);/);
    assert.match(quick, /if \(prevAnchorId === nextAnchorId\) \{\s*closeGroupVisibilityPopover\(\);\s*return;\s*\}/);

    const windowSource = read('src/panel-window.js');
    const closeBlock = windowSource.slice(
        windowSource.indexOf('function closeGroupVisibilityPopover()'),
        windowSource.indexOf('/** @type {WeakMap<HTMLElement, () => void>} */'),
    );
    assert.match(closeBlock, /for \(const overlay of \[visibilityPopover, quickExcludeBackdrop, searchOptsBackdrop\]\)/);
    assert.match(closeBlock, /cleanupOverlayWindowControls\(overlay\);\s*overlay\.remove\(\);/);
});

test('audit 2.35.486 P0-2: closing the manager drops minimized DOM snapshots and pending search timer', () => {
    const manager = read('src/panel-manager.js');
    const closeStart = manager.indexOf('function closeManagerModal()');
    const closeBlock = manager.slice(
        closeStart,
        manager.indexOf('\n}', closeStart),
    );
    assert.match(closeBlock, /_managerMinimized = false;\s*[\s\S]*_minimizedScrollSnapshots = \[\];\s*clearTimeout\(_mgrSearchTimer\);\s*_mgrSearchTimer = null;\s*syncRestorePill\(\);/);
});

test('audit 2.35.486 P1-2: remaining stitch single-side operations avoid whole-window render', () => {
    const stitch = read('src/panel-stitch.js');
    const between = (start, end) => stitch.slice(stitch.indexOf(start), stitch.indexOf(end, stitch.indexOf(start)));

    const toggle = between('async function toggleEntryEnabledInPlace(', 'async function handleBatchToggleSelectedEnabled(');
    assert.doesNotMatch(toggle, /render\(\{/);
    assert.match(toggle, /refreshPaneList\('left'\);\s*refreshPaneList\('right'\);/);
    assert.match(toggle, /refreshPaneList\(side\);\s*syncPaneDraftUi\('left'\);/);

    const jump = between('function jumpToSyntaxIssue(', 'function ensurePaneListDelegation(');
    assert.doesNotMatch(jump, /render\(\{/);
    assert.match(jump, /state\[side \+ 'Expanded'\]\.add\(key\);\s*refreshPaneDom\(side\);/);

    const delegation = between('function ensurePaneListDelegation(', '    function bindPaneListRowEvents(');
    const presetSwitch = delegation.slice(
        delegation.indexOf("const groupSwitch = target.closest('[data-preset-group-switch]');"),
        delegation.indexOf("const groupToggle = target.closest('[data-group-toggle]');"),
    );
    assert.doesNotMatch(presetSwitch, /render\(\{/);
    assert.match(presetSwitch, /refreshPaneDom\(side\);\s*restorePaneScroll\(side\);/);

    assert.match(stitch, /function toggleCreateEntrySide\(side\)[\s\S]*?refreshPaneDom\(side\);/);
    assert.match(stitch, /wrap\?\.classList\.toggle\('is-expanded', expanded\);/);
    assert.match(stitch, /closeToolbox\(\);\s*refreshPaneList\(tbSide\);/);
    assert.doesNotMatch(stitch, /state\.createEntrySide = state\.createEntrySide === side \? null : side;\s*render\(\{ preserveScroll: true \}\);/);
});

test('audit 2.35.486 P1-15/P2-9: card actions use soft/ghost hierarchy and dark overrides follow theme class', () => {
    const base = read('styles/10-base-window.css');
    assert.match(base, /\.wbo-btn\.wbo-btn-soft-primary\s*\{[^}]*color-mix\(in srgb, var\(--wbo-accent\) 12%, var\(--wbo-surface\)\)/);
    assert.match(base, /\.wbo-btn\.wbo-btn-soft-primary:hover\s*\{[^}]*color-mix\(in srgb, var\(--wbo-accent\) 22%, var\(--wbo-surface\)\)/);

    const quick = read('src/panel-quick-view.js');
    assert.match(quick, /class="wbo-btn wbo-btn-soft-primary" data-cmb-act="apply"/);
    assert.match(quick, /class="wbo-btn wbo-btn-danger-ghost" data-wbo-danger-role="inline-trigger" data-cmb-act="delete"/);
    assert.match(quick, /class="wbo-btn wbo-btn-soft-primary wbo-qhub-mini-btn" data-qhub-apply=/);
    const organize = read('src/panel-organize.js');
    assert.match(organize, /class="wbo-btn wbo-btn-soft-primary" data-pm-act="save"/);
    assert.match(organize, /class="wbo-btn wbo-btn-danger-ghost" data-wbo-danger-role="inline-trigger" data-pm-act="delete"/);
    const scan = read('src/panel-scan-view.js');
    assert.match(scan, /class="wbo-btn wbo-btn-soft-primary" data-cov-inplugin-edit=/);
    assert.match(scan, /class="wbo-btn wbo-btn-danger-ghost" data-wbo-danger-role="inline-trigger" data-cov-strip-unbind=/);
    const manager = read('src/panel-manager.js');
    assert.match(manager, /class="wbo-btn wbo-btn-soft-primary" id="wbo-batch-stitch-pair-btn"/);
    assert.match(manager, /class="wbo-btn wbo-btn-soft-primary" id="wbo-batch-move-btn"/);
    assert.match(manager, /class="wbo-btn wbo-btn-danger-ghost is-armed" data-wbo-danger-role="batch-primary" id="wbo-batch-del-btn"/);

    const responsive = read('styles/60-responsive-media.css');
    assert.match(responsive, /:is\(body\.dark-mode, \.wbo-theme-dark\) \.wbo-enhanced-sticky/);
    assert.match(responsive, /:is\(body\.dark-mode, \.wbo-theme-dark\) :is\(\[data-wbo-enhanced-style\], \.wbo-enhanced-sticky\) \.wbo-dd-pill\.is-active/);
    assert.match(responsive, /:is\(body\.dark-mode, \.wbo-theme-dark\) \[data-wbo-enhanced-style\] \.wbo-dd-group-head/);
    assert.doesNotMatch(responsive, /^body\.dark-mode (?:\.wbo-enhanced-sticky|:is\(\[data-wbo-enhanced-style\]|\[data-wbo-enhanced-style\])/m);
});
