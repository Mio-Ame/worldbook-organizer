import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEmptyPresetData } from '../src/core/stitch.js';
import { applyDraftBatchReplace, applyDraftCreateEntry, applyDraftPatchEntry, applyDraftStitchEntries, buildInlineDraftPatch, releaseCleanStitchSnapshots } from '../src/stitch-draft.js';
import { extractWorldbookEntriesForStitchFromPayload } from '../src/host.js';
import { extractEmbeddedCharacterBookPreview } from '../src/core/bindings.js';
import { mergeEntryPatchOntoRaw } from '../src/core/entries.js';

test('closing stitch discards only browse snapshots and keeps drafts and restore undo', () => {
    const dirty = { dirty: true, basePayload: { entries: {} }, draftPayload: { entries: { 0: { uid: 0 } } } };
    const restored = { dirty: false, basePayload: { entries: {} }, draftPayload: { entries: {} } };
    const restoreUndo = { targetKey: 'worldbook::restored', prevPayload: dirty.draftPayload };
    const session = {
        leftTarget: 'browse',
        drafts: new Map([['worldbook::browse', { dirty: false }], ['worldbook::dirty', dirty], ['worldbook::restored', restored]]),
        undoStack: [restoreUndo],
    };
    releaseCleanStitchSnapshots(session);
    assert.deepEqual([...session.drafts], [['worldbook::dirty', dirty], ['worldbook::restored', restored]]);
    assert.deepEqual(session.undoStack, [restoreUndo]);
    assert.equal(session.leftTarget, 'browse');
});

test('copy into an empty worldbook reports the new UID for draft grouping', () => {
    const source = { entries: { 3: { uid: 3, comment: 'Example', key: ['key'], content: 'Example content' } } };
    const target = { entries: {} };
    const result = applyDraftStitchEntries({ srcPayload: source, sourceUids: ['3'], dstPayload: target });
    assert.equal(result.summary.changedCount, 1);
    assert.deepEqual(result.addedKeys, Object.keys(result.nextPayload.entries));
    assert.deepEqual(target.entries, {});
});

test('copy into an empty preset reports identifiers rather than planner objects', () => {
    const source = { entries: { 3: { uid: 3, comment: 'Example', content: 'Example content' } } };
    const target = createEmptyPresetData();
    const result = applyDraftStitchEntries({ srcPayload: source, sourceUids: ['3'], dstKind: 'preset', dstPayload: target });
    assert.equal(result.summary.changedCount, 1);
    assert.deepEqual(result.addedKeys, result.nextPayload.prompts.map(({ identifier }) => identifier));
    assert.deepEqual(target.prompts, []);
});

test('batch replacement edits worldbook title and keys and counts only actual changes', () => {
    const original = { entries: { 1: { uid: 1, comment: 'Before', key: ['before'], content: 'Body' } } };
    const change = [{ uid: 1, title: 'After', keys: ['after'], content: 'Body' }];
    const result = applyDraftBatchReplace('worldbook', original, change);
    assert.equal(result.changedCount, 1);
    assert.equal(result.nextPayload.entries[1].comment, 'After');
    assert.deepEqual(result.nextPayload.entries[1].key, ['after']);
    assert.equal(applyDraftBatchReplace('worldbook', result.nextPayload, change).changedCount, 0);
    assert.equal(original.entries[1].comment, 'Before');
});

test('keeping a body-only edit leaves all omitted inline fields intact', () => {
    for (const kind of ['worldbook', 'preset']) {
        assert.deepEqual(buildInlineDraftPatch(kind, { content: 'Changed', dirty: true }), { content: 'Changed' });
    }
});

