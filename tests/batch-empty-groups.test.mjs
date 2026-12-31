import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    classifyWorldbooks,
    installMockNativeFilterDom,
    normalizeSettings,
    SPECIAL_GROUPS,
} from './core-prelude.mjs';
import { bindPanelCallbacks, disposePopoverGlobalListeners } from '../src/panel-window.js';
import { closeManagerModal, openManagerModal } from '../src/panel-manager.js';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

function setupManagerTestEnv({ groups = [], assignments = {}, worldNames = [], activeGlobals = [], activeFilterGroupId } = {}) {
    const dom = installMockNativeFilterDom();
    const toasts = [];
    const prevToastr = globalThis.toastr;
    globalThis.toastr = {
        success: (msg) => toasts.push({ level: 'success', msg: String(msg) }),
        info: (msg) => toasts.push({ level: 'info', msg: String(msg) }),
        warning: (msg) => toasts.push({ level: 'warning', msg: String(msg) }),
        error: (msg) => toasts.push({ level: 'error', msg: String(msg) }),
    };
    const settings = normalizeSettings({
        groups,
        assignments,
        ...(activeFilterGroupId ? { activeFilterGroupId } : {}),
    });
    const getClassification = () => classifyWorldbooks({
        worldNames,
        settings,
        activeGlobalWorldNames: activeGlobals,
    });
    let mutations = 0;
    bindPanelCallbacks({
        getState: () => ({
            settings,
            classification: getClassification(),
        }),
        onMutation: async () => {
            mutations += 1;
        },
    });
    return {
        dom,
        settings,
        toasts,
        getMutations: () => mutations,
        cleanup() {
            try { closeManagerModal(); } catch {}
            disposePopoverGlobalListeners();
            globalThis.toastr = prevToastr;
            dom.restore();
        },
    };
}

function dispatchClick(el) {
    el.dispatchEvent(new Event('click', { bubbles: true }));
}

function toggleCheckbox(cb, checked) {
    cb.checked = checked;
    cb.dispatchEvent(new Event('click', { bubbles: true }));
}

