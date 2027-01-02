// Standalone, like dropdown-interactions.browser.mjs. Add to NODE_PATH:
// jquery@3.7.1 select2@4.0.13 select2-rc@npm:select2@4.1.0-rc.0 select2-old@npm:select2@4.0.3
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const counts = [0, 1, 5, 23, 100];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });

async function fixture(pkg, books, wbo) {
    const page = await browser.newPage({ viewport: { width: 440, height: 860 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html', body:
            '<!doctype html><meta name="viewport" content="width=device-width"><div id="WorldInfo" class="openDrawer">' +
            '<div id="WIMultiSelector"><select multiple id="world_info"></select></div>' +
            '<div id="world_popup"><select id="world_editor_select"></select></div></div>' });
        if (!/^\/(index|src\/[\w./-]+|styles\/[\w./-]+)\.(js|css)$/.test(path)) return route.abort();
        return route.fulfill({ body: await readFile(new URL('..' + path, import.meta.url)),
            contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript' });
    });
    await page.goto('http://fixture.local/');
    await page.addScriptTag({ path: require.resolve('jquery') });
    await page.addScriptTag({ path: require.resolve(pkg + '/dist/js/select2.js') });
    await page.addStyleTag({ path: require.resolve(pkg + '/dist/css/select2.css') });
    await page.evaluate(async ({ books, wbo }) => {
        const names = Array.from({ length: books }, (_, i) => 'Book ' + i);
        const s = document.querySelector('#world_info');
        s.innerHTML = names.map((n, i) => '<option value="' + i + '">' + n + '</option>').join('');
        document.querySelector('#world_editor_select').innerHTML = '<option></option>' + s.innerHTML;
        const clone = s.cloneNode(true);
        clone.id = 'world_info_clone';
        s.parentNode.append(clone);
        $(s).add(clone).select2({ placeholder: 'Choose', allowClear: true, width: '100%', closeOnSelect: false });
        const inst = $(s).data('select2');
        const selection = inst.$selection[0];
        const log = [];
        if (wbo) {
            const ctx = { world_names: names, getWorldInfoNames: () => names, characters: [], powerUserSettings: {},
                extensionSettings: { worldbook_organizer: { autoScanNewCharacters: false, showNativeOptgroups: true } },
                saveSettingsDebounced() {} };
            window.SillyTavern = { getContext: () => ctx };
            window.fetch = async () => Response.json({ world_info: { charLore: [] } });
            window.app = await import('/index.js');
            // Count invocations of the actual delegated index.js handler, not a surrogate.
            const handler = await new Promise((resolve, reject) => {
                const deadline = setTimeout(() => { clearInterval(timer); reject(Error('missing change.wbo')); }, 5000);
                const timer = setInterval(() => {
                    const h = $._data(document, 'events')?.change?.find(h => h.namespace === 'wbo' && h.selector === '#world_info');
                    if (h) { clearTimeout(deadline); clearInterval(timer); resolve(h); }
                }, 20);
            });
            const original = handler.handler;
            handler.handler = function (e) { log.push('index'); return original.call(this, e); };
        }
        for (const type of ['mousedown', 'mouseup', 'click']) {
            document.addEventListener(type, e => { if (selection.contains(e.target)) log.push(type); }, true);
        }
        inst.selection.on('toggle', () => log.push('toggle'));
        clone.addEventListener('change', () => log.push('clone'));
        for (const type of ['input', 'change']) s.addEventListener(type, () => log.push('native:' + type));
        $(s).on('input change select2:clearing select2:clear select2:unselecting select2:unselect', e => {
            log.push(e.type.replace('select2:', ''));
        });
        function reset(n, veto) {
            if (inst.isOpen()) inst.close();
            const values = names.slice(0, n).map((_, i) => String(i));
            $(s).add(clone).val(values).trigger('change.select2');
            $(s).off('.veto');
            let count = 0;
            if (veto) $(s).on('select2:' + veto[0] + '.veto', e => {
                // A host can base its veto on a prior change. Preflighting every item
                // before publishing a single change would miss this cancellation.
                if (++count === veto[1] && (count === 1 || log.includes('change'))) e.preventDefault();
            });
            log.length = 0;
        }
        function result() {
            return { log: log.slice(), values: $(s).val(), clone: $(clone).val(),
                cloneChips: $(clone).data('select2').$selection.find('.select2-selection__choice').length,
                chips: selection.querySelectorAll('.select2-selection__choice').length, open: inst.isOpen() };
        }
        window.f = { s, inst, selection, clone, reset, result, log,
            clear: () => selection.querySelector('.select2-selection__clear') };
    }, { books, wbo });
    return { page, async finish() {
        await page.evaluate(() => {
            // Dispose both fixture-owned widgets in the same task. Otherwise 4.0.3
            // re-reads the entire select per removal queued by WBO teardown.
            window.app?.onDisable();
            $(f.s).add(f.clone).select2('destroy');
        });
        assert.equal(await page.locator('.select2-container').count(), 0);
        await page.close();
        assert.deepEqual(errors, []);
    } };
}

// Keep upstream cases closed with an opening veto. Both toggle paths remain observable.
async function baseline(pkg, books) {
    const { page, finish } = await fixture(pkg, books, false);
    const old = pkg === 'select2-old';
    await page.evaluate(() => $(f.s).on('select2:opening', e => { e.preventDefault(); }));
    const start = old ? ['mousedown'] : ['mousedown', 'clearing', 'clear'];
    const notify = old ? ['change'] : ['input', 'change'];
    const item = ['unselecting', ...notify, 'unselect'];
    for (const n of counts.filter(n => n <= books)) {
        const r = await page.evaluate(n => {
            f.reset(n);
            f.clear()?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            return f.result();
        }, n);
        assert.deepEqual(r.log, n ? [...start, ...Array(n).fill(item).flat(), ...notify, 'toggle'] : []);
        assert.deepEqual(r.values, []);
        assert.equal(r.chips, 0);
        assert.equal(r.clone.length, n); // jQuery-only change does not bubble through native capture.
        console.log(pkg, books, n, 'changes', r.log.filter(v => v === 'change').length);
    }
    if (books === 20) {
        for (const veto of [['clearing', 1], ['unselecting', 1], ['unselecting', 2]]) {
            const { down, after } = await page.evaluate(veto => {
                f.reset(5, veto);
                const btn = f.clear();
                btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
                const down = f.result();
                btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                return { down, after: f.result() };
            }, veto);
            if (old && veto[0] === 'clearing') {
                assert.ok(!down.log.includes('clearing'));
                assert.deepEqual(down.values, []);
                assert.equal(down.log.filter(v => v === 'change').length, 6);
            } else if (veto[1] === 1) {
                assert.deepEqual(down.log, veto[0] === 'clearing' ? ['mousedown', 'clearing'] : [...start, 'unselecting']);
                assert.equal(down.values.length, 5);
                assert.equal(down.chips, 5);
                assert.deepEqual(after.log, [...down.log, 'click', 'toggle']);
            } else {
                assert.deepEqual(down.log, [...start, ...item, 'unselecting']);
                assert.deepEqual(down.values, old ? ['1', '2', '3', '4'] : ['0', '1', '2', '3', '4']);
                assert.equal(down.chips, old ? 4 : 0);
                assert.deepEqual(after.log, down.log); // Original node detached on the first change.
            }
        }
        // A real press clears before the pointer can leave the button.
        await page.evaluate(() => f.reset(5));
        const box = await page.locator('#world_info + .select2 .select2-selection__clear').boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(220, 600);
        await page.mouse.up();
        assert.deepEqual(await page.evaluate(() => f.result().values), []);
    }
    await finish();
}

async function nativeSync(pkg) {
    const { page, finish } = await fixture(pkg, 4466, true);
    for (const n of counts) {
        const r = await page.evaluate(n => {
            f.reset(n);
            const selected = [...f.s.selectedOptions];
            if (selected.length) {
                for (const o of selected) o.selected = false;
                for (const type of ['input', 'change']) f.s.dispatchEvent(new Event(type, { bubbles: true }));
            }
            return { ...f.result(), before: selected.length };
        }, n);
        assert.deepEqual(r, {
            before: n, values: [], clone: [], chips: 0, cloneChips: 0, open: false,
            log: n ? ['native:input', 'input', 'clone', 'change', 'native:change', 'index'] : [],
        });
    }
    console.log(pkg, 'native sync passed');
    await finish();
}

async function interactions(pkg) {
    const { page, finish } = await fixture(pkg, 20, true);
    const r = await page.evaluate(() => {
        const press = btn => {
            btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', isPrimary: true }));
            btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            btn.click();
        };
        f.reset(5);
        const button = f.clear();
        press(button);
        const closed = f.result();
        press(button); // Stale second activation must not clear twice.
        const repeat = f.result();
        // A fresh press releases the 350 ms clear guard; a stray click alone must not reopen.
        f.selection.click();
        const guarded = f.inst.isOpen();
        f.selection.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, pointerType:'touch', isPrimary:true}));
        f.selection.click();
        const reopened = f.inst.isOpen();
        f.reset(5);
        f.inst.open();
        f.log.length = 0;
        press(f.clear());
        const opened = f.result();
        f.reset(5);
        f.selection.querySelector('.select2-selection__choice__remove').click();
        const chip = f.result();
        f.reset(5);
        const other = $(f.clone).data('select2');
        let cloneChanges = 0;
        $(f.clone).on('change', () => cloneChanges++);
        press(other.$selection[0].querySelector('.select2-selection__clear'));
        return { closed, repeat, guarded, reopened, opened, chip, cloneChanges, other: f.result() };
    });
    for (const state of [r.closed, r.repeat, r.opened]) {
        assert.deepEqual(state.values, []);
        assert.equal(state.chips, 0);
        assert.equal(state.log.filter(v => v === 'change').length, 1);
        assert.equal(state.log.filter(v => v === 'index').length, 1);
    }
    assert.equal(r.closed.open, false);
    assert.equal(r.guarded, false);
    assert.equal(r.reopened, true);
    assert.equal(r.chip.values.length, 4);
    assert.equal(r.chip.chips, 4);
    assert.equal(r.cloneChanges, 1);
    assert.equal(r.other.values.length, 5);
    assert.deepEqual(r.other.clone, []);
    await finish();
}

