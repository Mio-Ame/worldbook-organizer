import test from 'node:test';
import assert from 'node:assert/strict';

import { buildWorldbookFingerprint, detectDuplicateWorldbooks } from '../src/core/stitch-dedup.js';
import { createReplacementDraft } from '../src/character-replace-card.js';
const presentationModule = await import('../src/core/stitch-dedup-presentation.js').catch(() => ({}));
const differenceModule = await import('../src/stitch-entry-differences.js');
const migrationModule = await import('../src/character-replace-migrations.js').catch(() => ({}));

function fingerprint(name, contents) {
    const entries = Object.fromEntries(contents.map((content, uid) => [uid, { uid, comment: String(uid), content }]));
    return buildWorldbookFingerprint(name, { entries });
}

function findPair(bigCount, smallCount, sharedCount, { duplicateSmall = 0, threshold = 0.6 } = {}) {
    const shared = Array.from({ length: sharedCount }, (_, i) => 'shared-' + i);
    const smallUniqueCount = smallCount - sharedCount - duplicateSmall;
    let small = [...shared, ...Array.from({ length: Math.max(0, smallUniqueCount) }, (_, i) => 'small-' + i)];
    let large = [...shared, ...Array.from({ length: bigCount - sharedCount }, (_, i) => 'large-' + i)];
    if (duplicateSmall) {
        small = Array.from({ length: smallCount }, () => 'duplicate');
        large = ['duplicate', ...Array.from({ length: bigCount - 1 }, (_, i) => 'large-' + i)];
    }
    const result = detectDuplicateWorldbooks([
        fingerprint('A large', large),
        fingerprint('Z small', small),
    ], { similarityThreshold: threshold });
    return result.similarPairs.find(pair => pair.bookA === 'A large' || pair.bookB === 'A large');
}

test('actual 46/45 row gap is not containment even at full coverage', () => {
    const pair = findPair(46, 45, 45);
    assert.equal(pair.kind, 'similar');
    assert.equal(pair.containment, 1);
});
test('55/50 with exactly 90 percent one-to-one coverage is basic containment', () => {
    const pair = findPair(55, 50, 45);
    assert.equal(pair.kind, 'subset');
    assert.equal(pair.matchedEntryCount, 45);
    assert.equal(pair.containment, 0.9);
});

test('89 percent coverage remains an ordinary similarity candidate', () => {
    const pair = findPair(105, 100, 89);
    assert.equal(pair.kind, 'similar');
    assert.equal(pair.containment, 0.89);
});

test('duplicate rows cannot reuse one large-book row for containment coverage', () => {
    const pair = findPair(55, 50, 1, { duplicateSmall: 49, threshold: 0.01 });
    assert.equal(pair.kind, 'similar');
    assert.equal(pair.matchedEntryCount, 1);
});

test('containment presentation puts the larger book first and follows visible direction', () => {
    assert.equal(typeof presentationModule.presentSimilarPair, 'function');
    assert.deepEqual(presentationModule.presentSimilarPair({
        bookA: 'small', bookB: 'large', countA: 50, countB: 55,
        kind: 'subset', containment: 0.9, jaccard: 0.75,
    }), {
        books: ['large', 'small'],
        relationLabel: '上方基本包含下方 (90%)',
    });
    assert.equal(presentationModule.presentSimilarPair({
        bookA: 'small', bookB: 'large', countA: 45, countB: 50,
        kind: 'contains-b', containment: 1, jaccard: 0.9,
    }).relationLabel, '上方完全包含下方');
    assert.equal(presentationModule.presentSimilarPair({
        bookA: 'small', bookB: 'large', countA: 45, countB: 50,
        kind: 'similar', containment: 0.8, jaccard: 0.72,
    }).relationLabel, '相似度 72%');
});

test('replacement pairs sort body, attributes, title-only, uniques, then same stably', () => {
    assert.equal(typeof differenceModule.sortReplacementPairs, 'function');
    const base = { uid: '1', title: '标题', content: '正文', keys: ['甲'], enabled: true };
    const pairs = [
        { left: { ...base, uid: 'same-left' }, right: { ...base, uid: 'same-right' }, status: 'same' },
        { left: { ...base, uid: 'title', title: '旧标题' }, right: { ...base, uid: 'title-new', title: '新标题' }, status: 'modified' },
        { left: { ...base, uid: 'attr', keys: ['旧'] }, right: { ...base, uid: 'attr-new', keys: ['新'] }, status: 'modified' },
        { left: { ...base, uid: 'body', content: '旧正文' }, right: { ...base, uid: 'body-new', content: '新正文' }, status: 'modified' },
        { left: null, right: { uid: 'only', title: '新独有', content: '新' }, status: 'newOnly' },
    ];
    assert.deepEqual(differenceModule.sortReplacementPairs(pairs).map(pair => pair.left?.uid || pair.right?.uid),
        ['body', 'attr', 'title', 'only', 'same-left']);
});

function drafts() {
    return {
        left: createReplacementDraft({ entries: {
            1: { uid: 1, comment: '旧一', content: '旧正文', cooldown: 3, displayIndex: 0 },
            2: { uid: 2, comment: '旧二', content: '第二条', displayIndex: 1 },
        } }),
        right: createReplacementDraft({ entries: {} }),
    };
}

test('migration is keyed by source identity, repeat-safe, and supports batch transfer', () => {
    assert.equal(typeof migrationModule.createReplacementMigrationManager, 'function');
    const state = drafts();
    const manager = migrationModule.createReplacementMigrationManager();
    const first = manager.migrate('left', '1', state);
    assert.equal(first.ok, true);
    assert.equal(state.right.changes, 1);
    assert.equal(state.right.raw(first.targetUid).cooldown, 3);
    assert.equal(manager.migrate('left', '1', state).alreadyMigrated, true);
    assert.equal(state.right.changes, 1);
    const batch = manager.migrateMany('left', ['1', '2'], state);
    assert.equal(batch.migrated, 1);
    assert.equal(state.right.changes, 2);
    assert.equal(manager.get('left', '1').targetUid, first.targetUid);
    assert.equal(state.left.changes, 0);
});

test('undo migration asks before removing a target entry edited after migration', () => {
    assert.equal(typeof migrationModule.createReplacementMigrationManager, 'function');
    const state = drafts();
    const manager = migrationModule.createReplacementMigrationManager();
    const moved = manager.migrate('left', '1', state);
    state.right.patch(moved.targetUid, { content: '后来编辑' });
    let confirmations = 0;
    const canceled = manager.undo('left', '1', state, () => { confirmations++; return false; });
    assert.deepEqual(canceled, { ok: false, canceled: true, edited: true });
    assert.equal(confirmations, 1);
    assert.equal(state.right.raw(moved.targetUid).content, '后来编辑');
    const undone = manager.undo('left', '1', state, () => { confirmations++; return true; });
    assert.equal(undone.ok, true);
    assert.equal(state.right.raw(moved.targetUid), undefined);
    assert.equal(manager.get('left', '1'), null);
    assert.equal(confirmations, 2);
});
