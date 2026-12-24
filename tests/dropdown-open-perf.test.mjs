import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { installGlobalScrollOcclusion } from '../src/native-filter/scroll-occlusion.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const rect = (top, height, left = 10, width = 400) => ({
    top,
    bottom: top + height,
    left,
    right: left + width,
    width,
    height,
});

test('scroll-occlusion lazy-indexes at scrollTop === 0 without measuring rows and clips once scrolled', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    try {
        const list = dom.doc.createElement('div');
        list.id = 'occlusion-lazy-perf';
        list._rect = rect(100, 200);
        list.clientTop = 0;
        list.scrollTop = 0;
        dom.doc.body.appendChild(list);

        let rowRectCalls = 0;
        const heading = dom.doc.createElement('div');
        heading.className = 'wbo-dd-group-head';
        heading._rect = rect(100, 30);
        list.appendChild(heading);

        const rows = [];
        for (let i = 0; i < 200; i += 1) {
            const row = dom.doc.createElement('li');
            row.className = 'select2-results__option book-row';
            row._rect = rect(130 + i * 32, 32);
            const origGbcr = row.getBoundingClientRect.bind(row);
            row.getBoundingClientRect = () => {
                rowRectCalls += 1;
                return origGbcr();
            };
            list.appendChild(row);
            rows.push(row);
        }

        const occlusion = installGlobalScrollOcclusion(list, {
            titleSelector: '.wbo-dd-group-head',
            rowSelector: '.book-row',
        });

        // At scrollTop === 0 on open, refresh() must NOT measure 200 rows.
        occlusion.refresh();
        assert.equal(rowRectCalls, 0, 'refresh() at scrollTop === 0 must defer row layout measurements');
        assert.equal(rows[0].style.getPropertyValue('--wbo-global-book-clip'), '');

        // Once scrolled, indexing builds on demand and clips overlapped rows accurately.
        list.scrollTop = 48;
        rows[0]._rect = rect(112, 32);
        occlusion.refresh();
        assert.ok(rowRectCalls > 0, 'scrolling to scrollTop > 0 builds the lazy occlusion index');
        assert.equal(rows[0].style.getPropertyValue('--wbo-global-book-clip'), '18px');
        assert.equal(list._wboGlobalTitleOcclusion.clippedRows, 1);

        occlusion.dispose();
    } finally {
        dom.restore();
    }
});

