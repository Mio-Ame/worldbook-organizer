import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createFakeEventTarget() {
    const listeners = new Map();
    return {
        listeners,
        addEventListener(type, fn, opts) {
            const signal = typeof opts === 'object' ? opts?.signal : null;
            if (signal?.aborted) return;
            if (!listeners.has(type)) listeners.set(type, new Set());
            const entry = { fn };
            listeners.get(type).add(entry);
            if (signal) {
                signal.addEventListener('abort', () => listeners.get(type)?.delete(entry), { once: true });
            }
        },
        removeEventListener(type, fn) {
            const set = listeners.get(type);
            if (!set) return;
            for (const entry of set) {
                if (entry.fn === fn) set.delete(entry);
            }
        },
        dispatch(type, event = {}) {
            const set = listeners.get(type);
            if (!set) return;
            for (const entry of [...set]) entry.fn(event);
        },
    };
}

function makeFakeSearch(doc, { value = '' } = {}) {
    const target = createFakeEventTarget();
    let blurCalls = 0;
    const search = {
        value,
        dataset: {},
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        dispatch: target.dispatch.bind(target),
        blur() {
            blurCalls += 1;
            if (doc.activeElement === search) doc.activeElement = null;
        },
        get blurCalls() { return blurCalls; },
    };
    return search;
}

test('bindForeignSearchAutoFocusGuard blocks auto-focus, allows deliberate/Tab focus, and cleans up via AbortSignal', async () => {
    const prevDocument = globalThis.document;
    const docTarget = createFakeEventTarget();
    const doc = {
        activeElement: null,
        addEventListener: docTarget.addEventListener.bind(docTarget),
        removeEventListener: docTarget.removeEventListener.bind(docTarget),
        dispatch: docTarget.dispatch.bind(docTarget),
    };
    globalThis.document = doc;
    try {
        const { bindForeignSearchAutoFocusGuard } = await import('../src/native-filter/foreign-grouper.js');
        const search = makeFakeSearch(doc);
        const controller = new AbortController();
        let inputCalls = 0;
        bindForeignSearchAutoFocusGuard(search, controller.signal, { onInput: () => { inputCalls += 1; } });
        assert.equal(search.dataset.wboExplicitSearch, '1');

        // 1. Programmatic focus without user gesture is blurred immediately
        doc.activeElement = search;
        search.dispatch('focus');
        assert.equal(search.blurCalls, 1);

        // 2. Deliberate pointerdown -> focus is allowed; blur resets deliberate flag
        search.dispatch('pointerdown');
        doc.activeElement = search;
        search.dispatch('focus');
        assert.equal(search.blurCalls, 1);
        search.dispatch('blur');

        // 3. Subsequent programmatic focus is blocked again
        doc.activeElement = search;
        search.dispatch('focus');
        assert.equal(search.blurCalls, 2);

        // 4. Touchstart -> focus is allowed
        search.dispatch('touchstart');
        doc.activeElement = search;
        search.dispatch('focus');
        assert.equal(search.blurCalls, 2);
        search.dispatch('blur');

        // 5. Keyboard Tab -> focus is allowed during that turn, then resets
        doc.dispatch('keydown', { key: 'Tab' });
        doc.activeElement = search;
        search.dispatch('focus');
        assert.equal(search.blurCalls, 2);
        await Promise.resolve();
        search.dispatch('blur');
        doc.activeElement = search;
        search.dispatch('focus');
        assert.equal(search.blurCalls, 3);

        // 6. Input listener still fires
        search.dispatch('input');
        assert.equal(inputCalls, 1);

        // 7. Abort removes all listeners cleanly
        controller.abort();
        search.dispatch('focus');
        search.dispatch('input');
        assert.equal(search.blurCalls, 3);
        assert.equal(inputCalls, 1);

        // 8. Mounting while vendor already synchronously focused an empty search blurs immediately
        const preFocused = makeFakeSearch(doc, { value: '' });
        doc.activeElement = preFocused;
        const c2 = new AbortController();
        bindForeignSearchAutoFocusGuard(preFocused, c2.signal);
        assert.equal(preFocused.blurCalls, 1);
        c2.abort();
    } finally {
        globalThis.document = prevDocument;
    }
});

