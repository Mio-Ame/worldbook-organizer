import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walkFiles(dir, exts, out = []) {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkFiles(full, exts, out);
        else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
    }
    return out;
}

function rel(full) {
    return path.relative(ROOT, full).replace(/\\/g, '/');
}

const CSS_FILES = [
    ...walkFiles(path.join(ROOT, 'styles'), ['.css']),
    ...walkFiles(path.join(ROOT, 'src'), ['.css']),
    path.join(ROOT, 'style.css'),
].filter((p) => fs.existsSync(p));

const JS_FILES = [
    ...walkFiles(path.join(ROOT, 'src'), ['.js']),
    path.join(ROOT, 'index.js'),
].filter((p) => fs.existsSync(p));

// Read-only legacy dropdown stylesheets frozen by WBO hard redlines
const FROZEN_HAS_ALLOWLIST = new Set([
    'styles/30-dropdown-select2.css',
    'styles/31-editor-dropdown.css',
]);

// Ratchet cap for editable CSS files (tightened to 0 once Batch 4 finishes migrating :has() to state classes)
const MAX_EDITABLE_HAS_OCCURRENCES = 88;

test('Charter v1.4: 禁止使用原生 window.alert / confirm / prompt', () => {
    const hits = [];
    for (const file of JS_FILES) {
        const stripped = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''));
        const lines = stripped.split(/\r?\n/);
        lines.forEach((line, idx) => {
            const code = line.replace(/\/\/.*$/, '');
            if (/\b(?:window\.|globalThis\.)?(?:alert|confirm|prompt)\s*\(/.test(code)) {
                hits.push(`${rel(file)}:${idx + 1}: ${line.trim()}`);
            }
        });
    }
    assert.deepEqual(hits, [], `发现原生弹窗调用:\n${hits.join('\n')}`);
});

test('Charter v1.4: 禁止在 CSS 中使用 transition: all', () => {
    const hits = [];
    for (const file of CSS_FILES) {
        const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
        lines.forEach((line, idx) => {
            if (/transition\s*:[^;]*\ball\b/i.test(line)) {
                hits.push(`${rel(file)}:${idx + 1}: ${line.trim()}`);
            }
        });
    }
    assert.deepEqual(hits, [], `发现 transition: all:\n${hits.join('\n')}`);
});

test('Charter v1.4: 可编辑 CSS 文件中的 :has() 只能下降不能反弹（棘轮守卫）', () => {
    let editableCount = 0;
    const perFile = [];
    for (const file of CSS_FILES) {
        const r = rel(file);
        if (FROZEN_HAS_ALLOWLIST.has(r)) continue;
        const text = fs.readFileSync(file, 'utf8');
        const matches = text.match(/:has\(/g) || [];
        if (matches.length > 0) {
            editableCount += matches.length;
            perFile.push(`${r}: ${matches.length}`);
        }
    }
    assert.ok(
        editableCount <= MAX_EDITABLE_HAS_OCCURRENCES,
        `可编辑 CSS 中 :has() 数量 (${editableCount}) 超过棘轮上限 (${MAX_EDITABLE_HAS_OCCURRENCES}):\n${perFile.join('\n')}`,
    );
});

test('Charter v1.4: JS 中禁止内联 style="font-size:16px"', () => {
    const hits = [];
    for (const file of JS_FILES) {
        const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
        lines.forEach((line, idx) => {
            if (/font-size\s*:\s*16px/i.test(line)) {
                hits.push(`${rel(file)}:${idx + 1}: ${line.trim()}`);
            }
        });
    }
    assert.deepEqual(hits, [], `发现 JS 内联 16px:\n${hits.join('\n')}`);
});

test('Charter v1.4: package.json 必须提供 npm run verify 聚合守卫', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.ok(
        typeof pkg.scripts?.verify === 'string' && pkg.scripts.verify.includes('audit-wbo-redlines.mjs'),
        'package.json scripts.verify 必须包含 audit-wbo-redlines.mjs',
    );
});

test('Charter v1.4: 液态玻璃遮罩严禁使用 0.30/0.55 重暗色背景，且 83-token-inspector 不得污染桌面端 16px', () => {
    const l95 = fs.readFileSync(path.join(ROOT, 'styles/95-ui-liquid.css'), 'utf8');
    const l96 = fs.readFileSync(path.join(ROOT, 'styles/96-entry-groups-liquid.css'), 'utf8');
    const tok = fs.readFileSync(path.join(ROOT, 'styles/83-token-inspector.css'), 'utf8');
    assert.ok(!l95.includes('rgba(15, 23, 42, 0.30)') && !l95.includes('rgba(0, 0, 0, 0.55)'));
    assert.ok(!l96.includes('rgba(15, 23, 42, 0.30)') && !l96.includes('rgba(0, 0, 0, 0.55)'));
    assert.ok(!tok.includes('font-size: 16px'));
});
