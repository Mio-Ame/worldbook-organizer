import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
    FAVORITE_ENTRIES_STORE_WORLD_NAME,
    FAVORITE_GROUP_ALL,
    buildFavoriteStorePayload,
    extractFavoriteBodiesFromStorePayload,
    extractFavoriteEntriesForStitch,
    hasInlineFavoriteContent,
    isInternalPluginWorldbook,
    removeFavoriteEntryById,
    toggleFavoriteEntry,
    verifyFavoriteStoreReadback,
} from '../src/core/entry-favorites.js';
import { normalizeSettings } from '../src/core/settings.js';
import {
    buildCharacterBindingIndex,
    buildPersonaBindingIndex,
    classifyWorldbooks,
} from '../src/core/classify.js';
import {
    collectMountedWorldbooks,
    extractActivatedWorldInfoRefs,
} from '../src/core/token-inspector.js';
import {
    listFavoriteLibraryEntries,
    writeFavoriteEntriesToWorldbook,
    prepareFavoriteEntriesWrite,
    undoFavoriteEntriesWrite,
    clearFavoriteStoreMemoryCache,
    ensureFavoriteStoreLoadedAndMigrated,
    exportConfigDataWithFavorites,
    getFavoriteBodyLookup,
    importConfigDataWithFavorites,
    isFavoriteStoreLoaded,
    syncFavoriteStoreWithSettings,
} from '../src/favorite-store.js';
import {
    fetchWorldbookDirectoryNames,
    getActiveGlobalWorldSet,
    getWorldNames,
} from '../src/host.js';

function createMockWorldStoreHost(initialWorlds = {}, { writeFail = false, corruptReadback = false } = {}) {
    const worlds = structuredClone(initialWorlds);
    const fetches = [];
    const prevFetch = globalThis.fetch;
    const prevST = globalThis.SillyTavern;
    const prevDoc = globalThis.document;
    let state = { writeFail, corruptReadback };

    globalThis.SillyTavern = {
        getContext: () => ({
            extensionSettings: { worldbook_organizer: {} },
            getWorldInfoNames: () => Object.keys(worlds),
            saveSettingsDebounced: () => {},
        }),
    };

    globalThis.fetch = async (url, opts = {}) => {
        const path = String(url);
        const body = opts?.body ? JSON.parse(opts.body) : {};
        fetches.push({ path, name: body?.name });
        if (path.includes('/api/worldinfo/get')) {
            const payload = worlds[body.name];
            if (!payload) return { ok: false, status: 404, json: async () => ({}) };
            if (state.corruptReadback && isInternalPluginWorldbook(body.name)) {
                return { ok: true, json: async () => ({ entries: {} }) };
            }
            return { ok: true, json: async () => structuredClone(payload) };
        }
        if (path.includes('/api/worldinfo/edit')) {
            if (state.writeFail && isInternalPluginWorldbook(body.name)) {
                return { ok: false, status: 500, json: async () => ({ error: 'disk full' }) };
            }
            worlds[body.name] = structuredClone(body.data);
            return { ok: true, json: async () => ({ ok: true }) };
        }
        if (path.includes('/api/worldinfo/delete')) {
            delete worlds[body.name];
            return { ok: true };
        }
        if (path.includes('/api/worldinfo/list')) {
            return {
                ok: true,
                json: async () => Object.keys(worlds).map((file_id) => ({ file_id })),
            };
        }
        return { ok: true, json: async () => ({}) };
    };

    return {
        worlds,
        fetches,
        setFlags(next) {
            state = { ...state, ...next };
        },
        restore() {
            clearFavoriteStoreMemoryCache();
            if (prevFetch === undefined) delete globalThis.fetch;
            else globalThis.fetch = prevFetch;
            if (prevST === undefined) delete globalThis.SillyTavern;
            else globalThis.SillyTavern = prevST;
            if (prevDoc === undefined) delete globalThis.document;
            else globalThis.document = prevDoc;
        },
    };
}

