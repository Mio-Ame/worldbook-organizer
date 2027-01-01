import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createEntryPreviewController,
    formatBoundedSummary,
    renderEntryPreviewCardHtml,
} from '../src/entry-preview-card.js';
import {
    DB_CLEANUP_PREVIEW_PAGE_SIZE,
    decodeDbPreviewRecordId,
    encodeDbPreviewRecordId,
    renderCleanupPreviewItemsHtml,
    scanDatabaseCleanupEntries,
} from '../src/panel-db-cleanup.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createMockCardDom(recordId) {
    const attrs = new Map([
        ['data-epc-card', recordId],
        ['data-epc-expanded', 'false'],
    ]);
    const toggleBtn = {
        attrs: new Map([['data-epc-toggle', recordId], ['aria-expanded', 'false']]),
        textContent: '查看全文',
        getAttribute(k) { return this.attrs.get(k) ?? null; },
        setAttribute(k, v) { this.attrs.set(k, String(v)); },
    };
    const bodyWrap = { hidden: true };
    const statusEl = { hidden: true, textContent: '' };
    const textEl = { hidden: true, textContent: '' };
    const card = {
        getAttribute(k) { return attrs.get(k) ?? null; },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        querySelector(sel) {
            if (sel === '[data-epc-toggle]') return toggleBtn;
            if (sel === '[data-epc-body]') return bodyWrap;
            if (sel === '[data-epc-status]') return statusEl;
            if (sel === '[data-epc-text]') return textEl;
            return null;
        },
    };
    const listeners = new Map();
    const container = {
        querySelectorAll(sel) { return sel === '[data-epc-card]' ? [card] : []; },
        addEventListener(type, fn) { listeners.set(type, fn); },
        removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
    };
    return { container, card, toggleBtn, bodyWrap, statusEl, textEl, listeners };
}

test('R21-32: entry-preview-card escapes HTML, lazily loads once, renders via textContent, and aborts on dispose()', async () => {
    const summary = formatBoundedSummary('  hello   world  '.repeat(20), 24);
    assert.ok(summary.length <= 24 && summary.endsWith('…'));

    const html = renderEntryPreviewCardHtml({
        recordId: 'rec-1',
        title: '<script>alert(1)</script>',
        summary: '<b>unsafe</b>',
        actions: [{ id: 'copy', label: '复制正文' }],
    });
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('data-epc-expanded="false"'));
    assert.ok(html.includes('data-epc-action="copy"'));

    // Lazy load + cache
    const dom = createMockCardDom('rec-1');
    let calls = 0;
    const ctrl = createEntryPreviewController({
        container: dom.container,
        loadText: async (id) => {
            calls += 1;
            return `<img onerror=alert(1)> body for ${id}`;
        },
    });
    await ctrl.expand('rec-1');
    assert.equal(calls, 1);
    assert.equal(dom.bodyWrap.hidden, false);
    assert.equal(dom.textEl.hidden, false);
    assert.equal(dom.textEl.textContent, '<img onerror=alert(1)> body for rec-1');
    ctrl.collapse('rec-1');
    await ctrl.expand('rec-1');
    assert.equal(calls, 1, 'cached text should not re-fetch');
    ctrl.dispose();
    assert.equal(dom.listeners.size, 0, 'dispose() detaches container click listener');

    // In-flight abort on dispose()
    const dom2 = createMockCardDom('rec-2');
    let capturedSignal = null;
    let resolvePending = null;
    const ctrl2 = createEntryPreviewController({
        container: dom2.container,
        loadText: (_id, signal) => {
            capturedSignal = signal;
            return new Promise((resolve) => { resolvePending = resolve; });
        },
    });
    const pending = ctrl2.expand('rec-2');
    assert.ok(capturedSignal && !capturedSignal.aborted);
    ctrl2.dispose();
    assert.equal(capturedSignal.aborted, true, 'dispose() must immediately abort in-flight loadText');
    resolvePending('late body');
    await pending;
    assert.equal(dom2.textEl.textContent, '', 'late resolution after dispose must not mutate DOM');
});

test('R21-32: panel-db-cleanup keeps scan body-free, paginates >30 entries, and wires lazy preview + dispose', () => {
    const entries = Array.from({ length: 45 }, (_, i) => ({
        uid: i + 1,
        comment: `纪要索引 ${i + 1}`,
        content: `LONG_BODY_${i + 1}_${'x'.repeat(200)}`,
        key: ['纪要索引'],
    }));
    const scanned = scanDatabaseCleanupEntries(entries);
    for (const item of [...scanned.defaultEntries, ...scanned.importedEntries, ...scanned.metaEntries]) {
        assert.equal('content' in item, false, 'scan phase must not cache full entry content');
    }

    assert.equal(DB_CLEANUP_PREVIEW_PAGE_SIZE, 30);
    const encoded = encodeDbPreviewRecordId('MyBook', 42);
    assert.deepEqual(decodeDbPreviewRecordId(encoded), { bookName: 'MyBook', uid: '42' });

    const fakeItems = Array.from({ length: 45 }, (_, i) => ({ uid: i + 1, title: `Item ${i + 1}`, category: 'summary' }));
    const page1 = renderCleanupPreviewItemsHtml('MyBook', fakeItems, { offset: 0, limit: 30 });
    const page2 = renderCleanupPreviewItemsHtml('MyBook', fakeItems, { offset: 30, limit: 30 });
    assert.equal((page1.match(/data-epc-card=/g) || []).length, 30);
    assert.equal((page2.match(/data-epc-card=/g) || []).length, 15);

    const dbSrc = readText('src/panel-db-cleanup.js');
    assert.match(dbSrc, /createEntryPreviewController/);
    assert.match(dbSrc, /data-db-cleanup-more/);
    assert.match(dbSrc, /previewCtrl\?\.dispose\(\)/);

    const favSrc = readText('src/panel-favorite-library.js');
    assert.match(favSrc, /createEntryPreviewController/);
    assert.match(favSrc, /FAVORITE_LIBRARY_PAGE_SIZE\s*=\s*30/);
    assert.match(favSrc, /compositionstart/);
    assert.match(favSrc, /compositionend/);
    assert.match(favSrc, /writeFavoriteEntriesToWorldbook/);
    assert.match(favSrc, /moveFavoriteEntryToGroup/);
    assert.match(favSrc, /removeFavoriteEntryById/);
    assert.match(favSrc, /previewCtrl\?\.dispose\(\)/);
});

