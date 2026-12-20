import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { discoverPresetPromptGroups } from '../src/core/stitch.js';
import {
    applyDraftReorderPresetGroups,
    getStitchSessionStore,
    resetStitchSessionStore,
} from '../src/stitch-draft.js';
import {
    captureStitchProjectSnapshot,
    createStitchProjectStore,
    deleteStitchProject,
    listStitchProjects,
    planStitchProjectRestore,
} from '../src/stitch-projects.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';

function createMockIndexedDb() {
    const stores = new Map();
    const getStoreMap = (name) => {
        if (!stores.has(name)) stores.set(name, new Map());
        return stores.get(name);
    };
    const makeRequest = (executor) => {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
            try {
                req.result = executor();
                req.onsuccess?.({ target: req });
            } catch (err) {
                req.error = err;
                req.onerror?.({ target: req });
            }
        });
        return req;
    };
    return {
        _stores: stores,
        open() {
            const openReq = {
                result: null,
                error: null,
                onupgradeneeded: null,
                onsuccess: null,
                onerror: null,
                onblocked: null,
            };
            const db = {
                objectStoreNames: { contains: (name) => stores.has(name) },
                createObjectStore(name) {
                    getStoreMap(name);
                    return {};
                },
                close() {},
                transaction(names, mode = 'readonly') {
                    const list = Array.isArray(names) ? names : [names];
                    const tx = { mode, oncomplete: null, onerror: null, onabort: null, error: null };
                    let pending = 0;
                    const finishOne = () => {
                        pending -= 1;
                        if (pending === 0) queueMicrotask(() => tx.oncomplete?.({ target: tx }));
                    };
                    const wrap = (executor) => {
                        pending += 1;
                        const req = makeRequest(() => executor());
                        const origSuccess = Object.getOwnPropertyDescriptor(req, 'onsuccess');
                        void origSuccess;
                        queueMicrotask(() => {
                            if (!req.error) finishOne();
                        });
                        return req;
                    };
                    return {
                        get mode() { return tx.mode; },
                        set oncomplete(fn) { tx.oncomplete = fn; },
                        get oncomplete() { return tx.oncomplete; },
                        set onerror(fn) { tx.onerror = fn; },
                        get onerror() { return tx.onerror; },
                        set onabort(fn) { tx.onabort = fn; },
                        get onabort() { return tx.onabort; },
                        objectStore(storeName) {
                            const map = getStoreMap(list.includes(storeName) ? storeName : list[0]);
                            return {
                                getAll: () => wrap(() => [...map.values()].map((v) => structuredClone(v))),
                                get: (key) => wrap(() => (map.has(key) ? structuredClone(map.get(key)) : undefined)),
                                put: (val) => wrap(() => {
                                    map.set(val.id, structuredClone(val));
                                    return val.id;
                                }),
                                delete: (key) => wrap(() => {
                                    map.delete(key);
                                    return undefined;
                                }),
                            };
                        },
                    };
                },
            };
            queueMicrotask(() => {
                openReq.result = db;
                openReq.onupgradeneeded?.({ target: openReq });
                openReq.onsuccess?.({ target: openReq });
            });
            return openReq;
        },
    };
}

function createMockLocalStorage() {
    const data = new Map();
    return {
        getItem: (k) => (data.has(k) ? data.get(k) : null),
        setItem: (k, v) => { data.set(k, String(v)); },
        removeItem: (k) => { data.delete(k); },
        clear: () => { data.clear(); },
    };
}

