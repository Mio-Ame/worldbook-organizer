import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareFavoriteEntriesWrite, writeFavoriteEntriesToWorldbook, undoFavoriteEntriesWrite } from '../src/favorite-store.js';
import { createPagedList } from '../src/chunked-dom-sync.js';
import { createDedupSelectionIndex } from '../src/panel-dedup.js';

function mockHost(t) {
    const previous = { fetch: globalThis.fetch, SillyTavern: globalThis.SillyTavern };
    const books = { Target: { name: 'Target', entries: { 0: { uid: 0, comment: 'Existing', content: 'original' } }, marker: 'stable' },
        DB: { name: 'DB', entries: { 0: { uid: 0, comment: 'TavernDB-ACU-WrapperStart', content: 'control' } } },
        Other: { entries: {} } };
    const calls = [];
    globalThis.SillyTavern = { getContext: () => ({ getWorldInfoNames: () => Object.keys(books), extensionSettings: {} }) };
    globalThis.fetch = async (url, opts = {}) => {
        const body = opts.body ? JSON.parse(opts.body) : {};
        calls.push({ url, name: body.name });
        if (url.endsWith('/get')) return { ok: !!books[body.name], status: books[body.name] ? 200 : 404, json: async () => structuredClone(books[body.name]) };
        if (url.endsWith('/edit')) { books[body.name] = structuredClone(body.data); return { ok: true, json: async () => ({}) }; }
        return { ok: true, json: async () => [] };
    };
    t.after(() => Object.assign(globalThis, previous));
    return { books, calls };
}
const material = (title, content) => ({ title, content, keys: ['match'] });
const plan = (entries, targetWorldbook = 'Target') => prepareFavoriteEntriesWrite({ entries, targetWorldbook });
const write = (entries, prepared, allowSameName = false) => writeFavoriteEntriesToWorldbook({ entries, targetWorldbook: prepared.targetWorldbook, prepared, allowSameName });

test('R24-1 exact duplicate skip and same-name copy require separate intentional choice; no library reads', async t => {
    const { books, calls } = mockHost(t);
    const entries = [material('Different name', 'original'), material('Existing', 'new'), material('Another', 'new')];
    const prepared = await plan(entries);
    assert.deepEqual(prepared.duplicates, ['Different name', 'Another']);
    assert.deepEqual(prepared.sameNames, ['Existing']);
    assert.equal(prepared.addedCount, 1);
    assert.equal((await write(entries, prepared)).ok, false);
    assert.equal(calls.filter(c => c.url.endsWith('/edit')).length, 0);
    const added = await write(entries, prepared, true);
    assert.equal(added.addedCount, 1);
    assert.equal(books.Target.entries[0].content, 'original');
    assert.equal(books.Target.entries[1].content, 'new');
    assert.equal(calls.filter(c => c.url.endsWith('/get')).every(c => c.name === 'Target'), true);
    assert.equal((await undoFavoriteEntriesWrite(added.undo)).removedCount, 1);
    assert.equal((await undoFavoriteEntriesWrite(added.undo)).ok, false);
    assert.deepEqual(Object.keys(books.Target.entries), ['0']);
});
test('R24-1 changed target revision, DB/internal and abort all cause zero writes; stale undo refuses edits', async t => {
    const { books, calls } = mockHost(t);
    const entries = [material('new', 'new body')];
    const prepared = await plan(entries);
    books.Target.marker = 'edited before commit';
    assert.equal((await write(entries, prepared)).stale, true);
    assert.equal((await plan(entries, 'DB')).ok, false);
    assert.equal((await plan(entries, '__wbo_favorites_store__')).ok, false);
    assert.equal((await prepareFavoriteEntriesWrite({ entries, targetWorldbook: 'Target', signal: AbortSignal.abort() })).ok, false);
    assert.equal(calls.filter(c => c.url.endsWith('/edit')).length, 0);
    const added = await write(entries, await plan(entries));
    books.Target.entries[1].content = 'user changed';
    assert.equal((await undoFavoriteEntriesWrite(added.undo)).ok, false);
    assert.equal(books.Target.entries[1].content, 'user changed');
    assert.equal(calls.filter(c => c.url.endsWith('/edit')).length, 1);
});
function pageEvent(key, attr, value, type = 'click') {
    const control = { disabled: false, value, hasAttribute: x => x === attr, closest: () => ({ getAttribute: () => key }) };
    return { type, target: { closest: () => control }, preventDefault() {} };
}
test('R24-13 page state is independent by category, clamps after filter, keeps full keyed selection and bounds many collapsed groups', () => {
    const pager = createPagedList({ pageSize: 10 });
    const items = Array.from({ length: 4467 }, (_, i) => 'book-' + i);
    assert.deepEqual(pager.slice('exact', items), items.slice(0, 10));
    assert.match(pager.render('exact'), /1 \/ 447/);
    const chosen = new Set([items[0]]);
    let box = { value: items[0], checked: true };
    const suggest = new Map(items.slice(1).map(n => [n, true]));
    let index = createDedupSelectionIndex(chosen, suggest, new Map(), [box]);
    index.set(items[0], true);
    assert.equal(pager.handle(pageEvent('exact','data-wbo-page-next'), () => {}), true);
    assert.equal(pager.slice('exact', items)[0], items[10]);
    index = createDedupSelectionIndex(chosen, suggest, new Map(), [{ value: items[10], checked: false }]);
    index.set(items[10], true);
    assert.deepEqual([...chosen], [items[0], items[10]]);
    assert.equal(pager.slice('similar', items)[0], items[0]);
    assert.equal(pager.slice('exact', items.slice(0, 2), 'filter')[0], items[0]);
    const sections = items.map(name => ({ name, rows: [name] }));
    assert.equal(pager.sections('folded', sections, s => s.rows, () => true).length, 10);
    const large = [{ name: 'A', rows: items }, { name: 'B', rows: items }];
    assert.equal(pager.sections('grouped', large, s => s.rows)[0].items.length, 10);
});

test('R24-1 high-similarity non-identical material is flagged but not silently overwritten or discarded', async t => {
    const {books,calls}=mockHost(t);
    books.Target.entries[0].content='The old harbor is watched by the silent lighthouse keeper and the council of sailors.';
    const entries=[material('Different','The old harbor is watched by the silent lighthouse keeper and the council of sailors!')];
    const prepared=await plan(entries);
    assert.deepEqual(prepared.similarNames,['Existing']);
    assert.equal(prepared.addedCount,1);
    assert.equal((await write(entries,prepared)).ok,false);
    assert.equal(calls.filter(c=>c.url.endsWith('/edit')).length,0);
    assert.equal((await write(entries,prepared,true)).addedCount,1);
    assert.match(books.Target.entries[0].content,/sailors\.$/);
});
