import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STYLE_SHEETS, LIQUID_STYLE_SHEETS } from '../src/style-manifest.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.env.CHROMIUM_PATH || process.env.WBO_CHROMIUM || ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync);
const base = 'http://wbo-r21.test';
const contentType = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const book = (content, comment = 'Rule') => ({ entries: {
    0: { uid: 0, comment, content, key: ['keyword'], disable: false, depth: 4, order: 10 },
    1: { uid: 1, comment: 'Common', content: content + ' secondary', key: ['another'], disable: false, depth: 2, order: 20 },
} });
const namesForFixture = () => {
    const books = {};
    for (let i = 0; i < 100; i++) {
        books['Group ' + i] = book('unique body ' + i);
        books['Group ' + i + ' copy'] = book('unique body ' + i);
    }
    books['Bound'] = book('shared bound body');
    books['Bound keep'] = book('shared bound body');
    for (let i = 0; i < 3; i++) books['Related ' + i] = book('shared for related', 'Comment ' + i);
    const characters = Array.from({ length: 65 }, (_, i) => ({
        avatar: 'card-' + i + '.png', name: 'Fixture role', date_added: Date.UTC(2025, 0, 1 + i),
        data: { name: 'Fixture role', extensions: { world: 'Bound' } },
    }));
    return { books, characters };
};

async function fixture(run, { mobile = true, holdChats = false } = {}) {
    const { books, characters } = namesForFixture();
    const browser = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'] });
    const page = await browser.newPage(mobile
        ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1' }
        : { viewport: { width: 1280, height: 900 } });
    const errors = [], chatRequests = [];
    let releaseChats;
    const chatGate = new Promise(resolve => { releaseChats = resolve; });
    page.on('pageerror', e => errors.push(e.message));
    await page.route(base + '/**', async route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/') {
            return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
                [...STYLE_SHEETS, ...LIQUID_STYLE_SHEETS].map(s => '<link rel="stylesheet" href="/' + s + '">').join('') + '<body></body>' });
        }
        if (pathname === '/api/worldinfo/get') {
            const { name } = route.request().postDataJSON();
            return route.fulfill({ json: books[name] || { entries: {} }, status: books[name] ? 200 : 404 });
        }
        if (pathname === '/api/characters/chats') {
            chatRequests.push(route.request().postDataJSON().avatar_url);
            if (holdChats) await chatGate;
            return route.fulfill({ json: [] }).catch(() => {});
        }
        if (pathname.startsWith('/api/')) return route.fulfill({ json: {} });
        const path = resolve(ROOT, '.' + pathname);
        if (!path.startsWith(ROOT + '/')) return route.abort();
        try { return route.fulfill({ contentType: contentType[extname(path)] || 'application/octet-stream', body: await readFile(path) }); }
        catch { return route.fulfill({ status: 404, body: '' }); }
    });
    try {
        await page.goto(base);
        await page.evaluate(async ({ names, characters }) => {
            const { normalizeSettings } = await import('/src/core/settings.js');
            const { bindPanelCallbacks } = await import('/src/panel-window.js');
            const settings = normalizeSettings({});
            const context = {
                getWorldInfoNames: () => names, characters, characterId: -1,
                extensionSettings: { worldbook_organizer: settings },
                getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
                saveSettingsDebounced() {},
            };
            window.SillyTavern = { getContext: () => context };
            bindPanelCallbacks({
                getState: () => ({ settings, classification: { byName: new Map(names.map(name => [name, {}])), charCount: 1 }, worldNames: names }),
                onMutation: async () => {}, onRescan: async () => {},
            });
        }, { names: Object.keys(books), characters });
        await run(page, { chatRequests, releaseChats });
        assert.deepEqual(errors, [], 'no unhandled browser runtime errors');
    } finally { releaseChats(); await browser.close(); }
}

async function openAndScan(page) {
    await page.evaluate(async () => {
        const { openWorldbookDedupModal } = await import('/src/panel-dedup.js');
        window.dedupHandle = openWorldbookDedupModal({ stack: true });
        window.dedupHandle.modal.querySelector('[data-dedup-start]').click();
    });
    await page.locator('[data-dedup-auto-select]').waitFor({ timeout: 40000 });
}
const pick = (page, val) => page.evaluate(value => {
    const checkbox = [...window.dedupHandle.modal.querySelectorAll('[data-dedup-del-check]')].find(row => row.value === value);
    if (!checkbox) throw Error('Cannot find book ' + value);
    checkbox.click();
}, val);
const bookSelection = page => page.locator('.wbo-dedup-modal [data-dedup-selected-count]').textContent();
const branch = (page, value) => page.evaluate(value => document.querySelector('input[name="wbo-dedup-delete-plan"][value="' + value + '"]').click(), value);

