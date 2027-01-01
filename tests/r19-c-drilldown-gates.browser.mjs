// Requires Playwright, jquery and select2 on the Node module path. No installed host or network.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { STYLE_SHEETS } from '../src/style-manifest.js';
import { DRILLDOWN_ENABLED_GROUP_ID as active } from '../src/native-filter/drilldown-controller.js';

const require = createRequire(import.meta.url);
const { chromium } = process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const directory = '.wbo-dd-dir-list';
const activeRow = '[data-wbo-dir-group="' + active + '"]';
const small = '[data-wbo-dir-group="short"]';
const back = '.wbo-dd-back-btn';
const foreignList = '.fixture-wi-global-selector-options';

async function fixture(kind, theme, leading = false) {
    const mobile = kind === 'mobile';
    const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 860 },
        isMobile: mobile, hasTouch: mobile });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html', body:
            '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
            STYLE_SHEETS.map(s => '<link rel="stylesheet" href="/' + s + '">').join('') +
            '<body class="wbo-theme-scope ' + (theme === 'liquid' ? 'wbo-ui-liquid' : '') + '">' +
            '<div id="WorldInfo" class="openDrawer"><div id="WIMultiSelector"><select id="world_info" multiple></select>' +
            (kind === 'foreign' ? '<div class="fixture-wi-global-selector"><div class="fixture-wi-global-selector-dropdown">' +
                '<input type="search" class="fixture-wi-global-selector-search"><div class="fixture-wi-global-selector-options"></div></div></div>' : '') +
            '</div><div id="world_popup"><select id="world_editor_select"></select><select id="aux"></select></div></div>' });
        if (!/^\/(src|styles)\/[\w./-]+\.(css|js)$/.test(path)) return route.abort();
        return route.fulfill({ body: await readFile(new URL('..' + path, import.meta.url)),
            contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript' });
    });
    await page.goto('http://fixture.local/');
    if (kind === 'global' || kind === 'editor') {
        await page.addScriptTag({ path: require.resolve('jquery') });
        await page.addScriptTag({ path: require.resolve('select2/dist/js/select2.js') });
        await page.addStyleTag({ path: require.resolve('select2/dist/css/select2.css') });
    }
    await page.evaluate(async ({ kind, theme, foreignList, leading }) => {
        const { normalizeSettings, classifyWorldbooks } = await import('/src/core.js');
        const native = await import('/src/native-filter.js');
        const runtime = await import('/src/native-filter/runtime-state.js');
        const groups = [{ id: 'short', name: '短组' }, { id: 'other', name: '另一组' }, { id: 'one', name: '单本组' }];
        const extra = Array.from({ length: 12 }, (_, i) => 'Extra' + i);
        const more = kind === 'mobile' ? extra.slice(0, 8).map(name => 'Group' + name) : [];
        groups.push(...more.map(name => ({ id: name, name })));
        const names = ['First', 'Second', 'Third', 'Fourth', 'Only', ...extra, ...more];
        const settings = normalizeSettings({ dropdownGroupFilterMode: 'drilldown', uiStyle: theme,
            foreignDropdownBar: true, groups, assignments: { First: 'short', Second: 'short', Third: 'other', Fourth: 'other', Only: 'one',
                ...Object.fromEntries(extra.map(name => [name, 'other'])), ...Object.fromEntries(more.map(name => [name, name])) } });
        const ctx = { world_names: names, getWorldInfoNames: () => names, characters: [], powerUserSettings: {},
            extensionSettings: { worldbook_organizer: settings }, saveSettingsDebounced() {} };
        window.SillyTavern = { getContext: () => ctx };
        const bindingMap = new Map();
        if (leading) {
            ctx.characterId = 0;
            ctx.characters.push({ avatar: 'fixture.png', name: 'Fixture' });
            bindingMap.set(extra[0], [{ avatar: 'fixture.png', charName: 'Fixture', source: 'primary' }]);
        }
        const cls = classifyWorldbooks({ worldNames: names, settings, bindingMap });
        runtime.setLatestSettings(settings);
        runtime.setLatestClassification(cls);
        for (const select of document.querySelectorAll('select')) {
            if (!select.multiple) select.add(new Option('-', ''));
            names.forEach((name, i) => select.add(new Option(name, String(i))));
        }
        if (kind === 'foreign') {
            const list = document.querySelector(foreignList);
            for (const name of names) {
                const row = document.createElement('div');
                row.className = 'fixture-wi-global-selector-option';
                row.dataset.value = name;
                const box = document.createElement('input');
                box.type = 'checkbox';
                row.append(name, box);
                list.append(row);
            }
            (await import('/src/native-filter/foreign-grouper.js')).refreshForeignGrouping();
        } else if (kind === 'mobile') {
            if (leading) for (const opt of document.querySelector('#world_info').options) {
                opt.selected = extra.slice(1, 4).includes(opt.textContent);
            }
            native.applyAllNativeWorldFilters(cls, settings, { force: true });
            document.getElementById('wbo-mobile-editor-trigger').click();
        } else if (kind === 'shared') {
            const shared = await import('/src/native-filter/grouped-select-control.js');
            const select = document.querySelector('#aux');
            shared.attachGroupedSelectControl(select);
            shared.groupedSelectControls.get(select).trigger.click();
        } else {
            const global = await import('/src/native-filter/global-dropdown.js');
            const editor = await import('/src/native-filter/editor-dropdown.js');
            const { editorSelect2Matcher } = await import('/src/native-filter/external-group-filter.js');
            const multi = kind === 'global';
            const select = document.querySelector(multi ? '#world_info' : '#world_editor_select');
            const picker = window.jQuery(select).select2({ closeOnSelect: false, width: '100%',
                matcher: multi ? (params, data) => global.globalSelect2Matcher(params, data, select) : editorSelect2Matcher,
                templateResult: item => multi ? global.globalOptionTemplate(item, true, select)
                    : runtime.renderSelect2OptionResult(item, { showGroupPill: false }) });
            picker.select2('open');
            if (multi) global.enhanceOpenGlobalDropdown(select);
            else editor.enhanceOpenEditorDropdown();
        }
    }, { kind, theme, foreignList, leading });
    return { page, errors };
}

