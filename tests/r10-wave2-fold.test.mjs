import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { installMockNativeFilterDom, normalizeSettings, classifyWorldbooks } from './core-prelude.mjs';
import { getBatchIoLimits, inspectBatchImportSources, openBatchWorldbookImportDialog,
    exportWorldbooksSequentially, createWorldbookExportSession, chooseOversizeExport, cleanupBatchWorldbookExportUrls, exportBatchWorldbooks } from '../src/batch-worldbook-io.js';
import { openConfirmDialog, bindPanelCallbacks, closeSubModal } from '../src/panel-window.js';
import { openManagerModal, closeManagerModal } from '../src/panel-manager.js';
import { createManagerRowQueue } from '../src/manager-row-queue.js';

test('one informed export choice, dismissal and fresh retry never imply single ZIP', async () => {
    for (const code of ['fileCount', 'zipBytes', 'hardCount', 'hardBytes']) {
        const hard = code.startsWith('hard');
        for (const [answer, expected] of [[true, 'safe'], ['single', hard ? null : 'single'],
            [false, null], ['dismiss', null], ['cancel', null], [undefined, null]]) {
            let calls = 0;
            const result = await chooseOversizeExport(async options => {
                calls++;
                assert.equal(options.dismissValue, 'dismiss');
                assert.equal(options.cancelText, '取消');
                assert.match(options.confirmText, /分批导出.*推荐/);
                assert.equal(options.singleText, hard ? null : '单包导出');
                assert.match(options.message, hard ? /无法生成单包/ : /闪退/);
                return answer;
            }, '1 MB', () => false, code);
            assert.equal(result, expected);
            assert.equal(calls, 1);
        }
    }
    let closed = false;
    assert.equal(await chooseOversizeExport(async () => { closed = true; return 'single'; }, '1 MB', () => closed), null);
    assert.equal(await chooseOversizeExport(assert.fail, '1 MB', () => true), null);
    assert.equal(await chooseOversizeExport(async () => true, '1 MB', () => false), 'safe');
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
    assert.equal(retriedSplit.volumes.length, 1, 'only the first batch may be retained');
    assert.equal(retriedSplit.exported.length, 1);
    assert.match(dlg1.modal.querySelector('[data-batch-export-start]').textContent, /下一批/);
    const second = await dlg1.runNext();
    assert.equal(second.exported[0].filename, 'BigB.json');
    assert.equal(retriedSplit.volumes.length, 0);
    assert.deepEqual(answers, []);
    closeSubModal({ overlay: dlg1.overlay, force: true });

    const singleAnswers = ['single'];
    const dlg2 = await exportBatchWorldbooks(names.slice(0, 2), {
        lowMemory: true,
        confirmDialog: async () => singleAnswers.shift(),
    });
    selectSingleMode(dlg2.modal);
    const explicitSingle = await dlg2.runNext();
    assert.ok(explicitSingle && explicitSingle.volumes.length === 1, 'explicit single choice within the hard ceiling');
    assert.equal(explicitSingle.exported.length, 2);
    assert.deepEqual(singleAnswers, []);
    closeSubModal({ overlay: dlg2.overlay, force: true });

    let prompts = 0;
    const fallback = await exportBatchWorldbooks(names, {
        lowMemory: true,
        confirmDialog: async () => { prompts++; return 'single'; },
    });
    selectSingleMode(fallback.modal);
    const bounded = await fallback.runNext();
    assert.equal(prompts, 1, 'new byte evidence never triggers a second prompt');
    assert.equal(bounded.exported.length, 1);
    assert.match(fallback.modal.querySelector('[data-export-save-status]').textContent, /超过安全上限.*分批/);
    assert.match(fallback.modal.querySelector('[data-batch-export-start]').textContent, /下一批/);
    closeSubModal({ overlay: fallback.overlay, force: true });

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

test('oversize JSON stays eligible, cancellation writes nothing and confirmation reinspects the same files', async t => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    bindPanelCallbacks({ getState: () => ({ settings: normalizeSettings({}) }), onMutation: async () => {} });
    t.after(() => { closeSubModal({ all: true, force: true }); dom.restore(); });
    const reads = [], writes = [], prompts = [];
    const files = [9, 25, 26].map(mb => {
        const file = new File([JSON.stringify({ entries: { 0: { uid: 0, content: 'body' } } })], 'Book' + mb + '.json');
        Object.defineProperty(file, 'size', { get() { reads.push(mb); return mb * 1024 ** 2; } });
        return file;
    });
    const limits = getBatchIoLimits(true);
    const plan = await inspectBatchImportSources(files, limits, { autoBatch: true });
    assert.deepEqual(plan.items.map(item => item.limitCode), Array(3).fill('fileBytes'));
    const broken = await inspectBatchImportSources([new File(['broken'], 'bad.zip')], limits);
    assert.equal(broken.items[0].status, 'failed');
    assert.ok(!broken.limitCode);
    const dialog = await openBatchWorldbookImportDialog(files, {
        lowMemory: true, yieldBetween: false, fetchExistingNames: async () => [],
        saveWorldbook: async name => { writes.push(name); return { ok: true, name }; },
        confirmDialog: async options => { prompts.push(options); reads.length = 0; return prompts.length > 1; },
    });
    const start = dialog.modal.querySelector('[data-batch-import-start]');
    start.click();
    await wait(15);
    assert.equal(prompts.length, 1);
    assert.deepEqual(writes, []);
    start.click();
    for (let i = 0; i < 50 && writes.length < 3; i++) await wait(10);
    assert.equal(prompts.length, 2);
    assert.deepEqual([...new Set(reads)], [9, 25, 26]);
    assert.deepEqual(writes, ['Book9', 'Book25', 'Book26']);
    assert.equal(getBatchIoLimits(true).maxFileBytes, 8 * 1024 ** 2);
});

test('single book retry rereads the same batch and never bypasses real resource failures', async () => {
    const reads = [];
    const options = {
        limits: { maxFileBytes: 60, maxTotalBytes: 128, maxZipBytes: 120, maxFiles: 2 },
        loadWorldbook: async name => { reads.push(name); return { entries: { 0: { content: name.repeat(150) } } }; },
        yieldBetween: false, compress: false,
    };
    const session = createWorldbookExportSession(['a', 'b'], { ...options, batchSize: 1 });
    const result = await session.next();
    assert.equal(result.exceededLimit, true);
    assert.equal(result.limitCode, 'fileBytes');
    assert.equal(await chooseOversizeExport(async () => false, '60 B', () => false, result.limitCode), null);
    assert.equal(await chooseOversizeExport(async () => true, '60 B', () => false, result.limitCode), 'retry');
    assert.ok((await session.next({ retry: true, allowLargeFiles: true })).blob);
    assert.deepEqual(reads, ['a', 'a']);
    assert.equal((await session.next()).limitCode, 'fileBytes');
    session.dispose();
    const zip = await exportWorldbooksSequentially(['a', 'b'], { ...options, allowLargeFiles: true });
    assert.equal(zip.limitCode, 'zipBytes');
    const count = await exportWorldbooksSequentially(['a', 'b', 'c'], options);
    assert.equal(count.limitCode, 'fileCount');
    const failure = await exportWorldbooksSequentially(['a'], {
        ...options, loadWorldbook: async () => { throw new RangeError('超过单文件上限'); },
    });
    assert.ok(!failure.exceededLimit);
    assert.equal(failure.failed.length, 1);
});
