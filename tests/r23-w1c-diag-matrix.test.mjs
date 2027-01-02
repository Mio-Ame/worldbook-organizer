import assert from 'node:assert/strict';
import test from 'node:test';
import {
    attachFoldGestureTrace, beginPanelDragDiagnostic, beginPickerGesture, diagnosticSignal,
    isDiagnosticCaptureEnabled, pushDiagTrace, schedulePickerOpenFocus,
    setDiagnosticCaptureEnabled, setDiagnosticSnapshotEnabled,
} from '../src/core/diag-proxy.js';
import { _diag } from '../src/native-filter/runtime-state.js';
import { isDiagnosticSnapshotEnabled } from '../src/native-filter/dropdown-bar.js';
import { isNativeDropdownEnhanceEnabled } from '../src/core/native-host-actions.js';

test('W1-C pending imports cannot register an old surface or enqueue its focus probe on re-enable', async t => {
    t.after(() => setDiagnosticCaptureEnabled(false));
    const first = setDiagnosticCaptureEnabled(true);
    const old = diagnosticSignal();
    const picker = new AbortController();
    let stale = 0;
    attachFoldGestureTrace({ addEventListener() { stale++; } }, { panel: 'manager' });
    schedulePickerOpenFocus('old', picker.signal, {}, () => assert.fail());
    setDiagnosticCaptureEnabled(false);
    const next = setDiagnosticCaptureEnabled(true);
    assert(old.aborted);
    assert.notEqual(old, diagnosticSignal());
    assert.deepEqual(await Promise.all([first, next]), [false, true]);
    assert.equal(stale, 0);
    const container = new EventTarget();
    const added = t.mock.method(container, 'addEventListener');
    const dispose = attachFoldGestureTrace(container, { panel: 'manager', matchTarget: () => null });
    assert(added.mock.callCount() > 0);
    dispose();
});

for (const business of [false, true]) for (const capture of [false, true]) {
    test('W1-C native=' + business + ' capture=' + capture, async t => {
        t.after(() => setDiagnosticSnapshotEnabled(false));
        const settings = { nativeDropdownEnhanceEnabled: business };
        await setDiagnosticSnapshotEnabled(capture);
        assert.equal(isNativeDropdownEnhanceEnabled(settings), business);
        assert.equal(isDiagnosticCaptureEnabled(), capture);
        assert.equal(isDiagnosticSnapshotEnabled(), capture);
        assert.equal(Boolean(diagnosticSignal()), capture);
        assert.equal(Boolean(beginPickerGesture('desktop', 'val')), capture);
        pushDiagTrace('fixture');
        assert.deepEqual(_diag.trace, capture ? ['fixture'] : []);
        if (!capture) {
            const fake = { getBoundingClientRect() { assert.fail('layout read while disabled'); } };
            assert.equal(beginPanelDragDiagnostic(fake), undefined);
            const controller = new AbortController();
            const add = t.mock.method(controller.signal, 'addEventListener');
            attachFoldGestureTrace(fake, { signal: controller.signal })();
            assert.equal(add.mock.callCount(), 0);
        }
        setDiagnosticSnapshotEnabled(false);
        assert.equal(_diag.trace.length, 0);
        assert.equal(_diag.pickerGestures?.length ?? 0, 0);
    });
}

test('W1-C delayed drag phases cannot sample after a new capture generation', async t => {
    t.after(() => setDiagnosticCaptureEnabled(false));
    await setDiagnosticCaptureEnabled(true);
    let reads = 0;
    const fake = {
        ownerDocument: { getElementById() { return null; } },
        getBoundingClientRect() { reads++; return {}; }, getAttribute() {}, closest() {},
    };
    const previous = globalThis.getComputedStyle;
    t.after(() => { if (previous) globalThis.getComputedStyle = previous; else delete globalThis.getComputedStyle; });
    globalThis.getComputedStyle = () => ({});
    const phase = beginPanelDragDiagnostic(fake);
    assert.equal(reads, 1);
    setDiagnosticCaptureEnabled(false);
    await setDiagnosticCaptureEnabled(true);
    phase('after');
    assert.equal(reads, 1);
    const { readPanelDragDiagnostics } = await import('../src/core/panel-drag-diagnostics.js');
    assert.deepEqual(readPanelDragDiagnostics(), []);
});

test('R24-33 removes pure heightTrail diagnostic writes/output without touching business height logic or runtime-state', async (t) => {
    const { readFileSync } = await import('node:fs');
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    const pickerHeight = read('src/native-filter/picker-height.js');
    const foreignGrouper = read('src/native-filter/foreign-grouper.js');
    const diagReport = read('src/native-filter/diag-report.js');

    assert.doesNotMatch(pickerHeight, /heightTrail/);
    assert.doesNotMatch(foreignGrouper, /heightTrail/);
    assert.doesNotMatch(diagReport, /heightTrail|高度轨迹/);

    // Business cap/height computation and retry remain intact.
    assert.match(pickerHeight, /function applyDropdownHeight\(/);
    assert.match(pickerHeight, /el\.style\.setProperty\('max-height', next, 'important'\)/);
    assert.match(foreignGrouper, /state\.cap = \{ \.\.\.height, view, rowH, N, px: target, pxEffective/);

    // Diagnostic report dev JSON omits heightTrail at top level and under dropdownLimit.
    const dom = installMockNativeFilterDom();
    t.after(() => dom.restore());
    await import('../src/native-filter.js');
    const { buildDiagnosticReport } = await import('../src/native-filter/diag-report.js');
    const report = JSON.parse(buildDiagnosticReport('dev'));
    assert.equal(Object.hasOwn(report, 'heightTrail'), false);
    assert.equal(Object.hasOwn(report.dropdownLimit || {}, 'heightTrail'), false);
});