test('workbench mutations use draft paths, with native writes behind explicit save', () => {
    const source = readFileSync(new URL('../src/panel-stitch.js', import.meta.url), 'utf8');
    for (const name of [
        'reorderPresetEntryDirect', 'reorderPresetPromptGroupsDirect', 'copyEntryGroupToTargetDirect',
        'togglePresetPromptGroupEnabledDirect', 'batchReplaceEntriesDirect',
    ]) {
        assert.doesNotMatch(source, new RegExp(`\\b${name}\\(`));
    }
    assert.equal((source.match(/\brestoreTargetNativeSnapshotDirect\(/g) || []).length, 1);
});

test('inline edits commit before snapshot release, project save, host save, and close', () => {
    const source = readFileSync(new URL('../src/panel-stitch.js', import.meta.url), 'utf8');
    const visibility = source.slice(source.indexOf('const onVisibilityChange ='), source.indexOf("document.addEventListener('visibilitychange'"));
    assert.ok(visibility.indexOf('commitOpenInlineEditsToDrafts()') >= 0);
    assert.ok(visibility.indexOf('commitOpenInlineEditsToDrafts()') < visibility.indexOf('releaseCleanStitchSnapshots(session)'));
    assert.match(visibility, /if \(!committed\.ok\)[\s\S]*?return;/);

    const targetSwitch = source.slice(source.indexOf('async function loadSide('), source.indexOf('function handlePostSideLoadHooks('));
    assert.ok(targetSwitch.indexOf('commitOpenInlineEditsToDrafts()') < targetSwitch.indexOf('clearDraftsForSide(side)'));
    assert.ok(targetSwitch.indexOf('commitOpenInlineEditsToDrafts()') < targetSwitch.indexOf('releaseCleanStitchSnapshots(session)'));

    const commitFn = source.slice(source.indexOf('function commitOpenInlineEditsToDrafts('), source.indexOf('function markActiveProjectDirty('));
    assert.match(commitFn, /if \(!res\?\.ok\)[\s\S]*?return \{ ok: false/);
    assert.ok(commitFn.indexOf('if (!res?.ok)') < commitFn.indexOf('state.draftEdits.delete(k)'));

    const projectSave = source.slice(source.indexOf('const performSave = async (overwriteCurrent)'), source.indexOf('body.querySelector(\'[data-proj-save-overwrite]'));
    assert.match(projectSave, /if \(!committed\.ok\)[\s\S]*?return;/);
    assert.ok(projectSave.indexOf('if (!committed.ok)') < projectSave.indexOf('saveStitchProject(snapshot'));
});

test('deleting a preset group uses effective assignments, and dissolving preserves every prompt', async () => {
    const { applyDraftDeletePresetGroupWithEntries, applyDraftDissolvePresetGroup, extractEntriesFromDraftPayload } = await import('../src/stitch-draft.js');
    const payload = {
        prompts: [{ identifier: 'A', group: 'Old' }, { identifier: 'B', group: 'Old', folder: 'keep' }],
        prompt_order: [{ order: [{ identifier: 'A' }, { identifier: 'B' }] }],
        extensions: { worldbook_organizer: { presetPromptGroups: {
            stitchLayout: true,
            groups: [{ id: 'g1', name: 'Old', members: ['A', 'B'] }, { id: 'g2', name: 'Other', members: ['A'] }],
            prompts: { A: 'g1', B: 'g2' },
        } } },
    };
    const deleted = applyDraftDeletePresetGroupWithEntries(payload, 'g1', { confirmedIds: ['A'] });
    assert.equal(deleted.ok, true, deleted.error);
    assert.equal(deleted.deletedEntryCount, 1);
    assert.deepEqual(deleted.nextPayload.prompts, [payload.prompts[1]]);
    assert.deepEqual(deleted.nextPayload.prompt_order[0].order, [{ identifier: 'B' }]);
    assert.equal(applyDraftDeletePresetGroupWithEntries(payload, 'g1', { confirmedIds: [] }).ok, false);
    const dissolved = applyDraftDissolvePresetGroup(payload, 'g1');
    assert.equal(dissolved.ok, true, dissolved.error);
    assert.deepEqual(dissolved.nextPayload.prompts, payload.prompts);
    assert.deepEqual(extractEntriesFromDraftPayload('preset', '', dissolved.nextPayload).groupConfig.assignments, { B: 'g2' });

    const legacy = structuredClone(payload);
    legacy.extensions.worldbook_organizer.presetPromptGroups.groups = [{ name: 'Old' }, { name: 'Other' }];
    legacy.extensions.worldbook_organizer.presetPromptGroups.prompts = { A: 'pg_0', B: 'pg_1' };
    const legacyResult = applyDraftDeletePresetGroupWithEntries(legacy, 'pg_0', { confirmedIds: ['A'] });
    assert.equal(legacyResult.ok, true, legacyResult.error);
    assert.deepEqual(extractEntriesFromDraftPayload('preset', '', legacyResult.nextPayload).groupConfig.assignments, { B: 'pg_1' });
});

test('P0-1: stitch extraction, infinite char preview, and untitled inline patch preserve >6 keys, empty comment, selective, and role', () => {
    const tenKeys = Array.from({ length: 10 }, (_, idx) => `kw_${idx + 1}`);
    const wbPayload = {
        entries: {
            0: {
                uid: 0,
                comment: '',
                key: tenKeys,
                keysecondary: ['sub_1'],
                content: 'Body',
                constant: false,
                selective: false,
                position: 4,
                depth: 3,
                order: 25,
                role: 2,
            },
        },
    };
    const [extracted] = extractWorldbookEntriesForStitchFromPayload(wbPayload);
    assert.equal(extracted.keys.length, 10);
    assert.deepEqual(extracted.keys, tenKeys);
    assert.equal(extracted.rawComment, '');
    assert.equal(extracted.selective, false);
    assert.equal(extracted.role, 2);

    const charPreview = extractEmbeddedCharacterBookPreview({
        name: 'TestChar',
        data: { character_book: { entries: [{ id: 1, comment: '', keys: tenKeys, secondary_keys: ['sub_1'], content: 'Body', constant: false }] } },
    }, Infinity);
    assert.equal(charPreview.entries[0].keys.length, 10);
    assert.equal(charPreview.entries[0].rawComment, '');
    assert.deepEqual(charPreview.entries[0].secondaryKeys, ['sub_1']);

    const patch = buildInlineDraftPatch('worldbook', { content: 'Updated body', constant: false, dirty: true });
    assert.deepEqual(patch, { content: 'Updated body', constant: false });
    const merged = mergeEntryPatchOntoRaw(wbPayload.entries[0], patch);
    assert.equal(merged.comment, '');
    assert.deepEqual(merged.key, tenKeys);
    assert.equal(merged.selective, false);
    assert.equal(merged.role, 2);

    const patchedDraft = applyDraftPatchEntry('worldbook', wbPayload, '0', { ...patch, role: 1 });
    assert.equal(patchedDraft.ok, true);
    assert.equal(patchedDraft.nextPayload.entries[0].selective, false);
    assert.equal(patchedDraft.nextPayload.entries[0].role, 1);
    assert.deepEqual(patchedDraft.nextPayload.entries[0].key, tenKeys);
});

test('P0-2: stitching WB->Preset and Favorites(WB)->Preset/WB preserves titles, role, enabled, and placement without double conversion', () => {
    const wbPayload = {
        entries: {
            7: {
                uid: 7,
                comment: '规则条目',
                key: ['k1'],
                content: 'Rule body',
                disable: false,
                position: 4,
                depth: 2,
                order: 55,
                role: 2,
            },
        },
    };
    const wbToPreset = applyDraftStitchEntries({
        srcKind: 'worldbook',
        srcPayload: wbPayload,
        sourceUids: ['7'],
        dstKind: 'preset',
        dstPayload: createEmptyPresetData(),
    });
    assert.equal(wbToPreset.ok, true);
    const createdPrompt = wbToPreset.nextPayload.prompts[0];
    assert.equal(createdPrompt.name, '规则条目');
    assert.equal(createdPrompt.role, 'assistant');
    assert.equal(createdPrompt.injection_position, 1);
    assert.equal(createdPrompt.injection_depth, 2);
    assert.equal(createdPrompt.injection_order, 55);
    assert.equal(wbToPreset.nextPayload.prompt_order[0].order[0].enabled, true);

    const favItems = [{
        uid: 'fav-wb-1',
        sourceKind: 'worldbook',
        title: '收藏规则',
        content: 'Fav body',
        keys: ['fk1'],
        secondaryKeys: ['fsk1'],
        constant: false,
        disabled: true,
        position: 4,
        depth: 6,
        order: 88,
        role: 1,
    }];
    const favToPreset = applyDraftStitchEntries({
        srcKind: 'favorites',
        srcItems: favItems,
        sourceUids: ['fav-wb-1'],
        dstKind: 'preset',
        dstPayload: createEmptyPresetData(),
    });
    assert.equal(favToPreset.ok, true);
    const favPrompt = favToPreset.nextPayload.prompts[0];
    assert.equal(favPrompt.name, '收藏规则');
    assert.equal(favPrompt.role, 'user');
    assert.equal(favPrompt.injection_position, 1);
    assert.equal(favPrompt.injection_depth, 6);
    assert.equal(favPrompt.injection_order, 88);
    assert.equal(favToPreset.nextPayload.prompt_order[0].order[0].enabled, true, 'single favorite opens its new preset prompt');

    const favToWb = applyDraftStitchEntries({
        srcKind: 'favorites',
        srcItems: favItems,
        sourceUids: ['fav-wb-1'],
        dstKind: 'worldbook',
        dstPayload: { entries: {} },
    });
    assert.equal(favToWb.ok, true);
    const wbEntry = Object.values(favToWb.nextPayload.entries)[0];
    assert.equal(wbEntry.comment, '收藏规则');
    assert.equal(wbEntry.disable, false, 'single favorite opens its new worldbook entry');
    assert.deepEqual(wbEntry.keysecondary, ['fsk1']);
    assert.equal(wbEntry.position, 4);
    assert.equal(wbEntry.depth, 6);
    assert.equal(wbEntry.order, 88);
    assert.equal(wbEntry.role, 1);
});

test('P0-3: applyDraftCreateEntry on preset avoids identifier collisions, appends prompt_order, and preserves placement fields', () => {
    const presetPayload = {
        prompts: [
            { identifier: 'main', name: 'Main', content: 'A', role: 'system' },
        ],
        prompt_order: [
            {
                character_id: 100001,
                order: [
                    { identifier: 'main', enabled: true },
                    { identifier: 'orphan_id', enabled: true },
                ],
            },
        ],
    };
    const res = applyDraftCreateEntry('preset', presetPayload, {
        title: '新建提示词',
        content: 'New prompt body',
        role: 'assistant',
        position: 1,
        depth: 5,
        order: 77,
    });
    assert.equal(res.ok, true);
    assert.ok(res.uid && res.uid !== 'main' && res.uid !== 'orphan_id');
    assert.equal(res.nextPayload.prompts.length, 2);
    const created = res.nextPayload.prompts.find((p) => p.identifier === res.uid);
    assert.equal(created.name, '新建提示词');
    assert.equal(created.role, 'assistant');
    assert.equal(created.injection_position, 1);
    assert.equal(created.injection_depth, 5);
    assert.equal(created.injection_order, 77);
    assert.equal(res.nextPayload.prompt_order[0].order.some((o) => o.identifier === res.uid && o.enabled === true), true);
});

test('validateImportedBookJson supports preset prompts/prompt_order, array entries, and mismatch detection', async () => {
    const { validateImportedBookJson } = await import('../src/host-preset.js');
    const presetJson = JSON.stringify({
        prompts: [{ identifier: 'a', name: 'Rule', content: 'Body' }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'a', enabled: true }] }],
    });
    const orderOnlyPreset = JSON.stringify({
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'a', enabled: true }] }],
    });
    const wbArrayJson = JSON.stringify({ entries: [{ uid: 0, comment: 'E0', content: 'C0' }] });

    assert.equal(validateImportedBookJson(presetJson, 'preset').ok, true);
    assert.equal(validateImportedBookJson(orderOnlyPreset, 'preset').ok, true);
    const wbArrRes = validateImportedBookJson(wbArrayJson, 'worldbook');
    assert.equal(wbArrRes.ok, true);
    assert.equal(wbArrRes.count, 1);

    const presetInWb = validateImportedBookJson(presetJson, 'worldbook');
    assert.equal(presetInWb.ok, false);
    assert.equal(presetInWb.mismatch, true);
    assert.equal(presetInWb.detectedKind, 'preset');
    assert.equal(presetInWb.count, 1);

    const wbInPreset = validateImportedBookJson(wbArrayJson, 'preset');
    assert.equal(wbInPreset.ok, false);
    assert.equal(wbInPreset.mismatch, true);
    assert.equal(wbInPreset.detectedKind, 'worldbook');

    const garbage = validateImportedBookJson('{"foo":1}', 'preset');
    assert.equal(garbage.ok, false);
    assert.notEqual(garbage.mismatch, true);
});

