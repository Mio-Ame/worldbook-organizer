import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    WORKBENCH_STYLE_SHEETS,
    STYLE_SHEETS,
    LIQUID_STYLE_SHEETS,
} from '../src/style-manifest.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function extractWboClasses(files) {
    const out = new Set();
    for (const rel of files) {
        const css = read(rel).replace(/\/\*[\s\S]*?\*\//g, '');
        for (const m of css.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
            if (m[1].startsWith('wbo-')) out.add(m[1]);
        }
    }
    return out;
}

function walkJs(dir) {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) out.push(...walkJs(full));
        else if (ent.name.endsWith('.js')) out.push(full);
    }
    return out;
}

test('Every standalone modal using styles/90-94 exclusive classes calls loadWorkbenchStyles()', () => {
    const wbClasses = extractWboClasses(WORKBENCH_STYLE_SHEETS);
    const baseClasses = extractWboClasses([...STYLE_SHEETS, ...LIQUID_STYLE_SHEETS]);
    const exclusive90To94 = new Set([...wbClasses].filter((cls) => !baseClasses.has(cls)));
    assert.ok(exclusive90To94.size > 100, 'Expected >100 exclusive classes in styles/90-94');

    const violations = [];
    const checkedModals = [];

    for (const abs of walkJs(path.join(ROOT, 'src'))) {
        const rel = path.relative(ROOT, abs).replace(/\\/g, '/');
        if (rel === 'src/panel-window.js') continue; // modal factory itself
        const src = fs.readFileSync(abs, 'utf8');
        const opensModal = /\b(?:createSubModal|createModal)\s*\(/.test(src);
        if (!opensModal) continue;

        const usedExclusive = new Set();
        for (const m of src.matchAll(/\b(wbo-[a-zA-Z0-9_-]+)\b/g)) {
            if (exclusive90To94.has(m[1])) usedExclusive.add(m[1]);
        }
        if (usedExclusive.size === 0) continue;

        checkedModals.push(rel);
        const importsLoader = /import\s*\{[^}]*\bloadWorkbenchStyles\b[^}]*\}\s*from\s*['"][^'"]*workbench-styles\.js['"]/.test(src);
        const callsLoader = /\bloadWorkbenchStyles\s*\(\s*['\"][a-zA-Z]+['\"]\s*\)/.test(src);
        if (!importsLoader || !callsLoader) {
            violations.push({
                file: rel,
                importsLoader,
                callsLoader,
                sampleClasses: [...usedExclusive].slice(0, 5),
            });
        }
    }

    assert.ok(checkedModals.includes('src/panel-favorite-library.js'), 'Favorite library modal must be covered');
    assert.ok(checkedModals.includes('src/panel-dedup.js'), 'Dedup modal must be covered');
    assert.ok(checkedModals.includes('src/panel-stitch.js'), 'Stitch modal must be covered');
    assert.ok(checkedModals.includes('src/panel-stitch-diff.js'), 'Stitch diff modal must be covered');
    assert.deepEqual(
        violations,
        [],
        `Standalone modals using styles/90-94 exclusive classes without calling loadWorkbenchStyles(): ${JSON.stringify(violations, null, 2)}`,
    );
});

test('panel-favorite-library awaits loadWorkbenchStyles() inside openFavoriteLibraryModal (never at module top-level)', () => {
    const src = read('src/panel-favorite-library.js');
    assert.match(src, /export\s+async\s+function\s+openFavoriteLibraryModal\s*\(/);
    assert.match(src, /export\s+async\s+function\s+openFavoriteLibraryModal[\s\S]{0,220}await\s+loadWorkbenchStyles\s*\(\s*'favorites'\s*\)/);
    // Ensure it is NOT called at module top-level (which would eagerly load styles on manager startup)
    const beforeExport = src.slice(0, src.indexOf('export async function openFavoriteLibraryModal'));
    assert.doesNotMatch(beforeExport, /loadWorkbenchStyles\s*\(/);
});

test('Favorite Library is pure browse + single open-in-stitch CTA, and Move Group omits redundant close button', () => {
    const favLib = read('src/panel-favorite-library.js');
    assert.doesNotMatch(favLib, /wbo-fav-lib-writebar|data-fav-lib-select-all|data-fav-lib-status|data-fav-lib-close/);
    assert.match(favLib, /data-fav-lib-open-stitch>在缝合中打开<\/button>/);
    assert.match(favLib, /openWorldbookStitchModal\(\{\s*leftKind:\s*'favorites',\s*stack:\s*true\s*\}\)/);

    const dialogs = read('src/panel-manager-dialogs.js');
    const moveStart = dialogs.indexOf('function openMoveGroupModal');
    const moveBody = dialogs.slice(moveStart, moveStart + 2200);
    assert.match(moveBody, /id="wbo-move-new-group"/);
    assert.doesNotMatch(moveBody, /id="wbo-cancel-btn"/);
});
