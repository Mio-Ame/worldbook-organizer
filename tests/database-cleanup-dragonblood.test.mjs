import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import {
    classifyDatabaseCleanupEntry,
    classifyDatabaseEntry,
    hasAgentWorldbookMeta,
    stripAgentWorldbookMeta,
} from '../src/database-entry-detect.js';
import {
    cleanDatabaseCleanupPayload,
    cleanDatabaseWorldbook,
    cleanDatabaseWorldbooks,
    openDatabaseCleanupModal,
    saveDatabasePureCopies,
    saveDatabasePureCopy,
    scanDatabaseCleanupEntries,
    scanDatabaseCleanupWorldbooks,
} from '../src/panel-db-cleanup.js';

const skillBlock = '<!-- ACU_SKILL_META_START {"summary":"x"} ACU_SKILL_META_END -->';
const takeoverBlock = '<!-- ACU_AGENT_WORLDBOOK_TAKEOVER_META_START {"hash":"x"} ACU_AGENT_WORLDBOOK_TAKEOVER_META_END -->';
const entry = (uid, comment, extra = {}) => ({ uid, comment, rawComment: comment, content: `body-${uid}`, key: ['k'], ...extra });
const clone = (value) => JSON.parse(JSON.stringify(value));

test('stripAgentWorldbookMeta removes only Agent/Skill comment blocks and never touches entries', () => {
    assert.equal(hasAgentWorldbookMeta({ comment: `标题 ${skillBlock}` }), true);
    assert.equal(hasAgentWorldbookMeta({ rawComment: `标题 ${takeoverBlock}` }), true);
    assert.equal(hasAgentWorldbookMeta({ comment: '普通标题' }), false);
    assert.equal(stripAgentWorldbookMeta(`角色原始设定 ${skillBlock}\n${takeoverBlock}`), '角色原始设定');
    assert.equal(stripAgentWorldbookMeta(roleTitle()), roleTitle());
    assert.equal(stripAgentWorldbookMeta(`${roleTitle()} ${skillBlock} 尾巴`), `${roleTitle()} 尾巴`);
});

function roleTitle() {
    return '角色原始设定';
}

test('cleanup classification keeps imported TXT opt-in and excludes Agent metadata entries from deletion', () => {
    assert.equal(classifyDatabaseCleanupEntry(entry(1, 'TavernDB-ACU-WrapperStart')), 'default');
    assert.equal(classifyDatabaseCleanupEntry(entry(2, 'TavernDB-ACU-AgentWorldbookConfig: enabled')), 'default');
    assert.equal(classifyDatabaseCleanupEntry(entry(3, 'TavernDB-ACU-ProjectionUnknown')), 'default');
    assert.equal(classifyDatabaseCleanupEntry(entry(4, 'ACU-[scope]-任意动态投影')), 'default');
    assert.equal(classifyDatabaseCleanupEntry(entry(5, 'ACU-[scope]-总结条目1')), 'default');
    assert.equal(classifyDatabaseCleanupEntry(entry(6, '总结条目: 周记')), 'default');
    assert.equal(classifyDatabaseCleanupEntry(entry(7, '小总结条目2')), 'default');
    assert.equal(classifyDatabaseCleanupEntry(entry(8, '重要人物条目1')), 'default');
    assert.equal(classifyDatabaseCleanupEntry(entry(9, '外部导入-用户资料')), 'imported');
    assert.equal(classifyDatabaseCleanupEntry(entry(10, 'TavernDB-ACU-ImportedTxt-资料')), 'imported');
    assert.equal(classifyDatabaseCleanupEntry(entry(11, 'ACU-[scope]-TavernDB-ACU-ImportedTxt-资料')), 'imported');
    assert.equal(classifyDatabaseCleanupEntry(entry(12, `总结条目: 原始 ${skillBlock}`)), null);
    assert.equal(classifyDatabaseCleanupEntry(entry(13, '普通设定')), null);
    assert.equal(classifyDatabaseEntry(entry(14, '总结条目说明')), null);
});

