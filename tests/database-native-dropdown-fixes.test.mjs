import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clone = (value) => JSON.parse(JSON.stringify(value));

function installNativeDomShims() {
    globalThis.HTMLElement.prototype.replaceChildren = function (...nodes) {
        this.textContent = '';
        for (const node of nodes) this.appendChild(node);
    };
    Object.defineProperty(globalThis.HTMLElement.prototype, 'lastElementChild', {
        get() { return this.children.at(-1) || null; },
        configurable: true,
    });
}

function createNativeFixture(dom, { worldbook, bookConfig }) {
    const editorSelect = dom.doc.createElement('select');
    editorSelect.id = 'world_editor_select';
    const option = dom.doc.createElement('option');
    option.value = '0';
    option.textContent = 'DatabaseBook';
    option.selected = true;
    editorSelect.appendChild(option);
    const listEl = dom.doc.createElement('div');
    listEl.id = 'world_popup_entries_list';
    for (const [uid, entry] of Object.entries(worldbook.entries)) {
        const row = dom.doc.createElement('div');
        row.className = 'world_entry';
        row.setAttribute('uid', uid);
        const handle = dom.doc.createElement('span');
        handle.className = 'drag-handle';
        const title = dom.doc.createElement('textarea');
        title.setAttribute('name', 'comment');
        title.value = entry.comment;
        row.append(handle, title);
        listEl.appendChild(row);
    }
    dom.doc.body.append(editorSelect, listEl);
    return { editorSelect, listEl };
}

