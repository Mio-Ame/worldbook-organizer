import test from 'node:test';
import assert from 'node:assert/strict';
import { SPECIAL_GROUPS, normalizeSettings, classifyWorldbooks } from '../src/core.js';
import { managerPillSections } from '../src/panel-manager-list.js';
import { applyPickerListCap } from '../src/native-filter/picker-height.js';
import { createPickerRows } from '../src/native-filter/picker-rows.js';

function globals(t, values) {
    for (const [name, value] of Object.entries(values)) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, name);
        globalThis[name] = value;
        t.after(() => {
            if (previous) Object.defineProperty(globalThis, name, previous);
            else delete globalThis[name];
        });
    }
}

test('moving the last ungrouped book removes the pill and returns to all', () => {
    const settings = normalizeSettings({
        groups: [{ id: 'g', name: '测试组' }],
        activeFilterGroupId: SPECIAL_GROUPS.UNGROUPED,
    });
    const pills = () => managerPillSections(settings, classifyWorldbooks({
        worldNames: ['测试书'], bindingMap: new Map(), settings,
    })).map(s => s.id);
    assert.ok(pills().includes(SPECIAL_GROUPS.UNGROUPED));
    assert.equal(settings.activeFilterGroupId, SPECIAL_GROUPS.UNGROUPED);
    settings.assignments['测试书'] = 'g';
    assert.ok(!pills().includes(SPECIAL_GROUPS.UNGROUPED));
    assert.equal(settings.activeFilterGroupId, SPECIAL_GROUPS.DEFAULT);
});

test('initial scan checkpoints before refresh and resumes after cancellation without duplicate reads', async t => {
    const reads = [];
    globals(t, {
        document: { readyState: 'loading', addEventListener() {} },
        SillyTavern: { getContext: () => ({ characters: [] }) },
        fetch: async (url, options) => {
            const avatar = JSON.parse(options.body).avatar_url;
            reads.push(avatar);
            return Response.json({ avatar, data: { extensions: { world: avatar }, description: 'discard' } });
        },
    });
    const { runSilentAutoScanBatch } = await import('../index.js');
    const targets = Array.from({ length: 26 }, (_, i) => ({ avatar: i + '.png', chid: i }));
    let settings = normalizeSettings({});
    let saved;
    const opts = {
        getSettingsFn: () => settings, checkInitialized: () => true,
        saveSettingsFn: () => { saved = structuredClone(settings); },
        attemptedSet: new Set(), markInitialDone: true,
    };
    await runSilentAutoScanBatch(opts);
    assert.equal(settings.hasDoneInitialAutoScan, false);
    const signal = { cancelled: false };
    const first = await runSilentAutoScanBatch({ ...opts, targets, signal, onCheckpoint(done, total) {
        assert.deepEqual([done, total], [12, 26]);
        assert.equal(Object.keys(saved.cachedCharBindings).length, 12);
        signal.cancelled = true;
    } });
    assert.ok(first.cancelled);
    assert.equal(reads.length, 12);
    assert.equal(saved.hasDoneInitialAutoScan, false);
    assert.ok(!JSON.stringify(saved).includes('discard'));
    settings = normalizeSettings(saved);
    const progress = [];
    await runSilentAutoScanBatch({ ...opts, targets, attemptedSet: new Set(),
        onCheckpoint: (done, total) => progress.push([done, total]) });
    assert.deepEqual(progress, [[12, 14], [14, 14]]);
    assert.deepEqual(reads, targets.map(t => t.avatar));
    assert.equal(saved.hasDoneInitialAutoScan, true);
});

test('silent scan throttles changed checkpoint writes and flushes the cancelled tail', async () => {
    const { runSilentAutoScanBatch } = await import('../index.js');
    const targets = Array.from({ length: 72 }, (_, i) => ({ avatar: `${i}.png` }));
    const settings = normalizeSettings({});
    let saves = 0;
    const signal = { cancelled: false };
    const result = await runSilentAutoScanBatch({
        targets,
        signal,
        markInitialDone: true,
        getSettingsFn: () => settings,
        saveSettingsFn: () => { saves += 1; },
        checkInitialized: () => true,
        canFinish: () => true,
        scanFn: async (list, { onChunk }) => {
            const scanned = [];
            for (let start = 0; start < list.length; start += 12) {
                const part = list.slice(start, start + 12).map(({ avatar }) => ({
                    avatar,
                    name: avatar,
                    wboCompactSummary: true,
                    primary: `book-${avatar}`,
                    embedded: null,
                    embeddedEntryCount: 0,
                }));
                scanned.push(...part);
                onChunk(part, scanned.length, list.length);
            }
            return { scanned, done: scanned.length, cancelled: signal.cancelled };
        },
        onCheckpoint(done) {
            if (done === targets.length) signal.cancelled = true;
        },
    });
    assert.equal(result.cancelled, true);
    assert.equal(Object.keys(settings.cachedCharBindings).length, targets.length);
    assert.equal(settings.hasDoneInitialAutoScan, false);
    assert.equal(saves, 3, 'six changed chunks should persist first, every three chunks, and at the final boundary');
});

