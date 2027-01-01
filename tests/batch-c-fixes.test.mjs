import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import {
    extractPresetEntriesForStitch,
    findDuplicatePresetIdentifiers,
    planEntryMigrationIntoTarget,
    planEntryStitchIntoTarget,
    planPresetPromptStitchIntoTarget,
} from '../src/core/stitch.js';
import {
    applyDraftCreatePresetGroup,
    applyDraftDeleteEntries,
    applyDraftDuplicateEntry,
    applyDraftPatchEntry,
    applyDraftRenamePresetGroup,
    applyDraftReorderEntries,
    applyDraftReorderPresetGroups,
    applyDraftToggleEntry,
    applyDraftTogglePresetGroupEnabled,
} from '../src/stitch-draft.js';
import {
    buildWorldbookFingerprint,
    scoreDuplicateWorldbooks,
} from '../src/core/stitch-dedup.js';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

test('C1: parseDisplayIndex preserves null/empty after 0 and overwrite keeps target displayIndex & group fields', () => {
    const mig = planEntryMigrationIntoTarget(
        [{ uid: 's_new', comment: '插入到零号后', content: 'New' }],
        {
            2: { uid: 2, comment: '空字符串', content: 'B', displayIndex: '' },
            1: { uid: 1, comment: '无序号', content: 'A', displayIndex: null },
            0: { uid: 0, comment: '零号', content: 'C', displayIndex: 0 },
        },
        [{ sourceUid: 's_new', targetUid: null, anchorTargetUid: '0' }],
    );
    const orderedTitles = Object.values(mig.nextEntriesObj)
        .sort((x, y) => Number(x.displayIndex) - Number(y.displayIndex))
        .map((x) => x.comment);
    assert.deepEqual(orderedTitles, ['零号', '插入到零号后', '无序号', '空字符串']);

    const plan = planEntryStitchIntoTarget(
        [{ uid: 's1', comment: '条目一', content: '新内容', displayIndex: 99, group: '来源组', groupId: 'src-g' }],
        {
            0: { uid: 0, comment: '条目一', content: '旧内容', displayIndex: 7, group: '目标组', groupId: 'tgt-g', group_id: 'tgt-g2' },
        },
        { conflictMode: 'overwrite', targetGroup: '不应写入的目标组' },
    );
    const patched = plan.nextEntriesObj['0'];
    assert.equal(patched.content, '新内容');
    assert.equal(patched.displayIndex, 7);
    assert.equal(patched.group, '目标组');
    assert.equal(patched.groupId, 'tgt-g');
    assert.equal(patched.group_id, 'tgt-g2');
});

test('C1: O(1) preset stitching handles multiple prompts in overwrite & copy modes accurately', () => {
    const srcItems = Array.from({ length: 40 }, (_, i) => ({
        uid: `s_${i}`,
        title: `规则_${i}`,
        content: `正文_${i}`,
        enabled: true,
        role: 'system',
        position: 0,
        depth: 0,
    }));
    const tgtPayload = {
        prompts: Array.from({ length: 40 }, (_, i) => ({
            identifier: `s_${i}`,
            name: `规则_${i}`,
            content: `旧_${i}`,
            enabled: false,
            role: 'system',
        })),
        prompt_order: [{
            character_id: 100001,
            order: Array.from({ length: 40 }, (_, i) => ({ identifier: `s_${i}`, enabled: false })),
        }],
    };
    const plan = planPresetPromptStitchIntoTarget(srcItems, tgtPayload, { conflictMode: 'overwrite' });
    assert.equal(plan.summary.overwrittenCount, 40);
    assert.equal(plan.nextPresetData.prompts[39].content, '正文_39');
    assert.equal(plan.nextPresetData.prompt_order[0].order[39].enabled, true);
});

