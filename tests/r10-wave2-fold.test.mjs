import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { installMockNativeFilterDom, normalizeSettings, classifyWorldbooks } from './core-prelude.mjs';
import { chooseOversizeExport, cleanupBatchWorldbookExportUrls, exportBatchWorldbooks } from '../src/batch-worldbook-io.js';
import { openConfirmDialog, bindPanelCallbacks, closeSubModal } from '../src/panel-window.js';
import { openManagerModal, closeManagerModal } from '../src/panel-manager.js';
import { createManagerRowQueue } from '../src/manager-row-queue.js';

test('oversize ZIP needs two explicit decisions, cancellation permits a fresh retry', async () => {
    for (const [answers, expected] of [[[true], 'volume'], [[false, true], 'single'],
        [[false, false], null], [['dismiss'], null], [[false, 'dismiss'], null], [[undefined], null]]) {
        const result = await chooseOversizeExport(async options => {
            assert.equal(options.dismissValue, 'dismiss');
            return answers.shift();
        }, '1 MB', () => false);
        assert.equal(result, expected);
        assert.equal(answers.length, 0);
    }
    assert.equal(await chooseOversizeExport(async () => true, '1 MB', () => true), null);
    assert.equal(await chooseOversizeExport(async () => true, '1 MB', () => false), 'volume');
});

test('ESC, backdrop, modal disposal and dialog creation failure preserve dismissal sentinel', async t => {
    const prevDoc = globalThis.document;
    try {
        delete globalThis.document;
        assert.equal(await openConfirmDialog({ dismissValue: 'dismiss' }), 'dismiss');
    } finally {
        globalThis.document = prevDoc;
    }
    const dom = installMockNativeFilterDom();
    t.after(() => dom.restore());
    for (const action of ['Escape', 'click', 'dispose']) {
        const answer = openConfirmDialog({ dismissValue: 'dismiss' });
        const overlay = dom.doc.querySelector('.wbo-submodal-overlay');
        if (action === 'Escape') overlay.dispatchEvent(new dom.MockEvent('keydown', { key: action, bubbles: true }));
        else if (action === 'click') overlay.click();
        else closeSubModal({ all: true, force: true });
        assert.equal(await answer, 'dismiss');
    }
});

test('exportBatchWorldbooks oversize flow aborts cleanly on dismiss/parent-close, restores config for retry, and honors split vs explicit single', async t => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const names = ['BigA', 'BigB', 'BigC', 'BigD', 'BigE'];
    const bigPayload = randomBytes(4.8 * 1024 * 1024).toString('base64');
    const prevTavern = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({}) }) };
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (String(url).includes('/list')) return { ok: true, json: async () => names.map(file_id => ({ file_id })) };
        const name = JSON.parse(options.body).name;
        return { ok: true, json: async () => ({ name, entries: { 0: { uid: 0, comment: name, content: bigPayload } } }) };
    });
    t.after(() => {
        cleanupBatchWorldbookExportUrls();
        closeSubModal({ all: true, force: true });
        globalThis.SillyTavern = prevTavern;
        dom.restore();
    });

    const selectSingleMode = (modal) => {
        const singleRadio = modal.querySelector('[data-export-mode="single"]');
        singleRadio.checked = true;
        singleRadio.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        const volumeSelect = modal.querySelector('[data-export-volume-select]');
        if (volumeSelect) volumeSelect.value = '4';
    };

    const answers = ['dismiss', true];
    const dlg1 = await exportBatchWorldbooks(names, {
        lowMemory: true,
        confirmDialog: async (opts) => {
            assert.equal(opts.dismissValue, 'dismiss');
            return answers.shift();
        },
    });
    selectSingleMode(dlg1.modal);
    const aborted = await dlg1.runNext();
    assert.equal(aborted, null, 'dismissing oversize prompt aborts without exporting');
    assert.equal(dlg1.modal.querySelector('[data-batch-export-config]').hidden, false, 'config restored for retry');
    assert.equal(dlg1.modal.querySelector('[data-batch-export-progress]').hidden, true);
    assert.equal(dlg1.modal.querySelector('[data-batch-export-start]').hidden, false);
    assert.equal(dlg1.modal.querySelector('[data-batch-export-volumes]').hidden, true);

    const retriedSplit = await dlg1.runNext();
    assert.ok(retriedSplit && retriedSplit.volumes.length >= 2, 'retry runs batch 1 cleanly and splits into volumes');
    closeSubModal({ overlay: dlg1.overlay, force: true });

    const singleAnswers = [false, true];
    const dlg2 = await exportBatchWorldbooks(names, {
        lowMemory: true,
        confirmDialog: async () => singleAnswers.shift(),
    });
    selectSingleMode(dlg2.modal);
    const explicitSingle = await dlg2.runNext();
    assert.ok(explicitSingle && explicitSingle.volumes.length === 1, 'explicit two-step confirmation exports single oversize ZIP');
    closeSubModal({ overlay: dlg2.overlay, force: true });

    let dlg3Ref = null;
    dlg3Ref = await exportBatchWorldbooks(names, {
        lowMemory: true,
        confirmDialog: async () => {
            closeSubModal({ overlay: dlg3Ref.overlay, force: true });
            return true;
        },
    });
    selectSingleMode(dlg3Ref.modal);
    assert.equal(await dlg3Ref.runNext(), null, 'closing parent window during prompt aborts safely');
});

