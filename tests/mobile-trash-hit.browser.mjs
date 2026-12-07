import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { before, after } from 'node:test';
const suite = process.env.WBO_E2E_SUITE;
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await load('fixtures.mjs');
const { chromium } = await import(pathToFileURL(process.env.WBO_PLAYWRIGHT_MODULE).href);
let browser;
before(async () => { browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-extensions'] }); });
after(async () => { await browser?.close(); });
async function withPanel(viewport, run) {
    const groups = Array.from({ length: 12 }, (_, i) => ({ id: `fixture-${i}`, name: `Fixture group ${i}`, color: '#658799', collapsed: true }));
    const worldbooks = Object.fromEntries(groups.map((g, i) => [`fixture-book-${i}`, makeBook([makeEntry(0, { comment: 'fixture-entry' })])]));
    const server = createMockStServer(createDefaultSeed({ characters: [], selected_world_info: [], worldbooks,
        pluginSettings: { autoScanNewCharacters: false, groups, assignments: Object.fromEntries(groups.map((g, i) => [`fixture-book-${i}`, g.id])) } }));
    const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
    const errors = [];
    try {
        const base = await server.start();
        await context.addInitScript(() => { globalThis.__nativeConfirm = globalThis.confirm; });
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(base);
        await page.locator('#wbo-wand-entry').waitFor({ state: 'attached' });
        await page.locator('#extensionsMenuButton').tap();
        await page.locator('#wbo-wand-entry').tap();
        await page.evaluate(() => { globalThis.confirm = globalThis.__nativeConfirm; });
        await run(page, server);
        assert.deepEqual(errors, []);
    } finally { await context.close(); await server.stop(); }
}
async function tapHit(page, selector) {
    const locator = page.locator(selector).first();
    await locator.scrollIntoViewIfNeeded();
    const hit = await locator.evaluate(el => {
        const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
        const target = document.elementFromPoint(x, y);
        return { x, y, box: r.toJSON(), hit: el === target || el.contains(target), target: target?.outerHTML.slice(0, 220) };
    });
    assert.ok(hit.hit, JSON.stringify(hit));
    await page.touchscreen.tap(hit.x, hit.y);
}
async function expectConfirm(page, selector) {
    const dialog = page.waitForEvent('dialog');
    page.once('dialog', shown => shown.dismiss());
    await tapHit(page, selector);
    assert.equal((await dialog).type(), 'confirm');
}
for (const width of [360, 390]) {
    test(`Android ${width}: upper/lower group trash, SVG icons and entry trash receive real touch`, async () => {
        await withPanel({ width, height: 762 }, async (page, server) => {
            for (const group of [0, 11]) {
                const selector = `[data-action="delete-group"][data-group-id="fixture-${group}"]`;
                await expectConfirm(page, selector);
                await page.locator(selector).evaluate(el => {
                    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                    svg.setAttribute('width', '14'); svg.setAttribute('height', '14');
                    svg.innerHTML = '<path d="M1 1h12v12H1z" />';
                    el.replaceChildren(svg);
                });
                await expectConfirm(page, selector);
            }
            await tapHit(page, '[data-action="toggle-group-collapse"][data-group-id="fixture-11"]');
            await tapHit(page, '.wbo-book-item[data-book="fixture-book-11"] .wbo-book-main');
            await tapHit(page, '[data-acc-toggle]');
            await expectConfirm(page, '[data-acc-delete]');
            assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
            assert.equal(server.getStateSnapshot().metrics.worldDeleteCalls.length, 0);
        });
    });
}

async function longPress(page, ending) {
    const source = page.locator('[data-action="toggle-group-collapse"][data-group-id="fixture-0"]');
    await source.scrollIntoViewIfNeeded();
    const box = await source.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    try {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2, id: 7 }] });
        await page.locator('.wbo-group.is-dragging').waitFor({ state: 'attached' });
        await cdp.send('Input.dispatchTouchEvent', { type: ending, touchPoints: [] });
        await page.locator('.wbo-group.is-dragging').waitFor({ state: 'detached' });
    } finally { await cdp.detach(); }
}
for (const width of [360, 390]) {
    for (const ending of ['touchCancel', 'touchEnd']) {
        test(`Android ${width}: ${ending} after long press preserves trash, settings and more taps`, async () => {
            await withPanel({ width, height: 762 }, async (page, server) => {
                const group = '[data-action="toggle-group-collapse"][data-group-id="fixture-0"]';
                const groupState = () => page.locator(group).evaluate(el => el.outerHTML);
                const before = await groupState();
                await longPress(page, ending);
                assert.equal(await groupState(), before, 'release must not toggle the long-pressed group');
                await expectConfirm(page, '[data-action="delete-group"][data-group-id="fixture-0"]');
                await longPress(page, ending);
                await tapHit(page, '[data-action="open-settings-modal"]');
                const settings = page.locator('#wbo-submodal-overlay .wbo-modal');
                await settings.waitFor({ state: 'visible' });
                await settings.locator('.wbo-modal-close').tap();
                await longPress(page, ending);
                await tapHit(page, group);
                await tapHit(page, '.wbo-book-item[data-book="fixture-book-0"] [data-action="book-more-menu"]');
                await page.locator('.wbo-book-more-popover').waitFor({ state: 'visible' });
                assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
                assert.equal(server.getStateSnapshot().metrics.worldDeleteCalls.length, 0);
            });
        });
    }
}