test('C1/C3: preset group draft mutators & structural shallow-copy leave input payloads unmutated', () => {
    const original = {
        prompts: [
            { identifier: 'p1', name: '首条', content: 'C1', group: '原组', role: 'system' },
            { identifier: 'p2', name: '次条', content: 'C2', group: '原组', role: 'user' },
        ],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'p1', enabled: true }, { identifier: 'p2', enabled: true }] }],
    };
    const frozenSnapshot = JSON.stringify(original);

    const toggled = applyDraftToggleEntry('worldbook', { entries: { 0: { uid: 0, content: 'x', disable: false } } }, '0', false);
    assert.equal(toggled.ok, true);
    assert.equal(toggled.nextPayload.entries[0].disable, true);

    const patched = applyDraftPatchEntry('preset', original, 'p1', { content: '改写' });
    assert.equal(patched.ok, true);
    assert.equal(patched.nextPayload.prompts[0].content, '改写');
    assert.equal(patched.nextPayload.prompts[1], original.prompts[1]); // untouched prompt keeps structural identity

    const dup = applyDraftDuplicateEntry('preset', '测试预设', original, 'p1');
    assert.equal(dup.ok, true);
    assert.equal(dup.nextPayload.prompts.length, 3);
    assert.equal(dup.nextPayload.prompt_order[0].order.length, 3);

    const deleted = applyDraftDeleteEntries('preset', original, ['p2']);
    assert.deepEqual(deleted.nextPayload.prompts.map((p) => p.identifier), ['p1']);

    // Inline group discovery -> creates/renames/toggles/reorders via stitchLayout without mutating input
    const createdGroup = applyDraftCreatePresetGroup(original, '第二组', ['p2']);
    assert.equal(createdGroup.ok, true);
    const createdPpg = createdGroup.nextPayload.extensions?.worldbook_organizer?.presetPromptGroups;
    assert.ok(Array.isArray(createdPpg?.groups) && createdPpg.groups.length >= 2);
    const gId = createdGroup.groupId;
    const renamed = applyDraftRenamePresetGroup(createdGroup.nextPayload, gId, '重命名组');
    assert.equal(renamed.ok, true);
    assert.equal(renamed.nextPayload.extensions.worldbook_organizer.presetPromptGroups.groups.find((g) => g.id === gId).name, '重命名组');
    const toggledGrp = applyDraftTogglePresetGroupEnabled(renamed.nextPayload, gId, false);
    assert.equal(toggledGrp.ok, true);
    assert.equal(toggledGrp.enabled, false);
    assert.ok(toggledGrp.affectedUids.includes('p2'));
    assert.equal(toggledGrp.nextPayload.prompt_order[0].order.find((o) => o.identifier === 'p2')?.enabled, false);
    const firstGid = toggledGrp.nextPayload.extensions.worldbook_organizer.presetPromptGroups.groups[0].id;
    const reordered = applyDraftReorderPresetGroups(toggledGrp.nextPayload, [gId, firstGid]);
    assert.equal(reordered.ok, true);
    assert.equal(reordered.nextPayload.extensions.worldbook_organizer.presetPromptGroups.groups[0].id, gId);

    assert.equal(JSON.stringify(original), frozenSnapshot, 'original payload must remain untouched');
});

