import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

import {
    READONLY_FILES,
    PROTECTED_CSS_FILES,
    VERIFIED_LIQUID_STICKY_HEADERS,
    MAX_NON_PROTECTED_IMPORTANT,
    MAX_NON_PROTECTED_HAS_RAW,
    MAX_NON_PROTECTED_HAS_STRIPPED,
    countCssHasOccurrences,
    verifyLiquidStickyHeaderOpacity,
    auditWboRedlines,
} from '../scripts/audit-wbo-redlines.mjs';

const REPO_ROOT = process.cwd();

function makeMinimalValidRepo({
    extraCss = '',
    protectedCss30 = '',
    initGit = true,
} = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-w1a0-redline-'));
    fs.mkdirSync(path.join(dir, 'styles'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });

    fs.writeFileSync(path.join(dir, 'manifest.json'), '{"name":"wbo"}\n');
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"wbo"}\n');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# AGENTS\n');
    fs.writeFileSync(path.join(dir, 'docs/用户需求-冻结-v1.md'), '# Frozen\n');
    fs.writeFileSync(path.join(dir, 'styles/30-dropdown-select2.css'), protectedCss30);
    fs.writeFileSync(path.join(dir, 'styles/31-editor-dropdown.css'), '/* protected */\n');
    fs.writeFileSync(
        path.join(dir, 'styles/95-ui-liquid.css'),
        `
:root { --wbo-liquid-sticky-base: #262626; }
.wbo-modal.wbo-ui-liquid :is(.wbo-group-header, .wbo-stitch-group-head-bar, .wbo-es-book-head) {
    --wbo-liquid-sticky-wash: color-mix(in srgb, var(--wbo-liquid-accent) 10%, var(--wbo-liquid-sticky-base));
    background: linear-gradient(var(--wbo-liquid-sticky-wash), var(--wbo-liquid-sticky-wash)) var(--wbo-liquid-neutral) !important;
}
@supports (-webkit-touch-callout: none) {
    .wbo-modal.wbo-ui-liquid { backdrop-filter: none !important; }
}
`,
    );
    fs.writeFileSync(
        path.join(dir, 'styles/96-entry-groups-liquid.css'),
        `
.weg-modal.weg-ui-liquid .weg-group-header {
    --wbo-liquid-sticky-wash: color-mix(in srgb, var(--wbo-liquid-accent) 10%, var(--wbo-liquid-sticky-base));
    background: linear-gradient(var(--wbo-liquid-sticky-wash), var(--wbo-liquid-sticky-wash)) var(--wbo-liquid-neutral) !important;
}
@supports (-webkit-touch-callout: none) {
    .weg-modal.weg-ui-liquid { backdrop-filter: none !important; }
}
`,
    );
    if (extraCss) {
        fs.writeFileSync(path.join(dir, 'styles/10-test-fixture.css'), extraCss);
    }

    if (initGit) {
        execFileSync('git', ['init', '-q'], { cwd: dir });
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
        execFileSync('git', ['config', 'user.name', 'WBO Test'], { cwd: dir });
        execFileSync('git', ['add', '.'], { cwd: dir });
        execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
    }
    return dir;
}

test('W1a-0: repository baseline passes upgraded redline audit with tightened ceilings', () => {
    assert.equal(MAX_NON_PROTECTED_IMPORTANT, 5505);
    assert.equal(MAX_NON_PROTECTED_HAS_RAW, 31);
    assert.equal(MAX_NON_PROTECTED_HAS_STRIPPED, 29);

    const res = auditWboRedlines({ rootDir: REPO_ROOT, baseRef: 'HEAD' });
    assert.equal(res.ok, true, `Expected PASS, got errors:\n${res.errors.join('\n')}`);
    assert.ok(res.nonProtectedImportantCount <= 5505);
    assert.ok(res.nonProtectedHasRawCount <= 31);
    assert.ok(res.nonProtectedHasStrippedCount <= 29);
    assert.ok(res.protectedHasRawCount >= 1, 'protected CSS :has( count should be tracked separately');
    assert.ok(res.checks.includes('has-dual-count-ratchet'));
});

