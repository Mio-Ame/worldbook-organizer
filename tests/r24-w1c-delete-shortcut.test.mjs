import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { classifyWorldbooks, installMockNativeFilterDom, normalizeSettings } from './core-prelude.mjs';
import {
    BOOK_MORE_ACTIONS,
    DEFAULT_SETTINGS,
    MANAGER_BOOK_SHORTCUTS,
    MAX_MANAGER_BOOK_SHORTCUTS,
    isBookRowShortcutAction,
} from '../src/core/settings.js';
import { exportConfigData, importConfigData } from '../src/core/entries.js';
import { bindPanelCallbacks, disposePopoverGlobalListeners } from '../src/panel-window.js';
import { openSettingsModal } from '../src/panel-settings.js';
import * as manager from '../src/panel-manager.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function findBrowserBin() {
    const candidates = [
        process.env.WBO_CHROME_PATH,
        process.env.CHROME_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        '/usr/bin/chromium',
        '/usr/bin/google-chrome',
    ].filter(Boolean);
    return candidates.find((bin) => fs.existsSync(bin)) || null;
}

function setupManagerFixture(t, settingsOverrides = {}) {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    const settings = normalizeSettings({
        autoScanNewCharacters: false,
        groups: [{ id: 'g1', name: 'Fixture Group', collapsed: false }],
        assignments: { BookA: 'g1', BookB: 'g1' },
        ...settingsOverrides,
    });
    const cls = classifyWorldbooks({ worldNames: ['BookA', 'BookB'], settings, bindingMap: new Map() });
    const state = { settings, classification: cls, worldNames: ['BookA', 'BookB'], bindingMap: new Map() };
    const mutations = [];
    bindPanelCallbacks({
        getState: () => state,
        onMutation: async (opts) => {
            mutations.push(opts || {});
            manager.renderManagerGroupsListOnly();
        },
        getHostWorldNames: () => ['BookA', 'BookB'],
    });
    t.after(() => {
        manager.closeManagerModal();
        disposePopoverGlobalListeners();
        bindPanelCallbacks(null);
        dom.restore();
    });
    manager.openManagerModal();
    const modal = dom.doc.querySelector('.wbo-manager-modal');
    assert.ok(modal, 'manager modal must mount');
    return { dom, settings, state, modal, mutations };
}

test('R24-35 settings & normalization: delete-single-book is pinnable in managerBookShortcuts (max 3), off by default, and preserves legacy constraints', () => {
    assert.deepEqual(DEFAULT_SETTINGS.managerBookShortcuts, []);
    assert.equal(Object.hasOwn(MANAGER_BOOK_SHORTCUTS, 'delete-single-book'), false, 'legacy map stays unchanged for r18-w1-c5');
    assert.equal(isBookRowShortcutAction('delete-single-book'), true);
    assert.equal(BOOK_MORE_ACTIONS.find((a) => a.id === 'delete-single-book')?.pinnable, true);

    // Legacy singular managerBookShortcut still rejects delete-single-book (core-organize compatibility)
    const legacy = normalizeSettings({ managerBookShortcut: 'delete-single-book' });
    assert.equal(legacy.managerBookShortcut, '');
    assert.deepEqual(legacy.managerBookShortcuts, []);

    // Modern 3-slot array persists delete-single-book and enforces MAX_MANAGER_BOOK_SHORTCUTS (3)
    const capped = normalizeSettings({
        managerBookShortcuts: ['edit-book', 'move-group', 'delete-single-book', 'export-single-book'],
    });
    assert.equal(MAX_MANAGER_BOOK_SHORTCUTS, 3);
    assert.deepEqual(capped.managerBookShortcuts, ['edit-book', 'move-group', 'delete-single-book']);

    // Export / import round-trip preserves pinned delete-single-book
    const exported = exportConfigData(capped);
    const target = normalizeSettings({});
    const res = importConfigData(target, JSON.stringify(exported));
    assert.equal(res.ok, true);
    assert.deepEqual(target.managerBookShortcuts, ['edit-book', 'move-group', 'delete-single-book']);
});

