import test from 'node:test';
import assert from 'node:assert/strict';
import { bindControlTaps, createPillRenderer, pillRestoreTask } from '../src/native-filter/picker-controls.js';

test('pill activation keeps nodes and updates pressed state', () => {
    let writes = 0;
    const bar = {
        set innerHTML(_) {
            writes++;
            this.btn = { dataset: { mpPill: 'a' }, classList: { toggle() {} },
                getAttribute() { return this.value; }, setAttribute(_, v) { this.value = v; } };
        },
        querySelectorAll() { return [this.btn]; },
    };
    const paint = createPillRenderer(bar, () => '');
    const items = [{ id: 'a', label: 'A' }];
    paint(items, 'a');
    const node = bar.btn;
    assert.equal(node.value, 'true');
    paint(items, 'b');
    assert.equal(node.value, 'false');
    assert.equal(writes, 1);
    paint([{ id: 'a', label: 'B' }], 'a');
    assert.equal(writes, 2);
});

test('touch cancels queued horizontal restore', async () => {
    const bar = new EventTarget();
    let writes = 0;
    pillRestoreTask(bar, new AbortController().signal)(() => writes++);
    bar.dispatchEvent(new Event('touchstart'));
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(writes, 0);
});

function fixture(t, dataset) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const doc = new EventTarget(), box = new EventTarget(), ac = new AbortController();
    const button = { isConnected: true, dataset, closest: () => button };
    doc.closest = doc.elementFromPoint = () => button;
    box.contains = b => b === button;
    box.scrollTop = 0;
    let n = 0;
    const click = bindControlTaps(doc, box, box, () => n++, ac.signal);
    const send = (type, x = 0, id = 1) => doc.dispatchEvent(Object.assign(new Event('pointer' + type),
        { pointerType: 'touch', pointerId: id, clientX: x, clientY: 0 }));
    send('down');
    return { send, box, ac, click: () => click({ pointerId: 1 }, button),
        finish() { send('up'); t.mock.timers.tick(100); }, count: () => n };
}
for (const field of ['mpPill', 'mpToggle']) {
    test(field + ' compensates once and ignores late click', t => {
        const f = fixture(t, { [field]: 'a' });
        f.send('move', 8);
        f.finish();
        assert.equal(f.count(), 1);
        f.click();
        assert.equal(f.count(), 1);
    });
}
test('native click wins', t => {
    const f = fixture(t, { mpToggle: 'a' });
    f.send('up');
    f.click();
    t.mock.timers.tick(100);
    assert.equal(f.count(), 1);
});
for (const [name, action] of Object.entries({
    excursion: f => f.send('move', 9), scroll: f => f.box.dispatchEvent(new Event('scroll')),
    offset: f => f.box.scrollTop++, cancel: f => f.send('cancel'), multi: f => f.send('down', 0, 2),
    hold: (_, t) => t.mock.timers.tick(500), close: f => f.ac.abort(),
})) test('reject ' + name, t => {
    const f = fixture(t, { mpPill: 'a' });
    action(f, t);
    f.finish();
    assert.equal(f.count(), 0);
});
