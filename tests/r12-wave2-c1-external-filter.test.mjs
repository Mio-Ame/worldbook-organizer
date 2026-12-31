import test from 'node:test';
import assert from 'node:assert/strict';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import {
    SPECIAL_GROUPS,
    buildCharacterBindingIndex,
    classifyWorldbooks,
    normalizeSettings,
} from '../src/core.js';

function buildFixtureLibrary(totalBooks = 200) {
    const groups = Array.from({ length: 8 }, (_, idx) => ({
        id: `grp_${idx + 1}`,
        name: `业务分组${idx + 1}`,
        color: '#5b8def',
        collapsed: false,
    }));
    const assignments = {};
    const worldNames = [];
    for (let i = 0; i < totalBooks; i += 1) {
        const name = `世界书_${String(i).padStart(4, '0')}`;
        worldNames.push(name);
        if (i === 0) continue; // character primary book
        if (i < totalBooks - Math.max(2, Math.floor(totalBooks * 0.08))) {
            assignments[name] = groups[i % groups.length].id;
        }
    }
    const characters = [
        {
            avatar: 'alice.png',
            name: '爱丽丝',
            data: { name: '爱丽丝', extensions: { world: worldNames[0] } },
        },
    ];
    const settings = normalizeSettings({
        groups,
        assignments,
        pinnedBooks: [worldNames[1], worldNames[2]].filter(Boolean),
        globalHiddenGroupIds: [],
        editorHiddenGroupIds: [],
        showCharBooks: true,
        hideCharBooksByDefault: false,
    });
    const bindingMap = buildCharacterBindingIndex({
        characters,
        charLore: [],
        cachedCharBindings: {},
        worldNamesSet: new Set(worldNames),
        includeExtraCharBooks: true,
        includeEmbeddedNameMatch: true,
    });
    const classification = classifyWorldbooks({
        worldNames,
        bindingMap,
        settings,
    });
    return { worldNames, characters, groups, settings, classification };
}

test('C1 settings normalization: dropdownGroupFilterMode defaults to inline and preserves independent external group keys', () => {
    const def = normalizeSettings({});
    assert.equal(def.dropdownGroupFilterMode, 'inline');
    assert.equal(def.externalGlobalGroupId, '');
    assert.equal(def.externalEditorGroupId, '');

    const ext = normalizeSettings({
        dropdownGroupFilterMode: 'external',
        externalGlobalGroupId: 'grp_2',
        externalEditorGroupId: 'grp_5',
    });
    assert.equal(ext.dropdownGroupFilterMode, 'external');
    assert.equal(ext.externalGlobalGroupId, 'grp_2');
    assert.equal(ext.externalEditorGroupId, 'grp_5');

    const invalid = normalizeSettings({ dropdownGroupFilterMode: 'bogus' });
    assert.equal(invalid.dropdownGroupFilterMode, 'inline');
});

