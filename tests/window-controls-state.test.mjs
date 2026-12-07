import assert from 'node:assert/strict';
import test from 'node:test';
import { recoverWindowOnReopen, syncWindowFullscreenIcon } from '../src/window-controls-state.js';
const bounds = { vw: 360, vh: 762 };
const box = { left: 8, top: 40, width: 344, height: 680 };
test('window recovery leaves valid geometry untouched and does not repeat layout reads', () => {
    let reads = 0; let restored = 0;
    assert.equal(recoverWindowOnReopen({ getBoundingClientRect() { reads++; return box; } }, bounds, () => restored++), false);
    assert.equal(reads, 1); assert.equal(restored, 0);
});
for (const invalid of [{ top: -2000 }, { left: 1000 }, { width: 0 }, { height: 0 }, { top: NaN },
    { width: 800 }, { height: 900 }, { left: -100 }]) {
    test(`window recovery restores invalid box ${JSON.stringify(invalid)}`, () => {
        let restored = 0;
        assert.equal(recoverWindowOnReopen({ getBoundingClientRect: () => ({ ...box, ...invalid }) }, bounds, () => restored++), true);
        assert.equal(restored, 1);
    });
}
test('legacy fullscreen icons retain the correct expand/compress classes', () => {
    const icon = {};
    const button = { querySelector: () => icon };
    syncWindowFullscreenIcon(button, true);
    assert.equal(icon.className, 'fa-solid fa-expand');
    syncWindowFullscreenIcon(button, false);
    assert.equal(icon.className, 'fa-solid fa-compress');
});
