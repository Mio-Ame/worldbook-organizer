import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { installMockNativeFilterDom, normalizeSettings, SPECIAL_GROUPS } from './core-prelude.mjs';
import { syncFallbackSettingsData } from '../src/host.js';
import * as native from '../src/native-filter.js';

let seq = 0;

test('Fix A: iOS content-visibility: auto blank repaint guards exist without adding :has()', () => {
    const baseCss = fs.readFileSync('styles/10-base-window.css', 'utf8');
    const nativeCss = fs.readFileSync('src/entry-groups/native-view.css', 'utf8');
    assert.match(
        baseCss,
        /@supports\s*\(-webkit-touch-callout:\s*none\)\s*\{[\s\S]*#world_popup_entries_list\s*>\s*\.world_entry:not\(\.dormant\):not\(\.weg-native-group-collapsed\)\s*\{[^}]*content-visibility:\s*visible;[^}]*contain-intrinsic-block-size:\s*auto;/,
    );
    assert.match(
        nativeCss,
        /#world_popup_entries_list\.weg-native-sorted-groups\s*>\s*\.world_entry\.dormant\[data-weg-force-awake="1"\]:not\(\.weg-native-group-collapsed\)\s*\{[^}]*content-visibility:\s*visible;[^}]*contain-intrinsic-block-size:\s*auto;/,
    );
});

async function setupMobileNativeGlobal(t) {
    const dom = installMockNativeFilterDom({ innerWidth: 440, innerHeight: 860 });
    const { doc } = dom;
    const oldFetch = globalThis.fetch;
    const oldIdle = globalThis.requestIdleCallback;
    const oldTimeout = globalThis.setTimeout;
    const oldClear = globalThis.clearTimeout;
    const oldRaf = globalThis.requestAnimationFrame;
    const oldCancelRaf = globalThis.cancelAnimationFrame;

    const timers = new Map();
    const rafs = new Map();
    const handles = new Map();
    let id = 0;
    globalThis.setTimeout = (fn, ms = 0) => { timers.set(++id, { fn, ms }); return id; };
    globalThis.clearTimeout = (key) => timers.delete(key);
    globalThis.requestAnimationFrame = (fn) => { rafs.set(++id, fn); return id; };
    globalThis.cancelAnimationFrame = (key) => rafs.delete(key);
    globalThis.requestIdleCallback = (fn) => { fn(); return 1; };

    const names = Array.from({ length: 8 }, (_, i) => `Book ${i + 1}`);
    const settings = normalizeSettings({
        autoScanNewCharacters: false,
        showNativeOptgroups: true,
        globalHiddenGroupIds: [SPECIAL_GROUPS.CHARACTER],
        editorHiddenGroupIds: [],
    });
    const ctx = {
        world_names: names,
        getWorldInfoNames: () => names,
        characters: [],
        powerUserSettings: {},
        extensionSettings: { worldbook_organizer: settings },
        saveSettingsDebounced() {},
        eventSource: new EventEmitter(),
        eventTypes: { APP_READY: 'ready', WORLDINFO_SETTINGS_UPDATED: 'wi', CHARACTER_EDITED: 'edit' },
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ world_info: { charLore: [] } }) });
    await syncFallbackSettingsData(true);

    doc.body.innerHTML = [
        '<div id="WorldInfo">',
        '  <div id="WIMultiSelector">',
        '    <select id="world_info" multiple></select>',
        '    <span class="select2-container"><span class="selection"><span class="select2-selection select2-selection--multiple">',
        '      <button type="button" class="select2-selection__clear">×</button>',
        '      <ul class="select2-selection__rendered"><li class="select2-selection__choice"><span class="select2-selection__choice__display">Book 1</span></li></ul>',
        '    </span></span></span>',
        '  </div>',
        '  <div id="world_popup"><select id="world_editor_select"><option value="">-</option></select></div>',
        '</div>',
    ].join('');

    const primary = doc.getElementById('world_info');
    primary.multiple = true;
    const editor = doc.getElementById('world_editor_select');
    const s2Container = doc.querySelector('#WIMultiSelector .select2-container');
    const selection = doc.querySelector('#WIMultiSelector .select2-selection--multiple');
    const clearBtn = doc.querySelector('#WIMultiSelector .select2-selection__clear');
    const choice = doc.querySelector('#WIMultiSelector .select2-selection__choice');
    primary.innerHTML = names.map((n, i) => `<option value="${i}" selected>${n}</option>`).join('');
    editor.innerHTML = '<option value="">-</option>' + names.map((n, i) => `<option value="${i}">${n}</option>`).join('');
    selection.getBoundingClientRect = () => ({ left: 10, top: 60, width: 416, height: 215, right: 426, bottom: 275 });
    selection.getClientRects = () => [selection.getBoundingClientRect()];
    selection.scrollTop = 0;

    let openCalls = 0;
    let isOpen = false;
    const s2Inst = {
        $container: [s2Container],
        $dropdown: [null],
        isOpen: () => isOpen,
        options: { options: {} },
    };
    globalThis.jQuery = (target) => ({
        data: (key) => (target === primary && key === 'select2' ? s2Inst : null),
        hasClass: () => false,
        trigger() {},
        select2(action) {
            if (action === 'open') { openCalls++; isOpen = true; }
            if (action === 'close') { isOpen = false; }
        },
        on(event, ...args) {
            if (!handles.has(target)) handles.set(target, new Map());
            handles.get(target).set(event + (args.length > 1 ? args[0] : ''), args.at(-1));
        },
        off(event) {
            if (event === '.wbo') handles.delete(target);
            else handles.get(target)?.delete(event);
        },
    });

    const app = await import('../index.js?ios_quick_patch=' + (++seq));
    t.after(() => {
        try { app.onDisable(); } finally {
            globalThis.setTimeout = oldTimeout;
            globalThis.clearTimeout = oldClear;
            globalThis.requestAnimationFrame = oldRaf;
            globalThis.cancelAnimationFrame = oldCancelRaf;
            globalThis.requestIdleCallback = oldIdle;
            globalThis.fetch = oldFetch;
            dom.restore();
        }
    });

    ctx.eventSource.emit('ready');
    for (let i = 0; i < 20 && !ctx.eventSource.listenerCount('wi'); i++) await setImmediate();

    const drainTimers = (ms) => {
        for (const [k, task] of [...timers]) {
            if (task.ms === ms && timers.delete(k)) task.fn();
        }
    };
    const drainRafs = () => {
        for (const [k, fn] of [...rafs]) {
            if (rafs.delete(k)) fn();
        }
    };
    const emitPointer = (type, target, extra = {}) => {
        const ev = new dom.MockEvent(type, { bubbles: true, cancelable: true });
        Object.assign(ev, { pointerType: 'touch', pointerId: 1, clientX: 120, clientY: 140, ...extra });
        target.dispatchEvent(ev);
    };

    return {
        app, doc, primary, editor, selection, clearBtn, choice, handles, timers, rafs,
        drainTimers, drainRafs, emitPointer,
        getOpenCalls: () => openCalls,
        resetOpenCalls: () => { openCalls = 0; isOpen = false; },
    };
}

