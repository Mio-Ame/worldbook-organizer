import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultDesktopBox, fitDesktopBox, readDesktopBox, saveDesktopBox } from '../src/desktop-window.js';

test('desktop windows including dedup share the manager opening top and height', () => {
    const viewport = { vw: 1280, vh: 900 };
    for (const id of ['manager', 'stitch', 'compare', 'dedup', 'scan', 'organize', 'settings', 'expanded-editor']) {
        const box = defaultDesktopBox(id, viewport);
        assert.deepEqual([box.left * 2 + box.width, box.top * 2 + box.height, box.height], [1280, 900, 680], id);
    }
    assert.equal(defaultDesktopBox('manager', viewport).width, 740);
    assert.ok(defaultDesktopBox('scan', viewport).width > 560);
});

test('dedup and manager share the safe baseline in short viewports', () => {
    const box = defaultDesktopBox('dedup', { vw: 768, vh: 720 });
    assert.equal(box.top, 20);
    assert.equal(720 - box.top - box.height, 20);
    assert.equal(box.top, defaultDesktopBox('manager', { vw: 768, vh: 720 }).top);
});

test('clamping a saved box to a short viewport preserves the original geometry', () => {
    const saved = { left: 800, top: 160, width: 900, height: 700 };
    assert.deepEqual(fitDesktopBox(saved, { vw: 768, vh: 360 }), { left: 16, top: 16, width: 736, height: 328 });
    assert.deepEqual(fitDesktopBox(saved, { vw: 753, vh: 250 }), { left: 16, top: 16, width: 721, height: 218 });
    assert.deepEqual(fitDesktopBox(saved, { vw: 2000, vh: 900 }), saved);
});

test('window storage isolates IDs and tolerates invalid and unavailable storage', () => {
    const data = new Map([['wbo-desktop-window:scan', '{"left":0,"top":0,"width":-1,"height":500}']]);
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const box = { left: 64, top: 48, width: 650, height: 500 };
    try {
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
            getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value),
        } });
        saveDesktopBox('stitch', box);
        assert.deepEqual(JSON.parse(data.get('wbo-desktop-window:stitch')), box);
        assert.deepEqual(readDesktopBox('stitch'), box);
        assert.equal(readDesktopBox('scan'), null);
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } });
        saveDesktopBox('compare', box);
        assert.deepEqual(readDesktopBox('compare'), box);
        assert.equal(readDesktopBox('settings'), null);
    } finally {
        if (original) Object.defineProperty(globalThis, 'localStorage', original);
        else delete globalThis.localStorage;
    }
});
