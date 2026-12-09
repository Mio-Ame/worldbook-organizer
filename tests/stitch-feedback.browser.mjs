import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (file) => import(pathToFileURL(resolve(suite, 'lib', file)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await load('fixtures.mjs');
const { openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const plugin = '/scripts/extensions/third-party/worldbook-organizer/';

test('R41: manager stays lazy and closing dedup aborts both in-flight scans', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const worldbooks = Object.fromEntries(['扫描甲', '扫描乙', '扫描丙'].map((name) => [name, { entries: {} }]));
        const featureSnapshot = () => cdp.evalFn(() => ({
            assets: performance.getEntriesByType('resource').map(({ name }) => new URL(name).pathname.split('/').pop())
                .filter((name) => ['panel-stitch.js', 'panel-stitch-diff.js', 'panel-dedup.js', '90-stitch-dedup.css', 'stitch-dedup.js', 'stitch-diff.js', 'stitch.js', 'syntax.js', 'host-preset.js'].includes(name)).sort(),
            reads: performance.getEntriesByType('resource').map(({ name }) => new URL(name).pathname)
                .filter((name) => name === '/api/worldinfo/get' || name.startsWith('/api/presets/')),
            panels: document.querySelectorAll('.wbo-stitch-modal, .wbo-diffview-modal, .wbo-dedup-modal').length,
        }));
        for (const hidden of [true, false]) {
            await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed({
                worldbooks, pluginSettings: { autoScanNewCharacters: false, managerHeaderTools: { stitch: !hidden, dedup: !hidden } },
            }) });
            assert.deepEqual(await featureSnapshot(), { assets: [], reads: [], panels: 0 });
            await openManager(cdp);
            assert.deepEqual(await featureSnapshot(), { assets: [], reads: [], panels: 0 });
            if (hidden) {
                assert.equal(await cdp.evalFn(() => [...document.querySelectorAll('#wbo-mgr-stitch-btn, #wbo-mgr-dedup-btn')]
                    .every((button) => !button.getClientRects().length)), true);
            }
        }

        await cdp.clickSelector('#wbo-mgr-stitch-btn');
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-close]'));
        assert.deepEqual((await featureSnapshot()).assets, ['90-stitch-dedup.css', 'host-preset.js', 'panel-stitch.js', 'stitch.js', 'syntax.js']);
        const favoritesListeners = async () => {
            const { result } = await cdp.send('Runtime.evaluate', { expression: 'window', objectGroup: 'r41-listener-check' });
            try {
                const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
                return listeners.filter(({ type }) => type === 'wbo:favorites-changed').length;
            } finally {
                await cdp.send('Runtime.releaseObjectGroup', { objectGroup: 'r41-listener-check' });
            }
        };
        const openFavoritesListeners = await favoritesListeners();
        assert.ok(openFavoritesListeners > 0);
        await cdp.clickSelector('[data-stitch-close]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-modal'));
        assert.equal(await favoritesListeners(), openFavoritesListeners - 1);

        await cdp.clickSelector('#wbo-mgr-dedup-btn');
        await waitForCondition(cdp, () => !!document.querySelector('[data-dedup-start]'));
        assert.deepEqual(await featureSnapshot(), { assets: ['90-stitch-dedup.css', 'host-preset.js', 'panel-dedup.js', 'panel-stitch.js', 'stitch-dedup.js', 'stitch.js', 'syntax.js'], reads: [], panels: 1 });
        await cdp.evalFn(() => {
            const fetchOriginal = window.fetch;
            window.dedupRequests = { started: 0, aborted: 0 };
            window.fetch = (url, options) => {
                if (url !== '/api/worldinfo/get') return fetchOriginal(url, options);
                window.dedupRequests.started++;
                return new Promise((resolve, reject) => {
                    options?.signal?.addEventListener('abort', () => {
                        window.dedupRequests.aborted++;
                        reject(options.signal.reason);
                    }, { once: true });
                });
            };
        });
        await cdp.clickSelector('[data-dedup-start]');
        await waitForCondition(cdp, () => window.dedupRequests.started === 2);
        await cdp.clickSelector('[data-dedup-close]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-dedup-modal'));
        assert.deepEqual(await cdp.evalFn(() => window.dedupRequests), { started: 2, aborted: 2 });
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('R39: wide titles stay complete, narrow titles keep their suffix, and dedup has one close button', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktopWide, seed: createDefaultSeed() });
        const name = '很长的世界书名称甲_用来验证宽窗显示完整书名（1）';
        await cdp.evalFn(async ({ path, name }) => {
            const { openEntryCompareDiffModal } = await import(path + 'src/panel-stitch-diff.js');
            const left = { uid: '1', title: '条目', content: '左侧正文' };
            const right = { ...left, content: '右侧正文' };
            window.r39Diff = openEntryCompareDiffModal({ pairs: [{ left, right, type: 'modified' }], leftLabel: name, rightLabel: '一人定序' });
        }, { path: plugin, name });
        const title = '[data-diff-col="left"] .wbo-diffview-col-title';
        const measure = (width) => cdp.evalFn(({ selector, width }) => {
            const label = document.querySelector(selector);
            label.style.flex = '0 0 ' + width + 'px';
            const head = label.querySelector('.wbo-middle-name-head');
            const tail = label.querySelector('.wbo-middle-name-tail');
            return {
                full: label.textContent,
                overflow: head.scrollWidth - head.clientWidth,
                ellipsis: getComputedStyle(head).textOverflow,
                tail: tail.textContent,
                tailFits: tail.getBoundingClientRect().right <= label.getBoundingClientRect().right + 1,
            };
        }, { selector: title, width });
        for (const width of [360, 100, 360]) {
            const layout = await measure(width);
            assert.equal(layout.full, name);
            assert.equal(layout.tail, '（1）');
            assert.equal(layout.tailFits, true, JSON.stringify(layout));
            assert.equal(layout.overflow > 1, width === 100, JSON.stringify(layout));
            assert.equal(layout.ellipsis, 'ellipsis');
        }
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-diff-col="right"] .wbo-diffview-col-title').textContent), '一人定序');
        await cdp.evalFn(() => window.r39Diff.close());
        for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
            await cdp.setViewport(viewport);
            await cdp.evalFn(async (path) => {
                const { openWorldbookDedupModal } = await import(path + 'src/panel-dedup.js');
                openWorldbookDedupModal({ stack: true });
            }, plugin);
            const close = '.wbo-dedup-modal .wbo-modal-header [data-dedup-close]';
            const geometry = await cdp.evalFn((selector) => {
                const button = document.querySelector(selector);
                const rect = button.getBoundingClientRect();
                const bar = button.parentElement.getBoundingClientRect();
                return {
                    count: document.querySelectorAll('.wbo-dedup-modal [data-dedup-close]').length,
                    hit: button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)),
                    rightGap: bar.right - rect.right,
                    topGap: rect.top - bar.top,
                    windowOffset: (() => {
                        const frame = button.closest('.wbo-dedup-modal').getBoundingClientRect();
                        return (frame.top + frame.bottom - (visualViewport?.height || innerHeight)) / 2;
                    })(),
                };
            }, close);
            assert.ok(geometry.count === 1 && geometry.hit && geometry.rightGap <= 10 && geometry.topGap <= 10, JSON.stringify(geometry));
            if (!viewport.mobile) assert.ok(Math.abs(geometry.windowOffset) <= 1, JSON.stringify(geometry));
            await cdp.clickSelector(close);
            await waitForCondition(cdp, () => !document.querySelector('.wbo-dedup-modal'));
        }
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('stitch creates independent native entries, keeps draft actions below the list, and coalesces toggles', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const book = '回归测试世界书';
        const worldbooks = { [book]: { entries: {
            0: { uid: 0, comment: '已有条目', content: '已有正文', displayIndex: 0 },
        } } };
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed({ worldbooks }) });
        await cdp.evalFn(async (path, bookName) => {
            window.stitchToasts = [];
            window.toastr = Object.fromEntries(['success', 'info', 'warning', 'error'].map((level) => [
                level, (message) => window.stitchToasts.push({ level, message }),
            ]));
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.stitch = openWorldbookStitchModal({ stack: true, leftBook: bookName });
        }, plugin, book);
        await waitForCondition(cdp, () => !!document.querySelector('[data-entry-switch="left"]'));
        const click = (selector) => cdp.evalFn((s) => {
            const element = document.querySelector(s);
            if (!element || element.disabled) throw new Error('Unavailable: ' + s);
            element.click();
        }, selector);
        const getRows = () => cdp.evalFn(() => [...document.querySelectorAll('[data-entry-wrap="left"]')].map((row) => ({
            uid: row.dataset.entryUid, title: row.querySelector('.wbo-stitch-entry-name').textContent,
        })));
        const toggle = '[data-entry-switch="left"][data-uid="0"]';
        const undo = '[data-capsule-undo]';
        await click(toggle);
        await waitForCondition(cdp, () => document.querySelector('[data-capsule-undo]')?.title.includes('关闭「已有条目」'));
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-capsule-undo]').textContent), '撤回 (1)');
        await click(toggle);
        await waitForCondition(cdp, () => document.querySelector('[data-capsule-undo]')?.hidden);
        assert.equal(await cdp.evalFn(() => !!document.querySelector('[data-save-draft="left"]')), false);

        for (const title of ['新建甲', '新建乙', '新建丙']) {
            await click('[data-create-menu-toggle="left"]');
            await click('[data-new-entry="left"]');
            await cdp.evalFn((name) => {
                const form = document.querySelector('[data-create-entry-form="left"]');
                form.querySelector('[data-new-entry-title]').value = name;
                form.querySelector('[data-new-entry-content]').value = name + '正文';
                form.querySelector('[data-create-entry-submit]').click();
            }, title);
            await waitForCondition(cdp, () => !document.querySelector('[data-create-entry-form="left"]'));
        }
        const rows = await getRows();
        assert.deepEqual(rows.map(({ title }) => title), ['已有条目', '新建甲', '新建乙', '新建丙']);
        assert.equal(new Set(rows.map(({ uid }) => uid)).size, 4);
        const edited = rows[2].uid;
        await click(`[data-toggle-expand="left"][data-uid="${edited}"]`);
        await cdp.evalFn((uid) => {
            const body = document.querySelector('[data-entry-wrap="left"][data-entry-uid="' + uid + '"] textarea[data-ie-field="content"]');
            body.value = '仅修改中间条';
            body.dispatchEvent(new Event('input', { bubbles: true }));
        }, edited);
        await click(`[data-ie-save="left"][data-uid="${edited}"]`);
        await waitForCondition(cdp, () => document.querySelector('[data-capsule-undo]')?.title.includes('修改「新建乙」正文'));
        await click(`[data-entry-wrap="left"][data-entry-uid="${edited}"] [data-ie-duplicate]`);
        await waitForCondition(cdp, () => document.querySelector('[data-capsule-undo]')?.title.includes('复制为「新建乙 (1)」'));
        assert.deepEqual((await getRows()).map(({ title }) => title), ['已有条目', '新建甲', '新建乙', '新建乙 (1)', '新建丙']);
        const layout = await cdp.evalFn(() => {
            const left = document.querySelector('[data-pane-list="left"]');
            const right = document.querySelector('[data-pane-list="right"]');
            const saveChip = document.querySelector('[data-save-draft="left"]');
            const undo = document.querySelector('[data-capsule-undo="left"]');
            const row = left.querySelector('.wbo-stitch-entry-row');
            const chrome = document.querySelector('.wbo-stitch-win-chrome');
            return {
                listTopDelta: Math.abs(left.getBoundingClientRect().top - right.getBoundingClientRect().top),
                noDraftFooterBar: document.querySelectorAll('[data-pane-draft-footer]').length === 0,
                saveChipInLeftSearchRow: Boolean(saveChip) && saveChip.closest('.wbo-stitch-search-row') !== null,
                undoInLeftSearchRow: undo.parentElement.classList.contains('wbo-stitch-search-row')
                    && undo.closest('[data-stitch-pane="left"]') === left.closest('[data-stitch-pane="left"]'),
                undoNotInChrome: !chrome.querySelector('[data-capsule-undo]'),
                undoAboveList: undo.getBoundingClientRect().bottom <= left.getBoundingClientRect().top,
                titleSize: getComputedStyle(row.querySelector('.wbo-stitch-entry-name')).fontSize,
                minHeight: getComputedStyle(row).minHeight,
                gap: getComputedStyle(left).gap,
            };
        });
        assert.deepEqual(layout, {
            listTopDelta: 0, noDraftFooterBar: true, saveChipInLeftSearchRow: true,
            undoInLeftSearchRow: true, undoNotInChrome: true, undoAboveList: true,
            // Phones used to render row titles at 14px next to 11.5px inputs; the panel now shares one scale.
            titleSize: '13px', minHeight: '37px', gap: '6px',
        });
        assert.deepEqual(await cdp.evalFn(() => window.stitchToasts), []);
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
        await click(undo);
        await waitForCondition(cdp, () => window.stitchToasts.some(({ message }) => message === '已撤回：复制为「新建乙 (1)」'));
        await click('[data-stitch-close]');
        await click('[data-wbo-close-keep]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-modal'));
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
        await cdp.evalFn(async (path) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.stitch = openWorldbookStitchModal({ stack: true });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('[data-save-draft="left"]'));
        assert.deepEqual((await getRows()).map(({ title }) => title), ['已有条目', '新建甲', '新建乙', '新建丙']);
        assert.match(await cdp.evalFn(() => document.querySelector('[data-capsule-undo]').title), /修改「新建乙」正文/);
        await click('[data-save-draft="left"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-save-draft="left"]'));
        const saved = server.getStateSnapshot();
        assert.equal(saved.metrics.worldEditCalls.length, 1);
        const byTitle = Object.fromEntries(Object.values(saved.worldbooks[book].entries).map((entry) => [entry.comment, entry.content]));
        assert.deepEqual(byTitle, { 已有条目: '已有正文', 新建甲: '新建甲正文', 新建乙: '仅修改中间条', 新建丙: '新建丙正文' });

        await cdp.evalFn(async (path, bookName) => {
            window.stitch.close();
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.stitch = openWorldbookStitchModal({ stack: true, leftBook: bookName, rightBook: bookName });
        }, plugin, book);
        await waitForCondition(cdp, () => document.querySelector('[data-stitch-row="right"][data-entry-uid="0"]'));
        const [from, to] = await cdp.evalFn(() => ['left', 'right'].map((side) => {
            const rect = document.querySelector('[data-stitch-row="' + side + '"][data-entry-uid="0"]').getBoundingClientRect();
            return [rect.x + rect.width * 0.35, rect.y + rect.height * 0.6];
        }));
        await cdp.mouseDrag(...from, ...to);
        await waitForCondition(cdp, () => [...document.querySelectorAll('[data-entry-wrap="right"] .wbo-stitch-entry-name')].some((row) => row.textContent === '已有条目 (1)'));
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 1);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('stitch preserves the other pane and drives reorder, undo, compare and syntax jump from their controls', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const worldbooks = {
            左书: { entries: {
                0: { uid: 0, comment: '相同', content: '正文', displayIndex: 0 },
                1: { uid: 1, comment: '差异', content: '左文', displayIndex: 1 },
                2: { uid: 2, comment: '第三条', content: '正文', displayIndex: 2 },
            } },
        };
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed({ worldbooks }) });
        await cdp.evalFn(async (pluginPath) => {
            const preset = {
                prompts: [
                    { identifier: 'a', name: '相同', content: '正文' },
                    { identifier: 'b', name: '差异', content: '右文' },
                    { identifier: 'issue', name: '告警', content: '普通正文自动折行'.repeat(110) + ' <USER_CHARACTER> ' + '余下内容'.repeat(90) },
                    ...Array.from({ length: 30 }, (_, i) => ({ identifier: 'pad' + i, name: '条目' + i, content: '内容' + i })),
                ],
                extensions: { example: { presetPromptGroups: { groups: [{ id: 'g', name: '告警组' }], prompts: { issue: 'g' } } } },
            };
            const getContext = SillyTavern.getContext;
            window.activePreset = '原激活预设';
            window.presetFiles = {};
            const hostFetch = window.fetch.bind(window);
            window.fetch = async (resource, options) => {
                if (resource === '/api/presets/save') {
                    const { name, preset: data } = JSON.parse(options.body);
                    window.presetFiles[name] = data;
                    return new Response(JSON.stringify({ name }), { status: 200 });
                }
                if (resource === '/api/presets/get') {
                    const { name } = JSON.parse(options.body);
                    const payload = Object.hasOwn(window.presetFiles, name) ? window.presetFiles[name]
                        : (name === '右预设' ? preset : null);
                    return payload ? Response.json({ preset: payload }) : new Response(null, { status: 404 });
                }
                return hostFetch(resource, options);
            };
            // A picker name refresh can return fewer names than the host can read by name.
            SillyTavern.getContext = () => ({
                ...getContext(),
                getPresetManager: () => ({
                    getAllPresets: () => [],
                    getCompletionPresetByName: (name) => name === '右预设' ? preset : null,
                    savePreset: (name) => { window.activePreset = name; },
                }),
            });
            const { openWorldbookStitchModal } = await import(pluginPath + 'src/panel-stitch.js');
            window.stitch = openWorldbookStitchModal({ stack: true, rightBook: '右预设', rightKind: 'preset' });
        }, plugin);
        const rows = () => cdp.evalFn(() => [...document.querySelectorAll('[data-entry-wrap="right"]')].slice(0, 6).map((row) => row.dataset.entryUid));
        await waitForCondition(cdp, () => !!document.querySelector('[data-entry-wrap="right"][data-entry-uid="b"]'));
        const original = await rows();
        await cdp.clickSelector('[data-group-toggle="right"][data-group-id="g"]');
        const points = await cdp.evalFn(() => ['b', 'a'].map((id) => {
            const r = document.querySelector('[data-stitch-row="right"][data-entry-uid="' + id + '"]').getBoundingClientRect();
            return [r.x + r.width * 0.5, r.y + 4];
        }));
        await cdp.mouseDrag(points[0][0], points[0][1], points[1][0], points[1][1]);
        await waitForCondition(cdp, () => document.querySelector('[data-entry-wrap="right"]')?.dataset.entryUid === 'b');
        assert.deepEqual((await rows()).slice(0, 2), ['b', 'a']);
        await new Promise((done) => setTimeout(done, 150));
        await cdp.clickSelector('[data-capsule-undo="right"]');
        await waitForCondition(cdp, () => document.querySelector('[data-entry-wrap="right"]')?.dataset.entryUid === 'a');
        assert.deepEqual((await rows()).slice(0, 2), original.slice(1, 3));

        const beforeSwitch = await cdp.evalFn(() => {
            const pane = document.querySelector('[data-pane-list="right"]');
            document.querySelector('[data-toggle-expand="right"][data-uid="b"]').click();
            const field = pane.querySelector('[data-entry-uid="b"] textarea');
            field.value = '右栏未保存的编辑';
            field.dispatchEvent(new Event('input', { bubbles: true }));
            pane.scrollTop = 150;
            return pane.scrollTop;
        });
        assert.ok(beforeSwitch > 0);
        await cdp.clickSelector('[data-kind-switch="left"][data-kind="favorites"]');
        await waitForCondition(cdp, () => document.querySelector('[data-kind-switch="left"][data-kind="favorites"].is-active'));
        assert.deepEqual(await cdp.evalFn(() => {
            const pane = document.querySelector('[data-pane-list="right"]');
            return {
                selected: document.querySelector('[data-preset-picker-trigger="right"]').title,
                scroll: pane.scrollTop, draft: pane.querySelector('[data-entry-uid="b"] textarea').value,
            };
        }), { selected: '右预设', scroll: beforeSwitch, draft: '右栏未保存的编辑' });
        await cdp.evalFn(() => {
            document.querySelector('[data-ie-save="right"][data-uid="b"]').click();
            const filter = document.querySelector('[data-pane-search="right"]');
            filter.value = '差异';
            filter.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await cdp.clickSelector('[data-syntax-panel-toggle="right"]');
        await cdp.clickSelector('[data-syntax-pop-jump="right"][data-uid="issue"]');
        const jump = await cdp.evalFn(() => {
            const field = document.querySelector('[data-entry-wrap="right"][data-entry-uid="issue"] textarea');
            return { selected: field.value.slice(field.selectionStart, field.selectionEnd), y: field.scrollTop, outer: window.scrollY };
        });
        assert.equal(jump.selected, '<USER_CHARACTER>');
        assert.ok(jump.y > 40, JSON.stringify(jump));
        assert.equal(jump.outer, 0);
        const createOrCopy = async (action, name) => {
            await cdp.clickSelector('[data-create-menu-toggle="right"]');
            await cdp.clickSelector(action);
            await cdp.evalFn((value) => {
                window.expectedPresetName = value;
                document.querySelector('#wbo-inline-prompt-input').value = value;
                document.querySelector('#wbo-inline-prompt-ok').click();
            }, name);
            await waitForCondition(cdp, () => document.querySelector('[data-preset-picker-trigger="right"]')?.title === window.expectedPresetName);
            assert.equal(await cdp.evalFn(() => window.activePreset), '原激活预设');
            assert.equal(await cdp.evalFn(() => document.querySelector('[data-preset-picker-trigger="right"]').title), name);
        };
        await createOrCopy('[data-book-save-copy="right"]', '另存的预设');
        assert.equal(await cdp.evalFn(() => window.presetFiles['另存的预设'].prompts.find((row) => row.identifier === 'b').content), '右栏未保存的编辑');
        await createOrCopy('[data-new-target="right"]', '空白新预设');
        assert.deepEqual(await cdp.evalFn(() => Object.keys(window.presetFiles)), ['另存的预设', '空白新预设']);
        await cdp.evalFn((pluginPath) => {
            window.stitch.close();
            return import(pluginPath + 'src/panel-stitch-diff.js').then(({ openEntryCompareDiffModal }) => {
                const entry = (title, content) => ({ uid: title, title, content, keys: [] });
                const same = { left: entry('相同', '正文'), right: entry('相同', '正文') };
                const changed = { left: entry('差异', '左文'), right: entry('差异', '右文') };
                const leftOnly = { left: entry('仅左', '仅左文') };
                const rightOnly = { right: entry('仅右', '仅右文') };
                window.openComparison = (kind) => {
                    window.diff?.close();
                    const pairs = kind === 'only' ? [same, rightOnly] : [same, changed, leftOnly];
                    window.diff = openEntryCompareDiffModal({ pairs, preserveExplicitSameEntry: kind === 'explicit' });
                    return window.diff.modal.querySelector('.wbo-diffview-counter').textContent.trim();
                };
            });
        }, plugin);
        assert.equal(await cdp.evalFn(() => window.openComparison('default')), '有差异 1/1');
        assert.equal(await cdp.evalFn(() => window.openComparison('only')), '仅右侧 1/1');
        assert.equal(await cdp.evalFn(() => window.openComparison('explicit')), '1/3');
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('.wbo-diffview-inline-switch span').length), 0);
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);

        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.mobile, seed: createDefaultSeed({ worldbooks }) });
        await cdp.evalFn(async (pluginPath) => {
            const { openWorldbookStitchModal } = await import(pluginPath + 'src/panel-stitch.js');
            window.stitch = openWorldbookStitchModal({ stack: true, leftBook: '左书' });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-row="left"][data-entry-uid="2"]'));
        const mobilePoints = await cdp.evalFn(() => ['2', '0'].map((id) => {
            const rect = document.querySelector('[data-stitch-row="left"][data-entry-uid="' + id + '"]').getBoundingClientRect();
            return { x: rect.x + rect.width / 3, y: rect.y + 4 };
        }));
        const [from, to] = mobilePoints;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...from, id: 1 }] });
        await new Promise((done) => setTimeout(done, 350));
        for (let step = 1; step <= 8; step += 1) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{
                x: from.x + (to.x - from.x) * step / 8, y: from.y + (to.y - from.y) * step / 8, id: 1,
            }] });
            await new Promise((done) => setTimeout(done, 20));
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitForCondition(cdp, () => document.querySelector('[data-entry-wrap="left"]')?.dataset.entryUid === '2');
        const nextTap = await cdp.evalFn(() => {
            const button = document.querySelector('[data-toggle-multi-all]');
            const r = button.getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2, id: 2 };
        });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [nextTap] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-toggle-multi-all]').getAttribute('aria-pressed')), 'true',
            'the physical tap after reordering must reach the workbench chrome switch');
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});


