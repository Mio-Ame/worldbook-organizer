import test from 'node:test';
import assert from 'node:assert/strict';
import {
    classifyWorldbooks,
    installMockNativeFilterDom,
    normalizeSettings,
} from './core-prelude.mjs';
import { bindEntryGroupReordering } from '../src/entry-groups/entry-reorder.js';

test('Hotfix #1: clicking data-action="open-entry-groups" dispatches weg:open-panel without ReferenceError (enabled & auto-enable)', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 600, innerHeight: 800 });
    const panel = await import('../src/panel-manager.js');
    const { bindPanelCallbacks } = await import('../src/panel-window.js');

    const books = ['当前编辑书', '备用书'];
    const bindingMap = new Map();
    const previousHost = globalThis.SillyTavern;
    const previousWorldInfoSelect = dom.doc.getElementById('world_editor_select');

    // Provide a native #world_editor_select with selected option so getCurrentEditorWorldName() resolves
    const editorSel = dom.doc.createElement('select');
    editorSel.id = 'world_editor_select';
    const opt0 = dom.doc.createElement('option');
    opt0.value = '0';
    opt0.textContent = '当前编辑书';
    opt0.selected = true;
    editorSel.appendChild(opt0);
    editorSel.value = '0';
    dom.doc.body.appendChild(editorSel);

    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => books,
            extensionSettings: {},
        }),
    };

    const openedEvents = [];
    const onOpenPanel = (ev) => openedEvents.push(ev.detail);
    globalThis.window.addEventListener('weg:open-panel', onOpenPanel);

    try {
        // Case A: entryGroupsEnabled === true (already enabled)
        const settingsEnabled = normalizeSettings({ entryGroupsEnabled: true });
        const classificationA = classifyWorldbooks({ worldNames: books, bindingMap, settings: settingsEnabled });
        bindPanelCallbacks({
            getState: () => ({ classification: classificationA, bindingMap, settings: settingsEnabled }),
        });

        panel.openManagerModal();
        const btnA = dom.doc.querySelector('#wbo-manager-overlay [data-action="open-entry-groups"]');
        assert.ok(btnA, 'entry-groups button exists in manager modal');
        btnA.click();
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(openedEvents.length, 1, 'dispatches weg:open-panel when already enabled');
        assert.equal(openedEvents[0]?.worldName, '当前编辑书', 'resolves current editor worldbook name');
        panel.closeManagerModal();

        // Case B: entryGroupsEnabled === false (auto-enables via onEntryGroupingToggle(true))
        openedEvents.length = 0;
        const settingsDisabled = normalizeSettings({ entryGroupsEnabled: false });
        const classificationB = classifyWorldbooks({ worldNames: books, bindingMap, settings: settingsDisabled });
        const toggleCalls = [];
        bindPanelCallbacks({
            getState: () => ({ classification: classificationB, bindingMap, settings: settingsDisabled }),
            onEntryGroupingToggle: async (nextVal) => {
                toggleCalls.push(nextVal);
                settingsDisabled.entryGroupsEnabled = Boolean(nextVal);
                return true;
            },
        });

        panel.openManagerModal();
        const btnB = dom.doc.querySelector('#wbo-manager-overlay [data-action="open-entry-groups"]');
        assert.ok(btnB, 'entry-groups button exists on reopen');
        btnB.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.deepEqual(toggleCalls, [true], 'calls onEntryGroupingToggle(true) to auto-enable');
        assert.equal(openedEvents.length, 1, 'dispatches weg:open-panel after auto-enable');
        assert.equal(openedEvents[0]?.worldName, '当前编辑书', 'resolves bookName after auto-enable');
        panel.closeManagerModal();
    } finally {
        globalThis.window.removeEventListener('weg:open-panel', onOpenPanel);
        if (!previousWorldInfoSelect) editorSel.remove();
        globalThis.SillyTavern = previousHost;
        dom.restore();
    }
});

