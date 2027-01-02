import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

function makeTierSeed(totalBooks, mode = 'external') {
    const groups = Array.from({ length: 10 }, (_, idx) => ({
        id: `grp_${idx + 1}`,
        name: `测试长名分组_${idx + 1}_后缀`,
        color: '#5b8def',
    }));
    const worldbooks = {};
    const assignments = {};
    const names = [];
    for (let i = 0; i < totalBooks; i += 1) {
        const name = `世界书样本_${String(i).padStart(4, '0')}`;
        names.push(name);
        worldbooks[name] = { entries: {} };
        if (i > 0 && i < totalBooks - Math.max(1, Math.floor(totalBooks * 0.05))) {
            assignments[name] = groups[i % groups.length].id;
        }
    }
    return {
        names,
        groups,
        assignments,
        seed: createDefaultSeed({
            characters: [
                {
                    avatar: 'char_0.png',
                    name: '当前测试角色',
                    data: { name: '当前测试角色', extensions: { world: names[0] } },
                },
            ],
            characterId: 0,
            selected_world_info: [],
            worldbooks,
            pluginSettings: {
                autoScanNewCharacters: false,
                showNativeOptgroups: true,
                showCharBooks: true,
                hideCharBooksByDefault: false,
                globalHiddenGroupIds: [],
                editorHiddenGroupIds: [],
                dropdownGroupFilterMode: mode,
                groups,
                assignments,
                pinnedBooks: [names[1], names[2]].filter(Boolean),
            },
        }),
    };
}

