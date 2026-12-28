import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyWorldbooks, normalizeSettings, SPECIAL_GROUPS } from '../src/core.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import * as api from '../src/native-filter.js';
import * as state from '../src/native-filter/runtime-state.js';
import { globalOptionTemplate, globalSelect2Matcher, enhanceOpenGlobalDropdown, resetGlobalOptionTemplateQuota } from '../src/native-filter/global-dropdown.js';
import { enforceSelect2GroupOrder } from '../src/native-filter/dropdown-order.js';
import { attachGroupedSelectControl } from '../src/native-filter/grouped-select-control.js';

function setup(t, { extraNames = [] } = {}) {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const { doc } = dom;
    const names = ['A', 'B', 'C', ...extraNames];
    const old = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ({ world_names: names }) };
    t.after(() => {
        delete globalThis.jQuery;
        api.teardownNativeFilters();
        dom.restore();
        globalThis.SillyTavern = old;
    });
    doc.body.innerHTML = '<div id="WorldInfo"><div id="world_popup"><select id="world_editor_select"></select></div><div id="WIMultiSelector"><select id="world_info"></select></div></div>';
    const editor = doc.getElementById('world_editor_select');
    const global = doc.getElementById('world_info');
    global.multiple = true;
    const options = names.map((n, i) => '<option value="' + i + '">' + n + '</option>').join('');
    editor.innerHTML = '<option value="">-</option>' + options;
    global.innerHTML = options;
    const settings = normalizeSettings({ groups: ['x', 'y'].map(id => ({ id, name: id })),
        assignments: { A: 'x', B: 'y', C: 'y', ...Object.fromEntries(extraNames.map(n => [n, 'y'])) }, editorHiddenGroupIds: ['x'], showNativeOptgroups: true,
        dropdownCollapsed: { x: true, y: false } });
    api.applyAllNativeWorldFilters(classifyWorldbooks({ worldNames: names, settings }), settings);
    state.setActiveGlobalPillId(SPECIAL_GROUPS.ALL);
    state.setSessionGlobalPillId(SPECIAL_GROUPS.ALL);
    const mount = () => {
        global.options.find(o => o.textContent === 'A').selected = true;
        api.globalSelectionChangedForEditor();
    };
    return { doc, dom, editor, global, mount, attached: () => editor.options.some(o => o.textContent === 'A') };
}

test('closed editor coalesces global changes until opening and preserves selection', t => {
    const { editor, mount, attached } = setup(t);
    editor.value = '1';
    mount();
    mount();
    assert.equal(attached(), false);
    assert.equal(api.syncEditorBeforeOpen(), true);
    assert.equal(attached(), true);
    assert.equal(api.syncEditorBeforeOpen(), false);
    assert.equal(editor.value, '1');
});

test('open mobile editor immediately refreshes native and visible books', t => {
    const { doc, mount, attached } = setup(t);
    const overlay = doc.createElement('div');
    overlay.id = 'wbo-mobile-picker-overlay';
    doc.body.appendChild(overlay);
    let calls = 0;
    overlay._wboRefreshBooks = () => calls++;
    mount();
    assert.equal(attached(), true);
    assert.equal(calls, 1);
});

test('native jump flushes before attaching a hidden exception', t => {
    const { mount, attached } = setup(t);
    mount();
    assert.equal(api.ensureEditorOptionAttached('B'), '1');
    assert.equal(attached(), true);
});

test('window capture flushes before third party document pointerdown reads', t => {
    const { editor, dom, mount, attached } = setup(t);
    api.startNativeObservers(() => {});
    mount();
    for (const fn of dom.winListeners.get('pointerdown') || []) fn({ type: 'pointerdown', target: editor });
    assert.equal(attached(), true);
});

