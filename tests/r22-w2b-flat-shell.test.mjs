import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { classifyWorldbooks, installMockNativeFilterDom, normalizeSettings } from './core-prelude.mjs';
import { DEFAULT_SETTINGS, setManagerLayoutMode } from '../src/core/settings.js';
import { migrateManagerLayout } from '../src/core/migrate.js';
import { resolveManagerLayoutMode, syncManagerLayoutMode, getManagerScrollHost } from '../src/panel-manager-flat-shell.js';
import { bindPanelCallbacks, disposePopoverGlobalListeners } from '../src/panel-window.js';
import * as manager from '../src/panel-manager.js';

const stage = { version: 1, managerLayoutMode: 'classic' };
const release = { version: 2, managerLayoutMode: 'flat' };
const layout = ({ version, managerLayoutMode, managerLayoutModePendingDefault, managerLayoutModeOrigin }) =>
    ({ version, managerLayoutMode, managerLayoutModePendingDefault, managerLayoutModeOrigin });

test('R22-36 staged v1/classic fallback is distinct from user-chosen classic; release migrates once', () => {
    const legacy = Object.freeze({ version: 1, uiStyle: 'liquid' });
    const staged = migrateManagerLayout(legacy, stage);
    assert.deepEqual(staged, { version: 1, managerLayoutMode: 'classic', managerLayoutModePendingDefault: true });
    assert.deepEqual(migrateManagerLayout(staged, stage), staged, 'repeated reads during integration are idempotent');
    const promoted = migrateManagerLayout(staged, release);
    assert.deepEqual(promoted, { version: 2, managerLayoutMode: 'flat', managerLayoutModePendingDefault: false });
    assert.deepEqual(migrateManagerLayout(promoted, release), promoted);
    assert.deepEqual(migrateManagerLayout(legacy, release), promoted);
    assert.deepEqual(migrateManagerLayout({}, release), promoted);
    assert.deepEqual(migrateManagerLayout({ version: 1, managerLayoutMode: 'invalid' }, release), promoted);
    assert.deepEqual(migrateManagerLayout({ version: 1, managerLayoutMode: 'flat' }, stage),
        { version: 1, managerLayoutMode: 'flat', managerLayoutModePendingDefault: false });
    const manual = { ...staged };
    assert.equal(setManagerLayoutMode(manual, 'classic'), true, 'choosing the visible default must count as explicit');
    assert.equal(setManagerLayoutMode(manual, 'classic'), false);
    assert.equal(setManagerLayoutMode(manual, 'unknown'), false);
    assert.equal(migrateManagerLayout(manual, release).managerLayoutMode, 'classic');
    assert.equal(migrateManagerLayout({ version: 1, managerLayoutMode: 'classic' }, release).managerLayoutMode, 'classic');
    assert.equal(setManagerLayoutMode(promoted, 'classic'), true);
    assert.equal(migrateManagerLayout(promoted, release).managerLayoutMode, 'classic');
    assert.equal(migrateManagerLayout({ version: 3, managerLayoutMode: 'classic' }, release).version, 3);
});

test('normalizer uses a single release gate, preserves other settings and accepts both enum values', () => {
    const expected = DEFAULT_SETTINGS;
    assert.deepEqual(layout(expected), { version: 4, managerLayoutMode: 'flat',
        managerLayoutModePendingDefault: false, managerLayoutModeOrigin: 'default' });
    const raw = { version: 1, groups: [{ id: 'group', name: 'Fixture', collapsed: true }], assignments: { Fixture: 'group' }, uiStyle: 'classic', mainPanelGlass: true };
    const cfg = normalizeSettings(raw);
    assert.deepEqual(layout(cfg), migrateManagerLayout(raw, expected));
    assert.equal(cfg.groups[0].collapsed, true);
    assert.equal(cfg.assignments.Fixture, 'group');
    assert.equal(cfg.uiStyle, 'classic');
    assert.equal(cfg.mainPanelGlass, true);
    for (const mode of ['flat', 'classic']) {
        setManagerLayoutMode(cfg, mode);
        assert.deepEqual(layout(normalizeSettings(JSON.parse(JSON.stringify(cfg)))), layout(cfg));
        assert.equal(resolveManagerLayoutMode(cfg), mode);
    }
    assert.equal(resolveManagerLayoutMode({ managerLayoutMode: 'invalid' }), expected.managerLayoutMode);
});