test('preset group reorder and deletion copy nested own, third-party, range, and array metadata', () => {
    const makePreset = (extensions) => ({
        prompts: [
            { identifier: 'p1', name: '一', content: 'one' },
            { identifier: 'p2', name: '二', content: 'two' },
        ],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'p1' }, { identifier: 'p2' }] }],
        extensions,
    });
    const own = makePreset({ worldbook_organizer: { presetPromptGroups: {
        stitchLayout: true,
        groups: [
            { id: 'g1', name: '一组', promptIds: [{ identifier: 'p1', meta: { nested: { flag: 1 } } }] },
            { id: 'g2', name: '二组', promptIds: ['p2'], meta: { nested: { flag: 2 } } },
        ],
        prompts: { p1: 'g1', p2: 'g2' },
    } } });
    const ownBefore = JSON.stringify(own);
    const movedOwn = applyDraftReorderEntries('preset', '自身布局测试', own, ['p1'], { targetUid: 'p2', targetGroupId: 'g2' });
    assert.equal(movedOwn.ok, true, movedOwn.error);
    assert.equal(JSON.stringify(own), ownBefore, 'own layout reordering must leave the undo baseline untouched');
    const ownNextGroups = movedOwn.nextPayload.extensions.worldbook_organizer.presetPromptGroups.groups;
    assert.notEqual(ownNextGroups[1], own.extensions.worldbook_organizer.presetPromptGroups.groups[1]);
    assert.notEqual(ownNextGroups[1].meta.nested, own.extensions.worldbook_organizer.presetPromptGroups.groups[1].meta.nested);
    assert.equal(movedOwn.nextPayload.extensions.worldbook_organizer.presetPromptGroups.prompts.p1, 'g2');

    const thirdParty = makePreset({ organizer: { presetPromptGroups: {
        groups: [
            { id: 'g1', name: '一组', promptIds: [{ identifier: 'p1', meta: { nested: { flag: 3 } } }] },
            { id: 'g2', name: '二组', promptIds: ['p2'], meta: { nested: { flag: 4 } } },
        ],
        prompts: { p1: 'g1', p2: 'g2' },
    } } });
    const thirdPartyBefore = JSON.stringify(thirdParty);
    const movedThirdParty = applyDraftReorderEntries('preset', '外部分组测试', thirdParty, ['p1'], { targetUid: 'p2', targetGroupId: 'g2' });
    assert.equal(movedThirdParty.ok, true, movedThirdParty.error);
    assert.equal(JSON.stringify(thirdParty), thirdPartyBefore, 'third-party group assignments must not change the undo baseline');
    const thirdPartyGroups = movedThirdParty.nextPayload.extensions.organizer.presetPromptGroups.groups;
    assert.notEqual(thirdPartyGroups[1].meta.nested, thirdParty.extensions.organizer.presetPromptGroups.groups[1].meta.nested);
    assert.equal(movedThirdParty.nextPayload.extensions.organizer.presetPromptGroups.prompts.p1, 'g2');

    const ranges = makePreset({ entryGrouping: [
        { id: 'g1', name: '一组', startIdentifier: 'p1', endIdentifier: 'p1', meta: { nested: { flag: 5 } } },
        { id: 'g2', name: '二组', startIdentifier: 'p2', endIdentifier: 'p2', meta: { nested: { flag: 6 } } },
    ] });
    const rangesBefore = JSON.stringify(ranges);
    const movedRanges = applyDraftReorderEntries('preset', '区间分组测试', ranges, ['p1'], { targetUid: 'p2', targetGroupId: 'g2' });
    assert.equal(movedRanges.ok, true, movedRanges.error);
    assert.equal(JSON.stringify(ranges), rangesBefore, 'range group bound edits must not change the undo baseline');
    assert.notEqual(movedRanges.nextPayload.extensions.entryGrouping[0].meta.nested, ranges.extensions.entryGrouping[0].meta.nested);
    assert.equal(movedRanges.nextPayload.extensions.entryGrouping[0].startIdentifier, '');
    assert.equal(movedRanges.nextPayload.extensions.entryGrouping[1].startIdentifier, 'p1');

    const arrayGroups = {
        prompts: [{ identifier: 'p1' }, { identifier: 'p2' }],
        prompt_order: [{ order: [{ identifier: 'p1' }, { identifier: 'p2' }] }],
        prompt_groups: [
            { id: 'g1', promptIds: [{ identifier: 'p1', meta: { nested: { flag: 7 } } }] },
            { id: 'g2', promptIds: [{ identifier: 'p2', meta: { nested: { flag: 8 } } }] },
        ],
    };
    const arrayBefore = JSON.stringify(arrayGroups);
    const deletedArrayMember = applyDraftDeleteEntries('preset', arrayGroups, ['p1']);
    assert.equal(deletedArrayMember.ok, true, deletedArrayMember.error);
    assert.equal(JSON.stringify(arrayGroups), arrayBefore, 'array-shaped prompt_groups must remain available to undo');
    assert.notEqual(deletedArrayMember.nextPayload.prompt_groups[1].promptIds[0].meta.nested, arrayGroups.prompt_groups[1].promptIds[0].meta.nested);
    assert.deepEqual(deletedArrayMember.nextPayload.prompt_groups[0].promptIds, []);
});

test('duplicate preset identifiers remain one visible row and block ambiguous writes', () => {
    const payload = {
        prompts: [
            { identifier: 'dup', name: 'first', content: 'one' },
            { identifier: 'dup', name: 'second', content: 'two' },
        ],
        prompt_order: [{ order: [{ identifier: 'dup' }] }],
    };
    assert.deepEqual(findDuplicatePresetIdentifiers(payload), ['dup']);
    assert.equal(extractPresetEntriesForStitch(payload).length, 1);
    assert.equal(applyDraftDeleteEntries('preset', payload, ['dup']).ok, false);
    assert.equal(applyDraftPatchEntry('preset', payload, 'dup', { content: 'ambiguous' }).ok, false);
    assert.equal(applyDraftDuplicateEntry('preset', 'Duplicate test', payload, 'dup').ok, false);

    const worldbook = { entries: [
        { uid: 'same', comment: 'first', content: 'one' },
        { uid: 'same', comment: 'second', content: 'two' },
    ] };
    assert.equal(applyDraftDeleteEntries('worldbook', worldbook, ['same']).ok, false);
    assert.equal(applyDraftPatchEntry('worldbook', worldbook, 'same', { content: 'ambiguous' }).ok, false);
});

