import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('A.8: 液态玻璃二级弹窗去除重暗色遮罩，使用轻雾遮罩与 @supports L3 磨砂（iOS 强制实底）', () => {
    const l95 = fs.readFileSync(path.join(ROOT, 'styles/95-ui-liquid.css'), 'utf8');
    const l96 = fs.readFileSync(path.join(ROOT, 'styles/96-entry-groups-liquid.css'), 'utf8');
    assert.ok(!l95.includes('rgba(15, 23, 42, 0.30)'), '95 浅色遮罩不得使用 0.30 重灰');
    assert.ok(!l95.includes('rgba(0, 0, 0, 0.55)'), '95 深色遮罩不得使用 0.55 压暗');
    assert.ok(!l96.includes('rgba(15, 23, 42, 0.30)'), '96 浅色遮罩不得使用 0.30 重灰');
    assert.ok(!l96.includes('rgba(0, 0, 0, 0.55)'), '96 深色遮罩不得使用 0.55 压暗');
    assert.ok(l95.includes('background: transparent !important;'));
    assert.ok(l96.includes('background: transparent !important;'));
});

test('A.9: 液态玻璃胶囊开关去除生硬 1px 内描边并统一 2px 呼吸边', () => {
    const l95 = fs.readFileSync(path.join(ROOT, 'styles/95-ui-liquid.css'), 'utf8');
    const l96 = fs.readFileSync(path.join(ROOT, 'styles/96-entry-groups-liquid.css'), 'utf8');
    assert.ok(!l95.includes('inset 0 0 0 1px var(--wbo-liquid-switch-border)'));
    assert.ok(!l96.includes('inset 0 0 0 1px var(--weg-liq-switch-border)'));
    assert.ok(l95.includes('top: 2px !important;'));
    assert.ok(l96.includes('padding: 2px !important;'));
});