test('v3->v4 defaults missing, invalid, staged v1 and trusted v3 defaults, preserving explicit/ambiguous choices', () => {
    const v3Release = { version: 3, managerLayoutMode: 'classic' };
    // Preserve v1->v2->v3 historical migration invariants
    assert.deepEqual(migrateManagerLayout(migrateManagerLayout({}, stage), v3Release), {
        version: 3, managerLayoutMode: 'classic', managerLayoutModePendingDefault: false, managerLayoutModeOrigin: 'default',
    });
    assert.deepEqual(migrateManagerLayout({ version: 2, managerLayoutMode: 'flat', managerLayoutModeOrigin: 'default' }, v3Release), {
        version: 3, managerLayoutMode: 'flat', managerLayoutModePendingDefault: false, managerLayoutModeOrigin: 'preserved',
    });

    for (const raw of [
        null,
        {},
        { version: 2 },
        { version: 3, managerLayoutMode: 'classic', managerLayoutModeOrigin: 'default' },
        { version: 3, managerLayoutMode: 'bad', managerLayoutModeOrigin: 'explicit' },
        migrateManagerLayout({}, stage),
    ]) {
        assert.deepEqual(layout(normalizeSettings(raw)), layout(DEFAULT_SETTINGS));
    }
    for (const mode of ['flat', 'classic']) {
        for (const raw of [
            { version: 1, managerLayoutMode: mode },
            { version: 2, managerLayoutMode: mode, managerLayoutModePendingDefault: true },
            { version: 2, managerLayoutMode: mode, managerLayoutModeOrigin: 'default' },
            { version: 3, managerLayoutMode: mode },
            { version: 3, managerLayoutMode: mode, managerLayoutModeOrigin: 'preserved' },
            { version: 3, managerLayoutMode: mode, managerLayoutModeOrigin: 'invalid' },
        ]) {
            const cfg = normalizeSettings(Object.freeze(raw));
            assert.deepEqual(layout(cfg), { version: 4, managerLayoutMode: mode,
                managerLayoutModePendingDefault: false, managerLayoutModeOrigin: 'preserved' });
            assert.deepEqual(layout(normalizeSettings(normalizeSettings(cfg))), layout(cfg));
            assert.equal(setManagerLayoutMode(cfg, mode), true);
            assert.equal(cfg.managerLayoutModeOrigin, 'explicit');
            assert.equal(setManagerLayoutMode(cfg, mode), false);
            assert.deepEqual(layout(normalizeSettings(JSON.parse(JSON.stringify(cfg)))), layout(cfg));
        }
    }
    const legacyFlat = migrateManagerLayout(migrateManagerLayout({}, stage), release);
    assert.equal(normalizeSettings(legacyFlat).managerLayoutMode, 'flat');
    assert.equal(normalizeSettings({ version: 5, managerLayoutMode: 'flat' }).version, 5);
});


test('live shell change uses shared anchor and does no geometry work on unchanged mode', () => {
    const modal = { dataset: { wboLayoutMode: 'classic' } };
    let measured = 0;
    const row = {
        hasAttribute: key => key === 'data-book',
        getAttribute: () => 'Fixture',
        getClientRects: () => [1],
        getBoundingClientRect: () => ({ top: modal.dataset.wboLayoutMode === 'classic' ? 105 : 65 }),
        closest: () => row,
    };
    const host = {
        scrollTop: 80,
        getClientRects: () => [1],
        getBoundingClientRect: () => { measured++; return { top: 100, left: 0, width: 300 }; },
        ownerDocument: { elementFromPoint: () => row },
        contains: el => el === row,
        querySelector: selector => selector === '[data-book="Fixture"]' ? row : null,
    };
    assert.equal(syncManagerLayoutMode(modal, { managerLayoutMode: 'classic' }, host), false);
    assert.equal(measured, 0);
    assert.equal(syncManagerLayoutMode(modal, { managerLayoutMode: 'flat' }, host), true);
    assert.equal(host.scrollTop, 40);
    assert.equal(syncManagerLayoutMode(modal, { managerLayoutMode: 'classic' }, host), true);
    assert.equal(host.scrollTop, 80);
});

