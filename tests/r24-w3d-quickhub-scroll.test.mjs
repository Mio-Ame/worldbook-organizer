import test from 'node:test';
import assert from 'node:assert/strict';
import {
    classifyWorldbooks,
    installMockNativeFilterDom,
    normalizeSettings,
} from './core-prelude.mjs';
import {
    buildQuickHubScrollKey,
    createQuickHubScrollMemory,
    scheduleVisibleScrollRestore,
    syncNativeQuickActionsUi,
    yieldCharacterButton,
} from '../src/panel-quick-view.js';
import { bindPanelCallbacks } from '../src/panel-window.js';

test('R24-31: QuickHub scroll memory uses stable keys, enforces bounded LRU, and restores via visible double-rAF with epoch guard', () => {
    assert.equal(
        buildQuickHubScrollKey({ anchorId: 'wbo-wi-merged-btn', tab: 'presets', splitMode: false, pane: 'list' }),
        'qhub:merged:wbo-wi-merged-btn:presets:list',
    );
    assert.equal(
        buildQuickHubScrollKey({ anchorId: 'wbo-wi-exclude-btn', tab: 'exclude', splitMode: true, pane: 'body' }),
        'qhub:split:wbo-wi-exclude-btn:exclude:body',
    );

    const mem = createQuickHubScrollMemory({ maxEntries: 3 });
    mem.save('k1', 120.4);
    mem.save('k2', 240);
    mem.save('k3', -15);
    assert.equal(mem.size, 3);
    assert.equal(mem.read('k3'), 0);
    // Reading k1 promotes it to most-recently-used so k2 becomes the oldest
    assert.equal(mem.read('k1'), 120);
    mem.save('k4', 360);
    assert.equal(mem.size, 3);
    assert.deepEqual(mem.keys(), ['k3', 'k1', 'k4']);
    assert.equal(mem.read('k2'), 0);
    mem.clear();
    assert.equal(mem.size, 0);

    // Deterministic double-rAF queue
    const queue = [];
    let nextId = 1;
    const raf = (fn) => {
        const id = nextId++;
        queue.push({ id, fn, cancelled: false });
        return id;
    };
    const cancelRaf = (id) => {
        const item = queue.find((x) => x.id === id);
        if (item) item.cancelled = true;
    };
    const flushOne = () => {
        const item = queue.shift();
        if (item && !item.cancelled) item.fn();
    };

    const el = { isConnected: true, hidden: false, scrollTop: 0, scrollHeight: 500, clientHeight: 200 };
    let epoch = 1;
    let applied = null;
    scheduleVisibleScrollRestore(el, 220, {
        getEpoch: () => epoch,
        isVisible: () => !el.hidden,
        onApplied: (v) => { applied = v; },
        raf,
        cancelRaf,
    });
    assert.equal(el.scrollTop, 0, 'must not write before 2nd rAF');
    flushOne();
    assert.equal(el.scrollTop, 0, 'must wait for 2nd visible rAF');
    flushOne();
    assert.equal(el.scrollTop, 220);
    assert.equal(applied, 220);

    // Clamps to maxScroll = scrollHeight - clientHeight (300)
    el.scrollTop = 0;
    scheduleVisibleScrollRestore(el, 999, { getEpoch: () => epoch, raf, cancelRaf });
    flushOne();
    flushOne();
    assert.equal(el.scrollTop, 300);

    // Epoch change between frame 1 and frame 2 discards stale restore
    el.scrollTop = 45;
    scheduleVisibleScrollRestore(el, 250, { getEpoch: () => epoch, raf, cancelRaf });
    flushOne();
    epoch += 1;
    flushOne();
    assert.equal(el.scrollTop, 45, 'epoch bump must cancel stale restore');

    // Hidden pane cancels restore
    el.scrollTop = 10;
    el.hidden = true;
    scheduleVisibleScrollRestore(el, 180, { getEpoch: () => epoch, isVisible: () => !el.hidden, raf, cancelRaf });
    flushOne();
    flushOne();
    assert.equal(el.scrollTop, 10, 'hidden pane must not restore scroll');
});