test('W1a real Chromium: large selection is indexed, repeated book rows sync, footer height stays fixed', { timeout: 90000 }, async () => fixture(async page => {
    await openAndScan(page);
    const metrics = await page.evaluate(() => {
        const root = window.dedupHandle.modal.querySelector('[data-dedup-root]');
        const body = root.querySelector('.wbo-dedup-body');
        const rows = [...root.querySelectorAll('[data-dedup-del-check]')];
        const checkbox = rows.find(cb => cb.value === 'Bound');
        const original = root.querySelectorAll;
        let fullScans = 0;
        root.querySelectorAll = function(selector, ...args) {
            if (selector === '[data-dedup-del-check]') fullScans++;
            return original.call(this, selector, ...args);
        };
        const before = body.getBoundingClientRect().height;
        const beforeNodes = root.querySelectorAll('*').length;
        const times = [];
        const heights = [];
        for (let i = 0; i < 12; i++) {
            const start = performance.now();
            checkbox.click();
            times.push(performance.now() - start);
            heights.push(body.getBoundingClientRect().height);
        }
        root.querySelectorAll = original;
        return { rowCount: rows.length, before, heights, fullScans, beforeNodes, afterNodes: root.querySelectorAll('*').length, maxClickMs: Math.max(...times) };
    });
    console.log('W1a index/geometry', JSON.stringify(metrics));
    assert.ok(metrics.rowCount >= 200, 'large fixture actually rendered');
    assert.equal(metrics.fullScans, 0, 'ordinary checkbox change never rescans all checkbox DOM');
    assert.ok(metrics.heights.every(height => Math.abs(height - metrics.before) <= 0.5));
    assert.equal(metrics.beforeNodes, metrics.afterNodes);
    assert.ok(metrics.maxClickMs < 50, 'single event stays under a long-task threshold in Chromium');
    await page.locator('[data-dedup-cat="similar"]').click();
    const repeated = await page.evaluate(() => {
        const rows = [...window.dedupHandle.modal.querySelectorAll('[data-dedup-del-check]')];
        const name = rows.find(row => rows.filter(other => other.value === row.value).length > 1)?.value;
        if (!name) return null;
        const peers = rows.filter(row => row.value === name);
        peers[0].click();
        return { count: peers.length, checked: peers.every(row => row.checked) };
    });
    assert.ok(repeated && repeated.count > 1 && repeated.checked, 'duplicate book instances stay synchronized');
    assert.equal(await bookSelection(page), '1');
}));

test('W1a real Chromium: branch DOM only mounts on demand, selected state survives switching and five cancellations', { timeout: 90000 }, async () => fixture(async page => {
    await openAndScan(page);
    await pick(page, 'Bound');
    for (let i = 0; i < 5; i++) {
        await page.locator('[data-dedup-exec-del]').click();
        const dlg = page.locator('.wbo-dedup-delete-confirm-modal');
        await dlg.waitFor();
        assert.equal(await dlg.locator('[data-dedup-card-cleanup], [data-dedup-rebind-target]').count(), 0);
        await branch(page, 'cards');
        await page.waitForFunction(() => document.querySelectorAll('[data-dedup-card-cleanup]').length === 65);
        const card = dlg.locator('[data-dedup-card-cleanup][value="card-0.png"]');
        assert.equal(await card.isChecked(), true);
        await card.uncheck();
        assert.equal(await dlg.locator('#wbo-dedup-delete-card-chats').isChecked(), false);
        await branch(page, 'rebind');
        assert.equal(await dlg.locator('[data-dedup-card-cleanup]').count(), 0);
        await page.waitForFunction(() => document.querySelectorAll('[data-dedup-rebind-target]').length === 65);
        await branch(page, 'cards');
        await page.waitForFunction(() => document.querySelectorAll('[data-dedup-card-cleanup]').length === 65);
        assert.equal(await card.isChecked(), false, 'user explicitly unchecked this avatar');
        assert.equal(await dlg.locator('[data-dedup-rebind-target]').count(), 0);
        await dlg.locator('[data-dedup-cancel-delete]').click();
        assert.equal(await dlg.count(), 0);
        assert.equal(await bookSelection(page), '1');
    }
}));

