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
