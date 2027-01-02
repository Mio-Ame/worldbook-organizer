import assert from 'node:assert/strict';
import test from 'node:test';
import {
    classifyDatabaseEntry,
    isReadOnlyDatabaseEntry,
    deriveDatabaseSections,
    filterDatabaseGroupProposals,
    filterDatabaseMovableUids,
    filterDatabaseTogglePlan,
    preserveDatabaseReadonlySlots,
    renderDatabaseSectionHtml,
} from '../src/entry-groups/database-auto-group.js';
import {
    createDatabaseTableUpdateBinding,
    mergeDatabaseAutoGroupingUndoConfig,
    readDatabaseAutoGroupingDiagnostic,
    setDatabaseAutoGroupingDiagnostic,
} from '../src/entry-groups/database-auto-group-runtime.js';
import { cloneBookConfig, computeGroupTogglePlan, isBookConfigEmpty, normalizeBookConfig, normalizeSettings } from '../src/entry-groups/core.js';
import { isDatabaseAutoGroupingEnabled } from '../src/entry-groups/database-auto-group-settings.js';

const entry = (uid, rawComment) => ({ uid: String(uid), rawComment, title: rawComment, keys: [], disabled: false });
const marker = (role, patch = {}) => `<!-- ACU_CUSTOM_TABLE_EXPORT_V1 ${JSON.stringify({
    version: 1, kind: 'custom_table_export', role, sheetKey: 'sheet-key', tableName: 'table-name', entryName: 'entry-name', ...patch,
})} -->`;

test('classifies only complete database markers and validates the structured export marker', () => {
    assert.equal(classifyDatabaseEntry(entry('1', 'TavernDB-ACU-OutlineTable: lore')), 'index');
    assert.equal(classifyDatabaseEntry(entry('2', 'ACU-[scope]-总结条目: saved')), 'summary');
    // 2026-12-18: unscoped default summary families now match by their strict Chinese boundary.
    assert.equal(classifyDatabaseEntry(entry('3', '总结条目: unscoped saved summary')), 'summary');
    assert.equal(classifyDatabaseEntry({ ...entry('body-only', '普通书名'), content: 'TavernDB-ACU-OutlineTable: not a saved marker' }), null);
    assert.equal(classifyDatabaseEntry(entry('4', 'TavernDB-ACU-OutlineTableFake: unrelated')), null);
    assert.equal(classifyDatabaseEntry(entry('5', marker('main'))), 'custom');
    assert.equal(classifyDatabaseEntry(entry('6', marker('row'))), 'custom');
    assert.equal(classifyDatabaseEntry(entry('7', marker('index'))), 'index');
    assert.equal(classifyDatabaseEntry(entry('8', marker('wrapper_before'))), 'control');
    assert.equal(classifyDatabaseEntry(entry('9', marker('main', { version: 2 }))), null);
    assert.equal(classifyDatabaseEntry(entry('10', marker('main', { kind: 'config' }))), null);
    assert.equal(classifyDatabaseEntry(entry('11', marker('other-role'))), null);
    assert.equal(classifyDatabaseEntry(entry('12', marker('main', { tableName: ' ' }))), null);
});

test('keeps known memory families distinct from control metadata', () => {
    for (const name of [
        'TavernDB-ACU-WrapperStart', 'TavernDB-ACU-WrapperEnd', 'TavernDB-ACU-MemoryStart',
        'TavernDB-ACU-MemoryEnd', 'TavernDB-ACU-PersonsHeader', 'TavernDB-ACU-AgentWorldbookConfig',
        'TavernDB-ACU-AgentWorldbookSnapshot', 'TavernDB-ACU-AgentFinalGenerationGreenlights',
    ]) assert.equal(classifyDatabaseEntry(entry(name, name)), 'control', name);
    assert.equal(classifyDatabaseEntry(entry('people', 'TavernDB-ACU-ImportantPersonsIndex: roster')), 'people');
    assert.equal(classifyDatabaseEntry(entry('readable', 'TavernDB-ACU-ReadableDataTable: rows')), 'custom');
    assert.equal(classifyDatabaseEntry(entry('custom', 'TavernDB-ACU-CustomExport: rows')), 'custom');
    assert.equal(classifyDatabaseEntry(entry('agent-near-match', 'TavernDB-ACU-AgentMyConfigNotes')), null);
    assert.equal(classifyDatabaseEntry(entry('agent-suffix-near-match', 'TavernDB-ACU-AgentWorldbookConfigNotes')), null);
    assert.equal(classifyDatabaseEntry(entry('exact-agent-control', 'TavernDB-ACU-AgentWorldbookConfig: enabled')), 'control');
    assert.equal(classifyDatabaseEntry(entry('numbered-summary', 'ACU-[scope]-总结条目1')), 'summary');
    assert.equal(classifyDatabaseEntry(entry('numbered-summary-suffix', 'ACU-[scope]-总结条目12-周记')), 'summary');
    assert.equal(classifyDatabaseEntry(entry('numbered-small-summary', 'ACU-[scope]-小总结条目2')), 'summary');
    assert.equal(classifyDatabaseEntry(entry('numbered-people', 'ACU-[scope]-重要人物条目1')), 'people');
    // 2026-12-18: users without data-isolation prefixes keep their numbered summary family.
    assert.equal(classifyDatabaseEntry(entry('unscoped-numbered-summary', '总结条目1')), 'summary');
});

