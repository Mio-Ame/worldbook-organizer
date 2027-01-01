import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { applyDraftToggleEntries } from '../src/stitch-draft.js';
import { recordStitchUndo, filterStitchUndoRecords } from '../src/stitch-undo.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const flushTurn = () => new Promise((resolve) => setImmediate(resolve));

function ruleBody(css, selector) {
    const start = css.indexOf(selector);
    assert.notEqual(start, -1, `CSS rule selector is present: ${selector}`);
    const open = css.indexOf('{', start);
    const close = css.indexOf('}', open);
    assert.ok(open > start && close > open, `CSS rule has a declaration block: ${selector}`);
    return css.slice(open + 1, close);
}

test('stitch batch toggles keep one undo boundary per pane mutation and isolate interleaved panes', () => {
    const leftKey = 'worldbook::Benchmark Left';
    const rightKey = 'worldbook::Benchmark Right';
    const leftBefore = { entries: {
        0: { uid: 0, comment: 'Entry zero', disable: false },
        1: { uid: 1, comment: 'Entry one', disable: false },
        2: { uid: 2, comment: 'Entry two', disable: true },
    } };
    const rightBefore = { entries: { 9: { uid: 9, comment: 'Entry nine', disable: false } } };
    const drafts = new Map([[leftKey, leftBefore], [rightKey, rightBefore]]);
    const undoStack = [];

    const batch = (targetKey, uids, nextEnabled, label) => {
        const previous = drafts.get(targetKey);
        const result = applyDraftToggleEntries('worldbook', previous, uids, nextEnabled);
        assert.equal(result.ok, true);
        if (result.summary.changedCount > 0) {
            recordStitchUndo(undoStack, {
                targetKey,
                label,
                prevPayload: previous,
                prevDirty: false,
                prevPendingAssigns: [],
            });
            drafts.set(targetKey, result.nextPayload);
        }
        return result;
    };

    const leftBatch = batch(leftKey, ['0', '1', 'missing', '0'], false, '关闭所选 4 条');
    assert.deepEqual(leftBatch.changedUids, ['0', '1'], 'duplicates, missing ids, and unchanged items do not inflate a batch');
    assert.equal(drafts.get(leftKey).entries[0].disable, true);
    assert.equal(leftBefore.entries[0].disable, false, 'the source draft remains an immutable undo snapshot');
    assert.equal(undoStack.length, 1, 'a multi-entry batch has one undo record');

    batch(rightKey, ['9'], false, '关闭所选 1 条');
    const secondLeftBatch = batch(leftKey, ['0'], true, '开启所选 1 条');
    assert.deepEqual(secondLeftBatch.changedUids, ['0']);
    assert.equal(filterStitchUndoRecords(undoStack, leftKey).length, 2, 'a second left batch has its own undo boundary');
    assert.equal(filterStitchUndoRecords(undoStack, rightKey).length, 1, 'the interleaved right pane keeps its separate record');

    const latestLeftRecord = filterStitchUndoRecords(undoStack, leftKey).at(-1);
    drafts.set(leftKey, latestLeftRecord.prevPayload);
    undoStack.splice(undoStack.indexOf(latestLeftRecord), 1);
    assert.deepEqual(drafts.get(leftKey), leftBatch.nextPayload, 'one undo restores the preceding left batch');
    assert.equal(drafts.get(rightKey).entries[9].disable, true, 'left undo does not mutate the right draft');

    const noOp = batch(leftKey, ['2'], false, '关闭所选 1 条');
    assert.equal(noOp.summary.changedCount, 0);
    assert.equal(filterStitchUndoRecords(undoStack, leftKey).length, 1, 'a no-op batch adds no undo record');
    const earlierLeftRecord = filterStitchUndoRecords(undoStack, leftKey)[0];
    drafts.set(leftKey, earlierLeftRecord.prevPayload);
    undoStack.splice(undoStack.indexOf(earlierLeftRecord), 1);
    assert.deepEqual(drafts.get(leftKey), leftBefore, 'the earlier left undo restores the exact pre-batch payload');
    assert.equal(filterStitchUndoRecords(undoStack, rightKey).length, 1, 'left undo leaves the right undo history intact');

    const panel = read('src/panel-stitch.js');
    const start = panel.indexOf('async function handleBatchToggleSelectedEnabled');
    const end = panel.indexOf('\n    function openEntryInFullDiff', start);
    const handler = panel.slice(start, end);
    assert.equal((handler.match(/applyTargetDraftMutation\(/g) || []).length, 1,
        'the stitch UI sends one batch mutation through the draft and undo path');
    assert.match(handler, /applyDraftToggleEntries\(kind, draftPayload, uids, nextEnabled\)/);
});

test('800-option grouped picker defers the tail, selects a late row once, and preserves it in search', async (t) => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const previous = Object.fromEntries(['SillyTavern', 'requestAnimationFrame', 'cancelAnimationFrame'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const frames = new Map();
    let frameId = 0;
    globalThis.requestAnimationFrame = (callback) => {
        const id = ++frameId;
        frames.set(id, callback);
        return id;
    };
    globalThis.cancelAnimationFrame = (id) => frames.delete(id);

    const count = 800;
    const names = Array.from({ length: count }, (_, index) => `benchmark-book-${String(index).padStart(4, '0')}`);
    const { normalizeSettings, classifyWorldbooks } = await import('../src/core.js');
    const settings = normalizeSettings({
        groups: [{ id: 'benchmark-group', name: 'Benchmark Group' }],
        assignments: Object.fromEntries(names.map((name) => [name, 'benchmark-group'])),
    });
    const classification = classifyWorldbooks({ worldNames: names, bindingMap: new Map(), settings });
    globalThis.SillyTavern = {
        getContext: () => ({ characters: [], extensionSettings: {}, world_names: names, getWorldInfoNames: () => names }),
    };
    dom.doc.body.innerHTML = '<div id="WorldInfo"><select id="world_editor_select"></select></div><select id="benchmark-target" multiple></select>';
    for (const select of dom.doc.querySelectorAll('select')) {
        select.innerHTML = '<option value="">-</option>' + names.map((name, index) => `<option value="${index}">${name}</option>`).join('');
    }
    const target = dom.doc.getElementById('benchmark-target');
    target.multiple = true;
    let changeEvents = 0;
    target.addEventListener('change', () => { changeEvents += 1; });

    const { applyAllNativeWorldFilters, teardownNativeFilters } = await import('../src/native-filter.js');
    const { attachGroupedSelectControl, closeGroupedSelectControl, detachGroupedSelectControl } = await import('../src/native-filter/grouped-select-control.js');
    try {
        applyAllNativeWorldFilters(classification, settings, { force: true });
        attachGroupedSelectControl(target, { multiple: true, role: 'character', collapseCharByDefault: false });
        const trigger = target.nextElementSibling;
        assert.ok(trigger?.classList.contains('wbo-popup-select-trigger'));
        trigger.click();

        const overlay = dom.doc.querySelector('.wbo-mp-backdrop');
        const list = overlay?.querySelector('#wbo-pop-list');
        assert.ok(list, 'the grouped select popover is mounted');
        assert.equal(list.querySelectorAll('.is-multi-row').length, 24, 'the first frame mounts the configured initial prefix');
        for (const marker of list.querySelectorAll('template[data-wbo-tail]')) {
            marker.insertAdjacentHTML = (position, html) => {
                assert.equal(position, 'beforebegin');
                const holder = dom.doc.createElement('div');
                holder.innerHTML = html;
                for (const row of [...holder.children]) list.insertBefore(row, marker);
            };
        }

        let deferredFrames = 0;
        while (list.querySelectorAll('.is-multi-row').length < count) {
            const queued = [...frames.entries()].find(([, callback]) => callback.name === 'flushDeferredRows');
            assert.ok(queued, 'a deferred row batch is queued until all options are mounted');
            frames.delete(queued[0]);
            queued[1]();
            deferredFrames += 1;
            assert.ok(deferredFrames <= Math.ceil(count / 20) + 2, 'each deferred frame advances the fixed row batch');
        }
        assert.equal(list.querySelectorAll('.is-multi-row').length, count);
        assert.ok(deferredFrames > 0);

        const lateValue = String(count - 1);
        const lateToggle = list.querySelector(`[data-pop-toggle-val="${lateValue}"]`);
        assert.ok(lateToggle, 'the final option is available after deferred row batches');
        lateToggle.click();
        assert.equal(target.options[count].selected, true, 'the late option was selected in the native control');
        assert.equal(changeEvents, 1, 'one checkbox action emits one native change event');
        assert.equal(lateToggle.classList.contains('is-on'), true);

        const search = overlay.querySelector('#wbo-pop-search');
        search.dispatchEvent(new dom.MockEvent('compositionstart', { bubbles: true }));
        search.value = names[count - 1];
        search.dispatchEvent(new dom.MockEvent('compositionend', { bubbles: true }));
        search.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 120));
        const matches = list.querySelectorAll('.is-multi-row');
        assert.equal(matches.length, 1, 'search narrows the 800-option source to the matching row');
        assert.equal(matches[0].getAttribute('data-pop-row-val'), lateValue);
        assert.equal(matches[0].classList.contains('is-selected'), true, 'search rendering keeps the selected state');
        assert.equal(matches[0].querySelector('[data-pop-toggle-val]').classList.contains('is-on'), true);
        assert.equal(changeEvents, 1, 'search refresh does not rewrite the native selection');
    } finally {
        closeGroupedSelectControl(target);
        detachGroupedSelectControl(target);
        teardownNativeFilters();
        dom.restore();
        for (const [key, descriptor] of Object.entries(previous)) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    }
});