async function settle(page) {
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

async function checkDirectory(page, count = 0) {
    await page.locator('.is-drilldown-dir ' + small).waitFor();
    await settle(page);
    const sample = await page.evaluate(({ directory, activeRow }) => {
        const dir = document.querySelector(directory);
        const rows = [...dir.querySelectorAll('.wbo-dd-dir-row')];
        return {
            height: dir.clientHeight, display: getComputedStyle(dir).display,
            first: rows[0].matches(activeRow), count: Number(dir.querySelector(activeRow + ' .wbo-dd-dir-count')?.textContent || 0),
            enabled: rows.filter(row => row.querySelector('.wbo-dd-dir-name').textContent === '已开启的全局').length,
            ghost: [...document.querySelectorAll('.wbo-dd-group-head')].filter(el => !el.textContent.trim()).length,
            stale: [...document.querySelectorAll('.wbo-dd-group-backbar')].some(el => el.getClientRects().length),
        };
    }, { directory, activeRow });
    assert.ok(sample.height >= 32 && sample.display !== 'none', JSON.stringify(sample));
    assert.equal(sample.ghost, 0);
    assert.equal(sample.stale, false);
    assert.equal(sample.count, count);
    assert.equal(sample.first, Boolean(count));
    assert.equal(sample.enabled, Number(Boolean(count)));
    return sample.height;
}

async function measure(page, listSelector, rowSelector, expected) {
    await page.locator('.is-drilldown-group').first().waitFor();
    await page.locator(rowSelector).first().waitFor();
    await settle(page);
    const sample = await page.locator(listSelector).evaluate((list, rowSelector) => {
        const rows = [...list.querySelectorAll(rowSelector)].filter(el => el.getClientRects().length);
        const fit = list._wboDesktopFit;
        return { view: fit?.view, height: list.clientHeight, contentH: fit?.contentH, cap: fit?.rowH * (fit?.N || fit?.capGroups),
            rowH: rows.reduce((h, el) => h + el.getBoundingClientRect().height, 0), rows: rows.length,
            display: getComputedStyle(list).display, empty: Boolean(list.querySelector('.select2-results__message,.wbo-dd-empty')) };
    }, rowSelector);
    const msg = JSON.stringify(sample);
    assert.equal(sample.view, 'single', msg);
    assert.equal(sample.empty, false, msg);
    assert.equal(sample.rows, expected, msg);
    assert.notEqual(sample.display, 'none');
    assert.ok(sample.height > 0 && sample.rowH > 0 && sample.height < sample.cap, msg);
    assert.ok(sample.height <= sample.contentH + 16 && sample.height <= sample.rowH + 16, msg);
    assert.ok(sample.height >= sample.rowH - 1, msg);
    return sample.height + '/' + sample.contentH;
}

async function mobileDirectory(page) {
    const dir = await page.locator('.wbo-mp-list').evaluate(list => {
        const top = list.getBoundingClientRect().top + list.clientTop;
        const bottom = top + list.clientHeight;
        const rows = [...list.querySelectorAll('.wbo-mp-row,.wbo-mp-sec-head,.wbo-dd-dir-row')]
            .filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect());
        return { target: list._wboCapInfo.capGroups, count: rows.length, clearance: bottom - rows[6].bottom,
            visible: rows.filter(r => r.top >= top && r.bottom <= bottom).length };
    });
    assert.ok(dir.target === 7 && dir.count > 7 && dir.visible === 7 && dir.clearance >= 0, JSON.stringify(dir));
    return dir.clearance;
}

