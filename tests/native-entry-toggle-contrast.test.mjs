import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../src/entry-groups/style.css', import.meta.url), 'utf8');
const nativeViewCss = readFileSync(new URL('../src/entry-groups/native-view.css', import.meta.url), 'utf8');
const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ruleIn = (source, selector) => source.match(new RegExp(`^${escapeRe(selector)}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm'))?.[1] || '';
const rule = (selector) => ruleIn(nativeViewCss, selector);

test('native grouping toolbar and switch inherit host menu_button surface without hardcoded overrides (R17 D-1)', () => {
    const manager = rule('#weg-native-group-manager');
    assert.doesNotMatch(manager, /border:|background-color:|background:/);
    const managerFocus = rule('#weg-native-group-manager:focus-visible');
    assert.match(managerFocus, /outline:\s*2px solid color-mix\(in srgb, currentColor 70%, transparent\);/);
    const buttonFocus = rule('#weg-native-entry-controls > .menu_button:focus-visible');
    assert.match(buttonFocus, /outline:\s*2px solid color-mix\(in srgb, currentColor 70%, transparent\);/);
    assert.match(rule('#weg-native-group-enabled'), /color:\s*inherit;/);
    const checkedLabel = rule('.weg-native-entry-switch[aria-checked="true"] > .weg-native-visibility-label');
    assert.match(checkedLabel, /color:\s*inherit;/);
    for (const source of [manager, managerFocus, buttonFocus, checkedLabel]) {
        assert.doesNotMatch(source, /--SmartThemeBodyColor|--SmartThemeQuoteColor/);
    }
});

test('native-view toolbar rules avoid host palette variables and defer button chrome to host theme (R17 D-1)', () => {
    assert.doesNotMatch(css, /#weg-native-|\.weg-native-(?!themed\b)/);
    assert.doesNotMatch(nativeViewCss.split('@keyframes weg-locate-pulse')[0], /--SmartThemeBodyColor|--SmartThemeQuoteColor|--SmartThemeBlurTintColor/);
    assert.match(nativeViewCss, /color:\s*inherit;/);
    assert.match(nativeViewCss, /outline:\s*2px solid color-mix\(in srgb, currentColor 70%, transparent\);/);
    const track = ruleIn(nativeViewCss, '.weg-native-entry-track');
    const knob = ruleIn(nativeViewCss, '.weg-native-entry-track > span');
    const checkedTrack = ruleIn(nativeViewCss, '#weg-native-group-enabled[aria-checked="true"] .weg-native-entry-track');
    const checkedKnob = ruleIn(nativeViewCss, '#weg-native-group-enabled[aria-checked="true"] .weg-native-entry-track > span');
    assert.match(track, /border:\s*1px solid color-mix\(in srgb, currentColor 24%, transparent\);/);
    assert.match(track, /background:\s*var\(--weg-native-sw-off,\s*color-mix\(in srgb, currentColor 34%, transparent\)\);/);
    assert.match(knob, /background:\s*#ffffff;/);
    assert.match(checkedTrack, /border-color:\s*color-mix\(in srgb, var\(--wbo-sw-track-on, var\(--weg-native-sw-on\)\) 82%, transparent\);/);
    assert.match(checkedTrack, /background:\s*var\(--wbo-sw-track-on, var\(--weg-native-sw-on\)\);/);
    assert.match(checkedKnob, /transform:\s*translateX\(12px\);/);
});

test('native-view header and non-sticky group headings defer surface to host theme while sticky stays opaque (R17 D-1)', () => {
    const header = ruleIn(nativeViewCss, '#world_popup_entries_list.weg-native-sorted-groups > #WIEntryHeaderTitlesPC');
    assert.match(header, /position:\s*relative(?:\s*!important)?;/);
    assert.match(header, /inset-block-start:\s*auto(?:\s*!important)?;/);
    assert.doesNotMatch(header, /background:\s*transparent !important;/);
    assert.doesNotMatch(header, /background-image:\s*none !important;/);
    const listSticky = ruleIn(nativeViewCss, '.weg-native-list-sticky');
    assert.match(listSticky, /inset-block-start:\s*0;/);
    assert.doesNotMatch(listSticky, /--weg-native-title-height/);
    const baseHeading = ruleIn(nativeViewCss, '#world_popup_entries_list.weg-native-sorted-groups > .weg-native-group-heading');
    const offHeading = ruleIn(nativeViewCss, '#world_popup_entries_list.weg-native-sorted-groups > .weg-native-group-heading[data-weg-group-state="off"]');
    const dbHeading = ruleIn(nativeViewCss, '#world_popup_entries_list.weg-native-sorted-groups > .weg-native-group-heading.weg-native-db-derived');
    assert.doesNotMatch(baseHeading, /background-color:.*!important;/);
    assert.doesNotMatch(baseHeading, /background-image:.*!important;/);
    assert.match(baseHeading, /color:\s*inherit;/);
    assert.doesNotMatch(offHeading, /background-color:.*!important;/);
    assert.match(offHeading, /color:\s*color-mix\(in srgb, currentColor 70%, transparent\);/);
    assert.match(dbHeading, /--weg-accent/);
    assert.doesNotMatch(dbHeading, /background-color:.*!important;|background-image:.*!important;/);
    const stickyHeading = ruleIn(nativeViewCss, '.weg-native-sticky-group');
    const stickyOffHeading = ruleIn(nativeViewCss, '.weg-native-sticky-group[data-weg-group-state="off"]');
    assert.match(stickyHeading, /background-color:\s*var\(--weg-native-sticky-bg, var\(--weg-bg-elevated-base, var\(--weg-bg-elevated, #1f222a\)\)\) !important;/);
    assert.match(stickyOffHeading, /background-color:\s*var\(--weg-native-sticky-bg, var\(--weg-bg-elevated-base, var\(--weg-bg-elevated, #1f222a\)\)\) !important;/);
    const buttonReset = nativeViewCss.match(/#WorldInfo #world_popup_entries_list\.weg-native-sorted-groups > \.weg-native-group-heading > :is\(button\.weg-native-group-disclosure, button\.weg-native-group-drag\),\s*#WorldInfo #world_popup_entries_list\.weg-native-sorted-groups \.weg-native-sticky-group > button\.weg-native-group-disclosure \{([\s\S]*?)\n\}/);
    assert.ok(buttonReset);
    assert.match(buttonReset[1], /border:\s*0 !important;/);
    assert.match(buttonReset[1], /border-radius:\s*0 !important;/);
    assert.match(buttonReset[1], /background:\s*transparent !important;/);
    assert.match(buttonReset[1], /background-image:\s*none !important;/);
    assert.match(buttonReset[1], /box-shadow:\s*none !important;/);
    assert.match(nativeViewCss, /@supports \(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\) \{[\s\S]*button\.weg-native-group-disclosure[\s\S]*backdrop-filter:\s*none !important;\s*-webkit-backdrop-filter:\s*none !important;/);
    assert.doesNotMatch(nativeViewCss, /\.weg-native-group-undo\b/);
});

test('native grouping switch keeps readable closed and open states without theme palette variables', () => {
    const track = rule('.weg-native-entry-track');
    const trackKnob = rule('.weg-native-entry-track > span');
    const checkedTrack = rule('.weg-native-entry-switch[aria-checked="true"] > .weg-native-entry-track');
    const checkedKnob = rule('.weg-native-entry-switch[aria-checked="true"] > .weg-native-entry-track > span');
    assert.match(track, /background:\s*var\(--weg-native-sw-off,\s*color-mix\(in srgb, currentColor 34%, transparent\)\);/);
    assert.match(track, /box-shadow:\s*none;/);
    assert.match(track, /padding:\s*2px;/);
    assert.match(track, /box-sizing:\s*border-box;/);
    assert.match(trackKnob, /background:\s*#ffffff;/);
    assert.match(trackKnob, /box-shadow:\s*0 1px 2px rgba\(0, 0, 0, 0\.28\);/);
    assert.match(checkedTrack, /background-color:\s*var\(--wbo-sw-track-on, var\(--weg-native-sw-on\)\);/);
    assert.match(checkedTrack, /box-shadow:\s*none;/);
    assert.match(checkedKnob, /transform:\s*translateX\(11px\);/);
    assert.match(checkedKnob, /transform:\s*translateX\(11px\);/);
    for (const source of [track, trackKnob, checkedTrack, checkedKnob]) {
        assert.doesNotMatch(source, /--SmartThemeBodyColor|--SmartThemeQuoteColor/);
    }
});

test('R23-3: native group heading and only its named controls suppress selection and callout', () => {
    const selector = /#world_popup_entries_list\.weg-native-sorted-groups :is\(\s*\.weg-native-group-heading, \.weg-native-sticky-group, \.weg-native-group-disclosure,\s*\.weg-native-group-drag, \.weg-native-db-readonly-badge\s*\)\s*\{([^}]*)\}/;
    const body = nativeViewCss.match(selector)?.[1] || '';
    for (const prop of ['user-select', '-webkit-user-select', '-webkit-touch-callout']) {
        assert.ok(body.includes(prop + ': none;'), prop);
    }
    assert.doesNotMatch(body, /touch-action\s*:/);
});
