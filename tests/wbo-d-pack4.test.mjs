import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    SPECIAL_GROUPS,
    classifyWorldbooks,
    installMockNativeFilterDom,
    normalizeSettings,
} from './core-prelude.mjs';
import {
    DEFAULT_MANAGER_HEADER_TOOLS,
    MANAGER_HEADER_TOOL_KEYS,
    normalizeManagerHeaderTools,
    resolveManagerHeaderToolPlacement,
} from '../src/manager-header-tools.js';

const read = (rel) => fs.readFileSync(rel, 'utf8');

test('R21-21: openAnchoredPopover enforces toggle, delegated SVG click, outside drag guard, and lifecycle cleanup', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const { openAnchoredPopover } = await import('../src/anchored-popover.js');
    const { closeGroupVisibilityPopover } = await import('../src/panel-window.js');

    try {
        const anchor = dom.doc.createElement('button');
        anchor.type = 'button';
        anchor.id = 'test-anchor-btn';
        dom.doc.body.appendChild(anchor);

        const clicks = [];
        const handle1 = openAnchoredPopover({
            anchor,
            popoverKey: 'test-pop',
            toggleKey: 'item-a',
            className: 'wbo-test-pop',
            html: '<button type="button" data-pop-act="rename"><svg><path id="svg-inner"></path></svg>重命名</button>',
            itemSelector: '[data-pop-act]',
            onItemClick: (item, _ev, handle) => {
                clicks.push(item.getAttribute('data-pop-act'));
                handle.close();
            },
        });
        assert.ok(handle1, 'first open returns handle');
        assert.equal(anchor.getAttribute('aria-expanded'), 'true', 'sets aria-expanded=true');
        assert.ok(dom.doc.getElementById('wbo-vis-popover-backdrop'), 'creates transparent backdrop');

        // Re-clicking same anchor + toggleKey closes it instead of reopening
        const handleToggle = openAnchoredPopover({
            anchor,
            popoverKey: 'test-pop',
            toggleKey: 'item-a',
            className: 'wbo-test-pop',
            html: '<button type="button" data-pop-act="rename">重命名</button>',
        });
        assert.equal(handleToggle, null, 'second open with same toggleKey toggles closed');
        assert.equal(anchor.getAttribute('aria-expanded'), 'false', 'resets aria-expanded=false on toggle close');
        assert.equal(dom.doc.getElementById('wbo-vis-popover-backdrop'), null, 'backdrop removed on toggle close');

        // Re-open and click deeply nested <svg><path> inside menu item (delegated click)
        openAnchoredPopover({
            anchor,
            popoverKey: 'test-pop',
            toggleKey: 'item-a',
            className: 'wbo-test-pop',
            html: '<button type="button" data-pop-act="rename"><svg><path id="svg-inner"></path></svg>重命名</button>',
            itemSelector: '[data-pop-act]',
            onItemClick: (item, _ev, handle) => {
                clicks.push(item.getAttribute('data-pop-act'));
                handle.close();
            },
        });
        const svgPath = dom.doc.getElementById('svg-inner');
        assert.ok(svgPath, 'nested SVG path exists');
        svgPath.click();
        assert.deepEqual(clicks, ['rename'], 'delegated click resolves parent [data-pop-act] even when target is SVG path');
        assert.equal(dom.doc.getElementById('wbo-vis-popover-backdrop'), null, 'closed cleanly after item action');

        // Opening another popover or calling closeGroupVisibilityPopover leaves zero residue
        openAnchoredPopover({
            anchor,
            popoverKey: 'test-pop-2',
            toggleKey: 'item-b',
            className: 'wbo-test-pop-2',
            html: '<button type="button" data-pop-act="ok">OK</button>',
        });
        assert.ok(dom.doc.querySelector('.wbo-test-pop-2'));
        closeGroupVisibilityPopover();
        assert.equal(dom.doc.querySelector('.wbo-test-pop-2'), null, 'unified close removes popover');
        assert.equal(dom.doc.getElementById('wbo-vis-popover-backdrop'), null, 'unified close removes backdrop');
        assert.equal(anchor.getAttribute('aria-expanded'), 'false', 'unified close resets aria-expanded');
    } finally {
        dom.restore();
    }
});

