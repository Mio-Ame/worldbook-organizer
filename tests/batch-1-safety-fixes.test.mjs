import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';

test('Batch 1 Item 1: stitch JSON import preserves fileName after clearing file reference', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { resetStitchSessionStore } = await import('../src/stitch-draft.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    resetStitchSessionStore();

    const settings = normalizeSettings({ mainPanelFont: 'system' });
    const wb = {
        entries: {
            0: { uid: 0, comment: '基础条目', key: ['甲'], content: '内容甲', disable: false, order: 100, depth: 4 },
        },
    };
    const toasts = [];
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['基础书'],
            world_names: ['基础书'],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            oai_settings: {},
            chatCompletionSettings: {},
        }),
    };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, status: 200, json: async () => structuredClone(wb) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: ['基础书'] }),
        onMutation: () => {},
        onRescan: async () => {},
    });
    const origShowToast = pw.showToast;
    let handle;
    try {
        handle = openWorldbookStitchModal({
            stack: true,
            leftBook: '基础书',
            rightBook: '',
        });
        await new Promise((r) => setTimeout(r, 60));

        const createBtn = handle.modal.querySelector('[data-create-menu-toggle="left"]');
        assert.ok(createBtn, 'create menu button exists on left pane');
        createBtn.click();
        const importBtn = dom.doc.querySelector('[data-book-import="left"]');
        assert.ok(importBtn, '导入 JSON menu item opens in portal');
        importBtn.click();

        const fileInputs = [...dom.doc.querySelectorAll('input[type="file"]')];
        const fileInput = fileInputs.at(-1);
        assert.ok(fileInput, 'hidden file input is mounted on document.body');

        const mockJson = JSON.stringify({
            entries: {
                0: { uid: 0, comment: '导入的条目', key: ['导入'], content: '导入正文', disable: false },
            },
        });
        Object.defineProperty(fileInput, 'files', {
            configurable: true,
            value: [{
                name: '测试引入包_v2.1.json',
                async text() {
                    return mockJson;
                },
            }],
        });
        fileInput.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 60));

        const promptInput = dom.doc.querySelector('#wbo-inline-prompt-input');
        assert.ok(promptInput, 'inline name prompt opens without null file.name TypeError');
        assert.equal(promptInput.value, '测试引入包_v2.1');
        assert.equal(toasts.length, 0);

        dom.doc.querySelector('.wbo-prompt-modal .wbo-modal-close')?.click();
    } finally {
        void origShowToast;
        handle?.close();
        resetStitchSessionStore();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Batch 1 Item 2: stitch project store serializes fallback writes, reads lightweight summaries, and preserves memory clone isolation', async () => {
    const {
        captureStitchProjectSnapshot,
        createStitchProjectStore,
    } = await import('../src/stitch-projects.js');

    const storageMap = new Map();
    const mockStorage = {
        getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
        setItem: (key, val) => { storageMap.set(key, String(val)); },
        removeItem: (key) => { storageMap.delete(key); },
    };

    const lsStore = createStitchProjectStore({ indexedDB: null, localStorage: mockStorage });
    assert.equal(lsStore.getBackend(), 'localStorage');

    const makeSnapshot = (idx) => captureStitchProjectSnapshot({
        name: `并发项目_${idx}`,
        state: {
            leftKind: 'worldbook',
            leftTarget: `左书_${idx}`,
            rightKind: 'worldbook',
            rightTarget: `右书_${idx}`,
            virtualTargets: new Map([[
                `worldbook::临时_${idx}`,
                { kind: 'worldbook', name: `临时_${idx}`, rawPayload: { entries: {} } },
            ]]),
        },
        session: {
            drafts: new Map([[
                `worldbook::左书_${idx}`,
                {
                    kind: 'worldbook',
                    name: `左书_${idx}`,
                    dirty: true,
                    basePayload: { entries: { 0: { uid: 0, comment: `orig_${idx}`, content: 'base' } } },
                    draftPayload: { entries: { 0: { uid: 0, comment: `edit_${idx}`, content: 'draft' } } },
                },
            ]]),
            undoStack: [{ kind: 'worldbook', targetName: `左书_${idx}`, before: { entries: {} }, after: { entries: {} } }],
        },
    });

    const savedBatch = await Promise.all([
        lsStore.save(makeSnapshot(1)),
        lsStore.save(makeSnapshot(2)),
        lsStore.save(makeSnapshot(3)),
    ]);
    assert.equal(savedBatch.every((r) => r.ok), true);

    const summaries = await lsStore.listSummaries();
    assert.equal(summaries.length, 3, 'concurrent fallback saves must not overwrite each other');
    for (const s of summaries) {
        assert.equal(typeof s.id, 'string');
        assert.equal(typeof s.name, 'string');
        assert.equal(s.meta.dirtyDraftCount, 1);
        assert.equal(s.meta.undoCount, 1);
        assert.equal(s.meta.virtualCount, 1);
        assert.equal(s.drafts, undefined, 'listSummaries must omit heavy drafts');
        assert.equal(s.undoStack, undefined, 'listSummaries must omit heavy undoStack');
        assert.equal(s.virtualTargets, undefined, 'listSummaries must omit heavy virtualTargets');
    }

    const loadedFull = await lsStore.get(savedBatch[1].project.id);
    assert.ok(Array.isArray(loadedFull?.drafts) && loadedFull.drafts[0]?.draftPayload, 'get(id) returns complete draft payloads');
    assert.equal(loadedFull.undoStack.length, 1);
    assert.equal(loadedFull.virtualTargets[0]?.name, '临时_2');

    // memoryMap backend keeps deep clone isolation for callers
    const memStore = createStitchProjectStore({ indexedDB: null, localStorage: null });
    assert.equal(memStore.getBackend(), 'memory');
    const memSaved = await memStore.save(makeSnapshot(9));
    const listed = await memStore.list();
    listed[0].drafts[0].dirty = false;
    listed[0].drafts[0].draftPayload.entries[0].content = 'mutated-by-caller';
    const fresh = await memStore.get(memSaved.project.id);
    assert.equal(fresh.drafts[0].dirty, true);
    assert.equal(fresh.drafts[0].draftPayload.entries[0].content, 'draft');
});