test('R16 G22: only a stable closed primary can recover a missed mouse sequence', async () => {
    const { page, finish } = await fixture('select2', 20, true);
    try {
        const cases = await page.evaluate(async () => {
            const { _diag } = await import('/src/native-filter/runtime-state.js');
            const { setDiagnosticCaptureEnabled } = await import('/src/core/diag-proxy.js');
            await setDiagnosticCaptureEnabled(true);
            const results = {};
            const wait = () => new Promise(done => setTimeout(done, 112));
            for (const kind of ['lost','native','drag','cancel','scroll','rebuild','changed','clone','open']) {
                f.reset(5);
                if (kind === 'open') f.inst.open();
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const btn = kind === 'clone' ? $(f.clone).data('select2').$selection[0].querySelector('.select2-selection__clear') : f.clear();
                const send = (type,x=3) => btn.dispatchEvent(new PointerEvent(type, { bubbles:true, pointerId:7,
                    pointerType:'touch', isPrimary:true, button:0, clientX:x, clientY:5 }));
                send('pointerdown');
                if (kind === 'drag') send('pointermove', 24);
                if (kind === 'scroll') f.selection.dispatchEvent(new Event('scroll'));
                send(kind === 'cancel' ? 'pointercancel' : 'pointerup');
                if (kind === 'native') btn.dispatchEvent(new MouseEvent('mousedown', {bubbles:true, cancelable:true}));
                if (kind === 'rebuild') $(f.s).trigger('change.select2');
                if (kind === 'changed') f.s.selectedOptions[0].selected = false;
                await wait();
                const beforeClick = {..._diag.pickerGestures.at(-1)};
                if (kind === 'lost' || kind === 'native') btn.click();
                results[kind] = { ...f.result(), beforeClick, record: {..._diag.pickerGestures.at(-1)} };
            }
            return results;
        });
        assert.equal(cases.lost.beforeClick.changes, 1);
        for (const [key, state] of Object.entries(cases)) {
            const ok = ['lost','native'].includes(key);
            assert.equal(state.log.filter(x=>x==='change').length, ok ? 1 : 0, key);
            assert.equal(state.values.length, ok ? 0 : key === 'changed' ? 4 : 5, key);
            assert.equal(state.open, key === 'open', key);
            assert.ok(!JSON.stringify(state.record).includes('Book '));
        }
        assert.equal(cases.lost.record.reason,'missing-mouse');
        assert.equal(cases.native.record.mouseDown,true);
        assert.equal(cases.rebuild.record.reason,'rebuilt');
        assert.equal(cases.changed.record.reason,'selection-changed');
        assert.equal(cases.clone.record.primary,false);
        assert.equal(cases.open.record.open,true);
    } finally { await finish(); }
});

after(() => browser.close());
for (const pkg of ['select2', 'select2-rc', 'select2-old']) {
    test(pkg + ' upstream clear events and rollback', async () => {
        for (const books of [20, 100, 200, 4466]) await baseline(pkg, books);
    });
    test(pkg + ' native sync', () => nativeSync(pkg));
    test(pkg + ' WBO interactions', () => interactions(pkg));
}
