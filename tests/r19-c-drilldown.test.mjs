import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    createDrilldownController, DRILLDOWN_ENABLED_GROUP_ID as enabled,
    indexDrilldownGroups, readDrilldownView, setOriginBadgeText,
} from '../src/native-filter/drilldown-controller.js';
import { computeDropdownHeight } from '../src/native-filter/dropdown-height.js';
import { SPECIAL_GROUPS } from '../src/core.js';

const source = module => readFileSync(new URL('../src/native-filter/' + module + '.js', import.meta.url), 'utf8');

function directory(mounted) {
    const names = ['first', 'second', 'hidden'];
    const options = new Map(names.map(value => [value, { value, hidden: value === 'hidden' }]));
    const books = new Map(names.map(name => [name, { groupId: 'a', isPinned: name === 'first' }]));
    return indexDrilldownGroups(options, [{ id: 'a', name: 'A' }], books, { mounted: new Set(mounted) });
}

test('R19-5/6: live globals have one directory row, exclude hidden options and release pins on uncheck', () => {
    const index = directory(['first', 'hidden']);
    assert.deepEqual(index.groups.map(group => [group.id, group.count]), [[enabled, 1], ['a', 2]]);
    assert.equal(index.groups[0].isEnabledRow, true);
    assert.deepEqual([...index.buckets.get(enabled)], ['first']);
    assert.deepEqual([...directory([]).buckets.get(SPECIAL_GROUPS.PINNED)], ['first']);
    assert.equal(directory([]).groups.some(group => group.isEnabledRow), false);
});

test('R19-6: zero count clears aggregate and search state in storage but ordinary groups remain open', t => {
    const saved = new Map();
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
        getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value),
    } });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
        else delete globalThis.localStorage;
    });
    const ctrl = createDrilldownController({ scope: 'global', groups: directory([]).groups });
    ctrl.enterGroup('a');
    ctrl.syncGroups(directory(['first', 'second']).groups);
    assert.equal(ctrl.getState().groupId, 'a');
    ctrl.enterGroup(enabled);
    ctrl.syncGroups(directory(['second']).groups);
    assert.equal(ctrl.getGroup().count, 1);
    ctrl.setSearchAll(true);
    assert.deepEqual(ctrl.syncGroups(directory([]).groups), { view: 'directory', groupId: null, searchAll: false });
    assert.deepEqual(readDrilldownView('global'), { view: 'directory', groupId: null });
});

test('R19-8: origin badge keeps its text node wrapper on relabel and renders untrusted markup as text', t => {
    const doc = globalThis.document;
    globalThis.document = { createElement: tag => ({ tag }) };
    t.after(() => { if (doc) globalThis.document = doc; else delete globalThis.document; });
    const badge = { querySelector() { return this.child; }, appendChild(child) { this.child = child; } };
    setOriginBadgeText(badge, 'A');
    const first = badge.child;
    assert.equal(first.tag, 'span');
    assert.equal(first.className, 'wbo-badge-text');
    setOriginBadgeText(badge, '<em>B</em>');
    assert.equal(badge.child, first);
    assert.equal(badge.child.textContent, '<em>B</em>');
});

test('R19-7/8: both shared pickers and all four DOM writers use the frozen layers', () => {
    for (const name of ['editor-leading', 'drilldown-controller']) assert.match(source(name), /wbo-dd-context-section/);
    for (const name of ['mobile-editor-picker', 'grouped-select-control']) {
        assert.match(source(name), /is-search-origin"><span class="wbo-badge-text">\$\{escHtml\(b\.__origin\)\}/);
        assert.match(source(name), /cap\(opts\)\s*\{\s*listEl\.dataset\.wboCapSig = ''/);
    }
    for (const name of ['editor-dropdown', 'global-dropdown']) {
        assert.match(source(name), /setOriginBadgeText\((origin|badge|originBadge)/);
        assert.doesNotMatch(source(name), /\b(?:origin|originBadge)\.textContent\s*=/);
    }
    for (const name of ['editor-leading', 'enhanced-popover']) {
        assert.doesNotMatch(source(name), /is-search-origin|wbo-origin-badge/);
    }
});

test('R19-9: short groups fit content and the directory retains the full N-row budget', () => {
    for (const N of [7, 8]) for (const count of [1, 2]) {
        const opts = { rowH: 32, N, contentH: count * 32, rowHeights: Array(count).fill(32) };
        assert.equal(computeDropdownHeight({ ...opts, view: 'single' }).px, opts.contentH + 2);
        assert.ok(computeDropdownHeight({ ...opts, view: 'all' }).px >= N * 32);
    }
});