test('release audit: compare close is guarded and stitch keeps a new entry form', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const book = '草稿书';
        const worldbooks = { [book]: { entries: { 0: { uid: 0, comment: '第一条', content: '正文' }, 1: { uid: 1, comment: '第二条', content: '正文' } } } };
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.mobile, seed: createDefaultSeed({ worldbooks }) });
        await openManager(cdp);
        const click = (selector) => cdp.evalFn((s) => document.querySelector(s).click(), selector);
        const openStitch = () => cdp.evalFn(async (path, target) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            openWorldbookStitchModal({ stack: true, leftBook: target, rightBook: target });
        }, plugin, book);
        await cdp.evalFn(async (path, name) => {
            const { openEntryCompareDiffModal } = await import(path + 'src/panel-stitch-diff.js');
            const left = { uid: '0', title: '第一条', content: '正文' };
            window.auditDiff = openEntryCompareDiffModal({ leftName: name, pairs: [{ left, right: { ...left, content: '另一个正文' } }] });
            const textarea = document.querySelector('[data-diff-field="left:content"]');
            textarea.value = '还未提交的对比编辑';
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }, plugin, book);
        await click('#wbo-manager-overlay .wbo-modal-close');
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-diff-confirm]')));
        await click('[data-diff-confirm-cancel]');
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-diff-field="left:content"]').value), '还未提交的对比编辑');
        await cdp.evalFn(() => window.auditDiff.close());
        await click('[data-diff-confirm-discard]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-diffview-modal'));
        await openStitch();
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-entry-wrap="left"]')));
        const highlights = await cdp.evalFn(() => Array.from(document.querySelectorAll('.wbo-stitch-list-bar, .wbo-stitch-status-strip, [data-status-pill], [data-only-enabled]')).map((element) => getComputedStyle(element).webkitTapHighlightColor));
        assert.ok(highlights.length >= 10);
        assert.deepEqual([...new Set(highlights)], ['rgba(0, 0, 0, 0)']);
        const filterResult = await cdp.evalFn(() => {
            const bar = document.querySelector('[data-pane-list-bar="left"]');
            const only = bar.querySelector('[data-status-pill="only"]');
            const enabled = bar.querySelector('[data-only-enabled]');
            const rightList = document.querySelector('[data-pane-list="right"]');
            only.focus({ preventScroll: true });
            only.click();
            const keptFocus = document.activeElement === only;
            const onlySelected = only.getAttribute('aria-selected');
            bar.querySelector('[data-status-pill="all"]').click();
            enabled.click();
            const enabledPressed = enabled.getAttribute('aria-pressed');
            enabled.click();
            return { keptFocus, onlySelected, enabledPressed, barRetained: bar.isConnected, rightRetained: rightList.isConnected };
        });
        assert.deepEqual(filterResult, { keptFocus: true, onlySelected: 'true', enabledPressed: 'true', barRetained: true, rightRetained: true });
        const onlyEnabled = '[data-only-enabled="left"]';
        const point = await cdp.evalFn((selector) => {
            const box = document.querySelector(selector).getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        }, onlyEnabled);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitForCondition(cdp, () => document.querySelector('[data-only-enabled="left"]')?.getAttribute('aria-pressed') === 'true', 2000);
        await click('[data-create-menu-toggle="left"]');
        await click('[data-new-entry="left"]');
        const fields = { title: '未提交新条目', content: '保留正文', keys: '保留关键词', trigger: 'selective' };
        await cdp.evalFn((values) => {
            for (const [field, value] of Object.entries(values)) document.querySelector('[data-new-entry-' + field + ']').value = value;
        }, fields);
        await click('[data-stitch-close]');
        await click('[data-wbo-close-keep]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-modal'));
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
        await openStitch();
        await waitForCondition(cdp, () => document.querySelector('[data-new-entry-title]')?.value === '未提交新条目');
        assert.deepEqual(await cdp.evalFn((keys) => Object.fromEntries(keys.map((key) => [key, document.querySelector('[data-new-entry-' + key + ']').value])), Object.keys(fields)), fields);
        await click('[data-stitch-close]');
        await click('[data-wbo-close-save]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-modal'));
        const saved = server.getStateSnapshot();
        assert.equal(saved.metrics.worldEditCalls.length, 1);
        const created = Object.values(saved.worldbooks[book].entries).find((entry) => entry.comment === fields.title);
        assert.equal(created?.content, fields.content);
        assert.deepEqual(created?.key, [fields.keys]);
        await openStitch();
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-entry-wrap="left"]')));
        await click('[data-replace-toggle]');
        await cdp.typeInto('[data-replace-find]', '正文');
        await cdp.typeInto('[data-replace-with]', '新文本');
        await waitForCondition(cdp, () => document.querySelectorAll('[data-replace-hit]').length === 3);
        await click('[data-replace-hit][value="0"]');
        assert.match(await cdp.evalFn(() => document.querySelector('[data-replace-submit]').textContent), /2/);
        await click('[data-replace-submit]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-save-draft="left"]')));
        await click('[data-save-draft="left"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-save-draft="left"]'));
        const { entries } = server.getStateSnapshot().worldbooks[book];
        assert.equal(entries[0].content, '正文');
        assert.equal(entries[1].content, '新文本');

        // Verify unified modal title & framed 3-zone mobile layout for AI Stitch Assistant (both triggers)
        await click('[data-stitch-audit-open]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-stitch-ai-modal [data-stai-root] .wbo-stai-footer')));
        const auditLayout = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-stitch-ai-modal');
            const root = modal.querySelector('[data-stai-root]');
            const tabs = [...modal.querySelectorAll('[data-stai-tab]')].map((el) => el.getBoundingClientRect());
            const sideBtns = [...modal.querySelectorAll('[data-stai-target]')].map((el) => {
                const br = el.getBoundingClientRect();
                const tr = el.querySelector('.wbo-stai-side-tag').getBoundingClientRect();
                return { br, tagInside: tr.left >= br.left - 0.5 && tr.right <= br.right + 0.5 };
            });
            const card = modal.querySelector('.wbo-stai-card');
            const cardStyle = getComputedStyle(card);
            const rootRect = root.getBoundingClientRect();
            const footerRect = modal.querySelector('.wbo-stai-footer').getBoundingClientRect();
            const tabWidths = tabs.map((t) => t.width);
            const tabTops = tabs.map((t) => t.top);
            return {
                title: modal.querySelector('.wbo-modal-title')?.textContent?.trim(),
                activeTab: modal.querySelector('[data-stai-tab].is-active')?.getAttribute('data-stai-tab'),
                noHorizOverflow: root.scrollWidth <= root.clientWidth + 1,
                tabCount: tabs.length,
                tabsSameRow: Math.max(...tabTops) - Math.min(...tabTops) <= 2,
                tabsEqualWidth: Math.max(...tabWidths) - Math.min(...tabWidths) <= 2,
                sideColsSideBySide: sideBtns.length === 2 && Math.abs(sideBtns[0].br.top - sideBtns[1].br.top) <= 2,
                tagsNotClipped: sideBtns.every((s) => s.tagInside),
                cardBorderWidth: parseFloat(cardStyle.borderTopWidth),
                cardPadLeft: parseFloat(cardStyle.paddingLeft),
                footerPinnedBottom: Math.abs(rootRect.bottom - footerRect.bottom) <= 2 && footerRect.height >= 44,
                navTargets: modal.querySelectorAll('.wbo-stai-card.is-config [data-stai-target]').length,
                targetCardInScroll: Boolean(modal.querySelector('.wbo-stai-scroll > .wbo-stai-card.is-config')),
                headerCfgBesideTitle: modal.querySelector('.wbo-modal-title + [data-stai-api-cfg-toggle]') !== null,
                noCfgFormInBody: !modal.querySelector('[data-stai-root] [data-stai-cfg-form]') && !modal.querySelector('[data-stai-root] [data-stai-cfg-save]'),
                conflictButton: (modal.querySelector('[data-stai-conflict-run]')?.textContent || '').includes('AI 查重与冲突审查'),
                noteTag: modal.querySelector('[data-stai-note]')?.tagName || '',
                noteExamples: modal.querySelectorAll('[data-stai-note-ex]').length,
            };
        });
        assert.deepEqual(auditLayout, {
            title: 'AI 辅助缝合',
            activeTab: 'audit',
            noHorizOverflow: true,
            tabCount: 4,
            tabsSameRow: true,
            tabsEqualWidth: true,
            sideColsSideBySide: true,
            tagsNotClipped: true,
            cardBorderWidth: 1,
            cardPadLeft: 12,
            footerPinnedBottom: true,
            navTargets: 2,
            targetCardInScroll: true,
            headerCfgBesideTitle: true,
            noCfgFormInBody: true,
            conflictButton: true,
            noteTag: 'TEXTAREA',
            noteExamples: 3,
        });
        await click('.wbo-stitch-ai-modal .wbo-modal-close');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-ai-modal'));
        await click('[data-stitch-ai-open]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-stitch-ai-modal [data-stai-tab="write"].is-active')));
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-stitch-ai-modal .wbo-modal-title')?.textContent?.trim()), 'AI 辅助缝合');
        await click('.wbo-stitch-ai-modal .wbo-modal-title + [data-stai-api-cfg-toggle]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-stitch-api-cfg-modal [data-stai-cfg-save]')));
        const aiCfgCheck = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-stitch-ai-modal');
            const root = modal.querySelector('[data-stai-root]');
            const tabOrder = [...modal.querySelectorAll('[data-stai-tab]')].map((el) => el.getAttribute('data-stai-tab'));
            const chVal = modal.querySelector('[data-stai-channel]')?.value || '';
            const cfgModal = document.querySelector('.wbo-stitch-api-cfg-modal');
            const cfgInputs = [...(cfgModal?.querySelectorAll('[data-stai-cfg-form] input, .wbo-stai-cfg-form input') || [])];
            const cfgSelects = [...(cfgModal?.querySelectorAll('.wbo-stai-cfg-form select') || [])];
            const saveBtn = cfgModal?.querySelector('[data-stai-cfg-save]');
            const saveCs = saveBtn ? getComputedStyle(saveBtn) : null;
            const channelRow = cfgModal?.querySelector('.wbo-stai-cfg-channel-row');
            const foot = cfgModal?.querySelector('.wbo-stai-cfg-modal-foot');
            return {
                cfgChannelRowButtons: channelRow
                    ? [...channelRow.querySelectorAll('button')].map((b) => b.textContent.trim())
                    : [],
                cfgFootButtons: foot ? [...foot.querySelectorAll('button')].map((b) => b.textContent.trim()) : [],
                cfgSaveLooksLikeButton: Boolean(saveCs) && parseFloat(saveCs.borderTopWidth) >= 1 && saveCs.backgroundColor !== 'rgba(0, 0, 0, 0)',
                cfgSaveBelowForm: Boolean(foot && cfgModal.querySelector('.wbo-stai-cfg-form')) ? foot.getBoundingClientRect().top >= cfgModal.querySelector('.wbo-stai-cfg-form').getBoundingClientRect().bottom - 1 : null,
                tabOrder,
                defaultsToCustomApi: chVal.startsWith('custom:'),
                cfgInputsCount: cfgInputs.length,
                allSpellcheckFalse: cfgInputs.length === 4 && cfgInputs.every((inp) => inp.getAttribute('spellcheck') === 'false'),
                noHorizOverflow: root.scrollWidth <= root.clientWidth + 1,
                cfgInputHeights: cfgInputs.map((inp) => Math.round(inp.getBoundingClientRect().height)),
                cfgSelectHeights: cfgSelects.map((sel) => Math.round(sel.getBoundingClientRect().height)),
                cfgModalOpen: Boolean(cfgModal) && Boolean(cfgModal.querySelector('[data-stai-cfg-save]')),
                cfgModalSeparate: Boolean(cfgModal) && !modal.contains(cfgModal),
                categories: modal.querySelectorAll('[data-stai-cat]').length,
                modes: [...modal.querySelectorAll('[data-stai-wmode]')].map((b) => b.getAttribute('data-stai-wmode')),
                headerCfgBesideTitle: modal.querySelector('.wbo-modal-title + [data-stai-api-cfg-toggle]') !== null,
                noVisibleFullscreenBtn: ![...modal.querySelectorAll('[data-wbo-fullscreen-btn]')]
                    .some((b) => b.getClientRects().length > 0),
            };
        });
        const { cfgInputHeights, ...aiCfgRest } = aiCfgCheck;
        assert.ok(
            cfgInputHeights.length === 4 && cfgInputHeights.every((h) => h >= 28 && h <= 40),
            `cfg inputs must stay one-line tall (root cause: flex-basis leaking into a column form), got ${JSON.stringify(cfgInputHeights)}`,
        );
        const cfgCenter = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-stitch-api-cfg-modal');
            const r = modal.getBoundingClientRect();
            return { top: Math.round(r.top), bottomGap: Math.round(innerHeight - r.bottom) };
        });
        // R52: a content-sized dialog must stay optically centred on phones (it used to latch the
        // pre-content min-height and sit ~56px low).
        assert.ok(Math.abs(cfgCenter.top - cfgCenter.bottomGap) <= 2, 'cfg dialog centred: ' + JSON.stringify(cfgCenter));
        assert.deepEqual(aiCfgRest, {
            tabOrder: ['write', 'cot', 'placement', 'audit'],
            defaultsToCustomApi: true,
            cfgInputsCount: 4,
            allSpellcheckFalse: true,
            noHorizOverflow: true,
            cfgSelectHeights: [32],
            cfgChannelRowButtons: ['新建', '删除'],
            cfgFootButtons: ['保存'],
            cfgSaveLooksLikeButton: true,
            cfgSaveBelowForm: true,
            cfgModalOpen: true,
            cfgModalSeparate: true,
            categories: 7,
            modes: ['create', 'optimize'],
            headerCfgBesideTitle: true,
            noVisibleFullscreenBtn: true,
        });
        await click('.wbo-stitch-api-cfg-modal .wbo-modal-close');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-api-cfg-modal'));

        // 优化方向：自定义 + 翻译、参考对话、思维链粘贴来源、统一字号
        await click('[data-stai-wmode="optimize"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-direction-more]'));
        const directionUi = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-stitch-ai-modal');
            const texts = [...modal.querySelectorAll('[data-stai-direction]')].map((b) => b.textContent.trim());
            return {
                hasStyleChip: texts.some((t) => /^符合(预设|世界书)风格$/.test(t)),
                noLegacyLabel: !texts.includes('贴合目标语体'),
                hasCustom: !!modal.querySelector('[data-stai-direction-more]'),
                hasTranslate: !!modal.querySelector('[data-stai-direction-translate]'),
                hasRefChat: !!modal.querySelector('[data-stai-refchat]'),
                fonts: {
                    optSearch: parseFloat(getComputedStyle(modal.querySelector('[data-stai-opt-search]')).fontSize),
                    refChat: parseFloat(getComputedStyle(modal.querySelector('[data-stai-refchat]')).fontSize),
                },
            };
        });
        assert.deepEqual(
            { ...directionUi, fonts: undefined },
            { hasStyleChip: true, noLegacyLabel: true, hasCustom: true, hasTranslate: true, hasRefChat: true, fonts: undefined },
        );
        // Host mobile CSS forces form controls to 16px to stop auto-zoom; the panel scale is 12 otherwise.
        assert.ok(directionUi.fonts.optSearch >= 12 && directionUi.fonts.optSearch <= 16,
            `search box must stay on the shared scale, got ${directionUi.fonts.optSearch}`);
        assert.ok(directionUi.fonts.refChat >= 12 && directionUi.fonts.refChat <= 16,
            `long-form box must stay on the shared scale, got ${directionUi.fonts.refChat}`);

        await click('[data-stai-direction-translate]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-translate-lang]'));
        await cdp.evalFn(() => {
            const sel = document.querySelector('[data-stai-translate-lang]');
            sel.value = '英语';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitForCondition(cdp, () => [...document.querySelectorAll('[data-stai-direction]')]
            .some((b) => b.textContent.trim() === '翻译为英语'));

        await click('[data-stai-direction-more]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-direction-input]'));
        await cdp.evalFn(() => {
            const inp = document.querySelector('[data-stai-direction-input]');
            inp.value = '多用短句';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('[data-stai-direction-add]').click();
        });
        await waitForCondition(cdp, () => [...document.querySelectorAll('[data-stai-direction]')]
            .some((b) => b.textContent.trim() === '多用短句'));

        await click('[data-stai-tab="cot"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-cot-paste]'));
        const cotUi = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-stitch-ai-modal');
            const hint = (modal.querySelector('.wbo-stai-hint-text')?.textContent || '').trim();
            return {
                hasPaste: !!modal.querySelector('[data-stai-cot-paste]'),
                hintIsNewStyle: hint.startsWith('识别到思维链') || hint.startsWith('未识别到固定思维链'),
                hintHasMarkerGuide: /作为思考节点的起始/.test(hint) || hint.startsWith('未识别到固定思维链'),
                font: parseFloat(getComputedStyle(modal.querySelector('[data-stai-note]')).fontSize),
            };
        });
        assert.deepEqual({ ...cotUi, font: undefined }, { hasPaste: true, hintIsNewStyle: true, hintHasMarkerGuide: true, font: undefined });
        assert.ok(cotUi.font >= 12 && cotUi.font <= 16, `note box must stay on the shared scale, got ${cotUi.font}`);
        await click('.wbo-stitch-ai-modal .wbo-modal-close');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-ai-modal'));

        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('R48-R51: phone compact pane toolbox, in-panel book pick and the unsaved-close copy', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const bookA = '折叠测试甲';
        const bookB = '折叠测试乙';
        const bookC = '折叠测试丙';
        const entry = (uid, comment, content) => ({ uid, comment, content, displayIndex: uid });
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.mobile, seed: createDefaultSeed({
            characters: [],
            worldbooks: {
                [bookA]: { entries: {
                    0: entry(0, '共享一', '甲一'),
                    1: entry(1, '共享二', '甲二'),
                    2: entry(2, '左独有', '甲三'),
                } },
                [bookB]: { entries: {
                    0: entry(0, '共享一', '乙一'),
                    1: entry(1, '共享二', '乙二'),
                } },
                [bookC]: { entries: {
                    0: entry(0, '丙一', '丙一正文'),
                    1: entry(1, '丙二', '丙二正文'),
                } },
            },
        }) });
        await cdp.evalFn(async ({ path, a, b }) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.stitch = openWorldbookStitchModal({ leftBook: a, rightBook: b });
        }, { path: plugin, a: bookA, b: bookB });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-entry-switch="left"]').length === 3);
        await waitForCondition(cdp, () => document.querySelectorAll('[data-entry-switch="right"]').length === 2);

        // R48: drag the stacked splitter down to the floor -> the head folds into 书目 + 工具.
        const grip = await cdp.evalFn(() => {
            const panes = document.querySelector('.wbo-stitch-panes');
            const handle = document.querySelector('[data-split-handle]');
            const pr = panes.getBoundingClientRect();
            const hr = handle.getBoundingClientRect();
            return { x: Math.round(hr.left + hr.width / 2), y1: Math.round(hr.top + hr.height / 2), y2: Math.round(pr.top + pr.height * 0.25) };
        });
        await cdp.mouseDrag(grip.x, grip.y1, grip.x, grip.y2, 8);
        await waitForCondition(cdp, () => document.querySelector('[data-stitch-pane="left"]').classList.contains('is-head-compact'));
        const compact = await cdp.evalFn(() => {
            const pane = document.querySelector('[data-stitch-pane="left"]');
            const head = pane.querySelector('.wbo-stitch-pane-head');
            const tray = pane.querySelector('.wbo-stitch-list-tray');
            return {
                headH: Math.round(head.getBoundingClientRect().height),
                trayH: Math.round(tray.getBoundingClientRect().height),
                kindVisible: pane.querySelector('.wbo-stitch-kind-seg').getClientRects().length,
                stripVisible: pane.querySelector('.wbo-stitch-list-bar').getClientRects().length,
                toolboxVisible: pane.querySelector('[data-pane-toolbox-toggle]').getClientRects().length,
                searchVisible: pane.querySelector('.wbo-stitch-search-row').getClientRects().length,
            };
        });
        assert.deepEqual(compact, { headH: compact.headH, trayH: compact.trayH, kindVisible: 0, stripVisible: 0, toolboxVisible: 1, searchVisible: 1 });
        assert.ok(compact.headH <= 80, 'compact head must stay under 80px: ' + compact.headH);
        assert.ok(compact.trayH >= 100, 'entries keep the remaining height: ' + compact.trayH);

        await cdp.clickSelector('[data-stitch-pane="left"] [data-pane-toolbox-toggle]', { scroll: false });
        await waitForCondition(cdp, () => !!document.querySelector('[data-pane-toolbox-menu]'));
        const box = await cdp.evalFn(() => {
            const menu = document.querySelector('[data-pane-toolbox-menu]');
            const r = menu.getBoundingClientRect();
            return {
                offRight: Math.round(r.right - innerWidth),
                offBottom: Math.round(r.bottom - innerHeight),
                offLeft: Math.round(r.left),
                chips: [...menu.querySelectorAll('button')].map((b) => b.textContent.trim()),
                hit: [...menu.querySelectorAll('button')].every((b) => {
                    const br = b.getBoundingClientRect();
                    const el = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
                    return el === b || b.contains(el);
                }),
            };
        });
        assert.ok(box.offRight <= 0 && box.offBottom <= 0 && box.offLeft >= 0, 'toolbox must stay inside the viewport: ' + JSON.stringify(box));
        for (const label of ['世界书', '预设', '收藏库', '全部', '仅本侧 1', '只看已开']) assert.ok(box.chips.some((t) => t.includes(label)), 'toolbox missing ' + label);
        assert.equal(box.hit, true);

        await cdp.clickSelector('[data-toolbox-filter="only"]', { scroll: false });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-stitch-row="left"]').length === 1);
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-stitch-row="left"] .wbo-stitch-entry-name')?.textContent), '左独有');
        await cdp.clickSelector('[data-stitch-pane="left"] [data-pane-toolbox-toggle]', { scroll: false });
        await cdp.clickSelector('[data-toolbox-filter="all"]', { scroll: false });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-stitch-row="left"]').length === 3);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-pane-toolbox-menu]'))), false);

        // R49: pick another book for the source pane without leaving the AI dialog.
        await cdp.clickSelector('[data-stitch-ai-open]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-root] .wbo-stai-book-row'));
        await cdp.clickSelector('[data-stai-tab="placement"]');
        await waitForCondition(cdp, () => document.querySelectorAll('.wbo-stai-book-row').length >= 2);
        const picked = await cdp.evalFn((name) => {
            const rows = [...document.querySelectorAll('.wbo-stai-book-row')];
            const source = rows.find((r) => r.querySelector('.wbo-stai-field-label')?.textContent === '来源书目');
            if (!source) return { ok: false, reason: 'no source row' };
            // 展开来源书目的选书下拉（click 后 root 重建，需重新查 DOM）
            const trigger = source.querySelector('[data-stai-book-trigger]');
            if (!trigger) return { ok: false, reason: 'no trigger' };
            const side = trigger.getAttribute('data-stai-book-trigger');
            trigger.click();
            const opt = document.querySelector(`[data-stai-book-pick="${side}"] [data-stai-book-opt][data-kind="worldbook"][data-name="${name}"]`);
            if (!opt) return { ok: false, options: [...document.querySelectorAll('[data-stai-book-opt]')].map((o) => o.getAttribute('data-name')) };
            opt.click();
            return { ok: true, side };
        }, bookC);
        assert.equal(picked.ok, true, 'source picker must list the third book: ' + JSON.stringify(picked));
        assert.ok(['left', 'right'].includes(picked.side), 'source picker must name its pane: ' + picked.side);
        await waitForCondition(cdp, () => document.querySelectorAll('[data-stai-cand-check]').length === 2);
        assert.deepEqual(await cdp.evalFn(() => [...document.querySelectorAll('.wbo-stai-cand-title')].map((e) => e.textContent)), ['丙一', '丙二']);
        await waitForCondition(cdp, new Function('return [...document.querySelectorAll(\'[data-stitch-pane="' + picked.side + '"] [data-stitch-row] .wbo-stitch-entry-name\')].map((e) => e.textContent).join(",") === "丙一,丙二"'), 5000);
        await cdp.clickSelector('.wbo-stitch-ai-modal .wbo-modal-close');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-ai-modal'));

        // R51: the close dialog names the actual draft and asks how to proceed.
        await cdp.clickSelector('[data-entry-switch="left"][data-uid="0"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-save-draft="left"]')));
        await cdp.clickSelector('[data-stitch-close]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-wbo-close-keep]'));
        const dialog = await cdp.evalFn(() => {
            const overlay = document.querySelector('[data-wbo-close-keep]').closest('.wbo-modal');
            const title = document.querySelectorAll('.wbo-modal-title');
            return {
                title: [...title].map((t) => t.textContent.trim()).find((t) => t.includes('没有保存')) || '',
                body: overlay?.textContent || '',
                buttons: ['[data-wbo-close-save]', '[data-wbo-close-keep]', '[data-wbo-close-discard]']
                    .map((sel) => document.querySelectorAll(sel).length),
            };
        });
        assert.equal(dialog.title, '存在没有保存的修改');
        assert.ok(dialog.body.includes('存在没有保存的修改'), dialog.body);
        assert.ok(dialog.body.includes('关闭前要怎么处理？'), dialog.body);
        assert.ok(dialog.body.includes(bookC), 'dialog must name the dirty book: ' + dialog.body);
        assert.deepEqual(dialog.buttons, [1, 1, 1]);
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);

        await cdp.clickSelector('[data-wbo-close-keep]');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-modal'));
    } finally {
        await cdp.close();
        await server.stop();
    }
});