test('derives stable readonly sections without overriding manual assignments or duplicating rebuilt UIDs', () => {
    const rows = [
        entry('summary-old', 'ACU-[scope]-总结条目: week 1'),
        entry('manual', 'ACU-[scope]-总结条目: manually grouped'),
        entry('people', 'ACU-[scope]-重要人物条目: only scoped'),
        entry('index', 'TavernDB-ACU-OutlineTable: outline'),
        entry('control', 'TavernDB-ACU-WrapperStart'),
        entry('ordinary', '普通用户笔记: same name only'),
    ];
    const assignments = { manual: 'existing-human-group' };
    const first = deriveDatabaseSections(rows, assignments);
    assert.deepEqual(first.sections.map(({ id, entries }) => [id, entries.map(({ uid }) => uid)]), [
        ['db-summary', ['summary-old']], ['db-people', ['people']], ['db-index', ['index']], ['db-control', ['control']],
    ]);
    assert.deepEqual([...first.readOnlyUids].sort(), ['control', 'index', 'people', 'summary-old']);
    assert.equal(first.classifiedCount, 3);
    assert.equal(first.controlCount, 1);

    const rebuilt = deriveDatabaseSections(rows.map((row) => ({ ...row, uid: `fresh-${row.uid}` })), {
        'fresh-manual': 'existing-human-group',
    });
    assert.equal(rebuilt.sections[0].entries[0].uid, 'fresh-summary-old');
    assert.equal(rebuilt.sections.reduce((total, section) => total + section.entries.length, 0), 4);
    assert.equal(rebuilt.readOnlyUids.size, 4);
});

test('filters derived and control UIDs from toggle plans while preserving ordinary and manually grouped rows', () => {
    const rows = [
        entry('derived', 'ACU-[scope]-总结条目: unassigned'),
        entry('manual', 'ACU-[scope]-总结条目: assigned'),
        entry('control', 'TavernDB-ACU-MemoryStart'),
        entry('ordinary', 'Ordinary title'),
    ];
    const assignments = { manual: 'existing-group' };
    const plan = new Map([['derived', true], ['manual', true], ['control', true], ['ordinary', true]]);
    assert.deepEqual([...filterDatabaseTogglePlan(plan, rows, assignments)], [['manual', true], ['ordinary', true]]);
    assert.deepEqual([...filterDatabaseTogglePlan(plan, rows, assignments, { enabled: false })], [...plan]);
});

test('keeps ordinary and manually grouped memory linked in one radio group', () => {
    const rows = [
        { ...entry('derived', 'ACU-[scope]-总结条目1'), disabled: false, isPureBanner: false },
        { ...entry('manual', 'ACU-[scope]-重要人物条目1'), disabled: false, isPureBanner: false },
        { ...entry('control', 'TavernDB-ACU-WrapperStart'), disabled: false, isPureBanner: false },
        { ...entry('ordinary', '普通条目'), disabled: false, isPureBanner: false },
    ];
    const config = normalizeBookConfig({
        databaseAutoGrouping: true,
        groups: [{ id: 'shared', name: '共享组', mode: 'radio' }],
        assignments: { manual: 'shared', ordinary: 'shared' },
    });
    const plan = computeGroupTogglePlan(rows, config, 'shared', false);
    assert.deepEqual([...filterDatabaseTogglePlan(plan, rows, config.assignments)], [['manual', true], ['ordinary', true]]);
});

test('revalidates auto-group previews and batch-move selections against current UIDs and markers', () => {
    const current = [
        entry('rebuilt', 'ACU-[scope]-总结条目1'),
        entry('control', 'TavernDB-ACU-WrapperStart'),
        entry('manual', 'TavernDB-ACU-ImportantPersonsIndex: roster'),
        entry('ordinary', '普通条目'),
    ];
    const assignments = { manual: 'manual-group' };
    const preview = [{ id: 'preview', checked: true, uids: ['stale', 'rebuilt', 'control', 'manual', 'ordinary'] }];
    const validated = filterDatabaseGroupProposals(preview, current, assignments, { enabled: true });
    assert.deepEqual(validated, [{ ...preview[0], uids: ['ordinary'] }],
        'stale/read-only rows disappear and an existing manual database assignment keeps priority');
    const onlyUngrouped = filterDatabaseGroupProposals(preview, current, assignments, { enabled: true, onlyUngrouped: true });
    assert.deepEqual(onlyUngrouped, [{ ...preview[0], uids: ['ordinary'] }]);
    assert.deepEqual(filterDatabaseMovableUids(preview[0].uids, current, assignments, { enabled: true }), ['manual', 'ordinary']);
});

