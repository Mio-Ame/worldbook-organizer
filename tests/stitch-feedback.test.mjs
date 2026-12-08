import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeEntrySyntax } from '../src/core/syntax.js';
import { buildGroupedSectionsForEntries, createEmptyPresetData } from '../src/core/stitch.js';
import { computeInlineTokenDiff } from '../src/core/stitch-diff.js';
import { applyDraftCreateEntry, applyDraftPatchEntry, applyDraftReorderEntries, applyDraftToggleEntry, extractEntriesFromDraftPayload } from '../src/stitch-draft.js';
import { createEmptyPresetDirect, fetchPresetNames, fetchPresetPayloadUncached, restoreTargetNativeSnapshotDirect, saveImportedBookDirect } from '../src/host-preset.js';

test('new worldbook entries keep native titles, distinct UIDs and independent drafts', () => {
    let payload = { entries: { 0: { uid: 4, comment: '旧条目' }, 4: { uid: 8, comment: '另一条' } } };
    const newUids = [];
    for (const title of ['第一条', '第二条', '第三条']) {
        const result = applyDraftCreateEntry('worldbook', payload, { title, keys: [title], content: title });
        assert.equal(result.ok, true);
        payload = result.nextPayload;
        newUids.push(result.uid);
        assert.equal(String(payload.entries[result.uid].uid), result.uid);
        assert.equal(payload.entries[result.uid].comment, title);
        assert.deepEqual(payload.entries[result.uid].key, [title]);
    }
    assert.equal(new Set(newUids).size, 3);
    const patched = applyDraftPatchEntry('worldbook', payload, newUids[1], { content: '单独更改' }).nextPayload;
    assert.deepEqual(newUids.map((uid) => patched.entries[uid].content), ['第一条', '单独更改', '第三条']);
    assert.equal(payload.entries[newUids[1]].content, '第二条');
    assert.equal(applyDraftPatchEntry('worldbook', payload, '4', { content: '指定旧条目' }).nextPayload.entries[0].content, '指定旧条目');
});

test('preset entry toggle returns a changed draft payload', () => {
    const payload = { prompts: [{ identifier: 'one', enabled: true }] };
    const result = applyDraftToggleEntry('preset', payload, 'one', false);
    assert.equal(result.ok, true);
    assert.equal(result.nextPayload.prompts[0].enabled, false);
    assert.equal(payload.prompts[0].enabled, true);
});

test('opening then closing a legacy entry with an enabled flag returns to its original switch state', () => {
    const payload = { entries: { 0: { uid: 0, enabled: false } } };
    const opened = applyDraftToggleEntry('worldbook', payload, '0', true);
    const closed = applyDraftToggleEntry('worldbook', opened.nextPayload, '0', false);
    assert.equal(opened.toggleBefore, closed.toggleAfter);
});

test('consecutive toggles retain the first snapshot and cancel only on return to its state', async () => {
    const { recordStitchUndo, describeStitchUndo } = await import('../src/stitch-undo.js');
    const stack = [];
    const first = { targetKey: 'preset:one', toggleKey: 'group:g', toggleBefore: '[true,true,false]', prevPayload: {} };
    recordStitchUndo(stack, { ...first, toggleAfter: '[false,false,false]', label: '关闭「组」' });
    recordStitchUndo(stack, { ...first, toggleBefore: '[false,false,false]', toggleAfter: '[true,true,true]', label: '开启「组」' });
    assert.equal(stack.length, 1);
    assert.equal(stack[0].prevPayload, first.prevPayload);
    assert.match(describeStitchUndo(stack), /开启「组」/);
    const cancelled = recordStitchUndo(stack, { ...first, toggleAfter: first.toggleBefore });
    assert.equal(cancelled.prevPayload, first.prevPayload);
    assert.equal(stack.length, 0);

    recordStitchUndo(stack, { ...first, toggleAfter: '[false,false,false]' });
    recordStitchUndo(stack, { targetKey: 'preset:one', label: '正文' });
    recordStitchUndo(stack, { ...first, toggleAfter: '[true,true,true]' });
    assert.equal(stack.length, 3);
});

test('one-click copy keeps the full preset prompt directly below the source in its group', async () => {
    const { applyDraftDuplicateEntry } = await import('../src/stitch-draft.js');
    const payload = {
        prompts: [
            { identifier: 'a', name: '状态', content: '原文', enabled: true, role: 'system', custom: { depth: 3 } },
            { identifier: 'b', name: '下一条', enabled: true },
        ],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'a', enabled: false }, { identifier: 'b', enabled: true }] }],
        extensions: { worldbook_organizer: { presetPromptGroups: { groups: [{ id: 'g', name: '组' }], prompts: { a: 'g', b: 'g' } } } },
    };
    const result = applyDraftDuplicateEntry('preset', '填充预设', payload, 'a');
    const { entries, groupConfig } = extractEntriesFromDraftPayload('preset', '填充预设', result.nextPayload);
    assert.deepEqual(entries.map(({ uid, title }) => [uid, title]), [['a', '状态'], [result.uid, '状态 (1)'], ['b', '下一条']]);
    assert.equal(groupConfig.assignments[result.uid], 'g');
    assert.equal(entries[1].disabled, true);
    assert.deepEqual(result.nextPayload.prompts.find(({ identifier }) => identifier === result.uid).custom, { depth: 3 });
    assert.equal(payload.prompts.length, 2);
});