test('R52-R56: single interface picker, API scheme row, synced empty state and a no-jump +翻译', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const book = '回归分组书';
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.mobile,
            seed: createDefaultSeed({
                characters: [],
                worldbooks: {
                    [book]: makeBook(Array.from({ length: 6 }, (_, i) => makeEntry(i, {
                        comment: `回归条目${i + 1}`,
                        content: `回归正文 ${i + 1}`,
                        displayIndex: i,
                    }))),
                },
                pluginSettings: { autoScanNewCharacters: false, entryGroupsEnabled: true },
                extraPluginSettingsKey: {
                    worldbook_entry_groups: {
                        books: {
                            [book]: {
                                groups: [
                                    { id: 'rg1', name: '甲组', color: '#4c6ef5', collapsed: false, enabled: true },
                                    { id: 'rg2', name: '乙组', color: '#f08c00', collapsed: false, enabled: true },
                                ],
                                assignments: { 0: 'rg1', 1: 'rg1', 2: 'rg1', 3: 'rg2', 4: 'rg2' },
                            },
                        },
                    },
                },
            }),
        });
        await cdp.evalFn(async ({ path }) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.stitch = openWorldbookStitchModal({});
        }, { path: plugin });
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-pane="left"] .wbo-empty-state'));

        // R52: the empty state follows the browsed type, not the last loaded one.
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-stitch-pane="left"] .wbo-empty-state')?.textContent.trim()), '请选择世界书');
        await cdp.clickSelector('[data-kind-switch="left"][data-kind="preset"]', { scroll: false });
        await waitForCondition(cdp, () => document.querySelector('[data-stitch-pane="left"] .wbo-empty-state')?.textContent.includes('预设'));
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-stitch-pane="left"] .wbo-empty-state')?.textContent.trim()), '请选择预设');
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-preset-picker="left"] .wbo-stitch-preset-trigger-text')?.textContent.trim()), '选择预设');

        await cdp.clickSelector('[data-kind-switch="left"][data-kind="worldbook"]', { scroll: false });
        await waitForCondition(cdp, () => !!document.querySelector('[data-target-select="left"]'));
        await cdp.evalFn((name) => {
            const sel = document.querySelector('[data-target-select="left"]');
            sel.value = name;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        }, book);
        await waitForCondition(cdp, () => document.querySelectorAll('[data-entry-switch="left"]').length === 6, 8000);

        await cdp.clickSelector('[data-stitch-ai-open]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-root]'));

        // R53: one interface picker on the title line, shared by every tab.
        const headerApi = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-stitch-ai-modal');
            const sel = modal.querySelector('[data-stai-channel]');
            const title = modal.querySelector('.wbo-modal-title');
            const r = sel.getBoundingClientRect();
            return {
                inHeader: Boolean(sel.closest('.wbo-modal-header')),
                inCard: Boolean(sel.closest('.wbo-stai-card')),
                sameRowAsTitle: Math.abs(r.top - title.getBoundingClientRect().top) < 30,
                fits: r.right <= modal.getBoundingClientRect().right - 8,
            };
        });
        assert.deepEqual(headerApi, { inHeader: true, inCard: false, sameRowAsTitle: true, fits: true });
        for (const tab of ['cot', 'placement', 'audit', 'write']) {
            await cdp.clickSelector(`[data-stai-tab="${tab}"]`, { scroll: false });
            await new Promise((r) => setTimeout(r, 160));
            assert.equal(await cdp.evalFn(() => document.querySelectorAll('.wbo-stai-card [data-stai-channel]').length), 0, 'tab ' + tab);
            assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.wbo-stai-header-select [data-stai-channel], header .wbo-stai-header-select, .wbo-modal-header [data-stai-channel]'))), true);
        }

        // R54: new entries default to 自由/自定义 instead of a guessed 核心规则.
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-stai-cat].is-active')?.textContent.trim()), '自由/自定义');

        // R55: the API editor is a scheme list (新建/删除 beside it) with a real save button.
        await cdp.clickSelector('[data-stai-api-cfg-toggle]');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-api-cfg-modal [data-stai-cfg-save]'));
        const cfg = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-stitch-api-cfg-modal');
            const row = modal.querySelector('.wbo-stai-cfg-channel-row');
            const foot = modal.querySelector('.wbo-stai-cfg-modal-foot');
            const save = modal.querySelector('[data-stai-cfg-save]');
            const saveCs = getComputedStyle(save);
            const r = modal.getBoundingClientRect();
            return {
                rowButtons: [...row.querySelectorAll('button')].map((b) => b.textContent.trim()),
                footButtons: [...foot.querySelectorAll('button')].map((b) => b.textContent.trim()),
                saveBorder: parseFloat(saveCs.borderTopWidth),
                saveFilled: saveCs.backgroundColor !== 'rgba(0, 0, 0, 0)',
                top: Math.round(r.top),
                bottomGap: Math.round(innerHeight - r.bottom),
                selectFont: getComputedStyle(row.querySelector('select')).fontSize,
            };
        });
        assert.deepEqual(cfg.rowButtons, ['新建', '删除']);
        assert.deepEqual(cfg.footButtons, ['保存']);
        assert.ok(cfg.saveBorder >= 1 && cfg.saveFilled, 'save must look like a button: ' + JSON.stringify(cfg));
        assert.ok(Math.abs(cfg.top - cfg.bottomGap) <= 2, 'cfg dialog centred: ' + JSON.stringify(cfg));
        assert.equal(cfg.selectFont, '12px');
        await cdp.clickSelector('.wbo-stitch-api-cfg-modal .wbo-modal-close');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-api-cfg-modal'));

        // R56: group folds use the shared chevron icon (no ▸/▾ text glyphs).
        await cdp.clickSelector('[data-stai-tab="placement"]', { scroll: false });
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-cand-side="left"]'));
        await cdp.clickSelector('[data-stai-cand-side="left"]', { scroll: false });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-stai-cand-group]').length >= 2, 6000);
        const groups = await cdp.evalFn(() => [...document.querySelectorAll('[data-stai-cand-group]')].map((g) => ({
            title: g.querySelector('.wbo-stai-cand-gtitle')?.textContent,
            hasIcon: Boolean(g.querySelector('.wbo-stai-cand-chev svg')),
            glyph: g.querySelector('.wbo-stai-cand-chev')?.textContent.trim(),
        })));
        assert.ok(groups.length >= 2 && groups.every((g) => g.hasIcon && g.glyph === ''), JSON.stringify(groups));
        await cdp.clickSelector('[data-stai-cand-gtoggle="rg1"]', { scroll: false });
        await waitForCondition(cdp, () => document.querySelector('[data-stai-cand-group="rg1"]')?.classList.contains('is-collapsed'));
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('[data-stai-cand-group="rg1"] [data-stai-cand-check]').length), 0);

        // R57: opening +翻译 must not scroll the panel back to the top.
        await cdp.clickSelector('[data-stai-tab="write"]', { scroll: false });
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-wmode="optimize"]'));
        await cdp.clickSelector('[data-stai-wmode="optimize"]', { scroll: false });
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-direction-translate]'));
        const before = await cdp.evalFn(() => {
            const box = document.querySelector('.wbo-stai-scroll');
            box.scrollTop = box.scrollHeight;
            return box.scrollTop;
        });
        await cdp.clickSelector('[data-stai-direction-translate]', { scroll: false });
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-translate-lang]'));
        const after = await cdp.evalFn(() => document.querySelector('.wbo-stai-scroll').scrollTop);
        assert.ok(before > 40, 'the panel must be scrollable for this check: ' + before);
        assert.ok(Math.abs(before - after) <= 80, `+翻译 kept the scroll position: ${before} -> ${after}`);
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
    } finally {
        await cdp.close();
        await server.stop();
    }
});