function dropdown(t, { books = ['A'], selected = [], pill = SPECIAL_GROUPS.ALL, extraNames = [], raf = null } = {}) {
    const { doc, dom, global } = setup(t, { extraNames });
    const cancel = globalThis.cancelAnimationFrame;
    const savedRaf = globalThis.requestAnimationFrame;
    if (raf) {
        globalThis.requestAnimationFrame = raf.request;
        globalThis.cancelAnimationFrame = raf.cancel;
    } else {
        globalThis.cancelAnimationFrame = () => {};
    }
    t.after(() => {
        globalThis.cancelAnimationFrame = cancel;
        globalThis.requestAnimationFrame = savedRaf;
    });
    const dropdown = doc.createElement('div');
    dropdown.className = 'select2-dropdown';
    dropdown.innerHTML = '<span class="select2-results"><ul class="select2-results__options"></ul></span>';
    doc.body.appendChild(dropdown);
    const list = dropdown.querySelector('ul');
    const option = name => global.options.find(o => o.textContent === name);
    for (const o of global.options) o.selected = selected.includes(o.textContent);
    state.setActiveGlobalPillId(pill);
    state.setSessionGlobalPillId(pill);
    let queries = 0;
    const handlers = new Map();
    const inst = { $dropdown: [dropdown], $results: [list], on() {}, off() {},
        trigger(type) { if (type === 'query') queries++; } };
    globalThis.jQuery = el => el === global ? { data: () => inst, val: () => [],
        on(type, fn) { handlers.set(type, fn); }, off(type) { handlers.delete(type); } } : el;
    const rows = new Map();
    const open = () => {
        resetGlobalOptionTemplateQuota();
        list.innerHTML = '';
        rows.clear();
        for (const name of books) {
            const element = option(name);
            const data = { id: element.value, text: name, element };
            if (!globalSelect2Matcher({}, data)) continue;
            const row = doc.createElement('li');
            row.className = 'select2-results__option select2-results__option--selectable';
            const template = globalOptionTemplate(data, true);
            if (typeof template === 'string') row.innerHTML = template;
            else row.appendChild(template);
            Object.defineProperty(row, 'firstElementChild', { get: () => row.children[0] });
            list.appendChild(row);
            rows.set(name, row);
        }
        enhanceOpenGlobalDropdown(global);
    };
    const close = () => state.cleanupOpenGlobalDropdown(global);
    const change = () => global.dispatchEvent(new Event('change'));
    global.dataset.wboS2Ready = '1';
    open();
    return { doc, dom, global, row: rows.get(books[0]), rows, list, queries: () => queries, option, change, close, open, handlers };
}

test('all-stub global open skips requery and expands to full title, star and SVG', t => {
    const { row, list, queries } = dropdown(t);
    assert.equal(queries(), 0);
    assert.equal(row.firstElementChild.dataset.wboDeferredWorld, 'A');
    assert.equal(row.querySelector('svg'), null);
    const head = list.querySelector('[data-wbo-dd-group="x"]');
    for (const type of ['pointerdown', 'click']) head.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
    assert.ok(row.querySelector('.wbo-s2-title'));
    assert.ok(row.querySelector('.wbo-s2-pin-btn'));
    assert.ok(row.querySelector('svg'));
});

test('zero selection delta with intact rows skips query, detached result forces fallback', t => {
    const { global, row, queries } = dropdown(t);
    global.dispatchEvent(new Event('change'));
    assert.equal(queries(), 0);
    row.remove();
    global.dispatchEvent(new Event('change'));
    assert.equal(queries(), 1);
});

test('ordinary mount and immediate undo keep the same row, group and neighbor', t => {
    const { row, rows, list, option, change, queries } = dropdown(t, { books: ['B', 'C'] });
    const before = [...list.children];
    for (const selected of [true, false]) {
        option('B').selected = selected;
        change();
        assert.equal(option('B').selected, selected);
        assert.equal(row.getAttribute('aria-selected'), String(selected));
        assert.equal(row.classList.contains('select2-results__option--selected'), selected);
        assert.equal(row.dataset.wboFoldRowGroup, 'y');
        assert.equal(row.nextElementSibling, rows.get('C'));
        assert.deepEqual([...list.children], before);
        assert.equal(queries(), 0);
    }
});

test('unmount and reselect a global in its original block', t => {
    const { row, option, change, queries } = dropdown(t, { selected: ['A'] });
    for (const selected of [false, true]) {
        option('A').selected = selected;
        change();
        assert.equal(row.dataset.wboFoldRowGroup, state.ACTIVE_GLOBAL_SECTION_ID);
        assert.equal(row.getAttribute('aria-selected'), String(selected));
        assert.ok(row.isConnected);
        assert.equal(queries(), 0);
    }
});