function createMockReorderEnv() {
    const doc = new EventTarget();
    doc.hidden = false;
    const list = new EventTarget();
    list.ownerDocument = doc;
    list.isConnected = true;
    list.scrollTop = 50;
    list.getBoundingClientRect = () => ({ left: 0, right: 360, top: 0, bottom: 400, width: 360, height: 400 });
    list.getClientRects = () => [{ width: 360, height: 400 }];

    const captured = new Set();
    list.setPointerCapture = (id) => { captured.add(id); };
    list.releasePointerCapture = (id) => { captured.delete(id); };
    list.hasPointerCapture = (id) => captured.has(id);

    const group = { id: 'group-1' };
    const makeClassList = () => {
        const set = new Set();
        return {
            add: (...cls) => cls.forEach((c) => set.add(c)),
            remove: (...cls) => cls.forEach((c) => set.delete(c)),
            contains: (c) => set.has(c),
        };
    };

    const makeRow = (uid, top) => {
        const row = new EventTarget();
        row.dataset = { wegEntryRow: uid };
        row.classList = makeClassList();
        row.getBoundingClientRect = () => ({ left: 0, right: 360, top, bottom: top + 40, width: 360, height: 40 });
        row.closest = (sel) => {
            if (sel.includes('[data-weg-entry-row]')) return row;
            if (sel.includes('[data-weg-group-card]')) return group;
            return null;
        };
        const title = {
            closest: (sel) => {
                if (sel.includes('[data-weg-entry-row]')) return row;
                if (sel.includes('[data-weg-group-card]')) return group;
                return null;
            },
        };
        const handle = {
            closest: (sel) => {
                if (sel.includes('[data-weg-entry-drag]')) return handle;
                if (sel.includes('[data-weg-entry-row]')) return row;
                if (sel.includes('[data-weg-group-card]')) return group;
                return null;
            },
        };
        const makeInteractive = (marker) => ({
            closest: (sel) => {
                if (sel.split(',').map((t) => t.trim()).includes(marker)) return true;
                if (sel.includes('[data-weg-entry-row]')) return row;
                if (sel.includes('[data-weg-group-card]')) return group;
                return null;
            },
        });
        row.contains = (node) => node === row || node === title || node === handle;
        row._title = title;
        row._handle = handle;
        row._makeInteractive = makeInteractive;
        return row;
    };

    const row1 = makeRow('101', 40);
    const row2 = makeRow('102', 90);
    list.contains = (node) => node === row1 || node === row2;

    let hitEl = row2;
    doc.elementFromPoint = () => hitEl;

    const send = (target, type, values = {}) => {
        const ev = new Event(type, { cancelable: true, bubbles: true });
        Object.defineProperties(ev, Object.fromEntries(Object.entries({
            pointerId: 1,
            pointerType: 'touch',
            isPrimary: true,
            button: 0,
            clientX: 40,
            clientY: 60,
            detail: 1,
            target,
            ...values,
        }).map(([k, v]) => [k, { value: v, configurable: true }])));
        list.dispatchEvent(ev);
        return ev;
    };

    const sendDocClick = (target, values = {}) => {
        const ev = new Event('click', { cancelable: true, bubbles: true });
        Object.defineProperties(ev, Object.fromEntries(Object.entries({
            pointerId: 1,
            detail: 1,
            target,
            ...values,
        }).map(([k, v]) => [k, { value: v, configurable: true }])));
        doc.dispatchEvent(ev);
        return ev;
    };

    return { doc, list, row1, row2, captured, setHit: (el) => { hitEl = el; }, send, sendDocClick };
}

test('Hotfix #2: touch whole-row 260ms long-press arms without early preventDefault, reorders, and swallows trailing click', async () => {
    const env = createMockReorderEnv();
    const moves = [];
    const dispose = bindEntryGroupReordering(env.list, {
        isAllowed: () => true,
        onMove: (from, to, after) => moves.push({ from, to, after }),
    });

    try {
        // 1. pointerdown on row title does NOT preventDefault or capture immediately
        const downEv = env.send(env.row1._title, 'pointerdown', { pointerType: 'touch', clientX: 40, clientY: 60 });
        assert.equal(downEv.defaultPrevented, false, 'must not preventDefault on touch pointerdown');
        assert.equal(env.captured.has(1), false, 'must not capture pointer before 260ms long-press');

        // 2. Small drift (< 8px) keeps hold timer alive
        env.send(env.row1._title, 'pointermove', { pointerType: 'touch', clientX: 43, clientY: 64 });
        await new Promise((r) => setTimeout(r, 290));

        assert.equal(env.row1.classList.contains('weg-entry-dragging'), true, 'arms after 260ms hold');
        assert.equal(env.captured.has(1), true, 'captures pointer once armed');

        // 3. Non-passive touchmove calls preventDefault while armed
        const touchMoveEv = env.send(env.row1._title, 'touchmove', { clientY: 115 });
        assert.equal(touchMoveEv.defaultPrevented, true, 'non-passive touchmove blocks scroll while dragging');

        // 4. Move onto lower half of row2 (top=90, height=40 -> mid=110) and release
        env.setHit(env.row2);
        env.send(env.row1._title, 'pointermove', { pointerType: 'touch', clientX: 40, clientY: 120 });
        await new Promise((r) => setTimeout(r, 25));
        env.send(env.row1._title, 'pointerup', { pointerType: 'touch', clientX: 40, clientY: 120 });

        assert.equal(env.row1.classList.contains('weg-entry-dragging'), false, 'clears dragging class on pointerup');
        assert.equal(env.captured.has(1), false, 'releases pointer capture on pointerup');
        assert.deepEqual(moves, [{ from: '101', to: '102', after: true }], 'calls onMove with drop target');

        // 5. Trailing ghost click on dragged row is swallowed; subsequent tap click passes through
        const ghostClick = env.sendDocClick(env.row1._title, { pointerId: 1, detail: 1 });
        assert.equal(ghostClick.defaultPrevented, true, 'swallows trailing click after drag');

        const nextClick = env.sendDocClick(env.row1._title, { pointerId: 2, detail: 1 });
        assert.equal(nextClick.defaultPrevented, false, 'does not swallow next physical tap');
    } finally {
        dispose();
    }
});