test('C1 browser E2E: 20/200/4466 benchmarks, zero <option> trimming, cross-group global safety, cross-group search, and inline hot-unmount', { timeout: 90000 }, async (t) => {
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());

    const tierReport = [];
    for (const count of [20, 200, 4466]) {
        // WHY: per-origin persistence would otherwise reuse the 20-book assignments in larger tiers.
        const server = createMockStServer();
        const base = await server.start();
        t.after(() => server.stop());
        const { seed, assignments } = makeTierSeed(count, 'inline');
        await resetAndBoot(cdp, base, { viewport: VIEWPORTS.desktop, seed });

        const metrics = await cdp.evalFn(async (expectedCount) => {
            const prefix = '/scripts/extensions/third-party/worldbook-organizer/';
            const nf = await import(prefix + 'src/native-filter.js');
            const host = await import(prefix + 'src/host.js');
            const frame = () => new Promise((r) => requestAnimationFrame(r));
            document.getElementById('WorldInfo').classList.remove('closedDrawer');

            const globalSel = document.getElementById('world_info');
            const editorSel = document.getElementById('world_editor_select');
            const $ = window.jQuery;

            const measureGlobalOpen = async () => {
                const t0 = performance.now();
                $(globalSel).select2('open');
                await frame();
                const ms = +(performance.now() - t0).toFixed(2);
                const dd = document.querySelector('.select2-dropdown');
                const rows = dd ? dd.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)').length : -1;
                const bars = dd ? dd.querySelectorAll('.wbo-global-dd-bar').length : -1;
                $(globalSel).select2('close');
                await frame();
                return { ms, rows, bars };
            };

            const measureEditorOpen = async () => {
                const t0 = performance.now();
                $(editorSel).select2('open');
                await frame();
                const ms = +(performance.now() - t0).toFixed(2);
                const dd = document.querySelector('.select2-dropdown');
                const resultRows = [...(dd?.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)') || [])];
                const rows = dd ? resultRows.length : -1;
                const visibleRows = resultRows.filter(row => row.getClientRects().length > 0).length;
                const bars = dd ? dd.querySelectorAll('.wbo-dd-filter-bar').length : -1;
                $(editorSel).select2('close');
                await frame();
                return { ms, rows, visibleRows, bars };
            };

            const inlineGlobal = await measureGlobalOpen();
            const inlineEditor = await measureEditorOpen();

            // Switch to external mode without reload
            const settings = host.getSettings();
            settings.dropdownGroupFilterMode = 'external';
            settings.externalGlobalGroupId = 'grp_2';
            settings.externalEditorGroupId = 'grp_2';
            nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
            await frame();

            const extGlobal = await measureGlobalOpen();
            const extEditor = await measureEditorOpen();

            // Also verify inline single-group reopen benefit via editorSelect2Matcher
            settings.dropdownGroupFilterMode = 'inline';
            settings.editorPillGroupId = 'grp_2';
            nf._dropdownMemory.activePillGroupId = 'grp_2';
            nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
            await frame();
            const inlineSingleEditor = await measureEditorOpen();

            // Re-enable external mode for option & cross-group verification on 4466
            settings.dropdownGroupFilterMode = 'external';
            settings.externalGlobalGroupId = 'grp_1';
            settings.externalEditorGroupId = 'grp_2';
            nf.applyAllNativeWorldFilters(nf._latestClassification, settings);

            return {
                tier: expectedCount,
                globalOptionCount: globalSel.options.length,
                editorOptionCount: editorSel.options.length,
                inlineGlobal,
                extGlobal,
                inlineEditor,
                extEditor,
                inlineSingleEditor,
            };
        }, count);

        tierReport.push(metrics);
        const expectedRows = Object.values(assignments).filter(gid => gid === 'grp_2').length;
        assert.equal(metrics.extGlobal.rows, expectedRows);
        assert.equal(metrics.extEditor.rows, expectedRows + 1);
        // Inline retains the all-library DOM for cross-group query; its active
        // pill must nevertheless expose exactly the requested group's books.
        assert.equal(metrics.inlineSingleEditor.visibleRows, metrics.extEditor.visibleRows, JSON.stringify(metrics));
        assert.equal(metrics.globalOptionCount, count, `tier ${count}: zero <option> trimming on #world_info`);
        assert.equal(metrics.editorOptionCount, count + 1, `tier ${count}: zero <option> trimming on #world_editor_select`);
        assert.equal(metrics.extGlobal.bars, 0, 'external mode mounts 0 .wbo-global-dd-bar inside Select2');
        assert.equal(metrics.extEditor.bars, 0, 'external mode mounts 0 .wbo-dd-filter-bar inside editor Select2');
        assert.ok(metrics.extGlobal.ms < 80, `tier ${count}: external global open ${metrics.extGlobal.ms}ms < 80ms`);
        assert.ok(metrics.extEditor.ms < 80, `tier ${count}: external editor open ${metrics.extEditor.ms}ms < 80ms`);
    }
    console.log('[C1 Desktop Tier Benchmark]', JSON.stringify(tierReport));

    // Detailed behavioral assertions on the live 4,466-book instance:
    // 1) Cross-group checking, switching external group, unchecking, clearing, cross-group search, and 0-residue hot switch to inline
    const check4466 = await cdp.evalFn(async () => {
        const prefix = '/scripts/extensions/third-party/worldbook-organizer/';
        const nf = await import(prefix + 'src/native-filter.js');
        const host = await import(prefix + 'src/host.js');
        const frame = () => new Promise((r) => requestAnimationFrame(r));
        const $ = window.jQuery;
        const globalSel = document.getElementById('world_info');
        const editorSel = document.getElementById('world_editor_select');
        const settings = host.getSettings();

        // Track listener delta across external interactions -> return to inline
        const active = new Map();
        for (const [idx, target] of [visualViewport, window, document].entries()) {
            if (!target) continue;
            const add = target.addEventListener.bind(target);
            const rem = target.removeEventListener.bind(target);
            const bucket = (type, opt) => {
                const key = `${idx}:${type}:${Boolean(opt === true || opt?.capture)}`;
                if (!active.has(key)) active.set(key, new Set());
                return active.get(key);
            };
            target.addEventListener = (t, f, opt) => {
                const b = bucket(t, opt);
                b.add(f);
                if (opt?.signal) opt.signal.addEventListener('abort', () => b.delete(f), { once: true });
                return add(t, f, opt);
            };
            target.removeEventListener = (t, f, opt) => {
                bucket(t, opt).delete(f);
                return rem(t, f, opt);
            };
        }
        const countListeners = () => [...active.values()].reduce((s, set) => s + set.size, 0);

        // Baseline in inline mode first
        settings.dropdownGroupFilterMode = 'inline';
        nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
        await frame();
        const inlineListenerCount = countListeners();
        const initialOptSnapshot = Array.from(globalSel.options, (o) => `${o.value}:${o.textContent}`);

        // Switch to external mode
        settings.dropdownGroupFilterMode = 'external';
        settings.externalGlobalGroupId = 'grp_1';
        settings.externalEditorGroupId = 'grp_2';
        nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
        await frame();

        // Open #world_info in grp_1 and select 2 books
        $(globalSel).select2('open');
        await frame();
        let dd = document.querySelector('.select2-dropdown');
        const grp1Rows = [...dd.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')];
        const bookA = grp1Rows[0].dataset.s2Text;
        const bookB = grp1Rows[1].dataset.s2Text;
        // WHY: multi-select stays open. The fixture toggles it closed on another open call.
        grp1Rows[0].click();
        await frame();
        dd = document.querySelector('.select2-dropdown');
        [...dd.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')]
            .find((li) => li.dataset.s2Text === bookB).click();
        await frame();

        // Switch external global group via floating popover to grp_4
        document.getElementById('wbo-ext-global-group-trigger').click();
        await frame();
        document.querySelector('.wbo-ext-group-popover [data-wbo-ext-gid="grp_4"]').click();
        await frame();

        // Open #world_info in grp_4: bookA & bookB MUST appear (active globals) alongside grp_4 books
        $(globalSel).select2('open');
        await frame();
        dd = document.querySelector('.select2-dropdown');
        const grp4Texts = [...dd.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')].map((li) => li.dataset.s2Text);
        const hasPreservedGlobalsInGrp4 = grp4Texts.includes(bookA) && grp4Texts.includes(bookB);
        const grp4NewRow = [...dd.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')]
            .find((li) => li.dataset.s2Text !== bookA && li.dataset.s2Text !== bookB);
        const bookC = grp4NewRow.dataset.s2Text;
        grp4NewRow.click();
        await frame();

        const selectedAfterCrossAdd = Array.from(globalSel.selectedOptions, (o) => o.textContent);

        // Search cross-group inside grp_4 for a book in grp_7
        const grp7Book = Object.entries(settings.assignments).find(([, gid]) => gid === 'grp_7')[0];
        dd = document.querySelector('.select2-dropdown');
        const sField = dd.querySelector('.select2-search__field');
        sField.value = grp7Book.slice(-4);
        sField.dispatchEvent(new Event('input', { bubbles: true }));
        await frame();
        const searchHitGlobal = [...dd.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')]
            .some((li) => li.dataset.s2Text === grp7Book);
        $(globalSel).select2('close');
        await frame();

        // Desktop editor cross-group search while externalEditorGroupId === 'grp_2'.
        // The retained lightweight host fixture predates Select2's trigger(query)
        // API; forward it to the fixture's original renderer when absent.
        const editorInstance = $(editorSel).data('select2');
        const needsQueryAdapter = typeof editorInstance.trigger !== 'function';
        const nativeAdd = EventTarget.prototype.addEventListener;
        let mockSearchListener;
        if (needsQueryAdapter) EventTarget.prototype.addEventListener = function(type, fn, opts) {
            if (type === 'input' && this.matches?.('.select2-search__field') && !(opts === true || opts?.capture) && !mockSearchListener) mockSearchListener = fn;
            return nativeAdd.call(this, type, fn, opts);
        };
        try { $(editorSel).select2('open'); }
        finally { EventTarget.prototype.addEventListener = nativeAdd; }
        await frame();
        dd = document.querySelector('.select2-dropdown');
        const edField = dd.querySelector('.select2-search__field');
        if (needsQueryAdapter) {
            if (!mockSearchListener) throw new Error('Mock Select2 query renderer not found');
            editorInstance.trigger = (type, params) => {
                if (type !== 'query') return;
                edField.value = params.term;
                mockSearchListener.call(edField, new Event('input'));
            };
        }
        edField.value = grp7Book.slice(-4);
        edField.dispatchEvent(new Event('input', { bubbles: true }));
        // R21 IME commits settled text after the shared 80ms debounce.
        for (let i = 0; i < 60 && ![...dd.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')].some(li => li.dataset.s2Text === grp7Book); i++) await frame();
        const searchHitEditor = [...dd.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')]
            .some((li) => li.dataset.s2Text === grp7Book);
        if (needsQueryAdapter) delete editorInstance.trigger;
        $(editorSel).select2('close');
        await frame();

        $(globalSel).select2('open');
        await frame();
        document.querySelector(`li[data-s2-text="${bookC}"]`).click();
        await frame();
        const afterUncheck = Array.from(globalSel.selectedOptions, o => o.textContent);
        $(globalSel).select2('close');
        await frame();

        // Clear all globals & verify 0 loss of <option> nodes or value mapping
        nf.setGlobalWorldsBatch([], { mode: 'replace' });
        await frame();
        const afterClearSelected = globalSel.selectedOptions.length;
        const finalOptSnapshot = Array.from(globalSel.options, (o) => `${o.value}:${o.textContent}`);
        const optionsIdentical = initialOptSnapshot.length === finalOptSnapshot.length
            && initialOptSnapshot.every((v, idx) => v === finalOptSnapshot[idx]);

        // Switch back to inline mode -> assert 0 external DOM and 0 listener leak
        settings.dropdownGroupFilterMode = 'inline';
        nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
        await frame();
        const leftoverExtDom = document.querySelectorAll('.wbo-ext-group-trigger, .wbo-ext-group-popover, .wbo-ext-group-host, .wbo-has-ext-group').length;
        const afterInlineListenerCount = countListeners();

        return {
            hasPreservedGlobalsInGrp4,
            selectedAfterCrossAdd, afterUncheck,
            expectedSelected: [bookA, bookB, bookC], expectedRemaining: [bookA, bookB],
            searchHitGlobal,
            searchHitEditor,
            afterClearSelected,
            optionsIdentical,
            leftoverExtDom,
            listenerDelta: afterInlineListenerCount - inlineListenerCount,
        };
    });

    assert.equal(check4466.hasPreservedGlobalsInGrp4, true, 'active globals remain visible across external groups');
    assert.deepEqual(check4466.selectedAfterCrossAdd.sort(), check4466.expectedSelected.sort(), 'cross-group multi-select preserves 100% of checked books');
    assert.deepEqual(check4466.afterUncheck.sort(), check4466.expectedRemaining.sort());
    assert.equal(check4466.searchHitGlobal, true, 'global Select2 search crosses all groups');
    assert.equal(check4466.searchHitEditor, true, 'editor Select2 search crosses all groups');
    assert.equal(check4466.afterClearSelected, 0);
    assert.equal(check4466.optionsIdentical, true, '#world_info <option> count, order, and value mapping stay 100% identical');
    assert.equal(check4466.leftoverExtDom, 0, '0 external DOM after switching back to inline');
    assert.equal(check4466.listenerDelta, 0, '0 listener residue after switching back to inline');
});

test('C1 mobile 360px narrow viewport layout & 4,466-book mobile picker external slice open (< 80ms)', { timeout: 60000 }, async (t) => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());

    const narrow360 = { name: '360x780', width: 360, height: 780, deviceScaleFactor: 2, mobile: true };
    const { seed } = makeTierSeed(4466, 'external');
    seed.extension_settings.worldbook_organizer.externalEditorGroupId = 'grp_2';
    await resetAndBoot(cdp, base, { query: 'mobile=1', viewport: narrow360, seed });

    await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-ext-editor-group-trigger') && document.getElementById('wbo-mobile-editor-trigger')));

    const mobileRes = await cdp.evalFn(async () => {
        const frame = () => new Promise((r) => requestAnimationFrame(r));
        document.getElementById('WorldInfo').classList.remove('closedDrawer');
        const prefix = '/scripts/extensions/third-party/worldbook-organizer/';
        const nf = await import(prefix + 'src/native-filter.js');
        const host = await import(prefix + 'src/host.js');
        nf.scheduleMobileEditorTriggerPlacement();
        await frame();
        await frame();

        const wi = document.getElementById('WorldInfo');
        const gTrig = document.getElementById('wbo-ext-global-group-trigger');
        const eTrig = document.getElementById('wbo-ext-editor-group-trigger');
        const mTrig = document.getElementById('wbo-mobile-editor-trigger');
        const eIcon = eTrig.querySelector('svg.wbo-ext-group-icon');
        const eRect = eTrig.getBoundingClientRect();
        const mRect = mTrig.getBoundingClientRect();
        const wiRect = wi.getBoundingClientRect();

        // Measure opening 4,466-book mobile editor picker in external mode
        const t0 = performance.now();
        mTrig.click();
        await frame();
        const openMs = +(performance.now() - t0).toFixed(2);
        const pop = document.querySelector('#wbo-mobile-picker-overlay .wbo-mp-popover');
        const pillsRow = pop?.querySelector('.wbo-mp-pills-row');
        const pillsHidden = Boolean(pillsRow?.hidden && !pillsRow.getClientRects().length);
        const initialRows = pop ? pop.querySelectorAll('.wbo-mp-row').length : -1;

        // Cross-group search inside mobile picker
        const settings = host.getSettings();
        const grp8Book = Object.entries(settings.assignments).find(([, gid]) => gid === 'grp_8')[0];
        const sInput = pop.querySelector('#wbo-mp-search');
        sInput.value = grp8Book.slice(-4);
        sInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 110));
        await frame();
        const mobileSearchHit = [...pop.querySelectorAll('[data-mp-world]')].some((el) => el.getAttribute('data-mp-world') === grp8Book);

        document.getElementById('wbo-mobile-picker-overlay').dispatchEvent(new Event('wbo:popover-close'));
        await frame();

        return {
            docScrollW: document.documentElement.scrollWidth,
            docClientW: document.documentElement.clientWidth,
            wiScrollW: wi.scrollWidth,
            wiClientW: wi.clientWidth,
            globalAriaHaspopup: gTrig.getAttribute('aria-haspopup'),
            editorAriaHaspopup: eTrig.getAttribute('aria-haspopup'),
            capsuleControls: gTrig.matches('button.is-capsule') && eTrig.matches('button.is-capsule[data-wbo-ext-placement="editor"]')
                && !eTrig.classList.contains('menu_button'),
            nativeSize: (() => {
                const peer = document.getElementById('world_import_button');
                const size = peer.getBoundingClientRect();
                return { width: size.width, height: size.height,
                    radiusMatches: getComputedStyle(eTrig).borderRadius === getComputedStyle(peer).borderRadius };
            })(),
            hasSvgIcon: Boolean(eIcon && eIcon.classList.contains('is-filled') && gTrig.querySelector('svg.wbo-ext-group-icon')),
            hasCornerDot: Boolean(eTrig.querySelector('.wbo-ext-group-dot') || gTrig.querySelector('.wbo-ext-group-dot')),
            hasLegacyLabel: Boolean(eTrig.querySelector('.wbo-ext-group-label') || gTrig.querySelector('.wbo-ext-group-label')),
            editorFiltered: eTrig.classList.contains('is-filtered'),
            editorAriaLabel: eTrig.getAttribute('aria-label') || '',
            eRect: { left: eRect.left, right: eRect.right, top: eRect.top, width: eRect.width, height: eRect.height },
            mRect: { left: mRect.left, right: mRect.right, top: mRect.top, width: mRect.width, height: mRect.height },
            wiRight: wiRect.right,
            openMs,
            pillsHidden,
            initialRows,
            mobileSearchHit,
        };
    });

    console.log('[C1 Mobile 360px & 4466 Picker]', JSON.stringify(mobileRes));
    assert.ok(mobileRes.docScrollW <= mobileRes.docClientW + 1, `360px viewport zero horizontal overflow (${mobileRes.docScrollW}/${mobileRes.docClientW})`);
    assert.ok(mobileRes.wiScrollW <= mobileRes.wiClientW + 1, `360px #WorldInfo zero overflow (${mobileRes.wiScrollW}/${mobileRes.wiClientW})`);
    assert.equal(mobileRes.globalAriaHaspopup, 'dialog');
    assert.equal(mobileRes.editorAriaHaspopup, 'dialog');
    assert.equal(mobileRes.capsuleControls, true, 'R24-28: independent native-semantic capsule buttons');
    assert.equal(mobileRes.hasSvgIcon, true, 'external triggers render adaptive filled/outline inline SVG icon');
    assert.equal(mobileRes.hasCornerDot, false, 'external triggers render zero corner dots');
    assert.equal(mobileRes.hasLegacyLabel, false, 'external triggers no longer render legacy .wbo-ext-group-label');
    assert.equal(mobileRes.editorFiltered, true, 'editor trigger marks .is-filtered for non-all group');
    assert.match(mobileRes.editorAriaLabel, /测试长名分组_2_后缀/, 'editor aria-label keeps full active group name');
    // R24-28 deliberately replaces the host-square control with a capsule.
    assert.equal(Math.round(mobileRes.eRect.height), 26);
    assert.ok(mobileRes.eRect.width >= 26 && mobileRes.eRect.width <= 96);
    assert.ok(mobileRes.mRect.width >= 115, JSON.stringify(mobileRes));
    assert.ok(Math.abs(mobileRes.eRect.top - mobileRes.mRect.top) <= 6, 'external trigger and mobile editor trigger stay on the same single line');
    assert.ok(mobileRes.mRect.right <= mobileRes.eRect.left + 1.5, 'external trigger does not overlap mobile editor trigger');
    assert.ok(mobileRes.eRect.right <= mobileRes.wiRight + 1, 'editor trigger stays unclipped inside 360px drawer');
    assert.ok(mobileRes.initialRows > 0 && mobileRes.initialRows < 426);
    assert.equal(mobileRes.pillsHidden, true, 'mobile-editor-picker hides .wbo-mp-pills-row in external mode');
    assert.ok(mobileRes.openMs < 80, `4,466-book mobile picker external open ${mobileRes.openMs}ms < 80ms`);
    assert.equal(mobileRes.mobileSearchHit, true, 'mobile-editor-picker search hits across all groups');
});

test('external → inline → external keeps four active globals, mappings, chips and host state without change', async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const { seed, names } = makeTierSeed(20);
    const active = names.slice(1, 5);
    seed.selected_world_info = [...active];
    seed.extension_settings.worldbook_organizer.externalGlobalGroupId = 'grp_2';
    await resetAndBoot(cdp, base, { viewport: VIEWPORTS.desktop, seed });
    await waitForCondition(cdp, () => !!document.getElementById('wbo-ext-global-group-trigger'));
    const states = await cdp.evalFn(async () => {
        const path = '/scripts/extensions/third-party/worldbook-organizer/';
        const nf = await import(path + 'src/native-filter.js');
        const settings = (await import(path + 'src/host.js')).getSettings();
        const host = await import('/scripts/world-info.js');
        const select = document.getElementById('world_info');
        let changes = 0;
        const count = () => changes++;
        select.addEventListener('change', count);
        const snapshot = () => ({
            external: !!document.getElementById('wbo-ext-global-group-trigger'),
            same: select === document.getElementById('world_info'),
            mapping: Array.from(select.options, o => [o.value, o.textContent]),
            selected: Array.from(select.selectedOptions, o => o.textContent).sort(),
            chips: Array.from(select.nextElementSibling.querySelectorAll('.select2-selection__choice'), el => el.title),
            mounted: [...host.selected_world_info].sort(),
            changes,
        });
        const results = [snapshot()];
        for (const mode of ['inline', 'external']) {
            settings.dropdownGroupFilterMode = mode;
            nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            results.push(snapshot());
        }
        select.removeEventListener('change', count);
        return results;
    });
    assert.equal(states[0].mapping.length, names.length);
    for (const [i, state] of states.entries()) {
        assert.deepEqual(state, { external: i !== 1, same: true, mapping: states[0].mapping,
            selected: active, chips: active, mounted: active, changes: 0 });
    }
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
});

test('R14 title placement, clone and fallback lifecycle, editor adjacency and measured widths', async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const { seed } = makeTierSeed(20, 'inline');
    await resetAndBoot(cdp, base, { query: 'mobile=1', viewport: VIEWPORTS.mobile, seed });
    for (const width of [320, 360, 390, 440]) {
        await cdp.setViewport({ ...VIEWPORTS.mobile, width });
        const result = await cdp.evalFn(async () => {
            const path = '/scripts/extensions/third-party/worldbook-organizer/src/';
            const nf = await import(path + 'native-filter.js');
            const settings = (await import(path + 'host.js')).getSettings();
            const q = s => document.querySelector(s);
            const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const sync = async mode => {
                settings.dropdownGroupFilterMode = mode;
                nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
                nf.scheduleMobileEditorTriggerPlacement();
                await frame();
            };
            q('#WorldInfo').classList.remove('closedDrawer');
            await sync('inline');
            const multi = q('#WIMultiSelector'), global = q('#world_info');
            const ed = q('#world_editor_select'), row = ed.parentElement;
            const rect = e => e.getBoundingClientRect();
            const original = q('#wbo-hdr-show-char');
            const mobile = q('#wbo-mobile-editor-trigger');
            const inlineWidth = rect(mobile).width;
            // Reproduce the old left slot with the same select, native shortcut, sibling controls and viewport.
            const old = document.createElement('button');
            old.className = 'menu_button menu_button_icon wbo-ext-group-trigger is-editor';
            row.insertBefore(old, ed);
            ed.classList.add('wbo-ext-paired-select');
            row.classList.add('wbo-ext-editor-host', 'wbo-ext-group-host');
            nf.scheduleMobileEditorTriggerPlacement();
            await frame();
            const oldWidth = rect(mobile).width;
            old.remove();
            const title = document.createElement('div');
            title.className = 'range-block-title';
            title.textContent = 'Global';
            multi.prepend(title);
            const clone = document.createElement('div');
            clone.innerHTML = '<select multiple id="world_info_copy"></select>';
            clone.firstElementChild.innerHTML = global.innerHTML;
            multi.after(clone);
            await sync('external');
            const g = q('#wbo-ext-global-group-trigger'), e = q('#wbo-ext-editor-group-trigger');
            const top = rect(g).top;
            const drift = [], selected = [];
            const hostNames = Array.from(global.options, o => o.textContent);
            for (const count of [0, 1, 6, 0]) {
                nf.setGlobalWorldsBatch(hostNames.slice(0, count), { mode: 'replace' });
                await frame();
                drift.push(rect(g).top - top);
                selected.push(global.selectedOptions.length);
            }
            const geometry = { width: innerWidth, inlineWidth, oldWidth, newWidth: rect(mobile).width, drift, selected,
                title: g.parentNode === title && !multi.classList.contains('wbo-has-ext-group')
                    && !global.classList.contains('wbo-ext-paired-select'),
                clone: !!clone.querySelector('.wbo-ext-group-trigger:not([id])') && document.querySelectorAll('#wbo-ext-global-group-trigger').length === 1,
                adjacent: ed.nextElementSibling === mobile && e.parentElement === q('#world_import_button').parentElement
                    && e.nextElementSibling === q('#world_import_button') && original.isConnected,
                overflow: Math.max(row.scrollWidth - row.clientWidth, multi.scrollWidth - multi.clientWidth,
                    document.documentElement.scrollWidth - document.documentElement.clientWidth),
                line: Math.abs(rect(e).top - rect(mobile).top), gap: rect(e).left - rect(mobile).right };
            title.remove();
            const label = document.createElement('label');
            label.htmlFor = 'world_info';
            multi.prepend(label);
            await sync('external');
            geometry.label = label.nextElementSibling === q('#wbo-ext-global-group-trigger') && !label.children.length;
            label.remove();
            const imp = q('#world_import_button');
            const next = imp.nextSibling;
            imp.remove();
            await sync('external');
            geometry.fallback = q('#wbo-ext-global-group-trigger').nextElementSibling === global
                && ed.nextElementSibling === mobile && e.isConnected && !!q('#wbo-hdr-show-char');
            row.insertBefore(imp, next);
            clone.remove();
            geometry.clean = [];
            for (let i = 0; i < 3; i++) {
                await sync('external');
                q('#wbo-ext-global-group-trigger').click();
                await sync('inline');
                geometry.clean.push(!!q('#wbo-hdr-show-char') && !q('.wbo-ext-group-trigger, .wbo-ext-group-host, .wbo-ext-title-host, .wbo-ext-paired-select, .wbo-has-ext-group, .wbo-ext-group-popover'));
            }
            return geometry;
        });
        t.diagnostic(JSON.stringify(result));
        assert.equal(result.width, width);
        assert.deepEqual(result.selected, [0, 1, 6, 0]);
        assert.ok(result.title && result.clone && result.adjacent && result.label && result.fallback);
        assert.ok(result.newWidth >= Math.min(120, result.inlineWidth) && result.line <= 6 && result.gap >= -1,
            `viewport ${width}: editor remains readable (${result.newWidth}px) alongside independent capsule and character control: ${JSON.stringify(result)}`);
        assert.ok(result.overflow <= 1 && result.drift.every(d => Math.abs(d) < 1));
        assert.deepEqual(result.clean, [true, true, true]);
    }
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    assert.deepEqual(cdp.getErrors().consoleErrors, []);
});

test('R14 gestures, IME search, scoped character preview and drawer replacement', async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const { seed, names } = makeTierSeed(20);
    Object.assign(seed.extension_settings.worldbook_organizer, {
        editorHiddenGroupsFollowGlobal: false, globalHiddenGroupIds: ['grp_2'], editorHiddenGroupIds: ['grp_3'],
        externalGlobalGroupId: '__all__', externalEditorGroupId: '__all__', pinCurrentChatCharBookInEditor: false,
    });
    await resetAndBoot(cdp, base, { query: 'mobile=1', viewport: VIEWPORTS.mobile, seed });
    const state = await cdp.evalFn(async names => {
        const path = '/scripts/extensions/third-party/worldbook-organizer/src/';
        const nf = await import(path + 'native-filter.js');
        const settings = (await import(path + 'host.js')).getSettings();
        const sync = () => nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
        const q = s => document.querySelector(s);
        q('#WorldInfo').classList.remove('closedDrawer');
        const editor = () => q('#wbo-ext-editor-group-trigger');
        const global = () => q('#wbo-ext-global-group-trigger');
        const menu = () => q('.wbo-ext-group-popover');
        const quick = () => q('#wbo-quick-exclude-backdrop');
        const charButton = () => q('#wbo-hdr-show-char');
        const press = type => (charButton() || editor()).dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', button: 0 }));
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const context = () => (charButton() || editor()).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const result = {};
        context();
        for (let i = 0; i < 100 && !quick(); i++) await wait(20);
        result.context = !!quick() && !menu();
        if (!quick()) throw new Error('Standalone character shortcut failed to open lazy quick hub');
        quick().click();
        await wait(80);
        for (const event of ['pointerup', 'pointercancel', 'scroll']) {
            press('pointerdown');
            if (event === 'scroll') document.dispatchEvent(new Event('scroll'));
            else press(event);
        }
        await wait(460);
        result.cancelled = !quick();
        press('pointerdown');
        await wait(460);
        const long = quick();
        press('pointerup');
        context();
        charButton().click();
        result.long = !!long && quick() === long && !menu();
        quick().click();
        await wait(80);
        press('pointerdown');
        press('pointerup');
        editor().click();
        const search = q('.wbo-ext-group-search');
        result.search = !!search && !search.parentElement.hidden && document.activeElement !== search;
        search.focus({ preventScroll: true });
        search.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        search.value = '分组_2_';
        search.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
        window.dispatchEvent(new Event('resize'));
        visualViewport.dispatchEvent(new Event('resize'));
        result.composing = search.isConnected && document.activeElement === search && !!q('[data-wbo-ext-gid="grp_1"]');
        search.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
        for (let i = 0; i < 60 && q('[data-wbo-ext-gid="grp_1"]'); i++) await wait(20);
        result.filtered = document.activeElement === search && !q('[data-wbo-ext-gid="grp_1"]') && !!q('[data-wbo-ext-gid="grp_2"]');
        escape();
        const all = () => Number(q('[data-wbo-ext-gid="__all__"] .wbo-ext-group-opt-count').textContent);
        const toggle = () => q('[data-ext-action="character"]').click();
        const has = (id, index) => Array.from(q(id).options).some(o => o.textContent === names[index]);
        global().click();
        result.counts = [all()];
        toggle();
        result.counts.push(all());
        toggle();
        result.counts.push(all());
        toggle();
        result.excluded = !has('#world_info', 0) && !has('#world_info', 1) && has('#world_editor_select', 0);
        q('[data-wbo-ext-gid="__char__"]').click();
        result.preview = has('#world_info', 0) && !has('#world_info', 1) && settings.globalHiddenGroupIds.includes('__char__');
        q('#world_info + .wbo-popup-select-trigger').click();
        await wait(90);
        const list = q('#wbo-pop-list');
        result.globalPreview = list.textContent.includes(names[0]) && !list.textContent.includes(names[1]);
        list.closest('.wbo-mp-backdrop').dispatchEvent(new Event('wbo:popover-close'));
        global().click();
        q('[data-wbo-ext-gid="__all__"]').click();
        result.restored = !has('#world_info', 0);
        settings.editorHiddenGroupsFollowGlobal = true;
        sync();
        editor().click();
        result.locked = q('[data-ext-action="character"]').disabled && !q('[data-ext-action="manage"]').disabled;
        q('[data-ext-action="manage"]').click();
        result.locked &&= q('[data-ext-visibility]').disabled && q('[data-ext-action="copy"]').disabled;
        q('[data-ext-action="back"]').click();
        q('[data-wbo-ext-gid="__char__"]').click();
        q('#wbo-mobile-editor-trigger').click();
        await wait(90);
        result.editorPreview = !!q('[data-mp-world="' + names[0] + '"]') && !has('#world_info', 0);
        q('#wbo-mobile-picker-overlay').dispatchEvent(new Event('wbo:popover-close'));
        editor().click();
        q('[data-wbo-ext-gid="__all__"]').click();
        settings.editorHiddenGroupsFollowGlobal = false;
        sync();
        result.snapshot = settings.editorHiddenGroupIds.slice();
        const old = editor(), oldChar = charButton();
        press('pointerdown');
        const row = old.parentElement;
        const rebuilt = row.cloneNode(true);
        rebuilt.querySelector('.wbo-ext-group-trigger').remove();
        row.replaceWith(rebuilt);
        // R24 separates the character shortcut from the editor capsule;
        // exercise replacement of both owners, including a cloned id.
        if (oldChar.isConnected) oldChar.replaceWith(oldChar.cloneNode(true));
        sync();
        await wait(460);
        result.rebuilt = !quick() && !old.isConnected && !oldChar.isConnected && editor() !== old
            && editor().nextElementSibling === q('#world_import_button');
        settings.nativeCharTogglePosition = 'hidden';
        settings.showNativeCharToggleBtn = false;
        sync();
        context();
        press('pointerdown');
        await wait(460);
        result.disabled = !quick() && !q('#wbo-hdr-show-char');
        editor().click();
        result.independent = !!menu();
        settings.dropdownGroupFilterMode = 'inline';
        sync();
        result.off = !q('#wbo-hdr-show-char') && !editor() && !menu();
        return result;
    }, names);
    t.diagnostic(JSON.stringify(state));
    assert.deepEqual(state, { context: true, cancelled: true, long: true, search: true, composing: true, filtered: true,
        counts: [18, 17, 18], excluded: true, preview: true, globalPreview: true, restored: true, locked: true, editorPreview: true,
        snapshot: ['grp_3'], rebuilt: true, disabled: true, independent: true, off: true });
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    assert.deepEqual(cdp.getErrors().consoleErrors, []);
});

