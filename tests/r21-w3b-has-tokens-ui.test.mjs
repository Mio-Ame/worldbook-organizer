import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

test('W3b-D ratchet tightened to raw<=31 / stripped<=29 and redline audit passes', () => {
    assert.equal(MAX_NON_PROTECTED_HAS_RAW, 31);
    assert.equal(MAX_NON_PROTECTED_HAS_STRIPPED, 29);
    assert.equal(MAX_NON_PROTECTED_IMPORTANT, 5505);
    const res = auditWboRedlines({ rootDir: REPO_ROOT, baseRef: 'ccad5a3' });
    assert.deepEqual(res.errors, []);
    assert.ok(res.nonProtectedHasRawCount <= 31);
    assert.ok(res.nonProtectedHasStrippedCount <= 29);
});
