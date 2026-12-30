import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
const load = name => import(pathToFileURL(resolve(process.env.WBO_E2E_SUITE, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

for (const mobile of [true,false]) test('R16 editor priority and unique current row '+(mobile?'mobile':'desktop'),async t=>{
    const server = createMockStServer();
    const base = await server.start();
    t.after(()=>server.stop());
    const cdp = await launchEdgeCdp();
    t.after(()=>cdp.close());
    for (const [n,hidden,edit] of [[2,false,'跨组'],[3,true,'跨组'],[1,false,'组内'],[2,false,'甲'],[3,false,'角色'],[3,false,'乙']]) {
        const globals = ['甲','乙','丙'].slice(0,n);
        const names = ['角色',...globals,'跨组','组内','末行'];
        const seed = createDefaultSeed({
            characters:[{avatar:'fixture.png',name:'测试角色',data:{name:'测试角色',extensions:{world:'角色'}}}],
            characterId:0, selected_world_info:globals,
            worldbooks:Object.fromEntries(names.map(name=>[name,{entries:{}}])),
            pluginSettings:{autoScanNewCharacters:false,showNativeOptgroups:true,showCharBooks:true,hideCharBooksByDefault:false,
                globalHiddenGroupIds:[],editorHiddenGroupIds:[],pinCurrentChatCharBookInEditor:true,
                dropdownGroupFilterMode:'external',externalEditorGroupId:'grp_1',
                groups:[{id:'grp_1',name:'分组甲'},{id:'grp_2',name:'来源组'}],
                assignments:{组内:'grp_1',末行:'grp_1',跨组:'grp_2'}},
        });
        await resetAndBoot(cdp,base,{query:mobile?'mobile=1':'',viewport:mobile?VIEWPORTS.mobile:VIEWPORTS.desktop,seed});
        const r = await cdp.evalFn(async (mobile,hidden,edit)=>{
            const q = s=>document.querySelector(s);
            const path='/scripts/extensions/third-party/worldbook-organizer/src/';
            const nf=await import(path+'native-filter.js');
            const settings=(await import(path+'host.js')).getSettings();
            q('#WorldInfo').classList.remove('closedDrawer');
            const select=q('#world_editor_select');
            const opt=[...select.options].find(o=>o.textContent.trim()===edit);
            select.value=opt.value;
            select.dispatchEvent(new Event('change',{bubbles:true}));
            if (hidden) settings.editorHiddenGroupIds=['grp_2'];
            nf.applyAllNativeWorldFilters(nf._latestClassification,settings,{force:true});
            const original = document.querySelector;
            let globalReads = 0;
            document.querySelector = function(selector) {
                if (selector.includes('[data-mp-pill]') && selector.includes('.is-active')) globalReads++;
                return original.call(this, selector);
            };
            if (mobile) q('#wbo-mobile-editor-trigger').click();
            else jQuery(select).select2('open');
            const wait=()=>new Promise(resolve=>setTimeout(resolve,120));
            await wait();
            const list=mobile?q('#wbo-mp-list'):jQuery(select).data('select2').$dropdown[0].querySelector('.select2-results__options');
            const read=()=>[...list.querySelectorAll(mobile?'[data-mp-world]':'.wbo-s2-item[data-wbo-world]')].filter(el=>el.getClientRects().length).map(el=>{
                const row=el.closest('.wbo-mp-row,li');
                return [el.dataset.mpWorld||el.dataset.wboWorld,row.querySelectorAll('[data-wbo-editing-badge]').length,row.textContent.includes('来源组')];
            });
            const before=read();
            const fold=list.querySelector('[data-mp-globals-sec] button,li[data-wbo-mirror-sig] .select2-results__group');
            if (fold && fold.getAttribute('aria-expanded')!=='true') {fold.click();await wait();}
            nf.setCurrentlyEditingWorld(edit);
            document.querySelector = original;
            return {globalReads,height:list.clientHeight,before,rows:read(),head:!!fold,selected:select.selectedOptions[0]?.textContent};
        },mobile,hidden,edit);
        t.diagnostic(JSON.stringify({n,edit,...r}));
        assert.equal(r.globalReads,0);
        assert.ok(r.height > 0);
        const namesShown=r.rows.map(row=>row[0]);
        assert.equal(namesShown[0],'角色');
        assert.equal(new Set(namesShown).size,namesShown.length);
        assert.ok(namesShown.includes('组内'));
        assert.deepEqual(r.rows.filter(row=>row[1]).map(row=>row.slice(0,2)),[[edit,1]]);
        if(n<3) assert.deepEqual(namesShown.slice(1,1+n).sort(),[...globals].sort());
        else { assert.ok(r.head); assert.equal(namesShown.filter(name=>globals.includes(name)).length,n); }
        if(edit==='跨组') {
            assert.ok(r.rows.find(row=>row[0]===edit)[2]);
            assert.equal(namesShown.indexOf(edit),1+namesShown.filter(name=>globals.includes(name)).length);
        }
    }
    assert.deepEqual(cdp.getErrors().runtimeErrors,[]);
});