test('Fix B: 9-burst #world_info change coalesces indicator sync & blocks accidental post-clear reopen', async (t) => {
    const f = await setupMobileNativeGlobal(t);
    const changeHandler = f.handles.get(f.doc)?.get('change.wbo#world_info');
    const openingHandler = f.handles.get(window)?.get('select2:opening.wboEditorOpen');
    assert.ok(changeHandler && openingHandler, 'expected global change and select2:opening handlers');

    // Simulate 9 rapid change events during a clear burst -> only 1 coalesced rAF scheduled
    f.rafs.clear();
    for (let i = 0; i < 9; i++) {
        changeHandler({ target: f.primary });
    }
    assert.equal(f.rafs.size, 1, '9 burst changes must coalesce embedded indicator sync into 1 frame');
    f.drainRafs();

    // The supported Select2 clear contract owns the guard. Unknown adapters remain host-controlled below.
    Object.assign(globalThis.jQuery(f.primary).data('select2'), { trigger() {}, selection: { _handleClear() {} } });
    // Tapping .select2-selection__clear while closed blocks immediate accidental select2:opening
    f.emitPointer('pointerdown', f.clearBtn);
    let prevented = false;
    openingHandler({ target: f.primary, preventDefault() { prevented = true; } });
    assert.equal(prevented, true, 'immediate select2:opening after closed-box clear must be prevented');

    // Subsequent intentional select2:opening is NOT blocked
    let secondPrevented = false;
    openingHandler({ target: f.primary, preventDefault() { secondPrevented = true; } });
    assert.equal(secondPrevented, false, 'next intentional select2:opening must proceed normally');
});

test('Fix C: vanilla iOS touch tap on full-height #WIMultiSelector reopens Select2 without false triggers', async (t) => {
    const f = await setupMobileNativeGlobal(t);
    // Confirm no enhanced-dropdown style is present (vanilla TauriTavern iOS)
    assert.equal(f.doc.querySelector('style[data-gr-select2]'), null);

    // 1. Plain touch tap on closed selection box recovers and calls select2('open')
    f.emitPointer('pointerdown', f.selection);
    f.emitPointer('pointerup', f.selection);
    f.drainTimers(400);
    assert.equal(f.getOpenCalls(), 1, 'touch tap on vanilla closed #WIMultiSelector must recover via select2(open)');

    // 2. Scrolling inside the 215px chip box does NOT trigger recovery
    f.resetOpenCalls();
    f.selection.scrollTop = 0;
    f.emitPointer('pointerdown', f.selection);
    f.selection.scrollTop = 24;
    f.emitPointer('pointerup', f.selection);
    f.drainTimers(400);
    assert.equal(f.getOpenCalls(), 0, 'scrolling inside selection box must not reopen dropdown');

    // 3. Tapping a chip that jumps #world_editor_select to a book does NOT reopen global dropdown
    f.resetOpenCalls();
    f.selection.scrollTop = 0;
    f.emitPointer('pointerdown', f.choice);
    f.editor.value = '0';
    f.emitPointer('pointerup', f.choice);
    f.drainTimers(400);
    assert.equal(f.getOpenCalls(), 0, 'chip tap that jumped editor must not reopen global dropdown');

    // 4. Teardown clears timers cleanly
    native.teardownNativeFilters();
});

test('unknown Select2 contract leaves clear mousedown and click with the host', async t => {
    const f = await setupMobileNativeGlobal(t);
    const seen = [];
    for (const type of ['mousedown', 'click']) {
        f.selection.addEventListener(type, e => seen.push([type, e.defaultPrevented]));
    }
    const before = [...f.primary.selectedOptions];
    f.emitPointer('pointerdown', f.clearBtn);
    f.emitPointer('mousedown', f.clearBtn, { button: 0 });
    f.emitPointer('click', f.clearBtn, { button: 0 });
    assert.deepEqual(seen, [['mousedown', false], ['click', false]]);
    assert.ok(before.length);
    assert.deepEqual([...f.primary.selectedOptions], before);
});
