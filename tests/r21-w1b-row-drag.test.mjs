import test from 'node:test';
import assert from 'node:assert/strict';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { bindEntryGroupReordering } from '../src/entry-groups/entry-reorder.js';

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function gesture(dom, type, target, values = {}) {
    const ev = new dom.MockEvent(type, {
        bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7,
        clientX: 40, clientY: 20, ...values,
    });
    ev.detail = values.detail ?? 1;
    ev.isPrimary = values.isPrimary ?? true;
    target.dispatchEvent(ev);
    return ev;
}

async function accordionFixture() {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevFetch = globalThis.fetch;
    let payload = { entries: Object.fromEntries([1, 2, 3].map((uid, i) => [uid, {
        uid, comment: 'Entry ' + uid, key: ['x'], content: 'body', order: uid,
        displayIndex: i, extensions: { display_index: i }, disable: false, constant: false, position: 0, depth: 4,
    }])) };
    let writes = 0;
    globalThis.fetch = async (url, init) => {
        if (String(url).includes('/api/worldinfo/get')) return { ok: true, json: async () => structuredClone(payload) };
        if (String(url).includes('/api/worldinfo/edit')) {
            writes++;
            payload = JSON.parse(init.body).data;
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: false, status: 404 };
    };
    const { mountEntryAccordion } = await import('../src/entry-accordion.js');
    const host = dom.doc.createElement('div');
    dom.doc.body.appendChild(host);
    const ctrl = mountEntryAccordion(host, { worldName: 'R21 drag fixture' });
    await ctrl.ready;
    const list = host.querySelector('.wbo-acc-list');
    const items = () => host.querySelectorAll('.wbo-acc-item');
    const rects = () => items().forEach((el, i) => {
        el._rect = { left: 0, top: i * 50, right: 390, bottom: (i + 1) * 50, width: 390, height: 50 };
    });
    // Really remove every handle, as the next UI pass will do.
    host.querySelectorAll('[data-acc-drag-handle]').forEach(el => el.remove());
    rects();
    const send = (type, target, values) => gesture(dom, type, target, values);
    return { dom, host, ctrl, list, items, rects, send, writes: () => writes,
        uids: () => items().map(el => el.getAttribute('data-acc-uid')),
        cleanup() { ctrl.destroy(); globalThis.fetch = prevFetch; dom.restore(); } };
}

test('R21 W1b: handleless accordion disclosure surface long press permits jitter, reorders, consumes only ghost click', async () => {
    const f = await accordionFixture();
    try {
        const item = f.items()[0];
        const row = item.querySelector('.wbo-acc-row');
        const title = row.querySelector('.wbo-eb-row-title');
        let capture = 0;
        row.setPointerCapture = id => { capture = id; };
        row.releasePointerCapture = () => { capture = 0; };
        const down = f.send('pointerdown', title);
        assert.equal(down.defaultPrevented, false);
        assert.equal(capture, 0);
        assert.equal(f.send('pointermove', globalThis, { clientX: 43, clientY: 24 }).defaultPrevented, false);
        await wait(120);
        assert.equal(item.classList.contains('is-dragging'), false, 'not yet 260ms');
        await wait(165);
        assert.equal(item.classList.contains('is-dragging'), true);
        assert.equal(capture, 7);
        assert.equal(f.send('touchmove', title).defaultPrevented, true, 'only armed drag blocks scrolling');
        assert.equal(f.send('pointermove', globalThis, { clientY: 145 }).defaultPrevented, true);
        f.send('pointerup', globalThis, { clientY: 145 });
        await wait(20);
        assert.deepEqual(f.uids(), ['2', '3', '1']);
        assert.equal(f.writes(), 1);
        assert.equal(capture, 0);
        assert.equal(item.classList.contains('is-dragging'), false);
        assert.equal(f.send('click', title).defaultPrevented, true);
        assert.equal(f.ctrl.getExpandedCount(), 0, 'drag must not expand');
        f.send('pointerdown', title, { pointerId: 8 });
        f.send('pointerup', globalThis, { pointerId: 8 });
        const click = f.send('click', title, { pointerId: 8 });
        assert.equal(click.cancelBubble, true, 'normal disclosure click reaches its existing handler');
        await wait(20);
        assert.equal(f.ctrl.getExpandedCount(), 1);
    } finally { f.cleanup(); }
});

