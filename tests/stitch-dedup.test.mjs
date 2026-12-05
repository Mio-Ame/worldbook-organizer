import test from 'node:test';
import assert from 'node:assert/strict';

import {
    alignWorldbookEntriesForStitch,
    buildWorldbookFingerprint,
    chooseRecommendedKeepBook,
    computeLineDiff,
    detectDuplicateWorldbooks,
    normalizeBookNameBase,
    planEntryStitchIntoTarget,
} from '../src/core/stitch.js';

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
            9: { uid: 9, comment: '规则2', key: ['c'], content: '内容二' },
            4: { uid: 4, comment: '规则1', key: ['b', 'a'], content: '第一行\n第二行' },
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

test('chooseRecommendedKeepBook prioritizes global > bound > pinned > cleaner name', () => {
    const meta = new Map([
        ['书 (1)', { isGlobal: false, boundCount: 0, isPinned: false, entryCount: 5 }],
        ['书', { isGlobal: false, boundCount: 0, isPinned: false, entryCount: 5 }],
        ['书_副本', { isGlobal: true, boundCount: 0, isPinned: false, entryCount: 5 }],
    ]);
    assert.equal(chooseRecommendedKeepBook(['书 (1)', '书', '书_副本'], meta), '书_副本');

    meta.get('书_副本').isGlobal = false;
    meta.get('书').boundCount = 2;
    assert.equal(chooseRecommendedKeepBook(['书 (1)', '书', '书_副本'], meta), '书');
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

test('openWorldbookStitchModal mounts cleanly, does not auto-fetch books by default, and switches tabs', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 440, innerHeight: 860 });
    const prevFetch = globalThis.fetch;
    let fetchCount = 0;
    globalThis.fetch = async () => {
        fetchCount += 1;
        return { ok: true, json: async () => ({ entries: {} }) };
    };
    try {
        const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
        const handle = openWorldbookStitchModal({ initialTab: 'stitch', stack: true });
        assert.ok(handle && handle.modal && handle.overlay, 'must return { overlay, modal, close }');
        assert.equal(fetchCount, 0, 'opening without explicit leftBook/rightBook must not auto-fetch');
        const root = handle.modal.querySelector('.wbo-stitch-root');
        assert.ok(root, '.wbo-stitch-root must exist inside modal');
        const panes = handle.modal.querySelectorAll('.wbo-stitch-pane');
        assert.equal(panes.length, 2, 'dual-pane view must render left and right panes');

        // Switch to dedup tab
        const dedupTabBtn = handle.modal.querySelector('[data-stitch-tab="dedup"]');
        assert.ok(dedupTabBtn);
        dedupTabBtn.click();
        assert.ok(handle.modal.querySelector('[data-dedup-start]'), 'dedup tab must render scan button');

        handle.close();
    } finally {
        globalThis.fetch = prevFetch;
        dom.restore?.();
    }
});
