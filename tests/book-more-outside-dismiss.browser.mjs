import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await import('./entry-groups-fixtures.mjs');
const { openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

const book = '更多菜单点外关闭测试书';
const row = '.wbo-book-item[data-book="' + book + '"]';
const menuButton = row + ' [data-action="book-more-menu"]';
const globalMenuAction = '.wbo-book-more-popover [data-more-act="toggle-global"]';

async function boot(device, { openMenu = true, extraBooks = {}, pluginSettings = {}, managerBox = null } = {}) {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, {
            viewport: typeof device === 'string' ? VIEWPORTS[device] : device,
            seed: createDefaultSeed({
                characters: [],
                selected_world_info: [],
                worldbooks: { ...extraBooks, [book]: makeBook([makeEntry(0, { comment: '点击菜单外关闭' })]) },
                pluginSettings: { autoScanNewCharacters: false, ...pluginSettings },
            }),
        });
        const loadedHash = await cdp.evalFn(async () => {
            const response = await fetch('/scripts/extensions/third-party/worldbook-organizer/src/panel-manager.js', { cache: 'no-store' });
            if (!response.ok) throw new Error('panel-manager source fetch failed: ' + response.status);
            const source = await response.text();
            const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
            return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
        });
        assert.match(loadedHash, /^[0-9a-f]{64}$/);
        if (!loadedHashPrinted) {
            console.log('B266_LOADED_PANEL_MANAGER_SHA256=' + loadedHash);
            loadedHashPrinted = true;
        }
        if (managerBox) await cdp.evalFn((box) => localStorage.setItem('wbo-desktop-window:manager', JSON.stringify(box)), managerBox);
        await openManager(cdp);
        if (openMenu) {
            await cdp.clickSelector(menuButton);
            assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.wbo-book-more-popover'))), true);
        }
        return { server, cdp, baseUrl };
    } catch (error) {
        await cdp?.close();
        await server.stop();
        throw error;
    }
}

async function addTopLayerTarget(cdp) {
    return cdp.evalFn(() => {
        const backdrop = document.querySelector('#wbo-vis-popover-backdrop');
        window.__wboOutsideProbe = { closeEvents: 0, clicks: 0, pointerUps: 0, inputClicks: 0, rowClicks: 0, pinClicks: 0 };
        backdrop.addEventListener('wbo:popover-close', () => window.__wboOutsideProbe.closeEvents++);
        const row = document.querySelector('.wbo-book-item[data-book="更多菜单点外关闭测试书"]');
        row.querySelector('.wbo-book-main')?.addEventListener('click', () => window.__wboOutsideProbe.rowClicks++);
        row.querySelector('[data-action="toggle-pin-book"]')?.addEventListener('click', () => window.__wboOutsideProbe.pinClicks++);

        const layer = document.createElement('div');
        layer.id = 'wbo-test-higher-layer';
        layer.setAttribute('popover', 'manual');
        layer.style.cssText = 'position:fixed;inset:0;width:100vw;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:transparent;overflow:hidden;';
        const target = document.createElement('button');
        target.id = 'wbo-test-higher-layer-target';
        target.type = 'button';
        target.textContent = '外部目标';
        target.style.cssText = 'position:fixed;left:12px;top:12px;width:92px;height:52px;z-index:1;';
        target.addEventListener('pointerdown', (event) => event.stopPropagation());
        target.addEventListener('pointerup', (event) => {
            window.__wboOutsideProbe.pointerUps++;
            event.stopPropagation();
        });
        target.addEventListener('click', (event) => {
            window.__wboOutsideProbe.clicks++;
            event.stopPropagation();
        });
        const input = document.createElement('input');
        input.id = 'wbo-test-higher-layer-input';
        input.type = 'text';
        input.style.cssText = 'position:fixed;left:120px;top:12px;width:140px;height:44px;z-index:1;';
        input.addEventListener('pointerdown', (event) => event.stopPropagation());
        input.addEventListener('pointerup', (event) => {
            window.__wboOutsideProbe.pointerUps++;
            event.stopPropagation();
        });
        input.addEventListener('click', (event) => {
            window.__wboOutsideProbe.inputClicks++;
            event.stopPropagation();
        });
        layer.appendChild(target);
        layer.appendChild(input);
        document.body.appendChild(layer);
        layer.showPopover();
        const point = (element) => {
            const rect = element.getBoundingClientRect();
            return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
        };
        const targetPoint = point(target);
        const inputPoint = point(input);
        return {
            openAfterLayerMount: Boolean(document.querySelector('.wbo-book-more-popover')),
            closeEventsAfterLayerMount: window.__wboOutsideProbe.closeEvents,
            hit: document.elementFromPoint(targetPoint.x, targetPoint.y)?.id,
            inputHit: document.elementFromPoint(inputPoint.x, inputPoint.y)?.id,
            ...targetPoint,
            inputX: inputPoint.x,
            inputY: inputPoint.y,
        };
    });
}
async function prepareInputTarget(cdp) {
    return cdp.evalFn(() => {
        window.__wboOutsideProbe = { closeEvents: 0, clicks: 0, pointerUps: 0, inputClicks: 0, rowClicks: 0, pinClicks: 0 };
        document.querySelector('#wbo-vis-popover-backdrop')?.addEventListener('wbo:popover-close', () => window.__wboOutsideProbe.closeEvents++);
        const layer = document.querySelector('#wbo-test-higher-layer');
        layer.showPopover();
        const input = document.querySelector('#wbo-test-higher-layer-input');
        const rect = input.getBoundingClientRect();
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2),
            hit: document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.id };
    });
}

