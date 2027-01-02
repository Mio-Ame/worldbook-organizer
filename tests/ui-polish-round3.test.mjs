import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/core/settings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Round 3 #1: in-panel grouped-select pickers use zero-mutation option scan, WeakMap cache, gated diagnostics, and 24-row initial budget', () => {
    const rs = read('src/native-filter/runtime-state.js');
    assert.ok(rs.includes('_popupGroupedCache'), 'buildPopupGroupedSections must cache grouped sections per selectEl');
    assert.ok(!rs.includes('opt.dataset.wboRealName = realName'), 'must not mutate 4000+ option DOM attributes on every dropdown open');
    const gsc = read('src/native-filter/grouped-select-control.js');
    assert.ok(gsc.includes('if (!entryDiagnosticRole || !isDiagnosticSnapshotEnabled()) return;'), 'entry picker diagnostics must be gated behind snapshot flag');
    assert.match(gsc, /import .*liveDialogSelectFor.*from '.\/live-select-runtime.js'/);
    assert.match(gsc, /if \(isDiagnosticSnapshotEnabled\(\)\) _diag.lastPickerWrite/);
    assert.ok(gsc.includes('createPickerRows(listEl, 24,'), 'initial row budget matches mobile-editor-picker (24)');
});

test('Round 3 #2: verbose dev/design tips are removed from settings', () => {
    const ps = read('src/panel-settings.js');
    assert.ok(!ps.includes('玻璃色板与经典配色独立保存'));
    assert.ok(!ps.includes('data-liquid-palette-tip'));
    assert.ok(!ps.includes('「当前角色」「已全局」各占一行'));
    assert.ok(!ps.includes('常用操作显示在适用世界书的行尾'));
    assert.ok(!ps.includes('开启后与主全局框使用同一分组模型'));
});

test('Round 3 #3: compact JSON export checkbox defaults to unchecked even on lowMemory mobile', () => {
    const io = read('src/batch-worldbook-io.js');
    assert.ok(io.includes('<input type="checkbox" data-export-compact>'));
    assert.ok(!io.includes("data-export-compact${lowMemory ? ' checked' : ''}"));
});

test('Round 3 #4: new users default to liquid glass, legacy users stay classic, label renamed to 经典纯色, and liquid topbar uses translucent glass sheen', () => {
    assert.equal(DEFAULT_SETTINGS.uiStyle, 'liquid');
    assert.equal(normalizeSettings(null).uiStyle, 'liquid');
    assert.equal(normalizeSettings({}).uiStyle, 'liquid');
    assert.equal(normalizeSettings({ themeMode: 'dark', groups: [] }).uiStyle, 'classic');
    assert.equal(normalizeSettings({ themeMode: 'light', uiStyle: 'classic' }).uiStyle, 'classic');
    assert.equal(normalizeSettings({ themeMode: 'light', uiStyle: 'liquid' }).uiStyle, 'liquid');

    const ps = read('src/panel-settings.js');
    assert.ok(!ps.includes('经典（原版）'));
    assert.ok(read('src/liquid-palettes.js').includes('清晰实底'));

    const css95 = read('styles/95-ui-liquid.css');
    assert.ok(css95.includes('radial-gradient(ellipse 85% 42%'));
    assert.ok(css95.includes('background: var(--wbo-liquid-header-bg) var(--wbo-liquid-shell-bg) !important;'));
});
