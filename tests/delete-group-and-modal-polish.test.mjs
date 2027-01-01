import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeSettings, classifyWorldbooks, SPECIAL_GROUPS } from '../src/core.js';
import {
    collectExistingGroupBookNames,
    executeDeleteGroups,
} from '../src/panel-manager-dialogs.js';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('executeDeleteGroups deletes only group and preserves worldbooks when deleteBooks is false', async () => {
    const settings = normalizeSettings({
        groups: [
            { id: 'grp_a', name: '世界观', color: '#4a78a8' },
            { id: 'grp_b', name: '文风', color: '#39775f' },
        ],
        assignments: {
            'Book1': 'grp_a',
            'Book2': 'grp_a',
            'StaleGhost': 'grp_a',
            'Book3': 'grp_b',
        },
        activeFilterGroupId: 'grp_a',
    });
    const classification = classifyWorldbooks({
        worldNames: ['Book1', 'Book2', 'Book3'],
        settings,
    });
    let deleteCalls = 0;
    let mutations = 0;
    const res = await executeDeleteGroups({
        settings,
        classification,
        groupIds: ['grp_a'],
        deleteBooks: false,
        deleteWorldbooks: async () => {
            deleteCalls += 1;
            return { deleted: [], failed: [] };
        },
        onMutation: async () => { mutations += 1; },
        pushUndo: true,
    });

    assert.equal(deleteCalls, 0);
    assert.equal(mutations, 1);
    assert.equal(res.deletedWithBooks, false);
    assert.deepEqual(res.removedNames, ['世界观']);
    assert.deepEqual(res.deletedBooks, []);
    assert.deepEqual(settings.groups.map((g) => g.id), ['grp_b']);
    assert.equal(settings.assignments.Book1, undefined);
    assert.equal(settings.assignments.Book2, undefined);
    assert.equal(settings.assignments.Book3, 'grp_b');
    assert.equal(settings.activeFilterGroupId, SPECIAL_GROUPS.DEFAULT);
    assert.ok(Array.isArray(settings.undoSnapshots) && settings.undoSnapshots.length >= 1);
});

test('executeDeleteGroups deletes only existing books in group and removes group when deleteBooks is true', async () => {
    const settings = normalizeSettings({
        groups: [
            { id: 'grp_a', name: '临时测试组', color: '#a65b87' },
            { id: 'grp_b', name: '保留组', color: '#39759b' },
        ],
        assignments: {
            'Book1': 'grp_a',
            'Book2': 'grp_a',
            'NonExistentGhost': 'grp_a',
            'KeepBook': 'grp_b',
        },
        aliases: { Book1: '别名1', KeepBook: '保留别名' },
    });
    const classification = classifyWorldbooks({
        worldNames: ['Book1', 'Book2', 'KeepBook'],
        settings,
    });
    assert.deepEqual(collectExistingGroupBookNames(classification, ['grp_a']), ['Book1', 'Book2']);

    const receivedCalls = [];
    let mutations = 0;
    const res = await executeDeleteGroups({
        settings,
        classification,
        groupIds: ['grp_a'],
        deleteBooks: true,
        deleteWorldbooks: async (names) => {
            receivedCalls.push([...names]);
            return { deleted: [...names], failed: [] };
        },
        onMutation: async () => { mutations += 1; },
        pushUndo: true,
    });

    assert.deepEqual(receivedCalls, [['Book1', 'Book2']]);
    assert.equal(mutations, 1);
    assert.equal(res.deletedWithBooks, true);
    assert.deepEqual(res.deletedBooks, ['Book1', 'Book2']);
    assert.deepEqual(res.failedBooks, []);
    assert.deepEqual(settings.groups.map((g) => g.id), ['grp_b']);
    assert.equal(settings.assignments.Book1, undefined);
    assert.equal(settings.assignments.Book2, undefined);
    assert.equal(settings.assignments.NonExistentGhost, undefined);
    assert.equal(settings.assignments.KeepBook, 'grp_b');
    assert.equal(settings.aliases.Book1, undefined);
    assert.equal(settings.aliases.KeepBook, '保留别名');
});

test('executeDeleteGroups on empty group skips deleteWorldbooks even if deleteBooks is true', async () => {
    const settings = normalizeSettings({
        groups: [{ id: 'grp_empty', name: '空分组', color: '#525e6f' }],
        assignments: { 'GhostOnly': 'grp_empty' },
    });
    const classification = classifyWorldbooks({ worldNames: [], settings });
    let deleteCalls = 0;
    const res = await executeDeleteGroups({
        settings,
        classification,
        groupIds: ['grp_empty'],
        deleteBooks: true,
        deleteWorldbooks: async () => {
            deleteCalls += 1;
            return { deleted: [], failed: [] };
        },
    });
    assert.equal(deleteCalls, 0);
    assert.equal(res.deletedWithBooks, false);
    assert.equal(settings.groups.length, 0);
});

test('confirm delete modals render full scrollable card list without slice(0, 8) and use small autoHeight', () => {
    const mgrDialogs = read('src/panel-manager-dialogs.js');
    const dedup = read('src/panel-dedup.js');
    assert.doesNotMatch(mgrDialogs, /bookNames\.slice\(0,\s*8\)/);
    assert.doesNotMatch(dedup, /targets\.slice\(0,\s*8\)/);
    assert.match(mgrDialogs, /wbo-card wbo-del-list-card/);
    assert.match(dedup, /wbo-card wbo-del-list-card/);
    assert.match(mgrDialogs, /small:\s*true,\s*autoHeight:\s*true,\s*windowClass:\s*'wbo-del-confirm-modal'/);
    assert.match(dedup, /small:\s*true,\s*autoHeight:\s*true,\s*windowClass:\s*'wbo-dedup-delete-confirm-modal'/);
});

test('liquid glass group title dot is an independent flex child omitted on pinned favorites and light tokens are softened', () => {
    const mgrList = read('src/panel-manager-list.js');
    const liquidCss = read('styles/95-ui-liquid.css');
    const wegLiquidCss = read('styles/96-entry-groups-liquid.css');

    assert.match(mgrList, /id !== SPECIAL_GROUPS\.PINNED/);
    assert.match(mgrList, /wbo-group-title-dot/);
    assert.doesNotMatch(liquidCss, /\.wbo-group-name::before/);
    assert.match(liquidCss, /\.wbo-group-header \.wbo-group-title-dot\s*\{\s*display:\s*none !important;\s*\}/);
    assert.match(liquidCss, /grid-template-columns:\s*repeat\((?:2|3|5),\s*minmax\(0,\s*1fr\)\)/);
    assert.doesNotMatch(liquidCss, /--wbo-liquid-card-bg:\s*rgba\(255,\s*255,\s*255,\s*0\.92\)/);
    assert.doesNotMatch(wegLiquidCss, /--weg-liq-card-bg:\s*rgba\(255,\s*255,\s*255,\s*0\.92\)/);
});
