import test from 'node:test';
import assert from 'node:assert/strict';
import { bindDebouncedImeSearch, bindPickerImeSearch } from '../src/search-input-helper.js';
import { createSelect2Drilldown, renderDrilldownBackbar, drilldownEmptyText } from '../src/native-filter/drilldown-controller.js';

const tick = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
class Input extends EventTarget {
    value = '';
    send(type, value, props = {}) {
        this.value = value;
        const event = Object.assign(new Event(type), props);
        this.dispatchEvent(event);
    }
}

test('R21 IME cancels pending pinyin, suppresses intermediate blank and commits Chinese once', async () => {
    const input = new Input();
    const received = [];
    const binding = bindDebouncedImeSearch(input, value => received.push(value), { delay: 8 });
    input.send('input', 'old');
    await tick();
    input.send('input', 'n');
    input.send('compositionstart', 'n');
    input.send('input', 'ni', { isComposing: true });
    input.send('input', '', { isComposing: true });
    await tick();
    assert.deepEqual(received, ['old']);
    input.send('compositionend', '');
    input.send('input', '你');
    input.send('input', '你');
    await tick();
    input.send('input', '你');
    await tick();
    assert.deepEqual(received, ['old', '你']);
    input.send('input', '', { inputType: 'deleteContentBackward' });
    await tick();
    assert.deepEqual(received, ['old', '你', '']);
    binding.dispose();
});

test('R21 generation reset, aborted lifecycle and repeated composition do not render stale queries', async () => {
    const input = new Input();
    const received = [];
    const controller = new AbortController();
    const binding = bindDebouncedImeSearch(input, value => received.push(value), { delay: 8, signal: controller.signal });
    input.send('input', 'one');
    binding.reset();
    await tick();
    assert.deepEqual(received, []);
    input.send('compositionstart', 'p');
    input.send('compositionend', '甲');
    input.send('compositionstart', 'y');
    input.send('compositionend', '乙');
    await tick();
    assert.deepEqual(received, ['乙']);
    input.send('input', 'stale');
    controller.abort();
    input.send('input', 'closed');
    await tick();
    assert.deepEqual(received, ['乙']);
});

test('R21 a reverted pending query resumes cancelled rows without committing duplicate search', async () => {
    const input = new Input();
    let pending = 0, reverted = 0, commits = 0;
    const binding = bindDebouncedImeSearch(input, () => commits++, {
        delay: 8, onPending: () => pending++, onRevert: () => reverted++,
    });
    input.send('input', 't');
    input.send('input', 'te');
    input.send('input', '');
    await tick();
    assert.deepEqual([pending, reverted, commits], [1, 1, 0]);
    binding.dispose();
});

test('R21 explicit clear commits immediately once and reset updates clear affordance', async () => {
    const input = new Input();
    const clear = new EventTarget();
    input.parentElement = { querySelector: () => clear };
    const received = [];
    const controller = new AbortController();
    const binding = bindPickerImeSearch(input, v => received.push(v), { delay: 8, signal: controller.signal });
    input.send('input', '甲');
    await tick();
    assert.equal(clear.hidden, false);
    input.send('compositionstart', '甲n');
    clear.dispatchEvent(new Event('click'));
    assert.equal(input.value, '甲n');
    input.send('compositionend', '甲你');
    await tick();
    clear.dispatchEvent(new Event('click'));
    clear.dispatchEvent(new Event('click'));
    assert.deepEqual(received, ['甲', '甲你', '']);
    assert.equal(clear.hidden, true);
    input.send('input', 'stale');
    binding.reset();
    await tick();
    assert.equal(clear.hidden, true);
    controller.abort();
});

