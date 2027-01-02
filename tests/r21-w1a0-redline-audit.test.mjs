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

// Fixed historical ratchet starting ceilings (ratchet is strictly non-increasing: <= historical baseline)
const HISTORICAL_CEILING_IMPORTANT = 5505;
const HISTORICAL_CEILING_HAS_RAW = 31;
const HISTORICAL_CEILING_HAS_STRIPPED = 29;

test('W1a-0: repository baseline passes upgraded redline audit with monotonic non-increasing ratchet ceilings', () => {
    assert.ok(
        Number.isInteger(MAX_NON_PROTECTED_IMPORTANT)
        && MAX_NON_PROTECTED_IMPORTANT > 0
        && MAX_NON_PROTECTED_IMPORTANT <= HISTORICAL_CEILING_IMPORTANT,
        `MAX_NON_PROTECTED_IMPORTANT (${MAX_NON_PROTECTED_IMPORTANT}) must be <= ${HISTORICAL_CEILING_IMPORTANT}`,
    );
    assert.ok(
        Number.isInteger(MAX_NON_PROTECTED_HAS_RAW)
        && MAX_NON_PROTECTED_HAS_RAW >= 0
        && MAX_NON_PROTECTED_HAS_RAW <= HISTORICAL_CEILING_HAS_RAW,
        `MAX_NON_PROTECTED_HAS_RAW (${MAX_NON_PROTECTED_HAS_RAW}) must be <= ${HISTORICAL_CEILING_HAS_RAW}`,
    );
    assert.ok(
        Number.isInteger(MAX_NON_PROTECTED_HAS_STRIPPED)
        && MAX_NON_PROTECTED_HAS_STRIPPED >= 0
        && MAX_NON_PROTECTED_HAS_STRIPPED <= HISTORICAL_CEILING_HAS_STRIPPED,
        `MAX_NON_PROTECTED_HAS_STRIPPED (${MAX_NON_PROTECTED_HAS_STRIPPED}) must be <= ${HISTORICAL_CEILING_HAS_STRIPPED}`,
    );
    assert.ok(MAX_NON_PROTECTED_HAS_STRIPPED <= MAX_NON_PROTECTED_HAS_RAW);

    const res = auditWboRedlines({ rootDir: REPO_ROOT, baseRef: 'HEAD' });
    assert.equal(res.ok, true, `Expected PASS, got errors:\n${res.errors.join('\n')}`);
    assert.ok(res.nonProtectedImportantCount <= MAX_NON_PROTECTED_IMPORTANT);
    assert.ok(res.nonProtectedHasRawCount <= MAX_NON_PROTECTED_HAS_RAW);
    assert.ok(res.nonProtectedHasStrippedCount <= MAX_NON_PROTECTED_HAS_STRIPPED);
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

test('W1a-0: !important ratchet passes at N and blocks N+1 in non-protected CSS while excluding protected CSS', (t) => {
    const dirBase = makeMinimalValidRepo();
    t.after(() => fs.rmSync(dirBase, { recursive: true, force: true }));
    const baseImp = auditWboRedlines({ rootDir: dirBase, baseRef: 'HEAD' }).nonProtectedImportantCount;

    // Exact ceiling N -> must PASS
    const atLimitCount = Math.max(0, MAX_NON_PROTECTED_IMPORTANT - baseImp);
    const atLimitCss = Array.from({ length: atLimitCount }, (_, i) => `.ok${i}{color:red!important;}`).join('\n');
    const dirAtLimit = makeMinimalValidRepo({ extraCss: atLimitCss });
    t.after(() => fs.rmSync(dirAtLimit, { recursive: true, force: true }));
    const resAtLimit = auditWboRedlines({ rootDir: dirAtLimit, baseRef: 'HEAD' });
    assert.equal(resAtLimit.nonProtectedImportantCount, MAX_NON_PROTECTED_IMPORTANT);
    assert.equal(resAtLimit.ok, true, `Exact ceiling N=${MAX_NON_PROTECTED_IMPORTANT} must PASS:\n${resAtLimit.errors.join('\n')}`);

    // Ceiling + 1 (N+1) -> must FAIL
    const overLimitCss = Array.from({ length: atLimitCount + 1 }, (_, i) => `.x${i}{color:red!important;}`).join('\n');
    const dirOver = makeMinimalValidRepo({ extraCss: overLimitCss });
    t.after(() => fs.rmSync(dirOver, { recursive: true, force: true }));
    const resOver = auditWboRedlines({ rootDir: dirOver, baseRef: 'HEAD' });
    assert.equal(resOver.nonProtectedImportantCount, MAX_NON_PROTECTED_IMPORTANT + 1);
    assert.equal(resOver.ok, false);
    assert.ok(resOver.errors.some((e) => e.includes('[important-ratchet]') && e.includes(String(MAX_NON_PROTECTED_IMPORTANT))));

    // Protected CSS !important does not count toward non-protected budget
    const protManyImp = Array.from({ length: HISTORICAL_CEILING_IMPORTANT + 500 }, (_, i) => `.p${i}{color:red!important;}`).join('\n');
    const dirProt = makeMinimalValidRepo({ protectedCss30: protManyImp });
    t.after(() => fs.rmSync(dirProt, { recursive: true, force: true }));
    const resProt = auditWboRedlines({ rootDir: dirProt, baseRef: 'HEAD' });
    assert.equal(resProt.ok, true, `Protected CSS !important should be excluded:\n${resProt.errors.join('\n')}`);
});

test('W1a-0: :has( dual-count ratchet passes at N and blocks N+1 for raw/stripped while excluding protected CSS', (t) => {
    assert.deepEqual(
        countCssHasOccurrences('/* .a:has(.b) */ .c:has(.d) { color: red; }'),
        { raw: 2, stripped: 1 },
    );

    // Raw exact ceiling N -> must PASS
    const rawAtLimit = Array.from({ length: MAX_NON_PROTECTED_HAS_RAW }, (_, i) => `/* .cok${i}:has(.x) */`).join('\n');
    const dirRawOk = makeMinimalValidRepo({ extraCss: rawAtLimit });
    t.after(() => fs.rmSync(dirRawOk, { recursive: true, force: true }));
    const resRawOk = auditWboRedlines({ rootDir: dirRawOk, baseRef: 'HEAD' });
    assert.equal(resRawOk.nonProtectedHasRawCount, MAX_NON_PROTECTED_HAS_RAW);
    assert.equal(resRawOk.ok, true, `Raw exact ceiling N=${MAX_NON_PROTECTED_HAS_RAW} must PASS:\n${resRawOk.errors.join('\n')}`);

    // Raw ceiling + 1 (N+1) -> must fail raw gate only
    const rawOnlyOver = Array.from({ length: MAX_NON_PROTECTED_HAS_RAW + 1 }, (_, i) => `/* .c${i}:has(.x) */`).join('\n');
    const dirRaw = makeMinimalValidRepo({ extraCss: rawOnlyOver });
    t.after(() => fs.rmSync(dirRaw, { recursive: true, force: true }));
    const resRaw = auditWboRedlines({ rootDir: dirRaw, baseRef: 'HEAD' });
    assert.equal(resRaw.nonProtectedHasRawCount, MAX_NON_PROTECTED_HAS_RAW + 1);
    assert.equal(resRaw.ok, false);
    assert.ok(resRaw.errors.some((e) => e.includes('[has-ratchet-raw]')));
    assert.ok(!resRaw.errors.some((e) => e.includes('[has-ratchet-stripped]')));

    // Stripped exact ceiling N -> must PASS
    const strippedAtLimit = Array.from({ length: MAX_NON_PROTECTED_HAS_STRIPPED }, (_, i) => `.ok${i}:has(.b) { display: block; }`).join('\n');
    const dirStrippedOk = makeMinimalValidRepo({ extraCss: strippedAtLimit });
    t.after(() => fs.rmSync(dirStrippedOk, { recursive: true, force: true }));
    const resStrippedOk = auditWboRedlines({ rootDir: dirStrippedOk, baseRef: 'HEAD' });
    assert.equal(resStrippedOk.nonProtectedHasStrippedCount, MAX_NON_PROTECTED_HAS_STRIPPED);
    assert.equal(resStrippedOk.ok, true, `Stripped exact ceiling N=${MAX_NON_PROTECTED_HAS_STRIPPED} must PASS:\n${resStrippedOk.errors.join('\n')}`);

    // Stripped ceiling + 1 (N+1) -> must fail stripped gate
    const strippedOver = Array.from({ length: MAX_NON_PROTECTED_HAS_STRIPPED + 1 }, (_, i) => `.a${i}:has(.b) { display: block; }`).join('\n');
    const dirStripped = makeMinimalValidRepo({ extraCss: strippedOver });
    t.after(() => fs.rmSync(dirStripped, { recursive: true, force: true }));
    const resStripped = auditWboRedlines({ rootDir: dirStripped, baseRef: 'HEAD' });
    assert.equal(resStripped.nonProtectedHasStrippedCount, MAX_NON_PROTECTED_HAS_STRIPPED + 1);
    assert.equal(resStripped.ok, false);
    assert.ok(resStripped.errors.some((e) => e.includes('[has-ratchet-stripped]')));
    if (MAX_NON_PROTECTED_HAS_STRIPPED + 1 <= MAX_NON_PROTECTED_HAS_RAW) {
        assert.ok(!resStripped.errors.some((e) => e.includes('[has-ratchet-raw]')));
    }

    // Protected CSS :has( is excluded from non-protected budget
    const protManyHas = Array.from({ length: HISTORICAL_CEILING_HAS_RAW + 20 }, (_, i) => `.p${i}:has(.x) { display: block; }`).join('\n');
    const dirProt = makeMinimalValidRepo({ protectedCss30: protManyHas });
    t.after(() => fs.rmSync(dirProt, { recursive: true, force: true }));
    const resProt = auditWboRedlines({ rootDir: dirProt, baseRef: 'HEAD' });
    assert.equal(resProt.ok, true, `Protected CSS :has( should be excluded:\n${resProt.errors.join('\n')}`);
    assert.equal(resProt.nonProtectedHasRawCount, 0);
    assert.equal(resProt.nonProtectedHasStrippedCount, 0);
    assert.equal(resProt.protectedHasRawCount, HISTORICAL_CEILING_HAS_RAW + 20);
    assert.equal(resProt.protectedHasStrippedCount, HISTORICAL_CEILING_HAS_RAW + 20);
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
