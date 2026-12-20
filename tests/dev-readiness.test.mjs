import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
    installMockNativeFilterDom, pushUndoSnapshot, restoreOrganizeSnapshot,
    migrateSettingsOnWorldRename, pruneStaleWorldbookSettings,
    __resetCrumbsForTest, pushCrumb, setCrumbsPersistence,
} from './core-prelude.mjs';
import { applyThemeClass, bindPanelCallbacks } from '../src/panel-window.js';
import { disposePhoneLike, isPhoneLike } from '../src/core/env.js';
import { cleanupDownloadUrls, triggerBlobDownload } from '../src/download-url.js';

function replaceGlobal(t, key, value) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
    });
}

test('organize undo and initial restore follow successive disk renames through pruning', () => {
    const settings = {
        assignments: { A: 'g', B: 'b' }, notes: { A: 'first' },
        aliases: { A: 'alias' }, charBookOverrides: { A: true },
    };
    pushUndoSnapshot(settings);
    settings.notes.A = 'second';
    pushUndoSnapshot(settings);
    settings.notes.A = 'third';
    migrateSettingsOnWorldRename(settings, 'A', 'C');
    migrateSettingsOnWorldRename(settings, 'C', 'D');
    for (const [target, note] of [[0, 'second'], [0, 'first'], ['initial', 'first']]) {
        assert.equal(restoreOrganizeSnapshot(settings, target), true);
        pruneStaleWorldbookSettings(settings, new Set(['B', 'D']));
        assert.deepEqual(settings.assignments, { D: 'g', B: 'b' });
        assert.deepEqual(settings.aliases, { D: 'alias' });
        assert.deepEqual(settings.notes, { D: note });
        assert.deepEqual(settings.charBookOverrides, { D: true });
    }
});

test('disabling crumb persistence cancels the pending write immediately', t => {
    __resetCrumbsForTest();
    t.after(__resetCrumbsForTest);
    const writes = [];
    replaceGlobal(t, 'localStorage', { getItem: () => null, setItem: (...args) => writes.push(args) });
    t.mock.method(Date, 'now', () => 20000);
    const scheduled = t.mock.method(globalThis, 'setTimeout', () => 72);
    const cancel = t.mock.method(globalThis, 'clearTimeout', () => {});
    setCrumbsPersistence(true);
    pushCrumb('demo');
    assert.equal(scheduled.mock.callCount(), 1);
    setCrumbsPersistence(false);
    setCrumbsPersistence(false);
    assert.deepEqual(cancel.mock.calls.map(call => call.arguments), [[72]]);
    assert.equal(writes.length, 1);
});

test('late entry grouping import cannot restart the extension after disable', async () => {
    const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
    const gate = source.slice(source.indexOf('async function ensureEntryGroupingGate'), source.indexOf('async function setEntryGroupingEnabled'));
    let configured = 0;
    const pending = Promise.withResolvers();
    const env = {
        _disabled: false, _entryGroupingGate: null, getEntryGroupingApi: () => null,
        loadEntryGroupingApi: () => pending.promise, getSettings() {}, STYLE_ASSET_VERSION: '', closeManagerModal() {},
    };
    const result = runInNewContext(gate + '\nensureEntryGroupingGate({sync:true})', env);
    env._disabled = true;
    pending.resolve({ lifecycle: {}, gate: { configureEntryGroupingFeatureGate() {
        configured++;
        return { sync() {} };
    } } });
    assert.equal(await result, null);
    assert.equal(configured, 0);
});

test('mid-tone host accents choose the readable foreground across light and dark modes', t => {
    const { doc, restore } = installMockNativeFilterDom();
    t.after(() => { bindPanelCallbacks(null); restore(); });
    const el = doc.createElement('div');
    let accent;
    const prev = globalThis.getComputedStyle;
    globalThis.getComputedStyle = node => ({
        ...prev?.(node),
        getPropertyValue: prop => prop === '--SmartThemeQuoteColor' ? accent : '',
    });
    for (const themeMode of ['light', 'dark']) {
        bindPanelCallbacks({ getState: () => ({ settings: { themeMode, themePalette: 'host' } }) });
        for (const grey of [70, 116, 117, 118, 120, 150, 240]) {
            accent = `rgb(${grey}, ${grey}, ${grey})`;
            applyThemeClass(el);
            const fg = el.style.getPropertyValue('--wbo-accent-fg');
            const rgb = fg.match(/\d+/g)?.map(Number);
            assert.equal(rgb?.length, 3);
            const lum = v => v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4;
            const a = lum(grey), b = lum(rgb[0]);
            assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, `${accent} vs ${fg}`);
        }
    }
});

