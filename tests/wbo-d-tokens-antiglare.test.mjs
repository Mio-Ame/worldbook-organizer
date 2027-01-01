import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { insertWboStylesheet, STYLE_LAYER_BASE } from '../src/style-loader.js';
import { readHostThemeVar, bindPanelCallbacks } from '../src/panel-window.js';
import { applyModalThemeAttributes } from '../src/entry-groups/panel-theme.js';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

test('R21-27: light-mode pure-white inset highlight <= 0.55, no 52% #1a1e24 switch crush, no switch outer glow', () => {
    const css10 = read('styles/10-base-window.css');
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');
    const egCss = read('src/entry-groups/style.css');

    for (const [name, css] of [
        ['10-base-window.css', css10],
        ['95-ui-liquid.css', css95],
        ['96-entry-groups-liquid.css', css96],
        ['src/entry-groups/style.css', egCss],
    ]) {
        assert.doesNotMatch(css, /#1a1e24/i, `${name} must not crush switch tracks with 52% #1a1e24`);
        for (const m of css.matchAll(/inset\s+[^;{}]*rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*([0-9]*\.?[0-9]+)\s*\)/gi)) {
            const alpha = Number(m[1]);
            assert.ok(alpha <= 0.55, `${name} has glare inset white alpha ${alpha} > 0.55: ${m[0]}`);
        }
    }

    const swBlocks95 = [...css95.matchAll(/([^;{}]*(?:wbo-switch-input|wbo-switch-track|wbo-stitch-switch)[^{}]*)\{([^}]*)\}/g)];
    for (const [, sel, body] of swBlocks95) {
        if (/::after|::before/.test(sel)) continue;
        if (!/:checked|\.is-on/.test(sel)) continue;
        for (const sh of body.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
            assert.doesNotMatch(sh[1], /0\s+0\s+\d+px\s+color-mix/i, `95-ui-liquid.css switch ${sel.trim()} must not have outer glow`);
        }
    }
    const swBlocks96 = [...css96.matchAll(/([^;{}]*(?:weg-switch|wbo-switch-input)[^{}]*)\{([^}]*)\}/g)];
    for (const [, sel, body] of swBlocks96) {
        if (/::after|::before/.test(sel)) continue;
        if (!/:checked|\.is-on/.test(sel)) continue;
        for (const sh of body.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
            assert.doesNotMatch(sh[1], /0\s+0\s+\d+px\s+color-mix/i, `96-entry-groups-liquid.css switch ${sel.trim()} must not have outer glow`);
        }
    }
});

