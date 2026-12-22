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
const { resetAndBoot, openManager, waitForCondition } = await load('assert-helpers.mjs');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function withHost(viewport, seedOptions, run, query = '') {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport, query, seed: createDefaultSeed(seedOptions) });
        // WHY: resetAndBoot creates a new target; timer/paint and real-input checks require its visible focused lifecycle.
        await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
        assert.equal(await cdp.evalFn(() => document.hidden), false);
        await run(cdp);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

const manyBooks = ['全局测试书', ...Array.from({ length: 36 }, (_, i) => `普通测试书${i + 1}`)];
const comboSeed = {
    characters: [], selected_world_info: ['全局测试书'],
    worldbooks: Object.fromEntries(manyBooks.map((n) => [n, { entries: {} }])),
    pluginSettings: {
        autoScanNewCharacters: false, groups: [{ id: 'test-a', name: '测试分组' }],
        assignments: { '全局测试书': 'test-a' }, showCharBooks: true, globalHiddenGroupIds: [], editorHiddenGroupIds: [],
    },
};
const tabletSeed = {
    ...comboSeed,
    selected_world_info: [],
    pluginSettings: {
        ...comboSeed.pluginSettings, showNativeOptgroups: true,
        groups: [{ id: 'test-a', name: '测试分组' }, { id: 'test-b', name: '古风设定' }],
        assignments: { '全局测试书': 'test-a', '普通测试书1': 'test-b' },
    },
};

const ordinaryToolbarSeed = {
    characters: [], selected_world_info: [],
    worldbooks: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`普通回归书${i}`, { entries: {} }])),
    pluginSettings: { autoScanNewCharacters: false, showNativeOptgroups: true, editorHiddenGroupIds: [],
        themeMode: 'light', themePalette: 'host', outsideDropdownFollowHostTheme: true,
        groups: Array.from({ length: 16 }, (_, i) => ({ id: 'ordinary-' + i, name: '横滑文字测试分组' + i })),
        assignments: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`普通回归书${i}`, 'ordinary-' + i])) },
};

const paperBooks = Array.from({ length: 20 }, (_, i) => `纸书主题书-${String(i).padStart(2, '0')}`);
const paperThemeSeed = {
    characters: [], selected_world_info: [],
    worldbooks: Object.fromEntries(paperBooks.map((name) => [name, { entries: {} }])),
    pluginSettings: { autoScanNewCharacters: false, showNativeOptgroups: true, themeMode: 'light', themePalette: 'host',
        outsideDropdownFollowHostTheme: true, globalHiddenGroupIds: [], editorHiddenGroupIds: [], pinnedBooks: [],
        groups: [{ id: 'paper-a', name: '纸纹分组甲' }, { id: 'paper-b', name: '纸纹分组乙' }],
        assignments: Object.fromEntries(paperBooks.map((name, i) => [name, i < 10 ? 'paper-a' : 'paper-b'])) },
};
const paperThemeImage = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#eee0bd"/><path d="M0 0h8v8H0zm8 8h8v8H8z" fill="#ddc99c"/></svg>')}")`;
const paperThemeCss = `
    :root{--SmartThemeBodyColor:rgb(55,45,32)!important;--SmartThemeBlurTintColor:rgba(240,235,235,.03)!important;--SmartThemeChatTintColor:rgba(22,24,26,.06)!important;--SmartThemeBorderColor:rgba(73,61,43,.32)!important}
    body{background:rgb(220,208,185)!important;color:rgb(55,45,32)!important}
    #WorldInfo{color:rgb(55,45,32)!important}
    body.paper-surface-paper .select2-dropdown,body.paper-surface-paper .select2-container--open .select2-dropdown{
        background-color:rgba(239,225,198,.96)!important;background-image:${paperThemeImage}!important;background-size:16px 16px!important;
        background-repeat:repeat!important;background-position:0 0!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;
        color:rgb(62,49,31)!important;border:1px solid rgba(91,71,43,.36)!important
    }
    body.paper-surface-plain .select2-dropdown,body.paper-surface-plain .select2-container--open .select2-dropdown{
        background-color:rgb(245,245,245)!important;background-image:none!important;background-size:auto!important;
        background-repeat:repeat!important;background-position:0 0!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;
        color:rgb(45,45,45)!important
    }
    .select2-results__options{background-color:rgba(0,0,0,0)!important;background-image:none!important}
    .select2-results__option:not(.select2-results__option--group){background-color:rgba(255,255,255,.06)!important;color:rgb(62,49,31)!important}
`;

async function scrollingPillPixelsInside(cdp, rect, selector) {
    const before = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await cdp.evalFn(selector => document.querySelectorAll(selector).forEach(el => {
        el._wboVisibilityProbe = [el.style.getPropertyValue('visibility'), el.style.getPropertyPriority('visibility')];
        el.style.setProperty('visibility', 'hidden', 'important');
    }), selector);
    let after;
    try { after = await cdp.send('Page.captureScreenshot', { format: 'png' }); }
    finally { await cdp.evalFn(selector => document.querySelectorAll(selector).forEach(el => {
        const saved = el._wboVisibilityProbe;
        if (saved?.[0]) el.style.setProperty('visibility', ...saved); else el.style.removeProperty('visibility');
        delete el._wboVisibilityProbe;
    }), selector); }
    return cdp.evalFn(async (visible, hidden, r) => {
        const read = async data => {
            const image = new Image(); image.src = 'data:image/png;base64,' + data; await image.decode();
            const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
            const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
            return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width };
        };
        const [a, b] = await Promise.all([read(visible), read(hidden)]), scale = a.width / innerWidth;
        let changed = 0;
        for (let y = Math.ceil((r.top + 3) * scale); y < (r.bottom - 3) * scale; y++) for (let x = Math.ceil((r.left + 3) * scale); x < (r.right - 3) * scale; x++) {
            const i = (y * a.width + x) * 4;
            if ([0, 1, 2].some(c => Math.abs(a.data[i + c] - b.data[i + c]) > 12)) changed++;
        }
        return changed;
    }, before.data, after.data, rect);
}

async function screenshotTextureEvidence(cdp, selector, region) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return cdp.evalFn(async (png, targetSelector, sample) => {
        const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
        const target = document.querySelector(targetSelector);
        if (!target) return { found: false, uniqueColors: 0 };
        const rect = target.getBoundingClientRect();
        const sx = image.width / innerWidth, sy = image.height / innerHeight;
        const left = Math.max(0, Math.floor((rect.left + sample.x) * sx));
        const top = Math.max(0, Math.floor((rect.top + sample.y) * sy));
        const width = Math.max(1, Math.min(image.width - left, Math.ceil(sample.width * sx)));
        const height = Math.max(1, Math.min(image.height - top, Math.ceil(sample.height * sy)));
        const pixels = context.getImageData(left, top, width, height).data;
        const colors = new Set();
        let min = 255, max = 0;
        for (let i = 0; i < pixels.length; i += 4) {
            const key = `${pixels[i]},${pixels[i + 1]},${pixels[i + 2]}`;
            colors.add(key);
            for (let channel = 0; channel < 3; channel++) { min = Math.min(min, pixels[i + channel]); max = Math.max(max, pixels[i + channel]); }
        }
        return { found: true, uniqueColors: colors.size, channelRange: max - min,
            region: { x: rect.left + sample.x, y: rect.top + sample.y, width: sample.width, height: sample.height },
            devicePixels: { x: left, y: top, width, height } };
    }, shot.data, selector, region);
}

async function screenshotPixelEvidence(cdp, selector, sample) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return cdp.evalFn(async (png, targetSelector, area) => {
        const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
        const target = document.querySelector(targetSelector);
        if (!target) return { found: false, selector: targetSelector };
        const rect = target.getBoundingClientRect();
        const sx = image.width / innerWidth, sy = image.height / innerHeight;
        const left = Math.max(0, Math.floor((rect.left + area.x) * sx));
        const top = Math.max(0, Math.floor((rect.top + area.y) * sy));
        const width = Math.max(1, Math.min(image.width - left, Math.ceil(area.width * sx)));
        const height = Math.max(1, Math.min(image.height - top, Math.ceil(area.height * sy)));
        const pixels = context.getImageData(left, top, width, height).data;
        const histogram = new Map();
        let minLuminance = 1, maxLuminance = 0, darkPixelCount = 0, lightPixelCount = 0;
        let darkestPixel = null, lightestPixel = null;
        const luminance = (r, g, b) => [r, g, b].map((v) => v / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
        for (let i = 0; i < pixels.length; i += 4) {
            const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
            const key = rgb.join(','); histogram.set(key, (histogram.get(key) || 0) + 1);
            const level = luminance(...rgb);
            if (darkestPixel === null || level < minLuminance) { minLuminance = level; darkestPixel = rgb; }
            if (lightestPixel === null || level > maxLuminance) { maxLuminance = level; lightestPixel = rgb; }
            if (level < .16) darkPixelCount++;
            if (level > .72) lightPixelCount++;
        }
        return {
            found: true,
            region: { x: rect.left + area.x, y: rect.top + area.y, width: area.width, height: area.height },
            devicePixels: { x: left, y: top, width, height },
            minLuminance: Number(minLuminance.toFixed(4)), maxLuminance: Number(maxLuminance.toFixed(4)),
            darkestPixel, lightestPixel,
            darkPixelCount, lightPixelCount,
            commonPixels: [...histogram].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([rgb, count]) => ({ rgb, count })),
        };
    }, shot.data, selector, sample);
}
const paperSourceFiles = ['index.js', 'src/panel-manager.js', 'src/native-filter.js', 'src/native-filter/bar-mount.js',
    'src/native-filter/desktop-extras.js', 'src/panel-settings.js', 'styles/10-base-window.css', 'styles/30-dropdown-select2.css'];
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
async function assertCurrentPaperSources(cdp) {
    const repo = resolve(process.env.WBO_C_PLUGIN_DIR || '.');
    const expected = Object.fromEntries(paperSourceFiles.map((file) => [file, sha256(readFileSync(resolve(repo, file)))]));
    const served = await cdp.evalFn(async (files) => {
        const prefix = '/scripts/extensions/third-party/worldbook-organizer/';
        const values = await Promise.all(files.map(async (file) => {
            const response = await fetch(prefix + file, { cache: 'no-store' });
            return [file, { status: response.status, hash: await crypto.subtle.digest('SHA-256', await response.arrayBuffer())
                .then((bytes) => [...new Uint8Array(bytes)].map((value) => value.toString(16).padStart(2, '0')).join('')) }];
        }));
        return { files: Object.fromEntries(values), styleVersion: document.querySelector('link[data-wbo-style-ver]')?.dataset.wboStyleVer || null,
            loadedModules: performance.getEntriesByType('resource').map((entry) => new URL(entry.name).pathname)
                .filter((path) => path.includes('/src/native-filter')) };
    }, paperSourceFiles);
    assert.deepEqual(Object.fromEntries(Object.entries(served.files).map(([file, value]) => [file, value.hash])), expected,
        `browser fixture did not serve this workspace's source hashes: ${JSON.stringify(served)}`);
    assert.ok(Object.values(served.files).every((value) => value.status === 200), `source fetch failed ${JSON.stringify(served)}`);
    assert.ok(served.loadedModules.some((path) => path.endsWith('/src/native-filter.js')),
        `native-filter module was not loaded by the page ${JSON.stringify(served)}`);
    assert.ok(served.loadedModules.some((path) => path.endsWith('/src/native-filter/desktop-extras.js')),
        `desktop entry module was not loaded by the page ${JSON.stringify(served)}`);
    return { version: JSON.parse(readFileSync(resolve(repo, 'manifest.json'), 'utf8')).version, ...served, expected };
}

test('273 ordinary Select2: search stays above the complete pill bar in both expansion states', async t => {
    await withHost({ ...VIEWPORTS.desktop, width: 1699, height: 935, deviceScaleFactor: 1.5 }, ordinaryToolbarSeed, async cdp => {
        const samples = [];
        await cdp.evalFn(() => {
            // The real Select2 stylesheet lays these host spans out as blocks.
            const style = document.createElement('style');
            style.textContent = '.select2-search--dropdown{display:block;padding:4px}.select2-results{display:block}';
            document.head.append(style);
        });
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown .wbo-dd-filter-bar .wbo-pill-expand-btn'));
        for (let step = 0; step < 3; step++) {
            if (step) await cdp.clickSelector('.select2-dropdown .wbo-pill-expand-btn', { scroll: false });
            await pause(100);
            const sample = await cdp.evalFn(() => {
                const select = document.getElementById('world_editor_select'), inst = jQuery(select).data('select2');
                const root = inst.$dropdown[0].matches('.select2-dropdown') ? inst.$dropdown[0] : inst.$dropdown[0].querySelector('.select2-dropdown');
                const bar = root.querySelector('.wbo-dd-filter-bar'), search = root.querySelector('.select2-search__field');
                const searchWrapper = search.closest('.select2-search--dropdown') || search;
                const all = bar.querySelector('.is-pinned-all'), button = bar.querySelector('.wbo-pill-expand-btn');
                const rect = el => el.getBoundingClientRect().toJSON();
                const area = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
                    * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
                const hit = el => { const r = rect(el), found = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return el === found || el.contains(found); };
                const s = rect(searchWrapper), b = rect(bar), a = rect(all), e = rect(button);
                return { instance: select.id, root: root.className, parentChain: [bar, bar.parentElement, bar.parentElement.parentElement].map(el => el.tagName + '.' + el.className),
                    search: rect(search), searchWrapper: s, bar: b, all: a, button: e,
                    expanded: button.getAttribute('aria-expanded'), buttons: bar.querySelectorAll('.wbo-pill-expand-btn').length,
                    position: getComputedStyle(bar).position, searchAll: area(s, a), searchButton: area(s, e), searchHit: hit(search), buttonHit: hit(button),
                    flow: [searchWrapper, bar.parentElement, bar].map(el => { const cs = getComputedStyle(el); return { display: cs.display, boxSizing: cs.boxSizing,
                        height: cs.height, marginTop: cs.marginTop, marginBottom: cs.marginBottom, padding: cs.padding, border: cs.borderWidth }; }),
                    foldKeys: JSON.stringify(SillyTavern.getContext().extensionSettings.worldbook_organizer.dropdownCollapsed),
                    rows: [...root.querySelectorAll('li[role="option"]')].filter(el => el.getClientRects().length).length };
            });
            samples.push(sample); t.diagnostic(JSON.stringify(sample));
            await cdp.screenshot(`273-ordinary-toolbar-${step}`);
        }
        assert.ok(samples.every(s => s.instance === 'world_editor_select' && s.buttons === 1 && s.searchAll === 0 && s.searchButton === 0
            && s.searchWrapper.bottom <= s.bar.top + .01 && s.searchHit && s.buttonHit), JSON.stringify(samples));
        assert.deepEqual(samples.map(s => s.expanded), ['false', 'true', 'false']);
        assert.ok(samples.every(s => s.foldKeys === samples[0].foldKeys && s.rows === samples[0].rows));
        assert.ok(samples.every(s => Math.abs(s.button.top - samples[0].button.top) <= 1 && s.button.right <= s.bar.right && s.button.top >= s.bar.top));
        const diagnostic = await cdp.evalFn(() => JSON.parse(wboBuildDiagnostic('dev')).dropdownInstances.editor);
        assert.equal(diagnostic.toolbarFrames.length, 4);
        assert.ok(diagnostic.toolbarFrames.every(frame => frame.overlap.searchAll === 0 && frame.overlap.searchButton === 0 && frame.hits.search.self && frame.hits.button.self));
        assert.deepEqual(diagnostic.toolbarFrames.map(frame => frame.expanded), ['false', 'true', 'true', 'false']);
    });
});

test('273 ordinary mobile: scrolling pills cannot paint through pinned all in either view', async t => {
    const privateTheme = process.env.WBO_PRIVATE_THEME_FILE ? JSON.parse(readFileSync(process.env.WBO_PRIVATE_THEME_FILE, 'utf8')) : null;
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 1 }, ordinaryToolbarSeed, async cdp => {
        await cdp.send('Network.setBlockedURLs', { urls: ['https://*'] });
        await cdp.evalFn(theme => {
            const style = document.createElement('style');
            style.textContent = ':root{--SmartThemeBlurTintColor:transparent!important;--SmartThemeBodyColor:rgb(105,109,107)}body{background:#f5f5f5;color:rgb(105,109,107)}'
                + (theme?.custom_css || '') + '#wbo-mp-pills .wbo-pill:not([data-mp-pill="__all__"]){color:#d50000!important;opacity:1!important}';
            document.head.append(style);
        }, privateTheme);
        await waitForCondition(cdp, () => document.getElementById('wbo-mobile-editor-trigger'));
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-pills [data-mp-pill="__all__"]'));
        const samples = [];
        for (const view of ['__all__', 'ordinary-5']) {
            await cdp.evalFn(gid => document.querySelector(`#wbo-mp-pills [data-mp-pill="${gid}"]`).click(), view);
            await pause(100);
            await cdp.evalFn(() => { const rail = document.querySelector('#wbo-mp-pills'); rail.scrollLeft = (rail.scrollWidth - rail.clientWidth) / 2; });
            for (const direction of ['left', 'right', 'end']) {
                if (direction === 'end') {
                    // Stop touch momentum before measuring the independently settable right bound.
                    const point = await cdp.evalFn(() => { const r = document.querySelector('#wbo-mp-pills').getBoundingClientRect(); return { x: r.right - 12, y: r.top + 12 }; });
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
                    await cdp.evalFn(() => { const rail = document.querySelector('#wbo-mp-pills'); rail.scrollLeft = rail.scrollWidth; });
                }
                else {
                    const points = await cdp.evalFn(reverse => {
                        const rail = document.querySelector('#wbo-mp-pills'), r = rail.getBoundingClientRect();
                        const all = rail.querySelector('[data-mp-pill="__all__"]').getBoundingClientRect();
                        const left = Math.max(r.left + 10, all.right + 12), right = r.right - 12;
                        return { start: reverse ? left : right, end: reverse ? right : left, y: r.top + 12 };
                    }, direction === 'right');
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: points.start, y: points.y, id: 1 }] });
                    for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: points.start + (points.end - points.start) * i / 5, y: points.y, id: 1 }] });
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                }
                await pause(250);
                // WHY: Paired pixel captures need one scroll position; inertia otherwise moves the sticky pill between images.
                const stop = await cdp.evalFn(() => { const r = document.querySelector('#wbo-mp-pills').getBoundingClientRect(); return {x:r.right-12,y:r.top+12}; });
                await cdp.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{...stop,id:1}]});
                await cdp.send('Input.dispatchTouchEvent', {type:'touchCancel',touchPoints:[]});
                await cdp.evalFn(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
                const sample = await cdp.evalFn(() => {
                    const rail = document.querySelector('#wbo-mp-pills'), all = rail.querySelector('[data-mp-pill="__all__"]'), cs = getComputedStyle(all), r = all.getBoundingClientRect();
                    return { all: r.toJSON(), rail: rail.getBoundingClientRect().toJSON(), scrollLeft: rail.scrollLeft, max: rail.scrollWidth - rail.clientWidth,
                        background: cs.backgroundColor, image: cs.backgroundImage, opacity: cs.opacity,
                        active: rail.parentElement.querySelector('.is-active').dataset.mpPill, hit: all.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) };
                });
                const otherPillPixels = await scrollingPillPixelsInside(cdp, sample.all, '#wbo-mp-pills > .wbo-pill:not([data-mp-pill="__all__"])');
                samples.push({ view, direction, ...sample, otherPillPixels }); t.diagnostic(JSON.stringify(samples.at(-1)));
                await cdp.screenshot(`273-mobile-all-${view}-${direction}`);
            }
        }
        assert.ok(samples.every(s => s.otherPillPixels === 0 && s.all.left >= s.rail.left - 1 && s.all.right <= s.rail.right + 1 && s.hit && s.active === s.view), JSON.stringify(samples));
        assert.ok(samples.filter(s => s.direction === 'end').every(s => Math.abs(s.scrollLeft - s.max) <= 2));
    }, 'mobile=1');
});

test('273 enhanced ordinary mobile: the separate pill rail clips at pinned all while touching both directions', async t => {
    const privateTheme = process.env.WBO_PRIVATE_THEME_FILE ? JSON.parse(readFileSync(process.env.WBO_PRIVATE_THEME_FILE, 'utf8')) : null;
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 1 }, ordinaryToolbarSeed, async cdp => {
        await cdp.send('Network.setBlockedURLs', { urls: ['https://*'] });
        await cdp.evalFn(async (names, theme) => {
            const style = document.createElement('style'); style.setAttribute('data-gr-dropdown-style', '');
            style.textContent = (theme?.custom_css || '') + '#gr-global-dropdown-container{position:fixed;top:180px;left:23px;width:343px;height:430px;overflow:auto;z-index:30000;background:#f5f5f5;color:#333}.gr-options{overflow:auto;max-height:430px}.gr-option{min-height:36px}#gr-global-dropdown-container .wbo-dd-pill:not(.is-pinned-all){color:#d50000!important}';
            document.head.append(style);
            const root = document.createElement('div'); root.id = 'gr-global-dropdown-container'; root.className = 'gr-container-enhanced'; root.dataset.wboSourceRole = 'editor';
            root.innerHTML = '<div class="gr-options"><div class="gr-search-box"><input class="gr-search-input" type="search" placeholder="搜索世界书"></div><div class="gr-options-container"></div></div>';
            names.forEach((name, i) => { const row = document.createElement('div'); row.className = 'gr-option'; row.dataset.value = String(i); row.textContent = name; root.querySelector('.gr-options-container').append(row); });
            document.body.append(root);
            const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js'); native.enhanceCustomDropdownPopover(root);
        }, Object.keys(ordinaryToolbarSeed.worldbooks), privateTheme);
        await waitForCondition(cdp, () => document.querySelector('[data-wbo-popover-role="editor"] .wbo-dd-pill-scroll'));
        for (const view of ['__all__', 'ordinary-5']) {
            await cdp.evalFn(gid => document.querySelector(`.wbo-pop-filter-bar [data-wbo-pill="${gid}"]`).click(), view);
            await pause(400);
            for (const reverse of [false, true]) {
                await cdp.evalFn(() => { const rail = document.querySelector('.wbo-pop-filter-bar .wbo-dd-pill-scroll'); rail.scrollLeft = (rail.scrollWidth - rail.clientWidth) / 2; });
                const point = await cdp.evalFn(reverse => { const r = document.querySelector('.wbo-pop-filter-bar .wbo-dd-pill-scroll').getBoundingClientRect(); return { from: reverse ? r.left + 12 : r.right - 12, to: reverse ? r.right - 12 : r.left + 12, y: r.top + 11 }; }, reverse);
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.from, y: point.y, id: 1 }] });
                for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.from + (point.to - point.from) * i / 5, y: point.y, id: 1 }] });
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                // WHY: Stop fling inertia before paired pixel captures; a valid reverse swipe can otherwise reach zero between samples.
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.to, y: point.y, id: 1 }] });
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
                await cdp.evalFn(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
                const sample = await cdp.evalFn(() => {
                    const root = document.getElementById('gr-global-dropdown-container'), rail = root.querySelector('.wbo-dd-pill-scroll'), all = root.querySelector('.is-pinned-all');
                    const r = rail.getBoundingClientRect(), a = all.getBoundingClientRect(), cs = getComputedStyle(rail);
                    return { role: root.dataset.wboPopoverRole, active: root._wboPopState.getActivePillId(), rail: r.toJSON(), all: a.toJSON(), scrollLeft: rail.scrollLeft, max: rail.scrollWidth - rail.clientWidth,
                        overflow: cs.overflowX, contain: cs.contain, hit: all.contains(document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2)) };
                });
                const otherPillPixels = await scrollingPillPixelsInside(cdp, sample.all, '.wbo-pop-filter-bar .wbo-dd-pill-scroll > .wbo-dd-pill');
                t.diagnostic(JSON.stringify({ view, reverse, ...sample, otherPillPixels }));
                assert.ok(sample.role === 'editor' && sample.active === view && sample.hit && sample.max > 0 && sample.scrollLeft > 0 && sample.rail.left >= sample.all.right && /paint/.test(sample.contain) && otherPillPixels === 0);
                await cdp.screenshot(`273-enhanced-ordinary-${view}-${reverse}`);
            }
        }
        const end = await cdp.evalFn(() => { const rail = document.querySelector('.wbo-pop-filter-bar .wbo-dd-pill-scroll'); rail.scrollLeft = rail.scrollWidth; return [rail.scrollLeft, rail.scrollWidth - rail.clientWidth]; });
        assert.ok(Math.abs(end[0] - end[1]) <= 2);
    }, 'mobile=1');
});

test('273 transparent tint: ordinary and global headings use the effective panel with readable normal text', async t => {
    const privateTheme = process.env.WBO_PRIVATE_THEME_FILE ? JSON.parse(readFileSync(process.env.WBO_PRIVATE_THEME_FILE, 'utf8')) : null;
    const samples = [];
    await withHost(VIEWPORTS.desktop, ordinaryToolbarSeed, async cdp => {
        await cdp.send('Network.setBlockedURLs', { urls: ['https://*'] });
        await cdp.evalFn(theme => {
            const style = document.createElement('style');
            style.textContent = '.select2-search--dropdown,.select2-results{display:block}.select2-results__group{color:inherit}.select2-dropdown{background:#f5f5f5;color:rgb(105,109,107)}'
                + ':root{--SmartThemeBodyColor:rgb(105,109,107);--SmartThemeBlurTintColor:transparent!important}body{color:rgb(105,109,107);background:#f5f5f5}'
                + (theme?.custom_css || '');
            document.head.append(style);
        }, privateTheme);
        for (const role of ['editor', 'primaryGlobal', 'foreignGlobal']) {
            await cdp.evalFn((role, names) => {
                jQuery('#world_editor_select').select2('close'); jQuery('#world_info').select2('close');
                document.getElementById('short-theme-foreign')?.remove();
                if (role !== 'foreignGlobal') { jQuery(role === 'editor' ? '#world_editor_select' : '#world_info').select2('open'); return; }
                const root = document.createElement('div'); root.id = 'short-theme-foreign'; root.className = 'probe-wi-global-selector-dropdown';
                root.style.cssText = 'position:fixed;left:40px;top:170px;width:380px;max-height:520px;z-index:30000;background:#f5f5f5;color:rgb(105,109,107);display:flex;flex-direction:column';
                root.innerHTML = '<div><input class="probe-wi-global-selector-search" type="search" placeholder="搜索世界书"></div><div class="probe-wi-global-selector-options" style="overflow:auto"></div>';
                names.forEach((name, i) => { const row = document.createElement('div'); row.className = 'probe-wi-global-selector-option'; row.dataset.value = String(i); row.textContent = name; root.lastElementChild.append(row); });
                document.body.append(root); document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            }, role, Object.keys(ordinaryToolbarSeed.worldbooks));
            const rootSelector = role === 'foreignGlobal' ? '#short-theme-foreign' : '.select2-dropdown';
            const headSelector = rootSelector + ' .wbo-dd-group-head[data-wbo-dd-group="ordinary-0"]';
            await waitForCondition(cdp, () => document.querySelector('.wbo-dd-group-head[data-wbo-dd-group="ordinary-0"]'));
            await cdp.evalFn(selector => {
                const head = document.querySelector(selector);
                if (head.getAttribute('aria-expanded') !== 'true') head.click();
            }, headSelector);
            for (const state of ['expanded', 'hover', 'collapsed']) {
                if (state === 'hover') {
                    const point = await cdp.evalFn(selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, headSelector);
                    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
                } else {
                    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
                    if (state === 'collapsed') await cdp.evalFn(selector => document.querySelector(selector).click(), headSelector);
                }
                await pause(180);
                const sample = await cdp.evalFn((rootSelector, headSelector) => {
                    const root = document.querySelector(rootSelector), head = document.querySelector(headSelector);
                    const rgba = color => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1; const context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data].map((x, i) => i === 3 ? x / 255 : x); };
                    const blend = (a, b) => { const alpha = a[3] + b[3] * (1 - a[3]); return [...a.slice(0, 3).map((x, i) => alpha ? (x * a[3] + b[i] * b[3] * (1 - a[3])) / alpha : 0), alpha]; };
                    const luminance = c => c.slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
                    const read = el => {
                        const style = getComputedStyle(el); let background = [0, 0, 0, 0], opacity = 1;
                        const sources = [];
                        for (let node = el; node; node = node.parentElement) {
                            const cs = getComputedStyle(node); opacity *= Number(cs.opacity);
                            if (background[3] < 1) { sources.push({ node: node.tagName + '.' + node.className, background: cs.backgroundColor }); background = blend(background, rgba(cs.backgroundColor)); }
                            if (node === root) break;
                        }
                        const foreground = rgba(style.color); foreground[3] *= opacity;
                        const painted = blend(foreground, background), a = luminance(painted), b = luminance(background);
                        return { foreground: style.color, background: style.backgroundColor, effective: background, opacity, sources,
                            contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05), size: style.fontSize, weight: style.fontWeight };
                    };
                    const book = [...root.querySelectorAll('.wbo-s2-title,[data-wbo-foreign-title]')].find(el => el.getClientRects().length);
                    const icon = head.querySelector('[data-wbo-fold-icon]');
                    return { head: read(head), book: book ? read(book) : null, expanded: head.getAttribute('aria-expanded'),
                        icon: icon ? { color: getComputedStyle(icon).borderRightColor, width: icon.getBoundingClientRect().width } : null,
                        base: getComputedStyle(root).getPropertyValue('--wbo-dropdown-base') };
                }, rootSelector, headSelector);
                samples.push({ role, state, ...sample }); t.diagnostic(JSON.stringify(samples.at(-1)));
                await cdp.screenshot(`273-short-theme-${role}-${state}`);
            }
        }
        await cdp.evalFn(() => {
            document.getElementById('short-theme-foreign')?.remove();
            jQuery('#world_editor_select').select2('open');
        });
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown .wbo-dd-group-head[data-wbo-dd-group="ordinary-0"]'));
        const hot = [];
        for (const variant of ['dark', 'gradient']) {
            const expectedImage = await cdp.evalFn(variant => {
                const root = document.querySelector('.select2-dropdown'), head = root.querySelector('.wbo-dd-group-head[data-wbo-dd-group="ordinary-0"]');
                root.style.setProperty('background-color', 'rgb(31,34,41)', 'important');
                root.style.setProperty('color', 'rgb(238,238,238)', 'important');
                head.style.backgroundImage = variant === 'gradient' ? 'linear-gradient(rgb(31,34,41),rgb(45,49,58))' : 'none';
                document.documentElement.style.setProperty('--SmartThemeBlurTintColor', '#1f2229', 'important');
                document.documentElement.style.setProperty('--SmartThemeBodyColor', '#eeeeee', 'important');
                document.documentElement.classList.toggle('short-theme-gradient', variant === 'gradient');
                return getComputedStyle(head).backgroundImage;
            }, variant);
            for (const expanded of [true, false, true]) {
                await cdp.evalFn(expanded => { const head = document.querySelector('.select2-dropdown .wbo-dd-group-head[data-wbo-dd-group="ordinary-0"]'); if (head.getAttribute('aria-expanded') !== String(expanded)) head.click(); }, expanded);
                await pause(150);
                const frame = await cdp.evalFn(async () => {
                    const root = document.querySelector('.select2-dropdown'), head = root.querySelector('.wbo-dd-group-head[data-wbo-dd-group="ordinary-0"]');
                    const paint = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter/bar-mount.js');
                    const rows = [...head.closest('.select2-results__option--group').querySelectorAll('li[role="option"]')];
                    return { instance: root.dataset.wboDdInstance, expanded: head.getAttribute('aria-expanded'), image: getComputedStyle(head).backgroundImage,
                        paint: paint.readDropdownBackground(root, head), rowsTotal: rows.length, rowsVisible: rows.filter(el => el.getClientRects().length).length };
                });
                hot.push({ variant, ...frame }); t.diagnostic(JSON.stringify(hot.at(-1)));
                assert.equal(frame.image, expectedImage);
                assert.ok(frame.paint.contrast >= 4.5 && frame.rowsTotal > 0 && frame.rowsVisible === (expanded ? frame.rowsTotal : 0));
            }
            await cdp.screenshot(`273-short-theme-hot-${variant}`);
        }
        assert.equal(new Set(hot.map(frame => frame.instance)).size, 1);
    });
    assert.ok(samples.every(s => s.head.contrast >= 4.5 && (!s.book || s.book.contrast >= 4.5) && s.icon?.width > 0), JSON.stringify(samples));
    assert.ok(samples.filter(s => s.state !== 'hover' && s.book).every(s => s.head.effective.slice(0, 3).every((value, i) => Math.abs(value - s.book.effective[i]) <= 1)),
        'ordinary theme headings must use their current list surface, not an opaque transparent tint');
});

test('263 T2: shared group headings follow the current dropdown surface in every theme', async (t) => {
    const names = Array.from({ length: 10 }, (_, i) => `T2主题书${i}`);
    const seed = {
        characters: [], selected_world_info: ['T2主题书0'],
        worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
        pluginSettings: { autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 't2-a', name: 'T2分组甲' }, { id: 't2-b', name: 'T2分组乙' }],
            assignments: Object.fromEntries(names.map((name, i) => [name, i < 6 ? 't2-a' : 't2-b'])),
            foreignDropdownBar: true, pinnedBooks: [], globalHiddenGroupIds: [], editorHiddenGroupIds: [] },
    };
    const variants = {
        purple: { shell: 'rgb(236,236,234)', row: 'rgb(246,246,248)', ink: 'rgb(69,68,81)', body: '#f1eef7', tint: 'transparent' },
        light: { shell: '#ffffff', row: '#ffffff', ink: 'rgb(34,34,34)', body: '#ffffff', tint: 'rgba(255,255,255,0.4)' },
        dark: { shell: 'rgb(31,34,41)', row: 'rgb(31,34,41)', ink: 'rgb(238,238,238)', body: '#16181a', tint: 'rgba(22,24,26,0.9)' },
        gradient: { shell: 'linear-gradient(rgb(31,34,41),rgb(45,49,58))', row: 'transparent', ink: 'rgb(238,238,238)', body: '#16181a', tint: 'rgba(22,24,26,0.9)' },
        transparent: { shell: 'rgba(0,0,0,0)', row: 'rgba(0,0,0,0)', ink: 'rgb(238,238,238)', body: 'rgb(42,60,58)', tint: 'transparent', foreignTint: 'rgb(37,55,53)' },
    };
    const cssFor = (v) => `
        :root{--SmartThemeBodyColor:${v.ink};--SmartThemeBlurTintColor:${v.tint}!important}
        html,body{background:${v.body}!important;color:${v.ink}}
        .select2-dropdown,.select2-container--open .select2-dropdown{background-color:${v.shell}!important;background-image:${v.shell.includes('gradient') ? v.shell : 'none'}!important;color:${v.ink}!important}
        .select2-results__option{background-color:${v.row}!important;color:${v.ink}!important}
        .select2-search__field{background:#fff!important;color:${v.ink}!important}
        #WorldInfo{background:${v.body}!important;color:${v.ink}!important}
        #t2-foreign{--SmartThemeChatTintColor:${v.foreignTint ?? 'transparent'};background:${v.shell}!important;background-image:${v.shell.includes('gradient') ? v.shell : 'none'}!important;color:${v.ink}!important}
        #t2-foreign [class*="-wi-global-selector-option"]{background-color:${v.row}!important;color:${v.ink}!important}
    `;
    const measure = (role) => {
        const root = role === 'foreign' ? document.getElementById('t2-foreign')
            : document.querySelector(`.select2-dropdown[data-wbo-instance-role="${role}"]`);
        const head = root?.querySelector('.wbo-dd-group-head[data-wbo-dd-group="t2-a"]');
        const rows = [...(root?.querySelectorAll('li[role="option"], [class*="-wi-global-selector-option"]') || [])];
        const color = (input) => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d'); x.fillStyle = input; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].map((v, i) => i === 3 ? v / 255 : v); };
        const blend = (a, b) => { const al = a[3] + b[3] * (1 - a[3]); return [...a.slice(0, 3).map((v, i) => al ? (v * a[3] + b[i] * b[3] * (1 - a[3])) / al : 0), al]; };
        const lum = (c) => c.slice(0, 3).map((v) => v / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
        const paint = (el) => {
            let bg = [0, 0, 0, 0]; const sources = [];
            for (let node = el; node; node = node.parentElement) {
                const cs = getComputedStyle(node);
                if (bg[3] < 1) { sources.push({ node: node.tagName + '.' + node.className, background: cs.backgroundColor }); bg = blend(bg, color(cs.backgroundColor)); }
                // Transparent dropdowns reveal their host page/drawer backing.
                if (bg[3] >= 1 || node === document.documentElement) break;
            }
            const fg = color(getComputedStyle(el).color); const painted = blend(fg, bg);
            let visibleImage = null;
            for (let node = el; node; node = node.parentElement) {
                const style = getComputedStyle(node);
                if (style.backgroundImage !== 'none') {
                    visibleImage = { node: node.tagName + '.' + node.className, image: style.backgroundImage };
                    break;
                }
                if (color(style.backgroundColor)[3] >= 1 || node === root) break;
            }
            const a = lum(painted), b = lum(bg);
            return { color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor, image: getComputedStyle(el).backgroundImage,
                visibleImage, bg, contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
        };
        const row = rows.find((el) => el.getClientRects().length);
        const icon = head?.querySelector('[data-wbo-fold-icon]');
        const headRect = head?.getBoundingClientRect();
        if (head) head.dataset.wboTestPixelHead = role;
        return {
            head: head ? paint(head) : null, row: row ? paint(row) : null,
            headSelector: head ? `[data-wbo-test-pixel-head="${role}"]` : null,
            headRect: headRect ? { width: headRect.width, height: headRect.height } : null,
            base: root ? getComputedStyle(root).getPropertyValue('--wbo-dropdown-base') : null,
            ink: root ? getComputedStyle(root).getPropertyValue('--wbo-dropdown-ink') : null,
            surfaceSource: root?._wboDropdownSurfaceSource || null,
            arrow: icon ? getComputedStyle(icon).borderRightColor : head ? getComputedStyle(head, '::before').borderRightColor : null,
            expanded: head?.getAttribute('aria-expanded'), rowsTotal: rows.length,
            rowsVisible: rows.filter((el) => el.getClientRects().length).length,
        };
    };
    const openRole = async (cdp, role) => {
        if (role === 'foreign') {
            await cdp.evalFn((list) => {
                document.getElementById('t2-foreign')?.remove();
                jQuery('#world_editor_select,#world_info').select2('close');
                const root = document.createElement('div'); root.id = 't2-foreign'; root.className = 't2-wi-global-selector-dropdown';
                root.style.cssText = 'position:fixed;left:40px;top:170px;width:400px;max-height:520px;z-index:30000;display:flex;flex-direction:column';
                root.innerHTML = '<div><input class="t2-wi-global-selector-search" type="search" placeholder="search"></div><div class="t2-wi-global-selector-options" style="overflow:auto"></div>';
                list.forEach((name, i) => { const row = document.createElement('div'); row.className = 't2-wi-global-selector-option'; row.dataset.value = String(i); row.textContent = name; root.lastElementChild.append(row); });
                document.body.append(root);
                // Match the host's semantic trigger and primary press so its first-open observer is armed.
                let trigger = document.getElementById('t2-foreign-trigger');
                if (!trigger) {
                    trigger = document.createElement('button'); trigger.id = 't2-foreign-trigger';
                    trigger.className = 't2-wi-global-selector-display'; document.body.append(trigger);
                }
                trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0 }));
            }, names);
        } else {
            await cdp.evalFn((r) => { jQuery('#world_editor_select,#world_info').select2('close'); jQuery(r === 'editor' ? '#world_editor_select' : '#world_info').select2('open'); }, role);
        }
        for (let attempt = 0; attempt < 50; attempt++) {
            const ready = await cdp.evalFn((r) => Boolean((r === 'foreign' ? document.getElementById('t2-foreign')
                : document.querySelector(`.select2-dropdown[data-wbo-instance-role="${r}"]`))?.querySelector('.wbo-dd-group-head[data-wbo-dd-group="t2-a"]')), role);
            if (ready) break;
            await pause(60);
        }
        await pause(220);
    };
    const results = [];
    await withHost(VIEWPORTS.desktop, seed, async (cdp) => {
        for (const [variant, value] of Object.entries(variants)) {
            await cdp.evalFn((css) => {
                document.getElementById('t2-theme')?.remove();
                const style = document.createElement('style'); style.id = 't2-theme'; style.textContent = css; document.head.append(style);
            }, cssFor(value));
            for (const role of ['editor', 'primaryGlobal', 'foreign']) {
                await openRole(cdp, role);
                const before = await cdp.evalFn(measure, role);
                const headingPixel = before.headRect ? await screenshotPixelEvidence(cdp, before.headSelector, {
                    x: Math.max(0, before.headRect.width - 12), y: Math.max(3, (before.headRect.height - 8) / 2), width: 8, height: 8,
                }) : { found: false, commonPixels: [] };
                t.diagnostic(JSON.stringify({ variant, role, before }));
                assert.ok(before.head, `${variant}/${role}: heading missing`);
                assert.ok(before.head.contrast >= 4.5, `${variant}/${role}: heading contrast ${before.head.contrast}`);
                assert.ok(before.arrow && before.arrow !== 'rgba(0, 0, 0, 0)', `${variant}/${role}: arrow colour missing`);
                if (['purple', 'light', 'dark'].includes(variant)) {
                    assert.ok(Math.abs(before.head.bg[0] - before.row.bg[0]) <= 1
                        && Math.abs(before.head.bg[1] - before.row.bg[1]) <= 1
                        && Math.abs(before.head.bg[2] - before.row.bg[2]) <= 1,
                    `${variant}/${role}: heading ${JSON.stringify(before.head.bg)} vs row ${JSON.stringify(before.row.bg)}`);
                }
                if (variant === 'gradient') assert.match(before.head.visibleImage?.image || '', /gradient/i,
                    `${variant}/${role}: no gradient reaches the rendered heading surface ${JSON.stringify(before.head)}`);
                if (variant === 'transparent') {
                    assert.equal(before.head.background, 'rgba(0, 0, 0, 0)', `${variant}/${role}: preserve the host's transparent heading`);
                    if (role === 'foreign') {
                        // The foreign results use the theme's declared fallback tint when the shell,
                        // list and rows provide no backing. It differs from the page behind the picker.
                        const expected = value.foreignTint.match(/\d+/g).join(',');
                        assert.equal(before.head.bg[3], 1);
                        assert.ok(headingPixel.found && headingPixel.commonPixels[0]?.rgb === expected,
                            'foreign heading must reveal the effective results paint ' + JSON.stringify({ expected, headingPixel }));
                    } else {
                        const savedVisibility = await cdp.evalFn((r) => {
                            const root = r === 'foreign' ? document.getElementById('t2-foreign')
                                : document.querySelector(`.select2-dropdown[data-wbo-instance-role="${r}"]`);
                            const previous = [root.style.getPropertyValue('visibility'), root.style.getPropertyPriority('visibility')];
                            root.style.setProperty('visibility', 'hidden', 'important');
                            return previous;
                        }, role);
                        const hostPixel = await screenshotPixelEvidence(cdp, before.headSelector, {
                            x: Math.max(0, before.headRect.width - 12), y: Math.max(3, (before.headRect.height - 8) / 2), width: 8, height: 8,
                        });
                        await cdp.evalFn((r, saved) => {
                            const root = r === 'foreign' ? document.getElementById('t2-foreign')
                                : document.querySelector(`.select2-dropdown[data-wbo-instance-role="${r}"]`);
                            if (saved[0]) root.style.setProperty('visibility', saved[0], saved[1]);
                            else root.style.removeProperty('visibility');
                        }, role, savedVisibility);
                        assert.equal(headingPixel.commonPixels[0]?.rgb, hostPixel.commonPixels[0]?.rgb,
                            `${variant}/${role}: transparent heading must reveal the exact host pixel ${JSON.stringify({ headingPixel, hostPixel })}`);
                    }
                }
                await cdp.evalFn((r) => {
                    const root = r === 'foreign' ? document.getElementById('t2-foreign') : document.querySelector(`.select2-dropdown[data-wbo-instance-role="${r}"]`);
                    root.querySelector('.wbo-dd-group-head[data-wbo-dd-group="t2-a"]').click();
                }, role);
                await pause(180);
                const collapsed = await cdp.evalFn(measure, role);
                await cdp.evalFn((r) => {
                    const root = r === 'foreign' ? document.getElementById('t2-foreign') : document.querySelector(`.select2-dropdown[data-wbo-instance-role="${r}"]`);
                    root.querySelector('.wbo-dd-group-head[data-wbo-dd-group="t2-a"]').click();
                }, role);
                await pause(180);
                const restored = await cdp.evalFn(measure, role);
                assert.ok(collapsed.rowsVisible < before.rowsVisible, `${variant}/${role}: fold left ${collapsed.rowsVisible}/${before.rowsVisible} rows`);
                assert.equal(restored.rowsVisible, before.rowsVisible, `${variant}/${role}: unfold restored ${restored.rowsVisible}/${before.rowsVisible}`);
                assert.equal(restored.head.background, before.head.background, `${variant}/${role}: heading paint drifted after fold`);
                results.push({ variant, role });
                t.diagnostic(JSON.stringify({ variant, role, base: before.base, ink: before.ink, headBg: before.head.background, headColor: before.head.color,
                    contrast: Number(before.head.contrast.toFixed(2)), rowBg: before.row.background, image: before.head.image.slice(0, 60), source: before.surfaceSource }));
            }
            if (variant === 'purple') {
                await openRole(cdp, 'editor');
                await cdp.evalFn((css) => { document.getElementById('t2-theme').textContent = css; }, cssFor(variants.dark));
                await pause(260);
                const hot = await cdp.evalFn(measure, 'editor');
                assert.ok(Math.abs(hot.head.bg[0] - 31) <= 1 && Math.abs(hot.head.bg[1] - 34) <= 1 && Math.abs(hot.head.bg[2] - 41) <= 1,
                    `hot theme switch kept stale heading ${JSON.stringify(hot.head.bg)}`);
                assert.ok(hot.head.contrast >= 4.5, `hot theme contrast ${hot.head.contrast}`);
                t.diagnostic(JSON.stringify({ hot: 'purple->dark', headBg: hot.head.background, headColor: hot.head.color, contrast: Number(hot.head.contrast.toFixed(2)) }));
                await cdp.evalFn((css) => { document.getElementById('t2-theme').textContent = css; }, cssFor(variants.purple));
            }
        }
        await cdp.screenshot('263-t2-themes');
    });
    assert.equal(results.length, 15);
});

test('T2-M mobile ordinary section headings follow the host theme surface', async (t) => {
    const names = Array.from({ length: 9 }, (_, i) => `T2M书${i}`);
    const seed = {
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
        pluginSettings: { autoScanNewCharacters: false, showNativeOptgroups: true, outsideDropdownFollowHostTheme: true,
            groups: [{ id: 't2m-a', name: 'T2M分组甲' }, { id: 't2m-b', name: 'T2M分组乙' }],
            assignments: Object.fromEntries(names.map((name, i) => [name, i < 6 ? 't2m-a' : 't2m-b'])),
            pinnedBooks: [], globalHiddenGroupIds: [], editorHiddenGroupIds: [] },
    };
    const variants = {
        purple: { panel: 'rgb(244,244,241)', row: 'rgb(246,246,248)', ink: 'rgb(69,68,81)', body: '#f1eef7' },
        light: { panel: '#ffffff', row: '#ffffff', ink: 'rgb(34,34,34)', body: '#ffffff' },
        theme151: { panel: '#ffffff', row: '#ffffff', ink: 'rgb(146,143,144)', body: '#ffffff' },
        dark: { panel: 'rgb(35,38,47)', row: 'rgb(31,34,41)', ink: 'rgb(238,238,238)', body: '#16181a' },
        gradient: { panel: 'linear-gradient(rgb(31,34,41),rgb(45,49,58))', row: 'transparent', ink: 'rgb(238,238,238)', body: '#16181a' },
        transparent: { panel: 'rgba(0,0,0,0)', row: 'rgba(0,0,0,0)', ink: 'rgb(238,238,238)', body: 'rgb(42,60,58)' },
    };
    const cssFor = (v) => `
        :root{--SmartThemeBodyColor:${v.ink};--SmartThemeBlurTintColor:transparent!important}
        html,body{background:${v.body}!important;color:${v.ink}}
        #WorldInfo{background:${v.body}!important;color:${v.ink}!important}
        .select2-dropdown{background-color:${v.panel.includes('gradient') ? 'transparent' : v.panel}!important;background-image:${v.panel.includes('gradient') ? v.panel : 'none'}!important;color:${v.ink}!important}
        .select2-results__options{background-color:transparent!important;background-image:none!important}
        .select2-results__option:not(.select2-results__option--group){background-color:${v.row}!important;color:${v.ink}!important}
        .wbo-mp-popover[data-wbo-palette="host"]{background-color:${v.panel}!important;background-image:${v.panel.includes('gradient') ? v.panel : 'none'}!important;color:${v.ink}!important}
        #wbo-mp-list .wbo-mp-row{background-color:${v.row}!important;color:${v.ink}!important}
        #wbo-mp-list .wbo-mp-sec:first-child .wbo-mp-row{background-color:${v.row}!important}
    `;
    const measure = () => {
        const popover = document.querySelector('.wbo-mp-popover');
        const head = [...document.querySelectorAll('#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle]')].find((el) => el.getClientRects().length);
        const section = head?.closest('.wbo-mp-sec');
        const rows = [...(section?.querySelectorAll('.wbo-mp-row') || [])];
        const row = rows.find((el) => el.getClientRects().length);
        const color = (input) => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d'); x.fillStyle = input; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].map((v, i) => i === 3 ? v / 255 : v); };
        const blend = (a, b) => { const al = a[3] + b[3] * (1 - a[3]); return [...a.slice(0, 3).map((v, i) => al ? (v * a[3] + b[i] * b[3] * (1 - a[3])) / al : 0), al]; };
        const lum = (c) => c.slice(0, 3).map((v) => v / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
    const visibleImage = (el, root) => {
        for (let node = el; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.backgroundImage !== 'none') return { node: node.tagName + '.' + node.className, image: style.backgroundImage };
            if (color(style.backgroundColor)[3] >= 1 || node === root) break;
        }
        return null;
    };
    const paint = (el, root) => {
            let bg = [0, 0, 0, 0]; const sources = [];
            for (let node = el; node; node = node.parentElement) {
                const cs = getComputedStyle(node);
                if (bg[3] < 1) { sources.push({ node: node.tagName + '.' + node.className, background: cs.backgroundColor }); bg = blend(bg, color(cs.backgroundColor)); }
                // A transparent popover draws the page behind it; include that layer in
                // the contrast estimate rather than treating transparent black as paint.
                if (bg[3] >= 1) break;
            }
            const fg = color(getComputedStyle(el).color); const painted = blend(fg, bg);
            const a = lum(painted), b = lum(bg);
            return { color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor, image: getComputedStyle(el).backgroundImage,
            visibleImage: visibleImage(el, root), bg, contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
        };
        const chevron = head?.querySelector('.wbo-chevron');
        const headRect = head?.getBoundingClientRect();
        return {
            popover: popover ? paint(popover, popover) : null,
            head: head ? paint(head, popover) : null, row: row ? paint(row, popover) : null,
            bookText: row?.querySelector('.wbo-mp-row-title') ? paint(row.querySelector('.wbo-mp-row-title'), popover) : null,
            headSelector: head ? `#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle="${head.dataset.mpToggle}"]` : null,
            headRect: headRect ? { width: headRect.width, height: headRect.height } : null,
            headGid: head?.dataset.mpToggle || null, staticFirst: !document.querySelector('#wbo-mp-list .wbo-mp-sec-head')?.dataset.mpToggle,
            chevron: chevron ? getComputedStyle(chevron).color : null,
            boxShadow: head ? getComputedStyle(head).boxShadow : null,
            base: popover ? getComputedStyle(popover).getPropertyValue('--wbo-dropdown-base') : '',
            ink: popover ? getComputedStyle(popover).getPropertyValue('--wbo-dropdown-ink') : '',
            source: popover?._wboDropdownSurfaceSource || null, palette: popover?.dataset.wboPalette || '',
            hasRefresh: Boolean(popover?._wboRefreshSurface),
            rowsTotal: rows.length, rowsVisible: rows.filter((el) => el.getClientRects().length).length,
        };
    };
    const results = [];
    await withHost(VIEWPORTS.mobile, seed, async (cdp) => {
        const sources = await assertCurrentPaperSources(cdp);
        for (const [variant, value] of Object.entries(variants)) {
            await cdp.evalFn((css) => {
                document.getElementById('t2m-theme')?.remove();
                const style = document.createElement('style'); style.id = 't2m-theme'; style.textContent = css; document.head.append(style);
            }, cssFor(value));
            await cdp.clickSelector('#wbo-mobile-editor-trigger');
            await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle]'));
            await pause(250);
            const before = await cdp.evalFn(measure);
            const headPixels = before.headRect ? await screenshotPixelEvidence(cdp, before.headSelector, {
                x: Math.max(0, before.headRect.width - 12), y: Math.max(3, (before.headRect.height - 8) / 2), width: 8, height: 8,
            }) : { found: false, commonPixels: [] };
            t.diagnostic(JSON.stringify({ variant, loadedVersion: sources.version,
                loadedHashes: Object.fromEntries(Object.entries(sources.files).map(([file, item]) => [file, item.hash])),
                head: before.head, row: before.row, bookText: before.bookText,
                popover: before.popover, headPixels, palette: before.palette, ink: before.ink, base: before.base, source: before.source }));
            assert.ok(before.head, `${variant}: mobile collapsible heading missing`);
            assert.ok(before.head.contrast >= 4.5, `${variant}: heading contrast ${before.head.contrast}`);
            assert.ok(before.bookText?.contrast >= 4.5, `${variant}: ordinary book text contrast ${before.bookText?.contrast}`);
            assert.ok(before.chevron, `${variant}: chevron missing`);
            if (['purple', 'light', 'dark'].includes(variant)) {
                assert.ok(before.popover?.bg[3] >= .99 && before.head.bg.slice(0, 3).every((channel, i) => Math.abs(channel - before.popover.bg[i]) <= 1),
                    `${variant}: heading does not use its host shell surface ${JSON.stringify({ head: before.head.bg, shell: before.popover?.bg, row: before.row.bg })}`);
                const shellPixel = before.popover.bg.slice(0, 3).map(Math.round).join(',');
                assert.ok(headPixels.found && headPixels.commonPixels.some(pixel => pixel.rgb === shellPixel),
                    `${variant}: rendered heading pixel differs from host shell ${JSON.stringify({ shellPixel, headPixels })}`);
            }
            if (variant === 'gradient') assert.match(before.head.visibleImage?.image || '', /gradient/i,
                `${variant}: no gradient reaches the rendered heading ${JSON.stringify(before.head)}`);
            if (variant === 'transparent') {
                assert.equal(before.head.background, 'rgba(0, 0, 0, 0)', 'host-transparent heading should stay transparent');
                const savedVisibility = await cdp.evalFn(() => {
                    const root = document.querySelector('.wbo-mp-popover');
                    const previous = [root.style.getPropertyValue('visibility'), root.style.getPropertyPriority('visibility')];
                    root.style.setProperty('visibility', 'hidden', 'important');
                    return previous;
                });
                const hostPixels = await screenshotPixelEvidence(cdp, before.headSelector, {
                    x: Math.max(0, before.headRect.width - 12), y: Math.max(3, (before.headRect.height - 8) / 2), width: 8, height: 8,
                });
                await cdp.evalFn((saved) => {
                    const root = document.querySelector('.wbo-mp-popover');
                    if (saved[0]) root.style.setProperty('visibility', saved[0], saved[1]);
                    else root.style.removeProperty('visibility');
                }, savedVisibility);
                assert.equal(headPixels.commonPixels[0]?.rgb, hostPixels.commonPixels[0]?.rgb,
                    `transparent heading must reveal the exact host pixel ${JSON.stringify({ headPixels, hostPixels })}`);
            }
            await cdp.evalFn((gid) => document.querySelector(`#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle="${gid}"]`), before.headGid);
            await cdp.evalFn((gid) => document.querySelector(`#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle="${gid}"]`).click(), before.headGid);
            await pause(180);
            const collapsed = await cdp.evalFn(measure);
            await cdp.evalFn((gid) => document.querySelector(`#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle="${gid}"]`).click(), before.headGid);
            await pause(180);
            const restored = await cdp.evalFn(measure);
            assert.ok(collapsed.rowsVisible < before.rowsVisible, `${variant}: fold left ${collapsed.rowsVisible}/${before.rowsVisible}`);
            assert.equal(restored.rowsVisible, before.rowsTotal, `${variant}: unfold restored ${restored.rowsVisible}/${before.rowsTotal}`);
            assert.equal(restored.head.background, before.head.background, `${variant}: heading paint drifted after fold`);
            results.push({ variant, gid: before.headGid });
            t.diagnostic(JSON.stringify({ variant, gid: before.headGid, headBg: before.head.background, headColor: before.head.color,
                rowBg: before.row.background, bookTextColor: before.bookText?.color,
                contrast: Number(before.head.contrast.toFixed(2)), bookTextContrast: Number(before.bookText?.contrast.toFixed(2)),
                chevron: before.chevron, image: before.head.image.slice(0, 50) }));
            await cdp.screenshot(`T2M-mobile-${variant}`);
            await cdp.evalFn(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
            await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
            if (variant === 'theme151') {
                const snapshot = await cdp.evalFn(() => JSON.parse(wboBuildDiagnostic('dev')).dropdownInstances.editor.lastOpenSnapshot);
                assert.ok(snapshot.bookText, 'mobile diagnostic must include normal book text paint');
                assert.ok(snapshot.bookText.paint.contrast >= 4.5,
                    `mobile diagnostic book-text contrast ${snapshot.bookText.paint.contrast}`);
                t.diagnostic(JSON.stringify({ mobileSnapshotBookText: snapshot.bookText }));
            }
        }
    }, 'mobile=1');
    assert.equal(results.length, 6);
});

test('263 paper theme: primary and cloned global bars and rows paint the host texture', async (t) => {
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, paperThemeSeed, async (cdp) => {
        t.diagnostic(JSON.stringify({ runtime: await assertCurrentPaperSources(cdp) }));
        await cdp.evalFn((css) => {
            const style = document.createElement('style'); style.id = 'paper-theme-fixture'; style.textContent = css; document.head.append(style);
            document.body.classList.add('paper-surface-paper'); document.body.classList.remove('paper-surface-plain');
        }, paperThemeCss);
        await cdp.evalFn(() => { if (!jQuery('#world_info').data('select2')) jQuery('#world_info').select2({ width: '100%', closeOnSelect: false }); });

        const sampleGlobal = async (role, label) => {
            await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
            await cdp.evalFn((r) => document.querySelectorAll(`.select2-dropdown[data-wbo-instance-role="${r}"] .wbo-dd-group-head[aria-expanded="false"]`).forEach((head) => head.click()), role);
            await pause(120);
            const root = `.select2-dropdown[data-wbo-instance-role="${role}"]`;
            const state = await cdp.evalFn((r) => {
                const root = document.querySelector(`.select2-dropdown[data-wbo-instance-role="${r}"]`);
                const bar = root?.querySelector('.wbo-global-dd-bar');
                const list = root?.querySelector('.select2-results__options');
                const head = root?.querySelector('.wbo-dd-group-head');
                const row = [...(root?.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)') || [])].find((el) => el.getClientRects().length);
                const pin = row?.querySelector('.wbo-s2-pin-btn');
                return {
                    rootImage: root ? getComputedStyle(root).backgroundImage : '',
                    bar: bar ? { image: getComputedStyle(bar).backgroundImage, size: getComputedStyle(bar).backgroundSize,
                        repeat: getComputedStyle(bar).backgroundRepeat, position: getComputedStyle(bar).backgroundPosition } : null,
                    list: list ? { image: getComputedStyle(list).backgroundImage, size: getComputedStyle(list).backgroundSize,
                        repeat: getComputedStyle(list).backgroundRepeat, position: getComputedStyle(list).backgroundPosition } : null,
                    head: head ? { image: getComputedStyle(head).backgroundImage } : null,
                    row: row ? { height: row.clientHeight, image: getComputedStyle(row).backgroundImage, pin: Boolean(pin) } : null,
                    activePills: bar?.querySelectorAll('.wbo-dd-pill.is-active').length || 0,
                };
            }, role);
            assert.ok(state.bar && state.list && state.row, `${label}: global material sample incomplete ${JSON.stringify(state)}`);
            assert.match(state.rootImage, /data:image\/svg\+xml/i, `${label}: dropdown shell lost the host texture ${JSON.stringify(state)}`);
            for (const [layer, image] of Object.entries({ bar: state.bar.image, list: state.list.image,
                head: state.head?.image, row: state.row.image })) {
                assert.equal(image, 'none', `${label}: ${layer} must reveal the shell texture without painting a duplicate ${JSON.stringify(state)}`);
            }
            assert.equal(state.row.pin, true, `${label}: row favorite control disappeared`);
            assert.ok(state.activePills >= 1, `${label}: selected pill missing`);
            const barPixels = await screenshotTextureEvidence(cdp, `${root} .wbo-global-dd-bar`, { x: 2, y: 1, width: 32, height: 4 });
            const rowPixels = await screenshotTextureEvidence(cdp, `${root} li.select2-results__option:not(.select2-results__option--group)`, { x: 2, y: 2, width: 24, height: 4 });
            assert.ok(barPixels.uniqueColors > 1 && barPixels.channelRange >= 12, `${label}: screenshot toolbar texture is not visible ${JSON.stringify(barPixels)}`);
            assert.ok(rowPixels.uniqueColors > 1 && rowPixels.channelRange >= 12, `${label}: screenshot book-row texture is not visible in no-text strip ${JSON.stringify(rowPixels)}`);
            await cdp.screenshot(`263-paper-${label}`);
            t.diagnostic(JSON.stringify({ label, state, barPixels, rowPixels }));
            return state.row.height;
        };

        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        const primaryRowHeight = await sampleGlobal('primaryGlobal', 'primary-global');
        await cdp.evalFn(() => jQuery('#world_info').select2('close'));

        await cdp.evalFn(() => {
            const primary = document.getElementById('world_info');
            const clone = primary.cloneNode(true); clone.id = 'wbo-paper-global-clone';
            clone.removeAttribute('data-select2-id'); clone.removeAttribute('data-wbo-global-decorated');
            clone.removeAttribute('data-wbo-dd-instance'); clone.removeAttribute('style');
            clone.classList.remove('select2-hidden-accessible');
            for (const option of clone.options) option.selected = false;
            document.body.append(clone); jQuery(clone).select2({ width: '100%', closeOnSelect: false }); jQuery(clone).select2('open');
        });
        const cloneRowHeight = await sampleGlobal('select2Clone', 'clone-global');
        assert.equal(cloneRowHeight, primaryRowHeight, 'global row geometry changed between primary and clone');
        await cdp.evalFn(() => jQuery('#wbo-paper-global-clone').select2('close'));
    });
});

test('263 paper theme switch: global WBO layers clear copied texture but retain a host row image', async (t) => {
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, paperThemeSeed, async (cdp) => {
        t.diagnostic(JSON.stringify({ runtime: await assertCurrentPaperSources(cdp) }));
        await cdp.evalFn((css) => {
            const style = document.createElement('style'); style.id = 'paper-theme-fixture'; style.textContent = css; document.head.append(style);
            document.body.classList.add('paper-surface-paper'); document.body.classList.remove('paper-surface-plain');
        }, paperThemeCss);
        await cdp.evalFn(() => { if (!jQuery('#world_info').data('select2')) jQuery('#world_info').select2({ width: '100%', closeOnSelect: false }); });

        const open = async (role) => {
            await cdp.evalFn((name) => {
                if (name === 'primaryGlobal') jQuery('#world_info').select2('open');
                else jQuery('#wbo-paper-global-clone').select2('open');
            }, role);
            if (role === 'primaryGlobal') {
                await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-global-dd-bar')));
            } else {
                await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="select2Clone"] .wbo-global-dd-bar')));
            }
        };
        const sample = async (role) => cdp.evalFn((name) => {
            const root = document.querySelector(`.select2-dropdown[data-wbo-instance-role="${name}"]`);
            const bar = root?.querySelector('.wbo-global-dd-bar');
            const list = root?.querySelector('.select2-results__options');
            const head = root?.querySelector('.wbo-dd-group-head');
            const row = [...(root?.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)') || [])]
                .find((item) => item.getClientRects().length);
            return {
                rootImage: root ? getComputedStyle(root).backgroundImage : null,
                barImage: bar ? getComputedStyle(bar).backgroundImage : null,
                listImage: list ? getComputedStyle(list).backgroundImage : null,
                headImage: head ? getComputedStyle(head).backgroundImage : null,
                rowImage: row ? getComputedStyle(row).backgroundImage : null,
                refresh: Boolean(root?._wboRefreshSurface),
            };
        }, role);
        const assertTextureOwnership = (state, { shell = 'none', row = 'none' } = {}, label) => {
            if (shell === 'paper') assert.match(state.rootImage || '', /data:image\/svg\+xml/i, `${label}: shell lost its host texture ${JSON.stringify(state)}`);
            else assert.equal(state.rootImage, 'none', `${label}: shell retained a removed host texture ${JSON.stringify(state)}`);
            for (const key of ['barImage', 'listImage', 'headImage']) {
                assert.equal(state[key], 'none', `${label}: ${key} must not duplicate a texture owned by another layer ${JSON.stringify(state)}`);
            }
            if (row === 'paper') assert.match(state.rowImage || '', /data:image\/svg\+xml/i, `${label}: host row lost its own texture ${JSON.stringify(state)}`);
            else assert.equal(state.rowImage, 'none', `${label}: row retained a removed host texture ${JSON.stringify(state)}`);
        };

        await open('primaryGlobal');
        await pause(120);
        let state = await sample('primaryGlobal');
        assertTextureOwnership(state, { shell: 'paper' }, 'primary paper');
        await cdp.evalFn(() => { document.body.classList.add('paper-surface-plain'); document.body.classList.remove('paper-surface-paper'); });
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"]')).backgroundImage === 'none');
        await pause(120);
        state = await sample('primaryGlobal');
        assertTextureOwnership(state, {}, 'primary plain');

        const hostImage = await cdp.evalFn((name, image) => {
            const root = document.querySelector(`.select2-dropdown[data-wbo-instance-role="${name}"]`);
            const row = [...(root?.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)') || [])]
                .find((item) => item.getClientRects().length);
            row?.style.setProperty('background-image', image, 'important');
            root?._wboRefreshSurface?.();
            return row ? getComputedStyle(row).backgroundImage : null;
        }, 'primaryGlobal', paperThemeImage);
        assert.match(hostImage || '', /data:image\/svg\+xml/i, 'host-provided row texture was not present in the fixture');
        state = await sample('primaryGlobal');
        assertTextureOwnership(state, { row: 'paper' }, 'primary host-row texture');
        await cdp.evalFn(() => {
            const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"]');
            const row = [...(root?.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)') || [])]
                .find((item) => item.getClientRects().length);
            row?.style.removeProperty('background-image');
            root?._wboRefreshSurface?.();
        });
        state = await sample('primaryGlobal');
        assertTextureOwnership(state, {}, 'primary host-row texture removed');
        await cdp.evalFn(() => jQuery('#world_info').select2('close'));

        await cdp.evalFn(() => {
            const primary = document.getElementById('world_info');
            const clone = primary.cloneNode(true); clone.id = 'wbo-paper-global-clone';
            clone.removeAttribute('data-select2-id'); clone.removeAttribute('data-wbo-global-decorated');
            clone.removeAttribute('data-wbo-dd-instance'); clone.removeAttribute('style');
            clone.classList.remove('select2-hidden-accessible');
            for (const option of clone.options) option.selected = false;
            document.body.append(clone); jQuery(clone).select2({ width: '100%', closeOnSelect: false });
        });
        await cdp.evalFn(() => { document.body.classList.add('paper-surface-paper'); document.body.classList.remove('paper-surface-plain'); });
        await open('select2Clone');
        await pause(120);
        state = await sample('select2Clone');
        assertTextureOwnership(state, { shell: 'paper' }, 'clone paper');
        await cdp.evalFn(() => { document.body.classList.add('paper-surface-plain'); document.body.classList.remove('paper-surface-paper'); });
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('.select2-dropdown[data-wbo-instance-role="select2Clone"]')).backgroundImage === 'none');
        await pause(120);
        state = await sample('select2Clone');
        assertTextureOwnership(state, {}, 'clone plain');
        t.diagnostic(JSON.stringify({ primaryPlain: state, hostImage: Boolean(hostImage) }));
        await cdp.evalFn(() => jQuery('#wbo-paper-global-clone').select2('close'));
    });
});

test('263 host list texture geometry: primary and cloned globals retain all four host image properties', async (t) => {
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, paperThemeSeed, async (cdp) => {
        t.diagnostic(JSON.stringify({ runtime: await assertCurrentPaperSources(cdp) }));
        await cdp.evalFn((css) => {
            const style = document.createElement('style'); style.id = 'paper-theme-fixture'; style.textContent = css; document.head.append(style);
            document.body.classList.add('paper-surface-paper'); document.body.classList.remove('paper-surface-plain');
        }, paperThemeCss);
        await cdp.evalFn(() => { if (!jQuery('#world_info').data('select2')) jQuery('#world_info').select2({ width: '100%', closeOnSelect: false }); });

        const open = async (role) => {
            await cdp.evalFn((name) => {
                if (name === 'primaryGlobal') jQuery('#world_info').select2('open');
                else jQuery('#wbo-geometry-global-clone').select2('open');
            }, role);
            if (role === 'primaryGlobal') {
                await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-global-dd-bar')));
            } else {
                await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="select2Clone"] .wbo-global-dd-bar')));
            }
        };
        const sample = async (role) => cdp.evalFn((name) => {
            const root = document.querySelector(`.select2-dropdown[data-wbo-instance-role="${name}"]`);
            const styleOf = (node) => {
                if (!node) return null;
                const style = getComputedStyle(node);
                return { image: style.backgroundImage, size: style.backgroundSize, repeat: style.backgroundRepeat, position: style.backgroundPosition };
            };
            const bar = root?.querySelector('.wbo-global-dd-bar');
            const list = root?.querySelector('.select2-results__options');
            const head = root?.querySelector('.wbo-dd-group-head');
            return { root: styleOf(root), bar: styleOf(bar), list: styleOf(list), head: styleOf(head), source: root?._wboDropdownSurfaceImage || null };
        }, role);
        const assertGeometry = (state, label) => {
            assert.equal(state.root?.image, 'none', `${label}: host shell should remain plain ${JSON.stringify(state)}`);
            for (const layer of ['bar', 'list', 'head']) {
                assert.match(state[layer]?.image || '', /data:image\/svg\+xml/i, `${label}: ${layer} did not keep the host list image ${JSON.stringify(state)}`);
                assert.equal(state[layer].size, '37px 21px', `${label}: ${layer} image size changed ${JSON.stringify(state)}`);
                assert.equal(state[layer].repeat, 'no-repeat', `${label}: ${layer} repeat changed ${JSON.stringify(state)}`);
                assert.equal(state[layer].position, '3px 9px', `${label}: ${layer} position changed ${JSON.stringify(state)}`);
            }
            assert.deepEqual(state.source && { size: state.source.size, repeat: state.source.repeat, position: state.source.position },
                { size: '37px 21px', repeat: 'no-repeat', position: '3px 9px' }, `${label}: atomic source snapshot changed`);
        };

        await open('primaryGlobal');
        await cdp.evalFn(() => { document.body.classList.add('paper-surface-plain'); document.body.classList.remove('paper-surface-paper'); });
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"]')).backgroundImage === 'none');
        await pause(100);
        await cdp.evalFn((image) => {
            const style = document.createElement('style'); style.id = 'host-list-geometry-fixture';
            style.textContent = `.select2-results__options { background-image: ${image} !important; background-size: 37px 21px !important; background-repeat: no-repeat !important; background-position: 3px 9px !important; }`;
            document.head.append(style);
            document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"]')?._wboRefreshSurface?.();
        }, paperThemeImage);
        await pause(100);
        const primary = await sample('primaryGlobal');
        assertGeometry(primary, 'primary global');
        await cdp.evalFn(() => jQuery('#world_info').select2('close'));

        await cdp.evalFn(() => {
            const primary = document.getElementById('world_info');
            const clone = primary.cloneNode(true); clone.id = 'wbo-geometry-global-clone';
            clone.removeAttribute('data-select2-id'); clone.removeAttribute('data-wbo-global-decorated');
            clone.removeAttribute('data-wbo-dd-instance'); clone.removeAttribute('style');
            clone.classList.remove('select2-hidden-accessible');
            for (const option of clone.options) option.selected = false;
            document.body.append(clone); jQuery(clone).select2({ width: '100%', closeOnSelect: false });
        });
        await open('select2Clone');
        await pause(100);
        const clone = await sample('select2Clone');
        assertGeometry(clone, 'cloned global');
        t.diagnostic(JSON.stringify({ primary, clone }));
        await cdp.evalFn(() => jQuery('#wbo-geometry-global-clone').select2('close'));
    });
});

test('263 paper theme: mobile ordinary popover follows host material and keeps picker behavior', async (t) => {
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, paperThemeSeed, async (cdp) => {
        t.diagnostic(JSON.stringify({ runtime: await assertCurrentPaperSources(cdp) }));
        await cdp.evalFn((css) => {
            const style = document.createElement('style'); style.id = 'paper-theme-fixture'; style.textContent = css; document.head.append(style);
            document.body.classList.add('paper-surface-paper'); document.body.classList.remove('paper-surface-plain');
        }, paperThemeCss);
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mobile-editor-trigger')));
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));
        await pause(120);

        const sample = async () => cdp.evalFn(() => {
            const popover = document.querySelector('.wbo-mp-popover');
            const list = popover?.querySelector('#wbo-mp-list');
            const head = list?.querySelector('.wbo-mp-sec-head');
            const row = list && [...list.querySelectorAll('.wbo-mp-row')].find((el) => el.getClientRects().length);
            const styleOf = (el) => {
                if (!el) return null;
                const cs = getComputedStyle(el);
                return { color: cs.color, background: cs.backgroundColor, image: cs.backgroundImage, size: cs.backgroundSize,
                    repeat: cs.backgroundRepeat, position: cs.backgroundPosition, alpha: Number(cs.opacity), backdrop: cs.backdropFilter,
                    height: el.clientHeight };
            };
            return { popover: styleOf(popover), list: styleOf(list), head: styleOf(head), row: styleOf(row),
                search: Boolean(popover?.querySelector('#wbo-mp-search')), pills: popover?.querySelectorAll('#wbo-mp-pills [data-mp-pill]').length || 0,
                source: popover?._wboDropdownSurfaceSource || null, material: popover?._wboDropdownMaterialReference || null,
                refresh: Boolean(popover?._wboRefreshSurface) };
        });
        const paper = await sample();
        assert.ok(paper.popover && paper.head && paper.row, `mobile paper material missing nodes: ${JSON.stringify(paper)}`);
        assert.match(paper.popover.image, /data:image\/svg\+xml/i, `mobile panel did not inherit host texture ${JSON.stringify(paper)}`);
        assert.equal(paper.list.image, 'none', `transparent list must reveal the continuous host texture through the shell ${JSON.stringify(paper)}`);
        assert.ok(paper.search && paper.pills >= 2 && paper.refresh, `mobile picker controls/diagnostics missing ${JSON.stringify(paper)}`);
        assert.equal(paper.material?.hostContext, '#WorldInfo', `mobile material probe must resolve styles inside the live worldbook panel ${JSON.stringify(paper.material)}`);
        assert.equal(paper.head.height, 31, `paper theme changed real group-head height ${JSON.stringify(paper)}`);
        assert.ok(paper.row.height >= 34, `paper theme collapsed the real book row ${JSON.stringify(paper)}`);
        const paperPixels = await screenshotTextureEvidence(cdp, '.wbo-mp-popover .wbo-mp-row', { x: 2, y: 2, width: 24, height: 4 });
        assert.ok(paperPixels.uniqueColors > 1 && paperPixels.channelRange >= 12, `mobile row screenshot has no visible paper texture ${JSON.stringify(paperPixels)}`);
        await cdp.screenshot('263-paper-mobile-ordinary');

        await cdp.evalFn(() => { document.body.classList.add('paper-surface-plain'); document.body.classList.remove('paper-surface-paper'); });
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('.wbo-mp-popover')).backgroundImage === 'none');
        const plain = await sample();
        assert.equal(plain.popover.image, 'none', `mobile paper image survived switch to solid host theme ${JSON.stringify(plain)}`);
        await cdp.evalFn(() => { document.body.classList.add('paper-surface-paper'); document.body.classList.remove('paper-surface-plain'); });
        await waitForCondition(cdp, () => /data:image\/svg\+xml/i.test(getComputedStyle(document.querySelector('.wbo-mp-popover')).backgroundImage));
        const paperAgain = await sample();
        assert.match(paperAgain.popover.image, /data:image\/svg\+xml/i);
        assert.equal(paperAgain.row.height, paper.row.height);

        await cdp.evalFn(() => { const input = document.getElementById('wbo-mp-search'); input.value = '主题书-00'; input.dispatchEvent(new Event('input', { bubbles: true })); });
        await pause(180);
        assert.equal(await cdp.evalFn(() => [...document.querySelectorAll('#wbo-mp-list .wbo-mp-row')].filter((row) => row.getClientRects().length).length), 1, 'paper search did not filter to one book');
        await cdp.evalFn(() => { const input = document.getElementById('wbo-mp-search'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); });
        await pause(180);

        const foldBefore = await cdp.evalFn(() => {
            const head = document.querySelector('#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle]');
            const rows = [...(head?.closest('.wbo-mp-sec')?.querySelectorAll('.wbo-mp-row') || [])];
            return { id: head?.dataset.mpToggle, expanded: head?.getAttribute('aria-expanded'), rows: rows.length, visibleRows: rows.filter((row) => row.getClientRects().length).length };
        });
        assert.ok(foldBefore.id && foldBefore.rows > 0, `paper group heading missing ${JSON.stringify(foldBefore)}`);
        await cdp.evalFn((id) => document.querySelector(`#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle="${id}"]`).click(), foldBefore.id);
        await pause(100);
        const folded = await cdp.evalFn((id) => {
            const head = document.querySelector(`#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle="${id}"]`);
            const rows = [...(head?.closest('.wbo-mp-sec')?.querySelectorAll('.wbo-mp-row') || [])];
            return { expanded: head?.getAttribute('aria-expanded'), visibleRows: rows.filter((row) => row.getClientRects().length).length };
        }, foldBefore.id);
        assert.notEqual(folded.expanded, foldBefore.expanded, 'paper group click did not toggle aria-expanded');
        if (foldBefore.expanded === 'true') assert.ok(folded.visibleRows < foldBefore.visibleRows, 'paper group collapse left its rows visible');
        else assert.ok(folded.visibleRows > foldBefore.visibleRows, 'paper group expand did not show its rows');
        await cdp.evalFn((id) => document.querySelector(`#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle="${id}"]`).click(), foldBefore.id);
        await pause(100);

        await cdp.evalFn(() => document.querySelectorAll('#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle][aria-expanded="false"]').forEach((head) => head.click()));
        const beforeScroll = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const max = list.scrollHeight - list.clientHeight;
            list.scrollTop = Math.min(120, max);
            return { top: list.scrollTop, max, rows: list.querySelectorAll('.wbo-mp-row').length, heights: [...list.querySelectorAll('.wbo-mp-row')].slice(0, 7).map((row) => row.clientHeight) };
        });
        assert.ok(beforeScroll.max > 80 && beforeScroll.top > 0, `paper list fixture did not scroll ${JSON.stringify(beforeScroll)}`);
        await pause(200);
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
        await cdp.evalFn(() => {
            window.__paperReopenTrace = [];
            const trigger = document.getElementById('wbo-mobile-editor-trigger');
            const rect = trigger.getBoundingClientRect();
            document.addEventListener('pointerdown', (ev) => {
                if (ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom)
                    window.__paperReopenTrace.push({ type: 'pointerdown', target: ev.target?.id || ev.target?.className || ev.target?.tagName, trusted: ev.isTrusted });
            }, true);
            trigger.addEventListener('click', (ev) => window.__paperReopenTrace.push({ type: 'trigger-click', trusted: ev.isTrusted }), true);
        });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await pause(240);
        const reopenState = await cdp.evalFn(() => {
            const trigger = document.getElementById('wbo-mobile-editor-trigger');
            const popover = document.querySelector('.wbo-mp-popover');
            const list = popover?.querySelector('#wbo-mp-list');
            return { trigger: Boolean(trigger), triggerRect: trigger ? (() => { const r = trigger.getBoundingClientRect(); return { x:r.x,y:r.y,width:r.width,height:r.height }; })() : null,
                triggerOpen: trigger?.classList.contains('is-open'), overlay: Boolean(document.getElementById('wbo-mobile-picker-overlay')),
                popover: Boolean(popover), rows: list?.querySelectorAll('.wbo-mp-row').length || 0,
                visibleRows: [...(list?.querySelectorAll('.wbo-mp-row') || [])].filter((row) => row.getClientRects().length).length,
                dismissMarker: trigger?.dataset.wboDismissedTapAt || null,
                dismissMarkerAgeMs: trigger?.dataset.wboDismissedTapAt ? Date.now() - Number(trigger.dataset.wboDismissedTapAt) : null,
                bodyClasses: document.body.className, trace: window.__paperReopenTrace };
        });
        t.diagnostic(JSON.stringify({ reopenState }));
        await waitForCondition(cdp, () => document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row'));
        await pause(220);
        const afterScroll = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            return { top: list.scrollTop, heights: [...list.querySelectorAll('.wbo-mp-row')].slice(0, 7).map((row) => row.clientHeight) };
        });
        assert.ok(Math.abs(afterScroll.top - beforeScroll.top) <= 2, `paper reopen lost list scroll memory ${beforeScroll.top} -> ${afterScroll.top}`);
        assert.deepEqual(afterScroll.heights, beforeScroll.heights, 'paper theme changed real row heights after reopen');
        t.diagnostic(JSON.stringify({ paper, paperPixels, plain, paperAgain, beforeScroll, afterScroll }));

        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
        await cdp.setViewport(VIEWPORTS.desktop);
        await cdp.evalFn(() => { if (!jQuery('#world_editor_select').data('select2')) jQuery('#world_editor_select').select2({ width: '100%', closeOnSelect: false }); jQuery('#world_editor_select').select2('open'); });
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"] .wbo-dd-filter-bar')));
        const desktop = await cdp.evalFn(() => {
            const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"]');
            const list = root?.querySelector('.select2-results__options');
            const row = [...(list?.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)') || [])].find((el) => el.getClientRects().length);
            return { rootImage: getComputedStyle(root).backgroundImage, listImage: getComputedStyle(list).backgroundImage, rowHeight: row?.clientHeight || 0 };
        });
        assert.match(desktop.rootImage, /data:image\/svg\+xml/i, `desktop host shell lost paper material ${JSON.stringify(desktop)}`);
        assert.equal(desktop.listImage, 'none', `desktop results must reveal the shell texture without painting a duplicate ${JSON.stringify(desktop)}`);
        const desktopPixels = await screenshotTextureEvidence(cdp, '.select2-dropdown[data-wbo-instance-role="editor"] li.select2-results__option:not(.select2-results__option--group)', { x: 2, y: 2, width: 24, height: 4 });
        assert.ok(desktopPixels.uniqueColors > 1 && desktopPixels.channelRange >= 12, `desktop results screenshot has no visible paper texture ${JSON.stringify(desktopPixels)}`);
        await cdp.screenshot('263-paper-desktop-ordinary');
        t.diagnostic(JSON.stringify({ desktop, desktopPixels }));
    });
});

test('263 semantic surface: ordinary currentColor rows preserve host material and contrast', async (t) => {
    const themes = [
        { name: 'night', panel: 'rgb(21,21,21)', ink: 'rgb(210,210,210)', image: 'none' },
        { name: 'beige', panel: 'rgb(247,244,237)', ink: 'rgb(57,70,53)', image: paperThemeImage },
    ];
    const cssFor = (theme) => ':root { --wbo-fixture-panel:' + theme.panel + '; --wbo-fixture-ink:' + theme.ink
        + '; --SmartThemeBodyColor:' + theme.ink + ' !important; --SmartThemeBlurTintColor:' + theme.panel + ' !important; }'
        + ' body { color:' + theme.ink + '; background:' + theme.panel + '; }'
        + ' #WorldInfo { color:' + theme.ink + ' !important; background-color:' + theme.panel + ' !important; }'
        + ' body .select2-dropdown { color:' + theme.ink + ' !important; background-color:' + theme.panel + ' !important; background-image:' + theme.image + ' !important; background-size:16px 16px !important; background-repeat:repeat !important; background-position:0 0 !important; backdrop-filter:none !important; }'
        + ' body .select2-results__options { color:' + theme.ink + ' !important; background-color:transparent !important; }'
        + ' body .select2-results__option:not(.select2-results__option--group) { color:' + theme.ink + ' !important; background-color:transparent !important; }'
        + ' #WorldInfo .select2-dropdown { color:' + theme.ink + ' !important; background-color:' + theme.panel + ' !important; background-image:' + theme.image + ' !important; }'
        + ' #WorldInfo .select2-results__options { color:' + theme.ink + ' !important; background-color:transparent !important; }'
        + ' #WorldInfo .select2-results__option:not(.select2-results__option--group) { color:' + theme.ink + ' !important; background-color:currentColor !important; }';
    const colorChannels = (value) => {
        const srgb = value.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/i);
        if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, Number(srgb[4] ?? 1)];
        const channels = value.match(/[\d.]+/g)?.map(Number) || [];
        return [channels[0] || 0, channels[1] || 0, channels[2] || 0, channels[3] ?? 1];
    };
    const luminance = (channels) => channels.slice(0, 3).map((v) => v / 255)
        .map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
        .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
    const contrast = (a, b, backdrop = b) => {
        const foreground = colorChannels(a);
        const background = colorChannels(b);
        const under = colorChannels(backdrop);
        const painted = background.slice(0, 3).map((value, index) => value * background[3] + under[index] * (1 - background[3]));
        const x = luminance(foreground), y = luminance(painted);
        return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
    };
    const sameColor = (a, b) => {
        const channels = (value) => value.match(/[\d.]+/g)?.slice(0, 3).map(Number) || [];
        const x = channels(a), y = channels(b);
        return x.length === 3 && y.length === 3 && x.every((value, index) => Math.abs(value - y[index]) <= 1);
    };

    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, paperThemeSeed, async (cdp) => {
        await cdp.evalFn(() => { const style = document.createElement('style'); style.id = 'semantic-surface-theme'; document.head.append(style); });
        const records = [];
        for (const theme of themes) {
            await cdp.evalFn((css) => { document.getElementById('semantic-surface-theme').textContent = css; }, cssFor(theme));
            await cdp.evalFn(() => {
                if (!jQuery('#world_info').data('select2')) jQuery('#world_info').select2({ width: '100%', closeOnSelect: false });
                jQuery('#world_info').select2('open');
            });
            await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-global-dd-bar')));
            await pause(140);
            const global = await cdp.evalFn(() => {
                const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"]');
                const list = root?.querySelector('.select2-results__options');
                const row = [...(list?.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)') || [])].find((el) => el.getClientRects().length);
                const all = root?.querySelector('.wbo-global-dd-bar [data-wbo-pill="__all__"]');
                const rect = all?.getBoundingClientRect();
                const hit = rect?.width && rect.height ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
                return {
                    panel: getComputedStyle(document.getElementById('WorldInfo')).backgroundColor,
                    hostInk: getComputedStyle(document.getElementById('WorldInfo')).color,
                    base: getComputedStyle(root).getPropertyValue('--wbo-dropdown-base').trim(),
                    ink: getComputedStyle(root).getPropertyValue('--wbo-dropdown-ink').trim(),
                    row: row ? { color: getComputedStyle(row).color, background: getComputedStyle(row).backgroundColor } : null,
                    all: all ? { text: all.textContent.trim(), active: all.classList.contains('is-active'), color: getComputedStyle(all).color,
                        background: getComputedStyle(all).backgroundColor, border: getComputedStyle(all).borderColor,
                        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, hit: hit === all || all.contains(hit) } : null,
                    material: root?._wboDropdownMaterialReference || null,
                };
            });
            const allPixels = await screenshotPixelEvidence(cdp, '.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-global-dd-bar [data-wbo-pill="__all__"]', { x: 1, y: 1, width: 54, height: 20 });
            assert.ok(global.all?.active && global.all.text.includes('全部') && global.all.hit,
                theme.name + ': primary global All pill must stay visible, active, and hittable ' + JSON.stringify(global));
            assert.ok(contrast(global.all.color, theme.panel) >= 3,
                theme.name + ': global All foreground is not visible on host panel ' + JSON.stringify(global));
            assert.ok(allPixels.found && allPixels.darkPixelCount > 0 && allPixels.maxLuminance > 0.5,
                theme.name + ': All-pill screenshot must include glyph and panel pixels ' + JSON.stringify(allPixels));
            await cdp.evalFn(() => jQuery('#world_info').select2('close'));

            await cdp.clickSelector('#wbo-mobile-editor-trigger');
            await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));
            await pause(140);
            const ordinary = await cdp.evalFn(() => {
                const popover = document.querySelector('.wbo-mp-popover');
                const list = popover?.querySelector('#wbo-mp-list');
                const all = popover?.querySelector('#wbo-mp-pills [data-mp-pill="__all__"]');
                const allRect = all?.getBoundingClientRect();
                const allHit = allRect?.width && allRect.height
                    ? document.elementFromPoint(allRect.left + allRect.width / 2, allRect.top + allRect.height / 2) : null;
                const row = list?.querySelector('.wbo-mp-row');
                const title = row?.querySelector('.wbo-mp-row-title');
                const head = list?.querySelector('.wbo-mp-sec-head');
                const arrow = head?.querySelector('.wbo-chevron');
                const host = document.getElementById('WorldInfo');
                return {
                    hostPanel: getComputedStyle(host).backgroundColor, hostInk: getComputedStyle(host).color,
                    root: { base: getComputedStyle(popover).getPropertyValue('--wbo-dropdown-base').trim(), ink: getComputedStyle(popover).getPropertyValue('--wbo-dropdown-ink').trim(), image: getComputedStyle(popover).backgroundImage },
                    all: all ? { text: all.textContent.trim(), active: all.classList.contains('is-active'), color: getComputedStyle(all).color,
                        background: getComputedStyle(all).backgroundColor, border: getComputedStyle(all).borderColor,
                        rect: { x: allRect.x, y: allRect.y, width: allRect.width, height: allRect.height }, hit: allHit === all || all.contains(allHit) } : null,
                    book: title ? { color: getComputedStyle(title).color, background: getComputedStyle(row).backgroundColor } : null,
                    head: head ? { color: getComputedStyle(head).color, background: getComputedStyle(head).backgroundColor } : null,
                    arrow: arrow ? getComputedStyle(arrow).color : null,
                    reference: popover?._wboDropdownMaterialReference || null,
                };
            });
            const mobileAllPixels = await screenshotPixelEvidence(cdp, '#wbo-mp-pills [data-mp-pill="__all__"]', { x: 1, y: 1, width: 58, height: 22 });
            const bookPixels = await screenshotPixelEvidence(cdp, '#wbo-mp-list .wbo-mp-row-title', { x: 0, y: 0, width: 140, height: 24 });
            const headPixels = await screenshotPixelEvidence(cdp, '#wbo-mp-list .wbo-mp-sec-head', { x: 0, y: 0, width: 160, height: 30 });
            assert.ok(sameColor(ordinary.root.base, theme.panel),
                theme.name + ': mobile picker copied option foreground as its panel ' + JSON.stringify(ordinary));
            assert.ok(ordinary.all?.active && ordinary.all.text.includes('全部') && ordinary.all.hit,
                theme.name + ': ordinary All pill must be active and hit-testable ' + JSON.stringify(ordinary.all));
            assert.ok(contrast(ordinary.all.color, ordinary.all.background, ordinary.root.base) >= 3,
                theme.name + ': ordinary All text contrast is below 3:1 on its painted pill ' + JSON.stringify(ordinary.all));
            assert.ok(mobileAllPixels.found && mobileAllPixels.darkPixelCount > 0 && mobileAllPixels.maxLuminance > 0.5,
                theme.name + ': ordinary All screenshot lacks pill/text pixels ' + JSON.stringify(mobileAllPixels));
            assert.ok(contrast(ordinary.book?.color, ordinary.root.base) >= 4.5,
                theme.name + ': book-title contrast is below 4.5:1 ' + JSON.stringify(ordinary));
            assert.ok(contrast(ordinary.head?.color, ordinary.root.base) >= 4.5,
                theme.name + ': section-title contrast is below 4.5:1 ' + JSON.stringify(ordinary));
            assert.ok(contrast(ordinary.arrow, ordinary.root.base) >= 3,
                theme.name + ': fold-icon contrast is below 3:1 ' + JSON.stringify(ordinary));
            assert.ok(bookPixels.found && bookPixels.darkPixelCount > 0 && bookPixels.maxLuminance > 0.5,
                theme.name + ': book screenshot lacks readable foreground/background pixels ' + JSON.stringify(bookPixels));
            assert.ok(headPixels.found && headPixels.darkPixelCount > 0 && headPixels.maxLuminance > 0.5,
                theme.name + ': heading screenshot lacks readable foreground/background pixels ' + JSON.stringify(headPixels));
            if (theme.image !== 'none') assert.match(ordinary.root.image, /data:image\/svg\+xml/i, theme.name + ': paper texture missing ' + JSON.stringify(ordinary));
            t.diagnostic(JSON.stringify({ theme: theme.name, global, allPixels, ordinary, mobileAllPixels, bookPixels, headPixels }));
            records.push({ theme: theme.name, global, ordinary });
            await cdp.screenshot('263-semantic-surface-' + theme.name);
            await cdp.clickSelector('#wbo-mobile-editor-trigger');
            await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
        }
        assert.equal(records.length, 2);
    }, 'mobile=1');
});
test('263 open theme: a live picker follows root class, data, variables and head stylesheet changes', async (t) => {
    const books = Array.from({ length: 40 }, (_, index) => '热切换书-' + String(index).padStart(2, '0'));
    const seed = {
        ...paperThemeSeed,
        worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            ...paperThemeSeed.pluginSettings,
            groups: [{ id: 'hot-a', name: '热切换甲' }, { id: 'hot-b', name: '热切换乙' }],
            assignments: Object.fromEntries(books.map((name, index) => [name, index < 20 ? 'hot-a' : 'hot-b'])),
        },
    };
    const cssFor = (panel, ink, state = '') => state
        + ':root { --fixture-panel:' + panel + '; --fixture-ink:' + ink + '; }'
        + ' #WorldInfo { color:var(--fixture-ink) !important; background-color:var(--fixture-panel) !important; }'
        + ' body .select2-dropdown { color:var(--fixture-ink) !important; background-color:var(--fixture-panel) !important; background-image:none !important; backdrop-filter:none !important; }'
        + ' body .select2-results__options { color:var(--fixture-ink) !important; background-color:transparent !important; }'
        + ' body .select2-results__option:not(.select2-results__option--group) { color:var(--fixture-ink) !important; background-color:transparent !important; }';
    const sameColor = (a, b) => {
        const channels = (value) => value.match(/[\d.]+/g)?.slice(0, 3).map(Number) || [];
        const x = channels(a), y = channels(b);
        return x.length === 3 && y.length === 3 && x.every((value, index) => Math.abs(value - y[index]) <= 1);
    };
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, seed, async (cdp) => {
        await cdp.evalFn((css) => { const style = document.createElement('style'); style.id = 'hot-theme-fixture'; style.textContent = css; document.head.append(style); const filterStyle = document.createElement('style'); filterStyle.id = 'hot-filter-fixture'; filterStyle.textContent = 'html { filter:none !important; }'; document.head.append(filterStyle); },
            cssFor('rgb(21,21,21)', 'rgb(210,210,210)',
                ':root.fixture-paper { --fixture-panel:rgb(247,244,237); --fixture-ink:rgb(57,70,53); }'
                + ':root[data-fixture-mode="slate"] { --fixture-panel:rgb(49,62,75); --fixture-ink:rgb(230,236,242); }'));
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));
        await cdp.evalFn(() => document.querySelector('#wbo-mp-pills [data-mp-pill="hot-a"]')?.click());
        await pause(100);
        await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            list.scrollTop = Math.min(64, list.scrollHeight - list.clientHeight);
        });
        await pause(100);
        const initial = await cdp.evalFn(() => {
            const popover = document.querySelector('.wbo-mp-popover');
            const list = document.getElementById('wbo-mp-list');
            const head = list?.querySelector('[data-mp-toggle="hot-a"]');
            return { base: getComputedStyle(popover).getPropertyValue('--wbo-dropdown-base').trim(),
                ink: getComputedStyle(popover).getPropertyValue('--wbo-dropdown-ink').trim(),
                activePill: document.querySelector('#wbo-mp-pills .is-active')?.getAttribute('data-mp-pill') || null,
                scrollTop: list?.scrollTop || 0, maxScroll: list ? list.scrollHeight - list.clientHeight : 0,
                rowCount: list?.querySelectorAll('.wbo-mp-row').length || 0,
                visibleRows: [...(list?.querySelectorAll('.wbo-mp-row') || [])].filter(row => row.getClientRects().length).length,
                expanded: head?.getAttribute('aria-expanded') || null };
        });
        assert.ok(initial.maxScroll > 20 && initial.scrollTop > 0, 'theme fixture must have a nonzero remembered scroll position ' + JSON.stringify(initial));
        const mutations = [
            { via: 'root-class', panel: 'rgb(247,244,237)', ink: 'rgb(57,70,53)' },
            { via: 'root-data', panel: 'rgb(49,62,75)', ink: 'rgb(230,236,242)' },
            { via: 'root-variables', panel: 'rgb(75,86,97)', ink: 'rgb(242,244,246)' },
            { via: 'head-style-text', panel: 'rgb(240,232,216)', ink: 'rgb(40,44,48)' },
            { via: 'cssom-rules', panel: 'rgb(49,62,75)', ink: 'rgb(230,236,242)', filter: 'invert(1)' },
        ];
        const samples = [];
        for (const mutation of mutations) {
            await cdp.evalFn((via) => {
                const actions = {
                    'root-class': () => document.documentElement.classList.add('fixture-paper'),
                    'root-data': () => { document.documentElement.classList.remove('fixture-paper'); document.documentElement.dataset.fixtureMode = 'slate'; },
                    'root-variables': () => { delete document.documentElement.dataset.fixtureMode; document.documentElement.style.setProperty('--fixture-panel', 'rgb(75,86,97)'); document.documentElement.style.setProperty('--fixture-ink', 'rgb(242,244,246)'); },
                    'head-style-text': () => {
                        document.documentElement.style.removeProperty('--fixture-panel');
                        document.documentElement.style.removeProperty('--fixture-ink');
                        document.getElementById('hot-theme-fixture').textContent =
                            ':root { --fixture-panel:rgb(240,232,216); --fixture-ink:rgb(40,44,48); }'
                            + ' #WorldInfo { color:var(--fixture-ink) !important; background-color:var(--fixture-panel) !important; }'
                            + ' body .select2-dropdown { color:var(--fixture-ink) !important; background-color:var(--fixture-panel) !important; background-image:none !important; backdrop-filter:none !important; }'
                            + ' body .select2-results__options { color:var(--fixture-ink) !important; background-color:transparent !important; }'
                            + ' body .select2-results__option:not(.select2-results__option--group) { color:var(--fixture-ink) !important; background-color:transparent !important; }';
                    },
                    'cssom-rules': () => {
                        const rules = [...document.getElementById('hot-theme-fixture').sheet.cssRules];
                        const dropdown = rules.find(rule => rule.selectorText === 'body .select2-dropdown');
                        const listRule = rules.find(rule => rule.selectorText === 'body .select2-results__options');
                        const rowRule = rules.find(rule => rule.selectorText === 'body .select2-results__option:not(.select2-results__option--group)');
                        const filter = [...document.getElementById('hot-filter-fixture').sheet.cssRules].find(rule => rule.selectorText === 'html');
                        dropdown.style.setProperty('background-color', 'rgb(49,62,75)', 'important');
                        dropdown.style.setProperty('color', 'rgb(230,236,242)', 'important');
                        listRule.style.setProperty('color', 'rgb(230,236,242)', 'important');
                        rowRule.style.setProperty('color', 'rgb(230,236,242)', 'important');
                        dropdown.style.setProperty('backdrop-filter', 'blur(6px)', 'important');
                        filter.style.setProperty('filter', 'invert(1)', 'important');
                    },
                };
                actions[via]();
            }, mutation.via);
            await pause(mutation.via === 'cssom-rules' ? 360 : 220);
            const sample = await cdp.evalFn(() => {
                const popover = document.querySelector('.wbo-mp-popover');
                const list = document.getElementById('wbo-mp-list');
                const head = list?.querySelector('[data-mp-toggle="hot-a"]');
                return { base: getComputedStyle(popover).getPropertyValue('--wbo-dropdown-base').trim(),
                    shellBase: getComputedStyle(popover).getPropertyValue('--wbo-dropdown-shell-base').trim(),
                    listLayer: getComputedStyle(popover).getPropertyValue('--wbo-dropdown-list-layer').trim(),
                    backdrop: getComputedStyle(popover).getPropertyValue('--wbo-dropdown-shell-backdrop').trim(),
                    filter: getComputedStyle(document.documentElement).filter,
                    popoverFilter: getComputedStyle(popover).filter,
                    ink: getComputedStyle(popover).getPropertyValue('--wbo-dropdown-ink').trim(),
                    activePill: document.querySelector('#wbo-mp-pills .is-active')?.getAttribute('data-mp-pill') || null,
                    scrollTop: list?.scrollTop || 0, expanded: head?.getAttribute('aria-expanded') || null,
                    hostPanel: getComputedStyle(document.getElementById('WorldInfo')).backgroundColor };
            });
            assert.ok(sameColor(sample.base, mutation.panel), mutation.via + ': open panel kept stale background ' + JSON.stringify(sample));
            assert.ok(sameColor(sample.shellBase, mutation.panel), mutation.via + ': shell layer kept stale background ' + JSON.stringify(sample));
            assert.ok(sameColor(sample.ink, mutation.ink), mutation.via + ': open panel kept stale ink ' + JSON.stringify(sample));
            assert.equal(sample.activePill, initial.activePill, mutation.via + ': theme update changed the active group');
            assert.equal(sample.expanded, initial.expanded, mutation.via + ': theme update changed group fold state');
            assert.ok(Math.abs(sample.scrollTop - initial.scrollTop) <= 1, mutation.via + ': theme update changed list scroll ' + JSON.stringify({ initial, sample }));
            samples.push({ via: mutation.via, sample });
        }
        const invertedPixels = await screenshotPixelEvidence(cdp, '.wbo-mp-top', { x: 1, y: 1, width: 6, height: 6 });
        const containsPixel = (evidence, rgb) => evidence.commonPixels.some(pixel => pixel.rgb === rgb);
        assert.equal(samples.at(-1)?.sample.filter, 'invert(1)', 'root filter CSSOM change was not applied ' + JSON.stringify(samples.at(-1)));
        assert.equal(samples.at(-1)?.sample.popoverFilter, 'none', 'WBO picker must not apply the root compositor filter twice');
        assert.ok(containsPixel(invertedPixels, '206,193,180'), 'root filter did not color the open body picker exactly once ' + JSON.stringify(invertedPixels));
        await cdp.evalFn(() => {
            const filter = [...document.getElementById('hot-filter-fixture').sheet.cssRules].find(rule => rule.selectorText === 'html');
            filter.style.setProperty('filter', 'invert(1) hue-rotate(90deg)', 'important');
        });
        await pause(140);
        const rotatedPixels = await screenshotPixelEvidence(cdp, '.wbo-mp-top', { x: 1, y: 1, width: 6, height: 6 });
        assert.notDeepEqual(rotatedPixels.commonPixels, invertedPixels.commonPixels, 'CSSOM root filter parameter change did not update final pixels');
        await cdp.evalFn(() => {
            const filter = [...document.getElementById('hot-filter-fixture').sheet.cssRules].find(rule => rule.selectorText === 'html');
            filter.style.setProperty('filter', 'none', 'important');
        });
        await pause(140);
        const restoredPixels = await screenshotPixelEvidence(cdp, '.wbo-mp-top', { x: 1, y: 1, width: 6, height: 6 });
        assert.ok(containsPixel(restoredPixels, '49,62,75'), 'turning the root filter off did not restore the host shell pixel ' + JSON.stringify(restoredPixels));
        t.diagnostic(JSON.stringify({ initial, samples, invertedPixels, rotatedPixels, restoredPixels }));
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
    }, 'mobile=1');
});

test('263 paper checkbox outlines: unchecked pseudo and native controls meet 3:1 without moving rows', async (t) => {
    const panel = 'rgb(236,226,201)';
    const ink = 'rgb(49,56,47)';
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, paperThemeSeed, async (cdp) => {
        t.diagnostic(JSON.stringify({ runtime: await assertCurrentPaperSources(cdp) }));
        await cdp.evalFn((paperImage, surface, foreground) => {
            const style = document.createElement('style');
            style.id = 'checkbox-outline-theme';
            style.textContent = ':root{--checkbox-panel:' + surface + ';--checkbox-ink:' + foreground + '}'
                + 'body{color:' + foreground + ';background:' + surface + '}'
                + '#WorldInfo{color:' + foreground + '!important;background-color:' + surface + '!important}'
                + 'body .select2-dropdown{color:' + foreground + '!important;background-color:' + surface + '!important;background-image:' + paperImage + '!important;background-size:16px 16px!important;background-repeat:repeat!important;background-position:0 0!important;backdrop-filter:none!important}'
                + 'body .select2-results__options{color:' + foreground + '!important;background-color:transparent!important}'
                + 'body .select2-results__option[role="option"]:not(.select2-results__option--group){position:relative!important;display:block!important;box-sizing:border-box!important;width:100%!important;height:36px!important;min-height:36px!important;max-height:36px!important;padding:0!important;line-height:32px!important;color:' + foreground + '!important;background-color:transparent!important}'
                + 'body .select2-results__option[role="option"]:not(.select2-results__option--group)::before{content:""!important;display:inline-block!important;vertical-align:middle!important;width:14px!important;height:14px!important;margin:0 8px 0 4px!important;box-sizing:border-box!important;border:1px solid rgba(230,219,197,.06)!important;border-radius:2px!important;background-color:transparent!important}'
                + '.wbo-checkbox-fixture{position:absolute!important;top:8px!important;width:14px!important;height:14px!important;margin:0!important;padding:0!important;appearance:none!important;box-sizing:border-box!important;border:1px solid rgba(230,219,197,.06)!important;background-color:transparent!important}'
                + '.wbo-checkbox-fixture.input-unchecked{right:56px!important}'
                + '.wbo-checkbox-fixture.input-checked{right:38px!important;border-color:rgb(166,124,67)!important;background-color:rgb(166,124,67)!important}'
                + '.wbo-role-fixture{position:absolute!important;top:8px!important;width:14px!important;height:14px!important;box-sizing:border-box!important;border:1px solid rgba(230,219,197,.06)!important;background-color:transparent!important}'
                + '.wbo-role-fixture[aria-checked="false"]{right:20px!important}'
                + '.wbo-role-fixture[aria-checked="true"]{right:2px!important;border-color:rgb(166,124,67)!important;background-color:rgb(166,124,67)!important}';
            document.head.append(style);
            const select = document.getElementById('world_info');
            if (select && !jQuery(select).data('select2')) jQuery(select).select2({ width: '100%', closeOnSelect: false });
        }, paperThemeImage, panel, ink);
        const sample = async (role) => {
            await cdp.evalFn((name) => {
                const select = name === 'primaryGlobal' ? document.getElementById('world_info') : document.getElementById('checkbox-second-global');
                if (name === 'primaryGlobal') jQuery(select).select2('open');
                else jQuery(select).select2('open');
            }, role);
            await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
            const state = await cdp.evalFn((name) => {
                const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="' + name + '"]');
                const list = root?.querySelector('.select2-results__options');
                const sampledRow = list?._wboPaintProbeRow;
                const row = sampledRow?.getClientRects().length ? sampledRow
                    : [...(list?.querySelectorAll('li.select2-results__option[role="option"]:not(.select2-results__option--group)') || [])]
                        .find(item => item.getClientRects().length && item.getAttribute('aria-selected') !== 'true');
                if (!row) return { found: false };
                row.dataset.wboFixtureCheckbox = '1';
                row.insertAdjacentHTML('beforeend',
                    '<input type="checkbox" class="wbo-checkbox-fixture input-unchecked">'
                    + '<input type="checkbox" checked class="wbo-checkbox-fixture input-checked">'
                    + '<span role="checkbox" aria-checked="false" class="wbo-role-fixture"></span>'
                    + '<span role="checkbox" aria-checked="true" class="wbo-role-fixture"></span>');
                const widthBefore = row.getBoundingClientRect().width;
                const scrollWidthBefore = row.scrollWidth;
                const paint = () => {
                    const pseudo = getComputedStyle(row, '::before');
                    const input = row.querySelector('.input-unchecked');
                    const role = row.querySelector('[role="checkbox"][aria-checked="false"]');
                    const checkedInput = row.querySelector('.input-checked');
                    const checkedRole = row.querySelector('[role="checkbox"][aria-checked="true"]');
                    const bounds = (element) => {
                        const rect = element.getBoundingClientRect();
                        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
                    };
                    const centerHit = (element) => {
                        const rect = element.getBoundingClientRect();
                        const target = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                        return {
                            self: target === element,
                            tag: target?.tagName || null,
                            role: target?.getAttribute?.('role') || null,
                            className: typeof target?.className === 'string' ? target.className : null,
                        };
                    };
                    const rowRect = row.getBoundingClientRect();
                    const pseudoWidth = parseFloat(pseudo.width) || 0;
                    const pseudoHeight = parseFloat(pseudo.height) || 0;
                    const pseudoX = rowRect.left + (parseFloat(pseudo.marginLeft) || 0) + pseudoWidth / 2;
                    const pseudoY = rowRect.top + Math.max(0, (rowRect.height - pseudoHeight) / 2);
                    const pseudoHit = document.elementFromPoint(pseudoX, pseudoY);
                    const border = (style) => ({ color: style.borderTopColor, borderWidth: style.borderTopWidth,
                        boxSizing: style.boxSizing, outlineColor: style.outlineColor, outlineWidth: style.outlineWidth, outlineStyle: style.outlineStyle });
                    return {
                        pseudo: { ...border(pseudo), content: pseudo.content, width: pseudo.width, height: pseudo.height },
                        input: border(getComputedStyle(input)),
                        role: border(getComputedStyle(role)),
                        bounds: { input: bounds(input), role: bounds(role) },
                        hitTargets: { pseudoInRow: pseudoHit === row || row.contains(pseudoHit), input: centerHit(input), role: centerHit(role) },
                        checkedInput: { background: getComputedStyle(checkedInput).backgroundColor, border: getComputedStyle(checkedInput).borderTopColor },
                        checkedRole: { background: getComputedStyle(checkedRole).backgroundColor, border: getComputedStyle(checkedRole).borderTopColor },
                        width: row.getBoundingClientRect().width, scrollWidth: row.scrollWidth,
                        panel: getComputedStyle(root).getPropertyValue('--wbo-dropdown-base').trim(),
                        probeMatches: row === list._wboPaintProbeRow,
                        flags: { before: root.hasAttribute('data-wbo-unchecked-before'), after: root.hasAttribute('data-wbo-unchecked-after'), control: root.hasAttribute('data-wbo-unchecked-control') },
                    };
                };
                const before = paint();
                root._wboRefreshSurface?.();
                return { before, after: paint(), widthBefore, scrollWidthBefore };
            }, role);
            const pixels = await screenshotPixelEvidence(cdp, 'li[data-wbo-fixture-checkbox="1"]', { x: 0, y: 0, width: 48, height: 36 });
            await cdp.screenshot('263-checkbox-' + role);
            t.diagnostic(JSON.stringify({ role, state, pixels }));
            assert.notEqual(state.found, false, role + ': no visible unselected global row');
            return { role, state, pixels };
        };
        const openPrimary = await sample('primaryGlobal');
        await cdp.evalFn(() => jQuery('#world_info').select2('close'));
        await cdp.evalFn(() => {
            const primary = document.getElementById('world_info');
            const clone = primary.cloneNode(true);
            clone.id = 'checkbox-second-global';
            clone.removeAttribute('data-select2-id');
            clone.removeAttribute('data-wbo-global-decorated');
            clone.removeAttribute('data-wbo-dd-instance');
            clone.removeAttribute('style');
            clone.classList.remove('select2-hidden-accessible');
            for (const option of clone.options) option.selected = false;
            const host = document.createElement('div');
            host.id = 'checkbox-second-global-host';
            host.style.cssText = 'position:fixed;left:8px;top:8px;width:270px;z-index:999999';
            host.append(clone);
            document.body.append(host);
            jQuery(clone).select2({ width: '100%', closeOnSelect: false });
        });
        const openSecond = await sample('select2Clone');
        await cdp.evalFn(() => jQuery('#checkbox-second-global').select2('close'));
        const contrast = (foreground, background) => {
            const rgba = (value) => {
                const channels = value.match(/[\d.]+/g)?.map(Number) || [];
                return [channels[0] || 0, channels[1] || 0, channels[2] || 0, channels[3] ?? 1];
            };
            const bg = rgba(background);
            const fg = rgba(foreground);
            const painted = fg.slice(0, 3).map((channel, index) => channel * fg[3] + bg[index] * (1 - fg[3]));
            const luminance = (channels) => channels.map(channel => channel / 255)
                .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
                .reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
            const a = luminance(painted), b = luminance(bg.slice(0, 3));
            return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        };
        for (const result of [openPrimary, openSecond]) {
            const { role, state, pixels } = result;
            assert.ok(contrast(state.before.pseudo.color, state.before.panel) < 3, role + ': fixture did not reproduce the faint paper checkbox');
            for (const target of ['pseudo', 'input', 'role']) {
                const outline = state.after[target].outlineColor;
                assert.ok(contrast(outline, state.after.panel) >= 3, role + ': ' + target + ' outline remains below 3:1 ' + JSON.stringify(state.after));
                assert.equal(state.after[target].outlineStyle, 'solid', role + ': ' + target + ' outline is not visibly drawn');
                assert.equal(parseFloat(state.after[target].outlineWidth), 1, role + ': ' + target + ' compensation should be exactly 1px');
            }
            assert.equal(state.after.pseudo.width, state.before.pseudo.width, role + ': checkbox correction changed pseudo width');
            assert.equal(state.after.pseudo.height, state.before.pseudo.height, role + ': checkbox correction changed pseudo height');
            assert.deepEqual(state.after.bounds, state.before.bounds, role + ': checkbox correction moved a control');
            assert.deepEqual(state.after.hitTargets, state.before.hitTargets, role + ': checkbox correction changed center hit targets');
            assert.ok(state.after.hitTargets.pseudoInRow && state.after.hitTargets.input.self && state.after.hitTargets.role.self,
                role + ': pseudo or real checkbox center is not hit-testable ' + JSON.stringify(state.after.hitTargets));
            assert.equal(state.after.width, state.widthBefore, role + ': row width changed after outline correction');
            assert.equal(state.after.scrollWidth, state.scrollWidthBefore, role + ': row scroll width changed after outline correction');
            assert.deepEqual(state.after.checkedInput, state.before.checkedInput, role + ': checked native fill changed');
            assert.deepEqual(state.after.checkedRole, state.before.checkedRole, role + ': checked role fill changed');
            assert.ok(pixels.found && pixels.commonPixels.some(pixel => pixel.rgb === state.after.pseudo.outlineColor.match(/[\d.]+/g).slice(0, 3).map(Number).join(',')),
                role + ': screenshot does not contain the contrast-safe pseudo outline pixels ' + JSON.stringify({ state, pixels }));
        }
        await cdp.evalFn(() => {
            const theme = document.getElementById('checkbox-outline-theme');
            theme.textContent = theme.textContent.replaceAll('rgba(230,219,197,.06)', 'rgb(49,56,47)');
            jQuery('#world_info').select2('open');
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] li.select2-results__option[role="option"]')));
        const normalTheme = await cdp.evalFn(() => {
            const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"]');
            const row = [...root.querySelectorAll('li.select2-results__option[role="option"]')]
                .find(item => item.getClientRects().length && item.getAttribute('aria-selected') !== 'true');
            row.insertAdjacentHTML('beforeend',
                '<input type="checkbox" class="wbo-checkbox-fixture input-unchecked">'
                + '<span role="checkbox" aria-checked="false" class="wbo-role-fixture"></span>');
            root._wboRefreshSurface?.();
            const pseudo = getComputedStyle(row, '::before');
            const input = row.querySelector('.input-unchecked');
            const role = row.querySelector('[role="checkbox"][aria-checked="false"]');
            return {
                flags: ['data-wbo-unchecked-before', 'data-wbo-unchecked-after', 'data-wbo-unchecked-control'].map(name => root.hasAttribute(name)),
                borderWidths: [pseudo.borderTopWidth, getComputedStyle(input).borderTopWidth, getComputedStyle(role).borderTopWidth],
                outlineStyles: [pseudo.outlineStyle, getComputedStyle(input).outlineStyle, getComputedStyle(role).outlineStyle],
            };
        });
        t.diagnostic(JSON.stringify({ normalTheme }));
        assert.deepEqual(normalTheme.flags, [false, false, false], 'normal-contrast paper controls should not receive compensation');
        assert.deepEqual(normalTheme.borderWidths, ['1px', '1px', '1px'], 'normal theme checkbox border width changed');
        assert.ok(normalTheme.outlineStyles.every(style => style !== 'solid'), 'normal theme checkbox received an extra outline');
    });
});
test('263 host material: ordinary picker keeps separate shell and results-list surfaces', async (t) => {
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, paperThemeSeed, async (cdp) => {
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = 'split-surface-theme';
            style.textContent = ':root{--split-shell:rgba(255,255,255,.7);--split-list:rgb(247,244,237);--split-ink:rgb(57,70,53)}'
                + 'body{background:rgb(21,24,30);color:var(--split-ink)}'
                + '#WorldInfo{background-color:rgb(21,24,30)!important;color:var(--split-ink)!important}'
                + 'body .select2-dropdown{background-color:var(--split-shell)!important;background-image:none!important;color:var(--split-ink)!important;backdrop-filter:blur(6px)!important}'
                + 'body .select2-results__options{background-color:var(--split-list)!important;background-image:none!important;color:var(--split-ink)!important}'
                + 'body .select2-results__option:not(.select2-results__option--group){background-color:transparent!important;color:var(--split-ink)!important}';
            document.head.append(style);
        });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));
        await pause(160);
        const state = await cdp.evalFn(() => {
            const popover = document.querySelector('.wbo-mp-popover');
            const list = popover?.querySelector('#wbo-mp-list');
            const head = list?.querySelector('.wbo-mp-sec-head:not(.is-static)');
            const style = getComputedStyle(popover);
            return {
                shellBase: style.getPropertyValue('--wbo-dropdown-shell-base').trim(),
                listBase: style.getPropertyValue('--wbo-dropdown-base').trim(),
                shellBackground: style.backgroundColor,
                shellImage: style.backgroundImage,
                backdrop: style.backdropFilter,
                listBackground: getComputedStyle(list).backgroundColor,
                headBackground: head ? getComputedStyle(head).backgroundColor : null,
                material: popover?._wboDropdownMaterialReference || null,
                filter: getComputedStyle(document.documentElement).filter,
            };
        });
        const shellPixels = await screenshotPixelEvidence(cdp, '.wbo-mp-top', { x: 1, y: 1, width: 6, height: 6 });
        const listPixels = await screenshotPixelEvidence(cdp, '#wbo-mp-list', { x: 1, y: 5, width: 6, height: 6 });
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '263-host-surface-pixel-probe';
            style.textContent = `
                #wbo-mp-list .wbo-mp-sec-head:not(.is-static) > *,
                #wbo-mp-list .wbo-mp-sec-head:not(.is-static)::before,
                #wbo-mp-list .wbo-mp-sec-head:not(.is-static)::after,
                #wbo-mp-list .wbo-mp-row:not(.is-selected) > *,
                #wbo-mp-list .wbo-mp-row:not(.is-selected)::before,
                #wbo-mp-list .wbo-mp-row:not(.is-selected)::after { visibility: hidden !important; }
            `;
            document.head.append(style);
        });
        const probeRects = await cdp.evalFn(() => {
            const rect = selector => {
                const value = document.querySelector(selector)?.getBoundingClientRect();
                return value ? { width: value.width, height: value.height } : null;
            };
            return {
                head: rect('#wbo-mp-list .wbo-mp-sec-head:not(.is-static)'),
                row: rect('#wbo-mp-list .wbo-mp-row:not(.is-selected)'),
            };
        });
        const centerSample = rect => ({ x: Math.max(0, Math.floor((rect.width - 6) / 2)),
            y: Math.max(0, Math.floor((rect.height - 6) / 2)), width: 6, height: 6 });
        const headPixels = await screenshotPixelEvidence(cdp, '#wbo-mp-list .wbo-mp-sec-head:not(.is-static)', centerSample(probeRects.head));
        const rowPixels = await screenshotPixelEvidence(cdp, '#wbo-mp-list .wbo-mp-row:not(.is-selected)', centerSample(probeRects.row));
        await cdp.evalFn(() => document.getElementById('263-host-surface-pixel-probe')?.remove());
        t.diagnostic(JSON.stringify({ state, shellPixels, listPixels, headPixels, rowPixels }));
        assert.equal(state.shellBase, 'rgba(255, 255, 255, 0.700)', 'shell material lost its translucent backing ' + JSON.stringify(state));
        assert.equal(state.listBase, 'rgb(247, 244, 237)', 'results-list material did not retain its independent paper backing ' + JSON.stringify(state));
        assert.equal(state.backdrop, 'blur(6px)', 'shell blur was not copied to the body-mounted picker ' + JSON.stringify(state));
        assert.equal(state.listBackground, 'rgb(247, 244, 237)', 'results list was flattened to the shell ' + JSON.stringify(state));
        assert.equal(state.headBackground, 'rgba(0, 0, 0, 0)', 'sticky heading must remain transparent while the independent results list supplies its backing ' + JSON.stringify(state));
        assert.ok(shellPixels.found && shellPixels.commonPixels.length > 0, 'first-frame shell screenshot sample missing ' + JSON.stringify(shellPixels));
        assert.ok(listPixels.found && listPixels.commonPixels.length > 0, 'first-frame list screenshot sample missing ' + JSON.stringify(listPixels));
        const hasPaperPixel = pixels => pixels.commonPixels.some(pixel => pixel.rgb === '247,244,237');
        assert.ok(headPixels.found && hasPaperPixel(headPixels), 'transparent sticky heading must reveal the actual paper list pixel ' + JSON.stringify(headPixels));
        assert.ok(rowPixels.found && hasPaperPixel(rowPixels), 'ordinary rows must continue to reveal the independent paper list pixel ' + JSON.stringify(rowPixels));
        await cdp.screenshot('263-shell-list-surfaces');
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
    }, 'mobile=1');
});
test('263 paper opt-out: warm mobile list keeps its palette and host follow restores host material', async (t) => {
    const optOutSeed = {
        ...paperThemeSeed,
        pluginSettings: { ...paperThemeSeed.pluginSettings, themeMode: 'light', themePalette: 'warm', outsideDropdownFollowHostTheme: false },
    };
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, optOutSeed, async (cdp) => {
        t.diagnostic(JSON.stringify({ runtime: await assertCurrentPaperSources(cdp) }));
        await cdp.evalFn((css) => {
            const style = document.createElement('style'); style.id = 'paper-theme-fixture'; style.textContent = css; document.head.append(style);
            document.body.classList.add('paper-surface-paper'); document.body.classList.remove('paper-surface-plain');
        }, paperThemeCss);
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mobile-editor-trigger')));
        const open = async () => {
            await cdp.clickSelector('#wbo-mobile-editor-trigger');
            await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));
            await pause(100);
        };
        const sample = async () => cdp.evalFn(() => {
            const popover = document.querySelector('.wbo-mp-popover');
            const list = popover?.querySelector('#wbo-mp-list');
            const head = list?.querySelector('.wbo-mp-sec-head');
            const row = list && [...list.querySelectorAll('.wbo-mp-row')].find((el) => el.getClientRects().length);
            const styleOf = (el) => {
                if (!el) return null;
                const cs = getComputedStyle(el);
                return { background: cs.backgroundColor, image: cs.backgroundImage, height: el.clientHeight };
            };
            return { palette: popover?.dataset.wboPalette, popover: styleOf(popover), list: styleOf(list), head: styleOf(head), row: styleOf(row),
                material: popover?._wboDropdownMaterialReference || null };
        });
        await open();
        const optedOut = await sample();
        assert.equal(optedOut.palette, 'warm');
        assert.equal(optedOut.popover.background, 'rgb(246, 242, 234)', `warm shell changed under host paper ${JSON.stringify(optedOut)}`);
        assert.equal(optedOut.head.background, 'rgb(237, 231, 220)', `warm group heading changed under host paper ${JSON.stringify(optedOut)}`);
        assert.equal(optedOut.list.background, 'rgb(253, 251, 247)', `warm list was overwritten by host paper ${JSON.stringify(optedOut)}`);
        assert.equal(optedOut.material?.hostContext, null, `opt-out unexpectedly sampled the host worldbook surface ${JSON.stringify(optedOut)}`);
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));

        await openManager(cdp);
        await cdp.clickSelector('#wbo-manager-overlay .wbo-modal-settings-btn');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-settings-font-surface .wbo-modal-close')));
        await cdp.clickSelector('input[data-setting="outsideDropdownFollowHostTheme"]');
        await cdp.clickSelector('[data-theme-palette="host"]');
        await waitForCondition(cdp, () => {
            const settings = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            return settings.outsideDropdownFollowHostTheme === true && settings.themePalette === 'host';
        });
        await cdp.clickSelector('.wbo-settings-font-surface .wbo-modal-close');
        await cdp.clickSelector('#wbo-manager-overlay .wbo-modal-close');
        await waitForCondition(cdp, () => !document.getElementById('wbo-manager-overlay'));

        await open();
        const following = await sample();
        assert.equal(following.palette, 'host', `host-follow palette did not resume ${JSON.stringify(following)}`);
        assert.equal(following.material?.hostContext, '#WorldInfo', `resumed host follow did not sample the real panel ${JSON.stringify(following.material)}`);
        const followingPixels = await screenshotTextureEvidence(cdp, '.wbo-mp-popover .wbo-mp-row', { x: 2, y: 2, width: 24, height: 4 });
        assert.equal(following.list.image, 'none', `host-follow list must remain transparent over the continuous panel texture ${JSON.stringify(following)}`);
        assert.ok(followingPixels.uniqueColors > 1 && followingPixels.channelRange >= 12,
            `host paper texture did not resume behind the result row ${JSON.stringify(followingPixels)}`);
        t.diagnostic(JSON.stringify({ optedOut, following, followingPixels }));
    }, 'mobile=1');
});

test('T2-G foreign global: accent rows never become the shared heading surface', async (t) => {
    const names = Array.from({ length: 12 }, (_, i) => `T2G书${i}`);
    const seed = {
        characters: [], selected_world_info: [names[0], names[1]],
        worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
        pluginSettings: { autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 't2g-a', name: 'T2G分组甲' }, { id: 't2g-b', name: 'T2G分组乙' }],
            assignments: Object.fromEntries(names.map((name, i) => [name, i < 6 ? 't2g-a' : 't2g-b'])),
            foreignDropdownBar: true, pinnedBooks: [names[2]], globalHiddenGroupIds: [], editorHiddenGroupIds: [] },
    };
    const css = `
        :root{--SmartThemeBodyColor:rgb(51,51,51);--SmartThemeBlurTintColor:rgba(242,242,239,1)}
        .t2g-wi-global-selector-dropdown{background:rgb(242,242,239)!important;color:rgb(51,51,51)!important}
        .t2g-wi-global-selector-option{background:rgb(242,242,239)!important;color:rgb(51,51,51)!important}
        .t2g-wi-global-selector-option[aria-selected="true"],.t2g-wi-global-selector-option.is-highlighted{background:rgb(179,179,177)!important}
    `;
    const sample = () => {
        const root = document.getElementById('t2g-foreign');
        const head = [...root.querySelectorAll('.wbo-dd-group-head')].find((el) => el.getClientRects().length);
        const rows = [...root.querySelectorAll('[class*="-wi-global-selector-option"]')].filter((el) => el.getClientRects().length);
        const color = (input) => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d'); x.fillStyle = input; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].map((v, i) => i === 3 ? v / 255 : v); };
        const blend = (a, b) => { const al = a[3] + b[3] * (1 - a[3]); return [...a.slice(0, 3).map((v, i) => al ? (v * a[3] + b[i] * b[3] * (1 - a[3])) / al : 0), al]; };
        const paint = (el) => { let bg = [0, 0, 0, 0]; for (let node = el; node; node = node.parentElement) { const cs = getComputedStyle(node); if (bg[3] < 1) bg = blend(bg, color(cs.backgroundColor)); if (node === root) break; } return bg; };
        const normal = rows.find((el) => el.getAttribute('aria-selected') !== 'true' && !el.classList.contains('is-highlighted'));
        const accent = rows.find((el) => el.getAttribute('aria-selected') === 'true' || el.classList.contains('is-highlighted'));
        return {
            headBg: head ? paint(head) : null, headStyle: head ? getComputedStyle(head).backgroundColor : null,
            listBg: paint(root), rootStyle: getComputedStyle(root).backgroundColor,
            normalBg: normal ? paint(normal) : null, accentBg: accent ? paint(accent) : null,
            source: root._wboDropdownSurfaceSource || null,
            base: getComputedStyle(root).getPropertyValue('--wbo-dropdown-base'),
            rows: rows.map((el) => ({ cls: el.className.slice(0, 80), selected: el.getAttribute('aria-selected'), bg: getComputedStyle(el).backgroundColor })),
            visible: rows.length,
        };
    };
    const states = [];
    await withHost(VIEWPORTS.desktop, seed, async (cdp) => {
        await cdp.evalFn((nameList, cssText) => {
            const style = document.createElement('style'); style.id = 't2g-theme'; style.textContent = cssText; document.head.append(style);
            const root = document.createElement('div'); root.id = 't2g-foreign'; root.className = 't2g-wi-global-selector-dropdown';
            root.style.cssText = 'position:fixed;left:40px;top:120px;width:420px;max-height:560px;z-index:30000;display:flex;flex-direction:column';
            root.innerHTML = '<div><input class="t2g-wi-global-selector-search" type="search" placeholder="search"></div><div class="t2g-wi-global-selector-options" style="overflow:auto"></div>';
            nameList.forEach((name, i) => {
                const row = document.createElement('div'); row.className = 't2g-wi-global-selector-option';
                row.dataset.value = String(i); row.textContent = name;
                if (i < 2) { row.setAttribute('aria-selected', 'true'); row.classList.add('is-highlighted'); }
                root.lastElementChild.append(row);
            });
            document.body.append(root);
            document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, names, css);
        await waitForCondition(cdp, () => document.querySelector('#t2g-foreign .wbo-dd-group-head'));
        await pause(300);
        const capture = async (label) => {
            const data = await cdp.evalFn(sample);
            states.push({ label, ...data });
            t.diagnostic(JSON.stringify({ label, head: data.headBg, list: data.listBg, normal: data.normalBg, accent: data.accentBg, source: data.source, base: data.base, rows: data.rows.slice(0, 4) }));
            return data;
        };
        const initial = await capture('initial');
        const globalsHead = await cdp.evalFn(() => {
            const head = [...document.querySelectorAll('#t2g-foreign .wbo-dd-group-head')].find((el) => el.dataset.wboDdGroup === '__active_globals__');
            return head ? { gid: head.dataset.wboDdGroup, expanded: head.getAttribute('aria-expanded') } : null;
        });
        assert.ok(globalsHead, 'the globals block head must exist');
        if (globalsHead.expanded !== 'false') {
            await cdp.evalFn(() => document.querySelector('#t2g-foreign .wbo-dd-group-head[data-wbo-dd-group="__active_globals__"]').click());
            await pause(200);
        }
        await capture('globals-collapsed');
        await cdp.evalFn(() => document.querySelector('#t2g-foreign .wbo-dd-group-head[data-wbo-dd-group="__active_globals__"]').click());
        await pause(200);
        await cdp.evalFn(() => document.getElementById('t2g-foreign')._wboRefreshSurface?.());
        await pause(120);
        await capture('globals-expanded');
        const point = await cdp.evalFn(() => { const row = document.querySelector('#t2g-foreign [class*="-wi-global-selector-option"][aria-selected="true"]'); const r = row.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
        await pause(200);
        await cdp.evalFn(() => document.getElementById('t2g-foreign')._wboRefreshSurface?.());
        await pause(120);
        await capture('hover-accent');
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
        await pause(200);
        await cdp.evalFn(() => document.getElementById('t2g-foreign')._wboRefreshSurface?.());
        await pause(120);
        await capture('hover-away');
        await cdp.evalFn(() => document.querySelector('#t2g-foreign .wbo-dd-group-head[data-wbo-dd-group="__active_globals__"]').click());
        await pause(200);
        await capture('globals-collapsed-again');
        await cdp.screenshot('T2G-foreign-states');
        // Close the vendor list: the pre-close snapshot must survive for foreignGlobal too.
        await cdp.evalFn(() => document.getElementById('t2g-foreign').remove());
        await pause(200);
        const diag = await cdp.evalFn(() => JSON.parse(wboBuildDiagnostic('dev')));
        const foreign = diag.dropdownInstances.foreignGlobal;
        assert.ok(foreign?.lastOpenSnapshot, 'foreignGlobal pre-close snapshot missing');
        assert.ok(foreign.lastOpenSnapshot.search?.rect || foreign.lastOpenSnapshot.bar?.rect, 'foreign snapshot geometry missing');
        states.push({ label: 'snapshot', snapshot: foreign.lastOpenSnapshot });
        await cdp.screenshot('T2G-foreign-closed');
    });
    for (const state of states.filter((s) => s.label !== 'snapshot')) {
        assert.ok(state.headBg, `${state.label}: heading missing`);
        assert.ok(Math.abs(state.headBg[0] - state.listBg[0]) <= 1 && Math.abs(state.headBg[1] - state.listBg[1]) <= 1
            && Math.abs(state.headBg[2] - state.listBg[2]) <= 1,
        `${state.label}: heading ${JSON.stringify(state.headBg)} vs list ${JSON.stringify(state.listBg)} (accent ${JSON.stringify(state.accentBg)}, source ${JSON.stringify(state.source)})`);
    }
    assert.equal(states.length, 7);
});

test('B1: editing badge sits left of the global badge and both anchor to the star', async (t) => {
    const a = 'B1当前编辑书', b = 'B1已全局书', long = 'B1很长很长的世界书书名用于检查标题空间是否被徽章占掉';
    const extra = Array.from({ length: 9 }, (_, i) => `B1填充书${i}`);
    const seed = {
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries([a, b, long, ...extra].map((name) => [name, { entries: {} }])),
        pluginSettings: { autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'b1-a', name: 'B1分组一' }, { id: 'b1-b', name: 'B1分组二' }, { id: 'b1-c', name: 'B1分组三' }],
            assignments: Object.fromEntries([a, b, long].map((name) => [name, 'b1-a'])
                .concat(extra.map((name, i) => [name, i < 5 ? 'b1-b' : 'b1-c']))),
            pinnedBooks: [b], globalHiddenGroupIds: [], editorHiddenGroupIds: [] },
    };
    const prepare = (cdp, names) => cdp.evalFn(([current, globalA, globalB]) => {
        const global = document.getElementById('world_info');
        if (global) {
            [...global.options].forEach((option) => { option.selected = [globalA, globalB].includes(option.textContent); });
        }
        const editor = document.getElementById('world_editor_select');
        if (editor) {
            const match = [...editor.options].find((option) => option.textContent === current);
            if (match) editor.value = match.value;
        }
    }, [names[0], names[0], names[1]]);
    const read = (selector, names) => {
        const list = document.querySelector(selector);
        const rows = [...list.querySelectorAll('[data-wbo-world],[data-mp-world],.wbo-foreign-option')]
            .map((el) => el.closest('li.select2-results__option, .wbo-mp-row, .wbo-foreign-option')).filter(Boolean);
        const out = [];
        for (const row of rows) {
            const world = row.querySelector('[data-wbo-world]')?.dataset.wboWorld
                || row.querySelector('[data-mp-world]')?.dataset.mpWorld
                || row.querySelector('[data-wbo-foreign-title]')?.textContent
                || row.textContent.trim();
            if (!names.includes(world)) continue;
            const actions = row.querySelector('.wbo-s2-right, .wbo-mp-row-actions');
            const kids = [...(actions?.children || [])];
            const order = kids.map((el) => el.matches('.wbo-s2-pin-btn, .wbo-mp-pin-btn') ? 'star'
                : el.matches('.wbo-mp-check') ? 'check'
                    : el.classList.contains('is-more') ? 'more'
                        : el.classList.contains('is-editing') ? 'editing'
                            : el.classList.contains('is-global') ? 'global' : 'other');
            const badge = kids.find((el) => el.classList.contains('is-global'));
            const star = kids.find((el) => el.matches('.wbo-s2-pin-btn, .wbo-mp-pin-btn'));
            const listRect = list.getBoundingClientRect();
            out.push({ world, order, globalRight: badge?.getBoundingClientRect().right ?? null,
                starRight: star?.getBoundingClientRect().right ?? null,
                starGap: star ? Math.round(listRect.right - (list.offsetWidth - list.clientWidth) - star.getBoundingClientRect().right) : null,
                rowPadRight: row ? getComputedStyle(row).paddingRight : null,
                actionsRight: actions?.getBoundingClientRect().right ?? null,
                rowRight: row?.getBoundingClientRect().right ?? null,
                badges: actions ? [...actions.querySelectorAll('.wbo-s2-badge:not(.is-more), .wbo-origin-badge:not(.is-more)')].length : 0,
                plusN: actions ? actions.querySelectorAll('.wbo-s2-badge.is-more, [data-wbo-badge-more]').length : 0,
                check: actions ? actions.querySelectorAll('.wbo-mp-check').length : 0,
                listMetrics: { right: listRect.right, offset: list.offsetWidth, client: list.clientWidth },
                titleClipped: (() => { const title = row.querySelector('.wbo-s2-title, .wbo-mp-row-title'); return title ? title.scrollWidth > title.clientWidth + 1 : false; })() });
        }
        return out;
    };
    const results = {};
    await withHost(VIEWPORTS.mobile, seed, async (cdp) => {
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mobile-editor-trigger')));
        await prepare(cdp, [a, b]);
        await pause(150);
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list .wbo-mp-row'));
        await pause(200);
        results.mobile = await cdp.evalFn(read, '#wbo-mp-list', [[a, b][0], [a, b][1]]);
        await cdp.screenshot('B1-mobile-initial');
        await cdp.evalFn((name) => { const select = document.getElementById('world_editor_select'); if (select) { select.value = [...select.options].find((o) => o.textContent === name)?.value; window.jQuery(select).trigger('change'); } }, b);
        await cdp.evalFn(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
        await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mobile-editor-trigger')));
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list .wbo-mp-row'));
        await pause(200);
        results.mobileSwapped = await cdp.evalFn(read, '#wbo-mp-list', [[a, b][0], [a, b][1]]);
        await cdp.screenshot('B1-mobile-swapped');
    }, 'mobile=1');
    await withHost(VIEWPORTS.desktop, seed, async (cdp) => {
        await prepare(cdp, [a, b]);
        await pause(150);
        await cdp.evalFn(() => window.jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown .wbo-s2-item'));
        await pause(250);
        results.desktop = await cdp.evalFn(read, '.select2-dropdown .select2-results__options', [[a, b][0], [a, b][1]]);
        await cdp.screenshot('B1-desktop');
        await cdp.evalFn(() => window.jQuery('#world_editor_select').select2('close'));
        await cdp.evalFn((name) => { const select = document.getElementById('world_editor_select'); if (select) { const match = [...select.options].find((o) => o.textContent === name); if (match) select.value = match.value; } }, b);
        await cdp.evalFn(() => window.jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown .wbo-s2-item'));
        await pause(250);
        results.desktopSwapped = await cdp.evalFn(read, '.select2-dropdown .select2-results__options', [[a, b][0], [a, b][1]]);
        await cdp.evalFn(() => window.jQuery('#world_editor_select').select2('close'));
        await cdp.evalFn(() => window.jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-global-dd-bar'));
        await pause(250);
        results.primary = await cdp.evalFn(read, '.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .select2-results__options', [[a, b][0], [a, b][1]]);
        await cdp.evalFn(() => document.querySelectorAll('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-dd-group-head').forEach((head) => { if (head.getAttribute('aria-expanded') === 'false') head.click(); }));
        await pause(220);
        results.primaryExpanded = await cdp.evalFn(read, '.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .select2-results__options', [[a, b][0], [a, b][1]]);
        await cdp.screenshot('B1-primary');
        await cdp.evalFn(() => window.jQuery('#world_info').select2('close'));
        await cdp.evalFn((all) => {
            const root = document.createElement('div'); root.id = 'b1-foreign'; root.className = 'b1-wi-global-selector-dropdown';
            root.style.cssText = 'position:fixed;left:40px;top:120px;width:420px;max-height:560px;z-index:30000;display:flex;flex-direction:column';
            root.innerHTML = '<div><input class="b1-wi-global-selector-search" type="search" placeholder="search"></div><div class="b1-wi-global-selector-options" style="overflow:auto"></div>';
            all.forEach((name, i) => { const row = document.createElement('div'); row.className = 'b1-wi-global-selector-option'; row.dataset.value = String(i); row.textContent = name; root.lastElementChild.append(row); });
            document.body.append(root);
            document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, [a, b, long, ...extra]);
        await waitForCondition(cdp, () => document.querySelector('#b1-foreign .wbo-foreign-option'));
        await pause(300);
        results.foreign = await cdp.evalFn(read, '#b1-foreign .b1-wi-global-selector-options', [[a, b][0], [a, b][1]]);
        await cdp.evalFn(() => document.querySelectorAll('#b1-foreign .wbo-dd-group-head').forEach((head) => { if (head.getAttribute('aria-expanded') === 'false') head.click(); }));
        await pause(220);
        results.foreignExpanded = await cdp.evalFn(read, '#b1-foreign .b1-wi-global-selector-options', [[a, b][0], [a, b][1]]);
        await cdp.screenshot('B1-foreign');
    });
    for (const [key, rows] of Object.entries(results)) {
        assert.equal(rows.length, 2, `${key}: expected both global books, got ${JSON.stringify(rows)}`);
        const current = rows.find((row) => row.order.includes('editing'));
        const other = rows.find((row) => !row.order.includes('editing'));
        if (!current) {
            const visible = rows.filter((row) => row.starRight > 0);
            if (!visible.length) {
                t.diagnostic(JSON.stringify({ key, rows, editing: 'absent', visible: 'none' }));
                continue;
            }
            for (const row of visible) {
                const order = row.order.filter((x) => x !== 'other');
                assert.ok(order[order.length - 1] === 'star', `${key}: star is not last (${JSON.stringify(row.order)})`);
                if (order.includes('global')) assert.equal(row.order.indexOf('global'), row.order.indexOf('star') - 1, `${key}: global is not adjacent to the star`);
                assert.ok(!order.includes('editing'));
            }
            const limitOnly = key.startsWith('mobile') ? 6 : 8;
            assert.ok(visible.every((row) => row.starGap !== null && row.starGap <= limitOnly), `${key}: ${JSON.stringify(visible)}`);
            t.diagnostic(JSON.stringify({ key, rows, editing: 'absent' }));
            continue;
        }
        assert.ok(current, `${key}: no editing row`);
        assert.deepEqual(current.order.filter((x) => x !== 'other'),
            current.order.includes('check') ? ['check', 'editing', 'global', 'star'] : ['editing', 'global', 'star'],
            `${key}: ${JSON.stringify(current.order)}`);
        assert.deepEqual(other.order.filter((x) => x !== 'other'), ['global', 'star'], `${key}: ${JSON.stringify(other.order)}`);
        assert.ok(current.order.indexOf('editing') < current.order.indexOf('global'));
        assert.equal(current.order.indexOf('global'), current.order.indexOf('star') - 1, `${key}: global is not adjacent to the star`);
        for (const row of rows) {
            assert.ok(row.badges <= 2, `${key}: ${row.badges} text badges (B2 max 2)`);
            assert.equal(row.plusN, 0, `${key}: +N must not be rendered`);
            assert.equal(row.check, 0, `${key}: decorative check must not be rendered`);
        }
        if (current.globalRight && other.globalRight) {
            assert.ok(Math.abs(current.globalRight - other.globalRight) <= 1, `${key}: global right edges ${current.globalRight} vs ${other.globalRight}`);
        }
        const limit = key.startsWith('mobile') ? 6 : 8;
        assert.ok(current.starGap !== null && current.starGap <= limit, `${key}: star gap ${current.starGap} ${JSON.stringify(current)}`);
        t.diagnostic(JSON.stringify({ key, rows }));
    }
});

test('T3: a closed mobile mirror trigger follows theme and stylesheet changes', async (t) => {
    const books = ['T3书甲', 'T3书乙'];
    const seed = {
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
        pluginSettings: { autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 't3-a', name: 'T3分组' }, { id: 't3-b', name: 'T3分组二' }],
            assignments: { [books[0]]: 't3-a', [books[1]]: 't3-b' }, pinnedBooks: [],
            globalHiddenGroupIds: [], editorHiddenGroupIds: [] },
    };
    const themes = {
        purple: { bg: 'rgb(244,244,241)', ink: 'rgb(69,68,81)', border: 'rgb(231,227,239)', shadow: 'none' },
        light: { bg: 'rgb(255,255,255)', ink: 'rgb(34,34,34)', border: 'rgb(200,200,200)', shadow: '0 1px 2px rgb(0,0,0)' },
        dark: { bg: 'rgb(31,34,41)', ink: 'rgb(238,238,238)', border: 'rgb(80,84,96)', shadow: '0 2px 6px rgb(0,0,0)' },
    };
    const cssFor = (v) => `
        :root{--SmartThemeBlurTintColor:${v.bg}}
        .wbo-editor-trigger-anchor{background-color:${v.bg}!important;color:${v.ink}!important;border:1px solid ${v.border}!important;box-shadow:${v.shadow}!important}
        #wbo-mobile-editor-trigger{background-color:${v.bg}!important;color:${v.ink}!important;border:1px solid ${v.border}!important;box-shadow:${v.shadow}!important}
    `;
    const measure = () => {
        const trigger = document.getElementById('wbo-mobile-editor-trigger');
        const select = document.getElementById('world_editor_select');
        if (!trigger) return null;
        const cs = getComputedStyle(trigger);
        const tr = trigger.getBoundingClientRect();
        const sr = select?.getBoundingClientRect();
        return {
            bg: cs.backgroundColor, color: cs.color, border: cs.borderTopColor, shadow: cs.boxShadow,
            rect: { left: Math.round(tr.left), top: Math.round(tr.top), width: Math.round(tr.width), height: Math.round(tr.height) },
            anchor: sr ? { left: Math.round(sr.left), top: Math.round(sr.top), width: Math.round(sr.width) } : null,
            value: select?.value ?? null,
        };
    };
    await withHost(VIEWPORTS.mobile, seed, async (cdp) => {
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mobile-editor-trigger')));
        await cdp.evalFn((name) => {
            const select = document.getElementById('world_editor_select');
            const match = [...select.options].find((option) => option.textContent === name);
            if (match) { select.value = match.value; window.jQuery(select).trigger('change'); }
        }, books[1]);
        await pause(200);
        const results = [];
        let styleId = 't3-theme';
        for (const name of ['purple', 'light', 'dark', 'purple']) {
            await cdp.evalFn(([id, css]) => {
                let style = document.getElementById(id);
                if (!style) { style = document.createElement('style'); style.id = id; document.head.append(style); }
                style.textContent = css;
            }, [styleId, cssFor(themes[name])]);
            await pause(260);
            const closed = await cdp.evalFn(measure);
            results.push({ name, closed });
            t.diagnostic(JSON.stringify({ step: name, closed }));
            if (name === 'light') {
                await cdp.clickSelector('#wbo-mobile-editor-trigger');
                await waitForCondition(cdp, () => document.querySelector('.wbo-mp-popover'));
                await cdp.evalFn(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
                await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
                await pause(150);
                results.push({ name: 'light-reopen', closed: await cdp.evalFn(measure) });
            }
        }
        const final = results[results.length - 1].closed;
        for (const step of results) {
            assert.ok(step.closed, `${step.name}: trigger missing`);
            const theme = themes[step.name === 'light-reopen' ? 'light' : step.name];
            const norm = (value) => String(value || '').replace(/\s+/g, '');
            assert.equal(norm(step.closed.bg), norm(theme.bg), `${step.name}: background ${step.closed.bg}`);
            assert.equal(norm(step.closed.color), norm(theme.ink), `${step.name}: text ${step.closed.color}`);
            assert.equal(norm(step.closed.border), norm(theme.border), `${step.name}: border ${step.closed.border}`);
            assert.equal(step.closed.value, final.value, `${step.name}: selection changed`);
            assert.ok(step.closed.anchor && Math.abs(step.closed.rect.left - step.closed.anchor.left) <= 2, `${step.name}: trigger left moved`);
            assert.ok(Math.abs(step.closed.rect.width - step.closed.anchor.width) <= 2, `${step.name}: trigger width moved`);
        }
        await cdp.screenshot('T3-mobile-theme-mirror');
        const flips = await cdp.evalFn(() => JSON.parse(wboBuildDiagnostic('dev')).themeFlips);
        assert.ok(flips.length >= 3, `themeFlips did not record real switches: ${JSON.stringify(flips)}`);
        t.diagnostic(JSON.stringify({ themeFlips: flips }));
    }, 'mobile=1');
});

test('H1: second global all view shows eight complete rows in the real sticky structure', async (t) => {
    const books = Array.from({ length: 8 }, (_, i) => `H1书${i}`);
    const seed = {
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
        pluginSettings: { autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'h1-a', name: 'H1分组' }], assignments: Object.fromEntries(books.map((name) => [name, 'h1-a'])),
            pinnedBooks: [], globalHiddenGroupIds: [], editorHiddenGroupIds: [] },
    };
    const measure = () => {
        const root = document.getElementById('h1-foreign');
        const list = root?.querySelector('[class*="-wi-global-selector-options"]');
        const bar = root?.querySelector('.wbo-foreign-dd-bar');
        const rows = [...(root?.querySelectorAll('.wbo-foreign-option, .wbo-dd-group-head') || [])];
        const rect = (el) => el?.getBoundingClientRect().toJSON() || null;
        const listRect = rect(list), barRect = rect(bar);
        const visibleTop = listRect && barRect ? Math.max(listRect.bottom - list.clientHeight, barRect.bottom) : null;
        return {
            scrollTop: list?.scrollTop ?? null, list: listRect, bar: barRect, visibleTop,
            windowH: listRect && visibleTop !== null ? Math.round(listRect.bottom - visibleTop) : null,
            rows: rows.map((row) => ({ top: row.getBoundingClientRect().top, bottom: row.getBoundingClientRect().bottom, height: row.getBoundingClientRect().height })),
            complete: rows.filter((row) => row.getBoundingClientRect().top >= (visibleTop ?? 0) - 1
                && row.getBoundingClientRect().bottom <= (listRect?.bottom ?? 0) + 1).length,
            cap: window.wboBuildDiagnostic ? JSON.parse(wboBuildDiagnostic('dev')).dropdownInstances.foreignGlobal?.cap : null,
        };
    };
    await withHost({ ...VIEWPORTS.desktop, width: 1699, height: 623, deviceScaleFactor: 1.5 }, seed, async (cdp) => {
        await cdp.evalFn((names) => {
            const style = document.createElement('style');
            style.textContent = '.h1-wi-global-selector-option{height:34.25px!important;min-height:34.25px!important;box-sizing:border-box}';
            document.head.append(style);
            const root = document.createElement('div'); root.id = 'h1-foreign'; root.className = 'h1-wi-global-selector-dropdown';
            root.style.cssText = 'position:fixed;left:40px;top:234px;width:420px;max-height:520px;z-index:30000;display:flex;flex-direction:column';
            root.innerHTML = '<div><input class="h1-wi-global-selector-search" type="search" placeholder="search"></div><div class="h1-wi-global-selector-options" style="overflow:auto;flex:1 1 auto"></div>';
            names.forEach((name, i) => { const row = document.createElement('div'); row.className = 'h1-wi-global-selector-option'; row.dataset.value = String(i); row.textContent = name; root.lastElementChild.append(row); });
            document.body.append(root);
            document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, books);
        await waitForCondition(cdp, () => document.querySelector('#h1-foreign .wbo-foreign-option'));
        await pause(300);
        const runtime = await assertCurrentPaperSources(cdp);
        const sample = await cdp.evalFn(measure);
        t.diagnostic(JSON.stringify({ version: runtime.version, loadedHashes: Object.fromEntries(Object.entries(runtime.files).map(([file, item]) => [file, item.hash])), sample }));
        await cdp.screenshot('H1-foreign-eight-rows');
        assert.ok(sample.cap, 'cap missing');
        assert.equal(sample.cap.N, 8);
        assert.ok(sample.complete >= 8, `only ${sample.complete}/8 complete rows (window ${sample.windowH}, cap ${JSON.stringify(sample.cap)})`);
        assert.equal(sample.scrollTop, 0);
    });
});

test('G1: a blurred translucent dropdown keeps its alpha and backdrop filter', async (t) => {
    const books = ['G1书甲', 'G1书乙', 'G1书丙'];
    const seed = {
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
        pluginSettings: { autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'g1-a', name: 'G1分组' }], assignments: Object.fromEntries(books.map((name) => [name, 'g1-a'])),
            pinnedBooks: [], globalHiddenGroupIds: [], editorHiddenGroupIds: [] },
    };
    await withHost(VIEWPORTS.desktop, seed, async (cdp) => {
        await cdp.evalFn((names) => {
            const style = document.createElement('style');
            style.textContent = '.g1-wi-global-selector-dropdown{background:rgba(240,240,245,0.55)!important;backdrop-filter:blur(6px)!important}'
                + '.g1-wi-global-selector-option{background:rgba(246,246,248,0.35)!important;backdrop-filter:blur(6px)!important}'
                + '.g1-wi-global-selector-options{backdrop-filter:blur(6px)!important}';
            document.head.append(style);
            const root = document.createElement('div'); root.id = 'g1-foreign'; root.className = 'g1-wi-global-selector-dropdown';
            root.style.cssText = 'position:fixed;left:40px;top:150px;width:400px;max-height:420px;z-index:30000;display:flex;flex-direction:column';
            root.innerHTML = '<div><input class="g1-wi-global-selector-search" type="search" placeholder="search"></div><div class="g1-wi-global-selector-options" style="overflow:auto"></div>';
            names.forEach((name, i) => { const row = document.createElement('div'); row.className = 'g1-wi-global-selector-option'; row.dataset.value = String(i); row.textContent = name; root.lastElementChild.append(row); });
            document.body.append(root);
            document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, books);
        await waitForCondition(cdp, () => document.querySelector('#g1-foreign .wbo-foreign-option'));
        await pause(300);
        const runtime = await assertCurrentPaperSources(cdp);
        const sample = await cdp.evalFn(() => {
            const root = document.getElementById('g1-foreign');
            const head = root.querySelector('.wbo-dd-group-head');
            const diag = JSON.parse(wboBuildDiagnostic('dev'));
            return { bg: diag.dropdownInstances.foreignGlobal?.background || null,
                rootStyle: getComputedStyle(root).backdropFilter, headBackdrop: head ? getComputedStyle(head).backdropFilter : null };
        });
        t.diagnostic(JSON.stringify({ version: runtime.version, loadedHashes: Object.fromEntries(Object.entries(runtime.files).map(([file, item]) => [file, item.hash])), sample }));
        assert.ok(sample.bg, 'background diagnostics missing');
        assert.ok(sample.bg.rootAlpha > 0.2 && sample.bg.rootAlpha < 0.95, `alpha flattened: root ${sample.bg.rootAlpha} list ${sample.bg.listAlpha}`);
        assert.match(sample.bg.backdropFilter || '', /blur\(6px\)/);
        assert.match(sample.rootStyle, /blur\(6px\)/);
        assert.match(sample.headBackdrop || '', /blur\(6px\)/);
        await cdp.screenshot('G1-glass-foreign');
    });
});

test('263 seam: primary, foreign and enhanced toolbars cover scrolling book rows continuously', async (t) => {
    const names = Array.from({ length: 32 }, (_, i) => `黑字接缝测试书${i}`);
    const samples = [];
    const folds = [];
    await withHost(VIEWPORTS.desktop, {
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(names.map(name => [name, { entries: {} }])),
        pluginSettings: { autoScanNewCharacters: false, nativeQuickActionsMode: 'split',
            groups: [{ id: 'seam-a', name: '测试分组甲' }, { id: 'seam-b', name: '测试分组乙' }],
            assignments: Object.fromEntries(names.map((name, i) => [name, i < 3 ? 'seam-a' : 'seam-b'])),
            pinnedBooks: [], globalHiddenGroupIds: [], editorHiddenGroupIds: [], foreignDropdownBar: true },
    }, async cdp => {
        const runtime = await assertCurrentPaperSources(cdp);
        for (const mode of ['primary', 'foreign', 'enhanced-direct', 'enhanced-wrapped']) {
            t.diagnostic(`opening ${mode}`);
            await cdp.evalFn((kind, books) => {
                const style = document.createElement('style');
                style.dataset.seamFixture = '1';
                style.textContent = `
                    :root { --SmartThemeBlurTintColor:#e9e1ef; --SmartThemeBodyColor:#111; }
                    .select2-dropdown { background:#e9e1ef;color:#111; }
                    #seam-foreign {background:#e9e1ef;color:#111;display:flex;flex-direction:column;overflow:hidden}
                    .seam-root {position:fixed;top:110px;left:40px;width:540px;height:340px;max-height:340px;z-index:30000;background:#e9e1ef;color:#111;box-sizing:border-box;overflow:auto}
                    .gr-option {min-height:36px;line-height:24px;padding:6px 8px;color:#111;box-sizing:border-box}
                    .gr-search-box {position:sticky;top:0;padding:6px 8px;background:#e9e1ef}
                    .gr-search-input {width:100%;min-height:34px;box-sizing:border-box;margin:0}
                    .seam-root .gr-options {height:340px;overflow:auto;background:#e9e1ef}
                    .probe-wi-global-selector-option {min-height:36px;color:#111;line-height:24px}
                `;
                document.head.append(style);
                document.querySelectorAll('.seam-root').forEach(el => el.remove());
                jQuery('#world_info').select2('close');
                document.getElementById('WIMultiSelector').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
                if (kind === 'primary') { jQuery('#world_info').select2('open'); return; }
                const root = document.createElement('div');
                root.className = 'seam-root';
                if (kind === 'foreign') {
                    root.id = 'seam-foreign';
                    root.classList.add('probe-wi-global-selector-dropdown');
                    root.innerHTML = '<div class="probe-wi-global-selector-search-box" style="padding:6px 8px;flex:none"><input class="probe-wi-global-selector-search" type="search" style="width:100%;min-height:34px;margin:0"></div><div class="probe-wi-global-selector-options" style="overflow:auto;flex:1"></div>';
                    for (const [i, name] of books.entries()) {
                        const row = document.createElement('div');
                        row.className = 'probe-wi-global-selector-option';row.dataset.value=String(i);row.textContent=name;
                        root.lastElementChild.append(row);
                    }
                } else {
                    style.setAttribute('data-gr-dropdown-style', '');
                    root.id = 'gr-global-dropdown-container';root.classList.add('gr-container-enhanced', 'open');
                    root.dataset.wboSourceRole = 'global';
                    const host = document.createElement('div');host.className='gr-options-container';
                    for (const [i, name] of books.entries()) {
                        const row=document.createElement('div');row.className='gr-option';row.dataset.value=String(i);row.textContent=name;host.append(row);
                    }
                    if (kind === 'enhanced-wrapped') {
                        root.innerHTML='<div class="gr-options"><div class="gr-search-box"><input class="gr-search-input" type="search"></div></div>';
                        root.firstElementChild.append(host);
                    } else root.append(host);
                }
                document.body.append(root);
                document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            }, mode, names);
            try {
                await waitForCondition(cdp, () => !!document.querySelector('.wbo-global-dd-bar,.wbo-foreign-dd-bar,.wbo-pop-filter-bar'));
            } catch (error) {
                t.diagnostic(JSON.stringify(await cdp.evalFn(()=>JSON.parse(wboBuildDiagnostic('dev')).nativeEntries.foreignGrouping)));
                throw error;
            }
            await pause(350);
            for (const fraction of [0, 0.12, 0.5, 1]) {
                const sample = await cdp.evalFn(async (kind, amount) => {
                    const root=document.querySelector(kind==='primary'?'.select2-dropdown':kind==='foreign'?'#seam-foreign':'#gr-global-dropdown-container');
                    const bar=root.querySelector('.wbo-dd-filter-bar');
                    const search=[...root.querySelectorAll('.wbo-global-search,.probe-wi-global-selector-search,.wbo-pop-search,.gr-search-input,.select2-search__field')].find(el=>el.getBoundingClientRect().height>0);
                    const list=root.querySelector('.select2-results__options,.probe-wi-global-selector-options,.gr-options-container');
                    let scroller=list;
                    while(scroller!==root && !(/auto|scroll/.test(getComputedStyle(scroller).overflowY)&&scroller.scrollHeight>scroller.clientHeight)) scroller=scroller.parentElement;
                    scroller.scrollTop=(scroller.scrollHeight-scroller.clientHeight)*amount;
                    scroller.dispatchEvent(new Event('scroll',{bubbles:true}));
                    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                    const s=search.getBoundingClientRect(),b=bar.getBoundingClientRect();
                    const rowSelector='.gr-option,.probe-wi-global-selector-option,li.select2-results__option:not(.select2-results__option--group),.wbo-dd-group-head';
                    const hits=[];
                    // Include the input's rounded corners, its lower padding and the bar's upper edge.
                    for(let y=root.getBoundingClientRect().top+root.clientTop;y<Math.max(s.bottom,b.top)+3;y+=1) {
                        for(let x=Math.ceil(b.left+2);x<b.right-2;x+=8) {
                            const hit=document.elementFromPoint(x,y);
                            if(hit?.closest(rowSelector) && !hit.closest('.wbo-dd-filter-bar,.wbo-enhanced-sticky')) hits.push([x,y,hit.tagName]);
                        }
                    }
                    const read=el=>{const cs=getComputedStyle(el),r=el.getBoundingClientRect();return {tag:el.tagName,classes:el.className,position:cs.position,top:cs.top,z:cs.zIndex,bg:cs.backgroundColor,image:cs.backgroundImage,height:r.height};};
                    return {mode:kind, fraction:amount,searchBottom:s.bottom,barTop:b.top,gap:b.top-s.bottom,scrollTop:scroller.scrollTop,
                        search:read(search),bar:read(bar),parent:read(bar.parentElement),scroll:read(scroller),rowHeights:[...list.querySelectorAll(rowSelector)].filter(el=>el.getClientRects().length).slice(0,8).map(el=>el.getBoundingClientRect().height),
                        rowHits:hits.length,firstHits:hits.slice(0,4)};
                }, mode, fraction);
                samples.push(sample);
                t.diagnostic(JSON.stringify({ version: runtime.version, loadedHashes: Object.fromEntries(Object.entries(runtime.files).map(([file, item]) => [file, item.hash])), sample }));
                const screenshot = await cdp.screenshot(`263-seam-${mode}-${fraction}`);
                if (mode.startsWith('enhanced') && fraction >= 0.5) {
                    const before = readFileSync(screenshot).toString('base64');
                    const regions = await cdp.evalFn(() => {
                        const root = document.getElementById('gr-global-dropdown-container');
                        const box = root.getBoundingClientRect();
                        const regions = [...root.querySelectorAll('.wbo-dd-group-head')]
                            .map(head => ({ ...head.getBoundingClientRect().toJSON(),
                                background: getComputedStyle(head).backgroundColor,
                                inline: head.style.backgroundColor,
                                scriptBg: getComputedStyle(root).getPropertyValue('--wbo-script-bg') }))
                            .filter(r => r.top >= box.top && r.bottom <= box.bottom);
                        root.querySelectorAll('.gr-option').forEach(row => {
                            row.dataset.probeVisibility = row.style.visibility;
                            row.style.visibility = 'hidden';
                        });
                        return regions;
                    });
                    const withoutBooks = await cdp.send('Page.captureScreenshot', { format: 'png' });
                    const glyphPixels = await cdp.evalFn(async (visible, hidden, boxes) => {
                        const pixels = async data => {
                            const image = new Image(); image.src = 'data:image/png;base64,' + data;
                            await image.decode();
                            const canvas = document.createElement('canvas');
                            canvas.width = image.width; canvas.height = image.height;
                            const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
                            return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width };
                        };
                        const [a, b] = await Promise.all([pixels(visible), pixels(hidden)]);
                        let changed = 0;
                        for (const box of boxes) {
                            for (let y = Math.ceil(box.top + 6); y < box.bottom - 6; y++) {
                                for (let x = Math.ceil(box.left + 10); x < box.right - 10; x++) {
                                    const i = (y * a.width + x) * 4;
                                    if ([0, 1, 2].some(c => Math.abs(a.data[i + c] - b.data[i + c]) > 12)) changed++;
                                }
                            }
                        }
                        document.querySelectorAll('.gr-option[data-probe-visibility]').forEach(row => {
                            row.style.visibility = row.dataset.probeVisibility;
                            delete row.dataset.probeVisibility;
                        });
                        return changed;
                    }, before, withoutBooks.data, regions);
                    t.diagnostic(JSON.stringify({ mode, fraction, headGlyphPixels: glyphPixels, regions }));
                    assert.equal(glyphPixels, 0, 'book glyphs must not paint through an opaque heading');
                }
            }
            if (mode === 'enhanced-direct' || mode === 'enhanced-wrapped') {
                await cdp.evalFn(()=>document.querySelector('.wbo-pop-filter-bar [data-wbo-pill="seam-a"]').click());
                for (const rebuild of [false, true]) {
                    if (rebuild) await cdp.evalFn(async()=>{
                        const native=await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
                        const root=document.getElementById('gr-global-dropdown-container');
                        root.hidden=true;await new Promise(resolve=>requestAnimationFrame(resolve));root.hidden=false;
                        delete root.dataset.wboPopoverReady;
                        native.enhanceCustomDropdownPopover(root);
                    });
                    for (let click=0;click<2;click++) {
                        await cdp.clickSelector('.wbo-pop-section[data-wbo-dd-group="seam-a"] > .wbo-dd-group-head');
                        const fold=await cdp.evalFn(()=>{
                            const root=document.getElementById('gr-global-dropdown-container');
                            const section=root.querySelector('.wbo-pop-section[data-wbo-dd-group="seam-a"]');
                            const rows=[...section.querySelectorAll('.gr-option')];
                            const settings=SillyTavern.getContext().extensionSettings.worldbook_organizer;
                            return {active:root._wboPopState.getActivePillId(),aria:section.firstElementChild.getAttribute('aria-expanded'),
                                rowsTotal:rows.length,rowsVisible:rows.filter(el=>el.getClientRects().length).length,
                                single:settings.dropdownCollapsedSingle['seam-a'],all:settings.dropdownCollapsed['seam-a']};
                        });
                        folds.push({...fold,rebuild,click});t.diagnostic(JSON.stringify(folds.at(-1)));
                    }
                }
                await cdp.evalFn(async()=>{
                    const root=document.getElementById('gr-global-dropdown-container');
                    const native=await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
                    delete root.dataset.wboPopoverReady;native.enhanceCustomDropdownPopover(root);
                    root.querySelector('[data-wbo-pill="__all__"]').click();
                });
                for(let click=0;click<2;click++) {
                    await cdp.clickSelector('.wbo-pop-section[data-wbo-dd-group="seam-a"] > .wbo-dd-group-head');
                    const result=await cdp.evalFn(()=>{
                        const root=document.getElementById('gr-global-dropdown-container'),head=root.querySelector('.wbo-pop-section[data-wbo-dd-group="seam-a"] > .wbo-dd-group-head');
                        const rows=[...head.parentElement.querySelectorAll('.gr-option')];
                        const settings=SillyTavern.getContext().extensionSettings.worldbook_organizer;
                        const dev=JSON.parse(wboBuildDiagnostic('dev'));
                        return {active:root._wboPopState.getActivePillId(),all:settings.dropdownCollapsed['seam-a'],single:settings.dropdownCollapsedSingle['seam-a'],
                            visible:rows.filter(el=>el.getClientRects().length).length,icon:head.querySelector('[data-wbo-fold-icon]')?.dataset.wboFoldDirection,
                            instance:dev.dropdownInstances.enhancedGlobal};
                    });t.diagnostic(JSON.stringify({direction:'single-to-all',click,result}));
                    assert.equal(result.all,click===0);assert.equal(result.single,false);assert.equal(result.visible,click===0?0:3);
                    assert.equal(result.icon,click===0?'right':'down');
                }
            }
            if(mode==='enhanced-wrapped') {
                const surface=await cdp.evalFn(async()=>{
                    const root=document.getElementById('gr-global-dropdown-container');
                    root.style.setProperty('background','transparent','important');
                    root.querySelector('.gr-options').style.setProperty('background','transparent','important');
                    root.querySelector('.gr-options-container').style.setProperty('background','transparent','important');
                    root.style.setProperty('--SmartThemeBlurTintColor','rgba(233,225,239,0)');
                    root.style.setProperty('--SmartThemeChatTintColor','rgba(233,225,239,.3)');
                    const native=await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');native.enhanceCustomDropdownPopover(root);
                    return {root:getComputedStyle(root).backgroundColor,list:getComputedStyle(root.querySelector('.gr-options-container')).backgroundColor,
                        toolbar:getComputedStyle(root.querySelector('.wbo-enhanced-sticky')).backgroundColor,
                        head:getComputedStyle(root.querySelector('.wbo-dd-group-head')).backgroundColor};
                });t.diagnostic(JSON.stringify({transparentLavender:surface}));
                assert.equal(surface.root,'rgba(0, 0, 0, 0)');
                assert.ok([surface.list,surface.toolbar,surface.head].every(color=>color==='rgb(233, 225, 239)'),JSON.stringify(surface));
                await cdp.screenshot('263-enhanced-lavender-transparent-root');
            }
        }
    });
    assert.ok(samples.every(sample=>sample.rowHits===0), JSON.stringify(samples.filter(sample=>sample.rowHits)));
    assert.ok(folds.every(fold=>fold.rowsTotal===3 && fold.rowsVisible===(fold.click===0?0:3) && fold.single===(fold.click===0)),JSON.stringify(folds));
});

test('263 mobile editor: narrower anchored sheet, consistent character lines and spaced expanded pills', async t => {
    const books=['短原书','角色原书非常长且必须保留可区分结尾（1）','角色原书非常长且必须保留可区分结尾（2）',...Array.from({length:12},(_,i)=>`普通书${i}`)];
    await withHost({...VIEWPORTS.mobile,name:'440x860',width:440,height:860},{
        characters:books.slice(0,3).map((world,i)=>({avatar:`seam-${i}.png`,name:'五字角色名称',data:{extensions:{world}}})),
        selected_world_info:[books[0]],worldbooks:Object.fromEntries(books.map(name=>[name,{entries:{}}])),
        pluginSettings:{autoScanNewCharacters:false,showCharBooks:true,hideCharBooksByDefault:false,editorHiddenGroupIds:[],
            charBookTitleMode:'char_only',groups:Array.from({length:12},(_,i)=>({id:'pack-'+i,name:i%2?'较长测试分组'+i:'测试'+i})),
            assignments:Object.fromEntries(books.slice(3).map((name,i)=>[name,'pack-'+i]))},
    },async cdp=>{
        await waitForCondition(cdp,()=>document.getElementById('wbo-mobile-editor-trigger'));
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp,()=>document.querySelector('#wbo-mp-list .wbo-mp-row-sub'));
        const readRows=()=>cdp.evalFn(()=>{
            const pop=document.querySelector('.wbo-mp-popover'),list=document.getElementById('wbo-mp-list');
            const rows=[...list.querySelectorAll('.wbo-mp-row')].filter(el=>el.querySelector('.wbo-mp-row-sub'));
            const box=el=>el.getBoundingClientRect().toJSON();
            return {width:pop.getBoundingClientRect().width,popup:box(pop),trigger:box(document.getElementById('wbo-mobile-editor-trigger')),
                rows:rows.map(el=>({height:el.clientHeight,scroll:el.scrollHeight,title:box(el.querySelector('.wbo-mp-row-title')),
                    sub:box(el.querySelector('.wbo-mp-row-sub')),text:el.querySelector('.wbo-mp-row-sub').textContent,
                    line: getComputedStyle(el.querySelector('.wbo-mp-row-text')).flexDirection})),cap:list._wboCapInfo};
        });
        const initial=await readRows();t.diagnostic(JSON.stringify(initial));
        const button=()=>cdp.evalFn(()=>document.getElementById('wbo-mp-expand').getBoundingClientRect().toJSON());
        const before=await button();await cdp.clickSelector('#wbo-mp-expand');
        const packing=await cdp.evalFn(()=>{
            const rail=document.getElementById('wbo-mp-pills'),button=document.getElementById('wbo-mp-expand');
            const rows=[];
            for(const el of rail.querySelectorAll('.wbo-pill')) {
                const r=el.getBoundingClientRect();let row=rows.find(row=>Math.abs(row.top-r.top)<1);
                if(!row) rows.push(row={top:r.top,bottom:r.bottom,count:0,firstWidth:r.width,right:r.right});
                row.count++;row.right=r.right;row.bottom=Math.max(row.bottom,r.bottom);
            }
            return {rows,railRight:rail.getBoundingClientRect().right,button:button.getBoundingClientRect().toJSON(),gutter:!!rail.querySelector('.wbo-pills-gutter')};
        });t.diagnostic(JSON.stringify(packing));
        assert.ok(initial.width>=340 && initial.width<=350,JSON.stringify(initial.popup));
        assert.ok(initial.rows.length>=2);
        assert.ok(initial.rows.every(row=>row.line==='row' && Math.abs((row.title.top+row.title.height/2)-(row.sub.top+row.sub.height/2))<=2 && row.scroll<=row.height+1),JSON.stringify(initial.rows));
        assert.ok(initial.rows.some(row=>row.text.includes('（1）'))&&initial.rows.some(row=>row.text.includes('（2）')));
        assert.ok(packing.gutter);
        assert.ok(Math.abs(before.top-packing.button.top)<=1 && Math.abs(before.left-packing.button.left)<=1);
        assert.ok(packing.rows.length>=3);
        assert.ok(packing.rows.slice(1).every((row,i)=>row.top-packing.rows[i].bottom>=4 && row.top-packing.rows[i].bottom<=6),JSON.stringify(packing.rows));
        await cdp.screenshot('263-mobile-editor-lines-and-packing');
        await cdp.evalFn(()=>{
            const pop=document.querySelector('.wbo-mp-popover');pop.style.setProperty('width','210px','important');pop.style.setProperty('min-width','0','important');
            document.querySelector('[data-mp-toggle="__char__"]').click();document.querySelector('[data-mp-toggle="__char__"]').click();
        });
        const narrow=await readRows();t.diagnostic(JSON.stringify({narrow}));
        assert.ok(narrow.cap.listBottom<=narrow.popup.bottom+1,JSON.stringify({listBottom:narrow.cap.listBottom,popupBottom:narrow.popup.bottom}));
        assert.ok(narrow.rows.every(row=>row.line==='column' && row.height>=48 && row.scroll<=row.height+1),JSON.stringify(narrow));
        assert.ok(Math.max(...narrow.rows.map(row=>row.height))-Math.min(...narrow.rows.map(row=>row.height))<=1);
        assert.ok(narrow.rows.some(row=>row.text.includes('（1）'))&&narrow.rows.some(row=>row.text.includes('（2）')));
        await cdp.screenshot('263-mobile-editor-narrow-two-lines');
    },'mobile=1');
});

test('desktop ordinary editor: character book names have breathing room and row dividers', async t => {
    const charBooks = [
        '秋庭设定长篇（主）',
        '同名角色设定长篇（1）',
        '同名角色设定长篇（2）',
        '第四位角色原书名称',
    ];
    const owners = ['第一位角色', '第二位角色', '第三位角色', '第四位角色'];
    const seed = {
        ...ordinaryToolbarSeed,
        characters: charBooks.map((world, i) => ({
            avatar: `spacing-${i}.png`, name: owners[i],
            data: { name: owners[i], extensions: { world } },
        })),
        worldbooks: { ...ordinaryToolbarSeed.worldbooks, ...Object.fromEntries(charBooks.map(name => [name, { entries: {} }])) },
        pluginSettings: {
            ...ordinaryToolbarSeed.pluginSettings,
            autoScanNewCharacters: false, hideCharBooksByDefault: false, showCharBooks: true,
            charBookTitleMode: 'char_with_sub', showNativeOptgroups: true,
            pinCurrentChatCharBookInEditor: true,
            editorHiddenGroupIds: [], globalHiddenGroupIds: [], dropdownCollapsed: {}, dropdownCollapsedSingle: {},
        },
    };
    await withHost(VIEWPORTS.desktop, seed, async cdp => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"] .wbo-s2-char-row')));
        await cdp.evalFn(() => {
            document.documentElement.style.setProperty('--SmartThemeBorderColor', 'transparent');
        });
        const metrics = await cdp.evalFn(names => {
            const dropdown = document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"]');
            const search = dropdown?.querySelector('.select2-search__field');
            const roleGroup = [...(dropdown?.querySelectorAll('li.select2-results__option--group') || [])]
                .find(group => group.textContent.includes('角色世界书'));
            const rows = [...(roleGroup?.querySelectorAll('li.select2-results__option') || [])]
                .filter(row => row.querySelector('.wbo-s2-item.wbo-s2-char-row'));
            const pick = row => {
                const item = row.querySelector('.wbo-s2-item.wbo-s2-char-row');
                const title = item?.querySelector('.wbo-s2-title');
                const sub = item?.querySelector('.wbo-s2-sub');
                const rect = row.getBoundingClientRect();
                const titleRect = title?.getBoundingClientRect();
                const subRect = sub?.getBoundingClientRect();
                const itemStyle = getComputedStyle(item);
                return {
                    world: item?.dataset.wboWorld || '', title: title?.textContent || '', sub: sub?.textContent || '',
                    height: rect.height, top: rect.top, bottom: rect.bottom,
                    titleSubGap: subRect && titleRect ? subRect.left - titleRect.right : null,
                    itemShadow: itemStyle.boxShadow, itemBorderBottom: itemStyle.borderBottomWidth,
                    itemBorderColor: itemStyle.borderBottomColor,
                };
            };
            const regularRow = [...(dropdown?.querySelectorAll('.wbo-s2-item:not(.wbo-s2-char-row)') || [])]
                .find(item => item.dataset.wboWorld === '普通回归书0')?.closest('li.select2-results__option');
            const regularItem = regularRow?.querySelector('.wbo-s2-item');
            const primaryItem = [...(dropdown?.querySelectorAll('.wbo-s2-item.wbo-s2-char-row') || [])]
                .find(item => item.dataset.wboWorld === names[0]);
            const primaryGroup = primaryItem?.closest('li[data-wbo-dd-group]');
            const primaryRow = primaryItem?.closest('li.select2-results__option');
            return {
                role: dropdown?.dataset.wboInstanceRole || '',
                searchValue: search?.value ?? null,
                themeBorderToken: getComputedStyle(document.documentElement).getPropertyValue('--SmartThemeBorderColor').trim(),
                dropdownInkToken: getComputedStyle(dropdown).getPropertyValue('--wbo-dropdown-ink').trim(),
                groupLabel: roleGroup?.querySelector(':scope > .select2-results__group')?.textContent.trim() || '',
                groupId: roleGroup?.getAttribute('data-wbo-dd-group') || '',
                rows: rows.map(pick),
                primary: primaryItem && primaryRow ? {
                    world: primaryItem.dataset.wboWorld,
                    groupId: primaryGroup?.getAttribute('data-wbo-dd-group') || '',
                    height: primaryRow.getBoundingClientRect().height,
                    gap: primaryItem.querySelector('.wbo-s2-sub')?.getBoundingClientRect().left
                        - primaryItem.querySelector('.wbo-s2-title')?.getBoundingClientRect().right,
                    shadow: getComputedStyle(primaryItem).boxShadow,
                } : null,
                ordinary: regularItem ? {
                    world: regularItem.dataset.wboWorld,
                    shadow: getComputedStyle(regularItem).boxShadow,
                    borderBottom: getComputedStyle(regularItem).borderBottomWidth,
                    height: regularRow.getBoundingClientRect().height,
                } : null,
            };
        }, charBooks);
        t.diagnostic(JSON.stringify(metrics));
        assert.equal(metrics.role, 'editor');
        assert.equal(metrics.searchValue, '', 'ordinary desktop fixture must be opened without text search');
        assert.equal(metrics.themeBorderToken, 'transparent');
        assert.notEqual(metrics.dropdownInkToken, 'transparent');
        assert.equal(metrics.groupId, '__char__', `role rows must be measured beneath the actual custom group parent: ${JSON.stringify(metrics)}`);
        assert.match(metrics.groupLabel, /角色世界书\s*\(3\)/);
        assert.ok(metrics.rows.length >= 3, `expected three or more actual character rows inside the role group: ${JSON.stringify(metrics)}`);
        assert.deepEqual(metrics.rows.map(row => row.title).sort(), owners.slice(1).sort(),
            `character names remain visible with their original book names: ${JSON.stringify(metrics.rows)}`);
        assert.ok(metrics.rows.every(row => Math.abs(row.height - 34) <= 1), `desktop role row outer heights must be compact at 34px: ${JSON.stringify(metrics.rows)}`);
        assert.ok(Math.max(...metrics.rows.map(row => row.height)) - Math.min(...metrics.rows.map(row => row.height)) <= 1,
            `same-group role rows must keep a height spread of at most 1px: ${JSON.stringify(metrics.rows)}`);
        assert.ok(metrics.rows.slice(1).every((row, i) => Math.abs(row.top - metrics.rows[i].bottom) <= 1), `role rows must keep their original adjacency without added margins: ${JSON.stringify(metrics.rows)}`);
        assert.ok(metrics.rows.every(row => row.titleSubGap >= 8 && row.titleSubGap <= 10), `title/subtitle visual gap should be 8–10px: ${JSON.stringify(metrics.rows)}`);
        assert.ok(metrics.rows.every(row => {
            const shadowDivider = row.itemShadow.includes('inset') && row.itemShadow.includes('color(srgb')
                && row.itemShadow.includes('/ 0.16');
            const borderDivider = parseFloat(row.itemBorderBottom) >= 1 && !row.itemBorderColor.endsWith(', 0)');
            return shadowDivider || borderDivider;
        }),
            `each character item needs a visible in-row theme divider: ${JSON.stringify(metrics.rows)}`);
        assert.ok(metrics.primary && metrics.primary.groupId !== '__char__' && Math.abs(metrics.primary.height - 34) <= 1
            && Math.abs(metrics.primary.gap - 6) <= 1 && metrics.primary.shadow === 'none',
        `the top bare role book keeps compact desktop geometry and original styling: ${JSON.stringify(metrics.primary)}`);
        assert.ok(metrics.rows.some(row => row.sub.includes('（1）')) && metrics.rows.some(row => row.sub.includes('（2）')),
            `two same-title books must retain distinguishable suffixes: ${JSON.stringify(metrics.rows)}`);
        assert.ok(metrics.ordinary && !metrics.ordinary.shadow.includes('inset') && metrics.ordinary.borderBottom === '0px',
            `ordinary group rows must not inherit the character divider: ${JSON.stringify(metrics.ordinary)}`);
        await cdp.clickSelector('.select2-dropdown[data-wbo-instance-role="editor"] .wbo-s2-item[data-wbo-world="同名角色设定长篇（1）"] .wbo-s2-title');
        const selected = await cdp.evalFn(() => [...document.getElementById('world_editor_select').selectedOptions]
            .map(option => option.textContent.trim()));
        assert.ok(selected.includes('同名角色设定长篇（1）'), `character book row must remain selectable: ${JSON.stringify(selected)}`);
    });
});

test('263 global pill expansion uses full later rows and keeps one button fixed', async t => {
    await withHost(VIEWPORTS.desktop,{},async cdp=>{
        const samples=[];
        for(const kind of ['wbo-global-dd-bar','wbo-foreign-dd-bar']) {
            const sample=await cdp.evalFn(async type=>{
                document.getElementById('pack263')?.remove();
                const native=await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
                const root=document.createElement('div');root.id='pack263';root.style='position:fixed;top:250px;left:40px;width:440px;z-index:30001;background:#e9e1ef;color:#111';document.body.append(root);
                const groups=Array.from({length:15},(_,i)=>({id:'pack-'+i,label:i%2?'较长普通分组'+i:'短组'+i}));
                const {barEl,scrollEl}=native.createDropdownFilterBar(groups,'__all__',type,{namesOnly:true});root.append(barEl);
                await new Promise(resolve=>setTimeout(resolve,100));
                const button=barEl.querySelector('.wbo-pill-expand-btn');
                const before=button.getBoundingClientRect().toJSON();button.click();
                await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                const rows=[];
                for(const el of barEl.querySelectorAll('.wbo-dd-pill')) {
                    const r=el.getBoundingClientRect();let row=rows.find(row=>Math.abs(row.top-r.top)<1);
                    if(!row) rows.push(row={top:r.top,bottom:r.bottom,count:0,firstWidth:r.width,right:r.right});
                    row.count++;row.bottom=Math.max(row.bottom,r.bottom);row.right=r.right;
                }
                const expanded=button.getBoundingClientRect().toJSON(),bar=barEl.getBoundingClientRect();
                const result={type,before,expanded,rows,right:bar.right-8,buttons:barEl.querySelectorAll('.wbo-pill-expand-btn').length};
                button.click();scrollEl.scrollLeft=scrollEl.scrollWidth;
                result.rightError=Math.abs(scrollEl.scrollLeft-(scrollEl.scrollWidth-scrollEl.clientWidth));
                return result;
            },kind);samples.push(sample);t.diagnostic(JSON.stringify(sample));
        }
        assert.ok(samples.every(s=>s.buttons===1 && s.rightError<=2));
        assert.ok(samples.every(s=>Math.abs(s.before.top-s.expanded.top)<=1 && Math.abs(s.before.left-s.expanded.left)<=1));
        assert.ok(samples.every(s=>s.rows.slice(1).every((row,i)=>row.top-s.rows[i].bottom>=4 && row.top-s.rows[i].bottom<=6)),JSON.stringify(samples));
        assert.ok(samples.every(s=>s.rows.slice(1).every((row,i)=>row.firstWidth+5>(i===0?s.right-34:s.right)-s.rows[i].right)),JSON.stringify(samples));
    });
});

test('263 iOS native global tap without a synthesized click opens once and respects cancel/remove', async t=>{
    await withHost({...VIEWPORTS.mobile,width:440,height:860},comboSeed,async cdp=>{
        const attempts=[];
        await cdp.evalFn(()=>{
            const marker=document.createElement('style');marker.setAttribute('data-gr-dropdown-style','');document.head.append(marker);
            if(!jQuery('#world_info').data('select2'))jQuery('#world_info').select2({width:'100%',closeOnSelect:false});
            const selection=jQuery('#world_info').data('select2').$container[0].querySelector('.select2-selection');
            selection.id='native-global-tap263';
            window.tap263=(kind='tap')=>{
                const target=kind==='label'?selection.querySelector('.select2-selection__choice')||selection:selection;
                const box=target.getBoundingClientRect();
                const init={bubbles:true,pointerId:263,pointerType:'touch',clientX:box.left+Math.min(10,box.width/2),clientY:box.top+box.height/2};
                target.dispatchEvent(new PointerEvent('pointerdown',init));
                if(kind==='drag') target.dispatchEvent(new PointerEvent('pointermove',{...init,clientX:init.clientX+25}));
                target.dispatchEvent(new PointerEvent(kind==='cancel'?'pointercancel':'pointerup',init));
            };
        });
        for(const kind of ['tap','label']) {
            await cdp.evalFn(kind=>window.tap263(kind),kind);await pause(550);
            const sample=await cdp.evalFn(()=>{
                const root=document.querySelector('.select2-dropdown'),r=root?.getBoundingClientRect();
                const list=root?.querySelector('.select2-results__options'),l=list?.getBoundingClientRect();
                const first=[...root?.querySelectorAll('li[role="option"]')||[]].find(el=>el.getClientRects().length)?.getBoundingClientRect();
                return {open:!!r?.width&&!!r?.height,bars:root?.querySelectorAll('.wbo-global-dd-bar').length||0,
                    rows:root?.querySelectorAll('[data-wbo-world],.wbo-s2-item').length||0,
                    firstComplete:!!first && first.top>=l.top-1 && first.bottom<=Math.min(l.bottom,r.bottom)+1,
                    selected:document.getElementById('world_info').selectedOptions.length,attempt:JSON.parse(wboBuildDiagnostic('dev')).globalOpenAttempts};
            });t.diagnostic(JSON.stringify({kind,sample}));
            attempts.push(sample);
            assert.equal(sample.selected,1);
            await cdp.evalFn(()=>jQuery('#world_info').select2('close'));
        }
        for(const kind of ['cancel','drag']) {
            await cdp.evalFn(kind=>window.tap263(kind),kind);await pause(550);
            assert.equal(await cdp.evalFn(()=>!!document.querySelector('.select2-dropdown')),false,kind);
        }
        await cdp.evalFn(()=>{
            const selection=document.getElementById('native-global-tap263'),remove=document.createElement('button');
            remove.className='select2-selection__choice__remove';remove.textContent='×';selection.append(remove);
            remove.addEventListener('click',event=>{event.stopPropagation();for(const option of document.getElementById('world_info').options)option.selected=false;jQuery('#world_info').trigger('change');});
            remove.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch',pointerId:264}));
            remove.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerType:'touch',pointerId:264}));remove.click();
        });await pause(550);
        assert.deepEqual(await cdp.evalFn(()=>[document.getElementById('world_info').selectedOptions.length,!!document.querySelector('.select2-dropdown')]),[0,false]);
        await cdp.evalFn(()=>window.tap263('tap'));await pause(550);
        assert.ok(await cdp.evalFn(()=>!!document.querySelector('.wbo-global-dd-bar')));
        await cdp.evalFn(()=>jQuery('#world_info').select2('close'));
        // A zero-size enhanced shell must not suppress recovery of a legitimate enhanced click.
        await cdp.evalFn(()=>{
            const display=document.createElement('div');display.className='gr-select2-display';display.dataset.grSelectId='world_info';display.textContent='全局';
            document.getElementById('WIMultiSelector').append(display);
            const zero=document.createElement('div');zero.id='gr-global-dropdown-container';zero.style.cssText='position:fixed;width:0!important;height:0!important;padding:0!important;border:0!important;overflow:hidden';document.body.append(zero);
            display.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}));display.click();
        });await pause(350);
        const zeroRecovered=await cdp.evalFn(()=>{const r=document.querySelector('.select2-dropdown')?.getBoundingClientRect();return Boolean(r?.width>0&&r?.height>0);});
        t.diagnostic(JSON.stringify({zeroRecovered}));
        assert.ok(attempts.every(sample=>sample.open&&sample.bars===1&&sample.rows>0&&sample.firstComplete)&&zeroRecovered,JSON.stringify({attempts,zeroRecovered}));
    },'mobile=1');
});

test('390x844: the diagnostic menu is clamped into the viewport and the button toggles it', async () => {
    await withHost(VIEWPORTS.mobile, {}, async (cdp) => {
        await openManager(cdp);
        await cdp.clickSelector('#wbo-manager-overlay [data-action="open-settings-modal"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-modal-diag-btn')));
        await cdp.evalFn(() => document.querySelector('#wbo-modal-diag-btn').click());
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-diag-menu')));
        await pause(40);
        const first = await cdp.evalFn(() => {
            const menu = document.getElementById('wbo-diag-menu');
            const button = document.querySelector('#wbo-modal-diag-btn');
            const m = menu.getBoundingClientRect();
            const b = button.getBoundingClientRect();
            return {
                items: [...menu.querySelectorAll('[data-diag]')].map((el) => el.getAttribute('data-diag')),
                inViewport: m.top >= 0 && m.left >= 0 && m.bottom <= innerHeight + 1 && m.right <= innerWidth + 1,
                aboveButton: m.bottom <= b.top + 2,
                rect: { top: m.top, right: m.right, bottom: m.bottom, left: m.left, vw: innerWidth, vh: innerHeight },
            };
        });
        assert.deepEqual(first.items, ['upload', 'dev', 'env']);
        assert.equal(first.inViewport, true, `diagnostic menu must be inside the viewport: ${JSON.stringify(first.rect)}`);
        assert.equal(first.aboveButton, true, `diagnostic menu must sit above its button: ${JSON.stringify(first.rect)}`);
        // A real touch tap is pointerdown → pointerup → click. The outside-close handler must not
        // eat the button's own pointerdown and then let the click recreate the menu.
        await cdp.evalFn(() => {
            const button = document.querySelector('#wbo-modal-diag-btn');
            button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
            button.click();
        });
        await waitForCondition(cdp, () => !document.getElementById('wbo-diag-menu'));
    }, 'mobile=1');
});

async function duplicateGlobalSelect(cdp) {
    return cdp.evalFn(() => {
        const first = document.getElementById('world_info');
        if (!first) return { ok: false, count: 0 };
        const second = first.cloneNode(true);
        // Reproduce the real duplicate-id situation: getElementById() can only ever see the first.
        second.id = 'world_info';
        second.removeAttribute('data-select2-id');
        second.removeAttribute('data-wbo-global-decorated');
        second.removeAttribute('style');
        second.classList.remove('select2-hidden-accessible');
        second.dataset.wboTestClone = '1';
        for (const option of second.options) option.selected = false;
        first.insertAdjacentElement('afterend', second);
        window.jQuery(second).select2({
            width: '100%',
            closeOnSelect: false,
            allowClear: true,
            placeholder: 'No Worlds active. Click here to select.',
        });
        return { ok: true, count: document.querySelectorAll('#world_info').length };
    });
}

test('a duplicated global select is decorated lazily on open', async () => {
    await withHost(VIEWPORTS.desktop, comboSeed, async (cdp) => {
        const created = await duplicateGlobalSelect(cdp);
        assert.equal(created.ok, true);
        assert.equal(created.count, 2, 'the fixture must really contain two duplicate-id boxes');
        await cdp.evalFn(() => {
            const second = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            window.jQuery(second).select2('open');
        });
        await waitForCondition(cdp, () => {
            const second = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            const inst = window.jQuery(second).data('select2');
            return Boolean(inst?.$dropdown?.[0]?.querySelector('.wbo-global-group-head, .wbo-global-dd-bar'));
        });
        const state = await cdp.evalFn(() => {
            const second = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            const inst = window.jQuery(second).data('select2');
            const dropdown = inst?.$dropdown?.[0];
            const visibleRows = dropdown
                ? [...dropdown.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')]
                    .filter((row) => row.getClientRects().length > 0
                        && !row.classList.contains('wbo-dd-pin-hidden')
                        && !row.classList.contains('wbo-global-group-collapsed')).length
                : 0;
            return {
                heads: dropdown?.querySelectorAll('.wbo-global-group-head').length || 0,
                bar: Boolean(dropdown?.querySelector('.wbo-global-dd-bar')),
                pills: dropdown?.querySelectorAll('.wbo-global-dd-bar [data-wbo-pill]').length || 0,
                visibleRows,
                marker: second.getAttribute('data-wbo-global-decorated'),
                boxes: document.querySelectorAll('#world_info').length,
                decorated: document.querySelectorAll('[data-wbo-global-decorated]').length,
            };
        });
        assert.ok(state.heads > 0, `the second box must get group headings: ${JSON.stringify(state)}`);
        assert.equal(state.bar, true, `the second box must get the group filter bar: ${JSON.stringify(state)}`);
        assert.ok(state.pills >= 2, `the clone's bar must have the same pills as the primary: ${JSON.stringify(state)}`);
        assert.equal(state.marker, '1', 'the decorated select carries the diagnostic marker');
        assert.equal(state.boxes, 2);
        assert.equal(state.decorated, 1, 'only the opened clone is decorated');
        // Clicking the second pill must actually filter the clone's own rows.
        await cdp.evalFn(() => {
            const second = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            const dropdown = window.jQuery(second).data('select2')?.$dropdown?.[0];
            const pills = [...(dropdown?.querySelectorAll('.wbo-global-dd-bar [data-wbo-pill]') || [])];
            pills[1]?.click();
        });
        await pause(160);
        const afterPill = await cdp.evalFn(() => {
            const second = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            const dropdown = window.jQuery(second).data('select2')?.$dropdown?.[0];
            return dropdown
                ? [...dropdown.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')]
                    .filter((row) => row.getClientRects().length > 0
                        && !row.classList.contains('wbo-dd-pin-hidden')
                        && !row.classList.contains('wbo-global-group-collapsed')).length
                : 0;
        });
        assert.notEqual(afterPill, state.visibleRows,
            `the clone's pill click must change its visible rows (${state.visibleRows} -> ${afterPill})`);
        const env = await cdp.evalFn(() => String(window.wboBuildDiagnostic('env') || ''));
        assert.match(env, /全局框=2/);
        assert.match(env, /选择器容器=2/);
        assert.match(env, /已接管=1/);
        await cdp.evalFn(() => {
            const second = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            window.jQuery(second).select2('close');
        });
    });
});

test('mounted globals do not empty the group source', async () => {
    await withHost(VIEWPORTS.desktop, globalSeed(['已开全局书', '隐藏组全局书']), async (cdp) => {
        await cdp.evalFn(() => window.jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        const state = await cdp.evalFn(() => {
            const dropdown = document.querySelector('.select2-dropdown');
            const bar = dropdown?.querySelector('.wbo-global-dd-bar');
            const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
            const entry = [...(dev.dropdownLog || [])].reverse().find((item) => item.phase === 'open' && item.bars >= 1);
            return {
                count: document.querySelectorAll('.wbo-global-dd-bar').length,
                pills: bar?.querySelectorAll('[data-wbo-pill]').length || 0,
                inDropdown: Boolean(bar && bar.parentElement?.matches('.select2-results, .select2-results__options') && bar.closest('.select2-dropdown') === dropdown),
                entry,
            };
        });
        assert.equal(state.count, 1);
        assert.ok(state.pills >= 2, JSON.stringify(state));
        assert.equal(state.inDropdown, true);
        assert.ok(state.entry, 'open log entry');
        assert.ok(state.entry.groups > 0, JSON.stringify(state.entry));
        assert.equal(state.entry.groupsSource, 'classification');
        assert.equal(String(state.entry.reason).includes('noGroups'), false, JSON.stringify(state.entry));
        assert.equal(String(state.entry.reason).includes('impossible'), false, JSON.stringify(state.entry));
    });
});

test('group pills and inserted headings share one classification snapshot', async () => {
    await withHost(VIEWPORTS.desktop, foldSeed, async (cdp) => {
        await cdp.evalFn(() => window.jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        const state = await cdp.evalFn(() => {
            const dropdown = document.querySelector('.select2-dropdown');
            const bar = dropdown?.querySelector('.wbo-global-dd-bar');
            const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
            const entry = [...(dev.dropdownLog || [])].reverse().find((item) => item.phase === 'open' && item.bars >= 1);
            const heads = [...(dropdown?.querySelectorAll('li[data-wbo-group-id]') || [])]
                .map((head) => head.getAttribute('data-wbo-group-id'));
            return {
                count: document.querySelectorAll('.wbo-global-dd-bar').length,
                pills: bar?.querySelectorAll('[data-wbo-pill]').length || 0,
                headIds: heads,
                entry,
            };
        });
        assert.equal(state.count, 1);
        assert.ok(state.pills >= 2, JSON.stringify(state));
        assert.ok(state.headIds.length >= 2, JSON.stringify(state));
        assert.ok(state.entry, 'open log entry');
        assert.ok(state.entry.groups > 0, JSON.stringify(state.entry));
        assert.equal(state.entry.groupsSource, 'classification');
        assert.equal(state.entry.barHiddenReason, '');
        assert.equal(String(state.entry.reason).includes('noGroups'), false, JSON.stringify(state.entry));
        assert.equal(String(state.entry.reason).includes('impossible'), false, JSON.stringify(state.entry));
    });
});

test('mounted rows never contribute mountFilter to the group bar', async () => {
    await withHost(VIEWPORTS.desktop, globalSeed(['已开全局书', '隐藏组全局书']), async (cdp) => {
        await cdp.evalFn(() => window.jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        const state = await cdp.evalFn(() => {
            const dropdown = document.querySelector('.select2-dropdown');
            const bar = dropdown?.querySelector('.wbo-global-dd-bar');
            const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
            const entry = [...(dev.dropdownLog || [])].reverse().find((item) => item.phase === 'open' && item.bars >= 1);
            return {
                count: document.querySelectorAll('.wbo-global-dd-bar').length,
                pills: bar?.querySelectorAll('[data-wbo-pill]').length || 0,
                entry,
            };
        });
        assert.equal(state.count, 1);
        assert.ok(state.pills >= 2, JSON.stringify(state));
        assert.ok(state.entry, 'open log entry');
        assert.equal(state.entry.groupsRaw >= state.entry.groups, true, JSON.stringify(state.entry));
        assert.ok(state.entry.groups > 0, JSON.stringify(state.entry));
        assert.equal(String(state.entry.reason).includes('mountFilter'), false, JSON.stringify(state.entry));
        assert.equal(String(state.entry.reason).includes('noGroups'), false, JSON.stringify(state.entry));
    });
});

test('the raw group count controls bar visibility independently of book filtering', async () => {
    await withHost(VIEWPORTS.desktop, foldSeed, async (cdp) => {
        await cdp.evalFn(() => window.jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        const state = await cdp.evalFn(() => {
            const dropdown = document.querySelector('.select2-dropdown');
            const bar = dropdown?.querySelector('.wbo-global-dd-bar');
            const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
            const entry = [...(dev.dropdownLog || [])].reverse().find((item) => item.phase === 'open' && item.bars >= 1);
            return {
                hidden: bar?.hidden ?? true,
                pills: bar?.querySelectorAll('[data-wbo-pill]').length || 0,
                entry,
            };
        });
        assert.equal(state.hidden, false);
        assert.ok(state.entry, 'open log entry');
        assert.equal(state.entry.groupsRaw >= state.entry.groups, true, JSON.stringify(state.entry));
        assert.equal(state.pills, state.entry.groups + 1, JSON.stringify(state));
        assert.equal(state.entry.barHiddenReason, '');
        assert.equal(String(state.entry.reason).includes('mountFilter'), false, JSON.stringify(state.entry));
    });
});

test('the primary editor and global bars stay inside their own dropdown', async () => {
    await withHost(VIEWPORTS.desktop, foldSeed, async (cdp) => {
        const measure = (selector) => cdp.evalFn((sel) => {
            const select = document.querySelector(sel);
            const dropdown = window.jQuery(select).data('select2')?.$dropdown?.[0];
            const bar = dropdown?.querySelector('.wbo-dd-filter-bar');
            const cs = bar ? getComputedStyle(bar) : null;
            return {
                height: bar?.getBoundingClientRect().height || 0,
                pills: bar?.querySelectorAll('[data-wbo-pill]').length || 0,
                inDropdown: Boolean(bar && bar.closest('.select2-dropdown') === dropdown),
                visible: Boolean(bar && bar.getBoundingClientRect().height >= 12
                    && cs?.display !== 'none' && cs?.visibility !== 'hidden'),
            };
        }, selector);
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-filter-bar')));
        const editor = await measure('#world_editor_select');
        assert.ok(editor.height >= 24, `editor bar height: ${JSON.stringify(editor)}`);
        assert.ok(editor.pills >= 2, `editor bar pills: ${JSON.stringify(editor)}`);
        assert.equal(editor.inDropdown, true);
        assert.equal(editor.visible, true);
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('close'));
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        const global = await measure('#world_info');
        assert.ok(global.height >= 24, `global bar height: ${JSON.stringify(global)}`);
        assert.ok(global.pills >= 2, `global bar pills: ${JSON.stringify(global)}`);
        assert.equal(global.inDropdown, true);
        assert.equal(global.visible, true);
        const dev = JSON.parse(await cdp.evalFn(() => window.wboBuildDiagnostic('dev')));
        assert.equal(JSON.stringify(dev.dropdownLog).includes('notInserted'), false);
    });
});

test('the cloned global bar also has height, pills and ownership', async (t) => {
    await withHost(VIEWPORTS.desktop, comboSeed, async (cdp) => {
        await openManager(cdp);
        await cdp.clickSelector('.wbo-manager-modal .wbo-modal-close');
        const created = await duplicateGlobalSelect(cdp);
        assert.equal(created.ok, true);
        await cdp.evalFn(() => {
            const clone = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            window.jQuery(clone).select2('open');
        });
        await waitForCondition(cdp, () => {
            const clone = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            return Boolean(window.jQuery(clone).data('select2')?.$dropdown?.[0]?.querySelector('.wbo-global-dd-bar'));
        });
        t.diagnostic(JSON.stringify({ runtime: await assertCurrentPaperSources(cdp) }));
        const state = await cdp.evalFn(() => {
            const clone = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            const dropdown = window.jQuery(clone).data('select2')?.$dropdown?.[0];
            const bar = dropdown?.querySelector('.wbo-global-dd-bar');
            return {
                height: bar?.getBoundingClientRect().height || 0,
                pills: bar?.querySelectorAll('[data-wbo-pill]').length || 0,
                inDropdown: Boolean(bar && bar.closest('.select2-dropdown') === dropdown),
                decorativeDots: bar?.querySelectorAll('.wbo-pill-dot, .wbo-group-dot').length || 0,
                countNodes: bar?.querySelectorAll('.wbo-pill-count').length || 0,
                allLabel: bar?.querySelector('[data-wbo-pill="__all__"]')?.textContent.trim() || '',
            };
        });
        assert.ok(state.height >= 24, `clone bar height: ${JSON.stringify(state)}`);
        assert.ok(state.pills >= 2, `clone bar pills: ${JSON.stringify(state)}`);
        assert.equal(state.inDropdown, true);
        assert.equal(state.decorativeDots, 0, 'secondary global pills have no decorative dots');
        assert.equal(state.countNodes, 0, 'secondary global pills have no inline count nodes');
        assert.equal(state.allLabel, '全部');
    });
});

test('a reopened dropdown survives an overflow:hidden wrapper and keeps the bar visible', async () => {
    await withHost(VIEWPORTS.desktop, foldSeed, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        await cdp.evalFn(() => {
            const dropdown = document.querySelector('.select2-dropdown');
            dropdown.style.overflow = 'hidden';
            dropdown.style.overflowY = 'hidden';
            if (dropdown.parentElement) {
                dropdown.parentElement.style.overflow = 'hidden';
                dropdown.parentElement.style.overflowY = 'hidden';
            }
            window.jQuery('#world_info').select2('close');
            window.jQuery('#world_info').select2('open');
        });
        await waitForCondition(cdp, () => {
            const dropdown = document.querySelector('.select2-dropdown');
            const bar = dropdown?.querySelector('.wbo-global-dd-bar');
            const cs = bar ? getComputedStyle(bar) : null;
            return Boolean(bar && bar.getBoundingClientRect().height >= 12
                && cs?.display !== 'none' && cs?.visibility !== 'hidden');
        });
        const state = await cdp.evalFn(() => {
            const dropdown = document.querySelector('.select2-dropdown');
            const bar = dropdown?.querySelector('.wbo-global-dd-bar');
            const cs = bar ? getComputedStyle(bar) : null;
            return {
                height: bar?.getBoundingClientRect().height || 0,
                visible: Boolean(bar && bar.getBoundingClientRect().height >= 12
                    && cs?.display !== 'none' && cs?.visibility !== 'hidden'),
                overflow: dropdown?.style.overflow || '',
                parentOverflow: dropdown?.parentElement?.style.overflow || '',
            };
        });
        assert.ok(state.height >= 24, `overflow-hidden bar height: ${JSON.stringify(state)}`);
        assert.equal(state.visible, true);
        assert.ok(state.overflow === 'visible' || state.overflow === '',
            `closed dropdown must not keep an inline overflow:hidden: ${JSON.stringify(state)}`);
        assert.ok(state.parentOverflow === 'visible' || state.parentOverflow === '',
            `the dropdown wrapper must not keep overflow:hidden: ${JSON.stringify(state)}`);
    });
});

test('opening the clone leaves exactly one bar and it belongs to the clone dropdown', async () => {
    await withHost(VIEWPORTS.desktop, comboSeed, async (cdp) => {
        const created = await duplicateGlobalSelect(cdp);
        assert.equal(created.ok, true);
        await cdp.evalFn(() => window.jQuery(document.getElementById('world_info')).select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        await cdp.evalFn(() => {
            const clone = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            window.jQuery(clone).select2('open');
        });
        await waitForCondition(cdp, () => {
            const clone = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            const dropdown = window.jQuery(clone).data('select2')?.$dropdown?.[0];
            return Boolean(dropdown?.querySelector('.wbo-global-dd-bar'));
        });
        const state = await cdp.evalFn(() => {
            const clone = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            const dropdown = window.jQuery(clone).data('select2')?.$dropdown?.[0];
            const bars = [...document.querySelectorAll('.wbo-global-dd-bar')];
            return {
                count: bars.length,
                inClone: Boolean(dropdown && bars[0]?.parentElement?.matches('.select2-results, .select2-results__options') && bars[0].closest('.select2-dropdown') === dropdown),
                chains: bars.map((bar) => {
                    const parts = [];
                    let node = bar.parentElement;
                    for (let i = 0; i < 3 && node; i += 1) {
                        parts.push(`${String(node.tagName || '').toLowerCase()}.${String(node.className || '').split(/\s+/)[0] || ''}`);
                        node = node.parentElement;
                    }
                    return parts.join('<');
                }),
            };
        });
        assert.equal(state.count, 1, `there must be exactly one global bar: ${JSON.stringify(state)}`);
        assert.equal(state.inClone, true, `the surviving bar must belong to the clone: ${JSON.stringify(state)}`);
        assert.match(state.chains[0] || '', /select2-dropdown/);
        await cdp.evalFn(() => {
            const primary = document.getElementById('world_info');
            const clone = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            window.jQuery(clone).select2('close');
            window.jQuery(primary).select2('close');
        });
        await pause(80);
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('.wbo-global-dd-bar').length), 0,
            'closing the dropdown must remove its bar from the page');
    });
});

test('the dropdown log carries barParentChain and dropdownId', async () => {
    await withHost(VIEWPORTS.desktop, foldSeed, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        const state = await cdp.evalFn(() => {
            const dropdown = document.querySelector('.select2-dropdown');
            const bar = dropdown?.querySelector('.wbo-global-dd-bar');
            const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
            const entry = [...(dev.dropdownLog || [])].reverse().find((item) => item.phase === 'open' && item.bars >= 1);
            return {
                insideResults: Boolean(dropdown && bar?.parentElement?.matches('.select2-results, .select2-results__options') && bar.closest('.select2-dropdown') === dropdown),
                count: document.querySelectorAll('.wbo-global-dd-bar').length,
                entry,
            };
        });
        assert.equal(state.insideResults, true);
        assert.equal(state.count, 1);
        assert.ok(state.entry, 'the open log entry must exist');
        assert.equal(state.entry.barInDropdown, true);
        assert.ok(state.entry.barH >= 24, JSON.stringify(state.entry));
        assert.equal(state.entry.barVisible, true);
        assert.ok(state.entry.dropdownId, JSON.stringify(state.entry));
        assert.match(state.entry.barParentChain || '', /select2-dropdown/);
        assert.equal(String(state.entry.reason).includes('impossible'), false);
        assert.equal(String(state.entry.reason).includes('notInserted'), false);
    });
});

test("a third-party global clone outside the known containers gets the same filter bar", async () => {
    await withHost(VIEWPORTS.desktop, comboSeed, async (cdp) => {
        const created = await cdp.evalFn(() => {
            const primary = document.getElementById('world_info');
            if (!primary) return { ok: false };
            const clone = primary.cloneNode(true);
            clone.id = 'wbo-tp-global-clone';
            clone.removeAttribute('data-select2-id');
            clone.removeAttribute('data-wbo-global-decorated');
            clone.removeAttribute('data-wbo-dd-instance');
            clone.removeAttribute('style');
            clone.classList.remove('select2-hidden-accessible');
            clone.dataset.wboTestThirdParty = '1';
            const options = [...clone.options];
            for (const option of options) option.selected = false;
            const optgroup = document.createElement('optgroup');
            optgroup.label = '文风';
            clone.append(optgroup);
            for (const option of options) optgroup.append(option);
            // Deliberately outside #WIMultiSelector: only the live world-name fallback can
            // recognize this clone.
            document.body.append(clone);
            window.jQuery(clone).select2({
                width: '100%', closeOnSelect: false, placeholder: 'No Worlds active. Click here to select.',
            });
            window.jQuery(clone).select2('open');
            return { ok: true };
        });
        assert.equal(created.ok, true);
        await waitForCondition(cdp, () => {
            const clone = document.querySelector('[data-wbo-test-third-party="1"]');
            const dropdown = window.jQuery(clone).data('select2')?.$dropdown?.[0];
            return Boolean(dropdown?.querySelector('.select2-results__group, .wbo-dd-filter-bar'));
        });
        const probe = await cdp.evalFn(() => {
            const clone = document.querySelector('[data-wbo-test-third-party="1"]');
            const dropdown = window.jQuery(clone).data('select2')?.$dropdown?.[0];
            const all = window.wboAuditDropdowns();
            const entry = all.find((item) => item.dropdownId === dropdown?.dataset.wboDdInstance) || all[0] || null;
            const audit = window.wboAuditConsistency();
            return { entry, all, auditDropdowns: audit.dropdowns, instanceId: dropdown?.dataset.wboDdInstance || '' };
        });
        assert.ok(probe.entry, `the D0 probe must see the open clone: ${JSON.stringify(probe)}`);
        assert.ok(probe.entry.bars >= 1, `the clone must get the filter bar: ${JSON.stringify(probe)}`);
        assert.ok(probe.entry.pills >= 2, `the clone's bar must have at least two pills: ${JSON.stringify(probe)}`);
        assert.ok(probe.entry.groupHeads >= 1, 'the fixture must render the clone optgroup heads');
        assert.ok(probe.auditDropdowns.some((item) => item.dropdownId === probe.entry.dropdownId),
            'wboAuditConsistency must carry the same dropdown report');
    });
});

test('a clone with no group options draws the bar from classification', async () => {
    await withHost(VIEWPORTS.desktop, comboSeed, async (cdp) => {
        await cdp.evalFn(() => {
            const clone = document.createElement('select');
            clone.id = 'world_info_clone_empty';
            clone.multiple = true;
            clone.setAttribute('multiple', 'multiple');
            document.body.append(clone);
            window.jQuery(clone).select2({ width: '100%', closeOnSelect: false });
            window.jQuery(clone).select2('open');
        });
        await waitForCondition(cdp, () => {
            const clone = document.getElementById('world_info_clone_empty');
            return Boolean(window.jQuery(clone).data('select2')?.$dropdown?.[0]?.querySelector('.wbo-global-dd-bar'));
        });
        const state = await cdp.evalFn(() => {
            const clone = document.getElementById('world_info_clone_empty');
            const dropdown = window.jQuery(clone).data('select2')?.$dropdown?.[0];
            const structure = window.wboAuditDropdowns().find((entry) => entry.dropdownId === dropdown?.dataset.wboDdInstance);
            const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
            const env = String(window.wboBuildDiagnostic('env'));
            return {
                structure,
                bars: dropdown?.querySelectorAll('.wbo-dd-filter-bar').length || 0,
                pills: dropdown?.querySelectorAll('[data-wbo-pill]').length || 0,
                reason: dropdown?.dataset.wboLastReason || '',
                log: dev.dropdownLog,
                env,
            };
        });
        assert.ok(state.structure, `D0 must see the empty clone: ${JSON.stringify(state)}`);
        assert.ok(state.bars >= 1, `empty clone must still get a bar: ${JSON.stringify(state)}`);
        assert.ok(state.pills >= 2, `classification must supply group pills: ${JSON.stringify(state)}`);
        assert.equal(String(state.reason).includes('noGroups'), false,
            `groups come from classification, not this clone's options: ${JSON.stringify(state)}`);
        assert.equal(String(state.reason).includes('impossible'), false, JSON.stringify(state));
        assert.ok(Array.isArray(state.log) && state.log.length <= 20, 'dropdownLog is capped at 20');
        assert.match(state.env, /下拉\s+\d+个:/);
        assert.ok(state.env.length < 1024, `env summary must stay under 1 KB (${state.env.length})`);
    });
});

const pinnedSyntheticSeed = {
    characters: [],
    selected_world_info: ['全局甲', '全局乙', '全局丙'],
    worldbooks: Object.fromEntries([
        '全局甲', '全局乙', '全局丙', '文风书一', '文风书二', '剧情书一',
    ].map((name) => [name, { entries: {} }])),
    pluginSettings: {
        autoScanNewCharacters: false, showCharBooks: true, showNativeOptgroups: true,
        groups: [{ id: 'g-style', name: '文风' }, { id: 'g-plot', name: '剧情' }],
        assignments: { 文风书一: 'g-style', 文风书二: 'g-style', 剧情书一: 'g-plot' },
        pinnedBooks: ['文风书一'],
        dropdownCollapsed: {}, editorHiddenGroupIds: [], globalHiddenGroupIds: [],
    },
};

test('desktop 已收藏/全局视图 keep counted fold controls and put the origin on each row', async () => {
    await withHost(VIEWPORTS.desktop, pinnedSyntheticSeed, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="__pinned__"]')));
        const measure = () => cdp.evalFn(() => {
            const dropdown = document.querySelector('.select2-dropdown');
            const rows = [...dropdown.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)')]
                .filter((row) => row.getBoundingClientRect().height > 0);
            const heads = [...dropdown.querySelectorAll('.wbo-dd-group-head, .select2-results__group')].filter(head => head.getClientRects().length);
            return {
                heads: heads.length,
                rows: rows.length,
                badges: rows.filter((row) => row.querySelector('.wbo-origin-badge')).length,
                badgesAll: rows.every((row) => row.querySelector('.wbo-origin-badge')),
                headDetails: heads.map((head) => ({
                    text: head.textContent?.trim().slice(0, 20),
                    cls: head.className,
                    count: Number(head.dataset.wboGroupCount),
                    expanded: head.getAttribute('aria-expanded'),
                    hidden: head.hidden,
                    display: head.style.display,
                    group: head.closest('li.select2-results__option--group')?.getAttribute('data-wbo-dd-group') || '',
                })),
            };
        });
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="__pinned__"]');
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="__pinned__"]')?.classList.contains('is-active'));
        const pinned = await measure();
        // WHY: R3/R7 require a visible counted, collapsible header in synthetic views too.
        const pinnedHead = pinned.headDetails.find(head => head.group === '__pinned__');
        assert.ok(pinnedHead, JSON.stringify(pinned));
        assert.equal(pinnedHead.count, 1, JSON.stringify(pinned));
        assert.equal(pinnedHead.expanded, 'true', JSON.stringify(pinned));
        assert.ok(pinned.rows > 0, '已收藏 view must still render its rows');
        assert.equal(pinned.badgesAll, true, `every pinned row must carry an origin badge: ${JSON.stringify(pinned)}`);

        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="__globals__"]');
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="__globals__"]')?.classList.contains('is-active'));
        const globals = await measure();
        const globalHead = globals.headDetails.find(head => head.group === '__globals__');
        assert.ok(globalHead, JSON.stringify(globals));
        assert.equal(globalHead.count, 3, JSON.stringify(globals));
        assert.equal(globalHead.expanded, 'true', JSON.stringify(globals));
        assert.ok(globals.rows > 0, '全局视图 must still render its rows');
        assert.equal(globals.badgesAll, true, `every global row must carry an origin badge: ${JSON.stringify(globals)}`);
    });
});

const longBadgeSeed = {
    ...pinnedSyntheticSeed,
    pluginSettings: {
        ...pinnedSyntheticSeed.pluginSettings,
        groups: [{ id: 'g-long', name: '文风设定' }],
        assignments: { 文风书一: 'g-long' },
        pinnedBooks: ['文风书一'],
    },
};

test('long origin badges show the whole four-character group name', async () => {
    await withHost(VIEWPORTS.desktop, longBadgeSeed, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="__pinned__"]')));
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="__pinned__"]');
        await waitForCondition(cdp, () => Boolean([...document.querySelectorAll('.select2-dropdown .wbo-origin-badge')]
            .find((badge) => badge.getBoundingClientRect().height > 0)));
        const badge = await cdp.evalFn(() => {
            const row = [...document.querySelectorAll('.select2-dropdown li.select2-results__option')]
                .find((node) => node.getBoundingClientRect().height > 0
                    && node.querySelector('[data-wbo-world="文风书一"]'));
            const el = row?.querySelector('.wbo-origin-badge');
            const cs = el ? getComputedStyle(el) : null;
            return {
                text: el?.textContent || '',
                scrollWidth: el?.scrollWidth || 0,
                clientWidth: el?.clientWidth || 0,
                textOverflow: cs?.textOverflow || '',
                whiteSpace: cs?.whiteSpace || '',
            };
        });
        assert.equal(badge.text, '文风设定');
        assert.equal(badge.text.includes('…'), false, `badge must not truncate: ${JSON.stringify(badge)}`);
        assert.ok(badge.scrollWidth <= badge.clientWidth + 1,
            `badge content must fit: ${JSON.stringify(badge)}`);
        assert.equal(badge.textOverflow, 'ellipsis');
        assert.equal(badge.whiteSpace, 'nowrap');
    });
});

test('globals and favorites rows share the same first-text left edge', async () => {
    await withHost(VIEWPORTS.mobile, pinnedSyntheticSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__pinned__');
        await cdp.evalFn(() => {
            const globals = document.querySelector('#wbo-mp-list [data-mp-globals-sec]');
            if (globals?.classList.contains('is-collapsed')) {
                globals.querySelector('[data-mp-toggle]')?.click();
            }
        });
        await waitForCondition(cdp, () => {
            const globals = document.querySelector('#wbo-mp-list [data-mp-globals-sec]');
            const pinned = document.querySelector('#wbo-mp-list [data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
            return Boolean(globals?.querySelector('.wbo-mp-row-title') && pinned?.querySelector('.wbo-mp-row-title'));
        });
        const measured = await cdp.evalFn(() => {
            const globals = document.querySelector('#wbo-mp-list [data-mp-globals-sec]');
            const pinned = document.querySelector('#wbo-mp-list [data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
            const left = (root) => root?.querySelector('.wbo-mp-row-title')?.getBoundingClientRect().left ?? -1;
            const titleFirst = (root) => {
                const text = root?.querySelector('.wbo-mp-row-text');
                return !text || text.firstElementChild?.classList.contains('wbo-mp-row-title');
            };
            const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
            return {
                globals: left(globals),
                pinned: left(pinned),
                diff: Math.abs(left(globals) - left(pinned)),
                titlesFirst: titleFirst(globals) && titleFirst(pinned),
                geometry: dev.nativeEntries?.rowGeometry || null,
            };
        });
        assert.ok(measured.diff <= 1, `row text left edges must align: ${JSON.stringify(measured)}`);
        assert.equal(measured.titlesFirst, true, JSON.stringify(measured));
        assert.ok(measured.geometry?.picker?.globals && measured.geometry?.picker?.favorites, JSON.stringify(measured));
        assert.ok(Math.abs(measured.geometry.picker.globals.titleLeft - measured.geometry.picker.favorites.titleLeft) <= 1,
            JSON.stringify(measured.geometry));
    }, 'mobile=1');
});

test('desktop globals-favorites rows keep the same row padding', async () => {
    await withHost(VIEWPORTS.desktop, pinnedSyntheticSeed, async (cdp) => {
        const hasOptgroup = await cdp.evalFn(() => Boolean(document.getElementById('world_editor_select')?.querySelector('optgroup')));
        assert.equal(hasOptgroup, true, 'the fixture must contain a real optgroup, not only top-level rows');
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => {
            const dropdown = document.querySelector('.select2-dropdown');
            return Boolean(dropdown?.querySelector('li[data-wbo-dd-group="__globals__"]')
                && dropdown?.querySelector('li[data-wbo-dd-group="__pinned__"]'));
        });
        const measured = await cdp.evalFn(() => {
            const dropdown = document.querySelector('.select2-dropdown');
            const rowOf = (gid) => {
                const head = dropdown?.querySelector(`li[data-wbo-dd-group="${gid}"]`);
                return head?.querySelector('li.select2-results__option')
                    || head?.nextElementSibling;
            };
            const titleLeft = (row) => row?.querySelector('.wbo-s2-title')?.getBoundingClientRect().left ?? -1;
            const rowPadLeft = (row) => row ? Math.round(parseFloat(getComputedStyle(row).paddingLeft) || 0) : -1;
            const titleFirst = (row) => {
                const main = row?.querySelector('.wbo-s2-main');
                return !main || main.firstElementChild?.classList.contains('wbo-s2-title');
            };
            const globals = rowOf('__globals__');
            const favorites = rowOf('__pinned__');
            const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
            return {
                globals: titleLeft(globals),
                favorites: titleLeft(favorites),
                rowPadGlobals: rowPadLeft(globals),
                rowPadFavorites: rowPadLeft(favorites),
                titlesFirst: titleFirst(globals) && titleFirst(favorites),
                geometry: dev.nativeEntries?.rowGeometry || null,
            };
        });
        assert.ok(Math.abs(measured.globals - measured.favorites) <= 1, JSON.stringify(measured));
        assert.equal(measured.rowPadGlobals, measured.rowPadFavorites, JSON.stringify(measured));
        assert.equal(measured.rowPadGlobals >= 0, true, JSON.stringify(measured));
        assert.equal(measured.titlesFirst, true, JSON.stringify(measured));
        assert.ok(measured.geometry?.desktop?.globals && measured.geometry?.desktop?.favorites, JSON.stringify(measured));
        assert.ok(Math.abs(measured.geometry.desktop.globals.titleLeft - measured.geometry.desktop.favorites.titleLeft) <= 1,
            JSON.stringify(measured.geometry));
        assert.equal(measured.geometry.desktop.globals.rowPadLeft, measured.geometry.desktop.favorites.rowPadLeft,
            JSON.stringify(measured.geometry));
    });
});

test('desktop isolated globals view shrinks to its collapsed head', async () => {
    const heightSeed = {
        ...pinnedSyntheticSeed,
        selected_world_info: [],
        pluginSettings: { ...pinnedSyntheticSeed.pluginSettings, pinnedBooks: ['文风书一'] },
    };
    await withHost(VIEWPORTS.desktop, heightSeed, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        await cdp.evalFn(() => {
            const dropdown = [...document.querySelectorAll('.select2-dropdown')]
                .find((item) => item.querySelector('.wbo-global-dd-bar'));
            const pill = dropdown?.querySelector('.wbo-dd-pill[data-wbo-pill="__pinned__"]');
            if (pill && !pill.classList.contains('is-active')) pill.click();
        });
        await waitForCondition(cdp, () => [...document.querySelectorAll('.select2-dropdown')]
            .some((item) => item.querySelector('.wbo-dd-pill[data-wbo-pill="__pinned__"]')?.classList.contains('is-active')));
        await pause(120);
        const expanded = await cdp.evalFn(() => {
            const dropdown = [...document.querySelectorAll('.select2-dropdown')]
                .find((item) => item.querySelector('.wbo-global-dd-bar'));
            const results = dropdown?.querySelector('.select2-results');
            const row = results?.querySelector('li.select2-results__option');
            const barH = dropdown?.querySelector('.wbo-global-dd-bar').getBoundingClientRect().height || 0;
            return {
                h: Math.round((results?.getBoundingClientRect().height || 0) - barH),
                barH,
                rowH: Math.round(row?.getBoundingClientRect().height || 0),
            };
        });
        await cdp.evalFn(() => {
            const dropdown = [...document.querySelectorAll('.select2-dropdown')]
                .find((item) => item.querySelector('.wbo-global-dd-bar'));
            dropdown?.querySelector('.wbo-global-group-heading')?.click();
        });
        const foldDebug = await cdp.evalFn(() => {
            const dropdown = [...document.querySelectorAll('.select2-dropdown')]
                .find((item) => item.querySelector('.wbo-global-dd-bar'));
            const heading = dropdown?.querySelector('.wbo-global-group-heading');
            const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            return {
                aria: heading?.getAttribute('aria-expanded'),
                hidden: heading?.hidden,
                active: dropdown?.querySelector('.wbo-dd-pill.is-active')?.getAttribute('data-wbo-pill'),
                single: s.dropdownCollapsedSingle,
                all: s.dropdownCollapsed,
                headings: [...document.querySelectorAll('.wbo-global-group-heading')].map((el) => `${el.parentElement?.className}|${el.getAttribute('aria-expanded')}|${el.isConnected}|${el.dataset.wboFoldClicked || ''}`),
            };
        });
        await waitForCondition(cdp, () => [...document.querySelectorAll('.select2-dropdown')]
            .some((item) => item.querySelector('.wbo-global-group-heading')?.getAttribute('aria-expanded') === 'false'))
            .catch((error) => { throw new Error(`${error.message} ${JSON.stringify(foldDebug)}`); });
        await pause(120);
        const collapsed = await cdp.evalFn(() => {
            const dropdown = [...document.querySelectorAll('.select2-dropdown')]
                .find((item) => item.querySelector('.wbo-global-dd-bar'));
            const results = dropdown?.querySelector('.select2-results');
            const row = results?.querySelector('li.select2-results__option');
            const barH = dropdown?.querySelector('.wbo-global-dd-bar').getBoundingClientRect().height || 0;
            return {
                h: Math.round((results?.getBoundingClientRect().height || 0) - barH),
                barH,
                rowH: Math.round(row?.getBoundingClientRect().height || 0),
            };
        });
        assert.ok(collapsed.h < expanded.h, JSON.stringify({ expanded, collapsed }));
        assert.ok(collapsed.barH > 0 && Math.abs(collapsed.barH - expanded.barH) <= 1, JSON.stringify({ expanded, collapsed }));
        assert.ok(collapsed.h <= Math.max(collapsed.rowH, 28) * 2 + 4, JSON.stringify({ expanded, collapsed }));
    });
});

test('entering the favorites pill in the global dropdown keeps the mounted-globals note', async () => {
    const noteSeed = {
        ...pinnedSyntheticSeed,
        pluginSettings: { ...pinnedSyntheticSeed.pluginSettings, pinnedBooks: ['全局甲', '文风书一'] },
    };
    await withHost(VIEWPORTS.desktop, noteSeed, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        await cdp.evalFn(() => {
            const dropdown = [...document.querySelectorAll('.select2-dropdown')]
                .find((item) => item.querySelector('.wbo-global-dd-bar'));
            const pill = dropdown?.querySelector('.wbo-dd-pill[data-wbo-pill="__pinned__"]');
            if (pill && !pill.classList.contains('is-active')) pill.click();
        });
        await waitForCondition(cdp, () => [...document.querySelectorAll('.select2-dropdown')]
            .some((item) => item.querySelector('.wbo-dd-pill[data-wbo-pill="__pinned__"]')?.classList.contains('is-active')));
        await pause(150);
        const state = await cdp.evalFn(() => {
            const dropdown = [...document.querySelectorAll('.select2-dropdown')]
                .find((item) => item.querySelector('.wbo-global-dd-bar') && item.querySelector('.wbo-global-group-heading'))
                || document.querySelector('.select2-dropdown');
            return {
                text: dropdown?.querySelector('.wbo-global-group-heading')?.textContent || '',
                all: [...(dropdown?.querySelectorAll('.wbo-global-group-heading') || [])].map((el) => el.textContent || ''),
                pillIds: [...(dropdown?.querySelectorAll('[data-wbo-pill]') || [])].map((el) => el.getAttribute('data-wbo-pill')),
            };
        });
        assert.match(state.text || state.all.join('|'), /本已全局，位于全局分组/, JSON.stringify(state));
    });
});

test('quick panel rows use the same title box and left edge as the picker', async () => {
    await withHost(VIEWPORTS.desktop, pinnedSyntheticSeed, async (cdp) => {
        const measured = await cdp.evalFn(() => {
            const popover = document.createElement('div');
            popover.className = 'wbo-modal wbo-mp-popover';
            popover.innerHTML = `
                <div class="wbo-mp-list" id="wbo-test-quick-list">
                    <div class="wbo-mp-sec wbo-mp-bare-sec"><div class="wbo-mp-sec-body">
                        <div class="wbo-mp-row"><button type="button" class="wbo-mp-row-main"><span class="wbo-mp-row-text"><span class="wbo-mp-row-title">全球标题</span></span></button></div>
                    </div></div>
                    <div class="wbo-mp-sec"><div class="wbo-mp-sec-body">
                        <div class="wbo-mp-row"><button type="button" class="wbo-mp-row-main"><span class="wbo-mp-row-text"><span class="wbo-mp-row-title">收藏标题</span></span></button></div>
                    </div></div>
                </div>`;
            document.body.append(popover);
            const rows = [...popover.querySelectorAll('.wbo-mp-row')];
            const left = (row) => row.querySelector('.wbo-mp-row-title').getBoundingClientRect().left;
            const titlesFirst = rows.every((row) => row.querySelector('.wbo-mp-row-text').firstElementChild?.classList.contains('wbo-mp-row-title'));
            const result = { globals: left(rows[0]), favorites: left(rows[1]), titlesFirst };
            popover.remove();
            return result;
        });
        assert.ok(Math.abs(measured.globals - measured.favorites) <= 1, JSON.stringify(measured));
        assert.equal(measured.titlesFirst, true);
    });
});

test('opening the clone moves the only bar to the clone', async () => {
    await withHost(VIEWPORTS.desktop, comboSeed, async (cdp) => {
        const created = await duplicateGlobalSelect(cdp);
        assert.equal(created.ok, true);
        await cdp.evalFn(() => window.jQuery(document.getElementById('world_info')).select2('open'));
        await waitForCondition(cdp, () => {
            const primary = document.getElementById('world_info');
            return Boolean(window.jQuery(primary).data('select2')?.$dropdown?.[0]?.querySelector('.wbo-global-dd-bar'));
        });
        await cdp.evalFn(() => {
            const clone = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            window.jQuery(clone).select2('open');
        });
        await waitForCondition(cdp, () => {
            const clone = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            return Boolean(window.jQuery(clone).data('select2')?.$dropdown?.[0]?.querySelector('.wbo-global-dd-bar'));
        });
        const both = await cdp.evalFn(() => {
            const primary = document.getElementById('world_info');
            const clone = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            return {
                primaryBar: Boolean(window.jQuery(primary).data('select2')?.$dropdown?.[0]?.querySelector('.wbo-global-dd-bar')),
                cloneBar: Boolean(window.jQuery(clone).data('select2')?.$dropdown?.[0]?.querySelector('.wbo-global-dd-bar')),
                count: document.querySelectorAll('.wbo-global-dd-bar').length,
                audit: window.wboAuditDropdowns(),
            };
        });
        assert.equal(both.primaryBar, false, 'the previous dropdown bar must be removed');
        assert.equal(both.cloneBar, true, 'the clone owns the only bar');
        assert.equal(both.count, 1, `exactly one global bar may exist: ${JSON.stringify(both.audit)}`);
        assert.equal(both.audit.filter((entry) => entry.bars >= 1).length, 1,
            `only the clone dropdown may report a bar: ${JSON.stringify(both.audit)}`);
        await cdp.evalFn(() => {
            const primary = document.getElementById('world_info');
            const clone = document.querySelector('#WIMultiSelector select[data-wbo-test-clone="1"]');
            window.jQuery(clone).select2('close');
            window.jQuery(primary).select2('close');
        });
    });
});

test('selecting in one global box mirrors to the other', async () => {
    await withHost(VIEWPORTS.desktop, comboSeed, async (cdp) => {
        const created = await duplicateGlobalSelect(cdp);
        assert.equal(created.ok, true);
        const result = await cdp.evalFn(() => {
            const [a, b] = document.querySelectorAll('#world_info');
            const target = [...a.options].find((opt) => (opt.textContent || '').trim() === '普通测试书1')
                || [...a.options].find((opt) => opt.value && !opt.selected);
            target.selected = true;
            a.dispatchEvent(new Event('change', { bubbles: true }));
            return {
                target: (target.textContent || '').trim(),
                a: [...a.selectedOptions].map((opt) => (opt.textContent || '').trim()).sort(),
                b: [...b.selectedOptions].map((opt) => (opt.textContent || '').trim()).sort(),
            };
        });
        assert.ok(result.a.includes(result.target));
        assert.deepEqual(result.b, result.a, 'A change must mirror into B');
        const back = await cdp.evalFn(() => {
            const [a, b] = document.querySelectorAll('#world_info');
            for (const option of b.options) option.selected = false;
            const target = [...b.options].find((opt) => (opt.textContent || '').trim() === '全局测试书')
                || [...b.options].find((opt) => opt.value);
            target.selected = true;
            b.dispatchEvent(new Event('change', { bubbles: true }));
            return {
                a: [...a.selectedOptions].map((opt) => (opt.textContent || '').trim()).sort(),
                b: [...b.selectedOptions].map((opt) => (opt.textContent || '').trim()).sort(),
            };
        });
        assert.deepEqual(back.a, back.b, 'B change must mirror back into A');
    });
});

test('a container-shaped $dropdown still gets a global bar', async () => {
    await withHost(VIEWPORTS.desktop, foldSeed, async (cdp) => {
        await cdp.evalFn(() => window.jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-global-dd-bar')));
        const wrapped = await cdp.evalFn(() => {
            const select = document.getElementById('world_info');
            const inst = window.jQuery(select).data('select2');
            const dropdown = inst.$dropdown[0];
            if (!dropdown?.classList?.contains('select2-dropdown')) return { ok: false };
            const container = document.createElement('div');
            container.className = 'select2-container select2-container--default select2-container--open';
            dropdown.parentElement.insertBefore(container, dropdown);
            container.append(dropdown);
            inst.$dropdown = window.jQuery(container);
            dropdown.querySelector('.wbo-global-dd-bar')?.remove();
            window.jQuery(select).trigger('select2:open');
            return { ok: true };
        });
        assert.equal(wrapped.ok, true);
        await waitForCondition(cdp, () => {
            const container = document.querySelector('.select2-container--open');
            const dropdown = container?.querySelector('.select2-dropdown');
            return Boolean(dropdown?.querySelector('.wbo-global-dd-bar'));
        });
        const state = await cdp.evalFn(() => {
            const container = document.querySelector('.select2-container--open');
            const dropdown = container?.querySelector('.select2-dropdown');
            const bar = dropdown?.querySelector('.wbo-global-dd-bar');
            const dev = JSON.parse(window.wboBuildDiagnostic('dev'));
            const entry = [...(dev.dropdownLog || [])].reverse().find((item) => item.phase === 'open' && item.bars >= 1);
            return {
                insideResults: Boolean(dropdown && bar?.parentElement?.matches('.select2-results, .select2-results__options') && bar.closest('.select2-dropdown') === dropdown),
                pills: bar?.querySelectorAll('[data-wbo-pill]').length || 0,
                stillThere: Boolean(container?.querySelector('.wbo-global-dd-bar')),
                entry,
            };
        });
        assert.equal(state.insideResults, true, JSON.stringify(state));
        assert.ok(state.pills >= 2, JSON.stringify(state));
        assert.equal(state.stillThere, true);
        assert.ok(state.entry, 'container-shaped open log entry');
        assert.equal(state.entry.barInDropdown, true, JSON.stringify(state.entry));
        assert.equal(state.entry.barOwnsNode, true, JSON.stringify(state.entry));
        assert.equal(state.entry.pillLabelsSource, 'byName', JSON.stringify(state.entry));
        assert.equal(String(state.entry.reason).includes('impossible'), false, JSON.stringify(state.entry));
        assert.match(state.entry.dropdownRawClass || '', /select2-container/);
        assert.match(state.entry.dropdownNodeClass || '', /select2-dropdown/);
        await pause(300);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.select2-container--open .select2-dropdown .wbo-global-dd-bar'))), true);
    });
});

test('a container-shaped $dropdown still gets an editor bar', async () => {
    await withHost(VIEWPORTS.desktop, foldSeed, async (cdp) => {
        await cdp.evalFn(() => window.jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-filter-bar')));
        const wrapped = await cdp.evalFn(() => {
            const select = document.getElementById('world_editor_select');
            const inst = window.jQuery(select).data('select2');
            const dropdown = inst.$dropdown[0];
            if (!dropdown?.classList?.contains('select2-dropdown')) return { ok: false };
            const container = document.createElement('div');
            container.className = 'select2-container select2-container--default select2-container--open';
            dropdown.parentElement.insertBefore(container, dropdown);
            container.append(dropdown);
            inst.$dropdown = window.jQuery(container);
            dropdown.querySelector('.wbo-dd-filter-bar')?.remove();
            window.jQuery(select).trigger('select2:open');
            return { ok: true };
        });
        assert.equal(wrapped.ok, true);
        await waitForCondition(cdp, () => {
            const container = document.querySelector('.select2-container--open');
            const dropdown = container?.querySelector('.select2-dropdown');
            return Boolean(dropdown?.querySelector('.wbo-dd-filter-bar'));
        });
        const state = await cdp.evalFn(() => {
            const container = document.querySelector('.select2-container--open');
            const dropdown = container?.querySelector('.select2-dropdown');
            const bar = dropdown?.querySelector('.wbo-dd-filter-bar');
            return {
                insideResults: Boolean(dropdown && bar?.parentElement?.matches('.select2-results, .select2-results__options') && bar.closest('.select2-dropdown') === dropdown),
                pills: bar?.querySelectorAll('[data-wbo-pill]').length || 0,
            };
        });
        assert.equal(state.insideResults, true, JSON.stringify(state));
        assert.ok(state.pills >= 2, JSON.stringify(state));
        await pause(300);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.select2-container--open .select2-dropdown .wbo-dd-filter-bar'))), true);
    });
});

const globalSeed = (selected) => ({
    characters: [{ avatar: 'neutral.png', name: '中性角色', data: { extensions: { world: '角色书' } } }],
    characterId: 0,
    selected_world_info: selected,
    worldbooks: Object.fromEntries(['角色书', '已开全局书', '隐藏组全局书', '普通书甲', '普通书乙'].map((n) => [n, { entries: {} }])),
    pluginSettings: {
        autoScanNewCharacters: false, showCharBooks: false, hideCharBooksByDefault: true, showNativeOptgroups: true,
        pinCurrentChatCharBookInEditor: true, charBookTitleMode: 'original', cachedCharBindings: {},
        groups: [{ id: 'g-a', name: '测试分组甲' }, { id: 'g-b', name: '测试分组乙' }, { id: 'g-hidden', name: '隐藏分组' }],
        assignments: { '已开全局书': 'g-a', '普通书甲': 'g-a', '隐藏组全局书': 'g-hidden', '普通书乙': 'g-b' },
        editorHiddenGroupIds: ['__char__', 'g-hidden'], globalHiddenGroupIds: [], pinnedBooks: [],
    },
});

async function readEditorOrder(cdp, mobile) {
    if (mobile) {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await pause(150);
        const out = await cdp.evalFn(() => ({
            bare: [...document.querySelectorAll('#wbo-mp-list .wbo-mp-bare-sec [data-mp-world]')].map((el) => el.dataset.mpWorld),
            all: [...document.querySelectorAll('#wbo-mp-list [data-mp-world]')].map((el) => el.dataset.mpWorld),
        }));
        await cdp.evalFn(() => document.querySelector('.wbo-mp-backdrop')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
        await pause(100);
        return out;
    }
    return cdp.evalFn(() => {
        const select = document.getElementById('world_editor_select');
        const flat = [...select.children].filter((el) => el.tagName === 'OPTION' && el.value !== '').map((el) => el.textContent);
        if (!select.querySelector('optgroup')) throw new Error('expected optgroups with two visible groups');
        const all = [...select.querySelectorAll('option')].filter((el) => el.value !== '').map((el) => el.textContent);
        return { bare: flat, all };
    });
}

for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
    test(`${viewport.name}: ordinary picker lists current role book, then active globals, then groups`, async () => {
        await withHost(viewport, globalSeed(['已开全局书', '隐藏组全局书']), async (cdp) => {
            await cdp.evalFn(() => window.__ST_TEST_HELPERS__.setActiveCharacter(0));
            await pause(800);
            const on = await readEditorOrder(cdp, viewport.mobile);
            assert.deepEqual(on.bare.slice(0, 3), ['角色书', '已开全局书', '隐藏组全局书'], JSON.stringify(on));
            assert.equal(on.all.filter((n) => n === '已开全局书').length, 1, 'no duplicate rows');
            assert.ok(on.all.includes('隐藏组全局书'), 'active book from a hidden group stays selectable');
            await cdp.evalFn(() => {
                const select = document.getElementById('world_info');
                for (const opt of select.options) if (opt.textContent === '已开全局书' || opt.textContent === '隐藏组全局书') opt.selected = false;
                jQuery(select).trigger('change');
            });
            await pause(200);
            const off = await readEditorOrder(cdp, viewport.mobile);
            assert.ok(!off.bare.includes('已开全局书'), `turned-off book returns to its group: ${JSON.stringify(off)}`);
            assert.ok(off.all.includes('已开全局书'));
            assert.ok(!off.all.includes('隐藏组全局书'), 'hidden-group book is hidden again once it is off');
            const globals = await cdp.evalFn(() => [...document.getElementById('world_info').selectedOptions].map((o) => o.textContent));
            assert.deepEqual(globals, []);
        }, viewport.mobile ? 'mobile=1' : '');
    });
}

const bareSeed = {
    // 顶部两个 bare 块（当前角色书 + 2 本已挂载全局书）+ 3 个分组：列表够高，能滚到"中间"。
    characters: [{ avatar: 'example.png', name: '测试角色', data: { extensions: { world: '当前角色书' } } }],
    selected_world_info: ['全局甲', '全局乙'],
    worldbooks: Object.fromEntries(['当前角色书', '全局甲', '全局乙',
        '剧情一甲', '剧情一乙', '剧情二甲', '剧情二乙', '剧情三甲', '剧情三乙']
        .map((name) => [name, { entries: {} }])),
    pluginSettings: {
        autoScanNewCharacters: false, showCharBooks: true, showNativeOptgroups: true,
        groups: [{ id: 'g-1', name: '剧情一' }, { id: 'g-2', name: '剧情二' }, { id: 'g-3', name: '剧情三' }],
        assignments: {
            剧情一甲: 'g-1', 剧情一乙: 'g-1', 剧情二甲: 'g-2', 剧情二乙: 'g-2', 剧情三甲: 'g-3', 剧情三乙: 'g-3',
        },
        dropdownCollapsed: {}, editorHiddenGroupIds: [], globalHiddenGroupIds: [], pinnedBooks: [],
    },
};

test('390x844: folding a group in the worldbook picker keeps the current-character/globals block visible', async () => {
    await withHost(VIEWPORTS.mobile, bareSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-mp-list .wbo-mp-bare-sec')));
        // 先滚到中间/底部，让顶部 bare 块离开视口 —— 只有这样才能验证"折叠后归位"。
        const scrolled = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            list.scrollTop = list.scrollHeight;
            const bare = list.querySelector('.wbo-mp-bare-sec');
            return {
                scrollable: list.scrollHeight > list.clientHeight + 4,
                bareVisible: bare.getBoundingClientRect().top >= list.getBoundingClientRect().top - 1,
                scrollLeft: list.scrollLeft,
            };
        });
        if (!scrolled.scrollable) {
            // §0 R1 supplement: content is allowed to fill the list; nothing to scroll here.
            assert.equal(scrolled.bareVisible, true, 'when the list fits, the leading block is visible');
            return;
        }
        assert.equal(scrolled.bareVisible, false, 'the leading block starts out scrolled away');
        // 折叠最后一个分组（用 el.click()：自动化点击本身会先把元素滚进视野，那样就测不出问题）
        const after = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            list.querySelector('[data-mp-toggle="g-3"]').click();
            const bare = list.querySelector('.wbo-mp-bare-sec');
            const listRect = list.getBoundingClientRect();
            const bareRect = bare.getBoundingClientRect();
            return {
                collapsed: Boolean(list.querySelector('.wbo-mp-sec.is-collapsed')),
                bareTop: bareRect.top,
                listTop: listRect.top,
                scrollTop: list.scrollTop,
                scrollLeft: list.scrollLeft,
            };
        });
        assert.equal(after.collapsed, true, 'the clicked group must fold');
        assert.ok(after.bareTop >= after.listTop - 1,
            `current-character/globals block must stay visible after folding (top=${after.bareTop} listTop=${after.listTop})`);
        assert.equal(after.scrollLeft, scrolled.scrollLeft, 'no horizontal jitter');
        // 展开分支：停在原处，顶部块同样可见
        const expanded = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            list.querySelector('[data-mp-toggle="g-3"]').click();
            const bare = list.querySelector('.wbo-mp-bare-sec');
            return {
                bareTop: bare.getBoundingClientRect().top,
                listTop: list.getBoundingClientRect().top,
                collapsed: Boolean(list.querySelector('.wbo-mp-sec.is-collapsed')),
            };
        });
        assert.equal(expanded.collapsed, false, 'the group must expand again');
        assert.ok(expanded.bareTop >= expanded.listTop - 1, 'expanding must keep it visible too');
    }, 'mobile=1');
});

const foldSeed = {
    characters: [], selected_world_info: [],
    worldbooks: Object.fromEntries(['甲组书一', '甲组书二', '乙组书一'].map((n) => [n, { entries: {} }])),
    pluginSettings: {
        autoScanNewCharacters: false, showCharBooks: true, showNativeOptgroups: true,
        groups: [{ id: 'g-a', name: '测试分组甲' }, { id: 'g-b', name: '测试分组乙' }],
        assignments: { '甲组书一': 'g-a', '甲组书二': 'g-a', '乙组书一': 'g-b' },
        dropdownCollapsed: { 'g-a': true }, editorHiddenGroupIds: [], globalHiddenGroupIds: [], pinnedBooks: [],
    },
};

test('390x844: entering a folded group expands it once; a manual fold is saved per view', async () => {
    await withHost(VIEWPORTS.mobile, foldSeed, async (cdp) => {
        const rows = () => cdp.evalFn(() => [...document.querySelectorAll('#wbo-mp-list [data-mp-world]')].map((el) => el.dataset.mpWorld));
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        assert.ok(!(await rows()).includes('甲组书一'), 'folded in the all view');
        await cdp.clickSelector('#wbo-mp-pills [data-mp-pill="g-a"]');
        assert.deepEqual((await rows()).sort(), ['甲组书一', '甲组书二'].sort(), 'entering the group expands it');
        const afterEntry = await cdp.evalFn(() => {
            const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            return { all: s.dropdownCollapsed['g-a'], single: s.dropdownCollapsedSingle['g-a'] };
        });
        assert.deepEqual(afterEntry, { all: true, single: false },
            'forced expansion only writes the single-view store');
        await cdp.clickSelector('#wbo-mp-list [data-mp-toggle="g-a"]');
        assert.deepEqual(await rows(), [], 'manual fold inside the group works');
        await cdp.clickSelector('#wbo-mp-pills [data-mp-pill="__all__"]');
        assert.ok(!(await rows()).includes('甲组书一'), 'all view keeps its own fold');
        const saved = await cdp.evalFn(() => {
            const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            return { all: s.dropdownCollapsed['g-a'], single: s.dropdownCollapsedSingle['g-a'] };
        });
        assert.deepEqual(saved, { all: true, single: true }, 'the two stores stay isolated');
    }, 'mobile=1');
});

test('1280x860: Select2 picker expands a folded group on entry and keeps the two stores isolated', async () => {
    await withHost(VIEWPORTS.desktop, foldSeed, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-a"]'));
        const state = () => cdp.evalFn(() => {
            const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            return {
                collapsed: document.querySelector('.select2-dropdown li[data-wbo-dd-group="g-a"]')?.classList.contains('wbo-dd-collapsed'),
                all: s.dropdownCollapsed['g-a'],
                single: s.dropdownCollapsedSingle['g-a'],
            };
        });
        const foldHead = () => cdp.evalFn(() => {
            const head = document.querySelector('.select2-dropdown li[data-wbo-dd-group="g-a"] .wbo-dd-group-head');
            head.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        });
        assert.equal((await state()).collapsed, true);
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-a"]');
        assert.deepEqual(await state(), { collapsed: false, all: true, single: false },
            'entering the group writes only the single-view store and expands it');
        await foldHead();
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown li[data-wbo-dd-group="g-a"]')?.classList.contains('wbo-dd-collapsed'));
        assert.deepEqual(await state(), { collapsed: true, all: true, single: true });
        await foldHead();
        await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown li[data-wbo-dd-group="g-a"]')?.classList.contains('wbo-dd-collapsed'));
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-a"]');
        assert.equal((await state()).collapsed, true, 'back to all keeps the all-view fold');
    });
});

test('1280x860: global Select2 picker entering a group writes the single store and expands it', async () => {
    await withHost(VIEWPORTS.desktop, foldSeed, async (cdp) => {
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-a"]'));
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-a"]');
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown [data-wbo-pill-row="1"]'));
        const state = await cdp.evalFn(() => {
            const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            const visible = [...document.querySelectorAll('.select2-dropdown li.select2-results__option:not(.select2-results__option--group)')]
                .filter((row) => row.getBoundingClientRect().height > 0)
                .map((row) => row.querySelector('.wbo-s2-item')?.getAttribute('data-wbo-world') || '')
                .filter(Boolean);
            return {
                ariaExpanded: document.querySelector('.select2-dropdown .wbo-global-group-heading')
                    ?.getAttribute('aria-expanded'),
                single: s.dropdownCollapsedSingle['g-a'],
                singleKeys: Object.keys(s.dropdownCollapsedSingle || {}),
                all: s.dropdownCollapsed['g-a'],
                visible,
                activePill: document.querySelector('.select2-dropdown .wbo-dd-pill.is-active')?.getAttribute('data-wbo-pill') || '',
                pills: [...document.querySelectorAll('.select2-dropdown [data-wbo-pill]')].map((el) => el.getAttribute('data-wbo-pill')),
            };
        });
        assert.equal(state.ariaExpanded, 'true', `the entered global group must be expanded: ${JSON.stringify(state)}`);
        assert.equal(state.single, false, `desktop entry must write the single-view store: ${JSON.stringify(state)}`);
        assert.equal(state.all, true, 'the all-view fold must stay untouched');
        assert.ok(state.visible.includes('甲组书一') && state.visible.includes('甲组书二'),
            `the entered group's own rows must be visible: ${JSON.stringify(state)}`);
    });
});
// 她的收藏恰好就是那两本已全局的书，所以「已收藏」里没有独有条目 —— body 允许为空，
// 但折叠状态必须能切换，而且列表高度不能塌到只剩一行。
const foldContractSeed = {
    characters: [],
    selected_world_info: ['全局甲', '全局乙', '全局丙'],
    worldbooks: Object.fromEntries(
        ['全局甲', '全局乙', '全局丙', '剧情书一', '剧情书二'].map((name) => [name, { entries: {} }]),
    ),
    pluginSettings: {
        autoScanNewCharacters: false, showCharBooks: true, showNativeOptgroups: true,
        groups: [{ id: 'g-plot', name: '剧情' }],
        assignments: { 剧情书一: 'g-plot', 剧情书二: 'g-plot' },
        pinnedBooks: ['全局甲', '全局乙'],
        dropdownCollapsed: { 'g-plot': true, __globals__: true, __pinned__: true },
        editorHiddenGroupIds: [], globalHiddenGroupIds: [],
    },
};

async function switchMobilePill(cdp, pill) {
    await cdp.clickSelector(`#wbo-mp-pills [data-mp-pill="${pill}"]`);
    for (let i = 0; i < 80; i += 1) {
        const active = await cdp.evalFn((id) => document.querySelector(`#wbo-mp-pills [data-mp-pill="${id}"]`)?.classList.contains('is-active'), pill);
        if (active) return;
        await new Promise((done) => setTimeout(done, 60));
    }
    throw new Error(`pill ${pill} did not become active`);
}

/** Click the fold title inside #wbo-mp-list and return the freshly queried section state. */
async function clickMobileFoldTitle(cdp, gid) {
    return cdp.evalFn((id) => {
        const list = document.getElementById('wbo-mp-list');
        const btn = list?.querySelector(`[data-mp-toggle="${id}"]`);
        if (!btn) return { missing: true };
        btn.click();
        const sec = list.querySelector(`[data-mp-toggle="${id}"]`)?.closest('.wbo-mp-sec');
        const body = sec?.querySelector(':scope > .wbo-mp-sec-body');
        const firstHead = list.querySelector('.wbo-mp-sec-head');
        return {
            missing: false,
            collapsed: Boolean(sec?.classList.contains('is-collapsed')),
            hasBody: Boolean(body),
            rows: body ? body.querySelectorAll('[data-mp-world]').length : 0,
            listHeight: list.clientHeight,
            rowH: firstHead ? firstHead.getBoundingClientRect().height : 0,
        };
    }, gid);
}

const foldContractViews = [
    { pill: '__all__', toggle: 'g-plot', label: '全部', rows: 2, startCollapsed: true },
    // v2.35.233: entering ANY pill force-expands that block in the single-view store.
    { pill: 'g-plot', toggle: 'g-plot', label: '剧情（普通组）', rows: 2, startCollapsed: false },
    { pill: '__globals__', toggle: '__globals__', label: '全局胶囊', rows: 3, startCollapsed: false },
    { pill: '__pinned__', toggle: '__pinned__', label: '已收藏', rows: 0, startCollapsed: false },
];

for (const view of foldContractViews) {
    test(`390x844: the saved fold toggles in the ${view.label} view`, async () => {
        await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
            await cdp.clickSelector('#wbo-mobile-editor-trigger');
            await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
            if (view.pill !== '__all__') await switchMobilePill(cdp, view.pill);
            const initial = await cdp.evalFn((id) => {
                const sec = document.querySelector(`#wbo-mp-list [data-mp-toggle="${id}"]`)?.closest('.wbo-mp-sec');
                return { present: Boolean(sec), collapsed: Boolean(sec?.classList.contains('is-collapsed')) };
            }, view.toggle);
            assert.deepEqual(initial, { present: true, collapsed: view.startCollapsed },
                `${view.label}: initial fold after entering this view`);
            const first = await clickMobileFoldTitle(cdp, view.toggle);
            assert.equal(first.missing, false, `${view.label}: fold title must exist`);
            if (view.startCollapsed) {
                // 全部 / 全局 / 已收藏：第一次点击展开。
                assert.equal(first.collapsed, false, `${view.label}: first click must expand`);
                assert.equal(first.hasBody, true, `${view.label}: expanded section must have a body`);
                if (view.rows > 0) {
                    assert.ok(first.rows > 0, `${view.label}: expanded body must contain rows`);
                } else {
                    assert.equal(first.rows, 0, '已收藏 may be empty when every favorite is already global');
                }
                assert.ok(first.listHeight <= 483, `${view.label}: the list must stay under CAP`);
                const folded = await clickMobileFoldTitle(cdp, view.toggle);
                assert.equal(folded.collapsed, true, `${view.label}: second click must fold`);
                assert.equal(folded.hasBody, false, `${view.label}: folded section must drop its body`);
            } else {
                // 普通分组：进入时已被强制展开，第一次点击是折叠。
                assert.equal(first.collapsed, true, `${view.label}: first click must fold the entered group`);
                assert.equal(first.hasBody, false, `${view.label}: folded section must drop its body`);
                const expanded = await clickMobileFoldTitle(cdp, view.toggle);
                assert.equal(expanded.collapsed, false, `${view.label}: second click must expand`);
                assert.equal(expanded.hasBody, true, `${view.label}: expanded section must have a body`);
                if (view.rows > 0) {
                    assert.ok(expanded.rows > 0, `${view.label}: expanded body must contain rows`);
                } else {
                    assert.equal(expanded.rows, 0, '已收藏 may be empty when every favorite is already global');
                }
                // §44: content fit, not a minimum. The old >= rowH*2 floor is gone.
            }
        }, 'mobile=1');
    });
}

// --- v2.35.229：单组视图按内容给高；进入普通分组强制展开；胶囊横向位置跨开合记忆 ---
test('fold state is isolated between the all view and a group pill', async () => {
    await withHost(VIEWPORTS.mobile, sizingSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        // Expand 文风 in 全部 (writes the all-view store).
        const allExpanded = await clickMobileFoldTitle(cdp, 'g-style');
        assert.equal(allExpanded.collapsed, false, 'the all view group must expand');
        // Enter the 文风 pill: it must expand the single-view store, not the all-view store.
        await switchMobilePill(cdp, 'g-style');
        const entered = await cdp.evalFn(() => {
            const sec = document.querySelector('#wbo-mp-list [data-mp-toggle="g-style"]')?.closest('.wbo-mp-sec');
            return { collapsed: Boolean(sec?.classList.contains('is-collapsed')) };
        });
        assert.equal(entered.collapsed, false, 'entering the group pill must expand it');
        // Fold it by hand in the single view.
        const folded = await clickMobileFoldTitle(cdp, 'g-style');
        assert.equal(folded.collapsed, true, 'manual fold in the single view');
        const stores = await cdp.evalFn(() => {
            const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            return { all: s.dropdownCollapsed['g-style'], single: s.dropdownCollapsedSingle['g-style'] };
        });
        assert.deepEqual(stores, { all: false, single: true }, 'the two views must use different keys');
        // Back to 全部: its group is still expanded (the single-view fold did not leak).
        await switchMobilePill(cdp, '__all__');
        const back = await cdp.evalFn(() => {
            const sec = document.querySelector('#wbo-mp-list [data-mp-toggle="g-style"]')?.closest('.wbo-mp-sec');
            return {
                collapsed: Boolean(sec?.classList.contains('is-collapsed')),
                rows: sec?.querySelectorAll('[data-mp-world]').length || 0,
            };
        });
        assert.equal(back.collapsed, false, 'the all view keeps its own expanded state');
        assert.ok(back.rows > 0, 'the all view still renders the group rows');
    }, 'mobile=1');
});

test('entering the globals pill expands it', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__globals__');
        const state = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const sec = list.querySelector('[data-mp-globals-sec]');
            const rowH = list.querySelector('.wbo-mp-sec-head')?.getBoundingClientRect().height || 0;
            return {
                collapsed: Boolean(sec?.classList.contains('is-collapsed')),
                hasBody: Boolean(sec?.querySelector(':scope > .wbo-mp-sec-body')),
                rows: sec?.querySelectorAll('[data-mp-world]').length || 0,
                listHeight: list.clientHeight,
                rowH,
                stored: SillyTavern.getContext().extensionSettings.worldbook_organizer.dropdownCollapsedSingle.__globals__,
            };
        });
        assert.equal(state.collapsed, false, 'entering 全局世界书 must expand the block');
        assert.equal(state.hasBody, true, 'the expanded globals block must have a body');
        assert.ok(state.rows > 0, 'the globals block must render rows');
        assert.equal(state.stored, false, 'the single-view store is forced to false');
        assert.ok(state.listHeight <= state.rowH * 5 + 4, 'the expanded globals block must fit content, not reserve N rows');
    }, 'mobile=1');
});

test('a pinned-only hint keeps the favorites block visible', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__pinned__');
        const expanded = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const sec = list.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
            const body = sec?.querySelector(':scope > .wbo-mp-sec-body');
            const rowH = list.querySelector('.wbo-mp-sec-head')?.getBoundingClientRect().height || 0;
            return {
                collapsed: Boolean(sec?.classList.contains('is-collapsed')),
                count: sec?.querySelector('.wbo-group-count')?.textContent?.trim() || '',
                hint: /另有\s*2\s*本已在「全局世界书」中/.test(sec?.textContent || ''),
                hasBody: Boolean(body),
                bodyRepeats: /已在「全局世界书」中/.test(body?.textContent || ''),
                bodyNeutral: /2\s*本已在「全局世界书」中/.test(body?.textContent || ''),
                listHeight: list.clientHeight,
                rowH,
            };
        });
        assert.equal(expanded.collapsed, false, 'entering 已收藏 must expand it');
        assert.equal(expanded.count, '0', 'the badge must show the rows actually rendered here');
        // 248 / ③: an expanded empty body carries the neutral line; the head must not repeat it.
        assert.equal(expanded.hint, false, 'the expanded empty body owns the hint (once)');
        assert.equal(expanded.hasBody, true, 'an empty favorites body must be replaced by the hint');
        assert.equal(expanded.bodyRepeats, true, 'the empty body must explain the globals hint');
        assert.equal(expanded.bodyNeutral, true, 'an empty favorites body gets a neutral line');
        assert.ok(expanded.listHeight <= expanded.rowH * 7 + 4, 'the favorites hint block must fit content');
        const folded = await clickMobileFoldTitle(cdp, '__pinned__');
        assert.equal(folded.collapsed, true, 'the favorites block must fold');
        assert.equal(folded.hasBody, false, 'the folded body is removed');
        assert.ok(folded.listHeight < expanded.listHeight, 'folding must shrink the list');
        assert.ok(folded.listHeight <= folded.rowH * 4 + 4, 'the mounted globals stay, the folded head adds one row');
        const hintAfterFold = await cdp.evalFn(() => {
            const head = document.querySelector('#wbo-mp-list [data-mp-toggle="__pinned__"]');
            const sec = head?.closest('.wbo-mp-sec');
            return {
                text: head?.textContent || '',
                match: /另有\s*2\s*本已在「全局世界书」中/.test(head?.textContent || ''),
                collapsed: Boolean(sec?.classList.contains('is-collapsed')),
            };
        });
        assert.equal(hintAfterFold.match, true, 'the hint stays visible while folded ' + JSON.stringify(hintAfterFold));
        assert.equal(hintAfterFold.collapsed, true, JSON.stringify(hintAfterFold));
    }, 'mobile=1');
});

test('entering the favorites pill keeps the globals block folded', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__pinned__');
        const state = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const globals = list.querySelector('[data-mp-globals-sec]');
            const pinned = list.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
            const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            return {
                globalsPresent: Boolean(globals),
                globalsCollapsed: Boolean(globals?.classList.contains('is-collapsed')),
                globalsHasBody: Boolean(globals?.querySelector(':scope > .wbo-mp-sec-body')),
                pinnedCollapsed: Boolean(pinned?.classList.contains('is-collapsed')),
                singleGlobals: s.dropdownCollapsedSingle.__globals__,
                singlePinned: s.dropdownCollapsedSingle.__pinned__,
            };
        });
        assert.equal(state.globalsPresent, true, 'the globals block is still rendered');
        assert.equal(state.globalsCollapsed, true, 'entering 已收藏 must not expand 全局世界书');
        assert.equal(state.globalsHasBody, false, 'the collapsed globals block has no body');
        assert.equal(state.pinnedCollapsed, false, 'the active favorites block is expanded');
        assert.equal(state.singleGlobals, undefined, 'only the active pill may be written');
        assert.equal(state.singlePinned, false, 'the active pill is forced open');
    }, 'mobile=1');
});

test('the pinned hint appears once', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__pinned__');
        const state = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const phrase = '已在「全局世界书」中';
            const directTextMatches = [...list.querySelectorAll('*')].filter((el) => {
                const own = [...el.childNodes]
                    .filter((node) => node.nodeType === Node.TEXT_NODE)
                    .map((node) => node.textContent || '').join('');
                return own.includes(phrase);
            });
            const note = list.querySelector('[data-mp-toggle="__pinned__"] .wbo-dd-group-note');
            return {
                count: directTextMatches.length,
                noteText: note?.textContent || '',
                noteTitle: note?.getAttribute('title') || '',
                bodyText: list.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec')
                    ?.querySelector(':scope > .wbo-mp-sec-body')?.textContent || '',
            };
        });
        assert.equal(state.count, 1, `the difference hint must appear exactly once: ${JSON.stringify(state)}`);
        // 248 / ③: body 为空时由 body 里那一行承担提示（标题栏不再重复第二条）。
        assert.match(state.bodyText, /2\s*本已在「全局世界书」中/);
        assert.equal(state.noteText.includes('已在「全局世界书」中'), false,
            'an empty favorites body must not also duplicate the note in the head');
    }, 'mobile=1');
});

test('247 H5: the all view never claims expanded without a book row', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        const state = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const cap = list._wboCapInfo || {};
            const limit = JSON.parse(window.wboBuildDiagnostic('dev')).dropdownLimit || {};
            return {
                state: cap.state,
                bookCount: cap.bookCount || 0,
                capExpanded: Boolean(cap.expanded),
                limitExpanded: limit.expanded,
                limitCollapsed: limit.collapsed,
            };
        });
        if (state.state === 'expanded') assert.ok(state.bookCount >= 1, JSON.stringify(state));
        assert.equal(state.capExpanded, state.state === 'expanded', JSON.stringify(state));
        assert.ok(Number.isFinite(state.limitExpanded) && Number.isFinite(state.limitCollapsed), JSON.stringify(state));
    }, 'mobile=1');
});

test('247 H2: the all view is exactly six rows and reports the real height', async () => {
    const names = Array.from({ length: 6 }, (_, i) => `组${i + 1}书`);
    const seedH2 = {
        characters: [],
        selected_world_info: [],
        worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: names.map((name, i) => ({ id: `g-${i}`, name: `组${i + 1}` })),
            assignments: Object.fromEntries(names.map((name, i) => [name, `g-${i}`])),
            dropdownCollapsed: Object.fromEntries(names.map((_, i) => [`g-${i}`, true])), editorHiddenGroupIds: [], globalHiddenGroupIds: [],
        },
    };
    await withHost(VIEWPORTS.mobile, seedH2, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        const state = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const cap = list._wboCapInfo || {};
            return {
                h: list.clientHeight,
                rowH: cap.rowH || 0,
                px: cap.px || 0,
                pxEffective: cap.pxEffective || 0,
                mode: cap.mode,
                n: cap.capGroups,
                rowHeights: cap.rowHeights || [],
                rowsVisible: cap.rowsVisible || 0,
                contentH: cap.contentH || 0,
                maxPx: cap.maxPx || 0,
                clamped: Boolean(cap.clampedByContainer),
            };
        });
        assert.ok(['n-bars', 'collapsed'].includes(state.mode), JSON.stringify(state));
        assert.equal(state.n, 7, JSON.stringify(state));
        // R16：收起态 = min(contentH+2, N 行+余量)；展开态 = maxPx。
        const expected = state.mode === 'collapsed' ? Math.min(state.contentH + 2, state.maxPx) : state.maxPx;
        assert.ok(Math.abs(state.h - expected) <= 2, JSON.stringify(state));
        assert.ok(Array.isArray(state.rowHeights) && state.rowHeights.length > 0, JSON.stringify(state));
        assert.ok(state.rowsVisible >= 6, JSON.stringify(state));
        assert.ok(Math.abs(state.px - state.pxEffective) <= 2, JSON.stringify(state));
        assert.equal(state.clamped, false, JSON.stringify(state));
    }, 'mobile=1');
});

test('247 H3: isolated fit equals the real client height', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__globals__');
        const state = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const cap = list._wboCapInfo || {};
            return {
                h: list.clientHeight,
                px: cap.px || 0,
                pxEffective: cap.pxEffective || 0,
                clamped: Boolean(cap.clampedByContainer),
                containerH: cap.containerH,
            };
        });
        assert.ok(Math.abs(state.px - state.pxEffective) <= 2, JSON.stringify(state));
        assert.equal(state.clamped, false, JSON.stringify(state));
    }, 'mobile=1');
});

test('246 M4: the fit never exceeds the visible list host and keeps the group head visible', async () => {
    const bigBooks = Array.from({ length: 15 }, (_, i) => `长组书${String(i + 1).padStart(2, '0')}`);
    const seedM4 = {
        characters: [],
        selected_world_info: ['全局甲', '全局乙', '全局丙'],
        worldbooks: Object.fromEntries([...bigBooks, '全局甲', '全局乙', '全局丙'].map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'g-big', name: '长组' }],
            assignments: Object.fromEntries(bigBooks.map((name) => [name, 'g-big'])),
            dropdownCollapsed: {}, editorHiddenGroupIds: [], globalHiddenGroupIds: [],
        },
    };
    await withHost(VIEWPORTS.mobile, seedM4, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const host = list.parentElement;
            if (host) host.style.height = '600px';
        });
        await switchMobilePill(cdp, 'g-big');
        const state = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const head = list.querySelector('[data-mp-toggle="g-big"]');
            const lr = list.getBoundingClientRect();
            const hr = head?.getBoundingClientRect();
            return {
                cap: list._wboCapInfo || null,
                listH: list.clientHeight,
                headVisible: Boolean(hr && hr.top >= lr.top - 1 && hr.bottom <= lr.bottom + 1),
                headClasses: head?.closest('.wbo-mp-row')?.className || '',
            };
        });
        assert.ok(state.cap, JSON.stringify(state));
        assert.ok(state.cap.px <= state.cap.containerH + 2, JSON.stringify(state));
        assert.ok(state.cap.pxEffective <= state.listH + 2, JSON.stringify(state));
        assert.equal(state.headVisible, true, JSON.stringify(state));
        assert.ok(state.cap.bookRowH >= 36 && state.cap.bookRowH <= 50, JSON.stringify(state));
    }, 'mobile=1');
});

test('246 M5: the editor remembers the pill across close, missing optgroup and reload', async () => {
    const memorySeed = {
        ...pinnedSyntheticSeed,
        pluginSettings: { ...pinnedSyntheticSeed.pluginSettings, editorPillGroupId: '__all__' },
    };
    await withHost(VIEWPORTS.desktop, memorySeed, async (cdp) => {
        const open = () => cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        const close = () => cdp.evalFn(() => jQuery('#world_editor_select').select2('close'));
        const active = () => cdp.evalFn(() => {
            const dropdown = [...document.querySelectorAll('.select2-dropdown')]
                .filter((el) => el.querySelector('.wbo-dd-pill')).at(-1);
            return dropdown?.querySelector('.wbo-dd-pill.is-active')?.getAttribute('data-wbo-pill') || '';
        });
        await open();
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-style"]')));
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="g-style"]');
        await close();
        await open();
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill')));
        assert.equal(await active(), 'g-style', 'close/reopen must keep 文风');
        await close();
        await cdp.evalFn(() => {
            const select = document.getElementById('world_editor_select');
            select.querySelectorAll('optgroup').forEach((group) => {
                [...group.querySelectorAll('option')].forEach((option) => select.append(option));
                group.remove();
            });
        });
        await open();
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill')));
        assert.equal(await active(), 'g-style', 'a missing optgroup must not veto the saved group');
        await close();
        await cdp.evalFn(() => {
            const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            s.editorPillGroupId = 'g-style';
        });
        await open();
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill')));
        assert.equal(await active(), 'g-style', 'settings.editorPillGroupId must win after a reload');
        await cdp.clickSelector('.select2-dropdown .wbo-dd-pill[data-wbo-pill="__all__"]');
        await close();
        await open();
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-pill')));
        assert.equal(await active(), '__all__', 'clicking 全部 must persist ALL');
    });
});

test('246 M1: 已收藏 in a group view expands back to more than three rows', async () => {
    const pinnedNames = ['收藏一', '收藏二', '收藏三', '收藏四', '收藏五'];
    const tallPinnedSeed = {
        characters: [],
        selected_world_info: [],
        worldbooks: Object.fromEntries([...pinnedNames, '普通书'].map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: [{ id: 'g-plot', name: '剧情' }], assignments: { 普通书: 'g-plot' },
            pinnedBooks: pinnedNames, dropdownCollapsed: {}, editorHiddenGroupIds: [], globalHiddenGroupIds: [],
        },
    };
    await withHost(VIEWPORTS.mobile, tallPinnedSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__pinned__');
        const expanded = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const sec = list.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
            return {
                rows: sec?.querySelectorAll('[data-mp-world]').length || 0,
                h: list.clientHeight,
                rowH: list.querySelector('.wbo-mp-sec-head')?.getBoundingClientRect().height || 0,
                scrollTop: list.scrollTop,
            };
        });
        assert.ok(expanded.rows > 3, JSON.stringify(expanded));
        const collapsed = await clickMobileFoldTitle(cdp, '__pinned__');
        assert.equal(collapsed.collapsed, true, JSON.stringify(collapsed));
        const collapsedState = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            return { h: list.clientHeight, scrollTop: list.scrollTop };
        });
        assert.ok(collapsedState.h < expanded.h, JSON.stringify({ expanded, collapsedState }));
        const reopened = await clickMobileFoldTitle(cdp, '__pinned__');
        assert.equal(reopened.collapsed, false, JSON.stringify(reopened));
        const after = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const sec = list.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
            return {
                rows: sec?.querySelectorAll('[data-mp-world]').length || 0,
                h: list.clientHeight,
                rowH: list.querySelector('.wbo-mp-sec-head')?.getBoundingClientRect().height || 0,
                scrollTop: list.scrollTop,
                cap: list._wboCapInfo || null,
            };
        });
        assert.ok(after.rows > 3, `re-open must keep more than three rows: ${JSON.stringify(after)}`);
        assert.ok(after.h >= after.rowH * 4, `re-open must be at least four rows high: ${JSON.stringify(after)}`);
        assert.ok(after.scrollTop <= collapsedState.scrollTop + 1, `re-open must not jump-scroll: ${JSON.stringify(after)}`);
    }, 'mobile=1');
});

test('246 U1: inline badge and pin share one box on mobile and desktop', async () => {
    const longTitle = '这是一个很长的世界书标题';
    const seed = {
        characters: [],
        selected_world_info: [longTitle, '全局乙', '全局丙'],
        worldbooks: Object.fromEntries([longTitle, '全局乙', '全局丙', '普通书'].map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true, showCharBooks: true,
            groups: [{ id: 'g-x', name: '分组' }], assignments: { 普通书: 'g-x' },
            pinnedBooks: [longTitle], dropdownCollapsed: {}, editorHiddenGroupIds: [], globalHiddenGroupIds: [],
        },
    };
    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        await withHost(viewport, seed, async (cdp) => {
            if (viewport.mobile) {
                await cdp.clickSelector('#wbo-mobile-editor-trigger');
                await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
                // 248 / ②: synthetic blocks start collapsed; the 全局世界书 pill opens its block.
                await switchMobilePill(cdp, '__globals__');
                await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-mp-list [data-wbo-global-badge]')));
            } else {
                await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
                await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown [data-wbo-global-badge]')));
            }
            await pause(120);
            const measured = await cdp.evalFn((mobile) => {
                const root = mobile ? '#wbo-mp-list' : '.select2-dropdown';
                const row = [...document.querySelectorAll(mobile
                    ? '#wbo-mp-list .wbo-mp-row'
                    : '.select2-dropdown li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')]
                    .find((el) => el.querySelector('[data-wbo-global-badge]') && el.querySelector('.wbo-s2-pin-btn, .wbo-mp-pin-btn'));
                if (!row) return null;
                const badge = row.querySelector('[data-wbo-global-badge]');
                const pin = row.querySelector('.wbo-s2-pin-btn, .wbo-mp-pin-btn');
                const title = row.querySelector('.wbo-mp-row-title, .wbo-s2-title');
                const br = badge.getBoundingClientRect();
                const pr = pin.getBoundingClientRect();
                return {
                    badgeH: Math.round(br.height), starH: Math.round(pr.height),
                    badgeCenter: Math.round(br.top + br.height / 2),
                    starCenter: Math.round(pr.top + pr.height / 2),
                    textBadges: [...row.querySelectorAll('.wbo-s2-badge:not(.is-more), .wbo-origin-badge:not(.is-more)')].length,
                    titleWidth: Math.round(title?.getBoundingClientRect().width || 0),
                    titleClient: title?.clientWidth || 0,
                    titleScroll: title?.scrollWidth || 0,
                    rowW: Math.round(row.getBoundingClientRect().width),
                    actionsW: Math.round((row.querySelector('.wbo-s2-right, .wbo-mp-row-actions')?.getBoundingClientRect().width) || 0),
                    titleText: title?.textContent || '',
                    titleClipped: Boolean(title && title.scrollWidth > title.clientWidth + 1),
                    rowH: Math.round(row.getBoundingClientRect().height),
                };
            }, viewport.mobile);
            assert.ok(measured, `${viewport.name}: row with global badge + pin`);
            assert.ok(Math.abs(measured.badgeH - measured.starH) <= 1, `${viewport.name}: ${JSON.stringify(measured)}`);
            assert.ok(Math.abs(measured.badgeCenter - measured.starCenter) <= 1, `${viewport.name}: ${JSON.stringify(measured)}`);
            assert.ok(measured.textBadges <= 2, `${viewport.name}: ${JSON.stringify(measured)}`);
            assert.ok(measured.titleWidth >= 120, `${viewport.name}: title width ${JSON.stringify(measured)}`);
            assert.equal(measured.titleClipped, false, `${viewport.name}: ${JSON.stringify(measured)}`);
            assert.ok(measured.rowH <= 38, `${viewport.name}: row height ${JSON.stringify(measured)}`);
        }, viewport.mobile ? 'mobile=1' : '');
    }
});

test('248 ②: synthetic blocks start collapsed and expandedBlock is never __globals__', async () => {
    const noFoldSeed = {
        ...foldContractSeed,
        pluginSettings: { ...foldContractSeed.pluginSettings, dropdownCollapsed: {}, dropdownCollapsedSingle: {} },
    };
    await withHost(VIEWPORTS.mobile, noFoldSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        const state = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const globals = list.querySelector('[data-mp-globals-sec]');
            const cap = list._wboCapInfo || {};
            const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            return {
                globalsCollapsed: Boolean(globals?.classList.contains('is-collapsed')),
                globalsBody: Boolean(globals?.querySelector(':scope > .wbo-mp-sec-body')),
                expandedBlock: cap.expandedBlock || '',
                saved: s.dropdownCollapsed?.__globals__,
                single: s.dropdownCollapsedSingle?.__globals__,
            };
        });
        assert.equal(state.globalsCollapsed, true, JSON.stringify(state));
        assert.equal(state.globalsBody, false, JSON.stringify(state));
        assert.notEqual(state.expandedBlock, '__globals__', JSON.stringify(state));
        assert.equal(state.saved, undefined, 'no saved key may be written by the default policy');
        assert.equal(state.single, undefined, JSON.stringify(state));
    }, 'mobile=1');
});

test('248 ③: favorites diagnostics are recorded and an empty body gets a neutral line', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__pinned__');
        const state = await cdp.evalFn(() => {
            const dev = JSON.parse(window.wboBuildDiagnostic('dev') || '{}');
            const body = document.querySelector('#wbo-mp-list [data-mp-toggle="__pinned__"]')
                ?.closest('.wbo-mp-sec')?.querySelector(':scope > .wbo-mp-sec-body');
            return { favorites: dev.favorites || null, bodyText: body?.textContent || '', bodyRows: body?.querySelectorAll('.wbo-mp-row').length || 0 };
        });
        assert.ok(state.favorites, 'favorites diagnostics must exist');
        for (const key of ['pinnedTotal', 'rowsRendered', 'bodyH', 'px', 'contentH']) {
            assert.ok(Number.isFinite(state.favorites[key]), `${key}: ${JSON.stringify(state.favorites)}`);
        }
        assert.equal(state.favorites.bodyRendered, true, JSON.stringify(state.favorites));
        assert.match(state.bodyText, /2\s*本已在「全局世界书」中/, JSON.stringify(state));
        assert.equal(state.bodyRows, 0, JSON.stringify(state));
    }, 'mobile=1');
});

test('248 ⑤: character worldbook rows keep two lines within 34px and stay 36px tall', async () => {
    const charSeed = {
        characters: [
            { avatar: 'alice.png', name: '角色名甲', data: { name: '角色名甲', extensions: { world: '角色书文件名' } } },
            { avatar: 'bob.png', name: '角色乙', data: { name: '角色乙', extensions: { world: '角色书乙文件名' } } },
        ],
        worldbooks: { 角色书文件名: { entries: {} }, 角色书乙文件名: { entries: {} }, 普通书: { entries: {} } },
        selected_world_info: [],
        pluginSettings: {
            autoScanNewCharacters: false, showCharBooks: true, showNativeOptgroups: true,
            charBookTitleMode: 'char_with_sub', hideCharBooksByDefault: false,
            groups: [{ id: 'g-x', name: '分组' }], assignments: { 普通书: 'g-x' },
            globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    };
    await withHost(VIEWPORTS.mobile, charSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await new Promise((resolve) => setTimeout(resolve, 200));
        const hasCharRow = await cdp.evalFn(() => Boolean(document.querySelector('#wbo-mp-list .wbo-mp-char-sec .wbo-mp-row')));
        if (!hasCharRow) {
            const dump = await cdp.evalFn(() => ({
                text: document.getElementById('wbo-mp-list')?.textContent?.slice(0, 300),
                sections: [...document.querySelectorAll('#wbo-mp-list .wbo-mp-sec')].map((el) => el.className),
                pills: [...document.querySelectorAll('#wbo-mp-pills [data-mp-pill]')].map((el) => el.getAttribute('data-mp-pill')),
                cfg: SillyTavern.getContext().extensionSettings.worldbook_organizer.showCharBooks,
            }));
            assert.fail(`character group row missing: ${JSON.stringify(dump)}`);
        }
        const measured = await cdp.evalFn(() => {
            const row = document.querySelector('#wbo-mp-list .wbo-mp-char-sec .wbo-mp-row');
            const text = row.querySelector('.wbo-mp-row-text');
            const title = row.querySelector('.wbo-mp-row-title');
            const sub = row.querySelector('.wbo-mp-row-sub');
            return {
                rowH: Math.round(row.getBoundingClientRect().height),
                textH: Math.round(text.getBoundingClientRect().height),
                titleH: Math.round(title?.getBoundingClientRect().height || 0),
                subH: Math.round(sub?.getBoundingClientRect().height || 0),
                scrollH: row.scrollHeight,
                clientH: row.clientHeight,
                title: title?.textContent || '',
                sub: sub?.textContent || '',
            };
        });
        assert.equal(measured.rowH, 36, JSON.stringify(measured));
        assert.ok(measured.titleH + measured.subH <= 34, `two-line block must be <= 34px: ${JSON.stringify(measured)}`);
        assert.ok(measured.scrollH <= measured.clientH + 1, `no clipping: ${JSON.stringify(measured)}`);
        assert.ok(measured.title && measured.sub, JSON.stringify(measured));
    }, 'mobile=1');
});

test('248 ⑥: keyboard focus/blur never moves the mobile picker panel (rect delta <= 1px)', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        const before = await cdp.evalFn(() => {
            const popover = document.querySelector('.wbo-mp-popover');
            const row = document.querySelector('#wbo-mp-list .wbo-mp-row');
            const title = row?.querySelector('.wbo-mp-row-title');
            const r = popover.getBoundingClientRect();
            return {
                rect: { top: Math.round(r.top), left: Math.round(r.left), h: Math.round(r.height) },
                top: popover.style.top, maxHeight: popover.style.maxHeight,
                titleLeft: title ? Math.round(title.getBoundingClientRect().left - row.getBoundingClientRect().left) : -1,
            };
        });
        await cdp.evalFn(() => {
            const popover = document.querySelector('.wbo-mp-popover');
            document.querySelector('#wbo-mp-search')?.focus();
            try { Object.defineProperty(window, 'innerHeight', { value: 460, configurable: true }); } catch { /* ignore */ }
            window.dispatchEvent(new Event('resize'));
            window.visualViewport?.dispatchEvent(new Event('resize'));
        });
        const during = await cdp.evalFn(() => {
            const popover = document.querySelector('.wbo-mp-popover');
            const r = popover.getBoundingClientRect();
            return { rect: { top: Math.round(r.top), left: Math.round(r.left), h: Math.round(r.height) }, top: popover.style.top, maxHeight: popover.style.maxHeight };
        });
        await cdp.evalFn(() => {
            const popover = document.querySelector('.wbo-mp-popover');
            document.querySelector('#wbo-mp-search')?.blur();
            try { Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true }); } catch { /* ignore */ }
            window.dispatchEvent(new Event('resize'));
            const r = popover.getBoundingClientRect();
            return r;
        });
        const after = await cdp.evalFn(() => {
            const popover = document.querySelector('.wbo-mp-popover');
            const r = popover.getBoundingClientRect();
            return { rect: { top: Math.round(r.top), left: Math.round(r.left), h: Math.round(r.height) }, top: popover.style.top, maxHeight: popover.style.maxHeight };
        });
        assert.ok(Math.abs(after.rect.top - before.rect.top) <= 1, `focus/blur moved the panel: ${JSON.stringify({ before, during, after })}`);
        assert.ok(Math.abs(after.rect.left - before.rect.left) <= 1, JSON.stringify({ before, after }));
        assert.equal(during.top, before.top, 'the keyboard must not recompute top');
        assert.equal(during.maxHeight, before.maxHeight, 'the keyboard must not recompute maxHeight');
        assert.ok(before.titleLeft <= 14, `row indent must be <= 14px (single source): ${before.titleLeft}`);
    }, 'mobile=1');
});

test('250 W7: five taps on a group title keep the mobile list height stable', async () => {
    const noFoldSeed = {
        ...foldContractSeed,
        pluginSettings: { ...foldContractSeed.pluginSettings, dropdownCollapsed: {}, dropdownCollapsedSingle: {} },
    };
    await withHost(VIEWPORTS.mobile, noFoldSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await new Promise((resolve) => setTimeout(resolve, 150));
        const heights = [];
        for (let i = 0; i < 5; i += 1) {
            await cdp.evalFn(() => {
                const head = [...document.querySelectorAll('#wbo-mp-list [data-mp-toggle]')]
                    .find((el) => el.getAttribute('data-mp-toggle') === 'g-plot');
                head?.click();
            });
            await new Promise((resolve) => setTimeout(resolve, 60));
            heights.push(await cdp.evalFn(() => Math.round(document.getElementById('wbo-mp-list').getBoundingClientRect().height)));
        }
        const cap = await cdp.evalFn(() => document.getElementById('wbo-mp-list')._wboCapInfo || null);
        assert.ok(cap?.heightStable, JSON.stringify(cap));
        // R16：收起变矮、展开回到同一上限；任何一次都不许超过 maxPx+2。
        assert.ok(heights.every((h) => h <= cap.maxPx + 2), `${JSON.stringify(heights)} vs max ${cap.maxPx}`);
        assert.ok(cap.heightStable.expand.spread <= 2, JSON.stringify(cap.heightStable));
        assert.ok(cap.heightStable.collapse.spread <= 2, JSON.stringify(cap.heightStable));
        assert.equal(cap.heightStable.grewOnClick, false, JSON.stringify(cap.heightStable));
        assert.equal(cap.grewOnClick, false, JSON.stringify(cap));
        assert.ok(['n-bars', 'collapsed'].includes(cap.mode), JSON.stringify(cap));
        assert.ok(cap.fitInputs && Number.isFinite(cap.fitInputs.hostSpaceH), JSON.stringify(cap.fitInputs));
    }, 'mobile=1');
});

test('250 W4: an empty favorites block still renders a body with a neutral line', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__pinned__');
        const state = await cdp.evalFn(() => {
            const dev = JSON.parse(window.wboBuildDiagnostic('dev') || '{}');
            const sec = document.querySelector('#wbo-mp-list [data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
            return { favorites: dev.favorites || null, hasBody: Boolean(sec?.querySelector(':scope > .wbo-mp-sec-body')) };
        });
        assert.ok(state.favorites, JSON.stringify(state));
        assert.equal(state.favorites.bodyRendered, true, JSON.stringify(state.favorites));
        assert.equal(state.favorites.neutralLine, true, JSON.stringify(state.favorites));
        assert.equal(state.favorites.rowsRendered, 0, JSON.stringify(state.favorites));
        assert.equal(state.hasBody, true, JSON.stringify(state));
    }, 'mobile=1');
});

test('251 X1: the phone all view is seven rows plus slack and the 7th row is fully visible', async () => {
    const bookNames = Array.from({ length: 9 }, (_, i) => `七行书${i + 1}`);
    const noFoldSeed = {
        characters: [],
        selected_world_info: [],
        worldbooks: Object.fromEntries(bookNames.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: bookNames.map((_, i) => ({ id: `g7-${i}`, name: `七行组${i + 1}` })),
            assignments: Object.fromEntries(bookNames.map((name, i) => [name, `g7-${i}`])),
            pinnedBooks: [], dropdownCollapsed: {},
            editorHiddenGroupIds: [], globalHiddenGroupIds: [],
        },
    };
    await withHost(VIEWPORTS.mobile, noFoldSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await new Promise((resolve) => setTimeout(resolve, 180));
        const state = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const cap = list._wboCapInfo || {};
            const units = [...list.querySelectorAll('.wbo-mp-sec-head, .wbo-mp-row')]
                .filter((el) => el.getClientRects().length)
                .map((el) => el.getBoundingClientRect().height);
            const lr = list.getBoundingClientRect();
            return {
                n: cap.capGroups,
                px: cap.px,
                maxPx: cap.maxPx,
                rowH: cap.rowH,
                rowHExact: cap.rowHExact,
                rowHeights: cap.rowHeights || [],
                rowSum: cap.rowSum,
                listBottom: cap.listBottom,
                lastVisibleRowBottom: cap.lastVisibleRowBottom,
                rowsVisible: cap.rowsVisible,
                unitSum: Math.round(units.slice(0, cap.capGroups).reduce((s, h) => s + h, 0)),
                fits: cap.lastVisibleRowBottom <= cap.listBottom + 1,
            };
        });
        assert.equal(state.n, 7, JSON.stringify(state));
        const slack = Math.max(6, Math.ceil(state.rowH * 0.2));
        assert.ok(state.px >= state.unitSum + 6, `px must sum real row heights + >=6px slack: ${JSON.stringify(state)}`);
        assert.ok(state.rowsVisible >= 7, JSON.stringify(state));
        assert.equal(state.fits, true, JSON.stringify(state));
        assert.ok(Number.isFinite(state.rowHExact) && state.rowHExact > 0, JSON.stringify(state));
        assert.ok(state.listBottom - state.lastVisibleRowBottom >= 0, JSON.stringify(state));
    }, 'mobile=1');
});

test('251 X2: badges keep their prefix when truncated (never 剧场与状态)', async () => {
    await withHost(VIEWPORTS.desktop, { characters: [], selected_world_info: [], worldbooks: { 书甲: { entries: {} } } }, async (cdp) => {
        const state = await cdp.evalFn(() => {
            const badge = document.createElement('span');
            badge.className = 'wbo-s2-badge';
            badge.textContent = '小剧场与状态栏';
            badge.setAttribute('title', '小剧场与状态栏');
            document.body.append(badge);
            const cs = getComputedStyle(badge);
            return {
                text: badge.textContent,
                clipped: badge.scrollWidth > badge.clientWidth,
                overflow: cs.overflow,
                ellipsis: cs.textOverflow,
                align: cs.textAlign,
                justify: cs.justifyContent,
                title: badge.getAttribute('title'),
            };
        });
        assert.equal(state.text.startsWith('小剧场'), true, JSON.stringify(state));
        assert.equal(state.text.startsWith('剧场与状态'), false, JSON.stringify(state));
        assert.equal(state.ellipsis, 'ellipsis', JSON.stringify(state));
        assert.equal(state.align, 'left', JSON.stringify(state));
        assert.notEqual(state.justify, 'center', JSON.stringify(state));
        assert.equal(state.title, '小剧场与状态栏', JSON.stringify(state));
        assert.equal(state.clipped, true, JSON.stringify(state));
    });
});

test('251 X5: favorites has a non-empty body and cap never reports placeholder zeros', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        const state = await cdp.evalFn(() => {
            const dev = JSON.parse(window.wboBuildDiagnostic('dev') || '{}');
            return { favorites: dev.favorites || null, cap: dev.dropdownLimit?.cap || null };
        });
        assert.ok(state.favorites, JSON.stringify(state));
        assert.equal(state.favorites.bodyRendered, true, JSON.stringify(state.favorites));
        assert.ok(state.favorites.neutralLine === true || state.favorites.rowsRendered > 0, JSON.stringify(state.favorites));
        if (state.cap) {
            assert.ok(Number(state.cap.px) > 0 || state.cap.reason === 'absent', JSON.stringify(state.cap));
        }
    }, 'mobile=1');
});

test('251 Y2: five alternating title clicks only ever shrink the all view', async () => {
    const names = Array.from({ length: 5 }, (_, i) => `Y2书${i + 1}`);
    const seedY2 = {
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(names.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true,
            groups: names.map((_, i) => ({ id: `y2-${i}`, name: `Y2组${i + 1}` })),
            assignments: Object.fromEntries(names.map((name, i) => [name, `y2-${i}`])),
            pinnedBooks: [], dropdownCollapsed: {}, editorHiddenGroupIds: [], globalHiddenGroupIds: [],
        },
    };
    await withHost(VIEWPORTS.mobile, seedY2, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await new Promise((resolve) => setTimeout(resolve, 180));
        let prev = await cdp.evalFn(() => Math.round(document.getElementById('wbo-mp-list').clientHeight));
        const peaks = [];
        for (let i = 0; i < 5; i += 1) {
            await cdp.evalFn(() => document.querySelector('#wbo-mp-list [data-mp-toggle="y2-1"]')?.click());
            await new Promise((resolve) => setTimeout(resolve, 80));
            const now = await cdp.evalFn(() => Math.round(document.getElementById('wbo-mp-list').clientHeight));
            assert.ok(now <= prev + 2, `click ${i + 1} must not grow the box (${prev} -> ${now})`);
            peaks.push(now);
            prev = now;
        }
        const cap = await cdp.evalFn(() => document.getElementById('wbo-mp-list')._wboCapInfo || {});
        assert.ok(cap.heightStable.expand.spread <= 2, JSON.stringify(cap.heightStable));
        assert.ok(cap.heightStable.collapse.spread <= 2, JSON.stringify(cap.heightStable));
        assert.equal(cap.heightStable.grewOnClick, false, JSON.stringify(cap.heightStable));
        assert.ok(peaks.every((px) => px <= cap.maxPx + 2), JSON.stringify({ peaks, maxPx: cap.maxPx }));
    }, 'mobile=1');
});

test('a single-group view fits three rows of content', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__globals__');
        const state = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const head = list.querySelector('.wbo-mp-sec-head');
            const row = list.querySelector('.wbo-mp-row');
            return {
                listHeight: list.clientHeight,
                rowH: head?.getBoundingClientRect().height || 0,
                bookRowH: row?.getBoundingClientRect().height || 0,
                rows: list.querySelectorAll('[data-mp-world]').length,
                cap: list._wboCapInfo || null,
            };
        });
        assert.equal(state.rows, 3, JSON.stringify(state));
        // head + 3 books, not the old N=5 floor.
        assert.ok(state.listHeight <= state.rowH + state.bookRowH * 3 + 4, JSON.stringify(state));
        assert.ok(state.listHeight < state.rowH * 5, JSON.stringify(state));
        assert.equal(state.cap?.mode, 'expanded', JSON.stringify(state.cap));
    }, 'mobile=1');
});

test('a collapsed-only view fits one row', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__globals__');
        const folded = await clickMobileFoldTitle(cdp, '__globals__');
        assert.equal(folded.collapsed, true, JSON.stringify(folded));
        assert.ok(folded.listHeight <= folded.rowH * 2, JSON.stringify(folded));
    }, 'mobile=1');
});

test('collapsing shrinks the box and never scrolls', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, '__globals__');
        await cdp.evalFn(() => { document.getElementById('wbo-mp-list').scrollTop = 99; });
        const before = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            return { h: list.clientHeight, scrollTop: list.scrollTop };
        });
        const folded = await clickMobileFoldTitle(cdp, '__globals__');
        const after = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            return { h: list.clientHeight, scrollTop: list.scrollTop };
        });
        assert.equal(folded.collapsed, true, JSON.stringify(folded));
        assert.ok(after.h < before.h, `collapse must shrink: ${JSON.stringify({ before, after })}`);
        assert.ok(after.scrollTop <= before.scrollTop, `collapse must not scroll: ${JSON.stringify({ before, after })}`);
    }, 'mobile=1');
});

const sizingSeed = {
    characters: [],
    selected_world_info: ['全局甲', '全局乙', '全局丙'],
    worldbooks: Object.fromEntries([
        '全局甲', '全局乙', '全局丙',
        '文风书一', '文风书二', '文风书三', '文风书四', '文风书五', '文风书六',
    ].map((name) => [name, { entries: {} }])),
    pluginSettings: {
        autoScanNewCharacters: false, showCharBooks: true, showNativeOptgroups: true,
        groups: [{ id: 'g-style', name: '文风' }],
        assignments: {
            文风书一: 'g-style', 文风书二: 'g-style', 文风书三: 'g-style',
            文风书四: 'g-style', 文风书五: 'g-style', 文风书六: 'g-style',
        },
        dropdownCollapsed: { 'g-style': true },
        editorHiddenGroupIds: [], globalHiddenGroupIds: [], pinnedBooks: [],
    },
};

test('390x844: entering a group pill expands that group by default', async () => {
    await withHost(VIEWPORTS.mobile, foldContractSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        const before = await cdp.evalFn(() => {
            const sec = document.querySelector('#wbo-mp-list [data-mp-toggle="g-plot"]')?.closest('.wbo-mp-sec');
            return { collapsed: Boolean(sec?.classList.contains('is-collapsed')) };
        });
        assert.deepEqual(before, { collapsed: true }, 'the all view still honors the saved fold');
        await switchMobilePill(cdp, 'g-plot');
        const entered = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const sec = list.querySelector('[data-mp-toggle="g-plot"]')?.closest('.wbo-mp-sec');
            return {
                collapsed: Boolean(sec?.classList.contains('is-collapsed')),
                rows: sec?.querySelectorAll('[data-mp-world]').length || 0,
                saved: SillyTavern.getContext().extensionSettings.worldbook_organizer.dropdownCollapsedSingle['g-plot'],
                all: SillyTavern.getContext().extensionSettings.worldbook_organizer.dropdownCollapsed['g-plot'],
            };
        });
        assert.equal(entered.collapsed, false, 'entering the group must expand it');
        assert.ok(entered.rows > 0, 'the expanded group must render its rows');
        assert.equal(entered.saved, false, 'the forced expansion is written to the single-view store');
        assert.equal(entered.all, true, 'the all-view store is untouched');
        // Manual fold must persist; close/reopen does not re-enter the pill, so it must stay folded.
        await cdp.evalFn(() => document.querySelector('#wbo-mp-list [data-mp-toggle="g-plot"]')?.click());
        const folded = await cdp.evalFn(() => {
            const sec = document.querySelector('#wbo-mp-list [data-mp-toggle="g-plot"]')?.closest('.wbo-mp-sec');
            return {
                collapsed: Boolean(sec?.classList.contains('is-collapsed')),
                saved: SillyTavern.getContext().extensionSettings.worldbook_organizer.dropdownCollapsedSingle['g-plot'],
            };
        });
        assert.equal(folded.collapsed, true);
        assert.equal(folded.saved, true, 'manual fold must be saved in the single-view store');
        // Leaving and re-entering the group pill must respect the manual fold.
        await switchMobilePill(cdp, '__all__');
        await switchMobilePill(cdp, 'g-plot');
        const reentered = await cdp.evalFn(() => {
            const sec = document.querySelector('#wbo-mp-list [data-mp-toggle="g-plot"]')?.closest('.wbo-mp-sec');
            return { collapsed: Boolean(sec?.classList.contains('is-collapsed')) };
        });
        assert.equal(reentered.collapsed, true, 'manual fold must survive leaving/re-entering the group pill');
        await cdp.evalFn(() => document.querySelector('.wbo-mp-backdrop')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
        await waitForCondition(cdp, () => !document.getElementById('wbo-mobile-picker-overlay'));
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        const reopened = await cdp.evalFn(() => {
            const sec = document.querySelector('#wbo-mp-list [data-mp-toggle="g-plot"]')?.closest('.wbo-mp-sec');
            return {
                active: document.querySelector('#wbo-mp-pills [data-mp-pill].is-active')?.getAttribute('data-mp-pill'),
                collapsed: Boolean(sec?.classList.contains('is-collapsed')),
            };
        });
        assert.equal(reopened.active, 'g-plot');
        assert.equal(reopened.collapsed, true, 'manual fold must survive close/reopen');
    }, 'mobile=1');
});

test('390x844: a group view fits content up to the N-row cap when the globals block is present', async () => {
    await withHost(VIEWPORTS.mobile, sizingSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        await switchMobilePill(cdp, 'g-style');
        // Old builds may start folded; force the same expanded state for the measurement.
        await cdp.evalFn(() => {
            const sec = document.querySelector('#wbo-mp-list [data-mp-toggle="g-style"]')?.closest('.wbo-mp-sec');
            if (sec?.classList.contains('is-collapsed')) sec.querySelector('[data-mp-toggle]')?.click();
            // v2.35.235: non-active blocks default collapsed in a single-group view; this
            // measurement needs the globals block open to verify the content-height rule.
            const globalsSec = document.querySelector('#wbo-mp-list [data-mp-globals-sec]');
            if (globalsSec?.classList.contains('is-collapsed')) globalsSec.querySelector('[data-mp-toggle]')?.click();
        });
        await pause(120);
        const measured = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const rowH = list.querySelector('.wbo-mp-sec-head')?.getBoundingClientRect().height || 0;
            const capRaw = list.style.getPropertyValue('--wbo-mp-list-max');
            return {
                cap: Number.parseFloat(capRaw),
                capRaw,
                contentH: list.scrollHeight,
                capInfo: list._wboCapInfo || null,
                rowH,
                nBars: rowH * 5 + 3,
                globalsSections: document.querySelectorAll('#wbo-mp-list [data-mp-globals-sec]').length,
                collapsed: Boolean(list.querySelector('[data-mp-toggle="g-style"]')?.closest('.wbo-mp-sec')?.classList.contains('is-collapsed')),
                rows: list.querySelectorAll('[data-mp-world]').length,
            };
        });
        assert.equal(measured.globalsSections, 1, 'the synthetic globals block must be present');
        assert.equal(measured.collapsed, false, 'the group must be expanded for this measurement');
        assert.ok(measured.rows > 6, `expected the globals + group rows, got ${measured.rows}`);
        assert.ok(measured.contentH > measured.nBars,
            `content (${measured.contentH}) must exceed the N-bar cap (${measured.nBars})`);
        assert.ok(Number.isFinite(measured.cap), `--wbo-mp-list-max must be set (${measured.capRaw})`);
        assert.ok(measured.cap <= Math.max((measured.capInfo?.expandedRaw || 0), (measured.capInfo?.contentH || 0) + 2, measured.nBars + 4),
        `cap (${measured.cap}) exceeds its ceiling: ${JSON.stringify(measured)}`);
        assert.ok(measured.cap <= (measured.capInfo?.contentH || 0) + 2,
            `content fit must not exceed contentH: ${JSON.stringify(measured)}`);
        assert.ok(['expanded', 'fit-n', 'fit', 'n-bars'].includes(measured.capInfo?.mode), JSON.stringify(measured.capInfo));
    }, 'mobile=1');
});

const pillScrollSeed = {
    characters: [],
    selected_world_info: [],
    worldbooks: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`分组书${i + 1}`, { entries: {} }])),
    pluginSettings: {
        autoScanNewCharacters: false, showCharBooks: false, showNativeOptgroups: true,
        groups: Array.from({ length: 9 }, (_, i) => ({ id: `g-${i + 1}`, name: `分组${i + 1}` })),
        assignments: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`分组书${i + 1}`, `g-${i + 1}`])),
        dropdownCollapsed: {}, editorHiddenGroupIds: [], globalHiddenGroupIds: [], pinnedBooks: [],
    },
};

async function openMobileEditor(cdp) {
    await cdp.clickSelector('#wbo-mobile-editor-trigger');
    await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-pills')));
}

test('390x844: pills keep their horizontal scroll between opens', async () => {
    await withHost(VIEWPORTS.mobile, pillScrollSeed, async (cdp) => {
        await openMobileEditor(cdp);
        const set = await cdp.evalFn(() => {
            const pills = document.querySelector('#wbo-mp-pills');
            const max = Math.max(0, pills.scrollWidth - pills.clientWidth);
            pills.scrollLeft = Math.min(120, max);
            pills.dispatchEvent(new Event('scroll'));
            return { left: pills.scrollLeft, max };
        });
        assert.ok(set.max > 120, `the pill row must overflow for this test (max=${set.max})`);
        await pause(240); // 150 ms debounce + margin
        await cdp.evalFn(() => document.querySelector('.wbo-mp-backdrop')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
        await waitForCondition(cdp, () => !document.getElementById('wbo-mobile-picker-overlay'));
        await openMobileEditor(cdp);
        await pause(160); // restore runs in rAF after the pill row is laid out
        const after = await cdp.evalFn(() => {
            const pills = document.querySelector('#wbo-mp-pills');
            return { left: pills.scrollLeft, max: Math.max(0, pills.scrollWidth - pills.clientWidth) };
        });
        assert.ok(Math.abs(after.left - 120) <= 4, `expected scrollLeft ≈120, got ${after.left} (max=${after.max})`);
    }, 'mobile=1');
});

test('390x844: the all pill stays pinned while the pill row scrolls', async () => {
    await withHost(VIEWPORTS.mobile, pillScrollSeed, async (cdp) => {
        await openMobileEditor(cdp);
        const state = await cdp.evalFn(() => {
            const pills = document.getElementById('wbo-mp-pills');
            const track = pills;
            track.scrollLeft = track.scrollWidth - track.clientWidth;
            const all = pills.querySelector('[data-mp-pill="__all__"]');
            const pr = pills.getBoundingClientRect();
            const ar = all.getBoundingClientRect();
            const style = getComputedStyle(all);
            return {
                delta: Math.abs(ar.left - pr.left),
                max: track.scrollWidth - track.clientWidth,
                trackLeft: track.getBoundingClientRect().left,
                allRight: ar.right,
                position: style.position,
                zIndex: Number(style.zIndex) || 0,
                background: style.backgroundColor,
            };
        });
        assert.ok(state.max > 0, 'the pill row must overflow for this test');
        assert.ok(state.delta <= 2, `the all pill must stay at the left edge (delta=${state.delta}px)`);
        // WHY: The current rail owns the sticky all pill; it is not a separate sibling track.
        assert.equal(state.position, 'sticky');
        assert.ok(state.allRight > state.trackLeft);
        assert.ok(state.zIndex >= 3, `the sticky all pill must paint above the row (z=${state.zIndex})`);
        assert.notEqual(state.background, 'rgba(0, 0, 0, 0)', 'the sticky all pill needs an opaque background');
    }, 'mobile=1');
});

// --- v2.35.230：展开分组的高度与滚动规则（展开最多 7 本书；收起不滚） ---
const EXPANDED_SEED_BOOKS = [
    { group: 'g-1', books: Array.from({ length: 12 }, (_, i) => `分组1书${i + 1}`) },
    { group: 'g-2', books: ['分组2书1'] },
    { group: 'g-3', books: ['分组3书1'] },
    { group: 'g-4', books: ['分组4书1'] },
    { group: 'g-5', books: Array.from({ length: 12 }, (_, i) => `分组5书${i + 1}`) },
    { group: 'g-6', books: ['分组6书1'] },
    { group: 'g-7', books: ['分组7书1'] },
];
const TALL_MOBILE = { name: '390x1000', width: 390, height: 1000, deviceScaleFactor: 2, mobile: true };
const expandSeed = {
    characters: [],
    selected_world_info: [],
    worldbooks: Object.fromEntries(
        EXPANDED_SEED_BOOKS.flatMap(({ books }) => books).map((name) => [name, { entries: {} }]),
    ),
    pluginSettings: {
        autoScanNewCharacters: false, showCharBooks: false, showNativeOptgroups: true,
        groups: EXPANDED_SEED_BOOKS.map(({ group }) => ({ id: group, name: `分组${group.slice(2)}` })),
        assignments: Object.fromEntries(
            EXPANDED_SEED_BOOKS.flatMap(({ group, books }) => books.map((name) => [name, group])),
        ),
        dropdownCollapsed: Object.fromEntries(EXPANDED_SEED_BOOKS.map(({ group }) => [group, true])),
        editorHiddenGroupIds: [], globalHiddenGroupIds: [], pinnedBooks: [],
    },
};

async function expandGroup(cdp, gid) {
    return cdp.evalFn((groupId) => {
        const list = document.getElementById('wbo-mp-list');
        const rowH = list.querySelector('.wbo-mp-sec-head')?.getBoundingClientRect().height || 0;
        list.querySelector(`[data-mp-toggle="${groupId}"]`)?.click();
        const sec = list.querySelector(`[data-mp-toggle="${groupId}"]`)?.closest('.wbo-mp-sec');
        const firstBook = sec?.querySelector('.wbo-mp-row');
        const lr = list.getBoundingClientRect();
        const br = firstBook?.getBoundingClientRect();
        const rows = [...(sec?.querySelectorAll('.wbo-mp-row') || [])];
        // 用户验收口径：与列表可视区相交的行数（第 7 行即使只露出 8px 也算看到）。
        const visibleRows = rows.filter((row) => {
            const r = row.getBoundingClientRect();
            return r.bottom > lr.top + 1 && r.top < lr.bottom - 1;
        }).length;
        return {
            rowH,
            bookRowH: rows[0]?.getBoundingClientRect().height || 0,
            clientHeight: list.clientHeight,
            listBottom: lr.bottom,
            scrollTop: list.scrollTop,
            capHeight: innerHeight * 0.58 + 2,
            collapsed: Boolean(sec?.classList.contains('is-collapsed')),
            firstBookVisible: Boolean(br && br.top >= lr.top - 1 && br.bottom <= lr.bottom + 1),
            visibleRows,
            totalRows: rows.length,
        };
    }, gid);
}

test('250 W7: expanding the last group keeps the all-view height and renders its books', async () => {
    await withHost(TALL_MOBILE, expandSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        const state = await expandGroup(cdp, 'g-5');
        assert.equal(state.collapsed, false, 'the group must expand');
        // 250 / W7 + R16: 「全部」高度 = N 行 + 余量；展开只让行可见，不再把框拉高。
        const cap = await cdp.evalFn(() => document.getElementById('wbo-mp-list')._wboCapInfo || {});
        const slack = Math.max(6, Math.ceil((cap.rowH || state.rowH) * 0.2));
        assert.ok(Math.abs(state.clientHeight - ((cap.rowSum || 0) + slack)) <= 2,
            `the all view must stay N rows + slack tall (h=${state.clientHeight}, cap=${JSON.stringify(cap)})`);
        assert.ok(state.clientHeight <= state.capHeight,
            `the box must stay under CAP (h=${state.clientHeight}, cap=${state.capHeight})`);
        assert.ok(state.totalRows >= 6, `the expanded group must render its books (${JSON.stringify(state)})`);
    }, 'mobile=1');
});

test('expanding a group shows up to six book rows', async () => {
    await withHost(TALL_MOBILE, expandSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        const state = await expandGroup(cdp, 'g-1');
        assert.equal(state.collapsed, false);
        assert.equal(state.totalRows, 12, 'the group really has twelve books');
        // 250 / W7: 「全部」高度恒定 N 行，展开只切行显隐；6 行里含组标题，所以书行 ≥5。
        assert.ok(state.visibleRows >= 5,
            `expanding must reveal rows without growing the box (${JSON.stringify(state)})`);
        const afterCollapse = await expandGroup(cdp, 'g-1');
        // R16：收起必须变矮；再次展开回到同一个上限（不会更大）。
        assert.ok(afterCollapse.clientHeight <= state.clientHeight + 2,
            `collapse must shrink or stay (${JSON.stringify({ state, afterCollapse })})`);
    }, 'mobile=1');
});

test('collapsing a group never scrolls the list', async () => {
    await withHost(VIEWPORTS.mobile, bareSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
        const before = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            list.scrollTop = Math.min(120, Math.max(0, list.scrollHeight - list.clientHeight));
            const sec = list.querySelector('[data-mp-toggle="g-3"]')?.closest('.wbo-mp-sec');
            return { scrollTop: list.scrollTop, collapsed: Boolean(sec?.classList.contains('is-collapsed')) };
        });
        assert.equal(before.collapsed, false, 'g-3 must start expanded in the all view');
        const after = await cdp.evalFn(() => {
            const list = document.getElementById('wbo-mp-list');
            const beforeTop = list.scrollTop;
            list.querySelector('[data-mp-toggle="g-3"]')?.click();
            const sec = list.querySelector('[data-mp-toggle="g-3"]')?.closest('.wbo-mp-sec');
            const bare = list.querySelector('.wbo-mp-bare-sec');
            return {
                beforeTop,
                afterTop: list.scrollTop,
                collapsed: Boolean(sec?.classList.contains('is-collapsed')),
                bareVisible: Boolean(bare && bare.getBoundingClientRect().top >= list.getBoundingClientRect().top - 1),
            };
        });
        assert.equal(after.collapsed, true);
        assert.ok(after.afterTop <= after.beforeTop + 1,
            `collapse must not scroll down (${after.beforeTop} -> ${after.afterTop})`);
        assert.equal(after.bareVisible, true, 'the leading bare block must be visible after collapse');
    }, 'mobile=1');
});

const prefix = '/scripts/extensions/third-party/worldbook-organizer/';

async function footerOrder(cdp, confirmSel, cancelSel) {
    return cdp.evalFn((ok, no) => {
        const a = document.querySelector(ok);
        const b = document.querySelector(no);
        if (!a || !b) return { missing: [!a && ok, !b && no].filter(Boolean) };
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const hit = (el, r) => el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        return { confirmLeft: ra.left < rb.left, confirmHit: hit(a, ra), cancelHit: hit(b, rb), inView: rb.right <= innerWidth + 1 };
    }, confirmSel, cancelSel);
}

for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
    test(`${viewport.name}: dialogs put confirm on the left and cancel on the right`, async () => {
        await withHost(viewport, comboSeed, async (cdp) => {
            await openManager(cdp);
            await cdp.clickSelector('[data-action="open-combos-modal"]');
            await cdp.clickSelector('#wbo-cmb-free-new-btn');
            const combo = await footerOrder(cdp, '#wbo-cmb-save-apply-btn', '#wbo-cmb-cancel-edit-btn');
            assert.deepEqual(combo, { confirmLeft: true, confirmHit: true, cancelHit: true, inView: true }, `combo: ${JSON.stringify(combo)}`);
            const only = await footerOrder(cdp, '#wbo-cmb-save-only-btn', '#wbo-cmb-cancel-edit-btn');
            assert.equal(only.confirmLeft, true);
            await cdp.clickSelector('#wbo-cmb-cancel-edit-btn');
            await waitForCondition(cdp, () => !document.getElementById('wbo-cmb-step-list').hidden);
            await cdp.clickSelector('.wbo-modal:has(#wbo-cmb-step-list) .wbo-modal-close');
            await waitForCondition(cdp, () => !document.getElementById('wbo-cmb-step-list'));

            await cdp.evalFn((p) => import(p + 'src/panel-import-rules.js').then((m) => m.openImportRulesModal({ stack: true })), prefix);
            await waitForCondition(cdp, () => document.querySelector('[data-import-rules-save]'));
            const rules = await footerOrder(cdp, '[data-import-rules-save]', '[data-import-rules-cancel]');
            assert.deepEqual(rules, { confirmLeft: true, confirmHit: true, cancelHit: true, inView: true }, `import rules: ${JSON.stringify(rules)}`);
            await cdp.clickSelector('[data-import-rules-cancel]');
        }, viewport.mobile ? 'mobile=1' : '');
    });
}

const excludeSeed = {
    characters: [], selected_world_info: [],
    worldbooks: { '甲组书一': { entries: {} }, '乙组书一': { entries: {} } },
    pluginSettings: {
        autoScanNewCharacters: false, showCharBooks: false,
        groups: [{ id: 'g-a', name: '测试分组甲' }, { id: 'g-b', name: '测试分组乙' }],
        assignments: { '甲组书一': 'g-a', '乙组书一': 'g-b' },
        globalHiddenGroupIds: ['g-b'], editorHiddenGroupIds: [],
    },
};

for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
    test(`${viewport.name}: exclusion chips show group names with accessible visible and excluded states`, async () => {
        await withHost(viewport, excludeSeed, async (cdp) => {
            await cdp.clickSelector('#wbo-wi-merged-btn');
            await cdp.clickSelector('[data-qhub-tab="exclude"]');
            const chip = (gid) => cdp.evalFn((id) => {
                const btn = document.querySelector('[data-qe-target="globalHiddenGroupIds"][data-qe-gid="' + id + '"]');
                return { shown: btn.getAttribute('aria-pressed') === 'true', excluded: btn.classList.contains('is-excluded'), text: btn.textContent.trim(), marks: btn.querySelectorAll('.wbo-local-cat-mark, .wbo-pill-dot, .wbo-exclude-chip-state').length, pressed: btn.getAttribute('aria-pressed'), label: btn.getAttribute('aria-label') };
            }, gid);
            const saved = () => cdp.evalFn(() => [...SillyTavern.getContext().extensionSettings.worldbook_organizer.globalHiddenGroupIds].sort());
            assert.deepEqual(await chip('g-a'), { shown: true, excluded: false, text: '测试分组甲', marks: 0, pressed: 'true', label: '测试分组甲：显示中，点击排除' });
            assert.deepEqual(await chip('g-b'), { shown: false, excluded: true, text: '测试分组乙', marks: 0, pressed: 'false', label: '测试分组乙：已排除，点击恢复显示' });
            assert.deepEqual(await saved(), ['g-b'], 'old saved setting loads unchanged');
            await cdp.clickSelector('[data-qe-target="globalHiddenGroupIds"][data-qe-gid="g-a"]');
            await pause(150);
            assert.equal((await chip('g-a')).excluded, true);
            assert.deepEqual(await saved(), ['g-a', 'g-b']);
            await cdp.clickSelector('[data-qe-preset="clear"][data-qe-scope="globalHiddenGroupIds"]');
            await pause(150);
            assert.deepEqual(await saved(), [], '全部显示 clears exclusions');
            assert.equal((await chip('g-b')).shown, true);
            const count = await cdp.evalFn(() => document.querySelector('[data-qe-count="globalHiddenGroupIds"]').textContent);
            assert.equal(count, '显示 4 组 · 排除 0 组');
        }, viewport.mobile ? 'mobile=1' : '');
    });
}

const followExcludeSeed = {
    ...excludeSeed,
    worldbooks: { ...excludeSeed.worldbooks, '丙组书一': { entries: {} }, '丁组书一': { entries: {} } },
    pluginSettings: { ...excludeSeed.pluginSettings, groups: [...excludeSeed.pluginSettings.groups, { id: 'g-c', name: '测试分组丙' }, { id: 'g-d', name: '测试分组丁' }], assignments: { ...excludeSeed.pluginSettings.assignments, '丙组书一': 'g-c', '丁组书一': 'g-d' }, globalHiddenGroupIds: ['g-a'], editorHiddenGroupIds: ['g-b'], outsideDropdownFollowHostTheme: true },
};
for (const viewport of [
    { name: '360x800', width: 360, height: 800, deviceScaleFactor: 2, mobile: true },
    VIEWPORTS.mobile,
    VIEWPORTS.desktop,
]) {
    test(viewport.name + ': exclusion editor follows live globals and preserves its snapshot', async () => {
        await withHost(viewport, followExcludeSeed, async (cdp) => {
            await cdp.clickSelector('#wbo-wi-merged-btn');
            await cdp.clickSelector('[data-qhub-tab="exclude"]');
            const editorTab = '[data-qe-scope-tab="editorHiddenGroupIds"]';
            const globalTab = '[data-qe-scope-tab="globalHiddenGroupIds"]';
            const state = () => cdp.evalFn(() => {
                const settings = SillyTavern.getContext().extensionSettings.worldbook_organizer;
                const pop = document.querySelector('.wbo-qhub-popover');
                const visiblePanes = [...pop.querySelectorAll('[data-qe-scope-pane]')].filter((pane) => !pane.hidden && getComputedStyle(pane).display !== 'none');
                const actions = pop.querySelector('[data-qe-actions="editorHiddenGroupIds"]');
                const bg = getComputedStyle(pop).backgroundColor;
                const colorParts = bg.match(/^rgba?\((.*)\)$/)?.[1] || '';
                const alphaPart = colorParts.includes('/') ? colorParts.split('/')[1].trim() : colorParts.split(',')[3]?.trim();
                const shellAlpha = alphaPart === undefined ? 1 : Number(alphaPart);
                return {
                    follow: pop.querySelector('[data-qe-follow-switch]').getAttribute('aria-checked'),
                    independentHidden: pop.querySelector('[data-qe-independent]').hidden,
                    status: pop.querySelector('[data-qe-follow-status]').textContent.trim(),
                    editorSnapshot: [...settings.editorHiddenGroupIds],
                    globalHidden: [...settings.globalHiddenGroupIds],
                    editorChipA: pop.querySelector('[data-qe-target="editorHiddenGroupIds"][data-qe-gid="g-a"]')?.getAttribute('aria-pressed'),
                    editorChipB: pop.querySelector('[data-qe-target="editorHiddenGroupIds"][data-qe-gid="g-b"]')?.getAttribute('aria-pressed'),
                    visiblePanes: visiblePanes.length,
                    shellImage: getComputedStyle(pop).backgroundImage,
                    shellAlpha,
                    actionWrap: getComputedStyle(actions).flexWrap,
                    actionOverflow: actions.scrollWidth - actions.clientWidth,
                    width: pop.getBoundingClientRect().width,
                };
            });
            await cdp.clickSelector(editorTab);
            const before = await state();
            assert.equal(before.follow, 'false');
            assert.equal(before.visiblePanes, 1);
            assert.equal(before.editorChipA, 'true');
            assert.equal(before.editorChipB, 'false');
            assert.equal(before.shellImage, 'none', 'exclusion surface suppresses sampled host texture');
            assert.equal(before.shellAlpha, 1, 'exclusion surface is opaque');
            const probeRect = await cdp.evalFn(() => {
                const pop = document.querySelector('.wbo-qhub-popover');
                const rect = pop.getBoundingClientRect();
                const underlay = document.createElement('div');
                underlay.id = 'wbo-exclusion-underlay-probe';
                underlay.textContent = '底层高对比文字探针 · 不应透出';
                Object.assign(underlay.style, { position: 'fixed', left: (rect.left + 8) + 'px', top: (rect.top + 48) + 'px', width: (rect.width - 16) + 'px', height: '42px', color: 'rgb(255,0,255)', font: '700 22px sans-serif', whiteSpace: 'nowrap', zIndex: '0', pointerEvents: 'none' });
                document.body.prepend(underlay);
                const style = document.createElement('style');
                style.id = 'wbo-exclusion-underlay-mask';
                style.textContent = '.wbo-qhub-popover.is-exclusion-view > * { visibility: hidden !important; }';
                document.head.append(style);
                return { left: rect.left + 8, top: rect.top + 48, right: rect.right - 8, bottom: rect.top + 90 };
            });
            const withUnderlay = await cdp.send('Page.captureScreenshot', { format: 'png' });
            await cdp.evalFn(() => { document.getElementById('wbo-exclusion-underlay-probe').style.visibility = 'hidden'; });
            const withoutUnderlay = await cdp.send('Page.captureScreenshot', { format: 'png' });
            const exposedPixels = await cdp.evalFn(async (visible, hidden, rect) => {
                const read = async (data) => { const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode(); const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height; const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0); return { data: ctx.getImageData(0, 0, img.width, img.height).data, width: img.width }; };
                const [a, b] = await Promise.all([read(visible), read(hidden)]); const scale = a.width / innerWidth; let changed = 0;
                for (let y = Math.ceil(rect.top * scale); y < rect.bottom * scale; y++) for (let x = Math.ceil(rect.left * scale); x < rect.right * scale; x++) { const i = (y * a.width + x) * 4; if ([0,1,2].some((c) => Math.abs(a.data[i+c] - b.data[i+c]) > 8)) changed++; }
                return changed;
            }, withUnderlay.data, withoutUnderlay.data, probeRect);
            await cdp.evalFn(() => { document.getElementById('wbo-exclusion-underlay-mask')?.remove(); document.getElementById('wbo-exclusion-underlay-probe')?.remove(); });
            assert.equal(exposedPixels, 0, 'underlying high-contrast text contributes no pixels through the exclusion shell');
            assert.equal(before.actionWrap, 'nowrap');
            assert.ok(before.actionOverflow <= 1, 'single-line actions overflow by ' + before.actionOverflow + 'px at ' + before.width + 'px');
            await cdp.clickSelector('[data-qe-follow-switch]');
            let after = await state();
            assert.equal(after.follow, 'true');
            assert.equal(after.independentHidden, true);
            assert.match(after.status, /当前跟随全局设置/);
            assert.deepEqual(after.editorSnapshot, ['g-b'], 'enabling follow keeps the old editor snapshot');
            await cdp.clickSelector(globalTab);
            await cdp.clickSelector('[data-qe-target="globalHiddenGroupIds"][data-qe-gid="g-b"]');
            await cdp.clickSelector(editorTab);
            after = await state();
            assert.deepEqual(after.globalHidden.sort(), ['g-a', 'g-b']);
            assert.deepEqual(after.editorSnapshot, ['g-b']);
            assert.equal(after.editorChipA, 'false');
            assert.equal(after.editorChipB, 'false');
            assert.equal(after.visiblePanes, 1, 'only the selected exclusion scope is visible after switching back from global');
            await cdp.clickSelector('.wbo-qe-close');
            const liveRows = await readEditorOrder(cdp, viewport.mobile);
            assert.ok(!liveRows.all.includes('甲组书一') && !liveRows.all.includes('乙组书一'), 'live editor picker hides groups excluded by the followed global list: ' + JSON.stringify(liveRows));
            assert.ok(liveRows.all.includes('丙组书一') && liveRows.all.includes('丁组书一'), 'independent groups remain selectable: ' + JSON.stringify(liveRows));
            if (!viewport.mobile) {
                await cdp.evalFn(() => window.jQuery('#world_editor_select').select2('open'));
                await waitForCondition(cdp, () => document.querySelector('.select2-container--open .select2-results__option'));
                const desktopRows = await cdp.evalFn(() => [...document.querySelectorAll('.select2-container--open .select2-results__option')].map((row) => row.textContent.trim()));
                assert.ok(!desktopRows.some((name) => ['甲组书一', '乙组书一'].includes(name)), 'actual desktop Select2 excludes followed groups: ' + JSON.stringify(desktopRows));
                await cdp.evalFn(() => window.jQuery('#world_editor_select').select2('close'));
            }
            const thirdPartyRows = await cdp.evalFn(async (modulePrefix) => {
                const select = document.getElementById('world_editor_select');
                const root = document.createElement('div'); root.id = 'gr-global-dropdown-container'; root.className = 'gr-container-enhanced'; root.dataset.wboSourceRole = 'editor';
                root.innerHTML = '<div class="gr-options"><div class="gr-search-box"><input class="gr-search-input" type="search"></div><div class="gr-options-container"></div></div>';
                const host = root.querySelector('.gr-options-container');
                [...select.options].filter((option) => option.value !== '').forEach((option) => { const row = document.createElement('div'); row.className = 'gr-option'; row.dataset.value = option.value; row.textContent = option.textContent.trim(); host.append(row); });
                document.body.append(root);
                const native = await import(modulePrefix + 'src/native-filter.js'); native.enhanceCustomDropdownPopover(root);
                return [...root.querySelectorAll('.gr-option')].map((row) => row.textContent.trim());
            }, prefix);
            await waitForCondition(cdp, () => Boolean(document.querySelector('#gr-global-dropdown-container[data-wbo-popover-role="editor"] .wbo-pop-filter-bar')));
            assert.ok(!thirdPartyRows.some((name) => ['甲组书一', '乙组书一'].includes(name)), 'third-party editor source sees only the live selectable set: ' + JSON.stringify(thirdPartyRows));
            await cdp.send('Page.reload', { ignoreCache: true });
            await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-wi-merged-btn')));
            await cdp.clickSelector('#wbo-wi-merged-btn');
            await waitForCondition(cdp, () => Boolean(document.querySelector('[data-qe-scope-tab="editorHiddenGroupIds"]')));
            await cdp.clickSelector(editorTab);
            after = await state();
            assert.equal(after.follow, 'true', 'follow state survives reload');
            assert.deepEqual(after.editorSnapshot, ['g-b'], 'reload does not replace the saved editor snapshot');
            await cdp.clickSelector('[data-qe-follow-switch]');
            after = await state();
            assert.equal(after.follow, 'false');
            assert.deepEqual(after.editorSnapshot, ['g-b']);
            assert.equal(after.editorChipA, 'true', 'turning follow off restores the prior editor list');
            assert.equal(after.editorChipB, 'false');
        }, viewport.mobile ? 'mobile=1' : '');
    });
}

const equalFollowSeed = {
    characters: [{ avatar: 'fixture.png', name: '当前角色', data: { extensions: { world: '当前角色书' } } }],
    characterId: 0,
    selected_world_info: ['已激活隐组书'],
    worldbooks: Object.fromEntries(['未激活隐组书', '已激活隐组书', '当前编辑隐组书', '当前角色书', '正常组书'].map((name) => [name, { entries: {} }])),
    pluginSettings: {
        autoScanNewCharacters: false,
        showCharBooks: true,
        showNativeOptgroups: true,
        foreignDropdownBar: true,
        groups: [{ id: 'g-hidden', name: '隐藏普通组' }, { id: 'g-visible', name: '正常组' }],
        assignments: {
            '未激活隐组书': 'g-hidden',
            '已激活隐组书': 'g-hidden',
            '当前编辑隐组书': 'g-hidden',
            '正常组书': 'g-visible',
        },
        globalHiddenGroupIds: ['g-hidden'],
        editorHiddenGroupIds: ['g-hidden'],
        pinnedBooks: [],
    },
};

test('combo entry and Quick Hub preset page keep exclusion content separate', async () => {
    const splitSeed = {
        ...equalFollowSeed,
        pluginSettings: { ...equalFollowSeed.pluginSettings, nativeQuickActionsMode: 'split' },
    };
    await withHost(VIEWPORTS.desktop, splitSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-wi-combo-btn');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-qhub-popover')));
        const comboPage = await cdp.evalFn(() => {
            const pop = document.querySelector('.wbo-qhub-popover');
            return {
                title: pop.querySelector('.wbo-qhub-single-title')?.textContent.trim(),
                exclusionPane: Boolean(pop.querySelector('[data-qhub-pane="exclude"]')),
                exclusionEditor: Boolean(pop.querySelector('.wbo-qe-editor')),
                comboPaneVisible: !pop.querySelector('[data-qhub-pane="presets"]')?.hidden,
            };
        });
        assert.equal(comboPage.title, '全局组合');
        assert.equal(comboPage.exclusionPane, false, 'the standalone combo entry does not mount an exclusion pane');
        assert.equal(comboPage.exclusionEditor, false, 'the standalone combo entry does not mount the exclusion editor');
        assert.equal(comboPage.comboPaneVisible, true);
    });

    await withHost(VIEWPORTS.desktop, equalFollowSeed, async (cdp) => {
        await cdp.clickSelector('#wbo-wi-merged-btn');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-qhub-popover')));
        const presetPage = await cdp.evalFn(() => {
            const pop = document.querySelector('.wbo-qhub-popover');
            const pane = pop.querySelector('[data-qhub-pane="exclude"]');
            return {
                presetPaneHidden: pop.querySelector('[data-qhub-pane="presets"]')?.hidden,
                excludePaneHidden: pane?.hidden,
                excludeEditorVisible: Boolean(pane?.querySelector('.wbo-qe-editor')?.getClientRects().length),
            };
        });
        assert.equal(presetPage.presetPaneHidden, false);
        assert.equal(presetPage.excludePaneHidden, true, 'the global combo tab hides the exclusion pane');
        assert.equal(presetPage.excludeEditorVisible, false);

        await cdp.clickSelector('[data-qhub-tab="exclude"]');
        await waitForCondition(cdp, () => !document.querySelector('[data-qhub-pane="exclude"]')?.hidden);
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-qhub-pane="exclude"] .wbo-qe-editor')?.getClientRects().length)), true,
            'the explicit exclusion tab shows the exclusion editor');
        await cdp.clickSelector('[data-qhub-tab="presets"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-qhub-pane="exclude"]')?.hidden));
        assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-qhub-pane="exclude"] .wbo-qe-editor')?.getClientRects().length)), false,
            'returning to global combos hides exclusion content again');
    });
});

for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
    test(viewport.name + ': same-list follow toggles filter real selector rows and preserve priorities', async () => {
        await withHost(viewport, equalFollowSeed, async (cdp) => {
            await cdp.evalFn(() => window.__ST_TEST_HELPERS__.setActiveCharacter(0));
            await cdp.evalFn((modulePrefix) => import(modulePrefix + 'src/native-filter.js').then((native) => {
                native.setCurrentlyEditingWorld('当前编辑隐组书');
            }), prefix);
            await pause(180);

            const readOptions = () => cdp.evalFn(() => {
                const settings = SillyTavern.getContext().extensionSettings.worldbook_organizer;
                const names = (id) => [...document.getElementById(id).options]
                    .filter((option) => option.value !== '')
                    .map((option) => option.textContent.trim());
                return {
                    follow: Boolean(settings.editorHiddenGroupsFollowGlobal),
                    showCharBooks: Boolean(settings.showCharBooks),
                    globalHidden: [...settings.globalHiddenGroupIds],
                    editorSnapshot: [...settings.editorHiddenGroupIds],
                    global: names('world_info'),
                    editor: names('world_editor_select'),
                };
            });
            const before = await readOptions();
            assert.equal(before.showCharBooks, true);
            assert.deepEqual(before.globalHidden, ['g-hidden']);
            assert.deepEqual(before.editorSnapshot, ['g-hidden']);
            assert.ok(before.global.includes('未激活隐组书') && before.editor.includes('未激活隐组书'),
                'independent mode retains its legacy reveal-all behavior: ' + JSON.stringify(before));

            const openExclusionEditor = async () => {
                await cdp.clickSelector('#wbo-wi-merged-btn');
                await waitForCondition(cdp, () => Boolean(document.querySelector('[data-qhub-tab="exclude"]')));
                await cdp.clickSelector('[data-qhub-tab="exclude"]');
                await cdp.clickSelector('[data-qe-scope-tab="editorHiddenGroupIds"]');
                await waitForCondition(cdp, () => Boolean(document.querySelector('[data-qe-follow-switch]')));
            };
            await openExclusionEditor();
            if (!viewport.mobile) {
                await cdp.evalFn(() => {
                    const primary = document.getElementById('world_info');
                    const clone = primary.cloneNode(true);
                    clone.id = 'checkbox-second-global';
                    clone.removeAttribute('data-select2-id');
                    clone.removeAttribute('data-wbo-global-decorated');
                    clone.removeAttribute('data-wbo-dd-instance');
                    clone.removeAttribute('style');
                    clone.classList.remove('select2-hidden-accessible');
                    for (const option of clone.options) option.selected = false;
                    const host = document.createElement('div');
                    host.id = 'checkbox-second-global-host';
                    host.style.cssText = 'position:fixed;left:8px;top:8px;width:270px;z-index:999999';
                    host.append(clone);
                    document.body.append(host);
                    jQuery(clone).select2({ width: '100%', closeOnSelect: false });
                });
            }
            await cdp.clickSelector('[data-qe-follow-switch]');
            await waitForCondition(cdp, () => {
                const settings = SillyTavern.getContext().extensionSettings.worldbook_organizer;
                return settings.editorHiddenGroupsFollowGlobal === true
                    && ![...document.getElementById('world_info').options].some((option) => option.textContent.trim() === '未激活隐组书')
                    && ![...document.getElementById('world_editor_select').options].some((option) => option.textContent.trim() === '未激活隐组书');
            });
            const following = await readOptions();
            assert.equal(following.follow, true);
            assert.equal(following.showCharBooks, true, 'role-book visibility remains enabled');
            assert.deepEqual(following.globalHidden, ['g-hidden']);
            assert.deepEqual(following.editorSnapshot, ['g-hidden']);
            assert.ok(!following.global.includes('未激活隐组书') && !following.editor.includes('未激活隐组书'),
                'both actual native selects hide the same excluded ordinary group: ' + JSON.stringify(following));
            assert.ok(following.global.includes('当前角色书') && following.editor.includes('当前角色书'),
                'role books remain visible when only an ordinary group is excluded: ' + JSON.stringify(following));
            assert.ok(following.global.includes('已激活隐组书') && following.editor.includes('已激活隐组书'),
                'active global rows keep their priority exemption: ' + JSON.stringify(following));
            assert.ok(following.editor.includes('当前编辑隐组书'),
                'the currently edited row keeps its priority exemption: ' + JSON.stringify(following));

            await cdp.clickSelector('.wbo-qe-close');
            await pause(120);
            const thirdParty = await cdp.evalFn(async (modulePrefix) => {
                const root = document.createElement('div');
                root.className = 'probe-wi-global-selector-dropdown';
                root.style.cssText = 'position:fixed;left:18px;top:110px;width:340px;height:300px;overflow:hidden;display:flex;flex-direction:column;z-index:9001;background:#fff';
                root.innerHTML = '<div class="probe-wi-global-selector-options" style="height:100%;overflow:auto"></div>';
                const list = root.firstElementChild;
                const names = ['未激活隐组书', '已激活隐组书', '当前编辑隐组书', '当前角色书', '正常组书'];
                for (const name of names) {
                    const row = document.createElement('div');
                    row.className = 'probe-wi-global-selector-option';
                    row.setAttribute('role', 'option');
                    row.dataset.value = name;
                    row.style.height = '38px';
                    row.textContent = name;
                    list.append(row);
                }
                document.body.append(root);
                const foreign = await import(modulePrefix + 'src/native-filter/foreign-grouper.js');
                foreign.refreshForeignGrouping();
                list.querySelector('[data-wbo-dd-group="__active_globals__"]')?.click();
                const row = (name) => [...list.querySelectorAll('[role="option"]')].find((item) => item.dataset.value === name);
                const result = {
                    hidden: row('未激活隐组书').getClientRects().length,
                    active: row('已激活隐组书').getClientRects().length,
                    role: row('当前角色书').getClientRects().length,
                    pills: [...root.querySelectorAll('.wbo-foreign-dd-bar [data-wbo-pill]')].map((item) => item.getAttribute('data-wbo-pill')),
                };
                root.remove();
                foreign.teardownForeignGrouping();
                return result;
            }, prefix);
            assert.equal(thirdParty.hidden, 0, 'third-party global rows obey the followed list');
            assert.ok(thirdParty.active > 0 && thirdParty.role > 0, 'third-party active and role rows remain visible: ' + JSON.stringify(thirdParty));
            assert.ok(!thirdParty.pills.includes('g-hidden'), 'third-party pills omit excluded groups');

            if (viewport.mobile) {
                await cdp.clickSelector('#wbo-mobile-editor-trigger');
                await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-mp-list')));
                const rows = await cdp.evalFn(() => [...document.querySelectorAll('#wbo-mp-list [data-mp-world]')]
                    .map((row) => row.getAttribute('data-mp-world')));
                assert.ok(!rows.includes('未激活隐组书'), 'mobile picker hides the excluded row: ' + JSON.stringify(rows));
                assert.ok(rows.includes('当前角色书') && rows.includes('已激活隐组书') && rows.includes('当前编辑隐组书'),
                    'mobile picker preserves role, active, and current-edit priorities: ' + JSON.stringify(rows));
                await cdp.evalFn(() => document.querySelector('.wbo-mp-backdrop')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
            } else {
                await cdp.evalFn(() => window.jQuery('#world_info').select2('open'));
                await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-container--open .wbo-global-dd-bar')));
                const globalRows = await cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-s2-item[data-wbo-world]')]
                    .map((row) => row.getAttribute('data-wbo-world')));
                assert.ok(!globalRows.includes('未激活隐组书'), 'desktop global Select2 has no excluded row: ' + JSON.stringify(globalRows));
                assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.wbo-global-dd-bar [data-wbo-pill="g-hidden"]'))), false,
                    'desktop global pills omit the excluded group');
                await cdp.evalFn(() => window.jQuery('#world_info').select2('close'));
                await cdp.evalFn(() => window.jQuery('#checkbox-second-global').select2('open'));
                await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="select2Clone"] .wbo-global-dd-bar')));
                const sharedRows = await cdp.evalFn(() => [...document.querySelectorAll('.select2-dropdown[data-wbo-instance-role="select2Clone"] .wbo-s2-item[data-wbo-world]')]
                    .map((row) => row.getAttribute('data-wbo-world')));
                assert.ok(!sharedRows.includes('未激活隐组书'), 'the shared global clone hides the excluded row: ' + JSON.stringify(sharedRows));
                assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="select2Clone"] .wbo-global-dd-bar [data-wbo-pill="g-hidden"]'))), false,
                    'the shared global clone omits the excluded group pill');
                await cdp.evalFn(() => window.jQuery('#checkbox-second-global').select2('close'));
            }

            await openExclusionEditor();
            await cdp.clickSelector('[data-qe-follow-switch]');
            await waitForCondition(cdp, () => {
                const settings = SillyTavern.getContext().extensionSettings.worldbook_organizer;
                return settings.editorHiddenGroupsFollowGlobal === false
                    && [...document.getElementById('world_info').options].some((option) => option.textContent.trim() === '未激活隐组书')
                    && [...document.getElementById('world_editor_select').options].some((option) => option.textContent.trim() === '未激活隐组书');
            });
            const restored = await readOptions();
            assert.equal(restored.showCharBooks, true);
            assert.deepEqual(restored.globalHidden, ['g-hidden']);
            assert.deepEqual(restored.editorSnapshot, ['g-hidden']);
            assert.ok(restored.global.includes('未激活隐组书') && restored.editor.includes('未激活隐组书'),
                'turning follow off restores the pre-follow visibility immediately: ' + JSON.stringify(restored));
            assert.ok(restored.global.includes('当前角色书') && restored.editor.includes('当前角色书'),
                'role books remain visible after leaving follow mode');
        }, viewport.mobile ? 'mobile=1' : '');
    });
}

test('desktop exclusion chips retain keyboard focus and accept repeated toggles', async () => {
    await withHost(VIEWPORTS.desktop, equalFollowSeed, async (cdp) => {
        const chipSelector = '.wbo-qe-chip[data-qe-target="globalHiddenGroupIds"][data-qe-gid="g-hidden"]';
        await cdp.clickSelector('#wbo-wi-merged-btn');
        await waitForCondition(cdp, () => Boolean(document.querySelector('[data-qhub-tab="exclude"]')));
        await cdp.clickSelector('[data-qhub-tab="exclude"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-qe-chip[data-qe-target="globalHiddenGroupIds"][data-qe-gid="g-hidden"]')));
        await cdp.evalFn((selector) => {
            const chip = document.querySelector(selector);
            chip.focus();
            window.__qeFocusedChip = chip;
        }, chipSelector);

        await cdp.pressKey('Enter', 'Enter', 13);
        await waitForCondition(cdp, () => document.querySelector('.wbo-qe-chip[data-qe-target="globalHiddenGroupIds"][data-qe-gid="g-hidden"]')?.getAttribute('aria-pressed') === 'true');
        const afterEnter = await cdp.evalFn((selector) => ({
            pressed: document.querySelector(selector)?.getAttribute('aria-pressed'),
            sameFocusedControl: document.activeElement === window.__qeFocusedChip,
            focusedGroup: document.activeElement?.getAttribute('data-qe-gid') || null,
        }), chipSelector);
        assert.equal(afterEnter.pressed, 'true', 'Enter changes the group state');
        assert.equal(afterEnter.sameFocusedControl, true, 'Enter keeps focus on the same group button: ' + JSON.stringify(afterEnter));
        assert.equal(afterEnter.focusedGroup, 'g-hidden');

        await cdp.pressKey(' ', 'Space', 32);
        await waitForCondition(cdp, () => document.querySelector('.wbo-qe-chip[data-qe-target="globalHiddenGroupIds"][data-qe-gid="g-hidden"]')?.getAttribute('aria-pressed') === 'false');
        const afterSpace = await cdp.evalFn((selector) => ({
            pressed: document.querySelector(selector)?.getAttribute('aria-pressed'),
            sameFocusedControl: document.activeElement === window.__qeFocusedChip,
            focusedGroup: document.activeElement?.getAttribute('data-qe-gid') || null,
        }), chipSelector);
        assert.equal(afterSpace.pressed, 'false', 'Space remains usable after the first keyboard toggle');
        assert.equal(afterSpace.sameFocusedControl, true, 'Space keeps focus on the same group button: ' + JSON.stringify(afterSpace));
        assert.equal(afterSpace.focusedGroup, 'g-hidden');
    });
});

test('exclusion surface: opaque and paper host palettes stay opaque across light and dark variants', async (t) => {
    const palettes = [
        { name: 'classic', light: ['rgb(246,246,246)', 'rgb(35,39,44)'], dark: ['rgb(31,34,41)', 'rgb(238,238,238)'] },
        { name: 'paper', light: ['rgb(239,225,198)', 'rgb(62,49,31)', paperThemeImage], dark: ['rgb(53,45,36)', 'rgb(237,224,202)'] },
        { name: 'slate', light: ['rgb(229,235,241)', 'rgb(36,49,61)'], dark: ['rgb(38,49,61)', 'rgb(230,236,242)'] },
        { name: 'sea', light: ['rgb(222,239,235)', 'rgb(28,53,49)'], dark: ['rgb(28,48,52)', 'rgb(222,240,235)'] },
        { name: 'rose', light: ['rgb(249,232,239)', 'rgb(60,39,49)'], dark: ['rgb(50,36,45)', 'rgb(248,230,238)'] },
    ];
    const fixtures = palettes.flatMap((palette) => ['light', 'dark'].map((mode) => {
        const [panel, ink, image = 'none'] = palette[mode];
        return { id: palette.name + '-' + mode, panel, ink, image };
    }));
    const themeCss = ':root { --wbo-exclusion-host-panel:rgb(246,246,246); --wbo-exclusion-host-ink:rgb(35,39,44); --wbo-exclusion-host-image:none; }'
        + 'body { color:var(--wbo-exclusion-host-ink)!important; background:var(--wbo-exclusion-host-panel)!important; }'
        + '#WorldInfo { color:var(--wbo-exclusion-host-ink)!important; background-color:var(--wbo-exclusion-host-panel)!important; }'
        + 'body .select2-dropdown, body .select2-container--open .select2-dropdown { color:var(--wbo-exclusion-host-ink)!important; background-color:var(--wbo-exclusion-host-panel)!important; background-image:var(--wbo-exclusion-host-image)!important; background-size:16px 16px!important; background-repeat:repeat!important; backdrop-filter:none!important; -webkit-backdrop-filter:none!important; }'
        + 'body .select2-results__options, body .select2-results__option:not(.select2-results__option--group) { color:var(--wbo-exclusion-host-ink)!important; background-color:transparent!important; }';
    const channels = (value) => (String(value).match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    const sameRgb = (a, b) => {
        const x = channels(a), y = channels(b);
        return x.length === 3 && y.length === 3 && x.every((value, index) => Math.abs(value - y[index]) <= 1);
    };
    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        await withHost(viewport, excludeSeed, async (cdp) => {
            await cdp.evalFn((css, theme) => {
                const style = document.createElement('style');
                style.id = 'wbo-exclusion-theme-matrix';
                style.textContent = css;
                document.head.append(style);
                document.documentElement.dataset.wboExclusionTheme = theme.id;
                document.documentElement.style.setProperty('--wbo-exclusion-host-panel', theme.panel);
                document.documentElement.style.setProperty('--wbo-exclusion-host-ink', theme.ink);
                document.documentElement.style.setProperty('--wbo-exclusion-host-image', theme.image);
            }, themeCss, fixtures[0]);
            for (const theme of fixtures) {
                await cdp.evalFn((value) => {
                    document.documentElement.dataset.wboExclusionTheme = value.id;
                    document.documentElement.style.setProperty('--wbo-exclusion-host-panel', value.panel);
                    document.documentElement.style.setProperty('--wbo-exclusion-host-ink', value.ink);
                    document.documentElement.style.setProperty('--wbo-exclusion-host-image', value.image);
                }, theme);
                await cdp.clickSelector('#wbo-wi-merged-btn');
                await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-qhub-popover')));
                await cdp.evalFn(() => {
                    const pop = document.querySelector('.wbo-qhub-popover');
                    if (pop && !pop.classList.contains('is-exclusion-view')) pop.querySelector('[data-qhub-tab="exclude"]')?.click();
                });
                await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-qhub-popover.is-exclusion-view .wbo-qe-editor')));
                await pause(160);
                const surface = await cdp.evalFn(() => {
                    const pop = document.querySelector('.wbo-qhub-popover.is-exclusion-view');
                    const style = getComputedStyle(pop);
                    const shell = style.backgroundColor;
                    const parts = shell.match(/^rgba?\((.*)\)$/)?.[1] || '';
                    const alpha = parts.includes('/') ? Number(parts.split('/')[1].trim()) : Number(parts.split(',')[3] ?? 1);
                    return {
                        shell,
                        shellBase: style.getPropertyValue('--wbo-dropdown-shell-opaque-base').trim(),
                        sampledBase: style.getPropertyValue('--wbo-dropdown-shell-base').trim(),
                        image: style.backgroundImage,
                        alpha,
                        hostPanel: getComputedStyle(document.getElementById('WorldInfo')).backgroundColor,
                        referenceKind: pop?._wboDropdownMaterialReference?.kind,
                    };
                });
                assert.equal(surface.alpha, 1, theme.id + ': exclusion shell is not opaque ' + JSON.stringify(surface));
                assert.equal(surface.image, 'none', theme.id + ': host texture must not show through exclusion controls ' + JSON.stringify(surface));
                assert.ok(sameRgb(surface.shell, theme.panel), theme.id + ': shell did not use sampled host surface ' + JSON.stringify(surface));
                assert.ok(sameRgb(surface.shellBase, theme.panel), theme.id + ': opaque sample is stale ' + JSON.stringify(surface));
                assert.ok(sameRgb(surface.sampledBase, theme.panel), theme.id + ': sampled host base is stale ' + JSON.stringify(surface));
                assert.ok(sameRgb(surface.hostPanel, theme.panel), theme.id + ': theme fixture did not reach the host panel ' + JSON.stringify(surface));
                t.diagnostic(JSON.stringify({ viewport: viewport.name, theme: theme.id, surface }));
                await cdp.clickSelector('.wbo-qe-close');
                await waitForCondition(cdp, () => !document.querySelector('.wbo-qhub-popover'));
            }
            const paper = fixtures.find((theme) => theme.id === 'paper-light');
            await cdp.evalFn((value) => {
                document.documentElement.dataset.wboExclusionTheme = value.id;
                document.documentElement.style.setProperty('--wbo-exclusion-host-panel', value.panel);
                document.documentElement.style.setProperty('--wbo-exclusion-host-ink', value.ink);
                document.documentElement.style.setProperty('--wbo-exclusion-host-image', value.image);
            }, paper);
            await cdp.clickSelector('#wbo-wi-merged-btn');
            await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-qhub-popover')));
            await cdp.evalFn(() => {
                const pop = document.querySelector('.wbo-qhub-popover');
                if (pop?.classList.contains('is-exclusion-view')) pop.querySelector('[data-qhub-tab="presets"]')?.click();
            });
            await waitForCondition(cdp, () => {
                const pop = document.querySelector('.wbo-qhub-popover');
                return Boolean(pop && !pop.classList.contains('is-exclusion-view'));
            });
            await pause(160);
            const comboSurface = await cdp.evalFn(() => {
                const pop = document.querySelector('.wbo-qhub-popover');
                const style = getComputedStyle(pop);
                return { exclusionScope: pop.classList.contains('is-exclusion-view'), image: style.backgroundImage,
                    shellBase: style.getPropertyValue('--wbo-dropdown-shell-base').trim() };
            });
            assert.equal(comboSurface.exclusionScope, false, 'Quick Hub combination page must leave the exclusion-only surface scope');
            assert.match(comboSurface.image, /data:image\/svg\+xml/i, 'Quick Hub combination page retains the host paper texture');
            await cdp.clickSelector('.wbo-qe-close');
        }, viewport.mobile ? 'mobile=1' : '');
    }
});

test('glass exclusion surface matches the combination page material and keeps action links transparent', async (t) => {
    const glassFixtures = [
        { id: 'glass-dark', panel: 'rgba(24,34,48,0.42)', ink: 'rgb(240,245,250)', backdrop: 'blur(20px)', alpha: 0.42 },
        { id: 'glass-light', panel: 'rgba(255,255,255,0.36)', ink: 'rgb(30,40,50)', backdrop: 'blur(18px)', alpha: 0.36 },
    ];
    const glassCss = ':root { --wbo-exclusion-host-panel:rgba(24,34,48,0.42); --wbo-exclusion-host-ink:rgb(240,245,250); --wbo-exclusion-host-backdrop:blur(20px); }'
        + 'body { color:var(--wbo-exclusion-host-ink)!important; background:rgb(12,20,32)!important; }'
        + '#WorldInfo { color:var(--wbo-exclusion-host-ink)!important; background-color:var(--wbo-exclusion-host-panel)!important; '
        + 'backdrop-filter:var(--wbo-exclusion-host-backdrop)!important; -webkit-backdrop-filter:var(--wbo-exclusion-host-backdrop)!important; }'
        + 'body .select2-dropdown, body .select2-container--open .select2-dropdown { color:var(--wbo-exclusion-host-ink)!important; '
        + 'background-color:var(--wbo-exclusion-host-panel)!important; background-image:none!important; '
        + 'backdrop-filter:var(--wbo-exclusion-host-backdrop)!important; -webkit-backdrop-filter:var(--wbo-exclusion-host-backdrop)!important; }'
        + 'body .select2-results__options, body .select2-results__option:not(.select2-results__option--group) { '
        + 'color:var(--wbo-exclusion-host-ink)!important; background-color:transparent!important; }';
    const alphaOf = (value) => {
        const raw = String(value || '');
        const srgb = raw.match(/color\(srgb\s+[\d.]+\s+[\d.]+\s+[\d.]+\s*\/\s*([\d.]+)\)/i);
        if (srgb) return Number(srgb[1]);
        const channels = raw.match(/[\d.]+/g)?.map(Number) || [];
        return channels.length >= 4 ? channels[3] : channels.length >= 3 ? 1 : 0;
    };
    for (const theme of glassFixtures) {
        await withHost(VIEWPORTS.desktop, excludeSeed, async (cdp) => {
            await cdp.evalFn((css, value) => {
                const style = document.createElement('style');
                style.id = 'wbo-exclusion-glass-matrix';
                style.textContent = css;
                document.head.append(style);
                document.documentElement.style.setProperty('--wbo-exclusion-host-panel', value.panel);
                document.documentElement.style.setProperty('--wbo-exclusion-host-ink', value.ink);
                document.documentElement.style.setProperty('--wbo-exclusion-host-backdrop', value.backdrop);
            }, glassCss, theme);
            await cdp.clickSelector('#wbo-wi-merged-btn');
            await cdp.clickSelector('[data-qhub-tab="exclude"]');
            await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-qhub-popover.is-exclusion-view .wbo-qe-editor')));
            await pause(160);
            const readSurface = () => cdp.evalFn(() => {
                const pop = document.querySelector('.wbo-qhub-popover');
                const style = getComputedStyle(pop);
                const links = [...pop.querySelectorAll('.wbo-qe-actions .wbo-qe-action-btn')].map((button) => {
                    const buttonStyle = getComputedStyle(button);
                    return { background: buttonStyle.backgroundColor, shadow: buttonStyle.boxShadow };
                });
                return {
                    exclusion: pop.classList.contains('is-exclusion-view'),
                    background: style.backgroundColor,
                    backdrop: style.backdropFilter,
                    image: style.backgroundImage,
                    radius: style.borderRadius,
                    shadow: style.boxShadow,
                    sampledBase: style.getPropertyValue('--wbo-dropdown-shell-base').trim(),
                    opaqueBase: style.getPropertyValue('--wbo-dropdown-shell-opaque-base').trim(),
                    wboBg: style.getPropertyValue('--wbo-bg').trim(),
                    links,
                };
            });
            const exclusion = await readSurface();
            assert.equal(exclusion.exclusion, true);
            assert.ok(Math.abs(alphaOf(exclusion.background) - theme.alpha) <= 0.03,
                theme.id + ': desktop exclusion must keep the sampled frosted alpha ' + JSON.stringify(exclusion));
            assert.ok(alphaOf(exclusion.background) < 0.95, theme.id + ': exclusion must not be flattened to an opaque shell ' + JSON.stringify(exclusion));
            assert.match(exclusion.backdrop, /blur\((20|18)px\)/);
            assert.equal(exclusion.image, 'none', 'glass exclusion keeps the host texture suppressed for readable controls');
            assert.equal(exclusion.wboBg, exclusion.sampledBase, 'exclusion background token follows the sampled glass base');
            assert.ok(exclusion.links.length >= 1);
            for (const link of exclusion.links) {
                assert.equal(alphaOf(link.background), 0, 'action link has no persistent gray fill: ' + JSON.stringify(link));
                assert.equal(link.shadow, 'none', 'action link has no persistent gray shadow: ' + JSON.stringify(link));
            }
            const linkPoint = await cdp.evalFn(() => {
                const rect = document.querySelector('.wbo-qe-actions .wbo-qe-action-btn').getBoundingClientRect();
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            });
            await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: linkPoint.x, y: linkPoint.y });
            await pause(120);
            const hovered = await cdp.evalFn(() => {
                const button = document.querySelector('.wbo-qe-actions .wbo-qe-action-btn');
                return { active: button.matches(':hover'), background: getComputedStyle(button).backgroundColor };
            });
            assert.equal(hovered.active, true, 'action link hover is reachable');
            assert.ok(alphaOf(hovered.background) > 0, 'hover reveals a light link background');
            await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
            await pause(60);
            await cdp.evalFn(() => document.querySelector('[data-qhub-tab="presets"]').click());
            await waitForCondition(cdp, () => {
                const pop = document.querySelector('.wbo-qhub-popover');
                return pop && !pop.classList.contains('is-exclusion-view');
            });
            await pause(120);
            const combination = await readSurface();
            assert.equal(combination.exclusion, false);
            assert.ok(Math.abs(alphaOf(combination.background) - alphaOf(exclusion.background)) <= 0.03,
                'combination and exclusion pages share the same frosted host material: ' + JSON.stringify({ exclusion, combination }));
            assert.equal(combination.backdrop, exclusion.backdrop);
            assert.equal(combination.background, exclusion.background);
            assert.equal(combination.radius, exclusion.radius, 'tab switch no longer jumps in corner radius');
            assert.equal(combination.shadow, exclusion.shadow, 'tab switch no longer jumps in shadow');
            assert.equal(combination.sampledBase, exclusion.sampledBase);
            t.diagnostic(JSON.stringify({ theme: theme.id, exclusion, combination, hovered }));
            await cdp.clickSelector('.wbo-qe-close');
        });
    }
});

for (const viewport of [
    { name: '360x800', width: 360, height: 800, deviceScaleFactor: 2, mobile: true },
    VIEWPORTS.desktop,
]) {
    test(viewport.name + ': standalone exclusion action mounts the shared editor', async () => {
        const seed = { ...excludeSeed, pluginSettings: { ...excludeSeed.pluginSettings, nativeQuickActionsMode: 'split' } };
        await withHost(viewport, seed, async (cdp) => {
            await cdp.clickSelector('#wbo-wi-exclude-btn');
            await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-qhub-popover.is-exclusion-view .wbo-qe-editor')));
            const state = await cdp.evalFn(() => {
                const pop = document.querySelector('.wbo-qhub-popover');
                return {
                    title: pop.querySelector('.wbo-qhub-single-title')?.textContent.trim(),
                    classScoped: pop.classList.contains('is-exclusion-view'),
                    hasSharedTabs: pop.querySelectorAll('[data-qe-scope-tab]').length === 2,
                    hasSwitch: Boolean(pop.querySelector('[data-qe-follow-switch]')),
                    footerCount: pop.querySelectorAll('.wbo-qe-foot-btn').length,
                    hasGlobalChip: Boolean(pop.querySelector('[data-qe-target="globalHiddenGroupIds"][data-qe-gid="g-a"]')),
                };
            });
            assert.deepEqual(state, { title: '排除分组', classScoped: true, hasSharedTabs: true, hasSwitch: true, footerCount: 0, hasGlobalChip: true });
            await cdp.clickSelector('[data-qe-scope-tab="editorHiddenGroupIds"]');
            await cdp.clickSelector('[data-qe-follow-switch]');
            assert.equal(await cdp.evalFn(() => document.querySelector('[data-qe-follow-switch]').getAttribute('aria-checked')), 'true');
            await cdp.clickSelector('.wbo-qe-close');
        }, viewport.mobile ? 'mobile=1' : '');
    });
}

test('follow mode disables independent settings and group-eye writes', async () => {
    const seed = { ...followExcludeSeed, pluginSettings: { ...followExcludeSeed.pluginSettings, editorHiddenGroupsFollowGlobal: true } };
    await withHost(VIEWPORTS.desktop, seed, async (cdp) => {
        await openManager(cdp);
        await cdp.clickSelector('#wbo-manager-overlay [data-action="open-settings-modal"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-settings-font-surface [data-settings-tab="worldbook"]')));
        await cdp.clickSelector('.wbo-settings-font-surface [data-settings-tab="worldbook"]');
        const mainSettings = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-settings-font-surface');
            const editor = modal.querySelector('[data-exclude-area="editor"]');
            const controls = [...editor.querySelectorAll('[data-exclude-target], [data-exclude-preset]')];
            return {
                follow: modal.querySelector('input[data-setting="editorHiddenGroupsFollowGlobal"]')?.checked,
                status: modal.querySelector('[data-exclude-follow-status]')?.textContent.trim(),
                statusVisible: !modal.querySelector('[data-exclude-follow-status]')?.hidden,
                controlsDisabled: controls.length > 0 && controls.every((control) => control.disabled),
                chipA: editor.querySelector('[data-exclude-gid="g-a"]')?.getAttribute('aria-pressed'),
                chipB: editor.querySelector('[data-exclude-gid="g-b"]')?.getAttribute('aria-pressed'),
            };
        });
        assert.deepEqual(mainSettings, { follow: true, status: '当前跟随全局设置；编辑下拉框使用全局排除名单。', statusVisible: true, controlsDisabled: true, chipA: 'false', chipB: 'true' });
        await cdp.evalFn(() => document.querySelector('.wbo-settings-font-surface [data-exclude-target="editorHiddenGroupIds"][data-exclude-gid="g-b"]')?.click());
        await cdp.evalFn(() => document.querySelector('.wbo-settings-font-surface [data-exclude-preset="clear"][data-exclude-scope="editorHiddenGroupIds"]')?.click());
        let persisted = await cdp.evalFn(() => {
            const settings = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            return { global: [...settings.globalHiddenGroupIds], snapshot: [...settings.editorHiddenGroupIds] };
        });
        assert.deepEqual(persisted, { global: ['g-a'], snapshot: ['g-b'] }, 'disabled settings controls do not mutate the hidden editor snapshot');
        await cdp.clickSelector('.wbo-settings-font-surface .wbo-modal-close');
        await cdp.clickSelector('#wbo-manager-overlay [data-action="open-group-visibility"][data-group-id="g-a"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('#wbo-vis-popover-backdrop')));
        const eyeState = await cdp.evalFn(() => {
            const pop = document.querySelector('#wbo-vis-popover-backdrop');
            const editor = pop.querySelector('input[data-vis-scope="editorHiddenGroupIds"]');
            return { disabled: editor.disabled, checked: editor.checked, label: editor.parentElement.textContent.trim() };
        });
        assert.deepEqual(eyeState, { disabled: true, checked: false, label: '编辑下拉框跟随全局设置' });
        await cdp.evalFn(() => document.querySelector('#wbo-vis-popover-backdrop input[data-vis-scope="editorHiddenGroupIds"]')?.click());
        persisted = await cdp.evalFn(() => {
            const settings = SillyTavern.getContext().extensionSettings.worldbook_organizer;
            return { global: [...settings.globalHiddenGroupIds], snapshot: [...settings.editorHiddenGroupIds] };
        });
        assert.deepEqual(persisted, { global: ['g-a'], snapshot: ['g-b'] }, 'group-eye editor control is disabled and cannot perform a hidden write');
        await cdp.clickSelector('#wbo-manager-overlay [data-action="open-group-visibility"][data-group-id="g-a"]');
        await cdp.clickSelector('#wbo-manager-overlay .wbo-modal-close');
    });
});

for (const focused of [false, true]) {
    test(`390x844: outside tap closes the book picker but keeps the unpinned drawer open (search ${focused ? 'focused' : 'idle'})`, async () => {
        await withHost(VIEWPORTS.mobile, foldSeed, async (cdp) => {
            const state = () => cdp.evalFn(() => ({
                picker: Boolean(document.getElementById('wbo-mobile-picker-overlay')),
                drawerOpen: document.getElementById('WorldInfo').classList.contains('openDrawer'),
                pinned: Boolean(document.getElementById('WI_panel_pin')?.checked),
            }));
            const tap = async (x, y) => {
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                await pause(150);
            };
            for (let round = 0; round < 5; round += 1) {
                await cdp.clickSelector('#wbo-mobile-editor-trigger');
                if (focused) await cdp.evalFn(() => document.getElementById('wbo-mp-search').focus());
                assert.deepEqual(await state(), { picker: true, drawerOpen: true, pinned: false });
                await tap(195, 830);
                assert.deepEqual(await state(), { picker: false, drawerOpen: true, pinned: false }, `round ${round + 1}`);
                await pause(650);
            }
            await tap(195, 830);
            assert.equal((await state()).drawerOpen, false, 'a plain outside tap still closes the unpinned drawer');
        }, 'mobile=1');
    });
}

const IPAD_PORTRAIT = [
    { name: '768x1024', width: 768, height: 1024, deviceScaleFactor: 2, mobile: true },
    { name: '820x1180', width: 820, height: 1180, deviceScaleFactor: 2, mobile: true },
];

for (const viewport of IPAD_PORTRAIT) {
    test(`${viewport.name} iPad portrait: windows stay inside the screen and the picker keeps its list cap`, async () => {
        await withHost(viewport, tabletSeed, async (cdp) => {
            await cdp.clickSelector('#wbo-mobile-editor-trigger');
            const picker = await cdp.evalFn(() => {
                const pop = document.querySelector('.wbo-mp-popover');
                const list = document.getElementById('wbo-mp-list');
                const rowH = list?.querySelector('.wbo-mp-sec-head')?.getBoundingClientRect().height || 0;
                const r = pop.getBoundingClientRect();
                return {
                    height: r.height, left: r.left, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight,
                    listH: list?.clientHeight || 0, rowH,
                    capH: Math.min(innerHeight * 0.58, 480) + 2,
                };
            });
            assert.ok(picker.height > 220, `picker keeps a usable list height: ${JSON.stringify(picker)}`);
            // v2.35.230: 「全部」有展开组时按 barsAbove + 7 本书给高；无论如何不超过 CAP（58vh / 480）。
            assert.ok(picker.listH <= picker.capH, `list stays under CAP: ${JSON.stringify(picker)}`);
            assert.ok(picker.left >= 0 && picker.right <= picker.vw && picker.bottom <= picker.vh, JSON.stringify(picker));
            await cdp.evalFn(() => document.querySelector('.wbo-mp-backdrop')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
            await pause(100);
            await openManager(cdp);
            const mgr = await cdp.evalFn(() => {
                const r = document.querySelector('.wbo-manager-modal').getBoundingClientRect();
                return { width: r.width, height: r.height, left: r.left, top: r.top, vw: innerWidth, vh: innerHeight };
            });
            // R40 treats these widths as desktop even when the device has a touch pointer.
            assert.equal(mgr.height, 680);
            assert.ok(mgr.width < mgr.vw && Math.abs(mgr.left * 2 + mgr.width - mgr.vw) <= 1, JSON.stringify(mgr));
            assert.ok(Math.abs(mgr.top * 2 + mgr.height - mgr.vh) <= 1, JSON.stringify(mgr));
            await cdp.clickSelector('[data-action="open-combos-modal"]');
            await cdp.clickSelector('#wbo-cmb-free-new-btn');
            const combo = await footerOrder(cdp, '#wbo-cmb-save-apply-btn', '#wbo-cmb-cancel-edit-btn');
            assert.deepEqual(combo, { confirmLeft: true, confirmHit: true, cancelHit: true, inView: true }, JSON.stringify(combo));
        }, 'mobile=1');
    });
}

test('1280x860 desktop: window heights keep their original caps', async () => {
    await withHost(VIEWPORTS.desktop, comboSeed, async (cdp) => {
        await openManager(cdp);
        const h = await cdp.evalFn(() => document.querySelector('.wbo-manager-modal').style.getPropertyValue('--wbo-stable-h'));
        assert.equal(h, `${Math.round(Math.min(860 * 0.84, 720))}px`);
    });
});

for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
    test(`${viewport.name}: combo book list fills the step and keeps status and footer reachable`, async () => {
        await withHost(viewport, comboSeed, async (cdp) => {
            await openManager(cdp);
            await cdp.clickSelector('[data-action="open-combos-modal"]');
            await cdp.clickSelector('#wbo-cmb-free-new-btn');
            const measure = () => cdp.evalFn(() => {
                const list = document.querySelector('#wbo-cmb-pick-list');
                const scroll = list.closest('.wbo-step-scroll');
                const footer = document.querySelector('#wbo-cmb-step-edit .wbo-modal-footer');
                const status = document.querySelector('#wbo-cmb-edit-status');
                const l = list.getBoundingClientRect();
                const s = scroll.getBoundingClientRect();
                const f = footer.getBoundingClientRect();
                return {
                    listScrolls: list.scrollHeight > list.clientHeight,
                    blankBelow: s.bottom - Math.max(l.bottom, status.getBoundingClientRect().bottom),
                    statusVisible: status.getBoundingClientRect().bottom <= f.top + 1,
                    footerInView: f.bottom <= innerHeight + 1,
                };
            });
            const long = await measure();
            assert.ok(long.listScrolls, 'long list scrolls inside itself');
            assert.ok(long.blankBelow < 40, `no large blank under the list: ${JSON.stringify(long)}`);
            assert.ok(long.statusVisible && long.footerInView, JSON.stringify(long));
            await cdp.evalFn(() => {
                const input = document.querySelector('#wbo-cmb-book-filter');
                input.value = '普通测试书1';
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await pause(250);
            const short = await measure();
            assert.ok(short.statusVisible && short.footerInView, JSON.stringify(short));
            await cdp.evalFn(() => { document.querySelector('#wbo-cmb-save-only-btn').click(); });
            await pause(150);
            const status = await cdp.evalFn(() => {
                const s = document.querySelector('#wbo-cmb-edit-status');
                const r = s.getBoundingClientRect();
                const f = document.querySelector('#wbo-cmb-step-edit .wbo-modal-footer').getBoundingClientRect();
                return { text: s.textContent.trim(), visible: r.height > 0 && r.bottom <= f.top + 1 };
            });
            assert.ok(status.text.length > 0 && status.visible, `validation message visible: ${JSON.stringify(status)}`);
        }, viewport.mobile ? 'mobile=1' : '');
    });
}

test('267 mobile ordinary picker keeps visible host-aware outlines and one divider per boundary', async (t) => {
    const books = [...Object.keys(ordinaryToolbarSeed.worldbooks), '角色书'];
    const seed = {
        ...ordinaryToolbarSeed,
        characters: [{ avatar: 'example.png', name: '测试角色', data: { extensions: { world: '角色书' } } }],
        worldbooks: { ...ordinaryToolbarSeed.worldbooks, '角色书': { entries: {} } },
        pluginSettings: { ...ordinaryToolbarSeed.pluginSettings, showCharBooks: true },
    };
    await withHost({ ...VIEWPORTS.mobile, width: 390, height: 844 }, seed, async (cdp) => {
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '267-faint-divider-theme';
            style.textContent = `
                :root { --SmartThemeBodyColor: rgb(55,45,32) !important; --SmartThemeBlurTintColor: rgba(250,248,244,.08) !important; --SmartThemeBorderColor: rgba(55,45,32,.01) !important; }
                body { color: rgb(55,45,32) !important; background: rgb(250,248,244) !important; }
                #WorldInfo { color: rgb(55,45,32) !important; background: rgba(250,248,244,.92) !important; backdrop-filter: blur(4px) !important; }
            `;
            document.head.append(style);
        });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));
        const runtime = await assertCurrentPaperSources(cdp);
        const loadedHash = runtime.files['styles/10-base-window.css'].hash;
        const sample = await cdp.evalFn(() => {
            const pop = document.querySelector('.wbo-mp-popover');
            const top = pop.querySelector('.wbo-mp-top');
            const pillsRow = pop.querySelector('.wbo-mp-pills-row');
            const list = pop.querySelector('#wbo-mp-list');
            const styleOf = (el) => getComputedStyle(el);
            const rect = (el) => { const r = el.getBoundingClientRect(); return { x:r.x, y:r.y, width:r.width, height:r.height }; };
            return {
                palette: pop.dataset.wboPalette,
                top: { border: styleOf(top).borderBottomWidth, color: styleOf(top).borderBottomColor, bg: styleOf(top).backgroundColor, rect: rect(top) },
                pillsRow: { border: styleOf(pillsRow).borderBottomWidth, shadow: styleOf(pillsRow).boxShadow, rect: rect(pillsRow) },
                pills: [...pop.querySelectorAll('#wbo-mp-pills .wbo-pill')].map((el) => ({
                    id: el.getAttribute('data-mp-pill'), text: el.textContent.trim(), active: el.classList.contains('is-active'),
                    countNodes: el.querySelectorAll('.wbo-pill-count').length,
                    width: styleOf(el).borderLeftWidth, color: styleOf(el).borderLeftColor, bg: styleOf(el).backgroundColor,
                })),
                groups: [...list.querySelectorAll('.wbo-mp-sec:not(.wbo-mp-bare-sec)')].map((el) => ({
                    border: styleOf(el).borderBottomWidth, color: styleOf(el).borderBottomColor,
                    bg: styleOf(el).backgroundColor, rect: rect(el),
                    head: el.querySelector('.wbo-mp-sec-head')?.textContent.trim(),
                    rows: el.querySelectorAll('.wbo-mp-row').length,
                })),
                bare: [...list.querySelectorAll('.wbo-mp-bare-sec')].map((el) => ({
                    top: styleOf(el).borderTopWidth, bottom: styleOf(el).borderBottomWidth, shadow: styleOf(el).boxShadow,
                })),
            };
        });
        t.diagnostic(JSON.stringify({ version: runtime.version, loadedHash, loadedHashes: Object.fromEntries(Object.entries(runtime.files).map(([file, item]) => [file, item.hash])), sample }));
        await cdp.screenshot('267-mobile-divider-light');
        assert.equal(sample.palette, 'host');
        assert.equal(sample.top.border, '1px');
        assert.notEqual(sample.top.color, 'rgba(55, 45, 32, 0.01)', 'search-to-pills divider remains nearly invisible');
        assert.equal(sample.pills.length, 17, 'all and sixteen ordinary groups remain represented');
        assert.ok(sample.pills.every((pill) => pill.width === '1px' && pill.color !== 'rgba(55, 45, 32, 0.01)'), 'all active and inactive pills need a visible 1px outline');
        assert.equal(sample.pills[0].id, '__all__');
        assert.equal(sample.pills[0].text, '全部', 'ordinary all pill shows its name only');
        assert.ok(sample.pills.every((pill) => pill.countNodes === 0), 'ordinary pills have no visible count elements');
        assert.notEqual(sample.pillsRow.shadow, 'none', 'the pills-to-results separator must not change row geometry');
        assert.ok(sample.groups.length >= 2 && sample.groups.slice(0, -1).every((group) => group.border === '1px' && group.color !== 'rgba(55, 45, 32, 0.01)'), 'adjacent groups need visible separators');
        assert.ok(sample.groups.every((group) => group.head.split(/\s+/).at(-1) === '1'), 'ordinary group headings retain their actual one-book counts');
        assert.ok(Math.abs(sample.top.rect.height - 43) <= 1 && Math.abs(sample.pillsRow.rect.height - 42) <= 1
            && Math.abs(sample.groups[0].rect.height - 68) <= 1, 'new separators must preserve the fixed fixture geometry');
        await cdp.clickSelector('#wbo-mp-pills [data-mp-pill="ordinary-0"]');
        await waitForCondition(cdp, () => [...document.querySelectorAll('#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle]')].some((head) => head.getClientRects().length));
        const selectedGroup = await cdp.evalFn(() => [...document.querySelectorAll('#wbo-mp-list .wbo-mp-sec-head[data-mp-toggle]')]
            .filter((head) => head.getClientRects().length).map((head) => head.textContent.trim()));
        assert.equal(selectedGroup.length, 1, 'entering a group pill must isolate its heading');
        assert.equal(selectedGroup[0].split(/\s+/).at(-1), '1', 'single-group heading keeps its book count');
        await cdp.clickSelector('#wbo-mp-pills [data-mp-pill="__all__"]');
        await cdp.screenshot('267-mobile-divider-group-count');

        assert.ok(sample.bare.every((section) => section.top === '0px' && section.bottom === '0px' && section.shadow === 'none'),
            'headless top blocks must stay unframed');
    });
});
test('268 glass host material keeps the mobile results layer transparent and follows the live backdrop', async (t) => {
    await withHost({ ...VIEWPORTS.mobile, width: 390, height: 844 }, paperThemeSeed, async (cdp) => {
        t.diagnostic(JSON.stringify({ runtime: await assertCurrentPaperSources(cdp) }));
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '268-glass-host-fixture';
            style.textContent = [
                ':root{--SmartThemeBodyColor:rgba(28,30,38,.9);--SmartThemeBlurTintColor:rgba(255,255,255,.44);--SmartThemeChatTintColor:transparent;--SmartThemeBorderColor:rgba(40,40,40,.16);--blur-md:blur(10px);--underlay-a:#343a47;--underlay-b:#e7edf4}',
                'html,body{background:transparent!important}',
                'body{position:relative!important;isolation:isolate!important;color:var(--SmartThemeBodyColor)!important}',
                'body::before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background-image:repeating-linear-gradient(90deg,var(--underlay-a) 0 2px,var(--underlay-b) 2px 4px);background-size:100% 100%}',
                '.drawer-content{color:var(--SmartThemeBodyColor)!important;background-color:var(--SmartThemeBlurTintColor)!important;backdrop-filter:var(--blur-md)!important;-webkit-backdrop-filter:var(--blur-md)!important}',
                '.select2-dropdown{color:var(--SmartThemeBodyColor)!important;background-color:var(--SmartThemeBlurTintColor)!important;background-image:none!important;backdrop-filter:blur(40px)!important;-webkit-backdrop-filter:blur(40px)!important}',
                '.select2-results__options{background-color:transparent!important;background-image:none!important}',
                '.select2-results__option{color:var(--SmartThemeBodyColor)!important;background-color:var(--SmartThemeBodyColor)!important}',
                '.select2-results .select2-results__option--selectable,.select2-results .select2-results__option[data-s2-val]{background-color:unset!important;color:var(--SmartThemeBodyColor)!important}'
            ].join('');
            const hostSheets = [...document.styleSheets];
            document.head.append(style);
            const panel = document.getElementById('WorldInfo');
            for (const sheet of hostSheets) {
                try {
                    for (const rule of sheet.cssRules) {
                        if (rule.selectorText === '#WorldInfo' || rule.selectorText === '.select2-dropdown') {
                            rule.style.removeProperty('background');
                            rule.style.removeProperty('background-color');
                            rule.style.removeProperty('color');
                        }
                    }
                } catch { /* cross-origin stylesheets are outside the fixture */ }
            }
            panel?.style.removeProperty('background');
            panel?.style.removeProperty('background-color');
            panel?.style.removeProperty('color');
        });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));
        await pause(140);
        const sample = () => cdp.evalFn(() => {
            const pop = document.querySelector('.wbo-mp-popover');
            const list = pop?.querySelector('#wbo-mp-list');
            const row = list?.querySelector('.wbo-mp-row:not(.is-selected)');
            const textPaint = (el) => {
                if (!el) return null;
                const cs = getComputedStyle(el);
                let opacity = 1;
                for (let node = el; node; node = node.parentElement) {
                    const nodeOpacity = Number(getComputedStyle(node).opacity);
                    opacity *= Number.isFinite(nodeOpacity) ? nodeOpacity : 1;
                    if (node === pop) break;
                }
                const rect = el.getBoundingClientRect();
                return { color: cs.color, textFillColor: cs.getPropertyValue('-webkit-text-fill-color'),
                    opacity, width: rect.width, height: rect.height, textShadow: cs.textShadow };
            };
            const style = (el) => {
                if (!el) return null;
                const cs = getComputedStyle(el);
                return { color: cs.color, background: cs.backgroundColor, image: cs.backgroundImage, backdrop: cs.backdropFilter,
                    inlineBackground: el.style.getPropertyValue('background-color'), inlinePriority: el.style.getPropertyPriority('background-color') };
            };
            return {
                hostContext: pop?._wboDropdownMaterialReference?.hostContext || null,
                material: pop?._wboDropdownMaterialReference || null,
                surfaceSource: pop?._wboDropdownSurfaceSource || null,
                base: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-base').trim(),
                listLayer: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-list-layer').trim(),
                ink: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-ink').trim(),
                textPaint: {
                    book: textPaint(row?.querySelector('.wbo-mp-row-title')),
                    heading: textPaint(list?.querySelector('.wbo-mp-sec-head:not(.is-static)[data-mp-toggle] .wbo-group-name')),
                },
                popover: style(pop), list: style(list), row: style(row),
            };
        });
        const glass = await sample();
        t.diagnostic(JSON.stringify({ glass }));
        assert.equal(glass.hostContext, '#WorldInfo', 'mobile probe must sample the worldbook host panel');
        assert.ok(!String(glass.surfaceSource?.node || '').includes('LI.select2-results__option'),
            'an unselected result row must not be mistaken for the shared panel surface');
        assert.equal(glass.material?.listBackgroundColor, 'rgba(0, 0, 0, 0)', 'real host results list is transparent');
        assert.match(glass.listLayer, /^rgba\(0, 0, 0, 0(?:\.000)?\)$/, 'host transparency must remain a separate list layer');
        assert.equal(glass.list?.background, 'rgba(0, 0, 0, 0)', 'mobile result layer must not receive an opaque or tinted fill');
        assert.equal(glass.list?.inlineBackground, '', 'surface sampling must not pin a background onto the live list');
        assert.match(glass.popover?.backdrop || '', /blur\(40px\)/, 'host blur must reach the open mobile surface');
        assert.equal(glass.list?.backdrop, 'none', 'the host keeps blur on the shell only; do not copy it to the transparent result layer');

        const firstUnderlay = await screenshotPixelEvidence(cdp, '.wbo-mp-popover', { x: 8, y: 6, width: 12, height: 10 });
        await cdp.evalFn(() => {
            document.documentElement.style.setProperty('--underlay-a', '#8d4f3c');
            document.documentElement.style.setProperty('--underlay-b', '#d6ae61');
        });
        await pause(180);
        const secondUnderlay = await screenshotPixelEvidence(cdp, '.wbo-mp-popover', { x: 8, y: 6, width: 12, height: 10 });
        assert.ok(firstUnderlay.found && secondUnderlay.found, 'glass pixel samples are missing');
        assert.notDeepEqual(firstUnderlay.commonPixels, secondUnderlay.commonPixels,
            'changing the high-frequency underlay must change the composite pixels through the translucent material');
        await cdp.screenshot('268-glass-mobile-two-underlays');

        await cdp.evalFn(() => {
            document.documentElement.style.setProperty('--SmartThemeBodyColor', 'rgba(255,255,255,.95)');
            document.querySelector('.wbo-mp-popover')?._wboRefreshSurface?.();
        });
        await pause(100);
        const lowContrast = await sample();
        t.diagnostic(JSON.stringify({ firstUnderlay, secondUnderlay, lowContrast }));
        assert.equal(lowContrast.list?.background, 'rgba(0, 0, 0, 0)',
            'low contrast must be corrected with foreground ink, not an opaque list backing');
        assert.equal(lowContrast.list?.inlineBackground, '', 'low contrast refresh must not write a solid list background');
        const paintProbeStyle = '268-glass-text-pixel-probe';
        await cdp.evalFn((id) => {
            const style = document.createElement('style');
            style.id = id;
            style.textContent = '#wbo-mp-list .wbo-mp-row:not(.is-selected) .wbo-mp-row-title,'
                + '#wbo-mp-list .wbo-mp-sec-head:not(.is-static)[data-mp-toggle] .wbo-group-name'
                + '{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important}';
            document.head.append(style);
        }, paintProbeStyle);
        let bookPixels, headingPixels;
        try {
            bookPixels = await screenshotPixelEvidence(cdp, '#wbo-mp-list .wbo-mp-row:not(.is-selected) .wbo-mp-row-title',
                { x: 0, y: 0, width: lowContrast.textPaint.book?.width || 1, height: lowContrast.textPaint.book?.height || 1 });
            headingPixels = await screenshotPixelEvidence(cdp, '#wbo-mp-list .wbo-mp-sec-head:not(.is-static)[data-mp-toggle] .wbo-group-name',
                { x: 0, y: 0, width: lowContrast.textPaint.heading?.width || 1, height: lowContrast.textPaint.heading?.height || 1 });
        } finally {
            await cdp.evalFn((id) => document.getElementById(id)?.remove(), paintProbeStyle);
        }
        const parseColor = (value) => {
            const match = String(value || '').match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i);
            return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])] : null;
        };
        const luminance = (rgb) => rgb.map((value) => value / 255)
            .map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
            .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
        const contrast = (first, second) => (Math.max(luminance(first), luminance(second)) + .05)
            / (Math.min(luminance(first), luminance(second)) + .05);
        const actualPaintContrast = (paint, pixels) => {
            const foreground = parseColor(paint?.textFillColor) || parseColor(paint?.color);
            const backgrounds = [pixels?.darkestPixel, pixels?.lightestPixel,
                ...(pixels?.commonPixels || []).map((pixel) => pixel.rgb.split(',').map(Number))]
                .filter((rgb) => Array.isArray(rgb) && rgb.length === 3);
            if (!foreground || !backgrounds.length) return { foreground, minimum: 0, backgrounds };
            const alpha = foreground[3] * (paint.opacity ?? 1);
            const ratios = backgrounds.map((background) => {
                const rendered = foreground.slice(0, 3).map((channel, index) => channel * alpha + background[index] * (1 - alpha));
                return { background, contrast: contrast(rendered, background) };
            });
            return { foreground, opacity: paint.opacity, minimum: Math.min(...ratios.map((entry) => entry.contrast)),
                worst: ratios.reduce((worst, entry) => entry.contrast < worst.contrast ? entry : worst, ratios[0]),
                sampledBackgrounds: backgrounds.length };
        };
        const textReadability = {
            book: { paint: lowContrast.textPaint?.book, pixels: bookPixels,
                ...actualPaintContrast(lowContrast.textPaint?.book, bookPixels) },
            heading: { paint: lowContrast.textPaint?.heading, pixels: headingPixels,
                ...actualPaintContrast(lowContrast.textPaint?.heading, headingPixels) },
        };
        t.diagnostic(JSON.stringify({ lowContrast, textReadability }));
        assert.ok(textReadability.book.pixels?.found && textReadability.book.minimum >= 4.5,
            'book text must reach 4.5:1 against screenshot pixels from its actual glass backing ' + JSON.stringify(textReadability.book));
        assert.ok(textReadability.heading.pixels?.found && textReadability.heading.minimum >= 4.5,
            'group heading must reach 4.5:1 against screenshot pixels from its actual glass backing ' + JSON.stringify(textReadability.heading));
        await cdp.screenshot('268-glass-mobile-readable');
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
    });
});

test('268 warm host panel supplies the mobile picker texture without a dropdown-specific rule', async (t) => {
    await withHost({ ...VIEWPORTS.mobile, width: 390, height: 844 }, paperThemeSeed, async (cdp) => {
        t.diagnostic(JSON.stringify({ runtime: await assertCurrentPaperSources(cdp) }));
        await cdp.evalFn((texture) => {
            const style = document.createElement('style');
            style.id = '268-warm-host-fixture';
            style.textContent = [
                ':root{--SmartThemeBodyColor:rgb(57,70,53);--SmartThemeBlurTintColor:rgb(255,253,247);--SmartThemeChatTintColor:transparent;--SmartThemeBorderColor:rgba(57,70,53,.18)}',
                'html,body{background:transparent!important}',
                'body{color:var(--SmartThemeBodyColor)!important}',
                '.drawer-content{color:var(--SmartThemeBodyColor)!important;background-color:rgb(250,245,238)!important;background-image:' + texture + '!important;background-size:16px 16px!important;background-repeat:repeat!important;background-position:0 0!important}',
                '.select2-results__options{background-color:transparent!important;background-image:none!important}',
                '.select2-results__option{color:var(--SmartThemeBodyColor)!important;background-color:var(--SmartThemeBodyColor)!important}',
                '.select2-results .select2-results__option--selectable,.select2-results .select2-results__option[data-s2-val]{background-color:unset!important;color:var(--SmartThemeBodyColor)!important}'
            ].join('');
            const hostSheets = [...document.styleSheets];
            document.head.append(style);
            const panel = document.getElementById('WorldInfo');
            for (const sheet of hostSheets) {
                try {
                    for (const rule of sheet.cssRules) {
                        if (rule.selectorText === '#WorldInfo' || rule.selectorText === '.select2-dropdown') {
                            rule.style.removeProperty('background');
                            rule.style.removeProperty('background-color');
                            rule.style.removeProperty('color');
                        }
                    }
                } catch { /* cross-origin stylesheets are outside the fixture */ }
            }
            panel?.style.removeProperty('background');
            panel?.style.removeProperty('background-color');
            panel?.style.removeProperty('color');
        }, paperThemeImage);
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));
        const warm = await cdp.evalFn(() => {
            const pop = document.querySelector('.wbo-mp-popover'), list = pop?.querySelector('#wbo-mp-list');
            const row = list?.querySelector('.wbo-mp-row:not(.is-selected)');
            const read = (el) => {
                if (!el) return null;
                const cs = getComputedStyle(el);
                return { color: cs.color, background: cs.backgroundColor, image: cs.backgroundImage };
            };
            return {
                hostContext: pop?._wboDropdownMaterialReference?.hostContext || null,
                material: pop?._wboDropdownMaterialReference || null,
                shell: read(pop), list: read(list), row: read(row),
                shellVar: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-shell-base').trim(),
                listVar: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-list-layer').trim(),
                shellImageVar: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-shell-image').trim(),
                cssHasDropdownRule: [...(document.getElementById('268-warm-host-fixture')?.sheet?.cssRules || [])]
                    .some(rule => rule.selectorText === '.select2-dropdown'),
            };
        });
        const pixels = await screenshotTextureEvidence(cdp, '.wbo-mp-row:not(.is-selected)', { x: 2, y: 2, width: 24, height: 4 });
        t.diagnostic(JSON.stringify({ warm, pixels }));
        assert.equal(warm.hostContext, '#WorldInfo');
        assert.equal(warm.cssHasDropdownRule, false, 'fixture must not manufacture dropdown-specific material');
        assert.match(warm.shell?.image || '', /data:image\/svg\+xml/i, 'warm host panel texture must reach the picker shell');
        assert.match(warm.listVar, /^rgba\(0, 0, 0, 0(?:\.000)?\)$/, 'transparent host results must remain transparent');
        assert.equal(warm.list?.background, 'rgba(0, 0, 0, 0)', 'warm host result area must not get a generic solid fill');
        assert.match(warm.shellImageVar, /data:image\/svg\+xml/i, 'diagnostics must retain the local safe texture');
        assert.ok(pixels.uniqueColors > 1 && pixels.channelRange >= 12, 'warm texture must remain visible behind a real result row');
        await cdp.screenshot('268-warm-mobile-texture');
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
    });
});



test('270 settings: four task sections preserve legacy navigation and apply the main panel font live', async () => {
    const viewport = { ...VIEWPORTS.mobile, width: 360 };
    const seed = {
        characters: [],
        selected_world_info: [],
        worldbooks: { '字体世界书': { entries: {} } },
        pluginSettings: { autoScanNewCharacters: false, showNativeOptgroups: true, settingsLastTab: 'display',
            groups: [{ id: 'font-group', name: '字体组' }], assignments: { '字体世界书': 'font-group' },
            globalHiddenGroupIds: [], editorHiddenGroupIds: [] },
    };
    await withHost(viewport, seed, async (cdp) => {
        await cdp.evalFn(() => {
            document.documentElement.style.setProperty('--mainFontFamily', '"Georgia", serif');
            document.body.style.fontFamily = 'var(--mainFontFamily)';
            const iconStyle = document.createElement('style');
            iconStyle.textContent = '.fa-solid,.fa-regular{font-family:"Times New Roman",serif!important}';
            document.head.append(iconStyle);
        });
        await openManager(cdp);
        await cdp.clickSelector('#wbo-manager-overlay [data-action="open-settings-modal"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-settings-font-surface .wbo-modal-close')));

        const sections = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-settings-font-surface .wbo-modal-close')?.closest('.wbo-modal');
            const paneFor = (selector) => modal?.querySelector(selector)?.closest('[data-settings-pane]')?.getAttribute('data-settings-pane') || null;
            const sectionFor = (selector) => modal?.querySelector(selector)?.closest('[data-settings-section]')?.getAttribute('data-settings-section') || null;
            return {
                tabs: [...modal.querySelectorAll('[data-settings-tab]')].map((el) => [el.getAttribute('data-settings-tab'), el.textContent.trim()]),
                active: modal.querySelector('[data-settings-tab].is-active')?.getAttribute('data-settings-tab') || null,
                font: paneFor('[data-setting-select="mainPanelFont"]'),
                palette: paneFor('[data-theme-palette]'),
                hostDropdownTheme: paneFor('[data-setting="outsideDropdownFollowHostTheme"]'),
                dropdownRows: paneFor('[data-setting-select="allGroupsExpandLimit"]'),
                exclusions: paneFor('[data-exclude-list="globalHiddenGroupIds"]'),
                exclusionSection: sectionFor('[data-exclude-list="globalHiddenGroupIds"]'),
                dropdownDisplay: sectionFor('[data-setting="showNativeOptgroups"]'),
                roleAutomation: sectionFor('[data-setting="hideCharBooksByDefault"]'),
                thirdParty: sectionFor('[data-setting="foreignDropdownBar"]'),
                automation: sectionFor('[data-setting="autoScanNewCharacters"]'),
                title: paneFor('[data-setting-select="charBookTitleMode"]'),
                entryGroups: paneFor('[data-setting="entryGroupsEnabled"]'),
                entrySort: paneFor('[data-setting="syncEntryOrderOnDrag"]'),
                importRules: paneFor('[data-open-import-rules]'),
                optgroups: paneFor('[data-setting="showNativeOptgroups"]'),
                compatibility: paneFor('[data-setting="adaptChatBindPopup"]'),
                exportImport: Boolean(modal.querySelector('#wbo-modal-export-btn, #wbo-modal-import-btn')),
                diagnostic: Boolean(modal.querySelector('#wbo-modal-diag-btn')),
                managerFont: getComputedStyle(document.querySelector('#wbo-manager-overlay .wbo-manager-modal')).fontFamily,
                settingsFont: getComputedStyle(modal).fontFamily,
                settingsDoneFont: getComputedStyle(modal.querySelector('.wbo-modal-close')).fontFamily,
                tabGeometry: [...modal.querySelectorAll('[data-settings-tab]')].map((el) => {
                    const box = el.getBoundingClientRect();
                    return { id: el.getAttribute('data-settings-tab'), width: box.width, left: box.left, right: box.right,
                        clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, text: el.textContent.trim() };
                }),
                tabsFit: [...modal.querySelectorAll('[data-settings-tab]')].every((el) => {
                    const box = el.getBoundingClientRect();
                    const root = modal.getBoundingClientRect();
                    return box.width > 0 && box.left >= root.left && box.right <= root.right && el.scrollWidth <= el.clientWidth + 1;
                }),
            };
        });
        assert.deepEqual(sections.tabs, [
            ['appearance', '外观'],
            ['worldbook', '世界书下拉'],
            ['organize', '整理与入口'],
            ['imports', '角色与导入'],
            ['advanced', '兼容与脚本'],
        ]);
        assert.equal(sections.active, 'worldbook', 'the old display tab keeps a deliberate landing in the worldbook dropdown section');
        assert.equal(sections.font, 'appearance');
        assert.equal(sections.palette, 'appearance');
        assert.equal(sections.hostDropdownTheme, 'appearance');
        assert.equal(sections.tabsFit, true, `all five tabs fit and remain reachable in the 360px layout ${JSON.stringify(sections.tabGeometry)}`);
        assert.equal(sections.dropdownRows, 'worldbook');
        assert.equal(sections.exclusions, 'worldbook');
        assert.equal(sections.exclusionSection, 'exclusions');
        assert.equal(sections.dropdownDisplay, 'dropdown-display');
        assert.equal(sections.roleAutomation, 'role-automation');
        assert.equal(sections.thirdParty, 'third-party-compatibility');
        assert.equal(sections.automation, 'role-automation');
        assert.equal(sections.title, 'organize');
        assert.equal(sections.entryGroups, 'organize');
        assert.equal(sections.entrySort, 'organize');
        assert.equal(sections.importRules, 'imports');
        assert.equal(sections.optgroups, 'worldbook');
        assert.equal(sections.compatibility, 'advanced');
        assert.equal(sections.exportImport, true);
        assert.equal(sections.diagnostic, true);
        assert.match(sections.managerFont, /Georgia/);
        assert.match(sections.settingsFont, /Georgia/);
        assert.match(sections.settingsDoneFont, /Georgia/);

        await cdp.evalFn(() => document.documentElement.style.setProperty('--mainFontFamily', '"Courier New", monospace'));
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('#wbo-manager-overlay .wbo-manager-modal')).fontFamily.includes('Courier New'));
        const variableFollow = await cdp.evalFn(() => {
            const manager = document.querySelector('#wbo-manager-overlay .wbo-manager-modal');
            const settings = document.querySelector('.wbo-settings-font-surface .wbo-modal-close')?.closest('.wbo-modal');
            return { host: getComputedStyle(document.body).fontFamily, manager: getComputedStyle(manager).fontFamily,
                settings: getComputedStyle(settings).fontFamily, done: getComputedStyle(settings.querySelector('.wbo-modal-close')).fontFamily };
        });
        assert.match(variableFollow.host, /Courier New/);
        assert.match(variableFollow.manager, /Courier New/);
        assert.match(variableFollow.settings, /Courier New/);
        assert.match(variableFollow.done, /Courier New/);

        const managerMetricsBefore = await cdp.evalFn(() => {
            const root = document.querySelector('#wbo-manager-overlay .wbo-manager-modal');
            const text = root.querySelector('.wbo-modal-title');
            const icon = root.querySelector('.wbo-modal-close svg');
            const style = getComputedStyle(text);
            return { family: getComputedStyle(root).fontFamily, size: style.fontSize, lineHeight: style.lineHeight,
                iconShape: { paths: icon.innerHTML, width: icon.getBoundingClientRect().width, height: icon.getBoundingClientRect().height } };
        });
        for (const tab of ['appearance', 'worldbook', 'organize', 'imports', 'advanced']) {
            await cdp.clickSelector(`[data-settings-tab="${tab}"]`);
            assert.equal(await cdp.evalFn((id) => document.querySelector(`[data-settings-tab="${id}"]`)?.classList.contains('is-active'), tab), true);
        }
        await cdp.clickSelector('[data-settings-tab="appearance"]');

        await cdp.evalFn(() => {
            const select = document.querySelector('[data-setting-select="mainPanelFont"]');
            select.value = 'system';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('#wbo-manager-overlay .wbo-manager-modal')).fontFamily.includes('system-ui'));
        assert.equal(await cdp.evalFn(() => SillyTavern.getContext().extensionSettings.worldbook_organizer.mainPanelFont), 'system');
        const manualMetrics = await cdp.evalFn(() => {
            const root = document.querySelector('#wbo-manager-overlay .wbo-manager-modal');
            const settings = document.querySelector('.wbo-settings-font-surface .wbo-modal-close')?.closest('.wbo-modal');
            const text = getComputedStyle(root.querySelector('.wbo-modal-title'));
            const icon = root.querySelector('.wbo-modal-close svg');
            return { family: getComputedStyle(root).fontFamily, size: text.fontSize, lineHeight: text.lineHeight,
                iconShape: { paths: icon.innerHTML, width: icon.getBoundingClientRect().width, height: icon.getBoundingClientRect().height },
                button: getComputedStyle(root.querySelector('[data-action="open-settings-modal"]')).fontFamily,
                settings: getComputedStyle(settings).fontFamily,
                done: getComputedStyle(settings.querySelector('.wbo-modal-close')).fontFamily };
        });
        assert.match(manualMetrics.family, /system-ui/);
        assert.match(manualMetrics.button, /system-ui/);
        assert.match(manualMetrics.settings, /system-ui/);
        assert.match(manualMetrics.done, /system-ui/);
        assert.equal(manualMetrics.size, managerMetricsBefore.size);
        assert.equal(manualMetrics.lineHeight, managerMetricsBefore.lineHeight);
        assert.deepEqual(manualMetrics.iconShape, managerMetricsBefore.iconShape);

        await cdp.evalFn(() => {
            document.documentElement.style.setProperty('--mainFontFamily', '"Courier New", monospace');
            document.body.style.fontFamily = '"Georgia", serif';
        });
        assert.match(await cdp.evalFn(() => getComputedStyle(document.querySelector('#wbo-manager-overlay .wbo-manager-modal')).fontFamily), /system-ui/,
            'manual font remains independent from the host font while the panel is open');
        assert.match(await cdp.evalFn(() => getComputedStyle(document.querySelector('.wbo-settings-font-surface .wbo-modal-close')).fontFamily), /system-ui/,
            'the settings action remains on the manual font while the host directly changes body font-family');

        await cdp.clickSelector('.wbo-settings-font-surface .wbo-modal-close');
        await cdp.clickSelector('#wbo-manager-overlay .wbo-modal-close');
        await waitForCondition(cdp, () => !document.getElementById('wbo-manager-overlay'));
        await openManager(cdp);
        assert.match(await cdp.evalFn(() => getComputedStyle(document.querySelector('#wbo-manager-overlay .wbo-manager-modal')).fontFamily), /system-ui/,
            'the manual font override survives closing and reopening the manager');
        await cdp.clickSelector('#wbo-manager-overlay [data-action="open-settings-modal"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-settings-font-surface .wbo-modal-close')));
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-setting-select="mainPanelFont"]')?.value), 'system',
            'the settings control retains the manual override after reopening');

        await cdp.evalFn(() => {
            const select = document.querySelector('[data-setting-select="mainPanelFont"]');
            select.value = 'follow';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('#wbo-manager-overlay .wbo-manager-modal')).fontFamily.includes('Georgia'));
        assert.equal(await cdp.evalFn(() => SillyTavern.getContext().extensionSettings.worldbook_organizer.mainPanelFont), 'follow');
        const directFollow = await cdp.evalFn(() => {
            const manager = document.querySelector('#wbo-manager-overlay .wbo-manager-modal');
            const settings = document.querySelector('.wbo-settings-font-surface .wbo-modal-close')?.closest('.wbo-modal');
            return { host: getComputedStyle(document.body).fontFamily, manager: getComputedStyle(manager).fontFamily,
                managerButton: getComputedStyle(manager.querySelector('[data-action="open-settings-modal"]')).fontFamily,
                settings: getComputedStyle(settings).fontFamily, done: getComputedStyle(settings.querySelector('.wbo-modal-close')).fontFamily };
        });
        for (const key of ['manager', 'managerButton', 'settings', 'done']) assert.match(directFollow[key], /Georgia/, `${key} follows the direct body font`);
        assert.match(directFollow.host, /Georgia/);

        await cdp.clickSelector('[data-settings-tab="organize"]');
        await waitForCondition(cdp, () => SillyTavern.getContext().extensionSettings.worldbook_organizer.settingsLastTab === 'organize');
        await cdp.clickSelector('.wbo-settings-font-surface .wbo-modal-close');
        await cdp.clickSelector('#wbo-manager-overlay .wbo-modal-close');
        await waitForCondition(cdp, () => !document.getElementById('wbo-manager-overlay'));
        await openManager(cdp);
        const reopenedFont = await cdp.evalFn(() => getComputedStyle(document.querySelector('#wbo-manager-overlay .wbo-manager-modal')).fontFamily);
        assert.match(reopenedFont, /Georgia/, 'reopening the panel follows the latest direct Tavern body font');
        await cdp.clickSelector('#wbo-manager-overlay [data-action="open-settings-modal"]');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-settings-font-surface .wbo-modal-close')));
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-settings-tab].is-active')?.getAttribute('data-settings-tab')), 'organize');
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-setting-select="mainPanelFont"]')?.value), 'follow');
        await cdp.clickSelector('.wbo-settings-font-surface .wbo-modal-close');
        await cdp.clickSelector('#wbo-manager-overlay .wbo-modal-close');
    });
});

test('273 ordinary editor dropdown: label, search, and group heading follow direct host body font', async (t) => {
    await withHost(VIEWPORTS.desktop, ordinaryToolbarSeed, async (cdp) => {
        const sourceEvidence = await assertCurrentPaperSources(cdp);
        t.diagnostic(JSON.stringify({ version: sourceEvidence.version, sourceHashes: sourceEvidence.expected, styleVersion: sourceEvidence.styleVersion }));
        await cdp.evalFn(() => {
            document.documentElement.style.setProperty('--mainFontFamily', '"Courier New", monospace');
            document.body.style.fontFamily = '"Georgia", serif';
            const style = document.createElement('style');
            style.textContent = '.select2-search--dropdown{display:block;padding:4px}.select2-results{display:block}';
            document.head.append(style);
        });
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown .wbo-dd-group-head[data-wbo-dd-group="ordinary-0"]')));
        const fonts = await cdp.evalFn(() => {
            const dropdown = document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"]') || document.querySelector('.select2-dropdown');
            const bound = jQuery('#world_editor_select').data('select2')?.$container?.[0];
            const label = bound?.querySelector('.select2-selection__rendered');
            const search = dropdown?.querySelector('.select2-search__field');
            const head = dropdown?.querySelector('.wbo-dd-group-head, .select2-results__group');
            return { host: getComputedStyle(document.body).fontFamily,
                label: label && getComputedStyle(label).fontFamily,
                search: search && getComputedStyle(search).fontFamily,
                head: head && getComputedStyle(head).fontFamily,
                marker: bound?.classList.contains('wbo-editor-font-follow') || false };
        });
        for (const key of ['label','search','head']) {
            assert.ok(fonts[key], `ordinary dropdown ${key} exists: ${JSON.stringify(fonts)}`);
            assert.match(fonts[key], /Georgia/, `ordinary dropdown ${key} follows direct host font: ${JSON.stringify(fonts)}`);
        }
        assert.equal(fonts.marker, true, 'the actual editor Select2 container carries the font-follow marker');
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('close'));
    });
});

test('mobile dark glass keeps the original book name legible over a gray heading surface', async (t) => {
    const name = '原始世界书名称';
    const fixture = { ...paperThemeSeed,
        characters: [{ avatar: 'owner.png', name: '角色名称', data: { extensions: { world: name } } }],
        worldbooks: { ...paperThemeSeed.worldbooks, [name]: { entries: {} } },
        pluginSettings: { ...paperThemeSeed.pluginSettings, showCharBooks: true, hideCharBooksByDefault: false, charBookTitleMode: 'char_with_sub' },
    };
    await withHost(VIEWPORTS.mobile, fixture, async (cdp) => {
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.textContent = `:root{--SmartThemeBlurTintColor:rgba(232,233,234,.76);--SmartThemeBodyColor:rgb(18,18,20)}
                html,body{background:#101012!important}
                #WorldInfo{color:white!important;background:rgba(18,18,23,.18)!important}
                .select2-dropdown{color:white!important;-webkit-text-fill-color:white!important;
                    background:rgba(18,18,23,.18) linear-gradient(#ffffff06,#0000000e)!important;backdrop-filter:blur(26px)!important}
                .select2-results__options,.select2-results__option{background:transparent!important;color:white!important;-webkit-text-fill-color:white!important}`;
            document.head.append(style);
        });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list .wbo-mp-row-sub'));
        const state = await cdp.evalFn(() => {
            const popover = document.querySelector('.wbo-mp-popover');
            const sub = document.querySelector('#wbo-mp-list .wbo-mp-row-sub');
            const style = getComputedStyle(sub);
            return { text: sub.textContent, fontSize: style.fontSize, ink: style.color, fill: style.webkitTextFillColor, opacity: style.opacity,
                primary: getComputedStyle(sub.closest('.wbo-mp-row').querySelector('.wbo-mp-row-title')).color,
                shellBackdrop: getComputedStyle(popover).backdropFilter, contrast: popover._wboDropdownContrastReference };
        });
        const selector = '#wbo-mp-list .wbo-mp-sec-head';
        const point = { x: 140, y: 4, width: 8, height: 2 };
        const dark = await screenshotPixelEvidence(cdp, selector, point);
        await cdp.evalFn(() => document.body.style.setProperty('background', '#fff', 'important'));
        const light = await screenshotPixelEvidence(cdp, selector, point);
        t.diagnostic(JSON.stringify({ state, dark: dark.commonPixels, light: light.commonPixels }));
        assert.equal(state.text, name);
        assert.equal(state.ink, state.primary);
        assert.equal(state.fill, state.primary);
        assert.equal(state.opacity, '1');
        assert.equal(state.shellBackdrop, 'blur(26px)');
        assert.ok(state.contrast?.minimumContrastEstimate >= 4.5);
        assert.match(state.contrast?.backing?.color || '', /^rgba\(48, 48, 48,/);
        assert.notEqual(dark.commonPixels[0]?.rgb, light.commonPixels[0]?.rgb);
    });
});

test('mobile ordinary resolves a body theme font when native controls keep the host default', async (t) => {
    await withHost(VIEWPORTS.mobile, paperThemeSeed, async (cdp) => {
        await assertCurrentPaperSources(cdp);
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = 'wbo-body-font-fixture';
            style.textContent = 'body{font-family:Georgia,serif}select,input,button{font-family:"Noto Sans",sans-serif}';
            document.head.append(style);
        });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list .wbo-mp-row-title'));
        const readFonts = () => cdp.evalFn(() => Object.fromEntries([
            ['host', '#WorldInfo'], ['native', '#world_editor_select'], ['trigger', '#wbo-mobile-editor-trigger'],
            ['search', '#wbo-mp-search'], ['pill', '#wbo-mp-pills .wbo-pill'], ['heading', '#wbo-mp-list .wbo-mp-sec-head'], ['book', '#wbo-mp-list .wbo-mp-row-title'],
        ].map(([key, selector]) => [key, getComputedStyle(document.querySelector(selector)).fontFamily])));
        const initial = await readFonts();
        t.diagnostic(JSON.stringify(initial));
        assert.match(initial.host, /Georgia/);
        assert.match(initial.native, /Noto Sans/);
        for (const key of ['trigger', 'search', 'pill', 'heading', 'book']) assert.equal(initial[key], initial.host, key);
        await cdp.evalFn(() => document.getElementById('wbo-body-font-fixture').sheet.cssRules[0].style.fontFamily = '"Courier New", monospace');
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('#wbo-mp-search')).fontFamily.includes('Courier New'));
        const changed = await readFonts();
        assert.match(changed.host, /Courier New/);
        for (const key of ['search', 'pill', 'heading', 'book']) assert.equal(changed[key], changed.host, key);
        assert.equal(changed.native, initial.native);
        await cdp.evalFn(() => {
            const sheet = document.getElementById('wbo-body-font-fixture').sheet;
            const rule = sheet.cssRules[0];
            rule.selectorText = ':root';
            rule.style.fontFamily = 'Georgia, serif';
            sheet.insertRule('body{font-family:inherit}', sheet.cssRules.length);
        });
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('#wbo-mp-search')).fontFamily.includes('Georgia'));
        const rooted = await readFonts();
        for (const key of ['trigger', 'search', 'pill', 'heading', 'book']) assert.equal(rooted[key], rooted.host, key);
    });
});

test('desktop ordinary controls mask the host toolbar when only the results are painted', async (t) => {
    await withHost(VIEWPORTS.desktop, ordinaryToolbarSeed, async (cdp) => {
        await assertCurrentPaperSources(cdp);
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = 'wbo-desktop-results-paint';
            style.textContent = `:root{--SmartThemeBlurTintColor:rgba(242,242,239,.98)}
                body{font-family:Georgia,serif}select,button,input{font-family:Arial,sans-serif}
                .select2-dropdown,.select2-search--dropdown,.select2-search__field,.wbo-dd-filter-bar{background-color:transparent!important}
                .select2-search--dropdown,.select2-results{display:block}
                .select2-results__options > li.select2-results__option--group{background-color:rgba(242,242,239,.98)!important}`;
            document.head.append(style);
            const underlying = document.createElement('div');
            underlying.id = 'wbo-test-underlying-editor-bar';
            underlying.style.cssText = 'position:fixed;inset:0;pointer-events:none;background:#e500c8';
            document.body.prepend(underlying);
        });
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        await waitForCondition(cdp, () => document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"] .wbo-dd-filter-bar'));
        const root = '.select2-dropdown[data-wbo-instance-role="editor"]';
        const search = await screenshotPixelEvidence(cdp, `${root} .select2-search--dropdown`, { x: 3, y: 5, width: 8, height: 8 });
        const bar = await screenshotPixelEvidence(cdp, `${root} .wbo-dd-filter-bar`, { x: 2, y: 3, width: 5, height: 7 });
        const paint = await cdp.evalFn((selector) => {
            const dropdown = document.querySelector(selector);
            const style = getComputedStyle(dropdown);
            return { shell: style.backgroundColor, list: getComputedStyle(dropdown.querySelector('.select2-results__options')).backgroundColor,
                base: style.getPropertyValue('--wbo-dropdown-base'), listLayer: style.getPropertyValue('--wbo-dropdown-list-layer'),
                head: style.getPropertyValue('--wbo-dropdown-head-base'), backdrop: style.backdropFilter,
                fonts: [...dropdown.querySelectorAll('.select2-search__field,.wbo-dd-pill,.wbo-dd-group-head,.wbo-s2-title')]
                    .map((node) => getComputedStyle(node).fontFamily) };
        }, root);
        t.diagnostic(JSON.stringify({ paint: { ...paint, fonts: [...new Set(paint.fonts)] }, search: search.commonPixels, bar: bar.commonPixels }));
        assert.equal(paint.shell, 'rgb(242, 242, 239)');
        assert.equal(search.commonPixels[0]?.rgb, '242,242,239');
        assert.equal(bar.commonPixels[0]?.rgb, '242,242,239');
        assert.ok(paint.fonts.length > 4 && paint.fonts.every((font) => font === 'Georgia, serif'));
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('close'));
        await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"]'));
        await cdp.evalFn(() => {
            document.getElementById('wbo-desktop-results-paint').textContent += '.select2-dropdown{background-color:rgba(255,255,255,.4)!important;backdrop-filter:blur(10px)!important}';
            jQuery('#world_editor_select').select2('open');
        });
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"] .wbo-dd-filter-bar')));
        const glass = await cdp.evalFn((selector) => {
            const style = getComputedStyle(document.querySelector(selector));
            return [style.backgroundColor, style.backdropFilter];
        }, root);
        assert.deepEqual(glass, ['rgba(255, 255, 255, 0.4)', 'blur(10px)']);
    });
});

test('desktop ordinary group separators remain visible immediately after a fold and while hovered', async (t) => {
    await withHost(VIEWPORTS.desktop, ordinaryToolbarSeed, async (cdp) => {
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.textContent = '.select2-results__option--group{background:#f2f2ef}';
            document.head.append(style);
        });
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
        const selector = '.select2-dropdown[data-wbo-instance-role="editor"] .select2-results__group.wbo-dd-group-head';
        await waitForCondition(cdp, () => document.querySelectorAll('.select2-dropdown[data-wbo-instance-role="editor"] .select2-results__group.wbo-dd-group-head').length > 1);
        const begin = await cdp.evalFn((selector) => {
            const head = document.querySelector(selector);
            const paint = () => ({ open: head.getAttribute('aria-expanded'), height: head.clientHeight, shadow: getComputedStyle(head).boxShadow });
            const initial = paint();
            head.click();
            const afterFirst = paint();
            return { initial, closed: afterFirst };
        }, selector);
        const bounds = await cdp.evalFn((selector) => {
            const { x, y, height } = document.querySelector(selector).getBoundingClientRect();
            return { x, y, height };
        }, selector);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bounds.x + 20, y: bounds.y + 8 });
        const line = await screenshotPixelEvidence(cdp, selector, { x: 140, y: bounds.height - 1, width: 12, height: 1 });
        const interior = await screenshotPixelEvidence(cdp, selector, { x: 140, y: bounds.height - 3, width: 12, height: 1 });
        const reopened = await cdp.evalFn((selector) => {
            const head = document.querySelector(selector);
            head.click();
            return { open: head.getAttribute('aria-expanded'), height: head.clientHeight, shadow: getComputedStyle(head).boxShadow };
        }, selector);
        t.diagnostic(JSON.stringify({ begin, reopened, line: line.commonPixels, interior: interior.commonPixels }));
        assert.equal(begin.initial.open, 'true');
        assert.equal(begin.closed.open, 'false');
        assert.equal(reopened.open, 'true');
        assert.equal(reopened.height, begin.initial.height);
        for (const state of [begin.initial, begin.closed, reopened]) assert.match(state.shadow, /inset/);
        assert.notEqual(line.commonPixels[0]?.rgb, interior.commonPixels[0]?.rgb);
    });
});

test('mobile ordinary inherits the live native font and keeps a favorite legible over the dark part of host artwork', async (t) => {
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, paperThemeSeed, async (cdp) => {
        await assertCurrentPaperSources(cdp);
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = 'mobile-native-font-ink-fixture';
            style.textContent = `body{font-family:Georgia,serif!important}
                #world_editor_select{font-family:Georgia,serif!important}
                #WorldInfo{background-color:#fafafa!important;color:#292929!important;
                    background-image:linear-gradient(90deg,#fafafa 0 74%,#151515 74%)!important}
                .select2-results__options,.select2-results__option{background-color:transparent!important}`;
            document.head.append(style);
        });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => document.querySelector('#wbo-mp-list .wbo-mp-row .wbo-mp-pin-btn'));
        const fonts = () => cdp.evalFn(() => Object.fromEntries([
            ['native', '#world_editor_select'], ['search', '#wbo-mp-search'], ['pill', '#wbo-mp-pills .wbo-pill'],
            ['heading', '#wbo-mp-list .wbo-mp-sec-head'], ['book', '#wbo-mp-list .wbo-mp-row-title'],
        ].map(([key, selector]) => [key, getComputedStyle(document.querySelector(selector)).fontFamily])));
        const initialFonts = await fonts();
        const action = '#wbo-mp-list .wbo-mp-row .wbo-mp-pin-btn:not(.is-pinned)';
        const marker = await screenshotPixelEvidence(cdp, action, { x: 0, y: 0, width: 20, height: 20 });
        const markerBackground = await cdp.evalFn((action) => getComputedStyle(document.querySelector(action)).backgroundColor, action);
        t.diagnostic(JSON.stringify({ initialFonts, marker, markerBackground }));
        for (const actual of Object.values(initialFonts)) assert.equal(actual, initialFonts.native, 'ordinary picker text must follow native font');
        assert.equal(markerBackground, 'rgba(0, 0, 0, 0)', 'the star should have no filled badge behind it');
        assert.ok(marker.darkPixelCount > 100 && marker.lightPixelCount > 0, 'unselected star must have visible contrast against the dark artwork: ' + JSON.stringify(marker));
        await cdp.evalFn(() => {
            const sheet = document.getElementById('mobile-native-font-ink-fixture').sheet;
            const rule = [...sheet.cssRules].find((rule) => rule.selectorText === '#world_editor_select');
            rule.style.setProperty('font-family', '"Courier New", monospace', 'important');
        });
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('.wbo-mp-row-title')).fontFamily.includes('Courier New'));
        const changedFonts = await fonts();
        for (const actual of Object.values(changedFonts)) assert.equal(actual, changedFonts.native, 'live theme font change must reach the open picker');
        await cdp.clickSelector(action);
        const favorite = await cdp.evalFn(() => document.querySelector('#wbo-mp-list .wbo-mp-pin-btn.is-pinned')?.getAttribute('aria-pressed'));
        assert.equal(favorite, 'true');
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        const report = await cdp.evalFn(() => {
            const value = window.wboBuildDiagnostic('dev');
            const diagnostic = typeof value === 'string' ? JSON.parse(value) : value;
            return diagnostic.dropdownOpenSnapshots.editor;
        });
        assert.deepEqual(report.typography, { native: changedFonts.native, host: 'Georgia, serif', search: changedFonts.search, pill: changedFonts.pill,
            heading: changedFonts.heading, book: changedFonts.book });
        assert.equal(report.favorite.artworkKeyline, true);
        assert.equal(report.stickyHeadOcclusion.enabled, true);
    });
});

test('manager glass is opt-in and a chosen row action stays in the row in a narrow window', async () => {
    await withHost(VIEWPORTS.desktop, paperThemeSeed, async (cdp) => {
        await openManager(cdp);
        const panel = '.wbo-manager-modal';
        const glass = '[data-setting="mainPanelGlass"]';
        const select = '[data-setting-select="managerBookShortcut"]';
        const shortcut = '.wbo-book-shortcut[data-book-shortcut="rename-alias"]';
        const state = () => cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-manager-modal');
            const style = getComputedStyle(modal);
            const header = getComputedStyle(modal.querySelector('.wbo-modal-header'));
            return { filter: getComputedStyle(modal, '::before').backdropFilter, shellFilter: style.backdropFilter, headerFilter: header.backdropFilter,
                glass: modal.hasAttribute('data-wbo-manager-glass') };
        });
        assert.equal((await state()).glass, false);
        await cdp.clickSelector(`${panel} [data-action="open-settings-modal"]`);
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector)?.checked, glass), false);
        await cdp.clickSelector(glass);
        assert.deepEqual(await state(), { filter: 'blur(18px)', shellFilter: 'none', headerFilter: 'none', glass: true });
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
        assert.equal((await state()).filter, 'none');
        await cdp.send('Emulation.setEmulatedMedia', { features: [] });
        await cdp.evalFn(() => {
            const backdrop = document.createElement('div');
            backdrop.id = 'manager-glass-contrast-probe';
            backdrop.style.cssText = 'position:fixed;inset:0;z-index:9990;pointer-events:none;background:#9a3939';
            document.body.append(backdrop);
        });
        const sample = { x: 8, y: 170, width: 4, height: 6 };
        const red = await screenshotPixelEvidence(cdp, panel, sample);
        await cdp.evalFn(() => { document.getElementById('manager-glass-contrast-probe').style.backgroundColor = '#39699a'; });
        const blue = await screenshotPixelEvidence(cdp, panel, sample);
        assert.ok(red.commonPixels[0] && blue.commonPixels[0] && red.commonPixels[0].rgb !== blue.commonPixels[0].rgb,
            'actual shell pixels must respond to the background behind the window');
        await cdp.evalFn(() => document.getElementById('manager-glass-contrast-probe').remove());
        await cdp.clickSelector('[data-settings-tab="organize"]');
        await cdp.evalFn((selector) => {
            const control = document.querySelector(selector);
            control.value = 'rename-alias';
            control.dispatchEvent(new Event('change', { bubbles: true }));
        }, select);
        await cdp.clickSelector('#wbo-submodal-overlay .wbo-modal-close');
        await waitForCondition(cdp, () => document.querySelector('.wbo-book-shortcut[data-book-shortcut="rename-alias"]')?.getClientRects().length);
        await cdp.clickSelector(shortcut);
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-alias-input')));
        await cdp.clickSelector('#wbo-submodal-overlay .wbo-modal-close');
        await cdp.resizeViewport(390, 844);
        await waitForCondition(cdp, () => document.querySelector('.wbo-book-shortcut')?.getClientRects().length);
        assert.equal((await cdp.clickSelector(shortcut)).hit, true);
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-alias-input')));
        await cdp.clickSelector('#wbo-submodal-overlay .wbo-modal-close');
        await cdp.clickSelector('.wbo-book-more-btn');
        await cdp.clickSelector('.wbo-book-more-popover [data-more-act="rename-alias"]');
        await waitForCondition(cdp, () => Boolean(document.getElementById('wbo-alias-input')));
        await cdp.clickSelector('#wbo-submodal-overlay .wbo-modal-close');
        await cdp.clickSelector(`${panel} [data-action="open-settings-modal"]`);
        await cdp.clickSelector('[data-settings-tab="organize"]');
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector).value, select), 'rename-alias');
        await cdp.clickSelector('[data-settings-tab="appearance"]');
        assert.equal(await cdp.evalFn((selector) => document.querySelector(selector).checked, glass), true);
    });
});

test('273 settings: dropdown behavior, scoped exclusions, recognition, and compatibility stay separated at mobile widths', async () => {
    for (const width of [360, 440]) {
        const viewport = { ...VIEWPORTS.mobile, width };
        const seed = {
            characters: [], selected_world_info: [], worldbooks: {},
            pluginSettings: { autoScanNewCharacters: false, settingsLastTab: 'worldbook', groups: [
                { id: 'g-a', name: '分组甲', color: '#7888aa' }, { id: 'g-b', name: '分组乙', color: '#a788aa' },
            ], globalHiddenGroupIds: ['g-a'], editorHiddenGroupIds: ['g-b'] },
        };
        await withHost(viewport, seed, async (cdp) => {
            await openManager(cdp);
            await cdp.clickSelector('#wbo-manager-overlay [data-action="open-settings-modal"]');
            await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-settings-font-surface .wbo-modal-close')));
            const themeModes = [
                { mode: 'light', palette: 'classic', body: 'rgb(248,248,246)', border: 'rgba(20,20,20,.12)' },
                { mode: 'dark', palette: 'ink', body: 'rgb(36,39,45)', border: 'rgba(220,225,235,.18)' },
                { mode: 'light', palette: 'host', body: 'rgb(80,80,80)', border: 'rgba(40,40,40,.08)' },
            ];
            for (const theme of themeModes) {
                await cdp.evalFn((vars) => {
                    const root = document.documentElement.style;
                    root.setProperty('--SmartThemeBodyColor', vars.body);
                    root.setProperty('--SmartThemeBorderColor', vars.border);
                    root.setProperty('--SmartThemeBlurTintColor', vars.mode === 'light' ? '#fff' : '#20232a');
                }, theme);
                await cdp.clickSelector('[data-settings-tab="appearance"]');
                await cdp.clickSelector(`[data-theme-palette="${theme.palette}"]`);
                await cdp.clickSelector(`[data-theme-mode="${theme.mode}"]`);
                await cdp.clickSelector('[data-settings-tab="imports"]');
                const roleRect = await cdp.evalFn(() => {
                    const modal = document.querySelector('.wbo-settings-font-surface .wbo-modal-close')?.closest('.wbo-modal');
                    return modal.querySelector('[data-setting="hideCharBooksByDefault"]')?.closest('[data-settings-section]')?.getBoundingClientRect().toJSON() || null;
                });
                await cdp.clickSelector('[data-settings-tab="advanced"]');
                const thirdRect = await cdp.evalFn(() => {
                    const modal = document.querySelector('.wbo-settings-font-surface .wbo-modal-close')?.closest('.wbo-modal');
                    return modal.querySelector('[data-setting="foreignDropdownBar"]')?.closest('[data-settings-section]')?.getBoundingClientRect().toJSON() || null;
                });
                assert.ok(roleRect?.height > 0 && thirdRect?.height > 0,
                    `role-automation (imports tab) and third-party-compatibility (advanced tab) render cleanly: ${JSON.stringify({ roleRect, thirdRect })}`);
                await cdp.clickSelector('[data-settings-tab="worldbook"]');
                const layout = await cdp.evalFn(() => {
                    const modal = document.querySelector('.wbo-settings-font-surface .wbo-modal-close')?.closest('.wbo-modal');
                    const sections = [...modal.querySelectorAll('[data-settings-section]')].map(el => ({
                        id: el.dataset.settingsSection, rect: el.getBoundingClientRect().toJSON(),
                        border: getComputedStyle(el).borderTopColor,
                    }));
                    const global = modal.querySelector('[data-exclude-area="global"]');
                    const editor = modal.querySelector('[data-exclude-area="editor"]');
                    const divider = modal.querySelector('[data-settings-section-divider]');
                    const rect = el => el?.getBoundingClientRect().toJSON() || null;
                    const style = divider && getComputedStyle(divider);
                    return {
                        mode: modal.classList.contains('wbo-theme-light') ? 'light' : 'dark',
                        palette: modal.getAttribute('data-wbo-palette'), sections,
                        global: rect(global), editor: rect(editor), divider: rect(divider), dividerColor: style?.backgroundColor,
                        dividerDelta: (() => {
                            const surface = global?.closest('.wbo-card') && getComputedStyle(global.closest('.wbo-card')).backgroundColor;
                            const rgb = value => {
                                const numbers = (value?.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
                                return value?.startsWith('color(srgb ') ? numbers.map(channel => channel * 255) : numbers;
                            };
                            const a = rgb(style?.backgroundColor), b = rgb(surface);
                            return a.length === 3 && b.length === 3 ? Math.max(...a.map((v, i) => Math.abs(v - b[i]))) : 0;
                        })(),
                        dividerVisible: Boolean(divider && style.backgroundColor !== 'rgba(0, 0, 0, 0)' && divider.getBoundingClientRect().height >= 1),
                        tabFit: [...modal.querySelectorAll('[data-settings-tab]')].every(el => {
                            const b = el.getBoundingClientRect(), r = modal.getBoundingClientRect();
                            return b.width > 0 && b.left >= r.left && b.right <= r.right && el.scrollWidth <= el.clientWidth + 1;
                        }),
                        footerReachable: ['#wbo-modal-export-btn','#wbo-modal-import-btn','#wbo-modal-diag-btn','.wbo-modal-close']
                            .every(selector => { const el = modal.querySelector(selector), b = el?.getBoundingClientRect(); return b?.width > 0 && b.height > 0; }),
                        scopedButtons: ['globalHiddenGroupIds','editorHiddenGroupIds'].map(key => {
                            const block = modal.querySelector(`[data-exclude-list="${key}"]`)?.closest('[data-exclude-area]');
                            return { key, blockVisible: Boolean(block?.getClientRects().length), buttons: [...(block?.querySelectorAll('[data-exclude-preset]') || [])].length };
                        }),
                    };
                });
                const sectionIds = layout.sections.map(section => section.id);
                for (const id of ['dropdown-display','exclusions','role-automation','third-party-compatibility']) assert.ok(sectionIds.includes(id), `${id} section exists: ${JSON.stringify(layout)}`);
                assert.equal(layout.mode, theme.mode);
                assert.equal(layout.palette, theme.palette);
                assert.ok(layout.global && layout.editor && layout.divider && layout.editor.top > layout.global.bottom, `global/editor exclusion areas are visibly separated: ${JSON.stringify(layout)}`);
                assert.equal(layout.dividerVisible, true, `section divider is visible in ${theme.mode}/${theme.palette}: ${JSON.stringify(layout)}`);
                assert.ok(layout.dividerDelta >= 35, `section divider remains distinguishable on ${theme.mode}/${theme.palette}: ${JSON.stringify(layout)}`);
                assert.equal(layout.tabFit, true, `all tabs fit at ${width}px`);
                assert.equal(layout.footerReachable, true, 'export/import/diagnostics and Done remain reachable');
                assert.ok(layout.scopedButtons.every(scope => scope.blockVisible && scope.buttons >= 4), `both exclusion areas retain controls: ${JSON.stringify(layout.scopedButtons)}`);

                await cdp.clickSelector('[data-exclude-target="globalHiddenGroupIds"][data-exclude-gid="g-a"]');
                let saved = await cdp.evalFn(() => {
                    const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
                    return { global: [...s.globalHiddenGroupIds], editor: [...s.editorHiddenGroupIds] };
                });
                assert.deepEqual(saved, { global: [], editor: ['g-b'] }, 'global exclusion control only changes globalHiddenGroupIds');
                await cdp.clickSelector('[data-exclude-target="editorHiddenGroupIds"][data-exclude-gid="g-b"]');
                saved = await cdp.evalFn(() => {
                    const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
                    return { global: [...s.globalHiddenGroupIds], editor: [...s.editorHiddenGroupIds] };
                });
                assert.deepEqual(saved, { global: [], editor: [] }, 'editor exclusion control only changes editorHiddenGroupIds');
                await cdp.evalFn(() => {
                    const s = SillyTavern.getContext().extensionSettings.worldbook_organizer;
                    s.globalHiddenGroupIds = ['g-a']; s.editorHiddenGroupIds = ['g-b'];
                    document.querySelector('.wbo-settings-font-surface .wbo-modal-close')?.closest('.wbo-modal')?.dispatchEvent(new CustomEvent('wbo:sync-exclude-chips'));
                });
            }
            await cdp.clickSelector('.wbo-settings-font-surface .wbo-modal-close');
            await cdp.clickSelector('#wbo-manager-overlay .wbo-modal-close');
        });
    }
});

test('glass editor dropdown clips scrolled rows behind the sticky group heading', async (t) => {
    await withHost(VIEWPORTS.desktop, ordinaryToolbarSeed, async (cdp) => {
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = 'wbo-glass-editor-occlusion-fixture';
            style.textContent = '.select2-dropdown[data-wbo-instance-role="editor"]{'
                + 'background-color:rgba(24,34,48,.38)!important;backdrop-filter:blur(12px)!important;'
                + '-webkit-backdrop-filter:blur(12px)!important;color:rgb(240,245,250)!important}'
                + '.select2-dropdown[data-wbo-instance-role="editor"] .select2-results__options,'
                + '.select2-dropdown[data-wbo-instance-role="editor"] .select2-results__option{background-color:transparent!important}';
            document.head.append(style);
            jQuery('#world_editor_select').select2('open');
        });
        await waitForCondition(cdp, () => {
            const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"]');
            const list = root?.querySelector('.select2-results__options');
            return Boolean(list && list.querySelector('.wbo-dd-group-head')
                && list.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)').length >= 2);
        });
        const geometry = await cdp.evalFn(async () => {
            const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"]');
            const list = root.querySelector('.select2-results__options');
            list.style.setProperty('height', '140px', 'important');
            list.style.setProperty('max-height', '140px', 'important');
            list.style.setProperty('overflow-y', 'auto', 'important');
            const heads = [...list.querySelectorAll('.select2-results__group.wbo-dd-group-head')]
                .filter((head) => head.getClientRects().length && head.getBoundingClientRect().height > 0);
            const target = heads.find((head) => head.getBoundingClientRect().top > list.getBoundingClientRect().top + 20) || heads[1] || heads[0];
            const listTop = list.getBoundingClientRect().top;
            list.scrollTop += Math.max(28, target.getBoundingClientRect().top - listTop + 26);
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const rows = [...list.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')]
                .filter((row) => row.getClientRects().length && row.getBoundingClientRect().height > 0);
            const clipped = rows.filter((row) => row.style.getPropertyValue('--wbo-global-book-clip'));
            window.__wboGlassEditorClipRow = clipped[0] || null;
            return {
                scrollTop: list.scrollTop,
                clippedCount: clipped.length,
                clipValues: clipped.map((row) => getComputedStyle(row).clipPath),
                diagnostics: list._wboGlobalTitleOcclusion || null,
                rootBackdrop: getComputedStyle(root).backdropFilter,
                headingBackdrop: getComputedStyle(heads[0]).backdropFilter,
            };
        });
        t.diagnostic(JSON.stringify(geometry));
        assert.ok(geometry.scrollTop > 0, 'editor results actually scrolled');
        assert.ok(geometry.clippedCount >= 1, 'at least one row behind the sticky heading is visibly clipped');
        assert.ok(geometry.clipValues.some((value) => /inset\(/.test(value)),
            'clip-path consumes the shared book clip variable');
        assert.ok(geometry.diagnostics?.clippedRows >= 1, 'occlusion diagnostics report clipped rows');
        assert.match(geometry.rootBackdrop, /blur\(12px\)/);
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('close'));
        await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"]'));
        await pause(80);
        const cleared = await cdp.evalFn(() => window.__wboGlassEditorClipRow?.style.getPropertyValue('--wbo-global-book-clip') ?? 'missing');
        assert.equal(cleared, '', 'closing the editor clears every row clip property');
    });
});

test('iOS light frosted host keeps editor search, pills and list in one translucent glass material', async (t) => {
    const alphaOf = (value) => {
        const raw = String(value || '');
        const srgb = raw.match(/color\(srgb\s+[\d.]+\s+[\d.]+\s+[\d.]+\s*\/\s*([\d.]+)\)/i);
        if (srgb) return Number(srgb[1]);
        const parts = raw.match(/^rgba?\((.*)\)$/i)?.[1] || '';
        const channels = parts.split(/[\s,/]+/).map(Number).filter((number) => Number.isFinite(number));
        return channels.length >= 4 ? channels[3] : channels.length >= 3 ? 1 : 0;
    };
    await withHost(VIEWPORTS.desktop, ordinaryToolbarSeed, async (cdp) => {
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = 'wbo-ios-light-editor-glass-fixture';
            style.textContent = ':root{--SmartThemeBodyColor:rgb(32,42,54);--SmartThemeBlurTintColor:rgba(246,249,252,.38)}'
                + 'body{background:rgb(120,150,170)!important;color:rgb(32,42,54)!important}'
                + '#WorldInfo,.drawer-content{background:rgba(246,249,252,.38)!important;'
                + 'backdrop-filter:blur(18px)!important;-webkit-backdrop-filter:blur(18px)!important;color:rgb(32,42,54)!important}'
                + '.select2-dropdown{background-color:rgba(0,0,0,0)!important;background-image:none!important;'
                + 'backdrop-filter:none!important;-webkit-backdrop-filter:none!important;color:rgb(32,42,54)!important}'
                + '.select2-results__options{background-color:rgba(0,0,0,0)!important;background-image:none!important;color:rgb(32,42,54)!important}'
                + '.select2-results__option:not(.select2-results__option--group){background-color:transparent!important;color:rgb(32,42,54)!important}';
            document.head.append(style);
            jQuery('#world_editor_select').select2('open');
        });
        await waitForCondition(cdp, () => {
            const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"]');
            const list = root?.querySelector('.select2-results__options');
            return Boolean(list && list.querySelector('.wbo-dd-group-head')
                && root.querySelector('.select2-search__field')
                && root.querySelector('.wbo-dd-filter-bar'));
        });
        await pause(140);
        const material = await cdp.evalFn(() => {
            const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"]');
            const list = root.querySelector('.select2-results__options');
            const read = (el) => {
                if (!el) return null;
                const style = getComputedStyle(el);
                return { background: style.backgroundColor, image: style.backgroundImage, backdrop: style.backdropFilter };
            };
            return {
                root: {
                    ...read(root),
                    inlineBackground: root.style.getPropertyValue('background-color'),
                    shellBase: root.style.getPropertyValue('--wbo-dropdown-shell-base'),
                },
                list: { ...read(list), inlineBackground: list.style.getPropertyValue('background-color') },
                searchWrap: read(root.querySelector('.select2-search--dropdown')),
                searchField: read(root.querySelector('.select2-search__field')),
                bar: read(root.querySelector('.wbo-dd-filter-bar')),
                head: read(root.querySelector('.select2-results__group.wbo-dd-group-head')),
                listBackground: getComputedStyle(list).backgroundColor,
                referenceKind: root._wboDropdownMaterialReference?.kind || null,
            };
        });
        t.diagnostic(JSON.stringify(material));
        assert.match(material.root.backdrop, /blur\(18px\)/);
        assert.ok(alphaOf(material.root.background) > 0.1 && alphaOf(material.root.background) < 0.95,
            'light glass shell keeps its sampled translucent alpha: ' + JSON.stringify(material.root));
        assert.equal(material.list.inlineBackground, '', 'list must not receive an inline opaque background-color');
        assert.ok(alphaOf(material.list.background) <= 0.05,
            'transparent list stays transparent so the root glass shows through: ' + JSON.stringify(material.list));
        assert.equal(material.list.image, 'none');
        for (const [name, part] of Object.entries({ searchWrap: material.searchWrap, bar: material.bar })) {
            if (!part) continue;
            assert.notEqual(part.background, 'rgb(255, 255, 255)', name + ' must not be flattened white');
            assert.ok(alphaOf(part.background) < 0.95, name + ' stays part of the glass surface: ' + JSON.stringify(part));
        }
        assert.notEqual(material.searchField?.background, 'rgb(255, 255, 255)',
            'the search field control must not be flattened white either');
        assert.notEqual(material.head?.background, 'rgb(255, 255, 255)');
        assert.ok(!material.head || alphaOf(material.head.background) < 0.95, 'group head stays translucent under the glass shell');
        await cdp.evalFn(() => jQuery('#world_editor_select').select2('close'));
        await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown[data-wbo-instance-role="editor"]'));
    });
});

test('glass host material is inherited by the third-party global dropdown including its bar slot', async (t) => {
    const books = ['Glass host book A', 'Glass host book B', 'Glass host book C'];
    const seed = {
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true, themeMode: 'dark', themePalette: 'host',
            outsideDropdownFollowHostTheme: true, groups: [{ id: 'glass-host-group', name: 'Glass host group' }],
            assignments: Object.fromEntries(books.map((name) => [name, 'glass-host-group'])),
            pinnedBooks: [], globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    };
    await withHost(VIEWPORTS.desktop, seed, async (cdp) => {
        await cdp.evalFn((names) => {
            const style = document.createElement('style');
            style.id = 'wbo-glass-foreign-host-fixture';
            style.textContent = ':root{--SmartThemeBodyColor:rgb(240,245,250);--SmartThemeBlurTintColor:rgba(24,34,48,.55)}'
                + 'body{background:rgb(14,24,38)!important}'
                + '#WorldInfo,.drawer-content{background:rgba(14,24,38,.58)!important;backdrop-filter:blur(20px)!important;'
                + '-webkit-backdrop-filter:blur(20px)!important;color:rgb(240,245,250)!important}'
                + '.select2-dropdown{background-color:rgba(24,34,48,.42)!important;backdrop-filter:blur(20px)!important;'
                + '-webkit-backdrop-filter:blur(20px)!important;color:rgb(240,245,250)!important}'
                + '.select2-results__options{background-color:transparent!important;backdrop-filter:blur(20px)!important;'
                + '-webkit-backdrop-filter:blur(20px)!important}'
                + '.select2-results__option:not(.select2-results__option--group){background-color:rgba(255,255,255,.04)!important;color:rgb(240,245,250)!important}';
            document.head.append(style);
            const root = document.createElement('div');
            root.id = 'wbo-glass-foreign';
            root.className = 'glass-host-wi-global-selector-dropdown';
            root.style.cssText = 'position:fixed;left:40px;top:150px;width:400px;max-height:420px;z-index:30000;display:flex;flex-direction:column;background:transparent';
            root.innerHTML = '<div><input class="glass-host-wi-global-selector-search" type="search" placeholder="search"></div>'
                + '<div class="glass-host-wi-global-selector-options" style="overflow:auto;flex:1 1 auto"></div>';
            names.forEach((name, index) => {
                const row = document.createElement('div');
                row.className = 'glass-host-wi-global-selector-option';
                row.dataset.value = String(index);
                row.textContent = name;
                root.lastElementChild.append(row);
            });
            document.body.append(root);
            document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, books);
        await waitForCondition(cdp, () => document.querySelector('#wbo-glass-foreign')?.getAttribute('data-wbo-foreign-surface') === 'host'
            && Boolean(document.querySelector('#wbo-glass-foreign .wbo-foreign-option')));
        await cdp.evalFn(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const material = await cdp.evalFn(() => {
            const root = document.getElementById('wbo-glass-foreign');
            const slot = root.querySelector('.wbo-foreign-bar-slot');
            const head = root.querySelector('.wbo-foreign-group-head');
            const style = getComputedStyle(root);
            return {
                rootBackground: style.backgroundColor,
                rootBackdrop: style.backdropFilter,
                shellBaseVariable: style.getPropertyValue('--wbo-dropdown-shell-base').trim(),
                shellBackdropVariable: style.getPropertyValue('--wbo-dropdown-shell-backdrop').trim(),
                slotBackground: slot ? getComputedStyle(slot).backgroundColor : null,
                slotShadow: slot ? getComputedStyle(slot).boxShadow : null,
                headBackground: head ? getComputedStyle(head).backgroundColor : null,
                listBackground: getComputedStyle(root.querySelector('.wbo-foreign-options')).backgroundColor,
                materialKind: root._wboDropdownMaterialReference?.kind || null,
            };
        });
        t.diagnostic(JSON.stringify(material));
        const rootChannels = (material.rootBackground.match(/[\d.]+/g) || []).map(Number);
        const alpha = rootChannels.length >= 4 ? rootChannels[3] : 1;
        assert.ok(material.rootBackground !== 'rgb(255, 255, 255)' && alpha > 0.1 && alpha < 0.95,
            'third-party root keeps translucent host glass instead of falling back to solid white: ' + JSON.stringify(material));
        assert.match(material.rootBackdrop, /blur\(20px\)/);
        assert.match(material.shellBackdropVariable, /blur\(20px\)/);
        assert.equal(material.slotBackground, 'rgba(0, 0, 0, 0)', 'glass host removes the opaque bar-slot fill');
        assert.equal(material.slotShadow, 'none', 'glass host removes the solid bar-slot box-shadow');
        assert.equal(material.listBackground, 'rgba(0, 0, 0, 0)');
        assert.notEqual(material.headBackground, 'rgb(255, 255, 255)');
    });
});

test('third-party global dropdown keeps host blur under body.no-blur and themes its search box', async (t) => {
    const books = ['Medusa host book A', 'Medusa host book B', 'Medusa host book C'];
    const seed = {
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true, themeMode: 'dark', themePalette: 'host',
            outsideDropdownFollowHostTheme: true, groups: [{ id: 'medusa-host-group', name: 'Medusa host group' }],
            assignments: Object.fromEntries(books.map((name) => [name, 'medusa-host-group'])),
            pinnedBooks: [], globalHiddenGroupIds: [], editorHiddenGroupIds: [],
        },
    };
    await withHost(VIEWPORTS.desktop, seed, async (cdp) => {
        await cdp.evalFn((names) => {
            const style = document.createElement('style');
            style.id = 'wbo-medusa-foreign-host-fixture';
            style.textContent = ':root{--SmartThemeBodyColor:rgb(240,245,250);--SmartThemeBlurTintColor:rgba(18,18,23,.18)}'
                + 'body{background:rgb(10,10,16)!important;color:rgb(240,245,250)!important}'
                + 'body.no-blur *{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}'
                + '#WorldInfo,.drawer-content{background:rgba(18,18,23,.18)!important;color:rgb(240,245,250)!important}'
                + '.select2-dropdown{background-color:rgba(18,18,23,.18)!important;color:rgb(240,245,250)!important}'
                + 'body.no-blur .select2-dropdown{backdrop-filter:blur(26px)!important;-webkit-backdrop-filter:blur(26px)!important}'
                + '.select2-results__options{background-color:transparent!important}';
            document.head.append(style);
            document.body.classList.add('no-blur');
            const root = document.createElement('div');
            root.id = 'wbo-medusa-foreign';
            root.className = 'medusa-host-wi-global-selector-dropdown';
            root.style.cssText = 'position:fixed;left:40px;top:150px;width:400px;max-height:420px;z-index:30000;display:flex;flex-direction:column;background:transparent';
            root.innerHTML = '<div class="-wi-global-selector-search-box"><input class="medusa-wi-global-selector-search" type="search" placeholder="search"></div>'
                + '<div class="medusa-wi-global-selector-options" style="overflow:auto;flex:1 1 auto"></div>';
            names.forEach((name, index) => {
                const row = document.createElement('div');
                row.className = 'medusa-wi-global-selector-option';
                row.dataset.value = String(index);
                row.textContent = name;
                root.lastElementChild.append(row);
            });
            document.body.append(root);
            window.__wboMedusaForeignRoot = root;
            document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, books);
        await waitForCondition(cdp, () => document.querySelector('#wbo-medusa-foreign')?.getAttribute('data-wbo-foreign-surface') === 'host'
            && Boolean(document.querySelector('#wbo-medusa-foreign .wbo-foreign-option')));
        await cdp.evalFn(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const material = await cdp.evalFn(() => {
            const root = document.getElementById('wbo-medusa-foreign');
            const input = root.querySelector('input');
            const rootStyle = getComputedStyle(root);
            const inputStyle = getComputedStyle(input);
            return {
                rootBackground: rootStyle.backgroundColor,
                rootBackdrop: rootStyle.backdropFilter,
                inlineBackdrop: root.style.getPropertyValue('backdrop-filter'),
                inlineBackdropPriority: root.style.getPropertyPriority('backdrop-filter'),
                inlineWebkitBackdrop: root.style.getPropertyValue('-webkit-backdrop-filter'),
                inlineBackdropMarker: root.getAttribute('data-wbo-foreign-backdrop'),
                opaqueFallbackMarker: root.getAttribute('data-wbo-foreign-opaque-fallback'),
                searchColor: inputStyle.color,
                searchBackground: inputStyle.backgroundColor,
            };
        });
        t.diagnostic(JSON.stringify(material));
        assert.match(material.rootBackdrop, /blur\(26px\)/);
        assert.match(material.inlineBackdrop, /blur\(26px\)/);
        assert.equal(material.inlineBackdropPriority, 'important');
        assert.equal(material.inlineBackdropMarker, '1');
        assert.equal(material.opaqueFallbackMarker, null);
        assert.match(material.rootBackground, /rgba\(18, 18, 23, 0\.18\)/);
        assert.match(material.searchColor, /rgb\(240, 245, 250\)/);
        const srgbSearch = material.searchBackground.match(/^color\(srgb\s+[\d.]+\s+[\d.]+\s+[\d.]+\s*\/\s*([\d.]+)\)$/i);
        const searchBg = material.searchBackground.match(/^rgba?\(([^)]+)\)$/i);
        const searchChannels = searchBg ? searchBg[1].split(/[\s,/]+/).map(Number).filter(Number.isFinite) : [];
        assert.ok(srgbSearch || searchChannels.length >= 3, 'search box exposes a parsed color: ' + material.searchBackground);
        const searchAlpha = srgbSearch ? Number(srgbSearch[1]) : searchChannels.length >= 4 ? searchChannels[3] : 1;
        assert.ok(searchAlpha > 0.02 && searchAlpha < 0.15,
            'search box uses the 8% adaptive shell-ink tint, not an opaque bright bar: ' + material.searchBackground);
        await cdp.evalFn(() => document.getElementById('wbo-medusa-foreign').remove());
        await pause(140);
        const cleaned = await cdp.evalFn(() => {
            const root = window.__wboMedusaForeignRoot;
            return {
                backdrop: root.style.getPropertyValue('backdrop-filter'),
                webkit: root.style.getPropertyValue('-webkit-backdrop-filter'),
                surface: root.getAttribute('data-wbo-foreign-surface'),
                marker: root.getAttribute('data-wbo-foreign-backdrop'),
            };
        });
        assert.equal(cleaned.backdrop, '');
        assert.equal(cleaned.webkit, '');
        assert.equal(cleaned.surface, null);
        assert.equal(cleaned.marker, null);
    });
});

test('foreign occlusion keeps flex-ordered headings and folded-group rows visible', async (t) => {
    const groups = Array.from({ length: 5 }, (_, index) => ({ id: `fo-g${index + 1}`, name: `Foreign group ${index + 1}` }));
    const booksByGroup = groups.map((group, groupIndex) => Array.from({ length: 6 }, (_, index) => `Foreign g${groupIndex + 1} book ${index + 1}`));
    const books = booksByGroup.flat();
    const seed = {
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true, themeMode: 'light', themePalette: 'host',
            outsideDropdownFollowHostTheme: true, groups,
            assignments: Object.fromEntries(books.map((name, index) => [name, groups[Math.floor(index / 6)].id])),
            pinnedBooks: [], globalHiddenGroupIds: [], editorHiddenGroupIds: [],
            dropdownCollapsed: { 'fo-g2': true, 'fo-g3': true, 'fo-g4': true },
        },
    };
    await withHost(VIEWPORTS.desktop, seed, async (cdp) => {
        await cdp.evalFn((groupNames) => {
            const style = document.createElement('style');
            style.id = 'wbo-foreign-occlusion-fixture';
            style.textContent = '#WorldInfo,.drawer-content{background:rgba(245,243,239,.94)!important;color:rgb(32,38,48)!important}'
                + '.occ-host-wi-global-selector-dropdown{color:rgb(32,38,48)!important}';
            document.head.append(style);
            const root = document.createElement('div');
            root.id = 'wbo-foreign-occlusion';
            root.className = 'occ-host-wi-global-selector-dropdown';
            root.style.cssText = 'position:fixed;left:40px;top:120px;width:420px;max-height:520px;z-index:30000;display:flex;flex-direction:column;background:transparent';
            root.innerHTML = '<div class="-wi-global-selector-search-box"><input class="occ-wi-global-selector-search" type="search"></div>'
                + '<div class="occ-wi-global-selector-options" style="overflow:auto;flex:1 1 auto"></div>';
            // Vendor DOM order is reverse of the model / flex visual order.
            for (let groupIndex = groupNames.length - 1; groupIndex >= 0; groupIndex -= 1) {
                for (const name of groupNames[groupIndex].slice().reverse()) {
                    const row = document.createElement('div');
                    row.className = 'occ-wi-global-selector-option';
                    row.dataset.value = name;
                    row.textContent = name;
                    root.lastElementChild.append(row);
                }
            }
            document.body.append(root);
            document.getElementById('WIMultiSelector').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, booksByGroup);
        await waitForCondition(cdp, () => {
            const root = document.querySelector('#wbo-foreign-occlusion');
            return root?.getAttribute('data-wbo-foreign-surface') === 'host'
                && root.querySelectorAll('.wbo-foreign-group-head').length >= 5
                && root.querySelectorAll('.wbo-foreign-option').length >= 18;
        });
        await cdp.evalFn(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const geometry = await cdp.evalFn(async () => {
            const root = document.getElementById('wbo-foreign-occlusion');
            const list = root.querySelector('.wbo-foreign-options');
            list.style.setProperty('height', '280px', 'important');
            list.style.setProperty('max-height', '280px', 'important');
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            list.scrollTop = Math.min(140, Math.max(0, list.scrollHeight - list.clientHeight));
            list.dispatchEvent(new Event('scroll'));
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const listRect = list.getBoundingClientRect();
            const barSlot = root.querySelector('.wbo-foreign-bar-slot');
            const heads = [...list.querySelectorAll('.wbo-foreign-group-head')];
            const rows = [...list.querySelectorAll('.wbo-foreign-option')];
            const visible = [...heads, ...rows].filter((node) => {
                const rect = node.getBoundingClientRect();
                return rect.height > 0 && rect.bottom > listRect.top && rect.top < listRect.bottom;
            });
            const fullyClipped = visible.filter((node) => {
                const rect = node.getBoundingClientRect();
                if (node.matches('.wbo-foreign-group-head')) {
                    const top = Number.parseFloat(node.style.getPropertyValue('--wbo-global-title-top-clip')) || 0;
                    const bottom = Number.parseFloat(node.style.getPropertyValue('--wbo-global-title-clip')) || 0;
                    return top + bottom >= rect.height - 0.5;
                }
                const clip = Number.parseFloat(node.style.getPropertyValue('--wbo-global-book-clip')) || 0;
                return clip >= rect.height - 0.5;
            });
            const stickyTop = barSlot ? barSlot.getBoundingClientRect().bottom : listRect.top;
            const bandBottom = heads.reduce((bottom, head) => {
                const rect = head.getBoundingClientRect();
                return rect.height > 0 && rect.top <= stickyTop + 1 && rect.bottom > stickyTop
                    ? Math.max(bottom, rect.bottom) : bottom;
            }, stickyTop);
            const unexpectedFullyClipped = fullyClipped.filter((node) => node.matches('.wbo-foreign-group-head')
                || node.getBoundingClientRect().bottom > bandBottom + 1);
            return {
                scrollTop: list.scrollTop,
                scrollHeight: list.scrollHeight,
                clientHeight: list.clientHeight,
                headCount: heads.length,
                rowCount: rows.length,
                visibleCount: visible.length,
                fullyClipped: fullyClipped.map((node) => ({ cls: node.className, text: node.textContent.slice(0, 30),
                    rect: node.getBoundingClientRect(), style: node.getAttribute('style') })),
                unexpectedFullyClipped: unexpectedFullyClipped.map((node) => ({ cls: node.className, text: node.textContent.slice(0, 30),
                    style: node.getAttribute('style') })),
                barZIndex: barSlot ? getComputedStyle(barSlot).zIndex : null,
                barHeight: barSlot ? Math.ceil(barSlot.getBoundingClientRect().height) : 0,
                headTopVariable: list.style.getPropertyValue('--wbo-foreign-head-top'),
                diagnostics: list._wboGlobalTitleOcclusion || null,
            };
        });
        t.diagnostic(JSON.stringify({ ...geometry, fullyClipped: geometry.fullyClipped.length }));
        assert.ok(geometry.scrollTop > 0, 'foreign list scrolled');
        assert.equal(geometry.headCount, 5);
        assert.ok(geometry.visibleCount >= 5);
        assert.deepEqual(geometry.unexpectedFullyClipped, [],
            'flex order and folded headings never clip headings or rows below the sticky band out of existence');
        assert.equal(geometry.barZIndex, '3');
        assert.ok(geometry.barHeight > 0);
        assert.equal(geometry.headTopVariable, `${geometry.barHeight}px`);
    });
});