test('download errors release immediately, successful downloads are released on disable', async t => {
    const { doc, restore } = installMockNativeFilterDom();
    t.after(() => { cleanupDownloadUrls(); disposePhoneLike(); restore(); });
    const removed = [], revoked = [];
    let next = 0;
    t.mock.method(URL, 'createObjectURL', () => 'blob:' + ++next);
    t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url));
    const create = doc.createElement.bind(doc);
    t.mock.method(doc, 'createElement', tag => {
        const el = create(tag);
        if (tag === 'a') {
            el.click = () => { if (next === 1) throw Error('no download'); };
            const remove = el.remove.bind(el);
            el.remove = () => {
                if (el.parentNode === doc.body) removed.push(el.download);
                remove();
            };
        }
        return el;
    });
    assert.throws(() => triggerBlobDownload(new Blob(), 'one'), /no download/);
    triggerBlobDownload(new Blob(), 'two', 30000);
    assert.deepEqual(removed, ['one', 'two']);
    assert.deepEqual(revoked, ['blob:1']);
    const active = { resize: new Set(), orientationchange: new Set() };
    replaceGlobal(t, 'addEventListener', (type, fn) => active[type]?.add(fn));
    replaceGlobal(t, 'removeEventListener', (type, fn) => active[type]?.delete(fn));
    const { onDisable } = await import('../index.js?readiness');
    disposePhoneLike();
    isPhoneLike();
    assert.equal(active.resize.size, 1);
    assert.equal(active.orientationchange.size, 1);
    onDisable();
    assert.deepEqual(revoked, ['blob:1', 'blob:2']);
    assert.equal(active.resize.size, 0);
    assert.equal(active.orientationchange.size, 0);
});

test('automatic import reports an unconfirmed binding without a success notification or stale chat update', async () => {
    const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
    const start = source.indexOf('trackHostEvent(eventSource, et.CHAT_CHANGED,');
    assert.ok(start > 0);
    const hook = source.slice(start, source.indexOf('\n    });', start) + 8);
    const messages = [], refreshes = [];
    let onChange, timer, avatar = 'hero.png';
    const env = {
        eventSource: {}, et: { CHAT_CHANGED: 'CHAT_CHANGED' },
        trackHostEvent: (_, __, fn) => { onChange = fn; }, scheduleRefresh() {},
        clearTimeout() {}, setTimeout: fn => { timer = fn; },
        _chatImportTimer: null, _chatImportSeq: 0, _disabled: false, _initialized: true,
        getSettings: () => ({ autoImportMissingCharBook: true }), getCurrentCharacterAvatar: () => avatar,
        importEmbeddedWorldbookForCharacter: async () => ({ status: 'failed', saved: true, name: 'A', error: '已保存，角色绑定已变化' }),
        showToast: (...args) => messages.push(args), recomputeAndRender: ({ save }) => refreshes.push(save),
    };
    runInNewContext(hook, env);
    onChange();
    await timer();
    assert.deepEqual(messages, [['warning', '已保存，角色绑定已变化']]);
    assert.deepEqual(refreshes, [false]);
    onChange();
    const pending = timer();
    avatar = 'other.png';
    await pending;
    assert.equal(messages.length, 1);
    assert.equal(refreshes.length, 1);
});

test('batch import refreshes disk state even if only a partial save occurred', async () => {
    const source = readFileSync(new URL('../src/panel-scan-view.js', import.meta.url), 'utf8');
    const start = source.indexOf("modal.querySelector('#wbo-import-selected-books-btn')?.addEventListener");
    assert.ok(start > 0);
    const handler = source.slice(start, source.indexOf('\n        });', start) + 12);
    const events = [];
    const modal = {
        isConnected: true, querySelectorAll: () => [{ value: 'hero.png' }, { value: 'other.png' }],
        querySelector: selector => selector === '#wbo-import-selected-books-btn' ? {
            addEventListener: (_, fn) => { modal.submit = fn; },
        } : null,
    };
    const env = {
        modal, HTMLButtonElement: class {}, setStatus() {}, cancelSignal: { cancelled: false }, getWorldNames: () => [],
        importEmbeddedWorldbookForCharacter: async (avatar, { worldNamesSet }) => {
            if (avatar === 'hero.png') return { status: 'failed', saved: true, name: 'A' };
            assert.ok(worldNamesSet.has('A'));
            return { status: 'exists' };
        },
        flushWorldInfoListRefresh: async () => events.push('refresh'),
        _callbacks: { onRescan: async () => events.push('rescan') },
        showToast: (kind, message) => events.push([kind, message]),
    };
    runInNewContext(handler, env);
    await modal.submit({ currentTarget: {} });
    assert.deepEqual(events.slice(0, 2), ['refresh', 'rescan']);
    assert.equal(events[2][0], 'warning');
    assert.match(events[2][1], /1 本世界书已保存/);
    assert.equal(events.length, 3);
});

test('database undo targets the precise extra-binding key and never deletes on a lost binding', async t => {
    const { restore } = installMockNativeFilterDom();
    t.after(restore);
    const { openDatabaseMemoryCreatedDialog } = await import('../src/panel-db-cleanup.js');
    const calls = [];
    const feedback = Promise.withResolvers();
    const { modal } = openDatabaseMemoryCreatedDialog('original', {
        avatar: 'a.old.png',
        unbindExtra: async (avatar, book, options) => {
            calls.push([avatar, book, options]);
            return { ok: false, error: '记录已消失' };
        },
        deleteBook: async () => { calls.push('delete'); return { ok: true }; },
        toast: (...args) => feedback.resolve(args),
    });
    modal.querySelector('[data-db-memory-undo]').click();
    const [kind, message] = await feedback.promise;
    assert.equal(kind, 'error');
    assert.match(message, /记录已消失/);
    assert.deepEqual(calls, [['a.old.png', 'original', { exactCharLoreName: 'a.old' }]]);
});
