import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { before, after } from 'node:test';
const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await load('fixtures.mjs');
const { chromium } = await import(process.env.WBO_PLAYWRIGHT_MODULE
    ? pathToFileURL(resolve(process.env.WBO_PLAYWRIGHT_MODULE)).href : 'playwright');
let browser;
before(async () => { browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-extensions'] }); });
after(async () => { await browser?.close(); });
async function withPanel(run, viewport = { width: 360, height: 762 }) {
    const server = createMockStServer(createDefaultSeed({ characters: [], selected_world_info: [],
        worldbooks: { 'fixture-book': makeBook([makeEntry(0, { comment: 'fixture-entry' })]) },
        pluginSettings: { autoScanNewCharacters: false } }));
    const base = await server.start();
    const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
    const errors = [];
    try {
        await context.addInitScript(() => { globalThis.__testNativeConfirm = globalThis.confirm; });
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(base);
        await page.locator('#wbo-wand-entry').waitFor({ state: 'attached' });
        await reopen(page);
        await run(page, server);
        assert.deepEqual(errors, [], 'window actions must not throw when a host changes icons');
    } finally { await context.close(); await server.stop(); }
}
async function reopen(page) {
    await page.locator('#extensionsMenuButton').click();
    await page.locator('#wbo-wand-entry').click();
}
async function replaceIcon(button) {
    await button.evaluate(el => {
        const icon = el.querySelector('i');
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 16 16');
        svg.setAttribute('data-fa-i2svg', '');
        svg.innerHTML = '<path d="M1 1h14v14H1z" />';
        icon.replaceWith(svg);
    });
}
async function assertReachable(locator, viewport) {
    const state = await locator.evaluate(el => {
        const r = el.getBoundingClientRect();
        const header = el.querySelector('.wbo-modal-header-top');
        const h = header.getBoundingClientRect();
        const hit = document.elementFromPoint(h.x + h.width / 2, h.y + h.height / 2);
        return { box: r.toJSON(), hit: Boolean(hit && el.contains(hit)) };
    });
    assert.ok(state.box.width > 0 && state.box.height > 0, JSON.stringify(state));
    assert.ok(state.box.x >= -1 && state.box.y >= -1 && state.box.right <= viewport.width + 1
        && state.box.bottom <= viewport.height + 1 && state.hit, JSON.stringify(state));
}

test('Android 360: SVG-converted fullscreen icons do not break settings, maximize, or fixture deletion', async () => {
    await withPanel(async (page, server) => {
        const manager = page.locator('#wbo-manager-overlay .wbo-modal');
        const toggle = manager.locator('[data-wbo-fullscreen-btn="manager"]');
        const initial = await manager.boundingBox();
        await replaceIcon(toggle);
        await toggle.tap();
        assert.equal(await toggle.getAttribute('aria-label'), '还原窗口');
        await toggle.tap();
        assert.equal(await toggle.getAttribute('aria-label'), '最大化');
        assert.deepEqual(await manager.boundingBox(), initial);
        assert.equal(await manager.evaluate(el => {
            const header = el.querySelector('.wbo-modal-header-top');
            const content = el.querySelector('.wbo-mgr-header-tools, .wbo-book-item, .wbo-mgr-list');
            if (!header || !content) return false;
            const r = header.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return Boolean(hit && el.contains(hit)) && content.getClientRects().length > 0;
        }), true, 'maximize/restore must leave the manager header hittable and content visible');
        await page.locator('[data-action="open-settings-modal"]').tap();
        const settings = page.locator('#wbo-submodal-overlay .wbo-modal');
        await assertReachable(settings, { width: 360, height: 762 });
        assert.equal(await page.evaluate(() => {
            const modal = document.querySelector('#wbo-submodal-overlay .wbo-modal');
            const header = modal.querySelector('.wbo-modal-header-top');
            const r = header.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return Boolean(hit && modal.contains(hit));
        }), true, 'settings must not open behind the panel');
        const settingsToggle = settings.locator('[data-wbo-fullscreen-btn]');
        await replaceIcon(settingsToggle);
        await settingsToggle.tap();
        await settingsToggle.tap();
        await settings.locator('.wbo-modal-close').tap();
        await page.locator('.wbo-book-item .wbo-book-main').tap();
        await page.locator('[data-acc-toggle]').tap();
        await page.evaluate(() => { globalThis.confirm = globalThis.__testNativeConfirm; });
        page.once('dialog', d => d.dismiss());
        await page.locator('[data-acc-delete]').tap();
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
        page.once('dialog', d => d.accept());
        await page.locator('[data-acc-delete]').tap();
        await page.waitForFunction(() => !document.querySelector('[data-acc-toggle]'));
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 1);
        for (const accept of [false, true]) {
            await page.locator('[data-action="book-more-menu"]').first().tap();
            await page.locator('[data-more-act="delete-single-book"]').tap();
            await assertReachable(page.locator('#wbo-submodal-overlay .wbo-modal'), { width: 360, height: 762 });
            assert.equal(await page.evaluate(() => {
                const modal = document.querySelector('#wbo-submodal-overlay .wbo-modal');
                const button = document.querySelector('#wbo-confirm-del-btn');
                const r = button.getBoundingClientRect();
                const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                return Boolean(hit && modal.contains(hit));
            }), true, 'delete confirmation must not open behind the panel');
            assert.equal(server.getStateSnapshot().metrics.worldDeleteCalls.length, 0);
            await page.locator(accept ? '#wbo-confirm-del-btn' : '#wbo-cancel-btn').tap();
            await page.locator('#wbo-confirm-del-btn').waitFor({ state: 'detached' });
        }
        assert.equal(server.getStateSnapshot().metrics.worldDeleteCalls.length, 1);
    });
});

for (const viewport of [{ width: 360, height: 762 }, { width: 390, height: 844 }]) {
    test(`Android ${viewport.width}: reopening preserves a valid box but recovers an offscreen existing window`, async () => {
        await withPanel(async page => {
            const modal = page.locator('#wbo-manager-overlay .wbo-modal');
            const before = await modal.boundingBox();
            // Exercise reentry while the panel is already open; the real entry lies under its header.
            await page.locator('#wbo-wand-entry').dispatchEvent('click');
            assert.deepEqual(await modal.boundingBox(), before, 'do not reset valid user geometry');
            await modal.evaluate(el => { el.style.top = '-2000px'; });
            await reopen(page);
            await assertReachable(modal, viewport);
            await page.locator('[data-action="open-settings-modal"]').tap();
            await assertReachable(page.locator('#wbo-submodal-overlay .wbo-modal'), viewport);
        }, viewport);
    });
}


test('diagnostic CSS capabilities match the browser single-argument selector probe', async () => {
    await withPanel(async page => {
        const probe = await page.evaluate(async () => {
            const { detectDiagnosticEnv } = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter/diagnostics.js');
            return { reported: detectDiagnosticEnv().caps.has, actual: CSS.supports('selector(:has(*))') };
        });
        assert.equal(probe.reported, probe.actual, 'do not misdiagnose a modern browser as lacking :has');
    });
});

for (const viewport of [{ width: 360, height: 762 }, { width: 390, height: 844 }, { width: 1280, height: 860 }]) {
    test(`${viewport.width}: hidden legacy entry search sizing handler survives SVG conversion and a missing icon`, async () => {
        await withPanel(async page => {
            await page.evaluate(async () => {
                const { openEntrySearchModal } = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-search.js');
                openEntrySearchModal();
            });
            const modal = page.locator('.wbo-es-window');
            const toggle = modal.locator('[data-wbo-fullscreen-btn="entry-search"]');
            // WHY: this legacy control is hidden by production CSS; exercise its handler without pretending a user can tap it.
            assert.equal(await toggle.isVisible(), false);
            await replaceIcon(toggle);
            await toggle.evaluate(el => el.click());
            assert.equal(await modal.evaluate(el => el.classList.contains('is-es-compact')), true);
            assert.equal(await toggle.getAttribute('aria-label'), '恢复搜索窗口');
            assert.equal(await toggle.locator('svg path, i').count(), 1);
            await toggle.evaluate(el => el.replaceChildren());
            await toggle.evaluate(el => el.click());
            assert.equal(await modal.evaluate(el => el.classList.contains('is-es-compact')), false);
            assert.equal(await toggle.getAttribute('aria-label'), '缩小搜索窗口');
            assert.equal(await toggle.locator('svg path, i').count(), 1);
        }, viewport);
    });
}

test('Android 360: host mobile CSS cannot bury dialogs or collapse the maximized panel', async () => {
    await withPanel(async page => {
        // WHY: native mobile stylesheets pin dialog stacking with !important and can override our
        // fullscreen sizing; neither may make settings/delete look dead or the panel disappear.
        await page.addStyleTag({ content: `
            #wbo-manager-overlay { z-index: 999 !important; }
            .wbo-submodal-overlay { z-index: 1 !important; }
            .wbo-manager-modal.wbo-touch-window:not(.is-resized) { width: 0 !important; height: 0 !important; }
        ` });
        const manager = page.locator('#wbo-manager-overlay .wbo-modal');
        await page.locator('[data-action="open-settings-modal"]').tap();
        const settings = page.locator('#wbo-submodal-overlay .wbo-modal');
        await settings.waitFor({ state: 'visible' });
        await assertReachable(settings, { width: 360, height: 762 });
        assert.equal(await page.evaluate(() => {
            const managerZ = Number.parseInt(getComputedStyle(document.getElementById('wbo-manager-overlay')).zIndex, 10);
            const dialogZ = Number.parseInt(getComputedStyle(document.getElementById('wbo-submodal-overlay')).zIndex, 10);
            return dialogZ > managerZ;
        }), true, 'settings dialog must outrank the panel even when the host pins z-index');
        await settings.locator('.wbo-modal-close').tap();
        await settings.waitFor({ state: 'detached' });

        // Maximize relies on CSS for its box; a host rule that zeroes it must fall back to an
        // explicit visual-viewport box (not the smaller saved floating window).
        await manager.locator('[data-wbo-fullscreen-btn="manager"]').tap();
        await page.waitForTimeout(150);
        const box = await manager.boundingBox();
        assert.ok(box && box.width > 40 && box.height > 40, `maximize left no usable panel: ${JSON.stringify(box)}`);
        assert.ok(box.width >= 360 - 24 && box.height >= 762 - 24,
            `maximize must pin a full visual-viewport box before falling back: ${JSON.stringify(box)}`);
        await assertReachable(manager, { width: 360, height: 762 });
        await page.locator('[data-action="open-settings-modal"]').tap();
        await assertReachable(page.locator('#wbo-submodal-overlay .wbo-modal'), { width: 360, height: 762 });
    });
});
