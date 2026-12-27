import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = file => readFileSync(new URL('../src/' + file + '.js', import.meta.url), 'utf8');

test('normal presses, popup opens and select snapshots gate diagnostic work', () => {
    const js = source('native-filter');
    assert.match(js, /const logDown = [^{]+\{\s*if \(isDiagnosticSnapshotEnabled\(\)\) \{[^}]*noteNativeGestureDown/);
    assert.match(js, /if \(isDiagnosticSnapshotEnabled\(\)\) snapshotNativeEntryState\('popup-open'\)/);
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
    assert.match(js, /renderRow = gid === EDITOR_GLOBALS_GROUP_ID\s+\? book => renderMpRowHtml\(book, \{ inlineSub: true \}\)/);
    assert.match(js, /secQueue.html\(books, renderRow\)/);
});
