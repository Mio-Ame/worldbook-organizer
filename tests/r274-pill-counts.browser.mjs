import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

const names = ['挂载甲', '挂载乙', '挂载丙', '收藏甲', '剧情甲', '剧情乙', '文风甲'];
const seedOptions = {
    characters: [],
    worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
    selected_world_info: ['挂载甲', '挂载乙', '挂载丙'],
    pluginSettings: {
        autoScanNewCharacters: false,
        showCharBooks: true,
        groups: [{ id: 'story', name: '剧情' }, { id: 'style', name: '文风' }],
        assignments: { '收藏甲': 'story', '剧情甲': 'story', '剧情乙': 'story', '文风甲': 'style' },
        pinnedBooks: ['收藏甲', '挂载甲'],
        globalHiddenGroupIds: [],
        editorHiddenGroupIds: [],
    },
};

async function withHost(viewport, run, query = '') {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport, query, seed: createDefaultSeed(seedOptions) });
        await run(cdp);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

async function assertMobilePills(cdp, expectedLabels) {
    const snapshot = await cdp.evalFn(() => {
        const bar = document.getElementById('wbo-mp-pills');
        return {
            labels: [...(bar?.querySelectorAll('.wbo-pill') || [])].map((el) => el.textContent.trim()),
            countNodes: bar?.querySelectorAll('.wbo-pill-count').length || 0,
        };
    });
    assert.equal(snapshot.countNodes, 0, JSON.stringify(snapshot));
    assert.deepEqual(snapshot.labels, expectedLabels, JSON.stringify(snapshot));
}

test('274 mobile picker pills are names only and section counts equal rendered rows in All, group, and favorites views', async (t) => {
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, async (cdp) => {
        await waitForCondition(cdp, () => document.getElementById('wbo-mobile-editor-trigger'));
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-pills .wbo-pill'));
        await assertMobilePills(cdp, ['全部', '已收藏', '全局世界书', '剧情', '文风']);

        const all = await cdp.evalFn(() => [...document.querySelectorAll('#wbo-mp-list .wbo-mp-sec-head')].map((head) => {
            const section = head.closest('.wbo-mp-sec');
            return {
                name: head.querySelector('.wbo-group-name')?.textContent.trim(),
                count: Number(head.querySelector('.wbo-group-count')?.textContent),
                rows: section.querySelectorAll(':scope > .wbo-mp-sec-body > .wbo-mp-row').length,
                expanded: head.getAttribute('aria-expanded'),
            };
        }));
        assert.ok(all.length >= 3, JSON.stringify(all));
        assert.ok(all.every((section) => section.count === ({ '全局世界书': 3, '剧情': 3, '文风': 1 }[section.name])
            && (section.expanded !== 'true' || section.count === section.rows)), JSON.stringify(all));
        assert.deepEqual(Object.fromEntries(all.map(({ name, count }) => [name, count])),
            { '全局世界书': 3, '剧情': 3, '文风': 1 }, JSON.stringify(all));

        await cdp.evalFn(() => document.querySelector('#wbo-mp-pills [data-mp-pill=\"story\"]').click());
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list [data-mp-toggle=\"story\"]'));
        await assertMobilePills(cdp, ['全部', '已收藏', '全局世界书', '剧情', '文风']);
        const group = await cdp.evalFn(() => {
            const head = document.querySelector('#wbo-mp-list [data-mp-toggle=\"story\"]');
            return {
                count: Number(head?.querySelector('.wbo-group-count')?.textContent),
                rows: head?.closest('.wbo-mp-sec')?.querySelectorAll(':scope > .wbo-mp-sec-body > .wbo-mp-row').length || 0,
            };
        });
        assert.deepEqual(group, { count: 3, rows: 3 }, JSON.stringify(group));

        await cdp.evalFn(() => document.querySelector('#wbo-mp-pills [data-mp-pill=\"__pinned__\"]').click());
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list [data-mp-toggle=\"__pinned__\"]'));
        await assertMobilePills(cdp, ['全部', '已收藏', '全局世界书', '剧情', '文风']);
        const favorites = await cdp.evalFn(() => {
            const head = document.querySelector('#wbo-mp-list [data-mp-toggle=\"__pinned__\"]');
            return {
                count: Number(head?.querySelector('.wbo-group-count')?.textContent),
                rows: head?.closest('.wbo-mp-sec')?.querySelectorAll(':scope > .wbo-mp-sec-body > .wbo-mp-row').length || 0,
                expanded: head?.getAttribute('aria-expanded') === 'true',
            };
        });
        assert.equal(favorites.count, 1, JSON.stringify(favorites));
        if (favorites.expanded) assert.equal(favorites.rows, favorites.count, JSON.stringify(favorites));
        t.diagnostic(JSON.stringify({ all, group, favorites }));
    }, 'mobile=1');
});

test('274 desktop editor and shared editor popover pills hide counts while group headings retain exact counts', async (t) => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            if (!jQuery('#world_editor_select').data('select2')) jQuery('#world_editor_select').select2({ width: '100%', closeOnSelect: false });
            jQuery('#world_editor_select').select2('open');
        });
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown[data-wbo-instance-role=\"editor\"] .wbo-dd-filter-bar'));
        const native = await cdp.evalFn(() => {
            const root = document.querySelector('.select2-dropdown[data-wbo-instance-role=\"editor\"]');
            const bar = root?.querySelector('.wbo-dd-filter-bar');
            const heads = [...(root?.querySelectorAll('.wbo-dd-group-head[data-wbo-dd-group]') || [])]
                .filter((head) => head.closest('li.select2-results__option--group'))
                .map((head) => {
                    const group = head.closest('li.select2-results__option--group');
                    const rows = [...group.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')]
                        .filter((row) => !row.classList.contains('wbo-dd-forced-hidden') && !row.classList.contains('wbo-dd-group-hidden'));
                    const match = head.textContent.match(/\((\d+)\)/);
                    return { label: head.textContent.trim(), count: match ? Number(match[1]) : null, rows: rows.length };
                });
            return {
                labels: [...(bar?.querySelectorAll('[data-wbo-pill]') || [])].map((el) => el.textContent.trim()),
                countNodes: bar?.querySelectorAll('.wbo-pill-count').length || 0,
                heads,
            };
        });
        assert.equal(native.countNodes, 0, JSON.stringify(native));
        assert.ok(native.heads.length >= 2 && native.heads.every((head) => head.count === head.rows), JSON.stringify(native.heads));
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('close'));

        await cdp.evalFn(() => {
            const select = document.getElementById('world_editor_select');
            const pop = document.createElement('div');
            pop.id = 'gr-global-dropdown-container';
            pop.className = 'gr-container-enhanced open';
            pop.dataset.wboSourceRole = 'editor';
            pop.style.cssText = 'position:fixed;top:140px;left:12px;width:440px;z-index:9000;background:white;color:black';
            pop.innerHTML = '<div class=\"gr-options\" style=\"max-height:420px;overflow:auto\"><input type=\"search\"><div class=\"gr-options-container\"></div></div>';
            for (const option of select.options) {
                const row = document.createElement('div');
                row.className = 'gr-option'; row.dataset.value = option.value; row.textContent = option.textContent;
                pop.querySelector('.gr-options-container').append(row);
            }
            document.body.append(pop);
        });
        await waitForCondition(cdp, () => document.querySelector('[data-wbo-popover-role=\"editor\"] .wbo-pop-filter-bar'));
        const shared = await cdp.evalFn(() => {
            const root = document.querySelector('[data-wbo-popover-role=\"editor\"]');
            const bar = root?.querySelector('.wbo-pop-filter-bar');
            const sections = [...(root?.querySelectorAll('.wbo-pop-section') || [])].map((section) => {
                const head = section.querySelector('.wbo-dd-group-head');
                const count = Number(head?.textContent.match(/\((\d+)\)/)?.[1]);
                const rows = section.querySelectorAll(':scope > .wbo-pop-group-body > .gr-option').length;
                return { label: head?.textContent.trim(), count, rows };
            });
            return {
                labels: [...(bar?.querySelectorAll('[data-wbo-pill]') || [])].map((el) => el.textContent.trim()),
                countNodes: bar?.querySelectorAll('.wbo-pill-count').length || 0,
                sections,
            };
        });
        assert.equal(shared.countNodes, 0, JSON.stringify(shared));
        assert.deepEqual(shared.labels, ['全部', '已收藏', '全局世界书', '剧情', '文风'], JSON.stringify(shared));
        assert.ok(shared.sections.length >= 2 && shared.sections.every((section) => section.count === section.rows), JSON.stringify(shared.sections));
        assert.deepEqual(native.labels, ['全部', '已收藏', '全局', '剧情', '文风'], JSON.stringify(native));
        t.diagnostic(JSON.stringify({ native, shared }));
    });
});

