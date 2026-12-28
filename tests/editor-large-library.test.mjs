import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyWorldbooks, normalizeSettings } from '../src/core.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import * as api from '../src/native-filter.js';
import { createPickerRows } from '../src/native-filter/picker-rows.js';
import { installListScrollAffordance } from '../src/native-filter/picker-height.js';
import { syncMobileEditorCharacterRows } from '../src/native-filter/dropdown-bar.js';
import { enhanceOpenEditorDropdown, cleanupOpenEditorDropdown } from '../src/native-filter/editor-dropdown.js';

function fixture(t, overrides = {}) {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const doc = dom.doc;
    const names = ['Alpha', 'Beta', 'Charlie', 'Delta', 'Echo'];
    globalThis.SillyTavern = { getContext: () => ({ world_names: names }) };
    doc.body.innerHTML = '<div id="WorldInfo"><div id="world_popup"><select id="world_editor_select"></select></div></div>';
    const select = doc.getElementById('world_editor_select');
    select.innerHTML = '<option value="">-</option>' + names.map((n, i) => `<option value="${i}">${n}</option>`).join('');
    const settings = normalizeSettings({
        groups: ['g1', 'g2', 'g3'].map(id => ({ id, name: id })),
        assignments: { Alpha: 'g3', Beta: 'g2', Charlie: 'g3', Delta: 'g1', Echo: 'g1' },
        editorHiddenGroupIds: ['g3'], showCharBooks: false, showNativeOptgroups: true,
        dropdownCollapsed: { g1: false, g2: false }, ...overrides,
    });
    const apply = () => api.applyAllNativeWorldFilters(classifyWorldbooks({ worldNames: names, settings }), settings);
    apply();
    t.after(() => {
        api.teardownNativeFilters();
        dom.restore();
    });
    const option = n => select.options.find(o => o.textContent === n);
    return { dom, doc, names, select, settings, apply, option };
}

test('ordinary selection keeps optgroups and moves the editing marker, hidden exceptions follow the selected name', t => {
    const { select, option } = fixture(t);
    const group = select.querySelector('optgroup');
    assert.equal(api.ensureEditorOptionAttached('Beta'), '1');
    assert.notEqual(select.options[1].textContent, 'Beta');
    select.value = '1';
    assert.equal(api.syncEditorBeforeOpen(), false);
    assert.equal(option('Beta').dataset.wboEditing, '1');
    select.value = '3';
    assert.equal(api.syncEditorBeforeOpen(), false);
    assert.equal(option('Beta').dataset.wboEditing, undefined);
    assert.equal(option('Delta').dataset.wboEditing, '1');
    assert.equal(select.querySelector('optgroup'), group);
    for (const name of ['Alpha', 'Beta', 'Charlie', '']) {
        if (!name) api.setCurrentlyEditingWorld(null);
        select.value = name ? api.ensureEditorOptionAttached(name) : '';
        api.syncEditorBeforeOpen();
        for (const hidden of ['Alpha', 'Charlie']) assert.equal(!!option(hidden), hidden === name);
        if (name) assert.equal(select.selectedOptions[0].textContent, name);
    }
});

test('two opening passes defer a deleted selection until one normal change', t => {
    const { select, names, apply } = fixture(t);
    select.value = '4';
    api.setCurrentlyEditingWorld('Echo');
    names.pop();
    let changes = 0;
    select.addEventListener('change', () => ++changes);
    api.syncEditorBeforeOpen();
    api.syncEditorBeforeOpen();
    assert.equal(changes, 0);
    apply();
    apply();
    assert.equal(changes, 1);
    assert.equal(select.value, '');
});

function fakeFrames(t) {
    const queue = new Map();
    const { requestAnimationFrame, cancelAnimationFrame } = globalThis;
    let id = 0;
    globalThis.requestAnimationFrame = fn => { queue.set(++id, fn); return id; };
    globalThis.cancelAnimationFrame = key => queue.delete(key);
    t.after(() => Object.assign(globalThis, { requestAnimationFrame, cancelAnimationFrame }));
    return { queue, flush() {
        for (const [key, fn] of [...queue]) if (queue.delete(key)) fn();
    } };
}