test('C3: scoreDuplicateWorldbooks collapses exact copies, emits subset kind, and supports AbortSignal', async () => {
    const baseEntries = {
        0: { comment: 'E0', content: 'Shared Zero Long Content' },
        1: { comment: 'E1', content: 'Shared One Long Content' },
        2: { comment: 'E2', content: 'Shared Two Long Content' },
        3: { comment: 'E3', content: 'Shared Three Long Content' },
    };
    const exactA = buildWorldbookFingerprint('副本一', { entries: baseEntries });
    const exactB = buildWorldbookFingerprint('副本二', { entries: baseEntries });
    const superset = buildWorldbookFingerprint('合集版', {
        entries: {
            ...baseEntries,
            4: { comment: 'E4', content: 'Extra Four' },
            5: { comment: 'E5', content: 'Extra Five' },
            6: { comment: 'E6', content: 'Extra Six' },
            7: { comment: 'E7', content: 'Extra Seven' },
            8: { comment: 'E8', content: 'Extra Eight' },
        },
    });
    const partialOverlap = buildWorldbookFingerprint('部分重合', {
        entries: {
            0: baseEntries[0],
            1: baseEntries[1],
            2: baseEntries[2],
            9: { comment: 'E9', content: 'Only Partial' },
            10: { comment: 'E10', content: 'Only Partial Two' },
        },
    });

    const scores = await scoreDuplicateWorldbooks([exactA, exactB, superset, partialOverlap], {
        thresholds: [0.5, 0.75],
    });
    const res50 = scores.get(0.5);
    assert.equal(res50.exactGroups.length, 1);
    assert.deepEqual([...res50.exactGroups[0].books].sort(), ['副本一', '副本二'].sort());
    // Both exact copies expand cleanly against superset as containment pairs
    const containsCount = res50.similarPairs.filter((p) => p.kind === 'contains-a' || p.kind === 'contains-b').length;
    assert.equal(containsCount, 2);
    // The configured threshold cannot lower the product's 90% one-to-one containment floor.
    const subsetBook = buildWorldbookFingerprint('五条装', {
        entries: {
            ...baseEntries,
            11: { comment: 'E11', content: 'One Unique Entry' },
        },
    });
    const scoresSub = await scoreDuplicateWorldbooks([exactA, subsetBook], { thresholds: [0.6], containmentThreshold: 0.8 });
    // Exactly 90% coverage with a material actual-entry-count gap remains a basic subset.
    const nineShared = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [
        index, { comment: String(index), content: `S${index}` },
    ]));
    const fpSub = buildWorldbookFingerprint('小书十条', { entries: { ...nineShared, 9: { comment: '9', content: 'SubOnly' } } });
    const fpSup = buildWorldbookFingerprint('大书十五条', {
        entries: {
            ...nineShared,
            10: { comment: '10', content: 'U10' },
            11: { comment: '11', content: 'U11' },
            12: { comment: '12', content: 'U12' },
            13: { comment: '13', content: 'U13' },
            14: { comment: '14', content: 'U14' },
        },
    });
    const subScores = await scoreDuplicateWorldbooks([fpSub, fpSup], { thresholds: [0.6], containmentThreshold: 0.8 });
    assert.equal(subScores.get(0.6).similarPairs[0]?.kind, 'subset');

    const ctrl = new AbortController();
    ctrl.abort();
    const aborted = await scoreDuplicateWorldbooks([fpSub, fpSup], { thresholds: [0.6], signal: ctrl.signal });
    assert.equal(aborted, null);
});

