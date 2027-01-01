import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeSettings, DEFAULT_SETTINGS } from '../src/core/settings.js';
import {
    auditWboRedlines,
    findSwitchOuterGlowViolations,
} from '../scripts/audit-wbo-redlines.mjs';

const read = (rel) => fs.readFileSync(rel, 'utf8');

test('Part 1 (#1 & #2): zero deprecated switch aliases remain and redline guards catch rgba/color-mix glow & aliases', () => {
    const cssFiles = [
        'styles/10-base-window.css',
        'styles/20-manager-lists.css',
        'styles/50-entry-browser.css',
        'styles/60-responsive-media.css',
        'styles/82-entry-search-modal.css',
        'styles/83-token-inspector.css',
        'styles/90-stitch-dedup.css',
        'styles/91-workbench-contrast.css',
        'styles/95-ui-liquid.css',
        'styles/96-entry-groups-liquid.css',
        'src/entry-groups/style.css',
    ];
    const redlineRes = auditWboRedlines();
    assert.equal(redlineRes.errors.length, 0, `redline audit errors: ${redlineRes.errors.join('; ')}`);
    const auditSrc = read('scripts/audit-wbo-redlines.mjs');
    for (const file of cssFiles) {
        const css = read(file);
        assert.equal(findSwitchOuterGlowViolations(css).length, 0, `${file} has switch outer glow`);
        assert.doesNotMatch(css, /--wbo-(?:track-on|switch-on-bg|switch-off-bg|liquid-track-on|st-switch-on|switch-thumb)|--weg-track-on/, `${file} has deprecated switch alias`);
    }

    // Synthetic negative checks for redline guardrails
    const fakeRgbaGlow = `.wbo-switch input:checked + .wbo-switch-track { box-shadow: 0 0 10px rgba(80, 120, 255, 0.45); }`;
    assert.ok(findSwitchOuterGlowViolations(fakeRgbaGlow, 'synthetic.css').length > 0, 'blocks rgba switch outer glow');
    const fakeMixGlow = `.weg-switch input:checked + .weg-track { box-shadow: 0 0 8px color-mix(in srgb, var(--wbo-accent) 45%, transparent); }`;
    assert.ok(findSwitchOuterGlowViolations(fakeMixGlow, 'synthetic.css').length > 0, 'blocks color-mix switch outer glow');

    for (const alias of [
        '--wbo-track-on',
        '--wbo-switch-on-bg',
        '--wbo-switch-off-bg',
        '--wbo-liquid-track-on',
        '--wbo-st-switch-on',
        '--weg-track-on',
        '--wbo-switch-thumb',
    ]) {
        assert.ok(auditSrc.includes(alias.replace(/^--/, '')), `audit script guards deprecated alias ${alias}`);
    }
});

test('Part 1 (#3 & #4): z-index ladder activates --wbo-z-sticky and pin-btn hover is wrapped in fine-pointer media query', () => {
    const baseCss = read('styles/10-base-window.css');
    const respCss = read('styles/60-responsive-media.css');
    const stitchCss = read('styles/90-stitch-dedup.css');
    const esCss = read('styles/82-entry-search-modal.css');
    const tokCss = read('styles/83-token-inspector.css');

    assert.match(baseCss, /--wbo-z-sticky:/);
    assert.match(baseCss + stitchCss + esCss + tokCss, /var\(--wbo-z-sticky/);
    assert.match(baseCss, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{[\s\S]*?\.wbo-more-pin-btn:hover/);
    assert.match(respCss, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{[\s\S]*?\.wbo-s2-pin-btn:hover/);
});

test('Part 1 (#5 R21-14): .weg-more-btn prevents overflow and toggle-presets-view uses fa-ellipsis icon', () => {
    const wegCss = read('src/entry-groups/style.css');
    const presetsJs = read('src/entry-groups/toggle-presets-view.js');

    assert.match(wegCss, /\.weg-more-btn\s*\{[^}]*overflow:\s*hidden;[^}]*white-space:\s*nowrap;/s);
    assert.match(presetsJs, /fa-solid fa-ellipsis/);
    assert.doesNotMatch(presetsJs, />\s*···\s*<\/button>/);
});

test('Part 2 (#6 R21-2): dropdownPillShape defaults to square, persists pill/square, and drives --wbo-dd-pill-radius', () => {
    assert.equal(DEFAULT_SETTINGS.dropdownPillShape, 'square');
    assert.equal(normalizeSettings({}).dropdownPillShape, 'square');
    assert.equal(normalizeSettings({ dropdownPillShape: 'pill' }).dropdownPillShape, 'pill');
    assert.equal(normalizeSettings({ dropdownPillShape: 'invalid' }).dropdownPillShape, 'square');

    const settingsJs = read('src/panel-settings.js');
    const entriesJs = read('src/core/entries.js');
    const respCss = read('styles/60-responsive-media.css');

    assert.match(settingsJs, /胶囊外观/);
    assert.match(settingsJs, /data-pill-shape-row/);
    assert.match(settingsJs, /dropdownPillShape/);
    assert.match(entriesJs, /dropdownPillShape: cfg\.dropdownPillShape/);
    assert.match(read('index.js'), /dataset\.wboPillShape/);
    assert.match(settingsJs, /dataset\.wboPillShape/);
    assert.match(respCss, /:root\[data-wbo-pill-shape="pill"\]/);
    assert.match(respCss, /--wbo-dd-pill-radius:\s*999px/);
});

test('Part 2 (#7 R21-3 & #8 R21-5): topbar hairline divider, emphasis pill exclusion, and equal-width modal footers', () => {
    const baseCss = read('styles/10-base-window.css');
    const liquidCss = read('styles/95-ui-liquid.css');
    const listsCss = read('styles/20-manager-lists.css');

    // R21-3
    assert.match(baseCss, /\.wbo-topbar-char-slot:not\(:empty\)\s*\+\s*\.wbo-wi-quick-actions::before\s*\{[^}]*width:\s*1px;[^}]*height:\s*14px;[^}]*background:\s*currentColor;[^}]*opacity:\s*0\.2;/s);
    assert.match(baseCss, /\.wbo-topbar-char-slot\[hidden\]\s*\+\s*\.wbo-wi-quick-actions::before\s*\{[^}]*display:\s*none;/s);

    // R21-5
    assert.match(liquidCss, /button\.wbo-pill:not\(\.is-active\):not\(\.is-emphasis\)/);
    assert.match(listsCss, /\.wbo-modal-footer\.wbo-pinned-footer\.wbo-ai-footer-single/);
});

