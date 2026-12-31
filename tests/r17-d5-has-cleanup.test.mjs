import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function countNonProtectedCssHas() {
    const protectedSet = new Set([
        'styles/30-dropdown-select2.css',
        'styles/31-editor-dropdown.css',
    ]);
    const files = [];
    for (const dir of ['styles', 'src/entry-groups']) {
        const abs = path.join(ROOT, dir);
        for (const name of fs.readdirSync(abs)) {
            if (!name.endsWith('.css')) continue;
            const rel = `${dir}/${name}`;
            if (protectedSet.has(rel)) continue;
            files.push(rel);
        }
    }
    let total = 0;
    const perFile = {};
    for (const rel of files) {
        const matches = read(rel).match(/:has\(/g);
        const n = matches ? matches.length : 0;
        if (n > 0) perFile[rel] = n;
        total += n;
    }
    return { total, perFile };
}

test('R17 D-5 P0-4.1: native-entry-point toggles .weg-search-with-controls and native-view.css drops unconstrained/nested :has()', () => {
    const entryJs = read('src/entry-groups/native-entry-point.js');
    const nativeCss = read('src/entry-groups/native-view.css');

    assert.match(entryJs, /function setSearchControlsHost\(/);
    assert.match(entryJs, /classList\.add\('weg-search-with-controls'\)/);
    assert.match(entryJs, /classList\.remove\('weg-search-with-controls'\)/);
    assert.match(entryJs, /setSearchControlsHost\(pagination\?\.parentElement \|\| null\)/);

    assert.doesNotMatch(nativeCss, /#WorldInfo\s+:has\(#weg-native-entry-controls\)\s+#world_info_search/);
    assert.doesNotMatch(nativeCss, /:has\(> #world_info_search\):has\(/);
    assert.match(nativeCss, /#WorldInfo\s+\.weg-search-with-controls\s*\{/);
    assert.match(nativeCss, /#WorldInfo\s+\.weg-search-with-controls\s*>\s*#world_info_search/);
});

test('R17 D-5 P0-4.2: liquid entry-row batch highlight relies purely on .is-batch-selected without :has(checkbox)', () => {
    const wegLiquidCss = read('styles/96-entry-groups-liquid.css');

    assert.doesNotMatch(wegLiquidCss, /:has\(input\[type="checkbox"\]:checked\)/);
    assert.match(wegLiquidCss, /\.weg-modal\.weg-ui-liquid\s+\.weg-entry-row\.is-batch-selected\s*\{/);
});

test('R17 D-5 acceptance: non-protected CSS :has( count drops from 78 to <= 74', () => {
    const { total } = countNonProtectedCssHas();
    assert.ok(total <= 74, `Expected non-protected CSS :has( count <= 74, got ${total}`);
});
