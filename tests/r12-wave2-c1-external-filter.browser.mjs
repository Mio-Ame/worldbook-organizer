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
                const rows = dd ? dd.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)').length : -1;
                const bars = dd ? dd.querySelectorAll('.wbo-dd-filter-bar').length : -1;
                $(editorSel).select2('close');
                await frame();
                return { ms, rows, bars };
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
        assert.equal(metrics.inlineSingleEditor.rows, metrics.extEditor.rows);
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

        // Desktop editor cross-group search while externalEditorGroupId === 'grp_2'
        $(editorSel).select2('open');
        await frame();
        dd = document.querySelector('.select2-dropdown');
        const edField = dd.querySelector('.select2-search__field');
        edField.value = grp7Book.slice(-4);
        edField.dispatchEvent(new Event('input', { bubbles: true }));
        await frame();
        const searchHitEditor = [...dd.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')]
            .some((li) => li.dataset.s2Text === grp7Book);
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
            hasHostClasses: gTrig.classList.contains('menu_button') && gTrig.classList.contains('menu_button_icon')
                && eTrig.classList.contains('menu_button') && eTrig.classList.contains('menu_button_icon'),
            hasSvgIcon: Boolean(eIcon && gTrig.querySelector('svg.wbo-ext-group-icon')),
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
    assert.equal(mobileRes.globalAriaHaspopup, 'listbox');
    assert.equal(mobileRes.editorAriaHaspopup, 'listbox');
    assert.equal(mobileRes.hasHostClasses, true, 'external triggers carry host .menu_button.menu_button_icon classes');
    assert.equal(mobileRes.hasSvgIcon, true, 'external triggers render inline SVG icon');
    assert.equal(mobileRes.hasLegacyLabel, false, 'external triggers no longer render inline group name text');
    assert.equal(mobileRes.editorFiltered, true, 'editor trigger marks .is-filtered for non-all group');
    assert.match(mobileRes.editorAriaLabel, /测试长名分组_2_后缀/, 'editor aria-label keeps full active group name');
    assert.ok(mobileRes.eRect.width >= 36 && mobileRes.eRect.height >= 36, `mobile trigger hit area >= 36x36 (${mobileRes.eRect.width}x${mobileRes.eRect.height})`);
    assert.ok(Math.abs(mobileRes.eRect.top - mobileRes.mRect.top) <= 6, 'external trigger and mobile editor trigger stay on the same single line');
    assert.ok(mobileRes.eRect.right <= mobileRes.mRect.left + 1.5, 'external trigger does not overlap mobile editor trigger');
    assert.ok(mobileRes.mRect.right <= mobileRes.wiRight + 1, 'editor trigger stays unclipped inside 360px drawer');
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
