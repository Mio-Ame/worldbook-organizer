import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { beginBookDrag, readBookDrag, endBookDrag } from '../src/book-drag-session.js';

function graph(before) {
    const seen = new Set();
    function visit(url) {
        if (seen.has(url.href)) return;
        seen.add(url.href);
        const source = readFileSync(url,'utf8');
        for (const [,spec] of source.matchAll(/^\s*(?:import|export)\s+(?:(?:[^;'"()]*?)\s+from\s+)?['"](\.[^'"]+\.js)['"]/gm)) {
            if (before && spec.endsWith('book-drag-session.js')) continue;
            visit(new URL(spec,url));
        }
        if (before && url.pathname.endsWith('/native-filter/diag-report.js')) visit(new URL('../entry-groups/database-auto-group-runtime.js',url));
    }
    visit(new URL(before ? '../src/native-filter/diag-report.js' : '../index.js',import.meta.url));
    return seen;
}

test('R16 static diagnostic graph has no database runtime path (relative ESM)',t=>{
    const before=graph(true), after=graph(false);
    const hasDb = graph => [...graph].some(path=>path.endsWith('/database-auto-group-runtime.js'));
    assert.ok(hasDb(before));
    assert.ok(!hasDb(after));
    t.diagnostic('legacy diagnostic root '+before.size+' modules; current cold index '+after.size+' modules');
});

test('R16 drag state is isolated, copied and released without global coordination keys',()=>{
    const a={}, b={}, names=['one'];
    beginBookDrag(a,names);
    names.push('two');
    assert.deepEqual(readBookDrag(a),['one']);
    assert.equal(readBookDrag(b),undefined);
    endBookDrag(a);
    assert.equal(readBookDrag(a),undefined);
    for (const file of ['native-filter.js','panel-manager.js','panel-stitch.js','entry-groups/lifecycle.js']) {
        assert.doesNotMatch(readFileSync(new URL('../src/'+file,import.meta.url),'utf8'),
            /__wboNativeEntryRestoreBound|__wboEnsureListObserver|__wboInternalBookDrag|__WBO_ENTRY_GROUPS_ACTIVE__/);
    }
});
