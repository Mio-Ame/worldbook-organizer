import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { isDedicatedDatabaseWorldbookPayload } from '../src/database-entry-detect.js';
import {
    assignBookToDatabaseGroup,
    assignDatabaseBooksToGroup,
    createDatabaseMemoryWorldbookForCurrentCharacter,
    filterDedicatedDatabaseCandidates,
    openDatabaseGroupingModal,
    openDatabaseMemoryCreatedDialog,
    scanDedicatedDatabaseWorldbooks,
} from '../src/panel-db-cleanup.js';

const clone = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
const entry = (uid, comment, content = `body-${uid}`) => ({ uid, comment, content });

test('dedicated database payload requires at least one valid entry and rejects mixed, ordinary and Agent entries', () => {
    const dbOnly = {
        entries: {
            0: entry(0, 'TavernDB-ACU-WrapperStart'),
            1: entry(1, 'ACU-[scope]-总结条目1'),
            2: entry(2, 'TavernDB-ACU-CustomExport-纪要-1'),
            3: entry(3, 'TavernDB-ACU-OutlineTable: index'),
            4: null,
            5: {},
        },
    };
    assert.equal(isDedicatedDatabaseWorldbookPayload(dbOnly), true);
    assert.equal(isDedicatedDatabaseWorldbookPayload({ entries: { 0: null, 1: {} } }), false);
    assert.equal(isDedicatedDatabaseWorldbookPayload({ entries: {} }), false);
    assert.equal(isDedicatedDatabaseWorldbookPayload(null), false);
    assert.equal(isDedicatedDatabaseWorldbookPayload({ entries: [entry(0, 'TavernDB-ACU-WrapperStart')] }), true);
    assert.equal(isDedicatedDatabaseWorldbookPayload({
        entries: {
            0: entry(0, 'TavernDB-ACU-WrapperStart'),
            1: entry(1, '普通手写设定'),
        },
    }), false);
    assert.equal(isDedicatedDatabaseWorldbookPayload({
        entries: { 0: entry(0, '普通手写设定') },
    }), false);
    assert.equal(isDedicatedDatabaseWorldbookPayload({
        entries: {
            0: entry(0, 'TavernDB-ACU-AgentWorldbookConfig <!-- ACU_SKILL_META_START {"x":1} -->'),
        },
    }), false);
    assert.equal(isDedicatedDatabaseWorldbookPayload({
        entries: {
            0: entry(0, 'TavernDB-ACU-WrapperStart'),
            1: entry(1, '角色原本条目 <!-- ACU_AGENT_WORLDBOOK_TAKEOVER_META_START {"hash":"x"} -->'),
        },
    }), false);
    assert.equal(isDedicatedDatabaseWorldbookPayload({
        entries: { 0: entry(0, '外部导入-资料手册') },
    }), true, 'imported TXT is still a classifyDatabaseEntry hit for the pure-database rule');
});

test('dedicated scan excludes primary worldbooks and already manually grouped books while marking character extras', async () => {
    const books = {
        DbOnly: { entries: { 0: entry(0, 'TavernDB-ACU-OutlineTable: index'), 1: entry(1, 'ACU-[scope]-总结条目1') } },
        AssignedBook: { entries: { 0: entry(0, 'TavernDB-ACU-WrapperStart') } },
        PrimaryBook: { entries: { 0: entry(0, 'TavernDB-ACU-WrapperStart') } },
        ExtraBook: { entries: { 0: entry(0, 'TavernDB-ACU-ReadableDataTable: rows') } },
        MixedBook: { entries: { 0: entry(0, 'TavernDB-ACU-WrapperStart'), 1: entry(1, '普通设定') } },
        AgentBook: { entries: { 0: entry(0, 'TavernDB-ACU-WrapperStart <!-- ACU_SKILL_META_START -->') } },
    };
    const classification = {
        byName: new Map([
            ['PrimaryBook', { realName: 'PrimaryBook', isCharBound: true, charOwners: [{ source: 'primary', charName: 'Hero' }] }],
            ['ExtraBook', { realName: 'ExtraBook', isCharBound: true, charOwners: [{ source: 'extra', charName: 'Hero' }] }],
        ]),
    };
    const settings = {
        groups: [{ id: 'manual-group', name: '手动分组' }],
        assignments: { AssignedBook: 'manual-group' },
        charBookOverrides: {},
        cachedCharBindings: {},
    };
    const scanned = await scanDedicatedDatabaseWorldbooks({
        worldNames: Object.keys(books),
        readBook: async (name) => clone(books[name]),
        settings, classification, characters: [], charLore: [], yieldMs: 0,
    });
    assert.equal(scanned.cancelled, false);
    assert.deepEqual(scanned.candidates.map(({ name }) => name), ['DbOnly', 'ExtraBook']);
    assert.equal(scanned.candidates.find(({ name }) => name === 'ExtraBook').isCharBound, true);
    assert.deepEqual(scanned.skippedPrimary, ['PrimaryBook']);
    assert.deepEqual(scanned.skippedAssigned, ['AssignedBook']);
    assert.deepEqual([...scanned.dedicatedNames].sort(), ['AssignedBook', 'DbOnly', 'ExtraBook', 'PrimaryBook']);

    const fallback = filterDedicatedDatabaseCandidates(['CharPrimary', 'CharExtra', 'FreeBook'], {
        settings: { assignments: {} },
        classification: null,
        characters: [{ avatar: 'hero.png', data: { extensions: { world: 'CharPrimary' } } }],
        charLore: [{ name: 'hero.png', extraBooks: ['CharExtra'] }],
    });
    assert.deepEqual(fallback.skippedPrimary, ['CharPrimary']);
    assert.deepEqual(fallback.candidates.map(({ name }) => name), ['CharExtra', 'FreeBook']);
    assert.equal(fallback.candidates.find(({ name }) => name === 'CharExtra').isCharBound, true);
});

