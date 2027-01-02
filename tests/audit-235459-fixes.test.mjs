import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('audit P0-1: dropdown surfaces keep host backdrop variables, inline material and cleanup', () => {
    const source = read('src/native-filter/bar-mount.js');
    assert.doesNotMatch(source, /isLowMemMobile\(\)|suppressBackdrop/);
    assert.match(source, /setStyleIfChanged\(root, '--wbo-dropdown-head-backdrop', listBackdrop \|\| rowBackdrop \|\| 'none'\);/);
    assert.match(source, /const cappedShellBackdrop = capDropdownBackdrop\(shellBackdrop\) \|\| 'none';/);
    assert.match(source, /setStyleIfChanged\(root, '--wbo-dropdown-shell-backdrop', cappedShellBackdrop\);/);
    assert.match(source, /setStyleIfChanged\(root, '--wbo-dropdown-list-backdrop', listBackdrop \|\| 'none'\);/);
    assert.match(source, /if \(backdrop\) setStyleIfChanged\(root, '--wbo-dropdown-backdrop', backdrop\);/);
    assert.match(source, /removeStyleIfPresent\(el, '-webkit-backdrop-filter'\)/);
    assert.match(source, /removeStyleIfPresent\(el, 'backdrop-filter'\)/);
});

test('audit P1-1: disk-truth names are fetched inside worldbook write locks', async () => {
    const host = await import('../src/host.js');
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    let editCalls = 0;
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => [],
            world_names: [],
            extensionSettings: { worldbook_organizer: {} },
            saveSettingsDebounced: () => {},
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        }),
    };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/list')) {
            return { ok: true, json: async () => [{ file_id: 'ExistingBook' }] };
        }
        if (String(url).includes('/api/worldinfo/edit')) editCalls += 1;
        return { ok: true, json: async () => ({}) };
    };
    try {
        const res = await host.createEmptyWorldbookDirect('existingbook');
        assert.equal(res.ok, false);
        assert.match(res.error || '', /已存在/);
        assert.equal(editCalls, 0, 'disk conflict must stop before /api/worldinfo/edit');
        const names = await host.fetchLatestWorldbookNamesForConflict();
        assert.ok(names.some((name) => name.toLowerCase() === 'existingbook'));
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('audit P1-2/P1-3/P1-4: replacement locks, rename close protection and AI target kinds are wired', () => {
    const replacePanel = read('src/panel-character-replace.js');
    assert.match(replacePanel, /let confirming = false;/);
    assert.match(replacePanel, /if \(!confirmed \|\| closed \|\| busy \|\| finished \|\| !source \|\| !right\) return;/);
    assert.match(replacePanel, /migrations = createReplacementMigrationManager\(\);/);
    const organize = read('src/panel-organize.js');
    assert.match(organize, /closeProtection:\s*\{/);
    assert.match(organize, /isProtected:\s*\(\) => applyInFlight/);
    assert.match(organize, /closeSubModal\(\{ overlay \}\)/);
    const ai = read('src/panel-stitch-ai.js');
    assert.equal(/state\.leftKind|state\.rightKind/.test(ai), false);
    assert.match(ai, /getSidesState\?\.\(\)\?\.\[state\.targetSide\]\?\.kind/);
});

test('audit P1-5/P1-6/P1-7(P1-8): project/draft structural sharing and portal/static guards stay wired', () => {
    const projects = read('src/stitch-projects.js');
    assert.match(projects, /\}, \{ clone: false \}\);/);
    assert.match(projects, /const normalized = normalizeProjectRecord\(projectRecord, \{ clone: false \}\);/);
    assert.match(projects, /return \{ ok: true, project: record, backend: 'indexedDB' \};/);
    assert.match(projects, /return \{ ok: true, project: updated, backend: 'indexedDB' \};/);
    assert.match(projects, /\}\)\.map\(\(record\) => deepClone\(record\)\);/);
    const draft = read('src/stitch-draft.js');
    assert.match(draft, /function clonePresetForStructuralMutation\(payload\)/);
    assert.match(draft, /const next = clonePresetForStructuralMutation\(payload\);/);
    assert.equal(/const next = deepClone\(payload\)/.test(draft), false, 'draft mutations use copy-on-write shells');
    const reorder = read('src/stitch-reorder.js');
    assert.equal(/deepClone\(payload\)/.test(reorder), false, 'reorder helpers do not deep-clone the whole payload');
    const stitch = read('src/panel-stitch.js');
    assert.match(stitch, /const refreshOpenPortalMenus = \(\) =>/);
    assert.match(stitch, /refreshOpenPortalMenus\(\);/);
    assert.match(stitch, /REPEATED_UNBOUNDED_QUANTIFIER_RE/);
    assert.match(stitch, /BACKREFERENCE_RE/);
    assert.match(stitch, /const deadline = Date\.now\(\) \+ 32;/);
});

