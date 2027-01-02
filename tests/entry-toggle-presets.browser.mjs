import assert from 'node:assert/strict';
import fs, { writeFileSync } from 'node:fs';
import http from 'node:http';
import os, { tmpdir } from 'node:os';
import path, { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
};

function findBrowserBinary() {
    const candidates = [
        process.env.WBO_CHROMIUM,
        process.env.CHROMIUM_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/usr/bin/google-chrome',
    ].filter(Boolean);
    return candidates.find((p) => fs.existsSync(p)) || null;
}

function startStaticServer() {
    return new Promise((resolveServer) => {
        const server = http.createServer((req, res) => {
            const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
            if (urlPath === '/__presets_fixture__.html') {
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/styles/10-base-window.css">
<link rel="stylesheet" href="/src/entry-groups/style.css">
</head>
<body><div id="stage"></div></body>
</html>`);
                return;
            }
            const safeRel = path.normalize(urlPath.replace(/^\/+/, ''));
            const full = path.join(ROOT, safeRel);
            if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
                res.writeHead(404);
                res.end('Not found');
                return;
            }
            const ext = path.extname(full).toLowerCase();
            res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
            fs.createReadStream(full).pipe(res);
        });
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolveServer({ server, baseUrl: `http://127.0.0.1:${port}` });
        });
    });
}

async function launchCdpSession(binary, url) {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r24-w4d-cdp-'));
    const proc = spawn(binary, [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        url,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const wsUrl = await new Promise((resolveWs, rejectWs) => {
        const timer = setTimeout(() => rejectWs(new Error('Timed out waiting for Chromium DevTools WS URL')), 15000);
        let stderr = '';
        proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
            const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
            if (m) {
                clearTimeout(timer);
                resolveWs(m[1]);
            }
        });
        proc.once('exit', (code) => {
            clearTimeout(timer);
            rejectWs(new Error(`Browser exited early (${code}): ${stderr}`));
        });
    });

    const port = new URL(wsUrl).port;
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const pageTarget = pages.find((p) => p.type === 'page') || pages[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'expected page target WS URL');

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolveOpen, rejectOpen) => {
        ws.addEventListener('open', resolveOpen, { once: true });
        ws.addEventListener('error', rejectOpen, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id && pending.has(msg.id)) {
            const { resolve: resFn, reject: rejFn } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) rejFn(new Error(msg.error.message || JSON.stringify(msg.error)));
            else resFn(msg.result);
        }
    });

    const send = (method, params = {}) => new Promise((resFn, rejFn) => {
        const id = ++seq;
        pending.set(id, { resolve: resFn, reject: rejFn });
        ws.send(JSON.stringify({ id, method, params }));
    });

    const evaluate = async (expression) => {
        const res = await send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        });
        if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation failed');
        }
        return res.result?.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url });
    for (let i = 0; i < 60; i += 1) {
        const ready = await evaluate('document.readyState');
        if (ready === 'complete') break;
        await new Promise((r) => setTimeout(r, 50));
    }

    return {
        send,
        evaluate,
        async close() {
            try { ws.close(); } catch { /* ignore */ }
            try { proc.kill('SIGTERM'); } catch { /* ignore */ }
            await new Promise((r) => setTimeout(r, 120));
            try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
        },
    };
}