test('stitching and reordering into third-party object-mapped presetPromptGroups stay inside target groups without shadowing', async () => {
    const {
        applyDraftCreatePresetGroup,
        applyDraftDissolvePresetGroup,
        applyDraftDuplicateEntry,
        applyDraftRenamePresetGroup,
        applyDraftReorderEntries,
        applyDraftReorderPresetGroups,
        applyDraftTogglePresetGroupEnabled,
        extractEntriesFromDraftPayload,
    } = await import('../src/stitch-draft.js');

    const basePreset = {
        prompts: [
            { identifier: 'p1', name: '甲一', content: 'A1', enabled: true },
            { identifier: 'p2', name: '甲二', content: 'A2', enabled: true },
            { identifier: 'p3', name: '乙一', content: 'B1', enabled: true },
            { identifier: 'u1', name: '独立', content: 'U1', enabled: true },
        ],
        prompt_order: [
            {
                character_id: 100001,
                order: [
                    { identifier: 'p1', enabled: true },
                    { identifier: 'p2', enabled: true },
                    { identifier: 'p3', enabled: true },
                    { identifier: 'u1', enabled: true },
                ],
            },
        ],
        extensions: {
            custom_preset_groups: {
                presetPromptGroups: {
                    groups: [
                        { id: 'grp_a', name: '分组甲', enabled: true },
                        { id: 'grp_b', name: '分组乙', enabled: true },
                        { id: 'grp_empty', name: '空分组', enabled: true },
                    ],
                    prompts: {
                        p1: { groupId: 'grp_a' },
                        p2: { groupId: 'grp_a' },
                        p3: { groupId: 'grp_b' },
                    },
                },
            },
        },
    };

    const wbSource = {
        entries: {
            1: { uid: 1, comment: '拖入甲组', content: 'From WB 1' },
            2: { uid: 2, comment: '拖入空组一', content: 'From WB 2' },
            3: { uid: 3, comment: '拖入空组二', content: 'From WB 3' },
        },
    };

    // 1. Drop WB entry into collapsed/bottom of grp_a (insertBeforeUid = null, dropGroupId = 'grp_a')
    const stitchedToA = applyDraftStitchEntries({
        srcKind: 'worldbook',
        srcPayload: wbSource,
        sourceUids: ['1'],
        dstKind: 'preset',
        dstPayload: basePreset,
        dropGroupId: 'grp_a',
    });
    assert.equal(stitchedToA.ok, true);
    const idA = stitchedToA.addedKeys[0];
    assert.equal(stitchedToA.nextPayload.extensions.worldbook_organizer, undefined, 'must not shadow third-party presetPromptGroups');
    assert.deepEqual(
        stitchedToA.nextPayload.extensions.custom_preset_groups.presetPromptGroups.prompts[idA],
        { groupId: 'grp_a' },
        'third-party object assignment format must be preserved',
    );
    assert.deepEqual(
        stitchedToA.nextPayload.prompt_order[0].order.map((x) => x.identifier),
        ['p1', 'p2', idA, 'p3', 'u1'],
        'new entry must be placed inside grp_a span in prompt_order before grp_b and ungrouped',
    );
    assert.equal(extractEntriesFromDraftPayload('preset', 'P', stitchedToA.nextPayload).groupConfig.assignments[idA], 'grp_a');

    // 2. Multi-select WB entries dropped into empty grp_empty
    const stitchedToEmpty = applyDraftStitchEntries({
        srcKind: 'worldbook',
        srcPayload: wbSource,
        sourceUids: ['2', '3'],
        dstKind: 'preset',
        dstPayload: stitchedToA.nextPayload,
        dropGroupId: 'grp_empty',
    });
    assert.equal(stitchedToEmpty.ok, true);
    const [e1, e2] = stitchedToEmpty.addedKeys;
    assert.deepEqual(
        stitchedToEmpty.nextPayload.extensions.custom_preset_groups.presetPromptGroups.prompts[e1],
        { groupId: 'grp_empty' },
    );
    assert.deepEqual(
        stitchedToEmpty.nextPayload.extensions.custom_preset_groups.presetPromptGroups.prompts[e2],
        { groupId: 'grp_empty' },
    );
    assert.deepEqual(
        stitchedToEmpty.nextPayload.prompt_order[0].order.map((x) => x.identifier),
        ['p1', 'p2', idA, 'p3', e1, e2, 'u1'],
        'entries dropped into trailing empty group stay ahead of ungrouped',
    );

    // 3. Preset -> Preset strips source inline `group` and assigns into target third-party group
    const inlineSrcPreset = {
        prompts: [{ identifier: 'src_inline', name: '源内联', content: 'Inline body', group: '旧源分组', enabled: true }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'src_inline', enabled: true }] }],
    };
    const presetToB = applyDraftStitchEntries({
        srcKind: 'preset',
        srcPayload: inlineSrcPreset,
        sourceUids: ['src_inline'],
        dstKind: 'preset',
        dstPayload: basePreset,
        dropGroupId: 'grp_b',
        insertBeforeUid: 'p3',
    });
    const srcAddedId = presetToB.addedKeys[0];
    const addedRawPrompt = presetToB.nextPayload.prompts.find((p) => p.identifier === srcAddedId);
    assert.equal(addedRawPrompt.group, undefined, 'source inline group must be stripped on stitch');
    assert.deepEqual(
        presetToB.nextPayload.extensions.custom_preset_groups.presetPromptGroups.prompts[srcAddedId],
        { groupId: 'grp_b' },
    );
    assert.deepEqual(
        presetToB.nextPayload.prompt_order[0].order.map((x) => x.identifier),
        ['p1', 'p2', srcAddedId, 'p3', 'u1'],
    );

    // 4. Favorites -> Preset into grp_b
    const favToB = applyDraftStitchEntries({
        srcKind: 'favorites',
        srcItems: [{ uid: 'fav-1', sourceKind: 'worldbook', title: '收藏条目', content: 'Fav body', constant: true }],
        sourceUids: ['fav-1'],
        dstKind: 'preset',
        dstPayload: basePreset,
        dropGroupId: 'grp_b',
    });
    const favAddedId = favToB.addedKeys[0];
    assert.deepEqual(
        favToB.nextPayload.extensions.custom_preset_groups.presetPromptGroups.prompts[favAddedId],
        { groupId: 'grp_b' },
    );

    // 5. Same-pane reorder into grp_empty / collapsed grp_a / __ungrouped__ writes directly to third-party holder
    const reorderedToEmpty = applyDraftReorderEntries('preset', 'P', basePreset, ['u1'], {
        targetUid: null,
        targetGroupId: 'grp_empty',
    });
    assert.equal(reorderedToEmpty.ok, true);
    assert.equal(reorderedToEmpty.nextPayload.extensions.worldbook_organizer, undefined);
    assert.deepEqual(
        reorderedToEmpty.nextPayload.extensions.custom_preset_groups.presetPromptGroups.prompts.u1,
        { groupId: 'grp_empty' },
    );
    assert.deepEqual(
        reorderedToEmpty.nextPayload.prompt_order[0].order.map((x) => x.identifier),
        ['p1', 'p2', 'p3', 'u1'],
    );

    const duped = applyDraftDuplicateEntry('preset', 'P', basePreset, 'p1');
    assert.equal(duped.ok, true);
    assert.equal(duped.nextPayload.extensions.worldbook_organizer, undefined);
    assert.deepEqual(
        duped.nextPayload.extensions.custom_preset_groups.presetPromptGroups.prompts[duped.uid],
        { groupId: 'grp_a' },
    );

    const createdGrp = applyDraftCreatePresetGroup(basePreset, '新三方组', ['u1']);
    assert.equal(createdGrp.ok, true);
    assert.deepEqual(
        createdGrp.nextPayload.extensions.custom_preset_groups.presetPromptGroups.prompts.u1,
        { groupId: createdGrp.groupId },
    );
    const renamedGrp = applyDraftRenamePresetGroup(createdGrp.nextPayload, 'grp_a', '分组甲改');
    assert.equal(renamedGrp.nextPayload.extensions.custom_preset_groups.presetPromptGroups.groups[0].name, '分组甲改');
    const toggledGrp = applyDraftTogglePresetGroupEnabled(renamedGrp.nextPayload, 'grp_a', false);
    assert.equal(toggledGrp.nextPayload.extensions.custom_preset_groups.presetPromptGroups.groups[0].enabled, false);
    const reorderedGrps = applyDraftReorderPresetGroups(toggledGrp.nextPayload, ['grp_b', 'grp_a']);
    assert.equal(reorderedGrps.nextPayload.extensions.custom_preset_groups.presetPromptGroups.groups[0].id, 'grp_b');
    const dissolvedGrp = applyDraftDissolvePresetGroup(reorderedGrps.nextPayload, 'grp_a');
    assert.equal(dissolvedGrp.nextPayload.extensions.custom_preset_groups.presetPromptGroups.prompts.p1, undefined);
    assert.equal(dissolvedGrp.nextPayload.extensions.worldbook_organizer, undefined);
});