class Element {
    constructor(tag = 'div') {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.dataset = {};
        this.className = '';
        this.listeners = new Map();
        this.classList = {
            contains: name => this.className.split(' ').includes(name),
            add: name => { if (!this.classList.contains(name)) this.className += ' ' + name; },
            remove: (...names) => { this.className = this.className.split(' ').filter(n => !names.includes(n)).join(' '); },
            toggle: (name, on) => on ? this.classList.add(name) : this.classList.remove(name),
        };
    }
    setAttribute() {}
    get firstChild() { return this.children[0]; }
    get isConnected() { return Boolean(this.parentElement); }
    appendChild(child) {
        if (child.fragment) { for (const item of [...child.children]) this.appendChild(item); return child; }
        child.remove();
        this.children.push(child); child.parentElement = this; return child;
    }
    insertBefore(child, before) {
        child.remove();
        this.children.splice(this.children.indexOf(before), 0, child); child.parentElement = this;
    }
    replaceChildren(...nodes) { for (const child of [...this.children]) child.remove(); nodes.forEach(node => this.appendChild(node)); }
    remove() {
        if (!this.parentElement) return;
        this.parentElement.children = this.parentElement.children.filter(el => el !== this);
        this.parentElement = null;
    }
    querySelectorAll(selector) {
        const classes = selector.split(',').map(s => s.trim().slice(1));
        return this.children.flatMap(el => [...(classes.some(c => el.classList.contains(c)) ? [el] : []), ...el.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type, callback) { this.listeners.set(type, [...(this.listeners.get(type) || []), callback]); }
    emit(type, props = {}) {
        const event = { preventDefault() { this.prevented = true; }, stopPropagation() {}, ...props };
        for (const callback of this.listeners.get(type) || []) callback(event);
        return event;
    }
}

function fakeDom(t) {
    const old = [globalThis.document, globalThis.HTMLElement, globalThis.localStorage, globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame];
    globalThis.HTMLElement = Element;
    globalThis.document = { createElement: tag => new Element(tag), createDocumentFragment: () => Object.assign(new Element(), { fragment: true }) };
    const storage = new Map();
    globalThis.localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
    globalThis.requestAnimationFrame = cb => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = clearTimeout;
    t.after(() => [globalThis.document, globalThis.HTMLElement, globalThis.localStorage, globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = old);
}

test('R21 backbar keeps live pointer target when counts update and does not double activate', t => {
    fakeDom(t);
    let backs = 0;
    const bar = renderDrilldownBackbar({ title: '甲组', count: 10, onBack: () => backs++ });
    const button = bar.querySelector('.wbo-dd-back-btn');
    assert.equal(button.emit('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 0, clientY: 0 }).prevented, true);
    renderDrilldownBackbar({ bar, title: '甲组', count: 20, onBack: () => backs++ });
    assert.equal(bar.querySelector('.wbo-dd-back-btn'), button);
    button.emit('pointerup', { pointerId: 1, clientX: 0, clientY: 0 });
    button.emit('click', { detail: 1 });
    assert.equal(backs, 1);
    button.emit('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 0, clientY: 0 });
    button.emit('pointerup', { pointerId: 2, clientX: 9, clientY: 0 });
    button.emit('click', { detail: 1 });
    assert.equal(backs, 1);
    button.emit('click', { detail: 0 });
    assert.equal(backs, 2);
});

test('R21 native drilldown scoped zero shows explicit empty, full-library action queries and updates actual count', t => {
    fakeDom(t);
    const host = new Element(), list = new Element('ul');
    host.appendChild(list);
    const groups = [{ id: 'a', name: '甲组', count: 476 }, { id: 'b', name: '乙组', count: 1 }];
    const index = { groups, buckets: new Map([['a', new Set(['a'])], ['b', new Set(['b'])]]) };
    let queries = 0, refreshes = 0, searching = false;
    const dd = createSelect2Drilldown({ scope: 'unit', list, index, query() { queries++; }, refresh() { refreshes++; },
        clearSearch() { searching = false; }, cancelRows() {}, clearRows() { list.replaceChildren(); } });
    const directory = host.querySelector('.wbo-dd-dir-list');
    directory.children[0].emit('click');
    assert.equal(queries, 1);
    searching = true;
    const scoped = dd.sync(searching);
    assert.deepEqual([...scoped.names], ['a']);
    const empty = dd.results([], true)[0];
    assert.equal(empty.textContent, '「甲组」内无匹配世界书');
    const bar = host.querySelector('.wbo-dd-group-backbar');
    assert.equal(bar.querySelector('.wbo-dd-group-count').textContent, '0');
    bar.querySelector('.wbo-dd-search-all-btn').emit('click');
    assert.equal(queries, 2);
    assert.equal(refreshes, 2);
    assert.equal(dd.sync(searching).names, null);
    const match = new Element('li');
    assert.deepEqual(dd.results([match], true), [match]);
    assert.equal(empty.isConnected, false);
    assert.equal(bar.querySelector('.wbo-dd-group-title').textContent, '全部世界书');
    assert.equal(bar.querySelector('.wbo-dd-group-count').textContent, '1');
    assert.equal(bar.querySelector('.wbo-dd-search-all-btn'), null);
    bar.querySelector('.wbo-dd-back-btn').emit('click');
    assert.equal(searching, false);
    assert.equal(dd.sync(false), null);
    dd.dispose();
    assert.equal(drilldownEmptyText(null), '无匹配世界书');
});