test('R24-35 manager UI: delete is not exposed by default, routes through confirmAndDeleteWorldbooks when pinned, dedups by live visibility, and respects batch mode', async (t) => {
    const { dom, settings, modal } = setupManagerFixture(t, { managerBookShortcuts: [] });

    // 1. Default state: no inline delete button;「…」menu contains delete-single-book
    const rowA = modal.querySelector('.wbo-book-row[data-book="BookA"]');
    assert.ok(rowA);
    assert.equal(rowA.querySelector('.wbo-book-delete-btn'), null);
    assert.equal(rowA.querySelector('[data-book-shortcut="delete-single-book"]'), null);
    rowA.querySelector('[data-action="book-more-menu"]').click();
    assert.ok(dom.doc.querySelector('.wbo-book-more-popover [data-more-act="delete-single-book"]'), 'default more menu shows delete');
    rowA.querySelector('[data-action="book-more-menu"]').click();

    // 2. Pin delete-single-book via real Settings UI (switch to organize tab) + enforce 3-item cap
    openSettingsModal();
    const settingsModal = dom.doc.querySelector('.wbo-settings-font-surface');
    assert.ok(settingsModal);
    settingsModal.querySelector('[data-settings-tab="organize"]')?.click();
    const pinBtn = (id) => settingsModal.querySelector(`[data-book-row-pin="${id}"]`);
    assert.ok(pinBtn('delete-single-book'), 'settings exposes pin toggle for delete-single-book');

    pinBtn('delete-single-book').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(settings.managerBookShortcuts, ['delete-single-book']);
    assert.equal(settings.managerBookShortcut, '', 'legacy singular field does not store delete-single-book');

    // Pin 2 more (total 3) then attempt 4th -> blocked at 3
    pinBtn('edit-book').click();
    pinBtn('move-group').click();
    pinBtn('export-single-book').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(settings.managerBookShortcuts, ['delete-single-book', 'edit-book', 'move-group']);
    settingsModal.querySelector('.wbo-modal-close')?.click();

    // 3. Row renders pinned delete shortcut; visible shortcut deduplicates delete + pinned actions out of「…」menu
    const updatedRowA = modal.querySelector('.wbo-book-row[data-book="BookA"]');
    const inlineDel = updatedRowA.querySelector('[data-book-shortcut="delete-single-book"]');
    assert.ok(inlineDel, 'pinned delete shortcut renders inline');
    assert.ok(inlineDel.classList.contains('wbo-book-shortcut'));
    assert.ok(inlineDel.classList.contains('wbo-icon-danger'));
    assert.equal(inlineDel.getAttribute('data-action'), 'book-shortcut');
    inlineDel.offsetWidth = 28;
    const inlineEdit = updatedRowA.querySelector('[data-book-shortcut="edit-book"]');
    const inlineMove = updatedRowA.querySelector('[data-book-shortcut="move-group"]');
    inlineEdit.offsetWidth = 28;
    inlineMove.offsetWidth = 28;

    updatedRowA.querySelector('[data-action="book-more-menu"]').click();
    assert.equal(dom.doc.querySelector('.wbo-book-more-popover [data-more-act="delete-single-book"]'), null, 'visible pinned delete deduped from more menu');
    assert.equal(dom.doc.querySelector('.wbo-book-more-popover [data-more-act="edit-book"]'), null, 'visible pinned edit deduped from more menu');
    assert.ok(dom.doc.querySelector('.wbo-book-more-popover [data-more-act="export-single-book"]'), 'unpinned actions remain in more menu');
    updatedRowA.querySelector('[data-action="book-more-menu"]').click();

    // 4. Live visibility check: if inline delete shortcut is hidden (offsetWidth = 0), menu restores delete-single-book
    inlineDel.offsetWidth = 0;
    updatedRowA.querySelector('[data-action="book-more-menu"]').click();
    assert.ok(dom.doc.querySelector('.wbo-book-more-popover [data-more-act="delete-single-book"]'), 'hidden inline shortcut restores menu delete');
    updatedRowA.querySelector('[data-action="book-more-menu"]').click();
    inlineDel.offsetWidth = 28;

    // 5. Clicking pinned delete shortcut routes through confirmAndDeleteWorldbooks (opens confirm dialog, never deletes without confirm)
    inlineDel.click();
    await new Promise((r) => setTimeout(r, 20));
    const confirmModal = dom.doc.querySelector('.wbo-del-confirm-modal');
    assert.ok(confirmModal, 'clicking pinned delete shortcut opens confirmAndDeleteWorldbooks dialog');
    assert.ok(confirmModal.querySelector('#wbo-confirm-del-btn'));
    confirmModal.querySelector('#wbo-cancel-btn')?.click();
    await new Promise((r) => setTimeout(r, 10));

    // 6. Batch mode: list gets .is-batch-mode and clicking shortcut selects row instead of opening delete confirmation
    modal.querySelector('#wbo-mgr-batch-btn').click();
    const listEl = modal.querySelector('#wbo-mgr-groups-list');
    assert.ok(listEl.classList.contains('is-batch-mode'));
    inlineDel.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dom.doc.querySelector('.wbo-del-confirm-modal'), null, 'batch mode suppresses delete shortcut execution');
    assert.ok(updatedRowA.classList.contains('is-batch-selected'), 'batch mode toggles row selection');
});

