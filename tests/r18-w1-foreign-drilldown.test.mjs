import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { matchesSearchTerms } from '../src/core/search-match.js';

const foreignGrouperSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '..', 'src/native-filter/foreign-grouper.js'),
    'utf8',
);

test('C-3 matchesSearchTerms: case-insensitive whitespace multi-term AND matching', () => {
    assert.equal(matchesSearchTerms('Cyberpunk 2077 Lorebook', 'cyber lore'), true);
    assert.equal(matchesSearchTerms('Cyberpunk 2077 Lorebook', '  2077   CYBER  '), true);
    assert.equal(matchesSearchTerms('Cyberpunk 2077 Lorebook', 'cyber missing'), false);
    assert.equal(matchesSearchTerms('Anything', ''), true);
    assert.equal(matchesSearchTerms('Anything', '   '), true);
    assert.equal(matchesSearchTerms('', 'term'), false);
});

test('C-3 foreign-grouper source enforces all 6 offscreen ironclad rules', () => {
    // Rule 1: WeakMap<HTMLElement, OffscreenState> + allRows (origIndex) + offscreenMap + offscreenSet
    assert.match(foreignGrouperSrc, /const _foreignOffscreenStates = new WeakMap\(\)/);
    assert.match(foreignGrouperSrc, /offscreenMap:\s*new Map\(\)/);
    assert.match(foreignGrouperSrc, /offscreenSet:\s*new Set\(\)/);
    assert.match(foreignGrouperSrc, /origIndex/);

    // Rule 2: detached offscreenHolder + mutatingOffscreen + takeRecords + vendor rebuild detection
    assert.match(foreignGrouperSrc, /offState\.mutatingOffscreen = true/);
    assert.match(foreignGrouperSrc, /if \(offState\?\.mutatingOffscreen\) return;/);
    assert.match(foreignGrouperSrc, /!offState\.allRowSet\.has\(node\)/);

    // Rule 3: search takeover via matchesSearchTerms + rAF chunk mount
    assert.match(foreignGrouperSrc, /matchesSearchTerms\(item\.searchableText, query\)/);
    assert.match(foreignGrouperSrc, /mountForeignDrilldownRowsChunked/);

    // Rule 4: real-time 「已启用 (N)」 via getActiveGlobalWorldSet() + live checkbox/selected state
    assert.match(foreignGrouperSrc, /function isForeignRowEnabledLive/);
    assert.match(foreignGrouperSrc, /input\[type="checkbox"\]/);

    // Rule 5: dual-path cleanup (connected restores origIndex; disconnected releases refs)
    assert.match(foreignGrouperSrc, /function cleanupForeignOffscreen/);
    assert.match(foreignGrouperSrc, /restoreIfConnected && list\.isConnected/);
    assert.match(foreignGrouperSrc, /offState\.offscreenHolder = null/);

    // Rule 6: fitForeignList samples .wbo-dd-dir-row, skips scrollOcclusion in L1, no bar slot
    assert.match(foreignGrouperSrc, /\.wbo-dd-dir-row/);
    assert.match(foreignGrouperSrc, /Never mount \.wbo-foreign-bar-slot in drilldown mode/);
});
