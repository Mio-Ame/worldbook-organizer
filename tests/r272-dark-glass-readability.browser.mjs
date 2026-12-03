import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const pluginRoot = resolve(process.env.WBO_C_PLUGIN_DIR || '.');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

const files = ['manifest.json', 'index.js', 'src/native-filter.js', 'src/native-filter/bar-mount.js',
    'styles/10-base-window.css', 'styles/30-dropdown-select2.css'];
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const expectedHashes = Object.fromEntries(files.map((file) => [file, sha256(readFileSync(resolve(pluginRoot, file)))]));
const manifest = JSON.parse(readFileSync(resolve(pluginRoot, 'manifest.json'), 'utf8'));
const expectedVersion = process.env.WBO_EXPECT_VERSION || manifest.version;

const books = Array.from({ length: 20 }, (_, index) => `磨砂可读性书-${String(index + 1).padStart(2, '0')}`);
const seed = createDefaultSeed({
    characters: [],
    selected_world_info: [],
    worldbooks: Object.fromEntries(books.map((name) => [name, { entries: {} }])),
    pluginSettings: {
        autoScanNewCharacters: false,
        showNativeOptgroups: true,
        themeMode: 'light',
        themePalette: 'host',
        outsideDropdownFollowHostTheme: true,
        globalHiddenGroupIds: [],
        editorHiddenGroupIds: [],
        pinnedBooks: [],
        groups: [{ id: 'night-a', name: '夜间文字组' }, { id: 'night-b', name: '磨砂正文组' }],
        assignments: Object.fromEntries(books.map((name, index) => [name, index < 10 ? 'night-a' : 'night-b'])),
    },
});

async function withHost(run) {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, {
            viewport: { ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 },
            seed,
        });
        await run(cdp);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

async function assertLoadedSource(cdp) {
    const loaded = await cdp.evalFn(async (sourceFiles) => {
        const prefix = '/scripts/extensions/third-party/worldbook-organizer/';
        const entries = await Promise.all(sourceFiles.map(async (file) => {
            const response = await fetch(prefix + file, { cache: 'no-store' });
            const bytes = await response.arrayBuffer();
            const digest = await crypto.subtle.digest('SHA-256', bytes);
            const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
            return [file, { status: response.status, hash, text: file === 'manifest.json' ? new TextDecoder().decode(bytes) : undefined }];
        }));
        return {
            files: Object.fromEntries(entries),
            loadedModules: performance.getEntriesByType('resource').map((entry) => new URL(entry.name).pathname)
                .filter((path) => path.includes('/src/native-filter')),
        };
    }, files);
    const servedHashes = Object.fromEntries(Object.entries(loaded.files).map(([file, value]) => [file, value.hash]));
    assert.deepEqual(servedHashes, expectedHashes, 'the browser must load the exact source tree selected by WBO_C_PLUGIN_DIR');
    assert.ok(Object.values(loaded.files).every((value) => value.status === 200), JSON.stringify(loaded.files));
    assert.ok(loaded.loadedModules.some((path) => path.endsWith('/src/native-filter.js')), JSON.stringify(loaded.loadedModules));
    assert.ok(loaded.loadedModules.some((path) => path.endsWith('/src/native-filter/bar-mount.js')), JSON.stringify(loaded.loadedModules));
    return { version: manifest.version, sourceHashes: servedHashes, loadedModules: loaded.loadedModules };
}

