import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const js = readFileSync(new URL('../src/entry-groups/native-view.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/entry-groups/native-view.css', import.meta.url), 'utf8');
const body = (name, next) => js.slice(js.indexOf(`function ${name}(`), js.indexOf(`function ${next}(`));

test('grouped touch styling targets unprotected entry handles only', () => {
    const rule = css.match(/#world_popup_entries_list\.weg-native-sorted-groups \.world_entry\[uid\]:not\(\[data-weg-readonly="true"\]\):not\(\[data-weg-db-readonly="1"\]\) \.drag-handle[^{}]+\{([^}]+)\}/);
    assert.ok(rule);
    for (const value of ['touch-action: none', 'user-select: none', '-webkit-user-select: none', '-webkit-touch-callout: none']) assert.ok(rule[1].includes(value));
    assert.doesNotMatch(rule[1], /!important/);
});

test('non-passive move belongs to live handle gesture and is removed with capture', () => {
    const start = body('startGroupDrag', 'blockHostDrag');
    const end = body('finishGroupDrag', 'commitNativeEntryMove');
    assert.match(start, /handle\.setPointerCapture\(event\.pointerId\)/);
    assert.match(start, /event\.pointerType === 'touch'[\s\S]*?addEventListener\('touchmove', blockDraggedTouchMove, \{ capture: true, passive: false \}\)/);
    assert.match(end, /removeEventListener\('touchmove', blockDraggedTouchMove, true\)/);
    assert.match(end, /removeEventListener\('selectstart', blockDragSelection, true\)/);
    assert.match(end, /handle\.releasePointerCapture\(pointerId\)/);
    assert.match(body('blockDraggedTouchMove', 'cancelDraggedTouch'), /if \(!isDragHandleEvent\(event\)\) return;[\s\S]*?if \(event\.cancelable\) event\.preventDefault\(\)/);
    assert.match(body('isDragHandleEvent', 'blockDraggedTouchMove'), /closest\?\.\('\.drag-handle'\) === drag\.handle/);
});

test('commit requires same writable book identity; hidden and rebuilt list cancel', () => {
    assert.match(body('isLiveEntryDrag', 'isDragHandleEvent'), /getCurrentEditorWorldName\(\) === drag\.book[\s\S]*?!isReadOnlyHandle\(drag\.source, drag\.handle\)/);
    assert.match(body('finishGroupDrag', 'commitNativeEntryMove'), /mayCommit = event\?\.type === 'pointerup' && drop && isLiveEntryDrag\(drag\)/);
    assert.match(body('cancelHiddenDrag', 'startGroupDrag'), /if \(document\.hidden\) finishGroupDrag\(\)/);
    assert.match(js, /list === groupDrag\.list && worldName === groupDrag\.book[\s\S]*?finishGroupDrag\(\)/);
    assert.match(js, /document\.addEventListener\('visibilitychange', cancelHiddenDrag\)/);
    assert.match(js, /document\.removeEventListener\('visibilitychange', cancelHiddenDrag\)/);
});
