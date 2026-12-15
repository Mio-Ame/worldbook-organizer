import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await load('fixtures.mjs');
const { getServerState, openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

async function installMockImportInput(cdp) {
    await cdp.evalFn(() => {
        document.getElementById('world_import_file')?.remove();
        const input = document.createElement('input');
        input.type = 'file';
        input.id = 'world_import_file';
        input.multiple = true;
        window.__WBO_NATIVE_IMPORT_LOG__ = [];
        window.__WBO_SCROLL_INTO_VIEW_CALLS__ = [];
        const origScroll = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (...args) {
            const stack = String(new Error().stack || '');
            if (stack.includes('worldbook-organizer')) {
                window.__WBO_SCROLL_INTO_VIEW_CALLS__.push(stack);
            }
            return origScroll?.apply(this, args);
        };
        input.addEventListener('change', () => {
            window.__WBO_NATIVE_IMPORT_LOG__.push(Array.from(input.files || []).map((f) => f.name));
        });
        document.body.append(input);
        window.__WBO_SELECT_IMPORT_FILES__ = (specs) => {
            const dt = new DataTransfer();
            for (const { name, content } of specs) {
                dt.items.add(new File([content], name, { type: 'application/json' }));
            }
            input.files = dt.files;
            input.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
        };
    });
}

test('Scenario B: worldbook import protection covers passthrough, rename with importOrganize, overwrite, cancel, toggle off, and mixed multi-file across themes & viewports', async () => {
    const seed = createDefaultSeed({
        characters: [],
        selected_world_info: [],
        worldbooks: {
            特征旧书: makeBook([makeEntry(0, { comment: '旧书原条目', content: '务必保留旧内容' })]),
            另一旧书: makeBook([makeEntry(0, { comment: '另一旧书原条目', content: '另一旧内容' })]),
        },
        pluginSettings: {
            autoScanNewCharacters: false,
            protectWorldbookImportOverwrite: true,
            themePalette: 'ink',
            themeMode: 'light',
            groups: [{ id: 'g-auto', name: '自动归类组' }],
            assignments: {},
            importOrganize: {
                sensitivePromptSeen: true,
                sensitiveGroupId: '',
                rules: [{ id: 'r1', keyword: '特征', groupId: 'g-auto' }],
            },
        },
    });

    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { seed, viewport: VIEWPORTS.desktop });
        await installMockImportInput(cdp);

        // 1. Non-conflicting file passes straight through without opening confirmation modal
        await cdp.evalFn(() => {
            window.__WBO_SELECT_IMPORT_FILES__([
                { name: '全新导入书.json', content: JSON.stringify({ entries: { 0: { uid: 0, content: 'clean' } } }) },
            ]);
        });
        await cdp.evalFn(() => new Promise((r) => setTimeout(r, 40)));
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-wbo-import-conflict]'))), false);
        assert.deepEqual(await cdp.evalFn(() => window.__WBO_NATIVE_IMPORT_LOG__), [['全新导入书.json']]);

        // 2. Single conflicting file -> choose "save as (1)" -> preserves old book & triggers importOrganize
        await cdp.evalFn(() => {
            window.__WBO_SELECT_IMPORT_FILES__([
                {
                    name: '特征旧书.json',
                    content: JSON.stringify({ entries: { 0: { uid: 0, comment: '新版导入条目', content: '新版内容不应覆盖旧书' } } }),
                },
            ]);
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-import-conflict]')));
        const singleModal = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-import-conflict-modal');
            const rect = modal.getBoundingClientRect();
            return {
                renameText: modal.querySelector('[data-import-choice="rename"]')?.textContent?.trim(),
                overwriteText: modal.querySelector('[data-import-choice="overwrite"]')?.textContent?.trim(),
                fitsViewport: rect.left >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
                palette: modal.getAttribute('data-wbo-palette'),
                isLight: modal.classList.contains('wbo-theme-light'),
            };
        });
        assert.equal(singleModal.renameText, '另存为「特征旧书 (1)」并保留旧书');
        assert.equal(singleModal.overwriteText, '覆盖原有「特征旧书」');
        assert.equal(singleModal.fitsViewport, true);
        assert.equal(singleModal.palette, 'ink');
        assert.equal(singleModal.isLight, true);

        await cdp.clickSelector('[data-import-choice="rename"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-wbo-import-conflict]'));
        await waitForCondition(cdp, async () => {
            const st = await (await fetch('/__test/state')).json();
            return Boolean(st.worldbooks['特征旧书 (1)']) && st.extension_settings?.worldbook_organizer?.assignments?.['特征旧书 (1)'] === 'g-auto';
        });

        const afterRename = await getServerState(baseUrl);
        assert.equal(afterRename.worldbooks['特征旧书'].entries['0'].content, '务必保留旧内容');
        assert.equal(afterRename.worldbooks['特征旧书 (1)'].entries['0'].content, '新版内容不应覆盖旧书');
        assert.equal(afterRename.extension_settings.worldbook_organizer.assignments['特征旧书 (1)'], 'g-auto');
        assert.equal(await cdp.evalFn(() => window.__WBO_NATIVE_IMPORT_LOG__.length), 1, 'rename path must not leak to native handler');

        // 3. Single conflicting file -> cancel writes nothing, clears input.value, re-selecting same file triggers modal again
        await cdp.evalFn(() => {
            window.__WBO_SELECT_IMPORT_FILES__([
                { name: '特征旧书.json', content: JSON.stringify({ entries: { 0: { uid: 0, content: 'canceled' } } }) },
            ]);
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-import-conflict]')));
        await cdp.clickSelector('[data-import-choice="cancel"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-wbo-import-conflict]'));
        assert.equal(await cdp.evalFn(() => document.getElementById('world_import_file').value), '');
        assert.equal((await getServerState(baseUrl)).worldbooks['特征旧书 (2)'], undefined);

        // Re-select same filename immediately -> modal must trigger again
        await cdp.evalFn(() => {
            window.__WBO_SELECT_IMPORT_FILES__([
                { name: '特征旧书.json', content: JSON.stringify({ entries: { 0: { uid: 0, content: 'reselected' } } }) },
            ]);
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-import-conflict]')));

        // 4. Single conflicting file -> choose "overwrite" forwards once to native handler
        await cdp.clickSelector('[data-import-choice="overwrite"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-wbo-import-conflict]'));
        await waitForCondition(cdp, () => window.__WBO_NATIVE_IMPORT_LOG__.length === 2);
        assert.deepEqual(await cdp.evalFn(() => window.__WBO_NATIVE_IMPORT_LOG__[1]), ['特征旧书.json']);

        // 5. Switch to mobile viewport, test mixed multi-file batch & one-click auto-suffix + theme responsiveness
        await cdp.setViewport(VIEWPORTS.mobile);
        await cdp.evalFn(() => {
            window.__WBO_SELECT_IMPORT_FILES__([
                { name: '不重名新书.json', content: JSON.stringify({ entries: {} }) },
                { name: '特征旧书.json', content: JSON.stringify({ entries: { 0: { uid: 0, content: 'batch-1' } } }) },
                { name: '另一旧书.json', content: JSON.stringify({ entries: { 0: { uid: 0, content: 'batch-2' } } }) },
            ]);
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-import-conflict]')));
        const batchLayout = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-import-conflict-modal');
            const rect = modal.getBoundingClientRect();
            const rows = modal.querySelectorAll('[data-import-conflict-row]').length;
            return {
                rows,
                fitsMobile: rect.left >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
            };
        });
        assert.deepEqual(batchLayout, { rows: 2, fitsMobile: true });
        await cdp.clickSelector('[data-import-batch="apply"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-wbo-import-conflict]'));
        await waitForCondition(cdp, async () => {
            const st = await (await fetch('/__test/state')).json();
            return Boolean(st.worldbooks['特征旧书 (2)']) && Boolean(st.worldbooks['另一旧书 (1)']) && window.__WBO_NATIVE_IMPORT_LOG__.length === 3;
        });
        const afterBatch = await getServerState(baseUrl);
        assert.equal(afterBatch.worldbooks['特征旧书'].entries['0'].content, '务必保留旧内容');
        assert.equal(afterBatch.worldbooks['特征旧书 (2)'].entries['0'].content, 'batch-1');
        assert.equal(afterBatch.worldbooks['另一旧书'].entries['0'].content, '另一旧内容');
        assert.equal(afterBatch.worldbooks['另一旧书 (1)'].entries['0'].content, 'batch-2');
        assert.deepEqual(await cdp.evalFn(() => window.__WBO_NATIVE_IMPORT_LOG__[2]), ['不重名新书.json']);

        // 6. Toggle OFF "世界书导入重名保护" in Settings UI -> conflicting file bypasses completely
        await openManager(cdp);
        await cdp.clickSelector('[data-action="open-settings-modal"]');
        await cdp.clickSelector('[data-settings-tab="advanced"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-setting="protectWorldbookImportOverwrite"]')));
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-setting="protectWorldbookImportOverwrite"]').checked), true);
        await cdp.clickSelector('[data-setting="protectWorldbookImportOverwrite"]');
        await cdp.clickSelector('.wbo-settings-font-surface .wbo-modal-close');
        await waitForCondition(cdp, () => !document.querySelector('[data-setting="protectWorldbookImportOverwrite"]'));

        await cdp.evalFn(() => {
            window.__WBO_SELECT_IMPORT_FILES__([
                { name: '特征旧书.json', content: JSON.stringify({ entries: {} }) },
            ]);
        });
        await cdp.evalFn(() => new Promise((r) => setTimeout(r, 40)));
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-wbo-import-conflict]'))), false);
        assert.deepEqual(await cdp.evalFn(() => window.__WBO_NATIVE_IMPORT_LOG__[3]), ['特征旧书.json']);
        assert.deepEqual(await cdp.evalFn(() => window.__WBO_SCROLL_INTO_VIEW_CALLS__), [], 'plugin must never call native scrollIntoView');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('Scenario A: saving a conflicting embedded character_book as (1) updates ONLY the target card while preserving old book & old card', async () => {
    const sharedBook = '共有世界书';
    const seed = createDefaultSeed({
        characters: [
            {
                avatar: 'old-version.png',
                name: '旧版角色卡',
                shallow: false,
                data: {
                    name: '旧版角色卡',
                    extensions: { world: sharedBook },
                    character_book: {
                        name: sharedBook,
                        entries: [{ id: 0, comment: '旧版内嵌', keys: ['旧'], content: '旧卡内嵌正文' }],
                    },
                },
            },
            {
                avatar: 'new-version.png',
                name: '新版同名角色卡',
                shallow: false,
                data: {
                    name: '新版同名角色卡',
                    extensions: { world: '' },
                    character_book: {
                        name: sharedBook,
                        entries: [{ id: 0, comment: '新版独有条目', keys: ['新'], content: '新版独立世界书正文' }],
                    },
                },
            },
        ],
        worldbooks: {
            [sharedBook]: makeBook([makeEntry(0, { comment: '旧版正式世界书', content: '旧版正式书不能被覆盖' })]),
        },
        selected_world_info: [],
        pluginSettings: { autoScanNewCharacters: false },
    });

    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { seed, viewport: VIEWPORTS.mobile });
        await openManager(cdp);
        await cdp.clickSelector('#wbo-mgr-scan-btn');

        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-conflict-embedded-section] [data-cov-import-rename="new-version.png"]')));
        await cdp.clickSelector('[data-wbo-conflict-embedded-section] [data-cov-import-rename="new-version.png"]');

        await waitForCondition(cdp, async () => {
            const st = await (await fetch('/__test/state')).json();
            return Boolean(st.worldbooks['共有世界书 (1)']);
        });

        const state = await getServerState(baseUrl);
        assert.equal(state.worldbooks[sharedBook].entries['0'].content, '旧版正式书不能被覆盖');
        assert.equal(state.worldbooks['共有世界书 (1)'].entries['0'].content, '新版独立世界书正文');

        const clientBindings = await cdp.evalFn(() => {
            const chars = window.SillyTavern.getContext().characters;
            return {
                oldWorld: chars.find((c) => c.avatar === 'old-version.png')?.data?.extensions?.world,
                newWorld: chars.find((c) => c.avatar === 'new-version.png')?.data?.extensions?.world,
            };
        });
        assert.deepEqual(clientBindings, {
            oldWorld: sharedBook,
            newWorld: '共有世界书 (1)',
        });
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('Scenario C: sequential character card imports with same embedded worldbook prompt automatically on CHARACTER_IMPORTED and split without touching old card', async () => {
    const sharedBook = '同卡世界书';
    const seed = createDefaultSeed({
        characters: [
            {
                avatar: '角色甲.png',
                name: '角色甲',
                shallow: false,
                data: {
                    name: '角色甲',
                    extensions: { world: sharedBook },
                    character_book: {
                        name: sharedBook,
                        entries: [{ id: 0, comment: '初版条目', keys: ['初版'], content: '初版角色卡正文' }],
                    },
                },
            },
        ],
        worldbooks: {
            [sharedBook]: makeBook([makeEntry(0, { comment: '初版世界书', content: '初版世界书不得被新卡覆盖' })]),
        },
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            protectWorldbookImportOverwrite: true,
        },
    });

    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { seed, viewport: VIEWPORTS.mobile });

        // Simulate SillyTavern importing a second same-name character card and firing CHARACTER_IMPORTED
        await cdp.evalFn(async (bookName) => {
            window.__WBO_SCROLL_CALLS_SCENARIO_C__ = [];
            const origScroll = Element.prototype.scrollIntoView;
            Element.prototype.scrollIntoView = function (...args) {
                const stack = String(new Error().stack || '');
                if (stack.includes('worldbook-organizer')) window.__WBO_SCROLL_CALLS_SCENARIO_C__.push(stack);
                return origScroll?.apply(this, args);
            };
            const ctx = window.SillyTavern.getContext();
            ctx.characters.push({
                avatar: '角色甲 (1).png',
                name: '角色甲',
                shallow: false,
                data: {
                    name: '角色甲',
                    extensions: { world: bookName },
                    character_book: {
                        name: bookName,
                        entries: [{ id: 0, comment: '二版条目', keys: ['二版'], content: '第二张同名卡独立世界书正文' }],
                    },
                },
            });
            await ctx.eventSource.emit(ctx.eventTypes.CHARACTER_IMPORTED, '角色甲 (1).png');
        }, sharedBook);

        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-char-import-conflict]')));
        const modalInfo = await cdp.evalFn(() => {
            const dlg = document.querySelector('[data-wbo-char-import-conflict]');
            return {
                lead: dlg.querySelector('.wbo-import-conflict-lead')?.textContent || '',
                btnText: dlg.querySelector('[data-char-import-choice="rename"]')?.textContent?.trim() || '',
            };
        });
        assert.match(modalInfo.lead, /角色甲/);
        assert.match(modalInfo.lead, /同卡世界书/);
        assert.equal(modalInfo.btnText, '另存为「同卡世界书 (1)」并仅绑定此新卡');

        await cdp.clickSelector('[data-char-import-choice="rename"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-wbo-char-import-conflict]'));
        await waitForCondition(cdp, async () => {
            const st = await (await fetch('/__test/state')).json();
            return Boolean(st.worldbooks['同卡世界书 (1)']);
        });

        const state = await getServerState(baseUrl);
        assert.equal(state.worldbooks[sharedBook].entries['0'].content, '初版世界书不得被新卡覆盖');
        assert.equal(state.worldbooks['同卡世界书 (1)'].entries['0'].content, '第二张同名卡独立世界书正文');

        const bindings = await cdp.evalFn(() => {
            const chars = window.SillyTavern.getContext().characters;
            return {
                card1: chars.find((c) => c.avatar === '角色甲.png')?.data?.extensions?.world,
                card2: chars.find((c) => c.avatar === '角色甲 (1).png')?.data?.extensions?.world,
                scrollCalls: window.__WBO_SCROLL_CALLS_SCENARIO_C__,
            };
        });
        assert.deepEqual(bindings, {
            card1: sharedBook,
            card2: '同卡世界书 (1)',
            scrollCalls: [],
        });
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
