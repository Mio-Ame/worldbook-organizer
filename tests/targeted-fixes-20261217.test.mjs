import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const clone = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
const flush = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(getValue, { timeout = 2500, interval = 5 } = {}) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const value = getValue();
        if (value) return value;
        await flush(interval);
    }
    assert.fail('Timed out waiting for fixture state');
}

const jsonResponse = (payload, { ok = true, status = 200 } = {}) => ({
    ok,
    status,
    json: async () => payload,
});

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

test('sticky head occlusion exposes a synchronous sync hook and clears it on disconnect', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = () => {};
    try {
        const { installListScrollAffordance } = await import('../src/native-filter.js');
        const popover = dom.doc.createElement('div');
        popover.className = 'wbo-mp-popover';
        popover.dataset.wboPalette = 'host';
        popover.style.setProperty('--wbo-shared-head-cover', '2px');
        const list = dom.doc.createElement('ul');
        list.id = 'wbo-mp-list';
        popover.appendChild(list);
        dom.doc.body.appendChild(popover);

        const handle = installListScrollAffordance(list);
        assert.equal(typeof list._wboSyncStickyHeadOcclusionNow, 'function');
        assert.equal(list._wboStickyHeadOcclusion?.scrollTop, 0);

        list.scrollTop = 137;
        list._wboSyncStickyHeadOcclusionNow();
        assert.equal(list._wboStickyHeadOcclusion?.strategy, 'solid-heading');
        assert.equal(list._wboStickyHeadOcclusion?.scrollTop, 137);

        handle.disconnect();
        assert.equal(list._wboSyncStickyHeadOcclusionNow, null);
        assert.equal(list._wboStickyHeadOcclusion, null);
        assert.equal(list.dataset.wboScrollHint, undefined);
    } finally {
        if (prevCancelRaf === undefined) delete globalThis.cancelAnimationFrame;
        else globalThis.cancelAnimationFrame = prevCancelRaf;
        dom.restore();
    }
});

test('mobile picker synchronizes sticky occlusion immediately after both scroll restores', () => {
    const src = readFileSync(new URL('../src/native-filter/mobile-editor-picker.js', import.meta.url), 'utf8');
    assert.match(src, /listEl\.scrollTop = applied;\s*listEl\._wboSyncStickyHeadOcclusionNow\?\.\(\);/);
    assert.match(src, /listEl\.scrollTop = prevTop;\s*listEl\._wboSyncStickyHeadOcclusionNow\?\.\(\);/);
});

test('diff view undo button follows inline edits without waiting for a re-render', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const host = dom.doc.createElement('div');
    dom.doc.body.appendChild(host);
    let view;
    try {
        const { mountEntryCompareDiffView } = await import('../src/panel-stitch-diff.js');
        view = mountEntryCompareDiffView(host, {
            pairs: [{
                left: { uid: 'l', title: 'T', content: 'old', depth: 4, order: 100 },
                right: { uid: 'r', title: 'T', content: 'new', depth: 4, order: 100 },
            }],
        });
        const undoButton = () => host.querySelector('[data-diff-undo]');
        assert.ok(undoButton());
        assert.equal(undoButton().disabled, true);
        assert.equal(undoButton().classList.contains('is-accent'), false);

        const textarea = host.querySelector('[data-diff-field="left:content"]');
        assert.ok(textarea);
        textarea.value = 'old edited';
        textarea.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        assert.equal(undoButton().disabled, false);
        assert.equal(undoButton().classList.contains('is-accent'), false);

        undoButton().click();
        assert.equal(undoButton().disabled, true);
        assert.equal(undoButton().classList.contains('is-accent'), false);
    } finally {
        view?.destroy();
        dom.restore();
    }
});

function sampleDedupBook() {
    return {
        entries: {
            0: { uid: 0, comment: 'Rule', content: 'Same body', key: ['fire'], disable: false, depth: 4, order: 10 },
        },
    };
}

async function scanDedupFixture(fixture) {
    const modal = fixture.handle.modal;
    const waitForScanEnd = async () => {
        const deadline = Date.now() + 2500;
        while (modal.querySelector('[data-dedup-progress-text]') && Date.now() < deadline) await flush(5);
    };
    await waitForScanEnd();
    const skipBound = modal.querySelector('[data-dedup-skip-bound]');
    if (skipBound?.checked) {
        skipBound.checked = false;
        skipBound.dispatchEvent(new Event('change', { bubbles: true }));
        await waitForScanEnd();
    }
    const scanButton = modal.querySelector('[data-dedup-start]');
    if (!scanButton?.textContent.includes('停止扫描')) scanButton?.click();
    await waitFor(() => modal.querySelector('[data-dedup-auto-select]'));
}

async function openDedupFixture(dom, books, settings = {}, characters = [], overrides = {}) {
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const context = {
            getWorldInfoNames: () => [...books.keys()],
            characters,
            characterId: -1,
            extensionSettings: { worldbook_organizer: {} },
            ...(overrides.context || {}),
        };
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.fetch = overrides.fetch || (async (url, init = {}) => {
        const { name } = init.body ? JSON.parse(init.body) : {};
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: books.has(name), status: books.has(name) ? 200 : 404, json: async () => clone(books.get(name) || { entries: {} }) };
        }
        return jsonResponse({ ok: true });
    });
    const { normalizeSettings } = await import('./core-prelude.mjs');
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const prevCallbacks = bindPanelCallbacks._callbacks;
    bindPanelCallbacks({
        getState: () => ({ settings: normalizeSettings(settings), worldNames: [...books.keys()] }),
        onMutation: overrides.onMutation || (() => {}),
        onRescan: async () => {},
    });
    const { openWorldbookDedupModal } = await import('../src/panel-dedup.js');
    const handle = openWorldbookDedupModal({ stack: true });
    return {
        handle,
        close() {
            handle.close();
            bindPanelCallbacks(prevCallbacks);
            globalThis.SillyTavern = prevST;
            globalThis.fetch = prevFetch;
        },
    };
}