test('bar-mount avoids nested backdrop-filter on inner search/filter bar when outer shell already has frosted backdrop', () => {
    const src = read('src/native-filter/bar-mount.js');
    assert.match(
        src,
        /const applyInnerBackdrop = !capDropdownBackdrop\(shellBackdrop\);/,
        'bar-mount must suppress redundant inner backdrop-filter when outer shell carries capDropdownBackdrop(shellBackdrop)',
    );
    assert.match(
        src,
        /if \(applyInnerBackdrop\) \{\s*el\.style\.setProperty\('-webkit-backdrop-filter', backdrop, 'important'\);[\s\S]*?\} else \{\s*el\.style\.removeProperty\('-webkit-backdrop-filter'\);\s*el\.style\.removeProperty\('backdrop-filter'\);/,
        'inner search/bar must remove redundant backdrop-filter to keep single-layer frosted glass',
    );
    assert.match(
        src,
        /function visiblePaintProbe\(list\) \{[\s\S]*?for \(const row of rows\) \{/,
        'visiblePaintProbe should short-circuit with a loop instead of scanning every row via Array.filter',
    );
});

test('picker-height early-exits desktop row measurements and skips full-list fallback when desktop fit exists', () => {
    const src = read('src/native-filter/picker-height.js');
    assert.match(
        src,
        /if \(contentHSum >= capPx \+ rowH && unitHeights\.length >= capGroups\) \{\s*stoppedEarly = true;\s*break;\s*\}/,
        'applyDesktopResultsFit must stop measuring units once capPx + rowH and capGroups are reached',
    );
    assert.match(
        src,
        /if \(rect\.top >= listRect\.bottom\) \{\s*reachedListBottom = true;\s*break;\s*\}/,
        'post-write visibleRects loop must break once rows fall below listRect.bottom',
    );
    assert.match(
        src,
        /if \(cap && Number\(cap\.px\) > 0\) \{\s*capBase = cap;\s*\} else \{/,
        'recordDesktopDropdownDiagnostics must skip full-list rows.filter(isVisible) when cap.px is already measured',
    );
});

test('editor-dropdown reads native shell before mutating role attribute and skips idle restoreTimers', () => {
    const src = read('src/native-filter/editor-dropdown.js');
    const sampleIdx = src.indexOf('const ownEditorShell = readEditorNativeShellMaterial(dropdownEl);');
    const roleIdx = src.indexOf("dropdownEl.dataset.wboInstanceRole = 'editor';");
    assert.ok(sampleIdx > 0 && roleIdx > 0 && sampleIdx < roleIdx,
        'readEditorNativeShellMaterial(dropdownEl) must run before setting data-wbo-instance-role');
    assert.match(
        src,
        /const hasSavedListScroll = \(_dropdownMemory\.scrollTopByGroup\[activePillGroupId\] \?\? 0\) > 0/,
        'editor-dropdown must check whether saved list scroll exists before scheduling restoreTimers',
    );
    assert.match(
        src,
        /if \(hasSavedListScroll \|\| hasSavedPillScroll\) \{/,
        'restoreTimers should only be scheduled when there is saved scroll state to restore',
    );
    assert.match(
        src,
        /li\._wboWorldName/,
        'getDropdownOptionWorldName should cache parsed world name on the row element',
    );
});

test('dropdown-bar avoids full-list getBoundingClientRect/getClientRects sweeps on open', () => {
    const src = read('src/native-filter/dropdown-bar.js');
    assert.doesNotMatch(
        src,
        /rows\.filter\(\(row\) => row\.getBoundingClientRect\(\)\.height > 0/,
        'dropdownStructure must not call getBoundingClientRect() on every row',
    );
    assert.doesNotMatch(
        src,
        /rowsVisible:\s*\[\.\.\.list\.querySelectorAll\('li\[role="option"\], \[class\*="-wi-global-selector-option"\]'\)\]\s*\.filter\(\(el\) => el\.getClientRects\(\)\.length\)\.length/,
        'captureOpenVisualSnapshot must not call getClientRects() on every row',
    );
    assert.match(
        src,
        /if \(!wantsRow\) continue;\s*if \(!row\.getClientRects\(\)\.length\) continue;/,
        'collectRowGeometry must filter candidate rows before calling getClientRects()',
    );
});

test('30-dropdown-select2.css blocks host transition:all inheritance and adds layout/style containment', () => {
    const css = read('styles/30-dropdown-select2.css');
    assert.match(
        css,
        /\.select2-dropdown\[data-wbo-instance-role\]\s*\{[\s\S]*?transition:\s*none\s*!important;/,
        'dropdown shell must override host transition:all',
    );
    assert.match(
        css,
        /\.select2-dropdown\[data-wbo-instance-role\]\s+li\.select2-results__option\s*\{[\s\S]*?transition:\s*none\s*!important;/,
        'dropdown option rows must override host transition:all',
    );
    assert.match(
        css,
        /\.select2-dropdown\[data-wbo-instance-role\]\s+\.select2-results__options\s*\{[\s\S]*?contain:\s*layout style;/,
        'results list should declare contain: layout style',
    );
});

test('editor-dropdown caches shell material, glass backdrop, and light-frosted probes by theme, class signature, and width band', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const origGcs = globalThis.getComputedStyle;
    const {
        clearEditorMaterialCaches,
        hasHostGlassBackdrop,
        isLightFrostedHostContext,
        readEditorNativeShellMaterial,
    } = await import('../src/native-filter/editor-dropdown.js');

    try {
        clearEditorMaterialCaches();
        const host = dom.doc.createElement('div');
        host.id = 'WorldInfo';
        host.className = 'drawer-content';
        const dropdown = dom.doc.createElement('span');
        dropdown.className = 'select2-dropdown select2-dropdown--below';
        dropdown.setAttribute('data-wbo-instance-role', 'editor');
        host.appendChild(dropdown);
        dom.doc.body.appendChild(host);

        let gcsCalls = 0;
        let removeAttrCalls = 0;
        let setAttrCalls = 0;
        const origRemoveAttr = dropdown.removeAttribute.bind(dropdown);
        const origSetAttr = dropdown.setAttribute.bind(dropdown);
        dropdown.removeAttribute = (name) => {
            if (name === 'data-wbo-instance-role') removeAttrCalls += 1;
            return origRemoveAttr(name);
        };
        dropdown.setAttribute = (name, value) => {
            if (name === 'data-wbo-instance-role') setAttrCalls += 1;
            return origSetAttr(name, value);
        };

        let hostBackdrop = 'blur(12px)';
        let hostBg = 'rgba(245, 245, 240, 0.72)';
        let hostFg = 'rgb(24, 24, 28)';
        globalThis.getComputedStyle = (el) => {
            gcsCalls += 1;
            if (el === host) {
                return {
                    backdropFilter: hostBackdrop,
                    webkitBackdropFilter: hostBackdrop,
                    backgroundColor: hostBg,
                    color: hostFg,
                    backgroundImage: 'none',
                    getPropertyValue: () => '',
                };
            }
            return {
                backdropFilter: 'none',
                webkitBackdropFilter: 'none',
                backgroundColor: 'rgba(18, 18, 22, 0.9)',
                color: 'rgb(235, 235, 235)',
                backgroundImage: 'none',
                getPropertyValue: () => '',
            };
        };

        // First call samples and caches
        const m1 = readEditorNativeShellMaterial(dropdown);
        assert.equal(m1.opaque, false);
        assert.equal(removeAttrCalls, 1);
        assert.equal(setAttrCalls, 1);
        const g1 = hasHostGlassBackdrop(host);
        const f1 = isLightFrostedHostContext(host);
        assert.equal(g1, true);
        assert.equal(f1, true);
        assert.ok(gcsCalls > 0);

        // Second call hits cache: ZERO removeAttribute / setAttribute / getComputedStyle
        const gcsAfterFirst = gcsCalls;
        dropdown.className = 'select2-dropdown select2-dropdown--above'; // transient Select2 flip keeps cache hit
        assert.deepEqual(readEditorNativeShellMaterial(dropdown), m1);
        assert.equal(hasHostGlassBackdrop(host), true);
        assert.equal(isLightFrostedHostContext(host), true);
        assert.equal(removeAttrCalls, 1, 'cached shell material skips removeAttribute');
        assert.equal(setAttrCalls, 1, 'cached shell material skips setAttribute');
        assert.equal(gcsCalls, gcsAfterFirst, 'cached probes perform zero getComputedStyle calls');

        // Changing theme class invalidates cache and re-samples
        dom.doc.body.className = 'theme-dark-alt';
        hostBackdrop = 'none';
        hostBg = 'rgb(20, 20, 24)';
        assert.equal(hasHostGlassBackdrop(host), false);
        assert.equal(isLightFrostedHostContext(host), false);
        assert.ok(gcsCalls > gcsAfterFirst);

        // Manual clearEditorMaterialCaches invalidates shell cache
        const gcsBeforeClear = gcsCalls;
        clearEditorMaterialCaches();
        readEditorNativeShellMaterial(dropdown);
        assert.ok(gcsCalls > gcsBeforeClear);
    } finally {
        clearEditorMaterialCaches();
        globalThis.getComputedStyle = origGcs;
        dom.restore();
    }
});

test('scheduleOpenSnapshot defers capture off the sync stack, throttles repeats, and cancels cleanly on close', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const prevIdle = globalThis.requestIdleCallback;
    const prevCancelIdle = globalThis.cancelIdleCallback;
    const idleQueue = [];
    let nextId = 1;
    globalThis.requestIdleCallback = (cb) => {
        const id = nextId++;
        idleQueue.push({ id, cb });
        return id;
    };
    globalThis.cancelIdleCallback = (id) => {
        const idx = idleQueue.findIndex((item) => item.id === id);
        if (idx >= 0) idleQueue.splice(idx, 1);
    };

    try {
        const {
            cancelScheduledOpenSnapshot,
            captureOpenVisualSnapshot,
            isDiagnosticSnapshotEnabled,
            scheduleOpenSnapshot,
            setDiagnosticSnapshotEnabled,
        } = await import('../src/native-filter/dropdown-bar.js');
        const root = dom.doc.createElement('div');
        root.className = 'select2-dropdown';
        const bar = dom.doc.createElement('div');
        bar.className = 'wbo-dd-filter-bar';
        const list = dom.doc.createElement('ul');
        list.className = 'select2-results__options';
        root.appendChild(bar);
        root.appendChild(list);
        dom.doc.body.appendChild(root);

        let barRectReads = 0;
        bar.getClientRects = () => {
            barRectReads += 1;
            return [rect(100, 32)];
        };

        // By default diagnostic capture is OFF: zero layout reads and zero queued idle tasks
        setDiagnosticSnapshotEnabled(false);
        assert.equal(isDiagnosticSnapshotEnabled(), false);
        assert.equal(captureOpenVisualSnapshot('editor', { root, bar, list }), null);
        scheduleOpenSnapshot('editor', { root, bar, list });
        assert.equal(barRectReads, 0, 'gated snapshots perform zero layout reads when disabled');
        assert.equal(idleQueue.length, 0, 'gated scheduleOpenSnapshot queues zero idle tasks when disabled');

        // Explicit diagnostic mode enables idle-deferred, coalesced, cancellable capture
        setDiagnosticSnapshotEnabled(true);
        scheduleOpenSnapshot('editor', { root, bar, list });
        scheduleOpenSnapshot('editor', { root, bar, list });
        assert.equal(barRectReads, 0, 'scheduleOpenSnapshot must not read layout synchronously');
        assert.equal(idleQueue.length, 1, 'repeated calls coalesce into one idle task');

        // Cancelling prevents idle execution after close
        cancelScheduledOpenSnapshot(bar);
        assert.equal(idleQueue.length, 0, 'cancelScheduledOpenSnapshot clears queued idle task');
        assert.equal(barRectReads, 0);
        setDiagnosticSnapshotEnabled(false);
    } finally {
        globalThis.requestIdleCallback = prevIdle;
        globalThis.cancelIdleCallback = prevCancelIdle;
        dom.restore();
    }
});

test('recordThemeFlip preserves diagnostic snapshot mode while teardownNativeFilters resets it', () => {
    const src = read('src/native-filter.js');
    const flipMatch = src.match(/const recordThemeFlip = \(\) => \{[\s\S]*?\r?\n    \};/);
    assert.ok(flipMatch, 'recordThemeFlip block should exist');
    assert.doesNotMatch(
        flipMatch[0],
        /setDiagnosticSnapshotEnabled\s*\(\s*false\s*\)/,
        'recordThemeFlip must not silently disable diagnostic snapshot mode on theme change',
    );
    assert.match(flipMatch[0], /clearEditorMaterialCaches\s*\(\s*\)/, 'recordThemeFlip must clear editor material caches');

    const teardownStart = src.indexOf('export function teardownNativeFilters(');
    assert.ok(teardownStart >= 0, 'teardownNativeFilters should exist');
    const teardownSlice = src.slice(teardownStart, teardownStart + 1600);
    assert.match(
        teardownSlice,
        /clearEditorMaterialCaches\s*\(\s*\);\s*setDiagnosticSnapshotEnabled\s*\(\s*false\s*\);/,
        'teardownNativeFilters must reset diagnostic snapshot mode after clearing material caches',
    );
});

test('all ensureDropdownSurface callers gate reference callback on host palette to avoid idle timers', () => {
    const files = [
        'src/native-filter/foreign-grouper.js',
        'src/native-filter/grouped-select-control.js',
        'src/native-filter/mobile-editor-picker.js',
        'src/native-filter/enhanced-theme.js',
        'src/native-filter/global-dropdown.js',
    ];
    for (const file of files) {
        const src = read(file);
        assert.doesNotMatch(
            src,
            /reference\s*:\s*\(\)\s*=>\s*getOutsideDropdownPalette\(\)\s*===\s*'host'/,
            `${file} must gate reference on host palette instead of passing an unconditional closure`,
        );
        assert.match(
            src,
            /reference\s*:\s*getOutsideDropdownPalette\(\)\s*===\s*'host'\s*\?\s*\(\)\s*=>/,
            `${file} should pass reference callback only when host palette is active`,
        );
    }
});

test('PERF-2: native-filter rawThemeObs short-circuits when drawer & WBO UI are closed and flushes on open', () => {
    const src = read('src/native-filter.js');
    assert.match(src, /const hasVisibleWboThemeTarget = \(\) => \{/);
    assert.match(src, /if \(!hasVisibleWboThemeTarget\(\)\) \{\s*_themeDirty = true;\s*return;\s*\}/);
    assert.match(src, /export function flushDeferredThemeSyncIfDirty\(\) \{/);
    assert.match(src, /const worldInfoDrawer = document\.getElementById\('WorldInfo'\);\s*if \(worldInfoDrawer\) enhancedHostThemeObserver\.observe\(worldInfoDrawer,/);
    assert.match(src, /flushDeferredThemeSyncIfDirty\(\);\s*openMobileEditorPickerSheet\(\);/);
    assert.match(src, /flushDeferredThemeSyncIfDirty\(\);\s*enhanceOpenEditorDropdown\(\);/);
    assert.match(src, /flushDeferredThemeSyncIfDirty\(\);\s*enhanceOpenGlobalDropdown\(globalSelect\);/);
});