test('R21 W1b: 8px scroll, quick tap, pointercancel, lock and disposal do not arm or write', async () => {
    const f = await accordionFixture();
    try {
        const item = f.items()[0], title = item.querySelector('.wbo-eb-row-title');
        f.send('pointerdown', title);
        assert.equal(f.send('pointermove', globalThis, { clientX: 48 }).defaultPrevented, false);
        await wait(285);
        assert.equal(item.classList.contains('is-dragging'), false);
        f.send('pointerup', globalThis);
        f.send('pointerdown', title);
        f.send('pointerup', globalThis);
        f.send('click', title, { detail: 0 });
        await wait(20);
        assert.equal(f.ctrl.getExpandedCount(), 1, 'keyboard disclosure remains live');
        f.send('pointerdown', title);
        f.send('pointercancel', globalThis);
        await wait(285);
        assert.equal(item.classList.contains('is-dragging'), false);
        const sort = f.host.querySelector('[data-acc-sort]');
        sort.value = 'order';
        f.send('change', sort);
        f.send('pointerdown', title);
        await wait(285);
        assert.equal(f.send('contextmenu', title).defaultPrevented, false, 'locked sort leaves row native');
        assert.equal(item.classList.contains('is-dragging'), false);
        sort.value = 'custom';
        f.send('change', sort);
        f.send('pointerdown', title);
        f.ctrl.destroy();
        await wait(285);
        assert.equal(item.classList.contains('is-dragging'), false);
        assert.equal(f.writes(), 0);
    } finally { f.cleanup(); }
});

test('R21 W1b: only header drag surface suppresses callout; star, switch, editor controls stay interactive', async () => {
    const f = await accordionFixture();
    try {
        const item = f.items()[0], title = item.querySelector('.wbo-eb-row-title');
        for (const type of ['contextmenu', 'selectstart']) assert.equal(f.send(type, title).defaultPrevented, true);
        await f.ctrl.expandEntry('1');
        const controls = [item.querySelector('[data-acc-star]'), item.querySelector('[data-acc-enable]'),
            item.querySelector('[data-acc-field="content"]')];
        for (const target of controls) {
            assert.ok(target);
            for (const type of ['contextmenu', 'selectstart']) assert.equal(f.send(type, target).defaultPrevented, false);
            assert.equal(f.send('pointerdown', target).defaultPrevented, false);
            await wait(285);
            assert.equal(item.classList.contains('is-dragging'), false, 'interactive control held beyond 260ms');
            f.send('pointermove', globalThis, { clientY: 140 });
            f.send('pointerup', globalThis);
        }
        assert.equal(f.writes(), 0);
        // Holding without dragging still consumes the inevitable trailing click, but never persists a move.
        f.send('pointerdown', title);
        await wait(285);
        f.send('pointerup', globalThis);
        assert.equal(f.send('click', title).defaultPrevented, true);
        assert.equal(f.ctrl.getExpandedCount(), 1);
        assert.equal(f.writes(), 0);
        // A mouse can still drag the row while its editor is expanded.
        f.rects();
        f.send('pointerdown', title, { pointerType: 'mouse', pointerId: 9 });
        f.send('pointermove', globalThis, { pointerType: 'mouse', pointerId: 9, clientY: 145 });
        f.send('pointerup', globalThis, { pointerType: 'mouse', pointerId: 9, clientY: 145 });
        await wait(20);
        assert.deepEqual(f.uids(), ['2', '3', '1']);
        assert.equal(f.ctrl.getExpandedCount(), 1);
        assert.equal(f.writes(), 1);
    } finally { f.cleanup(); }
});

test('R21 W1b: group row without handles blocks contextmenu/selectstart only when eligible; disposer removes both', () => {
    const dom = installMockNativeFilterDom();
    const list = dom.doc.createElement('div');
    dom.doc.body.appendChild(list);
    list.innerHTML = '<div data-weg-group-card="g"><div data-weg-entry-row="1"><span class="title">Entry</span><button class="weg-pin-btn">Pin</button><input><div class="weg-acc-panel">Editor</div></div></div><span class="outside">other</span>';
    let allowed = true;
    const dispose = bindEntryGroupReordering(list, { isAllowed: () => allowed, onMove: () => assert.fail('unexpected move') });
    try {
        const title = list.querySelector('.title');
        const controls = ['button', 'input', '.weg-acc-panel', '.outside'].map(s => list.querySelector(s));
        assert.equal(list.querySelector('[data-weg-entry-drag]'), null);
        for (const type of ['contextmenu', 'selectstart']) {
            assert.equal(gesture(dom, type, title).defaultPrevented, true);
            for (const target of controls) assert.equal(gesture(dom, type, target).defaultPrevented, false);
        }
        allowed = false;
        assert.equal(gesture(dom, 'contextmenu', title).defaultPrevented, false);
        allowed = true;
        dispose();
        assert.equal(gesture(dom, 'contextmenu', title).defaultPrevented, false);
        assert.equal(gesture(dom, 'selectstart', title).defaultPrevented, false);
    } finally { dispose(); dom.restore(); }
});