function fixture(t, mode, { names = ['Alpha', 'Beta'], ...overrides } = {}) {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const settings = normalizeSettings({ managerLayoutMode: mode, autoScanNewCharacters: false, groups: [
        { id: 'g', name: 'Fixture group', collapsed: false },
        { id: 'empty', name: 'Empty', collapsed: true },
    ], assignments: { Alpha: 'g', Beta: 'g' }, ...overrides });
    const cls = classifyWorldbooks({ worldNames: names, settings, bindingMap: new Map() });
    const writes = [];
    bindPanelCallbacks({ getState: () => ({ settings, classification: cls, managerRenderRevision: 1, bindingMap: new Map() }), onMutation: async detail => { writes.push(detail); } });
    t.after(() => { manager.teardownPanels(); bindPanelCallbacks(null); disposePopoverGlobalListeners(); dom.restore(); });
    manager.openManagerModal();
    const modal = dom.doc.querySelector('.wbo-manager-modal');
    const list = modal.querySelector('#wbo-mgr-groups-list');
    // The shared mock DOM does not implement childElementCount; use actual children.
    if (list.childElementCount === undefined) Object.defineProperty(list, 'childElementCount', { get: () => list.children.length });
    return { dom, settings, modal, writes, q: selector => modal.querySelector(selector), all: selector => [...modal.querySelectorAll(selector)] };
}

for (const mode of ['classic', 'flat']) {
    test(mode + ': one shared controller/list, fold and batch actions, same rows and drag hooks across mode switching', async t => {
        const { settings, modal, writes, q, all, dom } = fixture(t, mode);
        assert.equal(modal.dataset.wboLayoutMode, mode);
        assert.equal(all('#wbo-mgr-groups-list').length, 1);
        assert.equal(all('#wbo-mgr-floating-tools').length, 1);
        const group = q('.wbo-group[data-group-id="g"]');
        const body = group.querySelector('.wbo-group-body');
        const row = q('.wbo-book-row[data-book="Alpha"]');
        assert.ok(row && row.closest('.wbo-book-item')?.parentElement === body);
        assert.ok(row.querySelector('.wbo-drag-handle'));
        assert.ok(group.querySelector('.wbo-group-header[data-drag-group-id="g"] .wbo-group-drag-handle'));
        assert.equal(row.querySelector('.wbo-book-delete-btn'), null, 'R24-35 delete is not exposed inline by default');
        assert.equal(row.querySelector('[data-book-shortcut="delete-single-book"]'), null);
        assert.ok(row.querySelector('[data-action="book-more-menu"]'));
        assert.equal(all('.wbo-book-preview').length, 0);
        assert.equal(getManagerScrollHost(q('#wbo-mgr-groups-list')), q('#wbo-mgr-groups-list'));

        q('#wbo-mgr-batch-btn').click();
        row.querySelector('.wbo-book-main').click();
        assert.ok(row.classList.contains('is-batch-selected'));
        assert.equal(q('#wbo-batch-count').textContent, '已选 1 本');
        const emptyCheck = q('.wbo-group[data-group-id="empty"] .wbo-batch-group-check');
        emptyCheck.checked = true;
        emptyCheck.dispatchEvent(new dom.MockEvent('click', { bubbles: true }));
        assert.match(q('#wbo-batch-count').textContent, /1 个空分组/);

        setManagerLayoutMode(settings, mode === 'classic' ? 'flat' : 'classic');
        assert.equal(manager.renderManagerGroupsListOnly(), false, 'mode alone must not rebuild DOM');
        assert.equal(modal.dataset.wboLayoutMode, settings.managerLayoutMode);
        assert.equal(q('.wbo-book-row[data-book="Alpha"]'), row);
        assert.ok(row.classList.contains('is-batch-selected'));
        assert.equal(q('.wbo-group[data-group-id="g"]'), group);
        assert.equal(q('.wbo-group[data-group-id="empty"] .wbo-batch-group-check'), emptyCheck);
        assert.match(q('#wbo-batch-count').textContent, /1 个空分组/);
        q('#wbo-mgr-batch-btn').click();
        group.querySelector('[data-action="toggle-group-collapse"]').click();
        assert.equal(settings.groups.find(g => g.id === 'g').collapsed, true);
        assert.equal(group.querySelector('.wbo-group-body'), null);
        group.querySelector('[data-action="toggle-group-collapse"]').click();
        assert.equal(settings.groups.find(g => g.id === 'g').collapsed, false);
        assert.ok(group.querySelector('.wbo-book-row[data-book="Alpha"]'));
        assert.ok(writes.some(w => w.foldOnly));
        const search = q('#wbo-mgr-search-input');
        search.value = 'Beta';
        search.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        await wait(130);
        assert.equal(q('.wbo-book-row[data-book="Alpha"]'), null);
        assert.ok(q('.wbo-book-row[data-book="Beta"]'));
    });
}

