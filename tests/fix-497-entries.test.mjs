import assert from 'node:assert/strict';
import test from 'node:test';

import { extractSingleEntryForEdit, resolveEntryByUid } from '../src/core/entries.js';
import { upsertFavoriteEntrySnapshot } from '../src/core/entry-favorites.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';

test('explicit UIDs win over object keys, missing UIDs may fall back, and duplicate UIDs are ambiguous', () => {
    const entries = {
        1: { uid: 2, comment: 'UID 2 at key 1' },
        2: { uid: 1, comment: 'UID 1 at key 2' },
        7: { comment: 'missing UID at key 7' },
    };

    assert.equal(extractSingleEntryForEdit({ entries }, '1')?.comment, 'UID 1 at key 2');
    assert.deepEqual(resolveEntryByUid(entries, '7'), {
        key: '7', entry: entries[7], ambiguous: false,
    });
    assert.equal(extractSingleEntryForEdit({ entries: { 1: { uid: 2 } } }, '1'), null,
        'a present but mismatched UID must not fall back to its key');

    const duplicate = { 1: { uid: 1, comment: 'first' }, 2: { uid: 1, comment: 'second' } };
    assert.deepEqual(resolveEntryByUid(duplicate, '1'), { key: null, entry: null, ambiguous: true });
    assert.equal(extractSingleEntryForEdit({ entries: duplicate }, '1'), null,
        'a read cannot claim a unique row when explicit UIDs are duplicated');
});

test('worldbook patch and delete target explicit UID matches and refuse duplicate UID writes', async () => {
    const previousFetch = globalThis.fetch;
    const previousST = globalThis.SillyTavern;
    let worldbook = { entries: {
        1: { uid: 2, comment: 'UID 2', content: 'body 2' },
        2: { uid: 1, comment: 'UID 1', content: 'body 1' },
    } };
    const writes = [];
    globalThis.SillyTavern = {
        getContext: () => ({ extensionSettings: { worldbook_organizer: {} }, getRequestHeaders: () => ({}) }),
    };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url) === '/api/worldinfo/get') {
            return { ok: true, json: async () => structuredClone(worldbook) };
        }
        if (String(url) === '/api/worldinfo/edit') {
            const request = JSON.parse(init.body);
            writes.push(request);
            worldbook = request.data;
            return { ok: true, json: async () => ({}) };
        }
        return { ok: false, status: 404 };
    };

    try {
        const host = await import('../src/host.js');
        const fetched = await host.fetchSingleWorldbookEntry('UIDBook', '1');
        assert.equal(fetched.entry?.comment, 'UID 1');

        const saved = await host.saveWorldbookEntryPatch('UIDBook', '1', { comment: 'UID 1 edited' });
        assert.equal(saved.ok, true);
        assert.equal(worldbook.entries['1'].comment, 'UID 2', 'same-key row with a different UID stays intact');
        assert.equal(worldbook.entries['2'].comment, 'UID 1 edited', 'the explicit UID row is changed');

        const deleted = await host.deleteWorldbookEntryDirect('UIDBook', '1');
        assert.equal(deleted.ok, true);
        assert.equal(Object.hasOwn(worldbook.entries, '2'), false);
        assert.equal(worldbook.entries['1'].uid, 2);
        assert.equal(writes.length, 2);

        worldbook = { entries: {
            1: { uid: 1, comment: 'duplicate one' },
            2: { uid: 1, comment: 'duplicate two' },
        } };
        const beforeAmbiguousWrites = writes.length;
        const duplicateSave = await host.saveWorldbookEntryPatch('DuplicateUIDBook', '1', { comment: 'unsafe' });
        const duplicateDelete = await host.deleteWorldbookEntryDirect('DuplicateUIDBook', '1');
        assert.equal(duplicateSave.ok, false);
        assert.match(duplicateSave.error, /UID 重复/);
        assert.equal(duplicateDelete.ok, false);
        assert.match(duplicateDelete.error, /UID 重复/);
        assert.equal(writes.length, beforeAmbiguousWrites, 'ambiguous targets issue no whole-book writes');
    } finally {
        if (previousFetch === undefined) delete globalThis.fetch; else globalThis.fetch = previousFetch;
        if (previousST === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = previousST;
    }
});

