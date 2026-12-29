import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { installMockNativeFilterDom, normalizeSettings, SPECIAL_GROUPS } from './core-prelude.mjs';
import { FAVORITE_ENTRIES_STORE_WORLD_NAME as internal } from '../src/core.js';
import { syncFallbackSettingsData } from '../src/host.js';
import * as native from '../src/native-filter.js';
import * as state from '../src/native-filter/runtime-state.js';

let seq = 0;
async function boot(t, { mobile = false, selected = [] } = {}) {
    const dom = installMockNativeFilterDom({ innerWidth: mobile ? 390 : 1200, innerHeight: 820 });
    const { doc } = dom;
    const oldFetch = globalThis.fetch;
    const oldIdle = globalThis.requestIdleCallback;
    const oldTimeout = globalThis.setTimeout, oldClear = globalThis.clearTimeout;
    const timers = new Map(), handles = new Map(), instances = new Map();
    let id = 0;
    globalThis.setTimeout = (fn, ms = 0) => { timers.set(++id, { fn, ms }); return id; };
    globalThis.clearTimeout = key => timers.delete(key);
    globalThis.requestIdleCallback = fn => { fn(); return 1; };
    const drain = ms => {
        for (const [key, task] of [...timers]) {
            if (task.ms === ms && timers.delete(key)) task.fn();
        }
    };
    const pending = ms => [...timers.values()].filter(task => task.ms === ms);
    const names = ['A', 'B', 'C', 'Hidden', internal];
    const lore = [{ name: 'Card', extraBooks: ['B'] }];
    const settings = normalizeSettings({
        autoScanNewCharacters: false, showNativeOptgroups: true, pinnedBooks: ['C'],
        groups: ['one', 'two', 'excluded'].map(id => ({ id, name: id })),
        assignments: { A: 'one', C: 'two', Hidden: 'excluded' },
        globalHiddenGroupIds: [SPECIAL_GROUPS.CHARACTER, 'excluded'], editorHiddenGroupIds: [],
    });
    const ctx = {
        world_names: names, getWorldInfoNames: () => names,
        characters: [{ avatar: 'Card.png', name: 'Card', data: { extensions: {} } }],
        powerUserSettings: { personas: { p: 'Person' }, persona_descriptions: { p: { lorebook: 'A' } } },
        extensionSettings: { worldbook_organizer: settings }, saveSettingsDebounced() {},
        eventSource: new EventEmitter(),
        eventTypes: { APP_READY: 'ready', WORLDINFO_SETTINGS_UPDATED: 'wi', CHARACTER_EDITED: 'edit' },
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ world_info: { charLore: lore } }) });
    await syncFallbackSettingsData(true);
    doc.body.innerHTML = '<div id="WorldInfo"><div id="WIMultiSelector"><select id="world_info"></select></div><div id="world_popup"><select id="world_editor_select"></select></div></div>';
    const primary = doc.getElementById('world_info'), editor = doc.getElementById('world_editor_select');
    const writes = { primary: 0, editor: 0 };
    const options = names.map((n, i) => '<option value="' + i + '">' + n + '</option>').join('');
    primary.multiple = true;
    primary.innerHTML = options;
    editor.innerHTML = '<option value="">-</option>' + options;
    for (const opt of primary.options) opt.selected = selected.includes(opt.textContent);
    for (const [key, select] of Object.entries({ primary, editor })) {
        select.replaceChildren = () => {
            writes[key]++;
            for (const node of [...select.children]) node.remove();
        };
    }
    const select2 = select => {
        const instance = { open: false, isOpen() { return this.open; }, options: { options: {} } };
        instances.set(select, instance);
        return instance;
    };
    select2(primary);
    if (!mobile) select2(editor);
    const handler = (target, event, selector = '') => handles.get(target)?.get(event + selector);
    globalThis.jQuery = target => ({
        data: key => key === 'select2' ? instances.get(target) : null,
        hasClass: () => false, trigger() {}, select2(action) { if (action === 'close') instances.get(target).open = false; },
        on(event, ...args) {
            if (!handles.has(target)) handles.set(target, new Map());
            handles.get(target).set(event + (args.length > 1 ? args[0] : ''), args.at(-1));
        },
        off(event) {
            if (event === '.wbo') handles.delete(target);
            else handles.get(target)?.delete(event);
        },
    });
    const app = await import('../index.js?activation=' + (++seq));
    t.after(() => {
        try { app.onDisable(); } finally {
            globalThis.setTimeout = oldTimeout;
            globalThis.clearTimeout = oldClear;
            globalThis.requestIdleCallback = oldIdle;
            globalThis.fetch = oldFetch;
            dom.restore();
        }
    });
    ctx.eventSource.emit('ready');
    for (let i = 0; i < 20 && !ctx.eventSource.listenerCount('wi'); i++) await setImmediate();
    assert.equal(ctx.eventSource.listenerCount('wi'), 1);
    const emit = (event, target) => handler(window, 'select2:' + event + '.wboEditorOpen')({ target });
    const open = (select = primary) => {
        emit('opening', select);
        instances.get(select).open = true;
        emit('open', select);
    };
    const close = (select = primary) => {
        instances.get(select).open = false;
        emit('close', select);
    };
    const option = name => primary.options.find(o => o.textContent === name);
    const notify = () => handler(doc, 'change.wbo', '#world_info')({ target: primary });
    const change = name => {
        const opt = option(name);
        opt.selected = !opt.selected;
        notify();
    };
    const update = () => ctx.eventSource.emit('wi');
    const toggle = name => { change(name); update(); };
    writes.primary = writes.editor = 0;
    return { app, ctx, doc, settings, lore, names, primary, editor, option, open, close, emit,
        change, notify, update, toggle, drain, pending, timers, writes, select2, handles };
}