async function mobileContext(theme) {
    const { page, errors } = await fixture('mobile', theme, true);
    try {
        await checkDirectory(page);
        const clearance = await mobileDirectory(page);
        await page.locator('[data-wbo-dir-group="other"]').click();
        const context = page.locator('.wbo-dd-context-section');
        await context.locator('.wbo-mp-row').first().waitFor();
        await context.locator('[data-mp-toggle]').click();
        await settle(page);
        const scroll = await context.evaluate(async el => {
            const list = el.parentElement;
            const bar = document.querySelector('.wbo-dd-group-backbar');
            const head = el.querySelector('[data-mp-toggle]');
            const top = node => node.getBoundingClientRect().top;
            const before = [el, head, bar].map(top);
            const start = list.scrollTop;
            list.scrollTop += Math.ceil(el.getBoundingClientRect().height) + 10;
            await new Promise(requestAnimationFrame);
            return { rows: el.querySelectorAll('.wbo-mp-row').length, dy: list.scrollTop - start,
                context: before[0] - top(el), head: before[1] - top(head), bar: before[2] - top(bar),
                gone: el.getBoundingClientRect().bottom <= top(list) };
        });
        await page.locator(back).click();
        await checkDirectory(page);
        await mobileDirectory(page);
        await page.locator(small).click();
        await settle(page);
        const compact = () => page.locator('.wbo-mp-list').evaluate(list => ({
            view: list._wboCapInfo.view, height: list.clientHeight, overflow: list.scrollHeight - list.clientHeight,
            rows: list.querySelectorAll('.wbo-mp-row').length,
            slack: list.getBoundingClientRect().bottom - [...list.querySelectorAll('.wbo-mp-row')].at(-1).getBoundingClientRect().bottom,
        }));
        const expanded = await compact();
        await context.locator('[data-mp-toggle]').click();
        await settle(page);
        const folded = await compact();
        assert.deepEqual(errors, []);
        assert.equal(scroll.rows, 4);
        assert.ok(scroll.dy > 0 && scroll.gone);
        assert.equal(scroll.context, scroll.dy);
        assert.equal(scroll.head, scroll.dy);
        assert.equal(scroll.bar, 0);
        assert.equal(expanded.rows, 6);
        assert.equal(folded.rows, 3);
        assert.ok(folded.height < expanded.height);
        for (const sample of [expanded, folded]) {
            assert.equal(sample.view, 'single');
            assert.equal(sample.overflow, 0);
            assert.ok(sample.slack >= 0 && sample.slack <= 3, JSON.stringify(sample));
        }
        console.log('R19-P1 PASS', theme, 'rows=7 clearance=' + clearance, 'scroll/context/head/bar',
            [scroll.dy, scroll.context, scroll.head, scroll.bar].join('/'), 'compact', expanded.height, folded.height);
    } finally { await page.close(); }
}

