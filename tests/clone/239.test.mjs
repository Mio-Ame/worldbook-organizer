import assert from 'node:assert/strict';
import test from 'node:test';

import { mountBarIntoDropdown } from '../../src/native-filter/bar-mount.js';

class FakeNode {
    constructor(tagName, className = '') {
        this.tagName = tagName;
        this.className = className;
        this.id = '';
        this.parentElement = null;
        this.children = [];
    }

    querySelector(selector) {
        if (selector === '.select2-results') {
            return this.children.find((child) => child.className.includes('select2-results')) || null;
        }
        return null;
    }

    insertBefore(node, reference) {
        if (reference && reference.parentElement !== this) throw new Error('bad reference');
        this.#detach(node);
        const at = reference ? this.children.indexOf(reference) : this.children.length;
        this.children.splice(at < 0 ? this.children.length : at, 0, node);
        node.parentElement = this;
        return node;
    }

    prepend(node) {
        this.#detach(node);
        this.children.unshift(node);
        node.parentElement = this;
        return node;
    }

    remove() {
        if (!this.parentElement) return;
        this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
        this.parentElement = null;
    }

    #detach(node) {
        if (node.parentElement) {
            node.parentElement.children = node.parentElement.children.filter((child) => child !== node);
        }
    }
}

test('mountBarIntoDropdown inserts inside .select2-results', () => {
    const dropdown = new FakeNode('div', 'select2-dropdown');
    const results = new FakeNode('div', 'select2-results');
    results.parentElement = dropdown;
    dropdown.children.push(results);
    const bar = new FakeNode('div', 'wbo-global-dd-bar');
    const result = mountBarIntoDropdown(dropdown, bar);
    assert.equal(result.ok, true);
    assert.equal(bar.parentElement, results);
    assert.equal(results.children[0], bar);
});

test('mountBarIntoDropdown leaves the dropdown untouched without a results host', () => {
    const dropdown = new FakeNode('div', 'select2-dropdown');
    const bar = new FakeNode('div', 'wbo-global-dd-bar');
    const result = mountBarIntoDropdown(dropdown, bar);
    assert.equal(result.ok, false);
    assert.equal(bar.parentElement, null);
});

test('mountBarIntoDropdown leaves a trigger in its host layout and rolls back new page overflow', () => {
    const dropdown = new FakeNode('div', 'select2-dropdown');
    const results = new FakeNode('div', 'select2-results');
    dropdown.prepend(results);
    const bar = new FakeNode('div', 'wbo-global-dd-bar');
    const trigger = { getBoundingClientRect: () => ({ top: 20, width: bar.parentElement ? 101.5 : 100 }) };
    const result = mountBarIntoDropdown(dropdown, bar, { trigger });
    assert.equal(result.ok, true);
    assert.equal(result.hostGeometry.after.width, 101.5);
    bar.remove();
    trigger.ownerDocument = { documentElement: { clientWidth: 440, get scrollWidth() { return bar.parentElement ? 450 : 440; } } };
    const overflow = mountBarIntoDropdown(dropdown, bar, { trigger });
    assert.equal(overflow.barAttachReverted, 1);
    assert.equal(overflow.ok, false);
    assert.equal(bar.parentElement, null);
});

test('mountBarIntoDropdown removes a stray bar when the dropdown cannot accept it', () => {
    const dropdown = new FakeNode('div', 'select2-dropdown');
    dropdown.insertBefore = () => { throw new Error('denied'); };
    dropdown.prepend = () => { throw new Error('denied'); };
    const outside = new FakeNode('div', 'select2-container');
    const bar = new FakeNode('div', 'wbo-global-dd-bar');
    outside.children.push(bar);
    bar.parentElement = outside;
    const result = mountBarIntoDropdown(dropdown, bar);
    assert.equal(result.ok, false);
    assert.equal(result.impossible, true);
    assert.equal(bar.parentElement, null);
    assert.equal(outside.children.includes(bar), false);
});