test('external clear in another pill keeps globals, including on subsequent matching, until close', t => {
    const { rows, option, close, open, handlers, queries, list } = dropdown(t, {
        books: ['A', 'B', 'C'], selected: ['A', 'B'], pill: 'y',
    });
    for (const name of ['A', 'B']) option(name).selected = false;
    handlers.get('change.select2.wboKeepInPlace')();
    for (const name of ['A', 'B']) {
        assert.equal(rows.get(name).dataset.wboFoldRowGroup, state.ACTIVE_GLOBAL_SECTION_ID);
        assert.equal(rows.get(name).getAttribute('aria-selected'), 'false');
    }
    const data = { text: 'A', element: option('A') };
    assert.equal(globalSelect2Matcher({}, data), data);
    assert.equal(queries(), 0);
    close();
    assert.equal(handlers.size, 0);
    assert.equal(globalSelect2Matcher({}, data), null);
    assert.equal(option('A').selected, false);
    open();
    assert.equal(list.querySelector('[data-wbo-dd-group="__active_globals__"]'), null);
    assert.equal(rows.get('B').dataset.wboFoldRowGroup, 'y');
});

test('reopen settles both directions and resets the deferred template', t => {
    const { rows, option, change, open, close, queries } = dropdown(t, { books: ['B', 'C'], selected: ['C'] });
    option('B').selected = true;
    option('C').selected = false;
    change();
    const data = { id: '1', text: 'B', element: option('B') };
    assert.equal(typeof globalOptionTemplate(data, true), 'string');
    assert.equal(rows.get('B').dataset.wboFoldRowGroup, 'y');
    assert.equal(rows.get('C').dataset.wboFoldRowGroup, state.ACTIVE_GLOBAL_SECTION_ID);
    close();
    assert.equal(globalOptionTemplate(data, true).dataset.wboDeferredWorld, 'B');
    open();
    assert.equal(rows.get('B').dataset.wboFoldRowGroup, state.ACTIVE_GLOBAL_SECTION_ID);
    assert.equal(rows.get('C').dataset.wboFoldRowGroup, 'y');
    assert.equal(queries(), 0);
});

test('silent losses still recover when no change was notified', t => {
    const { option, close } = dropdown(t, { selected: ['A'] });
    option('A').selected = false;
    close();
    assert.equal(option('A').selected, true);
});

test('pin refresh uses live favorites but keeps the opening globals snapshot', t => {
    const { row, option, change, queries } = dropdown(t, { books: ['B'] });
    option('B').selected = true;
    change();
    row.querySelector('.wbo-s2-pin-btn').click();
    assert.equal(row.dataset.wboFoldRowGroup, SPECIAL_GROUPS.PINNED);
    assert.equal(option('B').selected, true);
    const afterPin = queries();
    option('B').selected = false;
    change();
    assert.equal(row.getAttribute('aria-selected'), 'false');
    assert.equal(row.dataset.wboFoldRowGroup, SPECIAL_GROUPS.PINNED);
    assert.equal(queries(), afterPin);
});

test('closing cancels pending selection work and stale callbacks cannot mutate the next session', t => {
    const { close, open, option, change, queries, rows } = dropdown(t, { books: ['B'] });
    const raf = globalThis.requestAnimationFrame;
    let pending, cancelled;
    globalThis.requestAnimationFrame = fn => { pending = fn; return 42; };
    globalThis.cancelAnimationFrame = id => { cancelled = id; };
    option('B').selected = true;
    change();
    close();
    assert.equal(cancelled, 42);
    globalThis.requestAnimationFrame = raf;
    open();
    pending();
    assert.equal(queries(), 0);
    assert.equal(rows.get('B').dataset.wboFoldRowGroup, state.ACTIVE_GLOBAL_SECTION_ID);
});

test('globalOptionTemplate caps visible direct renders at 32 per query cycle and resets on microtask or explicit reset', async t => {
    const books = Array.from({ length: 40 }, (_, i) => `G${i}`);
    const { option } = dropdown(t, { books, extraNames: books, pill: 'y' });
    resetGlobalOptionTemplateQuota();
    let direct = 0;
    let deferred = 0;
    for (let i = 0; i < books.length; i++) {
        const res = globalOptionTemplate({ id: String(i + 1), text: books[i], element: option(books[i]) }, true);
        if (typeof res === 'string') direct++;
        else if (res?.dataset?.wboDeferredWorld === books[i]) deferred++;
    }
    assert.equal(direct, 32);
    assert.equal(deferred, 8);
    await Promise.resolve();
    const afterMicrotask = globalOptionTemplate({ id: '1', text: books[0], element: option(books[0]) }, true);
    assert.equal(typeof afterMicrotask, 'string');
    for (let i = 0; i < 35; i++) globalOptionTemplate({ id: String(i + 1), text: books[i], element: option(books[i]) }, true);
    resetGlobalOptionTemplateQuota();
    const afterReset = globalOptionTemplate({ id: '1', text: books[0], element: option(books[0]) }, true);
    assert.equal(typeof afterReset, 'string');
});

