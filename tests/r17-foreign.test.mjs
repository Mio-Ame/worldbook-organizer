import test from 'node:test';
import assert from 'node:assert/strict';
import { makeResolver } from '../src/native-filter/foreign-grouper.js';

test('R17 resolves numeric titles before vendor positions, without iterating the lookup', t => {
    for (const n of [500, 1000, 2000, 4000]) {
        const entries = Array.from({length:n}, (_, i) => ['sample-' + i, String(i)]);
        const map = new Map(entries);
        map.set('1984', 'numeric');
        map[Symbol.iterator] = () => { throw Error('linear scan'); };
        const resolve = makeResolver(map);
        assert.equal(resolve('1984', '0'), 'numeric');
        assert.equal(resolve('sample-0', '1984'), '0');
        assert.equal(resolve('unknown', '1984'), 'numeric');
        assert.equal(resolve('123456', '789'), null);
        assert.equal(resolve('sample-0 (1)', ''), '0');
        const timings = [];
        for (let run = 0; run < 7; run++) {
            let count = 0;
            const start = performance.now();
            for (const [name, value] of entries) if (resolve(name, value) === value) count++;
            timings.push(performance.now() - start);
            assert.equal(count, n);
        }
        timings.sort((a,b) => a-b);
        t.diagnostic(JSON.stringify({n, medianMs:timings[3]}));
        if (n === 4000) assert.ok(timings[3] < 5);
    }
});
