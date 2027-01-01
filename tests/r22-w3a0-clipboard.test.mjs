import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { copyTextToClipboard } from '../src/host.js';
import { copyTextToClipboard as groupingClipboard } from '../src/entry-groups/host.js';

function installGlobals(t, nav, doc) {
    for (const [key, val] of [['navigator', nav], ['document', doc]]) {
        const old = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { configurable: true, value: val });
        t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
    }
}

function fixture(t, { navigator = {}, result = true, modal = false, refuseFocus = false, refuseSelection = false, throwCopy = false, throwSelect = false, missingCommand = false } = {}) {
    const calls = [], mounted = [];
    const node = (parentElement, scrollLeft = 0, scrollTop = 0) => ({ parentElement, scrollLeft, scrollTop, isConnected: true });
    const html = node(null, 3, 101);
    const body = node(html, 0, 7);
    const dialog = node(body, 12, 40);
    const parent = modal ? dialog : body;
    const active = node(parent, 8, 30);
    Object.assign(active, {
        selectionStart: 2, selectionEnd: 7, selectionDirection: 'backward',
        closest: selector => selector === 'dialog:modal' && modal ? dialog : null,
        focus: opts => { assert.deepEqual(opts, { preventScroll: true }); doc.activeElement = active; calls.push('restoreFocus'); },
        setSelectionRange(start, end, direction) {
            Object.assign(this, { selectionStart: start, selectionEnd: end, selectionDirection: direction });
            calls.push('restoreInput');
        },
    });
    const anchor = node(active), focus = node(active);
    const originalRange = { cloneRange: () => ({ marker: 'range' }) };
    const selection = {
        rangeCount: 1, anchorNode: anchor, anchorOffset: 9, focusNode: focus, focusOffset: 2,
        getRangeAt: () => originalRange,
        removeAllRanges: () => calls.push('clearRanges'),
        setBaseAndExtent(...args) { assert.deepEqual(args, [anchor, 9, focus, 2]); calls.push('restoreRange'); },
        addRange: () => assert.fail('backward selection should use setBaseAndExtent'),
    };
    const view = { scrollX: 4, scrollY: 88, scrollTo(x, y) { this.scrollX = x; this.scrollY = y; calls.push('restoreViewport'); } };
    let temp;
    for (const target of [body, dialog]) target.appendChild = field => {
        assert.equal(field, temp);
        assert.equal(field.readOnly, true);
        assert.equal(field.tabIndex, -1);
        assert.match(field.style.cssText, /position:fixed;left:-9999px/);
        mounted.push({ parent: target, field });
        field.isConnected = true;
    };
    const doc = {
        activeElement: active, defaultView: view, scrollingElement: html, body,
        getSelection: () => selection,
        querySelectorAll: selector => selector === 'dialog:modal' && modal ? [dialog] : [],
        createElement(tag) {
            assert.equal(tag, 'textarea');
            calls.push('create');
            temp = {
                style: {}, isConnected: false, value: '', selectionStart: 1, selectionEnd: 1,
                focus(opts) {
                    assert.deepEqual(opts, { preventScroll: true });
                    active.scrollTop = 0; parent.scrollTop = 0; html.scrollTop = 0; view.scrollX = view.scrollY = 0;
                    if (!refuseFocus) doc.activeElement = this;
                    calls.push('focus');
                },
                select() { if (throwSelect) throw Error('selection blocked'); calls.push('select'); },
                setSelectionRange(start, end) {
                    if (!refuseSelection) { this.selectionStart = start; this.selectionEnd = end; }
                },
                remove() {
                    this.isConnected = false;
                    const index = mounted.findIndex(item => item.field === this);
                    if (index >= 0) mounted.splice(index, 1);
                    if (doc.activeElement === this) doc.activeElement = body;
                    calls.push('remove');
                },
            };
            return temp;
        },
        execCommand(command) {
            assert.equal(command, 'copy');
            assert.equal(doc.activeElement, temp);
            assert.equal(temp.selectionStart, 0);
            assert.equal(temp.selectionEnd, temp.value.length);
            assert.equal(mounted[0].parent, parent);
            calls.push('copy');
            if (throwCopy) throw Error('denied');
            return result;
        },
    };
    if (missingCommand) delete doc.execCommand;
    installGlobals(t, navigator, doc);
    return { calls, mounted, active, doc, parent, view, html, get field() { return temp; } };
}

