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
        /apply:\s*Boolean\(backdrop && !capDropdownBackdrop\(shellBackdrop\)\)/,
        'bar-mount must suppress redundant inner backdrop-filter when outer shell carries capDropdownBackdrop(shellBackdrop)',
    );
    assert.match(
        src,
        /if \(apply\) \{\s*if \(setStyleIfChanged\(el, '-webkit-backdrop-filter', innerBackdrop\.value, 'important'\)\) changed = true;[\s\S]*?\} else \{\s*if \(removeStyleIfPresent\(el, '-webkit-backdrop-filter'\)\) changed = true;\s*if \(removeStyleIfPresent\(el, 'backdrop-filter'\)\) changed = true;/,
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
        /const hasSavedListScroll = shouldRememberScroll\(\) && \(\s*\(_dropdownMemory\.scrollTopByGroup\[activePillGroupId\] \?\? 0\) > 0/,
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
    assert.match(src, /const worldInfoDrawer = document\.getElementById\('WorldInfo'\);/);
    assert.match(src, /if \(worldInfoDrawer\) enhancedHostThemeObserver\.observe\(worldInfoDrawer,/);
    assert.match(src, /record\.target === worldInfoDrawer[\s\S]*?drawerMutationActions/);
    assert.match(src, /flushDeferredThemeSyncIfDirty\(\);\s*openMobileEditorPickerSheet\(\);/);
    assert.match(src, /flushDeferredThemeSyncIfDirty\(\);\s*enhanceOpenEditorDropdown\(\);/);
    assert.match(src, /flushDeferredThemeSyncIfDirty\(\);\s*enhanceOpenGlobalDropdown\(globalSelect\);/);
});

test('ensureDropdownSurface caches theme sampling, skips reference/getComputedStyle on hit, avoids write-then-read reflow, and invalidates cleanly', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const origGcs = globalThis.getComputedStyle;
    const {
        clearDropdownMaterialCache,
        ensureDropdownSurface,
    } = await import('../src/native-filter/bar-mount.js');

    const makeSheet = (cssText) => ({
        ownerNode: { tagName: 'STYLE' },
        cssRules: [{ selectorText: 'body .select2-dropdown', cssText }],
    });

    const createTrackedEl = (tag, className = '') => {
        const el = dom.doc.createElement(tag);
        if (className) el.className = className;
        el._rect = rect(120, 300);
        el._writes = 0;
        const origSetProp = el.style.setProperty.bind(el.style);
        const origRemoveProp = el.style.removeProperty.bind(el.style);
        const origSetAttr = el.setAttribute.bind(el);
        const origRemoveAttr = el.removeAttribute.bind(el);
        const origGbcr = el.getBoundingClientRect.bind(el);
        el.style.setProperty = (...args) => {
            el._writes += 1;
            el._ops?.push('write');
            return origSetProp(...args);
        };
        el.style.removeProperty = (...args) => {
            el._writes += 1;
            el._ops?.push('write');
            return origRemoveProp(...args);
        };
        el.setAttribute = (...args) => {
            el._writes += 1;
            if (args[0] !== 'data-wbo-instance-role') el._ops?.push('write');
            return origSetAttr(...args);
        };
        el.removeAttribute = (...args) => {
            el._writes += 1;
            if (args[0] !== 'data-wbo-instance-role') el._ops?.push('write');
            return origRemoveAttr(...args);
        };
        el.getBoundingClientRect = () => {
            el._ops?.push('read-rect');
            return origGbcr();
        };
        el.matches = (sel) => sel === '.select2-dropdown' && el.className.includes('select2-dropdown');
        el._ops = [];
        return el;
    };

    try {
        clearDropdownMaterialCache();
        dom.doc.styleSheets = [makeSheet('body .select2-dropdown { background-color: rgb(30, 32, 38); }')];

        let gcsCalls = 0;
        const opsLog = [];
        globalThis.getComputedStyle = (el) => {
            gcsCalls += 1;
            opsLog.push('read-gcs');
            const bg = el?.style?.getPropertyValue?.('background-color') || el?.style?.backgroundColor || 'rgb(30, 32, 38)';
            const color = el?.style?.getPropertyValue?.('color') || el?.style?.color || 'rgb(235, 235, 238)';
            return {
                backgroundColor: bg,
                backgroundImage: 'none',
                backgroundSize: 'auto',
                backgroundRepeat: 'repeat',
                backgroundPosition: '0% 0%',
                backgroundAttachment: 'scroll',
                color,
                webkitTextFillColor: '',
                opacity: '1',
                backdropFilter: 'blur(10px)',
                webkitBackdropFilter: 'blur(10px)',
                filter: 'none',
                fontFamily: 'system-ui',
                getPropertyValue: () => '',
            };
        };

        // 1. Ordinary editor dropdown (reference: null): verify read-before-write on miss and 0 reads/writes on hit
        const root1 = createTrackedEl('span', 'select2-dropdown select2-dropdown--below');
        root1.dataset.wboInstanceRole = 'editor';
        const list1 = createTrackedEl('ul', 'select2-results__options');
        const row1 = createTrackedEl('li', 'select2-results__option');
        list1.appendChild(row1);
        root1.appendChild(list1);
        dom.doc.body.appendChild(root1);

        const sharedOps = [];
        root1._ops = sharedOps;
        list1._ops = sharedOps;
        const origGcsTrack = globalThis.getComputedStyle;
        globalThis.getComputedStyle = (el) => {
            sharedOps.push('read-gcs');
            return origGcsTrack(el);
        };

        const samples1 = [];
        const dispose1 = ensureDropdownSurface(root1, list1, (s) => samples1.push(s), { observe: false });
        assert.ok(gcsCalls > 0, 'first open must sample via getComputedStyle');
        assert.equal(samples1[0]?.cacheHit, false);

        // Verify read-before-write separation: once the write phase begins on the miss path, no layout/style reads interleave.
        // (Exclude the initial removeAttribute/setAttribute probe of data-wbo-instance-role.)
        const firstWriteAfterRead = sharedOps.findIndex((op, i) => op === 'write' && sharedOps.slice(i + 1).includes('read-gcs'));
        assert.equal(firstWriteAfterRead, -1, `expected zero getComputedStyle reads after writes, got ops: ${sharedOps.join(',')}`);

        // Calling refresh() again while open with unchanged theme -> 0 gcs, 0 DOM writes, 0 rect reads
        const gcsAfter1 = gcsCalls;
        const writesAfter1 = root1._writes + list1._writes;
        sharedOps.length = 0;
        dispose1.refresh();
        assert.equal(gcsCalls, gcsAfter1, 'redundant refresh on open dropdown must perform 0 getComputedStyle calls');
        assert.equal(root1._writes + list1._writes, writesAfter1, 'redundant refresh must perform 0 DOM writes');
        assert.equal(sharedOps.filter((op) => op === 'read-rect').length, 0, 'redundant refresh must perform 0 getBoundingClientRect calls');
        assert.equal(samples1[1]?.cacheHit, true);

        // Re-opening a NEW dropdown node under the same theme -> 0 gcs, identical vars & metadata
        const root2 = createTrackedEl('span', 'select2-dropdown select2-dropdown--above');
        root2.dataset.wboInstanceRole = 'editor';
        const list2 = createTrackedEl('ul', 'select2-results__options');
        root2.appendChild(list2);
        dom.doc.body.appendChild(root2);
        const samples2 = [];
        const dispose2 = ensureDropdownSurface(root2, list2, (s) => samples2.push(s), { observe: false });
        assert.equal(gcsCalls, gcsAfter1, 're-open under unchanged theme must perform 0 getComputedStyle calls');
        assert.equal(samples2[0]?.cacheHit, true);
        assert.equal(root2.style.getPropertyValue('--wbo-dropdown-shell-base'), root1.style.getPropertyValue('--wbo-dropdown-shell-base'));
        assert.equal(root2.style.getPropertyValue('--wbo-dropdown-ink'), root1.style.getPropertyValue('--wbo-dropdown-ink'));
        assert.equal(root2.dataset.wboSampledTone, root1.dataset.wboSampledTone);
        assert.deepEqual(root2._wboDropdownPanelSource, root1._wboDropdownPanelSource);

        // dispose.refresh({ force: true }) bypasses cache and re-samples
        const gcsBeforeForce = gcsCalls;
        dispose2.refresh({ force: true });
        assert.ok(gcsCalls > gcsBeforeForce, 'force: true must bypass cache and re-sample');
        assert.equal(samples2[1]?.cacheHit, false);

        dispose1();
        dispose2();

        // 2. Surface WITH reference callback: second open skips reference() AND getComputedStyle()
        let refCalls = 0;
        const makeRef = () => {
            refCalls += 1;
            const refRoot = createTrackedEl('div', 'ref-root');
            const refList = createTrackedEl('ul', 'ref-list');
            return { root: refRoot, list: refList, dispose() {} };
        };
        const rA = createTrackedEl('div', 'wbo-mp-popover');
        const lA = createTrackedEl('ul', 'wbo-mp-list');
        const dA = ensureDropdownSurface(rA, lA, null, { observe: false, reference: makeRef });
        assert.equal(refCalls, 1, 'first open with reference calls reference() once');
        const gcsAfterRefA = gcsCalls;

        const rB = createTrackedEl('div', 'wbo-mp-popover');
        const lB = createTrackedEl('ul', 'wbo-mp-list');
        const dB = ensureDropdownSurface(rB, lB, null, { observe: false, reference: makeRef });
        assert.equal(refCalls, 1, 'second open under same theme skips reference() probe');
        assert.equal(gcsCalls, gcsAfterRefA, 'second open under same theme skips getComputedStyle()');

        // CSSOM rule change invalidates cache and calls reference() again
        dom.doc.styleSheets = [makeSheet('body .select2-dropdown { background-color: rgb(240, 238, 232); }')];
        dB.refresh();
        assert.equal(refCalls, 2, 'CSSOM change invalidates surface cache and re-probes reference()');
        assert.ok(gcsCalls > gcsAfterRefA);

        // clearDropdownMaterialCache() invalidates cache and calls reference() again
        clearDropdownMaterialCache();
        const gcsBeforeClear = gcsCalls;
        dB.refresh();
        assert.equal(refCalls, 3, 'clearDropdownMaterialCache invalidates surface cache');
        assert.ok(gcsCalls > gcsBeforeClear);

        dA();
        dB();
    } finally {
        clearDropdownMaterialCache();
        globalThis.getComputedStyle = origGcs;
        dom.restore();
    }
});

test('scroll-occlusion uses O(log N) row rects, caches heading order, and invalidates when order/class changes', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevGcs = globalThis.getComputedStyle;
    try {
        const list = dom.doc.createElement('div');
        list.id = 'occlusion-order-cache';
        list._rect = rect(100, 260);
        list.clientTop = 0;
        list.scrollTop = 120;
        dom.doc.body.appendChild(list);

        const gcsOrderCalls = new Map();
        globalThis.getComputedStyle = (el) => {
            if (el?.className?.includes('wbo-foreign-group-head')) {
                gcsOrderCalls.set(el, (gcsOrderCalls.get(el) || 0) + 1);
                return { order: String(el._order ?? 0), paddingTop: '0px' };
            }
            return { order: '0', paddingTop: '0px' };
        };

        const headings = [];
        for (let i = 0; i < 10; i += 1) {
            const h = dom.doc.createElement('div');
            h.className = 'wbo-foreign-group-head';
            h.setAttribute('data-wbo-dd-group', `g${i}`);
            h._order = i;
            h._rect = i === 0 ? rect(100, 28) : rect(140 + i * 240, 28);
            list.appendChild(h);
            headings.push(h);
        }

        let rowRectCalls = 0;
        const rows = [];
        for (let i = 0; i < 220; i += 1) {
            const row = dom.doc.createElement('div');
            row.className = 'wbo-foreign-option';
            row._rect = rect(116 + i * 32, 32);
            const origGbcr = row.getBoundingClientRect.bind(row);
            row.getBoundingClientRect = () => {
                rowRectCalls += 1;
                return origGbcr();
            };
            list.appendChild(row);
            rows.push(row);
        }

        const occlusion = installGlobalScrollOcclusion(list, {
            titleSelector: '.wbo-foreign-group-head',
            rowSelector: '.wbo-foreign-option',
        });

        occlusion.refresh();
        assert.ok(rowRectCalls <= 30, `expected O(log N) row getBoundingClientRect calls (<= 30), got ${rowRectCalls}`);
        assert.equal(rows[0].style.getPropertyValue('--wbo-global-book-clip'), '12px', 'overlapped row must remain clipped accurately');
        const firstOrderCalls = [...gcsOrderCalls.values()].reduce((a, b) => a + b, 0);
        assert.equal(firstOrderCalls, 10, 'first refresh reads computed order once per heading');

        // Second refresh with unchanged heading class/order/group hits cache: 0 new getComputedStyle(heading).order calls
        rowRectCalls = 0;
        occlusion.refresh();
        const secondOrderCalls = [...gcsOrderCalls.values()].reduce((a, b) => a + b, 0);
        assert.equal(secondOrderCalls, firstOrderCalls, 'second refresh must reuse cached heading order (0 getComputedStyle calls)');
        assert.ok(rowRectCalls <= 30, `second refresh stays O(log N), got ${rowRectCalls}`);

        // Mutating heading class/group invalidates cached order
        headings[0].className = 'wbo-foreign-group-head is-reordered';
        occlusion.refresh();
        const thirdOrderCalls = [...gcsOrderCalls.values()].reduce((a, b) => a + b, 0);
        assert.equal(thirdOrderCalls, firstOrderCalls + 1, 'changed heading signature invalidates only that heading cache entry');

        occlusion.dispose();
    } finally {
        globalThis.getComputedStyle = prevGcs;
        dom.restore();
    }
});

