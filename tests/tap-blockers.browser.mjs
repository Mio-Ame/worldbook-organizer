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

test('408: floating tool windows yield to manager on click while blocking dialogs stay on top', async () => {
    const server = createMockStServer(seed());
    const base = await server.start();
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const errors = [];
    try {
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(base);
        await page.locator('#wbo-wand-entry').waitFor({ state: 'attached' });
        await openManager(page);

        // Move manager left so both manager (left edge) and centered floating windows (right edge) stay clickable.
        const mgrTitle = await page.locator('#wbo-manager-overlay .wbo-modal-title').boundingBox();
        await page.mouse.move(mgrTitle.x + 20, mgrTitle.y + mgrTitle.height / 2);
        await page.mouse.down();
        await page.mouse.move(mgrTitle.x - 200, mgrTitle.y + mgrTitle.height / 2, { steps: 5 });
        await page.mouse.up();

        await page.locator('[data-action="open-settings-modal"]').click();
        const settings = page.locator('#wbo-submodal-overlay.wbo-floating-overlay .wbo-modal');
        await settings.waitFor({ state: 'visible' });

        const zPair = () => page.evaluate(() => {
            const mgr = document.getElementById('wbo-manager-overlay');
            const sub = document.getElementById('wbo-submodal-overlay');
            const stitch = document.querySelector('.wbo-stitch-modal')?.closest('.wbo-modal-overlay');
            return {
                mgr: mgr ? Number.parseInt(getComputedStyle(mgr).zIndex, 10) : 0,
                sub: sub ? Number.parseInt(getComputedStyle(sub).zIndex, 10) : 0,
                stitch: stitch ? Number.parseInt(getComputedStyle(stitch).zIndex, 10) : 0,
            };
        });
        const onOpen = await zPair();
        assert.ok(onOpen.sub > onOpen.mgr, `settings must open above manager: ${JSON.stringify(onOpen)}`);

        const mgrLeftSpot = await page.locator('#wbo-manager-overlay .wbo-modal').evaluate((el) => {
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left + 14), y: Math.round(r.top + 14) };
        });
        await page.mouse.click(mgrLeftSpot.x, mgrLeftSpot.y);
        const mgrRaised = await zPair();
        assert.ok(mgrRaised.mgr > mgrRaised.sub, `clicking manager must raise it above floating settings: ${JSON.stringify(mgrRaised)}`);

        const settingsRightSpot = await settings.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.right - 20), y: Math.round(r.top + r.height / 2) };
        });
        await page.mouse.click(settingsRightSpot.x, settingsRightSpot.y);
        const settingsRaised = await zPair();
        assert.ok(settingsRaised.sub > settingsRaised.mgr, `clicking floating settings must raise it back: ${JSON.stringify(settingsRaised)}`);
        await settings.locator('.wbo-modal-close').click();
        await settings.waitFor({ state: 'detached' });

        await page.locator('#wbo-mgr-stitch-btn').click();
        const stitchModal = page.locator('.wbo-stitch-modal');
        await stitchModal.waitFor({ state: 'visible' });
        const stitchOpen = await zPair();
        assert.ok(stitchOpen.stitch > stitchOpen.mgr, `stitch must open above manager: ${JSON.stringify(stitchOpen)}`);

        await page.mouse.click(mgrLeftSpot.x, mgrLeftSpot.y);
        const mgrOverStitch = await zPair();
        assert.ok(mgrOverStitch.mgr > mgrOverStitch.stitch, `clicking manager must raise it above floating stitch: ${JSON.stringify(mgrOverStitch)}`);

        // A true blocking dialog (without wbo-floating-overlay) must stay above both manager and floating stitch.
        await page.evaluate(async () => {
            const { createSubModal } = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-window.js');
            createSubModal('阻塞确认', '<button type="button" id="blk-ok">确定</button>', { stack: true });
        });
        await page.locator('#blk-ok').waitFor({ state: 'visible' });
        await page.evaluate(() => {
            document.querySelector('#wbo-manager-overlay .wbo-modal')
                ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            document.querySelector('.wbo-stitch-modal')
                ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        });
        const stackState = await page.evaluate(() => {
            const mgr = document.getElementById('wbo-manager-overlay');
            const stitch = document.querySelector('.wbo-stitch-modal')?.closest('.wbo-modal-overlay');
            const blkBtn = document.getElementById('blk-ok');
            const blkOverlay = blkBtn?.closest('.wbo-modal-overlay');
            const r = blkBtn.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return {
                mgrZ: Number.parseInt(getComputedStyle(mgr).zIndex, 10),
                stitchZ: Number.parseInt(getComputedStyle(stitch).zIndex, 10),
                blkZ: Number.parseInt(getComputedStyle(blkOverlay).zIndex, 10),
                hitOk: Boolean(hit && (hit === blkBtn || blkBtn.contains(hit))),
            };
        });
        assert.ok(stackState.blkZ > stackState.mgrZ && stackState.blkZ > stackState.stitchZ && stackState.hitOk,
            `blocking dialog must stay pinned above manager and floating tools: ${JSON.stringify(stackState)}`);
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
        await server.stop();
    }
});