test('one-click worldbook copy duplicates native fields and inserts immediately below', async () => {
    const { applyDraftDuplicateEntry } = await import('../src/stitch-draft.js');
    const payload = { entries: {
        6: { uid: 6, comment: '状态', content: '相同', displayIndex: 0, key: ['词'], extensions: { custom: true } },
        8: { uid: 8, comment: '下一条', displayIndex: 1 },
    } };
    const { nextPayload, uid } = applyDraftDuplicateEntry('worldbook', '目标世界书', payload, '6');
    assert.deepEqual(extractEntriesFromDraftPayload('worldbook', '目标世界书', nextPayload).entries.map((entry) => entry.uid), ['6', uid, '8']);
    assert.equal(nextPayload.entries[uid].comment, '状态 (1)');
    assert.deepEqual(nextPayload.entries[uid].key, ['词']);
    assert.equal(nextPayload.entries[uid].extensions.custom, true);
    assert.equal(payload.entries[8].displayIndex, 1);
});

test('syntax alerts select individual tokens using UTF-16 offsets', () => {
    const value = '😀正文 <USER_CHARACTER> 很长的正文\n{{其他说明\n【【';
    assert.deepEqual(analyzeEntrySyntax(value).issues.map(({ start, end }) => value.slice(start, end)),
        ['<USER_CHARACTER>', '{{', '【']);
});

test('inline diff highlights a rewrite and absorbs isolated shared punctuation', () => {
    const left = '禁令的告示，压在沉重的石板下面。';
    const right = '清晨的雨水，漫过荒田与村口。';
    assert.deepEqual(computeInlineTokenDiff(left, right), {
        leftSegments: [{ type: 'del', text: left }],
        rightSegments: [{ type: 'add', text: right }],
    });
    const similar = computeInlineTokenDiff('开头保持一致甲、乙，余下内容全部相同', '开头保持一致丙、丁，余下内容全部相同');
    assert.deepEqual(similar.leftSegments, [
        { type: 'same', text: '开头保持一致' },
        { type: 'del', text: '甲、乙' },
        { type: 'same', text: '，余下内容全部相同' },
    ]);
});

test('worldbook moves the selected rows together without changing injection order or source data', () => {
    const payload = { entries: {
        0: { uid: 0, displayIndex: 0, order: 98 },
        1: { uid: 1, displayIndex: 1, order: 17 },
        2: { uid: 2, displayIndex: 2, order: 53 },
        3: { uid: 3, displayIndex: 3, order: 11 },
    }, originalData: { entries: [{ id: 0, extensions: {} }] } };
    const result = applyDraftReorderEntries('worldbook', '本栏', payload, ['2', '0'], { targetUid: null });
    assert.equal(result.ok, true);
    assert.deepEqual(extractEntriesFromDraftPayload('worldbook', '本栏', result.nextPayload).entries.map(({ uid }) => String(uid)), ['1', '3', '0', '2']);
    assert.equal(result.nextPayload.entries[0].order, 98);
    assert.equal(result.nextPayload.originalData.entries[0].extensions.display_index, 2);
    assert.equal(payload.entries[0].displayIndex, 0);
});

test('preset moves selected rows to another group or to ungrouped', () => {
    const payload = {
        prompts: ['a', 'b', 'c', 'd'].map((id) => ({ identifier: id, name: id, group: id === 'd' ? '乙' : '甲' })),
        prompt_order: [{ character_id: 100001, order: ['a', 'b', 'c', 'd'].map((id) => ({ identifier: id, enabled: id !== 'b' })) }],
    };
    const view = (data) => {
        const { entries, groupConfig } = extractEntriesFromDraftPayload('preset', '本栏', data);
        return buildGroupedSectionsForEntries(entries, groupConfig).map((group) => group.entries.map(({ uid }) => uid));
    };
    const moved = applyDraftReorderEntries('preset', '本栏', payload, ['b', 'a'], { targetUid: 'd', targetGroupId: 'pg_1' });
    assert.deepEqual(view(moved.nextPayload), [['c'], ['a', 'b', 'd']]);
    assert.equal(moved.nextPayload.prompt_order[0].order.find((item) => item.identifier === 'b').enabled, false);
    const ungrouped = applyDraftReorderEntries('preset', '本栏', moved.nextPayload, ['b'], { targetGroupId: '__ungrouped__' });
    assert.deepEqual(view(ungrouped.nextPayload), [['c'], ['a', 'd'], ['b']]);
    assert.deepEqual(view(payload), [['a', 'b', 'c'], ['d']]);
});