function assertRestored(f) {
    assert.equal(f.mounted.length, 0, 'temporary node removed');
    assert.equal(f.field.isConnected, false);
    assert.equal(f.doc.activeElement, f.active);
    assert.deepEqual([f.active.selectionStart, f.active.selectionEnd, f.active.selectionDirection], [2, 7, 'backward']);
    assert.equal(f.active.scrollTop, 30);
    assert.equal(f.parent.scrollTop, f.parent === f.doc.body ? 7 : 40);
    assert.equal(f.html.scrollTop, 101);
    assert.deepEqual([f.view.scrollX, f.view.scrollY], [4, 88]);
    assert.ok(f.calls.includes('remove'));
    assert.ok(f.calls.includes('restoreRange'));
}

test('modern copy succeeds without DOM, retains navigator receiver and preserves exact input', async t => {
    const calls = [];
    const clipboard = { async writeText(value) { assert.equal(this, clipboard); calls.push(value); } };
    installGlobals(t, { clipboard }, { get body() { assert.fail('modern path must not touch DOM'); } });
    assert.equal(await copyTextToClipboard('雨点\n🧪'), true);
    assert.deepEqual(calls, ['雨点\n🧪']);
    assert.equal(groupingClipboard, copyTextToClipboard, 'entry-group consumers use the same exported gateway');
});

test('absent modern API falls back synchronously in modal; actual true return restores selection, focus and scroll', async t => {
    const f = fixture(t, { modal: true });
    const text = '雨点\n🧪\nsecond line';
    const promise = copyTextToClipboard(text);
    assert.ok(f.calls.includes('copy'), 'fallback starts within the initiating gesture, before awaiting');
    assert.equal(await promise, true);
    assert.equal(f.field.value, text);
    assertRestored(f);
});

test('modern rejection tries fallback once and restores state after success', async t => {
    let attempts = 0;
    const f = fixture(t, { navigator: { clipboard: { async writeText() { attempts++; throw Error('permission denied'); } } } });
    assert.equal(await copyTextToClipboard('second route'), true);
    assert.equal(attempts, 1);
    assert.equal(f.calls.filter(k => k === 'copy').length, 1);
    assertRestored(f);
});

for (const opts of [{ result: false }, { result: null }, { result: "true" }, { throwCopy: true }, { missingCommand: true }, { refuseFocus: true }, { refuseSelection: true }, { throwSelect: true }]) {
    test('fallback failure is honest and cleans all temporary state: ' + JSON.stringify(opts), async t => {
        const f = fixture(t, { ...opts, modal: true });
        assert.equal(await copyTextToClipboard('do not report success'), false);
        if (opts.refuseFocus || opts.refuseSelection || opts.throwSelect) assert.ok(!f.calls.includes('copy'), 'must never copy unrelated selection');
        assertRestored(f);
    });
}

test('empty text may use the modern API but must not use a legacy empty selection', async t => {
    const f = fixture(t);
    assert.equal(await copyTextToClipboard(''), false);
    assert.deepEqual(f.calls, []);
    const written = [];
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async text => written.push(text) } } });
    assert.equal(await copyTextToClipboard(''), true);
    assert.deepEqual(written, ['']);
});

test('absent DOM and rejected modern API return false, not an exception', async t => {
    installGlobals(t, { clipboard: { async writeText() { throw Error('no permission'); } } }, undefined);
    assert.equal(await copyTextToClipboard('manual'), false);
});

function jsFiles(dir) {
    const out = [];
    for (const file of readdirSync(dir, { withFileTypes: true })) {
        if (file.isDirectory()) out.push(...jsFiles(new URL(file.name + '/', dir)));
        else if (file.name.endsWith('.js')) out.push(new URL(file.name, dir));
    }
    return out;
}

test('all prior direct clipboard writers use one shared gateway; stitch copy result explicitly branches', () => {
    const root = new URL('../', import.meta.url);
    const files = [new URL('index.js', root), ...jsFiles(new URL('src/', root))];
    const direct = files.filter(file => /\b(?:clipboard\s*\??\s*\.\s*writeText|execCommand)\b/.test(readFileSync(file, 'utf8')));
    assert.deepEqual(direct.map(file => file.pathname.slice(root.pathname.length)), ['src/host.js']);
    const consumers = ['fullscreen-text-editor.js','panel-stitch-ai.js','batch-worldbook-io.js','entry-accordion.js','entry-groups/host.js',
        'panel-db-cleanup.js','panel-favorite-library.js','panel-organize.js','panel-settings.js'];
    for (const name of consumers) assert.match(readFileSync(new URL('src/' + name, root), 'utf8'), /\bcopyTextToClipboard\b/, name);
    const stitch = readFileSync(new URL('src/panel-stitch-ai.js', root), 'utf8');
    assert.match(stitch, /if \(await copyTextToClipboard\(full\)\) \{[\s\S]*?state\.statusMsg = '已复制提示词[^']*';[\s\S]*?\} else \{\s*state\.manualJsonText = full;\s*state\.statusMsg = '剪贴板不可用[^']*';/);
});