// Standalone Chromium CDP regression (runs without external WBO_E2E_SUITE)
test('R24 W4-D Chromium: full/partial presets, filtered diffCount, UID mismatch refusal, direct apply + singleton revision undo, and 320px/1280px zero overflow', async (t) => {
    const binary = findBrowserBinary();
    if (!binary) {
        t.skip('No local Chromium/Edge binary available');
        return;
    }

    const { server, baseUrl } = await startStaticServer();
    let session = null;
    try {
        session = await launchCdpSession(binary, `${baseUrl}/__presets_fixture__.html`);

        for (const viewport of [{ width: 320, height: 640, mobile: true }, { width: 1280, height: 860, mobile: false }]) {
            await session.send('Emulation.setDeviceMetricsOverride', {
                width: viewport.width,
                height: viewport.height,
                deviceScaleFactor: 1,
                mobile: viewport.mobile,
            });

            const res = await session.evaluate(`(async () => {
                const tp = await import('/src/entry-groups/toggle-presets.js');
                const view = await import('/src/entry-groups/toggle-presets-view.js');

                const stage = document.getElementById('stage');
                const liveEntries = [
                    { uid: '0', disabled: false, rawComment: '基础设定' },
                    { uid: '1', disabled: true, rawComment: '支线模块' },
                    { uid: '2', disabled: false, rawComment: '数据库受保护项' },
                    { uid: '3', disabled: false, rawComment: '未记录新增条目' },
                ];
                const dbReadOnly = new Set(['2']);
                const filterPlan = (rawPlan) => {
                    const out = new Map();
                    for (const [k, v] of rawPlan.entries()) if (!dbReadOnly.has(k)) out.set(k, v);
                    return out;
                };

                const pPartial = tp.captureTogglePreset('p-partial', '仅切支线', [
                    { uid: '1', disabled: false, rawComment: '支线模块' },
                    { uid: '2', disabled: true, rawComment: '数据库受保护项' },
                ], { mode: 'partial' });
                const pMismatch = tp.captureTogglePreset('p-bad', '错配方案', [
                    { uid: '0', disabled: true, rawComment: '完全不同的旧条目' },
                ], { mode: 'full' });

                const evalPartial = tp.buildFilteredTogglePresetPlan(liveEntries, pPartial, { filterPlan });
                const evalMismatch = tp.buildFilteredTogglePresetPlan(liveEntries, pMismatch, { filterPlan });

                const undoStore = tp.createSingletonPresetUndoStore();
                // Simulate direct apply of pPartial (only UID 1 changes because UID 2 is DB-filtered!)
                const appliedEntries = liveEntries.map((e) => evalPartial.plan.has(e.uid) ? { ...e, disabled: evalPartial.plan.get(e.uid) } : e);
                const postRev = tp.computeToggleBookRevision(appliedEntries);
                undoStore.set({
                    target: 'BookA',
                    revision: postRev,
                    presetId: pPartial.id,
                    presetName: pPartial.name,
                    reversePlan: new Map([['1', true]]),
                });

                const undoMatch = undoStore.canUndo({ target: 'BookA', revision: postRev });
                const undoCrossBook = undoStore.canUndo({ target: 'BookB', revision: postRev });
                const staleEntries = appliedEntries.map((e) => e.uid === '0' ? { ...e, disabled: true } : e);
                const undoStale = undoStore.canUndo({ target: 'BookA', revision: tp.computeToggleBookRevision(staleEntries) });

                const previews = new Map([
                    [pPartial.id, evalPartial],
                    [pMismatch.id, evalMismatch],
                ]);
                const resultHtml = view.renderTogglePresetResult({
                    name: pPartial.name,
                    filteredOutCount: evalPartial.filteredOutCount,
                    changes: [{ uid: '1', disabled: false, title: '支线模块' }],
                }, {
                    undoHtml: undoMatch.ok ? '<button type="button" class="weg-btn weg-btn-subtle weg-preset-undo" data-weg-preset-action="undo">撤回切换</button>' : '',
                });
                const pageHtml = view.renderTogglePresetsPage({
                    presets: [pPartial, pMismatch],
                    presetPreviews: previews,
                    greetings: [],
                    chatHint: '',
                    profile: null,
                    chatAvailable: false,
                    busy: false,
                    ready: true,
                    nameDraft: '',
                    modeDraft: 'partial',
                    partialEntries: liveEntries.map((e) => ({ uid: e.uid, disabled: e.disabled, label: e.rawComment })),
                    editingId: '',
                    resultHtml,
                    undoHtml: '',
                    backup: null,
                });

                stage.innerHTML = '<div class="weg-modal weg-theme-dark" style="width:100%;max-width:100%;padding:10px;box-sizing:border-box;"><div id="weg-save-bar">' + pageHtml + '</div></div>';
                const overflow = [...stage.querySelectorAll('.weg-preset-card, .weg-preset-actions, .weg-preset-mode-bar')]
                    .filter((el) => el.scrollWidth > el.clientWidth + 1)
                    .map((el) => el.className);
                const armedCount = stage.querySelectorAll('.is-armed, [data-armed]').length;
                const diffBadge = stage.querySelector('[data-weg-preset-diff="1"]')?.textContent || '';
                const mismatchBadge = stage.querySelector('[data-weg-preset-diff="mismatch"]')?.textContent || '';
                const partialTag = stage.querySelector('.weg-preset-mode-tag.is-partial')?.textContent || '';

                return {
                    evalPartialDiff: evalPartial.diffCount,
                    evalPartialFilteredOut: evalPartial.filteredOutCount,
                    evalMismatchOk: evalMismatch.ok,
                    evalMismatchReason: evalMismatch.reason,
                    untouchedPreserved: appliedEntries[3].disabled === false && appliedEntries[0].disabled === false,
                    undoMatchOk: undoMatch.ok,
                    undoCrossBookReason: undoCrossBook.reason,
                    undoStaleReason: undoStale.reason,
                    overflow,
                    armedCount,
                    diffBadge,
                    mismatchBadge,
                    partialTag,
                };
            })()`);

            assert.equal(res.evalPartialDiff, 1, 'diffCount must equal filtered writable count');
            assert.equal(res.evalPartialFilteredOut, 1);
            assert.equal(res.evalMismatchOk, false);
            assert.equal(res.evalMismatchReason, 'uid-name-mismatch');
            assert.equal(res.untouchedPreserved, true, 'unrecorded entries remain untouched');
            assert.equal(res.undoMatchOk, true);
            assert.equal(res.undoCrossBookReason, 'target-mismatch');
            assert.equal(res.undoStaleReason, 'revision-mismatch');
            assert.deepEqual(res.overflow, [], `zero horizontal overflow at ${viewport.width}px`);
            assert.equal(res.armedCount, 0, 'zero armed danger confirmation state');
            assert.equal(res.diffBadge, '将变动 1 条');
            assert.equal(res.mismatchBadge, 'UID 不匹配');
            assert.equal(res.partialTag, '局部');
        }
    } finally {
        if (session) await session.close();
        await new Promise((r) => server.close(r));
    }
});

