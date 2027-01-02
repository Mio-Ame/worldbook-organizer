import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
    SELECTABLE_ROW_SELECTOR,
    syncSelectableRowStates,
} from '../src/panel-window.js';
import {
    MAX_NON_PROTECTED_HAS_RAW,
    MAX_NON_PROTECTED_HAS_STRIPPED,
    MAX_NON_PROTECTED_IMPORTANT,
    auditWboRedlines,
} from '../scripts/audit-wbo-redlines.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...cls) => cls.forEach((c) => set.add(c)),
        remove: (...cls) => cls.forEach((c) => set.delete(c)),
        contains: (c) => set.has(c),
        toggle: (c, force) => {
            if (force === undefined) {
                if (set.has(c)) { set.delete(c); return false; }
                set.add(c); return true;
            }
            if (force) set.add(c);
            else set.delete(c);
            return Boolean(force);
        },
    };
}

function makeFakeRow({ type = 'checkbox', checked = false, disabled = false, name = '' } = {}) {
    const input = { type, checked, disabled, name };
    const row = {
        classList: makeClassList(),
        querySelector: (sel) => (sel.includes('input') ? input : null),
    };
    return { row, input };
}

test('R21-8: syncSelectableRowStates syncs initial, toggle, disabled, select-all, and radio mutual exclusion', () => {
    assert.match(SELECTABLE_ROW_SELECTOR, /\.wbo-scope-card/);
    assert.match(SELECTABLE_ROW_SELECTOR, /\.wbo-ai-pick-row/);
    assert.match(SELECTABLE_ROW_SELECTOR, /\.wbo-stitch-rename-mode/);
    assert.match(SELECTABLE_ROW_SELECTOR, /\.wbo-batch-export-option/);
    assert.match(SELECTABLE_ROW_SELECTOR, /\.wbo-del-group-books-opt/);

    const r1 = makeFakeRow({ type: 'radio', checked: true, name: 'scope' });
    const r2 = makeFakeRow({ type: 'radio', checked: false, name: 'scope' });
    const c1 = makeFakeRow({ type: 'checkbox', checked: false, disabled: false });
    const c2 = makeFakeRow({ type: 'checkbox', checked: true, disabled: true });
    const fakeRoot = {
        querySelectorAll: () => [r1.row, r2.row, c1.row, c2.row],
    };

    // Initial render
    syncSelectableRowStates(fakeRoot);
    assert.equal(r1.row.classList.contains('is-selected'), true);
    assert.equal(r2.row.classList.contains('is-selected'), false);
    assert.equal(c1.row.classList.contains('is-selected'), false);
    assert.equal(c1.row.classList.contains('is-disabled'), false);
    assert.equal(c2.row.classList.contains('is-selected'), true);
    assert.equal(c2.row.classList.contains('is-disabled'), true);

    // Radio mutual exclusion + checkbox select-all
    r1.input.checked = false;
    r2.input.checked = true;
    c1.input.checked = true;
    c2.input.disabled = false;
    syncSelectableRowStates(fakeRoot);
    assert.equal(r1.row.classList.contains('is-selected'), false);
    assert.equal(r2.row.classList.contains('is-selected'), true);
    assert.equal(c1.row.classList.contains('is-selected'), true);
    assert.equal(c2.row.classList.contains('is-disabled'), false);

    // Clear all
    c1.input.checked = false;
    c2.input.checked = false;
    syncSelectableRowStates(fakeRoot);
    assert.equal(c1.row.classList.contains('is-selected'), false);
    assert.equal(c2.row.classList.contains('is-selected'), false);
});

