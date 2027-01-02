import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installMockNativeFilterDom as installMockDom } from './core-prelude.mjs';
import {
    MAX_NON_PROTECTED_IMPORTANT,
    MAX_NON_PROTECTED_HAS_RAW,
    MAX_NON_PROTECTED_HAS_STRIPPED,
    EXTENDED_OPAQUE_STICKY_AND_DIRTY_BARS,
    auditWboRedlines,
} from '../scripts/audit-wbo-redlines.mjs';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/core/settings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('R22-9 (B05): createSubModal auto-syncs .wbo-footer-pair.is-single-action across all consumers including out-of-lock modals', async () => {
    const dom = installMockDom();
    try {
        const { createSubModal, closeSubModal, syncFooterPairSingleAction } = await import('../src/panel-window.js');

        // 1. Out-of-lock consumer shape: panel-import-rules.js:76 (2 visible buttons -> hide 1 -> single action)
        const rulesDlg = createSubModal('自动入组规则', `
            <div class="wbo-modal-footer wbo-footer-pair">
                <button type="button" class="wbo-btn" data-rules-cancel>取消</button>
                <button type="button" class="wbo-btn wbo-btn-primary" data-rules-save>保存规则</button>
            </div>
        `, { small: true, autoHeight: true, stack: true });
        const rulesFooter = rulesDlg.modal.querySelector('.wbo-footer-pair');
        assert.equal(rulesFooter.classList.contains('is-single-action'), false, '2 visible buttons -> not single-action');
        rulesDlg.modal.querySelector('[data-rules-cancel]').hidden = true;
        syncFooterPairSingleAction(rulesDlg.modal);
        assert.equal(rulesFooter.classList.contains('is-single-action'), true, '1 visible button -> is-single-action');

        // 2. Out-of-lock consumer shape: panel-db-cleanup.js:851 (1 visible + 1 hidden on mount)
        const dbDlg = createSubModal('数据库清理', `
            <div class="wbo-modal-footer wbo-footer-pair">
                <button type="button" class="wbo-btn" data-db-undo hidden>撤销</button>
                <button type="button" class="wbo-btn wbo-btn-primary" data-db-run>执行清理</button>
            </div>
        `, { small: true, autoHeight: true, stack: true });
        const dbFooter = dbDlg.modal.querySelector('.wbo-footer-pair');
        assert.equal(dbFooter.classList.contains('is-single-action'), true, '1 visible button on mount -> auto is-single-action');

        // 3. Out-of-lock consumer shape: character-replace-dialog.js:65 (single action -> reveal 2nd -> pair)
        const replaceDlg = createSubModal('角色替换', `
            <div class="wbo-modal-footer wbo-footer-pair">
                <button type="button" class="wbo-btn" data-replace-back hidden>返回</button>
                <button type="button" class="wbo-btn wbo-btn-primary" data-replace-next>下一步</button>
            </div>
        `, { small: true, autoHeight: true, stack: true });
        const replaceFooter = replaceDlg.modal.querySelector('.wbo-footer-pair');
        assert.equal(replaceFooter.classList.contains('is-single-action'), true, 'mounted single action -> is-single-action');
        replaceDlg.modal.querySelector('[data-replace-back]').hidden = false;
        syncFooterPairSingleAction(replaceDlg.modal);
        assert.equal(replaceFooter.classList.contains('is-single-action'), false, '2 visible buttons -> removes is-single-action');

        closeSubModal({ all: true, force: true });
    } finally {
        dom.restore();
    }
});

const HISTORICAL_CEILING_IMPORTANT = 5505;
const HISTORICAL_CEILING_HAS_RAW = 31;
const HISTORICAL_CEILING_HAS_STRIPPED = 29;

function makeRatchetProbeRepo(extraCss = '') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r22-w1b-ratchet-'));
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

