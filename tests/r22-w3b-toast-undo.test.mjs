import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { batchSetWorldbookEntriesDisabled, restoreWorldbookEntryToggle, restoreVersionedListRecord,
    unbindPrimaryWorldbookFromChar, restoreUnboundCharacterWorldbook, showToast } from '../src/host.js';
import { showUndoBanner, dismissUndoBanner } from '../src/panel-window.js';
import { __resetChronoToastForTest, isUndoBannerActive } from '../src/interaction-primitives.js';

const clone = x => JSON.parse(JSON.stringify(x));
test('scoped record restore checks UID and version, preserves newer unrelated records/order and duplicate names', () => {
    const before = { id: 'a', name: 'A', books: ['old'], updatedAt: 1 };
    const after = { ...before, books: ['active'], updatedAt: 2 };
    const unrelated = { id: 'b', name: 'B', books: ['new'], updatedAt: 5 };
    assert.deepEqual(restoreVersionedListRecord([unrelated, after], { before, after, uniqueName: true }), [unrelated, before]);
    assert.equal(restoreVersionedListRecord([{ ...after, updatedAt: 3 }, unrelated], { before, after }), null);
    assert.equal(restoreVersionedListRecord([{ ...after, books: ['different'] }], { before, after }), null);
    assert.equal(restoreVersionedListRecord([after, after], { before, after }), null);
    assert.deepEqual(restoreVersionedListRecord([unrelated], { before, after: null, nextId: 'b', uniqueName: true }), [before, unrelated]);
    assert.equal(restoreVersionedListRecord([after], { before, after: null }), null);
    assert.equal(restoreVersionedListRecord([{ ...unrelated, name: 'a' }], { before, after: null, uniqueName: true }), null);
    assert.equal(restoreVersionedListRecord([unrelated], { before, after: null, maxItems: 1 }), null);
});

function bookFixture(t) {
    let data = { entries: {
        '0': { uid: 0, comment: 'A', content: 'original' },
        '1': { uid: 1, comment: 'B', disable: false, content: 'old B' },
        '2': { uid: 2, comment: 'C', disable: true, content: 'C' },
    } };
    const prev = globalThis.SillyTavern;
    const ctx = { getWorldInfoNames: () => ['Book'], extensionSettings: {} };
    globalThis.SillyTavern = { getContext: () => ctx };
    t.after(() => { if (prev === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = prev; });
    let writes = 0;
    let ignoreWrite = false;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url === '/api/worldinfo/get') return Response.json(clone(data));
        if (url === '/api/worldinfo/edit') {
            writes++;
            if (!ignoreWrite) data = clone(JSON.parse(options.body).data);
            return new Response(null, { status: 200 });
        }
        throw Error('unexpected ' + url);
    });
    return { get data() { return data; }, get writes() { return writes; }, ignoreNextWrite() { ignoreWrite = true; } };
}

test('batch toggle records only changed, verified uid versions; undo skips modified/reused UID and preserves unrelated fields', async t => {
    const f = bookFixture(t);
    const result = await batchSetWorldbookEntriesDisabled('Book', ['0', '1', '2', 'missing'], true, { captureUndo: true });
    assert.equal(result.ok, true);
    assert.deepEqual(result.updatedUids, ['0','1']);
    assert.equal(result.undoRecord.entries.length, 2);
    assert.equal(f.writes, 1);
    assert.equal(f.data.entries['0'].disable, true);
    f.data.entries['1'].content = 'newer edit';
    f.data.entries['2'].comment = 'unrelated edit';
    const undo = await restoreWorldbookEntryToggle(result.undoRecord);
    assert.deepEqual(undo, { ok: true, updatedUids: ['0'], skipped: 1 });
    assert.equal(Object.hasOwn(f.data.entries['0'], 'disable'), false, 'original absent property restored precisely');
    assert.equal(f.data.entries['1'].disable, true);
    assert.equal(f.data.entries['1'].content, 'newer edit');
    assert.equal(f.data.entries['2'].comment, 'unrelated edit');
    assert.equal(f.writes, 2);
    assert.deepEqual(await restoreWorldbookEntryToggle(result.undoRecord), { ok: true, updatedUids: [], skipped: 2 });
    assert.equal(f.writes, 2, 'stale or repeated undo writes nothing');
});

test('HTTP success with no matching readback never advertises a fake reversible action', async t => {
    const f = bookFixture(t);
    f.ignoreNextWrite();
    const result = await batchSetWorldbookEntriesDisabled('Book', ['0','1'], true, { captureUndo: true });
    assert.equal(result.ok, true);
    assert.deepEqual(result.updatedUids, []);
    assert.equal(result.unverifiedCount, 2);
    assert.equal(result.undoRecord, null);
});

