import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (file) => import(pathToFileURL(resolve(suite, 'lib', file)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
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
            return {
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
        assert.deepEqual(aiCfgRest, {
            tabOrder: ['write', 'cot', 'placement', 'audit'],
            defaultsToCustomApi: true,
            cfgInputsCount: 4,
            allSpellcheckFalse: true,
            noHorizOverflow: true,
            cfgSelectHeights: [],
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
