import assert from 'node:assert/strict';
import test from 'node:test';
import { createForeignReopenGuard } from '../src/native-filter/foreign-reopen-guard.js';

test('mobile pointerdown-close guards compatibility mousedown and trailing click, then allows next open tap', () => {
    let t = 100;
    const guard = createForeignReopenGuard({ windowMs: 1000, now: () => t });

    // Tap 1 while closed: never arms reopen guard.
    assert.equal(guard.onPress({ onTrigger: true, hasOpenDropdown: false }), false);
    assert.equal(guard.isArmed(), false);
    t = 120;
    assert.deepEqual(guard.onClick({ onTrigger: true, dropdownVisibleNow: true }), {
        block: false, closing: false, elapsedMs: 0,
    });

    // Tap 2 while open: press closes dropdown immediately -> compatibility mousedown & click must be blocked.
    t = 500;
    assert.equal(guard.onPress({ onTrigger: true, hasOpenDropdown: true, hasUntrackedVisible: false }), true);
    assert.equal(guard.isArmed(), true);

    t = 550;
    assert.deepEqual(guard.onMouseDown({ onTrigger: true, dropdownVisibleNow: false }), {
        block: true, elapsedMs: 50,
    });
    assert.equal(guard.isArmed(), true, 'blocking mousedown must keep guard armed for the trailing click');

    t = 565;
    assert.deepEqual(guard.onClick({ onTrigger: true, dropdownVisibleNow: false }), {
        block: true, closing: true, elapsedMs: 65,
    });
    assert.equal(guard.isArmed(), false, 'click must consume the one-shot guard');

    // Tap 3 while closed: opens cleanly without being blocked.
    t = 900;
    assert.equal(guard.onPress({ onTrigger: true, hasOpenDropdown: false }), false);
    t = 920;
    assert.deepEqual(guard.onClick({ onTrigger: true, dropdownVisibleNow: false }), {
        block: false, closing: false, elapsedMs: 0,
    });
});

test('desktop mousedown-close lets initial mousedown close the popup and blocks trailing toggle click', () => {
    let t = 200;
    const guard = createForeignReopenGuard({ windowMs: 1000, now: () => t });

    assert.equal(guard.onPress({ onTrigger: true, hasOpenDropdown: true }), true);
    t = 205;
    // Still visible at capture mousedown so host's own mousedown closer can run.
    assert.deepEqual(guard.onMouseDown({ onTrigger: true, dropdownVisibleNow: true }), {
        block: false, elapsedMs: 0,
    });
    // Host mousedown closed it; trailing click sees dropdownVisibleNow=false and is blocked.
    t = 260;
    assert.deepEqual(guard.onClick({ onTrigger: true, dropdownVisibleNow: false }), {
        block: true, closing: true, elapsedMs: 60,
    });
    assert.equal(guard.isArmed(), false);
});

test('click-to-close popup still visible on click is not blocked and suppresses pending open', () => {
    let t = 300;
    const guard = createForeignReopenGuard({ windowMs: 1000, now: () => t });

    assert.equal(guard.onPress({ onTrigger: true, hasOpenDropdown: true }), true);
    t = 340;
    assert.deepEqual(guard.onMouseDown({ onTrigger: true, dropdownVisibleNow: true }), {
        block: false, elapsedMs: 0,
    });
    t = 360;
    assert.deepEqual(guard.onClick({ onTrigger: true, dropdownVisibleNow: true }), {
        block: false, closing: true, elapsedMs: 60,
    });
    assert.equal(guard.isArmed(), false);
});

test('capture-phase pointerdown opening with untracked visible list never arms reopen guard', () => {
    const guard = createForeignReopenGuard();
    assert.equal(guard.onPress({
        onTrigger: true,
        hasOpenDropdown: true,
        hasUntrackedVisible: true,
    }), false);
    assert.equal(guard.isArmed(), false);
    assert.deepEqual(guard.onClick({ onTrigger: true, dropdownVisibleNow: false }), {
        block: false, closing: false, elapsedMs: 0,
    });
});

test('inner tag-remove action on trigger never arms or gets swallowed', () => {
    const guard = createForeignReopenGuard();
    assert.equal(guard.onPress({
        onTrigger: true,
        isAction: true,
        hasOpenDropdown: true,
    }), false);
    assert.equal(guard.isArmed(), false);
    assert.deepEqual(guard.onMouseDown({ onTrigger: true, isAction: true, dropdownVisibleNow: false }), {
        block: false, elapsedMs: 0,
    });
    assert.deepEqual(guard.onClick({ onTrigger: true, isAction: true, dropdownVisibleNow: false }), {
        block: false, closing: false, elapsedMs: 0,
    });
});

test('aborted close gesture via pointercancel, outside press, or reset never blocks next tap', () => {
    let t = 100;
    const guard = createForeignReopenGuard({ windowMs: 1000, now: () => t });

    assert.equal(guard.onPress({ onTrigger: true, hasOpenDropdown: true }), true);
    guard.reset();
    assert.equal(guard.isArmed(), false);
    assert.deepEqual(guard.onClick({ onTrigger: true, dropdownVisibleNow: false }), {
        block: false, closing: false, elapsedMs: 0,
    });

    // Drag off trigger / press outside resets any stale armed state.
    assert.equal(guard.onPress({ onTrigger: true, hasOpenDropdown: true }), true);
    t = 150;
    assert.equal(guard.onPress({ onTrigger: false, hasOpenDropdown: true }), false);
    assert.equal(guard.isArmed(), false);
    t = 180;
    assert.deepEqual(guard.onClick({ onTrigger: true, dropdownVisibleNow: false }), {
        block: false, closing: false, elapsedMs: 0,
    });
});

test('expired guard after windowMs never blocks a later click', () => {
    let t = 100;
    const guard = createForeignReopenGuard({ windowMs: 1000, now: () => t });

    assert.equal(guard.onPress({ onTrigger: true, hasOpenDropdown: true }), true);
    t = 1200;
    assert.equal(guard.isArmed(), false);
    assert.deepEqual(guard.onMouseDown({ onTrigger: true, dropdownVisibleNow: false }), {
        block: false, elapsedMs: 0,
    });
    assert.deepEqual(guard.onClick({ onTrigger: true, dropdownVisibleNow: false }), {
        block: false, closing: false, elapsedMs: 0,
    });
});
