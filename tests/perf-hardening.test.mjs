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
