import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    classifyWorldbooks,
    exportConfigData,
    importConfigData,
    installMockNativeFilterDom,
    normalizeSettings,
    DEFAULT_SETTINGS,
} from './core-prelude.mjs';
import {
    clearLastActivatedWorldInfo,
    collectMountedWorldbooks,
    countEntriesTokensBatched,
    estimateTokenCountFallback,
    extractActivatedWorldInfoRefs,
    extractRawEntriesForTokenCount,
    filterAndSortInspectorBooks,
    getLastActivatedWorldInfoSnapshot,
    recordLastActivatedWorldInfo,
    resolveTokenCounter,
    summarizeAllBooks,
    summarizeBookEntries,
} from '../src/core/token-inspector.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

function setupWorldInfoDrawer(dom, worldNames, selectedGlobal = []) {
    const wiDrawer = dom.doc.createElement('div');
    wiDrawer.id = 'WorldInfo';
    const hdr = dom.doc.createElement('div');
    hdr.className = 'flex-container';
    const pinDiv = dom.doc.createElement('div');
    pinDiv.id = 'WI_panel_pin_div';
    hdr.appendChild(pinDiv);
    wiDrawer.appendChild(hdr);

    const globalSel = dom.doc.createElement('select');
    globalSel.id = 'world_info';
    globalSel.multiple = true;
    const selectedSet = new Set(selectedGlobal);
    worldNames.forEach((name, idx) => {
        const opt = dom.doc.createElement('option');
        opt.value = String(idx);
        opt.textContent = name;
        opt.selected = selectedSet.has(name);
        globalSel.appendChild(opt);
    });
    wiDrawer.appendChild(globalSel);
    dom.doc.body.appendChild(wiDrawer);
    return { wiDrawer, globalSel };
}

test('token summary separates blue constant vs green selective, excludes disabled, and sorts properly', () => {
    const entries = [
        { uid: '1', title: '小蓝灯', constant: true, disabled: false, tokens: 120, originalIndex: 0 },
        { uid: '2', title: '大绿灯', constant: false, disabled: false, tokens: 500, originalIndex: 1 },
        { uid: '3', title: '已禁用大条目', constant: true, disabled: true, tokens: 900, originalIndex: 2 },
        { uid: '4', title: '中蓝灯', constant: true, disabled: false, tokens: 300, originalIndex: 3 },
    ];
    const summary = summarizeBookEntries(entries);
    assert.equal(summary.totalEntries, 4);
    assert.equal(summary.enabledCount, 3);
    assert.equal(summary.disabledCount, 1);
    assert.equal(summary.blueCount, 2);
    assert.equal(summary.greenCount, 1);
    assert.equal(summary.blueTokens, 420);
    assert.equal(summary.greenTokens, 500);
    assert.equal(summary.enabledTokens, 920);
    assert.equal(summary.disabledTokens, 900);

    const books = [
        { name: '轻书', displayTitle: '轻书', mountedActive: true, originalIndex: 0, entries: [entries[0]], summary: summarizeBookEntries([entries[0]]) },
        { name: '重书', displayTitle: '重书', mountedActive: true, originalIndex: 1, entries, summary },
    ];
    const agg = summarizeAllBooks(books);
    assert.equal(agg.activeBookCount, 2);
    assert.equal(agg.enabledEntryCount, 4);
    assert.equal(agg.blueTokens, 540);
    assert.equal(agg.greenTokens, 500);
    assert.equal(agg.totalTokens, 1040);

    // Default sort: books desc, entries desc, disabled excluded
    const sorted = filterAndSortInspectorBooks(books, { sortBy: 'tokens-desc', showDisabled: false });
    assert.deepEqual(sorted.map((x) => x.book.name), ['重书', '轻书']);
    assert.deepEqual(sorted[0].entries.map((e) => e.uid), ['2', '4', '1']);

    // Show disabled + original order
    const withDisabled = filterAndSortInspectorBooks(books, { sortBy: 'original', showDisabled: true });
    assert.deepEqual(withDisabled.map((x) => x.book.name), ['轻书', '重书']);
    assert.deepEqual(withDisabled[1].entries.map((e) => e.uid), ['1', '2', '3', '4']);

    // Light filter
    const onlyGreen = filterAndSortInspectorBooks(books, { lightFilter: 'green' });
    assert.deepEqual(onlyGreen[0].entries.map((e) => e.uid), ['2']);
    assert.equal(onlyGreen[1].entries.length, 0);

    // Search entry title vs book name
    const searchEntry = filterAndSortInspectorBooks(books, { query: '中蓝' });
    assert.deepEqual(searchEntry.map((x) => x.book.name), ['重书']);
    assert.deepEqual(searchEntry[0].entries.map((e) => e.uid), ['4']);
});