test('R24-35 Chromium CSS verification: pinned delete shortcut stays visible on mobile/desktop and hides under .is-batch-mode', { timeout: 60000 }, async () => {
    const bin = findBrowserBin();
    assert.ok(bin, 'Chromium/Edge binary required');
    const css = [
        fs.readFileSync(path.join(ROOT, 'styles/10-base-window.css'), 'utf8'),
        fs.readFileSync(path.join(ROOT, 'styles/20-manager-lists.css'), 'utf8'),
        fs.readFileSync(path.join(ROOT, 'styles/60-responsive-media.css'), 'utf8'),
        fs.readFileSync(path.join(ROOT, 'styles/70-accordion-editor.css'), 'utf8'),
    ].join('\n');

    const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head>
        <body>
          <div class="wbo-modal wbo-manager-modal wbo-theme-dark" data-wbo-layout-mode="flat" data-wbo-palette="classic">
            <div class="wbo-groups-list" id="wbo-mgr-groups-list">
              <div class="wbo-group" data-group-id="g1"><div class="wbo-group-body">
                <div class="wbo-book-item" data-book="BookA"><div class="wbo-book-row" data-book="BookA">
                  <div class="wbo-book-main"><span class="wbo-book-title">BookA</span></div>
                  <div class="wbo-book-actions">
                    <button type="button" class="wbo-icon-btn wbo-icon-danger wbo-book-shortcut" data-action="book-shortcut" data-book-shortcut="delete-single-book" id="pin-del">X</button>
                    <button type="button" class="wbo-icon-btn wbo-book-more-btn" data-action="book-more-menu" id="more-btn">...</button>
                  </div>
                </div></div>
              </div></div>
            </div>
          </div>
        </body></html>`);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r24-w1c-del-'));
    const debugPort = 22000 + Math.floor(Math.random() * 14000);
    const proc = spawn(bin, [
        '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${userDataDir}`,
        `http://127.0.0.1:${port}/`,
    ], { stdio: 'ignore' });

    let ws = null;
    try {
        let wsUrl = null;
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline && !wsUrl) {
            try {
                const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
                const list = await res.json();
                wsUrl = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl || null;
            } catch { /* retry */ }
            if (!wsUrl) await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(wsUrl, 'CDP endpoint available');
        ws = new WebSocket(wsUrl);
        await new Promise((resolve, reject) => {
            ws.addEventListener('open', resolve, { once: true });
            ws.addEventListener('error', reject, { once: true });
        });
        let seq = 0;
        const pending = new Map();
        ws.addEventListener('message', (ev) => {
            const msg = JSON.parse(String(ev.data));
            if (msg.id && pending.has(msg.id)) {
                const { resolve, reject } = pending.get(msg.id);
                pending.delete(msg.id);
                if (msg.error) reject(new Error(msg.error.message));
                else resolve(msg.result);
            }
        });
        const send = (method, params = {}) => new Promise((resolve, reject) => {
            const id = ++seq;
            pending.set(id, { resolve, reject });
            ws.send(JSON.stringify({ id, method, params }));
        });
        await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        const out = await send('Runtime.evaluate', {
            expression: `(() => {
                const list = document.getElementById('wbo-mgr-groups-list');
                const btn = document.getElementById('pin-del');
                const normalDisplay = getComputedStyle(btn).display;
                const normalWidth = btn.offsetWidth;
                list.classList.add('is-batch-mode');
                const batchDisplay = getComputedStyle(btn).display;
                const batchWidth = btn.offsetWidth;
                list.classList.remove('is-batch-mode');
                return { normalDisplay, normalWidth, batchDisplay, batchWidth };
            })()`,
            returnByValue: true,
        });
        const v = out.result.value;
        assert.notEqual(v.normalDisplay, 'none', `pinned delete shortcut visible on 390px mobile: ${JSON.stringify(v)}`);
        assert.ok(v.normalWidth > 0, `pinned delete shortcut has hit width: ${JSON.stringify(v)}`);
        assert.equal(v.batchDisplay, 'none', `batch mode hides pinned delete shortcut: ${JSON.stringify(v)}`);
        assert.equal(v.batchWidth, 0, `batch mode collapses shortcut width: ${JSON.stringify(v)}`);
    } finally {
        try { ws?.close(); } catch { /* ignore */ }
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
        await new Promise((r) => setTimeout(r, 150));
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
        await new Promise((r) => server.close(r));
    }
});