test('grouping assignment creates/reuses the 数据库 group, preserves manual assignments and sets charBookOverrides for extras', () => {
    const classification = {
        byName: new Map([
            ['PrimaryBook', { realName: 'PrimaryBook', isCharBound: true, charOwners: [{ source: 'primary' }] }],
            ['ExtraBook', { realName: 'ExtraBook', isCharBound: true, charOwners: [{ source: 'extra' }] }],
        ]),
    };
    const settings = {
        groups: [{ id: 'manual-group', name: '手动分组', color: '#123456', collapsed: false }],
        assignments: { AssignedBook: 'manual-group' },
        charBookOverrides: { ExistingInclude: 'include_in_char' },
    };
    const result = assignDatabaseBooksToGroup(settings, ['DbOnly', 'ExtraBook', 'AssignedBook', 'PrimaryBook'], {
        classification, characters: [], charLore: [],
    });
    assert.equal(result.ok, true);
    assert.equal(result.created, true);
    assert.equal(result.group.name, '数据库');
    assert.deepEqual(result.assigned, ['DbOnly', 'ExtraBook']);
    assert.equal(settings.assignments.DbOnly, result.group.id);
    assert.equal(settings.assignments.ExtraBook, result.group.id);
    assert.equal(settings.assignments.AssignedBook, 'manual-group', 'manual assignments must never be overwritten');
    assert.equal(settings.assignments.PrimaryBook, undefined, 'primary character worldbooks are skipped');
    assert.equal(settings.charBookOverrides.ExtraBook, 'exclude_from_char');
    assert.equal(settings.charBookOverrides.DbOnly, undefined);
    assert.equal(settings.charBookOverrides.ExistingInclude, 'include_in_char');

    const existingGroupSettings = {
        groups: [{ id: 'db-existing', name: '数据库', color: '#654321', collapsed: false }],
        assignments: {}, charBookOverrides: {},
    };
    const reused = assignDatabaseBooksToGroup(existingGroupSettings, ['FreshBook'], {
        classification: null, characters: [], charLore: [],
    });
    assert.equal(reused.group.id, 'db-existing');
    assert.equal(reused.created, false);
    assert.equal(existingGroupSettings.groups.length, 1);
    assert.equal(existingGroupSettings.assignments.FreshBook, 'db-existing');

    const direct = assignBookToDatabaseGroup(existingGroupSettings, 'FreshBook', { isCharBound: false });
    assert.equal(direct.ok, false);
    assert.equal(direct.skipped, true);
});

