import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
const load = name => import(pathToFileURL(resolve(process.env.WBO_E2E_SUITE, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
import {createDefaultSeed,makeBook,makeEntry} from './entry-groups-fixtures.mjs';
const { openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

test('R16 entry grouping keeps one option and protects a dirty book across cancel, confirm, refresh, reopen',async t=>{
    const server=createMockStServer();
    const base=await server.start();
    t.after(()=>server.stop());
    const cdp=await launchEdgeCdp();
    t.after(()=>cdp.close());
    const books=Array.from({length:212},(_,i)=>'目录'+String(i).padStart(3,'0'));
    const seed=createDefaultSeed({
        worldbooks:Object.fromEntries(books.map(name=>[name,makeBook([makeEntry(0,{comment:name})])])),
        pluginSettings:{groups:[{id:'grp_1',name:'目录组'}],assignments:Object.fromEntries(books.map(n=>[n,'grp_1']))},
    });
    await resetAndBoot(cdp,base,{seed,viewport:VIEWPORTS.desktop});
    await openManager(cdp);
    const parent='.wbo-book-item[data-book="目录000"]';
    await cdp.clickSelector(parent+' .wbo-book-main');
    const open=async()=>{
        await cdp.clickSelector(parent+' [data-acc-extra="open-entry-groups"]');
        await waitForCondition(cdp,()=>document.querySelector('[data-weg-entry-row="0"]') && !document.querySelector('.weg-modal-backdrop').hidden);
    };
    const check=async name=>{
        const state=await cdp.evalFn(()=>{
            const sel=document.querySelector('#weg-book-select');
            return [sel.value,sel.options.length,sel.nextElementSibling.title];
        });
        assert.deepEqual(state,[name,1,name]);
    };
    const pick=async()=>{
        await cdp.clickSelector('.weg-book-bar .wbo-popup-select-trigger');
        await waitForCondition(cdp,()=>!!document.querySelector('[data-pop-pill="grp_1"]'));
        await cdp.clickSelector('[data-pop-pill="grp_1"]');
        await waitForCondition(cdp,()=>!!document.querySelector('[data-pop-val="目录211"]'));
        await cdp.clickSelector('[data-pop-val="目录211"]');
        await waitForCondition(cdp,()=>!!document.querySelector('#weg-discard-stay-btn'));
    };
    await open();
    await check(books[0]);
    await cdp.clickSelector('[data-weg-entry-row="0"]');
    await waitForCondition(cdp,()=>!!document.querySelector('[data-weg-acc-field="comment"]'));
    await cdp.evalFn(()=>{
        const input=document.querySelector('[data-weg-acc-field="comment"]');
        input.value='草稿';
        input.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await waitForCondition(cdp,()=>!!document.querySelector('[data-weg-acc-field="status"].is-dirty'));
    const mode = await cdp.evalFn(() => {
        const list = document.querySelector('#weg-body');
        const row = list.querySelector('[data-weg-entry-row="0"]');
        const editor = document.querySelector('[data-weg-acc-field="comment"]');
        const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
        let rebuilds = 0;
        Object.defineProperty(list, 'innerHTML', { ...descriptor, set(html) {
            rebuilds++;
            descriptor.set.call(this, html);
        } });
        const observer = new MutationObserver(() => {});
        observer.observe(list, { childList:true, subtree:true });
        const start = performance.now();
        document.querySelector('.weg-batch-toggle').click();
        const elapsed = performance.now() - start;
        row.querySelector('.weg-entry-main').click();
        const selected = list.classList.contains('is-batch-mode') && row.classList.contains('is-batch-selected');
        document.querySelector('[data-weg-footer-action="exit-batch"]').click();
        const writes = observer.takeRecords().length;
        observer.disconnect();
        delete list.innerHTML;
        if (rebuilds !== 0) throw new Error('batch innerHTML writes: ' + rebuilds);
        return { elapsed, writes, selected, kept:editor.isConnected && editor.value === '草稿',
            stale:list.querySelectorAll('.is-batch-selected, .weg-checkbox, [data-weg-group-batch]:checked, [data-weg-group-batch]:indeterminate').length };
    });
    t.diagnostic(JSON.stringify(mode));
    assert.deepEqual({...mode,elapsed:0},{elapsed:0,writes:0,selected:true,kept:true,stale:0});
    await pick();
    await check(books[0]);
    await cdp.clickSelector('#weg-discard-stay-btn');
    assert.equal(await cdp.evalFn(()=>document.querySelector('[data-weg-acc-field="comment"]').value),'草稿');
    await check(books[0]);
    await pick();
    await cdp.clickSelector('#weg-discard-drop-btn');
    await waitForCondition(cdp,()=>document.querySelector('#weg-book-select').value==='目录211' && document.querySelector('[data-weg-entry-row="0"]'));
    await check(books[211]);
    await cdp.clickSelector('#weg-btn-refresh');
    await waitForCondition(cdp,()=>document.querySelector('[data-weg-entry-row="0"]')?.textContent.includes('目录211'));
    await check(books[211]);
    await cdp.clickSelector('#weg-btn-close');
    await open();
    await check(books[0]);
    assert.deepEqual(cdp.getErrors().runtimeErrors,[]);
});