async function samplePixels(cdp, rect) {
    const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return cdp.evalFn(async (png, sampleRect) => {
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        const scaleX = image.width / innerWidth;
        const scaleY = image.height / innerHeight;
        const left = Math.max(0, Math.floor(sampleRect.x * scaleX));
        const top = Math.max(0, Math.floor(sampleRect.y * scaleY));
        const width = Math.max(1, Math.min(image.width - left, Math.ceil(sampleRect.width * scaleX)));
        const height = Math.max(1, Math.min(image.height - top, Math.ceil(sampleRect.height * scaleY)));
        const pixels = context.getImageData(left, top, width, height).data;
        const counts = new Map();
        const totals = [0, 0, 0];
        let amount = 0;
        for (let i = 0; i < pixels.length; i += 4) {
            const color = [pixels[i], pixels[i + 1], pixels[i + 2]];
            const key = color.join(',');
            counts.set(key, (counts.get(key) || 0) + 1);
            for (let channel = 0; channel < 3; channel++) totals[channel] += color[channel];
            amount += 1;
        }
        const mode = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
        return {
            cssRect: sampleRect,
            deviceRect: { x: left, y: top, width, height },
            mode: mode ? `rgb(${mode.replaceAll(',', ', ')})` : null,
            average: amount ? totals.map((value) => Math.round(value / amount)) : null,
            uniqueColors: counts.size,
        };
    }, screenshot.data, rect);
}

function cssRgb(color) {
    const numbers = String(color).match(/[\d.]+/g)?.map(Number) || [];
    if (numbers.length < 3) return null;
    return { r: numbers[0], g: numbers[1], b: numbers[2], a: numbers.length > 3 ? numbers[3] : 1 };
}

