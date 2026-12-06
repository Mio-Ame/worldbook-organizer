import assert from 'node:assert/strict';
import test from 'node:test';
import { renderDiffEntryPicker, selectedTextWithin } from '../src/diff-editor-controls.js';
const esc = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"','&quot;');
test('R47: native picker values and full option titles survive suffix-preserving visual labels', () => {
    const entries=[{entry:{uid:'0',title:'标题 <甲>（1）'}},{entry:{uid:'1',title:'标题 <甲>（2）'}}];
    assert.equal(renderDiffEntryPicker({side:'left',entries:entries.slice(0,1),currentUid:'0',label:'来源'},esc),'');
    const html=renderDiffEntryPicker({side:'left',entries,currentUid:'1',label:'来源'},esc);
    assert.match(html, /value="1" selected>标题 &lt;甲>（2）<\/option>/);
    assert.match(html, /wbo-middle-name-tail">（2）/);
    assert.match(html, /aria-label="切换本侧对比条目"/);
    assert.match(html, /wbo-diffview-col-pick-label" aria-hidden="true"/);
    assert.doesNotMatch(html, /<甲>/);
});
test('R47: only selections wholly inside this backdrop can defer editing', () => {
    const a={}, b={}, outside={}; const container={contains:node=>node===a||node===b};
    const selection=(anchorNode,focusNode)=>({anchorNode,focusNode,toString:()=> '本栏选区'});
    assert.equal(selectedTextWithin(container,undefined),'');
    assert.equal(selectedTextWithin(container,selection(outside,b)),'');
    assert.equal(selectedTextWithin(container,selection(a,outside)),'');
    assert.equal(selectedTextWithin(container,selection(a,b)),'本栏选区');
});