test('800 books: cap and diagnostics stop reading layout after the visible prefix', t => {
    let probes = 0;
    class Element {
        dataset = {};
        classList = { contains: () => true };
        style = { removeProperty() {}, setProperty() {} };
        closest() { return null; }
        querySelector() { return null; }
        querySelectorAll() { return []; }
        getClientRects() { probes++; return [1]; }
        getBoundingClientRect() {
            probes++;
            const top = (this.index || 0) * 36;
            return { top, height: 36, bottom: top + 36 };
        }
    }
    globals(t, { HTMLElement: Element, innerHeight: 900, innerWidth: 1400,
        document: { getElementById() { return null; } }, getComputedStyle: () => ({}) });
    const list = new Element();
    const section = new Element();
    const body = new Element();
    body.children = Array.from({ length: 800 }, (_, index) => Object.assign(new Element(), { index }));
    section.querySelector = sel => sel.endsWith('body') ? body : sel.endsWith('row') ? body.children[0] : null;
    section.querySelectorAll = () => body.children;
    list.querySelector = sel => sel === '.wbo-mp-row' ? body.children[0] : null;
    list.querySelectorAll = sel => sel.startsWith('.wbo-mp-sec') ? [section] : sel.startsWith('.wbo-mp-row,') ? body.children : [];
    Object.defineProperty(list, 'clientHeight', { get: () => parseInt(list.dataset.wboListMax) || 0 });
    list.getBoundingClientRect = () => ({ top: 0, bottom: list.clientHeight });
    const info = applyPickerListCap(list);
    assert.ok(info?.contentH >= 480 + 36);
    assert.deepEqual(info.rowHeights, Array(8).fill(36));
    assert.ok(info.visibleBookRows >= 8);
    assert.ok(probes < 65, String(probes));
    t.diagnostic(`800 rows, ${probes} geometry reads`);
});

for (const [picker, initial] of [['mobile editor', 24], ['grouped select', 30]]) {
    test(`${picker}: 800 rows share one frame budget and stale callbacks cannot append`, t => {
        let next;
        globals(t, {
            requestAnimationFrame(fn) { next = fn; return 1; },
            cancelAnimationFrame() { next = null; },
        });
        const appended = [];
        const marker = {
            isConnected: true, dataset: { wboTail: '0' },
            insertAdjacentHTML(position, html) {
                appended.push(html.length);
                for (const char of html) this.previousElementSibling = { previousElementSibling: this.previousElementSibling };
            },
            remove() {},
        };
        const list = { isConnected: true, querySelectorAll: () => [marker] };
        const synced = [];
        const queue = createPickerRows(list, initial, (_, rows) => synced.push(rows.length));
        const books = Array(800).fill('x');
        const html = queue.html(books.slice(0, 10), String) + queue.html(books.slice(10), String);
        assert.equal(html.split('<')[0].length, initial);
        queue.mount();
        next();
        next();
        const stale = next;
        queue.cancel();
        assert.equal(next, null);
        stale();
        assert.deepEqual(appended, [50, 50]);
        assert.deepEqual(synced, appended);
        assert.equal(queue.pending, false);
    });
}

test('both picker controls cancel queued frames on search, pill change and close', async t => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const { applyAllNativeWorldFilters, teardownNativeFilters } = await import('../src/native-filter.js');
    const { attachGroupedSelectControl } = await import('../src/native-filter/grouped-select-control.js');
    const dom = installMockNativeFilterDom();
    const frames = new Map();
    let seq = 0;
    globalThis.requestAnimationFrame = fn => { frames.set(++seq, fn); return seq; };
    globals(t, { cancelAnimationFrame: id => frames.delete(id) });
    try {
        const names = Array.from({ length: 800 }, (_, i) => 'book' + i);
        const settings = normalizeSettings({ groups: [{ id: 'g', name: '测试组' }], assignments: { book799: 'g' } });
        const cls = classifyWorldbooks({ worldNames: names, settings });
        dom.doc.body.innerHTML = '<div id="WorldInfo"><div id="world_popup"><select id="world_editor_select"></select></div></div><select id="second"></select>';
        for (const select of dom.doc.querySelectorAll('select')) {
            select.innerHTML = '<option value="">-</option>' + names.map((name, i) => `<option value="${i}">${name}</option>`).join('');
        }
        applyAllNativeWorldFilters(cls, settings, { force: true });
        attachGroupedSelectControl(dom.doc.getElementById('second'));
        const queued = () => [...frames.values()].filter(fn => fn.name === 'flushDeferredRows');
        for (const [trigger, prefix, initial] of [['#wbo-mobile-editor-trigger', 'mp', 24], ['.wbo-popup-select-trigger', 'pop', 30]]) {
            const button = dom.doc.querySelector(trigger);
            button.click();
            assert.equal(dom.doc.querySelectorAll('.wbo-mp-row').length, initial);
            assert.equal(queued().length, 1);
            dom.doc.querySelector(`[data-${prefix}-pill="g"]`).click();
            assert.equal(queued().length, 0);
            dom.doc.querySelector(`[data-${prefix}-pill="g"]`).click();
            assert.equal(queued().length, 1);
            const input = dom.doc.getElementById('wbo-' + prefix + '-search');
            input.value = 'book799';
            input.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
            assert.equal(queued().length, 0);
            button.click();
            button.click();
            assert.equal(queued().length, 1);
            button.click();
            assert.equal(queued().length, 0);
        }
    } finally {
        teardownNativeFilters();
        dom.restore();
    }
});
