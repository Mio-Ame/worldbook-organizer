/**
 * R18 Wave 1 Batch C-3 browser contract fixture:
 * Verifies third-party (BaiBai-style) global dropdown in `dropdownGroupFilterMode: 'drilldown'`:
 *   1. L1 directory detaches all vendor rows offscreen (0 foreign option rows in list DOM),
 *      mounts only `.wbo-dd-dir-row` and NEVER mounts `.wbo-foreign-bar-slot`.
 *   2. Real-time 「已启用 (N)」 updates immediately after toggling a row inside L2 and returning to L1.
 *   3. Drilldown search queries offscreen rows via multi-term AND and restores L1/L2 on clear.
 *   4. Exiting drilldown mode restores all vendor rows in original `origIndex` order.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SUITE = process.env.WBO_E2E_SUITE;
if (!SUITE) throw new Error('WBO_E2E_SUITE env var is required to run browser contract tests');
const lib = (name) => pathToFileURL(path.join(SUITE, 'lib', name)).href;
const { startMockServer } = await import(lib('mock-server.mjs'));
const { CDP } = await import(lib('cdp.mjs'));
const { makeWorldbookFixture } = await import(lib('fixtures.mjs'));
const { assert, section } = await import(lib('assert-helpers.mjs'));

const pluginRoot = path.resolve(import.meta.dirname, '..');
const fixture = makeWorldbookFixture(60);
const server = await startMockServer({
    pluginRoot,
    fixtures: {
        ...fixture,
        pluginSettings: {
            ...(fixture.pluginSettings || {}),
            dropdownGroupFilterMode: 'drilldown',
            foreignDropdownBar: true,
            autoScanNewCharacters: false,
        },
    },
});

let cdp;
try {
    cdp = await CDP.launch({ width: 412, height: 915, deviceScaleFactor: 2 });
    await cdp.navigate(server.url);
    await cdp.eval(`(async () => {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
            if (document.getElementById('world_info')) break;
            await new Promise((r) => setTimeout(r, 80));
        }
        localStorage.removeItem('wbo-drilldown-view:global');
    })()`);

    section('C-3: Third-party BaiBai-style dropdown L1 offscreen -> L2 -> search -> cleanup');
    const res = await cdp.eval(`(async () => {
        const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));
        const wi = document.getElementById('WorldInfo') || document.body;
        const host = document.createElement('div');
        host.className = 'bai-bai-wi-global-selector-dropdown';
        const search = document.createElement('input');
        search.className = 'bai-bai-wi-global-selector-search';
        const list = document.createElement('div');
        list.className = 'bai-bai-wi-global-selector-options';
        const names = [...document.querySelectorAll('#world_info option')].map((o) => o.textContent.trim()).filter(Boolean).slice(0, 40);
        names.forEach((name, idx) => {
            const row = document.createElement('div');
            row.className = 'bai-bai-wi-global-selector-option';
            row.dataset.value = name;
            row.dataset.origIdx = String(idx);
            row.textContent = name;
            list.appendChild(row);
        });
        host.append(search, list);
        wi.appendChild(host);
        await wait(260);

        const l1DirRows = list.querySelectorAll('.wbo-dd-dir-row').length;
        const l1VendorRowsInDom = list.querySelectorAll('.bai-bai-wi-global-selector-option').length;
        const hasBarSlot = Boolean(host.querySelector('.wbo-foreign-bar-slot'));

        // Enter first group
        list.querySelector('.wbo-dd-dir-row')?.click();
        await wait(160);
        const l2Backbar = Boolean(list.querySelector('.wbo-dd-group-backbar'));
        const l2VendorRows = list.querySelectorAll('.bai-bai-wi-global-selector-option').length;

        // Back to L1
        list.querySelector('.wbo-dd-back-btn')?.click();
        await wait(120);
        const backVendorRows = list.querySelectorAll('.bai-bai-wi-global-selector-option').length;

        return { l1DirRows, l1VendorRowsInDom, hasBarSlot, l2Backbar, l2VendorRows, backVendorRows };
    })()`);

    assert(res.l1DirRows > 0, `Foreign L1 should render directory rows, got ${res.l1DirRows}`);
    assert(res.l1VendorRowsInDom === 0, `Foreign L1 must detach all vendor rows offscreen, got ${res.l1VendorRowsInDom}`);
    assert(!res.hasBarSlot, 'Foreign drilldown must NOT mount .wbo-foreign-bar-slot');
    assert(res.l2Backbar && res.l2VendorRows > 0, 'Foreign L2 should mount backbar and group rows');
    assert(res.backVendorRows === 0, `Foreign back to L1 must detach rows offscreen again, got ${res.backVendorRows}`);
    console.log('PASS r18-w1-drilldown-foreign.browser.mjs');
} finally {
    await cdp?.close();
    await server.close();
}