test('C1 zero intrusion in inline mode & clean hot-switch external -> inline with 0 DOM and 0 listener residue', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const nativeFilter = await import('../src/native-filter.js');
    const panelWindow = await import('../src/panel-window.js');
    const { openSettingsModal } = await import('../src/panel-settings.js');
    const prevCallbacks = panelWindow._callbacks;

    try {
        const { worldNames, characters, settings, classification } = buildFixtureLibrary(60);
        dom.doc.body.innerHTML = `
            <div id="WorldInfo" class="drawer-content openDrawer">
                <div id="WIMultiSelector"><select id="world_info" multiple></select></div>
                <div id="world_popup">
                    <div class="flex-container">
                        <select id="world_editor_select"><option value="">--- 选择以编辑 ---</option></select>
                        <button type="button" id="world_import_button" class="menu_button">导入</button>
                    </div>
                </div>
            </div>
        `;
        const globalSel = dom.doc.getElementById('world_info');
        globalSel.multiple = true;
        const editorSel = dom.doc.getElementById('world_editor_select');
        const optsHtml = worldNames.map((n, i) => `<option value="${i}">${n}</option>`).join('');
        globalSel.innerHTML = optsHtml;
        editorSel.innerHTML = `<option value="">--- 选择以编辑 ---</option>${optsHtml}`;
        globalThis.SillyTavern = {
            getContext: () => ({
                world_names: worldNames,
                characters,
                characterId: 0,
                extensionSettings: { worldbook_organizer: settings },
            }),
        };

        // Track active document/window listeners by exact (type, fn, capture) set
        const activeDocListeners = new Set();
        const activeWinListeners = new Set();
        const keyOf = (type, fn, opts) => {
            const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
            return { type, fn, cap };
        };
        const removeMatching = (set, type, fn, opts) => {
            const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
            for (const item of set) {
                if (item.type === type && item.fn === fn && item.cap === cap) {
                    set.delete(item);
                    break;
                }
            }
        };
        const origDocAdd = dom.doc.addEventListener.bind(dom.doc);
        const origDocRem = dom.doc.removeEventListener.bind(dom.doc);
        dom.doc.addEventListener = (type, fn, opts) => {
            const rec = keyOf(type, fn, opts);
            activeDocListeners.add(rec);
            if (opts?.signal) opts.signal.addEventListener('abort', () => activeDocListeners.delete(rec), { once: true });
            return origDocAdd(type, fn, opts);
        };
        dom.doc.removeEventListener = (type, fn, opts) => {
            removeMatching(activeDocListeners, type, fn, opts);
            return origDocRem(type, fn, opts);
        };
        const origWinAdd = globalThis.addEventListener?.bind(globalThis);
        const origWinRem = globalThis.removeEventListener?.bind(globalThis);
        if (origWinAdd && origWinRem) {
            globalThis.addEventListener = (type, fn, opts) => {
                const rec = keyOf(type, fn, opts);
                activeWinListeners.add(rec);
                if (opts?.signal) opts.signal.addEventListener('abort', () => activeWinListeners.delete(rec), { once: true });
                return origWinAdd(type, fn, opts);
            };
            globalThis.removeEventListener = (type, fn, opts) => {
                removeMatching(activeWinListeners, type, fn, opts);
                return origWinRem(type, fn, opts);
            };
        }

        // Warm up settings modal once before baseline so panel-window's one-time modal healer is already initialized
        settings.settingsLastTab = 'worldbook';
        panelWindow.bindPanelCallbacks({
            getState: () => ({ settings, classification }),
            onMutation: async () => {
                nativeFilter.applyAllNativeWorldFilters(classification, settings);
            },
        });
        openSettingsModal();
        assert.ok(
            dom.doc.querySelector('[data-setting-seg="dropdownGroupFilterMode"] [data-setting-seg-val="inline"].is-active'),
            'Settings modal defaults to inline mode',
        );
        panelWindow.closeSubModal({ all: true, force: true });

        // Default inline mode: 0 external DOM, 0 external listeners
        nativeFilter.applyAllNativeWorldFilters(classification, settings, { force: true });
        assert.equal(dom.doc.querySelectorAll('.wbo-ext-group-trigger, .wbo-ext-group-popover').length, 0);
        const inlineDocBaseline = activeDocListeners.size;
        const inlineWinBaseline = activeWinListeners.size;

        const baselineGlobalOptValues = Array.from(globalSel.options, (o) => `${o.value}:${o.textContent}`);
        const baselineEditorOptValues = Array.from(editorSel.options, (o) => `${o.value}:${o.textContent}`);

        // Hot-switch via Settings modal segmented control -> external
        openSettingsModal();
        const extSegBtn = dom.doc.querySelector('[data-setting-seg="dropdownGroupFilterMode"] [data-setting-seg-val="external"]');
        assert.ok(extSegBtn, 'Settings modal exposes external mode button');
        extSegBtn.click();
        await new Promise((r) => setTimeout(r, 0));
        panelWindow.closeSubModal({ all: true, force: true });

        assert.equal(settings.dropdownGroupFilterMode, 'external');
        const triggers = dom.doc.querySelectorAll('.wbo-ext-group-trigger');
        assert.equal(triggers.length, 2, 'mounts compact triggers for #world_info and #world_editor_select');

        // Zero <option> trimming assertion
        assert.deepEqual(Array.from(globalSel.options, (o) => `${o.value}:${o.textContent}`), baselineGlobalOptValues);
        assert.deepEqual(Array.from(editorSel.options, (o) => `${o.value}:${o.textContent}`), baselineEditorOptValues);

        // Open external global popover and pick grp_3; verify independent memory & D1 compact icon button contract
        const globalTrigger = dom.doc.getElementById('wbo-ext-global-group-trigger');
        const editorTrigger = dom.doc.getElementById('wbo-ext-editor-group-trigger');
        assert.equal(globalTrigger.classList.contains('menu_button'), true, 'global trigger carries host menu_button class');
        assert.equal(globalTrigger.classList.contains('menu_button_icon'), true, 'global trigger carries host menu_button_icon class');
        assert.equal(editorTrigger.classList.contains('menu_button'), true, 'editor trigger carries host menu_button class');
        assert.equal(editorTrigger.classList.contains('wbo-native-toolbar-btn'), true, 'editor trigger carries shared wbo-native-toolbar-btn class');
        assert.ok(globalTrigger.querySelector('svg.wbo-ext-group-icon'), 'global trigger renders inline SVG icon');
        assert.equal(globalTrigger.querySelector('.wbo-ext-group-dot'), null, 'corner dot is removed from global trigger');
        assert.equal(editorTrigger.querySelector('.wbo-ext-group-dot'), null, 'corner dot is removed from editor trigger');
        assert.equal(globalTrigger.querySelector('.wbo-ext-group-label'), null, 'legacy .wbo-ext-group-label is not rendered');
        assert.ok(globalTrigger.querySelector('.wbo-ext-group-text'), 'global trigger renders compact capsule text span');
        assert.ok(globalTrigger.querySelector('.wbo-ext-group-chev'), 'global trigger renders compact chevron');
        assert.equal(globalTrigger.style.border || '', '', 'global trigger does not inherit hidden select border inline style');

        globalTrigger.click();
        const pop = dom.doc.querySelector('.wbo-ext-group-popover');
        assert.ok(pop, 'external group listbox opens');
        assert.equal(globalTrigger.getAttribute('aria-expanded'), 'true');
        pop.querySelector('[data-wbo-ext-gid="grp_3"]').click();
        assert.equal(dom.doc.querySelector('.wbo-ext-group-popover'), null, 'popover closes on selection');
        assert.equal(globalTrigger.getAttribute('aria-expanded'), 'false');
        assert.equal(settings.externalGlobalGroupId, 'grp_3');
        assert.equal(globalTrigger.classList.contains('is-filtered'), true, 'non-all group activates .is-filtered state');
        assert.match(globalTrigger.getAttribute('aria-label') || '', /业务分组3/, 'aria-label still announces active group name');
        assert.notEqual(settings.externalEditorGroupId, 'grp_3', 'editor external group remains independent');

        // Picking __all__ clears .is-filtered state and swaps filled -> outline SVG
        globalTrigger.click();
        dom.doc.querySelector('.wbo-ext-group-popover [data-wbo-ext-gid="__all__"]').click();
        assert.equal(globalTrigger.classList.contains('is-filtered'), false, '__all__ clears .is-filtered state');
        assert.ok(globalTrigger.querySelector('svg.wbo-ext-group-icon.is-outline'), '__all__ renders outline grid SVG');
        assert.equal(globalTrigger.querySelectorAll('svg.wbo-ext-group-icon.is-outline rect').length, 4);
        assert.equal(globalTrigger.querySelector('.wbo-ext-group-text')?.textContent, '全部');
        globalTrigger.click();
        assert.equal(dom.doc.querySelector('.wbo-ext-group-popover .wbo-ext-group-color-dot'), null, 'R16 D-1: no color swatch dots in external group list');
        assert.equal(dom.doc.querySelector('.wbo-ext-group-popover .wbo-ext-group-opt-check'), null, 'R16 D-1: no checkmark slot in external group list');
        assert.equal(dom.doc.querySelector('.wbo-ext-group-popover [data-wbo-ext-gid="__all__"]')?.getAttribute('aria-selected'), 'true', 'active option preserves aria-selected');
        dom.doc.querySelector('.wbo-ext-group-popover [data-wbo-ext-gid="grp_3"]').click();
        assert.equal(globalTrigger.classList.contains('is-filtered'), true, 're-selecting grp_3 restores .is-filtered state');
        assert.ok(globalTrigger.querySelector('svg.wbo-ext-group-icon.is-filled'), 'filtered state renders filled grid SVG');
        assert.equal(globalTrigger.querySelectorAll('svg.wbo-ext-group-icon.is-filled rect').length, 4);
        assert.equal(globalTrigger.querySelector('.wbo-ext-group-text')?.textContent, '业务分组3');

        // Now pick grp_5 on editor external trigger
        editorTrigger.click();
        dom.doc.querySelector('.wbo-ext-group-popover [data-wbo-ext-gid="grp_5"]').click();
        assert.equal(settings.externalEditorGroupId, 'grp_5');
        assert.equal(settings.externalGlobalGroupId, 'grp_3');

        // Still zero <option> trimming after switching external groups!
        assert.deepEqual(Array.from(globalSel.options, (o) => `${o.value}:${o.textContent}`), baselineGlobalOptValues);
        assert.deepEqual(Array.from(editorSel.options, (o) => `${o.value}:${o.textContent}`), baselineEditorOptValues);

        // Hot-switch back to inline mode: 0 DOM nodes and 0 listener residue
        settings.dropdownGroupFilterMode = 'inline';
        nativeFilter.applyAllNativeWorldFilters(classification, settings);
        assert.equal(dom.doc.querySelectorAll('.wbo-ext-group-trigger, .wbo-ext-group-popover, .wbo-ext-group-host, .wbo-has-ext-group').length, 0);
        assert.equal(activeDocListeners.size, inlineDocBaseline, 'zero document listener residue after returning to inline');
        assert.equal(activeWinListeners.size, inlineWinBaseline, 'zero window listener residue after returning to inline');
    } finally {
        panelWindow.bindPanelCallbacks(prevCallbacks);
        panelWindow.closeSubModal({ all: true, force: true });
        nativeFilter.teardownNativeFilters();
        delete globalThis.SillyTavern;
        dom.restore();
    }
});