test('index change → WI settings preserves classification and both option trees through repeated toggles', async t => {
    const f = await boot(t);
    const original = state._latestClassification;
    f.open();
    f.writes.primary = 0; // Measure from the first interaction, after initial Select2 patching.
    for (const name of ['A', 'C', 'A', 'C']) {
        f.toggle(name);
        assert.equal(f.pending(80).length, 0);
        f.drain(80);
        f.drain(60);
    }
    f.close();
    f.drain(0);
    assert.equal(state._latestClassification, original);
    assert.deepEqual(f.writes, { primary: 0, editor: 0 });
    assert.equal(f.primary.selectedOptions.length, 0);
    assert.equal(original.byName.get('C').isPinned, true);
});

for (const mobile of [false, true]) test((mobile ? 'mobile' : 'desktop') + ' editor consumes pending order once after global close', async t => {
    const f = await boot(t, { mobile });
    f.open();
    f.writes.primary = 0;
    f.toggle('C');
    f.close();
    f.drain(0);
    assert.deepEqual(f.writes, { primary: 0, editor: 0 });
    if (mobile) {
        f.doc.getElementById('wbo-mobile-editor-trigger').click();
        assert.ok(f.doc.getElementById('wbo-mobile-picker-overlay'));
    } else f.emit('opening', f.editor);
    assert.equal(f.editor.options.find(opt => opt.value !== '').textContent, 'C');
    assert.equal(f.editor.options.find(opt => opt.textContent === 'C').parentElement, f.editor);
    assert.equal(native.syncEditorBeforeOpen(), false);
    assert.deepEqual(f.writes, { primary: 0, editor: 1 });
});

for (const immediate of [true, false]) test('hidden and internal removals settle only once on ' + (immediate ? 'rapid reopen' : 'close'), async t => {
    const f = await boot(t, { selected: ['Hidden', internal] });
    f.open();
    f.writes.primary = 0;
    const hidden = f.option('Hidden'), store = f.option(internal);
    f.toggle('Hidden');
    f.toggle(internal);
    assert.equal(f.pending(80).length, 0);
    assert.equal(f.option('Hidden'), hidden);
    assert.equal(f.option(internal), store);
    assert.deepEqual(f.writes, { primary: 0, editor: 0 });
    f.close();
    const stale = f.pending(0).map(task => task.fn);
    if (!immediate) f.drain(0);
    f.open();
    for (const fn of stale) fn();
    assert.equal(f.option('Hidden'), undefined);
    assert.equal(f.option(internal), undefined);
    assert.deepEqual(f.writes, { primary: 1, editor: 0 });
});

for (const name of ['Hidden', internal]) test('settle only the deactivated exception ' + name, async t => {
    const f = await boot(t, { selected: [name, 'C'] });
    f.open();
    f.writes.primary = 0;
    f.toggle(name);
    assert.equal(f.option(name).selected, false);
    assert.equal(f.pending(80).length, 0);
    f.close();
    f.drain(0);
    assert.equal(f.option(name), undefined);
    assert.equal(f.option('C').selected, true);
    assert.deepEqual(f.writes, { primary: 1, editor: 0 });
});

test('undo of hidden removal keeps its option and skips settlement', async t => {
    const f = await boot(t, { selected: ['Hidden'] });
    f.open();
    f.writes.primary = 0;
    f.toggle('Hidden');
    f.toggle('Hidden');
    f.close();
    f.drain(0);
    assert.equal(f.option('Hidden').selected, true);
    assert.equal(f.writes.primary, 0);
});

