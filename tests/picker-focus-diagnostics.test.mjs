import assert from 'node:assert/strict';
import test from 'node:test';
import { schedulePickerOpenFocus } from '../src/native-filter/picker-focus-diagnostics.js';

function fixture() {
    const controller = new AbortController();
    const timers = new Map();
    const delays = [];
    let next = 0;
    let reads = 0;
    const diagnostics = {};
    const runtime = {
        document: { activeElement: { tagName: 'INPUT', id: 'wbo-mp-search', type: 'search', value: '甲乙' } },
        setTimeout(callback, delay) { delays.push(delay); timers.set(++next, callback); return next; },
        clearTimeout(id) { timers.delete(id); },
    };
    const note = source => schedulePickerOpenFocus(source, {
        signal: controller.signal, diagnostics, isMobile: () => { reads++; return true; },
    }, runtime);
    const flush = () => { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(callback => callback()); };
    return { controller, timers, delays, diagnostics, runtime, note, flush, reads: () => reads };
}

test('focus diagnostics wait 250ms and preserve the original search snapshot fields', () => {
    const f = fixture();
    f.note('editor');
    assert.deepEqual(f.delays, [250]);
    assert.equal(f.reads(), 0);
    f.flush();
    const { at, ...snapshot } = f.diagnostics.pickerOpenFocus;
    assert.deepEqual(snapshot, { source: 'editor', active: 'input#wbo-mp-search', isSearchInput: true, valueLen: 2, mobile: true });
    assert.equal(typeof at, 'number');
    assert.equal(f.reads(), 1);
    f.controller.abort();
    assert.equal(f.timers.size, 0);
});

test('disable clears all pending probes and stale callbacks cannot rebind mobile detection', () => {
    const f = fixture();
    f.note('first');
    f.note('second');
    const stale = [...f.timers.values()];
    f.controller.abort();
    assert.equal(f.timers.size, 0);
    stale.forEach(callback => callback());
    f.note('after-disable');
    assert.equal(f.timers.size, 0);
    assert.equal(f.reads(), 0);
    assert.deepEqual(f.diagnostics, {});
    const next = new AbortController();
    schedulePickerOpenFocus('reenabled', { signal: next.signal, diagnostics: f.diagnostics, isMobile: () => true }, f.runtime);
    f.flush();
    assert.equal(f.diagnostics.pickerOpenFocus.source, 'reenabled');
});

test('missing lifecycle or removed document never starts a mobile environment probe', () => {
    const f = fixture();
    schedulePickerOpenFocus('inactive', { diagnostics: f.diagnostics, isMobile: () => assert.fail() }, f.runtime);
    assert.equal(f.timers.size, 0);
    f.note('removed');
    delete f.runtime.document;
    f.flush();
    f.note('no-document');
    assert.equal(f.reads(), 0);
    assert.equal(f.timers.size, 0);
    assert.deepEqual(f.diagnostics, {});
});

test('closing just the picker cancels its probe even while capture remains enabled', () => {
    const f = fixture();
    const picker = new AbortController();
    schedulePickerOpenFocus('closed', {
        signal: f.controller.signal, pickerSignal: picker.signal, diagnostics: f.diagnostics, isMobile: () => assert.fail(),
    }, f.runtime);
    const [late] = f.timers.values();
    picker.abort();
    assert.equal(f.timers.size, 0);
    late();
    assert.deepEqual(f.diagnostics, {});
    f.note('new');
    f.flush();
    assert.equal(f.diagnostics.pickerOpenFocus.source, 'new');
});
