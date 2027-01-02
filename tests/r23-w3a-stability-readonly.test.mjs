import test from 'node:test';
import assert from 'node:assert/strict';
import { bindForegroundResume } from '../src/native-filter/bar-mount.js';
import { deriveDatabaseSections, renderDatabaseSectionHtml } from '../src/entry-groups/database-auto-group.js';

test('R23-9 only the latest visible epoch can run, after a full frame, even with stale callbacks', () => {
    const queue = new Map(), win = new EventTarget(), doc = new EventTarget();
    let id = 0, resumes = 0, pauses = 0;
    const globals = {
        document: doc,
        addEventListener: win.addEventListener.bind(win),
        removeEventListener: win.removeEventListener.bind(win),
        requestAnimationFrame(cb) { queue.set(++id, cb); return id; },
        cancelAnimationFrame(key) { queue.delete(key); },
    };
    const original = Object.getOwnPropertyDescriptors(globalThis);
    const tick = () => {
        const pending = [...queue.values()];
        queue.clear();
        for (const callback of pending) callback();
    };
    const visibility = hidden => {
        doc.hidden = hidden;
        doc.dispatchEvent(new Event('visibilitychange'));
    };
    const restore = () => win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    Object.assign(globalThis, globals);
    try {
        const gate = bindForegroundResume(() => resumes++, () => pauses++);
        visibility(true);
        visibility(false);
        tick();
        assert.equal(resumes, 0);
        const stale = [...queue.values()][0];
        restore();
        stale();
        tick();
        assert.equal(resumes, 0);
        assert.equal(gate.paused, true);
        tick();
        assert.equal(resumes, 1);
        assert.equal(gate.paused, false);
        restore();
        tick();
        visibility(true);
        assert.equal(queue.size, 0);
        assert.equal(pauses, 2);
        visibility(false);
        tick();
        gate.dispose();
        restore();
        visibility(false);
        assert.equal(queue.size, 0);
        assert.equal(resumes, 1);
    } finally {
        for (const key of Object.keys(globals)) {
            if (original[key]) Object.defineProperty(globalThis, key, original[key]);
            else delete globalThis[key];
        }
    }
});

test('R23-27 markup never promotes marker text or a UID to an action', () => {
    const { sections } = deriveDatabaseSections([
        { uid: '1" data-weg-entry-toggle="2', rawComment: 'ACU-[test]-总结条目1', title: '<input data-weg-entry-row="1">' },
    ]);
    const html = renderDatabaseSectionHtml(sections[0]);
    assert.match(html, /data-weg-readonly="true"/);
    assert.doesNotMatch(html, /<input|data-weg-entry-(toggle|row|menu|drag)="/);
});