test('pin flush waits for host change, reopens synchronously and cancels on teardown', t => {
    const { select, doc } = fixture(t);
    const { queue, flush } = fakeFrames(t);
    const trigger = doc.querySelector('#wbo-mobile-editor-trigger');
    const changes = [];
    select.addEventListener('change', () => changes.push(select.value));
    trigger.click();
    doc.querySelector('[data-mp-pin="Echo"]').click();
    doc.querySelector('[data-mp-world="Beta"]').click();
    assert.deepEqual(changes, []);
    flush();
    assert.deepEqual(changes, ['1']);
    assert.ok(queue.size);
    api.syncEditorBeforeOpen();
    assert.equal(select.options[1].textContent, 'Echo');
    flush();
    assert.deepEqual(changes, ['1']);
    api.toggleWorldPinFromNative('Echo');
    api.flushPinDirtyOnClose();
    const pending = [...queue.keys()].at(-1);
    assert.ok(pending);
    api.teardownNativeFilters();
    assert.ok(!queue.has(pending));
});

test('local queue filters its own observer records, keeps external records and invalidates a stationary end', t => {
    const { dom, doc } = fixture(t);
    const { queue, flush } = fakeFrames(t);
    const list = doc.createElement('div');
    list.id = 'wbo-mp-list';
    doc.body.appendChild(list);
    list.clientHeight = 100;
    list.scrollHeight = 200;
    const hint = installListScrollAffordance(list);
    const mo = dom.observerInstances.find(o => o.target === list);
    const records = [];
    mo.takeRecords = () => records.splice(0);
    flush();
    const marker = { dataset: { wboTail: '0' }, isConnected: true, insertAdjacentHTML() {
        const row = { previousSibling: this.previousSibling, previousElementSibling: this.previousElementSibling };
        this.previousSibling = this.previousElementSibling = row;
        records.push({ target: list, addedNodes: [row], removedNodes: [] });
        list.scrollHeight += 20;
    }, remove() {} };
    const wrap = { isConnected: true, querySelectorAll: () => [marker] };
    const rows = createPickerRows(wrap, 0, null, null, { scrollList: list, batchSize: 1 });
    rows.html(Array(10).fill('x'), String);
    rows.mount();
    flush();
    flush();
    assert.equal(queue.size, 1);
    records.push({ target: list, addedNodes: [{}], removedNodes: [] });
    flush();
    assert.equal(queue.size, 2);
    flush();
    list.scrollTop = list.scrollHeight - list.clientHeight;
    list._wboSyncStickyHeadOcclusionNow();
    assert.ok(list.classList.contains('is-scroll-end'));
    flush();
    flush();
    assert.ok(!list.classList.contains('is-scroll-end'));
    rows.cancel();
    hint.disconnect();
    assert.equal(queue.size, 0);
});

