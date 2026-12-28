import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { STYLE_SHEETS } from '../src/style-manifest.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html', body:
            '<!DOCTYPE html><meta name="viewport" content="width=device-width">' +
            STYLE_SHEETS.map(sheet => '<link rel="stylesheet" href="/' + sheet + '">').join('') +
            '<div id="WorldInfo" class="openDrawer"><div id="world_popup"><select id="world_editor_select"></select></div></div>' +
            '<select id="single"></select><select id="multi" multiple></select>' +
            '<button id="under" style="position:fixed;inset:0;width:100%;height:100%;z-index:1">Host</button>' });
        if (!/^\/(src|styles)\/[\w./-]+\.(css|js)$/.test(path)) return route.abort();
        return route.fulfill({ body: await readFile(new URL('..' + path, import.meta.url)),
            contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript' });
    });
    await page.goto('http://fixture.local/');
    await page.evaluate(async () => {
        const observers = new Set();
        for (const api of ['MutationObserver', 'ResizeObserver']) {
            window[api] = class extends window[api] {
                observe(...args) { super.observe(...args); observers.add(this); }
                disconnect() { super.disconnect(); observers.delete(this); }
            };
        }
        const { normalizeSettings, classifyWorldbooks } = await import('/src/core.js');
        const { applyAllNativeWorldFilters, teardownNativeFilters } = await import('/src/native-filter.js');
        const { attachGroupedSelectControl, groupedSelectControls } = await import('/src/native-filter/grouped-select-control.js');
        const worldNames = Array.from({ length: 120 }, (_, i) => 'Book' + i);
        const settings = normalizeSettings({
            groups: [{ id: 'one', name: 'First' }, { id: 'two', name: 'Second' }],
            assignments: Object.fromEntries(worldNames.map((n, i) => [n, i < 80 ? 'one' : 'two'])),
        });
        const context = { world_names: worldNames, getWorldInfoNames: () => worldNames, characters: [],
            extensionSettings: { worldbook_organizer: settings }, saveSettingsDebounced() {} };
        window.SillyTavern = { getContext: () => context };
        // The shared viewport cache normally starts before any picker opens.
        (await import('/src/core/env.js')).isPhoneLike();
        const single = document.querySelector('#single'), multi = document.querySelector('#multi');
        const editor = document.querySelector('#world_editor_select');
        window.changes = { single: 0, multi: 0, world_editor_select: 0, under: 0 };
        document.querySelector('#under').addEventListener('click', () => changes.under++);
        for (const select of [editor, single, multi]) {
            select.innerHTML = '<option value="">-</option>' + worldNames.map((n, i) => '<option value="' + i + '">' + n + '</option>').join('');
            select.addEventListener('change', () => changes[select.id]++);
        }
        applyAllNativeWorldFilters(classifyWorldbooks({ worldNames, settings, bindingMap: new Map() }), settings, { force: true });
        attachGroupedSelectControl(single);
        attachGroupedSelectControl(multi, { multiple: true });
        window.pickers = {
            single: groupedSelectControls.get(single), multi: groupedSelectControls.get(multi),
            editor: { trigger: document.querySelector('#wbo-mobile-editor-trigger') },
            teardownNativeFilters, settings,
        };
        const timers = new Set(), timeout = window.setTimeout, clear = window.clearTimeout;
        window.setTimeout = (fn, ms, ...args) => {
            const id = timeout(() => { timers.delete(id); fn(...args); }, ms);
            timers.add(id);
            return id;
        };
        window.clearTimeout = id => { timers.delete(id); clear(id); };
        window.pendingResources = () => [timers.size, observers.size];
        let pointerId = 10;
        // Deliberately omit click, as on WKWebView. Use the real layout hit-test.
        window.touch = (selector, drift = 0) => {
            const button = document.querySelector(selector);
            if (!button) throw Error('missing ' + selector);
            const rect = button.getBoundingClientRect();
            const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
            const hit = document.elementFromPoint(x, y);
            if (!button.contains(hit)) throw Error('obscured ' + selector + ' by ' + hit?.outerHTML.slice(0, 100));
            pointerId++;
            for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
                hit.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', isPrimary: true,
                    pointerId, clientX: x + (type === 'pointerdown' ? 0 : drift), clientY: y }));
            }
            return { x, y, pointerId };
        };
    });
    const cdp = await page.context().newCDPSession(page);
    const resources = async () => {
        const { result } = await cdp.send('Runtime.evaluate', { includeCommandLineAPI: true, returnByValue: true,
            expression: '[document, window, visualViewport].map(el => Object.values(getEventListeners(el)).flat().length).concat(pendingResources())' });
        return result.value;
    };
    const open = async name => {
        await page.evaluate(name => pickers[name].trigger.click(), name);
        await page.waitForTimeout(100);
    };
    const tap = async (selector, drift = 0) => {
        const point = await page.evaluate(([sel, dx]) => touch(sel, dx), [selector, drift]);
        await page.waitForTimeout(120);
        return point;
    };
    const baseline = await resources();
    console.log('Baseline', baseline);
    for (let i = 0; i < 3; i++) {
        await open('single');
        await page.evaluate(() => { touch('[data-pop-val]'); pickers.single.closePopover(); });
        assert.deepEqual(await resources(), baseline);
    }
    await open('multi');
    await tap('[data-pop-pill="one"]');
    assert.equal(await page.locator('[data-pop-pill="one"].is-active').count(), 1);
    await tap('[data-pop-toggle="one"]');
    assert.equal(await page.locator('[data-pop-toggle="one"]').getAttribute('aria-expanded'), 'false');
    await tap('[data-pop-toggle="one"]');
    await tap('[data-pop-pin="Book0"]');
    assert.deepEqual(await page.evaluate(() => pickers.settings.pinnedBooks), ['Book0']);
    assert.equal(await page.evaluate(() => changes.multi), 0);
    await page.evaluate(() => {
        touch('[data-pop-toggle-val="0"]');
        document.querySelector('#wbo-pop-list').dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => changes.multi), 0);
    const { pointerId } = await tap('[data-pop-toggle-val="0"]');
    await page.evaluate(pointerId => document.querySelector('[data-pop-toggle-val="0"]').dispatchEvent(
        new PointerEvent('click', { bubbles: true, detail: 1, pointerId })), pointerId);
    assert.equal(await page.evaluate(() => changes.multi), 1);
    assert.equal(await page.locator('#multi').inputValue(), '0');
    await page.evaluate(() => pickers.multi.closePopover());
    await page.waitForTimeout(400);
    assert.deepEqual(await resources(), baseline);

    // A real mouse press/release around the missing touch click produces a trusted
    // late click on the exposed host, without another intervening pointerdown.
    await page.mouse.move(150, 200);
    await page.mouse.down();
    await open('single');
    const { x, y } = await tap('[data-pop-val="1"]', 10);
    assert.equal(await page.locator('#single').inputValue(), '1');
    assert.equal(await page.locator('#wbo-pop-list').count(), 0);
    await page.mouse.move(x, y);
    await page.mouse.up();
    assert.equal(await page.evaluate(() => changes.under), 0);
    assert.deepEqual(await resources(), baseline);
    await page.mouse.click(x, y);
    assert.equal(await page.evaluate(() => changes.under), 1);

    await open('editor');
    await tap('[data-mp-pin="Book1"]');
    assert.ok(await page.evaluate(() => pickers.settings.pinnedBooks.includes('Book1')));
    assert.equal(await page.evaluate(() => changes.world_editor_select), 0);
    await tap('[data-mp-world="Book10"]', 10);
    assert.equal(await page.locator('#world_editor_select').inputValue(), '10');
    assert.deepEqual(await page.evaluate(() => changes), { single: 1, multi: 1, world_editor_select: 1, under: 1 });
    await page.evaluate(() => pickers.teardownNativeFilters());
    const after = await resources();
    assert.deepEqual(after, [0, 0, 0, 0, 0]);
    assert.deepEqual(errors, []);
    console.log('Picker taps passed. Document, window, viewport listeners, timers and observers after teardown', after);
} finally {
    await browser.close();
}
