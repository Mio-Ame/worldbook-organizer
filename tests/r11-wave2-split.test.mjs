import test from 'node:test';
import assert from 'node:assert/strict';
import { captureStitchPane, resolveDefaultPeerEntry, splitDraftBuffer, conflictingStitchEdits } from '../src/stitch-fullscreen-split.js';
import { buildInlineDraftPatch } from '../src/stitch-draft.js';

const key = (...values) => JSON.stringify(values);
const book = { kind: 'worldbook', targetName: 'A', side: 'left', uid: '0', content: 'base' };
const right = { ...book, side: 'right' };
const noop = () => {};

test('capture freezes source tuple and only accepts an explicit, valid single selection', () => {
    const state = { rightKind: 'worldbook', rightTarget: 'A', rightRawEntries: [book], rightSelected: new Set([0]) };
    const capture = () => captureStitchPane(state, 'right', () => false);
    const pane = capture();
    assert.equal(pane.selected.uid, '0');
    for (const uids of [[], ['0', '3'], ['1']]) {
        state.rightSelected = new Set(uids);
        assert.equal(capture().selected, null);
    }
    state.rightKind = 'preset';
    state.rightTarget = 'B';
    state.rightRawEntries = [];
    assert.equal(pane.entry(0).kind, 'worldbook');
    assert.equal(pane.entry(0).targetName, 'A');
    state.loadingRight = true;
    assert.equal(capture(), null);
    state.loadingRight = false;
    state.rightTarget = '';
    assert.equal(capture(), null);
});

function paneFor(side, titles, selection = []) {
    return captureStitchPane({
        [side + 'Kind']: 'worldbook', [side + 'Target']: side === 'left' ? 'A' : 'B',
        [side + 'RawEntries']: titles.map((title, uid) => ({ title, uid, content: 'base' })),
        [side + 'Selected']: new Set(selection),
    }, side, () => false);
}

test('explicit single wins, otherwise match only a unique nonempty raw title, never position or UID', () => {
    const origin = paneFor('left', ['  FoO ']).entry(0);
    const match = (titles, selection) => resolveDefaultPeerEntry(origin, paneFor('right', titles, selection));
    assert.equal(match(['different', 'foo'], [0]).uid, '0');
    for (const selected of [[], [0, 1], [9]]) {
        assert.equal(match(['different', ' fOo '], selected).uid, '1');
    }
    for (const titles of [[], ['different'], ['Foo', ' FOO ']]) assert.equal(match(titles), null);
    assert.equal(resolveDefaultPeerEntry(origin, null), null);
    for (const title of [undefined, null, '', '  ']) {
        const blank = paneFor('left', [title]).entry(0);
        assert.equal(blank.title, '全屏编辑');
        assert.equal(resolveDefaultPeerEntry(blank, paneFor('right', ['全屏编辑', ''])), null);
    }
});

test('automatic and manual matches collect only previously dirty writable body drafts', () => {
    const peer = paneFor('right', ['name', 'clean', 'metadata']);
    for (const title of ['NAME', 'other']) {
        const origin = paneFor('left', [title]).entry(0);
        const drafts = new Map();
        const reopened = splitDraftBuffer(drafts, key, assert.fail, assert.fail);
        const draft = peer.entry(0);
        drafts.set(reopened.pair(draft)[1], { ...draft, side: 'left', content: 'pending', dirty: true });
        drafts.set(reopened.pair(peer.entry(1))[0], { content: 'clean', dirty: false });
        drafts.set(reopened.pair(peer.entry(2))[0], { title: 'metadata', dirty: true });
        for (const row of [null, origin, { ...draft, readOnly: true }, peer.entry(1), peer.entry(2)]) reopened.remember(row);
        assert.equal(reopened.touched.size, 0);
        const chosen = resolveDefaultPeerEntry(origin, peer) ?? peer.entry(0);
        reopened.remember(chosen);
        assert.deepEqual([...reopened.touched.values()], [draft]);
        assert.equal(reopened.value(chosen), 'pending');
    }
});

test('same target shares a body, other UIDs, books and presets preserve independent fields', () => {
    const drafts = new Map();
    const buffer = splitDraftBuffer(drafts, key, noop, assert.fail);
    const preset = { ...right, kind: 'preset' };
    const other = { ...right, uid: '1' };
    const second = { ...right, targetName: 'B' };
    const own = entry => buffer.pair(entry)[0];
    drafts.set(own(book), { ...book, title: 'keep', keys: 'a,b', order: 0, dirty: true });
    drafts.set(own(preset), { ...preset, role: 'system', position: 1, order: 9, depth: 4, dirty: true });
    buffer.update(right, 'body');
    assert.equal(buffer.value(book), 'body');
    buffer.update(other, 'separate');
    buffer.update(second, 'other');
    buffer.update(preset, 'prompt');
    assert.equal(buffer.value(other), 'separate');
    assert.equal(buffer.value(second), 'other');
    assert.equal(buffer.touched.size, 4);
    assert.deepEqual(buildInlineDraftPatch('worldbook', drafts.get(own(book))),
        { content: 'body', comment: 'keep', key: ['a', 'b'], order: 0 });
    assert.deepEqual(buildInlineDraftPatch('preset', drafts.get(own(preset))),
        { content: 'prompt', role: 'system', injection_order: 9, injection_depth: 4, injection_position: 1 });
});

test('conflicting dirty forms retain both versions even when editing from the opposite pane', () => {
    const drafts = new Map();
    let warnings = 0;
    const buffer = splitDraftBuffer(drafts, key, assert.fail, () => warnings++);
    const [a, b] = buffer.pair(book);
    drafts.set(a, { ...book, dirty: true });
    drafts.set(b, { ...right, content: 'different', dirty: true });
    const before = structuredClone(drafts);
    buffer.update(right, 'overwrite');
    assert.equal(warnings, 1);
    assert.deepEqual(drafts, before);
    assert.equal(conflictingStitchEdits([{ ...book, dirty: true }, { ...right, dirty: true }]), false);
    assert.equal(conflictingStitchEdits([{ ...book, order: 0, dirty: true }, { ...right, order: 1, dirty: true }]), true);
});

test('virtual JSON and favorites are read-only, including when a writable UID matches', () => {
    const drafts = new Map();
    const buffer = splitDraftBuffer(drafts, key, noop, assert.fail);
    buffer.update(book, 'private draft');
    for (const kind of ['worldbook', 'preset', 'favorites']) {
        const item = captureStitchPane({ rightKind: kind, rightTarget: 'A', rightRawEntries: [book],
            rightSelected: new Set(['0']) }, 'right', () => kind !== 'favorites').selected;
        assert.ok(item.readOnly);
        assert.equal(buffer.value(item), 'base');
        buffer.update(item, 'forbidden');
    }
    assert.equal(buffer.value(book), 'private draft');
    assert.equal(drafts.size, 1);
});