test('flat preview and dirty controller survive repeated live layout mode changes without remount', async t => {
    const original = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ entries: {
        0: { uid: 0, comment: 'Fixture entry', key: ['key'], content: 'original text', order: 100, displayIndex: 0 },
    } }) });
    t.after(() => { globalThis.fetch = original; });
    const { settings, modal, q, dom } = fixture(t, 'flat');
    const main = q('.wbo-book-row[data-book="Alpha"] .wbo-book-main');
    main.click();
    await wait(30);
    const preview = q('.wbo-book-item[data-book="Alpha"] .wbo-book-preview');
    assert.ok(preview?.querySelector('.wbo-acc-item'), 'real on-demand entry controller rendered');
    const ctrl = manager._activePreviewControllers.get('Alpha');
    assert.ok(ctrl);
    preview.querySelector('[data-acc-toggle="0"]').click();
    await wait(30);
    const editor = preview.querySelector('[data-acc-field="content"]');
    assert.ok(editor);
    const originalText = editor.value;
    editor.value = 'unsaved draft';
    editor.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
    assert.equal(ctrl.hasDirtyEditors(), true);
    for (const mode of ['classic', 'flat', 'classic']) {
        setManagerLayoutMode(settings, mode);
        assert.equal(syncManagerLayoutMode(modal, settings), true);
        assert.equal(q('.wbo-book-item[data-book="Alpha"] .wbo-book-preview'), preview);
        assert.equal(manager._activePreviewControllers.get('Alpha'), ctrl);
        assert.equal(preview.isConnected, true);
        assert.equal(preview.querySelector('[data-acc-field="content"]'), editor);
        assert.equal(editor.value, 'unsaved draft');
        assert.equal(ctrl.hasDirtyEditors(), true);
    }
    editor.value = originalText;
    editor.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
    assert.equal(ctrl.hasDirtyEditors(), false);
    main.click();
    assert.equal(q('.wbo-book-item[data-book="Alpha"] .wbo-book-preview'), null);
    assert.equal(manager._activePreviewControllers.has('Alpha'), false);
});

test('a drag already in flight keeps its original controller and drops on the shared group after a mode change', async t => {
    const { settings, modal, q, dom, writes } = fixture(t, 'flat');
    const row = q('.wbo-book-row[data-book="Alpha"]');
    const target = q('.wbo-group[data-group-id="empty"] .wbo-group-header');
    const transfer = { values: new Map(), setData(type, value) { this.values.set(type, value); } };
    const send = (element, type) => {
        const ev = new dom.MockEvent(type, { bubbles: true, cancelable: true });
        ev.dataTransfer = transfer;
        element.dispatchEvent(ev);
        return ev;
    };
    send(row, 'dragstart');
    assert.equal(transfer.values.get('text/plain'), 'Alpha');
    assert.ok(modal.classList.contains('is-book-dragging'));
    setManagerLayoutMode(settings, 'classic');
    assert.equal(syncManagerLayoutMode(modal, settings), true);
    assert.equal(q('.wbo-book-row[data-book="Alpha"]'), row);
    assert.equal(send(target, 'dragover').defaultPrevented, true);
    assert.equal(send(target, 'drop').defaultPrevented, true);
    await Promise.resolve();
    assert.equal(settings.assignments.Alpha, 'empty');
    assert.ok(writes.some(w => w.save));
    assert.equal(modal.classList.contains('is-book-dragging'), false);
    assert.equal(q('.wbo-drop-target'), null);
});

