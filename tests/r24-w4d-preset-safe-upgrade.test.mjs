import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    MAX_ENTRY_NAME_SUMMARY_LEN,
    MAX_ENTRY_NAMES_COUNT,
    TOGGLE_PRESET_MODES,
    buildFilteredTogglePresetPlan,
    captureTogglePreset,
    computeToggleBookRevision,
    computeTogglePresetPlan,
    createSingletonPresetUndoStore,
    extractEntryNameSummary,
    normalizeTogglePresets,
    validateTogglePresetMatch,
} from '../src/entry-groups/toggle-presets.js';
import { renderTogglePresetResult, renderTogglePresetsPage } from '../src/entry-groups/toggle-presets-view.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const row = (uid, disabled = false, comment = '', extra = {}) => ({
    uid: String(uid),
    disabled,
    rawComment: comment,
    ...extra,
});

test('R24-24: full/partial semantics preserve legacy presets and leave unrecorded entries untouched', () => {
    const legacy = normalizeTogglePresets([{ id: 'old', name: '旧方案', states: { 0: true, 1: false } }])[0];
    assert.equal(legacy.mode, TOGGLE_PRESET_MODES.FULL);
    assert.equal(Object.hasOwn(legacy, 'entryNames'), false);

    const entries = [
        row(0, false, '基础规则'),
        row(1, true, '支线剧情'),
        row(2, false, '未记录条目A'),
        row(3, true, '未记录条目B'),
    ];

    const partial = captureTogglePreset('part1', '仅切支线', entries, {
        mode: 'partial',
        includeUids: ['1'],
    });
    assert.equal(partial.mode, 'partial');
    assert.deepEqual(partial.states, { 1: true });
    assert.deepEqual(partial.entryNames, { 1: '支线剧情' });

    // Apply partial preset after flipping entry 1 and 2; unrecorded entries 0, 2, 3 remain untouched
    const mutated = [
        row(0, true, '基础规则'),
        row(1, false, '支线剧情'),
        row(2, true, '未记录条目A'),
        row(3, false, '未记录条目B'),
    ];
    const plan = computeTogglePresetPlan(mutated, partial);
    assert.deepEqual([...plan], [['1', true]]);
    assert.equal(plan.has('0'), false);
    assert.equal(plan.has('2'), false);
    assert.equal(plan.has('3'), false);
});

test('R24-24: entryNames stores only minimal bounded summaries and never reads entry body or bloats storage', () => {
    const longTitle = '这是一个非常非常长的条目名称用来验证摘要截断上限防止写入宿主设置导致存储膨胀';
    const entries = Array.from({ length: 260 }, (_, idx) => {
        const item = {
            uid: String(idx),
            disabled: idx % 2 === 0,
            rawComment: idx === 0 ? `  ${longTitle}\n\t额外行  ` : `条目 ${idx}`,
        };
        Object.defineProperty(item, 'content', {
            get() { throw new Error('must never read entry content'); },
        });
        return item;
    });

    const captured = captureTogglePreset('big', '大书方案', entries);
    assert.ok(captured.entryNames);
    assert.equal(Object.keys(captured.entryNames).length, MAX_ENTRY_NAMES_COUNT);
    assert.ok(captured.entryNames['0'].length <= MAX_ENTRY_NAME_SUMMARY_LEN);
    assert.ok(captured.entryNames['0'].endsWith('…'));
    assert.equal(extractEntryNameSummary({ keys: ['  关键词甲  '] }), '关键词甲');

    // Normalization strips entryNames for UIDs not present in states and dangerous keys
    const norm = normalizeTogglePresets([{
        id: 'safe',
        name: '过滤摘要',
        mode: 'partial',
        states: { 1: false },
        entryNames: JSON.parse('{"1":"合法摘要","999":"幽灵条目","__proto__":"污染","constructor":"污染"}'),
    }])[0];
    assert.deepEqual(norm.entryNames, { 1: '合法摘要' });
    assert.equal(Object.hasOwn(norm.entryNames, '__proto__'), false);
});

