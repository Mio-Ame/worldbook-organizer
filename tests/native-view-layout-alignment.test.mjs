import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { clearNativeLayout, syncNativeLayout } from '../src/entry-groups/native-view-layout.js';

function buildHeader(doc) {
    const header = doc.createElement('div');
    header.id = 'WIEntryHeaderTitlesPC';
    for (const key of ['Title/Memo', 'Strategy', 'Position', 'Depth', 'Order', 'Trigger %']) {
        const label = doc.createElement('small');
        label.setAttribute('data-i18n', key);
        label.textContent = key;
        header.appendChild(label);
    }
    header.style.width = '240px';
    header.style.height = '36px';
    return header;
}

function columnStyle(label) {
    return {
        center: label.style.getPropertyValue('--weg-native-column-center'),
        width: label.style.getPropertyValue('--weg-native-column-width'),
        hidden: label.hasAttribute('data-weg-column-hidden'),
    };
}

test('empty worldbook header drops measured alignment and falls back to native columns', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    try {
        const list = dom.doc.createElement('div');
        list.id = 'world_popup_entries_list';
        const header = buildHeader(dom.doc);
        header.classList.add('weg-native-aligned-columns');
        for (const [index, label] of [...header.children].entries()) {
            label.style.setProperty('--weg-native-column-center', `${20 + index * 20}px`);
            label.style.setProperty('--weg-native-column-width', '16px');
            label.setAttribute('data-weg-column-hidden', '');
        }
        list.appendChild(header);
        dom.doc.body.appendChild(list);
        assert.equal(list.querySelectorAll('.world_entry[uid]').length, 0);

        syncNativeLayout(list, null, null);
        assert.equal(header.classList.contains('weg-native-aligned-columns'), false,
            'empty list must not retain the measured-column class');
        for (const label of header.children) {
            assert.deepEqual(columnStyle(label), { center: '', width: '', hidden: false },
                'empty list clears stale per-column variables and hidden markers');
        }
    } finally {
        clearNativeLayout();
        dom.restore();
    }
});

test('entries whose derived groups are all collapsed do not align before any visible measurement', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    try {
        const list = dom.doc.createElement('div');
        list.id = 'world_popup_entries_list';
        const header = buildHeader(dom.doc);
        const row = dom.doc.createElement('div');
        row.className = 'world_entry weg-native-group-collapsed';
        row.setAttribute('uid', '1');
        const title = dom.doc.createElement('textarea');
        title.setAttribute('name', 'comment');
        title.offsetWidth = 120;
        row.appendChild(title);
        list.append(header, row);
        dom.doc.body.appendChild(list);
        assert.equal(list.querySelectorAll('.world_entry[uid]').length, 1);

        syncNativeLayout(list, null, null);
        assert.equal(header.classList.contains('weg-native-aligned-columns'), false,
            'folded entries with no prior measured geometry keep native header layout');
        for (const label of header.children) {
            assert.deepEqual(columnStyle(label), { center: '', width: '', hidden: false },
                'no synthetic column coordinates are applied without a visible measurement');
        }

        // Once a real measurement exists, collapsing the same book keeps that real geometry.
        row.classList.remove('weg-native-group-collapsed');
        syncNativeLayout(list, null, null);
        assert.equal(header.classList.contains('weg-native-aligned-columns'), true,
            'visible entries with valid control coordinates enable aligned columns');
        const measured = [...header.children].map(columnStyle);
        assert.ok(measured.some((entry) => entry.center && entry.width), 'real geometry was recorded');
        row.classList.add('weg-native-group-collapsed');
        syncNativeLayout(list, null, null);
        assert.equal(header.classList.contains('weg-native-aligned-columns'), true,
            'historical measured geometry survives a later all-folded refresh');
        assert.deepEqual([...header.children].map(columnStyle), measured,
            'folded refresh preserves the last real measured coordinates');
    } finally {
        clearNativeLayout();
        dom.restore();
    }
});

test('native header stays transparent and group bars use currentColor surfaces without backdrop-filter', () => {
    const css = readFileSync(new URL('../src/entry-groups/native-view.css', import.meta.url), 'utf8');
    const headerRule = css.match(/#world_popup_entries_list\.weg-native-sorted-groups > #WIEntryHeaderTitlesPC \{([\s\S]*?)\n\}/);
    assert.ok(headerRule);
    assert.match(headerRule[1], /position:\s*relative !important;/);
    assert.match(headerRule[1], /inset-block-start:\s*auto !important;/);
    assert.match(headerRule[1], /background:\s*transparent !important;/);
    assert.match(headerRule[1], /background-image:\s*none !important;/);
    assert.match(headerRule[1], /border-bottom:\s*none !important;/);
    assert.match(headerRule[1], /color:\s*inherit;/);

    const headingRule = css.match(/#world_popup_entries_list\.weg-native-sorted-groups > \.weg-native-group-heading \{([\s\S]*?)\n\}/);
    assert.ok(headingRule);
    assert.match(headingRule[1], /border:\s*1px solid color-mix\(in srgb, currentColor 14%, transparent\);/);
    assert.match(headingRule[1], /border-inline-start:\s*3px solid color-mix\(in srgb, currentColor 30%, transparent\);/);
    assert.match(headingRule[1], /background-color:\s*color-mix\(in srgb, currentColor 7%, transparent\) !important;/);
    assert.match(headingRule[1], /background-image:\s*none !important;/);
    const hoverRule = css.match(/#world_popup_entries_list\.weg-native-sorted-groups > \.weg-native-group-heading:hover \{([\s\S]*?)\n\}/);
    assert.ok(hoverRule);
    assert.match(hoverRule[1], /background-color:\s*color-mix\(in srgb, currentColor 11%, transparent\) !important;/);
    const derivedRule = css.match(/#world_popup_entries_list\.weg-native-sorted-groups > \.weg-native-group-heading\.weg-native-db-derived \{([\s\S]*?)\n\}/);
    assert.ok(derivedRule);
    assert.match(derivedRule[1], /var\(--weg-accent, currentColor\)/);
    assert.match(derivedRule[1], /currentColor 7%, transparent/);
    assert.match(derivedRule[1], /8%/);
    assert.match(derivedRule[1], /background-image:\s*none !important;/);
    assert.match(css, /\.weg-native-list-sticky \{\s*inset-block-start:\s*0;/);
    const stickyRule = css.match(/\.weg-native-sticky-group \{([\s\S]*?)\n\}/);
    assert.ok(stickyRule);
    assert.match(stickyRule[1], /var\(--weg-native-sticky-bg, var\(--weg-bg-elevated-base, var\(--weg-bg-elevated, #1f222a\)\)\)/);
    assert.doesNotMatch(css.replace(/@keyframes weg-locate-pulse\s*\{[^]*?\n\}/, ''), /--SmartThemeBodyColor|--SmartThemeQuoteColor|--SmartThemeBlurTintColor/);
    assert.match(css, /backdrop-filter:\s*none !important;/);
});