test('dedup auto-select button text and aria-pressed stay in sync after each toggle', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const books = new Map([['Original', sampleDedupBook()], ['Original (1)', sampleDedupBook()]]);
    const fixture = await openDedupFixture(dom, books);
    try {
        await scanDedupFixture(fixture);
        const auto = await waitFor(() => fixture.handle.modal.querySelector('[data-dedup-auto-select]'));
        assert.equal(auto.getAttribute('aria-pressed'), 'false');
        assert.equal(auto.textContent.trim(), '勾选建议删除项');

        auto.click();
        assert.equal(auto.getAttribute('aria-pressed'), 'true');
        assert.equal(auto.textContent.trim(), '取消全选');
        assert.equal(auto.classList.contains('is-active'), true);
        const duplicateCheck = [...fixture.handle.modal.querySelectorAll('[data-dedup-del-check]')]
            .find((cb) => cb.value === 'Original (1)');
        assert.equal(duplicateCheck.checked, true);

        auto.click();
        assert.equal(auto.getAttribute('aria-pressed'), 'false');
        assert.equal(auto.textContent.trim(), '勾选建议删除项');
        assert.equal(auto.classList.contains('is-active'), false);
        assert.equal(duplicateCheck.checked, false);
    } finally {
        fixture.close();
        dom.restore();
    }
});

test('dedup delete confirmation defaults to books only and keeps card cleanup mutually exclusive with rebind', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const books = new Map([['Original', sampleDedupBook()], ['Original (1)', sampleDedupBook()]]);
    const characters = [{
        avatar: 'primary.png',
        name: '绑定角色',
        date_added: '2025-11-10T14:32:00Z',
        data: { name: '绑定角色', extensions: { world: 'Original' } },
    }];
    const fixture = await openDedupFixture(dom, books, {}, characters);
    try {
        await scanDedupFixture(fixture);
        const deleteCheck = [...fixture.handle.modal.querySelectorAll('[data-dedup-del-check]')]
            .find((checkbox) => checkbox.value === 'Original');
        deleteCheck.checked = true;
        deleteCheck.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        fixture.handle.modal.querySelector('[data-dedup-exec-del]').click();

        const booksOnly = await waitFor(() => dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="books"]'));
        assert.equal(booksOnly.checked, true);
        const rebindPlan = dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="rebind"]');
        assert.ok(rebindPlan);
        assert.equal(dom.doc.querySelector('[data-dedup-rebind-target="primary.png"]'), null, 'inactive rebind branch does not mount');
        assert.equal(dom.doc.querySelector('#wbo-dedup-delete-card-chats'), null, 'inactive card branch does not mount');
        assert.equal(dom.doc.querySelectorAll('[data-dedup-card-cleanup]').length, 0);
        const cleanupPlan = dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="cards"]');
        booksOnly.checked = false;
        cleanupPlan.checked = true;
        cleanupPlan.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        assert.equal(dom.doc.querySelector('[data-dedup-card-cleanup-options]').hidden, false);
        assert.equal(dom.doc.querySelector('#wbo-dedup-delete-card-chats').checked, false);
        assert.deepEqual([...dom.doc.querySelectorAll('[data-dedup-card-cleanup]')].map(input => input.value), ['primary.png']);
        assert.equal(dom.doc.querySelector('[data-dedup-card-cleanup-warning]').hidden, false);
        assert.equal(dom.doc.querySelector('[data-dedup-rebind-options]'), null);
        cleanupPlan.checked = false;
        rebindPlan.checked = true;
        rebindPlan.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        assert.equal(dom.doc.querySelector('[data-dedup-card-cleanup-options]'), null);
        assert.equal(dom.doc.querySelector('[data-dedup-rebind-options]').hidden, false);
        const rebindSelect = dom.doc.querySelector('[data-dedup-rebind-target="primary.png"]');
        assert.ok(rebindSelect);
        assert.equal(rebindSelect.value, 'Original (1)');
        dom.doc.querySelector('[data-dedup-cancel-delete]').click();
    } finally {
        fixture.close();
        dom.restore();
    }
});

test('dedup freezes rebind plan and target before its first asynchronous read', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const books = new Map([
        ['Original', sampleDedupBook()],
        ['Original (1)', sampleDedupBook()],
        ['Original (2)', sampleDedupBook()],
    ]);
    const characters = [{
        avatar: 'primary.png', name: '绑定角色',
        data: { name: '绑定角色', extensions: { world: 'Original' } },
    }];
    const primaries = new Map([['primary.png', 'Original']]);
    let holdNextCharacterRead = false;
    let releaseCharacterRead = null;
    const mergeTargets = [];
    const deleteCalls = [];
    const fixture = await openDedupFixture(dom, books, {}, characters, {
        context: {
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            updateWorldInfoList: async () => {},
            getCharacters: async () => {},
            saveSettingsDebounced: () => {},
            extensionSettings: { worldbook_organizer: { cachedCharBindings: {
                'primary.png': { name: '绑定角色', primary: 'Original', embedded: null, scanned: true },
            } } },
        },
        fetch: async (url, init = {}) => {
            const body = init.body ? JSON.parse(init.body) : {};
            if (url === '/api/worldinfo/get') {
                return jsonResponse(clone(books.get(body.name) || { entries: {} }), {
                    ok: books.has(body.name), status: books.has(body.name) ? 200 : 404,
                });
            }
            if (url === '/api/worldinfo/list') return jsonResponse([...books.keys()].map((file_id) => ({ file_id })));
            if (url === '/api/characters/get') {
                if (holdNextCharacterRead) {
                    holdNextCharacterRead = false;
                    await new Promise((resolve) => { releaseCharacterRead = resolve; });
                }
                const avatar = body.avatar_url;
                return jsonResponse({ avatar, name: '绑定角色', data: { extensions: { world: primaries.get(avatar) || '' } } });
            }
            if (url === '/api/characters/merge-attributes') {
                const avatar = body.avatar;
                const target = body.data.extensions.world;
                mergeTargets.push(target);
                primaries.set(avatar, target);
                const character = characters.find((item) => item.avatar === avatar);
                character.data.extensions.world = target;
                return jsonResponse({});
            }
            if (url === '/api/worldinfo/delete') {
                deleteCalls.push(body.name);
                books.delete(body.name);
                return jsonResponse({});
            }
            return jsonResponse({});
        },
    });

    try {
        await scanDedupFixture(fixture);
        const source = [...fixture.handle.modal.querySelectorAll('[data-dedup-del-check]')]
            .find((input) => input.value === 'Original');
        source.checked = true;
        source.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        fixture.handle.modal.querySelector('[data-dedup-exec-del]').click();
        const confirm = await waitFor(() => dom.doc.querySelector('[data-dedup-confirm-delete]'));
        const rebindPlan = dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="rebind"]');
        assert.equal(dom.doc.querySelector('[data-dedup-rebind-target="primary.png"]'), null);
        dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="books"]').checked = false;
        rebindPlan.checked = true;
        rebindPlan.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        const target = dom.doc.querySelector('[data-dedup-rebind-target="primary.png"]');
        assert.deepEqual([...target.options].map((option) => option.value), ['Original (1)', 'Original (2)']);
        target.value = 'Original (1)';

        holdNextCharacterRead = true;
        confirm.click();
        await waitFor(() => typeof releaseCharacterRead === 'function');
        assert.equal(rebindPlan.disabled, true, 'the plan controls lock as soon as confirmation is accepted');
        assert.equal(target.disabled, true, 'the reviewed target control locks before the first await');
        target.value = 'Original (2)';
        dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="cards"]').checked = true;
        releaseCharacterRead();
        await waitFor(() => deleteCalls.length > 0);

        assert.deepEqual(mergeTargets, ['Original (1)'], 'later control mutations cannot replace the reviewed rebind target');
        assert.deepEqual(deleteCalls, ['Original']);
        assert.equal(primaries.get('primary.png'), 'Original (1)');
    } finally {
        fixture.close();
        dom.restore();
    }
});

