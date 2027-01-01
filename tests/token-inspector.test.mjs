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
    TOKENIZER_CONSECUTIVE_FAILURE_THRESHOLD,
    buildPreviewBreakdown,
    captureChatCompletionPromptReady,
    captureMessageReceivedTokens,
    clearLastActivatedWorldInfo,
    clearLastTurnTokenSnapshots,
    collectMountedWorldbooks,
    countActivePresetTokens,
    countCharacterAndPersonaTokens,
    countEntriesTokensBatched,
    estimateChatHistoryTokens,
    estimateTokenCountFallback,
    extractActivatedWorldInfoRefs,
    extractRawEntriesForTokenCount,
    filterAndSortInspectorBooks,
    formatTokenizerStatusTitle,
    getLastActivatedWorldInfoSnapshot,
    getLastPromptBreakdownSnapshot,
    getLastReplyTokenSnapshot,
    recordLastActivatedWorldInfo,
    hasPendingLastTurnSnapshots,
    materializePendingLastTurnSnapshots,
    resolveTokenCounter,
    stageChatCompletionPromptReady,
    stageLastActivatedWorldInfo,
    stageMessageReceivedTokens,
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

    assert.equal(resolveTokenCounter({}, { globalScope: {} }).mode, 'estimate');
    assert.equal(resolveTokenCounter({}, { globalScope: {} }).reason, 'missing-tokenizer');
    assert.deepEqual(resolveTokenCounter({ getTokenCount: () => 5 }, { globalScope: {} }).mode, 'sync');
    assert.equal(resolveTokenCounter({ getTokenCount: () => 5 }, { globalScope: {} }).source, 'ctx');
    assert.equal(resolveTokenCounter({ getTokenCountAsync: async () => 5 }, { globalScope: {} }).mode, 'async');
    assert.equal(resolveTokenCounter({ getTokenCountAsync: async () => 5 }, { globalScope: {} }).source, 'ctx');
    assert.equal(resolveTokenCounter({}, { tokenizersModule: { getTokenCountAsync: async () => 7 }, globalScope: {} }).source, 'module');
    assert.equal(resolveTokenCounter({}, { tokenizersModule: { getTokenCount: () => 7 }, globalScope: {} }).mode, 'sync');
    assert.equal(resolveTokenCounter({}, { globalScope: { getTokenCountAsync: async () => 9 } }).source, 'global');
    assert.equal(resolveTokenCounter({}, { globalScope: { getTokenCount: () => 9 } }).mode, 'sync');

    assert.equal(formatTokenizerStatusTitle({ mode: 'async' }), '已同步酒馆分词器（async）');
    assert.equal(formatTokenizerStatusTitle({ mode: 'sync' }), '已同步酒馆分词器（sync）');
    assert.equal(formatTokenizerStatusTitle({ mode: 'estimate', fallbackReason: 'missing-tokenizer' }), '未检测到宿主分词器');
    assert.equal(formatTokenizerStatusTitle({ mode: 'async', fallbackReason: 'call-failed' }), '宿主分词器调用失败，已回退估算');

    const raw = extractRawEntriesForTokenCount({
        entries: {
            0: { uid: 10, comment: 'A', content: '一段测试正文', constant: true, disable: false, displayIndex: 2 },
            1: { uid: 11, comment: 'B', content: '   ', constant: false, disable: false, displayIndex: 1 },
            2: { uid: 12, comment: 'C', content: 'Another entry text', constant: false, disable: true, displayIndex: 3 },
        },
    });
    assert.deepEqual(raw.map((e) => e.uid), ['11', '10', '12']);

    // Single transient failure falls back ONLY for that entry and does NOT degrade the whole batch
    const warnMessages = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnMessages.push(args.join(' '));
    try {
        let transientCalls = 0;
        const partial = await countEntriesTokensBatched(raw, {
            counter: {
                mode: 'async',
                count: async (txt) => {
                    transientCalls += 1;
                    if (transientCalls === 1) throw new Error('SECRET_ENTRY_BODY_MUST_NOT_LOG');
                    return String(txt).length;
                },
            },
            batchSize: 1,
            yieldFn: async () => {},
        });
        assert.equal(partial.aborted, false);
        assert.equal(partial.isEstimated, true);
        assert.equal(partial.fallbackReason, 'call-failed');
        assert.equal(partial.failureCount, 1);
        assert.equal(transientCalls, 2, 'single failure must not permanently degrade remaining entries');
        assert.equal(Object.hasOwn(partial.entries[0], 'content'), false, 'content must be stripped immediately');
        assert.equal(partial.entries[0].tokens, 0, 'whitespace entry skips tokenizer');
        assert.ok(partial.entries[1].tokens > 0, 'failed entry falls back to estimate');
        assert.equal(partial.entries[2].tokens, 'Another entry text'.length, 'subsequent entry still uses native tokenizer');
        assert.equal(warnMessages.length, 1, 'logs one lightweight warn per run');
        assert.doesNotMatch(warnMessages[0], /SECRET_ENTRY_BODY/, 'warn never prints prompt/entry text');

        // 3 consecutive failures trip degradation threshold so remaining entries stop calling host tokenizer
        const rawFive = [1, 2, 3, 4, 5].map((n) => ({
            uid: String(n),
            title: `T${n}`,
            constant: true,
            disabled: false,
            order: n,
            displayIndex: n,
            originalIndex: n - 1,
            content: `entry text ${n}`,
        }));
        let streakCalls = 0;
        const degraded = await countEntriesTokensBatched(rawFive, {
            counter: {
                mode: 'async',
                count: async () => {
                    streakCalls += 1;
                    throw new Error('tokenizer boom');
                },
            },
            batchSize: 1,
            yieldFn: async () => {},
        });
        assert.equal(degraded.aborted, false);
        assert.equal(degraded.isEstimated, true);
        assert.equal(degraded.fallbackReason, 'call-failed');
        assert.equal(streakCalls, TOKENIZER_CONSECUTIVE_FAILURE_THRESHOLD, 'trips degradation after 3 consecutive failures');
    } finally {
        console.warn = origWarn;
    }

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

test('collectMountedWorldbooks keeps isGlobal, isCharPrimary, and isCharExtra independent across single, group, and bindingMap sources', () => {
    const mounted = collectMountedWorldbooks({
        globalBooks: ['全局1', '共用书', '全局兼附加'],
        currentCharacter: { name: '测试角色', avatar: 'hero.png', data: { extensions: { world: '共用书' } } },
        charLore: [{ name: 'hero', extraBooks: ['附加1', '全局兼附加'] }],
        worldNamesSet: new Set(['全局1', '共用书', '附加1', '全局兼附加', '未挂载']),
    });
    assert.deepEqual(mounted.map((m) => m.name), ['全局1', '共用书', '全局兼附加', '附加1']);
    assert.equal(mounted[0].isGlobal, true);
    assert.equal(mounted[0].isCharPrimary, false);
    assert.equal(mounted[1].isGlobal, true);
    assert.equal(mounted[1].isCharPrimary, true);
    assert.equal(mounted[1].isCharExtra, false);
    assert.equal(mounted[2].isGlobal, true);
    assert.equal(mounted[2].isCharExtra, true);
    assert.equal(mounted[3].isGlobal, false);
    assert.equal(mounted[3].isCharExtra, true);
    assert.equal(mounted[3].charAvatar, 'hero.png');

    // Enriches shallow group-chat characters via cachedCharBindings + bindingMap + charName match
    const bindingMap = new Map([
        ['群角色主书', [{ avatar: 'alice.png', charName: '爱丽丝', source: 'primary' }]],
        ['群角色附加书', [{ avatar: 'bob.png', charName: '鲍勃', source: 'extra' }]],
    ]);
    const groupMounted = collectMountedWorldbooks({
        globalBooks: ['群角色主书'],
        currentCharacters: [
            { name: '爱丽丝', avatar: 'alice.png', shallow: true },
            { name: '鲍勃', avatar: 'bob.png', shallow: true },
        ],
        cachedCharBindings: { 'alice.png': { primary: '群角色主书' } },
        bindingMap,
        worldNamesSet: new Set(['群角色主书', '群角色附加书']),
    });
    assert.deepEqual(groupMounted.map((m) => m.name), ['群角色主书', '群角色附加书']);
    assert.equal(groupMounted[0].isGlobal, true);
    assert.equal(groupMounted[0].isCharPrimary, true);
    assert.equal(groupMounted[1].isGlobal, false);
    assert.equal(groupMounted[1].isCharExtra, true);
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
    }).nativeQuickActionsMode, 'split');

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
        for (let i = 0; i < 100 && !dom.doc.getElementById('wbo-qe-open-token'); i++) await new Promise(r => setTimeout(r, 5));
        const openTokBtn = dom.doc.getElementById('wbo-qe-open-token');
        assert.ok(openTokBtn, 'merged Quick Hub footer exposes Token 占用 entry');
        openTokBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(dom.doc.getElementById('wbo-quick-exclude-backdrop'), null, 'Quick Hub closes after launching Token Inspector');
        assert.ok(dom.doc.querySelector('.wbo-tok-modal'), 'Token Inspector modal opens from Quick Hub');
        dom.doc.querySelector('.wbo-tok-modal .wbo-modal-close')?.click();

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