test('408: sweeping or healing a zero-size more-menu dispatches wbo:popover-close and resets aria-expanded', async () => {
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

        const moreBtn = page.locator('.wbo-book-item [data-action="book-more-menu"]').first();
        const collapsePopover = () => page.evaluate(() => {
            const pop = document.querySelector('.wbo-book-more-popover');
            for (const [prop, value] of [['width', '0px'], ['height', '0px'], ['padding', '0px'],
                ['border', '0'], ['min-height', '0px'], ['max-height', '0px']]) {
                pop.style.setProperty(prop, value, 'important');
            }
        });

        await moreBtn.tap();
        await page.locator('.wbo-book-more-popover').waitFor({ state: 'visible' });
        assert.equal(await moreBtn.getAttribute('aria-expanded'), 'true');
        await collapsePopover();
        await page.evaluate(async () => {
            const { sweepStaleTapLayers } = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-window.js');
            sweepStaleTapLayers();
        });
        assert.equal(await page.locator('.wbo-vis-backdrop').count(), 0, 'sweepStaleTapLayers must remove 0x0 popover backdrop');
        assert.equal(await moreBtn.getAttribute('aria-expanded'), 'false', 'sweepStaleTapLayers must reset aria-expanded via wbo:popover-close');

        await moreBtn.tap();
        await page.locator('.wbo-book-more-popover').waitFor({ state: 'visible' });
        await collapsePopover();
        await page.touchscreen.tap(360, 300);
        await page.waitForTimeout(80);
        assert.equal(await page.locator('.wbo-vis-backdrop').count(), 0, 'healTapBlockerAt must remove 0x0 popover backdrop');
        assert.equal(await moreBtn.getAttribute('aria-expanded'), 'false', 'healTapBlockerAt must reset aria-expanded via wbo:popover-close');

        await moreBtn.tap();
        await page.locator('.wbo-book-more-popover').waitFor({ state: 'visible' });
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
        await server.stop();
    }
});