test('preset display order can move an unordered prompt without changing native order membership', () => {
    const payload = {
        prompts: ['a', 'b', 'c'].map((id) => ({ identifier: id, name: id })),
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'a', enabled: true }, { identifier: 'b', enabled: false }] }],
    };
    const { nextPayload } = applyDraftReorderEntries('preset', '本栏', payload, ['c'], { targetUid: 'b' });
    assert.deepEqual(extractEntriesFromDraftPayload('preset', '本栏', nextPayload).entries.map(({ uid }) => uid), ['a', 'c', 'b']);
    assert.deepEqual(nextPayload.prompt_order, payload.prompt_order);
});

test('creating, copying a draft, and saving it use the background preset file path', async (t) => {
    const before = { active: '活动预设', settingsWrites: 0, selectionEvents: 0 };
    const host = { ...before };
    const files = new Map();
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url === '/api/settings/get') {
            return { ok: true, json: () => ({
                openai_setting_names: [...files.keys()],
                openai_settings: [...files.values()].map((payload) => JSON.stringify(payload)),
            }) };
        }
        if (url === '/api/presets/get') return { ok: false, status: 404 };
        assert.equal(url, '/api/presets/save');
        const { name, preset } = JSON.parse(options.body);
        files.set(name, preset);
        return { ok: true };
    });
    const oldHost = globalThis.SillyTavern;
    t.after(() => { globalThis.SillyTavern = oldHost; });
    globalThis.SillyTavern = { getContext: () => ({
        getPresetManager: () => ({
            getAllPresets: () => ['活动预设'],
            savePreset: (name) => { host.active = name; host.selectionEvents += 1; },
        }),
        saveSettingsDebounced: () => { host.settingsWrites += 1; },
    }) };
    assert.equal((await createEmptyPresetDirect('新建预设')).ok, true);
    const draft = createEmptyPresetData();
    draft.prompts.push({ identifier: 'edited', content: '还在草稿里的修改' });
    assert.equal((await saveImportedBookDirect('preset', '草稿副本', draft, { background: true })).ok, true);
    assert.equal((await fetchPresetPayloadUncached('草稿副本')).prompts.at(-1).content, '还在草稿里的修改');
    assert.ok((await fetchPresetNames()).includes('新建预设'));
    assert.equal((await restoreTargetNativeSnapshotDirect('preset', '草稿副本', draft)).ok, true);
    assert.deepEqual([...files.keys()], ['新建预设', '草稿副本']);
    const afterReload = await import('../src/host-preset.js?refresh');
    assert.ok((await afterReload.fetchPresetNames()).includes('草稿副本'));
    assert.equal((await afterReload.fetchPresetPayloadUncached('草稿副本')).prompts.at(-1).content, '还在草稿里的修改');
    assert.equal((await afterReload.restoreTargetNativeSnapshotDirect('preset', '草稿副本', draft)).ok, true);
    assert.deepEqual(host, before);
});

test('per-pane undo: records filter by target and interleaved toggles coalesce inside their own target', async () => {
    const { recordStitchUndo, filterStitchUndoRecords, describeStitchUndoRecords } = await import('../src/stitch-undo.js');
    const leftKey = 'worldbook::左书';
    const rightKey = 'worldbook::右书';
    const stack = [];
    const push = (targetKey, label, extra = {}) => recordStitchUndo(stack, { targetKey, label, prevPayload: { targetKey }, ...extra });

    push(leftKey, '关闭「甲」');
    push(rightKey, '删除「乙」');
    assert.equal(filterStitchUndoRecords(stack, leftKey).length, 1);
    assert.equal(filterStitchUndoRecords(stack, rightKey).length, 1);
    assert.match(describeStitchUndoRecords(filterStitchUndoRecords(stack, leftKey)), /本栏可撤回 1 次/);
    assert.deepEqual(filterStitchUndoRecords(stack, 'worldbook::没有这本书'), []);

    // A toggle run on the right, then one on the left, then the right run returns to its start.
    push(rightKey, '开启「乙」', { toggleKey: 'entry:0', toggleBefore: '[true]', toggleAfter: '[false]' });
    push(leftKey, '开启「甲」', { toggleKey: 'entry:0', toggleBefore: '[true]', toggleAfter: '[false]' });
    assert.equal(filterStitchUndoRecords(stack, rightKey).length, 2, 'right keeps its own toggle run');
    assert.equal(filterStitchUndoRecords(stack, leftKey).length, 2, 'left toggle must never merge into the right run');
    push(rightKey, '恢复', { toggleKey: 'entry:0', toggleBefore: '[false]', toggleAfter: '[true]' });
    assert.equal(filterStitchUndoRecords(stack, rightKey).length, 1, 'right run cancels back to its start, leaving only 删除「乙」');
    assert.equal(filterStitchUndoRecords(stack, leftKey).length, 2);
    assert.equal(stack.length, 3);
});
