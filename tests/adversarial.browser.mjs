import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { tiers } from './library-cases.mjs';
import { STYLE_SHEETS } from '../src/style-manifest.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
    for (const tier of tiers) {
        if (process.env.WBO_CARDS && tier[0] !== Number(process.env.WBO_CARDS)) continue;
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
        const errors = [];
        page.on('pageerror', e => { errors.push(e.message); console.error(e.stack); });
        await page.route('**/*', async route => {
            const path = new URL(route.request().url()).pathname;
            if (path === '/') return route.fulfill({ contentType: 'text/html', body:
                '<!DOCTYPE html><meta name="viewport" content="width=device-width">' +
                STYLE_SHEETS.map(sheet => `<link rel="stylesheet" href="/${sheet}">`).join('') +
                '<div id="WorldInfo" class="openDrawer"><div id="world_popup"><select id="world_editor_select"></select><select multiple id="world_info"></select></div></div>' });
            if (!/^\/(src|styles|tests)\/[\w./-]+\.(css|m?js)$/.test(path)) return route.abort();
            return route.fulfill({ body: await readFile(new URL('..' + path, import.meta.url)),
                contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript' });
        });
        await page.goto('http://fixture.local/');
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Performance.enable');
        const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
        const result = { cards: tier[0] };
        async function measure(name, action, budget = 30) {
            const before = await metrics();
            const info = await page.evaluate(async action => {
                const prev = { ...window.counters };
                const start = performance.now();
                await window.steps[action]();
                await Promise.resolve();
                await Promise.resolve();
                const nodes = document.body.getElementsByTagName('*').length;
                void document.body.offsetHeight;
                const counts = Object.fromEntries(Object.entries(window.counters).map(([k, v]) => [k, v - prev[k]]));
                return { ...counts, ms: +(performance.now() - start).toFixed(1), nodes };
            }, action);
            const after = await metrics();
            info.layouts = after.LayoutCount - before.LayoutCount;
            result[name] = info;
            if (process.env.DEBUG_WBO) console.error(name, info);
            if (name === 'open') assert.ok(info.writes < 150, 'unchanged editor rebuilt on open');
            if (name === 'glide') assert.equal(info.ruleText + info.hitTests, 0);
            if (['select2', 'mount', 'fold', 'unfold', 'lookup', 'favorites'].includes(name)) {
                assert.ok(info.styles <= 180 && info.rects <= 100 && info.writes <= 16 * tier[1] + 300);
            }
            assert.ok(info.layouts <= budget && info.ms < (name === 'full' ? 8000 : 3000), JSON.stringify({ name, info }));
        }
        await page.evaluate(async tier => {
            const observers = new Set();
            const timers = new Set();
            const removed = [];
            const NativeObserver = MutationObserver;
            window.MutationObserver = class extends NativeObserver {
                observe(...args) { super.observe(...args); observers.add(this); }
                disconnect() { super.disconnect(); observers.delete(this); }
            };
            const timeout = window.setTimeout;
            const interval = window.setInterval;
            const clear = window.clearTimeout;
            window.setTimeout = (fn, ms, ...args) => {
                const id = timeout(() => { timers.delete(id); fn(...args); }, ms);
                timers.add(id);
                return id;
            };
            window.setInterval = (...args) => {
                const id = interval(...args);
                timers.add(id);
                return id;
            };
            window.clearTimeout = window.clearInterval = id => { timers.delete(id); clear(id); };
            window.resources = () => ({
                observers: observers.size, timers: timers.size,
                detached: removed.filter(ref => ref.deref() && !ref.deref().isConnected).length,
            });
            const counters = { styles: 0, hitTests: 0, ruleText: 0, writes: 0, rects: 0, saves: 0 };
            window.counters = counters;
            new NativeObserver(records => { counters.writes += records.length; })
                .observe(document.body, { attributes: true, childList: true, subtree: true, characterData: true });
            for (const [target, key, metric] of [[window, 'getComputedStyle', 'styles'],
                [document, 'elementFromPoint', 'hitTests'], [Element.prototype, 'getBoundingClientRect', 'rects']]) {
                const fn = target[key];
                target[key] = function(...args) { counters[metric]++; return fn.apply(this, args); };
            }
            const descriptor = Object.getOwnPropertyDescriptor(CSSRule.prototype, 'cssText');
            Object.defineProperty(CSSRule.prototype, 'cssText', {
                ...descriptor, get() { counters.ruleText++; return descriptor.get.call(this); },
            });
            const { libraryCase } = await import('/tests/library-cases.mjs');
            const { worldNames, settings, mounted, input, hits } = libraryCase(...tier);
            const { SPECIAL_GROUPS: ids, classifyWorldbooks, buildCharacterBindingIndex } = await import('/src/core.js');
            const { applyAllNativeWorldFilters, teardownNativeFilters } = await import('/src/native-filter.js');
            const { enhanceOpenGlobalDropdown } = await import('/src/native-filter/global-dropdown.js');
            const grouped = await import('/src/native-filter/grouped-select-control.js');
            const context = { saveSettingsDebounced() { counters.saves++; }, world_names: worldNames, characters: input.characters, extensionSettings: { worldbook_organizer: settings } };
            window.SillyTavern = { getContext: () => context };
            const cls = classifyWorldbooks({ worldNames, settings, bindingMap: buildCharacterBindingIndex(input) });
            const q = selector => document.querySelector(selector);
            const editor = q('#world_editor_select');
            const global = q('#world_info');
            const options = worldNames.map((name, i) => `<option value="${i}">${name}</option>`).join('');
            editor.innerHTML = '<option value="">-</option>' + options;
            global.innerHTML = options;
            global.hidden = true;
            for (const option of global.options) option.selected = mounted.includes(option.textContent);
            const theme = document.createElement('style');
            theme.textContent = Array.from({ length: 3000 }, (_, i) => `.decor${i} {opacity: .8}`).join('\n');
            document.head.append(theme);
            applyAllNativeWorldFilters(cls, settings, { force: true });
            const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
            const open = () => q('#wbo-mobile-editor-trigger').click();
            const charHead = () => q(`[data-mp-toggle="${ids.CHARACTER}"]`);
            const check = (ok, msg) => { if (!ok) throw Error(msg); };
            const waitRows = async count => {
                const list = q('#wbo-mp-list');
                for (let i = 0; i < 160 && list.querySelector('template'); i++) await frame();
                check(list.querySelectorAll('.wbo-mp-row').length === count, 'unexpected row count ' + list.querySelectorAll('.wbo-mp-row').length);
            };
            window.steps = {
                open,
                expand() {
                    charHead().click();
                    check(charHead().parentNode.querySelectorAll('.wbo-mp-row').length === 24, 'first batch');
                },
                async full() {
                    await frame();
                    const section = charHead().parentNode;
                    for (let i = 0; i < 160 && section.querySelector("template"); i++) await frame();
                    check(section.querySelectorAll('.wbo-mp-row').length === tier[2], 'incomplete expansion');
                },
                search() {
                    const field = q('#wbo-mp-search');
                    field.value = '检索';
                    field.dispatchEvent(new CompositionEvent('compositionend'));
                },
                results: () => waitRows(hits),
                pill() {
                    q('.wbo-mp-search-clear').click();
                    q(`[data-mp-pill="${ids.PINNED}"]`).click();
                },
                pick() { q('#wbo-mp-list [data-mp-world]').click(); },
                grouped() {
                    global.hidden = false;
                    grouped.attachGroupedSelectControl(global, { multiple: true, role: 'global' });
                    grouped.groupedSelectControls.get(global).trigger.click();
                    check(q('[data-pop-pill]'), 'grouped open');
                },
                detach() { grouped.detachGroupedSelectControl(global); global.hidden = true; },
            };
            const { _diag, cleanupOpenGlobalDropdown, setSessionGlobalPillId } = await import('/src/native-filter/runtime-state.js');
            const dropdown = document.createElement('div');
            dropdown.className = 'select2-dropdown';
            dropdown.innerHTML = '<input class="select2-search__field"><span class="select2-results"><ul class="select2-results__options"></ul></span>';
            const results = dropdown.querySelector('ul');
            const field = dropdown.querySelector('input');
            const paint = names => {
                results.innerHTML = names.map(name => `<li class="select2-results__option"><span class="wbo-s2-item" data-wbo-world="${name}">${name}<span class="wbo-s2-right"></span></span></li>`).join('');
            };
            const globalHead = () => results.querySelector(`[data-wbo-dd-group="${ids.CHARACTER}"]`);
            const list = document.createElement('div');
            list.id = 'world_popup_entries_list';
            list.style.cssText = 'height:400px;overflow:auto';
            let native;
            function switchBooks(count, enabled) {
                for (let i = 0; i < count; i++) {
                    editor.value = String(i % 5);
                    list.innerHTML = Array.from({ length: 400 }, (_, uid) => `<div class="world_entry" uid="${uid}">Entry ${uid}</div>`).join('');
                    if (enabled) native.syncNativeEntryGroups({});
                    check(list.querySelectorAll('.weg-native-group-heading').length === (enabled ? 10 : 0), 'entry grouping');
                }
            }
            Object.assign(window.steps, {
                async theme() {
                    const list = q('#wbo-mp-list');
                    const popup = list.closest('.wbo-mp-popover');
                    list.scrollTop = charHead().parentNode.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop + 160;
                    await frame();
                    await frame();
                    const before = charHead().offsetHeight;
                    theme.textContent += '\nbody.alternate .wbo-mp-sec-head { min-height: 65px !important; background: rgba(30,50,80,.45) !important; }';
                    document.body.classList.add('alternate');
                    await frame();
                    await frame();
                    await frame();
                    check(charHead().offsetHeight > before, 'theme head height');
                    const state = list._wboStickyHeadOcclusion;
                    check(state?.strategy === 'solid-heading' || (state?.maxClipPx > 0 &&
                        Math.abs(state.headBottom - state.headTop - charHead().offsetHeight) <= 2), 'sticky ' + JSON.stringify(state));
                    check(popup.isConnected, 'lost picker');
                    document.body.classList.remove('alternate');
                    await frame();
                    await frame();
                },
                async glide() {
                    const list = q('#wbo-mp-list');
                    for (let i = 0; i < 6; i++) {
                        list.scrollTop += 12;
                        await frame();
                    }
                },
                small() {
                    const head = q('[data-mp-toggle="group-0"]');
                    settings.diagnosticMode = true;
                    if (head.getAttribute('aria-expanded') !== 'false') head.click();
                    head.click();
                    const expected = cls.orderedSections.find(s => s.id === 'group-0').books.filter(b => !mounted.includes(b.realName));
                    check(expected.length <= 24 && head.parentNode.querySelectorAll('.wbo-mp-row').length === expected.length, 'small group');
                    const list = q('#wbo-mp-list');
                    check(Math.abs(list._wboCapInfo.pxEffective - list.clientHeight) <= 2, 'CAP readback');
                    check(_diag.dropdownLimit.expanded === list.querySelectorAll('[data-mp-toggle][aria-expanded="true"]').length, 'diagnostic expansion');
                    settings.diagnosticMode = false;
                },
                globals() {
                    q('[data-mp-pill="__globals__"]').click();
                    check(q('[data-mp-globals-sec] [data-mp-world]'), 'global pill rows');
                },
                select2() {
                    document.body.append(dropdown);
                    paint(worldNames);
                    window.jQuery = () => ({ data: () => ({ $dropdown: [dropdown] }), trigger() {}, hasClass: () => false });
                    settings.dropdownCollapsed[ids.CHARACTER] = true;
                    setSessionGlobalPillId(ids.ALL);
                    enhanceOpenGlobalDropdown(global);
                    check(globalHead(), 'missing Select2 character group');
                },
                unfold() {
                    globalHead().click();
                    check(results.querySelector('.wbo-s2-pin-btn[data-pin-world="' + worldNames[0] + '"]'), 'lazy pin missing');
                },
                fold() { globalHead().click(); },
                async mount() {
                    let scans = 0;
                    const all = results.querySelectorAll;
                    results.querySelectorAll = function(selector) {
                        if (selector.startsWith('li.select2-results__option:not(')) scans++;
                        return all.call(this, selector);
                    };
                    global.options[1].selected = true;
                    global.dispatchEvent(new Event('change', { bubbles: true }));
                    await frame();
                    delete results.querySelectorAll;
                    check(scans === 1, 'mount scans ' + scans);
                },
                lookup() {
                    field.value = '检索';
                    paint(worldNames.slice(0, hits));
                },
                reset() {
                    check(results.querySelectorAll('.wbo-s2-pin-btn').length === hits, 'search lazy pins');
                    field.value = '';
                    paint(worldNames);
                },
                favorites() { q(`[data-wbo-pill="${ids.PINNED}"]`).click(); },
                endGlobal() {
                    cleanupOpenGlobalDropdown(global);
                    dropdown.remove();
                    results.replaceChildren();
                    delete window.jQuery;
                },
                off() {
                    q('#world_popup').append(list);
                    switchBooks(5, false);
                },
                async enable() {
                    const groups = Array.from({ length: 10 }, (_, i) => ({ id: 'g' + i, name: 'Group ' + i }));
                    const assignments = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [i, groups[Math.floor(i / 40)].id]));
                    context.extensionSettings.worldbook_entry_groups = {
                        nativeGroupingActive: true,
                        books: Object.fromEntries(worldNames.slice(0, 5).map(name => [name, { groups, assignments }])),
                    };
                    native = await import('/src/entry-groups/native-view.js');
                },
                on() { switchBooks(5, true); },
                async scroll() {
                    for (let i = 0; i < 12; i++) {
                        list.scrollTop = i * 200;
                        await frame();
                    }
                },
                disable() { native.removeNativeEntryGroups(); list.replaceChildren(); },
                async cycle() {
                    context.characterId = 2;
                    for (let i = 0; i < 10; i++) {
                        open();
                        const overlay = q('#wbo-mobile-picker-overlay');
                        check(overlay, 'reopen');
                        removed.push(new WeakRef(overlay), ...Array.from(overlay.querySelectorAll('*'), node => new WeakRef(node)));
                        check(q('.wbo-mp-current-char [data-mp-world]'), 'current character');
                        if (i < 4) {
                            const targets = document.querySelectorAll('#wbo-mp-list [data-mp-world]');
                            const target = targets[i % 2];
                            target.click();
                            check(editor.selectedOptions[0].textContent === target.dataset.mpWorld, 'selection mismatch');
                        }
                        else overlay.dispatchEvent(new Event('wbo:popover-close'));
                        check(!overlay.isConnected, 'close');
                        await frame();
                    }
                },
                teardown: teardownNativeFilters,
            });
        }, tier);
        for (const action of ['open', 'expand', 'full', 'theme', 'glide', 'small', 'search', 'results', 'pill', 'globals', 'pick', 'grouped', 'detach',
            'select2', 'unfold', 'fold', 'mount', 'lookup', 'reset', 'favorites', 'endGlobal',
            'off', 'enable', 'on', 'scroll', 'disable']) {
            await measure(action, action, ['full', 'results'].includes(action) ? 350 : 45);
        }
        if (tier[0] === 4000) {
            const snapshot = async () => {
                await page.waitForTimeout(1100);
                await cdp.send('HeapProfiler.collectGarbage');
                return page.evaluate(() => window.resources());
            };
            const baseline = await snapshot();
            for (let i = 0; i < 5; i++) {
                await page.evaluate(() => window.steps.cycle());
                const current = await snapshot();
                console.error('cycle', (i + 1) * 10, baseline, current);
                assert.ok(current.observers <= baseline.observers && current.timers <= baseline.timers);
                assert.equal(current.detached, 0);
                result.resources = current;
            }
        }
        await page.evaluate(() => window.steps.teardown());
        console.log(JSON.stringify(result));
        assert.deepEqual(errors, []);
        await page.close();
    }
} finally {
    await browser.close();
}
