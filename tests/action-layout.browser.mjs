import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
const suite = process.env.WBO_E2E_SUITE;
const load = file => import(pathToFileURL(resolve(suite, 'lib', file)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const plugin = '/scripts/extensions/third-party/worldbook-organizer/';
async function fixture(run) {
    const server = createMockStServer(); const url = await server.start(); let cdp;
    try { cdp = await launchEdgeCdp(); await run(cdp, url, server); }
    finally { await cdp?.close(); await server.stop(); }
}
// Measure against every clipping ancestor, not just the flex row that may have expanded off-card.
function auditButtons(scope) {
    const root = document.querySelector(scope), failures = [];
    if (!root) return [{ reason: 'missing audit scope', scope }];
    const boundary = root.closest('.wbo-modal, .weg-modal') || root;
    for (const button of root.querySelectorAll('button')) {
        const r = button.getBoundingClientRect();
        if (!r.width || !r.height || getComputedStyle(button).visibility === 'hidden') continue;
        const text = button.textContent.trim();
        if (button.scrollWidth > button.clientWidth + 1) failures.push({ text, reason: 'button text clipped', delta: button.scrollWidth - button.clientWidth });
        for (let parent = button.parentElement; parent && boundary.contains(parent); parent = parent.parentElement) {
            const p = parent.getBoundingClientRect(), cs = getComputedStyle(parent);
            if (parent === root || parent === boundary || /hidden|clip|auto|scroll/.test(cs.overflowX)) {
                const delta = Math.max(p.left - r.left, r.right - (p.left + parent.clientLeft + parent.clientWidth));
                if (delta > 1) failures.push({ text, parent: parent.className, delta });
            }
        }
    }
    return failures;
}

test('R46: real stitch expanded actions fit phone and indented desktop panes and preserve editing', async () => fixture(async (cdp, url, server) => {
    for (const viewport of [{ ...VIEWPORTS.mobile, width: 360 }, VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        const book = '窄栏验证';
        await resetAndBoot(cdp, url, { viewport, seed: createDefaultSeed({ worldbooks: { [book]: { entries: { 0: { uid: 0, comment: '独立条目', content: '原正文', displayIndex: 0 } } } } }) });
        await cdp.evalFn(async ({ path, book }) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.narrowStitch = openWorldbookStitchModal({ leftBook: book, rightBook: book });
        }, { path: plugin, book });
        await waitForCondition(cdp, () => !!document.querySelector('[data-toggle-expand="left"][data-uid="0"]'));
        await cdp.evalFn(() => document.querySelector('[data-toggle-expand="left"][data-uid="0"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-ie-save="left"]'));
        assert.ok(await cdp.evalFn(() => !!document.querySelector('[data-entry-wrap="left"] [data-open-diff]')), 'top card compare remains available');
        for (const width of [null, 240, 200]) {
            await cdp.evalFn(width => {
                const card = document.querySelector('[data-entry-wrap="left"]');
                card.style.maxWidth = width ? width + 'px' : ''; card.style.marginLeft = width ? '12px' : '';
            }, width);
            const labels = await cdp.evalFn(() => [...document.querySelectorAll('.wbo-stitch-inline-foot button')].map(b => b.textContent.trim()));
            assert.deepEqual(labels, ['删除', '复制', '收起', '确认']);
            assert.deepEqual(await cdp.evalFn(auditButtons, '[data-entry-wrap="left"]'), [], JSON.stringify({ viewport, width }));
        }
        await cdp.evalFn(() => {
            const body = document.querySelector('[data-ie-field="content"]'); body.value = '新草稿'; body.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('[data-ie-save="left"]').click();
        });
        await waitForCondition(cdp, () => !!document.querySelector('[data-save-draft="left"]'));
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
        await cdp.evalFn(() => document.querySelector('[data-toggle-multi-all]').click());
        await cdp.clickSelector('[data-select-all="left"]');
        await cdp.evalFn(() => { document.querySelector('[data-pane-sel-slot="left"]').style.maxWidth = '200px'; });
        assert.deepEqual(await cdp.evalFn(auditButtons, '[data-pane-sel-slot="left"]'), []);
        // R43: row-level compare/copy/delete icons must stay inside a 200px pane even with the multi checkbox on
        await cdp.evalFn(() => { document.querySelector('[data-pane-list="left"]').style.maxWidth = '200px'; });
        assert.deepEqual(await cdp.evalFn(auditButtons, '[data-stitch-pane="left"] [data-stitch-row="left"]'), [], JSON.stringify({ viewport }));
    }
}));

test('R46: narrow action-row matrix uses production CSS without clipping or hidden actions', async () => fixture(async (cdp, url) => {
    const failures = [];
    for (const viewport of [{ ...VIEWPORTS.mobile, width: 360 }, VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        await resetAndBoot(cdp, url, { viewport, seed: createDefaultSeed() });
        await cdp.evalFn(async path => { const { loadWorkbenchStyles } = await import(path + 'src/workbench-styles.js'); await loadWorkbenchStyles(); }, plugin);
        const result = await cdp.evalFn(() => {
            const b = (text, cls = 'wbo-btn') => `<button type="button" class="${cls}">${text}</button>`;
            const chip = t => b(t, 'wbo-stitch-chip-btn');
            // The same nested flex structures/classes used by the production renderers.
            const rows = {
                '主面板展开底栏': `<div class="wbo-acc-editor-footer"><span class="wbo-btn-pair">${b('保存')}${b('收起')}</span>${b('跳原生定位')}${b('去缝合')}<span class="wbo-acc-save-status"></span>${b('删除条目', 'wbo-btn wbo-acc-del-entry-btn')}</div>`,
                '主面板条目工具栏': `<div class="wbo-acc-toolbar"><input class="wbo-input" placeholder="搜索"><div class="wbo-acc-toolbar-actions">${b('条目分组')}${b('新建')}</div></div>`,
                '缝合展开底栏': `<div class="wbo-stitch-inline-foot"><div class="wbo-stitch-inline-foot-left">${chip('删除')}${chip('复制')}</div><div class="wbo-stitch-inline-foot-right">${chip('收起')}${chip('确认')}</div></div>`,
                '缝合多选底栏': `<div class="wbo-stitch-sel-bar"><div class="wbo-stitch-sel-links">${chip('全选')}${chip('选仅本侧')}${chip('归入新分组')}${chip('清空')}</div><div class="wbo-stitch-sel-links is-right">${chip('迁移到对侧 (12)')}${chip('批量删除 (12)')}</div></div>`,
                '对比次级工具栏': `<div class="wbo-diffview-topbar-sub"><label>高亮差异</label><div class="wbo-diffview-sub-actions">${chip('左覆盖右')}${chip('右覆盖左')}${chip('恢复')}${chip('行级 Diff')}</div></div>`,
                '对比确认底栏': `<div class="wbo-diffview-confirm-actions">${chip('取消')}${chip('确认覆盖')}</div>`,
                '去重卡片头': `<div class="wbo-dedup-card-head"><span>完全一致 12 本</span><div class="wbo-dedup-card-btns">${chip('对比')}${chip('去缝合')}</div></div>`,
                '去重批量底栏': `<div class="wbo-dedup-footer"><span>已选 12 本</span><div class="wbo-dedup-footer-actions">${chip('清空')}${chip('删除选中 (12)')}</div></div>`,
                '设置底栏': `<div class="wbo-modal-footer wbo-pinned-footer">${b('导出配置')}${b('导入配置')}${b('诊断')}</div>`,
                '归入分组底栏': `<div class="wbo-modal-footer wbo-pinned-footer wbo-footer-pair">${b('保存')}${b('取消')}</div>`,
                '正文查找操作': `<div class="wbo-acc-find-row"><input class="wbo-input wbo-acc-find-input"><div class="wbo-acc-find-nav"><span class="wbo-acc-find-count">123 / 123</span>${b('上一个', 'wbo-btn wbo-acc-mini-btn')}${b('下一个', 'wbo-btn wbo-acc-mini-btn')}</div></div>`,
                '整理扫描双操作底栏': `<div class="wbo-modal-footer wbo-footer-pair">${b('返回上一步')}${b('开始扫描')}</div>`,
                '整理单行底栏': `<div class="wbo-ai-footer wbo-ai-footer-single"><div class="wbo-ai-footer-left">${b('撤回')}</div><div class="wbo-ai-footer-right">${b('一键自动归类')}</div></div>`,
                '整理完整底栏': `<div class="wbo-ai-footer"><div class="wbo-ai-footer-left">${b('配置 API（自定义）')}</div><div class="wbo-ai-footer-right">${b('外部 AI 整理')}${b('开始 AI 整理')}</div></div>`,
                '主面板批量栏': `<div class="wbo-batch-bar"><span>已选 12 本</span><div class="wbo-batch-bar-actions">${b('批量移动')}${b('批量复制')}${b('删除所选')}${b('取消')}</div></div>`,
                '批量替换底栏': `<div class="wbo-stitch-replace-foot">${chip('全选')}<span class="wbo-spacer"></span>${chip('替换 123 条')}</div>`,
                '重命名底栏': `<div class="wbo-stitch-rename-foot">${chip('恢复原名')}<span class="wbo-spacer"></span>${chip('取消')}${chip('保存')}</div>`,
                '全屏编辑顶栏': `<div class="wbo-stitch-fs-topbar"><span>编辑正文</span><div class="wbo-stitch-fs-actions">${chip('保存')}${b('×', 'wbo-icon-btn wbo-stitch-fs-close')}</div></div>`,
                '快编底栏': `<div class="wbo-qe-foot">${b('分组管理')}${b('搜条目')}</div>`,
                '风险确认操作': `<div class="wbo-sens-confirm-actions">${b('确认归入')}${b('取消')}</div>`,
            };
            window.actionAuditRows = rows;
            const root = document.createElement('div'); root.id = 'action-audit'; root.className = 'wbo-modal wbo-theme-light wbo-stitch-modal';
            root.style.cssText = 'position:fixed;left:0;top:0;width:390px;max-width:none;height:auto;max-height:none;overflow:visible;display:block;z-index:99999';
            document.body.append(root); return Object.keys(rows);
        });
        for (const name of result) for (const width of [200, 240, 320, 350]) {
            await cdp.evalFn(({ name, width }) => { const root = document.querySelector('#action-audit'); root.style.setProperty('width', width + 'px', 'important'); root.style.setProperty('min-width', '0', 'important'); root.style.setProperty('max-width', 'none', 'important'); root.innerHTML = window.actionAuditRows[name]; }, { name, width });
            assert.ok(Math.abs(await cdp.evalFn(() => document.querySelector('#action-audit').getBoundingClientRect().width) - width) <= 1, 'fixture must use its intended narrow width');
            const problems = await cdp.evalFn(auditButtons, '#action-audit');
            if (problems.length) failures.push({ viewport: viewport.width, name, width, problems });
        }
    }
    console.log('ACTION_AUDIT', JSON.stringify(failures));
    assert.deepEqual(failures, []);
}));


test('R46: actual manager, settings, organize, scan, grouping, dedup, compare and favorites action rows fit narrow windows', async () => fixture(async (cdp, url) => {
    const failures = [], evidence = [];
    const world = '窄栏真实页面';
    const entry = { uid: 0, comment: '窄栏条目', content: '正文', displayIndex: 0 };
    const seed = () => createDefaultSeed({ characters: [], selected_world_info: [], worldbooks: {
        [world]: { entries: { 0: entry } }, '重复书': { entries: { 0: entry } },
    }, pluginSettings: { autoScanNewCharacters: false } });
    async function boot(viewport, scan = false) {
        const data = seed();
        if (scan) data.characters = [
            { avatar: 'a.png', name: '重复书', data: { extensions: { world } } },
            { avatar: 'b.png', name: '共用角色', data: { extensions: { world } } },
            { avatar: 'c.png', name: '未绑定角色', data: { extensions: {} } },
        ];
        await resetAndBoot(cdp, url, { viewport, seed: data });
        await cdp.evalFn(async path => { const { loadWorkbenchStyles } = await import(path + 'src/workbench-styles.js'); await loadWorkbenchStyles(); }, plugin);
    }
    async function open(module, method, opts = {}) {
        await cdp.evalFn(async ({ path, module, method, opts }) => {
            const m = await import(path + 'src/' + module + '.js'); await m[method](opts);
        }, { path: plugin, module, method, opts });
    }
    async function audit(name, selectors, viewport) {
        const rows = await cdp.evalFn(selectors => [...document.querySelectorAll(selectors)].filter(el => el.getBoundingClientRect().width > 0).map((el, i) => {
            el.setAttribute('data-layout-audit', String(i)); return '[data-layout-audit="' + i + '"]';
        }), selectors);
        assert.ok(rows.length, name + ': action rows must actually render');
        let count = 0;
        for (const row of rows) {
            const buttons = await cdp.evalFn(selector => [...document.querySelector(selector).querySelectorAll('button')].filter(b => b.getBoundingClientRect().width > 0).length, row);
            count += buttons;
            const problems = await cdp.evalFn(auditButtons, row);
            if (problems.length) failures.push({ name, viewport: viewport.width, problems });
        }
        assert.ok(count, name + ': must measure visible actions');
        evidence.push({ name, viewport: viewport.width, rows: rows.length, buttons: count });
        await cdp.evalFn(() => document.querySelectorAll('[data-layout-audit]').forEach(el => el.removeAttribute('data-layout-audit')));
    }
    for (const viewport of [{ ...VIEWPORTS.mobile, width: 360 }, VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        await boot(viewport); await openManager(cdp);
        await cdp.clickSelector('.wbo-book-item .wbo-book-main');
        await waitForCondition(cdp, () => !!document.querySelector('[data-acc-toggle]'));
        await cdp.clickSelector('[data-acc-toggle]');
        await audit('主面板条目展开', '.wbo-acc-editor-footer, .wbo-acc-toolbar-actions, .wbo-acc-more-actions', viewport);
        await cdp.clickSelector('#wbo-mgr-batch-btn');
        await cdp.evalFn(() => [...document.querySelectorAll('[data-action="toggle-batch-item"]')].slice(0, 2).forEach(b => b.click()));
        await audit('主面板多选', '.wbo-batch-bar', viewport);
        await cdp.clickSelector('[data-action="create-group"]');
        await waitForCondition(cdp, () => !!document.querySelector('#wbo-save-group-btn'));
        await audit('归入新分组', '.wbo-modal-footer, .wbo-gp-toolbar', viewport);

        await boot(viewport); await open('panel-settings', 'openSettingsModal');
        for (const tab of ['appearance', 'worldbook', 'organize', 'imports', 'advanced']) {
            await cdp.clickSelector('[data-settings-tab="' + tab + '"]');
            await audit('设置/' + tab, '.wbo-modal-footer', viewport);
        }
        await boot(viewport); await open('panel-organize', 'openAiOrganizeModal');
        for (const tab of ['local', 'organize']) {
            await cdp.clickSelector('[data-ai-tab="' + tab + '"]');
            await audit('整理/' + tab, '.wbo-ai-footer, .wbo-ai-actions-row', viewport);
        }
        await boot(viewport, true); await openManager(cdp); await cdp.clickSelector('#wbo-mgr-scan-btn');
        const tabs = await cdp.evalFn(() => [...document.querySelectorAll('[data-cov-tab]')].map(b => b.dataset.covTab));
        assert.ok(tabs.length > 0, 'scan must have populated coverage tabs');
        for (const tab of tabs) {
            await cdp.clickSelector('[data-cov-tab="' + tab + '"]');
            await audit('扫描/' + tab, '.wbo-cov-topbar, .wbo-cov-action-btns, .wbo-cov-match-actions, .wbo-ai-actions-row, .wbo-modal-header', viewport);
        }
        await boot(viewport); await open('entry-groups/panel', 'openEntryGroupsModal', { worldName: world });
        await waitForCondition(cdp, () => !!document.querySelector('#weg-footer button'));
        await audit('条目归组', '.weg-toolbar, .weg-group-tools, #weg-footer', viewport);
        await cdp.clickSelector('.weg-entry-row');
        await waitForCondition(cdp, () => !!document.querySelector('.weg-acc-actions'));
        await audit('条目归组展开', '.weg-acc-actions', viewport);
        await cdp.evalFn(() => { document.querySelector('.weg-acc-actions').style.maxWidth = '200px'; });
        await audit('条目归组展开/200px', '.weg-acc-actions', viewport);

        await boot(viewport); await open('panel-dedup', 'openWorldbookDedupModal');
        await cdp.clickSelector('[data-dedup-start]');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-dedup-card-head'));
        await cdp.clickSelector('[data-dedup-del-check]');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-dedup-footer'));
        await audit('去重结果', '.wbo-dedup-card-head, .wbo-dedup-footer', viewport);

        await boot(viewport); await open('panel-stitch-diff', 'openEntryCompareDiffModal', {
            pairs: [{ type: 'modified', left: { uid: '0', title: '条目', content: '左文', enabled: true }, right: { uid: '0', title: '条目', content: '右文', enabled: true } }],
            leftLabel: '来源', rightLabel: '目标',
        });
        await audit('独立对比', '.wbo-diffview-topbar-sub, .wbo-diffview-topbar-main', viewport);

        await boot(viewport);
        await cdp.evalFn(async ({ path, world, entry }) => {
            const { getSettings } = await import(path + 'src/host.js');
            const { toggleFavoriteEntry } = await import(path + 'src/core/entry-favorites.js');
            toggleFavoriteEntry(getSettings(), { sourceName: world, entry });
        }, { path: plugin, world, entry });
        await open('panel-stitch', 'openWorldbookStitchModal', { leftKind: 'favorites', rightBook: world });
        await waitForCondition(cdp, () => !!document.querySelector('[data-toggle-expand="left"]'));
        await cdp.clickSelector('[data-toggle-expand="left"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-inline-panel]'));
        await audit('收藏库只读展开', '.wbo-stitch-inline-tools', viewport);
        await cdp.clickSelector('[data-toggle-multi-all]');
        await cdp.clickSelector('[data-select-all="left"]');
        await audit('收藏库多选', '.wbo-stitch-sel-bar', viewport);
    }
    console.log('REAL_ACTION_AUDIT', JSON.stringify({ evidence, failures }));
    assert.deepEqual(failures, []);
}));

test('R43 mobile: row 收藏/复制/删除 collapse into one ··· menu on phones, desktop keeps three icons', async () => fixture(async (cdp, url, server) => {
    const book = '行操作形状';
    for (const viewport of [VIEWPORTS.mobile, { ...VIEWPORTS.mobile, width: 360 }, VIEWPORTS.desktop]) {
        await resetAndBoot(cdp, url, { viewport, seed: createDefaultSeed({ worldbooks: { [book]: { entries: {
            0: { uid: 0, comment: '条目甲', content: '正文甲', displayIndex: 0 },
        } } } }) });
        await cdp.evalFn(async ({ path, bookName }) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.shapeStitch = openWorldbookStitchModal({ leftBook: bookName });
        }, { path: plugin, bookName: book });
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-row="left"][data-entry-uid="0"]'));

        const shape = await cdp.evalFn(() => ({
            vw: window.innerWidth,
            more: document.querySelectorAll('[data-stitch-pane="left"] [data-row-menu-toggle]').length,
            copy: document.querySelectorAll('[data-stitch-pane="left"] [data-row-copy]').length,
            del: document.querySelectorAll('[data-stitch-pane="left"] [data-row-delete]').length,
            star: document.querySelectorAll('[data-stitch-pane="left"] [data-entry-star]').length,
        }));
        const compact = shape.vw <= 767;
        const label = JSON.stringify({ viewport, shape });
        assert.equal(shape.more, compact ? 1 : 0, `··· only on phones ${label}`);
        assert.equal(shape.copy, compact ? 0 : 1, `quick copy only on desktop ${label}`);
        assert.equal(shape.del, compact ? 0 : 1, `quick delete only on desktop ${label}`);
        assert.equal(shape.star, compact ? 0 : 1, `inline star only on desktop ${label}`);

        if (compact) {
            await cdp.evalFn(() => document.querySelector('[data-row-menu-toggle]').click());
            await waitForCondition(cdp, () => !!document.querySelector('[data-row-action-menu]'));
            const items = await cdp.evalFn(() => [...document.querySelectorAll('[data-row-action-menu] .wbo-stitch-menu-item')]
                .map((b) => ({ text: b.textContent.trim(), h: Math.round(b.getBoundingClientRect().height) })));
            assert.deepEqual(items.map((i) => i.text), ['收藏此条目', '复制条目', '删除条目'], label);
            assert.ok(items.every((i) => i.h >= 44), `menu items need 44px thumbs ${JSON.stringify(items)}`);
            assert.equal(await cdp.evalFn(() => document.querySelector('[data-row-action-menu]').getBoundingClientRect().width > 100), true);
            await cdp.evalFn(() => document.querySelector('[data-row-menu-copy]').click());
            await waitForCondition(cdp, () => document.querySelectorAll('[data-stitch-row="left"]').length === 2);
            assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-row-action-menu]'))), false, 'menu closes after an action');
            assert.equal(await cdp.evalFn(() => document.querySelectorAll('[data-entry-wrap="left"].is-expanded').length), 0, 'copied row stays collapsed');
            assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
        }
        // Each iteration reboots the page, so no need to close a window that still holds a dirty draft.
    }
}));

