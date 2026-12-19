import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { installMockNativeFilterDom } from '../core-prelude.mjs';

const sourceRoot = path.resolve(process.env.WBO_SOURCE_ROOT || process.cwd());
const sourceModule = (relativePath) => import(pathToFileURL(path.join(sourceRoot, relativePath)).href);
const host = await sourceModule('src/host.js');
const panelWindow = await sourceModule('src/panel-window.js');
const batchIo = await sourceModule('src/batch-worldbook-io.js');
const deferred = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
};
const flushTurn = () => new Promise((resolve) => setImmediate(resolve));

function installHostContext(t, context) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'SillyTavern');
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'SillyTavern', previous);
        else delete globalThis.SillyTavern;
    });
}

test('bulk deletion rejects a concurrent run, keeps per-book failures, and releases its guard', async (t) => {
    const names = ['Synthetic One', 'Synthetic Broken', 'Synthetic Tail', 'Synthetic Next'];
    const cache = new Map(names.map((name) => [name, { entries: {} }]));
    const started = deferred();
    const release = deferred();
    const calls = [];
    let refreshes = 0;
    const context = {
        getWorldInfoNames: () => names,
        worldInfoCache: cache,
        deleteWorldInfo: async (name) => {
            calls.push(name);
            if (name === 'Synthetic One') {
                started.resolve();
                await release.promise;
            }
            if (name === 'Synthetic Broken') throw new Error('fixture delete failure');
            const index = names.indexOf(name);
            if (index >= 0) names.splice(index, 1);
            cache.delete(name);
            return true;
        },
        updateWorldInfoList: async () => { refreshes += 1; },
    };
    installHostContext(t, context);

    const firstRun = host.deleteWorldbooksFromHost(['Synthetic One', 'Synthetic Broken', 'Synthetic Tail']);
    await started.promise;
    const rejectedRun = await host.deleteWorldbooksFromHost(['Synthetic Next']);
    assert.equal(rejectedRun.busy, true);
    assert.deepEqual(rejectedRun.deleted, []);
    assert.deepEqual(rejectedRun.failed.map(({ name }) => name), ['Synthetic Next']);
    assert.deepEqual(calls, ['Synthetic One'], 'a second run never enters the host delete API');

    release.resolve();
    const firstResult = await firstRun;
    assert.deepEqual(firstResult.deleted, ['Synthetic One', 'Synthetic Tail']);
    assert.deepEqual(firstResult.failed.map(({ name }) => name), ['Synthetic Broken']);
    assert.deepEqual(names, ['Synthetic Broken', 'Synthetic Next']);
    assert.equal(cache.has('Synthetic One'), false);
    assert.equal(cache.has('Synthetic Broken'), true, 'failed deletion keeps the failed book cache');
    assert.equal(cache.has('Synthetic Tail'), false);
    assert.equal(refreshes, 1);

    const retry = await host.deleteWorldbooksFromHost(['Synthetic Next']);
    assert.deepEqual(retry.deleted, ['Synthetic Next'], 'the single-flight guard clears after the partial result');
    assert.deepEqual(retry.failed, []);
    assert.equal(refreshes, 2);
});

test('a rebind that fails after changing the live card reports that state and permits a verified retry', async (t) => {
    const avatar = 'fixture-card.png';
    const directory = ['Synthetic Source', 'Synthetic Keep A', 'Synthetic Keep B'];
    const character = { avatar, name: 'Fixture Character', shallow: true };
    const context = {
        characters: [character],
        extensionSettings: { worldbook_organizer: {} },
        getWorldInfoNames: () => directory,
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        updateWorldInfoList: async () => {},
        saveSettingsDebounced: () => {},
    };
    let primary = 'Synthetic Source';
    let mergeCalls = 0;
    const settings = { cachedCharBindings: { [avatar]: { primary: 'Synthetic Source' } } };
    installHostContext(t, context);
    t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
        if (url === '/api/worldinfo/list') {
            return Response.json(directory.map((file_id) => ({ file_id })));
        }
        if (url === '/api/characters/get') {
            return Response.json({ avatar, name: 'Fixture Character', data: { extensions: { world: primary } } });
        }
        if (url === '/api/characters/merge-attributes') {
            const next = JSON.parse(options.body).data.extensions.world;
            mergeCalls += 1;
            primary = next;
            return new Response(null, { status: mergeCalls === 1 ? 500 : 200 });
        }
        throw new Error(`Unexpected request: ${url}`);
    });

    const partial = await host.rebindPrimaryWorldbookForDedup(avatar, 'Synthetic Keep A', 'Synthetic Source', settings);
    assert.equal(partial.ok, false);
    assert.equal(partial.changed, true, 'the fresh readback exposes a server-side change despite the failed response');
    assert.equal(partial.previous, 'Synthetic Source');
    assert.equal(partial.name, 'Synthetic Keep A');
    assert.match(partial.error, /HTTP 500/);
    assert.equal(settings.cachedCharBindings[avatar].primary, 'Synthetic Source', 'failed persistence does not claim the cache was updated');

    const retried = await host.rebindPrimaryWorldbookForDedup(avatar, 'Synthetic Keep B', 'Synthetic Keep A', settings);
    assert.equal(retried.ok, true, 'the per-avatar lock is released after the partial failure');
    assert.equal(primary, 'Synthetic Keep B');
    assert.equal(settings.cachedCharBindings[avatar].primary, 'Synthetic Keep B');
    assert.equal(mergeCalls, 2);
});

