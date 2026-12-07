import assert from 'node:assert/strict';
import test from 'node:test';
import { createManagerPillsResizeSync } from '../src/manager-pills-resize.js';

test('real width changes survive rapid mobile/desktop switches while height echoes do not resync', () => {
    const frames = new Map();
    let id = 0, calls = 0;
    const runtime = { requestAnimationFrame: fn => { frames.set(++id, fn); return id; }, cancelAnimationFrame: key => frames.delete(key) };
    const observe = createManagerPillsResizeSync(() => calls++, runtime);
    const resize = (width, height = 300) => observe([{ contentRect: { width, height } }]);
    const flush = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(fn => fn()); };
    resize(374); flush();
    resize(676); flush();
    resize(374); flush();
    assert.equal(calls, 3, 'the final mobile width must be measured even inside 250ms');
    resize(374, 460); flush();
    assert.equal(calls, 3, 'expanding the pills only changes height');
    resize(400); resize(410); flush();
    assert.equal(calls, 4, 'width changes in a frame coalesce');
    resize(420); observe.dispose(); flush();
    resize(430); flush();
    assert.equal(calls, 4, 'closing cancels pending frames and future work');
    assert.equal(frames.size, 0);
});