import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

test('R16 G5: expanded pills remain reachable across wrapped lines without activating gaps', { timeout: 60000 }, async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const groups = Array.from({length:10}, (_,i) => ({id:'grp_'+i, name:'长名分组'+i}));
    const seed = createDefaultSeed({
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(groups.map(g => [g.name, {entries:{}}])),
        pluginSettings: {autoScanNewCharacters:false, showNativeOptgroups:true, dropdownGroupFilterMode:'inline',
            groups, assignments:Object.fromEntries(groups.map(g => [g.name,g.id]))},
    });
    await resetAndBoot(cdp, base, { query:'mobile=1', viewport:VIEWPORTS.mobile, seed });
    await waitForCondition(cdp, () => !!document.getElementById('wbo-mobile-editor-trigger'));
    await cdp.clickSelector('#wbo-mobile-editor-trigger');
    await cdp.clickSelector('#wbo-mp-expand');
    await waitForCondition(cdp, () => !!document.querySelector('#wbo-mp-pills.is-expanded'));
    const state = await cdp.evalFn(async () => {
        const rail = document.querySelector('#wbo-mp-pills');
        const buttons = [...rail.querySelectorAll('[data-mp-pill]')];
        const lines = new Set();
        const hits = [];
        const frame = () => new Promise(requestAnimationFrame);
        const active = () => rail.querySelector('.is-active')?.dataset.mpPill;
        const initial = active();
        rail.click();
        for (const btn of buttons) {
            lines.add(btn.offsetTop);
            rail.scrollTop = btn.offsetTop - rail.clientHeight / 2;
            await frame();
            const r = btn.getBoundingClientRect();
            const x = r.left + r.width / 2;
            const y = r.top + r.height / 2;
            const hit = dy => btn.contains(document.elementFromPoint(x,y+dy));
            let height = 0;
            for (let dy = -24; dy < 24; dy++) if (hit(dy)) height++;
            hits.push({height, center:hit(0), buttonHeight:r.height});
        }
        return {hits, lines:lines.size, unchanged:initial === active()};
    });
    console.log(JSON.stringify(state));
    assert.ok(state.unchanged && state.lines >= 2 && state.hits.length >= 11);
    assert.ok(state.hits.every(hit => hit.center));
    // R16 G5 is measurement-only. Report every shortfall separately from reachability.
    const short = state.hits.filter(hit => hit.height < 36);
    t.diagnostic('G5 actual hit height below 36px: ' + short.length + '/' + state.hits.length);
    if (short.length) t.diagnostic('G5 FAIL: ' + JSON.stringify(short));
});
