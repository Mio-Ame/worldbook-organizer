import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { FIRST_FRAME_STYLE_SHEETS, OPTIONAL_STYLE_SHEETS, STYLE_SHEETS } from '../src/style-manifest.js';

const root = resolve(import.meta.dirname, '..');
const read = path => readFileSync(join(root, path), 'utf8');
// Match static ESM imports, including bare side effects and export-from declarations.
// Require a declaration boundary, strip comments, exclude dynamic import() syntax.
function staticImports(code) {
    const stripped = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');
    return [...stripped.matchAll(/(?:^|[;\n])\s*(?:import\s+(?:(?:[\w$*{},\s]+)\s+from\s+)?|export\s+(?:\*\s*(?:as\s+\w+\s*)?|\{[^}]*\})\s+from\s+)['"]([^'"]+)['"]/gm)]
        .map(match => match[1]);
}
function graph(entry) {
    const parents = new Map([[entry, null]]);
    for (const path of parents.keys()) {
        for (const specifier of staticImports(read(path))) {
            if (!specifier.startsWith('.')) continue;
            const dep = relative(root, resolve(root, dirname(path), specifier)).replaceAll('\\', '/');
            if (!dep.endsWith('.js') || !existsSync(join(root, dep)) || parents.has(dep)) continue;
            parents.set(dep, path);
        }
    }
    return parents;
}
const optional = [
    'src/native-filter.js', 'src/panel-organize.js', 'src/panel-scan-view.js', 'src/panel-settings.js',
    'src/panel-favorite-library.js', 'src/panel-token-inspector.js', 'src/core/token-inspector.js',
    'src/batch-worldbook-io.js', 'src/panel-stitch.js', 'src/panel-dedup.js', 'src/panel-character-replace.js',
    'src/entry-groups/panel.js', 'src/manager-touch-drag.js',
    ...readdirSync(join(root, 'src/native-filter')).filter(name => name.endsWith('.js') && !['runtime-state.js', 'bar-mount.js'].includes(name))
        .map(name => 'src/native-filter/' + name),
];
test('R21 graph scanner includes import and re-export forms, excludes import()', () => {
    assert.deepEqual(staticImports(`import './side.js';
import { x,
 y } from './one.js';
export * from './two.js';
export { x } from './three.js';
export * as bundle from './four.js';
const p = import('./lazy.js'); // comment
/* import './comment.js'; */`), ['./side.js', './one.js', './two.js', './three.js', './four.js']);
});
test('R21 entry static graph has no optional or native-only module', () => {
    const paths = graph('index.js');
    for (const dep of optional) {
        const chain = [];
        for (let path = dep; paths.has(path) && path; path = paths.get(path)) chain.unshift(path);
        assert.equal(paths.has(dep), false, 'static back edge: ' + chain.join(' -> '));
    }
    assert(paths.has('src/panel-manager.js'), 'manager is part of the essential graph');
    assert(paths.has('src/core/runtime-handles.js'));
});
test('R21 no native hub from any panel dependency graph, except explicit native entrance', () => {
    for (const entry of ['src/panel-manager.js','src/panel-manager-actions.js','src/panel-manager-list.js','src/panel-quick-view.js',
        'src/panel-search-view.js','src/panel-scan-view.js','src/panel-settings.js','src/panel-token-inspector.js',
        'src/panel-stitch.js','src/entry-groups/panel.js','src/panel-dedup.js','src/entry-accordion.js','src/core/editor-tokenizer.js']) {
        const paths = graph(entry);
        assert(!paths.has('src/native-filter.js'), entry + ' statically loads native hub');
        if (entry === 'src/panel-dedup.js') assert(!paths.has('src/panel-manager.js'), 'dedup back edge into manager');
    }
});
test('R21 all 23 audited direct static back edges are gone', () => {
    const edges = {
        'index.js': ['src/panel-manager.js','src/panel-token-inspector.js'],
        'src/panel-manager.js': ['src/native-filter.js','src/panel-organize.js','src/panel-scan-view.js','src/panel-settings.js','src/panel-token-inspector.js','src/panel-favorite-library.js','src/batch-worldbook-io.js'],
        'src/panel-manager-actions.js': ['src/native-filter.js','src/batch-worldbook-io.js'],
        'src/panel-manager-list.js': ['src/panel-quick-view.js','src/native-filter.js'],
        'src/core/editor-tokenizer.js': ['src/core/token-inspector.js'],
        'src/entry-accordion.js': ['src/panel-favorite-library.js'],
        'src/entry-groups/panel.js': ['src/native-filter.js'],
        'src/panel-dedup.js': ['src/panel-manager.js'],
        'src/panel-quick-view.js': ['src/panel-token-inspector.js'],
        'src/panel-scan-view.js': ['src/native-filter.js'],
        'src/panel-search-view.js': ['src/native-filter.js'],
        'src/panel-settings.js': ['src/native-filter.js'],
        'src/panel-token-inspector.js': ['src/native-filter.js'],
        'src/panel-stitch.js': ['src/panel-favorite-library.js'],
    };
    assert.equal(Object.values(edges).flat().length, 23);
    for (const [entry, deps] of Object.entries(edges)) {
        const imports = staticImports(read(entry)).filter(spec => spec.startsWith('.'))
            .map(spec => relative(root, resolve(root, dirname(entry), spec)).replaceAll('\\','/'));
        for (const dep of deps) assert(!imports.includes(dep), entry + ' -> ' + dep);
    }
});