test('scan modal restores the original button after an exception and accepts a retry', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const previousST = globalThis.SillyTavern;
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const { openScanAndImportModal } = await import('../src/panel-scan.js');
    const { normalizeSettings, classifyWorldbooks } = await import('../src/core.js');
    const previousCallbacks = bindPanelCallbacks._callbacks;
    const settings = normalizeSettings({});
    const classification = classifyWorldbooks({ worldNames: [], bindingMap: new Map(), settings });
    let scanCalls = 0;
    globalThis.SillyTavern = {
        getContext: () => ({ characters: [], extensionSettings: {}, world_names: [], getWorldInfoNames: () => [] }),
    };
    bindPanelCallbacks({
        getState: () => ({ settings, classification, bindingMap: new Map() }),
        onMutation: async () => {},
        onRescan: async () => {},
        withManualScan: async () => {
            scanCalls += 1;
            throw new Error('fixture scan error');
        },
    });
    try {
        openScanAndImportModal();
        const button = dom.doc.getElementById('wbo-scan-all-btn');
        const originalHtml = button.innerHTML;
        button.click();
        await flushTurn();
        assert.equal(scanCalls, 1);
        assert.equal(button.disabled, false, 'the failure path re-enables the scan control');
        assert.equal(button.innerHTML, originalHtml, 'the failure path restores the original label and icon');
        assert.match(dom.doc.getElementById('wbo-scan-status').textContent, /扫描失败/);

        button.click();
        await flushTurn();
        assert.equal(scanCalls, 2, 'the restored control can start another scan after the first failure');
        assert.equal(button.disabled, false);
        assert.equal(button.innerHTML, originalHtml);
    } finally {
        dom.doc.querySelector('#wbo-submodal-overlay .wbo-modal-close')?.click();
        bindPanelCallbacks(previousCallbacks || null);
        globalThis.SillyTavern = previousST;
        dom.restore();
    }
});

