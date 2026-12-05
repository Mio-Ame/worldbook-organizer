import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { STYLE_SHEETS } from '../src/style-manifest.js';

const ROOT = resolve(import.meta.dirname, '..');

test('style.css @import entries and src/style-manifest.js match and exist on disk', () => {
    const styleCss = readFileSync(resolve(ROOT, 'style.css'), 'utf8');
    const imports = [...styleCss.matchAll(/@import\s+url\(\s*['"]\.\/([^'"]+)['"]\s*\)\s*;/g)].map((m) => m[1]);
    assert.ok(imports.length > 0, 'style.css must contain at least one @import');
    assert.deepEqual(imports, STYLE_SHEETS, 'style.css @import order must match src/style-manifest.js STYLE_SHEETS');
    for (const relPath of imports) {
        const fullPath = resolve(ROOT, relPath);
        assert.equal(existsSync(fullPath), true, `Missing stylesheet referenced by style.css: ${relPath}`);
    }
});