async function gate(kind, theme) {
    const { page, errors } = await fixture(kind, theme);
    const foreign = kind === 'foreign';
    const grouped = kind === 'mobile' || kind === 'shared';
    const list = foreign ? foreignList : grouped ? '.wbo-mp-list' : '.select2-results__options';
    const row = foreign ? '.fixture-wi-global-selector-option' : grouped ? '.wbo-mp-row' : 'li.select2-results__option[aria-selected]';
    const toggle = async () => {
        if (foreign) await page.locator(row + ' input').first().click();
        else await page.locator(row).first().click();
        await settle(page);
    };
    try {
        const before = await checkDirectory(page);
        if (kind === 'mobile') await mobileDirectory(page);
        const optionCount = await page.locator('#world_info option').count();
        if (kind === 'global') {
            await page.locator('[data-wbo-dir-group="other"]').click();
            await page.locator(row).first().waitFor();
            await settle(page);
            const stable = await page.locator(list).evaluate(async list => {
                const first = list.firstElementChild;
                list.scrollTop = 66;
                const top = list.scrollTop;
                const field = document.querySelector('.wbo-dd-back-btn');
                field.focus({ preventScroll: true });
                const select = document.querySelector('#world_info');
                select.options[2].selected = true;
                select.dispatchEvent(new Event('change', { bubbles: true }));
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                return top > 0 && list.scrollTop === top && first === list.firstElementChild && document.activeElement === field;
            });
            assert.equal(stable, true, 'live selection should preserve ordinary group focus, rows and scroll');
            await page.locator(back).click();
            await checkDirectory(page, 1);
            await page.locator('#world_info').evaluate(select => {
                select.options[2].selected = false;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            });
            await checkDirectory(page);
        }
        const contexts = await page.locator('.wbo-dd-context-section').evaluateAll(nodes =>
            nodes.map(node => [node.hidden, node.childElementCount]));
        assert.deepEqual(contexts, foreign || kind === 'global' ? [] : [[true, 0]]);
        await page.locator(small).click();
        const two = await measure(page, list, row, 2);
        if (foreign || kind === 'global') {
            const original = await page.locator(row).first().elementHandle();
            await toggle();
            assert.ok(await original.evaluate(el => el.isConnected), 'ordinary group must retain its rows');
            await page.locator(back).click();
            await checkDirectory(page, 1);
            await page.locator(activeRow).click();
            await measure(page, list, row, 1);
            if (!foreign) assert.equal(await page.locator(row + ' .is-search-origin > .wbo-badge-text').first().textContent(), '短组');
            await toggle();
            await checkDirectory(page);
            assert.equal(await page.locator(row).count(), 0);
            await page.locator(small).click();
            await page.locator(row + (foreign ? ' input' : '')).nth(1).click();
            await settle(page);
            await toggle();
            await page.locator(back).click();
            await checkDirectory(page, 2);
            await page.locator(activeRow).click();
            await measure(page, list, row, 2);
            await toggle();
            assert.equal(await page.locator('.wbo-dd-group-count').textContent(), '1');
            await measure(page, list, row, 1);
            await toggle();
            await checkDirectory(page);
            assert.equal(await page.locator('#world_info option').count(), optionCount);
            console.log('Gate 5 PASS', theme, kind, 'ghost=0 enabled=0→1→0,2→1→0 autoBack=true');
        } else {
            await page.locator(back).click();
            await checkDirectory(page);
        }
        await page.locator('[data-wbo-dir-group="one"]').click();
        const one = await measure(page, list, row, 1);
        await page.locator(back).click();
        const after = await checkDirectory(page);
        assert.ok(after >= before - 1);
        if (kind === 'mobile') await mobileDirectory(page);
        assert.deepEqual(errors, []);
        console.log('Gate 7 PASS', theme, kind, 'view=single clientHeight/contentH', one, two, 'dir', before, after);
    } catch (error) {
        const detail = await page.evaluate(() => [...document.querySelectorAll('.wbo-dd-drilldown,.select2-results__options,.wbo-mp-list')]
            .map(el => [el.className, el.clientHeight, el.textContent.trim().replace(/\s+/g, ' ').slice(0, 90)]));
        console.error({ kind, theme, errors, detail });
        throw error;
    } finally { await page.close(); }
}

try {
    for (const theme of ['classic', 'liquid']) {
        try { await mobileContext(theme); }
        catch (error) { console.error(error.message); process.exitCode = 1; }
        for (const kind of ['global', 'foreign', 'editor', 'mobile', 'shared']) {
            try { await gate(kind, theme); }
            catch (error) { console.error(error.message); process.exitCode = 1; }
        }
    }
} finally { await browser.close(); }
