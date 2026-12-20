import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('character import conflict actions describe native overwrite or shared-book behavior', () => {
    const source = readFileSync(resolve('src/worldbook-import-protect.js'), 'utf8');
    assert.match(source, /按酒馆原生直接导入（可能覆盖或共用旧书）/);
    assert.match(source, /按酒馆原生导入（可能覆盖或共用）/);
    assert.match(source, /全部按酒馆原生导入（可能覆盖或共用旧书）/);
    assert.match(source, /按酒馆原生直接覆盖「\$\{esc\(single\.originalName\)\}」/,
        'the independent worldbook JSON import dialog keeps its direct-overwrite wording');
    assert.doesNotMatch(source, /按酒馆原生直接导入（会覆盖旧书）|按酒馆原生导入（会覆盖）|全部按酒馆原生导入（会覆盖旧书）/);
});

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
                cancelText: modal.querySelector('[data-import-choice="cancel"]')?.textContent?.trim(),
                fitsViewport: rect.left >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
                palette: modal.getAttribute('data-wbo-palette'),
                isLight: modal.classList.contains('wbo-theme-light'),
            };
        });
        assert.equal(singleModal.renameText, '另存为「特征旧书 (1)」并保留旧书');
        assert.equal(singleModal.overwriteText, '按酒馆原生直接覆盖「特征旧书」');
        assert.equal(singleModal.cancelText, '取消导入世界书');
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
        await cdp.clickSelector('[data-settings-tab="imports"]');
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

