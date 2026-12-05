import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEmptyPresetData } from '../src/core/stitch.js';
import { applyDraftBatchReplace, applyDraftStitchEntries, buildInlineDraftPatch, releaseCleanStitchSnapshots } from '../src/stitch-draft.js';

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
