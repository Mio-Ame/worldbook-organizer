import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getActiveGlobalWorldSet, copyTextToClipboard } from '../src/host.js';
import { createLazyImportInterceptor } from '../src/import-organizer.js';
import { createSharedThemeObserver } from '../src/core/theme-observer.js';
import { createManagerRowQueue } from '../src/manager-row-queue.js';
import { bindPickerImeSearch } from '../src/search-input-helper.js';
import { attachFoldGestureTrace, setDiagnosticCaptureEnabled } from '../src/core/diag-proxy.js';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');

test('R22 empty selectedOptions is authoritative even on a large select; never queries all options if API exists', t => {
    const old=globalThis.document;
    let reads=0;
    const sel={selectedOptions:[],querySelectorAll(){reads++;throw Error('full scan');}};
    globalThis.document={getElementById:()=>sel};
    t.after(()=>{if(old===undefined)delete globalThis.document;else globalThis.document=old;});
    assert.deepEqual([...getActiveGlobalWorldSet()],[]);
    sel.selectedOptions=[{value:'42',textContent:'  Test  '},{value:'',textContent:'placeholder'}];
    assert.deepEqual([...getActiveGlobalWorldSet()],['Test']);assert.equal(reads,0);
});
test('R22 modern clipboard only reports successful write; absent and denied are false',async t=>{
    const previous=Object.getOwnPropertyDescriptor(globalThis,'navigator');t.after(()=>{if(previous)Object.defineProperty(globalThis,'navigator',previous);else delete globalThis.navigator;});
    const assign=value=>Object.defineProperty(globalThis,'navigator',{configurable:true,value});
    assign({});assert.equal(await copyTextToClipboard('x'),false);
    const writes=[];assign({clipboard:{writeText:async text=>writes.push(text)}});assert.equal(await copyTextToClipboard('hello'),true);assert.deepEqual(writes,['hello']);
    assign({clipboard:{writeText:async()=>{throw Error('denied');}}});assert.equal(await copyTextToClipboard('x'),false);
});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
function fileEventFixture(kind='world'){
    class Transfer {constructor(){this.files=[];this.items={add:f=>this.files.push(f)};}}
    class Drop extends Event{constructor(type,options){super(type,options);this.dataTransfer=options.dataTransfer;}}
    const input=new EventTarget();input.isConnected=true;input.files=[{name:'first.json'}];
    const event={target:input,dataTransfer:{files:input.files},preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;}};
    let forwards=0;
    input.addEventListener(kind==='drop'?'drop':'change',()=>forwards++);
    return {input,event,runtime:{DataTransfer:Transfer,DragEvent:Drop,Event},forwards:()=>forwards};
}
test('R22 cold import protection synchronously stops native dispatch, module rejection replays original File[] exactly once',async()=>{
    for(const kind of ['world','character','drop']){
        const f=fileEventFixture(kind),load=deferred(),errors=[],tracks=[];
        const p=createLazyImportInterceptor({load:()=>load.promise,peek:()=>null,enabled:()=>true,track:files=>tracks.push(files[0].name),report:e=>errors.push(e),runtime:f.runtime});
        const task=p.capture(f.event,kind);
        assert.equal(f.event.prevented,true);assert.equal(f.event.stopped,true);assert.equal(f.forwards(),0);
        f.input.files=[{name:'later.json'}];
        load.reject(Error('network failed'));await task;
        assert.equal(f.forwards(),1);assert.equal(errors.length,1);
        if(kind==='world')assert.deepEqual(tracks,['first.json']);
        if(kind!=='drop')assert.equal(f.input.files[0].name,'first.json');
    }
});
test('R22 protection OFF leaves native import untouched but importOrganize independently tracks; no replay after an intercepted decision',async()=>{
    const f=fileEventFixture();let enabled=false,loads=0,tracked=0,handled=0;
    const p=createLazyImportInterceptor({load:async()=>{loads++;return {world:{handleChange:async()=>{handled++;return {intercepted:true,action:'canceled'};}}};},peek:()=>null,enabled:()=>enabled,track:()=>tracked++,runtime:f.runtime});
    await p.capture(f.event,'world');assert.equal(tracked,1);assert.equal(loads,0);assert.equal(f.event.prevented,undefined);
    enabled=true;await p.capture(f.event,'world');assert.equal(tracked,2);assert.equal(handled,1);assert.equal(f.forwards(),0);
});
test('R22 loaded protector runs in original synchronous dispatch; no unsupported cold event is swallowed',async()=>{
    const f=fileEventFixture();let calls=0;
    const api={world:{handleChange:event=>{calls++;event.stopImmediatePropagation();return Promise.resolve({intercepted:true});}}};
    const p=createLazyImportInterceptor({peek:()=>api,enabled:()=>true,runtime:f.runtime});
    p.capture(f.event,'world');assert.equal(calls,1);assert.equal(f.event.stopped,true);
    const other=fileEventFixture(), cold=createLazyImportInterceptor({peek:()=>null,load:()=>{throw Error('not called');},enabled:()=>true,runtime:{}});
    cold.capture(other.event,'world');assert.equal(other.event.prevented,undefined);assert.equal(other.event.stopped,undefined);
});
test('R22 shared head observation keeps exact options and dispatches by owner; final disposal releases observers',t=>{
    const prev=globalThis.MutationObserver;const instances=[];
    class Fake{constructor(cb){this.cb=cb;this.targets=new Map();instances.push(this);}observe(node,options){this.targets.set(node,options);}disconnect(){this.targets.clear();}takeRecords(){return [];}}
    globalThis.MutationObserver=Fake;t.after(()=>{globalThis.MutationObserver=prev;});
    const doc={},head={},style={parentElement:head},first=[],second=[];
    const a=createSharedThemeObserver(records=>first.push(...records),doc),b=createSharedThemeObserver(records=>second.push(...records),doc);
    a.observe(head,{childList:true,subtree:true,attributes:true,attributeFilter:['href','disabled','media']});
    b.observe(head,{childList:true,subtree:true,characterData:true});
    assert.equal(instances.length,2);
    assert.equal(instances[0].targets.get(head).characterData,undefined);
    assert.equal(instances[1].targets.get(head).attributes,undefined);
    instances[0].cb([{target:head,type:'childList'},{target:style,type:'attributes',attributeName:'href'}]);
    instances[1].cb([{target:head,type:'childList'},{target:style,type:'characterData'}]);
    assert.equal(first.length,2);assert.equal(second.length,2);a.disconnect();assert.equal(instances[0].targets.size,0);assert.equal(instances[1].targets.size,1);b.disconnect();assert.equal(instances[1].targets.size,0);
});
test('R22 offline group first batch is rendered before exactly one mount, later batches share snapshot provider',()=>{
    const tasks=[],runtime={requestAnimationFrame:f=>(tasks.push(f),tasks.length),requestIdleCallback:f=>(tasks.push(f),tasks.length)};
    const q=createManagerRowQueue({firstRows:2,chunkSize:3,runtime});let mounts=0,reads=0;
    const parent={isConnected:true,getAttribute:()=> 'g',querySelectorAll:()=>[body],appendChild(node){assert.equal(node.innerHTML,'12');node.isConnected=true;node.parentElement=this;mounts++;}};
    const body={isConnected:false,closest:()=>parent,classList:{add(){},remove(){}},attrs:new Map(),setAttribute(k,v){this.attrs.set(k,v);},getAttribute(k){return this.attrs.get(k);},removeAttribute(k){this.attrs.delete(k);},insertAdjacentHTML(_,html){this.innerHTML+=html;}};
    let snapshot;const readSnapshot=()=>snapshot??=(++reads,{activeGlobals:new Set()});
    q.expandGroup('g',[1,2,3,4,5,6,7],body,null,(items,_,state)=>{assert.equal(state,snapshot);return items.join('');},{parent,snapshot:readSnapshot});
    assert.equal(mounts,1);while(tasks.length)tasks.shift()();
    assert.equal(body.innerHTML,'1234567');assert.equal(reads,1);
});
test('R22 IME picker clear affordance updates at initialization and raw input without committing composition',async()=>{
    const clear=new EventTarget();clear.hidden=true;
    const input=new EventTarget();input.value='initial';input.parentElement={querySelector:()=>clear};
    const changes=[];const ac=new AbortController();const binding=bindPickerImeSearch(input,value=>changes.push(value),{delay:10,signal:ac.signal});
    assert.equal(clear.hidden,false);input.dispatchEvent(new Event('compositionstart'));input.value='';input.dispatchEvent(new Event('input'));assert.equal(clear.hidden,true);assert.deepEqual(changes,[]);
    input.value='中文';input.dispatchEvent(new Event('input'));assert.equal(clear.hidden,false);input.dispatchEvent(new Event('compositionend'));
    await new Promise(r=>setTimeout(r,35));assert.deepEqual(changes,['中文']);binding.reset('');assert.equal(clear.hidden,true);ac.abort();
});
test('R22 diagnostic OFF manager registers no raw trace listeners',()=>{
    setDiagnosticCaptureEnabled(false);let installed=0;
    const container={addEventListener(){installed++;}};
    const dispose=attachFoldGestureTrace(container,{panel:'manager'});
    assert.equal(installed,0);dispose();assert.equal(installed,0);
});
test('R22 fold light path leaves ordinary UI mutation and invalidation untouched; same-gen render revision and input contracts present',()=>{
    const src=read('index.js');const light=src.slice(src.indexOf('if (foldOnly)'),src.indexOf('markManagerRenderRevision();',src.indexOf('if (foldOnly)')));
    assert.match(light,/120/);assert.match(light,/return;/);assert.doesNotMatch(light,/syncNativeEnhancement|invalidateScriptTreesCache|syncCrumbPersistence|getSettings\(/);
    assert.match(read('src/panel-manager.js'),/onMutation\(\{ save: true, foldOnly: true \}\)/);
    assert.match(read('src/panel-manager-list.js'),/managerRenderRevision \?\? orderedSections\.map/);
    assert.match(read('src/panel-manager-list.js'),/getManagerSelectionRevision\(\)/);
});