test('theme CSS defines both modes for each named palette and keeps multi-select on theme tokens', () => {
    const base = read('styles/10-base-window.css');
    const stitch = read('styles/90-stitch-dedup.css');
    assert.match(base, /\.wbo-modal,\s*\.wbo-theme-scope\s*\{[^}]*--wbo-bg:/,
        'the default paper palette supplies the shared token base');
    assert.match(base, /:is\(\.wbo-modal, \.wbo-theme-scope\)\.wbo-theme-light\s*\{[^}]*color-scheme:\s*light;/,
        'the default light mode has an explicit color scheme');

    for (const palette of ['ink', 'warm', 'sakura', 'host']) {
        for (const mode of ['light', 'dark']) {
            const selector = `:is(.wbo-modal, .wbo-theme-scope)[data-wbo-palette="${palette}"].wbo-theme-${mode}`;
            const body = ruleBody(base, selector);
            assert.match(body, /--wbo-bg:/, `${palette} ${mode} supplies a surface token`);
            assert.match(body, /--wbo-accent:/, `${palette} ${mode} supplies an accent token`);
            assert.match(body, /--wbo-on-bg:/, `${palette} ${mode} supplies an active-state token`);
        }
    }

    const hostLight = ruleBody(base, ':is(.wbo-modal, .wbo-theme-scope)[data-wbo-palette="host"].wbo-theme-light');
    const hostDark = ruleBody(base, ':is(.wbo-modal, .wbo-theme-scope)[data-wbo-palette="host"].wbo-theme-dark');
    assert.match(hostLight, /var\(--SmartTheme(?:BlurTintColor|BodyColor|BorderColor|QuoteColor)/,
        'host light tokens follow the active host surface and text');
    assert.match(hostDark, /var\(--SmartTheme(?:BlurTintColor|BodyColor|BorderColor|QuoteColor)/,
        'host dark tokens follow the active host surface and text');

    const multiActive = ruleBody(stitch, '.wbo-stitch-multi-btn.is-multi-on,');
    assert.match(multiActive, /color-mix\(in srgb, var\(--wbo-st-active\) 14%, var\(--wbo-st-card-on\)\)/);
    assert.match(multiActive, /color-mix\(in srgb, var\(--wbo-st-active\) 48%, var\(--wbo-st-border\)\)/);
    assert.match(multiActive, /color:\s*var\(--wbo-st-active\)/);
    const checkboxRuleStart = base.indexOf('/* Palette accents drive checkbox checked fill');
    const checkboxRuleOpen = base.indexOf('{', checkboxRuleStart);
    const checkboxRuleClose = base.indexOf('}', checkboxRuleOpen);
    assert.ok(checkboxRuleStart >= 0 && checkboxRuleOpen > checkboxRuleStart && checkboxRuleClose > checkboxRuleOpen);
    const checkboxPaletteRule = base.slice(checkboxRuleStart, checkboxRuleClose + 1);
    assert.match(checkboxPaletteRule, /--wbo-check-on:\s*var\(--wbo-accent\)/,
        'checked controls use the selected palette accent');
    for (const palette of ['ink', 'warm', 'sakura', 'host']) {
        for (const mode of ['light', 'dark']) {
            assert.ok(checkboxPaletteRule.includes(`[data-wbo-palette="${palette}"].wbo-theme-${mode}`),
                `${palette} ${mode} participates in the checked-state accent rule`);
        }
    }
});