test('failed fresh reads block whole-book writes while ordinary reads keep the cached fallback', async () => {
    const previousFetch = globalThis.fetch;
    const previousST = globalThis.SillyTavern;
    let staleLoaderReads = 0;
    let writes = 0;
    const stalePayload = { entries: {
        1: { uid: 1, comment: 'cached stale row', key: ['old'], content: 'old body', disable: false },
    } };
    globalThis.SillyTavern = {
        getContext: () => ({
            extensionSettings: { worldbook_entry_groups: { books: { FreshBook: { groups: [], assignments: {} } } } },
            getRequestHeaders: () => ({}),
            loadWorldInfo: async () => {
                staleLoaderReads += 1;
                return structuredClone(stalePayload);
            },
        }),
    };
    globalThis.fetch = async (url) => {
        if (String(url) === '/api/worldinfo/get') return { ok: false, status: 503 };
        if (String(url) === '/api/worldinfo/edit') {
            writes += 1;
            return { ok: true, json: async () => ({}) };
        }
        return { ok: false, status: 404 };
    };

    try {
        const host = await import('../src/entry-groups/host.js');
        const toggle = await host.applyWorldbookTogglePlan('FreshBook', new Map([['1', true]]));
        const save = await host.saveWorldbookEntryEdit('FreshBook', '1', { content: 'new body' });
        assert.equal(toggle.ok, false);
        assert.equal(save.ok, false);
        assert.match(toggle.error, /无法读取/);
        assert.match(save.error, /无法读取/);
        assert.equal(staleLoaderReads, 0, 'a write never substitutes a cached host payload after HTTP 503');
        assert.equal(writes, 0, 'a failed fresh read issues no whole-book write');

        const read = await host.loadWorldbookSummariesUncached('FreshBook');
        assert.equal(read.ok, true, 'read-only summary fetch may use the legacy host loader');
        assert.equal(read.summaries[0].title, 'cached stale row');
        assert.equal(staleLoaderReads, 1);
    } finally {
        if (previousFetch === undefined) delete globalThis.fetch; else globalThis.fetch = previousFetch;
        if (previousST === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = previousST;
    }
});

test('entry-group fresh writes reject duplicate target UIDs and allow unrelated targets', async () => {
    const previousFetch = globalThis.fetch;
    const previousST = globalThis.SillyTavern;
    let worldbook = { entries: {
        a: { uid: 7, comment: 'A', content: 'A body', disable: false },
        b: { uid: 7, comment: 'B', content: 'B body', disable: false },
        c: { uid: 8, comment: 'C', content: 'C body', disable: false },
    } };
    const edits = [];
    globalThis.SillyTavern = {
        getContext: () => ({
            extensionSettings: { worldbook_entry_groups: { books: {} } },
            getRequestHeaders: () => ({}),
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url) === '/api/worldinfo/get') {
            return { ok: true, json: async () => structuredClone(worldbook) };
        }
        if (String(url) === '/api/worldinfo/edit') {
            const request = JSON.parse(init.body);
            edits.push(request);
            worldbook = structuredClone(request.data);
            return { ok: true, json: async () => ({}) };
        }
        return { ok: false, status: 404 };
    };

    try {
        const host = await import('../src/entry-groups/host.js');
        const duplicateEdit = await host.saveWorldbookEntryEdit('DuplicateTargetBook', '7', { content: 'EDIT' });
        assert.equal(duplicateEdit.ok, false);
        assert.match(duplicateEdit.error, /UID 重复/);

        const duplicateToggle = await host.applyWorldbookTogglePlan('DuplicateTargetBook', new Map([['7', true]]));
        assert.equal(duplicateToggle.ok, false);
        assert.match(duplicateToggle.error, /UID 重复/);
        assert.equal(edits.length, 0, 'ambiguous edit and toggle targets issue no POST edit');
        assert.equal(worldbook.entries.a.content, 'A body');
        assert.equal(worldbook.entries.b.content, 'B body');
        assert.equal(worldbook.entries.a.disable, false);
        assert.equal(worldbook.entries.b.disable, false);

        const unrelatedToggle = await host.applyWorldbookTogglePlan('DuplicateTargetBook', new Map([['8', true]]));
        assert.equal(unrelatedToggle.ok, true);
        assert.equal(unrelatedToggle.changedCount, 1);
        assert.equal(edits.length, 1, 'an unrelated unique toggle still writes');
        assert.equal(worldbook.entries.a.disable, false);
        assert.equal(worldbook.entries.b.disable, false);
        assert.equal(worldbook.entries.c.disable, true);

        const unrelatedEdit = await host.saveWorldbookEntryEdit('DuplicateTargetBook', '8', { content: 'C edited' });
        assert.equal(unrelatedEdit.ok, true);
        assert.equal(edits.length, 2, 'an unrelated unique edit still writes');
        assert.equal(worldbook.entries.a.content, 'A body');
        assert.equal(worldbook.entries.b.content, 'B body');
        assert.equal(worldbook.entries.c.content, 'C edited');
    } finally {
        if (previousFetch === undefined) delete globalThis.fetch; else globalThis.fetch = previousFetch;
        if (previousST === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = previousST;
    }
});

test('upserting an existing favorite refreshes its complete entry snapshot and preserves its group', () => {
    const settings = { favoriteEntries: [], favoriteEntryGroups: [{ id: 'g1', name: '设定' }] };
    const first = upsertFavoriteEntrySnapshot(settings, {
        sourceName: 'SnapshotBook',
        groupId: 'g1',
        entry: {
            uid: '1', title: '初始', content: '旧正文', disable: false, constant: false,
            keys: ['旧主词'], secondaryKeys: ['旧次词'], position: 1, depth: 3, order: 10, role: 'system',
        },
    });
    const updated = upsertFavoriteEntrySnapshot(settings, {
        sourceName: 'SnapshotBook',
        entry: {
            uid: '1', title: '更新', content: '新正文', disable: true, constant: true,
            keys: ['新主词'], secondaryKeys: ['新次词'], position: 4, depth: 7, order: 22, role: 'assistant',
        },
    });

    assert.equal(updated.created, false);
    assert.equal(updated.favorite.id, first.favorite.id);
    assert.equal(updated.favorite.groupId, 'g1');
    assert.equal(updated.favorite.title, '更新');
    assert.equal(updated.favorite.content, '新正文');
    assert.equal(updated.favorite.disabled, true);
    assert.equal(updated.favorite.constant, true);
    assert.deepEqual(updated.favorite.keys, ['新主词']);
    assert.deepEqual(updated.favorite.secondaryKeys, ['新次词']);
    assert.equal(updated.favorite.position, 4);
    assert.equal(updated.favorite.depth, 7);
    assert.equal(updated.favorite.order, 22);
    assert.equal(updated.favorite.role, 'assistant');
});

test('accordion save keeps edits typed during the request dirty and preserves unchanged regex keywords', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const previousFetch = globalThis.fetch;
    const previousST = globalThis.SillyTavern;
    const previousSetTimeout = globalThis.setTimeout;
    let releaseWrite;
    let savedRequest = null;
    const worldbook = { entries: {
        1: {
            uid: 1, comment: 'Regex entry', key: ['/a{1,2}/'], keysecondary: ['辅助词'],
            content: '原正文', disable: false, constant: false, position: 0, depth: 4, order: 10,
        },
    } };
    globalThis.SillyTavern = {
        getContext: () => ({ extensionSettings: { worldbook_organizer: {} }, saveSettingsDebounced() {} }),
    };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url) === '/api/worldinfo/get') {
            return { ok: true, json: async () => structuredClone(worldbook) };
        }
        if (String(url) === '/api/worldinfo/edit') {
            savedRequest = JSON.parse(init.body);
            return new Promise((resolve) => {
                releaseWrite = () => {
                    Object.assign(worldbook, savedRequest.data);
                    resolve({ ok: true, json: async () => ({}) });
                };
            });
        }
        return { ok: false, status: 404 };
    };

    let controller;
    try {
        const { mountEntryAccordion } = await import('../src/entry-accordion.js');
        const hostEl = dom.doc.createElement('div');
        dom.doc.body.appendChild(hostEl);
        controller = mountEntryAccordion(hostEl, { worldName: 'RegexBook' });
        await controller.ready;
        await controller.expandEntry('1');

        const saveButton = hostEl.querySelector('[data-acc-save]');
        const contentArea = hostEl.querySelector('[data-acc-field="content"]');
        const primaryKeys = hostEl.querySelector('[data-acc-field="key"]');
        contentArea.value = '提交时正文';
        contentArea.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        saveButton.click();
        for (let i = 0; i < 30 && !releaseWrite; i += 1) await new Promise((resolve) => previousSetTimeout(resolve, 0));
        assert.equal(typeof releaseWrite, 'function', 'save reaches the delayed write request');
        assert.equal(primaryKeys.value, '/a{1,2}/');

        contentArea.value = '请求中继续输入的正文';
        contentArea.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        releaseWrite();
        for (let i = 0; i < 30 && saveButton.disabled; i += 1) await new Promise((resolve) => previousSetTimeout(resolve, 0));

        assert.equal(savedRequest.data.entries['1'].content, '提交时正文');
        assert.deepEqual(savedRequest.data.entries['1'].key, ['/a{1,2}/'], 'unchanged regex keyword remains one exact keyword');
        assert.deepEqual(savedRequest.data.entries['1'].keysecondary, ['辅助词']);
        assert.equal(contentArea.value, '请求中继续输入的正文');
        assert.equal(hostEl.querySelector('[data-acc-status]').textContent, '有新修改未保存',
            'the status does not announce fully saved while newer input remains');
        assert.equal(saveButton.classList.contains('is-dirty'), true,
            'the submitted snapshot becomes baseline, leaving edits typed during the request unsaved');
        controller.destroy();
    } finally {
        controller?.destroy?.();
        if (previousSetTimeout === undefined) delete globalThis.setTimeout; else globalThis.setTimeout = previousSetTimeout;
        if (previousFetch === undefined) delete globalThis.fetch; else globalThis.fetch = previousFetch;
        if (previousST === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = previousST;
        dom.restore();
    }
});

