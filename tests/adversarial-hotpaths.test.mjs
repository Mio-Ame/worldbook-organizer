import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCharacterWorldCoverage } from '../src/core/bindings.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { ensureSelect2RowsHavePinBtn } from '../src/native-filter/runtime-state.js';
import { bindPickerSearch } from '../src/native-filter/picker-search.js';

test('IME-only input is ignored and composition commit renders once', () => {
    const input = new EventTarget();
    input.parentElement = { querySelector: () => new EventTarget() };
    const updates = [];
    bindPickerSearch(input, (...args) => updates.push(args));
    input.value = 'zh';
    input.dispatchEvent(Object.assign(new Event('input'), { isComposing: true }));
    input.dispatchEvent(new Event('compositionstart'));
    input.dispatchEvent(new Event('input'));
    input.value = '中';
    input.dispatchEvent(new Event('compositionend'));
    input.dispatchEvent(new Event('input'));
    input.value = '中文';
    input.dispatchEvent(new Event('input'));
    assert.deepEqual(updates, [['中', true], ['中文', false]]);
});

test('shared embedded book coverage reads owners linearly, including a late real owner', () => {
    let reads = 0;
    const characters = Array.from({ length: 4000 }, (_, i) => ({ avatar: i + '.png', name: 'Card' + i }));
    const owners = characters.map(({ avatar, name }) => ({
        avatar, charName: name, get source() { reads++; return 'embedded'; },
    }));
    const coverage = () => summarizeCharacterWorldCoverage({
        characters, bindingMap: new Map([['Book', owners]]), worldNamesSet: new Set(['Book']),
    }).embeddedNameMatches;
    assert.equal(coverage().length, characters.length);
    assert.ok(reads < 10 * characters.length);
    owners.push({ avatar: '0.png', source: 'extra', charName: 'Card0' });
    assert.equal(coverage().length, 0);
});

test('lazy decoration pins the original value even with search badges', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    try {
        const list = dom.doc.createElement('ul');
        list.innerHTML = '<li class="select2-results__option"><span class="wbo-s2-item" data-wbo-world="Book">Alias<span>Group</span></span></li>';
        ensureSelect2RowsHavePinBtn(list, [list.querySelector('li')]);
        assert.equal(list.querySelector('button').getAttribute('data-pin-world'), 'Book');
    } finally { dom.restore(); }
});
