import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the isolated Edge fixture suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp, sleep } = await load('cdp.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await import('./entry-groups-fixtures.mjs');
const { getServerState, openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

const exportMarker = (role, entryName) => `<!-- ACU_CUSTOM_TABLE_EXPORT_V1 ${JSON.stringify({
    version: 1,
    kind: 'custom_table_export',
    role,
    sheetKey: 'fixture-sheet',
    tableName: 'fixture-table',
    entryName,
})} -->`;

// R21 moved both preferences into Settings → Native. Exercise those actual controls.
async function databaseSettings(cdp, toggle = false) {
    await cdp.clickSelector('#weg-btn-settings');
    await cdp.clickSelector('#weg-settings-tab-native');
    if (toggle) await cdp.clickSelector('#weg-auto-database-grouping');
    const result = await cdp.evalFn(() => ({
        checked: document.querySelector('#weg-auto-database-grouping').checked,
        status: document.querySelector('#weg-database-auto-status').textContent,
    }));
    await cdp.clickSelector('#weg-submodal-host .weg-submodal-header [data-weg-sub-close="1"]');
    return result;
}

async function refreshState() {
    const runtime = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/database-auto-group-runtime.js');
    return runtime.readDatabaseAutoGroupingDiagnostic()?.refreshState;
}

async function waitReady(cdp) {
    await waitForCondition(cdp, async () => {
        const runtime = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/database-auto-group-runtime.js');
        return runtime.readDatabaseAutoGroupingDiagnostic()?.refreshState === 'ready';
    });
}

async function openEntryGrouping(cdp) {
    await cdp.clickSelector('.wbo-book-item .wbo-book-main');
    await cdp.clickSelector('.wbo-book-item [data-acc-extra="open-entry-groups"]');
}

async function waitForDatabaseCards(cdp, count) {
    await cdp.evalFn((expected) => { window.__expectedDatabaseCardCount = expected; }, count);
    await waitForCondition(cdp, () => document.querySelectorAll('#weg-body [data-weg-db-group]').length === window.__expectedDatabaseCardCount);
}

async function installDatabaseRuntimeApi(cdp, { callbacks = false } = {}) {
    await cdp.evalFn((withCallbacks) => {
        const api = {
            exportTableAsJson() { return {}; },
            importTableAsJson() { return Promise.resolve(true); },
            updateCell() { return Promise.resolve(true); },
            syncWorldbookEntries() { return Promise.resolve(true); },
        };
        const callbackSet = new Set();
        window.__databaseTableCallbacks = callbackSet;
        if (withCallbacks) {
            api.registerTableUpdateCallback = (callback) => { callbackSet.add(callback); window.__databaseLastCallback = callback; };
            api.unregisterTableUpdateCallback = (callback) => callbackSet.delete(callback);
            api.fire = (...args) => { for (const callback of [...callbackSet]) callback(...args); };
        }
        window.AutoCardUpdaterAPI = api;
    }, callbacks);
}

test('no runtime or invalid API loads zero classifier modules or database UI; runtime discovery is lifecycle-bound', { timeout: 45000 }, async () => {
    const bookName = '运行时探测书';
    const seed = createDefaultSeed({
        characters: [],
        worldbooks: { [bookName]: makeBook([
            makeEntry(0, { comment: 'ACU-[fixture]-总结条目1', content: 'saved database row' }),
            makeEntry(1, { comment: '普通条目', content: 'ordinary row' }),
        ]) },
        selected_world_info: [],
        pluginSettings: { autoScanNewCharacters: false, syncGreetingTags: false },
        extraPluginSettingsKey: { worldbook_entry_groups: { books: {} } },
    });
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { seed, viewport: VIEWPORTS.mobile });
        await openManager(cdp);
        const beforeEntryGroupsOpen = await getServerState(baseUrl);
        await openEntryGrouping(cdp);
        await waitForCondition(cdp, () => Boolean(document.querySelector('#weg-book-select')?.value));
        const absentState = await cdp.evalFn(async () => {
            const runtime = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/database-auto-group-runtime.js');
            const diagnostic = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter/diag-report.js');
            const report = JSON.parse(diagnostic.buildDiagnosticReport('dev'));
            return {
                moduleLoaded: Boolean(runtime.peekDatabaseAutoGroupModule()),
                heavyRequests: performance.getEntriesByType('resource').filter((item) => item.name.includes('/database-auto-group.js')).length,
                dbUiNodes: document.querySelectorAll('#weg-database-auto-control,#weg-set-database-auto-global,[data-weg-db-group]').length,
                callbackSize: window.__databaseTableCallbacks?.size || 0,
                diagnosticHasDatabase: Object.hasOwn(report, 'databaseAutoGrouping'),
            };
        });
        const baselineHostReads = await getServerState(baseUrl);
        assert.deepEqual(absentState, {
            moduleLoaded: false, heavyRequests: 0, dbUiNodes: 0, callbackSize: 0,
            diagnosticHasDatabase: false,
        },
            'no plugin API means no classifier request, startup, UI, callback, or plugin identity in diagnostics');
        assert.equal(baselineHostReads.metrics.worldGetCalls.length - beforeEntryGroupsOpen.metrics.worldGetCalls.length, 2,
            'the ordinary manager-to-entry-groups open path makes its two existing reads; detection adds no third read');

        await cdp.evalFn(() => { window.AutoCardUpdaterAPI = { exportTableAsJson: 'invalid same-name object' }; });
        await cdp.clickSelector('#weg-btn-refresh');
        await waitForCondition(cdp, () => document.querySelector('#weg-header-stats')?.textContent.includes('/ 2 条'));
        assert.deepEqual(await cdp.evalFn(async () => {
            const runtime = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/database-auto-group-runtime.js');
            return {
                loaded: Boolean(runtime.peekDatabaseAutoGroupModule()),
                requests: performance.getEntriesByType('resource').filter((item) => item.name.includes('/database-auto-group.js')).length,
                controls: document.querySelectorAll('#weg-database-auto-control,#weg-set-database-auto-global').length,
                derived: document.querySelectorAll('#weg-body [data-weg-db-group]').length,
            };
        }), { loaded: false, requests: 0, controls: 0, derived: 0 }, 'an invalid API shape stays inert after an ordinary refresh');
        assert.equal((await getServerState(baseUrl)).metrics.worldGetCalls.length, baselineHostReads.metrics.worldGetCalls.length + 1,
            'an invalid API adds no second database-specific read beyond the explicit manual refresh');

        await cdp.clickSelector('#weg-btn-close');
        await installDatabaseRuntimeApi(cdp);
        await cdp.evalFn(() => {
            const context = SillyTavern.getContext();
            context.extensionSettings.worldbook_entry_groups.databaseAutoGroupingEnabled = false;
        });
        await cdp.evalFn(async (name) => {
            const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
            await panel.openEntryGroupsModal({ worldName: name });
        }, bookName);
        await waitForCondition(cdp, () => document.querySelector('#weg-header-stats')?.textContent.includes('/ 2 条'));
        assert.deepEqual(await cdp.evalFn(async () => {
            const runtime = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/database-auto-group-runtime.js');
            return {
                loaded: Boolean(runtime.peekDatabaseAutoGroupModule()),
                requests: performance.getEntriesByType('resource').filter((item) => item.name.includes('/database-auto-group.js')).length,
                derived: document.querySelectorAll('#weg-body [data-weg-db-group]').length,
            };
        }), { loaded: false, requests: 0, derived: 0 }, 'a valid API with the global preference off does not load or render the classifier');
        await cdp.clickSelector('#weg-btn-settings');
        await cdp.clickSelector('#weg-settings-tab-native');
        await cdp.clickSelector('#weg-set-database-auto-global');
        await waitForCondition(cdp, () => document.querySelector('#weg-body [data-weg-db-group="db-summary"]'));
        await cdp.clickSelector('#weg-submodal-host .weg-submodal-header [data-weg-sub-close="1"]');
        assert.equal(await cdp.evalFn(refreshState), 'manual',
            'the shared valid API contract recognizes an older runtime without callback methods');
        const beforeManualRefresh = await getServerState(baseUrl);
        await cdp.evalFn((count) => { window.__expectedManualRefreshReads = count; }, beforeManualRefresh.metrics.worldGetCalls.length + 1);
        await cdp.clickSelector('#weg-btn-refresh');
        await waitForCondition(cdp, async () => {
            const state = await fetch('/__test/state').then((response) => response.json());
            return state.metrics.worldGetCalls.length === window.__expectedManualRefreshReads;
        });
        assert.equal((await getServerState(baseUrl)).metrics.worldEditCalls.length, 0);

        await installDatabaseRuntimeApi(cdp, { callbacks: true });
        await cdp.evalFn(async () => {
            const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
            await panel.refreshOpenModalBook({ silent: true });
        });
        await waitForCondition(cdp, () => window.__databaseTableCallbacks.size === 1);
        const retainedCallback = await cdp.evalFn(() => typeof window.__databaseLastCallback === 'function');
        const beforeRemoval = await getServerState(baseUrl);
        await cdp.evalFn(() => { window.AutoCardUpdaterAPI = undefined; });
        await cdp.evalFn(() => window.__databaseLastCallback());
        await cdp.evalFn(async () => {
            const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
            panel.handleEntryGroupsChatChanged();
        });
        await waitForCondition(cdp, () => !document.querySelector('#weg-database-auto-control')
            && !document.querySelector('#weg-body [data-weg-db-group]')
            && window.__databaseTableCallbacks.size === 0);
        const afterRemoval = await getServerState(baseUrl);
        assert.equal(afterRemoval.metrics.worldGetCalls.length, beforeRemoval.metrics.worldGetCalls.length,
            'removal cleanup clears the live view and listener without triggering a book reread');
        assert.equal(retainedCallback, true, 'fixture retained the former host callback to exercise cleanup');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('database groups are per-book, readonly, refreshable, and safe across UID/chat/book changes', async () => {
    const target = '数据库目标书';
    const other = '普通目标书';
    const savedOptOut = '已保存关闭书';
    const initialEntries = [
        makeEntry(0, { comment: '普通条目', key: ['普通触发'], content: 'ordinary body', disable: true }),
        makeEntry(1, { comment: 'ACU-[fixture]-总结条目: 周记', key: ['周记'], content: 'summary body' }),
        makeEntry(2, { comment: 'TavernDB-ACU-ImportantPersonsIndex: 人物索引', key: ['人物'], content: 'people body' }),
        makeEntry(3, { comment: 'TavernDB-ACU-OutlineTable: 索引', key: ['目录'], content: 'index body' }),
        makeEntry(4, { comment: exportMarker('main', '自定义数据'), key: ['自定义'], content: 'table body' }),
        makeEntry(5, { comment: 'TavernDB-ACU-WrapperStart', key: [], content: 'control body' }),
            makeEntry(6, { comment: '普通用户条目: 同名普通条目', key: ['散条'], content: 'ordinary same-name' }),
        makeEntry(7, { comment: 'ACU-[fixture]-总结条目: 手工归组', key: ['手工'], content: 'manual database row' }),
    ];
    const seed = createDefaultSeed({
        characters: [],
        worldbooks: { [target]: makeBook(initialEntries), [other]: makeBook([makeEntry(0, { comment: '另一本普通书' })]), [savedOptOut]: makeBook([makeEntry(0, { comment: '保留关闭选项' })]) },
        selected_world_info: [],
        pluginSettings: { autoScanNewCharacters: false, syncGreetingTags: false },
        extraPluginSettingsKey: {
            worldbook_entry_groups: {
                books: {
                    [target]: {
                        groups: [{ id: 'manual-db-group', name: '手工组', mode: 'normal' }],
                        assignments: { 7: 'manual-db-group' },
                    },
                [savedOptOut]: {
                    databaseAutoGrouping: false,
                    groups: [{ id: 'reset-me', name: '待重置组', mode: 'normal' }],
                    assignments: { 0: 'reset-me' },
                    pinnedEntryUids: ['0'],
                },
                },
            },
        },
    });
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { seed, viewport: VIEWPORTS.mobile });
        await installDatabaseRuntimeApi(cdp);
        await openManager(cdp);
        await openEntryGrouping(cdp);
        await waitForCondition(cdp, () => Boolean(document.querySelector('#weg-book-select')?.value));
        await cdp.evalFn((bookName) => {
            const select = document.querySelector('#weg-book-select');
            select.value = bookName;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, target);
        await waitForCondition(cdp, () => document.querySelector('#weg-book-select')?.value === '数据库目标书'
            && document.querySelector('#weg-header-stats')?.textContent.includes('/ 8 条'));
        assert.equal((await databaseSettings(cdp)).checked, true,
            'a book without a saved override inherits database auto grouping by default');
        await waitForDatabaseCards(cdp, 5);
        assert.equal(await cdp.evalFn(refreshState), 'manual',
            'a host without public table callbacks keeps the manual refresh route');
        const beforeLegacyRefresh = await getServerState(baseUrl);
        await cdp.clickSelector('#weg-btn-refresh');
        let legacyReadCount = (await getServerState(baseUrl)).metrics.worldGetCalls.length;
        for (let attempt = 0; attempt < 40 && legacyReadCount === beforeLegacyRefresh.metrics.worldGetCalls.length; attempt += 1) {
            await sleep(40);
            legacyReadCount = (await getServerState(baseUrl)).metrics.worldGetCalls.length;
        }
        assert.equal(legacyReadCount, beforeLegacyRefresh.metrics.worldGetCalls.length + 1,
            'manual refresh remains available when the public callback API is absent');
        assert.equal((await getServerState(baseUrl)).metrics.worldEditCalls.length, beforeLegacyRefresh.metrics.worldEditCalls.length);

        await installDatabaseRuntimeApi(cdp, { callbacks: true });
        const beforeEnable = await getServerState(baseUrl);
        await databaseSettings(cdp, true);
        await waitForDatabaseCards(cdp, 0);
        assert.equal(await cdp.evalFn(() => window.__databaseTableCallbacks.size), 0,
            'an explicit per-book opt-out unregisters the update callback');
        const afterOptOut = await getServerState(baseUrl);
        assert.equal(afterOptOut.metrics.worldGetCalls.length, beforeEnable.metrics.worldGetCalls.length,
            'disabling the selected book does not trigger another read');
        await databaseSettings(cdp, true);
        await waitForDatabaseCards(cdp, 5);
        await waitReady(cdp);
        assert.equal(await cdp.evalFn(refreshState), 'ready');
        assert.equal(await cdp.evalFn(() => window.__databaseTableCallbacks.size), 1);
        const enabledState = await getServerState(baseUrl);
        assert.equal(enabledState.metrics.worldEditCalls.length, beforeEnable.metrics.worldEditCalls.length,
            'enabling derived groups must not write a worldbook');

        const guardedPlan = await cdp.evalFn(async (bookName) => {
            const { applyWorldbookTogglePlan } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            const state = await fetch('/__test/state').then((response) => response.json());
            const entries = state.worldbooks[bookName].entries;
            const before = new Map(Object.values(entries).map((item) => [String(item.uid), Boolean(item.disable)]));
            const plan = new Map(['1', '2', '3', '4', '5'].map((uid) => [uid, !before.get(uid)]));
            plan.set('0', false);
            const result = await applyWorldbookTogglePlan(bookName, plan);
            return {
                changedCount: result.changedCount,
                changedUids: result.appliedChanges.map((change) => change.uid).sort(),
                beforeDatabaseStates: Object.fromEntries(['1', '2', '3', '4', '5'].map((uid) => [uid, before.get(uid)])),
            };
        }, target);
        assert.equal(guardedPlan.changedCount, 1,
            'fresh database/control rows are filtered inside the shared write lock while ordinary rows remain actionable');
        assert.deepEqual(guardedPlan.changedUids, ['0']);
        const guardedWriteState = await getServerState(baseUrl);
        const persistedEntries = Object.values(guardedWriteState.worldbooks[target].entries);
        const persistedDisabled = new Map(persistedEntries.map((item) => [String(item.uid), Boolean(item.disable)]));
        assert.deepEqual(Object.fromEntries(['1', '2', '3', '4', '5'].map((uid) => [uid, persistedDisabled.get(uid)])),
            guardedPlan.beforeDatabaseStates, 'a stale plan built before enabling the option cannot toggle derived/control entries');
        assert.equal(persistedDisabled.get('0'), false, 'ordinary entry retains the existing explicit toggle behavior');
        const allowedUserWriteCount = guardedWriteState.metrics.worldEditCalls.length;
        assert.equal(allowedUserWriteCount, enabledState.metrics.worldEditCalls.length + 1);

        await cdp.clickSelector('#weg-btn-settings');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#weg-set-database-auto-global')));
        await cdp.clickSelector('#weg-settings-tab-native');
        assert.equal(await cdp.evalFn(() => document.querySelector('#weg-set-database-auto-global')?.getAttribute('aria-checked')), 'true');
        const savedOverrideBeforeMasterOff = await cdp.evalFn(async (bookName) => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            return getSettings().books?.[bookName]?.databaseAutoGrouping;
        }, savedOptOut);
        assert.equal(savedOverrideBeforeMasterOff, false);
        const beforeMasterOff = await getServerState(baseUrl);
        await cdp.evalFn(() => { window.__staleMasterCallback = window.__databaseLastCallback; });
        await cdp.clickSelector('#weg-set-database-auto-global');
        await waitForCondition(cdp, () => document.querySelectorAll('#weg-body [data-weg-db-group]').length === 0
            && window.__databaseTableCallbacks.size === 0);
        assert.deepEqual(await cdp.evalFn(() => ({
            enabled: document.querySelector('#weg-database-auto-control').dataset.enabled,
            localChecked: document.querySelector('#weg-auto-database-grouping').checked,
            localDisabled: document.querySelector('#weg-auto-database-grouping').disabled,
        })), { enabled: 'false', localChecked: true, localDisabled: true },
        'the master switch pauses an inherited-on book while preserving its single-book preference');
        await sleep(240);
        const savedOverrideWhileMasterOff = await cdp.evalFn(async (bookName) => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            return getSettings().books?.[bookName]?.databaseAutoGrouping;
        }, savedOptOut);
        assert.equal(savedOverrideWhileMasterOff, false, 'the master switch leaves an existing single-book false untouched');
        const afterMasterOff = await getServerState(baseUrl);
        assert.equal(afterMasterOff.metrics.worldGetCalls.length, beforeMasterOff.metrics.worldGetCalls.length,
            'turning the master switch off cancels pending refreshes without reading the worldbook');
        assert.equal(afterMasterOff.metrics.worldEditCalls.length, beforeMasterOff.metrics.worldEditCalls.length,
            'changing the master switch never writes worldbook entries');
        await cdp.evalFn(() => window.__staleMasterCallback());
        await sleep(240);
        assert.equal((await getServerState(baseUrl)).metrics.worldGetCalls.length, beforeMasterOff.metrics.worldGetCalls.length,
            'a callback retained before master disable stays inert');
        await cdp.clickSelector('#weg-submodal-host .weg-submodal-header [data-weg-sub-close="1"]');
        await waitForCondition(cdp, () => !document.querySelector('#weg-submodal-host [role="dialog"][aria-label="条目分组设置"]'));
        await cdp.clickSelector('.weg-batch-toggle');
        await cdp.clickSelector('#weg-body [data-weg-entry-row="1"]');
        assert.match(await cdp.evalFn(() => document.querySelector('[data-weg-stage-bar] .weg-footer-status').textContent), /已选\s*1\s*条/);
        await cdp.clickSelector('#weg-btn-settings');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#weg-set-database-auto-global')));
        await cdp.clickSelector('#weg-set-database-auto-global');
        await waitForDatabaseCards(cdp, 5);
        assert.match(await cdp.evalFn(() => document.querySelector('[data-weg-stage-bar] .weg-footer-status').textContent), /已选\s*0\s*条/,
            'turning grouping back on removes newly derived UIDs from the batch selection count');
        await waitForCondition(cdp, () => window.__databaseTableCallbacks.size === 1);
        await waitReady(cdp);
        const savedOverrideAfterMasterOn = await cdp.evalFn(async (bookName) => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            return getSettings().books?.[bookName]?.databaseAutoGrouping;
        }, savedOptOut);
        assert.equal(savedOverrideAfterMasterOn, false, 're-enabling the master switch restores per-book overrides');
        const afterMasterOn = await getServerState(baseUrl);
        assert.equal(afterMasterOn.metrics.worldGetCalls.length, beforeMasterOff.metrics.worldGetCalls.length + 1,
            're-enabling the master switch refreshes only the selected book once');
        await cdp.clickSelector('#weg-submodal-host .weg-submodal-header [data-weg-sub-close="1"]');
        await waitForCondition(cdp, () => !document.querySelector('#weg-submodal-host [role="dialog"][aria-label="条目分组设置"]'));
        await cdp.clickSelector('[data-weg-stage-bar] [data-weg-footer-action="exit-batch"]');

        const collapsedDefaults = await cdp.evalFn(() => [...document.querySelectorAll('#weg-body [data-weg-db-group]')].map((section) => ({
            id: section.dataset.wegDbGroup,
            expanded: section.querySelector('[data-weg-db-collapse]')?.getAttribute('aria-expanded'),
            rows: section.querySelectorAll('.weg-db-derived-row').length,
            list: Boolean(section.querySelector('.weg-db-derived-list')),
        })));
        assert.deepEqual(collapsedDefaults.map((item) => item.id), ['db-summary', 'db-people', 'db-index', 'db-custom', 'db-control']);
        for (const item of collapsedDefaults) {
            assert.equal(item.expanded, 'false', `${item.id} should default collapsed`);
            assert.equal(item.rows, 0, `${item.id} derived rows stay hidden until expanded`);
            assert.equal(item.list, false, `${item.id} starts without a rendered list`);
        }
        for (const item of collapsedDefaults) {
            await cdp.clickSelector(`[data-weg-db-collapse="${item.id}"]`);
        }
        await waitForCondition(cdp, () => [...document.querySelectorAll('#weg-body [data-weg-db-group]')]
            .every((section) => section.querySelector('[data-weg-db-collapse]')?.getAttribute('aria-expanded') === 'true'));

        const { status } = await databaseSettings(cdp);
        const firstView = await cdp.evalFn(() => {
            const body = document.querySelector('#weg-body');
            const sections = [...body.querySelectorAll('[data-weg-db-group]')];
            const targetSection = body.querySelector('[data-weg-db-group="db-summary"]');
            const head = targetSection?.querySelector('[data-weg-db-collapse]');
            const firstRow = targetSection?.querySelector('.weg-db-derived-row');
            const rect = (el) => {
                const value = el.getBoundingClientRect();
                return { top: value.top, right: value.right, bottom: value.bottom, width: value.width, height: value.height };
            };
            return {
                groups: sections.map((section) => ({
                    id: section.dataset.wegDbGroup,
                    count: Number(section.querySelector('.weg-db-derived-count')?.textContent || 0),
                    rows: section.querySelectorAll('.weg-db-derived-row').length,
                    protectedRows: section.querySelectorAll('.weg-db-derived-row[data-weg-readonly="true"]').length,
                    writableHooks: section.querySelectorAll('[data-weg-group-toggle],[data-weg-group-batch],[data-weg-entry-row],[data-weg-entry-toggle],[data-weg-entry-menu],[data-weg-entry-drag]').length,
                })),
                manualDatabaseRows: body.querySelectorAll('[data-weg-group-card="manual-db-group"] [data-weg-entry-row="7"]').length,
                ordinarySameNameRows: body.querySelectorAll('[data-weg-group-card="__ungrouped__"] [data-weg-entry-row="6"]').length,
                summaryHead: rect(head),
                firstRow: rect(firstRow),
                bodyRect: rect(body),
                viewport: { width: innerWidth, height: innerHeight },
            };
        });
        assert.deepEqual(firstView.groups.map(({ id }) => id), ['db-summary', 'db-people', 'db-index', 'db-custom', 'db-control']);
        for (const group of firstView.groups) {
            assert.equal(group.count, group.rows, `${group.id} header count must match actual rendered book rows`);
            assert.equal(group.protectedRows, group.rows);
            assert.equal(group.writableHooks, 0, `${group.id} must not expose entry/group write controls`);
        }
        assert.equal(firstView.manualDatabaseRows, 1, 'manually grouped database entries stay in their real group');
        assert.equal(firstView.ordinarySameNameRows, 1, 'generic title alone must not be classified');
        assert.ok(firstView.summaryHead.right <= firstView.viewport.width + 1
            && firstView.summaryHead.width > 0 && firstView.bodyRect.width <= firstView.viewport.width + 1,
        'mobile section heading stays inside the viewport width');
        assert.doesNotMatch(status, /fixture|table|scope/i, 'status text must not reveal marker identifiers');
        assert.match(status, /已识别 \d+ 条/);
        assert.doesNotMatch(status, /表格更新回调已连接/, 'status uses normal-user sync wording');
        const databaseDiagnostic = await cdp.evalFn(async () => {
            const { buildDiagnosticReport } = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter/diag-report.js');
            const report = JSON.parse(buildDiagnosticReport('dev'));
            return { value: report.databaseAutoGrouping, keys: Object.keys(report.databaseAutoGrouping || {}).sort() };
        });
        assert.deepEqual(databaseDiagnostic, {
            value: { enabled: true, recognizedCount: 4, refreshState: 'ready' },
            keys: ['enabled', 'recognizedCount', 'refreshState'],
        }, 'dev diagnostics expose only the approved enable/count/refresh aggregates');

        const scanPreview = await cdp.evalFn(async ([targetBook, otherBook]) => {
            const base = '/scripts/extensions/third-party/worldbook-organizer/src/';
            const [{ scanWorldbooksForEntryGroups }, host, database] = await Promise.all([
                import(`${base}entry-groups/bulk-auto-group.js`),
                import(`${base}entry-groups/host.js`),
                import(`${base}entry-groups/database-auto-group.js`),
            ]);
            const settings = host.getSettings();
            const result = await scanWorldbooksForEntryGroups([targetBook, otherBook], {
                bookConfigs: settings.books,
                strategy: 'keyword',
                customRules: [{ group: '回归扫描', keywords: ['条目'] }],
                onlyUngrouped: false,
            });
            const proposals = result.plans.get(targetBook) || [];
            window.__databaseScanPreview = structuredClone(proposals);
            const fresh = await host.loadWorldbookSummariesUncached(targetBook);
            return proposals.map((proposal) => database.filterDatabaseGroupProposals(
                [proposal], fresh.summaries,
                settings.books?.[targetBook]?.assignments || {}, { enabled: true },
            )[0]?.uids || []);
        }, [target, other]);
        assert.deepEqual(scanPreview, [['0', '6']],
            'full-library scan omits derived/control rows and respects manually grouped database rows');

        const previewBookState = await getServerState(baseUrl);
        const previewMutation = structuredClone(previewBookState.worldbooks[target]);
        Object.values(previewMutation.entries).find((row) => String(row.uid) === '6').comment = 'ACU-[fixture]-总结条目1';
        await fetch(`${baseUrl}/__test/mutate`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addWorldbook: { name: target, data: previewMutation } }),
        });
        const appliedPreview = await cdp.evalFn(async (bookName) => {
            const base = '/scripts/extensions/third-party/worldbook-organizer/src/';
            const [host, database, core] = await Promise.all([
                import(`${base}entry-groups/host.js`),
                import(`${base}entry-groups/database-auto-group.js`),
                import(`${base}entry-groups/core.js`),
            ]);
            const settings = host.getSettings();
            const oldConfig = core.normalizeBookConfig(settings.books?.[bookName]);
            const fresh = await host.loadWorldbookSummariesUncached(bookName);
            const preview = window.__databaseScanPreview || [];
            const safe = database.filterDatabaseGroupProposals(preview, fresh.summaries, oldConfig.assignments, {
                enabled: oldConfig.databaseAutoGrouping,
            });
            const next = core.applyAutoGroupProposals(oldConfig, safe);
            return { safeUids: safe.flatMap(({ uids }) => uids), assigned6: next.assignments['6'] || null };
        }, target);
        assert.deepEqual(appliedPreview.safeUids, ['0'], 'apply-time fresh classification removes a row that became readonly after preview');
        assert.equal(appliedPreview.assigned6, null, 'apply-time validation does not persist the changed database row');
        const restoredPreviewBook = structuredClone(previewMutation);
        Object.values(restoredPreviewBook.entries).find((row) => String(row.uid) === '6').comment = '普通用户条目: 同名普通条目';
        await fetch(`${baseUrl}/__test/mutate`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addWorldbook: { name: target, data: restoredPreviewBook } }),
        });

        const beforeBulkFixture = await getServerState(baseUrl);
        const originalOtherBook = structuredClone(beforeBulkFixture.worldbooks[other]);
        const scanTargetBook = structuredClone(beforeBulkFixture.worldbooks[target]);
        const scanOtherBook = structuredClone(beforeBulkFixture.worldbooks[other]);
        Object.values(scanTargetBook.entries).find((row) => String(row.uid) === '6').comment = 'A_SCAN: 普通条目';
        Object.values(scanOtherBook.entries).find((row) => String(row.uid) === '0').comment = 'B_SCAN: 普通条目';
        await fetch(`${baseUrl}/__test/mutate`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addWorldbook: { name: target, data: scanTargetBook } }),
        });
        await fetch(`${baseUrl}/__test/mutate`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addWorldbook: { name: other, data: scanOtherBook } }),
        });
        await cdp.evalFn(async () => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            const settings = getSettings();
            window.__databaseReviewOriginalSchemes = structuredClone(settings.autoGroupSchemes);
            settings.autoGroupSchemes = [{ id: 'database-apply-review', name: '数据库应用复审', rules: [
                { group: 'A自动分组', keywords: ['A_SCAN'] },
                { group: 'B自动分组', keywords: ['B_SCAN'] },
            ] }];
        });
        const beforeScanApplyConfig = await cdp.evalFn(async ([targetBook, otherBook]) => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            const books = getSettings().books;
            return {
                a: structuredClone(books?.[targetBook] || null),
                b: structuredClone(books?.[otherBook] || null),
            };
        }, [target, other]);
        await cdp.clickSelector('#weg-btn-auto-detect');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#weg-detect-strategy')));
        await cdp.evalFn(() => {
            const select = document.querySelector('#weg-detect-strategy');
            select.value = 'custom:database-apply-review';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await cdp.clickSelector('#weg-detect-scan-all');
        await waitForCondition(cdp, () => document.querySelector('#weg-detect-preview-book option')
            && document.querySelector('#weg-detect-preview-book option:last-child')
            && document.querySelector('#weg-detect-apply-btn')?.textContent.includes('(2)'));
        assert.deepEqual(await cdp.evalFn(() => [...document.querySelectorAll('#weg-detect-preview-book option')].map((option) => option.value)),
            [target, other], 'the A/B apply fixture scans both books and retains their checked proposals');
        await cdp.clickSelector('#weg-detect-back');
        const afterPreApplyCancel = await cdp.evalFn(async ([targetBook, otherBook]) => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            const books = getSettings().books;
            return {
                a: structuredClone(books?.[targetBook] || null),
                b: structuredClone(books?.[otherBook] || null),
            };
        }, [target, other]);
        assert.deepEqual(afterPreApplyCancel, beforeScanApplyConfig,
            'canceling after the scan but before Apply creates no settings assignments or groups');

        await cdp.clickSelector('#weg-detect-scan-all');
        await waitForCondition(cdp, () => document.querySelector('#weg-detect-preview-book option')
            && document.querySelector('#weg-detect-preview-book option:last-child')
            && document.querySelector('#weg-detect-apply-btn')?.textContent.includes('(2)'));
        await cdp.evalFn((bookName) => {
            const nativeFetch = window.fetch.bind(window);
            window.__databaseBulkApplyHold = { bookName, release: null, aborted: false, signal: null };
            window.__nativeFetchBeforeBulkApply = nativeFetch;
            window.fetch = (input, init = {}) => {
                let requestName = '';
                try { requestName = JSON.parse(init.body || '{}').name || ''; } catch { /* not worldbook JSON */ }
                if (String(input).includes('/api/worldinfo/get') && requestName === bookName && window.__databaseBulkApplyHold) {
                    return new Promise((resolve, reject) => {
                        const hold = window.__databaseBulkApplyHold;
                        const abort = () => {
                            hold.aborted = true;
                            reject(new DOMException('fixture request aborted', 'AbortError'));
                        };
                        hold.signal = init.signal || null;
                        if (hold.signal?.aborted) abort();
                        else hold.signal?.addEventListener('abort', abort, { once: true });
                        hold.release = () => {
                            hold.signal?.removeEventListener('abort', abort);
                            nativeFetch(input, init).then(resolve, reject);
                        };
                    });
                }
                return nativeFetch(input, init);
            };
        }, other);
        const worldEditsBeforeBulkApply = (await getServerState(baseUrl)).metrics.worldEditCalls.length;
        await cdp.clickSelector('#weg-detect-apply-btn');
        await waitForCondition(cdp, () => typeof window.__databaseBulkApplyHold?.release === 'function');
        const stateBeforeSlowBookRelease = await cdp.evalFn(async ([targetBook, otherBook]) => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            const books = getSettings().books;
            const aConfig = books?.[targetBook];
            const aGroup = aConfig?.groups?.find((group) => group.name === 'A自动分组');
            return {
                assignedA: aConfig?.assignments?.['6'] || null,
                groupA: aGroup?.id || null,
                groupBExists: Boolean(books?.[otherBook]?.groups?.some((group) => group.name === 'B自动分组')),
            };
        }, [target, other]);
        assert.deepEqual(stateBeforeSlowBookRelease, { assignedA: null, groupA: null, groupBExists: false });
        const targetChangedDuringSlowB = await getServerState(baseUrl);
        const targetWithNewDatabaseMarker = structuredClone(targetChangedDuringSlowB.worldbooks[target]);
        Object.values(targetWithNewDatabaseMarker.entries).find((row) => String(row.uid) === '6').comment = 'ACU-[fixture]-总结条目1';
        await fetch(`${baseUrl}/__test/mutate`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addWorldbook: { name: target, data: targetWithNewDatabaseMarker } }),
        });
        await cdp.clickSelector('#weg-submodal-host .weg-submodal-header [data-weg-sub-close="1"]');
        await waitForCondition(cdp, () => document.querySelector('#weg-submodal-host')?.hidden === true);
        await waitForCondition(cdp, () => window.__databaseBulkApplyHold?.aborted === true);
        await cdp.evalFn(() => { window.fetch = window.__nativeFetchBeforeBulkApply; window.__databaseBulkApplyHold = null; });
        await sleep(80);
        assert.deepEqual(await cdp.evalFn(() => {
            const modal = document.querySelector('.weg-modal');
            return [modal.dataset.wegStageCount, !!modal.querySelector('.weg-group-card')];
        }), ['1', true], 'only A is staged after interruption');
        await cdp.clickSelector('[data-weg-footer-action="save"]');
        await waitForCondition(cdp, () => document.querySelector('.weg-modal').dataset.wegStageError.includes('只读'));
        assert.equal(await cdp.evalFn(() => document.querySelector('.weg-modal').dataset.wegStageCount), '1');
        assert.equal((await getServerState(baseUrl)).metrics.worldEditCalls.length, worldEditsBeforeBulkApply,
            'the full-library settings apply never writes worldbook entry data');
        await cdp.clickSelector('[data-weg-footer-action="undo"]');
        const afterPartialUndo = await cdp.evalFn(async (bookName) => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            const config = getSettings().books?.[bookName];
            return {
                assignment6: config?.assignments?.['6'] || null,
                manualAssignment7: config?.assignments?.['7'] || null,
                groupNames: config?.groups?.map((group) => group.name) || [],
            };
        }, target);
        assert.equal(afterPartialUndo.assignment6, null, 'A can be undone after readonly conflict');
        assert.equal(afterPartialUndo.manualAssignment7, 'manual-db-group', 'undo preserves the preexisting manual database group');
        assert.equal(afterPartialUndo.groupNames.includes('A自动分组'), false);
        const targetRestoreAfterBulk = structuredClone(targetWithNewDatabaseMarker);
        Object.values(targetRestoreAfterBulk.entries).find((row) => String(row.uid) === '6').comment = '普通用户条目: 同名普通条目';
        await fetch(`${baseUrl}/__test/mutate`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addWorldbook: { name: target, data: targetRestoreAfterBulk } }),
        });
        await fetch(`${baseUrl}/__test/mutate`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addWorldbook: { name: other, data: originalOtherBook } }),
        });
        await cdp.evalFn(async () => {
            const host = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            host.getSettings().autoGroupSchemes = window.__databaseReviewOriginalSchemes;
            host.saveSettings();
            const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
            await panel.refreshOpenModalBook({ silent: true });
        });
        await waitForDatabaseCards(cdp, 5);

        await cdp.clickSelector('[data-weg-db-collapse="db-summary"]');
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-weg-db-collapse="db-summary"]').getAttribute('aria-expanded')), 'false');
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-weg-db-group="db-summary"] .weg-db-derived-list')), null);
        await cdp.clickSelector('[data-weg-db-collapse="db-summary"]');
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('[data-weg-db-group="db-summary"] .weg-db-derived-row').length), 1);

        await cdp.evalFn(() => {
            const search = document.querySelector('#weg-search-input');
            search.value = '普通条目';
            search.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => document.querySelector('#weg-search-clear')?.hidden === false && document.querySelector('#weg-body [data-weg-entry-row="0"]'));
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('#weg-body [data-weg-db-group]').length), 0,
            'search only shows matching entries and keeps the normal selection row usable');
        await cdp.evalFn(() => {
            const search = document.querySelector('#weg-search-input');
            search.value = '';
            search.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForDatabaseCards(cdp, 5);
        await cdp.clickSelector('.weg-batch-toggle');
        await cdp.clickSelector('[data-weg-group-batch="__ungrouped__"]');
        assert.equal(await cdp.evalFn(() => document.querySelector('.weg-footer-status').textContent.trim()), '已选 2 条',
            'ungrouped bulk selection excludes the four derived memory entries and control metadata');
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-weg-stage-bar] [data-weg-footer-action="batch-move"]').disabled), false);
        await cdp.clickSelector('[data-weg-footer-action="exit-batch"]');

        await cdp.clickSelector('.weg-batch-toggle');
        await cdp.clickSelector('[data-weg-entry-row="0"]');
        await cdp.clickSelector('[data-weg-footer-action="batch-move"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('[aria-label="移动条目到分组"]')));
        await cdp.evalFn((bookName) => {
            const nativeFetch = window.fetch.bind(window);
            window.__databaseMoveFetchHold = { release: null };
            window.__nativeFetchBeforeDbMove = nativeFetch;
            window.fetch = (input, init = {}) => {
                let name = '';
                try { name = JSON.parse(init.body || '{}').name || ''; } catch { /* not worldbook JSON */ }
                if (String(input).includes('/api/worldinfo/get') && name === bookName && window.__databaseMoveFetchHold) {
                    return new Promise((resolve, reject) => {
                        window.__databaseMoveFetchHold.release = () => nativeFetch(input, init).then(resolve, reject);
                    });
                }
                return nativeFetch(input, init);
            };
        }, target);
        await cdp.clickSelector('[data-weg-move-target="manual-db-group"]');
        await waitForCondition(cdp, () => typeof window.__databaseMoveFetchHold?.release === 'function');
        const beforeMoveMutation = await getServerState(baseUrl);
        const changedBeforeMove = structuredClone(beforeMoveMutation.worldbooks[target]);
        Object.values(changedBeforeMove.entries).find((row) => String(row.uid) === '0').comment = 'ACU-[fixture]-总结条目1';
        await fetch(`${baseUrl}/__test/mutate`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addWorldbook: { name: target, data: changedBeforeMove } }),
        });
        await cdp.evalFn(() => window.__databaseMoveFetchHold.release());
        await cdp.evalFn(() => { window.fetch = window.__nativeFetchBeforeDbMove; window.__databaseMoveFetchHold = null; });
        await waitForCondition(cdp, () => !document.querySelector('[aria-label="移动条目到分组"]'));
        const batchMoveState = await cdp.evalFn(async (bookName) => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            const config = getSettings().books?.[bookName];
            return { assignment0: config?.assignments?.['0'] || null, groups: config?.groups?.map(({ id }) => id) || [] };
        }, target);
        assert.equal(batchMoveState.assignment0, null, 'batch move rechecks selected rows against the latest readonly database set');
        assert.deepEqual(batchMoveState.groups, ['manual-db-group'], 'a skipped readonly row does not create or mutate a group');
        const restoreMoveBook = structuredClone(changedBeforeMove);
        Object.values(restoreMoveBook.entries).find((row) => String(row.uid) === '0').comment = '普通条目';
        await fetch(`${baseUrl}/__test/mutate`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addWorldbook: { name: target, data: restoreMoveBook } }),
        });

        const beforeTableUpdate = await getServerState(baseUrl);
        const rebuiltEntries = initialEntries.map((row) => row.uid === 1
            ? makeEntry(101, { comment: 'ACU-[fixture]-总结条目: 重建后的周记', key: ['周记2'], content: 'new summary body' })
            : row);
        await fetch(`${baseUrl}/__test/mutate`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addWorldbook: { name: target, data: makeBook(rebuiltEntries) } }),
        });
        await cdp.evalFn(() => window.AutoCardUpdaterAPI.fire({ tableName: 'sensitive-table-name' }));
        await waitForCondition(cdp, () => document.querySelector('[data-weg-db-group="db-summary"] .weg-db-derived-title')?.textContent.includes('重建后的周记'));
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('[data-weg-db-group="db-summary"] .weg-db-derived-row').length), 1,
            'UID rebuild reclassifies from the persisted marker without duplicate view groups');
        const afterTableUpdate = await getServerState(baseUrl);
        assert.ok(afterTableUpdate.metrics.worldGetCalls.length > beforeTableUpdate.metrics.worldGetCalls.length,
            'table callback re-reads only through the explicit selected-book path');
        assert.equal(afterTableUpdate.metrics.worldEditCalls.length, beforeTableUpdate.metrics.worldEditCalls.length,
            'table callback is a read hint, not a persistence signal');

        const beforeChatChange = await getServerState(baseUrl);
        await cdp.evalFn(async (bookName) => {
            const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
            const nativeFetch = window.__nativeFetchBeforeDbChat = window.fetch.bind(window);
            window.__databaseChatFetchHolds = [];
            window.fetch = (input, init = {}) => {
                if (!String(input).includes('/api/worldinfo/get') || JSON.parse(init.body || '{}').name !== bookName) return nativeFetch(input, init);
                return new Promise((resolve, reject) => {
                    const first = !window.__databaseChatFetchHolds.length;
                    window.__databaseChatFetchHolds.push(() => nativeFetch(input, init).then(async response => {
                        if (!first) return resolve(response);
                        // WHY: Switch after shared fetch settles, before summaries can publish.
                        const payload = await response.json();
                        const entries = payload.entries;
                        Object.defineProperty(payload, 'entries', { configurable: true, get() {
                            Object.defineProperty(payload, 'entries', { value: entries });
                            panel.handleEntryGroupsChatChanged();
                            return entries;
                        } });
                        resolve({ ok: response.ok, json: async () => payload });
                    }).catch(reject));
                });
            };
            panel.handleEntryGroupsChatChanged();
        }, target);
        await waitForCondition(cdp, () => window.__databaseChatFetchHolds.length === 1);
        await cdp.evalFn(() => window.__databaseChatFetchHolds[0]());
        await waitForCondition(cdp, () => window.__databaseChatFetchHolds.length === 2);
        await sleep(40);
        assert.equal(await cdp.evalFn(refreshState), 'refreshing',
            'an earlier delayed response for the same book cannot complete a newer chat generation');
        await cdp.evalFn(() => window.__databaseChatFetchHolds[1]());
        await cdp.evalFn(() => { window.fetch = window.__nativeFetchBeforeDbChat; window.__databaseChatFetchHolds = null; });
        await waitReady(cdp);
        assert.ok((await getServerState(baseUrl)).metrics.worldGetCalls.length > beforeChatChange.metrics.worldGetCalls.length);
        assert.equal((await getServerState(baseUrl)).metrics.worldEditCalls.length, beforeChatChange.metrics.worldEditCalls.length);

        const busyWriteSetup = await cdp.evalFn((bookName) => {
            const nativeFetch = window.fetch.bind(window);
            window.__nativeFetchBeforeBusyWrite = nativeFetch;
            window.__databaseBusyWriteHold = { bookName, release: null };
            window.fetch = (input, init = {}) => {
                let requestName = '';
                try { requestName = JSON.parse(init.body || '{}').name || ''; } catch { /* ignore non-JSON requests */ }
                if (String(input).includes('/api/worldinfo/edit') && requestName === bookName && window.__databaseBusyWriteHold) {
                    return new Promise((resolve, reject) => {
                        window.__databaseBusyWriteHold.release = () => nativeFetch(input, init).then(resolve, reject);
                    });
                }
                return nativeFetch(input, init);
            };
            return Boolean(document.querySelector('[data-weg-entry-toggle="0"]'));
        }, target);
        assert.equal(busyWriteSetup, true);
        await cdp.clickSelector('[data-weg-entry-toggle="0"]');
        await waitForCondition(cdp, () => typeof window.__databaseBusyWriteHold?.release === 'function');
        const readsDuringBusyWrite = (await getServerState(baseUrl)).metrics.worldGetCalls.length;
        await cdp.evalFn(async () => {
            const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
            panel.handleEntryGroupsChatChanged();
        });
        assert.equal(await cdp.evalFn(refreshState), 'refreshing',
            'a chat refresh requested while an ordinary toggle owns the writer is retained as pending');
        await cdp.evalFn(() => window.__databaseBusyWriteHold.release());
        await cdp.evalFn(() => { window.fetch = window.__nativeFetchBeforeBusyWrite; window.__databaseBusyWriteHold = null; });
        let readsAfterBusyWrite = (await getServerState(baseUrl)).metrics.worldGetCalls.length;
        for (let attempt = 0; attempt < 50 && readsAfterBusyWrite !== readsDuringBusyWrite + 1; attempt += 1) {
            await sleep(40);
            readsAfterBusyWrite = (await getServerState(baseUrl)).metrics.worldGetCalls.length;
        }
        assert.equal(readsAfterBusyWrite, readsDuringBusyWrite + 1, 'one deferred read follows the held toggle write');
        await waitReady(cdp);
        await sleep(240);
        assert.equal((await getServerState(baseUrl)).metrics.worldGetCalls.length, readsDuringBusyWrite + 1,
            'the deferred chat refresh runs exactly once after the write and leaves refreshing state');
        const expectedWritesAfterBusyToggle = (await getServerState(baseUrl)).metrics.worldEditCalls.length;
        assert.equal(expectedWritesAfterBusyToggle, allowedUserWriteCount + 1,
            'the held ordinary-entry toggle is the only additional explicit write in this scenario');

        const failedRefresh = await cdp.evalFn(async (bookName) => {
            const nativeFetch = window.fetch.bind(window);
            window.fetch = (input, init = {}) => {
                let name = '';
                try { name = JSON.parse(init.body || '{}').name || ''; } catch { /* not worldbook JSON */ }
                if (String(input).includes('/api/worldinfo/get') && name === bookName) {
                    return Promise.resolve(new Response('{"error":"fixture"}', { status: 500, headers: { 'Content-Type': 'application/json' } }));
                }
                return nativeFetch(input, init);
            };
            try {
                const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
                return (await panel.refreshOpenModalBook({ silent: true }))?.status;
            } finally { window.fetch = nativeFetch; }
        }, target);
        assert.equal(failedRefresh, 'error');
        assert.equal(await cdp.evalFn(refreshState), 'error',
            'a resolved host read failure remains an error instead of being reported ready');
        await cdp.evalFn(async () => {
            const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
            await panel.refreshOpenModalBook({ silent: true });
        });
        await waitReady(cdp);

        await cdp.evalFn(() => { window.__databaseStaleCallback = window.__databaseLastCallback; });
        await databaseSettings(cdp, true);
        await waitForCondition(cdp, () => document.querySelectorAll('#weg-body [data-weg-db-group]').length === 0);
        assert.equal(await cdp.evalFn(() => window.__databaseTableCallbacks.size), 0, 'turning the per-book option off unregisters the callback');
        await databaseSettings(cdp, true);
        await waitForDatabaseCards(cdp, 5);
        assert.equal(await cdp.evalFn(() => window.__databaseTableCallbacks.size), 1);
        const readsBeforeStaleCallback = (await getServerState(baseUrl)).metrics.worldGetCalls.length;
        await cdp.evalFn(() => window.__databaseStaleCallback());
        await sleep(240);
        assert.equal((await getServerState(baseUrl)).metrics.worldGetCalls.length, readsBeforeStaleCallback,
            'a callback retained across disable and re-enable does not refresh the selected book');

        const race = await cdp.evalFn((bookName) => {
            const nativeFetch = window.fetch.bind(window);
            window.__nativeFetchBeforeDbRace = nativeFetch;
            window.__databaseFetchHold = { bookName, release: null };
            window.fetch = (input, init = {}) => {
                let requestName = '';
                try { requestName = JSON.parse(init.body || '{}').name || ''; } catch { /* ignore non-JSON requests */ }
                if (String(input).includes('/api/worldinfo/get') && requestName === bookName && window.__databaseFetchHold) {
                    return new Promise((resolve, reject) => {
                        window.__databaseFetchHold.release = () => nativeFetch(input, init).then(resolve, reject);
                    });
                }
                return nativeFetch(input, init);
            };
            return true;
        }, target);
        assert.equal(race, true);
        await cdp.evalFn(() => {
            import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js')
                .then((panel) => { void panel.refreshOpenModalBook({ silent: true }); });
        });
        await waitForCondition(cdp, () => typeof window.__databaseFetchHold?.release === 'function');
        await cdp.evalFn((bookName) => {
            const select = document.querySelector('#weg-book-select');
            select.value = bookName;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, other);
        await waitForCondition(cdp, () => document.querySelector('#weg-book-select')?.value === '普通目标书'
            && document.querySelector('#weg-header-stats')?.textContent.includes('/ 1 条'));
        await cdp.evalFn(() => window.__databaseFetchHold.release());
        await cdp.evalFn(() => { window.fetch = window.__nativeFetchBeforeDbRace; window.__databaseFetchHold = null; });
        await sleep(80);
        assert.equal((await databaseSettings(cdp)).checked, true);
        assert.deepEqual(await cdp.evalFn(() => ({
            selected: document.querySelector('#weg-book-select').value,
            enabled: SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books?.[document.querySelector('#weg-book-select').value]?.databaseAutoGrouping !== false,
            dbSections: document.querySelectorAll('#weg-body [data-weg-db-group]').length,
            callbacks: window.__databaseTableCallbacks.size,
        })), { selected: other, enabled: true, dbSections: 0, callbacks: 1 }, 'ordinary books inherit the default without creating empty database sections, and late A responses do not leak');

        await cdp.evalFn((bookName) => {
            const select = document.querySelector('#weg-book-select');
            select.value = bookName;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, target);
        await waitForDatabaseCards(cdp, 5);
        assert.equal((await databaseSettings(cdp)).checked, true,
            'the per-book option survives switching and reopening the selected book');
        const saved = await getServerState(baseUrl);
        assert.equal(saved.metrics.worldEditCalls.length, expectedWritesAfterBusyToggle,
            'classification, table and chat refresh paths add zero host writes after the explicit ordinary-entry toggles');
        assert.equal(await cdp.evalFn(() => window.__databaseTableCallbacks.size), 1);
        await cdp.clickSelector('#weg-btn-close');
        await waitForCondition(cdp, () => window.__databaseTableCallbacks.size === 0);
        const getCountAtClose = (await getServerState(baseUrl)).metrics.worldGetCalls.length;
        await cdp.evalFn(() => window.__databaseLastCallback());
        await sleep(240);
        assert.equal((await getServerState(baseUrl)).metrics.worldGetCalls.length, getCountAtClose,
            'a retained callback cannot refresh after modal close');
        await cdp.evalFn(async (bookName) => {
            const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
            await panel.openEntryGroupsModal({ worldName: bookName });
        }, other);
        await waitForCondition(cdp, () => Boolean(document.querySelector('#weg-book-select')));
        const beforeBookOptOutSave = await getServerState(baseUrl);
        await cdp.evalFn((bookName) => {
            const select = document.querySelector('#weg-book-select');
            select.value = bookName;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, other);
        await waitForCondition(cdp, () => document.querySelector('#weg-book-select')?.value === '普通目标书');
        assert.equal((await databaseSettings(cdp)).checked, true);
        await databaseSettings(cdp, true);
        assert.equal((await databaseSettings(cdp)).checked, false);
        assert.equal(await cdp.evalFn(async (bookName) => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            return getSettings().books?.[bookName]?.databaseAutoGrouping;
        }, other), false, 'the user choice is stored as an explicit false');
        const afterBookOptOutSave = await getServerState(baseUrl);
        assert.equal(afterBookOptOutSave.metrics.worldEditCalls.length, beforeBookOptOutSave.metrics.worldEditCalls.length,
            'changing the per-book preference does not write entries');
        let persistedSettingsSaveCalls = afterBookOptOutSave.metrics.settingsSaveCalls;
        for (let attempt = 0; attempt < 40 && persistedSettingsSaveCalls <= beforeBookOptOutSave.metrics.settingsSaveCalls; attempt += 1) {
            await sleep(50);
            persistedSettingsSaveCalls = (await getServerState(baseUrl)).metrics.settingsSaveCalls;
        }
        assert.ok(persistedSettingsSaveCalls > beforeBookOptOutSave.metrics.settingsSaveCalls,
            'the explicit opt-out is persisted to extension settings');
        await cdp.clickSelector('#weg-btn-close');
        await waitForCondition(cdp, () => window.__databaseTableCallbacks.size === 0);
        // Start a fresh tab against the same persisted server state, matching resetAndBoot.
        await cdp.resetPage();
        await cdp.setViewport(VIEWPORTS.mobile);
        await cdp.navigate(baseUrl);
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-wand-entry')));
        await installDatabaseRuntimeApi(cdp);
        await cdp.evalFn(async (bookName) => {
            const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
            await panel.openEntryGroupsModal({ worldName: bookName });
        }, other);
        await waitForCondition(cdp, () => Boolean(document.querySelector('#weg-book-select')));
        await cdp.evalFn((bookName) => {
            const select = document.querySelector('#weg-book-select');
            select.value = bookName;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, other);
        await waitForCondition(cdp, () => document.querySelector('#weg-book-select')?.value === '普通目标书');
        assert.equal((await databaseSettings(cdp)).checked, false,
            'the explicit opt-out survives closing the panel and refreshing SillyTavern');
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('#weg-body [data-weg-db-group]').length), 0);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('resetting groups and pins preserves an explicit database opt-out through undo', async () => {
    const bookName = '重置回归书';
    const seed = createDefaultSeed({
        characters: [],
        worldbooks: { [bookName]: makeBook([makeEntry(0, { comment: '普通条目' })]) },
        selected_world_info: [],
        pluginSettings: { autoScanNewCharacters: false, syncGreetingTags: false },
        extraPluginSettingsKey: {
            worldbook_entry_groups: {
                books: {
                    [bookName]: {
                        databaseAutoGrouping: false,
                        groups: [{ id: 'reset-me', name: '待重置组', mode: 'normal' }],
                        assignments: { 0: 'reset-me' },
                        pinnedEntryUids: ['0'],
                    },
                },
            },
        },
    });
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { seed, viewport: VIEWPORTS.mobile });
        await installDatabaseRuntimeApi(cdp);
        await openManager(cdp);
        await openEntryGrouping(cdp);
        await waitForCondition(cdp, () => Boolean(document.querySelector('#weg-book-select')));
        await cdp.evalFn((name) => {
            const select = document.querySelector('#weg-book-select');
            select.value = name;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, bookName);
        await waitForCondition(cdp, () => document.querySelector('#weg-book-select')?.value === '重置回归书'
            && document.querySelector('#weg-header-stats')?.textContent.includes('/ 1 条'));
        assert.equal((await databaseSettings(cdp)).checked, false);
        assert.deepEqual(await cdp.evalFn(async () => {
            const runtime = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/database-auto-group-runtime.js');
            return {
                loaded: Boolean(runtime.peekDatabaseAutoGroupModule()),
                requests: performance.getEntriesByType('resource').filter((item) => item.name.includes('/database-auto-group.js')).length,
                derived: document.querySelectorAll('#weg-body [data-weg-db-group]').length,
                callbacks: window.__databaseTableCallbacks.size,
            };
        }), { loaded: false, requests: 0, derived: 0, callbacks: 0 },
        'an explicit per-book opt-out suppresses classifier loading and callbacks even while the shared API is present');
        await cdp.clickSelector('#weg-btn-settings');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#weg-set-clear-book')));
        await cdp.clickSelector('#weg-settings-tab-reset');
        await cdp.clickSelector('#weg-set-clear-book');
        await waitForCondition(cdp, () => !document.querySelector('#weg-submodal-host [role="dialog"][aria-label="条目分组设置"]'));
        const resetState = await cdp.evalFn(async (name) => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            const config = getSettings().books?.[name];
            return { enabled: config?.databaseAutoGrouping, groups: config?.groups?.length || 0, pins: config?.pinnedEntryUids?.length || 0 };
        }, bookName);
        assert.deepEqual(resetState, { enabled: false, groups: 1, pins: 1 }, 'reset has not persisted');
        assert.equal(await cdp.evalFn(() => !!document.querySelector('[data-weg-group-card="reset-me"]')), false);
        await cdp.clickSelector('[data-weg-stage-bar] [data-weg-footer-action="undo"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-weg-group-card="reset-me"]'));
        const undoPreference = await cdp.evalFn(async (name) => {
            const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
            return getSettings().books?.[name]?.databaseAutoGrouping;
        }, bookName);
        assert.equal(undoPreference, false, 'undo restores the group without re-enabling database auto grouping');
        await cdp.clickSelector('#weg-btn-settings');
        await cdp.clickSelector('#weg-settings-tab-reset');
        await cdp.clickSelector('#weg-set-clear-book');
        await cdp.clickSelector('[data-weg-footer-action="save"]');
        await waitForCondition(cdp, () => !document.querySelector('.weg-modal.has-staged-changes'));
        assert.deepEqual(await cdp.evalFn(name => {
            const b = SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books[name];
            return [b.databaseAutoGrouping, b.groups.length, b.pinnedEntryUids.length];
        }, bookName), [false, 0, 0]);
        assert.deepEqual((await getServerState(baseUrl)).metrics.worldEditCalls, [], 'reset/undo only modify organizer settings');
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
