// Standalone Chromium Playwright contract test for R18-W1 Batch C-1:
// Verifies Path B mobile overlay over Select2, select2:opening preventDefault interception,
// change + change.select2 dual sync, and G#50 outer-edge tap accuracy.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { STYLE_SHEETS } from '../src/style-manifest.js';

async function loadChromium() {
    if (process.env.WBO_PLAYWRIGHT) return (await import(process.env.WBO_PLAYWRIGHT)).chromium;
    try { return (await import('playwright-core')).chromium; }
    catch { return (await import('playwright')).chromium; }
}

const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.route('**/*', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') {
            return route.fulfill({
                contentType: 'text/html',
                body: '<!DOCTYPE html><meta name="viewport" content="width=device-width">'
                    + STYLE_SHEETS.map((s) => `<link rel="stylesheet" href="/${s}">`).join('')
                    + '<div id="WorldInfo" class="openDrawer"><div id="world_popup">'
                    + '<div class="world_editor_row" style="position:relative;width:340px;height:40px">'
                    + '<select id="world_editor_select" class="select2-hidden-accessible"></select>'
                    + '<span class="select2 select2-container select2-container--default" style="display:inline-block;position:relative;width:320px;height:38px">'
                    + '<span class="selection"><span class="select2-selection select2-selection--single"><span class="select2-selection__rendered">-</span></span></span>'
                    + '</span>'
                    + '</div></div></div>',
            });
        }
        if (!/^\/(src|styles)\/[\w./-]+\.(css|js)$/.test(path)) return route.abort();
        return route.fulfill({
            body: await readFile(new URL('..' + path, import.meta.url)),
            contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript',
        });
    });

    await page.goto('http://fixture.local/');
    const result = await page.evaluate(async () => {
        // Minimal jQuery + Select2 event bus mock supporting namespaced .on/.off/.trigger/.data('select2')
        const handlers = new WeakMap();
        const getList = (el) => {
            if (!handlers.has(el)) handlers.set(el, []);
            return handlers.get(el);
        };
        const makeJq = (target) => {
            const el = typeof target === 'string' ? document.querySelector(target) : target;
            const api = {
                length: el ? 1 : 0,
                0: el,
                on(evStr, fn) {
                    if (!el) return api;
                    for (const part of String(evStr).split(/\s+/).filter(Boolean)) {
                        const [type, ...ns] = part.split('.');
                        getList(el).push({ type, ns: ns.join('.'), fn });
                    }
                    return api;
                },
                off(evStr, fn) {
                    if (!el) return api;
                    const list = getList(el);
                    for (const part of String(evStr).split(/\s+/).filter(Boolean)) {
                        const [type, ...ns] = part.split('.');
                        const nsStr = ns.join('.');
                        for (let i = list.length - 1; i >= 0; i--) {
                            const h = list[i];
                            const typeMatch = !type || h.type === type;
                            const nsMatch = !nsStr || h.ns === nsStr;
                            const fnMatch = !fn || h.fn === fn;
                            if (typeMatch && nsMatch && fnMatch) list.splice(i, 1);
                        }
                    }
                    return api;
                },
                trigger(evOrType) {
                    if (!el) return api;
                    const ev = typeof evOrType === 'string'
                        ? { type: evOrType, target: el, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } }
                        : evOrType;
                    if (ev.type === 'change.select2') window.__changeSelect2Count++;
                    if (ev.type === 'change') el.dispatchEvent(new Event('change', { bubbles: true }));
                    const [baseType] = String(ev.type).split('.');
                    for (const h of [...getList(el)]) {
                        if (h.type === ev.type || h.type === baseType) h.fn.call(el, ev);
                    }
                    if (el !== window) {
                        for (const h of [...getList(window)]) {
                            if (h.type === ev.type || h.type === baseType) h.fn.call(window, ev);
                        }
                    }
                    return api;
                },
                data(key) {
                    if (key === 'select2' && el?.id === 'world_editor_select') {
                        return { $container: [document.querySelector('.select2-container')] };
                    }
                    return undefined;
                },
            };
            return api;
        };
        window.jQuery = window.$ = makeJq;
        window.__changeSelect2Count = 0;

        const { normalizeSettings, classifyWorldbooks } = await import('/src/core.js');
        const { applyAllNativeWorldFilters, teardownNativeFilters } = await import('/src/native-filter.js');
        (await import('/src/core/env.js')).isPhoneLike();

        const worldNames = Array.from({ length: 24 }, (_, i) => `Book-${String(i + 1).padStart(2, '0')}`);
        const settings = normalizeSettings({
            groups: [{ id: 'g1', name: 'Alpha' }, { id: 'g2', name: 'Beta' }],
            assignments: Object.fromEntries(worldNames.map((n, i) => [n, i < 12 ? 'g1' : 'g2'])),
        });
        const context = {
            world_names: worldNames,
            getWorldInfoNames: () => worldNames,
            characters: [],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced() {},
        };
        window.SillyTavern = { getContext: () => context };

        const select = document.getElementById('world_editor_select');
        select.innerHTML = '<option value="">-</option>' + worldNames.map((n, i) => `<option value="${i}">${n}</option>`).join('');
        let nativeChangeCount = 0;
        select.addEventListener('change', () => { nativeChangeCount++; });

        const cls = classifyWorldbooks({ worldNames, settings, bindingMap: new Map() });
        applyAllNativeWorldFilters(cls, settings, { force: true });

        const trigger = document.getElementById('wbo-mobile-editor-trigger');
        const s2Container = document.querySelector('.select2-container');
        const overlayMounted = Boolean(
            trigger?.isConnected
            && trigger.classList.contains('wbo-mobile-trigger-overlay')
            && s2Container?.classList.contains('wbo-mobile-trigger-host'),
        );

        // 1. Test select2:opening interception while Path B overlay is active
        const openEv = {
            type: 'select2:opening',
            target: select,
            defaultPrevented: false,
            preventDefault() { this.defaultPrevented = true; },
        };
        window.jQuery(select).trigger(openEv);
        const blockedBeforeSheet = openEv.defaultPrevented;

        // 2. Open mobile picker sheet & verify select2:opening is still blocked
        trigger.click();
        await new Promise((r) => setTimeout(r, 40));
        const overlay = document.getElementById('wbo-mobile-picker-overlay');
        const openEvInSheet = {
            type: 'select2:opening',
            target: select,
            defaultPrevented: false,
            preventDefault() { this.defaultPrevented = true; },
        };
        window.jQuery(select).trigger(openEvInSheet);
        const blockedInSheet = openEvInSheet.defaultPrevented;

        // 3. G#50 outer-edge tap on a .wbo-mp-row (target is row outer padding, not inner button)
        const targetRow = overlay?.querySelector('.wbo-mp-row[data-mp-world="Book-05"]')
            || overlay?.querySelector('[data-mp-world="Book-05"]')?.closest('.wbo-mp-row');
        const targetBtn = targetRow?.querySelector('[data-mp-val]');
        const expectedVal = targetBtn?.getAttribute('data-mp-val');
        const rect = targetRow.getBoundingClientRect();
        const outerEvInit = {
            bubbles: true,
            cancelable: true,
            pointerId: 7,
            pointerType: 'touch',
            isPrimary: true,
            button: 0,
            clientX: rect.left + 2,
            clientY: rect.top + rect.height / 2,
        };
        targetRow.dispatchEvent(new PointerEvent('pointerdown', outerEvInit));
        targetRow.dispatchEvent(new PointerEvent('pointerup', outerEvInit));
        await new Promise((r) => setTimeout(r, 200));

        const selectedValue = select.value;
        const changeSelect2Count = window.__changeSelect2Count;
        teardownNativeFilters();
        return {
            overlayMounted,
            blockedBeforeSheet,
            blockedInSheet,
            expectedVal,
            selectedValue,
            nativeChangeCount,
            changeSelect2Count,
        };
    });

    assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('; ')}`);
    assert.equal(result.overlayMounted, true, 'Path B mobile overlay trigger must mount on .select2-container host');
    assert.equal(result.blockedBeforeSheet, true, 'select2:opening must be prevented while Path B overlay trigger is mounted');
    assert.equal(result.blockedInSheet, true, 'select2:opening must be prevented while mobile picker sheet is open');
    assert.equal(result.selectedValue, result.expectedVal, 'G#50 outer-edge tap must select exact data-mp-val option');
    assert.ok(result.nativeChangeCount >= 1, 'native change event must fire on selection');
    assert.ok(result.changeSelect2Count >= 1, 'jQuery change.select2 must fire for dual sync');
    console.log('PASS r18-w1-baibai-pathb.browser.mjs:', JSON.stringify(result));
} finally {
    await browser.close();
}