test('R55: the desktop API dialog rides above the optical centre and keeps its own buttons', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const book = '桌面配置书';
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.desktop,
            seed: createDefaultSeed({ characters: [], worldbooks: { [book]: makeBook([makeEntry(0, { comment: '唯一', content: 'x' })]) } }),
        });
        await cdp.evalFn(async ({ path, name }) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.stitch = openWorldbookStitchModal({ leftBook: name });
        }, { path: plugin, name: book });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-entry-switch="left"]').length === 1);
        await cdp.clickSelector('[data-stitch-ai-open]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-root]'));
        await cdp.clickSelector('[data-stai-api-cfg-toggle]');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-api-cfg-modal [data-stai-cfg-save]'));
        const box = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-stitch-api-cfg-modal');
            const r = modal.getBoundingClientRect();
            return {
                top: Math.round(r.top),
                gapTop: Math.round(r.top),
                gapBottom: Math.round(innerHeight - r.bottom),
                centredWouldBe: Math.round((innerHeight - r.height) / 2),
            };
        });
        assert.ok(box.gapBottom > box.gapTop + 20, `desktop dialog sits above centre: ${JSON.stringify(box)}`);
        assert.ok(box.top < box.centredWouldBe, `desktop dialog is higher than plain centring: ${JSON.stringify(box)}`);
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
    } finally {
        await cdp.close();
        await server.stop();
    }
});

