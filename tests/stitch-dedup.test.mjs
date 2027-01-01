import test from 'node:test';
import assert from 'node:assert/strict';

import {
    FAVORITE_GROUP_ALL,
    FAVORITE_GROUP_UNGROUPED,
    addFavoriteEntryGroup,
    alignWorldbookEntriesForStitch,
    applyPresetPromptPatch,
    buildGroupedSectionsForEntries,
    buildStitchSearchSnippet,
    createEmptyPresetData,
    deleteFavoriteEntryGroup,
    discoverPresetPromptGroups,
    extractFavoriteEntriesForStitch,
    extractPresetEntriesForStitch,
    findAllSearchHitRanges,
    highlightSearchText,
    isEntryFavorited,
    mapPresetPromptToWorldbookEntry,
    mapWorldbookEntryToPresetPrompt,
    moveFavoriteEntryToGroup,
    planEntryStitchIntoTarget,
    planPresetPromptStitchIntoTarget,
    renameFavoriteEntryGroup,
    toggleFavoriteEntry,
} from '../src/core/stitch.js';
import { buildWorldbookFingerprint, chooseRecommendedKeepBook, detectDuplicateWorldbooks, normalizeBookNameBase } from '../src/core/stitch-dedup.js';
import { computeLineDiff, computeSideBySideDiff } from '../src/core/stitch-diff.js';
import { normalizeSettings } from '../src/core/settings.js';

test('normalizeBookNameBase strips copy/version suffixes cleanly', () => {
    assert.equal(normalizeBookNameBase('文风增强 (1)'), '文风增强');
    assert.equal(normalizeBookNameBase('文风增强（2）'), '文风增强');
    assert.equal(normalizeBookNameBase('文风增强_副本'), '文风增强');
    assert.equal(normalizeBookNameBase('文风增强 v2.1'), '文风增强');
    assert.equal(normalizeBookNameBase('文风增强-copy (1)'), '文风增强');
});

test('detectDuplicateWorldbooks groups exact duplicates, containment pairs, and name variants', () => {
    const fpExactA = buildWorldbookFingerprint('扩展包A', {
        entries: {
            0: { uid: 0, comment: '规则1', key: ['a', 'b'], content: '第一行\r\n第二行' },
            1: { uid: 1, comment: '规则2', key: ['c'], content: '内容二' },
        },
    });
    const fpExactB = buildWorldbookFingerprint('扩展包A (1)', {
        entries: {
            0: { uid: 0, comment: '规则1', key: ['a', 'b'], content: '第一行\r\n第二行' },
            1: { uid: 1, comment: '规则2', key: ['c'], content: '内容二' },
        },
    });
    const fpSuper = buildWorldbookFingerprint('大合集', {
        entries: {
            0: { uid: 0, comment: '规则1', key: ['a'], content: '第一行\n第二行' },
            1: { uid: 1, comment: '规则2', key: ['c'], content: '内容二' },
            2: { uid: 2, comment: '规则3', key: ['d'], content: '额外条目' },
        },
    });
    const fpVar1 = buildWorldbookFingerprint('文风包 v1', {
        entries: { 0: { uid: 0, comment: '文风', content: '旧版文风' } },
    });
    const fpVar2 = buildWorldbookFingerprint('文风包 v2', {
        entries: { 0: { uid: 0, comment: '文风', content: '新版文风完全不同' } },
    });

    const result = detectDuplicateWorldbooks([fpExactA, fpExactB, fpSuper, fpVar1, fpVar2], {
        similarityThreshold: 0.6,
    });

    assert.equal(result.exactGroups.length, 1);
    assert.deepEqual(result.exactGroups[0].books, ['扩展包A', '扩展包A (1)']);

    assert.ok(result.similarPairs.some((p) =>
        (p.bookA === '大合集' && p.bookB === '扩展包A' && p.kind === 'contains-b') ||
        (p.bookA === '扩展包A' && p.bookB === '大合集' && p.kind === 'contains-a')
    ));

    assert.equal(result.nameVariantGroups.length, 1);
    assert.equal(result.nameVariantGroups[0].baseName, '文风包');
    assert.equal(result.nameVariantGroups[0].books.length, 2);
});

test('chooseRecommendedKeepBook prioritizes global > bound > pinned > entry count > latest import > cleaner name', () => {
    const meta = new Map([
        ['书 (1)', { isGlobal: false, boundCount: 0, isPinned: false, entryCount: 5 }],
        ['书', { isGlobal: false, boundCount: 0, isPinned: false, entryCount: 5 }],
        ['书_副本', { isGlobal: true, boundCount: 0, isPinned: false, entryCount: 5 }],
    ]);
    assert.equal(chooseRecommendedKeepBook(['书 (1)', '书', '书_副本'], meta), '书_副本');

    meta.get('书_副本').isGlobal = false;
    meta.get('书').boundCount = 2;
    assert.equal(chooseRecommendedKeepBook(['书 (1)', '书', '书_副本'], meta), '书');

    const importMeta = new Map([
        ['旧版 (1)', { boundCount: 1, entryCount: 5, latestImportMs: 1000 }],
        ['新版', { boundCount: 1, entryCount: 5, latestImportMs: 3000 }],
    ]);
    assert.equal(chooseRecommendedKeepBook(['旧版 (1)', '新版'], importMeta), '新版');
    importMeta.get('旧版 (1)').latestImportMs = 4000;
    assert.equal(chooseRecommendedKeepBook(['旧版 (1)', '新版'], importMeta), '旧版 (1)');
    const autoRenamedMeta = new Map([
        ['书', { boundCount: 1, entryCount: 5, latestImportMs: 1000 }],
        ['书 (1)', { boundCount: 1, entryCount: 5, latestImportMs: 2000 }],
    ]);
    assert.equal(chooseRecommendedKeepBook(['书', '书 (1)'], autoRenamedMeta), '书 (1)', 'a newer auto-renamed chapter copy wins over the older unsuffixed book');
});

test('alignWorldbookEntriesForStitch classifies same, modified, titleDiffers, and only', () => {
    const left = [
        { uid: '0', title: '相同条', content: 'AAA' },
        { uid: '1', title: '修改条', content: '旧正文' },
        { uid: '2', title: '仅左条', content: 'LEFT_ONLY' },
        { uid: '3', title: '改名旧条', content: 'SAME_BODY_DIFF_TITLE' },
    ];
    const right = [
        { uid: '10', title: '相同条', content: 'AAA' },
        { uid: '11', title: '修改条', content: '新正文' },
        { uid: '12', title: '仅右条', content: 'RIGHT_ONLY' },
        { uid: '13', title: '改名新条', content: 'SAME_BODY_DIFF_TITLE' },
    ];
    const aligned = alignWorldbookEntriesForStitch(left, right);
    assert.equal(aligned.summary.same, 2);
    assert.equal(aligned.summary.modified, 1);
    assert.equal(aligned.summary.onlyLeft, 1);
    assert.equal(aligned.summary.onlyRight, 1);

    const renamedLeft = aligned.leftItems.find((e) => e.uid === '3');
    assert.equal(renamedLeft.stitchStatus, 'same');
    assert.equal(renamedLeft.titleDiffers, true);
    assert.equal(renamedLeft.counterpartUid, '13');
});

test('computeLineDiff marks added, deleted, and unchanged lines', () => {
    const diff = computeLineDiff('a\nb\nc', 'a\nb2\nc\nd');
    assert.deepEqual(
        diff.map((d) => `${d.type}:${d.text}`),
        ['same:a', 'del:b', 'add:b2', 'same:c', 'add:d'],
    );
});

test('planEntryStitchIntoTarget handles skipIdentical, copy numbering, overwrite and undo snapshot', () => {
    const targetEntries = {
        0: { uid: 0, comment: '防抢话', key: ['k0'], content: '完全相同正文', constant: true, depth: 2 },
        1: { uid: 1, comment: '文风', key: ['k1'], content: '旧版文风', constant: false, depth: 4 },
    };
    const sourceEntries = [
        { uid: 5, comment: '防抢话', key: ['k0'], content: '完全相同正文', constant: true, depth: 2 },
        { uid: 6, comment: '文风', key: ['k2'], content: '新版文风', constant: true, depth: 1, position: 4, order: 88, disable: false },
        { uid: 7, comment: '新增规则', key: ['k3'], content: '全新内容', constant: false, depth: 3 },
    ];

    // Copy mode: skips identical, numbers duplicate title, appends new entry with all fields preserved
    const copyPlan = planEntryStitchIntoTarget(sourceEntries, targetEntries, {
        skipIdentical: true,
        conflictMode: 'copy',
    });
    assert.equal(copyPlan.summary.skippedCount, 1);
    assert.equal(copyPlan.summary.addedCount, 2);
    assert.equal(copyPlan.summary.overwrittenCount, 0);
    const copiedStyle = Object.values(copyPlan.nextEntriesObj).find((e) => e.content === '新版文风');
    assert.equal(copiedStyle.comment, '文风 (1)');
    assert.equal(copiedStyle.constant, true);
    assert.equal(copiedStyle.depth, 1);
    assert.equal(copiedStyle.order, 88);

    // Overwrite mode: replaces uid 1 in place and preserves previousRaw for undo
    const ovPlan = planEntryStitchIntoTarget(sourceEntries, targetEntries, {
        skipIdentical: true,
        conflictMode: 'overwrite',
    });
    assert.equal(ovPlan.summary.skippedCount, 1);
    assert.equal(ovPlan.summary.overwrittenCount, 1);
    assert.equal(ovPlan.summary.addedCount, 1);
    assert.equal(ovPlan.nextEntriesObj['1'].uid, 1);
    assert.equal(ovPlan.nextEntriesObj['1'].content, '新版文风');
    assert.equal(ovPlan.overwritten[0].previousRaw.content, '旧版文风');

    // Drop insertion position: batch-dropped entries land in exact order right before insertBeforeUid
    const dropTarget = {
        0: { uid: 0, comment: '首条', content: 'A', displayIndex: 0 },
        1: { uid: 1, comment: '尾条', content: 'B', displayIndex: 1 },
    };
    const dropBatch = [
        { uid: 10, comment: '拖入1', content: 'X' },
        { uid: 11, comment: '拖入2', content: 'Y' },
    ];
    const dropPlan = planEntryStitchIntoTarget(dropBatch, dropTarget, {
        skipIdentical: true,
        conflictMode: 'copy',
        insertBeforeUid: '1',
    });
    const orderedTitles = Object.values(dropPlan.nextEntriesObj)
        .sort((a, b) => a.displayIndex - b.displayIndex)
        .map((e) => e.comment);
    assert.deepEqual(orderedTitles, ['首条', '拖入1', '拖入2', '尾条']);
    assert.equal(dropPlan.previousDisplayIndices['1'], 1);
});

