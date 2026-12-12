import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { resetAndBoot, getServerState } = await load('assert-helpers.mjs');

test('replacement overview and shared entry detail preserve filtered navigation and theme geometry', { timeout: 30000 }, async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    await resetAndBoot(cdp, base, { viewport: VIEWPORTS.desktop });

    await cdp.evalFn(async () => {
        const rootPath = '/scripts/extensions/third-party/worldbook-organizer/src/';
        const { createSubModal } = await import(rootPath + 'panel-window.js');
        const { pairReplacementEntries } = await import(rootPath + 'character-replace-card.js');
        const { mountReplacementStitchOverview } = await import(rootPath + 'character-replace-stitch.js');
        const { mountEntryCompareDiffView } = await import(rootPath + 'panel-stitch-diff.js');
        const same = { uid: 'same', title: '相同条目', content: '相同正文' };
        const attr = { uid: 'attrs', title: '标题很长'.repeat(40), content: '属性测试正文', keys: ['旧词'], position: 1 };
        const body = { uid: 'body', title: '正文变化', content: '旧版正文' };
        const both = { uid: 'both', title: '两种变化', content: '旧文', disabled: true };
        const oldOnly = { uid: 'old', title: '原卡附录', content: '仅旧正文' };
        const newOnly = [{ uid: 'new-a', title: '新增甲', content: '新增甲正文' }, { uid: 'new-b', title: '新增乙', content: '新增乙正文' }];
        const filler = Array.from({ length: 24 }, (_, n) => ({ uid: 'item' + n, title: '扩展条目 ' + n, content: '旧内容 ' + n }));
        const pairs = pairReplacementEntries(
            [same, attr, body, both, oldOnly, ...filler],
            [same, { ...attr, keys: ['新词'], position: 0 }, { ...body, content: '新版正文' }, { ...both, content: '新文', disabled: false },
                ...newOnly, ...filler.map(item => ({ ...item, content: '新' + item.content }))],
        );

        const { modal } = createSubModal('新旧世界书缝合',
            '<div class="wbo-stitch-root wbo-replace-overview"></div><div class="wbo-diffview-root" data-wbo-replace-diff hidden></div>'
            + '<div class="wbo-modal-footer wbo-footer-pair"><button class="wbo-btn">保存到旧世界书</button><button class="wbo-btn" data-wbo-replace-confirm>用新卡替换角色</button></div>',
            { pinnedLayout: true, wide: true, windowClass: 'wbo-diffview-modal wbo-replace-comparison' });
        const overview = modal.querySelector('.wbo-replace-overview');
        const detail = modal.querySelector('[data-wbo-replace-diff]');
        const source = { oldBookName: '旧书', oldBookOrigin: '已绑定', bookName: '新书' };
        let view;
        function showOverview() {
            detail.replaceChildren();
            detail.hidden = true;
            overview.hidden = false;
            refresh(pairs, source);
        }
        const refresh = mountReplacementStitchOverview(overview, (filtered, initialIndex) => {
            overview.hidden = true;
            detail.hidden = false;
            view = mountEntryCompareDiffView(detail, {
                pairs: filtered, initialIndex, fixedNavigationSet: true, defaultFilter: 'all',
                leftName: '旧卡草稿', rightName: '新卡草稿', saveLabel: '保存草稿', onClose: showOverview,
            });
        });
        refresh(pairs, source, { resetFilter: true });
        window.wboThemeCompareFixture = {
            useStandalone() {
                view?.destroy();
                overview.hidden = true;
                detail.hidden = false;
                view = mountEntryCompareDiffView(detail, {
                    pairs: [pairs.find(pair => pair.left?.uid === 'attrs')],
                    leftName: '旧书', rightName: '新书',
                });
            },
        };
    });

    for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile, { ...VIEWPORTS.mobile, width: 360, height: 700 }]) {
        await cdp.setViewport(viewport);
        const geometry = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-replace-comparison');
            const root = modal.querySelector('.wbo-replace-overview');
            const list = root.querySelector('.wbo-stitch-list');
            const themeResults = [];
            for (const palette of ['classic', 'ink', 'warm', 'sakura', 'host']) {
                for (const mode of ['light', 'dark']) {
                    modal.dataset.wboPalette = palette;
                    modal.classList.toggle('wbo-theme-light', mode === 'light');
                    modal.classList.toggle('wbo-theme-dark', mode === 'dark');
                    const row = list.querySelector('[data-replace-entry]');
                    const name = row.querySelector('.wbo-stitch-entry-name');
                    const badge = row.querySelector('.wbo-entry-difference-badge');
                    const rect = el => el.getBoundingClientRect();
                    const center = el => (rect(el).top + rect(el).bottom) / 2;
                    const color = el => getComputedStyle(el).backgroundColor;
                    const [first, second] = list.querySelectorAll('[data-replace-entry]');
                    const footer = modal.querySelector('.wbo-modal-footer');
                    const [save, confirm] = footer.children;
                    themeResults.push({
                        centered: Math.abs(center(name) - center(badge)) < 1,
                        truncated: name.scrollWidth > name.clientWidth && getComputedStyle(name).textOverflow === 'ellipsis',
                        gap: rect(second).top - rect(first).bottom,
                        layers: new Set([root, list.closest('section'), row].map(color)).size,
                        footer: rect(confirm).left - rect(save).right >= 6 && rect(confirm).right <= rect(footer).right + 1,
                        badge: getComputedStyle(badge).borderTopLeftRadius === '999px',
                    });
                }
            }
            list.scrollTop = 9999;
            const canScroll = list.scrollTop > 0;
            list.scrollTop = 0;
            return { themeResults, canScroll, filter: root.querySelector('[aria-pressed=true]').dataset.replaceFilter };
        });
        assert.equal(geometry.filter, 'modified');
        assert.equal(geometry.canScroll, true);
        assert.equal(geometry.themeResults.length, 10);
        for (const result of geometry.themeResults) assert.deepEqual(result,
            { centered: true, truncated: true, gap: 5, layers: 3, footer: true, badge: true }, viewport.name);
    }

    await cdp.clickSelector('[data-replace-pane="left"] [data-replace-entry]');
    const readDetail = () => cdp.evalFn(() => {
        const root = document.querySelector('[data-wbo-replace-diff]');
        const bar = root.querySelector('.wbo-diffview-topbar');
        const rect = el => el.getBoundingClientRect();
        return {
            summary: root.querySelector('[data-diff-dimensions]').textContent.replace(/\s+/g, ' ').trim(),
            page: root.querySelector('.wbo-diffview-counter').textContent,
            fields: [...root.querySelectorAll('.is-meta-diff [data-diff-field]')].map(el => el.dataset.diffField),
            count: root.querySelector('[data-diff-meta-count]')?.textContent.trim(),
            open: [...root.querySelectorAll('[data-diff-meta-body]')].map(el => !el.hidden),
            rightEdge: [...bar.querySelectorAll('button')].every(el => rect(el).right <= rect(bar).right + 1),
            usableEditors: [...root.querySelectorAll('.wbo-diffview-editor-stage')].every(el => {
                const stage = rect(el);
                const card = rect(el.closest('[data-diff-col]'));
                return Math.min(card.bottom, stage.bottom) - stage.top >= 20;
            }),
        };
    });
    const attrs = await readDetail();
    assert.deepEqual(attrs, {
        summary: '有差异 仅属性差异（关键词、插入位置） 正文完全一致，差异见属性设置',
        page: '1/27', fields: ['left:keysText', 'left:position', 'right:keysText', 'right:position'],
        count: '· 2处差异', open: [true, true], rightEdge: true, usableEditors: true,
    });
    await cdp.clickSelector('[data-diff-next]');
    assert.equal((await readDetail()).summary, '有差异 正文有差异');
    assert.equal((await readDetail()).page, '2/27');
    await cdp.clickSelector('[data-diff-next]');
    const both = await readDetail();
    assert.equal(both.summary, '有差异 属性与正文均有差异（启用状态）');
    assert.deepEqual(both.fields, ['left:enabled', 'right:enabled']);
    await cdp.clickSelector('[data-diff-close]');
    await cdp.clickSelector('[data-replace-filter="newOnly"]');
    await cdp.clickSelector('[data-replace-pane="right"] [data-replace-entry]');
    assert.equal((await readDetail()).page, '1/2');
    await cdp.clickSelector('[data-diff-next]');
    assert.equal((await readDetail()).page, '2/2');
    assert.equal((await readDetail()).summary, '仅新卡');
    await cdp.clickSelector('[data-diff-jump-toggle]');
    assert.equal(await cdp.evalFn(() => document.querySelectorAll('[data-diff-jump-idx]').length), 2);
    await cdp.clickSelector('[data-diff-jump-toggle]');
    await cdp.clickSelector('[data-diff-close]');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-replace-filter][aria-pressed="true"]').dataset.replaceFilter), 'newOnly');
    await cdp.clickSelector('[data-replace-filter="same"]');
    await cdp.clickSelector('[data-replace-pane="left"] [data-replace-entry]');
    assert.equal((await readDetail()).summary, '完全相同 当前条目属性与正文完全一致');
    assert.equal((await readDetail()).page, '1/1');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-diff-next]').disabled), true);

    await cdp.evalFn(() => window.wboThemeCompareFixture.useStandalone());
    await cdp.setViewport(VIEWPORTS.desktop);
    assert.equal((await readDetail()).count, '· 2处差异');
    const changed = await cdp.evalFn(() => {
        const key = document.querySelector('[data-diff-field="right:keysText"]');
        key.value = '旧词';
        key.dispatchEvent(new Event('input', { bubbles: true }));
        return key.closest('label').classList.contains('is-meta-diff');
    });
    assert.equal(changed, false);
    assert.equal((await readDetail()).count, '· 1处差异');
    assert.equal((await getServerState(base)).metrics.worldEditCalls.length, 0);
});
