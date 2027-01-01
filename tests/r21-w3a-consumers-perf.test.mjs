import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createWorldbookHTMLListRenderer, createWorldbookListQueue } from '../src/worldbook-picker-list.js';
import { saveSettings, emitBridgeEvent, flushSettingsUpdatedBroadcast, characterBindingSnapshot, sameCharacterBindingSnapshot, restoreUnboundCharacterWorldbook } from '../src/host.js';

test('R21 W3a save bursts retain host persistence, deduplicate only settings broadcasts', async (t) => {
    const prior = { window: globalThis.window, SillyTavern: globalThis.SillyTavern };
    t.after(() => { for (const [key, val] of Object.entries(prior)) {
        if (val === undefined) delete globalThis[key]; else globalThis[key] = val;
    } });
    const events = [];
    let saves = 0;
    globalThis.window = new EventTarget();
    globalThis.SillyTavern = { getContext: () => ({ saveSettingsDebounced: () => saves++ }) };
    window.addEventListener('wbo:settings-updated', ev => events.push(ev.detail));
    window.addEventListener('wbo:other', ev => events.push(ev.detail));
    for (let i=0;i<20;i++) saveSettings();
    emitBridgeEvent('wbo:settings-updated', { reason:'theme', value:1 });
    emitBridgeEvent('wbo:settings-updated', { reason:'theme', value:2 });
    assert.equal(saves,20);
    assert.deepEqual(events,[]);
    emitBridgeEvent('wbo:other',{ immediate:true });
    assert.deepEqual(events,[{ immediate:true }]);
    await Promise.resolve();
    assert.deepEqual(events,[{immediate:true},{reason:'save'},{reason:'theme',value:2}]);
    saveSettings(); flushSettingsUpdatedBroadcast();
    await Promise.resolve();
    assert.equal(events.length,4);
});

