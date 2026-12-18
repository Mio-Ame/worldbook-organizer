import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = ['native-filter.js', 'native-filter/picker-height.js']
    .map(file => readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8')).join('\n');

test('S15: dropdown height writes live only inside applyDropdownHeight', () => {
    const start = source.indexOf('function applyDropdownHeight');
    const end = source.indexOf('function applyPickerListCap');
    assert.ok(start >= 0 && end > start, 'applyDropdownHeight must exist before applyPickerListCap');
    const fn = source.slice(start, end);
    const outside = source.slice(0, start) + source.slice(end);
    assert.match(fn, /el\.style\.setProperty\(variable/);
    assert.equal((outside.match(/style\.setProperty\('--wbo-mp-list-max'/g) || []).length, 0, 'no direct list height write outside the writer');
    assert.equal((outside.match(/dataset\.wboListMax/g) || []).length, 0, 'no direct list height cache outside the writer');
    assert.equal((outside.match(/setProperty\('max-height',\s*next/g) || []).length, 0, 'no max-height writes outside the writer');
});