function installNativeGlobals({ worldbook, bookConfig, dom }) {
    const extensionSettings = {
        worldbook_entry_groups: {
            enableNativeGrouping: true,
            showNativeEntryBtn: true,
            databaseAutoGroupingEnabled: true,
            books: { DatabaseBook: bookConfig },
        },
    };
    const ctx = {
        extensionSettings,
        saveSettingsDebounced: () => {},
        getWorldInfoNames: () => ['DatabaseBook'],
        world_names: ['DatabaseBook'],
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.AutoCardUpdaterAPI = {
        exportTableAsJson: () => ({}), importTableAsJson: async () => true,
        updateCell: async () => true, syncWorldbookEntries: async () => true,
    };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('/api/worldinfo/get')) return { ok: true, status: 200, json: async () => clone(worldbook) };
        if (String(url).includes('/api/worldinfo/edit')) {
            Object.assign(worldbook, clone(JSON.parse(init.body).data));
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    return { ctx, extensionSettings };
}

async function syncNativeDrawer(egPanel) {
    await egPanel.syncAllNativeEntryPoints();
    await wait(90);
    await egPanel.syncAllNativeEntryPoints();
}

test('native drawer renders database readonly groups even with zero custom groups and refreshes with the setting', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    installNativeDomShims();
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevApi = globalThis.AutoCardUpdaterAPI;
    const prevCancelRAF = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = () => {};
    const egHost = await import('../src/entry-groups/host.js');
    const egPanel = await import('../src/entry-groups/panel.js');
    const egNativeView = await import('../src/entry-groups/native-view.js');
    const worldbook = {
        entries: {
            0: { uid: 0, comment: '普通设定', content: 'ordinary', disable: false, displayIndex: 0 },
            7: { uid: 7, comment: 'ACU-[scope]-总结条目1', content: 'summary row', disable: false, displayIndex: 1 },
            8: { uid: 8, comment: 'TavernDB-ACU-MemoryStart', content: 'control row', disable: false, displayIndex: 2 },
            9: { uid: 9, comment: 'ACU-[scope]-总结条目1 <!-- ACU_AGENT_WORLDBOOK_TAKEOVER_META_START -->', content: 'agent row', disable: false, displayIndex: 3 },
        },
    };
    const bookConfig = { databaseAutoGrouping: true, groups: [], assignments: {} };
    const { listEl } = createNativeFixture(dom, { worldbook, bookConfig });
    const { extensionSettings } = installNativeGlobals({ worldbook, bookConfig, dom });
    try {
        egHost.setNativeGroupingRequested(true);
        egPanel.bindPanelCallbacks({ getWorldNames: () => ['DatabaseBook'], refreshWorldList: async () => {}, openHostEditor: async () => {} });
        await syncNativeDrawer(egPanel);

        const derivedHeadings = [...listEl.querySelectorAll('.weg-native-group-heading.weg-native-db-derived')];
        assert.deepEqual(derivedHeadings.map((head) => head.getAttribute('data-weg-db-section')).sort(), ['db-control', 'db-summary']);
        assert.equal(derivedHeadings.every((head) => head.getAttribute('aria-readonly') === 'true'), true);
        assert.equal(derivedHeadings.every((head) => head.querySelector('.weg-native-db-readonly-badge')?.textContent === '只读'), true);
        assert.equal(derivedHeadings.every((head) => !head.querySelector('.weg-native-group-switch') && !head.querySelector('.weg-native-group-undo')), true);
        assert.equal(derivedHeadings.every((head) => head.querySelector('.weg-native-group-disclosure')?.getAttribute('aria-expanded') === 'false'), true,
            'derived database groups start collapsed');
        for (const head of derivedHeadings) {
            const disclosure = head.querySelector('.weg-native-group-disclosure');
            assert.equal(disclosure?.querySelector('.weg-native-group-count')?.textContent, '(1)');
            assert.equal(head.children[head.children.length - 1]?.className, 'weg-native-db-readonly-badge',
                'the rightmost heading child is the readonly badge');
        }

        const row0 = listEl.querySelector('.world_entry[uid="0"]');
        const row7 = listEl.querySelector('.world_entry[uid="7"]');
        const row8 = listEl.querySelector('.world_entry[uid="8"]');
        const row9 = listEl.querySelector('.world_entry[uid="9"]');
        assert.equal(row7.getAttribute('data-weg-native-derived-member'), '1');
        assert.equal(row8.getAttribute('data-weg-native-derived-member'), '1');
        assert.equal(row7.getAttribute('data-weg-db-readonly'), '1');
        assert.equal(row8.getAttribute('data-weg-db-readonly'), '1');
        assert.equal(row7.classList.contains('weg-native-group-collapsed'), true);
        assert.equal(row8.classList.contains('weg-native-group-collapsed'), true);
        assert.equal(row9.getAttribute('data-weg-native-derived-member'), null, 'Agent takeover entry stays outside database groups');
        assert.equal(row9.getAttribute('data-weg-db-readonly'), null);
        assert.equal(row0.getAttribute('data-weg-native-derived-member'), null);
        const order = (node) => Number(node.style.getPropertyValue('--weg-native-order'));
        assert.ok(order(derivedHeadings[0]) > order(row0), 'derived database groups render below ordinary top-level rows');
        assert.ok(Math.min(...derivedHeadings.map(order)) > Math.max(order(row0), order(row9)));

        const summaryHeading = derivedHeadings.find((head) => head.getAttribute('data-weg-db-section') === 'db-summary');
        const disclosure = summaryHeading.querySelector('.weg-native-group-disclosure');
        assert.equal(disclosure.getAttribute('aria-expanded'), 'false');
        disclosure.click();
        assert.equal(row7.classList.contains('weg-native-group-collapsed'), false);
        assert.equal(summaryHeading.querySelector('.weg-native-group-disclosure').getAttribute('aria-expanded'), 'true');
        await egPanel.syncAllNativeEntryPoints();
        assert.equal(row7.classList.contains('weg-native-group-collapsed'), false, 'manual expansion survives native drawer refresh');
        assert.equal(summaryHeading.querySelector('.weg-native-group-disclosure').getAttribute('aria-expanded'), 'true');
        summaryHeading.querySelector('.weg-native-group-disclosure').click();
        assert.equal(row7.classList.contains('weg-native-group-collapsed'), true);
        assert.equal(summaryHeading.querySelector('.weg-native-group-disclosure').getAttribute('aria-expanded'), 'false');

        extensionSettings.worldbook_entry_groups.books.DatabaseBook.databaseAutoGrouping = false;
        await egPanel.syncAllNativeEntryPoints();
        assert.equal(listEl.querySelectorAll('.weg-native-group-heading.weg-native-db-derived').length, 0, 'disabling database grouping clears derived folders');
        extensionSettings.worldbook_entry_groups.books.DatabaseBook.databaseAutoGrouping = true;
        await egPanel.syncAllNativeEntryPoints();
        assert.equal(listEl.querySelectorAll('.weg-native-group-heading.weg-native-db-derived').length, 2, 're-enabling database grouping restores derived folders');
    } finally {
        egHost.setNativeGroupingRequested(false);
        egNativeView.removeNativeEntryGroups();
        egPanel.teardownPanels();
        egPanel.bindPanelCallbacks(null);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        if (prevApi === undefined) delete globalThis.AutoCardUpdaterAPI; else globalThis.AutoCardUpdaterAPI = prevApi;
        if (prevCancelRAF === undefined) delete globalThis.cancelAnimationFrame; else globalThis.cancelAnimationFrame = prevCancelRAF;
        dom.restore();
    }
});