test('reused uid at different storage key is not overwritten by undo', async t => {
    const f = bookFixture(t);
    const result = await batchSetWorldbookEntriesDisabled('Book', ['0'], true, { captureUndo: true });
    f.data.entries.recreated = f.data.entries['0'];
    delete f.data.entries['0'];
    assert.deepEqual(await restoreWorldbookEntryToggle(result.undoRecord), { ok: true, updatedUids: [], skipped: 1 });
    assert.equal(f.writes, 1);
});

test('real primary unbind captures and verifies live after version; changed extras block restore, missing book blocks direct write', async t => {
    const avatar = 'fixture.png';
    let primary = 'Book', extras = ['Extra'], exists = true, writes = 0;
    const old = globalThis.SillyTavern;
    const ctx = { characters: [{ avatar, shallow: true }], getWorldInfoNames: () => exists ? ['Book','Extra'] : ['Extra'], extensionSettings: {} };
    globalThis.SillyTavern = { getContext: () => ctx };
    t.after(() => { if (old === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = old; });
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url === '/api/worldinfo/list') return Response.json(ctx.getWorldInfoNames().map(file_id => ({ file_id })));
        if (url === '/api/characters/get') return Response.json({ avatar, data: { extensions: { world: primary, extraBooks: extras } } });
        if (url === '/api/characters/merge-attributes') { writes++; primary = JSON.parse(options.body).data.extensions.world; return new Response(null, { status: 200 }); }
        throw Error('unexpected ' + url);
    });
    const removed = await unbindPrimaryWorldbookFromChar(avatar, {}, { expectedPrimary: 'Book', captureUndo: true, requireUndo: true });
    assert.equal(removed.ok, true);
    assert.ok(removed.undoBinding);
    assert.equal(removed.undoBinding.after.primary, '');
    assert.equal(primary, '');
    extras = ['Extra','Newer'];
    assert.equal((await restoreUnboundCharacterWorldbook(removed.undoBinding, {})).stale, true);
    assert.equal(writes, 1);
    extras = ['Extra'];
    assert.equal((await restoreUnboundCharacterWorldbook(removed.undoBinding, {})).ok, true);
    assert.equal(primary, 'Book');
    exists = false;
    const refused = await unbindPrimaryWorldbookFromChar(avatar, {}, { expectedPrimary: 'Book', captureUndo: true, requireUndo: true });
    assert.equal(refused.ok, false);
    assert.equal(writes, 2, 'missing book direct path writes nothing');
});

test('ordinary success/error queue cannot destroy the one live Undo; closure flushes latest ordinary message', async t => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    t.after(() => { dismissUndoBanner(); __resetChronoToastForTest(); dom.restore(); });
    let undos = 0;
    const banner = showUndoBanner({ message: 'fixture undo', durationMs: 0, onUndo: () => { undos++; } });
    showToast('success', 'fixture ordinary');
    showToast('error', 'fixture later error');
    assert.equal(isUndoBannerActive(), true);
    assert.equal(dom.doc.querySelectorAll('.wbo-undo-banner').length, 1);
    assert.equal(dom.doc.querySelectorAll('.wbo-chrono-toast').length, 0);
    banner.querySelector('.wbo-undo-banner-btn').click();
    assert.equal(undos, 1);
    assert.equal(isUndoBannerActive(), false);
    assert.equal(dom.doc.querySelector('.wbo-chrono-toast')?.textContent, 'fixture later error');
    assert.equal(dom.doc.querySelectorAll('.wbo-undo-banner').length, 0);
});

test('safety boundary is explicit, picker retained, shared registration without circular host import', () => {
    const read = p => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8');
    const scan = read('panel-scan-view.js');
    assert.match(scan, /requireMissingWorldbook:\s*true/);
    assert.match(scan, /requireOrphan:\s*true/);
    assert.match(scan, /if \(!live && !\(await openConfirmDialog/);
    assert.match(scan, /kind !== 'persona'/);
    assert.match(scan, /requireUndo:\s*live/);
    assert.match(read('panel-manager-actions.js'), /await pickCharactersToUnbind\(/);
    assert.match(read('panel-manager-actions.js'), /requireUndo:\s*true/);
    const host = read('host.js');
    assert.doesNotMatch(host, /from ['"]\.\/panel-window\.js['"]/);
    assert.doesNotMatch(host, /\btoastr\b/);
    assert.match(host, /showChronoToast\(\{/);
});