for (const [reason, mutate] of Object.entries({
    add: f => f.names.push('New'),
    remove: f => f.names.pop(),
    rename: f => f.names[1] = 'Renamed',
    reorder: f => f.names.reverse(),
    charLore: f => f.lore[0].extraBooks[0] = 'C',
    primaryBinding: f => f.ctx.characters[0].data.extensions.world = 'A',
    persona: f => f.ctx.powerUserSettings.persona_descriptions.p.lorebook = 'C',
    group: f => f.settings.groups[0].name = 'Renamed',
    assignment: f => f.settings.assignments.A = 'two',
    override: f => f.settings.charBookOverrides.C = 'include_in_char',
    visibility: f => f.settings.globalHiddenGroupIds.push('two'),
    nonauthoritative: f => f.ctx.getWorldInfoNames = () => [],
    interrupted: f => f.ctx.eventSource.emit('edit'),
    stale: (_, t) => {
        const now = Date.now();
        t.mock.method(Date, 'now', () => now + 1000);
    },
    replacedInstance: f => f.select2(f.primary).open = true,
    cachedBinding: f => f.settings.cachedCharBindings['Card.png'].primary = 'A',
    silentSelection: f => f.option('C').selected = true,
})) test('WI refresh is not suppressed for ' + reason, async t => {
    const f = await boot(t);
    f.open();
    const original = state._latestClassification;
    f.change('A');
    mutate(f, t);
    f.update();
    assert.equal(f.pending(80).length, 1);
    f.drain(80);
    assert.notEqual(state._latestClassification, original);
    f.drain(60);
    if (reason === 'reorder') assert.equal(f.option('A').value, String(f.names.indexOf('A')));
});

test('unassociated, no-op and duplicate notifications fall back to normal refresh', async t => {
    const f = await boot(t);
    f.open();
    f.update();
    assert.equal(f.pending(80).length, 1);
    f.drain(80);
    f.drain(60);
    f.notify();
    f.update();
    assert.equal(f.pending(80).length, 1);
    f.drain(80);
    f.drain(60);
    f.toggle('A');
    assert.equal(f.pending(80).length, 0);
    f.update();
    assert.equal(f.pending(80).length, 1);
});

test('an open clone cannot suppress a closed primary refresh', async t => {
    const f = await boot(t);
    const clone = f.doc.createElement('select');
    clone.id = 'world_info_clone';
    clone.multiple = true;
    clone.innerHTML = f.primary.innerHTML;
    f.doc.body.appendChild(clone);
    f.select2(clone);
    f.open(clone);
    f.toggle('A');
    assert.equal(f.pending(80).length, 1);
    f.drain(80);
    f.drain(60);
    assert.ok(f.writes.primary > 0);
});

for (const disable of [true, false]) test((disable ? 'onDisable' : 'teardown') + ' cancels settlement and prevents late work', async t => {
    const f = await boot(t, { selected: ['Hidden'] });
    f.open();
    f.toggle('Hidden');
    f.close();
    const queued = f.pending(0);
    assert.ok(queued.length);
    if (disable) f.app.onDisable();
    else native.teardownNativeFilters();
    assert.equal(native.consumePrimaryGlobalChange(), false);
    assert.equal(state._openGlobalDropdownCleanups.size, 0);
    assert.equal(state._observersActive, false);
    assert.ok(!f.handles.get(window)?.has('select2:close.wboEditorOpen'));
    if (disable) {
        assert.equal(f.ctx.eventSource.listenerCount('wi'), 0);
        assert.equal(f.handles.has(f.doc), false);
    }
    const before = { ...f.writes };
    for (const task of queued) {
        assert.ok(![...f.timers.values()].includes(task));
        task.fn();
    }
    assert.deepEqual(f.writes, before);
});

test('one bubbling primary clear synchronizes a reversed clone once and preserves clone-only selections', async t => {
    const f = await boot(t, { selected: ['A', 'C'] });
    const clone = f.doc.createElement('select');
    clone.setAttribute('id', 'world_info_clone');
    clone.multiple = true;
    clone.innerHTML = '<option value="0" selected>C</option><option value="2" selected>A</option>'
        + '<option value="9" selected>Clone only</option>';
    f.primary.parentNode.appendChild(clone);
    f.select2(clone);
    assert.equal(clone.selectedOptions.length, 3);
    assert.ok(state.getGlobalSelectEls().includes(clone));
    const changes = [];
    f.doc.addEventListener('change', event => changes.push(event.target.id));
    for (const option of [...f.primary.selectedOptions]) option.selected = false;
    f.primary.dispatchEvent(new Event('input', { bubbles: true }));
    assert.deepEqual(changes, []);
    f.primary.dispatchEvent(new Event('change', { bubbles: true }));
    assert.deepEqual(changes, ['world_info_clone', 'world_info']);
    assert.deepEqual([...clone.selectedOptions].map(o => o.textContent), ['Clone only']);
    assert.equal(f.primary.selectedOptions.length, 0);
});
