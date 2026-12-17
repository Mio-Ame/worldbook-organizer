import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../src/entry-groups/style.css', import.meta.url), 'utf8');
const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rule = (selector) => css.match(new RegExp(`${escapeRe(selector)}\\s*\\{([\\s\\S]*?)\\n\\}`))?.[1] || '';

test('native grouping toolbar and switch derive their contrast from currentColor', () => {
    const manager = rule('#weg-native-group-manager');
    assert.match(manager, /border:\s*1px solid color-mix\(in srgb, currentColor 24%, transparent\);/);
    assert.match(manager, /background-color:\s*color-mix\(in srgb, currentColor 8%, transparent\);/);
    const managerHover = rule('#weg-native-group-manager:hover');
    assert.match(managerHover, /background-color:\s*color-mix\(in srgb, currentColor 16%, transparent\);/);
    const managerFocus = rule('#weg-native-group-manager:focus-visible');
    assert.match(managerFocus, /outline:\s*2px solid color-mix\(in srgb, currentColor 70%, transparent\);/);
    const buttonFocus = rule('#weg-native-entry-controls > .menu_button:focus-visible');
    assert.match(buttonFocus, /outline:\s*2px solid color-mix\(in srgb, currentColor 70%, transparent\);/);
    const checkedLabel = rule('.weg-native-entry-switch[aria-checked="true"] > .weg-native-visibility-label');
    assert.match(checkedLabel, /color:\s*inherit;/);
    for (const source of [manager, managerHover, managerFocus, buttonFocus, checkedLabel]) {
        assert.doesNotMatch(source, /--SmartThemeBodyColor|--SmartThemeQuoteColor/);
    }
});

test('native grouping switch keeps readable closed and open states without theme palette variables', () => {
    const track = rule('.weg-native-entry-track');
    const trackKnob = rule('.weg-native-entry-track > span');
    const checkedTrack = rule('.weg-native-entry-switch[aria-checked="true"] > .weg-native-entry-track');
    const checkedKnob = rule('.weg-native-entry-switch[aria-checked="true"] > .weg-native-entry-track > span');
    assert.match(track, /background-color:\s*color-mix\(in srgb, currentColor 20%, transparent\);/);
    assert.match(track, /box-shadow:\s*inset 0 0 0 1px color-mix\(in srgb, currentColor 42%, transparent\);/);
    assert.match(trackKnob, /background:\s*color-mix\(in srgb, currentColor 82%, transparent\);/);
    assert.match(trackKnob, /box-shadow:\s*0 1px 2px rgba\(0, 0, 0, 0\.35\);/);
    assert.match(checkedTrack, /background-color:\s*#2f857a;/);
    assert.match(checkedTrack, /box-shadow:\s*inset 0 0 0 1px color-mix\(in srgb, #000 18%, transparent\);/);
    assert.match(checkedKnob, /background:\s*#ffffff;/);
    assert.match(checkedKnob, /transform:\s*translateX\(11px\);/);
    for (const source of [track, trackKnob, checkedTrack, checkedKnob]) {
        assert.doesNotMatch(source, /--SmartThemeBodyColor|--SmartThemeQuoteColor/);
    }
});
