import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { mirrorNativeSelectAppearance } from '../src/native-filter.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function createStyle() {
    const values = new Map();
    const priorities = new Map();
    return {
        setProperty(property, value, priority = '') {
            values.set(property, String(value));
            priorities.set(property, String(priority || ''));
        },
        removeProperty(property) {
            values.delete(property);
            priorities.delete(property);
        },
        getPropertyValue(property) { return values.get(property) ?? ''; },
        getPropertyPriority(property) { return priorities.get(property) ?? ''; },
    };
}

function createNativeStyle() {
    return {
        backgroundColor: 'rgb(240, 240, 240)',
        backgroundImage: 'url("theme-a.png")',
        backgroundSize: 'cover',
        backgroundRepeat: 'no-repeat',
        backgroundPosition: 'center',
        backgroundAttachment: 'fixed',
        backdropFilter: 'blur(12px)',
        webkitBackdropFilter: 'blur(12px)',
        borderTopWidth: '0px',
        borderTopStyle: 'none',
        borderTopColor: 'transparent',
        borderRightWidth: '0px',
        borderRightStyle: 'none',
        borderRightColor: 'transparent',
        borderBottomWidth: '1px',
        borderBottomStyle: 'solid',
        borderBottomColor: 'rgb(200, 30, 30)',
        borderLeftWidth: '0px',
        borderLeftStyle: 'none',
        borderLeftColor: 'transparent',
        borderRadius: '4px',
        boxShadow: 'none',
        color: 'rgb(20, 20, 20)',
        fontSize: '13px',
        fontFamily: 'TestFont',
        fontWeight: '400',
        paddingLeft: '16px',
        marginTop: '0px',
        marginRight: '0px',
        marginBottom: '0px',
        marginLeft: '0px',
        alignSelf: 'auto',
        verticalAlign: 'middle',
        getPropertyValue(property) {
            if (property === '-webkit-backdrop-filter') return this.webkitBackdropFilter;
            return '';
        },
    };
}

test('mirrorNativeSelectAppearance mirrors four borders, background material and priority', () => {
    const prevGcs = globalThis.getComputedStyle;
    const prevInner = globalThis.innerWidth;
    const cs = createNativeStyle();
    globalThis.innerWidth = 390;
    globalThis.getComputedStyle = () => cs;
    try {
        const selectEl = {
            multiple: false,
            parentElement: null,
            classList: { contains: () => false, add() {}, remove() {} },
            getBoundingClientRect: () => ({ height: 36 }),
        };
        const triggerEl = { style: createStyle() };
        mirrorNativeSelectAppearance(selectEl, triggerEl);
        const style = triggerEl.style;
        assert.equal(style.getPropertyValue('border-top'), '0px none transparent');
        assert.equal(style.getPropertyValue('border-right'), '0px none transparent');
        assert.equal(style.getPropertyValue('border-bottom'), '1px solid rgb(200, 30, 30)');
        assert.equal(style.getPropertyValue('border-left'), '0px none transparent');
        for (const property of ['border-top', 'border-right', 'border-bottom', 'border-left']) {
            assert.equal(style.getPropertyPriority(property), 'important', property);
        }
        assert.equal(style.getPropertyValue('border'), '');
        const importantValues = {
            'background-color': 'rgb(240, 240, 240)',
            'background-image': 'url("theme-a.png")',
            'background-size': 'cover',
            'background-repeat': 'no-repeat',
            'background-position': 'center',
            'background-attachment': 'fixed',
            'border-radius': '4px',
            color: 'rgb(20, 20, 20)',
            'box-shadow': 'none',
            'backdrop-filter': 'blur(12px)',
            '-webkit-backdrop-filter': 'blur(12px)',
            appearance: 'none',
        };
        for (const [property, value] of Object.entries(importantValues)) {
            assert.equal(style.getPropertyValue(property), value, property);
            assert.equal(style.getPropertyPriority(property), 'important', `${property} priority`);
        }
        assert.equal(style.getPropertyValue('padding'), '0 8px');
        assert.equal(style.getPropertyValue('height'), '36px');
    } finally {
        globalThis.getComputedStyle = prevGcs;
        globalThis.innerWidth = prevInner;
    }
});

