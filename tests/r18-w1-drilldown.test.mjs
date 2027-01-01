import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeSettings } from '../src/core/settings.js';
import {
    DRILLDOWN_ENABLED_GROUP_ID,
    applyDrilldownHostClasses,
    clearDrilldownHostClasses,
    createDrilldownController,
    createDrilldownCleanup,
    indexDrilldownGroups,
    drilldownStorageKey,
    isDrilldownDropdownGroupMode,
    matchesDrilldownGroup,
    readDrilldownView,
    renderDrilldownBackbar,
    renderDrilldownDirectory,
    resolveInitialDrilldownState,
    writeDrilldownView,
} from '../src/native-filter/drilldown-controller.js';
import { SPECIAL_GROUPS } from '../src/core.js';

function createMemoryStorage() {
    const map = new Map();
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
        clear: () => map.clear(),
        _map: map,
    };
}

function makeFakeElement(tag = 'div') {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    const el = {
        tagName: tag.toUpperCase(),
        dataset: {},
        children: [],
        textContent: '',
        className: '',
        classList: {
            add: (...cs) => cs.forEach((c) => classes.add(c)),
            remove: (...cs) => cs.forEach((c) => classes.delete(c)),
            toggle: (c, force) => {
                const next = force === undefined ? !classes.has(c) : Boolean(force);
                if (next) classes.add(c);
                else classes.delete(c);
                return next;
            },
            contains: (c) => classes.has(c),
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        appendChild(child) {
            if (child?.isFragment) {
                for (const c of child.children) this.children.push(c);
            } else {
                this.children.push(child);
            }
            return child;
        },
        replaceChildren(...nodes) {
            this.children.length = 0;
            for (const n of nodes) this.appendChild(n);
        },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        click() {
            const ev = { preventDefault() {}, stopPropagation() {} };
            for (const fn of listeners.get('click') || []) fn(ev);
        },
    };
    return el;
}

test('C-2 settings: dropdownGroupFilterMode accepts drilldown and defaults to inline', () => {
    assert.equal(normalizeSettings({}).dropdownGroupFilterMode, 'inline');
    assert.equal(normalizeSettings({ dropdownGroupFilterMode: 'drilldown' }).dropdownGroupFilterMode, 'drilldown');
    assert.equal(normalizeSettings({ dropdownGroupFilterMode: 'external' }).dropdownGroupFilterMode, 'external');
    assert.equal(normalizeSettings({ dropdownGroupFilterMode: 'unknown' }).dropdownGroupFilterMode, 'inline');
    assert.equal(isDrilldownDropdownGroupMode({ dropdownGroupFilterMode: 'drilldown' }), true);
    assert.equal(isDrilldownDropdownGroupMode({ dropdownGroupFilterMode: 'inline' }), false);
});

test('C-2 drilldown memory: strict per-scope persistence, directory stays directory, invalid falls back', () => {
    const prevStorage = globalThis.localStorage;
    globalThis.localStorage = createMemoryStorage();
    try {
        const groups = [
            { id: 'grp_a', name: '世界观', count: 12 },
            { id: 'grp_b', name: '角色书', count: 5 },
        ];
        // Default is directory
        assert.deepEqual(readDrilldownView('editor'), { view: 'directory', groupId: null });
        assert.deepEqual(resolveInitialDrilldownState('editor', groups), { view: 'directory', groupId: null });

        // Enter group -> persists { view: 'group', groupId: 'grp_a' }
        const ctrl = createDrilldownController({ scope: 'editor', groups });
        ctrl.enterGroup('grp_a');
        assert.deepEqual(readDrilldownView('editor'), { view: 'group', groupId: 'grp_a' });
        assert.deepEqual(readDrilldownView('global'), { view: 'directory', groupId: null }); // isolated per scope

        // Reopen while still in grp_a -> restores grp_a
        assert.deepEqual(resolveInitialDrilldownState('editor', groups), { view: 'group', groupId: 'grp_a' });

        // Back to directory -> persists directory; reopen MUST stay on directory
        ctrl.backToDirectory();
        assert.deepEqual(readDrilldownView('editor'), { view: 'directory', groupId: null });
        assert.deepEqual(resolveInitialDrilldownState('editor', groups), { view: 'directory', groupId: null });

        // Deleted or empty groupId falls back to directory
        writeDrilldownView('editor', { view: 'group', groupId: 'deleted_group' });
        assert.deepEqual(resolveInitialDrilldownState('editor', groups), { view: 'directory', groupId: null });
        assert.deepEqual(readDrilldownView('editor'), { view: 'directory', groupId: null });

        writeDrilldownView('editor', { view: 'group', groupId: 'grp_empty' });
        assert.deepEqual(
            resolveInitialDrilldownState('editor', [...groups, { id: 'grp_empty', name: '空组', count: 0 }]),
            { view: 'directory', groupId: null },
        );
        assert.equal(drilldownStorageKey('global'), 'wbo-drilldown-view:global');
    } finally {
        globalThis.localStorage = prevStorage;
    }
});

test('C-2 drilldown DOM builders & matcher: L1 zero book rows, L2 backbar & search-all', () => {
    const prevDoc = globalThis.document;
    const prevHTMLElement = globalThis.HTMLElement;
    globalThis.HTMLElement = Object;
    globalThis.document = {
        createElement: (tag) => makeFakeElement(tag),
        createDocumentFragment: () => ({ isFragment: true, children: [], appendChild(c) { this.children.push(c); } }),
    };
    try {
        const host = makeFakeElement('div');
        applyDrilldownHostClasses(host, 'directory', false);
        assert.equal(host.classList.contains('wbo-dd-drilldown'), true);
        assert.equal(host.classList.contains('is-drilldown-dir'), true);
        assert.equal(host.classList.contains('is-drilldown-group'), false);

        applyDrilldownHostClasses(host, 'group', false);
        assert.equal(host.classList.contains('is-drilldown-dir'), false);
        assert.equal(host.classList.contains('is-drilldown-group'), true);

        clearDrilldownHostClasses(host);
        assert.equal(host.classList.contains('wbo-dd-drilldown'), false);

        let selected = null;
        const dirEl = renderDrilldownDirectory([
            { id: DRILLDOWN_ENABLED_GROUP_ID, name: '已开启的全局', count: 3, isEnabledRow: true },
            { id: 'grp_1', name: '分组A', count: 10, enabledCount: 2 },
            { id: 'grp_empty', name: '空组', count: 0 },
        ], { onSelectGroup: (gid) => { selected = gid; } });
        assert.equal(dirEl.className, 'wbo-dd-dir-list');
        assert.equal(dirEl.children.length, 2);
        assert.deepEqual(dirEl.children[1].children.map(c => c.className),
            ['wbo-dd-dir-name', 'wbo-dd-dir-enabled', 'wbo-dd-dir-count', 'wbo-dd-dir-chev']);
        dirEl.children[1].click();
        assert.equal(selected, 'grp_1');

        let backed = false;
        let searchedAll = false;
        const bar = renderDrilldownBackbar({
            title: '分组A',
            count: 10,
            showSearchAll: true,
            searchAllActive: false,
            onBack: () => { backed = true; },
            onSearchAll: () => { searchedAll = true; },
        });
        assert.equal(bar.className, 'wbo-dd-group-backbar');
        assert.equal(bar.children.length, 4);
        bar.children[0].click();
        bar.children[3].click();
        assert.equal(backed, true);
        assert.equal(searchedAll, true);

        const mounted = new Set(['Book1']);
        assert.equal(matchesDrilldownGroup({ groupId: 'grp_1', isPinned: false }, 'Book1', DRILLDOWN_ENABLED_GROUP_ID, { mountedSet: mounted }), true);
        assert.equal(matchesDrilldownGroup({ groupId: 'grp_1', isPinned: false }, 'Book2', DRILLDOWN_ENABLED_GROUP_ID, { mountedSet: mounted }), false);
        assert.equal(matchesDrilldownGroup({ groupId: 'grp_1', isPinned: true }, 'Book2', SPECIAL_GROUPS.PINNED), true);
        assert.equal(matchesDrilldownGroup({ groupId: 'grp_1', isPinned: false }, 'Book2', 'grp_1'), true);
    } finally {
        globalThis.document = prevDoc;
        globalThis.HTMLElement = prevHTMLElement;
    }
});

test('directory counts only selectable options outside the editor context', () => {
    const options = new Map(['visible', 'disabled', 'hidden', 'optgroup', 'leading', 'global'].map(value => [value, { value }]));
    options.get('disabled').disabled = true;
    options.get('hidden').hidden = true;
    options.get('optgroup').parentElement = { tagName: 'OPTGROUP', disabled: true };
    const byName = new Map([...options.keys(), 'absent'].map(name => [name, { groupId: 'g', isPinned: true }]));
    const { groups, buckets } = indexDrilldownGroups(options, [{ id: 'g', name: 'A' }, { id: 'empty' }], byName,
        { leading: new Set(['leading', 'global']), mounted: new Set(['absent', 'global']) });
    assert.deepEqual(groups.map(g => [g.id, g.count]), [[DRILLDOWN_ENABLED_GROUP_ID, 1], [SPECIAL_GROUPS.PINNED, 1], ['g', 1]]);
    assert.deepEqual([...buckets.get('g')], ['visible']);
});

test('stale cleanup cannot clear a newly entered group, even after frame dispatch', t => {
    const frames = [];
    const saved = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame];
    t.after(() => { [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = saved; });
    globalThis.requestAnimationFrame = fn => frames.push(fn);
    globalThis.cancelAnimationFrame = () => {};
    const task = createDrilldownCleanup();
    const rows = ['group'];
    task.defer(() => rows.pop());
    task.cancel();
    frames.shift()();
    assert.deepEqual(rows, ['group']);
    task.defer(() => rows.pop());
    frames.shift()();
    assert.equal(rows.length, 0);
});