test('one-click memory book creates a unique empty book, attaches it as extra and leaves the primary worldbook untouched', async () => {
    const calls = [];
    const toasts = [];
    let savedSettingsCount = 0;
    let dialogName = '';
    const settings = { groups: [], assignments: {}, charBookOverrides: {} };
    const cards = [{ avatar: 'hero.png', name: '勇者', data: { extensions: { world: '旧主世界' } } }];
    const names = ['旧主世界'];
    const result = await createDatabaseMemoryWorldbookForCurrentCharacter({
        avatar: 'hero.png', characters: cards,
        getLatestNames: async () => [...names],
        getKnownNames: () => [...names],
        saveBook: async (name, payload) => {
            calls.push({ type: 'save', name });
            assert.deepEqual(payload, { entries: {} });
            names.push(name);
        },
        bindExtra: async (avatar, name, options) => {
            calls.push({ type: 'bind', avatar, name, options });
            return { ok: true };
        },
        getAppSettings: () => settings,
        saveAppSettings: async () => { savedSettingsCount += 1; },
        toast: (...args) => toasts.push(args),
        openCreatedDialog: (name) => { dialogName = name; return { ok: true, name }; },
    });
    assert.equal(result.ok, true);
    assert.equal(result.worldName, '勇者-数据库记忆');
    assert.equal(calls[0].type, 'save');
    assert.equal(calls[0].name, '勇者-数据库记忆');
    assert.deepEqual(calls[1], { type: 'bind', avatar: 'hero.png', name: '勇者-数据库记忆', options: { kind: 'extra' } });
    assert.equal(cards[0].data.extensions.world, '旧主世界', 'primary character worldbook must remain untouched');
    const dbGroup = settings.groups.find((group) => group.name === '数据库');
    assert.ok(dbGroup);
    assert.equal(settings.assignments['勇者-数据库记忆'], dbGroup.id);
    assert.equal(settings.charBookOverrides['勇者-数据库记忆'], 'exclude_from_char');
    assert.equal(savedSettingsCount, 1);
    assert.equal(dialogName, '勇者-数据库记忆');
    assert.deepEqual(toasts, []);

    names.push('勇者-数据库记忆 (1)');
    const collision = await createDatabaseMemoryWorldbookForCurrentCharacter({
        avatar: 'hero.png', characters: cards,
        getLatestNames: async () => [...names],
        getKnownNames: () => [...names],
        saveBook: async (name) => { names.push(name); },
        bindExtra: async () => ({ ok: true }),
        getAppSettings: () => ({ groups: settings.groups, assignments: {}, charBookOverrides: {} }),
        saveAppSettings: async () => {},
        toast: () => {},
        openCreatedDialog: () => ({}),
    });
    assert.equal(collision.ok, true);
    assert.equal(collision.worldName, '勇者-数据库记忆 (2)');
});

test('one-click memory book safely returns without character and shows the exact prompt', async () => {
    const toasts = [];
    let saveCalls = 0;
    const result = await createDatabaseMemoryWorldbookForCurrentCharacter({
        avatar: null,
        characters: [{ avatar: 'hero.png', name: '勇者' }],
        saveBook: async () => { saveCalls += 1; },
        bindExtra: async () => ({ ok: true }),
        toast: (...args) => toasts.push(args),
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'no-character');
    assert.equal(saveCalls, 0);
    assert.deepEqual(toasts, [['warning', '请先进入一个角色对话后再创建']]);
});

test('created-book dialog shows the book name, copy button and database guidance', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    let copied = '';
    const prevNavigator = globalThis.navigator;
    try {
        Object.defineProperty(globalThis, 'navigator', {
            value: { clipboard: { writeText: async (text) => { copied = text; } } },
            configurable: true,
        });
        const toasts = [];
        const { modal } = openDatabaseMemoryCreatedDialog('勇者-数据库记忆', { toast: (...args) => toasts.push(args) });
        assert.equal(modal.querySelector('[data-db-memory-book-name]')?.textContent, '勇者-数据库记忆');
        assert.match(modal.querySelector('.wbo-db-memory-guidance')?.textContent || '', /前往数据库插件，将『写入目标世界书』选为此书即可/);
        const copyBtn = modal.querySelector('[data-db-memory-copy-name]');
        assert.equal(copyBtn?.textContent.trim(), '复制书名');
        copyBtn.click();
        for (let i = 0; i < 20 && toasts.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
        assert.equal(copied, '勇者-数据库记忆');
        assert.deepEqual(toasts, [['success', '已复制书名']]);
        modal.querySelector('.wbo-modal-close')?.click();
        assert.equal(document.querySelector('.wbo-db-memory-created-modal'), null);
    } finally {
        Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true });
        dom.restore();
    }
});