test('R22-9 + R22-35 + R22-15 + R22-25: static CSS redlines and monotonic 5505/31/29 ratchet', (t) => {
    assert.ok(Number.isInteger(MAX_NON_PROTECTED_IMPORTANT) && MAX_NON_PROTECTED_IMPORTANT > 0 && MAX_NON_PROTECTED_IMPORTANT <= HISTORICAL_CEILING_IMPORTANT);
    assert.ok(Number.isInteger(MAX_NON_PROTECTED_HAS_RAW) && MAX_NON_PROTECTED_HAS_RAW >= 0 && MAX_NON_PROTECTED_HAS_RAW <= HISTORICAL_CEILING_HAS_RAW);
    assert.ok(Number.isInteger(MAX_NON_PROTECTED_HAS_STRIPPED) && MAX_NON_PROTECTED_HAS_STRIPPED >= 0 && MAX_NON_PROTECTED_HAS_STRIPPED <= HISTORICAL_CEILING_HAS_STRIPPED);
    assert.ok(MAX_NON_PROTECTED_HAS_STRIPPED <= MAX_NON_PROTECTED_HAS_RAW);
    assert.equal(EXTENDED_OPAQUE_STICKY_AND_DIRTY_BARS.length, 7);

    const css10 = read('styles/10-base-window.css');
    const css20 = read('styles/20-manager-lists.css');
    const css60 = read('styles/60-responsive-media.css');
    const css83 = read('styles/83-token-inspector.css');

    // R22-35: .wbo-rescue-seg adaptive single-row equal-width grid
    assert.match(css10, /\.wbo-rescue-seg\s*\{[^}]*grid-auto-flow\s*:\s*column;[^}]*grid-auto-columns\s*:\s*minmax\(0,\s*1fr\);/);
    assert.doesNotMatch(css10, /\.wbo-rescue-seg\s*\{[^}]*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);

    // R22-9: 2 global :has( rules replaced with .is-single-action
    assert.doesNotMatch(css20, /\.wbo-footer-pair:not\(:has\(/);
    assert.doesNotMatch(css60, /\.wbo-footer-pair:not\(:has\(/);
    assert.match(css20, /\.wbo-modal-footer\.wbo-footer-pair\.is-single-action\s*>\s*\.wbo-btn:not\(\[hidden\]\)/);
    assert.match(css60, /\.wbo-modal-footer\.wbo-footer-pair\.is-single-action\s*>\s*\.wbo-btn:not\(\[hidden\]\)/);

    // R22-25: no static will-change on .wbo-seg-indicator
    assert.doesNotMatch(css10, /\.wbo-seg-indicator\s*\{[^}]*will-change\s*:/);

    // R22-32: .wbo-tok-book-head mobile nowrap
    assert.match(css83, /\.wbo-tok-book-head\s*\{[^}]*flex-wrap\s*:\s*nowrap;/);

    // R22-31: default nativeQuickActionsMode === 'split', preserving saved 'merged'/'off'
    assert.equal(DEFAULT_SETTINGS.nativeQuickActionsMode, 'split');
    assert.equal(normalizeSettings({}).nativeQuickActionsMode, 'split');
    assert.equal(normalizeSettings({ nativeQuickActionsMode: 'merged' }).nativeQuickActionsMode, 'merged');
    assert.equal(normalizeSettings({ nativeQuickActionsMode: 'off' }).nativeQuickActionsMode, 'off');

    const audit = auditWboRedlines({ rootDir: ROOT, baseRef: '948afb80f94a7d2b85c898820b46a089d4986735' });
    assert.equal(audit.ok, true, `redline audit failed: ${audit.errors.join('; ')}`);
    assert.ok(audit.nonProtectedHasRawCount <= MAX_NON_PROTECTED_HAS_RAW);
    assert.ok(audit.nonProtectedHasStrippedCount <= MAX_NON_PROTECTED_HAS_STRIPPED);
    assert.ok(audit.nonProtectedImportantCount <= MAX_NON_PROTECTED_IMPORTANT);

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