test('native derived database folders stay at the bottom and never override manual groups or move Agent entries', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    installNativeDomShims();
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevApi = globalThis.AutoCardUpdaterAPI;
    const prevCancelRAF = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = () => {};
    const egHost = await import('../src/entry-groups/host.js');
    const egPanel = await import('../src/entry-groups/panel.js');
    const egNativeView = await import('../src/entry-groups/native-view.js');
    const worldbook = {
        entries: {
            0: { uid: 0, comment: '手工组普通条目', content: 'manual', disable: false, displayIndex: 0 },
            10: { uid: 10, comment: '未分组普通条目', content: 'top level', disable: false, displayIndex: 1 },
            7: { uid: 7, comment: 'ACU-[scope]-总结条目1', content: 'summary row', disable: false, displayIndex: 2 },
            8: { uid: 8, comment: 'TavernDB-ACU-MemoryStart', content: 'manual db control', disable: false, displayIndex: 3 },
            9: { uid: 9, comment: 'ACU-[scope]-总结条目2 <!-- ACU_SKILL_META_START -->', content: 'agent row', disable: false, displayIndex: 4 },
        },
    };
    const bookConfig = {
        databaseAutoGrouping: true,
        groups: [{ id: 'g1', name: '手工组', mode: 'normal' }],
        assignments: { 0: 'g1', 8: 'g1' },
    };
    const { listEl } = createNativeFixture(dom, { worldbook, bookConfig });
    installNativeGlobals({ worldbook, bookConfig, dom });
    try {
        egHost.setNativeGroupingRequested(true);
        egPanel.bindPanelCallbacks({ getWorldNames: () => ['DatabaseBook'], refreshWorldList: async () => {}, openHostEditor: async () => {} });
        await syncNativeDrawer(egPanel);

        const manualHeading = listEl.querySelector('.weg-native-group-heading[data-group-id="g1"]');
        assert.ok(manualHeading);
        assert.equal(manualHeading.classList.contains('weg-native-db-derived'), false);
        const derivedHeadings = [...listEl.querySelectorAll('.weg-native-group-heading.weg-native-db-derived')];
        assert.deepEqual(derivedHeadings.map((head) => head.getAttribute('data-weg-db-section')), ['db-summary']);
        assert.equal(derivedHeadings[0].getAttribute('data-weg-db-section'), 'db-summary', 'only unassigned DB row becomes derived');
        const row0 = listEl.querySelector('.world_entry[uid="0"]');
        const row10 = listEl.querySelector('.world_entry[uid="10"]');
        const row7 = listEl.querySelector('.world_entry[uid="7"]');
        const row8 = listEl.querySelector('.world_entry[uid="8"]');
        const row9 = listEl.querySelector('.world_entry[uid="9"]');
        assert.equal(row0.classList.contains('weg-native-group-member'), true);
        assert.equal(row0.getAttribute('data-weg-native-derived-member'), null);
        assert.equal(row8.getAttribute('data-weg-native-derived-member'), null, 'manually assigned DB control row stays in g1');
        assert.equal(row8.classList.contains('weg-native-group-member'), true);
        assert.equal(row7.getAttribute('data-weg-native-derived-member'), '1');
        assert.equal(row9.getAttribute('data-weg-native-derived-member'), null);
        assert.equal(row9.getAttribute('data-weg-db-readonly'), null);
        const order = (node) => Number(node.style.getPropertyValue('--weg-native-order'));
        assert.ok(order(derivedHeadings[0]) > order(manualHeading));
        assert.ok(order(derivedHeadings[0]) > order(row10), 'derived group comes after ungrouped top-level rows');
        // R22-18: explicit per-book nativeDisplayGroupOrder reorders headings for display only without mutating DB membership.
        const derivedId = derivedHeadings[0].getAttribute('data-group-id');
        bookConfig.nativeDisplayGroupOrder = [derivedId, 'g1'];
        await syncNativeDrawer(egPanel);
        assert.ok(order(listEl.querySelector(`.weg-native-group-heading[data-group-id="${derivedId}"]`))
            < order(listEl.querySelector('.weg-native-group-heading[data-group-id="g1"]')),
            'explicit nativeDisplayGroupOrder moves derived folder above manual group in display order');
        assert.equal(row7.getAttribute('data-weg-native-derived-member'), '1', 'DB membership remains untouched');
        assert.equal(row8.getAttribute('data-weg-native-derived-member'), null, 'manual DB control row remains in g1');
    } finally {
        egHost.setNativeGroupingRequested(false);
        egNativeView.removeNativeEntryGroups();
        egPanel.teardownPanels();
        egPanel.bindPanelCallbacks(null);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        if (prevApi === undefined) delete globalThis.AutoCardUpdaterAPI; else globalThis.AutoCardUpdaterAPI = prevApi;
        if (prevCancelRAF === undefined) delete globalThis.cancelAnimationFrame; else globalThis.cancelAnimationFrame = prevCancelRAF;
        dom.restore();
    }
});

