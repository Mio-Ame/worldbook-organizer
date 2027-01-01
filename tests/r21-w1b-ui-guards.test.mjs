import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createOutsideClickGuard,
    registerUndoBannerHandler,
    showUndoToast,
} from '../src/interaction-primitives.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createMockDoc() {
    const listeners = new Map();
    const doc = {
        addEventListener(type, fn, capture) {
            const key = `${type}:${Boolean(capture)}`;
            if (!listeners.has(key)) listeners.set(key, new Set());
            listeners.get(key).add(fn);
        },
        removeEventListener(type, fn, capture) {
            const key = `${type}:${Boolean(capture)}`;
            listeners.get(key)?.delete(fn);
        },
        dispatch(type, ev = {}, capture = true) {
            const key = `${type}:${Boolean(capture)}`;
            const event = {
                type,
                defaultPrevented: false,
                stopped: false,
                stoppedImmediate: false,
                preventDefault() { this.defaultPrevented = true; },
                stopPropagation() { this.stopped = true; },
                stopImmediatePropagation() { this.stoppedImmediate = true; },
                ...ev,
            };
            for (const fn of [...(listeners.get(key) || [])]) {
                fn(event);
            }
            return event;
        },
        listenerCount(type, capture = true) {
            return listeners.get(`${type}:${Boolean(capture)}`)?.size || 0;
        },
    };
    return doc;
}

test('R21-11: createOutsideClickGuard swallows only same-gesture trailing click and releases on new pointerdown / clear', () => {
    const doc = createMockDoc();
    const guard = createOutsideClickGuard({ doc, timeoutMs: 300 });

    const down1 = { pointerId: 1, pointerType: 'touch' };
    guard.arm(down1);
    assert.equal(guard.isArmed(), true);

    // Same gesture trailing click is swallowed and disarms guard
    const click1 = doc.dispatch('click', {});
    assert.equal(click1.defaultPrevented, true);
    assert.equal(click1.stopped, true);
    assert.equal(guard.isArmed(), false);
    assert.equal(doc.listenerCount('click', true), 0);

    // Subsequent click is NOT swallowed
    const click2 = doc.dispatch('click', {});
    assert.equal(click2.defaultPrevented, false);

    // Re-arm and immediately start a new pointerdown -> guard releases before next click
    const down2 = { pointerId: 2, pointerType: 'touch' };
    guard.arm(down2);
    assert.equal(guard.isArmed(), true);
    doc.dispatch('pointerdown', { pointerId: 3, pointerType: 'touch' });
    assert.equal(guard.isArmed(), false);
    const click3 = doc.dispatch('click', {});
    assert.equal(click3.defaultPrevented, false);

    // Explicit clear() disarms immediately
    guard.arm({ pointerId: 4, pointerType: 'pen' });
    assert.equal(guard.isArmed(), true);
    guard.clear();
    assert.equal(guard.isArmed(), false);
    assert.equal(doc.listenerCount('pointerdown', true), 0);
});

