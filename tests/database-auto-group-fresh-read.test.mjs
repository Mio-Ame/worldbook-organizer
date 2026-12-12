import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeBookConfig } from '../src/entry-groups/core.js';
import { loadDatabaseAutoGroupBeforeFreshRead } from '../src/entry-groups/database-auto-group-fresh-read.js';

const makeApi = () => ({
    exportTableAsJson() {},
    importTableAsJson() {},
    updateCell() {},
    syncWorldbookEntries() {},
});

test('cancel after first classifier load performs no fresh read or config commit', async () => {
    const previousApi = globalThis.AutoCardUpdaterAPI;
    globalThis.AutoCardUpdaterAPI = makeApi();
    try {
        const settings = { databaseAutoGroupingEnabled: true, books: { A: {} } };
        let current = true;
        let resolveLoad;
        let loadStarted;
        const started = new Promise((resolve) => { loadStarted = resolve; });
        let reads = 0;
        let configWrites = 0;
        const pending = loadDatabaseAutoGroupBeforeFreshRead({
            worldName: 'A',
            getSettings: () => settings,
            normalizeBookConfig,
            isCurrent: () => current,
            peekModule: () => null,
            loadModule: async (isEnabled) => {
                assert.equal(isEnabled(), true);
                loadStarted();
                return new Promise((resolve) => { resolveLoad = resolve; });
            },
            readFresh: async () => { reads += 1; return { ok: true, summaries: [] }; },
        });
        await started;
        current = false;
        resolveLoad({ deriveDatabaseSections() {} });
        const prepared = await pending;
        if (prepared.status === 'ready') configWrites += 1;
        assert.equal(prepared.status, 'stale');
        assert.equal(reads, 0, 'closing while the lazy import is pending prevents the follow-up read');
        assert.equal(configWrites, 0, 'a stale apply cannot commit settings after the import await');
    } finally {
        if (previousApi === undefined) delete globalThis.AutoCardUpdaterAPI;
        else globalThis.AutoCardUpdaterAPI = previousApi;
    }
});

test('cached classifier avoids a load await and returns settings reread after the fresh read', async () => {
    const previousApi = globalThis.AutoCardUpdaterAPI;
    globalThis.AutoCardUpdaterAPI = makeApi();
    try {
        const settings = { databaseAutoGroupingEnabled: true, books: { A: { databaseAutoGrouping: true } } };
        const module = { deriveDatabaseSections() {} };
        let loads = 0;
        let reads = 0;
        const prepared = await loadDatabaseAutoGroupBeforeFreshRead({
            worldName: 'A',
            getSettings: () => settings,
            normalizeBookConfig,
            peekModule: () => module,
            loadModule: async () => { loads += 1; return module; },
            readFresh: async () => {
                reads += 1;
                settings.books.A.databaseAutoGrouping = false;
                return { ok: true, summaries: [{ uid: '1' }] };
            },
        });
        assert.equal(loads, 0, 'a cached classifier does not enter a module-load await');
        assert.equal(reads, 1);
        assert.equal(prepared.status, 'ready');
        assert.equal(prepared.databaseEnabled, false, 'the latest per-book setting is reread after the final host read');
        assert.equal(prepared.bookConfig.databaseAutoGrouping, false);
    } finally {
        if (previousApi === undefined) delete globalThis.AutoCardUpdaterAPI;
        else globalThis.AutoCardUpdaterAPI = previousApi;
    }
});

test('runtime-off paths skip classifier loading and keep the operation to its existing one read', async () => {
    const previousApi = globalThis.AutoCardUpdaterAPI;
    delete globalThis.AutoCardUpdaterAPI;
    try {
        const settings = { databaseAutoGroupingEnabled: true, books: { A: {} } };
        let loads = 0;
        let reads = 0;
        const prepared = await loadDatabaseAutoGroupBeforeFreshRead({
            worldName: 'A',
            getSettings: () => settings,
            normalizeBookConfig,
            peekModule: () => null,
            loadModule: async () => { loads += 1; return {}; },
            readFresh: async () => { reads += 1; return { ok: true, summaries: [] }; },
        });
        assert.equal(prepared.status, 'ready');
        assert.equal(prepared.databaseEnabled, false);
        assert.equal(loads, 0);
        assert.equal(reads, 1);
    } finally {
        if (previousApi === undefined) delete globalThis.AutoCardUpdaterAPI;
        else globalThis.AutoCardUpdaterAPI = previousApi;
    }
});