test('R21-8: all 7 migrated :has(input:checked) selectors are replaced with .is-selected across CSS', () => {
    const css40 = read('styles/40-organize-ai.css');
    const css50 = read('styles/50-entry-browser.css');
    const css90 = read('styles/90-stitch-dedup.css');
    const css20 = read('styles/20-manager-lists.css');
    const css95 = read('styles/95-ui-liquid.css');

    assert.doesNotMatch(css40, /\.wbo-scope-card:has\(/);
    assert.match(css40, /\.wbo-scope-card\.is-selected/);

    assert.doesNotMatch(css50, /\.wbo-ai-pick-row:has\(input:checked\)/);
    assert.match(css50, /\.wbo-ai-pick-row\.is-selected/);

    assert.doesNotMatch(css90, /\.wbo-stitch-rename-mode:has\(/);
    assert.match(css90, /\.wbo-stitch-rename-mode\.is-selected/);

    assert.doesNotMatch(css20, /\.wbo-batch-export-option:has\(/);
    assert.doesNotMatch(css20, /\.wbo-del-group-books-opt:has\(/);
    assert.match(css20, /\.wbo-batch-export-option\.is-selected/);
    assert.match(css20, /\.wbo-del-group-books-opt\.is-selected/);

    assert.doesNotMatch(css95, /\.wbo-batch-export-option:has\(/);
    assert.doesNotMatch(css95, /\.wbo-del-group-books-opt:has\(/);
    assert.match(css95, /\.wbo-batch-export-option\.is-selected/);
    assert.match(css95, /\.wbo-del-group-books-opt\.is-selected/);
});

test('R21-28: zero --weg-liq-* residue in src/ or styles/ and pure-forward --wbo-st-fg* cleaned', () => {
    for (const rel of ['src/liquid-palettes.js', 'src/entry-groups/panel-theme.js', 'src/panel-window.js']) {
        assert.doesNotMatch(read(rel), /--weg-liq-/, `${rel} must not contain --weg-liq-*`);
    }
    const css90 = read('styles/90-stitch-dedup.css');
    assert.doesNotMatch(css90, /--wbo-st-fg\s*:/);
    assert.doesNotMatch(css90, /--wbo-st-fg-muted\s*:/);
    assert.doesNotMatch(css90, /var\(--wbo-st-fg(?:-muted)?\b/);
});

test('R21-24: all 6 .wbo-tool-switch consumers & CSS share unified accessible track, disabled/focus states, and mobile touch target', () => {
    const manager = read('src/panel-manager.js');
    const tok = read('src/panel-token-inspector.js');
    const acc = read('src/entry-accordion.js');
    const baseCss = read('styles/10-base-window.css');
    const respCss = read('styles/60-responsive-media.css');

    assert.match(manager, /<span class="wbo-switch-track" aria-hidden="true"><\/span>/);
    assert.equal((tok.match(/<span class="wbo-switch-track" aria-hidden="true"><\/span>/g) || []).length, 3);
    assert.equal((acc.match(/<span class="wbo-switch-track" aria-hidden="true"><\/span>/g) || []).length, 2);

    assert.match(baseCss, /\.wbo-tool-switch input:disabled \+ \.wbo-switch-track\s*\{[^}]*opacity:\s*0\.45/);
    assert.match(baseCss, /\.wbo-tool-switch input:focus-visible \+ \.wbo-switch-track\s*\{[^}]*outline:/);
    assert.match(baseCss, /\.wbo-tool-switch > \.wbo-switch-track\s*\{[^}]*box-shadow:\s*none/);
    assert.match(respCss, /\.wbo-tool-switch\s*\{[^}]*min-height:\s*32px/);
});

const HISTORICAL_CEILING_IMPORTANT = 5505;
const HISTORICAL_CEILING_HAS_RAW = 31;
const HISTORICAL_CEILING_HAS_STRIPPED = 29;

function makeRatchetProbeRepo(extraCss = '') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-w3b-ratchet-'));
    fs.mkdirSync(path.join(dir, 'styles'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{"name":"wbo"}\n');
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"wbo"}\n');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# AGENTS\n');
    fs.writeFileSync(path.join(dir, 'docs/用户需求-冻结-v1.md'), '# Frozen\n');
    fs.writeFileSync(path.join(dir, 'styles/30-dropdown-select2.css'), '/* protected */\n');
    fs.writeFileSync(path.join(dir, 'styles/31-editor-dropdown.css'), '/* protected */\n');
    fs.writeFileSync(path.join(dir, 'styles/95-ui-liquid.css'), `
:root { --wbo-liquid-sticky-base: #262626; }
.wbo-modal.wbo-ui-liquid :is(.wbo-group-header, .wbo-stitch-group-head-bar, .wbo-es-book-head) {
    --wbo-liquid-sticky-wash: color-mix(in srgb, var(--wbo-liquid-accent) 10%, var(--wbo-liquid-sticky-base));
    background: linear-gradient(var(--wbo-liquid-sticky-wash), var(--wbo-liquid-sticky-wash)) var(--wbo-liquid-neutral) !important;
}
@supports (-webkit-touch-callout: none) {
    .wbo-modal.wbo-ui-liquid { backdrop-filter: none !important; }
}
`);
    fs.writeFileSync(path.join(dir, 'styles/96-entry-groups-liquid.css'), `
.weg-modal.weg-ui-liquid .weg-group-header {
    --wbo-liquid-sticky-wash: color-mix(in srgb, var(--wbo-liquid-accent) 10%, var(--wbo-liquid-sticky-base));
    background: linear-gradient(var(--wbo-liquid-sticky-wash), var(--wbo-liquid-sticky-wash)) var(--wbo-liquid-neutral) !important;
}
@supports (-webkit-touch-callout: none) {
    .weg-modal.weg-ui-liquid { backdrop-filter: none !important; }
}
`);
    if (extraCss) fs.writeFileSync(path.join(dir, 'styles/10-probe.css'), extraCss);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'WBO Test'], { cwd: dir });
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
    return dir;
}

test('W3b-D ratchet stays monotonically non-increasing from 5505/31/29 and enforces N / N+1 boundary', (t) => {
    assert.ok(Number.isInteger(MAX_NON_PROTECTED_IMPORTANT) && MAX_NON_PROTECTED_IMPORTANT > 0 && MAX_NON_PROTECTED_IMPORTANT <= HISTORICAL_CEILING_IMPORTANT);
    assert.ok(Number.isInteger(MAX_NON_PROTECTED_HAS_RAW) && MAX_NON_PROTECTED_HAS_RAW >= 0 && MAX_NON_PROTECTED_HAS_RAW <= HISTORICAL_CEILING_HAS_RAW);
    assert.ok(Number.isInteger(MAX_NON_PROTECTED_HAS_STRIPPED) && MAX_NON_PROTECTED_HAS_STRIPPED >= 0 && MAX_NON_PROTECTED_HAS_STRIPPED <= HISTORICAL_CEILING_HAS_STRIPPED);
    assert.ok(MAX_NON_PROTECTED_HAS_STRIPPED <= MAX_NON_PROTECTED_HAS_RAW);

    const res = auditWboRedlines({ rootDir: REPO_ROOT, baseRef: 'ccad5a3' });
    assert.deepEqual(res.errors, []);
    assert.ok(res.nonProtectedImportantCount <= MAX_NON_PROTECTED_IMPORTANT);
    assert.ok(res.nonProtectedHasRawCount <= MAX_NON_PROTECTED_HAS_RAW);
    assert.ok(res.nonProtectedHasStrippedCount <= MAX_NON_PROTECTED_HAS_STRIPPED);

    const dirBase = makeRatchetProbeRepo();
    t.after(() => fs.rmSync(dirBase, { recursive: true, force: true }));
    const baseImp = auditWboRedlines({ rootDir: dirBase, baseRef: 'HEAD' }).nonProtectedImportantCount;

    const impAtN = Array.from({ length: Math.max(0, MAX_NON_PROTECTED_IMPORTANT - baseImp) }, (_, i) => `.i${i}{color:red!important;}`).join('\n');
    const dirImpOk = makeRatchetProbeRepo(impAtN);
    t.after(() => fs.rmSync(dirImpOk, { recursive: true, force: true }));
    assert.equal(auditWboRedlines({ rootDir: dirImpOk, baseRef: 'HEAD' }).ok, true);

    const dirImpFail = makeRatchetProbeRepo(`${impAtN}\n.iOver{color:red!important;}`);
    t.after(() => fs.rmSync(dirImpFail, { recursive: true, force: true }));
    const impFail = auditWboRedlines({ rootDir: dirImpFail, baseRef: 'HEAD' });
    assert.equal(impFail.ok, false);
    assert.ok(impFail.errors.some((e) => e.includes('[important-ratchet]')));

    const rawAtN = Array.from({ length: MAX_NON_PROTECTED_HAS_RAW }, (_, i) => `/* .r${i}:has(.x) */`).join('\n');
    const dirRawOk = makeRatchetProbeRepo(rawAtN);
    t.after(() => fs.rmSync(dirRawOk, { recursive: true, force: true }));
    assert.equal(auditWboRedlines({ rootDir: dirRawOk, baseRef: 'HEAD' }).ok, true);

    const dirRawFail = makeRatchetProbeRepo(`${rawAtN}\n/* .rOver:has(.x) */`);
    t.after(() => fs.rmSync(dirRawFail, { recursive: true, force: true }));
    const rawFail = auditWboRedlines({ rootDir: dirRawFail, baseRef: 'HEAD' });
    assert.equal(rawFail.ok, false);
    assert.ok(rawFail.errors.some((e) => e.includes('[has-ratchet-raw]')));

    const strippedAtN = Array.from({ length: MAX_NON_PROTECTED_HAS_STRIPPED }, (_, i) => `.s${i}:has(.x){display:block;}`).join('\n');
    const dirStrippedOk = makeRatchetProbeRepo(strippedAtN);
    t.after(() => fs.rmSync(dirStrippedOk, { recursive: true, force: true }));
    assert.equal(auditWboRedlines({ rootDir: dirStrippedOk, baseRef: 'HEAD' }).ok, true);

    const dirStrippedFail = makeRatchetProbeRepo(`${strippedAtN}\n.sOver:has(.x){display:block;}`);
    t.after(() => fs.rmSync(dirStrippedFail, { recursive: true, force: true }));
    const strippedFail = auditWboRedlines({ rootDir: dirStrippedFail, baseRef: 'HEAD' });
    assert.equal(strippedFail.ok, false);
    assert.ok(strippedFail.errors.some((e) => e.includes('[has-ratchet-stripped]')));
});