test('dedup freezes the chat deletion switch when confirmation starts', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const books = new Map([['Original', sampleDedupBook()], ['Original (1)', sampleDedupBook()]]);
    const characters = [{
        avatar: 'primary.png', name: '绑定角色',
        data: { name: '绑定角色', extensions: { world: 'Original' } },
    }];
    const primaries = new Map([['primary.png', 'Original']]);
    let holdNextCharacterRead = false;
    let releaseCharacterRead = null;
    const cardDeletes = [];
    const fixture = await openDedupFixture(dom, books, {}, characters, {
        context: {
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            getCharacters: async () => {},
            saveSettingsDebounced: () => {},
            extensionSettings: { worldbook_organizer: { cachedCharBindings: {
                'primary.png': { name: '绑定角色', primary: 'Original', embedded: null, scanned: true },
            } } },
        },
        fetch: async (url, init = {}) => {
            const body = init.body ? JSON.parse(init.body) : {};
            if (url === '/api/worldinfo/get') {
                return jsonResponse(clone(books.get(body.name) || { entries: {} }), {
                    ok: books.has(body.name), status: books.has(body.name) ? 200 : 404,
                });
            }
            if (url === '/api/worldinfo/list') return jsonResponse([...books.keys()].map((file_id) => ({ file_id })));
            if (url === '/api/characters/get') {
                if (holdNextCharacterRead) {
                    holdNextCharacterRead = false;
                    await new Promise((resolve) => { releaseCharacterRead = resolve; });
                }
                const avatar = body.avatar_url;
                return jsonResponse({ avatar, name: '绑定角色', data: { extensions: { world: primaries.get(avatar) || '' } } });
            }
            if (url === '/api/worldinfo/delete') {
                books.delete(body.name);
                return jsonResponse({});
            }
            if (url === '/api/characters/delete') {
                cardDeletes.push(body);
                return jsonResponse({});
            }
            return jsonResponse({});
        },
    });

    try {
        await scanDedupFixture(fixture);
        const source = [...fixture.handle.modal.querySelectorAll('[data-dedup-del-check]')]
            .find((input) => input.value === 'Original');
        source.checked = true;
        source.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        fixture.handle.modal.querySelector('[data-dedup-exec-del]').click();
        const confirm = await waitFor(() => dom.doc.querySelector('[data-dedup-confirm-delete]'));
        const cardsPlan = dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="cards"]');
        dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="books"]').checked = false;
        cardsPlan.checked = true;
        cardsPlan.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        const chatSwitch = dom.doc.querySelector('#wbo-dedup-delete-card-chats');
        assert.equal(chatSwitch.checked, false);
        assert.equal(dom.doc.querySelector('[data-dedup-card-cleanup]').checked, true);

        holdNextCharacterRead = true;
        confirm.click();
        await waitFor(() => typeof releaseCharacterRead === 'function');
        assert.equal(chatSwitch.disabled, true, 'the chat switch locks before the first asynchronous host read');
        chatSwitch.checked = true;
        dom.doc.querySelector('[data-dedup-card-cleanup]').checked = false;
        dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="rebind"]').checked = true;
        releaseCharacterRead();
        await waitFor(() => cardDeletes.length > 0);

        assert.deepEqual(cardDeletes, [{ avatar_url: 'primary.png', delete_chats: false }], 'both card selection and chat choice are frozen at confirmation');
    } finally {
        fixture.close();
        dom.restore();
    }
});