test('R21 first frame imports only shared CSS; all global ranks unchanged', () => {
    const entries = [...read('style.css').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@import\s+url\(\s*['"]\.\/([^'"]+)['"]\s*\)/g)].map(m => m[1]);
    assert.deepEqual(entries, FIRST_FRAME_STYLE_SHEETS);
    assert(entries.includes('styles/40-organize-ai.css'), 'shared manager rules are not lazy');
    for (const path of OPTIONAL_STYLE_SHEETS) assert(!entries.includes(path));
    assert.equal(STYLE_SHEETS.indexOf('styles/30-dropdown-select2.css'), 2);
    assert.equal(STYLE_SHEETS.indexOf('styles/31-editor-dropdown.css'), 3);
    assert.equal(STYLE_SHEETS.indexOf('styles/83-token-inspector.css'), 12);
});

test('R22 W1b: cold entry and manager closure exclude unopened binding/draft, import protection and heavyweight diagnostic modules', () => {
    for (const entry of ['index.js', 'src/panel-manager.js']) {
        const paths = graph(entry);
        for (const dep of ['src/panel-binding.js', 'src/stitch-draft.js', 'src/worldbook-import-protect.js',
            'src/diag-trace.js', 'src/core/crumbs.js', 'src/native-filter/diag-report.js', 'src/diag-upload.js']) {
            const chain = [];
            for (let path = dep; paths.has(path) && path; path = paths.get(path)) chain.unshift(path);
            assert.equal(paths.has(dep), false, chain.join(' -> '));
        }
        assert(paths.has('src/core/diag-proxy.js'));
        // Search-view (W2a owner) still imports the now-thin stats re-export.
        assert.match(read('src/core/diag-stats.js'), /^export .*from '.\/diag-proxy.js';/);
    }
    assert.match(read('src/panel-manager-actions.js'), /import\('\.\/panel-binding\.js'\)/);
    assert.match(read('index.js'), /import\('\.\/src\/worldbook-import-protect\.js'\)/);
});

const heavy = new Set([
    'src/native-filter/diagnostics.js', 'src/native-filter/picker-focus-diagnostics.js',
    'src/core/panel-drag-diagnostics.js', 'src/diag-trace.js',
    'src/native-filter/diag-report.js', 'src/diag-upload.js',
]);
test('R23 W1-C every production closure outside lazy diagnostic modules excludes all six', () => {
    const entries = ['index.js', ...readdirSync(join(root, 'src'), { recursive: true })
        .filter(name => name.endsWith('.js')).map(name => 'src/' + name.replaceAll('\\', '/'))];
    const violations = [];
    const internal = [];
    // Every static path entering the lazy closure crosses a direct edge. Scan
    // all roots, including modules that index.js only reaches dynamically.
    for (const path of entries) {
        for (const spec of staticImports(read(path))) {
            if (!spec.startsWith('.')) continue;
            const dep = relative(root, resolve(root, dirname(path), spec.split(/[?#]/)[0])).replaceAll('\\', '/');
            if (heavy.has(dep)) (heavy.has(path) ? internal : violations).push(path + ' -> ' + dep);
        }
    }
    assert.deepEqual(violations, []);
    for (const path of heavy) assert(entries.includes(path), path);
    assert(internal.includes('src/native-filter/diag-report.js -> src/native-filter/diagnostics.js'));
    for (const entry of ['index.js', 'src/native-filter.js', 'src/panel-manager.js', 'src/manager-touch-drag.js']) {
        assert.deepEqual([...graph(entry).keys()].filter(path => heavy.has(path)), [], entry);
    }
});