test('discoverPresetPromptGroups aligns third-party groups by prompt_order and preserves stitchLayout order', () => {
    const presetOld = {
        prompts: [
            { identifier: 'p1', name: '开篇', content: 'A', enabled: true },
            { identifier: 'p2', name: '文风', content: 'B', enabled: true },
            { identifier: 'p3', name: '尾注', content: 'C', enabled: true },
        ],
        prompt_order: [
            {
                character_id: 100001,
                order: ['p1', 'p2', 'p3'].map((id) => ({ identifier: id, enabled: true })),
            },
        ],
        extensions: {
            third_party_groups: {
                presetPromptGroups: {
                    // Metadata list is scrambled relative to prompt_order, plus two empty groups
                    groups: [
                        { id: 'empty_first', name: '空组甲', enabled: true },
                        { id: 'grp_tail', name: '尾注组', enabled: true },
                        { id: 'grp_mid', name: '文风组', enabled: true },
                        { id: 'empty_second', name: '空组乙', enabled: true },
                        { id: 'grp_head', name: '开篇组', enabled: true },
                    ],
                    prompts: {
                        p1: { groupId: 'grp_head' },
                        p2: { groupId: 'grp_mid' },
                        p3: { groupId: 'grp_tail' },
                    },
                },
            },
        },
    };

    const presetNew = {
        ...structuredClone(presetOld),
        extensions: {
            third_party_groups: {
                presetPromptGroups: {
                    groups: [
                        { id: 'grp_head', name: '开篇组', enabled: true },
                        { id: 'grp_mid', name: '文风组', enabled: true },
                        { id: 'grp_tail', name: '尾注组', enabled: true },
                        { id: 'empty_first', name: '空组甲', enabled: true },
                        { id: 'empty_second', name: '空组乙', enabled: true },
                    ],
                    prompts: {
                        p1: { groupId: 'grp_head' },
                        p2: { groupId: 'grp_mid' },
                        p3: { groupId: 'grp_tail' },
                    },
                },
            },
        },
    };

    const oldGroups = discoverPresetPromptGroups('0.1.9', presetOld);
    const newGroups = discoverPresetPromptGroups('0.2.2', presetNew);
    assert.deepEqual(
        oldGroups.groups.map((g) => g.name),
        ['开篇组', '文风组', '尾注组', '空组甲', '空组乙'],
    );
    assert.deepEqual(
        oldGroups.groups.map((g) => g.name),
        newGroups.groups.map((g) => g.name),
    );

    // Plugin-saved layout with stitchLayout: true preserves user's custom drag order
    const userCustomPreset = {
        prompts: presetOld.prompts,
        prompt_order: presetOld.prompt_order,
        extensions: {
            worldbook_organizer: {
                presetPromptGroups: {
                    stitchLayout: true,
                    groups: [
                        { id: 'grp_tail', name: '尾注组', enabled: true },
                        { id: 'grp_head', name: '开篇组', enabled: true },
                        { id: 'grp_mid', name: '文风组', enabled: true },
                    ],
                    assignments: { p1: 'grp_head', p2: 'grp_mid', p3: 'grp_tail' },
                },
            },
        },
    };
    const customDiscovered = discoverPresetPromptGroups('Custom', userCustomPreset);
    assert.deepEqual(
        customDiscovered.groups.map((g) => g.id),
        ['grp_tail', 'grp_head', 'grp_mid'],
    );

    // Reordering own layout via applyDraftReorderPresetGroups marks stitchLayout = true
    const reorderedOwn = applyDraftReorderPresetGroups(userCustomPreset, ['grp_mid', 'grp_tail', 'grp_head']);
    assert.equal(reorderedOwn.ok, true);
    assert.equal(reorderedOwn.nextPayload.extensions.worldbook_organizer.presetPromptGroups.stitchLayout, true);
    assert.deepEqual(
        reorderedOwn.nextPayload.extensions.worldbook_organizer.presetPromptGroups.groups.map((g) => g.id),
        ['grp_mid', 'grp_tail', 'grp_head'],
    );
});