test('large visible global group hydrates first 32 rows synchronously, drains rest per rAF, and cancels on close', t => {
    const books = Array.from({ length: 80 }, (_, i) => `G${i}`);
    const frames = new Map();
    let frameId = 0;
    const raf = {
        request: fn => { frames.set(++frameId, fn); return frameId; },
        cancel: id => { frames.delete(id); },
    };
    const { rows, close } = dropdown(t, { books, extraNames: books, pill: 'y', raf });
    const hydratedCount = () => books.filter(name => Boolean(rows.get(name).querySelector('.wbo-s2-title'))).length;
    const stubCount = () => books.filter(name => Boolean(rows.get(name).firstElementChild?.dataset?.wboDeferredWorld)).length;
    assert.equal(hydratedCount(), 32);
    assert.equal(stubCount(), 48);
    assert.ok(frames.size >= 1);

    const tickAll = () => {
        const current = [...frames.entries()];
        frames.clear();
        for (const [, fn] of current) fn();
    };
    tickAll();
    assert.equal(hydratedCount(), 60);
    assert.equal(stubCount(), 20);

    const remaining = [...frames.values()];
    close();
    assert.equal(frames.size, 0);
    for (const stale of remaining) stale();
    assert.equal(hydratedCount(), 60);
    assert.equal(stubCount(), 20);
});

test('scroll event prioritizes viewport-near stub rows for hydration', t => {
    const books = Array.from({ length: 80 }, (_, i) => `G${i}`);
    const frames = new Map();
    let frameId = 0;
    const raf = {
        request: fn => { frames.set(++frameId, fn); return frameId; },
        cancel: id => { frames.delete(id); },
    };
    const { rows, list } = dropdown(t, { books, extraNames: books, pill: 'y', raf });
    list.getBoundingClientRect = () => ({ top: 0, bottom: 400, height: 400 });
    for (let i = 0; i < books.length; i++) {
        const row = rows.get(books[i]);
        const top = (i - 65) * 40;
        row.getBoundingClientRect = () => ({ top, bottom: top + 40, height: 40 });
    }
    assert.equal(rows.get('G65').querySelector('.wbo-s2-title'), null);
    list.dispatchEvent(new Event('scroll'));
    const current = [...frames.entries()];
    frames.clear();
    for (const [, fn] of current) fn();
    assert.ok(rows.get('G65').querySelector('.wbo-s2-title'));
    assert.ok(rows.get('G70').querySelector('.wbo-s2-title'));
});

test('enforceSelect2GroupOrder exits in O(G) without walking row siblings when already ordered', t => {
    const { list } = dropdown(t, { books: ['A', 'B'] });
    const heads = [...list.querySelectorAll('li.select2-results__group')];
    assert.equal(heads.length, 2);
    let siblingWalks = 0;
    const realNext = heads[0].nextElementSibling;
    Object.defineProperty(heads[0], 'nextElementSibling', {
        configurable: true,
        get() {
            siblingWalks++;
            return realNext;
        },
    });
    assert.equal(enforceSelect2GroupOrder(list), false);
    assert.equal(siblingWalks, 0);
    delete heads[0].nextElementSibling;

    const secondHead = heads[1];
    const secondRow = secondHead.nextElementSibling;
    list.insertBefore(secondHead, heads[0]);
    list.insertBefore(secondRow, heads[0]);
    assert.equal(enforceSelect2GroupOrder(list), true);
    const orderedHeads = [...list.querySelectorAll('li.select2-results__group')].map(h => h.getAttribute('data-wbo-dd-group'));
    assert.deepEqual(orderedHeads, ['x', 'y']);
});