test('foreign-grouper wires autofocus guard cleanup and 30-dropdown-select2 clears foreign option fill', () => {
    const js = read('src/native-filter/foreign-grouper.js');
    assert.match(js, /export function bindForeignSearchAutoFocusGuard\(/);
    assert.match(js, /search\.addEventListener\('pointerdown', activateSearch/);
    assert.match(js, /search\.addEventListener\('touchstart', activateSearch/);
    assert.match(js, /search\.addEventListener\('focus',/);
    assert.match(js, /search\.addEventListener\('blur',/);
    assert.match(js, /search\.blur\?\.\(\);/);
    assert.match(js, /detachForeignSearch\(state\);/);

    const css = read('styles/30-dropdown-select2.css');
    const clearRowFill = css.match(/\[data-wbo-foreign-surface="host"\] \.wbo-foreign-option \{([^}]*)\}/);
    assert.ok(clearRowFill, 'expected dedicated [data-wbo-foreign-surface="host"] .wbo-foreign-option reset rule');
    assert.match(clearRowFill[1], /background-color:\s*transparent !important;/);
    assert.match(clearRowFill[1], /background-image:\s*none !important;/);
    assert.doesNotMatch(clearRowFill[1], /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);

    assert.match(
        css,
        /\[data-wbo-foreign-surface="host"\] \.wbo-foreign-option:hover \{\s*background-color:\s*color-mix\(in srgb, var\(--wbo-dropdown-shell-ink, currentColor\) 10%, transparent\) !important;/,
    );
});

test('30-dropdown-select2 softens outer borders and shadows without hardcoded colors', () => {
    const css = read('styles/30-dropdown-select2.css');
    const select2Shell = css.match(/\.select2-dropdown\[data-wbo-instance-role\] \{([^}]*)\}/);
    const foreignShell = css.match(/\[data-wbo-foreign-surface="host"\] \{([^}]*)\}/);
    assert.ok(select2Shell, 'expected .select2-dropdown[data-wbo-instance-role] rule');
    assert.ok(foreignShell, 'expected [data-wbo-foreign-surface="host"] rule');

    for (const block of [select2Shell[1], foreignShell[1]]) {
        assert.match(block, /border-color:\s*color-mix\(in srgb, var\(--wbo-dropdown-shell-ink, var\(--wbo-dropdown-ink, currentColor\)\) 12%, transparent\) !important;/);
        assert.match(block, /box-shadow:\s*var\(--wbo-dropdown-shadow, 0 6px 18px color-mix\(in srgb, var\(--wbo-dropdown-shell-ink, var\(--wbo-dropdown-ink, currentColor\)\) 10%, transparent\)\) !important;/);
        assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    }

    const darkShadow = css.match(/--wbo-dropdown-shadow:\s*([^;]+);/);
    assert.ok(darkShadow, 'expected dark-mode --wbo-dropdown-shadow override');
    assert.doesNotMatch(darkShadow[1], /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);

    assert.doesNotMatch(css, /0 10px 28px rgba\(0, 0, 0, 0\.4\)/);
    assert.doesNotMatch(css, /0 8px 24px rgba\(0, 0, 0, 0\.35\)/);
});

test('30-dropdown-select2 unifies row rhythm, subtitle legibility, and group header weight', () => {
    const css = read('styles/30-dropdown-select2.css');
    assert.doesNotMatch(css, /\.select2-results__option:not\(\.select2-results__option--group\):has\(\.wbo-s2-sub\)/);
    assert.doesNotMatch(css, /\.wbo-s2-main:has\(> \.wbo-s2-sub\) > \.wbo-s2-title\s*\{\s*line-height:\s*1\.25/);
    assert.doesNotMatch(css, /\.wbo-s2-main:has\(> \.wbo-s2-sub\) > \.wbo-s2-sub\s*\{\s*line-height:\s*1\.15/);

    const unifiedRow = css.match(/\/\* Unify vertical padding[\s\S]*?\.select2-dropdown\[data-wbo-instance-role\] \.select2-results__option:not\(\.select2-results__option--group\) \{([^}]*)\}/);
    assert.ok(unifiedRow, 'expected unified Select2 option geometry rule');
    assert.match(unifiedRow[1], /min-height:\s*32px !important;/);
    assert.match(unifiedRow[1], /padding-block:\s*5px !important;/);
    assert.match(unifiedRow[1], /line-height:\s*1\.35 !important;/);
    assert.match(unifiedRow[1], /align-items:\s*center;/);
    assert.doesNotMatch(unifiedRow[1], /display:\s*flex\s*!important/);

    const subRule = css.match(/^\.wbo-s2-sub \{([^}]*)\}/m);
    assert.ok(subRule, 'expected .wbo-s2-sub rule');
    assert.match(subRule[1], /font-size:\s*0\.84em;/);
    assert.match(subRule[1], /opacity:\s*0\.68;/);

    const headRule = css.match(/\.select2-results__group\.wbo-dd-group-head:is\(\.wbo-global-group-head, \.wbo-global-group-heading\),\s*\.wbo-foreign-group-head \{([^}]*)\}/);
    assert.ok(headRule, 'expected group heading rule');
    assert.match(headRule[1], /font-weight:\s*600 !important;/);
    assert.match(headRule[1], /line-height:\s*1\.35 !important;/);
});
