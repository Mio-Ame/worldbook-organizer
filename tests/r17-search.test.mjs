import test from 'node:test';
import assert from 'node:assert/strict';
import './core-prelude.mjs';
import { searchWorldbookEntriesStream } from '../src/host.js';
import { createSearchCache } from '../src/panel-search-results.js';
import { searchEntriesInPayload } from '../src/core.js';
import { scanDedicatedDatabaseWorldbooks, scanDatabaseCleanupWorldbooks } from '../src/panel-db-cleanup.js';

test('R17 counts every hit and bounds concurrent reads without retaining full content in hits', async () => {
    let current = 0, peak = 0, hits = 0;
    const entries = Array.from({length: 1001}, (_,uid) => ({uid,comment:'needle',content:'needle'}));
    const result = await searchWorldbookEntriesStream({
        worldNames: Array.from({length:21}, (_, i) => String(i)),
        readBook: async () => {
            peak = Math.max(peak, ++current);
            await new Promise(resolve => setTimeout(resolve, 1));
            current--;
            return { entries };
        },
        matcher: payload => searchEntriesInPayload(payload, 'needle', {
            searchTitleAndKeys:true, searchContent:true, includeDisabled:true,
            maxHitsPerBook:Number.MAX_SAFE_INTEGER, includeContent:false,
        }),
        onBookResult({ hits: rows }) {
            hits += rows.length;
            assert.equal(rows.length,1001);
            assert.equal(Object.hasOwn(rows[0], 'content'), false);
        },
    });
    assert.ok(peak >= 3 && peak <= 4);
    assert.equal(hits, 21021);
    assert.equal(result.hitCount,hits);
    assert.equal(result.capped,false);
});

test('R17 LRU has independent count and byte bounds, no oversized retention and explicit disposal', () => {
    const cache = createSearchCache();
    for(let i=0;i<200;i++) cache.set(String(i),{i});
    assert.equal(cache.get('0').i,0);
    cache.set('next',{i:200});
    assert.equal(cache.size,200);
    assert.equal(cache.get('1'),undefined);
    const data = '测'.repeat(4300000);
    cache.set('a',data);
    cache.set('b',data);
    assert.equal(cache.size,1);
    assert.equal(cache.get('a'),undefined);
    assert.ok(cache.bytes > 0 && cache.bytes <= 16*1024*1024);
    cache.set('huge',data+data);
    assert.equal(cache.get('huge'),undefined);
    const scan = createSearchCache();
    scan.set('c',data);
    assert.equal(cache.size,0, 'combined search and scan caches respect the same byte budget');
    assert.equal(scan.size,1);
    scan.clear();
    cache.set('next',{i:0});
    cache.clear();
    assert.deepEqual([cache.bytes, cache.size],[0,0]);
});

test('R17 stopping either database scanner prevents the next read and preserves progress', async () => {
    for (const scan of [scanDedicatedDatabaseWorldbooks,scanDatabaseCleanupWorldbooks]) {
        const controller = new AbortController();
        const reads = [];
        const result = await scan({
            worldNames:['a','b','c'], characters:[], charLore:[], signal:controller.signal,
            readBook: async name => { reads.push(name); return {entries:{}}; },
            onProgress({done}) { if(done===1) controller.abort(); },
        });
        assert.equal(result.cancelled,true);
        assert.equal(result.done,1);
        assert.deepEqual(reads,['a']);
    }
});