test('274 primary and cloned global pills retain names-only behavior', async (t) => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            const primary = document.getElementById('world_info');
            if (!jQuery(primary).data('select2')) jQuery(primary).select2({ width: '100%', closeOnSelect: false });
            const clone = primary.cloneNode(true);
            clone.id = 'r274-global-clone';
            clone.removeAttribute('data-select2-id');
            clone.removeAttribute('data-wbo-global-decorated');
            clone.removeAttribute('data-wbo-dd-instance');
            clone.removeAttribute('style');
            clone.classList.remove('select2-hidden-accessible');
            document.body.append(clone);
            jQuery(clone).select2({ width: '100%', closeOnSelect: false });
        });
        const sample = async (selector) => {
            await cdp.evalFn((sel) => jQuery(sel).select2('open'), selector);
            const role = selector === '#world_info' ? 'primaryGlobal' : 'select2Clone';
            await waitForCondition(cdp, () => document.querySelector('.select2-dropdown .wbo-global-dd-bar'));
            const state = await cdp.evalFn((instanceRole) => {
                const root = document.querySelector('.select2-dropdown[data-wbo-instance-role=\"' + instanceRole + '\"]');
                const bar = root?.querySelector('.wbo-global-dd-bar');
                const heads = [...(root?.querySelectorAll('.wbo-global-group-head[data-wbo-group-count]') || [])].map((head) => {
                    const group = head.dataset.wboDdGroup;
                    const count = Number(head.dataset.wboGroupCount);
                    const rows = [...root.querySelectorAll('[data-wbo-fold-row-group]')]
                        .filter((row) => row.dataset.wboFoldRowGroup === group);
                    return { label: head.textContent.trim(), count, rows: rows.length };
                });
                return {
                    labels: [...(bar?.querySelectorAll('[data-wbo-pill]') || [])].map((el) => el.textContent.trim()),
                    countNodes: bar?.querySelectorAll('.wbo-pill-count').length || 0,
                    heads,
                };
            }, role);
            await cdp.evalFn((sel) => jQuery(sel).select2('close'), selector);
            return state;
        };
        const primary = await sample('#world_info');
        const clone = await sample('#r274-global-clone');
        for (const state of [primary, clone]) {
            assert.equal(state.countNodes, 0, JSON.stringify(state));
            assert.ok(state.labels.length >= 2 && state.labels[0] === '全部', JSON.stringify(state));
        }
        assert.ok(primary.heads.length > 0 && primary.heads.every((head) => head.count === head.rows), JSON.stringify(primary.heads));
        assert.deepEqual(clone.labels, primary.labels);
        t.diagnostic(JSON.stringify({ primary, clone }));
    });
});