test('Scenario D: native #character_import_file PNG upload rewrites conflicting character_book to (1) BEFORE host overwrite', async () => {
    const sharedBook = '同卡原书';
    const seed = createDefaultSeed({
        characters: [
            {
                avatar: '卡一.png',
                name: '同名角色',
                shallow: false,
                data: {
                    name: '同名角色',
                    extensions: { world: sharedBook },
                    character_book: {
                        name: sharedBook,
                        entries: [{ id: 0, comment: '卡一条目', content: '卡一内容' }],
                    },
                },
            },
        ],
        worldbooks: {
            [sharedBook]: makeBook([makeEntry(0, { comment: '老卡正式世界书', content: '老卡原始正文绝不可被覆盖' })]),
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
        await resetAndBoot(cdp, baseUrl, { seed, viewport: VIEWPORTS.desktop });

        // Install realistic native #character_import_file handler that OVERWRITES worldbooks[bookName] from PNG metadata
        await cdp.evalFn(() => {
            document.getElementById('character_import_file')?.remove();
            const input = document.createElement('input');
            input.type = 'file';
            input.id = 'character_import_file';
            input.multiple = true;
            window.__WBO_CHAR_IMPORT_CALLS__ = [];
            window.__WBO_SCROLL_CALLS_SCENARIO_D__ = [];
            const origScroll = Element.prototype.scrollIntoView;
            Element.prototype.scrollIntoView = function (...args) {
                const stack = String(new Error().stack || '');
                if (stack.includes('worldbook-organizer')) window.__WBO_SCROLL_CALLS_SCENARIO_D__.push(stack);
                return origScroll?.apply(this, args);
            };

            const decoder = new TextDecoder();
            const encoder = new TextEncoder();
            const makeChunk = (type, dataBytes) => {
                const raw = new Uint8Array(dataBytes.length + 12);
                const view = new DataView(raw.buffer);
                view.setUint32(0, dataBytes.length);
                raw.set(encoder.encode(type), 4);
                raw.set(dataBytes, 8);
                let crc = 0xffffffff;
                for (const b of raw.subarray(4, raw.length - 4)) {
                    crc ^= b;
                    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
                }
                view.setUint32(raw.length - 4, crc ^ 0xffffffff);
                return raw;
            };
            window.__WBO_MAKE_PNG_CARD__ = (fileName, card) => {
                const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
                const ihdr = makeChunk('IHDR', Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
                const jsonBytes = encoder.encode(JSON.stringify(card));
                const b64 = btoa(String.fromCharCode(...jsonBytes));
                const tEXt = makeChunk('tEXt', encoder.encode(`chara\0${b64}`));
                const iend = makeChunk('IEND', new Uint8Array(0));
                return new File([sig, ihdr, tEXt, iend], fileName, { type: 'image/png' });
            };
            const decodePngCard = async (file) => {
                const bytes = new Uint8Array(await file.arrayBuffer());
                const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                for (let offset = 8; offset + 12 <= bytes.length;) {
                    const len = view.getUint32(offset);
                    const end = offset + 12 + len;
                    const type = decoder.decode(bytes.subarray(offset + 4, offset + 8));
                    if (type === 'tEXt') {
                        const data = bytes.subarray(offset + 8, end - 4);
                        const sep = data.indexOf(0);
                        const key = sep >= 0 ? decoder.decode(data.subarray(0, sep)) : '';
                        if (key === 'chara' || key === 'ccv3') {
                            const b64 = decoder.decode(data.subarray(sep + 1));
                            const rawJson = decoder.decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
                            return JSON.parse(rawJson);
                        }
                    }
                    offset = end;
                }
                return null;
            };

            input.addEventListener('change', async () => {
                for (const file of Array.from(input.files || [])) {
                    const card = await decodePngCard(file);
                    if (!card) continue;
                    window.__WBO_CHAR_IMPORT_CALLS__.push({
                        fileName: file.name,
                        bookName: card.data?.character_book?.name,
                        world: card.data?.extensions?.world,
                    });
                    const ctx = window.SillyTavern.getContext();
                    const rt = window.__ST_HOST_RUNTIME__;
                    const book = card.data?.character_book;
                    const targetBookName = book?.name || card.data?.extensions?.world || '';
                    if (targetBookName && book) {
                        const converted = rt.convertCharacterBook(structuredClone(book));
                        // Host native import OVERWRITES whatever targetBookName points to
                        await rt.saveWorldInfo(targetBookName, converted);
                        await rt.updateWorldInfoList();
                    }
                    ctx.characters.push({
                        avatar: file.name,
                        name: card.data.name,
                        shallow: false,
                        data: structuredClone(card.data),
                    });
                }
            });

            document.body.append(input);
            window.__WBO_SELECT_PNG_CARD__ = (fileName, card) => {
                const dt = new DataTransfer();
                dt.items.add(window.__WBO_MAKE_PNG_CARD__(fileName, card));
                input.files = dt.files;
                input.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
            };
        });

        // 1. Conflicting PNG card selected -> pre-import modal intercepts BEFORE host overwrites 同卡原书
        await cdp.evalFn((bookName) => {
            window.__WBO_SELECT_PNG_CARD__('卡二.png', {
                spec: 'chara_card_v2',
                spec_version: '2.0',
                data: {
                    name: '同名角色',
                    extensions: { world: bookName },
                    character_book: {
                        name: bookName,
                        entries: [{ id: 0, comment: '卡二条目', content: '新卡独立正文' }],
                    },
                },
            });
        }, sharedBook);

        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-char-file-conflict]')));
        assert.equal(await cdp.evalFn(() => window.__WBO_CHAR_IMPORT_CALLS__.length), 0, 'native importer must not run while modal is open');
        assert.equal(
            await cdp.evalFn(() => document.querySelector('[data-char-file-choice="rename"]')?.textContent?.trim()),
            '顺延为「同卡原书 (1)」并导入',
        );
        assert.equal(
            await cdp.evalFn(() => document.querySelector('[data-char-file-choice="keep"]')?.textContent?.trim()),
            '按酒馆原生直接导入（可能覆盖或共用旧书）',
        );
        assert.equal(
            await cdp.evalFn(() => document.querySelector('[data-char-file-choice="cancel"]')?.textContent?.trim()),
            '取消导入角色卡',
        );

        await cdp.clickSelector('[data-char-file-choice="rename"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-wbo-char-file-conflict]'));
        await waitForCondition(cdp, async () => {
            const st = await (await fetch('/__test/state')).json();
            return Boolean(st.worldbooks['同卡原书 (1)']);
        });

        const stateAfterRename = await getServerState(baseUrl);
        assert.equal(stateAfterRename.worldbooks[sharedBook].entries['0'].content, '老卡原始正文绝不可被覆盖');
        assert.equal(stateAfterRename.worldbooks['同卡原书 (1)'].entries['0'].content, '新卡独立正文');
        const importReport = await cdp.evalFn(() => {
            const chars = window.SillyTavern.getContext().characters;
            return {
                calls: window.__WBO_CHAR_IMPORT_CALLS__,
                card1World: chars.find((c) => c.avatar === '卡一.png')?.data?.extensions?.world,
                card2World: chars.find((c) => c.avatar === '卡二.png')?.data?.extensions?.world,
            };
        });
        assert.deepEqual(importReport, {
            calls: [{ fileName: '卡二.png', bookName: '同卡原书 (1)', world: '同卡原书 (1)' }],
            card1World: sharedBook,
            card2World: '同卡原书 (1)',
        });

        // 2. Cancel -> 0 native imports, input.value === ''
        await cdp.evalFn((bookName) => {
            window.__WBO_SELECT_PNG_CARD__('卡三.png', {
                spec: 'chara_card_v2',
                data: { name: '同名角色', extensions: { world: bookName }, character_book: { name: bookName, entries: [{ id: 0, content: 'canceled' }] } },
            });
        }, sharedBook);
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-char-file-conflict]')));
        await cdp.clickSelector('[data-char-file-choice="cancel"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-wbo-char-file-conflict]'));
        assert.equal(await cdp.evalFn(() => document.getElementById('character_import_file').value), '');
        assert.equal(await cdp.evalFn(() => window.__WBO_CHAR_IMPORT_CALLS__.length), 1);

        // 3. Clean non-conflicting PNG while protection ON -> automatic passthrough, zero modals
        await cdp.evalFn(() => {
            window.__WBO_SELECT_PNG_CARD__('卡四.png', {
                spec: 'chara_card_v2',
                data: { name: '角色四', extensions: { world: '新独立书' }, character_book: { name: '新独立书', entries: [{ id: 0, content: 'clean' }] } },
            });
        });
        await waitForCondition(cdp, () => window.__WBO_CHAR_IMPORT_CALLS__.length === 2);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-wbo-char-file-conflict]'))), false);

        // 4. Toggle OFF protection -> conflicting PNG bypasses directly
        await cdp.evalFn((bookName) => {
            window.SillyTavern.getContext().extensionSettings.worldbook_organizer.protectWorldbookImportOverwrite = false;
            window.__WBO_SELECT_PNG_CARD__('卡五.png', {
                spec: 'chara_card_v2',
                data: { name: '角色五', extensions: { world: bookName }, character_book: { name: bookName, entries: [{ id: 0, content: 'direct-overwrite-when-off' }] } },
            });
        }, sharedBook);
        await waitForCondition(cdp, () => window.__WBO_CHAR_IMPORT_CALLS__.length === 3);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-wbo-char-file-conflict]'))), false);
        assert.deepEqual(await cdp.evalFn(() => window.__WBO_SCROLL_CALLS_SCENARIO_D__), []);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('Scenario E: first-time onboarding preview, dont-ask-again auto mode, one-click disable, and Scan shared card timestamps + soft diff pills', async () => {
    const bookName = '共时测试书';
    const time1 = new Date(2026, 11, 10, 21, 15, 0).getTime();
    const time2 = new Date(2026, 11, 15, 13, 42, 0).getTime();
    const seed = createDefaultSeed({
        characters: [
            {
                avatar: '周之逸.png',
                name: '周之逸',
                shallow: false,
                data: {
                    name: '周之逸',
                    create_date: '2026-12-10 @21h 15m 00s',
                    extensions: { world: bookName },
                    character_book: { name: bookName, entries: [{ id: 0, comment: '老卡设定', content: '老卡 18 条之一' }] },
                },
            },
            {
                avatar: '周之逸 (1).png',
                name: '周之逸',
                shallow: false,
                data: {
                    name: '周之逸',
                    extensions: { world: bookName },
                    character_book: { name: bookName, entries: [{ id: 0, comment: '新卡设定', content: '新卡独有正文' }] },
                },
            },
        ],
        worldbooks: {
            [bookName]: makeBook([makeEntry(0, { comment: '共用原本', content: '老卡 18 条之一' })]),
        },
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            protectWorldbookImportOverwrite: true,
            protectWorldbookImportMode: 'ask',
            protectWorldbookImportIntroSeen: false,
        },
    });

    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { seed, viewport: VIEWPORTS.mobile });
        // Populate top-level `date_added` just as real SillyTavern does for characters in memory
        await cdp.evalFn((t2) => {
            const c2 = window.SillyTavern.getContext().characters.find((c) => c.avatar === '周之逸 (1).png');
            if (c2) c2.date_added = t2;
        }, time2);

        // 1. Scan modal -> 多卡共用书 displays sorted import timestamps, soft non-primary buttons, and 对比差异
        await openManager(cdp);
        await cdp.clickSelector('#wbo-mgr-scan-btn');
        await cdp.clickSelector('[data-cov-tab="shared"]');
        const sharedUi = await cdp.evalFn(() => {
            const rows = [...document.querySelectorAll('[data-cov-pane="shared"] .wbo-cov-shared-owner-row')];
            const splitBtns = [...document.querySelectorAll('[data-cov-pane="shared"] [data-cov-import-rename]')];
            const diffBtns = [...document.querySelectorAll('[data-cov-pane="shared"] [data-cov-emb-diff]')];
            return {
                rowCount: rows.length,
                metas: rows.map((r) => r.querySelector('.wbo-cov-owner-meta')?.textContent || ''),
                anyPrimaryBlack: splitBtns.some((b) => b.classList.contains('is-primary')),
                diffCount: diffBtns.length,
            };
        });
        assert.equal(sharedUi.rowCount, 2);
        assert.match(sharedUi.metas[0], /12-10 21:15 导入/);
        assert.match(sharedUi.metas[1], /12-15 13:42 导入/);
        assert.equal(sharedUi.anyPrimaryBlack, false, 'split buttons should use soft theme surface rather than harsh black fill');
        assert.equal(sharedUi.diffCount, 2, 'each shared card with embedded entries offers 对比差异');

        // Clicking 对比差异 compares this card's embedded worldbook against the shared book
        await cdp.clickSelector('[data-cov-shared-owner="周之逸 (1).png"] [data-cov-emb-diff]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-diff-close]')));
        await cdp.clickSelector('[data-diff-close]');
        await waitForCondition(cdp, () => !document.querySelector('[data-diff-close]'));
        await cdp.evalFn(() => document.querySelector('[data-cov-tab]')?.closest('.wbo-modal')?.querySelector('.wbo-modal-close')?.click());
        await waitForCondition(cdp, () => !document.querySelector('[data-cov-tab]'));

        // 2. First-time PNG card conflict -> renders comparison preview, "不再弹窗" checkbox & disable button
        await installMockImportInput(cdp);
        await cdp.evalFn(() => {
            document.getElementById('character_import_file')?.remove();
            const input = document.createElement('input');
            input.type = 'file';
            input.id = 'character_import_file';
            window.__WBO_E_IMPORTS__ = [];
            const encoder = new TextEncoder();
            const makeChunk = (type, dataBytes) => {
                const raw = new Uint8Array(dataBytes.length + 12);
                const view = new DataView(raw.buffer);
                view.setUint32(0, dataBytes.length);
                raw.set(encoder.encode(type), 4);
                raw.set(dataBytes, 8);
                let crc = 0xffffffff;
                for (const b of raw.subarray(4, raw.length - 4)) {
                    crc ^= b;
                    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
                }
                view.setUint32(raw.length - 4, crc ^ 0xffffffff);
                return raw;
            };
            input.addEventListener('change', async () => {
                for (const f of Array.from(input.files || [])) {
                    window.__WBO_E_IMPORTS__.push(f.name);
                }
            });
            document.body.append(input);
            window.__WBO_SEND_CARD__ = (fileName, book) => {
                const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
                const ihdr = makeChunk('IHDR', Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
                const b64 = btoa(String.fromCharCode(...encoder.encode(JSON.stringify({
                    spec: 'chara_card_v2',
                    data: { name: '周之逸', extensions: { world: book }, character_book: { name: book, entries: [{ id: 0, content: 'e' }] } },
                }))));
                const tEXt = makeChunk('tEXt', encoder.encode(`chara\0${b64}`));
                const iend = makeChunk('IEND', new Uint8Array(0));
                const dt = new DataTransfer();
                dt.items.add(new File([sig, ihdr, tEXt, iend], fileName, { type: 'image/png' }));
                input.files = dt.files;
                input.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
            };
        });

        await cdp.evalFn((b) => window.__WBO_SEND_CARD__('第一张导入卡.png', b), bookName);
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-char-file-conflict]')));
        const introState = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-import-conflict-modal');
            const mRect = modal.getBoundingClientRect();
            const renameBtn = modal.querySelector('[data-char-file-choice="rename"]');
            const renameStyle = getComputedStyle(renameBtn);
            const btns = [...modal.querySelectorAll('.wbo-import-conflict-actions .wbo-btn')];
            const leadParagraphs = [...modal.querySelectorAll('.wbo-import-conflict-lead')];
            return {
                hasPreview: Boolean(document.querySelector('[data-wbo-import-preview]')),
                hasDontAsk: Boolean(document.querySelector('[data-import-dont-ask-again]')),
                hasDisable: Boolean(document.querySelector('[data-char-file-choice="disable"]')),
                hasFootnote: Boolean(document.querySelector('.wbo-import-conflict-footnote')),
                hasSafeClass: Boolean(renameBtn?.classList.contains('wbo-import-btn-safe')),
                hasHarshPrimary: Boolean(renameBtn?.classList.contains('wbo-btn-primary')),
                renameBg: renameStyle.backgroundColor,
                renameText: renameBtn?.textContent?.trim() || '',
                cancelText: modal.querySelector('[data-char-file-choice="cancel"]')?.textContent?.trim() || '',
                previewText: modal.querySelector('[data-wbo-import-preview]')?.textContent || '',
                leadCount: leadParagraphs.length,
                leadCombined: leadParagraphs.map((p) => p.textContent).join('\n'),
                keepText: modal.querySelector('[data-char-file-choice="keep"]')?.textContent?.trim() || '',
                centeredXDiff: Math.abs((mRect.left + mRect.right) / 2 - window.innerWidth / 2),
                centeredYDiff: Math.abs((mRect.top + mRect.bottom) / 2 - window.innerHeight / 2),
                insideViewport: mRect.left >= 4 && mRect.right <= window.innerWidth - 4 && mRect.top >= 4 && mRect.bottom <= window.innerHeight - 4,
                allButtonsInside: btns.every((btn) => {
                    const bRect = btn.getBoundingClientRect();
                    return bRect.left >= mRect.left + 4
                        && bRect.right <= mRect.right - 4
                        && btn.scrollWidth <= btn.clientWidth + 2;
                }),
            };
        });
        assert.equal(introState.hasPreview, true);
        assert.equal(introState.hasDontAsk, true);
        assert.equal(introState.hasDisable, true);
        assert.equal(introState.hasFootnote, true);
        assert.equal(introState.hasSafeClass, true);
        assert.equal(introState.hasHarshPrimary, false, 'Scheme A must never use harsh black fill wbo-btn-primary');
        assert.notEqual(introState.renameBg, 'rgb(44, 44, 46)');
        assert.equal(introState.renameText.includes('推荐'), false);
        assert.equal(introState.cancelText, '取消导入角色卡');
        assert.ok(introState.leadCount >= 2, `expected multi-line lead explanation, got ${introState.leadCount}`);
        assert.match(introState.leadCombined, /酒馆原生/);
        assert.match(introState.previewText, /周之逸/);
        assert.match(introState.previewText, /12-10 21:15 导入/);
        assert.equal(introState.keepText, '按酒馆原生直接导入（可能覆盖或共用旧书）');
        assert.equal(introState.insideViewport, true);
        assert.ok(introState.centeredXDiff <= 4, `modal must be horizontally centered, diff=${introState.centeredXDiff}`);
        assert.ok(introState.centeredYDiff <= 24, `modal must be vertically centered, diff=${introState.centeredYDiff}`);
        assert.equal(introState.allButtonsInside, true, 'all modal buttons must fit inside modal borders');

        // Inline temporary rename flow: toggle inline editor, test chip preset, collision block, and custom name import
        await cdp.evalFn(() => document.querySelector('[data-import-rename-toggle]')?.click());
        const inlineState = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-import-conflict-modal');
            const editor = modal.querySelector('[data-import-rename-editor]');
            const mRect = modal.getBoundingClientRect();
            const eRect = editor.getBoundingClientRect();
            modal.querySelector('[data-import-suffix-preset="custom:-新版"]')?.click();
            const afterChipBtn = modal.querySelector('[data-char-file-choice="rename"]')?.textContent?.trim() || '';
            const input = modal.querySelector('[data-import-rename-input]');
            input.value = '共时测试书';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            const collisionDisabled = modal.querySelector('[data-char-file-choice="rename"]').disabled;
            const collisionHint = modal.querySelector('[data-import-rename-hint]')?.textContent || '';
            input.value = '自定义测试书名';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            return {
                editorVisible: !editor.hidden && eRect.height > 20,
                editorInsideModal: eRect.right <= mRect.right - 4 && eRect.left >= mRect.left + 4,
                afterChipBtn,
                collisionDisabled,
                collisionHint,
                validDisabled: modal.querySelector('[data-char-file-choice="rename"]').disabled,
                validBtnText: modal.querySelector('[data-char-file-choice="rename"]')?.textContent?.trim() || '',
                renameInputFontSize: parseFloat(getComputedStyle(input).fontSize),
            };
        });
        assert.equal(inlineState.editorVisible, true);
        assert.equal(inlineState.editorInsideModal, true);
        assert.equal(inlineState.afterChipBtn, '顺延为「共时测试书-新版」并导入');
        assert.equal(inlineState.collisionDisabled, true);
        assert.match(inlineState.collisionHint, /共时测试书/);
        assert.ok(inlineState.renameInputFontSize <= 13, `inline rename input must stay compact (<=13px), got ${inlineState.renameInputFontSize}`);
        assert.equal(inlineState.validDisabled, false);
        assert.equal(inlineState.validBtnText, '顺延为「自定义测试书名」并导入');

        // Submit inline custom rename and verify server saved literal "自定义测试书名" while old book stays intact
        await cdp.evalFn(() => document.querySelector('[data-char-file-choice="rename"]')?.click());
        await waitForCondition(cdp, () => !document.querySelector('[data-wbo-char-file-conflict]'));
        await waitForCondition(cdp, async () => {
            const st = await (await fetch('/__test/state')).json();
            return Boolean(st.worldbooks['自定义测试书名']);
        });
        assert.equal((await getServerState(baseUrl)).worldbooks[bookName].entries['0'].content, '老卡 18 条之一');

        // Test a very long worldbook name on mobile (with introSeen === true) -> disable button MUST still exist, layout wraps & fits
        const longBook = '在故事的开始心跳比我更先认出你这是一个超长世界书名字测试用于验证手机弹窗绝不溢出';
        await cdp.evalFn(async (lb) => {
            const rt = window.__ST_HOST_RUNTIME__;
            await rt.saveWorldInfo(lb, { entries: { 0: { uid: 0, content: 'long book old' } } });
            await rt.updateWorldInfoList();
            window.SillyTavern.getContext().characters.push({
                avatar: '长书卡.png',
                name: 'DK周之逸',
                shallow: false,
                date_added: new Date(2026, 11, 10, 21, 15, 0).getTime(),
                data: { name: 'DK周之逸', extensions: { world: lb } },
            });
            window.__WBO_SEND_CARD__('长书新卡.png', lb);
        }, longBook);
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-char-file-conflict]')));
        const longBookLayout = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-import-conflict-modal');
            const mRect = modal.getBoundingClientRect();
            const renameBtn = modal.querySelector('[data-char-file-choice="rename"]');
            const cancelBtn = modal.querySelector('[data-char-file-choice="cancel"]');
            const rRect = renameBtn.getBoundingClientRect();
            const cRect = cancelBtn.getBoundingClientRect();
            const cTopEl = document.elementFromPoint(Math.round(cRect.left + cRect.width / 2), Math.round(cRect.top + cRect.height / 2));
            const btns = [...modal.querySelectorAll('.wbo-import-conflict-actions .wbo-btn')];
            return {
                hasDisableAfterIntroSeen: Boolean(modal.querySelector('[data-char-file-choice="disable"]')),
                previewText: modal.querySelector('[data-wbo-import-preview]')?.textContent || '',
                centeredXDiff: Math.abs((mRect.left + mRect.right) / 2 - window.innerWidth / 2),
                modalLeft: mRect.left,
                modalRight: mRect.right,
                modalBottom: mRect.bottom,
                cancelBottom: cRect.bottom,
                cancelHit: Boolean(cTopEl && (cTopEl === cancelBtn || cancelBtn.contains(cTopEl))),
                viewportW: window.innerWidth,
                renameBtnHeight: rRect.height,
                allButtonsInside: btns.every((btn) => {
                    const bRect = btn.getBoundingClientRect();
                    return bRect.left >= mRect.left + 4
                        && bRect.right <= mRect.right - 4
                        && btn.scrollWidth <= btn.clientWidth + 2;
                }),
            };
        });
        assert.equal(longBookLayout.hasDisableAfterIntroSeen, true, 'disable button must stay available on subsequent popups');
        assert.match(longBookLayout.previewText, /DK周之逸/);
        assert.match(longBookLayout.previewText, /12-10 21:15 导入/);
        assert.ok(longBookLayout.centeredXDiff <= 4, `long-book modal centeredXDiff=${longBookLayout.centeredXDiff}`);
        assert.ok(longBookLayout.modalLeft >= 8 && longBookLayout.modalRight <= longBookLayout.viewportW - 8);
        assert.ok(longBookLayout.cancelBottom <= longBookLayout.modalBottom + 1, 'cancel button must fit inside mobile modal without scrolling');
        assert.equal(longBookLayout.cancelHit, true, 'cancel button must be unobstructed for pointer hits');
        assert.ok(longBookLayout.renameBtnHeight > 40, `expected long button to wrap cleanly onto multiple lines, got ${longBookLayout.renameBtnHeight}px`);
        assert.equal(longBookLayout.allButtonsInside, true, 'long-book primary button must wrap inside modal bounds');
        await cdp.evalFn(() => document.querySelector('[data-char-file-choice="cancel"]')?.click());
        await waitForCondition(cdp, () => !document.querySelector('[data-wbo-char-file-conflict]'));

        // Re-open original conflict card for auto-mode & disable checks
        await cdp.evalFn((b) => window.__WBO_SEND_CARD__('第一张导入卡.png', b), bookName);
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-char-file-conflict]')));

        // Verify checkbox/rename controls are unobstructed via elementFromPoint, then click via DOM
        // (mock-server lacks <meta viewport>, causing Edge mobile emulation to scale CDP pointer coords).
        const hitAction = await cdp.evalFn(() => {
            const cb = document.querySelector('[data-import-dont-ask-again]');
            const renameBtn = document.querySelector('[data-char-file-choice="rename"]');
            const hitCheck = (el) => {
                const r = el.getBoundingClientRect();
                const top = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
                return Boolean(top && (top === el || el.contains(top) || top.contains(el)));
            };
            const cbOk = hitCheck(cb);
            const btnOk = hitCheck(renameBtn);
            cb.click();
            renameBtn.click();
            return { cbOk, btnOk };
        });
        assert.deepEqual(hitAction, { cbOk: true, btnOk: true });
        await waitForCondition(cdp, () => !document.querySelector('[data-wbo-char-file-conflict]'));
        await waitForCondition(cdp, async () => {
            const st = await (await fetch('/__test/state')).json();
            return st.extension_settings?.worldbook_organizer?.protectWorldbookImportMode === 'auto'
                && st.extension_settings?.worldbook_organizer?.protectWorldbookImportIntroSeen === true
                && Boolean(st.worldbooks['共时测试书 (1)']);
        });

        // Next conflicting import runs straight through in auto mode with ZERO modal
        await cdp.evalFn((b) => window.__WBO_SEND_CARD__('第二张自动顺延卡.png', b), bookName);
        await waitForCondition(cdp, async () => {
            const st = await (await fetch('/__test/state')).json();
            return Boolean(st.worldbooks['共时测试书 (2)']);
        });
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-wbo-char-file-conflict]'))), false);

        // 3. Reset intro & mode to ask -> clicking one-click disable turns setting OFF and passes through
        await cdp.evalFn((b) => {
            const cfg = window.SillyTavern.getContext().extensionSettings.worldbook_organizer;
            cfg.protectWorldbookImportMode = 'ask';
            cfg.protectWorldbookImportIntroSeen = false;
            window.__WBO_SEND_CARD__('第三张关闭保护卡.png', b);
        }, bookName);
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-char-file-choice="disable"]')));
        const disableHit = await cdp.evalFn(() => {
            const btn = document.querySelector('[data-char-file-choice="disable"]');
            const r = btn.getBoundingClientRect();
            const top = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
            const ok = Boolean(top && (top === btn || btn.contains(top) || top.contains(btn)));
            btn.click();
            return ok;
        });
        assert.equal(disableHit, true);
        await waitForCondition(cdp, () => !document.querySelector('[data-wbo-char-file-conflict]'));
        await waitForCondition(cdp, async () => {
            const st = await (await fetch('/__test/state')).json();
            return st.extension_settings?.worldbook_organizer?.protectWorldbookImportOverwrite === false;
        });
        assert.equal(await cdp.evalFn(() => window.__WBO_E_IMPORTS__.at(-1)), '第三张关闭保护卡.png');

        // 4. Settings -> 角色与导入: re-enable protection, pick custom suffix, verify 5 tabs fit on mobile, live preview & persistence
        await openManager(cdp);
        await cdp.clickSelector('[data-action="open-settings-modal"]');
        await cdp.clickSelector('[data-settings-tab="imports"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-import-suffix-mode="custom"]')));
        await cdp.evalFn(() => {
            const toggle = document.querySelector('[data-setting="protectWorldbookImportOverwrite"]');
            if (toggle && !toggle.checked) toggle.click();
            document.querySelector('[data-import-suffix-mode="custom"]')?.click();
            const input = document.querySelector('[data-import-custom-suffix]');
            input.value = '-新版';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const suffixUi = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-settings-font-surface');
            const mRect = modal.getBoundingClientRect();
            const tabs = [...modal.querySelectorAll('[data-settings-tab]')];
            return {
                tabIds: tabs.map((el) => el.getAttribute('data-settings-tab')),
                tabsFit: tabs.every((el) => {
                    const b = el.getBoundingClientRect();
                    return b.width > 0 && b.left >= mRect.left && b.right <= mRect.right && el.scrollWidth <= el.clientWidth + 1;
                }),
                preview: document.querySelector('[data-import-suffix-preview]')?.textContent || '',
                customRowVisible: !document.querySelector('#wbo-import-custom-suffix-row')?.hidden,
                suffixInputFontSize: parseFloat(getComputedStyle(document.querySelector('[data-import-custom-suffix]')).fontSize),
            };
        });
        assert.deepEqual(suffixUi.tabIds, ['appearance', 'worldbook', 'organize', 'imports', 'advanced']);
        assert.equal(suffixUi.tabsFit, true, 'all 5 settings tabs must fit without clipping or overflow on mobile');
        assert.equal(suffixUi.customRowVisible, true);
        assert.equal(suffixUi.preview, '示例：世界书A → 世界书A-新版');
        assert.ok(suffixUi.suffixInputFontSize <= 13, `settings custom suffix input must stay compact (<=13px), got ${suffixUi.suffixInputFontSize}`);
        await waitForCondition(cdp, async () => {
            const st = await (await fetch('/__test/state')).json();
            return st.extension_settings?.worldbook_organizer?.protectWorldbookImportSuffixMode === 'custom'
                && st.extension_settings?.worldbook_organizer?.protectWorldbookImportCustomSuffix === '-新版';
        });
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