test('createStitchProjectStore supports CRUD across IndexedDB, localStorage, and memory backends without touching extensionSettings', async () => {
    const extSettingsSnapshot = JSON.stringify({ groups: [{ id: 'g1', name: 'Keep' }] });
    const mockIdb = createMockIndexedDb();
    const idbStore = createStitchProjectStore({ indexedDB: mockIdb, localStorage: null });

    const created1 = await idbStore.save({
        name: '双版本缝合',
        leftKind: 'preset',
        leftTarget: '0.1.9',
        rightKind: 'preset',
        rightTarget: '0.2.2',
        drafts: [{ kind: 'preset', name: '0.2.2', basePayload: { prompts: [] }, draftPayload: { prompts: [{ identifier: 'a' }] }, dirty: true }],
    });
    assert.equal(created1.ok, true);
    assert.equal(created1.backend, 'indexedDB');

    await new Promise((r) => setTimeout(r, 5));
    const created2 = await idbStore.save({
        name: '剧情书整理',
        leftKind: 'worldbook',
        leftTarget: '旧书',
        rightKind: 'worldbook',
        rightTarget: '新书',
    });
    assert.equal(created2.ok, true);

    const listed = await idbStore.list();
    assert.equal(listed.length, 2);
    assert.equal(listed[0].id, created2.project.id);
    assert.equal(listed[1].id, created1.project.id);

    const overwritten = await idbStore.save(
        { name: '双版本缝合-v2', leftKind: 'preset', leftTarget: '0.1.9', rightKind: 'preset', rightTarget: '0.2.2' },
        { overwriteId: created1.project.id },
    );
    assert.equal(overwritten.ok, true);
    assert.equal(overwritten.project.id, created1.project.id);
    assert.equal(overwritten.project.createdAt, created1.project.createdAt);
    assert.equal((await idbStore.get(created1.project.id))?.name, '双版本缝合-v2');

    const renamed = await idbStore.rename(created2.project.id, '剧情书整理（完成）');
    assert.equal(renamed.ok, true);
    assert.equal((await idbStore.get(created2.project.id))?.name, '剧情书整理（完成）');

    const deleted = await idbStore.remove(created1.project.id);
    assert.equal(deleted.ok, true);
    assert.equal((await idbStore.list()).length, 1);
    assert.equal(JSON.stringify({ groups: [{ id: 'g1', name: 'Keep' }] }), extSettingsSnapshot);

    // localStorage fallback when IndexedDB is unavailable
    const mockLs = createMockLocalStorage();
    const lsStore = createStitchProjectStore({ indexedDB: null, localStorage: mockLs });
    const lsSaved = await lsStore.save({ name: 'LS项目', leftKind: 'worldbook', leftTarget: 'A', rightKind: 'worldbook', rightTarget: 'B' });
    assert.equal(lsSaved.ok, true);
    assert.equal(lsSaved.backend, 'localStorage');
    assert.equal((await lsStore.list()).length, 1);
    await lsStore.rename(lsSaved.project.id, 'LS项目改');
    assert.equal((await lsStore.get(lsSaved.project.id))?.name, 'LS项目改');
    await lsStore.remove(lsSaved.project.id);
    assert.equal((await lsStore.list()).length, 0);

    // Pure memory fallback when neither IndexedDB nor localStorage is available
    const memStore = createStitchProjectStore({ indexedDB: null, localStorage: null });
    const memSaved = await memStore.save({ name: '内存项目', leftKind: 'favorites', leftTarget: '__all__' });
    assert.equal(memSaved.ok, true);
    assert.equal(memSaved.backend, 'memory');
    assert.equal(memSaved.storageFallback, true);
    assert.match(memSaved.persistenceWarning, /内存/);
    assert.equal((await memStore.list()).length, 1);
    await memStore.remove(memSaved.project.id);
    assert.equal((await memStore.list()).length, 0);

    const quotaStore = createStitchProjectStore({
        indexedDB: null,
        localStorage: {
            getItem: () => null,
            setItem: () => { throw new Error('QuotaExceededError'); },
        },
    });
    const quotaSaved = await quotaStore.save({ name: '空间不足项目' });
    assert.equal(quotaSaved.ok, true);
    assert.equal(quotaSaved.backend, 'memory');
    assert.equal(quotaSaved.storageFallback, true);
    assert.match(quotaSaved.persistenceWarning, /内存/);
    assert.equal((await quotaStore.list()).length, 1, 'failed localStorage writes remain readable from memoryMap');
    const quotaRenamed = await quotaStore.rename(quotaSaved.project.id, '空间不足项目已改名');
    assert.equal(quotaRenamed.storageFallback, true);
    assert.equal((await quotaStore.get(quotaSaved.project.id))?.name, '空间不足项目已改名');
    const stitchPanelSource = readFileSync(new URL('../src/panel-stitch.js', import.meta.url), 'utf8');
    assert.match(stitchPanelSource, /if \(saved\.storageFallback\) notifyProjectStorageFallback\(saved\)/);
    assert.match(stitchPanelSource, /浏览器存储空间不足，缝合项目仅保存在当前页面内存中/);
    assert.match(stitchPanelSource, /session\.activeProjectDirty = Boolean\(saved\.storageFallback\)/);
});

