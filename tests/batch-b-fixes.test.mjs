import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WORKBENCH_STYLE_SHEETS, STYLE_ASSET_VERSION } from '../src/style-manifest.js';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

test('B6: loadWorkbenchStyles re-injects sheets after onDisable detaches existing links', async (t) => {
    const prevDoc = globalThis.document;
    t.after(() => {
        if (prevDoc === undefined) delete globalThis.document;
        else globalThis.document = prevDoc;
    });
    const links = [];
    globalThis.document = {
        head: {
            querySelector() { return null; },
            append(link) {
                link.isConnected = true;
                links.push(link);
            },
        },
        createElement() {
            const handlers = new Map();
            return {
                dataset: {},
                isConnected: false,
                addEventListener(type, fn) { handlers.set(type, fn); },
                emit(type) { handlers.get(type)?.(); },
                remove() {
                    this.isConnected = false;
                    const idx = links.indexOf(this);
                    if (idx >= 0) links.splice(idx, 1);
                },
            };
        },
    };

    const source = read('src/workbench-styles.js')
        .replace(/^import\s+\{[^}]+\}\s+from\s+'\.\/style-manifest\.js';\n/, `const STYLE_ASSET_VERSION = ${JSON.stringify(STYLE_ASSET_VERSION)}; const WORKBENCH_STYLE_SHEETS = ${JSON.stringify(WORKBENCH_STYLE_SHEETS)};\n`).replace("from './style-loader.js'", `from ${JSON.stringify(new URL('../src/style-loader.js', import.meta.url).href)}`)
        .replaceAll('import.meta.url', JSON.stringify('https://fixture.invalid/src/workbench-styles.js'));
    const { loadWorkbenchStyles } = await import('data:text/javascript,' + encodeURIComponent(source));

    const p1 = loadWorkbenchStyles();
    assert.equal(links.length, WORKBENCH_STYLE_SHEETS.length);
    links.forEach((l) => l.emit('load'));
    await p1;

    // Simulate index.js onDisable() removing every injected plugin stylesheet
    for (const l of [...links]) l.remove();
    assert.equal(links.length, 0);

    // Reopening Stitch / Diff / Dedup must re-inject the detached links cleanly
    const p2 = loadWorkbenchStyles();
    assert.notEqual(p2, p1);
    assert.equal(links.length, WORKBENCH_STYLE_SHEETS.length);
    assert.ok(links.every((l) => l.isConnected === true));
    links.forEach((l) => l.emit('load'));
    await p2;
});

test('B4: isDesktopAutoFocusAllowed rejects fine-pointer phones and isTabletViewport accepts 768x1024 Android tablets', async (t) => {
    const prevWindow = globalThis.window;
    const prevNavigator = globalThis.navigator;
    const prevMatchMedia = globalThis.matchMedia;
    const prevWidth = globalThis.innerWidth;
    const prevHeight = globalThis.innerHeight;
    const prevDocument = globalThis.document;
    t.after(() => {
        globalThis.window = prevWindow;
        if (prevNavigator === undefined) delete globalThis.navigator;
        else Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true });
        globalThis.matchMedia = prevMatchMedia;
        globalThis.innerWidth = prevWidth;
        globalThis.innerHeight = prevHeight;
        globalThis.document = prevDocument;
    });

    const { invalidatePhoneLikeCache } = await import('../src/core/env.js');
    const { isDesktopAutoFocusAllowed } = await import('../src/panel-window.js');
    const { isTabletViewport } = await import('../src/native-filter.js');

    globalThis.document = { documentElement: { clientWidth: 844 } };
    globalThis.matchMedia = () => ({ matches: false });

    // Android landscape phone WebView reporting pointer: fine
    Object.defineProperty(globalThis, 'navigator', {
        value: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile)', maxTouchPoints: 5 },
        configurable: true,
    });
    globalThis.innerWidth = 844;
    globalThis.innerHeight = 390;
    invalidatePhoneLikeCache();
    assert.equal(isDesktopAutoFocusAllowed(), false, 'landscape phone with pointer:fine must not autofocus');

    // 768x1024 Android touch tablet reporting pointer: fine
    Object.defineProperty(globalThis, 'navigator', {
        value: { userAgent: 'Mozilla/5.0 (Linux; Android 14)', maxTouchPoints: 5 },
        configurable: true,
    });
    globalThis.innerWidth = 768;
    globalThis.innerHeight = 1024;
    invalidatePhoneLikeCache();
    assert.equal(isTabletViewport(), true, '768x1024 Android touch tablet must count as tablet even with pointer:fine');

    // Desktop mouse
    Object.defineProperty(globalThis, 'navigator', {
        value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 0 },
        configurable: true,
    });
    globalThis.innerWidth = 1280;
    globalThis.innerHeight = 800;
    invalidatePhoneLikeCache();
    assert.equal(isDesktopAutoFocusAllowed(), true);
});

