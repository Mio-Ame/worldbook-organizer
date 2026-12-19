import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createChunkedDomSync } from '../src/chunked-dom-sync.js';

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

test('combo batch selection keeps dirty checkbox rows synchronized across pill and row changes', () => {
    const quick = read('src/panel-quick-view.js');
    assert.match(quick, /createChunkedDomSync\(\{ batchSize: 90 \}\)/);
    assert.match(quick, /let checkboxDomDirty = false/);
    assert.match(quick, /cancelPickCheckboxSync = \(\) =>/);
    assert.match(quick, /onCleanup:\s*\(\) => \{[\s\S]*?cancelPickCheckboxSync\(\)/);
    const applyEditFilters = quick.slice(quick.indexOf('const applyEditFilters = () => {'), quick.indexOf('const openEditView ='));
    assert.doesNotMatch(applyEditFilters, /cancelPickCheckboxSync\(\)/);
    assert.match(applyEditFilters, /if \(checkboxDomDirty\) queuePickCheckboxSync\(pickListEl\.querySelectorAll\('\.wbo-cmb-pick-row'\)\)/);
    assert.match(quick, /syncToggleVisibleBtn\(\{ rows: visRows, allChecked: nextChecked \}\)/);
    const changeHandler = quick.slice(quick.indexOf("pickListEl?.addEventListener('change'"), quick.indexOf("toggleVisBtn?.addEventListener('click'"));
    assert.doesNotMatch(changeHandler, /cancelPickCheckboxSync\(\)/);
    assert.match(quick, /已选 \$\{pickedSet\.size\} 本/);
});

test('800-row selection queue survives an immediate single deselect and pill switch', (t) => {
    const previousRaf = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
    const previousCancelRaf = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame');
    const previousHeight = Object.getOwnPropertyDescriptor(globalThis, 'innerHeight');
    const frames = new Map();
    let frameId = 0;
    globalThis.requestAnimationFrame = (fn) => { const id = ++frameId; frames.set(id, fn); return id; };
    globalThis.cancelAnimationFrame = (id) => { frames.delete(id); };
    globalThis.innerHeight = 120;
    t.after(() => {
        for (const [key, descriptor] of [['requestAnimationFrame', previousRaf], ['cancelAnimationFrame', previousCancelRaf], ['innerHeight', previousHeight]]) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    });

    const host = { clientHeight: 120, getBoundingClientRect: () => ({ top: 0, bottom: 120, height: 120 }) };
    const rows = Array.from({ length: 800 }, (_, index) => ({
        value: `book-${index}`,
        group: index % 2 ? 'B' : 'A',
        index,
        checked: false,
        hidden: false,
        getBoundingClientRect() {
            if (this.hidden) return { top: 0, bottom: 0 };
            const top = this.index * 20;
            return { top, bottom: top + 20 };
        },
    }));
    const selected = new Set(rows.map((row) => row.value));
    const syncer = createChunkedDomSync({ batchSize: 90 });
    let dirty = true;
    const syncAll = () => syncer.sync(rows, (row) => { row.checked = selected.has(row.value); }, {
        scrollHost: host,
        onComplete: () => { dirty = false; },
    });
    const flushFrames = () => {
        while (frames.size) {
            const [id, callback] = frames.entries().next().value;
            frames.delete(id);
            callback();
        }
    };

    syncAll();
    assert.equal(frames.size, 1);
    selected.delete('book-2');
    rows[2].checked = false; // A single-row event updates only its own control.
    flushFrames();
    assert.ok(rows.every((row) => row.checked === selected.has(row.value)));

    selected.add('book-2');
    dirty = true;
    syncAll();
    assert.equal(frames.size, 1);
    rows.forEach((row) => { row.hidden = row.group !== 'B'; });
    assert.equal(dirty, true);
    syncAll(); // Equivalent to applyEditFilters re-queuing all dirty rows for the new pill.
    assert.ok(rows.some((row) => !row.hidden && row.checked));
    flushFrames();
    assert.ok(rows.every((row) => row.checked === selected.has(row.value)));
    syncer.cancel();
});

test('manager single-row batch changes leave the active off-screen queue alive', () => {
    const manager = read('src/panel-manager.js');
    const quick = read('src/panel-quick-view.js');
    const rowHandler = manager.slice(manager.indexOf("case 'toggle-batch-item':"), manager.indexOf("case 'toggle-pills-expand':"));
    assert.doesNotMatch(rowHandler, /cancelBatchSelectionDomSync\(\)/);
    const comboChange = quick.slice(quick.indexOf("pickListEl?.addEventListener('change'"), quick.indexOf("toggleVisBtn?.addEventListener('click'"));
    assert.doesNotMatch(comboChange, /cancelPickCheckboxSync\(\)/);
});

test('large pickers debounce search, clear timers and mark visible sections in one row pass', () => {
    const managerDialogs = read('src/panel-manager-dialogs.js');
    const organize = read('src/panel-organize.js');
    const quick = read('src/panel-quick-view.js');
    for (const source of [managerDialogs, organize, quick]) {
        assert.match(source, /setTimeout\(\(\) => \{[^\n]*apply(?:Picker|Ai|Edit)Filters\(\)|100\)/);
        assert.match(source, /onCleanup:[\s\S]*?(?:pickFilterTimer|aiBookFilterTimer)[\s\S]*?clearTimeout/);
    }
    for (const [source, start, end] of [
        [managerDialogs, 'const applyPickerFilters = () => {', 'pillsWrap?.addEventListener'],
        [organize, 'const applyAiFilter = () => {', 'bookGroupTabs?.addEventListener'],
        [quick, 'const applyEditFilters = () => {', 'const openEditView ='],
    ]) {
        const filter = source.slice(source.indexOf(start), source.indexOf(end));
        assert.match(filter, /new Set\(\)/);
        assert.doesNotMatch(filter, /querySelectorAll\([^\n]*\)\.some\(/);
    }
    assert.match(managerDialogs, /createChunkedDomSync\(\{ batchSize: 90 \}\)/);
    assert.match(managerDialogs, /if \(pickerDomDirty\) syncPickerChecks\(\)/);
    assert.match(organize, /createChunkedDomSync\(\{ batchSize: 90 \}\)/);
    assert.match(organize, /queueAiBookChecks\(boxes\)/);
});

test('entry group floating menu closes on scroll, resize and list redraw', () => {
    const dialogs = read('src/entry-groups/panel-dialogs.js');
    const entries = read('src/entry-groups/panel-entries.js');
    const menu = dialogs.slice(dialogs.indexOf('function openFloatingMenu('), dialogs.indexOf('function openGroupActionsMenu('));
    assert.match(menu, /anchorEl\.closest\('\.weg-modal-body'\)/);
    assert.match(menu, /addEventListener\('scroll', onLayoutChange, \{ passive: true, once: true \}\)/);
    assert.match(menu, /addEventListener\('resize', onLayoutChange\)/);
    assert.match(menu, /removeEventListener\('scroll', onLayoutChange\)/);
    assert.match(menu, /removeEventListener\('resize', onLayoutChange\)/);
    const render = entries.slice(entries.indexOf('function renderBodyAndFooterOnly()'), entries.indexOf('function ', entries.indexOf('function renderBodyAndFooterOnly()') + 10));
    assert.match(render, /^function renderBodyAndFooterOnly\(\) \{\s*closeFloatingMenu\(\)/);
});

test('background scan checkpoints defer native select filtering until the final refresh', () => {
    const index = read('index.js');
    const scan = index.slice(index.indexOf('function startBackgroundScan('), index.indexOf('function cancelBackgroundScan('));
    assert.match(scan, /recomputeAndRender\(\{ save: false, deferGlobal: true, backgroundCatchUp: true, skipNativeFilters: true \}\)/);
    assert.match(scan, /if \(_initialized\) recomputeAndRender\(\{ save: false, backgroundCatchUp: true \}\)/);
    assert.match(index, /function recomputeAndRender\(\{ save = false, deferGlobal = false, backgroundCatchUp = false, skipNativeFilters = false \} = \{\}/);
    assert.match(index, /if \(!skipNativeFilters\) applyAllNativeWorldFilters\(_classification, settings, \{ deferGlobal \}\)/);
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
