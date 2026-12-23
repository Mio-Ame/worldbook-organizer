import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../src/entry-groups/style.css', import.meta.url), 'utf8');
const nativeViewCss = readFileSync(new URL('../src/entry-groups/native-view.css', import.meta.url), 'utf8');
const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ruleIn = (source, selector) => source.match(new RegExp(`^${escapeRe(selector)}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm'))?.[1] || '';
const rule = (selector) => ruleIn(nativeViewCss, selector);

test('native grouping toolbar and switch derive their contrast from currentColor', () => {
    const manager = rule('#weg-native-group-manager');
    assert.match(manager, /border:\s*1px solid color-mix\(in srgb, currentColor 16%, transparent\);/);
    assert.match(manager, /background-color:\s*color-mix\(in srgb, currentColor 4%, transparent\);/);
    const managerHover = rule('#weg-native-group-manager:hover');
    assert.match(managerHover, /background-color:\s*color-mix\(in srgb, currentColor 10%, transparent\);/);
    const managerFocus = rule('#weg-native-group-manager:focus-visible');
    assert.match(managerFocus, /outline:\s*2px solid color-mix\(in srgb, currentColor 70%, transparent\);/);
    const buttonFocus = rule('#weg-native-entry-controls > .menu_button:focus-visible');
    assert.match(buttonFocus, /outline:\s*2px solid color-mix\(in srgb, currentColor 70%, transparent\);/);
    assert.match(rule('#weg-native-group-enabled'), /color:\s*inherit;/);
    const checkedLabel = rule('.weg-native-entry-switch[aria-checked="true"] > .weg-native-visibility-label');
    assert.match(checkedLabel, /color:\s*inherit;/);
    for (const source of [manager, managerHover, managerFocus, buttonFocus, checkedLabel]) {
        assert.doesNotMatch(source, /--SmartThemeBodyColor|--SmartThemeQuoteColor/);
    }
});

test('native-view toolbar rules use currentColor and avoid host palette variables', () => {
    assert.doesNotMatch(css, /#weg-native-|\.weg-native-(?!themed\b)/);
    assert.doesNotMatch(nativeViewCss.split('@keyframes weg-locate-pulse')[0], /--SmartThemeBodyColor|--SmartThemeQuoteColor|--SmartThemeBlurTintColor/);
    assert.match(nativeViewCss, /border:\s*1px solid color-mix\(in srgb, currentColor 16%, transparent\);/);
    assert.match(nativeViewCss, /background:\s*color-mix\(in srgb, currentColor 4%, transparent\);/);
    assert.match(nativeViewCss, /color:\s*inherit;/);
    assert.match(nativeViewCss, /#weg-native-entry-controls > #weg-native-group-manager:hover \{\s*background:\s*color-mix\(in srgb, currentColor 10%, transparent\);/);
    assert.match(nativeViewCss, /outline:\s*2px solid color-mix\(in srgb, currentColor 70%, transparent\);/);
    const track = ruleIn(nativeViewCss, '.weg-native-entry-track');
    const knob = ruleIn(nativeViewCss, '.weg-native-entry-track > span');
    const checkedTrack = ruleIn(nativeViewCss, '#weg-native-group-enabled[aria-checked="true"] .weg-native-entry-track');
    const checkedKnob = ruleIn(nativeViewCss, '#weg-native-group-enabled[aria-checked="true"] .weg-native-entry-track > span');
    assert.match(track, /border:\s*1px solid color-mix\(in srgb, currentColor 22%, transparent\);/);
    assert.match(track, /background:\s*color-mix\(in srgb, currentColor 12%, transparent\);/);
    assert.match(knob, /background:\s*color-mix\(in srgb, currentColor 48%, Canvas\);/);
    assert.match(checkedTrack, /border-color:\s*color-mix\(in srgb, currentColor 18%, transparent\);/);
    assert.match(checkedTrack, /background:\s*var\(--weg-if-accent, var\(--wbo-track-on, currentColor\)\);/);
    assert.match(checkedKnob, /background:\s*var\(--weg-accent-fg, var\(--wbo-accent-fg, Canvas\)\);/);
});

test('native-view header stays transparent and group headings follow currentColor instead of blur tint', () => {
    const header = ruleIn(nativeViewCss, '#world_popup_entries_list.weg-native-sorted-groups > #WIEntryHeaderTitlesPC');
    assert.match(header, /position:\s*relative(?:\s*!important)?;/);
    assert.match(header, /inset-block-start:\s*auto(?:\s*!important)?;/);
    assert.match(header, /background:\s*transparent !important;/);
    assert.match(header, /background-image:\s*none !important;/);
    assert.match(header, /border-bottom:\s*none/);
    const listSticky = ruleIn(nativeViewCss, '.weg-native-list-sticky');
    assert.match(listSticky, /inset-block-start:\s*0;/);
    assert.doesNotMatch(listSticky, /--weg-native-title-height/);
    const baseHeading = ruleIn(nativeViewCss, '#world_popup_entries_list.weg-native-sorted-groups > .weg-native-group-heading');
    const hoverHeading = ruleIn(nativeViewCss, '#world_popup_entries_list.weg-native-sorted-groups > .weg-native-group-heading:hover');
    const offHeading = ruleIn(nativeViewCss, '#world_popup_entries_list.weg-native-sorted-groups > .weg-native-group-heading[data-weg-group-state="off"]');
    const dbHeading = ruleIn(nativeViewCss, '#world_popup_entries_list.weg-native-sorted-groups > .weg-native-group-heading.weg-native-db-derived');
    const dbHoverHeading = ruleIn(nativeViewCss, '#world_popup_entries_list.weg-native-sorted-groups > .weg-native-group-heading.weg-native-db-derived:hover');
    assert.match(baseHeading, /background-color:\s*color-mix\(in srgb, currentColor 7%, transparent\) !important;/);
    assert.match(baseHeading, /color:\s*inherit;/);
    assert.match(hoverHeading, /background-color:\s*color-mix\(in srgb, currentColor 11%, transparent\) !important;/);
    assert.match(offHeading, /background-color:\s*color-mix\(in srgb, currentColor 4%, transparent\) !important;/);
    assert.match(offHeading, /color:\s*color-mix\(in srgb, currentColor 70%, transparent\);/);
    assert.match(dbHeading, /color-mix\(in srgb, currentColor 7%, transparent\)/);
    assert.match(dbHeading, /--weg-accent/);
    assert.match(dbHoverHeading, /color-mix\(in srgb, currentColor 11%, transparent\)/);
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
    assert.match(track, /background:\s*color-mix\(in srgb, currentColor 12%, transparent\);/);
    assert.match(track, /box-shadow:\s*none;/);
    assert.match(track, /padding:\s*2px;/);
    assert.match(track, /box-sizing:\s*border-box;/);
    assert.match(trackKnob, /background:\s*color-mix\(in srgb, currentColor 48%, Canvas\);/);
    assert.match(trackKnob, /box-shadow:\s*0 1px 2px color-mix\(in srgb, currentColor 16%, transparent\);/);
    assert.match(checkedTrack, /background-color:\s*var\(--weg-if-accent, var\(--wbo-track-on, currentColor\)\);/);
    assert.match(checkedTrack, /box-shadow:\s*inset 0 0 0 1px color-mix\(in srgb, currentColor 18%, transparent\);/);
    assert.match(checkedKnob, /background:\s*var\(--weg-accent-fg, var\(--wbo-accent-fg, Canvas\)\);/);
    assert.match(checkedKnob, /transform:\s*translateX\(11px\);/);
    for (const source of [track, trackKnob, checkedTrack, checkedKnob]) {
        assert.doesNotMatch(source, /--SmartThemeBodyColor|--SmartThemeQuoteColor/);
    }
});