test('captureStitchProjectSnapshot and planStitchProjectRestore restore full workspace and handle missing host targets gracefully', () => {
    resetStitchSessionStore();
    const session = getStitchSessionStore();
    session.duplicateChoice = 'overwrite';
    session.undoStack.push({ targetKey: 'worldbook::DraftBook', targetKind: 'worldbook', targetName: 'DraftBook', label: '修改' });
    session.drafts.set('worldbook::DraftBook', {
        kind: 'worldbook',
        name: 'DraftBook',
        basePayload: { entries: { 1: { uid: 1, comment: '原文', content: 'old' } } },
        draftPayload: { entries: { 1: { uid: 1, comment: '原文', content: 'edited' } } },
        dirty: true,
        pendingWbGroupAssigns: [['g1', ['1']]],
    });

    const state = {
        leftKind: 'worldbook',
        rightKind: 'worldbook',
        leftBrowseKind: 'worldbook',
        rightBrowseKind: 'worldbook',
        leftTarget: 'DraftBook',
        rightTarget: 'MissingWithoutDraft',
        leftStatusFilter: 'modified',
        rightStatusFilter: 'all',
        leftOnlyEnabled: true,
        rightOnlyEnabled: false,
        leftQuery: '关键词',
        rightQuery: '',
        leftCollapsedGroups: new Set(['g1']),
        rightCollapsedGroups: new Set(),
        leftScrollMem: new Map([['worldbook::DraftBook', 120]]),
        rightScrollMem: new Map(),
        splitRatio: 44,
        virtualTargets: new Map(),
    };

    const snap = captureStitchProjectSnapshot({ name: '恢复测试', state, session });
    assert.equal(snap.meta.dirtyDraftCount, 1);
    assert.equal(snap.workspace.splitRatio, 44);
    assert.deepEqual(snap.workspace.leftScrollMem, [['worldbook::DraftBook', 120]]);

    // Case 1: both books still exist in host
    const fullRestore = planStitchProjectRestore(snap, {
        availableWorldbooks: ['DraftBook', 'MissingWithoutDraft'],
        availablePresets: [],
    });
    assert.equal(fullRestore.ok, true);
    assert.equal(fullRestore.warnings.length, 0);
    assert.equal(fullRestore.workspace.leftTarget, 'DraftBook');
    assert.equal(fullRestore.workspace.rightTarget, 'MissingWithoutDraft');
    assert.equal(fullRestore.draftsMapEntries.length, 1);
    assert.equal(fullRestore.undoStack.length, 1);

    // Case 2: both books deleted from host -> DraftBook promoted to read-only snapshot, MissingWithoutDraft cleared
    const missingRestore = planStitchProjectRestore(snap, {
        availableWorldbooks: [],
        availablePresets: [],
    });
    assert.equal(missingRestore.ok, true);
    assert.equal(missingRestore.warnings.length, 2);
    assert.equal(missingRestore.warnings[0].action, 'preserved-snapshot');
    assert.equal(missingRestore.warnings[1].action, 'cleared-missing');
    assert.equal(missingRestore.workspace.leftTarget, 'DraftBook');
    assert.equal(missingRestore.workspace.rightTarget, '');
    const virtualMap = new Map(missingRestore.virtualTargetsEntries);
    assert.equal(virtualMap.get('worldbook::DraftBook')?.missingFromHost, true);
    assert.equal(virtualMap.get('worldbook::DraftBook')?.entries?.[0]?.content, 'edited');

    const undoStack = Array.from({ length: 7 }, (_, index) => ({ label: `撤回 ${index + 1}` }));
    const desktopSnapshot = captureStitchProjectSnapshot({ name: '桌面快照', state, session: { ...session, undoStack } });
    assert.deepEqual(desktopSnapshot.undoStack.map((item) => item.label), ['撤回 5', '撤回 6', '撤回 7']);
    const lowMemoryDescriptor = Object.getOwnPropertyDescriptor(globalThis, '__TAURITAVERN__');
    Object.defineProperty(globalThis, '__TAURITAVERN__', { configurable: true, writable: true, value: true });
    try {
        const mobileSnapshot = captureStitchProjectSnapshot({ name: '手机快照', state, session: { ...session, undoStack } });
        assert.deepEqual(mobileSnapshot.undoStack, [], 'low-memory mobile snapshots omit full undo payloads');
        assert.equal(mobileSnapshot.drafts.length, 1, 'low-memory snapshots still preserve draft data');
    } finally {
        if (lowMemoryDescriptor) Object.defineProperty(globalThis, '__TAURITAVERN__', lowMemoryDescriptor);
        else delete globalThis.__TAURITAVERN__;
    }
    resetStitchSessionStore();
});