test('R15 D1 browser verification: split quick actions, native toolbar alignment, 440px non-wrap, Medusa/light tokens, mini-switch, and mobile 16px search', async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const { seed } = makeTierSeed(20);
    Object.assign(seed.extension_settings.worldbook_organizer, {
        nativeQuickActionsMode: 'split', showNativeComboBtn: true, showNativeExcludeBtn: true,
        showNativeEntrySearchBtn: true, showNativeTokenBtn: true,
        externalGlobalGroupId: 'grp_1',
        externalEditorGroupId: 'grp_1',
        editorHiddenGroupsFollowGlobal: false,
    });
    for (const width of [360, 390, 440, 1280]) {
        await resetAndBoot(cdp, base, { query: width <= 680 ? 'mobile=1' : '', viewport: { width, height: 844 }, seed });
        const res = await cdp.evalFn(async (vw) => {
            const q = s => document.querySelector(s);
            const rect = el => el.getBoundingClientRect();
            q('#WorldInfo').classList.remove('closedDrawer');
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const qa = q('#wbo-wi-quick-actions');
            const qaBtns = qa ? [...qa.querySelectorAll('.wbo-wi-quick-btn')] : [];
            const qaSpansVisible = qaBtns.some(b => getComputedStyle(b.querySelector('span')).display !== 'none');
            const qaSingleRow = qaBtns.length > 0 && qaBtns.every(b => Math.abs(rect(b).top - rect(qaBtns[0]).top) <= 2);
            const edTrig = q('#wbo-ext-editor-group-trigger');
            const imp = q('#world_import_button');
            // WHY: The minimal host fixture omits delete. Exercise a real sibling at the native button size.
            if (vw === 440 && !q('#world_popup_delete')) {
                const button = imp.cloneNode(false);
                button.id = 'world_popup_delete';
                button.textContent = '删除';
                imp.after(button);
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            }
            const del = q('#world_popup_delete');
            const mobileSel = q('#wbo-mobile-editor-trigger') || q('#world_editor_select');
            const edHeightDiff = edTrig && imp ? Math.abs(rect(edTrig).height - rect(imp).height) : 0;
            const delWrapped = del && imp ? Math.abs(rect(del).top - rect(imp).top) > 6 : false;
            const selWidth = mobileSel ? rect(mobileSel).width : 0;
            // Open popover and verify mini-switch & section title
            edTrig?.click();
            await new Promise(r => requestAnimationFrame(r));
            const pop = q('.wbo-ext-group-popover');
            const hasSectionTitle = Boolean(pop?.querySelector('.wbo-ext-group-section-title'));
            const charBtn = pop?.querySelector('[data-ext-action="character"]');
            const hasCharSwitch = Boolean(charBtn?.querySelector('.wbo-mini-switch'));
            pop?.querySelector('[data-ext-action="manage"]')?.click();
            const visBtn = pop?.querySelector('[data-ext-visibility="grp_1"]');
            const beforeChecked = visBtn?.getAttribute('aria-checked');
            const hasAmbiguousShow = Boolean(visBtn?.textContent?.includes('显示'));
            visBtn?.click();
            const afterChecked = visBtn?.getAttribute('aria-checked');
            // WHY: immediate edits persist across viewports. Restore the fixture before the next width.
            visBtn.click();
            if (visBtn.getAttribute('aria-checked') !== beforeChecked) throw Error('visibility restore');
            pop?.querySelector('[data-ext-action="back"]')?.click();
            return {
                vw,
                isSplit: qa?.classList.contains('is-split') && qaBtns.length === 4,
                qaSingleRow,
                qaSpansVisible,
                edTag: edTrig?.tagName || '',
                edHeightDiff,
                delWrapped,
                selWidth,
                hasSectionTitle,
                hasCharSwitch,
                hasAmbiguousShow,
                beforeChecked,
                afterChecked,
            };
        }, width);
        assert.equal(res.isSplit, true);
        assert.equal(res.edTag, 'BUTTON');
        assert.equal(Math.round(await cdp.evalFn(() => document.querySelector('#wbo-ext-editor-group-trigger').getBoundingClientRect().height)), 26, `viewport ${width}: editor capsule height`);
        assert.ok(res.hasSectionTitle && res.hasCharSwitch && !res.hasAmbiguousShow);
        assert.equal(res.beforeChecked, 'true');
        assert.equal(res.afterChecked, 'false');
        if (width <= 440) {
            assert.ok(!res.qaSpansVisible && res.qaSingleRow, `viewport ${width}: split quick actions icon-only single row`);
        } else {
            assert.ok(res.qaSpansVisible, `viewport ${width}: wide screen restores quick action labels`);
        }
        if (width === 440) {
            assert.ok(!res.delWrapped, '440px: delete button stays on row 1');
            assert.ok(res.selWidth >= 120, `440px: editor book-name width (${res.selWidth}) >= 120px`);
        }
    }
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    assert.deepEqual(cdp.getErrors().consoleErrors, []);
});

