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

const groups = [{ id: 'g-a', name: '测试分组甲' }, { id: 'g-b', name: '测试分组乙' }];
const seed = () => createDefaultSeed({
    characters: [],
    selected_world_info: [],
    worldbooks: {
        '测试书甲': makeBook([makeEntry(0, { comment: '条目一' })]),
        '测试书乙': makeBook([]),
    },
    pluginSettings: { autoScanNewCharacters: false, groups, assignments: { '测试书甲': 'g-a' } },
});

async function withPanel(viewport, run) {
    const server = createMockStServer(seed());
    const base = await server.start();
    const mobile = viewport.width < 768;
    const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: true });
    const errors = [];
    try {
        await context.addInitScript(() => { globalThis.__nativeConfirm = globalThis.confirm; });
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(base);
        await page.locator('#wbo-wand-entry').waitFor({ state: 'attached' });
        await openManager(page);
        await run(page, server);
        assert.deepEqual(errors, [], 'host-wide SVG icon conversion must not abort actions or leave the panel broken');
    } finally {
        await context.close();
        await server.stop();
    }
}

async function openManager(page) {
    await page.locator('#extensionsMenuButton').click();
    await page.locator('#wbo-wand-entry').click();
    await page.locator('#wbo-manager-overlay .wbo-modal').waitFor({ state: 'visible' });
}

