import assert from 'node:assert/strict';
import test from 'node:test';
import { fastEmptySelection } from '../src/native-filter/global-empty-selection.js';

test('R16 empty fast path rereads native state and yields to stock or customized adapters', async () => {
    let calls = 0;
    class Adapter {
        current(done) { calls++; done(this.$element[0].selectedOptions); }
    }
    const select = { multiple:true, options:{length:4466}, selectedOptions:[] };
    const dataAdapter = Object.assign(new Adapter(), { $element:[select] });
    const $ = () => ({data:()=>({dataAdapter})});
    $.fn = {select2:{amd:{require:()=>Adapter}}};
    fastEmptySelection(select, $);
    dataAdapter.current(rows=>assert.deepEqual(rows,[]));
    assert.equal(calls,0);
    select.selectedOptions.push('changed');
    dataAdapter.current(rows=>assert.deepEqual(rows,['changed']));
    assert.equal(calls,1);
    await Promise.resolve();
    assert.equal(Object.hasOwn(dataAdapter,'current'),false);
    fastEmptySelection(select, $);
    assert.equal(dataAdapter.current,Adapter.prototype.current);
    select.selectedOptions.length = 0;
    fastEmptySelection({...select}, $);
    assert.equal(dataAdapter.current,Adapter.prototype.current);
    fastEmptySelection(select, $);
    const replacement = () => {};
    dataAdapter.current = replacement;
    await Promise.resolve();
    fastEmptySelection(select, $);
    assert.equal(dataAdapter.current,replacement);
});
