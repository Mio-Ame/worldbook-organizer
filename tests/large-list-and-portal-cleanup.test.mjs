import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('sticky result and group cards clip only their list bodies', () => {
    const searchCss = read('styles/82-entry-search-modal.css');
    const searchCard = searchCss.match(/\.wbo-es-overlay \.wbo-es-book-card\s*\{[^}]+\}/)?.[0] || '';
    const searchHead = searchCss.match(/\.wbo-es-overlay \.wbo-es-book-head\s*\{[^}]+\}/)?.[0] || '';
    const searchBody = searchCss.match(/\.wbo-es-overlay \.wbo-es-entries\s*\{[^}]+\}/)?.[0] || '';
    assert.match(searchCard, /overflow:\s*visible/);
    assert.match(searchHead, /border-radius:\s*9px 9px 0 0/);
    assert.match(searchBody, /border-radius:\s*0 0 9px 9px/);
    assert.match(searchBody, /overflow:\s*hidden/);

    const groupsCss = read('src/entry-groups/style.css');
    const entryList = groupsCss.match(/\.weg-entry-list\s*\{[^}]+\}/)?.[0] || '';
    assert.match(entryList, /border-radius:\s*0 0 7px 7px/);
    assert.match(entryList, /overflow:\s*hidden/);
    const groupCard = groupsCss.match(/\.weg-group-card\s*\{[^}]+\}/)?.[0] || '';
    assert.doesNotMatch(groupCard, /overflow:\s*hidden/);
});

test('orphan cleanup uses the same theme warning button as shared-card cleanup', () => {
    const view = read('src/panel-scan-view.js');
    const css = read('styles/50-entry-browser.css');
    assert.match(view, /class="wbo-btn" id="wbo-cov-clear-all-orphans"/);
    assert.doesNotMatch(view, /class="wbo-cov-action-pill is-danger" id="wbo-cov-clear-all-orphans"/);
    assert.match(css, /\.wbo-cov-shared-note > \[data-cleanup-shared\],\s*\.wbo-cov-orphan-bar > #wbo-cov-clear-all-orphans/);
    assert.match(css, /var\(--wbo-danger\)/);
    assert.match(css, /color-mix\(in srgb, var\(--wbo-danger\) 10%, var\(--wbo-surface\)\)/);
});

test('mobile AI footer right buttons fill the row without a two-column grid', () => {
    for (const path of ['styles/60-responsive-media.css', 'styles/70-accordion-editor.css']) {
        const css = read(path);
        assert.match(css, /\.wbo-ai-footer-right\s*\{\s*display:\s*flex;[\s\S]*?gap:\s*8px;[\s\S]*?width:\s*100%/);
        assert.match(css, /\.wbo-ai-footer-right\s*>\s*\.wbo-btn\s*\{\s*flex:\s*1 1 0/);
    }
});

test('manager batch selection paints visible rows first and cancels stale frame queues', () => {
    const list = read('src/panel-manager-list.js');
    const manager = read('src/panel-manager.js');
    const sync = list.match(/function syncBatchSelectionDom\(bookNames\)\s*\{[\s\S]*?\n    \}/)?.[0] || '';
    assert.match(sync, /syncBatchBarUi\(\)/);
    assert.ok(sync.indexOf('syncBatchBarUi()') < sync.indexOf("querySelectorAll('.wbo-book-row[data-book]')"));
    assert.match(sync, /getBoundingClientRect\(\)/);
    assert.match(sync, /cursor \+ 90/);
    assert.match(sync, /gen !== batchSelectionSyncGen/);
    assert.match(manager, /syncBatchSelectionDom\(names\)/);
    assert.match(manager, /syncBatchSelectionDom\(allNames\)/);
    assert.match(list, /全选筛选/);
    assert.match(list, /全选全部/);
});

test('combo batch selection defers off-screen checkbox writes and cancels on filter or close', () => {
    const quick = read('src/panel-quick-view.js');
    assert.match(quick, /cursor \+ 90/);
    assert.match(quick, /cancelPickCheckboxSync = \(\) =>/);
    assert.match(quick, /onCleanup:\s*\(\) => cancelPickCheckboxSync\(\)/);
    assert.match(quick, /const applyEditFilters = \(\) => \{\s*if \(!pickListEl\) return;\s*cancelPickCheckboxSync\(\)/);
    assert.match(quick, /syncToggleVisibleBtn\(\{ rows: visRows, allChecked: nextChecked \}\)/);
    assert.match(quick, /queuePickCheckboxSync\(visRows\)/);
    assert.match(quick, /已选 \$\{pickedSet\.size\} 本/);
});

test('stitch portal cleanup tracks every portal and runs before modal entry points', () => {
    const stitch = read('src/panel-stitch.js');
    assert.match(stitch, /const activePortalCleanups = new Set\(\)/);
    assert.match(stitch, /activePortalCleanups\.add\(\{\s*unregister,\s*dispose,\s*remove:/);
    assert.match(stitch, /document\.querySelectorAll\('\.wbo-stitch-portal-popover'\)/);
    assert.doesNotMatch(stitch, /activePortalCleanup\b/);
    const toolsClose = stitch.match(/const closeToolsMenu = \(\) => \{[\s\S]*?\n                \};/)?.[0] || '';
    assert.match(toolsClose, /menu\.remove\(\)/);
    assert.match(toolsClose, /cleanupBodyPortals\(\)/);
    assert.match(toolsClose, /syncChromeToolsButton\(\)/);
    assert.match(stitch, /function openStitchProjectsDialog\(\) \{\s*clearOpenMenuStates\(\);\s*cleanupBodyPortals\(\);\s*syncChromeToolsButton\(\)/);
    assert.match(stitch, /async function openStitchAiModalForTab\(tabName\) \{\s*clearOpenMenuStates\(\);\s*cleanupBodyPortals\(\);\s*syncChromeToolsButton\(\)/);
});

test('entry group select-all label reports the number of selectable entries', () => {
    const entries = read('src/entry-groups/panel-entries.js');
    assert.match(entries, /visibleSelectableCount = matchedUidSet\.size/);
    assert.match(entries, /全选筛选' : '全选列表'\} \(\$\{visibleSelectableCount\}\)/);
});
