// Standalone Chromium Playwright contract test for R18-W1 Batch C-2:
// Verifies native mobile editor picker in `dropdownGroupFilterMode: 'drilldown'`:
//   1. L1 directory mounts only `.wbo-dd-dir-row` with 0 worldbook rows in DOM.
//   2. L2 group view mounts only that group's rows + `.wbo-dd-group-backbar`.
//   3. L2 search defaults to current group & exposes `.wbo-dd-search-all-btn`.
//   4. Clicking back returns to L1 and persists `{ view: 'directory', groupId: null }` across reopen.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { STYLE_SHEETS } from '../src/style-manifest.js';

async function loadChromium() {
    if (process.env.WBO_PLAYWRIGHT) return (await import(process.env.WBO_PLAYWRIGHT)).chromium;
    try { return (await import('playwright-core')).chromium; }
    catch { return (await import('playwright')).chromium; }
}

const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.route('**/*', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') {
            return route.fulfill({
                contentType: 'text/html',
                body: '<!DOCTYPE html><meta name="viewport" content="width=device-width">'
                    + STYLE_SHEETS.map((s) => `<link rel="stylesheet" href="/${s}">`).join('')
                    + '<div id="WorldInfo" class="openDrawer"><div id="world_popup"><select id="world_editor_select"></select></div></div>',
            });
        }
        if (!/^\/(src|styles)\/[\w./-]+\.(css|js)$/.test(path)) return route.abort();
        return route.fulfill({
            body: await readFile(new URL('..' + path, import.meta.url)),
            contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript',
        });
    });

    await page.goto('http://fixture.local/');
    const result = await page.evaluate(async () => {
        localStorage.clear();
        const { normalizeSettings, classifyWorldbooks } = await import('/src/core.js');
        const { applyAllNativeWorldFilters, teardownNativeFilters } = await import('/src/native-filter.js');
        (await import('/src/core/env.js')).isPhoneLike();

        const worldNames = [
            'Fantasy Dragon Lore', 'Fantasy Elf Magic', 'Fantasy Castle Map',
            'SciFi Space Fleet', 'SciFi Dragon Mech', 'SciFi Station Rules',
        ];
        const settings = normalizeSettings({
            dropdownGroupFilterMode: 'drilldown',
            groups: [
                { id: 'grp-fantasy', name: '奇幻设定' },
                { id: 'grp-scifi', name: '科幻设定' },
            ],
            assignments: {
                'Fantasy Dragon Lore': 'grp-fantasy',
                'Fantasy Elf Magic': 'grp-fantasy',
                'Fantasy Castle Map': 'grp-fantasy',
                'SciFi Space Fleet': 'grp-scifi',
                'SciFi Dragon Mech': 'grp-scifi',
                'SciFi Station Rules': 'grp-scifi',
            },
        });
        const context = {
            world_names: worldNames,
            getWorldInfoNames: () => worldNames,
            characters: [],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced() {},
        };
        window.SillyTavern = { getContext: () => context };

        const select = document.getElementById('world_editor_select');
        select.innerHTML = '<option value="">-</option>' + worldNames.map((n, i) => `<option value="${i}">${n}</option>`).join('');
        const cls = classifyWorldbooks({ worldNames, settings, bindingMap: new Map() });
        applyAllNativeWorldFilters(cls, settings, { force: true });

        const trigger = document.getElementById('wbo-mobile-editor-trigger');
        trigger.click();
        await new Promise((r) => setTimeout(r, 40));

        const overlay = () => document.getElementById('wbo-mobile-picker-overlay');
        // 1. L1 directory state
        const l1DirRows = overlay().querySelectorAll('.wbo-dd-dir-row').length;
        const l1BookRows = overlay().querySelectorAll('.wbo-mp-row').length;

        // 2. Click grp-fantasy to enter L2
        const fantasyDirBtn = overlay().querySelector('.wbo-dd-dir-row[data-wbo-dir-group="grp-fantasy"]');
        fantasyDirBtn.click();
        await new Promise((r) => setTimeout(r, 40));

        const l2Backbar = Boolean(overlay().querySelector('.wbo-dd-group-backbar'));
        const l2BookRows = overlay().querySelectorAll('.wbo-mp-row').length;

        // 3. Search "dragon" inside L2 -> only Fantasy Dragon Lore (1 row) + .wbo-dd-search-all-btn
        const searchInput = overlay().querySelector('#wbo-mp-search');
        searchInput.value = 'dragon';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));

        const l2SearchRows = overlay().querySelectorAll('.wbo-mp-row').length;
        const searchAllBtn = overlay().querySelector('.wbo-dd-search-all-btn');
        const hasSearchAllBtn = Boolean(searchAllBtn);

        // 4. Click "搜全部" -> matches both Fantasy Dragon Lore and SciFi Dragon Mech (2 rows)
        searchAllBtn.click();
        await new Promise((r) => setTimeout(r, 50));
        const allSearchRows = overlay().querySelectorAll('.wbo-mp-row').length;

        // 5. Re-enter grp-fantasy, then click Back -> returns to L1 directory & persists across close/reopen
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));
        const backBtn = overlay().querySelector('.wbo-dd-back-btn');
        backBtn.click();
        await new Promise((r) => setTimeout(r, 40));
        const afterBackDirRows = overlay().querySelectorAll('.wbo-dd-dir-row').length;
        const afterBackBookRows = overlay().querySelectorAll('.wbo-mp-row').length;

        // Close and reopen -> must stay on L1 directory
        overlay().click();
        await new Promise((r) => setTimeout(r, 40));
        trigger.click();
        await new Promise((r) => setTimeout(r, 40));
        const reopenDirRows = overlay().querySelectorAll('.wbo-dd-dir-row').length;
        const reopenBookRows = overlay().querySelectorAll('.wbo-mp-row').length;

        teardownNativeFilters();
        return {
            l1DirRows,
            l1BookRows,
            l2Backbar,
            l2BookRows,
            l2SearchRows,
            hasSearchAllBtn,
            allSearchRows,
            afterBackDirRows,
            afterBackBookRows,
            reopenDirRows,
            reopenBookRows,
        };
    });

    assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('; ')}`);
    assert.ok(result.l1DirRows >= 2, `Expected >=2 L1 dir rows, got ${result.l1DirRows}`);
    assert.equal(result.l1BookRows, 0, 'L1 directory must mount 0 book rows');
    assert.equal(result.l2Backbar, true, 'L2 group view must mount .wbo-dd-group-backbar');
    assert.equal(result.l2BookRows, 3, 'L2 grp-fantasy must mount exactly its 3 books');
    assert.equal(result.l2SearchRows, 1, 'L2 search for "dragon" must default to current group (1 match)');
    assert.equal(result.hasSearchAllBtn, true, 'L2 search must expose .wbo-dd-search-all-btn');
    assert.equal(result.allSearchRows, 2, 'Clicking .wbo-dd-search-all-btn must find both groups (2 matches)');
    assert.ok(result.afterBackDirRows >= 2 && result.afterBackBookRows === 0, 'Clicking back must unmount book rows and restore L1');
    assert.ok(result.reopenDirRows >= 2 && result.reopenBookRows === 0, 'Reopening after backing out must stay on L1 directory');
    console.log('PASS r18-w1-drilldown-native.browser.mjs:', JSON.stringify(result));
} finally {
    await browser.close();
}
