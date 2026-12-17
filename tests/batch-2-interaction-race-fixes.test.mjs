import assert from 'node:assert/strict';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';

test('Batch 2 Item 1: syncPaneDiffBadges updates sibling status pills & strip counts in place without rebuilding sibling list or losing scroll', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1200, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { resetStitchSessionStore } = await import('../src/stitch-draft.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    resetStitchSessionStore();

    const wbLeftA = {
        entries: {
            0: { uid: 0, comment: '同标题', key: ['甲'], content: '同正文', disable: false, order: 100, depth: 4, constant: true },
            1: { uid: 1, comment: '差异项', key: ['乙'], content: '旧版本', disable: false, order: 101, depth: 4, constant: true },
            2: { uid: 2, comment: '仅左A', key: ['丙'], content: '左独占', disable: false, order: 102, depth: 4, constant: true },
        },
    };
    const wbLeftB = {
        entries: {
            0: { uid: 0, comment: '同标题', key: ['甲'], content: '改成了不同正文', disable: false, order: 100, depth: 4, constant: true },
            1: { uid: 1, comment: '差异项', key: ['乙'], content: '对齐一致正文', disable: false, order: 101, depth: 4, constant: true },
            3: { uid: 3, comment: '右专属', key: ['丁'], content: '右独占', disable: false, order: 102, depth: 4, constant: true },
        },
    };
    const wbRight = {
        entries: {
            0: { uid: 0, comment: '同标题', key: ['甲'], content: '同正文', disable: false, order: 100, depth: 4, constant: true },
            1: { uid: 1, comment: '差异项', key: ['乙'], content: '对齐一致正文', disable: false, order: 101, depth: 4, constant: true },
            3: { uid: 3, comment: '右专属', key: ['丁'], content: '右独占', disable: false, order: 102, depth: 4, constant: true },
        },
    };
    const settings = normalizeSettings({ mainPanelFont: 'system' });
    const worldNames = ['左书A', '左书B', '右书'];

    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => [...worldNames],
            world_names: [...worldNames],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            oai_settings: {},
            chatCompletionSettings: {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('/api/worldinfo/get')) {
            const name = init.body ? JSON.parse(init.body).name : '';
            const payload = name === '左书B' ? wbLeftB : (name === '右书' ? wbRight : wbLeftA);
            return { ok: true, status: 200, json: async () => structuredClone(payload) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: [...worldNames] }),
        onMutation: () => {},
        onRescan: async () => {},
    });

    let handle;
    try {
        handle = openWorldbookStitchModal({ stack: true, leftBook: '左书A', rightBook: '右书' });
        await new Promise((r) => setTimeout(r, 80));

        const modal = handle.modal;
        const rightPane = modal.querySelector('[data-stitch-pane="right"]');
        const rightList = modal.querySelector('[data-pane-list="right"]');
        assert.ok(rightPane && rightList);
        rightList.scrollTop = 123;

        const rightStripBefore = modal.querySelector('[data-status-strip="right"]');
        assert.match(rightStripBefore.querySelector('[data-status-pill="only"]')?.textContent || '', /仅本侧\s*1/);
        assert.match(rightStripBefore.querySelector('[data-status-pill="modified"]')?.textContent || '', /有差异\s*1/);
        assert.match(rightStripBefore.querySelector('[data-status-pill="same"]')?.textContent || '', /相同\s*1/);

        const leftSelect = modal.querySelector('[data-target-select="left"]');
        leftSelect.value = '左书B';
        leftSelect.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 80));

        assert.equal(modal.querySelector('[data-stitch-pane="right"]'), rightPane, 'sibling pane node preserved');
        assert.equal(modal.querySelector('[data-pane-list="right"]'), rightList, 'sibling list node preserved');
        assert.equal(rightList.scrollTop, 123, 'sibling scrollTop untouched');

        // Right strip counts updated locally (0 onlyRight, 1 modified, 2 same)
        const rightStripAfter = modal.querySelector('[data-status-strip="right"]');
        assert.equal(rightStripAfter, rightStripBefore, 'status strip container reused locally');
        assert.match(rightStripAfter.querySelector('[data-status-pill="only"]')?.textContent || '', /仅本侧\s*0/);
        assert.match(rightStripAfter.querySelector('[data-status-pill="modified"]')?.textContent || '', /有差异\s*1/);
        assert.match(rightStripAfter.querySelector('[data-status-pill="same"]')?.textContent || '', /相同\s*2/);

        // Check updated row diff pills on right side remain at end of controls and match statuses
        const row0Controls = rightList.querySelector('[data-entry-wrap="right"][data-entry-uid="0"] .wbo-stitch-entry-controls');
        const row1Controls = rightList.querySelector('[data-entry-wrap="right"][data-entry-uid="1"] .wbo-stitch-entry-controls');
        const row3Controls = rightList.querySelector('[data-entry-wrap="right"][data-entry-uid="3"] .wbo-stitch-entry-controls');
        const diff0 = row0Controls.querySelector('[data-open-diff]');
        const diff1 = row1Controls.querySelector('[data-open-diff]');
        const diff3 = row3Controls.querySelector('[data-open-diff]');
        assert.equal(diff0?.textContent.trim(), '有差异');
        assert.ok(diff0?.classList.contains('is-status-modified'));
        assert.equal(diff1?.textContent.trim(), '相同');
        assert.ok(diff1?.classList.contains('is-status-same'));
        assert.equal(diff3?.textContent.trim(), '相同');
        assert.ok(diff3?.classList.contains('is-status-same'));
        assert.equal(row0Controls.children.at(-1), diff0, 'diff pill sits last after switch');
        assert.equal(row1Controls.children.at(-1), diff1, 'diff pill sits last after switch');
        assert.equal(row3Controls.children.at(-1), diff3, 'diff pill sits last after switch');
    } finally {
        handle?.close();
        resetStitchSessionStore();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Batch 2 Item 2: deferred 160ms syntax scan updates indicators locally without tearing down pane, focus, or portals', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1200, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { resetStitchSessionStore } = await import('../src/stitch-draft.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    resetStitchSessionStore();

    const bigEntries = {};
    for (let i = 0; i < 105; i += 1) {
        bigEntries[i] = {
            uid: i,
            comment: `大书条目_${i}`,
            key: [`词_${i}`],
            content: i === 0 ? '<think>未闭合的思考标签' : `普通内容_${i}`,
            disable: false,
            order: 100 + i,
            depth: 4,
            constant: true,
        };
    }
    const bigWb = { entries: bigEntries };
    const settings = normalizeSettings({ mainPanelFont: 'system' });

    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['百条大书'],
            world_names: ['百条大书'],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            oai_settings: {},
            chatCompletionSettings: {},
        }),
    };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, status: 200, json: async () => structuredClone(bigWb) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: ['百条大书'] }),
        onMutation: () => {},
        onRescan: async () => {},
    });

    let handle;
    try {
        handle = openWorldbookStitchModal({ stack: true, leftBook: '百条大书', rightBook: '' });
        await new Promise((r) => setTimeout(r, 40));

        const modal = handle.modal;
        const leftPane = modal.querySelector('[data-stitch-pane="left"]');
        const leftList = modal.querySelector('[data-pane-list="left"]');
        // Deferred syntax scan hasn't fired yet (< 160ms): expand entry 0, focus search, open tools portal
        assert.equal(modal.querySelector('[data-pane-syntax-slot="left"] [data-syntax-panel-toggle]'), null, 'syntax button empty prior to deferred scan');
        leftList.querySelector('[data-toggle-expand="left"][data-uid="0"]').click();
        const expandedPanel = leftList.querySelector('.wbo-stitch-inline-panel[data-inline-panel="left:0"]');
        assert.ok(expandedPanel, 'inline panel opens immediately');
        assert.equal(expandedPanel.querySelector('[data-jump-issue]'), null, 'banner absent before deferred scan');

        const searchInp = leftPane.querySelector('[data-pane-search="left"]');
        searchInp.focus();
        assert.equal(dom.doc.activeElement, searchInp);

        modal.querySelector('[data-stitch-tools-toggle]').click();
        const toolsMenu = dom.doc.querySelector('[data-stitch-tools-menu]');
        assert.ok(toolsMenu, 'tools popover opens in body portal');

        // Wait past 160ms deferred syntax scan
        await new Promise((r) => setTimeout(r, 220));

        assert.equal(modal.querySelector('[data-stitch-pane="left"]'), leftPane, 'deferred syntax scan must NOT replace pane DOM');
        assert.equal(modal.querySelector('[data-pane-list="left"]'), leftList, 'deferred syntax scan must NOT replace list DOM');
        assert.equal(leftList.querySelector('.wbo-stitch-inline-panel[data-inline-panel="left:0"]'), expandedPanel, 'expanded panel DOM preserved');
        assert.equal(dom.doc.activeElement, searchInp, 'search input focus preserved');
        assert.equal(dom.doc.querySelector('[data-stitch-tools-menu]'), toolsMenu, 'open body portal preserved');

        const syntaxBtn = modal.querySelector('[data-pane-syntax-slot="left"] [data-syntax-panel-toggle="left"]');
        assert.ok(syntaxBtn && syntaxBtn.textContent.includes('1'), 'syntax warning badge updates locally');
        const banner = expandedPanel.querySelector('.wbo-stitch-ie-warn-banner[data-jump-issue="left"][data-uid="0"]');
        assert.ok(banner, 'expanded panel gains inline syntax jump banner locally');
        assert.ok(modal.querySelector('[data-stitch-tools-toggle] .wbo-stitch-chrome-dot.is-audit'), 'top chrome audit dot updates locally');
    } finally {
        handle?.close();
        resetStitchSessionStore();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Batch 2 Item 3: switchSideKind preserves dirty drafts on desktop cache rebuild and skips stale cache on low-mem mobile', async () => {
    const { invalidatePhoneLikeCache, isLowMemMobile } = await import('../src/core/env.js');
    const prevTauri = globalThis.__TAURITAVERN__;
    delete globalThis.__TAURITAVERN__;
    invalidatePhoneLikeCache();

    const runScenario = async ({ mobile }) => {
        const dom = installMockNativeFilterDom(
            mobile ? { innerWidth: 390, innerHeight: 844 } : { innerWidth: 1200, innerHeight: 860 },
        );
        if (mobile) globalThis.__TAURITAVERN__ = {};
        else delete globalThis.__TAURITAVERN__;
        invalidatePhoneLikeCache();
        assert.equal(isLowMemMobile(), mobile);

        const prevST = globalThis.SillyTavern;
        const prevFetch = globalThis.fetch;
        const pw = await import('../src/panel-window.js');
        const { normalizeSettings } = await import('../src/core/settings.js');
        const { resetStitchSessionStore } = await import('../src/stitch-draft.js');
        const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
        const prevCallbacks = pw._callbacks;
        resetStitchSessionStore();

        const baseWb = {
            entries: {
                0: { uid: 0, comment: '原始条目标题', key: ['词'], content: '原始正文', disable: false, order: 100, depth: 4, constant: true },
            },
        };
        const settings = normalizeSettings({ mainPanelFont: 'system' });
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => ['缓存草稿书'],
                world_names: ['缓存草稿书'],
                extensionSettings: { worldbook_organizer: settings },
                saveSettingsDebounced: () => {},
                oai_settings: {},
                chatCompletionSettings: {},
            }),
        };
        globalThis.fetch = async (url) => {
            if (String(url).includes('/api/worldinfo/get')) {
                return { ok: true, status: 200, json: async () => structuredClone(baseWb) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };
        pw.bindPanelCallbacks({
            getState: () => ({ settings, worldNames: ['缓存草稿书'] }),
            onMutation: () => {},
            onRescan: async () => {},
        });

        let handle;
        try {
            handle = openWorldbookStitchModal({ stack: true, leftBook: '缓存草稿书', rightBook: '' });
            await new Promise((r) => setTimeout(r, 70));

            const modal = handle.modal;
            modal.querySelector('[data-toggle-expand="left"][data-uid="0"]').click();
            const panel = modal.querySelector('.wbo-stitch-inline-panel[data-inline-panel="left:0"]');
            const titleInput = panel.querySelector('[data-ie-field="title"]');
            const expectedTitle = mobile ? '手机脏草稿标题' : '桌面脏草稿标题';
            titleInput.value = expectedTitle;
            titleInput.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
            panel.querySelector('[data-ie-save]').click();
            await new Promise((r) => setTimeout(r, 30));

            assert.equal(
                modal.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-entry-name')?.textContent,
                expectedTitle,
            );

            // Switch left tab to favorites, then back to worldbook
            modal.querySelector('[data-kind-switch="left"][data-kind="favorites"]').click();
            await new Promise((r) => setTimeout(r, 40));
            modal.querySelector('[data-kind-switch="left"][data-kind="worldbook"]').click();
            await new Promise((r) => setTimeout(r, 60));

            assert.equal(
                modal.querySelector('[data-entry-wrap="left"][data-entry-uid="0"] .wbo-stitch-entry-name')?.textContent,
                expectedTitle,
                `switching tabs back must keep dirty draft (${mobile ? 'mobile' : 'desktop'})`,
            );
        } finally {
            handle?.close();
            resetStitchSessionStore();
            pw.bindPanelCallbacks(prevCallbacks);
            globalThis.SillyTavern = prevST;
            globalThis.fetch = prevFetch;
            dom.restore();
        }
    };

    try {
        await runScenario({ mobile: false });
        await runScenario({ mobile: true });
    } finally {
        if (prevTauri === undefined) delete globalThis.__TAURITAVERN__;
        else globalThis.__TAURITAVERN__ = prevTauri;
        invalidatePhoneLikeCache();
    }
});

