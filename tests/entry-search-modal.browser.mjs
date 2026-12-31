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
                ? Array.from({ length: 42 }, (_, paragraph) => `${paragraph === 0 ? 'needle &quot;我不这么觉得&quot; ' : ''}needle 正文段落 ${book}-${index + 1} 第${paragraph + 1}段\n第二行保留换行`).join('\n\n')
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
    const callsBeforeOpen = await cdp.evalFn(async () => (await fetch('/__test/state')).json()
        .then((state) => state.metrics.worldGetCalls.length));
    await cdp.evalFn(async () => {
        const { openEntrySearchModal } = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-search.js');
        // Exercise the former opener hint: opening with a remembered term must not start a scan.
        openEntrySearchModal('needle', { autoRun: true });
    });
    await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-es-query')));
    await new Promise((resolve) => setTimeout(resolve, 80));
    const openingState = await cdp.evalFn(async () => {
        const state = await (await fetch('/__test/state')).json();
        const query = document.querySelector('#wbo-es-query');
        const header = document.querySelector('.wbo-es-window .wbo-modal-header');
        const close = document.querySelector('.wbo-es-window .wbo-modal-close');
        return {
            query: query.value,
            queryFocused: document.activeElement === query,
            progressVisible: !document.querySelector('#wbo-es-progress-wrap').hidden,
            cardCount: document.querySelectorAll('#wbo-es-results .wbo-es-book-card').length,
            worldGetCalls: state.metrics.worldGetCalls.length,
            closeRightGap: header.getBoundingClientRect().right - close.getBoundingClientRect().right,
        };
    });
    assert.equal(openingState.query, 'needle', 'an opener may prefill its existing query text');
    assert.equal(openingState.queryFocused, false, 'opening the modal does not steal focus for the input');
    assert.equal(openingState.progressVisible, false, 'opening the modal never starts a scan');
    assert.equal(openingState.cardCount, 0);
    assert.equal(openingState.worldGetCalls, callsBeforeOpen, 'opening the modal makes no worldbook scan requests');
    assert.ok(openingState.closeRightGap <= 18, 'the close button stays at the top-right while its summary is hidden');
    await cdp.evalFn(() => {
        const query = document.querySelector('#wbo-es-query');
        query.dispatchEvent(new Event('compositionstart', { bubbles: true }));
        const enter = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true });
        query.dispatchEvent(enter);
        query.dispatchEvent(new Event('compositionend', { bubbles: true }));
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    const composingState = await cdp.evalFn(async () => ({
        progressVisible: !document.querySelector('#wbo-es-progress-wrap').hidden,
        worldGetCalls: (await (await fetch('/__test/state')).json()).metrics.worldGetCalls.length,
    }));
    assert.equal(composingState.progressVisible, false, 'IME composition Enter does not run the scan');
    assert.equal(composingState.worldGetCalls, callsBeforeOpen, 'IME composition does not request worldbook data');
    return { opening: openingState, composing: composingState };
}