test('R15 touch-only external controls compensate once, separate list scroll and accept a new same-key click', async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const { seed } = makeTierSeed(100);
    Object.assign(seed.extension_settings.worldbook_organizer, {
        editorHiddenGroupIds: ['grp_9'], externalEditorGroupId: '__all__', editorHiddenGroupsFollowGlobal: false,
    });
    await resetAndBoot(cdp, base, { query: 'mobile=1', viewport: VIEWPORTS.mobile, seed });
    const result = await cdp.evalFn(async () => {
        const q = s => document.querySelector(s);
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        q('#WorldInfo').classList.remove('closedDrawer');
        const trigger = q('#wbo-ext-editor-group-trigger');
        trigger.click();
        await frame();
        const list = q('.wbo-ext-group-list');
        const action = name => q('[data-ext-action="' + name + '"]');
        const vis = () => q('[data-ext-visibility="grp_1"]');
        const checked = el => el.getAttribute('aria-checked') === 'true' && el.querySelector('.wbo-mini-switch').classList.contains('is-on');
        let id = 50;
        async function tap(button, { native = false, delayed = false, scroll = false } = {}) {
            if (list.contains(button)) {
                const delta = button.getBoundingClientRect().top - list.getBoundingClientRect().top;
                if (delta < 0 || delta + button.offsetHeight > list.clientHeight) list.scrollTop += delta - 12;
            }
            await frame();
            const rect = (button.querySelector('.wbo-mini-switch') || button).getBoundingClientRect();
            const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
            const hit = document.elementFromPoint(x, y);
            if (!button.contains(hit)) throw Error('Not hittable: ' + button.outerHTML.slice(0, 130));
            const init = { pointerId: ++id, pointerType: 'touch', clientX: x, clientY: y, isPrimary: true, bubbles: true };
            hit.dispatchEvent(new PointerEvent('pointerdown', init));
            await wait(18);
            if (scroll) {
                const before = list.scrollTop;
                list.scrollTop += before > 30 ? -24 : 24;
                if (Math.abs(list.scrollTop - before) < 12) throw Error('Expected actual list scroll');
                list.dispatchEvent(new Event('scroll'));
            }
            hit.dispatchEvent(new PointerEvent('pointerup', init));
            const click = () => button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: x, clientY: y }));
            if (native) click();
            await wait(105);
            if (delayed) click();
        }
        const state = {};
        await tap(action('character'), { delayed: true });
        state.character = !checked(action('character'));
        await tap(action('fold'));
        state.folded = action('fold').getAttribute('aria-expanded');
        await tap(action('manage'), { scroll: true, delayed: true });
        state.manage = !!vis() && !action('back').closest('.wbo-ext-manage-head').hidden;
        await tap(vis(), { scroll: true, native: true });
        state.scrolled = checked(vis());
        await tap(vis());
        state.first = checked(vis());
        await tap(vis(), { native: true });
        state.second = checked(vis());
        await tap(vis(), { delayed: true });
        state.third = checked(vis());
        await tap(action('back'));
        state.back = !q('[data-wbo-ext-gid="grp_1"]');
        await tap(action('manage'));
        await tap(vis());
        await tap(vis(), { native: true });
        await tap(action('back'), { delayed: true });
        state.done = !vis() && !q('[data-wbo-ext-gid="grp_1"]') && action('manage').textContent.includes('管理显隐');
        await tap(action('character'));
        state.off = checked(action('character'));
        await tap(q('[data-wbo-ext-gid="grp_2"]'));
        state.selected = !q('.wbo-ext-group-popover') && trigger.dataset.wboExtGroupId === 'grp_2';
        return state;
    });
    assert.deepEqual(result, { character: true, folded: 'true', manage: true, scrolled: true, first: false,
        second: true, third: false, back: true, done: true, off: true, selected: true });
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    assert.deepEqual(cdp.getErrors().consoleErrors, []);
});

