import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../src/panel-manager.js', import.meta.url), 'utf8');
const binding = source.slice(source.indexOf('function syncManagerPillsExpansion('), source.indexOf('/**\n * Refresh the Group Manager', source.indexOf('function syncManagerPillsExpansion(')));

test('a hidden compact pill rail preserves expansion until it has a measurable width', () => {
    const classes = new Set(['is-expanded']);
    const pills = { clientWidth: 0, scrollWidth: 0, children: Array(42), scrollLeft: 0, scrollTop: 0,
        classList: { contains: value => classes.has(value), remove: value => classes.delete(value), toggle: (value, on) => on ? classes.add(value) : classes.delete(value) } };
    const subbar = { clientWidth: 0, dataset: {}, classList: pills.classList };
    const toggle = { hidden: false, style: { removeProperty() {} }, title: '', getAttribute() {}, setAttribute() {}, querySelector() {} };
    const overlay = { querySelector: selector => ({ '.wbo-mgr-subbar': subbar, '#wbo-mgr-pills': pills, '#wbo-mgr-pills-expand': toggle })[selector] };
    const sync = vm.runInNewContext('(' + binding + ')', { getManagerScrollHost: () => null });
    sync(overlay, true);
    assert.equal(classes.has('is-expanded'), true, 'display:none is not evidence that the single row fits');
    assert.equal(toggle.hidden, false);
    assert.equal(subbar.dataset.wboPillsSig, undefined, 'hidden geometry must not poison the measurement cache');
});
