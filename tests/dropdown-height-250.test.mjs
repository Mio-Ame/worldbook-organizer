import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDropdownHeight, pxSpread } from '../src/native-filter/dropdown-height.js';

test('250 W1: a container squeezed to 80px cannot shrink the phone all view below N rows', () => {
    const out = computeDropdownHeight({ view: 'all', rowH: 39, N: 6, contentH: 234, capPx: 480, hostSpaceH: 900 });
    assert.equal(out.px, 39 * 6 + 8, JSON.stringify(out));
    assert.equal(out.formulaPx, 39 * 6 + 8);
    assert.equal(out.minPx, 39 * 6 + 8);
    assert.equal(out.pxFloorApplied, true, JSON.stringify(out));
    assert.equal(out.mode, 'n-bars');
});

test('251 X1: seven phone rows keep a >=6px slack so the 7th row is fully visible', () => {
    const out = computeDropdownHeight({ view: 'all', rowH: 32, N: 7, contentH: 320, capPx: 480, hostSpaceH: 485 });
    assert.equal(out.px, 32 * 7 + 7, JSON.stringify(out));
    assert.equal(out.px - 32 * 7 >= 6, true, JSON.stringify(out));
});

test('250 W1: desktop editor uses 8 rows even when the current box is only 80px tall', () => {
    const out = computeDropdownHeight({ view: 'all', rowH: 40, N: 8, contentH: 80, capPx: 480, hostSpaceH: 900 });
    assert.equal(out.px, 40 * 8 + 8, JSON.stringify(out));
    assert.equal(out.pxFloorApplied, true);
});

test('250 W7: five title clicks keep the same target (spread 0)', () => {
    const values = Array.from({ length: 5 }, () => computeDropdownHeight({ view: 'all', rowH: 39, N: 6, contentH: 234, capPx: 480, hostSpaceH: 900 }).px);
    assert.equal(new Set(values).size, 1);
    assert.equal(pxSpread(values), 0);
});

test('251 Y1: expanded height sums the real row heights (32/36 mix), not rowH x N', () => {
    const out = computeDropdownHeight({
        view: 'all', rowH: 32, N: 7, contentH: 712, capPx: 480, hostSpaceH: 485,
        rowHeights: [32, 32, 36, 36, 36, 36, 36], collapsed: false,
    });
    assert.ok(out.rowSum >= 244, JSON.stringify(out));
    assert.ok(out.px >= 244 + 6, JSON.stringify(out));
    assert.equal(out.maxPx, out.px);
});

test('251 Y2: collapsing fits content but never exceeds the expanded max', () => {
    const expanded = computeDropdownHeight({ view: 'all', rowH: 32, N: 7, contentH: 712, capPx: 480, hostSpaceH: 485, rowHeights: [32, 32, 36, 36, 36, 36, 36] });
    const collapsed = computeDropdownHeight({ view: 'all', rowH: 32, N: 7, contentH: 100, capPx: 480, hostSpaceH: 485, rowHeights: [32, 32, 36, 36, 36, 36, 36], collapsed: true });
    assert.ok(collapsed.px < expanded.px, JSON.stringify({ expanded, collapsed }));
    assert.ok(collapsed.px <= expanded.maxPx);
    assert.equal(collapsed.px, 102, JSON.stringify(collapsed));
});

test('251 Y2: expanding again returns to the same max (never grows)', () => {
    const a = computeDropdownHeight({ view: 'all', rowH: 32, N: 7, contentH: 712, capPx: 480, hostSpaceH: 485, rowHeights: [32, 32, 36, 36, 36, 36, 36] });
    const b = computeDropdownHeight({ view: 'all', rowH: 32, N: 7, contentH: 712, capPx: 480, hostSpaceH: 485, rowHeights: [32, 32, 36, 36, 36, 36, 36] });
    assert.equal(a.px, b.px);
});

test('253 AA1: maxPx, minPx and formulaPx all derive from rowSum (32/32/32/36 mix)', () => {
    const out = computeDropdownHeight({
        view: 'all', rowH: 32, N: 7, contentH: 744, capPx: 480, hostSpaceH: 483,
        rowHeights: [32, 32, 32, 36, 36, 36, 36], collapsed: false,
    });
    assert.equal(out.rowSum, 240, JSON.stringify(out));
    assert.equal(out.maxPx, 240 + 7, JSON.stringify(out));
    assert.equal(out.minPx, out.maxPx, JSON.stringify(out));
    assert.equal(out.formulaPx, out.maxPx, JSON.stringify(out));
    assert.equal(out.px, out.maxPx, JSON.stringify(out));
});

test('253 AA1: a short list is padded per missing row, never flattened to rowH x N', () => {
    const out = computeDropdownHeight({ view: 'all', rowH: 32, N: 7, contentH: 100, capPx: 480, hostSpaceH: 900, rowHeights: [36, 36, 36] });
    assert.equal(out.rowSum, 36 * 3 + 32 * 4, JSON.stringify(out));
    assert.equal(out.maxPx, out.rowSum + 7, JSON.stringify(out));
});

test('250 W2: search fits content but never below one row and never above N rows', () => {
    const many = computeDropdownHeight({ view: 'search', rowH: 32, N: 6, contentH: 400, capPx: 480, hostSpaceH: 900 });
    assert.equal(many.px, 6 * 32 + 7, JSON.stringify(many));
    const few = computeDropdownHeight({ view: 'search', rowH: 32, N: 6, contentH: 40, capPx: 480, hostSpaceH: 900 });
    assert.equal(few.px, 42, JSON.stringify(few));
    assert.equal(few.mode, 'fit');
});

test('250 W1: a real host shortage clamps below minPx and says so', () => {
    const out = computeDropdownHeight({ view: 'all', rowH: 39, N: 6, contentH: 234, capPx: 480, hostSpaceH: 120 });
    assert.equal(out.px, 120, JSON.stringify(out));
    assert.equal(out.clamped, true);
    assert.equal(out.pxFloorApplied, false);
});