test('finish aligns 120+ global rows in place with O(heads + floating) DOM moves when mounted books float to top', t => {
    const extra = Array.from({ length: 120 }, (_, i) => `Book${String(i).padStart(3, '0')}`);
    const allNames = ['A', 'B', 'C', ...extra];
    const mountedNames = ['Book015', 'Book045', 'Book085', 'Book110'];
    const { doc, global } = setup(t, { extraNames: extra });
    const savedCancel = globalThis.cancelAnimationFrame;
    const savedRaf = globalThis.requestAnimationFrame;
    globalThis.cancelAnimationFrame = () => {};
    globalThis.requestAnimationFrame = fn => { fn(); return 1; };
    t.after(() => {
        globalThis.cancelAnimationFrame = savedCancel;
        globalThis.requestAnimationFrame = savedRaf;
    });

    for (const o of global.options) o.selected = mountedNames.includes(o.textContent);
    state.setActiveGlobalPillId(SPECIAL_GROUPS.ALL);
    state.setSessionGlobalPillId(SPECIAL_GROUPS.ALL);

    const dropdownEl = doc.createElement('div');
    dropdownEl.className = 'select2-dropdown';
    dropdownEl.innerHTML = '<span class="select2-results"><ul class="select2-results__options"></ul></span>';
    doc.body.appendChild(dropdownEl);
    const list = dropdownEl.querySelector('ul');
    const inst = { $dropdown: [dropdownEl], $results: [list], on() {}, off() {}, trigger() {} };
    globalThis.jQuery = el => el === global
        ? { data: () => inst, val: () => [], on() {}, off() {} }
        : el;
    global.dataset.wboS2Ready = '1';

    resetGlobalOptionTemplateQuota();
    for (const name of allNames) {
        const element = global.options.find(o => o.textContent === name);
        const data = { id: element.value, text: name, element };
        const row = doc.createElement('li');
        row.className = 'select2-results__option select2-results__option--selectable';
        const template = globalOptionTemplate(data, true);
        if (typeof template === 'string') row.innerHTML = template;
        else row.appendChild(template);
        Object.defineProperty(row, 'firstElementChild', { get: () => row.children[0] });
        list.appendChild(row);
    }

    let insertBeforeCalls = 0;
    let appendCalls = 0;
    const origInsertBefore = list.insertBefore.bind(list);
    const origAppend = list.append.bind(list);
    list.insertBefore = (...args) => {
        insertBeforeCalls++;
        return origInsertBefore(...args);
    };
    list.append = (...args) => {
        appendCalls++;
        return origAppend(...args);
    };

    enhanceOpenGlobalDropdown(global);

    // 4 floating mounted books + 3 group heads (globals, x, y) => strictly O(heads + floating), far below 123 rows.
    assert.ok(insertBeforeCalls + appendCalls <= 15, `expected minimal DOM moves, got insertBefore=${insertBeforeCalls}, append=${appendCalls}`);
    const children = [...list.children];
    const heads = children.filter(el => el.classList.contains('wbo-global-group-head'));
    const rowEls = children.filter(el => el.classList.contains('select2-results__option'));
    assert.equal(heads.length, 3);
    assert.equal(rowEls.length, allNames.length);
    assert.equal(children.length, heads.length + rowEls.length);
    assert.deepEqual(
        heads.map(h => h.getAttribute('data-wbo-dd-group')),
        [state.ACTIVE_GLOBAL_SECTION_ID, 'x', 'y'],
    );
    const rowName = el => el.querySelector('[data-wbo-deferred-world]')?.dataset?.wboDeferredWorld
        || el.querySelector('.wbo-s2-title')?.textContent
        || el.textContent.trim();
    const firstFourRows = children.slice(1, 5).map(rowName);
    assert.deepEqual(firstFourRows, mountedNames);
    state.cleanupOpenGlobalDropdown(global);
});