test('keeps readonly database entries in their original slots when a normal row is reordered', () => {
    assert.deepEqual(
        preserveDatabaseReadonlySlots(['a', 'derived-db', 'b', 'control-db'], ['b', 'derived-db', 'a', 'control-db'],
            new Set(['derived-db', 'control-db'])),
        ['b', 'derived-db', 'a', 'control-db'],
    );
    assert.deepEqual(preserveDatabaseReadonlySlots(['a', 'b'], [], new Set(['b'])), []);
});

test('renders derived rows without writable group/entry controls and persists only the per-book preference', () => {
    const html = renderDatabaseSectionHtml({ id: 'db-summary', name: '数据库 · 纪要与总结', entries: [
        entry('sensitive uid', '<summary & note>'),
    ] });
    assert.match(html, /data-weg-db-collapse="db-summary"/);
    assert.match(html, /data-weg-readonly="true"/);
    assert.match(html, /data-weg-read-uid="sensitive uid"/);
    assert.match(html, /&lt;summary &amp; note&gt;/);
    assert.doesNotMatch(html, /data-weg-group-(?:toggle|menu|batch)|data-weg-entry-(?:row|toggle|menu|drag)/);

    const enabled = normalizeBookConfig({ databaseAutoGrouping: true });
    assert.equal(enabled.databaseAutoGrouping, true);
    assert.equal(isBookConfigEmpty(enabled), false);
    assert.equal(cloneBookConfig(enabled).databaseAutoGrouping, true);
    assert.equal(normalizeBookConfig({ assignments: { virtualUid: 'db-summary' } }).assignments.virtualUid, undefined);
});

test('defaults database grouping on for new and legacy settings', () => {
    assert.equal(normalizeSettings({}).databaseAutoGroupingEnabled, true);
    assert.equal(normalizeSettings({ version: 2 }).databaseAutoGroupingEnabled, true);
    assert.equal(normalizeSettings({ databaseAutoGroupingEnabled: false }).databaseAutoGroupingEnabled, false);
});

test('uses one effective setting rule for global disable and inherited or explicit per-book values', () => {
    const runtime = { AutoCardUpdaterAPI: {
        exportTableAsJson() {}, importTableAsJson() {}, updateCell() {}, syncWorldbookEntries() {},
    } };
    const settings = normalizeSettings({ books: {
        inherited: {},
        optedOut: { databaseAutoGrouping: false },
        explicitOn: { databaseAutoGrouping: true },
    } });
    assert.equal(isDatabaseAutoGroupingEnabled(settings, '', undefined, runtime), false, 'no selected worldbook never enables derived grouping');
    assert.equal(isDatabaseAutoGroupingEnabled(settings, '  ', { databaseAutoGrouping: true }, runtime), false);
    assert.equal(isDatabaseAutoGroupingEnabled(settings, 'inherited', undefined, runtime), true);
    assert.equal(isDatabaseAutoGroupingEnabled(settings, 'optedOut', undefined, runtime), false);
    assert.equal(isDatabaseAutoGroupingEnabled(settings, 'explicitOn', undefined, runtime), true);
    settings.databaseAutoGroupingEnabled = false;
    assert.equal(isDatabaseAutoGroupingEnabled(settings, 'inherited', undefined, runtime), false);
    assert.equal(isDatabaseAutoGroupingEnabled(settings, 'explicitOn', undefined, runtime), false);
    settings.databaseAutoGroupingEnabled = true;
    assert.equal(isDatabaseAutoGroupingEnabled(settings, 'optedOut', undefined, runtime), false,
        'turning the master switch back on preserves the explicit single-book opt-out');
});
test('keeps an absent per-book setting inherited instead of normalizing it to false', () => {
    const normalized = normalizeBookConfig({});
    assert.equal(Object.hasOwn(normalized, 'databaseAutoGrouping'), false);
    assert.equal(isBookConfigEmpty(normalized), true);
});