test('C1 matcher short-circuit, cross-group multi-select zero book loss, cross-group search, and 20/200/4466 tier benchmark', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const nativeFilter = await import('../src/native-filter.js');
    const { globalSelect2Matcher } = await import('../src/native-filter/global-dropdown.js');
    const { editorSelect2Matcher } = await import('../src/native-filter/external-group-filter.js');

    try {
        for (const count of [20, 200, 4466]) {
            const { worldNames, characters, settings, classification } = buildFixtureLibrary(count);
            dom.doc.body.innerHTML = `
                <div id="WorldInfo" class="drawer-content openDrawer">
                    <div id="WIMultiSelector"><select id="world_info" multiple></select></div>
                    <div id="world_popup">
                        <div class="flex-container">
                            <select id="world_editor_select"><option value="">--- 选择以编辑 ---</option></select>
                        </div>
                    </div>
                </div>
            `;
            const globalSel = dom.doc.getElementById('world_info');
            globalSel.multiple = true;
            const editorSel = dom.doc.getElementById('world_editor_select');
            const optsHtml = worldNames.map((n, i) => `<option value="${i}">${n}</option>`).join('');
            globalSel.innerHTML = optsHtml;
            editorSel.innerHTML = `<option value="">--- 选择以编辑 ---</option>${optsHtml}`;

            // Select 2 books in grp_1 as active globals, and edit 1 book in grp_2
            const grp1BookA = worldNames.find((n) => settings.assignments[n] === 'grp_1');
            const grp2BookEdit = worldNames.find((n) => settings.assignments[n] === 'grp_2');
            const grp3BookTarget = worldNames.find((n) => settings.assignments[n] === 'grp_3');

            const initialGlobalOpts = globalSel.options;
            const initialEditorOpts = editorSel.options;
            const optGlobalA = initialGlobalOpts.find((o) => o.textContent === grp1BookA);
            optGlobalA.selected = true;
            const optEdit = initialEditorOpts.find((o) => o.textContent === grp2BookEdit);
            optEdit.selected = true;

            globalThis.SillyTavern = {
                getContext: () => ({
                    world_names: worldNames,
                    characters,
                    characterId: 0,
                    selected_world_info: [grp1BookA],
                    extensionSettings: { worldbook_organizer: settings },
                }),
            };

            settings.dropdownGroupFilterMode = 'external';
            settings.externalGlobalGroupId = 'grp_3';
            settings.externalEditorGroupId = 'grp_3';
            nativeFilter.setCurrentlyEditingWorld(grp2BookEdit);
            nativeFilter.applyAllNativeWorldFilters(classification, settings, { force: true });

            const globalOptsAfter = globalSel.options;
            const editorOptsAfter = editorSel.options;
            // Assert zero <option> trimming on 20 / 200 / 4,466
            assert.equal(globalOptsAfter.length, count, `tier ${count}: #world_info keeps 100% options`);
            assert.equal(editorOptsAfter.length, count + 1, `tier ${count}: #world_editor_select keeps 100% options + placeholder`);

            // Build Select2 input structures once (mirrors Select2 SelectAdapter.current/query)
            const globalData = Array.from(globalOptsAfter, (el) => ({ id: el.value, text: el.textContent, element: el }));
            const editorData = Array.from(editorSel.children, (child) => {
                if (child.tagName === 'OPTGROUP') {
                    return {
                        text: child.label,
                        element: child,
                        children: Array.from(child.children, (opt) => ({ id: opt.value, text: opt.textContent, element: opt })),
                    };
                }
                return { id: child.value, text: child.textContent, element: child };
            });

            // Measure external short-circuit query time
            const t0 = performance.now();
            const globalMatched = globalData.filter((d) => globalSelect2Matcher({ term: '' }, d, globalSel) !== null);
            const gElapsed = performance.now() - t0;

            const t1 = performance.now();
            const editorMatched = editorData
                .map((d) => editorSelect2Matcher({ term: '' }, d))
                .filter(Boolean);
            const eElapsed = performance.now() - t1;

            assert.ok(gElapsed < 80, `tier ${count}: global external matcher took ${gElapsed.toFixed(2)}ms (< 80ms)`);
            assert.ok(eElapsed < 80, `tier ${count}: editor external matcher took ${eElapsed.toFixed(2)}ms (< 80ms)`);

            // Verify global matched = active global book (grp_1) + all grp_3 books ONLY
            const globalMatchedNames = new Set(globalMatched.map((d) => d.text));
            assert.ok(globalMatchedNames.has(grp1BookA), 'active global from grp_1 is preserved while filtering grp_3');
            assert.ok(globalMatchedNames.has(grp3BookTarget), 'grp_3 book is included');
            assert.ok(!globalMatchedNames.has(grp2BookEdit), 'unselected grp_2 book is short-circuited');

            // Verify editor matched = current editing (grp_2) + current char (worldNames[0]) + active global (grp_1) + grp_3
            const editorFlatNames = new Set();
            for (const item of editorMatched) {
                if (Array.isArray(item.children)) {
                    for (const c of item.children) editorFlatNames.add(c.text);
                } else if (item.id !== '') {
                    editorFlatNames.add(item.text);
                }
            }
            assert.ok(editorFlatNames.has(grp2BookEdit), 'currently edited book from grp_2 passes editorSelect2Matcher');
            assert.ok(editorFlatNames.has(worldNames[0]), 'pinned current chat character book passes editorSelect2Matcher');
            assert.ok(editorFlatNames.has(grp1BookA), 'mounted global book passes editorSelect2Matcher');
            assert.ok(editorFlatNames.has(grp3BookTarget), 'grp_3 book passes editorSelect2Matcher');
            if (count >= 200) {
                assert.ok(editorFlatNames.size < count / 3, `tier ${count}: editor short-circuits majority of library (${editorFlatNames.size}/${count})`);
            }

            // Cross-group search term hits books outside grp_3 in both matchers
            const searchTerm = grp2BookEdit.toLowerCase();
            const globalSearchHits = globalData.filter((d) => globalSelect2Matcher({ term: searchTerm }, d, globalSel) !== null);
            assert.equal(globalSearchHits.some((d) => d.text === grp2BookEdit), true, 'non-empty search matches across all groups in global matcher');

            const editorSearchHits = editorData
                .map((d) => editorSelect2Matcher({ term: grp3BookTarget.slice(-4) }, d))
                .filter(Boolean);
            assert.ok(editorSearchHits.length >= 1, 'non-empty search matches across all groups in editor matcher');

            // Cross-group check in grp_3 -> switch to grp_4 -> uncheck / clear -> 0 silent book loss & intact option indices
            const optGlobalB = globalOptsAfter.find((o) => o.textContent === grp3BookTarget);
            optGlobalB.selected = true;
            settings.externalGlobalGroupId = 'grp_4';
            nativeFilter.syncExternalGroupFilters(classification, settings);
            const finalGlobalOpts = globalSel.options;
            assert.deepEqual(
                finalGlobalOpts.filter((o) => o.selected).map((o) => o.textContent).sort(),
                [grp1BookA, grp3BookTarget].sort(),
                'switching external group loses zero checked global books',
            );
            for (let idx = 0; idx < count; idx += 1) {
                const opt = finalGlobalOpts[idx];
                assert.equal(worldNames[Number(opt.value)], opt.textContent, 'option.value -> world_names[idx] mapping remains 100% intact');
            }
        }
    } finally {
        nativeFilter.teardownNativeFilters();
        delete globalThis.SillyTavern;
        dom.restore();
    }
});

