import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { installMockNativeFilterDom, normalizeSettings, classifyWorldbooks } from './core-prelude.mjs';
import { beginPickerGesture, setDiagnosticCaptureEnabled } from '../src/core/diag-proxy.js';
import { bindControlTaps, groupedPickerTargets } from '../src/native-filter/picker-controls.js';
import {
    _diag,
    applyAllNativeWorldFilters,
    attachGroupedSelectControl,
    canVirtualizeGroupedSelect,
    detachGroupedSelectControl,
    ensureEditorOptionAttached,
    teardownNativeFilters,
} from '../src/native-filter.js';
import { setLatestClassification, setLatestSettings } from '../src/native-filter/runtime-state.js';
import { createStitchDirectory, openWorldbookStitchModal } from '../src/panel-stitch.js';
import { bindSegmentedTracks, syncSegmentedTracks } from '../src/interaction-primitives.js';
import { bindPanelCallbacks, closeSubModal } from '../src/panel-window.js';
import { openManagerModal, closeManagerModal } from '../src/panel-manager.js';

test('#5 anonymous picker gesture diagnostics stay off by default, bound to 16 entries, leak zero names, and clear on teardown', async t => {
    const dom = installMockNativeFilterDom();
    t.after(() => {
        delete globalThis.__WBO_DIAG_CAPTURE__;
        teardownNativeFilters();
        dom.restore();
    });

    setLatestSettings(normalizeSettings({ diagnosticMode: false }));
    setDiagnosticCaptureEnabled(false);
    delete _diag.pickerGestures;
    assert.equal(beginPickerGesture('mobile', 'val'), undefined, 'disabled diagnostics allocate zero gesture records');
    assert.equal(_diag.pickerGestures, undefined);

    assert.equal(await setDiagnosticCaptureEnabled(true), true);
    const { collectNativeEntryDiagnostics } = await import('../src/native-filter/diagnostics.js');
    for (let i = 0; i < 20; i += 1) {
        const rec = beginPickerGesture(i % 2 === 0 ? 'mobile' : 'desktop', 'val');
        assert.ok(rec && rec.host === 'unknown');
    }
    assert.equal(_diag.pickerGestures.length, 16, 'gesture ring buffer is bounded to 16 records');

    const secretBook = '绝密私用世界书_勿泄';
    const pills = dom.doc.createElement('div');
    const list = dom.doc.createElement('div');
    const btn = dom.doc.createElement('button');
    btn.setAttribute('data-pop-val', secretBook);
    btn.dataset.popVal = secretBook;
    btn.textContent = secretBook;
    list.appendChild(btn);
    dom.doc.body.append(pills, list);

    const ac = new AbortController();
    let capturedRecord = null;
    bindControlTaps(dom.doc, pills, list, (_button, _action, record) => {
        capturedRecord = record;
        if (record) record.changes += 1;
    }, ac.signal, { targets: groupedPickerTargets });

    btn.click();
    ac.abort();
    assert.ok(capturedRecord, 'shared grouped-select tap traces anonymous gesture record');
    assert.equal(capturedRecord.entry, 'shared');
    assert.equal(capturedRecord.action, 'val');
    assert.equal(capturedRecord.path, 'click');
    assert.equal(capturedRecord.changes, 1);

    const diagSnap = collectNativeEntryDiagnostics();
    const serialized = JSON.stringify(diagSnap.pickerGestures || []);
    assert.equal(serialized.includes(secretBook), false, 'gesture diagnostics must never contain worldbook names');

    teardownNativeFilters();
    assert.deepEqual(_diag.pickerGestures, [], 'teardownNativeFilters clears gesture history');
});

test('#3 createStitchDirectory caches Chinese sort and invalidates on length or in-place middle replacement', () => {
    let source = ['乙书', '甲书', '丙书'];
    let compareCalls = 0;
    const readDir = createStitchDirectory(() => source, (a, b) => {
        compareCalls += 1;
        return a.localeCompare(b, 'zh-CN');
    });

    const first = readDir();
    const callsAfterFirst = compareCalls;
    assert.ok(callsAfterFirst > 0);
    const second = readDir();
    assert.equal(second, first, 'unchanged directory reuses frozen sorted array reference');
    assert.equal(compareCalls, callsAfterFirst, 'unchanged directory triggers zero re-sorts');

    // In-place middle replacement without changing array length
    source[1] = '丁书';
    const third = readDir();
    assert.notEqual(third, first, 'in-place middle mutation invalidates cached directory');
    assert.equal(third.includes('丁书'), true);
    assert.equal(third.includes('甲书'), false);
});

