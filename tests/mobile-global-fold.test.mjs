import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyWorldbooks, installMockNativeFilterDom, normalizeSettings } from './core-prelude.mjs';

test('mobile editor keeps global fold keys and picker height scoped to the active pill', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const native = await import('../src/native-filter.js');
    const querySelector = HTMLElement.prototype.querySelector;
    // The mock selector engine does not implement :scope >.
    HTMLElement.prototype.querySelector = function(selector) {
        if (selector.startsWith(':scope > .')) {
            return [...this.children].find(child => child.matches(selector.slice(9))) || null;
        }
        return querySelector.call(this, selector);
    };
    try {
        const globals = Array.from({ length: 10 }, (_, i) => `Global ${i + 1}`);
        const favorite = 'Favorite';
        const names = [...globals, favorite];
        const drawer = dom.doc.createElement('div');
        drawer.id = 'WorldInfo';
        const globalSelect = dom.doc.createElement('select');
        globalSelect.id = 'world_info';
        globalSelect.multiple = true;
        const editor = dom.doc.createElement('select');
        editor.id = 'world_editor_select';
        names.forEach((name, i) => {
            for (const select of [globalSelect, editor]) {
                const option = dom.doc.createElement('option');
                option.value = String(i);
                option.textContent = name;
                if (select === globalSelect && i < globals.length) option.selected = true;
                select.appendChild(option);
            }
        });
        drawer.appendChild(globalSelect);
        drawer.appendChild(editor);
        dom.doc.body.appendChild(drawer);
        const settings = normalizeSettings({
            groups: [{ id: 'g1', name: 'Group' }], assignments: { [favorite]: 'g1' },
            pinnedBooks: [favorite], showNativeOptgroups: true, allGroupsExpandLimit: 7,
        });
        native.applyAllNativeWorldFilters(classifyWorldbooks({ worldNames: names, settings }), settings, { force: true });
        dom.doc.getElementById('wbo-mobile-editor-trigger').click();
        const list = dom.doc.getElementById('wbo-mp-list');
        const head = id => list.querySelector(`[data-mp-toggle="${id}"]`);
        const rows = id => head(id)?.closest('.wbo-mp-sec')?.querySelectorAll('.wbo-mp-row').length || 0;
        const visibleContentHeight = () => [...list.querySelectorAll('.wbo-mp-sec')].reduce((total, section) => {
            if (!section.getClientRects().length) return total;
            const sectionHead = section.querySelector(':scope > .wbo-mp-sec-head');
            let height = sectionHead?.getClientRects().length ? sectionHead.getBoundingClientRect().height : 0;
            const body = section.querySelector(':scope > .wbo-mp-sec-body');
            if (body?.getClientRects().length) {
                for (const child of body.children) {
                    if (child.getClientRects().length) height += child.getBoundingClientRect().height;
                }
            }
            return total + height;
        }, 0);
        const assertHeightBudget = (label) => {
            const info = list._wboCapInfo;
            assert.ok(info, `${label}: height diagnostic exists`);
            assert.equal(info.contentH, Math.ceil(visibleContentHeight()), `${label}: contentH matches rendered sections`);
            const heights = info.rowHeights.slice(0, info.capGroups);
            const rowSum = heights.reduce((sum, height) => sum + height, 0)
                + Math.max(0, info.capGroups - heights.length) * info.rowH;
            const slack = Math.max(6, Math.ceil(info.rowH * 0.2));
            assert.equal(info.rowSum, rowSum, `${label}: N-row ceiling uses exact visible row heights`);
            const ceiling = Math.min(rowSum + slack, info.capPx, info.containerH);
            const expectedTarget = info.mode === 'collapsed'
                ? Math.min(info.contentH + 2, ceiling)
                : (info.isolated ? Math.min(info.contentH + 2, ceiling) : ceiling);
            assert.equal(info.px, expectedTarget, `${label}: target respects content height and N-row ceiling`);
            assert.ok(info.px <= ceiling, `${label}: target does not exceed the N-row ceiling`);
        };

        // 「全部」的全局折叠读写必须使用 all store，且点击后真实计入高度。
        assert.equal(list.dataset.wboActivePill, '__all__');
        assert.equal(head('__globals__').getAttribute('aria-expanded'), 'false');
        const allBefore = list._wboCapInfo.contentH;
        head('__globals__').click();
        assert.equal(head('__globals__').getAttribute('aria-expanded'), 'true');
        assert.equal(rows('__globals__'), globals.length);
        assert.equal(native._latestSettings.dropdownCollapsed.__globals__, false);
        assert.equal(list._wboCapInfo.contentH, Math.ceil(allBefore + globals.length * 36));
        assertHeightBudget('all view global expanded');
        head('__globals__').click();
        assert.equal(head('__globals__').getAttribute('aria-expanded'), 'false');
        assert.equal(rows('__globals__'), 0);
        assert.equal(native._latestSettings.dropdownCollapsed.__globals__, true);

        // 已收藏的独立分支必须先更新 active pill，且收藏块折叠后展开全局块要按该视图计高。
        dom.doc.querySelector('[data-mp-pill="__pinned__"]').click();
        assert.equal(list.dataset.wboActivePill, '__pinned__');
        assert.ok(head('__pinned__'));
        if (head('__pinned__').getAttribute('aria-expanded') === 'false') head('__pinned__').click();
        assert.equal(head('__pinned__').getAttribute('aria-expanded'), 'true');
        assert.equal(rows('__pinned__'), 1);
        assert.equal(native._latestSettings.dropdownCollapsedSingle.__pinned__, false);
        assertHeightBudget('favorites expanded');

        head('__pinned__').click();
        assert.equal(head('__pinned__').getAttribute('aria-expanded'), 'false');
        const pinnedBeforeGlobals = list._wboCapInfo.contentH;
        head('__globals__').click();
        assert.equal(rows('__globals__'), globals.length);
        assert.equal(native._latestSettings.dropdownCollapsedSingle['__globals__@__pinned__'], false);
        assert.equal(native._latestSettings.dropdownCollapsed.__globals__, true, 'single view must not overwrite all-view fold state');
        assert.equal(list._wboCapInfo.contentH, Math.ceil(pinnedBeforeGlobals + globals.length * 36));
        assertHeightBudget('favorites view global expanded');

        // The global pill itself uses the plain key in the single-view store, never @__globals__.
        dom.doc.querySelector('[data-mp-pill="__globals__"]').click();
        assert.equal(list.dataset.wboActivePill, '__globals__');
        assert.ok(head('__globals__'));
        head('__globals__').click();
        assert.equal(native._latestSettings.dropdownCollapsedSingle.__globals__, true);
        assert.equal(native._latestSettings.dropdownCollapsedSingle['__globals__@__globals__'], undefined);
        head('__globals__').click();
        assert.equal(rows('__globals__'), globals.length);
        assertHeightBudget('global pill expanded');

        // A regular single-group pill gets its own globals key and retains the N-row height ceiling.
        dom.doc.querySelector('[data-mp-pill="g1"]').click();
        assert.equal(list.dataset.wboActivePill, 'g1');
        assert.ok(head('g1'));
        if (head('g1').getAttribute('aria-expanded') === 'true') head('g1').click();
        const groupBeforeGlobals = list._wboCapInfo.contentH;
        head('__globals__').click();
        assert.equal(rows('__globals__'), globals.length);
        assert.equal(native._latestSettings.dropdownCollapsedSingle['__globals__@g1'], false);
        assert.equal(native._latestSettings.dropdownCollapsedSingle['__globals__@__pinned__'], false);
        assert.equal(list._wboCapInfo.contentH, Math.ceil(groupBeforeGlobals + globals.length * 36));
        assertHeightBudget('single group view global expanded');
    } finally {
        native.teardownNativeFilters();
        HTMLElement.prototype.querySelector = querySelector;
        dom.restore();
    }
});