test('deferred hydrated global rows still enforce capTextBadges at most 2 text badges', t => {
    const books = Array.from({ length: 40 }, (_, i) => `BadgeBook${i}`);
    const frames = new Map();
    let frameId = 0;
    const raf = {
        request: fn => { frames.set(++frameId, fn); return frameId; },
        cancel: id => { frames.delete(id); },
    };
    const { rows } = dropdown(t, { books, extraNames: books, pill: 'y', raf });
    const targetRow = rows.get('BadgeBook35');
    // Confirm row 35 is still a deferred stub before rAF hydration.
    assert.ok(targetRow.firstElementChild?.dataset?.wboDeferredWorld);

    // Inject extra text badges inside the deferred row once hydrated by wrapping hydrate via DOM mutation after first tick:
    // Simulate a row that ends up with 4 text badges (editing, global, current-char, origin) during hydration.
    const origSetInner = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(targetRow), 'innerHTML')
        || Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    Object.defineProperty(targetRow, 'innerHTML', {
        configurable: true,
        get() { return origSetInner.get.call(this); },
        set(val) {
            origSetInner.set.call(this, val);
            const right = this.querySelector('.wbo-s2-right');
            if (right) {
                for (const [cls, text] of [
                    ['wbo-s2-badge is-editing', '编辑中'],
                    ['wbo-s2-badge is-global', '全局'],
                    ['wbo-s2-badge is-current-char', '当前角色'],
                    ['wbo-s2-badge is-origin', '来源'],
                ]) {
                    const span = document.createElement('span');
                    span.className = cls;
                    span.textContent = text;
                    right.appendChild(span);
                }
            }
        },
    });

    const current = [...frames.entries()];
    frames.clear();
    for (const [, fn] of current) fn();

    const badges = [...targetRow.querySelectorAll('.wbo-s2-right .wbo-s2-badge, .wbo-s2-right .wbo-origin-badge')];
    assert.equal(badges.length, 2);
    assert.ok(badges[0].classList.contains('is-editing'));
    assert.ok(badges[1].classList.contains('is-global'));
});

test('global dropdown renderBar rebuild releases old bar listeners and touch fallback avoids double toggle', t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { doc, dom, global } = dropdown(t, { books: ['A', 'B', 'C'], pill: SPECIAL_GROUPS.ALL });
    const fireDoc = (e) => doc.documentElement.dispatchEvent(e);
    const dropdownEl = doc.querySelector('.select2-dropdown');
    const ev = (type, target, props = {}) => {
        const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), props);
        Object.defineProperty(e, 'target', { value: target });
        return e;
    };
    const bar1 = dropdownEl.querySelector('.wbo-global-dd-bar');
    assert.ok(bar1);
    const bar1PillX = bar1.querySelector('[data-wbo-pill="x"]');
    assert.ok(bar1PillX);

    // Rebuild bar via foreign pin-changed event
    globalThis.window.dispatchEvent(new CustomEvent('wbo:pin-changed', { detail: { source: 'foreign' } }));
    const bar2 = dropdownEl.querySelector('.wbo-global-dd-bar');
    assert.ok(bar2 && bar2 !== bar1);
    const bar2PillX = bar2.querySelector('[data-wbo-pill="x"]');
    assert.ok(bar2PillX);

    // Old bar1 click must no longer switch active pill
    bar1.dispatchEvent(ev('click', bar1PillX, { pointerId: 10, detail: 1 }));
    assert.equal(state._activeGlobalPillId, SPECIAL_GROUPS.ALL);

    // New bar2 touch fallback activates pill once, and trailing native click is deduplicated (no double toggle back to ALL)
    const origElemFromPoint = doc.elementFromPoint;
    doc.elementFromPoint = () => bar2PillX;
    t.after(() => { doc.elementFromPoint = origElemFromPoint; });
    fireDoc(ev('pointerdown', bar2PillX, { pointerType: 'touch', pointerId: 11, clientX: 12, clientY: 12 }));
    fireDoc(ev('pointerup', bar2PillX, { pointerType: 'touch', pointerId: 11, clientX: 12, clientY: 12 }));
    t.mock.timers.tick(80);
    assert.equal(state._activeGlobalPillId, 'x');

    // Trailing native click after fallback must not toggle 'x' back to ALL
    bar2.dispatchEvent(ev('click', bar2PillX, { pointerId: 11, detail: 1 }));
    assert.equal(state._activeGlobalPillId, 'x');

    state.cleanupOpenGlobalDropdown(global);
    // After cleanup, bar2 clicks have no effect
    const bar2PillY = bar2.querySelector('[data-wbo-pill="y"]');
    bar2.dispatchEvent(ev('click', bar2PillY, { pointerId: 12, detail: 1 }));
    assert.equal(state._activeGlobalPillId, 'x');
});

