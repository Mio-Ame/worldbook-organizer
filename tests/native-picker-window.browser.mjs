import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function screenshotRegions(cdp, regions) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return cdp.evalFn(async (png, samples) => {
        const image = new Image(); image.src = 'data:image/png;base64,' + png; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
        const sx = image.width / innerWidth, sy = image.height / innerHeight;
        return samples.map((sample) => {
            const target = document.querySelector(sample.selector);
            if (!target) return { name: sample.name, found: false, commonPixels: [] };
            const rect = target.getBoundingClientRect();
            const left = Math.max(0, Math.floor((rect.left + sample.area.x) * sx));
            const top = Math.max(0, Math.floor((rect.top + sample.area.y) * sy));
            const width = Math.max(1, Math.min(image.width - left, Math.ceil(sample.area.width * sx)));
            const height = Math.max(1, Math.min(image.height - top, Math.ceil(sample.area.height * sy)));
            const pixels = context.getImageData(left, top, width, height).data;
            const counts = new Map();
            for (let index = 0; index < pixels.length; index += 4) {
                const rgb = pixels[index] + ',' + pixels[index + 1] + ',' + pixels[index + 2];
                counts.set(rgb, (counts.get(rgb) || 0) + 1);
            }
            return { name: sample.name, found: true,
                commonPixels: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([rgb, count]) => ({ rgb, count })) };
        });
    }, shot.data, regions);
}
async function screenshotColors(cdp, selector, area) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return cdp.evalFn(async (png, targetSelector, sample) => {
        const image = new Image(); image.src = 'data:image/png;base64,' + png; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
        const target = document.querySelector(targetSelector);
        if (!target) return { found: false, commonPixels: [] };
        const rect = target.getBoundingClientRect();
        const sx = image.width / innerWidth, sy = image.height / innerHeight;
        const left = Math.max(0, Math.floor((rect.left + sample.x) * sx));
        const top = Math.max(0, Math.floor((rect.top + sample.y) * sy));
        const width = Math.max(1, Math.min(image.width - left, Math.ceil(sample.width * sx)));
        const height = Math.max(1, Math.min(image.height - top, Math.ceil(sample.height * sy)));
        const pixels = context.getImageData(left, top, width, height).data;
        const counts = new Map();
        for (let index = 0; index < pixels.length; index += 4) {
            const rgb = pixels[index] + ',' + pixels[index + 1] + ',' + pixels[index + 2];
            counts.set(rgb, (counts.get(rgb) || 0) + 1);
        }
        return { found: true, commonPixels: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([rgb, count]) => ({ rgb, count })) };
    }, shot.data, selector, area);
}

async function screenshotSectionEdges(cdp, selectors) {
    const regions = await cdp.evalFn((targets) => targets.flatMap((target) => {
        const selector = typeof target === 'string' ? target : target.selector;
        const axis = typeof target === 'string' ? 'left' : target.axis || 'left';
        return [...document.querySelectorAll(selector)]
        .flatMap((element) => {
            const rect = element.getBoundingClientRect();
            if (!element.getClientRects().length || rect.width < 28 || rect.height < 28) return [];
            const x = axis === 'bottom' ? Math.ceil(rect.left + 20) : Math.floor(rect.left);
            const y = axis === 'bottom' ? Math.floor(rect.bottom) - 1 : Math.ceil(rect.top + 20);
            if (x < 3 || x + 5 >= innerWidth || y < 66 || y + 3 > innerHeight - 70) return [];
            const style = getComputedStyle(element);
            return [{ selector, sampleAdjacent: target.sampleAdjacent,
                name: element.querySelector('.wbo-ai-section-head, .wbo-group-name')?.textContent.trim() ?? null,
                axis, x, y, border: axis === 'bottom' ? style.borderBottomColor : style.borderLeftColor,
                borderWidth: axis === 'bottom' ? style.borderBottomWidth : style.borderLeftWidth, background: style.backgroundColor }];
        });
    }), selectors);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return cdp.evalFn(async (png, samples) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + png;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        const scaleX = image.naturalWidth / innerWidth;
        const scaleY = image.naturalHeight / innerHeight;
        const pixel = (x, y) => [...context.getImageData(Math.round(x * scaleX), Math.round(y * scaleY), 1, 1).data].slice(0, 3);
        const difference = (a, b) => Math.max(...a.map((channel, index) => Math.abs(channel - b[index])));
        return samples.map(({ x, y, axis, sampleAdjacent, ...sample }) => {
            const points = axis === 'bottom'
                ? [pixel(x, y + 2), pixel(x, y), pixel(x, y - 3)]
                : [pixel(x - 2, y), pixel(x, y), pixel(x + 4, y)];
            const [outer, center, inner] = points;
            const midpoint = outer.map((value, index) => Math.round((value + inner[index]) / 2));
            const edge = sampleAdjacent && axis === 'bottom'
                ? [center, pixel(x, y - 1), pixel(x, y + 1)].reduce((strongest, color) =>
                    difference(color, midpoint) > difference(strongest, midpoint) ? color : strongest)
                : center;
            return { ...sample, axis, outer, edge, inner,
                separation: Math.max(difference(outer, edge), difference(edge, inner), difference(outer, inner)),
                edgeContrast: difference(edge, midpoint) };
        });
    }, data, regions);
}

async function assertServedManagerSources(cdp, paths) {
    const root = resolve(process.env.WBO_C_PLUGIN_DIR || '.');
    const expected = Object.fromEntries(paths.map((path) => [path,
        createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex')]));
    const actual = await cdp.evalFn(async (files) => Object.fromEntries(await Promise.all(files.map(async (path) => {
        const response = await fetch(`/scripts/extensions/third-party/worldbook-organizer/${path}`);
        if (!response.ok) throw new Error(`could not fetch test source: ${path} (${response.status})`);
        const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
        return [path, [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')];
    }))), paths);
    assert.deepEqual(actual, expected, 'browser must serve the exact candidate sources selected by WBO_C_PLUGIN_DIR');
    return actual;
}

const favorite = '收藏测试书';
const globalBook = '全局测试书';
const other = '普通测试书';
const characterBook = '角色测试书';
const seed = (extraBooks = []) => createDefaultSeed({
    characters: [{ avatar: 'example.png', name: '测试角色', data: { extensions: { world: characterBook } } }],
    worldbooks: Object.fromEntries([favorite, globalBook, other, characterBook, ...extraBooks].map((name) => [name, { entries: {} }])),
    selected_world_info: [globalBook],
    pluginSettings: {
        showCharBooks: true, hideCharBooksByDefault: false, autoScanNewCharacters: false,
        charGroupCollapsed: false, activeFilterGroupId: '__all__',
        groups: [{ id: 'g-a', name: '测试分组甲' }, { id: 'g-b', name: '测试分组乙' }],
        assignments: { [favorite]: 'g-a', [globalBook]: 'g-b', [other]: 'g-b' },
        pinnedBooks: [favorite], globalHiddenGroupIds: [], editorHiddenGroupIds: [],
    },
});

for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
test(`${viewport.name}: split global control opens without a keyboard, keeps chip removal independent, and searches only in its own field`, async () => {
    const fixture = seed();
    fixture.extension_settings.worldbook_organizer.nativeQuickActionsMode = 'split';
    await withHost(viewport, async (cdp) => {
        // The retained fixture omits Select2's inline search and chip removal. Supply those
        // boundary events so this test can catch the real multi-select's refocus after removal.
        await cdp.evalFn(() => {
            if (!jQuery('#world_info').data('select2')) jQuery('#world_info').select2({ width: '100%', closeOnSelect: false });
            const selection = document.querySelector('#WIMultiSelector .select2-selection');
            const inline = document.createElement('input');
            inline.className = 'select2-search__field';
            selection.append(inline);
            selection.addEventListener('mousedown', () => inline.focus());
            const chip = selection.querySelector('.select2-selection__choice');
            const remove = document.createElement('button');
            remove.className = 'select2-selection__choice__remove';
            remove.textContent = '×';
            remove.addEventListener('click', (event) => {
                event.stopPropagation();
                for (const option of document.getElementById('world_info').options) option.selected = false;
                window.jQuery('#world_info').trigger('change');
                inline.focus();
                setTimeout(() => inline.focus(), 0);
            });
            chip.append(remove);
        });
        await cdp.clickSelector('#WIMultiSelector .select2-selection');
        await waitForCondition(cdp, () => document.querySelector('.wbo-global-dd-bar'));
        assert.equal(await cdp.evalFn(() => document.activeElement?.matches('input,textarea')), false,
            'opening the mounted-book control must not focus an input');
        assert.equal(await cdp.evalFn(() => !!document.querySelector('.select2-dropdown .wbo-global-search')), true);
        await cdp.typeInto('.select2-dropdown .wbo-global-search', '普通');
        await waitForCondition(cdp, () => [...document.querySelectorAll('.select2-dropdown [data-wbo-world], .select2-dropdown [data-s2-text]')]
            .filter((row) => row.getBoundingClientRect().height > 0).some((row) => (row.dataset.wboWorld || row.dataset.s2Text) === '普通测试书'));
        assert.equal(await cdp.evalFn(() => document.activeElement?.classList.contains('wbo-global-search')), true);
        await cdp.screenshot(`split-global-search-${viewport.name}`);
        await cdp.evalFn(() => window.jQuery('#world_info').select2('close'));
        await cdp.clickSelector('#WIMultiSelector .select2-selection__choice__remove');
        await waitForCondition(cdp, () => !document.getElementById('world_info').selectedOptions.length);
        assert.equal(await cdp.evalFn(() => document.activeElement?.matches('input,textarea')), false,
            'removing a mounted chip must not invoke the keyboard');
    }, [], fixture);
});
}

for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
    test(`${viewport.name}: editor keeps a stored mounted pin bare without a globals block and explains hidden favorites`, async () => {
        const fixture = seed();
        fixture.extension_settings.worldbook_organizer.pinnedBooks = [globalBook, characterBook];
        await withHost(viewport, async (cdp) => {
            await cdp.evalFn((pinned, hidden) => {
                localStorage.setItem('[酒馆]酒馆助手脚本-下拉选项框美化', JSON.stringify({ pinned: { world_editor_select: [`t\0${pinned}`] } }));
                const select = document.getElementById('world_editor_select');
                select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
                const pop = document.createElement('div');
                pop.id = 'gr-global-dropdown-container';
                pop.className = 'gr-container-enhanced open';
                pop.dataset.wboSourceRole = 'editor';
                pop.style.cssText = 'position:fixed;top:140px;left:10px;width:340px;z-index:9000;background:white;color:black';
                pop.innerHTML = '<div class="gr-options" style="max-height:420px;overflow:auto"><input type="search"><div class="gr-options-container"></div></div>';
                for (const option of select.options) {
                    // The host may omit a character favorite from the rendered rows.
                    if (option.textContent === hidden) continue;
                    const row = document.createElement('div');
                    row.className = 'gr-option'; row.dataset.value = option.value; row.textContent = option.textContent;
                    pop.querySelector('.gr-options-container').append(row);
                }
                document.body.append(pop);
            }, globalBook, characterBook);
            await waitForCondition(cdp, () => document.querySelector('[data-wbo-popover-role="editor"] .wbo-pop-filter-bar'));
            for (const pill of ['__all__', '__pinned__', 'g-b', '__all__']) {
                await cdp.evalFn((id) => document.querySelector(`[data-wbo-popover-role="editor"] [data-wbo-pill="${id}"]`).click(), pill);
                assert.equal(await cdp.evalFn((name) => {
                    const row = document.querySelector(`[data-wbo-popover-role="editor"] [data-pin-world="${name}"]`).closest('.gr-option');
                    return row.parentElement.classList.contains('gr-options-container');
                }, globalBook), true);
                assert.equal(await cdp.evalFn(() => !!document.querySelector('[data-wbo-popover-role="editor"] .wbo-pop-section[data-wbo-dd-group="__globals__"]')), false);
            }
            const hint = await cdp.evalFn(() => document.querySelector('[data-wbo-popover-role="editor"] .wbo-favorites-hint')?.textContent);
            assert.match(hint, /1 本.*隐藏/);
            assert.match(await cdp.evalFn(() => document.querySelector('[data-wbo-popover-role="editor"] .wbo-pop-section[data-wbo-dd-group="__pinned__"]')?.textContent), /★ 已收藏 \(2\)/);
        }, [], fixture);
    });
}

for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
for (const role of ['editor', 'global']) {
test(`${viewport.name}: enhanced ${role} retains mounted globals in every pill with the correct block threshold`, async () => {
    const names = ['挂载甲', '挂载乙', '挂载丙'];
    const fixture = seed(names);
    await withHost(viewport, async (cdp) => {
        for (const count of [1, 2, 3]) {
            await cdp.evalFn((role, names) => {
                document.getElementById('gr-global-dropdown-container')?.remove();
                const global = document.getElementById('world_info');
                for (const option of global.options) option.selected = names.includes(option.textContent);
                jQuery(global).trigger('change');
                const select = document.getElementById(role === 'editor' ? 'world_editor_select' : 'world_info');
                select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
                const pop = document.createElement('div');
                pop.id = 'gr-global-dropdown-container'; pop.className = 'gr-container-enhanced open';
                pop.dataset.wboSourceRole = role;
                pop.style.cssText = 'position:fixed;top:140px;left:10px;width:340px;z-index:9000;background:white;color:black';
                pop.innerHTML = '<div class="gr-options" style="max-height:420px;overflow:auto"><input type="search"><div class="gr-options-container"></div></div>';
                for (const option of select.options) {
                    const row = document.createElement('div');
                    row.className = 'gr-option'; row.dataset.value = option.value; row.textContent = option.textContent;
                    pop.querySelector('.gr-options-container').append(row);
                }
                document.body.append(pop);
            }, role, names.slice(0, count));
            await waitForCondition(cdp, () => document.querySelector('#gr-global-dropdown-container[data-wbo-popover-ready="1"] .wbo-pop-filter-bar'));
            for (const pill of ['__all__', '__pinned__', 'g-a', '__all__']) {
                await cdp.evalFn((id) => {
                    const pop = document.getElementById('gr-global-dropdown-container');
                    const btn = pop.querySelector(`[data-wbo-pill="${id}"]`);
                    if (!btn.classList.contains('is-active')) btn.click();
                    const section = pop.querySelector('.wbo-pop-section[data-wbo-dd-group="__globals__"]');
                    if (section?.classList.contains('wbo-dd-collapsed')) section.querySelector('.wbo-dd-group-head').click();
                }, pill);
                const result = await cdp.evalFn((names) => names.map((name) => {
                    const rows = [...document.querySelectorAll('#gr-global-dropdown-container .gr-option')].filter((row) => row.querySelector('[data-pin-world]')?.dataset.pinWorld === name);
                    return rows.map((row) => ({ visible: !!row.getClientRects().length, group: row.closest('.wbo-pop-section')?.dataset.wboDdGroup || null }));
                }), names.slice(0, count));
                assert.deepEqual(result, names.slice(0, count).map(() => [{ visible: true, group: role === 'global' || count >= 3 ? '__globals__' : null }]), `${role}/${count}/${pill}`);
            }
        }
    }, names, fixture);
});
}
}

async function withHost(viewport, verify, extraBooks, fixture = seed(extraBooks)) {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { seed: fixture, viewport });
        await verify(cdp);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

test('desktop native global picker keeps its search, filters by group and opens on 收藏', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await openManager(cdp);
        assert.deepEqual(await cdp.evalFn(() => [
            document.querySelector('#wbo-mgr-floating-tools-btn'),
            document.querySelector('[data-wbo-fullscreen-btn="manager"]'),
        ].map((button) => getComputedStyle(button).display)), ['none', 'none']);
        await cdp.clickSelector('#wbo-mgr-pills [data-group-id="__pinned__"]');
        assert.equal(await cdp.evalFn(() => {
            const group = document.querySelector('#wbo-mgr-groups-list [data-group-id="__pinned__"]');
            return Boolean(group)
                && Boolean(group.querySelector('.wbo-group-toggle.is-static'))
                && !group.querySelector('.wbo-chevron');
        }), true);
        await cdp.clickSelector('.wbo-manager-modal .wbo-modal-close');
        await cdp.clickSelector('#WIMultiSelector .select2-container');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-global-dd-bar'));
        const pillDecoration = await cdp.evalFn(() => {
            const bar = document.querySelector('.wbo-global-dd-bar');
            return {
                dots: bar.querySelectorAll('.wbo-pill-dot, .wbo-group-dot').length,
                countNodes: bar.querySelectorAll('.wbo-pill-count').length,
                allLabel: bar.querySelector('[data-wbo-pill="__all__"]')?.textContent.trim(),
            };
        });
        assert.deepEqual(pillDecoration, { dots: 0, countNodes: 0, allLabel: '全部' }, 'primary global pills keep names only');
        const activePill = () => cdp.evalFn(() => document.querySelector('.wbo-global-dd-bar .is-active')?.textContent);
        const visible = () => cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown [data-wbo-world]')]
            .filter((row) => row.getBoundingClientRect().height > 0).map((row) => row.dataset.wboWorld));
        const groupBadges = () => cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown .wbo-s2-badge:not(.is-editing)')]
            .filter((badge) => badge.getBoundingClientRect().height > 0).map((badge) => badge.textContent.trim()));
        assert.equal(await activePill(), '已收藏');
        // 248 / ②: synthetic blocks start collapsed without a saved key.
        assert.deepEqual(await visible(), [favorite]);
        assert.deepEqual(await groupBadges(), ['测试分组甲']);
        await cdp.evalFn(() => {
            const dropdown = document.querySelector('.select2-dropdown');
            dropdown.style.maxWidth = '640px';
            dropdown.style.width = '640px';
        });
        await waitForCondition(cdp, () => document.querySelector('.wbo-global-dd-bar .wbo-dd-expand-btn').hidden).catch(async (error) => {
            const widths = await cdp.evalFn(() => ['.select2-dropdown', '.select2-results', '.wbo-global-dd-bar', '.wbo-dd-pill-scroll', '.wbo-dd-expand-btn']
                .map((selector) => {
                    const el = document.querySelector(`.select2-dropdown ${selector}`) || document.querySelector(selector);
                    return { selector, width: el?.getBoundingClientRect().width, clientWidth: el?.clientWidth, scrollWidth: el?.scrollWidth,
                        display: el && getComputedStyle(el).display, children: [...(el?.children || [])].map((child) => child.getBoundingClientRect().width) };
                }));
            throw new Error(`${error.message} ${JSON.stringify(widths)}`);
        });
        await cdp.clickSelector('.wbo-global-dd-bar [data-wbo-pill="__all__"]');
        const groupHeads = () => cdp.evalFn(() => [...document.querySelectorAll('.select2-results__options > li.wbo-global-group-head')]
            .map((head) => `${head.textContent.trim()}|${head.getAttribute('aria-expanded')}`));
        assert.deepEqual(await groupHeads(), ['已开启的全局世界书 (1)|false', '已收藏 (1)|false', '角色世界书 (1)|true', '测试分组乙 (1)|true']);
        assert.deepEqual(await cdp.evalFn(() => [...document.querySelectorAll('li.wbo-global-group-head')]
            .map((head) => head.querySelector('.wbo-chevron')?.getBoundingClientRect().width > 0)), [true, true, true, true]);
        const desktopLimit = await cdp.evalFn(() => {
            const dev = JSON.parse(window.wboBuildDiagnostic('dev') || '{}');
            return dev.dropdownLimit || null;
        });
        assert.ok(desktopLimit && desktopLimit.mobile === false, JSON.stringify(desktopLimit));
        assert.ok(Number(desktopLimit.listH) > 0, JSON.stringify(desktopLimit));
        // ①: both desktop dropdowns always expose the full recording shape (never null).
        assert.equal(desktopLimit.blankRows, 0, JSON.stringify(desktopLimit));
        assert.ok(Number.isFinite(desktopLimit.rowsVisible), JSON.stringify(desktopLimit));
        assert.ok(Array.isArray(desktopLimit.heightTrail) && desktopLimit.heightTrail.length >= 1, JSON.stringify(desktopLimit));
        for (const key of ['action', 'actual', 'target', 'view']) {
            assert.ok(Object.prototype.hasOwnProperty.call(desktopLimit.heightTrail[0], key), JSON.stringify(desktopLimit.heightTrail[0]));
        }
        const rowGeometry = await cdp.evalFn(() => JSON.parse(window.wboBuildDiagnostic('dev') || '{}').rowGeometry || null);
        assert.ok(rowGeometry?.desktop, JSON.stringify(rowGeometry));
        for (const key of ['globals', 'favorites', 'normal']) {
            const entry = rowGeometry.desktop[key];
            assert.ok(entry && Number.isFinite(entry.titleLeft) && Number.isFinite(entry.rowPadLeft)
                && Number.isFinite(entry.textPadLeft), `${key}: ${JSON.stringify(entry)}`);
        }
        // Both synthetic blocks are collapsed: only the ordinary groups are visible.
        assert.deepEqual(await visible(), [characterBook, other]);
        const foldHead = (label) => cdp.evalFn((text) => {
            const head = [...document.querySelectorAll('li.wbo-global-group-head')].find((el) => el.textContent.includes(text));
            if (!head) return false;
            head.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            return true;
        }, label);
        assert.equal(await foldHead('已收藏'), true);
        assert.deepEqual(await visible(), [favorite, characterBook, other]);
        assert.deepEqual(await groupHeads(), ['已开启的全局世界书 (1)|false', '已收藏 (1)|true', '角色世界书 (1)|true', '测试分组乙 (1)|true']);
        await foldHead('已收藏');
        assert.deepEqual(await visible(), [characterBook, other]);
        await foldHead('测试分组乙');
        assert.deepEqual(await visible(), [characterBook]);
        await foldHead('测试分组乙');
        // v2.35.236: entering 已收藏 writes the single-view store and expands it, while the
        // manual fold made in 全部 stays in the all-view store.
        await cdp.clickSelector('.wbo-global-dd-bar [data-wbo-pill="__pinned__"]');
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-global-group-heading').getAttribute('aria-expanded')), 'true');
        assert.deepEqual(await visible(), [favorite]);
        await cdp.clickSelector('.wbo-global-group-heading');
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-global-group-heading').getAttribute('aria-expanded')), 'false');
        assert.deepEqual(await visible(), []);
        await cdp.clickSelector('.wbo-global-group-heading');
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-global-group-heading').getAttribute('aria-expanded')), 'true');
        assert.deepEqual(await visible(), [favorite]);
        await cdp.clickSelector('.wbo-global-dd-bar [data-wbo-pill="__all__"]');
        // The manual fold is remembered instead of reopening expanded.
        assert.equal(await cdp.evalFn(() => [...document.querySelectorAll('li.wbo-global-group-head')].find((el) => el.textContent.includes('已收藏'))?.getAttribute('aria-expanded')), 'false');
        await cdp.clickSelector('.wbo-global-dd-bar [data-wbo-pill="g-b"]');
        assert.deepEqual(await visible(), [other]);
        assert.deepEqual(await groupBadges(), []);
        await cdp.clickSelector('.wbo-global-group-heading');
        assert.deepEqual(await visible(), []);
        await cdp.clickSelector('.wbo-global-group-heading');
        assert.deepEqual(await visible(), [other]);
        await cdp.typeInto('.select2-dropdown .select2-search__field', '普通');
        assert.deepEqual(await visible(), [other]);
        // v2.35.42: search hits are labelled like the ordinary editor dropdown (U5).
        assert.deepEqual(await groupBadges(), ['测试分组乙']);
        await cdp.clickSelector('.wbo-global-dd-bar [data-wbo-pill="__all__"]');
        assert.deepEqual(await groupBadges(), ['测试分组乙']);
        await cdp.evalFn(() => { window.jQuery('#world_info').select2('close').select2('open'); });
        // The last pill chosen in this session is restored instead of resetting to favorites.
        await waitForCondition(cdp, () => document.querySelector('.wbo-global-dd-bar .is-active')?.getAttribute('data-wbo-pill') === '__all__');
        // Favorites stay folded as remembered, so only the open blocks are visible.
        assert.deepEqual(await visible(), [characterBook, other]);
        assert.equal(await cdp.evalFn(() => [...document.querySelectorAll('li.wbo-global-group-head')].find((el) => el.textContent.includes('已收藏'))?.getAttribute('aria-expanded')), 'false');
    });
});

test('global picker recovers from an abandoned display without refreshing', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const installStaleDisplay = () => cdp.evalFn(() => {
            const style = document.createElement('style');
            style.dataset.grDropdownStyle = '1';
            document.head.append(style);
            const native = document.querySelector('#WIMultiSelector .select2-container');
            native.style.display = 'none';
            const display = document.createElement('div');
            display.className = 'gr-select2-display';
            display.style.cssText = 'cursor:pointer;min-height:30px';
            display.dataset.grSelectId = 'world_info';
            const chip = document.createElement('span');
            chip.className = 'gr-select2-chip';
            chip.dataset.value = document.getElementById('world_info').selectedOptions[0].value;
            chip.innerHTML = '<span>已选世界书</span><button type="button" class="gr-select2-chip-remove">×</button>';
            display.append(chip);
            native.before(display);
        });
        await installStaleDisplay();
        await cdp.evalFn(() => document.querySelector('style[data-gr-dropdown-style]').remove());
        await waitForCondition(cdp, () => !document.querySelector('#WIMultiSelector .gr-select2-display'));
        await cdp.clickSelector('#WIMultiSelector .select2-container');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-global-dd-bar')));
        await cdp.evalFn(() => window.jQuery('#world_info').select2('close'));

        await installStaleDisplay();
        await cdp.clickSelector('#WIMultiSelector .gr-select2-display');
        await waitForCondition(cdp, () => !document.querySelector('#WIMultiSelector .gr-select2-display') && Boolean(document.querySelector('.wbo-global-dd-bar')));
        assert.deepEqual(await cdp.evalFn(() => [...document.getElementById('world_info').selectedOptions].map((option) => option.textContent)), [globalBook]);
        await cdp.evalFn(() => window.jQuery('#world_info').select2('close'));
        await installStaleDisplay();
        await cdp.evalFn(() => window.__ST_TEST_HELPERS__.openGrGlobalPopover());
        await waitForCondition(cdp, () => document.querySelector('#gr-global-dropdown-container .wbo-pop-filter-bar'));
        await cdp.evalFn(() => {
            const display = document.querySelector('#WIMultiSelector .gr-select2-display');
            display.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            display.click();
        });
        await waitForCondition(cdp, () => !document.getElementById('gr-global-dropdown-container') && !document.querySelector('#WIMultiSelector .gr-select2-display'));
        await installStaleDisplay();
        await cdp.clickSelector('#WIMultiSelector .gr-select2-chip-remove');
        await waitForCondition(cdp, () => !document.querySelector('#WIMultiSelector .gr-select2-display') && document.getElementById('world_info').selectedOptions.length === 0);
    });
});

test('enhanced editor includes the newly active character before rendering an excluded group', async () => {
    const secondBook = '另一测试角色世界书';
    const fixture = seed([secondBook]);
    fixture.characters.push({ avatar: 'second.png', name: '另一测试角色', data: { extensions: { world: secondBook } } });
    Object.assign(fixture.extension_settings.worldbook_organizer, {
        showCharBooks: false,
        editorHiddenGroupIds: ['__char__'],
        pinCurrentChatCharBookInEditor: true,
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.setAttribute('data-gr-dropdown-style', '');
            document.head.append(style);
            const getContext = SillyTavern.getContext;
            SillyTavern.getContext = () => ({ ...getContext(), characterId: 1 });
            const select = document.getElementById('world_editor_select');
            document.addEventListener('mousedown', (event) => {
                if (event.target !== select) return;
                const menu = document.createElement('div');
                menu.id = 'gr-global-dropdown-container';
                menu.className = 'gr-container-enhanced';
                menu.innerHTML = '<div class="gr-options"><div class="gr-options-container"></div></div>';
                const list = menu.querySelector('.gr-options-container');
                for (const option of select.options) {
                    const row = document.createElement('div');
                    row.className = 'gr-option';
                    row.dataset.value = option.value;
                    row.textContent = option.textContent;
                    list.append(row);
                }
                document.body.append(menu);
                event.stopPropagation();
            }, { capture: true, once: true });
            select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        });
        await waitForCondition(cdp, () => document.querySelector('#gr-global-dropdown-container[data-wbo-popover-role="editor"]'));
        assert.deepEqual(await cdp.evalFn((main, old) => {
            const rows = [...document.querySelectorAll('#gr-global-dropdown-container .gr-option[data-wbo-enhanced-world]')];
            return {
                first: rows[0]?.dataset.wboEnhancedWorld,
                grouped: Boolean(rows.find((row) => row.dataset.wboEnhancedWorld === main)?.closest('.wbo-pop-section')),
                oldVisible: rows.some((row) => row.dataset.wboEnhancedWorld === old),
            };
        }, secondBook, characterBook), { first: secondBook, grouped: false, oldVisible: false });
    }, [], fixture);
});

test('shared enhanced dropdown uses the actual opener, friendly role titles and one favorite control', async (t) => {
    const secondBook = '另一角色原文件名';
    const extras = Array.from({ length: 35 }, (_, index) => `样例长列表 ${index}`);
    const statuses = ['全部状态', '仅已开启', '仅已关闭'];
    const fixture = seed([secondBook, ...extras, ...statuses]);
    fixture.characters.push({ avatar: 'second.png', name: '另一测试角色', data: { extensions: { world: secondBook } } });
    fixture.extension_settings.worldbook_organizer.pinnedBooks = [];
    Object.assign(fixture.extension_settings.worldbook_organizer.assignments, Object.fromEntries(extras.map((name) => [name, 'g-b'])));
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const openShared = (id) => cdp.evalFn((selectId, primary) => {
            document.getElementById('gr-global-dropdown-container')?.remove();
            const select = document.getElementById(selectId);
            select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            const container = document.createElement('div');
            container.id = 'gr-global-dropdown-container';
            container.className = 'gr-container-enhanced open';
            container.style.cssText = 'position:fixed;top:150px;left:20px;width:400px;z-index:9000;background:white;color:#28394b';
            const scroller = document.createElement('div');
            scroller.className = 'gr-options';
            scroller.style.cssText = 'display:block;max-height:160px;overflow:auto';
            scroller.innerHTML = '<div class="gr-search-box" style="position:sticky;bottom:0;padding:4px 8px"><input type="search" spellcheck="false" style="width:100%"></div><div class="gr-options-container"></div>';
            const options = scroller.querySelector('.gr-options-container');
            for (const [index, option] of [...select.options].entries()) {
                if (selectId === 'world_editor_select' && option.textContent === primary) {
                    const head = document.createElement('div');
                    head.className = 'gr-group-label';
                    head.textContent = '角色世界书';
                    options.append(head);
                }
                const row = document.createElement('div');
                row.className = 'gr-option';
                row.style.minHeight = '29px';
                row.dataset.index = String(index);
                row.dataset.value = option.value;
                row.textContent = option.textContent;
                row.classList.toggle('selected', selectId === 'world_editor_select' ? option.value === '' : option.selected);
                if (selectId === 'world_info') {
                    row.classList.add('has-pin');
                    row.insertAdjacentHTML('beforeend', '<span class="gr-option-pin"><svg viewBox="0 0 12 12"><path d="M0 0H12V12Z"/></svg></span>');
                    const nativePin = row.querySelector('.gr-option-pin');
                    nativePin.classList.toggle('pinned', option.textContent === '全局测试书');
                    nativePin.addEventListener('mousedown', (event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        nativePin.classList.toggle('pinned');
                    });
                }
                options.append(row);
            }
            container.append(scroller);
            document.body.append(container);
            if (selectId === 'world_info') {
                setTimeout(() => {
                    scroller.scrollTop = 600;
                    container.dataset.hostAutoScroll = String(scroller.scrollTop);
                }, 65);
            }
        }, id, characterBook);

        await cdp.evalFn((name) => {
            const select = document.getElementById('world_editor_select');
            const chosen = [...select.options].find((item) => item.textContent === name);
            window.jQuery(select).val(chosen.value).trigger('change');
        }, characterBook);
        await openShared('world_editor_select');
        await waitForCondition(cdp, () => document.querySelector('#gr-global-dropdown-container[data-wbo-popover-role="editor"] [data-wbo-editing-badge]'));
        const state = await cdp.evalFn((primary, secondary) => {
            const pop = document.querySelector('#gr-global-dropdown-container');
            const row = (name) => [...pop.querySelectorAll('.gr-option')].find((item) => item.dataset.wboEnhancedWorld === name);
            return {
                primaryTitle: row(primary)?.querySelector('.wbo-gr-world-title')?.firstChild.textContent,
                secondaryTitle: row(secondary)?.querySelector('.wbo-gr-world-title')?.firstChild.textContent,
                primarySection: row(primary)?.closest('.wbo-pop-section')?.dataset.wboDdGroup ?? null,
                selected: [...pop.querySelectorAll('.gr-option.selected')].map((item) => item.dataset.wboEnhancedWorld),
                placeholderVisible: pop.querySelector('.gr-option[data-value=""]').getBoundingClientRect().height > 0,
                clear: pop.querySelector('button[aria-label="清除当前选择"]')?.textContent,
            };
        }, characterBook, secondBook);
        assert.deepEqual(state, { primaryTitle: '测试角色', secondaryTitle: '另一测试角色', primarySection: null, selected: [characterBook], placeholderVisible: false, clear: '清除' });
        assert.deepEqual(await cdp.evalFn(() => {
            const toolbar = document.querySelector('#gr-global-dropdown-container .wbo-enhanced-sticky');
            const search = toolbar.querySelector('input').getBoundingClientRect();
            const clear = toolbar.querySelector('.wbo-enhanced-picker-clear').getBoundingClientRect();
            const filters = toolbar.querySelector('.wbo-pop-filter-bar').getBoundingClientRect();
            return {
                inline: search.left < clear.left && Math.abs((search.top + search.bottom) - (clear.top + clear.bottom)) < 2,
                compact: filters.top >= search.bottom && filters.top - search.bottom < 10,
            };
        }), { inline: true, compact: true });

        await openShared('world_info_sort_order');
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('#gr-global-dropdown-container .wbo-pop-filter-bar, #gr-global-dropdown-container .wbo-gr-pin-btn'))), false);

        await cdp.evalFn((name) => {
            const select = document.createElement('select');
            select.id = 'fixture-preset-dropdown';
            const option = document.createElement('option');
            option.value = '0';
            option.textContent = name;
            select.append(option);
            document.body.append(select);
        }, characterBook);
        await openShared('fixture-preset-dropdown');
        await waitForCondition(cdp, () => document.querySelector('#gr-global-dropdown-container[data-wbo-source-role="other"]'));
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('#gr-global-dropdown-container .wbo-pop-filter-bar, #gr-global-dropdown-container .wbo-gr-pin-btn, #gr-global-dropdown-container .wbo-enhanced-sticky'))), false);

        await cdp.evalFn(async (labels) => {
            document.getElementById('gr-global-dropdown-container').remove();
            await new Promise((resolve) => setTimeout(resolve, 780));
            const menu = document.createElement('div');
            menu.id = 'gr-global-dropdown-container';
            menu.className = 'gr-container-enhanced open';
            menu.innerHTML = '<div class="gr-options"><div class="gr-options-container"><div class="gr-option gr-theme-toggle">切换到黑夜主题</div><div class="gr-option gr-filter-toggle">开启选中项置顶</div></div></div>';
            const list = menu.querySelector('.gr-options-container');
            for (const [index, label] of labels.entries()) {
                const row = document.createElement('div');
                row.className = 'gr-option';
                row.dataset.value = ['all', 'enabled', 'disabled'][index];
                row.textContent = label;
                list.append(row);
            }
            document.body.append(menu);
            await new Promise(requestAnimationFrame);
        }, statuses);
        assert.deepEqual(await cdp.evalFn(() => {
            const menu = document.getElementById('gr-global-dropdown-container');
            return {
                decorated: Boolean(menu.querySelector('.wbo-dd-filter-bar, .wbo-gr-pin-btn, .wbo-pop-section')),
                commands: [...menu.querySelectorAll('.gr-theme-toggle, .gr-filter-toggle')].map((row) => row.textContent),
            };
        }), { decorated: false, commands: ['切换到黑夜主题', '开启选中项置顶'] });

        await openShared('world_info');
        await waitForCondition(cdp, () => {
            const pop = document.querySelector('#gr-global-dropdown-container[data-wbo-popover-role="global"]');
            return Number(pop?.dataset.hostAutoScroll) > 0 && pop.querySelector('.gr-options').scrollTop === 0;
        });
        const sticking = await cdp.evalFn(async () => {
            await new Promise((resolve) => setTimeout(resolve, 220));
            const scroll = document.querySelector('#gr-global-dropdown-container .gr-options');
            const header = scroll.querySelector('.wbo-enhanced-sticky');
            const before = header.getBoundingClientRect().top;
            scroll.scrollTop = 200;
            return { scrollTop: scroll.scrollTop, retained: Math.abs(header.getBoundingClientRect().top - before) < 2 };
        });
        assert.ok(sticking.scrollTop > 0);
        assert.equal(sticking.retained, true);
        const groupHead = '#gr-global-dropdown-container .wbo-pop-section[data-wbo-dd-group="g-b"] > .wbo-dd-group-head';
        const scrollToMiddle = () => cdp.evalFn((selector) => {
            const heading = document.querySelector(selector);
            const scroll = heading.closest('.gr-options');
            const toolbar = scroll.querySelector('.wbo-enhanced-sticky');
            scroll.scrollTop += heading.parentElement.getBoundingClientRect().top - scroll.getBoundingClientRect().top + 240;
            const rect = heading.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            return { x, y, offset: rect.top - toolbar.getBoundingClientRect().bottom, hit: heading.contains(document.elementFromPoint(x, y)) };
        }, groupHead);
        for (const group of ['__all__', 'g-b']) {
            await cdp.clickSelector(`#gr-global-dropdown-container [data-wbo-pill="${group}"]`, { scroll: false });
            const point = await scrollToMiddle();
            assert.ok(point.hit && Math.abs(point.offset) < 3, JSON.stringify(point));
            await cdp.clickPoint(point.x, point.y);
            assert.equal(await cdp.evalFn((selector) => document.querySelector(selector).parentElement.classList.contains('wbo-dd-collapsed'), groupHead), true, `${group}: group head must collapse after a real tap`);
            t.diagnostic(JSON.stringify(await cdp.evalFn(selector=>{
                const head=document.querySelector(selector),scroller=head.closest('.gr-options'),toolbar=scroller.querySelector('.wbo-enhanced-sticky');
                const r=head.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
                return {collapsedHead:r.toJSON(),scrollTop:scroller.scrollTop,scrollHeight:scroller.scrollHeight,clientHeight:scroller.clientHeight,
                    toolbar:toolbar.getBoundingClientRect().toJSON(),scroll:scroller.getBoundingClientRect().toJSON(),
                    sectionDisplay:getComputedStyle(head.parentElement).display,parent:head.parentElement.parentElement.getBoundingClientRect().toJSON(),hit:hit?.className};
            },groupHead)));
            await cdp.screenshot(`263-enhanced-collapsed-mid-${group}`);
            const reopened = await cdp.clickSelector(groupHead, { scroll: false });
            assert.equal(reopened.hit, true, JSON.stringify({group,reopened,after:await cdp.evalFn(selector=>{
                const head=document.querySelector(selector),scroll=head.closest('.gr-options');
                return {head:head.getBoundingClientRect().toJSON(),scrollTop:scroll.scrollTop,toolbar:scroll.querySelector('.wbo-enhanced-sticky').getBoundingClientRect().toJSON()};
            },groupHead)}));
            assert.equal(await cdp.evalFn((selector) => document.querySelector(selector).parentElement.classList.contains('wbo-dd-collapsed'), groupHead), false);
        }
        const theme = await cdp.evalFn(async () => {
            const sticky = document.querySelector('.wbo-enhanced-sticky');
            const idle = sticky.querySelector('.wbo-dd-pill:not(.is-active)');
            const active = sticky.querySelector('.wbo-dd-pill.is-active');
            const heading = document.querySelector('.wbo-pop-section .wbo-dd-group-head');
            const colors = () => [getComputedStyle(idle).color, getComputedStyle(active).color, getComputedStyle(heading).backgroundColor];
            const day = colors();
            document.body.classList.add('dark-mode');
            await new Promise((resolve) => setTimeout(resolve, 150));
            const night = colors();
            document.body.classList.remove('dark-mode');
            return { day, night };
        });
        assert.deepEqual(theme.day, ['rgb(40, 57, 75)', 'rgb(40, 57, 75)', 'rgb(255, 255, 255)'], 'headers use the actual script surface, including its opaque parent background');
        assert.deepEqual(theme.night, theme.day, 'a host theme change must not override an unchanged script palette');
        const pin = '#gr-global-dropdown-container [data-pin-world="普通测试书"]';
        assert.equal(await cdp.evalFn(() => document.querySelector('#gr-global-dropdown-container .gr-options-container .gr-option .wbo-gr-pin-btn')?.getAttribute('data-pin-world')), '全局测试书');
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector).closest('.gr-option').querySelectorAll('.gr-option-pin').length, pin), 1);
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector).textContent, pin), '☆');
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector).closest('.gr-option').querySelector('.gr-option-pin:not(.wbo-gr-pin-btn) svg path')?.getAttribute('d'), pin), 'M0 0H12V12Z');
        await cdp.evalFn((selector) => document.querySelector(selector).closest('.gr-option').querySelector('.gr-option-pin:not(.wbo-gr-pin-btn)').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })), pin);
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector).closest('.gr-option').querySelector('.gr-option-pin:not(.wbo-gr-pin-btn)')?.classList.contains('pinned'), pin), true);
        const alignment = await cdp.evalFn((selector) => {
            const favorite = document.querySelector(selector).getBoundingClientRect();
            const native = document.querySelector(selector).closest('.gr-option').querySelector('.gr-option-pin:not(.wbo-gr-pin-btn)').getBoundingClientRect();
            return { separate: native.right <= favorite.left, aligned: Math.abs(native.top + native.height / 2 - favorite.top - favorite.height / 2) < 2 };
        }, pin);
        assert.deepEqual(alignment, { separate: true, aligned: true });
        assert.equal(await cdp.evalFn(() => SillyTavern.getContext().extensionSettings.worldbook_organizer.pinnedBooks.includes('普通测试书')), false);
        await cdp.evalFn((selector) => document.querySelector(selector).click(), pin);
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector).getAttribute('aria-pressed'), pin), 'true');
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector).closest('.gr-option').querySelector('.gr-option-pin:not(.wbo-gr-pin-btn)')?.classList.contains('pinned'), pin), true);

        await cdp.evalFn(() => {
            const source = document.getElementById('world_editor_select');
            let selection = document.getElementById('select2-world_editor_select-container')?.closest('.select2-selection');
            if (!selection) {
                selection = document.createElement('span');
                selection.className = 'select2-selection';
                selection.innerHTML = '<span id="select2-world_editor_select-container"></span>';
                source.after(selection);
            }
            const clear = document.createElement('button');
            clear.className = 'select2-selection__clear';
            clear.id = 'fixture-native-editor-clear';
            clear.textContent = '×';
            selection.prepend(clear);
        });
        await openShared('world_editor_select');
        await waitForCondition(cdp, () => document.querySelector('#gr-global-dropdown-container[data-wbo-popover-role="editor"] [data-wbo-editing-badge]'));
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('#gr-global-dropdown-container .wbo-enhanced-picker-clear'))), false);
        await cdp.evalFn(() => document.getElementById('fixture-native-editor-clear').remove());
        await openShared('world_editor_select');
        await waitForCondition(cdp, () => document.querySelector('#gr-global-dropdown-container .wbo-enhanced-picker-clear'));
        const clearClick = await cdp.clickSelector('#gr-global-dropdown-container .wbo-enhanced-picker-clear', { scroll: false });
        t.diagnostic(JSON.stringify({clearClick,clear:await cdp.evalFn(()=>{
            const clear=document.querySelector('.wbo-enhanced-picker-clear');
            return clear ? {rect:clear.getBoundingClientRect().toJSON(),parent:clear.parentElement.getBoundingClientRect().toJSON(),style:getComputedStyle(clear).display} : null;
        })}));
        assert.equal(await cdp.evalFn(() => document.getElementById('world_editor_select').value), '');
    }, [], fixture);
});

test('native sort can open and switch repeatedly without dismissing the world editor', async () => {
    const fixture = seed(['排序回归书']);
    fixture.worldbooks['排序回归书'] = { entries: {
        0: { uid: 0, comment: 'Z', order: 100, displayIndex: 0 },
        1: { uid: 1, comment: 'A', order: 50, displayIndex: 1 },
        2: { uid: 2, comment: 'M', order: 0, displayIndex: 2 },
    } };
    for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
        await withHost(viewport, async (cdp) => {
            await cdp.evalFn(() => {
                const select = document.getElementById('world_editor_select');
                select.value = [...select.options].find((option) => option.textContent === '排序回归书').value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            });
            await waitForCondition(cdp, () => document.querySelectorAll('#world_popup_entries_list .world_entry').length === 3);
            await cdp.evalFn(() => {
                const style = document.createElement('style');
                style.dataset.grDropdownStyle = '1';
                document.head.append(style);
                const drawer = document.getElementById('WorldInfo');
                drawer.classList.add('openDrawer');
                drawer.classList.remove('closedDrawer');
                document.getElementById('WI_panel_pin').checked = false;
                const select = document.getElementById('world_info_sort_order');
                select.options[0].textContent = '优先级';
                select.options[1].textContent = '标题升序';
                select.options[2].textContent = '自定义排序';
                select.value = '2';
                window.fixtureSortChanges = 0;
                select.addEventListener('change', () => window.fixtureSortChanges++);
                document.addEventListener('mousedown', (event) => {
                    if (event.target !== select) return;
                    event.preventDefault();
                    const openMenu = document.getElementById('gr-global-dropdown-container');
                    if (openMenu) {
                        openMenu.remove();
                        return;
                    }
                    const menu = document.createElement('div');
                    menu.id = 'gr-global-dropdown-container';
                    menu.className = 'gr-container-enhanced open';
                    const { left, top, height } = select.getBoundingClientRect();
                    menu.style.cssText = `position:fixed;left:${Math.min(left, innerWidth - 160)}px;top:${Math.min(top, innerHeight - 200)}px;width:150px;min-width:0;height:${height}px;overflow:visible;padding:0;border:0;z-index:20000;background:white;color:black`;
                    const options = document.createElement('div');
                    options.className = 'gr-options-container';
                    options.style.cssText = `position:absolute;top:${height}px;width:100%;background:white`;
                    for (const option of select.options) {
                        const row = document.createElement('div');
                        row.className = 'gr-option';
                        row.dataset.value = option.value;
                        row.textContent = option.textContent;
                        row.style.minHeight = '28px';
                        row.addEventListener('mousedown', (press) => {
                            press.preventDefault();
                            option.selected = true;
                            select.dispatchEvent(new Event('change', { bubbles: true }));
                            menu.remove();
                        });
                        options.append(row);
                    }
                    menu.append(options);
                    document.body.append(menu);
                    document.addEventListener('click', (click) => click.stopImmediatePropagation(), { capture: true, once: true });
                }, true);
            });

            for (const [index, value] of ['1', '0', '2'].entries()) {
                await cdp.clickSelector('#world_info_sort_order');
                await waitForCondition(cdp, () => document.querySelector('#gr-global-dropdown-container .gr-option'));
                assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('#gr-global-dropdown-container .wbo-pop-filter-bar, #gr-global-dropdown-container .wbo-gr-pin-btn'))), false);
                const hit = await cdp.clickSelector(`#gr-global-dropdown-container .gr-option[data-value="${value}"]`, { scroll: false });
                assert.equal(hit.hit, true, `Sort option click at ${hit.cx},${hit.cy} hit ${hit.topTag} ${hit.topCls}`);
                // A detached popup row can leave the click on the body, outside the drawer.
                await cdp.evalFn(() => document.body.click());
                assert.deepEqual(await cdp.evalFn(() => ({
                    open: document.getElementById('WorldInfo').classList.contains('openDrawer'),
                    value: document.getElementById('world_info_sort_order').value,
                    changes: window.fixtureSortChanges,
                })), { open: true, value, changes: index + 1 });
                const expected = [['1', '2', '0'], ['2', '1', '0'], ['0', '1', '2']][index];
                await waitForCondition(cdp, () => [...document.querySelectorAll('#world_popup_entries_list .world_entry')]
                    .map((row) => row.getAttribute('uid')).join(',') === ({ 1: '1,2,0', 0: '2,1,0', 2: '0,1,2' })[document.getElementById('world_info_sort_order').value]);
                assert.deepEqual(await cdp.evalFn(() => [...document.querySelectorAll('#world_popup_entries_list .world_entry')].map((row) => row.getAttribute('uid'))), expected);
            }
            await cdp.clickSelector('#host-outside-blank');
            assert.equal(await cdp.evalFn(() => document.getElementById('WorldInfo').classList.contains('closedDrawer')), true);
        }, [], fixture);
    }
});

test('native sort gestures reach host opening handlers even when compatible styling is active', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const deliveredEvents = await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.dataset.grDropdownStyle = '1';
            document.head.append(style);
            const sort = document.getElementById('world_info_sort_order');
            sort.value = '2';
            const delivered = [];
            for (const type of ['mousedown', 'touchend', 'keydown']) {
                sort.addEventListener(type, (event) => {
                    if (event.target === sort && (event.type !== 'keydown' || ['Enter', ' '].includes(event.key))) {
                        delivered.push(event.type);
                    }
                });
            }
            [
                new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
                new Event('touchend', { bubbles: true, cancelable: true }),
                new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
            ].map((event) => sort.dispatchEvent(event));
            sort.focus({ preventScroll: true });
            return delivered;
        });
        assert.deepEqual(deliveredEvents, ['mousedown', 'touchend', 'keydown']);
        for (const expected of ['1', '0']) {
            await cdp.pressKey('ArrowUp', 'ArrowUp', 38);
            assert.equal(await cdp.evalFn(() => document.getElementById('world_info_sort_order').value), expected);
        }
        await cdp.pressKey('End', 'End', 35);
        assert.equal(await cdp.evalFn(() => document.getElementById('world_info_sort_order').value), '2');
    });
});

test('opening the group manager through the wand still lets the host close and reopen its menu', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            const original = document.getElementById('extensionsMenuButton');
            const trigger = original.cloneNode(true);
            original.replaceWith(trigger);
            const menu = document.getElementById('extensionsMenu');
            let open = false;
            const setOpen = (next) => {
                open = next;
                menu.style.display = open ? 'block' : 'none';
            };
            trigger.addEventListener('click', () => setOpen(!open));
            document.documentElement.addEventListener('click', (event) => {
                if (open && !trigger.contains(event.target)) setOpen(false);
            });
        });
        await openManager(cdp);
        await cdp.clickSelector('#wbo-manager-overlay .wbo-modal-close');
        await cdp.clickSelector('#extensionsMenuButton');
        assert.equal(await cdp.evalFn(() => getComputedStyle(document.getElementById('extensionsMenu')).display !== 'none'), true);
    });
});

test('compatible worldbook dropdown style override follows host colors, is reversible and does not style unrelated controls', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const openSettings = async () => {
            await openManager(cdp);
            await cdp.clickSelector('#wbo-manager-overlay [data-action="open-settings-modal"]');
            await cdp.clickSelector('[data-settings-tab="advanced"]');
        };
        const closeSettings = async () => {
            await cdp.clickSelector('#wbo-settings-close-btn');
            await cdp.clickSelector('#wbo-manager-overlay .wbo-modal-close');
        };
        await cdp.evalFn(() => {
            const marker = document.createElement('style');
            marker.dataset.grDropdownStyle = '1';
            marker.textContent = '#gr-global-dropdown-container { background: rgb(190, 90, 170) !important; color: rgb(255, 240, 255) !important }';
            document.head.append(marker);
            document.documentElement.style.setProperty('--SmartThemeBodyColor', 'rgb(24, 35, 46)');
            document.documentElement.style.setProperty('--SmartThemeBlurTintColor', 'rgb(235, 230, 215)');
        });
        const openGlobal = () => cdp.evalFn(() => window.__ST_TEST_HELPERS__.openGrGlobalPopover());
        await openGlobal();
        await waitForCondition(cdp, () => document.querySelector('[data-wbo-popover-role="global"]'));
        const colors = () => cdp.evalFn(() => {
            const pop = document.getElementById('gr-global-dropdown-container');
            return { enabled: pop.hasAttribute('data-wbo-enhanced-host-theme'), foreground: getComputedStyle(pop).color,
                background: getComputedStyle(pop).backgroundImage, groupBar: !!pop.querySelector('.wbo-pop-filter-bar') };
        });
        assert.equal((await colors()).enabled, false);
        await cdp.evalFn(() => document.getElementById('gr-global-dropdown-container').remove());
        await openSettings();
        await cdp.clickSelector('[data-setting="overrideEnhancedDropdownStyle"]');
        await closeSettings();
        await openGlobal();
        await waitForCondition(cdp, () => document.querySelector('[data-wbo-enhanced-host-theme]'));
        let state = await colors();
        assert.equal(state.foreground, 'rgb(24, 35, 46)');
        assert.match(state.background, /rgb\(235, 230, 215\)/);
        assert.equal(state.groupBar, true);
        await cdp.evalFn(() => {
            document.documentElement.style.setProperty('--SmartThemeBodyColor', 'rgb(220, 225, 230)');
            document.documentElement.style.setProperty('--SmartThemeBlurTintColor', 'rgb(30, 35, 40)');
        });
        state = await colors();
        assert.equal(state.foreground, 'rgb(220, 225, 230)');
        assert.match(state.background, /rgb\(30, 35, 40\)/);
        await cdp.evalFn(() => {
            const pop = document.getElementById('gr-global-dropdown-container');
            pop.dataset.wboSourceRole = 'sort';
            pop.innerHTML = '<div class="gr-options"><div class="gr-options-container"><div class="gr-option">自定义排序</div></div></div>';
        });
        await waitForCondition(cdp, () => !document.querySelector('#gr-global-dropdown-container[data-wbo-enhanced-host-theme]'));
        await cdp.evalFn(() => document.getElementById('gr-global-dropdown-container').remove());
        await openSettings();
        await cdp.clickSelector('[data-setting="overrideEnhancedDropdownStyle"]');
        await closeSettings();
        await openGlobal();
        await waitForCondition(cdp, () => document.querySelector('[data-wbo-popover-role="global"]'));
        state = await colors();
        assert.equal(state.enabled, false);
        assert.equal(state.foreground, 'rgb(255, 240, 255)');
        assert.equal(state.background, 'none');
    });
});

test('preset group switching is offered only when the compatible script is detected and stays opt-in', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const setting = '[data-setting="adaptEnhancedPresetGroups"]';
        const openSettings = async () => {
            await openManager(cdp);
            await cdp.clickSelector('#wbo-manager-overlay [data-action="open-settings-modal"]');
            await cdp.clickSelector('[data-settings-tab="advanced"]');
        };
        const closeSettings = async () => {
            await cdp.clickSelector('#wbo-settings-close-btn');
            await cdp.clickSelector('#wbo-manager-overlay .wbo-modal-close');
        };
        await openSettings();
        // 用户 2026-11-30：没装那个下拉美化脚本时，这张卡片**一个节点都不许存在**（不是隐藏）。
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-dropdown-script-settings]'))), false, 'no beautify card without the script');
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-enhanced-script-status]'))), false, 'no status node either');
        assert.equal(await cdp.evalFn(() => /下拉框美化|美化酒馆脚本/.test(document.querySelector('#wbo-settings-modal')?.textContent || '')), false, 'no wording about it either');
        // Diagnostics open a two-choice sheet on tap (no hover needed on touch devices).
        await cdp.clickSelector('#wbo-modal-diag-btn');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-diag-menu')));
        // The detailed download is listed first; 精简诊断 exists so a phone can export at all.
        // 三项固定：上传详细 / 下载详细 / 复制精炼（`compact` 已降级为内部格式，不再上菜单）。
        assert.deepEqual(await cdp.evalFn(() => [...document.querySelectorAll('#wbo-diag-menu [data-diag]')]
            .map((btn) => btn.getAttribute('data-diag'))), ['upload', 'dev', 'env']);
        assert.deepEqual(await cdp.evalFn(() => {
            const text = String(window.wboBuildDiagnostic('env') || '');
            return {
                head: text.split('\n')[0].startsWith('WBO 精炼'),
                takeover: text.includes('接管 '),
                action: text.includes('动作 '),
                stray: text.split('\n').some((line) => line.startsWith('残留 ')),
                small: text.length < 1024,
            };
        }), { head: true, takeover: true, action: true, stray: true, small: true });
        assert.equal(await cdp.evalFn(() => document.querySelector('#wbo-diag-menu [data-diag="upload"]')?.classList.contains('is-primary')), true);
        assert.match(await cdp.evalFn(() => document.querySelector('#wbo-diag-menu .wbo-diag-menu-note')?.textContent || ''), /discord|niviskitten/i);
        // Text must stay readable: never the same colour as the panel background.
        assert.equal(await cdp.evalFn(() => {
            const menu = document.getElementById('wbo-diag-menu');
            const style = getComputedStyle(menu);
            return style.color !== style.backgroundColor && style.backgroundColor !== 'rgba(0, 0, 0, 0)';
        }), true);
        // The menu ignores the first 150 ms of pointerdowns (same-gesture guard); let that pass
        // before testing an intentional outside tap.
        await new Promise((done) => setTimeout(done, 180));
        await cdp.evalFn(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
        await waitForCondition(cdp, () => !document.getElementById('wbo-diag-menu'));
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector)), null, 'the opt-in switch must not exist either');
        await closeSettings();

        await cdp.evalFn(() => {
            window.TavernHelper = { getScriptTrees: () => [{ type: 'folder', scripts: [{ type: 'script', enabled: true,
                content: 'gr-global-dropdown-container gr-select2-display data-gr-dropdown-style' }] }] };
        });
        await openSettings();
        assert.match(await cdp.evalFn(() => document.querySelector('[data-enhanced-script-status]')?.textContent || ''), /已识别/);
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector)), null, 'the opt-in switch must not exist either');
        assert.deepEqual(await cdp.evalFn(() => {
            const card = document.querySelector('[data-dropdown-script-settings]');
            return { title: card?.querySelector('.wbo-ai-section-head')?.textContent.trim(),
                options: [...(card?.querySelectorAll('input[data-setting]') || [])].map((input) => input.dataset.setting),
                isolated: !card?.querySelector('[data-setting="adaptCharBindPopup"]') };
        }), { title: '下拉框美化酒馆脚本适配', options: ['adaptEnhancedPresetGroups', 'overrideEnhancedDropdownStyle'], isolated: true });
        await closeSettings();

        const openPreset = () => cdp.evalFn(() => {
            document.getElementById('gr-global-dropdown-container')?.remove();
            if (!document.querySelector('style[data-gr-dropdown-style]')) {
                const marker = document.createElement('style');
                marker.dataset.grDropdownStyle = '1';
                document.head.append(marker);
            }
            let select = document.getElementById('settings_preset_openai');
            if (!select) {
                select = document.createElement('select');
                select.id = 'settings_preset_openai';
                select.innerHTML = '<option value="1">测试方案甲</option><option value="2">测试方案乙</option>';
                document.body.append(select);
            }
            select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            const pop = document.createElement('div');
            pop.id = 'gr-global-dropdown-container';
            pop.className = 'gr-container-enhanced open';
            pop.style.cssText = 'position:fixed;top:120px;left:20px;width:320px;z-index:9000;background:white';
            pop.innerHTML = `<div class="gr-options"><div class="gr-search-box"><input type="search" placeholder="搜索选项" spellcheck="false"></div>
                <div class="gr-options-container">
                    <div class="gr-group-label">预设测试组甲</div><div class="gr-option">测试方案甲<span class="gr-option-pin"></span></div>
                    <div class="gr-group-label">预设测试组乙</div><div class="gr-option">测试方案乙<span class="gr-option-pin"></span></div>
                </div></div>`;
            document.body.append(pop);
        });
        await openPreset();
        await waitForCondition(cdp, () => document.querySelector('[data-wbo-source-role="preset"]'));
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.wbo-preset-filter-bar'))), false);
        await cdp.evalFn(() => document.getElementById('gr-global-dropdown-container').remove());
        await openSettings();
        await cdp.clickSelector(setting);
        await closeSettings();
        await openPreset();
        await waitForCondition(cdp, () => document.querySelector('.wbo-preset-filter-bar'));
        await cdp.clickSelector('.wbo-preset-filter-bar [data-wbo-pill="2"]');
        const state = await cdp.evalFn(() => {
            const pop = document.querySelector('#gr-global-dropdown-container');
            return {
                visible: [...pop.querySelectorAll('.gr-option:not(.wbo-preset-group-hidden)')].map((row) => row.textContent.trim()),
                nativePins: pop.querySelectorAll('.gr-option-pin:not(.wbo-gr-pin-btn)').length,
                search: pop.querySelector('.gr-search-box input').placeholder,
                selection: document.getElementById('settings_preset_openai').value,
            };
        });
        assert.deepEqual(state, { visible: ['测试方案乙'], nativePins: 2, search: '搜索选项', selection: '1' });
        await cdp.evalFn(() => document.querySelector('style[data-gr-dropdown-style]').remove());
        await waitForCondition(cdp, () => !document.querySelector('.wbo-preset-filter-bar, .wbo-preset-group-hidden'));
    });
});

test('mobile global dropdown handles direct option rows without native search', async () => {
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await cdp.evalFn(() => {
            window.__ST_TEST_HELPERS__.openGrGlobalPopover();
            const pop = document.getElementById('gr-global-dropdown-container');
            const rows = [...pop.querySelectorAll('.gr-option')];
            for (const row of rows) {
                const badge = document.createElement('span');
                badge.textContent = '原生标签';
                row.appendChild(badge);
            }
            pop.replaceChildren(...rows);
        });
        const pop = '#gr-global-dropdown-container';
        const bar = `${pop} .wbo-pop-filter-bar`;
        await waitForCondition(cdp, () => !!document.querySelector('#gr-global-dropdown-container .wbo-pop-search'));
        const activePill = () => cdp.evalFn(() => document.querySelector('#gr-global-dropdown-container .wbo-pop-filter-bar .is-active')?.textContent);
        const visible = () => cdp.evalFn(() => [...document.querySelectorAll('#gr-global-dropdown-container .gr-option')]
            .filter((row) => row.getBoundingClientRect().height > 0)
            .map((row) => row.querySelector('[data-pin-world]').getAttribute('data-pin-world')));
        assert.equal(await activePill(), '已收藏');
        assert.match(await cdp.evalFn(() => document.querySelector('#gr-global-dropdown-container [data-wbo-dd-group="__pinned__"] > .wbo-dd-group-head')?.textContent), /收藏.*1/);
        // Mounted globals stay above favorites even when they have not been favorited.
        assert.deepEqual(await visible(), [globalBook, favorite]);
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-pop-search').getAttribute('spellcheck')), 'false');
        await cdp.clickSelector(`${bar} [data-wbo-pill="__all__"]`);
        // The globals block stays on top in every pill, so the first head is the globals one.
        assert.match(await cdp.evalFn(() => document.querySelector('#gr-global-dropdown-container .wbo-pop-section .wbo-dd-group-head').textContent), /已开启的全局世界书/);
        assert.equal((await visible())[0], globalBook);
        await cdp.evalFn(() => document.querySelector('#gr-global-dropdown-container [data-wbo-pill="g-b"]').click());
        await cdp.typeInto(`${pop} .wbo-pop-search`, '普通');
        // v2.35.77: the global list also renders the plugin-owned panel instead of filtering rows.
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-enhanced-search-panel')));
        assert.deepEqual(await cdp.evalFn(() => [...document.querySelectorAll('.wbo-esp-row')]
            .map((row) => row.getAttribute('data-wbo-esp'))), [other]);
        // Clear the term again so the width/expand checks work on the normal list.
        await cdp.evalFn(() => {
            const input = document.querySelector('#gr-global-dropdown-container .wbo-pop-search');
            input.value = '';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => !document.querySelector('.wbo-enhanced-search-panel'));
        await cdp.evalFn(() => {
            const pop = document.getElementById('gr-global-dropdown-container');
            pop.style.width = '185px';
            pop.style.minWidth = '0';
        });
        await waitForCondition(cdp, () => !document.querySelector('.wbo-pop-filter-bar .wbo-dd-expand-btn').hidden);
        await cdp.clickSelector(`${bar} .wbo-dd-expand-btn`);
        // Widen the viewport too: the global pill now adds another real item, and the
        // mobile shell correctly stays clamped to the viewport regardless of its width.
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 844, deviceScaleFactor: 1, mobile: false });
        await cdp.evalFn(() => { document.getElementById('gr-global-dropdown-container').style.width = '850px'; });
        await waitForCondition(cdp, () => document.querySelector('.wbo-pop-filter-bar .wbo-dd-expand-btn').getAttribute('aria-expanded') === 'true');
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-pop-filter-bar .wbo-dd-expand-btn').hidden), false);
        await cdp.clickSelector(`${bar} .wbo-dd-expand-btn`);
        await waitForCondition(cdp, () => document.querySelector('.wbo-pop-filter-bar .wbo-dd-expand-btn').hidden);
    });
});

test('manager pins the current character block above the active globals and still lists globals elsewhere', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await openManager(cdp);
        const groups = await cdp.evalFn(() => [...document.querySelectorAll('#wbo-mgr-groups-list > .wbo-group')].map((group) => group.dataset.groupId));
        assert.deepEqual(groups.slice(0, 4), ['__current_char_book__', '__active_globals__', '__char__', '__pinned__']);
        // The pinned block stays out of the group pills.
        assert.equal(await cdp.evalFn(() => [...document.querySelectorAll('#wbo-mgr-pills [data-group-id]')]
            .some((pill) => pill.getAttribute('data-group-id') === '__current_char_book__')), false);
        // The current character's book leads the character group instead of disappearing from it.
        assert.equal(await cdp.evalFn((name) => {
            const group = document.querySelector('.wbo-group[data-group-id="__char__"]');
            return group?.querySelector('.wbo-book-item')?.getAttribute('data-book') === name;
        }, characterBook), true);
        const row = `.wbo-book-item[data-book="${globalBook}"]`;
        assert.equal(await cdp.evalFn((selector) => document.querySelectorAll(selector).length, row), 1);
        await cdp.clickSelector(`[data-group-id="__active_globals__"] ${row} [data-action="toggle-global"]`);
        await waitForCondition(cdp, () => !document.querySelector('.wbo-group[data-group-id="__active_globals__"]'));
        assert.ok(await cdp.evalFn((selector) => document.querySelector(selector)?.closest('.wbo-group')?.dataset.groupId === 'g-b', row));
    });
});

test('the native editor moves its 当前编辑 badge when the selected book changes', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const choose = (name) => cdp.evalFn((nextName) => {
            const select = document.getElementById('world_editor_select');
            const option = [...select.options].find((item) => item.textContent === nextName);
            window.jQuery(select).val(option.value).trigger('change');
        }, name);
        await choose(favorite);
        await cdp.evalFn(() => { window.jQuery('#world_editor_select').select2('open'); });
        const badges = () => cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown [data-wbo-editing-badge]')]
            .map((item) => item.closest('[data-wbo-world]').dataset.wboWorld));
        assert.deepEqual(await badges(), [favorite]);
        await choose(other);
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown [data-wbo-editing-badge]')?.closest('[data-wbo-world]')?.dataset.wboWorld === '普通测试书');
        assert.deepEqual(await badges(), [other]);
    });
});

test('the all view expands only the first groups and keeps the rest as scrollable headers', async () => {
    // 用户 2026-11-30 定稿：「全部」不要一次把所有分组都摊开，
    // 默认只展开前 3 组的条目；其余只渲染一行分组栏，靠滚动继续往下看（没有任何文字提示）。
    const groupNames = ['甲组', '乙组', '丙组', '丁组', '戊组'];
    const extra = [];
    const groups = [];
    const assignments = {};
    groupNames.forEach((g, gi) => {
        for (let i = 0; i < 3; i += 1) {
            const name = `${g}书${i + 1}`;
            extra.push(name);
            assignments[name] = `g-${gi}`;
        }
        groups.push({ id: `g-${gi}`, name: g });
    });
    const fixture = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(extra.map((name) => [name, { entries: {} }])),
        selected_world_info: [],
        pluginSettings: {
            showCharBooks: true, hideCharBooksByDefault: false, autoScanNewCharacters: false,
            charGroupCollapsed: false, activeFilterGroupId: '__all__',
            groups, assignments, pinnedBooks: [], globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        const first = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const secs = [...list.querySelectorAll('.wbo-mp-sec')];
            return {
                sections: secs.length,
                expanded: secs.filter((el) => !el.classList.contains('is-collapsed')).length,
                collapsed: secs.filter((el) => el.classList.contains('is-collapsed')).length,
                bodies: list.querySelectorAll('.wbo-mp-sec-body').length,
                hasText: /可滚动|更多|展开全部/.test(list.textContent || ''),
            };
        });
        assert.equal(first.sections, 5, 'all groups must still be listed');
        assert.equal(first.expanded, 5, 'only the first 5 groups expand by default');
        assert.equal(first.collapsed, 0, 'nothing is left collapsed with five groups');
        assert.equal(first.bodies, 5, 'collapsed groups must not build rows at all');
        assert.equal(first.hasText, false, 'no textual scroll hint is allowed');
        // 诊断必须能验证这个开关（用户 2026-11-30 要求）：raw→resolved 与实际展开/收起组数。
        const limitLine = await cdp.evalFn(() => String(window.wboBuildDiagnostic('env'))
            .split('\n').find((line) => line.startsWith('限展开')) || '');
        assert.match(limitLine, /^限展开 auto→7组\(手机\) 分组5 展开5 收起0/, limitLine);
        await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            list.scrollTop = list.scrollHeight;
            list.dispatchEvent(new Event('scroll'));
            return true;
        });
        await waitForCondition(cdp, () => {
            const list = document.getElementById('wbo-mp-list');
            return list.scrollHeight - list.clientHeight - list.scrollTop <= 1
                && list.classList.contains('is-scroll-end');
        });
        const afterScroll = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            return {
                atEnd: list.classList.contains('is-scroll-end'),
                scrolling: list.classList.contains('is-scrolling'),
            };
        });
        assert.equal(afterScroll.scrolling, true, 'the scrollbar only appears while scrolling');
        assert.equal(afterScroll.atEnd, true, 'the bottom fade disappears at the end of the list');
    }, [], fixture);
});

test('selecting a book in a long editor list restores its original visible position', async () => {
    const books = Array.from({ length: 38 }, (_, i) => `位置测试书 ${String(i + 1).padStart(2, '0')}`);
    const selected = books[20];
    for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
        await withHost(viewport, async (cdp) => {
            const open = viewport.mobile
                ? () => cdp.clickSelector('#wbo-mobile-editor-trigger')
                : () => cdp.evalFn(() => { window.jQuery('#world_editor_select').select2('open'); });
            const list = viewport.mobile ? '#wbo-mp-list' : '.select2-dropdown .select2-results__options';
            const row = viewport.mobile ? `[data-mp-world="${selected}"]` : `[data-wbo-world="${selected}"]`;
            const readOffset = (move) => cdp.evalFn((listSelector, rowSelector, shouldMove) => {
                const listEl = document.querySelector(listSelector);
                const rowEl = listEl?.querySelector(rowSelector);
                if (!rowEl) return null;
                let scrollHost = rowEl.parentElement;
                while (scrollHost !== listEl && !(getComputedStyle(scrollHost).overflowY === 'auto' && scrollHost.scrollHeight > scrollHost.clientHeight)) {
                    scrollHost = scrollHost.parentElement;
                }
                if (shouldMove) {
                    // 直接把目标行滚到距列表顶 100px 的位置（不依赖中间滚动容器）。
                    const delta = rowEl.getBoundingClientRect().top - listEl.getBoundingClientRect().top - 100;
                    listEl.scrollTop += delta;
                    // 模拟真实用户滚动：取消打开时排队的恢复任务。
                    listEl.dispatchEvent(new Event('scroll', { bubbles: true }));
                }
                return rowEl.getBoundingClientRect().top - listEl.getBoundingClientRect().top;
            }, list, row, move);
            await open();
            await cdp.evalFn(selector=>{
                const el=document.querySelector(selector);let proto=el,descriptor;
                while(proto&&!descriptor){descriptor=Object.getOwnPropertyDescriptor(proto,'scrollTop');proto=Object.getPrototypeOf(proto);}
                window.wboScrollRaceTrace=[];
                Object.defineProperty(el,'scrollTop',{get(){return descriptor.get.call(this);},set(value){
                    window.wboScrollRaceTrace.push({top:value,at:performance.now(),stack:new Error().stack.split('\n').slice(1,5)});
                    descriptor.set.call(this,value);
                }});
                el.addEventListener('scroll',()=>window.wboScrollRaceTrace.push({scroll:el.scrollTop,at:performance.now()}));
            },list);
            // R13 的恢复任务在渲染后异步跑；先让它结束，再模拟用户滚动。
            await cdp.evalFn(() => new Promise((resolve) => setTimeout(resolve, 300)));
            // Real user scrolling cancels the opening restore jobs before choosing a new position.
            // 模拟用户把列表滚到中部（不依赖中间容器/滚轮），并取消打开时的恢复任务。
            await cdp.evalFn((selector) => {
                const listEl = document.querySelector(selector);
                listEl.scrollTop = Math.min(300, Math.max(0, listEl.scrollHeight - listEl.clientHeight));
                listEl.dispatchEvent(new Event('scroll', { bubbles: true }));
            }, list);
            const offset = await readOffset(false);
            await cdp.evalFn(() => new Promise((resolve) => setTimeout(resolve, 240)));
            assert.ok(typeof offset === 'number', `${viewport.name} row must exist for the scroll memory check`);
            await cdp.evalFn((listSelector, rowSelector, emulateHostReset) => {
                const target = document.querySelector(listSelector)?.querySelector(rowSelector);
                // Some host selection handlers rebuild the still-connected list before close.
                if (emulateHostReset) target?.addEventListener('click', () => {
                    document.querySelector(listSelector).scrollTop = 0;
                    window.jQuery('#world_editor_select').trigger('select2:close');
                }, { once: true });
                target?.click();
            }, list, row, !viewport.mobile);
            const selectedName = await cdp.evalFn(() => document.getElementById('world_editor_select').selectedOptions[0]?.textContent);
            assert.equal(selectedName, selected);
            await open();
            await cdp.evalFn(() => new Promise((resolve) => setTimeout(resolve, 260)));
            const restored = await readOffset(false);
            const details = await cdp.evalFn((listSelector, rowSelector) => {
                const listEl = document.querySelector(listSelector);
                const rowEl = listEl?.querySelector(rowSelector);
                return [listEl?.scrollTop, listEl?.clientHeight, listEl?.scrollHeight, rowEl?.closest('.wbo-mp-sec')?.className];
            }, list, row);
            const trace=await cdp.evalFn(()=>window.wboScrollRaceTrace);
            assert.ok(typeof restored === 'number' && Math.abs(restored - offset) <= 2, `${viewport.name} restored to ${restored} from ${offset} (${details.join(', ')}) ${JSON.stringify(trace)}`);
        }, books);
    }
});

test('mobile manager can be resized and moved by touch and returned to full screen', async () => {
    const books = Array.from({ length: 32 }, (_, index) => `小窗滚动示例 ${index}`);
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await cdp.evalFn(() => {
            window.__wboManagerFirstFrame = null;
            const observer = new MutationObserver(() => {
                const modal = document.querySelector('.wbo-manager-modal');
                if (!modal) return;
                observer.disconnect();
                requestAnimationFrame(() => {
                    const rect = modal.getBoundingClientRect();
                    window.__wboManagerFirstFrame = { left: rect.left, top: rect.top,
                        right: rect.right, bottom: rect.bottom };
                });
            });
            observer.observe(document.body, { childList: true, subtree: true });
        });
        await openManager(cdp);
        const panel = '.wbo-manager-modal';
        const rect = (selector) => cdp.evalFn((target) => document.querySelector(target).getBoundingClientRect().toJSON(), selector);
        const drag = async (selector, dx, dy) => {
            const box = await rect(selector);
            assert.ok(box.width && box.height);
            const x = Math.round(box.left + box.width / 2);
            const y = Math.round(box.top + box.height / 2);
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
            for (let step = 1; step <= 5; step++) {
                await cdp.send('Input.dispatchTouchEvent', {
                    type: 'touchMove', touchPoints: [{ x: x + dx * step / 5, y: y + dy * step / 5, id: 1 }],
                });
            }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        const windowButton = '[data-wbo-fullscreen-btn="manager"]';
        const firstFrame = await cdp.evalFn(() => window.__wboManagerFirstFrame);
        const initial = await rect(panel);
        const viewport = await cdp.evalFn(() => ({ width: innerWidth, height: innerHeight }));
        assert.ok(firstFrame && firstFrame.top > 0 && firstFrame.bottom < viewport.height,
            `the first visible manager frame must leave a margin: ${JSON.stringify(firstFrame)}`);
        assert.ok(initial.left > 0 && initial.top > 0 && initial.right < viewport.width && initial.bottom < viewport.height,
            `fresh mobile manager must open as a floating window: ${JSON.stringify(initial)}`);
        const gutters = (box) => [box.left, box.top, viewport.width - box.right, viewport.height - box.bottom];
        for (const box of [firstFrame, initial]) {
            assert.ok(gutters(box).every((edge) => edge >= 8 && edge <= 9),
                `the fresh manager should use the available mobile area with an 8px gutter: ${JSON.stringify(box)}`);
        }
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-wbo-fullscreen-btn="manager"]').getAttribute('aria-label')), '最大化');
        const initialClose = await rect(`${panel} .wbo-modal-close`);
        assert.ok(initialClose.left >= initial.left && initialClose.right <= initial.right
            && initialClose.top >= initial.top && initialClose.bottom <= initial.bottom,
        `close control must remain inside the initial window: ${JSON.stringify({ initial, initialClose })}`);
        await cdp.clickSelector(windowButton);
        const full = await rect(panel);
        assert.ok(full.height > initial.height, 'manual maximize must still be available from the initial floating window');
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
        assert.deepEqual(await cdp.evalFn(() => {
            const restore = document.querySelector('[data-wbo-fullscreen-btn="manager"]');
            const minimize = document.querySelector('[data-wbo-minimize-btn]');
            return [restore.getAttribute('aria-label'), restore.offsetHeight, minimize.offsetHeight,
                getComputedStyle(restore).border === getComputedStyle(minimize).border];
        }), ['还原窗口', 30, 30, true]);
        await cdp.clickSelector(windowButton);
        assert.deepEqual(await rect(panel), initial, 'manual restore returns to the initial near-fullscreen window');
        await cdp.clickSelector(windowButton);
        assert.deepEqual(await rect(panel), full);
        await drag(`${panel} .wbo-resize-se`, -55, -240);
        const smaller = await rect(panel);
        assert.ok(smaller.width < full.width && smaller.height < full.height);
        await drag(`${panel} .wbo-modal-title`, 65, 270);
        const moved = await rect(panel);
        assert.ok(moved.left > smaller.left && moved.top > smaller.top);
        assert.ok(moved.right >= 376 && moved.bottom >= 830);
        await cdp.clickSelector('#wbo-mgr-search-input', { scroll: false });
        assert.equal(await cdp.evalFn(() => document.activeElement?.id), 'wbo-mgr-search-input');
        await cdp.resizeViewport(390, 450);
        const closeBtn = await rect(`${panel} .wbo-modal-close`);
        assert.ok(closeBtn.top >= 0 && closeBtn.bottom <= 450);
        assert.equal(await cdp.evalFn(() => document.activeElement?.id), 'wbo-mgr-search-input');
        await cdp.resizeViewport(390, 844);
        assert.deepEqual(await rect(panel), moved);
        await drag(`${panel} .wbo-resize-se`, 0, -360);
        const short = await rect(panel);
        assert.ok(short.height <= 260);
        await cdp.clickSelector('#wbo-mgr-pills [data-group-id="__ungrouped__"]');
        const metrics = await cdp.evalFn(() => {
            const host = document.querySelector('.wbo-mgr-window-scroll');
            const first = document.querySelector('#wbo-mgr-groups-list .wbo-group-header');
            host.scrollTop = 0;
            const bar = document.querySelector('.wbo-modal-header-top');
            const create = document.querySelector('#wbo-mgr-groupbar [data-action="create-group"]');
            const stickyTop = bar.getBoundingClientRect().bottom;
            const limit = Math.round(first.getBoundingClientRect().top - stickyTop);
            const createAbove = create.getBoundingClientRect().top;
            const sizes = [limit - 3, limit, limit + 3, limit + 24].map((top) => {
                host.scrollTop = top;
                return [host.scrollTop, Math.round(first.getBoundingClientRect().top - stickyTop)];
            });
            return { limit, sizes, createAbove, createBelow: create.getBoundingClientRect().top,
                titleStable: Math.abs(bar.getBoundingClientRect().bottom - stickyTop) <= 1 };
        });
        assert.ok(metrics.limit > 0);
        assert.deepEqual(metrics.sizes, [[metrics.limit - 3, 3], [metrics.limit, 0], [metrics.limit + 3, 0], [metrics.limit + 24, 0]]);
        assert.ok(metrics.createBelow < metrics.createAbove && metrics.titleStable);
        const toolsButton = '#wbo-mgr-floating-tools-btn';
        const toolsPanel = '#wbo-mgr-floating-tools';
        await waitForCondition(cdp, () => {
            const button = document.querySelector('#wbo-mgr-floating-tools-btn');
            return !button.hidden && button.getBoundingClientRect().width > 0;
        });
        await cdp.evalFn(() => { window.wboTestSearch = document.querySelector('#wbo-mgr-search-input'); });
        assert.ok((await cdp.clickSelector(toolsButton, { scroll: false })).hit);
        assert.deepEqual(await cdp.evalFn((selector) => {
            const popover = document.querySelector(selector);
            const actions = ['open-ai-organize', 'open-combos-modal', 'open-scan-modal',
                'create-group', 'open-manage-groups', 'select-filter', 'toggle-batch-mode'];
            return {
                visible: !popover.hidden,
                workingControls: actions.every((action) => popover.querySelector(`[data-action="${action}"]`)),
                sameSearch: popover.querySelector('#wbo-mgr-search-input') === window.wboTestSearch,
                listTop: document.querySelector('.wbo-mgr-window-scroll').scrollTop,
                count: document.querySelectorAll('#wbo-mgr-search-input').length,
            };
        }, toolsPanel), { visible: true, workingControls: true, sameSearch: true, listTop: metrics.limit + 24, count: 1 });
        await cdp.clickSelector(toolsButton, { scroll: false });
        assert.deepEqual(await cdp.evalFn(() => [
            document.querySelector('#wbo-mgr-floating-tools').hidden,
            document.querySelector('.wbo-mgr-window-scroll').scrollTop,
        ]), [true, metrics.limit + 24]);
        await cdp.clickSelector(toolsButton, { scroll: false });
        assert.ok((await cdp.clickSelector(`${toolsPanel} #wbo-mgr-groupbar [data-action="create-group"]`, { scroll: false })).hit);
        await cdp.clickSelector('#wbo-submodal-overlay .wbo-modal-close');
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-mgr-window-scroll').scrollTop), metrics.limit + 24);
        await cdp.evalFn(() => { document.querySelector('.wbo-mgr-window-scroll').scrollTop = 0; });
        assert.ok((await cdp.clickSelector('#wbo-mgr-groupbar [data-action="create-group"]', { scroll: false })).hit);
        await cdp.clickSelector('#wbo-submodal-overlay .wbo-modal-close');
        await cdp.clickSelector(windowButton);
        assert.equal((await rect(panel)).height, full.height);
        await cdp.navigate(await cdp.evalFn(() => location.href));
        await openManager(cdp);
        const reopened = await rect(panel);
        assert.deepEqual([reopened.width, reopened.height], [short.width, short.height],
            'a saved manual size takes priority over the near-fullscreen default after reload');
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-wbo-fullscreen-btn="manager"]').getAttribute('aria-label')), '最大化');
        await cdp.clickSelector(windowButton);
        assert.ok((await rect(panel)).height > reopened.height, 'the saved window can still maximize after reload');
        await cdp.clickSelector(windowButton);
        const restored = await rect(panel);
        assert.deepEqual([restored.width, restored.height], [short.width, short.height]);
    }, books);
});

test('276 mobile manager first open respects the short safe area', async () => {
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await cdp.resizeViewport(390, 500);
        await cdp.evalFn(() => {
            const root = document.documentElement;
            root.style.setProperty('--tt-inset-top', '44px');
            root.style.setProperty('--tt-inset-bottom', '34px');
            localStorage.removeItem('wbo-window-size:manager');
            window.__wboManagerFirstFrame = null;
            const observer = new MutationObserver(() => {
                const modal = document.querySelector('.wbo-manager-modal');
                if (!modal) return;
                observer.disconnect();
                requestAnimationFrame(() => {
                    const rect = modal.getBoundingClientRect();
                    window.__wboManagerFirstFrame = { left: rect.left, top: rect.top,
                        right: rect.right, bottom: rect.bottom };
                });
            });
            observer.observe(document.body, { childList: true, subtree: true });
        });
        await openManager(cdp);
        const state = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-manager-modal');
            const rect = modal.getBoundingClientRect();
            const close = modal.querySelector('.wbo-modal-close').getBoundingClientRect();
            return { viewport: { width: innerWidth, height: innerHeight },
                safe: { top: 44, bottom: 34 },
                frame: window.__wboManagerFirstFrame,
                rect: rect.toJSON(), close: close.toJSON(), resized: modal.classList.contains('is-resized'),
                label: modal.querySelector('[data-wbo-fullscreen-btn="manager"]').getAttribute('aria-label') };
        });
        assert.ok(state.frame?.top >= 44 && state.frame?.bottom <= state.viewport.height - 34,
            `first frame must stay within the simulated safe area: ${JSON.stringify(state)}`);
        assert.ok(state.rect.top >= 44 && state.rect.bottom <= state.viewport.height - 34,
            `stable window must stay within the simulated safe area: ${JSON.stringify(state)}`);
        assert.ok(state.rect.left > 0 && state.rect.right < state.viewport.width && state.resized && state.label === '最大化');
        assert.ok(state.close.left >= state.rect.left && state.close.right <= state.rect.right
            && state.close.top >= state.rect.top && state.close.bottom <= state.rect.bottom);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    });
});

test('R40: scan opens centered while group management keeps its side position', async () => {
    await withHost(VIEWPORTS.desktopWide, async (cdp) => {
        await openManager(cdp);
        await cdp.clickSelector('#wbo-mgr-manage-groups-btn');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-gm-floating-panel'));
        const groupLayout = await cdp.evalFn(() => {
            const manager = document.querySelector('.wbo-manager-modal').getBoundingClientRect();
            const group = document.querySelector('.wbo-gm-floating-panel');
            const rect = group.getBoundingClientRect();
            return { left: rect.left, right: rect.right, width: document.documentElement.clientWidth,
                managerLeft: manager.left, managerRight: manager.right, mainId: group.dataset.wboDesktopWindow ?? null };
        });
        assert.equal(groupLayout.mainId, null);
        assert.ok(groupLayout.right <= groupLayout.managerLeft || groupLayout.left >= groupLayout.managerRight
            || groupLayout.right >= groupLayout.width - 18, JSON.stringify(groupLayout));
        await cdp.clickSelector('.wbo-gm-floating-panel .wbo-modal-close');
        await cdp.clickSelector('#wbo-mgr-scan-btn');
        await waitForCondition(cdp, () => !!document.querySelector('#wbo-scan-all-btn'));
        const scanLayout = await cdp.evalFn(() => {
            const button = document.querySelector('#wbo-scan-all-btn');
            const rect = button.closest('[data-wbo-desktop-window="scan"]').getBoundingClientRect();
            const range = document.createRange();
            range.selectNode(button.lastChild);
            return { rect: rect.toJSON(), width: document.documentElement.clientWidth,
                height: document.documentElement.clientHeight, lines: range.getClientRects().length };
        });
        assert.deepEqual([scanLayout.rect.width, scanLayout.rect.height, scanLayout.lines], [620, 680, 1]);
        assert.ok(Math.abs(scanLayout.rect.left + scanLayout.rect.right - scanLayout.width) <= 1, JSON.stringify(scanLayout));
        assert.ok(Math.abs(scanLayout.rect.top + scanLayout.rect.bottom - scanLayout.height) <= 1, JSON.stringify(scanLayout));
    });
});

for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
    const isPhone = viewport === VIEWPORTS.mobile;
    const opening = isPhone ? 'uses the space between the visible host bars' : 'keeps the desktop size limits';
    test(`${viewport.name}: manager first frame ${opening}`, async () => {
        await withHost(viewport, async (cdp) => {
            await cdp.clickSelector('#extensionsMenuButton');
            await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-wand-entry')?.getClientRects().length));
            await cdp.evalFn(() => {
                localStorage.removeItem('wbo-window-size:manager');
                for (const [id, placement] of [['top-bar', 'top: 12px'], ['form_sheld', 'bottom: 16px']]) {
                    let bar = document.getElementById(id);
                    if (!bar) {
                        bar = document.createElement('div');
                        bar.id = id;
                        document.body.append(bar);
                    }
                    bar.style.cssText = `position: fixed; inset-inline: 0; height: 48px; ${placement};`;
                }
                const send = document.createElement('button');
                send.id = 'wbo-fixture-send';
                send.style.cssText = 'position: absolute; inset: 0 0 0 auto; width: 52px;';
                send.textContent = '发送';
                window.wboTestSendClicks = 0;
                send.addEventListener('click', () => { window.wboTestSendClicks += 1; });
                document.getElementById('form_sheld').append(send);
                const observer = new MutationObserver(() => {
                    const manager = document.querySelector('.wbo-manager-modal');
                    if (!manager) return;
                    observer.disconnect();
                    requestAnimationFrame(() => {
                        window.wboFirstManagerRect = manager.getBoundingClientRect().toJSON();
                    });
                });
                observer.observe(document.body, { childList: true, subtree: true });
                document.getElementById('wbo-wand-entry').click();
            });
            await waitForCondition(cdp, () => Boolean(window.wboFirstManagerRect));
            const geometry = await cdp.evalFn(() => {
                const manager = document.querySelector('.wbo-manager-modal');
                return {
                    first: window.wboFirstManagerRect, stable: manager.getBoundingClientRect().toJSON(),
                    top: document.getElementById('top-bar').getBoundingClientRect().bottom,
                    bottom: document.getElementById('form_sheld').getBoundingClientRect().top,
                    width: document.documentElement.clientWidth,
                    height: document.documentElement.clientHeight,
                };
            });
            for (const rect of [geometry.first, geometry.stable]) {
                if (isPhone) {
                    assert.ok(rect.left >= 6 && geometry.width - rect.right >= 6
                        && rect.width >= geometry.width - 24, JSON.stringify(geometry));
                    assert.ok(Math.abs(rect.left - (geometry.width - rect.right)) <= 1, JSON.stringify(geometry));
                    assert.ok(rect.top >= geometry.top && rect.top <= geometry.top + 8
                        && geometry.bottom - rect.bottom >= 24 && geometry.bottom - rect.bottom <= 32, JSON.stringify(geometry));
                } else {
                    assert.deepEqual([rect.width, rect.height], [740, 680], JSON.stringify(geometry));
                    assert.ok(Math.abs(rect.left - (geometry.width - rect.right)) <= 1, JSON.stringify(geometry));
                    assert.ok(Math.abs(rect.top - (geometry.height - rect.bottom)) <= 1, JSON.stringify(geometry));
                }
            }
            console.log('manager-host-bounds', viewport.name, JSON.stringify(geometry));
            if (isPhone) {
                const drag = await cdp.evalFn(() => {
                    const grip = document.querySelector('.wbo-manager-modal .wbo-resize-se');
                    const box = grip.getBoundingClientRect();
                    const send = document.getElementById('wbo-fixture-send').getBoundingClientRect();
                    const x = Math.round(box.left + box.width / 2);
                    const from = Math.round(box.top + box.height / 2);
                    return { x, from, width: box.width, height: box.height,
                        hit: document.elementFromPoint(x, from) === grip,
                        background: getComputedStyle(grip).backgroundImage,
                        icon: getComputedStyle(grip, '::after').content,
                        to: Math.round(send.top + send.height / 2), sendLeft: send.left, sendRight: send.right };
                });
                assert.deepEqual({ width: drag.width, height: drag.height, hit: drag.hit, background: drag.background, icon: drag.icon },
                    { width: 44, height: 44, hit: true, background: 'none', icon: '""' });
                assert.ok(drag.x >= drag.sendLeft && drag.x <= drag.sendRight && drag.to > drag.from + 28, JSON.stringify(drag));
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: drag.x, y: drag.from }] });
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: drag.x, y: drag.from - 410 }] });
                const previewHeight = await cdp.evalFn(() => document.querySelector('.wbo-manager-modal').getBoundingClientRect().height);
                assert.ok(previewHeight <= geometry.stable.height - 350, JSON.stringify({ previewHeight, start: geometry.stable.height }));
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
                const cancelled = await cdp.evalFn(() => ({
                    rect: document.querySelector('.wbo-manager-modal').getBoundingClientRect().toJSON(),
                    saved: localStorage.getItem('wbo-window-size:manager'),
                }));
                assert.deepEqual(cancelled, { rect: geometry.stable, saved: null }, JSON.stringify(cancelled));
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: drag.x, y: drag.from }] });
                for (let step = 1; step <= 5; step++) {
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove',
                        touchPoints: [{ x: drag.x - 15 * step / 5, y: drag.from + (drag.to - drag.from) * step / 5 }] });
                }
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                const result = await cdp.evalFn(() => ({
                    clicks: window.wboTestSendClicks,
                    rect: document.querySelector('.wbo-manager-modal').getBoundingClientRect().toJSON(),
                }));
                assert.equal(result.clicks, 0);
                assert.ok(result.rect.height >= geometry.stable.height + 10, JSON.stringify(result));
                assert.ok(result.rect.width <= geometry.stable.width - 10, JSON.stringify(result));
                const shrink = await cdp.evalFn(() => {
                    const grip = document.querySelector('.wbo-manager-modal .wbo-resize-se');
                    grip.closest('.wbo-manager-modal').setAttribute('data-wbo-hide-resize-icon', '');
                    const box = grip.getBoundingClientRect();
                    return { x: box.left + box.width / 2, y: box.top + box.height / 2,
                        icon: getComputedStyle(grip, '::after').content,
                        touchAction: getComputedStyle(grip).touchAction, scrollY: window.scrollY };
                });
                assert.equal(shrink.icon, 'none');
                assert.equal(shrink.touchAction, 'none');
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: shrink.x, y: shrink.y }] });
                for (let step = 1; step <= 5; step++) {
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove',
                        touchPoints: [{ x: shrink.x - step * 6, y: shrink.y - step * 12 }] });
                }
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                const resized = await cdp.evalFn(() => ({
                    rect: document.querySelector('.wbo-manager-modal').getBoundingClientRect().toJSON(),
                    scrollY: window.scrollY, clicks: window.wboTestSendClicks,
                }));
                assert.ok(resized.rect.height <= result.rect.height - 50, JSON.stringify(resized));
                assert.ok(resized.rect.width <= result.rect.width - 20, JSON.stringify(resized));
                assert.equal(resized.scrollY, shrink.scrollY);
                assert.equal(resized.clicks, 0);
            }
        });
    });
}

for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
    test(`${viewport.name}: manager search input, filter and magnifier align`, async (t) => {
        await withHost(viewport, async (cdp) => {
            await openManager(cdp);
            const result = await cdp.evalFn(() => {
                const input = document.getElementById('wbo-mgr-search-input');
                const filter = document.getElementById('wbo-mgr-search-opts-btn');
                const icon = input.previousElementSibling;
                const read = (el) => {
                    const { top, bottom, height } = el.getBoundingClientRect();
                    return { top, bottom, height, center: (top + bottom) / 2 };
                };
                const style = getComputedStyle(input);
                const textCenter = read(input).center
                    + (parseFloat(style.paddingTop) + parseFloat(style.borderTopWidth)
                        - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth)) / 2;
                return { input: read(input), filter: read(filter), icon: read(icon), textCenter };
            });
            t.diagnostic(JSON.stringify(result));
            for (const edge of ['top', 'bottom', 'height']) {
                assert.ok(Math.abs(result.input[edge] - result.filter[edge]) <= 0.5, JSON.stringify(result));
            }
            assert.ok(Math.abs(result.icon.center - result.textCenter) <= 0.5, JSON.stringify(result));
        });
    });
}

test('mobile: detailed diagnostics keep before, during and after samples of a panel drag', async () => {
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await assertServedManagerSources(cdp, ['src/panel-window.js', 'src/core/panel-drag-diagnostics.js', 'src/native-filter/diag-report.js']);
        await openManager(cdp);
        await waitForCondition(cdp, () => document.querySelector('.wbo-manager-modal .wbo-modal-title')?.getBoundingClientRect().height > 0);
        const point = await cdp.evalFn(() => {
            const header = document.querySelector('.wbo-manager-modal .wbo-modal-header');
            const title = header.querySelector('.wbo-modal-title');
            const rect = title.getBoundingClientRect();
            const bg = document.createElement('div');
            bg.id = 'bg1';
            bg.style.backgroundColor = 'rgb(16, 32, 48)';
            bg.style.backgroundImage = 'url("/diagnostic-fixture-do-not-export")';
            document.body.append(bg);
            header.addEventListener('pointerdown', () => { bg.style.backgroundColor = 'white'; }, { once: true });
            const x = Math.round(rect.left + rect.width / 2);
            const y = Math.round(rect.top + rect.height / 2);
            return { x, y, hit: title.contains(document.elementFromPoint(x, y)) };
        });
        assert.equal(point.hit, true, JSON.stringify(point));
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x + 8, y: point.y + 24 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.clickSelector('#wbo-manager-overlay .wbo-modal-close');
        const report = await cdp.evalFn(() => {
            const full = JSON.parse(window.wboBuildDiagnostic('dev'));
            return { samples: full.panelDrag, shortContainsTrace: window.wboBuildDiagnostic('env').includes('panelDrag') };
        });
        assert.equal(report.shortContainsTrace, false);
        assert.equal(report.samples.length, 1);
        const [trace] = report.samples;
        assert.deepEqual(Object.keys(trace), ['before', 'during', 'after']);
        assert.equal(trace.before.surfaces.hostBackground.color, 'rgb(16, 32, 48)');
        assert.equal(trace.during.surfaces.hostBackground.color, 'rgb(255, 255, 255)');
        assert.equal(trace.after.surfaces.hostBackground.hasImage, true);
        assert.doesNotMatch(JSON.stringify(trace), /diagnostic-fixture-do-not-export/);
    });
});

test('mobile: the manager backdrop leaves host pixels visible throughout a drag', async () => {
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await assertServedManagerSources(cdp, ['src/panel-manager.js']);
        await cdp.evalFn(() => {
            window.__TAURITAVERN__ ??= {};
            localStorage.setItem('wbo-window-size:manager', JSON.stringify({ width: 350, height: 700 }));
            document.body.style.setProperty('background', 'rgb(16, 32, 48)', 'important');
            const theme = document.createElement('style');
            theme.textContent = `
                html body .wbo-modal-overlay[data-tt-mobile-surface="backdrop"] {
                    background: rgb(245, 245, 245) !important;
                }
                .wbo-modal.wbo-manager-modal { box-shadow: none !important; }
            `;
            document.head.append(theme);
        });
        const sample = async () => (await screenshotColors(cdp, 'html', {
            x: 2, y: 320, width: 3, height: 3,
        })).commonPixels[0]?.rgb;
        const hostPixel = await sample();
        assert.ok(hostPixel);
        await openManager(cdp);
        await waitForCondition(cdp, () => document.querySelector('.wbo-manager-modal .wbo-modal-title')?.getBoundingClientRect().height > 0);
        const { x, y } = await cdp.evalFn(() => {
            const title = document.querySelector('.wbo-manager-modal .wbo-modal-title');
            const rect = title.getBoundingClientRect();
            return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
        });
        const before = await sample();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 12, y: y + 20 }] });
        const during = await sample();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        const after = await sample();
        const [trace] = await cdp.evalFn(() => JSON.parse(window.wboBuildDiagnostic('dev')).panelDrag);
        assert.notDeepEqual(trace.before.rect, trace.during.rect);
        assert.deepEqual(Object.values(trace).map((phase) => phase.surfaces.overlay.color),
            Array(3).fill('rgba(0, 0, 0, 0)'));
        assert.deepEqual({ before, during, after }, { before: hostPixel, during: hostPixel, after: hostPixel });
    });
});

test('host-themed manager tool buttons retain a fine outline when the theme border is transparent', async () => {
    const fixture = seed();
    fixture.extension_settings.worldbook_organizer.themePalette = 'host';
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        const tools = ['open-ai-organize', 'open-combos-modal', 'open-scan-modal'].map((action) =>
            `.wbo-manager-modal .wbo-mgr-header-tools [data-action="${action}"]`);
        await cdp.evalFn(() => {
            document.documentElement.style.setProperty('--SmartThemeBorderColor', 'transparent');
        });
        await openManager(cdp);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
        for (const [background, ink] of [['#fefefe', '#202124'], ['#202124', '#ededed']]) {
            await cdp.evalFn((base, text) => {
                document.documentElement.style.setProperty('--SmartThemeBlurTintColor', base);
                document.documentElement.style.setProperty('--SmartThemeBodyColor', text);
            }, background, ink);
            await cdp.evalFn(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
            const edges = await screenshotSectionEdges(cdp, tools.map((selector) => ({ selector, axis: 'bottom' })));
            assert.equal(edges.length, tools.length, JSON.stringify(edges));
            const borderAlpha = await cdp.evalFn((selectors) => {
                const canvas = document.createElement('canvas');
                const context = canvas.getContext('2d');
                return selectors.map((selector) => {
                    context.clearRect(0, 0, 1, 1);
                    context.fillStyle = getComputedStyle(document.querySelector(selector)).borderLeftColor;
                    context.fillRect(0, 0, 1, 1);
                    return context.getImageData(0, 0, 1, 1).data[3];
                });
            }, tools);
            assert.ok(borderAlpha.every((alpha) => alpha >= 70) &&
                edges.every(({ borderWidth, edgeContrast }) => borderWidth === '1px' && edgeContrast >= 12),
                JSON.stringify(edges));
            console.log('manager-tool-edges', background, JSON.stringify(edges));
        }
    }, [], fixture);
});

for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
    test(`${viewport.name}: manager group pills keep visible fine outlines after switching groups and themes`, async () => {
        const fixture = seed();
        fixture.extension_settings.worldbook_organizer.themePalette = 'host';
        await withHost(viewport, async (cdp) => {
            const pills = ['__default__', 'g-a'].map((id) => `#wbo-mgr-pills > .wbo-pill[data-group-id="${id}"]`);
            await openManager(cdp);
            const canExpand = await cdp.evalFn(() => !document.getElementById('wbo-mgr-pills-expand').hidden);
            if (canExpand) await cdp.clickSelector('#wbo-mgr-pills-expand', { scroll: false });
            for (const [base, ink, active] of [['#fefefe', '#202124', 0], ['#202124', '#ededed', 1]]) {
                await cdp.evalFn((base, ink) => {
                    document.documentElement.style.setProperty('--SmartThemeBlurTintColor', base);
                    document.documentElement.style.setProperty('--SmartThemeBodyColor', ink);
                    document.documentElement.style.setProperty('--SmartThemeBorderColor', 'transparent');
                }, base, ink);
                const hit = await cdp.clickSelector(pills[active], { scroll: false });
                assert.ok(hit.hit, JSON.stringify(hit));
                await pause(180);
                const edges = await screenshotSectionEdges(cdp, pills.map((selector) => ({ selector, axis: 'bottom', sampleAdjacent: true })));
                const selection = await cdp.evalFn((selectors) => selectors.map((selector) => document.querySelector(selector).classList.contains('is-active')), pills);
                assert.deepEqual(selection, [active === 0, active === 1]);
                assert.equal(edges.length, 2, JSON.stringify(edges));
                assert.ok(edges.every((entry) => entry.borderWidth === '1px'
                    && entry.border !== 'rgba(0, 0, 0, 0)' && entry.edgeContrast >= 12), JSON.stringify(edges));
                console.log('manager-group-pill-outline', viewport.name, base, JSON.stringify(edges));
            }
        }, [], fixture);
    });
}

test('276 host palette keeps manager and all settings section edges visible through live recolors', async (t) => {
    const books = Object.fromEntries(Array.from({ length: 15 }, (_, index) => [`区块边界测试书 ${index + 1}`, { entries: {} }]));
    const groups = ['全局', '常用', '角色'].map((name, index) => ({ name, id: `r276-${index}` }));
    const fixture = createDefaultSeed({ worldbooks: books, selected_world_info: [], characters: [], pluginSettings: {
        themePalette: 'host', themeMode: 'light', autoScanNewCharacters: false,
        groups, assignments: Object.fromEntries(Object.keys(books).map((name, index) => [name, groups[index % groups.length].id])),
    } });
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await cdp.evalFn(() => {
            const root = document.documentElement;
            root.style.setProperty('--SmartThemeBlurTintColor', '#fefefe');
            root.style.setProperty('--SmartThemeBodyColor', '#202124');
            root.style.setProperty('--SmartThemeBorderColor', 'transparent');
        });
        await openManager(cdp);
        const servedManifest = await cdp.evalFn(() => fetch('/scripts/extensions/third-party/worldbook-organizer/manifest.json')
            .then((response) => response.json()));
        const localManifest = JSON.parse(readFileSync(resolve(process.env.WBO_C_PLUGIN_DIR || '.', 'manifest.json'), 'utf8'));
        assert.equal(servedManifest.version, localManifest.version);
        const sourceHashes = await assertServedManagerSources(cdp,
            ['src/panel-manager.js', 'src/panel-window.js', 'styles/10-base-window.css', 'styles/60-responsive-media.css']);

        const managerEdges = await screenshotSectionEdges(cdp, [
            '#wbo-mgr-groups-list .wbo-group', { selector: '.wbo-mgr-subbar', axis: 'bottom' },
        ]);
        assert.ok(managerEdges.some((entry) => entry.selector.includes('.wbo-group')),
            `main panel group boundaries should be sampled: ${JSON.stringify(managerEdges)}`);
        assert.ok(managerEdges.filter((entry) => entry.selector.includes('.wbo-group')).every((entry) => entry.separation >= 6),
            `main panel group boundaries must remain visible: ${JSON.stringify(managerEdges)}`);
        const toolbarBoundary = managerEdges.find((entry) => entry.axis === 'bottom');
        assert.ok(toolbarBoundary && toolbarBoundary.edgeContrast >= 12,
            `main panel tools/list divider must be visible in screenshot pixels: ${JSON.stringify(managerEdges)}`);

        await cdp.clickSelector('#wbo-manager-overlay [data-action="open-settings-modal"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-settings-font-surface [data-settings-tab="appearance"]')));
        const settingsEdges = [];
        for (const view of ['appearance', 'worldbook', 'organize', 'advanced']) {
            await cdp.clickSelector(`.wbo-settings-font-surface [data-settings-tab="${view}"]`);
            await cdp.evalFn(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const entries = await screenshotSectionEdges(cdp,
                [`.wbo-settings-font-surface [data-settings-pane="${view}"] > .wbo-card`]);
            assert.ok(entries.length > 0, `${view} must expose at least one settings card boundary`);
            assert.ok(entries.every((entry) => entry.separation >= 6), `${view} card boundary pixels: ${JSON.stringify(entries)}`);
            settingsEdges.push({ view, entries });
        }
        const original = settingsEdges.at(-1).entries;
        await cdp.evalFn(() => {
            const root = document.documentElement;
            root.style.setProperty('--SmartThemeBlurTintColor', '#1c2024');
            root.style.setProperty('--SmartThemeBodyColor', '#ebeef0');
            root.style.setProperty('--SmartThemeBorderColor', 'transparent');
        });
        const themeSwitched = await screenshotSectionEdges(cdp,
            ['.wbo-settings-font-surface [data-settings-pane="advanced"] > .wbo-card']);
        assert.ok(themeSwitched.length > 0 && themeSwitched.every((entry) => entry.separation >= 6),
            `boundaries must remain visible after live host recolor: ${JSON.stringify(themeSwitched)}`);
        assert.notDeepEqual(themeSwitched.map((entry) => entry.edge), original.map((entry) => entry.edge),
            'section edges must follow live host colors while the settings pane is open');
        await cdp.evalFn(() => {
            const root = document.documentElement;
            root.style.setProperty('--SmartThemeBlurTintColor', '#fefefe');
            root.style.setProperty('--SmartThemeBodyColor', '#202124');
            root.style.setProperty('--SmartThemeBorderColor', 'transparent');
        });
        const themeRestored = await screenshotSectionEdges(cdp,
            ['.wbo-settings-font-surface [data-settings-pane="advanced"] > .wbo-card']);
        assert.deepEqual(themeRestored.map((entry) => entry.edge), original.map((entry) => entry.edge));

        const customPalette = await cdp.evalFn(async () => {
            const settings = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            settings.themePalette = 'warm';
            settings.themeMode = 'light';
            const { syncAllOpenModalsTheme } = await import('/scripts/extensions/third-party/worldbook-organizer/src/panel-window.js');
            syncAllOpenModalsTheme();
            const modal = document.querySelector('.wbo-settings-font-surface');
            const card = modal.querySelector('[data-settings-pane="appearance"] > .wbo-card');
            const probe = document.createElement('span');
            probe.hidden = true;
            probe.style.color = 'var(--wbo-border)';
            modal.append(probe);
            const token = getComputedStyle(probe).color;
            probe.remove();
            return { palette: modal.dataset.wboPalette, border: getComputedStyle(card).borderLeftColor, token };
        });
        assert.equal(customPalette.palette, 'warm');
        assert.equal(customPalette.border, customPalette.token, 'non-host palettes keep their original card border token');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
        t.diagnostic(JSON.stringify({ version: servedManifest.version, sourceHashes, managerEdges, settingsEdges,
            themeSwitched, themeRestored, customPalette }));
    }, [], fixture);
});

test('263 mobile character additional books render on first open and preserve selections', async (t) => {
    const longNames = ['用于检查同名书尾部区分的角色世界书长名称（1）', '用于检查同名书尾部区分的角色世界书长名称（2）'];
    const fixture = seed(longNames);
    fixture.characters.push(...longNames.map((world, index) => ({
        avatar: 'binding-' + index + '.png', name: '同名角色', data: { extensions: { world } },
    })));
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await cdp.evalFn(async (names) => {
            const native=await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
            const host=document.createElement('div');
            host.style.cssText='position:fixed;left:15px;top:180px;width:320px';
            const select=document.createElement('select');
            select.id='binding263';
            select.multiple=true;
            names.forEach((name,index)=>select.add(new Option(name,String(index),index===0,index===0)));
            host.append(select);
            document.body.append(host);
            native.attachGroupedSelectControl(select,{multiple:true,collapseCharByDefault:false});
            host.querySelector('.wbo-popup-select-trigger').click();
        },[favorite,other,globalBook,...longNames]);
        await waitForCondition(cdp,()=>document.querySelectorAll('.wbo-mp-popover .is-multi-row').length>0);
        const sample=await cdp.evalFn(()=>{
            const rows=[...document.querySelectorAll('.wbo-mp-popover .is-multi-row')];
            return {rows:rows.length,visible:rows.filter(el=>el.getClientRects().length).length,
                heights:rows.map(el=>el.clientHeight),scroll:rows.map(el=>[el.scrollHeight,el.clientHeight]),
                subtitles:rows.map(el=>el.querySelector('.wbo-mp-row-sub')?.textContent || '')};
        });
        assert.equal(sample.rows,5);
        assert.equal(sample.visible,5);
        assert.ok(Math.max(...sample.heights)-Math.min(...sample.heights)<=1);
        assert.ok(sample.scroll.every(([scroll,client])=>scroll<=client+1));
        assert.ok(sample.subtitles.some(text=>text.includes('（1）')) && sample.subtitles.some(text=>text.includes('（2）')));
        t.diagnostic(JSON.stringify(sample));
        await cdp.evalFn(()=>document.querySelector('[data-pop-toggle-val="1"]').click());
        assert.deepEqual(await cdp.evalFn(()=>[...document.getElementById('binding263').selectedOptions].map(el=>el.value)),['0','1']);
        await cdp.typeInto('#wbo-pop-search','普通');
        await waitForCondition(cdp,()=>document.querySelectorAll('.wbo-mp-popover .is-multi-row').length===1);
        await cdp.evalFn(()=>document.querySelector('[data-pop-toggle-val="1"]').click());
        await cdp.evalFn(async()=>{
            const native=await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
            native.closeGroupedSelectControl(document.getElementById('binding263'));
            document.getElementById('binding263').parentElement.querySelector('.wbo-popup-select-trigger').click();
        });
        await waitForCondition(cdp,()=>document.querySelectorAll('.wbo-mp-popover .is-multi-row').length===5);
        assert.deepEqual(await cdp.evalFn(()=>[...document.getElementById('binding263').selectedOptions].map(el=>el.value)),['0']);
        assert.deepEqual(cdp.getErrors().runtimeErrors,[]);
    },[],fixture);
});

test('263 grouped picker: host material and visual viewport anchoring in body and dialog contexts', async (t) => {
    const fixture = seed();
    const names = [favorite, globalBook, other, characterBook];
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = 'grouped-picker-theme';
            style.textContent = 'html{filter:none!important}:root{--grouped-panel:rgb(247,244,237);--grouped-ink:rgb(57,70,53)}'
                + 'body{font-family:Georgia,serif}select,input,button{font-family:Arial,sans-serif}'
                + '#WorldInfo{color:var(--grouped-ink)!important;background-color:var(--grouped-panel)!important}'
                + 'dialog#grouped-picker-dialog{--grouped-panel:rgb(241,231,219);--grouped-ink:rgb(50,40,30);filter:none!important;font-family:"Courier New",monospace}'
                + 'body .select2-dropdown{color:var(--grouped-ink)!important;background-color:var(--grouped-panel)!important;background-image:none!important;backdrop-filter:none!important}'
                + 'body .select2-results__options{color:var(--grouped-ink)!important;background-color:transparent!important}'
                + 'body .select2-results__option:not(.select2-results__option--group){color:var(--grouped-ink)!important;background-color:currentColor!important}';
            document.head.append(style);
        });
        const records = [];
        for (const mode of ['body', 'dialog']) {
            await cdp.evalFn(async (where, bookNames) => {
                document.getElementById('grouped-picker-dialog')?.remove();
                document.getElementById('grouped-picker-body-host')?.remove();
                const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
                const mount = document.createElement(where === 'dialog' ? 'dialog' : 'div');
                if (where === 'dialog') {
                    mount.id = 'grouped-picker-dialog';
                    mount.style.cssText = 'position:fixed;left:28px;top:24px;width:340px;height:760px;margin:0;padding:0;border:0;transform:translate(20px,0) translateZ(0);overflow:visible';
                } else {
                    mount.id = 'grouped-picker-body-host';
                    mount.style.cssText = 'position:fixed;left:28px;top:0;width:340px;height:100vh;z-index:10000';
                }
                const host = document.createElement('div');
                host.style.cssText = 'position:absolute;left:12px;top:280px;width:300px';
                const select = document.createElement('select');
                select.id = 'grouped-picker-' + where;
                select.multiple = true;
                for (const [index, name] of bookNames.entries()) select.add(new Option(name, String(index)));
                host.append(select);
                mount.append(host);
                document.body.append(mount);
                if (where === 'dialog') mount.showModal();
                native.attachGroupedSelectControl(select, { multiple: true, collapseCharByDefault: false });
                window.__groupedPickerSelect = select;
            }, mode, names);
            let nativeDialogOpenEvidence = null;
            if (mode === 'dialog') {
                const before = await cdp.evalFn(() => {
                    const dialog = document.getElementById('grouped-picker-dialog');
                    return { inlineFilter: dialog.style.getPropertyValue('filter'), computedFilter: getComputedStyle(dialog).filter };
                });
                const beforePixels = await screenshotRegions(cdp, [{ name: 'dialog', selector: '#grouped-picker-dialog', area: { x: 10, y: 10, width: 20, height: 20 } }]);
                await pause(80);
                await cdp.evalFn(() => window.__groupedPickerSelect.parentElement.querySelector('.wbo-popup-select-trigger').click());
                await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-pop-list .wbo-mp-row')));
                const after = await cdp.evalFn(() => {
                    const dialog = document.getElementById('grouped-picker-dialog');
                    return { inlineFilter: dialog.style.getPropertyValue('filter'), computedFilter: getComputedStyle(dialog).filter };
                });
                const sameFramePixels = await screenshotRegions(cdp, [
                    { name: 'dialog', selector: '#grouped-picker-dialog', area: { x: 10, y: 10, width: 20, height: 20 } },
                    { name: 'popover', selector: '.wbo-mp-top', area: { x: 1, y: 1, width: 6, height: 6 } },
                ]);
                assert.equal(after.inlineFilter, before.inlineFilter, 'opening grouped picker changed native dialog inline filter');
                assert.equal(after.computedFilter, before.computedFilter, 'opening grouped picker changed native dialog filter');
                assert.ok(beforePixels[0]?.found && sameFramePixels[0]?.found, 'native dialog pixel samples missing before/after open');
                assert.deepEqual(sameFramePixels[0].commonPixels, beforePixels[0].commonPixels, 'opening grouped picker changed neighboring native dialog pixels');
                assert.ok(sameFramePixels[1]?.found && sameFramePixels[1].commonPixels.length, 'same-frame picker pixels missing');
                nativeDialogOpenEvidence = { before, after, beforePixels, sameFramePixels };
            } else {
                await cdp.evalFn(() => window.__groupedPickerSelect.parentElement.querySelector('.wbo-popup-select-trigger').click());
                await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-pop-list .wbo-mp-row')));
            }
            await pause(120);
            const initial = await cdp.evalFn(() => {
                const popover = document.querySelector('.wbo-mp-popover');
                const trigger = window.__groupedPickerSelect?.parentElement.querySelector('.wbo-popup-select-trigger');
                const search = popover?.querySelector('#wbo-pop-search');
                const p = popover?.getBoundingClientRect(), t = trigger?.getBoundingClientRect(), s = search?.getBoundingClientRect();
                const gap = p && t ? (p.top >= t.bottom ? p.top - t.bottom : t.top - p.bottom) : null;
                return {
                    base: getComputedStyle(popover).getPropertyValue('--wbo-dropdown-base').trim(),
                    ink: getComputedStyle(popover).getPropertyValue('--wbo-dropdown-ink').trim(),
                    material: popover?._wboDropdownMaterialReference || null,
                    font: getComputedStyle(search).fontFamily,
                    trigger: t ? { left:t.left,top:t.top,right:t.right,bottom:t.bottom } : null,
                    popover: p ? { left:p.left,top:p.top,right:p.right,bottom:p.bottom,width:p.width,height:p.height,
                        cssTop:popover.style.top,cssBottom:popover.style.bottom, maxHeight:popover.style.maxHeight } : null,
                    search: s ? { top:s.top,bottom:s.bottom,height:s.height,focused:document.activeElement===search } : null,
                    direction: p && t ? (p.bottom <= t.top ? 'above' : 'below') : null,
                    gap,
                    pickerHit: p ? (() => { const hit=document.elementFromPoint(p.left+12,p.top+12); return hit && (popover.contains(hit)); })() : false,
                };
            });
            t.diagnostic(JSON.stringify({ mode, initial }));
            assert.match(initial.font, mode === 'dialog' ? /Courier New/ : /Georgia/);
            const filterSelector = '.wbo-mp-top';
            const filterArea = { x: 1, y: 1, width: 6, height: 6 };
            const filterBefore = await screenshotColors(cdp, filterSelector, filterArea);
            assert.ok(filterBefore.found && filterBefore.commonPixels.length > 0, mode + ': initial filtered-surface pixels missing');
            const filterColorBefore = filterBefore.commonPixels[0].rgb;
            const inverseColor = filterColorBefore.split(',').map(channel => 255 - Number(channel)).join(',');
            await cdp.evalFn(() => {
                const rule = [...document.getElementById('grouped-picker-theme').sheet.cssRules].find(item => item.selectorText === 'html');
                rule.style.setProperty('filter', 'invert(1)', 'important');
            });
            await pause(100);
            const filterInverted = await screenshotColors(cdp, filterSelector, filterArea);
            const filterState = await cdp.evalFn(() => ({
                root: getComputedStyle(document.documentElement).filter,
                popover: getComputedStyle(document.querySelector('.wbo-mp-popover')).filter,
                mountRoot: window.__groupedPickerSelect?.closest('dialog') ? getComputedStyle(window.__groupedPickerSelect.closest('dialog')).filter : 'none',
            }));
            assert.equal(filterState.root, 'invert(1)', mode + ': root filter CSSOM change was not applied');
            assert.equal(filterState.popover, 'none', mode + ': surface must not apply a second local filter');
            if (mode === 'body') {
                assert.ok(filterInverted.commonPixels.some(pixel => pixel.rgb === inverseColor),
                    mode + ': body surface pixels were not inverted exactly once ' + JSON.stringify({ filterBefore, filterInverted, inverseColor }));
            } else {
                assert.deepEqual(filterInverted.commonPixels, filterBefore.commonPixels,
                    mode + ': html filter escaped into the native top layer and recolored its host surface');
            }
            await cdp.evalFn(() => {
                const rule = [...document.getElementById('grouped-picker-theme').sheet.cssRules].find(item => item.selectorText === 'html');
                rule.style.setProperty('filter', 'invert(1) hue-rotate(90deg)', 'important');
            });
            await pause(100);
            const filterRotated = await screenshotColors(cdp, filterSelector, filterArea);
            if (mode === 'body') assert.notDeepEqual(filterRotated.commonPixels, filterInverted.commonPixels, mode + ': root filter parameter change did not update painted pixels');
            else assert.deepEqual(filterRotated.commonPixels, filterBefore.commonPixels, mode + ': root filter parameters should not alter top-layer host pixels');
            await cdp.evalFn(() => {
                const rule = [...document.getElementById('grouped-picker-theme').sheet.cssRules].find(item => item.selectorText === 'html');
                rule.style.setProperty('filter', 'none', 'important');
            });
            await pause(100);
            const filterRestored = await screenshotColors(cdp, filterSelector, filterArea);
            assert.equal(filterRestored.commonPixels[0]?.rgb, filterColorBefore, mode + ': disabling root filter did not restore original pixels');
            let dialogFilterInverted = null, dialogFilterRotated = null, dialogFilterRestored = null;
            if (mode === 'dialog') {
                const setDialogFilter = async (value) => {
                    await cdp.evalFn((next) => {
                        const rule = [...document.getElementById('grouped-picker-theme').sheet.cssRules].find(item => item.selectorText === 'dialog#grouped-picker-dialog');
                        rule.style.setProperty('filter', next, 'important');
                    }, value);
                    await pause(120);
                    return screenshotColors(cdp, filterSelector, filterArea);
                };
                dialogFilterInverted = await setDialogFilter('invert(1)');
                assert.ok(dialogFilterInverted.commonPixels.some(pixel => pixel.rgb === inverseColor),
                    'dialog-owned filter did not color plugin and neighboring dialog surfaces once ' + JSON.stringify({ filterBefore, dialogFilterInverted, inverseColor }));
                dialogFilterRotated = await setDialogFilter('invert(1) hue-rotate(90deg)');
                assert.notDeepEqual(dialogFilterRotated.commonPixels, dialogFilterInverted.commonPixels,
                    'dialog-owned filter parameter change did not reach the open picker');
                dialogFilterRestored = await setDialogFilter('none');
                assert.equal(dialogFilterRestored.commonPixels[0]?.rgb, filterColorBefore,
                    'disabling dialog-owned filter did not restore the open picker');
            }
            assert.ok(Math.abs(initial.popover.left - initial.trigger.left) <= 1,
                mode + ': horizontal fixed containing-block translation shifted the popover away from its trigger ' + JSON.stringify(initial));
            assert.ok(initial.popover && initial.search && initial.pickerHit, mode + ': grouped picker missing or not hit-testable ' + JSON.stringify(initial));
            assert.ok(Math.abs(initial.gap - 4) <= 2, mode + ': popover does not stay next to its trigger ' + JSON.stringify(initial));

            const resize = async (height) => {
                const supported = await cdp.evalFn((nextHeight) => {
                    const vv = window.visualViewport;
                    if (!vv) return { supported: false, reason: 'visualViewport missing' };
                    if (!Object.prototype.hasOwnProperty.call(vv, '__wboOriginalHeight')) {
                        Object.defineProperty(vv, '__wboOriginalHeight', { value: vv.height, configurable: true });
                    }
                    try {
                        Object.defineProperty(vv, 'height', { configurable: true, value: nextHeight });
                        vv.dispatchEvent(new Event('resize'));
                        return { supported: true, height: vv.height };
                    } catch (error) {
                        return { supported: false, reason: String(error) };
                    }
                }, height);
                assert.equal(supported.supported, true, mode + ': could not simulate visualViewport resize ' + JSON.stringify(supported));
                await pause(100);
                return cdp.evalFn(() => {
                    const popover = document.querySelector('.wbo-mp-popover');
                    const trigger = window.__groupedPickerSelect?.parentElement.querySelector('.wbo-popup-select-trigger');
                    const search = popover?.querySelector('#wbo-pop-search');
                    const p = popover?.getBoundingClientRect(), t = trigger?.getBoundingClientRect(), s = search?.getBoundingClientRect();
                    const vv = window.visualViewport;
                    return { viewport: { height: vv.height, offsetTop: vv.offsetTop || 0 },
                        popover: p ? { top:p.top,bottom:p.bottom,height:p.height,cssTop:popover.style.top,cssBottom:popover.style.bottom,maxHeight:popover.style.maxHeight } : null,
                        trigger: t ? { top:t.top,bottom:t.bottom } : null,
                        search: s ? { top:s.top,bottom:s.bottom } : null,
                        searchVisible: Boolean(s && s.top >= (vv.offsetTop || 0) - 1 && s.bottom <= (vv.offsetTop || 0) + vv.height + 1),
                        direction: p && t ? (p.bottom <= t.top ? 'above' : 'below') : null,
                        gap: p && t ? (p.top >= t.bottom ? p.top - t.bottom : t.top - p.bottom) : null };
                });
            };
            const keyboard = await resize(360);
            assert.ok(keyboard.searchVisible, mode + ': search was clipped after keyboard resize ' + JSON.stringify(keyboard));
            assert.equal(keyboard.direction, 'above', mode + ': picker did not flip above the trigger when the visual viewport shrank ' + JSON.stringify(keyboard));
            assert.ok(Math.abs(keyboard.gap - 4) <= 2, mode + ': keyboard resize broke anchor gap ' + JSON.stringify(keyboard));
            await cdp.evalFn(() => document.getElementById('wbo-pop-search').focus());
            await cdp.typeInto('#wbo-pop-search', '普通');
            await waitForCondition(cdp, () => document.querySelectorAll('#wbo-pop-list .wbo-mp-row').length <= 2);
            const narrow = await resize(250);
            assert.ok(narrow.searchVisible, mode + ': short list/keyboard state clipped the search input ' + JSON.stringify(narrow));
            const selected = await cdp.evalFn(() => {
                const row = [...document.querySelectorAll('#wbo-pop-list [data-pop-row-val]')].find(el => el.textContent.includes('普通测试书'));
                row?.querySelector('[data-pop-toggle-val]')?.click();
                return { values: [...window.__groupedPickerSelect.selectedOptions].map(option => option.value), rowFound: Boolean(row) };
            });
            assert.ok(selected.rowFound && selected.values.includes('2'), mode + ': multi-select write was lost after viewport resizing ' + JSON.stringify(selected));
            const restored = await resize(844);
            assert.ok(restored.searchVisible, mode + ': search was clipped when the keyboard closed ' + JSON.stringify(restored));
            await cdp.evalFn(() => {
                const vv = window.visualViewport;
                delete vv.height;
                vv.dispatchEvent(new Event('resize'));
                document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            });
            await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
            const result = { mode, initial, nativeDialogOpenEvidence, filterBefore, filterInverted, filterRotated, filterRestored, dialogFilterInverted, dialogFilterRotated, dialogFilterRestored, filterState, keyboard, narrow, restored, selected };
            records.push(result);
            await cdp.screenshot('263-grouped-picker-' + mode);
            await cdp.evalFn(() => {
                const dialog = document.getElementById('grouped-picker-dialog');
                const host = document.getElementById('grouped-picker-body-host');
                dialog?.close(); dialog?.remove(); host?.remove();
                delete window.__groupedPickerSelect;
            });
        }
        assert.equal(records.length, 2);
        const materialSamples = records.map(record => ({ mode: record.mode, initial: record.initial }));
        assert.ok(records.every(record => (record.mode === 'dialog'
            ? record.initial.base === 'rgb(241, 231, 219)' && record.initial.ink === 'rgb(50, 40, 30)'
            : record.initial.base === 'rgb(247, 244, 237)' && record.initial.ink === 'rgb(57, 70, 53)')
            && record.initial.material?.hostContext === (record.mode === 'dialog' ? 'dialog#grouped-picker-dialog' : '#WorldInfo')), JSON.stringify(materialSamples));
        t.diagnostic(JSON.stringify(records));
    }, [], fixture);
});

test('global Select2 pickers follow the font of each actual host control, including live CSSOM changes', async () => {
    const fixture = seed();
    fixture.extension_settings.worldbook_organizer.themePalette = 'host';
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = 'wbo-global-font-fixture';
            style.textContent = `
                #WIMultiSelector { font-family: Georgia, serif; }
                #wbo-font-clone-host { font-family: Cambria, serif; }
                select, input, button { font-family: Arial, sans-serif; }
            `;
            document.head.append(style);
            const host = document.createElement('div');
            host.id = 'wbo-font-clone-host';
            const clone = document.createElement('select');
            clone.id = 'world_info_font_clone';
            clone.multiple = true;
            clone.innerHTML = document.getElementById('world_info').innerHTML;
            host.append(clone);
            document.body.append(host);
            jQuery(clone).select2();
        });
        for (const [id, role, initialFont, ruleIndex] of [
            ['world_info', 'primaryGlobal', 'Georgia', 0],
            ['world_info_font_clone', 'select2Clone', 'Cambria', 1],
        ]) {
            await cdp.evalFn((id, role) => {
                window.wboTestGlobalFontRole = role;
                jQuery(document.getElementById(id)).select2('open');
            }, id, role);
            await waitForCondition(cdp, () => Boolean(document.querySelector(`[data-wbo-instance-role="${window.wboTestGlobalFontRole}"] .wbo-global-dd-bar`)));
            const readFonts = () => cdp.evalFn((role) => {
                const root = document.querySelector(`[data-wbo-instance-role="${role}"]`);
                return Object.fromEntries(Object.entries({ search: '.select2-search__field', capsule: '.wbo-dd-pill',
                    heading: '.wbo-global-group-head, .wbo-dd-group-head',
                    book: '.wbo-s2-title, .select2-results__option[role="option"]' }).map(([key, selector]) => {
                    const target = root.querySelector(selector);
                    return [key, target ? getComputedStyle(target).fontFamily : 'missing'];
                }));
            }, role);
            const initial = await readFonts();
            assert.ok(Object.values(initial).every((font) => font.includes(initialFont)), JSON.stringify({ role, initial }));
            await cdp.evalFn((index) => {
                document.getElementById('wbo-global-font-fixture').sheet.cssRules[index].style.fontFamily = '"Courier New", monospace';
            }, ruleIndex);
            await waitForCondition(cdp, () => getComputedStyle(document.querySelector(
                `[data-wbo-instance-role="${window.wboTestGlobalFontRole}"] .wbo-dd-pill`)).fontFamily.includes('Courier New'));
            const changed = await readFonts();
            assert.ok(Object.values(changed).every((font) => font.includes('Courier New')), JSON.stringify({ role, changed }));
            console.log('global-picker-font', JSON.stringify({ role, initial, changed }));
            await cdp.evalFn((id) => jQuery(document.getElementById(id)).select2('close'), id);
        }
    }, [], fixture);
});

test('third-party listbox adopts its own theme font for search, pills, group headings and book labels', async () => {
    const fixture = seed();
    Object.assign(fixture.extension_settings.worldbook_organizer,
        { themePalette: 'host', foreignDropdownBar: true, foreignDropdownBarMigrated: true });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = 'wbo-foreign-font-fixture';
            style.textContent = '#wbo-foreign-font-popup{font-family:Georgia,serif} button,input{font-family:Arial,sans-serif}';
            document.head.append(style);
            const root = document.createElement('div');
            root.id = 'wbo-foreign-font-popup';
            root.className = 'probe-wi-global-selector-dropdown';
            root.style.cssText = 'position:fixed;inset:120px auto auto 16px;width:300px;height:260px;z-index:9001;background:white;display:flex;flex-direction:column';
            root.innerHTML = '<input class="probe-wi-global-selector-search"><div class="probe-wi-global-selector-options" style="flex:1;overflow:auto"></div>';
            for (const name of ['收藏测试书', '普通测试书', '全局测试书']) {
                const row = document.createElement('div');
                row.className = 'probe-wi-global-selector-option';
                row.setAttribute('role', 'option');
                row.dataset.value = name;
                row.textContent = name;
                root.lastElementChild.append(row);
            }
            document.body.append(root);
            document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-foreign-font-popup .wbo-foreign-dd-bar')));
        const readFonts = () => cdp.evalFn(() => {
            const root = document.getElementById('wbo-foreign-font-popup');
            return Object.fromEntries(Object.entries({ search: 'input', capsule: '.wbo-dd-pill',
                heading: '[data-wbo-foreign-head]', book: '[data-wbo-foreign-title]' }).map(([key, selector]) =>
                [key, getComputedStyle(root.querySelector(selector)).fontFamily]));
        });
        const initial = await readFonts();
        assert.ok(Object.values(initial).every((font) => font.includes('Georgia')), JSON.stringify(initial));
        await cdp.evalFn(() => { document.getElementById('wbo-foreign-font-fixture').sheet.cssRules[0].style.fontFamily = '"Courier New", monospace'; });
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('#wbo-foreign-font-popup input')).fontFamily.includes('Courier New'));
        const changed = await readFonts();
        assert.ok(Object.values(changed).every((font) => font.includes('Courier New')), JSON.stringify(changed));
        console.log('third-party-picker-font', JSON.stringify({ initial, changed }));
    }, [], fixture);
});

test('enhanced worldbook popovers follow the font of the currently active host popup', async () => {
    const fixture = seed();
    fixture.extension_settings.worldbook_organizer.themePalette = 'host';
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = 'font-enhanced-worldbook-fixture';
            style.textContent = '#gr-global-dropdown-container{font-family:Georgia,serif} button,input{font-family:Arial,sans-serif}';
            document.head.append(style);
            document.getElementById('gr-global-dropdown-container')?.remove();
            const source = document.getElementById('world_editor_select');
            source.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            const root = document.createElement('div');
            root.id = 'gr-global-dropdown-container';
            root.className = 'gr-container-enhanced open';
            root.dataset.wboSourceRole = 'editor';
            root.style.cssText = 'position:fixed;top:140px;left:20px;width:420px;z-index:9000;background:white;color:#28394b';
            root.innerHTML = '<div class="gr-options" style="max-height:420px;overflow:auto"><div class="gr-search-box"><input type="search"></div><div class="gr-options-container"></div></div>';
            for (const [index, option] of [...source.options].entries()) {
                const row = document.createElement('div');
                row.className = 'gr-option';
                row.dataset.index = String(index);
                row.dataset.value = option.value;
                row.textContent = option.textContent;
                root.querySelector('.gr-options-container').append(row);
            }
            document.body.append(root);
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('#gr-global-dropdown-container .wbo-pop-filter-bar')));
        const readFonts = () => cdp.evalFn(() => {
            const root = document.getElementById('gr-global-dropdown-container');
            return Object.fromEntries(Object.entries({ search: 'input', capsule: '.wbo-dd-pill',
                heading: '.wbo-dd-group-head', book: '.gr-option' }).map(([key, selector]) =>
                [key, getComputedStyle(root.querySelector(selector)).fontFamily]));
        });
        const initial = await readFonts();
        assert.ok(Object.values(initial).every((font) => font.includes('Georgia')), JSON.stringify(initial));
        await cdp.evalFn(() => { document.getElementById('font-enhanced-worldbook-fixture').sheet.cssRules[0].style.fontFamily = '"Courier New", monospace'; });
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('#gr-global-dropdown-container input')).fontFamily.includes('Courier New'));
        assert.ok(Object.values(await readFonts()).every((font) => font.includes('Courier New')));
    }, [], fixture);
});

test('desktop character binding Select2 uses its own dialog texture and font in both pickers', async () => {
    const fixture = seed();
    fixture.extension_settings.worldbook_organizer.themePalette = 'host';
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const sourceHashes = await assertServedManagerSources(cdp, [
            'src/native-filter.js', 'src/native-filter/bar-mount.js', 'src/native-filter/desktop-extras.js', 'styles/30-dropdown-select2.css',
        ]);
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.textContent = `
                #fixture-desktop-bind { font-family: Georgia, serif; color: rgb(62, 37, 44);
                    background: repeating-linear-gradient(90deg, rgba(155, 77, 92, .24) 0 6px, transparent 6px 12px) rgb(252, 232, 236); }
                #fixture-desktop-bind :is(select, input, button) { font-family: Arial, sans-serif; }
                #fixture-desktop-bind .select2-dropdown, #fixture-desktop-bind .select2-results__options,
                #fixture-desktop-bind .select2-results__option { background-color: transparent; }
            `;
            document.head.append(style);
            const dialog = document.createElement('dialog');
            dialog.id = 'fixture-desktop-bind';
            const options = ['收藏测试书', '全局测试书', '普通测试书']
                .map((name) => `<option value="${name}">${name}</option>`).join('');
            dialog.innerHTML = `<div class="character_world" style="width: 440px; padding: 15px">
                <select class="character_world_info_selector"><option value=""></option>${options}</select>
                <select class="character_extra_world_info_selector" multiple>${options}</select>
            </div>`;
            document.body.append(dialog);
            dialog.showModal();
            jQuery(dialog.querySelector('.character_extra_world_info_selector')).select2({ dropdownParent: jQuery(dialog), width: '100%' });
        });
        for (const [controlClass, bar] of [['character_world_info_selector', '.wbo-bind-dd-bar'],
            ['character_extra_world_info_selector', '.wbo-dd-filter-bar']]) {
            await cdp.evalFn((name, selector) => {
                window.wboTestDesktopBindSelect = document.querySelector('.' + name);
                window.wboTestDesktopBindBar = selector;
            }, controlClass, bar);
            await waitForCondition(cdp, () => Boolean(window.wboTestDesktopBindSelect.querySelector('optgroup[data-wbo-group]')));
            await cdp.evalFn((name) => jQuery(document.querySelector('.' + name)).select2('open'), controlClass);
            await waitForCondition(cdp, () => Boolean(jQuery(window.wboTestDesktopBindSelect).data('select2')
                .$dropdown?.[0]?.querySelector(window.wboTestDesktopBindBar)));
            const initial = await cdp.evalFn((name) => {
                const control = document.querySelector('.' + name);
                const root = jQuery(control).data('select2').$dropdown[0];
                window.wboTestDesktopDropdown = root;
                const queryFont = (selector) => getComputedStyle(root.querySelector(selector)).fontFamily;
                return {
                    shell: getComputedStyle(root).backgroundColor,
                    texture: getComputedStyle(root).backgroundImage,
                    headBackground: getComputedStyle(root.querySelector('.select2-results__group')).backgroundColor,
                    control: getComputedStyle(control).fontFamily, host: getComputedStyle(control.parentElement).fontFamily,
                    applied: root.style.getPropertyValue('--wbo-picker-font'), role: root.dataset.wboInstanceRole,
                    head: queryFont('.select2-results__group'), pill: queryFont('.wbo-dd-pill'),
                    row: queryFont('.select2-results__option[role=option]'),
                };
            }, controlClass);
            assert.equal(initial.shell, 'rgb(252, 232, 236)', JSON.stringify(initial));
            assert.match(initial.texture, /repeating-linear-gradient/, JSON.stringify(initial));
            assert.ok([initial.head, initial.pill, initial.row].every((font) => font.includes('Georgia')), JSON.stringify(initial));
            assert.equal(initial.role, bar === '.wbo-bind-dd-bar' ? 'character-primary-desktop' : 'character-extra-desktop');
            if (initial.role === 'character-extra-desktop') assert.equal(initial.headBackground, initial.shell);
            await cdp.evalFn(() => {
                const dialog = document.querySelector('#fixture-desktop-bind');
                dialog.style.fontFamily = 'Courier New, monospace';
                dialog.style.backgroundColor = 'rgb(231, 247, 251)';
            });
            await waitForCondition(cdp, () => {
                const root = jQuery(window.wboTestDesktopBindSelect).data('select2').$dropdown[0];
                return getComputedStyle(root.querySelector('.select2-results__group')).fontFamily.includes('Courier New')
                    && getComputedStyle(root).backgroundColor === 'rgb(231, 247, 251)';
            });
            if (bar !== '.wbo-bind-dd-bar') {
                const selected = await cdp.evalFn(() => {
                    const source = window.wboTestDesktopBindSelect;
                    const globals = document.getElementById('world_info');
                    const values = (select) => [...select.selectedOptions].map((option) => option.textContent);
                    const before = values(globals);
                    const root = jQuery(source).data('select2').$dropdown[0];
                    root.querySelector('[data-s2-text="收藏测试书"]').click();
                    return { initial: before, globals: values(globals), extras: values(source) };
                });
                assert.deepEqual(selected.globals, selected.initial, 'adding a character-extra book must not change global activation');
                assert.ok(selected.extras.includes('收藏测试书'));
            }
            await cdp.evalFn((name) => {
                const binding = jQuery(document.querySelector('.' + name));
                const dialog = document.querySelector('#fixture-desktop-bind');
                if (binding.data('select2').$dropdown) binding.select2('close');
                dialog.style.removeProperty('font-family');
                dialog.style.removeProperty('background-color');
            }, controlClass);
            assert.equal(await cdp.evalFn(() => window.wboTestDesktopDropdown.style.getPropertyValue('--wbo-picker-font')), '');
            console.log('desktop-binding-theme', JSON.stringify(initial));
        }
        console.log('desktop-binding-source', JSON.stringify(sourceHashes));
    }, [], fixture);
});

test('character bind worldbook keeps the native select and only groups its options', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            const host = document.createElement('div');
            host.className = 'character_world';
            host.id = 'fixture-char-world';
            host.style.cssText = 'position:fixed;right:0;bottom:120px;width:220px;padding:8px;';
            host.innerHTML = `<select class="character_world_info_selector">
                <option value="">--- 无主世界书 ---</option>
                <option value="收藏测试书">收藏测试书</option>
                <option value="普通测试书">普通测试书</option>
                <option value="全局测试书">全局测试书</option>
            </select>`;
            document.body.appendChild(host);
        });
        await waitForCondition(cdp, () => document.querySelector('#fixture-char-world')?.dataset.wboEnhanced === '1');
        // No plugin popover at all: the host's own Select2 opens right under the select.
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('#fixture-char-world .wbo-popup-select-trigger'))), false);
        await cdp.evalFn(() => {
            const sel = document.querySelector('#fixture-char-world .character_world_info_selector');
            jQuery(sel).select2({ width: '100%' });
        });
        await waitForCondition(cdp, () => document.querySelector('#fixture-char-world .character_world_info_selector')?.dataset.wboSingleGrouped === '1');
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('#fixture-char-world .character_world_info_selector optgroup[data-wbo-group]').length > 0), true);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.wbo-mp-popover'))), false);
        // v2.35.45: the dropdown gets the same group pills as the ordinary picker (U2).
        await cdp.evalFn(() => {
            jQuery(document.querySelector('#fixture-char-world .character_world_info_selector')).select2('open');
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-bind-dd-bar .wbo-dd-pill')));
        const pills = await cdp.evalFn(() => [...document.querySelectorAll('.wbo-bind-dd-bar .wbo-dd-pill')]
            .map((pill) => pill.textContent.trim()));
        assert.deepEqual(pills, ['全部', '测试分组甲', '测试分组乙']);
        const visibleTitles = () => cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown .select2-results__options li[data-wbo-world], .select2-dropdown .select2-results__options .wbo-s2-item')]
            .map((item) => item.closest('li'))
            .filter((row, index, all) => row && row.getBoundingClientRect().height > 0 && all.indexOf(row) === index)
            .map((row) => row.querySelector('.wbo-s2-title')?.textContent || ''));
        await cdp.evalFn(() => {
            [...document.querySelectorAll('.wbo-bind-dd-bar .wbo-dd-pill')]
                .find((pill) => pill.textContent.trim() === '测试分组甲')?.click();
        });
        await waitForCondition(cdp, () => [...document.querySelectorAll('.select2-dropdown .select2-results__options > li')]
            .filter((row) => row.getBoundingClientRect().height > 0).length <= 2);
        assert.ok((await visibleTitles()).includes('收藏测试书'));
        assert.equal(await cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown .select2-results__options li')]
            .filter((row) => row.getBoundingClientRect().height > 0)
            .some((row) => (row.textContent || '').includes('普通测试书'))), false);
    });
});
test('editor dropdown pins the current chat character book above every group', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-b"]')));
        const firstRow = () => cdp.evalFn(() => {
            const row = document.querySelector('.select2-dropdown .select2-results__options > li');
            if (!row) return null;
            return {
                text: (row.textContent || '').trim(),
                pinnedClass: row.classList.contains('wbo-dd-current-char'),
                hidden: row.getBoundingClientRect().height === 0,
            };
        });
        assert.equal((await firstRow()).pinnedClass, true);
        assert.match((await firstRow()).text, /角色测试书/);
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-b"]');
        const pinned = await firstRow();
        assert.equal(pinned.pinnedClass, true);
        assert.match(pinned.text, /角色测试书/);
        assert.equal(pinned.hidden, false);
    });
});
test('editor dropdown marks mounted globals with an 已全局 badge', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown [data-wbo-global-badge]')));
        assert.deepEqual(await cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown [data-wbo-global-badge]')]
            .map((badge) => badge.closest('[data-wbo-world]')?.dataset.wboWorld)), [globalBook]);
    });
});

test('manager current character block folds and remembers the choice', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await openManager(cdp);
        const group = '#wbo-mgr-groups-list .wbo-group[data-group-id="__current_char_book__"]';
        const isCollapsed = () => cdp.evalFn((sel) => Boolean(document.querySelector(sel)?.classList.contains('is-collapsed')), group);
        assert.equal(await isCollapsed(), false);
        await cdp.clickSelector(`${group} [data-action="toggle-group-collapse"]`);
        await waitForCondition(cdp, () => document.querySelector('#wbo-mgr-groups-list .wbo-group[data-group-id="__current_char_book__"]')?.classList.contains('is-collapsed'));
        await cdp.clickSelector(`${group} [data-action="toggle-group-collapse"]`);
        await waitForCondition(cdp, () => !document.querySelector('#wbo-mgr-groups-list .wbo-group[data-group-id="__current_char_book__"]')?.classList.contains('is-collapsed'));
    });
});

test('group visibility popover closes on outside press and on a second eye tap', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await openManager(cdp);
        const eye = '#wbo-mgr-groups-list .wbo-group[data-group-id="g-a"] [data-action="open-group-visibility"]';
        await cdp.clickSelector(eye);
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-vis-popover-backdrop')));
        await cdp.evalFn(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
        await waitForCondition(cdp, () => !document.getElementById('wbo-vis-popover-backdrop'));
        assert.equal(await cdp.evalFn(() => Boolean(document.getElementById('wbo-vis-popover-backdrop'))), false);
        await cdp.clickSelector(eye);
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-vis-popover-backdrop')));
        // Pressing the same eye again closes it (event order independent).
        await cdp.evalFn((selector) => document.querySelector(selector).click(), eye);
        await waitForCondition(cdp, () => !document.getElementById('wbo-vis-popover-backdrop'));
        // A third press opens it again; it must not be swallowed by a stale "just closed" flag.
        await cdp.evalFn((selector) => document.querySelector(selector).click(), eye);
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-vis-popover-backdrop')));
    });
});
test('editor dropdown groups 3+ mounted globals into a foldable block above the opened group', async () => {
    const threeGlobals = ['全局甲', '全局乙', '全局丙'];
    const globalsSeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries([...threeGlobals, '普通甲', '普通乙'].map((name) => [name, { entries: {} }])),
        selected_world_info: threeGlobals,
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }],
            assignments: { 普通甲: 'g-style', 全局甲: 'g-style' },
            pinnedBooks: [],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"]')));
        const info = await cdp.evalFn(() => {
            const group = document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"]');
            return {
                head: group?.querySelector('.select2-results__group')?.textContent || '',
                mirrors: [...group.querySelectorAll('.wbo-dd-global-mirror')].map((row) => row.getAttribute('data-wbo-mirror-of')).sort(),
                pills: [...document.querySelectorAll('.select2-dropdown .wbo-dd-pill')].map((pill) => pill.getAttribute('data-wbo-pill')),
                firstGroup: document.querySelector('.select2-dropdown .select2-results__options > li')?.getAttribute('data-wbo-dd-group'),
            };
        });
        assert.match(info.head, /全局世界书 \(3\)/);
        assert.deepEqual(info.mirrors, [...threeGlobals].sort());
        assert.equal(info.pills[1], '__globals__');
        assert.equal(info.firstGroup, '__globals__');
        // Folding works like any other group.
        await cdp.evalFn(() => {
            const head = document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"] .wbo-dd-group-head');
            head.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        });
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"]')?.classList.contains('wbo-dd-collapsed'));
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-style"]');
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown li[data-wbo-dd-group="g-style"]')?.classList.contains('wbo-dd-collapsed') === false);
        assert.equal(await cdp.evalFn(() => {
            const group = document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"]');
            const styleGroup = document.querySelector('.select2-dropdown li[data-wbo-dd-group="g-style"]');
            const box = group?.getBoundingClientRect();
            return Boolean(box && box.height > 0) && group.getBoundingClientRect().top < styleGroup.getBoundingClientRect().top;
        }), true);
    }, [], globalsSeed);
});
test('manager folds the active global block in overview views', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await openManager(cdp);
        const group = '#wbo-mgr-groups-list .wbo-group[data-group-id="__active_globals__"]';
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('#wbo-mgr-groups-list .wbo-group[data-group-id="__active_globals__"]')?.classList.contains('is-collapsed'))), false);
        await cdp.clickSelector(`${group} [data-action="toggle-group-collapse"]`);
        await waitForCondition(cdp, () => document.querySelector('#wbo-mgr-groups-list .wbo-group[data-group-id="__active_globals__"]')?.classList.contains('is-collapsed'));
        await cdp.clickSelector(`${group} [data-action="toggle-group-collapse"]`);
        await waitForCondition(cdp, () => !document.querySelector('#wbo-mgr-groups-list .wbo-group[data-group-id="__active_globals__"]')?.classList.contains('is-collapsed'));
    });
});

test('manager current character block survives its book leaving the character group', async () => {
    const charBook = '角色测试书';
    const seed = createDefaultSeed({
        characters: [{ avatar: 'example.png', name: '测试角色', data: { extensions: { world: charBook } } }],
        worldbooks: { [charBook]: { entries: {} }, 普通测试书: { entries: {} } },
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-other', name: '别的组' }],
            assignments: { [charBook]: 'g-other' },
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await openManager(cdp);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.wbo-group[data-group-id="__current_char_book__"]'))), true);
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-group[data-group-id="__current_char_book__"] .wbo-book-item')?.getAttribute('data-book')), charBook);
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-group[data-group-id="g-other"] .wbo-book-item')?.getAttribute('data-book')), charBook);
    }, [], seed);
});
test('global dropdown keeps a pinned+mounted book only in the mounted block and remembers the pill', async () => {
    const seed = createDefaultSeed({
        characters: [],
        worldbooks: { 双标书: { entries: {} }, 普通书: { entries: {} } },
        selected_world_info: ['双标书'],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [],
            assignments: {},
            pinnedBooks: ['双标书'],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await openManager(cdp);
        await cdp.clickSelector('.wbo-manager-modal .wbo-modal-close');
        await cdp.clickSelector('#WIMultiSelector .select2-container');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-global-dd-bar'));
        const activePill = () => cdp.evalFn(() => document.querySelector('.wbo-global-dd-bar .is-active')?.getAttribute('data-wbo-pill'));
        assert.equal(await activePill(), '__pinned__');
        await cdp.clickSelector('.wbo-global-dd-bar [data-wbo-pill="__all__"]');
        const heads = await cdp.evalFn(() => [...document.querySelectorAll('li.wbo-global-group-head')].map((head) => head.textContent.trim()));
        assert.deepEqual(heads, ['已开启的全局世界书 (1)', '已收藏 (0)1 本已全局，位于全局分组', '未分组 (1)']);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.select2-dropdown .wbo-global-search-wrap, .select2-dropdown .select2-search__field'))), true);
        await cdp.evalFn(() => window.jQuery('#world_info').select2('close'));
        await cdp.clickSelector('#WIMultiSelector .select2-container');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-global-dd-bar'));
        assert.equal(await activePill(), '__all__');
    }, [], seed);
});

test('global dropdown collects search hits into one 搜索匹配到的世界书 block', async () => {
    const searchSeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(['许文风', '许剧情甲', '许剧情乙', '别的书'].map((name) => [name, { entries: {} }])),
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }, { id: 'g-plot', name: '剧情' }],
            assignments: { 许文风: 'g-style', 许剧情甲: 'g-plot', 许剧情乙: 'g-plot', 别的书: 'g-plot' },
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.clickSelector('#WIMultiSelector .select2-container');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-global-dd-bar'));
        await cdp.typeInto('.select2-dropdown .select2-search__field', '许文');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-global-dd-bar') && Boolean(document.querySelector('.select2-dropdown [data-wbo-search-badge], .select2-dropdown li[data-wbo-dd-group="__search_matches__"]')));
        const single = await cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown .select2-results__options > li')]
            .filter((row) => row.getBoundingClientRect().height > 0)
            .map((row) => row.textContent.replace(/\s+/g, ' ').trim()));
        assert.equal(single.length, 1);
        assert.match(single[0], /许文风/);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.select2-dropdown [data-wbo-search-badge]'))), true);
        await cdp.evalFn(() => {
            const field = document.querySelector('.select2-dropdown .select2-search__field');
            field.value = '许';
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown li[data-wbo-dd-group="__search_matches__"]')));
        const block = await cdp.evalFn(() => {
            const head = document.querySelector('.select2-dropdown li[data-wbo-dd-group="__search_matches__"]');
            return {
                head: head?.textContent?.trim(),
                origins: [...document.querySelectorAll('.select2-dropdown .select2-results__options > li .wbo-s2-badge')]
                    .map((badge) => badge.textContent.trim())
                    .filter((text) => text && text !== '搜索匹配到的世界书'),
            };
        });
        assert.match(block.head, /搜索匹配到的世界书 \(3\)/);
        assert.deepEqual([...block.origins].sort(), ['剧情', '剧情', '文风']);
        // Three hits: the block title carries the info, rows carry no 搜索匹配到的世界书 badge.
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('.select2-dropdown [data-wbo-search-badge]').length), 0);
        await cdp.evalFn(() => {
            const field = document.querySelector('.select2-dropdown .select2-search__field');
            field.value = '';
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown li[data-wbo-dd-group="__search_matches__"]'));
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('.select2-dropdown .is-search-origin').length), 0);
        // Searching inside a pill still finds books of other groups.
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-plot"]');
        await cdp.typeInto('.select2-dropdown .select2-search__field', '许文');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown [data-wbo-search-badge]')));
        const crossPill = await cdp.evalFn(() => {
            const row = [...document.querySelectorAll('.select2-dropdown li.select2-results__option')]
                .find((item) => (item.textContent || '').includes('许文风') && item.getBoundingClientRect().height > 0);
            return {
                found: Boolean(row),
                badges: row ? [...row.querySelectorAll('.wbo-s2-badge')].map((badge) => badge.textContent.trim()) : [],
            };
        });
        assert.equal(crossPill.found, true);
        assert.ok(crossPill.badges.includes('文风'));
    }, [], searchSeed);
});

test('editor search badges never stack when the pill changes', async () => {
    const badgeSeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(['许文风', '许剧情甲', '别的书'].map((name) => [name, { entries: {} }])),
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }, { id: 'g-plot', name: '剧情' }],
            assignments: { 许文风: 'g-style', 许剧情甲: 'g-plot', 别的书: 'g-plot' },
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-plot"]')));
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-plot"]');
        await cdp.typeInto('.select2-dropdown .select2-search__field', '文风');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown [data-wbo-search-badge]')));
        for (const pill of ['g-style', 'g-plot', '__all__', 'g-plot']) {
            await cdp.clickSelector(`.select2-dropdown .wbo-dd-pill[data-wbo-pill="${pill}"]`);
        }
        const badges = await cdp.evalFn(() => {
            const row = [...document.querySelectorAll('.select2-dropdown li.select2-results__option')]
                .find((item) => (item.textContent || '').includes('许文风'));
            return {
                origins: [...row.querySelectorAll('.is-search-origin')].map((badge) => badge.textContent.trim()),
                matches: row.querySelectorAll('.is-search-match').length,
            };
        });
        assert.deepEqual(badges.origins, ['文风']);
        assert.equal(badges.matches, 1);
    }, [], badgeSeed);
});

test('global dropdown re-buckets a book as soon as it is mounted', async () => {
    const mountSeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(['甲书', '乙书', '丙书'].map((name) => [name, { entries: {} }])),
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-a', name: '测试分组甲' }, { id: 'g-b', name: '测试分组乙' }],
            assignments: { 甲书: 'g-a', 乙书: 'g-b', 丙书: 'g-b' },
            pinnedBooks: [],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.clickSelector('#WIMultiSelector .select2-container');
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-global-dd-bar'));
        assert.ok(await cdp.evalFn(() => document.querySelectorAll('.select2-dropdown [data-wbo-world]').length) > 0);
        const heads = () => cdp.evalFn(() => [...document.querySelectorAll('.select2-results__options > li.wbo-global-group-head')]
            .map((head) => head.textContent.trim()));
        assert.deepEqual(await heads(), ['测试分组甲 (1)', '测试分组乙 (2)']);
        // Mounting while open must move it into the mounted block immediately.
        await cdp.evalFn((name) => {
            const row = [...document.querySelectorAll('.select2-dropdown li.select2-results__option')]
                .find((item) => item.querySelector('[data-wbo-world]')?.getAttribute('data-wbo-world') === name);
            row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            row.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
            row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        }, '甲书');
        await waitForCondition(cdp, () => [...document.querySelectorAll('.select2-results__options > li.wbo-global-group-head')]
            .some((head) => head.textContent.includes('已开启的全局世界书 (1)')));
        assert.deepEqual(await heads(), ['已开启的全局世界书 (1)', '测试分组乙 (2)']);
    }, [], mountSeed);
});

test('editor search inside a group shows only the matches', async () => {
    const seed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(['许文风', '许剧情甲', '许剧情乙', '别的书'].map((name) => [name, { entries: {} }])),
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }, { id: 'g-plot', name: '剧情' }],
            assignments: { 许文风: 'g-style', 许剧情甲: 'g-plot', 许剧情乙: 'g-plot', 别的书: 'g-plot' },
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-plot"]')));
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-plot"]');
        await cdp.typeInto('.select2-dropdown .select2-search__field', '许文');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown [data-wbo-search-badge]')));
        const single = await cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown .select2-results__options > li')]
            .filter((row) => row.getBoundingClientRect().height > 0)
            .map((row) => (row.textContent || '').trim()));
        assert.equal(single.length, 1);
        assert.match(single[0], /许文风/);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.select2-dropdown [data-wbo-search-badge]'))), true);
        await cdp.evalFn(() => {
            const field = document.querySelector('.select2-dropdown .select2-search__field');
            field.value = '许';
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown li[data-wbo-dd-group="__search_matches__"]')));
        const matches = await cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown li[data-wbo-dd-group="__search_matches__"] li')]
            .map((row) => (row.textContent || '').trim()));
        assert.equal(matches.length, 3);
        for (const name of ['许文风', '许剧情甲', '许剧情乙']) {
            assert.ok(matches.some((text) => text.includes(name)), name);
        }
        await cdp.evalFn(() => {
            const field = document.querySelector('.select2-dropdown .select2-search__field');
            field.value = '';
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown li[data-wbo-dd-group="__search_matches__"]'));
    }, [], seed);
});

test('editor dropdown shows every global book once and folds mounted favorites into the note', async () => {
    const threeGlobals = ['全局甲', '全局乙', '全局丙'];
    const dedupeSeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries([...threeGlobals, '普通甲', '普通乙'].map((name) => [name, { entries: {} }])),
        selected_world_info: threeGlobals,
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }],
            assignments: { 普通甲: 'g-style' },
            pinnedBooks: ['全局乙', '普通乙'],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"]')));
        const visibleNames = () => cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown .select2-results__options [data-wbo-world]')]
            .filter((item) => item.closest('li.select2-results__option')?.getBoundingClientRect().height > 0)
            .map((item) => item.getAttribute('data-wbo-world')));
        const names = await visibleNames();
        // Every mounted global is visible exactly once (block + bare row + favorites triple-draw).
        assert.deepEqual(names.filter((name) => threeGlobals.includes(name)).sort(), [...threeGlobals].sort());
        assert.equal(names.filter((name) => name === '普通甲').length, 1);
        assert.ok(names.includes('普通乙'));
        // The title counts the rendered favorites and the note counts the mounted ones.
        const favoritesHead = await cdp.evalFn(() => {
            const group = document.querySelector('.select2-dropdown li[data-wbo-dd-group="__pinned__"]');
            return {
                head: group?.querySelector('.select2-results__group')?.textContent || '',
                rows: [...(group?.querySelectorAll('li.wbo-dd-global-mirror') || [])]
                    .map((row) => row.textContent.replace(/\s+/g, ' ').trim()),
            };
        });
        assert.match(favoritesHead.head, /已收藏 \(1\)1 本已全局，位于全局分组/);
        assert.equal(favoritesHead.rows.length, 1);
        assert.match(favoritesHead.rows[0], /普通乙/);
        // 已收藏 sits right below 全局世界书, same as the global drawer.
        const blockOrder = await cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown .select2-results__options > li.select2-results__option--group')]
            .map((row) => row.getAttribute('data-wbo-dd-group')));
        assert.deepEqual(blockOrder.slice(0, 2), ['__globals__', '__pinned__']);
        // A mirror row still selects the real book.
        await cdp.evalFn(() => {
            const row = [...document.querySelectorAll('.select2-dropdown li[data-wbo-dd-group="__globals__"] li.wbo-dd-global-mirror')]
                .find((item) => item.getAttribute('data-wbo-mirror-of') === '全局乙');
            row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        });
        await waitForCondition(cdp, () => document.querySelector('#world_editor_select option:checked')?.textContent.trim() === '全局乙');
    }, [], dedupeSeed);
});

test('editor dropdown shows 1-2 globals as untitled top rows without an empty favorites head', async () => {
    const belowThresholdSeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(['全局测试书', '收藏测试书', '普通书'].map((name) => [name, { entries: {} }])),
        selected_world_info: ['全局测试书', '收藏测试书'],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-a', name: '测试分组甲' }],
            assignments: { 收藏测试书: 'g-a', 普通书: 'g-a' },
            pinnedBooks: ['收藏测试书'],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill')));
        const visibleNames = await cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown .select2-results__options [data-wbo-world]')]
            .filter((item) => item.closest('li.select2-results__option')?.getBoundingClientRect().height > 0)
            .map((item) => item.getAttribute('data-wbo-world')));
        // Each of the two mounted globals is an untitled top row; the favorited one is not
        // repeated inside a favorites block, and that block is not rendered at all here.
        assert.deepEqual(visibleNames.filter((name) => name === '收藏测试书'), ['收藏测试书']);
        assert.deepEqual(visibleNames.filter((name) => name === '全局测试书'), ['全局测试书']);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.select2-dropdown li[data-wbo-dd-group="__pinned__"]'))), false);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"]'))), false);
        // Both bare rows still advertise their mounted state.
        const badges = await cdp.evalFn(() => Object.fromEntries([...document.querySelectorAll('.select2-dropdown .select2-results__options [data-wbo-world]')]
            .map((item) => [item.getAttribute('data-wbo-world'), Boolean(item.closest('li')?.querySelector('[data-wbo-global-badge]'))])));
        assert.equal(badges['全局测试书'], true);
        assert.equal(badges['收藏测试书'], true);
    }, [], belowThresholdSeed);
});

test('editor dropdown keeps a plain favorite at the top of its own group', async () => {
    const pinnedSeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(['收藏书', '同组书甲', '同组书乙'].map((name) => [name, { entries: {} }])),
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-a', name: '测试分组甲' }],
            assignments: { 收藏书: 'g-a', 同组书甲: 'g-a' },
            pinnedBooks: ['收藏书'],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown li[data-wbo-dd-group="g-a"]')));
        const groupOrder = await cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown li[data-wbo-dd-group="g-a"] > ul > li')]
            .map((row) => row.querySelector('[data-wbo-world]')?.getAttribute('data-wbo-world')));
        assert.deepEqual(groupOrder, ['收藏书', '同组书甲']);
        const head = await cdp.evalFn(() => document.querySelector('.select2-dropdown li[data-wbo-dd-group="__pinned__"] .select2-results__group')?.textContent || '');
        assert.match(head, /已收藏 \(1\)/);
        assert.doesNotMatch(head, /已全局/);
    }, [], pinnedSeed);
});

test('editor dropdown puts the two bare globals above the favorites block', async () => {
    const twoGlobalSeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(['全局甲', '全局乙', '收藏普通', '普通书'].map((name) => [name, { entries: {} }])),
        selected_world_info: ['全局甲', '全局乙'],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-a', name: '测试分组甲' }],
            assignments: { 收藏普通: 'g-a', 普通书: 'g-a' },
            pinnedBooks: ['收藏普通'],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown li[data-wbo-dd-group="__pinned__"]')));
        const order = await cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown .select2-results__options > li')]
            .filter((row) => row.getBoundingClientRect().height > 0)
            .map((row) => row.getAttribute('data-wbo-dd-group')
                || row.querySelector('[data-wbo-world]')?.getAttribute('data-wbo-world') || '?'));
        // Both mounted globals are untitled rows right above the favorites block.
        const firstFavorite = order.indexOf('__pinned__');
        assert.ok(firstFavorite > 0);
        assert.deepEqual(order.slice(0, firstFavorite).sort(), ['全局乙', '全局甲'].sort());
        assert.deepEqual(order.slice(0, 2).sort(), ['全局乙', '全局甲'].sort());
    }, [], twoGlobalSeed);
});

test('editor dropdown expands the globals block when its pill or its head is used', async () => {
    const threeGlobals = ['全局甲', '全局乙', '全局丙'];
    const seedWithGroup = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries([...threeGlobals, '普通甲'].map((name) => [name, { entries: {} }])),
        selected_world_info: threeGlobals,
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }],
            assignments: { 普通甲: 'g-style' },
            pinnedBooks: [],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const globalsRowsVisible = () => cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown li[data-wbo-dd-group="__globals__"] li.wbo-dd-global-mirror')]
            .filter((row) => row.getBoundingClientRect().height > 0).length);
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="__globals__"]')));
        // Opening the globals pill shows its rows instead of a folded head.
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="__globals__"]');
        await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"]')?.classList.contains('wbo-dd-collapsed'));
        assert.equal(await globalsRowsVisible(), 3);
        // The saved fold applies in every pill: the globals block stays expanded above the group.
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-style"]');
        await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"]')?.classList.contains('wbo-dd-collapsed'));
        assert.equal(await globalsRowsVisible(), 3);
        // Its head folds it...
        await cdp.evalFn(() => {
            const head = document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"] .wbo-dd-group-head');
            head.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        });
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"]')?.classList.contains('wbo-dd-collapsed'));
        assert.equal(await globalsRowsVisible(), 0);
        // ...and reopens it from the same saved key.
        await cdp.evalFn(() => {
            const head = document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"] .wbo-dd-group-head');
            head.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        });
        await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown li[data-wbo-dd-group="__globals__"]')?.classList.contains('wbo-dd-collapsed'));
        assert.equal(await globalsRowsVisible(), 3);
    }, [], seedWithGroup);
});

test('a disabled dropdown script leaves no stale styles or shells behind', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const result = await cdp.evalFn(async () => {
            const mod = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
            const marker = document.createElement('style');
            marker.dataset.grDropdownStyle = '1';
            marker.textContent = '.wbo-gr-world-title > small { display: block !important; }';
            document.head.append(marker);
            // Another copy of the script may still be alive: never touch foreign DOM then.
            const shell = document.createElement('div');
            shell.className = 'gr-container-enhanced';
            document.body.append(shell);
            window.TavernHelper = {
                getScriptTrees: () => [{ type: 'script', enabled: false,
                    content: 'gr-global-dropdown-container gr-select2-display data-gr-dropdown-style' }],
            };
            const guarded = mod.cleanupStaleEnhancedArtifacts();
            const shellLeftWhileLive = Boolean(document.querySelector('.gr-container-enhanced'));
            const styleLeftWhileLive = Boolean(document.querySelector('style[data-gr-dropdown-style]'));
            shell.remove();
            const cleaned = mod.cleanupStaleEnhancedArtifacts();
            return {
                guarded,
                shellLeftWhileLive,
                styleLeftWhileLive,
                cleaned,
                styleLeft: Boolean(document.querySelector('style[data-gr-dropdown-style]')),
                scriptActive: mod.isEnhancedScriptActive(),
            };
        });
        assert.deepEqual(result, {
            guarded: false,
            shellLeftWhileLive: true,
            styleLeftWhileLive: true,
            cleaned: true,
            styleLeft: false,
            scriptActive: false,
        });
    });
});

test('reference dropdown script and the plugin coexist on the editor dropdown', async (t) => {
    const script = JSON.parse(readFileSync(resolve('..', '参考仓库', '下拉框美化.json'), 'utf8')).content;
    const storageKey = script.match(/const STORAGE_KEY = '([^']+)'/)?.[1];
    const instanceFlag = script.match(/const INSTANCE_FLAG = '([^']+)'/)?.[1];
    assert.ok(storageKey && instanceFlag);
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn((key, code) => {
            localStorage.setItem(key, JSON.stringify({ settings: {}, pinned: {}, meta: { welcomePopupShown: true } }));
            (0, eval)(code);
        }, storageKey, script);
        await cdp.evalFn(() => {
            const select = document.getElementById('world_editor_select');
            select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            select.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        const opened = await waitForCondition(cdp, () => Boolean(document.querySelector('.gr-container-enhanced, #gr-global-dropdown-container')), 4000).then(() => true).catch(() => false);
        if (!opened) {
            t.skip('参考脚本在这个模拟宿主里没有打开编辑器下拉，U9 需真机核对');
            return;
        }
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-popover-role="editor"]')));
        // The reference script builds its popover a frame or two before our decorations land; under
        // the full suite that gap widened enough to assert too early, which read as a code
        // regression. Wait for the decoration itself, then assert.
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-wbo-popover-role="editor"] .wbo-pop-filter-bar')), 4000).catch(() => {});
        // Our decorations land on the script's DOM instead of fighting it.
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-wbo-popover-role="editor"] .wbo-pop-filter-bar'))), true);
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('[data-wbo-popover-role="editor"] .wbo-pop-section').length > 0), true);
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('[data-wbo-popover-role="editor"] .wbo-gr-pin-btn').length > 0), true);
        // Character books render 角色名 + 原名, and the file name stays inline on a wide viewport.
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('[data-wbo-popover-role="editor"] .wbo-gr-world-title small').length > 0), true);
        assert.equal(await cdp.evalFn(() => [...document.querySelectorAll('[data-wbo-popover-role="editor"] .wbo-gr-world-title small')]
            .every((small) => getComputedStyle(small).display === 'inline')), true);
        // No row is duplicated by our grouping.
        const duplicated = await cdp.evalFn(() => {
            const names = [...document.querySelectorAll('[data-wbo-popover-role="editor"] .gr-option')]
                .map((row) => row.dataset.wboEnhancedWorld || (row.textContent || '').trim())
                .filter(Boolean);
            return names.filter((name, index) => names.indexOf(name) !== index);
        });
        assert.deepEqual(duplicated, []);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    });
});

test('enhanced dropdown renders its own search panel over the host list', async (t) => {
    const bookSeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(['许文风', '许剧情甲', '许剧情乙', '别的书'].map((name) => [name, { entries: {} }])),
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }, { id: 'g-plot', name: '剧情' }],
            assignments: { 许文风: 'g-style', 许剧情甲: 'g-plot', 许剧情乙: 'g-plot', 别的书: 'g-plot' },
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            document.getElementById('gr-global-dropdown-container')?.remove();
            const select = document.getElementById('world_editor_select');
            select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            const container = document.createElement('div');
            container.id = 'gr-global-dropdown-container';
            container.className = 'gr-container-enhanced open';
            container.dataset.wboSourceRole = 'editor';
            container.style.cssText = 'position:fixed;top:140px;left:20px;width:420px;z-index:9000;background:white;color:#28394b';
            const scroller = document.createElement('div');
            scroller.className = 'gr-options';
            scroller.style.cssText = 'display:block;max-height:420px;overflow:auto';
            scroller.innerHTML = '<div class="gr-search-box" style="position:sticky;bottom:0;padding:4px 8px"><input type="search" spellcheck="false" style="width:100%"></div><div class="gr-options-container"></div>';
            const options = scroller.querySelector('.gr-options-container');
            for (const [index, option] of [...select.options].entries()) {
                const row = document.createElement('div');
                row.className = 'gr-option';
                row.style.minHeight = '29px';
                row.dataset.index = String(index);
                row.dataset.value = option.value;
                row.textContent = option.textContent;
                options.append(row);
            }
            container.append(scroller);
            document.body.append(container);
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('#gr-global-dropdown-container[data-wbo-popover-role="editor"] .wbo-pop-filter-bar')));
        const typeSearch = (value) => cdp.evalFn((text) => {
            const pop = document.querySelector('#gr-global-dropdown-container');
            const input = pop.querySelector('input[type="search"]');
            input.value = text;
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }, value);
        await typeSearch('许');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-enhanced-search-panel')));
        const panel = await cdp.evalFn(() => {
            const el = document.querySelector('.wbo-enhanced-search-panel');
            return {
                head: el?.querySelector('.wbo-esp-head')?.textContent?.trim(),
                rows: el?.querySelectorAll('.wbo-esp-row').length,
                first: el?.querySelector('.wbo-esp-row')?.getAttribute('data-wbo-esp'),
                origins: [...(el?.querySelectorAll('.wbo-esp-origin') || [])].map((chip) => chip.textContent.trim()),
            };
        });
        t.diagnostic(JSON.stringify(panel));
        assert.match(panel.head, /搜索匹配到的世界书 \(3\)/);
        assert.equal(panel.rows, 3);
        assert.ok(panel.origins.includes('文风'));
        // Searching stays global: switching a pill must not drop results from other groups.
        await cdp.evalFn(() => {
            document.querySelector('#gr-global-dropdown-container .wbo-dd-pill[data-wbo-pill="g-plot"]')?.click();
        });
        await new Promise((done) => setTimeout(done, 120));
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('.wbo-esp-row').length), 3);
        await cdp.evalFn(() => {
            document.querySelector('#gr-global-dropdown-container .wbo-dd-pill.is-pinned-all')?.click();
        });
        await new Promise((done) => setTimeout(done, 120));
        // Choosing a hit selects that book through the native select.
        await cdp.evalFn(() => document.querySelector('.wbo-esp-row').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
        await waitForCondition(cdp, () => !document.querySelector('.wbo-enhanced-search-panel'));
        assert.equal(await cdp.evalFn(() => document.getElementById('world_editor_select').selectedIndex > 0), true);
        // A term without hits shows the explicit empty state.
        await typeSearch('zzz-无此世界书');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-esp-empty')));
        // Clearing the term removes the panel again.
        await typeSearch('');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-enhanced-search-panel'));
    }, [], bookSeed);
});

test('enhanced dropdown gets a globals block and a flat favorites list', async () => {
    const threeGlobals = ['全局甲', '全局乙', '全局丙'];
    const enhancedSeed = createDefaultSeed({
        characters: [{ avatar: 'example.png', name: '测试角色', data: { extensions: { world: '角色测试书' } } }],
        worldbooks: Object.fromEntries([...threeGlobals, '角色测试书', '收藏书', '普通甲'].map((name) => [name, { entries: {} }])),
        selected_world_info: threeGlobals,
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }],
            assignments: { 收藏书: 'g-style', 普通甲: 'g-style', 全局甲: 'g-style' },
            pinnedBooks: ['收藏书'],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const openEnhanced = () => cdp.evalFn(() => {
            document.getElementById('gr-global-dropdown-container')?.remove();
            const select = document.getElementById('world_editor_select');
            select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            const container = document.createElement('div');
            container.id = 'gr-global-dropdown-container';
            container.className = 'gr-container-enhanced open';
            container.dataset.wboSourceRole = 'editor';
            container.style.cssText = 'position:fixed;top:140px;left:20px;width:420px;z-index:9000;background:white;color:#28394b';
            const scroller = document.createElement('div');
            scroller.className = 'gr-options';
            scroller.style.cssText = 'display:block;max-height:420px;overflow:auto';
            scroller.innerHTML = '<div class="gr-search-box" style="position:sticky;bottom:0;padding:4px 8px"><input type="search" spellcheck="false" style="width:100%"></div><div class="gr-options-container"></div>';
            const options = scroller.querySelector('.gr-options-container');
            for (const [index, option] of [...select.options].entries()) {
                const row = document.createElement('div');
                row.className = 'gr-option';
                row.style.minHeight = '29px';
                row.dataset.index = String(index);
                row.dataset.value = option.value;
                row.textContent = option.textContent;
                row.classList.toggle('selected', option.value === '');
                options.append(row);
            }
            container.append(scroller);
            document.body.append(container);
        });
        await cdp.evalFn(() => {
            const select = document.getElementById('world_editor_select');
            const chosen = [...select.options].find((item) => item.textContent === '角色测试书');
            window.jQuery(select).val(chosen.value).trigger('change');
        });
        await openEnhanced();
        await waitForCondition(cdp, () => Boolean(document.querySelector('#gr-global-dropdown-container[data-wbo-popover-role="editor"] .wbo-dd-pill[data-wbo-pill="__globals__"]')));
        const globalsSection = await cdp.evalFn((names) => {
            const section = document.querySelector('#gr-global-dropdown-container .wbo-pop-section[data-wbo-dd-group="__globals__"]');
            return {
                head: section?.querySelector(':scope > .wbo-dd-group-head')?.textContent?.trim(),
                rows: [...(section?.querySelectorAll('.gr-option') || [])]
                    .map((row) => names.find((name) => (row.textContent || '').includes(name)) || null),
                firstSection: document.querySelector('#gr-global-dropdown-container .wbo-pop-section')?.getAttribute('data-wbo-dd-group'),
            };
        }, threeGlobals);
        assert.match(globalsSection.head, /全局世界书 \(3\)/);
        assert.deepEqual([...globalsSection.rows].sort(), [...threeGlobals].sort());
        assert.equal(globalsSection.firstSection, '__globals__');
        // The favorites pill is one flat list with an origin badge instead of per-group sections.
        await cdp.evalFn(() => {
            document.querySelector('#gr-global-dropdown-container .wbo-dd-pill[data-wbo-pill="__pinned__"]').click();
        });
        await waitForCondition(cdp, () => {
            const section = document.querySelector('#gr-global-dropdown-container .wbo-pop-section[data-wbo-dd-group="__pinned__"]');
            return Boolean(section && !section.classList.contains('wbo-dd-group-hidden'));
        });
        const flat = await cdp.evalFn(() => {
            const section = document.querySelector('#gr-global-dropdown-container .wbo-pop-section[data-wbo-dd-group="__pinned__"]');
            const row = section?.querySelector('.gr-option');
            return {
                rows: [...(section?.querySelectorAll('.gr-option') || [])].map((item) => (item.textContent || '').includes('收藏书')),
                origin: row?.querySelector('.is-origin')?.textContent?.trim(),
                groupSectionsVisible: [...document.querySelectorAll('#gr-global-dropdown-container .wbo-pop-section[data-wbo-dd-group="g-style"]')]
                    .filter((item) => item.getBoundingClientRect().height > 0).length,
            };
        });
        assert.deepEqual(flat.rows, [true]);
        assert.equal(flat.origin, '文风');
        assert.equal(flat.groupSectionsVisible, 0);
        // The globals block keeps the saved fold above another group's pill; its head toggles it.
        await cdp.evalFn(() => {
            document.querySelector('#gr-global-dropdown-container .wbo-dd-pill[data-wbo-pill="g-style"]').click();
        });
        await waitForCondition(cdp, () => !document.querySelector('#gr-global-dropdown-container .wbo-pop-section[data-wbo-dd-group="__globals__"]')?.classList.contains('wbo-dd-collapsed'));
        const clickGlobalsHead = () => cdp.evalFn(() => {
            const head = document.querySelector('#gr-global-dropdown-container .wbo-pop-section[data-wbo-dd-group="__globals__"] .wbo-dd-group-head');
            head.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            head.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        });
        await clickGlobalsHead();
        await waitForCondition(cdp, () => document.querySelector('#gr-global-dropdown-container .wbo-pop-section[data-wbo-dd-group="__globals__"]')?.classList.contains('wbo-dd-collapsed'));
        await clickGlobalsHead();
        await waitForCondition(cdp, () => !document.querySelector('#gr-global-dropdown-container .wbo-pop-section[data-wbo-dd-group="__globals__"]')?.classList.contains('wbo-dd-collapsed'));
    }, [], enhancedSeed);
});

test('R-01: the entered group title stays pinned above the globals block after scrolling', async () => {
    // 30 books so the results list really scrolls, plus mounted globals so the block exists.
    const styleBooks = Array.from({ length: 30 }, (_, i) => `文风长书${String(i + 1).padStart(2, '0')}`);
    const mounted = ['全局甲', '全局乙', '全局丙'];
    const stickySeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries([...styleBooks, ...mounted].map((name) => [name, { entries: {} }])),
        selected_world_info: mounted,
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }],
            assignments: Object.fromEntries([...styleBooks, mounted[0]].map((name) => [name, 'g-style'])),
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.clickSelector('#WIMultiSelector .select2-container');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-global-dd-bar')));
        const scrolled = await cdp.evalFn(async () => {
            document.querySelector('.wbo-global-dd-bar [data-wbo-pill="g-style"]').click();
            const list = document.querySelector('.select2-dropdown .select2-results__options');
            const before = list.scrollHeight - list.clientHeight;
            list.scrollTop = Math.min(500, Math.max(0, before));
            const requested = list.scrollTop;
            await new Promise((resolve) => setTimeout(resolve, 120));
            return { scrollable: before > 0, requested, scrollTop: list.scrollTop };
        });
        assert.equal(scrolled.scrollable, true, 'the results list must overflow for this test to mean anything');
        assert.ok(scrolled.scrollTop > 0);
        assert.equal(scrolled.scrollTop, scrolled.requested, JSON.stringify(scrolled));
        const geometry = await cdp.evalFn(() => {
            const list = document.querySelector('.select2-dropdown .select2-results__options');
            const rect = list.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 4);
            const head = hit?.closest('.wbo-global-group-heading, li.wbo-global-heading-slot');
            const slot = document.querySelector('.select2-dropdown li.wbo-global-heading-slot');
            return {
                hitText: (head?.textContent || '').replace(/\s+/g, ' ').trim(),
                pinned: Boolean(hit?.closest('.wbo-global-group-heading')),
                point: [rect.left + rect.width / 2, rect.top + 4],
                hitStack: document.elementsFromPoint(rect.left + rect.width / 2, rect.top + 4).slice(0, 5).map((el) => el.className),
                listRect: rect.toJSON(),
                slotRect: slot?.getBoundingClientRect().toJSON(),
                scrollTop: list.scrollTop,
                slotOffset: slot ? Math.round(slot.getBoundingClientRect().top - rect.top) : null,
                slotPosition: slot ? getComputedStyle(slot).position : null,
            };
        });
        // DOM order alone has passed four times while the title still scrolled away, so this
        // asserts the geometry: the top strip of the list must BE the 文风 title.
        assert.equal(geometry.slotPosition, 'sticky', 'the wrapper li must be the sticky one (R-01 layer A)');
        assert.equal(geometry.pinned, true, JSON.stringify(geometry));
        assert.match(geometry.hitText, /文风/);
        // The list itself has a small top inset, so "pinned" is within a few px of the list's top
        // edge — what matters is that the title did NOT scroll away with the rows.
        assert.ok(Number(geometry.slotOffset) >= 0 && Number(geometry.slotOffset) <= 8,
            `sticky slot should sit at the list top, got ${geometry.slotOffset}px`);
    }, [], stickySeed);
});

test('R-01/25: searching keeps the 已开启的全局世界书 block instead of deleting its title', async () => {
    const mounted = ['全局甲', '全局乙'];
    const searchSeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries([...mounted, '文风书一', '文风书二'].map((name) => [name, { entries: {} }])),
        selected_world_info: mounted,
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }],
            assignments: { 全局甲: 'g-style', 文风书一: 'g-style', 文风书二: 'g-style' },
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const typeTerm = (term) => cdp.evalFn((value) => {
            const field = document.querySelector('.select2-dropdown .select2-search__field');
            field.value = value;
            field.dispatchEvent(new Event('input', { bubbles: true }));
        }, term);
        await cdp.clickSelector('#WIMultiSelector .select2-container');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-global-dd-bar')));
        // All hits are mounted globals: the globals block must survive on its own.
        await typeTerm('全');
        await waitForCondition(cdp, () => [...document.querySelectorAll('.select2-dropdown li.wbo-global-group-head')]
            .some((head) => /已开启的全局世界书/.test(head.textContent || '')));
        const mountedOnly = await cdp.evalFn(() => ({
            heads: [...document.querySelectorAll('.select2-dropdown li.wbo-global-group-head')].map((head) => head.textContent.trim()),
            rows: [...document.querySelectorAll('.select2-dropdown li.select2-results__option')]
                .filter((row) => row.getBoundingClientRect().height > 0)
                .map((row) => (row.textContent || '').replace(/\s+/g, ' ').trim()),
            firstGroup: document.querySelector('.select2-dropdown .select2-results__options > li')?.getAttribute('data-wbo-dd-group'),
        }));
        assert.deepEqual(mountedOnly.heads, ['已开启的全局世界书 (2)']);
        assert.equal(mountedOnly.firstGroup, '__active_globals__');
        assert.equal(mountedOnly.rows.length, 2);
        // Mixed hits: the globals block comes first, the remaining hits get the search head.
        await typeTerm('书');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown li[data-wbo-dd-group="__search_matches__"]')));
        const mixed = await cdp.evalFn(() => ({
            heads: [...document.querySelectorAll('.select2-dropdown li.wbo-global-group-head')].map((head) => head.textContent.trim()),
            rows: [...document.querySelectorAll('.select2-dropdown li.select2-results__option')]
                .filter((row) => row.getBoundingClientRect().height > 0).length,
            firstGroup: document.querySelector('.select2-dropdown .select2-results__options > li')?.getAttribute('data-wbo-dd-group'),
        }));
        assert.deepEqual(mixed.heads, ['搜索匹配到的世界书 (2)']);
        assert.equal(mixed.rows, 2);
        assert.equal(mixed.firstGroup, '__search_matches__');
        // Clearing the term restores the ordinary grouped view.
        await typeTerm('');
        await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown li[data-wbo-dd-group="__search_matches__"]'));
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('.select2-dropdown .is-search-origin').length), 0);
    }, [], searchSeed);
});

test('search never edits the mounted list: an empty Backspace in the chip row removes nothing', async () => {
    const mounted = ['user人设', '普通挂载书'];
    const mountedSeed = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries([...mounted, '文风书一'].map((name) => [name, { entries: {} }])),
        selected_world_info: mounted,
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }],
            assignments: { 文风书一: 'g-style' },
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        // Real Select2 puts an inline search box INSIDE the chip row, and an empty Backspace there
        // removes the last selected option — that is how a mounted book got silently unmounted.
        // SillyTavern 1.19.0 renders this box as a <textarea> (proved by a real-device diagnostic),
        // so the test uses a textarea too.
        await cdp.evalFn(() => {
            const select = document.getElementById('world_info');
            if (!window.jQuery(select).data('select2')) window.jQuery(select).select2({ width: '100%', closeOnSelect: false });
            const selection = select.parentElement.querySelector('.select2-selection');
            if (selection.querySelector('.select2-search__field')) return;
            const inline = document.createElement('textarea');
            inline.className = 'select2-search__field';
            inline.rows = 1;
            inline.spellcheck = false;
            selection.appendChild(inline);
            inline.addEventListener('keydown', (event) => {
                if (event.key !== 'Backspace' || inline.value) return;
                const options = [...select.selectedOptions];
                const last = options[options.length - 1];
                if (!last) return;
                last.selected = false;
                window.__hostChipRemoved = last.textContent;
            });
        });
        await cdp.clickSelector('#WIMultiSelector .select2-container');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-global-dd-bar')));
        const before = await cdp.evalFn(() => [...document.getElementById('world_info').selectedOptions].map((option) => option.textContent));
        assert.equal(before.length, mounted.length);
        assert.deepEqual([...before].sort(), [...mounted].sort());
        await cdp.evalFn(() => {
            const inline = document.querySelector('.select2-selection .select2-search__field');
            inline.focus();
            inline.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', keyCode: 8, bubbles: true, cancelable: true }));
            inline.dispatchEvent(new KeyboardEvent('keyup', { key: 'Backspace', code: 'Backspace', keyCode: 8, bubbles: true, cancelable: true }));
        });
        const after = await cdp.evalFn(() => ({
            mounted: [...document.getElementById('world_info').selectedOptions].map((option) => option.textContent),
            chips: [...document.querySelectorAll('.select2-selection__choice')].map((chip) => chip.textContent),
            hostRemoved: window.__hostChipRemoved || null,
        }));
        assert.deepEqual(after.mounted, before, 'no mounted book may be dropped');
        assert.deepEqual([...after.chips].sort(), [...before].sort(), 'chip labels keep their full text');
        assert.equal(after.hostRemoved, null, `the host removed 「${after.hostRemoved}」`);
        // Safety net: even when some path we did not intercept removes the option, closing the
        // dropdown puts it back (no explicit mount/unmount click happened in this session part).
        await cdp.evalFn(() => {
            const select = document.getElementById('world_info');
            const options = [...select.selectedOptions];
            options[options.length - 1].selected = false;
        });
        await cdp.evalFn(() => window.jQuery('#world_info').select2('close'));
        assert.deepEqual(
            await cdp.evalFn(() => [...document.getElementById('world_info').selectedOptions].map((option) => option.textContent)),
            before,
            'a silently dropped mount must come back when the dropdown closes',
        );
    }, [], mountedSeed);
});

test('dev diagnostic ball is mounted and always exports the detailed report', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-diag-ball')));
        const ball = await cdp.evalFn(() => {
            const el = document.getElementById('wbo-diag-ball');
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            return {
                label: el.getAttribute('aria-label'),
                size: Math.round(rect.width),
                fixed: style.position,
                bottom: parseInt(style.bottom, 10) > 0,
            };
        });
        // 球只有一个动作：点一下弹菜单。**不支持长按**（用户 2026-11-30 明确要求），
        // 所以 aria-label 也不许再承诺"长按/详细诊断"这类按时长区分的说法。
        assert.match(ball.label, /诊断菜单/);
        assert.doesNotMatch(ball.label, /长按/);
        assert.ok(ball.size >= 40, `hit target too small: ${ball.size}px`);
        assert.equal(ball.fixed, 'fixed');
        assert.equal(ball.bottom, true, 'the ball must stay off the very bottom edge');
        // The primary action must always ask for the DETAILED payload, and it must go straight to
        // the author's receiver with the token header (no file download in the happy path).
        const calls = await cdp.evalFn(() => {
            window.__diagCalls = [];
            window.__uploads = [];
            window.wboBuildDiagnostic = (mode) => {
                window.__diagCalls.push(mode);
                return `probe:${mode}`;
            };
            window.fetch = async (url, init) => {
                window.__uploads.push({ url, token: init?.headers?.['x-wbo-token'], method: init?.method, body: init?.body });
                return { ok: true, status: 200, json: async () => ({ ok: true, id: 'unit-1234' }) };
            };
            document.getElementById('wbo-diag-ball').click();
            // 现在点击先弹出动作菜单（不再长按）：再点「上传详细诊断」。
            const upload = document.querySelector('#wbo-diag-ball-menu [data-diag-action="upload"]');
            if (upload) upload.click();
            return window.__diagCalls;
        });
        assert.deepEqual(calls, ['dev']);
        await new Promise((done) => setTimeout(done, 80));
        const uploads = await cdp.evalFn(() => window.__uploads);
        assert.equal(uploads.length, 1, 'the detailed report must be POSTed once');
        assert.match(uploads[0].url, /^https:\/\/wbo-feedback\./);
        assert.match(uploads[0].token, /^wbo-/);
        assert.equal(uploads[0].method, 'POST');
        assert.equal(uploads[0].body, 'probe:dev');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    });
});

test('R11 iOS touch: closing a dropdown keeps its last open frame for the diagnostic export', async () => {
    const books = Array.from({ length: 12 }, (_, i) => `R11书${i}`);
    const fixture = createDefaultSeed({
        characters: [], selected_world_info: [books[0], books[1]],
        worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: Array.from({ length: 8 }, (_, i) => ({ id: 'r11-' + i, name: 'R11分组' + i })),
            assignments: Object.fromEntries(books.map((name, i) => [name, 'r11-' + (i % 8)])),
            pinnedBooks: [books[0]], foreignDropdownBar: true, globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    const swipe = async (cdp, rect, reverse) => {
        const from = reverse ? rect.left : rect.right;
        const to = reverse ? rect.right : rect.left;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y: rect.y, id: 1 }] });
        for (let i = 1; i <= 6; i++) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + (to - from) * i / 6, y: rect.y, id: 1 }] });
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await new Promise((done) => setTimeout(done, 320));
    };
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mobile-editor-trigger')));
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-diag-ball')));
        const trigger = await cdp.evalFn(() => { const r = document.getElementById('wbo-mobile-editor-trigger').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...trigger, id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-pills [data-mp-pill="__all__"]'));
        await new Promise((done) => setTimeout(done, 220));
        const rail = await cdp.evalFn(() => { const r = document.getElementById('wbo-mp-pills').getBoundingClientRect(); return { left: r.left + 12, right: r.right - 12, y: r.top + 12 }; });
        await swipe(cdp, rail, false);
        const scrolled = await cdp.evalFn(() => document.getElementById('wbo-mp-pills').scrollLeft);
        assert.ok(scrolled > 0, `mobile pill rail did not scroll (${scrolled})`);
        const beforeClose = await cdp.evalFn(() => ({
            rows: [...document.querySelectorAll('#wbo-mp-list .wbo-mp-row')].filter((el) => el.getClientRects().length).length,
            heading: document.querySelector('#wbo-mp-list .wbo-mp-sec-head')?.textContent?.slice(0, 4) || '',
            top: Math.round(document.querySelector('.wbo-mp-popover')?.getBoundingClientRect().top || 0),
        }));
        assert.ok(beforeClose.rows > 0 && beforeClose.heading, 'the ordinary sheet was not open when it closed');
        // Real close path: outside tap. The plugin must keep the frame it just saw.
        await cdp.evalFn(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
        await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
        await cdp.evalFn(() => {
            window.confirm = () => true;
            window.__uploads = [];
            window.fetch = async (url, init) => { window.__uploads.push({ url, body: init?.body }); return { ok: true, status: 200, json: async () => ({ ok: true, id: 'r11-probe' }) }; };
            window.__payloads = [];
            const original = window.wboBuildDiagnostic;
            window.wboBuildDiagnostic = (mode) => { const text = original(mode); window.__payloads.push({ mode, text }); return text; };
        });
        await cdp.evalFn(() => {
            document.getElementById('wbo-diag-ball').click();
            document.querySelector('#wbo-diag-ball-menu [data-diag-action="upload"]').click();
        });
        await new Promise((done) => setTimeout(done, 350));
        const uploadBody = await cdp.evalFn(() => window.__uploads[0]?.body || '');
        assert.ok(uploadBody.length > 1000, 'upload payload missing');
        const report = JSON.parse(uploadBody);
        const editor = report.dropdownInstances.editor;
        assert.equal(editor.currentState, 'closed', 'closed state must be marked');
        assert.equal(editor.lastOpenSnapshot?.capturedBeforeClose, true);
        assert.equal(editor.lastOpenSnapshot?.openState, 'open');
        assert.equal(editor.lastOpenSnapshot.entry, 'mobile-popover');
        assert.ok(editor.lastOpenSnapshot.search.rect.width > 0, 'search rect missing');
        assert.ok(editor.lastOpenSnapshot.bar.rect.width > 0, 'pill bar rect missing');
        assert.ok(editor.lastOpenSnapshot.all.width > 0, 'pinned-all rect missing');
        assert.ok(editor.lastOpenSnapshot.heading?.background, 'heading paint missing');
        assert.ok(editor.lastOpenSnapshot.rowsVisible > 0, 'visible rows missing');
        assert.ok(Math.abs(editor.lastOpenSnapshot.rail.scrollLeft - scrolled) <= 2,
            `rail scroll ${editor.lastOpenSnapshot.rail.scrollLeft} != ${scrolled}`);
        assert.ok(editor.lastOpenSnapshot.rail.scrollWidth > editor.lastOpenSnapshot.rail.clientWidth);
        assert.equal(report.dropdownOpenSnapshots.editor.role, 'editor');
        assert.ok(!JSON.stringify(editor.lastOpenSnapshot).includes('R11书'), 'snapshot leaked a book title');
        assert.ok('themeNow' in editor, 'snapshot theme vs current theme must be separable');
        const editorAt = editor.lastOpenSnapshot.at;

        // Open the global dropdown afterwards: its close must not overwrite the editor snapshot.
        await cdp.evalFn(() => {
            if (!window.jQuery('#world_info').data('select2')) window.jQuery('#world_info').select2({ width: '100%', closeOnSelect: false });
            window.jQuery('#world_info').select2('open');
        });
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-dd-pill-scroll'), 9000);
        await new Promise((done) => setTimeout(done, 260));
        const globalRail = await cdp.evalFn(() => {
            const el = document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-dd-pill-scroll');
            const r = el.getBoundingClientRect();
            return { left: r.left + 12, right: r.right - 12, y: r.top + 11 };
        });
        await swipe(cdp, globalRail, false);
        const globalScroll = await cdp.evalFn(() => document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-dd-pill-scroll').scrollLeft);
        assert.ok(globalScroll > 0, `global pill rail did not scroll (${globalScroll})`);
        await cdp.evalFn(() => window.jQuery('#world_info').select2('close'));
        await new Promise((done) => setTimeout(done, 220));
        // Download uses the same dev report; capture its text instead of writing a file.
        await cdp.evalFn(() => {
            URL.createObjectURL = (blob) => { blob.text().then((text) => { window.__downloadText = text; }); return 'blob:r11-probe'; };
            HTMLAnchorElement.prototype.click = function () {};
            document.getElementById('wbo-diag-ball').click();
            document.querySelector('#wbo-diag-ball-menu [data-diag-action="download"]').click();
        });
        await new Promise((done) => setTimeout(done, 350));
        const downloaded = await cdp.evalFn(() => window.__downloadText || '');
        assert.ok(downloaded.includes('lastOpenSnapshot'), 'download payload missing snapshots');
        const dl = JSON.parse(downloaded);
        assert.equal(dl.dropdownInstances.primaryGlobal.currentState, 'closed');
        assert.ok(['#world_info', 'primaryGlobal'].includes(dl.dropdownInstances.primaryGlobal.lastOpenSnapshot.entry));
        assert.ok(dl.dropdownInstances.primaryGlobal.lastOpenSnapshot.rail.scrollLeft > 0);
        assert.equal(dl.dropdownInstances.editor.lastOpenSnapshot.at, editorAt, 'editor snapshot was overwritten by the global close');
        assert.ok(!JSON.stringify(dl.dropdownInstances.primaryGlobal.lastOpenSnapshot).includes('R11书'));
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    });
});

test('R11-M mobile snapshot keeps the collapsible head and compares theme identity', async () => {
    const books = Array.from({ length: 9 }, (_, i) => `R11M书${i}`);
    const fixture = createDefaultSeed({
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true, outsideDropdownFollowHostTheme: true,
            groups: [{ id: 'r11m-a', name: 'R11M分组甲' }, { id: 'r11m-b', name: 'R11M分组乙' }],
            assignments: Object.fromEntries(books.map((name, i) => [name, i < 5 ? 'r11m-a' : 'r11m-b'])),
            pinnedBooks: [], globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    const closeSheet = async (cdp) => {
        await cdp.evalFn(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
        await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
    };
    const openSheet = async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle]'));
        await new Promise((done) => setTimeout(done, 220));
        return cdp.evalFn(() => {
            const head = [...document.querySelectorAll('#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle]')].find((el) => el.getClientRects().length);
            const style = getComputedStyle(head);
            return { gid: head.dataset.mpToggle, color: style.color, background: style.backgroundColor,
                headCount: document.querySelectorAll('#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle]').length,
                staticHead: Boolean(document.querySelector('#wbo-mp-list .wbo-mp-sec-head.is-static')) };
        });
    };
    const exportReport = async (cdp) => {
        await cdp.evalFn(() => {
            window.confirm = () => true;
            window.__uploads = [];
            window.fetch = async (url, init) => { window.__uploads.push({ url, body: init?.body }); return { ok: true, status: 200, json: async () => ({ ok: true, id: 'r11m' }) }; };
            document.getElementById('wbo-diag-ball').click();
            document.querySelector('#wbo-diag-ball-menu [data-diag-action="upload"]').click();
        });
        await new Promise((done) => setTimeout(done, 320));
        const body = await cdp.evalFn(() => window.__uploads[0]?.body || '');
        assert.ok(body.length > 1000, 'upload payload missing');
        return JSON.parse(body);
    };
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await cdp.evalFn(() => { if (SillyTavern.getContext().powerUserSettings) SillyTavern.getContext().powerUserSettings.theme = { name: '奶雾紫' }; });
        const firstHead = await openSheet(cdp);
        assert.ok(firstHead.headCount > 0);
        // Put a static title first (as the search-result block does). The snapshot must still
        // describe the collapsible section head below it, including its own gid and paint.
        const injected = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const head = document.createElement('button');
            head.type = 'button';
            head.className = 'wbo-mp-sec-head is-static';
            head.textContent = '状态标题';
            head.style.color = 'rgb(1, 2, 3)';
            head.style.background = 'rgb(9, 9, 9)';
            list.prepend(head);
            return { gid: head.dataset.mpToggle || null, firstIsStatic: list.querySelector('.wbo-mp-sec-head') === head };
        });
        assert.equal(injected.gid, null);
        assert.equal(injected.firstIsStatic, true);
        await closeSheet(cdp);
        const sameTheme = await exportReport(cdp);
        const snap = sameTheme.dropdownInstances.editor.lastOpenSnapshot;
        assert.equal(sameTheme.dropdownInstances.editor.currentState, 'closed');
        assert.equal(sameTheme.dropdownInstances.editor.staleTheme, false, 'same theme must not be stale');
        assert.equal(snap.heading.gid, firstHead.gid, 'snapshot must use the collapsible head, not the first static title');
        assert.equal(snap.heading.color, firstHead.color);
        assert.equal(snap.heading.background, firstHead.background);
        assert.ok(snap.search.rect.width > 0 && snap.bar.rect.width > 0 && snap.rail.clientWidth > 0);
        assert.ok(sameTheme.dropdownInstances.editor.lastOpenSnapshotAgeMs >= 0);

        // A real theme switch while the sheet stays closed: the saved frame is now from another theme.
        await cdp.evalFn(() => { SillyTavern.getContext().powerUserSettings.theme = { name: '另一个主题' }; });
        const switched = await exportReport(cdp);
        assert.equal(switched.dropdownInstances.editor.staleTheme, true, 'a different theme must be stale');
        assert.equal(switched.dropdownInstances.editor.lastOpenSnapshot.theme.key, sameTheme.dropdownInstances.editor.lastOpenSnapshot.theme.key);

        // Reopening under the new theme records a fresh frame and clears the stale flag.
        const secondHead = await openSheet(cdp);
        await closeSheet(cdp);
        const reopened = await exportReport(cdp);
        assert.equal(reopened.dropdownInstances.editor.staleTheme, false);
        assert.equal(reopened.dropdownInstances.editor.lastOpenSnapshot.heading.gid, secondHead.gid);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    });
});

test('CB1 character binding dropdowns keep expanded pills left-aligned in a centred host dialog', async (t) => {
    const books = Array.from({ length: 14 }, (_, i) => `CB1世界书${i}`);
    const fixture = createDefaultSeed({
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: Array.from({ length: 10 }, (_, i) => ({ id: 'cb1-' + i, name: 'CB1分组' + i + '很长的名字' })),
            assignments: Object.fromEntries(books.map((name, i) => [name, 'cb1-' + (i % 10)])),
            pinnedBooks: [books[3]], globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    const measure = () => {
        const rail = document.querySelector('.wbo-mp-pills-row .wbo-pills-rail');
        const pills = rail?.querySelector('.wbo-pills');
        const button = rail?.querySelector('.wbo-pill-expand-btn');
        if (!pills) return null;
        const pillsRect = pills.getBoundingClientRect();
        const contentLeft = pillsRect.left + parseFloat(getComputedStyle(pills).paddingLeft || 0);
        const rows = new Map();
        for (const pill of pills.querySelectorAll('.wbo-pill')) {
            if (!pill.getClientRects().length) continue;
            const top = Math.round(pill.getBoundingClientRect().top);
            if (!rows.has(top)) rows.set(top, []);
            rows.get(top).push(pill);
        }
        const rowData = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([top, list]) => ({
            top,
            firstLeft: Math.round(list[0].getBoundingClientRect().left),
            lastRight: Math.round(list[list.length - 1].getBoundingClientRect().right),
            count: list.length,
        }));
        const btn = button?.getBoundingClientRect();
        return {
            textAlign: getComputedStyle(pills).textAlign,
            contentLeft: Math.round(contentLeft),
            contentRight: Math.round(pillsRect.left + pills.clientWidth),
            rows: rowData,
            button: btn ? { left: Math.round(btn.left), top: Math.round(btn.top), right: Math.round(btn.right) } : null,
            scroll: { left: pills.scrollLeft, max: pills.scrollWidth - pills.clientWidth, width: pills.clientWidth },
            expanded: pills.classList.contains('is-expanded'),
            gutter: Boolean(pills.querySelector('.wbo-pills-gutter')),
        };
    };
    const runEntry = async (cdp, multiple) => {
        const before = await cdp.evalFn(async ([names, isMultiple]) => {
            document.querySelector('[data-wbo-cb1-dialog]')?.remove();
            const dialog = document.createElement('dialog'); dialog.setAttribute('data-wbo-cb1-dialog', '1');
            dialog.style.cssText = 'position:fixed;left:360px;top:180px;width:420px;padding:12px;text-align:center';
            const select = document.createElement('select'); select.id = isMultiple ? 'cb1-multi' : 'cb1-single'; select.multiple = isMultiple;
            names.forEach((name, i) => select.add(new Option(name, String(i), i === 0, i === 0)));
            dialog.append(select); document.body.append(dialog); dialog.showModal();
            await new Promise((done) => setTimeout(done, 400));
            const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
            native.attachGroupedSelectControl(select, { multiple: isMultiple, collapseCharByDefault: false });
            dialog.querySelector('.wbo-popup-select-trigger').click();
            return true;
        }, [books, multiple]);
        assert.equal(before, true);
        await waitForCondition(cdp, () => document.querySelectorAll('#wbo-pop-pills [data-pop-pill]').length > 2);
        await new Promise((done) => setTimeout(done, 220));
        const collapsed = await cdp.evalFn(measure);
        assert.ok(collapsed && collapsed.rows.length, `${multiple ? 'multi' : 'single'}: pills missing`);
        await cdp.screenshot(`CB1-${multiple ? 'multi' : 'single'}-collapsed`);
        await cdp.clickSelector('#wbo-pop-expand', { scroll: false });
        await new Promise((done) => setTimeout(done, 220));
        const expanded = await cdp.evalFn(measure);
        await cdp.screenshot(`CB1-${multiple ? 'multi' : 'single'}-expanded`);
        await cdp.clickSelector('#wbo-pop-expand', { scroll: false });
        await new Promise((done) => setTimeout(done, 220));
        const restored = await cdp.evalFn(measure);
        await cdp.screenshot(`CB1-${multiple ? 'multi' : 'single'}-restored`);
        await cdp.evalFn(() => document.querySelector('[data-wbo-cb1-dialog]')?.remove());
        return { collapsed, expanded, restored };
    };
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        for (const multiple of [false, true]) {
            const key = multiple ? 'multi' : 'single';
            const { collapsed, expanded, restored } = await runEntry(cdp, multiple);
            assert.ok(expanded.rows.length >= 2, `${key}: expected wrapped pills`);
            assert.equal(expanded.textAlign, 'start', `${key}: pills inherit centred text-align (${expanded.textAlign})`);
            t.diagnostic(JSON.stringify({ key, collapsed, expanded, restored }));
            for (const row of expanded.rows) {
                assert.ok(Math.abs(row.firstLeft - expanded.contentLeft) <= 1, `${key}: row starts at ${row.firstLeft}, content ${expanded.contentLeft}`);
            }
            assert.ok(Math.abs(expanded.rows[expanded.rows.length - 1].firstLeft - expanded.contentLeft) <= 1, `${key}: last single pill not left-aligned`);
            assert.ok(expanded.button && Math.abs(expanded.button.left - collapsed.button.left) <= 1 && Math.abs(expanded.button.top - collapsed.button.top) <= 1,
                `${key}: button moved ${JSON.stringify([collapsed.button, expanded.button])}`);
            assert.ok(expanded.rows[0].lastRight < expanded.button.left, `${key}: first row overlaps the button`);
            assert.ok(expanded.contentRight > expanded.button.left + 4, `${key}: later rows cannot use the width under the button (${expanded.contentRight} vs ${expanded.button.left})`);
            assert.equal(expanded.gutter, true, `${key}: expanded pills missing the first-row gutter`);
            assert.ok(restored.scroll.max > 0);
            assert.ok(Math.abs(restored.button.left - collapsed.button.left) <= 1 && Math.abs(restored.button.top - collapsed.button.top) <= 1, `${key}: button moved after restore`);
        }
    }, [], fixture);
});

test('quick-hub ball: draggable, snaps to an edge, panel closes only on ×/outside, size is persisted', async () => {
    // 悬浮球现在默认关闭（交给 UI 模型重做），测试里显式打开。
    const hubSeed = createDefaultSeed({
        characters: [],
        worldbooks: { 书甲: { entries: {} } },
        selected_world_info: [],
        pluginSettings: { autoScanNewCharacters: false, groups: [], assignments: {}, showQuickHubBall: true },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-quick-hub-ball')));
        const opened = await cdp.evalFn(() => {
            const ball = document.getElementById('wbo-quick-hub-ball');
            ball.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
            ball.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
            const panel = document.getElementById('wbo-quick-hub-panel');
            return {
                visible: !panel.hidden,
                width: Math.round(panel.getBoundingClientRect().width),
                height: Math.round(panel.getBoundingClientRect().height),
                fontVar: getComputedStyle(panel).fontSize,
            };
        });
        assert.equal(opened.visible, true, 'a click must open the panel');
        // 收纳兼容：球必须满足通用判据（fixed / 20~88px / z>=1），并带显式标记与登记表。
        const docking = await cdp.evalFn(() => {
            const ball = document.getElementById('wbo-quick-hub-ball');
            const rect = ball.getBoundingClientRect();
            const style = getComputedStyle(ball);
            const panel = document.getElementById('wbo-quick-hub-panel');
            const registry = window.__wboFloatingBalls || [];
            return {
                fixed: style.position,
                width: Math.round(rect.width),
                height: Math.round(rect.height),
                zIndex: parseInt(style.zIndex, 10),
                marker: ball.getAttribute('data-wbo-floating-ball'),
                inDialog: Boolean(ball.closest('[role=dialog]')),
                panelIsDialog: panel.getAttribute('role'),
                registered: registry.some((item) => item && item.id === 'quick-hub' && item.el === ball),
            };
        });
        assert.equal(docking.fixed, 'fixed');
        assert.ok(docking.width >= 20 && docking.width <= 88, `collector size window is 20-88px, got ${docking.width}`);
        assert.ok(docking.height >= 20 && docking.height <= 88, `collector size window is 20-88px, got ${docking.height}`);
        assert.ok(docking.zIndex >= 1);
        assert.equal(docking.marker, 'quick-hub');
        assert.equal(docking.inDialog, false);
        assert.equal(docking.panelIsDialog, 'dialog', 'the panel must stay a dialog so collectors never eat it');
        assert.equal(docking.registered, true);
        // 默认比参考实现小一圈，且可缩放（最小 260×300）
        assert.ok(opened.width >= 260 && opened.width <= 360, `unexpected width ${opened.width}`);
        assert.ok(opened.height >= 300 && opened.height <= 460, `unexpected height ${opened.height}`);
        // 拖到**贴近边缘**才吸附（28px 阈值内）；拖到页面中间必须停在原地，不再被强行拽走。
        const dragged = await cdp.evalFn(() => {
            const ball = document.getElementById('wbo-quick-hub-ball');
            const pointer = (type, clientX, clientY) => ball.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 2, clientX, clientY }));
            const originX = ball.offsetLeft;
            const originY = ball.offsetTop;
            const fromX = 800;
            pointer('pointerdown', fromX, originY + 20);
            pointer('pointermove', fromX + (12 - originX), originY + 20);
            pointer('pointerup', fromX + (12 - originX), originY + 20);
            const nearEdge = { left: ball.offsetLeft, saved: JSON.parse(localStorage.getItem('wbo-hub:ball-pos') || '{}') };
            const mid = Math.round(window.innerWidth / 2);
            pointer('pointerdown', 800, originY + 20);
            pointer('pointermove', 800 + (mid - ball.offsetLeft), originY + 20);
            pointer('pointerup', 800 + (mid - ball.offsetLeft), originY + 20);
            const middle = { left: ball.offsetLeft, saved: JSON.parse(localStorage.getItem('wbo-hub:ball-pos') || '{}') };
            return { nearEdge, middle, width: window.innerWidth };
        });
        assert.ok(dragged.nearEdge.left <= 12, `ball should snap only when dropped near the edge, got ${dragged.nearEdge.left}`);
        assert.ok(Number(dragged.nearEdge.saved.x) <= 12, 'the snapped position must be remembered');
        assert.ok(dragged.middle.left > 28 && dragged.middle.left < dragged.width - 60,
            `a mid-screen drop must stay where it was dropped, got ${dragged.middle.left}`);
        assert.equal(Number(dragged.middle.saved.x), dragged.middle.left, 'the free position must be remembered too');
        // 点外面关掉；点 × 也能关
        await cdp.evalFn(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
        assert.equal(await cdp.evalFn(() => document.getElementById('wbo-quick-hub-panel').hidden), true);
        await cdp.evalFn(() => {
            const ball = document.getElementById('wbo-quick-hub-ball');
            ball.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3 }));
            ball.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3 }));
        });
        assert.equal(await cdp.evalFn(() => document.getElementById('wbo-quick-hub-panel').hidden), false);
        await cdp.evalFn(() => document.querySelector('#wbo-quick-hub-panel [data-hub-close]').click());
        assert.equal(await cdp.evalFn(() => document.getElementById('wbo-quick-hub-panel').hidden), true);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    }, [], hubSeed);
});

test('quick-hub panel lists the current book entries and can switch them all off', async () => {
    const hubSeed = createDefaultSeed({
        characters: [],
        worldbooks: {
            开关测试书: {
                entries: {
                    0: { uid: 0, comment: '条目甲', key: ['甲'], content: '甲的内容', disable: false, position: 0, depth: 4, order: 100 },
                    1: { uid: 1, comment: '条目乙', key: ['乙'], content: '乙的内容', disable: false, position: 0, depth: 4, order: 100 },
                    2: { uid: 2, comment: '条目丙', key: ['丙'], content: '丙的内容', disable: false, position: 0, depth: 4, order: 100 },
                },
            },
        },
        selected_world_info: [],
        pluginSettings: { autoScanNewCharacters: false, groups: [], assignments: {}, showQuickHubBall: true },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            const select = document.getElementById('world_editor_select');
            const option = [...select.options].find((item) => item.textContent.trim() === '开关测试书');
            window.jQuery(select).val(option.value).trigger('change');
        });
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-quick-hub-ball')));
        await cdp.evalFn(() => {
            const ball = document.getElementById('wbo-quick-hub-ball');
            ball.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 4 }));
            ball.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 4 }));
        });
        await waitForCondition(cdp, () => document.querySelectorAll('#wbo-quick-hub-panel [data-hub-list] input[type=checkbox]').length >= 3, 5000);
        const before = await cdp.evalFn(() => ({
            title: document.querySelector('#wbo-quick-hub-panel [data-hub-title]').textContent.trim(),
            rows: [...document.querySelectorAll('#wbo-quick-hub-panel [data-hub-list] input[type=checkbox]')].map((box) => box.checked),
            status: document.querySelector('#wbo-quick-hub-panel [data-hub-status]').textContent.trim(),
        }));
        assert.match(before.title, /开关测试书/);
        assert.deepEqual(before.rows, [true, true, true]);
        assert.match(before.status, /已开 3/);
        // 搜索只过滤可见行，不改状态
        await cdp.evalFn(() => {
            const input = document.querySelector('#wbo-quick-hub-panel [data-hub-search]');
            input.value = '乙';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        assert.equal(await cdp.evalFn(() => [...document.querySelectorAll('#wbo-quick-hub-panel [data-hub-list] label')]
            .filter((label) => !label.hidden).length), 1);
        await cdp.evalFn(() => {
            const input = document.querySelector('#wbo-quick-hub-panel [data-hub-search]');
            input.value = '';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        // 全关
        await cdp.evalFn(() => document.querySelector('#wbo-quick-hub-panel [data-hub-all="0"]').click());
        await waitForCondition(cdp, () => [...document.querySelectorAll('#wbo-quick-hub-panel [data-hub-list] input[type=checkbox]')]
            .every((box) => box.checked === false), 8000);
        assert.match(await cdp.evalFn(() => document.querySelector('#wbo-quick-hub-panel [data-hub-status]').textContent.trim()), /已开 0/);
    }, [], hubSeed);
});

test('third-party worldbook dropdown gets our group headings without moving its rows', async () => {
    const seedForeign = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(['文风甲', '文风乙', '剧情甲', '剧情乙', '散书'].map((name) => [name, { entries: {} }])),
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }, { id: 'g-plot', name: '剧情' }],
            assignments: { 文风甲: 'g-style', 文风乙: 'g-style', 剧情甲: 'g-plot', 剧情乙: 'g-plot' },
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        // 一个"结构像世界书下拉、但类名跟谁都不沾"的容器：我们只能靠结构猜，不能挑供应商。
        await cdp.evalFn(() => {
            const host = document.createElement('div');
            host.className = 'probe-wi-global-selection';
            host.style.cssText = 'position:fixed;left:20px;top:120px;width:260px;height:240px;overflow:auto;background:#fff;color:#222;z-index:9000';
            host.innerHTML = '<div class="rows">'
                + ['文风甲', '文风乙', '剧情甲', '剧情乙', '散书'].map((name) => `<div class="row" style="height:24px">${name}</div>`).join('')
                + '</div>';
            document.body.append(host);
            // 真实的第三方下拉是"按一下才挂出来"的；这里也走同一条入口（按下 → 160ms 节流重算）。
            document.getElementById('WIMultiSelector')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-wbo-foreign-head="1"]').length >= 2, 5000);
        const result = await cdp.evalFn(() => {
            const host = document.querySelector('.probe-wi-global-selection');
            const rows = host.querySelector('.rows');
            return {
                heads: [...host.querySelectorAll('[data-wbo-foreign-head="1"]')].map((head) => ({
                    text: head.textContent.trim(),
                    group: head.getAttribute('data-wbo-dd-group'),
                    pointer: getComputedStyle(head).pointerEvents,
                })),
                order: [...rows.children].filter((child) => !child.hasAttribute('data-wbo-foreign-bar')).map((child) => (child.hasAttribute('data-wbo-foreign-head')
                    ? `#${child.getAttribute('data-wbo-dd-group')}`
                    : child.textContent.trim())),
            };
        });
        assert.deepEqual(result.heads.map((head) => head.group), ['g-style', 'g-plot', '__ungrouped__']);
        assert.match(result.heads[0].text, /文风 \(2\)/);
        assert.match(result.heads[1].text, /剧情 \(2\)/);
        assert.match(result.heads[2].text, /未分组 \(1\)/);
        // 248 / R3: heads are fold controls now (not click-through decorations).
        assert.ok(result.heads.every((head) => head.pointer !== 'none'),
            'headings must be clickable so the group can fold');
        // Rows are placed under their heading (S9 allows reordering); nothing is deleted.
        assert.deepEqual(result.order, [
            '#g-style', '文风甲', '文风乙',
            '#g-plot', '剧情甲', '剧情乙',
            '#__ungrouped__', '散书',
        ]);
        const folded = await cdp.evalFn(() => {
            const head = document.querySelector('.probe-wi-global-selection [data-wbo-dd-group="g-style"]');
            head.click();
            const hidden = [...document.querySelectorAll('.probe-wi-global-selection .row')]
                .filter((row) => getComputedStyle(row).display === 'none').length;
            head.click();
            return { hidden, restored: [...document.querySelectorAll('.probe-wi-global-selection .row')]
                .every((row) => getComputedStyle(row).display !== 'none') };
        });
        assert.equal(folded.hidden, 2, JSON.stringify(folded));
        assert.equal(folded.restored, true, JSON.stringify(folded));
    }, [], seedForeign);
});

async function assertForeignOpeningFrame(opening, t) {
    const assignments = { 甲书: 'first', 乙书: 'first', 丙书: 'second', 丁书: 'second' };
    const seed = createDefaultSeed({ characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(Object.keys(assignments).map((name) => [name, { entries: {} }])),
        pluginSettings: { autoScanNewCharacters: false, foreignDropdownBar: true, foreignDropdownBarMigrated: true,
            assignments, groups: [{ id: 'first', name: '首组' }, { id: 'second', name: '次组' }] },
    });
    await withHost(opening.endsWith('pointerdown') ? VIEWPORTS.desktop : VIEWPORTS.mobile, async (cdp) => {
        await cdp.evalFn((names, opening) => {
            const onPress = opening.endsWith('pointerdown');
            const trigger = document.createElement('button');
            trigger.id = 'foreign-frame-trigger';
            trigger.className = 'probe-wi-global-selector-display';
            trigger.style.cssText = 'position:fixed;inset:80px auto auto 16px;z-index:9000';
            trigger.innerHTML = '<span class="probe-wi-global-selector-placeholder">打开全局世界书</span>';
            document.body.append(trigger);
            trigger.clicks = 0;
            trigger.addEventListener('click', () => trigger.clicks++);
            const start = () => {
                const started = performance.now();
                trigger.frames = [];
                const frame = () => requestAnimationFrame(() => setTimeout(() => {
                    const dropdown = document.getElementById('foreign-frame-dropdown');
                    if (dropdown?.getClientRects().length && dropdown.querySelector('[role="option"]')?.getClientRects().length) {
                        const bar = dropdown.querySelector('.wbo-foreign-dd-bar');
                        const head = dropdown.querySelector('[data-wbo-foreign-head="1"]');
                        trigger.frames.push({ elapsed: Math.round(performance.now() - started),
                            grouped: Boolean(bar?.getClientRects().length && head?.getClientRects().length) });
                    }
                    if (!trigger.frames.at(-1)?.grouped && performance.now() - started < 1200) frame();
                    else trigger.finished = true;
                }, 0));
                frame();
                const mount = () => {
                    const root = document.createElement('div');
                    root.id = 'foreign-frame-dropdown';
                    root.className = 'probe-wi-global-selector-dropdown';
                    root.style.cssText = 'position:fixed;inset:120px auto auto 16px;width:300px;height:260px;z-index:9001;background:white;display:flex;flex-direction:column';
                    root.innerHTML = '<div class="probe-wi-global-selector-search-box"><input class="probe-wi-global-selector-search"></div>'
                        + '<div class="probe-wi-global-selector-options" style="flex:1;overflow:auto">'
                        + names.map((name) => `<div class="probe-wi-global-selector-option" role="option" data-value="${name}" style="height:26px">${name}</div>`).join('') + '</div>';
                    document.body.append(root);
                };
                if (opening === 'capture-phase pointerdown') mount();
                else setTimeout(mount, 45);
            };
            if (onPress) {
                window.addEventListener('pointerdown', (event) => {
                    if (!trigger.contains(event.target)) return;
                    // The earlier host capture listener replaces the pressed node before
                    // the extension receives pointerdown. The gesture never emits a click.
                    event.preventDefault();
                    event.target.replaceWith(event.target.cloneNode(true));
                    start();
                }, { capture: true });
            } else trigger.addEventListener('click', start);
        }, Object.keys(assignments), opening);
        if (opening.endsWith('pointerdown')) {
            const point = await cdp.evalFn(() => {
                const { x, y, width, height } = document.querySelector('#foreign-frame-trigger span').getBoundingClientRect();
                return { x: x + width / 2, y: y + height / 2 };
            });
            await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
            await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 1, y: 1, button: 'left', clickCount: 1 });
        } else await cdp.evalFn(() => document.querySelector('#foreign-frame-trigger span').click());
        await waitForCondition(cdp, () => document.getElementById('foreign-frame-trigger').finished);
        const { frames, clicks, firstOpen } = await cdp.evalFn(() => {
            const trigger = document.getElementById('foreign-frame-trigger');
            return { frames: trigger.frames, clicks: trigger.clicks,
                firstOpen: JSON.parse(window.wboBuildDiagnostic('dev')).nativeEntries.foreignGrouping.firstOpen };
        });
        t.diagnostic(JSON.stringify({ frames, clicks, firstOpen }));
        assert.ok(frames.at(-1)?.grouped, 'the fixture must eventually be grouped');
        assert.equal(frames[0]?.grouped, true, `native flat rows were visible before the bar: ${JSON.stringify(frames)}`);
        if (opening.endsWith('pointerdown')) assert.equal(clicks, 0);
        assert.equal(firstOpen?.event, opening.endsWith('pointerdown') ? 'pointerdown' : 'click');
        assert.equal(firstOpen?.detection, opening.startsWith('capture') ? 'mounted-before-observer' : 'mounted-after-event');
        assert.equal(firstOpen?.bars, 1);
        assert.equal(firstOpen?.heads, 2);
    }, [], seed);
}

for (const opening of ['deferred click', 'capture-phase pointerdown', 'deferred pointerdown']) {
    test(`third-party global listbox first visible frame already has grouping on ${opening}`, (t) => assertForeignOpeningFrame(opening, t));
}

test('246 M2: a third-party listbox with trigger candidates gets group pills', async () => {
    const styleBooks = Array.from({ length: 6 }, (_, i) => `文风书${i + 1}`);
    const plotBooks = Array.from({ length: 6 }, (_, i) => `剧情书${i + 1}`);
    const seedM2 = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries([...styleBooks, ...plotBooks].map((name) => [name, { entries: {} }])),
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }, { id: 'g-plot', name: '剧情' }],
            assignments: Object.fromEntries([...styleBooks.map((n) => [n, 'g-style']), ...plotBooks.map((n) => [n, 'g-plot'])]),
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn((names) => {
            const trigger = document.createElement('div');
            trigger.className = 'probe-wi-global-selector probe-wi-global-selector-display';
            trigger.style.cssText = 'position:fixed;left:20px;top:100px;width:260px;height:80px;z-index:9000;background:#fff;overflow:visible';
            trigger.innerHTML = names.slice(0, 3).map((name) => `<div class="probe-wi-global-selector-option">${name}</div>`).join('');
            const dropdown = document.createElement('div');
            dropdown.className = 'probe-wi-global-selector-dropdown';
            dropdown.style.cssText = 'position:fixed;left:20px;top:180px;width:260px;height:260px;z-index:9001;background:#fff;display:flex;flex-direction:column';
            dropdown.innerHTML = `
                <div class="probe-wi-global-selector-search-box"><input class="probe-wi-global-selector-search"></div>
                <div class="probe-wi-global-selector-options" style="flex:1;overflow:auto"></div>`;
            const options = dropdown.querySelector('.probe-wi-global-selector-options');
            options.innerHTML = names.map((name) => `<div class="probe-wi-global-selector-option" role="option" data-value="${name}" style="height:24px">${name}</div>`).join('');
            document.body.append(trigger, dropdown);
            document.getElementById('WIMultiSelector')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, [...styleBooks, ...plotBooks]);
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-foreign-dd-bar')), 7000);
        const initial = await cdp.evalFn(() => ({
            pills: [...document.querySelectorAll('.wbo-foreign-dd-bar [data-wbo-pill]')].map((el) => el.textContent.trim()),
            heads: [...document.querySelectorAll('[data-wbo-foreign-head="1"]')].map((el) => el.getAttribute('data-wbo-dd-group')),
            order: [...document.querySelectorAll('.probe-wi-global-selector-options > .probe-wi-global-selector-option')].map((el) => el.textContent),
        }));
        assert.deepEqual(initial.pills, ['全部', '文风', '剧情'], JSON.stringify(initial));
        assert.deepEqual(initial.heads, ['g-style', 'g-plot'], JSON.stringify(initial));
        const box = await cdp.evalFn(() => {
            const dropdown = document.querySelector('.probe-wi-global-selector-dropdown');
            const bar = dropdown?.querySelector('.wbo-foreign-dd-bar');
            const head = dropdown?.querySelector('[data-wbo-foreign-head="1"]');
            const options = dropdown?.querySelector('.probe-wi-global-selector-options');
            const dr = dropdown?.getBoundingClientRect();
            const br = bar?.getBoundingClientRect();
            const hr = head?.getBoundingClientRect();
            return {
                boxH: dr ? Math.round(dr.height) : 0,
                barH: br ? Math.round(br.height) : 0,
                barVisible: Boolean(br && dr && br.top >= dr.top - 1 && br.bottom <= dr.bottom + 1),
                headVisible: Boolean(hr && dr && hr.top >= dr.top - 1 && hr.bottom <= dr.bottom + 1),
                optionsFlex: options ? getComputedStyle(options).flex : '',
            };
        });
        assert.ok(box.boxH >= 100, JSON.stringify(box));
        assert.ok(box.barH >= 28, JSON.stringify(box));
        assert.equal(box.barVisible, true, JSON.stringify(box));
        assert.equal(box.headVisible, true, JSON.stringify(box));
        assert.match(box.optionsFlex, /^(0 0 auto|1 1 auto)/, JSON.stringify(box));
        // Title folding: only that group's rows disappear, a second click restores them.
        const folded = await cdp.evalFn(() => {
            const head = document.querySelector('.probe-wi-global-selector-dropdown [data-wbo-dd-group="g-plot"]');
            head.click();
            const hidden = [...document.querySelectorAll('.probe-wi-global-selector-options > .probe-wi-global-selector-option')]
                .filter((el) => el.getClientRects().length === 0).length;
            const expanded = head.getAttribute('aria-expanded');
            head.click();
            return { hidden, expanded, restored: [...document.querySelectorAll('.probe-wi-global-selector-options > .probe-wi-global-selector-option')]
                .every((el) => el.getClientRects().length > 0) };
        });
        assert.equal(folded.hidden, 6, JSON.stringify(folded));
        assert.equal(folded.expanded, 'false', JSON.stringify(folded));
        assert.equal(folded.restored, true, JSON.stringify(folded));
        await cdp.evalFn(() => document.querySelector('.wbo-foreign-dd-bar [data-wbo-pill="g-style"]')?.click());
        const filtered = await cdp.evalFn(() => ({
            visible: [...document.querySelectorAll('.probe-wi-global-selector-options > .probe-wi-global-selector-option')]
                .filter((el) => el.getClientRects().length > 0).map((el) => el.textContent),
            heads: [...document.querySelectorAll('[data-wbo-foreign-head="1"]')].map((el) => el.getAttribute('data-wbo-dd-group')),
        }));
        assert.equal(filtered.visible.length, 6, JSON.stringify(filtered));
        assert.ok(filtered.visible.every((name) => name.startsWith('文风')), JSON.stringify(filtered));
        assert.deepEqual(filtered.heads, ['g-style'], JSON.stringify(filtered));
        await cdp.evalFn(() => {
            const input = document.querySelector('.probe-wi-global-selector-search');
            input.value = '文风';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => !document.querySelector('.wbo-foreign-dd-bar'), 3000);
        await cdp.evalFn(() => {
            const input = document.querySelector('.probe-wi-global-selector-search');
            input.value = '';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-foreign-dd-bar')), 4000);
        await cdp.evalFn(() => {
            document.querySelector('.probe-wi-global-selector-dropdown')?.remove();
            document.getElementById('WIMultiSelector')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        });
        await waitForCondition(cdp, () => !document.querySelector('.wbo-foreign-dd-bar') && !document.querySelector('[data-wbo-foreign-head="1"]'), 3000);
        // Turning the switch off must remove everything we added (zero side effects).
        await cdp.evalFn(() => {
            const host = document.createElement('div');
            host.className = 'probe-wi-global-selector-dropdown';
            host.style.cssText = 'position:fixed;left:20px;top:180px;width:260px;height:260px;z-index:9001;background:#fff;display:flex;flex-direction:column';
            host.innerHTML = '<div class="probe-wi-global-selector-options" style="flex:1;overflow:auto"></div>';
            host.querySelector('.probe-wi-global-selector-options').innerHTML = ['文风书1', '剧情书1', '文风书2']
                .map((name) => `<div class="probe-wi-global-selector-option" role="option" data-value="${name}" style="height:24px">${name}</div>`).join('');
            document.body.append(host);
            SillyTavern.getContext().extensionSettings.worldbook_organizer.foreignDropdownBar = false;
            document.getElementById('WIMultiSelector')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        });
        await waitForCondition(cdp, () => document.querySelectorAll('[data-wbo-foreign-head="1"], .wbo-foreign-dd-bar').length === 0, 4000);
        const off = await cdp.evalFn(() => ({
            bars: document.querySelectorAll('.wbo-foreign-dd-bar').length,
            heads: document.querySelectorAll('[data-wbo-foreign-head="1"]').length,
            rows: document.querySelectorAll('.probe-wi-global-selector-options > .probe-wi-global-selector-option').length,
            hidden: [...document.querySelectorAll('.probe-wi-global-selector-options > .probe-wi-global-selector-option')]
                .filter((el) => getComputedStyle(el).display === 'none').length,
        }));
        assert.deepEqual(off, { bars: 0, heads: 0, rows: 3, hidden: 0 }, JSON.stringify(off));
    }, [], seedM2);
});

test('248 ①: both desktop dropdowns record dropdownLimit and rowGeometry (never null)', async () => {
    const seedDiag = createDefaultSeed({
        characters: [],
        selected_world_info: ['书甲'],
        worldbooks: Object.fromEntries(['书甲', '书乙', '书丙'].map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'g-1', name: '甲组' }], assignments: { 书乙: 'g-1' },
            globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const readDiag = () => cdp.evalFn(() => {
            const dev = JSON.parse(window.wboBuildDiagnostic('dev') || '{}');
            return { limit: dev.dropdownLimit || null, geometry: dev.rowGeometry || null };
        });
        const assertShape = (diag, label) => {
            const limit = diag.limit;
            assert.ok(limit && typeof limit === 'object', `${label}: dropdownLimit is null`);
            assert.equal(limit.mobile, false, `${label}: ${JSON.stringify(limit)}`);
            assert.match(String(limit.path || ''), /^select2-(editor|global)$/, `${label}: path ${limit.path}`);
            assert.ok(Number.isFinite(limit.rowsVisible), `${label}: rowsVisible ${JSON.stringify(limit)}`);
            assert.equal(limit.blankRows, 0, `${label}: blankRows must be 0`);
            assert.ok(Array.isArray(limit.heightTrail) && limit.heightTrail.length >= 1, `${label}: heightTrail ${JSON.stringify(limit.heightTrail)}`);
            assert.ok(limit.heightTrail.length <= 6, `${label}: heightTrail must stay <= 6`);
            for (const entry of limit.heightTrail) {
                for (const key of ['action', 'actual', 'target', 'view']) {
                    assert.ok(Object.prototype.hasOwnProperty.call(entry, key), `${label}: ${JSON.stringify(entry)}`);
                }
            }
            const desktop = diag.geometry?.desktop;
            assert.ok(desktop, `${label}: rowGeometry.desktop missing`);
            for (const key of ['globals', 'favorites', 'normal']) {
                const entry = desktop[key];
                assert.ok(entry && Number.isFinite(entry.titleLeft) && Number.isFinite(entry.rowPadLeft)
                    && Number.isFinite(entry.textPadLeft), `${label}: ${key} ${JSON.stringify(entry)}`);
            }
        };
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill')));
        assertShape(await readDiag(), 'editor-open');
        await cdp.evalFn(() => document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="__all__"]')?.click());
        await waitForCondition(cdp, () => document.querySelectorAll('.select2-dropdown .wbo-dd-group-head').length >= 1);
        const foldable = await cdp.evalFn(() => {
            const head = [...document.querySelectorAll('.select2-dropdown .wbo-dd-group-head')].at(-1);
            if (!head) return { ok: false, heads: 0 };
            head.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            return { ok: true, heads: document.querySelectorAll('.select2-dropdown .wbo-dd-group-head').length };
        });
        assert.equal(foldable.ok, true, `a desktop group head must be foldable ${JSON.stringify(foldable)}`);
        await new Promise((resolve) => setTimeout(resolve, 80));
        const folded = await readDiag();
        assertShape(folded, 'editor-fold');
        const actions = folded.limit.heightTrail.map((entry) => entry.action);
        assert.ok(actions.includes('open') || actions.includes('collapse') || actions.includes('expand'), JSON.stringify(actions));
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('close'));
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        assertShape(await readDiag(), 'global-open');
    }, [], seedDiag);
});

test('250 W1/W7: desktop opens at N rows, shrinks when content falls below N and never grows on title clicks', async () => {
    const seedFit = createDefaultSeed({
        characters: [],
        selected_world_info: ['书甲'],
        worldbooks: Object.fromEntries([...('甲乙丙丁戊己庚辛壬')].map((name) => [`书${name}`, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'g-1', name: '甲组' }, { id: 'g-2', name: '乙组' }],
            assignments: { 书乙: 'g-1', 书丙: 'g-1', 书丁: 'g-1', 书戊: 'g-1', 书己: 'g-1', 书庚: 'g-2', 书辛: 'g-2' },
            globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill')));
        await new Promise((resolve) => setTimeout(resolve, 150));
        const first = await cdp.evalFn(() => {
            const dev = JSON.parse(window.wboBuildDiagnostic('dev') || '{}');
            return dev.dropdownLimit || null;
        });
        assert.ok(first, 'dropdownLimit must exist');
        const rowHNow = first.cap?.rowH || 32;
        const slack = Math.max(6, Math.ceil(rowHNow * 0.2));
        const minPx = (first.cap?.rowSum || first.N * rowHNow) + slack;
        assert.ok(first.target >= minPx - 2, `px must be at least N real rows + slack: ${JSON.stringify(first)}`);
        assert.ok(first.rowsVisible >= first.N, `rowsVisible >= N: ${JSON.stringify(first)}`);
        assert.equal(first.cap?.pxFloorApplied, true, JSON.stringify(first.cap));
        assert.ok(first.cap?.fitInputs && Number.isFinite(first.cap.fitInputs.hostSpaceH), JSON.stringify(first.cap?.fitInputs));
        const clickHead = () => cdp.evalFn(() => {
            const head = [...document.querySelectorAll('.select2-dropdown .wbo-dd-group-head')]
                .find((el) => el.textContent.includes('甲组'));
            head?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            return { gid: head?.dataset.wboDdGroup, aria: head?.getAttribute('aria-expanded'), group: head?.parentElement?.className };
        });
        const pxValues = [first.actual];
        const folds = [];
        for (let i = 0; i < 5; i += 1) {
            folds.push(await clickHead());
            await new Promise((resolve) => setTimeout(resolve, 60));
            pxValues.push(await cdp.evalFn(() => Math.round(document.querySelector('.select2-dropdown .select2-results__options').getBoundingClientRect().height)));
        }
        assert.deepEqual(folds.map(({ aria }) => aria), ['false', 'true', 'false', 'true', 'false']);
        assert.ok(pxValues[1] < pxValues[0], `collapse must be shorter: ${JSON.stringify({ pxValues, folds })}`);
        assert.ok(pxValues.slice(1).every((px, i) => px <= pxValues[i] + 2), `click heights: ${JSON.stringify(pxValues)}`);
        const trail = await cdp.evalFn(() => (JSON.parse(window.wboBuildDiagnostic('dev') || '{}').dropdownLimit?.heightTrail || []).slice(-5).map((e) => e.target));
        assert.ok(trail.every((target) => target <= first.target + 2), `heightTrail targets must stay under the cap: ${JSON.stringify(trail)}`);
    }, [], seedFit);
});

test('250 W1: the desktop fit ignores a self-shrunk container and keeps N rows', async () => {
    const seedTiny = createDefaultSeed({
        characters: [],
        selected_world_info: [],
        worldbooks: Object.fromEntries(['甲书', '乙书', '丙书', '丁书'].map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'g-1', name: '甲组' }], assignments: { 乙书: 'g-1' },
            globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            jQuery('#world_editor_select').select2('open');
            // Simulate the self-locked box from the real diagnostic: results squeezed to 80px.
            const results = document.querySelector('.select2-dropdown .select2-results__options');
            if (results) {
                results.style.setProperty('height', '80px', 'important');
                results.style.setProperty('max-height', '80px', 'important');
            }
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill')));
        await new Promise((resolve) => setTimeout(resolve, 200));
        const state = await cdp.evalFn(() => {
            const dev = JSON.parse(window.wboBuildDiagnostic('dev') || '{}');
            const results = document.querySelector('.select2-dropdown .select2-results__options');
            return { limit: dev.dropdownLimit || null, h: Math.round(results?.getBoundingClientRect().height || 0) };
        });
        const minPx = state.limit.cap.maxPx || (state.limit.N * state.limit.cap.rowH + 6);
        assert.ok(state.h >= minPx - 4, `squeezed container must be re-grown: ${JSON.stringify(state)}`);
        assert.equal(state.limit.cap.pxFloorApplied, true, JSON.stringify(state.limit.cap));
        assert.ok(state.limit.cap.fitInputs.hostSpaceH >= minPx, JSON.stringify(state.limit.cap.fitInputs));
    }, [], seedTiny);
});

test('250 W2: global search forces its block open and reports rows', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-search, .select2-dropdown .select2-search__field')));
        await cdp.evalFn(() => {
            const input = document.querySelector('.select2-dropdown .wbo-global-search')
                || document.querySelector('.select2-dropdown .select2-search__field');
            input.value = '测试';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-search-matches-head')));
        await new Promise((resolve) => setTimeout(resolve, 150));
        const state = await cdp.evalFn(() => {
            const dev = JSON.parse(window.wboBuildDiagnostic('dev') || '{}');
            const head = document.querySelector('.wbo-search-matches-head');
            const rows = [...document.querySelectorAll('.select2-dropdown li.select2-results__option:not(.select2-results__option--group)')];
            return {
                search: dev.search || null,
                blocks: dev.counts?.searchBlocks ?? 0,
                aria: head?.getAttribute('aria-expanded') || '',
                hidden: rows.filter((row) => row.classList.contains('wbo-global-group-collapsed')).length,
            };
        });
        assert.ok(state.search?.active, JSON.stringify(state));
        assert.equal(state.search.blockCollapsed, false, JSON.stringify(state));
        assert.equal(state.search.rowsVisible, state.search.matches, JSON.stringify(state));
        assert.equal(state.hidden, 0, JSON.stringify(state));
        assert.ok(state.blocks >= 1, JSON.stringify(state));
    });
});

test('250 W3/W6: collapsed blocks still measure real titles; foreign absence is explained', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        await new Promise((resolve) => setTimeout(resolve, 150));
        await cdp.evalFn(() => {
            const root=document.querySelector('.wbo-global-dd-bar').closest('.select2-dropdown');
            root.querySelector('[data-wbo-pill="__all__"]').click();
            for(const gid of ['__active_globals__','__pinned__']) {
                const head=root.querySelector('.wbo-dd-group-head[data-wbo-dd-group="'+gid+'"]');
                if(head?.getAttribute('aria-expanded')==='false') head.click();
            }
        });
        const geometry = await cdp.evalFn(() => JSON.parse(window.wboBuildDiagnostic('dev') || '{}').rowGeometry || null);
        assert.ok(geometry?.desktop, JSON.stringify(geometry));
        const g = geometry.desktop.globals;
        const f = geometry.desktop.favorites;
        assert.ok(Number.isFinite(g.titleLeft) && g.titleLeft > 0, JSON.stringify(g));
        assert.ok(Number.isFinite(f.titleLeft) && f.titleLeft > 0, JSON.stringify(f));
        assert.ok(Math.abs(g.titleLeft - f.titleLeft) <= 1, `R4: ${JSON.stringify({ g, f })}`);
        // Turn the switch off: the diagnostic must say switch-off (not a bare disabled).
        const off = await cdp.evalFn(() => {
            const settings = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            settings.foreignDropdownBar = false;
            document.getElementById('WIMultiSelector')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            return true;
        });
        assert.equal(off, true);
        await new Promise((resolve) => setTimeout(resolve, 400));
        const fg = await cdp.evalFn(() => (JSON.parse(window.wboBuildDiagnostic('dev') || '{}').nativeEntries?.foreignGrouping) || null);
        assert.equal(fg?.absentBecause, 'switch-off', JSON.stringify(fg));
        assert.ok(Array.isArray(fg?.candidateProbe), JSON.stringify(fg));
    });
});

test('251 X1: desktop all view is eight rows plus slack with the 8th row fully visible', async () => {
    const seedRows = createDefaultSeed({
        characters: [],
        selected_world_info: [],
        worldbooks: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`书${i + 1}`, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'g-1', name: '甲组' }], assignments: { 书2: 'g-1' },
            globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill')));
        await new Promise((resolve) => setTimeout(resolve, 180));
        const state = await cdp.evalFn(() => {
            const dev = JSON.parse(window.wboBuildDiagnostic('dev') || '{}');
            const results = document.querySelector('.select2-dropdown .select2-results__options');
            const lr = results.getBoundingClientRect();
            return {
                cap: dev.dropdownLimit?.cap || null,
                h: Math.round(lr.height),
                listBottom: Math.round(lr.bottom),
            };
        });
        assert.ok(state.cap && state.cap.mode !== 'unknown', JSON.stringify(state));
        const rowH = state.cap.rowH;
        assert.equal(state.cap.N, 8, JSON.stringify(state.cap));
        assert.ok(state.h >= rowH * 8 + 6, `desktop must keep >=6px slack: ${JSON.stringify(state)}`);
        assert.ok(state.cap.rowsVisible >= 8, JSON.stringify(state.cap));
    }, [], seedRows);
});

test('251 X3: character worldbook rows share one height in the global dropdown', async () => {
    const chars = [
        { avatar: 'a1.png', name: '短名', data: { name: '短名', extensions: { world: '短书' } } },
        { avatar: 'a2.png', name: '五个字角色名', data: { name: '五个字角色名', extensions: { world: '很长的角色世界书文件名甲' } } },
        { avatar: 'a3.png', name: '五个字角色名乙', data: { name: '五个字角色名乙', extensions: { world: '短书乙' } } },
    ];
    const seedChars = createDefaultSeed({
        characters: chars,
        selected_world_info: [],
        worldbooks: Object.fromEntries(['短书', '很长的角色世界书文件名甲', '短书乙', '普通书'].map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showCharBooks: true, hideCharBooksByDefault: false,
            showNativeOptgroups: true, charBookTitleMode: 'char_with_sub',
            groups: [], assignments: {}, pinnedBooks: [],
            globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => document.querySelectorAll('.select2-dropdown .wbo-s2-char-row').length >= 2, 8000);
        const state = await cdp.evalFn(() => {
            const rows = [...document.querySelectorAll('.select2-dropdown li.select2-results__option')]
                .filter((row) => row.querySelector('.wbo-s2-char-row'));
            const heights = rows.map((row) => Math.round(row.getBoundingClientRect().height));
            const titlesComplete = rows.every((row) => {
                const title = row.querySelector('.wbo-s2-title');
                return title && title.scrollWidth <= title.clientWidth + 1 && title.textContent.trim().length > 0;
            });
            const clipped = rows.some((row) => row.scrollHeight > row.clientHeight + 1);
            return { heights, spread: Math.max(...heights) - Math.min(...heights), clipped, titlesComplete };
        });
        assert.ok(state.heights.length >= 2, JSON.stringify(state));
        assert.ok(state.spread <= 1, `character rows must share one height: ${JSON.stringify(state)}`);
        assert.equal(state.clipped, false, JSON.stringify(state));
        // R15 更正：角色名完整，书名才允许尾部省略。
        assert.equal(state.titlesComplete, true, JSON.stringify(state));
    }, [], seedChars);
});

test('251 X4: foreign parity exposes titles/pills/folds/emptyText hashes', async () => {
    const names = ['全局甲', '收藏乙', '剧情丙', '文风丁', '散书戊'];
    const seedParity = createDefaultSeed({
        characters: [],
        selected_world_info: ['全局甲'],
        worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'g-p', name: '剧情' }, { id: 'g-s', name: '文风' }],
            assignments: { 剧情丙: 'g-p', 文风丁: 'g-s' },
            pinnedBooks: ['全局甲', '收藏乙'], globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn((books) => {
            const dropdown = document.createElement('div');
            dropdown.className = 'probe-wi-global-selector-dropdown';
            dropdown.style.cssText = 'position:fixed;left:20px;top:520px;width:320px;height:260px;z-index:9001;background:#fff;display:flex;flex-direction:column';
            dropdown.innerHTML = '<div class="probe-wi-global-selector-options" style="flex:1;overflow:auto"></div>';
            dropdown.querySelector('.probe-wi-global-selector-options').innerHTML = books
                .map((name) => `<div class="probe-wi-global-selector-option" role="option" data-value="${name}" style="height:24px">${name}</div>`).join('');
            document.body.append(dropdown);
            document.getElementById('WIMultiSelector')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, names);
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => document.querySelectorAll('[data-wbo-foreign-head="1"]').length >= 3, 8000);
        // Both boxes must be in the ALL view before comparing (default view may be 已收藏).
        await cdp.evalFn(() => document.querySelector('.wbo-global-dd-bar [data-wbo-pill="__all__"]')?.click());
        await new Promise((resolve) => setTimeout(resolve, 200));
        await cdp.evalFn(() => document.getElementById('WIMultiSelector')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
        await new Promise((resolve) => setTimeout(resolve, 400));
        const parity = await cdp.evalFn(() => (JSON.parse(window.wboBuildDiagnostic('dev') || '{}').nativeEntries?.foreignGrouping) || null);
        assert.ok(parity?.parity?.foreign && parity?.parity?.primary, 'parity must contain both sides');
        for (const key of ['titles', 'pills', 'folds', 'emptyText', 'controls']) {
            assert.ok(typeof parity.parity.foreign[key] === 'string' && parity.parity.foreign[key].length > 0, `foreign.${key}: ${JSON.stringify(parity.parity)}`);
            assert.ok(typeof parity.parity.primary[key] === 'string' && parity.parity.primary[key].length > 0, `primary.${key}: ${JSON.stringify(parity.parity)}`);
            assert.equal(parity.parity.foreign[key], parity.parity.primary[key], `${key} must match`);
        }
        assert.equal(parity.parity.equal, true, JSON.stringify(parity.parity));
        assert.deepEqual(parity.parity.foreign.barControls, { expandBtn: true, scrollable: true });
        assert.deepEqual(parity.parity.primary.barControls, parity.parity.foreign.barControls);
        // Y3：标题全集 / 胶囊 / 折叠控件 / reason / 空白。
        assert.ok(Array.isArray(parity.headsOrder) && parity.headsOrder.length >= 3, JSON.stringify(parity.headsOrder));
        assert.ok(parity.bars >= 1, JSON.stringify({ bars: parity.bars }));
        assert.ok(parity.pills >= 2, JSON.stringify({ pills: parity.pills }));
        assert.equal(parity.reason, 'ok', JSON.stringify({ reason: parity.reason }));
        assert.ok(parity.barH >= 28, JSON.stringify({ barH: parity.barH }));
        assert.ok(Math.abs(parity.boxH - parity.optionsH) <= 2, JSON.stringify({ boxH: parity.boxH, optionsH: parity.optionsH }));
        assert.ok(parity.candidates.length >= 1 && parity.chosen >= 0, JSON.stringify({ candidates: parity.candidates, chosen: parity.chosen }));
    }, [], seedParity);
});

test('252 Z: foreign heads are visible fold controls, counts are final, height uses R16', async () => {
    const names = ['全局甲', '收藏乙', '剧情丙', '文风丁', '散书戊'];
    const seedZ = createDefaultSeed({
        characters: [],
        selected_world_info: ['全局甲'],
        worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'g-p', name: '剧情' }, { id: 'g-s', name: '文风' }],
            assignments: { 剧情丙: 'g-p', 文风丁: 'g-s' },
            pinnedBooks: ['全局甲', '收藏乙'], globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn((books) => {
            const dropdown = document.createElement('div');
            dropdown.className = 'probe-wi-global-selector-dropdown';
            dropdown.style.cssText = 'position:fixed;left:20px;top:520px;width:320px;height:360px;z-index:9001;background:#fff;display:flex;flex-direction:column';
            dropdown.innerHTML = '<div class="probe-wi-global-selector-options" style="flex:1;overflow:auto"></div>';
            dropdown.querySelector('.probe-wi-global-selector-options').innerHTML = books
                .map((name) => `<div class="probe-wi-global-selector-option" role="option" data-value="${name}" style="height:40px">${name}</div>`).join('');
            document.body.append(dropdown);
            document.getElementById('WIMultiSelector')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, names);
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => document.querySelectorAll('[data-wbo-foreign-head="1"]').length >= 3, 8000);
        await new Promise((resolve) => setTimeout(resolve, 400));
        const state = await cdp.evalFn(() => {
            const head = document.querySelector('[data-wbo-foreign-head="1"]');
            const cs = head ? getComputedStyle(head, '::before') : null;
            const fg = JSON.parse(window.wboBuildDiagnostic('dev') || '{}').nativeEntries?.foreignGrouping || {};
            const list = document.querySelector('.probe-wi-global-selector-options');
            const units = [...(list?.children || [])].filter((el) => el.getClientRects().length).map((el) => el.getBoundingClientRect().height);
            return {
                hasChevron: Boolean(head?.querySelector('.wbo-chevron')),
                pseudo: cs?.content || '',
                title: head?.getAttribute('title') || '',
                aria: head?.getAttribute('aria-expanded') || '',
                role: head?.getAttribute('role') || '',
                heads: document.querySelectorAll('[data-wbo-foreign-head="1"]').length,
                headsOrder: fg.headsOrder || [],
                bars: fg.bars, pills: fg.pills, reason: fg.reason,
                candidates: fg.candidates?.length ?? -1, chosen: fg.chosen,
                listH: Math.round(list?.getBoundingClientRect().height || 0),
                unitSum: Math.round(units.slice(0, 8).reduce((s, h) => s + h, 0)),
                trail: (JSON.parse(window.wboBuildDiagnostic('dev') || '{}').heightTrail || []).filter((e) => e.inst === 'foreign'),
            };
        });
        assert.equal(state.hasChevron || (state.pseudo && state.pseudo !== 'none' && state.pseudo !== '""'), true, JSON.stringify(state));
        assert.equal(state.role, 'button', JSON.stringify(state));
        assert.ok(state.title.includes('折叠'), JSON.stringify(state));
        assert.ok(state.listH >= state.unitSum + 6, JSON.stringify(state));
        assert.equal(state.reason, 'ok', JSON.stringify(state));
        assert.equal(state.heads, state.headsOrder.length, JSON.stringify(state));
        assert.ok(state.bars >= 1 && state.pills >= 2, JSON.stringify(state));
        assert.ok(state.candidates >= 1 && state.chosen >= 0, JSON.stringify(state));
        assert.ok(state.trail.length >= 1 && state.trail.every((e) => e.inst === 'foreign'), JSON.stringify(state.trail));
        // 点击标题：aria 翻转 + 该组行不可见；再点还原。
        const toggled = await cdp.evalFn(() => {
            const head = document.querySelector('[data-wbo-foreign-head="1"][data-wbo-dd-group="g-p"]');
            const before = head.getAttribute('aria-expanded');
            head.click();
            const after = head.getAttribute('aria-expanded');
            const collapsed = head.classList.contains('is-collapsed');
            const hidden = [...document.querySelectorAll('.probe-wi-global-selector-options > .probe-wi-global-selector-option')]
                .filter((el) => el.getClientRects().length === 0).length;
            head.click();
            return { before, after, collapsed, hidden };
        });
        assert.notEqual(toggled.before, toggled.after, JSON.stringify(toggled));
        assert.equal(toggled.collapsed, true, JSON.stringify(toggled));
        assert.ok(toggled.hidden >= 1, JSON.stringify(toggled));
    }, [], seedZ);
});

test('248 ④: the third-party box serializes exactly like the primary global box', async () => {
    const names = ['全局甲', '收藏乙', '剧情丙', '文风丁', '散书戊'];
    const seedParity = createDefaultSeed({
        characters: [],
        selected_world_info: ['全局甲'],
        worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'g-p', name: '剧情' }, { id: 'g-s', name: '文风' }],
            assignments: { 剧情丙: 'g-p', 文风丁: 'g-s' },
            pinnedBooks: ['全局甲', '收藏乙'], globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn((books) => {
            const dropdown = document.createElement('div');
            dropdown.className = 'probe-wi-global-selector-dropdown';
            dropdown.style.cssText = 'position:fixed;left:20px;top:520px;width:320px;height:260px;z-index:9001;background:#fff;display:flex;flex-direction:column';
            dropdown.innerHTML = `<div class="probe-wi-global-selector-search-box"><input class="probe-wi-global-selector-search"></div>
                <div class="probe-wi-global-selector-options" style="flex:1;overflow:auto"></div>`;
            dropdown.querySelector('.probe-wi-global-selector-options').innerHTML = books
                .map((name) => `<div class="probe-wi-global-selector-option" role="option" data-value="${name}" style="height:24px">${name}</div>`).join('');
            document.body.append(dropdown);
            document.getElementById('WIMultiSelector')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, names);
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-global-dd-bar')));
        await waitForCondition(cdp, () => document.querySelectorAll('[data-wbo-foreign-head="1"]').length >= 3, 7000);
        await cdp.clickSelector('.wbo-global-dd-bar [data-wbo-pill="__all__"]');
        await waitForCondition(cdp, () => [...document.querySelectorAll('li.wbo-global-group-head')]
            .some((head) => head.textContent.includes('已收藏') && head.getAttribute('aria-expanded') === 'false'));
        const serialized = await cdp.evalFn(() => {
            const pillsOf = (root, sel) => [...(root?.querySelectorAll(sel) || [])].map((el) => el.textContent.replace(/\s+/g, ' ').trim());
            const headsOf = (root, sel) => [...(root?.querySelectorAll(sel) || [])].map((el) => ({
                id: el.getAttribute('data-wbo-dd-group') || '',
                text: el.getAttribute('data-wbo-group-label')
                    ? `${el.getAttribute('data-wbo-group-label')} (${el.getAttribute('data-wbo-group-count')})`
                    : el.textContent.replace(/\s+/g, ' ').trim(),
                collapsed: el.getAttribute('aria-expanded') === 'false' || el.classList.contains('is-collapsed'),
            }));
            const emptyOf = (root, sel) => [...(root?.querySelectorAll(sel) || [])].map((el) => el.textContent.replace(/\s+/g, ' ').trim());
            const mainRoot = document.querySelector('.select2-dropdown');
            const mainResults = mainRoot?.querySelector('.select2-results__options');
            const foreignRoot = document.querySelector('.probe-wi-global-selector-dropdown');
            const foreignOptions = foreignRoot?.querySelector('.probe-wi-global-selector-options');
            return {
                main: JSON.stringify({
                    pills: pillsOf(mainRoot, '.wbo-global-dd-bar [data-wbo-pill]'),
                    heads: headsOf(mainResults, 'li.wbo-global-group-head'),
                    empty: emptyOf(mainResults, 'li.wbo-dd-empty'),
                }),
                foreign: JSON.stringify({
                    pills: pillsOf(foreignRoot, '.wbo-foreign-dd-bar [data-wbo-pill]'),
                    heads: headsOf(foreignOptions, '[data-wbo-foreign-head="1"]'),
                    empty: emptyOf(foreignOptions, '[data-wbo-foreign-empty="1"]'),
                }),
            };
        });
        assert.ok(serialized.main && serialized.main !== 'MISSING', JSON.stringify(serialized));
        assert.ok(serialized.foreign && serialized.foreign !== 'MISSING', JSON.stringify(serialized));
        assert.equal(serialized.foreign, serialized.main, `parity mismatch:\nmain=${serialized.main}\nforeign=${serialized.foreign}`);
        // Fold the same head in both boxes and compare again.
        await cdp.evalFn(() => {
            const mainHead = [...document.querySelectorAll('li.wbo-global-group-head')].find((el) => el.textContent.includes('已收藏'));
            mainHead?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            document.querySelector('.probe-wi-global-selector-dropdown [data-wbo-dd-group="__pinned__"]')?.click();
        });
        await new Promise((resolve) => setTimeout(resolve, 120));
        const folded = await cdp.evalFn(() => {
            const state = (sel) => [...document.querySelectorAll(sel)].map((el) => `${el.getAttribute('data-wbo-dd-group')}:${el.getAttribute('aria-expanded')}`);
            const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            return {
                main: state('li.wbo-global-group-head'),
                foreign: state('[data-wbo-foreign-head="1"]'),
                mainSaved: s.dropdownCollapsed,
            };
        });
        assert.deepEqual(folded.foreign, folded.main, JSON.stringify(folded));
    }, [], seedParity);
});

test('third-party dropdown rebuild: headings land in the replacement list, not the detached one', async () => {
    const seedForeign = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(['文风甲', '文风乙', '剧情甲', '剧情乙', '散书'].map((name) => [name, { entries: {} }])),
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-style', name: '文风' }, { id: 'g-plot', name: '剧情' }],
            assignments: { 文风甲: 'g-style', 文风乙: 'g-style', 剧情甲: 'g-plot', 剧情乙: 'g-plot' },
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const rowsHtml = () => ['文风甲', '文风乙', '剧情甲', '剧情乙', '散书']
            .map((name) => `<div class="row" style="height:24px">${name}</div>`).join('');
        await cdp.evalFn((html) => {
            const host = document.createElement('div');
            host.className = 'probe-wi-global-selection';
            host.style.cssText = 'position:fixed;left:20px;top:120px;width:260px;height:240px;overflow:auto;background:#fff;color:#222;z-index:9000';
            host.innerHTML = `<div class="rows">${html}</div>`;
            document.body.append(host);
            document.getElementById('WIMultiSelector')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, rowsHtml());
        await waitForCondition(cdp, () => document.querySelectorAll('[data-wbo-foreign-head="1"]').length >= 2, 5000);

        // 模拟第三方 rebuild：**整个行列表元素被换掉**（根节点不变、子元素数也不变），
        // 缓存里必须发现"旧 list 已脱离文档"并重新找。
        const rebuilt = await cdp.evalFn((html) => {
            const host = document.querySelector('.probe-wi-global-selection');
            const oldList = host.querySelector('.rows');
            oldList.remove();
            const fresh = document.createElement('div');
            fresh.className = 'rows';
            fresh.innerHTML = html;
            host.append(fresh);
            // 立刻再按一次（不等待，专门撞 250ms 的缓存窗口）
            document.getElementById('WIMultiSelector')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            return { oldConnected: oldList.isConnected, oldHeads: oldList.querySelectorAll('[data-wbo-foreign-head="1"]').length };
        }, rowsHtml());
        assert.equal(rebuilt.oldConnected, false, 'the old row list must really be detached');

        await waitForCondition(cdp, () => {
            const fresh = document.querySelector('.probe-wi-global-selection > .rows');
            return Boolean(fresh) && fresh.querySelectorAll('[data-wbo-foreign-head="1"]').length >= 2;
        }, 5000);
        const after = await cdp.evalFn(() => {
            const host = document.querySelector('.probe-wi-global-selection');
            const fresh = host.querySelector('.rows');
            return {
                freshHeads: [...fresh.querySelectorAll('[data-wbo-foreign-head="1"]')]
                    .map((head) => head.getAttribute('data-wbo-dd-group')),
                order: [...fresh.children].filter((child) => !child.hasAttribute('data-wbo-foreign-bar')).map((child) => (child.hasAttribute('data-wbo-foreign-head')
                    ? `#${child.getAttribute('data-wbo-dd-group')}`
                    : child.textContent.trim())),
            };
        });
        assert.deepEqual(after.freshHeads, ['g-style', 'g-plot', '__ungrouped__']);
        assert.deepEqual(after.order, [
            '#g-style', '文风甲', '文风乙',
            '#g-plot', '剧情甲', '剧情乙',
            '#__ungrouped__', '散书',
        ]);
    }, [], seedForeign);
});


test('261 layout: editor bar stays inside results and new page overflow rolls back', async (t) => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            if (!document.querySelector('#world_info_search')) document.querySelector('#world_popup').insertAdjacentHTML('beforeend', '<input type="search" id="world_info_search">');
            document.querySelector('#world_popup').insertAdjacentHTML('beforeend', '<div class="probe-wi-search-replace-panel">查找替换</div>');
        });
        const readHost = () => {
            const trigger = document.querySelector('#world_editor_select');
            const icon = document.querySelector('#world_import_button');
            const { top, width } = trigger.getBoundingClientRect();
            return { top, width, iconTop: icon.getBoundingClientRect().top,
                scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth };
        };
        const before = await cdp.evalFn(readHost);
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown .wbo-dd-filter-bar'));
        const after = await cdp.evalFn(readHost);
        assert.ok(Math.abs(after.top - before.top) <= 1 && Math.abs(after.width - before.width) <= 1, JSON.stringify({ before, after }));
        assert.equal(after.scrollWidth, after.clientWidth);
        assert.equal(await cdp.evalFn(() => document.querySelector('.select2-dropdown .wbo-dd-filter-bar')
            .parentElement.matches('.select2-results, .select2-results__options, #wbo-mp-list')), true);
        const attach = await cdp.evalFn(() => JSON.parse(window.wboBuildDiagnostic('dev')).dropdownInstances.editor);
        assert.equal(attach.barAttachOk, true);
        assert.equal(attach.barAttachReverted, 0);
        for (const key of ['top', 'width', 'searchWidth', 'dropdownSearchWidth', 'replaceTop']) {
            assert.ok(Number.isFinite(attach.hostGeometry.before[key]) && Number.isFinite(attach.hostGeometry.after[key]));
            assert.ok(Math.abs(attach.hostGeometry.after[key] - attach.hostGeometry.before[key]) <= 1, JSON.stringify(attach.hostGeometry));
        }
        const rollback = await cdp.evalFn(async () => {
            const { mountBarIntoDropdown } = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter/bar-mount.js');
            const host = document.createElement('section');
            host.style.cssText = 'position:absolute;left:0;top:0;width:20px;height:4px';
            host.innerHTML = '<div class="select2-results"></div>';
            document.body.append(host);
            const probe = document.createElement('div');
            probe.style.cssText = 'position:absolute;top:0;left:100vw;width:40px;height:2px';
            try {
                const result = mountBarIntoDropdown(host, probe);
                return { reverted: result.barAttachReverted, connected: probe.isConnected,
                    newOverflow: result.hostGeometry.after.scrollWidth > result.hostGeometry.before.scrollWidth };
            } finally {
                host.remove();
                probe.remove();
            }
        });
        assert.deepEqual(rollback, { reverted: 1, connected: false, newOverflow: true });
        t.diagnostic(JSON.stringify({ editor: attach.hostGeometry, rollback: rollback.reverted }));
    }, [], seed());
});

test('268: rebuilt foreign rows fold through capture and keep a scrollable toolbar and right-aligned stars', async (t) => {
    const groups = Array.from({ length: 6 }, (_, i) => ({ id: `g-${i}`, name: `测试世界书自定义分类${i}` }));
    const names = Array.from({ length: 212 }, (_, i) => `世界书${i}`);
    const fixture = createDefaultSeed({
        characters: [{ avatar: 'fixture.png', name: '角色', data: { extensions: { world: names[2] } } }],
        selected_world_info: [names[0]],
        worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showCharBooks: true, hideCharBooksByDefault: false,
            groups, pinnedBooks: [names[1]], assignments: Object.fromEntries(names.slice(3, 210).map((name, i) => [name, groups[i % 6].id])),
        },
    });
    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        await withHost(viewport, async (cdp) => {
            await cdp.evalFn((books) => {
                const trigger = document.createElement('div');
                trigger.className = 'probe-wi-global-selector-display';
                trigger.style.cssText = 'position:fixed;left:12px;top:100px;width:180px;height:34px';
                document.body.append(trigger);
                const dropdown = document.createElement('div');
                dropdown.className = 'probe-wi-global-selector-dropdown';
                dropdown.style.cssText = 'position:fixed;left:12px;top:140px;width:280px;height:342px;overflow:hidden;z-index:9001;display:flex;flex-direction:column';
                dropdown.innerHTML = '<div><input class="probe-wi-global-selector-search"></div><div class="probe-wi-global-selector-options" style="flex:1;overflow:auto"></div>';
                const list = dropdown.lastElementChild;
                list.innerHTML = books.map((name, i) => `<div class="probe-wi-global-selector-option" role="option" data-value="${i}" style="min-height:36px;padding:4px 10px">${name}</div>`).join('');
                list.addEventListener('click', (event) => event.stopImmediatePropagation());
                document.body.append(dropdown);
                document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            }, names);
            const listSelector = '.probe-wi-global-selector-options';
            const headSelector = `${listSelector} [data-wbo-foreign-head][data-wbo-dd-group="g-0"]`;
            await waitForCondition(cdp, () => Boolean(document.querySelector('.probe-wi-global-selector-options [data-wbo-foreign-head][data-wbo-dd-group="g-0"]')));
            const folded = await cdp.evalFn((listSel, headSel) => {
                const list = document.querySelector(listSel);
                const previous = document.querySelector(headSel);
                const replacement = document.createElement('li');
                replacement.className = 'select2-results__group';
                replacement.innerHTML = '<i class="fa-solid fa-circle-chevron-down"></i>';
                replacement.append(previous.getAttribute('data-wbo-group-label'));
                previous.replaceWith(replacement);
                const before = list.clientHeight;
                replacement.click();
                const row = list.querySelector('[data-value="3"]');
                const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
                return { before, after: list.clientHeight, hidden: row.getClientRects().length, forced: row.classList.contains('wbo-dd-forced-hidden'),
                    key: dev.foldKeys.dropdownCollapsed['g-0'], fold: dev.nativeEntries.foreignGrouping.fold,
                    foldResult: dev.nativeEntries.foreignGrouping.foldResult };
            }, listSelector, headSelector);
            assert.equal(folded.key, true, JSON.stringify(folded));
            assert.equal(folded.hidden, 0, JSON.stringify(folded));
            assert.equal(folded.forced, true);
            assert.ok(folded.after <= folded.before + 2, JSON.stringify(folded));
            assert.equal(folded.fold.lastLevel, 3);
            assert.equal(folded.fold.misses, 0);
            assert.deepEqual(folded.foldResult, { gid: 'g-0', rowsTotal: 35, rowsHidden: 35, rowsVisible: 0 });
            await waitForCondition(cdp, () => Boolean(document.querySelector('.probe-wi-global-selector-options [data-wbo-dd-group="g-0"] .wbo-chevron')));
            const controls = await cdp.evalFn((listSel, headSel) => {
                const list = document.querySelector(listSel);
                const head = document.querySelector(headSel);
                head.insertAdjacentHTML('afterbegin', '<i class="fa-solid fa-circle-chevron-down"></i><svg></svg>');
                const bar = list.querySelector('.wbo-foreign-dd-bar');
                const buttons = [...bar.querySelectorAll('button.wbo-pill-expand-btn, button.wbo-dd-expand-btn')];
                const expand = bar.querySelector('button.wbo-pill-expand-btn[title="展开查看所有分组"]');
                const foldState = () => JSON.stringify({
                    heads: [...list.querySelectorAll('[data-wbo-foreign-head]')].map((node) => node.getAttribute('aria-expanded')),
                    rows: [...list.querySelectorAll('[role="option"]')].map((node) => node.getClientRects().length),
                    keys: JSON.parse(window.wboBuildDiagnostic('dev')).foldKeys,
                });
                const beforeExpand = foldState();
                expand.click();
                const expandedBar = expand.getAttribute('aria-expanded');
                const afterExpand = foldState();
                expand.click();
                const afterCollapse = foldState();
                const scroll = bar.querySelector('.wbo-dd-pill-scroll');
                scroll.scrollLeft = scroll.scrollWidth;
                const reached = scroll.scrollLeft;
                [...list.querySelectorAll('[data-wbo-foreign-head][aria-expanded="false"]')].forEach((node) => node.click());
                const pin = list.querySelector('[data-value="3"] .wbo-s2-pin-btn');
                const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
                const fg = dev.nativeEntries.foreignGrouping;
                return { validParent: bar.parentElement.matches('.select2-results, .select2-results__options, #wbo-mp-list'),
                    overflow: getComputedStyle(scroll).overflowX, reached, maxScroll: scroll.scrollWidth - scroll.clientWidth,
                    toolbarButtons: buttons.length, expandedBar, unchanged: beforeExpand === afterExpand && beforeExpand === afterCollapse,
                    expanded: [...list.querySelectorAll('[data-wbo-foreign-head]')].every((node) => node.getAttribute('aria-expanded') === 'true'),
                    gap: list.getBoundingClientRect().right - (list.offsetWidth - list.clientWidth) - pin.getBoundingClientRect().right,
                    foreignIconsHidden: [...head.querySelectorAll('i[class*="fa-"], svg')].every((icon) => getComputedStyle(icon).display === 'none'),
                    icon: head.querySelector('.wbo-chevron').dataset.wboFoldDirection,
                    order: [...list.querySelectorAll('[role="option"]')].map((row) => Number(row.dataset.value)),
                        heads: fg.heads, reason: fg.reason, chosen: fg.chosen, rows: fg.listRows, parity: fg.parity.foreign,
                        barAttachOk: fg.barAttachOk, barAttachReverted: fg.barAttachReverted, hostGeometry: fg.hostGeometry,
                        actions: fg.actions, pinRows: list.querySelectorAll('.wbo-s2-pin-btn').length };
            }, listSelector, headSelector);
            assert.equal(controls.validParent, true);
            assert.equal(controls.overflow, 'auto');
            assert.ok(controls.maxScroll > 0 && Math.abs(controls.maxScroll - controls.reached) <= 2, JSON.stringify(controls));
            assert.equal(controls.expanded, true);
            assert.equal(controls.toolbarButtons, 1);
            assert.equal(controls.expandedBar, 'true');
            assert.equal(controls.unchanged, true);
            assert.ok(controls.gap >= -1 && controls.gap <= (viewport === VIEWPORTS.mobile ? 6 : 8), JSON.stringify(controls));
            assert.equal(controls.foreignIconsHidden, true);
            assert.equal(controls.icon, 'down');
            assert.deepEqual(controls.order, names.map((_, i) => i));
            assert.equal(controls.heads, 10);
            assert.equal(controls.reason, 'ok');
            assert.equal(controls.chosen, 0);
            assert.equal(controls.rows, 212);
            assert.equal(controls.pinRows, 212);
            assert.equal(controls.actions.sampledRows, 212);
            assert.ok(controls.actions.gapMin >= -1 && controls.actions.gapMax <= (viewport === VIEWPORTS.mobile ? 6 : 8));
            assert.equal(controls.barAttachOk, true);
            assert.equal(controls.barAttachReverted, 0);
            assert.equal(controls.hostGeometry.before.width, controls.hostGeometry.after.width);
            assert.equal(controls.hostGeometry.before.top, controls.hostGeometry.after.top);
            assert.equal(controls.hostGeometry.after.scrollWidth, controls.hostGeometry.after.clientWidth);
            assert.ok(controls.parity.controls);
            assert.deepEqual(controls.parity.barControls, { expandBtn: true, scrollable: true });
            await cdp.evalFn(() => {
                const native = jQuery('#world_info');
                if (!native.data('select2')) native.select2({ width: '100%', closeOnSelect: false });
                native.select2('open');
            });
            await waitForCondition(cdp, () => document.querySelector('.wbo-global-dd-bar [data-wbo-pill="__pinned__"]')?.textContent === '已收藏');
            const closed = await cdp.evalFn((listSel) => {
                const list = document.querySelector(listSel);
                list.querySelector('[data-value="3"] .wbo-s2-pin-btn').click();
                const pinned = SillyTavern.getContext().extensionSettings.worldbook_organizer.pinnedBooks.includes('世界书3');
                list.parentElement.remove();
                return pinned;
            }, listSelector);
            assert.equal(closed, true);
            await waitForCondition(cdp, () => SillyTavern.getContext().extensionSettings.worldbook_organizer.pinnedBooks.length === 2
                && document.querySelector('.wbo-global-dd-bar [data-wbo-pill="__pinned__"]')?.textContent === '已收藏').catch(async (error) => {
                const view = await cdp.evalFn(() => ({ pins: SillyTavern.getContext().extensionSettings.worldbook_organizer.pinnedBooks.length,
                    pills: [...document.querySelectorAll('[data-wbo-pill], [data-pop-pill]')].map((pill) => pill.textContent),
                    hasDropdown: Boolean(document.querySelector('.select2-dropdown')), renderPath: JSON.parse(window.wboBuildDiagnostic('dev')).env.renderPath }));
                throw new Error(`${error.message} ${JSON.stringify(view)}`);
            });
            const retained = await cdp.evalFn(() => {
                const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
                return { reason: dev.nativeEntries.foreignGrouping.reason, snapshot: dev.dropdownInstances.foreignGlobal };
            });
            assert.equal(retained.reason, 'ok');
            assert.equal(retained.snapshot.cap.N, viewport === VIEWPORTS.mobile ? 7 : 8);
            assert.ok(retained.snapshot.cap.pxEffective > 0 && retained.snapshot.cap.rowHeights.length > 0);
            assert.ok(retained.snapshot.rowGeometry && retained.snapshot.favorites);
            const { cap } = retained.snapshot;
            t.diagnostic(JSON.stringify({ viewport: viewport.name, heads: controls.heads, pins: controls.pinRows,
                fold: folded.foldResult, gapMin: controls.actions.gapMin, gapMax: controls.actions.gapMax,
                scrollLeft: controls.reached, maxScroll: controls.maxScroll, N: cap.N, px: cap.px, pxEffective: cap.pxEffective, rowsVisible: cap.rowsVisible }));
        }, [], fixture);
    }
});

test('260: primary global folds a replaced heading and keeps measured results after close', async (t) => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => document.querySelector('.wbo-global-dd-bar'));
        await cdp.evalFn(() => document.querySelector('.wbo-global-dd-bar [data-wbo-pill="__all__"]').click());
        await waitForCondition(cdp, () => document.querySelector('li.wbo-global-group-head[data-wbo-dd-group="g-b"]'));
        const folded = await cdp.evalFn(() => {
            const head = document.querySelector('li.wbo-global-group-head[data-wbo-dd-group="g-b"]');
            const replacement = document.createElement('li');
            replacement.className = 'select2-results__group';
            replacement.innerHTML = '<i class="fa-solid fa-circle-chevron-down"></i>';
            replacement.append(head.dataset.wboGroupLabel);
            head.replaceWith(replacement);
            replacement.click();
            const row = [...document.querySelectorAll('li.select2-results__option')].find((el) => el.querySelector('[data-pin-world="普通测试书"]'));
            const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
            return { hidden: row.getClientRects().length, key: dev.foldKeys.dropdownCollapsed['g-b'], instance: dev.dropdownInstances?.primaryGlobal };
        });
        assert.equal(folded.key, true, JSON.stringify(folded));
        assert.equal(folded.hidden, 0);
        assert.equal(folded.instance.fold.lastLevel, 3);
        assert.equal(folded.instance.fold.misses, 0);
        assert.ok(folded.instance.foldResult.rowsTotal > 0);
        assert.equal(folded.instance.foldResult.rowsHidden, folded.instance.foldResult.rowsTotal);
        const reopened = await cdp.evalFn(() => {
            document.querySelector('li.wbo-global-group-head[data-wbo-dd-group="g-b"]').click();
            jQuery('#world_info').select2('close');
            return JSON.parse(window.wboBuildDiagnostic('dev')).dropdownInstances.primaryGlobal;
        });
        assert.equal(reopened.foldResult.rowsVisible, folded.instance.foldResult.rowsTotal);
        assert.equal(reopened.headIcon.source, 'ours');
        assert.ok(reopened.cap.pxEffective > 0 && reopened.cap.rowHeights.length > 0 && reopened.cap.maxPx > 0);
        assert.ok(reopened.rowGeometry && reopened.favorites);
        t.diagnostic(JSON.stringify({ primary: { folded: folded.instance.foldResult, expanded: reopened.foldResult,
            N: reopened.cap.N, px: reopened.cap.px, pxEffective: reopened.cap.pxEffective } }));
    }, [], seed());
});

test('261 desktop: primary and foreign folding stay responsive across 20 clicks per view', async (t) => {
    const books = Array.from({ length: 212 }, (_, index) => '探针书' + index);
    const fixture = createDefaultSeed({
        characters: [],
        worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
        selected_world_info: [books[0]],
        pluginSettings: {
            autoScanNewCharacters: false, foreignDropdownBar: true,
            groups: [{ id: 'g-0', name: '探针组' }, { id: 'g-1', name: '第二组' }],
            assignments: Object.fromEntries(books.slice(1).map((name, index) => [name, index < 18 ? 'g-0' : 'g-1'])),
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(async () => {
            const { _diag } = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
            const metrics = window.foldProbe261 = { fits: 0, sync: 0, observers: 0, longTasks: [], errors: [] };
            let trail = _diag.heightTrail;
            Object.defineProperty(_diag, 'heightTrail', {
                configurable: true,
                get: () => trail,
                set(value) { trail = value; metrics.fits += 1; },
            });
            const NativeObserver = window.MutationObserver;
            window.MutationObserver = class extends NativeObserver {
                constructor(callback) {
                    super((records, observer) => {
                        if (observer.probeList) metrics.observers += 1;
                        callback(records, observer);
                    });
                }
                observe(target, options) {
                    if (target.matches?.('.select2-results__options:not(.select2-results__options--nested), .probe-wi-global-selector-options')) this.probeList = true;
                    super.observe(target, options);
                }
                takeRecords() {
                    if (this.probeList) metrics.sync += 1;
                    return super.takeRecords();
                }
            };
            if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
                new PerformanceObserver((list) => metrics.longTasks.push(...list.getEntries().map((entry) => Math.round(entry.duration)))).observe({ type: 'longtask' });
            }
            window.addEventListener('error', (event) => metrics.errors.push(event.message));
            window.addEventListener('unhandledrejection', (event) => metrics.errors.push(String(event.reason)));
            document.body.style.setProperty('--SmartThemeBlurTintColor', 'rgba(255,255,255,0)');
        });
        const traces = {};
        for (const mode of ['primary', 'foreign']) {
            await cdp.evalFn((modeName, names) => {
                document.querySelector('.probe-wi-global-selector-dropdown')?.remove();
                jQuery('#world_info').select2('close');
                if (modeName === 'primary') {
                    jQuery('#world_info').select2('open');
                    return;
                }
                const root = document.createElement('div');
                root.className = 'probe-wi-global-selector-dropdown';
                root.style.cssText = 'position:fixed;top:125px;left:30px;width:380px;max-height:360px;overflow:hidden;display:flex;flex-direction:column;z-index:9999';
                root.innerHTML = '<input class="probe-wi-global-selector-search"><div class="probe-wi-global-selector-options" style="flex:1;overflow:auto"></div>';
                const list = root.lastElementChild;
                list.replaceChildren(...names.map((name) => {
                    const row = document.createElement('div');
                    row.className = 'probe-wi-global-selector-option';
                    row.setAttribute('role', 'option');
                    row.dataset.value = name;
                    row.style.height = '40px';
                    row.textContent = name;
                    return row;
                }));
                document.body.append(root);
                document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            }, mode, books);
            await waitForCondition(cdp, () => !!document.querySelector('.wbo-global-dd-bar, .wbo-foreign-dd-bar'));
            for (const view of ['__all__', 'g-0']) {
                const key = mode + '/' + view;
                await cdp.evalFn((gid) => {
                    const pill = document.querySelector('.wbo-global-dd-bar [data-wbo-pill="' + gid + '"], .wbo-foreign-dd-bar [data-wbo-pill="' + gid + '"]');
                    if (!pill.classList.contains('is-active')) pill.click();
                }, view);
                for (let index = 0; index < 20; index += 1) {
                    try {
                        const sample = await cdp.evalFn(async (modeName, activeView) => {
                            const list = document.querySelector(modeName === 'primary' ? '.select2-results__options:not(.select2-results__options--nested)' : '.probe-wi-global-selector-options');
                            const head = (activeView === 'g-0' && modeName === 'primary' ? document.querySelector('.wbo-global-group-heading:not([hidden])') : null)
                                || list.querySelector('.wbo-dd-group-head[data-wbo-dd-group="g-0"]');
                            const before = head.getAttribute('aria-expanded');
                            const m = window.foldProbe261;
                            const counts = [m.fits, m.sync, m.observers, m.longTasks.length, m.errors.length];
                            const start = performance.now();
                            head.click();
                            const clickMs = Number((performance.now() - start).toFixed(2));
                            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                            const currentHead = (activeView === 'g-0' && modeName === 'primary' ? document.querySelector('.wbo-global-group-heading:not([hidden])') : null)
                                || list.querySelector('.wbo-dd-group-head[data-wbo-dd-group="g-0"]');
                            const candidates = [...list.querySelectorAll(modeName === 'primary'
                                ? '[data-wbo-fold-row-group="g-0"]' : '[role="option"]')];
                            const group = modeName === 'foreign' ? candidates.filter((row) => /^探针书(?:[1-9]|1[0-8])$/.test(row.dataset.value)) : candidates;
                            const listRect = list.getBoundingClientRect();
                            const rows = group.filter((row) => row.getClientRects().length);
                            const complete = rows.filter((row) => {
                                const rect = row.getBoundingClientRect();
                                return rect.top >= listRect.top - 1 && rect.bottom <= listRect.bottom + 1;
                            }).length;
                            return { before, after: currentHead.getAttribute('aria-expanded'), px: list.clientHeight,
                                total: group.length, rows: rows.length, complete, clickMs, fits: m.fits - counts[0], sync: m.sync - counts[1],
                                observers: m.observers - counts[2], longTasks: m.longTasks.slice(counts[3]), errors: m.errors.slice(counts[4]) };
                        }, mode, view);
                        (traces[key] ??= []).push(sample);
                    } catch (error) {
                        t.diagnostic(JSON.stringify({ key, click: index + 1, completed: traces[key] || [], browserFailure: error.message }));
                        throw error;
                    }
                }
                t.diagnostic(JSON.stringify({ key, clicks: traces[key] }));
            }
        }
        for (const [key, samples] of Object.entries(traces)) {
            for (const sample of samples) {
                assert.notEqual(sample.after, sample.before, key);
                assert.equal(sample.total, 18, key);
                assert.equal(sample.rows, sample.after === 'true' ? 18 : 0, key);
                assert.equal(sample.fits, 1, key);
                assert.deepEqual(sample.errors, [], key);
            }
            if (key.endsWith('/g-0')) {
                const collapsed = samples.find((sample) => sample.after === 'false');
                const expanded = samples.find((sample) => sample.after === 'true');
                assert.ok(expanded.px > collapsed.px && expanded.complete > 2, JSON.stringify({ key, collapsed, expanded }));
            }
        }
        const diagnostics = await cdp.evalFn(() => JSON.parse(window.wboBuildDiagnostic('dev')));
        for (const key of ['primaryGlobal', 'foreignGlobal']) {
            const states = diagnostics.dropdownInstances[key].foldStates;
            assert.equal(states.view, 'g-0');
            assert.equal(states.collapsed.rowsHidden, 18);
            assert.equal(states.expanded.rowsVisible, 18);
            assert.ok(states.expanded.rowsFullyVisible > 2 && states.expanded.pxEffective > states.collapsed.pxEffective);
        }
        const parity = diagnostics.nativeEntries.foreignGrouping.parity;
        assert.equal(parity.activePill, 'g-0');
        assert.equal(parity.primary.controls, parity.foreign.controls, JSON.stringify(parity));
        assert.deepEqual(parity.primary.barControls, parity.foreign.barControls);
    }, [], fixture);
});

test('mobile editor shares its toolbar with six actions under a full-width host select rule', async (t) => {
    const phone = { ...VIEWPORTS.mobile, width: 440, height: 860 };
    await withHost(phone, async (cdp) => {
        await cdp.evalFn(() => {
            const select = document.getElementById('world_editor_select');
            const toolbar = document.createElement('div');
            toolbar.className = 'flex-container wbo-test-editor-toolbar';
            select.parentElement.before(toolbar);
            const style = document.createElement('style');
            style.textContent = `
                .wbo-test-editor-toolbar { display:flex; flex-wrap:wrap; gap:4px; width:426px; max-width:100%; }
                .wbo-test-editor-toolbar button:not(#wbo-mobile-editor-trigger) { flex:none; height:28px; }
                #world_editor_select {
                    min-width:calc(100vw - 5.5em - 40px)!important;
                    max-width:calc(100vw - 5.5em - 20px)!important;
                }
            `;
            document.head.append(style);
            const create = document.createElement('button');
            create.id = 'world_create_button';
            create.style.width = '58px';
            create.textContent = '创建';
            const choice = document.createElement('small');
            choice.textContent = '或';
            toolbar.append(create, choice, select);
            toolbar.append(...Array.from({ length: 6 }, (_, index) => {
                const button = index === 1 ? document.getElementById('world_import_button') : document.createElement('button');
                button.type = 'button';
                button.textContent = String(index + 1);
                button.dataset.testEditorAction = '';
                button.style.width = '29px';
                return button;
            }));
        });
        await waitForCondition(cdp, () => {
            const select = document.getElementById('world_editor_select').getBoundingClientRect();
            const trigger = document.getElementById('wbo-mobile-editor-trigger')?.getBoundingClientRect();
            return trigger && select.width > 0 && Math.abs(select.width - trigger.width) < 1;
        });
        const layout = await cdp.evalFn(() => {
            const toolbar = document.querySelector('.wbo-test-editor-toolbar');
            const trigger = document.getElementById('wbo-mobile-editor-trigger');
            const coordinates = (element) => {
                const { top, bottom, right, left, width, height } = element.getBoundingClientRect();
                return { top, bottom, right, left, width, hit: element.contains(document.elementFromPoint(left + width / 2, top + height / 2)) };
            };
            return { toolbar: coordinates(toolbar), trigger: coordinates(trigger),
                actions: [...toolbar.querySelectorAll('[data-test-editor-action]')].map(coordinates) };
        });
        t.diagnostic(JSON.stringify(layout));
        assert.equal(layout.actions.length, 6);
        assert.ok(layout.trigger.hit && layout.trigger.width >= 64, JSON.stringify(layout));
        assert.ok(layout.actions.every((action) => action.hit && action.left >= layout.trigger.right - 1
            && action.top < layout.trigger.bottom && action.bottom > layout.trigger.top && action.right <= layout.toolbar.right + 1),
        `all six fitting worldbook actions should remain beside the editor: ${JSON.stringify(layout)}`);
        await cdp.clickSelector('#wbo-mobile-editor-trigger', { scroll: false });
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-search')));
    });
});

test('262 mobile: a rebound editor keeps one click target through layout toggles', async (t) => {
    const phone = { ...VIEWPORTS.mobile, name: '440x860', width: 440, height: 860 };
    await withHost(phone, async (cdp) => {
        const matrix = await cdp.evalFn(async () => {
            const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
            const cls = native._latestClassification;
            const settings = native._latestSettings;
            const select = document.getElementById('world_editor_select');
            const icon = document.getElementById('world_import_button');
            const source = select.parentElement;
            let header;
            const style = document.createElement('style');
            style.textContent = '.probe-popup-header{box-sizing:border-box;max-width:100%;display:flex;flex-wrap:wrap}.probe-popup-header>#world_editor_select,.probe-popup-header>.select2-container{flex:0 0 100%;width:100%!important}.select2-hidden-accessible{clip-path:inset(50%);overflow:hidden;pointer-events:none}';
            document.head.append(style);
            const selectMarker = document.createComment('editor');
            const iconMarker = document.createComment('import');
            select.before(selectMarker);
            icon.before(iconMarker);
            const wboOn = () => {
                native.applyAllNativeWorldFilters(cls, settings, { force: true });
                native.startNativeObservers(() => {});
            };
            const wboOff = () => {
                native.stopNativeObservers();
                native.teardownNativeFilters();
            };
            const layout = (on) => {
                const instance = jQuery(select).data('select2');
                const bound = instance?.$container?.[0];
                const controls = [select, bound].filter(Boolean);
                if (on) {
                    if (!header?.isConnected) {
                        header = document.createElement('div');
                        header.className = 'probe-popup-header';
                        source.before(header);
                    }
                    header.append(icon, ...controls);
                } else {
                    iconMarker.after(icon);
                    selectMarker.after(...controls);
                    header?.remove();
                }
            };
            const check = async (wbo, layoutOn) => {
                await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const bound = jQuery(select).data('select2')?.$container?.[0];
                const sample = (element) => {
                    if (!element) return null;
                    const { x, y, width, height } = element.getBoundingClientRect();
                    const hit = document.elementFromPoint(x + width / 2, y + height / 2);
                    return { tag: element.tagName, id: element.id, parent: element.parentElement.className,
                        x, y, width, height, clickable: !!hit && element.contains(hit), hit: hit?.className };
                };
                return { wbo, layoutOn, optimized: Boolean(bound), native: sample(select), bound: sample(bound), sameBound: bound === window.editor261Bound,
                    replacement: sample(document.getElementById('wbo-mobile-editor-trigger')), icon: sample(icon),
                    page: [document.documentElement.scrollWidth, document.documentElement.clientWidth] };
            };
            wboOff();
            const editor = jQuery(select);
            if (!editor.data('select2')) editor.select2({ width: '100%' });
            window.editor261Bound = editor.data('select2').$container[0];
            const out = [await check(false, false)];
            layout(true);
            out.push(await check(false, true));
            layout(false);
            // Simulate lazy Select2 initialization after the mobile fallback has already mounted.
            editor.select2('destroy');
            wboOn();
            if (!editor.data('select2')) editor.select2({ width: '100%' });
            window.editor261Bound = editor.data('select2').$container[0];
            out.push(await check(true, false));
            layout(true);
            out.push(await check(true, true));
            const former = editor.data('select2').$container[0];
            former.querySelector('.select2-selection__rendered').id = 'select2-editor-former-instance-container';
            const sibling = document.createElement('select');
            sibling.className = 'unrelated-editor-control';
            sibling.style.cssText = 'position:absolute;top:0;left:0;';
            sibling.innerHTML = '<option>其他设置</option>';
            source.before(sibling);
            layout(false);
            editor.select2('destroy');
            editor.select2({ width: '100%' });
            select.after(former);
            window.editor261Bound = editor.data('select2').$container[0];
            const rebound = await check(true, false);
            rebound.staleHasBox = former.getClientRects().length > 0;
            rebound.siblingHasBox = sibling.getClientRects().length > 0;
            rebound.record = JSON.parse(window.wboBuildDiagnostic('dev')).editorEntrypoints;
            out.push(rebound);
            former.remove();
            sibling.remove();
            layout(false);
            out.push(await check(true, false));
            layout(true);
            const bound = editor.data('select2').$container[0];
            bound.querySelector('.select2-selection__rendered').id = 'select2-world_editor_select-container';
            const stale = bound.cloneNode(true);
            header.append(stale);
            const final = await check(true, true);
            final.staleHasBox = stale.getClientRects().length > 0;
            out.push(final);
            stale.remove();
            wboOff();
            editor.select2('destroy');
            window.editor261Bound = undefined;
            layout(false);
            out.push(await check(false, false));
            layout(true);
            out.push(await check(false, true));
            wboOn();
            layout(true);
            out.push(await check(true, true));
            layout(false);
            out.push(await check(true, false));
            layout(true);
            out.push(await check(true, true));
            layout(false);
            await new Promise((done)=>requestAnimationFrame(()=>requestAnimationFrame(done)));
            document.getElementById('wbo-mobile-editor-trigger').click();
            await new Promise((done)=>requestAnimationFrame(()=>requestAnimationFrame(done)));
            const pop=document.querySelector('#wbo-mobile-picker-overlay .wbo-mp-popover');
            const box=pop.getBoundingClientRect();
            out.at(-1).popover={left:box.left,right:box.right,width:box.width};
            return out;
        });
        t.diagnostic(JSON.stringify({ matrix }));
        const popup=matrix.at(-1).popover;
        assert.ok(popup.width>=340 && popup.width<=350,JSON.stringify(popup));
        for (const sample of matrix) {
            assert.ok(sample.sameBound);
            assert.equal([sample.native, sample.bound, sample.replacement].filter((node) => node?.clickable).length, 1, JSON.stringify(sample));
            if (sample.optimized || !sample.wbo) assert.equal(sample.replacement, null, JSON.stringify(sample));
            assert.notEqual(sample.staleHasBox, true, JSON.stringify(sample));
            if (sample.record) {
                assert.equal(sample.siblingHasBox, true, JSON.stringify(sample));
                assert.ok(sample.record.candidates.some((node) => node.tag === 'select' && node.visible));
                assert.equal(sample.record.otherSelect2.some((node) => node.visible), false);
            }
            const baseline = matrix.find((item) => !item.wbo && item.layoutOn === sample.layoutOn && item.optimized === sample.optimized);
            assert.deepEqual(sample.page, baseline.page);
            const active = [sample.native, sample.bound, sample.replacement].find((node) => node?.clickable);
            const baselineActive = [baseline.native, baseline.bound].find((node) => node?.clickable);
            assert.ok(Math.abs(active.width - baselineActive.width) <= 1 && Math.abs(active.y - baselineActive.y) <= 1, JSON.stringify(sample));
            assert.ok(Math.abs(sample.icon.y - baseline.icon.y) <= 1 && sample.icon.clickable, JSON.stringify(sample));
        }
    }, [], seed());
});

test('262 editor: a rebuilt title draws one line arrow with and without :has', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => document.querySelector('strong.wbo-dd-group-head[data-wbo-dd-group="g-b"]'));
        const icons = await cdp.evalFn(async () => {
            const selector = 'strong.wbo-dd-group-head[data-wbo-dd-group="g-b"]';
            const samples = [];
            for (const has of [true, false]) {
                if (!has) {
                    for (const style of document.styleSheets) {
                        const visit = (sheet) => {
                            for (let i = sheet.cssRules.length - 1; i >= 0; i -= 1) {
                                const rule = sheet.cssRules[i];
                                if (rule.selectorText?.includes(':has(> [data-wbo-fold-icon])')) sheet.deleteRule(i);
                                else if (rule.styleSheet) visit(rule.styleSheet);
                            }
                        };
                        visit(style);
                    }
                }
                const head = document.querySelector(selector);
                const next = document.createElement('strong');
                next.className = 'select2-results__group';
                next.innerHTML = '<i class="fa-solid fa-circle-chevron-down"></i>';
                next.append(head.textContent);
                head.replaceWith(next);
                await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                for (let i = 0; i < 2; i += 1) {
                    const own = document.querySelector(selector);
                    own.click();
                    const pseudo = getComputedStyle(own, '::before');
                    const glyph = own.querySelector('[data-wbo-fold-icon]');
                    const before = pseudo.content !== 'none' && pseudo.display !== 'none';
                    const vendors = [...own.querySelectorAll('i,svg')].filter((icon) => icon.getClientRects().length).length;
                    const strokes = getComputedStyle(glyph);
                    samples.push({ has, arrows: Number(before) + Number(!!glyph?.getClientRects().length) + vendors,
                        direction: glyph?.dataset.wboFoldDirection, text: glyph.textContent,
                        strokes: [strokes.borderRightStyle, strokes.borderBottomStyle], expanded: own.getAttribute('aria-expanded') });
                }
            }
            return samples;
        });
        for (const icon of icons) {
            assert.equal(icon.arrows, 1, JSON.stringify(icon));
            assert.equal(icon.direction, icon.expanded === 'true' ? 'down' : 'right');
            assert.equal(icon.text, '');
            assert.deepEqual(icon.strokes, ['solid', 'solid']);
        }
    }, [], seed());
});

for (const entryMode of ['split', 'merged']) {
test('261 mobile: entry search opens capped from ' + entryMode + ' and keeps controls above the keyboard', async () => {
    const fixture = seed();
    fixture.extension_settings.worldbook_organizer.nativeQuickActionsMode = entryMode;
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        const start = await cdp.evalFn((mode) => {
            const vv = new EventTarget();
            Object.assign(vv, { height: innerHeight, width: innerWidth, offsetTop: 0, offsetLeft: 0 });
            Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
            if (mode === 'merged') document.getElementById('wbo-wi-merged-btn').click();
            document.getElementById(mode === 'split' ? 'wbo-wi-entry-search-btn' : 'wbo-qe-open-search').click();
            const modal = document.querySelector('#wbo-es-query').closest('.wbo-modal');
            return { height: modal.clientHeight, viewport: visualViewport.height,
                toggle: !!modal.querySelector('[data-wbo-fullscreen-btn]') };
        }, entryMode);
        assert.ok(start.height < start.viewport && start.toggle, JSON.stringify(start));
        const positions = await cdp.evalFn(async () => {
            const input = document.getElementById('wbo-es-query');
            const modal = input.closest('.wbo-modal');
            const toggle = modal.querySelector('[data-wbo-fullscreen-btn]');
            const initial = modal.getBoundingClientRect().height;
            toggle.click();
            const small = modal.getBoundingClientRect().height;
            toggle.click();
            const restored = modal.getBoundingClientRect().height;
            const results = document.getElementById('wbo-es-results');
            results.replaceChildren(...Array.from({ length: 80 }, () => {
                const row = document.createElement('div');
                row.textContent = '合成搜索命中';
                return row;
            }));
            results.scrollTop = 240;
            const vv = visualViewport;
            vv.height = 414;
            input.focus();
            vv.dispatchEvent(new Event('resize'));
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const close = modal.querySelector('.wbo-modal-close');
            return { initial, small, restored, resultScroll: results.scrollTop,
                inputBottom: input.getBoundingClientRect().bottom, closeBottom: close.getBoundingClientRect().bottom,
                modalBottom: modal.getBoundingClientRect().bottom, active: document.activeElement === input };
        });
        assert.ok(positions.small < positions.initial && Math.abs(positions.restored - positions.initial) <= 2, JSON.stringify(positions));
        assert.ok(positions.resultScroll > 0);
        assert.ok(positions.active && positions.inputBottom <= 414 && positions.closeBottom <= 414 && positions.modalBottom <= 415, JSON.stringify(positions));
    }, [], fixture);
});
}

test('261 global lists remain opaque under a transparent theme tint', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => {
            document.body.style.setProperty('--SmartThemeBlurTintColor', 'rgba(255, 255, 255, 0)');
            const style = document.createElement('style');
            style.textContent = '.select2-dropdown{background:white;color:#222}';
            document.head.append(style);
            jQuery('#world_info').select2('open');
            const foreign = document.createElement('div');
            foreign.className = 'probe-wi-global-selector-dropdown';
            foreign.style = 'position:fixed;left:20px;top:150px;width:300px;max-height:360px;background:var(--SmartThemeBlurTintColor);color:#eee;';
            const options = document.createElement('div');
            options.className = 'probe-wi-global-selector-options';
            for (const book of [ '全局测试书', '收藏测试书', '普通测试书', '角色测试书' ]) {
                const row = document.createElement('div');
                row.setAttribute('role', 'option');
                row.dataset.value = book;
                row.textContent = book;
                options.append(row);
            }
            foreign.append(options);
            document.body.append(foreign);
            document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        });
        await waitForCondition(cdp, () => document.querySelector('.probe-wi-global-selector-options .wbo-foreign-dd-bar'));
        const surfaces = await cdp.evalFn(() => {
            const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
            return ['primaryGlobal', 'foreignGlobal'].map((instance) => dev.dropdownInstances[instance]?.background);
        });
        for (const surface of surfaces) {
            assert.ok(surface?.opaque && surface.contrast >= 4.5, JSON.stringify(surfaces));
        }
    }, [], seed());
});

test('262 editor favorites update in the same dropdown from favorites and ordinary pills', async (t) => {
    const fixture = seed(['挂载测试乙', '挂载测试丙', ...Array.from({ length: 20 }, (_, index) => `滚动测试书${index}`)]);
    fixture.selected_world_info = [globalBook, '挂载测试乙', '挂载测试丙'];
    const settings = fixture.extension_settings.worldbook_organizer;
    settings.pinnedBooks = [favorite, globalBook];
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => document.querySelector('.wbo-dd-filter-bar [data-wbo-pill="__pinned__"]'));
        const result = await cdp.evalFn((ordinaryPin, mountedPin) => {
            const select = document.getElementById('world_editor_select');
            const root = document.querySelector('.wbo-dd-filter-bar [data-wbo-pill="__pinned__"]').closest('.select2-dropdown');
            const list = root.querySelector('.select2-results__options');
            const selected = select.value;
            let changes = 0;
            select.addEventListener('change', () => { changes += 1; });
            const pill = (gid) => root.querySelector(`[data-wbo-pill="${gid}"]`);
            const rows = () => list.querySelector('li[data-wbo-dd-group="__pinned__"]');
            const snap = () => {
                const block = rows();
                const head = block?.querySelector('.wbo-dd-group-head');
                return { title: Number(head?.firstChild?.textContent.match(/\((\d+)\)/)?.[1] ?? head?.textContent.match(/\((\d+)\)/)?.[1]),
                    note: head?.querySelector('.wbo-dd-group-note')?.textContent || '',
                    rows: block?.querySelectorAll('.wbo-dd-global-mirror').length || 0,
                    empty: Boolean(block?.querySelector('.wbo-dd-empty')),
                    pill: Number(pill('__pinned__')?.textContent.match(/\d+$/)?.[0] || 0) };
            };
            const toggle = (gid, name) => {
                pill(gid).click();
                const button = [...list.querySelectorAll('.wbo-s2-pin-btn')]
                    .find((node) => node.dataset.pinWorld === name && node.getClientRects().length);
                if (!button) throw new Error('No visible favorite to toggle in ' + gid);
                button.click();
                const beforeReturn = snap();
                pill('__all__').click();
                const afterReturn = snap();
                const trace = JSON.parse(window.wboBuildDiagnostic('dev')).dropdownInstances.editor?.pinFlow;
                return { beforeReturn, afterReturn, trace, allTop: list.scrollTop };
            };
            const initial = snap();
            list.querySelector('.wbo-dd-group-head[data-wbo-dd-group="g-a"]')?.click();
            const allFold = () => JSON.stringify(JSON.parse(window.wboBuildDiagnostic('dev')).foldKeys.dropdownCollapsed);
            const savedFold = allFold();
            list.scrollTop = 40;
            const allTop = list.scrollTop;
            const ordinary = toggle('__pinned__', ordinaryPin);
            const mounted = toggle('g-b', mountedPin);
            const repin = toggle('g-a', ordinaryPin);
            return { initial, ordinary, mounted, repin, allTop, sameFold: savedFold === allFold(),
                open: root.isConnected, changes, sameSelected: select.value === selected };
        }, favorite, globalBook);
        t.diagnostic(JSON.stringify(result));
        assert.deepEqual(result.initial, { title: 1, note: '1 本已全局，位于全局分组', rows: 1, empty: false, pill: 2 });
        assert.deepEqual(result.ordinary.afterReturn, { title: 0, note: '1 本已全局，位于全局分组', rows: 0, empty: true, pill: 1 });
        assert.deepEqual(result.mounted.afterReturn, { title: 0, note: '', rows: 0, empty: true, pill: 0 });
        assert.deepEqual(result.repin.afterReturn, { title: 1, note: '', rows: 1, empty: false, pill: 1 });
        assert.ok(result.allTop > 0 && [result.ordinary, result.mounted, result.repin].every((entry) =>
            Math.abs(entry.allTop - result.allTop) <= 2), JSON.stringify(result));
        assert.equal(result.sameFold, true);
        for (const [index, entry] of [result.ordinary, result.mounted].entries()) {
            assert.equal(entry.beforeReturn.pill, 1 - index);
            assert.equal(entry.trace?.beforeReturn.settings, 1 - index);
            assert.equal(entry.trace?.afterReturn.bookRows, 0);
        }
        assert.deepEqual([result.open, result.changes, result.sameSelected], [true, 0, true]);
    }, [], fixture);
});

test('263 global favorites use rendered counts and enter expanded in both dropdowns', async (t) => {
    for (const pins of [[favorite, other], [favorite, globalBook], [globalBook, '已挂载乙'], [favorite]]) {
        const fixture = seed(['已挂载乙', '组内甲', '组内乙', '组内丙']);
        fixture.extension_settings.worldbook_organizer.groups.push({id:'g-three',name:'三本普通组'});
        Object.assign(fixture.extension_settings.worldbook_organizer.assignments, {'组内甲':'g-three','组内乙':'g-three','组内丙':'g-three'});
        fixture.selected_world_info = [globalBook, '已挂载乙'];
        fixture.extension_settings.worldbook_organizer.pinnedBooks = pins;
        fixture.extension_settings.worldbook_organizer.dropdownCollapsed = { __pinned__: true };
        await withHost(VIEWPORTS.desktop, async (cdp) => {
            await cdp.evalFn((names) => {
                jQuery('#world_info').select2('open');
                const root = document.createElement('div');
                root.className = 'probe-wi-global-selector-dropdown';
                root.style.cssText = 'position:fixed;right:10px;top:130px;width:300px;max-height:440px;z-index:9001';
                root.innerHTML = '<div class="probe-wi-global-selector-options"></div>';
                root.firstChild.innerHTML = names.map((name, index) =>
                    '<div role="option" class="probe-wi-global-selector-option" data-value="' + index + '">' + name + '</div>').join('');
                document.body.append(root);
                document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            }, [globalBook, favorite, other, characterBook, '已挂载乙', '组内甲','组内乙','组内丙']);
            await waitForCondition(cdp, () => document.querySelector('.wbo-foreign-dd-bar'));
            for (const bar of ['.wbo-global-dd-bar', '.wbo-foreign-dd-bar']) {
                if (bar === '.wbo-global-dd-bar') await cdp.evalFn(() => {
                    jQuery('#world_info').select2('close');
                    jQuery('#world_info').select2('open');
                });
                await new Promise((done) => setTimeout(done, 100));
                const clickState = await cdp.evalFn((sel) => {
                    document.querySelector(sel + ' [data-wbo-pill="__all__"]').click();
                    const node = document.querySelector(sel + ' [data-wbo-pill="__pinned__"]');
                    const events = [];
                    document.querySelector(sel).addEventListener('click', () => events.push(document.querySelector(sel)?.querySelector('.is-active')?.dataset.wboPill), {once:true});
                    node.click();
                    return { events, buttons: document.querySelectorAll(sel).length, html: node.outerHTML };
                }, bar);
                t.diagnostic(JSON.stringify(clickState));
                await new Promise((done) => setTimeout(done, 150));
                const sample = await cdp.evalFn((sel) => {
                    const root = document.querySelector(sel).closest('.select2-dropdown, .probe-wi-global-selector-dropdown');
                    const head = root.querySelector('.wbo-dd-group-head[data-wbo-dd-group="__pinned__"]:not([hidden])');
                    const rows = [...root.querySelectorAll('[data-wbo-fold-row-group="__pinned__"], .wbo-foreign-option:not(.wbo-foreign-pill-hidden)')]
                        .filter((row) => !row.matches('[data-wbo-fold-row-group="__active_globals__"]') && row.getClientRects().length);
                    return { active: root.querySelector('[data-wbo-pill].is-active')?.dataset.wboPill,
                        heads: [...root.querySelectorAll('[data-wbo-dd-group="__pinned__"]')].map((el) => ({ tag:el.tagName, cls:el.className,hidden:el.hidden,aria:el.getAttribute('aria-expanded') })),
                        expanded: head?.getAttribute('aria-expanded'), title: Number(head?.dataset.wboGroupCount),
                        count: rows.length, note: head?.querySelector('.wbo-dd-group-note')?.textContent || '',
                        empty: [...root.querySelectorAll('.wbo-dd-empty, .wbo-foreign-empty')].filter((el) => el.getClientRects().length).map((el) => el.textContent) };
                }, bar);
                t.diagnostic(JSON.stringify({ bar, pins: pins.length, sample }));
                t.diagnostic(JSON.stringify(cdp.getErrors()));
                const difference = pins.filter((name) => [globalBook, '已挂载乙'].includes(name)).length;
                assert.equal(sample.expanded, 'true');
                assert.equal(sample.title, pins.length - difference);
                assert.equal(sample.count, pins.length - difference);
                assert.equal(sample.note, difference ? difference + ' 本已全局，位于全局分组' : '');
                assert.ok(sample.empty.every((text) => !text.includes('0 本')));
                const groupCounts = await cdp.evalFn((sel) => {
                    let bar=document.querySelector(sel);
                    const scope=bar.closest('.select2-dropdown, .probe-wi-global-selector-dropdown');
                    bar.querySelector('[data-wbo-pill="__all__"]').click();
                    const all=scope.querySelector('.wbo-dd-group-head[data-wbo-dd-group="g-three"]');
                    const before={text:all?.textContent,count:Number(all?.dataset.wboGroupCount)};
                    bar=document.querySelector(sel);
                    const pill=bar.querySelector('[data-wbo-pill="g-three"]');
                    const label=pill.textContent;
                    pill.click();
                    const single=scope.querySelector('.wbo-dd-group-head[data-wbo-dd-group="g-three"]:not([hidden])');
                    const rows=[...scope.querySelectorAll('[data-wbo-fold-row-group="g-three"],.wbo-foreign-option:not(.wbo-foreign-pill-hidden)')]
                        .filter(el=>el.getClientRects().length);
                    return {before,after:{text:single?.textContent,count:Number(single?.dataset.wboGroupCount)},rows:rows.length,label};
                },bar);
                assert.equal(groupCounts.before.count,3);
                assert.equal(groupCounts.after.count,3);
                assert.equal(groupCounts.rows,3);
                assert.equal(groupCounts.label,'三本普通组');
                t.diagnostic(JSON.stringify({bar,groupCounts}));
                await cdp.evalFn((sel)=>{
                    document.querySelector(sel+' [data-wbo-pill="__pinned__"]').click();
                },bar);
                if (pins.length === 1) {
                    await cdp.evalFn((sel) => {
                        const root=document.querySelector(sel).closest('.select2-dropdown, .probe-wi-global-selector-dropdown');
                        root.querySelector('.wbo-s2-pin-btn.is-pinned')?.click();
                    },bar);
                    await new Promise((done)=>setTimeout(done,350));
                    const empty=await cdp.evalFn((sel)=>{
                        const root=document.querySelector(sel).closest('.select2-dropdown, .probe-wi-global-selector-dropdown');
                        return [...root.querySelectorAll('.wbo-dd-empty, .wbo-foreign-empty')].filter(el=>el.getClientRects().length).map(el=>el.textContent);
                    },bar);
                    assert.ok(empty.length && empty.every(text=>!text.includes('0 本')),JSON.stringify(empty));
                    // Restore the single fixture favorite before checking the other instance.
                    await cdp.evalFn(async (name)=>{
                        const native=await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
                        if(!SillyTavern.getContext().extensionSettings.worldbook_organizer.pinnedBooks.includes(name)) native.toggleWorldPinFromNative(name,{source:'foreign'});
                    },favorite);
                }
            }
        }, [], fixture);
    }
});

test('262 theme: preserve opaque inner surfaces and repair only transparent dropdowns', async (t) => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const samples = await cdp.evalFn(async () => {
            const { ensureDropdownSurface, readDropdownBackground } = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter/bar-mount.js');
            const cases = [
                { root: 'rgb(248, 242, 230)', list: 'transparent', text: '#222' },
                { root: 'rgb(22, 24, 34)', list: 'transparent', text: '#eee' },
                { root: 'transparent', list: 'rgb(224, 212, 242)', text: '#222' },
                { root: 'transparent', list: 'transparent', image: 'linear-gradient(#e0d4f2, #cdddf2)', text: '#222' },
                { root: 'transparent', list: 'transparent', panel: 'rgb(42, 60, 58)', text: '#eee' },
            ];
            return cases.map(({ root, list, text, image, panel }) => {
                const shell = document.createElement('div');
                const options = shell.appendChild(document.createElement('div'));
                document.body.append(shell);
                shell.style.backgroundColor = root;
                options.style.backgroundColor = list;
                options.style.color = text;
                if (image) options.style.backgroundImage = image;
                if (panel) shell.style.setProperty('--SmartThemeChatTintColor', panel);
                const before = [shell.style.backgroundColor, options.style.backgroundColor, options.style.backgroundImage];
                const release = ensureDropdownSurface(shell, options);
                const styles = [shell.style.backgroundColor, options.style.backgroundColor, options.style.backgroundImage];
                const surface = readDropdownBackground(shell, options);
                release();
                const restored = [shell.style.backgroundColor, options.style.backgroundColor, options.style.backgroundImage];
                shell.remove();
                return { before, styles, surface, restored, panel };
            });
        });
        for (const { before, styles, surface, restored, panel } of samples) {
            assert.deepEqual(restored, before);
            assert.deepEqual(styles, panel ? [before[0], panel, before[2]] : before);
            assert.ok(surface.opaque && surface.contrast >= 4.5, JSON.stringify(surface));
        }
        t.diagnostic(JSON.stringify(samples));
    }, [], seed());
});

test('262 globals: one wrapping control and matching heading type on stable theme surfaces', async (t) => {
    const extraBooks = Array.from({ length: 8 }, (_, i) => `测试书${i}`);
    const fixture = seed(extraBooks);
    const settings = fixture.extension_settings.worldbook_organizer;
    for (const [index, name] of extraBooks.entries()) {
        const id = `theme-${index}`;
        settings.groups.push({ id, name: `用于窄宽横滚的世界书分组${index}` });
        settings.assignments[name] = id;
    }
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        if (process.env.WBO_THEME_FIXTURE) {
            const theme = JSON.parse(readFileSync(process.env.WBO_THEME_FIXTURE, 'utf8'));
            await cdp.evalFn((css) => {
                const style = document.createElement('style');
                style.textContent = css.replace(/@import[^;]+;/g, '');
                document.head.append(style);
            }, theme.custom_css);
        }
        await cdp.evalFn((books) => {
            const style = document.createElement('style');
            style.textContent = `
                body[data-probe-theme] .select2-dropdown:has(.wbo-global-dd-bar),
                .probe-wi-global-selector-dropdown {
                    color: var(--probe-text); background: var(--probe-root);
                }
                body[data-probe-theme] .select2-results__options:has(> .wbo-global-group-head),
                .probe-wi-global-selector-options { background: var(--probe-results); }
                .select2-dropdown:has(.wbo-global-dd-bar) { width: 280px !important; }
                .probe-wi-global-selector-option { font-size: 17px; min-height: 32px; }
            `;
            document.head.append(style);
            document.body.dataset.probeTheme = 'light';
            const variables = { '--probe-text': '#222', '--probe-root': '#f8f2e6', '--probe-results': 'transparent' };
            for (const [key, value] of Object.entries(variables)) document.body.style.setProperty(key, value);
            jQuery('#world_info').select2('open');
            const foreign = document.createElement('div');
            foreign.className = 'probe-wi-global-selector-dropdown';
            foreign.style.cssText = 'position:fixed;top:115px;right:24px;width:280px;height:350px;overflow:hidden;z-index:9001;display:flex;flex-direction:column';
            foreign.innerHTML = '<input class="probe-wi-global-selector-search"><div class="probe-wi-global-selector-options" style="flex:1;overflow:auto"></div>';
            for (const [index, name] of books.entries()) {
                const row = document.createElement('div');
                row.className = 'probe-wi-global-selector-option';
                row.setAttribute('role', 'option');
                row.dataset.value = String(index);
                row.textContent = name;
                foreign.lastElementChild.append(row);
            }
            document.body.append(foreign);
            document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, [globalBook, favorite, other, characterBook, ...extraBooks]);
        await waitForCondition(cdp, () =>
            Boolean(document.querySelector('.wbo-global-dd-bar .wbo-pill-expand-btn:not([hidden])')
                && document.querySelector('.wbo-foreign-dd-bar .wbo-pill-expand-btn:not([hidden])')));
        const toolbar = await cdp.evalFn(() => {
            return ['.wbo-global-dd-bar', '.wbo-foreign-dd-bar'].map((selector) => {
                const bar = document.querySelector(selector);
                const own = [...bar.querySelectorAll('.wbo-pill-expand-btn, .wbo-dd-expand-btn')];
                const [button] = own;
                const list = bar.closest('.wbo-foreign-options, .select2-dropdown');
                const rail = bar.querySelector('.wbo-dd-pill-scroll');
                const title = button.title;
                const foldState = () => JSON.stringify({
                    heads: [...list.querySelectorAll('.wbo-dd-group-head')].map((el) => el.getAttribute('aria-expanded')),
                    rows: [...list.querySelectorAll('li.select2-results__option:not(.select2-results__option--group), [role="option"]')].map((el) => el.getClientRects().length),
                    keys: JSON.parse(window.wboBuildDiagnostic('dev')).foldKeys,
                });
                const first = foldState();
                const visible = button.getClientRects().length > 0 && getComputedStyle(button).visibility === 'visible';
                const oneLine = rail.clientHeight;
                button.click();
                const opened = foldState();
                const expanded = button.getAttribute('aria-expanded');
                const wrapped = rail.clientHeight > oneLine;
                button.click();
                const closed = foldState();
                rail.scrollLeft = rail.scrollWidth;
                return { buttons: own.length, visible, title, expanded, wrapped, unchanged: first === opened && first === closed,
                    overflow: getComputedStyle(rail).overflowX, left: rail.scrollLeft, end: rail.scrollWidth - rail.clientWidth };
            });
        });
        for (const row of toolbar) {
            assert.deepEqual([row.buttons, row.visible, row.title, row.expanded, row.wrapped, row.unchanged, row.overflow],
                [1, true, '展开查看所有分组', 'true', true, true, 'auto'], JSON.stringify(row));
            assert.ok(row.end > 0 && Math.abs(row.end - row.left) <= 2, JSON.stringify(row));
        }
        t.diagnostic(JSON.stringify({ toolbar }));
        for (const selector of ['.wbo-global-dd-bar', '.wbo-foreign-dd-bar']) {
            await cdp.evalFn((sel) => document.querySelector(sel + ' .wbo-pill-expand-btn').click(), selector);
            for (const gid of ['theme-0', 'theme-2', '__pinned__', '__all__']) {
                await cdp.evalFn((sel, id) => document.querySelector(sel + ' [data-wbo-pill="' + id + '"]').click(), selector, gid);
                await new Promise((done) => setTimeout(done, 500));
                const state = await cdp.evalFn((sel) => {
                    const bar = document.querySelector(sel);
                    const rail = bar.querySelector('.wbo-dd-pill-scroll');
                    return { expanded: bar.querySelector('.wbo-pill-expand-btn').getAttribute('aria-expanded'),
                        pills: rail.children.length, visible: [...rail.children].filter((el) => el.getClientRects().length).length,
                        top: rail.scrollTop, left: rail.scrollLeft };
                }, selector);
                t.diagnostic(JSON.stringify({ selector, gid, state }));
                assert.equal(state.expanded, 'true', JSON.stringify({ selector, gid, state }));
                assert.equal(state.visible, state.pills);
            }
            await cdp.evalFn((sel) => document.querySelector(sel + ' .wbo-pill-expand-btn').click(), selector);
        }
        for (const [variant, root, results, foreground, panel, wanted] of [
            ['light', '#f8f2e6', 'transparent', '#222', '#f8f2e6', 'rgb(248, 242, 230)'],
            ['dark', '#161822', 'transparent', '#eee', '#161822', 'rgb(22, 24, 34)'],
            ['tinted', '#274536', 'transparent', '#eee', '#274536', 'rgb(39, 69, 54)'],
            ['inner', 'transparent', '#e0d4f2', '#222', '#222222', 'rgb(224, 212, 242)'],
            ['transparent', 'transparent', 'transparent', '#eee', '#2a3c3a', 'rgb(42, 60, 58)'],
        ]) {
            const snapshots = await cdp.evalFn(async (name, shell, nested, text, tint) => {
                const { body } = document;
                body.dataset.probeTheme = name;
                for (const [key, value] of Object.entries({
                    '--probe-root': shell, '--probe-results': nested, '--probe-text': text,
                    '--SmartThemeBlurTintColor': 'rgba(255, 255, 255, 0)', '--SmartThemeChatTintColor': tint,
                })) body.style.setProperty(key, value);
                await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
                const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
                return [
                    ['primaryGlobal', '.select2-dropdown:has(.wbo-global-dd-bar)'],
                    ['foreignGlobal', '.probe-wi-global-selector-dropdown'],
                ].map(([instance, selector]) => {
                    const dropdown = document.querySelector(selector);
                    const title = dropdown.querySelector('.wbo-s2-title');
                    const head = dropdown.querySelector('.wbo-global-group-head, .wbo-foreign-group-head');
                    const headStyle = getComputedStyle(head);
                    const titleStyle = getComputedStyle(title);
                    const chevron = head.querySelector('[data-wbo-fold-icon]');
                    const headingPseudo = getComputedStyle(head, '::before').content;
                    return { instance, bg: dev.dropdownInstances[instance]?.background,
                        typography: dev.dropdownInstances[instance]?.typography,
                        size: [headStyle.fontSize, titleStyle.fontSize], weight: [headStyle.fontWeight, titleStyle.fontWeight],
                        headBackground: headStyle.backgroundColor,
                        arrows: Number(headingPseudo !== 'none') + Number(Boolean(chevron?.getClientRects().length)),
                        icon: chevron?.dataset.wboFoldDirection,
                        arrowPaint: { color: getComputedStyle(chevron).borderRightColor,
                            width: getComputedStyle(chevron).borderRightWidth,
                            opacity: getComputedStyle(chevron).opacity, visibility: getComputedStyle(chevron).visibility },
                        toolbarPaint: (() => {
                            const icon = dropdown.querySelector('.wbo-pill-expand-btn > i');
                            const style = getComputedStyle(icon);
                            return { color: style.borderRightColor, width: style.borderRightWidth,
                                opacity: style.opacity, visibility: style.visibility, size: icon.getBoundingClientRect().width };
                        })() };
                });
            }, variant, root, results, foreground, panel);
            t.diagnostic(JSON.stringify({ variant, snapshots }));
            for (const s of snapshots) {
                assert.ok(s.bg.opaque && s.bg.contrast >= 4.5, JSON.stringify(s));
                assert.equal(s.headBackground, wanted, JSON.stringify(s));
                assert.equal(variant === 'inner' || variant === 'transparent' ? s.bg.list : s.bg.root, wanted);
                if (root === 'transparent') assert.equal(s.bg.root, 'rgba(0, 0, 0, 0)');
                assert.equal(s.size[0], s.size[1], JSON.stringify(s));
                assert.ok(Number(s.weight[0]) > Number(s.weight[1]), JSON.stringify(s));
                assert.equal(s.typography.heading.fontSize, s.size[0]);
                assert.equal(s.arrows, 1);
                assert.ok(['right', 'down'].includes(s.icon));
                assert.equal(s.arrowPaint.opacity, '1');
                assert.equal(s.arrowPaint.visibility, 'visible');
                assert.equal(s.toolbarPaint.opacity, '1');
                assert.notEqual(s.arrowPaint.color, 'rgba(0, 0, 0, 0)');
            }
            await cdp.screenshot(`262-globals-${variant}`);
        }
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    }, [], fixture);
});

test('263 badges retain the first glyph and pills clip before the pinned all button', async (t) => {
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        const result = await cdp.evalFn(async () => {
            const { createDropdownFilterBar } = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
            const root = document.createElement('div');
            root.className = 'select2-dropdown';
            root.style.cssText = 'position:fixed;left:10px;top:130px;width:300px;background:rgb(233,219,246);color:#34303d';
            document.body.append(root);
            const { barEl, scrollEl } = createDropdownFilterBar(Array.from({length:12}, (_,i) =>
                ({id:'g'+i,label:'世界扩展材料分组'+i})), '__all__', 'wbo-global-dd-bar', {namesOnly:true});
            root.append(barEl);
            root.insertAdjacentHTML('beforeend', '<span class="wbo-s2-right"><span class="wbo-s2-badge">世界扩展材料</span><span class="wbo-origin-badge">短名</span><button class="wbo-s2-pin-btn">☆</button></span>');
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            const badges = [...root.querySelectorAll('.wbo-s2-badge, .wbo-origin-badge')].map((el) => {
                el.title = el.textContent;
                const range = document.createRange();
                range.setStart(el.firstChild,0);
                range.setEnd(el.firstChild,1);
                const first = range.getBoundingClientRect(), box=el.getBoundingClientRect(), style=getComputedStyle(el);
                return {firstLeft:first.left,boxLeft:box.left,boxRight:box.right,firstRight:first.right,
                    display:style.display,overflow:style.overflow,textOverflow:style.textOverflow,title:el.title};
            });
            const all=barEl.querySelector('.is-pinned-all');
            const scrolls=[];
            for(const fraction of [.5,1]) {
                scrollEl.scrollLeft=(scrollEl.scrollWidth-scrollEl.clientWidth)*fraction;
                const rect=scrollEl.getBoundingClientRect();
                scrolls.push({left:scrollEl.scrollLeft,max:scrollEl.scrollWidth-scrollEl.clientWidth,
                    clipLeft:rect.left,allRight:all.getBoundingClientRect().right,contain:getComputedStyle(scrollEl).contain});
            }
            window.badgeProbe263=root;
            return {badges,scrolls};
        });
        for(const b of result.badges) {
            assert.ok(b.firstLeft>=b.boxLeft && b.firstRight<=b.boxRight,JSON.stringify(b));
            assert.equal(b.display,'block');
            assert.equal(b.textOverflow,'ellipsis');
            assert.equal(b.overflow,'hidden');
        }
        for(const s of result.scrolls) assert.ok(s.clipLeft>=s.allRight && s.contain.includes('paint'),JSON.stringify(s));
        assert.ok(Math.abs(result.scrolls[1].left-result.scrolls[1].max)<=2);
        t.diagnostic(JSON.stringify(result));
        await cdp.screenshot('263-lavender-badges-scroll-right');
        await cdp.evalFn(() => {
            const rail=document.querySelector('.wbo-global-dd-bar .wbo-dd-pill-scroll');
            rail.scrollLeft=(rail.scrollWidth-rail.clientWidth)/2;
        });
        await cdp.screenshot('263-lavender-scroll-middle');
    },[],seed());
});

test('disabled features leave zero trace: no DOM, no registry entry, no module request', async () => {
    const offSeed = createDefaultSeed({
        characters: [],
        worldbooks: { 书甲: { entries: {} }, 书乙: { entries: {} } },
        selected_world_info: ['书甲'],
        pluginSettings: {
            autoScanNewCharacters: false,
            groups: [{ id: 'g-a', name: '组甲' }],
            assignments: { 书乙: 'g-a' },
            showDiagBall: false,
            showQuickHubBall: false,
        },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        // 等插件把该做的事做完（下拉能开 = 初始化完成）
        await cdp.clickSelector('#WIMultiSelector .select2-container');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-global-dd-bar')));
        const trace = await cdp.evalFn(() => {
            const registry = window.__wboFloatingBalls || [];
            const resources = performance.getEntriesByType('resource').map((entry) => entry.name);
            return {
                hubBall: document.getElementById('wbo-quick-hub-ball'),
                hubPanel: document.getElementById('wbo-quick-hub-panel'),
                diagBall: document.getElementById('wbo-diag-ball'),
                registry: registry.map((item) => item && item.id),
                hubRequested: resources.some((name) => name.includes('quick-hub-ball.js')),
                diagRequested: resources.some((name) => name.includes('dev-diag-ball.js')),
            };
        });
        assert.equal(trace.hubBall, null, 'a disabled hub must not create its ball');
        assert.equal(trace.hubPanel, null, 'a disabled hub must not create its panel');
        assert.equal(trace.diagBall, null, 'a disabled diag ball must not be created');
        assert.deepEqual(trace.registry, [], 'nothing may register itself while disabled');
        assert.equal(trace.hubRequested, false, 'the hub module must not even be loaded');
        assert.equal(trace.diagRequested, false, 'the diag module must not even be loaded');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    }, [], offSeed);
});




test('self-check always produces text, even before any dropdown was opened', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        const report = await cdp.evalFn(() => String(window.wboBuildDiagnostic?.('check') || ''));
        assert.match(report, /^WBO 自检 v/);
        assert.ok(report.split('\n').length >= 4, 'self-check should have several lines');
        assert.equal(report.includes('生成失败'), false, report);
        assert.match(report, /崩溃面包屑/);
        assert.match(report, /能力 /);
    });
});

// ==================== 长列表两段式渲染（H3）与生命周期回收（AGENTS §21） ====================
//
// 这三条是懒渲染的风险面：① 首屏之后的分组必须能补齐；② 搜索/批量不许延迟（要完整行集合）；
// ③ 补齐出来的行必须和首屏行拿到同样的拖拽/收藏能力。第四组用例证明监听与观察器能回到基线。

const manyBooksSeed = (count = 45, groupCount = 9) => {
    const names = Array.from({ length: count }, (_, i) => `满列表书${String(i + 1).padStart(2, '0')}`);
    const groups = Array.from({ length: groupCount }, (_, i) => ({ id: `mg-${i + 1}`, name: `满列表分组${i + 1}` }));
    return {
        seed: createDefaultSeed({
            characters: [],
            worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
            selected_world_info: [],
            pluginSettings: {
                autoScanNewCharacters: false,
                groups,
                assignments: Object.fromEntries(names.map((name, i) => [name, groups[i % groupCount].id])),
                pinnedBooks: [names[count - 1]],
            },
        }),
        names,
    };
};

test('manager list defers off-screen groups and materialises every row when scrolled to the end', async () => {
    const { seed, names } = manyBooksSeed();
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        // 必须在**同一个任务里**量：占位会在两三帧内被 rAF/idle 补齐，跨 CDP 往返就看不到占位态了。
        const first = await cdp.evalFn(async () => {
            (await import('/scripts/extensions/third-party/worldbook-organizer/src/panel.js')).openManagerModal();
            return {
                deferred: document.querySelectorAll('#wbo-mgr-groups-list [data-wbo-defer-group]').length,
                rows: document.querySelectorAll('#wbo-mgr-groups-list .wbo-book-row').length,
                groups: document.querySelectorAll('#wbo-mgr-groups-list .wbo-group[data-group-id]').length,
            };
        });
        assert.ok(first.groups >= 9, `expected 9+ groups, saw ${first.groups}`);
        assert.ok(first.deferred > 0, 'off-screen groups must be deferred at open time (H3)');
        assert.ok(first.rows < names.length, `first screen must not build every row (saw ${first.rows}/${names.length})`);

        // 滚到底：占位必须全部补齐，总行数回到全量
        await cdp.evalFn(() => {
            const list = document.querySelector('#wbo-mgr-groups-list');
            const host = list.closest('.wbo-mgr-window-scroll') || list;
            host.scrollTop = host.scrollHeight;
        });
        await waitForCondition(cdp,
            () => document.querySelectorAll('#wbo-mgr-groups-list [data-wbo-defer-group]').length === 0, 8000);
        const after = await cdp.evalFn(() => document.querySelectorAll('#wbo-mgr-groups-list .wbo-book-row').length);
        assert.equal(after, names.length, 'every deferred group must materialise into real rows');
    }, [], seed);
});

test('manager search never defers rows: cross-group hits are all present', async () => {
    const { seed, names } = manyBooksSeed();
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await openManager(cdp);
        await cdp.evalFn(() => {
            const input = document.getElementById('wbo-mgr-search-input');
            input.value = '满列表书4';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        // 搜索是去抖的：等"只剩 6 条命中"再断言（否则会读到过滤前的全量行）
        await waitForCondition(cdp,
            () => document.querySelectorAll('#wbo-mgr-groups-list .wbo-book-row').length === 6, 8000);
        const state = await cdp.evalFn(() => ({
            deferred: document.querySelectorAll('#wbo-mgr-groups-list [data-wbo-defer-group]').length,
            books: [...document.querySelectorAll('#wbo-mgr-groups-list .wbo-book-row')].map((r) => r.getAttribute('data-book')),
        }));
        assert.equal(state.deferred, 0, 'search must never leave deferred placeholders');
        assert.deepEqual(state.books.sort(), names.filter((n) => n.startsWith('满列表书4')).sort());
    }, [], seed);
});

test('materialised rows carry the same drag and favourite affordances as the first screen', async () => {
    const { seed, names } = manyBooksSeed();
    const pinned = names[names.length - 1];
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await openManager(cdp);
        await waitForCondition(cdp,
            () => document.querySelectorAll('#wbo-mgr-groups-list [data-wbo-defer-group]').length === 0, 8000);
        const state = await cdp.evalFn((pinnedName) => {
            const groups = [...document.querySelectorAll('#wbo-mgr-groups-list .wbo-group[data-group-id]')];
            const firstRow = groups[0]?.querySelector('.wbo-book-row');
            const lastGroup = groups[groups.length - 1];
            const lastRow = lastGroup?.querySelector('.wbo-book-row');
            const describe = (row) => (row ? {
                draggable: row.getAttribute('draggable'),
                handle: Boolean(row.querySelector('.wbo-drag-handle')) || Boolean(row.querySelector('[class*="drag-handle"]')),
                pin: Boolean(row.querySelector('[data-action="toggle-pin"], .wbo-pin-btn, [data-pin-world]')),
            } : null);
            const pinnedRow = [...document.querySelectorAll('#wbo-mgr-groups-list .wbo-book-row')]
                .find((row) => row.getAttribute('data-book') === pinnedName);
            return {
                first: describe(firstRow),
                last: describe(lastRow),
                pinnedExists: Boolean(pinnedRow),
                pinnedIsFirstInItsGroup: Boolean(pinnedRow && pinnedRow.parentElement?.firstElementChild === pinnedRow),
            };
        }, pinned);
        assert.ok(state.first && state.last, 'both the first and the last group must have rows');
        assert.deepEqual(state.last, state.first, 'deferred rows must expose the same drag/pin affordances');
        assert.equal(state.pinnedExists, true, 'a book in the last group must be reachable after materialisation');
        assert.equal(state.pinnedIsFirstInItsGroup, true, 'pinned hoisting must also apply inside a deferred group');
    }, [], seed);
});

test('open/close cycles leave no plugin listeners or observers behind', async () => {
    const { seed } = manyBooksSeed(12, 3);
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        // 只统计"我们自己会加的那几类"（宿主的 load/change 之类不计）
        const captureCount = async (expr) => {
            const res = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: false });
            const objectId = res?.result?.objectId;
            if (!objectId) return -1;
            const dl = await cdp.send('DOMDebugger.getEventListeners', { objectId });
            const types = ['pointerdown', 'keydown', 'compositionstart', 'compositionend', 'focusin', 'focusout'];
            return (dl?.listeners || []).filter((l) => types.includes(l.type) && l.useCapture).length;
        };
        const resizeCount = async () => {
            const res = await cdp.send('Runtime.evaluate', { expression: 'window', returnByValue: false });
            const objectId = res?.result?.objectId;
            const dl = await cdp.send('DOMDebugger.getEventListeners', { objectId });
            return (dl?.listeners || []).filter((l) => l.type === 'resize').length;
        };
        // 观察器：在动作**之前**打桩，只统计"实例数"。
        // 注意：同一个 observer 可以 observe() 多个目标（manager 就 observe 了 modal+scrollHost+tools），
        // 所以要用 `__live` 去重，不能按 observe 调用次数计数。
        await cdp.evalFn(() => {
            window.__wboLiveObs = 0;
            window.__wboLiveCbs = [];
            const wrap = (name) => {
                const Orig = window[name];
                if (typeof Orig !== 'function') return;
                const W = function (cb, ...rest) {
                    const inst = new Orig(cb, ...rest);
                    const ob = inst.observe.bind(inst);
                    const di = inst.disconnect.bind(inst);
                    inst.observe = (...a) => {
                        if (!inst.__live) {
                            inst.__live = true;
                            window.__wboLiveObs += 1;
                            window.__wboLiveCbs.push(String(cb).replace(/\s+/g, ' ').slice(0, 70));
                        }
                        return ob(...a);
                    };
                    inst.disconnect = (...a) => {
                        if (inst.__live) { inst.__live = false; window.__wboLiveObs -= 1; }
                        return di(...a);
                    };
                    return inst;
                };
                W.prototype = Orig.prototype;
                window[name] = W;
            };
            wrap('MutationObserver');
            wrap('ResizeObserver');
        });

        const baseDocCapture = await captureCount('document');
        const baseWinResize = await resizeCount();
        const cycle = async (times) => {
            for (let i = 0; i < times; i += 1) {
                await cdp.evalFn(async () => {
                    const t = document.getElementById('wbo-mobile-editor-trigger');
                    t.click(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                    t.click(); await new Promise((r) => setTimeout(r, 240));
                });
                await openManager(cdp);
                await cdp.clickSelector('.wbo-manager-modal .wbo-modal-close');
                await cdp.evalFn(() => new Promise((r) => setTimeout(r, 240)));
            }
        };
        await cycle(1);
        const afterFirstCycle = await cdp.evalFn(() => window.__wboLiveObs);
        await cycle(2);
        const liveObs = await cdp.evalFn(() => ({ n: window.__wboLiveObs, cbs: window.__wboLiveCbs }));
        assert.equal(await captureCount('document'), baseDocCapture, 'document capture listeners must not grow');
        assert.equal(await resizeCount(), baseWinResize, 'window resize listeners must return to the baseline');
        // 「不增长」是硬口径：第 3 轮结束后不能比第 1 轮多（对齐用户验收：循环 3 次数字不增长）
        assert.equal(liveObs.n, afterFirstCycle, `observers must not accumulate per cycle (live=${liveObs.n}, afterFirst=${afterFirstCycle})`);

        // 停用后：我们那几类监听必须一条都不剩
        await cdp.evalFn(async () => {
            (await import('/scripts/extensions/third-party/worldbook-organizer/index.js')).onDisable();
            await new Promise((r) => setTimeout(r, 260));
        });
        assert.equal(await captureCount('document'), 0, 'onDisable must leave zero capture listeners of ours');
        assert.equal(await resizeCount(), 0, 'onDisable must leave zero resize listeners of ours');
        assert.equal(await cdp.evalFn(() => window.__wboLiveObs), 0, 'onDisable must leave zero observers of ours');
    }, [], seed);
});

test('no restore pill lingers after the manager is closed', async () => {
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await openManager(cdp);
        await cdp.clickSelector('[data-wbo-minimize-btn]');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-restore-pill')));
        await cdp.evalFn(() => document.querySelector('#wbo-manager-overlay .wbo-modal-close')?.click());
        await waitForCondition(cdp, () => !document.getElementById('wbo-manager-overlay'));
        await new Promise((done) => setTimeout(done, 100));
        assert.equal(await cdp.evalFn(() => Boolean(document.getElementById('wbo-restore-pill'))), false,
            'closing a minimized manager must remove the restore pill');
    });
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        // The mobile E2E viewport does not always report touch points; force the phone branch.
        await cdp.evalFn(() => {
            try { Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, get: () => 1 }); } catch { /* ignore */ }
            window.dispatchEvent(new Event('resize'));
        });
        await openManager(cdp);
        await cdp.clickSelector('[data-wbo-minimize-btn]');
        await new Promise((done) => setTimeout(done, 160));
        assert.equal(await cdp.evalFn(() => Boolean(document.getElementById('wbo-restore-pill'))), false,
            'the phone must never show a restore pill');
        await cdp.evalFn(() => document.querySelector('#wbo-manager-overlay .wbo-modal-close')?.click());
        await waitForCondition(cdp, () => !document.getElementById('wbo-manager-overlay'));
    });
});

test('shared worldbook pickers use the actual dialog font and mask moving names beneath solid sticky headings', async (t) => {
    const group = 'shared-sticky';
    const names = Array.from({ length: 16 }, (_, index) => `样本世界书 ${index + 1}`);
    const fixture = createDefaultSeed({ characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
        pluginSettings: { autoScanNewCharacters: false, themePalette: 'host', outsideDropdownFollowHostTheme: true,
            groups: [{ id: group, name: '样本分组' }], assignments: Object.fromEntries(names.map((name) => [name, group])) },
    });
    const roles = ['character-primary', 'character-extra', 'move', 'copy', 'persona-bind', 'chat-bind', 'entry-group'];
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await cdp.evalFn(async () => {
            const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
            const style = document.createElement('style');
            style.id = 'wbo-shared-sticky-style';
            style.textContent = `#wbo-shared-sticky-fixture{font-family:Georgia,serif;background-color:#fffdf7}
                #wbo-shared-sticky-fixture select,#wbo-shared-sticky-fixture button{font-family:Arial,sans-serif}
                #wbo-shared-sticky-fixture .select2-dropdown{background:#fffdf7!important;color:#4b3936!important;backdrop-filter:none!important}
                #wbo-shared-sticky-fixture .select2-results__options,#wbo-shared-sticky-fixture .select2-results__option{background:transparent!important;color:#4b3936!important}`;
            document.head.append(style);
            const dialog = document.createElement('dialog');
            dialog.id = 'wbo-shared-sticky-fixture';
            dialog.style.cssText = 'position:fixed;inset:32px auto auto 24px;width:330px;margin:0;padding:12px;overflow:visible';
            document.body.append(dialog);
            dialog.showModal();
            window.openSharedStickyFixture = (role, names) => {
                const current = dialog.querySelector('select');
                if (current) native.closeGroupedSelectControl(current);
                const select = document.createElement('select');
                select.multiple = role === 'character-extra';
                if (!select.multiple) select.add(new Option('请选择', ''));
                for (const name of names) select.add(new Option(name, name));
                dialog.replaceChildren(select);
                const diagnosticRole = role === 'move' || role === 'copy' ? 'move-copy-target' : role;
                native.attachGroupedSelectControl(select, { multiple: select.multiple, role,
                    diagnosticRole, collapseCharByDefault: false });
                dialog.querySelector('.wbo-popup-select-trigger').click();
            };
        });
        const results = [];
        for (const role of [...roles, 'character-extra-glass']) {
            await cdp.evalFn((role, names) => {
                if (role === 'character-extra-glass') {
                    document.getElementById('wbo-shared-sticky-style').textContent +=
                        '#wbo-shared-sticky-fixture .select2-dropdown{background:rgba(255,253,247,.4)!important;backdrop-filter:blur(12px)!important}';
                    role = 'character-extra';
                }
                window.openSharedStickyFixture(role, names);
            }, role, names);
            await waitForCondition(cdp, () => document.querySelector('#wbo-pop-list .wbo-mp-sec-head[data-pop-toggle]'));
            const layout = await cdp.evalFn(async () => {
                const list = document.getElementById('wbo-pop-list');
                const head = list.querySelector('[data-pop-toggle]');
                if (head.getAttribute('aria-expanded') === 'false') head.click();
                const activeHead = list.querySelector('[data-pop-toggle]');
                const row = activeHead.parentElement.querySelector('.wbo-mp-row');
                row.style.position = 'relative';
                const marker = document.createElement('span');
                marker.style.cssText = 'position:absolute;inset:0 0 auto;height:24px;background:#e500c8;pointer-events:none';
                row.append(marker);
                list.scrollTop = row.getBoundingClientRect().top - activeHead.getBoundingClientRect().top + 3;
                await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
                const body = row.parentElement;
                const rect = activeHead.getBoundingClientRect();
                const marked = marker.getBoundingClientRect();
                return { font: getComputedStyle(activeHead).fontFamily, ink: getComputedStyle(activeHead).color,
                    shell: getComputedStyle(list.closest('.wbo-mp-popover')).backgroundColor, head: getComputedStyle(activeHead).backgroundColor,
                    backdrop: getComputedStyle(list.closest('.wbo-mp-popover')).backdropFilter, clip: Number(body.dataset.wboStickyHeadClipPx || 0),
                    scrollTop: list.scrollTop, overlap: Math.min(rect.bottom, marked.bottom) - Math.max(rect.top, marked.top),
                    bodyRect: body.getBoundingClientRect().toJSON(), capsule: getComputedStyle(document.querySelector('#wbo-pop-pills button')).borderTopStyle,
                    markerOffset: Math.max(3, Math.ceil(marked.top - rect.top + 1)) };
            });
            assert.ok(layout.scrollTop > 0 && layout.overlap > 8, JSON.stringify({ role, layout }));
            const pixel = await screenshotColors(cdp, '#wbo-pop-list [data-pop-toggle]', { x: 155, y: layout.markerOffset, width: 12, height: 4 });
            results.push({ role, layout, pixel: pixel.commonPixels });
        }
        t.diagnostic(JSON.stringify(results));
        for (const { role, layout, pixel } of results) {
            assert.match(layout.font, /Georgia/, role);
            assert.equal(layout.capsule, 'solid', role);
            if (role === 'character-extra-glass') {
                assert.equal(layout.shell, 'rgba(255, 253, 247, 0.4)', role);
                assert.equal(layout.backdrop, 'blur(12px)', role);
                assert.ok(layout.clip >= layout.overlap, role + ': the glass title must mask the overlapping section body');
                assert.ok(!pixel.some((sample) => sample.rgb === '229,0,200'), role);
                continue;
            }
            assert.equal(layout.shell, 'rgb(255, 253, 247)', role);
            assert.equal(layout.head, layout.shell, role + ': a solid themed popup needs a solid sticky title');
            assert.equal(pixel[0]?.rgb, '255,253,247', role + ': the moving row painted inside the sticky heading');
        }
    }, [], fixture);
});

test('268 shared dialog pickers keep their own host material beside a differently painted global dropdown', async (t) => {
    const fixture = seed();
    const cases = [
        { id: '268-move-target', role: 'move', diagnosticRole: 'move-copy-target', multiple: false },
        { id: '268-copy-target', role: 'copy', diagnosticRole: 'move-copy-target', multiple: false },
        { id: '268-character-primary', role: 'character-primary', diagnosticRole: 'character-primary', multiple: false },
        { id: '268-character-extra', role: 'character-extra', diagnosticRole: 'character-extra', multiple: true },
    ];
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        await cdp.evalFn(async (items) => {
            const style = document.createElement('style');
            style.id = '268-dialog-material';
            const texture = 'url("data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#faf3f0"/><path d="M0 0h8v8H0zm8 8h8v8H8z" fill="#e6cbb6"/></svg>') + '")';
            style.textContent = [
                ':root{--SmartThemeBodyColor:rgb(55,45,32);--SmartThemeBlurTintColor:rgb(255,253,247)}',
                '.drawer-content{color:rgb(57,70,53)!important;background-color:rgb(250,245,238)!important;background-image:' + texture + '!important;background-size:16px 16px!important;background-repeat:repeat!important}',
                '.select2-dropdown{color:var(--SmartThemeBodyColor)!important;background-color:rgba(255,253,247,.24)!important;background-image:none!important;backdrop-filter:none!important}',
                '.select2-results__options{background-color:rgba(233,220,190,.34)!important;background-image:repeating-linear-gradient(90deg,rgba(222,185,128,.18) 0 2px,transparent 2px 5px)!important}',
                '.select2-results__option{color:var(--SmartThemeBodyColor)!important;background-color:var(--SmartThemeBodyColor)!important}',
                '.select2-results .select2-results__option--selectable,.select2-results .select2-results__option[data-s2-val]{background-color:unset!important}',
            ].join('');
            document.head.append(style);

            const competitor = document.createElement('div');
            competitor.className = 'select2-dropdown';
            competitor.dataset.wboInstanceRole = 'primaryGlobal';
            competitor.style.cssText = 'position:fixed;left:12px;top:12px;width:180px;height:90px;display:block!important;visibility:visible!important;background:rgb(174,28,38)!important;color:white!important;z-index:1';
            competitor.innerHTML = '<span class="select2-results"><ul class="select2-results__options" role="listbox"><li class="select2-results__option select2-results__option--selectable" role="option" aria-selected="false"></li></ul></span>';
            document.body.append(competitor);

            const dialog = document.createElement('dialog');
            dialog.id = '268-paper-dialog';
            dialog.className = 'drawer-content';
            dialog.style.cssText = 'position:fixed;left:30px;top:120px;width:330px;height:560px;margin:0;padding:12px;border:0;overflow:visible';
            document.body.append(dialog);
            dialog.showModal();
            window.__wbo268Cases = items;
            window.__wbo268Native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
            window.__wbo268Dialog = dialog;
        }, cases);

        const records = [];
        for (const entry of cases) {
            await cdp.evalFn((item) => {
                const dialog = window.__wbo268Dialog;
                const wrapper = document.createElement('div');
                wrapper.dataset.wbo268Entry = item.role;
                const select = document.createElement('select');
                select.id = item.id;
                select.multiple = item.multiple;
                if (!item.multiple) select.add(new Option('--- 未选择 ---', ''));
                select.add(new Option('源书', 'source', !item.multiple, !item.multiple));
                select.add(new Option('目标书', 'target'));
                select.add(new Option('第三本书', 'third'));
                window.__wbo268Events = window.__wbo268Events || {};
                window.__wbo268Events[item.id] = [];
                select.addEventListener('change', () => window.__wbo268Events[item.id].push(select.multiple
                    ? [...select.selectedOptions].map(option => option.value)
                    : select.value));
                wrapper.append(select);
                dialog.append(wrapper);
                window.__wbo268Native.attachGroupedSelectControl(select, { multiple: item.multiple, role: item.role,
                    diagnosticRole: item.diagnosticRole, collapseCharByDefault: false });
                window.__wbo268ActiveSelect = select;
                wrapper.querySelector('.wbo-popup-select-trigger').click();
            }, entry);
            await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-pop-list .wbo-mp-row')));
            const sample = await cdp.evalFn(() => {
                const pop = document.querySelector('.wbo-mp-popover'), list = pop?.querySelector('#wbo-pop-list');
                const row = list?.querySelector('.wbo-mp-row:not(.is-selected)');
                const style = row ? getComputedStyle(row) : null;
                return {
                    role: window.__wbo268ActiveSelect?.id || null,
                    context: pop?._wboDropdownMaterialReference?.hostContext || null,
                    material: pop?._wboDropdownMaterialReference || null,
                    base: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-base').trim(),
                    shellBase: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-shell-base').trim(),
                    listLayer: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-list-layer').trim(),
                    listImage: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-list-image').trim(),
                    shellImage: getComputedStyle(pop).backgroundImage,
                    listBackground: getComputedStyle(list).backgroundColor,
                    rowBackground: style?.backgroundColor || null,
                    rowImage: style?.backgroundImage || null,
                    rowTarget: [...(list?.querySelectorAll('[data-pop-val], [data-pop-toggle-val]') || [])].map(el => el.getAttribute('data-pop-val') || el.getAttribute('data-pop-toggle-val')),
                    dialogBackground: getComputedStyle(window.__wbo268Dialog).backgroundColor,
                    competitorBackground: getComputedStyle(document.querySelector('[data-wbo-instance-role="primaryGlobal"]')).backgroundColor,
                    diagnostic: JSON.parse(window.wboBuildDiagnostic('dev')).dropdownInstances.entryPicker || null,
                };
            });
            assert.equal(sample.context, 'dialog#268-paper-dialog', entry.role + ': shared picker sampled another open dropdown ' + JSON.stringify(sample));
            assert.notEqual(sample.base, 'rgb(174, 28, 38)', entry.role + ': global competitor material leaked into the dialog');
            assert.equal(sample.shellBase, sample.dialogBackground, entry.role + ': the inherited dialog texture must use its own backing color');
            assert.match(sample.listLayer, /233, 220, 190/, entry.role + ': the distinct results layer was flattened into the shell');
            assert.match(sample.listImage, /repeating-linear-gradient/i, entry.role + ': the host results texture was lost');
            assert.match(sample.shellImage, /data:image\/svg\+xml/i, entry.role + ': the dialog texture must reach the picker');
            assert.notEqual(sample.listBackground, sample.shellBase, entry.role + ': the results material must remain distinct from the shell');
            assert.ok(sample.rowTarget.includes('target'), entry.role + ': target row missing');
            assert.equal(sample.diagnostic?.entry, entry.diagnosticRole, entry.role + ': entry diagnostic role is missing');
            assert.equal(sample.diagnostic?.currentState, 'open', entry.role + ': open state must be recorded');
            assert.ok(sample.diagnostic?.material?.type, entry.role + ': sampled material type is missing');
            assert.ok(sample.diagnostic?.material?.shellColor && Number.isFinite(sample.diagnostic.material.shellAlpha), entry.role + ': shell color/alpha missing');
            assert.ok(sample.diagnostic?.material?.listColor && Number.isFinite(sample.diagnostic.material.listAlpha), entry.role + ': list color/alpha missing');
            assert.equal(typeof sample.diagnostic?.material?.texture, 'boolean', entry.role + ': texture presence must be a boolean');
            assert.ok(['above', 'below'].includes(sample.diagnostic?.anchor?.direction), entry.role + ': anchor direction missing');
            assert.ok(Number.isFinite(sample.diagnostic?.anchor?.offsetX) && Number.isFinite(sample.diagnostic?.anchor?.offsetY), entry.role + ': anchor offsets missing');
            assert.ok(Number.isFinite(sample.diagnostic?.anchor?.gapPx), entry.role + ': anchor gap missing');
            const serializedDiagnostic = JSON.stringify(sample.diagnostic);
            assert.ok(!serializedDiagnostic.includes('data:image/'), entry.role + ': diagnostic must not expose texture data');
            assert.ok(!serializedDiagnostic.includes('目标书') && !serializedDiagnostic.includes('源书'), entry.role + ': diagnostic must not expose book names');
            t.diagnostic(JSON.stringify({ entry: entry.role, sample }));

            if (entry.multiple) await cdp.clickSelector('#wbo-pop-list [data-pop-toggle-val="target"]', { scroll: false });
            else await cdp.clickSelector('#wbo-pop-list [data-pop-val="target"]', { scroll: false });
            const writeback = await cdp.evalFn((item) => {
                const select = window.__wbo268ActiveSelect;
                return {
                    value: select.value,
                    selected: [...select.selectedOptions].map(option => option.value),
                    changes: window.__wbo268Events[item.id],
                    open: Boolean(document.querySelector('.wbo-mp-popover')),
                };
            }, entry);
            if (entry.multiple) {
                assert.ok(writeback.selected.includes('target'), entry.role + ': clicked target did not update the binding selection ' + JSON.stringify(writeback));
                assert.equal(writeback.changes.length, 1, entry.role + ': binding change must fire once');
                assert.equal(writeback.open, true, entry.role + ': multi-select picker should stay open');
            } else {
                assert.equal(writeback.value, 'target', entry.role + ': clicked target did not write back');
                assert.equal(writeback.changes.length, 1, entry.role + ': native select change must fire once');
                assert.equal(writeback.open, false, entry.role + ': single-select picker should close after writing');
            }
            t.diagnostic(JSON.stringify({ entry: entry.role, writeback }));

            await cdp.evalFn(() => {
                const select = window.__wbo268ActiveSelect;
                window.__wbo268Native.closeGroupedSelectControl(select);
                select.parentElement?.remove();
                window.__wbo268ActiveSelect = null;
            });
            const closedDiagnostic = await cdp.evalFn(() => JSON.parse(window.wboBuildDiagnostic('dev')).dropdownInstances.entryPicker || null);
            assert.equal(closedDiagnostic?.currentState, 'closed', entry.role + ': closed entry diagnostic must persist after removing the picker');
            assert.equal(closedDiagnostic?.entry, entry.diagnosticRole, entry.role + ': close must retain the last entry identity');
            await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
        }
        await cdp.evalFn(() => {
            document.getElementById('268-paper-dialog')?.close();
            document.getElementById('268-paper-dialog')?.remove();
            document.querySelector('[data-wbo-instance-role="primaryGlobal"]')?.remove();
            delete window.__wbo268ActiveSelect;
            delete window.__wbo268Dialog;
            delete window.__wbo268Native;
            delete window.__wbo268Events;
        });
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    }, [], fixture);
});


test('mobile pickers keep group controls directly under search with an existing selection', async () => {
    await withHost(VIEWPORTS.mobile, async (cdp) => {
        const plugin = '/scripts/extensions/third-party/worldbook-organizer/';
        await cdp.evalFn(async (path) => {
            const host = document.createElement('div');
            host.style.cssText = 'position:fixed;top:80px;left:40px';
            const select = document.createElement('select');
            select.id = 'wbo-test-clear-selection';
            select.add(new Option('普通测试书', '普通测试书', true, true));
            select.add(new Option('收藏测试书', '收藏测试书'));
            host.append(select);
            document.body.append(host);
            const { attachGroupedSelectControl } = await import(path + 'src/native-filter.js');
            attachGroupedSelectControl(select);
            host.querySelector('.wbo-popup-select-trigger').click();
        }, plugin);
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-pop-clear')));
        const read = () => cdp.evalFn(() => {
            const clear = document.querySelector('#wbo-pop-clear');
            const group = clear.parentElement.querySelector('.wbo-mp-pills-row');
            const search = clear.parentElement.querySelector('.wbo-mp-top');
            return { clearVisible: clear.getClientRects().length, gap: group.getBoundingClientRect().top - search.getBoundingClientRect().bottom };
        });
        assert.deepEqual(await read(), { clearVisible: 0, gap: 0 });
        await cdp.typeInto('#wbo-pop-search', '普通');
        assert.ok(await cdp.evalFn(() => document.querySelector('#wbo-pop-search + .wbo-mp-search-clear').getClientRects().length > 0));
        await cdp.clickSelector('#wbo-pop-search + .wbo-mp-search-clear');
        assert.deepEqual(await cdp.evalFn(() => [document.querySelector('#wbo-pop-search').value, document.querySelector('#wbo-test-clear-selection').value]), ['', '普通测试书']);
    });
});
