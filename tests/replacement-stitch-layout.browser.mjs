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
const { resetAndBoot, waitForCondition, getServerState } = await load('assert-helpers.mjs');

test('replacement overview and shared entry detail preserve filtered navigation and theme geometry', { timeout: 30000 }, async t => {
    const mobileEditorSource = await readFile(resolve('src/stitch-diff-mobile-editor.js'), 'utf8');
    assert.doesNotMatch(mobileEditorSource, /\.scrollIntoView\s*\(/, 'mobile focus must not invoke native scrollIntoView');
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
        const focusViewport = new EventTarget();
        Object.assign(focusViewport, { width: 390, height: 844, offsetTop: 0, offsetLeft: 0 });
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: focusViewport });
        window.mobileFocusTestViewport = focusViewport;
        const same = { uid: 'same', title: '相同条目', content: '相同正文' };
        const attr = { uid: 'attrs', title: '标题很长'.repeat(40), content: '属性测试正文\n'.repeat(50), keys: ['旧词'], position: 1 };
        const body = { uid: 'body', title: '正文变化', content: '旧版正文' };
        const both = { uid: 'both', title: '标题 ABC', content: '旧文', disabled: true };
        const renamed = { uid: 'renamed', title: '旧名称', content: '同一正文' };
        const oldOnly = { uid: 'old', title: '原卡附录', content: '仅旧正文' };
        const newOnly = [{ uid: 'new-a', title: '新增甲', content: '新增甲正文' }, { uid: 'new-b', title: '新增乙', content: '新增乙正文' }];
        const filler = Array.from({ length: 24 }, (_, n) => ({ uid: 'item' + n, title: '扩展条目 ' + n, content: '旧内容 ' + n }));
        const pairs = pairReplacementEntries(
            [same, attr, body, both, renamed, oldOnly, ...filler],
            [same, { ...attr, keys: ['新词'], position: 0 }, { ...body, content: '新版正文' }, { ...both, title: '标题 abc', content: '新文', disabled: false },
                { ...renamed, uid: 'renamed-new', title: '新名称' },
                ...newOnly, ...filler.map(item => ({ ...item, content: '新' + item.content }))],
        );
        const { modal } = createSubModal('新旧世界书缝合',
            '<div class="wbo-stitch-root wbo-replace-overview"></div><div class="wbo-diffview-root" data-wbo-replace-diff hidden></div>'
            + '<div class="wbo-modal-footer wbo-footer-pair"><button class="wbo-btn">保存到旧世界书</button><button class="wbo-btn" data-wbo-replace-confirm>用新卡替换角色</button></div>',
            { pinnedLayout: true, wide: true, windowClass: 'wbo-diffview-modal wbo-replace-comparison',
                closeProtection: { requestClose: () => detail.hidden ? modal.remove() : view?.close() } });
        const overview = modal.querySelector('.wbo-replace-overview');
        const detail = modal.querySelector('[data-wbo-replace-diff]');
        const source = { oldBookName: '旧书', oldBookOrigin: '已绑定', bookName: '新书' };
        let view;
        window.mobileDraftSaves = [];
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
                leftLabel: '旧卡世界书', rightLabel: '新卡世界书',
                leftName: '旧卡草稿', rightName: '新卡草稿', saveLabel: '保存草稿', onClose: showOverview,
                returnToListLabel: '‹ 返回列表', mobileFocusMode: true,
                onSaveDraftPatch: async (side, uid, patch) => {
                    window.mobileDraftSaves.push({ side, uid: String(uid), patch });
                    return { ok: true };
                },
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
                leftName: '旧书', rightName: '新书', mobileFocusMode: true,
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
                    onUndoMany(side, uids) {
                        for (const uid of uids) migrations.undo(side, uid, drafts, () => globalThis.confirm('确认撤销？'));
                        redraw();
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
    assert.equal(mobilePairCounts.uniqueSide, undefined);
    assert.equal(mobilePairCounts.uniqueTransfer, '→ 迁入新卡');
    assert.equal(mobilePairCounts.bodyBadge, '正文差异');
    assert.equal(mobilePairCounts.bodyAndRenameDetails, 1);
    assert.equal(mobilePairCounts.bodyAndRenameTitles, 1);
    assert.equal(mobilePairCounts.bodyAndRenameOldNames, 1);
    assert.equal(mobilePairCounts.bodyAndRenameOldNameText, '旧名：标题 ABC');
    assert.equal(mobilePairCounts.bodyAndRenameBadge, '正文差异');
    assert.equal(mobilePairCounts.attributeBadge, '属性差异');

    const mobileUniqueLayout = await cdp.evalFn(() => {
        const root = document.querySelector('.wbo-replace-comparison .wbo-replace-overview');
        const oldCard = root.querySelector('.wbo-replace-pair-card[data-pair-status="oldOnly"]');
        const newCard = root.querySelector('.wbo-replace-pair-card[data-pair-status="newOnly"]');
        const oldRow = oldCard.querySelector('.wbo-replace-mobile-row');
        const newRow = newCard.querySelector('.wbo-replace-mobile-row');
        const oldEntry = oldRow.querySelector('.wbo-replace-mobile-entry');
        const newEntry = newRow.querySelector('.wbo-replace-mobile-entry');
        const oldAction = oldRow.querySelector('.wbo-replace-mobile-migrate');
        const newAction = newRow.querySelector('.wbo-replace-mobile-migrate');
        const center = element => {
            const rect = element.getBoundingClientRect();
            return rect.top + rect.height / 2;
        };
        const beforeColor = row => getComputedStyle(row, '::before').backgroundColor;
        const stripeGap = (row, entry) => {
            const inset = parseFloat(getComputedStyle(row, '::before').insetInlineStart) || 0;
            return Math.abs(row.getBoundingClientRect().left + inset - entry.getBoundingClientRect().left);
        };
        const cardStyle = getComputedStyle(oldCard);
        const headings = root.querySelector('.wbo-replace-pair-headings');
        return {
            oldTitle: oldEntry.querySelector('.wbo-stitch-entry-name').textContent.trim(),
            newTitle: newEntry.querySelector('.wbo-stitch-entry-name').textContent.trim(),
            oldAction: oldAction.textContent.trim(),
            newAction: newAction.textContent.trim(),
            oldCenterDelta: Math.abs(center(oldEntry) - center(oldAction)),
            newCenterDelta: Math.abs(center(newEntry) - center(newAction)),
            oldSource: beforeColor(oldRow),
            newSource: beforeColor(newRow),
            oldRedundantSide: Boolean(oldRow.querySelector('.wbo-replace-mobile-side')),
            oldRedundantBadge: Boolean(oldRow.querySelector('.wbo-replace-pair-diff-badge')),
            cardBorderWidth: cardStyle.borderTopWidth,
            cardBackground: cardStyle.backgroundColor,
            summaryHeight: headings.getBoundingClientRect().height,
            summaryRows: [...headings.children].length,
            summaryLineHeights: [...headings.querySelectorAll('.wbo-stitch-pane-head')].map(el => el.getBoundingClientRect().height),
            oldStripeGap: stripeGap(oldRow, oldEntry),
            newStripeGap: stripeGap(newRow, newEntry),
        };
    });
    assert.deepEqual({
        oldTitle: mobileUniqueLayout.oldTitle,
        newTitle: mobileUniqueLayout.newTitle,
        oldAction: mobileUniqueLayout.oldAction,
        newAction: mobileUniqueLayout.newAction,
        oldRedundantSide: mobileUniqueLayout.oldRedundantSide,
        oldRedundantBadge: mobileUniqueLayout.oldRedundantBadge,
        summaryRows: mobileUniqueLayout.summaryRows,
    }, {
        oldTitle: '原卡附录', newTitle: '新增甲', oldAction: '→ 迁入新卡', newAction: '← 迁入旧卡',
        oldRedundantSide: false, oldRedundantBadge: false, summaryRows: 2,
    });
    assert.ok(mobileUniqueLayout.oldCenterDelta <= 1 && mobileUniqueLayout.newCenterDelta <= 1, JSON.stringify(mobileUniqueLayout));
    assert.ok(mobileUniqueLayout.oldStripeGap <= 1 && mobileUniqueLayout.newStripeGap <= 1,
        `the semantic tone bar must sit on the white card's left border: ${JSON.stringify(mobileUniqueLayout)}`);
    assert.notEqual(mobileUniqueLayout.oldSource, 'rgba(0, 0, 0, 0)');
    assert.notEqual(mobileUniqueLayout.newSource, 'rgba(0, 0, 0, 0)');
    assert.notEqual(mobileUniqueLayout.oldSource, mobileUniqueLayout.newSource);
    assert.equal(mobileUniqueLayout.cardBorderWidth, '0px');
    assert.match(mobileUniqueLayout.cardBackground, /rgba\(0, 0, 0, 0\)|transparent/);
    assert.ok(mobileUniqueLayout.summaryHeight <= 64, JSON.stringify(mobileUniqueLayout));
    assert.ok(mobileUniqueLayout.summaryLineHeights.every(height => height <= 30), JSON.stringify(mobileUniqueLayout));

    await cdp.clickSelector('.wbo-replace-mobile-entry[data-entry-uid="attrs"]');
    const readDetail = () => cdp.evalFn(() => {
        const root = document.querySelector('[data-wbo-replace-diff]');
        const bar = root.querySelector('.wbo-diffview-topbar');
        const rect = el => el.getBoundingClientRect();
        return {
            summary: root.querySelector('[data-diff-dimensions]').textContent.replace(/\s+/g, ' ').trim(),
            page: root.querySelector('.wbo-diffview-counter').textContent,
            returnLabel: root.querySelector('[data-diff-close]')?.textContent.trim(),
            duplicateToolbarBack: Boolean(root.querySelector('.wbo-diffview-topbar-sub [data-diff-close]')),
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
        returnLabel: '‹ 返回列表', duplicateToolbarBack: false,
        page: '27/31', fields: ['left:keysText', 'left:position', 'right:keysText', 'right:position'],
        count: '· 2处差异', open: [true, true], rightEdge: true, usableEditors: true,
    });
    await cdp.clickSelector('[data-diff-next]');
    assert.match((await readDetail()).summary, /正文完全一致/);
    assert.equal((await readDetail()).page, '28/31');
    await cdp.clickSelector('[data-diff-next]');
    assert.equal((await readDetail()).summary, '仅旧卡');
    assert.equal((await readDetail()).page, '29/31');
    await cdp.clickSelector('.wbo-replace-comparison .wbo-modal-close');
    await waitForCondition(cdp, () => !document.querySelector('[data-wbo-replace-diff]')?.hidden
        ? false : !document.querySelector('[data-wbo-replace-overview]')?.hidden);
    assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.wbo-replace-comparison'))), true);
    await cdp.clickSelector('.wbo-replace-mobile-entry[data-entry-uid="attrs"]');
    await waitForCondition(cdp, () => document.querySelector('[data-diff-close]')?.textContent.includes('返回列表'));
    const focus = await cdp.evalFn(() => {
        const root = document.querySelector('[data-wbo-replace-diff]');
        const textarea = root.querySelector('[data-diff-field="left:content"]');
        const stage = textarea.closest('.wbo-diffview-editor-stage');
        const text = root.querySelector('[data-diff-backdrop="left"]');
        text.scrollTop = 58;
        const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
        let node;
        let target = null;
        let targetLine = 0;
        while ((node = walker.nextNode())) {
            const offset = node.textContent.indexOf('测试');
            if (offset >= 0 && ++targetLine === 4) { target = { node, offset: offset + 1 }; break; }
        }
        if (!target) throw new Error('fixture text node was not rendered');
        const range = document.createRange();
        range.setStart(target.node, target.offset);
        range.collapse(true);
        const rect = range.getBoundingClientRect();
        const x = rect.left + Math.max(1, rect.width / 2);
        const y = rect.top + rect.height / 2;
        const caret = document.caretRangeFromPoint?.(x, y);
        const offsetAt = (container, point) => {
            const walk = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
            let total = 0;
            let current;
            while ((current = walk.nextNode())) {
                if (current === point.startContainer) return total + point.startOffset;
                total += current.textContent.length;
            }
            return null;
        };
        const expected = caret ? offsetAt(text, caret) : null;
        return { x, y, expected, initialScrollTop: text.scrollTop, side: 'left', stageHeight: stage.getBoundingClientRect().height };
    });
    assert.notEqual(focus.expected, null, 'fixture browser must expose a text caret range');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: focus.x, y: focus.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitForCondition(cdp, () => document.activeElement?.dataset?.diffField === 'left:content');
    const focusedEditor = await cdp.evalFn(() => {
        const modal = document.querySelector('.wbo-replace-comparison');
        const root = modal.querySelector('[data-wbo-replace-diff]');
        const textarea = root.querySelector('[data-diff-field="left:content"]');
        const focusbar = root.querySelector('[data-diff-mobile-focusbar]');
        return {
            offset: textarea.selectionStart,
            active: root.classList.contains('is-mobile-editor-focus'),
            modalActive: modal.classList.contains('is-mobile-editor-focus'),
            focusbar: focusbar?.innerText.replace(/\s+/g, ' ').trim(),
            toolbarHidden: getComputedStyle(root.querySelector('.wbo-diffview-topbar-sub')).display === 'none',
            footerHidden: getComputedStyle(modal.querySelector('.wbo-modal-footer')).display === 'none',
            headerHidden: getComputedStyle(modal.querySelector('.wbo-modal-header')).display === 'none',
            oppositeHidden: getComputedStyle(root.querySelector('[data-diff-col="right"]')).display === 'none',
            editorHeight: textarea.getBoundingClientRect().height,
            editorStageHeight: textarea.closest('.wbo-diffview-editor-stage').getBoundingClientRect().height,
            scrollTop: textarea.scrollTop,
        };
    });
    assert.equal(focusedEditor.offset, focus.expected, JSON.stringify({ focus, focusedEditor }));
    assert.ok(focusedEditor.scrollTop >= focus.initialScrollTop - 2
        && focusedEditor.scrollTop <= focus.initialScrollTop + 16, JSON.stringify({ focus, focusedEditor }));
    assert.equal(focusedEditor.active && focusedEditor.modalActive, true);
    assert.match(focusedEditor.focusbar, /旧卡世界书.*标题.*保存草稿.*完成/);
    assert.deepEqual({ toolbarHidden: focusedEditor.toolbarHidden, footerHidden: focusedEditor.footerHidden,
        headerHidden: focusedEditor.headerHidden, oppositeHidden: focusedEditor.oppositeHidden },
    { toolbarHidden: true, footerHidden: true, headerHidden: true, oppositeHidden: true });
    assert.ok(focusedEditor.editorHeight >= focusedEditor.editorStageHeight - 2, JSON.stringify(focusedEditor));
    await cdp.evalFn(() => {
        const vv = window.mobileFocusTestViewport;
        vv.height = 430;
        vv.dispatchEvent(new Event('resize'));
    });
    await cdp.evalFn(() => new Promise(resolve => requestAnimationFrame(resolve)));
    const keyboardOpenState = await cdp.evalFn(() => ({
        focus: document.querySelector('[data-wbo-replace-diff]').classList.contains('is-mobile-editor-focus'),
        selection: document.querySelector('[data-diff-field="left:content"]').selectionStart,
        scrollTop: document.querySelector('[data-diff-field="left:content"]').scrollTop,
    }));
    assert.equal(keyboardOpenState.focus, true);
    assert.equal(keyboardOpenState.selection, focus.expected);
    assert.equal(keyboardOpenState.scrollTop, focusedEditor.scrollTop);
    await cdp.evalFn(() => {
        const vv = window.mobileFocusTestViewport;
        vv.height = 844;
        vv.dispatchEvent(new Event('resize'));
    });
    await waitForCondition(cdp, () => !document.querySelector('[data-wbo-replace-diff]')?.classList.contains('is-mobile-editor-focus'));
    assert.equal(await cdp.evalFn(() => document.activeElement?.dataset?.diffField === 'left:content'), true);
    await cdp.clickSelector('[data-diff-backdrop="right"]');
    await waitForCondition(cdp, () => document.querySelector('[data-wbo-replace-diff]')?.classList.contains('is-mobile-editor-focus'));
    await cdp.send('Input.insertText', { text: '移动草稿' });
    const dirtySaveButton = await cdp.evalFn(() => ({
        enabled: !document.querySelector('[data-diff-mobile-save]').disabled,
        selection: document.querySelector('[data-diff-field="right:content"]').selectionStart,
        content: document.querySelector('[data-diff-field="right:content"]').value,
    }));
    assert.equal(dirtySaveButton.enabled, true, 'editing in focus mode enables its visible save action');
    const latestSelection = await cdp.evalFn(() => {
        const textarea = document.querySelector('[data-diff-field="right:content"]');
        const start = Math.min(textarea.value.length - 2, Math.max(1, textarea.selectionStart + 7));
        textarea.setSelectionRange(start, start + 2);
        textarea.dispatchEvent(new Event('select', { bubbles: true }));
        return { start, end: start + 2, text: textarea.value.slice(start, start + 2) };
    });
    await cdp.evalFn(() => {
        const vv = window.mobileFocusTestViewport;
        vv.dispatchEvent(new Event('scroll'));
        vv.height = 430;
        vv.dispatchEvent(new Event('resize'));
    });
    await cdp.evalFn(() => new Promise(resolve => requestAnimationFrame(resolve)));
    assert.deepEqual(await cdp.evalFn(() => {
        const textarea = document.querySelector('[data-diff-field="right:content"]');
        return { start: textarea.selectionStart, end: textarea.selectionEnd };
    }), { start: latestSelection.start, end: latestSelection.end }, 'viewport changes retain the latest manual selection');
    await cdp.evalFn(() => { window.mobileSavedTextareaBefore = document.querySelector('[data-diff-field="right:content"]'); });
    await cdp.clickSelector('[data-diff-mobile-save]:enabled');
    await waitForCondition(cdp, () => window.mobileDraftSaves.length === 1);
    await waitForCondition(cdp, () => {
        const textarea = document.querySelector('[data-diff-field="right:content"]');
        return Boolean(textarea && textarea !== window.mobileSavedTextareaBefore
            && document.querySelector('[data-diff-mobile-save]')?.disabled
            && document.activeElement === textarea);
    });
    const afterMobileSave = await cdp.evalFn(() => {
        const root = document.querySelector('[data-wbo-replace-diff]');
        const textarea = root.querySelector('[data-diff-field="right:content"]');
        return {
            focusMode: root.classList.contains('is-mobile-editor-focus'),
            focused: document.activeElement === textarea,
            sideClass: root.className,
            editorDisabled: textarea.disabled,
            start: textarea.selectionStart,
            end: textarea.selectionEnd,
            saveDisabled: root.querySelector('[data-diff-mobile-save]').disabled,
            content: textarea.value,
        };
    });
    assert.equal(afterMobileSave.focusMode, true, JSON.stringify(afterMobileSave));
    assert.equal(afterMobileSave.focused, true, JSON.stringify(afterMobileSave));
    assert.equal(afterMobileSave.sideClass.includes('is-mobile-editor-focus-right'), true, JSON.stringify(afterMobileSave));
    assert.equal(afterMobileSave.start, latestSelection.start, JSON.stringify(afterMobileSave));
    assert.equal(afterMobileSave.end, latestSelection.end, JSON.stringify(afterMobileSave));
    assert.equal(afterMobileSave.saveDisabled, true, JSON.stringify(afterMobileSave));
    assert.ok(afterMobileSave.content.includes('移动草稿'));
    assert.equal((await getServerState(base)).metrics.worldEditCalls.length, 0);
    assert.equal((await cdp.evalFn(() => window.mobileDraftSaves[0].patch.content)).includes('移动草稿'), true);
    await cdp.clickSelector('[data-diff-mobile-done]');
    assert.equal(await cdp.evalFn(() => !document.querySelector('.wbo-replace-comparison')?.classList.contains('is-mobile-editor-focus')), true);
    await cdp.clickSelector('[data-diff-close]');
    await waitForCondition(cdp, () => !document.querySelector('[data-wbo-replace-overview]')?.hidden);
    await cdp.clickSelector('.wbo-replace-mobile-entry[data-entry-uid="attrs"]');
    await waitForCondition(cdp, () => !document.querySelector('[data-wbo-replace-diff]')?.hidden);
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-diff-field="right:content"]').value.includes('移动草稿')), true,
        'saved draft remains when leaving and reopening the same comparison');
    await cdp.clickSelector('[data-diff-close]');
    const afterDetailBack = await cdp.evalFn(() => ({
        overviewHidden: document.querySelector('.wbo-replace-overview')?.hidden,
        diffHidden: document.querySelector('[data-wbo-replace-diff]')?.hidden,
        confirm: Boolean(document.querySelector('[data-diff-confirm]')),
        closeText: document.querySelector('[data-diff-close]')?.textContent.trim(),
    }));
    assert.equal(afterDetailBack.overviewHidden, false, JSON.stringify(afterDetailBack));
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
    assert.deepEqual(await cdp.evalFn(() => {
        const root = document.querySelector('[data-wbo-replace-diff]') || document.querySelector('.wbo-diffview-root');
        if (!root) return { display: 'missing-root', focusMode: false };
        const bar = root.querySelector('[data-diff-mobile-focusbar]');
        root.querySelector('[data-diff-field="left:content"]')?.focus({ preventScroll: true });
        return { display: bar ? getComputedStyle(bar).display : 'missing', focusMode: root.classList.contains('is-mobile-editor-focus') };
    }), { display: 'none', focusMode: false }, 'desktop never paints or enters the mobile focus editor');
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
    const desktopUniqueTarget = await cdp.evalFn(() => {
        const card = document.querySelector('[data-migration-test] .wbo-replace-pair-card[data-pair-status="newOnly"]');
        const empty = card.querySelector('[data-replace-pane="left"].is-empty');
        const action = empty.querySelector('[data-replace-migrate]');
        const label = empty.querySelector('.wbo-replace-pair-empty');
        const center = element => { const rect = element.getBoundingClientRect(); return rect.top + rect.height / 2; };
        return {
            label: label.textContent.trim(), action: action.textContent.trim(),
            sameRow: Math.abs(center(label) - center(action)) <= 1,
            actionSide: action.closest('[data-replace-pane]')?.dataset.replacePane,
            extraActionRow: Boolean(card.querySelector('.wbo-replace-pair-actions')),
        };
    });
    assert.deepEqual(desktopUniqueTarget, { label: '无对应条目', action: '← 迁入旧卡', sameRow: true, actionSide: 'left', extraActionRow: false });
    await cdp.clickSelector('[data-migration-test] [data-replace-filter="oldOnly"]');
    assert.deepEqual(await cdp.evalFn(() => {
        const card = document.querySelector('[data-migration-test] .wbo-replace-pair-card[data-pair-status="oldOnly"]');
        const empty = card.querySelector('[data-replace-pane="right"].is-empty');
        return { label: empty.querySelector('.wbo-replace-pair-empty')?.textContent.trim(),
            action: empty.querySelector('[data-replace-migrate]')?.textContent.trim(),
            side: empty.querySelector('[data-replace-migrate]')?.closest('[data-replace-pane]')?.dataset.replacePane };
    }), { label: '无对应条目', action: '→ 迁入新卡', side: 'right' });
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
    assert.deepEqual(await cdp.evalFn(() => {
        const card = [...document.querySelectorAll('[data-migration-test] .wbo-replace-pair-card[data-pair-status="newOnly"]')]
            .find(item => item.querySelector('.wbo-replace-mobile-entry[data-entry-uid="20"]'));
        const target = card.querySelector('[data-replace-pane="left"].has-migration-action');
        return {
            migrated: target?.querySelector('.wbo-replace-migration-note')?.textContent.trim(),
            undoSide: target?.querySelector('[data-replace-undo]')?.dataset.replaceUndo,
            undoUid: target?.querySelector('[data-replace-undo]')?.dataset.sourceUid,
            extraActionRow: Boolean(card.querySelector('.wbo-replace-pair-actions')),
        };
    }), { migrated: '已迁入', undoSide: 'right', undoUid: '20', extraActionRow: false });
    await cdp.clickSelector('[data-migration-test] [data-replace-pane="right"] [data-entry-uid="20"]');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test-detail] [data-diff-field="left:keysText"]')?.value), '新甲');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test-detail] [data-diff-field="right:keysText"]')?.value), '新甲');
    await cdp.clickSelector('[data-migration-test-detail] [data-diff-close]');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] [data-replace-migrate-all="right"]').textContent.trim()), '全部迁入旧卡 (1)');
    await cdp.clickSelector('[data-migration-test] [data-replace-migrate-all="right"]');
    assert.equal(await cdp.evalFn(() => window.wboMigrationFixture.read().leftChanges), 2);
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] [data-replace-migrate-all="right"]').disabled), true);
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] [data-replace-undo-batch="right"]')?.textContent.trim()), '撤销批量迁入 (1)');
    await cdp.clickSelector('[data-migration-test] [data-replace-undo-batch="right"]');
    await waitForCondition(cdp, () => !document.querySelector('[data-migration-test] [data-replace-undo-batch]'));
    assert.equal(await cdp.evalFn(() => window.wboMigrationFixture.read().left.length), 2, 'one click undoes the whole batch migration');
    assert.equal(await cdp.evalFn(() => window.wboMigrationFixture.read().records.some(record => record.sourceUid === '21')), false);
    await cdp.clickSelector('[data-migration-test] [data-replace-migrate-all="right"]');
    await waitForCondition(cdp, () => document.querySelector('[data-migration-test] [data-replace-undo-batch="right"]'));
    await cdp.clickSelector('[data-migration-test] [data-replace-filter="oldOnly"]');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] [data-replace-migrate-all="left"]').textContent.trim()), '全部迁入新卡 (1)');
    await cdp.clickSelector('[data-migration-test] [data-replace-migrate-all="left"]');
    assert.equal(await cdp.evalFn(() => window.wboMigrationFixture.read().rightChanges), 1);
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-migration-test] .wbo-replace-migration-note')?.textContent.trim()), '已迁入');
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
    await cdp.clickSelector('.wbo-replace-comparison .wbo-modal-close');
    assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.wbo-replace-comparison'))), false);
});
