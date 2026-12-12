import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { resetAndBoot, waitForCondition, getServerState } = await load('assert-helpers.mjs');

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
        const { createReplacementDraft, pairReplacementEntries } = await import(rootPath + 'character-replace-card.js');
        const { createReplacementMigrationManager } = await import(rootPath + 'character-replace-migrations.js');
        const { mountReplacementStitchOverview } = await import(rootPath + 'character-replace-stitch.js');
        const { mountEntryCompareDiffView } = await import(rootPath + 'panel-stitch-diff.js');
        const same = { uid: 'same', title: '相同条目', content: '相同正文' };
        const attr = { uid: 'attrs', title: '标题很长'.repeat(40), content: '属性测试正文', keys: ['旧词'], position: 1 };
        const body = { uid: 'body', title: '正文变化', content: '旧版正文' };
        const both = { uid: 'both', title: '两种变化', content: '旧文', disabled: true };
        const renamed = { uid: 'renamed', title: '旧名称', content: '同一正文' };
        const oldOnly = { uid: 'old', title: '原卡附录', content: '仅旧正文' };
        const newOnly = [{ uid: 'new-a', title: '新增甲', content: '新增甲正文' }, { uid: 'new-b', title: '新增乙', content: '新增乙正文' }];
        const filler = Array.from({ length: 24 }, (_, n) => ({ uid: 'item' + n, title: '扩展条目 ' + n, content: '旧内容 ' + n }));
        const pairs = pairReplacementEntries(
            [same, attr, body, both, renamed, oldOnly, ...filler],
            [same, { ...attr, keys: ['新词'], position: 0 }, { ...body, content: '新版正文' }, { ...both, content: '新文', disabled: false },
                { ...renamed, uid: 'renamed-new', title: '新名称' },
                ...newOnly, ...filler.map(item => ({ ...item, content: '新' + item.content }))],
        );
        const bodyAndRenamePair = pairs.find(pair => pair.left?.uid === 'both' && pair.right?.uid === 'both');
        bodyAndRenamePair.right.title = '改名且改正文';
        bodyAndRenamePair.differences.fields.title = '标题';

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
        window.wboMigrationFixture = {
            mount() {
                overview.hidden = true;
                detail.hidden = true;
                const migrationOverview = document.createElement('div');
                migrationOverview.className = 'wbo-stitch-root wbo-replace-overview';
                migrationOverview.dataset.migrationTest = '';
                const migrationDetail = document.createElement('div');
                migrationDetail.className = 'wbo-diffview-root';
                migrationDetail.dataset.migrationTestDetail = '';
                migrationDetail.hidden = true;
                modal.append(migrationOverview, migrationDetail);
                const drafts = {
                    left: createReplacementDraft({ entries: {
                        10: { uid: 10, comment: '旧卡独有', content: '旧草稿正文', key: ['旧'] },
                    } }),
                    right: createReplacementDraft({ entries: {
                        20: { uid: 20, comment: '新卡独有甲', content: '新草稿正文甲', key: ['新甲'] },
                        21: { uid: 21, comment: '新卡独有乙', content: '新草稿正文乙', key: ['新乙'] },
                    } }),
                };
                const migrations = createReplacementMigrationManager();
                const migrationSource = { oldBookName: '旧迁移书', oldBookOrigin: '已绑定', bookName: '新迁移书' };
                const entries = side => Object.values(drafts[side].draft.entries).map(entry => ({
                    uid: entry.uid, title: entry.comment, content: entry.content, keys: entry.key,
                    disabled: Boolean(entry.disable), position: entry.position,
                }));
                const pairsNow = () => pairReplacementEntries(entries('left'), entries('right'));
                let migrationRefresh;
                let migrationView;
                const showMigrationOverview = () => {
                    migrationView?.destroy();
                    migrationView = null;
                    migrationDetail.replaceChildren();
                    migrationDetail.hidden = true;
                    migrationOverview.hidden = false;
                    migrationRefresh(pairsNow(), migrationSource);
                };
                const redraw = () => migrationRefresh(pairsNow(), migrationSource);
                migrationRefresh = mountReplacementStitchOverview(migrationOverview, (filtered, initialIndex) => {
                    migrationOverview.hidden = true;
                    migrationDetail.hidden = false;
                    migrationView = mountEntryCompareDiffView(migrationDetail, {
                        pairs: filtered, initialIndex, fixedNavigationSet: true, defaultFilter: 'all',
                        leftName: '旧卡草稿', rightName: '新卡草稿',
                        emptySideActionLabels: { leftToRight: '迁入新卡', rightToLeft: '迁入旧卡' },
                        onCreateDraftEntry(side, patch, sourceUid) {
                            const sourceSide = side === 'left' ? 'right' : 'left';
                            if (migrations.get(sourceSide, sourceUid)) return { ok: false, error: '已迁入。' };
                            const result = drafts[side].add(patch, drafts[sourceSide].raw(sourceUid));
                            if (result.ok) migrations.track(sourceSide, sourceUid, side, result.uid, drafts);
                            return result;
                        },
                        onClose: showMigrationOverview,
                    });
                }, {
                    getMigrations: () => migrations.values(),
                    getEntry: (side, uid) => entries(side).find(entry => String(entry.uid) === String(uid)) || null,
                    onMigrate(side, uid) { migrations.migrate(side, uid, drafts); redraw(); },
                    onMigrateMany(side, uids) { migrations.migrateMany(side, uids, drafts); redraw(); },
                    onUndo(side, uid) {
                        const result = migrations.undo(side, uid, drafts, () => globalThis.confirm('确认撤销？'));
                        if (result.ok) redraw();
                    },
                });
                migrationRefresh(pairsNow(), migrationSource, { resetFilter: true });
                window.wboMigrationFixture.read = () => ({
                    leftChanges: drafts.left.changes, rightChanges: drafts.right.changes,
                    records: migrations.values().map(({ sourceSide, sourceUid, targetSide, targetUid }) => ({ sourceSide, sourceUid, targetSide, targetUid })),
                    left: Object.values(drafts.left.draft.entries).map(entry => ({ uid: String(entry.uid), content: entry.content })),
                    right: Object.values(drafts.right.draft.entries).map(entry => ({ uid: String(entry.uid), content: entry.content })),
                });
                window.wboMigrationFixture.repeat = (side, uid) => {
                    const before = drafts[side === 'left' ? 'right' : 'left'].changes;
                    const result = migrations.migrate(side, uid, drafts);
                    return { result, before, after: drafts[side === 'left' ? 'right' : 'left'].changes };
                };
                window.wboMigrationFixture.editTarget = (side, uid) => {
                    const record = migrations.get(side, uid);
                    const result = drafts[record.targetSide].patch(record.targetUid, { content: '后续编辑内容' });
                    redraw();
                    return result;
                };
            },
        };
    });

    for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile, { ...VIEWPORTS.mobile, width: 360, height: 700 }]) {
        await cdp.setViewport(viewport);
        const geometry = await cdp.evalFn(viewportWidth => {
            const modal = document.querySelector('.wbo-replace-comparison');
            const root = modal.querySelector('.wbo-replace-overview');
            const list = root.querySelector('.wbo-stitch-list');
            const themeResults = [];
            for (const palette of ['classic', 'ink', 'warm', 'sakura', 'host']) {
                for (const mode of ['light', 'dark']) {
                    modal.dataset.wboPalette = palette;
                    modal.classList.toggle('wbo-theme-light', mode === 'light');
                    modal.classList.toggle('wbo-theme-dark', mode === 'dark');
            const row = viewportWidth <= 767
                ? list.querySelector('.wbo-replace-mobile-entry[data-entry-uid="attrs"]')
                : list.querySelector('[data-replace-pane="left"] [data-entry-uid="attrs"]');
                    const name = row.querySelector('.wbo-stitch-entry-name');
            const badge = row.querySelector('.wbo-replace-pair-diff-badge');
                    const rect = el => el.getBoundingClientRect();
                    const center = el => (rect(el).top + rect(el).bottom) / 2;
                    const color = el => getComputedStyle(el).backgroundColor;
            const [first, second] = list.querySelectorAll('.wbo-replace-pair-card');
            const desktopSides = first.querySelector('.wbo-replace-pair-sides');
            const mobilePair = first.querySelector('.wbo-replace-mobile-pair');
            const gridColumns = viewportWidth <= 767
                ? (mobilePair.getClientRects().length > 0 && desktopSides.getClientRects().length === 0 ? 1 : 0)
                : getComputedStyle(desktopSides).gridTemplateColumns.trim().split(/\s+/).length;
                    const footer = modal.querySelector('.wbo-modal-footer');
                    const [save, confirm] = footer.children;
            const bodyBadge = list.querySelector('[data-difference-kind="body"] .wbo-replace-pair-diff-badge');
            const attributeBadge = list.querySelector('[data-difference-kind="attributes"] .wbo-replace-pair-diff-badge');
            const titleBadge = list.querySelector('[data-difference-kind="title"] .wbo-replace-pair-diff-badge');
            themeResults.push({
                        centered: Math.abs(center(name) - center(badge)) < 1,
                        truncated: name.scrollWidth > name.clientWidth && getComputedStyle(name).textOverflow === 'ellipsis',
                    gap: rect(second).top - rect(first).bottom,
                    gridColumns,
                    firstUid: first.querySelector('[data-replace-pane="left"] [data-entry-uid]')?.dataset.entryUid,
                    oldName: list.querySelector('[data-difference-kind="title"] .wbo-replace-old-name')?.textContent,
                        layers: new Set([root, list.closest('section'), row].map(color)).size,
                        footer: rect(confirm).left - rect(save).right >= 6 && rect(confirm).right <= rect(footer).right + 1,
                badge: getComputedStyle(badge).borderTopLeftRadius === '999px',
                statusTones: [bodyBadge, attributeBadge, titleBadge].map(color),
                    });
                }
            }
            list.scrollTop = 9999;
            const canScroll = list.scrollTop > 0;
            list.scrollTop = 0;
            return { themeResults, canScroll, filter: root.querySelector('[aria-pressed=true]').dataset.replaceFilter };
        }, viewport.width);
        assert.equal(geometry.filter, 'modified');
        assert.equal(geometry.canScroll, true);
        assert.equal(geometry.themeResults.length, 10);
        assert.equal(geometry.themeResults.every(result => result.gridColumns === (viewport.width > 767 ? 2 : 1)), true);
        assert.equal(geometry.themeResults.every(result => result.firstUid === 'body'), true);
        assert.equal(geometry.themeResults.every(result => result.oldName === '旧名：旧名称'), true);
        for (const result of geometry.themeResults) {
            const { gridColumns, firstUid, oldName, ...visual } = result;
            assert.deepEqual(visual,
                { centered: true, truncated: true, gap: 6, layers: 3, footer: true, badge: true,
                    statusTones: result.statusTones }, viewport.name);
            assert.equal(new Set(result.statusTones).size, 3, viewport.name + ' difference badge tones');
        }
    }
    await cdp.setViewport({ ...VIEWPORTS.mobile, width: 390 });
    const mobilePairCounts = await cdp.evalFn(() => {
        const root = document.querySelector('.wbo-replace-comparison .wbo-replace-overview');
        const visible = element => element.getClientRects().length > 0;
        const cards = [...root.querySelectorAll('.wbo-replace-pair-card')];
        const paired = cards.filter(card => !['oldOnly', 'newOnly'].includes(card.dataset.pairStatus));
        const renamed = cards.find(card => card.dataset.differenceKind === 'title');
        const unique = cards.find(card => card.dataset.pairStatus === 'oldOnly');
        const body = cards.find(card => card.dataset.differenceKind === 'body');
        const bodyAndRename = cards.find(card => card.querySelector('.wbo-replace-mobile-entry[data-entry-uid="both"]'));
        const attributes = cards.find(card => card.dataset.differenceKind === 'attributes');
        return {
            pairedDetails: paired.map(card => [...card.querySelectorAll('[data-replace-entry]')].filter(visible).length),
            pairedTitles: paired.map(card => [...card.querySelectorAll('.wbo-stitch-entry-name')].filter(visible).length),
            renamedDetails: [...renamed.querySelectorAll('[data-replace-entry]')].filter(visible).length,
            renamedTitles: [...renamed.querySelectorAll('.wbo-stitch-entry-name')].filter(visible).length,
            renamedOldNames: [...renamed.querySelectorAll('.wbo-replace-old-name')].filter(visible).length,
            uniqueSide: unique.querySelector('.wbo-replace-mobile-side')?.textContent.trim(),
            uniqueTransfer: unique.querySelector('[data-replace-migrate]')?.textContent.trim(),
            bodyBadge: body.querySelector('.wbo-replace-pair-diff-badge')?.textContent.trim(),
            bodyAndRenameDetails: [...bodyAndRename.querySelectorAll('[data-replace-entry]')].filter(visible).length,
            bodyAndRenameTitles: [...bodyAndRename.querySelectorAll('.wbo-stitch-entry-name')].filter(visible).length,
            bodyAndRenameOldNames: [...bodyAndRename.querySelectorAll('.wbo-replace-old-name')].filter(visible).length,
            bodyAndRenameOldNameText: bodyAndRename.querySelector('.wbo-replace-mobile-entry .wbo-replace-old-name')?.textContent.trim(),
            bodyAndRenameBadge: bodyAndRename.querySelector('.wbo-replace-pair-diff-badge')?.textContent.trim(),
            attributeBadge: attributes.querySelector('.wbo-replace-pair-diff-badge')?.textContent.trim(),
        };
    });
    assert.equal(mobilePairCounts.pairedDetails.every(count => count === 1), true);
    assert.equal(mobilePairCounts.pairedTitles.every(count => count === 1), true);
    assert.equal(mobilePairCounts.renamedDetails, 1);
    assert.equal(mobilePairCounts.renamedTitles, 1);
    assert.equal(mobilePairCounts.renamedOldNames, 1);
    assert.equal(mobilePairCounts.uniqueSide, '旧卡');
    assert.equal(mobilePairCounts.uniqueTransfer, '迁入新卡');
    assert.equal(mobilePairCounts.bodyBadge, '正文差异');
    assert.equal(mobilePairCounts.bodyAndRenameDetails, 1);
    assert.equal(mobilePairCounts.bodyAndRenameTitles, 1);
    assert.equal(mobilePairCounts.bodyAndRenameOldNames, 1);
    assert.equal(mobilePairCounts.bodyAndRenameOldNameText, '旧名：两种变化');
    assert.equal(mobilePairCounts.bodyAndRenameBadge, '正文差异');
    assert.equal(mobilePairCounts.attributeBadge, '属性差异');

    await cdp.clickSelector('.wbo-replace-mobile-entry[data-entry-uid="attrs"]');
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
        page: '27/31', fields: ['left:keysText', 'left:position', 'right:keysText', 'right:position'],
        count: '· 2处差异', open: [true, true], rightEdge: true, usableEditors: true,
    });
    await cdp.clickSelector('[data-diff-next]');
    assert.match((await readDetail()).summary, /正文完全一致/);
    assert.equal((await readDetail()).page, '28/31');
    await cdp.clickSelector('[data-diff-next]');
    assert.equal((await readDetail()).summary, '仅旧卡');
    assert.equal((await readDetail()).page, '29/31');
    await cdp.clickSelector('[data-diff-close]');
    await cdp.clickSelector('[data-replace-filter="newOnly"]');
    await cdp.clickSelector('.wbo-replace-mobile-entry[data-entry-uid="new-a"]');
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
    await cdp.clickSelector('.wbo-replace-mobile-entry[data-entry-uid="same"]');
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

    await cdp.evalFn(() => window.wboMigrationFixture.mount());
    await cdp.clickSelector('[data-migration-test] [data-replace-filter="newOnly"]');
    await cdp.clickSelector('[data-migration-test] [data-replace-pane="right"] [data-entry-uid="20"]');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test-detail] [data-diff-ov="right-to-left"]').textContent.trim()), '迁入旧卡');
    await cdp.clickSelector('[data-migration-test-detail] [data-diff-ov="right-to-left"]');
    await waitForCondition(cdp, () => document.querySelector('[data-migration-test-detail] [data-diff-field="left:content"]')?.value === '新草稿正文甲');
    await cdp.clickSelector('[data-migration-test-detail] [data-diff-close]');
    await waitForCondition(cdp, () => document.querySelector('[data-migration-test] [data-replace-undo="right"][data-source-uid="20"]'));
    assert.deepEqual(await cdp.evalFn(() => window.wboMigrationFixture.read()), {
        leftChanges: 1, rightChanges: 0,
        records: [{ sourceSide: 'right', sourceUid: '20', targetSide: 'left', targetUid: '0' }],
        left: [{ uid: '0', content: '新草稿正文甲' }, { uid: '10', content: '旧草稿正文' }],
        right: [{ uid: '20', content: '新草稿正文甲' }, { uid: '21', content: '新草稿正文乙' }],
    });
    const repeated = await cdp.evalFn(() => window.wboMigrationFixture.repeat('right', '20'));
    assert.equal(repeated.result.alreadyMigrated, true);
    assert.equal(repeated.before, repeated.after);
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] [data-replace-filter="newOnly"]').textContent.trim()), '仅新卡 2');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] [data-replace-filter="modified"]').textContent.trim()), '有差异 2');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] .wbo-replace-mobile-entry[data-entry-uid="20"] .wbo-stitch-entry-name')?.textContent.trim()), '新卡独有甲');
    await cdp.clickSelector('[data-migration-test] [data-replace-pane="right"] [data-entry-uid="20"]');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test-detail] [data-diff-field="left:keysText"]')?.value), '新甲');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test-detail] [data-diff-field="right:keysText"]')?.value), '新甲');
    await cdp.clickSelector('[data-migration-test-detail] [data-diff-close]');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] [data-replace-migrate-all="right"]').textContent.trim()), '全部迁入旧卡 (1)');
    await cdp.clickSelector('[data-migration-test] [data-replace-migrate-all="right"]');
    assert.equal(await cdp.evalFn(() => window.wboMigrationFixture.read().leftChanges), 2);
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] [data-replace-migrate-all="right"]').disabled), true);
    await cdp.clickSelector('[data-migration-test] [data-replace-filter="oldOnly"]');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] [data-replace-migrate-all="left"]').textContent.trim()), '全部迁入新卡 (1)');
    await cdp.clickSelector('[data-migration-test] [data-replace-migrate-all="left"]');
    assert.equal(await cdp.evalFn(() => window.wboMigrationFixture.read().rightChanges), 1);
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] .wbo-replace-migration-note')?.textContent.trim()), '已迁入新卡');
    await cdp.clickSelector('[data-migration-test] [data-replace-filter="newOnly"]');
    await cdp.evalFn(() => {
        window.allowMigrationUndo = false;
        window.confirm = message => { window.migrationUndoMessage = message; return window.allowMigrationUndo; };
        window.wboMigrationFixture.editTarget('right', '20');
    });
    await cdp.clickSelector('[data-migration-test] [data-replace-undo="right"][data-source-uid="20"]');
    assert.match(await cdp.evalFn(() => window.migrationUndoMessage), /确认撤销/);
    assert.equal(await cdp.evalFn(() => window.wboMigrationFixture.read().left.find(entry => entry.uid === '0').content), '后续编辑内容');
    assert.ok(await cdp.evalFn(() => document.querySelector('[data-migration-test] [data-replace-undo="right"][data-source-uid="20"]')));
    await cdp.evalFn(() => { window.allowMigrationUndo = true; });
    await cdp.clickSelector('[data-migration-test] [data-replace-undo="right"][data-source-uid="20"]');
    assert.equal(await cdp.evalFn(() => window.wboMigrationFixture.read().records.some(record => record.sourceUid === '20')), false);
    assert.equal(await cdp.evalFn(() => window.wboMigrationFixture.read().left.some(entry => entry.uid === '0')), false);
    assert.equal((await getServerState(base)).metrics.worldEditCalls.length, 0);
});
