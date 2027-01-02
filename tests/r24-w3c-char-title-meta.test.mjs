import test from 'node:test';
import assert from 'node:assert/strict';
import { dropdownTitleMeta } from '../src/native-filter/runtime-state.js';
import { createViewScrollMemory } from '../src/native-filter/drilldown-controller.js';

test('R24-4 real classification metadata has one subtitle contract across modes', () => {
    const bound = { realName:'book.json', primaryTitle:'角色', subtitle:'book.json', isCharBound:true };
    const alias = { ...bound, primaryTitle:'别名', alias:'别名' };
    assert.deepEqual(dropdownTitleMeta(bound,{charBookTitleMode:'char_only'}),{primaryTitle:'角色',subtitle:'',mode:'char_only',realName:'book.json'});
    assert.deepEqual(dropdownTitleMeta(bound,{charBookTitleMode:'char_with_sub'}),{primaryTitle:'角色',subtitle:'book.json',mode:'char_with_sub',realName:'book.json'});
    assert.deepEqual(dropdownTitleMeta(bound,{charBookTitleMode:'original'}),{primaryTitle:'book.json',subtitle:'',mode:'original',realName:'book.json'});
    assert.deepEqual(dropdownTitleMeta(alias,{aliasTitleMode:'alias_only',charBookTitleMode:'char_with_sub'}),{primaryTitle:'别名',subtitle:'',mode:'alias_only',realName:'book.json'});
    assert.deepEqual(dropdownTitleMeta({realName:'unbound',primaryTitle:'unbound',subtitle:''},{charBookTitleMode:'char_with_sub'}),{primaryTitle:'unbound',subtitle:'',mode:'unbound',realName:'unbound'});
});
test('R24-31 owner/query scoped bounded memory, double frame, cancellation and hidden guard', () => {
    const oldRaf = globalThis.requestAnimationFrame, oldCancel = globalThis.cancelAnimationFrame;
    const queue = new Map(); let id=0;
    globalThis.requestAnimationFrame = fn => { queue.set(++id,fn); return id; };
    globalThis.cancelAnimationFrame = key => queue.delete(key);
    const frame = () => { const entries=[...queue.values()]; queue.clear(); entries.forEach(fn=>fn()); };
    try {
        const a=createViewScrollMemory('test-owner-a'), b=createViewScrollMemory('test-owner-b');
        const host={isConnected:true,clientHeight:100,scrollHeight:500,scrollTop:230};
        a.save(host,'directory'); host.scrollTop=0;
        a.restore(host,'directory'); frame(); assert.equal(host.scrollTop,0); frame(); assert.equal(host.scrollTop,230);
        host.scrollTop=0; b.restore(host,'directory'); frame(); frame(); assert.equal(host.scrollTop,0);
        a.restore(host,'directory'); a.cancel(); frame(); frame(); assert.equal(host.scrollTop,0);
        a.restore(host,'directory'); host.clientHeight=0; frame(); frame(); assert.equal(host.scrollTop,0);
        host.clientHeight=100; a.restore(host,'directory'); frame(); host.scrollTop=7; frame(); assert.equal(host.scrollTop,7);
        for(let i=0;i<121;i++){host.scrollTop=i+1;a.save(host,'q'+i);}
        host.scrollTop=0; a.restore(host,'directory'); frame();frame(); assert.equal(host.scrollTop,0);
        host.scrollTop=80; const off=createViewScrollMemory('test-off',()=>false); off.restore(host,'directory'); frame();frame(); assert.equal(host.scrollTop,0);
    } finally {
        globalThis.requestAnimationFrame=oldRaf;globalThis.cancelAnimationFrame=oldCancel;
    }
});