test('payload cleanup deletes default residue, preserves imported by default and strips comments only', () => {
    const original = {
        entries: {
            0: entry(0, '普通条目'),
            1: entry(1, 'TavernDB-ACU-AgentWorldbookConfig: enabled'),
            2: entry(2, 'ACU-[scope]-总结条目1'),
            3: entry(3, '总结条目: 本周'),
            4: entry(4, '外部导入-设定手册'),
            5: entry(5, 'TavernDB-ACU-ImportedTxt-资料'),
            6: entry(6, `角色原文 ${skillBlock}`),
            7: entry(7, 'TavernDB-ACU-ProjectionUnknown'),
            8: { ...entry(8, '普通标题'), content: 'TavernDB-ACU-OutlineTable: 仅正文出现' },
            9: entry(9, `TavernDB-ACU-AgentWorldbookConfig <!-- ACU_SKILL_META_START -->`),
        },
        originalData: { entries: [] },
    };
    original.originalData.entries = Object.values(original.entries).map(clone);
    const before = clone(original);
    const result = cleanDatabaseCleanupPayload(original, { cleanupDefault: true, cleanupImported: false, stripAgentMeta: true });
    assert.equal(result.ok, true);
    assert.equal(result.deletedCount, 4);
    assert.equal(result.strippedCount, 2);
    assert.deepEqual(Object.values(result.payload.entries).map((item) => item.uid), [0, 4, 5, 6, 8, 9]);
    assert.equal(result.payload.entries[4].comment, '外部导入-设定手册');
    assert.equal(result.payload.entries[5].comment, 'TavernDB-ACU-ImportedTxt-资料');
    assert.equal(result.payload.entries[6].comment, '角色原文');
    assert.equal(result.payload.entries[8].content, 'TavernDB-ACU-OutlineTable: 仅正文出现');
    assert.equal(result.payload.entries[9].comment, 'TavernDB-ACU-AgentWorldbookConfig');
    assert.deepEqual(original, before, 'cleanup must not mutate the caller payload');
    assert.deepEqual(Object.values(result.payload.originalData.entries).map((item) => item.uid), [0, 4, 5, 6, 8, 9]);
    assert.equal(result.payload.originalData.entries.find((item) => item.uid === 6).comment, '角色原文');

    const optedIn = cleanDatabaseCleanupPayload(original, { cleanupDefault: false, cleanupImported: true, stripAgentMeta: false });
    assert.equal(optedIn.deletedCount, 2);
    assert.deepEqual(Object.values(optedIn.payload.entries).map((item) => item.uid), [0, 1, 2, 3, 6, 7, 8, 9]);
    assert.equal(optedIn.payload.entries[6].comment, `角色原文 ${skillBlock}`);
});

test('streaming scan returns only hit books, drops raw payloads and stops on abort', async () => {
    const books = {
        Hit: {
            entries: {
                0: entry(0, '普通设定'),
                1: entry(1, '外部导入-资料手册'),
                2: entry(2, 'TavernDB-ACU-AgentWorldbookConfig: enabled'),
                3: entry(3, `角色原文 ${skillBlock}`),
            },
        },
        Clean: { entries: { 0: entry(0, '普通设定二') } },
        ImportedOnly: { entries: { 0: entry(0, '外部导入-资料'), 1: entry(1, 'TavernDB-ACU-ImportedTxt-资料') } },
    };
    const calls = [];
    const scanned = await scanDatabaseCleanupWorldbooks({
        worldNames: ['Hit', 'Clean', 'ImportedOnly'],
        yieldMs: 0,
        readBook: async (name) => { calls.push(name); return clone(books[name]); },
    });
    assert.deepEqual(calls, ['Hit', 'Clean', 'ImportedOnly']);
    assert.deepEqual(scanned.results.map((item) => item.name), ['Hit', 'ImportedOnly']);
    const hit = scanned.results[0];
    assert.equal(hit.defaultEntries.length, 1);
    assert.equal(hit.importedEntries.length, 1);
    assert.equal(hit.metaEntries.length, 1);
    assert.equal(hit.total, 2);
    assert.equal(Object.hasOwn(hit, 'content'), false);
    assert.equal(Object.values(hit).some((value) => Array.isArray(value) && value.some((item) => Object.hasOwn(item, 'content'))), false);
    assert.equal(scanDatabaseCleanupEntries(books.Hit.entries).metaEntries[0].uid, '3');

    const abort = new AbortController();
    const stoppedCalls = [];
    const stopped = await scanDatabaseCleanupWorldbooks({
        worldNames: ['Hit', 'Clean', 'ImportedOnly'],
        signal: abort.signal,
        yieldMs: 0,
        readBook: async (name) => { stoppedCalls.push(name); if (name === 'Hit') abort.abort(); return clone(books[name]); },
    });
    assert.equal(stopped.cancelled, true);
    assert.deepEqual(stoppedCalls, ['Hit']);
});