test('W3-C/D alignment: yieldCharacterButton respects data-wbo-ext-placement="editor" and manages original char button independently', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const prevST = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ({ extensionSettings: {} }) };

    try {
        const wiDrawer = dom.doc.createElement('div');
        wiDrawer.id = 'WorldInfo';
        const headerRow = dom.doc.createElement('div');
        headerRow.className = 'flex-container';
        const pinDiv = dom.doc.createElement('div');
        pinDiv.id = 'WI_panel_pin_div';
        headerRow.appendChild(pinDiv);

        const editorRow = dom.doc.createElement('div');
        editorRow.className = 'flex-container';
        const editorSelect = dom.doc.createElement('select');
        editorSelect.id = 'world_editor_select';
        const importBtn = dom.doc.createElement('div');
        importBtn.id = 'world_import_button';
        importBtn.className = 'menu_button';
        const extTrigger = dom.doc.createElement('div');
        extTrigger.id = 'wbo-ext-editor-group-trigger';
        extTrigger.className = 'wbo-ext-group-trigger is-editor';
        extTrigger.setAttribute('data-wbo-ext-placement', 'editor');
        editorRow.append(editorSelect, extTrigger, importBtn);
        wiDrawer.append(headerRow, editorRow);
        dom.doc.body.appendChild(wiDrawer);

        const settings = normalizeSettings({ nativeCharTogglePosition: 'topbar', showCharBooks: true });
        const classification = classifyWorldbooks({ worldNames: ['Book1'], settings });
        bindPanelCallbacks({
            getState: () => ({ settings, classification, worldNames: ['Book1'] }),
            onMutation: async () => {},
            onRescan: async () => {},
        });

        // 1. nativeCharTogglePosition = 'topbar': external trigger stays in editorRow; original char btn lives in topbar
        syncNativeQuickActionsUi();
        assert.equal(extTrigger.parentElement, editorRow, 'editor-pinned external trigger must stay in editor bar when char pos is topbar');
        const charBtnTopbar = dom.doc.getElementById('wbo-hdr-show-char');
        assert.ok(charBtnTopbar, 'original char button should remain mounted independently in topbar');
        assert.equal(charBtnTopbar.dataset.wboCharSlot, 'topbar');
        assert.equal(charBtnTopbar.parentElement.classList.contains('wbo-topbar-char-slot'), true);

        // Calling yieldCharacterButton directly (as external-group-filter mount does) also keeps it in editorRow
        yieldCharacterButton(extTrigger);
        assert.equal(extTrigger.parentElement, editorRow);
        assert.ok(dom.doc.getElementById('wbo-hdr-show-char'));

        // 2. nativeCharTogglePosition = 'editor': both coexist in editorRow with data-wbo-char-slot="editor"
        settings.nativeCharTogglePosition = 'editor';
        syncNativeQuickActionsUi();
        assert.equal(extTrigger.parentElement, editorRow);
        const charBtnEditor = dom.doc.getElementById('wbo-hdr-show-char');
        assert.ok(charBtnEditor);
        assert.equal(charBtnEditor.parentElement, editorRow);
        assert.equal(charBtnEditor.dataset.wboCharSlot, 'editor');

        // 3. nativeCharTogglePosition = 'hidden': original char btn removed, editor-pinned external trigger STILL stays in editorRow
        settings.nativeCharTogglePosition = 'hidden';
        syncNativeQuickActionsUi();
        assert.equal(extTrigger.parentElement, editorRow, 'editor-pinned external trigger must stay in editor bar even when char btn is hidden');
        assert.equal(dom.doc.getElementById('wbo-hdr-show-char'), null);

        // 4. Legacy external trigger WITHOUT data-wbo-ext-placement="editor" retains legacy topbar handoff
        extTrigger.removeAttribute('data-wbo-ext-placement');
        settings.nativeCharTogglePosition = 'topbar';
        syncNativeQuickActionsUi();
        assert.equal(extTrigger.parentElement.classList.contains('wbo-topbar-char-slot'), true, 'legacy trigger without placement marker still hands off to topbar');
        assert.equal(dom.doc.getElementById('wbo-hdr-show-char'), null);
    } finally {
        globalThis.SillyTavern = prevST;
        dom.restore();
    }
});