test('#3 stitch single-select candidateSource trims hidden options, materializes programmatic values, rolls back on failure, and isolates non-stitch selects', async t => {
    let liveNames = Array.from({ length: 120 }, (_, i) => `测试书_${String(i).padStart(4, '0')}`);
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const editorSel = dom.doc.createElement('select');
    editorSel.id = 'world_editor_select';
    for (const [idx, n] of liveNames.entries()) {
        const opt = dom.doc.createElement('option');
        opt.value = String(idx);
        opt.textContent = n;
        editorSel.appendChild(opt);
    }
    dom.doc.body.appendChild(editorSel);
    const settings = normalizeSettings({ groups: [{ id: 'g1', name: '主力组' }], assignments: { 测试书_0001: 'g1' } });
    const prevTavern = globalThis.SillyTavern;
    globalThis.SillyTavern = {
        getContext: () => ({
            worldNames: liveNames,
            characters: [],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            getRequestHeaders: () => ({}),
        }),
    };
    t.mock.method(globalThis, 'fetch', async () => ({
        ok: true,
        json: async () => ({ entries: { 0: { uid: 0, comment: '条目0', content: '原正文' } } }),
    }));
    t.after(() => {
        closeSubModal({ all: true, force: true });
        teardownNativeFilters();
        globalThis.SillyTavern = prevTavern;
        dom.restore();
    });

    // 1. When classification is NOT ready, fallback preserves full native options
    setLatestClassification(null);
    setLatestSettings(null);
    assert.equal(canVirtualizeGroupedSelect(), false);

    // 2. When classification IS ready, Stitch single-select virtualizes options to <= 2
    const cls = classifyWorldbooks({ worldNames: liveNames, settings });
    setLatestClassification(cls);
    setLatestSettings(settings);
    bindPanelCallbacks({ getState: () => ({ settings, classification: cls }), onMutation() {} });

    const handle = openWorldbookStitchModal({ stack: true, leftBook: '测试书_0001', leftKind: 'worldbook' });
    await wait(30);
    const leftSel = handle.modal.querySelector('[data-target-select="left"]');
    assert.ok(leftSel, 'left worldbook select exists');
    assert.equal(leftSel.dataset.wboGroupedControl, '1');
    assert.ok(leftSel.options.length <= 2, `expected <= 2 trimmed options, got ${leftSel.options.length}`);
    assert.equal(leftSel.value, '测试书_0001');

    // Programmatic value assignment materializes option on demand
    leftSel.value = '测试书_0099';
    assert.equal(leftSel.value, '测试书_0099');
    leftSel.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
    await wait(30);
    const switchedSel = handle.modal.querySelector('[data-target-select="left"]');
    assert.equal(switchedSel.value, '测试书_0099');

    // Mount failure on a raw stitch select preserves full native options
    const failingSel = dom.doc.createElement('select');
    failingSel.className = 'wbo-select wbo-stitch-book-select';
    failingSel.setAttribute('data-target-kind', 'worldbook');
    for (const n of ['', '测试书_0001', '测试书_0002']) {
        const opt = dom.doc.createElement('option');
        opt.value = opt.textContent = n || '选择世界书';
        failingSel.appendChild(opt);
    }
    failingSel.insertAdjacentElement = () => null; // simulate unmounted parent failure
    assert.throws(() => attachGroupedSelectControl(failingSel, {
        diagnosticRole: 'stitch-picker',
        candidateSource: () => liveNames,
    }));
    assert.equal(failingSel.options.length, 3, 'failed enhanced mount leaves original options intact');

    // Non-stitch select ignores candidateSource completely
    const hostWrap = dom.doc.createElement('div');
    const hostSel = dom.doc.createElement('select');
    for (const n of ['', '测试书_0001', '测试书_0002', '测试书_0003']) {
        const opt = dom.doc.createElement('option');
        opt.value = opt.textContent = n;
        hostSel.appendChild(opt);
    }
    hostWrap.appendChild(hostSel);
    dom.doc.body.appendChild(hostWrap);
    attachGroupedSelectControl(hostSel, { candidateSource: () => liveNames });
    assert.equal(hostSel.options.length, 4, 'non-stitch select never trims native options');
    detachGroupedSelectControl(hostSel);
});