test('R53/R49: the book picker splits 世界书/预设 into two panes and groups worldbooks', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const bookPlot = '分组剧情书';
        const bookStyle = '分组文风书';
        const bookLoose = '分组未归类书';
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.desktop,
            seed: createDefaultSeed({
                characters: [],
                worldbooks: {
                    [bookPlot]: makeBook([makeEntry(0, { comment: '剧情条目', content: '剧情' })]),
                    [bookStyle]: makeBook([makeEntry(0, { comment: '文风条目', content: '文风' })]),
                    [bookLoose]: makeBook([makeEntry(0, { comment: '散条目', content: '散' })]),
                },
                pluginSettings: {
                    autoScanNewCharacters: false,
                    groups: [
                        { id: 'g_plot', name: '剧情', color: '#4c6ef5', collapsed: false },
                        { id: 'g_style', name: '文风', color: '#e06c75', collapsed: false },
                    ],
                    assignments: {
                        [bookPlot]: 'g_plot',
                        [bookStyle]: 'g_style',
                    },
                },
            }),
        });
        await cdp.evalFn(async ({ path, name }) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.stitch = openWorldbookStitchModal({ leftBook: name });
        }, { path: plugin, name: bookPlot });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-entry-switch="left"]').length === 1);
        await cdp.clickSelector('[data-stitch-ai-open]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-stai-root]'));

        // 应用目标卡的书目选择：世界书 / 预设分栏 + 世界书分组
        const pick = await cdp.evalFn(() => {
            const rows = [...document.querySelectorAll('.wbo-stai-book-row')];
            const target = rows.find((r) => r.querySelector('.wbo-stai-field-label')?.textContent === '目标书目');
            const segs = [...target.querySelectorAll('[data-stai-book-kind]')].map((b) => b.textContent.trim());
            const side = target.querySelector('[data-stai-book-trigger]').getAttribute('data-stai-book-trigger');
            // 打开世界书下拉（click 后 root 重建，需重新查 DOM）
            target.querySelector('[data-stai-book-trigger]').click();
            const pickEl = document.querySelector(`[data-stai-book-pick="${side}"]`);
            const popover = pickEl.querySelector('.wbo-stai-book-popover');
            const pills = [...popover.querySelectorAll('[data-stai-book-pill]')].map((p) => ({
                label: p.childNodes[0]?.textContent?.trim(),
                group: p.getAttribute('data-group'),
                active: p.classList.contains('is-active'),
            }));
            const groups = [...popover.querySelectorAll('[data-stai-book-group]')].map((g) => ({
                name: g.querySelector('.wbo-stai-book-group-name')?.textContent,
                count: g.querySelector('.wbo-stai-book-group-count')?.textContent,
                hasChevronSvg: Boolean(g.querySelector('.wbo-stai-book-group-head svg')),
                glyph: g.querySelector('.wbo-stai-book-group-head')?.textContent.trim(),
                books: [...g.querySelectorAll('[data-stai-book-opt]')].map((o) => o.getAttribute('data-name')),
            }));
            return { segs, pills, groups };
        });
        assert.deepEqual(pick.segs, ['世界书', '预设'], 'book picker must split 世界书/预设: ' + JSON.stringify(pick.segs));
        const pillLabels = pick.pills.map((p) => p.label);
        assert.ok(pillLabels[0] === '全部', 'pill bar must lead with 全部: ' + JSON.stringify(pillLabels));
        assert.ok(pillLabels.includes('剧情') && pillLabels.includes('文风') && pillLabels.includes('未分组'), 'pill bar must list each group: ' + JSON.stringify(pillLabels));
        assert.ok(pick.pills[0].active, '全部 pill must be active by default');
        const groupNames = pick.groups.map((g) => g.name);
        assert.ok(groupNames.includes('剧情') && groupNames.includes('文风'), 'grouped worldbooks must show our groups: ' + JSON.stringify(groupNames));
        const plotGroup = pick.groups.find((g) => g.name === '剧情');
        assert.ok(plotGroup && plotGroup.hasChevronSvg, 'group head must use a chevron SVG icon');
        assert.ok(!/[▸▾▶◀▲▼]/.test(plotGroup.glyph || ''), 'group head must not use ▸/▾ text glyphs: ' + JSON.stringify(plotGroup.glyph));
        assert.ok(plotGroup.books.includes('分组剧情书'), '剧情 group must contain its book: ' + JSON.stringify(plotGroup.books));

        // 未归类书应出现在「未分组」组
        const ungrouped = pick.groups.find((g) => g.name === '未分组');
        assert.ok(ungrouped && ungrouped.books.includes('分组未归类书'), 'unassigned book must fall into 未分组: ' + JSON.stringify(pick.groups));

        // 点「剧情」胶囊：只显示该组
        await cdp.clickSelector('[data-stai-book-pill][data-group="g_plot"]', { scroll: false });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-stai-book-pill][data-group="g_plot"].is-active').length === 1);
        const filteredGroups = await cdp.evalFn(() => {
            const popover = document.querySelector('.wbo-stai-book-popover');
            return [...popover.querySelectorAll('[data-stai-book-group]')].map((g) => g.querySelector('.wbo-stai-book-group-name')?.textContent);
        });
        assert.deepEqual(filteredGroups, ['剧情'], 'picking a group pill must show only that group: ' + JSON.stringify(filteredGroups));

        // 点回「全部」：所有组恢复
        await cdp.clickSelector('[data-stai-book-pill][data-group="__all__"]', { scroll: false });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-stai-book-group]').length === 3);

        // 折叠分组：点标题后该组书行隐藏
        await cdp.clickSelector('[data-stai-book-group-toggle="g_plot"]', { scroll: false });
        await waitForCondition(cdp, () => document.querySelector('[data-stai-book-group-toggle="g_plot"]')?.getAttribute('aria-expanded') === 'false');
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('[data-stai-book-group] [data-stai-book-opt][data-name="分组剧情书"]').length), 0);

        // 切到预设分栏：应显示预设列表而非世界书分组
        await cdp.clickSelector('[data-stai-book-kind="left"][data-kind="preset"]', { scroll: false });
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-stai-book-pick] .wbo-stai-book-list')));
        const presetView = await cdp.evalFn(() => {
            const rows = [...document.querySelectorAll('.wbo-stai-book-row')];
            const target = rows.find((r) => r.querySelector('.wbo-stai-field-label')?.textContent === '目标书目');
            return {
                groups: target.querySelectorAll('[data-stai-book-group]').length,
                opts: [...target.querySelectorAll('[data-stai-book-opt]')].map((o) => o.getAttribute('data-kind')),
            };
        });
        assert.equal(presetView.groups, 0, 'preset pane must not show worldbook groups');
        assert.ok(presetView.opts.every((k) => k === 'preset'), 'preset pane must list presets only: ' + JSON.stringify(presetView.opts));

        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
    } finally {
        await cdp.close();
        await server.stop();
    }
});
