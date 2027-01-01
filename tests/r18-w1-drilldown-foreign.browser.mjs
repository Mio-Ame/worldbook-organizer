// Standalone Chromium Playwright contract test for R18-W1 Batch C-3:
// Verifies third-party global dropdown in `dropdownGroupFilterMode: 'drilldown'` with 6 offscreen ironclad rules:
//   1. L1 directory detaches all vendor rows offscreen (0 foreign option rows in list DOM)
//      and never mounts `.wbo-foreign-bar-slot`.
//   2. Entering L2 mounts only that group's vendor rows + `.wbo-dd-group-backbar`.
//   3. Multi-term AND search queries offscreen rows and restores L1/L2 on clear.
//   4. Exiting drilldown / teardown restores all vendor rows in original `origIndex` order.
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
                    + '<div id="WorldInfo" class="openDrawer"><div id="WIMultiSelector">'
                    + '<select id="world_info" multiple></select>'
                    + '<div class="vendor-wi-global-selector" style="position:relative;width:360px">'
                    + '<div class="vendor-wi-global-selector-dropdown" style="display:block;width:360px">'
                    + '<input type="search" class="vendor-wi-global-selector-search" spellcheck="false">'
                    + '<div class="vendor-wi-global-selector-options" style="max-height:320px;overflow:auto"></div>'
                    + '</div></div></div></div>',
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
        const { setLatestClassification, setLatestSettings } = await import('/src/native-filter/runtime-state.js');
        const { refreshForeignGrouping, teardownForeignGrouping } = await import('/src/native-filter/foreign-grouper.js');

        const worldNames = [
            'Fantasy Dragon Lore', 'Fantasy Elf Magic', 'Fantasy Castle Map',
            'SciFi Space Fleet', 'SciFi Dragon Mech', 'SciFi Station Rules',
        ];
        const settings = normalizeSettings({
            foreignDropdownBar: true,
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

        const select = document.getElementById('world_info');
        select.innerHTML = worldNames.map((n, i) => `<option value="${i}">${n}</option>`).join('');

        const list = document.querySelector('.vendor-wi-global-selector-options');
        for (const name of worldNames) {
            const item = document.createElement('div');
            item.className = 'vendor-wi-global-selector-option';
            item.dataset.value = name;
            item.textContent = name;
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            item.append(cb);
            list.appendChild(item);
        }

        const cls = classifyWorldbooks({ worldNames, settings, bindingMap: new Map() });
        setLatestClassification(cls);
        setLatestSettings(settings);

        refreshForeignGrouping();
        await new Promise((r) => setTimeout(r, 40));

        // 1. L1 directory: 0 vendor rows in list DOM, >= 2 dir rows, 0 .wbo-foreign-bar-slot
        const l1VendorRows = list.querySelectorAll('.vendor-wi-global-selector-option').length;
        const l1DirRows = list.querySelectorAll('.wbo-dd-dir-row').length;
        const barSlots = document.querySelectorAll('.wbo-foreign-bar-slot').length;

        const directory = list.querySelector('.wbo-dd-dir-list');
        // 2. Click grp-fantasy -> mounts only its 3 vendor rows + backbar
        list.querySelector('.wbo-dd-dir-row[data-wbo-dir-group="grp-fantasy"]').click();
        await new Promise((r) => setTimeout(r, 40));
        const l2VendorRows = list.querySelectorAll('.vendor-wi-global-selector-option').length;
        const l2Backbar = Boolean(list.parentElement.querySelector(':scope > .wbo-dd-group-backbar'));

        // 3. Multi-term AND search inside L2 ("fantasy dragon") -> 1 row
        const searchInput = document.querySelector('.vendor-wi-global-selector-search');
        searchInput.value = 'fantasy dragon';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 260));
        const l2SearchRows = list.querySelectorAll('.vendor-wi-global-selector-option').length;

        // Clear search -> back to L2 3 rows
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 260));
        const clearedRows = list.querySelectorAll('.vendor-wi-global-selector-option').length;

        const row = list.querySelector('.vendor-wi-global-selector-option');
        const cb = row.querySelector('input');
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
        const query = Element.prototype.querySelector;
        let checkboxReads = 0;
        Element.prototype.querySelector = function (selector) {
            if (selector.includes('checkbox')) checkboxReads++;
            return query.call(this, selector);
        };
        list.parentElement.querySelector('.wbo-dd-back-btn').click();
        Element.prototype.querySelector = query;
        const stayedMounted = list.querySelector('.wbo-dd-dir-list') === directory;
        const active = directory.querySelector('.wbo-dd-dir-name').textContent;
        const incremental = directory.querySelector('.wbo-dd-dir-count').textContent;
        // 4. Teardown restores all 6 vendor rows in exact original order
        teardownForeignGrouping();
        const restoredOrder = [...list.querySelectorAll('.vendor-wi-global-selector-option')].map((el) => el.dataset.value);

        return {
            l1VendorRows, checkboxReads, stayedMounted, active, incremental,
            l1DirRows,
            barSlots,
            l2VendorRows,
            l2Backbar,
            l2SearchRows,
            clearedRows,
            restoredOrder,
            expectedOrder: worldNames,
        };
    });

    assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('; ')}`);
    assert.equal(result.checkboxReads, 0);
    assert.equal(result.stayedMounted, true);
    assert.equal(result.active, '已开启的全局');
    assert.equal(result.incremental, '1');
    assert.equal(result.l1VendorRows, 0, 'L1 directory must detach all vendor rows offscreen (0 in list DOM)');
    assert.ok(result.l1DirRows >= 2, `Expected >=2 L1 dir rows, got ${result.l1DirRows}`);
    assert.equal(result.barSlots, 0, 'Drilldown mode must never mount .wbo-foreign-bar-slot');
    assert.equal(result.l2VendorRows, 3, 'L2 grp-fantasy must mount only its 3 vendor rows');
    assert.equal(result.l2Backbar, true, 'L2 must render .wbo-dd-group-backbar');
    assert.equal(result.l2SearchRows, 1, 'Multi-term AND search must match 1 vendor row');
    assert.equal(result.clearedRows, 3, 'Clearing search must restore L2 group rows');
    assert.deepEqual(result.restoredOrder, result.expectedOrder, 'Teardown must restore all vendor rows in exact origIndex order');
    console.log('PASS r18-w1-drilldown-foreign.browser.mjs:', JSON.stringify(result));
} finally {
    await browser.close();
}