test('cleanup writes through the per-book lock, refreshes the list and reports statistics', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    try {
        const original = {
            entries: {
                0: entry(0, '普通设定'),
                1: entry(1, 'TavernDB-ACU-AgentWorldbookConfig: enabled'),
                2: entry(2, 'ACU-[scope]-总结条目1'),
                3: entry(3, '外部导入-保留资料'),
            },
        };
        let activeSaves = 0;
        let maxActiveSaves = 0;
        let listRefreshes = 0;
        const saved = [];
        const ctx = {
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            fetchWorldInfo: async () => clone(original),
            saveWorldInfo: async (name, payload) => {
                activeSaves += 1;
                maxActiveSaves = Math.max(maxActiveSaves, activeSaves);
                await new Promise((resolve) => setTimeout(resolve, 8));
                saved.push({ name, payload });
                activeSaves -= 1;
            },
            updateWorldInfoList: async () => { listRefreshes += 1; },
        };
        globalThis.SillyTavern = { getContext: () => ctx };
        globalThis.fetch = async (url, init = {}) => {
            if (String(url).includes('/api/worldinfo/get')) {
                return { ok: true, status: 200, json: async () => clone(original) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };
        const [first, second] = await Promise.all([
            cleanDatabaseWorldbook('Book', { cleanupDefault: true, cleanupImported: false }),
            cleanDatabaseWorldbook('Book', { cleanupDefault: true, cleanupImported: true }),
        ]);
        assert.equal(first.ok, true);
        assert.equal(second.ok, true);
        assert.equal(maxActiveSaves, 1, 'concurrent cleans of one book serialize through withWorldbookWriteLock');
        assert.equal(saved.length, 2);
        assert.equal(listRefreshes, 2);
        assert.deepEqual(Object.values(saved[0].payload.entries).map((item) => item.uid), [0, 3]);
        assert.deepEqual(Object.values(saved[1].payload.entries).map((item) => item.uid), [0]);

        const batch = await cleanDatabaseWorldbooks([{ name: 'Book', cleanupDefault: true, cleanupImported: false }]);
        assert.equal(batch.cleanedBooks, 1);
        assert.equal(batch.cleanedEntries, 2);
        assert.equal(batch.failedBooks.length, 0);
        assert.equal(saved.length, 3);
        assert.equal(listRefreshes, 3);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('pure copy saves a filtered new worldbook without modifying the source and appends sequence on collision', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    try {
        const books = new Map([
            ['Book', {
                entries: {
                    0: entry(0, '普通手写条目'),
                    1: entry(1, 'TavernDB-ACU-AgentWorldbookConfig: enabled'),
                    2: entry(2, 'ACU-[scope]-总结条目1'),
                    3: entry(3, '外部导入-用户资料'),
                    4: entry(4, `角色原文 ${skillBlock}`),
                },
            }],
        ]);
        const originalBefore = clone(books.get('Book'));
        let listRefreshes = 0;
        const ctx = {
            getWorldInfoNames: () => [...books.keys()],
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            extensionSettings: { worldbook_organizer: {} },
            saveWorldInfo: async (name, payload) => { books.set(name, clone(payload)); },
            updateWorldInfoList: async () => { listRefreshes += 1; },
        };
        globalThis.SillyTavern = { getContext: () => ctx };
        globalThis.fetch = async (url, init = {}) => {
            const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
            if (String(url).includes('/api/worldinfo/get')) {
                return { ok: true, status: 200, json: async () => clone(books.get(body.name) || { entries: {} }) };
            }
            if (String(url).includes('/api/worldinfo/list')) {
                return { ok: true, status: 200, json: async () => [...books.keys()].map((file_id) => ({ file_id })) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };
        const first = await saveDatabasePureCopy('Book', { cleanupDefault: true, cleanupImported: false, stripAgentMeta: false });
        assert.equal(first.ok, true);
        assert.equal(first.name, 'Book（纯净设定）');
        assert.equal(first.removedCount, 2);
        assert.equal(first.strippedCount, 0);
        assert.deepEqual(books.get('Book'), originalBefore, 'source worldbook must stay untouched');
        const copiedEntries = Object.values(books.get(first.name).entries);
        assert.deepEqual(copiedEntries.map((item) => item.uid), [0, 3, 4]);
        assert.equal(copiedEntries.find((item) => item.uid === 0).comment, '普通手写条目');
        assert.equal(copiedEntries.find((item) => item.uid === 3).comment, '外部导入-用户资料');
        assert.match(copiedEntries.find((item) => item.uid === 4).comment, /ACU_SKILL_META_START/);
        assert.equal(listRefreshes, 1);

        const second = await saveDatabasePureCopy('Book', { cleanupDefault: true, cleanupImported: true, stripAgentMeta: true });
        assert.equal(second.ok, true);
        assert.equal(second.name, 'Book（纯净设定） (1)');
        assert.equal(second.removedCount, 3);
        assert.equal(second.strippedCount, 1);
        assert.deepEqual(books.get('Book'), originalBefore, 'source stays untouched after repeated copies');
        assert.deepEqual(Object.values(books.get(second.name).entries).map((item) => item.uid), [0, 4]);
        assert.equal(books.get(second.name).entries[4].content, 'body-4');
        assert.equal(books.get(second.name).entries[4].comment, '角色原文');
        assert.equal(listRefreshes, 2);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('pure copy batch creates one filtered copy per selected source and reports saved totals', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    try {
        const books = new Map([
            ['Alpha', { entries: { 0: entry(0, 'Alpha 手写'), 1: entry(1, 'TavernDB-ACU-OutlineTable: x') } }],
            ['Beta', { entries: { 0: entry(0, 'Beta 手写'), 1: entry(1, 'ACU-[scope]-重要人物条目1'), 2: entry(2, '外部导入-Beta') } }],
        ]);
        const before = new Map([...books].map(([name, book]) => [name, clone(book)]));
        const ctx = {
            getWorldInfoNames: () => [...books.keys()],
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            extensionSettings: { worldbook_organizer: {} },
            saveWorldInfo: async (name, payload) => { books.set(name, clone(payload)); },
            updateWorldInfoList: async () => {},
        };
        globalThis.SillyTavern = { getContext: () => ctx };
        globalThis.fetch = async (url, init = {}) => {
            const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
            if (String(url).includes('/api/worldinfo/get')) return { ok: true, status: 200, json: async () => clone(books.get(body.name) || { entries: {} }) };
            if (String(url).includes('/api/worldinfo/list')) return { ok: true, status: 200, json: async () => [...books.keys()].map((file_id) => ({ file_id })) };
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };
        const outcome = await saveDatabasePureCopies([
            { name: 'Alpha', cleanupDefault: true, cleanupImported: false, stripAgentMeta: false },
            { name: 'Beta', cleanupDefault: true, cleanupImported: false, stripAgentMeta: false },
        ]);
        assert.equal(outcome.savedBooks, 2);
        assert.deepEqual(outcome.savedNames, ['Alpha（纯净设定）', 'Beta（纯净设定）']);
        assert.equal(outcome.failedBooks.length, 0);
        assert.equal(books.get('Alpha').entries[0].comment, 'Alpha 手写');
        assert.equal(books.get('Alpha').entries[1].comment, 'TavernDB-ACU-OutlineTable: x');
        assert.deepEqual(Object.values(books.get('Alpha（纯净设定）').entries).map((item) => item.uid), [0]);
        assert.deepEqual(Object.values(books.get('Beta（纯净设定）').entries).map((item) => item.uid), [0, 2]);
        assert.equal(books.get('Beta').entries[1].comment, 'ACU-[scope]-重要人物条目1');
        assert.deepEqual(books.get('Alpha'), before.get('Alpha'));
        assert.deepEqual(books.get('Beta'), before.get('Beta'));
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('cleanup entry point stays lazy and the settings button is confined to the advanced pane', () => {
    const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const settings = read('src/panel-settings.js');
    const advancedStart = settings.indexOf('data-settings-pane="advanced"');
    assert.ok(advancedStart > 0);
    const buttonPos = settings.indexOf('data-open-db-cleanup', advancedStart);
    assert.ok(buttonPos > advancedStart);
    assert.match(settings.slice(buttonPos, buttonPos + 220), />扫描并清理数据库残留条目<\/button>/);
    assert.doesNotMatch(settings, /^\s*import\s+[^;]*panel-db-cleanup/m);
    assert.match(settings, /import\('\.\/panel-db-cleanup\.js'\)/);

    const detect = read('src/database-entry-detect.js');
    assert.doesNotMatch(detect, /from\s+['"][^'"]*(?:entry-groups|panel-window|host\.js)/);
    const autoGroup = read('src/entry-groups/database-auto-group.js');
    assert.match(autoGroup, /from\s+'\.\.\/database-entry-detect\.js'/);
    assert.doesNotMatch(autoGroup, /function classifyDatabaseEntry/);
    const host = read('src/host.js');
    const scanStart = host.indexOf('export async function scanWorldbookFingerprintsStream');
    assert.match(host.slice(scanStart, scanStart + 900), /import\('\.\/database-entry-detect\.js'\)/);
    assert.doesNotMatch(host.slice(scanStart, scanStart + 900), /entry-groups\/database-auto-group\.js/);
    const dedup = read('src/panel-dedup.js');
    assert.match(dedup, /import\('\.\/database-entry-detect\.js'\)/);
    assert.doesNotMatch(dedup, /entry-groups\/database-auto-group\.js/);
    const replaceHost = read('src/character-replace-host.js');
    assert.match(replaceHost, /from\s+'\.\/database-entry-detect\.js'/);
});

test('cleanup dialog shows the runtime hint and keeps imported/meta cleanup unchecked by default', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevApi = globalThis.AutoCardUpdaterAPI;
    try {
        const books = {
            Book: {
                entries: {
                    0: entry(0, '普通设定'),
                    1: entry(1, 'TavernDB-ACU-AgentWorldbookConfig: enabled'),
                    2: entry(2, '外部导入-资料手册'),
                    3: entry(3, `角色原文 ${skillBlock}`),
                },
            },
        };
        globalThis.AutoCardUpdaterAPI = {};
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => Object.keys(books),
                extensionSettings: { worldbook_organizer: {} },
                getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            }),
        };
        globalThis.fetch = async (url, init = {}) => {
            const body = init.body ? JSON.parse(init.body) : {};
            if (String(url).includes('/api/worldinfo/get')) return { ok: true, status: 200, json: async () => clone(books[body.name]) };
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };
        await openDatabaseCleanupModal({ stack: true });
        const modal = document.querySelector('.wbo-db-cleanup-modal');
        assert.ok(modal);
        assert.match(modal.querySelector('[data-db-cleanup-runtime-hint]')?.textContent || '', /检测到数据库插件当前仍处于启用状态，当前对话绑定的世界书在下次同步时可能会重新生成条目/);
        assert.equal(modal.querySelector('[data-db-cleanup-book-check]')?.checked, true);
        assert.equal(modal.querySelector('[data-db-cleanup-imported-check]')?.checked, false);
        assert.equal(modal.querySelector('[data-db-cleanup-strip-meta]')?.checked, false);
        assert.match(modal.querySelector('[data-db-cleanup-strip-meta]')?.closest('label')?.textContent || '', /只清理注释块，绝不删除角色条目本身/);
        assert.equal(modal.querySelector('[data-db-cleanup-apply]')?.disabled, false);
        assert.equal(modal.querySelector('[data-db-cleanup-save-copy]')?.textContent.trim(), '另存纯净副本');
        assert.equal(modal.querySelector('[data-db-cleanup-save-copy]')?.getAttribute('title'), '另存为纯净副本（不含数据库条目，不改动原世界书）');
        assert.equal(modal.querySelector('[data-db-cleanup-save-copy]')?.disabled, false);
        modal.querySelector('.wbo-modal-close')?.click();
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        if (prevApi === undefined) delete globalThis.AutoCardUpdaterAPI;
        else globalThis.AutoCardUpdaterAPI = prevApi;
        dom.restore();
    }
});

test('meta-only worldbooks are scanned and cleaned by stripping comments without deleting entries', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    try {
        const books = new Map([['MetaOnly', {
            entries: {
                0: entry(0, `角色设定 ${skillBlock}`),
                1: entry(1, `角色档案 ${takeoverBlock}`),
            },
        }]]);
        const scanned = await scanDatabaseCleanupWorldbooks({
            worldNames: ['MetaOnly'], yieldMs: 0,
            readBook: async () => clone(books.get('MetaOnly')),
        });
        assert.deepEqual(scanned.results.map((item) => item.name), ['MetaOnly']);
        assert.equal(scanned.results[0].total, 0);
        assert.equal(scanned.results[0].metaEntries.length, 2);

        let savedPayload = null;
        let listRefreshes = 0;
        const ctx = {
            getWorldInfoNames: () => [...books.keys()],
            extensionSettings: { worldbook_organizer: {} },
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            saveWorldInfo: async (name, payload) => { savedPayload = { name, payload: clone(payload) }; },
            updateWorldInfoList: async () => { listRefreshes += 1; },
        };
        globalThis.SillyTavern = { getContext: () => ctx };
        globalThis.fetch = async (url, init = {}) => {
            const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
            if (String(url).includes('/api/worldinfo/get')) return { ok: true, status: 200, json: async () => clone(books.get(body.name)) };
            if (String(url).includes('/api/worldinfo/list')) return { ok: true, status: 200, json: async () => [...books.keys()].map((file_id) => ({ file_id })) };
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };
        await openDatabaseCleanupModal({ stack: true });
        const modal = document.querySelector('.wbo-db-cleanup-modal');
        assert.ok(modal);
        assert.equal(modal.querySelectorAll('[data-db-cleanup-book]').length, 1);
        assert.equal(modal.querySelector('[data-db-cleanup-book]')?.getAttribute('data-db-cleanup-book'), 'MetaOnly');
        const applyBtn = modal.querySelector('[data-db-cleanup-apply]');
        const metaCheck = modal.querySelector('[data-db-cleanup-strip-meta]');
        assert.equal(applyBtn?.disabled, true, 'meta-only book needs the explicit metadata option before cleanup is actionable');
        metaCheck.checked = true;
        metaCheck.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(applyBtn?.disabled, false);
        applyBtn.click();
        for (let i = 0; i < 80 && !savedPayload; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok(savedPayload, 'meta-only cleanup should write back the selected book');
        assert.equal(savedPayload.name, 'MetaOnly');
        assert.deepEqual(Object.values(savedPayload.payload.entries).map((item) => item.uid), [0, 1]);
        assert.equal(savedPayload.payload.entries[0].comment, '角色设定');
        assert.equal(savedPayload.payload.entries[1].comment, '角色档案');
        assert.equal(savedPayload.payload.entries[0].content, 'body-0');
        assert.doesNotMatch(JSON.stringify(savedPayload.payload), /ACU_(?:SKILL|AGENT_WORLDBOOK_TAKEOVER)_META_(?:START|END)/);
        assert.equal(listRefreshes, 1);
        assert.match(modal.querySelector('[data-db-cleanup-result]')?.textContent || '', /清理了 1 本世界书、共 2 条/);
        modal.querySelector('.wbo-modal-close')?.click();
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});
