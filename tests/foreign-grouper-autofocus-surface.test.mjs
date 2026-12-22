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