test('normalizeSettings preserves storeUid and omits content on externalized favorite indices', () => {
    const externalized = normalizeSettings({
        favoriteEntries: [
            {
                id: 'fav_1',
                sourceKind: 'worldbook',
                sourceName: 'BookA',
                sourceUid: '10',
                storeUid: '3',
                title: 'Alpha',
            },
        ],
    });
    assert.equal(externalized.favoriteEntries.length, 1);
    assert.equal(externalized.favoriteEntries[0].storeUid, '3');
    assert.equal(Object.hasOwn(externalized.favoriteEntries[0], 'content'), false);
    assert.equal(hasInlineFavoriteContent(externalized), false);

    const legacy = normalizeSettings({
        favoriteEntries: [
            {
                id: 'fav_2',
                sourceKind: 'worldbook',
                sourceName: 'BookA',
                sourceUid: '11',
                title: 'Beta',
                content: 'legacy body text',
            },
        ],
    });
    assert.equal(legacy.favoriteEntries[0].content, 'legacy body text');
    assert.equal(hasInlineFavoriteContent(legacy), true);
});

test('legacy inline content migrates safely to disabled internal worldbook after readback verification', async () => {
    const host = createMockWorldStoreHost({});
    clearFavoriteStoreMemoryCache();
    let saveCalls = 0;
    try {
        const settings = normalizeSettings({
            favoriteEntries: [
                {
                    id: 'fav_a',
                    sourceKind: 'worldbook',
                    sourceName: 'SourceBook',
                    sourceUid: '1',
                    title: 'Entry A',
                    content: '正文内容 A'.repeat(10),
                },
                {
                    id: 'fav_b',
                    sourceKind: 'preset',
                    sourceName: 'MainPreset',
                    sourceUid: 'sys_1',
                    title: 'Entry B',
                    content: 'Body B line 1\nBody B line 2',
                    role: 'system',
                },
            ],
        });

        const res = await ensureFavoriteStoreLoadedAndMigrated(settings, {
            saveSettingsFn: () => { saveCalls += 1; },
        });
        assert.equal(res.ok, true);
        assert.equal(res.migrated, true);
        assert.equal(res.count, 2);
        assert.equal(saveCalls, 1);
        assert.equal(isFavoriteStoreLoaded(), true);

        // Internal store exists and all entries are disabled & non-constant.
        const stored = host.worlds[FAVORITE_ENTRIES_STORE_WORLD_NAME];
        assert.ok(stored && stored.entries);
        const storedList = Object.values(stored.entries);
        assert.equal(storedList.length, 2);
        for (const entry of storedList) {
            assert.equal(entry.disable, true);
            assert.equal(entry.constant, false);
            assert.ok(entry.extensions?.wboFavoriteId);
        }

        // Inline content is stripped from settings.favoriteEntries while storeUid is retained.
        assert.equal(hasInlineFavoriteContent(settings), false);
        for (const fav of settings.favoriteEntries) {
            assert.equal(Object.hasOwn(fav, 'content'), false);
            assert.match(String(fav.storeUid), /^\d+$/);
        }

        // Reading back via extractFavoriteEntriesForStitch resolves exact bodies from store lookup.
        const stitchItems = extractFavoriteEntriesForStitch(settings, FAVORITE_GROUP_ALL, {
            contentMap: getFavoriteBodyLookup(),
        });
        assert.equal(stitchItems[0].content, '正文内容 A'.repeat(10));
        assert.equal(stitchItems[1].content, 'Body B line 1\nBody B line 2');
    } finally {
        host.restore();
    }
});