async function assertClosed(cdp) {
    await waitForCondition(cdp, () => !document.querySelector('.wbo-book-more-popover'), 1800);
    return cdp.evalFn(() => ({
        expanded: document.querySelector('.wbo-book-item[data-book="更多菜单点外关闭测试书"] [data-action="book-more-menu"]')?.getAttribute('aria-expanded'),
        closeEvents: window.__wboOutsideProbe?.closeEvents,
        clicks: window.__wboOutsideProbe?.clicks,
        pointerUps: window.__wboOutsideProbe?.pointerUps,
        rowClicks: window.__wboOutsideProbe?.rowClicks,
        pinClicks: window.__wboOutsideProbe?.pinClicks,
    }));
}

test('desktop: higher-layer click closes once, preserves its target focus, and keeps trigger and Escape behavior', async () => {
    const { server, cdp } = await boot('desktop');
    try {
        const target = await addTopLayerTarget(cdp);
        assert.equal(target.hit, 'wbo-test-higher-layer-target');
        assert.equal(target.openAfterLayerMount, true);
        assert.equal(target.closeEventsAfterLayerMount, 0);
        await cdp.clickPoint(target.x, target.y);
        const state = await assertClosed(cdp);
        assert.deepEqual(state, { expanded: 'false', closeEvents: 1, clicks: 1, pointerUps: 1, rowClicks: 0, pinClicks: 0 });
        assert.equal(await cdp.evalFn(() => document.activeElement?.id === 'wbo-test-higher-layer-target'), true,
            'an outside button keeps its focus');
        await cdp.evalFn(() => document.querySelector('#wbo-test-higher-layer')?.hidePopover());

        await cdp.clickSelector(menuButton);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.wbo-book-more-popover'))), true);
        const inputTarget = await prepareInputTarget(cdp);
        assert.equal(inputTarget.hit, 'wbo-test-higher-layer-input');
        await cdp.clickPoint(inputTarget.x, inputTarget.y);
        const inputState = await assertClosed(cdp);
        assert.equal(inputState.closeEvents, 1);
        assert.equal(await cdp.evalFn(() => window.__wboOutsideProbe.inputClicks), 1);
        assert.equal(await cdp.evalFn(() => document.activeElement?.id === 'wbo-test-higher-layer-input'), true,
            'an outside input keeps its focus');
        await cdp.evalFn(() => document.querySelector('#wbo-test-higher-layer')?.hidePopover());

        await cdp.clickSelector(menuButton);
        await cdp.clickPoint(5, 5);
        await waitForCondition(cdp, () => !document.querySelector('.wbo-book-more-popover'));
        assert.equal(await cdp.evalFn(() => document.activeElement?.matches('.wbo-book-item[data-book="更多菜单点外关闭测试书"] [data-action="book-more-menu"]')),
            true, 'a normal backdrop close restores focus to the trigger');
        await cdp.clickSelector(menuButton);
        await cdp.clickSelector(menuButton);
        await waitForCondition(cdp, () => !document.querySelector('.wbo-book-more-popover'));
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-book-item[data-book="更多菜单点外关闭测试书"] [data-action="book-more-menu"]')?.getAttribute('aria-expanded')), 'false');
        await cdp.clickSelector(menuButton);
        await cdp.pressKey('Escape', 'Escape', 27);
        await waitForCondition(cdp, () => !document.querySelector('.wbo-book-more-popover'));
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-book-item[data-book="更多菜单点外关闭测试书"] [data-action="book-more-menu"]')?.getAttribute('aria-expanded')), 'false');
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('mobile: a touch pointer sequence without click ignores cancel, drag, and secondary pointers', async () => {
    const { server, cdp } = await boot('mobile');
    try {
        const target = await addTopLayerTarget(cdp);
        assert.equal(target.hit, 'wbo-test-higher-layer-target');
        assert.equal(target.openAfterLayerMount, true);
        assert.equal(target.closeEventsAfterLayerMount, 0);
        const sequence = await cdp.evalFn(({ x, y }) => {
            const target = document.elementFromPoint(x, y);
            const init = (pointerId, isPrimary, clientX = x, clientY = y) => ({
                bubbles: true, cancelable: true, pointerId, pointerType: 'touch', isPrimary,
                button: 0, clientX, clientY,
            });
            const dispatch = (type, pointerId = 41, isPrimary = true, clientX = x, clientY = y) =>
                target.dispatchEvent(new PointerEvent(type, init(pointerId, isPrimary, clientX, clientY)));
            dispatch('pointerdown');
            dispatch('pointercancel');
            const openAfterCancel = Boolean(document.querySelector('.wbo-book-more-popover'));
            dispatch('pointerdown');
            dispatch('pointerup', 41, true, x + 24, y);
            const openAfterDrag = Boolean(document.querySelector('.wbo-book-more-popover'));
            dispatch('pointerdown');
            dispatch('pointerdown', 42, false);
            dispatch('pointerup', 42, false);
            const openAfterSecondaryUp = Boolean(document.querySelector('.wbo-book-more-popover'));
            dispatch('pointerup');
            return {
                openAfterCancel,
                openAfterDrag,
                openAfterSecondaryUp,
                clicks: window.__wboOutsideProbe.clicks,
                pointerUps: window.__wboOutsideProbe.pointerUps,
            };
        }, target);
        assert.deepEqual(sequence, { openAfterCancel: true, openAfterDrag: true, openAfterSecondaryUp: true, clicks: 0, pointerUps: 3 });
        const state = await assertClosed(cdp);
        assert.deepEqual(state, { expanded: 'false', closeEvents: 1, clicks: 0, pointerUps: 3, rowClicks: 0, pinClicks: 0 });
        await cdp.evalFn(() => document.querySelector('#wbo-test-higher-layer')?.hidePopover());
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('mobile: a real CDP touch outside the row menu closes it', async () => {
    const { server, cdp } = await boot('mobile');
    try {
        const target = await addTopLayerTarget(cdp);
        assert.equal(target.hit, 'wbo-test-higher-layer-target');
        assert.equal(target.openAfterLayerMount, true);
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, configuration: 'mobile' });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: target.x, y: target.y, id: 7 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        const state = await assertClosed(cdp);
        assert.equal(state.expanded, 'false');
        assert.equal(state.closeEvents, 1);
        assert.equal(state.rowClicks, 0);
        assert.equal(state.pinClicks, 0);
        await cdp.evalFn(() => document.querySelector('#wbo-test-higher-layer')?.hidePopover());
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('desktop: clicks on underlying title and favorite do not pass through the dismissing backdrop', async () => {
    const { server, cdp } = await boot('desktop');
    try {
        const titlePoint = await cdp.evalFn(() => {
            const row = document.querySelector('.wbo-book-item[data-book="更多菜单点外关闭测试书"]');
            const title = row.querySelector('.wbo-book-main');
            const pin = row.querySelector('[data-action="toggle-pin-book"]');
            const pop = document.querySelector('.wbo-book-more-popover');
            pop.style.left = '8px';
            pop.style.top = '8px';
            pop.style.bottom = 'auto';
            window.__wboUnderlyingProbe = { titleClicks: 0, pinClicks: 0, closeEvents: 0 };
            title.addEventListener('click', () => window.__wboUnderlyingProbe.titleClicks++);
            pin.addEventListener('click', () => window.__wboUnderlyingProbe.pinClicks++);
            document.querySelector('#wbo-vis-popover-backdrop').addEventListener('wbo:popover-close', () => window.__wboUnderlyingProbe.closeEvents++);
            const rect = title.getBoundingClientRect();
            const x = Math.round(rect.left + Math.min(22, rect.width / 3));
            const y = Math.round(rect.top + rect.height / 2);
            return { x, y, hit: document.elementFromPoint(x, y)?.id, pinExists: pin.getBoundingClientRect().width > 0 };
        });
        assert.equal(titlePoint.pinExists, true);
        assert.equal(titlePoint.hit, 'wbo-vis-popover-backdrop');
        await cdp.clickPoint(titlePoint.x, titlePoint.y);
        await waitForCondition(cdp, () => !document.querySelector('.wbo-book-more-popover'));
        assert.deepEqual(await cdp.evalFn(() => window.__wboUnderlyingProbe), { titleClicks: 0, pinClicks: 0, closeEvents: 1 });

        await cdp.clickSelector(menuButton);
        const pinPoint = await cdp.evalFn(() => {
            window.__wboUnderlyingProbe.closeEvents = 0;
            document.querySelector('#wbo-vis-popover-backdrop').addEventListener('wbo:popover-close', () => window.__wboUnderlyingProbe.closeEvents++);
            const pop = document.querySelector('.wbo-book-more-popover');
            pop.style.left = '8px';
            pop.style.top = '8px';
            pop.style.bottom = 'auto';
            const pin = document.querySelector('.wbo-book-item[data-book="更多菜单点外关闭测试书"] [data-action="toggle-pin-book"]');
            const rect = pin.getBoundingClientRect();
            const x = Math.round(rect.left + rect.width / 2);
            const y = Math.round(rect.top + rect.height / 2);
            return { x, y, hit: document.elementFromPoint(x, y)?.id };
        });
        assert.equal(pinPoint.hit, 'wbo-vis-popover-backdrop');
        await cdp.clickPoint(pinPoint.x, pinPoint.y);
        await waitForCondition(cdp, () => !document.querySelector('.wbo-book-more-popover'));
        assert.deepEqual(await cdp.evalFn(() => window.__wboUnderlyingProbe), { titleClicks: 0, pinClicks: 0, closeEvents: 1 });
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
let loadedHashPrinted = false;

test('desktop: the row menu supplies the global action when CSS hides the inline control', async () => {
    const { server, cdp } = await boot('desktop');
    try {
        assert.equal(await cdp.evalFn((selector) => Boolean(document.querySelector(selector)), globalMenuAction), false);
        await cdp.pressKey('Escape');
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.textContent = '.wbo-book-actions .wbo-global-pill { display: none !important; }';
            document.head.append(style);
        });
        await cdp.clickSelector(menuButton);
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector)?.textContent.trim(), globalMenuAction), '设为全局激活');
        await cdp.clickSelector(globalMenuAction);
        await waitForCondition(cdp, () => jQuery('#world_info').val().length === 1);
        await cdp.clickSelector(menuButton);
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector)?.textContent.trim(), globalMenuAction), '取消全局激活');
        await cdp.clickSelector(globalMenuAction);
        await waitForCondition(cdp, () => jQuery('#world_info').val().length === 0);
    } finally {
        await cdp.close();
        await server.stop();
    }
});

test('configured global shortcut remains a visible and usable row button on a phone', async () => {
    const { server, cdp } = await boot('desktop');
    const shortcut = row + ' [data-book-shortcut="toggle-global"]';
    const setting = '[data-setting-select="managerBookShortcut"]';
    try {
        await cdp.pressKey('Escape');
        await cdp.clickSelector('.wbo-manager-modal [data-action="open-settings-modal"]');
        await cdp.clickSelector('[data-settings-tab="organize"]');
        await cdp.evalFn((selector) => {
            const select = document.querySelector(selector);
            select.value = 'toggle-global';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, setting);
        await cdp.clickSelector('#wbo-submodal-overlay .wbo-modal-close');
        await cdp.setViewport(VIEWPORTS.mobile);
        const rowState = () => cdp.evalFn(({ shortcut, row }) => {
            const button = document.querySelector(shortcut);
            const rect = button.getBoundingClientRect();
            const hit = button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
            const visiblePills = [...document.querySelectorAll(row + ' .wbo-global-pill')]
                .filter((pill) => pill.getClientRects().length).length;
            return { text: button.textContent.trim(), pressed: button.getAttribute('aria-pressed'), hit, visiblePills };
        }, { shortcut, row });
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-book-shortcut[data-book-shortcut="toggle-global"]')));
        assert.deepEqual(await rowState(), { text: '全局', pressed: 'false', hit: true, visiblePills: 1 });
        await cdp.clickSelector(shortcut);
        await waitForCondition(cdp, () => jQuery('#world_info').val().length === 1);
        assert.deepEqual(await rowState(), { text: '已全局', pressed: 'true', hit: true, visiblePills: 1 });
        await cdp.clickSelector(shortcut);
        await waitForCondition(cdp, () => jQuery('#world_info').val().length === 0);
        assert.deepEqual(await rowState(), { text: '全局', pressed: 'false', hit: true, visiblePills: 1 });
    } finally {
        await cdp.close();
        await server.stop();
    }
});

for (const device of ['desktop', 'mobile']) {
    test(`R29: ${device} row shortcut and both screen halves support open, dismiss and reopen`, async () => {
        const managerBox = device === 'desktop' ? { left: 270, top: 48, width: 400, height: 620 } : null;
        const { server, cdp } = await boot(device, { pluginSettings: { managerBookShortcut: 'toggle-global' }, managerBox });
        const shortcut = row + ' [data-book-shortcut="toggle-global"]';
        const press = async ({ x, y }) => {
            if (device === 'desktop') return cdp.clickPoint(x, y);
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        const point = (selector) => cdp.evalFn((s) => {
            const buttons = [...document.querySelectorAll(s)].filter((el) => el.getClientRects().length);
            const [button] = buttons;
            if (!button) return { count: buttons.length };
            const rect = button.getBoundingClientRect();
            const x = Math.round(rect.left + rect.width / 2);
            const y = Math.round(rect.top + rect.height / 2);
            return { x, y, count: buttons.length, hit: button.contains(document.elementFromPoint(x, y)),
                text: button.textContent.trim(), lower: y > innerHeight / 2 };
        }, selector);
        const open = () => waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-book-more-popover')));
        try {
            await cdp.pressKey('Escape');
            await assertClosed(cdp);
            if (device === 'desktop') {
                const layout = await cdp.evalFn(() => {
                    const modal = document.querySelector('.wbo-manager-modal');
                    return { viewport: innerWidth, modal: Math.round(modal.getBoundingClientRect().width) };
                });
                assert.deepEqual(layout, { viewport: 1280, modal: 400 });
            }
            for (const active of [false, true]) {
                const button = await point(shortcut);
                assert.equal(button.count, 1);
                assert.equal(button.hit, true);
                assert.equal(button.text, active ? '已全局' : '全局');
                await cdp.evalFn(() => {
                    window.r29Events = [];
                    for (const type of ['pointerdown', 'pointerup', 'click']) {
                        document.addEventListener(type, (event) => window.r29Events.push({
                            type, target: event.target?.outerHTML?.slice(0, 190), x: event.clientX, y: event.clientY,
                        }), { capture: true, once: true });
                    }
                });
                await press(button);
                try {
                    if (active) {
                        await waitForCondition(cdp, () => jQuery('#world_info').val().length === 0);
                    } else {
                        await waitForCondition(cdp, () => jQuery('#world_info').val().length === 1);
                    }
                } catch (cause) {
                    const events = await cdp.evalFn(() => window.r29Events);
                    throw new Error(JSON.stringify({ button, after: await point(shortcut), events }), { cause });
                }
            }
            for (const lower of [false, true]) {
                await cdp.evalFn(({ selector, lower }) => {
                    const button = document.querySelector(selector);
                    const modal = button.closest('.wbo-manager-modal');
                    modal.style.translate = '';
                    const rect = button.getBoundingClientRect();
                    modal.style.translate = '0 ' + (innerHeight * (lower ? 0.7 : 0.3) - rect.top - rect.height / 2) + 'px';
                }, { selector: menuButton, lower });
                const button = await point(menuButton);
                assert.ok(button.hit && button.lower === lower, JSON.stringify(button));
                await press(button);
                await open();
                // The configured global action has moved out of the menu into the row.
                assert.equal((await point('.wbo-book-more-popover [data-more-act]:first-child')).hit, true);
                const outside = await addTopLayerTarget(cdp);
                await press(outside);
                assert.equal((await assertClosed(cdp)).clicks, 1);
                await cdp.evalFn(() => document.getElementById('wbo-test-higher-layer').remove());
                await press(await point(menuButton));
                await open();
                await press({ x: 5, y: 5 });
                assert.equal((await assertClosed(cdp)).clicks, 1);
            }
        } finally {
            await cdp.close();
            await server.stop();
        }
    });
}

test('mobile: the alias shortcut can be tapped directly in a narrow window', async () => {
    const { server, cdp } = await boot('mobile', { pluginSettings: { managerBookShortcut: 'rename-alias' } });
    try {
        await cdp.pressKey('Escape');
        const hit = await cdp.evalFn((selector) => {
            const button = document.querySelector(selector);
            const rect = button.getBoundingClientRect();
            const x = Math.round(rect.left + rect.width / 2);
            const y = Math.round(rect.top + rect.height / 2);
            return { x, y, own: button.contains(document.elementFromPoint(x, y)) };
        }, row + ' [data-book-shortcut="rename-alias"]');
        assert.equal(hit.own, true);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: hit.x, y: hit.y }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-alias-input')));
    } finally {
        await cdp.close();
        await server.stop();
    }
});

test('mobile: a menu triggered in the lower half stays tappable inside the visual viewport', async () => {
    const { server, cdp } = await boot('mobile');
    try {
        await cdp.pressKey('Escape');
        const anchor = await cdp.evalFn((selector) => {
            const button = document.querySelector(selector);
            const rect = button.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            // Emulate WebView chrome or the keyboard reducing the visible page without resizing the layout.
            const viewport = Object.assign(new EventTarget(), {
                offsetTop: 0, offsetLeft: 0, width: innerWidth, height: rect.bottom + 25,
            });
            Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
            return { x, y, height: viewport.height, hit: button.contains(document.elementFromPoint(x, y)) };
        }, menuButton);
        assert.ok(anchor.y > anchor.height / 2 && anchor.hit, JSON.stringify(anchor));
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: anchor.x, y: anchor.y }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-book-more-popover')));
        const menuState = (selector) => cdp.evalFn((action) => {
            const menu = document.querySelector('.wbo-book-more-popover').getBoundingClientRect();
            const item = document.querySelector(action);
            const rect = item.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            const { offsetTop, height } = visualViewport;
            return { menuTop: menu.top, menuBottom: menu.bottom, offsetTop, height, x, y, hit: item.contains(document.elementFromPoint(x, y)) };
        }, selector);
        const before = await menuState(globalMenuAction);
        assert.ok(before.menuBottom <= anchor.y && before.menuTop >= before.offsetTop + 9 && before.hit, JSON.stringify(before));
        await cdp.evalFn(() => {
            visualViewport.offsetTop = 15;
            visualViewport.height -= 45;
            visualViewport.dispatchEvent(new Event('resize'));
        });
        const after = await menuState(globalMenuAction);
        assert.ok(after.menuBottom <= after.offsetTop + after.height - 9 && after.hit, JSON.stringify(after));
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: after.x, y: after.y }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitForCondition(cdp, () => jQuery('#world_info').val().length === 1);
    } finally {
        await cdp.close();
        await server.stop();
    }
});

test('desktop: a secondary right button cannot replace or finish the primary gesture', async () => {
    const { server, cdp } = await boot('desktop');
    try {
        const target = await addTopLayerTarget(cdp);
        const sequence = await cdp.evalFn(({ x, y }) => {
            const target = document.elementFromPoint(x, y);
            const dispatch = (type, button) => target.dispatchEvent(new PointerEvent(type, {
                bubbles: true, cancelable: true, pointerId: 19, pointerType: 'mouse', isPrimary: true,
                button, clientX: x, clientY: y,
            }));
            dispatch('pointerdown', 0);
            dispatch('pointerdown', 2);
            dispatch('pointerup', 2);
            return new Promise((resolve) => setTimeout(() => {
                const openAfterRightUp = Boolean(document.querySelector('.wbo-book-more-popover'));
                dispatch('pointerup', 0);
                resolve({ openAfterRightUp, clicks: window.__wboOutsideProbe.clicks, pointerUps: window.__wboOutsideProbe.pointerUps });
            }, 25));
        }, target);
        assert.deepEqual(sequence, { openAfterRightUp: true, clicks: 0, pointerUps: 2 });
        const state = await assertClosed(cdp);
        assert.deepEqual(state, { expanded: 'false', closeEvents: 1, clicks: 0, pointerUps: 2, rowClicks: 0, pinClicks: 0 });
        await cdp.evalFn(() => document.querySelector('#wbo-test-higher-layer')?.hidePopover());
    } finally {
        await cdp?.close();
        await server.stop();
    }
});


test('mobile: scrolling inside the open menu keeps it open', async () => {
    const { server, cdp } = await boot('mobile');
    try {
        const geometry = await cdp.evalFn(() => {
            const pop = document.querySelector('.wbo-book-more-popover');
            pop.style.setProperty('height', '84px', 'important');
            pop.style.setProperty('max-height', '84px', 'important');
            pop.style.setProperty('overflow-y', 'auto', 'important');
            pop.style.setProperty('touch-action', 'pan-y');
            const rect = pop.getBoundingClientRect();
            return {
                scrollHeight: pop.scrollHeight,
                clientHeight: pop.clientHeight,
                x: Math.round(rect.left + rect.width / 2),
                startY: Math.round(rect.bottom - 12),
                endY: Math.round(rect.bottom - 58),
            };
        });
        assert.ok(geometry.scrollHeight > geometry.clientHeight, 'the test menu must have scrollable content');
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, configuration: 'mobile' });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: geometry.x, y: geometry.startY, id: 23 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: geometry.x, y: geometry.endY, id: 23 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await new Promise((resolve) => setTimeout(resolve, 80));
        const after = await cdp.evalFn(() => ({
            scrollTop: document.querySelector('.wbo-book-more-popover')?.scrollTop,
            expanded: document.querySelector('.wbo-book-item[data-book="更多菜单点外关闭测试书"] [data-action="book-more-menu"]')?.getAttribute('aria-expanded'),
        }));
        assert.ok(after.scrollTop > 0, 'touch scrolling moves the menu content');
        assert.equal(after.expanded, 'true');
    } finally {
        await cdp?.close();
        await server.stop();
    }
});


