import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
const load = name => import(pathToFileURL(resolve(process.env.WBO_E2E_SUITE, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

for (const mobile of [true,false]) test('R16 settings switch preserves classification and flushes editor '+mobile,async t=>{
    const server = createMockStServer();
    const base = await server.start();
    t.after(()=>server.stop());
    const cdp = await launchEdgeCdp();
    t.after(()=>cdp.close());
    const names=Array.from({length:212},(_,i)=>'样本'+i);
    const seed=createDefaultSeed({worldbooks:Object.fromEntries(names.map(name=>[name,{entries:{}}])),
        selected_world_info:names.slice(0,4),pluginSettings:{autoScanNewCharacters:false,dropdownGroupFilterMode:'external',
            editorHiddenGroupIds:[],globalHiddenGroupIds:[],showCharBooks:true,hideCharBooksByDefault:false,
            groups:[{id:'grp_1',name:'分组'}],assignments:{样本1:'grp_1'}}});
    await resetAndBoot(cdp,base,{query:mobile?'mobile=1':'',viewport:mobile?VIEWPORTS.mobile:VIEWPORTS.desktop,seed});
    const result=await cdp.evalFn(async mobile=>{
        const path='/scripts/extensions/third-party/worldbook-organizer/src/';
        const nf=await import(path+'native-filter.js');
        const panel=await import(path+'panel-settings.js');
        const q=sel=>document.querySelector(sel);
        q('#WorldInfo').classList.remove('closedDrawer');
        panel.openSettingsModal();
        q('[data-settings-tab="worldbook"]').click();
        const classification=nf._latestClassification;
        const editor=q('#world_editor_select');
        const global=q('#world_info');
        const inst=jQuery(editor).data('select2');
        const first=editor.options[1];
        let changes=0;
        global.addEventListener('change',()=>changes++);
        editor.addEventListener('change',()=>changes++);
        const trigger=()=>q('#wbo-ext-editor-group-trigger');
        trigger().click();
        const open=!!q('.wbo-ext-group-popover');
        const modes=[];
        for(const mode of ['inline','external']){
            const start=performance.now();
            q('[data-setting-seg="dropdownGroupFilterMode"] [data-setting-seg-val="'+mode+'"]').click();
            const ms=performance.now()-start;
            await new Promise(requestAnimationFrame);
            modes.push({ms,same:nf._latestClassification===classification,external:!!trigger(),closed:!q('.wbo-ext-group-popover'),
                stable:editor.options[1]===first && inst===jQuery(editor).data('select2'),active:global.selectedOptions.length});
        }
        nf.ensureEditorOptionAttached('样本1');
        if (mobile) q('#wbo-mobile-editor-trigger').click();
        else jQuery(editor).select2('open');
        await new Promise(r=>setTimeout(r,120));
        const reopened=mobile?!!q('#wbo-mp-list'):inst.isOpen();
        return {open,modes,reopened,changes};
    },mobile);
    t.diagnostic(JSON.stringify(result));
    assert.ok(result.open && result.reopened);
    assert.equal(result.changes,0);
    for (const [i,item] of result.modes.entries()){
        assert.ok(item.same && item.closed && item.stable);
        assert.equal(item.external,!!i);
        assert.equal(item.active,4);
    }
    assert.deepEqual(cdp.getErrors().runtimeErrors,[]);
});