test('408: maximizeMobileWindow !important fallback updates on resize, clears on desktop, and rejects offscreen vv offset', async () => {
    const server = createMockStServer(seed());
    const base = await server.start();
    const context = await browser.newContext({ viewport: { width: 360, height: 762 }, isMobile: true, hasTouch: true });
    const errors = [];
    try {
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(base);
        await page.locator('#wbo-wand-entry').waitFor({ state: 'attached' });
        await openManager(page);

        const manager = page.locator('#wbo-manager-overlay .wbo-modal');
        await page.evaluate(() => {
            const style = document.createElement('style');
            style.id = 'hostile-max';
            style.textContent = '#wbo-manager-overlay .wbo-manager-modal.wbo-touch-window:not(.is-resized) { width: 0 !important; height: 0 !important; }';
            document.head.append(style);
        });
        await manager.locator('[data-wbo-fullscreen-btn="manager"]').tap();
        await page.waitForTimeout(100);
        const firstBox = await manager.boundingBox();
        const firstPinPriority = await manager.evaluate((el) => el.style.getPropertyPriority('width'));
        assert.equal(firstPinPriority, 'important', 'maximizeMobileWindow must trigger pinVisibleViewportBox when hostile CSS zeroes the box');
        assert.ok(firstBox && firstBox.width >= 336 && firstBox.width <= 350 && firstBox.height >= 738 && firstBox.height <= 754,
            `initial fallback box wrong: ${JSON.stringify(firstBox)}`);

        // Rotate / resize on mobile while maximize fallback is active: box must follow the new viewport.
        await page.setViewportSize({ width: 660, height: 360 });
        await page.waitForFunction(() => {
            const el = document.querySelector('#wbo-manager-overlay .wbo-modal');
            const r = el.getBoundingClientRect();
            return el.style.getPropertyPriority('width') === 'important'
                && r.width >= 630 && r.width <= 650 && r.height >= 330 && r.height <= 350;
        });

        // Switch to desktop (> 767px) without hostile CSS: dirty inline !important width/height/max-height must be gone.
        await page.evaluate(() => document.getElementById('hostile-max')?.remove());
        await page.setViewportSize({ width: 1280, height: 860 });
        await page.waitForFunction(() => {
            const el = document.querySelector('#wbo-manager-overlay .wbo-modal');
            return el && !el.classList.contains('wbo-touch-window') && el.getBoundingClientRect().width > 644;
        });
        const inlineProps = await manager.evaluate((el) => ({
            width: el.style.getPropertyValue('width'),
            height: el.style.getPropertyValue('height'),
            maxHeight: el.style.getPropertyValue('max-height'),
            widthPriority: el.style.getPropertyPriority('width'),
            rect: el.getBoundingClientRect().toJSON(),
        }));
        assert.equal(inlineProps.width, '');
        assert.equal(inlineProps.height, '');
        assert.equal(inlineProps.maxHeight, '');
        assert.equal(inlineProps.widthPriority, '');
        assert.ok(inlineProps.rect.width > 644 && inlineProps.rect.height > 360, JSON.stringify(inlineProps));

        // Symmetric check: if visualViewport.offsetLeft shifts the pinned box past vw - 1, fall back to restoreMobileWindow().
        await page.setViewportSize({ width: 360, height: 762 });
        await page.waitForFunction(() => {
            const el = document.querySelector('#wbo-manager-overlay .wbo-modal');
            return el && el.classList.contains('wbo-touch-window') && el.classList.contains('is-resized');
        });
        await page.evaluate(() => {
            const style = document.createElement('style');
            style.id = 'hostile-max';
            style.textContent = '#wbo-manager-overlay .wbo-manager-modal.wbo-touch-window:not(.is-resized) { width: 0 !important; height: 0 !important; }';
            document.head.append(style);
            Object.defineProperty(window, 'visualViewport', {
                configurable: true,
                value: {
                    width: 360, height: 762, offsetLeft: 400, offsetTop: 0,
                    addEventListener() {}, removeEventListener() {},
                },
            });
        });
        await manager.locator('[data-wbo-fullscreen-btn="manager"]').tap();
        await page.waitForTimeout(100);
        const fallbackState = await manager.evaluate((el) => ({
            isResized: el.classList.contains('is-resized'),
            rect: el.getBoundingClientRect().toJSON(),
        }));
        assert.equal(fallbackState.isResized, true, `offscreen pin must fall back to restoreMobileWindow: ${JSON.stringify(fallbackState)}`);
        assert.ok(fallbackState.rect.width >= 240 && fallbackState.rect.height >= 200
            && fallbackState.rect.left >= 0 && fallbackState.rect.right <= 360, JSON.stringify(fallbackState));
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
        await server.stop();
    }
});