test('Batch 1 Item 3: importEmbeddedWorldbookForCharacter re-checks disk case-insensitively, serializes concurrency, and re-resolves shifted liveChid', async () => {
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const { importEmbeddedWorldbookForCharacter } = await import('../src/host.js');

    let diskNames = ['mybook'];
    const savedBooks = new Map();
    const writes = [];
    const characters = [
        {
            avatar: 'Target.png',
            name: '角色甲',
            shallow: false,
            data: {
                extensions: { world: '' },
                character_book: { name: 'MyBook', entries: [{ id: 0, content: 'A' }] },
            },
        },
        {
            avatar: 'ConcurrentA.png',
            name: '并发甲',
            shallow: false,
            data: {
                extensions: { world: '' },
                character_book: { name: 'SameBook', entries: [{ id: 0, content: 'C1' }] },
            },
        },
        {
            avatar: 'ConcurrentB.png',
            name: '并发乙',
            shallow: false,
            data: {
                extensions: { world: '' },
                character_book: { name: 'SameBook', entries: [{ id: 0, content: 'C2' }] },
            },
        },
    ];
    let shiftOnFirstSave = false;

    const ctx = {
        characters,
        extensionSettings: {},
        saveSettingsDebounced: () => {},
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        getWorldInfoNames: () => [],
        updateWorldInfoList: async () => {},
        convertCharacterBook: (book) => ({ entries: { 0: { uid: 0, content: book.entries[0].content } } }),
        saveWorldInfo: async (name, data) => {
            if (shiftOnFirstSave) {
                shiftOnFirstSave = false;
                characters.unshift({
                    avatar: 'Prepended.png',
                    name: '前置角色',
                    shallow: false,
                    data: { extensions: { world: 'OtherWorld' } },
                });
            }
            await new Promise((r) => setTimeout(r, 15));
            savedBooks.set(name, data);
            if (!diskNames.some((n) => n.toLowerCase() === name.toLowerCase())) {
                diskNames.push(name);
            }
        },
        writeExtensionField: async (chid, key, value) => {
            writes.push({ chid, avatar: characters[chid]?.avatar, key, value });
        },
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/settings/get')) {
            return { ok: true, status: 200, json: async () => ({ world_names: [...diskNames] }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    try {
        // 1. Case-insensitive disk match under onlyWhenMissing avoids creating MyBook (1)
        const skipRes = await importEmbeddedWorldbookForCharacter('Target.png', {
            renameOnConflict: true,
            onlyWhenMissing: true,
        });
        assert.equal(skipRes.status, 'exists');
        assert.equal(skipRes.name, 'mybook');
        assert.equal(savedBooks.size, 0);

        // 2. renameOnConflict: true, onlyWhenMissing: false avoids case-insensitive collision & re-resolves shifted chid
        shiftOnFirstSave = true;
        const shiftedRes = await importEmbeddedWorldbookForCharacter('Target.png', {
            renameOnConflict: true,
            onlyWhenMissing: false,
        });
        assert.equal(shiftedRes.status, 'imported');
        assert.equal(shiftedRes.name, 'MyBook (1)');
        assert.equal(writes.length, 1);
        assert.equal(writes[0].chid, 1, 'liveChid re-resolved after characters.unshift during await');
        assert.equal(writes[0].avatar, 'Target.png');
        assert.equal(writes[0].value, 'MyBook (1)');
        assert.equal(characters[0].data.extensions.world, 'OtherWorld', 'shifted Prepended.png remains untouched');

        // 3. Concurrent imports for identical embedded name serialize without overwriting each other
        const [resA, resB] = await Promise.all([
            importEmbeddedWorldbookForCharacter('ConcurrentA.png', { renameOnConflict: true, onlyWhenMissing: false }),
            importEmbeddedWorldbookForCharacter('ConcurrentB.png', { renameOnConflict: true, onlyWhenMissing: false }),
        ]);
        assert.equal(resA.status, 'imported');
        assert.equal(resB.status, 'imported');
        assert.notEqual(resA.name.toLowerCase(), resB.name.toLowerCase());
        assert.deepEqual([resA.name, resB.name].sort(), ['SameBook', 'SameBook (1)']);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('Batch 1 Item 4: import protectors guard DataTransfer support, rewrite exceptions, zero-forwarded aborts, and duplicate prompt window', async () => {
    const prevDT = globalThis.DataTransfer;
    const {
        createCharacterFileImportProtector,
        createCharacterImportBookProtector,
    } = await import('../src/worldbook-import-protect.js');

    const jsonCard = new File(
        [JSON.stringify({ spec: 'chara_card_v2', data: { name: '卡A', extensions: { world: '同名书' }, character_book: { name: '同名书', entries: [{ id: 0, content: 'x' }] } } })],
        'card.json',
        { type: 'application/json' },
    );

    try {
        // 1. Default forwarder + missing DataTransfer passes event through untouched
        delete globalThis.DataTransfer;
        let promptCalled = 0;
        let prevented = false;
        const inputEl = { id: 'character_import_file', type: 'file', value: 'C:\\card.json', files: [jsonCard] };
        const defaultProtector = createCharacterFileImportProtector({
            getSettings: () => ({ protectWorldbookImportOverwrite: true, protectWorldbookImportMode: 'ask' }),
            getWorldNames: () => ['同名书'],
            promptConflict: async () => {
                promptCalled += 1;
                return { canceled: true };
            },
        });
        const passRes = await defaultProtector.handleInputChange({
            target: inputEl,
            preventDefault() { prevented = true; },
            stopImmediatePropagation() {},
        });
        assert.deepEqual(passRes, { action: 'passthrough', intercepted: false });
        assert.equal(prevented, false);
        assert.equal(inputEl.value, 'C:\\card.json');
        assert.equal(promptCalled, 0);

        // 2. rewriteCardFile exception is caught and toasted without rejecting
        const errToasts = [];
        const throwProtector = createCharacterFileImportProtector({
            fallbackDelayMs: 0,
            getSettings: () => ({ protectWorldbookImportOverwrite: true, protectWorldbookImportMode: 'auto' }),
            getWorldNames: () => ['同名书'],
            rewriteCardFile: () => { throw new Error('corrupt chunk'); },
            forwardInputFiles: async () => true,
            showToast: (type, msg) => errToasts.push({ type, msg }),
        });
        const errRes = await throwProtector.handleInputChange({
            target: { id: 'character_import_file', type: 'file', value: 'x', files: [jsonCard] },
            preventDefault() {},
            stopImmediatePropagation() {},
        });
        assert.equal(errRes.action, 'error');
        assert.equal(errRes.forwarded, 0);
        assert.ok(errToasts.some((t) => t.type === 'error' && t.msg.includes('corrupt chunk')));

        // 3. forwarded === 0 must emit error toast, zero success toasts, and skip fallback worldbook save
        const forwardFailToasts = [];
        let fallbackCalls = 0;
        const failForwardProtector = createCharacterFileImportProtector({
            fallbackDelayMs: 0,
            getSettings: () => ({ protectWorldbookImportOverwrite: true, protectWorldbookImportMode: 'auto' }),
            getWorldNames: () => ['同名书'],
            ensureWorldbookSaved: async () => { fallbackCalls += 1; return { status: 'imported' }; },
            showToast: (type, msg) => forwardFailToasts.push({ type, msg }),
            forwardInputFiles: async () => false,
        });
        const failForwardRes = await failForwardProtector.handleInputChange({
            target: { id: 'character_import_file', type: 'file', value: 'x', files: [jsonCard] },
            preventDefault() {},
            stopImmediatePropagation() {},
        });
        assert.equal(failForwardRes.action, 'forward-failed');
        assert.equal(failForwardRes.forwarded, 0);
        assert.equal(fallbackCalls, 0);
        assert.equal(forwardFailToasts.filter((t) => t.type === 'success').length, 0);
        assert.equal(forwardFailToasts.filter((t) => t.type === 'error').length, 1);

        // 4. Recent-window dedupe between CHARACTER_PAGE_LOADED and CHARACTER_IMPORTED
        let postPrompts = 0;
        const chars = [{ avatar: 'Old.png', name: 'Old', data: { extensions: { world: 'Other' } } }];
        const bookProtector = createCharacterImportBookProtector({
            delayMs: 0,
            recentHandledWindowMs: 8000,
            getSettings: () => ({ protectWorldbookImportOverwrite: true, protectWorldbookImportMode: 'ask' }),
            getCharacters: () => chars,
            getWorldNames: () => ['同名书'],
            fetchFullCharacter: async (av) => ({
                avatar: av,
                name: '新卡',
                data: { extensions: { world: '' }, character_book: { name: '同名书', entries: [{ id: 0, content: 'x' }] } },
            }),
            promptConflict: async () => {
                postPrompts += 1;
                return { choice: 'keep', dontAskAgain: false };
            },
        });
        bookProtector.syncBaseline(chars);
        chars.push({ avatar: 'NewCard.png', name: '新卡' });
        await bookProtector.handleCharacterListLoaded();
        await bookProtector.handleCharacterImported('NewCard.png');
        assert.equal(postPrompts, 1, 'CHARACTER_IMPORTED within 8s window must not double-prompt');

        // Separate instance with 1ms window re-checks after expiry
        let postPromptsExpired = 0;
        const charsExpired = [{ avatar: 'Old.png', name: 'Old' }];
        const shortWindowProtector = createCharacterImportBookProtector({
            delayMs: 0,
            recentHandledWindowMs: 10,
            getSettings: () => ({ protectWorldbookImportOverwrite: true, protectWorldbookImportMode: 'ask' }),
            getCharacters: () => charsExpired,
            getWorldNames: () => ['同名书'],
            fetchFullCharacter: async (av) => ({
                avatar: av,
                name: '新卡',
                data: { extensions: { world: '' }, character_book: { name: '同名书', entries: [{ id: 0, content: 'x' }] } },
            }),
            promptConflict: async () => {
                postPromptsExpired += 1;
                return { choice: 'keep', dontAskAgain: false };
            },
        });
        shortWindowProtector.syncBaseline(charsExpired);
        charsExpired.push({ avatar: 'NewCard.png', name: '新卡' });
        await shortWindowProtector.handleCharacterListLoaded();
        await new Promise((r) => setTimeout(r, 25));
        await shortWindowProtector.handleCharacterImported('NewCard.png');
        assert.equal(postPromptsExpired, 2, 'CHARACTER_IMPORTED after window expires is allowed again');

        // 5. Verify index.js event handlers guard async rejections
        const indexSource = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
        assert.match(indexSource, /characterFileImportProtector\.handleInputChange\(event\)\.catch/);
        assert.match(indexSource, /worldbookImportProtector\.handleChange\(event\)\.catch/);
        assert.match(indexSource, /characterFileImportProtector\.handleDrop\(event\)\.catch/);
    } finally {
        if (prevDT === undefined) delete globalThis.DataTransfer;
        else globalThis.DataTransfer = prevDT;
    }
});

test('Batch 1 Item 5: host-preset enforces disk conflict check in write lock, background defaults, and registeredNames === null isolation', async () => {
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const { createEmptyPresetData } = await import('../src/core/stitch.js');
    const {
        createEmptyPresetDirect,
        restoreTargetNativeSnapshotDirect,
        saveBookAsCopyDirect,
        saveImportedBookDirect,
    } = await import('../src/host-preset.js');

    const diskPresets = {
        内存预设: createEmptyPresetData(),
        DiskOnly: createEmptyPresetData(),
        OtherPreset: createEmptyPresetData(),
        ActivePreset: createEmptyPresetData(),
    };
    let settingsGetCount = 0;
    let httpSaveCount = 0;
    let pmSaveCalls = [];
    let debounceCount = 0;
    let exposeList = true;
    const pm = {
        getSelectedPresetName: () => 'ActivePreset',
        getAllPresets: () => (exposeList ? ['内存预设'] : null),
        savePreset: async (name, data) => { pmSaveCalls.push({ name, data }); },
    };
    globalThis.SillyTavern = {
        getContext: () => ({
            getPresetManager: (type) => (type === 'openai' ? pm : null),
            saveSettingsDebounced: () => { debounceCount += 1; },
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u.includes('/api/settings/get')) {
            settingsGetCount += 1;
            return {
                ok: true,
                status: 200,
                json: async () => ({ openai_setting_names: Object.keys(diskPresets), openai_settings: [] }),
            };
        }
        if (u.includes('/api/presets/get')) {
            const body = init.body ? JSON.parse(init.body) : {};
            const matchKey = Object.keys(diskPresets).find((k) => k.toLowerCase() === String(body.name || '').toLowerCase());
            return { ok: true, status: 200, json: async () => structuredClone(matchKey ? diskPresets[matchKey] : {}) };
        }
        if (u.includes('/api/presets/save')) {
            httpSaveCount += 1;
            const body = init.body ? JSON.parse(init.body) : {};
            diskPresets[body.name] = structuredClone(body.preset);
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    try {
        const emptyConflict = await createEmptyPresetDirect('diskonly');
        assert.equal(emptyConflict.ok, false);
        assert.match(emptyConflict.error, /DiskOnly/);
        assert.ok(settingsGetCount >= 1);

        const prevSettingsHits = settingsGetCount;
        const copyConflict = await saveBookAsCopyDirect('preset', '内存预设', 'diskonly');
        assert.equal(copyConflict.ok, false);
        assert.match(copyConflict.error, /diskonly/i);
        assert.ok(settingsGetCount > prevSettingsHits);

        const prevHits2 = settingsGetCount;
        const impConflict = await saveImportedBookDirect('preset', 'diskonly', createEmptyPresetData());
        assert.equal(impConflict.ok, false);
        assert.match(impConflict.error, /diskonly/i);
        assert.ok(settingsGetCount > prevHits2);

        // saveImportedBookDirect defaults to background: true (skips pm.savePreset)
        const impOk = await saveImportedBookDirect('preset', '新导入隔离预设', createEmptyPresetData());
        assert.equal(impOk.ok, true);
        assert.equal(pmSaveCalls.length, 0);
        assert.equal(httpSaveCount, 1);

        // registeredNames === null: non-active uses HTTP direct; active still calls pm.savePreset + debounce
        exposeList = false;
        const nonActive = await restoreTargetNativeSnapshotDirect('preset', 'OtherPreset', createEmptyPresetData(), {
            expectedBase: diskPresets.OtherPreset,
        });
        assert.equal(nonActive.ok, true);
        assert.equal(pmSaveCalls.length, 0, 'non-active preset with registeredNames === null bypasses pm.savePreset');
        assert.equal(httpSaveCount, 2);

        const activeCaseMismatch = await restoreTargetNativeSnapshotDirect('preset', ' activepreset ', createEmptyPresetData(), {
            expectedBase: diskPresets.ActivePreset,
        });
        assert.equal(activeCaseMismatch.ok, false);
        assert.match(activeCaseMismatch.error, /大小写不同/);
        assert.equal(pmSaveCalls.length, 0, 'case-only active preset mismatch must not update the active preset');
        assert.equal(httpSaveCount, 2, 'case-only active preset mismatch must not be written under another name');

        const active = await restoreTargetNativeSnapshotDirect('preset', ' ActivePreset ', createEmptyPresetData(), {
            expectedBase: diskPresets.ActivePreset,
        });
        assert.equal(active.ok, true);
        assert.equal(pmSaveCalls.length, 1);
        assert.equal(pmSaveCalls[0].name, 'ActivePreset');
        assert.equal(debounceCount, 1);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('Batch 1 Item 6: host rename conflict/rollback, unbind concurrency + UI clear, and plain-object cache delete', async () => {
    const dom = installMockNativeFilterDom();
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const {
        bindWorldbookToCharacter,
        deleteWorldbooksFromHost,
        realRenameWorldbook,
        unbindPrimaryWorldbookFromChar,
    } = await import('../src/host.js');

    const worldMap = new Map([
        ['OldBook', { entries: { 0: { uid: 0, content: 'old' } } }],
        ['ConflictBook', { entries: {} }],
        ['TargetBook', { entries: {} }],
    ]);
    let diskNames = ['OldBook', 'ConflictBook', 'TargetBook'];
    const charList = [
        {
            avatar: 'Char.png',
            name: '测试角色',
            shallow: false,
            data: { extensions: { world: 'OldBook' } },
        },
    ];
    let saveDebounceCalls = 0;
    let updateListCalls = 0;
    let failMetadata = false;
    let delayMergeAttrs = false;
    let releaseMergeAttrs = null;

    const charWorldInput = dom.doc.createElement('input');
    charWorldInput.id = 'character_world';
    charWorldInput.value = 'OldBook';
    dom.doc.body.appendChild(charWorldInput);

    const settings = { cachedCharBindings: { 'Char.png': { name: '测试角色', primary: 'OldBook' } } };
    const ctx = {
        characters: charList,
        characterId: 0,
        world_names: ['OldBook', 'TargetBook'], // intentionally stale vs diskNames
        worldInfoCache: { PlainObjBook: { entries: {} }, KeepBook: { entries: {} } },
        chatMetadata: { world_info: 'OldBook' },
        extensionSettings: { worldbook_organizer: settings },
        getWorldInfoNames: () => ['OldBook', 'TargetBook'],
        saveSettingsDebounced: () => { saveDebounceCalls += 1; },
        updateWorldInfoList: async () => { updateListCalls += 1; },
        saveMetadata: async () => {
            if (failMetadata) throw new Error('metadata disk full');
        },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
    };

    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        if (u.includes('/api/settings/get')) {
            return { ok: true, status: 200, json: async () => ({ world_names: [...diskNames] }) };
        }
        if (u.includes('/api/worldinfo/get')) {
            return { ok: true, status: 200, json: async () => structuredClone(worldMap.get(body.name) || {}) };
        }
        if (u.includes('/api/worldinfo/edit')) {
            worldMap.set(body.name, structuredClone(body.data));
            if (!diskNames.includes(body.name)) diskNames.push(body.name);
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        if (u.includes('/api/worldinfo/delete')) {
            worldMap.delete(body.name);
            diskNames = diskNames.filter((n) => n !== body.name);
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        if (u.includes('/api/characters/merge-attributes')) {
            if (delayMergeAttrs) {
                await new Promise((resolve) => { releaseMergeAttrs = resolve; });
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    try {
        // 1. Case-insensitive disk conflict rejected before writing
        const renameConflict = await realRenameWorldbook('OldBook', 'conflictbook', settings);
        assert.equal(renameConflict.ok, false);
        assert.match(renameConflict.error, /ConflictBook/);

        // 2. Step 5 saveMetadata failure restores chatMetadata and still flushes saveSettings + updateList
        failMetadata = true;
        saveDebounceCalls = 0;
        updateListCalls = 0;
        const renameMetaFail = await realRenameWorldbook('OldBook', 'NewBook', settings);
        assert.equal(renameMetaFail.ok, false);
        assert.equal(renameMetaFail.metadataSaveFailed, true);
        assert.equal(ctx.chatMetadata.world_info, 'OldBook');
        assert.ok(saveDebounceCalls >= 1);
        assert.ok(updateListCalls >= 1);

        // 3. unbindPrimaryWorldbookFromChar clears #character_world.value and blocks overlapping bind
        delayMergeAttrs = true;
        const pendingUnbind = unbindPrimaryWorldbookFromChar('Char.png', settings);
        await new Promise((r) => setTimeout(r, 15));
        const concurrentBind = await bindWorldbookToCharacter('Char.png', 'TargetBook', {
            kind: 'primary',
            expectedPrimary: '',
            settings,
        });
        assert.equal(concurrentBind.ok, false);
        assert.match(concurrentBind.error, /正在保存/);
        releaseMergeAttrs?.();
        const unbindRes = await pendingUnbind;
        assert.equal(unbindRes.ok, true);
        assert.equal(charWorldInput.value, '');
        assert.equal(charList[0].data.extensions.world, '');

        // 4. deleteWorldbooksFromHost deletes from plain-object worldInfoCache cleanly
        const delRes = await deleteWorldbooksFromHost(['PlainObjBook']);
        assert.deepEqual(delRes.deleted, ['PlainObjBook']);
        assert.equal(Object.hasOwn(ctx.worldInfoCache, 'PlainObjBook'), false);
        assert.equal(Object.hasOwn(ctx.worldInfoCache, 'KeepBook'), true);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Batch 1 Item 7: R62 protects native drawer readonly drag, native group toggle, and closed-modal ops', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    globalThis.HTMLElement.prototype.replaceChildren = function (...nodes) {
        this.textContent = '';
        for (const node of nodes) this.appendChild(node);
    };
    Object.defineProperty(globalThis.HTMLElement.prototype, 'lastElementChild', {
        get() { return this.children.at(-1) || null; },
        configurable: true,
    });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevDatabaseApi = globalThis.AutoCardUpdaterAPI;
    const prevCancelRAF = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = () => {};
    const egHost = await import('../src/entry-groups/host.js');
    const egPanel = await import('../src/entry-groups/panel.js');
    const egNativeView = await import('../src/entry-groups/native-view.js');

    const worldbook = {
        entries: {
            0: { uid: 0, comment: '普通设定', key: ['普通'], keysecondary: [], content: 'ordinary body', disable: false, displayIndex: 0 },
            7: { uid: 7, comment: 'ACU-[scope]-总结条目1', key: ['db'], keysecondary: [], content: 'db managed row', disable: false, displayIndex: 1 },
            8: { uid: 8, comment: 'TavernDB-ACU-MemoryStart', key: ['ctrl'], keysecondary: [], content: 'db control row', disable: false, displayIndex: 2 },
        },
    };
    const extensionSettings = {
        worldbook_entry_groups: {
            enableNativeGrouping: true,
            showNativeEntryBtn: true,
            databaseAutoGroupingEnabled: true,
            books: {
                DatabaseBook: {
                    databaseAutoGrouping: true,
                    groups: [{ id: 'g1', name: '手工组', mode: 'normal' }],
                    assignments: { 0: 'g1', 8: 'g1' },
                },
            },
        },
    };
    const ctx = {
        extensionSettings,
        saveSettingsDebounced: () => {},
        getWorldInfoNames: () => ['DatabaseBook'],
        world_names: ['DatabaseBook'],
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
    };

    const editorSelect = dom.doc.createElement('select');
    editorSelect.id = 'world_editor_select';
    const opt = dom.doc.createElement('option');
    opt.value = '0';
    opt.textContent = 'DatabaseBook';
    opt.selected = true;
    editorSelect.appendChild(opt);
    const listEl = dom.doc.createElement('div');
    listEl.id = 'world_popup_entries_list';
    for (const uid of ['0', '7', '8']) {
        const row = dom.doc.createElement('div');
        row.className = 'world_entry';
        row.setAttribute('uid', uid);
        const handle = dom.doc.createElement('span');
        handle.className = 'drag-handle';
        const title = dom.doc.createElement('textarea');
        title.setAttribute('name', 'comment');
        title.value = worldbook.entries[uid].comment;
        row.appendChild(handle);
        row.appendChild(title);
        listEl.appendChild(row);
    }
    dom.doc.body.appendChild(editorSelect);
    dom.doc.body.appendChild(listEl);

    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.AutoCardUpdaterAPI = {
        exportTableAsJson: () => ({}),
        importTableAsJson: async () => true,
        updateCell: async () => true,
        syncWorldbookEntries: async () => true,
    };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, status: 200, json: async () => structuredClone(worldbook) };
        }
        if (String(url).includes('/api/worldinfo/edit')) {
            Object.assign(worldbook, structuredClone(JSON.parse(init.body).data));
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    try {
        egHost.setNativeGroupingRequested(true);
        egPanel.bindPanelCallbacks({
            getWorldNames: () => ['DatabaseBook'],
            refreshWorldList: async () => {},
            openHostEditor: async () => {},
        });
        await egPanel.syncAllNativeEntryPoints();
        await new Promise((r) => setTimeout(r, 80));
        await egPanel.syncAllNativeEntryPoints();

        const row0 = listEl.querySelector('.world_entry[uid="0"]');
        const row7 = listEl.querySelector('.world_entry[uid="7"]');
        const row8 = listEl.querySelector('.world_entry[uid="8"]');
        const handle7 = row7.querySelector('.drag-handle');
        const handle8 = row8.querySelector('.drag-handle');
        assert.equal(egPanel.getCurrentModalWorldName(), '', 'entry-groups modal stays closed');
        assert.equal(row0.getAttribute('data-weg-db-readonly'), null, 'ordinary row remains draggable');
        assert.equal(row7.getAttribute('data-weg-db-readonly'), '1', 'unassigned database memory row is marked R62 readonly');
        assert.equal(handle7.draggable, false, 'database memory drag handle disables native draggable');
        assert.equal(row8.getAttribute('data-weg-db-readonly'), '1', 'control row inside group is still marked R62 readonly');
        assert.equal(handle8.draggable, false, 'database control drag handle disables native draggable');

        // 1. Host drag & native drag blocked on database readonly rows
        for (const h of [handle7, handle8]) {
            const hostDragEv = new dom.MockEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
            h.dispatchEvent(hostDragEv);
            assert.equal(hostDragEv.defaultPrevented, true, 'blockHostDrag suppresses host drag on readonly row');
        }

        const moveToasts = [];
        let capturedActions = null;
        const moveEntriesBefore = extensionSettings.worldbook_entry_groups.books.DatabaseBook.assignments[8];
        egNativeView.syncNativeEntryGroups({
            openPanel: async () => {},
            toggleGroup: () => {},
            undo: () => {},
            getTheme: () => ({ palette: 'paper', mode: 'light' }),
            getReadOnlyUids: () => new Set(['7', '8']),
            moveEntry: async (book, uid, drop) => {
                capturedActions = { book, uid, drop };
                moveToasts.push(uid);
                return { ok: false, readonly: true };
            },
        });
        for (const h of [handle7, handle8]) {
            const pd = new dom.MockEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
            h.dispatchEvent(pd);
        }
        assert.equal(capturedActions, null, 'startGroupDrag ignores database readonly handles');
        assert.equal(extensionSettings.worldbook_entry_groups.books.DatabaseBook.assignments[8], moveEntriesBefore);

        // 2. Re-bind real native actions & toggle group while modal CLOSED -> R62 uses explicit worldName
        await egPanel.syncAllNativeEntryPoints();
        const headingToggle = listEl.querySelector('.weg-native-group-heading[data-group-id="g1"] .weg-native-group-switch');
        assert.ok(headingToggle, 'native group heading switch renders');
        headingToggle.click();
        await new Promise((r) => setTimeout(r, 80));

        assert.equal(worldbook.entries[0].disable, true, 'ordinary entry toggles when modal closed');
        assert.equal(worldbook.entries[7].disable, false, 'unassigned database entry remains protected when modal closed');
        assert.equal(worldbook.entries[8].disable, false, 'grouped database control entry remains protected by R62 when modal closed');

        // 3. Native group heading omits the bare undo button; re-toggling the switch restores ordinary row while keeping database entries untouched
        const undoBtn = listEl.querySelector('.weg-native-group-heading[data-group-id="g1"] .weg-native-group-undo');
        assert.equal(undoBtn, null, 'native group heading no longer renders a bare undo button');
        headingToggle.click();
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(worldbook.entries[0].disable, false, 're-toggle restores ordinary row');
        assert.equal(worldbook.entries[7].disable, false, 're-toggle never touches database memory row');
        assert.equal(worldbook.entries[8].disable, false, 're-toggle never touches database control row');
    } finally {
        egHost.setNativeGroupingRequested(false);
        egPanel.teardownPanels();
        egPanel.bindPanelCallbacks(null);
        globalThis.fetch = prevFetch;
        globalThis.SillyTavern = prevST;
        if (prevCancelRAF === undefined) delete globalThis.cancelAnimationFrame;
        else globalThis.cancelAnimationFrame = prevCancelRAF;
        if (prevDatabaseApi === undefined) delete globalThis.AutoCardUpdaterAPI;
        else globalThis.AutoCardUpdaterAPI = prevDatabaseApi;
        dom.restore();
    }
});

test('Batch 1 Item 8: index.js retries failed init, guards CHAT_CHANGED race/errors, cancels idle scan, and unsubscribes via .off', async () => {
    const dom = installMockNativeFilterDom();
    dom.doc.readyState = 'loading';
    const prevReqIdle = globalThis.requestIdleCallback;
    const prevCancelIdle = globalThis.cancelIdleCallback;
    const prevFetch = globalThis.fetch;
    const prevSetTimeout = globalThis.setTimeout;
    const pw = await import('../src/panel-window.js');
    const prevCallbacks = pw._callbacks;

    const listeners = new Map();
    const onceListeners = new Map();
    const cancelledIdleIds = [];
    const scheduledIdleCbs = [];
    let nextIdleId = 100;
    let shouldFailInit = true;
    let currentCharId = 0;
    let worldSaveCount = 0;
    let finishCharFetch = null;

    const characters = [
        {
            avatar: 'OldChar.png',
            name: '旧角色',
            shallow: false,
            data: { extensions: { world: '' }, character_book: { name: 'OldCharBook', entries: [{ id: 0, content: 'x' }] } },
        },
        {
            avatar: 'NewChar.png',
            name: '新角色',
            shallow: false,
            data: { extensions: { world: '' } },
        },
        {
            avatar: 'ShallowChar.png',
            name: '未扫描角色',
            shallow: true,
        },
    ];
    const extensionSettings = {
        worldbook_organizer: {
            autoImportMissingCharBook: true,
            autoScanNewCharacters: true,
            hasDoneInitialAutoScan: true,
        },
    };
    const eventSource = {
        once(ev, fn) {
            if (!onceListeners.has(ev)) onceListeners.set(ev, new Set());
            onceListeners.get(ev).add(fn);
        },
        on(ev, fn) {
            if (!listeners.has(ev)) listeners.set(ev, new Set());
            listeners.get(ev).add(fn);
        },
        off(ev, fn) {
            listeners.get(ev)?.delete(fn);
            onceListeners.get(ev)?.delete(fn);
        },
    };

    globalThis.requestIdleCallback = (cb) => {
        const id = ++nextIdleId;
        scheduledIdleCbs.push({ id, cb });
        return id;
    };
    globalThis.cancelIdleCallback = (id) => {
        cancelledIdleIds.push(id);
    };
    globalThis.SillyTavern = {
        getContext: () => ({
            get extensionSettings() {
                if (shouldFailInit) throw new Error('boom during init');
                return extensionSettings;
            },
            characters,
            get characterId() { return currentCharId; },
            eventSource,
            eventTypes: {
                APP_READY: 'APP_READY',
                CHARACTER_EDITED: 'CHARACTER_EDITED',
                CHARACTER_DELETED: 'CHARACTER_DELETED',
                CHARACTER_DUPLICATED: 'CHARACTER_DUPLICATED',
                CHARACTER_PAGE_LOADED: 'CHARACTER_PAGE_LOADED',
                CHARACTER_IMPORTED: 'CHARACTER_IMPORTED',
                CHAT_CHANGED: 'CHAT_CHANGED',
            },
            getWorldInfoNames: () => [],
            world_names: [],
            saveSettingsDebounced: () => {},
            convertCharacterBook: (book) => ({ entries: { 0: { uid: 0, content: book.entries[0].content } } }),
            saveWorldInfo: async () => { worldSaveCount += 1; },
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        }),
    };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/characters/get')) {
            await new Promise((resolve) => { finishCharFetch = resolve; });
            return { ok: false, status: 500, json: async () => ({}) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    globalThis.setTimeout = (fn, ms, ...args) => prevSetTimeout(fn, Number(ms) >= 800 ? 30 : ms, ...args);
    let idxMod;
    try {
        idxMod = await import(`../index.js?batch1_lifecycle=${Date.now()}`);
        dom.doc.readyState = 'complete';
        dom.doc.documentElement.dispatchEvent(new dom.MockEvent('DOMContentLoaded', { bubbles: false }));
        await new Promise((r) => prevSetTimeout(r, 40));

        // Failed init() reset _initialized = false, so triggering APP_READY retries & succeeds
        shouldFailInit = false;
        assert.equal((listeners.get('CHAT_CHANGED')?.size || 0), 0);
        for (const fn of [...(onceListeners.get('APP_READY') || [])]) fn();
        await new Promise((r) => prevSetTimeout(r, 40));

        const appIdle = scheduledIdleCbs.shift();
        if (appIdle) appIdle.cb();
        await new Promise((r) => prevSetTimeout(r, 40));
        assert.equal(listeners.get('CHAT_CHANGED')?.size, 1, 'second init() succeeded after _initialized rollback');

        // Schedule catchupScan idle task, then verify CHAT_CHANGED stale avatar guard
        await pw._callbacks.onMutation({ uiOnly: true, catchupScan: true });
        await new Promise((r) => prevSetTimeout(r, 60));
        assert.ok(scheduledIdleCbs.length >= 1, 'idle auto-scan scheduled via requestIdleCallback');

        currentCharId = 0;
        for (const fn of listeners.get('CHAT_CHANGED')) fn();
        await new Promise((r) => prevSetTimeout(r, 5));
        currentCharId = 1; // switched away before timer fires!
        await new Promise((r) => prevSetTimeout(r, 60));
        finishCharFetch?.();
        assert.equal(worldSaveCount, 0, 'stale character avatar must not trigger embedded worldbook save');

        // onDisable cancels scheduled idle auto-scan and unsubscribes via eventSource.off (no removeListener)
        idxMod.onDisable();
        assert.equal(cancelledIdleIds.includes(scheduledIdleCbs.at(-1).id), true, 'onDisable cancels pending requestIdleCallback');
        assert.equal(listeners.get('CHAT_CHANGED')?.size, 0, 'onDisable removes listeners via eventSource.off fallback');
    } finally {
        idxMod?.onDisable?.();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.setTimeout = prevSetTimeout;
        globalThis.requestIdleCallback = prevReqIdle;
        globalThis.cancelIdleCallback = prevCancelIdle;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});
