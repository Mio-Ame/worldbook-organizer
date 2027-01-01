import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import * as manifest from '../src/style-manifest.js';

const read = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
test('R43: contrast sheet is a small lazy workbench asset, never a startup stylesheet', () => {
    assert.deepEqual(manifest.WORKBENCH_STYLE_SHEETS, [manifest.WORKBENCH_STYLE, 'styles/90b-dedup-workbench.css', 'styles/90c-stitch-ai.css', 'styles/91-workbench-contrast.css', 'styles/92-dedup-layout.css', 'styles/93-compare-editor.css', 'styles/94-entry-differences.css']);
    assert.ok(!manifest.STYLE_SHEETS.includes('styles/94-entry-differences.css'));
    assert.ok(!manifest.STYLE_SHEETS.includes('styles/91-workbench-contrast.css'));
    const loader = read('src/workbench-styles.js');
    assert.match(loader, /Promise\.all/);
    assert.match(loader, /WORKBENCH_STYLE_SHEETS\.map/);
    assert.match(loader, /STYLE_ASSET_VERSION/);
});
test('R43: scoped theme-derived hierarchy does not replace host textures or layout', () => {
    const path = 'styles/91-workbench-contrast.css';
    assert.equal(existsSync(new URL('../' + path, import.meta.url)), true, 'contrast module must exist');
    const css = read(path);
    assert.ok(css.length < 12000);
    assert.match(css, /WHY:/);
    assert.doesNotMatch(css, /\.wbo-stitch-modal(?!:not\(\.wbo-dedup-modal\))/, 'dedup reuses the stitch class and must be explicitly excluded');
    assert.match(css, /--wbo-st-tray:/);
    assert.match(css, /--wbo-st-card-off-border:/);
    assert.match(css, /--wbo-st-shadow:/);
    assert.match(css, /wbo-theme-dark/);
    assert.match(css, /data-wbo-palette="host"/);
    assert.doesNotMatch(css, /backdrop-filter|background-image|opacity\s*:|(?:^|[;\n])\s*(?:height|width|padding|margin|gap|font-size)\s*:/);
    for (const selector of css.matchAll(/(?:^|\})\s*(?:\/\*[\s\S]*?\*\/\s*)?([^{}]+)\{/g)) {
        assert.match(selector[1], /wbo-stitch-modal|wbo-diffview-modal/, 'every rule must be workbench-scoped');
    }
});

test('R41/R43: lazy styles share readiness, wait for all assets and retry a failed group without duplicates', async (t) => {
    const originalDocument = globalThis.document;
    t.after(() => { if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument; });
    const links = [];
    globalThis.document = {
        head: { querySelector() { return null; }, append(link) { links.push(link); } },
        createElement() {
            const handlers = new Map();
            return { dataset: {}, addEventListener(type, fn) { handlers.set(type, fn); },
                emit(type) { handlers.get(type)?.(); }, remove() { links.splice(links.indexOf(this), 1); } };
        },
    };
    // Use an isolated HTTP-origin module to exercise the real loader, not its Node file guard.
    const source = read('src/workbench-styles.js')
        .replace(/^import\s+\{[^}]+\}\s+from\s+'\.\/style-manifest\.js';\n/, 'const STYLE_ASSET_VERSION = ' + JSON.stringify(manifest.STYLE_ASSET_VERSION) +
            '; const WORKBENCH_STYLE_SHEETS = ' + JSON.stringify(manifest.WORKBENCH_STYLE_SHEETS) + ';\n')
        .replace("from './style-loader.js'", 'from ' + JSON.stringify(new URL('../src/style-loader.js', import.meta.url).href))
        .replaceAll('import.meta.url', JSON.stringify('https://fixture.invalid/src/workbench-styles.js'));
    const { loadWorkbenchStyles } = await import('data:text/javascript,' + encodeURIComponent(source));
    const first = loadWorkbenchStyles();
    assert.equal(loadWorkbenchStyles(), first);
    assert.equal(links.length, manifest.WORKBENCH_STYLE_SHEETS.length);
    assert.ok(links.every((link) => link.href.endsWith('?v=' + manifest.STYLE_ASSET_VERSION)));
    let finished = false;
    first.then(() => { finished = true; });
    links[0].emit('load');
    await Promise.resolve();
    assert.equal(finished, false, 'measurements must wait for the contrast sheet too');
    links[1].emit('error');
    links.slice(2).forEach((link) => link.emit('load'));
    await first;
    assert.equal(links.length, 0, 'asset failure removes the whole group');
    const retry = loadWorkbenchStyles();
    assert.notEqual(retry, first);
    assert.equal(links.length, manifest.WORKBENCH_STYLE_SHEETS.length);
    links.forEach((link) => link.emit('load'));
    await retry;
    assert.equal(loadWorkbenchStyles(), retry);
    assert.equal(links.length, manifest.WORKBENCH_STYLE_SHEETS.length, 'successful reopening must not duplicate sheets');
});
