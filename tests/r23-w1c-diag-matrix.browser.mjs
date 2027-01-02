import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
after(() => browser.close());
const base = '/scripts/extensions/third-party/worldbook-organizer/';
const heavy = ['diag-report.js', 'diag-trace.js', 'diag-upload.js', 'diagnostics.js',
    'panel-drag-diagnostics.js', 'picker-focus-diagnostics.js'];

async function boot(t, business, capture) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const requests = [], errors = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => requests.push(new URL(r.url()).pathname.slice(base.length)));
    t.after(async () => {
        await page.evaluate(() => window.entry?.onDisable());
        await page.close();
        assert.deepEqual(errors, []);
    });
    await page.addInitScript(({ business, capture, base }) => {
        window.base = base;
        // Leave travel inside the mobile safe area for the real drag handler.
        localStorage.setItem('wbo-window-size:manager', JSON.stringify({ width: 350, height: 700 }));
        const events = new Map();
        const eventSource = {
            on(key, fn) { if (!events.has(key)) events.set(key, new Set()); events.get(key).add(fn); },
            off(key, fn) { events.get(key)?.delete(fn); },
            once(key, fn) { const f = () => { eventSource.off(key, f); fn(); }; eventSource.on(key, f); },
            count(key) { return events.get(key)?.size; },
        };
        const context = {
            extensionSettings: { worldbook_organizer: {
                nativeDropdownEnhanceEnabled: business, diagnosticMode: capture, entryGroupsEnabled: false,
                autoScanNewCharacters: false, uiStyle: 'classic', groups: [{ id: 'g', name: 'G' }], assignments: { A: 'g' },
            } },
            eventSource, eventTypes: Object.fromEntries(['APP_READY', 'MESSAGE_RECEIVED', 'CHAT_CHANGED',
                'WORLD_INFO_ACTIVATED', 'CHAT_COMPLETION_PROMPT_READY', 'WORLDINFO_SETTINGS_UPDATED',
                'EXTENSION_SETTINGS_LOADED'].map(k => [k, k])),
            world_names: ['A', 'B'], characters: [], chat: [], powerUserSettings: {},
            saveSettingsDebounced() {}, getRequestHeaders() { return {}; },
        };
        window.SillyTavern = { getContext: () => context };
        window.resources = { added: 0, active: 0, timers: new Set(), observers: new Set() };
        const owned = () => /\/(?:[\w-]*diagnostics|diag-trace)\.js:/.test(new Error().stack);
        const add = EventTarget.prototype.addEventListener;
        EventTarget.prototype.addEventListener = function (name, fn, options) {
            if ((this === window || this === document) && options?.signal && owned()) {
                resources.added++;
                resources.active++;
                add.call(options.signal, 'abort', () => resources.active--, { once: true });
            }
            return add.call(this, name, fn, options);
        };
        const timeout = window.setTimeout, clear = window.clearTimeout;
        window.setTimeout = (fn, delay, ...args) => {
            if (!owned()) return timeout(fn, delay, ...args);
            const timer = timeout(() => { resources.timers.delete(timer); fn(...args); }, delay);
            resources.timers.add(timer);
            return timer;
        };
        window.clearTimeout = id => { resources.timers.delete(id); clear(id); };
        window.MutationObserver = class extends MutationObserver {
            observe(...args) { if (owned()) resources.observers.add(this); return super.observe(...args); }
            disconnect() { resources.observers.delete(this); super.disconnect(); }
        };
    }, { business, capture, base });
    await page.route('**/*', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
            <meta name="viewport" content="width=device-width"><link rel="stylesheet" href="${base}style.css">
            <div id="extensionsMenu"><button id="extensionsMenuButton">Menu</button></div>
            <div id="WorldInfo" class="openDrawer"><div class="flex-container"><span id="WI_panel_pin_div">WI</span></div>
            <div id="WIMultiSelector"><select multiple id="world_info"><option value="0" selected>A</option><option value="1">B</option></select></div>
            <div id="world_popup"><div class="flex-container"><select id="world_editor_select"><option value="0">A</option><option value="1">B</option></select>
            <button id="world_import_button">I</button></div><div id="world_popup_entries_list">
            <div class="world_entry" uid="17"><button class="move_entry_button" data-uid="stale">Move</button></div></div></div></div>` });
        if (path === '/scripts/world-info.js') return route.fulfill({ contentType: 'text/javascript',
            body: 'export const world_names=["A","B"],world_info={charLore:[]},selected_world_info=["A"];' });
        if (path.startsWith('/api/')) return route.fulfill({ json: path.endsWith('/list') ? [{ file_id: 'A' }, { file_id: 'B' }] : {} });
        const rel = path.slice(base.length);
        if (!path.startsWith(base) || !/^(?:index\.js|style\.css|(?:src|styles)\/[\w./-]+\.(?:css|js))$/.test(rel)) return route.abort();
        return route.fulfill({ body: await readFile(new URL('../' + rel, import.meta.url)),
            contentType: rel.endsWith('.css') ? 'text/css' : 'text/javascript' });
    });
    await page.goto('http://fixture.local/');
    await page.addScriptTag({ path: process.env.WBO_JQUERY || require.resolve('jquery') });
    await page.evaluate(async () => { window.entry = await import(base + 'index.js'); });
    await page.waitForFunction(() => SillyTavern.getContext().eventSource.count('MESSAGE_RECEIVED') === 1);
    if (business) await page.waitForSelector('html[data-wbo-native-enhance="1"]', { state: 'attached' });
    await page.evaluate(async () => { window.proxy = await import(base + 'src/core/diag-proxy.js'); });
    assert.equal(await page.evaluate(() => proxy.isDiagnosticCaptureEnabled()), capture);
    if (capture) assert.equal(await page.evaluate(() => proxy.setDiagnosticCaptureEnabled(true)), true);
    return { page, requests };
}

async function drag(page) {
    const title = page.locator('.wbo-manager-modal .wbo-modal-title');
    await title.waitFor();
    const box = await title.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const modal = page.locator('.wbo-manager-modal');
    const before = await modal.boundingBox();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 10, y + 35, { steps: 3 });
    await page.mouse.up();
    assert.notDeepEqual(await modal.boundingBox(), before);
}

for (const business of [false, true]) for (const capture of [false, true]) {
    test('W1-C index native=' + business + ' capture=' + capture, async t => {
        const { page, requests } = await boot(t, business, capture);
        const row = await page.evaluate(() => {
            const button = document.querySelector('.move_entry_button');
            let atHost;
            button.addEventListener('click', () => { atHost = button.dataset.uid; });
            button.click();
            document.dispatchEvent(new CompositionEvent('compositionstart'));
            return { atHost, drawerWatcher: !!WorldInfo._wboDrawerWatcher, added: resources.added };
        });
        assert.equal(row.atHost, business ? '17' : 'stale');
        assert.equal(row.drawerWatcher, business && capture);
        assert.equal(row.added > 0, business && capture);
        if (business) {
            const guarded = await page.evaluate(async () => {
                const { installDrawerOpenGuard } = await import(base + 'src/native-filter/drawer-open-guard.js');
                const { _diag } = await import(base + 'src/native-filter/runtime-state.js');
                const guard = installDrawerOpenGuard();
                WorldInfo.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
                WorldInfo.className = 'closedDrawer';
                await Promise.resolve();
                guard.dispose();
                return [WorldInfo.classList.contains('openDrawer'), _diag.trace.includes('drawer:kept-open@mutation')];
            });
            assert.deepEqual(guarded, [true, capture]);
        }
        await page.locator('#wbo-wand-entry, [title="打开世界书分组管理"]').first().click();
        await drag(page);
        const seen = requests.map(path => path.split('/').pop()).filter(name => heavy.includes(name)).sort();
        t.diagnostic(JSON.stringify({ business, capture, seen, row }));
        assert.deepEqual(seen, capture ? heavy.filter(name => name !== 'diag-upload.js') : []);
        assert.equal(requests.includes('src/native-filter.js'), business);
        if (capture) {
            const phases = await page.evaluate(async () => {
                const drag = await import(base + 'src/core/panel-drag-diagnostics.js');
                return Object.keys(drag.readPanelDragDiagnostics()[0]);
            });
            assert.deepEqual(phases, ['before', 'during', 'after']);
        }
        assert.deepEqual(await page.evaluate(() => {
            proxy.setDiagnosticCaptureEnabled(false);
            return [resources.active, resources.timers.size, resources.observers.size, !!WorldInfo._wboDrawerWatcher];
        }), [0, 0, 0, false]);
        if (!capture) {
            await page.locator('#wbo-manager-overlay [data-action="open-settings-modal"]').click();
            await page.locator('[data-settings-tab="advanced"]').click();
            await page.locator('#wbo-modal-diag-btn').click();
            const download = page.locator('[data-diag="dev"]');
            await download.waitFor();
            await page.waitForFunction(() => !document.querySelector('[data-diag="dev"]').disabled);
            assert.equal(await page.evaluate(() => {
                const report = JSON.parse(window.wboBuildDiagnostic('dev'));
                return Array.isArray(report.dropdownLog) && !proxy.isDiagnosticCaptureEnabled() && !resources.active;
            }), true);
            assert(!requests.includes('src/diag-upload.js'));
        }
    });
}

test('W1-C stalled import never blocks host actions, guard disposal or drag and never replays stale focus', async t => {
    const { page } = await boot(t, true, false);
    const blocked = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route('**/picker-focus-diagnostics.js', async route => {
        blocked.resolve();
        await release.promise;
        await route.fallback();
    });
    await page.evaluate(() => {
        const settings = SillyTavern.getContext().extensionSettings.worldbook_organizer;
        settings.diagnosticMode = true;
        window.first = proxy.setDiagnosticCaptureEnabled(true);
        window.focusSamples = {};
        proxy.schedulePickerOpenFocus('stale', new AbortController().signal, focusSamples, () => true);
        settings.diagnosticMode = false;
        proxy.setDiagnosticCaptureEnabled(false);
        settings.diagnosticMode = true;
        window.second = proxy.setDiagnosticCaptureEnabled(true);
    });
    try {
        await blocked.promise;
        assert.deepEqual(await page.evaluate(async () => {
            const { installDrawerOpenGuard } = await import(base + 'src/native-filter/drawer-open-guard.js');
            const { liveDialogSelectFor } = await import(base + 'src/native-filter/live-select-runtime.js');
            const select = document.getElementById('world_editor_select');
            const fresh = liveDialogSelectFor(select.cloneNode(true)) === select;
            const close = async () => {
                WorldInfo.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
                WorldInfo.className = 'closedDrawer';
                await Promise.resolve();
                return WorldInfo.classList.contains('openDrawer');
            };
            const guard = installDrawerOpenGuard();
            const repaired = await close();
            guard.dispose();
            const second = installDrawerOpenGuard();
            second.dispose();
            const disposed = !(await close());
            WorldInfo.className = 'openDrawer';
            const button = document.querySelector('.move_entry_button');
            button.dataset.uid = 'stale';
            button.click();
            return [fresh, repaired, disposed, button.dataset.uid, resources.added];
        }), [true, true, true, '17', 0]);
        await page.locator('#wbo-wand-entry, [title="打开世界书分组管理"]').first().click();
        await drag(page);
    } finally { release.resolve(); }
    assert.deepEqual(await page.evaluate(() => Promise.all([first, second])), [false, true]);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => focusSamples.pickerOpenFocus), undefined);
    assert.deepEqual(await page.evaluate(async () => {
        const picker = new AbortController();
        proxy.schedulePickerOpenFocus('old', picker.signal, focusSamples, () => true);
        const armed = resources.timers.size;
        const settings = SillyTavern.getContext().extensionSettings.worldbook_organizer;
        settings.diagnosticMode = false;
        proxy.setDiagnosticCaptureEnabled(false);
        const cancelled = resources.timers.size;
        settings.diagnosticMode = true;
        await proxy.setDiagnosticCaptureEnabled(true);
        proxy.schedulePickerOpenFocus('fresh', picker.signal, focusSamples, () => true);
        return [armed, cancelled, !!WorldInfo._wboDrawerWatcher];
    }), [1, 0, true]);
    await page.waitForFunction(() => focusSamples.pickerOpenFocus?.source === 'fresh');
    assert.deepEqual(await page.evaluate(() => {
        entry.onDisable();
        return [resources.active, resources.timers.size, resources.observers.size, !!WorldInfo._wboDrawerWatcher];
    }), [0, 0, 0, false]);
});