test('batch mode: empty custom groups can be checked and dissolved while virtual empty groups stay disabled and select-all ignores empty groups', async () => {
    const env = setupManagerTestEnv({
        groups: [
            { id: 'grp_empty_1', name: '空分组甲', color: '#4a78a8' },
            { id: 'grp_empty_2', name: '空分组乙', color: '#39775f' },
            { id: 'grp_full', name: '有书分组', color: '#a06050' },
            { id: 'grp_global_only', name: '仅全局书分组', color: '#7a5ca8' },
        ],
        assignments: {
            'BookAlpha': 'grp_full',
            'BookBeta': 'grp_full',
            'GlobalBook': 'grp_global_only',
        },
        worldNames: ['BookAlpha', 'BookBeta', 'GlobalBook'],
        activeGlobals: ['GlobalBook'],
    });
    try {
        openManagerModal();
        const overlay = env.dom.doc.getElementById('wbo-manager-overlay');
        assert.ok(overlay, 'manager modal opened');

        // Enter batch mode
        dispatchClick(overlay.querySelector('#wbo-mgr-batch-btn'));

        const emptyCheck1 = overlay.querySelector('.wbo-group[data-group-id="grp_empty_1"] .wbo-batch-group-check');
        const emptyCheck2 = overlay.querySelector('.wbo-group[data-group-id="grp_empty_2"] .wbo-batch-group-check');
        const fullCheck = overlay.querySelector('.wbo-group[data-group-id="grp_full"] .wbo-batch-group-check');
        const globalOnlyCheck = overlay.querySelector('.wbo-group[data-group-id="grp_global_only"] .wbo-batch-group-check');

        assert.ok(emptyCheck1 && !emptyCheck1.disabled && emptyCheck1.getAttribute('data-empty-custom-group') === '1', 'empty custom group 1 checkbox is enabled');
        assert.ok(emptyCheck2 && !emptyCheck2.disabled && emptyCheck2.getAttribute('data-empty-custom-group') === '1', 'empty custom group 2 checkbox is enabled');
        assert.ok(fullCheck && !fullCheck.disabled && fullCheck.getAttribute('data-empty-custom-group') === null, 'non-empty custom group checkbox is enabled');
        assert.ok(globalOnlyCheck && globalOnlyCheck.getAttribute('data-empty-custom-group') === null, 'custom group with assigned book is NOT treated as empty');

        const countEl = overlay.querySelector('#wbo-batch-count');
        const moveBtn = overlay.querySelector('#wbo-batch-move-btn');
        const ungroupBtn = overlay.querySelector('#wbo-batch-ungroup-btn');
        const exportBtn = overlay.querySelector('#wbo-batch-export-btn');
        const delBtn = overlay.querySelector('#wbo-batch-del-btn');
        const toggleAllBtn = overlay.querySelector('#wbo-batch-toggle-all');

        // Protection rule: select-all only selects books, never empty groups
        dispatchClick(toggleAllBtn);
        assert.equal(countEl.textContent, '已选 3 本');
        assert.equal(emptyCheck1.checked, false, 'select-all must not check empty custom group 1');
        assert.equal(emptyCheck2.checked, false, 'select-all must not check empty custom group 2');
        assert.equal(ungroupBtn.textContent, '解除分组');

        // Unselect all books
        dispatchClick(toggleAllBtn);
        assert.equal(countEl.textContent, '已选 0 本');

        // Select two empty custom groups
        toggleCheckbox(emptyCheck1, true);
        assert.equal(countEl.textContent, '已选 1 个空分组');
        assert.equal(moveBtn.disabled, true, 'move stays disabled when only empty groups selected');
        assert.equal(exportBtn.disabled, true, 'export stays disabled when only empty groups selected');
        assert.equal(ungroupBtn.disabled, false, 'ungroup/dissolve enabled when empty groups selected');
        assert.equal(ungroupBtn.textContent, '解散空分组');
        assert.equal(delBtn.disabled, false, 'delete button also enabled for empty groups');

        toggleCheckbox(emptyCheck2, true);
        assert.equal(countEl.textContent, '已选 2 个空分组');

        // Dissolve selected empty groups
        dispatchClick(ungroupBtn);
        await new Promise((r) => setTimeout(r, 20));

        assert.deepEqual(env.settings.groups.map((g) => g.id), ['grp_full', 'grp_global_only'], 'both empty custom groups removed');
        assert.ok(env.settings.undoSnapshots.length >= 1, 'undo snapshot recorded');
        assert.equal(env.settings.undoSnapshots[env.settings.undoSnapshots.length - 1].label, '解散空分组');
        assert.ok(env.toasts.some((t) => t.level === 'success' && /已解散 2 个空分组/.test(t.msg)));
    } finally {
        env.cleanup();
    }
});

test('batch mode: virtual empty group checkbox stays disabled and cannot be checked', () => {
    const env = setupManagerTestEnv({
        groups: [],
        assignments: {},
        worldNames: [],
    });
    try {
        openManagerModal();
        const overlay = env.dom.doc.getElementById('wbo-manager-overlay');
        dispatchClick(overlay.querySelector('#wbo-mgr-batch-btn'));

        // Simulate rendered empty virtual groups (ungrouped / character / active-global) and verify syncBatchBarUi disables them
        const list = overlay.querySelector('#wbo-mgr-groups-list');
        list.innerHTML = [SPECIAL_GROUPS.UNGROUPED, SPECIAL_GROUPS.CHARACTER, '__active_global__']
            .map((gid) => `<div class="wbo-group" data-group-id="${gid}"><input type="checkbox" class="wbo-batch-check wbo-batch-group-check" data-action="toggle-batch-group" data-group-id="${gid}"></div>`)
            .join('');
        // Re-sync via clicking toggle-batch-group on each virtual group
        for (const gid of [SPECIAL_GROUPS.UNGROUPED, SPECIAL_GROUPS.CHARACTER, '__active_global__']) {
            const cb = list.querySelector(`.wbo-group[data-group-id="${gid}"] .wbo-batch-group-check`);
            dispatchClick(cb);
            assert.equal(overlay.querySelector('#wbo-batch-count').textContent, '已选 0 本', `virtual group ${gid} click is a no-op`);
        }
        // Trigger syncBatchBarUi by clicking select-all on empty list
        dispatchClick(overlay.querySelector('#wbo-batch-toggle-all'));
        for (const gid of [SPECIAL_GROUPS.UNGROUPED, SPECIAL_GROUPS.CHARACTER, '__active_global__']) {
            const cb = list.querySelector(`.wbo-group[data-group-id="${gid}"] .wbo-batch-group-check`);
            assert.equal(cb.disabled, true, `empty virtual group ${gid} checkbox must be disabled`);
            assert.equal(cb.checked, false, `empty virtual group ${gid} checkbox must stay unchecked`);
        }
    } finally {
        env.cleanup();
    }
});