test('R14 independent and followed scopes keep the hidden custom group while previewing only character books', async () => {
    const { listAvailableExternalGroups, selectorVisibility, resolveExternalGroupId } =
        await import('../src/native-filter/external-group-filter.js');
    const char = SPECIAL_GROUPS.CHARACTER;
    const classification = { orderedSections: ['a', 'b', char].map(id => ({ id, name: '角色书', books: [{ realName: id }] })) };
    const settings = { dropdownGroupFilterMode: 'external', showCharBooks: true, pinnedBooks: ['a'],
        globalHiddenGroupIds: ['b', char], editorHiddenGroupIds: ['a'], externalGlobalGroupId: 'b' };
    const groups = () => listAvailableExternalGroups('global', classification, settings);
    assert.equal(groups()[0].count, 1);
    assert.equal(groups().find(g => g.id === 'b').excluded, true);
    assert.equal(resolveExternalGroupId('global', classification, settings), SPECIAL_GROUPS.ALL);
    settings.globalHiddenGroupIds = ['b'];
    assert.equal(groups()[0].count, 2);
    settings.globalHiddenGroupIds.push(char);
    settings.externalGlobalGroupId = char;
    assert.deepEqual([...selectorVisibility(settings, 'global').hidden], ['b']);
    assert.equal(groups()[0].count, 1);
    settings.editorHiddenGroupsFollowGlobal = true;
    assert.deepEqual([...selectorVisibility(settings, 'editor').hidden], ['b', char]);
    settings.externalGlobalGroupId = SPECIAL_GROUPS.ALL;
    assert.deepEqual([...selectorVisibility(settings, 'global').hidden], ['b', char]);
    settings.editorHiddenGroupsFollowGlobal = false;
    assert.deepEqual([...selectorVisibility(settings, 'editor').hidden], ['a']);
    settings.dropdownGroupFilterMode = 'inline';
    assert.equal(selectorVisibility(settings, 'global').reveal, true);
});