test('desktop global dropdown always mounts its own search and isolates the inline search from focus', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevJQ = globalThis.jQuery;
    const nativeMod = await import('../src/native-filter.js');
    const { enhanceOpenGlobalDropdown } = await import('../src/native-filter/global-dropdown.js');
    const { normalizeSettings, classifyWorldbooks, SPECIAL_GROUPS } = await import('./core-prelude.mjs');
    try {
        const drawer = dom.doc.createElement('div');
        drawer.id = 'WorldInfo';
        const selectionHost = dom.doc.createElement('div');
        selectionHost.id = 'WIMultiSelector';
        const globalSel = dom.doc.createElement('select');
        globalSel.id = 'world_info';
        globalSel.multiple = true;
        for (const name of ['BookA', 'BookB']) {
            const opt = dom.doc.createElement('option');
            opt.value = name; opt.textContent = name; opt.selected = true;
            globalSel.appendChild(opt);
        }
        const selection = dom.doc.createElement('span');
        selection.className = 'select2-selection';
        const topInline = dom.doc.createElement('textarea');
        topInline.className = 'select2-search__field';
        topInline.value = '';
        selection.appendChild(topInline);
        selectionHost.append(globalSel, selection);
        drawer.appendChild(selectionHost);
        dom.doc.body.appendChild(drawer);

        const dropdownEl = dom.doc.createElement('div');
        dropdownEl.className = 'select2-dropdown';
        const nativeSearchBox = dom.doc.createElement('div');
        nativeSearchBox.className = 'select2-search select2-search--dropdown';
        const nativeDropdownField = dom.doc.createElement('input');
        nativeDropdownField.className = 'select2-search__field';
        nativeDropdownField.type = 'search';
        nativeSearchBox.appendChild(nativeDropdownField);
        dropdownEl.appendChild(nativeSearchBox);
        const resultsWrap = dom.doc.createElement('span');
        resultsWrap.className = 'select2-results';
        const resultsList = dom.doc.createElement('div');
        resultsList.className = 'select2-results__options';
        for (const name of ['BookA', 'BookB']) {
            const li = dom.doc.createElement('li');
            li.className = 'select2-results__option select2-results__option--selectable';
            li.innerHTML = `<span class="wbo-s2-item" data-wbo-world="${name}">${name}</span>`;
            resultsList.appendChild(li);
        }
        resultsWrap.appendChild(resultsList);
        dropdownEl.appendChild(resultsWrap);
        dom.doc.body.appendChild(dropdownEl);

        const settings = normalizeSettings({
            nativeQuickActionsMode: 'merged',
            pinnedBooks: [], groups: [], outsideDropdownFollowHostTheme: false,
        });
        const cls = classifyWorldbooks({ worldNames: ['BookA', 'BookB'], bindingMap: new Map(), settings });
        delete globalThis.jQuery;
        nativeMod.applyAllNativeWorldFilters(cls, settings, { force: true });
        nativeMod.setActiveGlobalPillId(SPECIAL_GROUPS.ALL);
        nativeMod.setSessionGlobalPillId(SPECIAL_GROUPS.ALL);
        const select2Instance = { $dropdown: [dropdownEl], trigger: () => {} };
        globalThis.jQuery = (target) => ({
            data: (key) => (key === 'select2' && target === globalSel ? select2Instance : null),
            hasClass: () => false, trigger: () => {}, on: () => {}, off: () => {}, val: () => undefined,
        });
        enhanceOpenGlobalDropdown(globalSel);

        const separateSearch = dropdownEl.querySelector('.wbo-global-search');
        assert.ok(separateSearch, 'desktop global dropdown mounts .wbo-global-search');
        assert.equal(separateSearch.parentElement, dropdownEl);
        const stickySlot = dropdownEl.querySelector('.wbo-ext-sticky-slot');
        assert.ok(stickySlot, 'desktop global dropdown mounts the external sticky slot');
        assert.equal(separateSearch.nextElementSibling, resultsWrap, 'search box sits above results');
        assert.equal(stickySlot.parentElement, resultsWrap, 'sticky slot mounts inside .select2-results below filter bar');
        assert.equal(stickySlot.nextElementSibling, resultsList, 'sticky slot sits directly above results list');
        assert.equal(nativeSearchBox.hidden, true, 'native dropdown search is hidden');
        assert.equal(topInline.readOnly, true);
        assert.equal(topInline.getAttribute('inputmode'), 'none');
        assert.equal(topInline.getAttribute('tabindex'), '-1');
        assert.equal(topInline.getAttribute('data-wbo-inline-search-isolated'), '1');
        assert.notEqual(dom.doc.activeElement, topInline, 'opening does not focus the inline chip search');
        assert.notEqual(dom.doc.activeElement, separateSearch, 'opening does not auto-focus the separate search either');
        topInline.dispatchEvent(new dom.MockEvent('focus', { bubbles: false }));
        assert.notEqual(dom.doc.activeElement, topInline, 'a stray host focus is bounced back out');
        nativeMod.cleanupOpenGlobalDropdown(globalSel);
    } finally {
        nativeMod.teardownNativeFilters();
        if (prevJQ === undefined) delete globalThis.jQuery; else globalThis.jQuery = prevJQ;
        dom.restore();
    }
});