test('fetchWorldbookEntriesForStitch extracts items array and full content cleanly', async () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
        const body = opts?.body ? JSON.parse(opts.body) : {};
        if (String(url).includes('/api/worldinfo/get')) {
            return {
                ok: true,
                json: async () => ({
                    entries: {
                        0: { uid: 0, comment: `${body.name}-规则`, key: ['k1'], keysecondary: ['s1'], content: '完整正文内容', constant: true, depth: 2, order: 50 },
                    },
                }),
            };
        }
        return { ok: true, json: async () => ({}) };
    };
    try {
        const { fetchWorldbookEntriesForStitch } = await import('../src/host.js');
        const res = await fetchWorldbookEntriesForStitch('测试书');
        assert.equal(res.ok, true);
        assert.equal(res.entries.length, 1);
        assert.equal(res.entries[0].title, '测试书-规则');
        assert.equal(res.entries[0].content, '完整正文内容');
        assert.deepEqual(res.entries[0].secondaryKeys, ['s1']);
        assert.equal(res.entries[0].depth, 2);
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('extractPresetEntriesForStitch, WB<->Preset mapping, and planPresetPromptStitchIntoTarget work cleanly', () => {
    const preset = {
        prompts: [
            { identifier: 'main', name: '主系统提示', role: 'system', content: '基础设定', injection_position: 0, injection_depth: 4, injection_order: 100 },
            { identifier: 'style', name: '文风控制', role: 'assistant', content: '旧文风', injection_position: 1, injection_depth: 2, injection_order: 80 },
            { identifier: 'extra', name: '未排序条目', role: 'user', content: '补充说明', enabled: false },
        ],
        prompt_order: [
            {
                character_id: 100001,
                order: [
                    { identifier: 'style', enabled: false },
                    { identifier: 'main', enabled: true },
                ],
            },
        ],
    };

    const items = extractPresetEntriesForStitch(preset);
    assert.deepEqual(items.map((x) => x.uid), ['style', 'main', 'extra']);
    assert.equal(items[0].disabled, true);
    assert.equal(items[1].disabled, false);
    assert.equal(items[0].role, 'assistant');
    assert.equal(items[0].sourceKind, 'preset');

    // Bidirectional mapping WB -> Preset -> WB
    const wbRaw = { uid: 3, comment: '防抢话', content: '不要替用户发言', disable: false, position: 4, depth: 1, order: 95, role: 1 };
    const { prompt: mappedPrompt, enabled } = mapWorldbookEntryToPresetPrompt(wbRaw);
    assert.equal(mappedPrompt.name, '防抢话');
    assert.equal(mappedPrompt.content, '不要替用户发言');
    assert.equal(mappedPrompt.role, 'user');
    assert.equal(mappedPrompt.injection_position, 1);
    assert.equal(mappedPrompt.injection_depth, 1);
    assert.equal(mappedPrompt.injection_order, 95);
    assert.equal(enabled, true);

    const roundTripWb = mapPresetPromptToWorldbookEntry(mappedPrompt, { enabled, uid: 9 });
    assert.equal(roundTripWb.comment, '防抢话');
    assert.equal(roundTripWb.content, '不要替用户发言');
    assert.equal(roundTripWb.position, 4);
    assert.equal(roundTripWb.depth, 1);
    assert.equal(roundTripWb.order, 95);
    assert.equal(roundTripWb.role, 1);
    assert.equal(roundTripWb.disable, false);

    // Patch preset prompt enabled + content
    const patched = applyPresetPromptPatch(preset, 'style', { enabled: true, content: '新文风' });
    assert.equal(patched.ok, true);
    const patchedItems = extractPresetEntriesForStitch(patched.nextPresetData);
    assert.equal(patchedItems[0].disabled, false);
    assert.equal(patchedItems[0].content, '新文风');

    // Stitch WB entries into preset with skipIdentical, copy numbering, insertBeforeUid
    const stitchPlan = planPresetPromptStitchIntoTarget(
        [
            { uid: 1, comment: '重复内容', content: '基础设定', disable: false },
            { uid: 2, comment: '文风控制', content: '全新文风', disable: false },
        ],
        preset,
        { skipIdentical: true, conflictMode: 'copy', insertBeforeUid: 'main', sourceKind: 'worldbook' },
    );
    assert.equal(stitchPlan.summary.skippedCount, 1);
    assert.equal(stitchPlan.summary.addedCount, 1);
    const addedId = stitchPlan.addedIdentifiers[0].identifier;
    const addedPrompt = stitchPlan.nextPresetData.prompts.find((p) => p.identifier === addedId);
    assert.equal(addedPrompt.name, '文风控制 (1)');
    const nextOrderIds = stitchPlan.nextPresetData.prompt_order[0].order.map((o) => o.identifier);
    assert.deepEqual(nextOrderIds, ['style', addedId, 'main']);
});

test('computeSideBySideDiff aligns deleted and added lines opposite each other', () => {
    const rows = computeSideBySideDiff('line1\noldA\nline3', 'line1\nnewA\nnewB\nline3');
    assert.equal(rows.length, 4);
    assert.equal(rows[0].left.type, 'same');
    assert.equal(rows[1].left.type, 'del');
    assert.equal(rows[1].right.type, 'add');
    assert.equal(rows[2].left.type, 'empty');
    assert.equal(rows[2].right.type, 'add');
    assert.equal(rows[3].left.type, 'same');
});

test('host-preset adapter reads/writes presets, stitches WB<->Preset, and undoes atomically', async () => {
    const store = {
        presets: {
            '默认预设': {
                ...createEmptyPresetData(),
                prompts: [
                    { identifier: 'p1', name: '系统规范', role: 'system', content: '规则A', enabled: true },
                ],
                prompt_order: [{ character_id: 100001, order: [{ identifier: 'p1', enabled: true }] }],
            },
        },
        worlds: {
            '测试书': {
                entries: {
                    0: { uid: 0, comment: '文风条款', content: '细腻自然', disable: false, constant: true, depth: 2, order: 90 },
                },
            },
        },
    };

    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    globalThis.SillyTavern = {
        getContext: () => ({
            getPresetManager: () => ({
                getSelectedPresetName: () => '默认预设',
                getAllPresets: () => Object.keys(store.presets),
                getCompletionPresetByName: (name) => store.presets[name] || null,
                savePreset: async (name, data) => { store.presets[name] = data; },
            }),
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url, opts) => {
        const body = opts?.body ? JSON.parse(opts.body) : {};
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => store.worlds[body.name] || { entries: {} } };
        }
        if (String(url).includes('/api/worldinfo/edit')) {
            store.worlds[body.name] = body.data;
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({}) };
    };

    try {
        const hp = await import('../src/host-preset.js');
        const names = await hp.fetchPresetNames();
        assert.deepEqual(names, ['默认预设']);

        // WB -> Preset stitch
        const res = await hp.stitchEntriesCrossTypeDirect({
            sourceKind: 'worldbook',
            sourceName: '测试书',
            sourceUids: ['0'],
            targetKind: 'preset',
            targetName: '默认预设',
            skipIdentical: true,
            conflictMode: 'copy',
        });
        assert.equal(res.ok, true);
        assert.equal(res.summary.addedCount, 1);
        assert.equal(store.presets['默认预设'].prompts.length, 2);

        // Undo WB -> Preset stitch
        const undoRes = await hp.undoStitchDirect(res.undoRecord);
        assert.equal(undoRes.ok, true);
        assert.equal(store.presets['默认预设'].prompts.length, 1);

        // Preset -> WB stitch
        const res2 = await hp.stitchEntriesCrossTypeDirect({
            sourceKind: 'preset',
            sourceName: '默认预设',
            sourceUids: ['p1'],
            targetKind: 'worldbook',
            targetName: '测试书',
            skipIdentical: true,
            conflictMode: 'copy',
        });
        assert.equal(res2.ok, true);
        assert.equal(res2.summary.addedCount, 1);
        assert.equal(Object.keys(store.worlds['测试书'].entries).length, 2);

        // Same-book dual-pane copy stitch -> duplicates as "文风条款 (1)" and supports undo
        const sameBookRes = await hp.stitchEntriesCrossTypeDirect({
            sourceKind: 'worldbook',
            sourceName: '测试书',
            sourceUids: ['0'],
            targetKind: 'worldbook',
            targetName: '测试书',
            skipIdentical: true,
            conflictMode: 'overwrite',
        });
        assert.equal(sameBookRes.ok, true);
        assert.equal(sameBookRes.summary.addedCount, 1);
        assert.equal(Object.keys(store.worlds['测试书'].entries).length, 3);
        const dupEntry = Object.values(store.worlds['测试书'].entries).find((e) => e.comment === '文风条款 (1)');
        assert.ok(dupEntry, 'same-book stitch must create numbered copy instead of overwriting or skipping');
        const undoSame = await hp.undoStitchDirect(sameBookRes.undoRecord);
        assert.equal(undoSame.ok, true);
        assert.equal(Object.keys(store.worlds['测试书'].entries).length, 2);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('independent Stitch, Dedup, and Compare/Diff modals mount cleanly and honor spec guardrails', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 440, innerHeight: 860 });
    const prevFetch = globalThis.fetch;
    let fetchCount = 0;
    globalThis.fetch = async () => {
        fetchCount += 1;
        return { ok: true, json: async () => ({ entries: {} }) };
    };
    try {
        // 1. Independent Dual-Pane Stitch Workbench
        const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
        const stitchHandle = openWorldbookStitchModal({ stack: true });
        assert.ok(stitchHandle && stitchHandle.modal && stitchHandle.overlay);
        assert.equal(fetchCount, 0, 'opening without explicit leftBook/rightBook must not auto-fetch');
        assert.equal(stitchHandle.modal.querySelectorAll('.wbo-stitch-pane').length, 2);
        assert.equal(stitchHandle.modal.querySelectorAll('[data-stitch-tab]').length, 0, 'must NOT have cross-module tabs');
        assert.equal(stitchHandle.modal.querySelector('[data-capsule-swap]'), null, '互换 button must be removed');
        assert.equal(stitchHandle.modal.querySelector('[data-capsule-diff]'), null, 'duplicate global diff toggle must be removed');
        assert.equal(stitchHandle.modal.querySelector('[data-capsule-rules]'), null, 'local 缝合设置 button moved into main Settings');
        assert.equal(stitchHandle.modal.querySelector('[data-stitch-footer-bar]'), null, 'bottom footer bar must be removed');
        assert.ok(stitchHandle.modal.querySelector('.wbo-stitch-win-chrome[data-wbo-drag-handle] .wbo-stitch-win-close[data-stitch-close]'), 'dedicated top window chrome separates × from pane buttons');
        assert.ok(stitchHandle.modal.querySelector('[data-stitch-pane="left"] .wbo-stitch-search-row [data-capsule-undo="left"]'), 'per-pane 撤回 chip sits in the left search row');
        assert.ok(stitchHandle.modal.querySelector('[data-stitch-pane="right"] .wbo-stitch-search-row [data-capsule-undo="right"]'), 'per-pane 撤回 chip sits in the right search row');
        assert.equal(stitchHandle.modal.querySelectorAll('.wbo-stitch-win-chrome [data-capsule-undo]').length, 0, 'top chrome no longer hosts 撤回');
        assert.ok(stitchHandle.modal.querySelector('[data-split-handle]'), 'must have mobile split handle');
        assert.equal(stitchHandle.modal.querySelectorAll('[data-entry-check]').length, 0, 'default mode must have zero checkboxes');

        // Switch left pane to 收藏库 (favorites) and verify default 全部收藏 + inline group pills + + 分组 ▾ dropdown
        const { FAVORITE_GROUP_ALL, FAVORITE_GROUP_UNGROUPED } = await import('../src/core/entry-favorites.js');
        const favKindBtn = stitchHandle.modal.querySelector('[data-kind-switch="left"][data-kind="favorites"]');
        assert.ok(favKindBtn, 'pane must offer 收藏库 source switcher');
        favKindBtn.click();
        await Promise.resolve();
        const favAllPill = stitchHandle.modal.querySelector(`[data-fav-group-pill="left"][data-fav-group-id="${FAVORITE_GROUP_ALL}"]`);
        assert.ok(favAllPill && favAllPill.classList.contains('is-active'), '收藏库 defaults to 全部收藏 with active inline pill');
        assert.ok(stitchHandle.modal.querySelector(`[data-fav-group-pill="left"][data-fav-group-id="${FAVORITE_GROUP_UNGROUPED}"]`), 'inline 未分组 pill rendered directly above list');
        const favMenuBtn = stitchHandle.modal.querySelector('[data-create-menu-toggle="left"]');
        assert.ok(favMenuBtn, '收藏库 pane must show compact + 分组 ▾ dropdown');
        favMenuBtn.click();
        assert.ok(dom.doc.querySelector('[data-fav-new-group="left"]'), 'opening + 分组 menu mounts + 新建收藏分组 on document.body');
        // Clicking another button (多选) immediately auto-dismisses the open popover
        stitchHandle.modal.querySelector('[data-toggle-multi-all]').click();
        assert.equal(dom.doc.querySelector('[data-fav-new-group="left"]'), null, 'clicking another button auto-dismisses open popover');
        assert.equal(fetchCount, 0, 'switching to 收藏库 must not trigger network fetch');
        assert.ok(stitchHandle.overlay.classList.contains('wbo-floating-overlay'), 'stitch modal must be non-modal floating window');
        stitchHandle.close();

        // 2. Independent Three-Tab Dedup Modal (floating, draggable, corner-pinned × outside wrapped actions)
        const { openWorldbookDedupModal } = await import('../src/panel-dedup.js');
        const dedupHandle = openWorldbookDedupModal({ stack: true });
        assert.ok(dedupHandle && dedupHandle.modal && dedupHandle.overlay);
        assert.ok(dedupHandle.overlay.classList.contains('wbo-floating-overlay'), 'dedup modal is non-modal floating');
        assert.ok(dedupHandle.modal.querySelector('.wbo-modal-header.wbo-draggable-header'), 'dedup topbar is draggable');
        assert.ok(dedupHandle.modal.querySelector('.wbo-modal-header .wbo-modal-close[data-dedup-close] .wbo-close-svg'), 'dedup close reuses the standard header vector SVG ×');
        assert.equal(dedupHandle.modal.querySelectorAll('[data-dedup-close]').length, 1, 'dedup renders a single close button');
        assert.equal(dedupHandle.modal.querySelectorAll('.wbo-dedup-top-actions [data-dedup-close]').length, 0, 'dedup close × must not mix into wrapped action buttons');
        assert.equal(dedupHandle.modal.querySelector('.wbo-modal-title').textContent, '世界书去重');
        assert.ok(dedupHandle.modal.querySelector('.wbo-dedup-body.is-unscanned .wbo-dedup-intro'));
        const catTabs = [...dedupHandle.modal.querySelectorAll('[data-dedup-cat]')].map((b) => b.getAttribute('data-dedup-cat'));
        assert.deepEqual(catTabs, ['exact', 'similar', 'variant']);
        assert.ok(dedupHandle.modal.querySelector('[data-dedup-start]'));
        const threshBtns = [...dedupHandle.modal.querySelectorAll('[data-dedup-threshold-val]')];
        assert.deepEqual(threshBtns.map((b) => b.textContent.trim()), ['50%', '60%', '75%', '90%']);
        assert.ok(dedupHandle.modal.querySelector('[data-dedup-threshold-val="0.6"]')?.classList.contains('is-active'));
        dedupHandle.modal.querySelector('[data-dedup-threshold-val="0.75"]').click();
        assert.ok(dedupHandle.modal.querySelector('[data-dedup-threshold-val="0.75"]')?.classList.contains('is-active'));
        assert.ok(dedupHandle.modal.querySelector('[data-dedup-skip-bound]'));
        dedupHandle.close();

        // 3. Independent Full-Width Entry Compare & Diff Modal (with quick-jump picker & one-sided overwrite)
        const { openEntryCompareDiffModal } = await import('../src/panel-stitch-diff.js');
        const diffHandle = openEntryCompareDiffModal({
            pairs: [
                {
                    left: { uid: '0', title: '文风', content: '旧行\n共行', constant: true, depth: 2, order: 100, disabled: false, stitchStatus: 'modified' },
                    right: { uid: 'p1', title: '文风', content: '新行\n共行', role: 'system', depth: 4, order: 100, disabled: false, sourceKind: 'preset', stitchStatus: 'modified' },
                },
                {
                    left: { uid: '1', title: '仅左独有条目', content: '独有正文', constant: true, depth: 4, order: 100, disabled: false, stitchStatus: 'only' },
                    right: null,
                },
            ],
            leftKind: 'worldbook',
            rightKind: 'preset',
            leftName: '',
            rightName: '预设B',
        });
        assert.ok(diffHandle && diffHandle.modal && diffHandle.overlay);
        assert.ok(diffHandle.modal.querySelector('.wbo-diffview-top-left'), 'topbar must have left group');
        assert.ok(diffHandle.modal.querySelector('.wbo-diffview-top-mid'), 'topbar must have center group');
        assert.ok(diffHandle.modal.querySelector('.wbo-diffview-top-right'), 'topbar must have right group');
        assert.equal(diffHandle.modal.querySelector('.wbo-diffview-save-btn')?.textContent?.trim(), '保存');
        assert.equal(diffHandle.modal.querySelector('.wbo-diffview-back-btn')?.textContent?.trim(), '返回');
        assert.equal(diffHandle.modal.querySelector('[data-diff-ov="left-to-right"]')?.disabled, false, 'one-sided L->R overwrite enabled when rightName is writable');
        assert.equal(diffHandle.modal.querySelector('[data-diff-ov="right-to-left"]')?.disabled, true, 'R->L overwrite disabled when leftName is read-only');
        assert.ok(diffHandle.modal.querySelector('[data-diffview-sbs]'), 'defaults to side-by-side comparison');
        assert.ok(diffHandle.modal.querySelector('textarea[data-diff-field="left:content"]'), 'side-by-side supports direct inline editing');
        assert.equal(diffHandle.modal.querySelector('[data-diffview-live-rows]'), null, 'duplicate bottom diff preview box must be removed');
        assert.ok(diffHandle.modal.querySelector('[data-diff-backdrop="left"]'), 'inline diff highlight backdrop renders behind editable textarea');
        assert.equal(diffHandle.modal.querySelector('[data-diff-meta-body="left"]')?.hidden, false, 'compare/diff metadata expands on an attribute change');
        diffHandle.modal.querySelector('[data-diff-meta-toggle="left"]').click();
        assert.equal(diffHandle.modal.querySelector('[data-diff-meta-body="left"]')?.hidden, true, 'clicking 属性设置 can collapse the automatically expanded metadata');
        const hlToggle = diffHandle.modal.querySelector('[data-diff-highlight-toggle]');
        assert.ok(hlToggle && hlToggle.checked === true, '高亮差异 toggle defaults to ON');
        assert.equal(diffHandle.modal.querySelectorAll('.fa-grip-vertical').length, 0, 'compare/diff modal must have zero grip icons');
        assert.ok(diffHandle.modal.querySelector('.is-meta-diff'), 'highlights metadata differences');

        // Quick-jump entry picker popover
        diffHandle.modal.querySelector('[data-diff-jump-toggle]').click();
        assert.ok(diffHandle.modal.querySelector('[data-diff-jump-popover]'), 'clicking title opens quick-jump popover');
        diffHandle.modal.querySelector('[data-diff-jump-filter="only-left"]').click();
        const jumpItems = diffHandle.modal.querySelectorAll('[data-diff-jump-idx]');
        assert.equal(jumpItems.length, 1, 'only-left filter narrows quick-jump list to left-only entries');
        jumpItems[0].click();
        assert.match(diffHandle.modal.querySelector('.wbo-diffview-title-text')?.textContent || '', /仅左独有条目/);

        diffHandle.modal.querySelector('[data-diff-mode="line-diff"]').click();
        assert.ok(diffHandle.modal.querySelector('[data-diffview-unified]'), 'switches to line-level diff');
        diffHandle.close();
    } finally {
        globalThis.fetch = prevFetch;
        dom.restore?.();
    }
});

test('entry favorites, custom favorite groups CRUD, and silent favorites -> WB/Preset import work cleanly', async () => {
    const settings = normalizeSettings(null);

    // 1. Group CRUD
    const g1 = addFavoriteEntryGroup(settings, '常用文风');
    const g2 = addFavoriteEntryGroup(settings, '防抢话规则');
    assert.equal(g1.ok, true);
    assert.equal(g2.ok, true);
    assert.equal(addFavoriteEntryGroup(settings, '常用文风').ok, false, 'duplicate group name rejected');

    const ren = renameFavoriteEntryGroup(settings, g1.group.id, '精品文风');
    assert.equal(ren.ok, true);
    assert.equal(settings.favoriteEntryGroups[0].name, '精品文风');

    // 2. Star worldbook & preset entries and move between groups
    const starWb = toggleFavoriteEntry(settings, {
        sourceKind: 'worldbook',
        sourceName: '文风库',
        entry: { uid: '7', title: '细腻描写', content: '注重感官与细节', disabled: false, constant: false, keys: ['描写'] },
        groupId: g1.group.id,
    });
    assert.equal(starWb.starred, true);
    assert.equal(isEntryFavorited(settings, 'worldbook', '文风库', '7'), true);

    const starPreset = toggleFavoriteEntry(settings, {
        sourceKind: 'preset',
        sourceName: '主预设',
        entry: { uid: 'no_godmod', title: '防抢话', content: '绝不替用户发言', disabled: false, role: 'system' },
        groupId: g2.group.id,
    });
    assert.equal(starPreset.starred, true);

    // Filter by group
    assert.equal(extractFavoriteEntriesForStitch(settings, FAVORITE_GROUP_ALL).length, 2);
    assert.equal(extractFavoriteEntriesForStitch(settings, g1.group.id).length, 1);

    // Move favorite between groups
    const moved = moveFavoriteEntryToGroup(settings, starWb.favorite.id, g2.group.id);
    assert.equal(moved.ok, true);
    assert.equal(extractFavoriteEntriesForStitch(settings, g2.group.id).length, 2);

    // Deleting group preserves favorite entries (moves them to ungrouped)
    const delG = deleteFavoriteEntryGroup(settings, g2.group.id);
    assert.equal(delG.ok, true);
    assert.equal(extractFavoriteEntriesForStitch(settings, FAVORITE_GROUP_UNGROUPED).length, 2);

    // Round-trip through normalizeSettings
    const normalized = normalizeSettings(settings);
    assert.equal(normalized.favoriteEntryGroups.length, 1);
    assert.equal(normalized.favoriteEntries.length, 2);

    // 3. Silent import from 收藏库 into Worldbook and Preset (originals in favorites preserved)
    const store = {
        presets: { '目标预设': createEmptyPresetData() },
        worlds: { '目标书': { entries: {} } },
    };
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    globalThis.SillyTavern = {
        getContext: () => ({
            extensionSettings: { worldbook_organizer: settings },
            getPresetManager: () => ({
                getSelectedPresetName: () => '目标预设',
                getAllPresets: () => Object.keys(store.presets),
                getCompletionPresetByName: (name) => store.presets[name] || null,
                savePreset: async (name, data) => { store.presets[name] = data; },
            }),
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url, opts) => {
        const body = opts?.body ? JSON.parse(opts.body) : {};
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => store.worlds[body.name] || { entries: {} } };
        }
        if (String(url).includes('/api/worldinfo/edit')) {
            store.worlds[body.name] = body.data;
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({}) };
    };
    try {
        const hp = await import('../src/host-preset.js');
        const favIds = settings.favoriteEntries.map((f) => f.id);

        // Favorites -> Preset (WB entry silently becomes System role)
        const toPreset = await hp.stitchEntriesCrossTypeDirect({
            sourceKind: 'favorites',
            sourceUids: favIds,
            sourceFavoriteItems: settings.favoriteEntries,
            targetKind: 'preset',
            targetName: '目标预设',
        });
        assert.equal(toPreset.ok, true);
        assert.equal(toPreset.summary.addedCount, 2);
        const wbImportedPrompt = store.presets['目标预设'].prompts.find((p) => p.name === '细腻描写');
        assert.equal(wbImportedPrompt.role, 'system');
        assert.equal(settings.favoriteEntries.length, 2, 'favorites must be preserved on copy');

        // Favorites -> Worldbook (Preset entry silently becomes constant: true)
        const toWb = await hp.stitchEntriesCrossTypeDirect({
            sourceKind: 'favorites',
            sourceUids: favIds,
            sourceFavoriteItems: settings.favoriteEntries,
            targetKind: 'worldbook',
            targetName: '目标书',
        });
        assert.equal(toWb.ok, true);
        assert.equal(toWb.summary.addedCount, 2);
        const presetImportedWb = Object.values(store.worlds['目标书'].entries).find((e) => e.comment === '防抢话');
        assert.equal(presetImportedWb.constant, true);

        // Unstarring removes from favorites ONLY
        const unstar = toggleFavoriteEntry(settings, {
            sourceKind: 'worldbook',
            sourceName: '文风库',
            entry: { uid: '7', title: '细腻描写', content: '注重感官与细节' },
        });
        assert.equal(unstar.starred, false);
        assert.equal(settings.favoriteEntries.length, 1);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('disabled state sync, non-destructive kind switch, 冲突设置, and preset/worldbook entry grouping work accurately', async () => {
    // 1. fetchWorldbookEntriesForStitch MUST reflect raw disable:true accurately
    const prevFetch = globalThis.fetch;
    const prevST = globalThis.SillyTavern;
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/get')) {
            return {
                ok: true,
                json: async () => ({
                    entries: {
                        0: { uid: 0, comment: '开启条目', content: 'ON', disable: false, constant: true },
                        1: { uid: 1, comment: '关闭条目', content: 'OFF', disable: true, constant: false },
                    },
                }),
            };
        }
        return { ok: true, json: async () => ({}) };
    };
    globalThis.SillyTavern = {
        getContext: () => ({
            world_names: ['分组测试书'],
            extensionSettings: {
                worldbook_organizer: { entryGroupsEnabled: true },
                worldbook_entry_groups: {
                    books: {
                        分组测试书: {
                            groups: [{ id: 'g_core', name: '核心规则' }],
                            assignments: { 0: 'g_core' },
                        },
                    },
                },
            },
            saveSettingsDebounced: () => {},
        }),
    };

    try {
        const { fetchWorldbookEntriesForStitch } = await import('../src/host.js');
        const res = await fetchWorldbookEntriesForStitch('分组测试书');
        assert.equal(res.ok, true);
        assert.equal(res.entries[0].disabled, false);
        assert.equal(res.entries[1].disabled, true);

        // 2. Real presetPromptGroups inside presetData.extensions.<any>.presetPromptGroups + group enabled state
        const discovered = discoverPresetPromptGroups(
            '我的预设',
            {
                prompts: [{ identifier: 'p1' }, { identifier: 'p2' }, { identifier: 'p3' }],
                extensions: {
                    toolkit_ns: {
                        presetPromptGroups: {
                            groups: [
                                { id: 'grp_sys', name: '系统核心', enabled: true },
                                { id: 'grp_off', name: '关闭分组', enabled: false },
                            ],
                            prompts: { p1: 'grp_sys', p2: 'grp_off' },
                        },
                    },
                },
            },
            null,
        );
        assert.ok(discovered);
        assert.equal(discovered.groups[0].name, '系统核心');
        assert.equal(discovered.groups[0].enabled, true);
        assert.equal(discovered.groups[1].enabled, false);
        const sections = buildGroupedSectionsForEntries(
            [{ uid: 'p1' }, { uid: 'p2' }, { uid: 'p3' }],
            discovered,
        );
        assert.equal(sections.length, 3);
        assert.equal(sections[0].name, '系统核心');
        assert.equal(sections[1].enabled, false);
        assert.equal(sections[2].name, '未分组');

        // 3. UI verification: disabled switch = aria-checked="false" + .is-off, entry groups rendered,
        //    switching source tab preserves already-loaded book, capsule button says 冲突设置
        const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
        const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 768 });
        const mockExtSettings = {
            worldbook_organizer: { entryGroupsEnabled: true },
            worldbook_entry_groups: {
                books: {
                    分组测试书: {
                        groups: [{ id: 'g_core', name: '核心规则' }],
                        assignments: { 0: 'g_core' },
                    },
                },
            },
        };
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => ['分组测试书'],
                world_names: ['分组测试书'],
                extensionSettings: mockExtSettings,
                saveSettingsDebounced: () => {},
            }),
        };
        try {
            const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
            const handle = openWorldbookStitchModal({ leftBook: '分组测试书', stack: true });
            await new Promise((r) => setTimeout(r, 25));

            const offRow = handle.modal.querySelector('[data-stitch-row="left"][data-entry-uid="1"]');
            const offSwitch = offRow?.querySelector('[data-entry-switch]');
            assert.ok(offRow?.classList.contains('is-off'), 'disabled entry must have .is-off class');
            assert.equal(offSwitch?.getAttribute('aria-checked'), 'false', 'disabled entry switch must be OFF');

            const onRow = handle.modal.querySelector('[data-stitch-row="left"][data-entry-uid="0"]');
            const onSwitch = onRow?.querySelector('[data-entry-switch]');
            assert.ok(onRow?.classList.contains('is-on'), 'enabled entry must have .is-on class');
            assert.equal(onSwitch?.getAttribute('aria-checked'), 'true', 'enabled entry switch must be ON');

            // Entry group header rendered for 分组测试书 with hairline chevron icon & one-click 全部折叠/展开
            const groupHeads = [...handle.modal.querySelectorAll('[data-group-toggle="left"] .wbo-stitch-group-name')].map((el) => el.textContent);
            assert.deepEqual(groupHeads, ['核心规则', '未分组']);
            // The group chevron must be the plugin's own hairline SVG (same glyph as other pages),
            // never a host-converted <i> or a solid triangle.
            const groupChev = handle.modal.querySelector('[data-group-toggle="left"] .wbo-stitch-group-chev');
            assert.ok(groupChev?.querySelector('svg path'), 'group header keeps a hairline chevron icon');
            assert.equal(groupChev?.querySelector('i'), null, 'group header no longer ships a font-awesome <i>');
            assert.match(groupChev?.querySelector('svg path')?.getAttribute('d') || '', /^m6 9 6 6 6-6$/, 'expanded groups use the chevron-down path');
            assert.equal(handle.modal.querySelector('[data-group-toggle="left"] .wbo-stitch-group-chev .fa-caret-down, [data-group-toggle="left"] .wbo-stitch-group-chev .fa-caret-right'), null, 'no solid triangle');
            const toggleAllGrpBtn = handle.modal.querySelector('[data-toggle-all-groups="left"]');
            assert.equal(toggleAllGrpBtn?.textContent.trim(), '全部折叠');
            toggleAllGrpBtn.click();
            assert.equal(handle.modal.querySelector('[data-toggle-all-groups="left"]')?.textContent.trim(), '全部展开');
            assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 0, '全部折叠 hides group bodies');
            handle.modal.querySelector('[data-toggle-all-groups="left"]').click();
            assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 2, '全部展开 restores group bodies');

            // Dedicated minimal top window chrome separates × from right-pane + 新建; zero footer bar; floating 撤回 auto-hides when empty
            assert.equal(handle.modal.querySelector('.wbo-stitch-topbar'), null, 'full-row topbar must be removed');
            assert.ok(handle.modal.querySelector('.wbo-stitch-win-chrome[data-wbo-drag-handle] .wbo-stitch-win-close[data-stitch-close]'), 'close × sits inside dedicated top window chrome');
            assert.ok(handle.modal.querySelector('.wbo-stitch-pane-head[data-wbo-drag-handle]'), 'pane head blank area also serves as drag handle');
            assert.equal(handle.modal.querySelectorAll('.wbo-stitch-pane [data-stitch-close]').length, 0, 'close × must not be mixed inside pane controls');
            assert.equal(handle.modal.querySelector('[data-stitch-center-rail]'), null, 'center floating rail must be completely removed');
            assert.equal(handle.modal.querySelector('[data-capsule-diff]'), null, 'duplicate global diff toggle must be removed');
            assert.equal(handle.modal.querySelector('[data-stitch-footer-bar]'), null, 'bottom footer bar must be removed');
            assert.equal(handle.modal.querySelector('[data-capsule-swap]'), null, '互换 button must be removed');
            assert.equal(handle.modal.querySelector('[data-capsule-rules]'), null, 'local 缝合设置 moved into main Settings');
            const undoFloatBtn = handle.modal.querySelector('[data-stitch-pane="left"] [data-capsule-undo="left"]');
            assert.ok(undoFloatBtn && undoFloatBtn.hidden === true, 'per-pane 撤回 chip auto-hides when that pane has no undo record');

            // Status filter strip: 有差异 keeps amber dot and 仅本侧 restores teal dot; 相同 stays neutral
            const statusPills = [...handle.modal.querySelectorAll('[data-stitch-pane="left"] .wbo-stitch-list-bar [data-status-pill]')];
            assert.deepEqual(statusPills.map((b) => b.getAttribute('data-status-pill')), ['all', 'only', 'modified', 'same']);
            assert.match(statusPills[1].textContent, /仅本侧/);
            assert.ok(statusPills[1].querySelector('.wbo-stitch-legend-dot.is-only'), '仅本侧 pill embeds matching teal legend dot');
            assert.match(statusPills[2].textContent, /有差异/);
            assert.ok(statusPills[2].querySelector('.wbo-stitch-legend-dot.is-modified'), '有差异 pill embeds matching amber legend dot');
            assert.match(statusPills[3].textContent, /相同/);
            assert.equal(statusPills[3].querySelector('.wbo-stitch-legend-dot'), null, '相同 pill stays neutral without color dot');
            // 只看已开 & 全部折叠 sit on the same filter strip row
            assert.ok(handle.modal.querySelector('[data-stitch-pane="left"] .wbo-stitch-filter-actions [data-toggle-all-groups="left"]'), '全部折叠 shares the same row as 只看已开');
            // Collapsed entry rows must NOT render trigger-strategy colored dots or group drag grip icons
            assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"] .wbo-stitch-dot').length, 0, 'collapsed rows must not render trigger-strategy dots');
            assert.equal(handle.modal.querySelectorAll('.wbo-stitch-group-drag-grip').length, 0, 'group headers must not render ⋮⋮ drag grip icon');
            // Independent left/right status filters: changing left pane filter MUST NOT affect right pane filter
            handle.modal.querySelector('[data-status-strip="left"] [data-status-pill="only"]').click();
            assert.equal(handle.modal.querySelector('[data-status-strip="left"] [data-status-pill="only"]')?.getAttribute('aria-selected'), 'true');
            assert.equal(handle.modal.querySelector('[data-status-strip="right"] [data-status-pill="all"]')?.getAttribute('aria-selected'), 'true', 'right pane filter stays independent when left pane changes');
            handle.modal.querySelector('[data-status-strip="left"] [data-status-pill="all"]').click();

            // 只看已开 keeps fixed label, toggles active state + SVG check icon, and hides disabled entry uid=1
            const onlyEnabledBtn = handle.modal.querySelector('[data-only-enabled="left"]');
            assert.ok(onlyEnabledBtn && onlyEnabledBtn.textContent.trim() === '只看已开');
            assert.equal(onlyEnabledBtn.querySelector('.wbo-stitch-only-box svg'), null);
            onlyEnabledBtn.click();
            const activeOnlyBtn = handle.modal.querySelector('[data-only-enabled="left"]');
            assert.equal(activeOnlyBtn?.textContent.trim(), '只看已开', 'active 只看已开 keeps fixed label instead of flipping to 查看全部');
            assert.equal(activeOnlyBtn?.getAttribute('aria-pressed'), 'true');
            assert.ok(activeOnlyBtn?.classList.contains('is-active'));
            assert.ok(activeOnlyBtn?.querySelector('.wbo-stitch-only-box svg'), 'active 只看已开 renders SVG check icon');
            assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 1, '只看已开 must hide disabled entries');
            assert.equal(handle.modal.querySelector('[data-stitch-row="left"]')?.getAttribute('data-entry-uid'), '0');
            handle.modal.querySelector('[data-only-enabled="left"]').click();
            const restoredOnlyBtn = handle.modal.querySelector('[data-only-enabled="left"]');
            assert.equal(restoredOnlyBtn?.textContent.trim(), '只看已开', 'toggling off keeps 只看已开 label');
            assert.equal(restoredOnlyBtn?.getAttribute('aria-pressed'), 'false');
            assert.equal(restoredOnlyBtn?.querySelector('.wbo-stitch-only-box svg'), null, 'toggling off removes SVG check icon');
            assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 2, 'toggling 只看已开 off restores all entries');
            assert.equal(handle.modal.querySelectorAll('[data-pane-count]').length, 0, 'must not render redundant 共 N 条');
            const chromeMultiBtn = handle.modal.querySelector('.wbo-stitch-win-chrome [data-toggle-multi-all]');
            assert.ok(chromeMultiBtn, 'R27: one shared 多选 switch lives in the top chrome');
            assert.equal(chromeMultiBtn.textContent.trim(), '多选');
            assert.equal(chromeMultiBtn.querySelector('.wbo-stitch-multi-glyph svg') !== null, true, '多选 keeps an icon glyph so it reads apart from the other chrome chips');
            assert.equal(handle.modal.querySelectorAll('[data-toggle-multi]').length, 0, 'R27: pane search rows must not carry a per-side 多选 button');
            assert.ok(handle.modal.querySelector('[data-stitch-pane="left"] .wbo-stitch-search-row [data-create-menu-toggle="left"]'), '+ 新建 sits cleanly in search row without clipping row 1');
            chromeMultiBtn.click();
            assert.equal(chromeMultiBtn.getAttribute('aria-pressed'), 'true', 'one click arms both panes');
            assert.ok(chromeMultiBtn.classList.contains('is-multi-on'));
            assert.equal(handle.modal.querySelectorAll('[data-stitch-pane="left"] [data-entry-check]').length > 0, true, 'left pane gains checkboxes');
            const rightRowCount = handle.modal.querySelectorAll('[data-stitch-pane="right"] [data-stitch-row]').length;
            assert.equal(handle.modal.querySelectorAll('[data-stitch-pane="right"] [data-entry-check]').length, rightRowCount, 'right pane follows the same single click for every row it has');
            chromeMultiBtn.click();
            assert.equal(chromeMultiBtn.getAttribute('aria-pressed'), 'false');
            assert.equal(handle.modal.querySelectorAll('[data-entry-check]').length, 0, 'second click exits multi-select on both panes at once');
            assert.equal(chromeMultiBtn.textContent.trim(), '多选');
            assert.equal(handle.modal.querySelectorAll('[data-stitch-pane="left"] .wbo-stitch-head-row1 [data-create-menu-toggle]').length, 0, '+ 新建 must not squeeze row 1 book selector');
            assert.ok(handle.overlay.classList.contains('wbo-floating-overlay'), 'non-modal floating overlay');
            assert.ok(onRow?.querySelector('.wbo-stitch-entry-top .wbo-stitch-entry-name'), 'title sits in single compact row');
            assert.ok(onRow?.querySelector('.wbo-stitch-entry-top .wbo-stitch-entry-controls'), 'controls align cleanly on the same row');
            assert.equal(onRow?.querySelectorAll('.wbo-stitch-entry-preview').length, 0, 'cards must not render noisy body snippet');
            assert.equal(onRow?.querySelectorAll('.wbo-stitch-badge-slot').length, 0, 'cards use left color stripe instead of status text badges');
            assert.equal(onRow?.querySelectorAll('.wbo-stitch-entry-num-meta').length, 0, 'collapsed cards must not show external 顺序/深度 meta');

            // Verify zero monospace font, narrow-pane book selector min-width/wrap, floating seam rail, and horizontal form labels
            const { readFileSync } = await import('node:fs');
            const stitchCss = readFileSync(new URL('../styles/90-stitch-dedup.css', import.meta.url), 'utf8');
            assert.equal(/\bmonospace\b/i.test(stitchCss), false, 'stitch/diff CSS must inherit host font, never use monospace');
            assert.match(stitchCss, /\.wbo-stitch-head-row1\s*\{[^}]*flex-wrap:\s*nowrap;/);
            assert.match(stitchCss, /\.wbo-stitch-book-wrap\s*\{[^}]*min-width:\s*96px;/);
            assert.match(stitchCss, /\.wbo-stitch-entry-name\s*\{[^}]*font-weight:\s*400;/);
            assert.match(stitchCss, /\.wbo-stitch-fs-modal:not\(\[data-wbo-desktop-window\], \.is-resized\)\s*{[^}]*width:\s*min\(820px,\s*88vw\)/);
            assert.match(stitchCss, /\.wbo-diffview-backdrop\s*\{[^}]*font-size:\s*13px;[^}]*line-height:\s*1\.6;/);
            assert.match(stitchCss, /\.wbo-diffview-textarea\s*\{[^}]*font-size:\s*13px;[^}]*line-height:\s*1\.6;/);
            assert.match(stitchCss, /\.wbo-stitch-panes\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\);[^}]*gap:\s*8px;/);
            assert.match(stitchCss, /\.wbo-stitch-pane\s*\{[^}]*border:\s*1px solid var\(--wbo-st-pane-border\);[^}]*border-radius:\s*7px;[^}]*overflow:\s*hidden;/);
            assert.match(stitchCss, /\.wbo-stitch-pane-head\s*\{[^}]*border-bottom:\s*1px solid var\(--wbo-st-head-divider\);/);
            assert.match(stitchCss, /\.wbo-stitch-switch\s*\{[^}]*width:\s*28px\s*!important;[^}]*height:\s*16px\s*!important;/);
            assert.match(stitchCss, /\.wbo-stitch-row-diff-btn\s*\{[^}]*border-radius:\s*4px\s*!important;/);
            assert.match(stitchCss, /\.wbo-stitch-row-diff-btn\.is-status-modified\s*\{/);
            assert.match(stitchCss, /\.wbo-stitch-row-diff-btn\.is-status-only\s*\{/);
            assert.match(stitchCss, /\.wbo-stitch-fav-picker-new\s*>\s*input\s*\{[^}]*min-width:\s*0\s*!important;/);
            assert.match(stitchCss, /\.wbo-stitch-seg-btn\.is-pulse-changed\s*\{/);
            assert.match(stitchCss, /\.wbo-stitch-preset-opt\s*\{[^}]*flex-shrink:\s*0\s*!important;[^}]*min-height:\s*34px\s*!important;[^}]*height:\s*auto\s*!important;[^}]*white-space:\s*normal\s*!important;/);
            assert.match(stitchCss, /\.wbo-diffview-field\s*>\s*span\s*\{[^}]*white-space:\s*nowrap[^}]*flex-shrink:\s*0[^}]*writing-mode:\s*horizontal-tb/);

            // Non-destructive tab switch: peeking at 预设 tab preserves loaded 分组测试书 entries and mounts preset picker on document.body
            handle.modal.querySelector('[data-kind-switch="left"][data-kind="preset"]').click();
            assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 2, 'peeking at 预设 tab must preserve loaded entries');
            const presetTrigger = handle.modal.querySelector('[data-preset-picker-trigger="left"]');
            assert.ok(presetTrigger, 'preset tab renders searchable preset picker trigger');
            presetTrigger.click();
            const presetPortal = dom.doc.querySelector('[data-preset-picker-popover="left"]');
            assert.ok(presetPortal && presetPortal.parentElement === dom.doc.body, 'preset picker mounts on document.body to avoid clipping');
            assert.ok(presetPortal.querySelector('[data-preset-picker-search="left"]'), 'preset picker opens with search input');
            handle.modal.querySelector('[data-preset-picker-trigger="left"]').click();
            // + 新建 dropdown also mounts directly on document.body
            handle.modal.querySelector('[data-create-menu-toggle="left"]').click();
            const createMenuPortal = dom.doc.querySelector('[data-create-menu="left"]');
            assert.ok(createMenuPortal && createMenuPortal.parentElement === dom.doc.body, '+ 新建 menu mounts on document.body to avoid clipping');
            handle.modal.querySelector('[data-create-menu-toggle="left"]').click();
            const presetSearchInput = handle.modal.querySelector('[data-pane-search="left"]');
            assert.ok(presetSearchInput, 'preset pane must include entry search input');
            assert.equal(presetSearchInput.getAttribute('placeholder'), '搜索条目...');

            // Switching right pane to 收藏库 must NOT paint `is-status-only` status pills on left worldbook entries
            handle.modal.querySelector('[data-kind-switch="right"][data-kind="favorites"]').click();
            await new Promise((r) => setTimeout(r, 15));
            assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"].is-status-only').length, 0, 'worldbook pane must suppress 仅本侧 color bars when opposite pane is 收藏库');
            assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"] .wbo-stitch-row-diff-btn.is-status-only').length, 0, 'worldbook pane must suppress 仅本侧 status pills when opposite pane is 收藏库');

            // Scroll memory: remember worldbook scrollTop when switching to 收藏库 and back
            const leftListBefore = handle.modal.querySelector('[data-pane-list="left"]');
            leftListBefore.scrollTop = 145;

            // Switching to 收藏库 MUST immediately switch to favorites view (empty state, zero lingering worldbook rows)
            handle.modal.querySelector('[data-kind-switch="left"][data-kind="favorites"]').click();
            await new Promise((r) => setTimeout(r, 15));
            assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 0, 'switching to 收藏库 must clear old worldbook rows');
            assert.match(handle.modal.querySelector('[data-pane-list="left"]')?.textContent || '', /暂无收藏条目/);

            // Switching back to 世界书 MUST seamlessly restore remembered 分组测试书 entries AND scrollTop
            handle.modal.querySelector('[data-kind-switch="left"][data-kind="worldbook"]').click();
            await new Promise((r) => setTimeout(r, 15));
            assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 2, 'switching back to 世界书 must restore remembered book');
            assert.equal(handle.modal.querySelector('[data-pane-list="left"]')?.scrollTop, 145, 'scrollTop must be restored when returning to remembered worldbook');

            // In-window Compare/Diff switch (no second stacked .wbo-diffview-modal) + seamless 返回
            // Switch right pane back from favorites to worldbook and select a counterpart book so dual-compare status pills render on left rows.
            handle.modal.querySelector('[data-kind-switch="right"][data-kind="worldbook"]').click();
            await new Promise((r) => setTimeout(r, 15));
            const rightCompareSel = handle.modal.querySelector('[data-target-select="right"]');
            if (rightCompareSel && !rightCompareSel.value) {
                rightCompareSel.value = '分组测试书';
                rightCompareSel.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
                await new Promise((r) => setTimeout(r, 25));
            }
            handle.modal.querySelector('[data-stitch-row="left"][data-entry-uid="0"] [data-open-diff="left"]').click();
            for (let attempt = 0; attempt < 50 && !handle.modal.querySelector('[data-diffview-root]'); attempt++) {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            assert.ok(handle.modal.querySelector('[data-diffview-root]'), 'clicking 对比 switches to in-window compare/diff view');
            assert.equal(dom.doc.querySelectorAll('.wbo-diffview-modal').length, 0, 'must NOT open a second stacked diff modal');
            handle.modal.querySelector('[data-diff-close]').click();
            assert.equal(handle.modal.querySelector('[data-diffview-root]'), null, 'clicking 返回 returns to dual-pane list');
            assert.equal(handle.modal.querySelector('[data-pane-list="left"]')?.scrollTop, 145, 'returning from in-window diff preserves scrollTop');

            // Zero redundant explanatory copy
            assert.doesNotMatch(handle.modal.innerHTML || '', /当前列表仍保留已读取的内容/);

            // Inline expand shows body textarea first, folds metadata into collapsed 属性设置, and reliably collapses on second click
            const expandBtn = handle.modal.querySelector('[data-stitch-row="left"][data-entry-uid="0"] [data-toggle-expand="left"]');
            assert.ok(expandBtn, 'entry row has title expand button');
            expandBtn.click();
            const inlinePanel = handle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-inline-panel');
            assert.ok(inlinePanel, 'clicking title expands inline panel');
            assert.ok(inlinePanel.querySelector('[data-ie-field="content"]'), 'body textarea is immediately visible');
            const advBody = inlinePanel.querySelector('[data-ie-adv-body]');
            assert.equal(advBody?.hidden, true, 'metadata fields (title/keys/depth/order) are collapsed by default');
            inlinePanel.querySelector('[data-ie-adv-toggle]').click();
            assert.equal(advBody?.hidden, false, 'clicking 属性设置 expands metadata fields');
            // Fullscreen body editor opens cleanly, syncs edits back to inline textarea, and exits cleanly
            const fsBtn = inlinePanel.querySelector('[data-ie-fullscreen="left"]');
            assert.ok(fsBtn, 'inline editor provides 全屏 button');
            fsBtn.click();
            const fsModal = dom.doc.querySelector('.wbo-stitch-fs-modal');
            assert.ok(fsModal, 'clicking 放大编辑 mounts the non-modal floating editor window');
            assert.ok(fsModal.closest('.wbo-modal-overlay.wbo-floating-overlay'), 'editor window joins the non-modal floating window system');
            assert.equal(fsModal.querySelector('.wbo-stitch-fs-overlay'), null, 'no full-screen intercepting overlay is built');
            const fsTa = fsModal.querySelector('[data-fse-textarea]');
            assert.ok(fsTa, 'editor window renders a full-height textarea');
            fsTa.value = '全屏编辑后的正文';
            fsModal.querySelector('.wbo-modal-close').click();
            assert.equal(dom.doc.querySelector('.wbo-stitch-fs-modal'), null, '关闭 removes the editor window');
            assert.equal(inlinePanel.querySelector('[data-ie-field="content"]')?.value, '全屏编辑后的正文', 'edits sync back to inline textarea');

            // Second click on title MUST deterministically collapse
            expandBtn.click();
            assert.equal(handle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-inline-panel'), null, 'clicking title again reliably collapses inline panel');
            // Round 11: redundant footer 收起 button is omitted because clicking the title collapses
            expandBtn.click();
            assert.ok(handle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-inline-panel'));
            assert.equal(handle.modal.querySelector('[data-ie-collapse="left"]'), null, 'redundant 收起 button is removed from stitch footer');
            expandBtn.click();
            assert.equal(handle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-inline-panel'), null, 'clicking title collapses inline panel');

            // Verify Stitch/Diff/Dedup tokens bind cleanly to Settings `--wbo-*` palette & honor host/compact guardrails
            assert.match(stitchCss, /--wbo-st-canvas:\s*var\(--wbo-bg,/i);
            assert.match(stitchCss, /--wbo-st-tray:\s*var\(--wbo-bg-elevated,/i);
            assert.match(stitchCss, /--wbo-st-card-on:\s*var\(--wbo-surface,/i);
            assert.match(stitchCss, /--wbo-st-card-off:\s*var\(--wbo-bg-elevated,/i);
            assert.doesNotMatch(stitchCss, /--wbo-st-switch-on|--wbo-track-on/i);
            assert.match(stitchCss, /--wbo-st-active:\s*var\(--wbo-accent,/i);
            assert.match(stitchCss, /:not\(\[data-wbo-palette="host"\]\)\s*\{\s*background:\s*var\(--wbo-st-canvas\)/i);
            assert.match(stitchCss, /\.wbo-stitch-entry-row\s*\{[^}]*padding:\s*4px 8px;/);
            assert.match(stitchCss, /\.wbo-stitch-entry-name\s*\{[^}]*font-size:\s*12px;/);
            const managerListsCss = readFileSync(new URL('../styles/20-manager-lists.css', import.meta.url), 'utf8');
            assert.match(managerListsCss, /\.wbo-mgr-header-tools\[data-has-hidden="1"\]/);
            assert.doesNotMatch(handle.modal.textContent || '', /默认不自动读取/);

            // Verify normalizeSettings preserves managerHeaderTools booleans and defaults unspecified keys to true
            const { normalizeSettings } = await import('../src/core/settings.js');
            const normTools = normalizeSettings({ managerHeaderTools: { dedup: false, stitch: false } }).managerHeaderTools;
            assert.deepEqual(normTools, { organize: true, combo: true, scan: true, dedup: false, stitch: false, import: false, export: false, 'export-all': false, token: false, 'entry-groups': false, 'favorite-library': false });

            // Verify popover z-index (45 rules / 10210 fav-picker) and unified 30px / 22px button specs
            assert.match(stitchCss, /\.wbo-stitch-rules-popover\s*\{[^}]*z-index:\s*45;/);
            assert.match(stitchCss, /\.wbo-stitch-fav-picker\s*\{[^}]*z-index:\s*(?:10210|calc\(var\(--wbo-z-portal,\s*10200\)\s*\+\s*10\));/);
            assert.match(stitchCss, /\.wbo-stitch-chip-btn\s*\{[^}]*height:\s*var\(--wbo-h-md,\s*30px\)\s*!important;/);
            assert.match(stitchCss, /\.wbo-diffview-save-btn\s*\{[^}]*height:\s*var\(--wbo-h-md,\s*30px\)\s*!important;/);
            assert.match(stitchCss, /\.wbo-diffview-back-btn\s*\{[^}]*height:\s*var\(--wbo-h-md,\s*30px\)\s*!important;/);
            assert.match(stitchCss, /\.wbo-stitch-row-diff-btn\s*\{[^}]*height:\s*22px\s*!important;/);

            // Verify instant favorite group picker appears on star click and supports creating/assigning a group or leaving ungrouped
            const starBtn = handle.modal.querySelector('[data-stitch-row="left"][data-entry-uid="0"] [data-entry-star="left"]');
            assert.ok(starBtn, 'entry row has star button');
            starBtn.click();
            const favPicker = handle.modal.querySelector('[data-stitch-fav-picker]');
            assert.ok(favPicker, 'clicking star opens instant favorite group picker');
            assert.ok(favPicker.querySelector('[data-fav-picker-group=""]'), 'picker offers 暂不分组');
            const newGrpInput = favPicker.querySelector('[data-fav-picker-new-input]');
            assert.ok(newGrpInput, 'picker offers inline new favorite group input');
            newGrpInput.value = '精选文风';
            favPicker.querySelector('[data-fav-picker-new-submit]').click();
            const activeGroupBtn = [...handle.modal.querySelectorAll('[data-fav-picker-group]')].find((b) => b.classList.contains('is-active'));
            assert.ok(activeGroupBtn?.textContent.includes('精选文风'));
            handle.modal.querySelector('[data-fav-picker-done]').click();
            assert.equal(handle.modal.querySelector('[data-stitch-fav-picker]'), null);

            // Verify detectDuplicateWorldbooks sorts similarPairs strictly descending by displayed similarity then sharedCount
            const fpSmall = buildWorldbookFingerprint('子集书', {
                entries: {
                    1: { uid: 1, comment: 'A', content: 'same-body-1' },
                    2: { uid: 2, comment: 'B', content: 'same-body-2' },
                },
            });
            const fpBig = buildWorldbookFingerprint('全集书', {
                entries: {
                    1: { uid: 1, comment: 'A', content: 'same-body-1' },
                    2: { uid: 2, comment: 'B', content: 'same-body-2' },
                    3: { uid: 3, comment: 'C', content: 'extra-body-3' },
                    4: { uid: 4, comment: 'D', content: 'extra-body-4' },
                },
            });
            const fpSimA = buildWorldbookFingerprint('相似甲', {
                entries: {
                    1: { uid: 1, comment: 'X', content: 'sim-body-1' },
                    2: { uid: 2, comment: 'Y', content: 'sim-body-2' },
                    3: { uid: 3, comment: 'Z', content: 'sim-body-3' },
                    4: { uid: 4, comment: 'W', content: 'only-a' },
                },
            });
            const fpSimB = buildWorldbookFingerprint('相似乙', {
                entries: {
                    1: { uid: 1, comment: 'X', content: 'sim-body-1' },
                    2: { uid: 2, comment: 'Y', content: 'sim-body-2' },
                    3: { uid: 3, comment: 'Z', content: 'sim-body-3' },
                    5: { uid: 5, comment: 'V', content: 'only-b' },
                },
            });
            const sortedDedup = detectDuplicateWorldbooks([fpSmall, fpBig, fpSimA, fpSimB], { similarityThreshold: 0.5 });
            assert.ok(sortedDedup.similarPairs.length >= 2);
            assert.ok(sortedDedup.similarPairs[0].similarity >= sortedDedup.similarPairs[1].similarity, 'similarPairs must be sorted descending by similarity');
            assert.equal(sortedDedup.similarPairs[0].similarity, 1, '100% containment pair ranks first');

            handle.close();
        } finally {
            dom.restore?.();
        }
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('preset group reorder, entry reorder, cross-group move, and atomic undo persist natively', async () => {
    const prevFetch = globalThis.fetch;
    const prevST = globalThis.SillyTavern;
    const store = {
        调序测试预设: {
            prompts: [
                { identifier: 'p1', name: '条目一', content: 'A', enabled: true, role: 'system' },
                { identifier: 'p2', name: '条目二', content: 'B', enabled: true, role: 'system' },
                { identifier: 'p3', name: '条目三', content: 'C', enabled: true, role: 'system' },
            ],
            prompt_order: [
                {
                    character_id: 100001,
                    order: [
                        { identifier: 'p1', enabled: true },
                        { identifier: 'p2', enabled: true },
                        { identifier: 'p3', enabled: true },
                    ],
                },
            ],
            extensions: {
                custom_ns: {
                    presetPromptGroups: {
                        groups: [
                            { id: 'g1', name: '分组甲', enabled: true },
                            { id: 'g2', name: '分组乙', enabled: true },
                        ],
                        prompts: { p1: 'g1', p2: 'g1', p3: 'g2' },
                    },
                },
            },
        },
    };
    globalThis.SillyTavern = { getContext: () => ({ saveSettingsDebounced: () => {} }) };
    globalThis.fetch = async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : {};
        if (String(url).includes('/api/presets/get')) {
            return { ok: true, json: async () => structuredClone(store[body.name] || {}) };
        }
        if (String(url).includes('/api/presets/save')) {
            store[body.name] = structuredClone(body.preset);
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({}) };
    };
    try {
        const hp = await import('../src/host-preset.js');
        // 1. Reorder preset groups [g1, g2] -> [g2, g1]
        const grpRes = await hp.reorderPresetPromptGroupsDirect('调序测试预设', ['g2', 'g1']);
        assert.equal(grpRes.ok, true);
        assert.deepEqual(
            store.调序测试预设.extensions.custom_ns.presetPromptGroups.groups.map((g) => g.id),
            ['g2', 'g1'],
        );

        // 2. Reorder entry p3 before p1 and move p3 into g1
        const entRes = await hp.reorderPresetEntryDirect('调序测试预设', 'p3', { targetUid: 'p1', targetGroupId: 'g1' });
        assert.equal(entRes.ok, true);
        assert.deepEqual(
            store.调序测试预设.prompt_order[0].order.map((x) => x.identifier),
            ['p3', 'p1', 'p2'],
        );
        assert.equal(store.调序测试预设.extensions.custom_ns.presetPromptGroups.prompts.p3, 'g1');

        // 3. Atomic undo restores exact pre-reorder state
        const undoRes = await hp.undoStitchDirect(entRes.undoRecord);
        assert.equal(undoRes.ok, true);
        assert.deepEqual(
            store.调序测试预设.prompt_order[0].order.map((x) => x.identifier),
            ['p1', 'p2', 'p3'],
        );
        assert.equal(store.调序测试预设.extensions.custom_ns.presetPromptGroups.prompts.p3, 'g2');
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('stitch rule settings normalization, worldbook/preset entry deletion with atomic undo, and desktop/focus CSS guardrails', async () => {
    const { normalizeSettings } = await import('../src/core.js');
    const def = normalizeSettings({});
    assert.equal(def.stitchSkipIdentical, false);
    assert.equal(def.stitchConflictMode, 'copy');
    const custom = normalizeSettings({ stitchSkipIdentical: true, stitchConflictMode: 'overwrite' });
    assert.equal(custom.stitchSkipIdentical, true);
    assert.equal(custom.stitchConflictMode, 'overwrite');
    assert.equal(normalizeSettings({ stitchConflictMode: 'invalid' }).stitchConflictMode, 'copy');

    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const wbStore = {
        删条测试书: {
            entries: {
                0: { uid: 0, comment: '条目A', content: '正文A', disable: false },
                1: { uid: 1, comment: '条目B', content: '正文B', disable: false },
            },
        },
    };
    const presetStore = {
        删条测试预设: {
            prompts: [
                { identifier: 'p1', name: '第一条', content: 'A', role: 'system' },
                { identifier: 'p2', name: '第二条', content: 'B', role: 'system' },
            ],
            prompt_order: [{ character_id: 100001, order: [{ identifier: 'p1', enabled: true }, { identifier: 'p2', enabled: true }] }],
        },
    };
    globalThis.SillyTavern = { getContext: () => ({ saveSettingsDebounced: () => {} }) };
    globalThis.fetch = async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : {};
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => structuredClone(wbStore[body.name] || { entries: {} }) };
        }
        if (String(url).includes('/api/worldinfo/edit')) {
            wbStore[body.name] = structuredClone(body.data);
            return { ok: true, json: async () => ({ ok: true }) };
        }
        if (String(url).includes('/api/presets/get')) {
            return { ok: true, json: async () => structuredClone(presetStore[body.name] || {}) };
        }
        if (String(url).includes('/api/presets/save')) {
            presetStore[body.name] = structuredClone(body.preset);
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({}) };
    };
    try {
        const hp = await import('../src/host-preset.js');
        const wbDel = await hp.deleteWorldbookEntriesDirect('删条测试书', ['0']);
        assert.equal(wbDel.ok, true);
        assert.equal(wbDel.deletedCount, 1);
        assert.deepEqual(Object.keys(wbStore.删条测试书.entries), ['1']);
        const wbUndo = await hp.undoStitchDirect(wbDel.undoRecord);
        assert.equal(wbUndo.ok, true);
        assert.deepEqual(Object.keys(wbStore.删条测试书.entries).sort(), ['0', '1']);

        const preDel = await hp.deletePresetEntriesDirect('删条测试预设', ['p1']);
        assert.equal(preDel.ok, true);
        assert.equal(preDel.deletedCount, 1);
        assert.deepEqual(presetStore.删条测试预设.prompts.map((p) => p.identifier), ['p2']);
        const preUndo = await hp.undoStitchDirect(preDel.undoRecord);
        assert.equal(preUndo.ok, true);
        assert.deepEqual(presetStore.删条测试预设.prompts.map((p) => p.identifier), ['p1', 'p2']);

        const { readFileSync } = await import('node:fs');
        const stitchCss = readFileSync(new URL('../styles/90-stitch-dedup.css', import.meta.url), 'utf8');
        assert.doesNotMatch(stitchCss, /\.wbo-stitch-fs-overlay\s*\{/, 'focus editor must not build a full-screen intercepting overlay');
        assert.match(stitchCss, /@media\s*\(min-width:\s*768px\)/, 'desktop comfortable typography media query present');
        assert.match(stitchCss, /\.wbo-stitch-win-chrome\s*\{/, 'dedicated top window chrome bar present');
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('Phase 6 regression: migration order preservation, cross-type counterpart migration/group copy, and empty-payload rejection', async () => {
    const {
        planEntryMigrationIntoTarget,
        planPresetPromptMigrationIntoTarget,
    } = await import('../src/core/stitch.js');
    const hp = await import('../src/host-preset.js');

    // 1. Consecutive unmatched migrated entries sharing an anchor preserve original order (not reversed)
    const targetPreset = {
        prompts: [{ identifier: 'a0', name: '锚点', content: 'anchor', role: 'system' }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'a0', enabled: true }] }],
    };
    const presetPlan = planPresetPromptMigrationIntoTarget(
        [
            { uid: 's1', title: '顺序一', content: 'one', enabled: true, constant: true },
            { uid: 's2', title: '顺序二', content: 'two', enabled: false, constant: true },
        ],
        targetPreset,
        [
            { sourceUid: 's1', anchorTargetUid: 'a0' },
            { sourceUid: 's2', anchorTargetUid: 'a0' },
        ],
    );
    assert.deepEqual(
        presetPlan.nextPresetData.prompt_order[0].order.map((o) => [o.identifier, o.enabled]),
        [['a0', true], [presetPlan.inserted[0].targetUid, true], [presetPlan.inserted[1].targetUid, false]],
    );

    const wbPlan = planEntryMigrationIntoTarget(
        [
            { uid: 'x1', title: '第一条', content: 'c1', comment: '第一条' },
            { uid: 'x2', title: '第二条', content: 'c2', comment: '第二条' },
        ],
        { 0: { uid: 0, comment: '锚点', content: 'base', order: 10, displayIndex: 0 } },
        [
            { sourceUid: 'x1', anchorTargetUid: '0' },
            { sourceUid: 'x2', anchorTargetUid: '0' },
        ],
    );
    const sortedWb = Object.values(wbPlan.nextEntriesObj).sort((a, b) => a.displayIndex - b.displayIndex);
    assert.deepEqual(sortedWb.map((e) => e.comment), ['锚点', '第一条', '第二条']);

    // 2. Cross-type migrateEntriesToCounterpartDirect (WB -> Preset & Preset -> WB), copyEntryGroupToTargetDirect, and empty payload guard
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevExtSettings = globalThis.extension_settings;
    const wbStore = {
        源书: {
            entries: {
                0: { uid: 0, comment: '世界设定A', content: '内容A', disable: false, constant: true, depth: 3, order: 50 },
                1: { uid: 1, comment: '世界设定B', content: '内容B', disable: true, constant: false, key: ['k1'], depth: 4, order: 60 },
            },
        },
        空读取书: {},
    };
    const presetStore = {
        目标预设: {
            prompts: [{ identifier: 'base', name: '基底', content: 'base', role: 'system' }],
            prompt_order: [{ character_id: 100001, order: [{ identifier: 'base', enabled: true }] }],
            extensions: {},
        },
        空读取预设: {},
    };
    const sharedExtSettings = {
        worldbook_organizer: { entryGroupsEnabled: true },
        worldbook_entry_groups: {
            books: {
                源书: {
                    groups: [{ id: 'g1', name: '核心分组' }],
                    assignments: { 0: 'g1' },
                },
            },
        },
    };
    globalThis.extension_settings = sharedExtSettings;
    globalThis.SillyTavern = {
        getContext: () => ({
            saveSettingsDebounced: () => {},
            extensionSettings: sharedExtSettings,
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : {};
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => structuredClone(wbStore[body.name] || {}) };
        }
        if (String(url).includes('/api/worldinfo/edit')) {
            wbStore[body.name] = structuredClone(body.data);
            return { ok: true, json: async () => ({ ok: true }) };
        }
        if (String(url).includes('/api/presets/get')) {
            return { ok: true, json: async () => structuredClone(presetStore[body.name] || {}) };
        }
        if (String(url).includes('/api/presets/save')) {
            presetStore[body.name] = structuredClone(body.preset);
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    try {
        const crossRes = await hp.migrateEntriesToCounterpartDirect({
            sourceKind: 'worldbook',
            sourceName: '源书',
            targetKind: 'preset',
            targetName: '目标预设',
            pairs: [{ sourceUid: '1', targetUid: null, anchorTargetUid: 'base' }],
        });
        assert.equal(crossRes.ok, true);
        assert.equal(crossRes.summary?.insertedCount, 1);
        const migratedPrompt = presetStore.目标预设.prompts.find((p) => p.name === '世界设定B');
        assert.ok(migratedPrompt, 'WB->Preset migration must unwrap prompt object cleanly');
        assert.equal(migratedPrompt.content, '内容B');
        const orderRow = presetStore.目标预设.prompt_order[0].order.find((o) => o.identifier === migratedPrompt.identifier);
        assert.equal(orderRow?.enabled, false, 'disabled WB entry must remain disabled in preset prompt_order');

        const grpCopyRes = await hp.copyEntryGroupToTargetDirect({
            sourceKind: 'worldbook',
            sourceName: '源书',
            groupId: 'g1',
            targetKind: 'preset',
            targetName: '目标预设',
        });
        assert.equal(grpCopyRes.ok, true);
        assert.ok(presetStore.目标预设.prompts.some((p) => p.name === '世界设定A' && p.content === '内容A'));

        // Empty read response must be rejected cleanly without overwriting
        const emptyWbWrite = await hp.deleteWorldbookEntriesDirect('空读取书', ['0']);
        assert.equal(emptyWbWrite.ok, false);
        assert.deepEqual(wbStore.空读取书, {});

        const emptyPresetWrite = await hp.deletePresetEntriesDirect('空读取预设', ['p1']);
        assert.equal(emptyPresetWrite.ok, false);
        assert.deepEqual(presetStore.空读取预设, {});
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        globalThis.extension_settings = prevExtSettings;
    }
});

test('Phase 6 regression: panel-dedup protects character-bound books and panel-stitch blocks virtual JSON writes', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 440, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['已绑定书A', '已绑定书B'],
            characters: [{ name: '测试角色', data: { extensions: { world: '已绑定书A' } } }],
            saveSettingsDebounced: () => {},
            extensionSettings: { worldbook_organizer: {} },
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : {};
        if (String(url).includes('/api/worldinfo/get')) {
            return {
                ok: true,
                json: async () => ({ entries: { 0: { uid: 0, comment: '相同规则', content: '完全相同的内容' } } }),
            };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    try {
        const { openWorldbookDedupModal } = await import('../src/panel-dedup.js');
        const dedup = openWorldbookDedupModal({ stack: true });
        const skipBoundChk = dedup.modal.querySelector('[data-dedup-skip-bound]');
        assert.ok(skipBoundChk);
        skipBoundChk.checked = true;
        skipBoundChk.dispatchEvent(new Event('change', { bubbles: true }));
        const startBtn = dedup.modal.querySelector('[data-dedup-start]');
        await startBtn.click();
        await new Promise((r) => setTimeout(r, 40));
        // Character-bound books are recognized cleanly via buildCharacterBindingIndex({...});
        // when "跳过正在使用的书" is active, bound books must not be selected for deletion
        assert.equal(dedup.modal.querySelectorAll('[data-dedup-del-check]:checked').length, 0);
        dedup.close();

        // panel-stitch virtual side write protection
        const { readFileSync } = await import('node:fs');
        const panelStitchSrc = readFileSync(new URL('../src/panel-stitch.js', import.meta.url), 'utf8');
        assert.match(panelStitchSrc, /import\s*\{[^}]*validateImportedBookJson[^}]*\}\s*from\s*'\.\/host-preset\.js'/);
        assert.match(panelStitchSrc, /function guardVirtualWrite\(/);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('stitch modal and portal popovers follow settings palette/mode and update live via syncAllOpenModalsTheme', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 820 });
    const pw = await import('../src/panel-window.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ entries: {} }) });
    const themeSettings = { themePalette: 'warm', themeMode: 'light' };
    pw.bindPanelCallbacks({
        getState: () => ({ settings: themeSettings }),
        onMutation: () => {},
        onRescan: async () => {},
    });
    let stitchHandle = null;
    try {
        stitchHandle = openWorldbookStitchModal({ stack: true });
        assert.equal(stitchHandle.modal.getAttribute('data-wbo-palette'), 'warm');
        assert.ok(stitchHandle.modal.classList.contains('wbo-theme-light'));
        assert.equal(stitchHandle.modal.classList.contains('wbo-theme-dark'), false);

        const createBtn = stitchHandle.modal.querySelector('[data-create-menu-toggle="left"]');
        assert.ok(createBtn, '+ 新建 menu trigger exists');
        createBtn.click();
        const portalMenu = dom.doc.querySelector('[data-create-menu="left"]');
        assert.ok(portalMenu, 'body-mounted create menu rendered');
        assert.ok(portalMenu.classList.contains('wbo-theme-scope'));
        assert.equal(portalMenu.getAttribute('data-wbo-palette'), 'warm');
        assert.ok(portalMenu.classList.contains('wbo-theme-light'));

        // Live-switch Settings to host dark and verify both modal and portal update synchronously
        themeSettings.themePalette = 'host';
        themeSettings.themeMode = 'dark';
        pw.syncAllOpenModalsTheme();

        assert.equal(stitchHandle.modal.getAttribute('data-wbo-palette'), 'host');
        assert.ok(stitchHandle.modal.classList.contains('wbo-theme-dark'));
        assert.equal(stitchHandle.modal.classList.contains('wbo-theme-light'), false);
        assert.equal(portalMenu.getAttribute('data-wbo-palette'), 'host');
        assert.ok(portalMenu.classList.contains('wbo-theme-dark'));
        assert.equal(portalMenu.classList.contains('wbo-theme-light'), false);
    } finally {
        if (stitchHandle) stitchHandle.close();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Phase 6 regression: disabled entry syntax jump/fullscreen, compare filter nav, manager quick-jumps, fav filter & v2.35.385 CSS guardrails', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const { normalizeSettings, exportConfigData, importConfigData } = await import('../src/core.js');
    const { readFileSync } = await import('node:fs');

    // 1. stitchCompareDefaultFilter normalization and export/import round-trip
    assert.equal(normalizeSettings({}).stitchCompareDefaultFilter, 'skip-identical');
    assert.equal(normalizeSettings({ stitchCompareDefaultFilter: 'modified' }).stitchCompareDefaultFilter, 'modified');
    assert.equal(normalizeSettings({ stitchCompareDefaultFilter: 'all' }).stitchCompareDefaultFilter, 'all');
    assert.equal(normalizeSettings({ stitchCompareDefaultFilter: 'bogus' }).stitchCompareDefaultFilter, 'skip-identical');
    const exported = exportConfigData(normalizeSettings({ stitchCompareDefaultFilter: 'modified' }));
    assert.equal(exported.data.stitchCompareDefaultFilter, 'modified');
    const dst = normalizeSettings(null);
    importConfigData(dst, JSON.stringify(exported));
    assert.equal(dst.stitchCompareDefaultFilter, 'modified');

    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 820 });
    const pw = await import('../src/panel-window.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const { openEntryCompareDiffModal } = await import('../src/panel-stitch-diff.js');
    const prevCallbacks = pw._callbacks;
    const prevFetch = globalThis.fetch;
    const prevST = globalThis.SillyTavern;

    const wbStore = {
        语法关闭书: {
            entries: {
                1: {
                    uid: 1,
                    comment: '已关闭异常条',
                    key: ['测试'],
                    content: '<rule>\n{{getvar::unclosed\n正文内容',
                    disable: true,
                },
            },
        },
    };
    const testSettings = normalizeSettings({
        favoriteEntryGroups: [
            { id: 'fav_a', name: '文风模板' },
            { id: 'fav_b', name: '防抢话规则' },
        ],
    });
    pw.bindPanelCallbacks({
        getState: () => ({ settings: testSettings, worldNames: ['语法关闭书'] }),
        onMutation: () => {},
        onRescan: async () => {},
    });
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['语法关闭书'],
            world_names: ['语法关闭书'],
            extensionSettings: { worldbook_organizer: testSettings },
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        if (u.includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => structuredClone(wbStore[body.name] || { entries: {} }) };
        }
        if (u.includes('/api/worldinfo/edit')) {
            wbStore[body.name] = structuredClone(body.data);
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };

    let stitchHandle = null;
    let diffHandle = null;
    try {
        // 2. Disabled entry toolbar syntax popover -> jumpToSyntaxIssue -> inline warning banner -> 放大编辑 (zero ReferenceError)
        stitchHandle = openWorldbookStitchModal({ stack: true, leftBook: '语法关闭书', leftKind: 'worldbook' });
        await new Promise((r) => setTimeout(r, 40));

        // Row should NOT render legacy per-row warning or per-row 迁移 button; toolbar renders 语法检查 button
        assert.equal(stitchHandle.modal.querySelector('[data-jump-issue]'), null, 'row-level ⚠️ warning icon removed');
        assert.equal(stitchHandle.modal.querySelector('[data-migrate-row]'), null, 'row-level 迁移 button removed');
        assert.equal(stitchHandle.modal.querySelector('.wbo-stitch-strip-sep'), null, 'isolated strip separator removed');

        const syntaxBtn = stitchHandle.modal.querySelector('[data-pane-syntax-slot="left"] [data-syntax-panel-toggle="left"]');
        assert.equal(stitchHandle.modal.querySelector('[data-toggle-migrate]'), null, 'migration uses the selection footer');
        assert.ok(syntaxBtn, 'toolbar shows aggregated syntax warning button');
        assert.ok(syntaxBtn.classList.contains('is-muted-only'), 'disabled-only warning uses muted style');
        syntaxBtn.click();

        const pop = dom.doc.querySelector('[data-syntax-popover="left"]');
        assert.ok(pop, 'clicking toolbar syntax button opens popover');
        assert.ok(Number.parseInt(pop.style.maxHeight, 10) >= 140 && Number.parseInt(pop.style.maxHeight, 10) <= 420, 'syntax popover clamps maxHeight inside viewport');
        assert.ok(Number.parseInt(pop.style.top, 10) >= 8, 'syntax popover top stays inside viewport');
        assert.ok(pop.textContent.includes('已关闭条目（1）'));
        const jumpBtn = pop.querySelector('[data-syntax-pop-jump="left"][data-uid="1"]');
        assert.ok(jumpBtn);
        jumpBtn.click();

        const inlineBanner = stitchHandle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="1"] .wbo-stitch-ie-warn-banner');
        assert.ok(inlineBanner, 'clicking syntax issue opens disabled inline editor with readable warning banner');
        const fsBtn = stitchHandle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="1"] [data-ie-fullscreen="left"]');
        assert.ok(fsBtn, 'disabled entry inline editor exposes 放大编辑');
        fsBtn.click();

        const fsModal = dom.doc.querySelector('.wbo-stitch-fs-modal');
        assert.ok(fsModal, '放大编辑 on disabled entry opens fullscreen editor without ReferenceError');
        const fsTa = fsModal.querySelector('[data-fse-textarea]');
        assert.ok(fsTa);
        fsTa.value = '修复后的正文';
        fsModal.querySelector('.wbo-modal-close').click();
        assert.equal(dom.doc.querySelector('.wbo-stitch-fs-modal'), null);
        assert.equal(
            stitchHandle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="1"] [data-ie-field="content"]')?.value,
            '修复后的正文',
        );

        // 3. 归入分组 picker: unified title & live group filter
        const starBtn = stitchHandle.modal.querySelector('[data-stitch-row="left"][data-entry-uid="1"] [data-entry-star="left"]');
        assert.ok(starBtn);
        starBtn.click();
        const favPicker = stitchHandle.modal.querySelector('[data-stitch-fav-picker]');
        assert.ok(favPicker);
        assert.match(favPicker.querySelector('.wbo-stitch-fav-picker-title')?.textContent || '', /归入分组/);
        const favFilterInput = favPicker.querySelector('[data-fav-picker-new-input]');
        assert.ok(favFilterInput);
        favFilterInput.value = '文风';
        favFilterInput.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        const visibleGroups = [...favPicker.querySelectorAll('[data-fav-picker-group]')].filter((b) => !b.hidden);
        assert.ok(visibleGroups.some((b) => b.textContent.includes('文风模板')));
        assert.ok(!visibleGroups.some((b) => b.textContent.includes('防抢话规则')));
        stitchHandle.modal.querySelector('[data-fav-picker-done]')?.click();
        stitchHandle.close();
        stitchHandle = null;

        // 4. Compare/Diff filter-bound prev/next navigation and filter-aware counter
        const samePair = {
            stitchStatus: 'same',
            title: '相同条',
            left: { uid: 's1', title: '相同条', content: 'same', keys: [], disabled: false },
            right: { uid: 's2', title: '相同条', content: 'same', keys: [], disabled: false },
        };
        const modPair = {
            stitchStatus: 'modified',
            title: '差异条',
            left: { uid: 'm1', title: '差异条', content: 'left-v1', keys: [], disabled: false },
            right: { uid: 'm2', title: '差异条', content: 'right-v2', keys: [], disabled: false },
        };
        const modPair2 = {
            stitchStatus: 'modified',
            title: '差异条二',
            left: { uid: 'm1b', title: '差异条二', content: 'left-v2', keys: [], disabled: false },
            right: { uid: 'm2b', title: '差异条二', content: 'right-v2b', keys: [], disabled: false },
        };
        const onlyPair = {
            stitchStatus: 'only',
            side: 'left',
            title: '仅左侧条',
            left: { uid: 'o1', title: '仅左侧条', content: 'only-left', keys: [], disabled: false },
            right: null,
        };
        diffHandle = openEntryCompareDiffModal({
            pairs: [samePair, modPair, onlyPair, modPair2],
            leftLabel: '很长的世界书名称甲_用来验证宽窗显示完整书名（1）',
            leftName: '很长的世界书名称甲_用来验证中间省略显示效果超过二十八字',
            rightName: '测试书乙',
            defaultFilter: 'modified',
        });
        assert.equal(diffHandle.modal.querySelector('[data-diff-col="left"] .wbo-diffview-col-title')?.textContent,
            '很长的世界书名称甲_用来验证宽窗显示完整书名（1）');
        assert.equal(diffHandle.modal.querySelector('.wbo-diffview-counter')?.textContent.trim(), '有差异 1/2');
        // Clicking next under modified filter jumps directly from modPair to modPair2, skipping onlyPair
        diffHandle.modal.querySelector('[data-diff-next]')?.click();
        assert.equal(diffHandle.modal.querySelector('.wbo-diffview-counter')?.textContent.trim(), '有差异 2/2');
        assert.match(diffHandle.modal.querySelector('.wbo-diffview-title-text')?.textContent || '', /差异条二/);
        // Open jump popover, confirm modified filter pill is active, then switch to only-left
        diffHandle.modal.querySelector('[data-diff-jump-toggle]')?.click();
        assert.ok(diffHandle.modal.querySelector('[data-diff-jump-filter="modified"]')?.classList.contains('is-active'));
        diffHandle.modal.querySelector('[data-diff-jump-filter="only-left"]')?.click();
        assert.equal(diffHandle.modal.querySelector('.wbo-diffview-counter')?.textContent.trim(), '仅左侧 1/1');
        diffHandle.close();
        diffHandle = null;

        // 5. Source & CSS guardrails from specs 4 & 5
        const managerSrc = ['panel-manager', 'panel-manager-list', 'panel-manager-dialogs', 'panel-manager-actions']
            .map(name => readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8')).join('\n');
        const accordionSrc = readFileSync(new URL('../src/entry-accordion.js', import.meta.url), 'utf8');
        const baseCss = readFileSync(new URL('../styles/10-base-window.css', import.meta.url), 'utf8');
        const stitchCss = readFileSync(new URL('../styles/90-stitch-dedup.css', import.meta.url), 'utf8');

        assert.doesNotMatch(managerSrc, /data-wbo-minimize-btn/);
        assert.match(managerSrc, /wbo-mgr-header-divider/);
        assert.match(managerSrc, /data-more-act="compare-in-stitch"|compare-in-stitch/);
        assert.match(managerSrc, /wbo-batch-compare-pair-btn/);
        assert.match(accordionSrc, /data-acc-stitch/);
        assert.match(baseCss, /\.wbo-modal\[data-wbo-palette="host"\]\.wbo-theme-light\s+\.wbo-modal-header/);
        assert.match(stitchCss, /100dvh/);
        assert.equal(stitchCss.includes('#E59838'), false, 'modified state must use theme CSS tokens, not hardcoded #E59838');
        assert.match(stitchCss, /\.wbo-stitch-row-diff-btn\.is-status-same\s*\{[^}]*background:\s*transparent\s*!important;/);
        assert.match(stitchCss, /\.wbo-stitch-row-diff-btn\.is-status-modified\s*\{[^}]*var\(--wbo-st-amber-pill-bg[^}]*var\(--wbo-st-amber-fg\)/);
        assert.match(stitchCss, /\.wbo-stitch-row-diff-btn\.is-status-only\s*\{[^}]*var\(--wbo-st-teal-pill-bg[^}]*var\(--wbo-st-teal-fg/);
        assert.match(stitchCss, /\.wbo-stitch-entry-row\.is-off\s*\{[^}]*border-style:\s*solid;/);
        assert.match(stitchCss, /\.wbo-stitch-group-sec\.is-group-off\s*>\s*\.wbo-stitch-group-body/);
    } finally {
        if (stitchHandle) stitchHandle.close();
        if (diffHandle) diffHandle.close();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('R43: row status pills render right-aligned in dual compare, suppress in favorites/single-side, and mobile menu exposes 对比差异', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 768 });
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    const prevFetch = globalThis.fetch;
    const prevST = globalThis.SillyTavern;

    const wbStore = {
        源书A: {
            entries: {
                1: { uid: 1, comment: '相同条目', key: ['a'], content: '一致正文', disable: false },
                2: { uid: 2, comment: '差异条目', key: ['b'], content: '左版正文', disable: false },
                3: { uid: 3, comment: '仅左条目', key: ['c'], content: '独占正文', disable: true },
            },
        },
        对照B: {
            entries: {
                1: { uid: 1, comment: '相同条目', key: ['a'], content: '一致正文', disable: false },
                2: { uid: 2, comment: '差异条目', key: ['b'], content: '右版改动正文', disable: false },
            },
        },
    };
    const settings = normalizeSettings({});
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: ['源书A', '对照B'] }),
        onMutation: () => {},
        onRescan: async () => {},
    });
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['源书A', '对照B'],
            world_names: ['源书A', '对照B'],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        if (u.includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => structuredClone(wbStore[body.name] || { entries: {} }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    let handle = null;
    try {
        handle = openWorldbookStitchModal({ stack: true, leftBook: '源书A', rightBook: '对照B' });
        await new Promise((r) => setTimeout(r, 40));

        // Dual comparable targets: ultra-light right-aligned status pills replace the standalone ◫ icon
        const rowOf = (uid) => handle.modal.querySelector(`[data-stitch-row="left"][data-entry-uid="${uid}"]`);
        const sameBtn = rowOf(1).querySelector('.wbo-stitch-row-diff-btn');
        const modBtn = rowOf(2).querySelector('.wbo-stitch-row-diff-btn');
        const onlyBtn = rowOf(3).querySelector('.wbo-stitch-row-diff-btn');
        assert.equal(sameBtn?.textContent.trim(), '相同');
        assert.ok(sameBtn?.classList.contains('is-status-same'));
        assert.equal(modBtn?.textContent.trim(), '有差异');
        assert.ok(modBtn?.classList.contains('is-status-modified'));
        assert.equal(onlyBtn?.textContent.trim(), '仅本侧');
        assert.ok(onlyBtn?.classList.contains('is-status-only'));
        assert.equal(handle.modal.querySelectorAll('.wbo-stitch-row-act.is-compare').length, 0, 'standalone ◫ icon must be removed');
        for (const uid of [1, 2, 3]) {
            const controls = rowOf(uid).querySelector('.wbo-stitch-entry-controls');
            const diffBtn = controls?.querySelector('.wbo-stitch-row-diff-btn');
            assert.ok(controls && diffBtn && controls.children.at(-1) === diffBtn, `row ${uid} status pill sits last in controls`);
            assert.ok(rowOf(uid).querySelector('[data-row-copy]'), `row ${uid} exposes quick duplicate`);
            assert.ok(rowOf(uid).querySelector('[data-row-delete]'), `row ${uid} exposes quick delete`);
        }
        assert.equal(handle.modal.querySelectorAll('[data-stitch-row].is-status-modified, [data-stitch-row].is-status-only').length, 0, 'rows no longer use left border stripe classes');
        const chrome = handle.modal.querySelector('.wbo-stitch-win-chrome');
        assert.equal(chrome?.querySelector('.wbo-stitch-win-title'), null, 'meaningless static title removed from top chrome');
        assert.equal(chrome?.querySelector('[data-stitch-chrome-summary]'), null, 'redundant top summary removed from chrome');
        assert.ok(chrome?.querySelector('.wbo-stitch-chrome-left [data-toggle-multi-all]'), '多选 button lives exclusively on chrome left');
        assert.ok(chrome?.querySelector('.wbo-stitch-chrome-right [data-stitch-ai-open]'), 'AI assist button lives on chrome right');
        assert.ok(chrome?.querySelector('.wbo-stitch-chrome-right [data-stitch-tools-toggle]'), 'aggregated 工具 ▾ toggle lives on chrome right');
        assert.ok(chrome?.querySelector('.wbo-stitch-chrome-right [data-stitch-close]'), 'close button lives on chrome right');
        assert.equal(chrome?.querySelectorAll('.wbo-stitch-chrome-btn, [data-stitch-close]').length, 4, 'top chrome has exactly 4 top-level items');
        assert.equal(chrome?.querySelector('[data-replace-toggle]'), null, 'batch replace folded into 工具 menu');
        assert.equal(chrome?.querySelector('[data-stitch-audit-open]'), null, 'audit trigger folded into 工具 menu');
        assert.equal(chrome?.querySelector('[data-stitch-projects-open]'), null, 'projects trigger folded into 工具 menu');
        assert.equal(chrome?.querySelector('[data-stitch-dup-policy]'), null, 'standalone dup policy chip replaced by 工具 menu');

        // Clicking 工具 ▾ mounts the body-portal menu containing 批量替换, 体检, 项目, and 遇重时 segmented choices
        handle.modal.querySelector('[data-stitch-tools-toggle]').click();
        const toolsMenu = dom.doc.querySelector('[data-stitch-tools-menu]');
        assert.ok(toolsMenu && toolsMenu.parentElement === dom.doc.body, '工具 menu mounts directly on document.body');
        assert.ok(toolsMenu.querySelector('[data-replace-toggle]'), '批量替换 lives inside 工具 menu');
        assert.ok(toolsMenu.querySelector('[data-stitch-audit-open]'), '体检 lives inside 工具 menu');
        assert.ok(toolsMenu.querySelector('[data-stitch-projects-open]'), '项目 lives inside 工具 menu');
        const toolsItems = [...toolsMenu.querySelectorAll('.wbo-stitch-tools-item')];
        assert.equal(toolsItems.length, 3, '工具 menu exposes exactly three compact items');
        assert.ok(toolsItems.every((item) => item.querySelector('.wbo-stitch-tools-item-icon svg')), 'every tool item has a left linear icon');
        assert.ok(toolsItems.every((item) => item.querySelector('.wbo-stitch-tools-item-right > svg')), 'every tool item ends with a faint chevron');
        assert.ok(toolsMenu.querySelector('.wbo-stitch-tools-policy > .wbo-stitch-tools-policy-desc[data-dup-policy-desc]'), 'duplicate-policy description sits below its heading');
        assert.equal(toolsMenu.querySelector('.wbo-stitch-tools-policy-head [data-dup-policy-desc]'), null, 'policy heading no longer squeezes the description beside the title');
        assert.equal(toolsMenu.querySelectorAll('[data-dup-choice]').length, 4, '遇重时 segmented switcher exposes 4 choices');
        handle.modal.querySelector('[data-stitch-tools-toggle]').click();
        assert.equal(dom.doc.querySelector('[data-stitch-tools-menu]'), null, 'clicking 工具 toggle again closes the menu');
        // R44 revised (user: the corner maximize key kept getting tapped by accident on phones).
        const liveChrome = handle.modal.querySelector('.wbo-stitch-win-chrome');
        assert.equal(liveChrome?.querySelector('[data-wbo-fullscreen-btn]'), null, 'chrome no longer hosts a maximize toggle');
        assert.equal(liveChrome?.querySelector('.wbo-stitch-win-max'), null, 'the old .wbo-stitch-win-max control is gone');
        const fsBtns = handle.modal.querySelectorAll('[data-wbo-fullscreen-btn]');
        assert.equal(fsBtns.length, 1, 'the window-control anchor stays in the hidden header (display:none)');
        assert.ok(!fsBtns[0].closest('.wbo-stitch-win-chrome'), 'and it must not be reachable from the visible chrome');

        // Switching right pane to 收藏库 suppresses status pills on left rows (zero pills, zero icons)
        handle.modal.querySelector('[data-kind-switch="right"][data-kind="favorites"]')?.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"] .wbo-stitch-row-diff-btn').length, 0, 'favorites counterpart suppresses status pills on worldbook rows');
        assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"] .wbo-stitch-row-act.is-compare').length, 0, 'no standalone compare icon falls back on favorites counterpart');

        // Also single-sided pane (no right target selected) suppresses status pills
        const { resetStitchSessionStore } = await import('../src/stitch-draft.js');
        handle.close();
        resetStitchSessionStore();
        handle = openWorldbookStitchModal({ stack: true, leftBook: '源书A' });
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 3);
        assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"] .wbo-stitch-row-diff-btn').length, 0, 'single-sided view suppresses status pills');
        assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"] .wbo-stitch-row-act.is-compare').length, 0, 'single-sided view renders zero compare icons');
    } finally {
        handle?.close();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('R43 mobile ··· row menu includes 对比差异 for paired entries (same/modified) and omits it for 仅本侧', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    const prevFetch = globalThis.fetch;
    const prevST = globalThis.SillyTavern;

    const wbStore = {
        源书A: {
            entries: {
                1: { uid: 1, comment: '相同条目', key: ['a'], content: '一致正文', disable: false },
                2: { uid: 2, comment: '差异条目', key: ['b'], content: '左版正文', disable: false },
                3: { uid: 3, comment: '仅左条目', key: ['c'], content: '独占正文', disable: false },
            },
        },
        对照B: {
            entries: {
                1: { uid: 1, comment: '相同条目', key: ['a'], content: '一致正文', disable: false },
                2: { uid: 2, comment: '差异条目', key: ['b'], content: '右版改动正文', disable: false },
            },
        },
    };
    const settings = normalizeSettings({});
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: ['源书A', '对照B'] }),
        onMutation: () => {},
        onRescan: async () => {},
    });
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['源书A', '对照B'],
            world_names: ['源书A', '对照B'],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        if (u.includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => structuredClone(wbStore[body.name] || { entries: {} }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    let handle = null;
    try {
        handle = openWorldbookStitchModal({ stack: true, leftBook: '源书A', rightBook: '对照B' });
        await new Promise((r) => setTimeout(r, 40));

        const openMenuForUid = (uid) => {
            const btn = handle.modal.querySelector(`[data-row-menu-toggle="left"][data-uid="${uid}"]`);
            assert.ok(btn, `mobile row ${uid} renders ··· menu trigger`);
            btn.click();
            return dom.doc.querySelector('[data-row-action-menu="left"]');
        };

        // 仅本侧 (uid 3): no counterpart -> menu must omit 对比差异, includes 复制到下栏
        const menuOnly = openMenuForUid('3');
        assert.ok(menuOnly, 'mobile ··· menu opens for only row');
        assert.equal(menuOnly.querySelector('[data-row-menu-send="left"]')?.textContent.trim(), '复制到下栏');
        assert.equal(menuOnly.querySelector('[data-row-menu-diff]'), null, '仅本侧 row omits 对比差异 menu item');
        // Toggle closed before opening next row
        handle.modal.querySelector('[data-row-menu-toggle="left"][data-uid="3"]').click();

        // 相同 (uid 1): has counterpart -> menu includes 复制到下栏 & 对比差异
        const menuSame = openMenuForUid('1');
        assert.equal(menuSame?.querySelector('[data-row-menu-send="left"]')?.textContent.trim(), '复制到下栏');
        assert.equal(menuSame?.querySelector('[data-row-menu-diff="left"]')?.textContent.trim(), '对比差异');
        handle.modal.querySelector('[data-row-menu-toggle="left"][data-uid="1"]').click();

        // 有差异 (uid 2): has counterpart -> clicking 对比差异 opens in-window diff view
        const menuMod = openMenuForUid('2');
        const diffMenuBtn = menuMod?.querySelector('[data-row-menu-diff="left"]');
        assert.equal(diffMenuBtn?.textContent.trim(), '对比差异');
        diffMenuBtn.click();
        for (let attempt = 0; attempt < 50 && !handle.modal.querySelector('[data-diffview-root]'); attempt++) {
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.ok(handle.modal.querySelector('[data-diffview-root]'), 'clicking 对比差异 in mobile ··· menu opens inline diff view');
    } finally {
        handle?.close();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('syntax analyzer ignores repeated open mentions inside closed blocks and backtick code spans while catching real unclosed tags', async () => {
    const { analyzeEntrySyntax } = await import('../src/core/syntax.js');
    assert.deepEqual(
        analyzeEntrySyntax('<rule>\n正文提到 <rule> 作为示例\n</rule>').issues,
        [],
    );
    assert.deepEqual(
        analyzeEntrySyntax('使用 `<foo>` 和\n```\n<bar>\n```\n示例').issues,
        [],
    );
    assert.deepEqual(
        analyzeEntrySyntax('<div><div>ok</div></div>').issues,
        [],
    );
    const innerUnclosed = analyzeEntrySyntax('<rule>\n<inner>\n</rule>').issues;
    assert.equal(innerUnclosed.length, 1);
    assert.match(innerUnclosed[0].message, /未闭合：<inner>/);

    const trailingUnclosed = analyzeEntrySyntax('<rule>ok</rule>\n<rule>').issues;
    assert.equal(trailingUnclosed.length, 1);
    assert.match(trailingUnclosed[0].message, /未闭合：<rule>/);

    const noCloseAtAll = analyzeEntrySyntax('<rule>第一处\n<rule>第二处').issues;
    assert.equal(noCloseAtAll.length, 1);
    assert.match(noCloseAtAll[0].message, /未闭合：<rule>/);
});

test('R37: duplicate conflict policy normalizes cleanly and inspectStitchConflicts detects same content & title', async () => {
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { inspectStitchConflicts, applyDraftStitchEntries } = await import('../src/stitch-draft.js');

    assert.equal(normalizeSettings({}).stitchDuplicatePolicy, 'ask');
    assert.equal(normalizeSettings({ stitchDuplicatePolicy: 'copy' }).stitchDuplicatePolicy, 'copy');
    assert.equal(normalizeSettings({ stitchDuplicatePolicy: 'overwrite' }).stitchDuplicatePolicy, 'overwrite');
    assert.equal(normalizeSettings({ stitchDuplicatePolicy: 'skip' }).stitchDuplicatePolicy, 'skip');
    assert.equal(normalizeSettings({ stitchDuplicatePolicy: 'weird' }).stitchDuplicatePolicy, 'ask');

    const srcPayload = {
        entries: {
            0: { uid: 0, comment: '相同规则', content: '保持人物一致。' },
            1: { uid: 1, comment: '改名但同文', content: '另一段重复内容。' },
            2: { uid: 2, comment: '全新规则', content: '全新不重复内容。' },
        },
    };
    const dstPayload = {
        entries: {
            10: { uid: 10, comment: '相同规则', content: '旧版本正文。' },
            11: { uid: 11, comment: '目标旧标题', content: '另一段重复内容。' },
        },
    };
    const info = inspectStitchConflicts({
        srcKind: 'worldbook',
        srcPayload,
        sourceUids: ['0', '1', '2'],
        dstKind: 'worldbook',
        dstPayload,
    });
    assert.equal(info.totalCount, 3);
    assert.equal(info.conflictCount, 2);
    assert.equal(info.nonConflictCount, 1);
    assert.equal(info.sameTitleCount, 1);
    assert.equal(info.exactContentCount, 1);

    // Copy creates numbered copy even when body matches
    const copied = applyDraftStitchEntries({
        srcKind: 'worldbook',
        srcPayload,
        sourceUids: ['0', '1'],
        dstKind: 'worldbook',
        dstPayload,
        skipIdentical: false,
        conflictMode: 'copy',
    });
    assert.equal(copied.ok, true);
    assert.equal(copied.summary.addedCount, 2);
    assert.ok(Object.values(copied.nextPayload.entries).some((e) => e.comment === '相同规则 (1)'));

    // Overwrite updates both same-title and unique exact-content match in place
    const overwritten = applyDraftStitchEntries({
        srcKind: 'worldbook',
        srcPayload,
        sourceUids: ['0', '1'],
        dstKind: 'worldbook',
        dstPayload,
        skipIdentical: false,
        conflictMode: 'overwrite',
    });
    assert.equal(overwritten.ok, true);
    assert.equal(overwritten.summary.overwrittenCount, 2);
    assert.equal(overwritten.nextPayload.entries['10'].content, '保持人物一致。');
    assert.equal(overwritten.nextPayload.entries['11'].comment, '改名但同文');
});

test('R27 & R48 2026-12-16: multi-select dual-state footer, 工具 ▾ audit/policy sync, and compact pane toolbox', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const { resetStitchSessionStore } = await import('../src/stitch-draft.js');
    const prevCallbacks = pw._callbacks;
    const prevFetch = globalThis.fetch;
    const prevST = globalThis.SillyTavern;

    resetStitchSessionStore();
    let hostWriteCount = 0;
    const wbStore = {
        左甲书: {
            entries: {
                1: { uid: 1, comment: '相同条目', key: ['a'], content: '一致正文', disable: false },
                2: { uid: 2, comment: '差异条目', key: ['b'], content: '左版正文 {{unclosed', disable: false },
                3: { uid: 3, comment: '仅左独有', key: ['c'], content: '独占正文', disable: true },
            },
        },
        右乙书: {
            entries: {
                1: { uid: 1, comment: '相同条目', key: ['a'], content: '一致正文', disable: false },
                2: { uid: 2, comment: '差异条目', key: ['b'], content: '右版改动正文', disable: false },
            },
        },
    };
    const settings = normalizeSettings({ mainPanelFont: 'system' });
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: ['左甲书', '右乙书'] }),
        onMutation: () => {},
        onRescan: async () => {},
    });
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['左甲书', '右乙书'],
            world_names: ['左甲书', '右乙书'],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        if (u.includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => structuredClone(wbStore[body.name] || { entries: {} }) };
        }
        if (u.includes('/api/worldinfo/edit')) hostWriteCount += 1;
        return { ok: true, json: async () => ({ ok: true }) };
    };

    let handle = null;
    try {
        handle = openWorldbookStitchModal({ stack: true, leftBook: '左甲书', rightBook: '右乙书' });
        await new Promise((r) => setTimeout(r, 40));

        // 1. 工具 button shows audit warning dot and opens body portal with 遇重时 segmented switch
        assert.ok(handle.modal.querySelector('[data-stitch-tools-toggle] .wbo-stitch-chrome-dot.is-audit'), 'audit warning dot mirrors onto outer 工具 button');
        handle.modal.querySelector('[data-stitch-tools-toggle]').click();
        const toolsMenu = dom.doc.querySelector('[data-stitch-tools-menu]');
        assert.ok(toolsMenu, '工具 popover opens');
        assert.equal(toolsMenu.dataset.wboMainPanelFont, 'system', 'body portal inherits mainPanelFont dataset');
        assert.match(toolsMenu.querySelector('[data-tools-audit-badge]')?.textContent || '', /异常\s*1/);
        toolsMenu.querySelector('[data-dup-choice="overwrite"]').click();
        assert.equal(toolsMenu.querySelector('[data-dup-choice="overwrite"]').getAttribute('aria-checked'), 'true');
        assert.match(toolsMenu.querySelector('[data-dup-policy-desc]')?.textContent || '', /覆盖/);
        handle.modal.querySelector('[data-stitch-tools-toggle]').click();
        assert.equal(dom.doc.querySelector('[data-stitch-tools-menu]'), null);

        // 2. Multi-select dual-state footer (0 selected vs >=1 selected vs select-all toggle vs batch copy)
        handle.modal.querySelector('[data-toggle-multi-all]').click();
        const emptyBar = handle.modal.querySelector('[data-pane-sel-bar="left"]');
        assert.ok(emptyBar?.classList.contains('is-empty-sel'));
        assert.equal(emptyBar.querySelector('[data-select-clear="left"]'), null, '0-selected footer hides 清空');
        assert.ok(emptyBar.querySelector('[data-select-all="left"]'));
        assert.ok(emptyBar.querySelector('[data-select-only="left"]'));
        assert.match(emptyBar.querySelector('.wbo-stitch-sel-hint')?.textContent || '', /勾选条目/);

        // Partial selection (1 of 3)
        const cb1 = handle.modal.querySelector('[data-entry-check="left"][value="1"]');
        cb1.checked = true;
        cb1.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        const hasBar = handle.modal.querySelector('[data-pane-sel-bar="left"]');
        assert.ok(hasBar?.classList.contains('is-has-sel'));
        assert.equal(hasBar.querySelector('[data-sel-count="left"]')?.textContent.trim(), '已选 1 条');
        assert.equal(hasBar.querySelector('[data-select-all="left"]')?.textContent.trim(), '全选');
        assert.ok(hasBar.querySelector('[data-select-clear="left"]'));
        assert.equal(hasBar.querySelector('[data-batch-copy-other="left"]')?.textContent.trim(), '复制到下栏');

        // 全选 -> selects all 3 & flips button text to 取消全选; second click unselects all
        hasBar.querySelector('[data-select-all="left"]').click();
        assert.equal(handle.modal.querySelector('[data-sel-count="left"]')?.textContent.trim(), '已选 3 条');
        assert.equal(handle.modal.querySelector('[data-select-all="left"]')?.textContent.trim(), '取消全选');
        assert.match(handle.modal.querySelector('[data-toggle-multi-all]')?.textContent || '', /已选 3 条/);
        handle.modal.querySelector('[data-select-all="left"]').click();
        assert.ok(handle.modal.querySelector('[data-pane-sel-bar="left"].is-empty-sel'), 'second 全选 click deselects back to 0');

        // 选仅本侧 -> batch copy to opposite pane draft (0 host writes)
        handle.modal.querySelector('[data-select-only="left"]').click();
        assert.equal(handle.modal.querySelector('[data-sel-count="left"]')?.textContent.trim(), '已选 1 条');
        handle.modal.querySelector('[data-batch-copy-other="left"]').click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(handle.modal.querySelectorAll('[data-stitch-row="right"]').length, 3, 'batch copy writes opposite pane draft');
        assert.equal(hostWriteCount, 0, 'batch copy must not write host');

        // Exit multi-select clean
        handle.modal.querySelector('[data-toggle-multi-all]').click();

        // 3. Compact pane toolbox button (sliders-horizontal + dot) & rebuilt popover
        const tbBtn = handle.modal.querySelector('[data-pane-toolbox-toggle="left"]');
        assert.ok((tbBtn?.querySelectorAll('svg line').length || 0) >= 6, 'toolbox icon uses sliders-horizontal <line> geometry');
        assert.equal(handle.modal.querySelector('[data-pane-toolbox-dot="left"]')?.hidden, false, 'warning keeps indicator dot visible');

        tbBtn.click();
        const tbMenu = dom.doc.querySelector('[data-pane-toolbox-menu="left"]');
        assert.ok(tbMenu, 'toolbox popover mounts on document.body');
        assert.equal(tbMenu.dataset.wboMainPanelFont, 'system');
        assert.equal(tbMenu.querySelector('.wbo-stitch-toolbox-title'), null, 'redundant 本栏工具 header removed');
        assert.ok(tbMenu.querySelector('[data-toolbox-search="left"]'));
        assert.ok(tbMenu.querySelector('[data-toolbox-create="left"]'));
        assert.equal(tbMenu.querySelectorAll('.wbo-stitch-toolbox-kind-seg [data-toolbox-kind]').length, 3);
        assert.ok(tbMenu.querySelector('.wbo-stitch-toolbox-filters .wbo-stitch-legend-dot.is-only'));
        assert.ok(tbMenu.querySelector('.wbo-stitch-toolbox-filters .wbo-stitch-legend-dot.is-modified'));
        assert.ok(tbMenu.querySelector('.wbo-stitch-toolbox-foot [data-toolbox-only-enabled]'));
        assert.ok(tbMenu.querySelector('.wbo-stitch-toolbox-foot [data-toolbox-syntax]'));

        // Live search inside toolbox filters rows immediately
        const tbSearch = tbMenu.querySelector('[data-toolbox-search="left"]');
        tbSearch.value = '仅左独有';
        tbSearch.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        tbSearch.dispatchEvent(new dom.MockEvent('keydown', { key: 'Enter', bubbles: true }));
        assert.equal(handle.modal.querySelectorAll('[data-stitch-row="left"]').length, 1);

        // Create button inside toolbox closes toolbox and opens create menu
        tbMenu.querySelector('[data-toolbox-create="left"]').click();
        assert.equal(dom.doc.querySelector('[data-pane-toolbox-menu]'), null);
        assert.ok(dom.doc.querySelector('[data-create-menu="left"]'), '+ 新建 inside toolbox opens create menu');

        // 4. Toolbox 只看已开 keeps fixed label + SVG check icon
        tbBtn.click();
        const tbMenu2 = dom.doc.querySelector('[data-pane-toolbox-menu="left"]');
        const tbOnly = tbMenu2?.querySelector('[data-toolbox-only-enabled]');
        assert.equal(tbOnly?.textContent.trim(), '只看已开');
        assert.equal(tbOnly?.querySelector('.wbo-stitch-only-box svg'), null);
        tbOnly.click();
        const activeOnly2 = handle.modal.querySelector('[data-only-enabled="left"]');
        assert.equal(activeOnly2?.textContent.trim(), '只看已开');
        assert.ok(activeOnly2?.querySelector('.wbo-stitch-only-box svg'));
        activeOnly2.click();
    } finally {
        handle?.close();
        resetStitchSessionStore();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('mobile UI polish: preset group ··· SVG order, AI create hides disable-orig, zero-IME-zoom 16px floor, SVG checkboxes & clean icons', async () => {
    const { readFileSync } = await import('node:fs');
    const baseCss = readFileSync(new URL('../styles/10-base-window.css', import.meta.url), 'utf8');
    const quickCss = readFileSync(new URL('../styles/80-quick-hub-picker.css', import.meta.url), 'utf8');
    const s2Css = readFileSync(new URL('../styles/30-dropdown-select2.css', import.meta.url), 'utf8');
    const replaceCss = readFileSync(new URL('../styles/81-character-replace.css', import.meta.url), 'utf8');
    const stitchCss = readFileSync(new URL('../styles/90-stitch-dedup.css', import.meta.url), 'utf8');
    const settingsJs = readFileSync(new URL('../src/panel-settings.js', import.meta.url), 'utf8');
    const diffJs = readFileSync(new URL('../src/panel-stitch-diff.js', import.meta.url), 'utf8');
    const panelStitchJs = readFileSync(new URL('../src/panel-stitch.js', import.meta.url), 'utf8');

    // Compact typography: mobile selects 12.5px, inputs/search 13px, textareas 13px (no 16px modal floor).
    assert.match(baseCss, /@media \(min-width:\s*768px\)\s*\{[\s\S]*?font-size:\s*12\.5px\s*!important;/);
    assert.match(baseCss, /@media \(max-width:\s*767px\),\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?select:where\(:not\(\.wbo-diffview-col-pick\):not\(\.wbo-acc-sort-select\)\)[\s\S]*?font-size:\s*12\.5px\s*!important;[\s\S]*?:is\(input\[type="search"\],\s*input\.wbo-search-input,\s*input#wbo-mgr-search-input,\s*input\.wbo-acc-search\)[\s\S]*?font-size:\s*13px\s*!important;[\s\S]*?input:where\([^)]*\)[\s\S]*?font-size:\s*13px\s*!important;[\s\S]*?textarea\s*\{[\s\S]*?font-size:\s*13px\s*!important;[\s\S]*?height:\s*32px\s*!important;/);
    assert.match(quickCss, /\.wbo-mp-popover \.wbo-search-input,\s*\.wbo-mp-popover input\s*\{\s*font-size:\s*13px\s*!important;/);
    assert.equal(/\.wbo-modal \.wbo-input:not\(\[type="search"\]\)[\s\S]{0,120}font-size:\s*16px\s*!important/.test(quickCss), false, 'generic modal inputs no longer get a 16px override');
    assert.match(s2Css, /\.wbo-pop-search\s*\{[^}]*font-size:\s*13px\s*!important;/);
    assert.match(replaceCss, /\.wbo-modal \.wbo-diffview-root\.is-mobile-editor-focus :is\(\.wbo-diffview-textarea,\s*\.wbo-diffview-backdrop\)\s*\{[^}]*font-size:\s*13\.5px\s*!important;/);
    assert.match(stitchCss, /\.wbo-modal \.wbo-diffview-root \.wbo-diffview-editor-stage :is\(\.wbo-diffview-textarea,\s*\.wbo-diffview-backdrop\)\s*\{[^}]*font-size:\s*13\.5px\s*!important;/);
    const replaceOptsHtml = panelStitchJs.slice(
        panelStitchJs.indexOf('<div class="wbo-stitch-replace-opts">'),
        panelStitchJs.indexOf('<div class="wbo-stitch-replace-preview"'),
    );
    assert.equal((replaceOptsHtml.match(/<input type="checkbox"/g) || []).length, 5, 'batch replace exposes five option checkboxes');
    assert.equal((replaceOptsHtml.match(/<input type="checkbox" class="wbo-stitch-checkbox"/g) || []).length, 5, 'all five replace option checkboxes use the visible themed checkbox class');
    assert.match(panelStitchJs, /<input type="checkbox" class="wbo-stitch-checkbox" data-replace-hit/);
    assert.match(stitchCss, /\.wbo-stitch-portal-popover \.wbo-stitch-checkbox:not\(\[hidden\]\):not\(:checked\)\s*\{[^}]*border:\s*1\.5px solid/);

    // Centered rounded SVG mask checkmarks + transparent/filter-none unchecked boxes
    const baseWithoutDbPreviewArrow = baseCss.replace(/\.wbo-db-preview\[open\] > summary::before \{[^}]*\}/g, '');
    assert.equal(/rotate\(4[25]deg\)/.test(baseWithoutDbPreviewArrow), false, 'base checkbox rotated border tick removed');
    assert.equal(/rotate\(4[25]deg\)/.test(stitchCss), false, 'stitch checkbox rotated border tick removed');
    assert.match(baseCss, /\.wbo-modal input\[type="checkbox"\][^{]*\{[^}]*background:\s*transparent\s*!important;[^}]*filter:\s*none\s*!important;/);
    assert.match(baseCss, /stroke-linecap='round' stroke-linejoin='round'/);
    assert.match(stitchCss, /stroke-linecap='round' stroke-linejoin='round'/);
    assert.match(stitchCss, /\.wbo-stitch-checkbox\s*\{[^}]*background:\s*transparent\s*!important;[^}]*filter:\s*none\s*!important;/);

    // Zero inline ✕ in panel-settings & zero ↩ emoji in panel-stitch-diff
    assert.equal(settingsJs.includes('>✕<'), false, 'panel-settings removes literal ✕');
    assert.match(settingsJs, /wboIcon\('x',\s*12\)/);
    assert.equal(diffJs.includes('↩'), false, 'panel-stitch-diff removes literal ↩ emoji');
    assert.match(diffJs, /wboIcon\('undo-2',\s*13\)/);

    assert.match(stitchCss, /\.wbo-stitch-list\s*\{[^}]*overflow-x:\s*hidden;[^}]*overscroll-behavior-x:\s*none;[^}]*touch-action:\s*pan-y;/s);
    assert.match(stitchCss, /\.wbo-stitch-group-more\s*\{[^}]*width:\s*24px\s*!important;[^}]*height:\s*24px\s*!important;/);
    assert.equal(/\.wbo-stitch-only-box::after/.test(stitchCss), false, 'rotating CSS border checkmark replaced with SVG');
    assert.match(stitchCss, /\.wbo-stitch-ie-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
    assert.match(stitchCss, /\.wbo-stai-cat-grid-7\s*>\s*\.wbo-stitch-chip-btn:last-child\s*\{\s*grid-column:\s*span 2;\s*\}/);
    assert.match(stitchCss, /\.wbo-stitch-ai-modal[^}]*>\s*\.wbo-resize-se::after\s*\{\s*display:\s*none\s*!important;/s);

    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { resetStitchSessionStore } = await import('../src/stitch-draft.js');
    const { __resetPresetCacheForTest } = await import('../src/host-preset.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    resetStitchSessionStore();
    __resetPresetCacheForTest();

    const preset = createEmptyPresetData();
    preset.prompts.push({ identifier: 'sys1', name: '系统规范', role: 'system', content: '正文内容' });
    preset.prompt_order = [{ character_id: 100001, order: [{ identifier: 'sys1', enabled: true }] }];
    preset.extensions = {
        presetPromptGroups: {
            version: 1,
            stitchLayout: true,
            groups: [{ id: 'g1', name: '很长很长的自定义分组名称测试边界裁切', enabled: true }],
            assignments: { sys1: 'g1' },
        },
    };
    const wb = { entries: { 0: { uid: 0, comment: '书内条目', key: ['词'], content: '内容', disable: false, order: 100, depth: 4, constant: true } } };
    const settings = normalizeSettings({ mainPanelFont: 'system' });

    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['测试世界书'],
            world_names: ['测试世界书'],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            oai_settings: {},
            chatCompletionSettings: {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        if (u.includes('/api/worldinfo/get')) return { ok: true, status: 200, json: async () => structuredClone(wb) };
        if (u.includes('/api/presets/get')) return { ok: true, status: 200, json: async () => structuredClone(body.name ? preset : {}) };
        if (u.includes('/api/settings/get')) {
            return { ok: true, status: 200, json: async () => ({ openai_setting_names: ['测试预设'], openai_settings: [JSON.stringify(preset)] }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: ['测试世界书'] }),
        onMutation: () => {},
        onRescan: async () => {},
    });

    let handle;
    try {
        handle = openWorldbookStitchModal({
            stack: true,
            leftBook: '测试预设',
            leftKind: 'preset',
            rightBook: '测试世界书',
        });
        await new Promise((r) => setTimeout(r, 80));

        // 1. Preset group header renders SVG ellipsis BEFORE switch
        const headBar = handle.modal.querySelector('[data-stitch-pane="left"] .wbo-stitch-group-head-bar');
        const headChildren = [...(headBar?.children || [])];
        const moreIdx = headChildren.findIndex((el) => el.classList.contains('wbo-stitch-group-more-wrap'));
        const switchIdx = headChildren.findIndex((el) => el.classList.contains('wbo-stitch-group-switch'));
        assert.ok(moreIdx >= 0 && switchIdx > moreIdx, 'more-menu trigger sits to the left of preset group switch');
        const moreBtn = headBar?.querySelector('.wbo-stitch-group-more');
        assert.ok(moreBtn?.querySelector('svg'), 'preset group more button uses SVG ellipsis icon');
        assert.equal(moreBtn?.textContent.trim(), '', 'preset group more button has no raw ··· text');

        // 2. Inline edit on worldbook right pane renders 触发 + 深度 + 顺序 in one compact row
        handle.modal.querySelector('[data-stitch-pane="right"] [data-toggle-expand="right"]')?.click();
        const rightIe = handle.modal.querySelector('[data-stitch-pane="right"] .wbo-stitch-ie-grid');
        assert.ok(rightIe?.querySelector('[data-ie-field="constant"]')?.closest('.wbo-stitch-ie-compact-row'));
        assert.ok(rightIe?.querySelector('[data-ie-field="depth"]'));
        assert.ok(rightIe?.querySelector('[data-ie-field="order"]'));

        // 3. AI write modal hides replace-old checkbox in create mode and shows it in optimize mode
        handle.modal.querySelector('[data-stitch-ai-open]').click();
        await new Promise((r) => setTimeout(r, 60));
        const aiModal = dom.doc.querySelector('.wbo-stitch-ai-modal');
        assert.ok(aiModal, 'AI modal opens');
        assert.equal(aiModal.querySelector('[data-stai-disable-orig]'), null, '新建条目模式不渲染「替换旧条目」复选框');
        aiModal.querySelector('[data-stai-wmode="optimize"]').click();
        assert.ok(aiModal.querySelector('[data-stai-disable-orig]'), '优化旧条目模式显示「替换旧条目」复选框');
        aiModal.querySelector('[data-stai-wmode="create"]').click();
        assert.equal(aiModal.querySelector('[data-stai-disable-orig]'), null, '切回新建条目后隐藏「替换旧条目」复选框');
        aiModal.querySelector('.wbo-modal-close')?.click();
    } finally {
        handle?.close();
        resetStitchSessionStore();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Stitch Workbench: preset picker shows full wrapped names, fav footer isolates ↗ jump, and multi-select supports batch favorite', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { resetStitchSessionStore } = await import('../src/stitch-draft.js');
    const { __resetPresetCacheForTest } = await import('../src/host-preset.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    resetStitchSessionStore();
    __resetPresetCacheForTest();

    const longPresetA = '超长第三方预设名称测试必须保留末尾版本号_v0.2.2_正式版';
    const longPresetB = '超长第三方预设名称测试必须保留末尾版本号_v0.1.9_旧版';
    const presetA = createEmptyPresetData();
    presetA.prompts.push({ identifier: 'p1', name: '预设条目', role: 'system', content: '预设正文' });
    presetA.prompt_order = [{ character_id: 100001, order: [{ identifier: 'p1', enabled: true }] }];
    const wbA = {
        entries: {
            0: { uid: 0, comment: '书目甲', key: ['甲'], content: '内容甲', disable: false, order: 100, depth: 4, constant: true },
            1: { uid: 1, comment: '书目乙', key: ['乙'], content: '内容乙', disable: false, order: 101, depth: 4, constant: true },
        },
    };
    const wbB = {
        entries: {
            0: { uid: 0, comment: '对照甲', key: ['甲'], content: '对照内容', disable: false, order: 100, depth: 4, constant: true },
        },
    };
    const settings = normalizeSettings({
        mainPanelFont: 'system',
        favoriteEntryGroups: [{ id: 'fg_style', name: '常用文风' }],
        favoriteEntries: [
            {
                id: 'fav_seed_1',
                groupId: 'fg_style',
                sourceKind: 'worldbook',
                sourceName: '来源世界书',
                sourceUid: '99',
                title: '已收藏示例条目',
                content: '已收藏正文',
                disabled: true,
                constant: true,
                keys: [],
                secondaryKeys: [],
                position: 0,
                depth: 4,
                order: 100,
                role: 'system',
            },
        ],
    });
    let hostWriteCount = 0;

    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['来源世界书', '对照世界书'],
            world_names: ['来源世界书', '对照世界书'],
            getPresetManager: (type) => (type === 'openai' ? { getAllPresets: () => [longPresetA, longPresetB] } : null),
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            oai_settings: {},
            chatCompletionSettings: {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u.includes('/api/worldinfo/edit') || u.includes('/api/presets/save')) {
            const payloadName = init.body ? (() => { try { return JSON.parse(init.body).name; } catch { return ''; } })() : '';
            if (!['__wbo_favorites_store__', '世界书使用优化插件 · 收藏库条目', '【世界书使用优化插件】收藏库条目'].includes(payloadName)) hostWriteCount += 1;
        }
        if (u.includes('/api/worldinfo/get')) {
            const name = init.body ? JSON.parse(init.body).name : '';
            return { ok: true, status: 200, json: async () => structuredClone(name === '对照世界书' ? wbB : wbA) };
        }
        if (u.includes('/api/presets/get')) {
            return { ok: true, status: 200, json: async () => structuredClone(presetA) };
        }
        if (u.includes('/api/settings/get')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    openai_setting_names: [longPresetA, longPresetB],
                    openai_settings: [JSON.stringify(presetA), JSON.stringify(presetA)],
                }),
            };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: ['来源世界书', '对照世界书'] }),
        onMutation: () => {},
        onRescan: async () => {},
    });

    let handle;
    try {
        handle = openWorldbookStitchModal({
            stack: true,
            leftBook: '来源世界书',
            rightBook: '对照世界书',
        });
        await new Promise((r) => setTimeout(r, 80));

        // 1. Multi-select shows [收藏] when neither pane is 收藏库, batch-collects and opens group picker without changing right pane
        handle.modal.querySelector('[data-toggle-multi-all]').click();
        handle.modal.querySelector('[data-select-all="left"]').click();
        const batchFavBtn = handle.modal.querySelector('[data-batch-favorite="left"]');
        assert.ok(batchFavBtn, 'multi-select bar shows [收藏] when opposite pane is not 收藏库');
        assert.ok(batchFavBtn.querySelector('svg'), '[收藏] button includes star SVG icon');
        batchFavBtn.click();
        assert.equal(handle.modal.getAttribute('data-right-kind') ?? 'worldbook', 'worldbook');
        assert.equal(settings.favoriteEntries.length, 3, 'batch favorite upserts selected entries into favoriteEntries');
        const batchPicker = handle.modal.querySelector('[data-stitch-fav-picker]');
        assert.ok(batchPicker, 'batch favorite opens 归入分组 picker');
        assert.match(batchPicker.querySelector('.wbo-stitch-fav-picker-title')?.textContent || '', /归入分组（2 条）/);
        batchPicker.querySelector('[data-fav-picker-group="fg_style"]').click();
        const batchMovedIds = settings.favoriteEntries
            .filter((f) => f.sourceName === '来源世界书' && ['0', '1'].includes(String(f.sourceUid)) && f.groupId === 'fg_style');
        assert.equal(batchMovedIds.length, 2, 'picking a group assigns all batch-favorited entries');
        const activeBatchPill = handle.modal.querySelector('[data-stitch-fav-picker] [data-fav-picker-group="fg_style"].is-active');
        assert.ok(activeBatchPill?.querySelector('.wbo-stitch-fav-picker-check svg'), 'active picker pill displays ✓ icon');
        const batchNewInp = handle.modal.querySelector('[data-stitch-fav-picker] [data-fav-picker-new-input]');
        batchNewInp.value = '批量新建分组';
        handle.modal.querySelector('[data-stitch-fav-picker] [data-fav-picker-new-submit]').click();
        const newGrp = settings.favoriteEntryGroups.find((g) => g.name === '批量新建分组');
        assert.ok(newGrp, 'batch picker creates new favorite group');
        const batchNewMoved = settings.favoriteEntries
            .filter((f) => f.sourceName === '来源世界书' && ['0', '1'].includes(String(f.sourceUid)) && f.groupId === newGrp.id);
        assert.equal(batchNewMoved.length, 2, 'new group submit assigns all batch-favorited entries');
        handle.modal.querySelector('[data-fav-picker-done]').click();

        // Exit multi-select and ensure CSS rules keep multi-active tint & danger-ghost class intact
        handle.modal.querySelector('[data-toggle-multi-all]').click();

        // 2. Switching right pane to 收藏库 hides left [收藏] button in multi-select, and tests fav card footer + picker remove button
        handle.modal.querySelector('[data-kind-switch="right"][data-kind="favorites"]').click();
        handle.modal.querySelector('[data-toggle-multi-all]').click();
        handle.modal.querySelector('[data-select-all="left"]').click();
        assert.equal(handle.modal.querySelector('[data-batch-favorite="left"]'), null, 'when opposite pane is 收藏库, separate [收藏] is omitted');
        assert.equal(handle.modal.querySelector('[data-batch-copy-other="left"]')?.textContent.trim(), '收藏到下栏');
        handle.modal.querySelector('[data-toggle-multi-all]').click();

        const favRow = handle.modal.querySelector('.wbo-stitch-entry-row.is-fav-row');
        const favRows = [...handle.modal.querySelectorAll('.wbo-stitch-entry-row.is-fav-row')];
        assert.ok(favRows.length > 0, 'favorite pane renders favorite rows');
        assert.ok(favRows.every((row) => row.classList.contains('is-on') && !row.classList.contains('is-off')),
            'favorite rows stay on bright card styling even when their saved source entry was disabled');
        const metaLeft = favRow?.querySelector('.wbo-stitch-entry-meta-left');
        const metaChildren = [...(metaLeft?.children || [])];
        assert.ok(metaChildren[0]?.classList.contains('wbo-stitch-fav-group-tag'), 'group pill leads left side of fav footer');
        assert.ok(metaChildren[0]?.querySelector('.wbo-stitch-fav-group-chev svg'), 'group pill renders chevron-down SVG');
        assert.ok(metaChildren[1]?.classList.contains('wbo-stitch-src-link'), 'source text sits right of group pill');
        const srcText = metaChildren[1].querySelector('.wbo-stitch-src-link-text');
        const jumpBtn = metaChildren[1].querySelector('.wbo-stitch-src-jump-btn[data-fav-jump]');
        assert.ok(srcText && jumpBtn, 'source footer separates static text from independent ↗ button');
        assert.equal(srcText.getAttribute('data-fav-jump'), null);

        // Clicking group pill opens picker with lightweight danger-ghost remove button
        metaChildren[0].click();
        const favEditPicker = handle.modal.querySelector('[data-stitch-fav-picker]');
        const removeBtn = favEditPicker?.querySelector('[data-fav-picker-remove]');
        assert.ok(removeBtn?.classList.contains('is-danger-ghost'), 'remove action uses lightweight is-danger-ghost');
        assert.equal(removeBtn?.classList.contains('is-danger'), false, 'remove action drops solid .is-danger block');
        assert.ok(removeBtn?.querySelector('svg'), 'remove action includes trash icon');
        handle.modal.querySelector('[data-fav-picker-done]').click();

        // Clicking plain source text must NOT jump away from favorites; clicking ↗ DOES jump to source book
        srcText.click();
        await new Promise((r) => setTimeout(r, 40));
        assert.ok(handle.modal.querySelector('[data-stitch-pane="right"] .wbo-stitch-entry-row.is-fav-row'), 'clicking source text keeps favorites loaded');
        jumpBtn.click();
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(handle.modal.querySelector('[data-stitch-pane="right"] [data-target-select="right"]')?.value, '来源世界书', 'clicking ↗ loads source book');

        // 3. Preset picker widens and renders complete untruncated option names while keeping trigger middleNameHtml
        handle.modal.querySelector('[data-kind-switch="left"][data-kind="preset"]').click();
        handle.modal.querySelector('[data-preset-picker-trigger="left"]').click();
        await new Promise((r) => setTimeout(r, 60));
        const pop = dom.doc.querySelector('[data-preset-picker-popover="left"]');
        assert.ok(pop, 'preset picker popover opens');
        const popWidthPx = parseInt(pop.style.width || '0', 10);
        assert.equal(popWidthPx, 300, 'preset popover widens to at least 300px within vw - 24 bounds');
        assert.ok(parseInt(pop.style.left || '0', 10) >= 12, 'preset popover respects 12px horizontal margin');
        const opts = [...pop.querySelectorAll('.wbo-stitch-preset-opt')];
        assert.equal(opts.length, 2);
        const optTexts = opts.map((o) => o.textContent);
        assert.ok(optTexts.includes(longPresetA) && optTexts.includes(longPresetB), 'preset options render complete names without middle truncation');
        assert.equal(opts.every((o) => o.querySelector('.wbo-middle-name-tail') === null), true, 'preset options omit middle-truncation span');
        const searchInp = pop.querySelector('[data-preset-picker-search="left"]');
        searchInp.value = '0.1.9';
        searchInp.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        const filteredOpts = [...pop.querySelectorAll('.wbo-stitch-preset-opt')];
        assert.equal(filteredOpts.length, 1);
        assert.equal(filteredOpts[0].textContent, longPresetB, 'filtered preset option renders complete name');
        assert.equal(filteredOpts[0].querySelector('.wbo-middle-name-tail'), null);
        filteredOpts[0].click();
        await new Promise((r) => setTimeout(r, 60));
        assert.ok(handle.modal.querySelector('[data-preset-picker-trigger="left"] .wbo-middle-name-tail'), 'trigger retains middleNameHtml suffix preservation');
        assert.equal(hostWriteCount, 0, 'UI inspection & batch favorites perform zero worldbook/preset host writes');
    } finally {
        handle?.close();
        resetStitchSessionStore();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('P0-4/P1-7 local refresh: favorite picker creation and single-side switches keep sibling pane and window chrome', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 820 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const pw = await import('../src/panel-window.js');
    const { resetStitchSessionStore } = await import('../src/stitch-draft.js');
    const { __resetPresetCacheForTest } = await import('../src/host-preset.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    resetStitchSessionStore();
    __resetPresetCacheForTest();
    const wbA = {
        entries: {
            0: { uid: 0, comment: '甲条目', key: ['甲'], content: '甲正文', disable: false, order: 100, depth: 4, constant: true },
        },
    };
    const wbB = {
        entries: {
            0: { uid: 0, comment: '乙条目', key: ['乙'], content: '乙正文', disable: false, order: 100, depth: 4, constant: true },
        },
    };
    const settings = normalizeSettings({
        favoriteEntryGroups: [{ id: 'fg_existing', name: '已有分组' }],
        favoriteEntries: [],
    });
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['甲书', '乙书'],
            world_names: ['甲书', '乙书'],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            oai_settings: {},
            chatCompletionSettings: {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u.includes('/api/worldinfo/get')) {
            const name = init.body ? JSON.parse(init.body).name : '';
            return { ok: true, status: 200, json: async () => structuredClone(name === '乙书' ? wbB : wbA) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: ['甲书', '乙书'] }),
        onMutation: () => {},
        onRescan: async () => {},
    });

    let handle;
    try {
        handle = openWorldbookStitchModal({ stack: true, leftBook: '甲书', rightBook: '乙书' });
        await new Promise((r) => setTimeout(r, 100));
        const modal = handle.modal;
        const chromeClose = modal.querySelector('[data-stitch-close]');
        const rightPane = modal.querySelector('[data-stitch-pane="right"]');
        const rightList = modal.querySelector('[data-pane-list="right"]');
        const leftPaneBeforeSwitch = modal.querySelector('[data-stitch-pane="left"]');
        const leftSelect = leftPaneBeforeSwitch.querySelector('[data-target-select="left"]');
        assert.ok(leftSelect, 'left pane exposes its worldbook selector');
        leftSelect.value = '乙书';
        leftSelect.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 100));
        assert.notEqual(modal.querySelector('[data-stitch-pane="left"]'), leftPaneBeforeSwitch, 'switched pane is replaced locally');
        assert.equal(modal.querySelector('[data-stitch-pane="right"]'), rightPane, 'single-side switch keeps the sibling pane node');
        assert.equal(modal.querySelector('[data-pane-list="right"]'), rightList, 'single-side switch keeps the sibling list node');
        assert.equal(modal.querySelector('[data-stitch-close]'), chromeClose, 'single-side switch keeps window chrome');

        const leftPane = modal.querySelector('[data-stitch-pane="left"]');
        const firstStar = leftPane.querySelector('[data-entry-star="left"]');
        assert.ok(firstStar, 'desktop worldbook row exposes favorite star');
        firstStar.click();
        const picker = modal.querySelector('[data-stitch-fav-picker]');
        assert.ok(picker, 'first favorite opens the group picker');
        assert.equal(modal.querySelector('[data-stitch-pane="left"]'), leftPane, 'opening favorite picker keeps its originating pane node');
        assert.equal(modal.querySelector('[data-stitch-pane="right"]'), rightPane, 'opening favorite picker keeps the sibling pane node');
        assert.equal(modal.querySelector('[data-stitch-close]'), chromeClose, 'opening favorite picker keeps window chrome');

        const newInput = picker.querySelector('[data-fav-picker-new-input]');
        newInput.value = '新建后不关闭';
        picker.querySelector('[data-fav-picker-new-submit]').click();
        const createdGroup = settings.favoriteEntryGroups.find((g) => g.name === '新建后不关闭');
        assert.ok(createdGroup, 'inline creation adds the favorite group');
        assert.equal(settings.favoriteEntries[0]?.groupId, createdGroup.id, 'new favorite is moved into the created group');
        assert.equal(modal.querySelector('[data-stitch-pane="left"]'), leftPane, 'non-closing group creation keeps the worldbook pane node');
        assert.equal(modal.querySelector('[data-stitch-pane="right"]'), rightPane, 'non-closing group creation keeps the sibling pane node');
        assert.equal(modal.querySelector('[data-stitch-close]'), chromeClose, 'non-closing group creation keeps window chrome');
        assert.ok(modal.querySelector(`[data-stitch-fav-picker] [data-fav-picker-group="${createdGroup.id}"].is-active`), 'rebuilt local picker marks the created group active');
        modal.querySelector('[data-stitch-fav-picker] [data-fav-picker-done]').click();
        assert.equal(modal.querySelector('[data-stitch-fav-picker]'), null, 'done closes only the picker');
        assert.equal(modal.querySelector('[data-stitch-pane="left"]'), leftPane, 'closing picker keeps the originating pane node');

        const leftPaneBeforeFavorites = modal.querySelector('[data-stitch-pane="left"]');
        modal.querySelector('[data-kind-switch="right"][data-kind="favorites"]').click();
        await new Promise((r) => setTimeout(r, 60));
        const rightFavPane = modal.querySelector('[data-stitch-pane="right"]');
        assert.notEqual(rightFavPane, rightPane, 'right pane switches to favorites in place');
        assert.equal(modal.querySelector('[data-stitch-pane="left"]'), leftPaneBeforeFavorites, 'right-side source switch keeps the left pane node');
        assert.equal(modal.querySelector('[data-stitch-close]'), chromeClose, 'right-side source switch keeps window chrome');
        const favGroupBtn = rightFavPane.querySelector('[data-fav-group-edit]');
        assert.ok(favGroupBtn, 'favorite row exposes its group pill');
        favGroupBtn.click();
        assert.ok(modal.querySelector('[data-stitch-fav-picker]'), 'existing favorite opens its group picker');
        assert.equal(modal.querySelector('[data-stitch-pane="right"]'), rightFavPane, 'opening picker from a favorite keeps its pane node');
        assert.equal(modal.querySelector('[data-stitch-pane="left"]'), leftPaneBeforeFavorites, 'opening picker from a favorite keeps the sibling pane node');
        modal.querySelector('[data-stitch-fav-picker] [data-fav-picker-group="fg_existing"]').click();
        assert.equal(settings.favoriteEntries[0]?.groupId, 'fg_existing', 'picker assigns the chosen group');
        assert.notEqual(modal.querySelector('[data-stitch-pane="right"]'), rightFavPane, 'favorite change refreshes only the favorites pane');
        assert.equal(modal.querySelector('[data-stitch-pane="left"]'), leftPaneBeforeFavorites, 'favorite change never rebuilds the sibling pane');
        assert.equal(modal.querySelector('[data-stitch-close]'), chromeClose, 'favorite change never rebuilds window chrome');

        modal.querySelector('[data-kind-switch="right"][data-kind="worldbook"]').click();
        await new Promise((r) => setTimeout(r, 80));
        const leftTargetSelect = modal.querySelector('[data-target-select="left"]');
        leftTargetSelect.value = '甲书';
        leftTargetSelect.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 80));
        const siblingPaneBeforeDelete = modal.querySelector('[data-stitch-pane="right"]');
        modal.querySelector('[data-toggle-multi-all]').click();
        modal.querySelector('[data-select-all="left"]').click();
        assert.ok(modal.querySelector('[data-batch-delete="left"]'), 'single-side selection exposes its delete action');
        modal.querySelector('[data-batch-delete="left"]').click();
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(modal.querySelector('[data-stitch-pane="right"]'), siblingPaneBeforeDelete, 'single-side deletion reuses the opposite pane DOM node');
        assert.equal(modal.querySelectorAll('[data-stitch-pane="left"] [data-stitch-row]').length, 0, 'the selected left-side entry was deleted');
    } finally {
        handle?.close();
        resetStitchSessionStore();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Phase 1 regressions: zero globalThis.confirm, safe search highlight/locator, conditional confirm footer, 3-choice & themed confirm', async () => {
    const { readFileSync, readdirSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const srcRoot = fileURLToPath(new URL('../src', import.meta.url));
    const walkJs = (dir) => {
        const out = [];
        for (const name of readdirSync(dir)) {
            const full = join(dir, name);
            if (statSync(full).isDirectory()) out.push(...walkJs(full));
            else if (name.endsWith('.js')) out.push(full);
        }
        return out;
    };
    for (const file of walkJs(srcRoot)) {
        const raw = readFileSync(file, 'utf8');
        const noComments = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
        assert.equal(/\b(?:globalThis|window)\.confirm\s*\(/.test(noComments), false, `unexpected native confirm() in ${file}`);
    }

    // 1. Safe pure-string search highlighting & snippets (including regex metacharacters and HTML payloads)
    const escHtml = (v) => String(v ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
    assert.equal(
        highlightSearchText('欢迎 你好 <script>alert(1)</script> 你好', '你好', escHtml),
        '欢迎 <mark class="wbo-stitch-hit-mark">你好</mark> &lt;script&gt;alert(1)&lt;/script&gt; <mark class="wbo-stitch-hit-mark">你好</mark>',
    );
    assert.equal(
        highlightSearchText('前缀 [test] 后缀', '[TEST]', escHtml),
        '前缀 <mark class="wbo-stitch-hit-mark">[test]</mark> 后缀',
    );
    assert.equal(
        buildStitchSearchSnippet({ title: '你好标题', keys: ['a'], content: '你好正文' }, '你好', escHtml),
        null,
    );
    const keySnip = buildStitchSearchSnippet({ title: '普通条目', keys: ['k1', '目标[test]词'], content: '其他内容' }, '[test]', escHtml);
    assert.equal(keySnip?.label, '关键词');
    assert.match(keySnip?.html || '', /<mark class="wbo-stitch-hit-mark">\[test\]<\/mark>/);
    const bodySnip = buildStitchSearchSnippet({ title: '普通条目', keys: ['x'], content: '前面长文本内容之后出现你好世界与结尾' }, '你好', escHtml, { contextChars: 6 });
    assert.equal(bodySnip?.label, '正文');
    assert.match(bodySnip?.html || '', /<mark class="wbo-stitch-hit-mark">你好<\/mark>/);
    assert.deepEqual(findAllSearchHitRanges('第一行\r\n第二行 你好 你好', '你好'), [
        { start: 8, end: 10 },
        { start: 11, end: 13 },
    ]);

    // 2. Entry footer hides 确认 cleanly and reveals on edit
    const { renderStitchEntryFooter } = await import('../src/stitch-entry-footer.js');
    const cleanFooter = renderStitchEntryFooter({ side: 'left', uid: '1', hasPendingEdit: false }, escHtml);
    assert.match(cleanFooter, /data-ie-save="left"[^>]*hidden/);
    const dirtyFooter = renderStitchEntryFooter({ side: 'left', uid: '1', hasPendingEdit: true }, escHtml);
    assert.match(dirtyFooter, /is-dirty-confirm/);
    assert.equal(/data-ie-save="left"[^>]*hidden/.test(dirtyFooter), false);

    // 3. Live DOM behavior: conditional footer, search highlight + locate, 3-choice close modal, fav batch move, compact fav switcher & quiet toasts
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevToastr = globalThis.toastr;
    const pw = await import('../src/panel-window.js');
    const { resetStitchSessionStore } = await import('../src/stitch-draft.js');
    const { __resetPresetCacheForTest } = await import('../src/host-preset.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    resetStitchSessionStore();
    __resetPresetCacheForTest();

    const toasts = [];
    globalThis.toastr = {
        success: (msg) => toasts.push(['success', String(msg)]),
        info: (msg) => toasts.push(['info', String(msg)]),
        warning: (msg) => toasts.push(['warning', String(msg)]),
        error: (msg) => toasts.push(['error', String(msg)]),
    };

    const settings = normalizeSettings({
        favoriteEntryGroups: [{ id: 'fg1', name: '常用文风' }, { id: 'fg2', name: '人物补充' }],
        favoriteEntries: [
            { id: 'f1', sourceKind: 'worldbook', sourceName: '左书', sourceUid: '0', title: '收藏甲', content: '甲内容', groupId: 'fg1' },
            { id: 'f2', sourceKind: 'worldbook', sourceName: '左书', sourceUid: '1', title: '收藏乙', content: '乙内容', groupId: 'fg1' },
            { id: 'f3', sourceKind: 'worldbook', sourceName: '左书', sourceUid: '2', title: '收藏丙', content: '丙内容', groupId: '' },
        ],
    });
    const wbLeft = {
        entries: {
            0: { uid: 0, comment: '收藏甲', key: ['词A'], content: '你好，这里是第一处你好与[test]正文。', disable: false, order: 10, depth: 4, constant: false },
            1: { uid: 1, comment: '纯正文字条', key: ['关键词X'], content: '这里长长的前导文本里有第二处[test]标签。', disable: false, order: 20, depth: 4, constant: false },
        },
    };
    const wbRight = {
        entries: {
            0: { uid: 0, comment: '右条目', key: ['r'], content: '右侧初始内容', disable: false, order: 10, depth: 4, constant: false },
        },
    };

    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['左书', '右书'],
            world_names: ['左书', '右书'],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            oai_settings: {},
            chatCompletionSettings: {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        if (u.includes('/api/worldinfo/get')) {
            if (body.name === '左书') return { ok: true, json: async () => structuredClone(wbLeft) };
            return { ok: true, json: async () => structuredClone(wbRight) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: ['左书', '右书'] }),
        onMutation: () => {},
        onRescan: async () => {},
    });

    let handle;
    try {
        handle = openWorldbookStitchModal({ stack: true, leftBook: '左书', rightBook: '右书' });
        await new Promise((r) => setTimeout(r, 80));

        // 3a. Search highlight + snippet + locate hit
        const leftSearch = handle.modal.querySelector('[data-pane-search="left"]');
        leftSearch.value = '[test]';
        leftSearch.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 150));
        const snip = handle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="1"] .wbo-stitch-hit-snippet');
        assert.equal(snip?.querySelector('.wbo-stitch-hit-mark')?.textContent, '[test]', 'collapsed search row renders safe snippet mark');

        // Expand uid 1 and click locate hit + test dirty confirm visibility
        handle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="1"] [data-toggle-expand="left"]').click();
        const saveBtnBefore = handle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="1"] [data-ie-save="left"]');
        assert.equal(saveBtnBefore?.hidden, true, '确认 button starts hidden when untouched');
        const locateBtn = handle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="1"] [data-ie-locate-hit="left"]');
        assert.ok(locateBtn, 'expanded entry with matching content shows 定位命中 button');
        const inlinePanel = locateBtn.closest('.wbo-stitch-inline-panel');
        const preview = inlinePanel.querySelector('[data-ie-preview-content]');
        assert.ok(preview, 'search-hit entry opens in the read-only highlight preview first');
        assert.ok(preview.querySelector('mark.wbo-stitch-hit-mark.is-current'), 'the first hit is marked current in the preview');
        assert.equal(inlinePanel.querySelector('[data-ie-field="content"]'), null, 'no textarea is mounted before the user clicks the preview');
        locateBtn.click();
        assert.equal(preview.querySelector('mark.is-current')?.textContent.toLowerCase(), '[test]', '定位命中 cycles the current highlight in the preview');
        preview.click();
        const ta = inlinePanel.querySelector('[data-ie-field="content"]');
        assert.equal(ta?.tagName, 'TEXTAREA', 'clicking the preview switches to the native textarea');
        locateBtn.click();
        assert.equal(ta.value.slice(ta.selectionStart, ta.selectionEnd).toLowerCase(), '[test]', '定位命中 selects exact match in textarea after switching');

        // Typing into textarea reveals 确认 immediately with .is-dirty-confirm
        ta.value = '这里长长的前导文本里有第二处[test]标签已改。';
        ta.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        assert.equal(saveBtnBefore.hidden, false, 'editing inline content reveals 确认 button');
        assert.ok(saveBtnBefore.classList.contains('is-dirty-confirm'));
        saveBtnBefore.click();
        await new Promise((r) => setTimeout(r, 40));
        const saveBtnAfter = handle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="1"] [data-ie-save="left"]');
        assert.equal(saveBtnAfter?.hidden, true, 'saving inline edit re-hides 确认 button');

        // Clear search filter
        leftSearch.value = '';
        leftSearch.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 140));
        assert.equal(
            handle.modal.querySelector('[data-entry-wrap="left"][data-entry-uid="1"] [data-ie-field="content"]')?.tagName,
            'TEXTAREA',
            'clearing the search term restores direct textarea editing without a highlight preview',
        );

        // 3b. Restraint toasts: batch favorite & copy to empty side produce zero success toast
        toasts.length = 0;
        handle.modal.querySelector('[data-toggle-multi-all]').click();
        const rightRowCb = handle.modal.querySelector('[data-stitch-pane="right"] [data-entry-check="right"]');
        rightRowCb.checked = true;
        rightRowCb.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        handle.modal.querySelector('[data-batch-copy-other="right"]').click();
        await new Promise((r) => setTimeout(r, 60));
        assert.equal(toasts.some(([kind]) => kind === 'success'), false, 'normal copy to draft stays silent without redundant success toast');

        // 3c. Favorites multi-select 移入分组 moves 3 entries & compact fav header switches group
        handle.modal.querySelector('[data-kind-switch="left"][data-kind="favorites"]').click();
        await new Promise((r) => setTimeout(r, 60));
        handle.modal.querySelector('[data-select-all="left"]')?.click();
        const moveBtn = handle.modal.querySelector('[data-fav-batch-move-group="left"]');
        assert.ok(moveBtn, 'favorites multi-select bar renders 移入分组 button');
        toasts.length = 0;
        moveBtn.click();
        const picker = handle.modal.querySelector('[data-stitch-fav-picker]');
        assert.ok(picker, 'clicking 移入分组 opens favorite group picker in move mode');
        picker.querySelector('[data-fav-picker-group="fg2"]').click();
        assert.equal(settings.favoriteEntries.every((f) => f.groupId === 'fg2'), true, 'all 3 selected favorites moved to fg2');
        assert.equal(handle.modal.querySelector('[data-stitch-fav-picker]'), null, 'batch move closes picker after pick');
        assert.equal(handle.modal.querySelectorAll('[data-stitch-pane="left"] [data-entry-check="left"]:checked').length, 0, 'batch move clears multi-select');
        assert.equal(toasts.some(([kind]) => kind === 'success'), false, 'favorites batch move emits zero success toast');

        // Compact phone favorites dropdown trigger opens portal and switches group
        const leftPane = handle.modal.querySelector('[data-stitch-pane="left"]');
        leftPane.classList.add('is-head-compact');
        const compactTrig = leftPane.querySelector('[data-compact-fav-trigger="left"]');
        assert.ok(compactTrig && compactTrig.tagName === 'BUTTON', 'compact header renders clickable button for favorites');
        compactTrig.click();
        const favDrop = dom.doc.querySelector('[data-compact-fav-popover="left"]');
        assert.ok(favDrop, 'clicking compact favorites trigger opens body portal listbox');
        assert.ok(favDrop.querySelector('[data-compact-fav-opt="left"][data-fav-group-id="fg2"]'), 'dropdown lists target favorite group with count');
        favDrop.querySelector('[data-compact-fav-opt="left"][data-fav-group-id="fg2"]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(handle.modal.querySelector('[data-compact-fav-trigger="left"]')?.textContent.includes('人物补充'), true, 'compact header label reflects switched group');

        // 3d. Three-choice close dialog uses .wbo-btn-danger-ghost and clean non-duplicate copy
        handle.modal.querySelector('[data-stitch-close]').click();
        await new Promise((r) => setTimeout(r, 40));
        const discardBtn = dom.doc.querySelector('[data-wbo-close-discard]');
        const saveCloseBtn = dom.doc.querySelector('[data-wbo-close-save]');
        const closeMsg = discardBtn?.closest('.wbo-modal')?.querySelector('.wbo-confirm-msg')?.textContent || '';
        assert.ok(discardBtn?.classList.contains('wbo-btn-danger-ghost'), '放弃修改 uses lightweight wbo-btn-danger-ghost');
        assert.equal(discardBtn?.classList.contains('wbo-btn-danger'), false);
        assert.ok(saveCloseBtn?.classList.contains('wbo-btn-primary'));
        assert.equal(closeMsg.startsWith('存在没有保存的修改'), false, 'body drops redundant duplicate prefix');
        dom.doc.querySelector('[data-wbo-close-keep]')?.click();
    } finally {
        handle?.close();
        resetStitchSessionStore();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        if (prevToastr === undefined) delete globalThis.toastr;
        else globalThis.toastr = prevToastr;
        dom.restore();
    }
});