test('audit P1-9/P1-10/P0-1: theme scopes, bump script and AI display guards documented in source', () => {
    const settings = read('src/panel-settings.js');
    assert.match(settings, /<select class="wbo-select" data-setting-select="enhancedScriptMode">/);
    const css = read('styles/90-stitch-dedup.css');
    assert.match(css, /\.wbo-acc-fav-popover\.wbo-stitch-fav-picker \.wbo-stitch-fav-picker-groups \.wbo-stitch-status-pill\.is-active/);
    assert.doesNotMatch(css, /\.wbo-acc-fav-popover \.wbo-stitch-fav-picker/);
    const window = read('src/panel-window.js');
    assert.match(window, /if \(el\.matches\('\.wbo-mp-popover, \.wbo-qhub-popover'\)\) return;/);
    const bump = read('bump.mjs');
    for (const file of ['manifest.json', 'src/style-manifest.js', 'src/native-filter.js', 'style.css']) {
        assert.ok(bump.includes(`'${file}'`), `bump script must cover ${file}`);
    }
    assert.match(bump, /process\.argv\[2\]/);
    assert.match(bump, /Usage: node bump\.mjs/);
});

test('audit P1-11: semantic theme tokens drive status/button colors and workbench primary actions stay quiet', () => {
    const base = read('styles/10-base-window.css');
    for (const token of [
        '--wbo-danger-solid', '--wbo-danger-on', '--wbo-warning', '--wbo-success', '--wbo-info',
    ]) {
        assert.ok(base.includes(`${token}:`), `base theme defines ${token}`);
    }
    assert.match(base, /\.wbo-mp-pin-btn\.is-pinned\s*\{[^}]*color:\s*var\(--wbo-warning\)/);

    const dangerButton = read('styles/40-organize-ai.css');
    assert.match(dangerButton, /\.wbo-btn\.wbo-btn-danger\s*\{[^}]*background:\s*var\(--wbo-danger-solid\)/);
    assert.match(dangerButton, /\.wbo-btn\.wbo-btn-danger\s*\{[^}]*color:\s*var\(--wbo-danger-on\)/);
    assert.match(dangerButton, /\.wbo-sens-banner\.is-danger\s*\{[^}]*color-mix\(in srgb, var\(--wbo-danger\)/);

    const status = read('styles/50-entry-browser.css');
    assert.match(status, /\.wbo-ai-status\.is-error\s*\{[^}]*var\(--wbo-danger\)/);
    assert.match(status, /\.wbo-ai-status\.is-success\s*\{[^}]*var\(--wbo-success\)/);
    const editor = read('styles/70-accordion-editor.css');
    assert.match(editor, /\.wbo-acc-del-entry-btn:hover,[\s\S]*?color:\s*var\(--wbo-danger\)/);
    assert.match(editor, /\.wbo-acc-dirty-dot\s*\{[^}]*color:\s*var\(--wbo-warning\)/);

    const workbench = read('styles/90-stitch-dedup.css');
    assert.doesNotMatch(workbench, /\.wbo-stitch-chip-btn\.is-active,\s*\.wbo-stitch-chip-btn\.is-primary/);
    assert.match(workbench, /\.wbo-stitch-chip-btn\.is-primary\s*\{[^}]*color-mix\(in srgb, var\(--wbo-st-active\) 14%, var\(--wbo-st-card-on\)\)/);
    assert.match(workbench, /\.wbo-stitch-chip-btn\.is-active\s*\{[^}]*background:\s*var\(--wbo-st-active\)/);
    const dedup = read('src/panel-dedup.js');
    assert.match(dedup, /class="wbo-stitch-chip-btn\$\{allSuggestedSelected \? ' is-active' : ''\}"/);
});