test('dedup rebind deletion rechecks every migrated card target before deleting the source', async () => {
    const scenarios = [
        { label: 'third book', mutateFirst: () => 'Third' },
        { label: 'cleared binding', mutateFirst: () => '' },
        { label: 'missing card', removeFirst: true },
        { label: 'late source binding', addLateSourceBinding: true },
        { label: 'unchanged targets', normal: true },
    ];

    for (const scenario of scenarios) {
        const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
        const books = new Map([
            ['Original', sampleDedupBook()],
            ['Original (1)', sampleDedupBook()],
            ['Third', { entries: { 0: { uid: 0, comment: 'Different', content: 'Other branch body' } } }],
        ]);
        const characters = [
            { avatar: 'first.png', name: 'First', date_added: '2025-11-10T14:32:00Z', data: { name: 'First', extensions: { world: 'Original' } } },
            { avatar: 'second.png', name: 'Second', date_added: '2025-11-10T14:32:00Z', data: { name: 'Second', extensions: { world: 'Original' } } },
        ];
        const primaries = new Map([['first.png', 'Original'], ['second.png', 'Original']]);
        const pluginSettings = { cachedCharBindings: {
            'first.png': { name: 'First', primary: 'Original', embedded: null, scanned: true },
            'second.png': { name: 'Second', primary: 'Original', embedded: null, scanned: true },
        } };
        const deleteCalls = [];
        const toasts = [];
        let mergeCount = 0;
        const previousToastr = globalThis.toastr;
        globalThis.toastr = {
            warning: (message) => toasts.push(['warning', String(message)]),
            success: (message) => toasts.push(['success', String(message)]),
            error: (message) => toasts.push(['error', String(message)]),
            info: (message) => toasts.push(['info', String(message)]),
        };
        const fixture = await openDedupFixture(dom, books, {}, characters, {
            context: {
                getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
                updateWorldInfoList: async () => {},
                getCharacters: async () => {},
                saveSettingsDebounced: () => {},
                extensionSettings: { worldbook_organizer: pluginSettings },
            },
            fetch: async (url, init = {}) => {
                const body = init.body ? JSON.parse(init.body) : {};
                if (url === '/api/worldinfo/get') {
                    return jsonResponse(clone(books.get(body.name) || { entries: {} }), {
                        ok: books.has(body.name), status: books.has(body.name) ? 200 : 404,
                    });
                }
                if (url === '/api/worldinfo/list') return jsonResponse([...books.keys()].map((file_id) => ({ file_id })));
                if (url === '/api/characters/get') {
                    const avatar = body.avatar_url;
                    return jsonResponse({ avatar, name: avatar, data: { extensions: { world: primaries.get(avatar) || '' } } });
                }
                if (url === '/api/characters/merge-attributes') {
                    mergeCount += 1;
                    const avatar = body.avatar;
                    primaries.set(avatar, body.data.extensions.world);
                    if (avatar === 'second.png' && !scenario.normal) {
                        if (scenario.removeFirst) {
                            characters.splice(characters.findIndex((card) => card.avatar === 'first.png'), 1);
                        } else if (scenario.mutateFirst) {
                            primaries.set('first.png', scenario.mutateFirst());
                        }
                    }
                    if (avatar === 'second.png' && scenario.addLateSourceBinding) {
                        primaries.set('late.png', 'Original');
                        pluginSettings.cachedCharBindings['late.png'] = {
                            name: 'Late', primary: 'Original', embedded: null, scanned: true,
                        };
                        characters.push({
                            avatar: 'late.png', name: 'Late', data: { name: 'Late', extensions: { world: 'Original' } },
                        });
                    }
                    return jsonResponse({});
                }
                if (url === '/api/worldinfo/delete') {
                    deleteCalls.push(body.name);
                    books.delete(body.name);
                    return jsonResponse({});
                }
                return jsonResponse({});
            },
        });

        try {
            await scanDedupFixture(fixture);
            const sourceCheck = [...fixture.handle.modal.querySelectorAll('[data-dedup-del-check]')]
                .find((checkbox) => checkbox.value === 'Original');
            sourceCheck.checked = true;
            sourceCheck.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
            fixture.handle.modal.querySelector('[data-dedup-exec-del]').click();

            const confirm = await waitFor(() => dom.doc.querySelector('[data-dedup-confirm-delete]'));
            const plan = dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="rebind"]');
            assert.ok(plan, `${scenario.label}: rebind choice is available`);
            dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="books"]').checked = false;
            plan.checked = true;
            plan.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
            assert.equal(dom.doc.querySelector('[data-dedup-rebind-target="first.png"]').value, 'Original (1)');
            assert.equal(dom.doc.querySelector('[data-dedup-rebind-target="second.png"]').value, 'Original (1)');
            toasts.length = 0;
            confirm.click();
            await waitFor(() => !dom.doc.querySelector('[data-dedup-confirm-delete]'));
            await waitFor(() => toasts.length > 0);

            const expectedMergeCalls = scenario.normal ? 2 : (scenario.addLateSourceBinding ? 4 : 3);
            assert.equal(mergeCount, expectedMergeCalls, `${scenario.label}: both reviewed cards migrate, then only untouched cards roll back`);
            if (scenario.normal) {
                assert.deepEqual(deleteCalls, ['Original']);
                assert.equal(books.has('Original'), false);
                assert.ok(toasts.some(([kind, message]) => kind === 'success' && message.includes('删除 1 本世界书')));
            } else if (scenario.addLateSourceBinding) {
                assert.deepEqual(deleteCalls, [], `${scenario.label}: the changed target blocks source deletion`);
                assert.equal(books.has('Original'), true);
                assert.ok(toasts.some(([kind, message]) => kind === 'warning'
                    && message.includes('删除 0 本世界书')
                    && message.includes('已自动回滚 2 张角色卡')));
            } else if (scenario.removeFirst) {
                assert.deepEqual(deleteCalls, [], `${scenario.label}: the changed target blocks source deletion`);
                assert.equal(books.has('Original'), true);
                assert.ok(toasts.some(([kind, message]) => kind === 'warning'
                    && message.includes('删除 0 本世界书')
                    && message.includes('改绑状态未确认 2 张')
                    && message.includes('回滚失败 2 张')));
            } else {
                assert.deepEqual(deleteCalls, [], `${scenario.label}: the changed target blocks source deletion`);
                assert.equal(books.has('Original'), true);
                assert.ok(toasts.some(([kind, message]) => kind === 'warning'
                    && message.includes('删除 0 本世界书')
                    && message.includes('改绑状态未确认 1 张')
                    && message.includes('已自动回滚 1 张角色卡')));
            }
        } finally {
            fixture.close();
            if (previousToastr === undefined) delete globalThis.toastr;
            else globalThis.toastr = previousToastr;
            dom.restore();
        }
    }
});