test('R15 keyboard activation and desktop quick hide share the external dispatcher', async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const { seed } = makeTierSeed(50);
    seed.extension_settings.worldbook_organizer.editorHiddenGroupsFollowGlobal = false;
    await resetAndBoot(cdp, base, { viewport: VIEWPORTS.desktop, seed });
    await cdp.evalFn(() => document.getElementById('WorldInfo').classList.remove('closedDrawer'));
    async function key(selector, key, code, windowsVirtualKeyCode) {
        await cdp.evalFn(s => document.querySelector(s).focus({ preventScroll: true }), selector);
        for (const type of ['keyDown', 'keyUp']) {
            const text = type === 'keyDown' ? (key === 'Enter' ? '\r' : key) : '';
            await cdp.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, text });
        }
    }
    await key('#wbo-ext-editor-group-trigger', ' ', 'Space', 32);
    await waitForCondition(cdp, () => !!document.querySelector('[data-ext-action="manage"]'));
    await key('[data-ext-action="manage"]', 'Enter', 'Enter', 13);
    await waitForCondition(cdp, () => !!document.querySelector('[data-ext-visibility]'));
    await key('[data-ext-action="back"]', ' ', 'Space', 32);
    await waitForCondition(cdp, () => !!document.querySelector('[data-ext-quick-hide="grp_2"]'));
    assert.ok(await cdp.evalFn(() => {
        const hide = document.querySelector('[data-ext-quick-hide="grp_2"]');
        hide.querySelector('svg').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
        return !!document.querySelector('.wbo-ext-group-popover') && !document.querySelector('[data-wbo-ext-gid="grp_2"]')
            && !!document.querySelector('[data-ext-action="fold"]');
    }));
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    assert.deepEqual(cdp.getErrors().consoleErrors, []);
});