test('entry search uses bounded concurrency without discarding matches', async () => {
    const source = await readFile(new URL('../src/panel-search-view.js', import.meta.url), 'utf8');
    assert.equal(source.match(/concurrency: 4,/g)?.length, 2);
    assert.equal(source.match(/maxHitsPerBook: Number\.MAX_SAFE_INTEGER,/g)?.length, 2);
    assert.equal(source.match(/includeContent: false,/g)?.length, 2);
    assert.doesNotMatch(source, /maxTotalHits:|inlineHitLimit|yieldMs:/);
});
test('entry search keeps progress transient and gives results a clear hierarchy', async () => {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport: VIEWPORTS.desktop, seed: createSearchSeed() });
        const openingEvidence = await openEntrySearch(cdp);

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
        // WHY: A hot search may finish before the next CDP round trip.
        const activeProgress = await cdp.evalFn(() => {
            document.querySelector('#wbo-es-run-btn').click();
            return {
            visible: !document.querySelector('#wbo-es-progress-wrap').hidden,
            summaryHidden: document.querySelector('#wbo-es-summary').hidden,
            closeRightGap: document.querySelector('.wbo-es-window .wbo-modal-header').getBoundingClientRect().right
                - document.querySelector('.wbo-es-window .wbo-modal-close').getBoundingClientRect().right,
            };
        });
        assert.equal(activeProgress.visible, true, 'progress is visible while the stream is active');
        assert.equal(activeProgress.summaryHidden, true, 'the completed total stays hidden during an active run');
        assert.ok(activeProgress.closeRightGap <= 18, 'the close button stays right-aligned while scanning');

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
            closeRightGapAfter: document.querySelector('.wbo-es-window .wbo-modal-header').getBoundingClientRect().right
                - document.querySelector('.wbo-es-window .wbo-modal-close').getBoundingClientRect().right,
            count: document.querySelectorAll('#wbo-es-results .wbo-es-book-card').length,
            pagerButtons: [...(document.querySelectorAll('.wbo-es-pager button') || [])].map((button) => button.textContent.trim()),
            pagerLabel: document.querySelector('.wbo-es-pager .wbo-hint')?.textContent.trim() || '',
            pagerGap: getComputedStyle(document.querySelector('.wbo-es-pager')).columnGap,
            pagerHeight: document.querySelector('.wbo-es-pager').getBoundingClientRect().height,
            pagerBorderTop: getComputedStyle(document.querySelector('.wbo-es-pager')).borderTopWidth,
            pagerPinned: document.querySelector('#wbo-es-results').nextElementSibling === document.querySelector('.wbo-es-pager'),
            pagerVisibleAtTop: (() => {
                const pager = document.querySelector('.wbo-es-pager');
                const results = document.querySelector('#wbo-es-results');
                const pagerRect = pager.getBoundingClientRect();
                return pagerRect.top < innerHeight && pagerRect.bottom <= innerHeight
                    && pagerRect.top >= results.getBoundingClientRect().bottom - 1;
            })(),
        }));
        assert.equal(progressState.progressHidden, true, 'the progress track collapses after completion');
        assert.equal(progressState.progressWidth, '0%', 'completion clears the visible progress fill');
        assert.equal(progressState.summaryHidden, false, 'a short completion summary remains visible');
        assert.equal(progressState.summary, '命中 21 本 · 37 条', 'completion totals sit compactly beside the modal title');
        assert.equal(progressState.summaryInTitle, true);
        assert.ok(progressState.closeRightGapAfter <= 18, 'close button stays pinned at top-right after completion summary appears');
        assert.equal(progressState.count, 20, 'only the first 20 books are mounted');
        assert.equal(progressState.pagerPinned, true, 'pagination is a fixed sibling after the shared results scroller');
        assert.equal(progressState.pagerVisibleAtTop, true, 'pagination stays visible without scrolling to the list end');
        assert.ok(progressState.pagerHeight >= 38 && progressState.pagerHeight <= 42,
            'the fixed pagination footer stays within its 38–42px target');
        assert.equal(progressState.pagerBorderTop, '1px', 'the pager has a clear top divider');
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
            pagerHidden: document.querySelector('.wbo-es-pager').hidden,
        }));
        assert.equal(repeatedSearch.query, '无此词');
        assert.equal(repeatedSearch.cards, 0, 'the second search replaces the prior result set');
        assert.match(repeatedSearch.summary, /命中 0 本 · 0 条/);
        assert.equal(repeatedSearch.progressHidden, true);
        assert.equal(repeatedSearch.pagerHidden, true, 'pagination is hidden when there is at most one page');
        assert.ok(repeatedSearch.progressHidden, 'a stale first-search callback cannot restore progress');

        await cdp.clickSelector('#wbo-es-history-row [data-es-hist-pick="needle"]');
        await waitForCondition(cdp, () => !document.querySelector('#wbo-es-progress-wrap').hidden
            && !document.querySelector('#wbo-es-stop-btn').hidden);
        await waitForCondition(cdp, () => {
            const run = document.querySelector('#wbo-es-run-btn');
            const summary = document.querySelector('#wbo-es-summary');
            return run && !run.hidden && !summary.hidden && summary.textContent.includes('命中 21 本 · 37 条');
        });
        const recentPick = await cdp.evalFn(() => ({
            query: document.querySelector('#wbo-es-query').value,
            count: document.querySelectorAll('#wbo-es-results .wbo-es-book-card').length,
        }));
        assert.equal(recentPick.query, 'needle');
        assert.equal(recentPick.count, 20, 'selecting a recent term intentionally starts a new paged search');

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
            opening: openingEvidence.opening,
            composing: openingEvidence.composing,
            firstBook: { title: cardState.titleText, metadata: cardState.countText, previewRows: cardState.previewClamp },
            titleRoute: { displayedTitle: cardState.titleText, pluginTarget: cardState.pluginTarget, nativeTarget: cardState.nativeTarget },
            desktop: { stickyDownDelta: desktopSticky.downDelta, stickyUpDelta: desktopScrollUp, cornerLeakPixels: desktopCornerLeak },
            body: {
                scrollHeight: expanded.scrollHeight,
                clientHeight: expanded.clientHeight,
                maxHeight: expanded.maxHeight,
                surface: expanded.scrollBackground,
                borderColor: expanded.scrollBorderColor,
                borderWidth: expanded.scrollBorderWidth,
                padding: [expanded.scrollPadding, expanded.scrollPaddingLeft, expanded.scrollPaddingRight],
                textColor: expanded.bodyColor,
                titleColor: expanded.entryTitleColor,
                rightEdgeDelta: expanded.rightEdgeDelta,
                summaryTop: expanded.summaryTop,
                summaryBottom: expanded.summaryBottom,
                summaryHeight: expanded.summaryHeight,
                summaryVisibleTop: expanded.summaryVisibleTop,
                summaryDisplay: expanded.summaryDisplay,
                entryTitle: expanded.entryTitle,
                reachedEnd: expanded.endReached,
                shortViewportMaxHeight: shortViewportBody.maxHeight,
                shortViewportHeight: shortViewportBody.viewportHeight,
                shortViewportRightEdgeDelta: shortViewportBody.rightEdgeDelta,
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
            bodyThemeReadings: themeReadings.readings.map((sample) => ({
                palette: sample.palette,
                mode: sample.mode,
                background: sample.bodyBackground,
                cardDelta: sample.bodySurfaceDelta,
                borderWidth: sample.bodyBorderWidth,
                textDelta: sample.bodyTextDelta,
                textAlpha: sample.bodyTextAlpha,
            })),
            closeRightGapWhileScanning: activeProgress.closeRightGap,
            pagerVisibility,
            pagination: secondPage,
            recentPick,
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
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-es-results .wbo-es-book-card')));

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

test('R17 both entry searches append only 30 more matches, retaining existing details', async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const seed = createDefaultSeed({
        characters: [], selected_world_info: [],
        worldbooks: { sample: makeBook(Array.from({length: 77}, (_, i) =>
            makeEntry(i, { comment: 'needle '+i, content: 'needle' }))) },
        pluginSettings: { autoScanNewCharacters: false, entrySearchScope: '__all__' },
    });
    await resetAndBoot(cdp, base, {seed, viewport:VIEWPORTS.desktop});
    await openEntrySearch(cdp);
    await cdp.clickSelector('#wbo-es-run-btn');
    await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-es-results .wbo-es-book-card')));
    const check = async (selector, first) => {
        const result = await cdp.evalFn(selector => {
            const card = document.querySelector(selector);
            const node = card.querySelector('details');
            const counts = [], labels = [];
            for (let i=0; i<4; i++) {
                const button = card.querySelector('.wbo-es-more');
                counts.push(card.querySelectorAll('details').length);
                labels.push(button?.textContent || '');
                button?.click();
            }
            return { counts, labels, retained:node === card.querySelector('details'),
                header:card.querySelector('.wbo-es-book-head').textContent.includes('命中 77 条') };
        }, selector);
        const counts = [first, first+30, first+60, 77];
        assert.deepEqual(result, {counts, labels:counts.map(n => n===77 ? '' : '展开其余 '+(77-n)+' 条'), retained:true, header:true});
    };
    await check('#wbo-es-results .wbo-es-book-card', 8);
    await cdp.clickSelector('.wbo-es-window .wbo-modal-close');
    await cdp.evalFn(async () => {
        const input = document.querySelector('#wbo-mgr-search-input');
        input.value = 'needle';
        input.dispatchEvent(new Event('input',{bubbles:true}));
        await new Promise(resolve=>setTimeout(resolve,350));
        const api = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-search-view.js');
        await api.runManagerInlineEntrySearch();
    });
    await check('#wbo-mgr-es-box .wbo-es-book-card', 6);
});

