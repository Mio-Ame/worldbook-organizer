import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesktopMaximizeController } from '../src/desktop-maximize.js';
function fixture() {
    let box = { left: 200, top: 110, width: 560, height: 680 };
    const attributes = new Map(); const icon = { tagName: 'I', className: '' };
    const button = { setAttribute: (k, v) => attributes.set('button:' + k, v), querySelector: () => icon };
    const modal = { setAttribute: (k, v) => attributes.set(k, v), removeAttribute: k => attributes.delete(k) };
    const control = createDesktopMaximizeController({ modal, button, getBox: () => box, applyBox: b => { box = b; } });
    return { control, attributes, button, getBox: () => box };
}
const desktop = { vw: 1440, vh: 900, isMobile: false, isNarrow: false };
test('R44: desktop maximize restores the actual starting box and labels without persistence', () => {
    const f = fixture(); const original = { ...f.getBox() };
    assert.equal(f.control.resize(desktop), false); assert.equal(f.button.title, '最大化');
    assert.equal(f.control.toggle(desktop), true); assert.equal(f.control.active, true);
    assert.deepEqual(f.getBox(), { left: 16, top: 16, width: 1408, height: 868 });
    assert.equal(f.attributes.has('data-wbo-desktop-maximized'), true); assert.equal(f.button.title, '还原窗口');
    f.control.toggle(desktop); assert.deepEqual(f.getBox(), original);
    assert.equal(f.control.active, false); assert.equal(f.attributes.has('data-wbo-desktop-maximized'), false);
});
test('R44: maximized viewport changes fit the screen; restore clamps the old box rather than resetting it', () => {
    const f = fixture(); f.control.toggle(desktop);
    const smaller = { ...desktop, vw: 900, vh: 500 };
    assert.equal(f.control.resize(smaller), true);
    assert.deepEqual(f.getBox(), { left: 16, top: 16, width: 868, height: 468 });
    f.control.toggle(smaller); assert.deepEqual(f.getBox(), { left: 200, top: 16, width: 560, height: 468 });
});
test('R44: desktop maximize does not handle phone controls or keep state across breakpoint reset', () => {
    const f = fixture(); const original = { ...f.getBox() };
    assert.equal(f.control.toggle({ ...desktop, isMobile: true }), false);
    assert.equal(f.control.toggle({ ...desktop, isNarrow: true }), false);
    assert.deepEqual(f.getBox(), original);
    f.control.toggle(desktop); f.control.reset();
    assert.equal(f.control.active, false); assert.equal(f.control.resize(desktop), false);
});

test('R44: desktop maximize re-queries the fullscreen button when the initial node is replaced', () => {
    let box = { left: 200, top: 110, width: 560, height: 680 };
    const attrs = new Map();
    const initialIcon = { tagName: 'I', className: '' };
    const initialBtn = { isConnected: false, setAttribute() {}, querySelector: () => initialIcon };
    const replacementIcon = { tagName: 'I', className: '' };
    const replacementAttrs = new Map();
    const replacementBtn = {
        isConnected: true,
        setAttribute: (k, v) => replacementAttrs.set(k, v),
        querySelector: () => replacementIcon,
    };
    const modal = {
        setAttribute: (k, v) => attrs.set(k, v),
        removeAttribute: (k) => attrs.delete(k),
        querySelector: (sel) => (sel === '[data-wbo-fullscreen-btn]' ? replacementBtn : null),
    };
    const control = createDesktopMaximizeController({ modal, button: initialBtn, getBox: () => box, applyBox: (b) => { box = b; } });
    assert.equal(control.toggle(desktop), true);
    assert.equal(replacementBtn.title, '还原窗口');
    assert.equal(replacementAttrs.get('aria-label'), '还原窗口');
    assert.equal(replacementIcon.className, 'fa-solid fa-compress');
    assert.equal(initialIcon.className, '');
});