test('Hotfix #2: touch movement > 8px during 260ms hold yields to scrolling without arming', async () => {
    const env = createMockReorderEnv();
    const moves = [];
    const dispose = bindEntryGroupReordering(env.list, {
        isAllowed: () => true,
        onMove: (from, to, after) => moves.push({ from, to, after }),
    });

    try {
        env.send(env.row1._title, 'pointerdown', { pointerType: 'touch', clientX: 40, clientY: 60 });
        // Move 12px (> 8px) -> scroll gesture takes over
        env.send(env.row1._title, 'pointermove', { pointerType: 'touch', clientX: 40, clientY: 72 });
        await new Promise((r) => setTimeout(r, 290));

        assert.equal(env.row1.classList.contains('weg-entry-dragging'), false, 'does not arm after > 8px scroll drift');
        assert.equal(env.captured.has(1), false, 'never captures pointer when yielded to scroll');
        env.send(env.row1._title, 'pointerup', { pointerType: 'touch', clientX: 40, clientY: 120 });
        assert.deepEqual(moves, [], 'does not trigger onMove after scroll yield');
    } finally {
        dispose();
    }
});

test('Hotfix #2: mouse drag starts after > 6px move on row body, preserves normal click, swallows post-drag click, and excludes interactive controls', async () => {
    const env = createMockReorderEnv();
    const moves = [];
    const dispose = bindEntryGroupReordering(env.list, {
        isAllowed: () => true,
        onMove: (from, to, after) => moves.push({ from, to, after }),
    });

    try {
        // 1. Excluded interactive controls never start drag
        for (const marker of ['button', 'input', 'select', 'textarea', 'a', 'label', '.weg-switch', '.weg-more-btn', '.weg-pin-btn', '.weg-acc-panel']) {
            const interactive = env.row1._makeInteractive(marker);
            env.send(interactive, 'pointerdown', { pointerType: 'mouse', pointerId: 10, clientX: 40, clientY: 60 });
            env.send(interactive, 'pointermove', { pointerType: 'mouse', pointerId: 10, clientX: 40, clientY: 120 });
            assert.equal(env.row1.classList.contains('weg-entry-dragging'), false, `must exclude ${marker}`);
            env.send(interactive, 'pointerup', { pointerType: 'mouse', pointerId: 10, clientX: 40, clientY: 120 });
        }

        // 2. Normal mouse click (<= 6px move) does NOT drag and does NOT swallow click
        env.send(env.row1._title, 'pointerdown', { pointerType: 'mouse', pointerId: 11, clientX: 40, clientY: 60 });
        env.send(env.row1._title, 'pointermove', { pointerType: 'mouse', pointerId: 11, clientX: 42, clientY: 63 });
        assert.equal(env.row1.classList.contains('weg-entry-dragging'), false, 'small mouse jitter <= 6px does not arm');
        env.send(env.row1._title, 'pointerup', { pointerType: 'mouse', pointerId: 11, clientX: 42, clientY: 63 });
        const normalClick = env.sendDocClick(env.row1._title, { pointerId: 11, detail: 1 });
        assert.equal(normalClick.defaultPrevented, false, 'normal click is never swallowed');

        // 3. Mouse drag (> 6px move) on row body arms, drops onto row2 upper half (after=false), and swallows trailing click
        env.setHit(env.row2);
        env.send(env.row1._title, 'pointerdown', { pointerType: 'mouse', pointerId: 12, clientX: 40, clientY: 60 });
        env.send(env.row1._title, 'pointermove', { pointerType: 'mouse', pointerId: 12, clientX: 40, clientY: 98 });
        assert.equal(env.row1.classList.contains('weg-entry-dragging'), true, 'mouse move > 6px arms drag');
        assert.equal(env.captured.has(12), true, 'mouse drag captures pointer');
        await new Promise((r) => setTimeout(r, 25));
        env.send(env.row1._title, 'pointerup', { pointerType: 'mouse', pointerId: 12, clientX: 40, clientY: 98 });
        assert.deepEqual(moves, [{ from: '101', to: '102', after: false }], 'mouse drag triggers onMove');

        const postMouseDragClick = env.sendDocClick(env.row1._title, { pointerId: 12, detail: 1 });
        assert.equal(postMouseDragClick.defaultPrevented, true, 'swallows trailing click after mouse drag');
    } finally {
        dispose();
    }
});
