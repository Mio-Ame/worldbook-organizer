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
    assert.equal(favToPreset.nextPayload.prompt_order[0].order[0].enabled, false);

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