test('migration write failure and readback verification failure preserve inline content with zero data loss', async () => {
    const host = createMockWorldStoreHost({}, { writeFail: true });
    clearFavoriteStoreMemoryCache();
    let saveCalls = 0;
    try {
        const settings = normalizeSettings({
            favoriteEntries: [
                {
                    id: 'fav_safe',
                    sourceKind: 'worldbook',
                    sourceName: 'Book',
                    sourceUid: '7',
                    title: 'Keep Me',
                    content: '绝对不能丢失的正文',
                },
            ],
        });

        // 1. Write failure (HTTP 500)
        const failWrite = await ensureFavoriteStoreLoadedAndMigrated(settings, {
            saveSettingsFn: () => { saveCalls += 1; },
        });
        assert.equal(failWrite.ok, false);
        assert.equal(failWrite.migrated, false);
        assert.equal(saveCalls, 0);
        assert.equal(settings.favoriteEntries[0].content, '绝对不能丢失的正文');

        // 2. Write succeeds, but readback returns mismatched empty store
        host.setFlags({ writeFail: false, corruptReadback: true });
        const failVerify = await ensureFavoriteStoreLoadedAndMigrated(settings, {
            saveSettingsFn: () => { saveCalls += 1; },
        });
        assert.equal(failVerify.ok, false);
        assert.equal(failVerify.migrated, false);
        assert.equal(saveCalls, 0);
        assert.equal(settings.favoriteEntries[0].content, '绝对不能丢失的正文');
    } finally {
        host.restore();
    }
});

test('add, delete (orphan pruning), and undo-restore keep index and internal store synchronized', async () => {
    const host = createMockWorldStoreHost({});
    clearFavoriteStoreMemoryCache();
    try {
        const settings = normalizeSettings({});

        // Add first favorite
        const added = toggleFavoriteEntry(settings, {
            sourceKind: 'worldbook',
            sourceName: 'BookOne',
            entry: { uid: '5', title: 'Scene Rule', content: 'Detailed body 1' },
        });
        assert.equal(added.starred, true);
        const addSync = await syncFavoriteStoreWithSettings(settings, { saveSettingsFn: () => {} });
        assert.equal(addSync.ok, true);
        assert.equal(Object.hasOwn(settings.favoriteEntries[0], 'content'), false);
        assert.equal(Object.keys(host.worlds[FAVORITE_ENTRIES_STORE_WORLD_NAME].entries).length, 1);

        // Capture body before removing (matching stitch undo toast behavior)
        const removedSnapshot = {
            ...settings.favoriteEntries[0],
            content: extractFavoriteEntriesForStitch(settings, FAVORITE_GROUP_ALL, {
                contentMap: getFavoriteBodyLookup(),
            })[0].content,
        };
        const removed = removeFavoriteEntryById(settings, removedSnapshot.id);
        assert.equal(removed.ok, true);
        const delSync = await syncFavoriteStoreWithSettings(settings, {
            saveSettingsFn: () => {},
            persistIndexOnSuccess: false,
        });
        assert.equal(delSync.ok, true);
        // Orphan body must be pruned from the internal store
        assert.equal(Object.keys(host.worlds[FAVORITE_ENTRIES_STORE_WORLD_NAME].entries).length, 0);

        // Undo restore brings body back into the internal store & strips inline content from index
        settings.favoriteEntries.push(removedSnapshot);
        const undoSync = await syncFavoriteStoreWithSettings(settings, { saveSettingsFn: () => {} });
        assert.equal(undoSync.ok, true);
        assert.equal(Object.keys(host.worlds[FAVORITE_ENTRIES_STORE_WORLD_NAME].entries).length, 1);
        assert.equal(Object.hasOwn(settings.favoriteEntries[0], 'content'), false);
        const restoredItems = extractFavoriteEntriesForStitch(settings, FAVORITE_GROUP_ALL, {
            contentMap: getFavoriteBodyLookup(),
        });
        assert.equal(restoredItems[0].content, 'Detailed body 1');
    } finally {
        host.restore();
    }
});