test('R24-24: strict UID validation rejects total mismatch, UID-name mismatch, and duplicate target UIDs with zero write plan', () => {
    const saved = captureTogglePreset('p1', '角色A方案', [
        row(10, false, '角色A基础设定'),
        row(11, true, '角色A支线'),
    ]);

    // 1. Total UID mismatch (completely different worldbook) -> reject
    const wrongBook = [row(0, false, '书B条目0'), row(1, true, '书B条目1')];
    const totalMismatch = buildFilteredTogglePresetPlan(wrongBook, saved);
    assert.equal(totalMismatch.ok, false);
    assert.equal(totalMismatch.reason, 'uid-mismatch');
    assert.equal(totalMismatch.plan.size, 0);
    assert.equal(totalMismatch.diffCount, 0);

    // 2. UID exists, but entryNames summary disagrees (UID recycled/wrong book) -> reject
    const swappedNames = [row(10, true, '世界观总览'), row(11, false, '角色A支线')];
    const nameMismatch = buildFilteredTogglePresetPlan(swappedNames, saved);
    assert.equal(nameMismatch.ok, false);
    assert.equal(nameMismatch.reason, 'uid-name-mismatch');
    assert.equal(nameMismatch.mismatchedNames.length, 1);
    assert.equal(nameMismatch.mismatchedNames[0].uid, '10');
    assert.equal(nameMismatch.plan.size, 0);
    assert.equal(nameMismatch.diffCount, 0);

    // 3. Duplicate target UID in live book -> reject
    const duplicated = [row(10, true, '角色A基础设定'), row(10, false, '角色A基础设定'), row(11, true, '角色A支线')];
    const dupCheck = validateTogglePresetMatch(duplicated, saved);
    assert.equal(dupCheck.ok, false);
    assert.equal(dupCheck.reason, 'uid-duplicate');
    assert.equal(computeTogglePresetPlan(duplicated, saved).size, 0);

    // 4. Matching UIDs + matching entryNames -> accept
    const matching = [row(10, true, '角色A基础设定'), row(11, false, '角色A支线')];
    const okEval = buildFilteredTogglePresetPlan(matching, saved);
    assert.equal(okEval.ok, true);
    assert.equal(okEval.diffCount, 2);
});

test('R24-24: diffCount is strictly computed from the post-filter actual write plan', () => {
    const preset = {
        id: 'p1',
        name: '过滤测试',
        mode: 'full',
        states: { 0: true, 1: true, 2: false, 3: true },
    };
    const liveEntries = [
        row(0, false, '普通条目0'),
        row(1, false, 'DB只读条目1'),
        row(2, true, 'DB只读条目2'),
        row(3, true, '无变化条目3'),
    ];
    const dbReadonlyUids = new Set(['1', '2']);
    const evaluated = buildFilteredTogglePresetPlan(liveEntries, preset, {
        filterPlan: (rawPlan) => {
            const out = new Map();
            for (const [uid, val] of rawPlan.entries()) {
                if (!dbReadonlyUids.has(uid)) out.set(uid, val);
            }
            return out;
        },
    });
    assert.equal(evaluated.ok, true);
    assert.equal(evaluated.rawDiffCount, 3, 'pre-filter diff had 3 entries');
    assert.equal(evaluated.diffCount, 1, 'post-filter diffCount must reflect actual writable plan only');
    assert.equal(evaluated.filteredOutCount, 2);
    assert.equal(evaluated.disabledCount, 1);
    assert.equal(evaluated.enabledCount, 0);
    assert.deepEqual([...evaluated.plan], [['0', true]]);
});