test('W1a real Chromium: closing shared cleanup discards a late response, serial low-memory request', { timeout: 30000 }, async () => fixture(async (page, { chatRequests, releaseChats }) => {
    await page.evaluate(async () => {
        const { openScanAndImportModal } = await import('/src/panel-scan-view.js');
        openScanAndImportModal({ initialTab: 'shared' });
    });
    await page.locator('[data-cleanup-shared]').click();
    await page.locator('.wbo-card-cleanup').waitFor();
    for (let i = 0; i < 40 && chatRequests.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(chatRequests.length, 1);
    await page.locator('[data-cleanup-cancel]').click();
    releaseChats();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.wbo-card-cleanup').count(), 0);
    assert.equal(chatRequests.length, 1, 'abort must not schedule the next avatar');
}, { mobile: true, holdChats: true }));

test('W1a real Chromium: old-card review mounts detailed confirmation lazily and restores reviewed selection on cancel', { timeout: 40000 }, async () => fixture(async page => {
    await page.evaluate(async () => {
        const { openScanAndImportModal } = await import('/src/panel-scan-view.js');
        openScanAndImportModal({ initialTab: 'shared' });
    });
    await page.locator('[data-cleanup-shared]').click();
    const cleanup = page.locator('.wbo-card-cleanup');
    await page.waitForFunction(() => document.querySelectorAll('[data-cleanup-avatar]').length === 65 && !document.querySelector('[data-cleanup-delete]')?.disabled);
    const card = cleanup.locator('[data-cleanup-avatar="card-0.png"]');
    assert.equal(await card.isChecked(), true);
    await card.uncheck();
    assert.equal(await cleanup.locator('[data-delete-chats]').isChecked(), false);
    await cleanup.locator('[data-cleanup-delete]').click();
    const confirm = page.locator('[data-cleanup-reviewed]');
    await confirm.waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-wbo-confirm-ok]')?.disabled);
    assert.equal(await confirm.locator('li').count(), 63);
    await page.locator('[data-wbo-confirm-cancel]').click();
    assert.equal(await confirm.count(), 0);
    assert.equal(await card.isChecked(), false);
    assert.equal(await cleanup.locator('[data-delete-chats]').isChecked(), false);
    await cleanup.locator('[data-cleanup-cancel]').click();
    assert.equal(await cleanup.count(), 0);
}));

// This scenario deliberately uses the actual shared panel-window implementation.
// W1a-C alone cannot provide the D-owned API; run after D commit is integrated.
test('W1a C+D real Chromium: explicit parent suspension, nested close and scroll restore', { timeout: 90000 }, async () => fixture(async page => {
    await openAndScan(page);
    await pick(page, 'Bound');
    await page.evaluate(() => { window.dedupHandle.modal.querySelector('.wbo-dedup-body').scrollTop = 120; });
    const before = await page.evaluate(() => window.dedupHandle.modal.querySelector('.wbo-dedup-body').scrollTop);
    await page.locator('[data-dedup-exec-del]').click();
    const dlg = page.locator('.wbo-dedup-delete-confirm-modal');
    await dlg.waitFor();
    const parent = await page.evaluate(() => ({
        display: getComputedStyle(window.dedupHandle.overlay).display,
        hidden: window.dedupHandle.overlay.getAttribute('aria-hidden'),
    }));
    assert.equal(parent.hidden, 'true', 'D must honor suspendParentOverlay passed by C');
    assert.equal(parent.display, 'none');
    await page.evaluate(async () => {
        const { createSubModal } = await import('/src/panel-window.js');
        const parentOverlay = document.querySelector('.wbo-dedup-delete-confirm-modal').parentElement;
        window.nestedW1a = createSubModal('Nested test', '<p>fixture</p>', {
            stack: true, parentOverlay, suspendParentOverlay: parentOverlay,
        });
    });
    await page.evaluate(async () => {
        const { closeSubModal } = await import('/src/panel-window.js');
        closeSubModal({ overlay: window.nestedW1a.overlay });
        closeSubModal({ overlay: window.nestedW1a.overlay });
    });
    assert.equal(await page.evaluate(() => window.dedupHandle.overlay.getAttribute('aria-hidden')), 'true', 'closing nested child must not restore dedup under confirmation');
    await dlg.locator('[data-dedup-cancel-delete]').click();
    const after = await page.evaluate(() => ({
        hidden: window.dedupHandle.overlay.getAttribute('aria-hidden'),
        display: getComputedStyle(window.dedupHandle.overlay).display,
        top: window.dedupHandle.modal.querySelector('.wbo-dedup-body').scrollTop,
    }));
    assert.notEqual(after.hidden, 'true');
    assert.notEqual(after.display, 'none');
    assert.ok(Math.abs(before - after.top) <= 1);
}));