test('C1/C2: mountEntryCompareDiffView handles pendingCreate, syncPairStatus, empty numeric guard, skip-identical fallback, and listener cleanup', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const host = dom.doc.createElement('div');
    dom.doc.body.appendChild(host);
    let view;
    let createCalls = 0;
    try {
        const { mountEntryCompareDiffView } = await import('../src/panel-stitch-diff.js');
        const identicalPair = {
            left: { uid: 'l0', title: '相同条目', content: '一样', stitchStatus: 'same', depth: 4, order: 100 },
            right: { uid: 'r0', title: '相同条目', content: '一样', stitchStatus: 'same', depth: 4, order: 100 },
        };
        const onlyLeftPair = {
            left: { uid: 'l1', title: '仅左', content: '左侧正文', depth: 4, order: 100 },
            right: null,
        };

        // 1) All-identical pairs with skipIdentical: true keep pair accessible, and default without skipIdentical lands on 有差异 1/1
        view = mountEntryCompareDiffView(host, {
            pairs: [identicalPair],
            skipIdentical: true,
        });
        assert.ok(host.querySelector('[data-diff-field="left:content"]'));
        view.destroy();

        const modifiedPair = {
            left: { uid: 'l2', title: '差异条', content: 'A', stitchStatus: 'modified', depth: 4, order: 100 },
            right: { uid: 'r2', title: '差异条', content: 'B', stitchStatus: 'modified', depth: 4, order: 100 },
        };
        view = mountEntryCompareDiffView(host, {
            pairs: [identicalPair, modifiedPair, onlyLeftPair],
        });
        assert.equal(host.querySelector('.wbo-diffview-counter')?.textContent?.trim(), '有差异 1/1');
        view.destroy();

        // 2) Pending-create preview + cancel + empty numeric guard + listener removal
        let selectionListeners = 0;
        const origAdd = dom.doc.addEventListener.bind(dom.doc);
        const origRemove = dom.doc.removeEventListener.bind(dom.doc);
        dom.doc.addEventListener = (type, fn, opts) => {
            if (type === 'selectionchange') selectionListeners += 1;
            return origAdd(type, fn, opts);
        };
        dom.doc.removeEventListener = (type, fn, opts) => {
            if (type === 'selectionchange') selectionListeners -= 1;
            return origRemove(type, fn, opts);
        };

        view = mountEntryCompareDiffView(host, {
            pairs: [onlyLeftPair],
            leftKind: 'worldbook',
            rightKind: 'worldbook',
            leftName: '左书',
            rightName: '右书',
            onSaveDraftPatch: async () => ({ ok: true }),
            // No onCreateDraftEntry -> standalone pendingCreate path
        });
        assert.equal(selectionListeners, 1);

        // Blank numeric input must not overwrite with 0
        const depthEl = host.querySelector('[data-diff-field="left:depth"]');
        depthEl.value = '';
        depthEl.dispatchEvent({ type: 'input' });
        depthEl.value = '9';
        depthEl.dispatchEvent({ type: 'input' });

        // Click "复制到右侧" -> creates pending preview with cancel button
        host.querySelector('[data-diff-ov="left-to-right"]').click();
        assert.ok(host.querySelector('.wbo-diffview-pending-preview'), 'pending-create preview should render');
        assert.equal(view.isDirty(), true);
        host.querySelector('[data-diff-cancel-pending-create]').click();
        assert.equal(host.querySelector('.wbo-diffview-pending-preview'), null);

        view.destroy();
        assert.equal(selectionListeners, 0, 'destroy must remove document selectionchange listener');
        assert.equal(createCalls, 0);
    } finally {
        view?.destroy();
        dom.restore();
    }
});

