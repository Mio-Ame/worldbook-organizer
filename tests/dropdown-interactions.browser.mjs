// Standalone Chromium test. A host input event replaces the rows, as Select2 can do.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { STYLE_SHEETS } from '../src/style-manifest.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
    for (const tier of [[20, 20, 12], [100, 80, 50], [200, 180, 120], [500, 500, 350],
        [700, 828, 685], [1000, 1000, 800], [4000, 2500, 1800], [5000, 4000, 3200]]) {
        if (process.env.WBO_BOOKS && +process.env.WBO_BOOKS !== tier[1]) continue;
        const page = await browser.newPage({ viewport: { width: 440, height: 860 }, isMobile: true, hasTouch: true });
        const errors = [];
        page.on('pageerror', err => errors.push(err.message));
        await page.route('**/*', async route => {
            const path = new URL(route.request().url()).pathname;
            if (path === '/') return route.fulfill({ contentType: 'text/html', body:
                '<!DOCTYPE html><meta name="viewport" content="width=device-width">' +
                STYLE_SHEETS.map(sheet => `<link rel="stylesheet" href="/${sheet}">`).join('') +
                '<div id="WorldInfo" class="openDrawer"><div id="world_popup"><select id="world_editor_select"></select><select multiple hidden id="world_info"></select></div></div>' });
            if (!/^\/(src|styles|tests)\/[\w./-]+\.(css|m?js)$/.test(path)) return route.abort();
            return route.fulfill({ body: await readFile(new URL('..' + path, import.meta.url)),
                contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript' });
        });
        await page.goto('http://fixture.local/');
        const stats = await page.evaluate(async tier => {
            const { libraryCase } = await import('/tests/library-cases.mjs');
            const { worldNames, settings, input } = libraryCase(...tier);
            const { SPECIAL_GROUPS: ids, classifyWorldbooks, buildCharacterBindingIndex } = await import('/src/core.js');
            const api = await import('/src/native-filter.js');
            const state = await import('/src/native-filter/runtime-state.js');
            const { enhanceOpenGlobalDropdown, globalSelect2Matcher, globalOptionTemplate } = await import('/src/native-filter/global-dropdown.js');
            const ctx = { world_names: worldNames, characters: input.characters, extensionSettings: { worldbook_organizer: settings } };
            window.SillyTavern = { getContext: () => ctx };
            const cls = classifyWorldbooks({ worldNames, settings, bindingMap: buildCharacterBindingIndex(input) });
            const q = selector => document.querySelector(selector);
            const select = q('#world_info');
            const options = worldNames.map((name, i) => `<option value="${i}">${name}</option>`).join('');
            q('#world_editor_select').innerHTML = '<option value="">-</option>' + options;
            select.innerHTML = options;
            api.applyAllNativeWorldFilters(cls, settings, { force: true });
            const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
            const dropdown = document.createElement('div');
            dropdown.className = 'select2-dropdown';
            dropdown.innerHTML = '<input class="select2-search__field"><span class="select2-results"><ul class="select2-results__options"></ul></span>';
            document.body.append(dropdown);
            const list = dropdown.querySelector('ul');
            const field = dropdown.querySelector('input');
            window.jQuery = target => target instanceof HTMLSpanElement ? target.outerHTML : typeof target === 'string' ? target :
                { data: () => ({ $dropdown: [dropdown] }), trigger() {}, hasClass: () => false };
            let queries = 0;
            const paint = () => {
                queries++;
                const params = { term: field.value };
                list.innerHTML = Array.from(select.options, element => ({ id: element.value, element, text: element.text }))
                    .filter(data => globalSelect2Matcher(params, data))
                    .map(data => '<li class="select2-results__option">' + globalOptionTemplate(data, true) + '</li>').join('');
            };
            field.addEventListener('input', paint);
            state.setSessionGlobalPillId(ids.ALL);
            select.dataset.wboS2Ready = '1';
            paint();
            const times = { books: tier[1] };
            const time = async (key, fn) => {
                const start = performance.now();
                await fn();
                void list.offsetHeight;
                times[key] = +(performance.now() - start).toFixed(1);
            };
            await time('open', () => enhanceOpenGlobalDropdown(select));
            if (queries !== 1) throw Error('redundant initial query');
            const group = list.querySelector(`[data-wbo-fold-row-group="${ids.CHARACTER}"]`);
            if (!group || group.getClientRects().length) throw Error('fold was lost on open');
            const pill = id => q(`[data-wbo-pill="${id}"]`).click();
            await time('pill', () => pill(ids.CHARACTER));
            await frame();
            await frame();
            const visibleRows = () => [...list.querySelectorAll('li.select2-results__option')].filter(row => row.getClientRects().length > 0);
            const rows = visibleRows();
            if (rows.length !== tier[2]) throw Error('incomplete character pill ' + rows.length);
            const index = Math.floor(rows.length / 2);
            const target = rows[index];
            const neighbor = rows[index + 1];
            const name = target.querySelector('[data-wbo-world]').dataset.wboWorld;
            const option = [...select.options].find(o => o.text === name);
            list.scrollTop = target.getBoundingClientRect().top - list.getBoundingClientRect().top - 90;
            await frame();
            const y = neighbor.getBoundingClientRect().top;
            const originalGroup = target.dataset.wboFoldRowGroup;
            const originalY = target.getBoundingClientRect().top;
            const mutations = [];
            const observer = new MutationObserver(records => mutations.push(...records));
            observer.observe(list, { subtree: true, childList: true, attributes: true });
            const toggle = async selected => {
                option.selected = selected;
                select.dispatchEvent(new Event('change', { bubbles: true }));
                await frame();
                await frame();
            };
            for (const [action, selected] of [['mount', true], ['unmount', false]]) {
                const initial = queries;
                mutations.length = 0;
                await time(action, () => toggle(selected));
                const current = visibleRows();
                if (originalGroup !== ids.CHARACTER || target.dataset.wboFoldRowGroup !== originalGroup
                    || current[index] !== target || current[index + 1] !== neighbor) throw Error(action + ' moved rows');
                if (option.selected !== selected || target.getAttribute('aria-selected') !== String(selected)) {
                    throw Error(action + ' selection mismatch');
                }
                times[action + 'Stats'] = {
                    queries: queries - initial,
                    writes: mutations.length,
                    structural: mutations.filter(r => r.type === 'childList').length,
                    shift: Math.abs(neighbor.getBoundingClientRect().top - y),
                    targetShift: Math.abs(target.getBoundingClientRect().top - originalY),
                };
            }
            observer.disconnect();
            pill(ids.ALL);
            if (tier[1] === 828) {
                const head = list.querySelector(`[data-wbo-dd-group="${ids.CHARACTER}"]`);
                const row = list.querySelector(`[data-wbo-fold-row-group="${ids.CHARACTER}"]`);
                await time('expand', () => head.click());
                if (!row.getClientRects().length || !row.querySelector('.wbo-s2-pin-btn')) throw Error('missing expanded row');
                await frame();
                head.click();
                await frame();
                if (row.getClientRects().length) throw Error('collapse failed');
                const findRow = book => [...list.querySelectorAll('li.select2-results__option')].find(item =>
                    (item.firstElementChild?.dataset.wboDeferredWorld || item.firstElementChild?.dataset.wboWorld) === book);
                const allTarget = findRow(name);
                const allInitial = queries;
                await toggle(true);
                if (findRow(name) !== allTarget || allTarget.dataset.wboFoldRowGroup !== ids.CHARACTER
                    || allTarget.getAttribute('aria-selected') !== 'true') throw Error('ALL mount');
                await toggle(false);
                if (queries !== allInitial || findRow(name) !== allTarget || allTarget.getClientRects().length
                    || allTarget.getAttribute('aria-selected') !== 'false') throw Error('ALL unmount');

                const search = async term => {
                    field.value = term;
                    field.dispatchEvent(new Event('input', { bubbles: true }));
                    await frame();
                };
                await search('普通');
                const hit = findRow(name);
                const beforeSearchToggle = queries;
                await toggle(true);
                if (!hit || findRow(name) !== hit || queries !== beforeSearchToggle
                    || hit.getAttribute('aria-selected') !== 'true') throw Error('search mount');
                await search('');
                if (findRow(name)?.dataset.wboFoldRowGroup !== ids.CHARACTER) throw Error('search clear moved book');
                pill(ids.PINNED);
                if (findRow(name)?.getClientRects().length) throw Error('new mount leaked into another pill');
                pill(ids.ALL);
                state.cleanupOpenGlobalDropdown(select);
                paint();
                enhanceOpenGlobalDropdown(select);
                if (findRow(name)?.dataset.wboFoldRowGroup !== state.ACTIVE_GLOBAL_SECTION_ID) throw Error('reopen mount');
                pill(ids.PINNED);
                const globalRow = findRow(name);
                const beforeClear = queries;
                await toggle(false);
                if (queries !== beforeClear || findRow(name) !== globalRow || globalRow.getAttribute('aria-selected') !== 'false'
                    || globalRow.dataset.wboFoldRowGroup !== state.ACTIVE_GLOBAL_SECTION_ID) throw Error('external clear');
                await search('普通');
                await search('');
                if (findRow(name)?.dataset.wboFoldRowGroup !== state.ACTIVE_GLOBAL_SECTION_ID) throw Error('lost cleared global');
                pill(ids.ALL);
                state.cleanupOpenGlobalDropdown(select);
                paint();
                enhanceOpenGlobalDropdown(select);
                if (list.querySelector('[data-wbo-dd-group="__active_globals__"]')
                    || findRow(name)?.dataset.wboFoldRowGroup !== ids.CHARACTER) throw Error('reopen unmount');
            }
            times.all = list.querySelectorAll('li.select2-results__option').length;
            state.cleanupOpenGlobalDropdown(select);
            dropdown.remove();
            delete window.jQuery;
            if ([180, 828, 4000].includes(tier[1])) {
                const { _dropdownMemory: memory } = await import('/src/native-filter/fold-state.js');
                const reopen = top => {
                    memory.activePillGroupId = ids.CHARACTER;
                    settings.dropdownCollapsedSingle = { [ids.CHARACTER]: false };
                    memory.scrollTopByGroup[ids.CHARACTER] = top;
                    q('#wbo-mobile-editor-trigger').click();
                    return q('#wbo-mp-list');
                };
                const close = () => q('.wbo-mp-backdrop').dispatchEvent(new Event('wbo:popover-close'));
                const editor = reopen(1400);
                let frames = 0;
                while (frames++ < 6 && editor.scrollTop < 1399) await frame();
                if (!editor.querySelector('template') || Math.abs(editor.scrollTop - 1400) > 1) {
                    throw Error('late scroll restore ' + editor.scrollTop + '/' + editor.scrollHeight);
                }
                times.restoredByFrame = frames - 1;
                close();
                const touched = reopen(3000);
                touched.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
                touched.scrollTop = 100;
                for (let i = 0; i < 12 && touched.querySelector('template'); i++) await frame();
                if (Math.abs(touched.scrollTop - 100) > 1) throw Error('scroll override ' + touched.scrollTop);
                close();
            }
            api.teardownNativeFilters();
            return times;
        }, tier);
        console.log(JSON.stringify(stats));
        assert.deepEqual(errors, []);
        assert.equal(stats.all, tier[1]);
        for (const result of [stats.mountStats, stats.unmountStats]) {
            assert.deepEqual(result, { queries: 0, writes: 1, structural: 0, shift: 0, targetShift: 0 });
        }
        await page.close();
    }
} finally {
    await browser.close();
}
