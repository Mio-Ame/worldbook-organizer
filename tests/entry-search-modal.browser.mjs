import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { verifyEntrySearchVisuals } from './entry-search-modal-visual-checks.mjs';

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
            content: book === 1 && index === 0
                ? Array.from({ length: 42 }, (_, paragraph) => `needle 正文段落 ${book}-${index + 1} 第${paragraph + 1}段\n第二行保留换行`).join('\n\n')
                : `needle 正文段落 ${book}-${index + 1}\n第二行保留换行`,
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
            groups: [{ id: 'search-group', name: '搜索分组 2' }],
            assignments: { '搜索书01': 'search-group', '搜索书02': 'search-group' },
            aliases: { '搜索书01': '自定义别名' },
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
        const activeProgress = await cdp.evalFn(() => ({
            visible: !document.querySelector('#wbo-es-progress-wrap').hidden,
            summaryHidden: document.querySelector('#wbo-es-summary').hidden,
        }));
        assert.equal(activeProgress.visible, true, 'progress is visible while the stream is active');
        assert.equal(activeProgress.summaryHidden, true, 'the completed total stays hidden during an active run');

        await waitForCondition(cdp, () => {
            const run = document.querySelector('#wbo-es-run-btn');
            return run && !run.hidden && document.querySelectorAll('#wbo-es-results .wbo-es-book-card').length === 20;
        });
        const progressState = await cdp.evalFn(() => ({
            progressHidden: document.querySelector('#wbo-es-progress-wrap').hidden,
            progressWidth: document.querySelector('#wbo-es-progress-fill').style.width,
            summaryHidden: document.querySelector('#wbo-es-summary')?.hidden ?? true,
            summary: document.querySelector('#wbo-es-summary')?.textContent.trim() || '',
            summaryInTitle: document.querySelector('.wbo-es-window .wbo-modal-header-top')?.contains(document.querySelector('#wbo-es-summary')) || false,
            count: document.querySelectorAll('#wbo-es-results .wbo-es-book-card').length,
            pagerButtons: [...(document.querySelectorAll('#wbo-es-results .wbo-es-pager button') || [])].map((button) => button.textContent.trim()),
            pagerLabel: document.querySelector('#wbo-es-results .wbo-es-pager .wbo-hint')?.textContent.trim() || '',
            pagerGap: getComputedStyle(document.querySelector('#wbo-es-results .wbo-es-pager')).columnGap,
            pagerLast: document.querySelector('#wbo-es-results')?.lastElementChild?.classList.contains('wbo-es-pager') || false,
        }));
        assert.equal(progressState.progressHidden, true, 'the progress track collapses after completion');
        assert.equal(progressState.progressWidth, '0%', 'completion clears the visible progress fill');
        assert.equal(progressState.summaryHidden, false, 'a short completion summary remains visible');
        assert.equal(progressState.summary, '命中 21 本 · 37 条', 'completion totals sit compactly beside the modal title');
        assert.equal(progressState.summaryInTitle, true);
        assert.equal(progressState.count, 20, 'only the first 20 books are mounted');
        assert.equal(progressState.pagerLast, true, 'pagination follows the final card inside the shared results scroller');
        assert.deepEqual(progressState.pagerButtons, ['‹ 上一页', '下一页 ›']);
        assert.equal(progressState.pagerLabel, '1 / 2');
        assert.equal(progressState.pagerGap, '10px', 'pagination has clear visual spacing between controls');

        const visualEvidence = await verifyEntrySearchVisuals({ cdp, suite, waitForCondition });
        const { cardState, actionFocus, desktopSticky, desktopScrollUp, desktopCornerLeak, themeReadings, expanded, collapsed, shortBody, mobileLayouts, shortViewportBody, successorSticky, hostStickyScroll, pagerVisibility, secondPage } = visualEvidence;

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
            return run && !run.hidden && !summary.hidden && summary.textContent.includes('命中 0 本 · 0 条');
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
        assert.match(repeatedSearch.summary, /命中 0 本 · 0 条/);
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
            window.__wboOriginalInsertBefore = Element.prototype.insertBefore;
            Element.prototype.appendChild = function (child) {
                if (child?.classList?.contains('wbo-es-book-card')) throw new Error('forced renderer failure');
                return window.__wboOriginalAppendChild.call(this, child);
            };
            Element.prototype.insertBefore = function (child, reference) {
                if (child?.classList?.contains('wbo-es-book-card')) throw new Error('forced renderer failure');
                return window.__wboOriginalInsertBefore.call(this, child, reference);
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
        await cdp.evalFn(() => {
            Element.prototype.appendChild = window.__wboOriginalAppendChild;
            Element.prototype.insertBefore = window.__wboOriginalInsertBefore;
        });
        const afterFailure = await cdp.evalFn(async () => (await fetch('/__test/state')).json());
        assert.equal(failedSearch.progressHidden, true);
        assert.match(failedSearch.summary, /扫描失败/);
        assert.ok(afterFailure.metrics.worldGetCalls.length - beforeFailure.metrics.worldGetCalls.length <= 4,
            'renderer errors cancel the remaining bounded fetch workers');

        await cdp.clickSelector('#wbo-es-hist-clear');
        const historyCleared = await cdp.evalFn(() => document.querySelector('#wbo-es-history-row').hidden);
        assert.equal(historyCleared, true, 'clearing recent searches still removes the history row');
        await writeFile(resolve(suite, 'screenshots', 'entry-search-measurements.json'), JSON.stringify({
            completed: progressState.summary,
            firstBook: { title: cardState.titleText, metadata: cardState.countText, previewRows: cardState.previewClamp },
            titleRoute: { displayedTitle: cardState.titleText, pluginTarget: cardState.pluginTarget, nativeTarget: cardState.nativeTarget },
            desktop: { stickyDownDelta: desktopSticky.downDelta, stickyUpDelta: desktopScrollUp, cornerLeakPixels: desktopCornerLeak },
            body: {
                scrollHeight: expanded.scrollHeight,
                clientHeight: expanded.clientHeight,
                maxHeight: expanded.maxHeight,
                reachedEnd: expanded.endReached,
                shortViewportMaxHeight: shortViewportBody.maxHeight,
                shortViewportHeight: shortViewportBody.viewportHeight,
                shortText: shortBody,
            },
            collapse: {
                overlappedBefore: collapsed.overlapBefore,
                summaryTop: collapsed.summaryTop,
                effectiveTop: collapsed.effectiveTop,
                clearance: collapsed.summaryTop - collapsed.effectiveTop,
                focusRestored: collapsed.focusRestored,
                entryInResultsView: collapsed.entryInResultsView,
            },
            mobile: mobileLayouts,
            successorStickyDelta: successorSticky.delta,
            hostStickyScroll,
            pagerVisibility,
            pagination: secondPage,
            actions: { focusVisible: actionFocus.focusVisible, hostChanges: themeReadings.hostActionsRespondWhileOpen },
        }, null, 2));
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

        await cdp.clickSelector('#wbo-es-results [data-worldbook="搜索书01"] [data-es-char-book]');
        await waitForCondition(cdp, () => document.querySelectorAll('.wbo-move-list [data-es-char-open]').length === 2);
        const roleChoices = await cdp.evalFn(() => [...document.querySelectorAll('.wbo-move-list [data-es-char-open]')]
            .map((button) => button.querySelector('span')?.textContent.trim() || ''));
        assert.deepEqual(roleChoices, ['角色甲', '角色乙'], 'multi-role access opens the existing role choice panel');
        await cdp.clickSelector('[data-es-char-cancel]');
        await waitForCondition(cdp, () => !document.querySelector('[data-es-char-cancel]'));
        await openEntrySearch(cdp);
        await cdp.evalFn(() => {
            const input = document.querySelector('#wbo-es-query');
            input.value = 'needle';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await cdp.clickSelector('#wbo-es-run-btn');
        await waitForCondition(cdp, () => document.querySelector('#wbo-es-results .wbo-es-book-card'));

        await cdp.clickSelector('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-book-actions [data-es-inplugin]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-eb-acc-host')));
        const bookRoute = await cdp.evalFn(() => ({
            opened: Boolean(document.querySelector('#wbo-eb-acc-host')),
            backLabel: document.querySelector('#wbo-eb-back-btn')?.textContent.trim() || '',
            entryCount: document.querySelectorAll('#wbo-eb-acc-host .wbo-eb-row-title').length,
        }));
        assert.equal(bookRoute.opened, true, 'book-level action opens the plugin entry browser');
        assert.match(bookRoute.backLabel, /返回/);
        assert.ok(bookRoute.entryCount > 0, 'the real worldbook name still routes to its entries when its display title is aliased');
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
