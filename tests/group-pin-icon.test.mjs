import assert from 'node:assert/strict';
import test from 'node:test';
import { syncGroupPinIcon } from '../src/entry-groups/pin-icon.js';
function fixture() {
    const make = tag => ({ tag, attributes: {}, children: [],
        setAttribute(key, value) { this.attributes[key] = value; },
        getAttribute(key) { return this.attributes[key] ?? null; },
        appendChild(node) { this.children.push(node); },
        replaceWith(node) { button.nodes.splice(button.nodes.indexOf(this), 1, node); },
    });
    const svg = make('svg');
    Object.defineProperty(svg, 'className', { get: () => ({ baseVal: 'host-svg' }) });
    const label = { textContent: '收藏分组' };
    const button = { nodes: [svg, label], ownerDocument: { createElementNS: (_, tag) => make(tag) },
        querySelector(selector) {
            if (selector === 'i') return this.nodes.find(node => node.tag === 'i');
            return this.nodes.find(node => node.tag === 'svg' && (!selector.includes('data-wbo-group-pin') || 'data-wbo-group-pin' in node.attributes));
        },
        prepend(node) { this.nodes.unshift(node); },
    };
    return { button, label };
}
test('native group pin refresh handles readonly host SVG, preserves text, and avoids repeated mutations', () => {
    const { button, label } = fixture();
    syncGroupPinIcon(button, true);
    const svg = button.nodes[0];
    assert.equal(svg.getAttribute('fill'), 'currentColor');
    assert.equal(svg.children.length, 1);
    assert.equal(button.nodes[1], label);
    syncGroupPinIcon(button, true);
    assert.equal(button.nodes[0], svg);
    syncGroupPinIcon(button, false);
    assert.equal(button.nodes[0].getAttribute('fill'), 'none');
    assert.equal(button.nodes.length, 2);
});
test('native group pin recreates a missing icon without replacing its label', () => {
    const { button, label } = fixture();
    button.nodes.shift();
    syncGroupPinIcon(button, false);
    assert.equal(button.nodes[0].getAttribute('fill'), 'none');
    assert.equal(button.nodes[1], label);
});