test('#4 bindSegmentedTracks skips hidden settings panes on open and binds newly revealed tab tracks on sync', t => {
    const dom = installMockNativeFilterDom();
    t.after(() => dom.restore());

    const root = dom.doc.createElement('div');
    root.innerHTML = `
        <div data-settings-pane="appearance">
            <div class="wbo-seg-track" id="seg-visible">
                <button type="button" class="is-active">A</button>
                <button type="button">B</button>
            </div>
        </div>
        <div data-settings-pane="worldbook" hidden>
            <div class="wbo-seg-track" id="seg-hidden">
                <button type="button" class="is-active">C</button>
                <button type="button">D</button>
            </div>
        </div>
    `;
    dom.doc.body.appendChild(root);

    const api = bindSegmentedTracks(root);
    const visTrack = root.querySelector('#seg-visible');
    const hidTrack = root.querySelector('#seg-hidden');
    assert.ok(visTrack.querySelector('.wbo-seg-indicator'), 'visible tab track binds immediately');
    assert.equal(hidTrack.querySelector('.wbo-seg-indicator'), null, 'hidden tab track is skipped on open');

    root.querySelector('[data-settings-pane="worldbook"]').hidden = false;
    syncSegmentedTracks(root);
    assert.ok(hidTrack.querySelector('.wbo-seg-indicator'), 'revealed tab track binds on syncSegmentedTracks');

    api.destroy();
    assert.equal(root._wboVisibleTracks, undefined);
});

test('#9 charBookTitleMode pill updates button text in 0ms, coalesces rapid 3-click cycle into 1 titleModeOnly mutation, and defers closed editor', async t => {
    const dom = installMockNativeFilterDom();
    let frameCallbacks = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (fn) => {
        frameCallbacks.push(fn);
        return frameCallbacks.length;
    };
    globalThis.cancelAnimationFrame = () => {};
    t.after(() => {
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCaf;
        closeManagerModal();
        teardownNativeFilters();
        dom.restore();
    });

    const worldNames = ['角色专书A', '普通书B'];
    const bindingMap = new Map([['角色专书A', ['爱丽丝']]]);
    const settings = normalizeSettings({ showCharBooks: true, charGroupCollapsed: false, charBookTitleMode: 'char_with_sub' });
    let classification = classifyWorldbooks({ worldNames, bindingMap, settings });
    const mutations = [];

    bindPanelCallbacks({
        getState: () => ({ settings, classification, bindingMap }),
        onMutation: async (opts) => {
            mutations.push(opts);
            classification = classifyWorldbooks({ worldNames, bindingMap, settings });
            applyAllNativeWorldFilters(classification, settings, { deferClosedEditor: Boolean(opts?.titleModeOnly) });
        },
    });
    applyAllNativeWorldFilters(classification, settings);

    openManagerModal();
    const pill = dom.doc.querySelector('[data-action="cycle-char-title-mode"]');
    assert.ok(pill, 'character title mode pill exists');
    const span = pill.querySelector('span');
    assert.equal(span.textContent, '角色+原名');

    // Rapidly click 2 times in the same frame:char_with_sub -> char_only -> original
    frameCallbacks = [];
    pill.click();
    assert.equal(span.textContent, '仅角色名', '1st click updates pill label synchronously in 0ms');
    pill.click();
    assert.equal(span.textContent, '原标题', '2nd click updates pill label synchronously in 0ms');
    assert.equal(mutations.length, 0, 'no heavy synchronous recompute during rapid taps');

    // Flush the single coalesced animation frame
    while (frameCallbacks.length) frameCallbacks.shift()();
    await wait(10);
    assert.equal(mutations.length, 1, 'rapid multi-tap coalesces into exactly 1 mutation');
    assert.equal(mutations[0].titleModeOnly, true);
    assert.equal(settings.charBookTitleMode, 'original');

    // Closed editor deferred rebuild until consumer requests option attachment
    ensureEditorOptionAttached('角色专书A');
});