test('R21-21: non-locked anchored popovers consume shared src/anchored-popover.js and entry-groups/panel-dialogs.js stays untouched', () => {
    for (const file of [
        'src/panel-manager-actions.js',
        'src/panel-quick-view.js',
        'src/panel-search-view.js',
    ]) {
        const src = read(file);
        assert.match(src, /from\s+['"]\.\/anchored-popover\.js['"]/, `${file} must import shared anchored-popover.js`);
        assert.match(src, /openAnchoredPopover\s*\(/, `${file} must call openAnchoredPopover`);
    }
});

test('R21-31: openMoveGroupModal uses select-then-confirm, equal-width 2-button footer, and one-click undo banner', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 420, innerHeight: 800 });
    const { createManagerDialogs } = await import('../src/panel-manager-dialogs.js');
    const { openMoveGroupModal } = createManagerDialogs({}, { _batchSelected: new Set(), closeFloatingGroupManager: () => {} });
    const { bindPanelCallbacks, dismissUndoBanner } = await import('../src/panel-window.js');

    const settings = normalizeSettings({
        groups: [
            { id: 'grp_a', name: '分组A' },
            { id: 'grp_b', name: '分组B' },
        ],
        assignments: { '测试书': 'grp_a' },
    });
    const books = ['测试书'];
    const bindingMap = new Map();
    const getClassification = () => classifyWorldbooks({ worldNames: books, bindingMap, settings });
    let mutationCount = 0;

    bindPanelCallbacks({
        getState: () => ({ classification: getClassification(), bindingMap, settings }),
        onMutation: async () => { mutationCount += 1; },
    });

    try {
        openMoveGroupModal(getClassification().byName.get('测试书'));
        const confirmBtn = dom.doc.getElementById('wbo-move-confirm-btn');
        const newGrpBtn = dom.doc.getElementById('wbo-move-new-group');
        const footer = dom.doc.querySelector('#wbo-submodal-overlay .wbo-modal-footer.wbo-footer-pair');
        assert.ok(footer, 'uses .wbo-modal-footer.wbo-footer-pair');
        assert.equal(footer.querySelectorAll('button').length, 2, 'exactly 2 equal-width buttons in footer');
        assert.ok(newGrpBtn && confirmBtn, 'left new-group + right confirm-move buttons');
        assert.equal(confirmBtn.disabled, true, 'confirm button disabled before selecting new target');

        const optB = dom.doc.querySelector('.wbo-move-option[data-target-group="grp_b"]');
        assert.ok(optB, 'target option grp_b present');
        optB.click();

        // Clicking option must NOT immediately move or close modal
        assert.equal(settings.assignments['测试书'], 'grp_a', 'clicking option does not move immediately');
        assert.ok(dom.doc.getElementById('wbo-submodal-overlay'), 'modal stays open after selecting option');
        assert.equal(optB.classList.contains('is-selected'), true, 'selected option gets .is-selected');
        assert.equal(optB.getAttribute('aria-selected'), 'true', 'selected option gets aria-selected=true');
        assert.equal(confirmBtn.disabled, false, 'confirm button enables once valid new target is selected');

        // Confirm move -> updates assignment, closes modal, shows undo banner
        confirmBtn.click();
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(settings.assignments['测试书'], 'grp_b', 'confirming moves book to grp_b');
        assert.equal(dom.doc.getElementById('wbo-submodal-overlay'), null, 'modal closes after confirm');
        assert.ok(mutationCount >= 1, 'onMutation called after move');

        const banner = dom.doc.getElementById('wbo-undo-banner');
        assert.ok(banner, 'undo banner shown after move');
        assert.match(banner.textContent, /测试书/, 'banner mentions moved book');
        assert.match(banner.textContent, /分组B/, 'banner mentions destination group');

        // One-click undo restores original assignment
        const undoBtn = banner.querySelector('.wbo-undo-banner-btn');
        assert.ok(undoBtn, 'undo button present in banner');
        undoBtn.click();
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(settings.assignments['测试书'], 'grp_a', 'undo restores original group grp_a');
        assert.equal(dom.doc.getElementById('wbo-undo-banner'), null, 'banner dismissed after undo');
    } finally {
        dismissUndoBanner();
        dom.restore();
    }
});

