import assert from 'node:assert/strict';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { validateStage } from '../src/entry-groups/panel-entries.js';
import { normalizeBookConfig } from '../src/entry-groups/core.js';
import { withWorldbookWriteLock } from '../src/host.js';

test('WB-03 validates fresh UIDs, sparse readonly slots and changed membership', () => {
    const rows = ['1', '7', '20'].map(uid => ({ uid }));
    const base = normalizeBookConfig({ groups: [{ id: 'g', name: '组' }] });
    const stage = { base, config: structuredClone(base), uids: rows.map(row => row.uid), order: ['20', '7', '1'] };
    const verify = () => validateStage(stage, rows, new Set(['7']));
    assert.doesNotThrow(verify);
    stage.config.assignments[7] = 'g';
    assert.throws(verify, /只读/);
    delete stage.config.assignments[7];
    stage.config.pinnedEntryUids.push('7');
    assert.throws(verify, /只读/);
    stage.config.pinnedEntryUids = [];
    stage.order = ['1', '20', '7'];
    assert.throws(verify, /只读/);
    stage.order = ['1', '7', '1'];
    assert.throws(verify, /顺序/);
    stage.order = undefined;
    rows.reverse();
    assert.throws(verify, /顺序/);
    rows.pop();
    assert.throws(verify, /条目/);
});

const tick = () => new Promise(resolve => setTimeout(resolve, 10));

async function withPanel(run) {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const panel = await import('../src/entry-groups/panel.js');
    const old = { SillyTavern: globalThis.SillyTavern, fetch: globalThis.fetch };
    const settings = { lastOpenedBook: 'A', books: { A: {
        groups: [{ id: 'g1', name: '甲' }], assignments: { 0: 'g1' },
    } } };
    const context = { characters: [], extensionSettings: { worldbook_entry_groups: settings },
        getWorldInfoNames: () => ['A', 'B'], saveSettingsDebounced() {} };
    globalThis.SillyTavern = { getContext: () => context };
    const data = { entries: [{ uid: 0, displayIndex: 0, comment: '甲' }, { uid: 1, displayIndex: 1, comment: '乙' }] };
    const calls = { reads: 0, writes: 0, edits: 0 };
    globalThis.fetch = async url => {
        if (String(url).endsWith('/worldinfo/get')) ++calls.reads;
        if (String(url).endsWith('/worldinfo/edit')) ++calls.edits;
        return { ok: true, json: async () => structuredClone(data) };
    };
    const find = selector => dom.doc.querySelector(selector);
    const click = selector => {
        const button = find(selector);
        assert.ok(button, selector);
        button.click();
    };
    const action = name => click(`[data-weg-footer-action="${name}"]`);
    try {
        panel.bindPanelCallbacks({ onSettingsChanged: () => { ++calls.writes; } });
        await panel.openEntryGroupsModal({ worldName: 'A' });
        calls.writes = 0;
        await run({ settings, data, calls, find, click, action, modal: find('.weg-modal'), dom });
    } finally {
        panel.teardownPanels();
        Object.assign(globalThis, old);
        dom.restore();
    }
}

test('WB-03 pin, undo, batch, cancel and close retain settings until Save', () =>
    withPanel(async ({ settings, calls, find, click, action, modal }) => {
        const pin = '[data-weg-pin-group="g1"]';
        const bar = find('[data-weg-stage-bar]');
        const before = structuredClone(settings.books);
        assert.equal(bar.hidden, true);
        assert.ok(find('[data-weg-resize-handle]'));
        click(pin);
        assert.equal(modal.dataset.wegStageCount, '1');
        assert.deepEqual(settings.books, before);
        action('undo');
        assert.equal(bar.hidden, true);
        action('enter-batch');
        assert.equal(bar.hidden, false);
        action('select-visible');
        assert.equal(find('.weg-footer-status strong').textContent, '2');
        assert.equal(find('[data-weg-footer-action="batch-move"]').disabled, false);
        action('exit-batch');
        click(pin);
        click('#weg-btn-close');
        click('#weg-discard-stay-btn');
        assert.equal(modal.dataset.wegStageCount, '1');
        action('cancel');
        click('#weg-discard-drop-btn');
        assert.equal(bar.hidden, true);
        assert.deepEqual(settings.books, before);
        assert.equal(calls.writes, 0);
        assert.equal(calls.edits, 0);
    }));

test('WB-03 queued save rechecks the book inside the lock, retains changes on failure and retries once', () =>
    withPanel(async ({ settings, data, calls, find, click, action, modal }) => {
        click('[data-weg-pin-group="g1"]');
        const before = calls.reads;
        await withWorldbookWriteLock('A', async () => {
            action('save');
            await tick();
            assert.equal(modal.dataset.wegSaving, 'true');
            assert.equal(calls.reads, before);
            data.entries.push({ uid: 2 });
        });
        await tick();
        assert.match(modal.dataset.wegStageError, /条目/);
        assert.equal(calls.writes, 0);
        assert.equal(modal.dataset.wegStageCount, '1');
        data.entries.pop();
        settings.books.A.groups[0].name = '并发修改';
        action('save');
        await tick();
        assert.match(modal.dataset.wegStageError, /其他位置/);
        assert.equal(settings.books.A.groups[0].name, '并发修改');
        settings.books.A.groups[0].name = '甲';
        action('save');
        await tick();
        assert.equal(modal.dataset.wegStageError, '');
        assert.equal(calls.writes, 1);
        assert.equal(calls.edits, 0);
        assert.equal(find('[data-weg-stage-bar]').hidden, true);
        assert.deepEqual(settings.books.A.pinnedGroupIds, ['g1']);
    }));

test('WB-03 rejected switch keeps the old book and confirmed switch discards its draft', () =>
    withPanel(async ({ settings, dom, click, find, modal }) => {
        click('[data-weg-pin-group="g1"]');
        const select = find('#weg-book-select');
        const change = () => {
            select.value = 'B';
            select.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        };
        change();
        click('#weg-discard-stay-btn');
        assert.equal(select.value, 'A');
        change();
        click('#weg-discard-drop-btn');
        await tick();
        assert.equal(select.value, 'B');
        assert.equal(modal.dataset.wegStageCount, '0');
        assert.deepEqual(settings.books.A.pinnedGroupIds, []);
    }));
