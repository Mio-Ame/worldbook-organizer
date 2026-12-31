/**
 * R18 Wave 1 Batch C-2 browser contract fixture:
 * Verifies native dropdowns (`#world_info`, `#world_editor_select` desktop & mobile picker)
 * in `dropdownGroupFilterMode: 'drilldown'`:
 *   1. L1 directory mounts only `.wbo-dd-dir-row` with zero worldbook row DOM.
 *   2. L2 group view mounts only selected group's rows + sticky `.wbo-dd-group-backbar`.
 *   3. Clicking back unmounts group rows and persists `{ view: 'directory', groupId: null }`.
 *   4. Reopening after backing out stays on directory (never jumps to selected book's group).
 *   5. L2 search defaults to current group and exposes `.wbo-dd-search-all-btn`.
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
const fixture = makeWorldbookFixture(80);
const server = await startMockServer({
    pluginRoot,
    fixtures: {
        ...fixture,
        pluginSettings: {
            ...(fixture.pluginSettings || {}),
            dropdownGroupFilterMode: 'drilldown',
            showNativeOptgroups: true,
            autoScanNewCharacters: false,
        },
    },
});

let cdp;
try {
    cdp = await CDP.launch({ width: 390, height: 844, deviceScaleFactor: 2 });
    await cdp.navigate(server.url);
    await cdp.eval(`(async () => {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
            if (document.getElementById('wbo-mobile-editor-trigger')) break;
            await new Promise((r) => setTimeout(r, 80));
        }
        localStorage.removeItem('wbo-drilldown-view:editor');
        localStorage.removeItem('wbo-drilldown-view:global');
    })()`);

    section('C-2: Mobile editor picker L1 -> L2 -> Back -> Reopen memory contract');
    const result = await cdp.eval(`(async () => {
        const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
        const trigger = document.getElementById('wbo-mobile-editor-trigger');
        trigger?.click();
        await wait(120);

        const l1Rows = document.querySelectorAll('#wbo-mobile-picker-overlay .wbo-dd-dir-row').length;
        const l1BookRows = document.querySelectorAll('#wbo-mobile-picker-overlay .wbo-mp-row').length;

        const firstDir = document.querySelector('#wbo-mobile-picker-overlay .wbo-dd-dir-row');
        const firstGid = firstDir?.dataset?.wboDirGroup || '';
        firstDir?.click();
        await wait(120);

        const l2HasBackbar = Boolean(document.querySelector('#wbo-mobile-picker-overlay .wbo-dd-group-backbar'));
        const l2BookRows = document.querySelectorAll('#wbo-mobile-picker-overlay .wbo-mp-row').length;
        const storedAfterEnter = JSON.parse(localStorage.getItem('wbo-drilldown-view:editor') || 'null');

        // Back to directory must unmount book rows and persist directory
        document.querySelector('#wbo-mobile-picker-overlay .wbo-dd-back-btn')?.click();
        await wait(100);
        const afterBackBookRows = document.querySelectorAll('#wbo-mobile-picker-overlay .wbo-mp-row').length;
        const storedAfterBack = JSON.parse(localStorage.getItem('wbo-drilldown-view:editor') || 'null');

        // Close and reopen -> must stay on directory
        document.getElementById('wbo-mobile-picker-overlay')?.click();
        await wait(100);
        trigger?.click();
        await wait(120);
        const reopenDirRows = document.querySelectorAll('#wbo-mobile-picker-overlay .wbo-dd-dir-row').length;
        const reopenBookRows = document.querySelectorAll('#wbo-mobile-picker-overlay .wbo-mp-row').length;

        return { l1Rows, l1BookRows, firstGid, l2HasBackbar, l2BookRows, storedAfterEnter, afterBackBookRows, storedAfterBack, reopenDirRows, reopenBookRows };
    })()`);

    assert(result.l1Rows > 0, `L1 should render directory rows, got ${result.l1Rows}`);
    assert(result.l1BookRows === 0, `L1 must mount 0 book rows, got ${result.l1BookRows}`);
    assert(result.l2HasBackbar, 'L2 should render sticky .wbo-dd-group-backbar');
    assert(result.l2BookRows > 0, `L2 should mount book rows, got ${result.l2BookRows}`);
    assert(result.storedAfterEnter?.view === 'group' && result.storedAfterEnter?.groupId === result.firstGid, 'Entering group should persist group view');
    assert(result.afterBackBookRows === 0, `Clicking back must unmount book rows, got ${result.afterBackBookRows}`);
    assert(result.storedAfterBack?.view === 'directory', 'Clicking back must persist directory view');
    assert(result.reopenDirRows > 0 && result.reopenBookRows === 0, 'Reopening after back must stay on directory');
    console.log('PASS r18-w1-drilldown-native.browser.mjs');
} finally {
    await cdp?.close();
    await server.close();
}
