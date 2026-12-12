import assert from 'node:assert/strict';
import test from 'node:test';
import { applyWorldbookTogglePlan } from '../src/entry-groups/host.js';

test('Map toggle waits for lazy classification before its final whole-book read', async () => {
    const previousFetch = globalThis.fetch;
    const previousST = globalThis.SillyTavern;
    const previousDatabaseApi = globalThis.AutoCardUpdaterAPI;
    const worldbook = { entries: {
        1: { uid: 1, comment: '普通记忆', key: ['ordinary'], keysecondary: [], content: 'ordinary row', disable: false },
    } };
    const extensionSettings = { worldbook_entry_groups: {
        databaseAutoGroupingEnabled: true,
        books: { DatabaseBook: { databaseAutoGrouping: true, groups: [], assignments: {} } },
    } };
    let databaseChangedDuringImport = false;
    let writeCount = 0;
    globalThis.SillyTavern = { getContext: () => ({ extensionSettings }) };
    globalThis.AutoCardUpdaterAPI = {
        get exportTableAsJson() {
            if (!databaseChangedDuringImport) {
                queueMicrotask(() => {
                    worldbook.entries[9] = {
                        uid: 9, comment: 'ACU-[scope]-总结条目1', key: ['new'], keysecondary: [],
                        content: 'added while classifier imports', disable: false,
                    };
                    databaseChangedDuringImport = true;
                });
            }
            return () => ({});
        },
        importTableAsJson() {},
        updateCell() {},
        syncWorldbookEntries() {},
    };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('/api/worldinfo/get')) return { ok: true, status: 200, json: async () => structuredClone(worldbook) };
        if (String(url).includes('/api/worldinfo/edit')) {
            writeCount += 1;
            Object.assign(worldbook, structuredClone(JSON.parse(init.body).data));
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        throw new Error(`Unexpected URL: ${url}`);
    };
    try {
        const result = await applyWorldbookTogglePlan('DatabaseBook', new Map([['1', true]]));
        assert.equal(databaseChangedDuringImport, true, 'the database row is inserted during first classifier load');
        assert.equal(result.ok, true);
        assert.equal(result.changedCount, 1);
        assert.equal(worldbook.entries['1'].disable, true, 'the requested ordinary row toggle is applied');
        assert.equal(worldbook.entries['9']?.content, 'added while classifier imports', 'the POST retains the third-party row added during the import window');
        assert.equal(writeCount, 1);
    } finally {
        globalThis.fetch = previousFetch;
        globalThis.SillyTavern = previousST;
        if (previousDatabaseApi === undefined) delete globalThis.AutoCardUpdaterAPI;
        else globalThis.AutoCardUpdaterAPI = previousDatabaseApi;
    }
});