function luminance(color) {
    const linear = (value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

function contrastRatio(foregroundCss, backgroundCss) {
    const foreground = cssRgb(foregroundCss);
    const background = cssRgb(backgroundCss);
    if (!foreground || !background) return null;
    const painted = {
        r: foreground.r * foreground.a + background.r * (1 - foreground.a),
        g: foreground.g * foreground.a + background.g * (1 - foreground.a),
        b: foreground.b * foreground.a + background.b * (1 - foreground.a),
    };
    const a = luminance(painted), b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('272 dark glass: mobile ordinary book and group heading stay readable over measured backdrop pixels', async (t) => {
    assert.equal(manifest.version, expectedVersion, 'the test target version must match the fixed plugin snapshot');
    await withHost(async (cdp) => {
        const runtime = await assertLoadedSource(cdp);
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '272-dark-glass-theme-semantics';
            style.textContent = `
                :root {
                    --SmartThemeBodyColor: rgba(255,255,255,.984) !important;
                    --SmartThemeBlurTintColor: rgba(232,233,234,.76) !important;
                    --SmartThemeChatTintColor: transparent !important;
                    --SmartThemeBorderColor: rgba(255,255,255,.2) !important;
                    --r272-page-underlay: #111318;
                }
                html, body { background: transparent !important; }
                body { position: relative !important; isolation: isolate !important; color: rgba(255,255,255,.984) !important; }
                body::before {
                    content: ""; position: fixed; inset: 0; z-index: -1; pointer-events: none;
                    background: var(--r272-page-underlay) !important;
                }
                #WorldInfo {
                    color: rgba(255,255,255,.984) !important;
                    background-color: rgba(18,18,23,.18) !important;
                    background-image: none !important;
                }
                .select2-dropdown {
                    color: rgba(255,255,255,.984) !important;
                    -webkit-text-fill-color: rgba(255,255,255,.984) !important;
                    background-color: rgba(18,18,23,.18) !important;
                    background-image: linear-gradient(135deg, rgba(255,255,255,.08), transparent 58%) !important;
                    background-size: cover !important; background-repeat: no-repeat !important; background-position: 50% 50% !important;
                    backdrop-filter: blur(26px) saturate(1.2) contrast(1.04) !important;
                    -webkit-backdrop-filter: blur(26px) saturate(1.2) contrast(1.04) !important;
                }
                .select2-results__options { background: transparent !important; background-image: none !important; }
                .select2-results__option {
                    color: rgba(255,255,255,.984) !important;
                    -webkit-text-fill-color: rgba(255,255,255,.984) !important;
                    background-color: rgba(0,0,0,0) !important;
                }
                .select2-results .select2-results__option--selectable { background-color: unset !important; }
            `;
            document.head.append(style);
            const host = document.getElementById('WorldInfo');
            host?.style.removeProperty('background');
            host?.style.removeProperty('background-color');
            host?.style.removeProperty('color');
        });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));
        await new Promise((done) => setTimeout(done, 180));

        const sample = async (label, pageMode = 'dark', selected = false) => {
            const state = await cdp.evalFn((underlay, selectedRow) => {
                const pop = document.querySelector('.wbo-mp-popover');
                const list = pop?.querySelector('#wbo-mp-list');
                const head = list?.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec) .wbo-mp-sec-head');
                const row = list?.querySelector(selectedRow ? '.wbo-mp-row.is-selected' : '.wbo-mp-row:not(.is-selected)');
                const book = row?.querySelector('.wbo-mp-row-title');
                const style = (element) => {
                    if (!element) return null;
                    const computed = getComputedStyle(element);
                    return {
                        color: computed.color,
                        textFill: computed.webkitTextFillColor || computed.getPropertyValue('-webkit-text-fill-color'),
                        background: computed.backgroundColor,
                        image: computed.backgroundImage,
                        backdrop: computed.backdropFilter,
                        textShadow: computed.textShadow,
                    };
                };
                const rect = (element) => {
                    const value = element.getBoundingClientRect();
                    return { x: value.x, y: value.y, width: value.width, height: value.height };
                };
                const headRect = head ? rect(head) : null;
                const rowRect = row ? rect(row) : null;
                const bookRect = book ? rect(book) : null;
                const textRect = (element) => {
                    if (!element) return null;
                    const range = document.createRange();
                    range.selectNodeContents(element);
                    const rects = [...range.getClientRects()].map((value) => ({ x: value.x, y: value.y, width: value.width, height: value.height }));
                    return rects.length ? {
                        left: Math.min(...rects.map((value) => value.x)),
                        right: Math.max(...rects.map((value) => value.x + value.width)),
                        top: Math.min(...rects.map((value) => value.y)),
                        bottom: Math.max(...rects.map((value) => value.y + value.height)),
                        rects,
                    } : null;
                };
                const headText = textRect(head);
                const bookText = textRect(book);
                const actions = row ? [...row.querySelectorAll('button')].map(rect) : [];
                const firstActionLeft = actions.length ? Math.max(...actions.map((item) => item.x + item.width)) : rowRect?.x + rowRect?.width - 16;
                const bookSampleLeft = bookText && rowRect && firstActionLeft > bookText.right + 12
                    ? (bookText.right + firstActionLeft) / 2 - 3
                    : rowRect?.x + rowRect?.width - 12;
                const headSampleLeft = headText && headRect && headText.right < headRect.x + headRect.width - 18
                    ? headText.right + 4 : headRect?.x + headRect?.width - 12;
                return {
                    underlay: getComputedStyle(document.documentElement).getPropertyValue('--r272-page-underlay').trim(),
                    material: pop?._wboDropdownMaterialReference || null,
                    contrastReference: pop?._wboDropdownContrastReference || null,
                    ink: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-ink').trim(),
                    shellInk: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-shell-ink').trim(),
                    contrastBacking: getComputedStyle(pop).getPropertyValue('--wbo-dropdown-contrast-backing').trim(),
                    contrastBackingEnabled: pop?.hasAttribute('data-wbo-contrast-backing') || false,
                    candidateBounded: pop?._wboDropdownContrastReference?.candidateBounded || false,
                    pop: style(pop),
                    list: style(list),
                    head: style(head),
                    book: style(book),
                    selected: row?.classList.contains('is-selected') || false,
                    headRect,
                    rowRect,
                    bookRect,
                    headText,
                    bookText,
                    headPixelRect: headRect && { x: headSampleLeft, y: headRect.y + headRect.height / 2 - 3, width: 6, height: 6 },
                    bookPixelRect: rowRect && { x: Math.max(rowRect.x + 8, bookSampleLeft), y: rowRect.y + rowRect.height / 2 - 3, width: 6, height: 6 },
                    listRows: list?.querySelectorAll('.wbo-mp-row').length || 0,
                };
            }, pageMode === 'dark' ? '#111318' : '#f4f1e8', selected);
            const headPixel = state.headPixelRect ? await samplePixels(cdp, state.headPixelRect) : null;
            const bookPixel = state.bookPixelRect ? await samplePixels(cdp, state.bookPixelRect) : null;
            const headInk = state.head?.textFill && state.head.textFill !== 'currentcolor' ? state.head.textFill : state.head?.color;
            const bookInk = state.book?.textFill && state.book.textFill !== 'currentcolor' ? state.book.textFill : state.book?.color;
            return {
                label,
                state,
                pixels: { head: headPixel, book: bookPixel },
                contrast: {
                    head: contrastRatio(headInk, headPixel?.mode),
                    book: contrastRatio(bookInk, bookPixel?.mode),
                    chosenHeadInk: headInk,
                    chosenBookInk: bookInk,
                },
            };
        };

        const dark = await sample('dark', 'dark');
        await cdp.screenshot('272-dark-glass-mobile-dark-underlay');
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#ffffff'));
        await new Promise((done) => setTimeout(done, 180));
        const light = await sample('light', 'light');
        await cdp.screenshot('272-dark-glass-mobile-light-underlay');
        await cdp.evalFn(() => document.querySelector('#wbo-mp-list .wbo-mp-row:not(.is-selected)')?.classList.add('is-selected'));
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#111318'));
        await new Promise((done) => setTimeout(done, 180));
        const selectedDark = await sample('selected-dark', 'dark', true);
        await cdp.screenshot('272-dark-glass-mobile-selected-dark-underlay');
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#ffffff'));
        await new Promise((done) => setTimeout(done, 180));
        const selectedLight = await sample('selected-light', 'light', true);
        await cdp.screenshot('272-dark-glass-mobile-selected-light-underlay');

        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '272-r268-light-glass-host-material';
            style.textContent = `
                :root { --SmartThemeBlurTintColor: rgba(255,255,255,.4) !important; --SmartThemeChatTintColor: transparent !important; }
                #WorldInfo { color: rgb(34,34,34) !important; background-color: rgba(255,255,255,.4) !important; background-image: none !important; }
                .select2-dropdown {
                    color: rgb(34,34,34) !important; -webkit-text-fill-color: rgb(34,34,34) !important;
                    background-color: rgba(255,255,255,.4) !important; background-image: none !important;
                    backdrop-filter: blur(30px) !important; -webkit-backdrop-filter: blur(30px) !important;
                }
                .select2-results__options { background: transparent !important; background-image: none !important; }
                .select2-results__option {
                    color: rgb(34,34,34) !important; -webkit-text-fill-color: rgb(34,34,34) !important;
                    background-color: transparent !important; background-image: none !important;
                }
                .select2-results .select2-results__option--selectable { background-color: unset !important; }
            `;
            document.head.append(style);
        });
        await new Promise((done) => setTimeout(done, 420));
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#111318'));
        await new Promise((done) => setTimeout(done, 180));
        const paleDark = await sample('pale-dark', 'dark');
        await cdp.screenshot('272-r268-light-glass-over-dark-underlay');
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#ffffff'));
        await new Promise((done) => setTimeout(done, 180));
        const paleLight = await sample('pale-light', 'light');
        await cdp.screenshot('272-r268-light-glass-over-light-underlay');

        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '272-high-alpha-light-glass-host-material';
            style.textContent = `
                :root { --SmartThemeBlurTintColor: rgba(255,255,255,.8) !important; }
                #WorldInfo { background-color: rgba(255,255,255,.8) !important; }
                .select2-dropdown { background-color: rgba(255,255,255,.8) !important; }
            `;
            document.head.append(style);
        });
        await new Promise((done) => setTimeout(done, 420));
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#111318'));
        await new Promise((done) => setTimeout(done, 180));
        const paleDenseDark = await sample('high-alpha-pale-dark-underlay', 'dark');
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#ffffff'));
        await new Promise((done) => setTimeout(done, 180));
        const paleDenseLight = await sample('high-alpha-pale-light-underlay', 'light');

        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '272-dark-glass-high-alpha-host-material';
            style.textContent = `
                :root { --SmartThemeBlurTintColor: rgba(232,233,234,.76) !important; --SmartThemeChatTintColor: transparent !important; }
                #WorldInfo { color: rgba(255,255,255,.984) !important; background-color: rgba(18,18,23,.8) !important; background-image: none !important; }
                .select2-dropdown {
                    color: rgba(255,255,255,.984) !important; -webkit-text-fill-color: rgba(255,255,255,.984) !important;
                    background-color: rgba(18,18,23,.8) !important; background-image: none !important;
                    backdrop-filter: blur(26px) !important; -webkit-backdrop-filter: blur(26px) !important;
                }
                .select2-results__options { background: transparent !important; background-image: none !important; }
                .select2-results__option {
                    color: rgba(255,255,255,.984) !important; -webkit-text-fill-color: rgba(255,255,255,.984) !important;
                    background-color: transparent !important; background-image: none !important;
                }
                .select2-results .select2-results__option--selectable { background-color: unset !important; }
            `;
            document.head.append(style);
        });
        await new Promise((done) => setTimeout(done, 420));
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#111318'));
        await new Promise((done) => setTimeout(done, 180));
        const darkGlassDark = await sample('dark-glass-high-alpha-dark', 'dark');
        await cdp.screenshot('272-dark-glass-high-alpha-over-dark-underlay');
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#ffffff'));
        await new Promise((done) => setTimeout(done, 180));
        const darkGlassLight = await sample('dark-glass-high-alpha-light', 'light');
        await cdp.screenshot('272-dark-glass-high-alpha-over-light-underlay');

        const complexGradient = `linear-gradient(90deg, ${Array.from({ length: 14 }, (_, index) => {
            const channel = index % 2 ? 255 : 0;
            const position = Math.round(index * 100 / 13);
            return `rgba(${channel},${channel},${channel},.35) ${position}%`;
        }).join(', ')})`;
        await cdp.evalFn((image) => {
            const style = document.createElement('style');
            style.id = '272-bounded-complex-gradient';
            style.textContent = `.select2-dropdown { background-image: ${image} !important; }`;
            document.head.append(style);
        }, complexGradient);
        await new Promise((done) => setTimeout(done, 420));
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#111318'));
        await new Promise((done) => setTimeout(done, 180));
        const complexBounded = await sample('complex-gradient-conservative-bound', 'dark');
        await cdp.screenshot('272-complex-gradient-conservative-bound');
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '272-unsupported-gradient-color-bound';
            style.textContent = '.select2-dropdown { background-image: linear-gradient(90deg, rgba(0,0,0,.25), rebeccapurple 50%, rgba(255,255,255,.25)) !important; }';
            document.head.append(style);
        });
        await new Promise((done) => setTimeout(done, 420));
        const unsupportedBounded = await sample('unsupported-gradient-color-conservative-bound', 'dark');
        await cdp.screenshot('272-unsupported-gradient-color-conservative-bound');
        t.diagnostic(JSON.stringify({ runtime, dark, light, selectedDark, selectedLight, paleDark, paleLight, paleDenseDark, paleDenseLight, darkGlassDark, darkGlassLight, complexBounded, unsupportedBounded }));

        assert.equal(dark.state.material?.hostContext, '#WorldInfo', JSON.stringify(dark));
        assert.equal(dark.state.material?.usable, true, JSON.stringify(dark));
        assert.equal(dark.state.pop?.background, 'rgba(18, 18, 23, 0.18)', JSON.stringify(dark.state.pop));
        assert.equal(dark.state.list?.background, 'rgba(0, 0, 0, 0)', JSON.stringify(dark.state.list));
        assert.match(dark.state.pop?.backdrop || '', /blur\(26px\)/, JSON.stringify(dark.state.pop));
        assert.match(dark.state.pop?.image || '', /linear-gradient/, JSON.stringify(dark.state.pop));
        assert.ok(dark.state.listRows >= 10, JSON.stringify(dark.state));
        assert.ok(dark.pixels.head?.mode && dark.pixels.book?.mode, JSON.stringify(dark.pixels));
        assert.ok(light.pixels.head?.mode && light.pixels.book?.mode, JSON.stringify(light.pixels));
        assert.notEqual(dark.pixels.book.mode, light.pixels.book.mode,
            'the same translucent glass must continue to reveal the changed external page underlay');
        assert.notEqual(dark.pixels.head.mode, light.pixels.head.mode,
            'the sticky heading backing must remain translucent over the changed page underlay');
        assert.deepEqual(dark.state.headRect, light.state.headRect, 'the backing must not change group-heading geometry');
        assert.deepEqual(dark.state.rowRect, light.state.rowRect, 'the backing must not change book-row geometry');
        assert.equal(dark.state.contrastBackingEnabled, true, JSON.stringify(dark.state));
        assert.match(dark.state.contrastBacking, /^rgba\(/, JSON.stringify(dark.state));
        assert.equal(dark.state.contrastReference?.estimated, true, JSON.stringify(dark.state.contrastReference));
        assert.equal(dark.state.contrastReference?.actualBackdropSampled, false, JSON.stringify(dark.state.contrastReference));
        assert.ok(dark.state.contrastReference?.minimumContrastEstimate >= 4.5, JSON.stringify(dark.state.contrastReference));
        assert.ok(dark.contrast.head >= 4.5 && dark.contrast.book >= 4.5,
            `dark page text must meet 4.5:1 against the measured screen composite: ${JSON.stringify(dark)}`);
        assert.ok(light.contrast.head >= 4.5 && light.contrast.book >= 4.5,
            `light page text must meet 4.5:1 against the measured screen composite: ${JSON.stringify(light)}`);
        assert.equal(selectedDark.state.selected, true, JSON.stringify(selectedDark.state));
        assert.equal(selectedLight.state.selected, true, JSON.stringify(selectedLight.state));
        assert.ok(selectedDark.contrast.head >= 4.5 && selectedDark.contrast.book >= 4.5,
            `selected text on a dark page must meet 4.5:1: ${JSON.stringify(selectedDark)}`);
        assert.ok(selectedLight.contrast.head >= 4.5 && selectedLight.contrast.book >= 4.5,
            `selected text on a light page must meet 4.5:1: ${JSON.stringify(selectedLight)}`);
        assert.notEqual(selectedDark.pixels.book.mode, dark.pixels.book.mode, 'selected fill must remain visually distinct over a dark page');
        assert.notEqual(selectedLight.pixels.book.mode, light.pixels.book.mode, 'selected fill must remain visually distinct over a light page');
        assert.equal(paleDark.state.material?.backgroundColor, 'rgba(255, 255, 255, 0.4)', JSON.stringify(paleDark.state.material));
        assert.equal(paleDark.state.material?.shellBackdrop, 'blur(30px)', JSON.stringify(paleDark.state.material));
        assert.equal(paleDark.state.underlay, '#111318', JSON.stringify(paleDark.state));
        assert.equal(paleDark.state.contrastBackingEnabled, true,
            `light glass that falls below 4.5:1 over the measured dark page needs a local backing: ${JSON.stringify(paleDark.state)}`);
        assert.ok(paleDark.state.contrastReference?.minimumContrastEstimate >= 4.5, JSON.stringify(paleDark.state.contrastReference));
        assert.ok(paleDark.contrast.head >= 4.5 && paleDark.contrast.book >= 4.5,
            `268-style light glass with dark text must remain readable over a dark page: ${JSON.stringify(paleDark)}`);
        assert.ok(paleLight.contrast.head >= 4.5 && paleLight.contrast.book >= 4.5,
            `268-style light glass with dark text must remain readable over a light page: ${JSON.stringify(paleLight)}`);
        assert.equal(paleDenseDark.state.contrastBackingEnabled, false,
            `high-alpha light glass that passes the full backdrop bound must not receive a redundant fill: ${JSON.stringify(paleDenseDark.state)}`);
        assert.equal(paleDenseLight.state.contrastBackingEnabled, false, JSON.stringify(paleDenseLight.state));
        assert.ok(paleDenseDark.contrast.head >= 4.5 && paleDenseDark.contrast.book >= 4.5,
            `high-alpha light glass must stay readable over a dark page without extra backing: ${JSON.stringify(paleDenseDark)}`);
        assert.ok(paleDenseLight.contrast.head >= 4.5 && paleDenseLight.contrast.book >= 4.5,
            `high-alpha light glass must stay readable over a light page without extra backing: ${JSON.stringify(paleDenseLight)}`);
        assert.equal(darkGlassDark.state.material?.backgroundColor, 'rgba(18, 18, 23, 0.8)', JSON.stringify(darkGlassDark.state.material));
        assert.equal(darkGlassDark.state.contrastReference?.cssTintProperty, '--SmartThemeBlurTintColor', JSON.stringify(darkGlassDark.state.contrastReference));
        assert.equal(darkGlassDark.state.contrastReference?.backing, null, JSON.stringify(darkGlassDark.state.contrastReference));
        assert.equal(darkGlassDark.state.contrastBackingEnabled, false, JSON.stringify(darkGlassDark.state));
        assert.equal(darkGlassLight.state.contrastBackingEnabled, false, JSON.stringify(darkGlassLight.state));
        assert.ok(darkGlassDark.state.contrastReference?.minimumContrastEstimate >= 4.5, JSON.stringify(darkGlassDark.state.contrastReference));
        assert.equal(darkGlassDark.state.ink, 'rgb(255, 255, 255)',
            `high-alpha dark glass must retain its qualifying host white ink instead of tint-derived gray: ${JSON.stringify(darkGlassDark.state)}`);
        assert.ok(darkGlassDark.contrast.head >= 4.5 && darkGlassDark.contrast.book >= 4.5,
            `dark glass white text must remain readable over a dark page: ${JSON.stringify(darkGlassDark)}`);
        assert.ok(darkGlassLight.contrast.head >= 4.5 && darkGlassLight.contrast.book >= 4.5,
            `dark glass white text must remain readable over a light page: ${JSON.stringify(darkGlassLight)}`);
        assert.equal(complexBounded.state.candidateBounded, true,
            `a gradient above the candidate budget must use a conservative full-range bound: ${JSON.stringify(complexBounded.state.contrastReference)}`);
        assert.equal(complexBounded.state.contrastBackingEnabled, true,
            `the solver must not truncate the gradient and claim an unsafe no-backing result: ${JSON.stringify(complexBounded.state)}`);
        assert.ok(complexBounded.state.contrastReference?.minimumContrastEstimate >= 4.5,
            JSON.stringify(complexBounded.state.contrastReference));
        assert.ok(complexBounded.contrast.head >= 4.5 && complexBounded.contrast.book >= 4.5,
            `the conservative gradient fallback must preserve readable rendered text: ${JSON.stringify(complexBounded)}`);
        assert.equal(unsupportedBounded.state.candidateBounded, true,
            `unsupported named gradient colors must use a conservative bound rather than silently dropping the stop: ${JSON.stringify(unsupportedBounded.state.contrastReference)}`);
        assert.ok(unsupportedBounded.contrast.head >= 4.5 && unsupportedBounded.contrast.book >= 4.5,
            `the unsupported-color fallback must preserve readable rendered text: ${JSON.stringify(unsupportedBounded)}`);
    });
});