test('dedup blocks a replaced exact target after a prior source already committed', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const bookA = { entries: { 0: { uid: 0, comment: 'Alpha', content: 'Alpha branch' } } };
    const bookB = { entries: { 0: { uid: 0, comment: 'Beta', content: 'Beta branch' } } };
    const books = new Map([
        ['Original', clone(bookA)],
        ['Keep A', clone(bookA)],
        ['Source B', clone(bookB)],
        ['Original (1)', clone(bookB)],
    ]);
    const characters = [
        { avatar: 'first.png', name: 'First', data: { name: 'First', extensions: { world: 'Original' } } },
        { avatar: 'second.png', name: 'Second', data: { name: 'Second', extensions: { world: 'Source B' } } },
    ];
    const primaries = new Map([['first.png', 'Original'], ['second.png', 'Source B']]);
    const pluginSettings = { cachedCharBindings: {
        'first.png': { name: 'First', primary: 'Original', embedded: null, scanned: true },
        'second.png': { name: 'Second', primary: 'Source B', embedded: null, scanned: true },
    } };
    const deleteCalls = [];
    const toasts = [];
    const previousToastr = globalThis.toastr;
    globalThis.toastr = {
        warning: (message) => toasts.push(['warning', String(message)]),
        success: (message) => toasts.push(['success', String(message)]),
        error: (message) => toasts.push(['error', String(message)]),
        info: (message) => toasts.push(['info', String(message)]),
    };
    const fixture = await openDedupFixture(dom, books, {}, characters, {
        context: {
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            updateWorldInfoList: async () => {},
            getCharacters: async () => {},
            saveSettingsDebounced: () => {},
            extensionSettings: { worldbook_organizer: pluginSettings },
        },
        fetch: async (url, init = {}) => {
            const body = init.body ? JSON.parse(init.body) : {};
            if (url === '/api/worldinfo/get') {
                return jsonResponse(clone(books.get(body.name) || { entries: {} }), {
                    ok: books.has(body.name), status: books.has(body.name) ? 200 : 404,
                });
            }
            if (url === '/api/worldinfo/list') return jsonResponse([...books.keys()].map((file_id) => ({ file_id })));
            if (url === '/api/characters/get') {
                const avatar = body.avatar_url;
                return jsonResponse({ avatar, name: avatar, data: { extensions: { world: primaries.get(avatar) || '' } } });
            }
            if (url === '/api/characters/merge-attributes') {
                const avatar = body.avatar;
                const targetName = body.data.extensions.world;
                primaries.set(avatar, targetName);
                const character = characters.find((item) => item.avatar === avatar);
                if (character) character.data.extensions.world = targetName;
                pluginSettings.cachedCharBindings[avatar].primary = targetName;
                if (avatar === 'second.png') {
                    books.delete('Original (1)');
                    books.set('ORIGINAL (1)', clone(bookB));
                }
                return jsonResponse({});
            }
            if (url === '/api/worldinfo/delete') {
                deleteCalls.push(body.name);
                books.delete(body.name);
                return jsonResponse({});
            }
            return jsonResponse({});
        },
    });

    try {
        await scanDedupFixture(fixture);
        for (const name of ['Original', 'Source B']) {
            const checkbox = [...fixture.handle.modal.querySelectorAll('[data-dedup-del-check]')]
                .find((item) => item.value === name);
            assert.ok(checkbox, `${name}: source appears in the scan results`);
            checkbox.checked = true;
            checkbox.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        }
        fixture.handle.modal.querySelector('[data-dedup-exec-del]').click();
        const confirm = await waitFor(() => dom.doc.querySelector('[data-dedup-confirm-delete]'));
        const plan = dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="rebind"]');
        assert.ok(plan);
        dom.doc.querySelector('input[name="wbo-dedup-delete-plan"][value="books"]').checked = false;
        plan.checked = true;
        plan.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        assert.equal(dom.doc.querySelector('[data-dedup-rebind-target="first.png"]').value, 'Keep A');
        assert.equal(dom.doc.querySelector('[data-dedup-rebind-target="second.png"]').value, 'Original (1)');
        confirm.click();
        await waitFor(() => !dom.doc.querySelector('[data-dedup-confirm-delete]'));
        await waitFor(() => toasts.length > 0);

        assert.deepEqual(deleteCalls, ['Original'], 'the changed second source is blocked after the first is deleted');
        assert.equal(books.has('Original'), false);
        assert.equal(books.has('Source B'), true);
        assert.equal(books.has('Original (1)'), false);
        assert.equal(books.has('ORIGINAL (1)'), true, 'the differently cased replacement is not treated as the selected target');
        assert.ok(toasts.some(([kind, message]) => kind === 'warning'
            && message.includes('改绑成功 1 张角色卡')
            && message.includes('改绑状态未确认 1 张')),
        'the first source remains successful while only the second source migration is partial');
    } finally {
        fixture.close();
        if (previousToastr === undefined) delete globalThis.toastr;
        else globalThis.toastr = previousToastr;
        dom.restore();
    }
});

test('dedup threshold click before scanning never enters scoreScan', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevTauri = globalThis.__TAURITAVERN__;
    const rejections = [];
    const onRejection = (error) => { rejections.push(error); };
    const fixture = await openDedupFixture(dom, new Map([['A', sampleDedupBook()], ['B', sampleDedupBook()]]));
    globalThis.__TAURITAVERN__ = true;
    process.on('unhandledRejection', onRejection);
    try {
        fixture.handle.modal.querySelector('[data-dedup-threshold-val="0.75"]').click();
        assert.equal(fixture.handle.modal.querySelector('[data-dedup-progress-text]'), null);
        await flush(40);
        assert.equal(fixture.handle.modal.querySelector('[data-dedup-progress-text]'), null);
        assert.equal(rejections.length, 0);
    } finally {
        process.off('unhandledRejection', onRejection);
        if (prevTauri === undefined) delete globalThis.__TAURITAVERN__;
        else globalThis.__TAURITAVERN__ = prevTauri;
        fixture.close();
        dom.restore();
    }
});