test('preserves explicit per-book false through clone, settings normalization, and empty-config cleanup', () => {
    const explicitOff = normalizeBookConfig({ databaseAutoGrouping: false });
    assert.equal(explicitOff.databaseAutoGrouping, false);
    assert.equal(isBookConfigEmpty(explicitOff), false);
    assert.equal(cloneBookConfig(explicitOff).databaseAutoGrouping, false);
    const saved = normalizeSettings({ books: { 'opt-out': { databaseAutoGrouping: false } } });
    assert.equal(saved.books['opt-out']?.databaseAutoGrouping, false);
});
test('registers one public refresh callback, retargets it, and unregisters on disable/close', () => {
    const callbacks = new Set();
    const refreshed = [];
    const api = {
        registerTableUpdateCallback(callback) { callbacks.add(callback); },
        unregisterTableUpdateCallback(callback) { callbacks.delete(callback); },
    };
    const binding = createDatabaseTableUpdateBinding({ getApi: () => api, onUpdate: (book) => refreshed.push(book) });
    assert.equal(binding.update({ enabled: true, bookName: 'A' }), 'callback');
    assert.equal(callbacks.size, 1);
    const callback = [...callbacks][0];
    callback({ tableName: 'do-not-forward' });
    assert.deepEqual(refreshed, ['A']);
    binding.update({ enabled: true, bookName: 'B' });
    assert.equal(callbacks.size, 1);
    callback();
    assert.deepEqual(refreshed, ['A', 'B']);
    assert.equal(binding.update({ enabled: false, bookName: 'B' }), 'off');
    assert.equal(callbacks.size, 0);
    callback();
    assert.deepEqual(refreshed, ['A', 'B']);
    binding.update({ enabled: true, bookName: 'C' });
    const closingCallback = [...callbacks][0];
    binding.dispose();
    assert.equal(callbacks.size, 0);
    closingCallback();
    assert.deepEqual(refreshed, ['A', 'B']);

    const legacy = createDatabaseTableUpdateBinding({ getApi: () => ({}), onUpdate: () => {} });
    assert.equal(legacy.update({ enabled: true, bookName: 'legacy' }), 'manual');
    legacy.dispose();
});

test('a callback retained before dispose stays inert after the binding is enabled for another book', () => {
    const callbacks = new Set();
    const refreshed = [];
    const api = {
        registerTableUpdateCallback(callback) { callbacks.add(callback); },
        unregisterTableUpdateCallback(callback) { callbacks.delete(callback); },
    };
    const binding = createDatabaseTableUpdateBinding({ getApi: () => api, onUpdate: (book) => refreshed.push(book) });
    binding.update({ enabled: true, bookName: 'A' });
    const oldCallback = [...callbacks][0];
    binding.dispose();
    binding.update({ enabled: true, bookName: 'B' });
    const newCallback = [...callbacks][0];
    oldCallback();
    newCallback();
    assert.deepEqual(refreshed, ['B']);
});

test('database auto grouping diagnostic exposes only enabled, count, and bounded refresh state', () => {
    const runtime = { AutoCardUpdaterAPI: {
        exportTableAsJson() {}, importTableAsJson() {}, updateCell() {}, syncWorldbookEntries() {},
    } };
    setDatabaseAutoGroupingDiagnostic({ enabled: true, recognizedCount: 4, refreshState: 'ready', bookName: 'private-book' });
    assert.deepEqual(readDatabaseAutoGroupingDiagnostic(runtime), { enabled: true, recognizedCount: 4, refreshState: 'ready' });
    setDatabaseAutoGroupingDiagnostic({ enabled: 'yes', recognizedCount: -1, refreshState: 'secret-table' });
    assert.deepEqual(readDatabaseAutoGroupingDiagnostic(runtime), { enabled: false, recognizedCount: 0, refreshState: 'off' });
    assert.equal(readDatabaseAutoGroupingDiagnostic({}), null, 'without runtime no plugin-specific diagnostic is returned');
});

test('undo snapshots keep the current per-book database auto grouping choice', () => {
    assert.equal(mergeDatabaseAutoGroupingUndoConfig({ databaseAutoGrouping: false }, { databaseAutoGrouping: true }).databaseAutoGrouping, true);
    const inherited = mergeDatabaseAutoGroupingUndoConfig({ databaseAutoGrouping: false }, {});
    assert.equal(Object.hasOwn(inherited, 'databaseAutoGrouping'), false, 'undo does not materialize inherited default as an explicit false');
    assert.equal(mergeDatabaseAutoGroupingUndoConfig({ databaseAutoGrouping: true }, { databaseAutoGrouping: false }).databaseAutoGrouping, false);
});

test('R23-27 database write guards agree with grouped and manual rows', () => {
    const rows = [entry('0', 'ACU-[scope]-总结条目1'), entry('1', 'TavernDB-ACU-MemoryStart'), entry('2', '普通条目')];
    for (const assignments of [{}, { 0: 'g', 1: 'g' }]) {
        const view = deriveDatabaseSections(rows, assignments);
        assert.deepEqual(rows.filter(row => isReadOnlyDatabaseEntry(row, assignments)).map(row => row.uid), [...view.readOnlyUids]);
        assert.ok(view.readOnlyUids.has('1'));
    }
});