test('W1a-0: READONLY_FILES enforces all 6 protected files and detects modifications', (t) => {
    assert.deepEqual([...READONLY_FILES], [
        'manifest.json',
        'package.json',
        'AGENTS.md',
        'styles/30-dropdown-select2.css',
        'styles/31-editor-dropdown.css',
        'docs/用户需求-冻结-v1.md',
    ]);
    assert.deepEqual([...PROTECTED_CSS_FILES], [
        'styles/30-dropdown-select2.css',
        'styles/31-editor-dropdown.css',
    ]);

    const dir = makeMinimalValidRepo();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    assert.equal(auditWboRedlines({ rootDir: dir, baseRef: 'HEAD' }).ok, true);

    // Modify newly added protected files: manifest.json, package.json, docs/用户需求-冻结-v1.md
    fs.appendFileSync(path.join(dir, 'manifest.json'), ' ');
    fs.appendFileSync(path.join(dir, 'package.json'), ' ');
    fs.appendFileSync(path.join(dir, 'docs/用户需求-冻结-v1.md'), '\n# touched\n');

    const res = auditWboRedlines({ rootDir: dir, baseRef: 'HEAD' });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('[readonly-modified]') && e.includes('manifest.json')));
    assert.ok(res.errors.some((e) => e.includes('[readonly-modified]') && e.includes('package.json')));
    assert.ok(res.errors.some((e) => e.includes('[readonly-modified]') && e.includes('docs/用户需求-冻结-v1.md')));
});

test('W1a-0: baseRef missing, unresolvable, or non-git directory fails closed', (t) => {
    const emptyBase = auditWboRedlines({ rootDir: REPO_ROOT, baseRef: '' });
    assert.equal(emptyBase.ok, false);
    assert.ok(emptyBase.errors.some((e) => e.includes('[readonly-base-missing]')));

    const nullBase = auditWboRedlines({ rootDir: REPO_ROOT, baseRef: null });
    assert.equal(nullBase.ok, false);
    assert.ok(nullBase.errors.some((e) => e.includes('[readonly-base-missing]')));

    const badRef = auditWboRedlines({ rootDir: REPO_ROOT, baseRef: 'refs/heads/nonexistent-w1a0-ref' });
    assert.equal(badRef.ok, false);
    assert.ok(badRef.errors.some((e) => e.includes('[readonly-base-unresolvable]')));

    const nonGitDir = makeMinimalValidRepo({ initGit: false });
    t.after(() => fs.rmSync(nonGitDir, { recursive: true, force: true }));
    const nonGitRes = auditWboRedlines({ rootDir: nonGitDir, baseRef: 'HEAD' });
    assert.equal(nonGitRes.ok, false);
    assert.ok(nonGitRes.errors.some((e) => e.includes('[readonly-base-unresolvable]')));

    // CLI fail-closed check when WBO_REDLINE_BASE is empty or invalid
    const cliEmpty = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/audit-wbo-redlines.mjs')], {
        cwd: REPO_ROOT,
        env: { ...process.env, WBO_REDLINE_BASE: '' },
        encoding: 'utf8',
    });
    assert.notEqual(cliEmpty.status, 0);
    assert.match(cliEmpty.stderr, /readonly-base-missing/);

    const cliBad = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/audit-wbo-redlines.mjs')], {
        cwd: REPO_ROOT,
        env: { ...process.env, WBO_REDLINE_BASE: 'nonexistent-w1a0-sha' },
        encoding: 'utf8',
    });
    assert.notEqual(cliBad.status, 0);
    assert.match(cliBad.stderr, /readonly-base-unresolvable/);
});

test('W1a-0: !important ratchet blocks >5505 in non-protected CSS while excluding protected CSS', (t) => {
    const overLimitCss = Array.from({ length: 5506 }, (_, i) => `.x${i}{color:red!important;}`).join('\n');
    const dirOver = makeMinimalValidRepo({ extraCss: overLimitCss });
    t.after(() => fs.rmSync(dirOver, { recursive: true, force: true }));
    const resOver = auditWboRedlines({ rootDir: dirOver, baseRef: 'HEAD' });
    assert.equal(resOver.ok, false);
    assert.ok(resOver.errors.some((e) => e.includes('[important-ratchet]') && e.includes('5505')));

    // Protected CSS !important does not count toward non-protected budget
    const protManyImp = Array.from({ length: 6000 }, (_, i) => `.p${i}{color:red!important;}`).join('\n');
    const dirProt = makeMinimalValidRepo({ protectedCss30: protManyImp });
    t.after(() => fs.rmSync(dirProt, { recursive: true, force: true }));
    const resProt = auditWboRedlines({ rootDir: dirProt, baseRef: 'HEAD' });
    assert.equal(resProt.ok, true, `Protected CSS !important should be excluded:\n${resProt.errors.join('\n')}`);
});