test('dedup desktop threshold cache miss recomputes instead of leaving stale results', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevTauri = globalThis.__TAURITAVERN__;
    const bookA = { entries: {
        0: { uid: 0, comment: 'A0', content: 'common A', key: ['a'], disable: false, depth: 4, order: 1 },
        1: { uid: 1, comment: 'A1', content: 'common B', key: ['b'], disable: false, depth: 4, order: 2 },
        2: { uid: 2, comment: 'A2', content: 'only A', key: ['c'], disable: false, depth: 4, order: 3 },
    } };
    const bookB = { entries: {
        0: { uid: 0, comment: 'B0', content: 'common A', key: ['a'], disable: false, depth: 4, order: 1 },
        1: { uid: 1, comment: 'B1', content: 'common B', key: ['b'], disable: false, depth: 4, order: 2 },
        2: { uid: 2, comment: 'B2', content: 'only B', key: ['c'], disable: false, depth: 4, order: 3 },
    } };
    const fixture = await openDedupFixture(dom, new Map([['A', bookA], ['B', bookB]]));
    globalThis.__TAURITAVERN__ = true;
    try {
        if (!fixture.handle.modal.querySelector('[data-dedup-progress-text]')) {
            fixture.handle.modal.querySelector('[data-dedup-start]').click();
        }
        await waitFor(() => fixture.handle.modal.querySelector('[data-dedup-cat="similar"]')?.textContent.includes('(0)')
            && !fixture.handle.modal.querySelector('[data-dedup-progress-text]'));

        delete globalThis.__TAURITAVERN__;
        fixture.handle.modal.querySelector('[data-dedup-threshold-val="0.5"]').click();
        await waitFor(() => fixture.handle.modal.querySelector('[data-dedup-cat="similar"]')?.textContent.includes('(1)'));
        assert.equal(fixture.handle.modal.querySelector('[data-dedup-threshold-val="0.5"]').getAttribute('aria-pressed'), 'true');
    } finally {
        if (prevTauri === undefined) delete globalThis.__TAURITAVERN__;
        else globalThis.__TAURITAVERN__ = prevTauri;
        fixture.close();
        dom.restore();
    }
});