test('star fetch failure does not create an empty favorite and a successful retry keeps secondary keywords', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const previousFetch = globalThis.fetch;
    const previousST = globalThis.SillyTavern;
    let failSingleRead = true;
    const worldbook = { entries: {
        3: {
            uid: 3, comment: 'Favorite entry', key: ['主词'], keysecondary: ['次词'],
            content: '完整正文', disable: false, constant: true, position: 2, depth: 5, order: 11,
        },
    } };
    const extensionSettings = { worldbook_organizer: {} };
    globalThis.SillyTavern = {
        getContext: () => ({ extensionSettings, saveSettingsDebounced() {} }),
    };
    let controller;
    try {
        const { mountEntryAccordion } = await import('../src/entry-accordion.js');
        const hostEl = dom.doc.createElement('div');
        dom.doc.body.appendChild(hostEl);
        // Initial list read succeeds, and only the on-demand full-body read is allowed to fail.
        let listRead = true;
        globalThis.fetch = async (url) => {
            if (String(url) === '/api/worldinfo/get') {
                if (listRead) {
                    listRead = false;
                    return { ok: true, json: async () => structuredClone(worldbook) };
                }
                if (failSingleRead) return { ok: false, status: 503 };
                return { ok: true, json: async () => structuredClone(worldbook) };
            }
            return { ok: true, json: async () => ({}) };
        };
        controller = mountEntryAccordion(hostEl, { worldName: 'FavoriteBook' });
        await controller.ready;
        const star = hostEl.querySelector('[data-acc-star="3"]');
        star.click();
        await new Promise((resolve) => setTimeout(resolve, 10));
        const { getSettings } = await import('../src/host.js');
        const settings = getSettings();
        assert.equal(settings.favoriteEntries.length, 0, 'failed full-body reads do not create blank favorites');
        failSingleRead = false;
        star.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(settings.favoriteEntries.length, 1);
        assert.equal(settings.favoriteEntries[0].content, '完整正文');
        assert.deepEqual(settings.favoriteEntries[0].keys, ['主词']);
        assert.deepEqual(settings.favoriteEntries[0].secondaryKeys, ['次词']);

    } finally {
        controller?.destroy?.();
        if (previousFetch === undefined) delete globalThis.fetch; else globalThis.fetch = previousFetch;
        if (previousST === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = previousST;
        dom.restore();
    }
});