test('408: transformed zero-height body uses viewport dvh/vh and createSubModal rescues collapsed submodals', async () => {
    const server = createMockStServer(seed());
    const base = await server.start();
    const context = await browser.newContext({ viewport: { width: 360, height: 762 }, isMobile: true, hasTouch: true });
    const errors = [];
    try {
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(base);
        await page.locator('#wbo-wand-entry').waitFor({ state: 'attached' });
        await openManager(page);

        // 1) Ancestor transform + 0-height body (the containing block for position:fixed!) must not collapse 100dvh submodals/fullscreen.
        await page.evaluate(() => {
            const style = document.createElement('style');
            style.id = 'hostile-body';
            style.textContent = 'body { transform: translateZ(0); height: 0 !important; min-height: 0 !important; }';
            document.head.append(style);
        });
        await page.locator('[data-action="open-settings-modal"]').tap();
        const settings = page.locator('#wbo-submodal-overlay .wbo-modal');
        await settings.waitFor({ state: 'visible' });
        const settingsRect = await settings.boundingBox();
        assert.ok(settingsRect && settingsRect.height >= 700, `settings collapsed under transformed 0-height body: ${JSON.stringify(settingsRect)}`);
        await settings.locator('.wbo-modal-close').tap();
        await settings.waitFor({ state: 'detached' });

        await page.locator('.wbo-book-item [data-action="book-more-menu"]').first().tap();
        await page.locator('.wbo-book-more-popover [data-more-act="delete-single-book"]').tap();
        const delModal = page.locator('#wbo-submodal-overlay .wbo-modal');
        await delModal.waitFor({ state: 'visible' });
        const delRect = await delModal.boundingBox();
        assert.ok(delRect && delRect.height >= 700, `delete confirm collapsed under transformed 0-height body: ${JSON.stringify(delRect)}`);
        await page.locator('#wbo-cancel-btn').tap();
        await delModal.waitFor({ state: 'detached' });

        const manager = page.locator('#wbo-manager-overlay .wbo-modal');
        await manager.locator('[data-wbo-fullscreen-btn="manager"]').tap();
        const maxRect = await manager.boundingBox();
        assert.ok(maxRect && maxRect.height >= 700, `maximized manager collapsed under transformed 0-height body: ${JSON.stringify(maxRect)}`);
        await manager.locator('[data-wbo-fullscreen-btn="manager"]').tap();
        await page.evaluate(() => document.getElementById('hostile-body')?.remove());

        // 2) Host rule zeroing #wbo-submodal-overlay .wbo-modal directly is rescued by createSubModal() pin & cleaned on resize.
        await page.evaluate(() => {
            const style = document.createElement('style');
            style.id = 'hostile-submodal';
            style.textContent = '#wbo-submodal-overlay .wbo-modal { width: 0 !important; height: 0 !important; }';
            document.head.append(style);
        });
        await page.locator('[data-action="open-settings-modal"]').tap();
        await settings.waitFor({ state: 'visible' });
        const pinnedSettings = await settings.boundingBox();
        const pinnedSettingsPriority = await settings.evaluate((el) => el.style.getPropertyPriority('width'));
        assert.equal(pinnedSettingsPriority, 'important', 'createSubModal must pin visible box when hostile CSS zeroes it');
        assert.ok(pinnedSettings && pinnedSettings.width >= 336 && pinnedSettings.width <= 350
            && pinnedSettings.height >= 738 && pinnedSettings.height <= 754,
            `createSubModal must rescue zero-size settings dialog: ${JSON.stringify(pinnedSettings)}`);

        // Tapping the rescued dialog must NOT delete it via healTapBlockerAt.
        await page.touchscreen.tap(180, 300);
        await page.waitForTimeout(80);
        assert.equal(await settings.count(), 1);

        await page.setViewportSize({ width: 660, height: 360 });
        await page.waitForFunction(() => {
            const el = document.querySelector('#wbo-submodal-overlay .wbo-modal');
            const r = el.getBoundingClientRect();
            return el.style.getPropertyPriority('width') === 'important'
                && r.width >= 630 && r.width <= 650 && r.height >= 330 && r.height <= 350;
        });

        await page.evaluate(() => document.getElementById('hostile-submodal')?.remove());
        await page.setViewportSize({ width: 1280, height: 860 });
        await page.waitForFunction(() => {
            const el = document.querySelector('#wbo-submodal-overlay .wbo-modal');
            return el && !el.classList.contains('wbo-touch-window') && el.getBoundingClientRect().height > 360;
        });
        const desktopSettingsInline = await settings.evaluate((el) => ({
            width: el.style.getPropertyValue('width'),
            height: el.style.getPropertyValue('height'),
            maxHeight: el.style.getPropertyValue('max-height'),
            rect: el.getBoundingClientRect().toJSON(),
        }));
        assert.equal(desktopSettingsInline.width, '');
        assert.equal(desktopSettingsInline.height, '');
        assert.equal(desktopSettingsInline.maxHeight, '');
        assert.ok(desktopSettingsInline.rect.width >= 540 && desktopSettingsInline.rect.width <= 580
            && desktopSettingsInline.rect.height >= 600, JSON.stringify(desktopSettingsInline));
        await settings.locator('.wbo-modal-close').click();
        await settings.waitFor({ state: 'detached' });

        await page.setViewportSize({ width: 360, height: 762 });
        await page.waitForFunction(() => document.querySelector('#wbo-manager-overlay .wbo-modal')?.classList.contains('wbo-touch-window'));
        await page.evaluate(() => {
            const style = document.createElement('style');
            style.id = 'hostile-submodal';
            style.textContent = '#wbo-submodal-overlay .wbo-modal { width: 0 !important; height: 0 !important; }';
            document.head.append(style);
        });
        await page.locator('.wbo-book-item [data-action="book-more-menu"]').first().tap();
        await page.locator('.wbo-book-more-popover [data-more-act="delete-single-book"]').tap();
        await delModal.waitFor({ state: 'visible' });
        const pinnedDelete = await delModal.boundingBox();
        const pinnedDeletePriority = await delModal.evaluate((el) => el.style.getPropertyPriority('width'));
        assert.equal(pinnedDeletePriority, 'important', 'createSubModal must pin visible box on collapsed delete dialog');
        assert.ok(pinnedDelete && pinnedDelete.width >= 336 && pinnedDelete.width <= 350
            && pinnedDelete.height >= 738 && pinnedDelete.height <= 754,
            `createSubModal must rescue zero-size delete dialog: ${JSON.stringify(pinnedDelete)}`);
        await page.locator('#wbo-cancel-btn').tap();
        await delModal.waitFor({ state: 'detached' });
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
        await server.stop();
    }
});