test('Part 2 (#9 R21-11 & #10 R21-12): portal menu ownership guard and restored mobile drag handles', () => {
    const mgrListJs = read('src/panel-manager-list.js');
    const toolsJs = read('src/manager-header-tools.js');
    const listsCss = read('styles/20-manager-lists.css');

    // R21-11
    assert.match(mgrListJs, /#wbo-mgr-tools-menu|\.wbo-mgr-tools-menu\.is-floating-portal/);
    assert.match(toolsJs, /suppressNextClick|click.*capture|pointerdown/i);

    // R21-12
    assert.match(listsCss, /\.wbo-acc-drag-handle,\s*[\r\n]+\s*\.weg-entry-drag,\s*[\r\n]+\s*\[data-acc-drag-handle\]\s*\{[^}]*touch-action:\s*none;/s);
    assert.doesNotMatch(listsCss, /\[data-acc-drag-handle\]\s*\{[^}]*display:\s*none\s*!important;/s);
});

test('Part 2 (#11 R21-13, #12 R21-25, #13 R21-26): details marker strip, unlocked footer order, 13px parity, and mobile 16px/440px', () => {
    const baseCss = read('styles/10-base-window.css');
    const wegCss = read('src/entry-groups/style.css');
    const listsCss = read('styles/20-manager-lists.css');
    const respCss = read('styles/60-responsive-media.css');
    const bindingJs = read('src/panel-binding.js');
    const importJs = read('src/panel-import-rules.js');

    // R21-13 details marker removal
    assert.match(baseCss, /summary::-webkit-details-marker\s*\{\s*display:\s*none;/);
    assert.match(wegCss, /summary::-webkit-details-marker\s*\{\s*display:\s*none;/);
    assert.match(listsCss, /\.wbo-bind-option-card\s*>\s*input\[type="radio"\]/);

    // R21-13 unlocked modal footer order: cancel before primary
    const bindCancelIdx = bindingJs.indexOf('data-wbo-bind-cancel');
    const bindSaveIdx = bindingJs.indexOf('data-wbo-bind-save');
    if (bindCancelIdx !== -1 && bindSaveIdx !== -1) {
        assert.ok(bindCancelIdx < bindSaveIdx, 'binding modal cancel precedes save');
    }
    const impCancelIdx = importJs.indexOf('wbo-import-cancel');
    const impApplyIdx = importJs.indexOf('wbo-import-apply');
    if (impCancelIdx !== -1 && impApplyIdx !== -1) {
        assert.ok(impCancelIdx < impApplyIdx, 'import-rules modal cancel precedes apply');
    }

    // R21-25 font-size parity
    assert.match(respCss, /\.wbo-dd-dir-row\s+\.wbo-dd-dir-name,[\s\S]*?\.wbo-s2-title,[\s\S]*?\.wbo-mp-row-title\s*\{[^}]*font-size:\s*13px;[^}]*line-height:\s*1\.35;/);

    // R21-26 mobile 16px floor & 440px toolbar tightening + box-sizing
    assert.match(respCss, /@media\s*\(max-width:\s*720px\)\s*and\s*\(pointer:\s*coarse\)/);
    assert.match(respCss, /font-size:\s*max\(16px,\s*1em\)/);
    assert.match(respCss, /R21-26 #6: Tighten WBO-injected native toolbar controls at <= 440px/);
    assert.match(baseCss, /#WIMultiSelector\s+\.select2-selection--multiple[^}]*box-sizing:\s*border-box;/s);
});
