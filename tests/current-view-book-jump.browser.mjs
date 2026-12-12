import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

test('mobile current-view priority and shared favorite height follow the picker contract', async t => {
    const longNames = Array.from({ length: 12 }, (_, index) => '长收藏' + String(index + 1).padStart(2, '0'));
    const names = ['AliceLore', '全局收藏', '短收藏甲', '短收藏乙', '普通甲', '普通乙', ...longNames];
    const assignments = { 短收藏甲: 'story', 短收藏乙: 'story', 普通甲: 'style', 普通乙: 'style', ...Object.fromEntries(longNames.map(name => [name, 'story'])) };
    const server = createMockStServer();
    const baseUrl = await server.start();
    t.after(() => server.stop());
    const pluginRoot = resolve(process.env.WBO_C_PLUGIN_DIR || '.');
    for (const file of ['src/native-filter.js', 'src/native-filter/foreign-book-jump.js',
        'src/native-filter/grouped-select-control.js', 'src/native-filter/book-jump-priority.js']) {
        const response = await fetch(baseUrl + '/scripts/extensions/third-party/worldbook-organizer/' + file);
        assert.ok(response.ok);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(resolve(pluginRoot, file)), file);
    }
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    await resetAndBoot(cdp, baseUrl, {
        viewport: VIEWPORTS.mobile,
        seed: createDefaultSeed({
            selected_world_info: ['全局收藏'],
            worldbooks: Object.fromEntries(names.map(name => [name, { entries: {} }])),
            pluginSettings: {
                autoScanNewCharacters: false, foreignDropdownBar: true, foreignDropdownBarMigrated: true,
                showForeignComboShortcut: false, showCharBooks: false, globalPresets: [], assignments, charBookOverrides: { '全局收藏': 'include_in_char' },
                groups: [{ id: 'character', name: '角色书' }, { id: 'global', name: '全局组' },
                    { id: 'story', name: '剧情' }, { id: 'style', name: '文风' }],
                pinnedBooks: ['全局收藏', '短收藏甲', '短收藏乙'],
                pinCurrentChatCharBookInEditor: true, allGroupsExpandLimit: 8,
            },
        }),
    });
    await cdp.evalFn(bookNames => {
        const dock = document.createElement('aside');
        dock.id = 'book-fixture';
        dock.setAttribute('role', 'dialog');
        dock.setAttribute('aria-label', '角色档案与世界书一体页');
        dock.style.cssText = 'position:fixed;top:54px;left:0;right:0;width:100vw;max-height:calc(100dvh - 64px);z-index:3053;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box';
        const row = document.createElement('div');
        row.className = 'fixture-active-books-row';
        const select = document.createElement('select');
        select.className = 'fixture-current-book-jump-select';
        select.add(new Option('当前查看：全局收藏', '全局收藏'));
        for (const name of bookNames.filter(item => item !== '全局收藏')) {
            select.add(new Option(name + (name === '全局收藏' ? '（生效中）' : '（未启用）'), name));
        }
        row.append(select);
        dock.append(row);
        document.body.append(dock);
    }, names);
    const trigger = '#book-fixture .wbo-popup-select-trigger';
    await waitForCondition(cdp, () => document.querySelectorAll('#book-fixture .wbo-popup-select-trigger').length === 1);
    await cdp.clickSelector(trigger);
    const all = await cdp.evalFn(() => {
        const list = document.querySelector('#book-fixture .wbo-mp-list');
        const values = [...list.querySelectorAll('[data-pop-val]')].map(row => row.dataset.popVal);
        return {
            values,
            bare: [...list.querySelectorAll('.wbo-mp-bare-sec [data-pop-val]')].map(row => row.dataset.popVal),
            groups: [...list.querySelectorAll('.wbo-mp-sec:not(.wbo-mp-bare-sec)')].map(section => [
                Number(section.querySelector('.wbo-group-count')?.textContent),
                section.querySelectorAll('[data-pop-val]').length,
            ]),
            globalPinned: document.querySelector('#book-fixture [data-pop-pin="全局收藏"]')?.classList.contains('is-pinned'),
            globalStatus: document.querySelector('#book-fixture [data-pop-pin="全局收藏"]')?.closest('.wbo-mp-row')?.querySelector('.wbo-s2-badge')?.textContent,
        };
    });
    assert.deepEqual(all.bare, ['AliceLore', '全局收藏'], JSON.stringify(all));
    assert.deepEqual(all.values.slice(0, 2), ['AliceLore', '全局收藏']);
    const roleLine = await cdp.evalFn(() => {
        const button = document.querySelector('#book-fixture [data-pop-val="AliceLore"]');
        const row = button.closest('.wbo-mp-row').getBoundingClientRect();
        const global = document.querySelector('#book-fixture [data-pop-val="全局收藏"]').closest('.wbo-mp-row').getBoundingClientRect();
        const title = button.querySelector('.wbo-mp-row-title').getBoundingClientRect();
        const sub = button.querySelector('.wbo-mp-row-sub');
        const subtitle = sub.getBoundingClientRect();
        const center = box => (box.top + box.bottom) / 2;
        return { inline: sub.classList.contains('is-inline'), row: row.height, global: global.height,
            centerDelta: Math.abs(center(title) - center(subtitle)), visible: subtitle.top >= row.top && subtitle.bottom <= row.bottom,
            nextToTitle: subtitle.left >= title.right, fullLabel: button.title, subtitle: sub.textContent };
    });
    assert.equal(roleLine.inline, true);
    assert.equal(roleLine.visible, true, JSON.stringify(roleLine));
    assert.equal(roleLine.nextToTitle, true, JSON.stringify(roleLine));
    assert.ok(roleLine.centerDelta <= 3 && Math.abs(roleLine.row - roleLine.global) <= 1, JSON.stringify(roleLine));
    assert.ok(roleLine.fullLabel.includes(roleLine.subtitle));
    t.diagnostic(JSON.stringify({ roleLine }));
    assert.ok(all.values.indexOf('普通甲') > all.values.indexOf('全局收藏'));
    assert.equal(new Set(all.values).size, all.values.length);
    assert.equal(all.globalPinned, true);
    assert.equal(all.globalStatus, '已全局');
    assert.ok(all.groups.every(([count, rows]) => count === rows), JSON.stringify(all.groups));

    await cdp.evalFn(async () => {
        const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
        native.closeAllOpenWorldDropdowns();
        native.applyAllNativeWorldFilters(native._latestClassification, { ...native._latestSettings, pinCurrentChatCharBookInEditor: false, showCharBooks: true });
    });
    await cdp.clickSelector(trigger);
    const noRolePriority = await cdp.evalFn(() => ({
        bare: [...document.querySelectorAll('#book-fixture .wbo-mp-bare-sec [data-pop-val]')].map(row => row.dataset.popVal),
        grouped: [...document.querySelectorAll('#book-fixture .wbo-mp-sec:not(.wbo-mp-bare-sec) [data-pop-val]')].map(row => row.dataset.popVal),
        groupTitles: [...document.querySelectorAll('#book-fixture .wbo-mp-sec:not(.wbo-mp-bare-sec) .wbo-group-name')].map(node => node.textContent),
    }));
    assert.deepEqual(noRolePriority.bare, ['全局收藏']);
    assert.ok(noRolePriority.groupTitles.includes('角色世界书'), JSON.stringify(noRolePriority));

    await cdp.evalFn(async () => {
        const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
        native.closeAllOpenWorldDropdowns();
        native.applyAllNativeWorldFilters(native._latestClassification, { ...native._latestSettings, pinCurrentChatCharBookInEditor: true, showCharBooks: false });
    });
    await cdp.clickSelector(trigger);
    const allHeight = await cdp.evalFn(() => document.querySelector('#book-fixture .wbo-mp-list').clientHeight);
    await cdp.clickSelector('#book-fixture [data-pop-pill="__pinned__"]');
    const favorites = await cdp.evalFn(() => {
        const list = document.querySelector('#book-fixture .wbo-mp-list');
        const section = list.querySelector('.wbo-mp-sec');
        return {
            count: Number(section.querySelector('.wbo-group-count').textContent),
            rows: [...section.querySelectorAll('[data-pop-val]')].map(row => row.dataset.popVal),
            notes: [...section.querySelectorAll('.wbo-dd-group-note')].map(node => node.textContent),
            height: list.clientHeight,
            scrollHeight: list.scrollHeight,
            sectionHeight: section.getBoundingClientRect().height,
        };
    });
    assert.deepEqual(favorites.rows, ['短收藏甲', '短收藏乙']);
    assert.equal(favorites.count, favorites.rows.length);
    assert.equal(favorites.notes.length, 1);
    assert.match(favorites.notes[0], /1 本已在「全局世界书」中/);
    assert.ok(favorites.height <= favorites.sectionHeight + 4, JSON.stringify({ allHeight, favorites }));
    assert.ok(favorites.scrollHeight <= favorites.height + 1);
    assert.ok(allHeight > favorites.height + 20, JSON.stringify({ allHeight, favorites }));
    await cdp.clickSelector('#book-fixture [data-pop-toggle="__pinned__"]');
    const collapsed = await cdp.evalFn(() => {
        const list = document.querySelector('#book-fixture .wbo-mp-list');
        return [list.clientHeight, list.querySelector('.wbo-mp-sec-head').getBoundingClientRect().height,
            list.querySelectorAll('[data-pop-val]').length,
            list.querySelector('[data-pop-toggle="__pinned__"]').getAttribute('aria-expanded')];
    });
    assert.equal(collapsed[2], 0);
    assert.equal(collapsed[3], 'false');
    assert.ok(collapsed[0] <= collapsed[1] + 4, JSON.stringify(collapsed));
    await cdp.evalFn(async () => {
        const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
        for (const [name, meta] of native._latestClassification.byName) meta.isPinned = name === '全局收藏';
        native._latestSettings.pinnedBooks = ['全局收藏'];
        native.closeAllOpenWorldDropdowns();
        native.applyAllNativeWorldFilters(native._latestClassification, native._latestSettings);
    });
    await cdp.clickSelector(trigger);
    await cdp.evalFn(() => {
        if (document.querySelector('#book-fixture .wbo-mp-list')?.dataset.wboActivePill !== '__pinned__') {
            document.querySelector('#book-fixture [data-pop-pill="__pinned__"]')?.click();
        }
    });
    if (await cdp.evalFn(() => document.querySelector('#book-fixture [data-pop-toggle="__pinned__"]')?.getAttribute('aria-expanded') !== 'true')) {
        await cdp.clickSelector('#book-fixture [data-pop-toggle="__pinned__"]');
    }
    const allGlobalFavorites = await cdp.evalFn(() => {
        const list = document.querySelector('#book-fixture .wbo-mp-list');
        const section = list?.querySelector('.wbo-mp-sec');
        const body = section?.querySelector('.wbo-mp-sec-body');
        return {
            activePill: list?.dataset.wboActivePill,
            hasSection: Boolean(section),
            sectionHtml: list?.innerHTML.slice(0, 1000) || '',
            count: section ? Number(section.querySelector('.wbo-group-count').textContent) : null,
            rows: section?.querySelectorAll('[data-pop-val]').length ?? null,
            headingNotes: [...(section?.querySelectorAll('.wbo-dd-group-note') || [])].map(node => node.textContent),
            bodyNotes: body?.querySelectorAll('.wbo-dd-group-note').length ?? null,
            bodyText: body?.textContent.trim() ?? null,
        };
    });
    t.diagnostic(JSON.stringify({ allGlobalFavorites }));
    assert.equal(allGlobalFavorites.hasSection, true, JSON.stringify(allGlobalFavorites));
    assert.equal(allGlobalFavorites.count, 0, JSON.stringify(allGlobalFavorites));
    assert.equal(allGlobalFavorites.rows, 0, JSON.stringify(allGlobalFavorites));
    assert.equal(allGlobalFavorites.headingNotes.length, 1, JSON.stringify(allGlobalFavorites));
    assert.match(allGlobalFavorites.headingNotes[0], /1 本已在「全局世界书」中/);
    assert.equal(allGlobalFavorites.bodyNotes, 0, JSON.stringify(allGlobalFavorites));
    assert.equal(allGlobalFavorites.bodyText, '暂无可在此处显示的收藏世界书');
    assert.doesNotMatch(allGlobalFavorites.bodyText, /\d/);
    await cdp.evalFn(async namesToPin => {
        const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
        for (const name of namesToPin) {
            const meta = native._latestClassification.byName.get(name);
            if (meta) meta.isPinned = true;
        }
        for (const name of ['短收藏甲', '短收藏乙']) {
            const meta = native._latestClassification.byName.get(name);
            if (meta) meta.isPinned = true;
        }
        native._latestSettings.pinnedBooks = ['全局收藏', '短收藏甲', '短收藏乙', ...namesToPin];
        native.closeAllOpenWorldDropdowns();
        native.applyAllNativeWorldFilters(native._latestClassification, native._latestSettings);
    }, longNames);
    await cdp.clickSelector(trigger);
    await cdp.evalFn(() => {
        if (document.querySelector('#book-fixture .wbo-mp-list')?.dataset.wboActivePill !== '__pinned__') {
            document.querySelector('#book-fixture [data-pop-pill="__pinned__"]')?.click();
        }
    });
    if (await cdp.evalFn(() => document.querySelector('#book-fixture [data-pop-toggle="__pinned__"]')?.getAttribute('aria-expanded') !== 'true')) {
        await cdp.clickSelector('#book-fixture [data-pop-toggle="__pinned__"]');
    }
    const longFavorites = await cdp.evalFn(async namesToCheck => {
        const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
        const list = document.querySelector('#book-fixture .wbo-mp-list');
        const maximum = Math.min(Math.round(innerHeight * 0.58), 480);
        list.scrollTop = list.scrollHeight;
        return { count: Number(list.querySelector('.wbo-group-count').textContent),
            rows: list.querySelectorAll('[data-pop-val]').length, height: list.clientHeight,
            scrollHeight: list.scrollHeight, maximum, scrollTop: list.scrollTop,
            maxScroll: list.scrollHeight - list.clientHeight, settingsLongCount: native._latestSettings.pinnedBooks.filter(name => namesToCheck.includes(name)).length, metadataPins: namesToCheck.map(name => [name, native._latestClassification.byName.get(name)?.isPinned]), pills: [...document.querySelectorAll('#book-fixture [data-pop-pill]')].map(button => button.dataset.popPill) };
    }, longNames);
    t.diagnostic(JSON.stringify({ longFavorites }));
    assert.equal(longFavorites.count, 14, JSON.stringify(longFavorites));
    assert.equal(longFavorites.rows, 14);
    assert.ok(longFavorites.height <= longFavorites.maximum + 1, JSON.stringify(longFavorites));
    assert.ok(longFavorites.scrollHeight > longFavorites.height, JSON.stringify(longFavorites));
    assert.ok(Math.abs(longFavorites.scrollTop - longFavorites.maxScroll) <= 2, JSON.stringify(longFavorites));

    await cdp.evalFn(async () => {
        const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
        native.closeAllOpenWorldDropdowns();
        const dialog = document.createElement('dialog');
        dialog.id = 'shared-picker-fixture';
        const select = document.createElement('select');
        select.add(new Option('请选择世界书', ''));
        select.add(new Option('短收藏甲', '短收藏甲'));
        select.add(new Option('短收藏乙', '短收藏乙'));
        dialog.append(select);
        document.body.append(dialog);
        dialog.showModal();
        native.attachGroupedSelectControl(select);
    });
    const sharedTrigger = '#shared-picker-fixture .wbo-popup-select-trigger';
    await waitForCondition(cdp, () => document.querySelectorAll('#shared-picker-fixture .wbo-popup-select-trigger').length === 1);
    await cdp.clickSelector(sharedTrigger);
    await cdp.clickSelector('#shared-picker-fixture [data-pop-pill="__pinned__"]');
    const shared = await cdp.evalFn(() => {
        const list = document.querySelector('#shared-picker-fixture .wbo-mp-list');
        const section = list.querySelector('.wbo-mp-sec');
        return { count: Number(section.querySelector('.wbo-group-count').textContent),
            rows: section.querySelectorAll('[data-pop-val]').length, height: list.clientHeight,
            scrollHeight: list.scrollHeight, sectionHeight: section.getBoundingClientRect().height };
    });
    assert.equal(shared.count, 2);
    assert.equal(shared.rows, 2);
    assert.ok(shared.height <= shared.sectionHeight + 4, JSON.stringify(shared));
    assert.ok(shared.scrollHeight <= shared.height + 1);
    await cdp.clickSelector('#shared-picker-fixture [data-pop-toggle="__pinned__"]');
    const sharedCollapsed = await cdp.evalFn(() => {
        const list = document.querySelector('#shared-picker-fixture .wbo-mp-list');
        return [list.clientHeight, list.querySelector('.wbo-mp-sec-head').getBoundingClientRect().height];
    });
    assert.ok(sharedCollapsed[0] <= sharedCollapsed[1] + 4, JSON.stringify(sharedCollapsed));
    await cdp.evalFn(async () => {
        const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
        native.closeAllOpenWorldDropdowns();
        document.querySelector('#shared-picker-fixture').close();
    });
    t.diagnostic(JSON.stringify({ all, noRolePriority, allHeight, favorites, collapsed, longFavorites, shared, sharedCollapsed }));
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
});