test('408: Android touch device reporting (pointer: fine) still gets touch window and survives full button replacement', async () => {
    const server = createMockStServer(seed());
    const base = await server.start();
    const context = await browser.newContext({
        viewport: { width: 360, height: 762 },
        isMobile: false,
        hasTouch: true,
        userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
    });
    const errors = [];
    try {
        await context.addInitScript(() => {
            const origMatchMedia = window.matchMedia.bind(window);
            window.matchMedia = (query) => {
                if (typeof query === 'string' && query.includes('pointer: coarse')) {
                    return {
                        matches: false,
                        media: query,
                        onchange: null,
                        addListener() {},
                        removeListener() {},
                        addEventListener() {},
                        removeEventListener() {},
                        dispatchEvent() { return false; },
                    };
                }
                return origMatchMedia(query);
            };
        });
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(base);
        await page.locator('#wbo-wand-entry').waitFor({ state: 'attached' });
        assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), false);

        await openManager(page);
        const manager = page.locator('#wbo-manager-overlay .wbo-modal');
        assert.equal(await manager.evaluate(el => el.classList.contains('wbo-touch-window')), true,
            'Android touch page must get .wbo-touch-window even when (pointer: coarse) is false');

        const full = manager.locator('[data-wbo-fullscreen-btn="manager"]');
        assert.equal(await full.isVisible(), true);
        const beforeLabel = await full.getAttribute('aria-label');
        // Replace the whole button node (not just its inner child) as some host icon scripts do.
        await full.evaluate((el) => el.replaceWith(el.cloneNode(true)));
        const replacement = manager.locator('[data-wbo-fullscreen-btn="manager"]');
        await replacement.tap();
        assert.notEqual(await replacement.getAttribute('aria-label'), beforeLabel,
            'replacement fullscreen button must receive updated aria-label');
        assert.equal(await replacement.locator('i').evaluate(i => i.className.includes('fa-compress')), true);
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
        await server.stop();
    }
});
