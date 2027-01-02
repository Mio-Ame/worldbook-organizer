import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const suite = process.env.WBO_E2E_SUITE;
const enabled = process.env.WBO_W3A_BROWSER === '1';
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);

test('R24 W4C group switch: full-group locked write, synthetic no-op, undo and non-custom flat', { skip: !enabled, timeout: 60000 }, async () => {
    const { createMockStServer, PLUGIN_REPO_DIR } = await load('mock-server.mjs');
    assert.equal(resolve(PLUGIN_REPO_DIR), resolve(import.meta.dirname, '..'), 'fixture must serve this checkout');
    const { launchEdgeCdp, VIEWPORTS, sleep } = await load('cdp.mjs');
    const { getServerState, openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
    const { makeEntry, makeBook, createDefaultSeed } = await import('./entry-groups-fixtures.mjs');
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const seed = createDefaultSeed({
            characters: ['a', 'b'].map(name => ({ name, avatar: name + '.png', data: { name, extensions: {} } })),
            characterId: 0, selected_world_info: [],
            worldbooks: {
                A: makeBook([makeEntry(0, { comment: 'plain', content: 'editable' }),
                    makeEntry(1, { comment: 'TavernDB-ACU-WrapperStart', content: '<b>read only</b>', disable: true }),
                    makeEntry(2, { comment: 'other', content: 'second', disable: true })]),
                B: makeBook([makeEntry(0, { comment: 'flat' })]),
            },
            pluginSettings: { autoScanNewCharacters: false, syncGreetingTags: false, groups: [], assignments: {} },
            extraPluginSettingsKey: { worldbook_entry_groups: { nativeGroupingActive: true,
                books: { A: { groups: [{ id: 'g', name: 'First' }, { id: 'h', name: 'Second' }],
                    assignments: { 0: 'g', 1: 'g', 2: 'g' } } } } },
        });

        const wait = predicate => waitForCondition(cdp, predicate);
        await resetAndBoot(cdp, url, { seed, viewport: VIEWPORTS.mobile });
        await cdp.evalFn(() => {
            window.AutoCardUpdaterAPI = { exportTableAsJson() {}, importTableAsJson() {}, updateCell() {}, syncWorldbookEntries() {} };
        });
        await openManager(cdp);
        await cdp.clickSelector('[data-book="A"] .wbo-book-main');
        await wait(() => document.querySelector('[data-weg-preview-toggle="g"]')?.textContent === '1/2');
        const writes = async () => (await getServerState(url)).metrics.worldEditCalls.length;
        assert.equal(await writes(),0);
        await cdp.evalFn(() => {
            const control=document.querySelector('[data-weg-preview-toggle="g"]');
            control.click();
            const fake=control.cloneNode(true);
            control.after(fake);fake.click();fake.remove();
        });
        assert.equal(await writes(),0);
        await cdp.clickSelector('[data-weg-preview-toggle="g"]');
        await wait(() => document.querySelector('[data-weg-preview-toggle="g"]')?.textContent === '2/2');
        assert.equal(await writes(),1);
        assert.equal(Object.values((await getServerState(url)).worldbooks.A.entries).find(row=>String(row.uid)==='1').disable,true);
        assert.equal(await cdp.evalFn(()=>document.querySelector('[data-weg-readonly] [data-acc-enable]')),null);
        await cdp.clickSelector('#wbo-undo-banner .wbo-undo-banner-btn');
        await wait(() => document.querySelector('[data-weg-preview-toggle="g"]')?.textContent === '1/2');
        assert.equal(await writes(),2);
        await cdp.clickSelector('[data-weg-preview-toggle="g"]');
        await wait(() => document.querySelector('[data-weg-preview-toggle="g"]')?.textContent === '2/2');
        assert.equal(await writes(),3);
        assert.equal(await cdp.evalFn(async()=>{const {saveWorldbookEntryPatch}=await import('/scripts/extensions/third-party/worldbook-organizer/src/host.js');return (await saveWorldbookEntryPatch('A','2',{comment:'edited later'})).ok;}),true);
        await cdp.clickSelector('#wbo-undo-banner .wbo-undo-banner-btn');
        await sleep(150);
        assert.equal(await writes(),4,'stale undo must not touch a later edited UID');
        await cdp.clickSelector('[data-weg-preview-group="g"]');
        await wait(() => document.querySelector('[data-acc-uid="0"]').style.display==='none');
        await cdp.evalFn(() => {
            const sort=document.querySelector('[data-acc-sort]');
            sort.value='title';sort.dispatchEvent(new Event('change',{bubbles:true}));
        });
        await wait(() => !document.querySelector('[data-weg-preview-group]'));
        assert.equal(await cdp.evalFn(() => [...document.querySelectorAll('.wbo-acc-list > [data-acc-uid]')].every(row=>!row.style.order&&!row.style.display)),true);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-weg-readonly] [data-weg-read-uid="1"]'))),true);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-acc-extra="open-entry-groups"]'))),true);
        assert.equal(await writes(),4);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