test('R43+ & R27: 顶栏聚合「工具 ▾」收拢弹窗工具与遇重时四段开关', async () => fixture(async (cdp, url, server) => {
    const book = '遇重选择';
    await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed({ worldbooks: { [book]: { entries: {
        0: { uid: 0, comment: '条目甲', content: '正文甲', displayIndex: 0 },
    } } } }) });
    await cdp.evalFn(async ({ path, bookName }) => {
        const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
        window.policyStitch = openWorldbookStitchModal({ leftBook: bookName });
    }, { path: plugin, bookName: book });
    await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-tools-toggle]'));

    const trigger = await cdp.evalFn(() => {
        const btn = document.querySelector('[data-stitch-tools-toggle]');
        const chrome = document.querySelector('.wbo-stitch-win-chrome');
        return {
            topCount: chrome?.querySelectorAll('.wbo-stitch-chrome-btn, [data-stitch-close]').length,
            label: btn.querySelector('.wbo-stitch-tools-label')?.textContent?.trim(),
            hasCaret: !!btn.querySelector('svg'),
            expanded: btn.getAttribute('aria-expanded'),
        };
    });
    assert.deepEqual(trigger, { topCount: 4, label: '工具', hasCaret: true, expanded: 'false' });

    await cdp.evalFn(() => document.querySelector('[data-stitch-tools-toggle]').click());
    await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-tools-menu]'));
    const menu = await cdp.evalFn(() => {
        const box = document.querySelector('[data-stitch-tools-menu]');
        const policyDesc = box.querySelector('[data-dup-policy-desc]');
        const descStyle = getComputedStyle(policyDesc);
        return {
            tools: [...box.querySelectorAll('.wbo-stitch-tools-item')].map((b) => b.querySelector('.wbo-stitch-tools-item-label')?.textContent?.trim()),
            toolItems: [...box.querySelectorAll('.wbo-stitch-tools-item')].map((b) => {
                const style = getComputedStyle(b);
                const chev = b.querySelector('.wbo-stitch-tools-item-right > svg');
                return {
                    icon: !!b.querySelector('.wbo-stitch-tools-item-icon svg'),
                    chevron: !!chev,
                    chevronOpacity: chev ? getComputedStyle(chev).opacity : '',
                    height: Math.round(b.getBoundingClientRect().height),
                    gap: style.gap,
                    padding: style.padding,
                    radius: style.borderRadius,
                };
            }),
            policyDesc: {
                text: policyDesc?.textContent?.trim() || '',
                insideHead: !!box.querySelector('.wbo-stitch-tools-policy-head [data-dup-policy-desc]'),
                whiteSpace: descStyle.whiteSpace,
                fontSize: descStyle.fontSize,
                lineHeight: descStyle.lineHeight,
                marginTop: descStyle.marginTop,
                overflowWrap: descStyle.overflowWrap,
            },
            policyTitle: box.querySelector('.wbo-stitch-tools-policy-title')?.textContent?.trim(),
            items: [...box.querySelectorAll('[data-dup-choice]')].map((b) => ({
                choice: b.getAttribute('data-dup-choice'),
                label: b.textContent?.trim(),
                checked: b.getAttribute('aria-checked'),
                height: Math.round(b.getBoundingClientRect().height),
            })),
            expanded: document.querySelector('[data-stitch-tools-toggle]').getAttribute('aria-expanded'),
        };
    });
    assert.deepEqual(menu.tools, ['批量替换', '体检', '项目']);
    assert.deepEqual(menu.toolItems.map(({ icon, chevron }) => ({ icon, chevron })), [
        { icon: true, chevron: true }, { icon: true, chevron: true }, { icon: true, chevron: true },
    ], 'each tool row carries a left icon and a right chevron');
    assert.ok(menu.toolItems.every((item) => item.height === 34), 'tool rows are 34px tall');
    assert.ok(menu.toolItems.every((item) => item.gap === '8px'), 'tool rows use an 8px icon/text gap');
    assert.ok(menu.toolItems.every((item) => item.radius === '7px'), 'tool rows use a 7px corner radius');
    assert.ok(menu.toolItems.every((item) => item.padding === '0px 10px'), 'tool rows use 0 10px padding');
    assert.ok(menu.toolItems.every((item) => item.chevronOpacity === '0.45'), 'guide chevrons stay faint at 0.45 opacity');
    assert.equal(menu.policyDesc.insideHead, false, 'duplicate-policy description is not squeezed beside the heading');
    assert.ok(menu.policyDesc.text.length > 0);
    assert.equal(menu.policyDesc.whiteSpace, 'normal');
    assert.equal(menu.policyDesc.fontSize, '11px');
    assert.equal(menu.policyDesc.marginTop, '2px');
    assert.ok(menu.policyDesc.lineHeight === 'normal' || Math.abs(parseFloat(menu.policyDesc.lineHeight) - 14.85) < 0.1);
    assert.equal(menu.policyTitle, '遇重时');
    assert.deepEqual(menu.items.map((i) => i.label), ['询问', '副本', '覆盖', '跳过']);
    assert.deepEqual(menu.items.map((i) => i.checked), ['true', 'false', 'false', 'false']);
    assert.equal(menu.expanded, 'true');

    await cdp.evalFn(() => document.querySelector('[data-dup-choice="overwrite"]').click());
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-dup-choice="overwrite"]').getAttribute('aria-checked')), 'true', 'one pick applies the policy');

    // Close and reopen to confirm persistence and 0 host writes
    await cdp.evalFn(() => document.querySelector('[data-stitch-tools-toggle]').click());
    await waitForCondition(cdp, () => !document.querySelector('[data-stitch-tools-menu]'));
    await cdp.evalFn(() => document.querySelector('[data-stitch-tools-toggle]').click());
    await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-tools-menu]'));
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-dup-choice="overwrite"]').getAttribute('aria-checked')), 'true');
    assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0, 'choosing a policy never writes the host');
}));
