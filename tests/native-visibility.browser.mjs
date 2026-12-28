import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { STYLE_SHEETS } from '../src/style-manifest.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
    const page = await browser.newPage({ viewport: { width: 440, height: 860 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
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
    await page.addStyleTag({ content: `
        #WorldInfo { height: 410px; overflow-y:auto }
        .world_entry { flex-shrink:0; content-visibility:auto; contain-intrinsic-block-size:auto 40px }
        .world_entry.dormant { content-visibility:hidden }
        .world_entry.dormant .inline-drawer-header { display:none }
        .inline-drawer-header { min-height:48px }
        .world_entry:nth-child(3n) .inline-drawer-header { min-height:140px }
    ` });
    const stats = await page.evaluate(async () => {
        document.querySelector('#under').remove();
        const { syncNativeEntryGroups, removeNativeEntryGroups } = await import('/src/entry-groups/native-view.js');
        const settings = { nativeGroupingActive: true, books: {} };
        window.SillyTavern = { getContext: () => ({ extensionSettings: { worldbook_entry_groups: settings } }) };
        const drawer = document.querySelector('#WorldInfo');
        const editor = drawer.querySelector('select');
        let samples = 0, visible = 0, writes = 0, anchorWrites = 0;
        const position = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const host = new IntersectionObserver(entries => {
            for (const entry of entries) entry.target.classList.toggle('dormant', !entry.isIntersecting);
        }, { root: drawer, rootMargin: '50% 0px' });
        for (const count of [17, 60, 197]) {
            const book = 'sample' + count;
            editor.replaceChildren(new Option(book, '0', true, true));
            const groups = ['a', 'b', 'c'].map(id => ({ id, name: id, mode: 'normal' }));
            const assignments = Object.fromEntries(Array.from({ length: count }, (_, i) => [i, groups[i % 3].id]));
            const list = document.createElement('div');
            list.id = 'world_popup_entries_list';
            drawer.append(list);
            for (const box of [drawer, list]) Object.defineProperty(box, 'scrollTop', {
                configurable: true, get: position.get, set(top) { writes++; position.set.call(box, top); },
            });
            const sample = () => {
                const bounds = drawer.getBoundingClientRect();
                const rows = [...list.querySelectorAll('.world_entry:not(.weg-native-group-collapsed)')]
                    .map(row => ({ row, box: row.getBoundingClientRect() }))
                    .filter(({ box }) => box.height && box.bottom > Math.max(0, bounds.top)
                        && box.top < Math.min(visualViewport.height, bounds.bottom))
                    .sort((a, b) => a.box.top - b.box.top);
                if (!rows.length) throw Error('no visible entry');
                for (const { row } of rows) {
                    if (row.classList.contains('dormant') || getComputedStyle(row).contentVisibility === 'hidden'
                        || !row.querySelector('.inline-drawer-header').offsetHeight) throw Error('hidden visible entry');
                }
                visible += rows.length;
                samples++;
            };
            async function check() {
                await frame();
                await frame();
                await frame();
                sample();
                await frame();
                await frame();
                sample();
            }
            for (let start = 0; start < count; start += 25) {
                host.disconnect();
                list.replaceChildren();
                for (let i = start; i < Math.min(start + 25, count); i++) {
                    const row = document.createElement('div');
                    row.className = 'world_entry';
                    row.setAttribute('uid', i);
                    row.innerHTML = '<div class="world_entry_form"><div class="inline-drawer"><div class="inline-drawer-header">Entry</div></div></div>';
                    list.append(row);
                    host.observe(row);
                }
                for (const enabled of [false, true]) {
                    settings.books[book] = enabled ? { groups, assignments } : {};
                    position.set.call(drawer, 0);
                    syncNativeEntryGroups({});
                    await check();
                    position.set.call(drawer, drawer.scrollHeight);
                    await check();
                }
                const toggle = [...list.querySelectorAll('.weg-native-group-disclosure')].at(-1);
                if (!toggle) throw Error('missing disclosure');
                const before = writes;
                toggle.click();
                await check();
                toggle.click();
                await check();
                anchorWrites += writes - before;
            }
            removeNativeEntryGroups();
            list.remove();
        }
        host.disconnect();
        return { samples, visible, writes, anchorWrites };
    });
    console.log(stats);
    assert.equal(stats.writes - stats.anchorWrites, 0);
    assert.deepEqual(errors, []);
} finally {
    await browser.close();
}
