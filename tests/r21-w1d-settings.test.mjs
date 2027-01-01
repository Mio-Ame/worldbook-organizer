import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createAppearanceBatchScheduler,
    syncNativeDropdownControlsState,
} from '../src/panel-settings.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createMockContainer() {
    const nodes = {
        '[data-native-dropdown-subcontrols]': { hidden: false },
        '[data-native-dropdown-off-hint]': { hidden: true },
        '[data-pill-shape-row]': { hidden: false },
    };
    return {
        nodes,
        querySelector(sel) {
            return nodes[sel] || null;
        },
    };
}

test('R21-38 W1d-D: syncNativeDropdownControlsState collapses mode & pill-shape when master toggle is off, and restores per filterMode when on', () => {
    const container = createMockContainer();

    // Default ON + inline -> subcontrols & pill shape visible, off-hint hidden
    syncNativeDropdownControlsState(container, { nativeDropdownEnhanceEnabled: true, dropdownGroupFilterMode: 'inline' });
    assert.equal(container.nodes['[data-native-dropdown-subcontrols]'].hidden, false);
    assert.equal(container.nodes['[data-native-dropdown-off-hint]'].hidden, true);
    assert.equal(container.nodes['[data-pill-shape-row]'].hidden, false);

    // Master OFF -> subcontrols & pill shape both collapsed, off-hint visible
    syncNativeDropdownControlsState(container, { nativeDropdownEnhanceEnabled: false, dropdownGroupFilterMode: 'inline' });
    assert.equal(container.nodes['[data-native-dropdown-subcontrols]'].hidden, true);
    assert.equal(container.nodes['[data-native-dropdown-off-hint]'].hidden, false);
    assert.equal(container.nodes['[data-pill-shape-row]'].hidden, true);

    // Master ON + native mode -> subcontrols visible, pill shape hidden
    syncNativeDropdownControlsState(container, { nativeDropdownEnhanceEnabled: true, dropdownGroupFilterMode: 'native' });
    assert.equal(container.nodes['[data-native-dropdown-subcontrols]'].hidden, false);
    assert.equal(container.nodes['[data-native-dropdown-off-hint]'].hidden, true);
    assert.equal(container.nodes['[data-pill-shape-row]'].hidden, true);

    // Legacy undefined master flag defaults to ON
    syncNativeDropdownControlsState(container, { dropdownGroupFilterMode: 'inline' });
    assert.equal(container.nodes['[data-native-dropdown-subcontrols]'].hidden, false);
    assert.equal(container.nodes['[data-pill-shape-row]'].hidden, false);
});

test('R21-38 W1d-D: panel-settings.js places master toggle at top of dropdown section, exposes native mode, and syncs via modeOnly without calling startNativeObservers', () => {
    const src = read('src/panel-settings.js');
    assert.match(src, /data-native-dropdown-master-row[\s\S]{0,220}data-setting="nativeDropdownEnhanceEnabled"/);
    assert.match(src, /data-native-dropdown-subcontrols[\s\S]{0,900}data-setting-seg="dropdownGroupFilterMode"[\s\S]{0,900}data-setting-seg-val="native"/);
    assert.match(src, /data-rescue-seg="dropdownGroupFilterMode"[\s\S]{0,900}data-rescue-val="native"/);
    assert.match(src, /if\s*\(key\s*===\s*'nativeDropdownEnhanceEnabled'\)\s*\{[\s\S]*?onMutation\(\{\s*save:\s*true,\s*modeOnly:\s*true\s*\}\)/);
    assert.doesNotMatch(src, /startNativeObservers\s*\(/);
});

test('R21-26#2 W1d-D: createAppearanceBatchScheduler coalesces rapid material/palette switches into 1 animation frame and defers 1 post-paint persist', () => {
    const frames = [];
    const persists = [];
    const flushed = [];
    let persistCount = 0;

    const scheduler = createAppearanceBatchScheduler({
        scheduleFrame(cb) {
            const id = frames.length + 1;
            frames.push({ id, cb, cancelled: false });
            return id;
        },
        cancelFrame(id) {
            const item = frames.find((f) => f.id === id);
            if (item) item.cancelled = true;
        },
        schedulePersist(cb) {
            const id = persists.length + 1;
            persists.push({ id, cb, cancelled: false });
            return id;
        },
        cancelPersist(id) {
            const item = persists.find((p) => p.id === id);
            if (item) item.cancelled = true;
        },
        onFlushVisual(batch) {
            flushed.push(batch);
        },
        onPersist() {
            persistCount += 1;
        },
    });

    // Rapid sequence of material + palette + theme + slider changes within the same frame
    scheduler.schedule({ syncUiStyle: true, syncTheme: true, syncModals: true, persist: true });
    scheduler.schedule({ syncTheme: true, syncModals: true, persist: false });
    scheduler.schedule({ syncFont: true, fontValue: 'serif', syncModals: true, persist: true });

    // Only 1 animation frame queued; 0 synchronous DOM writes or persists yet
    assert.equal(frames.length, 1);
    assert.equal(flushed.length, 0);
    assert.equal(persistCount, 0);
    assert.equal(scheduler.hasPending(), true);

    // Execute the single animation frame -> all flags merged into 1 visual flush, persist deferred
    frames[0].cb();
    assert.equal(flushed.length, 1);
    assert.deepEqual(flushed[0], {
        syncUiStyle: true,
        syncTheme: true,
        syncFont: true,
        syncModals: true,
        persist: true,
        fontValue: 'serif',
    });
    assert.equal(persistCount, 0);
    assert.equal(persists.length, 1);

    // Execute post-paint persist macrotask
    persists[0].cb();
    assert.equal(persistCount, 1);
    assert.equal(scheduler.hasPending(), false);

    // Dispose cancels any queued frame & persist cleanly
    scheduler.schedule({ syncTheme: true, syncModals: true, persist: true });
    assert.equal(frames.length, 2);
    scheduler.dispose();
    assert.equal(frames[1].cancelled, true);
    assert.equal(scheduler.hasPending(), false);
    frames[1].cb();
    assert.equal(flushed.length, 1);
});