test('flat uses W2a large-group mutual fold, same bounded queue and minimize/restore path', async t => {
    const names = Array.from({ length: 420 }, (_, i) => 'Fixture ' + i);
    const assignments = Object.fromEntries(names.map((name, i) => [name, i < 210 ? 'a' : 'b']));
    const { modal, settings, q, all, dom } = fixture(t, 'flat', {
        names, assignments, autoCollapseLargeGroups: true,
        groups: [{ id: 'a', name: 'A', collapsed: true }, { id: 'b', name: 'B', collapsed: true }],
    });
    // Deferred append uses insertAdjacentHTML in real browsers. Preserve existing nodes
    // when translating that specific operation through the shared mock parser.
    const proto = Object.getPrototypeOf(dom.doc.createElement('div'));
    if (!proto.insertAdjacentHTML) {
        proto.insertAdjacentHTML = function (position, html) {
            assert.equal(position.toLowerCase(), 'beforeend');
            const holder = dom.doc.createElement('div');
            holder.innerHTML = html;
            for (const child of [...holder.children]) this.appendChild(child);
        };
        t.after(() => { delete proto.insertAdjacentHTML; });
    }
    const group = id => q('.wbo-group[data-group-id="' + id + '"]');
    const toggle = id => group(id).querySelector('[data-action="toggle-group-collapse"]');
    const body = id => group(id).querySelector('.wbo-group-body');
    assert.equal(body('a'), null);
    toggle('a').click();
    assert.ok(body('a').querySelector('.wbo-book-row'), 'first row is available in the same click');
    const original = body('a');
    setManagerLayoutMode(settings, 'classic');
    syncManagerLayoutMode(modal, settings);
    assert.equal(body('a'), original, 'queued body remains owned by the same controller');
    toggle('b').click();
    assert.equal(body('a'), null);
    assert.ok(body('b').querySelector('.wbo-book-row'));
    assert.equal(settings.groups.find(g => g.id === 'a').collapsed, true);
    setManagerLayoutMode(settings, 'flat');
    syncManagerLayoutMode(modal, settings);
    const activeBody = body('b');
    // Supply the two standard DOM methods/properties missing in the shared mock.
    if (!activeBody.replaceChildren) activeBody.replaceChildren = () => { activeBody.innerHTML = ''; };
    if (activeBody.childElementCount === undefined) Object.defineProperty(activeBody, 'childElementCount', { get: () => activeBody.children.length });
    manager.minimizeManagerModal();
    assert.equal(body('b'), null, 'minimizing releases the clean large group');
    assert.equal(settings.groups.find(g => g.id === 'b').collapsed, false);
    manager.openManagerModal();
    assert.ok(body('b'), 'restores previous expanded group');
    await wait(60);
    const rows = all('.wbo-book-row[data-book]').map(row => row.getAttribute('data-book'));
    assert.ok(rows.length > 0 && rows.length <= 210);
    assert.equal(new Set(rows).size, rows.length, 'no stale or duplicated row jobs');
    assert.ok(rows.every(name => assignments[name] === 'b'));
});

test('W2b-D panel-settings segmented control wires setManagerLayoutMode + syncManagerLayoutMode and clears pendingDefault on classic', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/panel-settings.js', import.meta.url), 'utf8');
    assert.match(src, /data-setting-seg="managerLayoutMode"/);
    assert.match(src, /data-setting-seg-val="flat"[^>]*>扁平浏览<\/button>/);
    assert.doesNotMatch(src, /(?:扁平浏览|经典嵌套)（默认）/);
    assert.match(src, /data-setting-seg-val="classic"[^>]*>经典嵌套/);
    assert.match(src, /setManagerLayoutMode\(settings,\s*val\)/);
    assert.match(src, /syncManagerLayoutMode\(managerModal,\s*settings\)/);
});
