import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

const source = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');

test('single manager views are expanded and current character sorting is independent of overview', () => {
    const code = source('panel-manager-list.js');
    const single = code.slice(code.indexOf('if (filterId === SPECIAL_GROUPS.PINNED) {'), code.indexOf('books: pinnedList,'));
    assert.match(single, /collapsed: false,[\s\S]*isSingleView: true,/);
    assert.match(code, /const currentCharBooks = currentChatAvatar\s*\?/);
    assert.match(code, /Number\(currentCharBookNames.has\(b.realName\)\) - Number\(currentCharBookNames.has\(a.realName\)\)/);
    assert.match(code, /if \(isOverviewView\) pushOverviewPinnedSections\(\)/);
    assert.match(code, /isSingleView: filterId === SPECIAL_GROUPS.CHARACTER/);
});

test('native normal and sticky disclosures keep separate title and count nodes', () => {
    const code = source('entry-groups/native-view.js');
    assert.match(code, /button.append\(count\);\s*parent.append\(button, toggle\);/);
    assert.doesNotMatch(code, /(?:sourceDisclosure|disclosure)\.lastElementChild/);
    const title = "querySelector(':scope > span:not(.weg-native-group-count)')";
    assert.ok(code.includes('sourceDisclosure.' + title));
    assert.equal(code.split('disclosure.' + title).length - 1, 3);
    assert.ok(code.includes("!stickyBar.querySelector('.weg-native-sticky-group > .weg-native-group-disclosure > .weg-native-group-count')"));
    assert.equal(code.split("!heading.querySelector('.weg-native-group-disclosure > .weg-native-group-count')").length - 1, 2);
});

test('the global picker profiler starts and ends hydration timing in the ordinary view', () => {
    const code = source('native-filter/global-dropdown.js');
    const start = 'const visible = decorateVisibleRows(visualRows, true);';
    assert.equal(code.split(start).length - 1, 1);
    assert.ok(code.indexOf(start) > code.indexOf('const reuse = selection?.fold'));
    assert.ok(code.indexOf(start) < code.indexOf('// Host-rendered search rows'));
});