test('internal favorites store worldbook is hidden across host lists, classify, bindings, and token inspector', async () => {
    const host = createMockWorldStoreHost({
        [FAVORITE_ENTRIES_STORE_WORLD_NAME]: { entries: {} },
        NormalBook: { entries: {} },
    });
    try {
        assert.equal(isInternalPluginWorldbook(FAVORITE_ENTRIES_STORE_WORLD_NAME), true);
        assert.equal(isInternalPluginWorldbook('  __WBO_FAVORITES_STORE__  '), true);
        assert.equal(isInternalPluginWorldbook('NormalBook'), false);

        // Host list helpers hide internal store by default, expose only with includeInternal: true
        assert.deepEqual(getWorldNames(), ['NormalBook']);
        assert.deepEqual(getWorldNames([], { includeInternal: true }), [FAVORITE_ENTRIES_STORE_WORLD_NAME, 'NormalBook']);
        assert.deepEqual(await fetchWorldbookDirectoryNames(), ['NormalBook']);
        assert.deepEqual(await fetchWorldbookDirectoryNames({ includeInternal: true }), [FAVORITE_ENTRIES_STORE_WORLD_NAME, 'NormalBook']);
        assert.equal(getActiveGlobalWorldSet().has(FAVORITE_ENTRIES_STORE_WORLD_NAME), false);

        // Classification & binding indices skip internal book
        const bindingMap = buildCharacterBindingIndex({
            characters: [{
                avatar: 'hero.png',
                name: 'Hero',
                data: { extensions: { world: FAVORITE_ENTRIES_STORE_WORLD_NAME } },
            }],
            charLore: [{ name: 'hero', extraBooks: [FAVORITE_ENTRIES_STORE_WORLD_NAME, 'NormalBook'] }],
            cachedCharBindings: {},
        });
        assert.equal(bindingMap.has(FAVORITE_ENTRIES_STORE_WORLD_NAME), false);
        assert.equal(bindingMap.has('NormalBook'), true);

        const personaMap = buildPersonaBindingIndex({
            persona_descriptions: { p1: { lorebook: FAVORITE_ENTRIES_STORE_WORLD_NAME } },
            personas: { p1: 'User' },
        });
        assert.equal(personaMap.size, 0);

        const classified = classifyWorldbooks({
            worldNames: [FAVORITE_ENTRIES_STORE_WORLD_NAME, 'NormalBook'],
            bindingMap,
            personaMap,
            settings: normalizeSettings({}),
        });
        assert.equal(classified.byName.has(FAVORITE_ENTRIES_STORE_WORLD_NAME), false);
        assert.equal(classified.totalCount, 1);

        // Token Inspector skips internal book in both mounted books and activated snapshots
        const mounted = collectMountedWorldbooks({
            globalBooks: [FAVORITE_ENTRIES_STORE_WORLD_NAME, 'NormalBook'],
            currentCharacter: {
                avatar: 'hero.png',
                name: 'Hero',
                data: { extensions: { world: FAVORITE_ENTRIES_STORE_WORLD_NAME } },
            },
        });
        assert.deepEqual(mounted.map((b) => b.name), ['NormalBook']);

        const refs = extractActivatedWorldInfoRefs([
            { world: FAVORITE_ENTRIES_STORE_WORLD_NAME, uid: 0 },
            { world: 'NormalBook', uid: 2 },
        ]);
        assert.deepEqual(refs, [{ bookName: 'NormalBook', uid: '2' }]);
    } finally {
        host.restore();
    }
});