test('batch mode: mixed selection of books and empty custom groups shows combined count and ungroups + dissolves together', async () => {
    const env = setupManagerTestEnv({
        groups: [
            { id: 'grp_empty', name: '待清理空组', color: '#4a78a8' },
            { id: 'grp_books', name: '有书分组', color: '#39775f' },
        ],
        assignments: {
            'StoryOne': 'grp_books',
        },
        worldNames: ['StoryOne'],
    });
    try {
        openManagerModal();
        const overlay = env.dom.doc.getElementById('wbo-manager-overlay');
        dispatchClick(overlay.querySelector('#wbo-mgr-batch-btn'));

        const emptyCheck = overlay.querySelector('.wbo-group[data-group-id="grp_empty"] .wbo-batch-group-check');
        const bookCheck = overlay.querySelector('.wbo-book-row[data-book="StoryOne"] .wbo-book-main');
        const countEl = overlay.querySelector('#wbo-batch-count');
        const ungroupBtn = overlay.querySelector('#wbo-batch-ungroup-btn');
        const moveBtn = overlay.querySelector('#wbo-batch-move-btn');
        const exportBtn = overlay.querySelector('#wbo-batch-export-btn');

        dispatchClick(bookCheck);
        assert.ok(bookCheck.closest('.wbo-book-row').classList.contains('is-batch-selected'));
        toggleCheckbox(emptyCheck, true);

        assert.equal(countEl.textContent, '已选 1 本 · 1 个空分组');
        assert.equal(ungroupBtn.textContent, '解除分组');
        assert.equal(moveBtn.disabled, false);
        assert.equal(exportBtn.disabled, false);

        dispatchClick(ungroupBtn);
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(env.settings.assignments.StoryOne, undefined, 'selected book ungrouped');
        assert.deepEqual(env.settings.groups.map((g) => g.id), ['grp_books'], 'empty custom group dissolved');
        assert.ok(env.settings.undoSnapshots.length >= 1, 'undo snapshot recorded for combined action');
        assert.ok(env.toasts.some((t) => t.level === 'success' && /已解除 1 本世界书的分组，并解散 1 个空分组/.test(t.msg)));
    } finally {
        env.cleanup();
    }
});

test('batch mode: exiting batch mode clears selected empty groups and CSS enforces 3-col/2-col nowrap footer & disabled checkbox state', () => {
    const env = setupManagerTestEnv({
        groups: [{ id: 'grp_empty', name: '空组', color: '#4a78a8' }],
        worldNames: [],
    });
    try {
        openManagerModal();
        const overlay = env.dom.doc.getElementById('wbo-manager-overlay');
        const batchBtn = overlay.querySelector('#wbo-mgr-batch-btn');
        dispatchClick(batchBtn);

        const emptyCheck = overlay.querySelector('.wbo-group[data-group-id="grp_empty"] .wbo-batch-group-check');
        toggleCheckbox(emptyCheck, true);
        assert.equal(overlay.querySelector('#wbo-batch-count').textContent, '已选 1 个空分组');

        // Exit and re-enter batch mode -> selection must be cleared
        dispatchClick(batchBtn);
        dispatchClick(batchBtn);
        assert.equal(overlay.querySelector('#wbo-batch-count').textContent, '已选 0 本');
        const emptyCheckAfter = overlay.querySelector('.wbo-group[data-group-id="grp_empty"] .wbo-batch-group-check');
        assert.equal(emptyCheckAfter.checked, false);
    } finally {
        env.cleanup();
    }

    const css20 = read('styles/20-manager-lists.css');
    const css95 = read('styles/95-ui-liquid.css');
    assert.match(css20, /\.wbo-batch-import-footer\.is-triple\s*\{[\s\S]*?grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(css20, /\.wbo-batch-import-footer\s*>\s*\.wbo-btn\s*\{[\s\S]*?white-space:\s*nowrap/);
    assert.match(css20, /input\[type="checkbox"\]\.wbo-batch-check:disabled/);
    assert.match(css95, /\.wbo-batch-import-footer\s*>\s*\.wbo-btn/);
    assert.match(css95, /input\[type="checkbox"\]\.wbo-batch-check:disabled/);
});