test('range-boundary extensions.entryGrouping supports inclusive and exclusive drag/drop and reorder', async () => {
    const {
        applyDraftReorderEntries,
        extractEntriesFromDraftPayload,
    } = await import('../src/stitch-draft.js');

    const preset = {
        prompts: [
            { identifier: 'inc_1', name: '包一', content: '1', enabled: true },
            { identifier: 'inc_2', name: '包二', content: '2', enabled: true },
            { identifier: 'ex_start', name: '开界', content: 'S', enabled: true },
            { identifier: 'ex_1', name: '内一', content: 'E1', enabled: true },
            { identifier: 'ex_end', name: '闭界', content: 'E', enabled: true },
            { identifier: 'free_1', name: '游离', content: 'F', enabled: true },
        ],
        prompt_order: [
            {
                character_id: 100001,
                order: ['inc_1', 'inc_2', 'ex_start', 'ex_1', 'ex_end', 'free_1'].map((id) => ({ identifier: id, enabled: true })),
            },
        ],
        extensions: {
            entryGrouping: [
                { id: 'eg_inc', name: '包含组', startIdentifier: 'inc_1', endIdentifier: 'inc_2', mode: 'inclusive', enabled: true },
                { id: 'eg_ex', name: '排他组', startIdentifier: 'ex_start', endIdentifier: 'ex_end', mode: 'exclusive', enabled: true },
            ],
        },
    };

    const initialCfg = extractEntriesFromDraftPayload('preset', 'Range', preset).groupConfig;
    assert.deepEqual(initialCfg.assignments, { inc_1: 'eg_inc', inc_2: 'eg_inc', ex_1: 'eg_ex' });

    const wb = { entries: { 1: { uid: 1, comment: '加进包含', content: 'New Inc' }, 2: { uid: 2, comment: '加进排他', content: 'New Ex' } } };
    const intoInc = applyDraftStitchEntries({
        srcKind: 'worldbook',
        srcPayload: wb,
        sourceUids: ['1'],
        dstKind: 'preset',
        dstPayload: preset,
        dropGroupId: 'eg_inc',
    });
    const newIncId = intoInc.addedKeys[0];
    assert.equal(intoInc.nextPayload.extensions.entryGrouping[0].endIdentifier, newIncId);
    assert.equal(extractEntriesFromDraftPayload('preset', 'Range', intoInc.nextPayload).groupConfig.assignments[newIncId], 'eg_inc');

    const intoEx = applyDraftStitchEntries({
        srcKind: 'worldbook',
        srcPayload: wb,
        sourceUids: ['2'],
        dstKind: 'preset',
        dstPayload: intoInc.nextPayload,
        dropGroupId: 'eg_ex',
    });
    const newExId = intoEx.addedKeys[0];
    assert.equal(intoEx.nextPayload.extensions.entryGrouping[1].endIdentifier, 'ex_end');
    assert.equal(extractEntriesFromDraftPayload('preset', 'Range', intoEx.nextPayload).groupConfig.assignments[newExId], 'eg_ex');

    const movedFree = applyDraftReorderEntries('preset', 'Range', preset, ['free_1'], {
        targetUid: null,
        targetGroupId: 'eg_inc',
    });
    assert.equal(movedFree.nextPayload.extensions.entryGrouping[0].endIdentifier, 'free_1');
    assert.equal(extractEntriesFromDraftPayload('preset', 'Range', movedFree.nextPayload).groupConfig.assignments.free_1, 'eg_inc');
});