test('replacement host reads object-map embedded backups and survives missing structuredClone', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevStructuredClone = globalThis.structuredClone;
    const avatar = 'old.png';
    const oldCard = {
        avatar,
        name: 'Hero',
        data: {
            name: 'Hero',
            extensions: { world: 'MissingBook' },
            character_book: { name: 'Old Backup', entries: { 0: { uid: 0, comment: 'old', content: 'Old body' } } },
        },
    };
    const ctx = {
        characterId: 0,
        characters: [oldCard],
        extensionSettings: { worldbook_organizer: {} },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        convertCharacterBook: (book) => book,
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async (url, init = {}) => {
        const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
        if (String(url).includes('/api/characters/get')) return jsonResponse(clone(oldCard));
        if (String(url).includes('/api/worldinfo/list')) return jsonResponse([]);
        if (String(url).includes('/api/worldinfo/get')) return jsonResponse(null, { ok: false, status: 404 });
        return jsonResponse({});
    };
    globalThis.structuredClone = undefined;
    try {
        const { readReplacementWorldbook } = await import('../src/character-replace-host.js');
        const incoming = {
            card: {
                data: {
                    name: 'Hero',
                    character_book: { name: 'Incoming', entries: [{ uid: 0, comment: 'new', content: 'New body' }] },
                },
            },
        };
        const result = await readReplacementWorldbook(avatar, incoming);
        assert.equal(result.oldBookFromBinding, false);
        assert.equal(result.oldBook.entries[0].content, 'Old body');
        assert.equal(result.newBook.entries[0].content, 'New body');
    } finally {
        globalThis.structuredClone = prevStructuredClone;
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('commitReplacementOldBook refreshes names inside the write lock and avoids a disk-only conflict', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevStructuredClone = globalThis.structuredClone;
    const avatar = 'hero.png';
    const existingName = 'Hero世界书 · 替换合并';
    const diskBooks = new Map([[existingName, { entries: { 0: { uid: 0, comment: 'existing', content: 'keep me' } } }]]);
    const memoryNames = [];
    const card = { avatar, name: 'Hero', data: { name: 'Hero', extensions: { world: '' } } };
    const ctx = {
        characterId: 0,
        characters: [card],
        extensionSettings: { worldbook_organizer: {} },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        getWorldInfoNames: () => [...memoryNames],
        convertCharacterBook: (book) => book,
        saveWorldInfo: async (name, payload) => {
            ctx.saved.push({ name, payload });
            diskBooks.set(name, payload);
            if (!memoryNames.includes(name)) memoryNames.push(name);
        },
        updateWorldInfoList: async () => {},
        saved: [],
    };
    const calls = [];
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
        calls.push([u, body.name || body.avatar_url || '']);
        if (u.includes('/api/characters/get')) return jsonResponse(clone(card));
        if (u.includes('/api/worldinfo/list')) return jsonResponse([...diskBooks.keys()].map((file_id) => ({ file_id })));
        if (u.includes('/api/worldinfo/get')) {
            return diskBooks.has(body.name)
                ? jsonResponse(clone(diskBooks.get(body.name)))
                : jsonResponse(null, { ok: false, status: 404 });
        }
        if (u.includes('/api/characters/merge-attributes')) return jsonResponse({ ok: true });
        return jsonResponse({ ok: true });
    };
    globalThis.structuredClone = undefined;
    try {
        const { commitReplacementOldBook } = await import('../src/character-replace-host.js');
        const draft = { entries: { 0: { uid: 0, comment: 'draft', content: 'new merged body' } } };
        const result = await commitReplacementOldBook({
            avatar,
            oldCard: clone(card),
            boundName: '',
            oldBookFromBinding: false,
            oldBook: { entries: {} },
            oldBookOrigin: '旧卡没有世界书',
        }, draft);
        assert.equal(result.name, 'Hero世界书 · 替换合并 (2)');
        assert.equal(ctx.saved.length, 1);
        assert.equal(ctx.saved[0].name, result.name);
        assert.notEqual(ctx.saved[0].payload, draft);
        assert.equal(diskBooks.get(existingName).entries[0].content, 'keep me');
        const listIndex = calls.findIndex(([url]) => url.includes('/api/worldinfo/list'));
        const finalGetIndex = calls.findIndex(([url, name]) => url.includes('/api/worldinfo/get') && name === result.name);
        assert.ok(listIndex >= 0 && finalGetIndex > listIndex, 'fresh disk names are fetched before validating the reserved name inside the lock');
    } finally {
        globalThis.structuredClone = prevStructuredClone;
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('replacement import reports upstream HTML failures with status and a text snippet', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevStructuredClone = globalThis.structuredClone;
    const avatar = 'hero.png';
    const diskBooks = new Map();
    const memoryNames = [];
    const card = { avatar, name: 'Hero', data: { name: 'Hero', extensions: { world: '' } } };
    const ctx = {
        characterId: 0,
        characters: [card],
        extensionSettings: { worldbook_organizer: {} },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        getWorldInfoNames: () => [...memoryNames],
        getCharacters: async () => [card],
        convertCharacterBook: (book) => book,
        saveWorldInfo: async (name, payload) => {
            diskBooks.set(name, payload);
            if (!memoryNames.includes(name)) memoryNames.push(name);
        },
        updateWorldInfoList: async () => {},
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
        if (u.includes('/api/characters/get')) return jsonResponse(clone(card));
        if (u.includes('/api/worldinfo/list')) return jsonResponse([...diskBooks.keys()].map((file_id) => ({ file_id })));
        if (u.includes('/api/worldinfo/get')) {
            return diskBooks.has(body.name)
                ? jsonResponse(clone(diskBooks.get(body.name)))
                : jsonResponse(null, { ok: false, status: 404 });
        }
        if (u.includes('/api/characters/import')) {
            return {
                ok: false,
                status: 502,
                text: async () => '<html><body><h1>502 Bad Gateway</h1></body></html>',
                json: async () => { throw new SyntaxError("Unexpected token '<'"); },
            };
        }
        return jsonResponse({ ok: true });
    };
    globalThis.structuredClone = undefined;
    try {
        const { commitReplacementCard } = await import('../src/character-replace-host.js');
        const incoming = {
            format: 'json',
            file: new File(['{}'], 'incoming.json', { type: 'application/json' }),
            card: {
                spec: 'chara_card_v2',
                data: { name: 'Hero', extensions: {}, character_book: { entries: [] } },
            },
        };
        await assert.rejects(
            commitReplacementCard({
                avatar,
                oldCard: clone(card),
                boundName: '',
                oldBookFromBinding: false,
                oldBook: { entries: {} },
                oldBookOrigin: '旧卡没有世界书',
                bookName: 'Hero世界书',
            }, incoming, { entries: { 0: { uid: 0, comment: 'new', content: 'body' } } }),
            (error) => /HTTP 502/.test(error.message)
                && /502 Bad Gateway/.test(error.message)
                && !/Unexpected token/.test(error.message),
        );
    } finally {
        globalThis.structuredClone = prevStructuredClone;
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('replacement migrations and entry-group cache sync work without structuredClone', async () => {
    const prevStructuredClone = globalThis.structuredClone;
    globalThis.structuredClone = undefined;
    try {
        const { createReplacementMigrationManager } = await import('../src/character-replace-migrations.js');
        const makeDraft = (initial) => {
            const entries = clone(initial);
            return {
                entries,
                raw(uid) { return entries[uid] || null; },
                add(_patch, template) {
                    const uid = String(Math.max(-1, ...Object.keys(entries).map(Number)) + 1);
                    entries[uid] = { ...clone(template), uid };
                    return { ok: true, uid };
                },
                remove(uid) { delete entries[uid]; },
            };
        };
        const drafts = {
            left: makeDraft({ 0: { uid: 0, content: 'left body' } }),
            right: makeDraft({}),
        };
        const manager = createReplacementMigrationManager();
        const migrated = manager.migrate('left', '0', drafts);
        assert.equal(migrated.ok, true);
        assert.equal(drafts.right.entries[migrated.targetUid].content, 'left body');
        assert.equal(manager.undo('left', '0', drafts).ok, true);
        assert.deepEqual(drafts.right.entries, {});

        const { syncWorldInfoCacheEntry } = await import('../src/entry-groups/host.js');
        const cached = { entries: { 0: { uid: 0, comment: 'old', content: 'old', disable: false } } };
        const cache = new Map([['Book', cached]]);
        const updated = { uid: 0, comment: 'new', content: 'new', disable: false, key: ['alpha'] };
        assert.equal(syncWorldInfoCacheEntry(cache, 'Book', '0', updated), true);
        assert.equal(cached.entries[0].content, 'new');
        assert.deepEqual(cached.entries[0].key, ['alpha']);
        assert.notEqual(cached.entries[0].key, updated.key);
    } finally {
        globalThis.structuredClone = prevStructuredClone;
    }
});

test('replacement card reading rejects oversized files before reading and still decodes large PNG cards', async () => {
    const { readReplacementCard, prepareReplacementFile } = await import('../src/character-replace-card.js');
    let readAttempted = false;
    const huge = {
        name: 'huge.png',
        type: 'image/png',
        size: 64 * 1024 * 1024,
        text: async () => { readAttempted = true; return '{}'; },
        arrayBuffer: async () => { readAttempted = true; return new ArrayBuffer(0); },
    };
    await assert.rejects(readReplacementCard(huge), /过大|上限|MB/);
    assert.equal(readAttempted, false);
    const hugeJson = {
        name: 'huge.json',
        type: 'application/json',
        size: 64 * 1024 * 1024,
        text: async () => { readAttempted = true; return '{}'; },
    };
    await assert.rejects(readReplacementCard(hugeJson), /过大|上限|MB/);
    assert.equal(readAttempted, false);

    const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const makeChunk = (type, data) => {
        const blob = new Uint8Array(12 + data.length);
        new DataView(blob.buffer).setUint32(0, data.length);
        blob.set(Buffer.from(type), 4);
        blob.set(data, 8);
        new DataView(blob.buffer).setUint32(blob.length - 4, crc32(blob.subarray(4, blob.length - 4)));
        return blob;
    };
    const card = { spec: 'chara_card_v2', data: { name: 'Hero', description: '段落 '.repeat(200000) } };
    const data = Buffer.from('chara\0' + Buffer.from(JSON.stringify(card)).toString('base64'));
    const file = new File([signature, makeChunk('tEXt', data), makeChunk('IEND', Buffer.alloc(0))], 'large.png', { type: 'image/png' });
    const preview = await readReplacementCard(file);
    assert.equal(preview.card.data.name, 'Hero');
    assert.equal(preview.card.data.description.length, card.data.description.length);
    const roundTrip = await readReplacementCard(prepareReplacementFile(preview, 'Merged'));
    assert.equal(roundTrip.card.data.extensions.world, 'Merged');

    const source = readFileSync(new URL('../src/character-replace-card.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /Uint8Array\.from\(atob\(/);
    assert.match(source, /new Uint8Array\([^)]*\.length\)/);
    assert.match(source, /for \(let i = 0; i < [^;]+; i\+\+\)/);
});

test('bare structuredClone calls were replaced by the shared deepClone helper in the targeted files', () => {
    const files = [
        'src/entry-groups/host.js',
        'src/character-replace-host.js',
        'src/character-replace-migrations.js',
        'src/panel-character-replace.js',
    ];
    for (const file of files) {
        const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /\bstructuredClone\s*\(/, `${file} must not call structuredClone directly`);
        assert.match(source, /import\s*\{[^}]*\bdeepClone\b[^}]*\}\s*from\s*['"]\.\.?\/core(?:\.js)?['"]/, `${file} imports deepClone`);
    }
    const panel = readFileSync(new URL('../src/panel-character-replace.js', import.meta.url), 'utf8');
    assert.match(panel, /oldBook:\s*deepClone\(left\.draft\)/);
});

test('global dropdown keeps exactly one empty favorites hint after repeated layouts and pill switches', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevJQ = globalThis.jQuery;
    const nativeMod = await import('../src/native-filter.js');
    const { enhanceOpenGlobalDropdown } = await import('../src/native-filter/global-dropdown.js');
    const { normalizeSettings, classifyWorldbooks, SPECIAL_GROUPS } = await import('./core-prelude.mjs');
    try {
        const drawer = dom.doc.createElement('div');
        drawer.id = 'WorldInfo';
        const multi = dom.doc.createElement('div');
        multi.id = 'WIMultiSelector';
        const globalSel = dom.doc.createElement('select');
        globalSel.id = 'world_info';
        globalSel.multiple = true;
        for (const name of ['BookA', 'BookB']) {
            const opt = dom.doc.createElement('option');
            opt.value = name;
            opt.textContent = name;
            opt.selected = true;
            globalSel.appendChild(opt);
        }
        multi.appendChild(globalSel);
        drawer.appendChild(multi);
        dom.doc.body.appendChild(drawer);

        const dropdownEl = dom.doc.createElement('div');
        dropdownEl.className = 'select2-dropdown';
        const resultsWrap = dom.doc.createElement('span');
        resultsWrap.className = 'select2-results';
        const resultsList = dom.doc.createElement('div');
        resultsList.className = 'select2-results__options';
        for (const name of ['BookA', 'BookB']) {
            const li = dom.doc.createElement('li');
            li.className = 'select2-results__option select2-results__option--selectable';
            li.innerHTML = `<span class="wbo-s2-item" data-wbo-world="${name}">${name}</span>`;
            resultsList.appendChild(li);
        }
        resultsWrap.appendChild(resultsList);
        dropdownEl.appendChild(resultsWrap);
        dom.doc.body.appendChild(dropdownEl);

        const settings = normalizeSettings({
            pinnedBooks: ['BookA', 'BookB'],
            groups: [],
            dropdownCollapsed: { [SPECIAL_GROUPS.PINNED]: false },
            outsideDropdownFollowHostTheme: false,
        });
        const cls = classifyWorldbooks({
            worldNames: ['BookA', 'BookB'],
            bindingMap: new Map(),
            settings,
        });
        delete globalThis.jQuery;
        nativeMod.applyAllNativeWorldFilters(cls, settings, { force: true });
        nativeMod.setActiveGlobalPillId(SPECIAL_GROUPS.ALL);
        nativeMod.setSessionGlobalPillId(SPECIAL_GROUPS.ALL);
        const select2Instance = { $dropdown: [dropdownEl], trigger: () => {} };
        globalThis.jQuery = (target) => ({
            data: (key) => (key === 'select2' && target === globalSel ? select2Instance : null),
            hasClass: () => false,
            trigger: () => {},
            on: () => {},
            off: () => {},
            val: () => undefined,
        });
        enhanceOpenGlobalDropdown(globalSel);

        const emptyHints = () => [...resultsList.children]
            .filter((node) => node.textContent.trim() === '暂无其他收藏世界书');
        const layoutObserver = () => dom.observerInstances.find((observer) => (observer.target === resultsList || observer.target === dropdownEl)
            && observer.options?.childList);
        assert.ok(layoutObserver(), 'global list observer registered');
        assert.match(resultsList.textContent, /已收藏 \(0\)/);
        assert.equal(emptyHints().length, 1);

        layoutObserver().cb([{target:resultsList,type:'childList',addedNodes:[],removedNodes:[]}]);
        layoutObserver().cb([{target:resultsList,type:'childList',addedNodes:[],removedNodes:[]}]);
        assert.equal(emptyHints().length, 1, 'repeated layouts must not stack stale empty hints');
        const head = [...resultsList.querySelectorAll('li.wbo-global-group-head')]
            .find((node) => node.textContent.includes('已收藏 (0)'));
        assert.ok(head);
        assert.equal(head.nextElementSibling?.textContent.trim(), '暂无其他收藏世界书');

        const bar = dropdownEl.querySelector('.wbo-global-dd-bar') || dom.doc.querySelector('.wbo-global-dd-bar');
        assert.ok(bar, 'global pill bar is mounted');
        const pillButton = (id) => [...bar.querySelectorAll('[data-wbo-pill]')]
            .find((button) => button.getAttribute('data-wbo-pill') === id);
        assert.ok(pillButton(SPECIAL_GROUPS.PINNED));
        assert.ok(pillButton(SPECIAL_GROUPS.ALL));
        pillButton(SPECIAL_GROUPS.PINNED).click();
        assert.equal(emptyHints().length, 1);
        pillButton(SPECIAL_GROUPS.ALL).click();
        layoutObserver().cb([{target:resultsList,type:'childList',addedNodes:[],removedNodes:[]}]);
        const finalHints = emptyHints();
        assert.equal(finalHints.length, 1, 'returning from the favorites pill keeps one empty hint');
        const finalHead = [...resultsList.querySelectorAll('li.wbo-global-group-head')]
            .find((node) => node.textContent.includes('已收藏 (0)'));
        assert.ok(finalHead);
        assert.equal(finalHead.nextElementSibling, finalHints[0], 'the empty hint sits below the favorites heading');
    } finally {
        nativeMod.teardownNativeFilters();
        if (prevJQ === undefined) delete globalThis.jQuery;
        else globalThis.jQuery = prevJQ;
        dom.restore();
    }
});