test('desktop folds decorate on demand and the third global adds mirrors with independent pin gestures', async t => {
    const { doc, select, names } = fixture(t, { dropdownCollapsed: { g1: true }, editorHiddenGroupIds: [] });
    fakeFrames(t);
    const globals = doc.createElement('select');
    globals.id = 'world_info';
    globals.multiple = true;
    globals.innerHTML = select.options.slice(1).map(o => `<option value="${o.value}">${o.textContent}</option>`).join('');
    doc.body.appendChild(globals);
    const dropdown = doc.createElement('div');
    dropdown.className = 'select2-dropdown';
    dropdown.innerHTML = '<span class="select2-results"><ul class="select2-results__options"></ul></span>';
    doc.body.appendChild(dropdown);
    const list = dropdown.querySelector('ul');
    const proto = Object.getPrototypeOf(list);
    Node.DOCUMENT_POSITION_PRECEDING = 2;
    proto.compareDocumentPosition = function(other) {
        return list.children.indexOf(other) < list.children.indexOf(this) ? Node.DOCUMENT_POSITION_PRECEDING : 0;
    };
    proto.after = function(other) {
        list.insertBefore(other, list.children[list.children.indexOf(this) + 1]);
    };
    const toggle = proto.toggleAttribute;
    proto.toggleAttribute = function(key, enabled) {
        if (enabled) this.setAttribute(key, '');
        else this.removeAttribute(key);
    };
    t.after(() => {
        proto.toggleAttribute = toggle;
        delete proto.compareDocumentPosition;
        delete proto.after;
    });
    let selections = 0;
    globalThis.jQuery = () => ({
        data: key => key === 'select2' ? { $dropdown: [dropdown] } : null,
        val() { return this; }, trigger() { selections++; }, select2() { selections++; },
    });
    for (const count of [2, 3, 2]) {
        await Promise.resolve();
        globals.options.forEach(o => { o.selected = Number(o.value) < count; });
        const markup = name => `<li class="select2-results__option"><span class="wbo-s2-item" data-wbo-world="${name}"><span class="wbo-s2-right"></span></span></li>`;
        list.innerHTML = names.slice(0, 3).map(markup).join('') +
            '<li class="select2-results__option select2-results__option--group" data-wbo-dd-group="g1"><span class="select2-results__group">g1</span><ul class="select2-results__options--nested">' + markup('Delta') + '</ul></li>';
        for (const row of list.children) row.cloneNode = () => {
            const wrap = doc.createElement('div');
            wrap.innerHTML = markup(row.querySelector('.wbo-s2-item').getAttribute('data-wbo-world'));
            return wrap.children[0];
        };
        enhanceOpenEditorDropdown();
        const mirrors = list.querySelectorAll('.wbo-dd-global-mirror');
        assert.equal(mirrors.length, count === 3 ? 3 : 0);
        if (count === 3) {
            const pin = mirrors[0].querySelector('.wbo-s2-pin-btn');
            assert.ok(pin);
            pin.dispatchEvent(new Event('mousedown', { bubbles: true, cancelable: true }));
            pin.click();
            assert.equal(pin.getAttribute('aria-pressed'), 'true');
            pin.click();
            assert.equal(selections, 0);
            cleanupOpenEditorDropdown();
            mirrors[0].dispatchEvent(new Event('mousedown', { bubbles: true, cancelable: true }));
            assert.equal(selections, 0);
        } else {
            const group = list.querySelector('li[data-wbo-dd-group="g1"]');
            assert.equal(group.querySelector('.wbo-s2-pin-btn'), null);
            group.querySelector('.select2-results__group').click();
            assert.ok(group.querySelector('.wbo-s2-pin-btn'));
            group.querySelector('.select2-results__group').click();
            cleanupOpenEditorDropdown();
        }
    }
});

test('current character and mounted globals release hidden books when exemptions end', t => {
    const { doc, names, option, settings, select } = fixture(t);
    const ctx = { world_names: names, characters: [{ avatar: 'card.png' }], characterId: 0 };
    globalThis.SillyTavern = { getContext: () => ctx };
    const globals = doc.createElement('select');
    globals.id = 'world_info';
    globals.multiple = true;
    globals.innerHTML = '<option value="2">Charlie</option>';
    doc.body.appendChild(globals);
    const bindingMap = new Map([['Alpha', [{ avatar: 'card.png', charName: 'Card', source: 'primary' }]]]);
    const classification = classifyWorldbooks({ worldNames: names, settings, bindingMap });
    api.applyAllNativeWorldFilters(classification, settings, { force: true });
    assert.ok(option('Alpha'));
    ctx.characterId = null;
    globals.value = '2';
    api.syncEditorBeforeOpen();
    assert.ok(!option('Alpha'));
    assert.ok(option('Charlie'));
    globals.value = '';
    api.syncEditorBeforeOpen();
    assert.ok(!option('Charlie'));
    settings.editorHiddenGroupIds = [];
    api.syncEditorBeforeOpen();
    assert.ok(option('Charlie'));
    select.value = '2';
    settings.editorHiddenGroupIds = ['g3'];
    api.syncEditorBeforeOpen();
    assert.equal(option('Charlie').parentElement, select);
    select.value = '1';
    api.syncEditorBeforeOpen();
    assert.ok(!option('Charlie'));
});