test('first search fold follows visible state and leaves stored collapse untouched', async t => {
    const dom = installMockNativeFilterDom();
    t.after(() => { closeManagerModal(); dom.restore(); });
    const settings = normalizeSettings({ groups: [{ id: 'g', name: 'Group', collapsed: true }], assignments: { Alpha: 'g' } });
    const classification = classifyWorldbooks({ settings, worldNames: ['Alpha', 'Beta'] });
    bindPanelCallbacks({ getState: () => ({ settings, classification }), onMutation() {} });
    openManagerModal();
    const group = () => dom.doc.querySelector('.wbo-group[data-group-id="g"]');
    const search = dom.doc.querySelector('#wbo-mgr-search-input');
    const query = async text => {
        search.value = text;
        search.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        await wait(180);
    };
    assert.ok(group().classList.contains('is-collapsed'));
    await query('Alpha');
    const node = group();
    assert.ok(node.querySelector('.wbo-group-body'));
    node.querySelector('.wbo-group-toggle').click();
    assert.ok(node.isConnected && !node.querySelector('.wbo-group-body'));
    node.querySelector('.wbo-group-toggle').click();
    assert.ok(node.querySelector('.wbo-group-body'));
    await query('');
    assert.ok(group().classList.contains('is-collapsed'));
    assert.equal(settings.groups[0].collapsed, true);
});

test('rapid group replacement has independent budget, drops stale work and preserves neighbor', () => {
    const tasks = [];
    const runtime = { requestAnimationFrame: f => tasks.push(f), requestIdleCallback: f => tasks.push(f) };
    const queue = createManagerRowQueue({ firstRows: 1, chunkSize: 1, runtime });
    function body(id) {
        const el = { isConnected: true, classList: { add() {}, remove() {} }, setAttribute() {}, removeAttribute() {},
            getAttribute: () => id, closest: () => el, insertAdjacentHTML(_, html) { this.innerHTML += html; } };
        el.parentElement = { isConnected: true, querySelectorAll: () => [el] };
        return el;
    }
    const a = body('a'), b = body('b'), next = body('a');
    const render = rows => rows.join('');
    queue.expandGroup('b', ['1','2'], b, null, render);
    queue.expandGroup('a', ['x','y'], a, null, render);
    tasks.shift()();
    tasks.shift()();
    queue.cancelGroup('a');
    queue.expandGroup('a', ['A','B','C'], next, null, render);
    assert.equal(next.innerHTML, 'A');
    while (tasks.length) tasks.shift()();
    assert.deepEqual([a.innerHTML, b.innerHTML, next.innerHTML], ['x', '12', 'ABC']);
});
