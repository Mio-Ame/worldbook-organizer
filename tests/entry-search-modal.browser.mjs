import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
import { createDefaultSeed, makeBook, makeEntry } from './entry-groups-fixtures.mjs';

function createSearchSeed() {
    const worldbooks = {};
    for (let book = 1; book <= 21; book += 1) {
        const count = book <= 2 ? 9 : 1;
        const entries = Array.from({ length: count }, (_, index) => makeEntry(index + 1, {
            comment: `命中条目 ${book}-${index + 1}`,
            content: `needle 正文段落 ${book}-${index + 1}\n第二行保留换行`,
            key: `关键词${index + 1}`,
        }));
        worldbooks[`搜索书${String(book).padStart(2, '0')}`] = makeBook(entries);
    }
    return createDefaultSeed({
        characters: [
            { name: '角色甲', avatar: '角色甲.png', shallow: false, data: { name: '角色甲', extensions: { world: '搜索书01' }, character_book: null } },
            { name: '角色乙', avatar: '角色乙.png', shallow: false, data: { name: '角色乙', extensions: { world: '搜索书01' }, character_book: null } },
        ],
        selected_world_info: [],
        worldbooks,
        pluginSettings: {
            autoScanNewCharacters: false,
            entrySearchScope: '__all__',
            groups: [{ id: 'search-group', name: '搜索分组' }],
            assignments: { '搜索书01': 'search-group', '搜索书02': 'search-group' },
        },
    });
}

async function openEntrySearch(cdp) {
    await cdp.clickSelector('#extensionsMenuButton');
    await cdp.clickSelector('#wbo-wand-entry');
    await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-manager-overlay .wbo-modal')));
    await cdp.evalFn(async () => {
        const { openEntrySearchModal } = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-search.js');
        openEntrySearchModal('');
    });
    await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-es-query')));
}


