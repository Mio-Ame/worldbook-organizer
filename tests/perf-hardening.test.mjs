import { installMockNativeFilterDom } from './core-prelude.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = file => readFileSync(new URL('../src/' + file + '.js', import.meta.url), 'utf8');

test('normal presses, popup opens and select snapshots gate diagnostic work', () => {
    const js = source('native-filter');
    assert.match(js, /const logDown = [^{]+\{\s*if \(isDiagnosticSnapshotEnabled\(\)\) \{[^}]*noteNativeGestureDown/);
    assert.ok(js.includes("if (isDiagnosticSnapshotEnabled()) { ensureListObserver(); snapshotNativeEntryState('popup-open'); }"));
    const capture = js.split('function captureSnapshotForSelect(')[1].split('\n}')[0];
    assert.match(capture, /if \(!isDiagnosticSnapshotEnabled\(\)\) return null/);
    assert.doesNotMatch(capture, /force:/);
});

test('global search partitions 2500 mixed hits once in stable order', () => {
    const js = source('native-filter/global-dropdown');
    const partition = js.slice(js.indexOf('const mountedHitRows ='), js.indexOf('if (mountedHitRows.length'));
    const run = new Function('rows', 'mountedNames', 'rowWorldName', partition + 'return [mountedHitRows, otherHitRows]');
    const rows = Array.from({ length: 2500 }, (_, i) => ({ i }));
    const selected = rows.filter(row => row.i % 2);
    let reads = 0;
    assert.deepEqual(run(rows, new Set(selected), row => { reads++; return row; }),
        [selected, rows.filter(row => !(row.i % 2))]);
    assert.equal(reads, rows.length);
    assert.doesNotMatch(partition, /\.includes\(/);
});

test('synthetic sections share local paging and preserve global subtitles', () => {
    const js = source('native-filter/mobile-editor-picker');
    assert.match(js, /sectionBooks.clear\(\)/);
    assert.match(js, /sectionBooks.set\(SPECIAL_GROUPS.PINNED, pinned\)/);
    assert.match(js, /sectionBooks.set\(EDITOR_GLOBALS_GROUP_ID, mobileGlobalBooks\)/);
    assert.match(js, /renderRow = gid === EDITOR_GLOBALS_GROUP_ID\s+\? book => renderMpRowHtml\(book, \{ inlineSub: true, inGlobalSection: true \}\)/);
    assert.match(js, /secQueue.html\(books, renderRow\)/);
});

import { createBindingReader } from '../src/core/classify.js';

test('shared binding cache handles in-place edits, renames, duplicates and removal', () => {
    const read = createBindingReader();
    const characters = Array.from({ length: 4000 }, (_, i) => ({
        avatar: i + '.png', data: { extensions: { world: 'A' } },
    }));
    const input = { characters, charLore: [{ name: '30', extraBooks: ['A'] }],
        worldNamesSet: new Set(['A', 'B']), includeExtraCharBooks: true, includeEmbeddedNameMatch: true };
    const first = read(input);
    assert.equal(first.get('A').length, 4000);
    assert.equal(read(input), first);
    characters[30].data.extensions.world = 'B';
    assert.equal(read(input).get('B')[0].avatar, '30.png');
    input.charLore[0].extraBooks[0] = 'B';
    assert.equal(read(input).get('A').length, 3999);
    input.worldNamesSet.delete('B');
    assert.equal(read(input).has('B'), false);
});

test('enhanced group counts and row membership avoid nested scans', () => {
    const js = source('native-filter/enhanced-popover');
    assert.doesNotMatch(js, /mountedGlobalOptions\.includes|bareEditorItems\.(?:includes|some|filter)/);
    assert.match(js, /bareCounts.get\(sec.id\)/);
    assert.match(js, /mountedRows.has\(o\)/);
});

test('native disclosure touches only its indexed rows and retains drag protection', () => {
    const js = source('entry-groups/native-view');
    const fold = js.split('function syncDisclosureRows')[1].split('\n}')[0];
    assert.match(fold, /groupVisibleRows.get\(groupId\)/);
    assert.doesNotMatch(fold, /querySelectorAll/);
    assert.match(js, /'touchstart', blockHostDrag, \{ capture: true, passive: true \}/);
});

test('50 mobile picker cycles release every focus retry and overlay on close', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const { applyAllNativeWorldFilters, teardownNativeFilters } = await import('../src/native-filter.js');
    const { normalizeSettings, classifyWorldbooks } = await import('../src/core.js');
    const { setTimeout, clearTimeout, SillyTavern } = globalThis;
    const timers = new Set();
    const worldNames = ['AlphaBook', 'BetaBook'];
    const { requestAnimationFrame, cancelAnimationFrame } = globalThis;
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    globalThis.SillyTavern = { getContext: () => ({ world_names: worldNames }) };
    globalThis.setTimeout = (fn, ...args) => {
        const id = setTimeout(fn, ...args);
        if (fn.name === 'nudge') timers.add(id);
        return id;
    };
    globalThis.clearTimeout = id => { timers.delete(id); clearTimeout(id); };
    try {
        dom.doc.body.innerHTML = '<div id="WorldInfo"><div id="world_popup"><select id="world_editor_select"></select></div></div>';
        dom.doc.getElementById('world_editor_select').innerHTML = '<option value="">-</option><option value="0">AlphaBook</option><option value="1">BetaBook</option>';
        const settings = normalizeSettings({ groups: [{ id: 'g1', name: 'One' }, { id: 'g2', name: 'Two' }],
            assignments: { AlphaBook: 'g1', BetaBook: 'g2' } });
        applyAllNativeWorldFilters(classifyWorldbooks({ worldNames, settings }), settings, { force: true });
        for (let i = 0; i < 50; i++) {
            dom.doc.querySelector('#wbo-mobile-editor-trigger').click();
            assert.equal(timers.size, 5);
            dom.doc.querySelector('#wbo-mp-clear').click();
            assert.equal(timers.size, 0);
            assert.equal(dom.doc.getElementById('wbo-mobile-picker-overlay'), null);
        }
    } finally {
        teardownNativeFilters();
        Object.assign(globalThis, { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout, SillyTavern });
        dom.restore();
    }
});

test('binding reader retains builder defaults and invalidates shallow cache edits', () => {
    const read = createBindingReader();
    const input = {
        characters: [{ avatar: 'card.png', shallow: true }],
        cachedCharBindings: { 'card.png': { primary: 'A' } },
        worldNamesSet: new Set(['A', 'B', 'C']),
        charLore: [{ name: 'card', extraBooks: ['B'] }],
    };
    assert.ok(read(input).has('B'));
    input.charLore[0].extraBooks[0] = 'C';
    assert.equal(read(input).has('B'), false);
    input.cachedCharBindings['card.png'].primary = 'B';
    assert.equal(read(input).get('B')[0].source, 'primary');
    assert.equal(read(input).has('A'), false);
    input.charLore.length = 0;
    assert.equal(read(input).has('C'), false);
});

test('many secondary titles retain sibling order with a single indexing pass', async () => {
    const { formatCharacterDisplayTitle } = await import('../src/core/classify.js');
    const owner = { avatar: 'card.png', charName: 'Card', source: 'extra' };
    const books = Array.from({ length: 2500 }, (_, i) => ({ worldName: String(i), source: 'extra' }));
    const map = new Map([[owner.avatar, books]]);
    const orders = new Map();
    for (let i = 0; i < books.length; i++) {
        assert.equal(formatCharacterDisplayTitle(String(i), [owner], map, orders), 'Card · 附加' + (i + 1));
    }
    assert.equal(orders.get(owner.avatar).size, books.length);
});