test('config export hydrates bodies from internal store and import writes store before stripping index', async () => {
    const sourceHost = createMockWorldStoreHost({});
    clearFavoriteStoreMemoryCache();
    try {
        const sourceSettings = normalizeSettings({
            favoriteEntries: [
                {
                    id: 'fav_exp',
                    sourceKind: 'worldbook',
                    sourceName: 'Origin',
                    sourceUid: '9',
                    title: 'Exported Rule',
                    content: '跨设备迁移正文内容',
                },
            ],
        });
        const mig = await ensureFavoriteStoreLoadedAndMigrated(sourceSettings, { saveSettingsFn: () => {} });
        assert.equal(mig.ok, true);
        assert.equal(Object.hasOwn(sourceSettings.favoriteEntries[0], 'content'), false);

        // Export hydrates full body into portable backup JSON
        const exported = await exportConfigDataWithFavorites(sourceSettings);
        assert.equal(exported.data.favoriteEntries[0].content, '跨设备迁移正文内容');
        const backupJson = JSON.stringify(exported);

        // Simulate a fresh device where internal store is empty
        sourceHost.restore();
        const targetHost = createMockWorldStoreHost({});
        clearFavoriteStoreMemoryCache();
        try {
            const targetSettings = normalizeSettings({ groups: [{ id: 'g_old', name: 'OldGroup', color: '#888888' }] });

            // Failure during store write aborts import cleanly without overwriting existing settings
            targetHost.setFlags({ writeFail: true });
            const failedImport = await importConfigDataWithFavorites(targetSettings, backupJson, { saveSettingsFn: () => {} });
            assert.equal(failedImport.ok, false);
            assert.equal(targetSettings.groups[0].id, 'g_old');
            assert.equal(targetSettings.favoriteEntries.length, 0);

            // Successful import writes store first, verifies readback, then keeps lightweight index
            targetHost.setFlags({ writeFail: false });
            const okImport = await importConfigDataWithFavorites(targetSettings, backupJson, { saveSettingsFn: () => {} });
            assert.equal(okImport.ok, true);
            assert.equal(okImport.migratedFavoritesCount, 1);
            assert.equal(targetSettings.favoriteEntries.length, 1);
            assert.equal(Object.hasOwn(targetSettings.favoriteEntries[0], 'content'), false);
            assert.match(String(targetSettings.favoriteEntries[0].storeUid), /^\d+$/);

            const extracted = extractFavoriteBodiesFromStorePayload(targetHost.worlds[FAVORITE_ENTRIES_STORE_WORLD_NAME]);
            assert.equal(extracted.byFavId.get('fav_exp'), '跨设备迁移正文内容');
        } finally {
            targetHost.restore();
        }
    } finally {
        sourceHost.restore();
    }
});

