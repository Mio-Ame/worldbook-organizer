import assert from 'node:assert/strict';
import test from 'node:test';
import { createDrawerOpeningGesture } from '../src/native-filter/drawer-opening-gesture.js';

test('slow openings protect only their own retargeted click regardless of elapsed wall time', () => {
    const guard = createDrawerOpeningGesture();
    guard.begin(true);
    const click = { timeStamp: 5000 };
    assert.equal(guard.capture(click, true), true);
    assert.equal(guard.protects(click), true);
    const outside = {};
    assert.equal(guard.capture(outside, true), false);
    assert.equal(guard.protects(outside), false);
    assert.equal(guard.capture(click, true), false, 'redispatch cannot reuse a consumed gesture');
});

test('outside press and any intervening click consume stale opening protection', () => {
    const guard = createDrawerOpeningGesture();
    guard.begin(true);
    guard.begin(false);
    assert.equal(guard.capture({}, true), false);
    guard.begin(true);
    assert.equal(guard.capture({}, false), false);
    assert.equal(guard.capture({}, true), false);
});

test('cancel and disable clear pending and captured gestures', () => {
    const guard = createDrawerOpeningGesture();
    guard.begin(true);
    guard.reset();
    assert.equal(guard.capture({}, true), false);
    guard.begin(true);
    const click = {};
    guard.capture(click, true);
    guard.reset();
    assert.equal(guard.protects(click), false);
});