test('R21-4: all 12 wbo-btn-danger-ghost consumers are classified and cleanup footer uses equal-width pair', () => {
    const armedChecks = [
        ['src/panel-scan-view.js', /data-wbo-danger-role="confirm-primary"[\s\S]{0,160}data-wbo-confirm-ok/],
        ['src/panel-scan-view.js', /wbo-footer-pair wbo-card-cleanup-actions[\s\S]{0,300}data-wbo-danger-role="footer-primary"/],
        ['src/panel-scan-view.js', /remove\.classList\.toggle\('is-armed'/],
        ['src/panel-scan-view.js', /data-wbo-danger-role="inline-trigger" data-cov-strip-unbind=/],
        ['src/panel-manager.js', /wbo-btn-danger-ghost is-armed" data-wbo-danger-role="batch-primary" id="wbo-batch-del-btn"/],
        ['src/panel-manager-dialogs.js', /wbo-btn-danger-ghost is-armed" data-wbo-danger-role="confirm-primary" data-wbo-confirm-ok/],
        ['src/panel-manager-dialogs.js', /okBtn\.classList\.toggle\('is-armed', !withBooks\)/],
        ['src/panel-window.js', /wbo-btn-danger-ghost is-armed/],
        ['src/panel-stitch.js', /data-wbo-danger-role="secondary-discard" data-wbo-close-discard/],
        ['src/batch-worldbook-io.js', /data-wbo-danger-role="footer-secondary" data-batch-import-undo/],
        ['src/panel-db-cleanup.js', /data-wbo-danger-role="footer-secondary" data-db-memory-undo/],
        ['src/panel-quick-view.js', /data-wbo-danger-role="inline-trigger" data-cmb-act="delete"/],
        ['src/panel-organize.js', /data-wbo-danger-role="inline-trigger" data-pm-act="delete"/],
    ];
    for (const [file, pattern] of armedChecks) {
        assert.match(readText(file), pattern, `Missing R21-4 contract in ${file}`);
    }
    const baseCss = readText('styles/10-base-window.css');
    assert.match(baseCss, /\.wbo-btn\.wbo-btn-danger-ghost\.is-armed:not\(:disabled\)/);
    const pickerCss = readText('styles/80-quick-hub-picker.css');
    assert.match(pickerCss, /\.wbo-card-cleanup-actions[\s\S]{0,160}grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
});

test('R21-16/17/20#3/#5/22: entry-groups migrates DB toggle, uses seg-track & icon clear, trims menu redundancy, and fixes checkbox', () => {
    const panelSrc = readText('src/entry-groups/panel.js');
    assert.match(panelSrc, /class="weg-page-tabs wbo-seg-track"/);
    assert.match(panelSrc, /id="weg-search-clear"[^>]*><i class="fa-solid fa-xmark"/);
    assert.match(panelSrc, /class="weg-group-nav-prefix"/);
    assert.doesNotMatch(panelSrc, /<div class="weg-database-auto-control" id="weg-database-auto-control">/);

    const settingsSrc = readText('src/entry-groups/panel-settings-view.js');
    assert.match(settingsSrc, /id="weg-database-auto-control"/);
    assert.match(settingsSrc, /id="weg-auto-database-grouping"/);
    assert.match(settingsSrc, /id="weg-database-auto-status"/);

    const dialogsSrc = readText('src/entry-groups/panel-dialogs.js');
    for (const removed of ["label: '全部开启'", "label: pinned ? '取消置顶分组' : '置顶分组'", "label: isGroupPinned ? '取消置顶分组' : '置顶分组'", "label: isEntryPinned ? '取消置顶' : '置顶条目'", "'全选本组条目'", "'全选未分组条目'"]) {
        assert.equal(dialogsSrc.includes(removed), false, `Redundant menu item should be removed: ${removed}`);
    }

    const egCss = readText('src/entry-groups/style.css');
    assert.doesNotMatch(egCss, /\.weg-checkbox\s*\{[^}]*linear-gradient\(var\(--weg-bg\)/);
    assert.match(readText('styles/96-entry-groups-liquid.css'), /\.weg-modal\.weg-ui-liquid \.weg-checkbox\.is-checked/);
});
