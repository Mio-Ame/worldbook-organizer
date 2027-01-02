import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { detectHostThemeClass } from '../src/panel-window.js';
import { detectHostColorScheme } from '../src/entry-groups/host.js';
import { colorChannels, ensureDropdownSurface, luminance, opaqueShellPaint } from '../src/native-filter/bar-mount.js';

const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const css = source('styles/10-base-window.css');
const liquid = source('styles/95-ui-liquid.css');
const bar = source('src/native-filter/bar-mount.js');

test('external lists consume the contrast backing once above the 18% host shell, independent of light palette tokens', () => {
    const list = css.match(/\.wbo-ext-group-popover \.wbo-ext-group-list\s*\{([^}]+)\}/)[1];
    assert.match(list, /position: relative/);
    assert.match(list, /z-index: 1/);
    assert.equal(list.match(/--wbo-dropdown-contrast-backing/g)?.length, 1);
    assert.match(css, /\.wbo-ext-group-popover\[data-wbo-palette="host"\]\s*\{\s*background-color: var\(--wbo-dropdown-shell-base/);
    assert.match(css, /\.wbo-ext-group-opt :is\(span, svg\)\s*\{[^}]+-webkit-text-fill-color: currentColor !important/);
    assert.doesNotMatch(liquid, /\.wbo-ext-group-list\s*\{[^}]+background: transparent/);
    assert.match(liquid, /\.wbo-ext-group-popover\.wbo-ui-liquid:not\(\[data-wbo-palette="host"\]\)/);
});

test('both cache hits reuse the opaque fallback without storing external paint in the mobile snapshot', () => {
    for (const hit of ['cachedFast', 'cachedSnapshot']) {
        assert.ok(bar.includes('applyDropdownMaterialSnapshot(root, list, ' + hit + ', { opaqueShellBase })'));
    }
    const receivers = bar.split('\n').filter(line => line.includes('.wbo-ext-group-popover'));
    assert.equal(receivers.length, 1);
    assert.ok(receivers[0].includes("requestedOpaqueBase || root?.matches?.('.wbo-ext-group-popover, .wbo-mp-popover')"));
    assert.ok(bar.includes('            opaqueShellBase,'));
    assert.match(bar, /opaqueBase: cssRgb\(shellEffectivePaint\)/);
});

test('inline frame removal is scoped to managed global Select2 fields and keeps a focus indicator', () => {
    assert.match(css, /#WIMultiSelector #world_info\[data-wbo-s2-ready\][^{]+:is\(input, textarea\)\.select2-search__field\s*\{[^}]+border: 0 !important/);
    assert.match(css, /\.select2-selection:focus-within\s*\{\s*outline:/);
});

test('R23-19 live host style changes invalidate the shared decision without new style probes', t => {
    const dom = installMockNativeFilterDom();
    t.after(() => dom.restore());
    const host = dom.doc.createElement('div');
    host.id = 'WorldInfo';
    dom.doc.body.appendChild(host);
    const sheet = dom.doc.createElement('style');
    dom.doc.documentElement.appendChild(sheet);
    // Model the live computed declaration returned by CSSOM. Inline styles and classes never change.
    let reads = 0;
    const rules = {
        dark: ['#151921', '#171717'], light: ['#f5f5f5', '#fefefe'],
        nightGlass: ['rgba(255,255,255,.12)', '#f4f4f4'], dayGlass: ['rgba(0,0,0,.12)', '#111'],
    };
    const style = {
        get backgroundColor() { return rules[sheet.textContent][0]; },
        get color() { return rules[sheet.textContent][1]; },
        getPropertyValue: name => name === '--SmartThemeBodyColor' ? rules[sheet.textContent][1] : '',
    };
    globalThis.getComputedStyle = node => { reads++; return node === host ? style : node.style; };
    for (const [rule, expected] of [['dark', 'dark'], ['light', 'light'], ['nightGlass', 'dark'], ['dayGlass', 'light'], ['dark', 'dark']]) {
        sheet.textContent = rule;
        assert.equal(detectHostThemeClass(), 'wbo-theme-' + expected, rule);
        assert.equal(detectHostColorScheme(), expected, rule);
        const paint = opaqueShellPaint(colorChannels(style.backgroundColor), style);
        assert.equal(luminance(paint) < 0.179 ? 'dark' : 'light', expected, rule);
    }
    const before = reads;
    for (let i = 0; i < 50; i++) detectHostThemeClass();
    assert.equal(reads, before);
    sheet.textContent = 'nightGlass';
    dom.doc.body.style.backgroundColor = 'rgb(255, 255, 255)';
    assert.equal(detectHostColorScheme(), 'light', 'actual opaque backing overrides estimated backing');
    dom.doc.body.style.backgroundColor = 'rgb(0, 0, 0)';
    assert.equal(detectHostColorScheme(), 'dark');
});

test('R23-19 dropdown opacity floor keeps faint white glass dark with light host ink', t => {
    const dom = installMockNativeFilterDom();
    t.after(() => dom.restore());
    const root = dom.doc.createElement('div');
    const list = dom.doc.createElement('ul');
    root.appendChild(list);
    dom.doc.body.appendChild(root);
    globalThis.getComputedStyle = el => el.style;
    for (const node of [dom.doc.documentElement, dom.doc.body, root, list]) {
        Object.assign(node.style, { color: '#f4f4f4', backgroundColor: 'transparent', backgroundImage: 'none' });
        node.style.setProperty('--SmartThemeBodyColor', '#f4f4f4');
        node.style.setProperty('--SmartThemeBlurTintColor', 'rgba(255,255,255,.08)');
    }
    root.style.backgroundColor = 'rgba(255,255,255,.12)';
    root.style.backdropFilter = 'blur(12px)';
    const dispose = ensureDropdownSurface(root, list, null, { observe: false });
    t.after(dispose);
    assert.equal(root.dataset.wboSampledTone, 'dark');
    const shell = colorChannels(root.style.getPropertyValue('--wbo-dropdown-shell-base'));
    assert.ok(shell[3] >= 0.82 && luminance(shell) < 0.179);
    const same = opaqueShellPaint([255, 255, 255, .08], root.style);
    assert.ok(Math.abs(same[0] - (255 * .08 + 25 * .92)) < 0.001, 'a tint used as the shell is painted only once');
    const painted = opaqueShellPaint([255, 255, 255, .12], root.style);
    assert.ok(Math.abs(painted[0] - (255 * .12 + .88 * (255 * .08 + 25 * .92))) < 0.001);
});

test('R24-36 explicit dark translucent host drawer ignores unapplied light tint and prefers host computed color', t => {
    const dom = installMockNativeFilterDom();
    t.after(() => dom.restore());
    const host = dom.doc.createElement('div');
    host.id = 'WorldInfo';
    dom.doc.body.appendChild(host);
    for (const node of [dom.doc.documentElement, dom.doc.body]) {
        node.style.backgroundColor = 'transparent';
        node.style.color = 'rgb(34, 34, 34)';
        node.style.setProperty('--SmartThemeBlurTintColor', 'rgba(255, 255, 255, 0.9)');
        node.style.setProperty('--SmartThemeBodyColor', 'rgb(34, 34, 34)');
    }
    host.style.backgroundColor = 'rgba(18, 18, 23, 0.18)';
    host.style.color = 'rgba(255, 255, 255, 0.984)';
    host.style.setProperty('--SmartThemeBlurTintColor', 'rgba(255, 255, 255, 0.9)');
    host.style.setProperty('--SmartThemeBodyColor', 'rgb(34, 34, 34)');
    globalThis.getComputedStyle = el => el.style;

    assert.equal(detectHostThemeClass(), 'wbo-theme-dark');
    assert.equal(detectHostColorScheme(), 'dark');
    const shell = opaqueShellPaint([18, 18, 23, 0.18], host.style);
    assert.ok(luminance(shell) < 0.179, `expected dark shell paint, got ${shell}`);

    // Transparent host drawer still falls back to --SmartThemeBlurTintColor.
    host.style.backgroundColor = 'rgba(0, 0, 0, 0)';
    host.style.color = 'rgb(34, 34, 34)';
    assert.equal(detectHostThemeClass(), 'wbo-theme-light');
    assert.equal(detectHostColorScheme(), 'light');
});