test('scroll-occlusion externalStickySlot performs 0 getComputedStyle, binary-searches headings, and honors defer:true', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevGcs = globalThis.getComputedStyle;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    const rafQueue = [];
    let rafId = 0;
    globalThis.requestAnimationFrame = (cb) => {
        const id = ++rafId;
        rafQueue.push({ id, cb });
        return id;
    };
    globalThis.cancelAnimationFrame = (id) => {
        const idx = rafQueue.findIndex((item) => item.id === id);
        if (idx >= 0) rafQueue.splice(idx, 1);
    };

    try {
        const origCreateEl = dom.doc.createElement.bind(dom.doc);
        dom.doc.createElement = (tag) => {
            const el = origCreateEl(tag);
            if (!el.replaceChildren) el.replaceChildren = (...nodes) => { el.childNodes.length = 0; for (const n of nodes) el.appendChild(n); };
            if (!el.childNodes) {
                Object.defineProperty(el, 'childNodes', { get() { return this.children || []; }, configurable: true });
            }
            if (!el.insertBefore) {
                el.insertBefore = (node, ref) => {
                    const idx = el.children.indexOf(ref);
                    if (idx >= 0) el.children.splice(idx, 0, node);
                    else el.children.push(node);
                    node.parentElement = el;
                    return node;
                };
            }
            if (!el.cloneNode) el.cloneNode = () => origCreateEl(el.tagName || 'SPAN');
            return el;
        };
        let gcsCalls = 0;
        globalThis.getComputedStyle = () => {
            gcsCalls += 1;
            return { order: '0', paddingTop: '0px' };
        };

        const dropdown = dom.doc.createElement('div');
        dropdown.className = 'select2-dropdown';
        const wrap = dom.doc.createElement('div');
        wrap.className = 'select2-results';
        const list = dom.doc.createElement('ul');
        list.className = 'select2-results__options';
        list._rect = rect(100, 300);
        list.clientTop = 0;
        list.scrollTop = 260;

        let headingRectCalls = 0;
        const headings = [];
        for (let i = 0; i < 40; i += 1) {
            const h = dom.doc.createElement('strong');
            h.className = 'select2-results__group wbo-dd-group-head';
            h.setAttribute('data-wbo-dd-group', `g${i}`);
            h.setAttribute('aria-expanded', 'true');
            const label = dom.doc.createElement('span');
            label.textContent = `Group ${i}`;
            h.appendChild(label);
            h._rect = rect(-120 + i * 32, 28);
            const origGbcr = h.getBoundingClientRect.bind(h);
            h.getBoundingClientRect = () => {
                headingRectCalls += 1;
                return origGbcr();
            };
            list.appendChild(h);
            headings.push(h);
        }

        wrap.appendChild(list);
        dropdown.appendChild(wrap);
        dom.doc.body.appendChild(dropdown);

        const occ = installGlobalScrollOcclusion(list, {
            titleSelector: '.select2-results__group.wbo-dd-group-head',
            externalStickySlot: true,
        });

        // Deferred refresh at scrollTop > 0 queues rAF and performs ZERO layout/style reads synchronously
        occ.refresh(undefined, { defer: true });
        assert.equal(headingRectCalls, 0, 'defer:true performs 0 heading rect reads synchronously');
        assert.equal(gcsCalls, 0, 'externalStickySlot performs 0 getComputedStyle calls');
        assert.equal(rafQueue.length, 1, 'defer:true schedules one rAF');

        // Flush rAF: binary search locates last heading with bottom <= 104 (i=6 -> top=72, bottom=100; i=7 -> top=104, bottom=132)
        const pending = rafQueue.shift();
        pending.cb();
        assert.equal(gcsCalls, 0, 'externalStickySlot stays at 0 getComputedStyle calls after rAF');
        assert.ok(headingRectCalls <= 10, `expected O(log H) heading rect reads (<= 10), got ${headingRectCalls}`);
        assert.equal(list._wboGlobalTitleOcclusion.activeGroup, 'g6');

        occ.dispose();
    } finally {
        globalThis.getComputedStyle = prevGcs;
        globalThis.requestAnimationFrame = prevRaf;
        globalThis.cancelAnimationFrame = prevCancelRaf;
        dom.restore();
    }
});