// Retained full SillyTavern mock-server E2E suite (runs when external WBO_E2E_SUITE is configured)
if (process.env.WBO_E2E_SUITE) {
    const suite = process.env.WBO_E2E_SUITE;
    const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
    const { createMockStServer } = await load('mock-server.mjs');
    const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
    const { createDefaultSeed, makeBook, makeEntry } = await import('./entry-groups-fixtures.mjs');
    const { getServerState, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
    const world = '方案测试书';

    for (const device of ['desktop', 'mobile']) {
        test(`${device}: named switch presets have a separate page, compact diff and nearby undo`, async () => {
            const server = createMockStServer();
            const baseUrl = await server.start();
            let cdp;
            try {
                cdp = await launchEdgeCdp();
                await resetAndBoot(cdp, baseUrl, { viewport: device === 'mobile' ? { ...VIEWPORTS.mobile, width: 320, height: 640 } : VIEWPORTS.desktop,
                    seed: createDefaultSeed({ characters: [], selected_world_info: [],
                        worldbooks: { [world]: makeBook([makeEntry(0, { comment: '基础资料', content: '正文保留' }),
                            makeEntry(1, { comment: '支线资料', disable: true }), makeEntry(2, { comment: '新资料' })]) },
                        pluginSettings: { autoScanNewCharacters: false },
                        extraPluginSettingsKey: { worldbook_entry_groups: { books: { [world]: {
                            togglePresets: [{ id: 'p1', name: '支线方案', states: { 0: true, 1: false, 99: false } }],
                        } } } },
                    }) });
                await cdp.evalFn((worldName) => window.dispatchEvent(new CustomEvent('weg:open-panel', { detail: { worldName } })), world);
                await waitForCondition(cdp, () => document.querySelector('#weg-body .weg-entry-row'));
                const frame = () => cdp.evalFn(() => { const r = document.querySelector('.weg-modal').getBoundingClientRect(); return [r.x, r.y, r.width, r.height, scrollY]; });
                const initial = await frame();
                assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-weg-page="presets"]'))), true, 'switch plans need their own page');
                assert.equal(await cdp.evalFn(() => getComputedStyle(document.getElementById('weg-save-bar')).display), 'none');
                const before = await getServerState(baseUrl);
                await cdp.clickSelector('[data-weg-page="presets"]');
                assert.deepEqual(await frame(), initial);
                assert.equal(await cdp.evalFn(() => document.getElementById('weg-body').hidden), true);
                assert.match(await cdp.evalFn(() => document.getElementById('weg-save-bar').textContent), /我的方案/);
                await cdp.clickSelector('[data-weg-preset-action="apply"][data-preset-id="p1"]');
                await waitForCondition(cdp, () => document.querySelector('#weg-preset-result [data-weg-preset-action="undo"]:not(:disabled)'));
                const result = await cdp.evalFn(() => ({ text: document.getElementById('weg-preset-result').textContent,
                    expanded: document.querySelector('#weg-preset-result details').open,
                    undo: document.querySelector('#weg-preset-result [data-weg-preset-action="undo"]').textContent.trim() }));
                assert.match(result.text, /开启 1 条.*关闭 1 条/s);
                assert.equal(result.expanded, false, 'do not dump a long list by default');
                assert.equal(result.undo, '撤回切换');
                writeFileSync(resolve(tmpdir(), `wbo-toggle-presets-${device}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
                await cdp.clickSelector('#weg-preset-result details summary');
                assert.match(await cdp.evalFn(() => document.querySelector('#weg-preset-result [data-weg-change-list]').textContent), /支线资料/);
                await cdp.clickSelector('[data-weg-change-filter="disabled"]');
                assert.match(await cdp.evalFn(() => document.querySelector('#weg-preset-result [data-weg-change-list]').textContent), /基础资料/);
                const applied = await getServerState(baseUrl);
                assert.equal(applied.worldbooks[world].entries[0].disable, true);
                assert.equal(applied.worldbooks[world].entries[1].disable, false);
                assert.deepEqual(applied.worldbooks[world].entries[2], before.worldbooks[world].entries[2], 'new entries not in snapshot stay untouched');
                assert.equal(applied.worldbooks[world].entries[0].content, '正文保留');
                await cdp.clickSelector('#weg-preset-result [data-weg-preset-action="undo"]');
                await waitForCondition(cdp, () => document.getElementById('weg-preset-result').textContent.includes('已撤回'));
                assert.deepEqual((await getServerState(baseUrl)).worldbooks, before.worldbooks);
                assert.deepEqual(await frame(), initial);
                const overflow = await cdp.evalFn(() => [...document.querySelectorAll('.weg-preset-card, .weg-preset-actions, .weg-page-tabs')]
                    .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className));
                assert.deepEqual(overflow, []);
                await cdp.evalFn(() => {
                    const input = document.getElementById('weg-preset-name'); input.value = '我的日常'; input.dispatchEvent(new Event('input', { bubbles: true }));
                });
                const edits = (await getServerState(baseUrl)).metrics.worldEditCalls.length;
                await cdp.clickSelector('[data-weg-preset-action="save-new"]');
                await waitForCondition(cdp, () => document.querySelectorAll('[data-weg-preset-action="apply"]').length === 2);
                const saved = await cdp.evalFn((name) => SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books[name].togglePresets, world);
                assert.equal(saved[1].name, '我的日常');
                assert.deepEqual(saved[1].states, { 0: false, 1: true, 2: false });
                assert.equal(JSON.stringify(saved).includes('正文保留'), false);
                assert.equal((await getServerState(baseUrl)).metrics.worldEditCalls.length, edits, 'saving a preset never rewrites the book');
                await cdp.clickSelector('[data-weg-page="entries"]');
                assert.equal(await cdp.evalFn(() => document.getElementById('weg-body').hidden), false);
                assert.deepEqual(await frame(), initial);
                assert.deepEqual(cdp.getErrors().runtimeErrors, []);
            } finally { await cdp?.close(); await server.stop(); }
        });
    }

    test('switch backup survives repeated actions and reload; restoring it can itself be undone', async () => {
        const server = createMockStServer();
        const baseUrl = await server.start();
        let cdp;
        try {
            cdp = await launchEdgeCdp();
            const seed = createDefaultSeed({ characters: [], selected_world_info: [],
                worldbooks: { [world]: makeBook([makeEntry(0), makeEntry(1, { disable: true })]) },
                pluginSettings: { autoScanNewCharacters: false },
                extraPluginSettingsKey: { worldbook_entry_groups: { books: { [world]: { togglePresets: [
                    { id: 'off', name: '全部关闭', states: { 0: true, 1: true } },
                    { id: 'on', name: '全部开启', states: { 0: false, 1: false } },
                ] } } } },
            });
            await resetAndBoot(cdp, baseUrl, { viewport: VIEWPORTS.desktop, seed });
            const open = async () => {
                await cdp.evalFn(name => window.dispatchEvent(new CustomEvent('weg:open-panel', { detail: { worldName: name } })), world);
                await waitForCondition(cdp, () => document.querySelector('#weg-body .weg-entry-row'));
                await cdp.clickSelector('[data-weg-page="presets"]');
            };
            await open();
            const states = async () => Object.values((await getServerState(baseUrl)).worldbooks[world].entries).map(entry => entry.disable);
            const backup = () => cdp.evalFn(name => structuredClone(SillyTavern.getContext().extensionSettings.worldbook_entry_groups.books[name].toggleBackup), world);
            const apply = async id => {
                await cdp.clickSelector(`[data-weg-preset-action="apply"][data-preset-id="${id}"]`);
                await waitForCondition(cdp, () => !!document.querySelector('#weg-preset-result') && !document.querySelector('[data-weg-preset-action="apply"]').disabled);
            };
            await apply('off');
            const original = await backup();
            assert.deepEqual(original.states, { 0: false, 1: true });
            await apply('on');
            assert.deepEqual(await backup(), original, 'later actions cannot overwrite the original backup');
            const undoCount = await cdp.evalFn(() => document.querySelector('[data-undo-count]').dataset.undoCount);
            await apply('on');
            assert.equal(await cdp.evalFn(() => document.querySelector('[data-undo-count]').dataset.undoCount), undoCount, 'a no-op is not another undo step');
            await cdp.clickSelector('[data-weg-preset-action="restore-backup"]');
            await waitForCondition(cdp, () => !document.querySelector('[data-weg-preset-action="restore-backup"]').disabled);
            assert.deepEqual(await states(), [false, true]);
            await cdp.clickSelector('#weg-preset-result [data-weg-preset-action="undo"]');
            await waitForCondition(cdp, () => document.getElementById('weg-preset-result').textContent.includes('已撤回'));
            assert.deepEqual(await states(), [false, false]);
            assert.deepEqual(await backup(), original);
            const restored = { ...seed, extension_settings: await cdp.evalFn(() => structuredClone(SillyTavern.getContext().extensionSettings)),
                worldbooks: (await getServerState(baseUrl)).worldbooks };
            await resetAndBoot(cdp, baseUrl, { viewport: VIEWPORTS.desktop, seed: restored });
            await open();
            assert.deepEqual(await backup(), original, 'restarting does not lose the backup');
            await cdp.clickSelector('[data-weg-preset-action="restore-backup"]');
            await waitForCondition(cdp, () => !document.querySelector('[data-weg-preset-action="restore-backup"]').disabled);
            assert.deepEqual(await states(), [false, true]);
            assert.deepEqual(cdp.getErrors().runtimeErrors, []);
        } finally { await cdp?.close(); await server.stop(); }
    });
}
