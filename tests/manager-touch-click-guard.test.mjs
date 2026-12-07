import assert from 'node:assert/strict';
import test from 'node:test';
import { bindManagerTouchDrag } from '../src/manager-touch-drag.js';

function fixture(t) {
    const modal = new EventTarget();
    // Node EventTarget boolean capture removal differs from DOM; normalize the fixture only.
    const doc = new class extends EventTarget {
        removeEventListener(type, handler, options) {
            super.removeEventListener(type, handler, typeof options === 'boolean' ? { capture: options } : options);
        }
    }();
    const child = {};
    const source = { contains: el => el === child };
    const target = { closest: selector => selector.startsWith('.wbo-book-row') ? source : null };
    modal.ownerDocument = doc;
    modal.contains = el => el === source;
    modal.querySelector = () => null;
    doc.elementFromPoint = () => source;
    const calls = [];
    const dispose = bindManagerTouchDrag(modal, {
        start() { calls.push('start'); }, over() {}, drop() { calls.push('drop'); }, cancel() { calls.push('cancel'); },
    });
    t.after(dispose);
    const send = (on, type, values = {}) => {
        const event = new Event(type, { cancelable: true });
        for (const [key, value] of Object.entries({ target, pointerId: 7, pointerType: 'touch',
            button: 0, isPrimary: true, clientX: 20, clientY: 80, detail: 1, ...values })) {
            Object.defineProperty(event, key, { value });
        }
        on.dispatchEvent(event);
        return event;
    };
    const arm = async () => {
        send(modal, 'pointerdown');
        await new Promise(resolve => setTimeout(resolve, 290));
        assert.equal(calls.at(-1), 'start');
    };
    return { modal, doc, source, child, calls, dispose, send, arm,
        click: (values = {}) => send(doc, 'click', { target: source, ...values }) };
}

for (const ending of ['pointercancel', 'lostpointercapture']) {
    test(`${ending}: cancelled long press leaves the next physical button click alone`, async t => {
        const f = fixture(t);
        await f.arm();
        f.send(f.modal, ending);
        assert.equal(f.calls.at(-1), 'cancel');
        assert.equal(f.click({ target: {} }).defaultPrevented, false);
        assert.equal(f.click().defaultPrevented, false);
    });
}

test('completed row drag suppresses its own release click exactly once', async t => {
    const f = fixture(t);
    await f.arm();
    f.send(f.modal, 'pointerup');
    assert.equal(f.calls.at(-1), 'drop');
    assert.equal(f.click({ target: f.child }).defaultPrevented, true);
    assert.equal(f.click().defaultPrevented, false);
});

test('completed drag does not suppress keyboard, another pointer, or another button', async t => {
    const f = fixture(t);
    await f.arm();
    f.send(f.modal, 'pointerup');
    assert.equal(f.click({ detail: 0 }).defaultPrevented, false);
    assert.equal(f.click({ pointerId: 9 }).defaultPrevented, false);
    assert.equal(f.click({ target: {} }).defaultPrevented, false);
    assert.equal(f.click({ target: f.modal }).defaultPrevented, true, 'capture-retargeted release is still guarded');
});

test('a new physical gesture clears the guard even when no release click was emitted', async t => {
    const f = fixture(t);
    await f.arm();
    f.send(f.modal, 'pointerup');
    f.send(f.doc, 'pointerdown', { pointerId: 8 });
    assert.equal(f.click().defaultPrevented, false);
});

for (const cleanup of ['dispose', 'hidden', 'timeout']) {
    test(`${cleanup}: completed drag guard is removed after the gesture has ended`, async t => {
        const f = fixture(t);
        await f.arm();
        f.send(f.modal, 'pointerup');
        if (cleanup === 'dispose') f.dispose();
        else if (cleanup === 'hidden') {
            f.doc.hidden = true;
            f.doc.dispatchEvent(new Event('visibilitychange'));
        } else await new Promise(resolve => setTimeout(resolve, 650));
        assert.equal(f.click().defaultPrevented, false);
    });
}