test('a narrow tail switches to double layout and refits earlier titles at their own widths', t => {
    const { doc } = fixture(t);
    const create = doc.createElement.bind(doc);
    const measured = [];
    const context = { measureText(text) { measured.push(text); return { width: text.length * 10 }; } };
    doc.createElement = tag => tag === 'canvas' ? { getContext: () => context } : create(tag);
    const list = doc.createElement('div');
    const add = (boxWidth, labelWidth) => {
        const row = doc.createElement('div');
        row.className = 'wbo-mp-character-row';
        row.innerHTML = '<div class="wbo-mp-row-text"><span data-wbo-book-label="LongBookWithSuffix(22)"></span></div>';
        row.querySelector('div').clientWidth = boxWidth;
        row.querySelector('span').clientWidth = labelWidth;
        list.appendChild(row);
        return row;
    };
    const first = add(220, 90);
    syncMobileEditorCharacterRows(list);
    const title = first.querySelector('span');
    assert.equal(list.dataset.wboCharacterLayout, 'single');
    assert.ok(title.textContent.includes('…'));
    title.clientWidth = 260;
    const tail = add(120, 100);
    syncMobileEditorCharacterRows(list, [tail]);
    assert.equal(list.dataset.wboCharacterLayout, 'double');
    assert.equal(title.textContent, title.dataset.wboBookLabel);
    assert.ok(tail.querySelector('span').textContent.includes('…'));
    assert.equal(measured.filter(text => text === title.textContent).length, 1);
});

test('installListScrollAffordance skips scrollHeight reflow on scroll while draining and resets on complete or cancel', t => {
    const { doc } = fixture(t);
    const { flush } = fakeFrames(t);
    const list = doc.createElement('div');
    list.id = 'wbo-mp-list';
    doc.body.appendChild(list);
    list.clientHeight = 100;
    let rawScrollHeight = 300;
    let scrollHeightReads = 0;
    Object.defineProperty(list, 'scrollHeight', {
        configurable: true,
        get() {
            scrollHeightReads++;
            return rawScrollHeight;
        },
        set(v) {
            rawScrollHeight = v;
        },
    });

    const hint = installListScrollAffordance(list);
    flush(); // initial syncEnd
    assert.ok(list.classList.contains('is-scrollable'));
    scrollHeightReads = 0;

    const makeQueue = (count) => {
        const marker = {
            dataset: { wboTail: '0' },
            isConnected: true,
            insertAdjacentHTML() {
                const row = { previousSibling: this.previousSibling, previousElementSibling: this.previousElementSibling };
                this.previousSibling = this.previousElementSibling = row;
                rawScrollHeight += 40;
            },
            remove() {},
        };
        const wrap = { isConnected: true, querySelectorAll: () => [marker] };
        const q = createPickerRows(wrap, 0, null, null, { scrollList: list, batchSize: 1 });
        q.html(Array(count).fill('x'), String);
        q.mount();
        return q;
    };

    // Case A: scroll during active drain skips scrollHeight reads, then restores on completion.
    const q1 = makeQueue(2);
    list.scrollTop = 120;
    list.dispatchEvent(new Event('scroll'));
    assert.ok(list.classList.contains('is-scrolling'));
    assert.equal(scrollHeightReads, 0);

    flush(); // batch 1 of 2 (still draining)
    list.dispatchEvent(new Event('scroll'));
    assert.equal(scrollHeightReads, 0);

    flush(); // batch 2 of 2 (complete === true -> schedules syncFrame)
    assert.equal(scrollHeightReads, 0);
    list.scrollTop = rawScrollHeight - list.clientHeight;
    flush(); // runSyncFrame restores is-scrollable / is-scroll-end
    assert.ok(scrollHeightReads > 0);
    assert.ok(list.classList.contains('is-scrollable'));
    assert.ok(list.classList.contains('is-scroll-end'));

    // Case B: early cancel() resets draining and restores affordance on next frame.
    scrollHeightReads = 0;
    const q2 = makeQueue(3);
    list.scrollTop = 0;
    list.dispatchEvent(new Event('scroll'));
    assert.equal(scrollHeightReads, 0);
    q2.cancel();
    flush();
    assert.ok(scrollHeightReads > 0);
    assert.ok(list.classList.contains('is-scrollable'));
    assert.ok(!list.classList.contains('is-scroll-end'));

    hint.disconnect();
});
