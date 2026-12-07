import assert from 'node:assert/strict';
import test from 'node:test';
import { armDragReleaseClickGuard, clearDragReleaseClickGuard } from '../src/drag-release-click-guard.js';
function fixture(t) {
    const handlers = new Map();
    const events = { addEventListener(type, fn) { if (!handlers.has(type)) handlers.set(type, new Set()); handlers.get(type).add(fn); },
        removeEventListener(type, fn) { handlers.get(type)?.delete(fn); } };
    const doc = { ...events, defaultView: { ...events } };
    const root = { ownerDocument: doc, contains: node => node === root };
    const child = {};
    const source = { parentElement: root, contains: node => node === child };
    let timeout;
    const runtime = { setTimeout(fn) { timeout = fn; return 1; }, clearTimeout() { timeout = null; } };
    const send = (type, values = {}) => {
        const event = { target: source, detail: 1, pointerId: 7, defaultPrevented: false,
            preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...values };
        for (const fn of [...(handlers.get(type) || [])]) fn(event);
        return event;
    };
    t.after(() => clearDragReleaseClickGuard(root));
    return { root, source, child, doc, handlers, runtime, send, expire: () => timeout?.(),
        arm: () => armDragReleaseClickGuard(root, source, 7, runtime) };
}
test('stitch drag suppresses only its own pointer release and only once', t => {
    const f = fixture(t); f.arm();
    assert.equal(f.send('click', { target: {}, pointerId: 7 }).defaultPrevented, false);
    assert.equal(f.send('click', { pointerId: 8 }).defaultPrevented, false);
    assert.equal(f.send('click', { detail: 0 }).defaultPrevented, false);
    assert.equal(f.send('click', { target: f.child }).defaultPrevented, true);
    assert.equal(f.send('click').defaultPrevented, false);
});
test('pointer-capture retargeted root release is suppressed', t => {
    const f = fixture(t); f.arm();
    assert.equal(f.send('click', { target: f.root }).defaultPrevented, true);
});
for (const ending of ['pointerdown', 'pointercancel', 'hidden', 'blur', 'close', 'timeout']) {
    test(`stitch release guard clears on ${ending} and releases all handlers`, t => {
        const f = fixture(t); f.arm();
        if (ending === 'close') clearDragReleaseClickGuard(f.root);
        else if (ending === 'timeout') f.expire();
        else if (ending === 'hidden') { f.doc.hidden = true; f.send('visibilitychange'); }
        else f.send(ending);
        assert.equal(f.send('click').defaultPrevented, false);
        assert.equal([...f.handlers.values()].reduce((sum, set) => sum + set.size, 0), 0);
    });
}
test('rearming a workbench replaces its old release guard', t => {
    const f = fixture(t); f.arm(); f.arm();
    assert.equal(f.handlers.get('click').size, 1);
    assert.equal(f.send('click').defaultPrevented, true);
    assert.equal(f.handlers.get('click').size, 0);
});