test('R16 management unlocks follow, inverts outside search, confirms copy, undoes and repairs stale icons', async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const { seed } = makeTierSeed(100);
    Object.assign(seed.extension_settings.worldbook_organizer, {
        editorHiddenGroupsFollowGlobal:true,editorHiddenGroupIds:['grp_3'],globalHiddenGroupIds:['grp_4'],
        externalEditorGroupId:'__all__',
    });
    await resetAndBoot(cdp, base, {query:'mobile=1',viewport:VIEWPORTS.mobile,seed});
    const result = await cdp.evalFn(async () => {
        const path = '/scripts/extensions/third-party/worldbook-organizer/src/';
        const settings = (await import(path + 'host.js')).getSettings();
        const q = s => document.querySelector(s);
        const press = id => q('[data-ext-action="'+id+'"]').click();
        q('#WorldInfo').classList.remove('closedDrawer');
        const trigger = q('#wbo-ext-editor-group-trigger');
        trigger.click();
        press('manage');
        const locked = q('[data-ext-visibility]').dataset.extVisibility === '__char__'
            && q('[data-ext-action="invert"]').disabled;
        press('follow');
        const restored = !settings.editorHiddenGroupsFollowGlobal && settings.editorHiddenGroupIds.join() === 'grp_3';
        const search = q('.wbo-ext-group-search');
        search.value = '分组_1_';
        search.dispatchEvent(new Event('input'));
        press('invert');
        const inverted = settings.editorHiddenGroupIds.includes('grp_8') && settings.editorHiddenGroupIds.includes('__char__')
            && !settings.editorHiddenGroupIds.includes('grp_3') && !settings.editorHiddenGroupIds.includes('__all__');
        press('undo');
        press('copy');
        const protectedSide = settings.globalHiddenGroupIds.join() === 'grp_4';
        press('copy');
        const copied = settings.globalHiddenGroupIds.join() === 'grp_3';
        press('undo');
        const undone = settings.globalHiddenGroupIds.join() === 'grp_4' && search.isConnected;
        press('back');
        q('[data-wbo-ext-gid="grp_1"]').click();
        const selected = trigger.classList.contains('is-filtered') && !!trigger.querySelector('.is-filled');
        trigger.querySelector('.is-filled').classList.replace('is-filled','is-outline');
        trigger.click();
        q('[data-wbo-ext-gid="grp_1"]').click();
        const repaired = !!trigger.querySelector('.wbo-ext-group-icon.is-filled');
        trigger.click();
        q('[data-wbo-ext-gid="__all__"]').click();
        const cleared = !trigger.classList.contains('is-filtered') && !!trigger.querySelector('.is-outline');
        return {locked,restored,inverted,protectedSide,copied,undone,selected,repaired,cleared};
    });
    assert.deepEqual(result,{locked:true,restored:true,inverted:true,protectedSide:true,copied:true,undone:true,selected:true,repaired:true,cleared:true});
    assert.deepEqual(cdp.getErrors().runtimeErrors,[]);
});
