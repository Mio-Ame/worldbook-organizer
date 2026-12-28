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
            '<link rel="stylesheet" href="/src/entry-groups/native-view.css">' +
            '<div id="WorldInfo" class="openDrawer"><div id="world_popup"><select id="world_editor_select"></select></div></div>' +
            '<select id="single"></select><select id="multi" multiple></select>' +
            '<button id="under" style="position:fixed;inset:0;width:100%;height:100%;z-index:1">Host</button>' });
        if (!/^\/(src|styles)\/[\w./-]+\.(css|js)$/.test(path)) return route.abort();
        return route.fulfill({ body: await readFile(new URL('..' + path, import.meta.url)),
            contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript' });
    });
    await page.goto('http://fixture.local/');
    await page.addStyleTag({ content: `
        #WorldInfo { height: 410px; overflow-y: auto; }
        #world_popup_entries_list.wbo-native-contained-scroll {
            --wbo-native-entry-list-space: 320px;
            --wbo-native-entry-list-top: 40px;
            max-height: 320px;
            overflow-y: auto;
        }
        #world_popup_entries_list > .world_entry {
            flex-shrink: 0;
            content-visibility: auto;
            contain-intrinsic-block-size: auto 40px;
        }
        #world_popup_entries_list > .world_entry.dormant {
            content-visibility: hidden;
        }
        #world_popup_entries_list > .world_entry.dormant > .world_entry_form > .inline-drawer > .inline-drawer-header {
            display: none;
        }
        .inline-drawer-header { min-height: 48px; display: flex; align-items: center; }
        .world_entry:nth-child(3n) .inline-drawer-header { min-height: 140px; }
    ` });

    const stats = await page.evaluate(async () => {
        document.querySelector('#under').remove();
        const { syncNativeEntryGroups, removeNativeEntryGroups } = await import('/src/entry-groups/native-view.js');
        const settings = { nativeGroupingActive: true, books: {} };
        window.SillyTavern = { getContext: () => ({ extensionSettings: { worldbook_entry_groups: settings } }) };
        const drawer = document.querySelector('#WorldInfo');
        const editor = drawer.querySelector('select');
        let samples = 0, visible = 0, writes = 0, anchorWrites = 0, dormantKept = 0, offscreenRevoked = 0;
        const position = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const waitSettle = () => new Promise(resolve => setTimeout(resolve, 160));

        // Simulate TauriTavern 2.5.0+ host entryWaker marking off-screen entries .dormant
        // and then stalling (as on iOS WebKit during flex order reorder / contained inner scroll).
        const markInitialHostDormant = (list, scroller) => {
            const bounds = scroller.getBoundingClientRect();
            const span = Math.max(0, bounds.bottom - bounds.top);
            const bandTop = bounds.top - span * 0.5;
            const bandBottom = bounds.bottom + span * 0.5;
            for (const row of list.querySelectorAll('.world_entry')) {
                const rect = row.getBoundingClientRect();
                const inInitialBand = rect.bottom > bandTop && rect.top < bandBottom;
                row.classList.toggle('dormant', !inInitialBand);
            }
        };

        for (const containedScroll of [false, true]) {
            for (const count of [17, 60, 197]) {
                const book = `sample_${containedScroll ? 'inner' : 'outer'}_${count}`;
                editor.replaceChildren(new Option(book, '0', true, true));
                const groups = ['a', 'b', 'c'].map(id => ({ id, name: id, mode: 'normal' }));
                // Assign later-DOM entries to group 'a' so flex order pulls already-dormant rows to the top!
                const assignments = Object.fromEntries(Array.from({ length: count }, (_, i) => [i, groups[(count - 1 - i) % 3].id]));
                const list = document.createElement('div');
                list.id = 'world_popup_entries_list';
                if (containedScroll) list.classList.add('wbo-native-contained-scroll');
                drawer.append(list);
                const scroller = containedScroll ? list : drawer;

                for (const box of [drawer, list]) {
                    Object.defineProperty(box, 'scrollTop', {
                        configurable: true,
                        get: position.get,
                        set(top) { writes++; position.set.call(box, top); },
                    });
                }

                const getVisibleBand = () => {
                    const drawerBounds = drawer.getBoundingClientRect();
                    let visTop = Math.max(0, drawerBounds.top);
                    let visBottom = Math.min(visualViewport.height, drawerBounds.bottom);
                    if (containedScroll) {
                        const listBounds = list.getBoundingClientRect();
                        visTop = Math.max(visTop, listBounds.top);
                        visBottom = Math.min(visBottom, listBounds.bottom);
                    }
                    const span = Math.max(0, visBottom - visTop);
                    return { visTop, visBottom, bandTop: visTop - span * 0.5, bandBottom: visBottom + span * 0.5 };
                };

                const sample = () => {
                    const { visTop, visBottom, bandTop, bandBottom } = getVisibleBand();
                    const allRows = [...list.querySelectorAll('.world_entry:not(.weg-native-group-collapsed)')];
                    const visibleRows = allRows
                        .map(row => ({ row, box: row.getBoundingClientRect() }))
                        .filter(({ box }) => box.height > 0 && box.bottom > visTop && box.top < visBottom)
                        .sort((a, b) => a.box.top - b.box.top);
                    if (!visibleRows.length) throw Error(`no visible entry for ${book}`);
                    for (const { row } of visibleRows) {
                        const cv = getComputedStyle(row).contentVisibility;
                        const headerH = row.querySelector('.inline-drawer-header').offsetHeight;
                        if (cv === 'hidden' || headerH <= 0) {
                            throw Error(`hidden visible entry uid=${row.getAttribute('uid')} cv=${cv} headerH=${headerH}`);
                        }
                        if (row.classList.contains('dormant')) {
                            dormantKept++;
                            if (row.getAttribute('data-weg-force-awake') !== '1') {
                                throw Error(`dormant visible entry missing data-weg-force-awake uid=${row.getAttribute('uid')}`);
                            }
                        }
                    }
                    // Verify far off-screen rows have data-weg-force-awake revoked
                    for (const row of allRows) {
                        const box = row.getBoundingClientRect();
                        const farOffscreen = box.bottom <= bandTop - 2 || box.top >= bandBottom + 2;
                        if (farOffscreen) {
                            if (row.hasAttribute('data-weg-force-awake')) {
                                throw Error(`offscreen row kept data-weg-force-awake uid=${row.getAttribute('uid')}`);
                            }
                            offscreenRevoked++;
                        }
                    }
                    visible += visibleRows.length;
                    samples++;
                };

                const settleAndSample = async () => {
                    await waitSettle();
                    await frame();
                    await frame();
                    sample();
                };

                // Test first and last page (25/page)
                const pageStarts = count > 25 ? [0, Math.floor((count - 1) / 25) * 25] : [0];
                for (const start of pageStarts) {
                    list.replaceChildren();
                    for (let i = start; i < Math.min(start + 25, count); i++) {
                        const row = document.createElement('div');
                        row.className = 'world_entry';
                        row.setAttribute('uid', i);
                        row.innerHTML = '<div class="world_entry_form"><div class="inline-drawer"><div class="inline-drawer-header">Entry ' + i + '</div></div></div>';
                        list.append(row);
                    }
                    position.set.call(drawer, 0);
                    position.set.call(list, 0);
                    await frame();
                    // Host marks off-screen rows .dormant BEFORE WBO runs, then stops waking them
                    markInitialHostDormant(list, scroller);

                    settings.books[book] = { groups, assignments };
                    syncNativeEntryGroups({});
                    await settleAndSample();

                    // Scroll to bottom (dispatch scroll event on active scroller; IO does NOT fire!)
                    position.set.call(scroller, scroller.scrollHeight);
                    scroller.dispatchEvent(new Event('scroll', { bubbles: false }));
                    await settleAndSample();

                    // Scroll back to top
                    position.set.call(scroller, 0);
                    scroller.dispatchEvent(new Event('scroll', { bubbles: false }));
                    await settleAndSample();

                    // Collapse & expand a group heading
                    const toggle = [...list.querySelectorAll('.weg-native-group-disclosure')].at(0);
                    if (!toggle) throw Error('missing disclosure');
                    const before = writes;
                    toggle.click();
                    await settleAndSample();
                    toggle.click();
                    await settleAndSample();
                    anchorWrites += writes - before;

                    // Verify host removing .dormant immediately revokes data-weg-force-awake
                    const forcedRow = list.querySelector('.world_entry.dormant[data-weg-force-awake="1"]');
                    if (forcedRow) {
                        forcedRow.classList.remove('dormant');
                        await frame();
                        if (forcedRow.hasAttribute('data-weg-force-awake')) {
                            throw Error('data-weg-force-awake was not removed when host cleared .dormant');
                        }
                    }
                }

                removeNativeEntryGroups();
                if (list.querySelector('[data-weg-force-awake]')) {
                    throw Error('leftover data-weg-force-awake after removeNativeEntryGroups');
                }
                list.remove();
            }
        }
        return { samples, visible, writes, anchorWrites, dormantKept, offscreenRevoked };
    });

    console.log(stats);
    assert.ok(stats.dormantKept > 0, 'fixture must exercise already-dormant visible rows');
    assert.ok(stats.offscreenRevoked > 0, 'fixture must verify off-screen revocation');
    assert.equal(stats.writes - stats.anchorWrites, 0, 'extra scrollTop writes must be zero');
    assert.deepEqual(errors, []);
} finally {
    await browser.close();
}