test('R21-28: canonical switch tokens, zero --weg-liq-* mirrors, --wbo-check-ink declared', () => {
    const css10 = read('styles/10-base-window.css');
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');
    const egCss = read('src/entry-groups/style.css');
    const egTheme = read('src/entry-groups/panel-theme.js');
    const winJs = read('src/panel-window.js');

    assert.match(css10, /--wbo-check-ink:\s*var\(--wbo-accent-fg,\s*#ffffff\);/);
    assert.match(css10, /--wbo-sw-track-on:/);
    assert.match(css10, /--wbo-sw-track-off:/);
    assert.match(css10, /--wbo-sw-thumb-on:/);
    assert.match(css10, /--wbo-sw-thumb-off:/);

    for (const [name, src] of [
        ['styles/95-ui-liquid.css', css95],
        ['styles/96-entry-groups-liquid.css', css96],
        ['src/entry-groups/style.css', egCss],
    ]) {
        assert.doesNotMatch(src, /--weg-liq-/, `${name} must not contain deprecated --weg-liq-* mirror tokens`);
    }
    assert.doesNotMatch(winJs, /setProperty\(['"]--weg-liq-/, 'src/panel-window.js must not set deprecated --weg-liq-* mirror tokens');
    assert.doesNotMatch(egTheme, /setProperty\(['"]--weg-(?:liq|host-glass|custom-glass)-/);
    assert.doesNotMatch(css96, /--weg-track-|--weg-thumb/);
    assert.doesNotMatch(egCss, /--weg-track-|--weg-thumb/);
});

test('R21-29: insertWboStylesheet enforces deterministic 5-layer DOM order regardless of call order', () => {
    const loaderSrc = read('src/style-loader.js');
    assert.ok(loaderSrc.split('\n').length <= 120, 'src/style-loader.js must stay <= 120 lines');
    assert.deepEqual(Object.keys(STYLE_LAYER_BASE), ['base', 'module', 'workbench', 'entry-groups', 'liquid']);

    const makeHead = () => {
        const children = [];
        return {
            children,
            querySelectorAll() { return children.slice(); },
            insertBefore(node, ref) {
                const oldIdx = children.indexOf(node);
                if (oldIdx >= 0) children.splice(oldIdx, 1);
                const idx = children.indexOf(ref);
                if (idx >= 0) children.splice(idx, 0, node);
                else children.push(node);
            },
            appendChild(node) {
                const oldIdx = children.indexOf(node);
                if (oldIdx >= 0) children.splice(oldIdx, 1);
                children.push(node);
            },
        };
    };
    const makeLink = (id) => { const a = new Map(); return { id, dataset: {}, tagName: 'LINK', setAttribute: (k, v) => a.set(k, String(v)), getAttribute: (k) => a.get(k) ?? null, hasAttribute: (k) => a.has(k) }; };

    const items = [
        { id: 'base-0', layer: 'base', order: 0 },
        { id: 'module-0', layer: 'module', order: 0 },
        { id: 'module-1', layer: 'module', order: 1 },
        { id: 'wb-0', layer: 'workbench', order: 0 },
        { id: 'wb-1', layer: 'workbench', order: 1 },
        { id: 'eg-0', layer: 'entry-groups', order: 0 },
        { id: 'eg-1', layer: 'entry-groups', order: 1 },
        { id: 'liq-0', layer: 'liquid', order: 0 },
        { id: 'liq-1', layer: 'liquid', order: 1 },
    ];
    const expected = items.map((x) => x.id);

    const permutations = [
        items,
        [...items].reverse(),
        [items[7], items[5], items[3], items[1], items[8], items[6], items[4], items[2], items[0]],
        [items[5], items[8], items[0], items[4], items[2], items[7], items[1], items[6], items[3]],
    ];

    for (const perm of permutations) {
        const head = makeHead();
        for (const item of perm) {
            insertWboStylesheet(head, makeLink(item.id), item.layer, item.order);
        }
        assert.deepEqual(head.children.map((c) => c.id), expected);
    }

    const css10 = read('styles/10-base-window.css');
    for (const tok of ['--wbo-z-sticky:', '--wbo-z-floating:', '--wbo-z-modal:', '--wbo-z-popover:', '--wbo-z-toast:', '--wbo-z-confirm:']) {
        assert.ok(css10.includes(tok), `10-base-window.css must define ${tok}`);
    }
});

test('R21-9 + R21-15: offscreen readHostThemeVar falls back to body/documentElement & entry-groups follows main panel quote color', (t) => {
    const prevDoc = globalThis.document;
    const prevGetCS = globalThis.getComputedStyle;
    const prevST = globalThis.SillyTavern;
    const prevHTML = globalThis.HTMLElement;
    t.after(() => {
        bindPanelCallbacks(null);
        if (prevDoc === undefined) delete globalThis.document;
        else globalThis.document = prevDoc;
        if (prevGetCS === undefined) delete globalThis.getComputedStyle;
        else globalThis.getComputedStyle = prevGetCS;
        if (prevST === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = prevST;
        if (prevHTML === undefined) delete globalThis.HTMLElement;
        else globalThis.HTMLElement = prevHTML;
    });

    const bodyEl = { isConnected: true, __vars: { '--SmartThemeQuoteColor': '#c94a5a' } };
    const rootEl = { isConnected: true, __vars: { '--SmartThemeQuoteColor': '#aa3344' } };
    const offscreenEl = { isConnected: false, __vars: {} };

    globalThis.HTMLElement = class {};
    globalThis.document = { body: bodyEl, documentElement: rootEl, getElementById: () => null, querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} };
    globalThis.getComputedStyle = (el) => ({
        getPropertyValue: (name) => (el?.__vars?.[name] || ''),
    });
    bindPanelCallbacks({
        getState: () => ({
            settings: {
                themeMode: 'light',
                uiStyle: 'liquid',
                themePalette: 'host',
                liquidPalette: 'host',
                liquidPreset: 'liquid',
                entryGroupsThemePalette: 'follow',
                entryGroupsThemeMode: 'follow',
            },
        }),
    });
    globalThis.SillyTavern = {
        getContext: () => ({
            extensionSettings: {
                worldbook_organizer: {
                    themeMode: 'light',
                    uiStyle: 'liquid',
                    themePalette: 'host',
                    liquidPalette: 'host',
                    liquidPreset: 'liquid',
                    entryGroupsThemePalette: 'follow',
                    entryGroupsThemeMode: 'follow',
                },
            },
        }),
    };

    assert.equal(readHostThemeVar(offscreenEl, '--SmartThemeQuoteColor'), '#c94a5a');

    const props = new Map();
    const attrs = new Map();
    const classes = new Set();
    const modalEl = {
        isConnected: false,
        style: {
            setProperty: (k, v) => props.set(k, v),
            removeProperty: (k) => props.delete(k),
        },
        setAttribute: (k, v) => attrs.set(k, v),
        removeAttribute: (k) => attrs.delete(k),
        classList: {
            toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); },
        },
    };

    applyModalThemeAttributes(modalEl);

    assert.equal(attrs.get('data-wbo-palette'), 'host');
    assert.equal(attrs.get('data-wbo-liquid-palette'), 'host');
    assert.ok(classes.has('wbo-ui-liquid') && classes.has('weg-ui-liquid'));
    assert.ok(classes.has('wbo-theme-light') && classes.has('weg-theme-light'));
    const accent = String(props.get('--wbo-accent') || props.get('--wbo-liquid-accent') || '');
    assert.ok(accent.startsWith('#'), `expected hex ambient accent, got ${accent}`);
    assert.notEqual(accent.toLowerCase(), '#47768e', 'must never fall back to steel-blue #47768e');
    const r = parseInt(accent.slice(1, 3), 16);
    const b = parseInt(accent.slice(5, 7), 16);
    assert.ok(r > b + 20, `expected warm-reddish accent from #c94a5a, got ${accent}`);
});

test('R21-18 + R21-21 + R21-23: disabled button radius, floating menu & touch pin-btn guard, unified checkbox accent & filter:none', () => {
    const css10 = read('styles/10-base-window.css');
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');
    const egCss = read('src/entry-groups/style.css');

    assert.doesNotMatch(css96, /\.weg-btn:not\(:disabled\)|\.weg-mini-btn:not\(:disabled\)/);
    assert.doesNotMatch(egCss, /\.weg-entry-row:focus-within\s+\.weg-pin-btn/);
    assert.match(egCss, /@media\s*\(hover:\s*hover\)\s+and\s*\(pointer:\s*fine\)[\s\S]*?\.weg-group-header:hover\s+\.weg-pin-btn[\s\S]*?\.weg-entry-row:hover\s+\.weg-pin-btn/);

    assert.match(css10, /filter:\s*none\s*!important;/);
    assert.match(css95, /filter:\s*none\s*!important;/);
    assert.match(css96, /filter:\s*none\s*!important;/);
    assert.match(egCss, /filter:\s*none\s*!important;/);
    assert.doesNotMatch(css95, /#6b6963/i);
    assert.doesNotMatch(egCss, /color-mix\(in srgb,\s*var\(--weg-fg\)\s*62%/);
});
