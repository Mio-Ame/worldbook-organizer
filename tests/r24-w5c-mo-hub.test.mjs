import test from 'node:test';
import assert from 'node:assert/strict';
import { createSharedThemeObserver } from '../src/core/theme-observer.js';

function fixture(t) {
    const original = globalThis.MutationObserver;
    const instances = [];
    class Fake {
        constructor(callback) { this.callback = callback; this.targets = new Map(); this.pending = []; instances.push(this); }
        observe(target, options) { this.targets.set(target, {...options}); }
        disconnect() { this.targets.clear(); this.pending.length = 0; }
        takeRecords() { return this.pending.splice(0); }
        emit(...records) { this.callback(records); }
    }
    globalThis.MutationObserver = Fake;
    t.after(() => { globalThis.MutationObserver = original; });
    const doc = {}, a = {ownerDocument:doc}, b = {ownerDocument:doc};
    const attr = (target, attributeName) => ({type:'attributes',target,attributeName});
    const child = target => ({type:'childList',target});
    const live = () => instances.filter(o=>o.targets.size);
    return {instances,doc,a,b,attr,child,live};
}
const tick = () => new Promise(resolve=>queueMicrotask(resolve));

test('W5C exact A1/A2 pools, equivalent option order and direct target isolation', t => {
    const {instances,doc,a,b,attr,live}=fixture(t);
    const seen=[[],[],[],[]], subs=seen.map(records=>createSharedThemeObserver(rs=>records.push(...rs),doc));
    assert.equal(instances.length,0,'unobserved handles are zero physical allocations');
    subs[0].observe(a,{attributes:true,attributeFilter:['class']});
    subs[1].observe(a,{attributes:true,attributeFilter:['class','style']});
    subs[2].observe(a,{attributeFilter:['style','class','style'],subtree:false});
    subs[3].observe(b,{attributes:true,attributeFilter:['class']});
    assert.equal(live().length,2);
    assert.deepEqual(instances[0].targets.get(a).attributeFilter,['class']);
    assert.deepEqual(instances[1].targets.get(a).attributeFilter,['class','style']);
    instances[0].emit(attr(a,'class'),attr(b,'class'));
    instances[1].emit(attr(a,'style'));
    assert.deepEqual(seen.map(arr=>arr.length),[1,1,1,1]);
    assert.equal(seen[0][0].target,a);assert.equal(seen[3][0].target,b);
    subs[1].disconnect();assert.equal(live().length,2);
    subs[2].disconnect();assert.equal(live().length,1);
    subs[0].disconnect();assert.deepEqual([...live()[0].targets.keys()],[b]);
    subs[3].disconnect();assert.equal(live().length,0);
});

test('W5C exact subtree target: detached native records keep their owner and never leak into direct scope',t=>{
    const {instances,doc,a,b,child,live}=fixture(t);
    const seen=[[],[],[]], subs=seen.map(items=>createSharedThemeObserver(rs=>items.push(...rs),doc));
    subs[0].observe(a,{childList:true,subtree:true});
    subs[1].observe(b,{childList:true,subtree:true});
    subs[2].observe(a,{childList:true});
    assert.equal(live().length,3);
    const detached={parentNode:null};
    instances[0].emit(child(detached));
    instances[2].emit(child(a),child(detached));
    assert.deepEqual(seen.map(items=>items.length),[1,0,1]);
    for(const sub of subs) sub.disconnect();assert.equal(live().length,0);
});

test('W5C takeRecords, new subscription and changed options retain other owners without synchronous reentry',async t=>{
    const {instances,doc,a,b,attr,live}=fixture(t);
    const first=[],second=[],third=[];
    const x=createSharedThemeObserver(rs=>first.push(...rs),doc),y=createSharedThemeObserver(rs=>second.push(...rs),doc),z=createSharedThemeObserver(rs=>third.push(...rs),doc);
    const opt={attributes:true,attributeFilter:['class']};
    x.observe(a,opt);y.observe(a,opt);x.observe(b,opt);
    const r1=attr(a,'class'),r2=attr(b,'class');instances[0].pending.push(r1,r2);
    assert.deepEqual(x.takeRecords(),[r1,r2]);assert.deepEqual(first,[]);assert.deepEqual(second,[]);
    z.observe(a,opt);
    await tick();assert.deepEqual(second,[r1]);assert.deepEqual(third,[]);
    const old=attr(a,'class'),other=attr(b,'class');instances[0].pending.push(old,other);
    x.observe(a,{attributes:true,attributeFilter:['style']});
    assert.deepEqual(x.takeRecords(),[other],'old rebound registration drained, other target still present');
    await tick();assert.deepEqual(second,[r1,old]);assert.deepEqual(third,[old]);
    instances[1].emit(attr(a,'style'));assert.equal(first.length,1);
    x.disconnect();y.disconnect();z.disconnect();assert.equal(live().length,0);
    x.observe(b,opt);assert.equal(live().length,1,'disconnected logical handles can safely rebind');x.disconnect();assert.equal(live().length,0);
});

test('W5C callback exception and disconnect before delivery cannot lose or replay other owners pending records',async t=>{
    const {instances,doc,a,b,child,live}=fixture(t);
    const logs=[],prev=console.error;console.error=(...args)=>logs.push(args);t.after(()=>{console.error=prev;});
    const results=[];
    const bad=createSharedThemeObserver(()=>{throw Error('fixture failure');},doc);
    const good=createSharedThemeObserver(rs=>results.push(...rs),doc);
    bad.observe(a,{childList:true});good.observe(a,{childList:true});good.observe(b,{childList:true});
    instances[0].emit(child(a));assert.equal(logs.length,1);assert.equal(results.length,1);
    instances[0].pending.push(child(a));instances[1].pending.push(child(b));bad.disconnect();assert.equal(live().length,2);
    instances[1].emit(...instances[1].takeRecords());await tick();
    assert.equal(results.length,3);good.disconnect();assert.equal(live().length,0);
    await tick();assert.equal(logs.length,1);
});