test('pure helpers and static red-line invariants hold (no startup pre-read, no localStorage, no forbidden APIs)', () => {
    const built = buildFavoriteStorePayload({
        favorites: [
            { id: 'f1', title: 'One', content: 'AAA' },
            { id: 'f2', title: 'Two', content: 'BBB', storeUid: '7' },
        ],
    });
    assert.equal(built.entryCount, 2);
    assert.equal(built.uidByFavId.get('f2'), '7');
    assert.equal(verifyFavoriteStoreReadback(built.payload, built.expectedByFavId).ok, true);
    assert.equal(verifyFavoriteStoreReadback({ entries: {} }, built.expectedByFavId).ok, false);

    const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const storeSrc = stripComments(fs.readFileSync('src/favorite-store.js', 'utf8'));
    const coreSrc = stripComments(fs.readFileSync('src/core/entry-favorites.js', 'utf8'));
    const indexSrc = stripComments(fs.readFileSync('index.js', 'utf8'));
    assert.doesNotMatch(storeSrc, /localStorage|indexedDB|scrollIntoView|execCommand|\bconfirm\(|\balert\(|\bprompt\(/);
    assert.doesNotMatch(coreSrc, /localStorage|indexedDB|scrollIntoView|execCommand|\bconfirm\(|\balert\(|\bprompt\(/);
    assert.doesNotMatch(indexSrc, /ensureFavoriteStoreLoadedAndMigrated|loadFavoriteStoreOnDemand/);
});

test('transient store read failure aborts sync before writing so existing externalized favorites are never overwritten', async () => {
    const initialStore = {
        entries: {
            0: {
                uid: 0,
                key: [],
                keysecondary: [],
                comment: 'Existing Fav',
                content: '已外置的宝贵正文',
                constant: false,
                selective: false,
                order: 100,
                position: 0,
                disable: true,
                extensions: { wboFavoriteId: 'fav_existing' },
            },
        },
    };
    const host = createMockWorldStoreHost({ [FAVORITE_ENTRIES_STORE_WORLD_NAME]: initialStore });
    clearFavoriteStoreMemoryCache();
    const origFetch = globalThis.fetch;
    try {
        globalThis.fetch = async (url, opts = {}) => {
            const path = String(url);
            if (path.includes('/api/worldinfo/get')) {
                return { ok: false, status: 503, json: async () => ({}) };
            }
            return origFetch(url, opts);
        };
        const settings = normalizeSettings({
            favoriteEntries: [
                {
                    id: 'fav_existing',
                    sourceKind: 'worldbook',
                    sourceName: 'Book',
                    sourceUid: '1',
                    storeUid: '0',
                    title: 'Existing Fav',
                },
                {
                    id: 'fav_new',
                    sourceKind: 'worldbook',
                    sourceName: 'Book',
                    sourceUid: '2',
                    title: 'New Fav',
                    content: '新收藏正文',
                },
            ],
        });
        const syncRes = await syncFavoriteStoreWithSettings(settings, { saveSettingsFn: () => {} });
        assert.equal(syncRes.ok, false);
        const editCalls = host.fetches.filter((f) => f.path.includes('/api/worldinfo/edit'));
        assert.equal(editCalls.length, 0, 'must not write store when existing externalized bodies cannot be read');
        assert.equal(host.worlds[FAVORITE_ENTRIES_STORE_WORLD_NAME].entries[0].content, '已外置的宝贵正文');
        assert.equal(settings.favoriteEntries[1].content, '新收藏正文');

        // Migration path also aborts without overwriting or stripping
        const migRes = await ensureFavoriteStoreLoadedAndMigrated(settings, { saveSettingsFn: () => {} });
        assert.equal(migRes.ok, false);
        assert.equal(host.fetches.filter((f) => f.path.includes('/api/worldinfo/edit')).length, 0);
        assert.equal(settings.favoriteEntries[1].content, '新收藏正文');
    } finally {
        host.restore();
    }
});

test('stitchEntriesCrossTypeDirect hydrates externalized favorites on demand from internal store when cache is cold', async () => {
    const host = createMockWorldStoreHost({
        [FAVORITE_ENTRIES_STORE_WORLD_NAME]: {
            entries: {
                4: {
                    uid: 4,
                    key: [],
                    keysecondary: [],
                    comment: 'Externalized Stitch Fav',
                    content: '来自内部存储书的完整缝合正文',
                    constant: false,
                    selective: false,
                    order: 100,
                    position: 0,
                    disable: true,
                    extensions: { wboFavoriteId: 'fav_stitch' },
                },
            },
        },
        TargetBook: { entries: {} },
    });
    clearFavoriteStoreMemoryCache();
    try {
        const settings = normalizeSettings({
            favoriteEntries: [
                {
                    id: 'fav_stitch',
                    sourceKind: 'worldbook',
                    sourceName: 'OriginBook',
                    sourceUid: '12',
                    storeUid: '4',
                    title: 'Externalized Stitch Fav',
                    constant: true,
                    keys: ['触发词'],
                },
            ],
        });
        globalThis.SillyTavern = {
            getContext: () => ({
                extensionSettings: { worldbook_organizer: settings },
                getWorldInfoNames: () => ['TargetBook', FAVORITE_ENTRIES_STORE_WORLD_NAME],
                saveSettingsDebounced: () => {},
            }),
        };
        const { stitchEntriesCrossTypeDirect } = await import('../src/host-preset.js');
        const res = await stitchEntriesCrossTypeDirect({
            sourceKind: 'favorites',
            sourceUids: ['fav_stitch'],
            targetKind: 'worldbook',
            targetName: 'TargetBook',
        });
        assert.equal(res.ok, true);
        assert.equal(res.summary.addedCount, 1);
        const writtenEntries = Object.values(host.worlds.TargetBook.entries);
        assert.equal(writtenEntries.length, 1);
        assert.equal(writtenEntries[0].content, '来自内部存储书的完整缝合正文');
        assert.equal(writtenEntries[0].comment, 'Externalized Stitch Fav');
        assert.deepEqual(writtenEntries[0].key, ['触发词']);
    } finally {
        host.restore();
    }
});

const legacyStoreName = '世界书使用优化插件 · 收藏库条目';
const legacyStore = {
    entries: { 7: { uid: 7, disable: true, content: '首行\r\n尾行  ', extensions: { wboFavoriteId: 'id-7', custom: 42 } } },
    custom: { retained: true },
};
function librarySettings() {
    return {
        favoriteEntryGroups: [{ id: 'g', name: '分组' }],
        favoriteEntries: [{ id: 'id-7', storeUid: '7', title: '材料', keys: ['词'], groupId: 'g',
            constant: false, secondaryKeys: ['次'], isPinned: true }],
        pinnedBooks: ['source'],
    };
}

for (const legacy of [legacyStoreName, '__wbo_favorites_store__']) {
    test('migrate ' + legacy + ' losslessly and list material without pin state', async t => {
        const host = createMockWorldStoreHost({ [legacy]: legacyStore });
        t.after(host.restore);
        const settings = librarySettings();
        const before = structuredClone(settings);
        const result = await listFavoriteLibraryEntries({ settings });
        assert.equal(result.ok, true);
        assert.equal(FAVORITE_ENTRIES_STORE_WORLD_NAME, '【世界书使用优化插件】收藏库条目');
        assert.deepEqual(host.worlds[FAVORITE_ENTRIES_STORE_WORLD_NAME], { ...legacyStore, name: FAVORITE_ENTRIES_STORE_WORLD_NAME });
        assert.equal(Object.hasOwn(host.worlds, legacy), false);
        assert.equal(result.items[0].content, legacyStore.entries[7].content);
        assert.deepEqual(result.groups, [{ id: '', name: '未分组', count: 0 }, { id: 'g', name: '分组', count: 1 }]);
        assert.equal(Object.hasOwn(result.items[0].rawEntry, 'isPinned'), false);
        assert.deepEqual(settings, before);
        const reads = host.fetches.length;
        await listFavoriteLibraryEntries({ settings });
        assert.equal(host.fetches.length, reads);
    });
}

test('a same-size corrupted readback never deletes the legacy book', async t => {
    const host = createMockWorldStoreHost({ [legacyStoreName]: legacyStore });
    t.after(host.restore);
    const fetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
        const res = await fetch(url, opts);
        if (url.endsWith('/edit')) host.worlds[FAVORITE_ENTRIES_STORE_WORLD_NAME].entries[7].content = '损坏';
        return res;
    };
    const result = await listFavoriteLibraryEntries({ settings: librarySettings() });
    assert.deepEqual(host.worlds[legacyStoreName], legacyStore);
    assert.equal(result.items[0].content, legacyStore.entries[7].content);
    assert.equal(host.fetches.some(f => f.path.endsWith('/delete')), false);
});

test('library append serializes batches, ignores same-body duplicates and reserves keys and UIDs', async t => {
    const target = { entries: { 0: { uid: 2, content: '原书', displayIndex: 9 } }, custom: { untouched: 1 } };
    const host = createMockWorldStoreHost({ target, [FAVORITE_ENTRIES_STORE_WORLD_NAME]: legacyStore });
    t.after(host.restore);
    const { items } = await listFavoriteLibraryEntries({ settings: librarySettings(), force: true });
    const prepared = await prepareFavoriteEntriesWrite({ entries: [...items, ...items], targetWorldbook: 'target' });
    assert.equal(prepared.addedCount, 1);
    assert.equal(prepared.duplicates.length, 1);
    const append = () => writeFavoriteEntriesToWorldbook({ entries: [...items, ...items], targetWorldbook: 'target', prepared });
    const results = await Promise.all([append(), append()]);
    assert.deepEqual(results.map(r => r.addedCount), [1, 0]);
    assert.equal(results[1].stale, true);
    const { entries, custom } = host.worlds.target;
    assert.deepEqual(custom, target.custom);
    assert.deepEqual(entries[0], target.entries[0]);
    assert.deepEqual(Object.keys(entries), ['0', '1']);
    assert.equal(entries[1].displayIndex, 10);
    assert.equal(entries[1].content, legacyStore.entries[7].content);
    assert.deepEqual(entries[1].key, items[0].rawEntry.key);
    assert.deepEqual(entries[1].keysecondary, items[0].rawEntry.keysecondary);
    assert.equal(entries[1].disable, false);
    assert.equal(entries[1].comment, items[0].title);
    assert.equal(host.fetches.filter(f => f.path.endsWith('/edit')).length, 1);
    assert.equal((await undoFavoriteEntriesWrite(results[0].undo)).removedCount, 1);
    assert.deepEqual(host.worlds.target, target);
});

test('aborted, missing, malformed and internal targets fail without edits', async t => {
    const host = createMockWorldStoreHost({});
    t.after(host.restore);
    const settings = librarySettings();
    assert.equal((await listFavoriteLibraryEntries({ settings, signal: AbortSignal.abort() })).ok, false);
    assert.equal((await listFavoriteLibraryEntries({ settings })).ok, false);
    for (const name of [legacyStoreName, FAVORITE_ENTRIES_STORE_WORLD_NAME, 'missing', '__wbo_favorites_store__']) {
        assert.equal((await writeFavoriteEntriesToWorldbook({ targetWorldbook: name, entries: [{ content: 'x' }] })).ok, false);
    }
    assert.equal((await writeFavoriteEntriesToWorldbook({ targetWorldbook: 'target', entries: [{}] })).ok, false);
    assert.equal(host.fetches.some(f => f.path.endsWith('/edit')), false);
});

test('cold sync resolves legacy bodies before writing newly starred material', async t => {
    const host = createMockWorldStoreHost({ [legacyStoreName]: legacyStore });
    t.after(host.restore);
    const settings = librarySettings();
    settings.favoriteEntries.push({ id: 'next', title: '新材料', content: '新正文' });
    const result = await syncFavoriteStoreWithSettings(settings, { saveSettingsFn() {} });
    assert.equal(result.ok, true);
    const { entries } = host.worlds[FAVORITE_ENTRIES_STORE_WORLD_NAME];
    assert.equal(entries[7].content, legacyStore.entries[7].content);
    assert.equal(Object.values(entries).some(e => e.content === '新正文'), true);
    assert.equal(host.worlds[legacyStoreName], undefined);
});

test('an unnamed empty response is writable only for an existing directory entry', async t => {
    const host = createMockWorldStoreHost({ empty: { entries: {} } });
    t.after(host.restore);
    const fetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => url.endsWith('/get')
        ? { ok: true, json: async () => ({ entries: {} }) } : fetch(url, opts);
    const append = targetWorldbook => writeFavoriteEntriesToWorldbook({ targetWorldbook, entries: [{ content: 'x' }] });
    assert.equal((await append('missing')).ok, false);
    assert.equal((await append('empty')).ok, true);
    assert.equal(host.worlds.empty.entries[0].content, 'x');
    assert.equal(Object.hasOwn(host.worlds, 'missing'), false);
});

test('a stale store UID cannot substitute the body of another favorite', async t => {
    const host = createMockWorldStoreHost({ [FAVORITE_ENTRIES_STORE_WORLD_NAME]: legacyStore });
    t.after(host.restore);
    const settings = librarySettings();
    settings.favoriteEntries[0].id = 'different';
    assert.equal((await listFavoriteLibraryEntries({ settings })).ok, false);
    assert.equal((await syncFavoriteStoreWithSettings(settings)).ok, false);
    assert.equal(host.fetches.some(f => f.path.endsWith('/edit')), false);
});