test('Android-sized viewport: More stays anchored with a shortened viewport and collapsed backdrop', async () => {
    const extraBooks = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [
        '滚动定位测试书 ' + String(index).padStart(2, '0'), makeBook([makeEntry(0)]),
    ]));
    const { server, cdp } = await boot({ ...VIEWPORTS.mobile, width: 360, height: 844, deviceScaleFactor: 3 }, {
        openMenu: false, extraBooks,
    });
    try {
        for (const { wantedY, collapsed, above } of [
            { wantedY: 380, collapsed: false, above: true },
            { wantedY: 443, collapsed: false, above: true },
            { wantedY: 180, collapsed: true, above: false },
            { wantedY: 443, collapsed: true, above: true },
        ]) {
            const point = await cdp.evalFn(async ({ wantedY, collapsed }) => {
                document.getElementById('wbo-test-more-backdrop-style')?.remove();
                if (collapsed) {
                    const style = document.createElement('style');
                    style.id = 'wbo-test-more-backdrop-style';
                    style.textContent = '#wbo-vis-popover-backdrop { height: 0 !important; top: 29px; left: 16px; }';
                    document.head.append(style);
                }
                const rows = [...document.querySelectorAll('.wbo-book-more-btn')];
                const button = rows[Math.floor(rows.length / 2)];
                const scroller = button.closest('.wbo-mgr-window-scroll');
                scroller.scrollTop += button.getBoundingClientRect().top - wantedY;
                Object.defineProperty(window, 'visualViewport', {
                    configurable: true,
                    value: Object.assign(new EventTarget(), { offsetTop: 0, offsetLeft: 0, width: 360, height: 477 }),
                });
                await new Promise((resolve) => requestAnimationFrame(resolve));
                const rect = button.getBoundingClientRect();
                const x = Math.round(rect.left + rect.width / 2);
                const y = Math.round(rect.top + rect.height / 2);
                return { x, y, hit: button.contains(document.elementFromPoint(x, y)) };
            }, { wantedY, collapsed });
            assert.ok(point.hit && Math.abs(point.y - wantedY) < 25, JSON.stringify({ wantedY, point }));
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y, id: 7 }] });
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            const result = await cdp.evalFn(() => {
                const pop = document.querySelector('.wbo-book-more-popover');
                const rect = pop?.getBoundingClientRect();
                const action = pop?.querySelector('[data-more-act="toggle-global"]');
                const actionRect = action?.getBoundingClientRect();
                const trigger = document.querySelector('.wbo-book-more-btn[aria-expanded="true"]')?.getBoundingClientRect();
                return {
                    expanded: Boolean(document.querySelector('.wbo-book-more-btn[aria-expanded="true"]')),
                    top: rect?.top, bottom: rect?.bottom, left: rect?.left, right: rect?.right,
                    triggerTop: trigger?.top, triggerBottom: trigger?.bottom, triggerRight: trigger?.right,
                    backdropHeight: pop?.parentElement.getBoundingClientRect().height,
                    actionHit: Boolean(actionRect && action.contains(document.elementFromPoint(actionRect.left + 16, actionRect.top + actionRect.height / 2))),
                };
            });
            if (collapsed) assert.equal(result.backdropHeight, 0);
            const gap = above ? result.triggerTop - result.bottom : result.top - result.triggerBottom;
            assert.ok(result.expanded && result.actionHit && result.bottom - result.top > 100
                && result.top >= 10 && result.bottom <= 467 && result.left >= 10 && result.right <= 350
                && Math.abs(result.right - Math.min(result.triggerRight, 350)) <= 1 && Math.abs(gap - 4) <= 1,
            JSON.stringify({ wantedY, collapsed, above, point, result }));
            await cdp.clickPoint(8, 8);
            await waitForCondition(cdp, () => !document.querySelector('.wbo-book-more-popover'));
        }
    } finally {
        await cdp.close();
        await server.stop();
    }
});

