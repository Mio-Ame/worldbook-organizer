import assert from 'node:assert/strict';
import test from 'node:test';
import {
    createDatabaseAutoGroupLoader,
    getDatabaseRuntimeCapabilities,
    getDatabaseRuntimeApi,
} from '../src/entry-groups/database-auto-group-runtime.js';
import { isDatabaseAutoGroupingEnabled } from '../src/entry-groups/database-auto-group-settings.js';

const makeApi = (patch = {}) => ({
    exportTableAsJson() { return {}; },
    importTableAsJson() { return Promise.resolve(true); },
    updateCell() { return Promise.resolve(true); },
    syncWorldbookEntries() { return Promise.resolve(true); },
    ...patch,
});

test('recognizes either install form from the shared public API method contract', () => {
    const api = makeApi();
    for (const installation of ['standard-extension', 'tavern-helper-script']) {
        const host = { AutoCardUpdaterAPI: api, installation };
        assert.equal(getDatabaseRuntimeApi(host), api, installation);
        assert.equal(getDatabaseRuntimeCapabilities(host).available, true, installation);
    }
});

test('rejects absent and invalid same-name API objects without calling methods', () => {
    let calls = 0;
    const invalid = [
        { AutoCardUpdaterAPI: makeApi({ exportTableAsJson: 'not a function' }) },
        { AutoCardUpdaterAPI: null },
        { AutoCardUpdaterAPI: {} },
        { AutoCardUpdaterAPI: { exportTableAsJson: 'yes' } },
        { AutoCardUpdaterAPI: makeApi({ updateCell: null }) },
        { AutoCardUpdaterAPI: makeApi({ syncWorldbookEntries: 7 }) },
    ];
    invalid.forEach((host) => {
        assert.equal(getDatabaseRuntimeApi(host), null);
        assert.equal(getDatabaseRuntimeCapabilities(host).available, false);
    });
    assert.equal(calls, 0, 'detection inspects method shapes without calling plugin APIs');
});

test('treats missing callback methods as a supported old API with manual refresh', () => {
    const host = { AutoCardUpdaterAPI: makeApi() };
    const capabilities = getDatabaseRuntimeCapabilities(host);
    assert.equal(capabilities.available, true);
    assert.equal(capabilities.tableUpdateCallbacks, false);
});

test('effective preference requires a detected runtime and preserves global and per-book values', () => {
    const host = { AutoCardUpdaterAPI: makeApi() };
    const settings = { databaseAutoGroupingEnabled: true, books: { optedOut: { databaseAutoGrouping: false } } };
    assert.equal(isDatabaseAutoGroupingEnabled(settings, 'A', {}, host), true);
    assert.equal(isDatabaseAutoGroupingEnabled(settings, 'optedOut', undefined, host), false);
    assert.equal(isDatabaseAutoGroupingEnabled({ ...settings, databaseAutoGroupingEnabled: false }, 'A', {}, host), false);
    assert.equal(isDatabaseAutoGroupingEnabled(settings, 'A', {}, {}), false);
});

test('lazy loader skips disabled requests, loads once, and rejects stale completion', async () => {
    let requests = 0;
    const module = { deriveDatabaseSections() {} };
    const loader = createDatabaseAutoGroupLoader({ loadModule: async () => { requests += 1; return module; } });
    assert.equal(await loader.loadWhen(() => false), null);
    assert.equal(requests, 0, 'disabled state has zero heavy-module requests');
    assert.equal(await loader.loadWhen(() => true), module);
    assert.equal(await loader.loadWhen(() => true), module);
    assert.equal(requests, 1, 'the active module is imported once');
    assert.equal(await loader.loadWhen(() => false), null, 'a later disable hides an already loaded module');

    let finishImport;
    let delayedRequests = 0;
    const delayed = createDatabaseAutoGroupLoader({ loadModule: () => {
        delayedRequests += 1;
        return new Promise((resolve) => { finishImport = resolve; });
    } });
    let stillEnabled = true;
    const pending = delayed.loadWhen(() => stillEnabled);
    await Promise.resolve();
    stillEnabled = false;
    finishImport(module);
    assert.equal(await pending, null, 'late import completion cannot reactivate a disabled feature');
    assert.equal(delayedRequests, 1);
});

test('R23-27 lazy database runtime protects only recognized entries in enabled books', async () => {
    const host = { AutoCardUpdaterAPI: makeApi() };
    const loader = createDatabaseAutoGroupLoader();
    const enabled = () => isDatabaseAutoGroupingEnabled({}, 'A', {}, host);
    const module = await loader.loadWhen(enabled);
    assert.ok(module.isReadOnlyDatabaseEntry({ uid: 0, rawComment: 'ACU-[scope]-总结条目1' }));
    assert.equal(module.isReadOnlyDatabaseEntry({ uid: 1, rawComment: '普通条目' }), false);
    delete host.AutoCardUpdaterAPI;
    assert.equal(await loader.loadWhen(enabled), null);
});