test('R14 search counts the complete directory, including hidden groups, and management commits immediately and Back preserves changes', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const nf = await import('../src/native-filter.js');
    try {
        const { worldNames, settings, classification } = buildFixtureLibrary(60);
        settings.dropdownGroupFilterMode = 'external';
        settings.externalGlobalGroupId = 'grp_3';
        settings.globalHiddenGroupIds = ['grp_2'];
        globalThis.SillyTavern = { getContext: () => ({ world_names: worldNames, extensionSettings: { worldbook_organizer: settings } }) };
        dom.doc.body.innerHTML = '<div id="WorldInfo"><div id="WIMultiSelector"><div class="range-block-title"></div>'
            + '<select id="world_info" multiple></select></div></div>';
        const sel = dom.doc.getElementById('world_info');
        sel.multiple = true;
        sel.innerHTML = worldNames.map((n, i) => `<option value="${i}">${n}</option>`).join('');
        const q = s => dom.doc.querySelector(s);
        const trigger = '#wbo-ext-global-group-trigger';
        const manage = '[data-ext-action="manage"]';
        const toggle = '[data-ext-visibility="grp_3"]';
        nf.applyAllNativeWorldFilters(classification, settings);
        q(trigger).click();
        assert.ok(q('.wbo-ext-group-top').hasAttribute('hidden'));
        q(manage).click();
        q(toggle).click();
        assert.deepEqual(settings.globalHiddenGroupIds, ['grp_2', 'grp_3']);
        q('[data-ext-action="back"]').click();
        assert.deepEqual(settings.globalHiddenGroupIds, ['grp_2', 'grp_3']);
        q(manage).click();
        q(toggle).click();
        q(trigger).click();
        assert.deepEqual(settings.globalHiddenGroupIds, ['grp_2']);
        classification.orderedSections.push({ id: 'grp_9', name: '第九组', books: [] });
        q(trigger).click();
        assert.ok(!q('.wbo-ext-group-top').hasAttribute('hidden'));
        q(manage).click();
        q(toggle).click();
        q('[data-ext-action="back"]').click();
        assert.deepEqual(settings.globalHiddenGroupIds, ['grp_2', 'grp_3']);
        assert.equal(settings.externalGlobalGroupId, SPECIAL_GROUPS.ALL);
        assert.equal(q(trigger).dataset.wboExtGroupId, SPECIAL_GROUPS.ALL);
        assert.ok(q('.wbo-ext-group-popover'));
    } finally {
        nf.teardownNativeFilters();
        delete globalThis.SillyTavern;
        dom.restore();
    }
});

