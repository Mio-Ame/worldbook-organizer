import assert from 'node:assert/strict';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const clone = (value) => JSON.parse(JSON.stringify(value));
const flush = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const decodeEscaped = (value) => String(value ?? '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

async function waitFor(getValue, { timeout = 2500, interval = 5 } = {}) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const value = getValue();
        if (value) return value;
        await flush(interval);
    }
    assert.fail('Timed out waiting for fixture state');
}

test('panel database status uses user-facing sync wording and Agent titles hide metadata without changing stored comments', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevApi = globalThis.AutoCardUpdaterAPI;
    const prevWindowApi = globalThis.window?.AutoCardUpdaterAPI;
    const egPanel = await import('../src/entry-groups/panel.js');
    const skillBlock = '<!-- ACU_SKILL_META_START {"summary":"x"} ACU_SKILL_META_END -->';
    const takeoverOnly = '<!-- ACU_AGENT_WORLDBOOK_TAKEOVER_META_START {"hash":"x"} ACU_AGENT_WORLDBOOK_TAKEOVER_META_END -->';
    const book = {
        entries: {
            0: { uid: 0, comment: '普通设定', key: ['普通'], content: 'ordinary body', disable: false, displayIndex: 0 },
            1: { uid: 1, comment: 'ACU-[scope]-总结条目1', key: [], content: 'database summary body', disable: false, displayIndex: 1 },
            2: { uid: 2, comment: `角色原文 ${skillBlock}`, key: ['角色'], content: 'agent body', disable: false, displayIndex: 2 },
            3: { uid: 3, comment: takeoverOnly, key: ['接管'], content: 'agent body 2', disable: false, displayIndex: 3 },
        },
    };
    const egSettings = {
        lastOpenedBook: 'BookA',
        databaseAutoGroupingEnabled: true,
        books: {
            BookA: {
                databaseAutoGrouping: true,
                groups: [],
                assignments: {},
                ungroupedCollapsed: false,
            },
        },
    };
    const ctx = {
        characters: [],
        extensionSettings: { worldbook_entry_groups: egSettings },
        getWorldInfoNames: () => ['BookA'],
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        saveSettingsDebounced: () => {},
    };
    const callbacks = new Set();
    const api = {
        exportTableAsJson: () => ({}),
        importTableAsJson: async () => true,
        updateCell: async () => true,
        syncWorldbookEntries: async () => true,
        registerTableUpdateCallback: (fn) => callbacks.add(fn),
        unregisterTableUpdateCallback: (fn) => callbacks.delete(fn),
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.AutoCardUpdaterAPI = api;
    if (globalThis.window) globalThis.window.AutoCardUpdaterAPI = api;
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/get')) return { ok: true, status: 200, json: async () => clone(book) };
        return { ok: true, status: 200, json: async () => ({}) };
    };
    try {
        egPanel.bindPanelCallbacks({ getWorldNames: () => ['BookA'], refreshWorldList: async () => {}, openHostEditor: async () => {} });
        await egPanel.openEntryGroupsModal({ worldName: 'BookA' });
        const backdrop = dom.doc.getElementById('weg-modal-backdrop');
        assert.ok(backdrop, 'entry-groups modal mounts');
        backdrop.querySelector('#weg-btn-settings')?.click();
        const statusEl = await waitFor(() => {
            const node = dom.doc.querySelector('#weg-database-auto-status');
            return node && /自动同步中/.test(node.textContent) ? node : null;
        });
        assert.equal(statusEl.textContent, '已识别 1 条 · 自动同步中');
        assert.doesNotMatch(statusEl.textContent, /表格更新回调|回调已连接/);

        const agentRow = backdrop.querySelector('.weg-entry-row[data-weg-entry-row="2"]');
        assert.ok(agentRow, 'Agent takeover row renders in its original group');
        assert.equal(agentRow.querySelector('.weg-entry-title')?.textContent, '角色原文');
        assert.equal(agentRow.querySelector('.weg-agent-takeover-badge')?.textContent, 'Agent 接管');
        assert.doesNotMatch(agentRow.querySelector('.weg-entry-title')?.textContent || '', /ACU_|<!--/);

        const metadataOnlyRow = backdrop.querySelector('.weg-entry-row[data-weg-entry-row="3"]');
        assert.ok(metadataOnlyRow);
        assert.equal(decodeEscaped(metadataOnlyRow.querySelector('.weg-entry-title')?.textContent), takeoverOnly,
            'empty stripped display text falls back to the original title');

        assert.match(book.entries[2].comment, /ACU_SKILL_META_START/);
        assert.equal(book.entries[3].comment, takeoverOnly);
        assert.equal(book.entries[1].comment, 'ACU-[scope]-总结条目1');
    } finally {
        egPanel.teardownPanels();
        egPanel.bindPanelCallbacks(null);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        if (prevApi === undefined) delete globalThis.AutoCardUpdaterAPI;
        else globalThis.AutoCardUpdaterAPI = prevApi;
        if (globalThis.window) {
            if (prevWindowApi === undefined) delete globalThis.window.AutoCardUpdaterAPI;
            else globalThis.window.AutoCardUpdaterAPI = prevWindowApi;
        }
        dom.restore();
    }
});