test('syncWorldbookPickerFont caches readWorldbookControlFont probe and invalidates on clearControlFontCache or theme class change', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const prevGcs = globalThis.getComputedStyle;
    const {
        clearControlFontCache,
        syncWorldbookPickerFont,
    } = await import('../src/native-filter/enhanced-theme.js');

    try {
        clearControlFontCache();
        const parent = dom.doc.createElement('div');
        const selectEl = dom.doc.createElement('select');
        const root = dom.doc.createElement('div');
        parent.appendChild(selectEl);
        dom.doc.body.appendChild(parent);
        dom.doc.body.appendChild(root);

        let neutralSelectAppends = 0;
        const origAppend = parent.append.bind(parent);
        parent.append = (...nodes) => {
            for (const n of nodes) {
                if (String(n?.tagName || '').toUpperCase() === 'SELECT') neutralSelectAppends += 1;
            }
            return origAppend(...nodes);
        };

        let gcsCalls = 0;
        let parentFont = '"CustomThemeFont", sans-serif';
        globalThis.getComputedStyle = (el) => {
            gcsCalls += 1;
            if (el === selectEl) return { fontFamily: 'system-ui' };
            if (el === parent) return { fontFamily: parentFont };
            if (el === dom.doc.documentElement) return { fontFamily: 'serif' };
            return { fontFamily: 'system-ui' };
        };

        const f1 = syncWorldbookPickerFont(root, selectEl);
        assert.equal(f1, parentFont);
        assert.equal(root.style.getPropertyValue('--wbo-picker-font'), parentFont);
        assert.equal(neutralSelectAppends, 1, 'first call probes neutral select once');
        assert.ok(gcsCalls > 0);

        // Second call hits cache: 0 <select> insertions, 0 getComputedStyle calls
        const gcsAfterFirst = gcsCalls;
        const f2 = syncWorldbookPickerFont(root, selectEl);
        assert.equal(f2, parentFont);
        assert.equal(neutralSelectAppends, 1, 'cached call skips neutral select insertion');
        assert.equal(gcsCalls, gcsAfterFirst, 'cached call performs 0 getComputedStyle calls');

        // clearControlFontCache() invalidates cache
        parentFont = '"NewThemeFont", sans-serif';
        clearControlFontCache();
        const f3 = syncWorldbookPickerFont(root, selectEl);
        assert.equal(f3, parentFont);
        assert.equal(neutralSelectAppends, 2);
        assert.ok(gcsCalls > gcsAfterFirst);

        // Theme class change invalidates cache
        const gcsBeforeClass = gcsCalls;
        parentFont = '"ThirdThemeFont", sans-serif';
        dom.doc.body.className = 'theme-light';
        const f4 = syncWorldbookPickerFont(root, selectEl);
        assert.equal(f4, parentFont);
        assert.equal(neutralSelectAppends, 3);
        assert.ok(gcsCalls > gcsBeforeClass);
    } finally {
        clearControlFontCache();
        globalThis.getComputedStyle = prevGcs;
        dom.restore();
    }
});
