import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    classifyWorldbooks,
    installMockNativeFilterDom,
    normalizeSettings,
} from './core-prelude.mjs';
import { computeAdaptiveLiquidInk } from '../src/liquid-palettes.js';
import { undoBatchWorldbookImport, openBatchWorldbookImportDialog } from '../src/batch-worldbook-io.js';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

function hexLum(hex) {
    const clean = hex.replace('#', '');
    const ch = [0, 2, 4].map((i) => {
        const s = parseInt(clean.slice(i, i + 2), 16) / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrastRatio(hexA, hexB) {
    const l1 = hexLum(hexA);
    const l2 = hexLum(hexB);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('P1-1: confirmDeleteGroups preserves group records when deletion is busy or all books fail', () => {
    const src = read('src/panel-manager-dialogs.js');
    const block = src.slice(src.indexOf('if (choice.deleteBooks && existingBooks.length > 0)'), src.indexOf('return { deletedWithBooks: true'));
    assert.match(block, /if\s*\(res\?\.busy\)\s*return;/, 'busy result must preserve group records');
    assert.match(block, /\(res\?\.deleted\?\.length \|\| 0\) === 0 && \(res\?\.failed\?\.length \|\| 0\) > 0/, 'all-failed result must preserve group records');
    assert.match(block, /已保留原分组记录/, 'all-failed result warns user');
});

test('P1-2: undoBatchWorldbookImport and openBatchWorldbookImportDialog still call onMutation({ save: true }) when flushRefresh throws', async () => {
    const settings = normalizeSettings({
        groups: [{ id: 'grp_tmp', name: '临时分组', color: '#4a78a8' }],
        assignments: { 'TempBook': 'grp_tmp' },
    });
    let undoMutations = 0;
    await assert.rejects(
        () => undoBatchWorldbookImport({
            createdBooks: ['TempBook'],
            createdGroupIds: ['grp_tmp'],
            settings,
            deleteWorldbooks: async (names) => ({ deleted: [...names], failed: [] }),
            flushRefresh: async () => { throw new Error('host refresh failed'); },
            onMutation: async (opts) => {
                if (opts?.save) undoMutations += 1;
            },
            yieldBetween: false,
        }),
        /host refresh failed/,
    );
    assert.equal(undoMutations, 1, 'undoBatchWorldbookImport must still persist settings in finally');

    const dom = installMockNativeFilterDom();
    try {
        const panel = await import('../src/panel-window.js');
        const impSettings = normalizeSettings({ groups: [], assignments: {} });
        let importMutations = 0;
        panel.bindPanelCallbacks({
            getState: () => ({ settings: impSettings, classification: classifyWorldbooks({ settings: impSettings, worldNames: [] }) }),
            onMutation: async (opts) => {
                if (opts?.save) importMutations += 1;
            },
        });
        const dlg = await openBatchWorldbookImportDialog([
            new File([JSON.stringify({ entries: { '0': { uid: 0, key: ['k'], content: 'c' } } })], 'PersistBook.json', { type: 'application/json' }),
        ], {
            fetchExistingNames: async () => [],
            saveWorldbook: async (name) => ({ ok: true, name }),
            flushRefresh: async () => { throw new Error('refresh boom'); },
            yieldBetween: false,
        });
        dlg.modal.querySelector('[data-batch-import-start]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(importMutations, 1, 'openBatchWorldbookImportDialog must still persist settings when flushRefresh throws');
    } finally {
        const panel = await import('../src/panel-window.js');
        panel.closeSubModal({ all: true, force: true });
        dom.restore();
    }
});

test('P1-3: computeAdaptiveLiquidInk guarantees WCAG AA (>= 4.5) contrast for extreme custom colors in both modes', () => {
    const darkOnDark = computeAdaptiveLiquidInk('#1a2030', 'dark');
    assert.ok(contrastRatio(darkOnDark, '#282c36') >= 4.5, `darkOnDark ${darkOnDark} must reach >= 4.5 on #282c36`);

    const lightOnLight = computeAdaptiveLiquidInk('#e8eef5', 'light');
    assert.ok(contrastRatio(lightOnLight, '#f5f7fb') >= 4.5, `lightOnLight ${lightOnLight} must reach >= 4.5 on #f5f7fb`);

    // Already readable colors stay unchanged
    assert.equal(computeAdaptiveLiquidInk('#92bed9', 'dark'), '#92bed9');
    assert.equal(computeAdaptiveLiquidInk('#2c5282', 'light'), '#2c5282');
});

test('P1-3, P1-4, P1-5, P2-1..P2-4, Liquid Glass hierarchy & 4-file version parity', () => {
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');
    const egTheme = read('src/entry-groups/panel-theme.js');
    const egPanel = read('src/entry-groups/panel.js');
    const egDlg = read('src/entry-groups/panel-dialogs.js');
    const winJs = read('src/panel-window.js');
    const mgrJs = read('src/panel-manager.js');
    const mgrDlgJs = read('src/panel-manager-dialogs.js');
    const batchIoJs = read('src/batch-worldbook-io.js');

    // Part A: single-hue ambient luminance ladder, colored group borders, title/icon ink
    assert.match(css95, /--wbo-liquid-card-bg:\s*var\(--wbo-surface,\s*#f9f9f9\);/);
    assert.match(css95, /--wbo-liquid-card-border:\s*rgba\(28,25,23,0\.085\);/);
    assert.match(css95, /--wbo-liquid-rim-top:\s*rgba\(255,255,255,0\.85\);/);
    assert.match(css95, /--wbo-liquid-card-border:\s*rgba\(255,255,255,0\.07\);/);
    assert.match(css95, /color-mix\(in srgb, var\(--wbo-group-accent, var\(--wbo-liquid-accent\)\) 30%, var\(--wbo-liquid-card-border\)\)/);
    assert.match(css95, /--wbo-liquid-title-ink:\s*#1f1e1c;/);
    assert.match(css95, /--wbo-liquid-icon-ink:\s*rgba\(31,30,28,0\.72\);/);

    // P1-3: adaptive custom ink wired in CSS
    assert.match(css95, /--wbo-liquid-accent-ink:\s*var\(--wbo-liquid-custom-ink/);
    assert.match(css95, /--wbo-liquid-seg-on-ink:\s*var\(--wbo-liquid-accent-ink\);/);
    assert.match(css96, /--weg-liq-accent-ink:\s*var\(--weg-liq-custom-ink/);
    assert.match(css96, /--weg-liq-seg-on-ink:\s*var\(--weg-liq-accent-ink\);/);

    // P1-4: host accent fg dynamic in .weg-modal
    assert.match(egTheme, /--weg-host-glass-accent-fg/);
    assert.match(css96, /--weg-accent-fg:\s*var\(--weg-host-glass-accent-fg,\s*#10151b\)/);
    assert.match(css96, /--weg-accent-fg:\s*var\(--weg-host-glass-accent-fg,\s*#ffffff\)/);

    // P1-5: try/finally around cleanupOverlayWindowControls & independent weg iOS wake
    assert.match(winJs, /try\s*\{\s*cleanupOverlayWindowControls\(promptOverlay\);\s*\}\s*finally\s*\{\s*promptOverlay\.remove\(\);/);
    assert.match(winJs, /try\s*\{\s*cleanupOverlayWindowControls\(overlay\);\s*\}\s*finally\s*\{\s*overlay\.remove\(\);/);
    assert.match(mgrJs, /try\s*\{\s*cleanupOverlayWindowControls\(gmOverlay\);\s*\}\s*finally\s*\{\s*gmOverlay\.remove\(\);/);
    assert.match(egPanel, /wakeHostChatAfterLastOverlayClose\(backdrop\)/);
    assert.match(egPanel, /try\s*\{\s*cleanupOverlayWindowControls\(backdropEl\);\s*\}\s*finally\s*\{\s*backdropEl\.remove\(\);/);

    // P2-1..P2-4
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid \.wbo-es-progress-fill\s*\{\s*background:\s*var\(--wbo-liquid-accent\)\s*!important;/);
    assert.match(egDlg, /\{\s*stack:\s*true,\s*prompt:\s*true,\s*small:\s*true,\s*autoHeight:\s*true\s*\}/);
    assert.doesNotMatch(mgrDlgJs, /\bopenConfirmDialog\b/);
    assert.doesNotMatch(mgrJs, /\bopenConfirmDialog\b/);
    assert.match(batchIoJs, /<div class="wbo-modal-footer wbo-footer-pair">\s*<button[^>]*data-batch-export-close/);

    // 4-file version parity
    const manifestVer = JSON.parse(read('manifest.json')).version;
    assert.match(read('src/style-manifest.js'), new RegExp(`STYLE_ASSET_VERSION = '${manifestVer.replace(/\./g, '\\.')}'`));
    assert.match(read('src/native-filter.js'), new RegExp(`PLUGIN_VERSION = '${manifestVer.replace(/\./g, '\\.')}'`));
    assert.match(read('style.css'), new RegExp(`v${manifestVer.replace(/\./g, '\\.')}`));
});
