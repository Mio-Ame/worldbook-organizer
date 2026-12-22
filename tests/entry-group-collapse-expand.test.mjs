import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('toggleGroupCollapse re-renders when expanding a collapsed group without mounted body', () => {
    const src = read('src/entry-groups/panel-entries.js');
    assert.match(
        src,
        /const bodies = card\.querySelectorAll\('\.weg-entry-list, \.weg-group-empty'\);\s*if \(!collapsed && bodies\.length === 0\) \{\s*panel\.navigationGroupId = groupId;\s*renderBodyAndFooterOnly\(\);\s*return;\s*\}/,
        'Expanding an initially-collapsed group card with no mounted .weg-entry-list/.weg-group-empty must trigger renderBodyAndFooterOnly() and include the group via navigationGroupId',
    );
    assert.match(
        src,
        /card\.classList\.toggle\('is-collapsed', collapsed\);/,
        'Already-mounted cards must still keep the P2-5 in-place collapse/expand path',
    );
    assert.match(
        src,
        /\$\{sec\.effectiveCollapsed \? ' is-collapsed' : ''\}/,
        'Initially collapsed group cards must render with the is-collapsed class before any click',
    );
});