test('R17 stop both database dialogs in flight, keep first match, restore rescan', async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const seed = createDefaultSeed({
        characters:[], selected_world_info:[],
        worldbooks:Object.fromEntries(['a','b','c'].map(name=>[name,makeBook([
            makeEntry(0,{comment:'ACU-[scope]-总结条目1',content:'sample'}),
        ])])),
        pluginSettings:{autoScanNewCharacters:false},
    });
    await resetAndBoot(cdp, base, {seed,viewport:VIEWPORTS.desktop});
    for(const kind of ['group','cleanup']) {
        const result = await cdp.evalFn(async kind => {
            const api = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-db-cleanup.js');
            const prefix = '[data-db-'+kind+'-';
            const native = window.fetch;
            let reads=0, label='';
            try {
                window.fetch = (url, opts) => {
                    if (String(url).includes('/api/worldinfo/get') && ++reads === 2) {
                        const button = document.querySelector(prefix+'rescan]');
                        label = button.textContent;
                        button.click();
                    }
                    return native(url,opts);
                };
                await (kind==='group' ? api.openDatabaseGroupingModal() : api.openDatabaseCleanupModal());
                const button = document.querySelector(prefix+'rescan]');
                const result = {reads,label, after:button.textContent, disabled:button.disabled,
                    count:document.querySelectorAll(prefix+'book]').length,
                    stopped:document.querySelector(prefix+'progress]').textContent.includes('已停止')};
                button.closest('.wbo-modal').querySelector('.wbo-modal-close').click();
                return result;
            } finally {window.fetch = native;}
        },kind);
        assert.deepEqual(result,{reads:2,label:'停止扫描',after:'重新扫描',disabled:false,count:1,stopped:true},kind);
    }
});