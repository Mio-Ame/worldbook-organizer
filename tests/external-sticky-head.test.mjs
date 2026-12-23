import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { installGlobalScrollOcclusion } from '../src/native-filter/scroll-occlusion.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

function createMockElement(tag, { className = '', attrs = {}, text = '' } = {}) {
    const classes = new Set(className.split(/\s+/).filter(Boolean));
    const listeners = new Map();
    const children = [];
    const attrMap = new Map(Object.entries(attrs));
    const el = {
        tagName: tag.toUpperCase(),
        parentElement: null,
        isConnected: true,
        hidden: false,
        dataset: {},
        style: {
            props: new Map(),
            setProperty(k, v) { this.props.set(k, v); },
            removeProperty(k) { this.props.delete(k); },
            getPropertyValue(k) { return this.props.get(k) || ''; },
        },
        classList: {
            add: (...c) => c.forEach((x) => classes.add(x)),
            remove: (...c) => c.forEach((x) => classes.delete(x)),
            toggle: (c, force) => {
                const next = force === undefined ? !classes.has(c) : Boolean(force);
                if (next) classes.add(c); else classes.delete(c);
                return next;
            },
            contains: (c) => classes.has(c),
        },
        get className() { return [...classes].join(' '); },
        set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => classes.add(x)); },
        get childNodes() { return children; },
        get nextElementSibling() {
            if (!el.parentElement) return null;
            const siblings = el.parentElement.childNodes;
            const idx = siblings.indexOf(el);
            return idx >= 0 ? (siblings[idx + 1] || null) : null;
        },
        get textContent() { return text || children.map((c) => c.textContent).join(''); },
        set textContent(v) { text = String(v); children.length = 0; },
        appendChild(child) { child.parentElement = el; children.push(child); return child; },
        insertBefore(child, ref) {
            if (child.parentElement) {
                const oldIdx = child.parentElement.childNodes.indexOf(child);
                if (oldIdx >= 0) child.parentElement.childNodes.splice(oldIdx, 1);
            }
            child.parentElement = el;
            const idx = children.indexOf(ref);
            if (idx >= 0) children.splice(idx, 0, child);
            else children.push(child);
            return child;
        },
        replaceChildren(...nodes) { children.length = 0; nodes.forEach((n) => el.appendChild(n)); },
        remove() {
            if (el.parentElement) {
                const idx = el.parentElement.childNodes.indexOf(el);
                if (idx >= 0) el.parentElement.childNodes.splice(idx, 1);
            }
            el.parentElement = null;
            el.isConnected = false;
        },
        cloneNode() { return createMockElement(tag, { className: el.className, text: el.textContent }); },
        getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
        setAttribute(k, v) { attrMap.set(k, String(v)); },
        removeAttribute(k) { attrMap.delete(k); },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
        dispatch(type, ev = {}) {
            const event = { preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...ev };
            for (const fn of [...(listeners.get(type) || [])]) fn(event);
            return event;
        },
        click() { el.dispatch('click'); },
        closest(sel) {
            let cur = el;
            while (cur) {
                if (sel === '.select2-dropdown' && cur.classList.contains('select2-dropdown')) return cur;
                if (sel === '.select2-results' && cur.classList.contains('select2-results')) return cur;
                cur = cur.parentElement;
            }
            return null;
        },
        querySelectorAll() { return []; },
    };
    return el;
}