test('W1a-0: :has( dual-count ratchet enforces raw <= 31 and stripped <= 29 while excluding protected CSS', (t) => {
    assert.deepEqual(
        countCssHasOccurrences('/* .a:has(.b) */ .c:has(.d) { color: red; }'),
        { raw: 2, stripped: 1 },
    );

    // 32 commented :has( -> raw=32 (>31), stripped=0 (<=29) -> must fail raw gate
    const rawOnlyOver = Array.from({ length: 32 }, (_, i) => `/* .c${i}:has(.x) */`).join('\n');
    const dirRaw = makeMinimalValidRepo({ extraCss: rawOnlyOver });
    t.after(() => fs.rmSync(dirRaw, { recursive: true, force: true }));
    const resRaw = auditWboRedlines({ rootDir: dirRaw, baseRef: 'HEAD' });
    assert.equal(resRaw.ok, false);
    assert.ok(resRaw.errors.some((e) => e.includes('[has-ratchet-raw]')));
    assert.ok(!resRaw.errors.some((e) => e.includes('[has-ratchet-stripped]')));

    // 30 active :has( -> raw=30 (<=31), stripped=30 (>29) -> must fail stripped gate
    const strippedOver = Array.from({ length: 30 }, (_, i) => `.a${i}:has(.b) { display: block; }`).join('\n');
    const dirStripped = makeMinimalValidRepo({ extraCss: strippedOver });
    t.after(() => fs.rmSync(dirStripped, { recursive: true, force: true }));
    const resStripped = auditWboRedlines({ rootDir: dirStripped, baseRef: 'HEAD' });
    assert.equal(resStripped.ok, false);
    assert.ok(!resStripped.errors.some((e) => e.includes('[has-ratchet-raw]')));
    assert.ok(resStripped.errors.some((e) => e.includes('[has-ratchet-stripped]')));

    // Protected CSS :has( is excluded from non-protected budget
    const protManyHas = Array.from({ length: 50 }, (_, i) => `.p${i}:has(.x) { display: block; }`).join('\n');
    const dirProt = makeMinimalValidRepo({ protectedCss30: protManyHas });
    t.after(() => fs.rmSync(dirProt, { recursive: true, force: true }));
    const resProt = auditWboRedlines({ rootDir: dirProt, baseRef: 'HEAD' });
    assert.equal(resProt.ok, true, `Protected CSS :has( should be excluded:\n${resProt.errors.join('\n')}`);
    assert.equal(resProt.nonProtectedHasRawCount, 0);
    assert.equal(resProt.nonProtectedHasStrippedCount, 0);
    assert.equal(resProt.protectedHasRawCount, 50);
    assert.equal(resProt.protectedHasStrippedCount, 50);
});

test('W1a-0: verified liquid sticky headers explicitly list all 4 selectors and validate opacity', () => {
    assert.deepEqual(
        VERIFIED_LIQUID_STICKY_HEADERS.map((h) => `${h.file}:${h.selector}`),
        [
            'styles/95-ui-liquid.css:.wbo-group-header',
            'styles/95-ui-liquid.css:.wbo-stitch-group-head-bar',
            'styles/95-ui-liquid.css:.wbo-es-book-head',
            'styles/96-entry-groups-liquid.css:.weg-group-header',
        ],
    );

    const uiOk = fs.readFileSync(path.join(REPO_ROOT, 'styles/95-ui-liquid.css'), 'utf8');
    const egOk = fs.readFileSync(path.join(REPO_ROOT, 'styles/96-entry-groups-liquid.css'), 'utf8');
    assert.deepEqual(verifyLiquidStickyHeaderOpacity({ uiLiquidCss: uiOk, egLiquidCss: egOk }), []);

    // Missing one of the 3 UI sticky selectors from the opaque rule
    const uiMissingOne = uiOk.replace(
        '.wbo-modal.wbo-ui-liquid :is(.wbo-group-header, .wbo-stitch-group-head-bar, .wbo-es-book-head)',
        '.wbo-modal.wbo-ui-liquid :is(.wbo-group-header, .wbo-stitch-group-head-bar)',
    );
    const missingErrs = verifyLiquidStickyHeaderOpacity({ uiLiquidCss: uiMissingOne, egLiquidCss: egOk });
    assert.ok(missingErrs.some((e) => e.includes('.wbo-es-book-head')));

    // Transparent background on .weg-group-header
    const egTransparent = egOk.replace(
        'background: linear-gradient(var(--wbo-liquid-sticky-wash), var(--wbo-liquid-sticky-wash)) var(--wbo-liquid-neutral) !important;',
        'background: transparent !important;',
    );
    const transparentErrs = verifyLiquidStickyHeaderOpacity({ uiLiquidCss: uiOk, egLiquidCss: egTransparent });
    assert.ok(transparentErrs.some((e) => e.includes('.weg-group-header')));
});