// WHY: reproduces themes/host scripts that replace every Font Awesome <i> with an <svg>, including
// icons inserted later, without touching any plugin source or class names. Classes are copied over
// (Font Awesome's SVG+JS does this), so plugin querySelectors on `.wbo-chevron` now return an <svg>.
async function installHostSvgIcons(page) {
    await page.evaluate(() => {
        const toSvg = icon => {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('data-fa-i2svg', '');
            svg.setAttribute('class', icon.getAttribute('class') || '');
            svg.setAttribute('viewBox', '0 0 16 16');
            svg.setAttribute('width', '14');
            svg.setAttribute('height', '14');
            svg.setAttribute('fill', 'currentColor');
            // The host renderer keeps glyph-size boxes; an unsized inline SVG would default to 300x150.
            svg.style.pointerEvents = 'none';
            svg.innerHTML = '<path d="M1 1h14v14H1z"/>';
            icon.replaceWith(svg);
        };
        const convert = root => {
            const host = root instanceof Element && root.matches('i') ? root : root;
            if (host.matches?.('i')) { toSvg(host); return; }
            root.querySelectorAll?.('i').forEach(toSvg);
        };
        convert(document);
        const observer = new MutationObserver(records => {
            for (const record of records) {
                for (const node of record.addedNodes) {
                    if (node instanceof Element) convert(node);
                }
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
        globalThis.__wboSvgHost = observer;
    });
}

for (const viewport of [{ width: 1280, height: 860 }, { width: 390, height: 844 }]) {
    test(`host SVG icons: settings, maximize, book menu, move group and delete stay clickable at ${viewport.width}`, async () => {
        await withPanel(viewport, async (page, server) => {
            const mobile = viewport.width < 768;
            await installHostSvgIcons(page);
            await page.locator('#wbo-wand-entry').dispatchEvent('click');
            const manager = page.locator('#wbo-manager-overlay .wbo-modal');
            await manager.waitFor({ state: 'visible' });

            // 1) settings must open even though every icon is now an <svg>
            await page.locator('[data-action="open-settings-modal"]').tap();
            const settings = page.locator('#wbo-submodal-overlay .wbo-modal');
            await settings.waitFor({ state: 'visible' });
            const settingsFull = settings.locator('[data-wbo-fullscreen-btn]');
            if (mobile && await settingsFull.count()) {
                const before = await settingsFull.getAttribute('aria-label');
                await settingsFull.tap();
                assert.notEqual(await settingsFull.getAttribute('aria-label'), before);
                await settingsFull.tap();
            }
            await settings.locator('.wbo-modal-close').tap();
            await settings.waitFor({ state: 'detached' });

            // 2) the maximize control next to settings must not strand the panel (phone window only)
            if (mobile) {
                const managerFull = manager.locator('[data-wbo-fullscreen-btn]');
                const managerLabel = await managerFull.getAttribute('aria-label');
                await managerFull.tap();
                assert.notEqual(await managerFull.getAttribute('aria-label'), managerLabel);
                await managerFull.tap();
                await manager.waitFor({ state: 'visible' });
            }

            // 3) close and reopen to prove recovery after the maximize round-trip
            await manager.locator('.wbo-modal-close').tap();
            await manager.waitFor({ state: 'detached' });
            await openManager(page);
            await page.locator('[data-action="open-settings-modal"]').tap();
            await page.locator('#wbo-submodal-overlay .wbo-modal').waitFor({ state: 'visible' });
            await page.locator('#wbo-submodal-overlay .wbo-modal .wbo-modal-close').tap();
            await page.locator('#wbo-submodal-overlay .wbo-modal').waitFor({ state: 'detached' });

            // 4) ellipsis menu opens; the global switch is either in the menu (narrow) or inline (wide)
            const row = page.locator('.wbo-book-item[data-book="测试书甲"]');
            const more = row.locator('[data-action="book-more-menu"]');
            await more.tap();
            const pop = page.locator('.wbo-book-more-popover');
            await pop.waitFor({ state: 'visible' });
            const menuGlobal = pop.locator('[data-more-act="toggle-global"]');
            if (await menuGlobal.count()) {
                await menuGlobal.tap();
                await pop.waitFor({ state: 'detached' });
            } else {
                await page.keyboard.press('Escape');
                await pop.waitFor({ state: 'detached' });
                await row.locator('.wbo-global-pill[data-action="toggle-global"]').tap();
            }
            await page.waitForFunction(() => Boolean(
                document.querySelector('.wbo-book-item[data-book="测试书甲"] .wbo-global-pill.is-on'),
            ));
            await more.tap();
            await page.locator('.wbo-book-more-popover').waitFor({ state: 'visible' });

            // 5) a menu action opening a sub-modal must attach a working window
            await page.locator('.wbo-book-more-popover [data-more-act="move-group"]').tap();
            const move = page.locator('#wbo-submodal-overlay .wbo-modal');
            await move.waitFor({ state: 'visible' });
            await move.locator('.wbo-move-option[data-target-group="g-b"]').tap();
            await move.waitFor({ state: 'detached' });

            // 6) deletion path is still reachable
            await more.tap();
            await page.locator('.wbo-book-more-popover').waitFor({ state: 'visible' });
            const menuDelete = page.locator('.wbo-book-more-popover [data-more-act="delete-single-book"]');
            const inlineDelete = row.locator('.wbo-book-delete-btn');
            if (await menuDelete.count()) {
                await menuDelete.tap();
            } else {
                await page.keyboard.press('Escape');
                await page.locator('.wbo-book-more-popover').waitFor({ state: 'detached' });
                await inlineDelete.tap();
            }
            const confirmBox = page.locator('#wbo-confirm-del-btn');
            await confirmBox.waitFor({ state: 'visible' });
            await page.locator('#wbo-cancel-btn').tap();
            await confirmBox.waitFor({ state: 'detached' });
            assert.equal(server.getStateSnapshot().metrics.worldDeleteCalls.length, 0);

            // 7) other menu entries still open their own surface (rename dialog, character binding)
            await more.tap();
            await page.locator('.wbo-book-more-popover').waitFor({ state: 'visible' });
            await page.locator('.wbo-book-more-popover [data-more-act="rename-alias"]').tap();
            const rename = page.locator('#wbo-submodal-overlay .wbo-modal');
            await rename.waitFor({ state: 'visible' });
            await rename.locator('#wbo-cancel-btn').tap();
            await rename.waitFor({ state: 'detached' });
            await more.tap();
            await page.locator('.wbo-book-more-popover').waitFor({ state: 'visible' });
            await page.locator('.wbo-book-more-popover [data-more-act="bind-book-to-character"]').tap();
            const binding = page.locator('#wbo-submodal-overlay .wbo-modal');
            await binding.waitFor({ state: 'visible' });
            await binding.locator('.wbo-modal-close').tap();
            await binding.waitFor({ state: 'detached' });

            // 8) phone worldbook picker: folding a group must not throw on a class-preserving <svg>
            if (mobile) {
                await manager.locator('.wbo-modal-close').tap();
                await manager.waitFor({ state: 'detached' });
                const trigger = page.locator('#wbo-mobile-editor-trigger');
                await trigger.waitFor({ state: 'visible' });
                await trigger.tap();
                const head = page.locator('#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle]').first();
                await head.waitFor({ state: 'visible' });
                const gid = await head.getAttribute('data-mp-toggle');
                await head.tap();
                await page.waitForFunction((id) => {
                    const el = document.querySelector(`#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle="${id}"]`);
                    return Boolean(el && el.getAttribute('aria-expanded') === 'false'
                        && el.closest('.wbo-mp-sec')?.classList.contains('is-collapsed'));
                }, gid);
                const chevron = await page.evaluate((id) => {
                    const el = document.querySelector(`#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle="${id}"] .wbo-chevron`);
                    return el ? { tag: el.tagName, cls: el.getAttribute('class') || '' } : null;
                }, gid);
                assert.ok(chevron && /fa-chevron-(right|down)/.test(chevron.cls), `fold chevron lost: ${JSON.stringify(chevron)}`);
                await head.tap();
                await page.waitForFunction((id) => {
                    const el = document.querySelector(`#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle="${id}"]`);
                    return Boolean(el && el.getAttribute('aria-expanded') === 'true');
                }, gid);
            }
        });
    });
}