test('entry search keeps its streaming concurrency and hit bounds', async () => {
    const source = await readFile(new URL('../src/panel-search.js', import.meta.url), 'utf8');
    const modalSearch = source.slice(source.indexOf('function openEntrySearchModal'));
    assert.match(modalSearch,
        /searchWorldbookEntriesStream\(\{[\s\S]*?concurrency:\s*2,[\s\S]*?yieldMs:\s*12,[\s\S]*?maxTotalHits:\s*20000,[\s\S]*?maxHitsPerBook:\s*8,/);
});

test('entry search keeps progress transient and gives results a clear hierarchy', async () => {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport: VIEWPORTS.desktop, seed: createSearchSeed() });
        await openEntrySearch(cdp);

        const searchButton = await cdp.evalFn(() => {
            const button = document.querySelector('#wbo-es-run-btn');
            return { text: button.textContent.trim(), iconCount: button.querySelectorAll('i').length };
        });
        assert.equal(searchButton.text, '搜索', 'the action label stays short and direct');
        assert.equal(searchButton.iconCount, 0, 'the magnifier remains in the input, not duplicated in the button');

        await cdp.evalFn(() => {
            const input = document.querySelector('#wbo-es-query');
            input.value = 'needle';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await cdp.clickSelector('#wbo-es-run-btn');
        const activeProgressVisible = await cdp.evalFn(
            () => !document.querySelector('#wbo-es-progress-wrap').hidden,
        );
        assert.equal(activeProgressVisible, true, 'progress is visible while the stream is active');

        await waitForCondition(cdp, () => {
            const run = document.querySelector('#wbo-es-run-btn');
            return run && !run.hidden && document.querySelectorAll('#wbo-es-results .wbo-es-book-card').length === 20;
        });
        const progressState = await cdp.evalFn(() => ({
            progressHidden: document.querySelector('#wbo-es-progress-wrap').hidden,
            summaryHidden: document.querySelector('#wbo-es-summary')?.hidden ?? true,
            summary: document.querySelector('#wbo-es-summary')?.textContent.trim() || '',
            count: document.querySelectorAll('#wbo-es-results .wbo-es-book-card').length,
            pager: document.querySelector('.wbo-es-pager')?.textContent.trim() || '',
        }));
        assert.equal(progressState.progressHidden, true, 'the progress track collapses after completion');
        assert.equal(progressState.summaryHidden, false, 'a short completion summary remains visible');
        assert.match(progressState.summary, /完成/);
        assert.equal(progressState.count, 20, 'only the first 20 books are mounted');
        assert.match(progressState.pager, /第 1 \/ 2 页/, 'the existing 20-book pagination remains active');

        const cardState = await cdp.evalFn(() => {
            const card = document.querySelector('#wbo-es-results [data-worldbook="搜索书01"]');
            const head = card?.querySelector('.wbo-es-book-head');
            const title = card?.querySelector('.wbo-es-book-title');
            const counts = [...(card?.querySelectorAll('.wbo-es-hit-count') || [])];
            const details = card?.querySelector('.wbo-es-entry');
            const preview = details?.querySelector('.wbo-es-entry-preview');
            const body = details?.querySelector('.wbo-es-entry-body');
            const titleStyle = title ? getComputedStyle(title) : null;
            const headStyle = head ? getComputedStyle(head) : null;
            const bg = headStyle?.backgroundColor || '';
            const alpha = /^rgba\(/i.test(bg) ? Number(bg.match(/,\s*([\d.]+)\s*\)$/)?.[1]) : 1;
            return {
                cardExists: Boolean(card),
                bookIconCount: card?.querySelectorAll('.wbo-es-book-glyph').length || 0,
                bookSvgCount: card?.querySelectorAll('.wbo-es-book-glyph svg').length || 0,
                countPills: counts.length,
                countText: counts[0]?.textContent.trim() || '',
                entryCount: card?.querySelectorAll('.wbo-es-entry').length || 0,
                previewVisible: Boolean(preview?.getClientRects().length),
                bodyVisible: Boolean(body?.getClientRects().length),
                detailsOpen: Boolean(details?.open),
                bodyDisplay: body ? getComputedStyle(body).display : 'missing',
                bodyWhiteSpace: body ? getComputedStyle(body).whiteSpace : '',
                bodyBorder: body ? getComputedStyle(body).borderTopWidth : '',
                bodyHighlights: body?.querySelectorAll('mark').length || 0,
                previewClamp: preview ? getComputedStyle(preview).webkitLineClamp : '',
                closeRadius: getComputedStyle(document.querySelector('.wbo-es-window .wbo-modal-close')).borderRadius,
                titleSize: titleStyle ? parseFloat(titleStyle.fontSize) : 0,
                titleWeight: titleStyle ? Number(titleStyle.fontWeight) : 0,
                sticky: headStyle?.position || '',
                headAlpha: alpha === undefined ? 1 : Number(alpha),
                cardOverflowY: card ? getComputedStyle(card).overflowY : '',
                actionText: [...(card?.querySelectorAll('.wbo-es-book-actions button') || [])].map(x => x.textContent.trim()),
            };
        });
        assert.equal(cardState.cardExists, true);
        assert.equal(cardState.bookIconCount, 1, 'a book glyph anchors each book heading');
        assert.equal(cardState.bookSvgCount, 1, 'the book glyph renders independently of host icon fonts');
        assert.equal(cardState.countPills, 1, 'each book has one hit-count capsule');
        assert.equal(cardState.countText, '命中 9 条 · 显示前 8 条');
        assert.equal(cardState.entryCount, 8, 'the per-book preview remains capped at eight');
        assert.equal(cardState.previewVisible, true, 'collapsed entries show a short preview');
        assert.equal(cardState.bodyVisible, false, 'collapsed entries hide the full body: ' + JSON.stringify(cardState));
        assert.equal(cardState.previewClamp, '2');
        assert.equal(cardState.bodyWhiteSpace, 'pre-wrap');
        assert.equal(cardState.bodyBorder, '0px', 'expanded text has no second frame');
        assert.ok(cardState.bodyHighlights > 0, 'the full body preserves keyword highlighting');
        assert.equal(cardState.closeRadius, '50%', 'the close control keeps its circular treatment');
        assert.equal(cardState.titleSize, 15);
        assert.equal(cardState.titleWeight, 700);
        assert.equal(cardState.sticky, 'sticky');
        assert.equal(cardState.headAlpha, 1, 'the sticky heading background is opaque');
        assert.equal(cardState.cardOverflowY, 'visible', 'the card does not trap sticky scrolling');
        assert.ok(cardState.actionText.includes('打开整本 ↗'));
        assert.ok(cardState.actionText.includes('原生打开'));
        assert.ok(cardState.actionText.includes('角色聊天 (2)'), 'role access retains the owner count');

        const desktopShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(resolve(suite, 'screenshots', 'entry-search-desktop.png'), Buffer.from(desktopShot.data, 'base64'));

        const themeReadings = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-es-window');
            const head = document.querySelector('#wbo-es-results .wbo-es-book-head');
            const title = document.querySelector('#wbo-es-results .wbo-es-book-title');
            const originalClass = modal.className;
            const originalPalette = modal.getAttribute('data-wbo-palette');
            const originalHostBg = modal.style.getPropertyValue('--wbo-modal-host-bg');
            const readings = [];
            for (const palette of ['default', 'ink', 'warm', 'sakura', 'host']) {
                for (const mode of ['light', 'dark']) {
                    if (palette === 'default') modal.removeAttribute('data-wbo-palette');
                    else modal.setAttribute('data-wbo-palette', palette);
                    modal.classList.toggle('wbo-theme-light', mode === 'light');
                    modal.classList.toggle('wbo-theme-dark', mode === 'dark');
                    if (palette === 'host') {
                        modal.style.setProperty('--wbo-modal-host-bg', mode === 'light' ? '#f4f0e8' : '#222832');
                    }
                    const bg = getComputedStyle(head).backgroundColor;
                    readings.push({
                        palette,
                        mode,
                        background: bg,
                        alpha: /^rgba\(/i.test(bg) ? Number(bg.match(/,\s*([\d.]+)\s*\)$/)?.[1]) : 1,
                        titleColor: getComputedStyle(title).color,
                    });
                }
            }
            modal.setAttribute('data-wbo-palette', 'host');
            modal.classList.add('wbo-theme-light');
            modal.classList.remove('wbo-theme-dark');
            modal.style.setProperty('--wbo-modal-host-bg', '#fff2e5');
            const hostBefore = getComputedStyle(head).backgroundColor;
            modal.style.setProperty('--wbo-modal-host-bg', '#233142');
            const hostAfter = getComputedStyle(head).backgroundColor;
            modal.className = originalClass;
            if (originalPalette === null) modal.removeAttribute('data-wbo-palette');
            else modal.setAttribute('data-wbo-palette', originalPalette);
            if (originalHostBg) modal.style.setProperty('--wbo-modal-host-bg', originalHostBg);
            else modal.style.removeProperty('--wbo-modal-host-bg');
            return { readings, hostRespondsWhileOpen: hostBefore !== hostAfter };
        });
        assert.equal(themeReadings.readings.length, 10, 'all five theme palettes are sampled in light and dark mode');
        assert.ok(themeReadings.readings.every((sample) => sample.alpha === 1 && sample.titleColor !== 'transparent'),
            'book headings stay opaque and readable across all palette modes: ' + JSON.stringify(themeReadings.readings));
        assert.ok(new Set(themeReadings.readings.map((sample) => sample.background)).size >= 5,
            'the five palettes resolve to their own theme surfaces');
        assert.equal(themeReadings.hostRespondsWhileOpen, true, 'host palette surface updates while the modal stays open');

        await cdp.evalFn(() => {
            document.querySelector('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-entry > summary').click();
        });
        const expanded = await cdp.evalFn(() => {
            const entry = document.querySelector('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-entry');
            return {
                open: entry.open,
                previewVisible: Boolean(entry.querySelector('.wbo-es-entry-preview').getClientRects().length),
                bodyVisible: Boolean(entry.querySelector('.wbo-es-entry-body').getClientRects().length),
                text: entry.querySelector('.wbo-es-entry-body').textContent,
            };
        });
        assert.equal(expanded.open, true);
        assert.equal(expanded.previewVisible, false, 'expanded entries replace rather than duplicate the summary');
        assert.equal(expanded.bodyVisible, true);
        assert.match(expanded.text, /第二行保留换行/);

        const dimensions = [
            { width: 360, height: 800 },
            { width: 390, height: 844 },
        ];
        for (const viewport of dimensions) {
            await cdp.send('Emulation.setDeviceMetricsOverride', {
                width: viewport.width, height: viewport.height, deviceScaleFactor: 2, mobile: true,
            });
            const layout = await cdp.evalFn(async () => {
                await new Promise(requestAnimationFrame);
                const list = document.querySelector('#wbo-es-results');
                const card = document.querySelector('#wbo-es-results [data-worldbook="搜索书01"]');
                const head = card.querySelector('.wbo-es-book-head');
                list.scrollTop = 140;
                await new Promise(requestAnimationFrame);
                const listRect = list.getBoundingClientRect();
                const headRect = head.getBoundingClientRect();
                return {
                    viewport: innerWidth,
                    listWidth: Math.round(listRect.width),
                    listClientHeight: list.clientHeight,
                    scrollHeight: list.scrollHeight,
                    headerTopDelta: Math.round(headRect.top - listRect.top),
                    horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                };
            });
            assert.equal(layout.viewport, viewport.width);
            assert.ok(layout.scrollHeight > layout.listClientHeight, 'the results list remains the single vertical scroll area');
            assert.ok(Math.abs(layout.headerTopDelta) <= 2, `sticky header reaches the list edge: ${JSON.stringify(layout)}`);
            assert.ok(layout.horizontalOverflow <= 0, `results stay within the ${viewport.width}px viewport: ${JSON.stringify(layout)}`);
            const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            const screenshotPath = resolve(suite, 'screenshots', `entry-search-${viewport.width}.png`);
            await writeFile(screenshotPath, Buffer.from(screenshot.data, 'base64'));
        }


        const successorSticky = await cdp.evalFn(async () => {
            const list = document.querySelector('#wbo-es-results');
            const cards = [...list.querySelectorAll('.wbo-es-book-card')];
            list.scrollTop = 0;
            await new Promise(requestAnimationFrame);
            const listRect = list.getBoundingClientRect();
            const secondTop = cards[1].getBoundingClientRect().top - listRect.top + list.scrollTop;
            list.scrollTop = secondTop + 1;
            await new Promise(requestAnimationFrame);
            return {
                title: cards[1].querySelector('.wbo-es-book-title').textContent,
                delta: cards[1].querySelector('.wbo-es-book-head').getBoundingClientRect().top - list.getBoundingClientRect().top,
            };
        });
        assert.equal(successorSticky.title, '搜索书02');
        assert.ok(Math.abs(successorSticky.delta) <= 2,
            'the next book takes over the shared sticky edge: ' + JSON.stringify(successorSticky));

        await cdp.clickSelector('.wbo-es-pager button:last-of-type');
        await waitForCondition(cdp, () => document.querySelector('.wbo-es-results .wbo-es-book-card')
            && document.querySelectorAll('.wbo-es-results .wbo-es-book-card').length === 1);
        const secondPage = await cdp.evalFn(() => ({
            cards: document.querySelectorAll('#wbo-es-results .wbo-es-book-card').length,
            pager: document.querySelector('.wbo-es-pager').textContent.trim(),
        }));
        assert.equal(secondPage.cards, 1);
        assert.match(secondPage.pager, /第 2 \/ 2 页/);

        await cdp.evalFn(() => {
            const nativeFetch = window.fetch.bind(window);
            window.__wboEntrySearchDelay = 0;
            window.fetch = (input, init) => {
                const url = typeof input === 'string' ? input : input?.url || '';
                const delay = url.includes('/api/worldinfo/get') ? Number(window.__wboEntrySearchDelay) || 0 : 0;
                if (!delay) return nativeFetch(input, init);
                return new Promise((resolve, reject) => setTimeout(
                    () => nativeFetch(input, init).then(resolve, reject), delay));
            };
        });
        await cdp.evalFn(() => { window.__wboEntrySearchDelay = 180; });
        await cdp.evalFn(() => {
            const input = document.querySelector('#wbo-es-query');
            input.value = 'needle';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await cdp.clickSelector('#wbo-es-run-btn');
        await waitForCondition(cdp, () => !document.querySelector('#wbo-es-progress-wrap').hidden);
        await cdp.evalFn(() => {
            window.__wboEntrySearchDelay = 0;
            const input = document.querySelector('#wbo-es-query');
            input.value = '无此词';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        await waitForCondition(cdp, () => {
            const run = document.querySelector('#wbo-es-run-btn');
            const summary = document.querySelector('#wbo-es-summary');
            return run && !run.hidden && !summary.hidden && summary.textContent.includes('命中 0 条');
        });
        await new Promise(resolve => setTimeout(resolve, 220));
        const repeatedSearch = await cdp.evalFn(() => ({
            query: document.querySelector('#wbo-es-query').value,
            cards: document.querySelectorAll('#wbo-es-results .wbo-es-book-card').length,
            summary: document.querySelector('#wbo-es-summary').textContent,
            progressHidden: document.querySelector('#wbo-es-progress-wrap').hidden,
        }));
        assert.equal(repeatedSearch.query, '无此词');
        assert.equal(repeatedSearch.cards, 0, 'the second search replaces the prior result set');
        assert.match(repeatedSearch.summary, /命中 0 条/);
        assert.equal(repeatedSearch.progressHidden, true);
        assert.ok(repeatedSearch.progressHidden, 'a stale first-search callback cannot restore progress');

        await cdp.evalFn(() => { window.__wboEntrySearchDelay = 180; });
        await cdp.evalFn(() => {
            const input = document.querySelector('#wbo-es-query');
            input.value = 'needle';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        await waitForCondition(cdp, () => !document.querySelector('#wbo-es-progress-wrap').hidden
            && !document.querySelector('#wbo-es-stop-btn').hidden);
        await cdp.clickSelector('#wbo-es-stop-btn');
        await waitForCondition(cdp, () => {
            const run = document.querySelector('#wbo-es-run-btn');
            const summary = document.querySelector('#wbo-es-summary');
            return run && !run.hidden && !summary.hidden && summary.textContent.includes('已停止');
        });
        const stopped = await cdp.evalFn(() => ({
            progressHidden: document.querySelector('#wbo-es-progress-wrap').hidden,
            summary: document.querySelector('#wbo-es-summary').textContent,
        }));
        assert.equal(stopped.progressHidden, true);
        assert.match(stopped.summary, /已停止/);
        await cdp.evalFn(() => { window.__wboEntrySearchDelay = 0; });

        const beforeFailure = await cdp.evalFn(async () => (await fetch('/__test/state')).json());
        await cdp.evalFn(() => {
            window.__wboOriginalAppendChild = Element.prototype.appendChild;
            Element.prototype.appendChild = function (child) {
                if (child?.classList?.contains('wbo-es-book-card')) throw new Error('forced renderer failure');
                return window.__wboOriginalAppendChild.call(this, child);
            };
            const input = document.querySelector('#wbo-es-query');
            input.value = 'needle';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await cdp.clickSelector('#wbo-es-run-btn');
        await waitForCondition(cdp, () => {
            const run = document.querySelector('#wbo-es-run-btn');
            const summary = document.querySelector('#wbo-es-summary');
            return run && !run.hidden && !summary.hidden && summary.textContent.includes('扫描失败');
        });
        const failedSearch = await cdp.evalFn(() => ({
            progressHidden: document.querySelector('#wbo-es-progress-wrap').hidden,
            summary: document.querySelector('#wbo-es-summary').textContent,
        }));
        await cdp.evalFn(() => { Element.prototype.appendChild = window.__wboOriginalAppendChild; });
        const afterFailure = await cdp.evalFn(async () => (await fetch('/__test/state')).json());
        assert.equal(failedSearch.progressHidden, true);
        assert.match(failedSearch.summary, /扫描失败/);
        assert.ok(afterFailure.metrics.worldGetCalls.length - beforeFailure.metrics.worldGetCalls.length <= 4,
            'renderer errors cancel the remaining bounded fetch workers');

        await cdp.clickSelector('#wbo-es-hist-clear');
        const historyCleared = await cdp.evalFn(() => document.querySelector('#wbo-es-history-row').hidden);
        assert.equal(historyCleared, true, 'clearing recent searches still removes the history row');
    } finally {
        await cdp?.close();
        await server.stop();
    }
});




test('entry search actions reach the existing book browser and native UID routes', async () => {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport: VIEWPORTS.desktop, seed: createSearchSeed() });
        await openEntrySearch(cdp);
        await cdp.evalFn(() => {
            const input = document.querySelector('#wbo-es-query');
            input.value = 'needle';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await cdp.clickSelector('#wbo-es-run-btn');
        await waitForCondition(cdp, () => {
            const run = document.querySelector('#wbo-es-run-btn');
            return run && !run.hidden && document.querySelector('#wbo-es-results .wbo-es-book-card');
        });

        await cdp.clickSelector('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-book-actions [data-es-inplugin]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-eb-acc-host')));
        const bookRoute = await cdp.evalFn(() => ({
            opened: Boolean(document.querySelector('#wbo-eb-acc-host')),
            backLabel: document.querySelector('#wbo-eb-back-btn')?.textContent.trim() || '',
        }));
        assert.equal(bookRoute.opened, true, 'book-level action opens the plugin entry browser');
        assert.match(bookRoute.backLabel, /返回/);
        await cdp.clickSelector('#wbo-eb-back-btn');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-es-query')));

        await cdp.clickSelector('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-entry-actions [data-es-inplugin][data-es-uid]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-eb-acc-host')));
        const entryRoute = await cdp.evalFn(() => ({
            opened: Boolean(document.querySelector('#wbo-eb-acc-host')),
            collapsed: !document.querySelector('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-entry').open,
        }));
        assert.equal(entryRoute.opened, true, 'entry edit action opens the plugin editor');
        assert.equal(entryRoute.collapsed, true, 'action click does not toggle the result entry');
        await cdp.clickSelector('#wbo-eb-back-btn');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-es-query')));

        await cdp.clickSelector('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-entry-actions [data-es-open][data-es-uid]');
        await waitForCondition(cdp, () => {
            const selected = document.querySelector('#world_editor_select')?.selectedOptions?.[0]?.textContent.trim();
            return selected === '搜索书01'
                && document.querySelector('#world_popup_entries_list .world_entry[uid="1"]');
        });
        const nativeRoute = await cdp.evalFn(() => ({
            selectedBook: document.querySelector('#world_editor_select').selectedOptions[0].textContent.trim(),
            entryTitle: document.querySelector('#world_popup_entries_list .world_entry[uid="1"] .we-title')?.textContent.trim() || '',
            searchModalClosed: !document.querySelector('#wbo-es-query'),
        }));
        assert.equal(nativeRoute.selectedBook, '搜索书01');
        assert.equal(nativeRoute.entryTitle, '命中条目 1-1');
        assert.equal(nativeRoute.searchModalClosed, true, 'native locate closes the search modal and returns to the host editor');
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