test('Batch 2 Item 4: presetGroupMenu closes via attachDismiss and leaves zero orphan portals on item click or modal close', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 820 });
    globalThis.HTMLInputElement.prototype.select = () => {};
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { createEmptyPresetData } = await import('../src/core/stitch.js');
    const { resetStitchSessionStore } = await import('../src/stitch-draft.js');
    const { openWorldbookStitchModal } = await import('../src/panel-stitch.js');
    const prevCallbacks = pw._callbacks;
    resetStitchSessionStore();

    const preset = createEmptyPresetData();
    preset.prompts.push({ identifier: 'p1', name: '预设条目', role: 'system', content: '正文' });
    preset.prompt_order = [{ character_id: 100001, order: [{ identifier: 'p1', enabled: true }] }];
    preset.extensions = {
        presetPromptGroups: {
            version: 1,
            stitchLayout: true,
            groups: [{ id: 'g1', name: '测试预设分组', enabled: true }],
            assignments: { p1: 'g1' },
        },
    };
    const settings = normalizeSettings({ mainPanelFont: 'system' });
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => [],
            world_names: [],
            getPresetManager: (type) => (type === 'openai' ? { getAllPresets: () => ['分组预设'] } : null),
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            oai_settings: {},
            chatCompletionSettings: {},
        }),
    };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/presets/get')) {
            return { ok: true, status: 200, json: async () => structuredClone(preset) };
        }
        if (String(url).includes('/api/settings/get')) {
            return { ok: true, status: 200, json: async () => ({ openai_setting_names: ['分组预设'], openai_settings: [JSON.stringify(preset)] }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    pw.bindPanelCallbacks({
        getState: () => ({ settings, worldNames: [] }),
        onMutation: () => {},
        onRescan: async () => {},
    });

    let handle;
    try {
        handle = openWorldbookStitchModal({ stack: true, leftBook: '分组预设', leftKind: 'preset', rightBook: '' });
        await new Promise((r) => setTimeout(r, 80));

        const moreBtn = handle.modal.querySelector('[data-preset-group-more="left"][data-group-id="g1"]');
        assert.ok(moreBtn, 'preset group more button renders');
        moreBtn.click();
        assert.equal(dom.doc.querySelectorAll('.wbo-stitch-group-more-menu').length, 1, 'menu opens on document.body');

        dom.doc.querySelector('.wbo-stitch-group-more-menu [data-preset-group-rename="left"]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(dom.doc.querySelectorAll('.wbo-stitch-group-more-menu').length, 0, 'menu portal removed immediately on action click');
        assert.ok(dom.doc.querySelector('.wbo-prompt-modal'), 'rename prompt opened');
        dom.doc.querySelector('.wbo-prompt-modal .wbo-modal-close')?.click();
        await new Promise((r) => setTimeout(r, 20));

        // Reopen menu and close workbench modal -> attachDismiss cleans up portal
        moreBtn.click();
        assert.equal(dom.doc.querySelectorAll('.wbo-stitch-group-more-menu').length, 1, 'menu reopens');
        handle.close();
        assert.equal(dom.doc.querySelectorAll('.wbo-stitch-group-more-menu').length, 0, 'handle.close removes group menu portal');
    } finally {
        handle?.close();
        resetStitchSessionStore();
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('Batch 2 Item 5: manager modal intercepts close, native open, filter switch, and search when accordion preview has dirty edits', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 820 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevSetTimeout = globalThis.setTimeout;
    const prevClearTimeout = globalThis.clearTimeout;
    const item5Timers = new Set();
    globalThis.setTimeout = (fn, ms, ...args) => {
        const id = prevSetTimeout((...a) => {
            item5Timers.delete(id);
            fn(...a);
        }, ms, ...args);
        item5Timers.add(id);
        return id;
    };
    globalThis.clearTimeout = (id) => {
        item5Timers.delete(id);
        return prevClearTimeout(id);
    };
    const { buildCharacterBindingIndex, classifyWorldbooks, normalizeSettings, SPECIAL_GROUPS } = await import('./core-prelude.mjs');
    const panelMod = await import('../src/panel.js');

    const settings = normalizeSettings({
        showCharBooks: false,
        activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
        groups: [{ id: 'g_custom', name: '剧情组', color: '#5b8def', collapsed: false }],
        assignments: { '剧情书': 'g_custom' },
    });
    const worldNames = ['通用书', '剧情书'];
    const worldMap = {
        通用书: { entries: { 0: { uid: 0, comment: '条目零', key: ['甲'], content: '原始正文', order: 100, displayIndex: 0 } } },
        剧情书: { entries: { 0: { uid: 0, comment: '剧情条', key: ['乙'], content: '剧情正文', order: 100, displayIndex: 0 } } },
    };

    const editorSelect = dom.doc.createElement('select');
    editorSelect.id = 'world_editor_select';
    const blankOpt = dom.doc.createElement('option');
    blankOpt.value = '';
    blankOpt.textContent = '';
    blankOpt.selected = true;
    editorSelect.appendChild(blankOpt);
    for (const [idx, name] of worldNames.entries()) {
        const opt = dom.doc.createElement('option');
        opt.value = String(idx);
        opt.textContent = name;
        editorSelect.appendChild(opt);
    }
    dom.doc.body.appendChild(editorSelect);

    globalThis.SillyTavern = {
        getContext: () => ({
            characters: [],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
            getWorldInfoNames: () => [...worldNames],
            world_names: [...worldNames],
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('/api/worldinfo/get')) {
            const name = init.body ? JSON.parse(init.body).name : '';
            return { ok: true, status: 200, json: async () => structuredClone(worldMap[name] || { entries: {} }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    const computeState = () => {
        const bindingMap = buildCharacterBindingIndex({
            characters: [],
            charLore: [],
            cachedCharBindings: {},
            worldNamesSet: new Set(worldNames),
        });
        return {
            settings,
            bindingMap,
            classification: classifyWorldbooks({ worldNames, bindingMap, personaMap: new Map(), settings }),
        };
    };

    let state = computeState();
    panelMod.bindPanelCallbacks({
        getState: () => state,
        onMutation: async () => { state = computeState(); panelMod.renderEmbeddedPanel(); },
        onRescan: async () => {},
    });

    try {
        panelMod.openManagerModal();
        dom.doc.querySelector('.wbo-book-item[data-book="通用书"] .wbo-book-main').click();
        await new Promise((r) => prevSetTimeout(r, 30));

        const previewEl = dom.doc.querySelector('.wbo-book-item[data-book="通用书"] .wbo-book-preview');
        previewEl.querySelector('[data-acc-toggle="0"]').click();
        await new Promise((r) => prevSetTimeout(r, 20));
        const contentTa = previewEl.querySelector('[data-acc-field="content"]');
        contentTa.value = '未保存正文草稿';
        contentTa.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));

        // 1. Close button (×) -> Cancel preserves modal & dirty edit
        dom.doc.querySelector('#wbo-manager-overlay .wbo-modal-close').click();
        await new Promise((r) => prevSetTimeout(r, 20));
        assert.ok(dom.doc.querySelector('.wbo-confirm-modal'), 'close opens dirty confirm modal');
        dom.doc.querySelector('.wbo-confirm-modal [data-wbo-confirm-cancel]').click();
        await new Promise((r) => prevSetTimeout(r, 20));
        assert.ok(dom.doc.getElementById('wbo-manager-overlay'), 'cancel keeps manager open');
        assert.equal(previewEl.querySelector('[data-acc-field="content"]')?.value, '未保存正文草稿');

        // 2. Group filter switch -> Cancel aborts filter mutation & keeps dirty edit
        dom.doc.querySelector('#wbo-mgr-pills [data-action="select-filter"][data-group-id="g_custom"]').click();
        await new Promise((r) => prevSetTimeout(r, 20));
        assert.ok(dom.doc.querySelector('.wbo-confirm-modal'), 'filter switch opens dirty confirm modal');
        dom.doc.querySelector('.wbo-confirm-modal [data-wbo-confirm-cancel]').click();
        await new Promise((r) => prevSetTimeout(r, 20));
        assert.equal(settings.activeFilterGroupId, SPECIAL_GROUPS.DEFAULT, 'canceled filter switch leaves activeFilterGroupId intact');
        assert.equal(previewEl.querySelector('[data-acc-field="content"]')?.value, '未保存正文草稿');

        // 3. Debounced search input -> Cancel restores previous query & keeps dirty edit
        const searchInp = dom.doc.getElementById('wbo-mgr-search-input');
        searchInp.value = '剧情';
        searchInp.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        await new Promise((r) => prevSetTimeout(r, 110));
        assert.ok(dom.doc.querySelector('.wbo-confirm-modal'), 'search opens dirty confirm modal');
        dom.doc.querySelector('.wbo-confirm-modal [data-wbo-confirm-cancel]').click();
        await new Promise((r) => prevSetTimeout(r, 20));
        assert.equal(searchInp.value, '', 'canceled search restores prior input value');
        assert.equal(previewEl.querySelector('[data-acc-field="content"]')?.value, '未保存正文草稿');

        // 4. onOpenNative -> Cancel keeps manager open without selecting world; Confirm opens native & closes manager
        previewEl.querySelector('[data-acc-native]').click();
        await new Promise((r) => prevSetTimeout(r, 20));
        assert.ok(dom.doc.querySelector('.wbo-confirm-modal'), 'open native opens dirty confirm modal');
        dom.doc.querySelector('.wbo-confirm-modal [data-wbo-confirm-cancel]').click();
        await new Promise((r) => prevSetTimeout(r, 20));
        assert.ok(dom.doc.getElementById('wbo-manager-overlay'), 'cancel open native keeps manager open');
        assert.equal(editorSelect.value, '', 'canceled open native must not switch editor select');

        previewEl.querySelector('[data-acc-native]').click();
        await new Promise((r) => prevSetTimeout(r, 20));
        dom.doc.querySelector('.wbo-confirm-modal [data-wbo-confirm-ok]').click();
        await new Promise((r) => prevSetTimeout(r, 20));
        assert.equal(dom.doc.getElementById('wbo-manager-overlay'), null, 'confirm open native closes manager modal');
        assert.equal(editorSelect.value, '0', 'confirmed open native switches host editor select');
    } finally {
        for (const id of [...item5Timers]) prevClearTimeout(id);
        item5Timers.clear();
        globalThis.setTimeout = prevSetTimeout;
        globalThis.clearTimeout = prevClearTimeout;
        panelMod.teardownPanels();
        globalThis.fetch = prevFetch;
        globalThis.SillyTavern = prevST;
        dom.restore();
    }
});

test('Batch 2 Item 6: captureExternalWorldbookSwitchForActiveChat prevents cross-save pollution and self-write window renews after slow disk edit', async () => {
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevDateNow = Date.now;
    const {
        applyWorldbookTogglePlan,
        captureExternalWorldbookSwitchForActiveChat,
        isWithinSelfWriteWindow,
        saveWorldbookEntryEdit,
    } = await import('../src/entry-groups/host.js');

    let now = 1_000_000;
    Date.now = () => now;

    const worldbook = {
        entries: {
            0: { uid: 0, comment: '普通记忆', key: ['甲'], keysecondary: [], content: '原始内容', disable: false, displayIndex: 0 },
        },
    };
    const saveAMetadata = {};
    const saveBMetadata = {};
    let activeChatId = 'save-A';
    let activeMetadata = saveAMetadata;
    let releaseGet = null;

    const extensionSettings = {
        worldbook_entry_groups: {
            autoSwitchOnChatChange: true,
            books: {
                主书: {
                    groups: [{ id: 'g1', name: '手工组', mode: 'normal' }],
                    assignments: { 0: 'g1' },
                },
            },
            chatProfiles: {},
        },
    };

    globalThis.SillyTavern = {
        getContext: () => ({
            characters: [{ avatar: 'Hero.png', name: '主角', data: { extensions: { world: '主书' } } }],
            characterId: 0,
            chatId: activeChatId,
            chatMetadata: activeMetadata,
            extensionSettings,
            saveSettingsDebounced: () => {},
            saveMetadata: async () => {},
            getWorldInfoNames: () => ['主书'],
            world_names: ['主书'],
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        }),
    };

    let holdGet = true;
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u.includes('/api/worldinfo/get')) {
            if (holdGet) {
                await new Promise((resolve) => { releaseGet = resolve; });
            }
            return { ok: true, status: 200, json: async () => structuredClone(worldbook) };
        }
        if (u.includes('/api/worldinfo/edit')) {
            // Simulate slow disk write (> 1200ms) so pre-fetch _selfWriteGuardUntil expires mid-request
            now += 1500;
            Object.assign(worldbook, structuredClone(JSON.parse(init.body).data));
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    try {
        // 1. Cross-save async race: switching chat save while /api/worldinfo/get is in flight drops stale capture
        const pendingCapture = captureExternalWorldbookSwitchForActiveChat('主书');
        await new Promise((r) => setTimeout(r, 15));
        activeChatId = 'save-B';
        activeMetadata = saveBMetadata;
        releaseGet?.();
        const raceRes = await pendingCapture;
        assert.equal(raceRes, null, 'switching chatId mid-fetch discards stale external switch capture');
        assert.equal(saveBMetadata.worldbook_entry_groups, undefined, 'save-B chatMetadata remains unpolluted');

        // 2. Slow disk write (> 1200ms) renews _selfWriteGuardUntil after /api/worldinfo/edit completes
        holdGet = false;
        const toggleRes = await applyWorldbookTogglePlan('主书', new Map([['0', true]]));
        assert.equal(toggleRes.ok, true);
        assert.equal(isWithinSelfWriteWindow(), true, 'toggle write renews 1200ms self-write window after slow fetch');
        assert.equal(await captureExternalWorldbookSwitchForActiveChat('主书'), null, 'renewed guard suppresses immediate follow-up capture');

        now += 2000; // expire toggle window cleanly before next edit
        assert.equal(isWithinSelfWriteWindow(), false);
        const editRes = await saveWorldbookEntryEdit('主书', '0', { content: '更新后的正文' });
        assert.equal(editRes.ok, true);
        assert.equal(isWithinSelfWriteWindow(), true, 'entry edit renews 1200ms self-write window after slow fetch');
    } finally {
        Date.now = prevDateNow;
        globalThis.fetch = prevFetch;
        globalThis.SillyTavern = prevST;
    }
});