test('global row shortcut saves and uses a text button on phones and desktops', async () => {
    const { server, cdp, baseUrl } = await boot({ ...VIEWPORTS.mobile, width: 360, height: 477, deviceScaleFactor: 3 }, { openMenu: false });
    const select = '[data-setting-select="managerBookShortcut"]';
    const globalShortcut = row + ' [data-book-shortcut="toggle-global"]';
    const globalMenu = '.wbo-book-more-popover [data-more-act="toggle-global"]';
    try {
        await cdp.clickSelector('.wbo-manager-modal [data-action="open-settings-modal"]');
        await cdp.clickSelector('[data-settings-tab="organize"]');
        await cdp.evalFn((selector) => {
            const control = document.querySelector(selector);
            control.value = 'toggle-global';
            control.dispatchEvent(new Event('change', { bubbles: true }));
        }, select);
        await cdp.clickSelector('#wbo-submodal-overlay .wbo-modal-close');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-book-shortcut[data-book-shortcut="toggle-global"]')));
        const label = () => cdp.evalFn((selector) => {
            const btn = document.querySelector(selector);
            return {
                text: btn?.textContent.trim(), pressed: btn?.getAttribute('aria-pressed'),
                visible: Boolean(btn?.getClientRects().length), globe: Boolean(btn?.querySelector('.fa-globe')),
            };
        }, globalShortcut);
        const inactive = { text: '全局', pressed: 'false', visible: true, globe: false };
        const active = { text: '已全局', pressed: 'true', visible: true, globe: false };
        assert.deepEqual(await label(), inactive);
        const phoneTap = await cdp.clickSelector(globalShortcut);
        assert.equal(phoneTap.hit, true);
        assert.deepEqual(await label(), active);
        assert.equal((await cdp.clickSelector(menuButton)).hit, true);
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-book-more-popover')));
        assert.equal(await cdp.evalFn((selector) => Boolean(document.querySelector(selector)), globalMenu), false);
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-more-act="bind-book-to-character"]')?.textContent.trim()), '绑定到角色');
        await cdp.pressKey('Escape');
        assert.equal((await cdp.clickSelector(globalShortcut)).hit, true);
        assert.deepEqual(await label(), inactive);

        await cdp.setViewport({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 });
        await cdp.navigate(baseUrl + '/');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-wand-entry')));
        await openManager(cdp);
        assert.deepEqual(await label(), inactive);
        assert.equal((await cdp.clickSelector(globalShortcut)).hit, true);
        assert.deepEqual(await label(), active);
        assert.equal((await cdp.clickSelector(globalShortcut)).hit, true);
        assert.deepEqual(await label(), inactive);

        await cdp.setViewport(VIEWPORTS.desktop);
        await cdp.navigate(baseUrl + '/');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-wand-entry')));
        await openManager(cdp);
        assert.deepEqual(await label(), inactive);
        await cdp.clickSelector(globalShortcut);
        assert.deepEqual(await label(), active);
    } finally {
        await cdp.close();
        await server.stop();
    }
});