test('grouping dialog scans and saves selected dedicated books through callbacks', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    let prevCallbacks = null;
    let panelWindow = null;
    try {
        const books = new Map([
            ['PureDB', { entries: { 0: entry(0, 'TavernDB-ACU-WrapperStart'), 1: entry(1, 'ACU-[scope]-总结条目1') } }],
            ['Mixed', { entries: { 0: entry(0, 'TavernDB-ACU-WrapperStart'), 1: entry(1, '普通设定') } }],
            ['PrimaryBook', { entries: { 0: entry(0, 'TavernDB-ACU-WrapperStart') } }],
            ['AssignedBook', { entries: { 0: entry(0, 'TavernDB-ACU-WrapperStart') } }],
        ]);
        const settings = {
            groups: [{ id: 'manual-group', name: '手动分组', color: '#123456', collapsed: false }],
            assignments: { AssignedBook: 'manual-group' }, charBookOverrides: {}, cachedCharBindings: {},
        };
        const classification = { byName: new Map([['PrimaryBook', { realName: 'PrimaryBook', isCharBound: true, charOwners: [{ source: 'primary' }] }]]) };
        let saveCalls = 0;
        panelWindow = await import('../src/panel-window.js');
        prevCallbacks = panelWindow._callbacks;
        panelWindow.bindPanelCallbacks({
            getState: () => ({ settings, classification }),
            onMutation: async ({ save } = {}) => { if (save) saveCalls += 1; },
        });
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => [...books.keys()],
                characters: [], extensionSettings: { worldbook_organizer: settings },
                getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            }),
        };
        globalThis.fetch = async (url, init = {}) => {
            const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
            if (String(url).includes('/api/worldinfo/get')) return { ok: true, status: 200, json: async () => clone(books.get(body.name) || { entries: {} }) };
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };
        await openDatabaseGroupingModal();
        const modal = document.querySelector('.wbo-db-grouping-modal');
        assert.ok(modal);
        assert.equal(modal.querySelectorAll('[data-db-group-book]').length, 1);
        assert.equal(modal.querySelector('[data-db-group-book]')?.getAttribute('data-db-group-book'), 'PureDB');
        assert.match(modal.querySelector('[data-db-group-skipped]')?.textContent || '', /已跳过角色主世界书 1 本：PrimaryBook/);
        assert.match(modal.querySelector('[data-db-group-skipped]')?.textContent || '', /已跳过已有手动分组 1 本：AssignedBook/);
        modal.querySelector('[data-db-group-apply]')?.click();
        for (let i = 0; i < 40 && saveCalls === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(saveCalls, 1);
        const group = settings.groups.find((item) => item.name === '数据库');
        assert.ok(group);
        assert.equal(settings.assignments.PureDB, group.id);
        assert.equal(settings.assignments.AssignedBook, 'manual-group');
        assert.equal(settings.assignments.PrimaryBook, undefined);
        modal.querySelector('.wbo-modal-close')?.click();
    } finally {
        if (panelWindow) panelWindow.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('entry-groups active coexistence flag follows start and stop lifecycle', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFlag = globalThis.__WBO_ENTRY_GROUPS_ACTIVE__;
    const ctx = {
        extensionSettings: { worldbook_organizer: { entryGroupsEnabled: true } },
        characters: [], getWorldInfoNames: () => [],
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        eventSource: null, eventTypes: {},
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    let lifecycle = null;
    try {
        lifecycle = await import('../src/entry-groups/lifecycle.js');
        await lifecycle.startEntryGrouping('test');
        assert.equal(globalThis.__WBO_ENTRY_GROUPS_ACTIVE__, true);
        assert.equal(document.documentElement.getAttribute('data-wbo-entry-groups'), 'active');
        lifecycle.stopEntryGrouping();
        assert.equal(globalThis.__WBO_ENTRY_GROUPS_ACTIVE__, false);
        assert.equal(document.documentElement.hasAttribute('data-wbo-entry-groups'), false);
        document.documentElement.setAttribute('data-wbo-entry-groups', 'active');
        globalThis.__WBO_ENTRY_GROUPS_ACTIVE__ = true;
        lifecycle.stopEntryGrouping();
        assert.equal(globalThis.__WBO_ENTRY_GROUPS_ACTIVE__, false);
        assert.equal(document.documentElement.hasAttribute('data-wbo-entry-groups'), false);
    } finally {
        try { lifecycle?.stopEntryGrouping(); } catch { /* ignore */ }
        if (prevFlag === undefined) delete globalThis.__WBO_ENTRY_GROUPS_ACTIVE__;
        else globalThis.__WBO_ENTRY_GROUPS_ACTIVE__ = prevFlag;
        globalThis.SillyTavern = prevST;
        dom.restore();
    }
});

test('new database maintenance entry points remain lazy and confined to settings advanced pane', () => {
    const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const settings = read('src/panel-settings.js');
    const advancedStart = settings.indexOf('data-settings-pane="advanced"');
    assert.ok(advancedStart > 0);
    assert.ok(settings.indexOf('data-open-db-grouping', advancedStart) > advancedStart);
    assert.ok(settings.indexOf('data-create-db-memory', advancedStart) > advancedStart);
    assert.match(settings, />扫描并归类数据库专用世界书<\/button>/);
    assert.match(settings, />为当前角色新建数据库记忆书<\/button>/);
    assert.doesNotMatch(settings, /^\s*import\s+[^;]*panel-db-cleanup/m);
    assert.match(settings, /import\('\.\/panel-db-cleanup\.js'\)/);
    const detect = read('src/database-entry-detect.js');
    assert.doesNotMatch(detect, /^\s*import\s/m);
    assert.match(detect, /export function isDedicatedDatabaseWorldbookPayload\(payload\)/);
    const lifecycle = read('src/entry-groups/lifecycle.js');
    assert.match(lifecycle, /__WBO_ENTRY_GROUPS_ACTIVE__ = value/);
    assert.match(lifecycle, /data-wbo-entry-groups', 'active'/);
    assert.match(lifecycle, /document\.documentElement\.removeAttribute\('data-wbo-entry-groups'\)/);
});