test('global dropdown ResizeObserver coalesces selection height changes >= 1px via rAF and disconnects on cleanup', t => {
    const frames = new Map();
    let frameId = 0;
    const raf = {
        request: fn => { frames.set(++frameId, fn); return frameId; },
        cancel: id => { frames.delete(id); },
    };
    const origRO = globalThis.ResizeObserver;
    const roInstances = [];
    globalThis.ResizeObserver = class MockResizeObserver {
        constructor(cb) {
            this.cb = cb;
            this.observed = [];
            this.disconnected = false;
            roInstances.push(this);
        }
        observe(el) { this.observed.push(el); }
        disconnect() { this.disconnected = true; }
    };
    t.after(() => { globalThis.ResizeObserver = origRO; });

    const { doc, global } = setup(t);
    const savedRaf = globalThis.requestAnimationFrame;
    const savedCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = raf.request;
    globalThis.cancelAnimationFrame = raf.cancel;
    t.after(() => {
        globalThis.requestAnimationFrame = savedRaf;
        globalThis.cancelAnimationFrame = savedCancel;
    });

    const selectionEl = doc.createElement('span');
    selectionEl.className = 'select2-selection select2-selection--multiple';
    let selectionHeight = 38;
    selectionEl.getBoundingClientRect = () => ({ top: 0, left: 0, width: 320, height: selectionHeight, bottom: selectionHeight, right: 320 });
    global.parentElement.appendChild(selectionEl);

    const dropdownEl = doc.createElement('div');
    dropdownEl.className = 'select2-dropdown';
    dropdownEl.innerHTML = '<span class="select2-results"><ul class="select2-results__options"></ul></span>';
    doc.body.appendChild(dropdownEl);
    const list = dropdownEl.querySelector('ul');
    let repositionCalls = 0;
    const inst = {
        $dropdown: [dropdownEl],
        $results: [list],
        dropdown: { _positionDropdown() { repositionCalls++; } },
        on() {},
        off() {},
        trigger() {},
    };
    globalThis.jQuery = el => el === global
        ? { data: () => inst, val: () => [], on() {}, off() {} }
        : el;

    enhanceOpenGlobalDropdown(global);
    const ro = roInstances.find(item => item.observed.includes(selectionEl));
    assert.ok(ro, 'ResizeObserver should observe .select2-selection');
    assert.equal(ro.disconnected, false);
    assert.equal(repositionCalls, 0);

    // Flush any unrelated rAFs from open
    for (const [id, fn] of [...frames.entries()]) { frames.delete(id); fn(); }
    assert.equal(repositionCalls, 0);

    // Unchanged height & sub-1px delta must not schedule reposition
    ro.cb([{ target: selectionEl }]);
    selectionHeight = 38.6;
    ro.cb([{ target: selectionEl }]);
    for (const [id, fn] of [...frames.entries()]) { frames.delete(id); fn(); }
    assert.equal(repositionCalls, 0);

    // Multiple >= 1px height growth events in same frame coalesce into a single _positionDropdown()
    selectionHeight = 64;
    ro.cb([{ target: selectionEl }]);
    selectionHeight = 90;
    ro.cb([{ target: selectionEl }]);
    for (const [id, fn] of [...frames.entries()]) { frames.delete(id); fn(); }
    assert.equal(repositionCalls, 1);

    // Shrink >= 1px triggers one more reposition
    selectionHeight = 38;
    ro.cb([{ target: selectionEl }]);
    for (const [id, fn] of [...frames.entries()]) { frames.delete(id); fn(); }
    assert.equal(repositionCalls, 2);

    // Pending resize + cleanup cancels rAF and disconnects observer
    selectionHeight = 72;
    ro.cb([{ target: selectionEl }]);
    state.cleanupOpenGlobalDropdown(global);
    assert.equal(ro.disconnected, true);
    for (const [id, fn] of [...frames.entries()]) { frames.delete(id); fn(); }
    assert.equal(repositionCalls, 2);
});

function frameClock() {
    const queue = new Map();
    let id = 0;
    return {
        request(fn) { queue.set(++id, fn); return id; },
        cancel(key) { queue.delete(key); },
        tick() { for (const [key, fn] of [...queue]) if (queue.delete(key)) fn(); },
    };
}

test('expanding x preserves unfinished titles and stars in y', t => {
    const extraNames = Array.from({ length: 80 }, (_, i) => 'G' + String(i).padStart(2, '0'));
    const raf = frameClock();
    const { list, rows } = dropdown(t, { books: ['A', ...extraNames], extraNames, raf });
    const stubs = () => extraNames.filter(n => rows.get(n).firstElementChild.dataset.wboDeferredWorld).length;
    assert.equal(stubs(), 48);
    const x = list.querySelector('[data-wbo-dd-group="x"]');
    for (const type of ['pointerdown', 'click']) x.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
    assert.ok(rows.get('A').querySelector('.wbo-s2-title'));
    list.dispatchEvent(new Event('scroll'));
    for (let i = 0; i < 12; i++) raf.tick();
    assert.equal(stubs(), 0);
    for (const row of rows.values()) {
        assert.ok(row.querySelector('.wbo-s2-title'));
        assert.equal(row.querySelectorAll('.wbo-s2-pin-btn').length, 1);
        assert.ok(row.querySelectorAll('.wbo-s2-badge').length <= 2);
    }
});