test('Dedup modal: card head suffix split, book row top count + badge sub-row, clickable chevrons & multi-char import time details', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const pw = await import('../src/panel-window.js');
    const prevCallbacks = pw._callbacks;

    const settings = normalizeSettings({ autoScanNewCharacters: false });
    const sharedWorld = {
        entries: {
            0: { uid: 0, comment: '共同设定', key: ['k'], content: '相同设定正文内容', disable: false },
            1: { uid: 1, comment: '补充条目', key: ['x'], content: '第二条相同正文', disable: false },
        },
    };
    const variantV2 = structuredClone(sharedWorld);
    variantV2.entries[1].content = '第二条有所修改的新版正文';
    const sameBodyMetaA = { entries: { 0: { uid: 0, comment: '元数据对照条目', key: ['独有'], content: '这段正文只用于相似度百分之百提示' } } };
    const sameBodyMetaB = structuredClone(sameBodyMetaA);
    sameBodyMetaB.entries[0].disable = true;
    const worldbooks = {
        '超长世界书名称测试版本 (1)': structuredClone(sharedWorld),
        '超长世界书名称测试版本 (2)': variantV2,
        '元数据对照 A': sameBodyMetaA,
        '元数据对照 B': sameBodyMetaB,
    };
    let worldbookGetCount = 0;
    const chars = [
        { name: '角色甲', avatar: 'a.png', create_date: '2026-12-10 @14h 22m 00s 000ms', data: { name: '角色甲', extensions: { world: '超长世界书名称测试版本 (1)' } } },
        { name: '角色乙', avatar: 'b.png', date_added: '2026-12-11T09:15:00Z', data: { name: '角色乙', character_book: { name: '超长世界书名称测试版本 (1)', entries: [] } } },
    ];
    globalThis.SillyTavern = {
        getContext: () => ({
            characters: chars,
            getWorldInfoNames: () => Object.keys(worldbooks),
            world_names: Object.keys(worldbooks),
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            oai_settings: {},
            chatCompletionSettings: {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        if (u.includes('/api/worldinfo/get')) {
            worldbookGetCount += 1;
            return { ok: true, json: async () => structuredClone(worldbooks[body.name] || { entries: {} }) };
        }
        if (u.includes('/api/worldinfo/edit')) {
            worldbooks[body.name] = structuredClone(body.data);
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: Object.keys(worldbooks) }),
        onMutation: () => {},
        onRescan: async () => {},
    });

    let dedup;
    try {
        const { openWorldbookDedupModal } = await import('../src/panel-dedup.js');
        dedup = openWorldbookDedupModal({ stack: true });
        const waitForDedupScan = async () => {
            const deadline = Date.now() + 1500;
            while (dedup.modal.querySelector('[data-dedup-progress-text]') && Date.now() < deadline) {
                await new Promise((r) => setTimeout(r, 10));
            }
        };
        await waitForDedupScan();
        const skipBound = dedup.modal.querySelector('[data-dedup-skip-bound]');
        if (skipBound?.checked) {
            skipBound.checked = false;
            skipBound.dispatchEvent(new Event('change', { bubbles: true }));
            await waitForDedupScan();
        }
        const scanButton = dedup.modal.querySelector('[data-dedup-start]');
        if (scanButton?.textContent.includes('开始扫描')) scanButton.click();
        await waitForDedupScan();

        dedup.modal.querySelector('[data-dedup-cat="similar"]').click();
        const hundredPercentCard = [...dedup.modal.querySelectorAll('.wbo-dedup-card')]
            .find((card) => card.textContent.includes('元数据对照 A') && card.textContent.includes('元数据对照 B'));
        assert.match(hundredPercentCard?.querySelector('.wbo-dedup-card-subnote')?.textContent || '', /正文一致，但条目开关、参数、顺序或内嵌元数据有差异/, `expected 100% explanatory note in ${hundredPercentCard?.textContent || 'missing card'}`);

        // Variant tab has prefix + middle + (2 本) suffix + non-primary 去缝合
        dedup.modal.querySelector('[data-dedup-cat="variant"]').click();
        const varHead = dedup.modal.querySelector('.wbo-dedup-card-head');
        assert.ok(varHead?.querySelector('.wbo-dedup-card-title.is-variant'));
        assert.ok(varHead?.querySelector('.wbo-dedup-card-title-suffix')?.textContent.includes('2 本'));
        assert.doesNotMatch(varHead?.querySelector('.wbo-dedup-card-title.is-variant')?.textContent || '', /相似\s*\d+%/, 'variant card header drops the truncated similarity suffix');
        assert.doesNotMatch(varHead?.querySelector('.wbo-dedup-card-title.is-variant')?.getAttribute('title') || '', /相似\s*\d+%/, 'variant card title tooltip also stays clean');
        const stitchBtn = varHead?.querySelector('[data-dedup-stitch]');
        assert.equal(stitchBtn?.classList.contains('is-primary'), false, 'dedup card 去缝合 omits repeated solid is-primary');
        assert.match(dedup.modal.querySelector('.wbo-dedup-card .wbo-dedup-book-badges')?.textContent || '', /推荐保留/);
        assert.doesNotMatch(dedup.modal.querySelector('.wbo-dedup-card .wbo-dedup-book-badges')?.textContent || '', /较新版/, 'an unbound peer keeps the normal recommendation wording');

        // Row splits N 条 into .wbo-dedup-book-top and badges into .wbo-dedup-book-badges
        const firstRow = dedup.modal.querySelector('.wbo-dedup-book-row');
        const bookTop = firstRow?.querySelector('.wbo-dedup-book-top');
        const bookBadges = firstRow?.querySelector('.wbo-dedup-book-badges');
        assert.ok(bookTop?.querySelector('.wbo-dedup-book-name'));
        assert.match(bookTop?.querySelector('.wbo-dedup-count-tag')?.textContent.trim() || '', /^2 条 · 15字$/, 'variant row appends compact word count');
        assert.ok(bookBadges && !bookBadges.querySelector('.wbo-dedup-count-tag'), 'count tag stays in top row outside badge sub-row');
        const variantRows = [...dedup.modal.querySelectorAll('.wbo-dedup-book-row')];
        assert.equal(variantRows.length, 2);
        assert.match(variantRows[0]?.querySelector('.wbo-dedup-variant-sub')?.textContent || '', /导入/, 'bound variant row shows compact import date');
        assert.match(variantRows[1]?.querySelector('.wbo-dedup-variant-sub')?.textContent || '', /与推荐项相似 33%/, 'non-recommended variant row shows similarity to the recommended book');

        // Clickable badge uses the shared linear chevron; aria-expanded rotates it in CSS.
        const bindBtn = firstRow?.querySelector('[data-dedup-bind-detail]');
        assert.ok(bindBtn?.querySelector('.wbo-dedup-badge-chev svg'), 'clickable badge uses linear svg chevron');
        assert.equal(bindBtn?.getAttribute('aria-expanded'), 'false');
        bindBtn.click();
        const afterBtn = dedup.modal.querySelector('.wbo-dedup-book-row [data-dedup-bind-detail]');
        assert.equal(afterBtn?.getAttribute('aria-expanded'), 'true');
        assert.ok(afterBtn?.querySelector('.wbo-dedup-badge-chev svg'));
        const charItems = [...dedup.modal.querySelectorAll('.wbo-dedup-bind-char-item')].map((el) => el.textContent);
        assert.equal(charItems.length, 2, 'multiple character bindings render as distinct lines');
        assert.ok(charItems.some((t) => t.includes('角色甲') && t.includes('主绑定') && t.includes('导入')));
        assert.ok(charItems.some((t) => t.includes('角色乙') && t.includes('卡内自带（同名）') && t.includes('导入')));
        assert.ok(charItems.every((t) => !t.includes('导入 导入')), 'import label is never duplicated');
    } finally {
        dedup?.close();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Dedup variant strategy: newest bound rewrite becomes 较新版, while high-similarity copies stay 推荐保留', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const pw = await import('../src/panel-window.js');
    const prevCallbacks = pw._callbacks;
    const settings = normalizeSettings({ autoScanNewCharacters: false });

    const rewrittenOld = { entries: { 0: { uid: 0, comment: '设定', key: ['x'], content: '旧版正文' } } };
    const rewrittenNew = { entries: { 0: { uid: 0, comment: '设定', key: ['x'], content: '新版完全重写后的正文' } } };
    const nearOldEntries = {};
    const nearNewEntries = {};
    for (let i = 0; i < 20; i += 1) {
        const entry = { uid: i, comment: `条目 ${i}`, key: [`k${i}`], content: `共同条目 ${i} 的正文` };
        nearOldEntries[i] = entry;
        nearNewEntries[i] = { ...entry };
    }
    nearNewEntries[19] = { ...nearNewEntries[19], content: '新版只改了这一条正文' };
    const worldbooks = {
        '翻新书 (1)': rewrittenOld,
        '翻新书 (2)': rewrittenNew,
        '近似书 (1)': { entries: nearOldEntries },
        '近似书 (2)': { entries: nearNewEntries },
    };
    const characters = [
        { name: '旧主角', avatar: 'old.png', date_added: '2026-12-10T09:00:00Z', data: { name: '旧主角', extensions: { world: '翻新书 (1)' } } },
        { name: '新主角', avatar: 'new.png', date_added: '2026-12-12T09:00:00Z', data: { name: '新主角', extensions: { world: '翻新书 (2)' } } },
        { name: '近似旧', avatar: 'near-old.png', date_added: '2026-12-10T09:00:00Z', data: { name: '近似旧', extensions: { world: '近似书 (1)' } } },
        { name: '近似新', avatar: 'near-new.png', date_added: '2026-12-12T09:00:00Z', data: { name: '近似新', extensions: { world: '近似书 (2)' } } },
    ];
    globalThis.SillyTavern = {
        getContext: () => ({
            characters,
            getWorldInfoNames: () => Object.keys(worldbooks),
            world_names: Object.keys(worldbooks),
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            oai_settings: {},
            chatCompletionSettings: {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        if (u.includes('/api/worldinfo/get')) return { ok: true, json: async () => structuredClone(worldbooks[body.name] || { entries: {} }) };
        return { ok: true, json: async () => ({ ok: true }) };
    };
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: Object.keys(worldbooks) }),
        onMutation: () => {},
        onRescan: async () => {},
    });

    let dedup;
    try {
        const { openWorldbookDedupModal } = await import('../src/panel-dedup.js');
        dedup = openWorldbookDedupModal({ stack: true });
        const waitForDedupScan = async () => {
            const deadline = Date.now() + 1500;
            while (dedup.modal.querySelector('[data-dedup-progress-text]') && Date.now() < deadline) {
                await new Promise((r) => setTimeout(r, 10));
            }
        };
        await waitForDedupScan();
        const skipBound = dedup.modal.querySelector('[data-dedup-skip-bound]');
        if (skipBound?.checked) {
            skipBound.checked = false;
            skipBound.dispatchEvent(new Event('change', { bubbles: true }));
            await waitForDedupScan();
        }
        const scanButton = dedup.modal.querySelector('[data-dedup-start]');
        if (scanButton?.textContent.includes('开始扫描')) scanButton.click();
        await waitForDedupScan();
        dedup.modal.querySelector('[data-dedup-cat="variant"]').click();

        const cards = [...dedup.modal.querySelectorAll('.wbo-dedup-card')];
        const rewriteCard = cards.find((card) => card.querySelector('.wbo-dedup-card-title.is-variant')?.textContent.includes('翻新书'));
        const nearCard = cards.find((card) => card.querySelector('.wbo-dedup-card-title.is-variant')?.textContent.includes('近似书'));
        assert.ok(rewriteCard && nearCard, 'both same-name variant groups are rendered');

        const rewriteRows = [...rewriteCard.querySelectorAll('.wbo-dedup-book-row')];
        const newerRow = rewriteRows.find((row) => row.querySelector('.wbo-dedup-book-badges')?.textContent.includes('较新版'));
        assert.ok(newerRow, 'independently bound low-similarity rewrite gets the neutral 较新版 badge');
        assert.match(newerRow.querySelector('.wbo-dedup-book-name')?.textContent || '', /翻新书 \(2\)/, 'newer import timestamp wins the recommendation');
        const newerBadgeLabels = [...(newerRow.querySelector('.wbo-dedup-book-badges')?.children || [])].map((el) => el.textContent.trim());
        const newerBoundIndex = newerBadgeLabels.findIndex((label) => label.startsWith('已绑'));
        const newerKeepIndex = newerBadgeLabels.findIndex((label) => label === '较新版');
        assert.ok(newerBoundIndex >= 0 && newerKeepIndex > newerBoundIndex, `binding badge stays before the recommendation badge: ${JSON.stringify(newerBadgeLabels)}`);
        const olderRow = rewriteRows.find((row) => row !== newerRow);
        const olderSubline = olderRow?.querySelector('.wbo-dedup-variant-sub')?.textContent.trim() || '';
        assert.match(olderSubline, /^(?:\d{4}-)?\d{2}-\d{2} 导入 · 与较新版相似 \d+%$/, `time must lead the matching 较新版 similarity subline: ${olderSubline}`);
        assert.doesNotMatch(rewriteCard.textContent, /推荐保留/);
        assert.doesNotMatch(rewriteCard.querySelector('.wbo-dedup-card-title.is-variant')?.textContent || '', /相似\s*\d+%/, 'variant header drops similarity for the rewritten pair too');

        const nearRows = [...nearCard.querySelectorAll('.wbo-dedup-book-row')];
        let nearRecommendationRows = 0;
        for (const row of nearRows) {
            const labels = [...(row.querySelector('.wbo-dedup-book-badges')?.children || [])].map((el) => el.textContent.trim());
            const boundIndex = labels.findIndex((label) => label.startsWith('已绑'));
            const keepIndex = labels.findIndex((label) => label === '推荐保留');
            if (keepIndex >= 0) {
                nearRecommendationRows += 1;
                assert.ok(boundIndex >= 0 && keepIndex > boundIndex, `near-duplicate binding badge stays before recommendation: ${JSON.stringify(labels)}`);
            }
        }
        assert.ok(nearRecommendationRows >= 1, 'near-duplicate group renders its recommendation badge on the kept row');
        const nearBadgeText = [...nearCard.querySelectorAll('.wbo-dedup-book-badges')].map((el) => el.textContent).join(' ');
        assert.match(nearBadgeText, /推荐保留/);
        assert.doesNotMatch(nearCard.textContent, /较新版/, 'similarity >= 85% keeps the normal safety wording');
        const nearSimilaritySubline = [...nearRows]
            .map((row) => row.querySelector('.wbo-dedup-variant-sub')?.textContent.trim() || '')
            .find((text) => text.includes('相似'));
        if (nearSimilaritySubline) assert.match(nearSimilaritySubline, /与推荐项相似/);
    } finally {
        dedup?.close();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});
