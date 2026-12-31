import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom, normalizeSettings } from './core-prelude.mjs';
import { isDedicatedDatabaseWorldbookPayload } from '../src/database-entry-detect.js';
import {
    assignBookToDatabaseGroup,
    assignDatabaseBooksToGroup,
    createDatabaseMemoryWorldbookForCurrentCharacter,
    filterDedicatedDatabaseCandidates,
    openDatabaseGroupingModal,
    openDatabaseMemoryCreatedDialog,
    openDatabaseMemoryDuplicateDialog,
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
    const reads = [], progress = [];
    const scanned = await scanDedicatedDatabaseWorldbooks({
        worldNames: Object.keys(books),
        readBook: async (name) => { reads.push(name); return clone(books[name]); },
        onProgress: ({ total }) => progress.push(total),
        settings, classification, characters: [], charLore: [], yieldMs: 0,
    });
    assert.equal(scanned.cancelled, false);
    assert.deepEqual(scanned.candidates.map(({ name }) => name), ['DbOnly', 'ExtraBook']);
    assert.equal(scanned.candidates.find(({ name }) => name === 'ExtraBook').isCharBound, true);
    assert.deepEqual(scanned.skippedPrimary, ['PrimaryBook']);
    assert.deepEqual(scanned.skippedAssigned, ['AssignedBook']);
    assert.deepEqual([...scanned.dedicatedNames].sort(), ['DbOnly', 'ExtraBook']);
    assert.deepEqual(reads, Object.keys(books).filter(name => !['AssignedBook','PrimaryBook'].includes(name)));
    assert.equal(scanned.total, reads.length);
    assert.ok(progress.length && progress.every(total => total === reads.length));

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
        const footerButtons = [...modal.querySelectorAll('.wbo-db-memory-footer > .wbo-btn')];
        assert.deepEqual(footerButtons.map((button) => button.textContent.trim()), ['撤销创建', '复制书名', '关闭']);
        assert.equal(footerButtons[0].classList.contains('wbo-btn-danger-ghost'), true);
        assert.equal(footerButtons[1].classList.contains('wbo-btn-primary'), false);
        assert.equal(footerButtons[2].classList.contains('wbo-btn-primary'), true);
        assert.equal(modal.querySelector('.wbo-db-memory-footer')?.classList.contains('wbo-footer-pair'), false);
        copyBtn.click();
        for (let i = 0; i < 20 && toasts.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
        for (let i = 0; i < 20 && copyBtn.textContent.trim() !== '已复制'; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
        assert.equal(copied, '勇者-数据库记忆');
        assert.equal(copyBtn.textContent.trim(), '已复制');
        assert.deepEqual(toasts, [['success', '已复制书名']]);
        modal.querySelector('[data-db-memory-done]')?.click();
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
        assert.equal(globalThis.__WBO_ENTRY_GROUPS_ACTIVE__, prevFlag);
        assert.equal(document.documentElement.getAttribute('data-wbo-entry-groups'), 'active');
        lifecycle.stopEntryGrouping();
        assert.equal(globalThis.__WBO_ENTRY_GROUPS_ACTIVE__, prevFlag);
        assert.equal(document.documentElement.hasAttribute('data-wbo-entry-groups'), false);
        document.documentElement.setAttribute('data-wbo-entry-groups', 'active');
        lifecycle.stopEntryGrouping();
        assert.equal(globalThis.__WBO_ENTRY_GROUPS_ACTIVE__, prevFlag);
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
    assert.doesNotMatch(lifecycle, /__WBO_ENTRY_GROUPS_ACTIVE__/);
    assert.match(lifecycle, /data-wbo-entry-groups', 'active'/);
    assert.match(lifecycle, /document\.documentElement\.removeAttribute\('data-wbo-entry-groups'\)/);
});

test('memory book creation silently rejects concurrent reentry, releases the lock and rechecks the directory under its write lock', async () => {
    let releaseNames;
    const namesGate = new Promise((resolve) => { releaseNames = resolve; });
    const names = [];
    const toasts = [];
    let latestCalls = 0;
    let saveCalls = 0;
    let bindCalls = 0;
    const baseDeps = {
        avatar: 'hero.png',
        characters: [{ avatar: 'hero.png', name: '勇者' }],
        getLatestNames: async () => {
            latestCalls += 1;
            if (latestCalls === 1) await namesGate;
            return [...names];
        },
        getKnownNames: () => [...names],
        saveBook: async (name) => { saveCalls += 1; names.push(name); },
        bindExtra: async () => { bindCalls += 1; return { ok: true }; },
        getAppSettings: () => ({ groups: [], assignments: {}, charBookOverrides: {} }),
        saveAppSettings: async () => {},
        toast: (...args) => toasts.push(args),
        openCreatedDialog: () => ({}),
    };
    const first = createDatabaseMemoryWorldbookForCurrentCharacter({ ...baseDeps });
    const second = await createDatabaseMemoryWorldbookForCurrentCharacter({
        ...baseDeps,
        getLatestNames: async () => { throw new Error('busy reentry must not refresh or create'); },
        saveBook: async () => { throw new Error('busy reentry must not save'); },
    });
    assert.deepEqual(second, { ok: false, reason: 'busy' });
    assert.equal(latestCalls, 0, 'directory refresh waits until the first call acquires its candidate write lock');
    assert.deepEqual(toasts, [], 'busy reentry is silent');
    releaseNames();
    const firstResult = await first;
    assert.equal(firstResult.ok, true);
    assert.equal(firstResult.worldName, '勇者-数据库记忆');
    assert.equal(latestCalls, 1, 'the latest directory is read once after acquiring the target write lock');
    assert.equal(saveCalls, 1);
    assert.equal(bindCalls, 1);
    assert.deepEqual(toasts, []);

    const afterRelease = await createDatabaseMemoryWorldbookForCurrentCharacter({
        ...baseDeps,
        getLatestNames: async () => [...names],
        saveBook: async (name) => { saveCalls += 1; names.push(name); },
        bindExtra: async () => ({ ok: true }),
    });
    assert.equal(afterRelease.ok, true, 'the module lock is released after completion');
    assert.notEqual(afterRelease.worldName, firstResult.worldName);
    assert.equal(saveCalls, 2);
});

test('memory book creation stops if the directory fails after acquiring the target lock', async () => {
    let directoryReads = 0;
    let saveCalls = 0;
    const toasts = [];
    const result = await createDatabaseMemoryWorldbookForCurrentCharacter({
        avatar: 'hero.png',
        characters: [{ avatar: 'hero.png', name: '勇者' }],
        getLatestNames: async () => {
            directoryReads += 1;
            return null;
        },
        getKnownNames: () => ['勇者-数据库记忆'],
        saveBook: async () => { saveCalls += 1; },
        bindExtra: async () => ({ ok: true }),
        getAppSettings: () => ({ groups: [], assignments: {}, charBookOverrides: {} }),
        saveAppSettings: async () => {},
        toast: (...args) => toasts.push(args),
        openCreatedDialog: () => ({}),
    });
    assert.equal(directoryReads, 1, 'the name list is read while holding the candidate write lock');
    assert.equal(result.ok, false);
    assert.match(result.error, /无法核对最新世界书目录/);
    assert.equal(saveCalls, 0, 'a stale in-memory name list cannot authorize a write');
    assert.equal(toasts.at(-1)?.[0], 'error');
});

test('created-book dialog undo unbinds the character, deletes the new book, cleans WBO records and closes', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const bookName = '勇者-数据库记忆';
    const settings = {
        groups: [
            { id: 'db-new', name: '数据库', mode: 'normal' },
            { id: 'manual', name: '手工分组', mode: 'normal' },
        ],
        assignments: { [bookName]: 'db-new', Keep: 'manual' },
        charBookOverrides: { [bookName]: 'exclude_from_char', Keep: 'exclude_from_char' },
        pausedGroupStates: { 'db-new': { paused: true }, manual: { paused: false } },
        pinnedGroupIds: ['db-new', 'manual'],
        nativeGroupOrder: ['db-new', 'manual'],
        nativeMixOrder: ['g:db-new', 'g:manual'],
    };
    const calls = [];
    const toasts = [];
    try {
        const { modal } = openDatabaseMemoryCreatedDialog(bookName, {
            toast: (...args) => toasts.push(args),
            avatar: 'hero.png',
            createdGroup: true,
            groupId: 'db-new',
            unbindExtra: async (avatar, name) => { calls.push(['unbind', avatar, name]); return { ok: true }; },
            deleteBook: async (names) => { calls.push(['delete', ...names]); return { deleted: [...names], failed: [] }; },
            getAppSettings: () => settings,
            saveAppSettings: async () => { calls.push(['save']); },
        });
        const undoBtn = modal.querySelector('[data-db-memory-undo]');
        assert.ok(undoBtn);
        undoBtn.click();
        assert.equal(undoBtn.disabled, true);
        assert.equal(undoBtn.textContent, '正在撤销…');
        for (let i = 0; i < 50 && toasts.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
        assert.deepEqual(calls, [['unbind', 'hero.png', bookName], ['delete', bookName], ['save']]);
        assert.deepEqual(toasts, [['success', '已撤销创建并解除挂载']]);
        assert.equal(document.querySelector('.wbo-db-memory-created-modal'), null, 'undo closes the completion dialog');
        assert.equal(Object.hasOwn(settings.assignments, bookName), false);
        assert.equal(Object.hasOwn(settings.charBookOverrides, bookName), false);
        assert.equal(settings.assignments.Keep, 'manual');
        assert.equal(settings.charBookOverrides.Keep, 'exclude_from_char');
        assert.equal(settings.groups.some((group) => group.id === 'db-new'), false, 'freshly created empty database group is removed');
        assert.equal(settings.groups.some((group) => group.id === 'manual'), true);
        assert.equal(Object.hasOwn(settings.pausedGroupStates, 'db-new'), false);
        assert.deepEqual(settings.pinnedGroupIds, ['manual']);
        assert.deepEqual(settings.nativeGroupOrder, ['manual']);
        assert.deepEqual(settings.nativeMixOrder, ['g:manual']);
    } finally {
        dom.restore();
    }
});

test('settings create-memory button disables immediately, shows loading copy and restores original state', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const panelWindow = await import('../src/panel-window.js');
    const { openSettingsModal } = await import('../src/panel-settings.js');
    const prevCallbacks = panelWindow._callbacks;
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const settings = normalizeSettings({});
    try {
        panelWindow.bindPanelCallbacks({ getState: () => ({ settings, classification: null }), onMutation: async () => {} });
        globalThis.SillyTavern = {
            getContext: () => ({
                characters: [],
                extensionSettings: { worldbook_organizer: settings, worldbook_entry_groups: {} },
                getWorldInfoNames: () => [],
                getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
                saveSettingsDebounced: () => {},
            }),
        };
        globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
        openSettingsModal();
        dom.doc.querySelector('[data-settings-tab="advanced"]')?.click();
        const trigger = dom.doc.querySelector('[data-create-db-memory]');
        assert.ok(trigger);
        const originalText = trigger.textContent;
        assert.equal(trigger.disabled, false);
        trigger.click();
        assert.equal(trigger.disabled, true, 'button disables synchronously on click');
        assert.equal(trigger.textContent, '正在创建…');
        trigger.click();
        assert.equal(trigger.textContent, '正在创建…', 'disabled button ignores further clicks during creation');
        for (let i = 0; i < 100 && trigger.disabled; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
        assert.equal(trigger.disabled, false);
        assert.equal(trigger.textContent, originalText);
    } finally {
        panelWindow.bindPanelCallbacks(prevCallbacks);
        panelWindow.closeSubModal({ all: true, force: true });
        globalThis.SillyTavern = prevST;
        if (prevFetch === undefined) delete globalThis.fetch;
        else globalThis.fetch = prevFetch;
        dom.restore();
    }
});

function memoryCreationFixture({ extraBooks = [], settings = { groups: [], assignments: {}, charBookOverrides: {} }, confirmDuplicate } = {}) {
    const calls = { latest: 0, saves: [], binds: [], settingsSaves: 0, dialog: '', confirms: [] };
    const names = [];
    const toasts = [];
    const deps = {
        avatar: 'hero.png',
        characters: [{ avatar: 'hero.png', name: '勇者', data: { extensions: { world: '旧主世界' } } }],
        getCharExtraBooks: async () => [...extraBooks],
        getLatestNames: async () => { calls.latest += 1; return [...names]; },
        getKnownNames: () => [...names],
        saveBook: async (name, payload) => { calls.saves.push({ name, payload }); names.push(name); },
        bindExtra: async (avatar, name, options) => { calls.binds.push({ avatar, name, options }); return { ok: true }; },
        getAppSettings: () => settings,
        saveAppSettings: async () => { calls.settingsSaves += 1; },
        toast: (...args) => toasts.push(args),
        openCreatedDialog: (name) => { calls.dialog = name; return { modal: { name } }; },
        confirmDuplicate: async (books, context) => {
            calls.confirms.push({ books, context });
            return typeof confirmDuplicate === 'function' ? confirmDuplicate(books, context) : false;
        },
    };
    return { deps, calls, toasts, names, settings };
}

test('memory duplicate guard cancels without writes when the same named memory book is already bound', async () => {
    const existing = '勇者-数据库记忆';
    const fixture = memoryCreationFixture({ extraBooks: [existing], confirmDuplicate: async () => false });
    const result = await createDatabaseMemoryWorldbookForCurrentCharacter(fixture.deps);
    assert.deepEqual(result, { ok: false, reason: 'existing-cancelled', existingBooks: [existing] });
    assert.equal(fixture.calls.confirms.length, 1);
    assert.deepEqual(fixture.calls.confirms[0].books, [existing]);
    assert.equal(fixture.calls.latest, 0, 'cancelled creation does not read the worldbook name list');
    assert.equal(fixture.calls.saves.length, 0);
    assert.equal(fixture.calls.binds.length, 0);
    assert.equal(fixture.calls.settingsSaves, 0);
    assert.equal(fixture.calls.dialog, '');
    assert.deepEqual(fixture.toasts, [], 'cancel is the safe path and does not show an error toast');

    fixture.deps.getCharExtraBooks = async () => [];
    const released = await createDatabaseMemoryWorldbookForCurrentCharacter(fixture.deps);
    assert.equal(released.ok, true, 'the reentry lock is released after cancellation');
    assert.equal(released.worldName, existing);
});

test('memory duplicate guard also detects an unrelated-named extra book assigned to the database group', async () => {
    const assigned = '谢赢的旧资料';
    const suffix = '勇者-数据库记忆（1）';
    const settings = {
        groups: [{ id: 'manual-group', name: '手工分组' }, { id: 'db-group', name: '数据库' }],
        assignments: { [assigned]: 'db-group', [suffix]: undefined, Keep: 'manual-group' },
        charBookOverrides: {},
    };
    const fixture = memoryCreationFixture({ extraBooks: [assigned, suffix, 'Keep'], settings, confirmDuplicate: async () => false });
    const result = await createDatabaseMemoryWorldbookForCurrentCharacter(fixture.deps);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'existing-cancelled');
    assert.deepEqual(result.existingBooks, [assigned, suffix], 'database assignment and memory-name suffix both trigger the guard');
    assert.equal(fixture.calls.saves.length, 0);
    assert.equal(fixture.calls.binds.length, 0);
    assert.equal(fixture.calls.settingsSaves, 0);
    assert.equal(settings.assignments[assigned], 'db-group', 'existing assignments are untouched');
    assert.equal(settings.assignments.Keep, 'manual-group');
    assert.deepEqual(fixture.toasts, []);
});

test('memory duplicate guard continues to create a unique book and mount it when confirmed', async () => {
    const existing = '勇者-数据库记忆';
    const settings = { groups: [], assignments: { [existing]: 'old-group' }, charBookOverrides: {} };
    const fixture = memoryCreationFixture({ extraBooks: [existing], settings, confirmDuplicate: async () => true });
    fixture.names.push(existing);
    const result = await createDatabaseMemoryWorldbookForCurrentCharacter(fixture.deps);
    assert.equal(result.ok, true);
    assert.equal(fixture.calls.confirms.length, 1);
    assert.deepEqual(fixture.calls.confirms[0].books, [existing]);
    assert.notEqual(result.worldName, existing);
    assert.match(result.worldName, /^勇者-数据库记忆 \(\d+\)$/);
    assert.deepEqual(fixture.calls.saves.map((item) => item.name), [result.worldName]);
    assert.deepEqual(fixture.calls.binds, [{ avatar: 'hero.png', name: result.worldName, options: { kind: 'extra' } }]);
    assert.equal(fixture.calls.settingsSaves, 1);
    assert.equal(fixture.calls.dialog, result.worldName);
    const dbGroup = settings.groups.find((group) => group.name === '数据库');
    assert.ok(dbGroup);
    assert.equal(settings.assignments[result.worldName], dbGroup.id);
    assert.equal(settings.assignments[existing], 'old-group', 'the pre-existing binding/assignment stays intact');
    assert.equal(fixture.toasts.length, 0);
});

test('memory creation proceeds directly without confirmation when no database memory book is bound', async () => {
    const settings = {
        groups: [{ id: 'manual-group', name: '手工分组' }],
        assignments: { '普通附加书': 'manual-group' },
        charBookOverrides: {},
    };
    const fixture = memoryCreationFixture({ extraBooks: ['普通附加书'], settings, confirmDuplicate: () => { throw new Error('must not ask'); } });
    const result = await createDatabaseMemoryWorldbookForCurrentCharacter(fixture.deps);
    assert.equal(result.ok, true);
    assert.equal(result.worldName, '勇者-数据库记忆');
    assert.equal(fixture.calls.confirms.length, 0);
    assert.equal(fixture.calls.saves.length, 1);
    assert.equal(fixture.calls.binds.length, 1);
    assert.equal(fixture.calls.settingsSaves, 1);
    assert.deepEqual(fixture.toasts, []);
});

test('duplicate memory dialog shows existing names and returns safe copy/cancel/continue decisions', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevNavigator = globalThis.navigator;
    try {
        let copied = '';
        Object.defineProperty(globalThis, 'navigator', {
            value: { clipboard: { writeText: async (text) => { copied = text; } } },
            configurable: true,
        });
        const toasts = [];
        const first = openDatabaseMemoryDuplicateDialog(['勇者-数据库记忆', '备用记忆'], { toast: (...args) => toasts.push(args) });
        const modal = dom.doc.querySelector('.wbo-db-memory-duplicate-modal');
        assert.ok(modal);
        assert.match(modal.textContent, /当前角色已绑定数据库记忆书/);
        assert.match(modal.textContent, /当前角色已绑定以下数据库记忆书：/);
        assert.match(modal.textContent, /勇者-数据库记忆/);
        assert.match(modal.textContent, /备用记忆/);
        assert.match(modal.textContent, /同一角色通常只需绑定 1 本记忆书，切换对话时数据库会自动更新内容；同时绑定多本可能造成串记忆。/);
        const buttons = [...modal.querySelectorAll('.wbo-db-memory-footer > .wbo-btn')].map((button) => button.textContent.trim());
        assert.deepEqual(buttons, ['复制已有书名', '取消', '仍要新建']);
        const copyBtn = modal.querySelector('[data-db-memory-duplicate-copy]');
        copyBtn.click();
        for (let i = 0; i < 20 && copyBtn.textContent.trim() !== '已复制'; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
        assert.equal(copied, '勇者-数据库记忆');
        assert.equal(copyBtn.textContent.trim(), '已复制');
        assert.deepEqual(toasts, [['success', '已复制']]);
        modal.querySelector('[data-db-memory-duplicate-cancel]')?.click();
        assert.equal(await first, false);
        assert.equal(dom.doc.querySelector('.wbo-db-memory-duplicate-modal'), null);

        const second = openDatabaseMemoryDuplicateDialog(['勇者-数据库记忆'], { toast: () => {} });
        dom.doc.querySelector('.wbo-db-memory-duplicate-modal [data-db-memory-duplicate-continue]')?.click();
        assert.equal(await second, true);
        assert.equal(dom.doc.querySelector('.wbo-db-memory-duplicate-modal'), null);
    } finally {
        Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true });
        dom.restore();
    }
});