test('R24-24: singleton undo strictly binds target + revision, replaces prior undo, and rejects cross-book or stale revisions', () => {
    const store = createSingletonPresetUndoStore();
    const revA1 = computeToggleBookRevision([row(0, true), row(1, false)]);
    const revA2 = computeToggleBookRevision([row(0, false), row(1, false)]);
    const revB1 = computeToggleBookRevision([row(0, true)]);

    assert.notEqual(revA1, revA2);
    assert.equal(store.canUndo({ target: 'BookA', revision: revA1 }).reason, 'none');

    store.set({
        target: 'BookA',
        revision: revA1,
        presetId: 'p1',
        presetName: '方案A',
        reversePlan: new Map([['0', false], ['1', true]]),
    });

    // Cross-book rejected
    assert.equal(store.canUndo({ target: 'BookB', revision: revA1 }).ok, false);
    assert.equal(store.canUndo({ target: 'BookB', revision: revA1 }).reason, 'target-mismatch');

    // Stale revision rejected
    assert.equal(store.canUndo({ target: 'BookA', revision: revA2 }).ok, false);
    assert.equal(store.canUndo({ target: 'BookA', revision: revA2 }).reason, 'revision-mismatch');

    // Setting a new undo on BookB replaces BookA's undo (strict singleton)
    store.set({
        target: 'BookB',
        revision: revB1,
        presetId: 'p2',
        presetName: '方案B',
        reversePlan: new Map([['0', false]]),
    });
    assert.equal(store.canUndo({ target: 'BookA', revision: revA1 }).reason, 'target-mismatch');
    assert.equal(store.canUndo({ target: 'BookB', revision: revB1 }).ok, true);

    // Consuming succeeds once and clears singleton
    const consumed = store.consume({ target: 'BookB', revision: revB1 });
    assert.equal(consumed.ok, true);
    assert.deepEqual([...consumed.record.reversePlan], [['0', false]]);
    assert.equal(store.canUndo({ target: 'BookB', revision: revB1 }).reason, 'none');
});

test('R24-24: preset UI uses direct execution with zero armed danger state and renders filtered diffCount + mode badges', () => {
    for (const rel of [
        'src/entry-groups/toggle-presets.js',
        'src/entry-groups/toggle-presets-view.js',
    ]) {
        const src = read(rel);
        assert.doesNotMatch(src, /\b(?:is-armed|data-armed|armed)\b/i, `${rel} must never enable armed two-step danger state`);
    }
    const panelEntries = read('src/entry-groups/panel-entries.js');
    const presetSlice = panelEntries.slice(panelEntries.indexOf('function renderSaveBindingBar'), panelEntries.indexOf('function applySessionOrderToGroupedView'));
    assert.doesNotMatch(presetSlice, /\b(?:is-armed|data-armed|armed)\b/i, 'preset actions must execute directly without armed state');

    const previews = new Map([
        ['p1', { ok: true, diffCount: 1, error: '' }],
        ['p2', { ok: false, diffCount: 0, error: '当前世界书不含该方案记录的任何条目 UID，已拒绝写入' }],
    ]);
    const html = renderTogglePresetsPage({
        presets: [
            { id: 'p1', name: '局部方案', mode: 'partial', states: { 0: true } },
            { id: 'p2', name: '错配方案', mode: 'full', states: { 99: false } },
        ],
        presetPreviews: previews,
        greetings: [],
        chatHint: '',
        profile: null,
        chatAvailable: false,
        busy: false,
        ready: true,
        nameDraft: '',
        modeDraft: 'partial',
        partialEntries: [{ uid: '0', disabled: false, label: '基础条目' }],
        editingId: '',
        resultHtml: renderTogglePresetResult({ name: '局部方案', filteredOutCount: 2, changes: [{ uid: '0', disabled: true, title: '基础条目' }] }),
        undoHtml: '',
        backup: null,
    });
    assert.match(html, /data-weg-preset-diff="1">将变动 1 条/);
    assert.match(html, /data-weg-preset-diff="mismatch"[^>]*>UID 不匹配/);
    assert.match(html, /weg-preset-mode-tag is-partial">局部/);
    assert.match(html, /data-weg-partial-uid="0"/);
    assert.match(html, /已跳过 2 条数据库只读条目/);
    assert.doesNotMatch(html, /is-armed|data-armed/i);
});