test('external delete refresh disconnects an expanded textarea observer before removing its row', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const previousFetch = globalThis.fetch;
    const previousST = globalThis.SillyTavern;
    const previousResizeObserver = globalThis.ResizeObserver;
    let worldbook = { entries: {
        5: { uid: 5, comment: 'Removable row', key: [], keysecondary: [], content: 'body', disable: false },
    } };
    let observedTextarea = null;
    let disconnectedWhileConnected = false;
    globalThis.ResizeObserver = class {
        observe(target) { observedTextarea = target; }
        disconnect() { disconnectedWhileConnected = Boolean(observedTextarea?.isConnected); }
    };
    globalThis.SillyTavern = {
        getContext: () => ({ extensionSettings: { worldbook_organizer: {} } }),
    };
    globalThis.fetch = async (url) => {
        if (String(url) === '/api/worldinfo/get') return { ok: true, json: async () => structuredClone(worldbook) };
        return { ok: true, json: async () => ({}) };
    };

    let controller;
    try {
        const { mountEntryAccordion } = await import('../src/entry-accordion.js');
        const hostEl = dom.doc.createElement('div');
        dom.doc.body.appendChild(hostEl);
        controller = mountEntryAccordion(hostEl, { worldName: 'ExternalDeleteBook' });
        await controller.ready;
        await controller.expandEntry('5');
        assert.ok(observedTextarea?.isConnected, 'expanded editor owns a connected textarea observer target');

        worldbook = { entries: {} };
        await controller.refresh();

        assert.equal(disconnectedWhileConnected, true,
            'refresh disposes the textarea observer before removing the externally deleted row');
        assert.equal(hostEl.querySelector('[data-acc-uid="5"]'), null);
    } finally {
        controller?.destroy?.();
        if (previousResizeObserver === undefined) delete globalThis.ResizeObserver; else globalThis.ResizeObserver = previousResizeObserver;
        if (previousFetch === undefined) delete globalThis.fetch; else globalThis.fetch = previousFetch;
        if (previousST === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = previousST;
        dom.restore();
    }
});