test('B1/B2/B3/B4/B5/B6 structural CSS & source invariants hold', () => {
    const stitchCss = read('styles/90-stitch-dedup.css');
    const managerCss = read('styles/20-manager-lists.css');
    const baseCss = read('styles/10-base-window.css');
    const mediaCss = read('styles/60-responsive-media.css');
    const egCss = read('src/entry-groups/style.css');
    const panelWindow = read('src/panel-window.js');
    const panelSettings = read('src/panel-settings.js');
    const panelStitch = read('src/panel-stitch.js');
    const pickerSearch = read('src/native-filter/picker-search.js');
    const panelDiff = read('src/panel-stitch-diff.js');
    const panelDedup = read('src/panel-dedup.js');

    // B1 mobile viewport CSS fallbacks & min-height
    assert.match(stitchCss, /\.wbo-stitch-fs-modal:not\(\.is-resized\)\s*\{[^}]*height:\s*100vh\s*!important;\s*height:\s*100dvh\s*!important;\s*min-height:\s*0\s*!important;/);
    assert.doesNotMatch(stitchCss, /min-height:\s*100dvh\s*!important/);
    assert.match(mediaCss, /\.wbo-modal:not\(\.wbo-mp-popover\):not\(\.wbo-vis-popover\):not\(\.wbo-prompt-modal\):not\(\.wbo-es-window\):not\(\.is-resized\):not\(\.is-auto-height\)/);
    assert.match(egCss, /@media\s*\(max-width:\s*767px\)\s*\{\s*\.weg-modal:not\(\.weg-floating-menu\):not\(\.is-positioned\)\s*\{[^}]*height:\s*100vh\s*!important;\s*height:\s*100dvh\s*!important;/);
    assert.match(panelWindow, /VIEWPORT_PIN_PROPS\s*=\s*\[[^\]]*'min-height'/);
    assert.match(panelStitch, /if \(input && isDesktopAutoFocusAllowed\(\)\)\s*\{\s*input\.focus\(\{ preventScroll: true \}\)/);
    assert.match(pickerSearch, /if \(isDesktopAutoFocusAllowed\(\)\) input\.focus\(\{ preventScroll: true \}\)/);

    // B3 overlay z-index band for prompts, onCleanup for diag menu
    assert.match(panelWindow, /panel\.classList\.contains\('wbo-prompt-overlay'\)[\s\S]*?10300\s*\+/);
    assert.match(panelSettings, /onCleanup:\s*\(\)\s*=>\s*\{\s*appearanceBatch\?\.dispose\(\);\s*closeDiagMenu\(\);\s*\}/);
    assert.doesNotMatch(panelSettings, /modal\.addEventListener\('close',\s*closeDiagMenu\)/);

    // B4 SVG selector companions and no classList toggle on fa-chevron-*
    assert.match(managerCss, /\.wbo-search-wrap\s*>\s*i,\s*\n\.wbo-search-wrap\s*>\s*svg/);
    assert.match(baseCss, /\.wbo-mp-top\s+\.wbo-search-wrap\s*>\s*i,\s*\n\.wbo-mp-top\s+\.wbo-search-wrap\s*>\s*svg/);
    assert.match(mediaCss, /\.wbo-search-wrap\s*>\s*i,\s*\n\s*\.wbo-search-wrap\s*>\s*svg/);
    assert.doesNotMatch(panelStitch, /chev\.classList\.toggle\(['"]fa-chevron-/);
    assert.doesNotMatch(panelDiff, /chev\.classList\.toggle\(['"]fa-chevron-/);

    // B5 distinct fullscreen storage key + hidden header corner resize guard
    assert.match(panelWindow, /submodal:\$\{esc\(title\s*\|\|\s*desktopWindowId\s*\|\|\s*'dialog'\)\}/);
    assert.match(panelWindow, /closest\?\.\('\.wbo-stitch-hidden-header'\)/);

    // B6 hidden tools moved to startup stylesheet + workbench loaders invoke loadWorkbenchStyles()
    assert.doesNotMatch(stitchCss, /\.wbo-mgr-header-tools\[data-has-hidden="1"\]/);
    assert.match(managerCss, /\.wbo-mgr-header-tools\[data-has-hidden="1"\]/);
    assert.match(managerCss, /\.wbo-header-tool-toggles/);
    assert.match(panelStitch, /export function openWorldbookStitchModal[\s\S]*?workbenchStylesReady\('stitch'\)[\s\S]*?loadWorkbenchStyles\('stitch'\)/);
    assert.match(panelDiff, /export function openEntryCompareDiffModal[\s\S]*?workbenchStylesReady\('compare'\)[\s\S]*?loadWorkbenchStyles\('compare'\)/);
    assert.match(panelDedup, /export function openWorldbookDedupModal[\s\S]*?workbenchStylesReady\('dedup'\)[\s\S]*?loadWorkbenchStyles\('dedup'\)/);
});