function frames() {
    let id = 0;
    const pending = new Map();
    return {
        runtime: { requestAnimationFrame(fn){pending.set(++id,fn);return id;}, cancelAnimationFrame(id){pending.delete(id);} },
        pending, tick(){const jobs=[...pending.values()];pending.clear();for(const fn of jobs)fn();}
    };
}
test('R21 W3a multi-consumer queue shares a bounded frame budget and cancels stale jobs', () => {
    const f=frames(), q=createWorldbookListQueue({batchSize:48,runtime:f.runtime});
    let rendered=0;
    const a=Array.from({length:150},(_,i)=>i);
    q.enqueue('a',a,{append:rows=>rendered+=rows.length});
    q.enqueue('b',a,{append:rows=>rendered+=rows.length});
    f.tick(); assert.equal(rendered,48);
    q.cancel('a'); const before=rendered; f.tick(); assert.equal(rendered-before,48);
    q.cancelAll(); f.tick(); assert.equal(q.pending,0); assert.equal(f.pending.size,0);
});
test('R21 W3a HTML consumer: first 40 of 5000, bounded tail, live selection and close cancellation', () => {
    const f=frames(), renderer=createWorldbookHTMLListRenderer({firstBatch:40,batchSize:60,runtime:f.runtime});
    const selected=new Set(), render=id=>'<i data-id="'+id+'" data-selected="'+selected.has(id)+'"></i>';
    const rows=Array.from({length:5000},(_,i)=>i);
    const first=renderer.chunkHtml(rows.slice(0,25),render)+renderer.chunkHtml(rows.slice(25),render);
    assert.equal((first.match(/data-id=/g)||[]).length,40);
    const chunks=[];
    const marker={isConnected:true,getAttribute:()=>0,insertAdjacentHTML(pos,html){assert.equal(pos,'beforebegin');chunks.push(html);},remove(){this.isConnected=false;}};
    renderer.mount({isConnected:true,querySelectorAll:()=>[marker]});
    selected.add(40);f.tick();
    assert.equal((chunks.join('').match(/data-id=/g)||[]).length,60);
    assert.match(chunks.join(''),/data-id="40" data-selected="true"/);
    renderer.cancel(); const n=chunks.length;f.tick();
    assert.equal(chunks.length,n);assert.equal(renderer.pending,false);assert.equal(f.pending.size,0);
});
test('R21 W3a unbind undo checks complete ordered binding snapshot, not just primary', async () => {
    const before=characterBindingSnapshot({primary:'主书',extraBooks:['甲','乙','甲','主书']});
    assert.deepEqual(before,{primary:'主书',extraBooks:['甲','乙']});
    assert.equal(sameCharacterBindingSnapshot(before,{primary:'主书',extraBooks:['乙','甲']}),false);
    assert.equal(sameCharacterBindingSnapshot(before,{primary:'新书',extraBooks:['甲','乙']}),false);
    assert.equal(sameCharacterBindingSnapshot(before,{primary:'主书',extraBooks:['甲','乙']}),true);
    assert.equal((await restoreUnboundCharacterWorldbook(null,{})).stale,true);
});
test('R21 W3a primary undo refuses changed extra binding before any host write, restores unchanged', async t => {
    const avatar='undo-character.png';
    const context={characters:[{avatar,shallow:true}],getWorldInfoNames:()=>['原书','甲','乙']};
    const prev=globalThis.SillyTavern;
    globalThis.SillyTavern={getContext:()=>context};
    t.after(()=>{if(prev===undefined)delete globalThis.SillyTavern;else globalThis.SillyTavern=prev;});
    let extras=['甲','乙'], primary='', writes=0;
    t.mock.method(globalThis,'fetch',async(url,options)=>{
        if(url==='/api/characters/get')return Response.json({avatar,data:{extensions:{world:primary,extraBooks:extras}}});
        if(url==='/api/characters/merge-attributes'){
            writes++;primary=JSON.parse(options.body).data.extensions.world;
            return new Response(null,{status:200});
        }
        throw new Error('unexpected endpoint '+url);
    });
    const record={avatar,kind:'primary',worldName:'原书',before:{primary:'原书',extraBooks:['甲']},after:{primary:'',extraBooks:['甲']}};
    const stale=await restoreUnboundCharacterWorldbook(record,{});
    assert.equal(stale.stale,true);assert.equal(writes,0);
    extras=['甲'];
    const restored=await restoreUnboundCharacterWorldbook(record,{});
    assert.equal(restored.ok,true);assert.equal(writes,1);assert.equal(primary,'原书');
});
test('R21 W3a shared renderer real Chromium: grouped tails, live checkbox state, rapid switch and close', {skip:process.env.WBO_W3A_BROWSER!=='1'}, async () => {
    const require=createRequire(import.meta.url);
    const {chromium}=process.env.WBO_PLAYWRIGHT?await import(process.env.WBO_PLAYWRIGHT):require('playwright');
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']});
    try {
        for(const width of [390,1280]){
            const page=await browser.newPage({viewport:{width,height:844},hasTouch:width===390,isMobile:width===390});
            await page.route('**/*',async route=>{
                const p=new URL(route.request().url()).pathname;
                if(p==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="list"></div>'});
                if(p==='/src/worldbook-picker-list.js')return route.fulfill({contentType:'text/javascript',body:await readFile(new URL('../src/worldbook-picker-list.js',import.meta.url))});
                return route.abort();
            });
            await page.goto('http://fixture.local/');
            const result=await page.evaluate(async()=>{
                const {createWorldbookHTMLListRenderer}=await import('/src/worldbook-picker-list.js');
                const list=document.querySelector('#list'), selected=new Set();
                const r=createWorldbookHTMLListRenderer({firstBatch:40,batchSize:60});
                const rows=Array.from({length:500},(_,i)=>i);
                const row=i=>'<label data-id="'+i+'"><input type="checkbox" '+(selected.has(i)?'checked':'')+'>'+i+'</label>';
                const draw=(ids)=>{r.reset();list.innerHTML='<section>'+r.chunkHtml(ids.slice(0,25),row)+'</section><section>'+r.chunkHtml(ids.slice(25),row)+'</section>';r.mount(list);};
                draw(rows);
                const first=list.querySelectorAll('label').length;
                selected.add(450);
                await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                const next=list.querySelectorAll('label').length;
                draw([450,451,452]);
                const checked=list.querySelector('[data-id="450"] input').checked;
                await new Promise(resolve=>setTimeout(resolve,100));
                const final=list.querySelectorAll('label').length;
                draw(rows);r.cancel();list.replaceChildren();
                await new Promise(resolve=>setTimeout(resolve,100));
                return {first,next,checked,final,closed:list.children.length,pending:r.pending};
            });
            assert.equal(result.first,40);assert(result.next>40&&result.next<=160);assert.equal(result.checked,true);
            assert.equal(result.final,3);assert.equal(result.closed,0);assert.equal(result.pending,false);
            await page.close();
        }
    } finally {await browser.close();}
});