test('manager search-option redraw asks before discarding an expanded dirty editor', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const panelWindow = await import('../src/panel-window.js');
    const managerActions = await import('../src/panel-manager-actions.js');
    const searchView = await import('../src/panel-search-view.js');
    const previousCallbacks = panelWindow._callbacks;
    const previousManagerActions = {
        openManagerModal: managerActions.openManagerModal,
        syncEmbeddedPanelIndicators: managerActions.syncEmbeddedPanelIndicators,
        renderManagerGroupsListOnly: managerActions.renderManagerGroupsListOnly,
        closeManagerModal: managerActions.closeManagerModal,
        confirmAndDeleteWorldbooks: managerActions.confirmAndDeleteWorldbooks,
        setPreviewCache: managerActions.setPreviewCache,
        _activePreviewControllers: managerActions._activePreviewControllers,
        getManagerSearchQuery: managerActions.getManagerSearchQuery,
    };
    const settings = { mgrSearchInBookName: true, mgrSearchInCharName: true };
    let renderCalls = 0;
    let mutationCalls = 0;
    let destroyCalls = 0;
    const controllers = new Map([['SameBook', {
        hasDirtyEditors: () => true,
        destroy: () => { destroyCalls += 1; },
    }]]);
    managerActions.bindManagerActions({
        ...previousManagerActions,
        renderManagerGroupsListOnly: () => { renderCalls += 1; },
        _activePreviewControllers: controllers,
    });
    panelWindow.bindPanelCallbacks({
        getState: () => ({ settings }),
        onMutation: () => { mutationCalls += 1; },
        onRescan: async () => {},
    });

    try {
        const anchor = dom.doc.createElement('button');
        anchor._rect = { left: 300, right: 330, top: 40, bottom: 70, width: 30, height: 30 };
        dom.doc.body.appendChild(anchor);
        searchView.openManagerSearchOptionsPopover(anchor);
        const checkbox = dom.doc.querySelector('#wbo-search-opts-backdrop input[data-so-key="mgrSearchInBookName"]');
        checkbox.checked = false;
        checkbox.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));

        const confirm = dom.doc.querySelector('.wbo-confirm-modal');
        assert.ok(confirm, 'changing search settings while a preview is dirty opens the discard confirmation');
        assert.equal(settings.mgrSearchInBookName, true, 'settings stay unchanged until confirmation');
        confirm.querySelector('[data-wbo-confirm-cancel]').click();
        await new Promise((resolve) => setTimeout(resolve, 0));

        assert.equal(checkbox.checked, true, 'cancel restores the search option checkbox');
        assert.equal(settings.mgrSearchInBookName, true);
        assert.equal(renderCalls, 0, 'cancel does not redraw and destroy the preview');
        assert.equal(mutationCalls, 0, 'cancel does not save the rejected option change');
        assert.equal(destroyCalls, 0, 'the dirty preview remains mounted');
    } finally {
        dom.doc.getElementById('wbo-search-opts-backdrop')?.remove();
        panelWindow.bindPanelCallbacks(previousCallbacks);
        managerActions.bindManagerActions(previousManagerActions);
        dom.restore();
    }
});
