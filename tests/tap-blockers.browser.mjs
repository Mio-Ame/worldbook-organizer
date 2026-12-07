import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { before, after } from 'node:test';
const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await load('fixtures.mjs');
const { chromium } = await import(process.env.WBO_PLAYWRIGHT_MODULE
    ? pathToFileURL(resolve(process.env.WBO_PLAYWRIGHT_MODULE)).href : 'playwright');

let browser;
before(async () => { browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-extensions'] }); });
after(async () => { await browser?.close(); });

const seed = () => createDefaultSeed({
    characters: [],
    selected_world_info: [],
    worldbooks: { '点击测试书': makeBook([makeEntry(0, { comment: '条目一' })]) },
    pluginSettings: {
        autoScanNewCharacters: false,
        groups: [{ id: 'g-a', name: '分组甲' }, { id: 'g-b', name: '分组乙' }],
        assignments: { '点击测试书': 'g-a' },
    },
});

async function openManager(page) {
    await page.locator('#extensionsMenuButton').click();
    await page.locator('#wbo-wand-entry').click();
    await page.locator('#wbo-manager-overlay .wbo-modal').waitFor({ state: 'visible' });
}

test('390: stale tap blockers are healed on reopen and rebuilt controls keep working', async () => {
    const server = createMockStServer(seed());
    const base = await server.start();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const errors = [];
    try {
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(base);
        await page.locator('#wbo-wand-entry').waitFor({ state: 'attached' });
        await openManager(page);
        const manager = page.locator('#wbo-manager-overlay .wbo-modal');
        const raised = await page.evaluate(() => {
            const overlay = document.getElementById('wbo-manager-overlay');
            const style = overlay.style;
            return { z: Number.parseInt(getComputedStyle(overlay).zIndex, 10),
                inline: style.getPropertyValue('z-index'), priority: style.getPropertyPriority('z-index') };
        });
        assert.ok(raised.z >= 10010 && raised.priority === 'important',
            `the panel must already be raised when it opens: ${JSON.stringify(raised)}`);

        // 1) an orphan transparent backdrop above the panel must not keep every button dead
        await page.evaluate(() => {
            const backdrop = document.createElement('div');
            backdrop.className = 'wbo-vis-backdrop';
            backdrop.id = 'wbo-stale-backdrop';
            document.body.append(backdrop);
        });
        assert.equal(await page.evaluate(() => Boolean(document.getElementById('wbo-stale-backdrop'))), true);
        // A real finger lands on the blocker itself; Playwright refuses to tap a covered control, so tap raw.
        await page.touchscreen.tap(360, 300);
        await page.waitForTimeout(80);
        assert.equal(await page.evaluate(() => Boolean(document.getElementById('wbo-stale-backdrop'))), false,
            'the blocking backdrop must be healed on the tap that hits it');

        // 1b) a popped-but-zero-size child still counts as dead (getClientRects stays 1 for 0x0)
        await page.evaluate(() => {
            const backdrop = document.createElement('div');
            backdrop.className = 'wbo-vis-backdrop';
            backdrop.id = 'wbo-stale-backdrop';
            const pop = document.createElement('div');
            pop.className = 'wbo-modal wbo-vis-popover';
            // Inline !important so the sheet's own width/height/padding cannot give it a real box.
            for (const [prop, value] of [['width', '0px'], ['height', '0px'], ['padding', '0px'],
                ['border', '0'], ['min-height', '0px'], ['max-height', '0px']]) {
                pop.style.setProperty(prop, value, 'important');
            }
            backdrop.append(pop);
            document.body.append(backdrop);
        });
        await page.touchscreen.tap(360, 300);
        await page.waitForTimeout(80);
        assert.equal(await page.evaluate(() => Boolean(document.getElementById('wbo-stale-backdrop'))), false,
            'a zero-size popover must not keep its full-screen backdrop alive');
        await page.locator('[data-action="open-settings-modal"]').tap();
        await page.locator('#wbo-submodal-overlay .wbo-modal').waitFor({ state: 'visible' });
        await page.locator('#wbo-submodal-overlay .wbo-modal .wbo-modal-close').tap();
        await page.locator('#wbo-submodal-overlay .wbo-modal').waitFor({ state: 'detached' });

        // 2) an invisible dialog layer that covers the panel is healed by the tap that hits it
        const addHiddenOverlay = () => page.evaluate(() => {
            const overlay = document.createElement('div');
            overlay.className = 'wbo-modal-overlay wbo-submodal-overlay';
            overlay.id = 'wbo-stale-overlay';
            const modal = document.createElement('div');
            modal.className = 'wbo-modal';
            modal.style.display = 'none';
            overlay.append(modal);
            document.body.append(overlay);
        });
        await addHiddenOverlay();
        await page.touchscreen.tap(360, 300);
        await page.waitForTimeout(80);
        assert.equal(await page.evaluate(() => Boolean(document.getElementById('wbo-stale-overlay'))), false,
            'a covering dialog with no visible modal must be healed on tap');

        // 3) the reopen sweep also removes such layers when they appear while the panel is closed
        const swept = await page.evaluate(async () => {
            const overlay = document.createElement('div');
            overlay.className = 'wbo-modal-overlay wbo-submodal-overlay';
            overlay.id = 'wbo-stale-overlay';
            const modal = document.createElement('div');
            modal.className = 'wbo-modal';
            modal.style.display = 'none';
            overlay.append(modal);
            document.body.append(overlay);
            const before = Boolean(document.getElementById('wbo-stale-overlay'));
            const { sweepStaleTapLayers } = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-window.js');
            sweepStaleTapLayers();
            return { before, after: Boolean(document.getElementById('wbo-stale-overlay')) };
        });
        assert.deepEqual(swept, { before: true, after: false }, 'the reopen sweep must drop invisible dialog layers');

        // 2) settings stays reachable after the healing pass
        await page.locator('[data-action="open-settings-modal"]').tap();
        await page.locator('#wbo-submodal-overlay .wbo-modal').waitFor({ state: 'visible' });
        await page.locator('#wbo-submodal-overlay .wbo-modal .wbo-modal-close').tap();
        await page.locator('#wbo-submodal-overlay .wbo-modal').waitFor({ state: 'detached' });

        // 3) fullscreen control survives a host that rebuilds the button's inner markup
        const full = manager.locator('[data-wbo-fullscreen-btn="manager"]');
        const beforeLabel = await full.getAttribute('aria-label');
        await full.evaluate(el => {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('viewBox', '0 0 16 16');
            svg.innerHTML = '<path d="M1 1h14v14H1z"/>';
            el.replaceChildren(svg);
        });
        await full.tap();
        assert.notEqual(await full.getAttribute('aria-label'), beforeLabel, 'maximize must still work after a rebuild');
        await full.tap();

        // 4) more-menu entries are delegated: rebuilding an item keeps it clickable
        await page.locator('.wbo-book-item [data-action="book-more-menu"]').first().tap();
        const pop = page.locator('.wbo-book-more-popover');
        await pop.waitFor({ state: 'visible' });
        await pop.locator('[data-more-act="rename-alias"]').evaluate(el => {
            const label = document.createElement('span');
            label.textContent = '重命名';
            el.replaceChildren(label);
        });
        await pop.locator('[data-more-act="rename-alias"] span').tap();
        const rename = page.locator('#wbo-submodal-overlay .wbo-modal');
        await rename.waitFor({ state: 'visible' });
        await rename.locator('#wbo-cancel-btn').tap();
        await rename.waitFor({ state: 'detached' });
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
        await server.stop();
    }
});