test('same-name batch saves serialize under the write lock and a rejected save does not poison later writes', async (t) => {
    const names = [];
    const saveStarted = deferred();
    const releaseFirstSave = deferred();
    const saves = [];
    let failRetryOnce = true;
    const context = {
        getWorldInfoNames: () => names,
        saveWorldInfo: async (name, payload) => {
            saves.push([name, payload.entries.marker.content]);
            if (name === 'Synthetic Shared' && saves.filter(([savedName]) => savedName === name).length === 1) {
                saveStarted.resolve();
                await releaseFirstSave.promise;
            }
            if (name === 'Synthetic Retry' && failRetryOnce) {
                failRetryOnce = false;
                throw new Error('fixture save failure');
            }
            if (!names.includes(name)) names.push(name);
        },
        updateWorldInfoList: async () => {},
    };
    installHostContext(t, context);
    t.mock.method(globalThis, 'fetch', async (url) => {
        if (url !== '/api/worldinfo/list') throw new Error(`Unexpected request: ${url}`);
        return Response.json(names.map((file_id) => ({ file_id })));
    });
    const payload = (marker) => ({ name: 'Synthetic Shared', entries: { marker: { content: marker } } });

    const first = host.saveWorldbookFromImport('Synthetic Shared', payload('first'), {
        deferRefresh: true, batchConflictCheck: true,
    });
    await saveStarted.promise;
    const second = host.saveWorldbookFromImport('synthetic shared', payload('second'), {
        deferRefresh: true, batchConflictCheck: true,
    });
    releaseFirstSave.resolve();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.equal(firstResult.ok, true);
    assert.equal(secondResult.ok, false);
    assert.equal(secondResult.conflict, true, 'the queued case-insensitive write observes the first disk result');
    assert.deepEqual(saves, [['Synthetic Shared', 'first']]);

    const rejected = await host.saveWorldbookFromImport('Synthetic Retry', { entries: { marker: { content: 'retry' } } }, {
        deferRefresh: true, batchConflictCheck: true,
    });
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /fixture save failure/);
    const recovered = await host.saveWorldbookFromImport('Synthetic Retry', { entries: { marker: { content: 'retry' } } }, {
        deferRefresh: true, batchConflictCheck: true,
    });
    assert.equal(recovered.ok, true, 'the failed save releases the same-name lock for a later import');
    assert.deepEqual(names, ['Synthetic Shared', 'Synthetic Retry']);
});

test('repeated batch-import clicks run once and preserve successful and failed item states', async (t) => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const previousCallbacks = panelWindow._callbacks;
    const names = [];
    const settings = { groups: [{ id: 'fixture-group', name: 'Fixture Group' }], assignments: {} };
    const saveStarted = deferred();
    const releaseSave = deferred();
    let saveCalls = 0;
    let mutationCalls = 0;
    const context = {
        extensionSettings: { worldbook_organizer: {} },
        getWorldInfoNames: () => names,
        saveWorldInfo: async (name) => {
            saveCalls += 1;
            if (name === 'Synthetic Good') {
                saveStarted.resolve();
                await releaseSave.promise;
                names.push(name);
                return;
            }
            throw new Error('fixture save failure');
        },
        updateWorldInfoList: async () => {},
        saveSettingsDebounced: () => {},
    };
    globalThis.SillyTavern = { getContext: () => context };
    panelWindow.bindPanelCallbacks({
        getState: () => ({ settings }),
        onMutation: async () => { mutationCalls += 1; },
        onRescan: async () => {},
    });
    t.mock.method(globalThis, 'fetch', async (url) => {
        if (url !== '/api/worldinfo/list') throw new Error(`Unexpected request: ${url}`);
        return Response.json(names.map((file_id) => ({ file_id })));
    });

    try {
        const files = [
            { name: 'Synthetic Good.json', size: 10, text: async () => JSON.stringify({ entries: { 0: { uid: 0 } } }) },
            { name: 'Synthetic Bad.json', size: 10, text: async () => JSON.stringify({ entries: { 0: { uid: 1 } } }) },
        ];
        const { overlay, modal } = await batchIo.openBatchWorldbookImportDialog(files);
        modal.querySelector('[data-batch-import-group]').value = 'fixture-group';
        const start = modal.querySelector('[data-batch-import-start]');
        start.click();
        start.click();
        await saveStarted.promise;
        assert.equal(start.disabled, true, 'the active batch disables its start control');
        start.click();
        assert.equal(saveCalls, 1, 'direct reentry during the first write is ignored');

        releaseSave.resolve();
        for (let attempt = 0; attempt < 20; attempt += 1) {
            await flushTurn();
            if (modal.querySelector('[data-batch-import-progress]').textContent.startsWith('完成：')) break;
        }
        assert.match(modal.querySelector('[data-batch-import-progress]').textContent, /成功 1 本.*失败 1 本/);
        assert.match(modal.querySelector('[data-batch-import-results]').textContent, /成功 · Synthetic Good\.json/);
        assert.match(modal.querySelector('[data-batch-import-results]').textContent, /失败 · Synthetic Bad\.json/);
        assert.equal(saveCalls, 2, 'the independent second file is attempted once after the first succeeds');
        assert.deepEqual(settings.assignments, { 'Synthetic Good': 'fixture-group' }, 'only the successful item is assigned');
        assert.equal(mutationCalls, 1, 'partial success triggers one state save');
    } finally {
        const activeOverlay = dom.doc.querySelector('#wbo-submodal-overlay');
        if (activeOverlay) panelWindow.closeSubModal({ overlay: activeOverlay });
        panelWindow.bindPanelCallbacks(previousCallbacks);
        dom.restore();
    }
});