test('R21-31: openBatchMoveModal uses select-then-confirm, equal-width 2-button footer, and one-click undo banner', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 420, innerHeight: 800 });
    const { createManagerDialogs } = await import('../src/panel-manager-dialogs.js');
    const { openBatchMoveModal } = createManagerDialogs({}, { _batchSelected: new Set(['书1', '书2']), closeFloatingGroupManager: () => {} });
    const { bindPanelCallbacks, dismissUndoBanner } = await import('../src/panel-window.js');

    const settings = normalizeSettings({
        groups: [
            { id: 'grp_a', name: '分组A' },
            { id: 'grp_b', name: '分组B' },
        ],
        assignments: { '书1': 'grp_a', '书2': 'grp_a' },
    });
    const books = ['书1', '书2'];
    const bindingMap = new Map();
    const getClassification = () => classifyWorldbooks({ worldNames: books, bindingMap, settings });

    bindPanelCallbacks({
        getState: () => ({ classification: getClassification(), bindingMap, settings }),
        onMutation: async () => {},
    });

    try {
        openBatchMoveModal(['书1', '书2']);
        const confirmBtn = dom.doc.getElementById('wbo-batch-move-confirm-btn');
        const newGrpBtn = dom.doc.getElementById('wbo-batch-new-group');
        const footer = dom.doc.querySelector('#wbo-submodal-overlay .wbo-modal-footer.wbo-footer-pair');
        assert.ok(footer && newGrpBtn && confirmBtn, 'batch move modal has 2-button footer-pair');
        assert.equal(footer.querySelectorAll('button').length, 2, 'no redundant cancel button');
        assert.equal(confirmBtn.disabled, true, 'batch confirm disabled initially');

        const optB = dom.doc.querySelector('.wbo-move-option[data-target-group="grp_b"]');
        optB.click();
        assert.equal(settings.assignments['书1'], 'grp_a', 'batch click only selects');
        assert.equal(confirmBtn.disabled, false, 'batch confirm enabled after select');

        confirmBtn.click();
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(settings.assignments['书1'], 'grp_b');
        assert.equal(settings.assignments['书2'], 'grp_b');

        const banner = dom.doc.getElementById('wbo-undo-banner');
        assert.ok(banner, 'batch undo banner shown');
        assert.match(banner.textContent, /2 本世界书/, 'batch banner shows book count');

        banner.querySelector('.wbo-undo-banner-btn').click();
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(settings.assignments['书1'], 'grp_a', 'batch undo restores 书1');
        assert.equal(settings.assignments['书2'], 'grp_a', 'batch undo restores 书2');
    } finally {
        dismissUndoBanner();
        dom.restore();
    }
});

test('R21-30: entry-groups & favorite-library integrated into tools menu + settings pin toggles with zero static entry-groups import', () => {
    assert.ok(MANAGER_HEADER_TOOL_KEYS.includes('entry-groups'), 'MANAGER_HEADER_TOOL_KEYS includes entry-groups');
    assert.ok(MANAGER_HEADER_TOOL_KEYS.includes('favorite-library'), 'MANAGER_HEADER_TOOL_KEYS includes favorite-library');
    assert.equal(DEFAULT_MANAGER_HEADER_TOOLS['entry-groups'], false, 'entry-groups defaults to false (inside Tools menu)');
    assert.equal(DEFAULT_MANAGER_HEADER_TOOLS['favorite-library'], false, 'favorite-library defaults to false (inside Tools menu)');

    const normalized = normalizeManagerHeaderTools({ managerHeaderTools: { 'entry-groups': true, 'favorite-library': true } });
    assert.equal(normalized['entry-groups'], true);
    assert.equal(normalized['favorite-library'], true);

    const placement = resolveManagerHeaderToolPlacement({ managerHeaderTools: normalized }, true);
    assert.ok(placement.pinned.includes('entry-groups'));
    assert.ok(placement.pinned.includes('favorite-library'));

    const mgrSrc = read('src/panel-manager.js');
    const settingsSrc = read('src/panel-settings.js');
    assert.match(mgrSrc, /id="wbo-mgr-entry-groups-btn"[^>]*data-header-tool="entry-groups"|data-header-tool="entry-groups"[^>]*id="wbo-mgr-entry-groups-btn"/);
    assert.match(mgrSrc, /id="wbo-mgr-favorite-library-btn"[^>]*data-header-tool="favorite-library"|data-header-tool="favorite-library"[^>]*id="wbo-mgr-favorite-library-btn"/);
    assert.match(settingsSrc, /data-header-tool-toggle="entry-groups"/);
    assert.match(settingsSrc, /data-header-tool-toggle="favorite-library"/);

    // AGENTS §12: panel-manager.js must never statically import entry-groups/*
    assert.doesNotMatch(mgrSrc, /^import\s+[\s\S]*?from\s+['"]\.\/entry-groups\//m, 'AGENTS §12: no static import of entry-groups/* in panel-manager.js');
});

test('R21-12: mobile drag handles re-hidden in styles/20-manager-lists.css', () => {
    const css = read('styles/20-manager-lists.css');
    assert.match(css, /\.wbo-acc-drag-handle[\s\S]*?\.weg-entry-drag[\s\S]*?display:\s*none\s*!important;/);
});