test('externalStickySlot mounts above .select2-results, switches active heading without row clipping, forwards clicks, and cleans up', () => {
    const prevDoc = globalThis.document;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    const prevGcs = globalThis.getComputedStyle;
    globalThis.document = { createElement: (tag) => createMockElement(tag) };
    globalThis.requestAnimationFrame = undefined;
    globalThis.cancelAnimationFrame = () => {};
    globalThis.getComputedStyle = () => ({ order: '0', paddingTop: '0px' });

    try {
        const dropdown = createMockElement('span', { className: 'select2-dropdown' });
        const resultsWrap = createMockElement('span', { className: 'select2-results' });
        const list = createMockElement('ul', { className: 'select2-results__options' });
        list.scrollTop = 0;
        list.clientTop = 0;
        list.getBoundingClientRect = () => ({ top: 100, bottom: 360, height: 260 });

        let head1Clicks = 0;
        const head1 = createMockElement('strong', {
            className: 'select2-results__group wbo-dd-group-head',
            attrs: { 'data-wbo-dd-group': 'g1', 'aria-expanded': 'true' },
        });
        const foldIcon = createMockElement('span', { className: 'wbo-chevron', attrs: { 'data-wbo-fold-icon': '1' } });
        foldIcon.dataset.wboFoldIcon = '1';
        const titleSpan = createMockElement('span', { text: '分组一 (10)' });
        head1.appendChild(foldIcon);
        head1.appendChild(titleSpan);
        head1.addEventListener('click', () => {
            head1Clicks += 1;
            const next = head1.getAttribute('aria-expanded') === 'true' ? 'false' : 'true';
            head1.setAttribute('aria-expanded', next);
        });
        const head2 = createMockElement('strong', {
            className: 'select2-results__group wbo-dd-group-head',
            attrs: { 'data-wbo-dd-group': 'g2', 'aria-expanded': 'true' },
            text: '分组二 (8)',
        });
        const row1 = createMockElement('li', { className: 'select2-results__option', text: '世界书 A' });

        let head1Top = 100;
        let head2Top = 260;
        head1.getBoundingClientRect = () => ({ top: head1Top, bottom: head1Top + 28, height: 28 });
        head2.getBoundingClientRect = () => ({ top: head2Top, bottom: head2Top + 28, height: 28 });
        row1.getBoundingClientRect = () => ({ top: 100, bottom: 132, height: 32 });

        list.querySelectorAll = (sel) => (sel.includes('group-head') ? [head1, head2] : [row1]);
        resultsWrap.appendChild(list);
        dropdown.appendChild(resultsWrap);

        const occ = installGlobalScrollOcclusion(list, {
            titleSelector: '.select2-results__group.wbo-dd-group-head',
            externalStickySlot: true,
        });

        assert.equal(dropdown.dataset.wboExtSticky, '1');
        const slotEl = resultsWrap.childNodes[0];
        assert.equal(slotEl.className, 'wbo-ext-sticky-slot');
        assert.equal(resultsWrap.childNodes[1], list, 'slot must sit directly above ul.select2-results__options');
        assert.equal(slotEl.hidden, true, 'slot stays hidden at scrollTop 0');

        // Simulate search mounted before .select2-results and filter bar prepended INSIDE .select2-results (mountBarIntoDropdown)
        const searchEl = createMockElement('input', { className: 'wbo-global-search' });
        const barEl = createMockElement('div', { className: 'wbo-dd-filter-bar' });
        dropdown.insertBefore(searchEl, resultsWrap);
        resultsWrap.insertBefore(barEl, resultsWrap.childNodes[0]);
        occ.refresh();
        assert.equal(slotEl.hidden, true);
        assert.deepEqual(dropdown.childNodes, [searchEl, resultsWrap]);
        assert.deepEqual(resultsWrap.childNodes, [barEl, slotEl, list], 'slot must stay below filter bar and directly above results list');

        // Scroll past head1 (head1 exits top of list)
        list.scrollTop = 40;
        head1Top = 60;
        head2Top = 220;
        list.dispatch('scroll');
        const slotBtn = slotEl.childNodes[0];
        assert.equal(slotEl.hidden, false);
        assert.equal(slotBtn.getAttribute('data-wbo-dd-group'), 'g1');
        assert.equal(slotBtn.textContent, '分组一 (10)');
        assert.equal(slotBtn.childNodes.length, 1, 'must skip cloned [data-wbo-fold-icon] span so chevron does not duplicate or add gap');
        assert.equal(row1.style.getPropertyValue('--wbo-global-book-clip'), '', 'must not write clip-path on book rows in external slot mode');

        // Clicking slotBtn forwards click to active heading without blurring search input
        const md = slotBtn.dispatch('mousedown');
        assert.equal(md.defaultPrevented, true);
        slotBtn.click();
        assert.equal(head1Clicks, 1);
        assert.equal(slotEl.hidden, true, 'collapsed heading must never stay pinned in external sticky slot');

        // Scrolling while still past collapsed head1 keeps slot hidden
        list.scrollTop = 60;
        head1Top = 40;
        head2Top = 200;
        list.dispatch('scroll');
        assert.equal(slotEl.hidden, true, 'scrolling past a collapsed heading must not pop it into the sticky slot');

        // Scroll past expanded head2 -> slot switches to g2
        list.scrollTop = 200;
        head1Top = -100;
        head2Top = 60;
        list.dispatch('scroll');
        assert.equal(slotBtn.getAttribute('data-wbo-dd-group'), 'g2');
        assert.equal(slotBtn.textContent, '分组二 (8)');

        // Scroll back to top -> slot hides cleanly
        list.scrollTop = 0;
        head1Top = 100;
        head2Top = 260;
        list.dispatch('scroll');
        assert.equal(slotEl.hidden, true);

        occ.dispose();
        assert.equal(dropdown.dataset.wboExtSticky, undefined);
        assert.deepEqual(dropdown.childNodes, [searchEl, resultsWrap]);
        assert.deepEqual(resultsWrap.childNodes, [barEl, list]);
    } finally {
        globalThis.document = prevDoc;
        globalThis.requestAnimationFrame = prevRaf;
        globalThis.cancelAnimationFrame = prevCancelRaf;
        globalThis.getComputedStyle = prevGcs;
    }
});

test('external sticky slot CSS disables in-list sticky positioning and keeps transparent single-layer frosted glass', () => {
    const css = read('styles/30-dropdown-select2.css');
    assert.match(css, /\.select2-dropdown\[data-wbo-ext-sticky="1"\] \.select2-results__group\.wbo-dd-group-head[\s\S]*?position:\s*static !important;/);
    assert.match(css, /\.wbo-ext-sticky-slot \{[\s\S]*?background:\s*transparent !important;/);
    assert.match(css, /\.wbo-ext-sticky-slot,\s*\.wbo-ext-sticky-head \{[\s\S]*?backdrop-filter:\s*none !important;/);
    assert.match(css, /\.wbo-ext-sticky-head \{[\s\S]*?background:\s*transparent !important;[\s\S]*?transition:\s*none !important;/);
    for (const rel of ['src/native-filter/editor-dropdown.js', 'src/native-filter/global-dropdown.js', 'src/native-filter/desktop-extras.js']) {
        assert.match(read(rel), /externalStickySlot:\s*true/, `${rel} must opt into externalStickySlot`);
    }
});
