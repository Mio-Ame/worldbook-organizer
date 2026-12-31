import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
    BOOK_MORE_ACTIONS,
    MANAGER_BOOK_SHORTCUTS,
    MAX_MANAGER_BOOK_SHORTCUTS,
    normalizeSettings,
} from '../src/core/settings.js';
import { exportConfigData, importConfigData } from '../src/core/entries.js';
import {
    DEFAULT_MANAGER_HEADER_TOOLS,
    MANAGER_HEADER_TOOL_KEYS,
    normalizeManagerHeaderTools,
} from '../src/manager-header-tools.js';
import { wipeAllPluginData } from '../src/panel-settings.js';

test('C-5 Req 41 & 69: book shortcuts, hiddenBookMoreActions & header tool keys', () => {
    assert.ok(Object.hasOwn(MANAGER_BOOK_SHORTCUTS, 'load-into-stitch'));
    assert.ok(Object.hasOwn(MANAGER_BOOK_SHORTCUTS, 'compare-in-stitch'));
    assert.ok(Object.hasOwn(MANAGER_BOOK_SHORTCUTS, 'export-single-book'));
    assert.equal(Object.hasOwn(MANAGER_BOOK_SHORTCUTS, 'delete-single-book'), false);
    assert.equal(MAX_MANAGER_BOOK_SHORTCUTS, 3);

    const allIds = BOOK_MORE_ACTIONS.map((a) => a.id);
    const norm = normalizeSettings({
        managerBookShortcuts: ['edit-book', 'load-into-stitch', 'compare-in-stitch', 'export-single-book', 'invalid'],
        hiddenBookMoreActions: [...allIds, 'unknown-id'],
    });
    assert.deepEqual(norm.managerBookShortcuts, ['edit-book', 'load-into-stitch', 'compare-in-stitch']);
    assert.equal(norm.hiddenBookMoreActions.length, allIds.length - 1, 'must keep at least 1 action visible');

    // Config backup/restore round-trip
    const exported = exportConfigData(norm);
    assert.deepEqual(exported.data.managerBookShortcuts, norm.managerBookShortcuts);
    assert.deepEqual(exported.data.hiddenBookMoreActions, norm.hiddenBookMoreActions);
    const target = normalizeSettings({});
    const imp = importConfigData(target, JSON.stringify(exported));
    assert.equal(imp.ok, true);
    assert.deepEqual(target.managerBookShortcuts, norm.managerBookShortcuts);
    assert.deepEqual(target.hiddenBookMoreActions, norm.hiddenBookMoreActions);

    // Header tool keys include import, export, export-all, token (default false)
    for (const k of ['organize', 'combo', 'scan', 'dedup', 'stitch', 'import', 'export', 'export-all', 'token']) {
        assert.ok(MANAGER_HEADER_TOOL_KEYS.includes(k), `missing header tool key ${k}`);
    }
    assert.equal(DEFAULT_MANAGER_HEADER_TOOLS.import, false);
    assert.equal(DEFAULT_MANAGER_HEADER_TOOLS.token, false);
    const legacy = normalizeManagerHeaderTools({
        managerHeaderToolsCompactMigrated: true,
        managerHeaderTools: { dedup: true, stitch: false },
    });
    assert.equal(legacy.import, false, 'newly added tools must not auto-pin for legacy stored configs');
    assert.equal(legacy.dedup, true);
    assert.equal(legacy.stitch, false);
});

