import { findUnboundCharacterNameMatches } from '../src/core/bindings.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { libraryCase, tiers } from './library-cases.mjs';
import { buildCharacterBindingIndex, classifyWorldbooks, createBindingReader } from '../src/core/classify.js';

for (const tier of [...tiers, [5000, 3000, 1800]]) {
    test('cold index and changed chat ' + tier.join('/'), () => {
        const { worldNames, settings, input, hits } = libraryCase(...tier);
        let probes = 0;
        const has = input.worldNamesSet.has.bind(input.worldNamesSet);
        input.worldNamesSet.has = name => { probes++; return has(name); };
        const start = performance.now();
        const bindingMap = buildCharacterBindingIndex(input);
        const cls = classifyWorldbooks({ worldNames, settings, bindingMap });
        assert.ok(performance.now() - start < 1000);
        assert.ok(probes <= tier[0] * 4);
        assert.equal(cls.characterBooks.length, tier[2]);
        assert.equal(cls.pinnedBooks.length, settings.pinnedBooks.length);
        assert.equal([...cls.byName.values()].filter(b => b.searchableText.includes('检索')).length, hits);
        assert.ok(bindingMap.get(worldNames[0]).length >= tier[0] / 2);
        const read = createBindingReader();
        const previous = read(input);
        assert.strictEqual(read(input), previous);
        input.charLore[0].extraBooks[0] = worldNames.at(-1);
        const next = read(input);
        assert.equal(next.get(worldNames.at(-1))[0].source, 'extra');
        assert.equal(classifyWorldbooks({ worldNames, bindingMap: next, settings }).byName.size, tier[1]);
    });
}

test('unbound name lookup indexes misses and deduplicates overlapping labels', () => {
    const cards = Array.from({ length: 4000 }, (_, i) => ({ avatar: 'C' + i + '.png', name: 'Card' + i }));
    const books = Array.from({ length: 2500 }, (_, i) => 'Book' + i);
    cards[0] = { avatar: 'Book1.png', name: 'Book1 (2)' };
    cards[1] = { avatar: 'Other.png', name: 'Book1 (3)' };
    const start = performance.now();
    const matches = findUnboundCharacterNameMatches(books, cards);
    assert.ok(performance.now() - start < 1000);
    assert.equal(matches.length, 1);
    assert.deepEqual(matches[0].matchedChars.map(c => c.matchType), ['exact', 'normalized']);
});