test('R21-11: manager-header-tools captures wasPortalled before close() and panel-manager-list uses shared guard', () => {
    const mht = read('src/manager-header-tools.js');
    assert.match(mht, /import\s*\{\s*createOutsideClickGuard\s*\}\s*from\s*'\.\/interaction-primitives\.js'/);
    assert.match(mht, /const\s+wasPortalled\s*=\s*portalled;\s*close\(\);/);
    assert.match(mht, /if\s*\([^)]*wasPortalled\)\s*\{\s*outsideClickGuard\.arm\(event\);/);
    assert.match(mht, /outsideClickGuard\.clear\(\)/);

    const pml = read('src/panel-manager-list.js');
    assert.match(pml, /createOutsideClickGuard/);
    assert.doesNotMatch(pml, /const\s+swallowTrailingClick\s*=/);
    assert.match(pml, /outsideClickGuard\.arm\(event\)/);
    assert.match(pml, /close\.dispose\s*=\s*\(\)\s*=>\s*\{[\s\S]*?outsideClickGuard\.clear\(\)/);
});

test('R21-14: panel-entries.js replaces literal ··· with fa-ellipsis and removes .weg-entry-drag DOM', () => {
    const entries = read('src/entry-groups/panel-entries.js');
    assert.doesNotMatch(entries, />···<\/button>/);
    const ellipsisMatches = entries.match(/fa-solid fa-ellipsis/g) || [];
    assert.ok(ellipsisMatches.length >= 2, `Expected >=2 fa-ellipsis icons, got ${ellipsisMatches.length}`);
    assert.doesNotMatch(entries, /weg-entry-drag/);
    assert.doesNotMatch(entries, /data-weg-entry-drag/);
});

test('R21-21: entry-groups/panel-dialogs.js wires openFloatingMenu into anchored-popover.js and isolates hover styles', () => {
    const dialogs = read('src/entry-groups/panel-dialogs.js');
    assert.match(dialogs, /import\s*\{\s*openAnchoredPopover\s*\}\s*from\s*'\.\.\/anchored-popover\.js'/);
    assert.match(dialogs, /openAnchoredPopover\(\{/);
    assert.match(dialogs, /itemSelector:\s*'\.weg-floating-menu-item'/);
    assert.match(dialogs, /onItemClick\(/);

    const egCss = read('src/entry-groups/style.css');
    assert.match(egCss, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{[\s\S]*?\.weg-floating-menu-item:hover:not\(:disabled\)/);
    const egLiquid = read('styles/96-entry-groups-liquid.css');
    assert.match(egLiquid, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{[\s\S]*?\.weg-floating-menu-item:hover:not\(:disabled\)/);
});

test('R21-13: all 4 modal footers place cancel/back left of primary and <details><summary> removes native markers', () => {
    const egDialogs = read('src/entry-groups/panel-dialogs.js');
    assert.match(egDialogs, /data-weg-scheme-back>取消<\/button>\s*<button[^>]*id="weg-scheme-save"/);
    assert.match(egDialogs, /data-weg-sub-close="1">取消<\/button>\s*<button[^>]*id="weg-group-save-btn"/);
    assert.match(egDialogs, /id="weg-detect-back"[\s\S]*?data-weg-sub-close="1">取消<\/button>'[\s\S]*?id="weg-detect-apply-btn"/);

    const mgrDialogs = read('src/panel-manager-dialogs.js');
    assert.match(mgrDialogs, /id="wbo-cancel-btn">取消<\/button>\s*<button[^>]*id="wbo-save-alias-btn">保存<\/button>/);

    const listCss = read('styles/20-manager-lists.css');
    assert.match(listCss, /\.wbo-bind-char-details\s+summary\s*\{[^}]*list-style:\s*none;/);
    assert.match(listCss, /\.wbo-bind-char-details\s+summary::-webkit-details-marker/);
});

test('R21-7: compare/diff back button has visible border/background and Liquid Glass styling', () => {
    const stitchCss = read('styles/90-stitch-dedup.css');
    const backRule = stitchCss.match(/\.wbo-diffview-back-btn\s*\{[^}]*\}/)?.[0] || '';
    assert.match(backRule, /border:\s*1px solid var\(--wbo-st-border\)/);
    assert.match(backRule, /background:\s*var\(--wbo-st-canvas\)/);

    const liquidCss = read('styles/95-ui-liquid.css');
    const liquidMatches = liquidCss.match(/button\.wbo-diffview-back-btn/g) || [];
    assert.ok(liquidMatches.length >= 2, 'Expected button.wbo-diffview-back-btn in Liquid base & hover rules');
});

test('R21-3: topbar char-slot divider uses explicit .has-visible-char-btn class instead of :not(:empty)', () => {
    const baseCss = read('styles/10-base-window.css');
    assert.doesNotMatch(baseCss, /\.wbo-topbar-char-slot:not\(:empty\)\s*\+\s*\.wbo-wi-quick-actions/);
    assert.match(baseCss, /\.wbo-topbar-char-slot\.has-visible-char-btn\s*\+\s*\.wbo-wi-quick-actions\s*\{/);
    assert.match(baseCss, /\.wbo-topbar-char-slot\.has-visible-char-btn\s*\+\s*\.wbo-wi-quick-actions::before\s*\{/);

    const quickView = read('src/panel-quick-view.js');
    assert.match(quickView, /function\s+syncTopbarCharSlotVisibility/);
    assert.match(quickView, /classList\.toggle\('has-visible-char-btn'/);
});

test('R21-23: checkboxes unify on --wbo-check-on / --wbo-accent with disabled/indeterminate coverage', () => {
    const baseCss = read('styles/10-base-window.css');
    assert.doesNotMatch(baseCss, /--wbo-check-on:\s*#5E6470/);
    assert.match(baseCss, /--wbo-check-on:\s*var\(--wbo-accent\)/);

    const liquidCss = read('styles/95-ui-liquid.css');
    assert.doesNotMatch(liquidCss, /wbo-batch-check[\s\S]{0,220}background:\s*#cf6e93/);

    const egLiquid = read('styles/96-entry-groups-liquid.css');
    assert.doesNotMatch(egLiquid, /input\[type="checkbox"\]:not\(\.wbo-switch-input\):not\(\[hidden\]\):is\(:checked,\s*:indeterminate\)\s*\{\s*background:\s*#cf6e93/);
    assert.match(egLiquid, /background:\s*var\(--wbo-check-on,\s*var\(--wbo-liquid-accent,\s*var\(--wbo-accent\)\)\)/);

    const egCss = read('src/entry-groups/style.css');
    assert.match(egCss, /:is\(:checked,\s*:indeterminate\)\s*\{[^}]*var\(--wbo-check-on,/);
    assert.match(egCss, /:indeterminate::after\s*\{/);
});

test('R21-31/36: showUndoToast delegates to single showUndoBanner, stale dismiss is safe, and move-group undo is versioned', () => {
    const calls = [];
    registerUndoBannerHandler((opts) => {
        calls.push(opts);
        return () => { calls.push('dismissed'); };
    });
    const dismiss = showUndoToast({ message: '测试撤销', durationMs: 4000, onUndo: () => {} });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].message, '测试撤销');
    dismiss();
    assert.equal(calls[1], 'dismissed');
    registerUndoBannerHandler(null);

    const pw = read('src/panel-window.js');
    assert.match(pw, /registerUndoBannerHandler\(/);
    assert.match(pw, /function\s+dismissUndoBanner\(targetBanner\s*=\s*null,\s*replacing\s*=\s*false\)/);
    assert.match(pw, /if\s*\(targetBanner\s*&&\s*_activeUndoBanner\s*!==\s*targetBanner\)/);
    assert.match(pw, /function\s+normalizeCloseProtection\(config\)/);

    const mgrDialogs = read('src/panel-manager-dialogs.js');
    assert.match(mgrDialogs, /function\s+finalizeMoveUndoRecord\(/);
    assert.match(mgrDialogs, /const\s+matchesAfter\s*=/);
    assert.match(mgrDialogs, /removedCreatedGroup\s*=\s*true/);
});