test('C-5 Req 59: wipeAllPluginData clears extension_settings, wbo-/weg- localStorage & stitch IDB', async () => {
    const prevST = globalThis.SillyTavern;
    const prevLS = globalThis.localStorage;
    const prevIDB = globalThis.indexedDB;

    const extSettings = {
        worldbook_organizer: { groups: [{ id: 'g1' }] },
        worldbook_entry_groups: { books: {} },
        other_plugin: { keep: true },
    };
    let savedDebounced = 0;
    globalThis.SillyTavern = {
        getContext: () => ({
            extensionSettings: extSettings,
            saveSettingsDebounced: () => { savedDebounced += 1; },
        }),
    };

    const store = new Map([
        ['wbo-window-size:manager', '{"mode":"floating"}'],
        ['weg-collapsed', '1'],
        ['unrelated-key', 'keep-me'],
    ]);
    globalThis.localStorage = {
        get length() { return store.size; },
        key(i) { return [...store.keys()][i] ?? null; },
        getItem(k) { return store.get(k) ?? null; },
        removeItem(k) { store.delete(k); },
    };

    const deletedDbs = [];
    globalThis.indexedDB = {
        deleteDatabase(name) {
            deletedDbs.push(name);
            const req = {};
            queueMicrotask(() => req.onsuccess?.());
            return req;
        },
    };

    try {
        const res = await wipeAllPluginData();
        assert.equal(Object.hasOwn(extSettings, 'worldbook_organizer'), false);
        assert.equal(Object.hasOwn(extSettings, 'worldbook_entry_groups'), false);
        assert.deepEqual(extSettings.other_plugin, { keep: true });
        assert.equal(savedDebounced, 1);
        assert.equal(res.removedLocalKeys, 2);
        assert.equal(store.has('unrelated-key'), true);
        assert.equal(store.has('wbo-window-size:manager'), false);
        assert.equal(store.has('weg-collapsed'), false);
        assert.deepEqual(deletedDbs, ['wbo_stitch_projects_db']);
        assert.equal(res.deletedIdb, true);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.localStorage = prevLS;
        globalThis.indexedDB = prevIDB;
    }
});

test('C-5 Req 40, 53 & 62: static contracts for 6-Tab settings, rescue card, window maximize & persistence', () => {
    const settingsSrc = fs.readFileSync('src/panel-settings.js', 'utf8');
    assert.ok(settingsSrc.includes("const SETTINGS_TAB_IDS = ['appearance', 'dropdown', 'groups', 'organize', 'data', 'advanced'];"));
    assert.equal(settingsSrc.includes('wbo-settings-search-input'), false);
    assert.ok(settingsSrc.includes('wbo-settings-collapse'));
    assert.ok(settingsSrc.includes('wbo-rescue-card'));
    assert.ok(settingsSrc.includes('wbo-rescue-grid'));
    assert.equal((settingsSrc.match(/class="wbo-rescue-item"/g) || []).length, 6);
    assert.ok(settingsSrc.includes('data-setting-seg-val="drilldown"'));
    assert.ok(settingsSrc.includes('data-setting-seg="mobileDropdownWidthMode"'));
    assert.ok(settingsSrc.includes('data-setting-seg="nativeCharTogglePosition"'));
    assert.ok(settingsSrc.includes('data-wbo-wipe-all-data'));

    const winSrc = fs.readFileSync('src/panel-window.js', 'utf8');
    assert.equal(winSrc.includes("desktopWindowId === 'dedup' || desktopWindowId === 'stitch'"), false, 'desktop maximize whitelist must be removed');
    assert.equal(winSrc.includes("modal.addEventListener('wbo:window-reopened', maximizeMobileWindow)"), false, 'reopen must not force maximize');
    assert.ok(winSrc.includes('(area.bottom - area.top) * 0.68'), 'mobile default floating height must be 68%');
    assert.ok(winSrc.includes("mode: mode === 'floating' ? 'floating' : 'fullscreen'"));

    const tokSrc = fs.readFileSync('src/panel-token-inspector.js', 'utf8');
    assert.ok(tokSrc.includes('initialMobileBox:'));
    assert.ok(fs.readFileSync('src/panel-search-view.js', 'utf8').includes("desktopWindowId: 'entry-search'"));
    assert.ok(fs.readFileSync('src/panel-search-view.js', 'utf8').includes("desktopWindowId: 'entry-browser'"));
    assert.ok(fs.readFileSync('src/panel-character-replace.js', 'utf8').includes("desktopWindowId: 'character-replace'"));
    assert.ok(fs.readFileSync('src/panel-stitch-ai.js', 'utf8').includes("desktopWindowId: 'stitch-ai'"));
    assert.ok(fs.readFileSync('src/entry-groups/panel.js', 'utf8').includes("desktopWindowId: 'entry-groups'"));
});