test('Token Inspector modal shows independent dual badges, previews entry content on demand, drops redundant footer, and supports in-place toggles', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const { openTokenInspectorModal, closeTokenInspectorModal } = await import('../src/panel-token-inspector.js');
    const prevHost = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;

    const payloads = {
        全局书: {
            entries: {
                1: { uid: 1, comment: '常驻规则', key: ['规则', '核心'], content: 'abcdefghij', constant: true, disable: false, displayIndex: 1 },
                2: { uid: 2, comment: '按需设定', key: ['触发'], content: '12345', constant: false, disable: false, displayIndex: 2 },
            },
        },
        角色主书: {
            entries: {
                10: { uid: 10, comment: '角色核心', content: 'xxxxxx', constant: true, disable: false, displayIndex: 1 },
            },
        },
        双身份书: {
            entries: {
                20: { uid: 20, comment: '双身份条目', content: 'yyyy', constant: true, disable: false, displayIndex: 1 },
            },
        },
    };
    const editCalls = [];
    const getCounts = {};
    let abortedSignal = null;
    let resolveSlowFetch = null;

    try {
        const { globalSel } = setupWorldInfoDrawer(dom, ['全局书', '角色主书', '双身份书'], ['全局书', '双身份书']);
        const settings = normalizeSettings({});
        const classification = classifyWorldbooks({ worldNames: ['全局书', '角色主书', '双身份书'], bindingMap: new Map(), settings });
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => ['全局书', '角色主书', '双身份书'],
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
        const bindingMap = new Map([
            ['双身份书', [{ avatar: 'hero.png', charName: '测试角色', source: 'extra' }]],
        ]);
        bindPanelCallbacks({
            getState: () => ({ settings, classification, bindingMap }),
            onMutation: async () => {},
        });

        openTokenInspectorModal();
        assert.ok(dom.doc.querySelector('.wbo-tok-modal'));
        closeTokenInspectorModal();
        assert.equal(abortedSignal?.aborted, true, 'closing modal aborts in-flight worldbook fetch');
        resolveSlowFetch?.({ ok: true, json: async () => payloads.全局书 });
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(dom.doc.querySelector('.wbo-tok-modal'), null, 'closed modal never re-mounts or writes DOM');

        // 2. Full load + dual badges + footer removed + expand-all relocated + on-demand entry preview + in-place toggles
        globalThis.fetch = async (url, init = {}) => {
            const body = JSON.parse(init.body || '{}');
            if (url === '/api/worldinfo/get') {
                getCounts[body.name] = (getCounts[body.name] || 0) + 1;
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
        await new Promise((r) => setTimeout(r, 60));

        const modal = dom.doc.querySelector('.wbo-tok-modal');
        assert.ok(modal);
        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '25');

        // Redundant footer & text removed; expand-all sits with show-disabled
        assert.equal(modal.querySelector('.wbo-tok-footer'), null, 'redundant bottom footer removed');
        assert.equal(modal.querySelector('[data-tok-close]'), null, 'duplicate close button removed');
        assert.doesNotMatch(modal.textContent, /按需读取，关闭即释放缓存/, 'redundant cache tip removed');
        const subrow = modal.querySelector('.wbo-tok-subrow');
        assert.ok(subrow?.querySelector('[data-tok-show-disabled]'));
        assert.ok(subrow?.querySelector('[data-tok-expand-all]'));

        // Sort button toggles between Token 降序 and 默认顺序 with clear titles
        const sortBtnEl = modal.querySelector('[data-tok-sort]');
        const sortLabelEl = modal.querySelector('[data-tok-sort-label]');
        assert.equal(sortLabelEl?.textContent?.trim(), 'Token 降序');
        assert.equal(sortBtnEl?.getAttribute('title') ?? sortBtnEl?.title, '按 Token 从高到低排列（点击切换为默认顺序）');
        sortBtnEl?.click();
        assert.equal(sortLabelEl?.textContent?.trim(), '默认顺序');
        assert.equal(sortBtnEl?.title, '按世界书挂载顺序与条目原始顺序排列');
        sortBtnEl?.click();
        assert.equal(sortLabelEl?.textContent?.trim(), 'Token 降序');

        // Dual identity badges: 全局 + 角色附加 shown simultaneously; primary shows 角色主绑
        const dualCard = [...modal.querySelectorAll('[data-tok-book-card]')].find((el) => el.getAttribute('data-tok-book-card') === '双身份书');
        const dualBadges = [...dualCard.querySelectorAll('.wbo-tok-badge')].map((b) => b.textContent.trim());
        assert.deepEqual(dualBadges, ['全局', '角色附加']);
        const primaryCard = [...modal.querySelectorAll('[data-tok-book-card]')].find((el) => el.getAttribute('data-tok-book-card') === '角色主书');
        const primaryBadges = [...primaryCard.querySelectorAll('.wbo-tok-badge')].map((b) => b.textContent.trim());
        assert.deepEqual(primaryBadges, ['角色主绑']);

        // Every book card shows [data-tok-open-editor] as the rightmost action button
        for (const bookName of ['全局书', '双身份书', '角色主书']) {
            const card = [...modal.querySelectorAll('[data-tok-book-card]')].find((el) => el.getAttribute('data-tok-book-card') === bookName);
            const acts = card?.querySelector('[data-tok-book-actions]');
            assert.ok(acts, `${bookName} has actions container`);
            const lastBtn = acts.children[acts.children.length - 1];
            assert.equal(lastBtn?.getAttribute('data-tok-open-editor'), bookName, `${bookName} has rightmost editor jump button`);
        }

        // Expand 全局书 and preserve scrollTop across entry preview & toggle
        const scrollEl = modal.querySelector('[data-tok-scroll]');
        scrollEl.scrollTop = 123;
        const expandBtn = [...modal.querySelectorAll('[data-tok-expand]')].find((b) => b.getAttribute('data-tok-expand') === '全局书');
        expandBtn.click();

        // Click entry title area to expand read-only preview on demand
        const readsBeforePreview = getCounts.全局书;
        const entryExpandBtn = [...modal.querySelectorAll('[data-tok-entry-expand]')].find(
            (el) => el.getAttribute('data-tok-entry-expand') === '全局书' && el.getAttribute('data-tok-uid') === '1',
        );
        assert.ok(entryExpandBtn);
        entryExpandBtn.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(getCounts.全局书, readsBeforePreview + 1, 'expands entry content via on-demand fetch');
        const previewEl = [...modal.querySelectorAll('[data-tok-entry-preview]')].find(
            (el) => el.getAttribute('data-tok-entry-preview') === '全局书' && el.getAttribute('data-tok-uid') === '1',
        );
        assert.equal(previewEl.hidden, false);
        assert.match(previewEl.textContent, /关键词：规则、核心/);
        assert.match(previewEl.textContent, /abcdefghij/);
        assert.equal(scrollEl.scrollTop, 123, 'expanding preview preserves scrollTop');

        // Collapse & re-expand reuses in-memory per-modal cache (no second fetch)
        entryExpandBtn.click();
        assert.equal(previewEl.isConnected, false, 'collapsed previews release their DOM');
        assert.equal(entryExpandBtn.closest('[data-tok-entry-row]').querySelector('[data-tok-entry-preview]'), null);
        entryExpandBtn.click();
        await new Promise((r) => setTimeout(r, 10));
        const reopenedPreview = entryExpandBtn.closest('[data-tok-entry-row]').querySelector('[data-tok-entry-preview]');
        assert.ok(reopenedPreview && reopenedPreview !== previewEl && !reopenedPreview.hidden);
        assert.match(reopenedPreview.textContent, /abcdefghij/);
        assert.equal(getCounts.全局书, readsBeforePreview + 1, 're-expanding same entry reuses ephemeral cache');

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
        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '15', 'summary drops 10 disabled tokens');

        // Global book switch unmounts 全局书 in-place
        const globalToggle = [...modal.querySelectorAll('[data-tok-book-global]')].find(
            (el) => el.getAttribute('data-tok-book-global') === '全局书',
        );
        assert.ok(globalToggle);
        globalToggle.checked = false;
        globalToggle.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(globalSel.querySelectorAll('option')[0].selected, false);
        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '10', 'summary drops unmounted global book');

        // Primary book batch suspend & restore via wbo-tool-switch (single edit request per direction)
        assert.equal(modal.querySelector('[data-tok-book-suspend]'), null, 'old suspend text button removed');
        const primaryToggle = modal.querySelector('[data-tok-book-primary-toggle="角色主书"]');
        assert.ok(primaryToggle);
        assert.equal(primaryToggle.checked, true);
        assert.equal(primaryToggle.closest('label')?.getAttribute('title'), '临时关闭本册已启用条目（保留角色绑定）');

        // Cancelling confirm snaps switch back to checked with zero writes
        primaryToggle.checked = false;
        primaryToggle.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 10));
        dom.doc.querySelector('[data-wbo-confirm-cancel]')?.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(editCalls.length, 1, 'cancelled confirm performs zero writes');
        assert.equal(modal.querySelector('[data-tok-book-primary-toggle="角色主书"]')?.checked, true, 'cancelled confirm snaps switch back ON');

        // Confirming disables entry 10 and flips switch to OFF with restore title
        const primaryToggle2 = modal.querySelector('[data-tok-book-primary-toggle="角色主书"]');
        primaryToggle2.checked = false;
        primaryToggle2.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 10));
        dom.doc.querySelector('[data-wbo-confirm-ok]')?.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(editCalls.length, 2);
        assert.equal(editCalls[1].name, '角色主书');
        assert.equal(editCalls[1].entries['10'].disable, true);
        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '4');

        // Restore suspended primary book by flipping switch back ON
        const restoreToggle = modal.querySelector('[data-tok-book-primary-toggle="角色主书"]');
        assert.equal(restoreToggle?.checked, false);
        assert.equal(restoreToggle?.closest('label')?.getAttribute('title'), '恢复本册此前关闭的条目');
        restoreToggle.checked = true;
        restoreToggle.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(editCalls.length, 3);
        assert.equal(editCalls[2].entries['10'].disable, false);
        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '10');
        assert.equal(modal.querySelector('[data-tok-book-primary-toggle="角色主书"]')?.checked, true);

        // Reopen clears ephemeral entry preview cache (triggers fresh fetch on next expand)
        globalSel.querySelectorAll('option')[0].selected = true;
        closeTokenInspectorModal();
        openTokenInspectorModal();
        await new Promise((r) => setTimeout(r, 50));
        const readsAfterReopen = getCounts.全局书;
        const modal2 = dom.doc.querySelector('.wbo-tok-modal');
        [...modal2.querySelectorAll('[data-tok-expand]')].find((b) => b.getAttribute('data-tok-expand') === '全局书')?.click();
        const showDisabledCb = modal2.querySelector('[data-tok-show-disabled]');
        assert.ok(showDisabledCb);
        showDisabledCb.checked = true;
        showDisabledCb.dispatchEvent(new Event('change', { bubbles: true }));
        const reopenEntryBtn = [...modal2.querySelectorAll('[data-tok-entry-expand]')].find(
            (el) => el.getAttribute('data-tok-entry-expand') === '全局书' && el.getAttribute('data-tok-uid') === '1',
        );
        assert.ok(reopenEntryBtn, 'reopened modal displays disabled entry 1 when showDisabled is enabled');
        reopenEntryBtn.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(getCounts.全局书, readsAfterReopen + 1, 'closing modal released ephemeral preview cache');

        closeTokenInspectorModal();
    } finally {
        closeTokenInspectorModal();
        globalThis.SillyTavern = prevHost;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('CHAT_COMPLETION_PROMPT_READY breakdown, WORLD_INFO_ACTIVATED alignment, MESSAGE_RECEIVED single counter, and CHAT_CHANGED clear', async () => {
    clearLastTurnTokenSnapshots();
    assert.equal(getLastPromptBreakdownSnapshot(), null);
    assert.equal(getLastReplyTokenSnapshot(), null);
    assert.equal(getLastActivatedWorldInfoSnapshot(), null);

    const ctx = {
        getTokenCountAsync: async (t) => String(t).length,
        chat: [{ mes: 'assistant reply text!', is_user: false, is_system: false }],
    };

    // 1. Explicit-identifier breakdown across all 6 categories
    const explicitRes = await captureChatCompletionPromptReady({
        chat: [
            { role: 'system', identifier: 'main', content: 'PRESET_SECRET_1234' }, // 18
            { role: 'system', identifier: 'charDescription', content: 'CHAR_SECRET_123' }, // 15
            { role: 'system', identifier: 'personaDescription', content: 'PERSONA_12' }, // 10
            { role: 'system', identifier: 'worldInfoBefore', content: 'WI_SECRET_123456' }, // 16
            { role: 'user', identifier: 'chatHistory', content: 'USER_HIST' }, // 9
            { role: 'system', identifier: 'extension_memory', content: 'EXT_MEM' }, // 7
        ],
    }, { ctx, now: 1000 });
    assert.equal(explicitRes.total, 75);
    assert.equal(explicitRes.hasCharacterSplit, true);
    assert.equal(explicitRes.hasPersonaSplit, true);
    assert.equal(explicitRes.isEstimated, false);
    assert.deepEqual(explicitRes.categories, {
        worldbook: 16,
        preset: 18,
        character: 15,
        persona: 10,
        history: 9,
        other: 7,
    });
    const sumCats = Object.values(explicitRes.categories).reduce((a, b) => a + b, 0);
    assert.equal(sumCats, explicitRes.total);
    assert.doesNotMatch(JSON.stringify(getLastPromptBreakdownSnapshot()), /SECRET|PERSONA_12|USER_HIST|EXT_MEM/, 'zero prompt text retained');

    // dryRun is ignored
    const dryRes = await captureChatCompletionPromptReady({ dryRun: true, chat: [{ role: 'user', content: 'ignored' }] }, { ctx });
    assert.equal(dryRes, null);
    assert.equal(getLastPromptBreakdownSnapshot().total, 75);

    // 2. OpenAI role-based fallback + WORLD_INFO_ACTIVATED alignment
    recordLastActivatedWorldInfo([
        { world: '全局书', uid: 1, content: 'WI_BODY_1234' }, // 12
    ], 2000, ctx);
    const alignedRes = await captureChatCompletionPromptReady({
        chat: [
            { role: 'system', content: 'SYS_PROMPT_1234567890' }, // 21 (preset before WI deduction)
            { role: 'user', content: 'HI' }, // 2
            { role: 'system', content: 'DEPTH' }, // 5 (other, injected inside history)
            { role: 'assistant', content: 'OK!' }, // 3
        ],
    }, { ctx, now: 2001 });
    assert.equal(alignedRes.total, 31);
    assert.equal(alignedRes.hasCharacterSplit, false);
    assert.equal(alignedRes.hasPersonaSplit, false);
    assert.deepEqual(alignedRes.categories, {
        worldbook: 12,
        preset: 9,
        character: 0,
        persona: 0,
        history: 5,
        other: 5,
    });
    assert.equal(Object.values(alignedRes.categories).reduce((a, b) => a + b, 0), alignedRes.total);
    assert.doesNotMatch(JSON.stringify(getLastActivatedWorldInfoSnapshot()), /WI_BODY/, 'zero worldbook entry body retained');

    // 3. MESSAGE_RECEIVED records single numeric reply token count
    const replySnap1 = await captureMessageReceivedTokens(0, { ctx, now: 3000 });
    assert.equal(replySnap1.tokens, 'assistant reply text!'.length);
    assert.doesNotMatch(JSON.stringify(getLastReplyTokenSnapshot()), /assistant reply/, 'zero reply text retained');
    const replySnap2 = await captureMessageReceivedTokens({ mes: '12345678' }, { ctx, now: 3001 });
    assert.equal(replySnap2.tokens, 8);
    assert.deepEqual(Object.keys(getLastReplyTokenSnapshot()).sort(), ['capturedAt', 'isEstimated', 'tokens']);

    // 4. CHAT_CHANGED clears all 3 snapshots
    clearLastTurnTokenSnapshots();
    assert.equal(getLastPromptBreakdownSnapshot(), null);
    assert.equal(getLastReplyTokenSnapshot(), null);
    assert.equal(getLastActivatedWorldInfoSnapshot(), null);
});

test('last-hit tab renders empty copy, prompt breakdown bar with reply count, and unsplit preset fallback label', async () => {
    clearLastTurnTokenSnapshots();
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const { openTokenInspectorModal, closeTokenInspectorModal } = await import('../src/panel-token-inspector.js');
    const prevHost = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;

    try {
        setupWorldInfoDrawer(dom, ['命中书'], []);
        const settings = normalizeSettings({});
        const classification = classifyWorldbooks({ worldNames: ['命中书'], bindingMap: new Map(), settings });
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => ['命中书'],
                getTokenCountAsync: async (t) => String(t).length,
                extensionSettings: {},
                characters: [],
            }),
        };
        globalThis.fetch = async () => ({
            ok: true,
            json: async () => ({ entries: { 1: { uid: 1, comment: '命中条目', content: '1234567890', constant: true, disable: false } } }),
        });
        bindPanelCallbacks({
            getState: () => ({ settings, classification, bindingMap: new Map() }),
            onMutation: async () => {},
        });

        // Empty state
        openTokenInspectorModal();
        const modal = dom.doc.querySelector('.wbo-tok-modal');
        modal.querySelector('[data-tok-mode="last-hit"]').click();
        await new Promise((r) => setTimeout(r, 20));
        assert.match(modal.textContent, /发送一轮对话后，这里会显示本轮完整 Token 构成与世界书实际命中明细。/);
        assert.equal(modal.querySelector('[data-tok-summary]').hidden, true);
        assert.equal(modal.querySelector('.wbo-tok-reply-num'), null);

        // Populated unsplit prompt + worldbook hit without reply
        const ctx = globalThis.SillyTavern.getContext();
        recordLastActivatedWorldInfo([{ world: '命中书', uid: 1, content: '1234567890' }], 1000, ctx);
        await captureChatCompletionPromptReady({
            chat: [
                { role: 'system', content: 'abcdefghijABCDEFGHIJ' }, // 20 -> preset 10 + wi 10
                { role: 'user', content: '12345' }, // 5 -> history
            ],
        }, { ctx, now: 1001 });
        modal.querySelector('[data-tok-refresh]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(modal.querySelector('[data-tok-summary]').hidden, false);
        assert.match(modal.querySelector('[data-tok-summary]').textContent, /本轮发送\s*25\s*Tokens/);
        assert.equal(modal.querySelector('.wbo-tok-reply-num'), null, 'omits reply number when absent');
        assert.match(modal.querySelector('.wbo-tok-cat-legend').textContent, /预设（含角色\/人设）/);
        assert.ok(modal.querySelector('[data-tok-book-card="命中书"]'), 'keeps hit worldbook expandable list below');

        // With reply count
        await captureMessageReceivedTokens({ mes: '123456789012' }, { ctx, now: 1002 });
        modal.querySelector('[data-tok-refresh]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(modal.querySelector('.wbo-tok-reply-num')?.textContent?.trim(), '· 回复 12');

        // Explicit character & persona split renders separate legend items
        await captureChatCompletionPromptReady({
            chat: [
                { role: 'system', identifier: 'main', content: '123456' }, // 6
                { role: 'system', identifier: 'charDescription', content: '1234567' }, // 7
                { role: 'system', identifier: 'personaDescription', content: '1234' }, // 4
                { role: 'system', identifier: 'worldInfoBefore', content: '1234567890' }, // 10
                { role: 'user', identifier: 'chatHistory', content: '123' }, // 3
            ],
        }, { ctx, now: 1003 });
        modal.querySelector('[data-tok-refresh]').click();
        await new Promise((r) => setTimeout(r, 40));
        const splitLegend = modal.querySelector('.wbo-tok-cat-legend')?.textContent || '';
        assert.match(splitLegend, /角色卡\s*7/);
        assert.match(splitLegend, /User 人设\s*4/);
        assert.match(splitLegend, /预设\s*6/);
        assert.ok(modal.querySelector('.wbo-tok-stack-seg.is-cat-persona'));

        closeTokenInspectorModal();
    } finally {
        clearLastTurnTokenSnapshots();
        closeTokenInspectorModal();
        globalThis.SillyTavern = prevHost;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Token Inspector auto-refreshes on WORLDINFO_SETTINGS_UPDATED & CHAT_CHANGED while open and cleans up listeners on close', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const { openTokenInspectorModal, closeTokenInspectorModal } = await import('../src/panel-token-inspector.js');
    const prevHost = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;

    const listeners = new Map();
    const eventSource = {
        on(ev, fn) {
            if (!listeners.has(ev)) listeners.set(ev, new Set());
            listeners.get(ev).add(fn);
        },
        off(ev, fn) {
            listeners.get(ev)?.delete(fn);
        },
    };
    const emit = (ev) => {
        for (const fn of [...(listeners.get(ev) || [])]) fn();
    };

    const payloads = {
        全局A: { entries: { 1: { uid: 1, comment: 'A1', content: '1234567890', constant: true, disable: false } } },
        全局B: { entries: { 2: { uid: 2, comment: 'B1', content: '12345', constant: false, disable: false } } },
        角色1书: { entries: { 3: { uid: 3, comment: 'C1', content: 'abcdef', constant: true, disable: false } } },
        角色2书: { entries: { 4: { uid: 4, comment: 'C2', content: 'abcdefghijkl', constant: true, disable: false } } },
    };
    let currentCharIdx = 0;
    let fetchCount = 0;

    try {
        const { globalSel } = setupWorldInfoDrawer(dom, ['全局A', '全局B', '角色1书', '角色2书'], ['全局A']);
        const settings = normalizeSettings({});
        const classification = classifyWorldbooks({ worldNames: ['全局A', '全局B', '角色1书', '角色2书'], bindingMap: new Map(), settings });
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => ['全局A', '全局B', '角色1书', '角色2书'],
                getTokenCountAsync: async (t) => String(t).length,
                extensionSettings: {},
                eventSource,
                eventTypes: {
                    WORLDINFO_SETTINGS_UPDATED: 'WORLDINFO_SETTINGS_UPDATED',
                    CHAT_CHANGED: 'CHAT_CHANGED',
                    CHARACTER_EDITED: 'CHARACTER_EDITED',
                },
                characterId: currentCharIdx,
                characters: [
                    { name: '角色1', avatar: 'c1.png', data: { extensions: { world: '角色1书' } } },
                    { name: '角色2', avatar: 'c2.png', data: { extensions: { world: '角色2书' } } },
                ],
            }),
        };
        globalThis.fetch = async (url, init = {}) => {
            fetchCount += 1;
            const body = JSON.parse(init.body || '{}');
            return { ok: true, json: async () => JSON.parse(JSON.stringify(payloads[body.name] || { entries: {} })) };
        };
        bindPanelCallbacks({
            getState: () => ({ settings, classification, bindingMap: new Map() }),
            onMutation: async () => {},
        });

        openTokenInspectorModal();
        await new Promise((r) => setTimeout(r, 50));

        assert.equal(listeners.get('WORLDINFO_SETTINGS_UPDATED')?.size, 1);
        assert.equal(listeners.get('CHAT_CHANGED')?.size, 1);
        assert.equal(listeners.get('CHARACTER_EDITED')?.size, 1);

        const modal = dom.doc.querySelector('.wbo-tok-modal');
        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '16');

        // Expand 全局A and scroll before external global book toggle
        const scrollEl = modal.querySelector('[data-tok-scroll]');
        scrollEl.scrollTop = 88;
        [...modal.querySelectorAll('[data-tok-expand]')].find((b) => b.getAttribute('data-tok-expand') === '全局A')?.click();

        // Externally enable 全局B and emit WORLDINFO_SETTINGS_UPDATED
        globalSel.querySelectorAll('option')[1].selected = true;
        emit('WORLDINFO_SETTINGS_UPDATED');
        await new Promise((r) => setTimeout(r, 290));

        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '21');
        assert.equal(
            [...modal.querySelectorAll('[data-tok-expand]')].find((b) => b.getAttribute('data-tok-expand') === '全局A')?.getAttribute('aria-expanded'),
            'true',
            'WORLDINFO_SETTINGS_UPDATED preserves expanded book state',
        );
        assert.equal(scrollEl.scrollTop, 88, 'WORLDINFO_SETTINGS_UPDATED preserves scrollTop');

        // Switch character via CHAT_CHANGED -> resets expansion and updates bound book
        currentCharIdx = 1;
        emit('CHAT_CHANGED');
        await new Promise((r) => setTimeout(r, 290));

        assert.equal(modal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '27');
        assert.equal(
            [...modal.querySelectorAll('[data-tok-expand]')].find((b) => b.getAttribute('data-tok-expand') === '全局A')?.getAttribute('aria-expanded'),
            'false',
            'CHAT_CHANGED resets expanded state',
        );
        assert.ok(modal.querySelector('[data-tok-book-card="角色2书"]'), 'shows new character bound book');
        assert.equal(modal.querySelector('[data-tok-book-card="角色1书"]'), null, 'drops previous character book');

        // Closing cancels pending debounce and unsubscribes every listener
        emit('WORLDINFO_SETTINGS_UPDATED');
        closeTokenInspectorModal();
        const countAtClose = fetchCount;
        assert.equal(listeners.get('WORLDINFO_SETTINGS_UPDATED')?.size || 0, 0);
        assert.equal(listeners.get('CHAT_CHANGED')?.size || 0, 0);
        assert.equal(listeners.get('CHARACTER_EDITED')?.size || 0, 0);
        emit('WORLDINFO_SETTINGS_UPDATED');
        emit('CHAT_CHANGED');
        await new Promise((r) => setTimeout(r, 280));
        assert.equal(fetchCount, countAtClose, 'closed modal performs zero refreshes');
    } finally {
        closeTokenInspectorModal();
        globalThis.SillyTavern = prevHost;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Token Inspector stacks above dropdown overlays, keeps child confirm above itself, and dismisses open background dropdowns', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const { bindPanelCallbacks, openConfirmDialog } = await import('../src/panel-window.js');
    const { openTokenInspectorModal, closeTokenInspectorModal } = await import('../src/panel-token-inspector.js');
    const prevHost = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;

    try {
        // First: focusing a button inside #WorldInfo must NOT blur or dispatch any Escape event
        const { wiDrawer } = setupWorldInfoDrawer(dom, ['书A'], ['书A']);
        const settings = normalizeSettings({});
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

        let drawerEscapeCount = 0;
        let docEscapeCount = 0;
        const onDocEsc = (ev) => { if (ev.key === 'Escape') docEscapeCount += 1; };
        wiDrawer.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') drawerEscapeCount += 1; });
        dom.doc.addEventListener('keydown', onDocEsc);

        const drawerBtn = dom.doc.createElement('button');
        drawerBtn.id = 'wbo-wi-token-btn';
        let drawerBtnBlurred = false;
        let drawerBtnEscapeCount = 0;
        drawerBtn.blur = () => { drawerBtnBlurred = true; };
        drawerBtn.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') drawerBtnEscapeCount += 1; });
        wiDrawer.appendChild(drawerBtn);
        dom.doc.activeElement = drawerBtn;

        openTokenInspectorModal();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(drawerBtnBlurred, false, 'opening Token Inspector does not blur #WorldInfo button');
        assert.equal(drawerBtnEscapeCount, 0, 'opening Token Inspector dispatches zero Escape on #WorldInfo button');
        assert.equal(drawerEscapeCount, 0, 'opening Token Inspector dispatches zero Escape on #WorldInfo drawer');
        assert.equal(docEscapeCount, 0, 'opening Token Inspector dispatches zero Escape to document');
        closeTokenInspectorModal();

        // Second: simulate open background floating dropdown popover + focused search field + enhanced search panel
        const bgPopover = dom.doc.createElement('div');
        bgPopover.setAttribute('data-wbo-popover-role', 'global');
        const bgSearch = dom.doc.createElement('input');
        bgSearch.className = 'select2-search__field';
        let blurred = false;
        let popoverEscapeCount = 0;
        let popoverEscapeBubbled = false;
        bgSearch.blur = () => { blurred = true; };
        bgPopover.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape') {
                popoverEscapeCount += 1;
                if (ev.bubbles) popoverEscapeBubbled = true;
            }
        });
        bgPopover.appendChild(bgSearch);
        dom.doc.body.appendChild(bgPopover);
        dom.doc.activeElement = bgSearch;

        const enhancedPanel = dom.doc.createElement('div');
        enhancedPanel.className = 'wbo-enhanced-search-panel';
        dom.doc.body.appendChild(enhancedPanel);

        openTokenInspectorModal();
        await new Promise((r) => setTimeout(r, 40));

        assert.equal(blurred, true, 'blurs background dropdown search input on open');
        assert.equal(popoverEscapeCount, 1, 'dispatches non-bubbling Escape on open floating popover');
        assert.equal(popoverEscapeBubbled, false, 'popover Escape must not bubble');
        assert.equal(drawerEscapeCount, 0, '#WorldInfo receives zero Escape events');
        assert.equal(docEscapeCount, 0, 'document receives zero Escape events');
        assert.equal(dom.doc.querySelector('.wbo-enhanced-search-panel'), null, 'closes open enhanced search panel');
        dom.doc.removeEventListener('keydown', onDocEsc);

        const tokOverlay = dom.doc.querySelector('.wbo-tok-overlay');
        assert.ok(tokOverlay, 'overlay carries .wbo-tok-overlay');
        assert.equal(tokOverlay.dataset.wboMinZ, '100200');
        const tokZ = Number.parseInt(tokOverlay.style.getPropertyValue('z-index'), 10);
        assert.equal(tokOverlay.style.getPropertyPriority('z-index'), 'important');
        assert.ok(tokZ >= 100200 && tokZ > 100090, `Token Inspector z-index (${tokZ}) must exceed dropdown overlay 100090`);
        assert.ok(tokZ < 2147483000, 'Token Inspector stays far below top-layer toast');

        // Child confirm dialog stacked above Token Inspector gets an even higher z-index
        const confirmPromise = openConfirmDialog({ title: '确认', message: '测试层级' });
        const confirmOverlay = dom.doc.querySelector('.wbo-prompt-overlay');
        assert.ok(confirmOverlay);
        const confirmZ = Number.parseInt(confirmOverlay.style.getPropertyValue('z-index'), 10);
        assert.ok(confirmZ > tokZ, `child confirm overlay (${confirmZ}) must sit above Token Inspector (${tokZ})`);
        confirmOverlay.querySelector('[data-wbo-confirm-cancel]')?.click();
        await confirmPromise;

        // Re-assert Token Inspector still stays above dropdowns after child closes
        const tokZAfter = Number.parseInt(tokOverlay.style.getPropertyValue('z-index'), 10);
        assert.ok(tokZAfter >= 100200 && tokZAfter > 100090);

        closeTokenInspectorModal();
    } finally {
        closeTokenInspectorModal();
        globalThis.SillyTavern = prevHost;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('preview context estimators handle preset order, markers, character/persona dedupe, chat history, and breakdown sum', async () => {
    const lenCounter = { mode: 'native', count: async (text) => String(text).length };

    // Null / empty inputs return 0 cleanly
    assert.deepEqual(await countActivePresetTokens(null, { counter: lenCounter }), {
        tokens: 0,
        entryCount: 0,
        isEstimated: false,
        aborted: false,
    });
    assert.deepEqual(await countCharacterAndPersonaTokens({}, { counter: lenCounter }), {
        tokens: 0,
        charTokens: 0,
        personaTokens: 0,
        isEstimated: false,
        fallbackReason: '',
        aborted: false,
    });
    assert.deepEqual(estimateChatHistoryTokens(null), { tokens: 0, messageCount: 0, isEstimated: false });
    assert.deepEqual(estimateChatHistoryTokens([]), { tokens: 0, messageCount: 0, isEstimated: false });

    // Preset prefers character_id 100001, honors enabled flags, skips markers & placeholder ids
    const presetRes = await countActivePresetTokens({
        prompts: [
            { identifier: 'main', content: '1234567890', enabled: true }, // 10
            { identifier: 'disabledOne', content: 'SHOULD_SKIP', enabled: true }, // disabled in order
            { identifier: 'markerOne', content: 'MARKER_SKIP', marker: true, enabled: true },
            { identifier: 'chatHistory', content: 'PLACEHOLDER_SKIP', enabled: true },
            { identifier: 'worldInfoBefore', content: 'WI_PLACEHOLDER_SKIP', enabled: true },
            { identifier: 'charDescription', content: 'CHAR_PLACEHOLDER_SKIP', enabled: true },
            { identifier: 'extraOn', content: 'abcde', enabled: false }, // enabled in order overrides false (5)
        ],
        prompt_order: [
            {
                character_id: 100000,
                order: [{ identifier: 'main', enabled: false }],
            },
            {
                character_id: 100001,
                order: [
                    { identifier: 'main', enabled: true },
                    { identifier: 'disabledOne', enabled: false },
                    { identifier: 'markerOne', enabled: true },
                    { identifier: 'chatHistory', enabled: true },
                    { identifier: 'worldInfoBefore', enabled: true },
                    { identifier: 'charDescription', enabled: true },
                    { identifier: 'extraOn', enabled: true },
                ],
            },
        ],
    }, { counter: lenCounter });
    assert.equal(presetRes.tokens, 15);
    assert.equal(presetRes.entryCount, 2);
    assert.equal(presetRes.isEstimated, false);
    assert.equal(presetRes.aborted, false);

    // Character prefers ch.data.* over top-level ch.* without double-counting, adds User Persona
    const charRes = await countCharacterAndPersonaTokens({
        currentCharacters: [
            {
                description: 'TOP_DESC_IGNORED',
                personality: '1234', // 4 (fallback when data.personality empty)
                data: {
                    description: '123456', // 6
                    personality: '',
                    scenario: 'ab', // 2
                    mes_example: 'cde', // 3
                    system_prompt: 'fghi', // 4
                    post_history_instructions: 'jklmn', // 5
                },
            },
        ],
        powerUserSettings: {
            persona_description: '1234567', // 7
        },
    }, { counter: lenCounter });
    assert.equal(charRes.charTokens, 24);
    assert.equal(charRes.personaTokens, 7);
    assert.equal(charRes.tokens, 31);
    assert.equal(charRes.isEstimated, false);

    // Persona fallback to persona_descriptions[userAvatar]
    const personaFallback = await countCharacterAndPersonaTokens({
        currentCharacters: [],
        powerUserSettings: {
            persona_description: '',
            persona_descriptions: {
                'me.png': { description: '123456789' },
            },
        },
        userAvatar: 'me.png',
    }, { counter: lenCounter });
    assert.equal(personaFallback.personaTokens, 9);
    assert.equal(personaFallback.tokens, 9);

    // Chat history skips is_system and empty messages
    const histRes = estimateChatHistoryTokens([
        { mes: '系统提示', is_system: true },
        { mes: '   ', is_system: false },
        { mes: '你好世界', is_system: false },
        { mes: 'Hello world', is_system: false },
    ]);
    assert.equal(histRes.messageCount, 2);
    assert.equal(histRes.isEstimated, true);
    assert.equal(histRes.tokens, estimateTokenCountFallback('你好世界') + estimateTokenCountFallback('Hello world'));

    // Breakdown guarantees sum(categories) === total
    const bd = buildPreviewBreakdown({
        worldbookTokens: 100.4,
        presetTokens: 50.2,
        characterTokens: 25.8,
        personaTokens: 14.3,
        historyTokens: -10,
        isEstimated: true,
    });
    assert.deepEqual(bd, {
        total: 190,
        categories: {
            worldbook: 100,
            preset: 50,
            character: 26,
            persona: 14,
            history: 0,
        },
        isEstimated: true,
    });
    assert.equal(Object.values(bd.categories).reduce((a, b) => a + b, 0), bd.total);
});

test('preview tab displays full 4-category Token breakdown and updates live on worldbook toggle', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const { openTokenInspectorModal, closeTokenInspectorModal } = await import('../src/panel-token-inspector.js');
    const prevHost = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;

    const bookPayload = {
        entries: {
            1: { uid: 1, comment: '蓝灯', content: '1234567890', constant: true, disable: false }, // 10
            2: { uid: 2, comment: '绿灯', content: '12345', constant: false, disable: false }, // 5
        },
    };
    const chat = [
        { mes: 'system skip', is_system: true },
        { mes: 'Hello world', is_system: false },
    ];
    const expectedHistory = estimateTokenCountFallback('Hello world');

    try {
        setupWorldInfoDrawer(dom, ['预览书'], ['预览书']);
        const settings = normalizeSettings({});
        const classification = classifyWorldbooks({ worldNames: ['预览书'], bindingMap: new Map(), settings });
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => ['预览书'],
                getTokenCountAsync: async (t) => String(t).length,
                extensionSettings: {},
                characterId: 0,
                characters: [
                    {
                        name: '测试角色',
                        avatar: 't.png',
                        data: {
                            description: '12345678', // 8
                            extensions: { world: '' },
                        },
                    },
                ],
                powerUserSettings: {
                    persona_description: '1234', // 4
                },
                chatCompletionSettings: {
                    prompts: [
                        { identifier: 'main', content: '12345678901234567890', enabled: true }, // 20
                        { identifier: 'chatHistory', content: 'IGNORED_MARKER', enabled: true },
                    ],
                    prompt_order: [
                        {
                            character_id: 100001,
                            order: [
                                { identifier: 'main', enabled: true },
                                { identifier: 'chatHistory', enabled: true },
                            ],
                        },
                    ],
                },
                chat,
            }),
        };
        globalThis.fetch = async (url, init = {}) => {
            if (String(url).includes('/api/worldinfo/edit')) {
                const body = JSON.parse(init.body || '{}');
                Object.assign(bookPayload.entries, body.data?.entries || {});
                return { ok: true, json: async () => ({}) };
            }
            return { ok: true, json: async () => JSON.parse(JSON.stringify(bookPayload)) };
        };
        bindPanelCallbacks({
            getState: () => ({ settings, classification, bindingMap: new Map() }),
            onMutation: async () => {},
        });

        openTokenInspectorModal();
        await new Promise((r) => setTimeout(r, 50));

        const modal = dom.doc.querySelector('.wbo-tok-modal');
        const summary = modal.querySelector('[data-tok-summary]');
        assert.match(summary.textContent, /当前预估总计/);
        assert.ok(summary.querySelector('.wbo-tok-est-tag'));
        assert.equal(summary.querySelector('.wbo-tok-est-tag')?.textContent?.trim(), '估算');
        assert.equal(summary.querySelector('.wbo-tok-est-tag')?.getAttribute('title'), '已同步酒馆分词器（async）');

        const expectedInitialTotal = 15 + 20 + 12 + expectedHistory;
        assert.equal(summary.querySelector('.wbo-tok-total-num')?.textContent?.trim(), String(expectedInitialTotal));
        const legendText = summary.querySelector('.wbo-tok-cat-legend')?.textContent || '';
        assert.match(legendText, /世界书\s*15/);
        assert.match(legendText, /预设\s*20/);
        assert.match(legendText, /角色卡\s*8/);
        assert.match(legendText, /User 人设\s*4/);
        assert.match(legendText, new RegExp(`聊天历史\\s*约\\s*${expectedHistory}`));
        assert.ok(summary.querySelector('.wbo-tok-stack-seg.is-cat-persona'));
        assert.match(summary.querySelector('.wbo-tok-breakdown')?.textContent || '', /常驻\s*10/);
        assert.match(summary.querySelector('.wbo-tok-breakdown')?.textContent || '', /关键词\s*5/);

        // Expand book and toggle blue entry off -> total and worldbook category update live
        modal.querySelector('[data-tok-expand="预览书"]')?.click();
        const entryToggle = [...modal.querySelectorAll('[data-tok-entry-toggle]')].find(
            (el) => el.getAttribute('data-tok-entry-toggle') === '预览书' && el.getAttribute('data-tok-uid') === '1',
        );
        assert.ok(entryToggle);
        entryToggle.checked = false;
        entryToggle.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 30));

        const expectedAfterTotal = 5 + 20 + 12 + expectedHistory;
        assert.equal(summary.querySelector('.wbo-tok-total-num')?.textContent?.trim(), String(expectedAfterTotal));
        const legendAfter = summary.querySelector('.wbo-tok-cat-legend')?.textContent || '';
        assert.match(legendAfter, /世界书\s*5/);
        assert.match(legendAfter, /预设\s*20/);
        assert.match(legendAfter, /角色卡\s*8/);
        assert.match(legendAfter, /User 人设\s*4/);
        assert.match(summary.querySelector('.wbo-tok-breakdown')?.textContent || '', /常驻\s*0/);
        assert.match(summary.querySelector('.wbo-tok-breakdown')?.textContent || '', /关键词\s*5/);

        // Graceful zero-state when no character, preset, chat, or worldbooks exist
        closeTokenInspectorModal();
        dom.doc.querySelector('#WorldInfo')?.remove();
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => [],
                getTokenCountAsync: async (t) => String(t).length,
                extensionSettings: {},
                characters: [],
            }),
        };
        const { globalSel } = setupWorldInfoDrawer(dom, [], []);
        assert.equal(globalSel.querySelectorAll('option').length, 0);
        openTokenInspectorModal();
        await new Promise((r) => setTimeout(r, 40));
        const emptyModal = dom.doc.querySelector('.wbo-tok-modal');
        assert.equal(emptyModal.querySelector('.wbo-tok-total-num')?.textContent?.trim(), '0');
        assert.match(emptyModal.querySelector('.wbo-tok-cat-legend')?.textContent || '', /预设\s*0/);
        assert.match(emptyModal.querySelector('.wbo-tok-cat-legend')?.textContent || '', /角色卡\s*0/);
        assert.match(emptyModal.querySelector('.wbo-tok-cat-legend')?.textContent || '', /User 人设\s*0/);
        assert.match(emptyModal.querySelector('.wbo-tok-cat-legend')?.textContent || '', /聊天历史\s*0/);

        // Tooltip reports missing tokenizer and call failure accurately
        closeTokenInspectorModal();
        dom.doc.querySelector('#WorldInfo')?.remove();
        setupWorldInfoDrawer(dom, ['测试书'], ['测试书']);
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => ['测试书'],
                extensionSettings: {},
                characters: [],
            }),
        };
        globalThis.fetch = async () => ({
            ok: true,
            json: async () => ({ entries: { 1: { uid: 1, comment: 'E1', content: 'abcde', constant: true, disable: false } } }),
        });
        openTokenInspectorModal();
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(
            dom.doc.querySelector('.wbo-tok-est-tag')?.getAttribute('title'),
            '未检测到宿主分词器',
        );

        closeTokenInspectorModal();
        const origWarn2 = console.warn;
        console.warn = () => {};
        try {
            globalThis.SillyTavern = {
                getContext: () => ({
                    getWorldInfoNames: () => ['测试书'],
                    getTokenCountAsync: async () => { throw new Error('boom'); },
                    extensionSettings: {},
                    characters: [],
                }),
            };
            openTokenInspectorModal();
            await new Promise((r) => setTimeout(r, 50));
            assert.equal(
                dom.doc.querySelector('.wbo-tok-est-tag')?.getAttribute('title'),
                '宿主分词器调用失败，已回退估算',
            );
        } finally {
            console.warn = origWarn2;
        }

        closeTokenInspectorModal();
    } finally {
        closeTokenInspectorModal();
        globalThis.SillyTavern = prevHost;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Token Inspector caches each tab per modal session and invalidates cleanly on mutations, events, refresh, and close', async () => {
    clearLastTurnTokenSnapshots();
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const { openTokenInspectorModal, closeTokenInspectorModal } = await import('../src/panel-token-inspector.js');
    const prevHost = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;

    const listeners = new Map();
    const eventSource = {
        on(ev, fn) {
            if (!listeners.has(ev)) listeners.set(ev, new Set());
            listeners.get(ev).add(fn);
        },
        off(ev, fn) {
            listeners.get(ev)?.delete(fn);
        },
    };
    const emit = (ev) => {
        for (const fn of [...(listeners.get(ev) || [])]) fn();
    };

    const payloads = {
        全局书: { entries: { 1: { uid: 1, comment: 'G1', content: '1234567890', constant: true, disable: false } } },
        附绑书: { entries: { 2: { uid: 2, comment: 'E1', content: '12345', constant: false, disable: false } } },
    };
    let getFetchCount = 0;

    try {
        setupWorldInfoDrawer(dom, ['全局书', '附绑书'], ['全局书']);
        const settings = normalizeSettings({});
        const classification = classifyWorldbooks({ worldNames: ['全局书', '附绑书'], bindingMap: new Map(), settings });
        const bindingMap = new Map([
            ['附绑书', [{ avatar: 'hero.png', charName: '角色', source: 'extra' }]],
        ]);
        const ctx = {
            getWorldInfoNames: () => ['全局书', '附绑书'],
            getTokenCountAsync: async (t) => String(t).length,
            extensionSettings: {},
            eventSource,
            eventTypes: {
                WORLDINFO_SETTINGS_UPDATED: 'WORLDINFO_SETTINGS_UPDATED',
                CHAT_CHANGED: 'CHAT_CHANGED',
                CHARACTER_EDITED: 'CHARACTER_EDITED',
                WORLD_INFO_ACTIVATED: 'WORLD_INFO_ACTIVATED',
                CHAT_COMPLETION_PROMPT_READY: 'CHAT_COMPLETION_PROMPT_READY',
                MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
            },
            characterId: 0,
            characters: [{ name: '角色', avatar: 'hero.png', data: { extensions: { world: '' } } }],
        };
        globalThis.SillyTavern = { getContext: () => ctx };
        globalThis.fetch = async (url, init = {}) => {
            const body = JSON.parse(init.body || '{}');
            if (url === '/api/worldinfo/get') {
                getFetchCount += 1;
                return { ok: true, json: async () => JSON.parse(JSON.stringify(payloads[body.name] || { entries: {} })) };
            }
            if (url === '/api/worldinfo/edit') {
                payloads[body.name] = JSON.parse(JSON.stringify(body.data));
                return { ok: true, json: async () => ({ ok: true }) };
            }
            return { ok: true, json: async () => ({}) };
        };
        bindPanelCallbacks({
            getState: () => ({ settings, classification, bindingMap }),
            onMutation: async () => {},
        });

        recordLastActivatedWorldInfo([{ world: '全局书', uid: 1, content: '1234567890' }], 1000, ctx);

        // Open on preview -> fetches 全局书 + 附绑书 (2 reads)
        openTokenInspectorModal();
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(getFetchCount, 2);
        const modal = dom.doc.querySelector('.wbo-tok-modal');

        // Extra non-global book retains unbind button + rightmost editor jump button
        const extraCard = [...modal.querySelectorAll('[data-tok-book-card]')].find((el) => el.getAttribute('data-tok-book-card') === '附绑书');
        assert.ok(extraCard?.querySelector('[data-tok-book-unbind="附绑书"]'));
        assert.equal(extraCard?.querySelector('[data-tok-book-actions]')?.children?.at(-1)?.getAttribute('data-tok-open-editor'), '附绑书');

        // Switch to last-hit -> fetches 全局书 (1 read -> 3 total)
        modal.querySelector('[data-tok-mode="last-hit"]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(getFetchCount, 3);
        const hitCard = [...modal.querySelectorAll('[data-tok-book-card]')].find((el) => el.getAttribute('data-tok-book-card') === '全局书');
        assert.equal(hitCard?.querySelector('[data-tok-book-actions]')?.children?.at(-1)?.getAttribute('data-tok-open-editor'), '全局书');

        // Switch back to preview and back to last-hit -> ZERO new fetches
        modal.querySelector('[data-tok-mode="preview"]').click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(getFetchCount, 3, 'returning to preview hits cache');
        modal.querySelector('[data-tok-mode="last-hit"]').click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(getFetchCount, 3, 'returning to last-hit hits cache');

        // Manual refresh clears cache and re-fetches active mode
        modal.querySelector('[data-tok-refresh]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(getFetchCount, 4, 'manual refresh re-fetches active mode');

        // Returning to preview after manual refresh also re-fetches because all cache was cleared
        modal.querySelector('[data-tok-mode="preview"]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(getFetchCount, 6, 'manual refresh cleared preview cache too');

        // Returning to last-hit hits the cache populated by the manual refresh
        modal.querySelector('[data-tok-mode="last-hit"]').click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(getFetchCount, 6, 'last-hit cache populated by manual refresh is reused');

        // Toggle an entry inside preview -> updates preview in place & invalidates last-hit
        modal.querySelector('[data-tok-mode="preview"]').click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(getFetchCount, 6);
        modal.querySelector('[data-tok-expand="全局书"]')?.click();
        const entryToggle = [...modal.querySelectorAll('[data-tok-entry-toggle]')].find(
            (el) => el.getAttribute('data-tok-entry-toggle') === '全局书' && el.getAttribute('data-tok-uid') === '1',
        );
        entryToggle.checked = false;
        entryToggle.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 30));
        const afterToggleReads = getFetchCount;
        modal.querySelector('[data-tok-mode="last-hit"]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(getFetchCount, afterToggleReads + 1, 'in-modal mutation invalidated last-hit cache');

        // WORLDINFO_SETTINGS_UPDATED while on last-hit does NOT re-fetch last-hit, only invalidates preview
        const origNowCache = Date.now;
        Date.now = () => origNowCache() + 2000;
        try {
            emit('WORLDINFO_SETTINGS_UPDATED');
        } finally {
            Date.now = origNowCache;
        }
        await new Promise((r) => setTimeout(r, 260));
        assert.equal(getFetchCount, afterToggleReads + 1, 'WORLDINFO_SETTINGS_UPDATED does not re-fetch last-hit');
        modal.querySelector('[data-tok-mode="preview"]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(getFetchCount, afterToggleReads + 3, 'switching back to preview re-fetches after WORLDINFO_SETTINGS_UPDATED');

        // Returning to last-hit still hits cache; emit MESSAGE_RECEIVED -> invalidates last-hit only
        modal.querySelector('[data-tok-mode="last-hit"]').click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(getFetchCount, afterToggleReads + 3, 'WORLDINFO_SETTINGS_UPDATED preserved last-hit cache');
        modal.querySelector('[data-tok-mode="preview"]').click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(getFetchCount, afterToggleReads + 3);
        emit('MESSAGE_RECEIVED');
        modal.querySelector('[data-tok-mode="last-hit"]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(getFetchCount, afterToggleReads + 4, 'MESSAGE_RECEIVED invalidated last-hit cache');

        // CHAT_CHANGED invalidates both modes and refreshes active mode
        emit('CHAT_CHANGED');
        await new Promise((r) => setTimeout(r, 260));
        assert.equal(getFetchCount, afterToggleReads + 5, 'CHAT_CHANGED refreshed active last-hit mode');
        modal.querySelector('[data-tok-mode="preview"]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(getFetchCount, afterToggleReads + 7, 'CHAT_CHANGED invalidated preview cache too');

        // Closing unsubscribes all listeners
        closeTokenInspectorModal();
        for (const evName of [
            'WORLDINFO_SETTINGS_UPDATED',
            'CHAT_CHANGED',
            'CHARACTER_EDITED',
            'WORLD_INFO_ACTIVATED',
            'CHAT_COMPLETION_PROMPT_READY',
            'MESSAGE_RECEIVED',
        ]) {
            assert.equal(listeners.get(evName)?.size || 0, 0, `${evName} listener unsubscribed on close`);
        }
    } finally {
        clearLastTurnTokenSnapshots();
        closeTokenInspectorModal();
        globalThis.SillyTavern = prevHost;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('P0-2: closing primary bound book preserves suspendedUids across WORLDINFO_SETTINGS_UPDATED auto-refresh', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const { bindPanelCallbacks, openConfirmDialog } = await import('../src/panel-window.js');
    const { openTokenInspectorModal, closeTokenInspectorModal } = await import('../src/panel-token-inspector.js');
    const prevHost = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const origDateNow = Date.now;

    const listeners = new Map();
    const eventSource = {
        on(ev, fn) {
            if (!listeners.has(ev)) listeners.set(ev, new Set());
            listeners.get(ev).add(fn);
        },
        off(ev, fn) {
            listeners.get(ev)?.delete(fn);
        },
    };
    const emit = (ev) => {
        for (const fn of [...(listeners.get(ev) || [])]) fn();
    };
    const payloads = {
        主绑书: {
            entries: {
                1: { uid: 1, comment: 'E1', content: '123456', constant: true, disable: false },
                2: { uid: 2, comment: 'E2', content: '1234', constant: false, disable: true },
            },
        },
    };

    try {
        setupWorldInfoDrawer(dom, ['主绑书'], []);
        const settings = normalizeSettings({});
        const classification = classifyWorldbooks({ worldNames: ['主绑书'], bindingMap: new Map(), settings });
        const ctx = {
            getWorldInfoNames: () => ['主绑书'],
            getTokenCountAsync: async (t) => String(t).length,
            extensionSettings: {},
            eventSource,
            eventTypes: { WORLDINFO_SETTINGS_UPDATED: 'WORLDINFO_SETTINGS_UPDATED' },
            characterId: 0,
            characters: [{ name: '主角', avatar: 'hero.png', data: { extensions: { world: '主绑书' } } }],
        };
        globalThis.SillyTavern = { getContext: () => ctx };
        globalThis.fetch = async (url, init = {}) => {
            const body = JSON.parse(init.body || '{}');
            if (url === '/api/worldinfo/get') {
                return { ok: true, json: async () => JSON.parse(JSON.stringify(payloads[body.name] || { entries: {} })) };
            }
            if (url === '/api/worldinfo/edit') {
                payloads[body.name] = JSON.parse(JSON.stringify(body.data));
                return { ok: true, json: async () => ({ ok: true }) };
            }
            return { ok: true, json: async () => ({}) };
        };
        bindPanelCallbacks({ getState: () => ({ settings, classification, bindingMap: new Map() }), onMutation: async () => {} });

        openTokenInspectorModal();
        await new Promise((r) => setTimeout(r, 50));
        const modal = dom.doc.querySelector('.wbo-tok-modal');
        const primarySwitch = modal.querySelector('[data-tok-book-primary-toggle="主绑书"]');
        assert.ok(primarySwitch && primarySwitch.checked === true);

        // Close primary bound book and confirm
        primarySwitch.checked = false;
        primarySwitch.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
        const confirmBtn = dom.doc.querySelector('[data-wbo-confirm-ok]');
        assert.ok(confirmBtn, 'confirm dialog opens for suspending primary book');
        confirmBtn.click();
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(payloads.主绑书.entries[1].disable, true);
        assert.equal(payloads.主绑书.entries[2].disable, true);

        // Fire WORLDINFO_SETTINGS_UPDATED past self-suppression window to force silent loadData rebuild
        Date.now = () => origDateNow() + 2000;
        try {
            emit('WORLDINFO_SETTINGS_UPDATED');
        } finally {
            Date.now = origDateNow;
        }
        await new Promise((r) => setTimeout(r, 280));

        // Toggle switch back ON -> inherited suspendedUids must restore ONLY UID 1 (not UID 2)
        const switchAfter = modal.querySelector('[data-tok-book-primary-toggle="主绑书"]');
        assert.equal(switchAfter.checked, false);
        assert.equal(switchAfter.disabled, false, 'suspendedUids must survive auto-refresh so switch stays re-enableable');
        switchAfter.checked = true;
        switchAfter.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 60));
        assert.equal(payloads.主绑书.entries[1].disable, false, 'UID 1 restored from inherited suspendedUids');
        assert.equal(payloads.主绑书.entries[2].disable, true, 'originally disabled UID 2 stays disabled');
        assert.ok(openConfirmDialog);
    } finally {
        Date.now = origDateNow;
        closeTokenInspectorModal();
        globalThis.SillyTavern = prevHost;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('PERF-1: turn events defer tokenization until panel opens and skip completely when disabled', async () => {
    clearLastTurnTokenSnapshots();
    let countCalls = 0;
    const ctx = {
        getTokenCountAsync: async (t) => {
            countCalls += 1;
            return String(t).length;
        },
        chat: [{ is_user: false, is_system: false, mes: '12345678' }],
    };

    try {
        // Staging records refs & slim text without calling getTokenCountAsync
        stageLastActivatedWorldInfo([{ world: '延后书', uid: 1, content: '1234567890' }], 1000);
        stageChatCompletionPromptReady({
            chat: [
                { role: 'system', identifier: 'main', content: '12345' },
                { role: 'user', content: '1234567890' },
            ],
        }, 1001);
        stageMessageReceivedTokens(0, { ctx, now: 1002 });
        assert.equal(countCalls, 0, 'staging must never call getTokenCountAsync while panel is closed');
        assert.equal(hasPendingLastTurnSnapshots(1002), true);

        // Materializing on panel open computes all three snapshots once and clears pending raw refs
        await materializePendingLastTurnSnapshots({ ctx, now: 1003 });
        assert.ok(countCalls > 0, 'materializing computes tokens on demand');
        assert.equal(hasPendingLastTurnSnapshots(1003), false, 'pending raw staging cleared after materialization');
        assert.equal(getLastPromptBreakdownSnapshot()?.total, 15);
        assert.equal(getLastReplyTokenSnapshot()?.tokens, 8);
        assert.equal(getLastActivatedWorldInfoSnapshot()?.items[0]?.bookName, '延后书');

        // clearLastTurnTokenSnapshots clears pending staging before materialization
        const beforeClearCalls = countCalls;
        stageChatCompletionPromptReady({ chat: [{ role: 'user', content: 'cleared' }] }, 2000);
        assert.equal(hasPendingLastTurnSnapshots(2000), true);
        clearLastTurnTokenSnapshots();
        assert.equal(hasPendingLastTurnSnapshots(2000), false);
        await materializePendingLastTurnSnapshots({ ctx, now: 2001 });
        assert.equal(countCalls, beforeClearCalls, 'cleared staging performs zero tokenization');

        // Verify index.js gates off when showNativeTokenBtn === false && !isTokenInspectorOpen() and stages when closed
        const indexSrc = read('index.js');
        assert.match(indexSrc, /const shouldTrackTurnTokens = \(\) => isTokenInspectorOpen\(\) \|\| getSettings\(\)\?\.showNativeTokenBtn !== false;/);
        assert.match(indexSrc, /stageLastActivatedWorldInfo\(/);
        assert.match(indexSrc, /stageChatCompletionPromptReady\(/);
        assert.match(indexSrc, /stageMessageReceivedTokens\(/);
    } finally {
        clearLastTurnTokenSnapshots();
    }
});

test('static red-line guardrails for Token Inspector CSS and JS', () => {
    const css = read('styles/83-token-inspector.css');
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'zero hardcoded hex colors');
    assert.doesNotMatch(css, /\brgba?\s*\(/i, 'zero hardcoded rgb/rgba colors');
    assert.doesNotMatch(css, /backdrop-filter|\bblur\s*\(/i, 'zero unguarded backdrop-filter/blur');
    assert.doesNotMatch(css, /\.wbo-tok-bar-fill\.is-(?:blue|green)/, 'no zebra-colored blue/green entry bars');
    assert.doesNotMatch(css, /\.wbo-tok-book-btn\.is-restore/, 'obsolete restore button CSS removed');
    assert.doesNotMatch(css, /font-size:\s*16px/, 'token sheet carries no hard-coded 16px');
    assert.doesNotMatch(read('styles/10-base-window.css'), /@supports \(-webkit-touch-callout: none\) \{[\s\S]*?\.wbo-modal :is\(input[\s\S]*?font-size:\s*16px !important;/, 'base sheet preserves compact mobile input/select typography without blanket 16px override');
    assert.match(css, /\.wbo-tok-stack-seg\.is-cat-persona,\s*\.wbo-tok-dot\.is-cat-persona/, 'persona category has independent theme-derived color');
    assert.match(css, /@media\s*\(min-width:\s*681px\)/, 'desktop typography uplift media query declared');
    assert.match(css, /\.wbo-modal\.wbo-tok-modal:not\(\.is-resized\)/, 'desktop width rule exempts resized modal');
    assert.match(css, /\.wbo-modal-overlay\.wbo-tok-overlay\s*\{[^}]*z-index:\s*(?:var\(--wbo-z-confirm,\s*100200\)|100200);/, 'elevated overlay z-index declared');
    assert.match(css, /\.wbo-tok-modal \.wbo-tok-disabled-toggle\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*gap:\s*6px;[^}]*line-height:\s*1;/, 'disabled toggle vertically centers checkbox');
    assert.match(css, /\.wbo-tok-modal \.wbo-tok-disabled-toggle input\[type="checkbox"\]\s*\{[^}]*margin:\s*0;[^}]*flex:\s*0 0 auto;[^}]*vertical-align:\s*middle;/, 'disabled checkbox resets margin and centers vertically');
    assert.match(css, /\.wbo-tok-bar-track\s*\{[^}]*height:\s*2px;/, 'entry bar track is thin 2px');
    assert.match(css, /\.wbo-tok-book-share\s*\{[^}]*height:\s*2px;/, 'book share bar is thin 2px');
    assert.match(css, /\.wbo-tok-entry-num\s*\{[^}]*font-weight:\s*500;/, 'entry token numbers use medium weight');
    assert.match(css, /\.wbo-tok-book-total\s*\{[^}]*font-weight:\s*500;/, 'book token totals use medium weight');

    for (const rel of ['src/core/token-inspector.js', 'src/panel-token-inspector.js']) {
        const js = read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        assert.doesNotMatch(js, /\b(?:confirm|alert|prompt)\s*\(/, `${rel}: zero native dialogs`);
        assert.doesNotMatch(js, /\.scrollIntoView\s*\(/, `${rel}: zero scrollIntoView`);
        assert.doesNotMatch(js, /\bexecCommand\b/, `${rel}: zero execCommand`);
        assert.doesNotMatch(js, /\.focus\s*\(/, `${rel}: zero unguarded focus()`);
        assert.doesNotMatch(js, /\b(?:localStorage|sessionStorage|extensionSettings|saveSettings)\b/, `${rel}: zero persistence of prompt/reply snapshots`);
    }

    const panelJs = read('src/panel-token-inspector.js');
    assert.match(panelJs, /data-tok-search[^>]*spellcheck="false"/, 'search input has spellcheck="false"');
    assert.match(panelJs, /data-tok-open-entry-editor/, 'entry preview exposes lightweight edit jump button');
    assert.doesNotMatch(panelJs, /data-tok-book-suspend|停用本册|'\s*恢复本册\s*'|"\s*恢复本册\s*"/, 'obsolete suspend/restore text button removed');
    assert.doesNotMatch(panelJs, /'原顺序'/, 'old 原顺序 label replaced by 默认顺序');
    assert.match(panelJs, /closeAllOpenWorldDropdowns\(\)/, 'dismisses open background worldbook dropdowns on open');
    assert.doesNotMatch(panelJs, /BG_DROPDOWN_FOCUS_SCOPE\s*=\s*['"][^'"]*#(?:WorldInfo|world_info)\b/, 'BG_DROPDOWN_FOCUS_SCOPE must exclude #WorldInfo and #world_info');
    assert.match(panelJs, /bubbles:\s*false/, 'synthetic local Escape never bubbles');
    assert.match(panelJs, /wboIcon\(/, 'uses unified wboIcon helper');
});