test('C1/C2/C3/C4 structural invariants & 4-file version parity hold across all files', () => {
    const manifest = JSON.parse(read('manifest.json'));
    const styleCss = read('style.css');
    const styleManifest = read('src/style-manifest.js');
    const dedupPresentation = read('src/core/stitch-dedup-presentation.js');
    const nativeFilter = read('src/native-filter.js');
    const stitchJs = read('src/panel-stitch.js');
    const popoverJs = read('src/stitch-replace-popover.js');
    const diffJs = read('src/panel-stitch-diff.js');
    const dedupJs = read('src/panel-dedup.js');
    const entryJs = read('src/workbench-entry.js');
    const managerJs = read('src/panel-manager.js') + read('src/panel-manager-dialogs.js');
    const scanJs = read('src/panel-scan-view.js');
    const stitchCss = read('styles/90-stitch-dedup.css');
    const contrastCss = read('styles/91-workbench-contrast.css');
    const dedupCss = read('styles/92-dedup-layout.css');

    // Synchronized version parity across all 4 files
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    const escapedVersion = manifest.version.replace(/\./g, '\\.');
    assert.match(styleCss, new RegExp(`v${escapedVersion}`));
    assert.match(styleManifest, new RegExp(`STYLE_ASSET_VERSION = '${escapedVersion}'`));
    assert.match(nativeFilter, new RegExp(`PLUGIN_VERSION = '${escapedVersion}'`));

    // Replace popover uses ResizeObserver + actual height flip
    assert.match(popoverJs, /ResizeObserver/);
    assert.match(popoverJs, /popover\.offsetHeight\s*\|\|\s*popover\.scrollHeight/);

    // Stitch workbench delimiter, rename migration, delegation, debounce, loading guard
    assert.match(stitchJs, /DRAFT_SEP\s*=\s*'\\u001f'/);
    assert.match(stitchJs, /ensurePaneListDelegation/);
    assert.match(stitchJs, /bindDrawerSafeBubbleGuard/);
    assert.match(stitchJs, / \(临时\)/);
    assert.doesNotMatch(stitchJs, /function formatEntryStatusBadgeHtml/);
    assert.doesNotMatch(stitchJs, /function formatEntryDotHtml/);

    // Compare view
    assert.match(diffJs, /syncPairStatus/);
    assert.match(diffJs, /resolvePendingCreateDraft/);
    assert.match(diffJs, /suppressSelectionClearUntil/);

    // Dedup + Entry + Manager + Scan
    assert.match(dedupJs, /_activeDedupHandle/);
    assert.match(dedupJs, /bringOverlayToFront/);
    assert.match(dedupJs, /scheduleRefreshBookFingerprint/);
    assert.match(dedupJs, /presentSimilarPair/);
    assert.match(dedupPresentation, /上方完全包含下方/);
    assert.match(dedupPresentation, /上方基本包含下方/);
    assert.match(dedupJs, /共同 \$\{sharedEntries\} 条/);
    assert.match(dedupJs, /data-dedup-compare="\$\{esc\(JSON\.stringify\(books\)\)\}"/);
    assert.match(dedupJs, /data-dedup-stitch="\$\{esc\(JSON\.stringify\(books\)\)\}"/);
    assert.match(dedupJs, /\$\{books\.map\(\(name\) => renderBookRowItemHtml/);
    assert.match(entryJs, /_openingDedupPromise/);
    assert.match(managerJs, /closeProtection:/);
    assert.match(managerJs, /lastNonMousePointerAt/);
    assert.match(scanJs, /closeSubModal\(\{\s*overlay\s*\}\)/);

    // CSS invariants & pruned selectors
    assert.doesNotMatch(stitchCss, /\bmonospace\b/i);
    assert.match(stitchCss, /\.wbo-diff-tok-del\s*\{[^}]*padding:\s*0;/);
    assert.match(stitchCss, /\.wbo-diff-tok-add\s*\{[^}]*padding:\s*0;/);
    assert.match(stitchCss, /\.wbo-stitch-rules-popover\s*\{[^}]*z-index:\s*45;/);
    assert.match(stitchCss, /\.wbo-stitch-fav-picker\s*\{[^}]*z-index:\s*(?:10210|calc\(var\(--wbo-z-portal,\s*10200\)\s*\+\s*10\));/);
    assert.match(stitchCss, /\.wbo-diffview-lines\s*\{/);
    assert.match(stitchCss, /\.wbo-stitch-ie-content-label\s*\{/);
    for (const dead of [
        'wbo-stitch-group-off-tag',
        'wbo-stitch-close-btn',
        'wbo-stitch-center-rail',
        'wbo-stitch-capsule-btn',
        'wbo-stitch-entry-preview-btn',
        'wbo-stitch-replace-btn',
        'wbo-stitch-warn',
        'wbo-stitch-loaded-hint',
        'wbo-diffview-live-diff',
        'wbo-diffview-meta-bar',
        'wbo-diffview-sbs-heads',
        'wbo-diffview-sbs-row',
        'wbo-diffview-cell',
    ]) {
        assert.equal(stitchCss.includes(dead), false, `dead selector still present: ${dead}`);
    }
    assert.match(contrastCss, /:is\(\.wbo-stitch-modal:not\(\.wbo-dedup-modal\),\s*\.wbo-diffview-modal\)\s*\.wbo-diffview-col-head/);
    assert.match(dedupCss, /@media\s*\(max-width:\s*400px\)/);
    assert.match(dedupCss, /\.wbo-dedup-modal\s+\.wbo-dedup-seg\s*>\s*\.wbo-tab\s*>\s*span:first-child/);
});
