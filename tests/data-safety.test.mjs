import test from 'node:test';
import assert from 'node:assert/strict';
import { exportConfigData, importConfigData } from '../src/core/entries.js';
import { normalizeSettings } from '../src/core/settings.js';
import {
    getWorldNames,
    isWorldListAuthoritative,
    realRenameWorldbook,
    saveWorldbookEntriesOrderDirect,
    withWorldbookWriteLock,
} from '../src/host.js';

test('withWorldbookWriteLock serializes concurrent writes to the same worldbook', async () => {
    const order = [];
    const first = withWorldbookWriteLock('StoryBook', async () => {
        order.push('start-1');
        await new Promise((r) => setTimeout(r, 25));
        order.push('end-1');
        return 'r1';
    });
    const second = withWorldbookWriteLock('storybook', async () => {
        order.push('start-2');
        order.push('end-2');
        return 'r2';
    });
    const [r1, r2] = await Promise.all([first, second]);
    assert.equal(r1, 'r1');
    assert.equal(r2, 'r2');
    assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2']);
});

test('realRenameWorldbook rejects case-only renames and case-insensitive collisions before touching disk', async () => {
    let fetchCalls = 0;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => {
        fetchCalls += 1;
        throw new Error('fetch should not be called on rejected rename');
    };
    try {
        const existing = new Set(['MyBook', 'BookA', 'BookB']);
        const caseOnly = await realRenameWorldbook('MyBook', 'mybook', null, { existingNamesSet: existing });
        assert.equal(caseOnly.ok, false);
        assert.match(caseOnly.error || '', /大小写/);

        const collision = await realRenameWorldbook('BookA', 'bookb', null, { existingNamesSet: existing });
        assert.equal(collision.ok, false);
        assert.match(collision.error || '', /BookB/);

        assert.equal(fetchCalls, 0);
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('database readonly UID exclusion skips protected order writes while reordering ordinary entries', async () => {
    const previousFetch = globalThis.fetch;
    const previousST = globalThis.SillyTavern;
    let writeCount = 0;
    const dbEntry = { uid: 7, comment: 'ACU-[scope]-总结条目', content: 'saved database text', displayIndex: 1,
        extensions: { display_index: 1, preserve: 'kept' } };
    const worldbook = { entries: {
        0: { uid: 0, comment: 'ordinary A', content: 'A', displayIndex: 0, extensions: { display_index: 0 } },
        7: structuredClone(dbEntry),
        1: { uid: 1, comment: 'ordinary B', content: 'B', displayIndex: 2, extensions: { display_index: 2 } },
    } };
    globalThis.SillyTavern = { getContext: () => ({}) };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => structuredClone(worldbook) };
        }
        if (String(url).includes('/api/worldinfo/edit')) {
            writeCount += 1;
            const body = JSON.parse(init.body);
            Object.assign(worldbook, structuredClone(body.data));
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    try {
        const result = await saveWorldbookEntriesOrderDirect('DatabaseBook', ['1', '7', '0'], {
            excludeUids: new Set(['7']),
        });
        assert.equal(result.ok, true);
        assert.equal(writeCount, 1);
        assert.equal(Object.hasOwn(result.updatesByUid, '7'), false);
        assert.deepEqual(worldbook.entries['7'], dbEntry, 'excluded database row metadata and body stay byte-for-byte equivalent');
        assert.deepEqual(result.orderedUids, ['1', '7', '0']);
    } finally {
        globalThis.fetch = previousFetch;
        globalThis.SillyTavern = previousST;
    }
});

test('database readonly rows keep their sparse absolute sort slot during ordinary row reorders', async () => {
    const previousFetch = globalThis.fetch;
    const previousST = globalThis.SillyTavern;
    const worldbook = { entries: {
        0: { uid: 'A', comment: 'ordinary A', displayIndex: 10, extensions: { display_index: 10 } },
        1: { uid: 'DB', comment: 'readonly database row', displayIndex: 80, extensions: { display_index: 80 } },
        2: { uid: 'B', comment: 'ordinary B', displayIndex: 100, extensions: { display_index: 100 } },
    } };
    globalThis.SillyTavern = { getContext: () => ({}) };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('/api/worldinfo/get')) return { ok: true, json: async () => structuredClone(worldbook) };
        if (String(url).includes('/api/worldinfo/edit')) {
            Object.assign(worldbook, structuredClone(JSON.parse(init.body).data));
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    try {
        const result = await saveWorldbookEntriesOrderDirect('DatabaseBook', ['B', 'DB', 'A'], { excludeUids: new Set(['DB']) });
        assert.equal(result.ok, true);
        assert.deepEqual(result.orderedUids, ['B', 'DB', 'A']);
        assert.equal(worldbook.entries['2'].displayIndex, 10);
        assert.equal(worldbook.entries['1'].displayIndex, 80);
        assert.equal(worldbook.entries['0'].displayIndex, 100);
        const visibleOrder = Object.values(worldbook.entries)
            .sort((a, b) => a.displayIndex - b.displayIndex).map(({ uid }) => uid);
        assert.deepEqual(visibleOrder, ['B', 'DB', 'A']);
    } finally {
        globalThis.fetch = previousFetch;
        globalThis.SillyTavern = previousST;
    }
});

test('database readonly rows reject sparse reorders that cannot preserve tied host sort slots', async () => {
    const previousFetch = globalThis.fetch;
    const previousST = globalThis.SillyTavern;
    const worldbook = { entries: {
        0: { uid: '1', comment: 'ordinary A', displayIndex: 0, order: 100, extensions: { display_index: 0 } },
        1: { uid: '7', comment: 'readonly database row', displayIndex: 0, order: 100, extensions: { display_index: 0 } },
        2: { uid: '9', comment: 'ordinary B', displayIndex: 2, order: 100, extensions: { display_index: 2 } },
    } };
    let writeCount = 0;
    const protectedBefore = structuredClone(worldbook.entries['1']);
    globalThis.SillyTavern = { getContext: () => ({}) };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('/api/worldinfo/get')) return { ok: true, json: async () => structuredClone(worldbook) };
        if (String(url).includes('/api/worldinfo/edit')) {
            writeCount += 1;
            Object.assign(worldbook, structuredClone(JSON.parse(init.body).data));
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    try {
        const result = await saveWorldbookEntriesOrderDirect('DatabaseBook', ['9', '7', '1'], { excludeUids: new Set(['7']) });
        assert.equal(result.ok, false);
        assert.equal(writeCount, 0, 'an impossible readonly anchor must be refused before POST');
        assert.deepEqual(worldbook.entries['1'], protectedBefore, 'the protected row remains unchanged');
    } finally {
        globalThis.fetch = previousFetch;
        globalThis.SillyTavern = previousST;
    }
});

test('isWorldListAuthoritative is false without host world_names and true with ctx.getWorldInfoNames()', () => {
    const prevST = globalThis.SillyTavern;
    try {
        globalThis.SillyTavern = { getContext: () => ({}) };
        getWorldNames(['FallbackOnly']);
        assert.equal(isWorldListAuthoritative(), false);

        globalThis.SillyTavern = { getContext: () => ({ getWorldInfoNames: () => ['Book1', 'Book2'] }) };
        const list = getWorldNames();
        assert.deepEqual(list, ['Book1', 'Book2']);
        assert.equal(isWorldListAuthoritative(), true);
    } finally {
        globalThis.SillyTavern = prevST;
    }
});

test('analyzeEntrySyntax completes linearly on pathological unclosed tags and still detects syntax issues', async () => {
    const { analyzeEntrySyntax } = await import('../src/core/syntax.js');
    const huge = '<foo>' + '<' + 'a'.repeat(50000);
    const t0 = performance.now();
    const res = analyzeEntrySyntax(huge);
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 100, `expected linear <100ms, got ${elapsed.toFixed(1)}ms`);
    assert.ok(Array.isArray(res.issues) && res.issues.length > 0, 'unclosed tag must still produce an issue');

    const macroRes = analyzeEntrySyntax('Hello {{getvar::foo and [[unclosed');
    assert.ok(macroRes.issues.length >= 2, 'unclosed macro and bracket must be detected');
});

test('withWorldbookWriteLock recovers after rejected write so queued writes continue', async () => {
    const order = [];
    await assert.rejects(
        () => withWorldbookWriteLock('RecoverBook', async () => {
            order.push('fail-1');
            throw new Error('simulated disk error');
        }),
        /simulated disk error/,
    );
    const okRes = await withWorldbookWriteLock('recoverbook', async () => {
        order.push('ok-2');
        return 42;
    });
    assert.equal(okRes, 42);
    assert.deepEqual(order, ['fail-1', 'ok-2']);
});

test('same-worldbook writes queued before a rejection still run in order', async () => {
    const order = [];
    let releaseFirst;
    let firstStarted;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    const started = new Promise((resolve) => { firstStarted = resolve; });
    const first = withWorldbookWriteLock('QueuedRecoveryBook', async () => {
        order.push('first-start');
        firstStarted();
        await firstGate;
        order.push('first-reject');
        throw new Error('first write failed');
    });
    const second = withWorldbookWriteLock('queuedrecoverybook', async () => {
        order.push('second-start');
        return 'second-result';
    });

    await started;
    assert.deepEqual(order, ['first-start'], 'the case-insensitive waiter stays queued while the first write is active');
    releaseFirst();
    await assert.rejects(first, /first write failed/);
    assert.equal(await second, 'second-result');
    assert.deepEqual(order, ['first-start', 'first-reject', 'second-start']);
});

test('saveBookAsCopyDirect and saveImportedBookDirect reject illegal characters and case-insensitive collisions', async () => {
    const { saveBookAsCopyDirect, saveImportedBookDirect } = await import('../src/host-preset.js');
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    let editCalls = 0;
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => ['ExistingBook'],
            world_names: ['ExistingBook'],
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/edit')) editCalls += 1;
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => ({ entries: { 0: { uid: 0, comment: 'A', content: 'Body' } } }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    try {
        const illegalCopy = await saveBookAsCopyDirect('worldbook', 'ExistingBook', 'bad/name');
        assert.equal(illegalCopy.ok, false);
        assert.match(illegalCopy.error || '', /名称不能包含/);

        const collideCopy = await saveBookAsCopyDirect('worldbook', 'ExistingBook', 'existingbook');
        assert.equal(collideCopy.ok, false);
        assert.match(collideCopy.error || '', /已存在/);

        const illegalImport = await saveImportedBookDirect('bad:name', { entries: {} });
        assert.equal(illegalImport.ok, false);

        const collideImport = await saveImportedBookDirect('existingbook', { entries: {} });
        assert.equal(collideImport.ok, false);

        assert.equal(editCalls, 0, 'rejected saves must never call /api/worldinfo/edit');
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('worldbook copy and import block writes when the latest directory cannot be confirmed', async () => {
    const { saveBookAsCopyDirect, saveImportedBookDirect } = await import('../src/host-preset.js');
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    let editCalls = 0;
    globalThis.SillyTavern = {
        getContext: () => ({ getWorldInfoNames: () => [] }),
    };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => ({ entries: { 0: { uid: 0, comment: 'A', content: 'Body' } } }) };
        }
        if (String(url).includes('/api/worldinfo/list')) return { ok: false, status: 500 };
        if (String(url).includes('/api/settings/get')) return { ok: true, json: async () => ({}) };
        if (String(url).includes('/api/worldinfo/edit')) editCalls += 1;
        return { ok: true, json: async () => ({}) };
    };
    try {
        const copy = await saveBookAsCopyDirect('worldbook', 'Source', 'Fresh copy');
        const imported = await saveImportedBookDirect('worldbook', 'Fresh import', { entries: {} });
        assert.equal(copy.ok, false);
        assert.match(copy.error, /无法核对最新世界书目录/);
        assert.equal(imported.ok, false);
        assert.match(imported.error, /无法核对最新世界书目录/);
        assert.equal(editCalls, 0, 'missing directory truth must prevent both writes');
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('deleteWorldbookEntriesDirect skips mismatched UIDs, compacts Array entries, and batchReplaceEntriesDirect ignores __proto__ and updates comment', async () => {
    const { deleteWorldbookEntriesDirect, batchReplaceEntriesDirect } = await import('../src/host-preset.js');
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const wbStore = {
        ArrayBook: {
            entries: [
                { uid: 10, comment: 'A', content: 'hello world' },
                { uid: 20, comment: 'B', content: 'keep me' },
            ],
        },
        MapBook: {
            entries: {
                0: { uid: 0, comment: '旧标题foo', content: '正文foo' },
            },
        },
    };
    globalThis.SillyTavern = { getContext: () => ({ saveSettingsDebounced: () => {} }) };
    globalThis.fetch = async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : {};
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => structuredClone(wbStore[body.name] || {}) };
        }
        if (String(url).includes('/api/worldinfo/edit')) {
            wbStore[body.name] = structuredClone(body.data);
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    try {
        const delRes = await deleteWorldbookEntriesDirect('ArrayBook', ['10', '999']);
        assert.equal(delRes.ok, true);
        assert.equal(delRes.deletedCount, 1);
        assert.equal(Array.isArray(wbStore.ArrayBook.entries), true);
        assert.equal(wbStore.ArrayBook.entries.length, 1);
        assert.equal(wbStore.ArrayBook.entries[0].uid, 20);
        assert.ok(!wbStore.ArrayBook.entries.some((e) => e == null));

        const repRes = await batchReplaceEntriesDirect({
            kind: 'worldbook',
            name: 'MapBook',
            patches: [
                { uid: '__proto__', comment: 'injected', content: 'bad' },
                { uid: '0', title: '新标题bar', content: '正文bar' },
            ],
        });
        assert.equal(repRes.ok, true);
        assert.equal(wbStore.MapBook.entries['0'].comment, '新标题bar');
        assert.equal(wbStore.MapBook.entries['0'].content, '正文bar');
        assert.equal(Object.prototype.injected, undefined);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('installHostScrollGuard installs zero MutationObservers and preserves scroll on plugin-internal focus switches', async () => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevMO = globalThis.MutationObserver;
    let moCount = 0;
    globalThis.MutationObserver = class CountingMO {
        constructor() {
            moCount += 1;
        }
        observe() {}
        disconnect() {}
    };
    const { installHostScrollGuard } = await import('../src/scroll-guard.js');
    let dispose = null;
    try {
        let scrollToCalls = 0;
        globalThis.window.scrollY = 120;
        globalThis.window.scrollTo = () => { scrollToCalls += 1; };
        dispose = installHostScrollGuard();
        assert.equal(moCount, 0, 'scroll-guard must not construct any MutationObserver');
        const input = dom.doc.createElement('input');
        input.className = 'wbo-stitch-search';
        dom.doc.body.appendChild(input);
        const focusEvt = new dom.MockEvent('focusin', { bubbles: true });
        Object.defineProperty(focusEvt, 'target', { value: input });
        dom.doc.documentElement.dispatchEvent(focusEvt);
        assert.equal(globalThis.window.scrollY, 120);
        assert.equal(scrollToCalls, 0);
    } finally {
        if (typeof dispose === 'function') dispose();
        globalThis.MutationObserver = prevMO;
        dom.restore();
    }
});

test('deletePresetPromptGroupWithEntriesDirect removes group and member prompts and restores atomically via undo', async () => {
    const { deletePresetPromptGroupWithEntriesDirect, undoStitchDirect } = await import('../src/host-preset.js');
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const presetStore = {
        删组测试预设: {
            prompts: [
                { identifier: 'p1', name: '组内条目一', content: 'A', role: 'system' },
                { identifier: 'p2', name: '组内条目二', content: 'B', role: 'system' },
                { identifier: 'p3', name: '外部保留条目', content: 'C', role: 'system' },
            ],
            prompt_order: [
                {
                    character_id: 100001,
                    order: [
                        { identifier: 'p1', enabled: true },
                        { identifier: 'p2', enabled: false },
                        { identifier: 'p3', enabled: true },
                    ],
                },
                {
                    character_id: 100002,
                    order: [
                        { identifier: 'p2', enabled: true },
                        { identifier: 'p3', enabled: true },
                    ],
                },
            ],
            extensions: {
                SPreset: {
                    RegexBinding: { runs: 1 },
                },
                wbo: {
                    presetPromptGroups: {
                        groups: [
                            { id: 'grp_del', name: '待删分组', enabled: true },
                            { id: 'grp_keep', name: '保留分组', enabled: true },
                        ],
                        prompts: {
                            p1: 'grp_del',
                            p2: 'grp_del',
                            p3: 'grp_keep',
                        },
                    },
                },
            },
        },
    };
    globalThis.SillyTavern = {
        getContext: () => ({ saveSettingsDebounced: () => {} }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u.includes('/api/presets/get')) {
            const body = init.body ? JSON.parse(init.body) : {};
            return { ok: true, json: async () => structuredClone(presetStore[body.name] || {}) };
        }
        if (u.includes('/api/presets/save')) {
            const body = init.body ? JSON.parse(init.body) : {};
            presetStore[body.name] = structuredClone(body.preset);
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };
    try {
        const res = await deletePresetPromptGroupWithEntriesDirect('删组测试预设', 'grp_del');
        assert.equal(res.ok, true);
        assert.equal(res.deletedEntryCount, 2);
        assert.deepEqual(
            presetStore.删组测试预设.prompts.map((p) => p.identifier),
            ['p3'],
        );
        assert.deepEqual(
            presetStore.删组测试预设.prompt_order[0].order.map((x) => x.identifier),
            ['p3'],
        );
        assert.deepEqual(
            presetStore.删组测试预设.prompt_order[1].order.map((x) => x.identifier),
            ['p3'],
        );
        const pg = presetStore.删组测试预设.extensions.wbo.presetPromptGroups;
        assert.deepEqual(pg.groups.map((g) => g.id), ['grp_keep']);
        assert.equal(pg.prompts.p1, undefined);
        assert.equal(pg.prompts.p2, undefined);
        assert.equal(pg.prompts.p3, 'grp_keep');

        const undoRes = await undoStitchDirect(res.undoRecord);
        assert.equal(undoRes.ok, true);
        assert.deepEqual(
            presetStore.删组测试预设.prompts.map((p) => p.identifier),
            ['p1', 'p2', 'p3'],
        );
        assert.deepEqual(
            presetStore.删组测试预设.prompt_order[0].order.map((x) => x.identifier),
            ['p1', 'p2', 'p3'],
        );
        assert.deepEqual(
            presetStore.删组测试预设.extensions.wbo.presetPromptGroups.groups.map((g) => g.id),
            ['grp_del', 'grp_keep'],
        );
        assert.equal(presetStore.删组测试预设.extensions.wbo.presetPromptGroups.prompts.p1, 'grp_del');
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('P0-4: config export/import round-trips all 7 missing keys and protects custom all-on header tools', () => {
    const src = normalizeSettings({
        groups: [{ id: 'g1', name: 'Grp', color: '#4c6ef5' }],
        stitchDuplicatePolicy: 'skip',
        autoImportMissingCharBook: true,
        enhancedScriptMode: 'off',
        allGroupsExpandLimit: 12,
        foreignDropdownBar: false,
        foreignDropdownBarMigrated: true,
        showForeignComboShortcut: false,
        managerHeaderTools: { organize: true, combo: true, scan: true, dedup: true, stitch: true },
        managerHeaderToolsCompactMigrated: true,
    });
    const backupText = JSON.stringify(exportConfigData(src));
    const dst = normalizeSettings({});
    const res = importConfigData(dst, backupText);
    assert.equal(res.ok, true);
    assert.equal(dst.stitchDuplicatePolicy, 'skip');
    assert.equal(dst.autoImportMissingCharBook, true);
    assert.equal(dst.enhancedScriptMode, 'off');
    assert.equal(dst.allGroupsExpandLimit, 12);
    assert.equal(dst.foreignDropdownBar, false);
    assert.equal(dst.showForeignComboShortcut, false);
    assert.equal(dst.managerHeaderToolsCompactMigrated, true);
    assert.deepEqual(dst.managerHeaderTools, { organize: true, combo: true, scan: true, dedup: true, stitch: true, import: false, export: false, 'export-all': false, token: false, 'entry-groups': false, 'favorite-library': false });

    // Legacy backup carrying managerHeaderTools without managerHeaderToolsCompactMigrated must NOT trigger reset
    const legacyBackup = JSON.stringify({
        format: 'worldbook-organizer-backup',
        version: 1,
        data: {
            groups: [],
            managerHeaderTools: { organize: true, combo: true, scan: true, dedup: true, stitch: true },
            foreignDropdownBar: false,
        },
    });
    const dstLegacy = normalizeSettings({});
    assert.equal(importConfigData(dstLegacy, legacyBackup).ok, true);
    assert.deepEqual(dstLegacy.managerHeaderTools, { organize: true, combo: true, scan: true, dedup: true, stitch: true, import: false, export: false, 'export-all': false, token: false, 'entry-groups': false, 'favorite-library': false });
    assert.equal(dstLegacy.managerHeaderToolsCompactMigrated, true);
    assert.equal(dstLegacy.foreignDropdownBar, false);
});