test('mirrorNativeSelectAppearance invalidates cache on border/background/backdrop changes and keeps priorities', () => {
    const prevGcs = globalThis.getComputedStyle;
    const prevInner = globalThis.innerWidth;
    const cs = createNativeStyle();
    globalThis.innerWidth = 390;
    globalThis.getComputedStyle = () => cs;
    try {
        const selectEl = {
            multiple: false,
            parentElement: null,
            classList: { contains: () => false, add() {}, remove() {} },
            getBoundingClientRect: () => ({ height: 36 }),
        };
        const first = { style: createStyle() };
        mirrorNativeSelectAppearance(selectEl, first);
        const cached = { style: createStyle() };
        mirrorNativeSelectAppearance(selectEl, cached);
        assert.equal(cached.style.getPropertyValue('border-bottom'), '1px solid rgb(200, 30, 30)');
        assert.equal(cached.style.getPropertyPriority('border-bottom'), 'important');
        assert.equal(cached.style.getPropertyPriority('background-image'), 'important');

        cs.borderLeftWidth = '1px';
        cs.borderLeftStyle = 'dashed';
        cs.borderLeftColor = 'rgb(10, 120, 200)';
        cs.backgroundImage = 'url("theme-b.png")';
        cs.backdropFilter = 'blur(8px)';
        const changed = { style: createStyle() };
        mirrorNativeSelectAppearance(selectEl, changed);
        assert.equal(changed.style.getPropertyValue('border-left'), '1px dashed rgb(10, 120, 200)');
        assert.equal(changed.style.getPropertyValue('border-bottom'), '1px solid rgb(200, 30, 30)');
        assert.equal(changed.style.getPropertyValue('background-image'), 'url("theme-b.png")');
        assert.equal(changed.style.getPropertyValue('backdrop-filter'), 'blur(8px)');
        assert.equal(changed.style.getPropertyPriority('background-image'), 'important');
    } finally {
        globalThis.getComputedStyle = prevGcs;
        globalThis.innerWidth = prevInner;
    }
});

test('mobile trigger CSS keeps compact gap and stripped placeholder copy', () => {
    const css = read('styles/10-base-window.css');
    const triggerRule = css.match(/\.wbo-mobile-editor-trigger \{([\s\S]*?)\n\}/);
    assert.ok(triggerRule);
    assert.match(triggerRule[1], /gap:\s*4px !important;/);
    const source = read('src/native-filter.js') + read('src/native-filter/runtime-state.js');
    assert.match(source, /const placeholderText = rawPlaceholder\.replace\([\s\S]*?\)\.trim\(\) \|\| rawPlaceholder;/);
    assert.match(source, /const rawPlaceholder = selectEl\.querySelector\('option\[value=""\]'\)\?\.textContent\?\.trim\(\)/);
    assert.match(source, /<span class="wbo-mobile-trigger-text">选择以编辑<\/span>/);
});

test('Select2 global search uses translucent neutral styling and host-ink placeholder', () => {
    const css = read('styles/60-responsive-media.css');
    const base = css.match(/\.select2-dropdown\[data-wbo-instance-role\] \.wbo-global-search \{([\s\S]*?)\n\}/);
    assert.ok(base);
    assert.match(base[1], /background-color:\s*color-mix\(in srgb, var\(--wbo-dropdown-ink, currentColor\) 5%, transparent\) !important;/);
    assert.match(base[1], /background-image:\s*none !important;/);
    assert.match(base[1], /border:\s*1px solid color-mix\(in srgb, var\(--wbo-dropdown-ink, currentColor\) 20%, transparent\) !important;/);
    assert.match(base[1], /box-shadow:\s*none !important;/);
    assert.match(base[1], /color:\s*var\(--wbo-dropdown-ink, inherit\) !important;/);
    const focus = css.match(/\.select2-dropdown\[data-wbo-instance-role\] \.wbo-global-search:focus \{([\s\S]*?)\n\}/);
    assert.ok(focus);
    assert.match(focus[1], /border-color:\s*color-mix\(in srgb, var\(--wbo-dropdown-ink, currentColor\) 45%, transparent\) !important;/);
    assert.match(focus[1], /box-shadow:\s*none !important;/);
    const placeholder = css.match(/\.select2-dropdown\[data-wbo-instance-role\] \.wbo-global-search::placeholder \{([\s\S]*?)\n\}/);
    assert.ok(placeholder);
    assert.match(placeholder[1], /color:\s*color-mix\(in srgb, var\(--wbo-dropdown-ink, currentColor\) 55%, transparent\) !important;/);
});