test('R14 D1 visual contract: no corner dot, top-aligned fallback, editor width protection, and three-part popover typography', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(new URL('../styles/10-base-window.css', import.meta.url), 'utf8');
    assert.doesNotMatch(css, /\.wbo-ext-group-dot\b/, 'corner dot CSS is removed');
    assert.match(css, /\.wbo-ext-global-host\s*>\s*\.wbo-ext-group-trigger[^{]*\{[^}]*align-self:\s*flex-start\s*!important/, 'no-title fallback aligns to flex-start');
    assert.match(css, /#WorldInfo #world_popup \.flex-container\.wbo-ext-editor-host > #world_create_button ~ #world_editor_select\.wbo-ext-paired-select[^{]*\{[^}]*flex:\s*1 1 0% !important/, 'editor selector uses 0% flex-basis to prevent 440px delete wrap');
    assert.doesNotMatch(css, /\.wbo-ext-group-trigger\s*\{[^}]*transition:[^;]*opacity/s, 'outer funnel trigger omits redundant opacity transition');
    assert.match(css, /\.wbo-ext-group-trigger\.is-editor \.wbo-ext-group-icon\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;/s, 'editor funnel icon uses even 14px dimensions to avoid iOS subpixel jitter');
    assert.match(css, /\.wbo-modal\.wbo-ext-group-popover\s*\{[^}]*max-height:\s*min\(60vh, 420px/, 'popover clamps max-height to min(60vh, 420px)');
    assert.match(css, /\.wbo-ext-group-opt\s*\{[^}]*min-height:\s*38px/, 'option rows use compact 38px height');
    assert.match(css, /\.wbo-ext-group-opt-count\s*\{[^}]*font-variant-numeric:\s*tabular-nums/, 'counts use tabular-nums right alignment');
    assert.match(css, /\.wbo-ext-group-opt\.is-active\s*\{[^}]*border-color:\s*color-mix\(/, 'R16 D-1: active option uses soft 1px subtle border alongside 3px left bar');
});

test('R15 D1 shared-layer contract: div editor trigger, mini-switch, section title, split quick actions, shared tokens, and mobile 16px search', async () => {
    const { readFileSync } = await import('node:fs');
    const dom = installMockNativeFilterDom({ innerWidth: 440, innerHeight: 860 });
    const nf = await import('../src/native-filter.js');
    try {
        const { worldNames, settings, classification } = buildFixtureLibrary(40);
        settings.dropdownGroupFilterMode = 'external';
        settings.externalEditorGroupId = '__all__';
        settings.editorHiddenGroupIds = ['grp_2'];
        globalThis.SillyTavern = { getContext: () => ({ world_names: worldNames, extensionSettings: { worldbook_organizer: settings } }) };
        dom.doc.body.innerHTML = '<div id="WorldInfo"><div id="world_popup"><div class="flex-container">'
            + '<div id="world_create_button" class="menu_button"></div>'
            + '<select id="world_editor_select"></select>'
            + '<div id="world_import_button" class="menu_button"></div>'
            + '</div></div></div>';
        const ed = dom.doc.getElementById('world_editor_select');
        ed.innerHTML = worldNames.map((n, i) => `<option value="${i}">${n}</option>`).join('');
        nf.applyAllNativeWorldFilters(classification, settings);

        const trig = dom.doc.getElementById('wbo-ext-editor-group-trigger');
        assert.ok(trig, 'editor external trigger is mounted');
        assert.equal(trig.tagName, 'DIV', 'editor external trigger uses <div role="button"> aligned with .menu_button');
        assert.equal(trig.getAttribute('role'), 'button');
        assert.equal(trig.tabIndex, 0);
        assert.ok(trig.classList.contains('wbo-native-toolbar-btn'), 'editor trigger shares .wbo-native-toolbar-btn');
        assert.ok(trig.classList.contains('menu_button'));

        // Keyboard Enter opens popover
        const enterEv = Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), { key: 'Enter' });
        trig.dispatchEvent(enterEv);
        const pop = dom.doc.querySelector('.wbo-ext-group-popover');
        assert.ok(pop, 'Enter key opens external popover');
        assert.ok(pop.querySelector('.wbo-ext-group-section-title')?.textContent === '自定义分组', 'custom groups section title renders');
        const charBtn = pop.querySelector('[data-ext-action="character"]');
        assert.ok(charBtn?.querySelector('.wbo-mini-switch'), 'footer character button embeds .wbo-mini-switch');
        assert.equal(charBtn.getAttribute('aria-checked'), 'true');
        charBtn.click();
        assert.equal(charBtn.getAttribute('aria-checked'), 'false');
        assert.ok(!charBtn.querySelector('.wbo-mini-switch').classList.contains('is-on'));

        // Management mode uses .wbo-mini-switch with zero "显示" text and updates aria-checked on click
        pop.querySelector('[data-ext-action="manage"]').click();
        const visRow = pop.querySelector('[data-ext-visibility="grp_1"]');
        assert.ok(visRow?.querySelector('.wbo-mini-switch'), 'management row embeds .wbo-mini-switch');
        assert.equal(pop.querySelector('.wbo-ext-visibility-label'), null, 'legacy text label removed');
        assert.ok(!visRow.textContent.includes('显示'), 'management row never shows ambiguous 显示 text');
        assert.equal(visRow.getAttribute('aria-checked'), 'true');
        visRow.click();
        assert.equal(visRow.getAttribute('aria-checked'), 'false');
        assert.ok(visRow.classList.contains('is-excluded'));
        assert.ok(!visRow.querySelector('.wbo-mini-switch').classList.contains('is-on'));
        pop.querySelector('[data-ext-action="back"]').click();
        assert.deepEqual(settings.editorHiddenGroupIds, ['grp_2', '__char__', 'grp_1']);
    } finally {
        nf.teardownNativeFilters();
        delete globalThis.SillyTavern;
        dom.restore();
    }

    const baseCss = readFileSync(new URL('../styles/10-base-window.css', import.meta.url), 'utf8');
    const respCss = readFileSync(new URL('../styles/60-responsive-media.css', import.meta.url), 'utf8');
    const qhubCss = readFileSync(new URL('../styles/80-quick-hub-picker.css', import.meta.url), 'utf8');
    const exclCss = readFileSync(new URL('../styles/82-quick-exclusions.css', import.meta.url), 'utf8');
    const stitchCss = readFileSync(new URL('../styles/90-stitch-dedup.css', import.meta.url), 'utf8');
    const wbCss = readFileSync(new URL('../styles/91-workbench-contrast.css', import.meta.url), 'utf8');
    const stitchAiJs = readFileSync(new URL('../src/panel-stitch-ai.js', import.meta.url), 'utf8');

    assert.match(baseCss, /@media\s*\(max-width:\s*560px\)[\s\S]*?\.wbo-wi-quick-actions\.is-split\s*>\s*\.wbo-wi-quick-btn\s*>\s*span\s*\{\s*display:\s*none\s*!important;/);
    assert.match(baseCss, /\.wbo-native-toolbar-btn,\s*\.wbo-native-char-btn\s*\{/);
    assert.match(baseCss, /--wbo-ctl-active-bg:\s*rgba\(255,\s*255,\s*255,\s*0\.14\)/);
    assert.match(baseCss, /--wbo-ctl-btn-active-bg:\s*rgba\(255,\s*255,\s*255,\s*0\.22\)/);
    assert.match(baseCss, /\.wbo-mini-switch,\s*\.wbo-qe-switch-track\s*\{/);
    assert.match(baseCss, /\.wbo-ext-group-opt\.is-active\s*\{[^}]*box-shadow:\s*inset 3px 0 0 var\(--wbo-ctl-active-bar\)\s*!important/);
    assert.match(baseCss, /\.wbo-ext-group-opt\.is-active\s*\{[^}]*border-color:\s*color-mix\(/);
    assert.doesNotMatch(baseCss, /\.wbo-ext-group-trigger\s*\{[^}]*opacity:\s*0\.72/);
    assert.doesNotMatch(baseCss, /\.wbo-ext-group-trigger\.is-filtered\s*\{[^}]*inset 0 0 0 1\.5px/);
    assert.doesNotMatch(baseCss, /\.wbo-ext-group-opt-check\s*\{/);
    assert.doesNotMatch(baseCss, /\.wbo-ext-group-color-dot\s*\{/);
    assert.doesNotMatch(baseCss, /@media\s*\(pointer:\s*coarse\)[\s\S]*?\.wbo-ext-group-trigger\.is-editor\s*\{[^}]*min-height:\s*36px\s*!important/, 'R17 D-1: editor trigger no longer forces 36px coarse-pointer min-height');
    assert.match(respCss, /\.wbo-search-wrap\s*>\s*\.wbo-search-input\s*\{[^}]*font-size:\s*13px\s*!important/);
    assert.doesNotMatch(respCss, /--SmartThemeQuoteColor/);
    assert.doesNotMatch(qhubCss, /--SmartThemeQuoteColor/);
    assert.doesNotMatch(exclCss, /--SmartThemeQuoteColor/);
    assert.doesNotMatch(stitchCss, /--SmartThemeQuoteColor/);
    assert.doesNotMatch(wbCss, /--SmartThemeQuoteColor/);
    assert.match(stitchAiJs, /data-stai-cfg-eye[\s\S]*?wboIcon\(state\.apiCfgShowKey\s*\?\s*'eye-off'\s*:\s*'eye'/);
});

test('R15 a completed touch blocks only its own delayed click, not the next primary gesture', async t => {
    const { bindControlTaps } = await import('../src/native-filter/picker-controls.js');
    const doc = new EventTarget();
    const box = new EventTarget();
    const controller = new AbortController();
    t.after(() => controller.abort());
    const button = { isConnected: true, dataset: { extVisibility: 'same' }, closest: () => button };
    doc.elementFromPoint = () => button;
    box.contains = el => el === button;
    box.scrollTop = box.scrollLeft = 0;
    let calls = 0;
    const click = bindControlTaps(doc, null, box, (el, action) => {
        assert.equal(el, button);
        assert.equal(action, 'extVis');
        calls++;
    }, controller.signal, { targets: [['extVis', '[data-ext-visibility]', 'extVisibility']], trace: null });
    const pointer = (type, pointerId) => {
        const event = Object.assign(new Event(type), { pointerType: 'touch', pointerId, isPrimary: true, clientX: 4, clientY: 6 });
        Object.defineProperty(event, 'target', { value: button });
        doc.dispatchEvent(event);
    };
    const compensate = async id => {
        pointer('pointerdown', id);
        pointer('pointerup', id);
        await new Promise(r => setTimeout(r, 100));
    };
    await compensate(11);
    assert.equal(calls, 1);
    click({ target: button, detail: 1 });
    assert.equal(calls, 1);
    await compensate(12);
    assert.equal(calls, 2);
    pointer('pointerdown', 13);
    pointer('pointerup', 13);
    // A late capture cancellation can clear the pending fallback before the native click arrives.
    pointer('pointercancel', 13);
    click({ target: button, detail: 1 });
    assert.equal(calls, 3);
    await compensate(14);
    click({ target: button, detail: 0 });
    assert.equal(calls, 5, 'keyboard clicks remain independent');
    controller.abort();
    click({ target: button, detail: 0 });
    assert.equal(calls, 5);
});