test('fallback estimator, native tokenizer failure degradation, and abortable batch counting', async () => {
    assert.equal(estimateTokenCountFallback(''), 0);
    assert.equal(estimateTokenCountFallback('   \n '), 0);
    assert.ok(estimateTokenCountFallback('你好世界测试') > 0);
    assert.ok(estimateTokenCountFallback('hello world test') > 0);

    assert.equal(resolveTokenCounter({}).mode, 'estimate');
    assert.equal(resolveTokenCounter({ getTokenCount: () => 5 }).mode, 'sync');
    assert.equal(resolveTokenCounter({ getTokenCountAsync: async () => 5 }).mode, 'async');

    const raw = extractRawEntriesForTokenCount({
        entries: {
            0: { uid: 10, comment: 'A', content: '一段测试正文', constant: true, disable: false, displayIndex: 2 },
            1: { uid: 11, comment: 'B', content: '   ', constant: false, disable: false, displayIndex: 1 },
            2: { uid: 12, comment: 'C', content: 'Another entry text', constant: false, disable: true, displayIndex: 3 },
        },
    });
    assert.deepEqual(raw.map((e) => e.uid), ['11', '10', '12']);

    // Failing native tokenizer degrades gracefully and strips content
    let calls = 0;
    const degraded = await countEntriesTokensBatched(raw, {
        counter: {
            mode: 'async',
            count: async () => {
                calls += 1;
                throw new Error('tokenizer boom');
            },
        },
        batchSize: 1,
        yieldFn: async () => {},
    });
    assert.equal(degraded.aborted, false);
    assert.equal(degraded.isEstimated, true);
    assert.equal(calls, 1, 'should degrade after first failure instead of spamming host tokenizer');
    assert.equal(Object.hasOwn(degraded.entries[0], 'content'), false, 'content must be stripped immediately');
    assert.equal(degraded.entries[0].tokens, 0, 'whitespace entry skips tokenizer');
    assert.ok(degraded.entries[1].tokens > 0);

    // Abort mid-batch stops immediately
    const controller = new AbortController();
    let countCalls = 0;
    const aborted = await countEntriesTokensBatched(raw, {
        counter: {
            mode: 'async',
            count: async () => {
                countCalls += 1;
                controller.abort();
                return 42;
            },
        },
        signal: controller.signal,
        batchSize: 1,
        yieldFn: async () => {},
    });
    assert.equal(aborted.aborted, true);
    assert.equal(aborted.entries.length, 0);
    assert.equal(countCalls, 1);
});

test('last-activated snapshot stores only { bookName, uid } and clears cleanly', () => {
    clearLastActivatedWorldInfo();
    assert.equal(getLastActivatedWorldInfoSnapshot(), null);

    const refs = extractActivatedWorldInfoRefs([
        { world: '全局书A', uid: 1, content: '绝不保留的正文', comment: '敏感标题', key: ['密钥'] },
        { world: '全局书A', uid: '1', content: '重复条目' },
        { bookName: '角色书B', uid: 7, content: '另一段正文' },
        { uid: 9, content: '无书名跳过' },
    ]);
    assert.deepEqual(refs, [
        { bookName: '全局书A', uid: '1' },
        { bookName: '角色书B', uid: '7' },
    ]);
    assert.deepEqual(Object.keys(refs[0]).sort(), ['bookName', 'uid']);

    recordLastActivatedWorldInfo({ activatedEntries: [{ world: '全局书A', uid: 1, content: 'secret' }, { world: '全局书A', uid: 2, content: 'secret2' }] }, 12345);
    const snap = getLastActivatedWorldInfoSnapshot();
    assert.equal(snap.recordedAt, 12345);
    assert.equal(snap.items.length, 2);
    assert.equal(snap.items[0].content, undefined);

    const scoped = summarizeBookEntries([
        { uid: '1', constant: true, disabled: false, tokens: 100 },
        { uid: '2', constant: false, disabled: false, tokens: 200 },
        { uid: '3', constant: true, disabled: false, tokens: 999 },
    ], { hitUids: new Set(['1', '2']) });
    assert.equal(scoped.totalEntries, 2);
    assert.equal(scoped.enabledTokens, 300);

    clearLastActivatedWorldInfo();
    assert.equal(getLastActivatedWorldInfoSnapshot(), null);
});