for (const wrapped of [false, true]) test('reorder complete groups, wrapped=' + wrapped, t => {
    const { list, rows, doc } = dropdown(t, { books: ['A', 'B'] });
    const [x, y] = list.querySelectorAll('li.select2-results__group');
    const block = (head, row) => {
        if (!wrapped) return [head, row];
        const wrapper = doc.createElement('li');
        wrapper.className = 'select2-results__option--group';
        wrapper.append(head, row);
        return [wrapper];
    };
    const first = block(x, rows.get('A'));
    const second = block(y, rows.get('B'));
    const before = doc.createElement('div'), after = doc.createElement('div');
    const third = doc.createElement('li');
    third.className = 'select2-results__group';
    third.dataset.wboDdGroup = 'other';
    list.innerHTML = '';
    list.append(before, third, ...second, ...first, after);
    rows.get('B').focus({ preventScroll: true });
    const active = doc.activeElement;
    assert.equal(enforceSelect2GroupOrder(list), true);
    const expected = [before, ...first, ...second, third, after];
    assert.equal(list.children.length, expected.length);
    expected.forEach((node, i) => assert.ok(node === list.children[i]));
    assert.ok(doc.activeElement === active);
    assert.equal(enforceSelect2GroupOrder(list), false);
});

test('scroll hydrates the actual viewport with a bounded number of probes', t => {
    const extraNames = Array.from({ length: 160 }, (_, i) => 'G' + i);
    const raf = frameClock();
    const { list, rows } = dropdown(t, { books: extraNames, extraNames, raf, pill: 'y' });
    let reads = 0, offset = 0;
    list.getBoundingClientRect = () => ({ top: 0, bottom: 400, height: 400 });
    extraNames.forEach((name, i) => {
        rows.get(name).getBoundingClientRect = () => {
            const top = (i - offset) * 40 - 10;
            reads++;
            return { top, bottom: top + 40, height: 40 };
        };
    });
    for (offset of [0, 149, 80, 62]) {
        reads = 0;
        list.dispatchEvent(new Event('scroll'));
        raf.tick();
        assert.ok(reads > 0 && reads <= 48);
        assert.ok(rows.get(extraNames[offset]).querySelector('.wbo-s2-title'));
    }
});

test('collapsing x preserves all 82 book identities in expanded y', t => {
    const extraNames = Array.from({ length: 80 }, (_, i) => 'G' + String(i).padStart(2, '0'));
    const raf = frameClock();
    const { doc } = setup(t, { extraNames });
    globalThis.requestAnimationFrame = raf.request;
    globalThis.cancelAnimationFrame = raf.cancel;
    const el = doc.createElement('select');
    el.innerHTML = ['A', 'B', 'C', ...extraNames].map((n, i) => '<option value="' + i + '">' + n + '</option>').join('');
    doc.body.appendChild(el);
    attachGroupedSelectControl(el);
    el.nextElementSibling.click();
    const list = doc.querySelector('#wbo-pop-list');
    const x = list.querySelector('[data-pop-toggle="x"]');
    const y = list.querySelector('[data-pop-toggle="y"]');
    assert.equal(y.getAttribute('aria-expanded'), 'true');
    assert.equal(x.getAttribute('aria-expanded'), 'true');
    for (const mark of list.querySelectorAll('template[data-wbo-tail]')) {
        mark.insertAdjacentHTML ??= (pos, html) => {
            assert.equal(pos, 'beforebegin');
            const temp = doc.createElement('div');
            temp.innerHTML = html;
            for (const row of [...temp.children]) mark.parentElement.insertBefore(row, mark);
        };
    }
    x.click();
    assert.equal(x.getAttribute('aria-expanded'), 'false');
    for (let i = 0; i < 15; i++) raf.tick();
    const ids = [...y.closest('.wbo-mp-sec').querySelectorAll('[data-pop-val]')].map(row => row.dataset.popVal);
    assert.deepEqual(ids, Array.from({ length: 82 }, (_, i) => String(i + 1)));
});