test('Stitch Workbench top chrome manages saving, overwriting, renaming, loading, and deleting projects without touching host books', async () => {
    resetStitchSessionStore();
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 768 });
    const prevInputSelect = globalThis.HTMLInputElement?.prototype?.select;
    if (globalThis.HTMLInputElement?.prototype && typeof prevInputSelect !== 'function') {
        globalThis.HTMLInputElement.prototype.select = () => {};
    }
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    const prevFetch = globalThis.fetch;
    const prevST = globalThis.SillyTavern;

    const wbStore = {
        项目书A: {
            entries: {
                1: { uid: 1, comment: '条目甲', key: ['k1'], content: '甲正文', disable: false },
            },
        },
        项目书B: {
            entries: {
                2: { uid: 2, comment: '条目乙', key: ['k2'], content: '乙正文', disable: false },
            },
        },
    };
    const settings = normalizeSettings({});
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: ['项目书A', '项目书B'] }),
        onMutation: () => {},
        onRescan: async () => {},
    });
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['项目书A', '项目书B'],
            world_names: ['项目书A', '项目书B'],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
        }),
    };
    let hostWriteCount = 0;
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        if (u.includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => structuredClone(wbStore[body.name] || { entries: {} }) };
        }
        if (u.includes('/api/worldinfo/edit') || u.includes('/api/worldinfo/delete')) {
            hostWriteCount += 1;
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };

    const originalSnapshotJson = JSON.stringify(wbStore);
    const createdProjectIds = [];
    let handle = null;
    try {
        handle = openWorldbookStitchModal({ stack: true, leftBook: '项目书A', rightBook: '项目书B' });
        await new Promise((r) => setTimeout(r, 40));

        const openToolsMenu = () => {
            const toggle = handle.modal.querySelector('[data-stitch-tools-toggle]');
            assert.ok(toggle, 'top chrome renders 工具 toggle');
            if (!dom.doc.querySelector('[data-stitch-tools-menu]')) toggle.click();
            const menu = dom.doc.querySelector('[data-stitch-tools-menu]');
            assert.ok(menu, 'clicking 工具 toggle mounts tools menu');
            return { toggle, menu };
        };

        // 1. Open project dialog via 工具 menu and verify spellcheck="false"
        openToolsMenu().menu.querySelector('[data-stitch-projects-open]').click();
        await new Promise((r) => setTimeout(r, 20));
        const projModal = dom.doc.querySelector('.wbo-stitch-projects-modal');
        assert.ok(projModal, 'clicking 项目 opens the project manager modal');
        const nameInput = projModal.querySelector('[data-proj-name-input]');
        assert.equal(nameInput.getAttribute('spellcheck'), 'false');

        // 2. Save current project
        nameInput.value = '工作流快照一';
        nameInput.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        projModal.querySelector('[data-proj-save-new]').click();
        await new Promise((r) => setTimeout(r, 30));

        let savedList = await listStitchProjects();
        assert.equal(savedList.length, 1);
        const projId = savedList[0].id;
        createdProjectIds.push(projId);
        openToolsMenu();
        assert.match(dom.doc.querySelector('[data-stitch-tools-menu] [data-stitch-projects-open]').textContent, /工作流快照一/);

        // Close project modal, make an in-memory draft mutation on left entry -> dirty dot appears on 工具 toggle and 项目 menu item
        projModal.querySelector('.wbo-modal-close')?.click();
        await new Promise((r) => setTimeout(r, 15));
        handle.modal.querySelector('[data-stitch-row="left"][data-entry-uid="1"] [data-row-copy="left"]').click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 2);
        assert.ok(handle.modal.querySelector('[data-stitch-tools-toggle] .wbo-stitch-chrome-dot.is-proj-dirty'));

        // 3. Reopen project dialog, overwrite current project, rename it, then discard/clear and load it back
        const { menu: tools2 } = openToolsMenu();
        assert.ok(tools2.querySelector('[data-stitch-projects-open] .wbo-stitch-chrome-dot.is-proj-dirty'));
        tools2.querySelector('[data-stitch-projects-open]').click();
        await new Promise((r) => setTimeout(r, 20));
        const projModal2 = dom.doc.querySelector('.wbo-stitch-projects-modal');
        projModal2.querySelector('[data-proj-save-overwrite]').click();
        await new Promise((r) => setTimeout(r, 30));
        assert.ok(
            handle.modal.querySelector('[data-stitch-tools-toggle] .wbo-stitch-chrome-dot.is-proj-dirty'),
            'memory-only project saves must retain the dirty indicator because they will be lost when the page closes',
        );

        projModal2.querySelector(`[data-proj-rename="${projId}"]`).click();
        await new Promise((r) => setTimeout(r, 15));
        const promptInput = dom.doc.querySelector('#wbo-inline-prompt-input');
        assert.ok(promptInput);
        promptInput.value = '工作流快照二';
        dom.doc.querySelector('#wbo-inline-prompt-ok').click();
        await new Promise((r) => setTimeout(r, 30));
        savedList = await listStitchProjects();
        assert.equal(savedList[0].name, '工作流快照二');

        // Delete the copied row so loading the project proves it restores draft entries
        projModal2.querySelector('.wbo-modal-close')?.click();
        await new Promise((r) => setTimeout(r, 15));
        const rowsAfterCopy = handle.modal.querySelectorAll('[data-stitch-row="left"]');
        const copiedUid = rowsAfterCopy[1].getAttribute('data-entry-uid');
        handle.modal.querySelector(`[data-stitch-row="left"][data-entry-uid="${copiedUid}"] [data-row-delete="left"]`).click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 1);

        openToolsMenu().menu.querySelector('[data-stitch-projects-open]').click();
        await new Promise((r) => setTimeout(r, 20));
        const projModal3 = dom.doc.querySelector('.wbo-stitch-projects-modal');
        projModal3.querySelector(`[data-proj-load="${projId}"]`).click();
        await new Promise((r) => setTimeout(r, 15));
        dom.doc.querySelector('[data-wbo-confirm-ok]')?.click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 2, 'loading project restores draft copy');

        // 4. Delete project (with confirmation) and verify host store is completely untouched
        openToolsMenu().menu.querySelector('[data-stitch-projects-open]').click();
        await new Promise((r) => setTimeout(r, 20));
        const projModal4 = dom.doc.querySelector('.wbo-stitch-projects-modal');
        projModal4.querySelector(`[data-proj-delete="${projId}"]`).click();
        await new Promise((r) => setTimeout(r, 15));
        dom.doc.querySelector('[data-wbo-confirm-ok]')?.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal((await listStitchProjects()).length, 0);
        assert.equal(hostWriteCount, 0, 'project operations must never mutate host worldbooks');
        assert.equal(JSON.stringify(wbStore), originalSnapshotJson);
        const manifestVersion = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')).version;
        assert.match(manifestVersion, /^\d+\.\d+\.\d+$/);
    } finally {
        for (const id of createdProjectIds) {
            await deleteStitchProject(id).catch(() => {});
        }
        resetStitchSessionStore();
        handle?.close();
        if (globalThis.HTMLInputElement?.prototype) {
            if (prevInputSelect === undefined) delete globalThis.HTMLInputElement.prototype.select;
            else globalThis.HTMLInputElement.prototype.select = prevInputSelect;
        }
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});
