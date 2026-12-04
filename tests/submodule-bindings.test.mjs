import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Guard every split submodule under src/native-filter/ against:
 * 1. Referencing a top-level symbol from src/native-filter.js without importing or declaring it.
 * 2. Mutating an imported ESM live binding directly (must use a setter helper).
 */
test('native-filter submodules import all referenced parent symbols and never mutate ESM live bindings', () => {
    const nf = readFileSync('src/native-filter.js', 'utf8');
    const nfTop = new Set();
    for (const m of nf.matchAll(/^(?:export\s+)?(?:function|const|let|var)\s+([_$a-zA-Z][_$a-zA-Z0-9]*)/gm)) {
        nfTop.add(m[1]);
    }
    for (const m of nf.matchAll(/^import\s+\{([^}]+)\}/gm)) {
        for (const n of m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop()).filter(Boolean)) {
            nfTop.add(n);
        }
    }

    const dir = 'src/native-filter';
    const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
    assert.ok(files.length >= 6, 'expected split submodules under src/native-filter/');

    const issues = [];
    for (const file of files) {
        const src = readFileSync(join(dir, file), 'utf8');
        const imported = new Set();
        for (const m of src.matchAll(/^import\s+\{([\s\S]*?)\}\s+from/gm)) {
            for (const n of m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop()).filter(Boolean)) {
                imported.add(n);
            }
        }
        const localDecls = new Set();
        for (const m of src.matchAll(/\b(?:function|const|let|var)\s+([_$a-zA-Z][_$a-zA-Z0-9]*)/g)) {
            localDecls.add(m[1]);
        }

        // Strip comments and string literals to avoid false positives
        const codeOnly = src
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\/\/.*$/gm, '')
            .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, '""');

        for (const sym of nfTop) {
            if (imported.has(sym) || localDecls.has(sym)) continue;
            // Skip very short generic names or common property names unlikely to be free globals
            if (sym.length <= 2) continue;
            const freeRef = new RegExp(`(?<![.\\w$])${sym}\\b(?!\\s*:)`);
            if (freeRef.test(codeOnly)) {
                issues.push(`${file}: missing import for "${sym}"`);
            }
        }

        // Check no direct assignment/increment to imported ESM live bindings
        for (const sym of imported) {
            const mutateRe = new RegExp(`(?<![.\\w$])${sym}\\s*(?:\\+\\+|--|\\+=|-=|=(?!=))|(?:\\+\\+|--)\\s*${sym}\\b`);
            if (mutateRe.test(codeOnly)) {
                issues.push(`${file}: mutates imported ESM live binding "${sym}"`);
            }
        }
    }

    assert.deepEqual(issues, [], `submodule binding guard failed:\n${issues.join('\n')}`);
});
