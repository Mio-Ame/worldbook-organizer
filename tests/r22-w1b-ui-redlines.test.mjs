import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installMockNativeFilterDom as installMockDom } from './core-prelude.mjs';
import {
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

test('R22-9 + R22-35 + R22-15 + R22-25: static CSS redlines and tightened 31/29 :has( ratchet', () => {
    assert.equal(MAX_NON_PROTECTED_HAS_RAW, 31);
    assert.equal(MAX_NON_PROTECTED_HAS_STRIPPED, 29);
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
    assert.ok(audit.nonProtectedHasRawCount <= 31);
    assert.ok(audit.nonProtectedHasStrippedCount <= 29);
    assert.ok(audit.nonProtectedImportantCount <= 5505);
});
