import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSettings } from '../src/core/settings.js';
import { readStyleSource } from './style-source.mjs';

test('251 X4: an old stored foreignDropdownBar:false migrates to true exactly once', () => {
    const first = normalizeSettings({ foreignDropdownBar: false });
    assert.equal(first.foreignDropdownBar, true);
    assert.equal(first.foreignDropdownBarMigrated, true);
    // A user who turns it off *after* migration keeps it off.
    const second = normalizeSettings({ foreignDropdownBar: false, foreignDropdownBarMigrated: true });
    assert.equal(second.foreignDropdownBar, false);
    assert.equal(second.foreignDropdownBarMigrated, true);
});

test('251 X2: badges truncate at the tail (left aligned), never center-clip', () => {
    const css = readStyleSource('30-dropdown-select2.css');
    const base = css.match(/\.wbo-s2-badge,\s*\n\.wbo-origin-badge\s*\{([\s\S]*?)\n\}/);
    assert.ok(base, 'badge base rule must exist');
    assert.match(base[1], /text-overflow:\s*ellipsis/);
    assert.match(base[1], /overflow:\s*hidden/);
    assert.match(base[1], /white-space:\s*nowrap/);
    assert.match(base[1], /text-align:\s*left/);
    assert.doesNotMatch(base[1], /justify-content:\s*center/);
    const mobile = readStyleSource('10-base-window.css');
    const mp = mobile.match(/\.wbo-mp-popover \.wbo-s2-badge,\s*\n\.wbo-mp-popover \.wbo-origin-badge\s*\{([\s\S]*?)\n\}/);
    assert.ok(mp, 'mobile badge rule must exist');
    assert.doesNotMatch(mp[1], /justify-content:\s*center/);
    assert.match(mp[1], /justify-content:\s*flex-start/);
});

test('251 X3: character rows share one fixed line height', () => {
    const css = readStyleSource('30-dropdown-select2.css');
    assert.match(css, /\.wbo-s2-item\.wbo-s2-char-row[^{]*\{[\s\S]*?height:\s*40px/);
    assert.match(css, /\.wbo-s2-item\.wbo-s2-char-row \.wbo-s2-title[\s\S]*?text-overflow:\s*ellipsis/);
});

test('253 AA4: ordinary rows use a two-line clamp, never single-line ellipsis', () => {
    const css = readStyleSource('10-base-window.css');
    const title = css.match(/#wbo-mp-list \.wbo-mp-sec:not\(\.wbo-mp-bare-sec\):not\(\.wbo-mp-char-sec\) \.wbo-mp-row-title[\s\S]*?\{([\s\S]*?)\n\}/);
    assert.ok(title, 'ordinary row title rule must exist');
    assert.match(title[1], /-webkit-line-clamp:\s*2/);
    assert.match(title[1], /white-space:\s*normal/);
});

test('253 AA3: row actions are right-aligned and keep a 45% cap', () => {
    const css = readStyleSource('10-base-window.css');
    const actions = css.match(/\.wbo-mp-row-actions\s*\{([\s\S]*?)\n\}/);
    assert.ok(actions, 'actions rule must exist');
    assert.match(actions[1], /justify-content:\s*flex-end/);
    assert.match(actions[1], /margin-left:\s*auto/);
    assert.match(actions[1], /max-width:\s*45%/);
});

test('253 AA2: badge text is sampled with rendered text and overflow styles', async () => {
    const src = await import('node:fs/promises').then((fs) => fs.readFile('src/native-filter/diag-report.js', 'utf8'));
    assert.match(src, /renderedText/);
    assert.match(src, /textOverflow/);
    assert.match(src, /justifyContent/);
    assert.match(src, /badgeSample/);
});