test('dropdown CSS keeps global group heads emphasized and hides the pill rail scrollbar', () => {
    const css = read('styles/30-dropdown-select2.css');
    const generic = css.match(/\.select2-results__group\.wbo-dd-group-head,\s*\.gr-group-label\.wbo-dd-group-head \{([\s\S]*?)\n\}/);
    assert.ok(generic);
    assert.match(generic[1], /font-weight:\s*500 !important;/);
    const globalRule = css.match(/\.select2-results__group\.wbo-dd-group-head:is\(\.wbo-global-group-head, \.wbo-global-group-heading\),\s*\.wbo-foreign-group-head \{([\s\S]*?)\n\}/);
    assert.ok(globalRule);
    assert.match(globalRule[1], /font-weight:\s*600 !important;/);
    const rail = css.match(/\.wbo-dd-pill-scroll \{([\s\S]*?)\n\}/);
    assert.ok(rail);
    assert.match(rail[1], /scrollbar-width:\s*none;/);
    const webkit = css.match(/\.wbo-dd-pill-scroll::-webkit-scrollbar \{([\s\S]*?)\n\}/);
    assert.ok(webkit);
    assert.match(webkit[1], /display:\s*none;/);
    assert.match(webkit[1], /height:\s*0;/);
    const barMount = read('src/native-filter/bar-mount.js');
    assert.match(barMount, /function cssInkColor\(channels\)/);
    assert.match(barMount, /cssInkColor\(foreground\)/);
    assert.match(barMount, /const finalShellInk = resolveHighContrastInk\([\s\S]*?\[shellForeground\]/);
});

test('native sticky group header hides once a single-entry group scrolls past the sticky top into ungrouped rows', async () => {
    const dom = installMockNativeFilterDom();
    installNativeDomShims();
    const prevRAF = globalThis.requestAnimationFrame;
    const prevCancelRAF = globalThis.cancelAnimationFrame;
    const _rafQueue = []; globalThis.requestAnimationFrame = (cb) => { _rafQueue.push(cb); return _rafQueue.length; }; const flushRaf = () => { while (_rafQueue.length) _rafQueue.shift()(); };
    globalThis.cancelAnimationFrame = () => {};
    const egHost = await import('../src/entry-groups/host.js');
    const egPanel = await import('../src/entry-groups/panel.js');
    const egNativeView = await import('../src/entry-groups/native-view.js');
    const worldbook = {
        entries: {
            1: { uid: 1, comment: '分组内唯一条目', content: 'one', disable: false, displayIndex: 0 },
            2: { uid: 2, comment: '紧随其后的未分组条目', content: 'two', disable: false, displayIndex: 1 },
        },
    };
    const bookConfig = {
        databaseAutoGrouping: false,
        groups: [{ id: 'g1', name: '单条分组', order: 0 }],
        assignments: { 1: 'g1' },
    };
    const { listEl } = createNativeFixture(dom, { worldbook, bookConfig });
    installNativeGlobals({ worldbook, bookConfig, dom });
    try {
        egHost.setNativeGroupingRequested(true);
        egPanel.bindPanelCallbacks({ getWorldNames: () => ['DatabaseBook'], refreshWorldList: async () => {}, openHostEditor: async () => {} });
        await syncNativeDrawer(egPanel);

        const stickyBar = listEl.querySelector('.weg-native-list-sticky');
        const stickyControls = listEl.querySelector('.weg-native-sticky-group');
        const heading = listEl.querySelector('.weg-native-group-heading[data-group-id="g1"]');
        const row1 = listEl.querySelector('.world_entry[uid="1"]');
        const row2 = listEl.querySelector('.world_entry[uid="2"]');
        assert.ok(stickyBar && stickyControls && heading && row1 && row2);

        const rect = (top, bottom) => ({ top, bottom, height: bottom - top, left: 0, right: 320, width: 320 });
        stickyBar.getBoundingClientRect = () => rect(100, 128);
        heading.getBoundingClientRect = () => rect(70, 96);
        row1.getBoundingClientRect = () => rect(96, 160);
        row2.getBoundingClientRect = () => rect(160, 220);
        globalThis.window.dispatchEvent(new dom.MockEvent('resize')); flushRaf();
        assert.equal(stickyControls.hidden, false, 'sticky header shows while group entry still crosses sticky top');
        assert.equal(stickyControls.dataset.groupId, 'g1');

        // Scroll past the single-entry group into the following ungrouped row
        heading.getBoundingClientRect = () => rect(10, 36);
        row1.getBoundingClientRect = () => rect(36, 98);
        row2.getBoundingClientRect = () => rect(98, 160);
        globalThis.window.dispatchEvent(new dom.MockEvent('resize')); flushRaf();
        assert.equal(stickyControls.hidden, true, 'sticky header hides once group last visible entry scrolls above sticky top');
    } finally {
        egNativeView.removeNativeEntryGroups();
        egHost.setNativeGroupingRequested(false);
        globalThis.requestAnimationFrame = prevRAF;
        globalThis.cancelAnimationFrame = prevCancelRAF;
        dom.restore();
    }
});

test('PERF-4: nativeThemeObserver coalesces same-frame mutations via rAF and cancels on clear', () => {
    const src = read('src/entry-groups/native-view.js');
    assert.match(src, /let nativeThemeFrame = 0;/);
    assert.match(src, /function scheduleNativeThemeSync\(\) \{[\s\S]*?if \(nativeThemeFrame\) return;[\s\S]*?nativeThemeFrame = requestAnimationFrame\(\(\) => \{/);
    assert.match(src, /new MutationObserver\(records => \{[\s\S]*?scheduleNativeThemeSync\(\);[\s\S]*?handleDormantClassMutations/);
    assert.match(src, /if \(nativeThemeFrame\) \{[\s\S]*?cancelAnimationFrame\(nativeThemeFrame\);[\s\S]*?nativeThemeFrame = 0;/);
});
