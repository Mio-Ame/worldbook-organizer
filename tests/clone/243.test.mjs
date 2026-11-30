import assert from 'node:assert/strict';
import test from 'node:test';

import { mountBarIntoDropdown, resolveDropdownNode } from '../../src/native-filter/bar-mount.js';
import { groupCountsByName, groupsRawFromSections } from '../../src/native-filter/group-source.js';

function node(tagName, className = '') {
    const classes = new Set(className.split(/\s+/).filter(Boolean));
    const el = {
        tagName,
        className,
        classList: { contains: (name) => classes.has(name) },
        parentElement: null,
        children: [],
        querySelector(selector) {
            if (selector === '.select2-dropdown') {
                return this.children.find((child) => child.classList.contains('select2-dropdown')) || null;
            }
            if (selector === '.select2-results') {
                return this.children.find((child) => child.classList.contains('select2-results')) || null;
            }
            return null;
        },
        insertBefore(child, reference) {
            if (reference && reference.parentElement !== this) throw new Error('bad reference');
            child.remove();
            const index = reference ? this.children.indexOf(reference) : this.children.length;
            this.children.splice(index, 0, child);
            child.parentElement = this;
        },
        prepend(child) {
            child.remove();
            this.children.unshift(child);
            child.parentElement = this;
        },
        remove() {
            if (!this.parentElement) return;
            this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
            this.parentElement = null;
        },
    };
    return el;
}

test('resolveDropdownNode unwraps a select2 container to the inner dropdown', () => {
    const container = node('div', 'select2-container select2-container--open');
    const dropdown = node('span', 'select2-dropdown');
    container.children.push(dropdown);
    dropdown.parentElement = container;
    assert.equal(resolveDropdownNode(container), dropdown);
    assert.equal(resolveDropdownNode(dropdown), dropdown);
});

test('mountBarIntoDropdown mounts into the resolved dropdown when $dropdown[0] is a container', () => {
    const container = node('div', 'select2-container select2-container--open');
    const dropdown = node('span', 'select2-dropdown');
    const results = node('div', 'select2-results');
    const options = node('div', 'select2-results__options');
    container.children.push(dropdown);
    dropdown.parentElement = container;
    dropdown.children.push(results);
    results.parentElement = dropdown;
    results.children.push(options);
    options.parentElement = results;
    const bar = node('div', 'wbo-global-dd-bar');
    const mounted = mountBarIntoDropdown(container, bar);
    assert.equal(mounted.ok, true);
    assert.equal(bar.parentElement, dropdown);
    assert.equal(container.querySelector('.select2-dropdown'), dropdown);
});

test('byName counts label groups even when sections.books is empty', () => {
    const sections = Array.from({ length: 7 }, (_, index) => ({ id: `g-${index}`, name: `分组${index}` }));
    const byName = new Map(sections.flatMap((section, index) => [
        [`书${index}a`, { groupId: section.id }],
        [`书${index}b`, { groupId: section.id }],
    ]));
    const counts = groupCountsByName(byName);
    const raw = groupsRawFromSections(sections, { byNameCounts: counts });
    assert.equal(raw.length, 7);
    assert.equal(raw[0].label, '分组0 2');
    assert.equal(raw[6].label, '分组6 2');
});