test('collectMountedWorldbooks deduplicates global, primary, and extra character books', () => {
    const mounted = collectMountedWorldbooks({
        globalBooks: ['全局1', '共用书'],
        currentCharacter: { name: '测试角色', avatar: 'hero.png', data: { extensions: { world: '共用书' } } },
        charLore: [{ name: 'hero', extraBooks: ['附加1'] }],
        worldNamesSet: new Set(['全局1', '共用书', '附加1', '未挂载']),
    });
    assert.deepEqual(mounted.map((m) => m.name), ['全局1', '共用书', '附加1']);
    assert.equal(mounted[0].isGlobal, true);
    assert.equal(mounted[1].isGlobal, true);
    assert.equal(mounted[1].isCharPrimary, true);
    assert.equal(mounted[2].isCharExtra, true);
    assert.equal(mounted[2].charAvatar, 'hero.png');
});

test('showNativeTokenBtn defaults, migration, backup round-trip, and merged/split quick action modes', async () => {
    assert.equal(DEFAULT_SETTINGS.showNativeTokenBtn, true);
    assert.equal(normalizeSettings(null).showNativeTokenBtn, true);
    assert.equal(normalizeSettings({ showNativeTokenBtn: false }).showNativeTokenBtn, false);

    // Legacy all-off migration stays 'off' when showNativeTokenBtn is absent
    assert.equal(normalizeSettings({
        showNativeExcludeBtn: false,
        showNativeEntrySearchBtn: false,
    }).nativeQuickActionsMode, 'off');

    // Explicit showNativeTokenBtn: true prevents auto-off migration
    assert.equal(normalizeSettings({
        showNativeExcludeBtn: false,
        showNativeEntrySearchBtn: false,
        showNativeTokenBtn: true,
    }).nativeQuickActionsMode, 'merged');

    // Backup export / import round-trip
    const src = normalizeSettings({ nativeQuickActionsMode: 'split', showNativeTokenBtn: false });
    const exported = exportConfigData(src);
    const dst = normalizeSettings(null);
    assert.equal(importConfigData(dst, exported).ok, true);
    assert.equal(dst.showNativeTokenBtn, false);

    // DOM checks for merged and split quick actions
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const panelMod = await import('../src/panel.js');
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const prevHost = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    try {
        setupWorldInfoDrawer(dom, ['书A'], ['书A']);
        const settings = normalizeSettings({ nativeQuickActionsMode: 'merged', showNativeTokenBtn: true });
        const classification = classifyWorldbooks({ worldNames: ['书A'], bindingMap: new Map(), settings });
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => ['书A'],
                getTokenCountAsync: async (t) => String(t).length,
                extensionSettings: {},
                characters: [],
            }),
        };
        globalThis.fetch = async () => ({
            ok: true,
            json: async () => ({ entries: { 1: { uid: 1, comment: 'E1', content: 'abcde', constant: true, disable: false } } }),
        });
        bindPanelCallbacks({
            getState: () => ({ settings, classification, bindingMap: new Map() }),
            onMutation: async () => {},
        });

        // Merged mode: Quick Hub footer includes Token 占用
        panelMod.syncNativeQuickActionsUi();
        const mergedBtn = dom.doc.getElementById('wbo-wi-merged-btn');
        assert.ok(mergedBtn);
        mergedBtn.click();
        const openTokBtn = dom.doc.getElementById('wbo-qe-open-token');
        assert.ok(openTokBtn, 'merged Quick Hub footer exposes Token 占用 entry');
        openTokBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(dom.doc.getElementById('wbo-quick-exclude-backdrop'), null, 'Quick Hub closes after launching Token Inspector');
        assert.ok(dom.doc.querySelector('.wbo-tok-modal'), 'Token Inspector modal opens from Quick Hub');
        dom.doc.querySelector('.wbo-tok-modal [data-tok-close]')?.click();

        // Split mode with showNativeTokenBtn: true
        settings.nativeQuickActionsMode = 'split';
        settings.showNativeTokenBtn = true;
        panelMod.syncNativeQuickActionsUi();
        assert.ok(dom.doc.getElementById('wbo-wi-token-btn'));

        // Split mode with showNativeTokenBtn: false
        settings.showNativeTokenBtn = false;
        panelMod.syncNativeQuickActionsUi();
        assert.equal(dom.doc.getElementById('wbo-wi-token-btn'), null);

        // Split mode with all 4 disabled removes container completely
        settings.showNativeComboBtn = false;
        settings.showNativeExcludeBtn = false;
        settings.showNativeEntrySearchBtn = false;
        settings.showNativeTokenBtn = false;
        panelMod.syncNativeQuickActionsUi();
        assert.equal(dom.doc.getElementById('wbo-wi-quick-actions'), null);
    } finally {
        panelMod.teardownPanels();
        globalThis.SillyTavern = prevHost;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Token Inspector modal aborts in-flight reads on close and supports in-place entry/global/primary toggles', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const { openTokenInspectorModal, closeTokenInspectorModal } = await import('../src/panel-token-inspector.js');
    const prevHost = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;

    const payloads = {
        全局书: {
            entries: {
                1: { uid: 1, comment: '常驻规则', content: 'abcdefghij', constant: true, disable: false, displayIndex: 1 },
                2: { uid: 2, comment: '按需设定', content: '12345', constant: false, disable: false, displayIndex: 2 },
            },
        },
        角色主书: {
            entries: {
                10: { uid: 10, comment: '角色核心', content: 'xxxxxx', constant: true, disable: false, displayIndex: 1 },
            },
        },
    };
    const editCalls = [];
    let abortedSignal = null;
    let resolveSlowFetch = null;

    try {
        const { globalSel } = setupWorldInfoDrawer(dom, ['全局书', '角色主书'], ['全局书']);
        const settings = normalizeSettings({});
        const classification = classifyWorldbooks({ worldNames: ['全局书', '角色主书'], bindingMap: new Map(), settings });
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => ['全局书', '角色主书'],
                getTokenCountAsync: async (t) => String(t).length,
                extensionSettings: {},
                characterId: 0,
                characters: [{ name: '测试角色', avatar: 'hero.png', data: { extensions: { world: '角色主书' } } }],
            }),
        };

        // 1. Abort on close during slow fetch
        globalThis.fetch = async (url, init = {}) => {
            if (url === '/api/worldinfo/get') {
                abortedSignal = init.signal || null;
                return await new Promise((resolve) => { resolveSlowFetch = resolve; });
            }
            return { ok: true, json: async () => ({}) };
        };
        bindPanelCallbacks({
            getState: () => ({ settings, classification, bindingMap: new Map() }),
            onMutation: async () => {},
        });

        openTokenInspectorModal();
        assert.ok(dom.doc.querySelector('.wbo-tok-modal'));
        closeTokenInspectorModal();
        assert.equal(abortedSignal?.aborted, true, 'closing modal aborts in-flight worldbook fetch');
        resolveSlowFetch?.({ ok: true, json: async () => payloads.全局书 });
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(dom.doc.querySelector('.wbo-tok-modal'), null, 'closed modal never re-mounts or writes DOM');

        // 2. Full load + in-place entry toggle (preserving scrollTop) + global toggle + primary suspend/restore
        globalThis.fetch = async (url, init = {}) => {
            const body = JSON.parse(init.body || '{}');
            if (url === '/api/worldinfo/get') {
                const clone = JSON.parse(JSON.stringify(payloads[body.name] || { entries: {} }));
                return { ok: true, json: async () => clone };
            }
            if (url === '/api/worldinfo/edit') {
                editCalls.push({ name: body.name, entries: body.data.entries });
                payloads[body.name] = JSON.parse(JSON.stringify(body.data));
                return { ok: true, json: async () => ({ ok: true }) };
            }
            return { ok: true, json: async () => ({}) };
        };

        openTokenInspectorModal();
        await new Promise((r) => setTimeout(r, 50));

        const modal = dom.doc.querySelector('.wbo-tok-modal');
        assert.ok(modal);
        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '21');

        // Expand 全局书 and preserve scrollTop across entry toggle
        const scrollEl = modal.querySelector('[data-tok-scroll]');
        scrollEl.scrollTop = 123;
        const expandBtn = [...modal.querySelectorAll('[data-tok-expand]')].find((b) => b.getAttribute('data-tok-expand') === '全局书');
        expandBtn.click();

        const entryToggle = [...modal.querySelectorAll('[data-tok-entry-toggle]')].find(
            (el) => el.getAttribute('data-tok-entry-toggle') === '全局书' && el.getAttribute('data-tok-uid') === '1',
        );
        assert.ok(entryToggle);
        entryToggle.checked = false;
        entryToggle.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(editCalls.length, 1);
        assert.equal(editCalls[0].name, '全局书');
        assert.equal(editCalls[0].entries['1'].disable, true, 'entry toggle writes disable: true');
        assert.equal(scrollEl.scrollTop, 123, 'in-place entry toggle preserves scrollTop');
        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '11', 'summary drops 10 disabled tokens');

        // Global book switch unmounts 全局书 in-place
        const globalToggle = [...modal.querySelectorAll('[data-tok-book-global]')].find(
            (el) => el.getAttribute('data-tok-book-global') === '全局书',
        );
        assert.ok(globalToggle);
        globalToggle.checked = false;
        globalToggle.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(globalSel.querySelectorAll('option')[0].selected, false);
        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '6', 'summary drops unmounted global book');

        // Primary book batch suspend & restore via single edit request per direction
        const suspendBtn = modal.querySelector('[data-tok-book-suspend="角色主书"]');
        assert.ok(suspendBtn);
        suspendBtn.click();
        await new Promise((r) => setTimeout(r, 10));
        dom.doc.querySelector('[data-wbo-confirm-ok]')?.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(editCalls.length, 2);
        assert.equal(editCalls[1].name, '角色主书');
        assert.equal(editCalls[1].entries['10'].disable, true);
        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '0');

        // Restore suspended primary book
        const restoreBtn = modal.querySelector('[data-tok-book-suspend="角色主书"]');
        assert.equal(restoreBtn?.textContent?.trim(), '恢复本册');
        restoreBtn.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(editCalls.length, 3);
        assert.equal(editCalls[2].entries['10'].disable, false);
        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '6');

        closeTokenInspectorModal();
    } finally {
        closeTokenInspectorModal();
        globalThis.SillyTavern = prevHost;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('static red-line guardrails for Token Inspector CSS and JS', () => {
    const css = read('styles/83-token-inspector.css');
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'zero hardcoded hex colors');
    assert.doesNotMatch(css, /\brgba?\s*\(/i, 'zero hardcoded rgb/rgba colors');
    assert.doesNotMatch(css, /backdrop-filter|\bblur\s*\(/i, 'zero unguarded backdrop-filter/blur');

    for (const rel of ['src/core/token-inspector.js', 'src/panel-token-inspector.js']) {
        const js = read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        assert.doesNotMatch(js, /\b(?:confirm|alert|prompt)\s*\(/, `${rel}: zero native dialogs`);
        assert.doesNotMatch(js, /\.scrollIntoView\s*\(/, `${rel}: zero scrollIntoView`);
        assert.doesNotMatch(js, /\bexecCommand\b/, `${rel}: zero execCommand`);
        assert.doesNotMatch(js, /\.focus\s*\(/, `${rel}: zero unguarded focus()`);
    }

    const panelJs = read('src/panel-token-inspector.js');
    assert.match(panelJs, /data-tok-search[^>]*spellcheck="false"/, 'search input has spellcheck="false"');
    assert.match(panelJs, /wboIcon\(/, 'uses unified wboIcon helper');
});
